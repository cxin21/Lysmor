# -*- coding: utf-8 -*-
"""Owner HTTP API for the "人物志" (social profiles) standalone page.

Pure functional routing layer over SocialStore / VoiceprintCustody.  It does
not import or depend on the standalone_webchat server globals; the webchat
Handler only needs to forward /api/social/* requests here.

Security model:
  * All mutations are performed with writer='owner' / by='owner' hard-coded.
  * Request bodies may never escalate identity: any attempt to pass a
    writer/authority/actor/by other than 'owner' is rejected with 403 before
    touching the ledger.
  * Every read path is tolerant of a missing (unmigrated) ledger and returns
    an explicit ok:false/initialized:false empty view instead of a 500.
  * Error payloads are short, safe summaries (no stack traces, absolute
    paths, or voiceprint vectors).
"""
from __future__ import annotations

import copy
import base64
import binascii
import hashlib
import json
import math
import os
import re
import urllib.error
import urllib.request
from urllib.parse import unquote

from . import voice_settings
from .errors import AuthorityError, NotFoundError, SocialError, ValidationError
from .ledger import SocialStore
from .resolve import relation_zh, resolve_address, resolve_owner
from .snapshot import SCHEMA_VERSION, extract_self_name

PREFIX = '/api/social/'
MAX_EVENT_LIMIT = 500
DEFAULT_EVENT_LIMIT = 100
MAX_EMBED_AUDIO_BYTES = 2 * 1024 * 1024
EMBED_TIMEOUT_SECONDS = 8
DEFAULT_SPEAKER_URL = 'http://127.0.0.1:8765'
DEFAULT_SPEAKER_MODEL = 'wespeaker_resnet34'

EMPTY_STATS = {
    'persons_active': 0,
    'persons_archived': 0,
    'persons_provisional': 0,
    'relations_active': 0,
    'pending_proposals': 0,
    'events': 0,
}


class ApiAbort(Exception):
    """Internal control-flow error carrying an explicit HTTP status."""

    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------
# Small validation / serialization helpers
# ---------------------------------------------------------------------------

def _safe_message(exc, limit=240):
    msg = str(exc) or exc.__class__.__name__
    msg = re.sub(r'[A-Za-z]:\\[^\s\'"<>|，。;；]+', '[路径]', msg)
    msg = re.sub(r'(?<![A-Za-z0-9])/(?:[^\s\'"<>|，。;；]+)', '[路径]', msg)
    msg = re.sub(r'\[(?:\s*-?\d+(?:\.\d+)?(?:e[+-]?\d+)?\s*,){2,}[^\]]*\]', '[数据]', msg, flags=re.I)
    msg = msg.replace('\r', ' ').replace('\n', ' ').strip()
    if len(msg) > limit:
        msg = msg[:limit] + '…'
    return msg or '请求无法完成'


def _err(status, code, message):
    return status, {'ok': False, 'error': message, 'code': code}


def _exception_result(exc):
    if isinstance(exc, ApiAbort):
        return _err(exc.status, exc.code, exc.message)
    if isinstance(exc, AuthorityError):
        return _err(403, 'forbidden', _safe_message(exc))
    if isinstance(exc, ValidationError):
        return _err(400, 'invalid_request', _safe_message(exc))
    if isinstance(exc, NotFoundError):
        return _err(404, 'not_found', _safe_message(exc))
    if isinstance(exc, SocialError):
        return _err(500, 'internal_error', '社交状态处理失败')
    try:
        from . import voiceprints as vp
    except Exception:  # pragma: no cover - optional dependency (numpy) missing
        vp = None
    if vp is not None:
        if isinstance(exc, vp.ConsentError):
            return _err(403, 'consent_denied', _safe_message(exc))
        if isinstance(exc, vp.AuthorityError):
            return _err(403, 'forbidden', _safe_message(exc))
        if isinstance(exc, vp.ValidationError):
            return _err(400, 'invalid_request', _safe_message(exc))
        if isinstance(exc, vp.NotFoundError):
            return _err(404, 'not_found', _safe_message(exc))
        if isinstance(exc, vp.CustodyError):
            return _err(500, 'internal_error', '声纹保管区处理失败')
    return _err(500, 'internal_error', '服务器内部错误')


def _need_dict(value, label='body'):
    if not isinstance(value, dict):
        raise ValidationError('%s 必须是 JSON 对象' % label)
    return value


def _need_str(body, key, *, strip=True):
    if key not in body or body[key] is None:
        raise ValidationError('缺少字段：%s' % key)
    val = body[key]
    if not isinstance(val, str):
        raise ValidationError('%s 必须是字符串' % key)
    out = val.strip() if strip else val
    if not out:
        raise ValidationError('%s 不能为空' % key)
    return out


def _opt_str(body, key, default=None, *, strip=True):
    if key not in body or body[key] is None:
        return default
    val = body[key]
    if not isinstance(val, str):
        raise ValidationError('%s 必须是字符串' % key)
    out = val.strip() if strip else val
    if not out:
        return default if default is not None else None
    return out


def _opt_bool(body, key, default=False):
    if key not in body or body[key] is None:
        return default
    val = body[key]
    if not isinstance(val, bool):
        raise ValidationError('%s 必须是布尔值' % key)
    return val


def _opt_confidence(body, key='confidence'):
    if key not in body or body[key] is None:
        return None
    val = body[key]
    if isinstance(val, bool):
        raise ValidationError('confidence 必须是 0 到 1 的数字')
    if isinstance(val, str):
        try:
            val = float(val.strip())
        except ValueError:
            raise ValidationError('confidence 必须是 0 到 1 的数字')
    if not isinstance(val, (int, float)):
        raise ValidationError('confidence 必须是 0 到 1 的数字')
    return float(val)


def _evidence_value(body):
    """Accept a UI note string or structured evidence; core validates shape."""
    if 'evidence' not in body or body['evidence'] is None:
        return None
    raw = body['evidence']
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        return [{'type': 'user_statement', 'ref': text[:500]}]
    if isinstance(raw, dict):
        return [raw]
    return raw


def _guard_identity(body):
    """Reject any request body that tries to specify a non-owner identity."""
    if not isinstance(body, dict):
        raise ValidationError('请求体必须是 JSON 对象')
    if 'writer' in body and body.get('writer') != 'owner':
        raise AuthorityError('写入者由服务端固定为主人，请求体不能指定 writer')
    if 'authority' in body and body.get('authority') not in (None, 'owner'):
        raise AuthorityError('权限由服务端固定，请求体不能指定 authority')
    if 'actor' in body and body.get('actor') not in (None, 'owner'):
        raise AuthorityError('操作者由服务端固定为主人，请求体不能指定 actor')
    if 'by' in body and body.get('by') != 'owner':
        raise AuthorityError('操作者由服务端固定为主人，请求体不能指定 by')


def _segments(path):
    raw = path.split('?', 1)[0]
    if not raw.startswith(PREFIX):
        return None
    tail = raw[len(PREFIX):]
    return [unquote(part) for part in tail.split('/') if part != '']


def _query_one(query, key, default=None):
    if not isinstance(query, dict):
        return default
    val = query.get(key)
    if isinstance(val, (list, tuple)):
        if not val:
            return default
        val = val[0]
    if val is None:
        return default
    if not isinstance(val, str):
        val = str(val)
    return val


def _parse_int_param(raw, name, *, default=None, minimum=0, maximum=None):
    if raw is None or raw == '':
        return default
    if isinstance(raw, bool):
        raise ValidationError('%s 必须是整数' % name)
    try:
        number = int(str(raw).strip())
    except (TypeError, ValueError):
        raise ValidationError('%s 必须是整数' % name)
    if number < minimum:
        raise ValidationError('%s 不能小于 %d' % (name, minimum))
    if maximum is not None and number > maximum:
        number = maximum
    return number


def _json_equal(a, b):
    try:
        import json
        return json.dumps(a, ensure_ascii=False, sort_keys=True) == json.dumps(b, ensure_ascii=False, sort_keys=True)
    except Exception:
        return a == b


# ---------------------------------------------------------------------------
# Read model helpers
# ---------------------------------------------------------------------------

def _self_view_from_store(store):
    return {'id': 'self', 'name': extract_self_name(store.data_root)}


def _empty_snapshot(store):
    return {
        'schema_version': SCHEMA_VERSION,
        'revision': 0,
        'last_event_id': None,
        'digest': None,
        'self': _self_view_from_store(store),
        'owner_id': None,
        'persons': {},
        'relations': {},
        'addresses': {},
        'resolved': {},
        'proposals': [],
        'locks': {},
        'stats': dict(EMPTY_STATS),
    }


def _read_snapshot_or_none(store):
    """Return (snapshot, None) or (None, info) without ever writing on empty."""
    try:
        events_path = store.events_path
        if (not os.path.isfile(events_path)) or os.path.getsize(events_path) <= 0:
            return None, {'initialized': False, 'message': '尚未建立社交账本'}
    except OSError:
        return None, {'initialized': False, 'message': '尚未建立社交账本'}
    try:
        snap = store.read_snapshot()
    except Exception as exc:
        return None, {'initialized': True, 'message': '社交账本无法读取', 'error': _safe_message(exc)}
    if not isinstance(snap, dict):
        return None, {'initialized': True, 'message': '社交账本无法读取'}
    return snap, None


