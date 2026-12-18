# -*- coding: utf-8 -*-
"""Fresh-seed helpers for the single social ledger and self-only persona files.

This module is the seed-specific seam between `runtime/fish_seed.py` and the
social ledger core (`social.SocialStore`).  It keeps two concerns separate:

* the persona files (`identity.txt`, `identity_anchor.txt`) only describe
  "who she is" (self identity, personality, boundaries);
* owner identity, the relation and address conventions live exclusively in
  `<data_root>/state/social/` as initial `preset` facts.

Legacy persona files remain read-only inputs for `sanitize_legacy_persona_files`;
that helper never writes unless the caller explicitly passes `apply=True`.
"""
from __future__ import annotations

import copy
import math
import os
import re
import sys
import time

try:  # imported as `social.seed_defaults` (tests / runtime add lifekernel to sys.path)
    from .ledger import SocialStore
except Exception:  # pragma: no cover - fallback for direct flat imports
    _LK = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    if _LK not in sys.path:
        sys.path.insert(0, _LK)
    from social.ledger import SocialStore  # type: ignore


DEFAULT_OWNER_NAME = '何晨'
DEFAULT_RELATION_KIND = 'family'
DEFAULT_RELATION_ZH = '家人'
DEFAULT_OWNER_DIRECT = '主人'
DEFAULT_INTRO = '这是何晨，我的家人'
LEGACY_OWNER_NAMES = ('阿澈',)
DEFAULT_SELF_PERSONA = '小满是一个有独立自我与清晰边界的女孩，认真生活，也认真对待自己的感受和选择。'

METRIC_KEYS = ('trust', 'affection', 'dependence', 'loneliness')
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

# Aliases are intentionally limited to the contract's relation kinds.  We do
# not infer a brand-new relation category from free text; unknown text falls
# back to the documented default (family) instead of inventing one.
_RELATION_ALIASES = {
    # family
    'family': 'family', '家人': 'family', '家人关系': 'family', '亲人': 'family',
    '亲人关系': 'family', '家庭': 'family', '亲属': 'family', '亲属关系': 'family',
    '父女': 'family', '父女关系': 'family', '母女': 'family', '母女关系': 'family',
    '父子': 'family', '父子关系': 'family', '母子': 'family', '母子关系': 'family',
    '夫妻': 'family', '夫妻关系': 'family', '女儿': 'family', '儿子': 'family',
    '爸爸': 'family', '妈妈': 'family', '父亲': 'family', '母亲': 'family',
    '老爸': 'family', '老妈': 'family', '爹地': 'family', '妈咪': 'family',
    '爹': 'family', '娘': 'family',
    '姐姐': 'family', '妹妹': 'family', '哥哥': 'family', '弟弟': 'family',
    '爷爷': 'family', '奶奶': 'family', '外公': 'family', '外婆': 'family',
    'family_member': 'family',
    # friend
    'friend': 'friend', '朋友': 'friend', '好友': 'friend', '闺蜜': 'friend',
    '知己': 'friend', '挚友': 'friend', '陪伴伙伴': 'friend', '伙伴': 'friend',
    # colleague / neighbor / classmate / acquaintance
    'colleague': 'colleague', '同事': 'colleague', '搭档': 'colleague',
    'neighbor': 'neighbor', 'neighbour': 'neighbor', '邻居': 'neighbor', '邻里': 'neighbor',
    'classmate': 'classmate', '同学': 'classmate', '校友': 'classmate',
    'acquaintance': 'acquaintance', '认识的人': 'acquaintance', '熟人': 'acquaintance',
    '相识': 'acquaintance',
    # partner
    'partner': 'partner', '伴侣': 'partner', '恋人': 'partner', '爱人': 'partner',
    '情侣': 'partner', '对象': 'partner', '另一半': 'partner', '男朋友': 'partner',
    '女朋友': 'partner', '老公': 'partner', '老婆': 'partner',
    '丈夫': 'partner', '妻子': 'partner',
    # other
    'other': 'other', '其他': 'other', '其它': 'other',
}

_RELATION_TERMS = sorted(_RELATION_ALIASES.keys(), key=len, reverse=True)
_RELATION_TERMS_PAT = '(?:' + '|'.join(re.escape(t) for t in _RELATION_TERMS) + ')'

# Kinship / relation / form-of-address words.  These are never inferred as a
# person's name or as a direct-address nickname from legacy prose ("叫阿澈爸爸"
# means the owner is called 爸爸, not that the owner is named 爸爸).  Explicit
# seed fields such as owner_address='爸爸' remain authoritative and are not
# filtered here; this table only guards text inference and cleans residual
# coordinate alias clauses.
_ADDRESS_ALIAS_TERMS = frozenset((
    '爸爸', '老爸', '爹', '爹地', '阿爸', '老爹', '父亲',
    '妈妈', '老妈', '娘', '妈咪', '阿妈', '老娘', '母亲',
    '父母', '爸妈', '爹妈', '爹娘', '双亲', '家长',
    '爷爷', '奶奶', '外公', '外婆', '姥姥', '姥爷', '祖父', '祖母',
    '哥哥', '姐姐', '弟弟', '妹妹', '兄长', '儿子', '女儿', '孩子',
    '老公', '老婆', '丈夫', '妻子', '爱人', '伴侣', '恋人', '情侣', '对象',
    '另一半', '男朋友', '女朋友', '主人', '用户', '家人', '亲人', '朋友',
    '好友', '闺蜜', '同事', '邻居', '同学', '熟人', '宝贝', '宝宝',
))
_ALL_ALIAS_TERMS = sorted(set(_ADDRESS_ALIAS_TERMS) | set(_RELATION_ALIASES),
                          key=len, reverse=True)
