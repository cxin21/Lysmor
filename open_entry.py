# -*- coding: utf-8 -*-
"""打开入口（日常用）

双击 打开入口.cmd 即可：
  1. 还没配置过 → 自动打开"配置向导"页面
  2. 已配置 → 启动核心服务（已在跑的自动跳过），然后打开 Hub 总入口页

测试用：python open_entry.py --no-browser（只起服务不开浏览器）
"""

import json
import os
import socket
import subprocess
import sys
import time
import urllib.request
import webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
CODE = os.path.join(ROOT, "code")
CFG_PATH = os.path.join(ROOT, "config.json")

# (显示名, 脚本相对路径, 端口配置键)
# 两脑归一（QA-016/C3）：「网页聊天」现直接启动现役鱼脑 standalone_webchat.py——
# 原 code/webchat/server.py 桩栈退役；fish 脑端点为桩栈超集，无功能降级。
MODULES = [
    ("Hub", "hub/server.py", "hub"),
    ("网页聊天", "../runtime/fish_runtime/lifekernel/standalone_webchat.py", "chat"),
    ("画廊", "art/gallery_server.py", "gallery"),
    ("视频通话", "video/server.py", "video"),
    ("生命面板", "lifeviz/server.py", "life"),
    ("记忆星图", "brainviz/server.py", "brain"),
    # D-20：以前指向 services/hands/server.py（参考版，POST /do 一律 501）——
    # 用「打开入口」拉起时她的手只是占位，什么都做不了。改指真实现。
    ("她的手", "lab/hands/hands_server.py", "hands"),
]


