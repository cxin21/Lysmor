# -*- coding: utf-8 -*-
"""S-26 / S-28 / S-31 + 统一写者事务性回归。"""
from __future__ import annotations

import contextlib
import hashlib
import importlib.util
import io
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from helpers import ROOT, make_documents_db, insert, mw, local_ago  # noqa: E402

import memory_consolidate as mc  # noqa: E402


class WriterFtsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = make_documents_db(Path(self.tmp.name) / "mem.db")

    def tearDown(self):
        self.tmp.cleanup()

    def test_s26_fts_green_red_and_rebuild(self):
        for i in range(22):
            insert(self.db, "active-%02d" % i, "active memory %d 正文" % i,
                   {"importance": 0.5, "status": "active"})
        for i in range(3):
            insert(self.db, "dup-%02d" % i, "duplicate memory %d" % i,
                   {"importance": 0.5, "status": "duplicate"})
        res = mw.verify_fts(self.db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["active"], 22)
        self.assertEqual(res["fts"], 22)
        # 负控：删 1 行 FTS，检查必须变红
        con = sqlite3.connect(self.db)
        con.execute("DELETE FROM livingmemory_memories_fts WHERE doc_id = 'active-00'")
        con.commit()
        con.close()
        bad = mw.verify_fts(self.db)
        self.assertFalse(bad["ok"], bad)
        self.assertTrue(bad["missing"] or bad["errors"], bad)
        # rebuild 后恢复绿
        rebuilt = mw.rebuild_fts(self.db)
        self.assertTrue(rebuilt["ok"], rebuilt)
        self.assertEqual(rebuilt["active"], 22)
        self.assertEqual(rebuilt["fts"], 22)
        # CLI 入口也可用
        rc = mw.main(["--verify-fts", "--db", self.db, "--json"])
        self.assertEqual(rc, 0)

    def test_s26_real_db_copy_rebuild(self):
        real = ROOT / "data" / "livingmemory" / "livingmemory.db"
        if not real.is_file():
            self.skipTest("real DB not present")
        copy = Path(self.tmp.name) / "real_copy.db"
        shutil.copy2(real, copy)
        res = mw.rebuild_fts(str(copy))
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["active"], res["fts"])
        self.assertEqual(res["missing"], [])
        self.assertEqual(res["extra"], [])
        self.assertTrue(mw.verify_fts(str(copy))["ok"])
        # 副本现有行的 created_at 必须全是本地格式（历史 4 条 create_time 漂移属旧写者遗留，
        # 新写者写入的行由 test_s31_* 保证 <1s 一致）。
        tcheck = mw.verify_timestamps(str(copy))
        self.assertTrue(all("created_at_not_local" not in i["issues"] and
                            "created_at_unparseable" not in i["issues"]
                            for i in tcheck["issues"]), tcheck["issues"][:3])

    def test_s28_replay_same_turn_writes_one_row(self):
        a = mw.write({"op": "insert", "db": self.db,
                      "row": {"doc_id": "turn-a", "text": "同一轮的记忆", "metadata": {"status": "active"}},
                      "runId": "turn-123", "textSha": mw.text_sha("同一轮的记忆")})
        b = mw.write({"op": "insert", "db": self.db,
                      "row": {"doc_id": "turn-b-different-docid", "text": "同一轮的记忆",
                              "metadata": {"status": "active"}},
                      "runId": "turn-123", "textSha": mw.text_sha("同一轮的记忆")})
        self.assertEqual(a["action"], "inserted")
        self.assertEqual(b["action"], "duplicate")
        con = sqlite3.connect(self.db)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM documents").fetchone()[0], 1)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM livingmemory_memories_fts").fetchone()[0], 1)
        con.close()

    def test_update_status_and_importance_sync_fts(self):
        r = insert(self.db, "d1", "会变化的记忆", {"importance": 0.4, "status": "active"})
        self.assertEqual(r["action"], "inserted")
        self.assertTrue(mw.verify_fts(self.db)["ok"])
        mw.write({"op": "update", "db": self.db,
                  "row": {"doc_id": "d1", "metadata_patch": {"status": "duplicate"}}})
        res = mw.verify_fts(self.db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["active"], 0)
        self.assertEqual(res["fts"], 0)
        mw.write({"op": "update", "db": self.db,
                  "row": {"doc_id": "d1", "metadata_patch": {"status": "active", "importance": 0.95}}})
        res = mw.verify_fts(self.db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["fts"], 1)
        con = sqlite3.connect(self.db)
        md = json.loads(con.execute("SELECT metadata FROM documents WHERE doc_id='d1'").fetchone()[0])
        con.close()
        self.assertAlmostEqual(float(md["importance"]), 0.95, places=5)

    def test_memory_correct_update_and_insert_sync_fts(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "memory_correct_mod", str(ROOT / "runtime" / "fish_runtime" / "tools" / "memory_correct.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        old_db = mod.DB
        try:
            mod.DB = self.db
            insert(self.db, "old-1", "我记错了旧内容", {"importance": 0.8, "status": "active"})
            con = sqlite3.connect(self.db)
            old_id = con.execute("SELECT id FROM documents WHERE doc_id='old-1'").fetchone()[0]
            con.close()
            out = mod.apply_fix(old_id, "这是纠正后的新内容", why="test")
            self.assertTrue(out["ok"], out)
            self.assertTrue(mw.verify_fts(self.db)["ok"])
            con = sqlite3.connect(self.db)
            statuses = dict(con.execute(
                "SELECT doc_id, json_extract(metadata,'$.status') FROM documents").fetchall())
            con.close()
            self.assertEqual(statuses.get("old-1"), "archived")
            self.assertEqual(statuses.get(out["new_id"]), "active")
            self.assertEqual(mw.verify_fts(self.db)["fts"], 1)
        finally:
            mod.DB = old_db

    def test_persona_guard_dedupe_and_migrate_meta_sync_fts(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "persona_guard_mod", str(ROOT / "code" / "tools" / "persona_guard.py"))
        pg = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(pg)
        same_time, _ = local_ago(days=0)
        for did in ("g1", "g2"):
            insert(self.db, did, "同一天重复正文", {"importance": 0.5, "status": "active", "source": "x"},
                   created_at=same_time)
        con = sqlite3.connect(self.db)
        docs = pg.load_docs(con)
        pg.dedupe(con, docs, False)
        con.close()
        res = mw.verify_fts(self.db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["active"], 1)
        self.assertEqual(res["fts"], 1)

        spec2 = importlib.util.spec_from_file_location(
            "migrate_mod", str(ROOT / "code" / "tools" / "migrate_memory_meta.py"))
        mig = importlib.util.module_from_spec(spec2)
        spec2.loader.exec_module(mig)
        out = mig.migrate(self.db)
        self.assertTrue(out["ok"], out)
        self.assertGreaterEqual(out["changed"], 1)
        self.assertTrue(mw.verify_fts(self.db)["ok"])
        con = sqlite3.connect(self.db)
        md = json.loads(con.execute("SELECT metadata FROM documents LIMIT 1").fetchone()[0])
        con.close()
        self.assertEqual(md.get("tier"), "M2")
        self.assertIn("run_id", md)

    def test_fts_write_failure_rolls_back_documents(self):
        db = str(Path(self.tmp.name) / "broken_fts.db")
        con = sqlite3.connect(db)
        con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE,"
                    " text TEXT, metadata TEXT, created_at TEXT)")
        # 普通表 + CHECK 约束模拟 FTS 写入失败（documents 插入先执行）
        con.execute("CREATE TABLE livingmemory_memories_fts(content TEXT, doc_id TEXT,"
                    " CHECK(length(content) < 5))")
        con.commit()
        con.close()
        with self.assertRaises(sqlite3.DatabaseError):
            mw.write({"op": "insert", "db": db,
                      "row": {"doc_id": "boom", "text": "这条正文太长会触发 FTS 失败",
                              "metadata": {"status": "active"}}})
        con = sqlite3.connect(db)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM documents").fetchone()[0], 0)
        con.close()

    def test_memory_ledger_verify_reports_duplicate_body_hash(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "memory_ledger_mod", str(ROOT / "code" / "tools" / "memory_ledger.py"))
        led = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(led)
        old = (led.DB, led.LEDGER, led.SUPPLEMENT)
        try:
            led.DB = self.db
            led.LEDGER = os.path.join(self.tmp.name, "ledger.json")
            led.SUPPLEMENT = os.path.join(self.tmp.name, "supplement.json")
            insert(self.db, "same-1", "同一正文", {"importance": 0.5, "status": "active"},
                   run_id="turn-1")
            insert(self.db, "same-2", "同一正文", {"importance": 0.5, "status": "active"},
                   run_id="turn-2")
            self.assertEqual(led.cmd_init(force=True), 0)
            self.assertTrue(mw.verify_fts(self.db)["ok"])
            self.assertEqual(led.cmd_verify(), 1, "账本必须对同正文不同 turn 报重复 hash")
            self.assertEqual(led.cmd_verify.__name__, "cmd_verify")
        finally:
            led.DB, led.LEDGER, led.SUPPLEMENT = old

    def test_s31_iso_is_converted_and_raw_iso_fails_guard(self):
        iso = "2026-12-16T02:00:00.000Z"
        r = mw.write({"op": "insert", "db": self.db,
                      "row": {"doc_id": "iso-1", "text": "补投的记忆", "metadata": {"status": "active"},
                              "created_at": iso},
                      "runId": "turn-iso", "textSha": mw.text_sha("补投的记忆")})
        epoch = mw.parse_iso_utc_to_epoch(iso)
        expected_local = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(epoch))
        self.assertEqual(r["created_at"], expected_local)
        con = sqlite3.connect(self.db)
        created, meta = con.execute(
            "SELECT created_at, metadata FROM documents WHERE doc_id='iso-1'").fetchone()
        con.close()
        md = json.loads(meta)
        self.assertEqual(created, expected_local)
        self.assertLess(abs(float(md["create_time"]) - epoch), 1.0)
        self.assertNotIn("T", created)
        self.assertTrue(mw.verify_timestamps(self.db)["ok"])
        # 负控：绕过写者把 ISO 直写 created_at，时间守卫必须变红
        insert(self.db, "bad-1", "坏时间", {"status": "active"})
        con = sqlite3.connect(self.db)
        con.execute("UPDATE documents SET created_at=? WHERE doc_id='bad-1'", (iso,))
        con.commit()
        con.close()
        guard = mw.verify_timestamps(self.db)
        self.assertFalse(guard["ok"])
        ids = {i["id"] for i in guard["issues"]}
        con = sqlite3.connect(self.db)
        bad_id = con.execute("SELECT id FROM documents WHERE doc_id='bad-1'").fetchone()[0]
        con.close()
        self.assertIn(bad_id, ids)
        with self.assertRaises(ValueError):
            mw.parse_local_created_at(iso)

    def test_s28_s31_consolidate_dsh_replay_and_time(self):
        turns = os.path.join(self.tmp.name, "dsh_turns.jsonl")
        cursor = os.path.join(self.tmp.name, "cursor.json")
        iso = "2026-12-16T02:00:00.000Z"
        rec = {"user": "今天有点累", "assistant": "那早点歇着", "at": 1.0,
               "created_at": iso, "turn_id": "turn-xyz", "idempotencyKey": "turn-xyz"}
        with open(turns, "w", encoding="utf-8") as f:
            f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        r1 = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r1.get("ok"), r1)
        self.assertEqual(r1.get("written"), 1)
        # 模拟重放：清掉游标再消费同一轮
        os.remove(cursor)
        r2 = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r2.get("ok"), r2)
        self.assertEqual(r2.get("written"), 0)
        con = sqlite3.connect(self.db)
        rows = con.execute("SELECT text, created_at, metadata FROM documents").fetchall()
        con.close()
        self.assertEqual(len(rows), 1, "同 turn 重放只应落一条")
        epoch = mw.parse_iso_utc_to_epoch(iso)
        expected = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(epoch))
        self.assertEqual(rows[0][1], expected)
        md = json.loads(rows[0][2])
        self.assertLess(abs(float(md["create_time"]) - epoch), 1.0)
        self.assertTrue(mw.verify_fts(self.db)["ok"])
        self.assertTrue(mw.verify_timestamps(self.db)["ok"])

    def test_h1_default_db_path_and_cli_reads_real_db(self):
        real = (ROOT / "data" / "livingmemory" / "livingmemory.db").resolve()
        old_env = os.environ.pop("LYSMOR_DATA_DIR", None)
        try:
            self.assertEqual(Path(mw._default_db()).resolve(), real)
            if not real.is_file():
                self.skipTest("real DB not present")
            before = hashlib.sha256(real.read_bytes()).hexdigest()
            cwd = os.getcwd()
            buf = io.StringIO()
            try:
                os.chdir(self.tmp.name)
                with contextlib.redirect_stdout(buf):
                    rc = mw.main(["--verify-fts", "--json"])
            finally:
                os.chdir(cwd)
            self.assertNotEqual(rc, 2, buf.getvalue())
            self.assertIn(rc, (0, 1), buf.getvalue())
            data = json.loads(buf.getvalue())
            self.assertIn("active", data)
            self.assertIn("fts", data)
            self.assertEqual(hashlib.sha256(real.read_bytes()).hexdigest(), before,
                             "只读校验不得改动真实库")
        finally:
            if old_env is not None:
                os.environ["LYSMOR_DATA_DIR"] = old_env

    def test_h2_update_only_writes_explicit_fields_and_rhythm_preserves_metadata(self):
        insert(self.db, "d-meta", "元数据测试正文",
               {"importance": 0.5, "status": "active", "custom_key": "keep"})
        con = sqlite3.connect(self.db)
        md_raw = json.loads(con.execute(
            "SELECT metadata FROM documents WHERE doc_id='d-meta'").fetchone()[0])
        md_raw.pop("run_id", None)
        md_raw.pop("text_sha", None)
        con.execute("UPDATE documents SET metadata=? WHERE doc_id='d-meta'",
                    (json.dumps(md_raw, ensure_ascii=False),))
        con.commit()
        before = json.loads(con.execute(
            "SELECT metadata FROM documents WHERE doc_id='d-meta'").fetchone()[0])
        con.close()
        mw.write({"op": "update", "db": self.db,
                  "row": {"doc_id": "d-meta", "metadata_patch": {"importance": 0.4}}})
        con = sqlite3.connect(self.db)
        after = json.loads(con.execute(
            "SELECT metadata FROM documents WHERE doc_id='d-meta'").fetchone()[0])
        con.close()
        expected = dict(before)
        expected["importance"] = 0.4
        self.assertEqual(after, expected,
                         "update 只写显式传入的字段，不得自动追加 run_id/text_sha")
        # 显式审计参数仍应写入
        mw.write({"op": "update", "db": self.db,
                  "row": {"doc_id": "d-meta", "metadata_patch": {"importance": 0.45}},
                  "runId": "audit-run", "textSha": "audit-sha"})
        con = sqlite3.connect(self.db)
        audited = json.loads(con.execute(
            "SELECT metadata FROM documents WHERE doc_id='d-meta'").fetchone()[0])
        con.close()
        self.assertEqual(audited.get("run_id"), "audit-run")
        self.assertEqual(audited.get("text_sha"), "audit-sha")

        # 整段 metadata 替换也必须原样写入，不自动补任何键（含 create_time）
        insert(self.db, "d-strict", "严格元数据测试", {"importance": 0.5, "status": "active"})
        exact = {"status": "active", "custom_only": "x"}
        mw.write({"op": "update", "db": self.db,
                  "row": {"doc_id": "d-strict", "metadata": exact}})
        con = sqlite3.connect(self.db)
        got = json.loads(con.execute(
            "SELECT metadata FROM documents WHERE doc_id='d-strict'").fetchone()[0])
        con.close()
        self.assertEqual(got, exact)

        # rhythm.apply 衰减：metadata 除 importance 外所有键必须完全相等
        spec = importlib.util.spec_from_file_location(
            "rhythm_mod", str(ROOT / "code" / "memoryrhythm" / "rhythm.py"))
        rh = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(rh)
        rh.DB = self.db
        rh.BACKUP_DIR = os.path.join(self.tmp.name, "rhythm_backups")
        rh.SAFETY_BACKUP = os.path.join(rh.BACKUP_DIR, "before_rhythm_decay.db")
        rh.HOME = os.path.join(self.tmp.name, "rhythm_home")
        rh.STATE = os.path.join(rh.HOME, "state.json")
        rh.AUDIT = os.path.join(rh.HOME, "decay_audit.jsonl")
        insert(self.db, "d-rhythm", "衰减测试正文",
               {"importance": 0.5, "status": "active", "run_id": "orig-run",
                "text_sha": "orig-sha", "custom_key": "v",
                "mood_snapshot": {"valence": 0.1}})
        insert(self.db, "d-rhythm2", "衰减测试正文二",
               {"importance": 0.5, "status": "active", "custom_key": "v2"})
        con = sqlite3.connect(self.db)
        rid, before_created, before_raw = con.execute(
            "SELECT id, created_at, metadata FROM documents WHERE doc_id='d-rhythm'").fetchone()
        rid2, before_created2, before_raw2 = con.execute(
            "SELECT id, created_at, metadata FROM documents WHERE doc_id='d-rhythm2'").fetchone()
        con.close()
        before_md = json.loads(before_raw)
        before_md2 = json.loads(before_raw2)
        rh.apply([
            {"id": rid, "importance": 0.5, "new": 0.49, "age": 2.0,
             "rate": 0.01, "phase": "有点模糊", "summary": "摘要"},
            {"id": rid2, "importance": 0.5, "new": 0.47, "age": 2.0,
             "rate": 0.01, "phase": "有点模糊", "summary": "摘要二"},
        ], {})
        con = sqlite3.connect(self.db)
        after_created, after_raw = con.execute(
            "SELECT created_at, metadata FROM documents WHERE id=?", (rid,)).fetchone()
        after_created2, after_raw2 = con.execute(
            "SELECT created_at, metadata FROM documents WHERE id=?", (rid2,)).fetchone()
        con.close()
        after_md = json.loads(after_raw)
        after_md2 = json.loads(after_raw2)
        expected_md = dict(before_md)
        expected_md["importance"] = 0.49
        self.assertEqual(after_md, expected_md,
                         "rhythm.apply 除 importance 外不得改动 metadata（含 run_id/text_sha）")
        self.assertEqual(after_created, before_created)
        expected_md2 = dict(before_md2)
        expected_md2["importance"] = 0.47
        self.assertEqual(after_md2, expected_md2,
                         "rhythm.apply 不得给原本没有 run_id/text_sha 的行补写审计键")
        self.assertEqual(after_created2, before_created2)
        self.assertTrue(mw.verify_fts(self.db)["ok"])

    def test_m1_bad_created_at_falls_back_and_advances_cursor(self):
        turns = os.path.join(self.tmp.name, "dsh_turns_bad.jsonl")
        cursor = os.path.join(self.tmp.name, "cursor_bad.json")
        iso = "2026-12-16T02:00:00.000Z"
        recs = [
            {"user": "第一句", "assistant": "第一答", "created_at": iso},
            {"user": "坏时间记录", "assistant": "坏时间回答", "created_at": "garbage",
             "at": 1700000000.0},
            {"user": "第三句", "assistant": "第三答", "created_at": iso},
        ]
        with open(turns, "w", encoding="utf-8") as f:
            for rec in recs:
                f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        r = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r.get("ok"), r)
        self.assertEqual(r.get("written"), 3, r)
        self.assertGreaterEqual(r.get("warnings", 0), 1, r)
        self.assertTrue(os.path.isfile(cursor))
        with open(cursor, encoding="utf-8") as f:
            self.assertEqual(json.load(f).get("line"), 3)
        con = sqlite3.connect(self.db)
        row = con.execute(
            "SELECT created_at, metadata FROM documents WHERE text LIKE '%坏时间记录%'").fetchone()
        con.close()
        self.assertIsNotNone(row)
        expected_local = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(1700000000.0))
        self.assertEqual(row[0], expected_local)
        md = json.loads(row[1])
        self.assertLess(abs(float(md["create_time"]) - 1700000000.0), 1.0)
        self.assertTrue(mw.verify_fts(self.db)["ok"])
        self.assertTrue(mw.verify_timestamps(self.db)["ok"])

    def test_m2_missing_fts_table_backfills_existing_active_rows(self):
        db = make_documents_db(Path(self.tmp.name) / "legacy_no_fts.db", with_fts=False)
        local, ts = local_ago(seconds=5)
        con = sqlite3.connect(db)
        for i in range(3):
            con.execute(
                "INSERT INTO documents(doc_id, text, metadata, created_at) VALUES (?,?,?,?)",
                ("old-%d" % i, "旧库记忆正文 %d" % i,
                 json.dumps({"importance": 0.5, "status": "active", "create_time": ts}),
                 local))
        con.commit()
        con.close()
        mw.write({"op": "update", "db": db,
                  "row": {"doc_id": "old-1", "metadata_patch": {"importance": 0.6}}})
        res = mw.verify_fts(db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["active"], 3, res)
        self.assertEqual(res["fts"], 3, res)

    def test_l2_empty_text_active_rows_do_not_block_verify(self):
        insert(self.db, "empty-1", "", {"importance": 0.5, "status": "active"})
        res = mw.verify_fts(self.db)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["fts"], 0, res)
        rebuilt = mw.rebuild_fts(self.db)
        self.assertTrue(rebuilt["ok"], rebuilt)
        insert(self.db, "normal-1", "正常正文", {"importance": 0.5, "status": "active"})
        res2 = mw.verify_fts(self.db)
        self.assertTrue(res2["ok"], res2)
        self.assertEqual(res2["active"], 1, res2)
        self.assertEqual(res2["fts"], 1, res2)

    def test_l4_caller_connection_fts_failure_rolls_back_on_rollback(self):
        con = sqlite3.connect(self.db)
        def _auth(action, arg1, arg2, dbname, source):
            if action == sqlite3.SQLITE_INSERT and arg1 == "livingmemory_memories_fts":
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        con.set_authorizer(_auth)
        with self.assertRaises(sqlite3.DatabaseError):
            mw.write({"op": "insert",
                      "row": {"doc_id": "caller-boom", "text": "回滚测试正文",
                              "metadata": {"status": "active"}}, "con": con})
        con.rollback()
        con.set_authorizer(None)
        self.assertEqual(con.execute("SELECT COUNT(*) FROM documents").fetchone()[0], 0)
        self.assertEqual(
            con.execute("SELECT COUNT(*) FROM livingmemory_memories_fts").fetchone()[0], 0)
        con.close()


if __name__ == "__main__":
    unittest.main()