_ALIAS_TOKEN_PAT = '(?:' + '|'.join(re.escape(t) for t in _ALL_ALIAS_TERMS) + ')'
_ALIAS_FULL_RE = re.compile(
    r'^' + _ALIAS_TOKEN_PAT +
    r'(?:(?:或者|或是|或|还是|以及|还有|和|与|及|[、/，,\s])*' + _ALIAS_TOKEN_PAT + r')*$'
)
_ALIAS_CONTINUATION_RE = re.compile(
    r'^(?:或者|或是|或|也叫作|也叫做|也叫|又称作|又称|又叫作|又叫|也称|'
    r'也可以叫做|也可以叫|也可以称呼|也可以称作|也可叫做|也可叫|'
    r'平时也会叫|平时会叫|平时也叫|平时叫|平常会叫|平常叫|'
    r'称呼|称作|叫作|叫做|喊作|喊|称|唤|叫|别名|昵称|小名|外号)'
)
_RELATION_CONTINUATION_RE = re.compile(
    r'^(?:也|还|更|同样|同时|又)?(?:是|为|算|属于)\s*(?:她|小满|自己|我)?\s*的\s*'
)

_QUOTE_OPEN = '[「『“"\'‘`]'
_QUOTE_CLOSE = '[」』”"\'’`]'
_QUOTED = _QUOTE_OPEN + r'([^」』”"\'’`\n]{1,24})' + _QUOTE_CLOSE
# Text inference stops at punctuation/separators (including the Chinese
# enumeration comma and slash).  Connectors and alias tokens are rejected in
# _bound_inferred_candidate/_looks_like_relation_or_address_word below.
_PLAIN = r'([^\s，,。；;、/／！？!?：:」』”"\'’`]{1,24})'
_NAME_VALID_RE = re.compile(r'^[^\s]{1,24}$')
_INFERRED_STOP_PUNCT_RE = re.compile(r'[\s，,。；;！!？?、/／|｜：:」』”"\'’`]')
_INFERRED_CONNECTOR_RE = re.compile(
    r'(?:或者|或是|还是|还有|以及|平时|平常|也叫|又叫|或称|或|和|与|及|也|又)'
)


def _as_text(value):
    return value if isinstance(value, str) else ''


def _clean_phrase(value):
    s = _as_text(value).strip()
    s = s.strip('「」『』“”"\'‘’` ')
    s = re.sub(r'[，,。；;！？!?\s]+$', '', s)
    return s.strip()


def _bound_inferred_candidate(value):
    """Bound a candidate pulled from free text before it can become a fact.

    Punctuation/enumeration separators end the candidate, and so do address
    conjunctions (或者/或/和/及/还有/以及/平时/也/又).  This keeps multi-alias
    prose such as "老爸、老爹或者爸爸" from being treated as one direct address.
    """
    s = _clean_phrase(value)
    if not s:
        return ''
    s = _INFERRED_STOP_PUNCT_RE.split(s, 1)[0]
    s = _strip_quotes(s)
    m = _INFERRED_CONNECTOR_RE.search(s)
    if m:
        s = s[:m.start()]
    return _strip_quotes(s).strip()


def _has_address_or_relation_token(value):
    s = _clean_phrase(value)
    if not s:
        return False
    if s in _ADDRESS_ALIAS_TERMS or s in _RELATION_ALIASES:
        return True
    if any(t in s for t in _ALL_ALIAS_TERMS):
        return True
    return bool(_relation_kind_from_value(s))


def _to_unit_float(value):
    if isinstance(value, bool):
        return None
    try:
        x = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(x):
        return None
    return max(0.0, min(1.0, x))


def level_for_score(score):
    """Mirror fish_seed._level so relationship.json and the ledger agree."""
    levels = ['生疏', '熟悉', '亲近', '日常相处', '黏在一起']
    return levels[min(len(levels) - 1, max(0, int(score * len(levels))))]


def _default_facts():
    return {
        'owner_name': DEFAULT_OWNER_NAME,
        'owner_relation_kind': DEFAULT_RELATION_KIND,
        'owner_relation_zh': DEFAULT_RELATION_ZH,
        'owner_direct_address': DEFAULT_OWNER_DIRECT,
        'intro': DEFAULT_INTRO,
        'relationship_metrics': {},
    }


def _clean_name_capture(candidate):
    name = _bound_inferred_candidate(candidate)
    if not name or not _NAME_VALID_RE.match(name):
        return ''
    if _INFERRED_STOP_PUNCT_RE.search(name) or _INFERRED_CONNECTOR_RE.search(name):
        return ''
    if _looks_like_relation_or_address_word(name):
        return ''
    # These are sentence fragments rather than a stable person name.
    if name[0] in ('她', '他', '它', '我', '你', '叫', '是', '为', '的'):
        return ''
    if name in ('小满', '用户', '主人', '自己', '别人'):
        return ''
    # "用户是朋友关系" / "和用户是家人关系" are relation statements, not names.
    if '关系' in name or any(t in name for t in _RELATION_TERMS if len(t) >= 2):
        return ''
    if len(name) > 16:
        return ''
    return name


