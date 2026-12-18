# -*- coding: utf-8 -*-
"""Authority matrix for the single-source social ledger.

The matrix is enforced in code (fail-closed): every event is checked against
the projected state *before* it is appended. Unknown writers/layers/fields are
rejected; unknown claim fields are treated as hard fields.
"""
from __future__ import annotations

from .errors import AuthorityError, NotFoundError, ValidationError

WRITERS = ('preset', 'owner', 'self', 'agent')
LAYERS = ('confirmed', 'learned', 'proposed')

#: Hard fields (confirmed facts). Anything not explicitly listed in SOFT_FIELDS
#: is treated as hard (fail-closed).
HARD_FIELDS = frozenset({
    'formal_name',
    'kinship',
    'owner_relation',
    'is_owner',
    'boundary',
    'formal_address',
    'intro_formal',
})

#: Soft fields the self channel may write as learned observations.
SOFT_FIELDS = frozenset({
    'impression',
    'recent',
    'closeness',
    'shared_experience',
    'nickname_heard',
    'clue',
    'relationship_metrics',
    'dormant_hint',
})

ADDRESS_LOCK_FIELDS = {'direct': 'formal_address', 'intro': 'intro_formal'}


def is_soft_field(field):
    return field in SOFT_FIELDS


def is_hard_field(field):
    # Unknown fields default to hard (fail-closed).
    return not is_soft_field(field)


def lock_key(subject_type, subject_id, field):
    return '%s:%s:%s' % (subject_type, subject_id, field)


def address_lock_key(addressee, which):
    field = ADDRESS_LOCK_FIELDS[which]
    return lock_key('person', addressee, field)


def validate_writer(writer):
    if not isinstance(writer, str) or writer not in WRITERS:
        raise AuthorityError('writer must be one of %s, got %r' % (WRITERS, writer))
    return writer


def validate_layer(layer):
    if not isinstance(layer, str) or layer not in LAYERS:
        raise ValidationError('layer must be one of %s, got %r' % (LAYERS, layer))
    return layer


def check_layer_writer(layer, writer):
    """Layer × writer matrix shared by claims, relations and addresses."""
    validate_writer(writer)
    validate_layer(layer)
    if layer == 'confirmed':
        if writer not in ('preset', 'owner'):
            raise AuthorityError('%s cannot write confirmed facts' % writer)
    elif layer == 'learned':
        if writer not in ('preset', 'owner', 'self'):
            raise AuthorityError('%s cannot write learned observations directly' % writer)
    elif layer == 'proposed':
        if writer not in ('agent', 'self'):
            raise AuthorityError('%s cannot write proposed items' % writer)


def effective_id(state, pid):
    """Follow merged_into chains to the surviving person id."""
    persons = state['persons']
    seen = set()
    cur = pid
    while cur in persons and cur not in seen:
        seen.add(cur)
        p = persons[cur]
        if p.get('status') == 'merged' and p.get('merged_into'):
            cur = p['merged_into']
            continue
        return cur
    return cur


def _person_group(state, pid):
    """All non-deleted person ids sharing *pid*'s effective merge target."""
    persons = state.get('persons') or {}
    if pid == 'self':
        return ['self']
    eff = effective_id(state, pid)
    group = []
    for q, p in persons.items():
        if p.get('status') == 'deleted':
            continue
        if q == eff or effective_id(state, q) == eff:
            group.append(q)
    if pid not in group and pid in persons and persons[pid].get('status') != 'deleted':
        group.append(pid)
    # Prefer the effective target first, then deterministic id order.
    group.sort(key=lambda q: (0 if q == eff else 1, q))
    return group


def _lock_seq(state, pid, field, lock):
    """Order locks by the ledger event that created them (best effort)."""
    event_id = lock.get('event_id')
    for c in (state.get('claims') or {}).values():
        if c.get('event_id') == event_id and c.get('subject_id') == pid and c.get('field') == field:
            return (int(c.get('_seq', 0) or 0), str(lock.get('at') or ''), str(event_id or ''))
    for a in (state.get('addresses') or {}).values():
        if a.get('event_id') == event_id and a.get('addressee') == pid:
            if field == 'formal_address' and (a.get('direct') is not None or a.get('clear_direct')):
                return (int(a.get('_seq', 0) or 0), str(lock.get('at') or ''), str(event_id or ''))
            if field == 'intro_formal' and (a.get('intro') is not None or a.get('clear_intro')):
                return (int(a.get('_seq', 0) or 0), str(lock.get('at') or ''), str(event_id or ''))
    return (0, str(lock.get('at') or ''), str(event_id or ''))


