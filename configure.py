# -*- coding: utf-8 -*-
"""一键配置

两条路，效果一样：
  · 可视化向导（推荐）：双击 一键配置.cmd，浏览器里填表点按钮
  · 命令行：python configure.py            # 交互式
            python configure.py --non-interactive

apply_config() 是公共入口：向导服务器和命令行都调它。
"""

import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
import uuid
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
CODE = os.path.join(ROOT, "code")
CFG_PATH = os.path.join(ROOT, "config.json")
# 社交账本的 data_root（显式参数 > 本模块变量 > 环境变量 > 仓库 data / runtime）。
# 测试可临时 patch 本变量，或直接向 save_identity 传 data_root=/data_dir=。
SOCIAL_DATA_ROOT = None
_LIFEKERNEL_DIR = os.path.join(ROOT, "runtime", "fish_runtime", "lifekernel")

DEFAULTS = {
    "data_dir": os.path.join(ROOT, "code"),
    "user_dir": os.path.expanduser("~"),
    "gate_token": "",
    "llm": {
        "provider": "deepseek",
        "api_key": "",
        "base_url": "https://api.deepseek.com",
        "model": "deepseek-chat",
    },
    "ports": {
        "chat": 8791, "gallery": 8002, "video": 8003, "video_https": 8004,
        "life": 8005, "brain": 8006, "house": 8007,
        "hub": 8009, "hands": 8010,
    },
}

PORT_KEY = [
    (8791, "chat"), (8002, "gallery"), (8003, "video"), (8004, "video_https"),
    (8005, "life"), (8006, "brain"), (8007, "house"),
    (8009, "hub"), (8010, "hands"),
]

TEXT_EXT = (".py", ".js", ".html", ".css", ".md", ".txt", ".ps1", ".cmd", ".xml", ".cs")


def env_install_missing():
    """尽力自动安装缺失的环境（除账号外的软件），返回 [{name, ok, detail, hint}]。
    winget 有的就 winget 静默装；装完 Ollama 后在后台拉两个模型。"""
    results = []

    def _friendly_error(out: str) -> str:
        low = (out or "").lower()
        if "0x80072efd" in low or "internetopenurl" in low or "无法连接" in low or "cannot connect" in low:
            return ("下载失败：这台电脑连不上 GitHub/Ollama 的下载源。"
                    "请检查网络或代理，或手动安装后重跑本页（Ollama: ollama.com/download/windows）")
        if "0x80072ee7" in low or "name resolution" in low or "解析" in out:
            return "下载失败：域名解析失败，请检查 DNS/网络后重试，或手动安装。"
        return "安装失败：" + ((out or "未知错误").strip().splitlines() or ["未知错误"])[-1][:180]

    def winget(pkg, name, manual=""):
        if not shutil.which("winget"):
            results.append({"name": name, "ok": False,
                            "detail": "没找到 winget，请手动安装（见 docs/model-requirements.md）" + (("；" + manual) if manual else "")})
            return False
        try:
            r = subprocess.run(["winget", "install", "-e", "--id", pkg,
                                "--accept-source-agreements", "--accept-package-agreements",
                                "--silent"], capture_output=True, text=True, timeout=900)
            out = (r.stdout or "") + (r.stderr or "")
            ok = r.returncode == 0
            results.append({"name": name, "ok": ok,
                            "detail": (out.strip()[-160:] if ok else _friendly_error(out))})
            return ok
        except Exception as exc:  # noqa: BLE001
            results.append({"name": name, "ok": False,
                            "detail": "安装失败：" + str(exc)[:120] + (("；" + manual) if manual else "")})
            return False

    # Python 3.11+（实现下限；现役机器就是 3.11，代码与 275 条测试在 3.11 全绿）
    if sys.version_info[:2] >= (3, 11):
        results.append({"name": "Python 3.11+", "ok": True, "detail": "%d.%d.%d 已装" % sys.version_info[:3]})
    else:
        winget("Python.Python.3.12", "Python 3.11+", "python.org/downloads，安装时勾 Add to PATH")

    # Ollama
    ollama_ok = bool(shutil.which("ollama"))
    if ollama_ok:
        results.append({"name": "Ollama", "ok": True, "detail": shutil.which("ollama")})
    else:
        if winget("Ollama.Ollama", "Ollama", "ollama.com/download/windows"):
            ollama_ok = True
        else:
            # winget 装完有时 PATH 还没刷新，直接再查一遍常见安装位置
            for cand in (
                os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Ollama", "ollama.exe"),
                r"C:\Program Files\Ollama\ollama.exe",
            ):
                if cand and os.path.isfile(cand):
                    ollama_ok = True
                    results.append({"name": "Ollama", "ok": True, "detail": cand + "（重开终端后 PATH 才会更新）"})
                    break
            if not ollama_ok:
                results.append({"name": "Ollama", "ok": False,
                                "detail": "Ollama 没装上：其它功能还能用，但视觉/向量检索（qwen3-vl、bge-m3）需要它。"
                                          "手动装：https://ollama.com/download/windows ，装完重跑本页。"})

    # ffmpeg
    ff = shutil.which("ffmpeg")
    if ff:
        results.append({"name": "ffmpeg", "ok": True, "detail": ff})
    else:
        winget("Gyan.FFmpeg", "ffmpeg", "winget install Gyan.FFmpeg")

    # 模型：只有 Ollama 真能用才拉，否则如实说没拉
    if ollama_ok:
        _pull_models_background()
        results.append({"name": "模型下载", "ok": True, "detail": "已后台开始拉 qwen3-vl:4b 与 bge-m3（可能要几分钟，稍后体检可见）"})
    else:
        results.append({"name": "模型下载", "ok": False, "detail": "跳过：Ollama 没装上，先装 Ollama 再重跑本页"})
    return results