def _looks_like_relation_or_address_word(value):
    """True when a text-inferred token is a kinship/relation/address word."""
    s = _clean_phrase(value)
    if not s:
        return False
    # Reject forms like "家人关系" / "父女关系" captured as a whole, and
    # long alias chains ("老爸、老爹或者爸爸") regardless of length.  Explicit
    # seed fields such as owner_address='爸爸' never pass through this check.
    return _has_address_or_relation_token(s)


def _extract_name_from_text(text):
    if not text:
        return ''
    patterns = [
        r'叫用户\s*(?:为|作)?\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:称呼|喊|称|唤)用户\s*(?:为|作|做)?\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:管|把)\s*用户\s*(?:叫做|叫|称为|称作|喊作|喊为)\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:用户|主人)\s*(?:的)?(?:名字|真名|姓名)\s*(?:叫做|叫|是|为|名为|名叫)\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:用户|主人)\s*(?:叫做|叫|是|为|名为|名叫)\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:管|把)\s*(?:用户|主人)\s*(?:叫做|叫|称为|称作|喊作|喊为)\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
    ]
    for pat in patterns:
        for m in re.finditer(pat, text):
            for g in m.groups():
                if not g:
                    continue
                cand = _clean_name_capture(g)
                if cand:
                    return cand
    # Relation phrases also carry the owner's name: "是阿澈的家人".
    rel_words = r'(?:家人|亲人|朋友|好友|闺蜜|同事|邻居|同学|熟人|认识的人|伴侣|恋人|爱人|情侣|对象|另一半|爸爸|妈妈|女儿|儿子|主人)'
    rel_name_chars = r'[^\s，,。.；;、/／！？!?：:的是为和与跟同在有着或及也又]'
    rel_patterns = [
        r'(?:是|为)\s*(' + rel_name_chars + r'{1,8})\s*的\s*' + rel_words,
        r'(?:和|与|跟|同)\s*(' + rel_name_chars + r'{1,8})\s*(?:是|为|之间是)?\s*' + rel_words,
    ]
    for pat in rel_patterns:
        for m in re.finditer(pat, text):
            cand = _clean_name_capture(m.group(1))
            if cand:
                return cand
    return ''


def _extract_direct_from_text(text, owner_name):
    if not text:
        return ''
    owner = _clean_phrase(owner_name) or DEFAULT_OWNER_NAME
    ref_tokens = []
    for tok in (owner, '用户', '主人'):
        if tok and tok not in ref_tokens:
            ref_tokens.append(tok)
    ref_tokens.sort(key=len, reverse=True)
    oref = '(?:' + '|'.join(re.escape(t) for t in ref_tokens) + ')'
    patterns = [
        r'(?:叫|称呼|喊|称|唤|称作|叫作|叫做)\s*' + oref + r'\s*(?:为|作|做)?\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:管|把)\s*' + oref + r'\s*(?:叫做|叫|称为|称作|喊作|喊为)\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        oref + r'\s*(?:的)?(?:直接)?(?:称呼|称谓|叫法)\s*(?:是|为|[:：])?\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
        r'(?:称呼|叫法|称谓)\s*(?:是|为|[:：])\s*(?:' + _QUOTED + '|' + _PLAIN + ')',
    ]
    for pat in patterns:
        for m in re.finditer(pat, text):
            for g in m.groups():
                if not g:
                    continue
                cand = _bound_inferred_candidate(g)
                if (cand and len(cand) <= 24
                        and not _INFERRED_STOP_PUNCT_RE.search(cand)
                        and not _INFERRED_CONNECTOR_RE.search(cand)
                        and not _looks_like_relation_or_address_word(cand)):
                    return cand
    return ''


def _relation_kind_from_value(value):
    if isinstance(value, dict):
        for key in ('kind', 'owner_relation_kind', 'relation_kind'):
            v = value.get(key)
            if isinstance(v, str) and v.strip().lower() in RELATION_ZH:
                return v.strip().lower()
        for key in ('zh', 'owner_relation_zh', 'label', 'value', 'text'):
            v = value.get(key)
            if isinstance(v, str) and v.strip():
                kind = _relation_kind_from_value(v)
                if kind:
                    return kind
        return ''
    if not isinstance(value, str):
        return ''
    raw = value.strip()
    if not raw:
        return ''
    low = raw.lower()
    if low in RELATION_ZH:
        return low
    # Strip explicit negations before scanning so "不是恋爱关系" never becomes partner.
    cleaned = re.sub(r'(?:而不是|而非|不是|并非|不属于)\s*[^，,。；;！？!?\n]*', '', raw)
    cleaned = cleaned.strip()
    if not cleaned:
        return ''
    low2 = cleaned.lower()
    if low2 in _RELATION_ALIASES:
        return _RELATION_ALIASES[low2]
    for term in _RELATION_TERMS:
        if term.lower() in low2:
            return _RELATION_ALIASES[term]
    return ''


