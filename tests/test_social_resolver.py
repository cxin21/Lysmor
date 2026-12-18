# -*- coding: utf-8 -*-
"""Address / owner resolver: priority, learned certainty, neutral fallbacks, tamper healing."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIFEKERNEL = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LIFEKERNEL) not in sys.path:
    sys.path.insert(0, str(LIFEKERNEL))

from social import (
    AuthorityError, SocialStore, canonical_snapshot_bytes, resolve_address, resolve_owner,
)


class SocialResolverTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.store = SocialStore(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def _seed_owner(self, name='阿澈'):
        s = self.store
        s.create_person(writer='preset', display_name=name, person_id='p_owner', is_owner=True, basis='init')
        s.record_claim('person', 'p_owner', 'formal_name', name, layer='confirmed', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_owner', kind='family', layer='confirmed', writer='preset', basis='init')
        s.set_address(addressee='p_owner', direct=name, intro='这是%s，我的家人' % name, writer='preset', basis='init')

    def test_no_snapshot_returns_neutral_without_writing(self):
        r = resolve_address(self.root, addressee='p_unknown')
        self.assertEqual(r['text'], '对方')
        self.assertEqual(r['direct_certainty'], 'none')
        self.assertTrue(r['neutral'])
        self.assertIsNone(r['direct'])
        self.assertIsNone(r['intro'])
        self.assertIsNone(r['relation'])
        self.assertEqual(r['source'], 'none')
        self.assertEqual(r['relation_certainty'], 'none')
        o = resolve_owner(self.root)
        self.assertEqual(o, {'text': '你', 'direct_certainty': 'none', 'neutral': True, 'intro': None, 'relation': None})
        r2 = resolve_address(self.root)
        self.assertEqual(r2['text'], '你')
        self.assertTrue(r2['neutral'])
        # resolving must not create state/social or any files on an unmigrated root
        self.assertFalse(os.path.exists(os.path.join(self.root, 'state', 'social')))
        self.assertEqual(list(Path(self.root).rglob('*')), [])

    def test_owner_resolution_and_resolved_projection(self):
        self._seed_owner()
        snap = self.store.read_snapshot()
        self.assertEqual(snap['owner_id'], 'p_owner')
        expected = snap['resolved']['self>p_owner']
        self.assertEqual(expected['direct'], '阿澈')
        self.assertEqual(expected['direct_certainty'], 'confirmed')
        self.assertEqual(expected['text'], '阿澈')
        self.assertEqual(expected['intro'], '这是阿澈，我的家人')
        self.assertEqual(expected['intro_certainty'], 'confirmed')
        self.assertEqual(expected['relation'], '家人')
        self.assertEqual(expected['relation_kind'], 'family')
        self.assertEqual(expected['relation_certainty'], 'confirmed')
        self.assertEqual(expected['source'], 'preset')
        self.assertFalse(expected['neutral'])
        self.assertEqual(resolve_owner(self.root), expected)
        self.assertEqual(resolve_address(self.root, addressee='p_owner'), expected)
        self.assertEqual(resolve_address(self.root), expected)
        # returned dict is a copy, caller mutation cannot affect snapshot
        r = resolve_address(self.root, addressee='p_owner')
        r['text'] = 'mutated'
        self.assertEqual(resolve_address(self.root, addressee='p_owner')['text'], '阿澈')
        # unknown addressee is neutral even when the owner exists
        u = resolve_address(self.root, addressee='p_missing')
        self.assertEqual(u['text'], '对方')
        self.assertEqual(u['direct_certainty'], 'none')
        self.assertTrue(u['neutral'])
        self.assertIsNone(u['intro'])
        self.assertIsNone(u['relation'])

    def test_direct_priority_owner_preset_learned_and_locks(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='intro')
        # only learned address -> learned certainty, neutral False, intro not synthesised
        s.set_address(addressee='p_z', direct='老张', intro='这是我认识的张叔', formal=False, layer='learned', writer='self', basis='日常叫法')
        snap = s.read_snapshot()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['direct'], '老张')
        self.assertEqual(res['text'], '老张')
        self.assertEqual(res['direct_certainty'], 'learned')
        self.assertEqual(res['source'], 'learned')
        self.assertFalse(res['neutral'])
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        self.assertIsNone(res['relation'])
        self.assertEqual(res['relation_certainty'], 'none')
        # preset confirmed beats learned
        s.set_address(addressee='p_z', direct='张叔', intro='这是张叔，我的朋友', writer='preset', basis='legacy')
        snap = s.read_snapshot()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        self.assertEqual(res['intro'], '这是张叔，我的朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(res['source'], 'preset')
        # newer learned still does not override preset confirmed
        s.set_address(addressee='p_z', direct='老张头', layer='learned', writer='self', basis='更熟')
        res = s.read_snapshot()['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔')
        self.assertEqual(res['source'], 'preset')
        # owner confirmed beats preset confirmed and locks
        own = s.set_address(addressee='p_z', direct='张叔父', intro='这是张叔父，我家的老朋友', writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔父')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        self.assertEqual(res['intro'], '这是张叔父，我家的老朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(res['source'], 'owner')
        self.assertFalse(res['neutral'])
        self.assertIsNone(snap['locks'].get('address:ignored'))
        lock = s.read_snapshot()['locks']['person:p_z:formal_address']
        self.assertEqual(lock, {'value': '张叔父', 'event_id': own['id'], 'at': own['recorded_at'], 'by': 'owner'})
        # newer learned after owner correction still returns owner confirmed
        s.set_address(addressee='p_z', direct='张爷爷', layer='learned', writer='self', basis='听叫法')
        res = s.read_snapshot()['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔父')
        self.assertEqual(res['source'], 'owner')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        # preset rollback rejected and writes nothing; same value skips idempotently
        n = len(s.events())
        raw = Path(s.events_path).read_bytes()
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='张叔', writer='preset', basis='rerun')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', intro='这是张叔，我的朋友', writer='preset', basis='rerun')
        same = s.set_address(addressee='p_z', direct='张叔父', writer='preset', basis='rerun')
        self.assertEqual(same['id'], own['id'])
        self.assertEqual(len(s.events()), n)
        self.assertEqual(Path(s.events_path).read_bytes(), raw)
        # owner correction again updates lock and resolution; the newer owner
        # record has no intro and must not fall back to the older owner intro
        own2 = s.set_address(addressee='p_z', direct='张伯', writer='owner', basis='owner_explicit')
        snap = s.read_snapshot()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张伯')
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['value'], '张伯')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['event_id'], own2['id'])
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='张叔父', writer='preset', basis='rerun')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_z']['direct'], '张伯')
        # a separate person with only preset confirmed + learned: preset still wins
        s.create_person(writer='owner', display_name='邻居', person_id='p_n', basis='intro')
        s.set_address(addressee='p_n', direct='邻居大叔', writer='preset', basis='legacy')
        s.set_address(addressee='p_n', direct='王阿姨', layer='learned', writer='self', basis='叫法')
        res_n = s.read_snapshot()['resolved']['self>p_n']
        self.assertEqual(res_n['direct'], '邻居大叔')
        self.assertEqual(res_n['source'], 'preset')
        self.assertEqual(res_n['direct_certainty'], 'confirmed')
        self.assertIsNone(res_n['intro'])

    def test_intro_confirmed_only_and_relation_priority(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='老李', person_id='p_l', basis='intro')
        # learned intro is never surfaced as intro
        s.set_address(addressee='p_l', direct='老李', intro='我朋友', layer='learned', writer='self', basis='x')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        self.assertEqual(res['direct_certainty'], 'learned')
        # confirmed preset intro supplies intro
        s.set_address(addressee='p_l', direct='李叔', intro='这是李叔，我的邻居', writer='preset', basis='legacy')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertEqual(res['intro'], '这是李叔，我的邻居')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        # M-6: direct and intro are independent fields.  An owner intro-only
        # record inherits the effective preset-confirmed direct and keeps the
        # coherent intro instead of wiping the address to neutral.
        s.set_address(addressee='p_l', intro='这是李叔，我家的老朋友', writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertEqual(res['direct'], '李叔')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        self.assertEqual(res['source'], 'owner')
        self.assertEqual(res['intro'], '这是李叔，我家的老朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        # owner providing both fields keeps the intro when names/relation agree
        s.set_address(addressee='p_l', direct='李叔', intro='这是李叔，我家的老朋友', writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertEqual(res['intro'], '这是李叔，我家的老朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(res['direct'], '李叔')
        self.assertEqual(res['source'], 'owner')
        # relation: learned only -> learned; confirmed preset overrides; newer learned does not
        s.add_relation(from_id='self', to_id='p_l', kind='neighbor', layer='learned', writer='self', basis='住附近')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertEqual(res['relation'], '邻居')
        self.assertEqual(res['relation_kind'], 'neighbor')
        self.assertEqual(res['relation_certainty'], 'learned')
        s.add_relation(from_id='self', to_id='p_l', kind='friend', layer='confirmed', writer='preset', basis='legacy')
        s.add_relation(from_id='self', to_id='p_l', kind='colleague', layer='learned', writer='self', basis='guess')
        res = s.read_snapshot()['resolved']['self>p_l']
        self.assertEqual(res['relation'], '朋友')
        self.assertEqual(res['relation_kind'], 'friend')
        self.assertEqual(res['relation_certainty'], 'confirmed')
        # relation mapping sanity for every documented kind
        mapping = {'family': '家人', 'friend': '朋友', 'colleague': '同事', 'neighbor': '邻居',
                   'classmate': '同学', 'acquaintance': '认识的人', 'partner': '伴侣', 'other': '其他'}
        for i, (kind, zh) in enumerate(mapping.items()):
            pid = 'p_kind_%d' % i
            s.create_person(writer='owner', display_name='人%d' % i, person_id=pid, basis='x')
            s.add_relation(from_id='self', to_id=pid, kind=kind, layer='learned', writer='self', basis='x')
            self.assertEqual(s.read_snapshot()['resolved']['self>' + pid]['relation'], zh)

    def test_stale_intro_hidden_after_direct_or_relation_correction(self):
        self._seed_owner()
        s = self.store
        # baseline legal intro passes
        res = s.read_snapshot()['resolved']['self>p_owner']
        self.assertEqual(res['intro'], '这是阿澈，我的家人')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        # owner changes only direct: old intro no longer contains any current
        # effective name and must be dropped from resolved
        s.set_address(addressee='p_owner', direct='小澈', writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_owner']
        self.assertEqual(res['direct'], '小澈')
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        # owner provides a coherent new intro with the current relation label
        s.set_address(addressee='p_owner', direct='小澈', intro='这是小澈，我的家人',
                      writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_owner']['intro'], '这是小澈，我的家人')
        # owner changes only relation: old family wording conflicts and is hidden
        s.add_relation(from_id='self', to_id='p_owner', kind='friend', layer='confirmed',
                       writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_owner']
        self.assertEqual(res['relation'], '朋友')
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        # a confirmed relation requires its Chinese label in the intro
        s.set_address(addressee='p_owner', direct='小澈', intro='这是小澈，我的同事',
                      writer='owner', basis='owner_explicit')
        self.assertIsNone(s.read_snapshot()['resolved']['self>p_owner']['intro'])
        s.set_address(addressee='p_owner', direct='小澈', intro='这是小澈，我的朋友',
                      writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_owner']['intro'], '这是小澈，我的朋友')
        # intro containing the current relation label plus a conflicting word is hidden
        s.set_address(addressee='p_owner', direct='小澈', intro='这是小澈，我的朋友也是家人',
                      writer='owner', basis='owner_explicit')
        self.assertIsNone(s.read_snapshot()['resolved']['self>p_owner']['intro'])
        # learned direct sits below confirmed owner direct and keeps coherent intro
        s.set_address(addressee='p_owner', direct='阿澈', intro='这是阿澈，我的朋友',
                      writer='owner', basis='owner_explicit')
        s.set_address(addressee='p_owner', direct='澈宝', layer='learned', writer='self', basis='heard')
        res = s.read_snapshot()['resolved']['self>p_owner']
        self.assertEqual(res['direct'], '阿澈')
        self.assertEqual(res['intro'], '这是阿澈，我的朋友')

    def test_intro_accepts_effective_formal_name_and_owner_field_exclusivity(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='小明', person_id='p_m', basis='owner')
        s.record_claim('person', 'p_m', 'formal_name', '小明', layer='confirmed', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_m', kind='friend', layer='confirmed', writer='preset', basis='init')
        # intro may legitimately use formal_name/display_name instead of direct
        s.set_address(addressee='p_m', direct='明明', intro='这是小明，我的朋友', writer='preset', basis='init')
        res = s.read_snapshot()['resolved']['self>p_m']
        self.assertEqual(res['direct'], '明明')
        self.assertEqual(res['intro'], '这是小明，我的朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        # aliases are valid intro names too
        s.update_person('p_m', {'aliases': ['阿明']}, writer='owner', basis='owner_edit')
        s.set_address(addressee='p_m', direct='明明', intro='这是阿明，我的朋友', writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_m']['intro'], '这是阿明，我的朋友')
        # an intro naming no current effective name is stale and dropped
        s.set_address(addressee='p_m', direct='明明', intro='这是旧名字，我的朋友', writer='owner', basis='owner_explicit')
        self.assertIsNone(s.read_snapshot()['resolved']['self>p_m']['intro'])
        # owner direct-only update drops old intro (no fallback to owner/preset)
        s.set_address(addressee='p_m', direct='明明', intro='这是阿明，我的朋友', writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_m']['intro'], '这是阿明，我的朋友')
        s.set_address(addressee='p_m', direct='明明哥', writer='owner', basis='owner_explicit')
        res = s.read_snapshot()['resolved']['self>p_m']
        self.assertEqual(res['direct'], '明明哥')
        self.assertIsNone(res['intro'])
        # explicit clear_intro with a new direct keeps direct and clears intro
        s.set_address(addressee='p_m', direct='明明哥', intro='这是阿明，我的朋友', writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_m']['intro'], '这是阿明，我的朋友')
        cleared = s.set_address(addressee='p_m', direct='明明哥', clear_intro=True, writer='owner', basis='owner_explicit')
        self.assertTrue(cleared['payload']['clear_intro'])
        res = s.read_snapshot()['resolved']['self>p_m']
        self.assertEqual(res['direct'], '明明哥')
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        # learned address never supplies intro, and no confirmed owner/preset
        # record means learned direct is used without intro
        s.create_person(writer='owner', display_name='阿土', person_id='p_t', basis='owner')
        s.set_address(addressee='p_t', direct='土土', intro='这是土土，我的朋友', layer='learned', writer='self', basis='heard')
        res = s.read_snapshot()['resolved']['self>p_t']
        self.assertEqual(res['direct'], '土土')
        self.assertEqual(res['direct_certainty'], 'learned')
        self.assertIsNone(res['intro'])
        # learned relation that conflicts with a confirmed intro hides the intro
        s.create_person(writer='owner', display_name='阿水', person_id='p_w', basis='owner')
        s.set_address(addressee='p_w', direct='阿水', intro='这是阿水，我的朋友', writer='preset', basis='init')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_w']['intro'], '这是阿水，我的朋友')
        s.add_relation(from_id='self', to_id='p_w', kind='neighbor', layer='learned', writer='self', basis='guess')
        self.assertIsNone(s.read_snapshot()['resolved']['self>p_w']['intro'])

    def test_tampered_snapshot_healed_and_corrupt_ledger_degrades(self):
        self._seed_owner()
        s = self.store
        canonical = Path(s.snapshot_path).read_bytes()
        # hand-edit the cached snapshot while keeping revision/digest unchanged
        bad = json.loads(canonical.decode('utf-8'))
        bad['resolved']['self>p_owner']['direct'] = '老爸'
        bad['resolved']['self>p_owner']['text'] = '老爸'
        bad['resolved']['self>p_owner']['direct_certainty'] = 'confirmed'
        Path(s.snapshot_path).write_text(json.dumps(bad, ensure_ascii=False), encoding='utf-8')
        o = resolve_owner(self.root)
        self.assertEqual(o['text'], '阿澈')
        self.assertEqual(o['direct'], '阿澈')
        self.assertNotEqual(o['text'], '老爸')
        self.assertEqual(Path(s.snapshot_path).read_bytes(), canonical)
        # corrupt snapshot JSON
        Path(s.snapshot_path).write_text('<<<corrupt>>>', encoding='utf-8')
        self.assertEqual(resolve_owner(self.root)['text'], '阿澈')
        self.assertEqual(Path(s.snapshot_path).read_bytes(), canonical)
        # missing snapshot
        os.unlink(s.snapshot_path)
        self.assertEqual(resolve_owner(self.root)['direct'], '阿澈')
        self.assertEqual(Path(s.snapshot_path).read_bytes(), canonical)
        # corrupt ledger -> resolver degrades to neutral, never raises
        with open(s.events_path, 'ab') as f:
            f.write(b'{broken ledger line\n')
        o = resolve_owner(self.root)
        self.assertEqual(o, {'text': '你', 'direct_certainty': 'none', 'neutral': True, 'intro': None, 'relation': None})
        r = resolve_address(self.root, addressee='p_owner')
        self.assertEqual(r['text'], '对方')
        self.assertTrue(r['neutral'])
        self.assertEqual(r['direct_certainty'], 'none')

    def test_merged_and_deleted_targets(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.create_person(writer='owner', display_name='张建国', person_id='p_dup', basis='x')
        s.set_address(addressee='p_dup', direct='建国', layer='learned', writer='self', basis='叫法')
        s.set_address(addressee='p_z', direct='张叔', layer='learned', writer='self', basis='叫法')
        m = s.merge_persons(['p_dup'], 'p_z', writer='owner', basis='same')
        snap = s.read_snapshot()
        self.assertIn('self>p_z', snap['resolved'])
        self.assertNotIn('self>p_dup', snap['resolved'])
        # querying a merged source follows to the surviving target
        r = resolve_address(self.root, addressee='p_dup')
        self.assertEqual(r['addressee'], 'p_z')
        self.assertEqual(r['direct'], snap['resolved']['self>p_z']['direct'])
        s.split_merge(m['id'], writer='owner', reason='undo')
        snap = s.read_snapshot()
        self.assertIn('self>p_dup', snap['resolved'])
        self.assertEqual(snap['resolved']['self>p_dup']['direct'], '建国')
        self.assertEqual(snap['resolved']['self>p_dup']['direct_certainty'], 'learned')
        # deleted person resolves to neutral and is not mentioned in resolved
        s.delete_person('p_dup', writer='owner', basis='privacy')
        snap = s.read_snapshot()
        self.assertNotIn('self>p_dup', snap['resolved'])
        r = resolve_address(self.root, addressee='p_dup')
        self.assertTrue(r['neutral'])
        self.assertEqual(r['text'], '对方')
        self.assertEqual(r['direct_certainty'], 'none')
        self.assertIsNone(r['intro'])
        self.assertIsNone(r['relation'])

    def test_non_default_context(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.set_address(addressee='p_z', direct='张叔', layer='learned', writer='self', basis='日常')
        s.set_address(addressee='p_z', context='formal', direct='张先生', formal=True, writer='owner', basis='正式场合')
        r_default = resolve_address(self.root, addressee='p_z')
        self.assertEqual(r_default['direct'], '张叔')
        self.assertEqual(r_default['direct_certainty'], 'learned')
        r_formal = resolve_address(self.root, addressee='p_z', context='formal')
        self.assertEqual(r_formal['context'], 'formal')
        self.assertEqual(r_formal['direct'], '张先生')
        self.assertEqual(r_formal['direct_certainty'], 'confirmed')
        self.assertEqual(r_formal['source'], 'owner')
        # unknown addressee in any context falls back neutrally
        r = resolve_address(self.root, addressee='p_none', context='formal')
        self.assertTrue(r['neutral'])
        self.assertEqual(r['text'], '对方')

    def test_m6_intro_only_and_clear_intro_keep_confirmed_direct(self):
        self._seed_owner()
        s = self.store
        s.create_person(writer='owner', display_name='小澈', person_id='p_c', basis='owner')
        s.record_claim('person', 'p_c', 'formal_name', '小澈', layer='confirmed', writer='owner', basis='x')
        s.add_relation(from_id='self', to_id='p_c', kind='friend', layer='confirmed', writer='owner', basis='x')
        s.set_address(addressee='p_c', direct='小澈', intro='这是小澈，我的朋友',
                      writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['resolved']['self>p_c']['direct'], '小澈')
        # owner updates only intro: existing confirmed direct is inherited
        ev = s.set_address(addressee='p_c', intro='这是小澈，我的老朋友',
                           writer='owner', basis='owner_update_intro')
        self.assertEqual(ev['payload']['direct'], '小澈')
        self.assertEqual(ev['payload']['intro'], '这是小澈，我的老朋友')
        snap = s.read_snapshot()
        res = snap['resolved']['self>p_c']
        self.assertEqual(res['direct'], '小澈')
        self.assertEqual(res['text'], '小澈')
        self.assertFalse(res['neutral'])
        self.assertEqual(res['intro'], '这是小澈，我的老朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(res['relation'], '朋友')
        self.assertEqual(res['source'], 'owner')
        # clear_intro alone must keep the confirmed direct as well
        ev2 = s.set_address(addressee='p_c', clear_intro=True,
                            writer='owner', basis='owner_clear_intro')
        self.assertEqual(ev2['payload']['direct'], '小澈')
        self.assertTrue(ev2['payload']['clear_intro'])
        snap2 = s.read_snapshot()
        res2 = snap2['resolved']['self>p_c']
        self.assertEqual(res2['direct'], '小澈')
        self.assertEqual(res2['text'], '小澈')
        self.assertFalse(res2['neutral'])
        self.assertIsNone(res2['intro'])
        self.assertEqual(res2['intro_certainty'], 'none')
        self.assertEqual(snap2['locks']['person:p_c:formal_address']['value'], '小澈')
        self.assertIsNone(snap2['locks']['person:p_c:intro_formal']['value'])
        # resolve_owner path has the same semantics for the owner record
        s.set_address(addressee='p_owner', intro='这是阿澈，我的家人呀',
                      writer='owner', basis='owner_update_intro')
        own = resolve_owner(self.root)
        self.assertEqual(own['direct'], '阿澈')
        self.assertEqual(own['intro'], '这是阿澈，我的家人呀')
        s.set_address(addressee='p_owner', clear_intro=True,
                      writer='owner', basis='owner_clear_intro')
        own2 = resolve_owner(self.root)
        self.assertEqual(own2['direct'], '阿澈')
        self.assertEqual(own2['text'], '阿澈')
        self.assertFalse(own2['neutral'])
        self.assertIsNone(own2['intro'])
        self.assertEqual(own2['intro_certainty'], 'none')
        # preset confirmed partial update also inherits the existing direct
        s.create_person(writer='owner', display_name='小北', person_id='p_b', basis='owner')
        s.set_address(addressee='p_b', direct='北北', intro='这是北北，我的邻居',
                      writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_b', kind='neighbor', layer='confirmed',
                       writer='preset', basis='init')
        ev3 = s.set_address(addressee='p_b', intro='这是北北，我的好邻居',
                            writer='preset', basis='rerun')
        self.assertEqual(ev3['payload']['direct'], '北北')
        res3 = s.read_snapshot()['resolved']['self>p_b']
        self.assertEqual(res3['direct'], '北北')
        self.assertEqual(res3['intro'], '这是北北，我的好邻居')


if __name__ == '__main__':
    unittest.main()
