# -*- coding: utf-8 -*-
"""醒来链预演：15:24 她真醒时，不靠运气——先在隔离环境把整条链跑通。

验证三件事：① asleep 由 True→False、sleep_started_at 清 0、sleep_mem_at 更新；
② 写一条「我醒了」记忆；③ 这条记忆带 mood_snapshot（反刍防护/疤/自我情绪都靠它）。
"""
from __future__ import annotations

import importlib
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


class WakeChainTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        lk = str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel')
        fr = str(ROOT / 'runtime' / 'fish_runtime')
        for p in (lk, fr):
            if p not in sys.path:
                sys.path.insert(0, p)
        from _isolation import isolated_webchat
        # 上下文管理器：进入时 reload 到临时根，退出时还原 env **再 reload** 回真实根
        # （蓝军 batch18：挨个还原属性会漏 31 个派生常量 + OUTCOME_TRACKER 这类对象）
        self._cm = isolated_webchat(self.tmp.name, fish_root=fr)
        self.w = self._cm.__enter__()
        os.makedirs(os.path.dirname(self.w.MEMDB), exist_ok=True)
        con = sqlite3.connect(self.w.MEMDB)
        con.execute('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT, text TEXT, metadata TEXT, created_at TEXT)')
        con.commit()
        con.close()

    def tearDown(self):
        self._cm.__exit__(None, None, None)
        self.tmp.cleanup()

    def _write_state(self, **kw):
        now = time.time()
        st = {'last_update': now, 'asleep': True, 'energy': 0.86, 'hunger': 0.2, 'thirst': 0.2,
              'dopamine': 0.5, 'oxytocin': 0.5, 'cortisol': 0.3, 'serotonin': 0.55,
              'noradrenaline': 0.5, 'adrenaline': 0.05, 'valence': 0.1, 'irritability': 0.2,
              'anger': 0.0, 'fear': 0.0, 'worry': 0.0, 'sadness': 0.0, 'happiness': 0.5,
              'loneliness': 0.3, 'importance': 0.5, 'rumination': 0.4, 'trait_resilience': 0.58,
              'trait_warmth': 0.78, 'trait_sensitivity': 0.86,
              'sleep_started_at': now - 4 * 3600, 'sleep_mem_at': 0.0,
              'sleep_changed_at': now - 4 * 3600}
        st.update(kw)
        os.makedirs(os.path.dirname(self.w.STATE), exist_ok=True)
        with open(self.w.STATE, 'w', encoding='utf-8') as f:
            json.dump(st, f)
        return now

    def _memories(self):
        con = sqlite3.connect(self.w.MEMDB)
        try:
            return [(r[0], json.loads(r[1] or '{}')) for r in
                    con.execute('select text, metadata from documents').fetchall()]
        finally:
            con.close()

    def test_wake_flips_state_and_clears_sleep_started_at(self):
        now = self._write_state()
        self.w._auto_sleep(now)
        with open(self.w.STATE, encoding='utf-8') as f:
            after = json.load(f)
        self.assertFalse(after.get('asleep'), 'energy>=0.85 应醒来')
        self.assertEqual(float(after.get('sleep_started_at') or 0), 0.0, '醒来必须清 sleep_started_at')
        self.assertEqual(float(after.get('sleep_mem_at') or 0), now, 'sleep_mem_at 应记下这次醒来')

    def test_wake_writes_memory_with_mood_snapshot(self):
        self._write_state()
        now = time.time()
        self.w._auto_sleep(now)
        mems = self._memories()
        self.assertEqual(len(mems), 1, mems)
        text, md = mems[0]
        self.assertIn('我醒了', text)
        self.assertIn('mood_snapshot', md, '醒来记忆必须带心情快照')
        self.assertAlmostEqual(float(md['mood_snapshot']['valence']), 0.1, places=4)

    def test_still_asleep_when_energy_low(self):
        now = self._write_state(energy=0.5)
        self.assertIsNone(self.w._auto_sleep(now), '没睡够不该醒')
        with open(self.w.STATE, encoding='utf-8') as f:
            after = json.load(f)
        self.assertTrue(after.get('asleep'))


if __name__ == "__main__":
    unittest.main()