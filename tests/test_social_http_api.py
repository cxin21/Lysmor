# -*- coding: utf-8 -*-
"""Tests for the owner-only 人物志 HTTP API and static page.

All tests use temporary data roots and never touch the real repository data/.
They call handle_social_get / handle_social_post directly and also exercise a
real ThreadingHTTPServer on a random loopback port with urllib.
"""
from __future__ import annotations

import json
import os
import re
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock
from urllib import error as urlerror
from urllib import parse as urlparse
from urllib import request as urlrequest

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from social import SocialStore, migrate_from_legacy  # noqa: E402
from social import http_api  # noqa: E402
from social.voiceprints import VoiceprintCustody  # noqa: E402

STATIC = LK / 'standalone_static'
VECTOR = np.asarray([1.0, 0.0, 0.0, 0.0], dtype=np.float32)


def walk_keys(value):
    if isinstance(value, dict):
        for key, val in value.items():
            yield str(key)
            yield from walk_keys(val)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_keys(item)


class SocialHttpApiTestBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        self.store = SocialStore(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def seed_ledger(self):
        result = migrate_from_legacy(self.root, apply=True)
        self.assertTrue(result['applied'], result)

    def get(self, path, query=None, root=None):
        return http_api.handle_social_get(
            path, query if query is not None else {},
            data_root=self.root if root is None else root,
        )

    def post(self, path, body, root=None):
        return http_api.handle_social_post(
            path, body, data_root=self.root if root is None else root,
        )

    def snapshot(self):
        status, payload = self.get('/api/social/snapshot')
        self.assertEqual(status, 200, payload)
        return payload

    def create_person(self, name, person_id=None, **extra):
        body = {'display_name': name}
        if person_id is not None:
            body['person_id'] = person_id
        body.update(extra)
        status, payload = self.post('/api/social/people', body)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload.get('ok'), payload)
        return payload['person_id'], payload

    def assert_no_voice_vectors(self, payload):
        for key in walk_keys(payload):
            low = key.lower()
            self.assertNotIn('embedding', low)
            self.assertNotIn('vector', low)
        text = json.dumps(payload, ensure_ascii=False)
        self.assertNotIn('embedding', text.lower())
        self.assertNotIn('vector', text.lower())


class SocialHttpReadTests(SocialHttpApiTestBase):
    def test_uninitialized_reads_are_tolerant_and_do_not_create_ledger(self):
        self.assertIsNone(http_api.handle_social_get('/api/other', {}, data_root=self.root))
        self.assertIsNone(http_api.handle_social_post('/api/other', {}, data_root=self.root))

        for path in ('/api/social/snapshot', '/api/social/people', '/api/social/proposals',
                     '/api/social/events', '/api/social/meta'):
            status, payload = self.get(path)
            self.assertEqual(status, 200, (path, payload))
            self.assertFalse(payload.get('ok'), path)
            self.assertFalse(payload.get('initialized'), path)
            self.assertIn('尚未建立社交账本', payload.get('message', ''), path)
        status, payload = self.get('/api/social/people/someone')
        self.assertEqual(status, 200)
        self.assertFalse(payload.get('ok'))
        self.assertIsNone(payload.get('person'))
        self.assertFalse(os.path.exists(self.store.events_path))

        status, payload = self.get('/api/social/voiceprints')
        self.assertEqual(status, 200)
        self.assertTrue(payload.get('ok'))
        self.assertEqual(payload.get('template_count'), 0)

        # An owner create initializes the ledger without migration.
        status, created = self.post('/api/social/people', {'display_name': '第一位', 'person_id': 'p_first'})
        self.assertEqual(status, 200, created)
        self.assertTrue(created.get('ok'))
        self.assertTrue(self.snapshot().get('ok'))

    def test_unknown_routes_bad_inputs_and_error_mapping(self):
        self.seed_ledger()
        self.assertEqual(self.get('/api/social/nope')[0], 404)
        self.assertEqual(self.get('/api/social/people/self')[0], 404)
        self.assertEqual(self.get('/api/social/people/ghost')[0], 404)
        self.assertEqual(self.get('/api/social/events', {'person_id': 'ghost'})[0], 404)
        self.assertEqual(self.get('/api/social/events', {'limit': 'abc'})[0], 400)
        self.assertEqual(self.get('/api/social/events', {'limit': '-1'})[0], 400)
        self.assertEqual(self.get('/api/social/proposals', {'status': 'bogus'})[0], 400)
        self.assertEqual(self.get('/api/social/events', {'since_seq': 'x'})[0], 400)

        self.assertEqual(self.post('/api/social/nope', {})[0], 404)
        self.assertEqual(self.post('/api/social/people', 'not-a-dict')[0], 400)
        self.assertEqual(self.post('/api/social/people', {})[0], 400)
        self.assertEqual(self.post('/api/social/people', {'display_name': 'x', 'provisional': 'yes'})[0], 400)
        self.assertEqual(self.post('/api/social/people/ghost/claims', {'field': 'formal_name', 'value': 'x'})[0], 404)
        self.assertEqual(self.post('/api/social/proposals/ghost/decide', {'accept': True})[0], 404)
        self.assertEqual(self.post('/api/social/split', {'merge_event_id': 'mrg_missing'})[0], 404)

        # A 403 from the core authority layer (owner cannot be a merge source).
        self.create_person('甲', 'p_a')
        status, payload = self.post('/api/social/merge', {'source_ids': ['p_owner'], 'target_id': 'p_a'})
        self.assertEqual(status, 403, payload)
        self.assertFalse(payload['ok'])
        status, payload = self.post('/api/social/merge', {'source_ids': ['p_a', 'p_a'], 'target_id': 'p_a'})
        self.assertEqual(status, 400, payload)
        status, payload = self.post('/api/social/merge', {'source_ids': ['p_a'], 'target_id': 'ghost'})
        self.assertEqual(status, 404, payload)

        # Unexpected errors become a safe 500 summary (no path / stack trace).
        secret = 'boom D:\\\\secret\\\\embeddings.npy [0.25, 0.75] Traceback'
        with mock.patch.object(http_api, 'SocialStore', side_effect=RuntimeError(secret)):
            status, payload = self.get('/api/social/snapshot')
            self.assertEqual(status, 500)
            self.assertEqual(payload.get('code'), 'internal_error')
            text = json.dumps(payload, ensure_ascii=False)
            self.assertNotIn('secret', text)
            self.assertNotIn('Traceback', text)
            self.assertNotIn('0.75', text)
            status, payload = self.post('/api/social/people', {'display_name': 'x'})
            self.assertEqual(status, 500)
            self.assertEqual(payload.get('code'), 'internal_error')
            self.assertNotIn('secret', json.dumps(payload, ensure_ascii=False))

        # Corrupt ledger on a read endpoint degrades to a clear ok:false payload, not a 500.
        with tempfile.TemporaryDirectory() as broken_root:
            social_dir = os.path.join(broken_root, 'state', 'social')
            os.makedirs(social_dir, exist_ok=True)
            with open(os.path.join(social_dir, 'events.jsonl'), 'w', encoding='utf-8') as fh:
                fh.write('{not json}\n')
            status, payload = http_api.handle_social_get('/api/social/snapshot', {}, data_root=broken_root)
            self.assertEqual(status, 200)
            self.assertFalse(payload.get('ok'))
            self.assertTrue(payload.get('initialized'))
            self.assertIn('message', payload)


