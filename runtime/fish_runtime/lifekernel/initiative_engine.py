# -*- coding: utf-8 -*-
"""主动性只读决策引擎。

只读：
  - lifekernel/state/life_state.json（当前扁平真值）
  - state/persona/traits.json
  - state/social/（唯一社交账本快照；无快照时才只读回退 state/relationship.json）
  - lifekernel/state/standalone_chat.db（最近消息）

只做：
  - 计算驱力/未完成话题/意图/urgency
  - 用 contracts.validate_intention 校验意图结构
  - 输出决策日志

不做：
  - 发消息 / 开陪玩 / 开视频 / 自由玩
  - 调用 LLM
  - 写 life_state / 记忆 / 人设 / 日记
"""
from __future__ import annotations

import logging

LOG = logging.getLogger(__name__)

import argparse
import json
import math
import os
import sqlite3
import sys
import time
import uuid

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 数据根与代码根分离（同 standalone_webchat.DATA_ROOT 约定）：状态、库、人格、日志都在 data/
_DATA = (os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT")
         or os.environ.get("FISH_ROOT") or ROOT)
STATE = os.path.join(_DATA, "lifekernel", "state", "life_state.json")
CHAT_DB = os.path.join(_DATA, "lifekernel", "state", "standalone_chat.db")
TRAITS = os.path.join(_DATA, "state", "persona", "traits.json")
RELATION = os.path.join(_DATA, "state", "relationship.json")
_RELATION_DEFAULT = RELATION
METRIC_KEYS = ("trust", "affection", "dependence", "loneliness", "level")
DECISION_LOG = os.path.join(_DATA, "logs", "initiative_decisions.jsonl")

sys.path.insert(0, ROOT)
from lifekernel import contracts  # noqa: E402

# F-07：静默窗只能有一个事实源。以前 engine 用 23–8、policy 用 22.5–8.5，
# 同一刻两个门会给出相反判词（engine 说 eligible、policy 说 quiet_hours），排障时无法判定谁对。
# 现在统一取 initiative_chat_policy 的常量（research-c §2.2/§3.3 的口径）。
try:
    from lifekernel.initiative_chat_policy import QUIET_START as _QS, QUIET_END as _QE
except Exception:  # noqa: BLE001
    _QS, _QE = 22.5, 8.5

BEHAVIOR_FOR_INTENT = {
    "continue_topic": "speak_short",
    "seek_connection": "ask_for_care",
    "seek_water": "seek_water",
    "seek_food": "seek_food",
    "rest": "rest",
}

# 校准参数
ACTION_THRESHOLD = 0.62
CONTINUE_TENSION_THRESHOLD = 0.20
CONNECTION_THRESHOLD = 0.55
WATER_THRESHOLD = 0.65
FOOD_THRESHOLD = 0.70
# 2026-12-16：自动「歇一会儿」已停用（置 0 = 永不触发）。原因：rest 与入睡用的是同一个
# 阈值（0.30），而 _auto_sleep 在决策之前跑 —— 睡眠总是先赢；若把 rest 阈值调高到能触发，
# 它会不断把精力抬回 0.42 以上，导致她**永远不睡**（蓝军 48h 仿真实测 0 次入睡）。
# 保留 SELF_CARE["rest"] 这条手动/实验路径，但不再自动触发：恢复靠睡觉。
REST_ENERGY_THRESHOLD = 0.0


_WARNED_PATHS = set()


_WARN_THROTTLE = {}


def _warn_throttled(tag, exc, window=600.0):
    # D-17: 同一 tag 在 window 秒内只记一次，避免静默也避免刷屏。
    now = time.time()
    last = _WARN_THROTTLE.get(tag, 0.0)
    if now - last < window:
        return
    _WARN_THROTTLE[tag] = now
    try:
        LOG.warning('[' + str(tag) + '] 降级但未中断: %s', str(exc)[:200])
    except Exception:  # noqa: BLE001
        pass


