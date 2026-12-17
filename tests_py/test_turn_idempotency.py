# -*- coding: utf-8 -*-
"""M5：/api/turn 幂等并发串行化 + 状态持久化失败可见告警。"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from helpers import ROOT, LK  # noqa: E402


SCRIPT = r'''
import io, json, logging, os, sys, threading, time, urllib.request
sys.path.insert(0, sys.argv[1])
import standalone_webchat as sw

_orig_record = sw._record_dsh_turn
def _slow_record(*a, **kw):
    time.sleep(0.25)
    return _orig_record(*a, **kw)
sw._record_dsh_turn = _slow_record

srv = sw._mk_server("127.0.0.1", 0, sw.Handler)
port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()

def post(key, user="并发的一轮"):
    body = {"user": user, "assistant": "收到", "created_at": "2026-12-16T02:00:00.000Z"}
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        "http://127.0.0.1:%d/api/turn" % port, data=data,
        headers={"Content-Type": "application/json", "Idempotency-Key": key},
        method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return r.status, json.loads(r.read().decode("utf-8"))
    except Exception as exc:
        return 0, {"error": str(exc)}

barrier = threading.Barrier(2)
results = []
def worker():
    barrier.wait()
    results.append(post("turn-concurrent-same-key"))
threads = [threading.Thread(target=worker) for _ in range(2)]
for t in threads:
    t.start()
for t in threads:
    t.join()

sw._record_dsh_turn = _orig_record
lines = []
if os.path.isfile(sw.DSH_TURNS):
    with open(sw.DSH_TURNS, encoding="utf-8") as f:
        lines = [json.loads(x) for x in f if x.strip()]

# 模拟状态文件持久化失败（os.replace 抛 OSError）
stream = io.StringIO()
handler = logging.StreamHandler(stream)
sw.LOG.addHandler(handler)
sw.LOG.setLevel(logging.WARNING)
real_replace = sw.os.replace
def bad_replace(src, dst):
    if os.path.abspath(str(dst)) == os.path.abspath(sw._TURN_IDS_FILE):
        raise OSError("simulated disk full")
    return real_replace(src, dst)
sw.os.replace = bad_replace
try:
    status_err, resp_err = post("turn-persist-fail", user="写记录失败的一轮")
    status_again, resp_again = post("turn-persist-fail", user="写记录失败的一轮")
finally:
    sw.os.replace = real_replace

srv.shutdown()
srv.server_close()
print("RESULT_JSON=" + json.dumps({
    "concurrency": results, "lines": len(lines),
    "status_err": status_err, "resp_err": resp_err,
    "status_again": status_again, "resp_again": resp_again,
    "log": stream.getvalue(),
}, ensure_ascii=False))
'''


class TurnIdempotencyTests(unittest.TestCase):
    def test_m5_concurrent_same_key_one_row_and_oserror_visible_warning(self):
        with tempfile.TemporaryDirectory() as d:
            data = Path(d) / "data"
            (data / "state").mkdir(parents=True)
            env = dict(os.environ)
            env["LYSMOR_DATA_DIR"] = str(data)
            env["FISH_STANDALONE_PORT"] = "0"
            proc = subprocess.run(
                [sys.executable, "-X", "utf8", "-c", SCRIPT, str(LK)],
                cwd=str(ROOT), env=env, capture_output=True, text=True,
                encoding="utf-8", errors="replace", timeout=90)
            out = proc.stdout + "\n" + proc.stderr
            self.assertEqual(proc.returncode, 0, out)
            line = [x for x in proc.stdout.splitlines() if x.startswith("RESULT_JSON=")]
            self.assertTrue(line, out)
            res = json.loads(line[-1][len("RESULT_JSON="):])
            self.assertEqual(res["lines"], 1,
                             "同 key 两线程并发只能落 1 条: %r" % (res,))
            self.assertEqual(len(res["concurrency"]), 2, res)
            for status, body in res["concurrency"]:
                self.assertEqual(status, 200, res)
                self.assertTrue(body.get("ok"), res)
            dups = sum(1 for _, b in res["concurrency"] if b.get("duplicate"))
            self.assertEqual(dups, 1, "一个成功一个 duplicate: %r" % (res,))
            self.assertEqual(res["status_err"], 200, res)
            self.assertTrue(res["resp_err"].get("saved"), res)
            self.assertTrue(
                res["resp_err"].get("idempotency_degraded") or res["resp_err"].get("warning"),
                "持久化失败必须在响应里可见告警/降级: %r" % (res["resp_err"],))
            self.assertTrue(res["log"].strip(), "持久化失败必须记 warning 日志")
            self.assertTrue(res["resp_again"].get("duplicate"), res)


if __name__ == "__main__":
    unittest.main()
