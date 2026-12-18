# -*- coding: utf-8 -*-
"""Consent-gated local voiceprint custody for the social state domain.

Design: docs/design-social-profiles-and-network-2026-12-18.md §3.4 / §7.3
Contract: docs/design-social-implementation-contract-2026-12-18.md §5

Self-contained module: standard library + numpy only.  It deliberately does
not import any sibling social core module so it can be used before/independently
of the core ledger.  The on-disk custody ledger stores metadata ONLY; vectors
live in templates/<template_id>.npy as float32 L2-normalised arrays and raw
audio is never accepted or persisted anywhere by this module.
"""
from __future__ import annotations

import contextlib
import copy
import datetime
import hashlib
import json
import math
import os
import tempfile
import threading
import time
import uuid
from pathlib import Path

import numpy as np

__all__ = [
    'VoiceprintCustody',
    'CustodyError',
    'VoiceprintError',
    'ConsentError',
    'AuthorityError',
    'ValidationError',
    'NotFoundError',
    'CalibrationError',
    'DEFAULT_MIN_QUALITY',
]


class CustodyError(Exception):
    """Base error for the voiceprint custody module."""


VoiceprintError = CustodyError


class ConsentError(CustodyError):
    """No valid, unrevoked consent authorises the requested operation."""


class AuthorityError(CustodyError):
    """The requested mutation is outside the caller's authority."""


class ValidationError(CustodyError):
    """Invalid input or invalid custody state."""


class NotFoundError(CustodyError):
    """Referenced template / consent / person does not exist."""


class CalibrationError(ValidationError):
    """Calibration input is insufficient or malformed."""


DEFAULT_MIN_QUALITY = 0.65
_UNSET = object()

_CONSENT_POSITIVE = {
    'granted', 'no_objection', 'not_objected',
    'notified_no_objection', 'informed_no_objection', 'notified',
}
_CONSENT_NEGATIVE = {
    'denied', 'declined', 'refused', 'objected', 'opted_out', 'opt_out',
    'withdrawn', 'revoked',
}
_NO_OBJECTION_STATUSES = {
    'no_objection', 'not_objected', 'notified_no_objection',
    'informed_no_objection', 'notified',
}
_NOTICE_METHODS = {
    'in_call_notice', 'in_call_notified', 'call_notice', 'notice',
    'notified', 'in_call_informed', 'room_notice', 'in_call_announcement',
}
_VALID_SCOPES = {'enroll', 'auto_update'}
_VALID_BIND = {'owner_confirm', 'self_initial', 'auto_update'}
_VALID_BINDING_STATUS = {'confirmed', 'acquaintance', 'pending'}

_THREAD_LOCKS = {}
_THREAD_LOCKS_GUARD = threading.Lock()


def _thread_lock_for(path):
    with _THREAD_LOCKS_GUARD:
        lock = _THREAD_LOCKS.get(path)
        if lock is None:
            lock = threading.RLock()
            _THREAD_LOCKS[path] = lock
        return lock


class _FileLock:
    """Cross-process advisory lock + in-process re-entrant lock."""

    def __init__(self, directory, name='.lock', timeout=30.0):
        self.directory = directory
        self.path = os.path.join(directory, name)
        self.timeout = timeout
        self._fd = None
        self._tlock = None

    def __enter__(self):
        os.makedirs(self.directory, exist_ok=True)
        self._tlock = _thread_lock_for(os.path.abspath(self.path))
        self._tlock.acquire()
        fd = None
        try:
            fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o600)
            try:
                if os.fstat(fd).st_size == 0:
                    os.write(fd, b'\x00')
            except OSError:
                pass
            if os.name == 'nt':
                import msvcrt
                deadline = time.monotonic() + self.timeout
                while True:
                    try:
                        os.lseek(fd, 0, os.SEEK_SET)
                        msvcrt.locking(fd, msvcrt.LK_NBLCK, 1)
                        break
                    except OSError:
                        if time.monotonic() >= deadline:
                            raise CustodyError('timed out waiting for custody lock')
                        time.sleep(0.01)
            else:
                import fcntl
                fcntl.flock(fd, fcntl.LOCK_EX)
            self._fd = fd
            return self
        except BaseException:
            if fd is not None:
                try:
                    os.close(fd)
                except OSError:
                    pass
            self._tlock.release()
            raise

    def __exit__(self, exc_type, exc, tb):
        fd = self._fd
        self._fd = None
        try:
            if fd is not None:
                try:
                    if os.name == 'nt':
                        import msvcrt
                        try:
                            os.lseek(fd, 0, os.SEEK_SET)
                            msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)
                        except OSError:
                            pass
                    else:
                        import fcntl
                        try:
                            fcntl.flock(fd, fcntl.LOCK_UN)
                        except OSError:
                            pass
                finally:
                    try:
                        os.close(fd)
                    except OSError:
                        pass
        finally:
            if self._tlock is not None:
                self._tlock.release()
        return False


def _now_iso():
    return (
        datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec='milliseconds')
        .replace('+00:00', 'Z')
    )


def _atomic_write_bytes(path, data):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        prefix='.' + os.path.basename(path) + '.', suffix='.tmp', dir=directory
    )
    try:
        with os.fdopen(fd, 'wb') as fh:
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _atomic_write_json(path, obj):
    data = json.dumps(obj, ensure_ascii=False, indent=2, sort_keys=True).encode('utf-8')
    _atomic_write_bytes(path, data)


def _atomic_save_npy(path, arr):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(
        prefix='.' + os.path.basename(path) + '.', suffix='.tmp', dir=directory
    )
    try:
        with os.fdopen(fd, 'wb') as fh:
            np.save(fh, arr, allow_pickle=False)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _resolve_data_root(data_root=None):
    if data_root is not None:
        if not isinstance(data_root, (str, os.PathLike)):
            raise ValidationError('data_root must be a path')
        text = os.fspath(data_root)
        if not text:
            raise ValidationError('data_root must not be empty')
        return os.path.abspath(os.path.expanduser(text))
    for _key in ('LYSMOR_DATA_ROOT', 'LYSMOR_SOCIAL_ROOT', 'LYSMOR_DATA_DIR', 'FISH_DATA_ROOT'):
        raw = os.environ.get(_key)
        if raw is None:
            continue
        text = raw.strip()
        if not text:
            continue
        resolved = os.path.abspath(os.path.expanduser(text))
        norm = os.path.normpath(resolved)
        if os.path.isabs(norm) and os.path.basename(norm).lower() == 'state':
            norm = os.path.dirname(norm)
        return norm
    repo = Path(__file__).resolve().parents[4]
    data = repo / 'data'
    if (data / 'lifekernel' / 'state' / 'life_state.json').exists():
        return str(data)
    return str(repo / 'runtime' / 'fish_runtime')


def _validate_person_id(person_id, *, allow_none=False):
    if person_id is None:
        if allow_none:
            return None
        raise ValidationError('person_id is required')
    if not isinstance(person_id, str) or not person_id.strip():
        raise ValidationError('person_id must be a non-empty string')
    return person_id


def _norm_model(model):
    if not isinstance(model, str) or not model.strip():
        raise ValidationError('model must be a non-empty string')
    return model.strip()


def _norm_version(version):
    if version is None:
        return ''
    if isinstance(version, bool):
        raise ValidationError('model_version must be a string')
    if isinstance(version, (str, int, float)):
        text = str(version).strip()
        return text
    raise ValidationError('model_version must be a string')


def _norm_channel(channel, *, default='default'):
    if channel is None:
        return default
    if not isinstance(channel, str) or not channel.strip():
        raise ValidationError('channel must be a non-empty string')
    return channel.strip()


def _normalize_embedding(embedding, *, field='embedding'):
    if embedding is None or isinstance(embedding, (str, bytes, bytearray, dict)):
        raise ValidationError('%s must be a numeric vector' % field)
    try:
        raw = np.asarray(embedding)
    except Exception as exc:
        raise ValidationError('%s is not a valid vector: %s' % (field, exc))
    if raw.dtype.kind not in ('f', 'i', 'u'):
        raise ValidationError('%s must contain numeric values' % field)
    if raw.ndim != 1 or raw.size == 0:
        raise ValidationError('%s must be a non-empty 1-D vector' % field)
    arr = raw.astype(np.float64, copy=True)
    if not np.all(np.isfinite(arr)):
        raise ValidationError('%s contains NaN or infinity' % field)
    norm = float(np.linalg.norm(arr))
    if not math.isfinite(norm) or norm <= 1e-8:
        raise ValidationError('%s has zero or near-zero norm' % field)
    arr = arr / norm
    out = arr.astype(np.float32)
    n32 = float(np.linalg.norm(out.astype(np.float64)))
    if not math.isfinite(n32) or n32 <= 1e-8:
        raise ValidationError('%s cannot be normalised' % field)
    if abs(n32 - 1.0) > 1e-7:
        out = (out.astype(np.float64) / n32).astype(np.float32)
    return out


def _normalize_quality(quality, *, default=1.0, required=False):
    if quality is None:
        if required:
            raise ValidationError('quality is required')
        return float(default)
    if isinstance(quality, bool):
        raise ValidationError('quality must be numeric')
    if isinstance(quality, (int, float)):
        value = float(quality)
    elif isinstance(quality, dict):
        value = None
        for key in ('score', 'quality', 'value', 'confidence'):
            candidate = quality.get(key)
            if isinstance(candidate, (int, float)) and not isinstance(candidate, bool):
                value = float(candidate)
                break
        if value is None:
            raise ValidationError('quality mapping needs a numeric score/quality value')
    else:
        raise ValidationError('quality must be a number in [0, 1] or a mapping with score')
    if not math.isfinite(value) or value < 0.0 or value > 1.0:
        raise ValidationError('quality must be within [0, 1]')
    return value


def _normalize_scope(scope):
    if scope is None:
        return []
    if isinstance(scope, str):
        items = [part.strip() for part in scope.split(',') if part.strip()]
    else:
        try:
            items = list(scope)
        except TypeError:
            raise ValidationError('scope must be a string or iterable of strings')
    out = []
    for item in items:
        if not isinstance(item, str):
            raise ValidationError('scope entries must be strings')
        token = item.strip().lower()
        if not token:
            continue
        if token not in _VALID_SCOPES:
            raise ValidationError('unknown consent scope: %s' % token)
        if token not in out:
            out.append(token)
    return out


def _is_notice_consent(consent):
    if not isinstance(consent, dict):
        return False
    method = str(consent.get('method') or '').strip().lower()
    status = str(consent.get('status') or '').strip().lower()
    return method in _NOTICE_METHODS or status in _NO_OBJECTION_STATUSES


def _parse_ts(value):
    if value is None:
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            return datetime.datetime.fromtimestamp(float(value), tz=datetime.timezone.utc)
        except Exception:
            return None
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    if text.endswith('Z') or text.endswith('z'):
        text = text[:-1] + '+00:00'
    try:
        dt = datetime.datetime.fromisoformat(text)
    except Exception:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.astimezone(datetime.timezone.utc)


def _consent_time_valid(consent, now=None):
    if now is None:
        now_dt = datetime.datetime.now(datetime.timezone.utc)
    elif isinstance(now, str):
        now_dt = _parse_ts(now)
        if now_dt is None:
            return False
    elif isinstance(now, datetime.datetime):
        now_dt = now if now.tzinfo is not None else now.replace(tzinfo=datetime.timezone.utc)
        now_dt = now_dt.astimezone(datetime.timezone.utc)
    else:
        return False
    for key in ('valid_until', 'expires_at'):
        raw = consent.get(key)
        if raw is None or raw == '':
            continue
        exp = _parse_ts(raw)
        if exp is None or now_dt >= exp:
            return False
    return True


def _consent_authorizes(consent, purpose, *, now=None):
    if not isinstance(consent, dict):
        return False
    if consent.get('revoked') or consent.get('deleted'):
        return False
    if not _consent_time_valid(consent, now):
        return False
    status = str(consent.get('status') or '').strip().lower()
    if status in _CONSENT_NEGATIVE or status not in _CONSENT_POSITIVE:
        return False
    scopes = set(consent.get('scope') or [])
    notice = _is_notice_consent(consent)
    if consent.get('person_id') is None:
        # A global notice consent must be bound to a concrete call/session and
        # may only cover the initial self-binding of a new acquaintance, or
        # continue to authorise matching for the template it was bound to.
        session_ref = consent.get('session_id') or consent.get('call_id')
        if not (isinstance(session_ref, str) and session_ref.strip()):
            return False
        if purpose in ('enroll', 'match'):
            return bool(notice and 'enroll' in scopes)
        return False
    if purpose == 'enroll':
        return 'enroll' in scopes
    if purpose == 'auto_update':
        return 'auto_update' in scopes
    if purpose == 'match':
        return bool(scopes & {'enroll', 'auto_update'})
    return False


_TOMBSTONE_KEYS = {'person_id', 'kind', 'tombstone', 'biometric', 'deleted_at',
                   'by', 'templates_deleted', 'consents_deleted'}


def _sanitize_tombstone(tomb, person_id=None, *, at=None):
    """Return a minimal, PII-free tombstone (no free-text fields survive)."""
    src = tomb if isinstance(tomb, dict) else {}
    out = {}
    pid = src.get('person_id') if isinstance(src.get('person_id'), str) and src.get('person_id') else person_id
    if pid is not None:
        out['person_id'] = pid
    out['kind'] = 'voiceprint_tombstone'
    out['tombstone'] = True
    out['biometric'] = False
    deleted_at = src.get('deleted_at') if isinstance(src.get('deleted_at'), str) and src.get('deleted_at') else at
    if deleted_at is not None:
        out['deleted_at'] = deleted_at
    by = src.get('by')
    out['by'] = by if by in ('owner', 'ledger', 'system') else 'ledger'
    for key in ('templates_deleted', 'consents_deleted'):
        val = src.get(key)
        out[key] = int(val) if isinstance(val, int) and not isinstance(val, bool) and val >= 0 else 0
    return out


def _channels_compatible(a, b):
    a = (a or 'default').strip().lower()
    b = (b or 'default').strip().lower()
    if a == b:
        return True
    return a in ('default', 'any', '') or b in ('default', 'any', '')


def _calib_key(model, version):
    return json.dumps([model, version], ensure_ascii=False, separators=(',', ':'))


def _valid_thresholds(threshold, margin_threshold):
    if isinstance(threshold, bool) or isinstance(margin_threshold, bool):
        raise ValidationError('thresholds must be numeric')
    if not isinstance(threshold, (int, float)) or not isinstance(margin_threshold, (int, float)):
        raise ValidationError('threshold and margin_threshold must be numeric')
    t = float(threshold)
    m = float(margin_threshold)
    if not math.isfinite(t) or t < -1.0 or t > 1.0:
        raise ValidationError('threshold must be within [-1, 1]')
    if not math.isfinite(m) or m < 0.0 or m > 2.0:
        raise ValidationError('margin_threshold must be within [0, 2]')
    return t, m


