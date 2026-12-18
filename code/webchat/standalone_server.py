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


_NEUTRAL_OWNER = {
    "text": "你", "direct": None, "direct_certainty": "none", "neutral": True,
    "intro": None, "intro_certainty": "none", "relation": None,
    "relation_kind": None, "relation_certainty": "none", "source": "none",
}


def _social_lifekernel():
    lk = os.path.join(ROOT, "runtime", "fish_runtime", "lifekernel")
    if lk not in sys.path:
        sys.path.insert(0, lk)
    return lk


def _social_data_root():
    """社交账本 data_root：LYSMOR_DATA_DIR / FISH_DATA_ROOT 优先，默认仓库 data。"""
    try:
        _social_lifekernel()
        from social import resolve_data_root
        return resolve_data_root(None)
    except Exception:
        env = os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT")
        if env:
            return os.path.abspath(os.path.expanduser(env))
        return os.path.join(ROOT, "data")


def _self_only_persona(text, seed_text=""):
    raw = str(text or "").strip()
    if not raw:
        return ""
    try:
        _social_lifekernel()
        from social.seed_defaults import parse_seed_social_facts, sanitize_self_persona_text
        facts = parse_seed_social_facts({
            "identity_text": "\n".join(x for x in (str(seed_text or ""), raw) if x.strip()),
        })
        return str(sanitize_self_persona_text(raw, facts) or "").strip()
    except Exception:
        return raw


def _render_owner_block(resolved):
    """从 resolve_owner 的确定度渲染称呼/关系块（确认 / 认识 / 中性）。"""
    if not isinstance(resolved, dict):
        resolved = {}
    certainty = str(resolved.get("direct_certainty") or "none")
    text_val = resolved.get("text")
    neutral = (bool(resolved.get("neutral")) or certainty == "none"
               or not isinstance(text_val, str) or not text_val.strip())
    direct = "你" if neutral else text_val.strip()
    relation = resolved.get("relation")
    relation = relation.strip() if isinstance(relation, str) and relation.strip() else None
    relation_cert = str(resolved.get("relation_certainty") or "none")
    intro = resolved.get("intro")
    intro = intro.strip() if isinstance(intro, str) and intro.strip() else None
    intro_cert = str(resolved.get("intro_certainty") or "none")
    lines = ["【称呼与关系（来自社交账本，优先级最高）】"]
    if neutral:
        lines.append("你现在没有确定的称呼约定：直接称呼用户时用「你」，提到用户时用「对方」；不要自己猜名字，也不要用没有确认过的亲属称呼。")
    elif certainty == "confirmed":
        lines.append("你现在对用户的称呼是「%s」，这是已经确认的约定；所有称呼都用「%s」，不要自己猜或换成别的。" % (direct, direct))
    else:
        lines.append("你现在平时会叫用户「%s」——这只是你自己目前的叫法（尚未确认），不是确定事实，不能当成正式称呼；如果对方纠正就按对方说的来，不确定时直接用「你」。" % direct)
    if relation_cert == "confirmed" and relation:
        lines.append("你和用户的关系已经确认：%s。" % relation)
    elif relation_cert == "learned":
        lines.append("你对你们的关系有自己的认识和感受；这只是你自己的认识，尚未确认，不要当成确定事实或正式关系来说。")
    else:
        lines.append("你和用户是什么关系目前没有确定信息，不要自己下结论或编造关系。")
    # resolver 已按当前有效名称集合与关系确定性校验 intro；这里不再用
    # direct 子串二次过滤，否则正式名（formal_name）介绍会被误丢。
    if intro and intro_cert == "confirmed":
        lines.append("向别人介绍时可以说：「%s」。" % intro)
    return "\n".join(lines)


def _owner_block(data_root):
    try:
        _social_lifekernel()
        from social import resolve_owner
        resolved = resolve_owner(data_root)
    except Exception:
        resolved = dict(_NEUTRAL_OWNER)
    try:
        return _render_owner_block(resolved)
    except Exception:
        return _render_owner_block(dict(_NEUTRAL_OWNER))


def persona_text(cfg):
    """self-only 自我人格 + 社交账本解析出的称呼/关系块；无快照时降级为中性「你」。"""
    cfg = cfg if isinstance(cfg, dict) else {}
    data_root = _social_data_root()
    raw_persona = ""
    raw_identity = ""
    config_paths = []
    data_dir = str(cfg.get("data_dir") or "").strip()
    if data_dir:
        config_paths.append(os.path.join(data_dir, "video", "config.json"))
    config_paths.append(os.path.join(data_root, "video", "config.json"))
    for path in config_paths:
        try:
            with open(path, encoding="utf-8-sig") as f:
                d = json.load(f)
            if isinstance(d, dict):
                raw_persona = str(d.get("persona") or "")
                raw_identity = str(d.get("identity_raw") or "")
                if raw_persona.strip() or raw_identity.strip():
                    break
        except Exception:
            continue
    seed_text = "\n".join(x for x in (raw_identity, raw_persona) if x.strip())
    base = raw_persona.strip() or raw_identity.strip()
    if not base:
        try:
            with open(os.path.join(data_root, "state", "persona", "identity.txt"),
                      encoding="utf-8-sig") as f:
                base = f.read().strip()
        except Exception:
            base = ""
    base = _self_only_persona(base, seed_text) if base else ""
    if not base.strip():
        base = DEFAULT_SYSTEM
    return base.strip() + "\n\n" + _owner_block(data_root)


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
