# -*- coding: utf-8 -*-
"""M4-3：鱼脑协议握手（protocolVersion/schemaVersion）+ /api/turn 幂等 accepted/duplicate + S-31 时间往返。"""
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from helpers import ROOT, LK, make_documents_db, insert, mw  # noqa: E402

import memory_consolidate as mc  # noqa: E402


SCRIPT = r'''
import json, os, sys, threading, urllib.request
sys.path.insert(0, sys.argv[1])
import standalone_webchat as sw

srv = sw._mk_server("127.0.0.1", 0, sw.Handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

def get(path):
    with urllib.request.urlopen("http://127.0.0.1:%d%s" % (port, path), timeout=15) as r:
        return r.status, json.loads(r.read().decode("utf-8"))

def post(body, headers=None):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    h = {"Content-Type": "application/json"}
    if headers:
        h.update(headers)
    req = urllib.request.Request("http://127.0.0.1:%d/api/turn" % port, data=data, headers=h, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))

local_sql = sys.argv[2] if len(sys.argv) > 2 else ""
payload = {"user": "幂等一轮", "assistant": "收到"}
if local_sql:
    payload["created_at"] = local_sql

health = get("/api/health")
first = post(dict(payload, idempotencyKey="k-body"))
second = post(dict(payload), {"Idempotency-Key": "k-body"})
third = post({"user": "另一轮", "assistant": "好的", "turn_id": "k-turn", "created_at": local_sql or None})
fourth = post({"user": "另一轮", "assistant": "好的", "turn_id": "k-turn", "created_at": local_sql or None})
empty = post({"user": "", "assistant": ""})
lines = []
if os.path.isfile(sw.DSH_TURNS):
    with open(sw.DSH_TURNS, encoding="utf-8") as f:
        lines = [json.loads(x) for x in f if x.strip()]
srv.shutdown()
srv.server_close()
print("RESULT_JSON=" + json.dumps({
    "health": health, "first": first, "second": second, "third": third,
    "fourth": fourth, "empty": empty, "lines": lines,
}, ensure_ascii=False))
'''


def run_server(data_dir, extra_args=None):
    env = dict(os.environ)
    env["LYSMOR_DATA_DIR"] = str(data_dir)
    env["FISH_STANDALONE_PORT"] = "0"
    args = [sys.executable, "-X", "utf8", "-c", SCRIPT, str(LK)] + list(extra_args or [])
    proc = subprocess.run(args, cwd=str(ROOT), env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=90)
    out = proc.stdout + "\n" + proc.stderr
    if proc.returncode != 0:
        raise AssertionError(out)
    picked = [x for x in proc.stdout.splitlines() if x.startswith("RESULT_JSON=")]
    if not picked:
        raise AssertionError(out)
    return json.loads(picked[-1][len("RESULT_JSON="):])


