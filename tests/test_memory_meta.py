# -*- coding: utf-8 -*-
"""记忆 metadata 迁移工具（code/tools/migrate_memory_meta.py）回归：幂等、不动 NULL 空 metadata 丢数据。"""
from __future__ import annotations

import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'code' / 'tools' / 'migrate_memory_meta.py'


def load_tool():
    spec = importlib.util.spec_from_file_location('migrate_memory_meta', str(TOOL))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class MemoryMetaMigrationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = str(Path(self.tmp.name) / 'livingmemory.db')
        conn = sqlite3.connect(self.db)
        conn.execute('CREATE TABLE documents (id INTEGER PRIMARY KEY, doc_id TEXT, text TEXT, metadata TEXT, created_at TEXT)')
        conn.execute("INSERT INTO documents (doc_id, text, metadata, created_at) VALUES ('d1', '旧行', NULL, '2026-12-16 10:00:00')")
        conn.execute("INSERT INTO documents (doc_id, text, metadata, created_at) VALUES ('d2', '空串', '', '2026-12-16 11:00:00')")
        conn.execute("INSERT INTO documents (doc_id, text, metadata, created_at) VALUES ('d3', '已有', '{\"tier\": \"M1\"}', '2026-12-16 12:00:00')")
        conn.commit()
        conn.close()
        self.mod = load_tool()

    def tearDown(self):
        self.tmp.cleanup()

    def test_dry_run_changes_nothing(self):
        r = self.mod.migrate(self.db, dry_run=True)
        self.assertTrue(r['ok'])
        self.assertEqual(r['pending_before'], 2)
        self.assertEqual(r['changed'], 0)
        self.assertEqual(r['pending_after'], 2)

    def test_migration_sets_defaults_and_is_idempotent(self):
        r1 = self.mod.migrate(self.db)
        self.assertEqual(r1['pending_before'], 2)
        self.assertEqual(r1['pending_after'], 0)
        conn = sqlite3.connect(self.db)
        rows = {row[0]: json.loads(row[1] or '{}') for row in conn.execute('SELECT doc_id, metadata FROM documents')}
        conn.close()
        for k in ('d1', 'd2'):
            self.assertEqual(rows[k]['tier'], 'M2')
            self.assertEqual(rows[k]['mode'], 'normal')
            self.assertEqual(rows[k]['heat'], 0.2)
            self.assertTrue(rows[k]['valid_from'].startswith('2026-12-16'))
            self.assertEqual(rows[k]['status'] if 'status' in rows[k] else 'active', 'active')
        self.assertEqual(rows['d3']['tier'], 'M1', '已有 tier 不得被覆盖')
        self.assertNotIn('mode', rows['d3'], '已迁移过的行不再动')
        r2 = self.mod.migrate(self.db)
        self.assertEqual(r2['pending_before'], 0)
        self.assertEqual(r2['changed'], 0, '幂等：第二次不改任何行')


if __name__ == '__main__':
    unittest.main()
