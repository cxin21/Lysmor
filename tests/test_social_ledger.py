# -*- coding: utf-8 -*-
"""Social ledger core: file format, idempotency, atomicity, concurrency, tamper healing."""
from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIFEKERNEL = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LIFEKERNEL) not in sys.path:
    sys.path.insert(0, str(LIFEKERNEL))

from social import (
    AuthorityError, NotFoundError, SocialError, SocialStore, ValidationError,
    canonical_snapshot_bytes, get_store, resolve_data_root,
)


class SocialLedgerTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        os.makedirs(os.path.join(self.root, 'state', 'persona'), exist_ok=True)
        with open(os.path.join(self.root, 'state', 'persona', 'identity.txt'), 'w', encoding='utf-8') as f:
            f.write('小满是一间存在于电脑里的房间的住户。\n')
        self.store = SocialStore(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    def _seed_owner(self):
        s = self.store
        s.create_person(writer='preset', display_name='阿澈', person_id='p_owner', is_owner=True, basis='seed')
        s.record_claim('person', 'p_owner', 'formal_name', '阿澈', layer='confirmed', writer='preset', basis='seed')
        s.add_relation(from_id='self', to_id='p_owner', kind='family', layer='confirmed', writer='preset', basis='seed')
        s.set_address(addressee='p_owner', direct='阿澈', intro='这是阿澈，我的家人', writer='preset', basis='seed')

    def _ledger_events(self):
        with open(self.store.events_path, encoding='utf-8') as f:
            return [json.loads(line) for line in f if line.strip()]

    def test_event_envelope_and_snapshot_shape(self):
        ev = self.store.append(
            'person.created',
            {'person_id': 'p_owner', 'display_name': '阿澈', 'provisional': False, 'is_owner': True},
            writer='preset', basis='owner_explicit', confidence=0.9,
            evidence=[{'type': 'user_statement', 'id': 'm1', 'note': '我是阿澈'}],
            actor='tester', at='2026-12-18T10:00:00Z', event_id='evt_fixed_1',
        )
        self.assertEqual(ev['id'], 'evt_fixed_1')
        self.assertEqual(ev['seq'], 1)
        self.assertEqual(ev['recorded_at'], '2026-12-18T10:00:00Z')
        self.assertEqual(ev['kind'], 'person.created')
        self.assertEqual(ev['writer'], 'preset')
        self.assertEqual(ev['basis'], 'owner_explicit')
        self.assertEqual(ev['confidence'], 0.9)
        self.assertEqual(ev['evidence'][0]['type'], 'user_statement')
        self.assertEqual(ev['actor'], 'tester')
        self.assertEqual(ev['payload']['display_name'], '阿澈')
        snap = self.store.read_snapshot()
        for key in ('schema_version', 'revision', 'last_event_id', 'digest', 'self', 'owner_id',
                    'persons', 'relations', 'addresses', 'resolved', 'proposals', 'locks', 'stats'):
            self.assertIn(key, snap)
        self.assertEqual(snap['schema_version'], 1)
        self.assertEqual(snap['revision'], 1)
        self.assertEqual(snap['last_event_id'], 'evt_fixed_1')
        raw = Path(self.store.events_path).read_bytes()
        self.assertEqual(snap['digest'], 'sha256:' + hashlib.sha256(raw).hexdigest())
        self.assertEqual(snap['stats']['events'], 1)
        self.assertEqual(snap['owner_id'], 'p_owner')
        self.assertEqual(snap['self'], {'id': 'self', 'name': '小满'})
        # snapshot.json on disk is exactly the canonical projection
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical_snapshot_bytes(snap))

    def test_event_id_idempotency(self):
        p1 = {'person_id': 'p_a', 'display_name': '甲', 'provisional': False, 'is_owner': False}
        ev1 = self.store.append('person.created', p1, writer='owner', basis='test', event_id='evt_same')
        p2 = {'person_id': 'p_b', 'display_name': '乙', 'provisional': False, 'is_owner': False}
        ev2 = self.store.append('person.created', p2, writer='owner', basis='test', event_id='evt_same')
        self.assertEqual(ev1, ev2)
        self.assertEqual(len(self._ledger_events()), 1)
        snap = self.store.read_snapshot()
        self.assertEqual(snap['revision'], 1)
        self.assertIn('p_a', snap['persons'])
        self.assertNotIn('p_b', snap['persons'])
        ev3 = self.store.append('person.created', p1, writer='owner', basis='test', event_id='evt_same')
        self.assertEqual(ev3['seq'], 1)
        self.assertEqual(len(self._ledger_events()), 1)

    def test_rebuild_is_byte_deterministic(self):
        self._seed_owner()
        self.store.record_claim('person', 'p_owner', 'impression', '很温柔', layer='learned', writer='self', basis='saw')
        self.store.create_person(writer='self', display_name='门口阿姨', basis='met at gate')
        snap1 = self.store.rebuild_snapshot()
        b1 = Path(self.store.snapshot_path).read_bytes()
        snap2 = self.store.rebuild_snapshot()
        b2 = Path(self.store.snapshot_path).read_bytes()
        self.assertEqual(b1, b2)
        self.assertEqual(snap1, snap2)
        # deleting the snapshot must rebuild byte-identically from the ledger
        os.unlink(self.store.snapshot_path)
        snap3 = self.store.read_snapshot()
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), b1)
        self.assertEqual(snap3, snap1)
        # no wall-clock timestamps are injected by rebuild
        self.assertNotIn('rebuilt_at', json.loads(b1))
        self.assertNotIn('generated_at', json.loads(b1))
        # no temp snapshot files left behind
        leftovers = [n for n in os.listdir(self.store.social_dir) if n.startswith('.snapshot.')]
        self.assertEqual(leftovers, [])

    def test_tampered_or_missing_snapshot_is_rebuilt_from_ledger(self):
        self._seed_owner()
        self.store.read_snapshot()
        canonical = Path(self.store.snapshot_path).read_bytes()
        # 1. hand-edit content but keep revision/digest intact
        snap = json.loads(canonical.decode('utf-8'))
        snap['persons']['p_owner']['display_name'] = '篡改者'
        snap['resolved']['self>p_owner']['direct'] = '老爸'
        Path(self.store.snapshot_path).write_text(json.dumps(snap, ensure_ascii=False), encoding='utf-8')
        healed = self.store.read_snapshot()
        self.assertEqual(healed['persons']['p_owner']['display_name'], '阿澈')
        self.assertEqual(healed['resolved']['self>p_owner']['direct'], '阿澈')
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)
        # 2. stale digest/revision
        snap = json.loads(canonical.decode('utf-8'))
        snap['revision'] = 99
        snap['digest'] = 'sha256:deadbeef'
        snap['owner_id'] = 'p_fake'
        Path(self.store.snapshot_path).write_text(json.dumps(snap, ensure_ascii=False), encoding='utf-8')
        healed = self.store.read_snapshot()
        self.assertEqual(healed['revision'], 4)
        self.assertEqual(healed['owner_id'], 'p_owner')
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)
        # 3. corrupt JSON
        Path(self.store.snapshot_path).write_text('{not json', encoding='utf-8')
        healed = self.store.read_snapshot()
        self.assertEqual(healed['persons']['p_owner']['display_name'], '阿澈')
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)
        # 4. missing snapshot
        os.unlink(self.store.snapshot_path)
        healed = self.store.read_snapshot()
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)
        # 5. rebuild_if_stale=False never trusts a tampered snapshot nor overwrites it
        tampered = canonical.replace('阿澈'.encode('utf-8'), '篡改者'.encode('utf-8'))
        Path(self.store.snapshot_path).write_bytes(tampered)
        stale = self.store.read_snapshot(rebuild_if_stale=False)
        self.assertEqual(stale['persons']['p_owner']['display_name'], '篡改者')
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), tampered)
        # default read heals again
        self.assertEqual(self.store.read_snapshot()['persons']['p_owner']['display_name'], '阿澈')
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical)

    def test_concurrent_threads_do_not_lose_events_or_seq(self):
        self._seed_owner()
        base_count = len(self._ledger_events())
        n_threads = 8
        per_thread = 15
        errors = []
        barrier = threading.Barrier(n_threads)

        def worker(idx):
            try:
                st = SocialStore(self.root)
                barrier.wait(timeout=10)
                for j in range(per_thread):
                    st.record_claim('person', 'p_owner', 'impression', 'thread-%d-%d' % (idx, j),
                                    layer='learned', writer='self', basis='concurrent')
            except Exception as exc:  # noqa: BLE001
                errors.append((idx, repr(exc)))

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(n_threads)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=120)
        self.assertEqual(errors, [])
        events = self._ledger_events()
        self.assertEqual(len(events), base_count + n_threads * per_thread)
        self.assertEqual([e['seq'] for e in events], list(range(1, len(events) + 1)))
        values = {e['payload']['value'] for e in events if e.get('kind') == 'claim.recorded'}
        expected = {'thread-%d-%d' % (i, j) for i in range(n_threads) for j in range(per_thread)}
        self.assertTrue(expected.issubset(values))
        snap = self.store.read_snapshot()
        self.assertEqual(snap['revision'], len(events))
        raw = Path(self.store.events_path).read_bytes()
        self.assertEqual(snap['digest'], 'sha256:' + hashlib.sha256(raw).hexdigest())
        self.assertEqual(Path(self.store.snapshot_path).read_bytes(), canonical_snapshot_bytes(snap))
        # the latest learned claim is active; all earlier ones are superseded
        claims = snap['persons']['p_owner']['claims']['impression']
        self.assertEqual(len(claims), n_threads * per_thread)
        self.assertEqual(sum(1 for c in claims if c['status'] == 'active'), 1)
        self.assertEqual(snap['persons']['p_owner']['current']['impression']['seq'], len(events))

    def test_events_filtering(self):
        self.store.create_person(writer='owner', display_name='甲', person_id='p_a', basis='t')
        ev2 = self.store.record_claim('person', 'p_a', 'impression', '友善', layer='learned', writer='self', basis='t')
        self.store.create_person(writer='owner', display_name='乙', person_id='p_b', basis='t')
        ev4 = self.store.record_claim('person', 'p_b', 'impression', '安静', layer='learned', writer='self', basis='t')
        self.store.record_claim('person', 'p_a', 'recent', '常见面', layer='learned', writer='self', basis='t')
        all_evs = self.store.events()
        self.assertEqual([e['seq'] for e in all_evs], [1, 2, 3, 4, 5])
        self.assertEqual([e['seq'] for e in self.store.events(since_seq=2)], [3, 4, 5])
        self.assertEqual([e['seq'] for e in self.store.events(limit=2)], [1, 2])
        self.assertEqual(self.store.events(limit=0), [])
        p_a = self.store.events(person_id='p_a')
        self.assertEqual([e['seq'] for e in p_a], [1, 2, 5])
        p_b = self.store.events(person_id='p_b')
        self.assertEqual([e['seq'] for e in p_b], [3, 4])
        self.assertEqual([e['seq'] for e in self.store.events(person_id='p_a', since_seq=1, limit=1)], [2])
        self.assertEqual([e['seq'] for e in self.store.events(since_seq=2, limit=2)], [3, 4])
        retract = self.store.retract_claim(ev2['payload']['claim_id'], writer='self', reason='changed')
        self.assertIn(retract['seq'], [e['seq'] for e in self.store.events(person_id='p_a')])
        with self.assertRaises(ValidationError):
            self.store.events(limit=-1)

    def test_get_person_and_status(self):
        self.assertIsNone(self.store.get_person('nope'))
        self.assertFalse(os.path.exists(self.store.social_dir))
        self._seed_owner()
        self.store.record_claim('person', 'p_owner', 'impression', '旧印象', layer='learned', writer='self', basis='a')
        self.store.record_claim('person', 'p_owner', 'impression', '新印象', layer='learned', writer='self', basis='b')
        p = self.store.get_person('p_owner')
        self.assertEqual(p['display_name'], '阿澈')
        imp = p['claims']['impression']
        self.assertEqual([c['value'] for c in imp], ['旧印象', '新印象'])
        self.assertEqual([c['status'] for c in imp], ['superseded', 'active'])
        self.assertEqual(imp[1]['supersedes'], imp[0]['id'])
        self.assertEqual(p['current']['impression']['value'], '新印象')
        lean = self.store.get_person('p_owner', include_history=False)
        self.assertEqual([c['value'] for c in lean['claims']['impression']], ['新印象'])
        status = self.store.status()
        self.assertEqual(status['events'], 6)
        self.assertEqual(status['revision'], 6)
        self.assertTrue(status['snapshot_exists'])
        self.assertTrue(status['snapshot_matches'])
        self.assertFalse(status['snapshot_stale'])
        self.assertEqual(status['owner_id'], 'p_owner')
        self.assertEqual(status['self_name'], '小满')
        # status is read-only: tampering is reported, not auto-healed
        Path(self.store.snapshot_path).write_text('{}', encoding='utf-8')
        status2 = self.store.status()
        self.assertFalse(status2['snapshot_matches'])
        self.assertTrue(status2['snapshot_stale'])
        self.assertEqual(Path(self.store.snapshot_path).read_text(encoding='utf-8'), '{}')
        self.store.rebuild_snapshot()
        self.assertTrue(self.store.status()['snapshot_matches'])

    def test_writer_argument_only_and_validation(self):
        self.store.create_person(writer='preset', display_name='甲', person_id='p_a', basis='t')
        # payload-supplied writer is ignored; the explicit API writer is enforced
        with self.assertRaises(AuthorityError):
            self.store.append('claim.recorded', {
                'claim_id': 'clm_bad', 'subject_type': 'person', 'subject_id': 'p_a',
                'field': 'formal_name', 'value': '甲某', 'layer': 'confirmed', 'writer': 'owner',
            }, writer='self', basis='t')
        self.assertEqual(len(self._ledger_events()), 1)
        with self.assertRaises(AuthorityError):
            self.store.append('person.created', {'person_id': 'p_b', 'display_name': '乙'}, writer='root')
        with self.assertRaises(ValidationError):
            self.store.append('totally.unknown', {}, writer='owner')
        with self.assertRaises(ValidationError):
            self.store.append('person.created', {'person_id': 'p_b'}, writer='owner')
        with self.assertRaises(ValidationError):
            self.store.append('claim.recorded', {
                'claim_id': 'clm_bad2', 'subject_type': 'person', 'subject_id': 'p_a',
                'field': 'impression', 'value': float('nan'), 'layer': 'learned',
            }, writer='self')
        with self.assertRaises(ValidationError):
            self.store.append('person.created', {'person_id': 'p_b', 'display_name': '乙'}, writer='owner', confidence=2)
        self.assertEqual(len(self._ledger_events()), 1)

    def test_data_root_resolution_env_priority(self):
        saved = {k: os.environ.get(k) for k in ('LYSMOR_DATA_DIR', 'FISH_DATA_ROOT')}
        try:
            os.environ['LYSMOR_DATA_DIR'] = self.root
            os.environ['FISH_DATA_ROOT'] = os.path.join(self.root, 'other')
            self.assertEqual(get_store().data_root, os.path.abspath(self.root))
            self.assertEqual(resolve_data_root(self.root), os.path.abspath(self.root))
            os.environ.pop('LYSMOR_DATA_DIR')
            self.assertEqual(get_store().data_root, os.path.abspath(os.path.join(self.root, 'other')))
            os.environ.pop('FISH_DATA_ROOT', None)
            default_root = resolve_data_root()
            self.assertTrue(default_root.endswith('data') or default_root.endswith('fish_runtime'))
        finally:
            for k, v in saved.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v


if __name__ == '__main__':
    unittest.main()