def _snapshot_unavailable_payload(store, info):
    payload = _empty_snapshot(store)
    payload.update({'ok': False, 'initialized': bool(info.get('initialized'))})
    payload['message'] = info.get('message') or '尚未建立社交账本'
    if info.get('error'):
        payload['error'] = info['error']
    return payload


def _proposal_person_ids(pp):
    ids = set()
    kind = pp.get('kind')
    if kind == 'claim':
        if pp.get('subject_type') == 'person' and isinstance(pp.get('subject_id'), str):
            ids.add(pp['subject_id'])
    elif kind == 'relation':
        rel = pp.get('relation') or {}
        for endpoint in (rel.get('from'), rel.get('to')):
            if isinstance(endpoint, str) and endpoint != 'self':
                ids.add(endpoint)
    elif kind == 'merge':
        merge = pp.get('merge') or {}
        for source in merge.get('source_ids') or []:
            if isinstance(source, str):
                ids.add(source)
        if isinstance(merge.get('target_id'), str):
            ids.add(merge['target_id'])
    elif kind == 'new_person':
        for key in ('subject_id', 'person_id', 'target_id'):
            if isinstance(pp.get(key), str):
                ids.add(pp[key])
    elif isinstance(pp.get('subject_id'), str) and pp['subject_id'] != 'self':
        ids.add(pp['subject_id'])
    return ids


def _pending_map(snap):
    counts = {}
    for pp in snap.get('proposals') or []:
        if not isinstance(pp, dict) or pp.get('status') != 'pending':
            continue
        for pid in _proposal_person_ids(pp):
            counts[pid] = counts.get(pid, 0) + 1
    return counts


def _person_summary(pid, person, snap, pending_counts=None):
    if not isinstance(person, dict):
        return None
    if person.get('status') == 'deleted':
        # Tombstone: never include private fields (name, claims, aliases, ...).
        return {
            'id': pid,
            'status': 'deleted',
            'deleted_at': person.get('deleted_at'),
            'merged_into': None,
        }
    if pending_counts is None:
        pending_counts = _pending_map(snap)
    return {
        'id': pid,
        'display_name': person.get('display_name'),
        'status': person.get('status'),
        'provisional': bool(person.get('provisional')),
        'is_owner': bool(person.get('is_owner')),
        'aliases': list(person.get('aliases') or []),
        'merged_into': person.get('merged_into'),
        'notes': person.get('notes') or '',
        'current': copy.deepcopy(person.get('current') or {}),
        'pending_count': int(pending_counts.get(pid, 0)),
    }


def _person_sort_key(item):
    status = item.get('status')
    rank = {'active': 0, 'archived': 1, 'merged': 2, 'deleted': 3}.get(status, 4)
    return (
        rank,
        0 if item.get('is_owner') else 1,
        0 if item.get('provisional') else 1,
        str(item.get('display_name') or item.get('id') or ''),
        str(item.get('id') or ''),
    )


def _enrich_relation(rel, snap):
    out = copy.deepcopy(rel)
    persons = snap.get('persons') or {}
    self_name = (snap.get('self') or {}).get('name') or '小满'

    def name_of(pid):
        if pid == 'self':
            return self_name
        p = persons.get(pid)
        if isinstance(p, dict) and p.get('status') != 'deleted':
            return p.get('display_name') or pid
        return pid or '—'

    out['from_name'] = name_of(out.get('from'))
    out['to_name'] = name_of(out.get('to'))
    out['kind_zh'] = relation_zh(out.get('kind'))
    return out


def _enrich_address(addr, snap):
    out = copy.deepcopy(addr)
    persons = snap.get('persons') or {}
    self_name = (snap.get('self') or {}).get('name') or '小满'
    addressee = out.get('addressee')
    p = persons.get(addressee)
    out['addressee_name'] = (p.get('display_name') if isinstance(p, dict) and p.get('status') != 'deleted' else addressee)
    out['speaker_name'] = self_name if out.get('speaker') == 'self' else out.get('speaker')
    return out


def _enrich_proposal(pp, snap):
    out = copy.deepcopy(pp)
    kind = pp.get('kind')
    if kind == 'claim' and pp.get('subject_type') == 'person':
        sid = pp.get('subject_id')
        p = (snap.get('persons') or {}).get(sid) or {}
        current = (p.get('current') or {}).get(pp.get('field'))
        out['current'] = copy.deepcopy(current) if isinstance(current, dict) else None
        out['current_value'] = copy.deepcopy(current.get('value')) if isinstance(current, dict) else None
        out['current_locked'] = bool(isinstance(current, dict) and current.get('locked'))
        lock = (snap.get('locks') or {}).get('person:%s:%s' % (sid, pp.get('field')))
        out['locked'] = isinstance(lock, dict)
        out['locked_value'] = copy.deepcopy(lock.get('value')) if isinstance(lock, dict) else None
        out['conflicts_with_current'] = bool(
            isinstance(current, dict) and not _json_equal(current.get('value'), pp.get('value'))
        )
    elif kind == 'relation':
        rel = pp.get('relation') or {}
        existing = []
        for r in (snap.get('relations') or {}).values():
            if (isinstance(r, dict) and r.get('status') == 'active'
                    and r.get('layer') == 'confirmed'
                    and r.get('from') == rel.get('from') and r.get('to') == rel.get('to')):
                existing.append(copy.deepcopy(r))
        out['existing_confirmed_relations'] = existing
    return out


def _enrich_event(ev, snap):
    out = copy.deepcopy(ev)
    eid = ev.get('id')
    locks = snap.get('locks') or {}
    out['who'] = ev.get('writer')
    out['when'] = ev.get('recorded_at')
    out['why'] = ev.get('basis') or ''
    out.setdefault('basis', '')
    out.setdefault('evidence', [])
    out['locked'] = any(isinstance(lock, dict) and lock.get('event_id') == eid for lock in locks.values())
    return out


def _event_touches_ids(ev, ids):
    if not ids:
        return False
    payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}

    def walk(value):
        if isinstance(value, str):
            return value in ids
        if isinstance(value, list):
            return any(walk(item) for item in value)
        if isinstance(value, dict):
            return any(walk(item) for item in value.values())
        return False

    return walk(payload)


_PERSON_ID_EVENT_KINDS = (
    'person.created', 'person.updated', 'person.proposed',
    'person.archived', 'person.restored', 'person.deleted',
)


def _event_direct_person_ids(ev):
    """Person ids that this event semantically belongs to (never text matches)."""
    payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
    kind = ev.get('kind')
    ids = set()

    def add(value):
        if isinstance(value, str):
            if value and value != 'self':
                ids.add(value)
        elif isinstance(value, (list, tuple)):
            for item in value:
                add(item)

    if kind in _PERSON_ID_EVENT_KINDS:
        add(payload.get('person_id'))
    elif kind == 'claim.recorded':
        if payload.get('subject_type') == 'person':
            add(payload.get('subject_id'))
    elif kind == 'relation.asserted':
        add(payload.get('from'))
        add(payload.get('to'))
    elif kind == 'address.set':
        add(payload.get('addressee'))
    elif kind in ('merge.proposed', 'person.merged'):
        add(payload.get('source_ids'))
        add(payload.get('target_id'))
    return ids


def _event_entity_refs(ev):
    """Ledger entity ids that link follow-up events to their subject person."""
    payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
    kind = ev.get('kind')
    refs = set()

    def add(value):
        if isinstance(value, str) and value:
            refs.add(value)

    if kind == 'claim.recorded':
        add(payload.get('claim_id'))
    elif kind in ('claim.retracted', 'claim.staled'):
        add(payload.get('claim_id'))
    elif kind == 'relation.asserted':
        add(payload.get('relation_id'))
    elif kind == 'address.set':
        add(payload.get('address_id'))
    elif kind == 'merge.proposed':
        add(payload.get('proposal_id'))
    elif kind == 'person.merged':
        add(payload.get('merge_id'))
        add(payload.get('proposal_id'))
    elif kind == 'person.split':
        add(payload.get('merge_event_id'))
    elif kind == 'proposal.decided':
        add(payload.get('proposal_id'))
    return refs


def _event_direct_persons(events):
    return [_event_direct_person_ids(ev) if isinstance(ev, dict) else set() for ev in events]


