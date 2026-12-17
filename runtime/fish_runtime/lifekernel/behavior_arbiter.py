# -*- coding: utf-8 -*-
"""行为仲裁器。

纯计算：输入引擎 record + 最近结果，输出候选权重和选择。
由 standalone_webchat 的 proactive 路径调用。

设计边界：
  - 候选只包含聊天相关的 continue_topic / seek_connection / stay_silent
  - 权重只用于内部选择和日志
  - 不产生 intent/reason 提示词
"""
from __future__ import annotations

import math
import random
from typing import Any

CHAT_ACTIONS = ("continue_topic", "seek_connection")
SILENT = "stay_silent"


def _clamp(x: float, lo: float = 0.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, float(x)))


def _num(value: Any, default: float = 0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return float(default)


def _gumbel(rng: random.Random) -> float:
    u = rng.random()
    u = max(1e-9, min(1.0 - 1e-9, u))
    return -math.log(-math.log(u))


def _softmax(scores: dict[str, float], temperature: float) -> dict[str, float]:
    if not scores:
        return {}
    t = max(0.05, float(temperature))
    top = max(scores.values())
    exps = {k: math.exp((v - top) / t) for k, v in scores.items()}
    total = sum(exps.values()) or 1.0
    return {k: exps[k] / total for k in scores}


def candidate_weights(
    record: dict,
    *,
    last_action: str = "",
    ignored_count: int = 0,
    outcome_chat_multiplier: float = 1.0,
    outcome_silent_multiplier: float = 1.0,
) -> dict[str, float]:
    """根据引擎 record 生成候选基础权重（未加随机项）。"""
    if not isinstance(record, dict):
        raise TypeError("record must be dict")

    appraisal = record.get("appraisal") or {}
    social = _clamp(_num(appraisal.get("social_deficit")))
    fatigue = _clamp(_num(appraisal.get("fatigue")))
    ignored = max(0, int(ignored_count or 0))

    weights: dict[str, float] = {}

    for intent in record.get("intents") or []:
        kind = str(intent.get("intent_kind") or "")
        if kind not in CHAT_ACTIONS:
            continue
        urgency = _clamp(_num(intent.get("urgency")))
        # 引擎给出的 urgency 是主权重；加一点基准，避免极低 urgency 完全无声。
        weight = 0.55 + 1.80 * urgency
        # 饱和：刚做过同一个动作，重复冲动下降。
        if last_action == kind:
            weight *= 0.65
        # 被忽略过：连续主动没人接，降低继续找他的权重。
        weight *= max(0.25, 1.0 - 0.18 * ignored)
        if kind in weights:
            weights[kind] = max(weights[kind], weight)
        else:
            weights[kind] = weight

    # 静默始终是候选；社交需求低、疲劳高、被忽略时更占优。
    #
    # F-17（2026-12-16）：下面这些常数（0.42 / 0.34 / 0.16 / 0.08、上面的 0.55 / 1.80、
    # 重复 0.65、被忽略 0.18/0.25 地板、温度 0.55）**没有外部研究依据**，属实现自由度。
    # 它们不是「拍脑袋后不许动」的魔法数：标定口径 = 用 /api/behavior 的 probabilities
    # 与她真实回复率交叉看（主动发出后 6 小时内有没有回，见 outcome_tracker.REPLY_WINDOW），
    # 若长期 silent 概率过高而回复率其实不错，就把 0.34 那一项调小。
    # 单候选时由 choose() 短路（不假装随机）。
    silent = (
        0.42
        + 0.34 * (1.0 - social)
        + 0.16 * fatigue
        + 0.08 * min(ignored, 3)
    )
    chat_mult = max(0.05, float(outcome_chat_multiplier or 1.0))
    silent_mult = max(0.05, float(outcome_silent_multiplier or 1.0))
    weights = {k: (v * chat_mult if k in CHAT_ACTIONS else v)
               for k, v in weights.items()}
    weights[SILENT] = max(0.05, silent * silent_mult)
    return weights


def choose(
    record: dict,
    *,
    seed: int | None = None,
    last_action: str = "",
    ignored_count: int = 0,
    outcome_chat_multiplier: float = 1.0,
    outcome_silent_multiplier: float = 1.0,
    temperature: float = 0.55,
) -> dict:
    """权重竞争 + Gumbel 随机 + softmax 概率，返回一次选择。

    这是带随机性的仲裁；同样的 record 和 seed 可复现。
    返回值只供内部/测试，不直接进入提示词。
    """
    base = candidate_weights(record, last_action=last_action,
                             ignored_count=ignored_count,
                             outcome_chat_multiplier=outcome_chat_multiplier,
                             outcome_silent_multiplier=outcome_silent_multiplier)
    if len(base) <= 1:
        # F-17：只有一个候选时（例如引擎这次没给任何 chat 意图、只剩静默），
        # 再抽 Gumbel 也只会选它——那不是「带随机性的仲裁」，是伪装。直接短路。
        only = next(iter(base), SILENT)
        return {
            "selected": only,
            "base_weights": {only: round(float(base.get(only, 0.0)), 4)},
            "scores": {only: round(float(base.get(only, 0.0)), 4)},
            "probabilities": {only: 1.0},
            "seed": seed,
            "temperature": float(temperature),
            "last_action": str(last_action or ""),
            "ignored_count": max(0, int(ignored_count or 0)),
            "chat_eligible": [k for k in base if k in CHAT_ACTIONS],
            "single_candidate": True,
        }
    rng = random.Random(seed)
    scores = {k: base[k] + temperature * _gumbel(rng) for k in base}
    selected = max(scores, key=scores.get)
    probs = _softmax(base, temperature)
    return {
        "selected": selected,
        "base_weights": {k: round(v, 4) for k, v in base.items()},
        "scores": {k: round(v, 4) for k, v in scores.items()},
        "probabilities": {k: round(v, 4) for k, v in probs.items()},
        "seed": seed,
        "temperature": float(temperature),
        "last_action": str(last_action or ""),
        "ignored_count": max(0, int(ignored_count or 0)),
        "chat_eligible": [k for k in base if k in CHAT_ACTIONS],
    }


def simulate(record: dict, *, draws: int = 1000, seed: int = 20261209,
             last_action: str = "", ignored_count: int = 0) -> dict:
    """本地模拟用；只统计，不触碰任何真实状态。"""
    counts: dict[str, int] = {}
    for i in range(max(1, int(draws))):
        r = choose(record, seed=seed + i, last_action=last_action,
                   ignored_count=ignored_count)
        counts[r["selected"]] = counts.get(r["selected"], 0) + 1
    return {
        "draws": max(1, int(draws)),
        "seed": seed,
        "counts": dict(sorted(counts.items())),
        "fractions": {k: round(v / max(1, int(draws)), 4)
                      for k, v in sorted(counts.items())},
    }
