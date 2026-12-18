# -*- coding: utf-8 -*-
"""Address / owner resolution over the deterministic social snapshot.

Priority for direct address: owner confirmed (locked) > preset confirmed >
latest learned > neutral fallback.  Intro is only taken from a confirmed
address (owner > preset); it is never synthesised from kinship.
"""
from __future__ import annotations

import copy
import os

RELATION_ZH = {
    'family': '家人',
    'friend': '朋友',
    'colleague': '同事',
    'neighbor': '邻居',
    'classmate': '同学',
    'acquaintance': '认识的人',
    'partner': '伴侣',
    'other': '其他',
}

# Relation terms that can appear in an introduction.  The canonical Chinese
# labels are always authoritative; the extra terms are common kinship / role
# words that unambiguously express one of those relations.  They are used to
# detect stale introductions that contradict the current relation, never to
# invent a relation that is not in the ledger.
RELATION_WORDS = {
    'family': ('家人', '爸爸', '老爸', '父亲', '妈妈', '老妈', '母亲', '父母',
               '老婆', '妻子', '老公', '丈夫', '兄弟', '姐妹', '哥哥', '姐姐',
               '弟弟', '妹妹', '儿子', '女儿', '亲人', '家属'),
    'friend': ('朋友', '好友', '挚友', '闺蜜', '死党'),
    'colleague': ('同事', '上司', '领导', '下属'),
    'neighbor': ('邻居', '街坊'),
    'classmate': ('同学', '校友', '室友'),
    'acquaintance': ('认识的人', '熟人'),
    'partner': ('伴侣', '恋人', '男朋友', '女朋友', '对象'),
}


def _relation_terms_in(text):
    """Return the set of relation kinds explicitly mentioned in *text*."""
    if not isinstance(text, str) or not text:
        return set()
    terms = []
    for kind, words in RELATION_WORDS.items():
        for word in words:
            if word and word in text:
                terms.append((len(word), word, kind))
    # Match longer terms first and mask them so e.g. '男朋友' does not also
    # count as '朋友'.  '认识的人' likewise is not counted as anything else.
    terms.sort(key=lambda item: (-item[0], item[1]))
    remaining = text
    found = set()
    for _length, word, kind in terms:
        if word in remaining:
            found.add(kind)
            remaining = remaining.replace(word, '\u0000')
    return found


def _intro_is_consistent(intro, names, relation_kind, relation_cert):
    """An intro is only surfaced when it agrees with current resolved facts.

    The snapshot is consumed directly by both Python and Node prompt
    builders, so the filtering must happen here: a stale preset intro must
    never leak just because an owner corrected only the direct address or
    only the relation.
    """
    if not isinstance(intro, str) or not intro.strip():
        return False
    clean_names = [n for n in (names or []) if isinstance(n, str) and n.strip()]
    if clean_names and not any(n in intro for n in clean_names):
        return False
    mentioned = _relation_terms_in(intro)
    if relation_cert == 'confirmed' and relation_kind is not None:
        label = relation_zh(relation_kind) or str(relation_kind)
        if label not in intro:
            return False
        known = {k for k in mentioned if k in RELATION_ZH}
        if known and relation_kind not in known:
            return False
        if any(k != relation_kind for k in mentioned):
            return False
    elif relation_cert == 'learned' and relation_kind is not None:
        # A tentative relation must not be contradicted by a confirmed intro.
        known = {k for k in mentioned if k in RELATION_ZH}
        if known and relation_kind not in known:
            return False
    return True


def _intro_names(person, direct):
    """All currently effective names an introduction may legitimately use."""
    names = []

    def add(val):
        if isinstance(val, str) and val.strip() and val not in names:
            names.append(val)

    add(direct)
    if isinstance(person, dict):
        add(person.get('display_name'))
        for alias in person.get('aliases') or []:
            add(alias)
        cur = person.get('current') or {}
        fn = cur.get('formal_name') if isinstance(cur, dict) else None
        if isinstance(fn, dict) and fn.get('layer') == 'confirmed' and isinstance(fn.get('value'), str):
            add(fn.get('value'))
    return names


def relation_zh(kind):
    if kind is None:
        return None
    return RELATION_ZH.get(kind, kind)


def _latest_key(rec):
    seq = rec.get('seq')
    if not isinstance(seq, int) or isinstance(seq, bool):
        seq = 0
    return (seq, str(rec.get('id') or ''), str(rec.get('recorded_at') or ''))


def _effective_public(persons, pid):
    seen = set()
    cur = pid
    while isinstance(cur, str) and cur in persons and cur not in seen:
        seen.add(cur)
        p = persons[cur] or {}
        if p.get('status') == 'merged' and p.get('merged_into'):
            cur = p['merged_into']
            continue
        return cur
    return cur


def _pick_latest(records):
    if not records:
        return None
    return max(records, key=_latest_key)


