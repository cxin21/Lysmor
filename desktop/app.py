# -*- coding: utf-8 -*-
"""Lysmor Desktop local server + native desktop window.

Run:
    python desktop/app.py

The HTTP server binds 127.0.0.1 only. Account data stays under
%LOCALAPPDATA%\\Lysmor by default. This module also provides the desktop
lifecycle pieces real desktop apps need: one instance, remembered window
geometry, local logs, and a readable fatal-error path.
"""
from __future__ import annotations

import asyncio
import ctypes
import json
import logging
import logging.handlers
import os
import secrets
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from aiohttp import web

from backend.api import create_app
from backend.auth import LocalAuth
from backend.config import load_config
from backend.consent import ConsentStore
from backend import services as local_services
from backend import reference_hands
from backend import fish_runtime

APP_NAME = "Lysmor"
APP_VERSION = "0.9.7"
def _default_data_dir() -> str:
    # 一体化安装：壳和 fullstack 共用同一个 data 根。
    # 安装器会在安装目录创建 portable.txt 和 data。
    exe_dir = Path(sys.executable).resolve().parent
    if (exe_dir / "portable.txt").is_file():
        return str(exe_dir / "data")
    return os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "Lysmor")


DEFAULT_DATA_DIR = _default_data_dir()
DATA_DIR = os.environ.get("LYSMOR_DATA_DIR", DEFAULT_DATA_DIR)
os.environ.setdefault("LYSMOR_DATA_DIR", DATA_DIR)

_MUTEX_NAME = "Local\\LysmorDesktop.SingleInstance.v1"
_mutex_handle = None
_tray_icon = None
_force_exit = False
_embedded_hub = None
_log = logging.getLogger("lysmor.desktop")


class DesktopContext:
    def __init__(self, data_dir: str):
        self.data_dir = data_dir
        os.makedirs(data_dir, exist_ok=True)
        self.auth = LocalAuth(os.path.join(data_dir, "account"))
        self.consent = ConsentStore(os.path.join(data_dir, "account"))
        self.user = self.auth.auto_login()
        self.api_token = secrets.token_urlsafe(24)
        self.checks = {"ready": False, "items": []}
        self.started_at = time.time()

    def require_user(self):
        user = self.auth.current_user()
        self.user = user
        return user

    def consent_ok(self) -> bool:
        user = self.require_user()
        if not user:
            return False
        return self.consent.is_accepted(user.get("username", ""))


def _make_loopback_server(app: web.Application):
    runner = web.AppRunner(app)
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    ready = threading.Event()
    state = {"runner": runner, "port": 0, "error": None}

    async def _start():
        try:
            await runner.setup()
            site = web.TCPSite(runner, "127.0.0.1", 0)
            await site.start()
            sockets = getattr(site._server, "sockets", None) or []
            state["port"] = int(sockets[0].getsockname()[1]) if sockets else 0
        except Exception as exc:  # noqa: BLE001
            state["error"] = str(exc)
        finally:
            ready.set()

    def run():
        try:
            loop.run_until_complete(_start())
            loop.run_forever()
        finally:
            try:
                loop.run_until_complete(runner.cleanup())
            except Exception:  # noqa: BLE001
                pass
            loop.close()

    threading.Thread(target=run, name="lysmor-http", daemon=True).start()
    ready.wait(10)
    if state["error"] or not state["port"]:
        raise RuntimeError("local server failed: %s" % (state["error"] or "no port"))
    return state["port"], runner, loop


