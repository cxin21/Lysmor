# -*- coding: utf-8 -*-
"""Continuous autonomous maintenance for the social ledger.

This module never writes confirmed facts.  It extracts conservative new-person
candidates from recent memory/dialogue, lets Xiao Man record her own meetings
and soft impressions, ages out old soft learned observations, and proposes
suspected duplicate merges for the owner to decide.
"""
from __future__ import annotations

import argparse
import copy
import difflib
import hashlib
import json
import math
import re
import sys
import unicodedata
from datetime import datetime, timezone

from .authority import SOFT_FIELDS, AuthorityError, is_soft_field
from .errors import NotFoundError, SocialError, ValidationError
from .ledger import SocialStore, get_store


# ---------------------------------------------------------------------------
# time / value helpers
# ---------------------------------------------------------------------------

def _parse_iso(value):
    if isinstance(value, datetime):
        dt = value
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith('Z') or text.endswith('z'):
        text = text[:-1] + '+00:00'
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _to_iso(dt):
    return dt.astimezone(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _normalize_now(now):
    if now is None:
        return datetime.now(timezone.utc)
    dt = _parse_iso(now)
    if dt is None:
        raise ValidationError('now must be an ISO timestamp string or datetime')
    return dt


_MISSING = object()


def _safe_confidence(value, default=0.5):
    if isinstance(value, bool) or value is None:
        return default
    if isinstance(value, (int, float)) and math.isfinite(float(value)) and 0.0 <= float(value) <= 1.0:
        return float(value)
    return default


def _strict_confidence(value, name='confidence'):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError('%s must be a number in [0, 1]' % name)
    val = float(value)
    if not math.isfinite(val) or not (0.0 <= val <= 1.0):
        raise ValidationError('%s must be in [0, 1]' % name)
    return val


def _norm_label(value):
    if not isinstance(value, str):
        return ''
    text = unicodedata.normalize('NFKC', value).strip().casefold()
    return ''.join(ch for ch in text if not ch.isspace() and not unicodedata.category(ch).startswith('P'))


def _candidate_person_id(display_name):
    norm = _norm_label(display_name) or display_name.strip()
    return 'p_' + hashlib.sha256(norm.encode('utf-8')).hexdigest()[:12]


def _json_key(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False)


def _safe_error_text(exc, limit=120):
    """Return a short diagnostic label for an exception.

    Never echo long raw source/dialogue text or embedding vectors into
    summaries/state files: keep short messages, redact numeric vector lists,
    and omit oversized details entirely.
    """
    name = type(exc).__name__ or 'Error'
    try:
        raw = str(exc)
    except Exception:  # noqa: BLE001 - broken __str__ must not break diagnostics
        raw = ''
    msg = ' '.join(raw.split())
    if len(msg) > limit:
        msg = '<details omitted: %d chars>' % len(msg)
    else:
        msg = re.sub(
            r'\[\s*(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\s*,\s*){3,}[^\]]*\]',
            '[vector redacted]', msg)
        msg = re.sub(r'[A-Za-z0-9+/=]{64,}', '[token redacted]', msg)
    return ('%s: %s' % (name, msg)) if msg else name


# ---------------------------------------------------------------------------
# 1) rule extraction + proposal extraction
# ---------------------------------------------------------------------------

_RELATION_WORDS = (
    '好朋友', '朋友', '同学', '同事', '邻居',
    '妹妹', '姐姐', '弟弟', '哥哥',
    '表妹', '表姐', '表哥', '表弟',
    '姑姑', '阿姨', '叔叔', '舅舅', '爷爷', '奶奶', '外婆', '外公', '妈妈', '爸爸',
)

_ROLE_WORDS = (
    '姑姑', '阿姨', '叔叔', '舅舅', '爷爷', '奶奶', '外婆', '外公', '妈妈', '爸爸',
    '姐姐', '妹妹', '哥哥', '弟弟', '朋友', '同学', '同事', '邻居',
)

_NAME_STOP = frozenset({
    '我', '你', '他', '她', '它', '我们', '你们', '他们', '她们',
    '谁', '什么', '怎么', '为什么', '大家', '别人', '人家', '自己',
    '今天', '昨天', '明天', '现在', '刚才', '以前', '以后', '刚才', '最近',
    '说', '讲', '问', '叫', '让', '请', '帮', '去', '来', '在', '和', '也', '很',
    '不', '没', '要', '想', '给', '发', '打', '做', '买', '吃', '喝', '看', '听',
    '写', '读', '学', '是', '有', '会', '能', '可以', '应该', '可能', '好像', '大概',
    '估计', '猜', '也许', '已经', '正在', '一直', '真的', '这个', '那个', '这位', '那位',
})
_NAME_STOP_PREFIX = (
    '我', '你', '他', '她', '它', '说', '讲', '问', '让', '请', '帮', '去', '来', '在',
    '和', '也', '很', '不', '没', '要', '想', '给', '发', '打', '做', '买', '吃', '喝',
    '看', '听', '写', '读', '学', '今天', '昨天', '明天', '现在', '刚才', '以前', '以后',
    '一直', '真的', '好像', '可能', '应该', '会', '能', '可以', '这个', '那个', '这位', '那位',
    '昨', '今', '明', '刚', '才', '正', '已', '曾', '将', '再', '又', '还', '都', '只', '就',
    '其实', '比较', '非常', '特别', '喜欢', '讨厌', '觉得', '认为', '希望', '打算', '准备',
    '应该', '可以', '没有', '不会', '不是', '只是', '还是', '就是', '因为', '所以', '但是',
    '不过', '而且', '如果', '虽然', '然后', '接着', '后来', '马上', '立刻', '一起', '曾经',
    '忽然', '突然', '终于', '肯定', '一定', '似乎', '大概', '也许', '估计', '刚刚', '常常',
    '经常', '总是', '有点', '有些',
)

_NAME_CHARS = r'[\u4e00-\u9fffA-Za-z\u00b7]'
_RE_SELF_REL_NAMED = re.compile(
    r'^我(?:的)?(?P<rel>' + '|'.join(_RELATION_WORDS) + r')(?:叫做|名叫|名字叫|叫)(?P<name>' + _NAME_CHARS + r'{1,6})$'
)
_RE_SELF_REL_BARE = re.compile(
    r'^我(?:的)?(?P<rel>' + '|'.join(_RELATION_WORDS) + r')(?P<name>' + _NAME_CHARS + r'{2,3})$'
)
_RE_PRONOUN_NAMED = re.compile(r'^(?:他|她)(?:叫做|名叫|叫)(?P<name>' + _NAME_CHARS + r'{1,4})$')
_RE_THIS_ROLE = re.compile(r'^这(?:位)?是(?:我的)?(?P<role>' + '|'.join(_ROLE_WORDS) + r')$')
_RE_CLAUSE_SPLIT = re.compile(r'[。！？!?；;，,\n\r]+')


def _name_looks_safe(name, *, allow_role=False):
    if not isinstance(name, str):
        return False
    name = name.strip()
    if not name or not re.fullmatch(_NAME_CHARS + r'{1,8}', name):
        return False
    if name in _NAME_STOP:
        return False
    if not allow_role and name in _RELATION_WORDS:
        return False
    for prefix in _NAME_STOP_PREFIX:
        if name.startswith(prefix):
            return False
    return True


def _item_candidate(item_id, display_name, note, confidence=0.55):
    return {
        'kind': 'new_person',
        'display_name': display_name,
        'note': note,
        'provisional': True,
        'confidence': confidence,
        'basis': 'memory_extraction',
        'item_id': item_id,
    }


def rule_extract(items):
    """Conservative deterministic extraction from explicit sentence patterns.

    Only sentences that explicitly name a person in a restricted construction
    produce a candidate.  A bare mention or two names appearing together never
    does.  Identity/kinship is kept as an unconfirmed note, never a fact.
    """
    out = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        item_id = item.get('id')
        text = item.get('text')
        if item_id is None or not isinstance(text, str) or not text.strip():
            continue
        seen = set()
        for raw_clause in _RE_CLAUSE_SPLIT.split(text):
            clause = raw_clause.strip()
            if not clause or len(clause) > 60:
                continue
            m = _RE_SELF_REL_NAMED.match(clause)
            if m:
                rel = m.group('rel'); name = m.group('name')
                if _name_looks_safe(name):
                    note = '关系线索：%s（来自明确句式，仅候选，待确认）' % rel
                    key = (name, note)
                    if key not in seen:
                        seen.add(key)
                        out.append(_item_candidate(item_id, name, note, confidence=0.62))
                continue
            m = _RE_SELF_REL_BARE.match(clause)
            if m:
                rel = m.group('rel'); name = m.group('name')
                if _name_looks_safe(name):
                    note = '关系线索：%s（来自明确句式，仅候选，待确认）' % rel
                    key = (name, note)
                    if key not in seen:
                        seen.add(key)
                        out.append(_item_candidate(item_id, name, note, confidence=0.52))
                continue
            m = _RE_PRONOUN_NAMED.match(clause)
            if m:
                name = m.group('name')
                if _name_looks_safe(name):
                    note = '来自对话中指代（仅候选，身份待确认）'
                    key = (name, note)
                    if key not in seen:
                        seen.add(key)
                        out.append(_item_candidate(item_id, name, note, confidence=0.45))
                continue
            m = _RE_THIS_ROLE.match(clause)
            if m:
                role = m.group('role')
                note = '仅知道称呼：%s（关系/正式身份待确认）' % role
                key = (role, note)
                if key not in seen:
                    seen.add(key)
                    out.append(_item_candidate(item_id, role, note, confidence=0.5))
    return out


def _evidence_ids(evidence):
    ids = set()
    if not isinstance(evidence, (list, tuple)):
        return ids
    for e in evidence:
        if isinstance(e, dict):
            val = e.get('id', e.get('ref'))
            if val is not None:
                ids.add(str(val))
    return ids


def _proposal_evidence_ids(pp):
    return _evidence_ids(pp.get('evidence'))


def _proposal_relation_parts(pp):
    rel = pp.get('relation') if isinstance(pp.get('relation'), dict) else {}
    frm = rel.get('from', pp.get('from'))
    to = rel.get('to', pp.get('to'))
    kind = rel.get('kind', pp.get('kind_value'))
    if kind is None:
        val = pp.get('value')
        if isinstance(val, str):
            kind = val
    return frm, to, kind


def _resolve_subject(candidate, snap):
    persons = snap.get('persons') or {}
    sid = candidate.get('subject_id')
    if sid is not None:
        if not isinstance(sid, str) or sid not in persons:
            return None, 'unknown_subject_id'
        p = persons[sid]
        if p.get('status') == 'deleted':
            return None, 'deleted_subject'
        if p.get('status') == 'merged' and p.get('merged_into'):
            return p.get('merged_into'), None
        return sid, None
    name = candidate.get('subject_name') or candidate.get('person_name')
    if not isinstance(name, str) or not name.strip():
        return None, 'missing_subject'
    target_norm = _norm_label(name)
    matches = []
    for pid, p in sorted(persons.items()):
        if p.get('status') not in ('active', 'archived'):
            continue
        labels = [p.get('display_name')] + list(p.get('aliases') or [])
        if any(_norm_label(x) == target_norm and target_norm for x in labels):
            matches.append(pid)
    if not matches:
        return None, 'unknown_subject_name'
    if len(matches) > 1:
        return None, 'ambiguous_subject_name'
    return matches[0], None


def _resolve_endpoint(ref, snap):
    if ref is None:
        return None
    if isinstance(ref, dict):
        ref = ref.get('id') or ref.get('name') or ref.get('person_id')
    if not isinstance(ref, str) or not ref.strip():
        return None
    ref = ref.strip()
    if ref == 'self':
        return 'self'
    persons = snap.get('persons') or {}
    if ref in persons:
        p = persons[ref]
        if p.get('status') == 'deleted':
            return None
        if p.get('status') == 'merged' and p.get('merged_into'):
            return p.get('merged_into')
        return ref
    norm = _norm_label(ref)
    matches = []
    for pid, p in sorted(persons.items()):
        if p.get('status') not in ('active', 'archived'):
            continue
        labels = [p.get('display_name')] + list(p.get('aliases') or [])
        if any(_norm_label(x) == norm and norm for x in labels):
            matches.append(pid)
    if len(matches) == 1:
        return matches[0]
    return None


def _candidate_kind(cand):
    """Return (normalized proposal kind, raw kind token, used_action_flag)."""
    kind = cand.get('kind')
    action = cand.get('action')
    aliases = {
        'new_person': 'new_person', 'person': 'new_person', 'new_person_proposal': 'new_person',
        'person.created': 'new_person', 'person.proposed': 'new_person', 'person_created': 'new_person',
        'claim': 'claim', 'claim.recorded': 'claim', 'claim.proposed': 'claim', 'claim_recorded': 'claim',
        'relation': 'relation', 'relation.asserted': 'relation', 'relation.proposed': 'relation',
        'relation_asserted': 'relation',
        'merge': 'merge', 'merge.proposed': 'merge', 'merge_proposed': 'merge',
        'propose_merge': 'merge', 'person.merged': 'merge', 'merge_persons': 'merge',
    }
    if isinstance(kind, str):
        mapped = aliases.get(kind.strip().lower())
        if mapped:
            return mapped, kind.strip().lower(), False
    if isinstance(action, str):
        mapped = aliases.get(action.strip().lower())
        if mapped:
            return mapped, action.strip().lower(), True
    return None, str(kind), False


def extract_proposals(store, items, *, source='memory', extractor=None, now=None):
    """Extract proposals from recent memory/dialogue items via SocialStore proposed channel.

    Every extractor candidate is normalized: writer is always 'agent', layer is
    always 'proposed', and only evidence pointing at a supplied item id is kept.
    A malicious extractor asking for confirmed/learned writes, direct person
    creation or automatic merging is downgraded to a proposal or skipped.
    """
    if source not in ('memory', 'dialogue'):
        raise ValidationError("source must be 'memory' or 'dialogue'")
    now_dt = _normalize_now(now) if now is not None else None
    summary = {
        'ok': True, 'source': source, 'items': 0, 'candidates': 0,
        'created': [], 'duplicates': [], 'skipped': [], 'errors': [],
        'retryable_errors': [],
        'proposal_ids': [],
    }
    valid_items = []
    supplied_items = items if isinstance(items, (list, tuple)) else []
    for idx, it in enumerate(supplied_items):
        if not isinstance(it, dict):
            summary['skipped'].append({'index': idx, 'reason': 'item_not_object'})
            continue
        iid = it.get('id')
        text = it.get('text')
        if iid is None or (isinstance(iid, str) and not iid.strip()):
            summary['skipped'].append({'index': idx, 'reason': 'item_missing_id'})
            continue
        if not isinstance(text, str) or not text.strip():
            summary['skipped'].append({'index': idx, 'reason': 'item_missing_text'})
            continue
        valid_items.append({'id': str(iid), 'text': text, 'created_at': it.get('created_at')})
    summary['items'] = len(valid_items)
    if not valid_items:
        return summary
    try:
        raw = rule_extract(valid_items) if extractor is None else extractor(copy.deepcopy(valid_items))
    except Exception as exc:  # noqa: BLE001 - extractor failure must not corrupt the store
        summary['ok'] = False
        entry = {'stage': 'extractor', 'error': _safe_error_text(exc), 'retryable': True}
        summary['errors'].append(entry)
        summary['retryable_errors'].append(entry)
        return summary
    if not isinstance(raw, (list, tuple)):
        summary['ok'] = False
        summary['errors'].append({'stage': 'extractor', 'error': 'extractor must return a list'})
        return summary

    snap = store.read_snapshot()
    existing_proposals = list(snap.get('proposals') or [])
    persons = snap.get('persons') or {}
    known_name_ids = {}
    known_name_ids_norm = {}
    for pid, p in persons.items():
        if p.get('status') in ('deleted',):
            continue
        for label in [p.get('display_name')] + list(p.get('aliases') or []):
            norm = _norm_label(label)
            if norm:
                known_name_ids_norm.setdefault(norm, []).append((pid, p.get('status')))
    item_created = {it['id']: it.get('created_at') for it in valid_items}
    valid_item_ids = set(item_created)
    default_basis = 'memory_extraction' if source == 'memory' else 'inference'
    ev_type = 'memory' if source == 'memory' else 'message'
    at_arg = _to_iso(now_dt) if now_dt is not None else None
    base_revision = snap.get('revision') or 0
    seen_in_batch = set()

    def _candidate_evidence(cand, index):
        ids = []
        raw_iid = cand.get('item_id')
        if raw_iid is not None and str(raw_iid) in valid_item_ids:
            ids.append(str(raw_iid))
        if not ids:
            for eid in sorted(_evidence_ids(cand.get('evidence'))):
                if eid in valid_item_ids:
                    ids.append(eid)
        if not ids and len(valid_items) == 1:
            ids.append(valid_items[0]['id'])
        # Preserve order, dedupe.
        out = []
        for eid in ids:
            if eid not in out:
                out.append(eid)
        if not out:
            summary['skipped'].append({'index': index, 'reason': 'missing_item_evidence'})
            return None
        return [{'type': ev_type, 'id': eid} for eid in out]

    def _dup_of_existing(kind, key):
        for pp in existing_proposals:
            if pp.get('kind') != kind:
                continue
            if kind == 'new_person':
                if _norm_label(pp.get('display_name')) == key['name_norm']:
                    return pp
            elif kind == 'claim':
                if (pp.get('subject_type') == key['subject_type']
                        and pp.get('subject_id') == key['subject_id']
                        and pp.get('field') == key['field']
                        and _safe_json_equal(pp.get('value'), key['value'])
                        and (_proposal_evidence_ids(pp) & key['evidence_ids'])):
                    return pp
            elif kind == 'relation':
                frm, to, rkind = _proposal_relation_parts(pp)
                if (frm == key['from'] and to == key['to'] and rkind == key['relation_kind']
                        and (_proposal_evidence_ids(pp) & key['evidence_ids'])):
                    return pp
            elif kind == 'merge':
                m = pp.get('merge') or {}
                srcs = list(m.get('source_ids') or pp.get('source_ids') or [])
                tgt = m.get('target_id', pp.get('target_id'))
                if (frozenset(list(srcs) + [tgt]) == key['pair'] ):
                    return pp
        return None

    for index, cand in enumerate(raw):
        if not isinstance(cand, dict):
            summary['skipped'].append({'index': index, 'reason': 'candidate_not_object'})
            continue
        summary['candidates'] += 1
        kind, raw_kind, action_flag = _candidate_kind(cand)
        if kind is None:
            summary['skipped'].append({'index': index, 'reason': 'unknown_kind', 'kind': raw_kind})
            continue
        evidence = _candidate_evidence(cand, index)
        if evidence is None:
            continue
        ev_ids = {e['id'] for e in evidence}
        cand_basis = cand.get('basis')
        basis = cand_basis if cand_basis in ('memory_extraction', 'inference') else default_basis
        confidence = _safe_confidence(cand.get('confidence'), default=0.5)
        note = cand.get('note') if isinstance(cand.get('note'), str) else ''
        try:
            if kind == 'new_person':
                display_name = cand.get('display_name')
                if display_name is None:
                    display_name = cand.get('name')
                if not isinstance(display_name, str) or not display_name.strip():
                    summary['skipped'].append({'index': index, 'reason': 'missing_display_name'})
                    continue
                display_name = display_name.strip()
                name_norm = _norm_label(display_name)
                if not name_norm:
                    summary['skipped'].append({'index': index, 'reason': 'blank_display_name'})
                    continue
                pid = _candidate_person_id(display_name)
                candidate_pid = cand.get('person_id')
                if isinstance(candidate_pid, str) and candidate_pid.strip():
                    pid = candidate_pid.strip()
                key = {'name_norm': name_norm, 'evidence_ids': ev_ids}
                batch_key = (kind, name_norm, tuple(sorted(ev_ids)))
                if batch_key in seen_in_batch:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'duplicate_in_batch', 'display_name': display_name})
                    continue
                dup = _dup_of_existing('new_person', key)
                if dup is not None:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': dup.get('id'), 'display_name': display_name})
                    continue
                if pid in persons:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_person_id', 'person_id': pid})
                    continue
                existing_same = known_name_ids_norm.get(name_norm) or []
                if existing_same:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_person_name', 'person_ids': sorted({x[0] for x in existing_same}), 'display_name': display_name})
                    continue
                seen_in_batch.add(batch_key)
                ev = store.propose_person(
                    display_name, person_id=pid, note=note, source=source,
                    writer='agent', basis=basis, confidence=confidence,
                    evidence=evidence, actor='maintenance', at=at_arg,
                )
                if ev.get('seq', 0) <= base_revision:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': pid, 'display_name': display_name})
                    continue
                out = {'kind': 'new_person', 'proposal_id': pid, 'id': pid,
                       'display_name': display_name, 'event_id': ev.get('id'), 'seq': ev.get('seq')}
                summary['created'].append(out)
                summary['proposal_ids'].append(pid)
            elif kind == 'claim':
                subject_type = cand.get('subject_type') or ('person' if (cand.get('subject_id') or cand.get('subject_name') or cand.get('person_name')) else None)
                if subject_type == 'self':
                    summary['skipped'].append({'index': index, 'reason': 'agent_cannot_modify_self'})
                    continue
                if subject_type != 'person':
                    summary['skipped'].append({'index': index, 'reason': 'invalid_subject_type'})
                    continue
                sid, reason = _resolve_subject(cand, snap)
                if sid is None:
                    summary['skipped'].append({'index': index, 'reason': reason})
                    continue
                field = cand.get('field')
                if not isinstance(field, str) or not field.strip():
                    summary['skipped'].append({'index': index, 'reason': 'missing_claim_field'})
                    continue
                if 'value' not in cand:
                    summary['skipped'].append({'index': index, 'reason': 'missing_claim_value'})
                    continue
                value = cand.get('value')
                try:
                    _json_key(value)
                except (TypeError, ValueError):
                    summary['skipped'].append({'index': index, 'reason': 'non_json_value'})
                    continue
                key = {'subject_type': 'person', 'subject_id': sid, 'field': field,
                       'value': value, 'evidence_ids': ev_ids}
                batch_key = (kind, sid, field, _json_key(value), tuple(sorted(ev_ids)))
                if batch_key in seen_in_batch:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'duplicate_in_batch'})
                    continue
                dup = _dup_of_existing('claim', key)
                if dup is not None:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': dup.get('id')})
                    continue
                seen_in_batch.add(batch_key)
                ev = store.propose_claim('person', sid, field, copy.deepcopy(value),
                                         writer='agent', basis=basis, confidence=confidence,
                                         evidence=evidence, actor='maintenance')
                payload = ev.get('payload') or {}
                cid = payload.get('claim_id')
                if ev.get('seq', 0) <= base_revision:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': cid})
                    continue
                out = {'kind': 'claim', 'proposal_id': cid, 'id': cid,
                       'subject_type': 'person', 'subject_id': sid, 'field': field,
                       'value': copy.deepcopy(value), 'event_id': ev.get('id'), 'seq': ev.get('seq')}
                summary['created'].append(out)
                summary['proposal_ids'].append(cid)
            elif kind == 'relation':
                frm_raw = cand.get('from', cand.get('from_id', cand.get('from_name')))
                to_raw = cand.get('to', cand.get('to_id', cand.get('to_name')))
                frm = _resolve_endpoint(frm_raw, snap)
                to = _resolve_endpoint(to_raw, snap)
                if not frm or not to:
                    summary['skipped'].append({'index': index, 'reason': 'unresolved_relation_endpoint'})
                    continue
                rel_kind = None
                for k in ('relation_kind', 'rel_kind', 'relation_type', 'relation', 'kind_name'):
                    if isinstance(cand.get(k), str) and cand.get(k).strip():
                        rel_kind = cand.get(k).strip(); break
                if rel_kind is None and action_flag:
                    rk = cand.get('kind')
                    if isinstance(rk, str) and rk.strip() and rk.strip().lower() not in ('relation', 'relation.asserted', 'relation.proposed'):
                        rel_kind = rk.strip()
                if rel_kind is None:
                    val = cand.get('value')
                    if isinstance(val, str) and val.strip():
                        rel_kind = val.strip()
                if rel_kind is None:
                    summary['skipped'].append({'index': index, 'reason': 'missing_relation_kind'})
                    continue
                key = {'from': frm, 'to': to, 'relation_kind': rel_kind, 'evidence_ids': ev_ids}
                batch_key = (kind, frm, to, rel_kind, tuple(sorted(ev_ids)))
                if batch_key in seen_in_batch:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'duplicate_in_batch'})
                    continue
                dup = _dup_of_existing('relation', key)
                if dup is not None:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': dup.get('id')})
                    continue
                seen_in_batch.add(batch_key)
                ev = store.propose_relation(from_id=frm, to_id=to, kind=rel_kind,
                                            writer='agent', basis=basis, confidence=confidence,
                                            evidence=evidence)
                payload = ev.get('payload') or {}
                rid = payload.get('relation_id')
                if ev.get('seq', 0) <= base_revision:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': rid})
                    continue
                out = {'kind': 'relation', 'proposal_id': rid, 'id': rid,
                       'from': frm, 'to': to, 'relation_kind': rel_kind,
                       'event_id': ev.get('id'), 'seq': ev.get('seq')}
                summary['created'].append(out)
                summary['proposal_ids'].append(rid)
            elif kind == 'merge':
                source_ids = cand.get('source_ids')
                if source_ids is None and cand.get('source') is not None:
                    source_ids = cand.get('source')
                if isinstance(source_ids, str):
                    source_ids = [source_ids]
                if not isinstance(source_ids, (list, tuple)) or not source_ids:
                    summary['skipped'].append({'index': index, 'reason': 'invalid_merge_sources'})
                    continue
                target_id = cand.get('target_id', cand.get('target'))
                if not isinstance(target_id, str) or not target_id.strip():
                    summary['skipped'].append({'index': index, 'reason': 'missing_merge_target'})
                    continue
                source_ids = [str(x) for x in source_ids if isinstance(x, str) and x.strip()]
                if not source_ids or target_id in source_ids:
                    summary['skipped'].append({'index': index, 'reason': 'invalid_merge_sources'})
                    continue
                try:
                    pair = frozenset(source_ids + [target_id])
                except TypeError:
                    summary['skipped'].append({'index': index, 'reason': 'invalid_merge_sources'})
                    continue
                key = {'pair': pair, 'evidence_ids': ev_ids}
                batch_key = (kind, tuple(sorted(pair)))
                if batch_key in seen_in_batch:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'duplicate_in_batch'})
                    continue
                dup = _dup_of_existing('merge', key)
                if dup is not None:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': dup.get('id')})
                    continue
                seen_in_batch.add(batch_key)
                # Always only a pending merge PROPOSAL; never merge_persons().
                ev = store.append('merge.proposed', {
                    'proposal_id': None, 'source_ids': source_ids, 'target_id': target_id,
                }, writer='agent', basis=basis, confidence=confidence,
                    evidence=evidence, actor='maintenance')
                payload = ev.get('payload') or {}
                mpid = payload.get('proposal_id')
                if ev.get('seq', 0) <= base_revision:
                    summary['duplicates'].append({'index': index, 'kind': kind, 'reason': 'existing_proposal', 'proposal_id': mpid})
                    continue
                out = {'kind': 'merge', 'proposal_id': mpid, 'id': mpid,
                       'source_ids': source_ids, 'target_id': target_id,
                       'event_id': ev.get('id'), 'seq': ev.get('seq')}
                summary['created'].append(out)
                summary['proposal_ids'].append(mpid)
        except SocialError as exc:
            # Deterministic authority/validation/not-found rejection: skip this
            # candidate, record it, and keep the source eligible to advance.
            # (AuthorityError and ValidationError are SocialError subclasses.)
            try:
                errtext = _safe_error_text(exc)
            except Exception:  # noqa: BLE001
                errtext = type(exc).__name__
            summary['errors'].append({'index': index, 'kind': kind, 'error': errtext})
        except Exception as exc:  # noqa: BLE001 - storage/IO/system failure is retryable
            try:
                errtext = _safe_error_text(exc)
            except Exception:  # noqa: BLE001
                errtext = type(exc).__name__
            entry = {'index': index, 'kind': kind, 'error': errtext, 'retryable': True}
            summary['errors'].append(entry)
            summary['retryable_errors'].append(entry)
            # The source must not advance its cursor: the failed candidate
            # would otherwise be skipped forever. Already-created proposals in
            # this batch are deduplicated when the source is retried.
            summary['ok'] = False
    return summary


