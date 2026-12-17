# -*- coding: utf-8 -*-
"""她的手 · 参考服务（services/hands）

这是一个最小可运行的参考实现，演示 Hub/视频陪玩侧期望的手部服务接口。
它不会注入键鼠、不会读取游戏内存，只提供只读状态和一个明确拒绝的 /do 占位。

接口：
  GET  /health          -> {"ok": true}
  GET  /running?exe=... -> {"running": false}
  GET  /api/state       -> {"ok": true, "hands": [...]}
  POST /do              -> 501（参考实现不执行真实操作）
  GET  /                -> 简单状态页

用法：
  python server.py [--port 8010]
"""
from __future__ import annotations

import argparse
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 8010
STATE = {
    "hands": [
        {"side": "left", "state": "idle", "note": "参考服务；接入真实输入后替换"},
        {"side": "right", "state": "idle", "note": "参考服务；接入真实输入后替换"},
    ],
    "updated": time.time(),
}
LOCK = threading.Lock()


def state_payload() -> dict:
    with LOCK:
        return {"ok": True, "hands": [dict(h) for h in STATE["hands"]],
                "updated": STATE["updated"]}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):  # noqa: N802
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            return self._json({"ok": True})
        if parsed.path == "/running":
            # 参考实现不占游戏进程；真实实现可在这里检查目标 exe。
            return self._json({"running": False})
        if parsed.path == "/api/state":
            return self._json(state_payload())
        if parsed.path in ("/", "/index.html"):
            return self._html()
        return self._json({"ok": False, "error": "not found"}, 404)

    def do_POST(self):  # noqa: N802
        if urlparse(self.path).path == "/do":
            length = int(self.headers.get("Content-Length") or 0)
            if length:
                self.rfile.read(length)
            return self._json({
                "ok": False,
                "error": "reference_only",
                "detail": "参考服务不执行真实键鼠操作；请在你的实现中接入并自行负责权限/风控。",
            }, 501)
        return self._json({"ok": False, "error": "not found"}, 404)

    def _html(self):
        body = ("""<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>她的手 · 参考服务</title>
<style>body{margin:0;background:#0b0d11;color:#e9e2d6;font:15px/1.8 "Segoe UI","Microsoft YaHei",sans-serif}
main{max-width:760px;margin:0 auto;padding:56px 24px}h1{font:600 30px/1.3 Georgia,serif;color:#e9c88a}
p{color:rgba(233,226,214,.62)}code{color:#e9c88a}.card{margin-top:16px;padding:18px;border:1px solid rgba(233,200,138,.2);border-radius:12px}
</style><main><h1>她的手</h1><p>这是 <code>services/hands</code> 的最小参考服务，默认端口 <code>8010</code>。</p>
<div class="card">它只提供 <code>/health</code>、<code>/running</code>、<code>/api/state</code> 和只读状态页；<code>POST /do</code> 会明确拒绝，不执行任何真实操作。</div>
<p>接入真实输入/陪玩时，请在你的实现里替换状态来源，并对权限、游戏条款和反作弊风险自行负责。</p></main></html>""").encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)


class _NoHijackServer(ThreadingHTTPServer):
    """Windows 上 SO_REUSEADDR 允许抢占已监听端口（后启动者接管流量）。
    实测：真实现占用 8010 时，本参考服务仍能绑定成功——那就是「静默抢占」。
    所以在 Windows 关掉地址复用；POSIX 保持默认（TIME_WAIT 快速重启）。"""
    allow_reuse_address = (os.name != "nt")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=PORT)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    try:
        srv = _NoHijackServer((args.host, args.port), Handler)
    except OSError as exc:
        # D-21：端口被占用时以前只抛 traceback，被后台包装器吞掉就成了「静默失败」。
        # 现在明确说明「这是参考服务，真实现是 code/lab/hands」，并给出换端口办法。
        raise SystemExit(
            "她的手（参考服务）启动失败：%s:%d 已被占用（%s）。\n"
            "  如果你要的是能真正操作键盘鼠标的手：那是 code/lab/hands/hands_server.py，"
            "由 scripts/services.ps1 拉起。\n"
            "  这份是参考实现，仅供接入示例；换端口：python server.py --port 8011"
            % (args.host, args.port, exc)
        )
    print("她的手（参考服务）: http://%s:%d/" % (args.host, args.port), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
