# -*- coding: utf-8 -*-
"""TA画画：ComfyUI 出成品，再生成笔画过程视频，并写入画廊索引。

B 方案：
- 画廊/成品：ComfyUI 的完整手绘风成图
- 网页：先发笔画过程视频，再发成品
- 过程是笔画回放，不冒充“AI 逐笔生成”
"""
from __future__ import annotations

import argparse
import json
import os
import random
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent.parent                      # <repo>/code/art → <repo>
DATA_DIR = Path(os.environ.get("LYSMOR_DATA_DIR") or (REPO / "data"))
# 2026-12-16：产物必须和读它的地方同根。以前写 code/art/gallery，而 8002 画廊与鱼脑
# /art/<file> 都读 data/art/gallery —— ComfyUI 装好了画也永远不出现。现在按同一约定解析。
GALLERY = Path(os.environ.get("LYSMOR_GALLERY") or (DATA_DIR / "art" / "gallery"))
PROCESS = Path(os.environ.get("LYSMOR_ART_PROCESS") or (GALLERY.parent / "process"))
GALLERY.mkdir(parents=True, exist_ok=True)
PROCESS.mkdir(parents=True, exist_ok=True)


class ComfyUnavailable(RuntimeError):
    """生图后端不可用：带可读原因 + 修复提示。CLI 转成 JSON，绝不吐异常栈给调用方。"""

    def __init__(self, error: str, hint: str = ""):
        super().__init__(error)
        self.error = error
        self.hint = hint


def _load_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return None


def plugin_config_path() -> Path:
    """插件自有配置（dsh 插件是基座）：~/.dsh/lysmor-companion/config.json 的 art 段。"""
    d = os.environ.get("LYSMOR_COMPANION_DIR") or os.path.join(os.path.expanduser("~"), ".dsh", "lysmor-companion")
    return Path(d) / "config.json"


def art_config() -> dict:
    """出画后端配置，优先级：环境变量 > 插件配置 art 段 > 仓库 config.json art 段。"""
    cfg: dict = {}
    for path in (plugin_config_path(), REPO / "config.json"):
        data = _load_json(path)
        if isinstance(data, dict) and isinstance(data.get("art"), dict):
            cfg = {**data["art"], **cfg}      # 先读到的（插件）优先
    env_map = {
        "apiBase": "LYSMOR_COMFY_API",
        "model": "LYSMOR_COMFY_MODEL",
        "comfyRoot": "LYSMOR_COMFY_ROOT",
        "comfyMain": "LYSMOR_COMFY_MAIN",
        "comfyPy": "LYSMOR_COMFY_PY",
        "comfyOut": "LYSMOR_COMFY_OUT",
        "comfyIn": "LYSMOR_COMFY_IN",
        "extraModelPaths": "LYSMOR_COMFY_EXTRA_PATHS",
        "checkpoint": "LYSMOR_COMFY_CHECKPOINT",
    }
    for key, env in env_map.items():
        val = os.environ.get(env)
        if val:
            cfg[key] = val
    return cfg


def _opt_path(value):
    return Path(value) if value else None


ART = art_config()
API = str(ART.get("apiBase") or "http://127.0.0.1:8188").rstrip("/")
MODEL = str(ART.get("model") or "animagine-xl-4.0.safetensors")
COMFY_ROOT = _opt_path(ART.get("comfyRoot"))
COMFY_MAIN = _opt_path(ART.get("comfyMain")) or (COMFY_ROOT / "ComfyUI" / "main.py" if COMFY_ROOT else None)
COMFY_PY = _opt_path(ART.get("comfyPy")) or (COMFY_ROOT / "ComfyUI" / ".venv" / "Scripts" / "python.exe" if COMFY_ROOT else None)
EXTRA_PATHS = _opt_path(ART.get("extraModelPaths"))
COMFY_OUT = _opt_path(ART.get("comfyOut"))
COMFY_IN = _opt_path(ART.get("comfyIn"))
CHECKPOINT = _opt_path(ART.get("checkpoint"))
COMFY_LOG = DATA_DIR / "logs" / "comfyui-art.log"
API_PORT = int(urllib.parse.urlparse(API).port or 8188)

NEG = (
    "lowres, bad anatomy, bad hands, extra fingers, fewer fingers, missing fingers, "
    "extra limbs, malformed hands, watermark, text, signature, logo, nsfw, blurry, "
    "jpeg artifacts, ugly, deformed"
)
QUALITY = "masterpiece, best quality, very aesthetic, absurdres"
STYLE = (
    "hand-drawn, traditional media, watercolor, colored pencil, ink sketch lines, "
    "visible paper texture, gentle imperfect linework, soft natural lighting"
)
CHAR = (
    "1girl, solo, blue hair, long wavy hair, blue eyes, navy blue maid dress, "
    "white apron with small whale emblem, white frilled headdress, blue hair ribbon, "
    "blue whale tail, ahoge"
)

_server_proc: subprocess.Popen | None = None


def _get_json(path: str, timeout: float = 10.0):
    with urllib.request.urlopen(API + path, timeout=timeout) as r:
        return json.load(r)