def effective_owner_lock(state, pid, field):
    """Return the governing owner lock for a person field, across merges.

    Owner corrections on a merge source must keep protecting the merged
    effective person (including accepted merge proposals, whose synthetic
    merge is part of the projected state).  After split the groups diverge
    again and the source's own lock naturally applies only to the source.
    Returns ``(lock, person_id)`` or ``(None, None)``.
    """
    locks = state.get('locks') or {}
    if field not in ADDRESS_LOCK_FIELDS.values() and (state.get('persons') or {}).get(pid) is None:
        # Keep unknown/non-person subjects on the exact-key path.
        for q in ([pid] if pid is not None else []):
            lock = locks.get(lock_key('person', q, field))
            if lock is not None:
                return lock, q
        return None, None
    best = None
    for q in _person_group(state, pid):
        lock = locks.get(lock_key('person', q, field))
        if lock is None:
            continue
        order = _lock_seq(state, q, field, lock)
        if best is None or order > best[0]:
            best = (order, q, lock)
    if best is None:
        return None, None
    return best[2], best[1]


def _alive_person(state, pid, allow=('active', 'archived', 'merged')):
    p = state['persons'].get(pid)
    if p is None or p.get('status') == 'deleted':
        raise NotFoundError('person %r does not exist or was deleted' % (pid,))
    if p.get('status') not in allow:
        raise ValidationError('person %r has status %r' % (pid, p.get('status')))
    return p


def _require_str(payload, key, *, allow_empty=False):
    if key not in payload:
        raise ValidationError('missing payload field %r' % key)
    val = payload[key]
    if not isinstance(val, str) or (not allow_empty and not val.strip()):
        raise ValidationError('payload field %r must be a non-empty string' % key)
    return val


def _require_bool(payload, key, default=None):
    if key not in payload and default is not None:
        return default
    if key not in payload:
        raise ValidationError('missing payload field %r' % key)
    val = payload[key]
    if not isinstance(val, bool):
        raise ValidationError('payload field %r must be a boolean' % key)
    return val


# ---------------------------------------------------------------------------
# person.*
# ---------------------------------------------------------------------------

def owner_touched_person(state, pid):
    """True when the owner has ever corrected/confirmed something about pid.

    Used to keep the preset channel to *initial* establishment only: preset
    re-runs must not roll back owner corrections even when they are not lock
    backed (display_name/notes/archived/merged).
    """
    persons = state['persons']
    p = persons.get(pid)
    if p is None:
        return False
    if p.get('owner_touched'):
        return True
    eff = effective_id(state, pid)
    # Locks touching the person (claims on the person, addresses to the person).
    for key in state.get('locks', {}):
        parts = key.split(':', 2)
        if len(parts) != 3:
            continue
        st, sid, _field = parts
        if st == 'person' and sid in persons and effective_id(state, sid) == eff:
            return True
    for c in state.get('claims', {}).values():
        if c.get('writer') != 'owner' or c.get('subject_type') != 'person':
            continue
        sid = c.get('subject_id')
        if sid in persons and persons[sid].get('status') != 'deleted' and effective_id(state, sid) == eff:
            return True
    for a in state.get('addresses', {}).values():
        if a.get('writer') != 'owner':
            continue
        sid = a.get('addressee')
        if sid in persons and persons[sid].get('status') != 'deleted' and effective_id(state, sid) == eff:
            return True
    for r in state.get('relations', {}).values():
        if r.get('writer') != 'owner':
            continue
        for ep in (r.get('from'), r.get('to')):
            if ep in persons and persons[ep].get('status') != 'deleted' and effective_id(state, ep) == eff:
                return True
    for m in state.get('merges', {}).values():
        if m.get('writer') == 'owner' and (m.get('target_id') == pid or pid in (m.get('source_ids') or [])):
            return True
    return False


