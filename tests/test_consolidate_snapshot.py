# -*- coding: utf-8 -*-
"""会话记忆也要带 mood_snapshot（蓝军指出：只有生活事件带，会话记忆没有）。

消费者：反刍防护（memory_recall）、疤深度（scar_upgrade）、自我情绪（self_emotion）、
       recall 的心情相似度、video 的情绪提示。若不写，这些能力全是空转。
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import memory_consolidate as mc  # noqa: E402


class ConsolidateSnapshotTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.makedirs(os.path.join(self.tmp.name, 'lifekernel', 'state'), exist_ok=True)
        with open(os.path.join(self.tmp.name, 'lifekernel', 'state', 'life_state.json'), 'w', encoding='utf-8') as f:
            json.dump({'valence': -0.33, 'energy': 0.4, 'hunger': 0.3, 'thirst': 0.3,
                       'dopamine': 0.4, 'oxytocin': 0.4, 'cortisol': 0.5, 'serotonin': 0.5,
                       'noradrenaline': 0.5, 'trait_resilience': 0.58, 'trait_warmth': 0.78,
                       'trait_sensitivity': 0.86, 'importance': 0.5, 'rumination': 0.4}, f)
        self.db = sqlite3.connect(':memory:')
        self.db.execute('CREATE TABLE documents(doc_id TEXT PRIMARY KEY, text TEXT, metadata TEXT, created_at TEXT)')
        mc._SNAP_CACHE.update({'at': 0.0, 'snap': None})
        mc._DATA_ROOT_FOR_SNAPSHOT = self.tmp.name

    def tearDown(self):
        self.db.close()
        mc._SNAP_CACHE.update({'at': 0.0, 'snap': None})
        self.tmp.cleanup()

    def _meta(self):
        row = self.db.execute('SELECT metadata FROM documents ORDER BY rowid DESC LIMIT 1').fetchone()
        return json.loads(row[0])

    def test_session_memory_gets_snapshot(self):
        ok = mc._insert(self.db, 'dsh-abc', '我：今天有点累', {'source': 'dsh_turn', 'importance': 0.45})
        self.assertTrue(ok)
        md = self._meta()
        self.assertIn('mood_snapshot', md, '会话记忆必须带心情快照')
        self.assertAlmostEqual(float(md['mood_snapshot']['valence']), -0.33, places=4)
        self.assertIn('emotion', md['mood_snapshot'])

    def test_existing_snapshot_not_overwritten(self):
        ok = mc._insert(self.db, 'dsh-xyz', '我：旧事',
                        {'source': 'dsh_turn', 'mood_snapshot': {'valence': 0.9, 'emotion': '很旧'}})
        self.assertTrue(ok)
        md = self._meta()
        self.assertAlmostEqual(float(md['mood_snapshot']['valence']), 0.9, places=4, msg='已有快照不该被覆盖')



    def test_read_side_strips_harness_noise(self):
        """读取侧也要剥：游标重置/回放时，历史脏行不能重新灌进记忆。"""
        turns = os.path.join(self.tmp.name, 'dsh_turns.jsonl')
        cursor = os.path.join(self.tmp.name, 'cursor.json')
        dbp = os.path.join(self.tmp.name, 'mem.db')
        with open(turns, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'user': '<system-reminder>meta</system-reminder>今天有点累',
                                'assistant': '那早点歇着', 'at': 1.0}, ensure_ascii=False) + chr(10))
        con = sqlite3.connect(dbp)
        con.execute('CREATE TABLE documents(doc_id TEXT PRIMARY KEY, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit()
        con.close()
        res = mc.consume_dsh_turns(turns, cursor, dbp)
        self.assertTrue(res.get('ok'), res)
        con = sqlite3.connect(dbp)
        try:
            texts = [r[0] for r in con.execute('select text from documents')]
        finally:
            con.close()
        self.assertEqual(len(texts), 1, '应写入一条')
        self.assertNotIn('system-reminder', texts[0], '噪声不该进记忆')
        self.assertIn('今天有点累', texts[0], '真实内容要保留')

    def test_empty_after_strip_is_skipped(self):
        turns = os.path.join(self.tmp.name, 'dsh_turns2.jsonl')
        cursor = os.path.join(self.tmp.name, 'cursor2.json')
        dbp = os.path.join(self.tmp.name, 'mem2.db')
        with open(turns, 'w', encoding='utf-8') as f:
            f.write(json.dumps({'user': '<system-reminder>only meta</system-reminder>',
                                'assistant': '', 'at': 1.0}) + chr(10))
        con = sqlite3.connect(dbp)
        con.execute('CREATE TABLE documents(doc_id TEXT PRIMARY KEY, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit()
        con.close()
        res = mc.consume_dsh_turns(turns, cursor, dbp)
        self.assertEqual(res.get('written'), 0, '剥完为空就不该写记忆')
        con = sqlite3.connect(dbp)
        try:
            n = con.execute('select count(*) from documents').fetchone()[0]
        finally:
            con.close()
        self.assertEqual(n, 0)



    def test_consume_all_end_to_end_adds_snapshot(self):
        """端到端：consume_all 写出的会话记忆必须带 mood_snapshot（反刍防护的前提）。"""
        root = self.tmp.name
        os.makedirs(os.path.join(root, 'state'), exist_ok=True)
        os.makedirs(os.path.join(root, 'livingmemory'), exist_ok=True)
        dbp = os.path.join(root, 'livingmemory', 'livingmemory.db')
        con = sqlite3.connect(dbp)
        con.execute('CREATE TABLE documents(doc_id TEXT PRIMARY KEY, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit()
        con.close()
        with open(os.path.join(root, 'state', 'dsh_turns.jsonl'), 'w', encoding='utf-8') as f:
            f.write(json.dumps({'user': '<system-reminder>meta</system-reminder>今天有点想你',
                                'assistant': '我也在呢', 'at': 1.0}, ensure_ascii=False) + chr(10))
        mc._SNAP_CACHE.update({'at': 0.0, 'snap': None})
        mc._DATA_ROOT_FOR_SNAPSHOT = root
        res = mc.consume_all(root)
        self.assertEqual(int((res.get('dsh') or {}).get('written') or 0), 1, res)
        con = sqlite3.connect(dbp)
        try:
            rows = con.execute('select text, metadata from documents').fetchall()
        finally:
            con.close()
        self.assertEqual(len(rows), 1)
        text, meta = rows[0]
        md = json.loads(meta)
        self.assertIn('mood_snapshot', md, '会话记忆必须带心情快照（否则防护是空转）')
        self.assertAlmostEqual(float(md['mood_snapshot']['valence']), -0.33, places=4)
        self.assertNotIn('system-reminder', text, '噪声不该进记忆')


if __name__ == "__main__":
    unittest.main()