def _extract_relation_from_text(text, owner_name):
    if not text:
        return ''
    owner = _clean_phrase(owner_name) or DEFAULT_OWNER_NAME
    ref_tokens = []
    for tok in (owner, '用户', '主人'):
        if tok and tok not in ref_tokens:
            ref_tokens.append(tok)
    ref_tokens.sort(key=len, reverse=True)
    oref = '(?:' + '|'.join(re.escape(t) for t in ref_tokens) + ')'
    term_pat = _RELATION_TERMS_PAT
    # Ignore negated relation clauses ("不是恋爱关系").
    cleaned = re.sub(r'(?:而不是|而非|不是|并非|不属于)\s*[^，,。；;！？!?\n]*', '', text)
    patterns = [
        r'(?:是|为|作为)\s*' + oref + r'\s*的\s*(?P<t>' + term_pat + r')',
        oref + r'\s*(?:是|为)\s*(?:她|小满|自己|我)?[^，,。；;！？!?\n]{0,8}?(?P<t>' + term_pat + r')',
        r'(?:和|与|跟|同)\s*' + oref + r'\s*(?:是|为|属于|之间是|之间)?\s*[^，,。；;！？!?\n]{0,8}?(?P<t>' + term_pat + r')',
        r'(?:关系|身份|角色)\s*(?:是|为|[:：])?\s*(?:' + oref + r'\s*的)?\s*(?P<t>' + term_pat + r')',
        r'(?:我们|两人|彼此|双方)\s*(?:是|为|属于)?\s*[^，,。；;！？!?\n]{0,8}?(?P<t>' + term_pat + r')',
    ]
    best = None
    for pat in patterns:
        for m in re.finditer(pat, cleaned, re.IGNORECASE):
            term = m.group('t')
            kind = _relation_kind_from_value(term)
            if kind:
                pos = m.start('t')
                if best is None or pos < best[0]:
                    best = (pos, kind)
    return best[1] if best else ''


def _parse_metrics(seed):
    rel = seed.get('relationship') if isinstance(seed, dict) else None
    if not isinstance(rel, dict):
        return {}
    out = {}
    for key in METRIC_KEYS:
        if key in rel:
            val = _to_unit_float(rel.get(key))
            if val is not None:
                out[key] = val
    level = rel.get('level')
    if isinstance(level, str) and level.strip():
        out['level'] = level.strip()
    elif all(k in out for k in ('trust', 'affection', 'dependence')):
        out['level'] = level_for_score((out['trust'] + out['affection'] + out['dependence']) / 3.0)
    return out


def _explicit_name(seed):
    for key in ('owner_name', 'owner_display_name', 'owner_real_name', 'user_name', 'master_name'):
        val = _as_text(seed.get(key)).strip()
        if val:
            return _clean_phrase(val)
    return ''


def _explicit_relation(seed):
    for key in ('owner_relation', 'owner_relation_kind', 'owner_relation_zh', 'user_relation',
                'relation_kind', 'relation'):
        if key in seed:
            kind = _relation_kind_from_value(seed.get(key))
            if kind:
                return kind
    # Some generators may put free text in "relationship"; numeric metric dicts yield '' here.
    if isinstance(seed.get('relationship'), (str, dict)):
        kind = _relation_kind_from_value(seed.get('relationship'))
        if kind:
            return kind
    return ''


def _explicit_address(seed):
    direct = ''
    intro = ''
    for key in ('owner_address', 'user_address', 'owner_direct_address', 'direct_address',
                'owner_call', 'call_owner', 'address'):
        val = seed.get(key)
        if isinstance(val, str) and val.strip():
            direct = _clean_phrase(val)
            break
        if isinstance(val, dict):
            for dk in ('direct', 'text', 'address', 'value'):
                if isinstance(val.get(dk), str) and val.get(dk).strip():
                    direct = _clean_phrase(val.get(dk))
                    break
            if isinstance(val.get('intro'), str) and val.get('intro').strip():
                intro = _clean_phrase(val.get('intro'))
            if direct:
                break
    for key in ('owner_intro', 'owner_introduction', 'intro'):
        val = seed.get(key)
        if isinstance(val, str) and val.strip():
            intro = _clean_phrase(val)
            break
    return direct, intro


def parse_seed_social_facts(seed):
    """Parse initial owner/relation/address facts from a (possibly legacy) seed.

    Explicit optional fields win over text patterns; text patterns are read
    from `identity_anchor` then `identity_text`.  Any parse failure falls back
    to the documented defaults (何晨 / 家人 / 主人 / 这是何晨，我的家人) and never
    invents another relation.
    """
    facts = _default_facts()
    if not isinstance(seed, dict):
        return facts
    anchor = _as_text(seed.get('identity_anchor'))
    identity = _as_text(seed.get('identity_text'))
    texts = [anchor, identity]

    owner_name = _explicit_name(seed)
    if not owner_name:
        for txt in texts:
            owner_name = _extract_name_from_text(txt)
            if owner_name:
                break
    owner_name = owner_name or DEFAULT_OWNER_NAME

    relation_kind = _explicit_relation(seed)
    if not relation_kind:
        for txt in texts:
            relation_kind = _extract_relation_from_text(txt, owner_name)
            if relation_kind:
                break
    relation_kind = relation_kind if relation_kind in RELATION_ZH else DEFAULT_RELATION_KIND
    relation_zh = RELATION_ZH[relation_kind]

    direct, intro = _explicit_address(seed)
    if not direct:
        for txt in texts:
            direct = _extract_direct_from_text(txt, owner_name)
            if direct:
                break
    if not direct:
        direct = DEFAULT_OWNER_DIRECT if owner_name == DEFAULT_OWNER_NAME else owner_name
    if not intro:
        intro = '这是%s，我的%s' % (owner_name, relation_zh)

    return {
        'owner_name': owner_name,
        'owner_relation_kind': relation_kind,
        'owner_relation_zh': relation_zh,
        'owner_direct_address': direct,
        'intro': intro,
        'relationship_metrics': _parse_metrics(seed),
    }


# ---------------------------------------------------------------------------
# Persona sanitising (self-only text)
# ---------------------------------------------------------------------------