def validate_person_created(state, payload, writer, basis='', evidence=None):
    if writer == 'agent':
        raise AuthorityError('agent can only propose; it cannot create persons directly')
    if writer not in WRITERS:
        raise AuthorityError('invalid writer %r' % (writer,))
    pid = payload.get('person_id')
    if not isinstance(pid, str) or not pid.strip():
        raise ValidationError('person_id must be a non-empty string')
    if pid == 'self':
        raise ValidationError("person_id 'self' is reserved")
    if any(ch.isspace() or ch == ':' for ch in pid):
        raise ValidationError('person_id must not contain whitespace or colons')
    if pid in state['persons']:
        raise ValidationError('person_id %r already exists' % pid)
    display_name = _require_str(payload, 'display_name')
    if not display_name.strip():
        raise ValidationError('display_name must not be blank')
    provisional = _require_bool(payload, 'provisional', default=False)
    is_owner = _require_bool(payload, 'is_owner', default=False)
    if writer == 'self':
        if is_owner:
            raise AuthorityError('self cannot create an owner')
        if not provisional:
            raise AuthorityError('self can only create provisional acquaintance cards')
        if not (str(basis or '').strip() or evidence):
            raise AuthorityError('self-created person requires basis or evidence')
    if is_owner:
        if writer not in ('preset', 'owner'):
            raise AuthorityError('only preset/owner can set is_owner')
        others = [p for p in state['persons'].values() if p.get('is_owner') and p.get('status') != 'deleted']
        if others:
            raise AuthorityError('only one owner is allowed')
    return None


def validate_person_proposed(state, payload, writer, *args, **kwargs):
    """A new-person candidate is always a proposal; it never creates a person."""
    if writer not in ('agent', 'self'):
        raise AuthorityError('%s cannot propose new persons' % writer)
    pid = _require_str(payload, 'person_id')
    if pid == 'self':
        raise ValidationError("person_id 'self' is reserved")
    if any(ch.isspace() or ch == ':' for ch in pid):
        raise ValidationError('person_id must not contain whitespace or colons')
    display_name = _require_str(payload, 'display_name')
    if not display_name.strip():
        raise ValidationError('display_name must not be blank')
    if payload.get('provisional', True) is not True:
        raise ValidationError('person.proposed must be provisional')
    for key in ('note', 'source'):
        if key in payload and payload[key] is not None and not isinstance(payload[key], str):
            raise ValidationError('payload field %r must be a string' % key)
    existing_pp = state.get('proposals', {}).get(pid)
    if existing_pp is not None:
        if (existing_pp.get('kind') == 'new_person'
                and existing_pp.get('display_name') == display_name):
            return ('skip', existing_pp.get('_event_id') or existing_pp.get('event_id'))
        raise ValidationError('proposal_id %r already exists' % pid)
    if pid in state['persons']:
        raise ValidationError('person_id %r already exists' % pid)
    return None


def validate_person_updated(state, payload, writer, *args, **kwargs):
    if writer not in ('owner', 'preset'):
        raise AuthorityError('%s cannot patch person profiles (self may only append learned claims)' % writer)
    pid = _require_str(payload, 'person_id')
    p = _alive_person(state, pid, allow=('active', 'archived'))
    patch = payload.get('patch')
    if not isinstance(patch, dict) or not patch:
        raise ValidationError('patch must be a non-empty object')
    allowed = {'display_name', 'aliases', 'notes', 'is_owner'}
    unknown = set(patch) - allowed
    if unknown:
        raise ValidationError('unknown person patch fields: %s' % sorted(unknown))
    if 'display_name' in patch:
        dn = patch['display_name']
        if not isinstance(dn, str) or not dn.strip():
            raise ValidationError('display_name must be a non-empty string')
    if 'aliases' in patch:
        al = patch['aliases']
        if not isinstance(al, list) or any((not isinstance(x, str) or not x.strip()) for x in al):
            raise ValidationError('aliases must be a list of non-empty strings')
    if 'notes' in patch and not isinstance(patch['notes'], str):
        raise ValidationError('notes must be a string')
    if 'is_owner' in patch and not isinstance(patch['is_owner'], bool):
        raise ValidationError('is_owner must be a boolean')
    if 'is_owner' in patch and patch['is_owner']:
        others = [q for q in state['persons'].values() if q['id'] != pid and q.get('is_owner') and q.get('status') != 'deleted']
        if others:
            raise AuthorityError('only one owner is allowed')
    if writer == 'preset':
        if 'is_owner' in patch:
            raise AuthorityError('preset cannot change owner flag after creation')
        if owner_touched_person(state, pid):
            unchanged = True
            for k, v in patch.items():
                if k == 'display_name':
                    cur = p.get('display_name')
                    if v != cur:
                        unchanged = False
                elif k == 'aliases':
                    if list(v) != list(p.get('aliases') or []):
                        unchanged = False
                elif k == 'notes':
                    if v != (p.get('notes') or ''):
                        unchanged = False
                elif k == 'is_owner':
                    if bool(v) != bool(p.get('is_owner')):
                        unchanged = False
            if not unchanged:
                raise AuthorityError('preset cannot overwrite owner-corrected profile')
    return None