def _safe_json_equal(a, b):
    try:
        return _json_key(a) == _json_key(b)
    except (TypeError, ValueError):
        return a == b


# ---------------------------------------------------------------------------
# 2) Xiao Man's autonomous channel
# ---------------------------------------------------------------------------

_SAFE_BASES = ('direct_observation', 'told_by_other', 'hearsay', 'inference')
_DEFAULT_CONF = {
    'direct_observation': 0.8,
    'told_by_other': 0.55,
    'hearsay': 0.35,
    'inference': 0.3,
}


def _detect_basis(text):
    if any(k in text for k in ('听说', '据说', '据称', '听人说', '听别人说', '听朋友说', '听她说', '听他说', '转述', '据传')):
        return 'hearsay'
    if any(k in text for k in ('好像', '似乎', '可能', '大概', '也许', '或许', '猜', '估计', '应该', '感觉像', '不确定', '说不定')):
        return 'inference'
    if any(k in text for k in ('告诉我', '跟我说', '对我说', '和我说', '跟我说过', '告诉我过')):
        return 'told_by_other'
    return 'direct_observation'


def _derive_provisional_label(description):
    text = re.sub(r'\s+', ' ', description).strip()
    if not text:
        return '初识的人'
    return '初识·' + text[:12]


def _validate_self_claim_spec(spec, index, default_basis, default_conf, default_evidence):
    if not isinstance(spec, dict):
        raise ValidationError('claims[%d] must be an object' % index)
    if spec.get('writer') is not None and spec.get('writer') != 'self':
        raise AuthorityError('record_self_meeting only writes with writer=self')
    layer = spec.get('layer', 'learned')
    if layer != 'learned':
        raise AuthorityError('self cannot write %s claims; only learned soft observations are allowed' % layer)
    field = spec.get('field')
    if not isinstance(field, str) or not field.strip():
        raise ValidationError('claims[%d].field must be a non-empty string' % index)
    field = field.strip()
    if not is_soft_field(field):
        raise AuthorityError('self cannot write hard field %r as learned; propose it or let the owner decide' % field)
    if 'value' not in spec:
        raise ValidationError('claims[%d] requires a value' % index)
    value = spec.get('value')
    try:
        _json_key(value)
    except (TypeError, ValueError) as exc:
        raise ValidationError('claims[%d].value is not JSON-serializable: %s' % (index, exc))
    c_basis = spec.get('basis', default_basis)
    if not isinstance(c_basis, str) or not c_basis.strip():
        c_basis = default_basis
    c_conf = spec.get('confidence', default_conf)
    c_conf = _strict_confidence(c_conf, 'claims[%d].confidence' % index)
    c_evidence = spec.get('evidence', default_evidence)
    return {'field': field, 'value': copy.deepcopy(value), 'basis': c_basis,
            'confidence': c_conf, 'evidence': c_evidence}


