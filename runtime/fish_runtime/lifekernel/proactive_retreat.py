# -*- coding: utf-8 -*-
"""主动消息的「退让阶梯」状态机（research-c §3.3.5）。

目的（人话）：没被回，她要把这件事解释成「他忙」，并**用行为证明**这个解释——
少说话、安静几天，而不是发消息质问。退让不是惩罚，也不写进情绪（§3.3.5 硬点）。

| 状态 | 触发 | 行为 | 退出 |
| --- | --- | --- | --- |
| normal | 默认 | 1 条/天 | — |
| cool_1 | 1 条未回且当日已主动过 | 当日不再主动 | 用户回复，或次日 |
| silent_48 | 连续 2 条未回 | 48h 不主动 | 到期回 normal（须有真实由头） |
| silent_7d | 连续 3 条未回 | 7 天不主动 | 到期回 normal（不降级到 0） |
| dnd | 用户说「在忙/别发/晚点说/静音」 | 24h 不主动 | 用户主动开口，或到期 |
| reset | 用户主动发起对话 | 计数清零回 normal | — |

本模块只做状态与判定，不做 IO 之外的事（不写情绪、不发消息）。
"""
from __future__ import annotations

import json
import os
import time

NORMAL = "normal"
COOL_1 = "cool_1"
SILENT_48 = "silent_48"
SILENT_7D = "silent_7d"
DND = "dnd"

SILENT_48_SECONDS = 48 * 3600.0
SILENT_7D_SECONDS = 7 * 24 * 3600.0
DND_SECONDS = 24 * 3600.0


def _empty() -> dict:
    return {"level": NORMAL, "ignored_streak": 0, "until": 0.0,
            "reason": "", "updated_at": 0.0}


def load(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            st = json.load(f)
        if not isinstance(st, dict):
            return _empty()
        out = _empty()
        out.update({k: st[k] for k in out if k in st})
        return out
    except (OSError, ValueError):
        return _empty()


def save(path: str, st: dict) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


def _next_midnight(now: float) -> float:
    lt = time.localtime(now)
    next_day = time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday + 1, 0, 0, 0, 0, 0, -1))
    return float(next_day)


def on_ignored(st: dict, now: float, *, gap_ok: bool = True) -> dict:
    """一次「发了但没回」：按连续次数升级。gap_ok=False（同一轮重复上报）时不重复计数。"""
    out = dict(st or _empty())
    if gap_ok:
        out["ignored_streak"] = int(out.get("ignored_streak") or 0) + 1
    streak = int(out.get("ignored_streak") or 0)
    if streak >= 3:
        out.update(level=SILENT_7D, until=float(now) + SILENT_7D_SECONDS, reason="3 连未回")
    elif streak == 2:
        out.update(level=SILENT_48, until=float(now) + SILENT_48_SECONDS, reason="2 连未回")
    elif streak == 1:
        # cool_1：当日不再主动（到次日零点为止）
        out.update(level=COOL_1, until=_next_midnight(now), reason="一条未回，当日收声")
    out["updated_at"] = float(now)
    return out


def on_replied(st: dict, now: float) -> dict:
    """被回了：清零回 normal（§3.3.5 reset）。"""
    out = _empty()
    out["updated_at"] = float(now)
    return out


def on_user_initiated(st: dict, now: float) -> dict:
    """用户主动开口：同样清零（dnd 也解除）。"""
    return on_replied(st, now)


def on_dnd(st: dict, now: float, seconds: float = DND_SECONDS) -> dict:
    """用户说「在忙/别发」，24 小时不主动（或用户指定时长）。"""
    out = dict(st or _empty())
    out.update(level=DND, until=float(now) + max(60.0, float(seconds)), reason="用户要求安静")
    out["updated_at"] = float(now)
    return out


def blocked(st: dict, now: float) -> tuple[bool, str]:
    """返回 (是否被退让锁挡住, 理由)。到期自动视为 normal。"""
    level = str((st or {}).get("level") or NORMAL)
    until = float((st or {}).get("until") or 0.0)
    if level == NORMAL:
        return False, ""
    if until and float(now) < until:
        return True, "retreat_%s" % level
    return False, ""


def dnd_intent(text: str) -> bool:
    """识别「用户要求安静」的表达。宁可漏判，不可误判。

    为什么不能只查「在忙」："今天在忙什么呢" 是关心，不是叫我闭嘴——
    误判会让她真的 24 小时不说话（比不判更糟）。所以：
      A. 明确的请求词（别发/不要发/静音/晚点说/稍后说/先别/别打扰）→ 命中；
      B. 「在忙」只有在**短句陈述**（≤12 字且不是问句）时才算。
    """
    t = str(text or "").strip()
    if not t:
        return False
    strong = ("别发", "不要发", "静音", "晚点说", "稍后说", "先别", "别打扰")
    if any(k in t for k in strong):
        return True
    if "在忙" in t:
        is_question = t.rstrip(" ")[-1:] in ("？", "?") or "吗" in t or "呢" in t or "什么" in t
        return (len(t) <= 12) and not is_question
    return False