def _deleted_event_ids(snap, events):
    """Return ids of ledger events that must not be replayed after privacy deletion.

    A deletion tombstone only stores the person id, while many ledger events
    reference a person indirectly (claim_id, proposal_id, relation_id,
    address_id, merge ids).  Resolve those links semantically and taint every
    event transitively connected to a deleted person (including people merged
    into that person and therefore cascade-deleted by the snapshot).  Events of
    unrelated people stay visible.
    """
    deleted = _deleted_ids(snap)
    if not deleted or not events:
        return set()

    persons_by_entity = {}
    proposal_kinds = {}

    def link(entity, persons):
        if not isinstance(entity, str) or not entity:
            return
        clean = {p for p in persons if isinstance(p, str) and p and p != 'self'}
        if clean:
            persons_by_entity.setdefault(entity, set()).update(clean)

    direct_by_ev = _event_direct_persons(events)
    for idx, ev in enumerate(events):
        if not isinstance(ev, dict):
            continue
        payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
        kind = ev.get('kind')
        direct = direct_by_ev[idx]
        if kind in _PERSON_ID_EVENT_KINDS:
            pid = payload.get('person_id')
            link(pid, {pid})
            if kind == 'person.proposed' and isinstance(pid, str):
                proposal_kinds[pid] = 'new_person'
        elif kind == 'claim.recorded':
            cid = payload.get('claim_id')
            link(cid, direct)
            if payload.get('layer') == 'proposed' and isinstance(cid, str):
                proposal_kinds[cid] = 'claim'
        elif kind == 'relation.asserted':
            rid = payload.get('relation_id')
            link(rid, direct)
            if payload.get('layer') == 'proposed' and isinstance(rid, str):
                proposal_kinds[rid] = 'relation'
        elif kind == 'address.set':
            addressee = payload.get('addressee')
            link(payload.get('address_id'), {addressee} if isinstance(addressee, str) else set())
        elif kind == 'merge.proposed':
            ppid = payload.get('proposal_id')
            link(ppid, direct)
            if isinstance(ppid, str):
                proposal_kinds[ppid] = 'merge'
        elif kind == 'person.merged':
            link(payload.get('merge_id'), direct)
            if payload.get('proposal_id'):
                link(payload.get('proposal_id'), direct)
        elif kind == 'proposal.decided':
            ppid = payload.get('proposal_id')
            if proposal_kinds.get(ppid) == 'merge' and payload.get('decision') == 'accepted':
                cv = payload.get('corrected_value')
                if isinstance(cv, str) and cv.strip():
                    # An accepted merge proposal may redirect the target person.
                    link(ppid, {cv.strip()})

    # Merge references can be merge_id or the originating ledger event id.
    merge_ref_persons = {}

    def add_merge_ref(ref, persons):
        if isinstance(ref, str) and ref and persons:
            merge_ref_persons.setdefault(ref, set()).update(persons)

    for ev in events:
        if not isinstance(ev, dict):
            continue
        payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
        kind = ev.get('kind')
        if kind == 'person.merged':
            ps = persons_by_entity.get(payload.get('merge_id')) or set()
            add_merge_ref(payload.get('merge_id'), ps)
            add_merge_ref(ev.get('id'), ps)
        elif kind == 'proposal.decided':
            ppid = payload.get('proposal_id')
            if proposal_kinds.get(ppid) == 'merge' and payload.get('decision') == 'accepted':
                ps = persons_by_entity.get(ppid) or set()
                mid = 'mrg_' + hashlib.sha256(
                    ((ev.get('id') or '') + '|' + str(ppid)).encode('utf-8')
                ).hexdigest()[:12]
                add_merge_ref(mid, ps)
                add_merge_ref(ev.get('id'), ps)

    tainted_refs = set()
    for entity, persons in persons_by_entity.items():
        if persons & deleted:
            tainted_refs.add(entity)
    for ref, persons in merge_ref_persons.items():
        if persons & deleted:
            tainted_refs.add(ref)

    event_refs = [_event_entity_refs(ev) if isinstance(ev, dict) else set() for ev in events]
    tainted_events = set()
    for _ in range(len(events) + 2):
        changed = False
        for idx, ev in enumerate(events):
            if not isinstance(ev, dict):
                continue
            hit = bool(direct_by_ev[idx] & deleted) or bool(event_refs[idx] & tainted_refs)
            if not hit:
                continue
            eid = ev.get('id')
            if isinstance(eid, str) and eid:
                if eid not in tainted_events:
                    tainted_events.add(eid)
                if eid not in tainted_refs:
                    tainted_refs.add(eid)
                    changed = True
            for ref in event_refs[idx]:
                if ref not in tainted_refs:
                    tainted_refs.add(ref)
                    changed = True
            if ev.get('kind') == 'proposal.decided':
                payload = ev.get('payload') if isinstance(ev.get('payload'), dict) else {}
                ppid = payload.get('proposal_id')
                if proposal_kinds.get(ppid) == 'merge' and payload.get('decision') == 'accepted':
                    mid = 'mrg_' + hashlib.sha256(
                        ((ev.get('id') or '') + '|' + str(ppid)).encode('utf-8')
                    ).hexdigest()[:12]
                    if mid not in tainted_refs:
                        tainted_refs.add(mid)
                        changed = True
        if not changed:
            break
    return tainted_events


def _deleted_ids(snap):
    return {pid for pid, p in (snap.get('persons') or {}).items()
            if isinstance(p, dict) and p.get('status') == 'deleted'}


def _timeline_events(store, snap, pid, *, limit=None, since_seq=None, kind=None):
    events = store.events(person_id=pid, since_seq=since_seq)
    hidden = _deleted_event_ids(snap, store.events())
    out = []
    for ev in events:
        if ev.get('id') in hidden:
            continue
        if kind and ev.get('kind') != kind:
            continue
        out.append(_enrich_event(ev, snap))
    out.sort(key=lambda e: (e.get('seq') if isinstance(e.get('seq'), int) else 0, str(e.get('id') or '')), reverse=True)
    if limit is not None:
        out = out[:limit]
    return out


def _voice_api():
    try:
        from . import voiceprints as vp
    except Exception as exc:
        raise ApiAbort(500, 'voiceprint_unavailable', '声纹保管模块不可用')
    return vp


def _sanitize_voice(value):
    """Recursively drop any vector/embedding/path-like keys from outward payloads."""
    if isinstance(value, dict):
        if value.get('kind') == 'voiceprint_tombstone' or value.get('tombstone') is True:
            value = {k: v for k, v in value.items()
                     if str(k).lower() not in ('reason', 'note', 'basis', 'evidence',
                                               'display_name', 'subject_label')}
        out = {}
        for key, val in value.items():
            low = str(key).lower()
            if ('embedding' in low or 'vector' in low or low.endswith('.npy')
                    or low in ('path', 'file_path', 'vector_path')):
                continue
            if low == 'tombstone' and isinstance(val, dict):
                # Privacy: tombstone metadata keeps counters/timestamps only,
                # never free-text deletion reasons that may contain a name.
                val = {k: v for k, v in val.items()
                       if str(k).lower() not in ('reason', 'note', 'basis', 'evidence',
                                                 'display_name', 'subject_label')}
            out[key] = _sanitize_voice(val)
        return out
    if isinstance(value, list):
        return [_sanitize_voice(item) for item in value]
    if isinstance(value, tuple):
        return [_sanitize_voice(item) for item in value]
    return value


def _voice_person_status_safe(data_root, person_id):
    try:
        return _sanitize_voice(_voice_api().VoiceprintCustody(data_root).status(person_id))
    except Exception:
        return None


def _voice_overall_safe(data_root):
    try:
        st = _sanitize_voice(_voice_api().VoiceprintCustody(data_root).status())
    except Exception:
        return {'available': False}
    return {
        'available': True,
        'schema_version': st.get('schema_version', 1),
        'person_count': st.get('person_count', 0),
        'template_count': st.get('template_count', 0),
        'active_template_count': st.get('active_template_count', 0),
        'template_counts': st.get('template_counts') or {},
        'consent_count': st.get('consent_count', 0),
        'tombstone_count': st.get('tombstone_count', 0),
        'last_match_at': st.get('last_match_at'),
        'calibration_available': st.get('calibration_available', False),
    }


def _calibration_summary_from_entry(entry):
    if not isinstance(entry, dict):
        return None
    try:
        threshold = entry.get('threshold')
        margin = entry.get('margin_threshold')
        if threshold is None or margin is None:
            return None
        sample_count = entry.get('sample_count')
        if sample_count is None:
            sample_count = entry.get('n_samples')
        identity_count = entry.get('identity_count')
        provenance = entry.get('provenance')
        summary = {
            'threshold': float(threshold),
            'margin_threshold': float(margin),
            'model': entry.get('model') if isinstance(entry.get('model'), str) else '',
            'model_version': entry.get('model_version') if isinstance(entry.get('model_version'), str) else '',
            'provenance': provenance if isinstance(provenance, str) else '',
            'sample_count': int(sample_count) if isinstance(sample_count, (int, float)) and not isinstance(sample_count, bool) else 0,
            'identity_count': int(identity_count) if isinstance(identity_count, (int, float)) and not isinstance(identity_count, bool) else 0,
            'calibrated_at': entry.get('calibrated_at') if isinstance(entry.get('calibrated_at'), str) else None,
            'source': 'calibration.json',
        }
        return _sanitize_voice(summary)
    except Exception:
        return None


def _voice_calibration_summary(data_root, raw=None):
    """Safe calibration summary (never samples/vectors) or None."""
    try:
        if raw is None:
            raw = _voice_api().VoiceprintCustody(data_root)._read_calibration_raw()
    except Exception:
        return None
    if not isinstance(raw, dict):
        return None
    entry = None
    if raw.get('threshold') is not None and raw.get('margin_threshold') is not None:
        entry = raw
    else:
        cals = raw.get('calibrations')
        if isinstance(cals, dict):
            candidates = [v for v in cals.values()
                          if isinstance(v, dict) and v.get('threshold') is not None
                          and v.get('margin_threshold') is not None]
            if candidates:
                candidates.sort(key=lambda e: str(e.get('calibrated_at') or ''), reverse=True)
                entry = candidates[0]
    return _calibration_summary_from_entry(entry)