# ---------------------------------------------------------------------------
# claim.*
# ---------------------------------------------------------------------------

def _subject_alive(state, subject_type, subject_id):
    if subject_type == 'self':
        if subject_id != 'self':
            raise ValidationError("subject_type 'self' requires subject_id 'self'")
        return
    if subject_type != 'person':
        raise ValidationError("subject_type must be 'person' or 'self'")
    _alive_person(state, subject_id)


def validate_claim_recorded(state, payload, writer, *args, **kwargs):
    check_layer_writer(payload.get('layer'), writer)
    _require_str(payload, 'claim_id')
    subject_type = payload.get('subject_type')
    subject_id = payload.get('subject_id')
    _subject_alive(state, subject_type, subject_id)
    field = _require_str(payload, 'field')
    if 'value' not in payload:
        raise ValidationError('missing payload field \'value\'')
    layer = payload['layer']
    if subject_type == 'self' and writer == 'agent':
        raise AuthorityError('agent cannot change self persona')
    if writer == 'self':
        if layer == 'learned' and is_hard_field(field):
            raise AuthorityError('self cannot write hard field %r as learned; propose it instead' % field)
        if layer == 'confirmed':
            raise AuthorityError('self cannot write confirmed facts')
    if layer == 'confirmed':
        if subject_type == 'person':
            lock, lock_pid = effective_owner_lock(state, subject_id, field)
            lock_id = lock_key('person', lock_pid, field) if lock is not None else lock_key('person', subject_id, field)
        else:
            lock = state.get('locks', {}).get(lock_key(subject_type, subject_id, field))
            lock_id = lock_key(subject_type, subject_id, field)
        if lock is not None:
            if writer == 'preset':
                if payload.get('value') == lock.get('value'):
                    # Idempotent preset re-run: skip writing, no rollback.
                    return ('skip', lock.get('event_id'))
                raise AuthorityError('preset cannot overwrite owner correction lock for %s' % lock_id)
            # owner may overwrite and refresh the lock; other writers were rejected above
    return None


def _visible_claim(state, claim_id):
    claim = state['claims'].get(claim_id)
    if claim is None:
        raise NotFoundError('claim %r does not exist' % (claim_id,))
    if claim.get('subject_type') == 'person':
        p = state['persons'].get(claim.get('subject_id'))
        if p is None or p.get('status') == 'deleted':
            raise NotFoundError('claim %r belongs to a deleted person' % (claim_id,))
    return claim


def validate_claim_retracted(state, payload, writer, *args, **kwargs):
    if not isinstance(writer, str) or writer not in WRITERS:
        raise AuthorityError('invalid writer %r' % (writer,))
    if writer not in ('owner', 'self'):
        raise AuthorityError('%s cannot retract claims' % writer)
    cid = _require_str(payload, 'claim_id')
    claim = _visible_claim(state, cid)
    if claim.get('status') == 'retracted':
        raise ValidationError('claim %r is already retracted' % cid)
    if writer == 'owner':
        return None
    if claim.get('writer') != 'self' or claim.get('layer') not in ('learned', 'proposed'):
        raise AuthorityError('self can only retract its own learned/proposed claims')
    if claim.get('status') not in ('active', 'proposed'):
        raise ValidationError('claim %r is not active' % cid)
    return None


