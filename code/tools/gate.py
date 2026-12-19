"""TA各个页面共用的访问口令。

规则很简单：
  - 本机（127.0.0.1 / ::1）随便看，不用口令——但回环不是免死金牌：
    浏览器请求（带 Origin / Sec-Fetch-Site）必须来自回环主机，且 Host 必须是回环主机
    （防 DNS rebinding）；跨站/跨源 Origin、Origin: null 一律 403
  - 局域网里必须带口令：`?t=口令`，或者之前种下的 cookie；带浏览器来源头时同样要做同源/同主机校验
  - 口令只存在本机文件里，扫到的链接不带口令就是 403
  - /api/state 只对回环主机 Origin 回显 Access-Control-Allow-Origin（见 cors_origin_for）

所有页面共用同一个口令，文件在数据目录的 gate_token.txt。
路径优先级：
  1. LYSMOR_GATE_TOKEN_FILE（显式指定）
  2. LYSMOR_DATA_DIR/gate_token.txt
  3. 仓库 data/gate_token.txt
"""
import os
import secrets
from urllib.parse import parse_qs, urlparse, urlsplit

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DATA_DIR = os.path.join(REPO_ROOT, "data")
COOKIE_NAME = "companion_gate"
LOCAL_ADDRS = ("127.0.0.1", "::1")
LOOPBACK_HOSTNAMES = frozenset(("127.0.0.1", "localhost", "::1"))
# same-origin：同源；same-site：同主机不同端口（如本机 8003 视频页读 8005）；none：地址栏/用户发起
TRUSTED_FETCH_SITES = frozenset(("same-origin", "same-site", "none"))

DENY_HTML = (
    "<!doctype html><meta charset='utf-8'>"
    "<body style='font-family:sans-serif;background:#0f1720;color:#e8f1f8;"
    "padding:60px;text-align:center'>"
    "<h2>需要访问口令</h2>"
    "<p style='color:#8fa6b8'>这些页面只给你的电脑和手机看。<br>"
    "口令在本机数据目录的 <code>gate_token.txt</code>，"
    "地址后面加 <code>?t=口令</code> 就行。</p>"
)


def get_token_path() -> str:
    """Resolve the token file without writing to a hardcoded personal path."""
    explicit = (os.environ.get("LYSMOR_GATE_TOKEN_FILE") or "").strip()
    if explicit:
        return os.path.abspath(os.path.expanduser(explicit))
    data_dir = (os.environ.get("LYSMOR_DATA_DIR") or "").strip()
    if not data_dir:
        data_dir = DEFAULT_DATA_DIR
    return os.path.join(os.path.abspath(os.path.expanduser(data_dir)), "gate_token.txt")


TOKEN_PATH = get_token_path()


def get_token(path: str | None = None):
    token_path = os.path.abspath(path or get_token_path())
    try:
        with open(token_path, encoding="utf-8-sig") as f:
            token = f.read().strip().lstrip("\ufeff")
        if token:
            return token
    except OSError:
        pass
    token = secrets.token_urlsafe(16)
    try:
        os.makedirs(os.path.dirname(token_path), exist_ok=True)
        with open(token_path, "w", encoding="utf-8") as f:
            f.write(token + "\n")
    except OSError:
        pass
    return token


TOKEN = get_token()


def _header(handler, name):
    """大小写无关地读请求头；缺失返回空串。"""
    headers = getattr(handler, "headers", None)
    if not headers:
        return ""
    try:
        value = headers.get(name)
    except Exception:
        value = None
    if value is None:
        try:
            items = headers.items()
        except Exception:
            items = []
        for key, candidate in items:
            if str(key).lower() == name.lower():
                value = candidate
                break
    return str(value or "").strip()


def _authority_hostname(authority):
    """从 Host 头（可带端口）或 URL 取规范化主机名；非法返回空串。"""
    raw = str(authority or "").strip()
    if not raw:
        return ""
    try:
        parsed = urlsplit(raw if "://" in raw else "//" + raw)
        # Host 里不该有凭据/路径/查询（"evil@127.0.0.1" 之类一律按非法处理）
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            return ""
        if parsed.path not in ("", "/"):
            return ""
        host = parsed.hostname or ""
    except ValueError:
        return ""
    return host.strip().rstrip(".").lower()


