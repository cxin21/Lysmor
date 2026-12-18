# -*- coding: utf-8 -*-
"""主动消息后果分类（纯函数）。

由 OutcomeTracker 调用；不直接写状态、不发消息。
只回答：
  - 本次主动消息是被回应、被忽略、被打断，还是仍在等待
  - 如果接入，建议的生理/行为反馈是什么
"""
from __future__ import annotations

from typing import Any

PENDING = "pending"
REPLIED = "replied"
IGNORED = "ignored"
INTERRUPTED = "interrupted"


def _num(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def classify(
    pending: dict,
    *,
    now: float,
    user_replied_at: float | None = None,
    interrupted_at: float | None = None,
    # F-16：观察窗与 outcome_tracker.REPLY_WINDOW 对齐（原 600s —— 十分钟没回就判忽略太急）。
    reply_window: float = 6 * 3600.0,
) -> dict:
    """分类一条待处理主动消息。

    pending 至少包含 sent_at、id；其余字段原样带回。
    """
    if not isinstance(pending, dict):
        raise TypeError("pending must be dict")
    sent_at = _num(pending.get("sent_at"))
    if sent_at <= 0:
        raise ValueError("pending.sent_at required")
    now = float(now)
    window = max(1.0, _num(reply_window, 6 * 3600.0))

    status = PENDING
    if interrupted_at is not None and _num(interrupted_at) >= sent_at:
        status = INTERRUPTED
    elif user_replied_at is not None and _num(user_replied_at) >= sent_at:
        if _num(user_replied_at) - sent_at <= window:
            status = REPLIED
        else:
            status = IGNORED
    elif now - sent_at > window:
        status = IGNORED

    return {
        "id": pending.get("id"),
        "sent_at": sent_at,
        "status": status,
        "age_sec": round(max(0.0, now - sent_at), 1),
        "window_sec": window,
        "intent": pending.get("intent"),
    }


def feedback(status: str) -> dict:
    """返回建议反馈；调用方决定是否走正式 writer。"""
    status = str(status or "").lower()
    # 只给方向/幅度，不直接写 life_state。
    table = {
        REPLIED: {
            "oxytocin": 0.04,
            "loneliness": -0.06,
            "clinginess": 0.02,
            "cortisol": -0.02,
            "next_chat_multiplier": 1.15,
            "next_silent_multiplier": 0.95,
        },
        # F-16（2026-12-16，research-c §3.3.5 硬点）：没被回不是「被伤害」。
        # 以前这里写 sadness +0.04 / cortisol +0.03 / loneliness +0.02 ——
        # 把「被忽略」变成她的委屈来源，正是研究禁止的内疚诱导燃料（而且现役
        # LYSMOR_OUTCOME_APPLY=1 会把这条真的写进她的状态）。
        # 正确语义：**退让**不是惩罚——她理解成「用户在忙」，行为上更安静、
        # 下次更少主动；情绪上不扣分（所以下面只有行为乘子，没有情绪增量）。
        IGNORED: {
            "next_chat_multiplier": 0.75,
            "next_silent_multiplier": 1.20,
        },
        INTERRUPTED: {
            "cortisol": 0.01,
            "next_chat_multiplier": 0.55,
            "next_silent_multiplier": 1.30,
        },
        PENDING: {
            "next_chat_multiplier": 1.0,
            "next_silent_multiplier": 1.0,
        },
    }
    if status not in table:
        status = PENDING
    return {"status": status, **table[status]}


def preview_state(state: dict, status: str) -> dict:
    """只计算反馈后的候选数值；不写 state、不接管 writer。"""
    if not isinstance(state, dict):
        raise TypeError("state must be dict")
    fb = feedback(status)
    out = dict(state)
    before = {}
    for key in ("oxytocin", "loneliness", "clinginess", "sadness", "cortisol"):
        if key in fb and fb[key]:
            before[key] = float(out.get(key) or 0.0)
            out[key] = max(0.0, min(1.0, before[key] + float(fb[key])))
    return {
        "status": fb["status"],
        "before": before,
        "after": {k: round(float(out.get(k) or 0.0), 4)
                  for k in ("oxytocin", "loneliness", "clinginess", "sadness", "cortisol")},
        "next_chat_multiplier": fb["next_chat_multiplier"],
        "next_silent_multiplier": fb["next_silent_multiplier"],
        "applied": False,
    }


def weight_multipliers(status: str) -> tuple[float, float]:
    """给 arbiter 用的 (chat_multiplier, silent_multiplier)。"""
    fb = feedback(status)
    return (float(fb.get("next_chat_multiplier", 1.0)),
            float(fb.get("next_silent_multiplier", 1.0)))