def record_self_meeting(store, *, description, happened_at=None, evidence=None,
                        provisional_name=None, person_id=None, basis=None,
                        confidence=None, claims=None, impression=None,
                        shared_experience=None):
    """Record a meeting/acquaintance card and soft impressions via writer='self'."""
    if not isinstance(description, str) or not description.strip():
        raise ValidationError('description must be a non-empty string')
    description = description.strip()
    at_iso = None
    if happened_at is not None:
        dt = _parse_iso(happened_at)
        if dt is None:
            raise ValidationError('happened_at must be an ISO timestamp string or datetime')
        at_iso = _to_iso(dt)
    detected = _detect_basis(description)
    if basis is None:
        basis = detected
    else:
        if not isinstance(basis, str) or basis not in _SAFE_BASES:
            raise ValidationError('basis must be one of %s' % (_SAFE_BASES,))
        if detected in ('hearsay', 'inference') and basis in ('direct_observation', 'told_by_other'):
            basis = detected
    conf = _DEFAULT_CONF[basis] if confidence is None else _strict_confidence(confidence)
    if evidence is None:
        evid = [{'type': 'life_event', 'note': description[:200]}]
    else:
        if not isinstance(evidence, (list, tuple, str)):
            raise ValidationError('evidence must be a list')
        evid = copy.deepcopy(list(evidence) if not isinstance(evidence, str) else [evidence])
    # Build claim list without mutating the caller's list.
    claim_specs = []
    if claims is not None:
        if not isinstance(claims, list):
            raise ValidationError('claims must be a list')
        claim_specs.extend(copy.deepcopy(claims))
    if impression is not None:
        claim_specs.append({'field': 'impression', 'value': impression})
    if shared_experience is not None:
        claim_specs.append({'field': 'shared_experience', 'value': shared_experience})
    if not any(isinstance(s, dict) and s.get('field') == 'impression' for s in claim_specs):
        claim_specs.insert(0, {'field': 'impression', 'value': description})
    normalized_claims = [
        _validate_self_claim_spec(spec, i, basis, conf, evid)
        for i, spec in enumerate(claim_specs)
    ]

    snap = store.read_snapshot()
    persons = snap.get('persons') or {}
    created_person = False
    if person_id is not None:
        if not isinstance(person_id, str) or not person_id.strip() or person_id.strip() == 'self':
            raise ValidationError('person_id must be a non-empty person id')
        person_id = person_id.strip()
        existing = persons.get(person_id)
        if existing is not None:
            if existing.get('status') == 'deleted':
                raise NotFoundError('person %r was deleted' % person_id)
            if existing.get('status') == 'merged' and existing.get('merged_into'):
                person_id = existing.get('merged_into')
                existing = persons.get(person_id) or existing
            display_name = existing.get('display_name') or _derive_provisional_label(description)
        else:
            display_name = (provisional_name.strip() if isinstance(provisional_name, str) and provisional_name.strip()
                            else _derive_provisional_label(description))
            ev = store.append('person.created', {
                'person_id': person_id, 'display_name': display_name,
                'provisional': True, 'is_owner': False,
            }, writer='self', basis=basis, confidence=conf, evidence=evid, at=at_iso)
            created_person = True
            person_event = ev
    else:
        if isinstance(provisional_name, str) and provisional_name.strip():
            display_name = provisional_name.strip()
        else:
            display_name = _derive_provisional_label(description)
        ev = store.append('person.created', {
            'person_id': None, 'display_name': display_name,
            'provisional': True, 'is_owner': False,
        }, writer='self', basis=basis, confidence=conf, evidence=evid, at=at_iso)
        created_person = True
        person_id = (ev.get('payload') or {}).get('person_id')
        person_event = ev
    if not created_person:
        person_event = None
        display_name = (persons.get(person_id) or {}).get('display_name') or display_name

    claim_results = []
    for spec in normalized_claims:
        ev = store.append('claim.recorded', {
            'claim_id': None, 'subject_type': 'person', 'subject_id': person_id,
            'field': spec['field'], 'value': spec['value'], 'layer': 'learned',
        }, writer='self', basis=spec['basis'], confidence=spec['confidence'],
            evidence=spec['evidence'], at=at_iso)
        payload = ev.get('payload') or {}
        claim_results.append({
            'claim_id': payload.get('claim_id'), 'event_id': ev.get('id'),
            'field': spec['field'], 'value': copy.deepcopy(spec['value']),
            'layer': 'learned', 'basis': spec['basis'], 'confidence': spec['confidence'],
            'recorded_at': ev.get('recorded_at'),
        })
    result = {
        'ok': True, 'person_id': person_id, 'display_name': display_name,
        'provisional': True, 'created_person': created_person,
        'basis': basis, 'confidence': conf, 'evidence': evid,
        'claims': claim_results, 'event_ids': [r['event_id'] for r in claim_results],
    }
    if person_event is not None:
        result['card_event_id'] = person_event.get('id')
        result['event_ids'].insert(0, person_event.get('id'))
        result['evidence'] = copy.deepcopy(person_event.get('evidence') or evid)
    return result