def _load_json(path):
    """读取 JSON 状态文件。

    缺文件或内容损坏时降级为空 dict，由调用方按「数据不可用」处理
    （主动性策略会据空记录按 state_uncomputable 静默拒绝），避免每 30 秒一轮
    抛异常刷日志。同一路径只告警一次。
    """
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except FileNotFoundError:
        if path not in _WARNED_PATHS:
            _WARNED_PATHS.add(path)
            LOG.warning("状态文件不存在，按不可用处理：%s", path)
        return {}
    except (json.JSONDecodeError, ValueError) as exc:
        if path not in _WARNED_PATHS:
            _WARNED_PATHS.add(path)
            LOG.warning("状态文件解析失败，按不可用处理：%s（%s）", path, exc)
        return {}


def _current_data_root():
    """每次调用重新解析数据根（env 优先；否则按 social 契约回退仓库 data / runtime）。"""
    env = (os.environ.get("LYSMOR_DATA_DIR") or os.environ.get("FISH_DATA_ROOT")
           or os.environ.get("FISH_ROOT"))
    if env:
        return os.path.abspath(env)
    try:
        from social.ledger import resolve_data_root as _resolve_root
        return _resolve_root()
    except Exception:
        try:
            from lifekernel.social.ledger import resolve_data_root as _resolve_root
            return _resolve_root()
        except Exception:
            return os.path.abspath(_DATA)


def _relationship_from_social(data_root=None):
    """从社交快照 owner 的 current.relationship_metrics.value 读关系数值。

    返回 dict 表示快照可用（哪怕没有 metrics）；返回 None 表示没有可用快照，调用方才回退旧文件。
    只读快照（rebuild_if_stale=False），不写账本/快照，也不写旧 relationship.json。
    """
    root = data_root or _current_data_root()
    try:
        try:
            from social.ledger import SocialStore
        except Exception:
            from lifekernel.social.ledger import SocialStore
        store = SocialStore(root)
        if not os.path.isfile(store.events_path) or os.path.getsize(store.events_path) <= 0:
            return None
        snap = store.read_snapshot(rebuild_if_stale=False)
    except Exception as exc:  # noqa: BLE001
        _warn_throttled("social_snapshot", exc)
        return None
    if not isinstance(snap, dict):
        return None
    owner_id = snap.get("owner_id")
    person = (snap.get("persons") or {}).get(owner_id) if owner_id else None
    if not isinstance(person, dict):
        return {}
    current = person.get("current") or {}
    rec = current.get("relationship_metrics")
    value = rec.get("value") if isinstance(rec, dict) else None
    if not isinstance(value, dict):
        return {}
    out = {}
    for _k in METRIC_KEYS:
        if _k in value and value[_k] is not None:
            out[_k] = value[_k]
    return out


def load_relationship(data_root=None):
    """关系数值读取：social 快照优先；没有快照才只读回退旧 state/relationship.json（不双写）。"""
    metrics = _relationship_from_social(data_root)
    if metrics is not None:
        return metrics
    if RELATION != _RELATION_DEFAULT:
        legacy_path = RELATION
    else:
        root = data_root or _current_data_root()
        legacy_path = os.path.join(root, "state", "relationship.json")
    return _load_json(legacy_path)


def _num(value, default=0.0):
    try:
        x = float(value)
        return x if math.isfinite(x) else default
    except (TypeError, ValueError):
        return default


def _clamp(x, lo=0.0, hi=1.0):
    return max(lo, min(hi, float(x)))


def recent_messages(limit=16, db_path=None):
    """只读最近消息；不返回原文正文，只返回角色/长度/时间。"""
    out = []
    path = db_path or os.environ.get("LYSMOR_INITIATIVE_CHAT_DB") or CHAT_DB
    if not os.path.exists(path):
        return out
    con = sqlite3.connect("file:" + path.replace("\\", "/") + "?mode=ro", uri=True)
    try:
        rows = con.execute(
            "select role, content, ts from messages order by id desc limit ?",
            (int(limit),),
        ).fetchall()
    finally:
        con.close()
    for role, content, ts in reversed(rows):
        role = str(role or "")
        text = str(content or "")
        out.append({
            "role": role,
            "length": len(text),
            "ts": _num(ts, 0.0),
            "is_question": text.rstrip().endswith(("？", "?", "吗", "呢")),
        })
    return out


