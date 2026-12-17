# -*- coding: utf-8 -*-
"""mood_snapshot 写入回归：这个字段被 5 处读取、却 0 处写入（2026-12-16 修）。

读取方：video 情绪提示、persona_guard（判断创伤/闪光灯）、recall（心情相似度）、
        scar_upgrade（疤的深度用 valence）、self_emotion（当天正负向计数）。
没有写入者时它们全都拿不到东西——不是「今天没情绪」，是字段永远是空的。
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)


class MoodSnapshotWriterTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
        os.environ['LYSMOR_DATA_DIR'] = cls.tmp.name
        import standalone_webchat as w
        cls.w = w
        from _isolation import rebind_paths
        cls._saved = rebind_paths(w, cls.tmp.name)
        # 造状态与库
        os.makedirs(os.path.dirname(w.STATE), exist_ok=True)
        cls.now = time.time()
        with open(w.STATE, 'w', encoding='utf-8') as f:
            json.dump({'last_update': cls.now, 'valence': -0.42, 'energy': 0.35,
                       'hunger': 0.5, 'thirst': 0.4, 'dopamine': 0.3, 'oxytocin': 0.3,
                       'cortisol': 0.7, 'serotonin': 0.2, 'noradrenaline': 0.5,
                       'trait_resilience': 0.58, 'trait_warmth': 0.78,
                       'trait_sensitivity': 0.86, 'importance': 0.5, 'rumination': 0.5}, f)
        memdir = Path(cls.tmp.name) / 'livingmemory'
        memdir.mkdir(parents=True, exist_ok=True)
        cls.db = memdir / 'livingmemory.db'
        con = sqlite3.connect(cls.db)
        con.execute('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit()
        con.close()
        cls._old_memdb = getattr(w, 'MEMDB', None)
        w.MEMDB = str(cls.db)

    @classmethod
    def tearDownClass(cls):
        from _isolation import restore_paths
        restore_paths(cls.w, getattr(cls, '_saved', None))
        if getattr(cls, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = cls._old_env
        cls.tmp.cleanup()

    def test_event_memory_carries_mood_snapshot(self):
        ok = self.w._remember_life_event('sleep', '我睡着了', now=self.now, window_sec=0)
        self.assertTrue(ok, '写入应成功')
        con = sqlite3.connect(self.db)
        try:
            row = con.execute('select metadata from documents order by id desc limit 1').fetchone()
        finally:
            con.close()
        self.assertIsNotNone(row)
        md = json.loads(row[0])
        snap = md.get('mood_snapshot')
        self.assertIsInstance(snap, dict, '每条生活事件记忆都应带 mood_snapshot')
        self.assertIn('emotion', snap)
        self.assertAlmostEqual(float(snap['valence']), -0.42, places=4)
        self.assertIsNotNone(snap.get('at'))

    def test_snapshot_has_no_fabricated_values(self):
        # 状态里没有的字段不应凭空出现数值
        self.w._remember_life_event('water', '我喝了点水', now=self.now + 100, window_sec=0)
        con = sqlite3.connect(self.db)
        try:
            md = json.loads(con.execute('select metadata from documents order by id desc limit 1').fetchone()[0])
        finally:
            con.close()
        snap = md['mood_snapshot']
        for k in ('valence', 'energy', 'hunger', 'thirst'):
            self.assertIn(k, snap)
        # 值是状态里的真实值或 None，不会是别的数
        self.assertAlmostEqual(float(snap['hunger']), 0.5, places=4)


if __name__ == "__main__":
    unittest.main()