def update_impression(store, person_id, *, field, value, basis, confidence, evidence=None, writer='self'):
    """Update a soft learned observation; hard/unknown fields are refused."""
    if not isinstance(person_id, str) or not person_id.strip():
        raise ValidationError('person_id must be a non-empty string')
    if not isinstance(field, str) or not field.strip():
        raise ValidationError('field must be a non-empty string')
    if not is_soft_field(field):
        raise AuthorityError('field %r is hard/unknown; only soft learned fields are allowed here; use propose_claim for hard fields' % field)
    # Core enforces writer/layer authority as well (agent cannot write learned).
    return store.record_claim('person', person_id, field, value, layer='learned',
                              writer=writer, basis=basis, confidence=confidence,
                              evidence=evidence)


# ---------------------------------------------------------------------------
# 3) decay / stale soft learned claims
# ---------------------------------------------------------------------------

def decay_and_stale(store, *, now=None, max_age_days=30, dry_run=False):
    """Mark only aged soft learned claims stale; never touch confirmed/locked/relations."""
    now_dt = _normalize_now(now)
    if isinstance(max_age_days, bool) or not isinstance(max_age_days, (int, float)) or not math.isfinite(float(max_age_days)) or float(max_age_days) < 0:
        raise ValidationError('max_age_days must be a non-negative number')
    max_age_days = float(max_age_days)
    snap_before = store.read_snapshot()
    locks = snap_before.get('locks') or {}
    scanned = 0
    skipped = {'confirmed': 0, 'locked': 0, 'non_soft': 0, 'not_learned': 0, 'not_active': 0, 'fresh': 0}
    candidates = []
    staled = []
    staled_ids = []
    errors = []
    seen_claims = set()
    now_iso = _to_iso(now_dt)
    person_soft_state = {}
    for pid, person in sorted((snap_before.get('persons') or {}).items()):
        if person.get('status') == 'deleted':
            continue
        claims_by_field = person.get('claims') or {}
        for field in sorted(claims_by_field):
            for claim in claims_by_field.get(field) or []:
                cid = claim.get('id')
                if cid in seen_claims:
                    continue
                seen_claims.add(cid)
                scanned += 1
                layer = claim.get('layer')
                status = claim.get('status')
                if layer == 'confirmed':
                    skipped['confirmed'] += 1
                    continue
                if layer != 'learned':
                    skipped['not_learned'] += 1
                    continue
                if status != 'active':
                    skipped['not_active'] += 1
                    continue
                if not is_soft_field(field):
                    skipped['non_soft'] += 1
                    continue
                lock_keys = ['%s:%s:%s' % (claim.get('subject_type'), claim.get('subject_id'), field),
                             'person:%s:%s' % (pid, field)]
                if claim.get('locked') or any(k in locks for k in lock_keys):
                    skipped['locked'] += 1
                    continue
                recorded = _parse_iso(claim.get('recorded_at'))
                age_days = ((now_dt - recorded).total_seconds() / 86400.0) if recorded is not None else None
                has_evidence = bool(claim.get('evidence'))
                if age_days is not None:
                    if age_days > max_age_days:
                        reason = ('soft_claim_older_than_%gd_without_refresh' % max_age_days) if not has_evidence else ('soft_claim_older_than_%gd' % max_age_days)
                    else:
                        skipped['fresh'] += 1
                        person_soft_state.setdefault(pid, {'fresh': 0, 'aging': 0})['fresh'] += 1
                        continue
                elif not has_evidence:
                    reason = 'soft_claim_without_timestamp_or_evidence'
                else:
                    skipped['fresh'] += 1
                    person_soft_state.setdefault(pid, {'fresh': 0, 'aging': 0})['fresh'] += 1
                    continue
                item = {
                    'claim_id': cid,
                    'subject_type': claim.get('subject_type'),
                    'subject_id': claim.get('subject_id'),
                    'field': field,
                    'age_days': round(age_days, 3) if age_days is not None else None,
                    'reason': reason,
                    'recorded_at': claim.get('recorded_at'),
                }
                candidates.append(item)
                if dry_run:
                    continue
                try:
                    ev = store.append('claim.staled', {'claim_id': cid, 'reason': reason},
                                      writer='agent', basis='age_decay', at=now_iso)
                    staled.append(dict(item, event_id=ev.get('id'), action='staled'))
                    staled_ids.append(cid)
                    person_soft_state.setdefault(pid, {'fresh': 0, 'aging': 0})['aging'] += 1
                except SocialError as exc:
                    errors.append({'claim_id': cid, 'error': _safe_error_text(exc)})
    dormant_candidates = []
    for pid, person in sorted((snap_before.get('persons') or {}).items()):
        if person.get('status') != 'active' or person.get('is_owner'):
            continue
        state = person_soft_state.get(pid)
        if state and state.get('aging', 0) > 0 and state.get('fresh', 0) == 0:
            dormant_candidates.append({
                'person_id': pid, 'suggested_field': 'dormant_hint', 'suggested_value': True,
                'channel': 'proposed_or_self',
                'reason': 'all active learned soft observations aged out or are aging',
            })
    return {
        'ok': not errors, 'now': now_iso, 'max_age_days': max_age_days,
        'dry_run': bool(dry_run), 'scanned': scanned,
        'candidates': candidates, 'would_stale': candidates,
        'staled': staled, 'staled_count': len(staled), 'staled_ids': staled_ids,
        'skipped': skipped, 'dormant_candidates': dormant_candidates,
        'errors': errors,
    }