def _setup_logging(data_dir: str) -> None:
    log_dir = os.path.join(data_dir, "logs")
    os.makedirs(log_dir, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(
        os.path.join(log_dir, "desktop.log"),
        maxBytes=1_048_576,
        backupCount=3,
        encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter(
        "%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.setLevel(logging.INFO)
    root.addHandler(handler)
    # 不要把带 ?t= 的本地 API 令牌写进日志
    logging.getLogger("aiohttp.access").setLevel(logging.WARNING)


def _message_box(text: str, title: str = APP_NAME) -> None:
    try:
        ctypes.windll.user32.MessageBoxW(None, text[:4000], title, 0x00000010)
    except Exception:  # noqa: BLE001
        print(text, file=sys.stderr)


def _uncaught(exc_type, exc, tb) -> None:  # noqa: ANN001
    _log.exception("uncaught exception", exc_info=(exc_type, exc, tb))
    _message_box(
        "Lysmor 遇到未处理的错误。\n\n"
        "错误已经写入本机日志：\n%s\n\n"
        "你可以关闭窗口后重新打开应用。" % os.path.join(DATA_DIR, "logs", "desktop.log"),
        "Lysmor 错误",
    )


def _single_instance() -> bool:
    """Windows named mutex. If already running, bring the existing window up."""
    global _mutex_handle
    if os.name != "nt":
        return True
    try:
        kernel32 = ctypes.windll.kernel32
        _mutex_handle = kernel32.CreateMutexW(None, False, _MUTEX_NAME)
        if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
            user32 = ctypes.windll.user32
            hwnd = user32.FindWindowW(None, APP_NAME)
            if hwnd:
                user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                user32.SetForegroundWindow(hwnd)
            return False
        return True
    except Exception:  # noqa: BLE001
        _log.exception("single instance check failed; continuing")
        return True


def _window_state_path(data_dir: str) -> str:
    return os.path.join(data_dir, "window.json")


def _load_window_state(data_dir: str) -> dict:
    try:
        import json
        with open(_window_state_path(data_dir), encoding="utf-8") as f:
            d = json.load(f)
        if not isinstance(d, dict):
            return {}
        out = {
            "width": max(900, min(3000, int(d.get("width") or 1280))),
            "height": max(700, min(2200, int(d.get("height") or 860))),
            "maximized": bool(d.get("maximized")),
        }
        for key in ("x", "y"):
            if isinstance(d.get(key), int):
                out[key] = d[key]
        return out
    except Exception:  # noqa: BLE001
        return {}


def _clamp_window_state(state: dict) -> dict:
    if os.name != "nt" or "x" not in state or "y" not in state:
        return state
    try:
        user32 = ctypes.windll.user32
        sw = int(user32.GetSystemMetrics(0))
        sh = int(user32.GetSystemMetrics(1))
        x, y = int(state["x"]), int(state["y"])
        w, h = int(state.get("width", 1280)), int(state.get("height", 860))
        if x < -w + 160 or y < -40 or x > sw - 160 or y > sh - 80:
            state.pop("x", None)
            state.pop("y", None)
    except Exception:  # noqa: BLE001
        state.pop("x", None)
        state.pop("y", None)
    return state


def _save_window_state(data_dir: str, state: dict) -> None:
    import json
    try:
        os.makedirs(data_dir, exist_ok=True)
        path = _window_state_path(data_dir)
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False, indent=2)
        os.replace(tmp, path)
    except Exception:  # noqa: BLE001
        _log.exception("save window state failed")


def _asset_path(*parts: str) -> str:
    base = Path(getattr(sys, "_MEIPASS", HERE))
    return str(base.joinpath(*parts))


def _show_window(window) -> None:
    try:
        window.show()
    except Exception:  # noqa: BLE001
        pass
    try:
        window.restore()
    except Exception:  # noqa: BLE001
        pass
    try:
        window.on_top = True
        window.on_top = False
    except Exception:  # noqa: BLE001
        pass


def _install_balloon_click(icon, window) -> None:
    """Handle NIN_BALLOONUSERCLICK on pystray's Win32 tray icon."""
    try:
        from pystray._util import win32 as _win32  # type: ignore
        old = (getattr(icon, "_message_handlers", {}) or {}).get(_win32.WM_NOTIFY)
        def _on_notify(wparam, lparam):
            # NIN_BALLOONUSERCLICK = 0x0405
            try:
                if int(lparam) == 0x0405:
                    _show_window(window)
            except Exception:  # noqa: BLE001
                pass
            return old(wparam, lparam) if old else 0
        icon._message_handlers[_win32.WM_NOTIFY] = _on_notify
        _log.info("tray balloon click enabled")
    except Exception:  # noqa: BLE001
        _log.exception("tray balloon click unavailable")


def _start_tray(window):
    """Native notification-area icon. Returns None when tray support is unavailable."""
    global _tray_icon
    try:
        import pystray  # type: ignore
        from PIL import Image  # type: ignore

        image = Image.open(_asset_path("ui", "icon.png"))
        menu = pystray.Menu(
            pystray.MenuItem("打开 Lysmor", lambda icon, item: _show_window(window), default=True),
            pystray.Menu.SEPARATOR,
            pystray.MenuItem("退出 Lysmor", lambda icon, item: _tray_quit(icon, item, window)),
        )
        icon = pystray.Icon("Lysmor", image, "Lysmor", menu)
        _install_balloon_click(icon, window)
        threading.Thread(target=icon.run, name="lysmor-tray", daemon=True).start()
        _tray_icon = icon
        _log.info("tray started")
        return icon
    except Exception:
        _log.exception("tray unavailable; close will exit")
        return None


def _tray_quit(icon=None, item=None, window=None) -> None:
    global _force_exit, _tray_icon
    _force_exit = True
    _log.info("tray quit requested")
    try:
        if icon is not None:
            icon.stop()
    except Exception:  # noqa: BLE001
        pass
    try:
        if window is not None:
            window.destroy()
    except Exception:  # noqa: BLE001
        _log.exception("tray destroy window failed")
    try:
        _tray_icon = None
    except Exception:  # noqa: BLE001
        pass


def _tray_notify(text: str) -> None:
    try:
        if _tray_icon is not None:
            _tray_icon.notify(text, "Lysmor")
    except Exception:  # noqa: BLE001
        pass


def _allow_webview_media_permissions(window) -> None:
    """Grant camera/microphone to embedded video iframe (WebView2 only)."""
    if os.environ.get("LYSMOR_ALLOW_MEDIA_PERMISSIONS", "1") == "0":
        return
    try:
        import time as _time
        installed = {"ok": False, "error": ""}
        for _ in range(80):
            native = getattr(window, "native", None)
            wv = getattr(native, "webview", None)
            if wv is None:
                _time.sleep(0.25)
                continue
            try:
                from System import Func, Type  # pywebview has initialized clr by now
            except Exception as exc:  # noqa: BLE001
                installed["error"] = "System: " + str(exc)[:120]
                _time.sleep(0.25)
                continue

            def _install():
                try:
                    from Microsoft.Web.WebView2.Core import (
                        CoreWebView2PermissionKind, CoreWebView2PermissionState)
                    core = wv.CoreWebView2
                    def _on_permission(sender, args):
                        try:
                            kind = str(args.PermissionKind)
                            _log.info("webview permission requested: kind=%s uri=%s",
                                      kind, str(getattr(args, "Uri", ""))[:200])
                            if "Camera" in kind or "Microphone" in kind or "VideoCapture" in kind or "AudioCapture" in kind:
                                args.State = CoreWebView2PermissionState.Allow
                                try:
                                    args.Handled = True
                                except Exception:  # noqa: BLE001
                                    pass
                                _log.info("webview media permission granted: %s", kind)
                        except Exception:  # noqa: BLE001
                            pass
                    def _on_console(sender, args):
                        try:
                            _log.info("webview console: %s", str(args.Message)[:300])
                        except Exception:  # noqa: BLE001
                            pass
                    try:
                        core.ConsoleMessageReceived += _on_console
                    except Exception:  # noqa: BLE001
                        pass
                    core.PermissionRequested += _on_permission
                    # Also persist permission for the local video origins.
                    try:
                        profile = core.Profile
                        for kind in (CoreWebView2PermissionKind.Camera,
                                     CoreWebView2PermissionKind.Microphone):
                            for origin in ("http://127.0.0.1:8770",
                                           "http://127.0.0.1:8771",
                                           "https://127.0.0.1:8771"):
                                profile.SetPermissionState(
                                    kind, origin, CoreWebView2PermissionState.Allow)
                    except Exception as exc:  # noqa: BLE001
                        _log.info("webview permission profile grant failed: %s", str(exc)[:120])
                    installed["ok"] = True
                except Exception as exc:  # noqa: BLE001
                    installed["error"] = str(exc)[:160]

            try:
                wv.Invoke(Func[Type](_install))
            except Exception as exc:  # noqa: BLE001
                installed["error"] = str(exc)[:160]
            if installed["ok"]:
                _log.info("webview media permission handler installed")
                return
            _time.sleep(0.5)
        _log.info("webview media permission handler unavailable: %s", installed.get("error"))
    except Exception:  # noqa: BLE001
        _log.exception("webview media permission handler unavailable")


def _stop_fullstack() -> None:
    """Stop the bundled fullstack processes when the shell actually exits."""
    if os.environ.get("LYSMOR_REQUIRE_FULLSTACK") != "1":
        return
    root = _fullstack_root()
    if root is None:
        return
    root_text = str(root).lower()
    try:
        import psutil  # type: ignore
        for proc in psutil.process_iter(["pid", "cmdline"]):
            if proc.info.get("pid") == os.getpid():
                continue
            cmdline = " ".join(proc.info.get("cmdline") or []).lower()
            if root_text in cmdline:
                try:
                    proc.terminate()
                except Exception:  # noqa: BLE001
                    pass
        _log.info("fullstack stop requested")
    except Exception:  # noqa: BLE001
        _log.exception("fullstack stop failed")


def _fish_bound_root() -> str:
    root = os.environ.get("LYSMOR_FISH_BOUND_ROOT") or ""
    if root and os.path.isdir(root):
        return root
    _start_fullstack()

    binding = _fish_binding()
    if binding:
        root = str(binding.get("root") or "")
        if root and os.path.isdir(root):
            return root
    return ""


def _notify_desktop(text: str) -> None:
    if os.environ.get("LYSMOR_DESKTOP_NOTIFY", "1") == "0":
        return
    try:
        _tray_notify("鱼鱼：" + text[:180])
    except Exception:  # noqa: BLE001
        pass
    try:
        import winsound
        winsound.MessageBeep(winsound.MB_ICONASTERISK)
    except Exception:  # noqa: BLE001
        pass


def _start_message_notifier() -> None:
    """Watch new fish messages and show a tray balloon + sound."""
    if os.environ.get("LYSMOR_DESKTOP_NOTIFY", "1") == "0":
        return
    root = _fish_bound_root()
    if not root:
        _log.info("desktop notifier: no externally bound fish root; disabled")
        return
    db_path = os.path.join(root, "lifekernel", "state", "standalone_chat.db")
    push_path = os.path.join(root, "webchat", "push_queue.jsonl")
    state = {"last_id": 0, "last_seq": 0, "recent": {}}

    def _init():
        try:
            con = sqlite3.connect("file:" + db_path.replace("\\", "/") + "?mode=ro", uri=True)
            row = con.execute("select coalesce(max(id),0) from messages").fetchone()
            state["last_id"] = int(row[0] or 0)
            con.close()
        except Exception:  # noqa: BLE001
            pass
        try:
            with open(push_path, encoding="utf-8") as f:
                for line in f:
                    try:
                        state["last_seq"] = max(state["last_seq"], int(json.loads(line).get("seq") or 0))
                    except Exception:  # noqa: BLE001
                        pass
        except OSError:
            pass
        _log.info("desktop notifier started root=%s db_id=%s push_seq=%s",
                  root, state["last_id"], state["last_seq"])

    _init()

    def _recent_dup(text):
        now = time.time()
        last = state["recent"].get(text, 0)
        state["recent"][text] = now
        if len(state["recent"]) > 50:
            state["recent"] = {k: v for k, v in state["recent"].items() if now - v < 30}
        return now - last < 10

    while not _force_exit:
        time.sleep(1.5)
        try:
            con = sqlite3.connect("file:" + db_path.replace("\\", "/") + "?mode=ro", uri=True)
            rows = con.execute(
                "select id, content from messages where id > ? and role='assistant' order by id limit 5",
                (state["last_id"],)).fetchall()
            con.close()
            for mid, content in rows:
                state["last_id"] = max(state["last_id"], int(mid))
                text = str(content or "").strip()
                if text and not _recent_dup(text):
                    _notify_desktop(text)
        except Exception:  # noqa: BLE001
            pass
        try:
            if os.path.isfile(push_path):
                with open(push_path, encoding="utf-8") as f:
                    for line in f:
                        try:
                            rec = json.loads(line)
                            seq = int(rec.get("seq") or 0)
                            if seq <= state["last_seq"]:
                                continue
                            state["last_seq"] = seq
                            text = str(rec.get("text") or "").strip()
                            if text and not _recent_dup(text):
                                _notify_desktop(text)
                        except Exception:  # noqa: BLE001
                            continue
        except OSError:
            pass


def _bundled_hub_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / "hub"
    return HERE.parent / "code" / "hub"


def _prepare_hub_home() -> Path:
    src = _bundled_hub_dir()
    if not (src / "server.py").is_file():
        raise RuntimeError("bundled Hub source missing: %s" % src)
    home = Path(DATA_DIR) / "hub"
    shutil.copytree(
        src,
        home,
        dirs_exist_ok=True,
        ignore=shutil.ignore_patterns("key.txt", "*.pyc", "__pycache__"),
    )
    return home


def _start_embedded_hub():
    """Start the bundled Hub when no Hub is already listening.

    This is the Hub UI and its read-only local API. Chat services are
    still the user's own stack; the desktop app does not fake them.
    """
    global _embedded_hub
    if os.environ.get("LYSMOR_DISABLE_EMBEDDED_HUB") == "1":
        _log.info("embedded Hub disabled by env")
        return None
    if os.environ.get("LYSMOR_FORCE_EMBEDDED_HUB") != "1" and local_services.has_hub():
        _log.info("existing Hub detected; not starting bundled Hub")
        return None

    port = int(os.environ.get("LYSMOR_EMBEDDED_HUB_PORT", "8009"))
    try:
        home = _prepare_hub_home()
        import importlib.util
        spec = importlib.util.spec_from_file_location("lysmor_bundled_hub_server", home / "server.py")
        if spec is None or spec.loader is None:
            raise RuntimeError("cannot load bundled Hub")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        hub_app = module.build_app()
    except Exception:
        _log.exception("embedded Hub preparation failed")
        return None

    ready = threading.Event()
    failure = {"error": None}
    loop = asyncio.new_event_loop()

    def serve():
        global _embedded_hub
        asyncio.set_event_loop(loop)
        runner = web.AppRunner(hub_app)
        try:
            loop.run_until_complete(runner.setup())
            site = web.TCPSite(runner, "127.0.0.1", port)
            loop.run_until_complete(site.start())
            _embedded_hub = {"loop": loop, "runner": runner, "thread": threading.current_thread(), "port": port}
            ready.set()
            loop.run_forever()
        except Exception as exc:  # noqa: BLE001
            failure["error"] = str(exc)
            ready.set()
        finally:
            try:
                loop.run_until_complete(runner.cleanup())
            except Exception:  # noqa: BLE001
                pass
            loop.close()

    thread = threading.Thread(target=serve, name="lysmor-embedded-hub", daemon=True)
    thread.start()
    ready.wait(8)
    if failure["error"] or _embedded_hub is None:
        _log.error("embedded Hub failed: %s", failure["error"] or "not ready")
        return None
    _log.info("embedded Hub ready on 127.0.0.1:%d", port)
    return _embedded_hub


def _stop_embedded_hub() -> None:
    global _embedded_hub
    hub = _embedded_hub
    if not hub:
        return
    _embedded_hub = None
    try:
        hub["loop"].call_soon_threadsafe(hub["loop"].stop)
    except Exception:  # noqa: BLE001
        pass
    try:
        hub["thread"].join(timeout=5)
    except Exception:  # noqa: BLE001
        pass
    _log.info("embedded Hub stopped")

def _run_desktop(ctx: DesktopContext, url: str):
    import webview  # type: ignore

    saved = _clamp_window_state(_load_window_state(ctx.data_dir))
    create_kwargs = {
        "title": APP_NAME,
        "url": url,
        "width": saved.get("width", 1280),
        "height": saved.get("height", 860),
        "min_size": (900, 700),
        "background_color": "#08090d",
        "text_select": False,
        "maximized": bool(saved.get("maximized")),
    }
    if "x" in saved and "y" in saved:
        create_kwargs["x"] = saved["x"]
        create_kwargs["y"] = saved["y"]

    window = webview.create_window(**create_kwargs)
    geometry = {
        "width": int(create_kwargs["width"]),
        "height": int(create_kwargs["height"]),
        "maximized": bool(create_kwargs["maximized"]),
    }
    if "x" in create_kwargs:
        geometry["x"] = int(create_kwargs["x"])
        geometry["y"] = int(create_kwargs["y"])
    state_lock = threading.Lock()
    last_save = [0.0]

    def snapshot(*_args):
        if window is None:
            return
        now = time.time()
        if now - last_save[0] < 0.35:
            return
        with state_lock:
            try:
                if not geometry.get("maximized"):
                    w, h = int(window.width), int(window.height)
                    x, y = int(window.x), int(window.y)
                    if w >= 900 and h >= 700:
                        geometry.update({"width": w, "height": h, "x": x, "y": y})
                _save_window_state(ctx.data_dir, dict(geometry))
                last_save[0] = now
            except Exception:  # noqa: BLE001
                _log.exception("snapshot window state failed")

    def on_maximized(*_args):
        geometry["maximized"] = True
        snapshot()

    def on_restored(*_args):
        geometry["maximized"] = False
        snapshot()

    def on_closing(*_args):
        global _force_exit
        geometry["maximized"] = bool(getattr(window, "state", {}).get("maximized") if isinstance(getattr(window, "state", None), dict) else geometry.get("maximized"))
        snapshot()
        if not _force_exit and _tray_icon is not None:
            try:
                window.hide()
                _tray_notify("Lysmor 已收进托盘，双击托盘图标可以回来。")
                _log.info("window hidden to tray")
            except Exception:  # noqa: BLE001
                _log.exception("hide to tray failed")
            return False
        _log.info("window closing")
        return True

    try:
        from backend import api as _api_mod
        _api_mod.set_quit_callback(lambda: _tray_quit(None, None, window))
    except Exception:  # noqa: BLE001
        _log.exception("quit callback wiring failed")
    tray = _start_tray(window)
    if tray is not None:
        _log.info("close-to-tray enabled")
    threading.Thread(target=_start_message_notifier, name="lysmor-notifier", daemon=True).start()
    for name, handler in (
        ("moved", snapshot),
        ("resized", snapshot),
        ("maximized", on_maximized),
        ("restored", on_restored),
        ("closing", on_closing),
    ):
        try:
            getattr(window.events, name).__iadd__(handler)
        except Exception:  # noqa: BLE001
            pass

    _log.info("desktop window created version=%s", APP_VERSION)
    threading.Thread(target=_allow_webview_media_permissions, args=(window,),
                    name="lysmor-media-permission", daemon=True).start()
    try:
        webview.start()
    finally:
        snapshot()
        _stop_fullstack()
        _log.info("desktop window closed")


def _fish_binding():
    path = os.path.join(DATA_DIR, "fish_binding.json")
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict) and data.get("mode") == "external":
            return data
    except Exception:  # noqa: BLE001
        pass
    return None


def _external_fish_ok(binding: dict) -> bool:
    import urllib.request
    url = str(binding.get("health_url") or "http://127.0.0.1:8788/api/health")
    try:
        with urllib.request.urlopen(url, timeout=3) as r:
            return int(r.status) == 200
    except Exception:  # noqa: BLE001
        return False


def _hub_healthy(port: int = 8009, timeout: float = 2.0) -> bool:
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=timeout) as r:
            return int(getattr(r, "status", 200)) == 200
    except Exception:  # noqa: BLE001
        return False


