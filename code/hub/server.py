# -*- coding: utf-8 -*-
"""TA · 统一入口（Hub）

一个图标 / 一个地址，把所有功能收进来：
  /            统一的壳（聊天 / 视频 / 状态 / 画廊）
  /api/status  服务健康 + 她的状态 + 记忆条数
  /api/art     画廊列表
  /artimg      画廊图片（只读）

保护：
  · 本机免口令；局域网要 ?t=口令（存在 hub/key.txt）
  · 只读她的状态和记忆，不写、不改
  · 聊天/视频仍然走各自原来的服务，Hub 不碰它们的逻辑
"""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import sqlite3
import time

import aiohttp
from aiohttp import web
import os as _os_h
import sys as _sys_h
_TOOLS_H = _os_h.path.join(_os_h.path.dirname(_os_h.path.dirname(_os_h.path.abspath(__file__))), "tools")
if _TOOLS_H not in _sys_h.path:
    _sys_h.path.insert(0, _TOOLS_H)
from jsonio import read_json   # 2026-12-16：显式关闭句柄

HERE = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(HERE, "static")
KEY_PATH = os.environ.get("LYSMOR_HUB_KEY") or os.path.join(HERE, "key.txt")
PORT = 8009
PORT = int(os.environ.get("LYSMOR_HUB_PORT") or PORT)
RUNTIME_HEALTH_URL = os.environ.get("LYSMOR_RUNTIME_HEALTH") or "http://127.0.0.1:8898/health"
RUNTIME_CONTROL_URL = os.environ.get("LYSMOR_RUNTIME_CONTROL") or "http://127.0.0.1:8898"

DATA_DIR = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "data")
STATE = os.path.join(DATA_DIR, "state", "mood_state.json")
LIFE_STATE = os.path.join(DATA_DIR, "lifekernel", "state", "life_state.json")
MEMDB = os.path.join(DATA_DIR, "livingmemory", "livingmemory.db")
GALLERY = os.path.join(DATA_DIR, "art", "gallery")
WEBCHAT_KEY = os.path.join(DATA_DIR, "webchat", "key.txt")
VIDEO_GATE = os.path.join(DATA_DIR, "gate_token.txt")
CAMERA_SOURCE = os.path.join(DATA_DIR, "state", "camera_source.json")

SERVICES = [
    # 2026-11-29：状态卡只列了 7 项且不完整；补全 configure.py 默认端口里的全部服务，
    # 否则记忆星图 / 大平层 / 扫码页 在 Hub 里永远看不到，用户以为「没接进来」。
    # 2026-12-16（D-22 连带）：聊天早就搬到现役鱼脑 8791 了（code/webchat/server.py 桩栈退役），
    # 这里还探 8001，于是 Hub 上「聊天」永远显示离线 —— 她明明能说话，状态卡说她不在。
    ("聊天", 8791), ("画廊", 8002), ("视频", 8003), ("生命面板", 8005),
    ("记忆星图", 8006), ("大平层", 8007), ("Hub", 8009),
    ("她的手", 8010),
]

COOKIE = "companion_hub"


def load_key() -> str:
    try:
        with open(KEY_PATH, encoding="utf-8") as f:
            k = f.read().strip()
            if k:
                return k
    except OSError:
        pass
    k = secrets.token_urlsafe(24)
    with open(KEY_PATH, "w", encoding="utf-8") as f:
        f.write(k)
    return k


KEY = load_key()


def read_text(path: str) -> str:
    try:
        with open(path, encoding="utf-8") as f:
            return f.read().strip()
    except OSError:
        return ""


def _local(request: web.Request) -> bool:
    # 2026-11-29 安全修复：Host 头可被伪造，不能拿来判断「本机」；只看真实 TCP 对端。
    remote = request.remote or ""
    if remote.startswith("::ffff:"):
        remote = remote[7:]
    return remote in ("127.0.0.1", "::1")


