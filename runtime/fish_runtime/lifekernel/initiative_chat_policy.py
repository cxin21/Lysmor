# -*- coding: utf-8 -*-
"""Chat proactive policy (pure rules, wired via proactive_state).

Defines when the engine would be allowed to replace the old 30-minute timer.
No I/O, no messages, no LLM, no state writes.
"""
from __future__ import annotations

import time

# 参数依据见 docs/research-c-emotion-proactive.md §3：
#  - 每日 1 条：YouGov 2021 仅 6% 接受推广 >1/天；Pi 的 Daily Moment 每天 1 条。
#  - 最小间隔 4h：InterruptMe 显示孤立通知好感是「前 2h 已有 8 条」后那条的 2 倍以上。
#  - 刚说话后 30min 不主动：连续打扰代价最高。
#  - 静默 22:30–08:30：末条 ≤22:30、首条 ≥08:30。
QUIET_START = 22.5
QUIET_END = 8.5
MIN_PROACTIVE_GAP = 14400.0
MAX_PER_DAY = 1
MIN_USER_ACTIVE_GAP = 1800.0
# A#1：状态由 life_tick.integrate() 在读取时按墙钟积分，不再用「文件年龄」拒绝主动。
# 保留常量只为兼容旧调用（默认不启用年龄拒绝）。
MAX_STATE_AGE = 0.0
CHAT_INTENTS = {"continue_topic", "seek_connection"}


def _quiet(now, start=QUIET_START, end=QUIET_END):
    lt = time.localtime(float(now))
    hour = lt.tm_hour + lt.tm_min / 60.0
    if start <= end:
        return start <= hour < end
    return hour >= start or hour < end


def decide(record, *, now, last_proactive_at=0.0, last_user_at=0.0,
           daily_count=0, min_gap=MIN_PROACTIVE_GAP,
           max_per_day=MAX_PER_DAY, quiet_start=QUIET_START,
           quiet_end=QUIET_END, max_state_age=MAX_STATE_AGE):
    """Return {'allow': bool, 'reason': str, 'intent': str|None}.

    Wired through standalone_webchat._engine_proactive_decision; pure rules,
    no I/O, no messages, no state writes.
    """
    now = float(now)
    age = (record or {}).get("state_age_sec")
    if age is not None and float(max_state_age or 0) > 0:
        try:
            if float(age) > float(max_state_age):
                return {"allow": False, "reason": "state_stale", "intent": None}
        except (TypeError, ValueError):
            return {"allow": False, "reason": "state_age_invalid", "intent": None}
    # F-12（2026-12-16）：以前 record 为空也报 asleep——日志会把「读不到状态」当成
    # 「她睡着了」，排障时查错方向（research-c §3.3.2 要求不可算独立命名）。
    if not record:
        return {"allow": False, "reason": "state_uncomputable", "intent": None}
    if (record.get("drives") or {}).get("asleep"):
        return {"allow": False, "reason": "asleep", "intent": None}
    if _quiet(now, quiet_start, quiet_end):
        return {"allow": False, "reason": "quiet_hours", "intent": None}
    if int(daily_count or 0) >= int(max_per_day):
        return {"allow": False, "reason": "daily_budget", "intent": None}
    if last_proactive_at and now - float(last_proactive_at) < float(min_gap):
        return {"allow": False, "reason": "min_gap", "intent": None}
    if last_user_at and now - float(last_user_at) < float(MIN_USER_ACTIVE_GAP):
        return {"allow": False, "reason": "user_just_spoke", "intent": None}
    if not record.get("potential_action"):
        return {"allow": False, "reason": "below_action_threshold", "intent": None}
    chosen = record.get("chosen_intent") or {}
    kind = chosen.get("intent_kind")
    if kind not in CHAT_INTENTS:
        return {"allow": False, "reason": "not_chat_intent", "intent": kind}
    return {"allow": True, "reason": "state_driven", "intent": kind}