def _speaker_base_url():
    raw = (os.environ.get('LYSMOR_SPEAKER_URL')
           or os.environ.get('LYSMOR_SPEAKER_SERVICE_URL')
           or DEFAULT_SPEAKER_URL)
    raw = str(raw).strip().rstrip('/')
    if not raw:
        raw = DEFAULT_SPEAKER_URL
    lowered = raw.lower()
    for suffix in ('/verify', '/diarize'):
        if lowered.endswith(suffix):
            raw = raw[:-len(suffix)].rstrip('/')
            break
    return raw or DEFAULT_SPEAKER_URL


def _decode_wav_b64(audio_b64):
    if not isinstance(audio_b64, str) or not audio_b64.strip():
        raise ValidationError('缺少音频数据：audio')
    raw = audio_b64.strip()
    if raw[:5].lower() == 'data:':
        comma = raw.find(',')
        if comma < 0:
            raise ValidationError('音频 data URL 格式不正确')
        header = raw[5:comma].lower()
        if 'base64' not in header:
            raise ValidationError('音频 data URL 必须使用 base64 编码')
        raw = raw[comma + 1:]
    raw = re.sub(r'\s+', '', raw)
    if not raw:
        raise ValidationError('缺少音频数据：audio')
    try:
        data = base64.b64decode(raw, validate=True)
    except (binascii.Error, ValueError):
        raise ValidationError('音频不是有效的 base64 数据')
    if not data:
        raise ValidationError('音频数据为空')
    if len(data) > MAX_EMBED_AUDIO_BYTES:
        raise ValidationError('音频文件不能超过 2MB')
    if len(data) < 12 or data[0:4] != b'RIFF' or data[8:12] != b'WAVE':
        raise ValidationError('仅支持 WAV（RIFF/WAVE）音频')
    return data


def _embed_audio_b64(audio_b64, *, data_root=None, model=DEFAULT_SPEAKER_MODEL, channel='default'):
    """Validate a base64 WAV and ask the local speaker sidecar for its embedding.

    Only metadata + embedding are returned to this trusted local caller; the
    HTTP routes sanitize it and never echo the vector back to the browser.
    """
    wav = _decode_wav_b64(audio_b64)
    if not isinstance(model, str) or not model.strip():
        raise ValidationError('model 必须是非空字符串')
    if channel is None:
        channel = 'default'
    if not isinstance(channel, str) or not channel.strip():
        raise ValidationError('channel 必须是非空字符串')
    model = model.strip()
    channel = channel.strip()
    payload = {
        'audio': base64.b64encode(wav).decode('ascii'),
        'channel': channel,
    }
    headers = {'Content-Type': 'application/json', 'Accept': 'application/json'}
    token = (os.environ.get('LYSMOR_SPEAKER_TOKEN') or '').strip()
    if token:
        headers['Authorization'] = 'Bearer ' + token
    req = urllib.request.Request(
        _speaker_base_url() + '/embed',
        data=json.dumps(payload).encode('utf-8'),
        headers=headers,
        method='POST',
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=EMBED_TIMEOUT_SECONDS) as resp:
            status = getattr(resp, 'status', 200)
            body_bytes = resp.read(4 * 1024 * 1024)
    except Exception:
        raise ApiAbort(503, 'speaker_unavailable', '声纹侧车暂时不可用，请稍后再试')
    if status != 200:
        raise ApiAbort(503, 'speaker_unavailable', '声纹侧车暂时不可用，请稍后再试')
    try:
        data = json.loads(body_bytes.decode('utf-8'))
    except Exception:
        raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回数据无法解析')
    if not isinstance(data, dict) or data.get('ok') is not True:
        raise ApiAbort(503, 'speaker_unavailable', '声纹侧车未能提取声纹')
    embedding = data.get('embedding')
    if not isinstance(embedding, list) or not embedding:
        raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回的声纹数据无效')
    for val in embedding:
        if isinstance(val, bool) or not isinstance(val, (int, float)) or not math.isfinite(float(val)):
            raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回的声纹数据无效')
    dimension = data.get('dimension')
    return {
        'embedding': embedding,
        'dimension': dimension if isinstance(dimension, int) and not isinstance(dimension, bool) else len(embedding),
        'model': data.get('model') if isinstance(data.get('model'), str) and data.get('model').strip() else model,
        'model_version': data.get('model_version') if isinstance(data.get('model_version'), str) else '',
        'channel': data.get('channel') if isinstance(data.get('channel'), str) and data.get('channel').strip() else channel,
    }


def _opt_channel(body):
    if 'channel' not in body or body.get('channel') is None:
        return None
    val = body.get('channel')
    if not isinstance(val, str) or not val.strip():
        raise ValidationError('channel 必须是非空字符串')
    return val.strip()


def _opt_threshold(body, key):
    if key not in body or body.get(key) is None:
        return None
    val = body.get(key)
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValidationError('%s 必须是数字' % key)
    num = float(val)
    if not math.isfinite(num):
        raise ValidationError('%s 必须是有限数字' % key)
    return num


def _social_revision(store):
    try:
        return int(store.status().get('revision') or 0)
    except Exception:
        return 0


# ---------------------------------------------------------------------------
# GET endpoints
# ---------------------------------------------------------------------------

def _get_snapshot(store, query):
    snap, info = _read_snapshot_or_none(store)
    if snap is None:
        return 200, _snapshot_unavailable_payload(store, info)
    payload = copy.deepcopy(snap)
    payload['ok'] = True
    payload['initialized'] = True
    return 200, payload


def _get_people(store, query):
    snap, info = _read_snapshot_or_none(store)
    if snap is None:
        payload = _snapshot_unavailable_payload(store, info)
        payload.update({'owner_id': None, 'owner': None, 'persons': [], 'count': 0, 'pending_total': 0})
        return 200, payload
    pending = _pending_map(snap)
    persons = []
    for pid, p in (snap.get('persons') or {}).items():
        summary = _person_summary(pid, p, snap, pending)
        if summary is not None:
            persons.append(summary)
    persons.sort(key=_person_sort_key)
    owner_id = snap.get('owner_id')
    owner_person = (snap.get('persons') or {}).get(owner_id) if owner_id else None
    owner = _person_summary(owner_id, owner_person, snap, pending) if owner_person else None
    pending_total = sum(1 for pp in snap.get('proposals') or [] if pp.get('status') == 'pending')
    return 200, {
        'ok': True,
        'initialized': True,
        'revision': snap.get('revision', 0),
        'schema_version': snap.get('schema_version', SCHEMA_VERSION),
        'self': copy.deepcopy(snap.get('self') or {'id': 'self', 'name': '小满'}),
        'owner_id': owner_id,
        'owner': owner,
        'persons': persons,
        'count': len(persons),
        'pending_total': pending_total,
        'stats': copy.deepcopy(snap.get('stats') or dict(EMPTY_STATS)),
    }


def _get_person_detail(store, pid, query, data_root):
    if pid == 'self':
        raise NotFoundError('“小满”是唯一主角，不作为普通人物卡')
    snap, info = _read_snapshot_or_none(store)
    if snap is None:
        payload = _snapshot_unavailable_payload(store, info)
        payload.update({'person': None, 'id': pid})
        return 200, payload
    p = (snap.get('persons') or {}).get(pid)
    if not isinstance(p, dict):
        raise NotFoundError('人物不存在')
    if p.get('status') == 'deleted':
        tomb = {
            'id': pid,
            'status': 'deleted',
            'deleted_at': p.get('deleted_at'),
            'merged_into': None,
        }
        return 200, {
            'ok': True,
            'initialized': True,
            'revision': snap.get('revision', 0),
            'schema_version': snap.get('schema_version', SCHEMA_VERSION),
            'tombstone': True,
            'deleted': True,
            'person': tomb,
        }
    limit = _parse_int_param(_query_one(query, 'limit'), 'limit', default=None, minimum=0, maximum=MAX_EVENT_LIMIT)
    detail = copy.deepcopy(p)
    relations = [_enrich_relation(r, snap) for r in (p.get('relations') or [])]
    addresses = [_enrich_address(a, snap) for a in (p.get('addresses') or [])]
    detail['relations'] = relations
    detail['addresses'] = addresses
    resolved = resolve_address(data_root, addressee=pid)
    detail['resolved'] = resolved
    try:
        timeline = _timeline_events(store, snap, pid, limit=limit)
    except Exception:
        timeline = []
    pending = _pending_map(snap)
    related_props = [
        _enrich_proposal(pp, snap)
        for pp in snap.get('proposals') or []
        if isinstance(pp, dict) and pp.get('status') == 'pending' and pid in _proposal_person_ids(pp)
    ]
    locks = {k: copy.deepcopy(v) for k, v in (snap.get('locks') or {}).items()
             if k.startswith('person:%s:' % pid)}
    return 200, {
        'ok': True,
        'initialized': True,
        'revision': snap.get('revision', 0),
        'schema_version': snap.get('schema_version', SCHEMA_VERSION),
        'self': copy.deepcopy(snap.get('self') or {'id': 'self', 'name': '小满'}),
        'owner_id': snap.get('owner_id'),
        'person': detail,
        'id': pid,
        'display_name': p.get('display_name'),
        'provisional': bool(p.get('provisional')),
        'is_owner': bool(p.get('is_owner')),
        'status': p.get('status'),
        'merged_into': p.get('merged_into'),
        'aliases': list(p.get('aliases') or []),
        'notes': p.get('notes') or '',
        'current': copy.deepcopy(p.get('current') or {}),
        'claims': copy.deepcopy(p.get('claims') or {}),
        'relations': relations,
        'addresses': addresses,
        'resolved': resolved,
        'timeline': timeline,
        'proposals': related_props,
        'locks': locks,
        'pending_count': int(pending.get(pid, 0)),
    }


