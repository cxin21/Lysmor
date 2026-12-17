# -*- coding: utf-8 -*-
"""主动性引擎 → 自主任务适配层。

当前阶段只做只读判断，不直接执行任何动作。
未来 persona_autonomy 通过本模块决定 eat/drink/rest 是否放行，
但必须显式开启 feature flag，默认不启用。
"""
from __future__ import annotations

import logging
import os
import sys

LOG_RD = logging.getLogger(__name__)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from lifekernel import initiative_engine as ie  # noqa: E402

# 自主任务动作 → 引擎 intent（可多个）
ACTION_TO_INTENTS = {
    "eat": ("seek_food",),
    "drink": ("seek_water",),
    "rest": ("rest",),
}
# activity 没有独立 intent：只在引擎有 potential、醒着、且没有未满足需求时允许。
ACTIVITY_REQUIRES_POTENTIAL = True
NEED_INTENTS = frozenset({"seek_food", "seek_water", "rest"})

_DATA = (os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT")
         or os.environ.get("FISH_ROOT") or ROOT)
PAUSE_FILE = os.path.join(_DATA, "state", "persona", "INITIATIVE_PAUSE")


def _pause_file():
    return os.environ.get("LYSMOR_INITIATIVE_PAUSE_FILE") or PAUSE_FILE


def paused():
    return os.path.isfile(_pause_file())



_WARNED_UNAVAILABLE = []


def read_decision(now=None, state_path=None, chat_db=None):
    """只读计算一次当前意图，供适配层使用。

    记录不可用（缺 life_state、内容为空等）时返回 None 而不是抛异常：
    上层 initiative_chat_policy.decide 对空记录按 state_uncomputable 静默拒绝，
    与「数据缺就不用主动打扰」的既定契约一致。首次告警，之后静默。
    """
    try:
        inp = ie.build_input(state_path=state_path, chat_db=chat_db)
        return ie.evaluate(inp, now=now)
    except (RuntimeError, OSError, ValueError) as exc:
        if not _WARNED_UNAVAILABLE:
            _WARNED_UNAVAILABLE.append(str(exc))
            LOG_RD.warning("主动性决策记录不可用，按 state_uncomputable 处理：%s", exc)
        return None


def allowed_actions(record):
    """从影子记录中提取允许放行的自主动作。

    条件：
      - potential_action 为真
      - 存在对应 intent（不要求它是最高的 chosen）
      - activity 只要求 potential + 醒着，且没有 seek_food/seek_water/rest
        这类未满足需求；有需求时只允许对应的 eat/drink/rest。
    """
    if not record or not record.get("potential_action"):
        return set()
    kinds = {x.get("intent_kind") for x in (record.get("intents") or [])}
    out = set()
    for act, wanted in ACTION_TO_INTENTS.items():
        if any(k in kinds for k in wanted):
            out.add(act)
    drives = record.get("drives") or {}
    if (ACTIVITY_REQUIRES_POTENTIAL and drives and not drives.get("asleep")
            and not (kinds & NEED_INTENTS)):
        out.add("activity")
    return out


def decide(now=None):
    rec = read_decision(now=now)
    return {"record": rec, "allowed": sorted(allowed_actions(rec))}


def takeover_enabled():
    return os.environ.get("LYSMOR_INITIATIVE_TAKEOVER", "").strip().lower() in ("1", "gate")


def gate(action, record, mode):
    """Return (allowed, reason) for one autonomy action.

    mode:
      off / unset -> allowed (old behavior)
      dry         -> allowed, but reason='dry'
      gate / 1    -> only allowed when the engine permits this action
    """
    mode = str(mode or "").strip().lower()
    if mode not in ("dry", "gate", "1"):
        return True, "off"
    if mode == "dry":
        return True, "dry"
    if paused():
        return True, "paused"
    action = str(action or "")
    if action not in ACTION_TO_INTENTS and action != "activity":
        return True, "not_gated"
    # F-15（2026-12-16）：这里以前用「状态文件 300 秒没被写 → stale_state」整段封禁。
    # 但状态是**读时积分**的（life_tick.integrate，A#1），文件年龄只说明「后台没 tick」，
    # 不说明状态不可信 —— 这正是 research-c §0 指出的「把后台有没有推进当成状态是否可信」。
    # 决策侧（chat_policy）的 MAX_STATE_AGE 已经是 0（不做年龄拒绝），这里与之统一。
    if not record or not record.get("potential_action"):
        return False, "no_potential_action"
    return action in allowed_actions(record), "initiative_allowed" if action in allowed_actions(record) else "initiative_blocked"


if __name__ == "__main__":
    import json
    print(json.dumps(decide(), ensure_ascii=False, indent=1, default=str))
