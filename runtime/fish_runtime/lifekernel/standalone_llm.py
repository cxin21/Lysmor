# -*- coding: utf-8 -*-
"""独立 LLM provider 配置解析。

默认 dry-run，不发起任何外部请求、不发送聊天、不写 state/记忆。
--live 才会调用同一 DeepSeek 兼容接口；当前阶段先保留开关，不默认执行。

失败判据：
- 找不到 provider / 模型
- api_base 不是 https
- key 缺失
- dry-run 出现任何网络请求
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

CONFIG = os.environ.get("FISH_LLM_CONFIG") or os.environ.get("FISH_LLM_CONFIG_PRIVATE") or os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "llm_config.json")
STATE = os.path.join(os.environ.get("FISH_ROOT") or os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "lifekernel", "state", "life_state.json")
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from standalone_prompt import build_prompt  # noqa: E402


def _usable(cfg: dict) -> bool:
    """出厂 llm_config.json 是占位符（example.invalid + 空 key），当作不可用。"""
    for src in (cfg.get("provider_sources") or []):
        if not isinstance(src, dict):
            continue
        base = str(src.get("api_base") or "")
        keys = [str(k).strip() for k in (src.get("key") or []) if str(k).strip()]
        if base.startswith("https://") and "example.invalid" not in base and keys:
            return True
    return False


def _derive_from_plain(path: str):
    """llm_config.json 缺失或仍是占位符时，回落到上两级目录的 config.json。

    一键配置只写 config.json 的 llm 段（provider/api_key/base_url/model），而现役聊天
    后端读的是 llm_config.json 的 provider/provider_sources 结构，两者之间没有任何
    写入方衔接。这里做读侧兜底，不改写入方布局。
    """
    plain = None
    for start in (os.path.dirname(os.path.abspath(path)),
                  os.path.dirname(os.path.abspath(__file__))):
        cur = start
        for _ in range(5):
            cand = os.path.join(cur, "config.json")
            if os.path.isfile(cand):
                try:
                    with open(cand, encoding="utf-8-sig") as f:
                        probe = json.load(f)
                except Exception:  # noqa: BLE001
                    probe = None
                if isinstance(probe, dict) and (probe.get("llm") or {}).get("api_key"):
                    plain = probe
                    break
            parent = os.path.dirname(cur)
            if parent == cur:
                break
            cur = parent
        if plain is not None:
            break
    if plain is None:
        return None
    llm = (plain or {}).get("llm") or {}
    base = str(llm.get("base_url") or "").strip().rstrip("/")
    key = str(llm.get("api_key") or "").strip()
    model = str(llm.get("model") or "").strip() or "deepseek-chat"
    if not base.startswith("https://") or "example.invalid" in base or not key:
        return None
    return {
        "default_provider": "lysmor-config",
        "provider": [{"id": "lysmor-config", "provider_source_id": "lysmor-config-source",
                      "model": model, "timeout": 60}],
        "provider_sources": [{"id": "lysmor-config-source", "api_base": base,
                              "key": [key], "enable": True}],
    }


def load_config(path: str) -> dict:
    cfg = None
    try:
        with open(path, encoding="utf-8-sig") as f:
            cfg = json.load(f)
    except OSError:
        cfg = None
    if cfg is not None and not isinstance(cfg, dict):
        raise ValueError("cmd_config 不是 object")
    if isinstance(cfg, dict) and _usable(cfg):
        return cfg
    derived = _derive_from_plain(path)
    if derived is not None:
        return derived
    if isinstance(cfg, dict):
        return cfg
    raise FileNotFoundError(path)


def default_provider_id(cfg: dict) -> str:
    """Pick the configured chat provider instead of a hardcoded model id."""
    explicit = (os.environ.get("LYSMOR_LLM_PROVIDER") or "").strip()
    if explicit:
        return explicit
    configured = str(cfg.get("default_provider") or "").strip()
    if configured:
        return configured
    models = [x for x in (cfg.get("provider") or []) if isinstance(x, dict)]
    ids = [str(x.get("id") or "").strip() for x in models]
    ids = [x for x in ids if x]
    if "deepseek/deepseek-flash" in ids:
        return "deepseek/deepseek-flash"
    if ids:
        return ids[0]
    raise KeyError("没有可用的 provider")


def resolve(cfg: dict, provider_id: str) -> dict:
    models = cfg.get("provider") or []
    sources = {str(x.get("id")): x for x in (cfg.get("provider_sources") or []) if isinstance(x, dict)}
    model = next((x for x in models if str(x.get("id")) == provider_id and isinstance(x, dict)), None)
    if model is None:
        raise KeyError("provider not found: " + provider_id)
    source_id = str(model.get("provider_source_id") or "")
    source = sources.get(source_id)
    if source is None:
        raise KeyError("provider_source not found: " + source_id)
    base = str(source.get("api_base") or "")
    parsed = urllib.parse.urlparse(base)
    if parsed.scheme != "https" or not parsed.netloc:
        raise ValueError("api_base 不是合法 https: " + base)
    keys = source.get("key") or []
    key_present = isinstance(keys, list) and any(str(x).strip() for x in keys)
    return {
        "ok": True,
        "provider_id": provider_id,
        "source_id": source_id,
        "model": model.get("model"),
        "api_base": base,
        "api_host": parsed.netloc,
        "key_present": bool(key_present),
        "timeout": model.get("timeout") or source.get("timeout"),
        "proxy": source.get("proxy") or "",
        "enable": source.get("enable"),
    }


def _key(cfg: dict, source_id: str) -> str:
    for source in (cfg.get("provider_sources") or []):
        if isinstance(source, dict) and str(source.get("id")) == source_id:
            keys = source.get("key") or []
            for key in keys:
                s = str(key or "").strip()
                if s:
                    return s
    raise KeyError("key missing")


def _live(cfg: dict, info: dict, message: str, max_tokens: int) -> int:
    key = _key(cfg, info["source_id"])
    prompt = build_prompt(STATE)
    body = {
        "model": info["model"],
        "messages": [
            {"role": "system", "content": prompt},
            {"role": "user", "content": message},
        ],
        "stream": False,
        "max_tokens": int(max_tokens),
        "temperature": 0.9,
        "top_p": 0.95,
    }
    req = urllib.request.Request(
        info["api_base"].rstrip("/") + "/chat/completions",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={
            "Authorization": "Bearer " + key,
            "Content-Type": "application/json",
        },
    )
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=float(info.get("timeout") or 120)) as resp:
            raw = resp.read()
            status = resp.status
    except urllib.error.HTTPError as exc:
        print(json.dumps({"ok": False, "error": "HTTP %s" % exc.code,
                          "latency_ms": int((time.time() - started) * 1000)},
                         ensure_ascii=False))
        return 4
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)[:200],
                          "latency_ms": int((time.time() - started) * 1000)},
                         ensure_ascii=False))
        return 5
    try:
        obj = json.loads(raw.decode("utf-8"))
        reply = obj["choices"][0]["message"]["content"]
        reply = str(reply or "")
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": "response parse: %s" % exc,
                          "latency_ms": int((time.time() - started) * 1000)},
                         ensure_ascii=False))
        return 6
    print(json.dumps({
        "ok": True,
        "provider_id": info["provider_id"],
        "http_status": status,
        "latency_ms": int((time.time() - started) * 1000),
        "reply_len": len(reply),
        "reply_sha256": hashlib.sha256(reply.encode("utf-8")).hexdigest(),
        "prompt_len": len(prompt),
    }, ensure_ascii=False, indent=1))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", default=CONFIG)
    ap.add_argument("--provider", default="deepseek/deepseek-flash")
    ap.add_argument("--live", action="store_true",
                    help="真正调用同一接口（默认 dry-run）")
    ap.add_argument("--message", default="在吗")
    ap.add_argument("--max-tokens", type=int, default=256)
    args = ap.parse_args()
    try:
        cfg = load_config(args.config)
        info = resolve(cfg, args.provider)
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        return 2
    info["dry_run"] = not args.live
    print(json.dumps(info, ensure_ascii=False, indent=1))
    if args.live:
        return _live(cfg, info, args.message, args.max_tokens)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
