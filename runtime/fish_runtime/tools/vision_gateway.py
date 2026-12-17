# -*- coding: utf-8 -*-
"""Fish vision gateway: official DeepSeek multimodal, no local fallback.

This module is deliberately small and direct:
  image + goal + context -> deepseek-flash -> observation/decision/reply

It does not load Ollama, does not read a local vision model, and never
falls back silently. Callers must handle `ok=False` explicitly.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import threading
import time

import requests

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
import dsh_llm  # noqa: E402  唯一的模型入口：一律走 DSH，绝不回退外部供应商


def _dsh() -> tuple:
    """每次现取 (base, key, model)：宿主重启会换端口，插件自愈会更新端点配置。"""
    return dsh_llm.base(), dsh_llm.key(), dsh_llm.model(os.environ.get("FISH_VISION_MODEL") or "")


def _model() -> str:
    try:
        return _dsh()[2]
    except Exception:  # noqa: BLE001
        return ""
TIMEOUT = float(os.environ.get("FISH_VISION_TIMEOUT", "8"))
MAX_TOKENS = int(os.environ.get("FISH_VISION_MAX_TOKENS", "768"))
RETRIES = 1
LOG_PATH = os.environ.get("FISH_VISION_LOG", r"data\logs\vision_gateway.jsonl")
_LOCK = threading.Lock()


def _rotate_if_needed(path: str, max_bytes: int = 5 * 1024 * 1024) -> None:
    """按天或大小轮转，保留原文件，不丢证据。"""
    try:
        if not os.path.exists(path):
            return
        st = os.stat(path)
        day = time.strftime("%Y-%m-%d", time.localtime(st.st_mtime))
        if day == time.strftime("%Y-%m-%d") and st.st_size < max_bytes:
            return
        dest = path + "." + day
        if os.path.exists(dest):
            dest = dest + "." + str(int(time.time()))
        os.replace(path, dest)
    except Exception:
        pass


def _record(result: dict) -> dict:
    """Metadata-only audit line; never image, prompt, or key."""
    try:
        _rotate_if_needed(LOG_PATH)
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(json.dumps({
                "ts": round(time.time(), 3),
                "source": result.get("source"),
                "goal": result.get("goal"),
                "ok": bool(result.get("ok")),
                "provider": result.get("provider"),
                "model": result.get("model"),
                "latency_ms": result.get("latency_ms"),
                "usage": result.get("usage") or {},
                "error": result.get("error"),
            }, ensure_ascii=False) + "\n")
    except Exception:
        pass
    return result


def _api_key() -> str:
    """视觉也不再持有外部供应商密钥：key 就是 DSH 代理的静态 key。"""
    try:
        return dsh_llm.key()
    except Exception:  # noqa: BLE001
        return ""


_CAP = {"at": 0.0, "ok": False, "why": ""}


def _multimodal_ready() -> tuple:
    """DSH 代理能不能把图片真的送到模型。

    为什么需要：宿主重启前加载的旧版插件会把 image 块过滤掉，模型只看到文字，
    于是回一句「我看不到图片」——调用方拿到 200 会误以为看图成功。旧版插件的
    /health 没有 multimodal 字段，据此判定，失败要说实话而不是伪造观测。
    """
    now = time.time()
    if now - _CAP["at"] < 30:
        return _CAP["ok"], _CAP["why"]
    ok, why = False, "capability_unknown"
    try:
        base, key = dsh_llm.endpoint()
        import urllib.request
        req = urllib.request.Request(base + "/health", headers={"Authorization": "Bearer " + key})
        with urllib.request.urlopen(req, timeout=3) as r:
            data = json.loads(r.read().decode("utf-8"))
        ok = bool(data.get("multimodal"))
        why = "" if ok else "宿主插件版本过旧：重启 DSH 后视觉才会生效"
    except Exception as exc:  # noqa: BLE001
        why = "capability_probe_failed: " + str(exc)[:120]
    _CAP.update({"at": now, "ok": ok, "why": why})
    return ok, why


def _mime(image: bytes) -> str:
    if image[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if image[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    return "image/jpeg"


def _prompt(goal: str, context: dict) -> str:
    goal = (goal or "look").strip()
    ctx = context or {}
    try:
        ctx_text = json.dumps(ctx, ensure_ascii=False)[:3000]
    except Exception:
        ctx_text = str(ctx)[:3000]
    if goal == "game_decide":
        return (
            "你在看电脑游戏画面。结合画面和当前状态，只返回一个 JSON 对象，"
            "字段为 observation（一句描述）、decision（一句动作建议）、confidence（0~1）。"
            "不要解释，不要输出 JSON 以外文字。\n当前状态：" + ctx_text
        )
    if goal == "speak":
        return (
            "你在看摄像头/屏幕画面，是鱼鱼的眼睛。结合画面和当前状态，判断她此刻是否想说话："
            "如果不想说话，只返回 JSON {\"speak\":false}；"
            "如果想说话，返回 JSON {\"speak\":true,\"reply\":\"对屏幕前的人说的话\"}。"
            "不要输出 JSON 以外文字。\n当前状态：" + ctx_text
        )
    if goal == "understand":
        body = (
            "你在看摄像头/屏幕画面，是鱼鱼的眼睛。结合画面和当前状态，"
            "用自然中文直接说你看到了什么、此刻是否值得回应。不要提模型、图片、AI。"
            "\n当前状态：" + ctx_text
        )
        instruction = str((context or {}).get("instruction") or "").strip()
        if instruction:
            body += "\n具体要求：" + instruction
        return body
    body = (
        "你在看摄像头/屏幕画面，是鱼鱼的眼睛。结合画面和当前状态，"
        "用自然中文直接回答或描述；不要说“图片中”、不要提模型。"
        "\n当前状态：" + ctx_text
    )
    instruction = str((context or {}).get("instruction") or "").strip()
    if instruction:
        body += "\n具体要求：" + instruction
    return body


def _post(payload: dict, key: str, timeout: float):
    return requests.post(
        _dsh()[0] + "/chat/completions",
        headers={
            "Authorization": "Bearer " + key,
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=timeout,
    )


def observe(
    image: bytes,
    source: str = "camera",
    goal: str = "look",
    context: dict | None = None,
    deadline_ms: int = 8000,
) -> dict:
    """One multimodal call. Returns a plain dict; never raises for API errors."""
    started = time.time()
    if not image:
        return _record({"ok": False, "provider": "dsh-host", "model": _model(),
                        "error": "empty_image", "latency_ms": 0})
    key = _api_key()
    if not key:
        return _record({"ok": False, "provider": "dsh-host", "model": _model(),
                        "error": "missing_api_key", "latency_ms": 0})
    ready, why = _multimodal_ready()
    if not ready:
        return _record({"ok": False, "provider": "dsh-host", "model": _model(),
                        "error": "multimodal_unavailable", "detail": why, "latency_ms": 0})

    # One in-flight request per process. Callers should skip, not queue.
    if not _LOCK.acquire(blocking=False):
        return _record({"ok": False, "provider": "dsh-host", "model": _model(),
                        "error": "busy", "latency_ms": 0})
    try:
        prompt = _prompt(goal, context or {})
        b64 = base64.b64encode(image).decode("ascii")
        data_url = "data:%s;base64,%s" % (_mime(image), b64)
        attempts = RETRIES + 1
        max_tokens = MAX_TOKENS
        last_error = None
        for attempt in range(attempts):
            payload = {
                "model": _model(),
                "messages": [{
                    "role": "user",
                    "content": [
                        {"type": "text", "text": prompt},
                        {"type": "image_url", "image_url": {"url": data_url}},
                    ],
                }],
                "max_tokens": max_tokens,
                "temperature": 0.2,
            }
            try:
                resp = _post(payload, key, timeout=min(TIMEOUT, max(1.0, deadline_ms / 1000.0)))
            except Exception as exc:  # noqa: BLE001
                last_error = type(exc).__name__ + ": " + str(exc)[:160]
                if attempt + 1 < attempts:
                    time.sleep(0.35)
                    continue
                break
            if resp.status_code != 200:
                last_error = "http_%s: %s" % (resp.status_code, (resp.text or "")[:180])
                if attempt + 1 < attempts:
                    time.sleep(0.35)
                    continue
                break
            try:
                data = resp.json()
            except Exception:
                last_error = "bad_json"
                if attempt + 1 < attempts:
                    continue
                break
            try:
                message = data["choices"][0]["message"]
            except Exception:
                last_error = "bad_response_shape"
                if attempt + 1 < attempts:
                    continue
                break
            content = str(message.get("content") or "").strip()
            reasoning = str(message.get("reasoning_content") or "").strip()
            # deepseek-flash 是 reasoning 模型；预算太小时 content 可能为空。
            # 不清空重试时只是把思考当答案，必须用更高预算重新请求。
            if not content and reasoning and attempt + 1 < attempts:
                max_tokens = max(max_tokens * 2, 1024)
                time.sleep(0.25)
                continue
            if not content:
                last_error = "empty_content"
                break
            parsed = None
            try:
                parsed = json.loads(content)
            except Exception:
                pass
            return _record({
                "ok": True,
                "provider": "dsh-host",
                "model": _model(),
                "source": source,
                "goal": goal,
                "text": content,
                "reply": content,
                "parsed": parsed,
                "usage": data.get("usage") or {},
                "latency_ms": int((time.time() - started) * 1000),
                "error": None,
            })
        return _record({
            "ok": False,
            "provider": "dsh-host",
            "model": _model(),
            "source": source,
            "goal": goal,
            "error": last_error or "unknown",
            "latency_ms": int((time.time() - started) * 1000),
        })
    finally:
        _LOCK.release()


def health() -> dict:
    return {
        "ok": bool(_api_key()),
        "provider": "dsh-host",
        "model": _model(),
        "base_url": _dsh()[0],
        "key_configured": bool(_api_key()),
        "local_fallback": False,
    }


def text_chat(prompt: str, max_tokens: int = 512, timeout: float = 20.0) -> dict:
    """同一官方 DeepSeek key 的文本调用；用于游戏动作选择等非视觉思考。"""
    key = _api_key()
    if not key:
        return {"ok": False, "backend": "cloud", "error": "missing_api_key"}
    payload = {
        "model": _model(),
        "messages": [{"role": "user", "content": str(prompt or "")}],
        "max_tokens": max(512, int(max_tokens)),
        "temperature": 0.2,
    }
    try:
        resp = requests.post(
            _dsh()[0] + "/chat/completions",
            headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"},
            json=payload,
            timeout=timeout,
        )
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "backend": "cloud", "error": str(exc)[:160]}
    if resp.status_code != 200:
        return {"ok": False, "backend": "cloud",
                "error": "http_%s: %s" % (resp.status_code, (resp.text or "")[:180])}
    try:
        data = resp.json()
        text = str(data["choices"][0]["message"].get("content") or "").strip()
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "backend": "cloud", "error": "bad_response: %s" % str(exc)[:120]}
    if not text:
        return {"ok": False, "backend": "cloud", "error": "empty_content"}
    return {"ok": True, "backend": "cloud", "text": text,
            "usage": data.get("usage") or {}}


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--image", required=False)
    ap.add_argument("--goal", default="look")
    ap.add_argument("--prompt", default="")
    args = ap.parse_args()
    if not args.image:
        print(json.dumps(health(), ensure_ascii=False))
        raise SystemExit(0)
    with open(args.image, "rb") as f:
        img = f.read()
    print(json.dumps(observe(img, goal=args.goal, context={"extra": args.prompt}),
                     ensure_ascii=False, indent=2))