def _cosine(a, b):
    score = float(np.dot(a.astype(np.float64), b.astype(np.float64)))
    return max(-1.0, min(1.0, score))


def _stats(values):
    if not values:
        return None
    vals = [float(v) for v in values]
    return {
        'count': len(vals),
        'min': min(vals),
        'max': max(vals),
        'mean': sum(vals) / len(vals),
    }


def _parse_calibration_samples(samples, model, version):
    if samples is None:
        raise ValidationError('samples are required')
    raw_items = None
    if isinstance(samples, dict) and not any(k in samples for k in ('embedding', 'vector', 'features', 'embeddings')):
        raw_items = []
        for label, val in samples.items():
            if isinstance(val, np.ndarray) and val.ndim == 2:
                for row in val:
                    raw_items.append({'label': str(label), 'embedding': row})
            elif isinstance(val, (list, tuple)) and val and isinstance(val[0], (list, tuple, np.ndarray)) and not isinstance(val[0], (str, bytes)):
                for row in val:
                    raw_items.append({'label': str(label), 'embedding': row})
            else:
                raw_items.append({'label': str(label), 'embedding': val})
    else:
        try:
            raw_items = list(samples) if not isinstance(samples, dict) else [samples]
        except TypeError:
            raise ValidationError('samples must be an iterable')
    items = []
    for item in raw_items:
        if isinstance(item, dict) and isinstance(item.get('embeddings'), (list, tuple)) and item.get('embedding') is None:
            for emb in item.get('embeddings'):
                copy_item = dict(item)
                copy_item.pop('embeddings', None)
                copy_item['embedding'] = emb
                items.append(copy_item)
        else:
            items.append(item)
    if not items:
        raise ValidationError('at least one labelled sample is required')
    parsed = []
    for idx, item in enumerate(items):
        label = None
        embedding = None
        if isinstance(item, dict):
            for key in ('person_id', 'label', 'person', 'speaker_id', 'speaker', 'subject_id', 'id'):
                value = item.get(key)
                if value is not None and not isinstance(value, (dict, list, tuple)):
                    label = str(value)
                    break
            for key in ('embedding', 'vector', 'template', 'features'):
                if key in item:
                    embedding = item[key]
                    break
            if item.get('model') is not None and str(item.get('model')).strip() != model:
                raise ValidationError('sample %d has a different model' % idx)
            if item.get('model_version') is not None and _norm_version(item.get('model_version')) != version:
                raise ValidationError('sample %d has a different model_version' % idx)
        elif isinstance(item, (tuple, list)) and len(item) == 2:
            a, b = item
            if isinstance(a, (str, int)) and not isinstance(a, bool):
                label, embedding = str(a), b
            elif isinstance(b, (str, int)) and not isinstance(b, bool):
                label, embedding = str(b), a
            else:
                raise ValidationError('sample %d must be (label, embedding)' % idx)
        else:
            raise ValidationError('sample %d must be a mapping or (label, embedding)' % idx)
        if not label:
            raise ValidationError('sample %d has no label' % idx)
        parsed.append((label, _normalize_embedding(embedding, field='sample[%d].embedding' % idx)))
    return parsed


def _derive_calibration(parsed):
    genuine = []
    impostor = []
    by_label = {}
    for idx, (label, vec) in enumerate(parsed):
        by_label.setdefault(label, []).append(idx)
    n = len(parsed)
    for i in range(n):
        li, vi = parsed[i]
        for j in range(i + 1, n):
            lj, vj = parsed[j]
            s = _cosine(vi, vj)
            if li == lj:
                genuine.append(s)
            else:
                impostor.append(s)
    margins = []
    for i in range(n):
        li, vi = parsed[i]
        best_same = None
        best_diff = None
        for j in range(n):
            if i == j:
                continue
            lj, vj = parsed[j]
            s = _cosine(vi, vj)
            if lj == li:
                if best_same is None or s > best_same:
                    best_same = s
            else:
                if best_diff is None or s > best_diff:
                    best_diff = s
        if best_same is not None and best_diff is not None:
            margins.append(best_same - best_diff)
    return genuine, impostor, margins


def _derive_threshold(genuine, impostor):
    if not genuine or not impostor:
        raise CalibrationError('need both same-person and different-person pairs to derive a threshold')
    gmax, imin = max(genuine), min(impostor)
    imax, gmin = max(impostor), min(genuine)
    if imax < gmin:
        return float((imax + gmin) / 2.0)
    values = sorted(set(genuine + impostor))
    candidates = []
    for a, b in zip(values, values[1:]):
        candidates.append((a + b) / 2.0)
    candidates.extend(values)
    best_t = None
    best_ba = -1.0
    for t in candidates:
        tpr = sum(1 for s in genuine if s >= t) / float(len(genuine))
        tnr = sum(1 for s in impostor if s < t) / float(len(impostor))
        ba = 0.5 * (tpr + tnr)
        if ba > best_ba + 1e-12 or (abs(ba - best_ba) <= 1e-12 and best_t is not None and t > best_t):
            best_ba, best_t = ba, t
    return float(best_t if best_t is not None else (imax + gmin) / 2.0)


def _derive_margin_threshold(margins):
    if not margins:
        raise CalibrationError('need repeated samples per person plus another identity to derive a margin threshold')
    vals = sorted(margins)
    idx = int(0.10 * (len(vals) - 1))
    return float(max(0.0, min(2.0, vals[idx])))


def _public_consent(consent):
    if not isinstance(consent, dict):
        return {}
    out = copy.deepcopy(consent)
    out.setdefault('consent_id', out.get('id'))
    return out


def _public_tombstone(tomb):
    if not isinstance(tomb, dict):
        return None
    return _sanitize_tombstone(tomb, tomb.get('person_id'))