def _get_proposals(store, query):
    snap, info = _read_snapshot_or_none(store)
    if snap is None:
        payload = _snapshot_unavailable_payload(store, info)
        payload.update({'proposals': [], 'count': 0, 'pending_count': 0})
        return 200, payload
    status_param = _query_one(query, 'status', 'pending') or 'pending'
    status_param = status_param.strip().lower()
    if status_param not in ('pending', 'accepted', 'rejected', 'all'):
        raise ValidationError('status 只能是 pending、accepted、rejected 或 all')
    items = []
    for pp in snap.get('proposals') or []:
        if not isinstance(pp, dict):
            continue
        if status_param != 'all' and pp.get('status') != status_param:
            continue
        items.append(_enrich_proposal(pp, snap))
    items.sort(key=lambda pp: (pp.get('created_at') or '', pp.get('id') or ''), reverse=True)
    pending_count = sum(1 for pp in snap.get('proposals') or [] if pp.get('status') == 'pending')
    return 200, {
        'ok': True,
        'initialized': True,
        'revision': snap.get('revision', 0),
        'schema_version': snap.get('schema_version', SCHEMA_VERSION),
        'proposals': items,
        'count': len(items),
        'pending_count': pending_count,
        'stats': copy.deepcopy(snap.get('stats') or dict(EMPTY_STATS)),
    }


def _get_events(store, query):
    snap, info = _read_snapshot_or_none(store)
    if snap is None:
        payload = _snapshot_unavailable_payload(store, info)
        payload.update({'events': [], 'count': 0})
        return 200, payload
    person_id = _query_one(query, 'person_id')
    if person_id is not None:
        person_id = person_id.strip()
        if person_id == '':
            person_id = None
    limit = _parse_int_param(_query_one(query, 'limit'), 'limit', default=DEFAULT_EVENT_LIMIT,
                             minimum=0, maximum=MAX_EVENT_LIMIT)
    since_seq = _parse_int_param(_query_one(query, 'since_seq'), 'since_seq', default=None, minimum=0)
    kind_filter = _query_one(query, 'kind')
    if kind_filter is not None:
        kind_filter = kind_filter.strip() or None
    if person_id is not None:
        if person_id == 'self':
            raise NotFoundError('“小满”是唯一主角，不作为普通人物卡')
        p = (snap.get('persons') or {}).get(person_id)
        if not isinstance(p, dict):
            raise NotFoundError('人物不存在')
        if p.get('status') == 'deleted':
            # Privacy: do not replay a deleted person's history.
            return 200, {
                'ok': True,
                'initialized': True,
                'revision': snap.get('revision', 0),
                'tombstone': True,
                'person_id': person_id,
                'person': {'id': person_id, 'status': 'deleted', 'deleted_at': p.get('deleted_at'), 'merged_into': None},
                'events': [],
                'count': 0,
            }
        events = _timeline_events(store, snap, person_id, limit=limit, since_seq=since_seq, kind=kind_filter)
    else:
        all_events = store.events()
        hidden = _deleted_event_ids(snap, all_events)
        enriched = []
        for ev in all_events:
            if since_seq is not None:
                seq = ev.get('seq')
                if not isinstance(seq, int) or seq <= since_seq:
                    continue
            if ev.get('id') in hidden:
                continue
            if kind_filter and ev.get('kind') != kind_filter:
                continue
            enriched.append(_enrich_event(ev, snap))
        enriched.sort(key=lambda e: (e.get('seq') if isinstance(e.get('seq'), int) else 0,
                                     str(e.get('id') or '')), reverse=True)
        events = enriched[:limit] if limit is not None else enriched
    return 200, {
        'ok': True,
        'initialized': True,
        'revision': snap.get('revision', 0),
        'events': events,
        'count': len(events),
        'limit': limit,
    }


def _get_meta(store, query, data_root):
    snap, info = _read_snapshot_or_none(store)
    owner = resolve_owner(data_root)
    if snap is None:
        payload = _snapshot_unavailable_payload(store, info)
        payload.update({
            'owner': owner,
            'owner_person': None,
            'pending_proposals': 0,
            'voiceprints': _voice_overall_safe(data_root),
        })
        return 200, payload
    owner_id = snap.get('owner_id')
    owner_person_raw = (snap.get('persons') or {}).get(owner_id) if owner_id else None
    owner_person = _person_summary(owner_id, owner_person_raw, snap) if owner_person_raw else None
    pending_count = sum(1 for pp in snap.get('proposals') or [] if pp.get('status') == 'pending')
    return 200, {
        'ok': True,
        'initialized': True,
        'schema_version': snap.get('schema_version', SCHEMA_VERSION),
        'revision': snap.get('revision', 0),
        'last_event_id': snap.get('last_event_id'),
        'digest': snap.get('digest'),
        'self': copy.deepcopy(snap.get('self') or {'id': 'self', 'name': '小满'}),
        'owner_id': owner_id,
        'owner': copy.deepcopy(owner) if isinstance(owner, dict) else owner,
        'owner_person': owner_person,
        'stats': copy.deepcopy(snap.get('stats') or dict(EMPTY_STATS)),
        'pending_proposals': pending_count,
        'locks': copy.deepcopy(snap.get('locks') or {}),
        'voiceprints': _voice_overall_safe(data_root),
    }


def _get_voiceprints(store, query, data_root):
    vp = _voice_api()
    custody = vp.VoiceprintCustody(data_root)
    st = _sanitize_voice(custody.status())
    payload = dict(st) if isinstance(st, dict) else {}
    payload['ok'] = True
    payload['initialized'] = True
    payload['social_revision'] = _social_revision(store)
    payload['settings'] = _sanitize_voice(voice_settings.read_voice_settings(data_root))
    payload['calibration'] = _voice_calibration_summary(data_root)
    return 200, payload


def _get_voiceprints_person(store, pid, query, data_root):
    if not isinstance(pid, str) or not pid:
        raise ValidationError('person_id 不能为空')
    vp = _voice_api()
    custody = vp.VoiceprintCustody(data_root)
    st = _sanitize_voice(custody.status(pid))
    payload = dict(st) if isinstance(st, dict) else {}
    payload['ok'] = True
    payload['initialized'] = True
    payload['revision'] = _social_revision(store)
    payload['social_revision'] = payload['revision']
    payload['settings'] = _sanitize_voice(voice_settings.read_voice_settings(data_root))
    payload['calibration'] = _voice_calibration_summary(data_root)
    return 200, payload


def _get_voiceprints_settings(store, data_root):
    return 200, {
        'ok': True,
        'initialized': True,
        'settings': _sanitize_voice(voice_settings.read_voice_settings(data_root)),
    }


def _route_get(store, data_root, parts, query):
    if parts == ['snapshot']:
        return _get_snapshot(store, query)
    if parts == ['people']:
        return _get_people(store, query)
    if len(parts) == 2 and parts[0] == 'people':
        return _get_person_detail(store, parts[1], query, data_root)
    if parts == ['proposals']:
        return _get_proposals(store, query)
    if parts == ['events']:
        return _get_events(store, query)
    if parts == ['voiceprints']:
        return _get_voiceprints(store, query, data_root)
    if parts == ['voiceprints', 'settings']:
        return _get_voiceprints_settings(store, data_root)
    if len(parts) == 2 and parts[0] == 'voiceprints':
        return _get_voiceprints_person(store, parts[1], query, data_root)
    if parts == ['meta']:
        return _get_meta(store, query, data_root)
    raise ApiAbort(404, 'not_found', '未知接口')


def handle_social_get(path, query=None, *, data_root=None):
    """Handle GET /api/social/*.

    Returns (http_status, payload_dict) for paths starting with /api/social/,
    otherwise returns None.
    """
    if not isinstance(path, str):
        return None
    raw = path.split('?', 1)[0]
    if not raw.startswith(PREFIX):
        return None
    try:
        if query is None:
            query = {}
        if not isinstance(query, dict):
            raise ValidationError('query 必须是字典')
        parts = _segments(path)
        store = SocialStore(data_root)
        return _route_get(store, data_root, parts, query)
    except Exception as exc:  # noqa: BLE001 - mapped to safe envelope below
        return _exception_result(exc)


# ---------------------------------------------------------------------------
# POST endpoints
# ---------------------------------------------------------------------------

def _write_response(store, event, extra=None):
    try:
        snap = store.read_snapshot()
        revision = snap.get('revision', 0)
        schema_version = snap.get('schema_version', SCHEMA_VERSION)
    except Exception:
        revision = _social_revision(store)
        schema_version = SCHEMA_VERSION
    payload = {
        'ok': True,
        'result': event,
        'event': event,
        'revision': revision,
        'schema_version': schema_version,
    }
    if extra:
        payload.update(extra)
    return 200, payload


