# -*- coding: utf-8 -*-
"""Standalone webchat for the open-source Lysmor package.

Standalone backend. Reads the package config.json (llm key/base/model),
serves the existing webchat/static UI and streams DeepSeek chat completions.
Conversation history is stored locally under code/webchat/data/.
"""
from __future__ import annotations

import base64
import io
import json
import os
import sqlite3
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
_TOOLS = os.path.join(ROOT, "code", "tools")
if _TOOLS not in sys.path:
    sys.path.insert(0, _TOOLS)
from static_safety import StaticPathError, safe_file  # noqa: E402
STATIC = os.path.join(HERE, "static")
DATA = os.path.join(HERE, "data")
DB = os.path.join(DATA, "chat.db")
CFG_PATH = os.path.join(ROOT, "config.json")
PORT = int(os.environ.get("WEBCHAT_PORT") or 8001)
HOST = os.environ.get("WEBCHAT_HOST", "127.0.0.1")
DEFAULT_SYSTEM = "你是用户在本机的 AI 伴侣。回答自然、简短、有温度；不要提模型、接口或技术细节。"
_LOCK = threading.Lock()


def load_cfg():
    try:
        with open(CFG_PATH, encoding="utf-8-sig") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def llm_info():
    """模型只认 DSH（runtime/dsh_llm.py）。不再读 DEEPSEEK_* 环境变量与配置里的外部 base。

    拿不到 DSH 端点时返回空 key：调用方会如实报错，而不是悄悄出网到外部供应商。
    """
    cfg = load_cfg()
    try:
        import sys as _sys
        _runtime = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "runtime")
        if _runtime not in _sys.path:
            _sys.path.insert(0, _runtime)
        import dsh_llm
        return dsh_llm.key(), dsh_llm.base(), dsh_llm.model(""), cfg
    except Exception:  # noqa: BLE001
        return "", "", "", cfg


def persona_text(cfg):
    try:
        data_dir = str(cfg.get("data_dir") or "").strip()
        if data_dir:
            path = os.path.join(data_dir, "video", "config.json")
            with open(path, encoding="utf-8") as f:
                p = json.load(f).get("persona")
            if isinstance(p, str) and p.strip():
                return p.strip()
    except Exception:
        pass
    return DEFAULT_SYSTEM


def init_db():
    os.makedirs(DATA, exist_ok=True)
    con = sqlite3.connect(DB)
    try:
        con.execute("create table if not exists messages("
                    "id integer primary key autoincrement, role text, content text, ts real)")
        con.commit()
    finally:
        con.close()


def history(limit=8):
    try:
        con = sqlite3.connect("file:" + DB.replace("\\", "/") + "?mode=ro", uri=True)
        con.row_factory = sqlite3.Row
        try:
            rows = list(con.execute(
                "select role,content from messages order by id desc limit ?", (limit,)))[::-1]
            return [{"role": r["role"], "content": str(r["content"] or "")} for r in rows]
        finally:
            con.close()
    except Exception:
        return []


def save_turn(user_text, reply):
    con = sqlite3.connect(DB)
    try:
        con.execute("insert into messages(role,content,ts) values('user',?,?)", (user_text, time.time()))
        con.execute("insert into messages(role,content,ts) values('assistant',?,?)", (reply, time.time()))
        con.commit()
    finally:
        con.close()


def post_json(url, payload, key, timeout=120, stream=False):
    req = urllib.request.Request(
        url, data=json.dumps(payload, ensure_ascii=False).encode("utf-8"), method="POST",
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
    return urllib.request.urlopen(req, timeout=timeout)


def stream_reply(text, image_b64=""):
    key, base, model, cfg = llm_info()
    if not key:
        raise RuntimeError("拿不到 DSH 模型端点：请确认 dsh-lysmor-companion 插件已加载，且 runtime/fish_runtime/llm_config.json 指向本机代理")
    system = persona_text(cfg)
    msgs = [{"role": "system", "content": system}]
    msgs.extend(history())
    if image_b64:
        try:
            raw = base64.b64decode(image_b64.split(",")[-1], validate=False)
            mime = "image/png" if raw[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"
            data_url = "data:%s;base64,%s" % (mime, base64.b64encode(raw).decode())
            content = [{"type": "text", "text": text or "看看这张图"},
                       {"type": "image_url", "image_url": {"url": data_url}}]
            msgs.append({"role": "user", "content": content})
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError("图片解析失败: %s" % str(exc)[:120])
    else:
        msgs.append({"role": "user", "content": text})
    body = {"model": model, "messages": msgs, "stream": True,
            "max_tokens": 320, "temperature": 0.9, "top_p": 0.95}
    with post_json(base + "/chat/completions", body, key, stream=True) as r:
        for raw in r:
            line = raw.decode("utf-8", "replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                ev = json.loads(data)
                delta = str(ev["choices"][0].get("delta", {}).get("content") or "")
            except Exception:
                continue
            if delta:
                yield delta


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_a):
        pass

    def _send(self, code, data, ctype="application/json; charset=utf-8"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"))

    def _static(self, path):
        if path == "/":
            path = "/index.html"
        rel = path.lstrip("/")
        try:
            full = safe_file(STATIC, rel)
        except (StaticPathError, FileNotFoundError):
            return self._json(404, {"ok": False})
        ctype = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "application/javascript; charset=utf-8",
            ".json": "application/json; charset=utf-8",
            ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".webp": "image/webp", ".svg": "image/svg+xml",
        }.get(os.path.splitext(full)[1].lower(), "application/octet-stream")
        with open(full, "rb") as f:
            self._send(200, f.read(), ctype)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path == "/api/health":
            return self._json(200, {"ok": True, "mode": "standalone", "port": PORT})
        if u.path == "/api/push":
            return self._json(200, {"items": [], "last": 0})
        if u.path == "/api/system-alert":
            return self._json(200, {"active": False, "at": 0, "status": "ok", "text": ""})
        if u.path == "/api/doodles":
            return self._json(200, [])
        if u.path.startswith("/api/"):
            return self._json(404, {"ok": False})
        return self._static(u.path)

    def do_POST(self):
        if urlparse(self.path).path != "/api/send":
            return self._json(404, {"ok": False})
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n).decode("utf-8") or "{}")
        except Exception:
            return self._json(400, {"ok": False, "error": "bad json"})
        text = str(body.get("text") or "").strip()
        image_b64 = str(body.get("image_b64") or "").strip()
        if not text and not image_b64:
            return self._json(400, {"ok": False, "error": "empty text"})
        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Transfer-Encoding", "chunked")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        def push(ev):
            data = (json.dumps(ev, ensure_ascii=False) + "\n").encode("utf-8")
            self.wfile.write(("%X\r\n" % len(data)).encode() + data + b"\r\n")
            self.wfile.flush()

        acc = ""
        try:
            with _LOCK:
                for delta in stream_reply(text, image_b64):
                    acc += delta
                    push({"t": delta})
            reply = acc.strip() or "……"
            save_turn(text or "（发了一张图）", reply)
            push({"done": True, "text": reply})
        except Exception as exc:  # noqa: BLE001
            try:
                push({"error": str(exc)[:300]})
            except Exception:
                pass
        try:
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
        except Exception:
            pass


def main():
    init_db()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    print(json.dumps({"ok": True, "listen": "%s:%d" % (HOST, PORT),
                      "mode": "standalone"}, ensure_ascii=False), flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    main()
