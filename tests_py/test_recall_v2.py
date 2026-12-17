# -*- coding: utf-8 -*-
"""S-27 召回 v2 / 状态过滤 / 正文哈希去重。"""
from __future__ import annotations

import json
import math
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from helpers import make_documents_db, insert, mw, local_ago  # noqa: E402

import memory_recall as mr  # noqa: E402
import chat_context as cc  # noqa: E402


class RecallV2Tests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = make_documents_db(Path(self.tmp.name) / "mem.db")

    def tearDown(self):
        self.tmp.cleanup()

    def _s27_fixture(self, db=None):
        db = db or self.db
        old_local, _ = local_ago(days=90)
        text = "我记得答应过你 memory 会一直在"
        insert(db, "z_promise", text, {"importance": 0.9, "status": "active"},
               created_at=old_local)
        for i in range(11):
            insert(db, "a_junk%02d" % i, "碎片记忆%d memory 随手一提" % i,
                   {"importance": 0.2, "status": "active"})
        return text

    def test_formula_v2_exact_and_legacy_option(self):
        rel, imp, age = 0.4, 0.3, 90.0
        expected = 0.5 * rel + 0.3 * imp + 0.2 * math.exp(-age / 30.0)
        self.assertAlmostEqual(mr.score_memory(rel, imp, age), expected, places=9)
        self.assertGreater(math.exp(-90.0 / 30.0), 0.04)
        legacy = rel * (0.995 ** (age * 24.0)) * (0.5 + imp)
        self.assertAlmostEqual(mr.score_memory(rel, imp, age, formula="legacy"), legacy, places=9)
        p = mr.HybridMemoryProvider(self.db)
        try:
            self.assertEqual(p._db.formula, "v2")
            p._db.close()
        finally:
            pass

    def test_s27_90day_important_enters_top2_and_injection(self):
        old_text = self._s27_fixture()
        p = mr.HybridMemoryProvider(self.db)
        try:
            refs = p.recall("memory", limit=8)
        finally:
            p.close()
        ids = [r.memory_id for r in refs]
        self.assertIn("memory:z_promise", ids[:2], [(r.memory_id, r.score) for r in refs[:4]])
        scored = cc.recall_memories_scored(self.db, "memory", limit=5)
        texts = [t for t, _ in scored]
        self.assertIn(old_text, texts, "90 天重要记忆必须进入注入列表")
        self.assertEqual(len(texts), len(set(texts)))

    def test_mutation_recency_only_breaks_s27(self):
        self._s27_fixture()
        p = mr.SqliteMemoryProvider(self.db, weights={"rel": 0.0, "importance": 0.0, "recency": 1.0})
        try:
            refs = p.recall("memory", limit=8, mode="hybrid")
        finally:
            p.close()
        ids = [r.memory_id for r in refs]
        self.assertNotIn("memory:z_promise", ids[:2], "变异负控：只按 recency 时旧记忆应掉出前 2")

    def test_protection_keeps_important_when_truncated(self):
        old_local, _ = local_ago(days=120)
        # 词法权重完全相同但按 recency-only 排序：若没有保底，字母序靠后的 z 会被裁掉
        insert(self.db, "z_pinned", "memory 重要承诺", {"importance": 0.9, "status": "active"},
               created_at=old_local)
        for i in range(11):
            insert(self.db, "a_junk%02d" % i, "memory 碎片 %d" % i,
                   {"importance": 0.2, "status": "active"})
        p = mr.SqliteMemoryProvider(self.db, weights={"rel": 1.0, "importance": 0.0, "recency": 0.0})
        try:
            refs = p.recall("memory", limit=5, mode="hybrid")
        finally:
            p.close()
        self.assertEqual(len(refs), 5)
        self.assertIn("memory:z_pinned", [r.memory_id for r in refs],
                      "importance>=0.8 必须保 1 条不被顶部截断")

    def test_active_filter_and_body_hash_dedupe(self):
        insert(self.db, "active-a", "unique memory alpha one", {"importance": 0.5, "status": "active"})
        insert(self.db, "active-dup", "unique memory alpha one", {"importance": 0.4, "status": "active"})
        insert(self.db, "inactive-d", "unique memory alpha one", {"importance": 0.9, "status": "duplicate"})
        # 模拟遗留污染：duplicate 行也在 FTS 里
        con = mw.sqlite3.connect(self.db) if hasattr(mw, "sqlite3") else __import__("sqlite3").connect(self.db)
        con.execute("INSERT INTO livingmemory_memories_fts(content, doc_id) VALUES (?,?)",
                    ("unique memory alpha one", "inactive-d"))
        con.commit()
        con.close()
        p = mr.HybridMemoryProvider(self.db)
        try:
            refs = p.recall("unique", limit=8)
            sub = p._db.recall("unique", limit=8, mode="substring")
        finally:
            p.close()
        ids = [r.memory_id for r in refs]
        self.assertNotIn("memory:inactive-d", ids)
        self.assertEqual(len([r for r in refs if r.text == "unique memory alpha one"]), 1)
        self.assertNotIn("inactive-d", [r.memory_id for r in sub])
        self.assertEqual(len(sub), 1)

    def test_l3_invalid_created_at_uses_neutral_age_and_counts(self):
        insert(self.db, "iso-raw", "neutral memory timestamp",
               {"importance": 0.5, "status": "active"})
        con = sqlite3.connect(self.db)
        con.execute("UPDATE documents SET created_at=? WHERE doc_id='iso-raw'",
                    ("2026-12-16T02:00:00.000Z",))
        con.commit()
        con.close()
        p = mr.SqliteMemoryProvider(self.db)
        try:
            hits = {"memory:iso-raw": mr.MemoryRef("memory:iso-raw", "neutral memory timestamp",
                                                   0.4, "memory")}
            p._apply_recency_importance(hits)
            score = hits["memory:iso-raw"].score
            expected = 0.5 * 0.4 + 0.3 * 0.5 + 0.2 * math.exp(-30.0 / 30.0)
            self.assertAlmostEqual(score, expected, places=5,
                                   msg="非法时间应按 30 天中性年龄降权，而不是 age=0 拿满额 recency")
            self.assertGreaterEqual(getattr(p, "invalid_time_count", 0), 1)
        finally:
            p.close()


if __name__ == "__main__":
    unittest.main()