def resolve_one(persons, relations, addresses, owner_id, *, speaker='self', addressee=None, context='default'):
    """Pure resolution for one (speaker, addressee, context) tuple."""
    persons = persons or {}
    relations = relations or {}
    addresses = addresses or {}
    neutral_text = '你' if (owner_id is not None and addressee == owner_id) else '对方'
    person = persons.get(addressee) if isinstance(addressee, str) else None

    # Never resolve through a tombstone.
    if person is not None and person.get('status') == 'deleted':
        person = None
    if person is not None and person.get('status') == 'merged':
        # Callers should normally pass the target; follow the merge just in case.
        target = _effective_public(persons, addressee)
        if target != addressee:
            return resolve_one(persons, relations, addresses, owner_id, speaker=speaker, addressee=target, context=context)

    def _active_addresses():
        out = []
        for a in addresses.values():
            if not isinstance(a, dict):
                continue
            if a.get('status') != 'active':
                continue
            if a.get('speaker') != speaker:
                continue
            if a.get('context', 'default') != context:
                continue
            addr_id = a.get('addressee')
            if addr_id not in persons:
                continue
            p = persons[addr_id] or {}
            if p.get('status') == 'deleted':
                continue
            if _effective_public(persons, addr_id) != addressee:
                continue
            out.append(a)
        return out

    def _pick_tier(records, *, allow_intro=False):
        """Return (value, certainty, source) for direct or intro fields.

        Direct and intro are independent fields.  For direct, only the latest
        confirmed record that explicitly touches the field (sets or clears
        it) governs; a legacy/partial record that omits direct does not erase
        an older confirmed direct.  For intro, the latest confirmed record in
        the tier still invalidates older intros when it omits the field
        (H-2: a direct-only correction must not resurrect stale intro text).
        """
        for tier, predicate in (
            ('owner', lambda a: a.get('layer') == 'confirmed' and a.get('writer') == 'owner'),
            ('preset', lambda a: a.get('layer') == 'confirmed' and a.get('writer') == 'preset'),
        ):
            tier_recs = [a for a in records if predicate(a)]
            if not tier_recs:
                continue
            if not allow_intro:
                touched = [a for a in tier_recs if a.get('clear_direct') or (
                    isinstance(a.get('direct'), str) and a.get('direct'))]
                if not touched:
                    continue
                pick = _pick_latest(touched)
                if pick.get('clear_direct'):
                    return None, 'none', 'none'
                return pick.get('direct'), 'confirmed', tier
            pick = _pick_latest(tier_recs)
            if pick.get('clear_intro'):
                return None, 'none', 'none'
            intro = pick.get('intro')
            if isinstance(intro, str) and intro:
                return intro, 'confirmed', tier
            return None, 'none', 'none'
        if allow_intro:
            return None, 'none', 'none'
        learned = [a for a in records if a.get('layer') == 'learned']
        if learned:
            pick = _pick_latest(learned)
            if pick.get('clear_direct'):
                return None, 'none', 'none'
            val = pick.get('direct')
            if isinstance(val, str) and val:
                return val, 'learned', 'learned'
            return None, 'none', 'none'
        return None, 'none', 'none'

    # --- direct address ----------------------------------------------------
    addr_records = _active_addresses()
    direct_text, direct_cert, direct_source = _pick_tier(addr_records, allow_intro=False)

    # --- intro address (confirmed only, owner > preset) ---------------------
    intro_text, intro_cert, intro_source = _pick_tier(addr_records, allow_intro=True)

    # --- relation -----------------------------------------------------------
    rel_recs = []
    for r in relations.values():
        if not isinstance(r, dict):
            continue
        if r.get('status') != 'active':
            continue
        if r.get('layer') not in ('confirmed', 'learned'):
            continue
        frm = r.get('from'); to = r.get('to')
        if frm != 'self' and frm not in persons:
            continue
        if to != 'self' and to not in persons:
            continue
        if frm in persons and (persons[frm] or {}).get('status') == 'deleted':
            continue
        if to in persons and (persons[to] or {}).get('status') == 'deleted':
            continue
        eff_from = 'self' if frm == 'self' else _effective_public(persons, frm)
        eff_to = 'self' if to == 'self' else _effective_public(persons, to)
        if eff_from == speaker and eff_to == addressee:
            rel_recs.append(r)
    rel_pick = _pick_latest([r for r in rel_recs if r.get('layer') == 'confirmed'])
    if rel_pick is None:
        rel_pick = _pick_latest([r for r in rel_recs if r.get('layer') == 'learned'])
    if rel_pick is not None:
        relation_kind = rel_pick.get('kind')
        relation_val = relation_zh(relation_kind)
        relation_cert = 'confirmed' if rel_pick.get('layer') == 'confirmed' else 'learned'
    else:
        relation_kind = None; relation_val = None; relation_cert = 'none'

    # Never emit a stale/incoherent introduction.  This is the single source
    # of truth for both Python and Node consumers of snapshot.resolved.
    effective_person = persons.get(addressee) if isinstance(addressee, str) else None
    if not isinstance(effective_person, dict):
        effective_person = person if isinstance(person, dict) else None
    intro_names = _intro_names(effective_person, direct_text)
    if intro_text is not None and not _intro_is_consistent(
            intro_text, intro_names, relation_kind, relation_cert):
        intro_text = None
        intro_cert = 'none'
        intro_source = 'none'

    neutral = direct_text is None
    text = direct_text if not neutral else neutral_text
    if direct_source != 'none':
        source = direct_source
    elif intro_source != 'none':
        source = intro_source
    else:
        source = 'none'
    return {
        'speaker': speaker,
        'addressee': addressee,
        'context': context,
        'direct': direct_text,
        'direct_certainty': direct_cert,
        'text': text,
        'intro': intro_text,
        'intro_certainty': intro_cert,
        'relation': relation_val,
        'relation_kind': relation_kind,
        'relation_certainty': relation_cert,
        'source': source,
        'neutral': neutral,
    }


