# -*- coding: utf-8 -*-
"""鱼脑桥接辅助端点与 API 门控（新增能力，不改变既有行为）。

设计来源：Yugoo Design Project Lysmor（Kit web_app@1.2）
- INT-001 鱼脑 API 桥 / T-002 lysmor-health / BR-130 FISH_API_TOKEN 门控
- /api/proactive-status：主动循环心跳与活性（QA-015 三态灯）
- /api/today-summary：当日聊天确定性摘要（S-001 快照投喂，提案 P5）

约束：所有函数以路径参数定位数据，不读 standalone_webchat 的模块级常量，
保证 desktop fish_runtime monkey-patch（fish_runtime.py:74-82）下行为正确。
"""
from __future__ import annotations

import hmac
import logging
import os
import sqlite3
import time
from urllib.parse import parse_qs, urlparse

import proactive_state  # 同目录模块；standalone_webchat 已把 lifekernel 目录加入 sys.path

LOG = logging.getLogger("fish.bridge")

_LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _cfg_token():
    return str(os.environ.get("FISH_API_TOKEN") or "").strip()


def _cfg_require():
    return os.environ.get("FISH_API_TOKEN_REQUIRE") == "1"


def _client_ip(handler):
    try:
        return str(handler.client_address[0] or "")
    except Exception:
        return ""


def _request_token(handler):
    """从请求取 token：Authorization: Bearer 优先，其次 X-Fish-Token，最后 ?token=。"""
    auth = str(handler.headers.get("Authorization") or "").strip()
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    xt = str(handler.headers.get("X-Fish-Token") or "").strip()
    if xt:
        return xt
    try:
        vals = parse_qs(urlparse(handler.path).query).get("token") or []
        return str(vals[0]).strip() if vals else ""
    except Exception:
        return ""


def gate(handler):
    """API 门控（BR-130）。返回 None=放行；返回 (code, payload)=拒绝响应。

    默认模式（FISH_API_TOKEN_REQUIRE≠1）：回环来源免口令——本机网页 UI、
    supervisor 健康探测与 INT-001 端点发现协议不受影响；非回环来源必须携带
    有效 token。FISH_API_TOKEN_REQUIRE=1 时所有请求必须携带 token，服务端
    未配置 token 时 fail-closed（503）。/api/health 由调用方在门控前放行。
    """
    tok = _cfg_token()
    if _cfg_require():
        if not tok:
            return (503, {"ok": False,
                          "error": "FISH_API_TOKEN_REQUIRE=1 但服务端未配置 FISH_API_TOKEN"})
        req = _request_token(handler)
        if req and hmac.compare_digest(req, tok):
            return None
        return (403, {"ok": False, "error": "invalid token"})
    if _client_ip(handler) in _LOOPBACK:
        return None
    req = _request_token(handler)
    if tok and req and hmac.compare_digest(req, tok):
        return None
    return (403, {"ok": False, "error": "unauthorized"})


def pro_tick(state_path):
    """主动循环心跳：每轮写 last_tick_at（T-002/QA-015 判活依据）。

    自身不抛异常——心跳失败只告警，绝不把主动循环打死。
    """
    try:
        try:
            st = proactive_state.load_state(state_path)
        except (FileNotFoundError, ValueError):
            st = {}
        if not isinstance(st, dict):
            st = {}
        st["last_tick_at"] = time.time()
        proactive_state.save_state(state_path, st)
    except Exception as exc:  # noqa: BLE001
        try:
            LOG.warning("pro_tick 失败：%s", exc)
        except Exception:
            pass


def proactive_status(state_path, live_secs=None):
    """/api/proactive-status 响应体：主动性活性（绿/黄判定依据）。

    live = last_tick_at 距今 ≤ live_secs（默认 90 秒，FISH_PROACTIVE_LIVE_SECS
    可调）；last_at 仅展示（真实发送时刻，频度受每日 4 条与 1800 秒最小间隔
    约束），不参与判活。
    """
    if live_secs is None:
        try:
            live_secs = float(os.environ.get("FISH_PROACTIVE_LIVE_SECS") or 90.0)
        except ValueError:
            live_secs = 90.0
    now = time.time()
    try:
        st = proactive_state.load_state(state_path)
        if not isinstance(st, dict):
            st = {}
    except Exception as exc:  # noqa: BLE001
        # D-17: 以前静默吞掉——状态读不出来时 proactive-status 显示「不在」，没人知道是读失败。
        try:
            LOG.warning('proactive state 读取失败（按空状态返回）：%s', str(exc)[:160])
        except Exception:  # noqa: BLE001
            pass
        st = {}

    def _f(v):
        try:
            return float(v) if v is not None else None
        except (TypeError, ValueError):
            return None

    tick = _f(st.get("last_tick_at"))
    return {
        "ok": True,
        "live": bool(tick is not None and (now - tick) <= live_secs),
        "last_tick_at": tick,
        "last_at": _f(st.get("last_at")),
        "threshold_secs": live_secs,
        "proactive_disabled": os.environ.get("FISH_DISABLE_PROACTIVE") == "1",
        "now": now,
    }


def today_summary(store_path, limit_text=120):
    """/api/today-summary 响应体（提案 P5）：当日聊天确定性摘要。

    只读 STORE=standalone_chat.db 的 messages 表（表列 id/session_id/role/
    content/ts，standalone_webchat.py:164）；不写任何数据。缺库/缺表按空
    摘要返回，不抛异常。
    """
    day = time.strftime("%Y-%m-%d", time.localtime())
    turns = user_n = asst_n = 0
    first_user = ""
    last_assistant = ""
    rows = []
    try:
        uri = "file:" + str(store_path).replace("\\", "/") + "?mode=ro"
        con = sqlite3.connect(uri, uri=True)
        try:
            rows = list(con.execute(
                "select role, content, ts from messages order by rowid asc"))
        finally:
            con.close()
    except sqlite3.Error as exc:
        LOG.debug("today-summary 只读失败（按空摘要返回）：%s", exc)
        rows = []
    for role, content, ts in rows:
        try:
            d = time.strftime("%Y-%m-%d", time.localtime(float(ts)))
        except (TypeError, ValueError):
            continue
        if d != day:
            continue
        turns += 1
        text = str(content or "")
        if role == "user":
            user_n += 1
            if not first_user:
                first_user = text[:limit_text]
        elif role == "assistant":
            asst_n += 1
            last_assistant = text[:limit_text]
    return {
        "ok": True,
        "date": day,
        "turns": turns,
        "user_messages": user_n,
        "assistant_messages": asst_n,
        "first_user": first_user,
        "last_assistant": last_assistant,
    }