class SocialHttpOwnerFlowTests(SocialHttpApiTestBase):
    def test_people_claims_lock_and_read_models(self):
        self.seed_ledger()
        pid, created = self.create_person('林阿姨', 'p_lin', notes='楼下邻居')
        self.assertEqual(pid, 'p_lin')
        self.assertEqual(created['result']['kind'], 'person.created')
        self.assertEqual(created['result']['writer'], 'owner')
        self.assertEqual(len(created['events']), 2)
        self.assertTrue(created['person']['notes'] == '楼下邻居')

        status, people = self.get('/api/social/people')
        self.assertEqual(status, 200)
        self.assertTrue(people['ok'])
        self.assertEqual(people['owner_id'], 'p_owner')
        self.assertEqual(people['owner']['display_name'], '何晨')
        ids = [p['id'] for p in people['persons']]
        self.assertIn('p_owner', ids)
        self.assertIn('p_lin', ids)
        self.assertNotIn('self', ids)
        lin = next(p for p in people['persons'] if p['id'] == 'p_lin')
        self.assertEqual(lin['status'], 'active')
        self.assertFalse(lin['provisional'])
        self.assertEqual(lin['pending_count'], 0)

        self.create_person('修鞋师傅', 'p_shoe', provisional=True)
        self.assertTrue(self.snapshot()['persons']['p_shoe']['provisional'])

        status, detail = self.get('/api/social/people/p_lin')
        self.assertEqual(status, 200)
        self.assertTrue(detail['ok'])
        self.assertEqual(detail['display_name'], '林阿姨')
        self.assertEqual(detail['current'], {})
        self.assertTrue(detail['timeline'])
        for ev in detail['timeline']:
            for key in ('who', 'when', 'why', 'basis', 'evidence', 'locked', 'seq', 'kind', 'writer'):
                self.assertIn(key, ev)

        # Owner confirms a fact -> lock.
        status, res = self.post('/api/social/people/p_lin/claims', {
            'field': 'formal_name', 'value': '林秀兰', 'basis': '主人确认', 'evidence': '主人当面告知',
        })
        self.assertEqual(status, 200, res)
        self.assertTrue(res['claim']['locked'])
        self.assertEqual(res['claim']['writer'], 'owner')
        self.assertEqual(res['claim']['layer'], 'confirmed')
        claim2_event_id = res['result']['id']
        snap = self.snapshot()
        cur = snap['persons']['p_lin']['current']['formal_name']
        self.assertEqual(cur['value'], '林秀兰')
        self.assertTrue(cur['locked'])
        self.assertEqual(snap['locks']['person:p_lin:formal_name']['value'], '林秀兰')

        # Owner corrects again -> old claim superseded, lock refreshed.
        status, res2 = self.post('/api/social/people/p_lin/claims', {
            'field': 'formal_name', 'value': '林秀兰女士', 'basis': '主人再次纠正',
        })
        self.assertEqual(status, 200, res2)
        snap = self.snapshot()
        history = snap['persons']['p_lin']['claims']['formal_name']
        self.assertEqual(len(history), 2)
        statuses = {c['value']: c['status'] for c in history}
        self.assertEqual(statuses['林秀兰'], 'superseded')
        self.assertEqual(statuses['林秀兰女士'], 'active')
        self.assertEqual(snap['persons']['p_lin']['current']['formal_name']['value'], '林秀兰女士')
        self.assertEqual(snap['locks']['person:p_lin:formal_name']['value'], '林秀兰女士')
        self.assertNotEqual(res['result']['id'], res2['result']['id'])
        claim2_event_id = res2['result']['id']

        # Learned observations with confidence/evidence and object values.
        status, res3 = self.post('/api/social/people/p_lin/claims', {
            'field': 'impression', 'value': '爱笑', 'layer': 'learned',
            'confidence': 0.8, 'evidence': '今天在楼下聊天',
        })
        self.assertEqual(status, 200, res3)
        self.assertEqual(res3['claim']['layer'], 'learned')
        self.assertFalse(res3['claim']['locked'])
        status, res4 = self.post('/api/social/people/p_lin/claims', {
            'field': 'clue', 'value': {'heard': '喜欢花'}, 'layer': 'learned', 'confidence': 0.5,
        })
        self.assertEqual(status, 200, res4)
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_lin']['current']['impression']['value'], '爱笑')
        self.assertEqual(snap['persons']['p_lin']['current']['clue']['value'], {'heard': '喜欢花'})
        status, detail = self.get('/api/social/people/p_lin')
        self.assertTrue(detail['current']['formal_name']['locked'])
        self.assertEqual(len(detail['claims']['formal_name']), 2)
        locked_events = [ev for ev in detail['timeline'] if ev.get('locked')]
        self.assertTrue(any(ev['id'] == claim2_event_id for ev in locked_events))
        self.assertTrue(any(ev['kind'] == 'claim.recorded' and ev['why'] == '主人确认' for ev in detail['timeline']))

        # Meta, events, limit, ordering.
        status, meta = self.get('/api/social/meta')
        self.assertEqual(status, 200)
        self.assertEqual(meta['schema_version'], 1)
        self.assertEqual(meta['revision'], snap['revision'])
        self.assertEqual(meta['owner']['text'], '主人')
        self.assertEqual(meta['owner']['direct_certainty'], 'confirmed')
        self.assertEqual(meta['stats']['events'], snap['revision'])
        self.assertTrue(meta['voiceprints']['available'])
        status, events = self.get('/api/social/events', {'person_id': 'p_lin', 'limit': '2'})
        self.assertEqual(status, 200)
        self.assertEqual(len(events['events']), 2)
        self.assertGreaterEqual(events['events'][0]['seq'], events['events'][1]['seq'])
        status, all_events = self.get('/api/social/events', {'limit': '3'})
        self.assertEqual(status, 200)
        self.assertLessEqual(len(all_events['events']), 3)

    def test_update_address_and_relations_resolve(self):
        self.seed_ledger()
        self.create_person('阿姨', 'p_aunt')
        status, res = self.post('/api/social/people/p_aunt/update', {
            'display_name': '姑姑', 'aliases': ['姑妈', '小姑'], 'notes': '父亲的妹妹',
        })
        self.assertEqual(status, 200, res)
        status, detail = self.get('/api/social/people/p_aunt')
        self.assertEqual(detail['display_name'], '姑姑')
        self.assertEqual(detail['aliases'], ['姑妈', '小姑'])
        self.assertEqual(detail['notes'], '父亲的妹妹')
        status, res = self.post('/api/social/people/p_aunt/update', {'aliases': '姑妈，姑姑的妹妹\n小姑'})
        self.assertEqual(status, 200, res)
        self.assertEqual(self.snapshot()['persons']['p_aunt']['aliases'], ['姑妈', '姑姑的妹妹', '小姑'])
        self.assertEqual(self.post('/api/social/people/p_aunt/update', {})[0], 400)
        self.assertEqual(self.post('/api/social/people/ghost/update', {'display_name': 'x'})[0], 404)

        # Address: set then correct; both snapshot and resolve reflect the owner's latest word.
        status, res = self.post('/api/social/address', {
            'addressee': 'p_aunt', 'direct': '姑姑', 'intro': '这是姑姑，我的家人',
            'formal': True, 'basis': '主人说',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['direct'], '姑姑')
        self.assertEqual(res['resolved']['direct_certainty'], 'confirmed')
        self.assertEqual(res['resolved']['intro'], '这是姑姑，我的家人')
        self.assertEqual(res['resolved']['intro_certainty'], 'confirmed')
        snap = self.snapshot()
        self.assertEqual(snap['resolved']['self>p_aunt']['text'], '姑姑')
        self.assertEqual(snap['resolved']['self>p_aunt']['source'], 'owner')

        status, res = self.post('/api/social/address', {
            'addressee': 'p_aunt', 'direct': '小姑', 'intro': '这是小姑', 'basis': '改口',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['text'], '小姑')
        status, detail = self.get('/api/social/people/p_aunt')
        self.assertEqual(detail['resolved']['text'], '小姑')
        self.assertEqual(detail['resolved']['direct'], '小姑')
        self.assertTrue(len(detail['addresses']) >= 2)
        self.assertTrue(all('layer' in a and 'status' in a for a in detail['addresses']))
        self.assertEqual(self.post('/api/social/address', {'addressee': 'p_aunt'})[0], 400)
        self.assertEqual(self.post('/api/social/address', {'addressee': 'ghost', 'direct': 'x'})[0], 404)
        self.assertEqual(self.post('/api/social/address', {'addressee': 'p_aunt', 'direct': 'x', 'speaker': 'p_owner'})[0], 400)

        # Relations: confirmed family edge drives relation resolution.
        status, res = self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_aunt', 'kind': 'family',
            'layer': 'confirmed', 'confidence': 1.0, 'basis': '主人告知',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['relation']['kind'], 'family')
        self.assertEqual(res['relation']['layer'], 'confirmed')
        self.assertEqual(res['relation']['writer'], 'owner')
        status, detail = self.get('/api/social/people/p_aunt')
        self.assertTrue(any(r['kind'] == 'family' and r['status'] == 'active' for r in detail['relations']))
        self.assertEqual(detail['resolved']['relation'], '家人')
        self.assertEqual(detail['resolved']['relation_certainty'], 'confirmed')
        self.assertEqual(detail['resolved']['relation_kind'], 'family')

        status, res = self.post('/api/social/relations', {
            'from_id': 'p_owner', 'to_id': 'p_aunt', 'kind': 'friend',
            'layer': 'learned', 'confidence': 0.6, 'basis': '小满观察',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['relation']['layer'], 'learned')
        self.assertEqual(self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_aunt', 'kind': 'friend', 'layer': 'learned',
        })[0], 200)
        # Latest learned relation supersedes the earlier learned same-endpoint edge.
        snap = self.snapshot()
        learned = [r for r in snap['relations'].values()
                   if r['from'] == 'self' and r['to'] == 'p_aunt' and r['layer'] == 'learned']
        self.assertEqual(sum(1 for r in learned if r['status'] == 'active'), 1)
        self.assertEqual(self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'ghost', 'kind': 'friend',
        })[0], 404)
        self.assertEqual(self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'self', 'kind': 'friend',
        })[0], 400)
        # Confirmed family edge still wins over learned relation for resolved relation.
        self.assertEqual(self.get('/api/social/people/p_aunt')[1]['resolved']['relation'], '家人')

    def test_address_explicit_intro_clear_and_clear_intro_flag(self):
        self.seed_ledger()
        self.create_person('阿姨', 'p_clear')

        # Migrated owner preset has an intro; a direct-only owner correction
        # with explicit clear_intro must drop that stale intro for good.
        snap = self.snapshot()
        self.assertTrue(snap['resolved']['self>p_owner'].get('intro'))
        status, res = self.post('/api/social/address', {
            'addressee': 'p_owner', 'direct': '小澈', 'clear_intro': True,
            'basis': '纠正称呼',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['direct'], '小澈')
        self.assertIsNone(res['resolved']['intro'])
        self.assertIsNone(self.snapshot()['resolved']['self>p_owner']['intro'])

        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'direct': '阿婆', 'intro': '这是阿婆',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['intro'], '这是阿婆')

        # Renaming direct while sending "intro": null clears the intro too.
        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'direct': '外婆', 'intro': None,
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['direct'], '外婆')
        self.assertIsNone(res['resolved']['intro'])

        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'direct': '外婆', 'intro': '这是外婆',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['direct'], '外婆')
        self.assertEqual(res['resolved']['intro'], '这是外婆')

        # Only clear_intro=true (no direct/intro) is accepted and clears it.
        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'clear_intro': True,
        })
        self.assertEqual(status, 200, res)
        self.assertIsNone(res['resolved']['intro'])
        self.assertIsNone(self.snapshot()['resolved']['self>p_clear']['intro'])

        # Explicit empty string behaves like null/clear_intro.
        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'direct': '阿婆', 'intro': '这是阿婆',
        })
        self.assertEqual(status, 200, res)
        self.assertEqual(res['resolved']['intro'], '这是阿婆')
        status, res = self.post('/api/social/address', {
            'addressee': 'p_clear', 'intro': '',
        })
        self.assertEqual(status, 200, res)
        self.assertIsNone(res['resolved']['intro'])

        # Bad clear inputs stay 400; nothing silently falls back to the old intro.
        self.assertEqual(self.post('/api/social/address', {
            'addressee': 'p_clear', 'clear_intro': 'yes',
        })[0], 400)
        self.assertEqual(self.post('/api/social/address', {
            'addressee': 'p_clear', 'intro': '冲突', 'clear_intro': True,
        })[0], 400)
        self.assertEqual(self.post('/api/social/address', {'addressee': 'p_clear'})[0], 400)
        self.assertIsNone(self.get('/api/social/people/p_clear')[1]['resolved']['intro'])

    def test_proposals_accept_reject_corrected_value_and_lock_conflict(self):
        self.seed_ledger()
        self.create_person('目标', 'p_target')
        status, res = self.post('/api/social/people/p_target/claims', {
            'field': 'formal_name', 'value': '王小明', 'basis': '主人确认',
        })
        self.assertEqual(status, 200)
        ev1 = self.store.propose_claim(
            'person', 'p_target', 'formal_name', '王大明', writer='agent',
            basis='memory hint', confidence=0.4, evidence=[{'type': 'memory', 'ref': 'm1'}],
        )
        pid_claim = ev1['payload']['claim_id']
        ev2 = self.store.propose_claim(
            'person', 'p_target', 'kinship', '同事', writer='agent',
            basis='observed', confidence=0.3,
        )
        pid_kinship = ev2['payload']['claim_id']
        ev3 = self.store.propose_relation(
            from_id='self', to_id='p_target', kind='colleague', writer='agent',
            basis='chat', confidence=0.5,
        )
        pid_rel = ev3['payload']['relation_id']

        status, proposals = self.get('/api/social/proposals')
        self.assertEqual(status, 200)
        self.assertTrue(proposals['ok'])
        self.assertEqual(proposals['pending_count'], 3)
        self.assertEqual(len(proposals['proposals']), 3)
        kinds = sorted(p['kind'] for p in proposals['proposals'])
        self.assertEqual(kinds, ['claim', 'claim', 'relation'])
        for pp in proposals['proposals']:
            self.assertEqual(pp['status'], 'pending')
            for key in ('summary', 'evidence', 'writer', 'created_at', 'confidence', 'basis'):
                self.assertIn(key, pp)
            self.assertTrue(pp['summary'])
        conflict = next(p for p in proposals['proposals'] if p['id'] == pid_claim)
        self.assertTrue(conflict['locked'])
        self.assertEqual(conflict['locked_value'], '王小明')
        self.assertEqual(conflict['current_value'], '王小明')
        self.assertTrue(conflict['conflicts_with_current'])
        rel_prop = next(p for p in proposals['proposals'] if p['id'] == pid_rel)
        self.assertEqual(rel_prop['relation']['kind'], 'colleague')

        status, people = self.get('/api/social/people')
        target = next(p for p in people['persons'] if p['id'] == 'p_target')
        self.assertEqual(target['pending_count'], 3)
        self.assertEqual(self.get('/api/social/snapshot')[1]['stats']['pending_proposals'], 3)

        # Reject the conflicting claim proposal: locked value stays.
        status, dec = self.post('/api/social/proposals/%s/decide' % pid_claim, {
            'accept': False, 'note': '证据不足',
        })
        self.assertEqual(status, 200, dec)
        self.assertEqual(dec['proposal']['status'], 'rejected')
        self.assertEqual(dec['proposal']['decision_note'], '证据不足')
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_target']['current']['formal_name']['value'], '王小明')
        self.assertTrue(snap['persons']['p_target']['current']['formal_name']['locked'])
        status, proposals = self.get('/api/social/proposals')
        self.assertEqual(proposals['pending_count'], 2)
        self.assertNotIn(pid_claim, [p['id'] for p in proposals['proposals']])
        status, all_props = self.get('/api/social/proposals', {'status': 'all'})
        self.assertIn(pid_claim, [p['id'] for p in all_props['proposals']])

        # Accept kinship with corrected_value; accepting a proposal writes an owner lock.
        status, dec = self.post('/api/social/proposals/%s/decide' % pid_kinship, {
            'accept': True, 'corrected_value': '邻居', 'note': '主人修正',
        })
        self.assertEqual(status, 200, dec)
        self.assertEqual(dec['proposal']['status'], 'accepted')
        self.assertEqual(dec['proposal']['corrected_value'], '邻居')
        snap = self.snapshot()
        kinship = snap['persons']['p_target']['current']['kinship']
        self.assertEqual(kinship['value'], '邻居')
        self.assertEqual(kinship['layer'], 'confirmed')
        self.assertEqual(kinship['writer'], 'owner')
        self.assertTrue(kinship['locked'])
        self.assertEqual(snap['locks']['person:p_target:kinship']['value'], '邻居')

        # Accept relation proposal with corrected kind -> confirmed relation.
        status, dec = self.post('/api/social/proposals/%s/decide' % pid_rel, {
            'accept': True, 'corrected_value': 'friend', 'note': '其实是朋友',
        })
        self.assertEqual(status, 200, dec)
        snap = self.snapshot()
        rel = snap['relations'][pid_rel]
        self.assertEqual(rel['kind'], 'friend')
        self.assertEqual(rel['layer'], 'confirmed')
        self.assertEqual(rel['writer'], 'owner')
        status, detail = self.get('/api/social/people/p_target')
        self.assertEqual(detail['resolved']['relation'], '朋友')
        self.assertEqual(detail['resolved']['relation_certainty'], 'confirmed')

        # Already-decided / invalid / unknown.
        self.assertEqual(self.post('/api/social/proposals/%s/decide' % pid_kinship, {'accept': True})[0], 400)
        self.assertEqual(self.post('/api/social/proposals/ghost/decide', {'accept': True})[0], 404)
        self.assertEqual(self.post('/api/social/proposals/%s/decide' % pid_rel, {'accept': 'yes'})[0], 400)

    def test_merge_split_archive_restore_cycle(self):
        self.seed_ledger()
        self.create_person('阿明', 'p_ming')
        self.create_person('明明', 'p_mingming')
        self.post('/api/social/people/p_ming/claims', {
            'field': 'formal_name', 'value': '陈明', 'basis': '主人确认',
        })
        self.post('/api/social/people/p_mingming/claims', {
            'field': 'formal_name', 'value': '陈明明', 'basis': '主人确认',
        })
        self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_mingming', 'kind': 'friend', 'basis': '主人告知',
        })

        status, merged = self.post('/api/social/merge', {
            'source_ids': ['p_mingming'], 'target_id': 'p_ming', 'basis': '同一人',
        })
        self.assertEqual(status, 200, merged)
        self.assertTrue(merged['ok'])
        self.assertEqual(merged['result']['kind'], 'person.merged')
        self.assertTrue(merged['merge_id'])
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_mingming']['status'], 'merged')
        self.assertEqual(snap['persons']['p_mingming']['merged_into'], 'p_ming')
        self.assertIn('明明', snap['persons']['p_ming']['aliases'])
        status, detail = self.get('/api/social/people/p_mingming')
        self.assertEqual(status, 200)
        self.assertEqual(detail['status'], 'merged')
        self.assertEqual(detail['merged_into'], 'p_ming')
        status, events = self.get('/api/social/events', {'person_id': 'p_ming'})
        self.assertTrue(any(ev['kind'] == 'person.merged' for ev in events['events']))
        merged_ev = next(ev for ev in events['events'] if ev['kind'] == 'person.merged')
        self.assertEqual(merged_ev['payload']['merge_id'], merged['merge_id'])

        # Split using merge id.
        status, split = self.post('/api/social/split', {
            'merge_event_id': merged['merge_id'], 'reason': '误合并',
        })
        self.assertEqual(status, 200, split)
        self.assertEqual(split['result']['kind'], 'person.split')
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_mingming']['status'], 'active')
        self.assertIsNone(snap['persons']['p_mingming']['merged_into'])
        self.assertNotIn('明明', snap['persons']['p_ming']['aliases'])
        self.assertEqual(snap['persons']['p_mingming']['current']['formal_name']['value'], '陈明明')
        self.assertEqual(snap['persons']['p_ming']['current']['formal_name']['value'], '陈明')
        # Splitting the same merge again is invalid (400).
        self.assertEqual(self.post('/api/social/split', {'merge_event_id': merged['merge_id']})[0], 400)
        self.assertEqual(self.post('/api/social/split', {'merge_event_id': 'mrg_missing'})[0], 404)

        # Merge again, then split using the ledger event id (core accepts both).
        status, merged2 = self.post('/api/social/merge', {'source_ids': ['p_mingming'], 'target_id': 'p_ming'})
        self.assertEqual(status, 200, merged2)
        status, split2 = self.post('/api/social/split', {'merge_event_id': merged2['result']['id']})
        self.assertEqual(status, 200, split2)
        self.assertEqual(self.snapshot()['persons']['p_mingming']['status'], 'active')

        # Archive / restore.
        status, arch = self.post('/api/social/people/p_ming/archive', {'reason': '很久没联系'})
        self.assertEqual(status, 200, arch)
        self.assertEqual(arch['result']['kind'], 'person.archived')
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_ming']['status'], 'archived')
        status, people = self.get('/api/social/people')
        self.assertEqual(next(p for p in people['persons'] if p['id'] == 'p_ming')['status'], 'archived')
        self.assertEqual(self.post('/api/social/people/p_ming/archive', {})[0], 400)
        status, restored = self.post('/api/social/people/p_ming/restore', {})
        self.assertEqual(status, 200, restored)
        self.assertEqual(restored['result']['kind'], 'person.restored')
        self.assertEqual(self.snapshot()['persons']['p_ming']['status'], 'active')
        self.assertEqual(self.post('/api/social/people/p_ming/restore', {})[0], 400)
        self.assertEqual(self.post('/api/social/people/ghost/archive', {})[0], 404)


