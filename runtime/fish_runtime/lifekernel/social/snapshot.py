# -*- coding: utf-8 -*-
"""Deterministic projection of the social event ledger into snapshot.json.

The projection depends only on the ledger bytes and the self name read from
state/persona/identity.txt.  It never reads the wall clock and always writes
stable ordering (canonical JSON with sorted keys), so rebuilding twice yields
byte-identical snapshots.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import re
from pathlib import Path

from .authority import lock_key
from .errors import ValidationError
from .resolve import build_resolved

SCHEMA_VERSION = 1
FALLBACK_SELF_NAME = '小满'


def extract_self_name(data_root):
    """Extract Xiao Man's name from the first line of state/persona/identity.txt.

    Examples: '小满是一间…' -> '小满'; '阿满，是我的名字' -> '阿满';
    '小满（Xiao Man）是…' -> '小满'.  Any failure falls back to '小满'.
    """
    path = Path(data_root) / 'state' / 'persona' / 'identity.txt'
    try:
        text = path.read_text(encoding='utf-8-sig')
    except OSError:
        return FALLBACK_SELF_NAME
    for raw_line in text.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = re.match(r'^([^，,。.:：；;\s]{1,32})', line)
        lead = m.group(1) if m else ''
        for sep in ('是', '的'):
            idx = lead.find(sep)
            if idx > 0:
                lead = lead[:idx]
        lead = re.split(r'[（(【\[「『“"\'·—\-]', lead)[0].strip()
        if lead and 1 <= len(lead) <= 16 and lead not in ('我', '她', '他', '它'):
            return lead
        return FALLBACK_SELF_NAME
    return FALLBACK_SELF_NAME


def canonical_snapshot_bytes(snap):
    return (json.dumps(snap, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False) + '\n').encode('utf-8')


def ledger_digest(raw_bytes):
    return 'sha256:' + hashlib.sha256(raw_bytes or b'').hexdigest()


def _new_state():
    return {
        'persons': {},
        'claims': {},
        'relations': {},
        'addresses': {},
        'proposals': {},
        'locks': {},
        'merges': {},
        'merge_order': [],
        'event_count': 0,
        'last_event_id': None,
        'owner_id': None,
    }


def _merge_parent(state):
    parent = {}
    for mid in state['merge_order']:
        m = state['merges'].get(mid)
        if not m or m.get('status') != 'active':
            continue
        for s in m.get('source_ids') or []:
            parent[s] = m.get('target_id')
    return parent


def _effective_from_parent(parent, pid):
    seen = set()
    cur = pid
    while cur in parent and cur not in seen:
        seen.add(cur)
        cur = parent[cur]
    return cur


def _strip_internal(rec):
    out = {}
    for k, v in rec.items():
        if k.startswith('_'):
            continue
        out[k] = copy.deepcopy(v)
    if '_seq' in rec:
        out['seq'] = rec['_seq']
    return out


def _summary_claim(field, value):
    if isinstance(value, str):
        rendered = value
    else:
        try:
            rendered = json.dumps(value, ensure_ascii=False, sort_keys=True)
        except Exception:
            rendered = str(value)
    return '%s: %s' % (field, rendered)


def _summary_relation(frm, to, kind):
    return '%s -[%s]-> %s' % (frm, kind, to)


def _summary_merge(source_ids, target_id):
    return 'merge %s -> %s' % (list(source_ids), target_id)


def _apply_person_created(state, ev, payload):
    pid = payload['person_id']
    if pid in state['persons']:
        raise ValidationError('duplicate person.created for %r' % pid)
    state['persons'][pid] = {
        'id': pid,
        'display_name': payload.get('display_name'),
        'provisional': bool(payload.get('provisional', False)),
        'is_owner': bool(payload.get('is_owner', False)),
        'status_base': 'active',
        'deleted': False,
        'deleted_at': None,
        'deleted_reason': '',
        'merged_into': None,
        'status': 'active',
        'aliases': [],
        'notes': '',
        'created_at': ev.get('recorded_at'),
        'created_by': ev.get('writer'),
        'created_event_id': ev.get('id'),
        'archived_at': None,
        'restored_at': None,
        'updated_at': None,
        'owner_touched': False,
    }


def _apply_person_updated(state, ev, payload):
    p = state['persons'].get(payload.get('person_id'))
    if p is None or p.get('deleted'):
        raise ValidationError('person.updated for missing/deleted person')
    patch = payload.get('patch') or {}
    if 'display_name' in patch:
        p['display_name'] = patch['display_name']
    if 'aliases' in patch:
        seen = set(); al = []
        for a in patch['aliases']:
            if a not in seen:
                seen.add(a); al.append(a)
        p['aliases'] = al
    if 'notes' in patch:
        p['notes'] = patch['notes']
    if 'is_owner' in patch:
        p['is_owner'] = bool(patch['is_owner'])
    p['updated_at'] = ev.get('recorded_at')
    if ev.get('writer') == 'owner':
        p['owner_touched'] = True


def _apply_person_proposed(state, ev, payload):
    pid = payload['person_id']
    if pid in state['persons']:
        raise ValidationError('person.proposed for existing person %r' % pid)
    if pid in state['proposals']:
        raise ValidationError('duplicate proposal id %r' % pid)
    display_name = payload.get('display_name')
    state['proposals'][pid] = {
        'id': pid,
        'kind': 'new_person',
        'status': 'pending',
        'writer': ev.get('writer'),
        'summary': 'new_person: %s' % display_name,
        'display_name': display_name,
        'provisional': True,
        'note': payload.get('note', '') or '',
        'source': payload.get('source', '') or '',
        'subject_type': 'person',
        'subject_id': pid,
        'field': None,
        'value': display_name,
        'layer': 'proposed',
        'basis': ev.get('basis', ''),
        'confidence': ev.get('confidence'),
        'evidence': copy.deepcopy(ev.get('evidence') or []),
        'created_at': ev.get('recorded_at'),
        'decided_at': None,
        'decided_by': None,
        'decision_note': '',
        '_event_id': ev.get('id'),
        '_seq': ev.get('seq', 0),
    }


def _apply_claim_recorded(state, ev, payload):
    cid = payload['claim_id']
    if cid in state['claims']:
        raise ValidationError('duplicate claim id %r' % cid)
    st = payload['subject_type']; sid = payload['subject_id']
    field = payload['field']; layer = payload['layer']
    old = [c for c in state['claims'].values()
           if c.get('subject_type') == st and c.get('subject_id') == sid
           and c.get('field') == field and c.get('layer') == layer
           and c.get('status') == 'active']
    old.sort(key=lambda c: (c.get('_seq', 0), c.get('id', '')))
    for c in old:
        c['status'] = 'superseded'
        c['superseded_by'] = cid
    supersedes = payload.get('supersedes')
    if supersedes is None and old:
        supersedes = old[-1]['id']
    rec = {
        'id': cid,
        'event_id': ev.get('id'),
        'subject_type': st,
        'subject_id': sid,
        'field': field,
        'value': copy.deepcopy(payload.get('value')),
        'layer': layer,
        'status': 'active' if layer in ('confirmed', 'learned') else 'proposed',
        'writer': ev.get('writer'),
        'basis': ev.get('basis', ''),
        'confidence': ev.get('confidence'),
        'evidence': copy.deepcopy(ev.get('evidence') or []),
        'recorded_at': ev.get('recorded_at'),
        'supersedes': supersedes,
        'locked': False,
        '_seq': ev.get('seq', 0),
    }
    state['claims'][cid] = rec
    if layer == 'proposed':
        state['proposals'][cid] = {
            'id': cid,
            'kind': 'claim',
            'status': 'pending',
            'writer': ev.get('writer'),
            'summary': _summary_claim(field, payload.get('value')),
            'subject_type': st,
            'subject_id': sid,
            'field': field,
            'value': copy.deepcopy(payload.get('value')),
            'layer': 'proposed',
            'basis': ev.get('basis', ''),
            'confidence': ev.get('confidence'),
            'evidence': copy.deepcopy(ev.get('evidence') or []),
            'created_at': ev.get('recorded_at'),
            'decided_at': None,
            'decided_by': None,
            'decision_note': '',
            '_seq': ev.get('seq', 0),
        }
    elif layer == 'confirmed' and ev.get('writer') == 'owner':
        state['locks'][lock_key(st, sid, field)] = {
            'value': copy.deepcopy(payload.get('value')),
            'event_id': ev.get('id'),
            'at': ev.get('recorded_at'),
            'by': 'owner',
        }


def _apply_relation_asserted(state, ev, payload):
    rid = payload['relation_id']
    if rid in state['relations']:
        raise ValidationError('duplicate relation id %r' % rid)
    layer = payload['layer']
    frm = payload['from']; to = payload['to']; kind = payload['kind']
    old = [r for r in state['relations'].values()
           if r.get('from') == frm and r.get('to') == to and r.get('layer') == layer
           and r.get('status') == 'active']
    old.sort(key=lambda r: (r.get('_seq', 0), r.get('id', '')))
    for r in old:
        r['status'] = 'superseded'
        r['superseded_by'] = rid
    supersedes = payload.get('supersedes')
    if supersedes is None and old:
        supersedes = old[-1]['id']
    rec = {
        'id': rid,
        'event_id': ev.get('id'),
        'from': frm,
        'to': to,
        'kind': kind,
        'layer': layer,
        'status': 'active' if layer in ('confirmed', 'learned') else 'proposed',
        'writer': ev.get('writer'),
        'basis': ev.get('basis', ''),
        'confidence': ev.get('confidence'),
        'evidence': copy.deepcopy(ev.get('evidence') or []),
        'recorded_at': ev.get('recorded_at'),
        'supersedes': supersedes,
        'decided_at': None,
        'decided_by': None,
        'decision_note': '',
        '_seq': ev.get('seq', 0),
    }
    state['relations'][rid] = rec
    if layer == 'proposed':
        state['proposals'][rid] = {
            'id': rid,
            'kind': 'relation',
            'status': 'pending',
            'writer': ev.get('writer'),
            'summary': _summary_relation(frm, to, kind),
            'subject_type': 'relation',
            'subject_id': rid,
            'field': 'kind',
            'value': kind,
            'layer': 'proposed',
            'basis': ev.get('basis', ''),
            'confidence': ev.get('confidence'),
            'evidence': copy.deepcopy(ev.get('evidence') or []),
            'created_at': ev.get('recorded_at'),
            'decided_at': None,
            'decided_by': None,
            'decision_note': '',
            'relation': _strip_internal(rec),
            '_seq': ev.get('seq', 0),
        }


def _apply_address_set(state, ev, payload):
    aid = payload['address_id']
    if aid in state['addresses']:
        raise ValidationError('duplicate address id %r' % aid)
    layer = payload['layer']
    addressee = payload['addressee']
    rec = {
        'id': aid,
        'event_id': ev.get('id'),
        'speaker': payload.get('speaker', 'self'),
        'addressee': addressee,
        'context': payload.get('context', 'default'),
        'direct': payload.get('direct'),
        'intro': payload.get('intro'),
        'clear_direct': bool(payload.get('clear_direct', False)),
        'clear_intro': bool(payload.get('clear_intro', False)),
        'formal': bool(payload.get('formal', True)),
        'layer': layer,
        'status': 'active' if layer in ('confirmed', 'learned') else 'proposed',
        'writer': ev.get('writer'),
        'basis': ev.get('basis', ''),
        'confidence': ev.get('confidence'),
        'evidence': copy.deepcopy(ev.get('evidence') or []),
        'recorded_at': ev.get('recorded_at'),
        'supersedes': None,
        '_seq': ev.get('seq', 0),
    }
    state['addresses'][aid] = rec
    if layer == 'confirmed' and ev.get('writer') == 'owner':
        parent = _merge_parent(state)
        eff = addressee if addressee == 'self' else _effective_from_parent(parent, addressee)
        direct_val = payload.get('direct')
        intro_val = payload.get('intro')
        for fieldname, val, clearing in (
            ('formal_address', direct_val, bool(payload.get('clear_direct', False))),
            ('intro_formal', intro_val, bool(payload.get('clear_intro', False))),
        ):
            if val is not None or clearing:
                state['locks']['person:%s:%s' % (eff, fieldname)] = {
                    'value': None if clearing else val,
                    'event_id': ev.get('id'),
                    'at': ev.get('recorded_at'),
                    'by': 'owner',
                }


def _apply_merge_proposed(state, ev, payload):
    pid = payload['proposal_id']
    if pid in state['proposals']:
        raise ValidationError('duplicate proposal id %r' % pid)
    srcs = list(payload.get('source_ids') or [])
    tgt = payload.get('target_id')
    state['proposals'][pid] = {
        'id': pid,
        'kind': 'merge',
        'status': 'pending',
        'writer': ev.get('writer'),
        'summary': _summary_merge(srcs, tgt),
        'subject_type': 'merge',
        'subject_id': pid,
        'field': None,
        'value': {'source_ids': list(srcs), 'target_id': tgt},
        'layer': 'proposed',
        'basis': ev.get('basis', ''),
        'confidence': ev.get('confidence'),
        'evidence': copy.deepcopy(ev.get('evidence') or []),
        'created_at': ev.get('recorded_at'),
        'decided_at': None,
        'decided_by': None,
        'decision_note': '',
        'merge': {'source_ids': list(srcs), 'target_id': tgt},
        '_seq': ev.get('seq', 0),
    }


def _apply_person_merged(state, ev, payload):
    mid = payload['merge_id']
    if mid in state['merges']:
        raise ValidationError('duplicate merge id %r' % mid)
    state['merges'][mid] = {
        'id': mid,
        'event_id': ev.get('id'),
        'source_ids': list(payload.get('source_ids') or []),
        'target_id': payload.get('target_id'),
        'status': 'active',
        'reason': payload.get('reason', ''),
        'writer': ev.get('writer'),
        'recorded_at': ev.get('recorded_at'),
        '_seq': ev.get('seq', 0),
    }
    state['merge_order'].append(mid)


def _apply_person_split(state, ev, payload):
    ref = payload['merge_event_id']
    merge = state['merges'].get(ref)
    if merge is None:
        for m in state['merges'].values():
            if m.get('event_id') == ref:
                merge = m; break
    if merge is None or merge.get('status') != 'active':
        raise ValidationError('person.split references unknown/inactive merge %r' % (ref,))
    merge['status'] = 'split'
    merge['split_event_id'] = ev.get('id')
    merge['split_at'] = ev.get('recorded_at')
    merge['split_reason'] = payload.get('reason', '')


def _apply_person_deleted(state, ev, payload):
    pid = payload['person_id']
    persons = state['persons']
    p = persons.get(pid)
    if p is None or p.get('deleted'):
        raise ValidationError('person.deleted for missing/deleted person')
    parent = _merge_parent(state)
    to_delete = {pid}
    for q in persons:
        if q == pid or persons[q].get('deleted'):
            continue
        if _effective_from_parent(parent, q) == pid:
            to_delete.add(q)
    for q in to_delete:
        persons[q]['deleted'] = True
        persons[q]['deleted_at'] = ev.get('recorded_at')
        persons[q]['deleted_reason'] = payload.get('reason', '') if q == pid else ''
    deleted_ids = {q for q, rec in persons.items() if rec.get('deleted')}
    for ppid in list(state['proposals'].keys()):
        pp = state['proposals'][ppid]
        if _proposal_touches_deleted(pp, deleted_ids, parent):
            del state['proposals'][ppid]


def _proposal_touches_deleted(pp, deleted_ids, parent):
    kind = pp.get('kind')
    if kind == 'new_person':
        return pp.get('subject_id') in deleted_ids or pp.get('id') in deleted_ids
    if kind == 'claim':
        return pp.get('subject_type') == 'person' and pp.get('subject_id') in deleted_ids
    if kind == 'relation':
        rel = pp.get('relation') or {}
        for ep in (rel.get('from'), rel.get('to')):
            if ep == 'self':
                continue
            if ep in deleted_ids:
                return True
            if isinstance(ep, str) and ep in parent and _effective_from_parent(parent, ep) in deleted_ids:
                return True
        return False
    if kind == 'merge':
        m = pp.get('merge') or {}
        eps = list(m.get('source_ids') or []) + [m.get('target_id')]
        for ep in eps:
            if ep in deleted_ids:
                return True
            if isinstance(ep, str) and ep in parent and _effective_from_parent(parent, ep) in deleted_ids:
                return True
        return False
    return False


def _apply_proposal_decided(state, ev, payload):
    pid = payload['proposal_id']
    pp = state['proposals'].get(pid)
    if pp is None or pp.get('status') != 'pending':
        raise ValidationError('proposal %r missing or not pending' % (pid,))
    decision = payload['decision']
    note = payload.get('note', '') or ''
    pp['decided_at'] = ev.get('recorded_at')
    pp['decided_by'] = ev.get('writer')
    pp['decision_note'] = note
    if decision == 'rejected':
        pp['status'] = 'rejected'
        if pp['kind'] == 'claim':
            c = state['claims'].get(pid)
            if c is not None:
                c['status'] = 'rejected'
                c['decided_at'] = ev.get('recorded_at'); c['decided_by'] = ev.get('writer'); c['decision_note'] = note
        elif pp['kind'] == 'relation':
            r = state['relations'].get(pid)
            if r is not None:
                r['status'] = 'rejected'
                r['decided_at'] = ev.get('recorded_at'); r['decided_by'] = ev.get('writer'); r['decision_note'] = note
        return
    if decision != 'accepted':
        raise ValidationError('invalid decision %r' % (decision,))
    pp['status'] = 'accepted'
    cv = payload.get('corrected_value')
    if cv is not None:
        pp['corrected_value'] = copy.deepcopy(cv)
    if pp['kind'] == 'claim':
        c = state['claims'].get(pid)
        if c is None:
            raise ValidationError('proposed claim %r missing' % pid)
        if cv is not None:
            c['value'] = copy.deepcopy(cv)
        st = c['subject_type']; sid = c['subject_id']; field = c['field']
        old = [o for o in state['claims'].values()
               if o['id'] != pid and o.get('subject_type') == st and o.get('subject_id') == sid
               and o.get('field') == field and o.get('layer') == 'confirmed' and o.get('status') == 'active']
        old.sort(key=lambda o: (o.get('_seq', 0), o.get('id', '')))
        for o in old:
            o['status'] = 'superseded'; o['superseded_by'] = pid
        c['layer'] = 'confirmed'
        c['status'] = 'active'
        c['writer'] = 'owner'
        c['event_id'] = ev.get('id')
        c['recorded_at'] = ev.get('recorded_at')
        c['_seq'] = ev.get('seq', 0)
        c['supersedes'] = old[-1]['id'] if old else None
        c['decided_at'] = ev.get('recorded_at')
        c['decided_by'] = ev.get('writer')
        c['decision_note'] = note
        state['locks'][lock_key(st, sid, field)] = {
            'value': copy.deepcopy(c.get('value')),
            'event_id': ev.get('id'),
            'at': ev.get('recorded_at'),
            'by': 'owner',
        }
    elif pp['kind'] == 'relation':
        r = state['relations'].get(pid)
        if r is None:
            raise ValidationError('proposed relation %r missing' % pid)
        if cv is not None:
            if isinstance(cv, str):
                r['kind'] = cv
            elif isinstance(cv, dict):
                r['kind'] = cv.get('kind', r.get('kind'))
        old = [o for o in state['relations'].values()
               if o['id'] != pid and o.get('from') == r.get('from') and o.get('to') == r.get('to')
               and o.get('layer') == 'confirmed' and o.get('status') == 'active']
        old.sort(key=lambda o: (o.get('_seq', 0), o.get('id', '')))
        for o in old:
            o['status'] = 'superseded'; o['superseded_by'] = pid
        r['layer'] = 'confirmed'
        r['status'] = 'active'
        r['writer'] = 'owner'
        r['event_id'] = ev.get('id')
        r['recorded_at'] = ev.get('recorded_at')
        r['_seq'] = ev.get('seq', 0)
        r['supersedes'] = old[-1]['id'] if old else None
        r['decided_at'] = ev.get('recorded_at')
        r['decided_by'] = ev.get('writer')
        r['decision_note'] = note
        pp['relation'] = _strip_internal(r)
    elif pp['kind'] == 'merge':
        m = pp.get('merge') or {}
        srcs = list(m.get('source_ids') or [])
        tgt = m.get('target_id')
        if isinstance(cv, str) and cv.strip():
            tgt = cv
        mid = 'mrg_' + hashlib.sha256(((ev.get('id') or '') + '|' + pid).encode('utf-8')).hexdigest()[:12]
        state['merges'][mid] = {
            'id': mid,
            'event_id': ev.get('id'),
            'source_ids': srcs,
            'target_id': tgt,
            'status': 'active',
            'reason': note,
            'writer': ev.get('writer'),
            'proposal_id': pid,
            'recorded_at': ev.get('recorded_at'),
            '_seq': ev.get('seq', 0),
        }
        state['merge_order'].append(mid)
    elif pp['kind'] == 'new_person':
        pid = pp.get('subject_id') or pp.get('id')
        if pid in state['persons']:
            raise ValidationError('person %r already exists' % pid)
        if cv is not None:
            formal = str(cv).strip()
            _apply_person_created(state, ev, {
                'person_id': pid, 'display_name': formal,
                'provisional': False, 'is_owner': False,
            })
            claim_id = 'clm_' + hashlib.sha256(
                ((ev.get('id') or '') + '|' + pid + '|formal_name').encode('utf-8')
            ).hexdigest()[:12]
            _apply_claim_recorded(state, ev, {
                'claim_id': claim_id, 'subject_type': 'person', 'subject_id': pid,
                'field': 'formal_name', 'value': formal, 'layer': 'confirmed',
            })
            pp['confirmed_claim_id'] = claim_id
        else:
            _apply_person_created(state, ev, {
                'person_id': pid, 'display_name': pp.get('display_name'),
                'provisional': True, 'is_owner': False,
            })
        pp['person_id'] = pid
    else:
        raise ValidationError('unknown proposal kind %r' % (pp.get('kind'),))


def _apply_claim_retracted(state, ev, payload):
    cid = payload['claim_id']
    c = state['claims'].get(cid)
    if c is None:
        raise ValidationError('claim.retracted for unknown claim %r' % cid)
    if c.get('status') == 'retracted':
        raise ValidationError('claim %r already retracted' % cid)
    c['status'] = 'retracted'
    c['retracted_at'] = ev.get('recorded_at')
    c['retracted_by'] = ev.get('writer')
    c['retract_reason'] = payload.get('reason', '')
    if c.get('layer') == 'proposed':
        pp = state['proposals'].get(cid)
        if pp is not None and pp.get('status') == 'pending':
            pp['status'] = 'rejected'
            pp['decided_at'] = ev.get('recorded_at')
            pp['decided_by'] = ev.get('writer')
            pp['decision_note'] = payload.get('reason', '') or 'retracted'
    if c.get('layer') == 'confirmed':
        key = lock_key(c.get('subject_type'), c.get('subject_id'), c.get('field'))
        lock = state['locks'].get(key)
        if lock is not None and lock.get('event_id') == c.get('event_id'):
            del state['locks'][key]


def _apply_claim_staled(state, ev, payload):
    cid = payload['claim_id']
    c = state['claims'].get(cid)
    if c is None or c.get('status') != 'active':
        raise ValidationError('claim.staled for unknown/inactive claim %r' % cid)
    c['status'] = 'stale'
    c['staled_at'] = ev.get('recorded_at')
    c['staled_by'] = ev.get('writer')
    c['stale_reason'] = payload.get('reason', '')


def _apply_event(state, ev):
    kind = ev.get('kind')
    payload = ev.get('payload') or {}
    if kind == 'person.created':
        _apply_person_created(state, ev, payload)
    elif kind == 'person.updated':
        _apply_person_updated(state, ev, payload)
    elif kind == 'person.proposed':
        _apply_person_proposed(state, ev, payload)
    elif kind == 'claim.recorded':
        _apply_claim_recorded(state, ev, payload)
    elif kind == 'claim.retracted':
        _apply_claim_retracted(state, ev, payload)
    elif kind == 'claim.staled':
        _apply_claim_staled(state, ev, payload)
    elif kind == 'relation.asserted':
        _apply_relation_asserted(state, ev, payload)
    elif kind == 'address.set':
        _apply_address_set(state, ev, payload)
    elif kind == 'merge.proposed':
        _apply_merge_proposed(state, ev, payload)
    elif kind == 'person.merged':
        _apply_person_merged(state, ev, payload)
    elif kind == 'person.split':
        _apply_person_split(state, ev, payload)
    elif kind == 'person.archived':
        p = state['persons'].get(payload.get('person_id'))
        if p is None or p.get('deleted'):
            raise ValidationError('person.archived for missing/deleted person')
        p['status_base'] = 'archived'
        p['archived_at'] = ev.get('recorded_at')
        p['archived_event_id'] = ev.get('id')
        if ev.get('writer') == 'owner':
            p['owner_touched'] = True
    elif kind == 'person.restored':
        p = state['persons'].get(payload.get('person_id'))
        if p is None or p.get('deleted'):
            raise ValidationError('person.restored for missing/deleted person')
        p['status_base'] = 'active'
        p['restored_at'] = ev.get('recorded_at')
        p['archived_at'] = None
        if ev.get('writer') == 'owner':
            p['owner_touched'] = True
    elif kind == 'person.deleted':
        _apply_person_deleted(state, ev, payload)
    elif kind == 'proposal.decided':
        _apply_proposal_decided(state, ev, payload)
    else:
        raise ValidationError('unknown event kind %r in ledger' % (kind,))


def _finalize(state):
    persons = state['persons']
    parent = _merge_parent(state)
    for pid in sorted(persons):
        p = persons[pid]
        if p.get('deleted'):
            p['status'] = 'deleted'
            p['merged_into'] = None
            continue
        if pid in parent:
            tgt = _effective_from_parent(parent, pid)
            tp = persons.get(tgt)
            if tp is None or tp.get('deleted'):
                p['deleted'] = True
                p['status'] = 'deleted'
                p['deleted_at'] = p.get('deleted_at') or (tp or {}).get('deleted_at')
                p['merged_into'] = None
                continue
            p['status'] = 'merged'
            p['merged_into'] = tgt
        else:
            p['status'] = p.get('status_base', 'active')
            p['merged_into'] = None
    deleted_ids = {pid for pid, p in persons.items() if p.get('deleted')}
    if deleted_ids:
        for ppid in list(state['proposals'].keys()):
            pp = state['proposals'][ppid]
            if _proposal_touches_deleted(pp, deleted_ids, parent):
                del state['proposals'][ppid]
    owners = sorted(pid for pid, p in persons.items() if p.get('is_owner') and p.get('status') == 'active')
    state['owner_id'] = owners[0] if owners else None
    state['parent'] = parent


def project_state(events):
    """Replay events into the internal projection state (also used for validation)."""
    state = _new_state()
    state['event_count'] = len(events)
    state['last_event_id'] = events[-1].get('id') if events else None
    for ev in events:
        if not isinstance(ev, dict):
            raise ValidationError('ledger event must be an object')
        try:
            _apply_event(state, ev)
        except ValidationError:
            raise
        except Exception as exc:  # malformed ledger line must fail closed
            raise ValidationError('cannot project event %r: %s' % (ev.get('id'), exc))
    _finalize(state)
    return state


def _claim_locked(c, locks):
    key = lock_key(c.get('subject_type'), c.get('subject_id'), c.get('field'))
    lock = locks.get(key)
    return bool(lock and lock.get('event_id') == c.get('event_id')
                and c.get('status') == 'active' and c.get('layer') == 'confirmed'
                and c.get('writer') == 'owner')


def _public_claim(c, locks):
    out = _strip_internal(c)
    out['locked'] = _claim_locked(c, locks)
    return out


def _claims_view(claim_recs, locks):
    claims_pub = {}
    best = {}
    for c in sorted(claim_recs, key=lambda x: (x.get('_seq', 0), x.get('id', ''))):
        claims_pub.setdefault(c['field'], []).append(_public_claim(c, locks))
        if c.get('status') == 'active' and c.get('layer') in ('confirmed', 'learned'):
            rank = 2 if c.get('layer') == 'confirmed' else 1
            key = (rank, c.get('_seq', 0), c.get('id', ''))
            if c['field'] not in best or key > best[c['field']][0]:
                best[c['field']] = (key, c)
    current_pub = {}
    for field in sorted(best):
        current_pub[field] = _public_claim(best[field][1], locks)
    return claims_pub, current_pub


def state_to_snapshot(state, self_name=None, raw_bytes=b''):
    persons = state['persons']
    parent = state.get('parent') or _merge_parent(state)
    locks = state['locks']
    owner_id = state.get('owner_id')

    def eff(pid):
        if pid == 'self':
            return 'self'
        if isinstance(pid, str) and pid in persons:
            if pid in parent:
                return _effective_from_parent(parent, pid)
            return pid
        return pid

    def gone(pid):
        if pid == 'self':
            return False
        p = persons.get(pid)
        if p is None or p.get('status') == 'deleted':
            return True
        t = _effective_from_parent(parent, pid) if pid in parent else pid
        tp = persons.get(t)
        if tp is None or tp.get('status') == 'deleted':
            return True
        return False

    # --- global relations / addresses (history retained; deleted endpoints dropped)
    relations_public = {}
    for rid, r in state['relations'].items():
        if gone(r.get('from')) or gone(r.get('to')):
            continue
        relations_public[rid] = _strip_internal(r)
    addresses_public = {}
    for aid, a in state['addresses'].items():
        if gone(a.get('addressee')):
            continue
        addresses_public[aid] = _strip_internal(a)

    # --- locks (never leak a deleted person's name/value)
    locks_public = {}
    for key in sorted(locks):
        parts = key.split(':', 2)
        if len(parts) == 3 and parts[0] == 'person' and gone(parts[1]):
            continue
        locks_public[key] = copy.deepcopy(locks[key])

    # --- proposals (deleted references purged; sorted by creation seq)
    proposals_public = []
    for pp in sorted(state['proposals'].values(), key=lambda x: (x.get('_seq', 0), x.get('id', ''))):
        deleted_ids = {pid for pid, p in persons.items() if p.get('status') == 'deleted'}
        if _proposal_touches_deleted(pp, deleted_ids, parent):
            continue
        out = {k: copy.deepcopy(v) for k, v in pp.items() if not k.startswith('_')}
        if pp.get('kind') == 'relation':
            rel = state['relations'].get(pp.get('id'))
            if rel is not None and not (gone(rel.get('from')) or gone(rel.get('to'))):
                out['relation'] = _strip_internal(rel)
        proposals_public.append(out)

    # --- claims aggregated to effective targets
    claims_by_target = {}
    for c in state['claims'].values():
        if c.get('subject_type') != 'person':
            continue
        sid = c.get('subject_id')
        sp = persons.get(sid)
        if sp is None or sp.get('status') == 'deleted':
            continue
        tgt = eff(sid)
        tp = persons.get(tgt)
        if tp is None or tp.get('status') == 'deleted':
            continue
        claims_by_target.setdefault(tgt, []).append(c)

    # --- persons
    persons_public = {}
    for pid in sorted(persons):
        p = persons[pid]
        status = p.get('status')
        if status == 'deleted':
            persons_public[pid] = {
                'id': pid,
                'status': 'deleted',
                'deleted_at': p.get('deleted_at'),
                'merged_into': None,
            }
            continue
        if status == 'merged':
            own = [c for c in state['claims'].values() if c.get('subject_type') == 'person' and c.get('subject_id') == pid]
            claims_pub, current_pub = _claims_view(own, locks)
            rel_view = [relations_public[rid] for rid in sorted(relations_public)
                        if relations_public[rid].get('from') == pid or relations_public[rid].get('to') == pid]
            addr_view = [addresses_public[aid] for aid in sorted(addresses_public)
                         if addresses_public[aid].get('addressee') == pid]
            rel_view.sort(key=lambda r: (r.get('seq', 0), r.get('id', '')))
            addr_view.sort(key=lambda a: (a.get('seq', 0), a.get('id', '')))
            aliases = list(p.get('aliases') or [])
        else:
            claims_pub, current_pub = _claims_view(claims_by_target.get(pid, []), locks)
            rel_view = [relations_public[rid] for rid in relations_public
                        if eff(relations_public[rid].get('from')) == pid or eff(relations_public[rid].get('to')) == pid]
            addr_view = [addresses_public[aid] for aid in addresses_public
                         if eff(addresses_public[aid].get('addressee')) == pid]
            rel_view.sort(key=lambda r: (r.get('seq', 0), r.get('id', '')))
            addr_view.sort(key=lambda a: (a.get('seq', 0), a.get('id', '')))
            aliases = []
            seen = set()
            for a in list(p.get('aliases') or []):
                if a not in seen:
                    seen.add(a); aliases.append(a)
            for q in sorted(persons):
                qp = persons[q]
                if q != pid and qp.get('status') == 'merged' and qp.get('merged_into') == pid:
                    for a in [qp.get('display_name')] + list(qp.get('aliases') or []):
                        if a and a not in seen:
                            seen.add(a); aliases.append(a)
        persons_public[pid] = {
            'id': pid,
            'display_name': p.get('display_name'),
            'provisional': bool(p.get('provisional')),
            'is_owner': bool(p.get('is_owner')),
            'status': status,
            'merged_into': p.get('merged_into'),
            'aliases': aliases,
            'claims': claims_pub,
            'current': current_pub,
            'relations': rel_view,
            'addresses': addr_view,
            'notes': p.get('notes', ''),
        }

    resolved = build_resolved(persons_public, relations_public, addresses_public, owner_id)

    stats = {
        'persons_active': sum(1 for p in persons_public.values() if p.get('status') == 'active'),
        'persons_archived': sum(1 for p in persons_public.values() if p.get('status') == 'archived'),
        'persons_provisional': sum(1 for p in persons_public.values() if p.get('status') != 'deleted' and p.get('provisional')),
        'relations_active': sum(1 for r in relations_public.values() if r.get('status') == 'active'),
        'pending_proposals': sum(1 for pp in proposals_public if pp.get('status') == 'pending'),
        'events': state.get('event_count', len(state.get('events', []))),
    }
    snap = {
        'schema_version': SCHEMA_VERSION,
        'revision': state.get('event_count', 0),
        'last_event_id': state.get('last_event_id'),
        'digest': ledger_digest(raw_bytes),
        'self': {'id': 'self', 'name': self_name or FALLBACK_SELF_NAME},
        'owner_id': owner_id,
        'persons': persons_public,
        'relations': relations_public,
        'addresses': addresses_public,
        'resolved': resolved,
        'proposals': proposals_public,
        'locks': locks_public,
        'stats': stats,
    }
    return snap


def build_snapshot(events, raw_bytes, self_name=None):
    return state_to_snapshot(project_state(events), self_name or FALLBACK_SELF_NAME, raw_bytes)
