# -*- coding: utf-8 -*-
"""Lysmor 本地服务的唯一 LLM 入口：一律走 DSH（宿主 llm 服务），不走外部供应商。

为什么需要这一层：
- 本机有多个 Python 服务要调模型（鱼脑对话、视频通话、视觉网关），以前各自读自己的
  config/api_key/api_base，默认值还是 https://api.deepseek.com —— 即「第二个大脑」。
- 现在统一由 DSH 出模型：插件在宿主里注册了 OpenAI 兼容代理
  /__lysmor-companion/llm/v1（内部调宿主 llm.stream），并把地址与静态 key 写进
  runtime/fish_runtime/llm_config.json。本模块就是那份配置的唯一读取方。

约定：
- 单一只读：本模块绝不写任何配置；写入方是插件（启动自愈 + 「配置 · 模型」页）。
- 找不到配置 / 配置指向非回环地址时**明确报错**，不静默回退到外部供应商。
- 端口会随宿主重启变化（插件启动自愈会更新文件），所以调用方应在每次请求前取端点，
  不要缓存到进程生命周期。
"""
from __future__ import annotations

import json
import os
import urllib.parse

_HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CONFIG = os.path.join(_HERE, "fish_runtime", "llm_config.json")
PROXY_PATH = "/__lysmor-companion/llm/v1"


class DshLlmError(RuntimeError):
    """拿不到 DSH 端点，或端点不是本机回环。"""


def config_path() -> str:
    return os.environ.get("LYSMOR_LLM_CONFIG") or DEFAULT_CONFIG


def _load() -> dict:
    path = config_path()
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        raise DshLlmError("找不到 DSH 模型端点配置：" + path + "（应由 dsh-lysmor-companion 插件写入）")
    except Exception as exc:  # noqa: BLE001
        raise DshLlmError("DSH 模型端点配置不可读：" + path + "：" + str(exc)[:120])


def _loopback(url: str) -> bool:
    try:
        u = urllib.parse.urlparse(url)
    except Exception:  # noqa: BLE001
        return False
    return u.scheme == "http" and (u.hostname or "") in ("127.0.0.1", "localhost", "::1")


def endpoint() -> tuple:
    """返回 (api_base, key)。不是本机 DSH 代理就报错——绝不回退外部供应商。"""
    cfg = _load()
    sources = cfg.get("provider_sources") or []
    src = sources[0] if sources else {}
    base = str(src.get("api_base") or "").rstrip("/")
    keys = src.get("key") or []
    key = str(keys[0] if isinstance(keys, list) and keys else (keys or "")).strip()
    if not base:
        raise DshLlmError("DSH 模型端点配置缺少 api_base：" + config_path())
    if not base.endswith(PROXY_PATH):
        raise DshLlmError("拒绝外部模型端点（本机只允许走 DSH 代理 " + PROXY_PATH + "）：" + base)
    if not _loopback(base):
        raise DshLlmError("拒绝非本机回环的模型端点：" + base)
    if not key:
        raise DshLlmError("DSH 模型端点配置缺少 key：" + config_path())
    return base, key


def base() -> str:
    return endpoint()[0]


def key() -> str:
    return endpoint()[1]


def model(default: str = "") -> str:
    """宿主选定的模型 id；取不到时用调用方给的默认值（仅作占位，端点仍必须有效）。"""
    try:
        cfg = _load()
        for prov in cfg.get("provider") or []:
            mid = str(prov.get("model") or "").strip()
            if mid:
                return mid
    except DshLlmError:
        pass
    return default


def describe() -> dict:
    """给诊断用的只读快照（不含 key 明文长度以外的信息）。"""
    try:
        b, k = endpoint()
        return {"ok": True, "base": b, "key_configured": bool(k), "model": model(), "config": config_path()}
    except DshLlmError as exc:
        return {"ok": False, "error": str(exc), "config": config_path()}