# ---------------------------------------------------------------------------
# 4) deterministic merge suggestions (proposal only, never auto-merge)
# ---------------------------------------------------------------------------

def _labels_for_person(person):
    labels = []
    seen = set()
    def add(label):
        if not isinstance(label, str):
            return
        norm = _norm_label(label)
        if norm and norm not in seen:
            seen.add(norm); labels.append(norm)
        if person.get('provisional') and norm.startswith('初识') and len(norm) > 2:
            suffix = norm[2:]
            if suffix and suffix not in seen:
                seen.add(suffix); labels.append(suffix)
    add(person.get('display_name'))
    for alias in person.get('aliases') or []:
        add(alias)
    return labels


def suggest_merges(store):
    """Deterministically propose merges for duplicate names / aliases / provisional labels.

    Returns the current suggestion list (including existing proposals with
    created=False); repeated runs do not append duplicate merge proposals and
    never merge persons automatically."""
    snap = store.read_snapshot()
    persons = snap.get('persons') or {}
    candidates = []
    for pid, p in sorted(persons.items()):
        if p.get('status') != 'active' or p.get('is_owner'):
            continue
        labels = _labels_for_person(p)
        if not labels:
            continue
        candidates.append((pid, p, labels))
    existing_by_pair = {}
    for pp in snap.get('proposals') or []:
        if pp.get('kind') != 'merge':
            continue
        m = pp.get('merge') or {}
        srcs = list(m.get('source_ids') or pp.get('source_ids') or [])
        tgt = m.get('target_id', pp.get('target_id'))
        if not srcs or not isinstance(tgt, str):
            continue
        pair = frozenset(list(srcs) + [tgt])
        existing_by_pair.setdefault(pair, []).append(pp)

    raw_pairs = []
    for i in range(len(candidates)):
        pid_a, p_a, labels_a = candidates[i]
        for j in range(i + 1, len(candidates)):
            pid_b, p_b, labels_b = candidates[j]
            reason = None
            exact = sorted((set(labels_a) & set(labels_b)))
            if any(len(x) >= 2 for x in exact):
                reason = 'same_name_or_alias'
            elif p_a.get('provisional') or p_b.get('provisional'):
                da = _norm_label(p_a.get('display_name'))
                db = _norm_label(p_b.get('display_name'))
                if len(da) >= 3 and len(db) >= 3:
                    if da in db or db in da:
                        reason = 'similar_provisional_label'
                    else:
                        ratio = difflib.SequenceMatcher(None, da, db).ratio()
                        if ratio >= 0.78:
                            reason = 'similar_provisional_label'
            if reason:
                raw_pairs.append((pid_a, p_a, pid_b, p_b, reason))

    results = []
    for pid_a, p_a, pid_b, p_b, reason in raw_pairs:
        def key(pid, p):
            return (0 if not p.get('provisional') else 1,
                    -len(p.get('claims') or {}),
                    -len(p.get('aliases') or []),
                    pid)
        ordered = sorted([(pid_a, p_a), (pid_b, p_b)], key=lambda x: key(*x))
        target_id = ordered[0][0]
        source_id = ordered[1][0]
        pair = frozenset([source_id, target_id])
        existing = existing_by_pair.get(pair) or []
        if existing:
            chosen = next((x for x in existing if x.get('status') == 'pending'), existing[-1])
            results.append({
                'kind': 'merge', 'proposal_id': chosen.get('id'),
                'source_ids': [source_id], 'target_id': target_id,
                'status': chosen.get('status'), 'created': False, 'reason': reason,
            })
            continue
        ev = store.propose_merge([source_id], target_id, writer='agent',
                                 basis='duplicate_suspected:%s' % reason)
        payload = ev.get('payload') or {}
        mpid = payload.get('proposal_id')
        results.append({
            'kind': 'merge', 'proposal_id': mpid,
            'source_ids': [source_id], 'target_id': target_id,
            'status': 'pending', 'created': True, 'reason': reason,
            'event_id': ev.get('id'),
        })
        existing_by_pair.setdefault(pair, []).append({
            'id': mpid, 'kind': 'merge', 'status': 'pending',
            'merge': {'source_ids': [source_id], 'target_id': target_id},
        })
    results.sort(key=lambda x: (x.get('target_id') or '', x.get('source_ids') or [], x.get('proposal_id') or ''))
    return results