def derive_open_loop(messages, now):
    """从最近消息派生未完成话题；只返回结构，不含原文。

    F-23（2026-12-16）明确边界：这是**窄规则**，不是话题模型——
    只有「最后一条是她的消息、且以问句结尾」才算未完成话题；普通没说完的话题不进这里。
    张力曲线：前 30 分钟按 (age/1800)×importance 线性上升（她刚问过、正惦记），
    之后转成**很慢**的持续增长（每 2 小时 +0.15×importance，上限 1.0）——
    人的未完成事不会 30 分钟后就「彻底不想了」，但也不该指数级放大（research-c §3.3.5 不追）。
    """
    if not messages:
        return None
    last = messages[-1]
    if last["role"] in ("assistant", "bot", "model"):
        if not last["is_question"]:
            return None
        kind = "her_question"
        start = last["ts"]
    elif last["role"] == "user":
        # 用户已经回了最后一句；这不是未完成话题。
        return None
    else:
        return None
    age = max(0.0, float(now) - float(start or now))
    importance = 0.55 if kind == "her_question" else 0.70
    # 曲线：前 30 分钟快速升到 importance（她刚问过、正惦记）；
    # 之后以很慢的斜率继续爬到 1.0（约 10 小时）——人的未完成事不会 30 分钟就想通了，
    # 也不会几分钟就顶格（旧公式 54 分钟就到 1.0，等于一直「很挂念」）。
    fast = min(1.0, age / 1800.0) * importance
    slow = max(0.0, age - 1800.0) / 36000.0 * (1.0 - importance)
    tension = _clamp(fast + slow, 0.0, 1.0)
    return {
        "kind": kind,
        "age_sec": round(age, 1),
        "importance": importance,
        "tension": round(tension, 4),
    }


def build_input(state=None, messages=None, traits=None, relationship=None,
                state_path=None, chat_db=None):
    if state is None:
        path = state_path or os.environ.get("LYSMOR_INITIATIVE_STATE_PATH") or STATE
        state = _load_json(path)
    # A#1：读时积分，让「状态过期」不再是拒绝主动的理由（状态本就该随墙钟演化）。
    try:
        import life_tick as _lt
        if isinstance(state, dict) and state:
            state = _lt.integrate(state)
    except Exception as exc:  # noqa: BLE001
        # D-17: 以前是裸 pass —— 积分失败时主动性会用过期状态判断，日志里一个字都没有。
        _warn_throttled('integrate', exc)
    traits = traits if traits is not None else _load_json(TRAITS)
    relationship = relationship if relationship is not None else load_relationship()
    messages = messages if messages is not None else recent_messages(
        db_path=chat_db or os.environ.get("LYSMOR_INITIATIVE_CHAT_DB"))
    if not isinstance(state, dict) or not state:
        raise RuntimeError("life_state 不可用或为空")
    return {
        "now": time.time(),
        "state": state,
        "traits": traits or {},
        "relationship": relationship or {},
        "messages": messages or [],
    }


def compute_drives(state):
    return {
        "hunger": _clamp(_num(state.get("hunger"))),
        "thirst": _clamp(_num(state.get("thirst"))),
        "energy": _clamp(_num(state.get("energy"))),
        "pain": _clamp(_num(state.get("pain"))),
        "cramps": _clamp(_num(state.get("cramps"))),
        "oxytocin": _clamp(_num(state.get("oxytocin"))),
        "dopamine": _clamp(_num(state.get("dopamine"))),
        "serotonin": _clamp(_num(state.get("serotonin"))),
        "cortisol": _clamp(_num(state.get("cortisol"))),
        "loneliness": _clamp(_num(state.get("loneliness"))),
        "clinginess": _clamp(_num(state.get("clinginess"))),
        "valence": max(-1.0, min(1.0, _num(state.get("valence")))),
        "happiness": _clamp(_num(state.get("happiness"))),
        "sadness": _clamp(_num(state.get("sadness"))),
        "anger": _clamp(_num(state.get("anger"))),
        "fear": _clamp(_num(state.get("fear"))),
        "worry": _clamp(_num(state.get("worry"))),
        "dread": _clamp(_num(state.get("dread"))),
        "irritability": _clamp(_num(state.get("irritability"))),
        "asleep": bool(state.get("asleep")),
        "activity": str(state.get("activity") or ""),
    }