def _post_people(store, body, data_root):
    _guard_identity(body)
    display_name = _need_str(body, 'display_name')
    person_id = body.get('person_id')
    if person_id is not None:
        if not isinstance(person_id, str) or not person_id.strip():
            raise ValidationError('person_id 必须是非空字符串')
        person_id = person_id.strip()
    provisional = _opt_bool(body, 'provisional', False)
    note = None
    for key in ('note', 'notes'):
        if key in body and body[key] is not None:
            if not isinstance(body[key], str):
                raise ValidationError('备注必须是字符串')
            note = body[key]
    ev = store.create_person(
        writer='owner', display_name=display_name, person_id=person_id,
        provisional=provisional, basis='owner_http',
    )
    pid = (ev.get('payload') or {}).get('person_id')
    events = [ev]
    if note:
        ev2 = store.update_person(pid, {'notes': note}, writer='owner', basis='owner_http')
        events.append(ev2)
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid)
    extra = {
        'person_id': pid,
        'person': _person_summary(pid, p, snap),
        'events': events,
    }
    return _write_response(store, ev, extra)


def _post_person_update(store, pid, body, data_root):
    _guard_identity(body)
    patch = {}
    if 'display_name' in body and body['display_name'] is not None:
        patch['display_name'] = _need_str(body, 'display_name')
    if 'aliases' in body and body['aliases'] is not None:
        raw = body['aliases']
        if isinstance(raw, str):
            raw = [part.strip() for part in re.split(r'[,，\n、;；]+', raw) if part.strip()]
        if not isinstance(raw, list):
            raise ValidationError('aliases 必须是字符串列表')
        aliases = []
        for item in raw:
            if not isinstance(item, str):
                raise ValidationError('aliases 必须是字符串列表')
            text = item.strip()
            if text and text not in aliases:
                aliases.append(text)
        patch['aliases'] = aliases
    if 'notes' in body and body['notes'] is not None:
        if not isinstance(body['notes'], str):
            raise ValidationError('notes 必须是字符串')
        patch['notes'] = body['notes']
    if not patch:
        raise ValidationError('没有可更新的字段（display_name / aliases / notes）')
    ev = store.update_person(pid, patch, writer='owner', basis='owner_http')
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid)
    return _write_response(store, ev, {'person': _person_summary(pid, p, snap)})


def _post_person_claims(store, pid, body, data_root):
    _guard_identity(body)
    field = _need_str(body, 'field')
    if 'value' not in body:
        raise ValidationError('缺少字段：value')
    value = body['value']
    layer = body.get('layer') if body.get('layer') is not None else 'confirmed'
    if not isinstance(layer, str) or layer not in ('confirmed', 'learned'):
        if layer == 'proposed':
            raise AuthorityError('主人接口不写入提案层；提案由小满或整理任务提出')
        raise ValidationError('layer 只能是 confirmed 或 learned')
    basis = body.get('basis') if 'basis' in body and body['basis'] is not None else 'owner_http'
    if not isinstance(basis, str):
        raise ValidationError('basis 必须是字符串')
    confidence = _opt_confidence(body)
    evidence = _evidence_value(body)
    ev = store.record_claim(
        'person', pid, field, value, layer=layer, writer='owner',
        basis=basis, confidence=confidence, evidence=evidence,
    )
    claim_id = (ev.get('payload') or {}).get('claim_id')
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid) or {}
    claim = None
    for arr in (p.get('claims') or {}).values():
        for rec in arr:
            if rec.get('id') == claim_id:
                claim = copy.deepcopy(rec)
                break
        if claim is not None:
            break
    extra = {
        'claim_id': claim_id,
        'claim': claim,
        'person': _person_summary(pid, p, snap),
        'locked': bool(claim and claim.get('locked')),
    }
    return _write_response(store, ev, extra)


def _post_person_retract(store, pid, body, data_root):
    _guard_identity(body)
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid)
    if not isinstance(p, dict) or p.get('status') == 'deleted':
        raise NotFoundError('人物不存在')
    claim_id = body.get('claim_id')
    if claim_id is not None:
        if not isinstance(claim_id, str) or not claim_id.strip():
            raise ValidationError('claim_id 必须是非空字符串')
        claim_id = claim_id.strip()
    if not claim_id:
        candidates = []
        for arr in (p.get('claims') or {}).values():
            for rec in arr:
                if rec.get('status') == 'active' and rec.get('layer') in ('confirmed', 'learned'):
                    candidates.append(rec)
        if not candidates:
            raise NotFoundError('没有可撤回的资料条目')
        candidates.sort(key=lambda c: (c.get('seq') if isinstance(c.get('seq'), int) else 0, c.get('id') or ''))
        claim_id = candidates[-1]['id']
    else:
        belongs = any(
            rec.get('id') == claim_id
            for arr in (p.get('claims') or {}).values() for rec in arr
        )
        if not belongs:
            raise NotFoundError('资料条目不属于该人物或不存在')
    reason = _opt_str(body, 'reason', '')
    ev = store.retract_claim(claim_id, writer='owner', reason=reason, basis='owner_http')
    snap2 = store.read_snapshot()
    p2 = (snap2.get('persons') or {}).get(pid) or {}
    extra = {
        'claim_id': claim_id,
        'person': _person_summary(pid, p2, snap2),
    }
    return _write_response(store, ev, extra)


def _post_person_delete(store, pid, body, data_root):
    _guard_identity(body)
    reason = _opt_str(body, 'reason', '')
    basis = _opt_str(body, 'basis', reason or 'owner_http')
    ev = store.delete_person(pid, writer='owner', basis=basis, reason=reason)
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid)
    extra = {
        'person': _person_summary(pid, p, snap),
        'tombstone': True,
        'voiceprints': _voice_overall_safe(data_root),
    }
    return _write_response(store, ev, extra)


def _post_person_lifecycle(store, pid, action, body, data_root):
    _guard_identity(body)
    reason = _opt_str(body, 'reason', '')
    if action == 'archive':
        ev = store.archive_person(pid, writer='owner', basis=reason or 'owner_http')
    elif action == 'restore':
        ev = store.restore_person(pid, writer='owner', basis=reason or 'owner_http')
    else:
        raise ApiAbort(404, 'not_found', '未知人物操作')
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(pid)
    return _write_response(store, ev, {'person': _person_summary(pid, p, snap)})


def _post_address(store, body, data_root):
    _guard_identity(body)
    if 'speaker' in body and body.get('speaker') not in (None, 'self'):
        raise ValidationError("address 的 speaker 只能是 'self'")
    addressee = _need_str(body, 'addressee')
    if addressee == 'self':
        raise ValidationError('addressee 不能是 self')
    direct = _opt_str(body, 'direct', None)
    intro = _opt_str(body, 'intro', None)
    intro_present = 'intro' in body
    clear_intro = False
    if 'clear_intro' in body and body.get('clear_intro') is not None:
        if not isinstance(body['clear_intro'], bool):
            raise ValidationError('clear_intro 必须是布尔值')
        clear_intro = body['clear_intro']
    # An explicit null/empty intro is an owner request to remove the intro,
    # not an omitted field.  Keep that distinct from "not provided".
    if intro_present and (body.get('intro') is None
                          or (isinstance(body.get('intro'), str) and not body.get('intro').strip())):
        clear_intro = True
    if clear_intro and intro is not None:
        raise ValidationError('intro 与 clear_intro 不能同时指定')
    if direct is None and intro is None and not clear_intro:
        raise ValidationError('direct 与 intro 至少填写一项；清空介绍请使用 clear_intro 或 intro: null')
    context = _opt_str(body, 'context', 'default') or 'default'
    formal = _opt_bool(body, 'formal', True)
    layer = body.get('layer') if body.get('layer') is not None else 'confirmed'
    if not isinstance(layer, str) or layer not in ('confirmed', 'learned'):
        if layer == 'proposed':
            raise AuthorityError('主人接口不写入提案层')
        raise ValidationError('layer 只能是 confirmed 或 learned')
    basis = body.get('basis') if 'basis' in body and body['basis'] is not None else 'owner_http'
    if not isinstance(basis, str):
        raise ValidationError('basis 必须是字符串')
    evidence = _evidence_value(body)
    address_kwargs = dict(
        addressee=addressee, speaker='self', context=context, direct=direct,
        intro=intro, formal=formal, layer=layer, writer='owner', basis=basis, evidence=evidence,
    )
    if clear_intro:
        # SocialStore owns the field-level supersede semantics; only pass the
        # clear intent through when the owner explicitly asked for it.
        ev = store.set_address(clear_intro=True, **address_kwargs)
    else:
        ev = store.set_address(**address_kwargs)
    snap = store.read_snapshot()
    p = (snap.get('persons') or {}).get(addressee) or {}
    addresses = [_enrich_address(a, snap) for a in (p.get('addresses') or [])]
    extra = {
        'address_id': (ev.get('payload') or {}).get('address_id'),
        'resolved': resolve_address(data_root, addressee=addressee),
        'addresses': addresses,
    }
    return _write_response(store, ev, extra)