def _valid_token(token: str) -> bool:
    """Hub 口令和配置里的 gate_token 都算数：两套口令历史上并存，统一兼容。"""
    if not token:
        return False
    return token == KEY or token == read_text(VIDEO_GATE)


def allowed(request: web.Request) -> bool:
    if _local(request):
        return True
    return (_valid_token(request.query.get("t") or "")
            or _valid_token(request.cookies.get(COOKIE) or "")
            or _valid_token(request.headers.get("X-Hub") or ""))


def _write_guard(request: web.Request):
    """写接口防护：强制 JSON + 同源 Origin（防本机网页 CSRF）。None=放行。"""
    ctype = (request.content_type or "").split(";")[0].strip().lower()
    if ctype != "application/json":
        return web.json_response({"ok": False, "error": "json required"}, status=415)
    origin = request.headers.get("Origin") or ""
    if origin:
        from urllib.parse import urlsplit
        try:
            host = urlsplit(origin).netloc.lower()
        except ValueError:
            host = ""
        if host not in {request.host.lower(), "127.0.0.1:8009", "localhost:8009"}:
            return web.json_response({"ok": False, "error": "bad origin"}, status=403)
    return None


async def gate_middleware(app, handler):
    async def wrapper(request):
        if request.path.startswith("/static/") or request.path in (
                "/manifest.webmanifest", "/sw.js", "/icon.png", "/api/ping"):
            return await handler(request)
        token = request.query.get("t") or ""
        if not allowed(request):
            return web.Response(status=403, text="口令不对。用带 ?t= 的地址打开。",
                                content_type="text/plain")
        resp = await handler(request)
        # 口令打开一次后下发 HttpOnly cookie：后续 fetch/iframe/PWA 不再丢口令。
        if token and _valid_token(token) and not request.cookies.get(COOKIE):
            try:
                resp.set_cookie(COOKIE, KEY, max_age=30 * 24 * 3600,
                                httponly=True, samesite="Strict", path="/")
            except Exception:  # noqa: BLE001
                pass
        return resp
    return wrapper