def _trait_value(traits, name, default=0.5):
    return _clamp(_num((traits.get("signed") or {}).get(name, {}).get("value"), default))


def compute_appraisal(drives, traits, relationship, open_loop):
    warmth = _trait_value(traits, "trait_warmth", 0.45)
    sensitivity = _trait_value(traits, "trait_sensitivity", 0.42)
    dependence = _clamp(_num(relationship.get("dependence"), 0.3))
    social_deficit = _clamp(
        0.42 * drives["loneliness"]
        + 0.28 * drives["clinginess"]
        + 0.12 * (1.0 - drives["valence"])
        + 0.10 * dependence
        + 0.08 * warmth
    )
    unfinished = _clamp(
        (open_loop or {}).get("tension", 0.0) * (0.65 + 0.35 * sensitivity)
    )
    return {
        "social_deficit": round(social_deficit, 4),
        "unfinished_tension": round(unfinished, 4),
        "fatigue": round(_clamp(1.0 - drives["energy"]), 4),
        "pain_load": round(_clamp(max(drives["pain"], drives["cramps"])), 4),
    }


def _new_intent(*, kind, urgency, reasons, now, ttl_sec=300.0, priority=40):
    chosen = BEHAVIOR_FOR_INTENT.get(kind)
    if not chosen:
        raise ValueError("unknown intent kind: %r" % kind)
    options = [chosen, "wait"]
    return {
        "intention_id": "int_" + uuid.uuid4().hex[:16],
        "trace_id": "trace_" + uuid.uuid4().hex[:16],
        "issued_at": float(now),
        "base_state_version": 1,
        "situation_frame": "initiative_engine",
        "salient_needs": [],
        "memory_refs": [],
        "options_considered": options,
        "chosen_action": chosen,
        "reasons": reasons,
        "tradeoffs": ["不打扰", "可能错过开口时机"],
        "what_would_change_my_mind": ["用户明确在忙", "进入静默时段", "状态过期"],
        "confidence": float(_clamp(urgency, 0.0, 1.0)),
        "ttl_sec": float(ttl_sec),
        "priority": int(priority),
        "constraints": {"max_chars": 120},
        "intent_kind": kind,
        "urgency": round(float(urgency), 4),
    }


