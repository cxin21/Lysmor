# -*- coding: utf-8 -*-
"""全功能接口检查：把「她的 9 个服务 + 关键接口」一次实测，输出 PASS/DOWN/FAIL。

为什么需要（2026-12-16）：
  以前「所有功能都好吗」靠人肉 curl，一轮十几条命令、还容易漏。
  这里把每个面板渲染所依赖的接口写成清单，一条命令给出结论。

判据（不猜）：
  PASS  状态码等于 expect（默认 200）
  DOWN  连不上（服务没起）——**不等于功能坏了**，要单独看待
  FAIL  连上了但状态码不符

退出码：0=全部 PASS；1=有 FAIL；2=有 DOWN（无法判定完整性）。
输出只用 ASCII，避免 Windows 控制台 GBK 乱码。
"""
from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request

#: (服务名, 端口, 路径, 期望状态码)
CHECKS = (
    # 面板根（能被浏览器打开）
    ("gallery", 8002, "/", 200),
    ("video", 8003, "/", 200),
    ("lifeviz", 8005, "/", 200),
    ("brainviz", 8006, "/", 200),
    ("houseviz", 8007, "/", 200),
    ("hub", 8009, "/", 200),
    ("fish", 8791, "/", 200),
    # hands 根一直是 404（既有行为，不是回归）
    ("hands", 8010, "/", 404),
    # 面板依赖的数据接口
    ("video", 8003, "/api/companion/state", 200),
    ("video", 8003, "/api/companion/status", 200),
    ("video", 8003, "/api/her-notes", 200),
    ("video", 8003, "/api/history", 200),
    ("video", 8003, "/api/camera_source", 200),
    # 这两个是 POST-only 路由（add_post）；GET 必须 405，不是坏
    ("video", 8003, "/api/look", 405),
    ("video", 8003, "/api/live2d_arch", 405),
    ("lifeviz", 8005, "/api/state", 200),
    ("brainviz", 8006, "/api/graph", 200),
    ("brainviz", 8006, "/api/stats", 200),
    ("brainviz", 8006, "/api/recent", 200),
    ("brainviz", 8006, "/api/decay", 200),
    ("houseviz", 8007, "/api/house", 200),
    ("hub", 8009, "/api/ping", 200),
    ("hub", 8009, "/api/life", 200),
    ("hub", 8009, "/api/permissions", 200),
    ("hub", 8009, "/api/ops", 200),
    ("fish", 8791, "/api/health", 200),
    ("fish", 8791, "/api/system-alert", 200),
    ("fish", 8791, "/api/proactive-status", 200),
    ("fish", 8791, "/api/field-audit", 200),
    ("fish", 8791, "/api/today-summary", 200),
)


def probe(port, path, expect, timeout=4.0):
    url = "http://127.0.0.1:%d%s" % (port, path)
    try:
        with urllib.request.urlopen(url, timeout=timeout) as r:
            body = r.read(200)
            code = r.status
    except urllib.error.HTTPError as exc:
        code = exc.code
        body = b""
    except Exception:  # noqa: BLE001
        return "DOWN", None, ""
    verdict = "PASS" if code == expect else "FAIL"
    snippet = body.decode("utf-8", "replace").replace("\n", " ")[:60]
    return verdict, code, snippet


def main(quiet=False):
    out = (lambda *a, **k: None) if quiet else print
    rows = []
    fails = 0
    downs = 0
    for name, port, path, expect in CHECKS:
        verdict, code, snippet = probe(port, path, expect)
        if verdict == "FAIL":
            fails += 1
        elif verdict == "DOWN":
            downs += 1
        rows.append((name, port, path, expect, code, verdict, snippet))
    out("%-9s %-5s %-26s %-6s %-6s %s" % ("service", "port", "path", "want", "got", "verdict"))
    for name, port, path, expect, code, verdict, _ in rows:
        out("%-9s %-5d %-26s %-6d %-6s %s" % (name, port, path, expect, code or "-", verdict))
    out("")
    total = len(rows)
    passed = total - fails - downs
    out("summary: %d checks, %d PASS, %d FAIL, %d DOWN" % (total, passed, fails, downs))
    if fails:
        out("VERDICT: FAIL")
        return 1
    if downs:
        out("VERDICT: INCOMPLETE (some services down, cannot judge)")
        return 2
    out("VERDICT: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())