def port_ok(port: int, timeout: float = 0.4) -> bool:
    import socket
    s = socket.socket()
    s.settimeout(timeout)
    try:
        s.connect(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def her_state() -> dict:
    try:
        d = read_json(STATE)
    except Exception:
        d = {}
    if not isinstance(d, dict) or not d:
        try:
            d = read_json(LIFE_STATE)
        except Exception:
            return {}
    out = {}
    for k in ("emotion_level", "energy", "hunger", "thirst", "asleep", "sleep_kind",
              "adenosine", "cortisol", "valence", "happiness", "sadness",
              "lymph_edema", "lymph_tenderness", "lymph_flow", "lymph_capacity",
              "sick_cause", "sick_recovery", "cycle_phase", "cycle_day",
              "activity", "activity_note", "last_update"):
        v = d.get(k)
        if isinstance(v, float):
            v = round(v, 3)
        out[k] = v
    return out


def self_ctx() -> dict:
    try:
        with open(os.path.join(DATA_DIR, "state", "self.json"), encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def mem_count() -> dict:
    try:
        con = sqlite3.connect("file:%s?mode=ro" % MEMDB, uri=True)
        n = con.execute("select count(*) from documents").fetchone()[0]
        last = con.execute("select max(created_at) from documents").fetchone()[0]
        con.close()
        return {"documents": n, "last": last}
    except Exception:
        return {"documents": None, "last": None}


def _ink_ok(path, pencil=True):
    try:
        from PIL import Image
        im = Image.open(path).convert("L")
        w, h = im.size
        if w > 2000 and h > 1000:
            return False
        if w < 120 or h < 60:
            return False
        hist = im.histogram()
        total = float(w * h)
        if pencil:
            ratio = sum(hist[:90]) / total
            if not (0.0004 <= ratio <= 0.15):
                return False
            px = im.load()
            by, bx = max(2, h // 50), max(2, w // 50)
            edge = 0
            for y in range(by):
                for x in range(0, w, 3):
                    if px[x, y] < 90:
                        edge += 1
            for x in range(0, w, 3):
                for y in range(h - by, h):
                    if px[x, y] < 90:
                        edge += 1
            for x in range(bx):
                for y in range(0, h, 3):
                    if px[x, y] < 90:
                        edge += 1
            for x in range(w - bx, w):
                for y in range(0, h, 3):
                    if px[x, y] < 90:
                        edge += 1
            return edge < 4
        ratio = (total - sum(hist[236:])) / total
        return 0.004 <= ratio <= 0.85
    except Exception:
        return False


def art_list() -> list:
    try:
        names = [n for n in os.listdir(GALLERY) if n.lower().endswith((".jpg", ".png"))]
    except OSError:
        return []
    doodles = sorted([n for n in names if n.startswith("doodle_")], reverse=True)
    sketches = sorted([n for n in names if n.startswith("sketch_")], reverse=True)
    arts = sorted([n for n in names if not n.startswith(("doodle_", "sketch_"))], reverse=True)

    def ts(n):
        return "".join(c for c in n if c.isdigit())[:14]

    out, used = [], set()
    for d in doodles:
        if not _ink_ok(os.path.join(GALLERY, d)):
            continue
        t = ts(d)
        color = ""
        for sk in sketches:
            if sk in used:
                continue
            if ts(sk) >= t:
                used.add(sk)
                color = sk if _ink_ok(os.path.join(GALLERY, sk), pencil=False) else ""
                break
        out.append({"time": t, "doodle": d, "sketch": color, "kind": "doodle"})
    for a in arts[:40]:
        out.append({"time": ts(a), "doodle": a, "sketch": "", "kind": "art"})
    out.sort(key=lambda x: x["time"], reverse=True)
    return out[:60]


async def api_ping(request):
    return web.json_response({"ok": True, "ts": int(time.time())})


RUNTIME_PAGE = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lysmor Runtime</title>
<style>
body{margin:0;background:#0b1117;color:#dceeee;font-family:system-ui,"Microsoft YaHei",sans-serif}
main{max-width:760px;margin:8vh auto;padding:0 22px}
h1{font-size:22px;color:#f3d9a8;letter-spacing:.06em}
.muted{color:#8fa4a8;font-size:13px}
.card{margin-top:18px;padding:18px;border:1px solid #24414a;border-radius:10px;background:#101a21}
.row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid #1c3038}
.row:first-child{border-top:0}
.ok{color:#8fe3c0}.bad{color:#ff9b9b}.name{font-weight:600}
pre{margin-top:14px;white-space:pre-wrap;word-break:break-all;color:#9ab4b8;font-size:12px}
</style></head><body><main>
<h1>LYSMOR · RUNTIME</h1>
<p class="muted">本地鱼鱼运行时状态。数据只在本机。</p>
<div class="card" id="root">读取中…</div>
<div style="margin-top:14px;display:flex;gap:10px;flex-wrap:wrap">
  <button onclick="ctrl('start')">启动</button>
  <button onclick="ctrl('restart')">重启</button>
  <button onclick="ctrl('stop')">停止</button>
</div>
<pre id="raw"></pre>
<script>
async function tick(){
  var root=document.getElementById('root');
  try{
    var r=await fetch('/api/status',{cache:'no-store'});
    var st=await r.json();
    var rt=st.runtime||{};
    var svc=rt.services||[];
    var h='<div class="row"><span class="name">Runtime</span><span class="'+(rt.ok?'ok':'bad')+'">'+(rt.ok?'健康':'不可用')+'</span></div>';
    h+='<div class="row"><span>模式</span><span>'+(rt.mode||'-')+'</span></div>';
    svc.forEach(function(s){
      h+='<div class="row"><span>'+s.name+' · '+s.port+'</span><span class="'+(s.health?'ok':'bad')+'">'+(s.health?'在线':'离线')+' · restarts '+(s.restarts||0)+'</span></div>';
    });
    if(!svc.length) h+='<div class="row"><span>服务</span><span class="bad">未配置</span></div>';
    root.innerHTML=h;
    document.getElementById('raw').textContent='';
  }catch(e){
    root.innerHTML='<div class="row"><span class="name">Runtime</span><span class="bad">读取失败</span></div>';
  }
}
async function ctrl(action){
  var raw=document.getElementById('raw');
  raw.textContent='执行 '+action+' …';
  try{
    var r=await fetch('/api/runtime/'+action,{method:'POST'});
    var j=await r.json();
    raw.textContent=JSON.stringify(j,null,1).slice(0,1800);
    setTimeout(tick,800);
  }catch(e){ raw.textContent='控制失败: '+e; }
}
tick(); setInterval(tick,3000);
</script></main></body></html>"""


async def runtime_page(request):
    return web.Response(text=RUNTIME_PAGE, content_type="text/html")


# ---------------- 权限边界页（hub index.html:1086/:1952 引用的 /permissions，此前无路由恒 404） ----------------
# 每一项的「当前状态」都是真实探测结果（端口连通/证书文件存在/目录可写），不是占位文案；
# 未部署/未开放的能力如实写「未开放/离线」，不冒充已开放。
PERMISSIONS_PAGE = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lysmor · 权限边界</title>
<style>
body{margin:0;background:#0b1117;color:#dceeee;font-family:system-ui,"Microsoft YaHei",sans-serif}
main{max-width:760px;margin:6vh auto;padding:0 22px}
h1{font-size:21px;color:#f3d9a8;letter-spacing:.06em}
.muted{color:#8fa4a8;font-size:13px}
.card{margin-top:18px;padding:6px 18px;border:1px solid #24414a;border-radius:10px;background:#101a21}
.row{display:flex;justify-content:space-between;gap:14px;padding:12px 0;border-top:1px solid #1c3038;align-items:baseline}
.row:first-child{border-top:0}
.name{font-weight:600}
.scope{color:#8fa4a8;font-size:12.5px;max-width:440px;line-height:1.55}
.ok{color:#8fe3c0}.bad{color:#ff9b9b}.warn{color:#f3d9a8}
</style></head><body><main>
<h1>她的权限边界</h1>
<p class="muted">只读观察、开放范围与立即收回。每项状态都是本机实时探测结果（非缓存、非占位）。</p>
<div class="card" id="root">读取中…</div>
</main>
<script>
function esc(s){return String(s==null?'':s).replace(/[&<>"]/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]})}
async function tick(){
  var root=document.getElementById('root');
  try{
    var r=await fetch('/api/permissions',{cache:'no-store'});
    var j=await r.json();
    if(!j.ok||!Array.isArray(j.items)) throw new Error('bad payload');
    var h='';
    j.items.forEach(function(it){
      var cls=it.level==='open'?'ok':(it.level==='closed'?'bad':'warn');
      var label=it.level==='open'?'开放':(it.level==='closed'?'未开放':'受限');
      h+='<div class="row"><span class="name">'+esc(it.name)+'</span>'
        +'<span class="'+cls+'">'+label+(it.status?' · '+esc(it.status):'')+'</span></div>'
        +'<div class="row"><span class="scope">'+esc(it.scope)+'</span>'
        +'<span class="scope">'+esc(it.source||'')+'</span></div>';
    });
    root.innerHTML=h;
  }catch(e){
    root.innerHTML='<div class="row"><span class="name">权限清单</span><span class="bad">读取失败：'+esc(e)+'</span></div>';
  }
}
tick(); setInterval(tick,5000);
</script></body></html>"""


async def _perm_probe_json(url: str, timeout: float = 1.5):
    try:
        to = aiohttp.ClientTimeout(total=timeout)
        async with aiohttp.ClientSession(timeout=to) as sess:
            async with sess.get(url) as r:
                return r.status, await r.json(content_type=None)
    except Exception:
        return None, None


async def api_permissions(request):
    """权限边界清单：每项 status 都来自当次真实探测（端口/HTTP/文件系统）。"""

    def file_exists(p):
        return os.path.isfile(p)

    fish_st, fish = await _perm_probe_json("http://127.0.0.1:8791/api/health")
    hands_ok = await asyncio.to_thread(port_ok, 8010)
    video_ok = await asyncio.to_thread(port_ok, 8003)
    tls_crt = os.path.join(DATA_DIR, "tls", "server.crt")
    tls_key = os.path.join(DATA_DIR, "tls", "server.key")
    tls_ok = await asyncio.to_thread(lambda: file_exists(tls_crt) and file_exists(tls_key))
    gal_ok = await asyncio.to_thread(port_ok, 8002)
    rt_st, rt = await _perm_probe_json(RUNTIME_HEALTH_URL, timeout=1.0)

    async def _http_ok(url):
        try:
            to = aiohttp.ClientTimeout(total=1.5)
            async with aiohttp.ClientSession(timeout=to) as sess:
                async with sess.get(url) as r:
                    return r.status < 500
        except Exception:
            return False

    hands_write_open = False  # hands_server.py 参考版 /do 恒 501：写操作未开放，如实标注
    items = [
        {
            "name": "只读观察（鱼脑）",
            "level": "open" if fish_st == 200 else "closed",
            "status": ("standalone · 在线" if (fish_st == 200 and fish and fish.get("mode") == "standalone")
                       else ("在线" if fish_st else "离线（8791 未响应）")),
            "scope": "今日对话轮次、主动消息状态、屏幕笔记、记忆查询——全部 GET 只读；她不能替你写文件、发消息。",
            "source": "GET 127.0.0.1:8791/api/health",
        },
        {
            "name": "她的手（桌面操作）",
            "level": "open" if (hands_ok and hands_write_open) else ("closed" if not hands_ok else "warn"),
            "status": ("服务在线 · 写操作未开放" if hands_ok else "离线（8010 未响应）"),
            "scope": "当前参考版 /do 恒 501：只提供 hand/actions/running/volume 只读接口，不执行真实鼠标键盘写操作。",
            "source": "TCP 127.0.0.1:8010",
        },
        {
            "name": "视频通话（摄像头/麦克风）",
            "level": "open" if (video_ok and tls_ok) else ("warn" if video_ok else "closed"),
            "status": ("8003 在线 · 浏览器内授权后使用" if (video_ok and tls_ok)
                       else ("8003 在线 · 手机端 HTTPS 证书缺失（8004 受限）" if video_ok
                             else "离线（8003 未响应）")),
            "scope": "摄像头与麦克风只在浏览器/手机端页面内经系统授权使用；服务端不落盘音视频。",
            "source": "TCP 127.0.0.1:8003 + data/tls/server.crt|key（" + ("存在" if tls_ok else "缺失") + "）",
        },
        {
            "name": "画作与画廊",
            "level": "open" if gal_ok else "closed",
            "status": "在线 · 仅写本机画廊目录" if gal_ok else "离线（8002 未响应）",
            "scope": "生图产物只写入本机 code/art/gallery（与 process/ 过程帧）；不上传、不外发。",
            "source": "TCP 127.0.0.1:8002",
        },
        {
            "name": "运行时控制（启停）",
            "level": "open" if rt_st == 200 else "closed",
            "status": ("在线" if rt_st == 200 else "未部署（8898 无服务）"),
            "scope": "服务的启动/重启/停止控制。当前仓库未附带 8898 运行时控制服务，/runtime 页按钮不可用。",
            "source": "GET 127.0.0.1:8898/health",
        },
    ]
    return web.json_response({"ok": True, "items": items, "now": int(time.time())})


async def permissions_page(request):
    return web.Response(text=PERMISSIONS_PAGE, content_type="text/html", charset="utf-8")


async def runtime_health():
    try:
        timeout = aiohttp.ClientTimeout(total=2)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.get(RUNTIME_HEALTH_URL) as resp:
                if resp.status != 200:
                    return {"ok": False, "status": resp.status}
                data = await resp.json(content_type=None)
                return data if isinstance(data, dict) else {"ok": False, "bad": "non-object"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:160]}


async def runtime_control(request):
    action = str(request.match_info.get("action") or "")
    if action not in ("start", "stop", "restart"):
        return web.json_response({"ok": False, "error": "bad_action"}, status=400)
    try:
        timeout = aiohttp.ClientTimeout(total=15)
        async with aiohttp.ClientSession(timeout=timeout) as session:
            async with session.post(RUNTIME_CONTROL_URL.rstrip("/") + "/" + action) as resp:
                data = await resp.json(content_type=None)
                return web.json_response(data, status=resp.status)
    except Exception as exc:
        return web.json_response({"ok": False, "error": str(exc)[:200]}, status=502)


async def api_status(request):
    # 端口逐个 connect 最坏能串行阻塞数秒；并发探测，别把整个 Hub 卡住。
    oks = await asyncio.gather(*[asyncio.to_thread(port_ok, p) for _, p in SERVICES])
    services = [{"name": n, "port": p, "ok": bool(ok)}
                for (n, p), ok in zip(SERVICES, oks)]
    runtime = await runtime_health()
    art_n = await asyncio.to_thread(lambda: len(art_list()))
    return web.json_response({
        "ok": True,
        "services": services,
        "runtime": runtime,
        "her": her_state(),
        "memory": mem_count(),
        "self": self_ctx(),
        "art": art_n,
        "now": int(time.time()),
    })


OPS_LOG = os.path.join(DATA_DIR, "logs", "ops_events.jsonl")


async def api_ops(request):
    import datetime
    today = datetime.date.today().isoformat()
    rows = []
    try:
        with open(OPS_LOG, encoding="utf-8", errors="replace") as f:
            for line in f.readlines()[-4000:]:
                try:
                    ev = json.loads(line)
                except Exception:
                    continue
                ts = float(ev.get("ts") or 0)
                if datetime.date.fromtimestamp(ts).isoformat() == today:
                    rows.append(ev)
    except OSError:
        pass
    n = len(rows)
    avg = lambda k: round(sum(float(r.get(k) or 0) for r in rows) / n, 1) if n else 0
    by_src = {}
    for r in rows:
        by_src[r.get("src") or "?"] = by_src.get(r.get("src") or "?", 0) + 1
    return web.json_response({
        "ok": True, "turns": n,
        "avg_latency_ms": avg("latency_ms"),
        "avg_selected": avg("selected"),
        "avg_chars": avg("chars"),
        "by_src": by_src,
        "memory": mem_count(),
        "recent": rows[-10:][::-1],
    })


async def api_art(request):
    return web.json_response({"ok": True, "items": art_list()})


def _camera_source() -> str:
    try:
        with open(CAMERA_SOURCE, encoding="utf-8") as f:
            s = str(json.load(f).get("source") or "pc").lower()
            return "pico" if s == "pico" else "pc"
    except Exception:
        return "pc"


async def api_camera_source(request):
    """带TA出门：全局切换她的视觉入口。"""
    if request.method == "GET":
        return web.json_response({"ok": True, "source": _camera_source()})
    deny = _write_guard(request)
    if deny is not None:
        return deny
    try:
        body = await request.json()
    except Exception:
        body = {}
    source = "pico" if bool(body.get("on")) or str(body.get("source") or "").lower() == "pico" else "pc"
    os.makedirs(os.path.dirname(CAMERA_SOURCE), exist_ok=True)
    tmp = CAMERA_SOURCE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"source": source, "updated": int(time.time())}, f, ensure_ascii=False)
    os.replace(tmp, CAMERA_SOURCE)
    return web.json_response({"ok": True, "source": source})


async def artimg(request):
    name = os.path.basename(request.query.get("name") or "")
    full = os.path.normpath(os.path.join(GALLERY, name))
    if not full.startswith(os.path.normpath(GALLERY) + os.sep) or not os.path.isfile(full):
        return web.Response(status=404)
    ctype = "image/png" if name.lower().endswith(".png") else "image/jpeg"
    with open(full, "rb") as f:
        return web.Response(body=f.read(), content_type=ctype,
                            headers={"Cache-Control": "max-age=3600"})


async def manifest_dynamic(request):
    """PWA 清单：start_url 不再带口令（清单免鉴权可读，带 token 等于泄露）。"""
    data = {
        "name": "TA",
        "short_name": "TA",
        "description": "TA的家：聊天 / 视频通话 / 状态 / 画廊 / 控制台",
        "start_url": "/",
        "scope": "/",
        "display": "standalone",
        "orientation": "any",
        "background_color": "#070d18",
        "theme_color": "#070d18",
        "icons": [
            {"src": "/icon.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
            {"src": "/icon.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
    }
    resp = web.json_response(data, content_type="application/manifest+json")
    resp.headers["Cache-Control"] = "no-store"
    return resp


async def index(request):
    html = open(os.path.join(STATIC, "index.html"), encoding="utf-8").read()
    # 把口令注入 iframe 地址（页面本身已经过 gate）
    chat_key = read_text(WEBCHAT_KEY)
    video_key = read_text(VIDEO_GATE)
    html = html.replace("__CHAT_TOK__", chat_key).replace("__VIDEO_TOK__", video_key)
    return web.Response(text=html, content_type="text/html")


async def api_ui_command(request):
    # v5 桌面 UI 兼容：开源包没有自主 UI 指令文件时返回空指令，不伪造动作。
    return web.json_response({"command": None})


async def manifest_file(request):
    return web.FileResponse(os.path.join(STATIC, "manifest.webmanifest"))


async def static_file(request):
    name = os.path.basename(request.path)
    full = os.path.join(STATIC, name)
    if not os.path.isfile(full):
        return web.Response(status=404)
    ext = os.path.splitext(full)[1].lower()
    ctype = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
             ".css": "text/css; charset=utf-8", ".png": "image/png",
             ".svg": "image/svg+xml", ".ico": "image/x-icon",
             ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
             ".webmanifest": "application/manifest+json"}.get(ext, "application/octet-stream")
    with open(full, "rb") as f:
        return web.Response(body=f.read(), headers={"Content-Type": ctype})


# ---------------- 她 · 此刻（生命+脑内整合页）的只读代理 ----------------
async def _proxy_json(url, timeout=10):
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=timeout)) as sess:
            async with sess.get(url) as r:
                return web.Response(body=await r.read(),
                                    headers={"Content-Type": "application/json; charset=utf-8"})
    except Exception:
        return web.Response(status=502, text="{}",
                            headers={"Content-Type": "application/json"})


async def she_page(request):
    return web.Response(
        text=open(os.path.join(STATIC, "she.html"), encoding="utf-8").read(),
        content_type="text/html", charset="utf-8")



async def api_she(request):
    return await _proxy_json("http://127.0.0.1:8003/api/she-state?t=" + read_text(VIDEO_GATE))


async def api_life_state(request):
    """lifeviz 页用的原始接口（与 /api/life 同源）"""
    return await _proxy_json("http://127.0.0.1:8005/api/state")


async def api_life(request):
    return await _proxy_json("http://127.0.0.1:8005/api/state")




# ---------------- 脑内（直接搬运 brainviz 页面） ----------------
BRAIN_STATIC = os.path.join(STATIC, "brain")


# 2026-12-16 D-19 连带：/lvb/{name} 与 static/lvb/ 已删除。
# 那 13 个 js 是 lifeviz 可视化的旧副本（12 个与 code/lifeviz/static/ 逐字节相同，
# app.js 是 lifeviz 自己的另一版），lifeviz 页面直接从自己的根加载 /pulse.js 等，
# 仓内无任何页面引用 /lvb/ —— 留着只会两套副本各自漂移。被 git 跟踪，可恢复。


async def brain_page(request):
    return await brain_static(request)


async def brain_static(request):
    name = os.path.basename(request.path)
    if name in ("", "brain"):
        name = "index.html"
    full = os.path.join(BRAIN_STATIC, name)
    if not os.path.isfile(full):
        return web.Response(status=404)
    ext = os.path.splitext(full)[1].lower()
    ctype = {".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8",
             ".css": "text/css; charset=utf-8", ".png": "image/png"}.get(ext, "application/octet-stream")
    with open(full, "rb") as f:
        body = f.read()
    return web.Response(body=body, headers={"Content-Type": ctype, "Cache-Control": "no-store"})


async def api_graph(request):
    return await _proxy_json("http://127.0.0.1:8006/api/graph", timeout=25)


async def api_bstats(request):
    return await _proxy_json("http://127.0.0.1:8006/api/stats")


async def api_brecent(request):
    return await _proxy_json("http://127.0.0.1:8006/api/recent?n=12")


async def api_bdecay(request):
    return await _proxy_json("http://127.0.0.1:8006/api/decay")


async def api_bnode(request):
    return await _proxy_json("http://127.0.0.1:8006/api/node?id=" + str(request.query.get("id", "0")))


async def api_bsearch(request):
    return await _proxy_json("http://127.0.0.1:8006/api/search?q=" + str(request.query.get("q", "")))


def build_app():
    app = web.Application(middlewares=[gate_middleware])
    app.router.add_get("/", index)
    app.router.add_get("/api/ui/command", api_ui_command)
    app.router.add_get("/manifest.webmanifest", manifest_file)
    app.router.add_get("/she", she_page)
    app.router.add_get("/brain/", brain_page)
    app.router.add_get("/brain/{name}", brain_static)
    app.router.add_get("/api/graph", api_graph)
    app.router.add_get("/api/stats", api_bstats)
    app.router.add_get("/api/recent", api_brecent)
    app.router.add_get("/api/decay", api_bdecay)
    app.router.add_get("/api/node", api_bnode)
    app.router.add_get("/api/search", api_bsearch)
    app.router.add_get("/api/ping", api_ping)
    app.router.add_get("/api/status", api_status)
    app.router.add_get("/runtime", runtime_page)
    app.router.add_get("/permissions", permissions_page)
    app.router.add_get("/api/permissions", api_permissions)
    # 有消费者：本文件的 runtime 页内联 JS（fetch('/api/runtime/'+action)，按钮 start/restart/stop）。
    app.router.add_post("/api/runtime/{action}", runtime_control)
    app.router.add_get("/api/art", api_art)
    app.router.add_get("/api/camera_source", api_camera_source)
    app.router.add_post("/api/camera_source", api_camera_source)
    app.router.add_get("/api/ops", api_ops)
    app.router.add_get("/api/she", api_she)
    app.router.add_get("/api/life", api_life)
    app.router.add_get("/api/state", api_life_state)
    # 2026-12-16 D-19：/api/brain-stats|recent|graph|node 已删除（与 /api/stats|recent|graph|node 重复代理，
    # 脑内页面 code/hub/static/brain/app.js 用的是后者；全仓 0 调用方）。
    app.router.add_get("/artimg", artimg)
    app.router.add_get("/manifest.webmanifest", manifest_dynamic)
    app.router.add_get("/sw.js", static_file)
    app.router.add_get("/icon.png", static_file)
    app.router.add_get("/static/{name}", static_file)
    return app


def main():
    try:
        import sys
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    print("TA Hub：http://127.0.0.1:%d/?t=%s" % (PORT, KEY), flush=True)
    web.run_app(build_app(), host="0.0.0.0", port=PORT, print=None)


if __name__ == "__main__":
    main()