def evaluate(inp, now=None, quiet_start=_QS, quiet_end=_QE):
    if now is None:
        try:
            now = float(os.environ.get("LYSMOR_INITIATIVE_NOW") or "")
        except ValueError:
            now = time.time()
    now = float(now)
    state = inp.get("state") or {}
    drives = compute_drives(state)
    messages = inp.get("messages") or []
    open_loop = derive_open_loop(messages, now)
    appraisal = compute_appraisal(
        drives, inp.get("traits") or {}, inp.get("relationship") or {}, open_loop
    )
    intents = []
    if open_loop and appraisal["unfinished_tension"] >= CONTINUE_TENSION_THRESHOLD:
        urgency = 0.30 + 0.55 * appraisal["unfinished_tension"] + 0.15 * appraisal["social_deficit"]
        intents.append(_new_intent(
            kind="continue_topic",
            urgency=urgency,
            reasons=["未完成话题张力 %.2f" % appraisal["unfinished_tension"]],
            now=now,
            priority=55,
        ))
    if appraisal["social_deficit"] >= CONNECTION_THRESHOLD:
        urgency = 0.25 + 0.65 * appraisal["social_deficit"] + 0.10 * appraisal["unfinished_tension"]
        intents.append(_new_intent(
            kind="seek_connection",
            urgency=urgency,
            reasons=["社交需要 %.2f" % appraisal["social_deficit"]],
            now=now,
            priority=45,
        ))
    if drives["thirst"] >= WATER_THRESHOLD:
        intents.append(_new_intent(
            kind="seek_water",
            urgency=0.35 + 0.55 * drives["thirst"],
            reasons=["口渴 %.2f" % drives["thirst"]],
            now=now,
            priority=60,
        ))
    if drives["hunger"] >= FOOD_THRESHOLD:
        intents.append(_new_intent(
            kind="seek_food",
            urgency=0.35 + 0.55 * drives["hunger"],
            reasons=["饥饿 %.2f" % drives["hunger"]],
            now=now,
            priority=58,
        ))
    if drives["energy"] <= REST_ENERGY_THRESHOLD:
        intents.append(_new_intent(
            kind="rest",
            urgency=0.35 + 0.55 * appraisal["fatigue"],
            reasons=["精力 %.2f" % drives["energy"]],
            now=now,
            priority=50,
        ))

    # 结构校验：影子也必须符合现有 intention 契约
    for it in intents:
        contracts.validate_intention(it)

    top_urgency = max((x["urgency"] for x in intents), default=0.0)
    lt = time.localtime(now)
    hour = lt.tm_hour + lt.tm_min / 60.0  # F-07：保留小数，22.5 不能被截成 22
    qs, qe = float(quiet_start), float(quiet_end)
    if qs <= qe:
        quiet = qs <= hour < qe
    else:
        quiet = hour >= qs or hour < qe
    potential_action = bool(intents and top_urgency >= ACTION_THRESHOLD
                             and not drives["asleep"] and not quiet)
    if drives["asleep"]:
        would_act, why = False, "asleep"
    elif quiet:
        would_act, why = False, "quiet_hours"
    elif not intents:
        would_act, why = False, "no_intent_above_threshold"
    elif top_urgency < ACTION_THRESHOLD:
        would_act, why = False, "intent_below_action_threshold"
    else:
        would_act, why = True, "eligible"

    chosen = None
    if intents:
        chosen = max(intents, key=lambda x: x["urgency"])
        chosen = {
            "intention_id": chosen["intention_id"],
            "intent_kind": chosen["intent_kind"],
            "chosen_action": chosen["chosen_action"],
            "urgency": chosen["urgency"],
            "reasons": chosen["reasons"],
        }
    state_updated_at = _num(state.get("last_update"), 0.0)
    return {
        "at": now,
        "ok": True,
        "state_updated_at": state_updated_at,
        "state_age_sec": round(max(0.0, float(now) - state_updated_at), 1) if state_updated_at else None,
        "state_version": 1,
        "drives": drives,
        "appraisal": appraisal,
        "open_loop": open_loop,
        "intents": intents,
        "chosen_intent": chosen,
        "top_urgency": round(top_urgency, 4),
        "action_threshold": ACTION_THRESHOLD,
        "potential_action": potential_action,
        "would_act": bool(would_act),
        "would_act_reason": why,
    }


def append_decision(record, path=DECISION_LOG):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    line = json.dumps(record, ensure_ascii=False, separators=(",", ":"))
    with open(path, "a", encoding="utf-8") as f:
        f.write(line + "\n")
    return path


def main(argv=None):
    global STATE, CHAT_DB
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--samples", type=int, default=1)
    ap.add_argument("--interval", type=float, default=60.0)
    ap.add_argument("--dry", action="store_true")
    ap.add_argument("--state", default=STATE)
    ap.add_argument("--chat-db", default=CHAT_DB)
    ap.add_argument("--log", default=DECISION_LOG)
    args = ap.parse_args(argv)
    STATE = args.state
    CHAT_DB = args.chat_db
    samples = max(1, int(args.samples or 1))
    interval = max(0.0, float(args.interval or 0.0))
    for i in range(samples):
        inp = build_input()
        rec = evaluate(inp)
        rec["sample_index"] = i
        print(json.dumps({
            "sample_index": i,
            "asleep": rec["drives"]["asleep"],
            "top_intent": (rec.get("chosen_intent") or {}).get("intent_kind"),
            "top_urgency": rec["top_urgency"],
            "potential_action": rec["potential_action"],
            "would_act": rec["would_act"],
            "would_act_reason": rec["would_act_reason"],
        }, ensure_ascii=False))
        if not args.dry:
            append_decision(rec, args.log)
        if i + 1 < samples and interval > 0:
            time.sleep(interval)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
