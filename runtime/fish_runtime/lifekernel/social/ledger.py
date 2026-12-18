# -*- coding: utf-8 -*-
"""Single-writer social ledger: append-only events.jsonl + deterministic snapshot.json."""
from __future__ import annotations

import copy
import json
import os
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from .authority import effective_id, validate_event, validate_writer
from .errors import AuthorityError, NotFoundError, SocialError, ValidationError
from .snapshot import (
    canonical_snapshot_bytes,
    extract_self_name,
    ledger_digest,
    project_state,
    state_to_snapshot,
)

# Process-wide lock registry (per real social dir) shared by all SocialStore instances.
_PROCESS_LOCKS = {}
_PROCESS_LOCKS_GUARD = threading.Lock()


def _repo_root():
    return Path(__file__).resolve().parents[4]


def resolve_data_root(data_root=None):
    """Resolve the data root per contract §1 (env > repo data/ > runtime/fish_runtime)."""
    if data_root is not None:
        if not isinstance(data_root, (str, os.PathLike)):
            raise ValidationError('data_root must be a path')
        return os.path.abspath(os.fspath(data_root))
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
    repo = _repo_root()
    data = repo / 'data'
    if (data / 'lifekernel' / 'state' / 'life_state.json').is_file():
        return str(data)
    return str(repo / 'runtime' / 'fish_runtime')


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _normalize_at(at):
    if at is None:
        return _now_iso()
    if isinstance(at, datetime):
        dt = at
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.isoformat().replace('+00:00', 'Z')
    if isinstance(at, str) and at.strip():
        return at
    raise ValidationError('at must be an ISO timestamp string or datetime')


def _normalize_confidence(confidence):
    if isinstance(confidence, bool) or not isinstance(confidence, (int, float)):
        raise ValidationError('confidence must be a number in [0, 1]')
    val = float(confidence)
    if not (0.0 <= val <= 1.0):
        raise ValidationError('confidence must be in [0, 1]')
    return val


def _normalize_evidence(evidence):
    if evidence is None:
        return []
    if not isinstance(evidence, (list, tuple)):
        raise ValidationError('evidence must be a list')
    out = []
    for item in evidence:
        if isinstance(item, str):
            if not item.strip():
                raise ValidationError('evidence string must not be blank')
            out.append({'type': 'memory', 'ref': item})
            continue
        if not isinstance(item, dict):
            raise ValidationError('evidence items must be objects or strings')
        d = copy.deepcopy(item)
        t = d.get('type')
        if not isinstance(t, str) or not t.strip():
            raise ValidationError("evidence item requires a string 'type'")
        out.append(d)
    return out


def _validate_json_safe(value):
    try:
        json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False)
    except (TypeError, ValueError) as exc:
        raise ValidationError('value is not JSON-serializable: %s' % exc)


def _process_rlock(key):
    with _PROCESS_LOCKS_GUARD:
        rlock = _PROCESS_LOCKS.get(key)
        if rlock is None:
            rlock = threading.RLock()
            _PROCESS_LOCKS[key] = rlock
        return rlock


def _acquire_file_lock(fh, timeout=60.0):
    if os.name == 'nt':
        import msvcrt
        fh.seek(0, os.SEEK_END)
        if fh.tell() == 0:
            fh.write(b'\0')
            fh.flush()
        deadline = time.monotonic() + timeout
        while True:
            try:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if time.monotonic() >= deadline:
                    raise SocialError('timeout acquiring social ledger file lock') from exc
                time.sleep(0.01)
    else:
        import fcntl
        fcntl.flock(fh.fileno(), fcntl.LOCK_EX)


def _release_file_lock(fh):
    if os.name == 'nt':
        import msvcrt
        fh.seek(0)
        msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
    else:
        import fcntl
        fcntl.flock(fh.fileno(), fcntl.LOCK_UN)


