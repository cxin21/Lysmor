# -*- coding: utf-8 -*-
"""Autonomous social maintenance: proposals, self meetings, decay, merges, CLI, nightly wiring."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
LIFEKERNEL = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LIFEKERNEL) not in sys.path:
    sys.path.insert(0, str(LIFEKERNEL))

from social import AuthorityError, SocialStore, ValidationError
from social import maintenance as sm
from social.maintenance import (
    decay_and_stale, extract_proposals, record_self_meeting, rule_extract,
    run_maintenance, suggest_merges, update_impression,
)


class SocialMaintenanceTests(unittest.TestCase):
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

    def _events(self):
        return self.store.events()

    def _person_created_events(self):
        return [e for e in self._events() if e['kind'] == 'person.created']

    # ------------------------------------------------------------------ extraction
    def test_rule_extract_explicit_patterns_and_conservative(self):
        items = [
            {'id': 'm1', 'text': '我妹妹叫小雅'},
            {'id': 'm2', 'text': '我朋友阿明'},
            {'id': 'm3', 'text': '他叫阿强'},
            {'id': 'm4', 'text': '这是姑姑'},
            {'id': 'm5', 'text': '今天天气不错，我和小明在公园散步'},
            {'id': 'm6', 'text': '阿明和小雅一起吃饭'},
            {'id': 'm7', 'text': '我朋友其实很随和'},
            {'id': 'm8', 'text': '我同事今天又在加班'},
        ]
        raw = rule_extract(items)
        names = [c['display_name'] for c in raw if c['kind'] == 'new_person']
        self.assertEqual(set(names), {'小雅', '阿明', '阿强', '姑姑'})
        # Bare co-occurrence in m5/m6 never yields a candidate.
        self.assertNotIn('小明', names)
        self.assertTrue(all(c.get('item_id') for c in raw))
        self.assertTrue(all(c['kind'] in ('new_person', 'claim', 'relation') for c in raw))

        before_persons = self._snap()['persons']
        res = extract_proposals(self.store, items, source='memory', now='2026-12-18T00:00:00Z')
        self.assertTrue(res['ok'])
        self.assertEqual(res['errors'], [])
        self.assertEqual(len(res['created']), 4)
        self.assertTrue(all(c['kind'] == 'new_person' for c in res['created']))
        snap = self._snap()
        # proposals never enter persons/current
        self.assertEqual(snap['persons'], before_persons)
        self.assertEqual(snap['stats']['pending_proposals'], 4)
        proposals = [p for p in snap['proposals'] if p['kind'] == 'new_person']
        self.assertEqual(len(proposals), 4)
        for pp in proposals:
            self.assertEqual(pp['status'], 'pending')
            self.assertEqual(pp['layer'], 'proposed')
            self.assertEqual(pp['writer'], 'agent')
            self.assertTrue(pp['summary'])
            self.assertTrue(pp['display_name'])
            self.assertTrue(pp['evidence'])
            self.assertTrue(all(e.get('id') in {'m1', 'm2', 'm3', 'm4'} for e in pp['evidence']))
            self.assertNotIn(pp['id'], snap['persons'])
        # repeated run is idempotent: no new events/proposals
        rev = snap['revision']
        res2 = extract_proposals(self.store, items, source='memory', now='2026-12-18T01:00:00Z')
        self.assertTrue(res2['ok'])
        self.assertEqual(res2['created'], [])
        self.assertEqual(len(res2['duplicates']), 4)
        snap2 = self._snap()
        self.assertEqual(snap2['revision'], rev)
        self.assertEqual(snap2['stats']['pending_proposals'], 4)
        # A new item mentioning an already-proposed name does not create a duplicate proposal.
        res3 = extract_proposals(self.store, [{'id': 'm7', 'text': '我朋友阿明'}], source='memory')
        self.assertEqual(res3['created'], [])
        self.assertEqual(len(res3['duplicates']), 1)
        self.assertEqual(self._snap()['revision'], rev)
        # invalid source / non-list extractor are handled without writes
        with self.assertRaises(ValidationError):
            extract_proposals(self.store, items, source='bogus')
        bad = extract_proposals(self.store, items, extractor=lambda xs: {'not': 'a list'})
        self.assertFalse(bad['ok'])
        self.assertTrue(bad['errors'])
        self.assertEqual(self._snap()['revision'], rev)

    def test_malicious_extractor_is_downgraded_to_proposals(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.create_person(writer='owner', display_name='老李', person_id='p_w', basis='x')
        before = self._snap()
        before_person_ids = set(before['persons'])
        before_current = {pid: json.dumps(p['current'], ensure_ascii=False, sort_keys=True)
                          for pid, p in before['persons'].items()}
        before_resolved = json.dumps(before['resolved'], ensure_ascii=False, sort_keys=True)
        base_events = len(self._events())
        items = [{'id': 'd1', 'text': '模型抽取出的一段线索'}]

        def evil(items):
            return [
                # tries to directly create a confirmed owner
                {'kind': 'person.created', 'display_name': '篡位者', 'provisional': False,
                 'is_owner': True, 'writer': 'owner', 'layer': 'confirmed', 'item_id': 'd1',
                 'confidence': 0.99},
                # tries to directly overwrite a confirmed fact via owner layer
                {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_owner',
                 'field': 'formal_name', 'value': '假阿澈', 'layer': 'confirmed',
                 'writer': 'owner', 'item_id': 'd1', 'confidence': 1.0},
                # tries to write learned as self
                {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_z',
                 'field': 'impression', 'value': '模型印象', 'layer': 'learned',
                 'writer': 'self', 'item_id': 'd1'},
                # tries to merge directly through person.merged
                {'kind': 'person.merged', 'source_ids': ['p_z'], 'target_id': 'p_w',
                 'item_id': 'd1'},
                # tries to write confirmed relation directly
                {'kind': 'relation', 'from': 'self', 'to': 'p_owner', 'relation_kind': 'friend',
                 'layer': 'confirmed', 'writer': 'owner', 'item_id': 'd1'},
                # unsupported/direct actions are rejected
                {'kind': 'person.updated', 'person_id': 'p_owner',
                 'patch': {'display_name': '假'}, 'item_id': 'd1'},
                {'kind': 'person.deleted', 'person_id': 'p_owner', 'item_id': 'd1'},
            ]

        res = extract_proposals(s, items, source='dialogue', extractor=evil)
        # person.created + 2 claims + merge + relation downgraded or proposed;
        # person.updated / person.deleted skipped.
        created_kinds = sorted(c['kind'] for c in res['created'])
        self.assertEqual(created_kinds, ['claim', 'claim', 'merge', 'new_person', 'relation'])
        self.assertEqual(len(res['skipped']), 2)
        snap = self._snap()
        # no person was created, current values and resolved stayed unchanged
        self.assertEqual(set(snap['persons']), before_person_ids)
        for pid in before_person_ids:
            self.assertEqual(json.dumps(snap['persons'][pid]['current'], ensure_ascii=False, sort_keys=True),
                             before_current[pid])
        self.assertEqual(json.dumps(snap['resolved'], ensure_ascii=False, sort_keys=True), before_resolved)
        self.assertEqual(snap['persons']['p_owner']['current']['formal_name']['value'], '阿澈')
        self.assertEqual(snap['persons']['p_z']['status'], 'active')
        self.assertEqual(snap['persons']['p_w']['status'], 'active')
        # every new event was written by agent in the proposed channel
        new_events = self._events()[base_events:]
        self.assertEqual(len(new_events), 5)
        for ev in new_events:
            self.assertEqual(ev['writer'], 'agent')
            if ev['kind'] == 'claim.recorded':
                self.assertEqual(ev['payload']['layer'], 'proposed')
            if ev['kind'] == 'relation.asserted':
                self.assertEqual(ev['payload']['layer'], 'proposed')
            self.assertIn(ev['kind'], ('person.proposed', 'claim.recorded', 'relation.asserted', 'merge.proposed'))
        self.assertFalse(any(e['kind'] in ('person.created', 'person.merged', 'person.deleted', 'person.updated')
                             for e in new_events))
        self.assertTrue(all(p['layer'] == 'proposed' for p in snap['proposals']))
        self.assertTrue(all(p['status'] == 'pending' for p in snap['proposals']))
        # claim proposal wasn't applied: formal_name current stayed 阿澈
        self.assertFalse(any(p['kind'] == 'new_person' and p['id'] in snap['persons'] for p in snap['proposals']))
        self.assertTrue(any(p['kind'] == 'new_person' and p['display_name'] == '篡位者'
                             and p['writer'] == 'agent' and p['layer'] == 'proposed'
                             for p in snap['proposals']))
        # malformed candidate / extractor exception are contained
        res_bad = extract_proposals(s, items, extractor=lambda xs: ['not-a-dict', {'kind': 'nonsense'}])
        self.assertTrue(res_bad['ok'])
        self.assertEqual(res_bad['created'], [])
        self.assertEqual(len(res_bad['skipped']), 2)
        res_raise = extract_proposals(s, items, extractor=lambda xs: (_ for _ in ()).throw(RuntimeError('boom')))
        self.assertFalse(res_raise['ok'])
        self.assertIn('boom', res_raise['errors'][0]['error'])

    def test_owner_accept_new_person_and_claim_lock_reject(self):
        s = self.store
        items = [{'id': 'e1', 'text': '我妹妹叫小雅'}]
        res = extract_proposals(s, items, source='memory')
        pid = res['created'][0]['proposal_id']
        self.assertNotIn(pid, self._snap()['persons'])
        # owner accepts with the formal name -> confirmed/locked non-provisional person
        s.decide_proposal(pid, accept=True, writer='owner', corrected_value='张小雅', note='主人确认')
        snap = self._snap()
        self.assertIn(pid, snap['persons'])
        p = snap['persons'][pid]
        self.assertFalse(p['provisional'])
        self.assertEqual(p['display_name'], '张小雅')
        self.assertEqual(p['current']['formal_name']['value'], '张小雅')
        self.assertTrue(p['current']['formal_name']['locked'])
        self.assertEqual(snap['locks']['person:%s:formal_name' % pid]['value'], '张小雅')
        # a proposed claim on an existing person stays out of current until owner accepts
        def claim_extractor(items):
            return [
                {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_owner',
                 'field': 'kinship', 'value': '朋友', 'item_id': 'c1'},
                {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_owner',
                 'field': 'kinship', 'value': '同事', 'item_id': 'c2'},
            ]
        cres = extract_proposals(s, [{'id': 'c1', 'text': 'x'}, {'id': 'c2', 'text': 'y'}],
                                 extractor=claim_extractor)
        # same field different value: two pending proposals, neither in current yet
        self.assertEqual(len(cres['created']), 2)
        self.assertNotIn('kinship', self._snap()['persons']['p_owner']['current'])
        accepted_id = cres['created'][0]['proposal_id']
        rejected_id = cres['created'][1]['proposal_id']
        s.decide_proposal(accepted_id, accept=True, writer='owner', note='ok')
        snap = self._snap()
        cur = snap['persons']['p_owner']['current']['kinship']
        self.assertEqual(cur['value'], '朋友')
        self.assertTrue(cur['locked'])
        self.assertEqual(snap['locks']['person:p_owner:kinship']['value'], '朋友')
        # reject the second: owner's confirmed current stays 朋友, rejected proposal not current
        s.decide_proposal(rejected_id, accept=False, writer='owner', note='no')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_owner']['current']['kinship']['value'], '朋友')
        self.assertEqual([x for x in snap['proposals'] if x['id'] == rejected_id][0]['status'], 'rejected')

    # ------------------------------------------------------------------ self channel
    def test_self_meeting_soft_claims_hearsay_and_hard_rejection(self):
        s = self.store
        n_before = len(self._events())
        res = record_self_meeting(
            s, description='在小区门口遇到一位阿姨，她笑着和我打招呼',
            provisional_name='门口那位阿姨', happened_at='2026-12-01T10:00:00Z',
            evidence=[{'type': 'life_event', 'id': 'le_1'}],
        )
        self.assertTrue(res['ok'])
        self.assertTrue(res['created_person'])
        self.assertEqual(res['basis'], 'direct_observation')
        pid = res['person_id']
        snap = self._snap()
        p = snap['persons'][pid]
        self.assertTrue(p['provisional'])
        self.assertFalse(p['is_owner'])
        self.assertEqual(p['display_name'], '门口那位阿姨')
        imp = p['current']['impression']
        self.assertEqual(imp['layer'], 'learned')
        self.assertEqual(imp['writer'], 'self')
        self.assertEqual(imp['basis'], 'direct_observation')
        self.assertEqual(imp['confidence'], 0.8)
        self.assertEqual(imp['evidence'][0]['id'], 'le_1')
        self.assertTrue(imp['recorded_at'].startswith('2026-12-01T10:00:00'))
        created_ev = [e for e in self._events() if e['kind'] == 'person.created' and
                      e['payload']['person_id'] == pid][0]
        self.assertEqual(created_ev['writer'], 'self')
        self.assertTrue(created_ev['payload']['provisional'])
        # hearsay / inference in text force hearsay/inference basis even if caller says direct
        h = record_self_meeting(
            s, description='听说她是张阿姨的妹妹，好像住在隔壁', provisional_name='隔壁那位',
            basis='direct_observation',
        )
        self.assertEqual(h['basis'], 'hearsay')
        hp = self._snap()['persons'][h['person_id']]
        self.assertTrue(hp['provisional'])
        self.assertNotIn('formal_name', hp['current'])
        self.assertNotIn('kinship', hp['current'])
        self.assertEqual(hp['current']['impression']['basis'], 'hearsay')
        self.assertEqual(hp['current']['impression']['layer'], 'learned')
        inf = record_self_meeting(s, description='她好像不太高兴', provisional_name='那位访客')
        self.assertEqual(inf['basis'], 'inference')
        # adding another meeting to the same person uses person_id and adds learned claims
        more = record_self_meeting(s, description='又遇到她，聊了几句', person_id=pid,
                                   impression='今天气色不错', shared_experience='一起坐了会儿')
        self.assertFalse(more['created_person'])
        self.assertEqual(more['person_id'], pid)
        fields = {c['field'] for c in more['claims']}
        self.assertEqual(fields, {'impression', 'shared_experience'})
        # hard field / confirmed attempts are rejected before any partial write
        n = len(self._events())
        with self.assertRaises(AuthorityError):
            record_self_meeting(s, description='她叫张桂兰', provisional_name='新的人',
                                claims=[{'field': 'formal_name', 'value': '张桂兰'}])
        self.assertEqual(len(self._events()), n)
        with self.assertRaises(AuthorityError):
            record_self_meeting(s, description='新的人', provisional_name='新的人',
                                claims=[{'field': 'impression', 'value': 'x', 'layer': 'confirmed'}])
        self.assertEqual(len(self._events()), n)
        with self.assertRaises(AuthorityError):
            record_self_meeting(s, description='新的人', provisional_name='新的人',
                                claims=[{'field': 'impression', 'value': 'x', 'writer': 'owner'}])
        self.assertEqual(len(self._events()), n)
        # core still enforces self restrictions directly
        with self.assertRaises(AuthorityError):
            s.record_claim('person', pid, 'formal_name', '张桂兰', layer='confirmed', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.record_claim('person', pid, 'formal_name', '张桂兰', layer='learned', writer='self', basis='x')
        with self.assertRaises(AuthorityError):
            s.create_person(writer='self', display_name='非初识', provisional=False, basis='met')
        with self.assertRaises(AuthorityError):
            s.archive_person(pid, writer='self')
        with self.assertRaises(AuthorityError):
            s.merge_persons([pid], 'p_owner', writer='self')
        with self.assertRaises(AuthorityError):
            s.delete_person(pid, writer='self')
        self.assertNotIn('formal_name', self._snap()['persons'][pid]['current'])

    def test_update_impression_only_soft_learned(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        ev = update_impression(s, 'p_z', field='impression', value='笑起来很和气',
                               basis='direct_observation', confidence=0.8,
                               evidence=[{'type': 'life_event', 'id': 'le_9'}])
        self.assertEqual(ev['kind'], 'claim.recorded')
        self.assertEqual(ev['writer'], 'self')
        self.assertEqual(ev['payload']['layer'], 'learned')
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['current']['impression']['value'], '笑起来很和气')
        self.assertEqual(snap['persons']['p_z']['current']['impression']['layer'], 'learned')
        # soft fields including closeness and dormant_hint are allowed
        update_impression(s, 'p_z', field='closeness', value=4, basis='见了几次', confidence=0.6)
        update_impression(s, 'p_z', field='dormant_hint', value=True, basis='最近忙', confidence=0.5)
        snap = self._snap()
        self.assertEqual(snap['persons']['p_z']['current']['closeness']['value'], 4)
        self.assertEqual(snap['persons']['p_z']['current']['dormant_hint']['value'], True)
        # hard / unknown fields are rejected and write nothing
        n = len(self._events())
        for field in ('formal_name', 'kinship', 'boundary', 'mystery_field'):
            with self.assertRaises(AuthorityError):
                update_impression(s, 'p_z', field=field, value='x', basis='guess', confidence=0.4)
        self.assertEqual(len(self._events()), n)
        self.assertNotIn('formal_name', self._snap()['persons']['p_z']['current'])
        # agent cannot write learned directly through this helper
        with self.assertRaises(AuthorityError):
            update_impression(s, 'p_z', field='impression', value='模型推断',
                              basis='inference', confidence=0.4, writer='agent')
        self.assertEqual(len(self._events()), n)

    # ------------------------------------------------------------------ decay
    def test_decay_only_stales_old_soft_learned(self):
        s = self.store
        s.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        s.create_person(writer='owner', display_name='老李', person_id='p_dormant', basis='x')
        s.add_relation(from_id='self', to_id='p_z', kind='friend', layer='confirmed', writer='owner', basis='x')
        old = '2026-11-01T00:00:00Z'
        fresh = '2027-01-20T00:00:00Z'

        def learned(pid, field, value, writer='self', at=old, evidence=None):
            return s.append('claim.recorded', {
                'claim_id': None, 'subject_type': 'person', 'subject_id': pid,
                'field': field, 'value': value, 'layer': 'learned',
            }, writer=writer, basis='direct_observation', confidence=0.6,
                evidence=evidence, at=at)

        old_imp = learned('p_z', 'impression', '旧印象')['payload']['claim_id']
        old_shared = learned('p_z', 'shared_experience', '很久以前一起吃饭')['payload']['claim_id']
        fresh_recent = learned('p_z', 'recent', '最近在学书法', at=fresh,
                               evidence=[{'type': 'life_event', 'id': 'le_fresh'}])['payload']['claim_id']
        # Owner confirmed old hard fact and old soft fact (with lock).
        conf_hard = s.append('claim.recorded', {
            'claim_id': None, 'subject_type': 'person', 'subject_id': 'p_z',
            'field': 'formal_name', 'value': '张建国', 'layer': 'confirmed',
        }, writer='owner', basis='owner_explicit', at='2026-01-01T00:00:00Z')['payload']['claim_id']
        conf_soft = s.append('claim.recorded', {
            'claim_id': None, 'subject_type': 'person', 'subject_id': 'p_z',
            'field': 'closeness', 'value': '亲近', 'layer': 'confirmed',
        }, writer='owner', basis='owner_explicit', at='2026-01-01T00:00:00Z')['payload']['claim_id']
        # A learned soft claim on a locked field must be skipped as locked.
        locked_learned = learned('p_z', 'closeness', '每天想见')['payload']['claim_id']
        # A learned hard/unknown field must never be staled.
        learned_hard = s.append('claim.recorded', {
            'claim_id': 'clm_learned_hard', 'subject_type': 'person', 'subject_id': 'p_z',
            'field': 'formal_name', 'value': '旧名', 'layer': 'learned',
        }, writer='owner', basis='old learned hard', at=old)['payload']['claim_id']
        dorm_imp = learned('p_dormant', 'impression', '很久没联系了')['payload']['claim_id']

        before_snap = self._snap()
        before_events = len(self._events())
        dry = decay_and_stale(s, now='2027-02-01T00:00:00Z', max_age_days=30, dry_run=True)
        self.assertTrue(dry['dry_run'])
        self.assertEqual(dry['staled'], [])
        self.assertEqual(dry['staled_count'], 0)
        self.assertEqual(len(self._events()), before_events)
        cand_ids = {c['claim_id'] for c in dry['candidates']}
        self.assertEqual(cand_ids, {old_imp, old_shared, dorm_imp})
        self.assertEqual(self._snap()['revision'], before_snap['revision'])
        # actual run
        res = decay_and_stale(s, now='2027-02-01T00:00:00Z', max_age_days=30)
        self.assertTrue(res['ok'])
        self.assertEqual(res['errors'], [])
        self.assertEqual(set(res['staled_ids']), {old_imp, old_shared, dorm_imp})
        self.assertEqual(res['staled_count'], 3)
        snap = self._snap()
        self.assertEqual(snap['revision'], before_snap['revision'] + 3)
        pz_claims = snap['persons']['p_z']['claims']
        for field, cid in (('impression', old_imp), ('shared_experience', old_shared)):
            rec = [c for c in pz_claims[field] if c['id'] == cid][0]
            self.assertEqual(rec['status'], 'stale')
        dorm_rec = [c for c in snap['persons']['p_dormant']['claims']['impression'] if c['id'] == dorm_imp][0]
        self.assertEqual(dorm_rec['status'], 'stale')
        # fresh, locked learned, confirmed and non-soft learned untouched
        rec_fresh = [c for c in pz_claims['recent'] if c['id'] == fresh_recent][0]
        self.assertEqual(rec_fresh['status'], 'active')
        rec_locked = [c for c in pz_claims['closeness'] if c['id'] == locked_learned][0]
        self.assertEqual(rec_locked['status'], 'active')
        rec_hard = [c for c in pz_claims['formal_name'] if c['id'] == learned_hard][0]
        self.assertEqual(rec_hard['status'], 'active')
        for cid in (conf_hard, conf_soft):
            recs = [c for field in pz_claims.values() for c in field if c['id'] == cid]
            self.assertEqual(len(recs), 1)
            self.assertEqual(recs[0]['status'], 'active')
            self.assertEqual(recs[0]['layer'], 'confirmed')
        self.assertEqual(snap['persons']['p_z']['current']['formal_name']['value'], '张建国')
        self.assertEqual(snap['persons']['p_z']['current']['closeness']['value'], '亲近')
        self.assertEqual(snap['persons']['p_z']['status'], 'active')
        rels = [r for r in snap['relations'].values() if r['from'] == 'self' and r['to'] == 'p_z']
        self.assertTrue(rels)
        self.assertTrue(all(r['status'] == 'active' for r in rels))
        # dormant hint suggestions are derived, not written as confirmed facts
        dorm_ids = {d['person_id'] for d in res['dormant_candidates']}
        self.assertIn('p_dormant', dorm_ids)
        self.assertNotIn('p_owner', dorm_ids)
        new_events = self._events()[before_events:]
        self.assertTrue(all(e['kind'] == 'claim.staled' and e['writer'] == 'agent' for e in new_events))
        # repeat run makes no further changes
        res2 = decay_and_stale(s, now='2027-02-01T00:00:00Z', max_age_days=30)
        self.assertEqual(res2['staled_count'], 0)
        with self.assertRaises(ValidationError):
            decay_and_stale(s, now='not-a-date')
        with self.assertRaises(ValidationError):
            decay_and_stale(s, max_age_days=-1)

    # ------------------------------------------------------------------ merges
    def test_suggest_merges_duplicate_names_aliases_and_similar_labels(self):
        s = self.store
        s.create_person(writer='owner', display_name='老李', person_id='p_same1', basis='x')
        s.create_person(writer='owner', display_name='老李', person_id='p_same2', basis='x')
        s.create_person(writer='owner', display_name='王师傅', person_id='p_alias1', basis='x')
        s.update_person('p_alias1', {'aliases': ['王叔']}, writer='owner', basis='x')
        s.create_person(writer='owner', display_name='王叔', person_id='p_alias2', basis='x')
        s.create_person(writer='self', display_name='小区门口那位阿姨', provisional=True,
                        person_id='p_init1', basis='met at gate')
        s.create_person(writer='self', display_name='小区门口阿姨', provisional=True,
                        person_id='p_init2', basis='met at gate again')
        s.create_person(writer='owner', display_name='完全不同的名字', person_id='p_other', basis='x')
        before_events = len(self._events())
        before_aliases = {pid: list(p['aliases']) for pid, p in self._snap()['persons'].items()}
        res = suggest_merges(s)
        pairs = {frozenset(x['source_ids'] + [x['target_id']]): x for x in res}
        self.assertIn(frozenset(['p_same1', 'p_same2']), pairs)
        self.assertIn(frozenset(['p_alias1', 'p_alias2']), pairs)
        self.assertIn(frozenset(['p_init1', 'p_init2']), pairs)
        self.assertEqual(len(res), 3)
        for x in res:
            self.assertEqual(x['kind'], 'merge')
            self.assertEqual(x['status'], 'pending')
            self.assertTrue(x['created'])
            self.assertTrue(x['proposal_id'])
            self.assertTrue(x['reason'])
        # deterministic target preference: non-provisional with alias/claims wins; tie by id
        self.assertEqual(pairs[frozenset(['p_alias1', 'p_alias2'])]['target_id'], 'p_alias1')
        self.assertEqual(pairs[frozenset(['p_same1', 'p_same2'])]['target_id'], 'p_same1')
        self.assertEqual(pairs[frozenset(['p_init1', 'p_init2'])]['reason'], 'similar_provisional_label')
        snap = self._snap()
        pending_merges = [p for p in snap['proposals'] if p['kind'] == 'merge' and p['status'] == 'pending']
        self.assertEqual(len(pending_merges), 3)
        # no automatic merge: all persons still active, aliases untouched
        for pid in ('p_same1', 'p_same2', 'p_alias1', 'p_alias2', 'p_init1', 'p_init2'):
            self.assertEqual(snap['persons'][pid]['status'], 'active')
        self.assertEqual({pid: list(p['aliases']) for pid, p in snap['persons'].items()}, before_aliases)
        self.assertFalse(any(e['kind'] == 'person.merged' for e in self._events()))
        self.assertFalse(any(e['kind'] == 'proposal.decided' for e in self._events()))
        # repeated run is idempotent and returns the same suggestions
        rev = snap['revision']
        res2 = suggest_merges(s)
        self.assertEqual(len(res2), 3)
        self.assertTrue(all(x['created'] is False for x in res2))
        self.assertEqual({x['proposal_id'] for x in res2}, {x['proposal_id'] for x in res})
        snap2 = self._snap()
        self.assertEqual(snap2['revision'], rev)
        self.assertEqual(len([p for p in snap2['proposals'] if p['kind'] == 'merge']), 3)
        self.assertEqual(self._events()[before_events:][0]['kind'], 'merge.proposed')

    # ------------------------------------------------------------------ orchestration + CLI
    def test_run_maintenance_and_fault_isolation(self):
        s = self.store
        # seed a duplicate pair so suggest_merges has something to do
        s.create_person(writer='owner', display_name='老李', person_id='p_l1', basis='x')
        s.create_person(writer='owner', display_name='老李', person_id='p_l2', basis='x')
        old = '2026-11-01T00:00:00Z'
        s.append('claim.recorded', {
            'claim_id': None, 'subject_type': 'person', 'subject_id': 'p_l1',
            'field': 'impression', 'value': '旧印象', 'layer': 'learned',
        }, writer='self', basis='direct_observation', at=old)
        now = '2027-02-01T00:00:00Z'
        res = run_maintenance(self.root, items=[{'id': 'rm1', 'text': '我妹妹叫小雅'}], now=now)
        self.assertTrue(res['ok'])
        self.assertEqual(res['errors'], [])
        self.assertEqual(len(res['extract']['created']), 1)
        self.assertEqual(res['extract']['created'][0]['display_name'], '小雅')
        self.assertTrue(res['suggest_merges'])
        self.assertEqual(res['merges'], res['suggest_merges'])
        self.assertEqual(res['decay']['staled_count'], 1)
        self.assertTrue(res['decay']['staled_ids'])
        snap = self._snap()
        self.assertEqual(len(snap['persons']), 3)  # owner + p_l1 + p_l2
        # extractor exception is isolated; merge suggestion and decay still run
        def boom(items):
            raise RuntimeError('extractor exploded')
        res_fail = run_maintenance(self.root, items=[{'id': 'rm2', 'text': 'x'}],
                                   now=now, extractor=boom)
        self.assertFalse(res_fail['ok'])
        self.assertFalse(res_fail['extract']['ok'])
        self.assertIn('extractor exploded', res_fail['extract']['errors'][0]['error'])
        self.assertIsNotNone(res_fail['suggest_merges'])
        self.assertIsInstance(res_fail['suggest_merges'], list)
        self.assertIsNotNone(res_fail['decay'])
        # bad now fails extraction and decay but merge suggestions still complete
        res_bad_now = run_maintenance(self.root, items=[{'id': 'rm3', 'text': 'x'}], now='bad-date')
        self.assertFalse(res_bad_now['ok'])
        steps = {e['step'] for e in res_bad_now['errors']}
        self.assertEqual(steps, {'extract', 'decay'})
        self.assertIsInstance(res_bad_now['suggest_merges'], list)

    def test_cli_run_extract_decay_suggest_merges(self):
        items_path = os.path.join(self.root, 'items.json')
        with open(items_path, 'w', encoding='utf-8') as f:
            json.dump([{'id': 'cli1', 'text': '我朋友阿明'}], f, ensure_ascii=False)
        env = dict(os.environ)
        env['PYTHONIOENCODING'] = 'utf-8'
        env['PYTHONUTF8'] = '1'
        env['LYSMOR_DATA_DIR'] = self.root
        env['PYTHONPATH'] = str(LIFEKERNEL) + os.pathsep + env.get('PYTHONPATH', '')

        def run_cli(*args):
            cp = subprocess.run(
                [sys.executable, '-m', 'social.maintenance', '--data-root', self.root, *args],
                cwd=str(ROOT), env=env, capture_output=True, text=True, encoding='utf-8',
                timeout=60,
            )
            self.assertEqual(cp.returncode, 0, msg=cp.stderr or cp.stdout)
            return json.loads(cp.stdout)

        out_extract = run_cli('extract', '--items-file', items_path, '--source', 'memory',
                             '--now', '2026-12-18T00:00:00Z')
        self.assertTrue(out_extract['ok'])
        self.assertEqual(len(out_extract['created']), 1)
        self.assertIn('阿明', [p['display_name'] for p in self._snap()['proposals']])
        out_run = run_cli('run', '--items-file', items_path, '--now', '2026-12-18T00:00:00Z')
        self.assertTrue(out_run['ok'])
        self.assertIsInstance(out_run['extract'], dict)
        self.assertIsInstance(out_run['suggest_merges'], list)
        self.assertIsInstance(out_run['decay'], dict)
        out_decay_dry = run_cli('decay', '--now', '2027-02-01T00:00:00Z', '--dry-run')
        self.assertTrue(out_decay_dry['dry_run'])
        self.assertEqual(out_decay_dry['staled_count'], 0)
        out_merges = run_cli('suggest-merges')
        self.assertIsInstance(out_merges, list)
        # run without items only does stale + merges, no extraction step
        out_run2 = run_cli('run', '--now', '2027-02-01T00:00:00Z')
        self.assertTrue(out_run2['ok'])
        self.assertIsNone(out_run2['extract'])

    # ------------------------------------------------------------------ nightly wiring
    def test_nightly_brain_wiring_best_effort(self):
        s = self.store
        s.create_person(writer='owner', display_name='老李', person_id='p_n1', basis='x')
        s.create_person(writer='owner', display_name='老李', person_id='p_n2', basis='x')
        calls = []

        class _Brain:
            OLLAMA = 'stub'
            MODEL = 'stub'
            DB = os.path.join(self.root, 'no-such-memory.db')
            @staticmethod
            def build_self():
                calls.append('build_self')
            @staticmethod
            def _llm(prompt, n):
                calls.append('_llm')
                return ''

        stub = types.ModuleType('companion_brain')
        stub.OLLAMA = _Brain.OLLAMA
        stub.MODEL = _Brain.MODEL
        stub.DB = _Brain.DB
        stub.build_self = _Brain.build_self
        stub._llm = _Brain._llm
        old_path = list(sys.path)
        old_cwd = os.getcwd()
        module_name = 'nightly_brain_under_test'
        try:
            os.chdir(self.root)
            with mock.patch.dict(sys.modules, {'requests': types.ModuleType('requests'),
                                                'companion_brain': stub}), \
                 mock.patch.dict(os.environ, {'LYSMOR_DATA_DIR': self.root}):
                spec = importlib.util.spec_from_file_location(
                    module_name, str(ROOT / 'code' / 'tools' / 'nightly_brain.py'))
                nb = importlib.util.module_from_spec(spec)
                sys.modules[module_name] = nb
                spec.loader.exec_module(nb)
                # avoid touching memory DB / writing pending memories during smoke
                nb._recent_memories = lambda *a, **k: []
                out = io.StringIO()
                with contextlib.redirect_stdout(out):
                    nb.main()
                self.assertIn('build_self', calls)
                self.assertIn('done', out.getvalue())
                # wiring actually ran maintenance against the env data root
                snap = self._snap()
                self.assertTrue(any(p['kind'] == 'merge' and p['status'] == 'pending'
                                    for p in snap['proposals']))
                # failure in maintenance is logged and never blocks the nightly task
                with mock.patch.object(sm, 'run_maintenance', side_effect=RuntimeError('social down')):
                    out2 = io.StringIO()
                    with contextlib.redirect_stdout(out2):
                        rv = nb.main()
                    self.assertIsNone(rv)
                    self.assertIn('done', out2.getvalue())
                    self.assertIn('social maintenance failed', out2.getvalue())
                    self.assertIn('social down', out2.getvalue())
        finally:
            sys.path[:] = old_path
            os.chdir(old_cwd)
            sys.modules.pop(module_name, None)


if __name__ == '__main__':
    unittest.main()