def _post_json(path: str, payload: dict, timeout: float = 30.0):
    req = urllib.request.Request(
        API + path,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as r:
        raw = r.read()
    return json.loads(raw) if raw else {}


def _server_up() -> bool:
    try:
        _get_json("/system_stats", timeout=4)
        return True
    except Exception:
        return False


def backend_status() -> dict:
    """只读：生图后端此刻能不能用。给 CLI --check 与插件预检用（不启动任何进程）。"""
    if _server_up():
        return {"ok": True, "running": True, "api": API, "model": MODEL}
    missing = []
    if COMFY_MAIN is None or not COMFY_MAIN.exists():
        missing.append("ComfyUI main.py（art.comfyRoot 或 art.comfyMain）")
    if COMFY_PY is None or not COMFY_PY.exists():
        missing.append("ComfyUI 的 python（art.comfyPy 或 art.comfyRoot）")
    if missing:
        return {
            "ok": False, "running": False, "api": API, "model": MODEL,
            "error": "生图后端未配置：" + "、".join(missing),
            "hint": "DSH 插件配置 → 出画后端：把 ComfyUI 安装根目录填到 art.comfyRoot；"
                    "或自行启动 ComfyUI 监听 " + API + " 后重试。",
        }
    if CHECKPOINT is not None and not CHECKPOINT.exists():
        return {
            "ok": False, "running": False, "api": API, "model": MODEL,
            "error": "模型文件不存在：" + str(CHECKPOINT),
            "hint": "检查 art.checkpoint / art.model 是否与实际模型一致。",
        }
    return {"ok": True, "running": False, "api": API, "model": MODEL}


def ensure_comfy() -> bool:
    """返回 True 表示这次是脚本自己启动的。"""
    global _server_proc
    if _server_up():
        return False
    status = backend_status()
    if not status.get("ok"):
        raise ComfyUnavailable(str(status.get("error") or "生图后端不可用"),
                               str(status.get("hint") or ""))
    COMFY_LOG.parent.mkdir(parents=True, exist_ok=True)
    log = open(COMFY_LOG, "a", encoding="utf-8", buffering=1)
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    cmd = [
        str(COMFY_PY), str(COMFY_MAIN),
        "--listen", "127.0.0.1", "--port", str(API_PORT),
        "--preview-method", "none",
        "--disable-auto-launch",
        "--disable-all-custom-nodes",
    ]
    if EXTRA_PATHS is not None:
        cmd += ["--extra-model-paths-config", str(EXTRA_PATHS)]
    if COMFY_OUT is not None:
        cmd += ["--output-directory", str(COMFY_OUT)]
    if COMFY_IN is not None:
        cmd += ["--input-directory", str(COMFY_IN)]
    _server_proc = subprocess.Popen(
        cmd,
        cwd=str(COMFY_MAIN.parent),
        stdout=log,
        stderr=subprocess.STDOUT,
        env=env,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    for _ in range(120):
        if _server_up():
            return True
        if _server_proc.poll() is not None:
            raise RuntimeError("ComfyUI 启动失败，见 " + str(COMFY_LOG))
        time.sleep(1)
    raise RuntimeError("ComfyUI 启动超时")


def stop_comfy(started: bool) -> None:
    global _server_proc
    try:
        _post_json("/free", {"unload_models": True, "free_memory": True})
    except Exception:
        pass
    if started and _server_proc is not None:
        try:
            subprocess.run(
                ["taskkill", "/PID", str(_server_proc.pid), "/T", "/F"],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                timeout=15,
            )
        except Exception:
            try:
                _server_proc.terminate()
            except Exception:
                pass
        _server_proc = None


def _local_python() -> str:
    """跑本地脚本（stroke_paint.py）用的解释器：优先 ComfyUI 的（依赖齐），否则当前解释器。"""
    if COMFY_PY is not None and COMFY_PY.exists():
        return str(COMFY_PY)
    return sys.executable


def workflow(prompt: str, seed: int) -> dict:
    return {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": MODEL}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": NEG, "clip": ["1", 1]}},
        "4": {"class_type": "EmptyLatentImage", "inputs": {"width": 768, "height": 1024, "batch_size": 1}},
        "5": {
            "class_type": "KSampler",
            "inputs": {
                "seed": seed, "steps": 28, "cfg": 5.5,
                "sampler_name": "euler_ancestral", "scheduler": "normal",
                "denoise": 1.0, "model": ["1", 0],
                "positive": ["2", 0], "negative": ["3", 0], "latent_image": ["4", 0],
            },
        },
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"filename_prefix": "companion_art", "images": ["6", 0]}},
    }


def _wait_job(prompt_id: str, timeout: float = 600.0) -> dict:
    start = time.time()
    while time.time() - start < timeout:
        h = _get_json("/history/" + urllib.parse.quote(prompt_id))
        if prompt_id in h:
            return h[prompt_id]
        time.sleep(1)
    raise TimeoutError("ComfyUI 出图超时")


