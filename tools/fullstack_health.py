# -*- coding: utf-8 -*-
"""Full-stack health gate used by installer/desktop bootstrap."""
from __future__ import annotations
import json, sys, urllib.request

# 2026-12-16：聊天服务早已从退役的 8001 桩栈迁到现役鱼脑 8791（open_entry.MODULES / hub.SERVICES 同口径）。
# 这里仍探 8001 → 健康门禁恒假红。健康门禁必须与现役端口一致。
PORTS = ((8791, "/api/health"), (8002, "/"), (8003, "/"), (8005, "/"),
         (8006, "/"), (8007, "/"), (8010, "/health"), (8009, "/api/status"))

def probe(port, path):
    req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path),
                                 headers={"User-Agent": "Lysmor-HealthGate"})
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=3) as response:
        status = int(getattr(response, "status", 200) or 200)
        body = response.read(65536)
    return status, body

def main():
    services = []
    ok = True
    for port, path in PORTS:
        try:
            status, body = probe(port, path)
            good = 200 <= status < 500
            services.append({"port": port, "path": path, "ok": good, "http": status})
            if not good:
                ok = False
        except Exception as exc:  # noqa: BLE001
            services.append({"port": port, "path": path, "ok": False,
                             "error": str(exc)[:160]})
            ok = False
    try:
        status, body = probe(8009, "/api/status")
        data = json.loads(body.decode("utf-8"))
        hub = data.get("services") or []
        if len(hub) < 8 or any(not x.get("ok") for x in hub):
            ok = False
    except Exception as exc:  # noqa: BLE001
        ok = False
        status = 0
    print(json.dumps({"ok": ok, "services": services,
                      "hub_http": status}, ensure_ascii=False))
    return 0 if ok else 2

if __name__ == "__main__":
    sys.exit(main())