def _fullstack_healthy() -> bool:
    """True only when Hub + all 7 function services answer."""
    import urllib.request
    # 聊天现役是鱼脑 8791（8001 桩栈已退役）；与 tools/fullstack_health.py、hub.SERVICES 同口径。
    checks = ((8791, "/api/health"), (8002, "/"), (8003, "/"), (8005, "/"),
              (8006, "/"), (8007, "/"), (8010, "/health"))
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for port, path in checks:
        try:
            with opener.open("http://127.0.0.1:%d%s" % (port, path), timeout=1.5) as r:
                if not (200 <= int(getattr(r, "status", 200) or 200) < 500):
                    return False
        except Exception:  # noqa: BLE001
            return False
    try:
        with opener.open("http://127.0.0.1:8009/api/status", timeout=8) as r:
            data = __import__("json").loads(r.read(65536).decode("utf-8"))
        services = data.get("services") or []
        return len(services) >= 8 and all(s.get("ok") for s in services)
    except Exception:  # noqa: BLE001
        return False


def _fullstack_candidates() -> list[Path]:
    base = Path(sys.executable).resolve().parent
    here = Path(__file__).resolve().parent
    return [base / "fullstack", base.parent / "fullstack",
            here / "fullstack", here.parent / "fullstack"]


def _fullstack_present() -> bool:
    return any(p.is_dir() for p in _fullstack_candidates())