def validate_claim_staled(state, payload, writer, *args, **kwargs):
    if writer not in ('agent', 'self'):
        raise AuthorityError('%s cannot mark claims stale' % writer)
    cid = _require_str(payload, 'claim_id')
    claim = _visible_claim(state, cid)
    if claim.get('layer') != 'learned':
        raise AuthorityError('only learned claims can be marked stale (layer=%r)' % claim.get('layer'))
    if claim.get('status') != 'active':
        raise ValidationError('claim %r is not active' % cid)
    field = claim.get('field')
    if is_hard_field(field):
        raise AuthorityError('only soft learned fields can be marked stale (%r is hard/unknown)' % field)
    return None


# ---------------------------------------------------------------------------
# relation.asserted
# ---------------------------------------------------------------------------

def _validate_endpoint(state, ep, label):
    if ep == 'self':
        return
    if not isinstance(ep, str) or not ep.strip():
        raise ValidationError('%s must be a person id or self' % label)
    _alive_person(state, ep)


def validate_relation_asserted(state, payload, writer, *args, **kwargs):
    layer = payload.get('layer')
    check_layer_writer(layer, writer)
    _require_str(payload, 'relation_id')
    frm = payload.get('from')
    to = payload.get('to')
    _validate_endpoint(state, frm, 'from')
    _validate_endpoint(state, to, 'to')
    if frm == to:
        raise ValidationError('relation endpoints must differ')
    _require_str(payload, 'kind')
    if layer == 'confirmed' and writer == 'preset':
        # M-7: owner relation corrections travel with merges.  Compare
        # effective endpoints across the active merge group so a preset
        # rerun against the surviving target cannot replace (or invent a
        # different kind over) an owner-confirmed relation made on a source.
        # After a split the group separates again and each side's own
        # effective endpoints apply.
        eff_from = 'self' if frm == 'self' else effective_id(state, frm)
        eff_to = 'self' if to == 'self' else effective_id(state, to)
        owners = []
        for r in state['relations'].values():
            if not (r.get('layer') == 'confirmed' and r.get('status') == 'active'
                    and r.get('writer') == 'owner'):
                continue
            rf = r.get('from'); rt = r.get('to')
            rf_eff = 'self' if rf == 'self' else effective_id(state, rf)
            rt_eff = 'self' if rt == 'self' else effective_id(state, rt)
            if rf_eff == eff_from and rt_eff == eff_to:
                owners.append(r)
        if owners:
            wanted = payload.get('kind')
            latest = max(owners, key=lambda r: (r.get('_seq', 0), r.get('id', '')))
            if latest.get('kind') != wanted:
                raise AuthorityError(
                    'preset cannot overwrite owner-corrected relation for %s -> %s' % (frm, to))
            return ('skip', latest.get('event_id'))
    return None


# ---------------------------------------------------------------------------
# address.set
# ---------------------------------------------------------------------------

def validate_address_set(state, payload, writer, *args, **kwargs):
    layer = payload.get('layer')
    check_layer_writer(layer, writer)
    _require_str(payload, 'address_id')
    if payload.get('speaker') != 'self':
        raise ValidationError("address speaker must be 'self'")
    context = payload.get('context', 'default')
    if not isinstance(context, str) or not context.strip():
        raise ValidationError('context must be a non-empty string')
    addressee = _require_str(payload, 'addressee')
    _alive_person(state, addressee)
    direct = payload.get('direct')
    intro = payload.get('intro')
    clear_intro = payload.get('clear_intro', False)
    clear_direct = payload.get('clear_direct', False)
    if not isinstance(clear_intro, bool):
        raise ValidationError('clear_intro must be a boolean')
    if not isinstance(clear_direct, bool):
        raise ValidationError('clear_direct must be a boolean')
    for name, val in (('direct', direct), ('intro', intro)):
        if val is not None and (not isinstance(val, str) or not val.strip()):
            raise ValidationError('%s must be a non-empty string or None' % name)
    if direct is None and intro is None and not clear_intro and not clear_direct:
        raise ValidationError('address.set requires direct, intro, clear_intro or clear_direct')
    if clear_intro and intro is not None:
        raise ValidationError('address.set cannot set intro and clear_intro together')
    if clear_direct and direct is not None:
        raise ValidationError('address.set cannot set direct and clear_direct together')
    if 'formal' not in payload or not isinstance(payload.get('formal'), bool):
        raise ValidationError('formal must be a boolean')
    if layer == 'confirmed':
        skip_event_id = None
        has_write = False
        for which, val, clearing in (('direct', direct, clear_direct), ('intro', intro, clear_intro)):
            if val is None and not clearing:
                continue
            field = ADDRESS_LOCK_FIELDS[which]
            lock, lock_pid = effective_owner_lock(state, addressee, field)
            key = lock_key('person', lock_pid if lock_pid is not None else addressee, field)
            if lock is not None:
                if writer == 'preset':
                    if clearing:
                        if lock.get('value') is not None:
                            raise AuthorityError('preset cannot overwrite owner address correction for %s' % key)
                        if skip_event_id is None:
                            skip_event_id = lock.get('event_id')
                        continue
                    if val != lock.get('value'):
                        raise AuthorityError('preset cannot overwrite owner address correction for %s' % key)
                    if skip_event_id is None:
                        skip_event_id = lock.get('event_id')
                    continue
                # owner: allowed, refresh lock
                has_write = True
            else:
                has_write = True
        if writer == 'preset' and skip_event_id is not None and not has_write:
            return ('skip', skip_event_id)
    return None