def _download(image: dict, target: Path) -> None:
    q = urllib.parse.urlencode({
        "filename": image["filename"],
        "subfolder": image.get("subfolder", ""),
        "type": image.get("type", "output"),
    })
    with urllib.request.urlopen(API + "/view?" + q, timeout=90) as r:
        target.write_bytes(r.read())


def _pick_mood() -> tuple[str, dict]:
    data_dir = os.environ.get("LYSMOR_DATA_DIR") or r"data"
    path = Path(data_dir) / "state" / "mood_state.json"
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        state = {}
    if not isinstance(state, dict) or not state:
        try:
            state = json.loads((Path(data_dir) / "lifekernel" / "state" / "life_state.json").read_text(encoding="utf-8"))
        except Exception:
            return "calm", {}
    if not isinstance(state, dict):
        return "calm", {}
    v = float(state.get("valence", 0) or 0)
    sad = float(state.get("sadness", 0) or 0)
    anger = float(state.get("anger", 0) or 0)
    fear = float(state.get("fear", 0) or 0)
    if v >= 0.15 and sad < 0.45 and anger < 0.35 and fear < 0.45:
        mood = "good"
    elif v <= -0.12 or sad >= 0.5 or anger >= 0.4 or fear >= 0.5:
        mood = "bad"
    else:
        mood = "calm"
    return mood, state


def _append_index(item: dict) -> None:
    path = GALLERY / "index.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            data = [data]
        if not isinstance(data, list):
            data = []
    except Exception:
        data = []
    data.append(item)
    data = data[-200:]
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def generate(idea: str, title: str = "", source: str = "webchat") -> dict:
    started = ensure_comfy()
    try:
        art_id = time.strftime("%Y%m%d-%H%M%S") + "-" + str(random.randint(100, 999))
        seed = random.randint(1, 2**31 - 1)
        # 2026-11-07：scene: 前缀 → 画"不是她"的东西（食物/房间/窗外/梦），不拼角色
        if str(idea).startswith("scene:"):
            _body = str(idea)[len("scene:"):].strip()
            prompt = f"{QUALITY}, {STYLE}, {_body}, detailed composition"
        else:
            prompt = f"{QUALITY}, {STYLE}, {CHAR}, {idea}, detailed composition"
        res = _post_json("/prompt", {"prompt": workflow(prompt, seed), "client_id": "companion-art"})
        if res.get("node_errors"):
            raise RuntimeError("工作流错误：" + json.dumps(res["node_errors"], ensure_ascii=False)[:400])
        pid = res["prompt_id"]
        hist = _wait_job(pid)
        images = hist.get("outputs", {}).get("7", {}).get("images", [])
        if not images:
            raise RuntimeError("没有拿到图片：" + json.dumps(hist, ensure_ascii=False)[:500])

        final = GALLERY / f"{art_id}_final.png"
        _download(images[0], final)

        raw_video = PROCESS / f"{art_id}_raw.mp4"
        stroke_final = PROCESS / f"{art_id}_stroke.png"
        subprocess.run(
            [
                _local_python(), str(ROOT / "stroke_paint.py"),
                str(final),
                "--out", str(stroke_final),
                "--video", str(raw_video),
                "--no-lines",
            ],
            check=True,
            timeout=600,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        h264 = raw_video.with_name(raw_video.stem + "_h264.mp4")
        process = PROCESS / f"{art_id}_process.mp4"
        if h264.exists():
            shutil.copy2(h264, process)
        elif raw_video.exists():
            shutil.copy2(raw_video, process)
        else:
            raise RuntimeError("没有生成过程视频")

        mood, state = _pick_mood()
        item = {
            "id": art_id,
            "created": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "title": title or idea[:24],
            "idea": idea,
            "prompt": prompt,
            "seed": seed,
            "image": str(final),
            "process": str(process),
            "source": source,
            "mood": mood,
            "caption": title or idea[:40],
            "mood_valence": round(float(state.get("valence", 0) or 0), 3),
        }
        _append_index(item)
        return item
    finally:
        stop_comfy(started)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--idea", default="")
    ap.add_argument("--title", default="")
    ap.add_argument("--source", default="webchat")
    ap.add_argument("--check", action="store_true", help="只报告生图后端状态，不出图")
    args = ap.parse_args()
    if args.check:
        status = backend_status()
        print(json.dumps(dict(status, ok=bool(status.get("ok"))), ensure_ascii=False))
        sys.exit(0 if status.get("ok") else 2)
    if not args.idea.strip():
        print(json.dumps({"ok": False, "error": "缺少 --idea（画什么）"}, ensure_ascii=False))
        sys.exit(2)
    try:
        item = generate(args.idea, args.title, args.source)
    except ComfyUnavailable as exc:
        # 后端不可用是环境事实，不是崩溃：输出一行 JSON，调用方（鱼脑/插件）直接展示。
        print(json.dumps({"ok": False, "error": exc.error, "hint": exc.hint}, ensure_ascii=False))
        sys.exit(2)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)[:300]}, ensure_ascii=False))
        sys.exit(1)
    print(json.dumps(dict(item, ok=True), ensure_ascii=False))


if __name__ == "__main__":
    main()