def _fullstack_root() -> Path | None:
    for p in _fullstack_candidates():
        if (p / "open_entry.py").is_file() and (p / "python" / "python.exe").is_file():
            return p
    return None


def _start_fullstack() -> bool:
    """Start the bundled portable full stack before the desktop shell.

    Failure is non-fatal: the shell falls back to the legacy chat runtime.
    """
    if os.environ.get("LYSMOR_DISABLE_FULLSTACK") == "1":
        return False
    if _fullstack_healthy():
        os.environ["LYSMOR_DISABLE_FISH_RUNTIME"] = "1"
        os.environ["LYSMOR_DISABLE_EMBEDDED_HUB"] = "1"
        os.environ["LYSMOR_HUB_URL"] = "http://127.0.0.1:8009/"
        _log.info("full stack already healthy on 8009")
        return True
    if _hub_healthy():
        # Hub 活着但部分服务掉线：重试时先停掉上一轮，再完整启动。
        os.environ["LYSMOR_REQUIRE_FULLSTACK"] = "1"
        os.environ["LYSMOR_DISABLE_FISH_RUNTIME"] = "1"
        os.environ["LYSMOR_DISABLE_EMBEDDED_HUB"] = "1"
        _log.warning("full stack partially healthy; restarting")
        _stop_fullstack()
    if _fullstack_present():
        # 一体化门禁：目录存在就禁止回退旧 Hub/聊天 runtime。
        os.environ["LYSMOR_REQUIRE_FULLSTACK"] = "1"
        os.environ["LYSMOR_DISABLE_FISH_RUNTIME"] = "1"
        os.environ["LYSMOR_DISABLE_EMBEDDED_HUB"] = "1"
    root = _fullstack_root()
    if root is None:
        _log.error("fullstack directory present but python/open_entry missing")
        return False
    python = root / "python" / "python.exe"
    entry = root / "open_entry.py"
    data = Path(DATA_DIR)
    data.mkdir(parents=True, exist_ok=True)
    (data / "art" / "gallery").mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env.update({
        "PYTHONPATH": str(root / "pylibs"),
        "FISH_ROOT": str(data),
        "LYSMOR_DATA_DIR": str(data),
        "LYSMOR_GALLERY": str(data / "art" / "gallery"),
    })
    flags = 0x00000008 | 0x08000000  # DETACHED_PROCESS | CREATE_NO_WINDOW
    try:
        subprocess.Popen([str(python), str(entry), "--no-browser"],
                         cwd=str(root), env=env, creationflags=flags,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                         close_fds=True)
    except Exception:  # noqa: BLE001
        _log.exception("starting bundled full stack failed")
        return False
    for _ in range(180):
        if _hub_healthy():
            os.environ["LYSMOR_DISABLE_FISH_RUNTIME"] = "1"
            os.environ["LYSMOR_DISABLE_EMBEDDED_HUB"] = "1"
            os.environ["LYSMOR_HUB_URL"] = "http://127.0.0.1:8009/"
            _log.info("bundled full stack ready on 8009")
            return True
        time.sleep(0.5)
    _log.warning("bundled full stack did not become healthy; falling back")
    return False