def _post_relations(store, body, data_root):
    _guard_identity(body)
    from_id = _need_str(body, 'from_id')
    to_id = _need_str(body, 'to_id')
    kind = _need_str(body, 'kind')
    layer = body.get('layer') if body.get('layer') is not None else 'confirmed'
    if not isinstance(layer, str) or layer not in ('confirmed', 'learned'):
        if layer == 'proposed':
            raise AuthorityError('主人接口不写入提案层；提案由小满或整理任务提出')
        raise ValidationError('layer 只能是 confirmed 或 learned')
    basis = body.get('basis') if 'basis' in body and body['basis'] is not None else 'owner_http'
    if not isinstance(basis, str):
        raise ValidationError('basis 必须是字符串')
    confidence = _opt_confidence(body)
    evidence = _evidence_value(body)
    ev = store.add_relation(
        from_id=from_id, to_id=to_id, kind=kind, layer=layer, writer='owner',
        basis=basis, confidence=confidence, evidence=evidence,
    )
    rid = (ev.get('payload') or {}).get('relation_id')
    snap = store.read_snapshot()
    rel = (snap.get('relations') or {}).get(rid)
    relation = _enrich_relation(rel, snap) if isinstance(rel, dict) else None
    return _write_response(store, ev, {'relation_id': rid, 'relation': relation})


def _post_proposal_decide(store, proposal_id, body, data_root):
    _guard_identity(body)
    if 'accept' not in body or not isinstance(body['accept'], bool):
        raise ValidationError('accept 必须是 true 或 false')
    accept = body['accept']
    corrected_value = body.get('corrected_value') if 'corrected_value' in body else None
    note = body.get('note') if body.get('note') is not None else ''
    if not isinstance(note, str):
        raise ValidationError('note 必须是字符串')
    ev = store.decide_proposal(
        proposal_id, accept=accept, writer='owner', basis='owner_http',
        corrected_value=corrected_value, note=note,
    )
    snap = store.read_snapshot()
    pp = None
    for item in snap.get('proposals') or []:
        if item.get('id') == proposal_id:
            pp = _enrich_proposal(item, snap)
            break
    extra = {'proposal_id': proposal_id, 'proposal': pp}
    if pp and pp.get('kind') == 'claim' and pp.get('subject_type') == 'person':
        sid = pp.get('subject_id')
        p = (snap.get('persons') or {}).get(sid)
        if isinstance(p, dict):
            extra['person'] = _person_summary(sid, p, snap)
    return _write_response(store, ev, extra)


def _post_merge(store, body, data_root):
    _guard_identity(body)
    source_ids = body.get('source_ids')
    if not isinstance(source_ids, list) or not source_ids:
        raise ValidationError('source_ids 必须是非空人物 ID 列表')
    cleaned = []
    for item in source_ids:
        if not isinstance(item, str) or not item.strip():
            raise ValidationError('source_ids 必须是非空人物 ID 列表')
        cleaned.append(item.strip())
    target_id = _need_str(body, 'target_id')
    basis = body.get('basis') if 'basis' in body and body['basis'] is not None else 'owner_http'
    if not isinstance(basis, str):
        raise ValidationError('basis 必须是字符串')
    evidence = _evidence_value(body)
    ev = store.merge_persons(cleaned, target_id, writer='owner', basis=basis, evidence=evidence)
    mid = (ev.get('payload') or {}).get('merge_id')
    snap = store.read_snapshot()
    persons = snap.get('persons') or {}
    sources = [s for s in (_person_summary(sid, persons.get(sid), snap) for sid in cleaned) if s]
    target = _person_summary(target_id, persons.get(target_id), snap)
    merge_view = {
        'id': mid,
        'merge_id': mid,
        'event_id': ev.get('id'),
        'source_ids': cleaned,
        'target_id': target_id,
        'status': 'active',
        'writer': ev.get('writer'),
        'recorded_at': ev.get('recorded_at'),
    }
    return _write_response(store, ev, {
        'merge_id': mid,
        'merge': merge_view,
        'target': target,
        'sources': sources,
    })


def _post_split(store, body, data_root):
    _guard_identity(body)
    merge_event_id = _need_str(body, 'merge_event_id')
    reason = _opt_str(body, 'reason', '')
    ev = store.split_merge(merge_event_id, writer='owner', reason=reason)
    snap = store.read_snapshot()
    return _write_response(store, ev, {'merge_event_id': merge_event_id})


def _voice_write_payload(store, custody, result, data_root, *, person_id=None, extra=None):
    payload = {
        'ok': True,
        'result': _sanitize_voice(result),
        'voiceprints': _sanitize_voice(custody.status()),
        'revision': _social_revision(store),
    }
    if person_id:
        try:
            payload['person_voiceprints'] = _sanitize_voice(custody.status(person_id))
            payload['voiceprint'] = payload['person_voiceprints']
        except Exception:
            pass
    if extra:
        payload.update(extra)
    return 200, payload