def is_loopback_hostname(hostname):
    return str(hostname or "").strip().rstrip(".").lower() in LOOPBACK_HOSTNAMES


def _origin_hostname(origin):
    """解析浏览器 Origin；null / 非 http(s) / 带路径参数凭据等非规范值一律返回空串。"""
    raw = str(origin or "").strip()
    if not raw or raw.lower() == "null":
        return ""
    try:
        parsed = urlsplit(raw)
        if parsed.scheme.lower() not in ("http", "https"):
            return ""
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            return ""
        if parsed.path:  # Origin 语法没有路径（含末尾斜杠也视为非规范值）
            return ""
        _ = parsed.port  # 端口非法会抛 ValueError
        host = parsed.hostname or ""
    except ValueError:
        return ""
    return host.strip().rstrip(".").lower()


def is_loopback_origin(origin):
    """Origin 是否是本机回环主机（http/https，主机为 127.0.0.1/localhost/::1）。"""
    return is_loopback_hostname(_origin_hostname(origin))


def cors_origin_for(handler):
    """只回显回环主机 Origin；无 Origin / 非回环 / null 一律不返回 CORS 允许头。"""
    origin = _header(handler, "Origin")
    if origin and is_loopback_origin(origin):
        return origin
    return ""


def _browser_source_allowed(handler, local):
    """Origin / Sec-Fetch-Site / Host 的来源校验（回环与远程都适用）。

    - 回环请求：Host 若是非回环主机名（DNS rebinding）直接拒；带 Origin 时必须来自回环主机。
    - 远程请求：带 Origin 时必须与 Host 同主机；同站但无 Origin 无法绑定主机，失败关闭。
    - 没有任何浏览器来源头的本机/原生调用保持兼容（curl、Node、Python 服务端调用）。
    """
    host_header = _header(handler, "Host")
    host_name = _authority_hostname(host_header)
    if local and host_header and not is_loopback_hostname(host_name):
        return False
    origin = _header(handler, "Origin")
    fetch_site = _header(handler, "Sec-Fetch-Site").lower()
    if not origin and not fetch_site:
        return True
    if fetch_site and fetch_site not in TRUSTED_FETCH_SITES:
        return False
    if origin:
        origin_name = _origin_hostname(origin)
        if not origin_name:
            return False
        if local:
            return is_loopback_hostname(origin_name)
        return bool(host_name) and host_name == origin_name
    # 无 Origin 但有 Sec-Fetch-Site：本机只接受回环 Host（已在上面校验）；远端同站无法核对主机，拒绝
    if not local and fetch_site == "same-site":
        return False
    return True


def check(handler):
    """返回 (是否放行, 是否需要先种 cookie)。"""
    local = handler.client_address[0] in LOCAL_ADDRS
    if not _browser_source_allowed(handler, local):
        return False, False
    if local:
        return True, False
    given = (parse_qs(urlparse(handler.path).query).get("t") or [""])[0]
    if given and secrets.compare_digest(given, TOKEN):
        return True, True
    cookie = handler.headers.get("Cookie") or ""
    for part in cookie.split(";"):
        key, _, value = part.strip().partition("=")
        if key == COOKIE_NAME and value and secrets.compare_digest(value, TOKEN):
            return True, False
    return False, False


def deny(handler):
    body = DENY_HTML.encode("utf-8")
    handler.send_response(403)
    handler.send_header("Content-Type", "text/html; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


def redirect_with_cookie(handler):
    """口令对上了：种一年期 cookie，然后跳到不带参数的地址。"""
    clean = urlparse(handler.path).path or "/"
    handler.send_response(302)
    handler.send_header(
        "Set-Cookie",
        "%s=%s; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax"
        % (COOKIE_NAME, TOKEN),
    )
    handler.send_header("Location", clean)
    handler.send_header("Content-Length", "0")
    handler.end_headers()


def guard(handler):
    """在 do_GET 开头调用：返回 True 表示已经处理完（拒绝或跳转），直接 return。"""
    allowed, need_cookie = check(handler)
    if not allowed:
        deny(handler)
        return True
    # 接口调用带 ?t= 时不要跳转，否则前端拿不到 JSON
    if need_cookie and not urlparse(handler.path).path.startswith("/api/"):
        redirect_with_cookie(handler)
        return True
    return False