def _pull_models_background():
    for m in ("qwen3-vl:4b", "bge-m3"):
        try:
            subprocess.Popen(["ollama", "pull", m],
                             creationflags=0x00000008 | 0x08000000,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except Exception:  # noqa: BLE001
            pass


def enrollment_dir(cfg):
    return os.path.join(cfg.get("data_dir") or "", "state", "enrollment")


# 素材导入目标目录（相对 data_dir，即 code/ 目录）
ASSET_DIRS = {
    "live2d": ("video", "static", "live2d"),
    "stickers": ("assets", "stickers"),
    "background": ("video", "static", "backgrounds"),
}


def import_assets(cfg, kind, files):
    """把用户选的素材文件（base64 列表）写入对应目录。返回 {ok, count, saved, dir}"""
    import base64 as _b64
    parts = ASSET_DIRS.get(kind)
    if not parts:
        return {"ok": False, "error": "未知素材类型: %s" % kind}
    base = os.path.join(cfg.get("data_dir") or "", *parts)
    saved = []
    for f in files or []:
        name = str(f.get("name") or "").replace("\\", "/")
        segments = [s for s in name.split("/") if s not in ("", ".", "..")]
        if not segments:
            continue
        dst = os.path.join(base, *segments)
        try:
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as fh:
                fh.write(_b64.b64decode(str(f.get("data") or "").split(",", 1)[-1]))
            saved.append("/".join(segments))
        except Exception:  # noqa: BLE001
            pass
    return {"ok": bool(saved), "count": len(saved), "saved": saved[:300], "dir": base}


def save_enrollment(cfg, voice, faces):
    """声纹（5 段 base64 wav）与人脸（上/下/左/右/正 5 张 base64 jpg）落盘。返回 {ok, saved, note}"""
    base = enrollment_dir(cfg)
    saved = []
    import base64 as _b64
    for slot, data in (voice or {}).items():
        try:
            d = os.path.join(base, "voice")
            os.makedirs(d, exist_ok=True)
            p = os.path.join(d, "voice_%s.wav" % slot)
            with open(p, "wb") as f:
                f.write(_b64.b64decode(data.split(",", 1)[-1]))
            saved.append(os.path.relpath(p, cfg.get("data_dir") or ""))
        except Exception:  # noqa: BLE001
            pass
    for slot, data in (faces or {}).items():
        try:
            d = os.path.join(base, "faces")
            os.makedirs(d, exist_ok=True)
            p = os.path.join(d, "face_%s.jpg" % slot)
            with open(p, "wb") as f:
                f.write(_b64.b64decode(data.split(",", 1)[-1]))
            saved.append(os.path.relpath(p, cfg.get("data_dir") or ""))
        except Exception:  # noqa: BLE001
            pass
    note = ("已保存 %d 个样本。注意：声纹/人脸匹配的识别代码在你的机器人系统里；"
            "开源包负责采集与登记，样本只存本地 data_dir，不进仓库。" % len(saved))
    return {"ok": len(saved) > 0, "saved": saved, "note": note}


def identity_path(cfg):
    """人设文件：data_dir/video/config.json（视频服务 persona 的唯一来源）。"""
    return os.path.join(str(cfg.get("data_dir") or DEFAULTS["data_dir"]), "video", "config.json")


def load_identity(cfg):
    """读回身份词与人格提示词（没有就返回空串）。"""
    p = identity_path(cfg)
    try:
        with open(p, encoding="utf-8-sig") as f:
            d = json.load(f)
        return {"identity": str(d.get("identity_raw") or ""), "persona": str(d.get("persona") or "")}
    except Exception:  # noqa: BLE001
        return {"identity": "", "persona": ""}


def _load_social_api():
    """懒加载唯一社交账本 API（configure 在未初始化时也可导入）。"""
    if _LIFEKERNEL_DIR not in sys.path:
        sys.path.insert(0, _LIFEKERNEL_DIR)
    from social import resolve_data_root
    from social.seed_defaults import (
        parse_seed_social_facts,
        sanitize_self_persona_text,
        seed_social_ledger,
    )
    return resolve_data_root, parse_seed_social_facts, sanitize_self_persona_text, seed_social_ledger


def _identity_config_path(cfg, data_dir=None):
    if data_dir is None:
        return identity_path(cfg)
    dd = os.path.abspath(os.path.expanduser(os.fspath(data_dir)))
    if os.path.basename(os.path.normpath(dd)).lower() == "video":
        return os.path.join(dd, "config.json")
    return os.path.join(dd, "video", "config.json")


def resolve_social_data_root(data_root=None, data_dir=None):
    """解析社交账本的 data_root，口径与 social.resolve_data_root 一致。

    优先级：显式 data_root > 模块变量 SOCIAL_DATA_ROOT > LYSMOR_DATA_DIR /
    FISH_DATA_ROOT > resolve_data_root 的仓库 data（或 runtime/fish_runtime）。
    只有显式传入 data_dir（或其等价 data_root）时才用它推导根目录；cfg 里的
    data_dir 多为 code/ 或 data/video，不能拿来当账本根目录。
    """
    resolve_data_root = _load_social_api()[0]
    if data_root is not None:
        return resolve_data_root(data_root)
    if SOCIAL_DATA_ROOT:
        return resolve_data_root(SOCIAL_DATA_ROOT)
    if os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT"):
        return resolve_data_root(None)
    if data_dir is not None:
        dd = os.path.abspath(os.path.expanduser(os.fspath(data_dir)))
        if os.path.basename(os.path.normpath(dd)).lower() == "video":
            dd = os.path.dirname(dd)
        return resolve_data_root(dd)
    return resolve_data_root(None)


def save_identity(cfg, identity_raw, persona, *, data_root=None, data_dir=None,
                  owner_name=None, owner_relation=None, owner_address=None,
                  owner_intro=None, root_cfg_path=None):
    """把 self-only 身份词/人格提示词写盘，并把主人/关系/称呼作为初始事实入账本。

    1) identity_raw / persona 经 parse_seed_social_facts + sanitize_self_persona_text
       清理，只保留「她是谁 / 性格 / 边界」，不再携带主人身份、关系或称呼断言；
    2) 解析出的初始事实只在社交账本不存在时由 seed_social_ledger 以 preset 写入；
       账本已存在时（包括主人已纠正过的账本）不改写、不回滚；
    3) 根 config.json 只镜像清理后的 self-only 文本。
    返回 video/config.json 路径（兼容旧调用）。
    """
    (resolve_data_root, parse_seed_social_facts,
     sanitize_self_persona_text, seed_social_ledger) = _load_social_api()

    raw_identity = str(identity_raw or "")
    raw_persona = str(persona or "")
    seed = {"identity_text": "\n".join(x for x in (raw_identity, raw_persona) if x.strip())}
    if owner_name is not None and str(owner_name).strip():
        seed["owner_name"] = str(owner_name).strip()
    if owner_relation is not None and str(owner_relation).strip():
        seed["owner_relation"] = str(owner_relation).strip()
    if owner_address is not None and str(owner_address).strip():
        seed["owner_address"] = str(owner_address).strip()
    if owner_intro is not None and str(owner_intro).strip():
        seed["owner_intro"] = str(owner_intro).strip()

    facts = parse_seed_social_facts(seed)
    identity_clean = (sanitize_self_persona_text(raw_identity, facts)
                      if raw_identity.strip() else "")
    persona_clean = (sanitize_self_persona_text(raw_persona, facts)
                     if raw_persona.strip() else "")

    has_seed_input = bool(raw_identity.strip() or raw_persona.strip()
                          or any(seed.get(k) for k in ("owner_name", "owner_relation",
                                                       "owner_address", "owner_intro")))
    if has_seed_input:
        # 账本根目录必须与运行时读的一方一致；不能用 cfg["data_dir"]（默认 code/）误写层。
        target_root = resolve_social_data_root(data_root=data_root, data_dir=data_dir)
        seed_social_ledger(target_root, seed, facts=facts, apply=True)

    p = _identity_config_path(cfg, data_dir)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    try:
        with open(p, encoding="utf-8-sig") as f:
            d = json.load(f)
    except Exception:  # noqa: BLE001
        d = {}
        try:
            with open(os.path.join(CODE, "video", "config.example.json"), encoding="utf-8-sig") as f:
                d = json.load(f)
        except Exception:  # noqa: BLE001
            d = {}
    d["identity_raw"] = identity_clean
    d["persona"] = persona_clean
    tmp = p + ".tmp-%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    os.replace(tmp, p)
    # 根 config.json 也留一份，方便向导回显（真值以 video/config.json 为准）
    try:
        mirror_path = root_cfg_path if root_cfg_path is not None else CFG_PATH
        root = {}
        if os.path.exists(mirror_path):
            with open(mirror_path, encoding="utf-8-sig") as f:
                root = json.load(f)
        root["identity"] = identity_clean
        root["persona"] = persona_clean
        os.makedirs(os.path.dirname(os.path.abspath(mirror_path)), exist_ok=True)
        mirror_tmp = mirror_path + ".tmp-%d" % os.getpid()
        with open(mirror_tmp, "w", encoding="utf-8") as f:
            json.dump(root, f, ensure_ascii=False, indent=2)
        os.replace(mirror_tmp, mirror_path)
    except Exception:  # noqa: BLE001
        pass
    return p


IDENTITY_META_PROMPT = (
    "你在帮用户把一句简短的身份词扩写成一段只描述「她是谁」的自我人格提示词。\n"
    "要求：\n"
    "1. 用第二人称「你」写她的名字、自我认同、性格、说话习惯与边界；\n"
    "2. 不要写用户是谁、你和用户是什么关系、怎么称呼用户——这些由社交账本单独保存；身份词里出现这类信息也不要复述或扩写；\n"
    "3. 只使用身份词里已有的信息，职业、年龄、经历一律不要编造；\n"
    "4. 语气具体、可执行，避免空泛形容词；\n"
    "5. 总长度 300-600 字，只输出提示词正文，不要标题、不要解释、不要代码块。"
)


def optimize_identity(identity_raw, llm):
    """用使用者自己的 API 把身份词扩写成完整人格提示词。返回提示词正文。"""
    import urllib.request
    identity_raw = str(identity_raw or "").strip()
    if not identity_raw:
        raise ValueError("身份词是空的，先写一段")
    api_key = str((llm or {}).get("api_key") or "").strip()
    if not api_key:
        raise ValueError("还没有填 DeepSeek API Key（在「账号清单」里填，然后重试）")
    base = str((llm or {}).get("base_url") or DEFAULTS["llm"]["base_url"]).rstrip("/")
    model = str((llm or {}).get("model") or "deepseek-chat")
    try:
        _resolve, parse_seed_social_facts, sanitize_self_persona_text, _seed = _load_social_api()
        facts = parse_seed_social_facts({"identity_text": identity_raw})
        prompt_identity = sanitize_self_persona_text(identity_raw, facts)
    except Exception:  # noqa: BLE001
        prompt_identity = identity_raw
    payload = {
        "model": model,
        "temperature": 0.7,
        "messages": [
            {"role": "system", "content": IDENTITY_META_PROMPT},
            {"role": "user", "content": "身份词：\n" + str(prompt_identity)[:2000]},
        ],
    }
    req = urllib.request.Request(
        base + "/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + api_key},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=90) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    text = ((data.get("choices") or [{}])[0].get("message") or {}).get("content") or ""
    text = text.strip()
    if not text:
        raise RuntimeError("API 返回了空内容，换个模型或重试")
    return text


def _rewrite_ports(text, port_pats):
    """两段式改写端口号。

    直接顺序 subn 有个致命缺陷：用户把 8001/8002 对调时，第一次把所有 8001 改成 8002，
    第二次又把所有 8002 改回 8001，结果两个端口都变成 8001。先全部换成占位符、再统一
    落成目标值，才能支持对调与环状重映射。
    """
    if not port_pats:
        return text, 0
    tokens = []
    total = 0
    for idx, (pat, new) in enumerate(port_pats):
        token = "\x00LYSMOR_PORT_%d\x00" % idx
        text, c = pat.subn(token, text)
        total += c
        tokens.append((token, str(new)))
    for token, new in tokens:
        text = text.replace(token, new)
    return text, total


def apply_config(cfg):
    """重写 code/ 占位符，写 config.json 与口令文件。返回 (文件数, 替换处数)。"""
    if not os.path.isdir(CODE):
        raise RuntimeError("没找到 code/ 目录，请在项目根目录运行")

    # 2026-11-26：向导里填了一个新目录时，以前只写 config.json、不建目录，
    # 口令/户型/视频配置全部静默失败，页面却显示“配置完成”。
    dd = str(cfg.get("data_dir") or "").strip()
    if not dd:
        raise RuntimeError("数据目录为空——请在向导里填一个可写目录（例如 D:\\她的数据）")
    try:
        os.makedirs(dd, exist_ok=True)
    except OSError as exc:
        raise RuntimeError("建不了数据目录 %s（%s）——换一个可写目录，别放 Program Files"
                           % (dd, exc)) from exc

    try:
        with open(CFG_PATH, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    except OSError as exc:
        raise RuntimeError("写不了 config.json（%s）——请把整个项目放到可写目录（桌面/文档），"
                           "不要放在 Program Files 或只读盘" % exc) from exc

    repl = [
        ("C:\\你的用户", cfg["user_dir"]),
        ("C:/你的用户", cfg["user_dir"].replace("\\", "/")),
        ("<GATE_TOKEN>", cfg["gate_token"]),
    ]
    port_pats = [(re.compile(r"(?<!\d)%d(?!\d)" % num), str(cfg["ports"][key]))
                 for num, key in PORT_KEY if int(cfg["ports"].get(key, num)) != num]
    n_files = n_repl = 0
    for dp, dn, fns in os.walk(CODE):
        if "__pycache__" in dp:
            continue
        for fn in fns:
            if not fn.lower().endswith(TEXT_EXT):
                continue
            p = os.path.join(dp, fn)
            try:
                raw = open(p, encoding="utf-8").read()
            except Exception:
                continue
            text = raw
            for old, new in repl:
                text = text.replace(old, new)
            text, c = _rewrite_ports(text, port_pats)
            n_repl += c
            if text != raw:
                try:
                    with open(p, "w", encoding="utf-8", newline="") as f:
                        f.write(text)
                except OSError as exc:
                    # 单个文件被占用/只读（杀软、同步盘）不该让整次配置失败
                    print("  ! 跳过写不了的 %s：%s" % (p, str(exc)[:80]))
                    continue
                n_files += 1
                for old, _ in repl:
                    n_repl += raw.count(old)

    gp = os.path.join(cfg["data_dir"], "gate_token.txt")
    try:
        with open(gp, "w", encoding="utf-8") as f:
            f.write(cfg["gate_token"])
    except OSError as exc:
        print("  ! 口令文件没写进数据目录：%s" % exc)

    # 大平层户型：没有 plan.json 就从示例复制一份，用户再按自己家改
    plan = os.path.join(cfg["data_dir"], "houseviz", "plan.json")
    plan_example = os.path.join(CODE, "houseviz", "plan.json.example")
    if os.path.exists(plan_example) and not os.path.exists(plan):
        try:
            import shutil as _sh
            os.makedirs(os.path.dirname(plan), exist_ok=True)
            _sh.copy2(plan_example, plan)
            print("  大平层户型：已从示例复制 plan.json")
        except Exception as exc:  # noqa: BLE001
            print("  ! 户型复制失败：%s" % exc)

    # 视频服务配置：没有 config.json 就从示例复制一份（人设/模型由使用者自己填）
    vcfg = os.path.join(cfg["data_dir"], "video", "config.json")
    vcfg_example = os.path.join(CODE, "video", "config.example.json")
    if os.path.exists(vcfg_example) and not os.path.exists(vcfg):
        try:
            import shutil as _sh
            os.makedirs(os.path.dirname(vcfg), exist_ok=True)
            _sh.copy2(vcfg_example, vcfg)
            print("  视频服务：已从示例复制 config.json")
        except Exception as exc:  # noqa: BLE001
            print("  ! 视频配置复制失败：%s" % exc)
    return n_files, n_repl


def _listening(port):
    s = socket.socket()
    s.settimeout(0.3)
    try:
        s.connect(("127.0.0.1", port))
        s.close()
        return True
    except Exception:
        return False


def _http_ok(port):
    try:
        urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=0.8)
        return True
    except Exception:
        return False


def check_setup():
    """配置体检：返回 [{level: ok|warn|fail, name, detail, hint}, ...]"""
    checks = []

    def add(level, name, detail, hint=""):
        checks.append({"level": level, "name": name, "detail": detail, "hint": hint})

    # 1) config.json
    try:
        cfg = json.load(open(CFG_PATH, encoding="utf-8-sig"))
        add("ok", "config.json", "已生成", "")
    except Exception:
        cfg = None
        add("fail", "config.json", "还没有", "先跑一键配置（可视化：双击 一键配置.cmd）")

    # 2) 占位符替换干净没有
    markers = ("<GATE_TOKEN>",)
    left = []
    for dp, dn, fns in os.walk(CODE):
        if "__pycache__" in dp:
            continue
        for fn in fns:
            if not fn.lower().endswith(TEXT_EXT):
                continue
            try:
                raw = open(os.path.join(dp, fn), encoding="utf-8").read()
            except Exception:
                continue
            for m in markers:
                if m in raw:
                    left.append(fn)
                    break
    if left:
        add("fail", "占位符替换", "还有 %d 个文件没替换" % len(left), "重跑一键配置")
    else:
        add("ok", "占位符替换", "全部完成", "")

    # 3) 数据目录
    dd = (cfg or {}).get("data_dir") or ""
    dd_ok = bool(dd and os.path.isdir(dd))
    add("ok" if dd_ok else "warn", "数据目录", dd or "未设置",
        "" if dd_ok else "目录不存在会自动建；或改 config.json 后重跑配置")

    # 4) Python 版本
    v = sys.version_info
    add("ok" if v[:2] >= (3, 11) else "warn", "Python 版本", "%d.%d.%d" % v[:3],
        "" if v[:2] >= (3, 11) else "需要 3.11+（python.org，勾 Add to PATH）")

    # 5) Ollama 与模型
    models = []
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=3) as r:
            models = [str(m.get("name") or "") for m in json.loads(r.read().decode("utf-8")).get("models") or []]
        missing = [m for m in ("qwen3-vl:4b", "bge-m3")
                   if not any(x == m or x.startswith(m + ":") for x in models)]
        if missing:
            add("warn", "Ollama 模型", "缺 %s" % "、".join(missing), "ollama pull " + "；ollama pull ".join(missing))
        else:
            add("ok", "Ollama 模型", "qwen3-vl:4b + bge-m3 都在", "")
    except Exception:
        add("warn", "Ollama 服务", "11434 连不上", "安装 Ollama 并启动 ollama serve")

    # 6) ffmpeg
    ff = shutil.which("ffmpeg")
    add("ok" if ff else "warn", "ffmpeg", ff or "不在 PATH",
        "" if ff else "装 essentials 构建并把 bin 加进 PATH")

    # 7) 端口（重复 / 被占用）
    ports = (cfg or {}).get("ports") or {}
    used = {}
    for k, pv in ports.items():
        try:
            pv = int(pv)
        except (TypeError, ValueError):
            add("fail", "端口·%s" % k, "不是数字", "改 config.json")
            continue
        if pv in used:
            add("fail", "端口·%s" % k, "和 %s 撞了（都用了 %d）" % (used[pv], pv), "改成不同的端口")
        elif _listening(pv):
            # 在跑 = 大概率是本项目自己的服务（有 HTTP 响应），不算问题
            if _http_ok(pv):
                add("ok", "端口·%s" % k, "%d（本项目的服务在跑）" % pv, "")
            else:
                add("warn", "端口·%s" % k, "%d 被其它软件占用" % pv, "换一个端口，或先停掉占用者")
        else:
            add("ok", "端口·%s" % k, str(pv), "")

    # 8) 关键服务文件
    for name, rel in (("Hub", "hub/server.py"),
                      ("网页聊天", "../runtime/fish_runtime/lifekernel/standalone_webchat.py"),
                      ("生命面板", "lifeviz/server.py"), ("记忆星图", "brainviz/server.py"),
                      ("大平层", "houseviz/server.py")):
        p = os.path.join(CODE, rel)
        exists = os.path.exists(p)
        add("ok" if exists else "fail", name, rel, "" if exists else "文件缺失，检查包是否完整")

    # 9) 大平层户型
    plan = os.path.join(CODE, "houseviz", "plan.json")
    if os.path.exists(plan):
        add("ok", "大平层户型", "plan.json 在", "")
    else:
        add("warn", "大平层户型", "还没有 plan.json", "把 plan.json.example 复制成 plan.json 再改")

    # 10) 口令
    tok = (cfg or {}).get("gate_token") or ""
    tok_ok = bool(tok)
    add("ok" if tok_ok else "fail", "口令", "已设置" if tok_ok else "为空",
        "" if tok_ok else "重跑一键配置（留空会自动生成）")

    # 11) DeepSeek Key
    key = ((cfg or {}).get("llm") or {}).get("api_key") or ""
    if key:
        add("ok", "DeepSeek API Key", "已填写", "")
    else:
        add("warn", "DeepSeek API Key", "还没有填", "向导「③ 大脑」里填；会写进本地 config.json")

    return checks


def ask(label, default):
    if "--non-interactive" in sys.argv:
        return default
    ans = input("%s [默认 %s]：" % (label, default)).strip()
    return ans or default


def main():
    if sys.stdout is not None:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    if "--check" in sys.argv:
        print("== 配置体检 ==")
        fails = warns = 0
        for c in check_setup():
            mark = {"ok": "[OK]  ", "warn": "[WARN]", "fail": "[FAIL]", "info": "[INFO]"}[c["level"]]
            print("%s %-12s %s" % (mark, c["name"], c["detail"]))
            if c["hint"]:
                print("      -> %s" % c["hint"])
            if c["level"] == "fail":
                fails += 1
            elif c["level"] == "warn":
                warns += 1
        print("结果：FAIL=%d WARN=%d" % (fails, warns))
        return 1 if fails else 0

    print("== 一键配置（命令行版） ==")
    print("提示：想要可视化界面，双击 一键配置.cmd 即可。")
    cfg = {
        "data_dir": ask("数据目录", DEFAULTS["data_dir"]),
        "user_dir": ask("用户目录", DEFAULTS["user_dir"]),
        "gate_token": ask("页面口令（留空自动生成）", ""),
        "llm": {
            "provider": "deepseek",
            "api_key": ask("DeepSeek API Key（sk-…，可先留空）", ""),
            "base_url": ask("API 地址", DEFAULTS["llm"]["base_url"]),
            "model": ask("模型", DEFAULTS["llm"]["model"]),
        },
        "ports": {},
    }
    if not cfg["gate_token"]:
        cfg["gate_token"] = secrets.token_urlsafe(18)
        print("  口令已自动生成。")
    print("-- 各服务端口（回车用默认）--")
    for num, key in PORT_KEY:
        cfg["ports"][key] = int(ask("  %s" % key, num))

    n_files, n_repl = apply_config(cfg)
    print("完成：重写 %d 个文件 / %d 处；config.json 与口令已生成。" % (n_files, n_repl))
    print("下一步：docs/setup-checklist.md 第 4 步（启动）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