def load_cfg():
    try:
        with open(CFG_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return None


def plugin_config_path():
    """DSH 插件自有配置（插件是基座）：~/.dsh/lysmor-companion/config.json。"""
    return os.path.join(os.path.expanduser("~"), ".dsh", "lysmor-companion", "config.json")


def cfg_from_plugin():
    """根 config.json 缺失时的端口来源（插件配置）。拿不到就返回 None。

    2026-12-16：现役服务栈本来就是按插件配置的端口在跑，根 config.json 一直没生成。
    以前「打开入口」只看根 config.json → 直接进配置向导，等于把一台正常运行的机器当成新装。
    """
    try:
        with open(plugin_config_path(), encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return None
    if not isinstance(data, dict):
        return None
    panels = data.get("panels") if isinstance(data.get("panels"), dict) else {}
    bridge = data.get("bridge") if isinstance(data.get("bridge"), dict) else {}
    ports = {"chat": bridge.get("port") or 8791}
    for key in ("gallery", "video", "life", "brain", "house", "hub"):
        if panels.get(key):
            ports[key] = panels[key]
    ports.setdefault("hands", 8010)
    return {"ports": ports, "_source": "plugin:" + plugin_config_path()}


def listening(port):
    s = socket.socket()
    s.settimeout(0.3)
    try:
        s.connect(("127.0.0.1", port))
        s.close()
        return True
    except Exception:
        return False


def service_pythonw():
    """返回 (pythonw 路径, 环境变量)：用底层 pythonw 避免控制台弹窗，
    同时把 venv 的 site-packages 注入，保证第三方库可用。"""
    exe = sys.executable or ""
    base = os.path.dirname(exe)
    venv = os.path.dirname(base)
    env = dict(os.environ)
    cand = exe.replace("python.exe", "pythonw.exe")
    cfg_path = os.path.join(venv, "pyvenv.cfg")
    if os.path.exists(cfg_path):
        sp = os.path.join(venv, "Lib", "site-packages")
        if os.path.isdir(sp):
            old = env.get("PYTHONPATH") or ""
            env["PYTHONPATH"] = sp + (os.pathsep + old if old else "")
        try:
            for line in open(cfg_path, encoding="utf-8", errors="ignore"):
                if line.lower().startswith("home"):
                    home = line.split("=", 1)[1].strip()
                    real = os.path.join(home, "pythonw.exe")
                    if os.path.exists(real):
                        cand = real
                    break
        except OSError:
            pass
    return (cand if os.path.exists(cand) else exe), env


def start(script, port, port_env=None):
    """port_env：把端口注入指定环境变量（现役鱼脑经 FISH_STANDALONE_PORT 吃端口）。"""
    if listening(port):
        return False
    DETACHED = 0x00000008 | 0x08000000          # DETACHED_PROCESS | CREATE_NO_WINDOW（不弹黑窗口）
    pyw, env = service_pythonw()
    if port_env:
        env[port_env] = str(port)
    subprocess.Popen([pyw, script],
                     cwd=os.path.dirname(script),
                     creationflags=DETACHED,
                     close_fds=True,
                     stdout=subprocess.DEVNULL,
                     stderr=subprocess.DEVNULL,
                     env=env)
    return True


def open_url(url):
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)


def fish_brain_alive(extra_ports=()):
    """现役鱼脑（fish standalone）健康探测：防同库双实例双开（QA-016 归一守卫）。

    supervisor 托管实例（8899）、手工实例（8791/8788）或已占用 ports.chat 的
    standalone 实例在运行时，不再按 ports.chat 再起第二个鱼脑——双实例会双跑
    主动循环、双写同一记忆库。校验以 /api/health 的 mode=standalone 为准。
    """
    candidates = [8899, 8791, 8788]
    for p in extra_ports:
        try:
            candidates.append(int(p))
        except (TypeError, ValueError):
            continue
    for p in candidates:
        try:
            with urllib.request.urlopen(
                    "http://127.0.0.1:%d/api/health" % p, timeout=0.6) as r:
                if int(getattr(r, "status", 200)) != 200:
                    continue
                body = json.loads(r.read().decode("utf-8") or "{}")
                if body.get("mode") == "standalone":
                    return p
        except Exception:
            continue
    return 0


def run_and_print_check():
    try:
        import configure
        fails = warns = 0
        for c in configure.check_setup():
            if c["level"] == "fail":
                fails += 1
            elif c["level"] == "warn":
                warns += 1
        print("体检：FAIL=%d WARN=%d" % (fails, warns))
    except Exception as exc:  # noqa: BLE001
        print("体检跑不了：%s" % exc)


def main():
    if sys.stdout is not None:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    cfg = load_cfg()
    if not cfg:
        cfg = cfg_from_plugin()
        if cfg:
            print("没有根 config.json → 按 DSH 插件配置的端口启动（插件是基座：%s）。" % cfg["_source"])
        else:
            print("还没配置过 → 自动打开配置向导。")
            if not listening(8090):
                start(os.path.join(ROOT, "setup", "server.py"), 8090)
            time.sleep(1.0)
            open_url("http://127.0.0.1:8090/?auto=check")
            return 0

    ports = cfg.get("ports") or {}
    started = []
    for name, rel, key in MODULES:
        script = os.path.join(CODE, rel)
        if not os.path.exists(script):
            continue
        port = int(ports.get(key) or {"chat": 8791, "hands": 8010}.get(key, 8000))
        if key == "chat":
            alive = fish_brain_alive((port,))
            if alive:
                print("现役鱼脑已在运行（端口 %d），跳过重复启动。" % alive)
                continue
        if start(script, port,
                 port_env="FISH_STANDALONE_PORT" if key == "chat" else None):
            started.append(name)
            time.sleep(0.8)

    # 大平层需要 plan.json（新用户可先放一个通用布局）
    house_script = os.path.join(CODE, "houseviz", "server.py")
    if os.path.exists(house_script) and os.path.exists(os.path.join(CODE, "houseviz", "plan.json")):
        port = int(ports.get("house") or 8007)
        if start(house_script, port):
            started.append("大平层")

    print("本次启动：%s" % ("、".join(started) if started else "服务都已在运行"))
    run_and_print_check()

    # 打开"体检页"：全绿自动进总入口，有黄/红灯就停在体检页提示怎么修
    if not listening(8090):
        start(os.path.join(ROOT, "setup", "server.py"), 8090)
    time.sleep(1.0)
    open_url("http://127.0.0.1:8090/?auto=check")
    return 0


if __name__ == "__main__":
    sys.exit(main())
