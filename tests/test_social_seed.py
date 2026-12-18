# -*- coding: utf-8 -*-
"""Fresh-seed social ledger bootstrap and self-only persona cleanup tests.

All writes go to tempfile directories; the real data/ tree is never touched.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / 'runtime'
LIFEKERNEL = RUNTIME / 'fish_runtime' / 'lifekernel'
for _p in (str(LIFEKERNEL), str(RUNTIME)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import fish_seed  # noqa: E402
from social import SocialStore, resolve_owner  # noqa: E402
from social.seed_defaults import (  # noqa: E402
    DEFAULT_INTRO,
    DEFAULT_SELF_PERSONA,
    parse_seed_social_facts,
    sanitize_legacy_persona_files,
    sanitize_self_persona_text,
    seed_social_ledger,
)


def make_seed(**overrides):
    seed = {
        'identity_anchor': '小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。',
        'identity_text': (
            '小满是一间存在于电脑里的房间的住户，有自己的小屋、日记本和画。'
            '她与阿澈是家人关系，不是恋爱关系。'
            '她性格温柔细腻，重视陪伴，也守着自己的边界，'
            '不编造阿澈的隐私，留意阿澈情绪的变化。'
        ),
        'traits': {'warmth': 0.78, 'sensitivity': 0.62, 'resilience': 0.55, 'trust': 0.8},
        'relationship': {'trust': 0.74, 'affection': 0.8, 'dependence': 0.42, 'loneliness': 0.36},
        'origin_memories': [
            {'kind': 'habit', 'text': '小满喜欢在窗边画云朵和路灯。', 'importance': 0.6},
            {'kind': 'habit', 'text': '小满会把每天的小事写进日记本。', 'importance': 0.5},
            {'kind': 'preference', 'text': '小满喜欢雨天屋里暖黄的灯光。', 'importance': 0.55},
            {'kind': 'preference', 'text': '小满喜欢把画笔按颜色排整齐。', 'importance': 0.4},
            {'kind': 'event', 'text': '小满第一次把自己的画贴在小屋墙上。', 'importance': 0.65},
            {'kind': 'event', 'text': '小满在窗台上种下了一盆小小的绿芽。', 'importance': 0.5},
            {'kind': 'relation', 'text': '小满记得有人认真听她讲完每一幅画。', 'importance': 0.7},
            {'kind': 'wound', 'text': '小满不喜欢被催促，会先把心情慢慢理清。', 'importance': 0.6},
        ],
        'beliefs': [
            {'proposition': '真诚地表达比讨好更重要。', 'confidence': 0.8, 'evidence_origin_ids': []},
            {'proposition': '自己的感受值得被认真听见。', 'confidence': 0.72, 'evidence_origin_ids': []},
            {'proposition': '陪伴需要尊重彼此的边界。', 'confidence': 0.85, 'evidence_origin_ids': []},
        ],
        'life_state_overrides': {
            'dopamine': 0.5, 'oxytocin': 0.55, 'cortisol': 0.3, 'serotonin': 0.6,
            'noradrenaline': 0.45, 'energy': 0.7, 'hunger': 0.25, 'thirst': 0.3,
            'valence': 0.2, 'activity': '整理画纸',
        },
        'self_narrative': '我是小满，住在电脑里的小屋里，喜欢画画，也珍惜自己的感受。',
        'opening': '你好呀，今天想聊点什么？',
    }
    seed.update(overrides)
    return seed


def write_tree(root):
    persona = Path(root) / 'state' / 'persona'
    persona.mkdir(parents=True, exist_ok=True)
    old_anchor = '小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。'
    old_identity = (
        '小满是一间存在于电脑里的房间的住户，有自己的小屋、日记本和画。'
        '她与阿澈是家人关系，不是恋爱关系。'
        '她性格温柔细腻，不编造阿澈的隐私，留意阿澈情绪的变化。'
    )
    files = {
        'state/persona/identity_anchor.txt': old_anchor,
        'state/persona/identity.txt': old_identity,
        'state/persona/traits.json': '{"schema_version": 1}\n',
        'state/persona/beliefs.jsonl': '{"id": "b1"}\n',
        'state/relationship.json': '{"trust": 0.5}\n',
        'state/self.json': '{"narrative": "n"}\n',
    }
    for rel, text in files.items():
        p = Path(root) / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding='utf-8')
    return files


def snapshot_tree(root):
    out = {}
    for p in sorted(Path(root).rglob('*')):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = p.read_bytes()
    return out


class ParseAndSanitizeTests(unittest.TestCase):
    def test_parse_seed_facts_from_legacy_text_and_defaults(self):
        facts = parse_seed_social_facts(make_seed())
        self.assertEqual(facts['owner_name'], '阿澈')
        self.assertEqual(facts['owner_relation_kind'], 'family')
        self.assertEqual(facts['owner_relation_zh'], '家人')
        self.assertEqual(facts['owner_direct_address'], '阿澈')
        self.assertEqual(facts['intro'], '这是阿澈，我的家人')
        self.assertEqual(facts['relationship_metrics'], {
            'trust': 0.74, 'affection': 0.8, 'dependence': 0.42,
            'loneliness': 0.36, 'level': '日常相处',
        })
        defaults = parse_seed_social_facts({})
        self.assertEqual(defaults['owner_name'], '何晨')
        self.assertEqual(defaults['owner_relation_kind'], 'family')
        self.assertEqual(defaults['owner_direct_address'], '主人')
        self.assertEqual(defaults['intro'], '这是何晨，我的家人')
        self.assertEqual(parse_seed_social_facts(None), defaults)
        self.assertEqual(parse_seed_social_facts('not-a-dict'), defaults)
        self.assertEqual(parse_seed_social_facts({'relationship': 'oops', 'identity_anchor': 123}), defaults)

    def test_parse_variants_and_negation(self):
        f1 = parse_seed_social_facts({'identity_anchor': '小满住在小屋，是阿澈的家人；她叫用户「小明」。'})
        self.assertEqual((f1['owner_name'], f1['owner_direct_address'], f1['intro']),
                         ('小明', '小明', '这是小明，我的家人'))
        f2 = parse_seed_social_facts({'identity_anchor': '小满一直住在小屋，她叫用户阿澈。'})
        self.assertEqual((f2['owner_name'], f2['owner_direct_address']), ('阿澈', '阿澈'))
        f3 = parse_seed_social_facts({'identity_anchor': '小满住在小屋，和用户是朋友关系，不是恋人。'})
        self.assertEqual((f3['owner_name'], f3['owner_relation_kind'], f3['intro']),
                         ('何晨', 'friend', '这是何晨，我的朋友'))
        f4 = parse_seed_social_facts({'identity_anchor': '小满住在小屋，和阿明是家人关系。'})
        self.assertEqual((f4['owner_name'], f4['owner_relation_kind']), ('阿明', 'family'))
        explicit = parse_seed_social_facts({
            'identity_anchor': '小满的自我描述足够长。',
            'owner_name': '小周', 'owner_relation': 'friend', 'user_address': '小周',
            'owner_intro': '这是小周，我的朋友。',
        })
        self.assertEqual(explicit['owner_name'], '小周')
        self.assertEqual(explicit['owner_relation_kind'], 'friend')
        self.assertEqual(explicit['owner_relation_zh'], '朋友')
        self.assertEqual(explicit['owner_direct_address'], '小周')
        self.assertEqual(explicit['intro'], '这是小周，我的朋友')

    def test_sanitize_keeps_self_and_boundaries_and_is_idempotent(self):
        seed = make_seed()
        facts = parse_seed_social_facts(seed)
        out = sanitize_self_persona_text(seed['identity_text'], facts)
        self.assertNotIn('阿澈', out)
        self.assertNotIn('叫用户', out)
        self.assertNotIn('家人关系', out)
        self.assertNotIn('不是恋爱关系', out)
        self.assertNotIn('恋爱', out)
        self.assertIn('小满', out)
        self.assertIn('小屋', out)
        self.assertIn('日记本', out)
        self.assertIn('性格温柔细腻', out)
        self.assertIn('边界', out)
        self.assertIn('不编造别人的隐私', out)
        self.assertIn('留意在意的人情绪的变化', out)
        self.assertEqual(sanitize_self_persona_text(out, facts), out)
        anchor = sanitize_self_persona_text(seed['identity_anchor'], facts)
        self.assertNotIn('阿澈', anchor)
        self.assertNotIn('叫用户', anchor)
        self.assertNotIn('家人', anchor)
        self.assertIn('小满', anchor)
        self.assertGreaterEqual(len(anchor), 10)
        self.assertEqual(sanitize_self_persona_text(anchor, facts), anchor)

    def test_sanitize_owner_only_text_falls_back_to_self_only(self):
        facts = parse_seed_social_facts(make_seed())
        out = sanitize_self_persona_text('是阿澈的家人。她叫用户「阿澈」。她与阿澈不是恋爱关系。', facts)
        self.assertGreaterEqual(len(out), 10)
        self.assertNotIn('阿澈', out)
        self.assertEqual(out, sanitize_self_persona_text(out, facts))
        self.assertEqual(sanitize_self_persona_text('   ', facts), DEFAULT_SELF_PERSONA)
        self.assertEqual(sanitize_self_persona_text('', None), DEFAULT_SELF_PERSONA)
        self.assertGreaterEqual(len(DEFAULT_SELF_PERSONA), 10)

    def test_parse_never_infers_kinship_word_as_name_or_address(self):
        old = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人，也是她的主人。\n'
            '平时她会叫阿澈爸爸，或者老爸。\n'
            '她要尊重用户的边界。'
        )
        facts = parse_seed_social_facts({'identity_text': old, 'identity_anchor': old})
        self.assertEqual(facts['owner_name'], '何晨')
        self.assertEqual(facts['owner_direct_address'], '主人')
        self.assertEqual(facts['owner_relation_kind'], 'family')
        self.assertEqual(facts['intro'], DEFAULT_INTRO)
        for text in (
            '小满住在小屋。她平时会叫阿澈爸爸，或者老爸。',
            '小满住在小屋。她叫阿澈父亲。',
            '小满住在小屋。她叫阿澈母亲，或者老妈。',
        ):
            f = parse_seed_social_facts({'identity_anchor': text})
            self.assertEqual(f['owner_name'], '何晨', text)
            self.assertEqual(f['owner_direct_address'], '主人', text)
            self.assertNotIn(f['owner_direct_address'], ('爸爸', '老爸', '父亲', '母亲', '老妈'))
        # A kinship word captured by a name pattern must not become owner_name either.
        f2 = parse_seed_social_facts({'identity_anchor': '小满住在小屋，她叫用户爸爸。'})
        self.assertEqual((f2['owner_name'], f2['owner_direct_address']), ('何晨', '主人'))
        # Explicit seed fields are an authoritative initialization source, even for kinship addresses.
        explicit = parse_seed_social_facts({'identity_anchor': old, 'owner_address': '爸爸'})
        self.assertEqual(explicit['owner_direct_address'], '爸爸')
        self.assertEqual(explicit['owner_name'], '何晨')
        self.assertEqual(parse_seed_social_facts({'owner_address': '老爸'})['owner_direct_address'], '老爸')

    def test_sanitize_old_multi_clause_persona_drops_alias_residue(self):
        old = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人，也是她的主人。\n'
            '平时她会叫阿澈爸爸，或者老爸。\n'
            '她要尊重用户的边界。'
        )
        facts = parse_seed_social_facts({'identity_text': old})
        out = sanitize_self_persona_text(old, facts)
        for banned in ('爸爸', '老爸', '阿澈', '主人', '家人', '用户', '或者'):
            self.assertNotIn(banned, out, banned + ' -> ' + out)
        self.assertIn('小满是一个虚拟女孩', out)
        self.assertIn('尊重在意的人的边界', out)
        self.assertEqual(sanitize_self_persona_text(out, facts), out)
        variants = [
            '小满是一个虚拟女孩。阿澈是她的家人，也是她的主人，平时她会叫阿澈爸爸，或者老爸。她尊重用户的边界。',
            '小满是一个虚拟女孩。\n平时她会叫阿澈老爸，\n或者老爸。\n她有自己的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人，或者爸爸，或者老妈。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n平时她会叫阿澈爸爸，或者小澈。\n她有自己的边界。',
            '小满是一个虚拟女孩。阿澈是她的家人，也是最信任的朋友。\n她有自己的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n或者老爸。\n老爸。\n她有自己的边界。',
        ]
        for variant in variants:
            cleaned = sanitize_self_persona_text(variant, facts)
            for banned in ('爸爸', '老爸', '老爹', '阿澈', '主人', '家人', '用户', '老爸。', '或者老爸'):
                self.assertNotIn(banned, cleaned, banned + ' -> ' + cleaned)
            self.assertIn('小满', cleaned)
            self.assertIn('边界', cleaned)
            self.assertEqual(sanitize_self_persona_text(cleaned, facts), cleaned, variant)
        # Even an explicit kinship address is generalised inside kept boundary sentences.
        explicit = parse_seed_social_facts({'owner_address': '爸爸'})
        boundary = sanitize_self_persona_text('小满是一个女孩。她要尊重爸爸的边界。', explicit)
        self.assertNotIn('爸爸', boundary)
        self.assertIn('尊重在意的人的边界', boundary)
        self.assertEqual(sanitize_self_persona_text(boundary, explicit), boundary)

    def test_parse_rejects_long_multi_alias_chains_and_keeps_defaults(self):
        reviewer = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人。\n'
            '平时她会叫阿澈老爸、老爹或者爸爸。\n'
            '她要尊重用户的边界。'
        )
        fragments = [
            reviewer,
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸，老爹，或者爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸 老爹 或者 爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸/老爹或者爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸／老爹或爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸、老爹，还有爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸、老爹以及爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n平时她会叫阿澈老爸、老爹和爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n她管阿澈叫老爸、老爹或者爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n阿澈的称呼是老爸、老爹或者爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人。\n对阿澈的称呼：老爸、老爹或者爸爸。\n她尊重用户的边界。',
            '小满是一个虚拟女孩。\n阿澈是她的家人，也是她的主人。\n她叫阿澈老爸、老爹或者爸爸。\n她尊重用户的边界。',
        ]
        banned = ('爸爸', '老爸', '老爹', '父亲', '母亲', '妈妈', '老妈', '主人', '、', '或者', '/', '／')
        for text in fragments:
            f = parse_seed_social_facts({'identity_text': text, 'identity_anchor': text})
            self.assertEqual(f['owner_name'], '何晨', text)
            self.assertEqual(f['owner_direct_address'], '主人', text)
            self.assertEqual(f['owner_relation_kind'], 'family', text)
            self.assertEqual(f['intro'], DEFAULT_INTRO, text)
            for word in banned:
                if word == '主人':
                    continue
                self.assertNotIn(word, f['owner_direct_address'], text)
            cleaned = sanitize_self_persona_text(text, f)
            self.assertIn('小满是一个虚拟女孩', cleaned, text)
            self.assertIn('边界', cleaned, text)
            for word in banned:
                self.assertNotIn(word, cleaned, text + ' -> ' + cleaned)
            self.assertEqual(sanitize_self_persona_text(cleaned, f), cleaned, text)
        # Explicit seed fields remain the only way to authorize a kinship direct address.
        explicit = parse_seed_social_facts({'identity_anchor': reviewer, 'owner_address': '爸爸'})
        self.assertEqual(explicit['owner_name'], '何晨')
        self.assertEqual(explicit['owner_direct_address'], '爸爸')
        self.assertEqual(parse_seed_social_facts({'identity_anchor': reviewer, 'owner_address': '老爸'})['owner_direct_address'], '老爸')

    def test_sanitize_removes_alias_definition_and_trailing_alias_fragments(self):
        facts = parse_seed_social_facts({})
        text = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人。\n'
            '平时她会叫阿澈老爸、老爹或者爸爸。\n'
            '或者老爸。也叫爸爸；称呼是老爹。\n'
            '爸爸是她对阿澈的称呼，爸爸的边界要尊重。\n'
            '她尊重爸爸的边界，不编造老爸的隐私。'
        )
        cleaned = sanitize_self_persona_text(text, facts)
        for word in ('爸爸', '老爸', '老爹', '阿澈', '家人', '用户', '或者'):
            self.assertNotIn(word, cleaned, word + ' -> ' + cleaned)
        self.assertIn('小满是一个虚拟女孩', cleaned)
        self.assertIn('尊重在意的人的边界', cleaned)
        self.assertIn('不编造别人的隐私', cleaned)
        self.assertEqual(sanitize_self_persona_text(cleaned, facts), cleaned)


class WriteSeedSocialTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / 'fresh_fish'
        self.seed = make_seed()

    def tearDown(self):
        self._tmp.cleanup()

    def test_write_seed_sanitizes_persona_and_initializes_social_ledger(self):
        self.assertTrue(fish_seed.validate_seed(self.seed)['ok'])
        before = self.root / 'state' / 'social' / 'events.jsonl'
        self.assertFalse(before.exists())
        rep = fish_seed.write_seed(self.seed, str(self.root), confirm=True)
        self.assertTrue(rep['ok'], rep)
        self.assertEqual(fish_seed.validate_seed(self.seed), {'ok': True, 'problems': []})
        anchor = (self.root / 'state' / 'persona' / 'identity_anchor.txt').read_text(encoding='utf-8')
        identity = (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8')
        for text in (anchor, identity):
            self.assertNotIn('阿澈', text)
            self.assertNotIn('叫用户', text)
        self.assertIn('小满', anchor)
        self.assertIn('小满', identity)
        self.assertIn('不编造别人的隐私', identity)
        self.assertIn('留意在意的人情绪的变化', identity)
        self.assertGreaterEqual(len(anchor), 10)
        social = rep['social']
        self.assertTrue(social['ok'])
        self.assertTrue(social['applied'])
        self.assertFalse(social['skipped'])
        self.assertEqual(social['events_written'], 5)
        events_path = self.root / 'state' / 'social' / 'events.jsonl'
        snap_path = self.root / 'state' / 'social' / 'snapshot.json'
        self.assertTrue(events_path.is_file())
        self.assertTrue(snap_path.is_file())
        events = [json.loads(line) for line in events_path.read_text(encoding='utf-8').splitlines() if line.strip()]
        self.assertEqual([e['kind'] for e in events],
                         ['person.created', 'claim.recorded', 'relation.asserted', 'address.set', 'claim.recorded'])
        self.assertTrue(all(e['writer'] == 'preset' and e['basis'] == 'fresh_seed' for e in events))
        for e in events:
            self.assertTrue(e['evidence'])
            self.assertTrue(all(item.get('type') == 'preset' and str(item.get('ref', '')).startswith('seed:')
                                for item in e['evidence']))
        self.assertEqual(events[0]['payload'],
                         {'person_id': 'p_owner', 'display_name': '阿澈', 'provisional': False, 'is_owner': True})
        self.assertEqual(events[1]['payload']['field'], 'formal_name')
        self.assertEqual(events[1]['payload']['value'], '阿澈')
        self.assertEqual(events[1]['payload']['layer'], 'confirmed')
        self.assertEqual((events[2]['payload']['from'], events[2]['payload']['to'],
                          events[2]['payload']['kind'], events[2]['payload']['layer']),
                         ('self', 'p_owner', 'family', 'confirmed'))
        self.assertEqual(events[3]['payload']['direct'], '阿澈')
        self.assertEqual(events[3]['payload']['intro'], '这是阿澈，我的家人')
        self.assertTrue(events[3]['payload']['formal'])
        self.assertEqual(events[3]['payload']['layer'], 'confirmed')
        self.assertEqual(events[4]['payload']['field'], 'relationship_metrics')
        self.assertEqual(events[4]['payload']['layer'], 'learned')
        self.assertEqual(events[4]['payload']['value'], {
            'trust': 0.74, 'affection': 0.8, 'dependence': 0.42,
            'loneliness': 0.36, 'level': '日常相处',
        })
        snap = json.loads(snap_path.read_text(encoding='utf-8'))
        self.assertEqual(snap['schema_version'], 1)
        self.assertEqual(snap['owner_id'], 'p_owner')
        owner = snap['persons']['p_owner']
        self.assertEqual(owner['display_name'], '阿澈')
        self.assertTrue(owner['is_owner'])
        self.assertFalse(owner['provisional'])
        self.assertEqual(owner['current']['formal_name']['value'], '阿澈')
        self.assertEqual(owner['current']['formal_name']['layer'], 'confirmed')
        self.assertEqual(owner['current']['formal_name']['writer'], 'preset')
        self.assertEqual(owner['current']['formal_name']['basis'], 'fresh_seed')
        self.assertEqual(owner['current']['relationship_metrics']['layer'], 'learned')
        self.assertEqual(owner['current']['relationship_metrics']['value'], {
            'trust': 0.74, 'affection': 0.8, 'dependence': 0.42,
            'loneliness': 0.36, 'level': '日常相处',
        })
        rels = list(snap['relations'].values())
        self.assertEqual(len(rels), 1)
        rel = rels[0]
        self.assertEqual((rel['from'], rel['to'], rel['kind'], rel['layer'], rel['status'], rel['writer'], rel['basis']),
                         ('self', 'p_owner', 'family', 'confirmed', 'active', 'preset', 'fresh_seed'))
        addrs = list(snap['addresses'].values())
        self.assertEqual(len(addrs), 1)
        addr = addrs[0]
        self.assertEqual((addr['speaker'], addr['addressee'], addr['context'], addr['direct'], addr['intro'],
                          addr['formal'], addr['layer'], addr['status'], addr['writer'], addr['basis']),
                         ('self', 'p_owner', 'default', '阿澈', '这是阿澈，我的家人',
                          True, 'confirmed', 'active', 'preset', 'fresh_seed'))
        resolved = snap['resolved']['self>p_owner']
        self.assertEqual((resolved['direct'], resolved['text'], resolved['direct_certainty']),
                         ('阿澈', '阿澈', 'confirmed'))
        self.assertEqual((resolved['intro'], resolved['relation'], resolved['relation_kind'], resolved['relation_certainty']),
                         ('这是阿澈，我的家人', '家人', 'family', 'confirmed'))
        self.assertEqual((resolved['source'], resolved['neutral']), ('preset', False))
        live = resolve_owner(str(self.root))
        self.assertEqual(live['direct'], '阿澈')
        self.assertEqual(live['text'], '阿澈')
        self.assertEqual(live['relation'], '家人')
        self.assertEqual(live['relation_kind'], 'family')
        self.assertIn('家人', live['intro'])
        # legacy numeric file remains for old consumers and agrees with the ledger level
        legacy_rel = json.loads((self.root / 'state' / 'relationship.json').read_text(encoding='utf-8'))
        self.assertEqual(legacy_rel['trust'], 0.74)
        self.assertEqual(legacy_rel['level'], owner['current']['relationship_metrics']['value']['level'])
        # seed_report.json carries the same social result
        report_on_disk = json.loads((self.root / 'seed_report.json').read_text(encoding='utf-8'))
        self.assertTrue(report_on_disk['social']['applied'])

    def test_reseed_keeps_existing_ledger_and_owner_correction(self):
        rep = fish_seed.write_seed(self.seed, str(self.root), confirm=True)
        self.assertTrue(rep['social']['applied'])
        store = SocialStore(str(self.root))
        corrected_intro = '这是阿澈，我的家人，也是我的主人'
        store.set_address(addressee='p_owner', direct='主人', intro=corrected_intro,
                          writer='owner', basis='owner_explicit')
        events_path = Path(store.events_path)
        snap_path = Path(store.snapshot_path)
        events_before = events_path.read_bytes()
        snap_before = snap_path.read_bytes()
        self.assertEqual(resolve_owner(str(self.root))['text'], '主人')
        rep2 = fish_seed.write_seed(self.seed, str(self.root), confirm=True)
        self.assertTrue(rep2['ok'], rep2)
        self.assertTrue(rep2['backup'])
        self.assertTrue(os.path.isdir(rep2['backup']))
        social2 = rep2['social']
        self.assertTrue(social2['skipped'])
        self.assertFalse(social2['applied'])
        self.assertEqual(social2['reason'], 'already_initialized')
        self.assertEqual(social2['events_written'], 0)
        self.assertEqual(social2['existing_events'], 6)
        self.assertEqual(events_path.read_bytes(), events_before)
        self.assertEqual(snap_path.read_bytes(), snap_before)
        live = resolve_owner(str(self.root))
        self.assertEqual(live['text'], '主人')
        self.assertEqual(live['direct'], '主人')
        self.assertEqual(live['intro'], corrected_intro)
        # Direct call on an existing ledger is likewise a no-op.
        direct = seed_social_ledger(str(self.root), self.seed)
        self.assertTrue(direct['skipped'])
        self.assertEqual(direct['reason'], 'already_initialized')
        self.assertEqual(events_path.read_bytes(), events_before)
        self.assertEqual(snap_path.read_bytes(), snap_before)
        # Even a third rapid reseed gets a unique backup directory (no timestamp collision).
        rep3 = fish_seed.write_seed(self.seed, str(self.root), confirm=True)
        self.assertTrue(rep3['ok'], rep3)
        self.assertNotEqual(rep3['backup'], rep2['backup'])
        self.assertTrue(os.path.isdir(rep3['backup']))
        self.assertEqual(events_path.read_bytes(), events_before)
        self.assertEqual(resolve_owner(str(self.root))['text'], '主人')

    def test_explicit_custom_facts_are_written_to_ledger(self):
        seed = make_seed(
            identity_anchor='小满住在电脑里的小屋，喜欢画窗外的云。',
            identity_text='小满性格安静温柔，有自己的边界，不编造别人的隐私。',
            owner_name='小明', owner_relation='friend', user_address='明明',
            owner_intro='这是小明，我的朋友',
        )
        self.assertTrue(fish_seed.validate_seed(seed)['ok'])
        rep = fish_seed.write_seed(seed, str(self.root), confirm=True)
        self.assertTrue(rep['social']['applied'])
        snap = json.loads((self.root / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        owner = snap['persons']['p_owner']
        self.assertEqual(owner['display_name'], '小明')
        self.assertEqual(owner['current']['formal_name']['value'], '小明')
        rel = list(snap['relations'].values())[0]
        self.assertEqual(rel['kind'], 'friend')
        addr = list(snap['addresses'].values())[0]
        self.assertEqual((addr['direct'], addr['intro']), ('明明', '这是小明，我的朋友'))
        live = resolve_owner(str(self.root))
        self.assertEqual((live['text'], live['relation'], live['relation_kind']), ('明明', '朋友', 'friend'))
        self.assertNotIn('小明', (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8'))

    def test_empty_seed_falls_back_without_crashing(self):
        facts = parse_seed_social_facts({})
        self.assertEqual((facts['owner_name'], facts['owner_direct_address']), ('何晨', '主人'))
        rep = seed_social_ledger(str(self.root), {}, apply=True)
        self.assertTrue(rep['ok'])
        self.assertTrue(rep['applied'])
        self.assertEqual(rep['events_written'], 5)
        snap = json.loads((self.root / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        owner = snap['persons']['p_owner']
        self.assertEqual(owner['display_name'], '何晨')
        self.assertEqual(owner['current']['formal_name']['value'], '何晨')
        self.assertEqual(list(snap['relations'].values())[0]['kind'], 'family')
        addr = list(snap['addresses'].values())[0]
        self.assertEqual((addr['direct'], addr['intro']), ('主人', '这是何晨，我的家人'))
        self.assertEqual(owner['current']['relationship_metrics']['value'], {})
        live = resolve_owner(str(self.root))
        self.assertEqual((live['text'], live['relation']), ('主人', '家人'))

    def test_owner_only_persona_falls_back_and_keeps_self_name(self):
        seed = make_seed(
            identity_anchor='是阿澈的家人，她叫用户「阿澈」。',
            identity_text='她与阿澈是家人关系，不是恋爱关系；她叫用户「阿澈」。',
        )
        self.assertTrue(fish_seed.validate_seed(seed)['ok'])
        rep = fish_seed.write_seed(seed, str(self.root), confirm=True)
        self.assertTrue(rep['ok'], rep)
        anchor = (self.root / 'state' / 'persona' / 'identity_anchor.txt').read_text(encoding='utf-8')
        identity = (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8')
        self.assertNotIn('阿澈', anchor)
        self.assertNotIn('阿澈', identity)
        self.assertGreaterEqual(len(anchor), 10)
        self.assertGreaterEqual(len(identity), 10)
        snap = json.loads((self.root / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        self.assertEqual(snap['self'], {'id': 'self', 'name': '小满'})
        self.assertEqual(snap['resolved']['self>p_owner']['text'], '阿澈')

    def test_apply_false_plans_without_writing_and_second_apply_skips(self):
        root = Path(self._tmp.name) / 'dry_run_fish'
        plan = seed_social_ledger(str(root), self.seed, apply=False)
        self.assertFalse(plan['apply'])
        self.assertFalse(plan['applied'])
        self.assertFalse(plan['skipped'])
        self.assertEqual(len(plan['planned']), 5)
        self.assertEqual(plan['events_written'], 0)
        self.assertFalse((root / 'state' / 'social').exists())
        applied = seed_social_ledger(str(root), self.seed, apply=True)
        self.assertTrue(applied['applied'])
        self.assertEqual(applied['events_written'], 5)
        events_path = root / 'state' / 'social' / 'events.jsonl'
        snap_path = root / 'state' / 'social' / 'snapshot.json'
        raw_events = events_path.read_bytes()
        raw_snap = snap_path.read_bytes()
        again = seed_social_ledger(str(root), self.seed, apply=True)
        self.assertTrue(again['skipped'])
        self.assertFalse(again['applied'])
        self.assertEqual(again['reason'], 'already_initialized')
        self.assertEqual(again['existing_events'], 5)
        self.assertEqual(events_path.read_bytes(), raw_events)
        self.assertEqual(snap_path.read_bytes(), raw_snap)
        # A dry-run on the now-existing ledger also reports already_initialized.
        dry_again = seed_social_ledger(str(root), self.seed, apply=False)
        self.assertTrue(dry_again['skipped'])
        self.assertEqual(dry_again['reason'], 'already_initialized')

    def test_explicit_owner_address_kinship_is_respected_in_ledger(self):
        seed = make_seed(owner_address='爸爸')
        self.assertTrue(fish_seed.validate_seed(seed)['ok'])
        rep = fish_seed.write_seed(seed, str(self.root), confirm=True)
        self.assertTrue(rep['ok'], rep)
        snap = json.loads((self.root / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        addr = list(snap['addresses'].values())[0]
        self.assertEqual(addr['direct'], '爸爸')
        self.assertEqual(addr['intro'], '这是阿澈，我的家人')
        self.assertEqual(resolve_owner(str(self.root))['text'], '爸爸')
        identity = (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8')
        self.assertNotIn('爸爸', identity)
        self.assertNotIn('阿澈', identity)
        self.assertIn('小满', identity)

    def test_write_seed_and_ledger_never_confirm_multi_alias_text(self):
        old = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人，也是她的主人。\n'
            '平时她会叫阿澈老爸、老爹或者爸爸。\n'
            '她要尊重用户的边界。'
        )
        seed = make_seed(
            identity_anchor='小满，住在电脑里那间小屋的女孩。阿澈是她的家人。',
            identity_text=old,
        )
        self.assertTrue(fish_seed.validate_seed(seed)['ok'])
        rep = fish_seed.write_seed(seed, str(self.root), confirm=True)
        self.assertTrue(rep['ok'], rep)
        self.assertTrue(rep['social']['applied'])
        snap = json.loads((self.root / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        owner = snap['persons']['p_owner']
        self.assertEqual(owner['current']['formal_name']['value'], '何晨')
        addr = list(snap['addresses'].values())[0]
        self.assertEqual(addr['direct'], '主人')
        self.assertEqual(addr['intro'], DEFAULT_INTRO)
        resolved = snap['resolved']['self>p_owner']
        self.assertEqual(resolved['text'], '主人')
        self.assertEqual(resolved['relation'], '家人')
        live = resolve_owner(str(self.root))
        self.assertEqual(live['text'], '主人')
        self.assertEqual(live['relation_kind'], 'family')
        for payload in (addr, resolved, live):
            raw = json.dumps(payload, ensure_ascii=False)
            for word in ('爸爸', '老爸', '老爹', '、', '或者', '／'):
                self.assertNotIn(word, raw)
        identity = (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8')
        anchor = (self.root / 'state' / 'persona' / 'identity_anchor.txt').read_text(encoding='utf-8')
        for word in ('爸爸', '老爸', '老爹', '阿澈', '主人', '家人', '或者'):
            self.assertNotIn(word, identity, word + ' -> ' + identity)
            self.assertNotIn(word, anchor, word + ' -> ' + anchor)
        self.assertIn('小满是一个虚拟女孩', identity)
        self.assertIn('尊重在意的人的边界', identity)
        self.assertIn('小满', anchor)
        # A direct seed_social_ledger call also resolves to the safe fallback facts.
        other = Path(self._tmp.name) / 'alias_ledger_fish'
        direct_res = seed_social_ledger(str(other), {'identity_text': old, 'identity_anchor': old}, apply=True)
        self.assertTrue(direct_res['applied'])
        direct_snap = json.loads((other / 'state' / 'social' / 'snapshot.json').read_text(encoding='utf-8'))
        direct_addr = list(direct_snap['addresses'].values())[0]
        self.assertEqual(direct_addr['direct'], '主人')
        self.assertEqual(resolve_owner(str(other))['text'], '主人')
        for word in ('爸爸', '老爸', '老爹', '、'):
            self.assertNotIn(word, json.dumps(direct_snap, ensure_ascii=False))
    def test_write_seed_requires_confirmation_and_writes_nothing(self):
        res = fish_seed.write_seed(self.seed, str(self.root), confirm=False)
        self.assertFalse(res['ok'])
        self.assertEqual(res['error'], 'confirmation_required')
        self.assertFalse(self.root.exists())


class LegacyPersonaFilesTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / 'legacy_fish'
        self.files = write_tree(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def test_plan_writes_nothing_and_apply_only_changes_persona_files(self):
        before = snapshot_tree(self.root)
        plan = sanitize_legacy_persona_files(str(self.root), apply=False)
        self.assertTrue(plan['ok'])
        self.assertFalse(plan['applied'])
        self.assertEqual(sorted(plan['changed']),
                         ['state/persona/identity.txt', 'state/persona/identity_anchor.txt'])
        self.assertEqual(snapshot_tree(self.root), before)
        self.assertFalse(plan['backups'])
        applied = sanitize_legacy_persona_files(str(self.root), backup=False, apply=True)
        self.assertTrue(applied['applied'])
        self.assertEqual(sorted(applied['written']), sorted(plan['changed']))
        self.assertFalse(applied['backups'])
        after = snapshot_tree(self.root)
        self.assertEqual(sorted(after), sorted(before))
        for rel in before:
            if rel in plan['changed']:
                self.assertNotEqual(after[rel], before[rel])
            else:
                self.assertEqual(after[rel], before[rel], rel)
        identity = (self.root / 'state' / 'persona' / 'identity.txt').read_text(encoding='utf-8')
        anchor = (self.root / 'state' / 'persona' / 'identity_anchor.txt').read_text(encoding='utf-8')
        self.assertNotIn('阿澈', identity)
        self.assertNotIn('阿澈', anchor)
        self.assertIn('小满', identity)
        self.assertIn('不编造别人的隐私', identity)
        self.assertIn('留意在意的人情绪的变化', identity)
        self.assertGreaterEqual(len(anchor), 10)
        # Idempotent second run: no changes, no writes, no backups.
        again = sanitize_legacy_persona_files(str(self.root), backup=True, apply=True)
        self.assertFalse(again['applied'])
        self.assertEqual(again['changed'], [])
        self.assertEqual(again['backups'], [])
        self.assertEqual(again['reason'], 'no_changes')
        self.assertEqual(snapshot_tree(self.root), after)

    def test_optional_backup_preserves_old_persona_content(self):
        before = snapshot_tree(self.root)
        plan_backup = sanitize_legacy_persona_files(str(self.root), backup=True, apply=False)
        self.assertEqual(sorted(plan_backup['changed']),
                         ['state/persona/identity.txt', 'state/persona/identity_anchor.txt'])
        self.assertEqual(plan_backup['backups'], [])
        self.assertEqual(snapshot_tree(self.root), before)
        res = sanitize_legacy_persona_files(str(self.root), backup=True, apply=True)
        self.assertTrue(res['applied'])
        self.assertEqual(len(res['backups']), 2)
        after = snapshot_tree(self.root)
        for rel in ('state/persona/identity.txt', 'state/persona/identity_anchor.txt'):
            for backup in res['backups']:
                if backup.endswith(Path(rel).name + '.bak') or Path(rel).name + '.bak-' in backup:
                    self.assertEqual(Path(backup).read_bytes(), before[rel])
                    break
            else:
                self.fail('missing backup for ' + rel)
        new_files = set(after) - set(before)
        self.assertEqual(len(new_files), 2)
        self.assertTrue(all('.bak-' in n for n in new_files))
        for rel in before:
            if rel in ('state/persona/identity.txt', 'state/persona/identity_anchor.txt'):
                self.assertNotEqual(after[rel], before[rel])
            else:
                self.assertEqual(after[rel], before[rel])

    def test_legacy_cleanup_removes_multi_clause_alias_residue(self):
        old = (
            '小满是一个虚拟女孩。\n'
            '阿澈是她的家人，也是她的主人。\n'
            '平时她会叫阿澈爸爸，或者老爸。\n'
            '她要尊重用户的边界。'
        )
        identity_path = self.root / 'state' / 'persona' / 'identity.txt'
        anchor_path = self.root / 'state' / 'persona' / 'identity_anchor.txt'
        identity_path.write_text(old, encoding='utf-8')
        anchor_path.write_text('小满，住在电脑里那间小屋的女孩。', encoding='utf-8')
        before = snapshot_tree(self.root)
        res = sanitize_legacy_persona_files(str(self.root), backup=True, apply=True)
        self.assertTrue(res['applied'])
        self.assertEqual(res['changed'], ['state/persona/identity.txt'])
        self.assertEqual(res['written'], ['state/persona/identity.txt'])
        self.assertEqual(len(res['backups']), 1)
        self.assertEqual(Path(res['backups'][0]).read_text(encoding='utf-8'), old)
        cleaned = identity_path.read_text(encoding='utf-8')
        for banned in ('爸爸', '老爸', '阿澈', '主人', '家人', '用户', '或者'):
            self.assertNotIn(banned, cleaned)
        self.assertIn('小满是一个虚拟女孩', cleaned)
        self.assertIn('尊重在意的人的边界', cleaned)
        self.assertEqual(anchor_path.read_text(encoding='utf-8'), before['state/persona/identity_anchor.txt'].decode('utf-8'))
        after = snapshot_tree(self.root)
        for rel, data in before.items():
            if rel == 'state/persona/identity.txt':
                self.assertNotEqual(after[rel], data)
            else:
                self.assertEqual(after[rel], data, rel)
        again = sanitize_legacy_persona_files(str(self.root), backup=True, apply=True)
        self.assertFalse(again['applied'])
        self.assertEqual(again['changed'], [])
        self.assertEqual(snapshot_tree(self.root), after)

    def test_missing_persona_files_are_reported_without_crashing(self):
        empty = Path(self._tmp.name) / 'empty_root'
        empty.mkdir()
        res = sanitize_legacy_persona_files(str(empty), apply=True)
        self.assertTrue(res['ok'])
        self.assertFalse(res['applied'])
        self.assertEqual(sorted(res['missing']),
                         ['state/persona/identity.txt', 'state/persona/identity_anchor.txt'])
        self.assertEqual(res['changed'], [])
        self.assertEqual(snapshot_tree(empty), {})


if __name__ == '__main__':
    unittest.main()
