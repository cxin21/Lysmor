# -*- coding: utf-8 -*-
"""F-18 回归：召回必须考虑「多久以前」与「多重要」，不能只看字面分。

依据 Generative Agents（Park et al. 2023）的最小可落地口径：
    final = lexical × 0.995^age_hours × (0.5 + importance)
目的（人话）：她该先想起「跟这句话相关、且还重要」的事，而不是字面撞上但早已无关的。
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
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
for p in (str(LK), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import memory_recall as mr  # noqa: E402


def _mkdb(tmp: Path):
    db = tmp / 'mem.db'
    con = sqlite3.connect(db)
    con.execute('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE,'
                ' text TEXT, metadata TEXT, created_at TEXT)')
    # FTS 外部内容表：本项目真实结构是 (content, doc_id)
    con.execute('CREATE VIRTUAL TABLE livingmemory_memories_fts USING fts5(content, doc_id)')
    # hybrid 会查三路：另两路（graph/atoms）在本用例里为空即可，但表必须在。
    con.execute('CREATE VIRTUAL TABLE livingmemory_graph_entries_fts USING fts5(content, entry_id)')
    con.execute('CREATE VIRTUAL TABLE memory_atoms_fts USING fts5(content, atom_id)')
    con.commit()
    return db, con


def _add(con, doc_id, text, hours_ago, importance):
    created = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(time.time() - hours_ago * 3600))
    con.execute('INSERT INTO documents(doc_id, text, metadata, created_at) VALUES (?,?,?,?)',
                (doc_id, text, json.dumps({'importance': importance, 'status': 'active'}, ensure_ascii=False), created))
    con.execute('INSERT INTO livingmemory_memories_fts(content, doc_id) VALUES (?,?)', (text, doc_id))
    con.commit()


class RecallRecencyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db, self.con = _mkdb(Path(self.tmp.name))
        _add(self.con, 'old-low', '我面试没过，有点难受', hours_ago=24 * 14, importance=0.3)
        _add(self.con, 'new-high', '我面试过了，特别开心', hours_ago=2, importance=0.8)
        self.adapter = mr.SqliteMemoryProvider(str(self.db))

    def tearDown(self):
        try:
            self.adapter.close()
        except Exception:
            pass
        self.con.close()
        self.tmp.cleanup()

    def test_recent_important_outranks_old_trivial(self):
        refs = self.adapter.recall('我面试', limit=5, mode='hybrid')
        self.assertTrue(refs, '应召回到面试相关记忆')
        self.assertEqual(refs[0].memory_id.split(':', 1)[1], 'new-high',
                         '最近且重要的那条必须排第一：%r' % [(r.memory_id, round(r.score, 4)) for r in refs])
        scores = {r.memory_id.split(':', 1)[1]: r.score for r in refs}
        self.assertGreater(scores['new-high'], scores['old-low'], scores)

    def test_legacy_multiplier_matches_formula(self):
        # 乘性 0.995^age_hours 已退为 legacy 选项；默认是 v2 线性公式（见 tests_py）。
        refs = self.adapter.recall('我面试', limit=5, mode='hybrid', formula='legacy')
        s = {r.memory_id.split(':', 1)[1]: r.score for r in refs}
        # 旧条目被 0.995^336h ≈ 0.186 压下去；新条目 0.995^2h ≈ 0.99
        self.assertLess(s['old-low'], s['new-high'] * 0.5)

    def test_scores_stay_in_range(self):
        for r in self.adapter.recall('我面试', limit=5, mode='hybrid'):
            self.assertGreaterEqual(r.score, 0.0)
            self.assertLessEqual(r.score, 1.0)


if __name__ == "__main__":
    unittest.main()