def _post_voice(store, action, body, data_root):
    _guard_identity(body)
    vp = _voice_api()
    custody = vp.VoiceprintCustody(data_root)

    if action == 'consent':
        person_id = body.get('person_id')
        if person_id is not None:
            if not isinstance(person_id, str) or not person_id.strip():
                raise ValidationError('person_id 必须是非空字符串')
            person_id = person_id.strip()
        status = body.get('status') if body.get('status') is not None else 'granted'
        if not isinstance(status, str) or not status.strip():
            raise ValidationError('status 必须是非空字符串')
        method = body.get('method') if body.get('method') is not None else 'explicit_in_call'
        if not isinstance(method, str) or not method.strip():
            raise ValidationError('method 必须是非空字符串')
        scope = body.get('scope') if 'scope' in body and body.get('scope') is not None else ('enroll', 'auto_update')
        if isinstance(scope, str):
            scope = [part.strip() for part in re.split(r'[,\s]+', scope) if part.strip()]
        evidence = body.get('evidence')
        subject_label = body.get('subject_label')
        notice_ref = body.get('notice_ref')
        result = custody.record_consent(
            person_id, status=status, scope=scope, method=method, by='owner',
            evidence=evidence, subject_label=subject_label, notice_ref=notice_ref,
        )
        return _voice_write_payload(store, custody, result, data_root, person_id=person_id)

    if action == 'revoke':
        consent_id = _need_str(body, 'consent_id')
        result = custody.revoke_consent(consent_id, by='owner')
        pid = result.get('person_id') if isinstance(result, dict) else None
        return _voice_write_payload(store, custody, result, data_root, person_id=pid)

    if action == 'unbind':
        person_id = body.get('person_id')
        template_id = body.get('template_id')
        if person_id is not None and (not isinstance(person_id, str) or not person_id.strip()):
            raise ValidationError('person_id 必须是非空字符串')
        if template_id is not None and (not isinstance(template_id, str) or not template_id.strip()):
            raise ValidationError('template_id 必须是非空字符串')
        if person_id is None and template_id is None:
            raise ValidationError('unbind 需要 person_id 或 template_id')
        if isinstance(person_id, str):
            person_id = person_id.strip()
        if isinstance(template_id, str):
            template_id = template_id.strip()
        result = custody.unbind(person_id=person_id, template_id=template_id, by='owner')
        pid = person_id
        if pid is None:
            if isinstance(result, dict):
                pid = result.get('person_id')
            elif isinstance(result, list) and result and isinstance(result[0], dict):
                pid = result[0].get('person_id')
        return _voice_write_payload(store, custody, result, data_root, person_id=pid)

    if action == 'delete':
        person_id = _need_str(body, 'person_id')
        reason = _opt_str(body, 'reason', '')
        result = custody.delete_person_voiceprints(person_id, by='owner', reason=reason)
        return _voice_write_payload(store, custody, result, data_root, person_id=person_id)

    if action == 'rollback':
        template_id = _need_str(body, 'template_id')
        result = custody.rollback(template_id, by='owner')
        pid = result.get('person_id') if isinstance(result, dict) else None
        return _voice_write_payload(store, custody, result, data_root, person_id=pid)

    if action == 'sync':
        result = custody.sync_with_ledger(store)
        return _voice_write_payload(store, custody, result, data_root)

    if action == 'enroll':
        person_id = _need_str(body, 'person_id')
        audio = _need_str(body, 'audio')
        consent_id = _opt_str(body, 'consent_id', None)
        status = body.get('status') if body.get('status') is not None else 'confirmed'
        if not isinstance(status, str) or status not in ('confirmed', 'acquaintance'):
            raise ValidationError('status 只能是 confirmed 或 acquaintance')
        channel = _opt_channel(body)
        quality = body.get('quality')
        if quality is None:
            quality = 1.0
        if isinstance(quality, bool) or not isinstance(quality, (int, float)):
            raise ValidationError('quality 必须是 0 到 1 的数字')
        model_version_override = None
        if 'model_version' in body and body.get('model_version') is not None:
            mv = body.get('model_version')
            if not isinstance(mv, str):
                raise ValidationError('model_version 必须是字符串')
            model_version_override = mv
        emb = _embed_audio_b64(audio, data_root=data_root,
                               model=DEFAULT_SPEAKER_MODEL,
                               channel=channel or 'default')
        embedding = emb.get('embedding') if isinstance(emb, dict) else None
        if embedding is None:
            raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回的声纹数据无效')
        emb_model = emb.get('model') or DEFAULT_SPEAKER_MODEL
        emb_version = emb.get('model_version')
        if emb_version is None:
            emb_version = ''
        if not isinstance(emb_version, str):
            emb_version = str(emb_version)
        emb_channel = emb.get('channel')
        if not isinstance(emb_channel, str) or not emb_channel.strip():
            emb_channel = channel or 'default'
        model_version = model_version_override if model_version_override is not None else emb_version
        final_channel = channel if channel is not None else emb_channel
        template = custody.enroll(
            person_id, embedding, consent_id=consent_id, model=emb_model,
            model_version=model_version, channel=final_channel, quality=float(quality),
            writer='owner', status=status, bind='owner_confirm',
            evidence_ref='owner_ui_enroll',
        )
        safe_template = _sanitize_voice(template)
        return _voice_write_payload(
            store, custody, safe_template, data_root, person_id=person_id,
            extra={'template': copy.deepcopy(safe_template)},
        )

    if action == 'match':
        audio = _need_str(body, 'audio')
        channel = _opt_channel(body)
        top_k = _parse_int_param(body.get('top_k'), 'top_k', default=5, minimum=1, maximum=20)
        emb = _embed_audio_b64(audio, data_root=data_root,
                               model=DEFAULT_SPEAKER_MODEL,
                               channel=channel or 'default')
        embedding = emb.get('embedding') if isinstance(emb, dict) else None
        if embedding is None:
            raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回的声纹数据无效')
        emb_model = emb.get('model') or DEFAULT_SPEAKER_MODEL
        emb_version = emb.get('model_version')
        if emb_version is None:
            emb_version = ''
        if not isinstance(emb_version, str):
            emb_version = str(emb_version)
        emb_channel = emb.get('channel')
        if not isinstance(emb_channel, str) or not emb_channel.strip():
            emb_channel = channel or 'default'
        final_channel = channel if channel is not None else emb_channel
        result = custody.match(
            embedding, model=emb_model, model_version=emb_version,
            channel=final_channel, top_k=top_k,
        )
        return 200, {
            'ok': True,
            'result': _sanitize_voice(result),
            'voiceprints': _voice_overall_safe(data_root),
        }

    if action == 'bind':
        template_id = _need_str(body, 'template_id')
        person_id = _need_str(body, 'person_id')
        basis = _opt_str(body, 'basis', '') or ''
        result = custody.bind(template_id, person_id, by='owner', basis=basis)
        safe = _sanitize_voice(result)
        return _voice_write_payload(
            store, custody, safe, data_root, person_id=person_id,
            extra={'template': copy.deepcopy(safe)},
        )

    if action == 'reject':
        template_id = _opt_str(body, 'template_id', None)
        candidate_person_id = _opt_str(body, 'candidate_person_id', None)
        reason = _opt_str(body, 'reason', '') or ''
        if not template_id and not candidate_person_id:
            raise ValidationError('template_id 与 candidate_person_id 至少填写一项')
        result = custody.reject(
            template_id=template_id, candidate_person_id=candidate_person_id,
            by='owner', reason=reason,
        )
        pid = candidate_person_id
        if not pid and isinstance(result, dict):
            pid = result.get('person_id')
        safe = _sanitize_voice(result)
        return _voice_write_payload(store, custody, safe, data_root, person_id=pid)

    if action == 'calibrate':
        raw_samples = body.get('samples')
        if not isinstance(raw_samples, list) or not (1 <= len(raw_samples) <= 24):
            raise ValidationError('samples 必须是 1 到 24 条带标签样本的列表')
        provenance = body.get('provenance', '')
        if provenance is None:
            provenance = ''
        if not isinstance(provenance, str):
            raise ValidationError('provenance 必须是字符串')
        provenance = provenance.strip()
        if len(provenance) > 500:
            raise ValidationError('provenance 不能超过 500 个字符')
        expected_version = None
        if 'model_version' in body and body.get('model_version') is not None:
            mv = body.get('model_version')
            if not isinstance(mv, str):
                raise ValidationError('model_version 必须是字符串')
            expected_version = mv.strip()
        threshold = _opt_threshold(body, 'threshold')
        margin_threshold = _opt_threshold(body, 'margin_threshold')
        prepared = []
        for idx, item in enumerate(raw_samples):
            if not isinstance(item, dict):
                raise ValidationError('samples[%d] 必须是对象' % idx)
            label = item.get('person_id')
            if label is None:
                label = item.get('label')
            if not isinstance(label, str) or not label.strip():
                raise ValidationError('samples[%d] 缺少 person_id 或 label' % idx)
            label = label.strip()
            audio = item.get('audio')
            if not isinstance(audio, str) or not audio.strip():
                raise ValidationError('samples[%d] 缺少音频数据' % idx)
            sample_channel = None
            if item.get('channel') is not None:
                sample_channel = item.get('channel')
                if not isinstance(sample_channel, str) or not sample_channel.strip():
                    raise ValidationError('samples[%d].channel 必须是非空字符串' % idx)
                sample_channel = sample_channel.strip()
            prepared.append({'label': label, 'audio': audio, 'channel': sample_channel})
        grouped = []
        resolved_version = None
        for idx, item in enumerate(prepared):
            emb = _embed_audio_b64(item['audio'], data_root=data_root,
                                   model=DEFAULT_SPEAKER_MODEL,
                                   channel=item['channel'] or 'default')
            embedding = emb.get('embedding') if isinstance(emb, dict) else None
            if embedding is None:
                raise ApiAbort(503, 'speaker_unavailable', '声纹侧车返回的声纹数据无效')
            emb_model = emb.get('model') or DEFAULT_SPEAKER_MODEL
            if not isinstance(emb_model, str) or emb_model != DEFAULT_SPEAKER_MODEL:
                raise vp.CalibrationError('校准样本的声纹模型不一致')
            emb_version = emb.get('model_version')
            if emb_version is None:
                emb_version = ''
            if not isinstance(emb_version, str):
                raise vp.CalibrationError('校准样本的声纹模型版本无效')
            if expected_version is not None and emb_version != expected_version:
                raise vp.CalibrationError('校准样本的声纹模型版本不一致')
            if resolved_version is None:
                resolved_version = emb_version
            elif emb_version != resolved_version:
                raise vp.CalibrationError('校准样本的声纹模型版本不一致')
            grouped.append({
                'label': item['label'],
                'embedding': embedding,
                'model': emb_model,
                'model_version': emb_version,
            })
        if resolved_version is None:
            resolved_version = ''
        cal = custody.calibrate(
            grouped, model=DEFAULT_SPEAKER_MODEL, model_version=resolved_version,
            provenance=provenance, threshold=threshold, margin_threshold=margin_threshold,
        )
        summary = _voice_calibration_summary(data_root, raw=cal)
        if summary is None:
            summary = _voice_calibration_summary(data_root)
        return 200, {
            'ok': True,
            'calibration': summary,
            'voiceprints': _voice_overall_safe(data_root),
        }

    raise ApiAbort(404, 'not_found', '未知声纹操作')


def _post_voice_settings(store, body, data_root):
    _guard_identity(body)
    settings = _sanitize_voice(voice_settings.write_voice_settings(data_root, body))
    return 200, {
        'ok': True,
        'settings': settings,
        'voiceprints': _voice_overall_safe(data_root),
    }


def _route_post(store, data_root, parts, body):
    if parts == ['people']:
        return _post_people(store, body, data_root)
    if len(parts) == 3 and parts[0] == 'people':
        pid, op = parts[1], parts[2]
        if op == 'update':
            return _post_person_update(store, pid, body, data_root)
        if op == 'claims':
            return _post_person_claims(store, pid, body, data_root)
        if op == 'retract':
            return _post_person_retract(store, pid, body, data_root)
        if op == 'archive':
            return _post_person_lifecycle(store, pid, 'archive', body, data_root)
        if op == 'restore':
            return _post_person_lifecycle(store, pid, 'restore', body, data_root)
        if op == 'delete':
            return _post_person_delete(store, pid, body, data_root)
    if parts == ['address']:
        return _post_address(store, body, data_root)
    if parts == ['relations']:
        return _post_relations(store, body, data_root)
    if len(parts) == 3 and parts[0] == 'proposals' and parts[2] == 'decide':
        return _post_proposal_decide(store, parts[1], body, data_root)
    if parts == ['merge']:
        return _post_merge(store, body, data_root)
    if parts == ['split']:
        return _post_split(store, body, data_root)
    if len(parts) == 2 and parts[0] == 'voiceprints':
        action = parts[1]
        if action == 'settings':
            return _post_voice_settings(store, body, data_root)
        if action in ('consent', 'revoke', 'unbind', 'delete', 'rollback', 'sync',
                      'enroll', 'match', 'bind', 'reject', 'calibrate'):
            return _post_voice(store, action, body, data_root)
    raise ApiAbort(404, 'not_found', '未知接口')


def handle_social_post(path, body, *, data_root=None):
    """Handle POST /api/social/* with hard-coded owner authority.

    Returns (http_status, payload_dict) for paths starting with /api/social/,
    otherwise returns None.
    """
    if not isinstance(path, str):
        return None
    raw = path.split('?', 1)[0]
    if not raw.startswith(PREFIX):
        return None
    try:
        if not isinstance(body, dict):
            raise ValidationError('请求体必须是 JSON 对象')
        parts = _segments(path)
        store = SocialStore(data_root)
        return _route_post(store, data_root, parts, body)
    except Exception as exc:  # noqa: BLE001 - mapped to safe envelope below
        return _exception_result(exc)