# ---------------------------------------------------------------------------
# 5) orchestration
# ---------------------------------------------------------------------------

def _combine_extract_summaries(entries):
    combined = {
        'ok': True, 'source': 'combined', 'items': 0, 'candidates': 0,
        'created': [], 'duplicates': [], 'skipped': [], 'errors': [],
        'retryable_errors': [],
        'proposal_ids': [],
    }
    for _src, summary in entries:
        if not isinstance(summary, dict):
            combined['ok'] = False
            continue
        if not summary.get('ok', True):
            combined['ok'] = False
        for key in ('items', 'candidates'):
            val = summary.get(key)
            if isinstance(val, int) and not isinstance(val, bool) and val > 0:
                combined[key] += val
        for key in ('created', 'duplicates', 'skipped', 'errors', 'retryable_errors', 'proposal_ids'):
            val = summary.get(key)
            if isinstance(val, list):
                combined[key].extend(copy.deepcopy(val))
    if combined['retryable_errors']:
        combined['ok'] = False
    return combined


def run_maintenance(data_root=None, *, items=None, items_by_source=None, now=None,
                    extractor=None, extractors=None, source=None):
    """Run extraction (when items are given), merge suggestions and decay.

    Supports both the legacy single `items` argument and per-source
    `items_by_source={'memory': [...], 'dialogue': [...]}` with optional
    `extractors` mapping. Each step is isolated: a failure in one step/source
    is recorded in errors and the others still run. No confirmed fact is ever
    created here."""
    result = {
        'ok': True, 'data_root': None, 'now': None,
        'extract': None, 'extracts': {}, 'suggest_merges': [], 'merges': [],
        'decay': None, 'errors': [],
    }
    try:
        store = get_store(data_root)
    except Exception as exc:  # noqa: BLE001
        result['ok'] = False
        result['errors'].append({'step': 'store', 'error': '%s: %s' % (type(exc).__name__, exc)})
        return result
    result['data_root'] = store.data_root
    try:
        result['now'] = _to_iso(_normalize_now(now))
    except Exception:
        result['now'] = None

    tasks = []
    if items is not None:
        legacy_source = source if isinstance(source, str) and source else 'memory'
        tasks.append((legacy_source, items, extractor))
    if items_by_source is not None:
        if not isinstance(items_by_source, dict):
            result['ok'] = False
            result['errors'].append({'step': 'extract', 'error': 'items_by_source must be a dict'})
        else:
            for src, src_items in items_by_source.items():
                if not src_items:
                    continue
                if extractors:
                    try:
                        src_extractor = extractors.get(src)
                    except Exception:  # noqa: BLE001
                        src_extractor = extractor
                else:
                    src_extractor = extractor
                tasks.append((src, src_items, src_extractor))

    extract_entries = []
    for src, src_items, src_extractor in tasks:
        try:
            summary = extract_proposals(store, src_items, source=src,
                                        extractor=src_extractor, now=now)
        except Exception as exc:  # noqa: BLE001
            errmsg = _safe_error_text(exc)
            err_entry = {'stage': 'extract', 'error': errmsg, 'retryable': True}
            summary = {
                'ok': False, 'source': src, 'items': 0, 'candidates': 0,
                'created': [], 'duplicates': [], 'skipped': [],
                'errors': [err_entry],
                'retryable_errors': [err_entry],
                'proposal_ids': [],
            }
            result['ok'] = False
            result['errors'].append({'step': 'extract', 'source': src, 'error': errmsg,
                                     'retryable': True})
        else:
            if isinstance(summary, dict) and (not summary.get('ok', True)
                                              or summary.get('retryable_errors')):
                result['ok'] = False
                raw_errors = summary.get('errors')
                if isinstance(raw_errors, list) and raw_errors:
                    first = raw_errors[0]
                    errtext = first.get('error') if isinstance(first, dict) else str(first)
                else:
                    errtext = 'extract failed'
                result['errors'].append({'step': 'extract', 'source': src,
                                         'error': str(errtext)[:200],
                                         'retryable': True})
        result['extracts'][src] = summary
        extract_entries.append((src, summary))

    if extract_entries:
        if len(extract_entries) == 1:
            result['extract'] = extract_entries[0][1]
        else:
            result['extract'] = _combine_extract_summaries(extract_entries)

    try:
        merges = suggest_merges(store)
        result['suggest_merges'] = merges
        result['merges'] = merges
    except Exception as exc:  # noqa: BLE001
        result['ok'] = False
        result['errors'].append({'step': 'suggest_merges', 'error': '%s: %s' % (type(exc).__name__, exc)})
    try:
        decay_summary = decay_and_stale(store, now=now)
        result['decay'] = decay_summary
        if isinstance(decay_summary, dict) and not decay_summary.get('ok', True):
            result['ok'] = False
    except Exception as exc:  # noqa: BLE001
        result['ok'] = False
        result['errors'].append({'step': 'decay', 'error': '%s: %s' % (type(exc).__name__, exc)})
    return result


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def _load_items_file(path):
    with open(path, encoding='utf-8-sig') as f:
        data = json.load(f)
    if isinstance(data, dict):
        data = data.get('items')
    if not isinstance(data, list):
        raise ValidationError('items file must contain a JSON list (or {"items": [...]})')
    return data


def main(argv=None):
    parser = argparse.ArgumentParser(prog='python -m social.maintenance',
                                     description='Social ledger maintenance / proposal extraction')
    parser.add_argument('command', choices=['run', 'extract', 'decay', 'suggest-merges'])
    parser.add_argument('--data-root', default=None)
    parser.add_argument('--items-file', default=None)
    parser.add_argument('--source', choices=['memory', 'dialogue'], default='memory')
    parser.add_argument('--now', default=None)
    parser.add_argument('--max-age-days', type=float, default=30)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    try:
        items = _load_items_file(args.items_file) if args.items_file else None
        store = get_store(args.data_root)
        if args.command == 'run':
            output = run_maintenance(args.data_root, items=items, now=args.now, source=args.source)
        elif args.command == 'extract':
            output = extract_proposals(store, items or [], source=args.source, now=args.now)
        elif args.command == 'decay':
            output = decay_and_stale(store, now=args.now, max_age_days=args.max_age_days,
                                     dry_run=args.dry_run)
        else:
            output = suggest_merges(store)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({'ok': False, 'error': '%s: %s' % (type(exc).__name__, exc)},
                         ensure_ascii=False))
        return 1
    print(json.dumps(output, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