class VoiceprintCustody:
    """Local, consent-gated custody of voiceprint templates and metadata."""

    def __init__(self, data_root=None, *, min_quality=DEFAULT_MIN_QUALITY):
        self.data_root = _resolve_data_root(data_root)
        self.dir = os.path.join(self.data_root, 'state', 'social', 'voiceprints')
        self.voiceprints_dir = self.dir
        self.templates_dir = os.path.join(self.dir, 'templates')
        self.ledger_path = os.path.join(self.dir, 'custody.jsonl')
        self.custody_path = self.ledger_path
        self.calibration_path = os.path.join(self.dir, 'calibration.json')
        self._lock_path = os.path.join(self.dir, '.lock')
        try:
            min_q = _normalize_quality(min_quality, required=True)
        except ValidationError as exc:
            raise ValidationError('min_quality must be within [0, 1]') from exc
        self.min_quality = min_q
        self.min_update_quality = min_q

    # ------------------------------------------------------------------ locking / replay
    def _lock(self):
        return _FileLock(self.dir)

    def _empty_state(self):
        return {
            'consents': {},
            'templates': {},
            'person_states': {},
            'merges': {},
            'processed_ledger': {},
            'tombstones': {},
            'rejected_candidates': {},
            'merge_proposals': {},
            'last_match_at': None,
            'last_match': None,
            '_event_ids': set(),
            '_events_by_id': {},
            '_last_seq': 0,
        }

    def _load_state(self):
        state = self._empty_state()
        if not os.path.exists(self.ledger_path):
            return state
        try:
            with open(self.ledger_path, 'r', encoding='utf-8') as fh:
                raw_lines = fh.readlines()
        except FileNotFoundError:
            return state
        for lineno, line in enumerate(raw_lines, 1):
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except Exception as exc:
                raise CustodyError('corrupt custody ledger at line %d: %s' % (lineno, exc))
            if not isinstance(ev, dict) or not ev.get('id'):
                raise CustodyError('invalid custody ledger event at line %d' % lineno)
            eid = str(ev['id'])
            if eid in state['_event_ids']:
                # Duplicate event id in an append-only file is ignored (idempotent replay).
                continue
            state['_event_ids'].add(eid)
            state['_events_by_id'][eid] = ev
            try:
                seq = int(ev.get('seq') or 0)
            except Exception:
                seq = 0
            if seq > state['_last_seq']:
                state['_last_seq'] = seq
            self._apply_event(state, ev)
        return state

    def _append_locked(self, state, kind, payload, *, event_id=None, at=None):
        at = at or _now_iso()
        eid = str(event_id) if event_id is not None else 'vpe_' + uuid.uuid4().hex[:20]
        if event_id is not None and eid in state['_event_ids']:
            return state['_events_by_id'][eid], False
        seq = int(state['_last_seq']) + 1
        event = {'id': eid, 'seq': seq, 'at': at, 'kind': kind, 'payload': payload}
        line = json.dumps(event, ensure_ascii=False, separators=(',', ':'), sort_keys=False)
        os.makedirs(self.dir, exist_ok=True)
        with open(self.ledger_path, 'a', encoding='utf-8', newline='\n') as fh:
            fh.write(line + '\n')
            fh.flush()
            os.fsync(fh.fileno())
        state['_event_ids'].add(eid)
        state['_events_by_id'][eid] = event
        state['_last_seq'] = seq
        self._apply_event(state, event)
        return event, True

    @staticmethod
    def _init_template_rec(rec):
        rec.setdefault('model_version', '')
        if rec.get('model_version') is None:
            rec['model_version'] = ''
        rec['model_version'] = _norm_version(rec.get('model_version'))
        rec.setdefault('channel', 'default')
        if not rec.get('channel'):
            rec['channel'] = 'default'
        rec.setdefault('merge_history', [])
        rec.setdefault('bind_status', rec.get('status', 'confirmed'))
        rec.setdefault('version', 1)
        rec.setdefault('superseded_by', None)
        rec.setdefault('supersedes', None)
        rec.setdefault('quarantined', False)
        rec.setdefault('last_used_at', None)
        rec.setdefault('evidence_ref', None)
        return rec

    @staticmethod
    def _set_lifecycle(rec, lifecycle, status):
        rec['lifecycle'] = lifecycle
        rec['status'] = status
        rec['active'] = (lifecycle == 'active')
        rec['quarantined'] = (lifecycle == 'quarantined')

    def _apply_event(self, state, ev):
        kind = ev.get('kind')
        payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
        at = ev.get('at') or payload.get('at') or _now_iso()
        if kind == 'consent.recorded':
            rec = payload.get('consent') if isinstance(payload.get('consent'), dict) else payload
            if isinstance(rec, dict) and rec.get('id'):
                rec = copy.deepcopy(rec)
                rec.setdefault('consent_id', rec['id'])
                rec.setdefault('revoked', False)
                rec.setdefault('revoked_at', None)
                rec.setdefault('revoked_by', None)
                rec.setdefault('scope', [])
                state['consents'][rec['id']] = rec
        elif kind == 'consent.revoked':
            rec = state['consents'].get(payload.get('consent_id'))
            if rec:
                rec['revoked'] = True
                rec['revoked_at'] = payload.get('revoked_at') or at
                rec['revoked_by'] = payload.get('by')
                if not rec.get('previous_status'):
                    rec['previous_status'] = rec.get('status')
                rec['status'] = 'revoked'
        elif kind in ('template.enrolled', 'template.versioned'):
            rec = payload.get('template')
            if isinstance(rec, dict) and rec.get('id'):
                rec = copy.deepcopy(rec)
                self._init_template_rec(rec)
                if kind == 'template.versioned':
                    old_id = payload.get('old_template_id') or rec.get('supersedes')
                    if old_id:
                        rec.setdefault('supersedes', old_id)
                        old = state['templates'].get(old_id)
                        if old is not None:
                            old['superseded_by'] = rec['id']
                            old['superseded_at'] = at
                            self._set_lifecycle(old, 'superseded', 'superseded')
                self._set_lifecycle(rec, 'active', rec.get('bind_status', 'confirmed'))
                rec['quarantined'] = False
                rec['active'] = True
                state['templates'][rec['id']] = rec
                if kind == 'template.enrolled' and rec.get('writer') == 'owner':
                    state['rejected_candidates'].pop(rec.get('person_id'), None)
        elif kind == 'template.rolled_back':
            restored = state['templates'].get(payload.get('restored_template_id'))
            retired = state['templates'].get(payload.get('retired_template_id'))
            if restored is not None:
                restored['superseded_by'] = None
                restored['quarantined'] = False
                restored['rolled_back_at'] = at
                restored['rolled_back_by'] = payload.get('by')
                self._set_lifecycle(restored, 'active', restored.get('bind_status', 'confirmed'))
            if retired is not None and retired is not restored:
                retired['superseded_by'] = None
                retired['rolled_back_by'] = restored.get('id') if restored else None
                retired['rolled_back_at'] = at
                self._set_lifecycle(retired, 'rolled_back', 'rolled_back')
        elif kind == 'template.quarantined':
            rec = state['templates'].get(payload.get('template_id'))
            if rec is not None:
                prev = rec.get('lifecycle')
                if prev != 'quarantined':
                    rec['prev_lifecycle'] = prev
                rec['quarantined'] = True
                rec['quarantine_reason'] = payload.get('reason', '')
                rec['quarantined_at'] = payload.get('at') or at
                rec['quarantined_by'] = payload.get('by')
                if payload.get('candidate_level'):
                    rec['quarantined_candidate_person_id'] = payload.get('candidate_person_id')
                self._set_lifecycle(rec, 'quarantined', 'quarantined')
        elif kind == 'template.bound':
            rec = state['templates'].get(payload.get('template_id'))
            if rec is not None:
                rec['person_id'] = payload.get('person_id')
                rec['consent_id'] = payload.get('consent_id')
                rec['bind_status'] = 'confirmed'
                rec['bind'] = 'owner_confirm'
                rec['bound_at'] = payload.get('at') or at
                rec['bound_by'] = payload.get('by')
                rec['bind_basis'] = payload.get('basis', '')
                rec['quarantined'] = False
                rec['quarantine_reason'] = None
                rec['superseded_by'] = None
                rec['split_pending_owner'] = False
                self._set_lifecycle(rec, 'active', 'confirmed')
                state['rejected_candidates'].pop(rec.get('person_id'), None)
        elif kind == 'template.unbound':
            for tid in payload.get('template_ids') or []:
                rec = state['templates'].get(tid)
                if rec is None:
                    continue
                rec['unbound_at'] = payload.get('at') or at
                rec['unbound_by'] = payload.get('by')
                self._set_lifecycle(rec, 'unbound', 'unbound')
        elif kind == 'candidate.rejected':
            pid = payload.get('person_id')
            if pid:
                state['rejected_candidates'][pid] = {
                    'person_id': pid,
                    'reason': payload.get('reason', ''),
                    'by': payload.get('by'),
                    'at': payload.get('at') or at,
                }
        elif kind in ('person.voiceprints_deleted', 'ledger.person_deleted'):
            pid = payload.get('person_id')
            for tid in payload.get('template_ids') or []:
                state['templates'].pop(tid, None)
            for cid in payload.get('consent_ids') or []:
                state['consents'].pop(cid, None)
            tomb = _sanitize_tombstone(payload.get('tombstone'), pid, at=at)
            state['tombstones'][pid] = copy.deepcopy(tomb)
            state['rejected_candidates'].pop(pid, None)
            if payload.get('source') == 'ledger' or kind == 'ledger.person_deleted':
                prev = state['person_states'].get(pid) or {}
                state['person_states'][pid] = {
                    'status': 'deleted',
                    'merged_into': None,
                    'deleted_at': tomb.get('deleted_at') or at,
                    'updated_at': at,
                }
        elif kind == 'match.recorded':
            state['last_match_at'] = payload.get('at') or at
            state['last_match'] = {
                'at': payload.get('at') or at,
                'decision': payload.get('decision'),
                'person_id': payload.get('person_id'),
                'template_id': payload.get('template_id'),
                'score': payload.get('score'),
                'margin': payload.get('margin'),
            }
            tid = payload.get('template_id') or payload.get('top_template_id')
            if tid and tid in state['templates']:
                state['templates'][tid]['last_used_at'] = payload.get('at') or at
            pid = payload.get('person_id') or payload.get('top_person_id')
            if pid:
                st = state['person_states'].setdefault(pid, {'status': 'active', 'merged_into': None})
                st['last_match_at'] = payload.get('at') or at
        elif kind == 'update.rejected':
            state['last_update_rejection'] = copy.deepcopy(payload)
        elif kind == 'calibration.recorded':
            state['last_calibration_event'] = copy.deepcopy(payload)
        elif kind == 'ledger.person_archived':
            pid = payload.get('person_id')
            if pid:
                st = state['person_states'].setdefault(pid, {'status': 'active', 'merged_into': None})
                if st.get('status') in (None, 'active', 'archived'):
                    st['status'] = 'archived'
                st['archived_at'] = payload.get('archived_at') or at
                st['updated_at'] = at
        elif kind == 'ledger.person_restored':
            pid = payload.get('person_id')
            if pid:
                st = state['person_states'].get(pid)
                if st is not None and st.get('status') == 'archived':
                    st['status'] = 'active'
                    st['restored_at'] = payload.get('restored_at') or at
                    st['updated_at'] = at
        elif kind == 'ledger.person_merged':
            target = payload.get('target_id')
            sources = list(payload.get('source_ids') or [])
            merge_id = payload.get('merge_id')
            ledger_event_id = payload.get('ledger_event_id')
            template_moves = list(payload.get('template_moves') or [])
            consent_moves = list(payload.get('consent_moves') or [])
            for source in sources:
                st = state['person_states'].setdefault(source, {'status': 'active', 'merged_into': None})
                st['status'] = 'merged'
                st['merged_into'] = target
                st['merged_at'] = at
                st['merge_id'] = merge_id
                st['updated_at'] = at
            if target:
                state['person_states'].setdefault(target, {'status': 'active', 'merged_into': None})
            for move in template_moves:
                tid = move.get('template_id')
                rec = state['templates'].get(tid)
                if rec is None:
                    continue
                rec['person_id'] = target
                rec['merged_from'] = rec.get('merged_from') or move.get('from_person_id')
                rec.setdefault('merge_history', []).append({
                    'merge_id': merge_id,
                    'ledger_event_id': ledger_event_id,
                    'source_person_id': move.get('from_person_id'),
                    'target_id': target,
                    'at': at,
                })
            for move in consent_moves:
                con = state['consents'].get(move.get('consent_id'))
                if con is not None:
                    con['person_id'] = target
            for tid in payload.get('quarantine_template_ids') or []:
                rec = state['templates'].get(tid)
                if rec is not None:
                    prev = rec.get('lifecycle')
                    if prev != 'quarantined':
                        rec['prev_lifecycle'] = prev
                    rec['quarantine_reason'] = 'merge_target_deleted'
                    rec['quarantined_at'] = at
                    rec['quarantined_by'] = 'ledger'
                    self._set_lifecycle(rec, 'quarantined', 'quarantined')
            if merge_id:
                prior = state['merges'].get(merge_id)
                merge_rec = {
                    'merge_id': merge_id,
                    'ledger_event_id': ledger_event_id or (prior or {}).get('ledger_event_id'),
                    'merge_event_id': payload.get('merge_event_id') or (prior or {}).get('merge_event_id'),
                    'decision_event_id': payload.get('decision_event_id') or (prior or {}).get('decision_event_id'),
                    'proposal_id': payload.get('proposal_id') or (prior or {}).get('proposal_id'),
                    'source_ids': sources,
                    'target_id': target,
                    'at': at,
                    'moved_template_ids': [m.get('template_id') for m in template_moves],
                    'template_moves': copy.deepcopy(template_moves),
                    'migrated_consents': copy.deepcopy(consent_moves),
                    'split': bool((prior or {}).get('split', False)),
                }
                if isinstance(prior, dict):
                    merge_rec['moved_template_ids'] = list(prior.get('moved_template_ids') or [])
                    merge_rec['template_moves'] = copy.deepcopy(prior.get('template_moves') or [])
                    known_tids = {m.get('template_id') for m in merge_rec['template_moves']}
                    for move in template_moves:
                        if move.get('template_id') not in known_tids:
                            merge_rec['template_moves'].append(copy.deepcopy(move))
                            merge_rec['moved_template_ids'].append(move.get('template_id'))
                            known_tids.add(move.get('template_id'))
                    merge_rec['migrated_consents'] = copy.deepcopy(prior.get('migrated_consents') or [])
                    known_cids = {m.get('consent_id') for m in merge_rec['migrated_consents']}
                    for move in consent_moves:
                        if move.get('consent_id') not in known_cids:
                            merge_rec['migrated_consents'].append(copy.deepcopy(move))
                            known_cids.add(move.get('consent_id'))
                    for key in ('split_event_id', 'split_at'):
                        if key in prior:
                            merge_rec[key] = prior[key]
                state['merges'][merge_id] = merge_rec
                for alias in (merge_id, ledger_event_id, payload.get('merge_event_id'),
                              payload.get('decision_event_id'), payload.get('proposal_id')):
                    if alias:
                        state['merges'][str(alias)] = merge_rec
        elif kind == 'ledger.merge_proposed':
            pid = payload.get('proposal_id')
            if isinstance(pid, str) and pid:
                state['merge_proposals'][pid] = {
                    'proposal_id': pid,
                    'source_ids': list(payload.get('source_ids') or []),
                    'target_id': payload.get('target_id'),
                    'event_id': payload.get('ledger_event_id'),
                    'at': at,
                }
        elif kind == 'ledger.person_split':
            ref = payload.get('merge_event_id')
            merge_id = payload.get('merge_id')
            merge_rec = None
            if merge_id:
                merge_rec = state['merges'].get(merge_id)
            if merge_rec is None and ref:
                merge_rec = state['merges'].get(ref)
            for pid in payload.get('restored_person_ids') or []:
                st = state['person_states'].get(pid)
                if st is not None and st.get('status') in ('merged', 'active') and st.get('merged_into') == payload.get('target_id'):
                    st['status'] = 'active'
                    st['merged_into'] = None
                    st['restored_at'] = at
                    st['updated_at'] = at
            for tid in payload.get('quarantined_template_ids') or []:
                rec = state['templates'].get(tid)
                if rec is None:
                    continue
                prev = rec.get('lifecycle')
                if prev != 'quarantined':
                    rec['prev_lifecycle'] = prev
                rec['quarantine_reason'] = 'person_split_pending_owner'
                rec['quarantined_at'] = at
                rec['quarantined_by'] = 'ledger'
                rec['split_pending_owner'] = True
                self._set_lifecycle(rec, 'quarantined', 'quarantined')
            for item in payload.get('consent_restorations') or []:
                con = state['consents'].get(item.get('consent_id'))
                if con is not None:
                    con['person_id'] = item.get('to_person_id')
            if merge_rec is not None:
                merge_rec['split'] = True
                merge_rec['split_event_id'] = payload.get('ledger_event_id') or ev.get('id')
                merge_rec['split_at'] = at
                if payload.get('merge_event_id') is not None:
                    merge_rec['merge_event_id'] = merge_rec.get('merge_event_id') or payload.get('merge_event_id')
        elif kind == 'ledger.observed':
            pass
        # Track processed social ledger events (idempotent syncing).
        ledger_eid = payload.get('ledger_event_id')
        if ledger_eid and (kind.startswith('ledger.') or kind in ('person.voiceprints_deleted',)):
            state['processed_ledger'][str(ledger_eid)] = {
                'ledger_event_id': str(ledger_eid),
                'ledger_kind': payload.get('ledger_kind'),
                'outcome': payload.get('outcome', 'applied'),
                'at': at,
            }

    # ------------------------------------------------------------------ vector IO helpers
    def _vector_path(self, template_id):
        if not isinstance(template_id, str) or '/' in template_id or '\\' in template_id or template_id in ('.', '..'):
            raise ValidationError('invalid template id')
        base = os.path.abspath(self.templates_dir)
        path = os.path.abspath(os.path.join(base, template_id + '.npy'))
        if os.path.commonpath([base, path]) != base:
            raise ValidationError('invalid template path')
        return path

    def _save_vector(self, template_id, arr):
        _atomic_save_npy(self._vector_path(template_id), arr)

    def _remove_vector(self, template_id):
        path = self._vector_path(template_id)
        try:
            os.remove(path)
        except FileNotFoundError:
            pass

    def _load_vector(self, template_id):
        path = self._vector_path(template_id)
        if not os.path.exists(path):
            return None
        try:
            arr = np.load(path, allow_pickle=False)
        except Exception:
            return None
        if not isinstance(arr, np.ndarray) or arr.ndim != 1 or arr.size == 0:
            return None
        if arr.dtype.kind not in ('f', 'i', 'u'):
            return None
        out = arr.astype(np.float32, copy=False)
        if not np.all(np.isfinite(out)):
            return None
        return out

    # ------------------------------------------------------------------ public projections
    @staticmethod
    def _public_template(rec):
        if not isinstance(rec, dict):
            return {}
        out = copy.deepcopy(rec)
        out.setdefault('template_id', out.get('id'))
        out.setdefault('bind_status', out.get('status'))
        out.setdefault('quarantined', False)
        out.setdefault('active', out.get('lifecycle') == 'active')
        return out

    @staticmethod
    def _global_consent_blocked(state, rec):
        """A later global refusal overrides earlier global notice consents."""
        seen = False
        ref = rec.get('notice_ref')
        sid = rec.get('session_id') or rec.get('call_id')
        for other in state['consents'].values():
            if other.get('person_id') is not None:
                continue
            if other is rec:
                seen = True
                continue
            if not seen:
                continue
            status = str(other.get('status') or '').strip().lower()
            if other.get('revoked') or status not in _CONSENT_NEGATIVE:
                continue
            oref = other.get('notice_ref')
            osid = other.get('session_id') or other.get('call_id')
            if (oref is None and osid is None) or (oref is not None and oref == ref) or (osid is not None and osid == sid):
                return True
        return False

    @staticmethod
    def _person_consent_blocked_after(state, person_id, rec):
        seen = False
        for other in state['consents'].values():
            if other.get('person_id') != person_id:
                continue
            if other is rec:
                seen = True
                continue
            if not seen:
                continue
            status = str(other.get('status') or '').strip().lower()
            if not other.get('revoked') and status in _CONSENT_NEGATIVE:
                return True
        return False

    def _select_consent(self, state, person_id, consent_id, purpose, *, session_id=None, bind=None, status=None):
        if consent_id is not None:
            if not isinstance(consent_id, str) or not consent_id:
                raise ConsentError('invalid consent id')
            rec = state['consents'].get(consent_id)
            if rec is None:
                raise ConsentError('consent not found: %s' % consent_id)
            owner_pid = rec.get('person_id')
            if owner_pid not in (person_id, None):
                raise ConsentError('consent belongs to another person')
            if owner_pid is None:
                if self._global_consent_blocked(state, rec):
                    raise ConsentError('global notice consent was overridden by a later refusal')
                # Global notices never authorise ordinary enrollment, confirmation,
                # auto-update, or arbitrary matching.  They only cover an explicit
                # self_initial acquaintance/pending enrollment in the same session.
                if purpose != 'enroll':
                    raise ConsentError('a global notice consent cannot authorise %s; use person-level consent' % purpose)
                if not _is_notice_consent(rec) or 'enroll' not in (rec.get('scope') or []):
                    raise ConsentError('consent does not authorise enroll')
                if bind != 'self_initial' or status not in ('acquaintance', 'pending'):
                    raise ConsentError('a global notice consent only authorises self_initial acquaintance/pending enrollment')
                cons_session = rec.get('session_id') or rec.get('call_id')
                if not (isinstance(cons_session, str) and cons_session.strip()):
                    raise ConsentError('global notice consent is not bound to a session')
                if not isinstance(session_id, str) or not session_id.strip() or session_id != cons_session:
                    raise ConsentError('enrollment session does not match consent session')
                for tmpl in state['templates'].values():
                    if tmpl.get('consent_id') == rec['id'] and tmpl.get('person_id') != person_id:
                        raise ConsentError('global notice consent already bound to another person')
                if not _consent_authorizes(rec, purpose):
                    raise ConsentError('consent does not authorise %s' % purpose)
                return rec
            if self._person_consent_blocked_after(state, owner_pid, rec):
                raise ConsentError('consent was overridden by a later refusal')
            if not _consent_authorizes(rec, purpose):
                raise ConsentError('consent does not authorise %s' % purpose)
            return rec
        # Default selection only considers the person's own valid consents; global
        # person_id=None notices are never a fallback.
        person_consents = [r for r in state['consents'].values() if r.get('person_id') == person_id]
        last_negative = -1
        for idx, rec in enumerate(person_consents):
            st = str(rec.get('status') or '').strip().lower()
            if st in _CONSENT_NEGATIVE:
                last_negative = idx
        candidates = [rec for rec in person_consents[last_negative + 1:]
                      if _consent_authorizes(rec, purpose)]
        if candidates:
            return candidates[-1]
        return None

    @staticmethod
    def _person_state(state, pid):
        return state['person_states'].get(pid) or {'status': 'active', 'merged_into': None}

    def _auto_learn_allowed(self, state, pid):
        if not pid:
            return False
        if pid in state['rejected_candidates']:
            return False
        if self._person_state(state, pid).get('status', 'active') != 'active':
            return False
        person_consents = {c.get('id'): c for c in state['consents'].values() if c.get('person_id') == pid}
        has_auto_consent = any(_consent_authorizes(c, 'auto_update') for c in person_consents.values())
        for rec in state['templates'].values():
            if rec.get('person_id') != pid:
                continue
            if rec.get('lifecycle') != 'active' or not rec.get('active') or rec.get('quarantined'):
                continue
            if rec.get('bind_status') != 'confirmed':
                continue
            con = state['consents'].get(rec.get('consent_id'))
            if not _consent_authorizes(con, 'match'):
                continue
            if has_auto_consent or _consent_authorizes(con, 'auto_update'):
                return True
        return False

    def _person_summary(self, state, pid):
        all_templates = [t for t in state['templates'].values() if t.get('person_id') == pid]
        all_templates.sort(key=lambda t: (t.get('created_at') or '', str(t.get('version', 0)), t.get('id') or ''))
        tpls = [self._public_template(t) for t in all_templates]
        consent_ids = {c['id'] for c in state['consents'].values() if c.get('person_id') == pid}
        for t in all_templates:
            cid = t.get('consent_id')
            con = state['consents'].get(cid) if cid else None
            if con is not None and con.get('person_id') in (pid, None):
                consent_ids.add(cid)
        consents = [c for c in state['consents'].values() if c.get('id') in consent_ids]
        consents_public = [_public_consent(c) for c in consents]
        counts = {
            'total': len(all_templates),
            'active': 0,
            'confirmed': 0,
            'acquaintance': 0,
            'pending': 0,
            'quarantined': 0,
            'superseded': 0,
            'unbound': 0,
            'rolled_back': 0,
        }
        last_used_candidates = []
        for t in all_templates:
            lc = t.get('lifecycle')
            if lc in counts:
                counts[lc] += 1
            if lc == 'active':
                bs = t.get('bind_status')
                if bs in counts:
                    counts[bs] += 1
            if t.get('last_used_at'):
                last_used_candidates.append(t.get('last_used_at'))
        pstate = state['person_states'].get(pid) or {'status': 'active', 'merged_into': None}
        if pstate.get('last_match_at'):
            last_used_candidates.append(pstate.get('last_match_at'))
        auto_update_consent = any(_consent_authorizes(c, 'auto_update') for c in consents)
        consent_status = 'none'
        if consents:
            if any(_consent_authorizes(c, 'match') or (str(c.get('status', '')).lower() in _CONSENT_POSITIVE and not c.get('revoked')) for c in consents):
                consent_status = 'granted'
            elif any(c.get('revoked') for c in consents):
                consent_status = 'revoked'
            else:
                consent_status = 'denied'
        allowed = self._auto_learn_allowed(state, pid)
        tomb = state['tombstones'].get(pid)
        return {
            'person_id': pid,
            'templates': tpls,
            'template_count': len(all_templates),
            'active_template_count': counts['active'],
            'template_counts': counts,
            'consents': consents_public,
            'consent': _public_consent(consents[-1]) if consents else None,
            'consent_count': len(consents),
            'consent_status': consent_status,
            'auto_update_consent': auto_update_consent,
            'auto_learn_allowed': allowed,
            'auto_update_allowed': allowed,
            'auto_learn': allowed,
            'person_status': pstate.get('status', 'active'),
            'merged_into': pstate.get('merged_into'),
            'last_used_at': max(last_used_candidates) if last_used_candidates else None,
            'last_match_at': pstate.get('last_match_at'),
            'rejected_candidate': pid in state['rejected_candidates'],
            'tombstoned': tomb is not None,
            'tombstone': _public_tombstone(tomb),
        }

    def status(self, person_id=None):
        if person_id is not None:
            pid = _validate_person_id(person_id)
        if os.path.exists(self.ledger_path):
            if os.path.exists(self._lock_path):
                with self._lock():
                    state = self._load_state()
            else:
                state = self._load_state()
        else:
            state = self._empty_state()
        if person_id is not None:
            return self._person_summary(state, pid)
        pids = set()
        for rec in state['templates'].values():
            if rec.get('person_id'):
                pids.add(rec['person_id'])
        for rec in state['consents'].values():
            if rec.get('person_id'):
                pids.add(rec['person_id'])
        pids.update(state['person_states'].keys())
        pids.update(state['rejected_candidates'].keys())
        pids.update(state['tombstones'].keys())
        persons = {pid: self._person_summary(state, pid) for pid in sorted(pids)}
        total = sum(p['template_count'] for p in persons.values())
        active = sum(p['active_template_count'] for p in persons.values())
        counts = {
            'total': total,
            'active': active,
            'confirmed': sum(p['template_counts']['confirmed'] for p in persons.values()),
            'acquaintance': sum(p['template_counts']['acquaintance'] for p in persons.values()),
            'pending': sum(p['template_counts']['pending'] for p in persons.values()),
            'quarantined': sum(p['template_counts']['quarantined'] for p in persons.values()),
            'superseded': sum(p['template_counts']['superseded'] for p in persons.values()),
            'unbound': sum(p['template_counts']['unbound'] for p in persons.values()),
        }
        tombstones = [_public_tombstone(t) for t in state['tombstones'].values()]
        return {
            'schema_version': 1,
            'person_count': len(persons),
            'template_count': total,
            'total_templates': total,
            'active_templates': active,
            'active_template_count': active,
            'template_counts': counts,
            'consent_count': len(state['consents']),
            'tombstone_count': len(tombstones),
            'tombstones': tombstones,
            'persons': persons,
            'auto_learn_allowed_person_ids': [pid for pid, p in persons.items() if p['auto_learn_allowed']],
            'last_match_at': state.get('last_match_at'),
            'calibration_available': os.path.exists(self.calibration_path),
        }

    def get_template(self, template_id):
        if not isinstance(template_id, str) or not template_id:
            raise ValidationError('template_id must be a non-empty string')
        if os.path.exists(self.ledger_path):
            if os.path.exists(self._lock_path):
                with self._lock():
                    state = self._load_state()
            else:
                state = self._load_state()
        else:
            state = self._empty_state()
        rec = state['templates'].get(template_id)
        return self._public_template(rec) if rec is not None else None

    # ------------------------------------------------------------------ consent
    def record_consent(self, person_id=None, *, status='granted', scope=('enroll', 'auto_update'),
                       method='explicit_in_call', by='owner', evidence=None, subject_label=None,
                       notice_ref=None, session_id=None, call_id=None, valid_until=None,
                       expires_at=None, event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may record consent')
        pid = _validate_person_id(person_id, allow_none=True)
        if not isinstance(status, str) or not status.strip():
            raise ValidationError('status must be a non-empty string')
        st = status.strip().lower()
        if st not in _CONSENT_POSITIVE and st not in _CONSENT_NEGATIVE:
            raise ValidationError('unknown consent status: %s' % status)
        scopes = _normalize_scope(scope)
        if not isinstance(method, str) or not method.strip():
            raise ValidationError('method must be a non-empty string')
        method = method.strip()
        if subject_label is not None and not isinstance(subject_label, str):
            raise ValidationError('subject_label must be a string or None')
        if notice_ref is not None and not isinstance(notice_ref, str):
            raise ValidationError('notice_ref must be a string or None')
        if session_id is not None and not isinstance(session_id, str):
            raise ValidationError('session_id must be a string or None')
        if call_id is not None and not isinstance(call_id, str):
            raise ValidationError('call_id must be a string or None')
        sid = session_id.strip() if isinstance(session_id, str) and session_id.strip() else None
        cid_call = call_id.strip() if isinstance(call_id, str) and call_id.strip() else None
        effective_session = sid or cid_call
        for label, value in (('valid_until', valid_until), ('expires_at', expires_at)):
            if value is None:
                continue
            if not isinstance(value, str) or _parse_ts(value) is None:
                raise ValidationError('%s must be an ISO timestamp string or None' % label)
        if (pid is None and st in _CONSENT_POSITIVE
                and (method.strip().lower() in _NOTICE_METHODS or st in _NO_OBJECTION_STATUSES)
                and not effective_session):
            raise ValidationError('a global call/room notice consent requires a non-empty session_id or call_id')
        if at is not None and not isinstance(at, str):
            raise ValidationError('at must be an ISO timestamp string')
        with self._lock():
            state = self._load_state()
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                cons = ev.get('payload', {}).get('consent') if isinstance(ev.get('payload'), dict) else None
                if isinstance(cons, dict):
                    return _public_consent(state['consents'].get(cons.get('id'), cons))
            ts = at or _now_iso()
            cid = 'vc_' + uuid.uuid4().hex[:16]
            rec = {
                'id': cid,
                'consent_id': cid,
                'person_id': pid,
                'status': st,
                'scope': scopes,
                'method': method,
                'by': by,
                'evidence': copy.deepcopy(evidence),
                'subject_label': subject_label,
                'notice_ref': notice_ref,
                'session_id': effective_session,
                'call_id': cid_call,
                'valid_until': valid_until,
                'expires_at': expires_at,
                'recorded_at': ts,
                'revoked': False,
                'revoked_at': None,
                'revoked_by': None,
            }
            self._append_locked(state, 'consent.recorded', {'consent': copy.deepcopy(rec)}, event_id=event_id, at=ts)
            if st in _CONSENT_NEGATIVE and pid is not None:
                to_revoke = [c['id'] for c in state['consents'].values()
                             if c.get('person_id') == pid and not c.get('revoked') and c['id'] != cid
                             and str(c.get('status', '')).lower() in _CONSENT_POSITIVE]
                for old_cid in to_revoke:
                    self._append_locked(state, 'consent.revoked', {
                        'consent_id': old_cid, 'by': by, 'revoked_at': ts,
                        'reason': 'later_consent_status_' + st,
                    }, at=ts)
            elif st in _CONSENT_NEGATIVE and pid is None:
                # A global refusal withdraws old active global notice consents AND
                # any per-person consents derived from call/room notices (M-8).
                # Explicit owner grants (granted/explicit_in_call etc.) are left
                # untouched; only notice-method consent records are covered.
                match_all = notice_ref is None and effective_session is None
                to_revoke = []
                for c in state['consents'].values():
                    if c.get('revoked') or c['id'] == cid:
                        continue
                    if str(c.get('status', '')).lower() not in _CONSENT_POSITIVE:
                        continue
                    c_ref = c.get('notice_ref')
                    c_sess = c.get('session_id') or c.get('call_id')
                    matched = match_all
                    if notice_ref is not None and c_ref == notice_ref:
                        matched = True
                    if effective_session is not None and c_sess == effective_session:
                        matched = True
                    if c.get('person_id') is not None:
                        # Per-person consent: only call-notice derived records are
                        # withdrawn by a global refusal; formal explicit owner
                        # grants (e.g. method explicit_in_call / owner_confirmed_in_call)
                        # are not notice-derived and remain valid unless separately
                        # revoked by the owner or a per-person refusal.
                        method = str(c.get('method') or '').strip().lower()
                        if method not in _NOTICE_METHODS:
                            continue
                        if not matched:
                            continue
                    if matched:
                        to_revoke.append(c['id'])
                for old_cid in to_revoke:
                    self._append_locked(state, 'consent.revoked', {
                        'consent_id': old_cid, 'by': by, 'revoked_at': ts,
                        'reason': 'later_consent_status_' + st,
                    }, at=ts)
            return _public_consent(state['consents'][cid])

    def revoke_consent(self, consent_id, by='owner', *, event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may revoke consent')
        if not isinstance(consent_id, str) or not consent_id:
            raise ValidationError('consent_id must be a non-empty string')
        if at is not None and not isinstance(at, str):
            raise ValidationError('at must be an ISO timestamp string')
        with self._lock():
            state = self._load_state()
            rec = state['consents'].get(consent_id)
            if rec is None:
                raise NotFoundError('consent not found: %s' % consent_id)
            if rec.get('revoked'):
                return _public_consent(rec)
            if event_id is not None and str(event_id) in state['_event_ids']:
                return _public_consent(rec)
            ts = at or _now_iso()
            self._append_locked(state, 'consent.revoked', {
                'consent_id': consent_id, 'by': by, 'revoked_at': ts,
            }, event_id=event_id, at=ts)
            return _public_consent(state['consents'][consent_id])

    # ------------------------------------------------------------------ enrollment
    def enroll(self, person_id, embedding, *, consent_id=None, model='wespeaker_resnet34',
               model_version='', channel='default', quality=1.0, writer='owner',
               status=_UNSET, bind='owner_confirm', evidence_ref=None, session_id=None,
               call_id=None, event_id=None, at=None):
        pid = _validate_person_id(person_id)
        model = _norm_model(model)
        version = _norm_version(model_version)
        channel = _norm_channel(channel)
        vec = _normalize_embedding(embedding)
        quality_val = _normalize_quality(quality, default=1.0)
        if not isinstance(writer, str) or writer.strip().lower() not in ('owner', 'self'):
            raise AuthorityError('writer must be owner or self')
        writer = writer.strip().lower()
        if not isinstance(bind, str) or bind not in _VALID_BIND:
            raise ValidationError('invalid bind mode: %r' % (bind,))
        if status is _UNSET:
            status = 'acquaintance' if bind == 'self_initial' else 'confirmed'
        else:
            if not isinstance(status, str) or status not in _VALID_BINDING_STATUS:
                raise ValidationError('invalid binding status: %r' % (status,))
        if writer == 'self':
            if status == 'confirmed' or bind != 'self_initial':
                raise AuthorityError('self may only create acquaintance/pending self_initial bindings')
        else:  # owner
            if bind == 'self_initial' and status == 'confirmed':
                raise ValidationError('self_initial binding cannot be confirmed; use owner_confirm')
            if bind == 'auto_update' and status != 'confirmed':
                raise ValidationError('auto_update binding requires confirmed status')
        if evidence_ref is not None and not isinstance(evidence_ref, str):
            raise ValidationError('evidence_ref must be a string or None')
        if session_id is not None and not isinstance(session_id, str):
            raise ValidationError('session_id must be a string or None')
        if call_id is not None and not isinstance(call_id, str):
            raise ValidationError('call_id must be a string or None')
        eff_session = (session_id.strip() if isinstance(session_id, str) and session_id.strip()
                       else (call_id.strip() if isinstance(call_id, str) and call_id.strip() else None))
        if at is not None and not isinstance(at, str):
            raise ValidationError('at must be an ISO timestamp string')
        with self._lock():
            state = self._load_state()
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                tmpl = payload.get('template') if isinstance(payload.get('template'), dict) else None
                if tmpl and tmpl.get('id') in state['templates']:
                    return self._public_template(state['templates'][tmpl['id']])
                raise CustodyError('duplicate event_id refers to a different event')
            pstate = self._person_state(state, pid)
            if pstate.get('status') in ('deleted', 'merged'):
                raise ValidationError('cannot enroll a voiceprint for a deleted or merged person')
            consent = self._select_consent(state, pid, consent_id, 'enroll',
                                           session_id=eff_session, bind=bind, status=status)
            if consent is None:
                raise ConsentError('no valid enroll consent for %s' % pid)
            ts = at or _now_iso()
            tid = 'vt_' + uuid.uuid4().hex[:16]
            while tid in state['templates']:
                tid = 'vt_' + uuid.uuid4().hex[:16]
            rec = {
                'id': tid,
                'template_id': tid,
                'person_id': pid,
                'model': model,
                'model_version': version,
                'channel': channel,
                'quality': quality_val,
                'consent_id': consent['id'],
                'writer': writer,
                'bind_status': status,
                'status': status,
                'bind': bind,
                'version': 1,
                'supersedes': None,
                'superseded_by': None,
                'created_at': ts,
                'evidence_ref': evidence_ref,
                'active': True,
                'lifecycle': 'active',
                'quarantined': False,
                'merge_history': [],
                'last_used_at': None,
            }
            self._save_vector(tid, vec)
            try:
                self._append_locked(state, 'template.enrolled', {'template': copy.deepcopy(rec)},
                                    event_id=event_id, at=ts)
            except BaseException:
                self._remove_vector(tid)
                raise
            return self._public_template(state['templates'][tid])

    # ------------------------------------------------------------------ calibration
    def _read_calibration_raw(self):
        if not os.path.exists(self.calibration_path):
            return None
        try:
            with open(self.calibration_path, 'r', encoding='utf-8') as fh:
                data = json.load(fh)
        except Exception:
            return None
        return data if isinstance(data, dict) else None

    def _thresholds_for(self, model, version, thresholds=None):
        if thresholds is not None:
            if not isinstance(thresholds, dict):
                raise ValidationError('thresholds must be a mapping')
            if 'model' in thresholds and thresholds.get('model') not in (None, model):
                return None
            if 'model_version' in thresholds and _norm_version(thresholds.get('model_version')) != version:
                return None
            if 'threshold' not in thresholds:
                raise ValidationError('thresholds needs threshold')
            t, m = _valid_thresholds(thresholds.get('threshold'), thresholds.get('margin_threshold', 0.0))
            return {'threshold': t, 'margin_threshold': m, 'model': model, 'model_version': version, 'source': 'override'}
        data = self._read_calibration_raw()
        if not isinstance(data, dict):
            return None
        key = _calib_key(model, version)
        entry = None
        cals = data.get('calibrations')
        if isinstance(cals, dict) and isinstance(cals.get(key), dict):
            entry = cals[key]
        elif str(data.get('model', '')) == model and _norm_version(data.get('model_version')) == version:
            entry = data
        if not isinstance(entry, dict):
            return None
        try:
            t, m = _valid_thresholds(entry.get('threshold'), entry.get('margin_threshold'))
        except ValidationError:
            return None
        return {
            'threshold': t,
            'margin_threshold': m,
            'model': model,
            'model_version': version,
            'provenance': entry.get('provenance'),
            'source': 'calibration.json',
        }

    def calibrate(self, samples, *, model='wespeaker_resnet34', model_version='',
                  threshold=None, margin_threshold=None, provenance='', event_id=None, at=None):
        model = _norm_model(model)
        version = _norm_version(model_version)
        if provenance is None:
            provenance = ''
        if not isinstance(provenance, str):
            raise ValidationError('provenance must be a string')
        if at is not None and not isinstance(at, str):
            raise ValidationError('at must be an ISO timestamp string')
        parsed = _parse_calibration_samples(samples, model, version)
        labels = {label for label, _ in parsed}
        if len(labels) < 2:
            raise CalibrationError('calibration needs samples from at least two identities')
        genuine, impostor, margins = _derive_calibration(parsed)
        derived = False
        if threshold is None:
            threshold = _derive_threshold(genuine, impostor)
            derived = True
        if margin_threshold is None:
            margin_threshold = _derive_margin_threshold(margins)
            derived = True
        t, m = _valid_thresholds(threshold, margin_threshold)
        ts = at or _now_iso()
        method = 'explicit_threshold' if not derived else 'derived_youden_j_and_p10_loo_margin'
        with self._lock():
            state = self._load_state()
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                return copy.deepcopy(payload.get('calibration', payload))
            existing = self._read_calibration_raw() or {}
            cals = copy.deepcopy(existing.get('calibrations')) if isinstance(existing.get('calibrations'), dict) else {}
            if existing.get('model') and existing.get('threshold') is not None and existing.get('margin_threshold') is not None:
                old_key = _calib_key(str(existing.get('model')), _norm_version(existing.get('model_version')))
                if old_key not in cals:
                    cals[old_key] = {
                        k: copy.deepcopy(existing.get(k)) for k in (
                            'model', 'model_version', 'threshold', 'margin_threshold',
                            'provenance', 'sample_count', 'identity_count', 'method', 'calibrated_at',
                        ) if k in existing
                    }
            entry = {
                'model': model,
                'model_version': version,
                'threshold': t,
                'margin_threshold': m,
                'provenance': provenance,
                'sample_count': len(parsed),
                'n_samples': len(parsed),
                'identity_count': len(labels),
                'same_person_pairs': len(genuine),
                'different_person_pairs': len(impostor),
                'score_stats': {'genuine': _stats(genuine), 'impostor': _stats(impostor)},
                'margin_stats': _stats(margins),
                'method': method,
                'calibrated_at': ts,
            }
            out = {
                'schema_version': 1,
                'model': model,
                'model_version': version,
                'threshold': t,
                'margin_threshold': m,
                'provenance': provenance,
                'sample_count': len(parsed),
                'n_samples': len(parsed),
                'identity_count': len(labels),
                'same_person_pairs': len(genuine),
                'different_person_pairs': len(impostor),
                'score_stats': entry['score_stats'],
                'margin_stats': entry['margin_stats'],
                'method': method,
                'calibrated_at': ts,
                'calibrations': {**cals, _calib_key(model, version): entry},
            }
            _atomic_write_json(self.calibration_path, out)
            try:
                self._append_locked(state, 'calibration.recorded', {
                    'calibration': copy.deepcopy(out),
                    'model': model, 'model_version': version,
                    'threshold': t, 'margin_threshold': m,
                    'provenance': provenance, 'sample_count': len(parsed),
                    'identity_count': len(labels),
                    'same_person_pairs': len(genuine),
                    'different_person_pairs': len(impostor),
                    'method': method, 'calibrated_at': ts,
                }, event_id=event_id, at=ts)
            except BaseException:
                raise
            return copy.deepcopy(out)

    # ------------------------------------------------------------------ matching
    def _score_candidates(self, state, query_vec, model, version, channel=None):
        best_by_person = {}
        for rec in state['templates'].values():
            if rec.get('lifecycle') != 'active' or not rec.get('active') or rec.get('quarantined'):
                continue
            pid = rec.get('person_id')
            if not pid:
                continue
            if str(rec.get('model', '')) != model:
                continue
            if _norm_version(rec.get('model_version')) != version:
                continue
            if channel is not None and not _channels_compatible(rec.get('channel'), channel):
                continue
            if pid in state['rejected_candidates']:
                continue
            pst = self._person_state(state, pid)
            if pst.get('status', 'active') != 'active':
                continue
            con = state['consents'].get(rec.get('consent_id'))
            if not _consent_authorizes(con, 'match'):
                continue
            vec = self._load_vector(rec.get('id'))
            if vec is None or vec.shape != query_vec.shape:
                continue
            score = _cosine(query_vec, vec)
            existing = best_by_person.get(pid)
            if existing is None or score > existing['score'] + 1e-15 or (
                abs(score - existing['score']) <= 1e-15 and str(rec.get('id')) < str(existing['template_id'])
            ):
                best_by_person[pid] = {
                    'person_id': pid,
                    'template_id': rec.get('id'),
                    'score': float(score),
                    'status': rec.get('bind_status', rec.get('status')),
                    'bind_status': rec.get('bind_status', rec.get('status')),
                    'version': rec.get('version'),
                    'channel': rec.get('channel'),
                    'model': rec.get('model'),
                    'model_version': rec.get('model_version', ''),
                    'quality': rec.get('quality'),
                }
        candidates = list(best_by_person.values())
        candidates.sort(key=lambda c: (-c['score'], c['person_id'], c['template_id']))
        for rank, cand in enumerate(candidates, 1):
            cand['rank'] = rank
        return candidates

    @staticmethod
    def _decide_from_candidates(candidates, cal):
        if cal is None:
            top = candidates[0] if candidates else None
            return {
                'decision': 'uncalibrated',
                'person_id': None,
                'template_id': None,
                'score': float(top['score']) if top else 0.0,
                'margin': 0.0,
                'second_score': float(candidates[1]['score']) if len(candidates) > 1 else 0.0,
                'reason': 'no_calibration',
                'top': top,
            }
        if not candidates:
            return {
                'decision': 'unknown', 'person_id': None, 'template_id': None,
                'score': 0.0, 'margin': 0.0, 'second_score': 0.0,
                'reason': 'no_candidates', 'top': None,
            }
        top = candidates[0]
        second = candidates[1] if len(candidates) > 1 else None
        score = float(top['score'])
        second_score = float(second['score']) if second is not None else 0.0
        margin = score - second_score
        base = {
            'score': score, 'margin': margin, 'second_score': second_score,
            'top': top, 'person_id': None, 'template_id': None,
        }
        if score < cal['threshold']:
            base.update({'decision': 'unknown', 'reason': 'below_threshold'})
            return base
        if margin < cal['margin_threshold']:
            base.update({'decision': 'ambiguous', 'reason': 'margin_below_threshold'})
            return base
        binding = top.get('bind_status') or top.get('status')
        if binding == 'confirmed':
            base.update({
                'decision': 'confirmed', 'reason': 'threshold_and_margin_met',
                'person_id': top['person_id'], 'template_id': top['template_id'],
            })
            return base
        if binding == 'acquaintance':
            base.update({
                'decision': 'acquaintance', 'reason': 'acquaintance_threshold_and_margin_met',
                'person_id': top['person_id'], 'template_id': top['template_id'],
            })
            return base
        base.update({'decision': 'ambiguous', 'reason': 'pending_binding'})
        return base

    def match(self, embedding, *, model='wespeaker_resnet34', model_version='', channel=None,
              auto_learn=False, thresholds=None, top_k=5):
        model = _norm_model(model)
        version = _norm_version(model_version)
        query = _normalize_embedding(embedding)
        if channel is not None:
            channel = _norm_channel(channel)
        if top_k is None:
            top_k = 5
        if isinstance(top_k, bool) or not isinstance(top_k, int) or top_k <= 0:
            raise ValidationError('top_k must be a positive integer')
        with self._lock():
            state = self._load_state()
            cal = self._thresholds_for(model, version, thresholds)
            candidates = self._score_candidates(state, query, model, version, channel=channel)
            decided = self._decide_from_candidates(candidates, cal)
            decision = decided['decision']
            person_id = decided['person_id']
            template_id = decided['template_id']
            top = decided['top']
            response_channel = top.get('channel') if top else channel
            auto_allowed = self._auto_learn_allowed(state, person_id) if person_id else False
            eligible = bool(decision == 'confirmed' and person_id and auto_allowed)
            ts = _now_iso()
            self._append_locked(state, 'match.recorded', {
                'decision': decision,
                'person_id': person_id,
                'template_id': template_id,
                'top_person_id': top['person_id'] if top else None,
                'top_template_id': top['template_id'] if top else None,
                'score': float(decided['score']),
                'second_score': float(decided['second_score']),
                'margin': float(decided['margin']),
                'model': model,
                'model_version': version,
                'channel': response_channel,
                'auto_learn': bool(auto_learn),
                'threshold': cal['threshold'] if cal else None,
                'margin_threshold': cal['margin_threshold'] if cal else None,
                'at': ts,
            }, at=ts)
            result = {
                'decision': decision,
                'person_id': person_id,
                'template_id': template_id,
                'score': float(decided['score']),
                'margin': float(decided['margin']),
                'second_score': float(decided['second_score']),
                'candidates': copy.deepcopy(candidates[:top_k]),
                'reason': decided['reason'],
                'model': model,
                'model_version': version,
                'channel': response_channel,
                'threshold': cal['threshold'] if cal else None,
                'margin_threshold': cal['margin_threshold'] if cal else None,
                'auto_learn_allowed': auto_allowed,
                'auto_learn_eligible': eligible,
                'auto_learn_requested': bool(auto_learn),
            }
            return result

    # ------------------------------------------------------------------ automatic update
    def _reject_update(self, state, target, reason, *, quality=None, min_q=None, score=None,
                       margin=None, decision=None, cal=None, extra=None, at=None):
        ts = at or _now_iso()
        payload = {
            'template_id': target.get('id') if target else None,
            'person_id': target.get('person_id') if target else None,
            'reason': reason,
            'quality': quality,
            'min_quality': min_q,
            'score': score,
            'margin': margin,
            'decision': decision,
            'at': ts,
        }
        if extra:
            payload.update(extra)
        self._append_locked(state, 'update.rejected', payload, at=ts)
        return {
            'accepted': False,
            'updated': False,
            'ok': False,
            'decision': decision if decision is not None else 'rejected',
            'reason': reason,
            'template': self._public_template(target) if target else None,
            'score': score,
            'margin': margin,
            'quality': quality,
            'min_quality': min_q,
            'threshold': cal.get('threshold') if cal else None,
            'margin_threshold': cal.get('margin_threshold') if cal else None,
        }

    def consider_update(self, template_id_or_person_id, embedding, *, quality, model=None,
                        model_version=None, channel=None, thresholds=None, min_quality=None,
                        evidence_ref=None, writer=None, event_id=None, at=None):
        ident = template_id_or_person_id
        if not isinstance(ident, str) or not ident:
            raise ValidationError('template_id_or_person_id must be a non-empty string')
        if quality is None:
            raise ValidationError('quality is required')
        quality_val = _normalize_quality(quality, required=True)
        query = _normalize_embedding(embedding)
        req_model = _norm_model(model) if model is not None else None
        req_version = _norm_version(model_version) if model_version is not None else None
        req_channel = _norm_channel(channel) if channel is not None else None
        if min_quality is None:
            min_q = float(getattr(self, 'min_update_quality', getattr(self, 'min_quality', DEFAULT_MIN_QUALITY)))
            if not math.isfinite(min_q) or min_q < 0.0 or min_q > 1.0:
                raise ValidationError('min_quality must be within [0, 1]')
        else:
            min_q = _normalize_quality(min_quality, required=True)
        if evidence_ref is not None and not isinstance(evidence_ref, str):
            raise ValidationError('evidence_ref must be a string or None')
        if writer is not None:
            if not isinstance(writer, str) or writer.strip().lower() not in ('self', 'owner', 'auto_update', 'system'):
                raise AuthorityError('invalid writer for auto update')
            writer = writer.strip().lower()
        else:
            writer = 'self'
        if at is not None and not isinstance(at, str):
            raise ValidationError('at must be an ISO timestamp string')
        with self._lock():
            state = self._load_state()
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                if ev.get('kind') == 'template.versioned':
                    tmpl = payload.get('template') if isinstance(payload.get('template'), dict) else {}
                    tid = tmpl.get('id')
                    rec = state['templates'].get(tid)
                    if rec is not None:
                        return {
                            'accepted': True, 'updated': True, 'ok': True,
                            'decision': 'confirmed', 'reason': 'ok',
                            'template': self._public_template(rec),
                            'new_template': self._public_template(rec),
                            'previous_template_id': payload.get('old_template_id'),
                            'superseded_template_id': payload.get('old_template_id'),
                            'superseded_template': self._public_template(state['templates'].get(payload.get('old_template_id'))),
                            'score': payload.get('score'), 'margin': payload.get('margin'),
                            'quality': payload.get('quality'), 'min_quality': min_q,
                        }
                if ev.get('kind') == 'update.rejected':
                    return copy.deepcopy(payload.get('result')) if isinstance(payload.get('result'), dict) else {
                        'accepted': False, 'updated': False, 'ok': False,
                        'decision': payload.get('decision') or 'rejected',
                        'reason': payload.get('reason'),
                    }
                raise CustodyError('duplicate event_id refers to a different event')
            # Resolve target template / person.
            target = None
            if ident in state['templates']:
                target = state['templates'][ident]
            else:
                known_person = (
                    ident in state['person_states']
                    or ident in state['tombstones']
                    or any(t.get('person_id') == ident for t in state['templates'].values())
                    or any(c.get('person_id') == ident for c in state['consents'].values())
                )
                if not known_person:
                    raise NotFoundError('no template or person found for %s' % ident)
                active_tpls = [
                    t for t in state['templates'].values()
                    if t.get('person_id') == ident and t.get('lifecycle') == 'active'
                    and t.get('active') and not t.get('quarantined')
                ]
                if not active_tpls:
                    existing = [t for t in state['templates'].values() if t.get('person_id') == ident]
                    if existing:
                        # pick newest existing for informative rejection
                        existing.sort(key=lambda t: (t.get('created_at') or '', str(t.get('version', 0))), reverse=True)
                        return self._reject_update(state, existing[0], 'target_not_active',
                                                   quality=quality_val, min_q=min_q,
                                                   at=at or _now_iso())
                    raise NotFoundError('no active template for %s' % ident)
                tpls = active_tpls
                if req_model is not None:
                    tpls = [t for t in tpls if str(t.get('model')) == req_model]
                if req_version is not None:
                    tpls = [t for t in tpls if _norm_version(t.get('model_version')) == req_version]
                model_tpls = tpls
                if req_channel is not None:
                    tpls = [t for t in tpls if _channels_compatible(t.get('channel'), req_channel)]
                if not tpls:
                    # The person and template(s) are active; the request simply
                    # does not match their model/version or channel (L-2).
                    if not model_tpls:
                        reason = 'model_mismatch'
                        info_pool = active_tpls
                    else:
                        reason = 'channel_mismatch'
                        info_pool = model_tpls
                    info_pool = sorted(
                        info_pool,
                        key=lambda t: (t.get('created_at') or '', str(t.get('version', 0)), t.get('id') or ''),
                        reverse=True,
                    )
                    return self._reject_update(state, info_pool[0], reason,
                                               quality=quality_val, min_q=min_q,
                                               at=at or _now_iso())
                confirmed = [t for t in tpls if t.get('bind_status') == 'confirmed']
                if not confirmed:
                    tpls.sort(key=lambda t: (t.get('created_at') or '', str(t.get('version', 0))), reverse=True)
                    return self._reject_update(state, tpls[0], 'binding_not_confirmed',
                                               quality=quality_val, min_q=min_q,
                                               at=at or _now_iso())
                confirmed.sort(key=lambda t: (t.get('created_at') or '', str(t.get('version', 0)), t.get('id') or ''), reverse=True)
                target = confirmed[0]
            ts = at or _now_iso()
            cal = None
            # Structural / lifecycle gates.
            if target.get('lifecycle') == 'quarantined' or target.get('quarantined'):
                return self._reject_update(state, target, 'target_quarantined', quality=quality_val, min_q=min_q, at=ts)
            if target.get('lifecycle') != 'active' or not target.get('active'):
                return self._reject_update(state, target, 'target_not_active', quality=quality_val, min_q=min_q, at=ts)
            if target.get('bind_status') != 'confirmed' or target.get('status') != 'confirmed':
                return self._reject_update(state, target, 'binding_not_confirmed', quality=quality_val, min_q=min_q, at=ts)
            pid = target.get('person_id')
            if pid in state['rejected_candidates']:
                return self._reject_update(state, target, 'person_rejected', quality=quality_val, min_q=min_q, at=ts)
            pst = self._person_state(state, pid)
            if pst.get('status', 'active') != 'active':
                return self._reject_update(state, target, 'person_not_active', quality=quality_val, min_q=min_q, at=ts)
            target_model = str(target.get('model'))
            target_version = _norm_version(target.get('model_version'))
            if req_model is not None and req_model != target_model:
                return self._reject_update(state, target, 'model_mismatch', quality=quality_val, min_q=min_q, at=ts)
            if req_version is not None and req_version != target_version:
                return self._reject_update(state, target, 'model_mismatch', quality=quality_val, min_q=min_q, at=ts)
            target_channel = target.get('channel') or 'default'
            if req_channel is not None and not _channels_compatible(target_channel, req_channel):
                return self._reject_update(state, target, 'channel_mismatch', quality=quality_val, min_q=min_q, at=ts)
            new_channel = req_channel if req_channel is not None else target_channel
            if quality_val + 1e-12 < min_q:
                return self._reject_update(state, target, 'quality_below_threshold', quality=quality_val, min_q=min_q, at=ts)
            auto_consent = self._select_consent(state, pid, None, 'auto_update')
            if auto_consent is None:
                return self._reject_update(state, target, 'no_auto_update_consent', quality=quality_val, min_q=min_q, at=ts)
            target_vec = self._load_vector(target.get('id'))
            if target_vec is None:
                return self._reject_update(state, target, 'template_vector_missing', quality=quality_val, min_q=min_q, at=ts)
            if target_vec.shape != query.shape:
                return self._reject_update(state, target, 'dimension_mismatch', quality=quality_val, min_q=min_q, at=ts)
            cal = self._thresholds_for(target_model, target_version, thresholds)
            if cal is None:
                return self._reject_update(state, target, 'uncalibrated', quality=quality_val, min_q=min_q, decision='uncalibrated', at=ts)
            score_channel = req_channel if req_channel is not None else new_channel
            candidates = self._score_candidates(state, query, target_model, target_version, channel=score_channel)
            decided = self._decide_from_candidates(candidates, cal)
            decision = decided['decision']
            score = float(decided['score'])
            margin = float(decided['margin'])
            base_dec = {'quality': quality_val, 'min_q': min_q, 'score': score, 'margin': margin,
                        'decision': decision, 'cal': cal, 'at': ts}
            if decision == 'uncalibrated':
                return self._reject_update(state, target, 'uncalibrated', **base_dec)
            if decision == 'unknown':
                return self._reject_update(state, target, 'match_unknown', **base_dec)
            if decision == 'ambiguous':
                return self._reject_update(state, target, 'match_ambiguous', **base_dec)
            if decision != 'confirmed':
                return self._reject_update(state, target, 'match_not_confirmed', **base_dec)
            top = decided.get('top') or {}
            if top.get('person_id') != pid:
                return self._reject_update(state, target, 'match_other_person', **base_dec)
            top_tpl = state['templates'].get(top.get('template_id'))
            if top_tpl is not None and not _channels_compatible(top_tpl.get('channel'), target_channel):
                return self._reject_update(state, target, 'channel_mismatch', **base_dec)
            direct_score = _cosine(query, target_vec)
            if direct_score + 1e-12 < cal['threshold']:
                return self._reject_update(state, target, 'match_not_confirmed', **base_dec)
            # Accepted: create a new template version; keep the old vector for rollback.
            tid = 'vt_' + uuid.uuid4().hex[:16]
            while tid in state['templates']:
                tid = 'vt_' + uuid.uuid4().hex[:16]
            max_version = 0
            for rec in state['templates'].values():
                if (rec.get('person_id') == pid and str(rec.get('model')) == target_model
                        and _norm_version(rec.get('model_version')) == target_version
                        and (rec.get('channel') or 'default') == (new_channel or 'default')):
                    try:
                        max_version = max(max_version, int(rec.get('version') or 0))
                    except Exception:
                        pass
            new_version = max(int(target.get('version') or 1) + 1, max_version + 1)
            new_rec = {
                'id': tid,
                'template_id': tid,
                'person_id': pid,
                'model': target_model,
                'model_version': target_version,
                'channel': new_channel or 'default',
                'quality': quality_val,
                'consent_id': auto_consent['id'],
                'writer': writer,
                'bind_status': 'confirmed',
                'status': 'confirmed',
                'bind': 'auto_update',
                'version': new_version,
                'supersedes': target['id'],
                'superseded_by': None,
                'created_at': ts,
                'evidence_ref': evidence_ref,
                'active': True,
                'lifecycle': 'active',
                'quarantined': False,
                'merge_history': copy.deepcopy(target.get('merge_history') or []),
                'last_used_at': None,
            }
            if target.get('merged_from'):
                new_rec['merged_from'] = target.get('merged_from')
            self._save_vector(tid, query)
            try:
                self._append_locked(state, 'template.versioned', {
                    'old_template_id': target['id'],
                    'template': copy.deepcopy(new_rec),
                    'score': score, 'margin': margin, 'quality': quality_val,
                    'decision': 'confirmed',
                    'consent_id': auto_consent['id'],
                    'threshold': cal['threshold'], 'margin_threshold': cal['margin_threshold'],
                    'at': ts,
                }, event_id=event_id, at=ts)
            except BaseException:
                self._remove_vector(tid)
                raise
            new_public = self._public_template(state['templates'][tid])
            old_public = self._public_template(state['templates'].get(target['id'], target))
            return {
                'accepted': True,
                'updated': True,
                'ok': True,
                'decision': 'confirmed',
                'reason': 'ok',
                'template': new_public,
                'new_template': new_public,
                'previous_template_id': target['id'],
                'superseded_template_id': target['id'],
                'superseded_template': old_public,
                'score': score,
                'margin': margin,
                'quality': quality_val,
                'min_quality': min_q,
                'threshold': cal['threshold'],
                'margin_threshold': cal['margin_threshold'],
                'auto_update_consent_id': auto_consent['id'],
            }

    def add_sample(self, template_id_or_person_id=None, embedding=None, *, quality=None,
                   template_id=None, person_id=None, **kwargs):
        ident = template_id_or_person_id
        if ident is None:
            ident = template_id if template_id is not None else person_id
        if ident is None or embedding is None:
            raise ValidationError('add_sample requires a template/person id, embedding and quality')
        if quality is None:
            raise ValidationError('quality is required')
        return self.consider_update(ident, embedding, quality=quality, **kwargs)

    # ------------------------------------------------------------------ binding / isolation / deletion
    def bind(self, template_id, person_id, *, by='owner', basis='', consent_id=None, event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may bind a voiceprint template')
        if not isinstance(template_id, str) or not template_id:
            raise ValidationError('template_id must be a non-empty string')
        pid = _validate_person_id(person_id)
        if basis is not None and not isinstance(basis, str):
            raise ValidationError('basis must be a string')
        basis = basis or ''
        with self._lock():
            state = self._load_state()
            rec = state['templates'].get(template_id)
            if rec is None:
                raise NotFoundError('template not found: %s' % template_id)
            if event_id is not None and str(event_id) in state['_event_ids']:
                return self._public_template(rec)
            if rec.get('lifecycle') in ('superseded', 'rolled_back'):
                raise ValidationError('cannot bind a superseded/rolled-back template')
            if rec.get('lifecycle') == 'unbound' and not os.path.exists(self._vector_path(template_id)):
                raise ValidationError('unbound template vector is unavailable')
            pstate = self._person_state(state, pid)
            if pstate.get('status') in ('deleted', 'merged'):
                raise ValidationError('cannot bind a voiceprint to a deleted or merged person')
            consent = None
            existing_con = state['consents'].get(rec.get('consent_id'))
            if consent_id is not None:
                consent = self._select_consent(state, pid, consent_id, 'enroll')
            elif (existing_con is not None and existing_con.get('person_id') == pid
                    and _consent_authorizes(existing_con, 'enroll')):
                consent = existing_con
            else:
                selected = self._select_consent(state, pid, None, 'enroll')
                if selected is None:
                    raise ConsentError('no valid enroll consent for %s' % pid)
                consent = selected
            if not os.path.exists(self._vector_path(template_id)):
                raise ValidationError('template vector is missing')
            if (rec.get('lifecycle') == 'active' and rec.get('active') and not rec.get('quarantined')
                    and rec.get('bind_status') == 'confirmed' and rec.get('person_id') == pid
                    and rec.get('consent_id') == consent['id']):
                state['rejected_candidates'].pop(pid, None)
                return self._public_template(rec)
            ts = at or _now_iso()
            self._append_locked(state, 'template.bound', {
                'template_id': template_id,
                'person_id': pid,
                'consent_id': consent['id'],
                'by': by,
                'basis': basis,
                'at': ts,
            }, event_id=event_id, at=ts)
            return self._public_template(state['templates'][template_id])

    def reject(self, template_id=None, candidate_person_id=None, *, by='owner', reason='', event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may reject/quarantine a voiceprint candidate')
        if template_id is not None and not isinstance(template_id, str):
            raise ValidationError('template_id must be a string or None')
        if candidate_person_id is not None:
            candidate_person_id = _validate_person_id(candidate_person_id)
        if reason is not None and not isinstance(reason, str):
            raise ValidationError('reason must be a string')
        reason = reason or ''
        with self._lock():
            state = self._load_state()
            tid = template_id
            pid = candidate_person_id
            if tid is not None and pid is None and tid not in state['templates']:
                # Be forgiving for reject(candidate_person_id) positional usage.
                pid = _validate_person_id(tid)
                tid = None
            if tid is None and pid is None:
                raise ValidationError('reject requires template_id or candidate_person_id')
            ts = at or _now_iso()
            if tid is not None:
                rec = state['templates'].get(tid)
                if rec is None:
                    raise NotFoundError('template not found: %s' % tid)
                if pid is None:
                    pid = rec.get('person_id')
                if rec.get('lifecycle') == 'quarantined' or rec.get('quarantined'):
                    return self._public_template(rec)
                if event_id is not None and str(event_id) in state['_event_ids']:
                    return self._public_template(rec)
                if rec.get('lifecycle') != 'active' or not rec.get('active'):
                    raise ValidationError('template is not active')
                self._append_locked(state, 'template.quarantined', {
                    'template_id': tid,
                    'person_id': rec.get('person_id'),
                    'candidate_person_id': pid,
                    'reason': reason,
                    'by': by,
                    'at': ts,
                }, event_id=event_id, at=ts)
                return self._public_template(state['templates'][tid])
            # Candidate/person-level rejection.
            if pid is None:
                raise ValidationError('candidate_person_id is required')
            active_tpls = [
                t for t in state['templates'].values()
                if t.get('person_id') == pid and t.get('lifecycle') == 'active'
                and t.get('active') and not t.get('quarantined')
            ]
            already = state['rejected_candidates'].get(pid)
            if not active_tpls and already and event_id is None:
                return []
            if event_id is not None and str(event_id) in state['_event_ids']:
                return [self._public_template(t) for t in state['templates'].values()
                        if t.get('person_id') == pid and t.get('lifecycle') == 'quarantined']
            quarantined_ids = []
            for t in sorted(active_tpls, key=lambda x: x.get('id') or ''):
                self._append_locked(state, 'template.quarantined', {
                    'template_id': t['id'],
                    'person_id': t.get('person_id'),
                    'candidate_person_id': pid,
                    'reason': reason,
                    'by': by,
                    'at': ts,
                    'candidate_level': True,
                }, event_id=(str(event_id) + ':' + t['id']) if event_id is not None else None, at=ts)
                quarantined_ids.append(t['id'])
            if not already:
                self._append_locked(state, 'candidate.rejected', {
                    'person_id': pid, 'reason': reason, 'by': by, 'at': ts,
                }, event_id=event_id, at=ts)
            return [self._public_template(state['templates'][tid]) for tid in quarantined_ids]

    def unbind(self, person_id=None, template_id=None, *, by='owner', event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may unbind a voiceprint template')
        if person_id is not None:
            person_id = _validate_person_id(person_id)
        if template_id is not None:
            if not isinstance(template_id, str) or not template_id:
                raise ValidationError('template_id must be a non-empty string')
        if person_id is None and template_id is None:
            raise ValidationError('unbind requires person_id or template_id')
        with self._lock():
            state = self._load_state()
            tid = template_id
            pid = person_id
            if tid is None and pid is not None and pid in state['templates'] and not any(
                    t.get('person_id') == pid for t in state['templates'].values()):
                tid, pid = pid, None
            ts = at or _now_iso()
            if tid is not None:
                rec = state['templates'].get(tid)
                if rec is None:
                    raise NotFoundError('template not found: %s' % tid)
                if event_id is not None and str(event_id) in state['_event_ids']:
                    return self._public_template(rec)
                if rec.get('lifecycle') == 'unbound':
                    return self._public_template(rec)
                if rec.get('lifecycle') == 'deleted':
                    raise NotFoundError('template not found: %s' % tid)
                self._append_locked(state, 'template.unbound', {
                    'template_ids': [tid],
                    'template_id': tid,
                    'person_id': rec.get('person_id'),
                    'by': by,
                    'at': ts,
                }, event_id=event_id, at=ts)
                return self._public_template(state['templates'][tid])
            # person-level unbind
            targets = [
                t for t in state['templates'].values()
                if t.get('person_id') == pid and t.get('lifecycle') not in ('unbound', 'deleted')
            ]
            known_person = (
                pid in state['person_states'] or pid in state['tombstones']
                or pid in state['rejected_candidates']
                or any(t.get('person_id') == pid for t in state['templates'].values())
                or any(c.get('person_id') == pid for c in state['consents'].values())
            )
            if not targets:
                if not known_person:
                    raise NotFoundError('no voiceprint templates or records for %s' % pid)
                return []
            if event_id is not None and str(event_id) in state['_event_ids']:
                return [self._public_template(t) for t in targets]
            ids = sorted(t.get('id') for t in targets)
            self._append_locked(state, 'template.unbound', {
                'template_ids': ids,
                'template_id': None,
                'person_id': pid,
                'by': by,
                'at': ts,
            }, event_id=event_id, at=ts)
            return [self._public_template(state['templates'][tid]) for tid in ids]

    @staticmethod
    def _collect_delete_ids(state, pid):
        template_ids = sorted(tid for tid, t in state['templates'].items() if t.get('person_id') == pid)
        consent_ids = {cid for cid, c in state['consents'].items() if c.get('person_id') == pid}
        for tid in template_ids:
            cid = state['templates'][tid].get('consent_id')
            con = state['consents'].get(cid)
            if con is not None and con.get('person_id') is None:
                used_elsewhere = any(
                    t.get('consent_id') == cid and t.get('person_id') != pid
                    for t in state['templates'].values()
                )
                if not used_elsewhere:
                    consent_ids.add(cid)
        return template_ids, sorted(consent_ids)

    @staticmethod
    def _make_tombstone(pid, at, by, templates_deleted, consents_deleted):
        return _sanitize_tombstone({
            'person_id': pid,
            'kind': 'voiceprint_tombstone',
            'tombstone': True,
            'biometric': False,
            'deleted_at': at,
            'by': by,
            'templates_deleted': templates_deleted,
            'consents_deleted': consents_deleted,
        }, pid)

    def delete_person_voiceprints(self, person_id, *, by='owner', reason='', event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may delete voiceprints')
        pid = _validate_person_id(person_id)
        if reason is not None and not isinstance(reason, str):
            raise ValidationError('reason must be a string')
        reason = reason or ''
        with self._lock():
            state = self._load_state()
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                tomb = payload.get('tombstone')
                if isinstance(tomb, dict):
                    return _public_tombstone(tomb)
            template_ids, consent_ids = self._collect_delete_ids(state, pid)
            existing = state['tombstones'].get(pid)
            if not template_ids and not consent_ids and existing is not None:
                return _public_tombstone(existing)
            ts = at or _now_iso()
            # `reason` is accepted for API compatibility but intentionally never
            # persisted or surfaced in the tombstone: it is free text and may
            # contain the deleted person's name or other PII.
            tombstone = self._make_tombstone(pid, ts, by, len(template_ids), len(consent_ids))
            for tid in template_ids:
                self._remove_vector(tid)
            self._append_locked(state, 'person.voiceprints_deleted', {
                'person_id': pid,
                'tombstone': copy.deepcopy(tombstone),
                'template_ids': template_ids,
                'consent_ids': consent_ids,
                'by': by,
                'at': ts,
                'source': 'owner',
            }, event_id=event_id, at=ts)
            return copy.deepcopy(tombstone)

    def rollback(self, template_id, by='owner', *, event_id=None, at=None):
        if by != 'owner':
            raise AuthorityError('only the owner may roll back a voiceprint template')
        if not isinstance(template_id, str) or not template_id:
            raise ValidationError('template_id must be a non-empty string')
        with self._lock():
            state = self._load_state()
            rec = state['templates'].get(template_id)
            if rec is None:
                raise NotFoundError('template not found: %s' % template_id)
            if event_id is not None and str(event_id) in state['_event_ids']:
                ev = state['_events_by_id'][str(event_id)]
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                restored = state['templates'].get(payload.get('restored_template_id'))
                if restored is not None:
                    return self._public_template(restored)
                raise CustodyError('duplicate event_id refers to a different event')
            old = None
            retired = None
            if rec.get('lifecycle') == 'active' and rec.get('active'):
                old_id = rec.get('supersedes')
                if not old_id:
                    raise ValidationError('template has no previous version to roll back to')
                old = state['templates'].get(old_id)
                if old is None:
                    raise NotFoundError('previous template version not found')
                retired = rec
            elif rec.get('lifecycle') == 'superseded':
                old = rec
                successor_id = rec.get('superseded_by')
                retired = state['templates'].get(successor_id) if successor_id else None
                if retired is not None and (retired.get('quarantined') or retired.get('lifecycle') in ('quarantined', 'unbound')):
                    raise ValidationError('cannot roll back past a quarantined or unbound template')
            elif rec.get('lifecycle') == 'rolled_back':
                prev = state['templates'].get(rec.get('supersedes')) if rec.get('supersedes') else None
                if prev is not None and prev.get('lifecycle') == 'active' and prev.get('active'):
                    return self._public_template(prev)
                old = prev
                retired = rec
                if old is None:
                    raise NotFoundError('previous template version not found')
            else:
                raise ValidationError('cannot roll back a %s template' % rec.get('lifecycle'))
            if old is None:
                raise NotFoundError('previous template version not found')
            if old.get('lifecycle') not in ('superseded', 'rolled_back', 'active') or old.get('quarantined'):
                raise ValidationError('cannot roll back to a quarantined/unbound/deleted template')
            if retired is not None and old.get('person_id') != retired.get('person_id'):
                raise ValidationError('version lineage changed owner; refusing rollback')
            if old.get('person_id') != rec.get('person_id') and retired is None:
                raise ValidationError('version lineage changed owner; refusing rollback')
            pst = self._person_state(state, old.get('person_id'))
            if pst.get('status', 'active') != 'active':
                raise ValidationError('cannot roll back for an inactive person')
            con = state['consents'].get(old.get('consent_id'))
            if not _consent_authorizes(con, 'match'):
                raise ConsentError('previous template version has no valid consent')
            if not os.path.exists(self._vector_path(old['id'])):
                raise ValidationError('previous template vector is missing')
            ts = at or _now_iso()
            self._append_locked(state, 'template.rolled_back', {
                'restored_template_id': old['id'],
                'retired_template_id': retired['id'] if retired is not None else None,
                'by': by,
                'at': ts,
            }, event_id=event_id, at=ts)
            return self._public_template(state['templates'][old['id']])

    # ------------------------------------------------------------------ ledger lifecycle sync
    # ------------------------------------------------------------------ ledger lifecycle sync
    def _merge_records(self, state):
        out = []
        seen = set()
        for rec in (state.get('merges') or {}).values():
            if isinstance(rec, dict) and id(rec) not in seen:
                seen.add(id(rec))
                out.append(rec)
        return out

    def _find_open_merge(self, state, source, target):
        for rec in self._merge_records(state):
            if rec.get('split'):
                continue
            if rec.get('target_id') == target and source in (rec.get('source_ids') or []):
                return rec
        return None

    def _append_merge_locked(self, state, *, ev_id, ledger_kind, merge_id, sources, target, at,
                             merge_event_id=None, decision_event_id=None, proposal_id=None, seq_val=None):
        template_moves = []
        moved_ids = []
        consent_moves = []
        for source in sources:
            for tid in sorted(t for t, r in state['templates'].items() if r.get('person_id') == source):
                template_moves.append({'template_id': tid, 'from_person_id': source, 'to_person_id': target})
                moved_ids.append(tid)
            for cid in sorted(c for c, r in state['consents'].items() if r.get('person_id') == source):
                consent_moves.append({'consent_id': cid, 'from_person_id': source, 'to_person_id': target})
        target_deleted = target in state['tombstones'] or state['person_states'].get(target, {}).get('status') == 'deleted'
        quarantine_ids = list(moved_ids) if target_deleted else []
        outcome = 'quarantined_target_deleted' if target_deleted else 'moved'
        self._append_locked(state, 'ledger.person_merged', {
            'ledger_event_id': ev_id, 'ledger_kind': ledger_kind, 'ledger_seq': seq_val,
            'outcome': outcome, 'merge_id': merge_id,
            'merge_event_id': merge_event_id or ev_id,
            'decision_event_id': decision_event_id, 'proposal_id': proposal_id,
            'source_ids': list(sources), 'target_id': target, 'at': at,
            'template_moves': template_moves, 'consent_moves': consent_moves,
            'quarantine_template_ids': quarantine_ids,
        }, at=at)
        return moved_ids, quarantine_ids, outcome

    def _append_split_locked(self, state, merge_rec, *, ev_id, ledger_kind, at, seq_val=None, ref=None):
        target = merge_rec.get('target_id')
        sources = list(merge_rec.get('source_ids') or [])
        restored_pids = []
        for s in sources:
            st = state['person_states'].get(s)
            if st is not None and st.get('status') == 'merged' and st.get('merged_into') == target:
                restored_pids.append(s)
        involved = []
        for move in merge_rec.get('template_moves') or []:
            tid = move.get('template_id')
            if tid and tid not in involved:
                involved.append(tid)
        for tid in merge_rec.get('moved_template_ids') or []:
            if tid and tid not in involved:
                involved.append(tid)
        quarantine_ids = []
        for tid in involved:
            trec = state['templates'].get(tid)
            if trec is None:
                continue
            if trec.get('person_id') != target:
                continue
            if trec.get('lifecycle') in ('active', 'superseded') and not trec.get('quarantined'):
                quarantine_ids.append(tid)
        consent_restorations = []
        for move in merge_rec.get('migrated_consents') or []:
            cid = move.get('consent_id')
            from_pid = move.get('from_person_id')
            con = state['consents'].get(cid)
            if con is not None and from_pid and con.get('person_id') == target:
                consent_restorations.append({'consent_id': cid, 'from_person_id': target, 'to_person_id': from_pid})
        self._append_locked(state, 'ledger.person_split', {
            'ledger_event_id': ev_id, 'ledger_kind': ledger_kind, 'ledger_seq': seq_val,
            'outcome': 'restored_and_quarantined',
            'merge_event_id': ref or merge_rec.get('merge_event_id') or merge_rec.get('decision_event_id') or merge_rec.get('ledger_event_id'),
            'merge_id': merge_rec.get('merge_id'), 'source_ids': sources, 'target_id': target,
            'restored_person_ids': restored_pids, 'quarantined_template_ids': quarantine_ids,
            'consent_restorations': consent_restorations, 'at': at,
        }, at=at)
        return restored_pids, quarantine_ids

    def sync_with_ledger(self, store):
        if store is None:
            raise ValidationError('store is required')
        events = []
        events_method = getattr(store, 'events', None)
        if callable(events_method):
            try:
                raw_events = events_method()
            except TypeError:
                raw_events = events_method(limit=None)
            if isinstance(raw_events, dict) and isinstance(raw_events.get('events'), list):
                raw_events = raw_events['events']
            if raw_events is None:
                raw_events = []
            try:
                events = list(raw_events)
            except TypeError:
                raise ValidationError('store.events() must return an iterable of events')
        elif not callable(getattr(store, 'read_snapshot', None)):
            raise ValidationError('store must provide events() or read_snapshot()')
        snapshot = None
        snapshot_method = getattr(store, 'read_snapshot', None)
        if callable(snapshot_method):
            try:
                snapshot = snapshot_method()
            except Exception:
                snapshot = None
        indexed = list(enumerate(events))
        def _sort_key(pair):
            idx, ev = pair
            if isinstance(ev, dict):
                seq = ev.get('seq')
                if isinstance(seq, (int, float)) and not isinstance(seq, bool):
                    return (0, seq, idx)
            return (1, 0, idx)
        indexed.sort(key=_sort_key)
        summary = {
            'processed': 0,
            'applied_events': [],
            'deleted': [],
            'removed_templates': [],
            'tombstones': [],
            'merged': [],
            'merged_sources': [],
            'moved_templates': [],
            'split': [],
            'restored_persons': [],
            'quarantined_templates': [],
            'archived': [],
            'restored': [],
            'ignored': [],
            'reconciled': [],
            'snapshot_revision': snapshot.get('revision') if isinstance(snapshot, dict) else None,
        }
        with self._lock():
            state = self._load_state()
            for _, ev in indexed:
                if not isinstance(ev, dict):
                    raise ValidationError('ledger event must be a mapping')
                ev_id_raw = ev.get('id') if ev.get('id') is not None else ev.get('event_id')
                kind = str(ev.get('kind') or '')
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                if ev_id_raw is None:
                    ev_id = 'anon:%s:%s' % (kind, ev.get('seq', ''))
                else:
                    ev_id = str(ev_id_raw)
                if ev_id in state['processed_ledger']:
                    continue
                recorded_at = ev.get('recorded_at') if isinstance(ev.get('recorded_at'), str) else None
                at = recorded_at or _now_iso()
                seq_val = ev.get('seq')
                if kind in ('person.deleted', 'person_deleted'):
                    pid = payload.get('person_id')
                    if not isinstance(pid, str) or not pid:
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'ignored_missing_person_id', 'at': at,
                        }, at=at)
                        summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                        summary['processed'] += 1
                        continue
                    template_ids, consent_ids = self._collect_delete_ids(state, pid)
                    tombstone = self._make_tombstone(pid, at, 'ledger', len(template_ids), len(consent_ids))
                    for tid in template_ids:
                        self._remove_vector(tid)
                    self._append_locked(state, 'ledger.person_deleted', {
                        'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                        'outcome': 'deleted',
                        'person_id': pid, 'tombstone': copy.deepcopy(tombstone),
                        'template_ids': template_ids, 'consent_ids': consent_ids,
                        'at': at, 'source': 'ledger',
                    }, at=at)
                    summary['processed'] += 1
                    summary['deleted'].append(pid)
                    summary['removed_templates'].extend(template_ids)
                    summary['tombstones'].append(copy.deepcopy(tombstone))
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'deleted'})
                elif kind == 'merge.proposed':
                    proposal_id = payload.get('proposal_id')
                    raw_sources = payload.get('source_ids') or []
                    if isinstance(raw_sources, str):
                        raw_sources = [raw_sources]
                    sources = [s for s in raw_sources if isinstance(s, str) and s]
                    target = payload.get('target_id')
                    if isinstance(proposal_id, str) and proposal_id and isinstance(target, str) and target:
                        self._append_locked(state, 'ledger.merge_proposed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'proposal_id': proposal_id, 'source_ids': sources,
                            'target_id': target, 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'proposal_recorded'})
                    else:
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'ignored_incomplete_merge_proposal', 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
                elif kind == 'proposal.decided':
                    proposal_id = payload.get('proposal_id')
                    decision = str(payload.get('decision') or '').strip().lower()
                    proposal = state['merge_proposals'].get(proposal_id) if isinstance(proposal_id, str) else None
                    cv = payload.get('corrected_value')
                    if proposal is None and isinstance(snapshot, dict):
                        for pp in snapshot.get('proposals') or []:
                            if isinstance(pp, dict) and pp.get('id') == proposal_id and pp.get('kind') == 'merge':
                                m = pp.get('merge') or {}
                                proposal = {'proposal_id': proposal_id,
                                            'source_ids': list(m.get('source_ids') or []),
                                            'target_id': m.get('target_id'),
                                            'corrected_value': pp.get('corrected_value')}
                                if cv is None:
                                    cv = pp.get('corrected_value')
                                break
                    if proposal is None:
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'proposal_unknown', 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
                    elif decision != 'accepted':
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'merge_proposal_not_accepted', 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'not_accepted'})
                    else:
                        target = proposal.get('target_id')
                        if isinstance(cv, str) and cv.strip():
                            target = cv.strip()
                        elif isinstance(cv, dict):
                            target = cv.get('target_id') or cv.get('target') or target
                        raw_sources = proposal.get('source_ids') or []
                        if isinstance(raw_sources, str):
                            raw_sources = [raw_sources]
                        sources = []
                        for s in raw_sources:
                            if isinstance(s, str) and s and s != target and s not in sources:
                                sources.append(s)
                        if not isinstance(target, str) or not target or not sources:
                            self._append_locked(state, 'ledger.observed', {
                                'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                                'outcome': 'ignored_incomplete_merge', 'at': at,
                            }, at=at)
                            summary['processed'] += 1
                            summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                            summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
                        else:
                            merge_id = 'mrg_' + hashlib.sha256(((ev_id or '') + '|' + str(proposal_id)).encode('utf-8')).hexdigest()[:12]
                            existing = None
                            for rec in self._merge_records(state):
                                if (rec.get('target_id') == target and not rec.get('split')
                                        and set(rec.get('source_ids') or []) == set(sources)):
                                    existing = rec
                                    break
                            if existing is not None:
                                merge_id = existing.get('merge_id') or merge_id
                            moved_ids, quarantine_ids, outcome = self._append_merge_locked(
                                state, ev_id=ev_id, ledger_kind=kind, merge_id=merge_id,
                                sources=sources, target=target, at=at, merge_event_id=ev_id,
                                decision_event_id=ev_id, proposal_id=proposal_id, seq_val=seq_val)
                            summary['processed'] += 1
                            summary['merged'].append({'merge_id': merge_id, 'event_id': ev_id,
                                                      'proposal_id': proposal_id, 'source_ids': sources,
                                                      'target_id': target, 'moved_templates': moved_ids,
                                                      'outcome': outcome})
                            summary['merged_sources'].extend(sources)
                            summary['moved_templates'].extend(moved_ids)
                            if quarantine_ids:
                                summary['quarantined_templates'].extend(quarantine_ids)
                            summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': outcome})
                elif kind == 'person.archived':
                    pid = payload.get('person_id')
                    self._append_locked(state, 'ledger.person_archived', {
                        'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                        'outcome': 'archived', 'person_id': pid, 'archived_at': at, 'at': at,
                    }, at=at)
                    summary['processed'] += 1
                    if isinstance(pid, str) and pid and state['person_states'].get(pid, {}).get('status') == 'archived':
                        summary['archived'].append(pid)
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'archived'})
                elif kind == 'person.restored':
                    pid = payload.get('person_id')
                    was_archived = isinstance(pid, str) and state['person_states'].get(pid, {}).get('status') == 'archived'
                    self._append_locked(state, 'ledger.person_restored', {
                        'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                        'outcome': 'restored' if was_archived else 'noop',
                        'person_id': pid, 'restored_at': at, 'at': at,
                    }, at=at)
                    summary['processed'] += 1
                    if was_archived and isinstance(pid, str) and pid:
                        summary['restored'].append(pid)
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'restored' if was_archived else 'noop'})
                elif kind in ('person.merged', 'person.merge'):
                    target = payload.get('target_id') or payload.get('target')
                    raw_sources = payload.get('source_ids') or payload.get('sources') or []
                    if isinstance(raw_sources, str):
                        raw_sources = [raw_sources]
                    sources = []
                    for s in raw_sources:
                        if isinstance(s, str) and s and s != target and s not in sources:
                            sources.append(s)
                    merge_id = str(payload.get('merge_id') or ev_id)
                    if not target or not isinstance(target, str) or not sources:
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'ignored_incomplete_merge', 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
                        continue
                    moved_ids, quarantine_ids, outcome = self._append_merge_locked(
                        state, ev_id=ev_id, ledger_kind=kind, merge_id=merge_id,
                        sources=sources, target=target, at=at, merge_event_id=ev_id,
                        decision_event_id=payload.get('decision_event_id'),
                        proposal_id=payload.get('proposal_id'), seq_val=seq_val)
                    summary['processed'] += 1
                    summary['merged'].append({'merge_id': merge_id, 'event_id': ev_id, 'source_ids': sources,
                                              'target_id': target, 'moved_templates': moved_ids, 'outcome': outcome})
                    summary['merged_sources'].extend(sources)
                    summary['moved_templates'].extend(moved_ids)
                    if quarantine_ids:
                        summary['quarantined_templates'].extend(quarantine_ids)
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': outcome})
                elif kind == 'person.split':
                    ref = payload.get('merge_event_id') or payload.get('merge_id')
                    merge_rec = state['merges'].get(str(ref)) if ref is not None else None
                    if merge_rec is None and payload.get('merge_id') is not None:
                        merge_rec = state['merges'].get(str(payload.get('merge_id')))
                    if merge_rec is None and isinstance(snapshot, dict):
                        persons_snap = snapshot.get('persons') if isinstance(snapshot.get('persons'), dict) else {}
                        for cand in self._merge_records(state):
                            if cand.get('split'):
                                continue
                            srcs = list(cand.get('source_ids') or [])
                            if any(isinstance(persons_snap.get(s), dict) and persons_snap.get(s).get('status') == 'active' for s in srcs):
                                merge_rec = cand
                                break
                    if merge_rec is None:
                        self._append_locked(state, 'ledger.observed', {
                            'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                            'outcome': 'split_unknown_merge', 'merge_event_id': ref, 'at': at,
                        }, at=at)
                        summary['processed'] += 1
                        summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                        summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
                        continue
                    restored_pids, quarantine_ids = self._append_split_locked(
                        state, merge_rec, ev_id=ev_id, ledger_kind=kind, at=at, seq_val=seq_val, ref=ref)
                    summary['processed'] += 1
                    summary['split'].append({'merge_event_id': ref, 'event_id': ev_id, 'restored': restored_pids,
                                             'quarantined_templates': quarantine_ids})
                    summary['restored_persons'].extend(restored_pids)
                    summary['quarantined_templates'].extend(quarantine_ids)
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'restored_and_quarantined'})
                else:
                    self._append_locked(state, 'ledger.observed', {
                        'ledger_event_id': ev_id, 'ledger_kind': kind, 'ledger_seq': seq_val,
                        'outcome': 'ignored', 'at': at,
                    }, at=at)
                    summary['processed'] += 1
                    summary['ignored'].append({'event_id': ev_id, 'kind': kind})
                    summary['applied_events'].append({'event_id': ev_id, 'kind': kind, 'outcome': 'ignored'})
            if isinstance(snapshot, dict):
                self._reconcile_snapshot_locked(state, snapshot, summary, _now_iso())
            summary['total_processed_ledger_events'] = len(state['processed_ledger'])
        return summary

    def _reconcile_snapshot_locked(self, state, snapshot, summary, at):
        persons = snapshot.get('persons') if isinstance(snapshot, dict) else None
        if not isinstance(persons, dict):
            return
        for pid in sorted(persons):
            info = persons.get(pid)
            if not isinstance(info, dict) or info.get('status') != 'deleted':
                continue
            if not isinstance(pid, str) or not pid:
                continue
            template_ids, consent_ids = self._collect_delete_ids(state, pid)
            existing = state['tombstones'].get(pid)
            pst = state['person_states'].get(pid) or {}
            if not template_ids and not consent_ids and existing is not None and pst.get('status') == 'deleted':
                continue
            deleted_at = info.get('deleted_at') if isinstance(info.get('deleted_at'), str) and info.get('deleted_at') else at
            tombstone = self._make_tombstone(pid, deleted_at, 'ledger', len(template_ids), len(consent_ids))
            for tid in template_ids:
                self._remove_vector(tid)
            ledger_eid = 'snapshot:delete:' + pid
            self._append_locked(state, 'ledger.person_deleted', {
                'ledger_event_id': ledger_eid, 'ledger_kind': 'snapshot.deleted', 'ledger_seq': None,
                'outcome': 'deleted_snapshot', 'person_id': pid,
                'tombstone': copy.deepcopy(tombstone), 'template_ids': template_ids,
                'consent_ids': consent_ids, 'at': at, 'source': 'snapshot',
            }, at=at)
            summary['deleted'].append(pid)
            summary['removed_templates'].extend(template_ids)
            summary['tombstones'].append(copy.deepcopy(tombstone))
            summary['reconciled'].append({'kind': 'deleted', 'person_id': pid, 'templates_deleted': len(template_ids)})
            summary['applied_events'].append({'event_id': ledger_eid, 'kind': 'snapshot.deleted', 'outcome': 'deleted'})
        for pid in sorted(persons):
            info = persons.get(pid)
            if not isinstance(info, dict) or info.get('status') != 'merged':
                continue
            if not isinstance(pid, str) or not pid:
                continue
            target = info.get('merged_into')
            if not isinstance(target, str) or not target or target == pid:
                continue
            tinfo = persons.get(target)
            if isinstance(tinfo, dict) and tinfo.get('status') == 'deleted':
                continue
            templates = [tid for tid, t in state['templates'].items() if t.get('person_id') == pid]
            consents = [cid for cid, c in state['consents'].items() if c.get('person_id') == pid]
            pst = state['person_states'].get(pid) or {}
            existing_rec = self._find_open_merge(state, pid, target)
            if (not templates and not consents and pst.get('status') == 'merged'
                    and pst.get('merged_into') == target and existing_rec is not None):
                continue
            if existing_rec is not None:
                merge_id = existing_rec.get('merge_id')
                merge_event_id = existing_rec.get('merge_event_id') or existing_rec.get('ledger_event_id')
                decision_event_id = existing_rec.get('decision_event_id')
                proposal_id = existing_rec.get('proposal_id')
                merge_sources = list(existing_rec.get('source_ids') or [pid])
            else:
                merge_id = 'mrg_snap_' + hashlib.sha256((pid + '|' + target).encode('utf-8')).hexdigest()[:12]
                merge_event_id = 'snapshot:merge_event:' + merge_id
                decision_event_id = None
                proposal_id = None
                merge_sources = [pid]
            ev_id = 'snapshot:merge:%s:%s' % (merge_id, pid)
            moved_ids, quarantine_ids, outcome = self._append_merge_locked(
                state, ev_id=ev_id, ledger_kind='snapshot.merged', merge_id=merge_id,
                sources=merge_sources, target=target, at=at, merge_event_id=merge_event_id,
                decision_event_id=decision_event_id, proposal_id=proposal_id, seq_val=None)
            summary['merged'].append({'merge_id': merge_id, 'event_id': ev_id, 'source_ids': merge_sources,
                                      'target_id': target, 'moved_templates': moved_ids, 'outcome': outcome})
            summary['merged_sources'].append(pid)
            summary['moved_templates'].extend(moved_ids)
            if quarantine_ids:
                summary['quarantined_templates'].extend(quarantine_ids)
            summary['reconciled'].append({'kind': 'merged', 'person_id': pid, 'merge_id': merge_id,
                                          'target_id': target, 'moved_templates': moved_ids})
            summary['applied_events'].append({'event_id': ev_id, 'kind': 'snapshot.merged', 'outcome': outcome})
        for rec in self._merge_records(state):
            if rec.get('split'):
                continue
            target = rec.get('target_id')
            sources = list(rec.get('source_ids') or [])
            if not target or not sources:
                continue
            restored = []
            for s in sources:
                sinfo = persons.get(s)
                if isinstance(sinfo, dict) and sinfo.get('status') == 'active' and sinfo.get('merged_into') is None:
                    restored.append(s)
            if not restored:
                continue
            merge_id = rec.get('merge_id')
            ev_id = 'snapshot:split:' + str(merge_id)
            restored_pids, quarantine_ids = self._append_split_locked(
                state, rec, ev_id=ev_id, ledger_kind='snapshot.split', at=at, seq_val=None)
            restored_set = set(restored_pids) | set(restored)
            summary['split'].append({'merge_event_id': rec.get('merge_event_id'), 'event_id': ev_id,
                                     'restored': sorted(restored_set), 'quarantined_templates': quarantine_ids})
            summary['restored_persons'].extend(sorted(restored_set))
            summary['quarantined_templates'].extend(quarantine_ids)
            summary['reconciled'].append({'kind': 'split', 'merge_id': merge_id, 'restored': sorted(restored_set)})
            summary['applied_events'].append({'event_id': ev_id, 'kind': 'snapshot.split', 'outcome': 'restored_and_quarantined'})