_REL_WORDS_FOR_DROP = r'(?:家人|亲人|朋友|好友|闺蜜|同事|邻居|同学|熟人|认识的人|伴侣|恋人|爱人|情侣|对象|另一半|父亲|母亲|爸爸|妈妈|老爸|老妈|爹地|妈咪|爹|娘|老公|老婆|丈夫|妻子|男朋友|女朋友|女儿|儿子|姐姐|妹妹|哥哥|弟弟|老师|学生|主人|陪伴伙伴|伙伴|恋爱关系|恋爱|情侣关系|爱情|恋情|婚姻|血缘关系|亲属关系|亲子关系|家庭关系|关系)'


def _build_owner_ref(owner_name, direct):
    tokens = []
    for tok in (owner_name, direct, *LEGACY_OWNER_NAMES, '用户', '主人'):
        t = _clean_phrase(tok)
        if not t or t in tokens:
            continue
        if t in ('你', '我', '她', '他', '它', '自己', '别人', '大家'):
            continue
        tokens.append(t)
    tokens.sort(key=len, reverse=True)
    parts = []
    for t in tokens:
        esc = re.escape(t)
        if t == '主人':
            esc += '(?!公)'
        parts.append(esc)
    if not parts:
        parts = [re.escape(DEFAULT_OWNER_NAME)] + [re.escape(x) for x in LEGACY_OWNER_NAMES] + [re.escape('用户')]
    return r'(?<![A-Za-z0-9_])(?:' + '|'.join(parts) + r')(?![A-Za-z0-9_])'


def _drop_patterns(owner_ref):
    rel = _REL_WORDS_FOR_DROP
    raw = [
        # relation assertions
        r'(?:是|为|作为)\s*' + owner_ref + r'\s*的\s*' + rel,
        owner_ref + r'\s*(?:是|为)\s*(?:她|小满|自己|我)?[^，。；;！？!?\n]{0,10}?' + rel,
        r'(?:她|小满|自己)?\s*(?:和|与|跟|同)\s*' + owner_ref + r'\s*(?:是|为|属于|之间是|之间)?\s*[^，。；;！？!?\n]{0,10}?' + rel,
        r'(?:她|小满|自己)?\s*(?:和|与|跟|同)\s*' + owner_ref + r'\s*(?:的)?关系',
        r'(?:两人|二人|彼此|双方|我们)\s*(?:是|为|属于)?\s*[^，。；;！？!?\n]{0,10}?' + rel,
        r'(?:不是|并非|而非|不属于|算不上|不算)\s*[^，。；;！？!?\n]{0,10}?(?:' + r'恋爱|情侣|男女|父女|母女|父子|母子|夫妻|婚姻|血缘|亲属|亲人|家人|朋友|同事|邻居|同学|伴侣|恋人|爱情|恋情' + r')\s*关系?',
        r'(?:不是|并非|而非)\s*[^，。；;！？!?\n]{0,6}?关系',
        r'(?:她|小满|自己)?\s*(?:和|与|跟|同)\s*' + owner_ref + r'\s*(?:一起生活|住在一起|共同生活|生活在一起|相依为命)',
        # owner identity / name
        owner_ref + r'\s*(?:是|为)\s*(?:她|小满|自己)?\s*的?\s*(?:主人|用户)',
        r'(?:她的|小满的)\s*(?:主人|用户)',
        owner_ref + r'\s*(?:的名字)?\s*(?:叫做|叫|名为|名叫|是|为)\s*(?!她|他|它|小满|自己|我|你)[^，。；;！？!?\n]{0,20}',
        owner_ref + r'\s*(?:的)?(?:身份|名字|真名|姓名)\s*(?:是|叫|为|[:：])?',
        r'(?:用户|主人)\s*(?:的)?(?:名字|真名|姓名|身份)\s*(?:是|叫|为|[:：])',
        # address conventions
        r'(?:她|小满|自己)?\s*(?:平时|总是|习惯|喜欢|一直|会|都|也|还|常常|经常|通常)?\s*(?:叫|称呼|喊|称|唤|称作|叫作|叫做|管)\s*' + owner_ref,
        r'(?:管|把)\s*' + owner_ref + r'\s*(?:叫做|叫|称为|称作|喊作|喊为)',
        owner_ref + r'\s*(?:的)?(?:直接)?(?:称呼|称谓|叫法)\s*(?:是|为|[:：])?',
        r'(?:称呼|叫法|称谓)\s*(?:是|为|[:：])',
        r'(?:她|小满)?\s*(?:的)?(?:主人|用户)\s*(?:是|叫|叫做|名为|名叫)\s*' + owner_ref,
        owner_ref + r'\s*(?:的)?(?:称呼|称谓|叫法)',
    ]
    return [re.compile(p, re.IGNORECASE) for p in raw]


def _generalize_clause(clause, owner_ref):
    s = clause
    kin = (r'(?:爸爸|老爸|爹地|阿爸|老爹|父亲|妈妈|老妈|妈咪|阿妈|母亲|父母|爸妈|爹妈|爹娘|'
           r'双亲|爷爷|奶奶|外公|外婆|姥姥|姥爷|老公|老婆|丈夫|妻子|爱人|主人|用户)')
    ref = r'(?:' + owner_ref + r'|' + kin + r')'
    s = re.sub(ref + r'\s*(?:的)?\s*隐私', '别人的隐私', s)
    s = re.sub(ref + r'\s*(的)?\s*(情绪|心情|感受|想法|状态|变化|需要|健康|安全|边界|底线|秘密|喜好|习惯|生活)',
               lambda m: '在意的人' + (m.group(1) or '') + m.group(2), s)
    s = re.sub(r'(尊重|在意|关心|照顾|考虑|体谅|理解|保护|不编造|不泄露|不侵犯|不替)\s*' + kin,
               r'\1别人', s)
    s = re.sub(owner_ref, '别人', s)
    return s