# ---------------------------------------------------------------------------
# merges / splits / lifecycle
# ---------------------------------------------------------------------------

def _validate_merge_structure(state, source_ids, target_id):
    if not isinstance(source_ids, list) or not source_ids:
        raise ValidationError('source_ids must be a non-empty list')
    if not isinstance(target_id, str) or not target_id.strip() or target_id == 'self':
        raise ValidationError('target_id must be a non-self person id')
    if any((not isinstance(s, str) or not s.strip() or s == 'self') for s in source_ids):
        raise ValidationError('source_ids must contain person ids')
    if len(set(source_ids)) != len(source_ids):
        raise ValidationError('source_ids must be unique')
    if target_id in source_ids:
        raise ValidationError('target_id cannot be one of source_ids')
    tgt = state['persons'].get(target_id)
    if tgt is None or tgt.get('status') == 'deleted':
        raise NotFoundError('merge target %r does not exist or was deleted' % target_id)
    if tgt.get('status') != 'active':
        raise ValidationError('merge target %r must be active (is %r)' % (target_id, tgt.get('status')))
    for sid in source_ids:
        p = state['persons'].get(sid)
        if p is None or p.get('status') == 'deleted':
            raise NotFoundError('merge source %r does not exist or was deleted' % sid)
        if p.get('is_owner'):
            raise AuthorityError('the owner can never be merged away as a source')
        if p.get('status') != 'active':
            raise ValidationError('merge source %r must be active (is %r)' % (sid, p.get('status')))


def validate_merge_proposed(state, payload, writer, *args, **kwargs):
    if writer not in ('agent', 'self'):
        raise AuthorityError('%s cannot propose merges' % writer)
    pid = _require_str(payload, 'proposal_id')
    if pid in state.get('proposals', {}):
        raise ValidationError('proposal_id %r already exists' % pid)
    _validate_merge_structure(state, payload.get('source_ids'), payload.get('target_id'))
    return None