def neutral_result(speaker='self', addressee=None, context='default', owner_id=None):
    text = '你' if (owner_id is not None and addressee == owner_id) else '对方'
    return {
        'speaker': speaker,
        'addressee': addressee,
        'context': context,
        'direct': None,
        'direct_certainty': 'none',
        'text': text,
        'intro': None,
        'intro_certainty': 'none',
        'relation': None,
        'relation_kind': None,
        'relation_certainty': 'none',
        'source': 'none',
        'neutral': True,
    }


def owner_fallback():
    # Exact minimal shape promised by the contract for a missing owner.
    return {'text': '你', 'direct_certainty': 'none', 'neutral': True, 'intro': None, 'relation': None}


def build_resolved(persons, relations, addresses, owner_id):
    resolved = {}
    for pid in sorted(persons or {}):
        p = persons.get(pid) or {}
        if p.get('status') not in ('active', 'archived'):
            continue
        resolved['self>' + pid] = resolve_one(
            persons, relations, addresses, owner_id,
            speaker='self', addressee=pid, context='default',
        )
    return resolved


# ---------------------------------------------------------------------------
# Public read helpers (never raise into prompt/template callers).
# ---------------------------------------------------------------------------

def _load_snapshot_if_any(data_root):
    """Return a fresh snapshot when the ledger has events, else None.

    Does not create directories/files when there is no ledger (unmigrated
    deployments degrade to neutral text).  A hand-edited or stale snapshot is
    healed from the ledger by read_snapshot().
    """
    from .ledger import SocialStore
    store = SocialStore(data_root)
    try:
        if not os.path.isfile(store.events_path) or os.path.getsize(store.events_path) <= 0:
            return None
    except OSError:
        return None
    try:
        snap = store.read_snapshot()
    except Exception:  # corrupt/unreadable ledger or snapshot: neutral fallback
        return None
    if not isinstance(snap, dict):
        return None
    return snap


def resolve_owner(data_root=None):
    """How Xiao Man addresses the owner.  Never raises; neutral '你' fallback."""
    snap = _load_snapshot_if_any(data_root)
    if not snap:
        return owner_fallback()
    owner_id = snap.get('owner_id')
    if not owner_id:
        return owner_fallback()
    entry = (snap.get('resolved') or {}).get('self>' + str(owner_id))
    if not isinstance(entry, dict):
        return owner_fallback()
    return copy.deepcopy(entry)


def resolve_address(data_root=None, *, speaker='self', addressee=None, context='default'):
    """Resolve how `speaker` addresses `addressee`.  Never raises.

    addressee=None resolves the owner.  Unknown addressees, missing snapshots
    and corrupt state return a neutral fallback ('你' for the owner, else '对方').
    """
    if addressee is None:
        return resolve_owner(data_root)
    snap = _load_snapshot_if_any(data_root)
    if not snap:
        return neutral_result(speaker=speaker, addressee=addressee, context=context)
    persons = snap.get('persons') or {}
    owner_id = snap.get('owner_id')
    resolved = snap.get('resolved') or {}
    key = '%s>%s' % (speaker, addressee)
    if speaker == 'self' and context == 'default' and isinstance(resolved.get(key), dict):
        return copy.deepcopy(resolved[key])
    # Merged source ids project to their surviving target.
    p = persons.get(addressee)
    if isinstance(p, dict) and p.get('status') == 'merged' and p.get('merged_into'):
        target = _effective_public(persons, addressee)
        if target != addressee:
            key2 = '%s>%s' % (speaker, target)
            if speaker == 'self' and context == 'default' and isinstance(resolved.get(key2), dict):
                return copy.deepcopy(resolved[key2])
            if target in persons and persons[target].get('status') in ('active', 'archived'):
                return resolve_one(persons, snap.get('relations') or {}, snap.get('addresses') or {}, owner_id,
                                   speaker=speaker, addressee=target, context=context)
    if not isinstance(p, dict) or p.get('status') == 'deleted':
        return neutral_result(speaker=speaker, addressee=addressee, context=context, owner_id=owner_id)
    if speaker != 'self' or context != 'default':
        return resolve_one(persons, snap.get('relations') or {}, snap.get('addresses') or {}, owner_id,
                           speaker=speaker, addressee=addressee, context=context)
    # Known person but somehow no precomputed entry: compute it, no fabrication.
    return resolve_one(persons, snap.get('relations') or {}, snap.get('addresses') or {}, owner_id,
                       speaker=speaker, addressee=addressee, context=context)