def _strip_quotes(text):
    return text.strip().strip('「」『』“”"\'‘’` ')


def _normalize_alias_fragment(clause):
    """Peel leading conjunctions/call verbs/quotes off a short alias clause."""
    s = _strip_quotes(clause)
    prev = None
    while s and s != prev:
        prev = s
        s = re.sub(
            r'^(?:或者|或是|或|以及|还有|和|与|及|还是|同时|另外|也|又|她|小满|平时|平常|常常|经常|总是|习惯|一直|会|都|还|可以|是|为)\s*',
            '', s)
        s = re.sub(
            r'^(?:叫做|叫作|叫|称呼|称作|喊作|喊|称|唤)(?:我|她|他)?(?:为|作|做|是)?\s*',
            '', s)
        s = _strip_quotes(s)
    return s


def _is_address_alias_clause(clause, owner_ref=None):
    """True for bare address/kinship fragments such as "或者老爸" / "爸爸、老妈"."""
    s = _strip_quotes(clause.strip('，,；;。！？!?…、/／ '))
    if not s:
        return False
    if _ALIAS_FULL_RE.match(s):
        return True
    normalized = _normalize_alias_fragment(s)
    if normalized and _ALIAS_FULL_RE.match(normalized):
        return True
    if owner_ref:
        without_owner = _normalize_alias_fragment(re.sub(owner_ref, ' ', normalized))
        if without_owner and _ALIAS_FULL_RE.match(without_owner):
            return True
    # Alias-definition fragments: "爸爸是她对我的称呼" / "老爸是他的昵称".
    residual = s
    if owner_ref:
        residual = re.sub(owner_ref, ' ', residual)
    residual = re.sub(r'(?:称呼|称谓|叫法|别名|昵称|外号|小名|爱称|直接|平时|平常|一般|通常)', ' ', residual)
    residual = re.sub(
        r'(?:对|给|把|管|被|她|他|我|自己|小满|主人|对方|的|是|为|叫做|叫作|叫|称为|称作|喊作|喊|称|唤|也|又|都|还|会|了|吧|啊|呀|嘛|呢)',
        ' ', residual)
    residual = re.sub(r'[，,；;。！？!?…、/／\s]+', ' ', residual).strip()
    if residual and _ALIAS_FULL_RE.match(residual.replace(' ', '')):
        return True
    return False


def _starts_alias_continuation(clause):
    return bool(_ALIAS_CONTINUATION_RE.match(clause.strip()))


def _is_relation_continuation(clause):
    s = clause.strip()
    if not _RELATION_CONTINUATION_RE.match(s):
        return False
    return ('关系' in s) or any(t in s for t in _ADDRESS_ALIAS_TERMS)


def _sanitize_line(line, drop_patterns, owner_ref, state=None):
    line = line.strip()
    if state is None:
        state = {}
    dropped_prev = bool(state.get('dropped'))
    if not line:
        state['dropped'] = dropped_prev
        return ''
    m = re.search(r'[。！？!?…]+\s*$', line)
    terminal = m.group(0).strip() if m else ''
    parts = re.split(r'([，,；;。！？!?…、/／]+)', line)
    kept = []
    n = len(parts)
    for i in range(0, n, 2):
        clause = parts[i].strip()
        sep = parts[i + 1] if i + 1 < n else ''
        if not clause:
            continue
        is_drop = any(p.search(clause) for p in drop_patterns)
        if not is_drop:
            if _is_address_alias_clause(clause, owner_ref):
                is_drop = True
            elif dropped_prev and _starts_alias_continuation(clause):
                is_drop = True
            elif dropped_prev and _is_relation_continuation(clause):
                is_drop = True
        if is_drop:
            # A comma/semicolon/newline continues the same sentence; a
            # terminal mark ends it (bare alias fragments are still caught
            # independently by _is_address_alias_clause above).
            dropped_prev = False if re.search(r'[。！？!?…]', sep) else True
            continue
        dropped_prev = False
        clause = _generalize_clause(clause, owner_ref).strip()
        if clause:
            kept.append((clause, sep))
    state['dropped'] = dropped_prev
    if not kept:
        return ''
    out = ''.join(c + sep for c, sep in kept)
    out = re.sub(r'[，,；;、/／]+\s*$', '', out).strip()
    if not out:
        return ''
    if terminal and not re.search(r'[。！？!?…]$', out):
        out += terminal
    out = re.sub(r'\s+([，,；;。！？!?…])', r'\1', out)
    return out