def validate_person_merged(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot merge persons; only owner can' % writer)
    mid = _require_str(payload, 'merge_id')
    if mid in state.get('merges', {}):
        raise ValidationError('merge_id %r already exists' % mid)
    _validate_merge_structure(state, payload.get('source_ids'), payload.get('target_id'))
    return None


def _find_merge(state, ref):
    merge = state.get('merges', {}).get(ref)
    if merge is None:
        for m in state.get('merges', {}).values():
            if m.get('event_id') == ref:
                merge = m
                break
    return merge


def validate_person_split(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot split a merge; only owner can' % writer)
    ref = _require_str(payload, 'merge_event_id')
    merge = _find_merge(state, ref)
    if merge is None:
        raise NotFoundError('merge %r not found' % (ref,))
    if merge.get('status') != 'active':
        raise ValidationError('merge %r is not active (already split)' % (ref,))
    return None


def validate_person_archived(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot archive persons; only owner can' % writer)
    pid = _require_str(payload, 'person_id')
    p = _alive_person(state, pid, allow=('active', 'archived', 'merged'))
    if p.get('status') != 'active':
        raise ValidationError('only an active person can be archived (status=%r)' % p.get('status'))
    return None


def validate_person_restored(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot restore persons; only owner can' % writer)
    pid = _require_str(payload, 'person_id')
    p = _alive_person(state, pid, allow=('active', 'archived', 'merged'))
    if p.get('status') != 'archived':
        raise ValidationError('only an archived person can be restored (status=%r)' % p.get('status'))
    return None


def validate_person_deleted(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot delete persons; only owner can' % writer)
    pid = _require_str(payload, 'person_id')
    p = _alive_person(state, pid, allow=('active', 'archived', 'merged'))
    return None


# ---------------------------------------------------------------------------
# proposal.decided
# ---------------------------------------------------------------------------

def validate_proposal_decided(state, payload, writer, *args, **kwargs):
    if writer != 'owner':
        raise AuthorityError('%s cannot decide proposals; only owner can' % writer)
    pid = _require_str(payload, 'proposal_id')
    decision = payload.get('decision')
    if decision not in ('accepted', 'rejected'):
        raise ValidationError("decision must be 'accepted' or 'rejected'")
    pp = state.get('proposals', {}).get(pid)
    if pp is None:
        raise NotFoundError('proposal %r not found' % pid)
    if pp.get('status') != 'pending':
        raise ValidationError('proposal %r is not pending (status=%r)' % (pid, pp.get('status')))
    kind = pp.get('kind')
    if kind == 'claim':
        st = pp.get('subject_type')
        sid = pp.get('subject_id')
        if st == 'person':
            _alive_person(state, sid)
    elif kind == 'relation':
        rel = pp.get('relation') or {}
        _validate_endpoint(state, rel.get('from'), 'from')
        _validate_endpoint(state, rel.get('to'), 'to')
    elif kind == 'merge':
        if decision == 'accepted':
            m = pp.get('merge') or {}
            tgt = m.get('target_id')
            cv = payload.get('corrected_value')
            if cv is not None:
                if not isinstance(cv, str) or not cv.strip():
                    raise ValidationError('corrected_value for a merge must be a person id string')
                tgt = cv
            _validate_merge_structure(state, m.get('source_ids'), tgt)
    elif kind == 'new_person':
        if decision == 'accepted':
            target_pid = pp.get('subject_id') or pp.get('id')
            if target_pid in state['persons']:
                raise ValidationError('person_id %r already exists' % target_pid)
            cv = payload.get('corrected_value')
            if cv is not None:
                if not isinstance(cv, str) or not cv.strip():
                    raise ValidationError('corrected_value for new_person must be a non-empty display name')
    else:
        raise ValidationError('unknown proposal kind %r' % (kind,))
    if kind == 'relation' and decision == 'accepted':
        cv = payload.get('corrected_value')
        if cv is not None:
            if isinstance(cv, str):
                if not cv.strip():
                    raise ValidationError('corrected_value kind must not be empty')
            elif isinstance(cv, dict):
                if not isinstance(cv.get('kind'), str) or not cv.get('kind').strip():
                    raise ValidationError('corrected_value for relation must contain kind')
            else:
                raise ValidationError('corrected_value for relation must be a string or {kind}')
    return None


# ---------------------------------------------------------------------------
# dispatch
# ---------------------------------------------------------------------------

_VALIDATORS = {
    'person.created': validate_person_created,
    'person.proposed': validate_person_proposed,
    'person.updated': validate_person_updated,
    'claim.recorded': validate_claim_recorded,
    'claim.retracted': validate_claim_retracted,
    'claim.staled': validate_claim_staled,
    'relation.asserted': validate_relation_asserted,
    'address.set': validate_address_set,
    'merge.proposed': validate_merge_proposed,
    'person.merged': validate_person_merged,
    'person.split': validate_person_split,
    'person.archived': validate_person_archived,
    'person.restored': validate_person_restored,
    'person.deleted': validate_person_deleted,
    'proposal.decided': validate_proposal_decided,
}

KNOWN_KINDS = frozenset(_VALIDATORS)


def validate_event(kind, payload, *, writer, state, basis='', evidence=None):
    validate_writer(writer)
    if not isinstance(kind, str) or kind not in _VALIDATORS:
        raise ValidationError('unknown event kind %r' % (kind,))
    if not isinstance(payload, dict):
        raise ValidationError('payload must be an object')
    return _VALIDATORS[kind](state, payload, writer, basis=basis, evidence=evidence)