def main():
    global _mutex_handle
    os.makedirs(DATA_DIR, exist_ok=True)
    _setup_logging(DATA_DIR)
    sys.excepthook = _uncaught
    _log.info("starting %s %s data=%s", APP_NAME, APP_VERSION, DATA_DIR)

    if not _single_instance():
        _log.info("second instance detected; focus requested")
        return

    _start_fullstack()

    binding = _fish_binding()
    if binding:
        if _external_fish_ok(binding):
            _log.info("fish runtime bound to external data: %s", binding.get("root") or "")
            os.environ["LYSMOR_RUNTIME_HEALTH"] = str(binding.get("health_url") or "http://127.0.0.1:8788/api/health")
            os.environ["LYSMOR_FISH_BOUND_ROOT"] = str(binding.get("root") or "")
            os.environ["LYSMOR_FISH_MODE"] = "external"
        else:
            _log.warning("fish binding configured but external runtime is unhealthy: %s", binding.get("health_url") or "")
    elif os.environ.get("LYSMOR_DISABLE_FISH_RUNTIME") != "1":
        try:
            if fish_runtime.start(DATA_DIR, port=int(os.environ.get("LYSMOR_FISH_PORT") or 8788), logger=_log):
                _log.info("fish_runtime started")
            else:
                _log.warning("fish_runtime not started; continuing with shell")
        except Exception:  # noqa: BLE001
            _log.exception("starting fish_runtime failed; continuing with shell")

    # Hub's runtime card reads the embedded fish runtime health directly.
    os.environ.setdefault("LYSMOR_RUNTIME_HEALTH", "http://127.0.0.1:%d/api/health" % int(os.environ.get("LYSMOR_FISH_PORT") or 8788))

    try:
        _start_embedded_hub()
    except Exception:  # noqa: BLE001
        _log.exception("starting embedded Hub failed; continuing with shell")

    if os.environ.get("LYSMOR_REQUIRE_FULLSTACK") == "1":
        _log.info("fullstack owns service ports; bundled reference hands skipped")
    else:
        try:
            if reference_hands.start():
                _log.info("bundled reference hands ready on 127.0.0.1:8010")
            else:
                _log.info("port 8010 already in use; keeping external hands service")
        except Exception:  # noqa: BLE001
            _log.exception("starting reference hands failed; continuing")

    ctx = DesktopContext(DATA_DIR)
    app = create_app(ctx, retry_fullstack=_start_fullstack)
    port, runner, loop = _make_loopback_server(app)
    url = "http://127.0.0.1:%d/?t=%s" % (port, ctx.api_token)
    print("[Lysmor] UI:", url, flush=True)
    _log.info("local API ready on 127.0.0.1:%d", port)

    try:
        import webview  # type: ignore
    except Exception:
        _log.exception("pywebview missing")
        print("[Lysmor] pywebview 未安装；开发模式用浏览器打开。", flush=True)
        print("[Lysmor] 安装: python -m pip install pywebview", flush=True)
        if os.environ.get("LYSMOR_NO_BROWSER") != "1":
            webbrowser.open(url)
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            pass
        return

    try:
        _run_desktop(ctx, url)
    except Exception:
        _log.exception("desktop run failed")
        _message_box(
            "Lysmor 无法启动桌面窗口。\n\n"
            "日志：%s" % os.path.join(DATA_DIR, "logs", "desktop.log"),
            "Lysmor 启动失败",
        )
    finally:
        _stop_embedded_hub()
        try:
            reference_hands.stop()
        except Exception:  # noqa: BLE001
            pass
        try:
            loop.call_soon_threadsafe(loop.stop)
        except Exception:  # noqa: BLE001
            pass


if __name__ == "__main__":
    main()