class SocialHttpPrivacyVoiceTests(SocialHttpApiTestBase):
    def test_delete_tombstone_privacy_and_voiceprint_vector_cleanup(self):
        self.seed_ledger()
        self.create_person('秘密真名', 'p_secret')
        self.post('/api/social/people/p_secret/claims', {
            'field': 'formal_name', 'value': '秘密真名', 'basis': '主人确认',
        })
        self.post('/api/social/people/p_secret/claims', {
            'field': 'impression', 'value': '喜欢蓝色', 'layer': 'learned', 'confidence': 0.7,
        })
        self.post('/api/social/address', {
            'addressee': 'p_secret', 'direct': '小秘', 'intro': '这是小秘',
        })
        self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_secret', 'kind': 'friend',
        })
        status, consent_res = self.post('/api/social/voiceprints/consent', {
            'person_id': 'p_secret', 'status': 'granted', 'method': 'explicit_in_call',
        })
        self.assertEqual(status, 200, consent_res)
        consent_id = consent_res['result']['consent_id']
        custody = VoiceprintCustody(self.root)
        tpl = custody.enroll('p_secret', VECTOR, consent_id=consent_id, status='confirmed')
        npy = os.path.join(self.root, 'state', 'social', 'voiceprints', 'templates', tpl['id'] + '.npy')
        self.assertTrue(os.path.isfile(npy))

        status, voice = self.get('/api/social/voiceprints/p_secret')
        self.assertEqual(status, 200)
        self.assertEqual(voice['template_count'], 1)
        self.assertEqual(voice['consent_status'], 'granted')
        self.assert_no_voice_vectors(voice)

        # Spoofed identity cannot delete a person.
        status, denied = self.post('/api/social/people/p_secret/delete', {'writer': 'agent', 'reason': 'x'})
        self.assertEqual(status, 403, denied)
        self.assertEqual(self.snapshot()['persons']['p_secret']['status'], 'active')

        status, deleted = self.post('/api/social/people/p_secret/delete', {
            'reason': '主人要求隐私删除：秘密真名',
        })
        self.assertEqual(status, 200, deleted)
        self.assertEqual(deleted['result']['kind'], 'person.deleted')
        self.assertEqual(deleted['person']['status'], 'deleted')

        snap = self.snapshot()
        tomb = snap['persons']['p_secret']
        self.assertEqual(set(tomb.keys()), {'id', 'status', 'deleted_at', 'merged_into'})
        self.assertEqual(tomb['status'], 'deleted')
        snap_text = json.dumps(snap, ensure_ascii=False)
        for secret in ('秘密真名', '喜欢蓝色', '小秘'):
            self.assertNotIn(secret, snap_text)
        self.assertFalse(os.path.exists(npy))
        templates_dir = os.path.join(self.root, 'state', 'social', 'voiceprints', 'templates')
        leftovers = [f for f in os.listdir(templates_dir) if f.endswith('.npy')] if os.path.isdir(templates_dir) else []
        self.assertEqual(leftovers, [])

        status, detail = self.get('/api/social/people/p_secret')
        self.assertEqual(status, 200)
        self.assertTrue(detail['tombstone'])
        self.assertEqual(set(detail['person'].keys()), {'id', 'status', 'deleted_at', 'merged_into'})
        detail_text = json.dumps(detail, ensure_ascii=False)
        for key in ('current', 'claims', 'relations', 'addresses', 'timeline', 'resolved'):
            self.assertNotIn(key, detail)
        for secret in ('秘密真名', '喜欢蓝色', '小秘'):
            self.assertNotIn(secret, detail_text)

        status, people = self.get('/api/social/people')
        deleted_card = next(p for p in people['persons'] if p['id'] == 'p_secret')
        self.assertEqual(set(deleted_card.keys()), {'id', 'status', 'deleted_at', 'merged_into'})
        self.assertNotIn('秘密真名', json.dumps(people, ensure_ascii=False))

        status, events = self.get('/api/social/events', {'person_id': 'p_secret'})
        self.assertEqual(status, 200)
        self.assertEqual(events['events'], [])
        self.assertTrue(events.get('tombstone'))
        status, global_events = self.get('/api/social/events')
        self.assertEqual(status, 200)
        for secret in ('秘密真名', '喜欢蓝色', '小秘'):
            self.assertNotIn(secret, json.dumps(global_events, ensure_ascii=False))

        status, voice_after = self.get('/api/social/voiceprints/p_secret')
        self.assertEqual(status, 200)
        self.assertEqual(voice_after['template_count'], 0)
        self.assertTrue(voice_after['tombstoned'])
        self.assert_no_voice_vectors(voice_after)
        # Voice tombstones must not echo free-text deletion reasons (they may
        # contain the deleted person's name).
        self.assertNotIn('秘密真名', json.dumps(voice_after, ensure_ascii=False))
        status, all_voice_after = self.get('/api/social/voiceprints')
        self.assertEqual(status, 200)
        self.assertNotIn('秘密真名', json.dumps(all_voice_after, ensure_ascii=False))

    def test_events_after_privacy_delete_filter_indirect_secrets_but_keep_unrelated(self):
        self.seed_ledger()
        self.create_person('隐私秘密姓名乙', 'p_target', notes='敏感备注乙')
        self.create_person('无关人物甲', 'p_other', notes='普通备注甲')

        status, other_claim = self.post('/api/social/people/p_other/claims', {
            'field': 'formal_name', 'value': '无关正式名', 'basis': '普通依据', 'evidence': '普通证据',
        })
        self.assertEqual(status, 200, other_claim)

        # Accepted claim proposal: corrected_value/note and evidence contain secrets.
        proposal_ev = self.store.propose_claim(
            'person', 'p_target', 'formal_name', '拟用名', writer='self',
            basis='秘密猜测依据',
            evidence=[{'type': 'message', 'id': 'msg-secret-99', 'note': '私人消息证据'}],
        )
        proposal_id = proposal_ev['payload']['claim_id']
        status, decided = self.post('/api/social/proposals/%s/decide' % proposal_id, {
            'accept': True, 'corrected_value': '隐私秘密姓名乙', 'note': '包含秘密备注',
        })
        self.assertEqual(status, 200, decided)

        # Learned claim retracted with a sensitive reason.
        status, learned = self.post('/api/social/people/p_target/claims', {
            'field': 'impression', 'value': '敏感印象秘密丙', 'layer': 'learned',
            'confidence': 0.7, 'basis': '秘密学习依据', 'evidence': '秘密学习证据',
        })
        self.assertEqual(status, 200, learned)
        status, retracted = self.post('/api/social/people/p_target/retract', {
            'claim_id': learned['claim_id'], 'reason': '涉及隐私秘密姓名乙',
        })
        self.assertEqual(status, 200, retracted)

        # Learned claim marked stale with a sensitive reason.
        status, stale_claim = self.post('/api/social/people/p_target/claims', {
            'field': 'recent', 'value': '秘密习惯', 'layer': 'learned', 'confidence': 0.4,
        })
        self.assertEqual(status, 200, stale_claim)
        self.store.append('claim.staled', {
            'claim_id': stale_claim['claim_id'], 'reason': '过期原因隐私秘密姓名乙',
        }, writer='agent', basis='自动过期')

        # A rejected proposal also carries a sensitive owner note/evidence.
        rejected_ev = self.store.propose_claim(
            'person', 'p_target', 'hobby', '秘密爱好', writer='self', basis='秘密爱好猜测',
            evidence=[{'type': 'message', 'id': 'msg-secret-reject', 'note': '拒绝证据秘密'}],
        )
        status, rejected = self.post('/api/social/proposals/%s/decide' % rejected_ev['payload']['claim_id'], {
            'accept': False, 'note': '拒绝秘密备注',
        })
        self.assertEqual(status, 200, rejected)

        self.assertEqual(self.post('/api/social/address', {
            'addressee': 'p_target', 'direct': '小秘乙', 'intro': '这是秘密乙',
            'basis': '秘密称呼依据',
        })[0], 200)
        self.assertEqual(self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_target', 'kind': 'friend', 'basis': '秘密关系依据',
        })[0], 200)

        delete_reason = '删除理由隐私秘密姓名乙'
        status, deleted = self.post('/api/social/people/p_target/delete', {'reason': delete_reason})
        self.assertEqual(status, 200, deleted)
        self.assertTrue(deleted['tombstone'])

        secrets = [
            '隐私秘密姓名乙', '敏感备注乙', '秘密猜测依据', 'msg-secret-99', '私人消息证据',
            '包含秘密备注', '敏感印象秘密丙', '秘密学习依据', '秘密学习证据',
            '涉及隐私秘密姓名乙', '秘密习惯', '过期原因隐私秘密姓名乙', '拒绝秘密备注',
            'msg-secret-reject', '拒绝证据秘密', '小秘乙', '这是秘密乙', '秘密关系依据',
            delete_reason,
        ]

        status, snap = self.get('/api/social/snapshot')
        self.assertEqual(status, 200)
        snap_text = json.dumps(snap, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, snap_text)
        self.assertEqual(set(snap['persons']['p_target'].keys()),
                         {'id', 'status', 'deleted_at', 'merged_into'})
        self.assertEqual(snap['persons']['p_target']['status'], 'deleted')

        status, detail = self.get('/api/social/people/p_target')
        self.assertEqual(status, 200)
        self.assertTrue(detail.get('tombstone'))
        self.assertEqual(set(detail['person'].keys()),
                         {'id', 'status', 'deleted_at', 'merged_into'})
        detail_text = json.dumps(detail, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, detail_text)

        status, people = self.get('/api/social/people')
        self.assertEqual(status, 200)
        card = next(p for p in people['persons'] if p['id'] == 'p_target')
        self.assertEqual(set(card.keys()), {'id', 'status', 'deleted_at', 'merged_into'})
        people_text = json.dumps(people, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, people_text)

        status, proposals = self.get('/api/social/proposals', {'status': 'all'})
        self.assertEqual(status, 200)
        proposals_text = json.dumps(proposals, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, proposals_text)
        self.assertFalse(any('p_target' in json.dumps(p, ensure_ascii=False)
                             for p in proposals.get('proposals', [])))

        # Global timeline and person timeline: no indirect leak via
        # proposal.decided / claim.retracted / claim.staled / address/relation.
        for query in ({'limit': '500'}, {'person_id': 'p_target', 'limit': '500'}):
            status, events = self.get('/api/social/events', query)
            self.assertEqual(status, 200)
            events_text = json.dumps(events, ensure_ascii=False)
            for secret in secrets:
                self.assertNotIn(secret, events_text, (query, secret))
        status, tomb_events = self.get('/api/social/events', {
            'person_id': 'p_target', 'limit': '500',
        })
        self.assertEqual(tomb_events['events'], [])
        self.assertTrue(tomb_events.get('tombstone'))

        # Unrelated person's history, claim and display name remain visible.
        status, other_detail = self.get('/api/social/people/p_other')
        self.assertEqual(status, 200)
        self.assertEqual(other_detail['display_name'], '无关人物甲')
        self.assertEqual(other_detail['notes'], '普通备注甲')
        self.assertTrue(any(ev.get('kind') == 'claim.recorded' for ev in other_detail['timeline']))
        status, other_events = self.get('/api/social/events', {'person_id': 'p_other', 'limit': '500'})
        self.assertEqual(status, 200)
        other_events_text = json.dumps(other_events, ensure_ascii=False)
        self.assertIn('无关正式名', other_events_text)
        status, all_events = self.get('/api/social/events', {'limit': '500'})
        self.assertEqual(status, 200)
        all_events_text = json.dumps(all_events, ensure_ascii=False)
        self.assertIn('无关人物甲', all_events_text)
        self.assertIn('无关正式名', all_events_text)

    def test_accepted_merge_proposal_cascade_delete_hides_source_events(self):
        self.seed_ledger()
        self.create_person('合并源秘密甲', 'p_msrc', notes='源备注秘密A')
        self.create_person('合并目标秘密乙', 'p_mtgt', notes='目标备注秘密B')
        self.create_person('完全无关的人', 'p_mok', notes='无关备注Z')
        for pid, val in (('p_msrc', '源确认秘密值'), ('p_mtgt', '目标确认秘密值')):
            status, res = self.post('/api/social/people/%s/claims' % pid, {
                'field': 'formal_name', 'value': val,
            })
            self.assertEqual(status, 200, res)
        self.assertEqual(self.post('/api/social/people/p_mok/claims', {
            'field': 'formal_name', 'value': '无关确认值',
        })[0], 200)
        self.assertEqual(self.post('/api/social/address', {
            'addressee': 'p_msrc', 'direct': '源小名秘密', 'intro': '源介绍秘密',
        })[0], 200)
        self.assertEqual(self.post('/api/social/relations', {
            'from_id': 'self', 'to_id': 'p_msrc', 'kind': 'friend',
        })[0], 200)

        merge_ev = self.store.propose_merge(
            ['p_msrc'], 'p_mtgt', writer='agent', basis='合并猜测依据',
            evidence=[{'type': 'message', 'id': 'merge-ev-secret', 'note': '合并证据秘密M'}],
        )
        proposal_id = merge_ev['payload']['proposal_id']
        self.assertTrue(proposal_id, merge_ev)
        status, decided = self.post('/api/social/proposals/%s/decide' % proposal_id, {
            'accept': True, 'note': '合并接受秘密N', 'corrected_value': 'p_mtgt',
        })
        self.assertEqual(status, 200, decided)
        self.assertEqual(self.snapshot()['persons']['p_msrc']['status'], 'merged')

        status, deleted = self.post('/api/social/people/p_mtgt/delete', {
            'reason': '合并删除秘密O',
        })
        self.assertEqual(status, 200, deleted)
        snap = self.snapshot()
        self.assertEqual(snap['persons']['p_mtgt']['status'], 'deleted')
        self.assertEqual(snap['persons']['p_msrc']['status'], 'deleted')

        secrets = [
            '合并源秘密甲', '合并目标秘密乙', '源备注秘密A', '目标备注秘密B',
            '源确认秘密值', '目标确认秘密值', '源小名秘密', '源介绍秘密',
            '合并猜测依据', 'merge-ev-secret', '合并证据秘密M',
            '合并接受秘密N', '合并删除秘密O',
        ]
        snap_text = json.dumps(snap, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, snap_text)

        for pid in ('p_msrc', 'p_mtgt'):
            status, detail = self.get('/api/social/people/' + pid)
            self.assertEqual(status, 200)
            self.assertTrue(detail.get('tombstone'), pid)
            self.assertEqual(set(detail['person'].keys()),
                             {'id', 'status', 'deleted_at', 'merged_into'})
            status, events = self.get('/api/social/events', {'person_id': pid, 'limit': '500'})
            self.assertEqual(status, 200)
            self.assertEqual(events['events'], [], pid)

        status, all_events = self.get('/api/social/events', {'limit': '500'})
        self.assertEqual(status, 200)
        all_text = json.dumps(all_events, ensure_ascii=False)
        for secret in secrets:
            self.assertNotIn(secret, all_text)
        status, proposals = self.get('/api/social/proposals', {'status': 'all'})
        self.assertEqual(status, 200)
        self.assertFalse(any('p_msrc' in json.dumps(p) or 'p_mtgt' in json.dumps(p)
                             for p in proposals.get('proposals', [])))

        # Unrelated card and event history survive.
        status, other = self.get('/api/social/people/p_mok')
        self.assertEqual(status, 200)
        self.assertEqual(other['display_name'], '完全无关的人')
        self.assertEqual(other['notes'], '无关备注Z')
        self.assertIn('无关确认值', json.dumps(other, ensure_ascii=False))
        self.assertIn('无关确认值', all_text)
        self.assertIn('完全无关的人', all_text)

    def test_voiceprint_consent_unbind_rollback_delete_and_sync_metadata(self):
        self.seed_ledger()
        self.create_person('有声纹的人', 'p_voice')

        status, consent_res = self.post('/api/social/voiceprints/consent', {
            'person_id': 'p_voice', 'status': 'granted',
            'scope': ['enroll', 'auto_update'], 'method': 'explicit_in_call',
        })
        self.assertEqual(status, 200, consent_res)
        self.assertTrue(consent_res['ok'])
        self.assert_no_voice_vectors(consent_res)
        consent_id = consent_res['result']['consent_id']
        self.assertEqual(consent_res['person_voiceprints']['consent_status'], 'granted')

        custody = VoiceprintCustody(self.root)
        tpl1 = custody.enroll('p_voice', VECTOR, consent_id=consent_id, status='confirmed')
        status, voice = self.get('/api/social/voiceprints/p_voice')
        self.assertEqual(status, 200)
        self.assertEqual(voice['template_count'], 1)
        self.assertEqual(voice['active_template_count'], 1)
        self.assertEqual(voice['templates'][0]['version'], 1)
        self.assertEqual(voice['consent_status'], 'granted')
        self.assertTrue(voice['auto_learn_allowed'])
        self.assert_no_voice_vectors(voice)

        status, all_voice = self.get('/api/social/voiceprints')
        self.assertEqual(status, 200)
        self.assertIn('p_voice', all_voice['persons'])
        self.assertEqual(all_voice['template_count'], 1)
        self.assert_no_voice_vectors(all_voice)

        upd = custody.consider_update(
            tpl1['id'], VECTOR, quality=1.0,
            thresholds={'threshold': 0.5, 'margin_threshold': 0.1},
        )
        self.assertTrue(upd.get('accepted'), upd)
        tpl2 = upd['new_template']
        self.assertNotEqual(tpl2['id'], tpl1['id'])
        status, voice2 = self.get('/api/social/voiceprints/p_voice')
        self.assertEqual(voice2['template_count'], 2)
        self.assertEqual(voice2['active_template_count'], 1)
        self.assert_no_voice_vectors(voice2)

        # Rollback via API: restores v1, retires v2; metadata only.
        status, rb = self.post('/api/social/voiceprints/rollback', {'template_id': tpl2['id']})
        self.assertEqual(status, 200, rb)
        self.assertTrue(rb['ok'])
        self.assertEqual(rb['result']['id'], tpl1['id'])
        self.assert_no_voice_vectors(rb)
        status, voice3 = self.get('/api/social/voiceprints/p_voice')
        lifecycles = {t['id']: t['lifecycle'] for t in voice3['templates']}
        self.assertEqual(lifecycles[tpl1['id']], 'active')
        self.assertEqual(lifecycles[tpl2['id']], 'rolled_back')

        # Revoke consent.
        status, rev = self.post('/api/social/voiceprints/revoke', {'consent_id': consent_id})
        self.assertEqual(status, 200, rev)
        self.assertTrue(rev['result']['revoked'])
        self.assert_no_voice_vectors(rev)
        self.assertEqual(self.get('/api/social/voiceprints/p_voice')[1]['consent_status'], 'revoked')

        # Unbind all templates for the person.
        status, unb = self.post('/api/social/voiceprints/unbind', {'person_id': 'p_voice'})
        self.assertEqual(status, 200, unb)
        self.assertEqual(unb['person_voiceprints']['active_template_count'], 0)
        self.assert_no_voice_vectors(unb)
        for t in unb['person_voiceprints']['templates']:
            self.assertEqual(t['lifecycle'], 'unbound')

        # Explicit reconciliation is idempotent and metadata-only.
        status, sync1 = self.post('/api/social/voiceprints/sync', {})
        self.assertEqual(status, 200, sync1)
        self.assertTrue(sync1['ok'])
        self.assert_no_voice_vectors(sync1)
        status, sync2 = self.post('/api/social/voiceprints/sync', {})
        self.assertEqual(status, 200, sync2)

        # Delete voiceprints for the person (API) removes all .npy files.
        status, dele = self.post('/api/social/voiceprints/delete', {'person_id': 'p_voice', 'reason': 'test'})
        self.assertEqual(status, 200, dele)
        self.assertTrue(dele['result']['tombstone'])
        self.assertEqual(dele['person_voiceprints']['template_count'], 0)
        self.assertTrue(dele['person_voiceprints']['tombstoned'])
        self.assert_no_voice_vectors(dele)
        templates_dir = os.path.join(self.root, 'state', 'social', 'voiceprints', 'templates')
        files = os.listdir(templates_dir) if os.path.isdir(templates_dir) else []
        self.assertFalse(any(f.endswith('.npy') for f in files))

        # Voiceprint error mapping: 400/403/404.
        self.assertEqual(self.post('/api/social/voiceprints/revoke', {'consent_id': 'vc_missing'})[0], 404)
        self.assertEqual(self.post('/api/social/voiceprints/revoke', {})[0], 400)
        self.assertEqual(self.post('/api/social/voiceprints/unbind', {})[0], 400)
        self.assertEqual(self.post('/api/social/voiceprints/consent', {'scope': ['bogus']})[0], 400)
        self.assertEqual(self.post('/api/social/voiceprints/rollback', {'template_id': 'vt_missing'})[0], 404)
        self.assertEqual(self.post('/api/social/voiceprints/consent', {'status': 'granted', 'by': 'self'})[0], 403)

        # Sync reconciles a ledger-level deletion of another person (core also auto-syncs).
        self.create_person('对账对象', 'p_sync')
        status, cres = self.post('/api/social/voiceprints/consent', {'person_id': 'p_sync', 'status': 'granted'})
        self.assertEqual(status, 200)
        ctpl = custody.enroll('p_sync', VECTOR, consent_id=cres['result']['consent_id'], status='confirmed')
        npy = os.path.join(self.root, 'state', 'social', 'voiceprints', 'templates', ctpl['id'] + '.npy')
        self.assertTrue(os.path.isfile(npy))
        self.store.delete_person('p_sync', writer='owner', reason='sync test')
        status, sync3 = self.post('/api/social/voiceprints/sync', {})
        self.assertEqual(status, 200, sync3)
        self.assertFalse(os.path.exists(npy))
        status, vsync = self.get('/api/social/voiceprints/p_sync')
        self.assertEqual(status, 200)
        self.assertEqual(vsync['template_count'], 0)
        self.assertTrue(vsync['tombstoned'])
        self.assert_no_voice_vectors(vsync)

    def test_identity_spoofing_is_rejected_and_owner_is_hardcoded(self):
        self.seed_ledger()
        self.create_person('守规矩', 'p_sp')
        created_events = [e for e in self.store.events()
                          if e['kind'] == 'person.created' and e['payload'].get('person_id') == 'p_sp']
        self.assertEqual(created_events[0]['writer'], 'owner')

        for bad_writer in ('self', 'agent', 'preset'):
            status, payload = self.post('/api/social/people', {
                'display_name': '越权' + bad_writer, 'person_id': 'p_x_' + bad_writer, 'writer': bad_writer,
            })
            self.assertEqual(status, 403, (bad_writer, payload))
            self.assertEqual(payload['code'], 'forbidden')
            self.assertNotIn('p_x_' + bad_writer, self.snapshot()['persons'])

            status, payload = self.post('/api/social/people/p_sp/claims', {
                'field': 'formal_name', 'value': '被篡改', 'layer': 'confirmed', 'writer': bad_writer,
            })
            self.assertEqual(status, 403, (bad_writer, payload))
            status, payload = self.post('/api/social/people/p_sp/update', {
                'display_name': '被改名', 'writer': bad_writer,
            })
            self.assertEqual(status, 403)
            status, payload = self.post('/api/social/people/p_sp/archive', {'writer': bad_writer})
            self.assertEqual(status, 403)
            status, payload = self.post('/api/social/people/p_sp/delete', {'writer': bad_writer})
            self.assertEqual(status, 403)
            status, payload = self.post('/api/social/address', {
                'addressee': 'p_sp', 'direct': '乱叫', 'writer': bad_writer,
            })
            self.assertEqual(status, 403)
            status, payload = self.post('/api/social/relations', {
                'from_id': 'self', 'to_id': 'p_sp', 'kind': 'friend', 'writer': bad_writer,
            })
            self.assertEqual(status, 403)

        snap = self.snapshot()
        sp = snap['persons']['p_sp']
        self.assertEqual(sp['display_name'], '守规矩')
        self.assertEqual(sp['status'], 'active')
        self.assertNotIn('formal_name', sp['current'])
        self.assertEqual(sp['addresses'], [])
        self.assertEqual(sp['relations'], [])
        self.assertEqual(self.store.events(person_id='p_sp'), self.store.events(person_id='p_sp'))  # sanity
        for ev in self.store.events(person_id='p_sp'):
            self.assertEqual(ev['writer'], 'owner', ev)
        ledger_text = json.dumps(self.store.events(), ensure_ascii=False)
        for bad_text in ('被篡改', '被改名', '乱叫', '越权'):
            self.assertNotIn(bad_text, ledger_text)

        # Other identity fields cannot escalate either.
        for field_name, bad_value in (('authority', 'self'), ('actor', 'agent'), ('by', 'self')):
            body = {'field': 'impression', 'value': 'x', 'layer': 'learned', field_name: bad_value}
            status, payload = self.post('/api/social/people/p_sp/claims', body)
            self.assertEqual(status, 403, (field_name, payload))
        # speaker must stay self for address endpoints.
        status, payload = self.post('/api/social/address', {
            'addressee': 'p_sp', 'direct': 'X', 'speaker': 'p_owner',
        })
        self.assertEqual(status, 400, payload)
        # Explicit writer='owner' is accepted but still results in an owner event.
        status, ok = self.post('/api/social/people/p_sp/claims', {
            'field': 'impression', 'value': '守规矩', 'layer': 'learned', 'writer': 'owner',
        })
        self.assertEqual(status, 200, ok)
        self.assertEqual(ok['result']['writer'], 'owner')
        self.assertEqual(ok['claim']['writer'], 'owner')

        # Proposal decisions cannot be spoofed into self-acceptance either.
        prop = self.store.propose_claim('person', 'p_sp', 'formal_name', '提案值', writer='self', basis='guess')
        pid_prop = prop['payload']['claim_id']
        status, payload = self.post('/api/social/proposals/%s/decide' % pid_prop, {'accept': True, 'writer': 'self'})
        self.assertEqual(status, 403)
        prop_after = [p for p in self.get('/api/social/snapshot')[1]['proposals'] if p['id'] == pid_prop][0]
        self.assertEqual(prop_after['status'], 'pending')
        self.assertNotIn('formal_name', self.snapshot()['persons']['p_sp']['current'])

        # Merge cannot be spoofed either.
        self.create_person('另一个', 'p_other')
        status, payload = self.post('/api/social/merge', {
            'source_ids': ['p_other'], 'target_id': 'p_sp', 'writer': 'self',
        })
        self.assertEqual(status, 403)
        self.assertEqual(self.snapshot()['persons']['p_other']['status'], 'active')