def sanitize_self_persona_text(text, facts):
    """Return a self-only version of persona text (idempotent).

    Removes owner identity/relation/address assertions and generalises owner
    references inside kept boundary sentences.  A short self-only fallback is
    guaranteed so `validate_seed`'s anchor length check keeps passing.
    """
    if not isinstance(text, str) or not text.strip():
        return DEFAULT_SELF_PERSONA
    f = facts if isinstance(facts, dict) else {}
    owner_name = _clean_phrase(f.get('owner_name')) or DEFAULT_OWNER_NAME
    direct = _clean_phrase(f.get('owner_direct_address')) or owner_name
    owner_ref = _build_owner_ref(owner_name, direct)
    drop_patterns = _drop_patterns(owner_ref)
    lines = []
    state = {'dropped': False}
    for raw_line in text.splitlines():
        line_out = _sanitize_line(raw_line, drop_patterns, owner_ref, state)
        if line_out:
            lines.append(line_out)
    out = '\n'.join(lines).strip()
    if not out:
        return DEFAULT_SELF_PERSONA
    if len(out) < 10:
        return out.rstrip('。！？!?…') + '。' + DEFAULT_SELF_PERSONA
    return out


# ---------------------------------------------------------------------------
# Legacy persona files cleanup (plan by default, never touches real data unless asked)
# ---------------------------------------------------------------------------

def _read_text(path):
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            return f.read()
    except (OSError, UnicodeError):
        return None


def _atomic_write_text(path, text):
    d = os.path.dirname(path)
    tmp = path + '.tmp-%d' % os.getpid()
    try:
        with open(tmp, 'w', encoding='utf-8', newline='') as f:
            f.write(text)
        os.replace(tmp, path)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass


def _unique_backup_path(path, stamp):
    base = path + '.bak-' + stamp
    cand = base
    n = 2
    while os.path.exists(cand):
        cand = base + '-%d' % n
        n += 1
    return cand


def sanitize_legacy_persona_files(data_root, *, backup=False, apply=False):
    """Plan/apply cleanup of legacy `state/persona/{identity,identity_anchor}.txt`.

    With `apply=False` (default) this function only computes a plan and reads
    files.  With `apply=True` only files whose sanitized text changed are
    rewritten; optional backups use sibling `.bak-<timestamp>` files.
    """
    root = os.path.abspath(os.fspath(data_root))
    persona_dir = os.path.join(root, 'state', 'persona')
    rel_names = ['identity.txt', 'identity_anchor.txt']
    raw = {name: _read_text(os.path.join(persona_dir, name)) for name in rel_names}
    seed_like = {
        'identity_anchor': raw.get('identity_anchor.txt') or '',
        'identity_text': raw.get('identity.txt') or '',
    }
    facts = parse_seed_social_facts(seed_like)
    stamp = time.strftime('%Y%m%d-%H%M%S')
    files = []
    changed = []
    unchanged = []
    missing = []
    written = []
    backups = []
    for name in rel_names:
        path = os.path.join(persona_dir, name)
        before = raw.get(name)
        rel = 'state/persona/' + name
        entry = {'path': rel, 'abs_path': path, 'exists': before is not None,
                 'changed': False, 'written': False, 'backup': None,
                 'before': before, 'after': None}
        if before is None:
            missing.append(rel)
            files.append(entry)
            continue
        after = sanitize_self_persona_text(before, facts)
        entry['after'] = after
        entry['changed'] = bool(after != before)
        if entry['changed']:
            changed.append(rel)
            if apply:
                if backup:
                    bpath = _unique_backup_path(path, stamp)
                    _atomic_write_text(bpath, before)
                    entry['backup'] = bpath
                    backups.append(bpath)
                _atomic_write_text(path, after)
                entry['written'] = True
                written.append(rel)
        else:
            unchanged.append(rel)
        files.append(entry)
    return {
        'ok': True,
        'apply': bool(apply),
        'applied': bool(written),
        'data_root': root,
        'facts': facts,
        'files': files,
        'changed': changed,
        'changed_files': changed,
        'unchanged': unchanged,
        'missing': missing,
        'written': written,
        'backups': backups,
        'reason': None if changed else 'no_changes',
    }


# ---------------------------------------------------------------------------
# Initial social ledger seeding (fresh seed only; never overwrites existing ledger)
# ---------------------------------------------------------------------------

def _count_events(path):
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            return sum(1 for line in f if line.strip())
    except OSError:
        return 0


def _normalize_facts(seed, facts):
    base = parse_seed_social_facts(seed)
    if isinstance(facts, dict):
        for key in ('owner_name', 'owner_relation_kind', 'owner_relation_zh',
                    'owner_direct_address', 'intro', 'relationship_metrics'):
            if key in facts and facts[key] is not None:
                base[key] = copy.deepcopy(facts[key])
    owner_name = _clean_phrase(base.get('owner_name')) or DEFAULT_OWNER_NAME
    kind = _relation_kind_from_value(base.get('owner_relation_kind'))
    if not kind:
        kind = _relation_kind_from_value(base.get('owner_relation_zh'))
    if not kind:
        kind = DEFAULT_RELATION_KIND
    zh = RELATION_ZH.get(kind, DEFAULT_RELATION_ZH)
    direct = _clean_phrase(base.get('owner_direct_address')) or owner_name
    intro = _clean_phrase(base.get('intro')) or ('这是%s，我的%s' % (owner_name, zh))
    metrics = base.get('relationship_metrics')
    if not isinstance(metrics, dict):
        metrics = _parse_metrics(seed if isinstance(seed, dict) else {})
    return {
        'owner_name': owner_name,
        'owner_relation_kind': kind,
        'owner_relation_zh': zh,
        'owner_direct_address': direct,
        'intro': intro,
        'relationship_metrics': copy.deepcopy(metrics),
    }