class ProtocolHandshakeTests(unittest.TestCase):
    def test_health_has_protocol_and_schema_versions_and_keeps_old_fields(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            (data / "state").mkdir(parents=True)
            res = run_server(data)
            status, body = res["health"]
            self.assertEqual(status, 200, body)
            self.assertIs(body.get("ok"), True)
            self.assertEqual(body.get("mode"), "standalone")
            self.assertIn("port", body)
            self.assertEqual(body.get("protocolVersion"), 4)
            self.assertEqual(body.get("schemaVersion"), 4)
            self.assertIsInstance(body.get("protocolVersion"), int)
            self.assertIsInstance(body.get("schemaVersion"), int)
            self.assertIsInstance(body.get("ts"), int)
            # 本地/远端常量同刻：健康响应与 /api/turn 共用
            self.assertEqual(res["first"][1].get("protocolVersion"), 4)
            self.assertEqual(res["first"][1].get("schemaVersion"), 4)

    def test_turn_idempotency_header_body_turn_id_and_accepted_semantics(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            (data / "state").mkdir(parents=True)
            res = run_server(data)
            s1, b1 = res["first"]
            s2, b2 = res["second"]
            self.assertEqual(s1, 200, b1)
            self.assertEqual(s2, 200, b2)
            self.assertIs(b1.get("ok"), True)
            self.assertIs(b1.get("saved"), True)
            self.assertIs(b1.get("accepted"), True, "新写入 accepted=true: %r" % (b1,))
            self.assertFalse(b1.get("duplicate"), b1)
            self.assertIs(b2.get("ok"), True)
            self.assertIs(b2.get("duplicate"), True, "重复 key 必须 duplicate=true: %r" % (b2,))
            self.assertIs(b2.get("accepted"), False, "重复 key 不产生新写入 accepted=false: %r" % (b2,))
            # body idempotencyKey 与 Header 等价（同一 k-body 只落一条）
            s3, b3 = res["third"]
            s4, b4 = res["fourth"]
            self.assertEqual(s3, 200, b3)
            self.assertEqual(s4, 200, b4)
            self.assertIs(b3.get("accepted"), True, b3)
            self.assertIs(b4.get("duplicate"), True, b4)
            self.assertIs(b4.get("accepted"), False, b4)
            # 被拒请求 accepted=false
            se, be = res["empty"]
            self.assertEqual(se, 400, be)
            self.assertIs(be.get("ok"), False)
            self.assertIs(be.get("accepted"), False, be)
            lines = res["lines"]
            self.assertEqual(len(lines), 2, "两个不同 key 各落一条，重复 key 不增行: %r" % (lines,))
            self.assertEqual([x.get("turn_id") for x in lines], ["k-body", "k-turn"])

    def test_s31_plugin_local_created_at_roundtrip_and_iso_negative_control(self):
        iso = "2026-12-16T02:00:00.000Z"
        epoch = mw.parse_iso_utc_to_epoch(iso)
        local_sql = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(epoch))
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            (data / "state").mkdir(parents=True)
            res = run_server(data, [local_sql])
            s1, b1 = res["first"]
            self.assertEqual(s1, 200, b1)
            self.assertIs(b1.get("accepted"), True, b1)
            lines = res["lines"]
            self.assertEqual(len(lines), 2, lines)
            self.assertEqual(lines[0].get("created_at"), local_sql, "插件本地时间必须原样进 NDJSON 记录")
            turns_path = data / "state" / "dsh_turns.jsonl"
            self.assertTrue(turns_path.is_file(), turns_path)
            db = make_documents_db(Path(d) / "mem.db")
            cur = Path(d) / "cursor.json"
            out = mc.consume_dsh_turns(str(turns_path), str(cur), db)
            self.assertTrue(out.get("ok"), out)
            self.assertEqual(out.get("written"), 2, out)
            con = sqlite3.connect(db)
            rows = con.execute("SELECT created_at, metadata FROM documents").fetchall()
            con.close()
            self.assertEqual(len(rows), 2)
            for created, meta in rows:
                md = json.loads(meta)
                self.assertEqual(created, local_sql, "documents.created_at 必须是本地 YYYY-MM-DD HH:MM:SS")
                self.assertNotIn("T", created)
                self.assertLess(abs(float(md["create_time"]) - epoch), 1.0,
                                "metadata.create_time 必须是同一时刻 epoch 秒")
            self.assertTrue(mw.verify_timestamps(db)["ok"])
            self.assertTrue(mw.verify_fts(db)["ok"])
            # 负控 S-31：绕过写者把 ISO 原样写进 documents.created_at，时间守卫必须变红
            con = sqlite3.connect(db)
            con.execute("UPDATE documents SET created_at=?", (iso,))
            con.commit()
            con.close()
            guard = mw.verify_timestamps(db)
            self.assertFalse(guard["ok"], "ISO 直写 documents.created_at 必须被守卫抓到")
            self.assertTrue(any("created_at_not_local" in s for i in guard["issues"] for s in i["issues"]), guard)
            with self.assertRaises(ValueError):
                mw.parse_local_created_at(local_sql + "Z")

    def test_static_protocol_constants_shared(self):
        src = (LK / "standalone_webchat.py").read_text(encoding="utf-8")
        self.assertIn("PROTOCOL_VERSION = 4", src)
        self.assertIn("SCHEMA_VERSION = 4", src)
        self.assertIn('"protocolVersion": PROTOCOL_VERSION', src)
        self.assertIn('"schemaVersion": SCHEMA_VERSION', src)


if __name__ == "__main__":
    unittest.main()
