# -*- coding: utf-8 -*-
"""反刍防护：她难过时不把「旧伤心事」往前排（只降权，不删/不改写）。

依据：mood-congruent recall（难过时更容易想起难过的事）+ research-c 把 rumination
列为恢复变慢的主因。产品取舍是**单向抑制**：只在当前效价明显为负时打折负向记忆。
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
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import memory_recall as mr  # noqa: E402


def _make_memdb(path):
    con = sqlite3.connect(path)
    con.execute('CREATE TABLE documents(doc_id TEXT PRIMARY KEY, text TEXT, metadata TEXT, created_at TEXT)')
    now = time.strftime('%Y-%m-%d %H:%M:%S')
    rows = [
        ('bad-doc', '那天很难过的事', json.dumps({'importance': 0.5, 'mood_snapshot': {'valence': -0.6}}), now),
        ('calm-doc', '那天挺平静的事', json.dumps({'importance': 0.5, 'mood_snapshot': {'valence': 0.1}}), now),
    ]
    con.executemany('INSERT INTO documents VALUES (?,?,?,?)', rows)
    con.commit()
    con.close()


class MoodDampTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.old_env = os.environ.get('LYSMOR_DATA_DIR')
        os.environ['LYSMOR_DATA_DIR'] = self.tmp.name
        mr._STATE_CACHE.update({'at': 0.0, 'valence': None})
        os.makedirs(os.path.join(self.tmp.name, 'lifekernel', 'state'), exist_ok=True)
        self.db = os.path.join(self.tmp.name, 'livingmemory.db')
        _make_memdb(self.db)

    def tearDown(self):
        if self.old_env is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = self.old_env
        mr._STATE_CACHE.update({'at': 0.0, 'valence': None})
        self.tmp.cleanup()

    def _write_state(self, valence):
        p = os.path.join(self.tmp.name, 'lifekernel', 'state', 'life_state.json')
        with open(p, 'w', encoding='utf-8') as f:
            json.dump({'valence': valence}, f)

    def _scores(self):
        prov = mr.SqliteMemoryProvider(self.db)
        hits = {
            'memory:bad-doc': mr.MemoryRef('bad-doc', '那天很难过的事', 0.8, 'memory'),
            'memory:calm-doc': mr.MemoryRef('calm-doc', '那天挺平静的事', 0.8, 'memory'),
        }
        try:
            prov._apply_recency_importance(hits)
        finally:
            prov.close()   # Windows：不关连接临时目录删不掉
        return {k: hits[k].score for k in hits}

    def test_current_valence_reads_state(self):
        self._write_state(-0.42)
        self.assertAlmostEqual(mr.current_valence(), -0.42, places=4)

    def test_current_valence_none_when_unreadable(self):
        self.assertIsNone(mr.current_valence(), '读不到必须是 None，不能假装 0')

    def test_sad_mood_damps_negative_memory_only(self):
        self._write_state(-0.5)
        s = self._scores()
        self.assertLess(s['memory:bad-doc'], s['memory:calm-doc'],
                        '难过时旧伤心事应排到平静记忆之后')

    def test_good_mood_no_damp(self):
        self._write_state(0.4)
        s = self._scores()
        self.assertAlmostEqual(s['memory:bad-doc'], s['memory:calm-doc'], places=6,
                               msg='心情好时不该惩罚任何记忆')

    def test_missing_state_no_damp(self):
        s = self._scores()
        self.assertAlmostEqual(s['memory:bad-doc'], s['memory:calm-doc'], places=6,
                               msg='读不到状态时不做判断')

    def test_no_snapshot_no_damp(self):
        self._write_state(-0.5)
        con = sqlite3.connect(self.db)
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='bad-doc'",
                    (json.dumps({'importance': 0.5}),))
        con.commit()
        con.close()
        s = self._scores()
        self.assertAlmostEqual(s['memory:bad-doc'], s['memory:calm-doc'], places=6,
                               msg='没有快照就无从判断，不降权')



    def test_important_negative_memory_is_not_damped_away(self):
        """重要的事不该被反刍防护顺手压掉：importance=1 时折扣为 1.0。"""
        self._write_state(-0.5)
        con = sqlite3.connect(self.db)
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='bad-doc'",
                    (json.dumps({'importance': 1.0, 'mood_snapshot': {'valence': -0.6}}),))
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='calm-doc'",
                    (json.dumps({'importance': 0.0, 'mood_snapshot': {'valence': 0.1}}),))
        con.commit()
        con.close()
        s = self._scores()
        self.assertGreater(s['memory:bad-doc'], s['memory:calm-doc'],
                           '最重要的事即使带着难受，也不该被压到不重要的事后面')

    def test_low_importance_negative_memory_is_damped(self):
        self._write_state(-0.5)
        con = sqlite3.connect(self.db)
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='bad-doc'",
                    (json.dumps({'importance': 0.0, 'mood_snapshot': {'valence': -0.6}}),))
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='calm-doc'",
                    (json.dumps({'importance': 0.0, 'mood_snapshot': {'valence': 0.1}}),))
        con.commit()
        con.close()
        s = self._scores()
        self.assertLess(s['memory:bad-doc'], s['memory:calm-doc'],
                        '不重要又难受的事，难过时往后放')


if __name__ == "__main__":
    unittest.main()