class SocialStore:
    """The only writer of <data_root>/state/social/{events.jsonl,snapshot.json}."""

    def __init__(self, data_root=None):
        self.data_root = resolve_data_root(data_root)
        self.social_dir = os.path.join(self.data_root, 'state', 'social')
        self.events_path = os.path.join(self.social_dir, 'events.jsonl')
        self.snapshot_path = os.path.join(self.social_dir, 'snapshot.json')

    # ------------------------------------------------------------------ locks
    @contextmanager
    def _exclusive(self, create=True):
        key = os.path.normcase(os.path.realpath(self.social_dir))
        rlock = _process_rlock(key)
        rlock.acquire()
        fh = None
        try:
            if create:
                os.makedirs(self.social_dir, exist_ok=True)
            elif not os.path.isdir(self.social_dir):
                yield
                return
            lock_path = os.path.join(self.social_dir, '.events.lock')
            fh = open(lock_path, 'a+b')
            _acquire_file_lock(fh)
            try:
                yield
            finally:
                try:
                    _release_file_lock(fh)
                finally:
                    fh.close()
        finally:
            rlock.release()

    # ------------------------------------------------------------ ledger io
    def _read_events_raw(self):
        try:
            with open(self.events_path, 'rb') as f:
                raw = f.read()
        except FileNotFoundError:
            return b'', []
        events = []
        for idx, line in enumerate(raw.splitlines()):
            if not line.strip():
                continue
            try:
                obj = json.loads(line.decode('utf-8'))
            except Exception as exc:
                raise ValidationError('corrupt social ledger at line %d: %s' % (idx + 1, exc))
            if not isinstance(obj, dict) or 'id' not in obj or 'seq' not in obj or 'kind' not in obj:
                raise ValidationError('corrupt social ledger event at line %d' % (idx + 1))
            events.append(obj)
        return raw, events

    def _write_snapshot_bytes_atomic(self, data):
        os.makedirs(self.social_dir, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix='.snapshot.', suffix='.tmp', dir=self.social_dir)
        try:
            with os.fdopen(fd, 'wb') as f:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, self.snapshot_path)
        except Exception:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise

    def _write_snapshot_atomic(self, snap):
        self._write_snapshot_bytes_atomic(canonical_snapshot_bytes(snap))

    def _self_name(self):
        return extract_self_name(self.data_root)

    # ------------------------------------------------------------ id helpers
    @staticmethod
    def _new_id(prefix, used):
        for _ in range(200):
            cand = '%s_%s' % (prefix, uuid.uuid4().hex[:12])
            if cand not in used:
                return cand
        raise SocialError('could not allocate a unique id')

    def _prepare_payload(self, kind, p, state, events, writer):
        if kind == 'relation.asserted':
            if 'from' not in p and 'from_id' in p:
                p['from'] = p.pop('from_id')
            if 'to' not in p and 'to_id' in p:
                p['to'] = p.pop('to_id')
        if kind == 'person.created':
            if p.get('person_id') in (None, ''):
                p['person_id'] = self._new_id('p', set(state['persons']))
            p.setdefault('provisional', writer == 'self')
            p.setdefault('is_owner', False)
        elif kind == 'person.proposed':
            if p.get('person_id') in (None, ''):
                p['person_id'] = self._new_id('p', set(state['persons']) | set(state['proposals']))
            p.setdefault('provisional', True)
            p.setdefault('note', '')
            p.setdefault('source', '')
        elif kind == 'claim.recorded':
            if p.get('claim_id') in (None, ''):
                p['claim_id'] = self._new_id('clm', set(state['claims']) | set(state['proposals']))
        elif kind == 'relation.asserted':
            if p.get('relation_id') in (None, ''):
                p['relation_id'] = self._new_id('rel', set(state['relations']) | set(state['proposals']))
        elif kind == 'address.set':
            if p.get('address_id') in (None, ''):
                p['address_id'] = self._new_id('addr', set(state['addresses']))
            p.setdefault('speaker', 'self')
            p.setdefault('context', 'default')
            p.setdefault('formal', True)
        elif kind == 'merge.proposed':
            if p.get('proposal_id') in (None, ''):
                p['proposal_id'] = self._new_id('mrgp', set(state['proposals']))
        elif kind == 'person.merged':
            if p.get('merge_id') in (None, ''):
                p['merge_id'] = self._new_id('mrg', set(state['merges']))
        elif kind == 'person.split':
            if 'merge_event_id' not in p and p.get('merge_id') is not None:
                p['merge_event_id'] = p.get('merge_id')
        elif kind == 'proposal.decided':
            p.setdefault('note', '')
        elif kind == 'person.deleted':
            p.setdefault('reason', '')
            p.setdefault('purge', True)
        elif kind in ('claim.retracted', 'claim.staled'):
            p.setdefault('reason', '')
        return p

    # --------------------------------------------------------------- append
    def _append_locked(self, kind, payload, *, writer, basis='', confidence=None, evidence=None,
                       actor=None, at=None, event_id=None):
        if event_id is not None and (not isinstance(event_id, str) or not event_id.strip()):
            raise ValidationError('event_id must be a non-empty string')
        raw, events = self._read_events_raw()
        if event_id is not None:
            for e in events:
                if e.get('id') == event_id:
                    return copy.deepcopy(e), False
        validate_writer(writer)
        if not isinstance(kind, str) or not kind.strip():
            raise ValidationError('kind must be a non-empty string')
        if not isinstance(payload, dict):
            raise ValidationError('payload must be an object')
        if basis is None:
            basis = ''
        if not isinstance(basis, str):
            raise ValidationError('basis must be a string')
        if actor is not None and not isinstance(actor, str):
            raise ValidationError('actor must be a string')
        conf = 1.0 if confidence is None else _normalize_confidence(confidence)
        evid = _normalize_evidence(evidence)
        recorded_at = _normalize_at(at)
        p = copy.deepcopy(payload)
        state = project_state(events)
        p = self._prepare_payload(kind, p, state, events, writer)
        _validate_json_safe(p)
        action = validate_event(kind, p, writer=writer, state=state, basis=basis, evidence=evid)
        if isinstance(action, tuple) and action and action[0] == 'skip':
            skip_id = action[1]
            for e in events:
                if e.get('id') == skip_id:
                    return copy.deepcopy(e), False
            raise ValidationError('idempotent skip target event %r not found' % (skip_id,))
        eid = event_id or self._new_id('evt', {e.get('id') for e in events})
        last_seq = events[-1].get('seq') if events else 0
        if not isinstance(last_seq, int) or isinstance(last_seq, bool):
            last_seq = len(events)
        seq = last_seq + 1
        ev = {
            'id': eid,
            'seq': seq,
            'recorded_at': recorded_at,
            'kind': kind,
            'writer': writer,
            'basis': basis,
            'confidence': conf,
            'evidence': evid,
            'payload': p,
        }
        if actor is not None:
            ev['actor'] = actor
        new_events = events + [ev]
        # Validate that the deterministic projection can consume the new event before writing.
        new_state = project_state(new_events)
        line = json.dumps(ev, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)
        prefix = b'' if (not raw or raw.endswith(b'\n')) else b'\n'
        chunk = prefix + line.encode('utf-8') + b'\n'
        os.makedirs(self.social_dir, exist_ok=True)
        with open(self.events_path, 'ab') as f:
            f.write(chunk)
            f.flush()
            os.fsync(f.fileno())
        new_raw = raw + chunk
        snap = state_to_snapshot(new_state, self._self_name(), new_raw)
        self._write_snapshot_atomic(snap)
        return copy.deepcopy(ev), True

    def append(self, kind, payload, *, writer, basis='', confidence=None, evidence=None,
               actor=None, at=None, event_id=None):
        with self._exclusive(create=True):
            ev, _wrote = self._append_locked(kind, payload, writer=writer, basis=basis,
                                             confidence=confidence, evidence=evidence,
                                             actor=actor, at=at, event_id=event_id)
        return ev

    # ---------------------------------------------------------- person APIs
    def create_person(self, *, writer, display_name, person_id=None, provisional=None,
                      is_owner=False, basis='', evidence=None, confidence=None, actor=None):
        payload = {
            'person_id': person_id,
            'display_name': display_name,
            'provisional': (writer == 'self') if provisional is None else provisional,
            'is_owner': is_owner,
        }
        return self.append('person.created', payload, writer=writer, basis=basis,
                           confidence=confidence, evidence=evidence, actor=actor)

    def update_person(self, person_id, patch, *, writer, basis='', evidence=None):
        if writer != 'owner' or not isinstance(patch, dict) or 'display_name' not in patch:
            return self.append('person.updated', {'person_id': person_id, 'patch': copy.deepcopy(patch)},
                               writer=writer, basis=basis, evidence=evidence)
        # Owner renaming a person is an identity correction, not just a UI
        # label change: keep confirmed formal_name, confirmed address/intro
        # and owner locks consistent in the same locked write transaction.
        with self._exclusive(create=True):
            _raw, events = self._read_events_raw()
            state = project_state(events)
            person = (state.get('persons') or {}).get(person_id)
            old_name = person.get('display_name') if isinstance(person, dict) else None
            new_name = patch.get('display_name')
            ev, _wrote = self._append_locked(
                'person.updated', {'person_id': person_id, 'patch': copy.deepcopy(patch)},
                writer=writer, basis=basis, evidence=evidence,
            )
            if (person is None or not isinstance(new_name, str) or not new_name.strip()
                    or new_name == old_name):
                return copy.deepcopy(ev)

            def latest(recs):
                return max(recs, key=lambda r: (
                    int(r.get('_seq', 0) or 0), str(r.get('id') or ''),
                    str(r.get('recorded_at') or ''),
                ))

            def effective_pid(pid):
                seen = set()
                cur = pid
                persons = state.get('persons') or {}
                while cur in persons and cur not in seen:
                    seen.add(cur)
                    rec = persons[cur]
                    if rec.get('status') == 'merged' and rec.get('merged_into'):
                        cur = rec['merged_into']
                        continue
                    break
                return cur

            target = effective_pid(person_id)

            # 1) confirmed formal_name follows the owner's new display name
            #    and establishes the owner correction lock.
            self._append_locked(
                'claim.recorded', {
                    'claim_id': None,
                    'subject_type': 'person',
                    'subject_id': person_id,
                    'field': 'formal_name',
                    'value': new_name,
                    'layer': 'confirmed',
                },
                writer='owner', basis=basis, evidence=evidence,
            )

            # 2) confirmed addresses whose direct still equals the old display
            #    name follow the rename (custom aliases are left untouched).
            by_context = {}
            for a in (state.get('addresses') or {}).values():
                if not isinstance(a, dict) or a.get('status') != 'active':
                    continue
                if a.get('layer') != 'confirmed' or a.get('speaker') != 'self':
                    continue
                addressee = a.get('addressee')
                if not isinstance(addressee, str) or effective_pid(addressee) != target:
                    continue
                by_context.setdefault(a.get('context', 'default'), []).append(a)

            for context in sorted(by_context):
                recs = by_context[context]

                def pick(which):
                    value_key = which
                    clear_key = 'clear_' + which
                    for tier_writer in ('owner', 'preset'):
                        tier = [a for a in recs if a.get('writer') == tier_writer]
                        cands = [a for a in tier if a.get(clear_key) or (
                            isinstance(a.get(value_key), str) and a.get(value_key))]
                        if not cands:
                            continue
                        selected = latest(cands)
                        if selected.get(clear_key):
                            return None
                        return selected.get(value_key)
                    return None

                current_direct = pick('direct')
                current_intro = pick('intro')
                if current_direct == old_name:
                    new_direct = new_name
                    new_intro = (current_intro.replace(old_name, new_name)
                                 if isinstance(current_intro, str) and current_intro else None)
                elif isinstance(current_intro, str) and old_name in current_intro:
                    # Custom direct alias stays as the owner set it, but an
                    # intro mentioning the old display name still follows it.
                    new_direct = current_direct
                    new_intro = current_intro.replace(old_name, new_name)
                else:
                    continue
                payload = {
                    'address_id': None,
                    'speaker': 'self',
                    'addressee': person_id,
                    'context': context,
                    'direct': new_direct,
                    'intro': new_intro,
                    'formal': True,
                    'layer': 'confirmed',
                }
                self._append_locked('address.set', payload, writer='owner',
                                    basis=basis, evidence=evidence)
            return copy.deepcopy(ev)

    def record_claim(self, subject_type, subject_id, field, value, *, layer, writer, basis='',
                     confidence=None, evidence=None, actor=None, claim_id=None):
        payload = {
            'claim_id': claim_id,
            'subject_type': subject_type,
            'subject_id': subject_id,
            'field': field,
            'value': copy.deepcopy(value),
            'layer': layer,
        }
        return self.append('claim.recorded', payload, writer=writer, basis=basis,
                           confidence=confidence, evidence=evidence, actor=actor)

    def retract_claim(self, claim_id, *, writer, reason='', basis=''):
        return self.append('claim.retracted', {'claim_id': claim_id, 'reason': reason},
                           writer=writer, basis=basis)

    def set_address(self, *, addressee, speaker='self', context='default', direct=None, intro=None,
                    formal=True, layer='confirmed', writer, basis='', evidence=None,
                    clear_intro=False, clear_direct=False):
        payload = {
            'address_id': None,
            'speaker': speaker,
            'addressee': addressee,
            'context': context,
            'direct': direct,
            'intro': intro,
            'formal': formal,
            'layer': layer,
        }
        if clear_intro:
            payload['clear_intro'] = True
        if clear_direct:
            payload['clear_direct'] = True

        def _effective_confirmed_direct(state):
            persons = state.get('persons') or {}
            eff = addressee if addressee == 'self' else effective_id(state, addressee)
            candidates = []
            for a in (state.get('addresses') or {}).values():
                if not isinstance(a, dict) or a.get('status') != 'active':
                    continue
                if a.get('layer') != 'confirmed' or a.get('writer') not in ('owner', 'preset'):
                    continue
                if a.get('speaker') != speaker or a.get('context', 'default') != context:
                    continue
                addr = a.get('addressee')
                if addr != 'self' and addr not in persons:
                    continue
                if (addr if addr == 'self' else effective_id(state, addr)) != eff:
                    continue
                candidates.append(a)
            for tier_writer in ('owner', 'preset'):
                tier = [a for a in candidates if a.get('writer') == tier_writer]
                tier.sort(key=lambda r: (
                    int(r.get('_seq', 0) or 0), str(r.get('id') or ''),
                    str(r.get('recorded_at') or ''),
                ), reverse=True)
                for rec in tier:
                    if rec.get('clear_direct'):
                        return None
                    val = rec.get('direct')
                    if isinstance(val, str) and val.strip():
                        return val
            return None

        with self._exclusive(create=True):
            _raw, events = self._read_events_raw()
            # M-6: direct and intro are independent fields.  A confirmed
            # partial update that does not touch direct keeps the currently
            # effective owner/preset direct instead of silently clearing it.
            # An omitted intro still follows the H-2 rule: it is treated as
            # cleared/invalid and never inherited from older records.
            if (direct is None and not clear_direct and layer == 'confirmed'
                    and writer in ('preset', 'owner')):
                state = project_state(events)
                inherited = _effective_confirmed_direct(state)
                if inherited is not None:
                    payload['direct'] = inherited
            ev, _wrote = self._append_locked(
                'address.set', payload, writer=writer, basis=basis, evidence=evidence,
            )
        return copy.deepcopy(ev)

    def add_relation(self, *, from_id, to_id, kind, layer, writer, basis='', confidence=None, evidence=None):
        payload = {
            'relation_id': None,
            'from': from_id,
            'to': to_id,
            'kind': kind,
            'layer': layer,
        }
        return self.append('relation.asserted', payload, writer=writer, basis=basis,
                           confidence=confidence, evidence=evidence)

    # ------------------------------------------------------------- proposals
    def propose_person(self, display_name, *, person_id=None, note='', source='',
                       writer='agent', basis='', confidence=None, evidence=None,
                       actor=None, event_id=None, at=None):
        """Propose a new person candidate (never creates a person by itself).

        Idempotent: repeated calls with the same display_name (or same explicit
        person_id and display_name) return the existing proposal event instead of
        appending a duplicate candidate."""
        if not isinstance(display_name, str) or not display_name.strip():
            raise ValidationError('display_name must be a non-empty string')
        payload = {
            'person_id': person_id,
            'display_name': display_name.strip(),
            'provisional': True,
            'note': note if isinstance(note, str) else '',
            'source': source if isinstance(source, str) else '',
        }
        with self._exclusive(create=True):
            _raw, events = self._read_events_raw()
            if event_id is None:
                state = project_state(events)
                match = None
                if person_id:
                    pp = state.get('proposals', {}).get(person_id)
                    if (pp is not None and pp.get('kind') == 'new_person'
                            and pp.get('display_name') == payload['display_name']):
                        match = pp
                else:
                    for pp in sorted(state.get('proposals', {}).values(),
                                     key=lambda x: (x.get('_seq', 0), x.get('id', ''))):
                        if pp.get('kind') == 'new_person' and pp.get('display_name') == payload['display_name']:
                            match = pp
                            break
                if match is not None:
                    eid = match.get('_event_id') or match.get('event_id')
                    for e in events:
                        if e.get('id') == eid:
                            return copy.deepcopy(e)
            ev, _wrote = self._append_locked(
                'person.proposed', payload, writer=writer, basis=basis,
                confidence=confidence, evidence=evidence, actor=actor, at=at,
                event_id=event_id,
            )
            return ev

    propose_new_person = propose_person

    def propose_claim(self, subject_type, subject_id, field, value, *, writer='agent', basis='',
                      confidence=None, evidence=None, actor=None):
        return self.record_claim(subject_type, subject_id, field, value, layer='proposed',
                                 writer=writer, basis=basis, confidence=confidence,
                                 evidence=evidence, actor=actor)

    def propose_relation(self, *, from_id, to_id, kind, writer='agent', basis='',
                         confidence=None, evidence=None):
        return self.add_relation(from_id=from_id, to_id=to_id, kind=kind, layer='proposed',
                                 writer=writer, basis=basis, confidence=confidence, evidence=evidence)

    def propose_merge(self, source_ids, target_id, *, writer='agent', basis='', evidence=None):
        payload = {'proposal_id': None, 'source_ids': list(source_ids) if isinstance(source_ids, (list, tuple)) else source_ids,
                   'target_id': target_id}
        return self.append('merge.proposed', payload, writer=writer, basis=basis, evidence=evidence)

    def decide_proposal(self, proposal_id, *, accept, writer='owner', basis='', corrected_value=None, note=''):
        if not isinstance(accept, bool):
            raise ValidationError('accept must be a boolean')
        payload = {
            'proposal_id': proposal_id,
            'decision': 'accepted' if accept else 'rejected',
            'note': note,
        }
        if corrected_value is not None:
            payload['corrected_value'] = copy.deepcopy(corrected_value)
        ev = self.append('proposal.decided', payload, writer=writer, basis=basis)
        if accept:
            # Owner-confirmed merges (merge.proposed proposals) and other accepted
            # proposals may change voiceprint lifecycle; keep custody reconciled.
            self._notify_voiceprints()
        return ev

    # ---------------------------------------------------- merge / lifecycle
    def merge_persons(self, source_ids, target_id, *, writer='owner', basis='', evidence=None):
        payload = {'merge_id': None,
                   'source_ids': list(source_ids) if isinstance(source_ids, (list, tuple)) else source_ids,
                   'target_id': target_id}
        ev = self.append('person.merged', payload, writer=writer, basis=basis, evidence=evidence)
        self._notify_voiceprints()
        return ev

    def split_merge(self, merge_event_id, *, writer='owner', reason=''):
        ev = self.append('person.split', {'merge_event_id': merge_event_id, 'reason': reason},
                         writer=writer)
        self._notify_voiceprints()
        return ev

    def archive_person(self, person_id, *, writer='owner', basis=''):
        ev = self.append('person.archived', {'person_id': person_id}, writer=writer, basis=basis)
        self._notify_voiceprints()
        return ev

    def restore_person(self, person_id, *, writer='owner', basis=''):
        ev = self.append('person.restored', {'person_id': person_id}, writer=writer, basis=basis)
        self._notify_voiceprints()
        return ev

    def _notify_voiceprints(self):
        try:
            from . import voiceprints as vp
        except Exception:
            return
        cls = getattr(vp, 'VoiceprintCustody', None)
        if cls is None:
            return
        try:
            try:
                custody = cls(self.data_root)
            except TypeError:
                custody = cls(data_root=self.data_root)
            sync = getattr(custody, 'sync_with_ledger', None)
            if callable(sync):
                sync(self)
        except Exception:
            return

    def delete_person(self, person_id, *, writer='owner', basis='', reason=''):
        ev = self.append('person.deleted', {'person_id': person_id, 'reason': reason, 'purge': True},
                         writer=writer, basis=basis)
        self._notify_voiceprints()
        return ev

    # --------------------------------------------------------------- reads
    def rebuild_snapshot(self):
        with self._exclusive(create=True):
            raw, events = self._read_events_raw()
            state = project_state(events)
            snap = state_to_snapshot(state, self._self_name(), raw)
            self._write_snapshot_atomic(snap)
            return snap

    def read_snapshot(self, *, rebuild_if_stale=True):
        with self._exclusive(create=True):
            raw, events = self._read_events_raw()
            state = project_state(events)
            snap = state_to_snapshot(state, self._self_name(), raw)
            canonical = canonical_snapshot_bytes(snap)
            try:
                with open(self.snapshot_path, 'rb') as f:
                    existing = f.read()
            except FileNotFoundError:
                existing = None
            if existing == canonical:
                return snap
            if rebuild_if_stale:
                self._write_snapshot_bytes_atomic(canonical)
                return snap
            if existing is not None:
                try:
                    parsed = json.loads(existing.decode('utf-8'))
                    if isinstance(parsed, dict):
                        return parsed
                except Exception:
                    pass
            raise ValidationError('snapshot is missing or stale (rebuild_if_stale=False)')

    def _event_touches_person(self, ev, pid, state):
        payload = ev.get('payload') or {}
        kind = ev.get('kind')
        for key in ('person_id', 'subject_id', 'addressee', 'from', 'to', 'target_id'):
            if payload.get(key) == pid:
                return True
        if pid in (payload.get('source_ids') or []):
            return True
        if kind in ('claim.retracted', 'claim.staled'):
            c = (state.get('claims') or {}).get(payload.get('claim_id'))
            if c and c.get('subject_type') == 'person' and c.get('subject_id') == pid:
                return True
        if kind == 'proposal.decided':
            pp = (state.get('proposals') or {}).get(payload.get('proposal_id'))
            if pp:
                if pp.get('subject_id') == pid:
                    return True
                rel = pp.get('relation') or {}
                if rel.get('from') == pid or rel.get('to') == pid:
                    return True
                m = pp.get('merge') or {}
                if pid in (m.get('source_ids') or []) or m.get('target_id') == pid:
                    return True
        if kind in ('person.merged', 'person.split'):
            ref = payload.get('merge_id') if kind == 'person.merged' else payload.get('merge_event_id')
            for m in (state.get('merges') or {}).values():
                if m.get('id') == ref or m.get('event_id') == ref:
                    if pid in (m.get('source_ids') or []) or m.get('target_id') == pid:
                        return True
        return False

    def events(self, *, person_id=None, limit=None, since_seq=None):
        if limit is not None:
            if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
                raise ValidationError('limit must be a non-negative integer')
        if since_seq is not None:
            if not isinstance(since_seq, int) or isinstance(since_seq, bool):
                raise ValidationError('since_seq must be an integer')
        if person_id is not None and (not isinstance(person_id, str) or not person_id.strip()):
            raise ValidationError('person_id must be a non-empty string')
        if not os.path.isdir(self.social_dir) or not os.path.isfile(self.events_path):
            return []
        with self._exclusive(create=False):
            _raw, all_events = self._read_events_raw()
        evs = list(all_events)
        state = None
        if person_id is not None or any(e.get('kind') == 'proposal.decided' for e in evs):
            try:
                state = project_state(all_events)
            except SocialError:
                state = {'proposals': {}, 'claims': {}, 'merges': {}}
        if since_seq is not None:
            evs = [e for e in evs if isinstance(e.get('seq'), int) and e['seq'] > since_seq]
        if person_id is not None:
            evs = [e for e in evs if self._event_touches_person(e, person_id, state or {})]
        if limit is not None:
            evs = evs[:limit] if limit > 0 else []
        return copy.deepcopy(evs)

    def get_person(self, person_id, *, include_history=True):
        if not os.path.isfile(self.events_path):
            return None
        snap = self.read_snapshot()
        person = (snap.get('persons') or {}).get(person_id)
        if person is None:
            return None
        person = copy.deepcopy(person)
        if not include_history:
            if 'current' in person:
                cur = person.get('current') or {}
                person['claims'] = {f: [copy.deepcopy(c)] for f, c in cur.items()}
            if isinstance(person.get('relations'), list):
                person['relations'] = [r for r in person['relations'] if r.get('status') == 'active']
            if isinstance(person.get('addresses'), list):
                person['addresses'] = [a for a in person['addresses'] if a.get('status') == 'active']
        return person

    def status(self):
        info = {
            'data_root': self.data_root,
            'social_dir': self.social_dir,
            'events_path': self.events_path,
            'snapshot_path': self.snapshot_path,
        }
        if not os.path.isdir(self.social_dir):
            info.update({
                'events': 0, 'revision': 0, 'last_event_id': None,
                'digest': ledger_digest(b''),
                'snapshot_exists': False, 'snapshot_matches': False, 'snapshot_stale': False,
                'owner_id': None, 'self_name': self._self_name(),
                'persons_active': 0, 'persons_archived': 0, 'persons_provisional': 0,
                'relations_active': 0, 'pending_proposals': 0,
                'stats': {'persons_active': 0, 'persons_archived': 0, 'persons_provisional': 0,
                          'relations_active': 0, 'pending_proposals': 0, 'events': 0},
            })
            return info
        with self._exclusive(create=False):
            raw, events = self._read_events_raw()
            state = project_state(events)
            snap = state_to_snapshot(state, self._self_name(), raw)
            canonical = canonical_snapshot_bytes(snap)
            try:
                with open(self.snapshot_path, 'rb') as f:
                    existing = f.read()
                exists = True
            except FileNotFoundError:
                existing = None
                exists = False
            matches = bool(exists and existing == canonical)
        stats = snap['stats']
        info.update({
            'events': len(events),
            'revision': snap['revision'],
            'last_event_id': snap['last_event_id'],
            'digest': snap['digest'],
            'snapshot_exists': exists,
            'snapshot_matches': matches,
            'snapshot_stale': not matches,
            'owner_id': snap['owner_id'],
            'self_name': snap['self']['name'],
            'persons_active': stats['persons_active'],
            'persons_archived': stats['persons_archived'],
            'persons_provisional': stats['persons_provisional'],
            'relations_active': stats['relations_active'],
            'pending_proposals': stats['pending_proposals'],
            'stats': stats,
        })
        return info


def get_store(data_root=None):
    return SocialStore(data_root)