class SocialHttpEndToEndTest(SocialHttpApiTestBase):
    def _make_handler(self):
        class Handler(BaseHTTPRequestHandler):
            server_version = 'SocialTest/1.0'

            def log_message(self, fmt, *args):
                return

            def _send(self, code, data, ctype):
                self.send_response(code)
                self.send_header('Content-Type', ctype)
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)

            def _json(self, code, payload):
                self._send(code, json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                           'application/json; charset=utf-8')

            def do_GET(self):
                parsed = urlparse.urlsplit(self.path)
                if parsed.path.startswith('/api/social/'):
                    query = urlparse.parse_qs(parsed.query, keep_blank_values=True)
                    status, payload = http_api.handle_social_get(
                        parsed.path, query, data_root=self.server.data_root)
                    return self._json(status, payload)
                if parsed.path in ('/social', '/social/'):
                    rel = 'social.html'
                else:
                    rel = parsed.path.lstrip('/')
                if rel not in ('social.html', 'social.js', 'social.css'):
                    return self._json(404, {'ok': False})
                full = STATIC / rel
                if not full.is_file():
                    return self._json(404, {'ok': False})
                ctype = {
                    'social.html': 'text/html; charset=utf-8',
                    'social.js': 'application/javascript; charset=utf-8',
                    'social.css': 'text/css; charset=utf-8',
                }[rel]
                return self._send(200, full.read_bytes(), ctype)

            def do_POST(self):
                parsed = urlparse.urlsplit(self.path)
                length = int(self.headers.get('Content-Length') or 0)
                raw = self.rfile.read(length).decode('utf-8') or '{}'
                try:
                    body = json.loads(raw)
                except Exception:
                    return self._json(400, {'ok': False, 'error': 'bad json'})
                if parsed.path.startswith('/api/social/'):
                    status, payload = http_api.handle_social_post(
                        parsed.path, body, data_root=self.server.data_root)
                    return self._json(status, payload)
                return self._json(404, {'ok': False})

        return Handler

    def test_real_http_roundtrip_and_static_assets(self):
        self.seed_ledger()
        httpd = ThreadingHTTPServer(('127.0.0.1', 0), self._make_handler())
        httpd.data_root = self.root
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        base = 'http://127.0.0.1:%d' % httpd.server_address[1]
        opener = urlrequest.build_opener(urlrequest.ProxyHandler({}))
        try:
            def fetch(path, method='GET', body=None):
                data = None
                headers = {'Accept': 'application/json'}
                if body is not None:
                    data = json.dumps(body, ensure_ascii=False).encode('utf-8')
                    headers['Content-Type'] = 'application/json'
                req = urlrequest.Request(base + path, data=data, headers=headers, method=method)
                try:
                    with opener.open(req, timeout=10) as resp:
                        return resp.status, resp.headers.get('Content-Type', ''), resp.read()
                except urlerror.HTTPError as exc:
                    return exc.code, exc.headers.get('Content-Type', ''), exc.read()

            status, ctype, raw = fetch('/api/social/meta')
            self.assertEqual(status, 200)
            self.assertIn('application/json', ctype)
            meta = json.loads(raw.decode('utf-8'))
            self.assertTrue(meta['ok'])
            self.assertTrue(meta['initialized'])

            status, ctype, raw = fetch('/api/social/people', 'POST', {
                'display_name': '端到端', 'person_id': 'p_http', 'notes': '通过 HTTP 建立',
            })
            self.assertEqual(status, 200, raw)
            created = json.loads(raw.decode('utf-8'))
            self.assertTrue(created['ok'])
            self.assertEqual(created['person_id'], 'p_http')

            status, ctype, raw = fetch('/api/social/people/p_http')
            self.assertEqual(status, 200)
            detail = json.loads(raw.decode('utf-8'))
            self.assertEqual(detail['display_name'], '端到端')

            status, ctype, raw = fetch('/api/social/people/p_http/claims', 'POST', {
                'field': 'impression', 'value': '可信', 'layer': 'learned', 'writer': 'self',
            })
            self.assertEqual(status, 403, raw)
            denied = json.loads(raw.decode('utf-8'))
            self.assertFalse(denied['ok'])
            self.assertEqual(denied['code'], 'forbidden')

            status, ctype, raw = fetch('/api/social/people/ghost')
            self.assertEqual(status, 404, raw)
            missing = json.loads(raw.decode('utf-8'))
            self.assertFalse(missing['ok'])

            # Static page/JS/CSS served from the actual standalone_static files.
            status, ctype, html_bytes = fetch('/social')
            self.assertEqual(status, 200)
            self.assertIn('text/html', ctype)
            html = html_bytes.decode('utf-8')
            self.assertIn('小满的人物志', html)
            status, ctype, js_bytes = fetch('/social.js')
            self.assertEqual(status, 200)
            self.assertIn('javascript', ctype)
            js = js_bytes.decode('utf-8')
            status, ctype, css_bytes = fetch('/social.css')
            self.assertEqual(status, 200)
            self.assertIn('text/css', ctype)
            css = css_bytes.decode('utf-8')

            required_ids = [
                'personList', 'searchInput', 'addPersonBtn', 'refreshBtn', 'syncVoiceBtn',
                'errorBar', 'errorText', 'retryBtn', 'detailPane', 'selfRoot',
                'personDetail', 'confirmedSection', 'learnedSection', 'addressSection',
                'relationsSection', 'proposalsSection', 'timelineSection', 'voiceSection',
                'addPersonModal', 'addPersonForm', 'addPersonName', 'editPersonForm',
                'mergeForm', 'mergeSources', 'splitForm', 'splitMergeEventId',
                'claimForm', 'addressForm', 'relationForm', 'voiceUnbindBtn',
                'voiceRevokeBtn', 'voiceDeleteBtn', 'voiceRollbackBtn',
            ]
            for dom_id in required_ids:
                self.assertIn('id="' + dom_id + '"', html, dom_id)
            js_used_ids = [
                'personList', 'searchInput', 'addPersonBtn', 'refreshBtn', 'syncVoiceBtn',
                'errorBar', 'errorText', 'retryBtn', 'personDetail', 'addPersonModal',
                'confirmedList', 'learnedList', 'addressResolved', 'relationsList',
                'proposalsList', 'timelineList', 'voiceSummary', 'voiceTemplates',
                'voiceConsents', 'voiceUnbindBtn', 'voiceRevokeBtn', 'voiceDeleteBtn',
                'voiceRollbackBtn', 'mergeForm', 'splitForm', 'claimForm', 'addressForm',
                'relationForm', 'addPersonForm', 'editPersonForm',
            ]
            for dom_id in js_used_ids:
                self.assertTrue(dom_id in js, 'js missing DOM id: ' + dom_id)
            self.assertIn('/social.js', html)
            self.assertIn('/social.css', html)
            self.assertIn('尚未建立社交账本', js)
            self.assertIn('彻底删除声纹', html)
            self.assertIn('不可恢复', html)
            # Owner write requests must carry the same-origin CSRF header in
            # the single fetch wrapper; GET requests stay header-free.
            self.assertEqual(js.count('fetch('), 1)
            self.assertIn('X-Lysmor-Owner', js)
            self.assertIn("init.headers['X-Lysmor-Owner'] = '1'", js)
            self.assertIn("method !== 'GET'", js)
            # Static assets are self-contained, no external URLs, and no unsafe HTML injection APIs.
            for asset in (html, js, css):
                self.assertIsNone(re.search(r'https?://', asset))
            self.assertNotIn('innerHTML', js)
            self.assertNotIn('outerHTML', js)
            self.assertNotIn('insertAdjacentHTML', js)
            self.assertNotIn('document.write', js)
            self.assertNotIn('@import', css)
            self.assertNotIn('url(', css)
            self.assertIn('textContent', js)
            self.assertIn('createElement', js)
            self.assertIn('confirm(', js)
        finally:
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)


if __name__ == '__main__':
    unittest.main()
