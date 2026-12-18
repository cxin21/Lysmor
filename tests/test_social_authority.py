# -*- coding: utf-8 -*-
"""Social authority matrix: writer × layer permissions, locks, proposals, lifecycle."""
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
    AuthorityError, NotFoundError, SocialError, SocialStore, ValidationError,
)


class SocialAuthorityTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        os.makedirs(os.path.join(self.root, 'state', 'persona'), exist_ok=True)
        with open(os.path.join(self.root, 'state', 'persona', 'identity.txt'), 'w', encoding='utf-8') as f:
            f.write('小满是阿澈的家人。\n')
        self.store = SocialStore(self.root)
        s = self.store
        s.create_person(writer='preset', display_name='阿澈', person_id='p_owner', is_owner=True, basis='init')
        s.record_claim('person', 'p_owner', 'formal_name', '阿澈', layer='confirmed', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_owner', kind='family', layer='confirmed', writer='preset', basis='init')
        s.set_address(addressee='p_owner', direct='阿澈', intro='这是阿澈，我的家人', writer='preset', basis='init')

    def tearDown(self):
        self._tmp.cleanup()

    def _snap(self):
        return self.store.read_snapshot()

    def _n_events(self):
        return len(self.store.events())

    def _ledger_bytes(self):
        return Path(self.store.events_path).read_bytes()

    def test_self_person_creation_limits(self):
        s = self.store
        # self cannot create a non-provisional person
        with self.assertRaises(AuthorityError):
            s.create_person(writer='self', display_name='陌生人', provisional=False, basis='met')
        # self cannot create an owner
        with self.assertRaises(AuthorityError):
            s.create_person(writer='self', display_name='假主人', provisional=True, is_owner=True, basis='met')
        # self must supply provenance
        with self.assertRaises(AuthorityError):
            s.create_person(writer='self', display_name='门口阿姨', provisional=True)
        with self.assertRaises(AuthorityError):
            s.create_person(writer='self', display_name='门口阿姨', provisional=True, basis='   ')
        # agent cannot create persons directly
        with self.assertRaises(AuthorityError):
            s.create_person(writer='agent', display_name='候选', basis='x')
        # self CAN create a provisional acquaintance card with provenance
        ev = s.create_person(writer='self', display_name='门口那位阿姨', provisional=None, basis='在小区门口遇到')
        pid = ev['payload']['person_id']
        self.assertTrue(ev['payload']['provisional'])
        self.assertFalse(ev['payload']['is_owner'])
        self.assertRegex(pid, r'^p_[0-9a-f]{12}$')
        p = self._snap()['persons'][pid]
        self.assertTrue(p['provisional'])
        self.assertFalse(p['is_owner'])
        self.assertEqual(p['display_name'], '门口那位阿姨')
        # self cannot patch persons, archive, restore, merge, split, delete or decide
        with self.assertRaises(AuthorityError):
            s.update_person(pid, {'display_name': '阿姨'}, writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.archive_person(pid, writer='self')
        with self.assertRaises(AuthorityError):
            s.merge_persons([pid], 'p_owner', writer='self')
        with self.assertRaises(AuthorityError):
            s.delete_person(pid, writer='self')
        # agent cannot patch either
        with self.assertRaises(AuthorityError):
            s.update_person(pid, {'display_name': '阿姨'}, writer='agent', basis='x')

    def test_owner_uniqueness(self):
        s = self.store
        with self.assertRaises(AuthorityError):
            s.create_person(writer='owner', display_name='第二主人', person_id='p_owner2', is_owner=True, basis='x')
        with self.assertRaises(AuthorityError):
            s.create_person(writer='preset', display_name='第二主人', person_id='p_owner2', is_owner=True, basis='x')
        s.create_person(writer='owner', display_name='朋友', person_id='p_friend', basis='x')
        with self.assertRaises(AuthorityError):
            s.update_person('p_friend', {'is_owner': True}, writer='owner', basis='x')
        with self.assertRaises(AuthorityError):
            s.update_person('p_owner', {'is_owner': True}, writer='preset', basis='x')

    def test_claim_layer_writer_matrix(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='intro')
        # self: confirmed rejected; learned hard / unknown rejected; learned soft allowed
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'impression', '挺好', layer='confirmed', writer='self', basis='x')
        for hard in ('formal_name', 'kinship', 'owner_relation', 'is_owner', 'boundary',
                     'formal_address', 'intro_formal', 'mystery_unknown_field'):
            with self.assertRaises(AuthorityError):
                s.record_claim('person', 'p_z', hard, 'x', layer='learned', writer='self', basis='x')
        ev = s.record_claim('person', 'p_z', 'impression', '笑起来很和气', layer='learned', writer='self',
                            basis='亲眼所见', confidence=0.8,
                            evidence=[{'type': 'life_event', 'id': 'le_1'}])
        self.assertEqual(ev['kind'], 'claim.recorded')
        ev2 = s.record_claim('person', 'p_z', 'closeness', 3, layer='learned', writer='self', basis='熟了')
        ev3 = s.record_claim('person', 'p_z', 'shared_experience', '一起修过自行车', layer='learned', writer='self', basis='经历')
        self.assertEqual(ev2['seq'], ev['seq'] + 1)
        self.assertEqual(ev3['seq'], ev2['seq'] + 1)
        # self may PROPOSE hard facts
        prop = s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='proposed', writer='self', basis='听他说')
        snap = self._snap()
        self.assertNotIn('formal_name', snap['persons']['p_z']['current'])
        self.assertEqual(len(snap['proposals']), 1)
        self.assertEqual(snap['proposals'][0]['status'], 'pending')
        self.assertEqual(snap['proposals'][0]['layer'], 'proposed')
        self.assertEqual(prop['payload']['layer'], 'proposed')
        # self about self: confirmed rejected, proposed allowed; agent cannot touch self persona
        with self.assertRaises(AuthorityError):
            s.record_claim('self', 'self', 'boundary', '新底线', layer='confirmed', writer='self', basis='x')
        self.assertEqual(s.record_claim('self', 'self', 'boundary', '新底线', layer='proposed', writer='self', basis='x')['kind'], 'claim.recorded')
        with self.assertRaises(AuthorityError):
            s.record_claim('self', 'self', 'boundary', '新底线', layer='proposed', writer='agent', basis='x')
        # agent: cannot write learned/confirmed directly, can propose
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'impression', '模型推断', layer='learned', writer='agent', basis='x')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='confirmed', writer='agent', basis='x')
        prop2 = s.propose_claim('person', 'p_z', 'kinship', '邻居', writer='agent', basis='推断', confidence=0.4,
                               evidence=[{'type': 'memory', 'id': 'mem_9'}])
        self.assertEqual(prop2['writer'], 'agent')
        self.assertEqual(prop2['confidence'], 0.4)
        # 3 pending proposals: agent's kinship claim, self's formal_name claim, self's self-boundary proposal
        self.assertEqual(len(self._snap()['proposals']), 3)
        # preset/owner cannot write proposed layer
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'kinship', '朋友', layer='proposed', writer='owner', basis='x')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'kinship', '朋友', layer='proposed', writer='preset', basis='x')
        # agent cannot retract
        with self.assertRaises(AuthorityError):
            s.retract_claim(ev['payload']['claim_id'], writer='agent', reason='x')
        # owner can write learned (e.g. own observation) and preset can write learned
        s.record_claim('person', 'p_z', 'recent', '最近在学书法', layer='learned', writer='owner', basis='owner said')
        s.record_claim('person', 'p_z', 'nickname_heard', '老张头', layer='learned', writer='preset', basis='legacy')
        # preset confirmed still works where no owner lock exists
        s.record_claim('person', 'p_z', 'kinship', '邻居', layer='confirmed', writer='preset', basis='init')
        self.assertEqual(self._snap()['persons']['p_z']['current']['kinship']['value'], '邻居')

    def test_relation_and_address_layer_matrix(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        # relation matrix
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='confirmed', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='confirmed', writer='agent', basis='x')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='learned', writer='agent', basis='x')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='proposed', writer='owner', basis='x')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='proposed', writer='preset', basis='x')
        rl = s.add_relation(from_id='self', to_id='p_z', kind='neighbor', layer='learned', writer='self', basis='常碰见')
        self.assertEqual(rl['kind'], 'relation.asserted')
        rp = s.propose_relation(from_id='self', to_id='p_z', kind='friend', writer='agent', basis='推测')
        self.assertEqual(rp['payload']['layer'], 'proposed')
        snap = self._snap()
        resolved = snap['resolved']['self>p_z']
        self.assertEqual(resolved['relation_kind'], 'neighbor')
        self.assertEqual(resolved['relation_certainty'], 'learned')
        self.assertEqual(len([p for p in snap['proposals'] if p['kind'] == 'relation']), 1)
        # address matrix
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='老张', layer='confirmed', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='老张', layer='confirmed', writer='agent', basis='x')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='老张', layer='learned', writer='agent', basis='x')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='老张', layer='proposed', writer='owner', basis='x')
        s.set_address(addressee='p_z', direct='张叔', layer='learned', writer='self', basis='听人这么叫')
        snap = self._snap()
        self.assertEqual(snap['resolved']['self>p_z']['direct'], '张叔')
        self.assertEqual(snap['resolved']['self>p_z']['direct_certainty'], 'learned')
        self.assertEqual(snap['resolved']['self>p_z']['source'], 'learned')
        # proposed address never enters current / resolved
        s.set_address(addressee='p_z', direct='张哥', layer='proposed', writer='agent', basis='猜测')
        self.assertEqual(self._snap()['resolved']['self>p_z']['direct'], '张叔')
        # validation: bad speaker, missing values
        with self.assertRaises(ValidationError):
            s.set_address(addressee='p_z', speaker='other', direct='x', layer='learned', writer='self')
        with self.assertRaises(ValidationError):
            s.set_address(addressee='p_z', layer='learned', writer='self')
        with self.assertRaises(NotFoundError):
            s.set_address(addressee='p_missing', direct='x', layer='learned', writer='self')

    def test_owner_correction_lock_claims(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='confirmed', writer='preset', basis='init')
        # owner correction immediately takes effect and creates a lock
        corr = s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='confirmed', writer='owner',
                              basis='owner_explicit')
        snap = self._snap()
        cur = snap['persons']['p_z']['current']['formal_name']
        self.assertEqual(cur['value'], '张建国')
        self.assertEqual(cur['writer'], 'owner')
        self.assertTrue(cur['locked'])
        self.assertEqual(snap['persons']['p_z']['claims']['formal_name'][0]['status'], 'superseded')
        self.assertEqual(cur['supersedes'], snap['persons']['p_z']['claims']['formal_name'][0]['id'])
        lock = snap['locks']['person:p_z:formal_name']
        self.assertEqual(lock['value'], '张建国')
        self.assertEqual(lock['by'], 'owner')
        self.assertEqual(lock['event_id'], corr['id'])
        before = self._ledger_bytes()
        n_before = self._n_events()
        # preset re-run with the old value: different value -> AuthorityError, nothing written
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='confirmed', writer='preset', basis='rerun')
        self.assertEqual(self._n_events(), n_before)
        self.assertEqual(self._ledger_bytes(), before)
        self.assertEqual(self._snap()['persons']['p_z']['current']['formal_name']['value'], '张建国')
        # preset re-run with the same (corrected) value: idempotent skip, no new event
        same = s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='confirmed', writer='preset', basis='rerun')
        self.assertEqual(same['id'], corr['id'])
        self.assertEqual(self._n_events(), n_before)
        self.assertEqual(self._ledger_bytes(), before)
        # self/agent cannot overwrite with confirmed; self learned hard rejected; agent only proposes
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='confirmed', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='learned', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='confirmed', writer='agent', basis='x')
        opp = s.propose_claim('person', 'p_z', 'formal_name', '张叔', writer='agent', basis='旧记忆', confidence=0.9)
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['current']['formal_name']['value'], '张建国')
        self.assertEqual(snap['proposals'][-1]['status'], 'pending')
        self.assertEqual(snap['proposals'][-1]['value'], '张叔')
        # owner can correct again; lock and current update, latest owner claim wins
        corr2 = s.record_claim('person', 'p_z', 'formal_name', '张建国同志', layer='confirmed', writer='owner', basis='corrected')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['current']['formal_name']['value'], '张建国同志')
        self.assertEqual(snap['locks']['person:p_z:formal_name']['value'], '张建国同志')
        self.assertEqual(snap['locks']['person:p_z:formal_name']['event_id'], corr2['id'])
        old_owner_claim = [c for c in snap['persons']['p_z']['claims']['formal_name'] if c['event_id'] == corr['id']][0]
        self.assertEqual(old_owner_claim['status'], 'superseded')
        self.assertFalse(old_owner_claim['locked'])
        # preset rollback to either old value is rejected
        for old_val in ('张叔', '张建国'):
            with self.assertRaises(AuthorityError):
                s.record_claim('person', 'p_z', 'formal_name', old_val, layer='confirmed', writer='preset', basis='rerun')
        # preset same as latest lock skips
        self.assertEqual(s.record_claim('person', 'p_z', 'formal_name', '张建国同志', layer='confirmed', writer='preset')['id'], corr2['id'])
        self.assertEqual(self._n_events(), n_before + 2)  # proposal + owner correction were appended; preset re-runs wrote nothing
        # soft learned claims do not compete with confirmed
        s.record_claim('person', 'p_z', 'impression', '很健谈', layer='learned', writer='self', basis='saw')
        self.assertEqual(self._snap()['persons']['p_z']['current']['impression']['layer'], 'learned')

    def test_owner_correction_lock_addresses_and_relations(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.set_address(addressee='p_z', direct='张叔', intro='这是张叔，我的邻居', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_z', kind='neighbor', layer='confirmed', writer='preset', basis='init')
        # self learned address sits below confirmed
        s.set_address(addressee='p_z', direct='老张', layer='learned', writer='self', basis='日常', formal=False)
        self.assertEqual(self._snap()['resolved']['self>p_z']['direct'], '张叔')
        self.assertEqual(self._snap()['resolved']['self>p_z']['direct_certainty'], 'confirmed')
        self.assertEqual(self._snap()['resolved']['self>p_z']['source'], 'preset')
        # owner corrects direct+intro and relation
        corr_addr = s.set_address(addressee='p_z', direct='张叔父', intro='这是张叔父，我家的老邻居', writer='owner', basis='owner_explicit')
        snap = self._snap()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔父')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        self.assertEqual(res['source'], 'owner')
        self.assertEqual(res['intro'], '这是张叔父，我家的老邻居')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['value'], '张叔父')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['event_id'], corr_addr['id'])
        self.assertEqual(snap['locks']['person:p_z:intro_formal']['value'], '这是张叔父，我家的老邻居')
        self.assertEqual(snap['locks']['person:p_z:intro_formal']['event_id'], corr_addr['id'])
        # preset rollback differs -> AuthorityError; same -> idempotent skip
        before = self._ledger_bytes()
        n_before = self._n_events()
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='张叔', writer='preset', basis='rerun')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', intro='这是张叔，我的邻居', writer='preset', basis='rerun')
        same_addr = s.set_address(addressee='p_z', direct='张叔父', intro='这是张叔父，我家的老邻居', writer='preset', basis='rerun')
        self.assertEqual(same_addr['id'], corr_addr['id'])
        self.assertEqual(self._n_events(), n_before)
        self.assertEqual(self._ledger_bytes(), before)
        # learned direct still allowed but never beats owner confirmed
        s.set_address(addressee='p_z', direct='张爷爷', layer='learned', writer='self', basis='听小孩叫')
        snap = self._snap()
        self.assertEqual(snap['resolved']['self>p_z']['direct'], '张叔父')
        self.assertEqual(snap['resolved']['self>p_z']['source'], 'owner')
        # owner corrects again, lock updates
        corr2 = s.set_address(addressee='p_z', direct='张伯', writer='owner', basis='again')
        snap = self._snap()
        self.assertEqual(snap['resolved']['self>p_z']['direct'], '张伯')
        # latest owner-confirmed address record owns both fields: a missing
        # intro in the newer record must not fall back to the older owner intro
        self.assertIsNone(snap['resolved']['self>p_z']['intro'])
        self.assertEqual(snap['resolved']['self>p_z']['intro_certainty'], 'none')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['value'], '张伯')
        self.assertEqual(snap['locks']['person:p_z:formal_address']['event_id'], corr2['id'])
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', direct='张叔父', writer='preset')
        # relation: owner correction supersedes preset; preset cannot roll back
        corr_rel = s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='confirmed', writer='owner', basis='owner_explicit')
        snap = self._snap()
        self.assertEqual(snap['resolved']['self>p_z']['relation_kind'], 'friend')
        self.assertEqual(snap['resolved']['self>p_z']['relation'], '朋友')
        self.assertEqual(snap['resolved']['self>p_z']['relation_certainty'], 'confirmed')
        active_rels = [r for r in snap['relations'].values() if r['status'] == 'active' and r['to'] == 'p_z']
        self.assertEqual(len(active_rels), 1)
        self.assertEqual(active_rels[0]['writer'], 'owner')
        before = self._ledger_bytes()
        n_before = self._n_events()
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_z', kind='neighbor', layer='confirmed', writer='preset', basis='rerun')
        same_rel = s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='confirmed', writer='preset', basis='rerun')
        self.assertEqual(same_rel['id'], corr_rel['id'])
        self.assertEqual(self._n_events(), n_before)
        self.assertEqual(self._ledger_bytes(), before)
        # self learned relation is allowed but stays below confirmed
        s.add_relation(from_id='self', to_id='p_z', kind='colleague', layer='learned', writer='self', basis='一起做事')
        self.assertEqual(self._snap()['resolved']['self>p_z']['relation_kind'], 'friend')

    def test_owner_profile_update_preset_cannot_rollback(self):
        s = self.store
        s.create_person(writer='preset', display_name='老张', person_id='p_z', basis='init')
        p = s.update_person('p_z', {'aliases': ['张师傅'], 'notes': '楼下修车'}, writer='preset', basis='init')
        self.assertEqual(p['kind'], 'person.updated')
        self.assertEqual(self._snap()['persons']['p_z']['aliases'], ['张师傅'])
        s.update_person('p_z', {'display_name': '张建国', 'notes': '主人纠正'}, writer='owner', basis='owner_explicit')
        self.assertEqual(self._snap()['persons']['p_z']['display_name'], '张建国')
        with self.assertRaises(AuthorityError):
            s.update_person('p_z', {'display_name': '老张'}, writer='preset', basis='rerun')
        with self.assertRaises(AuthorityError):
            s.update_person('p_z', {'notes': '旧备注'}, writer='preset', basis='rerun')
        # same value is harmless (no rollback)
        s.update_person('p_z', {'display_name': '张建国'}, writer='preset', basis='rerun')
        self.assertEqual(self._snap()['persons']['p_z']['display_name'], '张建国')
        with self.assertRaises(ValidationError):
            s.update_person('p_z', {'unknown_key': 1}, writer='owner', basis='x')
        with self.assertRaises(AuthorityError):
            s.update_person('p_z', {'display_name': 'x'}, writer='self', basis='x')

    def test_proposal_accept_reject_and_correction(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.record_claim('person', 'p_z', 'impression', '看起来挺和善', layer='learned', writer='self', basis='saw')
        p1 = s.propose_claim('person', 'p_z', 'formal_name', '张建国', writer='agent', basis='猜的', confidence=0.4,
                             evidence=[{'type': 'memory', 'id': 'm1'}])
        pid1 = p1['payload']['claim_id']
        snap = self._snap()
        self.assertNotIn('formal_name', snap['persons']['p_z']['current'])
        pp = [p for p in snap['proposals'] if p['id'] == pid1][0]
        self.assertEqual(pp['kind'], 'claim')
        self.assertEqual(pp['status'], 'pending')
        self.assertEqual(pp['writer'], 'agent')
        self.assertEqual(pp['value'], '张建国')
        self.assertEqual(pp['layer'], 'proposed')
        self.assertTrue(pp['summary'])
        self.assertIsNone(pp['decided_at'])
        self.assertEqual(pp['confidence'], 0.4)
        # non-owner cannot decide
        for bad_writer in ('agent', 'self', 'preset'):
            with self.assertRaises(AuthorityError):
                s.decide_proposal(pid1, accept=True, writer=bad_writer)
        # reject
        rej = s.decide_proposal(pid1, accept=False, writer='owner', note='不是这个名字')
        self.assertEqual(rej['kind'], 'proposal.decided')
        snap = self._snap()
        pp = [p for p in snap['proposals'] if p['id'] == pid1][0]
        self.assertEqual(pp['status'], 'rejected')
        self.assertEqual(pp['decision_note'], '不是这个名字')
        self.assertEqual(pp['decided_by'], 'owner')
        self.assertNotIn('formal_name', snap['persons']['p_z']['current'])
        claim_rec = snap['persons']['p_z']['claims']['formal_name'][0]
        self.assertEqual(claim_rec['status'], 'rejected')
        with self.assertRaises(ValidationError):
            s.decide_proposal(pid1, accept=True, writer='owner')
        with self.assertRaises(NotFoundError):
            s.decide_proposal('prop_missing', accept=True, writer='owner')
        # accept with correction
        p2 = s.propose_claim('person', 'p_z', 'kinship', '邻居', writer='self', basis='听他说')
        pid2 = p2['payload']['claim_id']
        note_ev = s.decide_proposal(pid2, accept=True, writer='owner', corrected_value='朋友', note='其实是朋友')
        self.assertEqual(note_ev['seq'], self._n_events())
        snap = self._snap()
        cur = snap['persons']['p_z']['current']['kinship']
        self.assertEqual(cur['value'], '朋友')
        self.assertEqual(cur['layer'], 'confirmed')
        self.assertEqual(cur['writer'], 'owner')
        self.assertTrue(cur['locked'])
        self.assertEqual(snap['locks']['person:p_z:kinship']['value'], '朋友')
        pp = [p for p in snap['proposals'] if p['id'] == pid2][0]
        self.assertEqual(pp['status'], 'accepted')
        self.assertEqual(pp['decided_at'], note_ev['recorded_at'])
        self.assertEqual(pp['value'], '邻居')
        self.assertEqual(pp['corrected_value'], '朋友')
        # preset cannot roll back the owner-accepted fact
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_z', 'kinship', '邻居', layer='confirmed', writer='preset', basis='rerun')
        # relation proposal accept with corrected kind
        rp = s.propose_relation(from_id='self', to_id='p_z', kind='neighbor', writer='agent', basis='co-occurrence')
        rid = rp['payload']['relation_id']
        self.assertNotEqual(self._snap()['resolved']['self>p_z']['relation_kind'], 'neighbor')
        s.decide_proposal(rid, accept=True, writer='owner', corrected_value={'kind': 'friend'}, note='ok')
        snap = self._snap()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['relation_kind'], 'friend')
        self.assertEqual(res['relation_certainty'], 'confirmed')
        self.assertEqual([p for p in snap['proposals'] if p['id'] == rid][0]['status'], 'accepted')
        # relation proposal reject
        rp2 = s.propose_relation(from_id='self', to_id='p_z', kind='colleague', writer='self', basis='guess')
        rid2 = rp2['payload']['relation_id']
        s.decide_proposal(rid2, accept=False, writer='owner', note='no')
        snap = self._snap()
        self.assertEqual(snap['relations'][rid2]['status'], 'rejected')
        self.assertEqual(snap['resolved']['self>p_z']['relation_kind'], 'friend')
        # merge proposal accept executes merge
        s.create_person(writer='owner', display_name='张建国', person_id='p_dup', basis='x')
        s.update_person('p_dup', {'aliases': ['建国']}, writer='owner', basis='x')
        mp = s.propose_merge(['p_dup'], 'p_z', writer='agent', basis='same person?')
        mpid = mp['payload']['proposal_id']
        self.assertEqual(self._snap()['persons']['p_dup']['status'], 'active')
        self.assertNotIn('张建国', self._snap()['persons']['p_z']['aliases'])
        acc = s.decide_proposal(mpid, accept=True, writer='owner', note='确认')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_dup']['status'], 'merged')
        self.assertEqual(snap['persons']['p_dup']['merged_into'], 'p_z')
        self.assertIn('张建国', snap['persons']['p_z']['aliases'])
        self.assertIn('建国', snap['persons']['p_z']['aliases'])
        pp = [p for p in snap['proposals'] if p['id'] == mpid][0]
        self.assertEqual(pp['status'], 'accepted')
        # split undo (decision event id serves as merge_event_id)
        s.split_merge(acc['id'], writer='owner', reason='误合并')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_dup']['status'], 'active')
        self.assertNotIn('张建国', snap['persons']['p_z']['aliases'])

    def test_merge_split_archive_restore_delete(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.record_claim('person', 'p_z', 'closeness', 2, layer='learned', writer='self', basis='见了几次')
        s.set_address(addressee='p_z', direct='张叔', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_z', kind='neighbor', layer='confirmed', writer='preset', basis='init')
        s.create_person(writer='owner', display_name='张建国', person_id='p_dup', basis='x')
        s.update_person('p_dup', {'aliases': ['建国']}, writer='owner', basis='x')
        s.record_claim('person', 'p_dup', 'impression', '修车手艺好', layer='learned', writer='self', basis='saw')
        s.set_address(addressee='p_dup', direct='建国', layer='learned', writer='self', basis='他自称')
        # non-owner writers rejected for every lifecycle operation
        for bad_writer in ('self', 'agent', 'preset'):
            with self.assertRaises(AuthorityError):
                s.merge_persons(['p_dup'], 'p_z', writer=bad_writer)
            with self.assertRaises(AuthorityError):
                s.archive_person('p_z', writer=bad_writer)
            with self.assertRaises(AuthorityError):
                s.restore_person('p_z', writer=bad_writer)
            with self.assertRaises(AuthorityError):
                s.delete_person('p_z', writer=bad_writer)
            with self.assertRaises(AuthorityError):
                s.split_merge('whatever', writer=bad_writer)
        # owner cannot be merged away as source
        with self.assertRaises(AuthorityError):
            s.merge_persons(['p_owner'], 'p_z', writer='owner')
        # merge
        before_resolved = self._snap()['resolved']
        self.assertIn('self>p_dup', before_resolved)
        m = s.merge_persons(['p_dup'], 'p_z', writer='owner', basis='确认是同一人')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_dup']['status'], 'merged')
        self.assertEqual(snap['persons']['p_dup']['merged_into'], 'p_z')
        self.assertIn('张建国', snap['persons']['p_z']['aliases'])
        self.assertIn('建国', snap['persons']['p_z']['aliases'])
        # claims/relations/addresses of source project to target; history kept on source
        self.assertIn('修车手艺好', [c['value'] for c in snap['persons']['p_z']['claims']['impression']])
        self.assertEqual(snap['persons']['p_z']['current']['impression']['value'], '修车手艺好')
        self.assertTrue(any(r['kind'] == 'neighbor' for r in snap['persons']['p_z']['relations']))
        self.assertTrue(any(a['direct'] == '建国' for a in snap['persons']['p_z']['addresses']))
        self.assertEqual(len(snap['persons']['p_dup']['claims']['impression']), 1)
        self.assertNotIn('self>p_dup', snap['resolved'])
        self.assertEqual(snap['stats']['persons_active'], 2)
        # resolved address for merged source follows target; learned direct on target still yields to confirmed preset? source had learned only, target preset direct remains higher
        self.assertEqual(snap['resolved']['self>p_z']['direct'], '张叔')
        # cannot merge merged source again
        with self.assertRaises(ValidationError):
            s.merge_persons(['p_dup'], 'p_z', writer='owner')
        # split restores source, aliases and ownership
        sp = s.split_merge(m['id'], writer='owner', reason='认错了')
        self.assertEqual(sp['kind'], 'person.split')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_dup']['status'], 'active')
        self.assertIsNone(snap['persons']['p_dup']['merged_into'])
        self.assertNotIn('张建国', snap['persons']['p_z']['aliases'])
        self.assertNotIn('建国', snap['persons']['p_z']['aliases'])
        self.assertNotIn('impression', snap['persons']['p_z']['current'])
        self.assertNotIn('修车手艺好', [c['value'] for c in snap['persons']['p_z']['claims'].get('impression', [])])
        self.assertIn('self>p_dup', snap['resolved'])
        self.assertEqual(snap['resolved']['self>p_dup']['direct'], '建国')
        self.assertEqual(snap['resolved']['self>p_dup']['direct_certainty'], 'learned')
        with self.assertRaises(ValidationError):
            s.split_merge(m['id'], writer='owner')
        # archive -> restore
        arch = s.archive_person('p_z', writer='owner', basis='很久没联系')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['status'], 'archived')
        self.assertEqual(snap['stats']['persons_archived'], 1)
        self.assertEqual(snap['stats']['persons_active'], 2)  # p_owner + p_dup
        with self.assertRaises(ValidationError):
            s.archive_person('p_z', writer='owner')
        s.restore_person('p_z', writer='owner', basis='又遇见了')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['status'], 'active')
        self.assertEqual(snap['stats']['persons_archived'], 0)
        with self.assertRaises(ValidationError):
            s.restore_person('p_z', writer='owner')
        # self cannot archive via status; it can lower closeness / dormant hint as soft claims
        s.record_claim('person', 'p_z', 'dormant_hint', True, layer='learned', writer='self', basis='很少想起')
        self.assertEqual(self._snap()['persons']['p_z']['status'], 'active')

    def test_delete_privacy_tombstone_and_replay_failure(self):
        s = self.store
        s.create_person(writer='owner', display_name='秘密名字', person_id='p_secret', basis='x')
        s.update_person('p_secret', {'aliases': ['密称'], 'notes': '私人备注'}, writer='owner', basis='x')
        s.record_claim('person', 'p_secret', 'formal_name', '秘密名字', layer='confirmed', writer='owner', basis='x')
        s.record_claim('person', 'p_secret', 'impression', '秘密印象', layer='learned', writer='self', basis='x',
                        evidence=[{'type': 'memory', 'id': 'mem_secret', 'note': '秘密证据'}])
        s.set_address(addressee='p_secret', direct='密称', intro='这是秘密介绍', writer='owner', basis='x')
        s.add_relation(from_id='self', to_id='p_secret', kind='friend', layer='confirmed', writer='owner', basis='x')
        s.propose_claim('person', 'p_secret', 'kinship', '秘密提案', writer='agent', basis='秘密依据')
        # a merge pending proposal involving p_secret is purged too
        s.create_person(writer='owner', display_name='旁人', person_id='p_other', basis='x')
        s.propose_merge(['p_secret'], 'p_other', writer='agent', basis='secret merge')
        pending_before = [p for p in self._snap()['proposals'] if p['status'] == 'pending']
        self.assertGreaterEqual(len(pending_before), 2)
        ev = s.delete_person('p_secret', writer='owner', basis='privacy_request', reason='本人要求删除秘密名字')
        self.assertEqual(ev['payload']['purge'], True)
        snap = self._snap()
        tomb = snap['persons']['p_secret']
        self.assertEqual(set(tomb.keys()), {'id', 'status', 'deleted_at', 'merged_into'})
        self.assertEqual(tomb['id'], 'p_secret')
        self.assertEqual(tomb['status'], 'deleted')
        self.assertIsNone(tomb['merged_into'])
        self.assertEqual(tomb['deleted_at'], ev['recorded_at'])
        raw = Path(self.store.snapshot_path).read_text(encoding='utf-8')
        for secret in ('秘密名字', '密称', '私人备注', '秘密印象', '秘密证据', '秘密介绍', '秘密提案', '秘密依据', 'secret merge'):
            self.assertNotIn(secret, raw)
        self.assertNotIn('p_secret', snap['relations'].keys() | {r['id'] for r in snap['relations'].values() if r.get('to') == 'p_secret'})
        self.assertFalse(any(a.get('addressee') == 'p_secret' for a in snap['addresses'].values()))
        self.assertFalse(any(':p_secret:' in k for k in snap['locks']))
        self.assertEqual(snap['proposals'], [])
        self.assertNotIn('self>p_secret', snap['resolved'])
        # id equals deleted person id no longer resolvable
        from social import resolve_address, resolve_owner
        r = resolve_address(self.root, addressee='p_secret')
        self.assertTrue(r['neutral'])
        self.assertEqual(r['direct_certainty'], 'none')
        self.assertIsNone(r['intro'])
        # replaying old memories/proposals/writes fails and does not append
        n = self._n_events()
        with self.assertRaises(NotFoundError):
            s.record_claim('person', 'p_secret', 'formal_name', '秘密名字', layer='confirmed', writer='owner', basis='old memory')
        with self.assertRaises(NotFoundError):
            s.propose_claim('person', 'p_secret', 'formal_name', '秘密名字', writer='agent', basis='old memory')
        with self.assertRaises(NotFoundError):
            s.set_address(addressee='p_secret', direct='密称', writer='owner', basis='old memory')
        with self.assertRaises(NotFoundError):
            s.add_relation(from_id='self', to_id='p_secret', kind='friend', layer='confirmed', writer='owner', basis='old')
        with self.assertRaises(NotFoundError):
            s.merge_persons(['p_secret'], 'p_other', writer='owner')
        with self.assertRaises(ValidationError):
            s.create_person(writer='owner', display_name='秘密名字', person_id='p_secret', basis='old')
        with self.assertRaises(NotFoundError):
            s.decide_proposal(pending_before[0]['id'], accept=True, writer='owner')
        self.assertEqual(self._n_events(), n)
        # deleting again fails
        with self.assertRaises(NotFoundError):
            s.delete_person('p_secret', writer='owner')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_secret']['status'], 'deleted')
        raw = Path(self.store.snapshot_path).read_text(encoding='utf-8')
        self.assertNotIn('秘密名字', raw)
        # deleting a merge target cascades tombstones to sources (no leak through alias projection)
        s.create_person(writer='owner', display_name='母卡', person_id='p_t', basis='x')
        s.create_person(writer='owner', display_name='子卡', person_id='p_s', basis='x')
        s.merge_persons(['p_s'], 'p_t', writer='owner')
        self.assertIn('子卡', self._snap()['persons']['p_t']['aliases'])
        s.delete_person('p_t', writer='owner')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_t']['status'], 'deleted')
        self.assertEqual(snap['persons']['p_s']['status'], 'deleted')
        raw = Path(self.store.snapshot_path).read_text(encoding='utf-8')
        self.assertNotIn('母卡', raw)
        self.assertNotIn('子卡', raw)
        # deleting a merged source removes its name from target aliases
        s.create_person(writer='owner', display_name='目标', person_id='p_t2', basis='x')
        s.create_person(writer='owner', display_name='源名', person_id='p_s2', basis='x')
        s.merge_persons(['p_s2'], 'p_t2', writer='owner')
        self.assertIn('源名', self._snap()['persons']['p_t2']['aliases'])
        s.delete_person('p_s2', writer='owner')
        snap = self._snap()
        self.assertNotIn('源名', json.dumps(snap, ensure_ascii=False))
        self.assertEqual(snap['persons']['p_t2']['status'], 'active')

    def test_claim_retract_and_stale(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        c1 = s.record_claim('person', 'p_z', 'impression', '挺和气', layer='learned', writer='self', basis='saw')
        cid1 = c1['payload']['claim_id']
        # self can retract own learned claim
        r1 = s.retract_claim(cid1, writer='self', reason='印象变了')
        self.assertEqual(r1['kind'], 'claim.retracted')
        snap = self._snap()
        rec = snap['persons']['p_z']['claims']['impression'][0]
        self.assertEqual(rec['status'], 'retracted')
        self.assertNotIn('impression', snap['persons']['p_z']['current'])
        with self.assertRaises(ValidationError):
            s.retract_claim(cid1, writer='self', reason='again')
        # self cannot retract someone else's claim
        c2 = s.record_claim('person', 'p_z', 'recent', '最近很忙', layer='learned', writer='owner', basis='owner said')
        with self.assertRaises(AuthorityError):
            s.retract_claim(c2['payload']['claim_id'], writer='self', reason='x')
        # owner can retract any claim
        s.retract_claim(c2['payload']['claim_id'], writer='owner', reason='owner retract')
        self.assertEqual(self._snap()['persons']['p_z']['claims']['recent'][0]['status'], 'retracted')
        # owner retracting own confirmed claim clears its lock (owner may change their mind)
        c3 = s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='confirmed', writer='owner', basis='owner_explicit')
        self.assertIn('person:p_z:formal_name', self._snap()['locks'])
        s.retract_claim(c3['payload']['claim_id'], writer='owner', reason='retract')
        snap = self._snap()
        self.assertNotIn('person:p_z:formal_name', snap['locks'])
        self.assertNotIn('formal_name', snap['persons']['p_z']['current'])
        # self cannot retract a confirmed claim even if it wrote a proposed one; preset/agent cannot retract
        with self.assertRaises(AuthorityError):
            s.retract_claim(c3['payload']['claim_id'], writer='preset', reason='x')
        # stale: self/agent can stale active learned soft claims only
        c4 = s.record_claim('person', 'p_z', 'impression', '旧印象', layer='learned', writer='self', basis='saw')
        st = s.append('claim.staled', {'claim_id': c4['payload']['claim_id'], 'reason': '过了很久'}, writer='self')
        self.assertEqual(st['kind'], 'claim.staled')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['claims']['impression'][-1]['status'], 'stale')
        self.assertNotIn('impression', snap['persons']['p_z']['current'])
        c5 = s.record_claim('person', 'p_z', 'impression', '新印象', layer='learned', writer='self', basis='saw')
        s.append('claim.staled', {'claim_id': c5['payload']['claim_id'], 'reason': 'agent cleanup'}, writer='agent')
        self.assertEqual(self._snap()['persons']['p_z']['claims']['impression'][-1]['status'], 'stale')
        c6 = s.record_claim('person', 'p_z', 'formal_name', '张建国', layer='confirmed', writer='owner', basis='owner_explicit')
        with self.assertRaises(AuthorityError):
            s.append('claim.staled', {'claim_id': c6['payload']['claim_id'], 'reason': 'x'}, writer='agent')
        with self.assertRaises(AuthorityError):
            s.append('claim.staled', {'claim_id': c6['payload']['claim_id'], 'reason': 'x'}, writer='owner')
        c7 = s.append('claim.recorded', {
            'claim_id': 'clm_learned_hard', 'subject_type': 'person', 'subject_id': 'p_z',
            'field': 'formal_name', 'value': '错名', 'layer': 'learned',
        }, writer='owner', basis='weird learned hard')
        with self.assertRaises(AuthorityError):
            s.append('claim.staled', {'claim_id': 'clm_learned_hard', 'reason': 'x'}, writer='agent')

    def test_same_layer_supersede_and_coexistence(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        a = s.record_claim('person', 'p_z', 'impression', '印象一', layer='learned', writer='self', basis='a')
        b = s.record_claim('person', 'p_z', 'impression', '印象二', layer='learned', writer='self', basis='b')
        cc = s.record_claim('person', 'p_z', 'impression', '印象三', layer='learned', writer='owner', basis='c')
        snap = self._snap()
        lst = snap['persons']['p_z']['claims']['impression']
        self.assertEqual([c['status'] for c in lst], ['superseded', 'superseded', 'active'])
        self.assertEqual(lst[1]['supersedes'], lst[0]['id'])
        self.assertEqual(lst[2]['supersedes'], lst[1]['id'])
        self.assertEqual(snap['persons']['p_z']['current']['impression']['value'], '印象三')
        # confirmed and learned coexist; confirmed wins current
        s.record_claim('person', 'p_z', 'closeness', '点头之交', layer='learned', writer='self', basis='刚认识')
        s.record_claim('person', 'p_z', 'closeness', '亲近', layer='confirmed', writer='owner', basis='owner_explicit')
        s.record_claim('person', 'p_z', 'closeness', '每天都想见', layer='learned', writer='self', basis='更熟了')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['current']['closeness']['value'], '亲近')
        self.assertEqual(snap['persons']['p_z']['current']['closeness']['layer'], 'confirmed')
        learned = [c for c in snap['persons']['p_z']['claims']['closeness'] if c['layer'] == 'learned']
        self.assertEqual([c['status'] for c in learned], ['superseded', 'active'])
        # new confirmed supersedes old confirmed same key
        s.record_claim('person', 'p_z', 'closeness', '像家人一样', layer='confirmed', writer='owner', basis='owner_explicit')
        snap = self._snap()
        conf = [c for c in snap['persons']['p_z']['claims']['closeness'] if c['layer'] == 'confirmed']
        self.assertEqual([c['status'] for c in conf], ['superseded', 'active'])
        self.assertEqual(snap['persons']['p_z']['current']['closeness']['value'], '像家人一样')

    def test_new_person_proposal_authority_and_idempotency(self):
        s = self.store
        # only agent/self may propose; owner/preset/invalid writers rejected
        for bad in ('owner', 'preset', 'nobody'):
            with self.assertRaises(AuthorityError):
                s.propose_person('小雅', person_id='p_x', writer=bad, basis='x')
        # person.proposed must stay provisional
        with self.assertRaises(ValidationError):
            s.append('person.proposed', {'person_id': 'p_x', 'display_name': '小雅', 'provisional': False},
                     writer='agent', basis='x')
        with self.assertRaises(ValidationError):
            s.append('person.proposed', {'person_id': 'self', 'display_name': '小雅'},
                     writer='agent', basis='x')
        n0 = self._n_events()
        ev = s.propose_person('小雅', person_id='p_x', writer='agent', basis='memory_extraction',
                              confidence=0.5, evidence=[{'type': 'memory', 'id': 'mem_1'}])
        self.assertEqual(ev['kind'], 'person.proposed')
        self.assertEqual(ev['writer'], 'agent')
        self.assertTrue(ev['payload']['provisional'])
        snap = self._snap()
        self.assertNotIn('p_x', snap['persons'])
        self.assertEqual(len(snap['persons']), 1)
        pp = [p for p in snap['proposals'] if p['kind'] == 'new_person'][0]
        self.assertEqual(pp['id'], 'p_x')
        self.assertEqual(pp['display_name'], '小雅')
        self.assertTrue(pp['summary'])
        self.assertEqual(pp['status'], 'pending')
        self.assertEqual(pp['layer'], 'proposed')
        self.assertEqual(pp['writer'], 'agent')
        # idempotent repeat with same person_id/name or auto name lookup
        ev2 = s.propose_person('小雅', person_id='p_x', writer='agent', basis='memory_extraction')
        self.assertEqual(ev2['id'], ev['id'])
        ev3 = s.propose_person('小雅', writer='agent', basis='memory_extraction')
        self.assertEqual(ev3['id'], ev['id'])
        self.assertEqual(self._n_events(), n0 + 1)
        # same id with a different candidate name is rejected, not silently merged
        with self.assertRaises(ValidationError):
            s.propose_person('小芳', person_id='p_x', writer='agent', basis='x')
        # self may also propose; duplicate names are still owner-decided
        ev_self = s.propose_person('小雅', person_id='p_y', writer='self', basis='heard')
        self.assertEqual(ev_self['kind'], 'person.proposed')
        self.assertEqual(set(self._snap()['persons'].keys()), {'p_owner'})
        # proposal decision requires owner
        for bad in ('agent', 'self', 'preset'):
            with self.assertRaises(AuthorityError):
                s.decide_proposal('p_x', accept=True, writer=bad)

    def test_new_person_accept_reject_correction_and_delete(self):
        s = self.store
        s.propose_person('小雅', person_id='p_x', writer='agent', basis='memory_extraction')
        # accept without correction -> provisional acquaintance card, no confirmed formal_name
        s.decide_proposal('p_x', accept=True, writer='owner', note='先认识一下')
        snap = self._snap()
        px = snap['persons']['p_x']
        self.assertTrue(px['provisional'])
        self.assertFalse(px['is_owner'])
        self.assertEqual(px['display_name'], '小雅')
        self.assertNotIn('formal_name', px['current'])
        self.assertEqual([p for p in snap['proposals'] if p['id'] == 'p_x'][0]['status'], 'accepted')
        with self.assertRaises(ValidationError):
            s.decide_proposal('p_x', accept=True, writer='owner')
        # reject -> only proposal status changes, person is not created
        s.propose_person('阿明', person_id='p_rej', writer='agent', basis='inference')
        s.decide_proposal('p_rej', accept=False, writer='owner', note='不是这个人')
        snap = self._snap()
        self.assertNotIn('p_rej', snap['persons'])
        pp = [p for p in snap['proposals'] if p['id'] == 'p_rej'][0]
        self.assertEqual(pp['status'], 'rejected')
        self.assertEqual(pp['decision_note'], '不是这个人')
        # accept with corrected_value -> confirmed name, non-provisional, locked
        s.propose_person('李阿姨', person_id='p_li', writer='agent', basis='memory_extraction')
        corr = s.decide_proposal('p_li', accept=True, writer='owner', corrected_value='李桂兰',
                                 note='主人明确介绍')
        snap = self._snap()
        pli = snap['persons']['p_li']
        self.assertFalse(pli['provisional'])
        self.assertEqual(pli['display_name'], '李桂兰')
        cur = pli['current']['formal_name']
        self.assertEqual(cur['value'], '李桂兰')
        self.assertEqual(cur['layer'], 'confirmed')
        self.assertEqual(cur['writer'], 'owner')
        self.assertTrue(cur['locked'])
        self.assertEqual(snap['locks']['person:p_li:formal_name']['value'], '李桂兰')
        self.assertEqual(snap['locks']['person:p_li:formal_name']['event_id'], corr['id'])
        # new name duplicates with an existing person are allowed; owner decided
        s.propose_person('李桂兰', person_id='p_dupname', writer='agent', basis='x')
        s.decide_proposal('p_dupname', accept=True, writer='owner')
        self.assertIn('p_dupname', self._snap()['persons'])
        # invalid corrected_value rejected and proposal stays pending
        s.propose_person('王叔', person_id='p_wang', writer='agent', basis='x')
        with self.assertRaises(ValidationError):
            s.decide_proposal('p_wang', accept=True, writer='owner', corrected_value='   ')
        self.assertEqual([p for p in self._snap()['proposals'] if p['id'] == 'p_wang'][0]['status'], 'pending')
        # deleting an accepted new-person proposal purges its name from snapshot proposals
        s.delete_person('p_li', writer='owner', basis='privacy', reason='test')
        snap = self._snap()
        self.assertNotIn('p_li', [p['id'] for p in snap['proposals']])
        self.assertEqual(snap['persons']['p_li']['status'], 'deleted')
        self.assertNotIn('display_name', snap['persons']['p_li'])

    def test_merged_source_owner_lock_protects_target_direct_and_proposal_merge(self):
        s = self.store
        s.create_person(writer='owner', display_name='源', person_id='p_s', basis='owner')
        s.create_person(writer='owner', display_name='目标', person_id='p_t', basis='owner')
        lock_ev = s.record_claim('person', 'p_s', 'formal_name', '源纠正名',
                                 layer='confirmed', writer='owner', basis='owner_explicit')
        merge_ev = s.merge_persons(['p_s'], 'p_t', writer='owner', basis='owner_merge')
        snap = s.read_snapshot()
        self.assertEqual(snap['persons']['p_t']['current']['formal_name']['value'], '源纠正名')
        self.assertTrue(snap['persons']['p_t']['current']['formal_name']['locked'])
        ev_before = self._ledger_bytes()
        snap_before = Path(self.store.snapshot_path).read_bytes()
        # preset rerun targeting the surviving target cannot roll back the
        # source's owner correction while the merge is active
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_t', 'formal_name', '预设旧名',
                           layer='confirmed', writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), ev_before)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snap_before)
        # idempotent preset write of the locked value is a no-op skip
        same = s.record_claim('person', 'p_t', 'formal_name', '源纠正名',
                              layer='confirmed', writer='preset', basis='preset_rerun')
        self.assertEqual(same['id'], lock_ev['id'])
        self.assertEqual(self._ledger_bytes(), ev_before)
        # owner may still correct the merged target; the target lock becomes
        # the governing owner correction
        owner_ev = s.record_claim('person', 'p_t', 'formal_name', '目标纠正名',
                                  layer='confirmed', writer='owner', basis='owner_explicit')
        snap2 = s.read_snapshot()
        self.assertEqual(snap2['persons']['p_t']['current']['formal_name']['value'], '目标纠正名')
        self.assertEqual(snap2['locks']['person:p_t:formal_name']['value'], '目标纠正名')
        self.assertEqual(snap2['locks']['person:p_t:formal_name']['event_id'], owner_ev['id'])
        for old in ('预设旧名', '源纠正名'):
            with self.assertRaises(AuthorityError):
                s.record_claim('person', 'p_t', 'formal_name', old,
                               layer='confirmed', writer='preset', basis='preset_rerun')
        # split restores group separation: target has no lock of its own in a
        # fresh merge and can receive preset writes again, source stays locked
        s.create_person(writer='owner', display_name='源二', person_id='p_s2', basis='owner')
        s.create_person(writer='owner', display_name='目标二', person_id='p_t2', basis='owner')
        s.record_claim('person', 'p_s2', 'formal_name', '源二纠正名',
                       layer='confirmed', writer='owner', basis='owner_explicit')
        m2 = s.merge_persons(['p_s2'], 'p_t2', writer='owner', basis='owner_merge')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_t2', 'formal_name', '预设旧名',
                           layer='confirmed', writer='preset', basis='preset_rerun')
        s.split_merge(m2['id'], writer='owner', reason='undo')
        s.record_claim('person', 'p_t2', 'formal_name', '目标二新名',
                       layer='confirmed', writer='preset', basis='preset_rerun')
        self.assertEqual(s.read_snapshot()['persons']['p_t2']['current']['formal_name']['value'], '目标二新名')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_s2', 'formal_name', '预设旧名',
                           layer='confirmed', writer='preset', basis='preset_rerun')
        self.assertEqual(s.read_snapshot()['persons']['p_s2']['current']['formal_name']['value'], '源二纠正名')
        # proposal-accepted merge path projects the same lock protection
        s.create_person(writer='owner', display_name='丙源', person_id='p_ps', basis='owner')
        s.create_person(writer='owner', display_name='丙目标', person_id='p_pt', basis='owner')
        s.record_claim('person', 'p_ps', 'formal_name', '丙源纠正名',
                       layer='confirmed', writer='owner', basis='owner_explicit')
        prop = s.propose_merge(['p_ps'], 'p_pt', writer='agent', basis='same person')
        decision = s.decide_proposal(prop['payload']['proposal_id'], accept=True,
                                     writer='owner', note='owner confirmed merge')
        snap3 = s.read_snapshot()
        self.assertEqual(snap3['persons']['p_pt']['status'], 'active')
        self.assertEqual(snap3['persons']['p_ps']['status'], 'merged')
        before3 = self._ledger_bytes()
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_pt', 'formal_name', '预设旧名',
                           layer='confirmed', writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), before3)
        s.record_claim('person', 'p_pt', 'formal_name', '目标丙纠正名',
                       layer='confirmed', writer='owner', basis='owner_explicit')
        self.assertEqual(s.read_snapshot()['persons']['p_pt']['current']['formal_name']['value'], '目标丙纠正名')
        # split using the accepted decision event id restores the source lock
        s.split_merge(decision['id'], writer='owner', reason='undo merge')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_ps', 'formal_name', '预设旧名',
                           layer='confirmed', writer='preset', basis='preset_rerun')

    def test_address_explicit_clear_intro_and_direct(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.record_claim('person', 'p_z', 'formal_name', '张叔', layer='confirmed', writer='owner', basis='x')
        s.add_relation(from_id='self', to_id='p_z', kind='neighbor', layer='confirmed', writer='owner', basis='x')
        s.set_address(addressee='p_z', direct='张叔', intro='这是张叔，我的邻居', writer='preset', basis='init')
        self.assertEqual(self._snap()['resolved']['self>p_z']['intro'], '这是张叔，我的邻居')
        # owner updates direct and explicitly clears the old intro in one event
        ev = s.set_address(addressee='p_z', direct='张叔父', clear_intro=True,
                           writer='owner', basis='owner_explicit')
        self.assertTrue(ev['payload']['clear_intro'])
        self.assertIsNone(ev['payload']['intro'])
        snap = self._snap()
        res = snap['resolved']['self>p_z']
        self.assertEqual(res['direct'], '张叔父')
        self.assertIsNone(res['intro'])
        self.assertEqual(res['intro_certainty'], 'none')
        # preset cannot resurrect the cleared intro; lock records the clear
        self.assertIn('person:p_z:intro_formal', snap['locks'])
        self.assertIsNone(snap['locks']['person:p_z:intro_formal']['value'])
        before = self._ledger_bytes()
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_z', intro='这是张叔，我的邻居', writer='preset', basis='rerun')
        self.assertEqual(self._ledger_bytes(), before)
        # clear_direct cannot be combined with a new direct value
        with self.assertRaises(ValidationError):
            s.set_address(addressee='p_z', direct='谁', clear_direct=True, writer='owner')
        # explicit clear_direct removes the direct address (and locks it)
        ev2 = s.set_address(addressee='p_z', clear_direct=True, clear_intro=True,
                            writer='owner', basis='owner_clear')
        self.assertTrue(ev2['payload']['clear_direct'])
        snap2 = self._snap()
        res2 = snap2['resolved']['self>p_z']
        self.assertIsNone(res2['direct'])
        self.assertTrue(res2['neutral'])
        self.assertEqual(res2['text'], '对方')
        self.assertIsNone(res2['intro'])
        # a clear-only address event is valid; a bare empty event is not
        with self.assertRaises(ValidationError):
            s.set_address(addressee='p_z', writer='owner')
        s.set_address(addressee='p_z', direct='老张', intro='这是老张，我的邻居',
                      writer='owner', basis='restore')
        self.assertEqual(self._snap()['resolved']['self>p_z']['intro'], '这是老张，我的邻居')

    def test_owner_display_rename_syncs_formal_name_address_intro_and_locks(self):
        s = self.store
        s.create_person(writer='owner', display_name='旧名', person_id='p_x', basis='owner')
        s.record_claim('person', 'p_x', 'formal_name', '旧名', layer='confirmed', writer='owner', basis='owner_explicit')
        s.add_relation(from_id='self', to_id='p_x', kind='friend', layer='confirmed', writer='owner', basis='owner_explicit')
        s.set_address(addressee='p_x', direct='旧名', intro='这是旧名，我的朋友',
                      writer='owner', basis='owner_explicit')
        n_before = self._n_events()
        ev = s.update_person('p_x', {'display_name': '新名'}, writer='owner', basis='owner_edit')
        self.assertEqual(ev['kind'], 'person.updated')
        new_events = s.events()[n_before:]
        self.assertEqual([e['kind'] for e in new_events],
                         ['person.updated', 'claim.recorded', 'address.set'])
        claim_ev = new_events[1]
        self.assertEqual((claim_ev['writer'], claim_ev['payload']['field'],
                          claim_ev['payload']['value'], claim_ev['payload']['layer']),
                         ('owner', 'formal_name', '新名', 'confirmed'))
        addr_ev = new_events[2]
        self.assertEqual((addr_ev['writer'], addr_ev['payload']['direct'], addr_ev['payload']['intro']),
                         ('owner', '新名', '这是新名，我的朋友'))
        snap = self._snap()
        person = snap['persons']['p_x']
        self.assertEqual(person['display_name'], '新名')
        self.assertEqual(person['current']['formal_name']['value'], '新名')
        self.assertTrue(person['current']['formal_name']['locked'])
        self.assertEqual(snap['locks']['person:p_x:formal_name']['value'], '新名')
        self.assertEqual(snap['locks']['person:p_x:formal_name']['by'], 'owner')
        self.assertEqual(snap['locks']['person:p_x:formal_address']['value'], '新名')
        self.assertEqual(snap['locks']['person:p_x:intro_formal']['value'], '这是新名，我的朋友')
        res = snap['resolved']['self>p_x']
        self.assertEqual(res['direct'], '新名')
        self.assertEqual(res['direct_certainty'], 'confirmed')
        self.assertEqual(res['intro'], '这是新名，我的朋友')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(res['relation'], '朋友')
        self.assertEqual(res['relation_kind'], 'friend')
        self.assertNotIn('旧名', json.dumps(res, ensure_ascii=False))
        self.assertNotIn('旧名', res['intro'])
        # preset reruns cannot roll any of the rename facts back
        ev_before = self._ledger_bytes()
        snap_before = Path(self.store.snapshot_path).read_bytes()
        with self.assertRaises(AuthorityError):
            s.update_person('p_x', {'display_name': '旧名'}, writer='preset', basis='rerun')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', 'p_x', 'formal_name', '旧名', layer='confirmed', writer='preset', basis='rerun')
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_x', direct='旧名', intro='这是旧名，我的朋友', writer='preset', basis='rerun')
        self.assertEqual(self._ledger_bytes(), ev_before)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snap_before)
        # custom direct alias is preserved while old display name in intro is updated
        s.create_person(writer='owner', display_name='旧称', person_id='p_y', basis='owner')
        s.record_claim('person', 'p_y', 'formal_name', '旧称', layer='confirmed', writer='preset', basis='init')
        s.add_relation(from_id='self', to_id='p_y', kind='friend', layer='confirmed', writer='owner', basis='owner_explicit')
        s.set_address(addressee='p_y', direct='阿旧', intro='这是旧称，我的朋友',
                      writer='owner', basis='owner_explicit')
        s.update_person('p_y', {'display_name': '新称'}, writer='owner', basis='owner_edit')
        snap_y = self._snap()
        res_y = snap_y['resolved']['self>p_y']
        self.assertEqual(snap_y['persons']['p_y']['current']['formal_name']['value'], '新称')
        self.assertTrue(snap_y['persons']['p_y']['current']['formal_name']['locked'])
        self.assertEqual(res_y['direct'], '阿旧')
        self.assertEqual(res_y['intro'], '这是新称，我的朋友')
        self.assertNotIn('旧称', res_y['intro'])

    def test_m6_partial_address_update_keeps_direct_and_locks(self):
        s = self.store
        ev = s.set_address(addressee='p_owner', intro='这是阿澈，我家的家人',
                           writer='owner', basis='owner_update_intro')
        self.assertEqual(ev['payload']['direct'], '阿澈')
        self.assertEqual(ev['payload']['intro'], '这是阿澈，我家的家人')
        snap = self._snap()
        res = snap['resolved']['self>p_owner']
        self.assertEqual(res['direct'], '阿澈')
        self.assertEqual(res['text'], '阿澈')
        self.assertFalse(res['neutral'])
        self.assertEqual(res['intro'], '这是阿澈，我家的家人')
        self.assertEqual(res['intro_certainty'], 'confirmed')
        self.assertEqual(snap['locks']['person:p_owner:formal_address']['value'], '阿澈')
        self.assertEqual(snap['locks']['person:p_owner:intro_formal']['value'], '这是阿澈，我家的家人')
        ev2 = s.set_address(addressee='p_owner', clear_intro=True,
                            writer='owner', basis='owner_clear_intro')
        self.assertEqual(ev2['payload']['direct'], '阿澈')
        self.assertTrue(ev2['payload']['clear_intro'])
        snap2 = self._snap()
        res2 = snap2['resolved']['self>p_owner']
        self.assertEqual(res2['direct'], '阿澈')
        self.assertEqual(res2['text'], '阿澈')
        self.assertFalse(res2['neutral'])
        self.assertIsNone(res2['intro'])
        self.assertEqual(res2['intro_certainty'], 'none')
        self.assertIsNone(snap2['locks']['person:p_owner:intro_formal']['value'])
        before = self._ledger_bytes()
        with self.assertRaises(AuthorityError):
            s.set_address(addressee='p_owner', intro='这是阿澈，我的家人',
                          writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), before)

    def test_m7_merged_source_owner_relation_lock_protects_target_and_split(self):
        s = self.store
        s.create_person(writer='owner', display_name='源友', person_id='p_s', basis='owner')
        s.create_person(writer='owner', display_name='目标友', person_id='p_t', basis='owner')
        owner_rel = s.add_relation(from_id='self', to_id='p_s', kind='friend', layer='confirmed',
                                   writer='owner', basis='owner_explicit')
        merge_ev = s.merge_persons(['p_s'], 'p_t', writer='owner', basis='owner_merge')
        snap = self._snap()
        self.assertEqual(snap['resolved']['self>p_t']['relation_kind'], 'friend')
        self.assertEqual(snap['resolved']['self>p_t']['relation'], '朋友')
        before = self._ledger_bytes()
        snap_before = Path(self.store.snapshot_path).read_bytes()
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_t', kind='colleague', layer='confirmed',
                           writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), before)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snap_before)
        same = s.add_relation(from_id='self', to_id='p_t', kind='friend', layer='confirmed',
                              writer='preset', basis='preset_rerun')
        self.assertEqual(same['id'], owner_rel['id'])
        self.assertEqual(self._ledger_bytes(), before)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snap_before)
        # after split the target has no owner relation lock of its own while
        # the source keeps its owner correction
        s.split_merge(merge_ev['id'], writer='owner', reason='undo')
        snap_split = self._snap()
        self.assertEqual(snap_split['resolved']['self>p_s']['relation_kind'], 'friend')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_s', kind='colleague', layer='confirmed',
                           writer='preset', basis='preset_rerun')
        s.add_relation(from_id='self', to_id='p_t', kind='colleague', layer='confirmed',
                       writer='preset', basis='preset_rerun')
        snap_split2 = self._snap()
        self.assertEqual(snap_split2['resolved']['self>p_s']['relation_kind'], 'friend')
        self.assertEqual(snap_split2['resolved']['self>p_t']['relation_kind'], 'colleague')

        # proposal-accepted merge path: owner can correct the merged target,
        # preset reruns of older/newer kinds are rejected, same kind skips.
        s.create_person(writer='owner', display_name='丙源', person_id='p_ps', basis='owner')
        s.create_person(writer='owner', display_name='丙目标', person_id='p_pt', basis='owner')
        s.add_relation(from_id='self', to_id='p_ps', kind='friend', layer='confirmed',
                       writer='owner', basis='owner_explicit')
        prop = s.propose_merge(['p_ps'], 'p_pt', writer='agent', basis='same person')
        decision = s.decide_proposal(prop['payload']['proposal_id'], accept=True,
                                     writer='owner', note='owner confirmed merge')
        self.assertEqual(self._snap()['resolved']['self>p_pt']['relation_kind'], 'friend')
        before2 = self._ledger_bytes()
        snap_before2 = Path(self.store.snapshot_path).read_bytes()
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_pt', kind='colleague', layer='confirmed',
                           writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), before2)
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), snap_before2)
        owner_ev = s.add_relation(from_id='self', to_id='p_pt', kind='family', layer='confirmed',
                                  writer='owner', basis='owner_explicit')
        snap3 = self._snap()
        self.assertEqual(snap3['resolved']['self>p_pt']['relation_kind'], 'family')
        self.assertEqual(snap3['resolved']['self>p_pt']['relation'], '家人')
        before3 = self._ledger_bytes()
        for stale_kind in ('friend', 'colleague'):
            with self.assertRaises(AuthorityError):
                s.add_relation(from_id='self', to_id='p_pt', kind=stale_kind, layer='confirmed',
                               writer='preset', basis='preset_rerun')
        self.assertEqual(self._ledger_bytes(), before3)
        same_family = s.add_relation(from_id='self', to_id='p_pt', kind='family', layer='confirmed',
                                     writer='preset', basis='preset_rerun')
        self.assertEqual(same_family['id'], owner_ev['id'])
        self.assertEqual(self._ledger_bytes(), before3)
        s.split_merge(decision['id'], writer='owner', reason='undo merge')
        snap4 = self._snap()
        self.assertEqual(snap4['resolved']['self>p_ps']['relation_kind'], 'friend')
        self.assertEqual(snap4['resolved']['self>p_pt']['relation_kind'], 'family')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_ps', kind='colleague', layer='confirmed',
                           writer='preset', basis='preset_rerun')
        with self.assertRaises(AuthorityError):
            s.add_relation(from_id='self', to_id='p_pt', kind='friend', layer='confirmed',
                           writer='preset', basis='preset_rerun')


if __name__ == '__main__':
    unittest.main()
