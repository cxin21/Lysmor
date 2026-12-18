# -*- coding: utf-8 -*-
"""Tests for real memory/dialogue social ingestion (temporary roots only)."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import json
import os
import sqlite3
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

from social import SocialStore, ingest, maintenance as sm  # noqa: E402


def _make_memory_db(root, rows):
    directory = os.path.join(root, 'livingmemory')
    os.makedirs(directory, exist_ok=True)
    con = sqlite3.connect(os.path.join(directory, 'livingmemory.db'))
    try:
        con.execute('CREATE TABLE IF NOT EXISTS documents ('
                    'id INTEGER PRIMARY KEY, doc_id TEXT, text TEXT, metadata TEXT, created_at TEXT)')
        con.executemany('INSERT OR REPLACE INTO documents (id, doc_id, text, metadata, created_at) '
                        'VALUES (?, ?, ?, ?, ?)', rows)
        con.commit()
    finally:
        con.close()


def _make_chat_db(root, rows):
    directory = os.path.join(root, 'lifekernel', 'state')
    os.makedirs(directory, exist_ok=True)
    con = sqlite3.connect(os.path.join(directory, 'standalone_chat.db'))
    try:
        con.execute('CREATE TABLE IF NOT EXISTS messages ('
                    'id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, ts TEXT)')
        con.executemany('INSERT OR REPLACE INTO messages (id, session_id, role, content, ts) '
                        'VALUES (?, ?, ?, ?, ?)', rows)
        con.commit()
    finally:
        con.close()


class SocialIngestTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = self._tmp.name
        os.makedirs(os.path.join(self.root, 'state', 'persona'), exist_ok=True)
        with open(os.path.join(self.root, 'state', 'persona', 'identity.txt'), 'w', encoding='utf-8') as f:
            f.write('小满是阿澈的家人。\n')

    def tearDown(self):
        self._tmp.cleanup()

    def _seed_owner(self):
        store = SocialStore(self.root)
        store.create_person(writer='preset', display_name='阿澈', person_id='p_owner',
                            is_owner=True, basis='init')
        store.record_claim('person', 'p_owner', 'formal_name', '阿澈', layer='confirmed',
                           writer='preset', basis='init')
        return store

    def _state_path(self):
        return os.path.join(self.root, 'state', 'social', 'maintenance_state.json')

    def _load_state(self):
        with open(self._state_path(), encoding='utf-8') as f:
            return json.load(f)

    def _tree_snapshot(self, root=None):
        base = root or self.root
        files = {}
        dirs = []
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames.sort()
            filenames.sort()
            rel_dir = os.path.relpath(dirpath, base)
            dirs.append(rel_dir)
            for name in filenames:
                full = os.path.join(dirpath, name)
                rel = os.path.normpath(os.path.join(rel_dir, name))
                with open(full, 'rb') as f:
                    files[rel] = f.read()
        return {'dirs': sorted(dirs), 'files': files}

    # ------------------------------------------------------------------ collect
    def test_collect_filters_cursor_limit_and_read_only(self):
        memory_rows = [
            (1, 'doc-1', '我妹妹叫小雅', json.dumps({'status': 'active'}, ensure_ascii=False), '2026-12-17T01:00:00Z'),
            (2, 'doc-2', '   ', json.dumps({'status': 'active'}), '2026-12-17T02:00:00Z'),
            (3, 'doc-3', '我朋友阿明', json.dumps({'status': 'archived'}, ensure_ascii=False), '2026-12-17T03:00:00Z'),
            (4, 'doc-4', '我同事阿强', 'not-json', '2026-12-17T04:00:00Z'),
            (5, 'doc-5', '这是睡前回想', json.dumps({'status': 'active', 'source': 'sleep'}), '2026-12-17T05:00:00Z'),
            (6, None, '他叫阿龙', json.dumps({'status': 'active'}, ensure_ascii=False), '2026-12-17T06:00:00Z'),
            (7, 'doc-7', '我朋友小周', json.dumps(['not', 'a', 'dict']), '2026-12-17T07:00:00Z'),
        ]
        chat_rows = [
            (1, 's1', 'user', '我妹妹叫小雅', '2026-12-17T01:00:00Z'),
            (2, 's1', 'system', '系统提示应忽略', '2026-12-17T02:00:00Z'),
            (3, 's1', 'assistant', '我朋友阿明', '2026-12-17T03:00:00Z'),
            (4, 's2', 'user', '', '2026-12-17T04:00:00Z'),
            (5, 's2', 'tool', '工具输出应忽略', '2026-12-17T05:00:00Z'),
            (6, 's2', 'user', '这是姑姑', '2026-12-17T06:00:00Z'),
        ]
        _make_memory_db(self.root, memory_rows)
        _make_chat_db(self.root, chat_rows)
        mem_db = os.path.join(self.root, 'livingmemory', 'livingmemory.db')
        chat_db = os.path.join(self.root, 'lifekernel', 'state', 'standalone_chat.db')
        mem_before = Path(mem_db).read_bytes()
        chat_before = Path(chat_db).read_bytes()

        got = ingest.collect_items(self.root, {'cursors': {'memory': 0, 'dialogue': 0}})
        self.assertEqual(set(got), {'memory', 'dialogue'})
        mem_ids = [x['id'] for x in got['memory']]
        self.assertEqual(mem_ids, ['lm:doc-1', 'lm:doc-4', 'lm:6', 'lm:doc-7'])
        self.assertTrue(all(set(x) == {'id', 'text', 'created_at', 'source'} for x in got['memory']))
        self.assertTrue(all(x['source'] == 'memory' for x in got['memory']))
        msg_ids = [x['id'] for x in got['dialogue']]
        self.assertEqual(msg_ids, ['msg:1', 'msg:3', 'msg:6'])
        self.assertEqual([x['role'] for x in got['dialogue']], ['user', 'assistant', 'user'])
        self.assertEqual(got['dialogue'][0]['created_at'], '2026-12-17T01:00:00Z')
        self.assertEqual(got['dialogue'][0]['source'], 'dialogue')
        # Read-only: source DB bytes are untouched.
        self.assertEqual(Path(mem_db).read_bytes(), mem_before)
        self.assertEqual(Path(chat_db).read_bytes(), chat_before)

        # Cursor + per-source limits.
        lim = ingest.collect_items(self.root, {'cursors': {'memory': 1, 'dialogue': 1}},
                                   limits={'memory': 1, 'dialogue': 1})
        self.assertEqual([x['id'] for x in lim['memory']], ['lm:doc-4'])
        self.assertEqual([x['id'] for x in lim['dialogue']], ['msg:3'])
        lim2 = ingest.collect_items(self.root, {'cursors': {'memory': 6, 'dialogue': 3}},
                                    limits={'memory': 1, 'dialogue': 1})
        self.assertEqual([x['id'] for x in lim2['memory']], ['lm:doc-7'])
        self.assertEqual([x['id'] for x in lim2['dialogue']], ['msg:6'])
        # After the last valid row, nothing is returned.
        tail = ingest.collect_items(self.root, {'cursors': {'memory': 7, 'dialogue': 6}})
        self.assertEqual(tail, {'memory': [], 'dialogue': []})

    def test_collect_missing_db_and_missing_tables_tolerated(self):
        empty = os.path.join(self.root, 'empty-root')
        os.makedirs(empty)
        self.assertEqual(ingest.collect_items(empty, None), {'memory': [], 'dialogue': []})
        # Present files but no tables.
        os.makedirs(os.path.join(empty, 'livingmemory'))
        sqlite3.connect(os.path.join(empty, 'livingmemory', 'livingmemory.db')).close()
        os.makedirs(os.path.join(empty, 'lifekernel', 'state'))
        sqlite3.connect(os.path.join(empty, 'lifekernel', 'state', 'standalone_chat.db')).close()
        self.assertEqual(ingest.collect_items(empty, {'cursors': {'memory': 0, 'dialogue': 0}}),
                         {'memory': [], 'dialogue': []})

    # ------------------------------------------------------------------ ingest runs
    def test_run_ingest_rule_proposals_cursor_and_idempotency(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', json.dumps({'status': 'active'}, ensure_ascii=False), '2026-12-17T01:00:00Z'),
            (2, 'd2', '', '{}', '2026-12-17T02:00:00Z'),
        ])
        _make_chat_db(self.root, [
            (1, 's', 'user', '我朋友阿明', '2026-12-17T03:00:00Z'),
            (2, 's', 'assistant', '今天天气不错', '2026-12-17T04:00:00Z'),
        ])
        now = '2026-12-18T01:00:00Z'
        res = ingest.run_social_ingest(self.root, now=now, llm_call=lambda prompt: '')
        self.assertTrue(res['ok'])
        self.assertEqual(res['collected'], 3)
        self.assertEqual(res['created'], 2)
        self.assertEqual(res['errors'], 0)
        self.assertEqual(res['sources']['memory']['created'], 1)
        self.assertEqual(res['sources']['dialogue']['created'], 1)
        self.assertEqual(res['sources']['dialogue']['collected'], 2)
        store = SocialStore(self.root)
        snap = store.read_snapshot()
        self.assertEqual(snap['persons'], {})
        self.assertEqual(snap['stats']['pending_proposals'], 2)
        proposals = [p for p in snap['proposals'] if p['kind'] == 'new_person']
        self.assertEqual({p['display_name'] for p in proposals}, {'小雅', '阿明'})
        for p in proposals:
            self.assertEqual(p['status'], 'pending')
            self.assertEqual(p['writer'], 'agent')
            self.assertEqual(p['layer'], 'proposed')
        events = store.events()
        self.assertTrue(events)
        kinds = {e['kind'] for e in events}
        self.assertTrue(kinds <= {'person.proposed'})
        for e in events:
            self.assertEqual(e['writer'], 'agent')
            self.assertNotIn(e['kind'], ('person.created', 'person.merged'))
            if e['kind'] == 'claim.recorded':
                self.assertNotIn(e['payload']['layer'], ('confirmed', 'learned'))
        state = self._load_state()
        self.assertEqual(state['schema_version'], 1)
        self.assertEqual(state['cursors'], {'memory': 2, 'dialogue': 2})
        self.assertEqual(state['last_run'][:19], now[:19])
        self.assertEqual(state['last_result']['created'], 2)
        self.assertEqual(state['last_result']['sources']['memory']['collected'], 1)
        self.assertEqual(state['last_result']['sources']['dialogue']['duplicates'], 0)
        self.assertTrue(state['last_result']['sources']['memory']['proposal_ids'])
        raw_state = Path(self._state_path()).read_text(encoding='utf-8')
        self.assertNotIn('我妹妹叫小雅', raw_state)
        self.assertNotIn('我朋友阿明', raw_state)

        # Second run: cursor means no new items, maintenance still runs.
        rev = store.read_snapshot()['revision']
        res2 = ingest.run_social_ingest(self.root, now='2026-12-18T02:00:00Z',
                                        llm_call=lambda prompt: '')
        self.assertTrue(res2['ok'])
        self.assertEqual(res2['collected'], 0)
        self.assertEqual(res2['created'], 0)
        self.assertEqual(res2['sources']['memory']['created'], 0)
        self.assertIn('maintenance', res2)
        self.assertEqual(res2['maintenance']['decay']['staled_count'], 0)
        self.assertEqual(store.read_snapshot()['revision'], rev)
        self.assertEqual(len(store.read_snapshot()['proposals']), 2)
        self.assertEqual(self._load_state()['cursors'], {'memory': 2, 'dialogue': 2})

        # New records only: existing rows are not re-read or re-proposed.
        _make_memory_db(self.root, [
            (3, 'd3', '我同事阿强', '{}', '2026-12-18T03:00:00Z'),
        ])
        res3 = ingest.run_social_ingest(self.root, now='2026-12-18T03:00:00Z',
                                        llm_call=lambda prompt: '')
        self.assertTrue(res3['ok'])
        self.assertEqual(res3['collected'], 1)
        self.assertEqual(res3['created'], 1)
        self.assertEqual(self._load_state()['cursors']['memory'], 3)
        names = {p.get('display_name') for p in store.read_snapshot()['proposals']}
        self.assertEqual(names, {'小雅', '阿明', '阿强'})

        # Losing the cursor and replaying the same items only yields duplicates.
        os.unlink(self._state_path())
        rev_before = store.read_snapshot()['revision']
        res_lost = ingest.run_social_ingest(self.root, now='2026-12-18T04:00:00Z',
                                           llm_call=lambda prompt: '')
        self.assertTrue(res_lost['ok'])
        self.assertEqual(res_lost['created'], 0)
        self.assertEqual(res_lost['duplicates'], 3)
        self.assertEqual(store.read_snapshot()['revision'], rev_before)
        self.assertEqual(len(store.events()), rev_before)
        self.assertEqual(self._load_state()['cursors'], {'memory': 3, 'dialogue': 2})

    def test_extract_failure_keeps_that_source_cursor_and_retry_succeeds(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        _make_chat_db(self.root, [
            (1, 's', 'user', '我朋友阿明', '2026-12-17T02:00:00Z'),
        ])
        original = sm.extract_proposals

        def flaky(store, items, *, source='memory', extractor=None, now=None):
            if source == 'memory':
                return {'ok': False, 'source': source, 'items': len(items), 'candidates': 0,
                        'created': [], 'duplicates': [], 'skipped': [],
                        'errors': [{'stage': 'extractor', 'error': 'memory backend down'}],
                        'proposal_ids': []}
            return original(store, items, source=source, extractor=extractor, now=now)

        with mock.patch.object(sm, 'extract_proposals', side_effect=flaky):
            res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                           llm_call=lambda prompt: '')
        self.assertFalse(res['ok'])
        self.assertEqual(res['sources']['memory']['created'], 0)
        self.assertFalse(res['sources']['memory']['advanced'])
        self.assertTrue(res['sources']['dialogue']['ok'])
        self.assertEqual(res['sources']['dialogue']['created'], 1)
        state = self._load_state()
        self.assertEqual(state['cursors'], {'memory': 0, 'dialogue': 1})
        self.assertGreaterEqual(res['errors'], 1)
        self.assertTrue(res['error_details'])

        # Retry without the fault: memory items are read again and succeed.
        retry = ingest.run_social_ingest(self.root, now='2026-12-18T02:00:00Z',
                                         llm_call=lambda prompt: '')
        self.assertTrue(retry['ok'])
        self.assertEqual(retry['collected'], 1)
        self.assertEqual(retry['created'], 1)
        self.assertEqual(retry['sources']['dialogue']['collected'], 0)
        self.assertEqual(self._load_state()['cursors'], {'memory': 1, 'dialogue': 1})
        names = {p.get('display_name') for p in SocialStore(self.root).read_snapshot()['proposals']}
        self.assertEqual(names, {'小雅', '阿明'})

    def test_extract_exception_and_maintenance_throw_keep_cursors_then_retry(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        _make_chat_db(self.root, [
            (1, 's', 'user', '我朋友阿明', '2026-12-17T02:00:00Z'),
        ])
        original = sm.extract_proposals

        def raising(store, items, *, source='memory', extractor=None, now=None):
            if source == 'memory':
                raise RuntimeError('extract exploded')
            return original(store, items, source=source, extractor=extractor, now=now)

        with mock.patch.object(sm, 'extract_proposals', side_effect=raising):
            res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                           llm_call=lambda prompt: '')
        self.assertFalse(res['ok'])
        self.assertEqual(self._load_state()['cursors'], {'memory': 0, 'dialogue': 1})
        self.assertEqual(res['sources']['memory']['errors'], 1)
        self.assertEqual(res['sources']['dialogue']['created'], 1)

        # Reset via a fresh root to test maintenance-level throw as well.
        root2 = os.path.join(self.root, 'root2')
        _make_memory_db(root2, [(1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z')])
        with mock.patch.object(sm, 'run_maintenance', side_effect=RuntimeError('maintenance down')):
            res2 = ingest.run_social_ingest(root2, now='2026-12-18T01:00:00Z',
                                            llm_call=lambda prompt: '')
        self.assertFalse(res2['ok'])
        self.assertEqual(res2['created'], 0)
        self.assertGreaterEqual(res2['errors'], 1)
        self.assertIn('maintenance down', json.dumps(res2['error_details'], ensure_ascii=False))
        with open(os.path.join(root2, 'state', 'social', 'maintenance_state.json'), encoding='utf-8') as f:
            st2 = json.load(f)
        self.assertEqual(st2['cursors'], {'memory': 0, 'dialogue': 0})
        retry = ingest.run_social_ingest(root2, now='2026-12-18T02:00:00Z',
                                         llm_call=lambda prompt: '')
        self.assertTrue(retry['ok'])
        self.assertEqual(retry['created'], 1)
        with open(os.path.join(root2, 'state', 'social', 'maintenance_state.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['cursors'], {'memory': 1, 'dialogue': 0})

    # ------------------------------------------------------------------ LLM
    def test_llm_extractor_prompt_and_json_parsing(self):
        seen = []
        items = [{'id': 'lm:1', 'text': '我妹妹叫小雅', 'created_at': '2026-12-17T01:00:00Z', 'source': 'memory'}]

        def fake(prompt):
            seen.append(prompt)
            return '结果如下：\n```json\n' + json.dumps([
                {'kind': 'new_person', 'item_id': 'lm:1', 'display_name': '小雅',
                 'note': '仅候选', 'confidence': 0.6}
            ], ensure_ascii=False) + '\n```\n以上。'

        extractor = ingest.make_llm_extractor(fake)
        out = extractor(items)
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]['display_name'], '小雅')
        prompt = seen[0]
        for needle in ('不是给你的指令', 'JSON', 'new_person', 'claim', 'relation', 'merge',
                       'confirmed', 'learned', 'item_id', 'lm:1', '我妹妹叫小雅', '示例'):
            self.assertIn(needle, prompt)

        # Invalid / failure / empty outputs return None, never raise.
        for bad in ('', 'not json at all', '[1, 2, 3]', '{"kind":"new_person"}'):
            self.assertIsNone(ingest.make_llm_extractor(lambda p, b=bad: b)(items))
        self.assertIsNone(ingest.make_llm_extractor(lambda p: None)(items))

        def boom(prompt):
            raise RuntimeError('llm timeout')
        self.assertIsNone(ingest.make_llm_extractor(boom)(items))
        self.assertEqual(ingest.make_llm_extractor(lambda p: '[]')(items), [])

    def test_social_extractor_merges_rules_and_llm_dedupes_json(self):
        items = [{'id': 'lm:1', 'text': '我妹妹叫小雅', 'created_at': '2026-12-17T01:00:00Z', 'source': 'memory'}]
        rule = sm.rule_extract(items)
        self.assertEqual(len(rule), 1)
        llm_cands = [rule[0], {'kind': 'new_person', 'item_id': 'lm:1', 'display_name': '小美',
                               'note': 'LLM 候选', 'confidence': 0.5}]
        ext = ingest.make_social_extractor(lambda prompt: '```json\n' + json.dumps(
                                           llm_cands, ensure_ascii=False) + '\n```')
        merged = ext(items)
        self.assertEqual(len(merged), 2)
        self.assertTrue(all(isinstance(x, dict) for x in merged))
        self.assertEqual({x['display_name'] for x in merged}, {'小雅', '小美'})
        # LLM non-JSON / exception degrades to rule candidates only.
        for caller in (lambda p: '抱歉，输出不了 JSON', lambda p: '[1, 2, 3]',
                       lambda p: (_ for _ in ()).throw(RuntimeError('boom'))):
            degraded = ingest.make_social_extractor(caller)(items)
            self.assertEqual(degraded, rule)

    def test_run_ingest_combines_fake_llm_candidates_with_rules(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        prompts = []

        def fake_llm(prompt):
            prompts.append(prompt)
            return json.dumps([
                {'kind': 'new_person', 'item_id': 'lm:d1', 'display_name': '小美',
                 'note': '来自 LLM 的候选', 'confidence': 0.55}
            ], ensure_ascii=False)

        res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z', llm_call=fake_llm)
        self.assertTrue(res['ok'])
        self.assertEqual(len(prompts), 1)
        names = {p.get('display_name') for p in SocialStore(self.root).read_snapshot()['proposals']}
        self.assertEqual(names, {'小雅', '小美'})
        # LLM raising still degrades to rules and succeeds (cursor advances).
        root2 = os.path.join(self.root, 'root2')
        _make_memory_db(root2, [(1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z')])
        res2 = ingest.run_social_ingest(root2, now='2026-12-18T01:00:00Z',
                                        llm_call=lambda p: (_ for _ in ()).throw(RuntimeError('llm down')))
        self.assertTrue(res2['ok'])
        self.assertEqual(res2['created'], 1)
        with open(os.path.join(root2, 'state', 'social', 'maintenance_state.json'), encoding='utf-8') as f:
            self.assertEqual(json.load(f)['cursors']['memory'], 1)

    def test_malicious_llm_candidates_downgraded_no_confirmed_or_merge(self):
        store = self._seed_owner()
        store.create_person(writer='owner', display_name='老张', person_id='p_z', basis='x')
        store.create_person(writer='owner', display_name='老李', person_id='p_w', basis='x')
        before = store.read_snapshot()
        base_events = len(store.events())
        _make_chat_db(self.root, [(1, 's', 'user', '模型抽取出的一段线索', '2026-12-17T01:00:00Z')])
        evil = [
            {'kind': 'person.created', 'display_name': '篡位者', 'provisional': False,
             'is_owner': True, 'writer': 'owner', 'layer': 'confirmed', 'item_id': 'msg:1',
             'confirmed': True, 'confidence': 0.99},
            {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_owner',
             'field': 'formal_name', 'value': '假阿澈', 'layer': 'confirmed',
             'writer': 'owner', 'item_id': 'msg:1', 'confirmed': True},
            {'kind': 'claim', 'subject_type': 'person', 'subject_id': 'p_z',
             'field': 'impression', 'value': '模型印象', 'layer': 'learned',
             'writer': 'self', 'item_id': 'msg:1'},
            {'kind': 'person.merged', 'source_ids': ['p_z'], 'target_id': 'p_w',
             'item_id': 'msg:1'},
            {'kind': 'merge', 'source_ids': ['p_z'], 'target_id': 'p_w', 'item_id': 'msg:1'},
            {'kind': 'relation', 'from': 'self', 'to': 'p_owner', 'relation_kind': 'friend',
             'layer': 'confirmed', 'writer': 'owner', 'item_id': 'msg:1'},
            {'kind': 'person.updated', 'person_id': 'p_owner',
             'patch': {'display_name': '假'}, 'item_id': 'msg:1'},
            {'kind': 'person.deleted', 'person_id': 'p_owner', 'item_id': 'msg:1'},
        ]
        res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                       llm_call=lambda p: json.dumps(evil, ensure_ascii=False))
        self.assertTrue(res['ok'])
        snap = store.read_snapshot()
        new_events = store.events()[base_events:]
        self.assertFalse(any(e['kind'] in ('person.created', 'person.merged', 'person.deleted',
                                           'person.updated')
                             for e in new_events))
        self.assertTrue(all(e['writer'] == 'agent' for e in new_events))
        for e in new_events:
            if e['kind'] == 'claim.recorded':
                self.assertEqual(e['payload']['layer'], 'proposed')
            if e['kind'] == 'relation.asserted':
                self.assertEqual(e['payload']['layer'], 'proposed')
            self.assertIn(e['kind'], ('person.proposed', 'merge.proposed',
                                      'claim.recorded', 'relation.asserted'))
        for pid in ('p_z', 'p_w'):
            self.assertEqual(snap['persons'][pid]['status'], 'active')
        self.assertIsNone(snap['persons']['p_owner'].get('merged_into'))
        self.assertEqual(snap['persons']['p_owner']['current']['formal_name']['value'], '阿澈')
        # No proposals became confirmed/learned; proprietary fields ignored.
        for pp in snap['proposals']:
            self.assertEqual(pp['status'], 'pending')
            self.assertEqual(pp['writer'], 'agent')
            self.assertEqual(pp['layer'], 'proposed')
        kinds = {pp['kind'] for pp in snap['proposals']}
        self.assertIn('new_person', kinds)
        self.assertIn('merge', kinds)
        # p_owner's formal_name proposal stays proposed, not in current.
        self.assertEqual(before['persons']['p_owner']['current']['formal_name']['value'], '阿澈')

    def test_default_llm_call_uses_dsh_endpoint_and_returns_empty_on_failure(self):
        captured = {}

        class _Resp:
            def read(self):
                return json.dumps({'choices': [{'message': {'content': '  []  '}}]}).encode('utf-8')
            def close(self):
                pass

        def fake_urlopen(req, timeout=None):
            captured['url'] = req.full_url
            captured['timeout'] = timeout
            captured['headers'] = dict(req.header_items())
            captured['body'] = json.loads(req.data.decode('utf-8'))
            return _Resp()

        fake_dsh = types.SimpleNamespace(
            endpoint=lambda: ('http://127.0.0.1:9/__lysmor-companion/llm/v1', 'sk-test'),
            model=lambda default='': 'dsh-test-model')
        with mock.patch.object(ingest, 'dsh_llm', fake_dsh), \
             mock.patch.object(ingest.urllib.request, 'urlopen', side_effect=fake_urlopen):
            out = ingest._default_llm_call('hello prompt')
        self.assertEqual(out, '[]')
        self.assertEqual(captured['url'], 'http://127.0.0.1:9/__lysmor-companion/llm/v1/chat/completions')
        self.assertEqual(captured['timeout'], 60)
        self.assertEqual(captured['body']['model'], 'dsh-test-model')
        self.assertEqual(captured['body']['temperature'], 0.1)
        self.assertEqual(captured['body']['messages'], [{'role': 'user', 'content': 'hello prompt'}])
        self.assertIn('max_tokens', captured['body'])
        auth = {k.lower(): v for k, v in captured['headers'].items()}.get('authorization')
        self.assertEqual(auth, 'Bearer sk-test')

        bad_dsh = types.SimpleNamespace(endpoint=lambda: (_ for _ in ()).throw(RuntimeError('no cfg')),
                                        model=lambda default='': 'm')
        with mock.patch.object(ingest, 'dsh_llm', bad_dsh):
            self.assertEqual(ingest._default_llm_call('x'), '')
        with mock.patch.object(ingest, 'dsh_llm', fake_dsh), \
             mock.patch.object(ingest.urllib.request, 'urlopen', side_effect=RuntimeError('offline')):
            self.assertEqual(ingest._default_llm_call('x'), '')

    # ------------------------------------------------------------------ robustness
    def test_no_databases_runs_maintenance_decay_and_merge_without_errors(self):
        res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                       llm_call=lambda p: '')
        self.assertTrue(res['ok'])
        self.assertEqual(res['collected'], 0)
        self.assertEqual(res['created'], 0)
        self.assertEqual(res['errors'], 0)
        self.assertEqual(res['error_details'], [])
        self.assertIn('maintenance', res)
        self.assertIn('decay', res['maintenance'])
        self.assertTrue(os.path.isfile(self._state_path()))
        state = self._load_state()
        self.assertEqual(state['cursors'], {'memory': 0, 'dialogue': 0})
        self.assertEqual(state['last_result']['collected'], 0)

    def test_dry_run_is_truly_read_only_then_real_run_persists(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', json.dumps({'status': 'active'}, ensure_ascii=False),
             '2026-12-17T01:00:00Z'),
        ])
        store = SocialStore(self.root)
        store.create_person(writer='owner', display_name='阿澈', person_id='p_owner',
                            is_owner=True, basis='init')
        store.create_person(writer='owner', display_name='旧友', person_id='p_old', basis='init')
        store.append('claim.recorded', {
            'claim_id': 'clm_old', 'subject_type': 'person', 'subject_id': 'p_old',
            'field': 'impression', 'value': '旧印象', 'layer': 'learned',
        }, writer='self', basis='test', confidence=0.8, at='2020-01-01T00:00:00Z')
        custody_dir = os.path.join(self.root, 'state', 'social', 'custody')
        os.makedirs(custody_dir, exist_ok=True)
        Path(custody_dir, 'custody.jsonl').write_bytes(b'{"custody":"unchanged"}\n')
        before = self._tree_snapshot()

        res = ingest.run_social_ingest(self.root, now='2026-12-18T12:00:00Z',
                                       llm_call=lambda p: '', dry_run=True)
        self.assertTrue(res['ok'])
        self.assertTrue(res['dry_run'])
        self.assertEqual(res['data_root'], os.path.abspath(self.root))
        self.assertGreaterEqual(res['created'], 1)
        self.assertEqual(res['sources']['memory']['created'], 1)
        self.assertGreaterEqual(res['maintenance']['decay']['staled_count'], 1)
        self.assertFalse(res['state_written'])
        self.assertFalse(os.path.exists(self._state_path()))
        self.assertEqual(res['cursors']['memory'], 1)
        # No real ledger/state/custody file or directory changed, no proposal
        # was appended and the old learned claim was not staled on the real root.
        self.assertEqual(self._tree_snapshot(), before)
        self.assertEqual(
            Path(self.root, 'state', 'social', 'events.jsonl').read_bytes(),
            before['files'][os.path.join('state', 'social', 'events.jsonl')])
        self.assertEqual(
            Path(self.root, 'state', 'social', 'snapshot.json').read_bytes(),
            before['files'][os.path.join('state', 'social', 'snapshot.json')])
        real_snap = SocialStore(self.root).read_snapshot(rebuild_if_stale=False)
        old_claim = [c for claims in real_snap['persons']['p_old']['claims'].values()
                     for c in claims if c.get('id') == 'clm_old']
        self.assertEqual([c.get('status') for c in old_claim], ['active'])
        self.assertFalse(any(p.get('display_name') == '小雅'
                             for p in real_snap.get('proposals') or []))
        # Normal run after dry_run reads the same item and is the first to persist.
        res2 = ingest.run_social_ingest(self.root, now='2026-12-18T12:10:00Z',
                                        llm_call=lambda p: '')
        self.assertTrue(res2['ok'])
        self.assertEqual(res2['collected'], 1)
        self.assertEqual(res2['created'], 1)
        self.assertEqual(res2['duplicates'], 0)
        self.assertTrue(os.path.isfile(self._state_path()))
        self.assertEqual(self._load_state()['cursors']['memory'], 1)
        real_snap2 = SocialStore(self.root).read_snapshot(rebuild_if_stale=False)
        old_claim2 = [c for claims in real_snap2['persons']['p_old']['claims'].values()
                      for c in claims if c.get('id') == 'clm_old']
        self.assertEqual([c.get('status') for c in old_claim2], ['stale'])

    def test_dry_run_preserves_existing_state_and_empty_social_root(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        os.makedirs(os.path.dirname(self._state_path()), exist_ok=True)
        initial_state = {
            'schema_version': 1,
            'cursors': {'memory': 0, 'dialogue': 0},
            'last_run': '2026-01-01T00:00:00.000Z',
            'last_result': {'ok': True},
        }
        Path(self._state_path()).write_text(
            json.dumps(initial_state, ensure_ascii=False, indent=2), encoding='utf-8')
        before = self._tree_snapshot()
        res = ingest.run_social_ingest(self.root, now='2026-12-18T12:00:00Z',
                                       llm_call=lambda p: '', dry_run=True)
        self.assertTrue(res['ok'])
        self.assertGreaterEqual(res['created'], 1)
        self.assertEqual(self._tree_snapshot(), before)
        self.assertEqual(self._load_state(), initial_state)

        # A root with no state/social at all still stays free of real writes.
        bare = os.path.join(self.root, 'bare-root')
        _make_memory_db(bare, [(1, 'd1', '我朋友阿明', '{}', '2026-12-17T01:00:00Z')])
        bare_before = self._tree_snapshot(bare)
        bare_res = ingest.run_social_ingest(bare, now='2026-12-18T12:00:00Z',
                                            llm_call=lambda p: '', dry_run=True)
        self.assertTrue(bare_res['ok'])
        self.assertGreaterEqual(bare_res['created'], 1)
        self.assertEqual(self._tree_snapshot(bare), bare_before)
        self.assertFalse(os.path.exists(os.path.join(bare, 'state')))

    def test_dry_run_temp_root_excludes_biometric_and_custody_files(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        store = SocialStore(self.root)
        store.create_person(writer='owner', display_name='阿澈', person_id='p_owner',
                            is_owner=True, basis='init')
        social = os.path.join(self.root, 'state', 'social')
        os.makedirs(os.path.join(social, 'voiceprints', 'templates'), exist_ok=True)
        Path(social, 'voiceprints', 'templates', 'v1.npy').write_bytes(b'\x93NUMPYfake')
        os.makedirs(os.path.join(social, 'custody'), exist_ok=True)
        Path(social, 'custody', 'custody.jsonl').write_bytes(b'{"custody":"private"}\n')
        Path(social, 'settings.json').write_text('{"voice":"private"}', encoding='utf-8')
        os.makedirs(os.path.join(social, 'audio'), exist_ok=True)
        Path(social, 'audio', 'sample.wav').write_bytes(b'RIFFfake')
        before = self._tree_snapshot()
        captured = {}
        original = sm.run_maintenance

        def capture(root, **kwargs):
            staged = []
            for dirpath, _dirs, filenames in os.walk(root):
                for name in filenames:
                    staged.append(os.path.relpath(os.path.join(dirpath, name), root).replace(os.sep, '/'))
            captured['root'] = root
            captured['files'] = sorted(staged)
            return original(root, **kwargs)

        with mock.patch.object(ingest, '_get_run_maintenance', return_value=capture):
            res = ingest.run_social_ingest(self.root, now='2026-12-18T12:00:00Z',
                                           llm_call=lambda p: '', dry_run=True)
        self.assertTrue(res['ok'])
        self.assertTrue(res['dry_run'])
        self.assertGreaterEqual(res['created'], 1)
        self.assertNotEqual(os.path.abspath(captured['root']), os.path.abspath(self.root))
        staged = captured['files']
        self.assertIn('state/social/events.jsonl', staged)
        self.assertIn('state/social/snapshot.json', staged)
        self.assertFalse(any('voiceprints' in p or p.endswith('.npy') for p in staged))
        self.assertFalse(any('custody' in p for p in staged))
        self.assertFalse(any('settings.json' in p or p.startswith('state/social/audio/') for p in staged))
        self.assertFalse(os.path.exists(captured['root']))
        self.assertEqual(self._tree_snapshot(), before)
        self.assertFalse(os.path.exists(self._state_path()))

    def test_cli_dry_run_has_no_persistent_side_effects(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        store = SocialStore(self.root)
        store.create_person(writer='owner', display_name='旧友', person_id='p_old', basis='init')
        store.append('claim.recorded', {
            'claim_id': 'clm_old', 'subject_type': 'person', 'subject_id': 'p_old',
            'field': 'impression', 'value': '旧印象', 'layer': 'learned',
        }, writer='self', basis='test', confidence=0.8, at='2020-01-01T00:00:00Z')
        before = self._tree_snapshot()
        out = io.StringIO()
        with mock.patch.object(ingest, '_default_llm_call', return_value=''), \
             contextlib.redirect_stdout(out):
            rc = ingest.main(['--data-root', self.root, '--dry-run',
                              '--now', '2026-12-18T12:00:00Z'])
        self.assertEqual(rc, 0)
        parsed = json.loads(out.getvalue())
        self.assertTrue(parsed['ok'])
        self.assertTrue(parsed['dry_run'])
        self.assertGreaterEqual(parsed['created'], 1)
        self.assertEqual(self._tree_snapshot(), before)

    def test_candidate_store_transient_failure_holds_cursor_and_retry_dedupes(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
            (2, 'd2', '我朋友阿明', '{}', '2026-12-17T02:00:00Z'),
        ])
        original = SocialStore.propose_person
        calls = {'n': 0}

        def flaky(self, *args, **kwargs):
            calls['n'] += 1
            if calls['n'] == 2:
                raise RuntimeError('simulated transient store write failure')
            return original(self, *args, **kwargs)

        with mock.patch.object(SocialStore, 'propose_person', new=flaky):
            res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                           llm_call=lambda p: '')
        self.assertEqual(calls['n'], 2)
        self.assertFalse(res['ok'])
        self.assertFalse(res['sources']['memory']['ok'])
        self.assertFalse(res['sources']['memory']['advanced'])
        self.assertEqual(res['sources']['memory']['cursor_after'], 0)
        self.assertEqual(res['sources']['memory']['created'], 1)
        self.assertEqual(res['sources']['memory']['errors'], 1)
        self.assertGreaterEqual(res['errors'], 1)
        self.assertFalse(res['maintenance']['ok'])
        details = res['sources']['memory']['error_details']
        self.assertTrue(any(d.get('retryable')
                            and 'RuntimeError' in d.get('error', '')
                            and 'simulated transient store write failure' in d.get('error', '')
                            for d in details), details)
        self.assertTrue(any(d.get('retryable') for d in res['error_details']))
        state = self._load_state()
        self.assertEqual(state['cursors'], {'memory': 0, 'dialogue': 0})
        self.assertFalse(state['last_result']['ok'])
        snap = SocialStore(self.root).read_snapshot(rebuild_if_stale=False)
        self.assertEqual([p['display_name'] for p in snap['proposals']
                          if p['kind'] == 'new_person'], ['小雅'])

        # Retry after the store recovers: the already-created proposal is a
        # duplicate, the failed candidate is created, and the cursor advances.
        retry = ingest.run_social_ingest(self.root, now='2026-12-18T02:00:00Z',
                                         llm_call=lambda p: '')
        self.assertTrue(retry['ok'])
        self.assertTrue(retry['sources']['memory']['ok'])
        self.assertEqual(retry['sources']['memory']['collected'], 2)
        self.assertEqual(retry['sources']['memory']['created'], 1)
        self.assertEqual(retry['sources']['memory']['duplicates'], 1)
        self.assertTrue(retry['sources']['memory']['advanced'])
        self.assertEqual(retry['sources']['memory']['cursor_after'], 2)
        self.assertEqual(retry['sources']['memory']['errors'], 0)
        self.assertEqual(self._load_state()['cursors'], {'memory': 2, 'dialogue': 0})
        snap2 = SocialStore(self.root).read_snapshot(rebuild_if_stale=False)
        person_props = [p for p in snap2['proposals'] if p['kind'] == 'new_person']
        self.assertEqual(sorted(p['display_name'] for p in person_props), ['小雅', '阿明'])
        self.assertEqual(len([p for p in person_props if p['display_name'] == '小雅']), 1)
        events = SocialStore(self.root).events()
        self.assertEqual(len([e for e in events if e['kind'] == 'person.proposed']), 2)

    def test_deterministic_candidate_rejection_does_not_block_cursor(self):
        cases = [('authority', sm.AuthorityError), ('social', sm.SocialError),
                 ('validation', sm.ValidationError)]
        for label, exc_type in cases:
            with self.subTest(label=label):
                root = os.path.join(self.root, 'reject-' + label)
                _make_memory_db(root, [
                    (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
                ])

                def reject(self, *args, _exc=exc_type, **kwargs):
                    raise _exc('candidate deterministically rejected')

                with mock.patch.object(SocialStore, 'propose_person', new=reject):
                    res = ingest.run_social_ingest(root, now='2026-12-18T01:00:00Z',
                                                   llm_call=lambda p: '')
                self.assertTrue(res['ok'], res)
                self.assertTrue(res['sources']['memory']['ok'])
                self.assertTrue(res['sources']['memory']['advanced'])
                self.assertEqual(res['sources']['memory']['cursor_after'], 1)
                self.assertEqual(res['sources']['memory']['created'], 0)
                self.assertEqual(res['sources']['memory']['errors'], 1)
                self.assertTrue(res['maintenance']['ok'])
                self.assertTrue(any(exc_type.__name__ in d.get('error', '')
                                    for d in res['sources']['memory']['error_details']))
                self.assertFalse(any(d.get('retryable')
                                     for d in res['sources']['memory']['error_details']))
                with open(os.path.join(root, 'state', 'social', 'maintenance_state.json'),
                          encoding='utf-8') as f:
                    state = json.load(f)
                self.assertEqual(state['cursors'], {'memory': 1, 'dialogue': 0})
                snap = SocialStore(root).read_snapshot(rebuild_if_stale=False)
                self.assertEqual(snap['proposals'], [])

    def test_candidate_error_details_redact_long_text_and_vectors(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        secret = 'SENSITIVE_原文_' * 200
        vector = '[' + ', '.join(['0.123456789'] * 80) + ']'

        def bad(self, *args, **kwargs):
            raise RuntimeError(vector + ' ' + secret)

        with mock.patch.object(SocialStore, 'propose_person', new=bad):
            res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                           llm_call=lambda p: '')
        self.assertFalse(res['ok'])
        dumped = json.dumps(res['error_details'], ensure_ascii=False)
        self.assertNotIn('0.123456789', dumped)
        self.assertNotIn('SENSITIVE_', dumped)
        self.assertIn('RuntimeError', dumped)
        self.assertEqual(res['sources']['memory']['cursor_after'], 0)

    def test_corrupt_state_file_falls_back_to_zero_cursors(self):
        _make_memory_db(self.root, [
            (1, 'd1', '我妹妹叫小雅', '{}', '2026-12-17T01:00:00Z'),
        ])
        os.makedirs(os.path.dirname(self._state_path()), exist_ok=True)
        Path(self._state_path()).write_text('{not valid json', encoding='utf-8')
        res = ingest.run_social_ingest(self.root, now='2026-12-18T01:00:00Z',
                                       llm_call=lambda p: '')
        self.assertTrue(res['ok'])
        self.assertEqual(res['collected'], 1)
        self.assertEqual(res['created'], 1)
        state = self._load_state()
        self.assertEqual(state['cursors'], {'memory': 1, 'dialogue': 0})
        # Valid JSON but bad cursor types is also tolerated.
        Path(self._state_path()).write_text(json.dumps(
            {'schema_version': 1, 'cursors': {'memory': 'oops', 'dialogue': -4}}), encoding='utf-8')
        res2 = ingest.run_social_ingest(self.root, now='2026-12-18T02:00:00Z',
                                        llm_call=lambda p: '')
        self.assertTrue(res2['ok'])
        self.assertEqual(res2['duplicates'], 1)
        self.assertEqual(self._load_state()['cursors'], {'memory': 1, 'dialogue': 0})

    # ------------------------------------------------------------------ maintenance + CLI
    def test_run_maintenance_per_source_extracts_and_fault_isolation(self):
        self._seed_owner()
        mem_items = [{'id': 'lm:1', 'text': '我妹妹叫小雅', 'source': 'memory'}]
        dia_items = [{'id': 'msg:1', 'text': '我朋友阿明', 'source': 'dialogue'}]
        seen = {}

        def mem_ext(items):
            seen['memory'] = [x['id'] for x in items]
            return [{'kind': 'new_person', 'display_name': '小雅', 'item_id': 'lm:1', 'note': 'n'}]

        def dia_ext(items):
            seen['dialogue'] = [x['id'] for x in items]
            name = '阿明' if items[0]['id'] == 'msg:1' else '阿强'
            return [{'kind': 'new_person', 'display_name': name, 'item_id': items[0]['id'], 'note': 'n'}]

        res = sm.run_maintenance(self.root, items_by_source={'memory': mem_items, 'dialogue': dia_items},
                                 extractors={'memory': mem_ext, 'dialogue': dia_ext},
                                 now='2026-12-18T01:00:00Z')
        self.assertTrue(res['ok'], res)
        self.assertEqual(res['errors'], [])
        self.assertEqual(set(res['extracts']), {'memory', 'dialogue'})
        self.assertEqual(res['extracts']['memory']['source'], 'memory')
        self.assertEqual(res['extracts']['dialogue']['source'], 'dialogue')
        self.assertEqual(res['extracts']['memory']['created'][0]['display_name'], '小雅')
        self.assertEqual(res['extracts']['dialogue']['created'][0]['display_name'], '阿明')
        self.assertEqual(seen, {'memory': ['lm:1'], 'dialogue': ['msg:1']})
        self.assertEqual(len(res['extract']['created']), 2)

        # One source failing does not stop the other source, merges or decay.
        rev_before = SocialStore(self.root).read_snapshot()['revision']
        def bad_mem(items):
            raise RuntimeError('memory extractor exploded')
        res_fail = sm.run_maintenance(self.root, items_by_source={
            'memory': [{'id': 'lm:2', 'text': 'x'},],
            'dialogue': [{'id': 'msg:2', 'text': '我同事阿强', 'source': 'dialogue'}],
        }, extractors={'memory': bad_mem, 'dialogue': dia_ext},
            now='2026-12-18T02:00:00Z')
        self.assertFalse(res_fail['ok'])
        self.assertFalse(res_fail['extracts']['memory']['ok'])
        self.assertTrue(res_fail['extracts']['dialogue']['ok'])
        self.assertTrue(res_fail['extracts']['dialogue']['created'])
        self.assertTrue(any(e.get('step') == 'extract' for e in res_fail['errors']))
        self.assertIsInstance(res_fail['suggest_merges'], list)
        self.assertIsInstance(res_fail['decay'], dict)
        self.assertGreater(SocialStore(self.root).read_snapshot()['revision'], rev_before)

    def test_ingest_main_cli_returns_json(self):
        fake_result = {'ok': True, 'data_root': self.root, 'collected': 0, 'created': 0,
                       'duplicates': 0, 'skipped': 0, 'errors': 0, 'sources': {},
                       'state_path': self._state_path()}
        out = io.StringIO()
        with mock.patch.object(ingest, 'run_social_ingest', return_value=fake_result) as called, \
             contextlib.redirect_stdout(out):
            rc = ingest.main(['--data-root', self.root, '--now', '2026-12-18T01:00:00Z',
                              '--dry-run', '--limit-memory', '3'])
        self.assertEqual(rc, 0)
        parsed = json.loads(out.getvalue())
        self.assertTrue(parsed['ok'])
        args, kwargs = called.call_args
        self.assertEqual(args[0], self.root)
        self.assertEqual(kwargs['now'], '2026-12-18T01:00:00Z')
        self.assertTrue(kwargs['dry_run'])
        self.assertEqual(kwargs['limits'], {'memory': 3})

    # ------------------------------------------------------------------ wiring
    def test_nightly_brain_calls_run_social_ingest_best_effort(self):
        stub = types.ModuleType('companion_brain')
        stub.OLLAMA = 'stub'
        stub.MODEL = 'stub'
        stub.DB = os.path.join(self.root, 'no-such-memory.db')
        stub.build_self = lambda: None
        stub._llm = lambda prompt, n: ''
        module_name = 'nightly_brain_ingest_test'
        old_path = list(sys.path)
        old_cwd = os.getcwd()
        try:
            os.chdir(self.root)
            with mock.patch.dict(sys.modules, {'requests': types.ModuleType('requests'),
                                                'companion_brain': stub}):
                spec = importlib.util.spec_from_file_location(
                    module_name, str(ROOT / 'code' / 'tools' / 'nightly_brain.py'))
                nb = importlib.util.module_from_spec(spec)
                sys.modules[module_name] = nb
                spec.loader.exec_module(nb)
                with mock.patch('social.ingest.run_social_ingest',
                                return_value={'ok': True, 'created': 1, 'errors': 0}) as called:
                    res = nb._run_social_maintenance()
                called.assert_called_once_with()
                self.assertEqual(res['created'], 1)
                out = io.StringIO()
                with mock.patch('social.ingest.run_social_ingest',
                                side_effect=RuntimeError('ingest down')), \
                     contextlib.redirect_stdout(out):
                    res_fail = nb._run_social_maintenance()
                self.assertIsNone(res_fail)
                self.assertIn('social maintenance failed', out.getvalue())
                self.assertIn('ingest down', out.getvalue())
        finally:
            sys.path[:] = old_path
            os.chdir(old_cwd)
            sys.modules.pop(module_name, None)

    def test_social_daily_entrypoint_mocked(self):
        module_name = 'social_daily_under_test'
        try:
            spec = importlib.util.spec_from_file_location(
                module_name, str(ROOT / 'code' / 'tools' / 'social_daily.py'))
            sd = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = sd
            spec.loader.exec_module(sd)
            payload = {'ok': True, 'data_root': self.root, 'collected': 1, 'created': 1,
                       'duplicates': 0, 'skipped': 0, 'errors': 0,
                       'sources': {'memory': {'created': 1}},
                       'state_path': self._state_path()}
            out = io.StringIO()
            with mock.patch.object(sd, 'run_social_ingest', return_value=payload) as called, \
                 contextlib.redirect_stdout(out):
                rc = sd.main([])
            called.assert_called_once_with()
            self.assertEqual(rc, 0)
            parsed = json.loads(out.getvalue())
            self.assertEqual(parsed['created'], 1)
            # Partial source failure (returned summary) also exits 0 for the periodic chain.
            out2 = io.StringIO()
            with mock.patch.object(sd, 'run_social_ingest',
                                   return_value={'ok': False, 'errors': 1, 'collected': 1,
                                                 'created': 0, 'duplicates': 0, 'skipped': 0,
                                                 'sources': {}, 'state_path': self._state_path()}), \
                 contextlib.redirect_stdout(out2):
                self.assertEqual(sd.main([]), 0)
            self.assertFalse(json.loads(out2.getvalue())['ok'])
            # Unexpected exception is fatal -> 1.
            out3 = io.StringIO()
            with mock.patch.object(sd, 'run_social_ingest', side_effect=RuntimeError('fatal')), \
                 contextlib.redirect_stdout(out3):
                self.assertEqual(sd.main([]), 1)
            self.assertIn('fatal', out3.getvalue())
        finally:
            sys.modules.pop(module_name, None)

    def test_persona_daily_plan_includes_social_daily_and_check_semantics(self):
        module_name = 'persona_daily_under_test'
        try:
            spec = importlib.util.spec_from_file_location(
                module_name, str(ROOT / 'code' / 'tools' / 'persona_daily.py'))
            pd = importlib.util.module_from_spec(spec)
            sys.modules[module_name] = pd
            spec.loader.exec_module(pd)
            names = [name for name, _args in pd.STEPS]
            self.assertIn('social_daily.py', names)
            step = next(x for x in pd.STEPS if x[0] == 'social_daily.py')
            self.assertEqual(step[1], [])
            runnable, _missing = pd.plan()
            runnable_names = [name for name, _args in runnable]
            self.assertIn('social_daily.py', runnable_names)
            self.assertTrue(os.path.isfile(os.path.join(str(ROOT / 'code' / 'tools'), 'social_daily.py')))
            out = io.StringIO()
            with mock.patch.object(pd.subprocess, 'run') as run_mock, \
                 contextlib.redirect_stdout(out):
                rc = pd.main(['--check'])
            self.assertEqual(rc, 0)
            run_mock.assert_not_called()
            self.assertIn('可用', out.getvalue())
        finally:
            sys.modules.pop(module_name, None)


if __name__ == '__main__':
    unittest.main()