def _fresh_specs(norm):
    ev_name = [
        {'type': 'preset', 'ref': 'seed:owner_name', 'note': 'fresh seed owner facts'},
        {'type': 'preset', 'ref': 'seed:identity_anchor', 'note': 'fresh seed identity anchor'},
    ]
    ev_rel = [
        {'type': 'preset', 'ref': 'seed:owner_relation', 'note': 'fresh seed relation'},
        {'type': 'preset', 'ref': 'seed:identity_text', 'note': 'fresh seed identity text'},
    ]
    ev_addr = [
        {'type': 'preset', 'ref': 'seed:owner_address', 'note': 'fresh seed address convention'},
        {'type': 'preset', 'ref': 'seed:owner_intro', 'note': 'fresh seed intro'},
    ]
    ev_metrics = [
        {'type': 'preset', 'ref': 'seed:relationship', 'note': 'fresh seed relationship metrics'},
    ]
    return [
        {
            'kind': 'person.created',
            'payload': {
                'person_id': 'p_owner',
                'display_name': norm['owner_name'],
                'provisional': False,
                'is_owner': True,
            },
            'writer': 'preset', 'basis': 'fresh_seed', 'confidence': 1.0,
            'evidence': ev_name,
        },
        {
            'kind': 'claim.recorded',
            'payload': {
                'claim_id': 'clm_seed_formal_name',
                'subject_type': 'person', 'subject_id': 'p_owner',
                'field': 'formal_name', 'value': norm['owner_name'],
                'layer': 'confirmed',
            },
            'writer': 'preset', 'basis': 'fresh_seed', 'confidence': 1.0,
            'evidence': ev_name,
        },
        {
            'kind': 'relation.asserted',
            'payload': {
                'relation_id': 'rel_seed_owner',
                'from': 'self', 'to': 'p_owner',
                'kind': norm['owner_relation_kind'],
                'layer': 'confirmed',
            },
            'writer': 'preset', 'basis': 'fresh_seed', 'confidence': 1.0,
            'evidence': ev_rel,
        },
        {
            'kind': 'address.set',
            'payload': {
                'address_id': 'addr_seed_default',
                'speaker': 'self', 'addressee': 'p_owner', 'context': 'default',
                'direct': norm['owner_direct_address'],
                'intro': norm['intro'],
                'formal': True, 'layer': 'confirmed',
            },
            'writer': 'preset', 'basis': 'fresh_seed', 'confidence': 1.0,
            'evidence': ev_addr,
        },
        {
            'kind': 'claim.recorded',
            'payload': {
                'claim_id': 'clm_seed_relationship_metrics',
                'subject_type': 'person', 'subject_id': 'p_owner',
                'field': 'relationship_metrics',
                'value': copy.deepcopy(norm['relationship_metrics']),
                'layer': 'learned',
            },
            'writer': 'preset', 'basis': 'fresh_seed', 'confidence': 1.0,
            'evidence': ev_metrics,
        },
    ]


def _skip_result(store, norm, apply, existing_events):
    return {
        'ok': True,
        'apply': bool(apply),
        'applied': False,
        'skipped': True,
        'already_initialized': True,
        'status': 'already_initialized',
        'reason': 'already_initialized',
        'data_root': store.data_root,
        'social_dir': store.social_dir,
        'events_path': store.events_path,
        'snapshot_path': store.snapshot_path,
        'owner_name': norm['owner_name'],
        'facts': norm,
        'planned': [],
        'written': [],
        'events_written': 0,
        'existing_events': existing_events,
        'revision': existing_events,
        'warnings': [],
        'note': 'Social ledger already exists; fresh seed skipped without rewriting or rolling back owner corrections.',
    }


def seed_social_ledger(target_root, seed, *, facts=None, apply=True):
    """Initialize `<target_root>/state/social/` from fresh seed facts.

    The initial events use writer='preset', basis='fresh_seed'.  If
    `events.jsonl` already exists (even if empty or owner-corrected), nothing
    is rewritten and the result reports skipped/already_initialized.  With
    `apply=False` this returns the plan without creating any directories.
    """
    store = SocialStore(target_root)
    norm = _normalize_facts(seed, facts)
    specs = _fresh_specs(norm)
    exists = os.path.exists(store.events_path)
    if exists:
        return _skip_result(store, norm, apply, _count_events(store.events_path))
    result = {
        'ok': True,
        'apply': bool(apply),
        'applied': False,
        'skipped': False,
        'already_initialized': False,
        'status': 'planned',
        'reason': None,
        'data_root': store.data_root,
        'social_dir': store.social_dir,
        'events_path': store.events_path,
        'snapshot_path': store.snapshot_path,
        'owner_name': norm['owner_name'],
        'facts': norm,
        'planned': specs,
        'written': [],
        'events_written': 0,
        'existing_events': 0,
        'revision': 0,
        'warnings': [],
        'note': None,
    }
    if not apply:
        return result
    with store._exclusive(create=True):
        if os.path.exists(store.events_path):
            return _skip_result(store, norm, apply, _count_events(store.events_path))
        written = []
        for spec in specs:
            ev, _wrote = store._append_locked(
                spec['kind'], spec['payload'], writer=spec['writer'],
                basis=spec['basis'], confidence=spec.get('confidence'),
                evidence=spec.get('evidence'),
            )
            written.append(ev)
        result['applied'] = True
        result['status'] = 'initialized'
        result['written'] = written
        result['events_written'] = len(written)
        result['revision'] = len(written)
        result['note'] = 'Initialized fresh social ledger; future seeds skip this ledger and never overwrite owner corrections.'
    return result
