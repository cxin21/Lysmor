# -*- coding: utf-8 -*-
"""生命状态读时积分（A#1 的唯一正确修法）。

设计目的（先讲要解决什么，再讲公式）：
  1. 让「隔了很久再见到你」与「刚分开五分钟」在语气上真的不同 —— 生理与情绪随真实时间演化。
  2. 不制造负担：积分只改变她**自己的**状态与语气（自己饿、自己累、语速变慢），
      绝不生成「我饿了，给我点吃的」这类向用户索要的消息。
     依据：Replika 研究 n=582 把 role-taking 列为心理伤害机制；HBS 实验中 needy/coercive 话术惩罚最重。
  3. 任何时刻可复算：状态 = f(落盘基线, now - last_update)，不依赖「后台是否跑过」。

契约：
  - integrate() 是纯函数，不写盘；读路径可任意调用，重复调用不会二次衰减（基线不变）。
  - persist() 是唯一写方（单写手），原子替换，绝不留半截 JSON。
  - dt 上限 72h：长时间关机后不出现数值爆炸或 NaN。
  - 恢复时长由「重要性 × 反刍」决定，不由强度决定（Verduyn 2015/2017）；
    因此半衰期是乘法公式，不是按情绪类型取固定常数。
"""
from __future__ import annotations

import json
import os
import tempfile
import math
import time

MAX_DT = 72 * 3600.0  # 积分上限：关机三天以上不再叠加

# 负性情绪基准半衰期（秒）：恼火 900 / 生气 1500 / 焦虑 2400 / 委屈难过 4200
BASE_HALF_LIFE = {
    "irritability": 900.0,
    "anger": 1500.0,
    "worry": 2400.0,
    "fear": 2400.0,
    "dread": 2400.0,
    "sadness": 4200.0,
}
# 生理速率（每小时，归一化量 0..1）
# F-07（2026-12-16）：以前是 0.040/0.060/0.0125，比 research-c §3.2.2 的常数慢 1.5–2.4 倍，
# 后果是「一天饿一次、精力一天只掉 0.30」——她几乎不饿也不困，自助进食/睡眠这些机制等于摆设。
# 现在采用研究常数：饿 +0.060/h、渴 +0.080/h、精力 −0.030/h（醒 16h 掉 0.48，与「一天两餐+
# 晚上会累」的人类节奏一致）；睡眠恢复仍用 +0.115/h。
HUNGER_PER_HOUR = 0.060
THIRST_PER_HOUR = 0.080
ENERGY_PER_HOUR = 0.030
SLEEP_ENERGY_FACTOR = 0.60
# F-09（research-c §3.2.2）：睡眠期间精力**恢复** 0.115/h，而不是继续掉
# （以前睡着只是把消耗乘 0.6，睡 8 小时 energy 反而更低——违反生理常识）。
SLEEP_RECOVER_PER_HOUR = 0.115
SLEEP_NEED_FACTOR = 0.80

# ---- D-01 依恋/想念 ----
# 目的：让「她会不会想找你」来自真实相处节奏（多久没联系），而不是随机定时器。
# 依据：research-c §1.4 依恋（分离时长驱动想念，接触即缓解）＋ §2.2 频度（≤1 条/天、
#   4h 间隔、22:30–08:30 静默）。人类视角：人不会因为「口渴」去找你聊天，会因「一天
#   没说话心里空落」或「上次话没说完」才找你。
# 公式：loneliness = 0.15 + 0.040 * 距上次说话的时长(h)，上限 1.0
#   → 约 10h 没联系时 social_deficit 跨过 0.55 阈值（见 initiative_engine.compute_appraisal）。
LONELY_BASE = 0.15
LONELY_PER_HOUR = 0.040
CLING_BASE = 0.20
CLING_GAIN = 0.55

# ---- D-02 自主动作 ----
# 目的：生理驱力是闭环——饿了自己吃、渴了自己喝、累了自己歇，而不是永远钉在 1.0
#   （否则 PAD/语气被恒定「饿得慌」污染，她每轮都在饿）。
# 依据：research-c §3.2.5 红线（生理需求不得变成向用户索要）＋「恢复」一节。
SELF_CARE = {
    "eat": {"hunger": -0.55},
    "drink": {"thirst": -0.70},
    # 「歇一会儿」只是短暂回血（+0.08），不能等价于睡觉 +0.115/h×数小时：
    # 以前 +0.30 会把睡意一次次抬走，导致生产里从不入睡（蓝军实测 48h 0 次）。
    "rest": {"energy": +0.08},
}
SELF_CARE_COOLDOWN = 1800.0  # 同一动作 30 分钟内不重复


def _num(v, default=0.0):
    try:
        f = float(v)
    except (TypeError, ValueError):
        return default
    if f != f or f in (float("inf"), float("-inf")):  # NaN/inf 兜底
        return default
    return f


def _clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, _num(v)))


def half_life(kind, *, importance=0.6, rumination=0.5, resilience=0.58):
    """有效半衰期（秒）。importance/rumination 解释近一半时长方差，故必须是乘法修正。"""
    base = BASE_HALF_LIFE.get(str(kind), 2400.0)
    imp = 0.6 + 0.8 * _clamp(importance)
    rum = 1.0 + 0.8 * _clamp(rumination)
    # 韧性越高恢复越快（半衰期越短）：0.58 → ≈0.94
    res = 1.4 - 0.8 * _clamp(resilience)
    return max(60.0, base * imp * rum * res)


# 2026-12-16（蓝军发现 adrenaline 恒 1.0）：神经递质/激素以前**只升不降**
# —— BASE_HALF_LIFE 里只有情绪词（irritability/anger/worry/fear/dread/sadness），
# 递质不在表里 → integrate 不动它们 → 一次事件顶到 1.0 就永远卡在 1.0
# （adrenaline=1.0 → 唤醒度恒高 → 情绪层级长期偏「心动/兴奋」）。
# 它们是**有静息值**的量，所以衰减到基线而不是 0：
#   v' = base + (v - base) * 0.5^(dt / half_life)
# 半衰期取值（工程折中，非精确生化值）：肾上腺素/多巴胺 30 分钟（唤醒消退），
# 皮质醇 90 分钟（应激激素退得慢），催产素 60 分钟，去甲肾上腺素 30 分钟，血清素 2 小时。
_NEURO_BASELINE = {
    "adrenaline": 0.05,
    "cortisol": 0.25,
    "dopamine": 0.40,
    "oxytocin": 0.40,
    "noradrenaline": 0.50,
    "serotonin": 0.55,
}
_NEURO_HALF_LIFE = {
    "adrenaline": 1800.0,
    "cortisol": 5400.0,
    "dopamine": 1800.0,
    "oxytocin": 3600.0,
    "noradrenaline": 1800.0,
    "serotonin": 7200.0,
}


def _decay_to(value, baseline, t_half, dt):
    """指数回落到**基线**（有静息值的量用它，不用 _decay 的衰减到 0）。"""
    v = _num(value, baseline)
    if t_half <= 0 or dt <= 0:
        return _clamp(v)
    return _clamp(baseline + (v - baseline) * (0.5 ** (dt / t_half)))


def _decay(level, t_half, dt):
    """指数衰减到 0：经过一个半衰期剩一半。"""
    if t_half <= 0 or dt <= 0:
        return _clamp(level)
    return _clamp(_clamp(level) * (0.5 ** (dt / t_half)))


def integrate(state, now=None):
    """把落盘基线推进到 now，返回新 dict（不修改入参、不写盘）。"""
    if not isinstance(state, dict):
        raise ValueError("state 不是 object")
    now = float(now if now is not None else time.time())
    out = dict(state)
    last = _num(state.get("last_update"), 0.0)
    dt = 0.0 if last <= 0 else max(0.0, min(MAX_DT, now - last))
    if dt <= 0:
        out["last_update"] = now if last <= 0 else last
        return out

    hours = dt / 3600.0
    asleep = bool(state.get("asleep"))
    need_k = SLEEP_NEED_FACTOR if asleep else 1.0
    energy_k = SLEEP_ENERGY_FACTOR if asleep else 1.0

    # 生理：饿/渴上升、精力下降（她自己会去吃、去喝、去睡；不向人索要）
    out["hunger"] = _clamp(_num(state.get("hunger")) + HUNGER_PER_HOUR * hours * need_k)
    out["thirst"] = _clamp(_num(state.get("thirst")) + THIRST_PER_HOUR * hours * need_k)
    if asleep:
        out["energy"] = _clamp(_num(state.get("energy")) + SLEEP_RECOVER_PER_HOUR * hours)
    else:
        out["energy"] = _clamp(_num(state.get("energy")) - ENERGY_PER_HOUR * hours * energy_k)

    # F-04：importance / rumination 以前永远是常数（活状态里根本没有这两个键），
    # 于是研究里的「大事气更久、反复想拖更久」乘法修正全空转（所有情绪按固定常数衰减）。
    # 现在由内核自己维护（research-c §3.1.4）：importance 由事件强度写入、按 6h 半衰；
    # rumination 按研究 r_decay=exp(−t/10800s) 衰减，独处清醒时缓升（人在安静时更容易反刍）。
    imp = _clamp(_num(state.get("importance"), 0.6))
    rum = _clamp(_num(state.get("rumination"), 0.5))
    if dt > 0:
        imp = _clamp(imp * (0.5 ** (hours / 6.0)))
        rum = _clamp(rum * math.exp(-dt / 10800.0))
        if not asleep and _num(state.get("loneliness"), 0.0) >= 0.4:
            # 【推断】研究只给了衰减常数（r_decay=exp(−t/10800s)），没给增长项；
            # 这里保守地只在「独处且有点想人」（loneliness≥0.4）时每小时 +0.02，
            # 让反刍不至于永远衰减到 0 变成死字段；有交流/睡着时只按研究常数衰减。
            rum = _clamp(rum + 0.02 * hours)
        out["importance"] = round(imp, 6)
        out["rumination"] = round(rum, 6)
    res = _clamp(_num(state.get("trait_resilience"), 0.58))
    for k in _NEURO_BASELINE:
        if k in state:
            out[k] = round(_decay_to(state.get(k), _NEURO_BASELINE[k],
                                     _NEURO_HALF_LIFE[k], dt), 6)
    for k in BASE_HALF_LIFE:
        if k in state:
            out[k] = round(_decay(state.get(k), half_life(k, importance=imp, rumination=rum, resilience=res), dt), 6)
    if "valence" in state:
        # F-03：valence 是 [-1,1] 的**有符号**量，以前用 _clamp(v)（默认下限 0）——
        # 输入 -0.6 一次积分就变 0，于是「她会不会难过」这个维度永久不可为负，
        # 下游 social_deficit / 面板 / play_policy 全被污染。
        v = _clamp(_num(state.get("valence")), -1.0, 1.0)
        # 衰减保持符号（向 0 回落），不是「衰减到 0 后裁掉负值」。
        out["valence"] = round(_clamp(v * (0.5 ** (dt / half_life("sadness", importance=imp, rumination=rum, resilience=res))), -1.0, 1.0), 6)

    # D-01：想念（依恋）由「距上次和用户说话多久」决定；接触即回到基线。
    lu = _num(state.get("last_user_at"), 0.0)
    if lu <= 0:
        out["last_user_at"] = now
        lu = now
    h_since = max(0.0, (now - lu) / 3600.0)
    lonely = _clamp(LONELY_BASE + LONELY_PER_HOUR * h_since)
    # 蓝军观察：接触后想念会在 90 秒内从 0.63 一步砸到 0.15，不像人（人是从「空落」逐渐缓过来）。
    # 做法：升起仍由沉默时长决定；下降走 30 分钟半衰期的指数缓解，取两者较大值。
    # 这样「久别重逢」不会瞬间归零，也不会因为滞后而假装还在难受很久。
    prev_lonely = _clamp(state.get("loneliness"))
    if prev_lonely > lonely:
        relaxed = _decay(prev_lonely, 1800.0, dt)
        lonely = _clamp(max(lonely, relaxed))
    out["loneliness"] = round(lonely, 4)
    out["clinginess"] = round(_clamp(CLING_BASE + CLING_GAIN * lonely), 4)

    # 易烦（irritability）：事件（self_play/pet_touch）能加，之后按 15 分钟半衰期回落；
    # anger/resentment 会把它顶高一点（心里存着事，更容易炸）。
    # 以前它只由无写者的激素公式在提示词里现算 → 「被凶了会烦」永远不成立。
    irr_prev = _clamp(_num(state.get("irritability")))
    irr = _decay(irr_prev, 900.0, dt)
    irr = _clamp(irr + 0.35 * _clamp(_num(state.get("anger"))) + 0.20 * _clamp(_num(state.get("resentment"))))
    out["irritability"] = round(irr, 4)

    out["last_update"] = now
    # F-01：把 PAD 派生进状态（面板/语气读同一份，不再各算各的）
    out["pad"] = derive_pad(out)
    out["_tick"] = {"at": now, "dt_sec": round(dt, 1), "capped": dt >= MAX_DT}
    return out


# ---- D-03 事件消费（mood_events.jsonl → 她的状态）----
# 目的：她真的走到冰箱/水边、你在电脑前陪她、你摸她——这些发生过的事要改变她接下来的
#   生理与情绪，而不是只写一行日志没人读（以前就是这个状态：houseviz/video 写、全仓无读方）。
# 依据：research-c §3.2（代谢与回补）＋ §3.1（情绪由真实事件驱动，不凭空变化）。
# 边界：只接受白名单字段，单次与总量都夹在合法区间；不向用户产生任何消息。
_EVENT_HUNGER = {"fridge_meal": -0.50}
_EVENT_THIRST = {"water_drink": -0.40}
_EVENT_KNOWN = {"fridge_meal", "water_drink", "self_play", "proactive_feedback", "chat_appraisal"}
_EVENT_FIELDS = {
    "oxytocin", "dopamine", "serotonin", "cortisol", "valence", "irritability",
    "anger", "fear", "worry", "sadness", "happiness", "energy", "hunger", "thirst",
    # F-02（2026-12-16）：唤醒 A 由 adrenaline 承载（derive_pad: arousal = 0.55E+0.30Adr+0.15C），
    # 评价器算出的 ΔA 要能落进状态，否则「惊讶该抬高唤醒」永远做不到。
    "adrenaline",
}


def apply_events(state, events, now=None):
    """把事件列表应用到状态（纯函数，不写盘）。返回 (新状态, 应用条数)。

    事件形状：{"type": "water_drink", "t": ..., "why": ...}
              {"type": "self_play", "t": ..., "oxytocin": 0.05, "valence": 0.02, ...}
    """
    now = float(now if now is not None else time.time())
    out = dict(state)
    applied = 0
    for ev in events or []:
        if not isinstance(ev, dict):
            continue
        kind = str(ev.get("type") or "")
        if kind not in _EVENT_KNOWN:
            continue      # 未知事件类型一律不应用（防垃圾/外来事件改她的状态）
        changed = False
        if kind in _EVENT_HUNGER:
            out["hunger"] = round(_clamp(_num(out.get("hunger")) + _EVENT_HUNGER[kind]), 6)
            changed = True
        if kind in _EVENT_THIRST:
            out["thirst"] = round(_clamp(_num(out.get("thirst")) + _EVENT_THIRST[kind]), 6)
            changed = True
        # 2026-12-16（蓝军抓到的半接线）：outcome_tracker 写的 proactive_feedback 事件
        # 只有 type/status，没有增量键 → 这里 applied=0：**「被回了」的正向反馈从来没进过
        # 她的状态**（LYSMOR_OUTCOME_APPLY=1 只是写了条日志）。现在按 status 用
        # proactive_outcome.feedback() 的 delta 补上（只应用 _EVENT_FIELDS 内的键；
        # ignored 已经没有情绪增量，所以这条只会在「被回」时带来小正向）。
        if kind == "proactive_feedback":
            status = str(ev.get("status") or "")
            try:
                import proactive_outcome as _po
                fb = _po.feedback(status)
            except Exception:  # noqa: BLE001
                fb = {}
            for key in _EVENT_FIELDS:
                delta = _num(fb.get(key), 0.0)
                if not delta:
                    continue
                lo, hi = (-1.0, 1.0) if key == "valence" else (0.0, 1.0)
                out[key] = round(_clamp(_num(out.get(key)) + delta, lo, hi), 6)
                changed = True
        for key in _EVENT_FIELDS:
            if key not in ev:
                continue
            delta = _num(ev.get(key), 0.0)
            if not delta:
                continue
            lo, hi = (-1.0, 1.0) if key == "valence" else (0.0, 1.0)
            out[key] = round(_clamp(_num(out.get(key)) + delta, lo, hi), 6)
            changed = True
        # 2026-12-16（蓝军抓到的「算了不用」）：评价器 _appraise_chat 算出了
        # rumination（被凶 0.55 / 普通 0.35）并写进事件，但它在 _EVENT_FIELDS 之外，
        # 上面那条规则也只看「负性事件」——于是这个**研究里解释近一半情绪时长**的
        # 字段被算了却从没被用过。这里让事件自带的 rumination 也能抬高状态（取 max，
        # 不叠加：它是「这件事让我多想」的强度，不是可累加的增量）。
        # 注意：真实事件（_log_chat_appraisal）把评价维度放在 ev["appraisal"] 里，
        # rumination 是 ev["appraisal"]["rumination"]，不是顶层键。
        _ev_rum = ev.get("rumination")
        if _ev_rum is None:
            _ap = ev.get("appraisal")
            if isinstance(_ap, dict):
                _ev_rum = _ap.get("rumination")
        if _ev_rum is not None:
            try:
                _ev_rum = _clamp(float(_ev_rum))
            except (TypeError, ValueError):
                _ev_rum = None
            if _ev_rum is not None and _ev_rum > _num(out.get("rumination"), 0.0):
                out["rumination"] = round(_ev_rum, 6)
                changed = True   # 只有真的抬高了才算改变（否则空转计数）
        if changed:
            applied += 1
            # F-04：事件强度决定 importance（大事更久）；负性事件会拉起反刍。
            # 取值研究式：importance 0.6 是「普通事件」，1.0 是「重大事件」
            # （单条扰动上限 0.20 普通 / 0.35 重大，见 research-c §3.1.5）。
            _maxd = 0.0
            for key in _EVENT_FIELDS:
                if key in ev:
                    _maxd = max(_maxd, abs(_num(ev.get(key), 0.0)))
            _imp_ev = _clamp(0.3 + 2.0 * _maxd)   # 0.15 → 0.6；0.35 → 1.0
            if _imp_ev > _num(out.get("importance"), 0.0):
                out["importance"] = round(_imp_ev, 6)
            if _maxd > 0 and any(_num(ev.get(k), 0.0) < 0 for k in ("valence", "oxytocin", "serotonin")):
                _rum_ev = _clamp(0.4 + 0.6 * _imp_ev)
                if _rum_ev > _num(out.get("rumination"), 0.0):
                    out["rumination"] = round(_rum_ev, 6)
    if applied:
        out["last_update"] = now
    return out, applied


# ---- F-01/F-05：PAD 情感基底（由内核状态派生，唯一同源）----
# 目的（人话）：她的「当下心情」不该是一组永远停在默认值的数字。开心/累/被吓到应该体现在
#   同一份真相里，面板、语气、表情都读它，而不是各算各的。
# 依据（调研）：Mehrabian 的 PAD 三维模型（pleasure/arousal/dominance）；工程参考实现
#   （elophanto/core/affect.py）用 PAD 作基底、按通道半衰期向中位衰减（P 30min / A 10min / D 2h），
#   并强调「事件驱动、闲时归中位」。这里不另设衰减常数：P/A 由 valence/energy 承载，
#   而它们本来就在 integrate 里按半衰期衰减与事件回补，避免两套时间常数打架。
def derive_pad(state):
    """返回 {-1..1} 的 PAD 三维（纯函数，不写盘）。"""
    v = _clamp(_num(state.get("valence")), -1.0, 1.0)          # 愉悦：直接取有符号价态
    e = _clamp(_num(state.get("energy")))                       # 精力
    adr = _clamp(_num(state.get("adrenaline")))
    cor = _clamp(_num(state.get("cortisol")))
    # 唤醒：精力为主，交感（肾上腺素/皮质醇）抬高
    arousal = _clamp(0.55 * e + 0.30 * adr + 0.15 * cor, 0.0, 1.0)  # F-06：A∈[0,1]
    # 掌控感：心情好、有精力、压力低 → 更「稳」；皮质醇高 → 更被压住
    # F-06：P∈[−1,1]、A∈[0,1]、D∈[0,1]（research-c §3.1.2）。
    # 面板与提示词读的是这里，不是 mood_prompt_core 里的局部变量——只改那边等于没改（蓝军负控曾得 −0.3）。
    dominance = _clamp(0.5 + 0.40 * v + 0.20 * (e - 0.5) - 0.30 * cor, 0.0, 1.0)
    return {"pleasure": round(v, 4), "arousal": round(arousal, 4), "dominance": round(dominance, 4)}


def apply_self_care(state, kind, now=None):
    """D-02：自主动作（吃/喝/歇）把驱力降下来。纯函数，不写盘；返回 None 表示冷却中。

    只改她自己的生理量，不产生任何对用户的消息——照护自己是她自己的事。

    冷却按动作分槽（蓝军实测：旧的单槽 {"at","kind"} 会被交替动作覆盖，
    eat→drink→eat 两分钟就能绕过 30 分钟冷却）。旧格式仍可读，保证已有 state 不失效。
    """
    if kind not in SELF_CARE:
        raise ValueError("unknown self-care kind: %r" % (kind,))
    now = float(now if now is not None else time.time())
    out = dict(state)

    # 读旧状态：兼容 {"at","kind"} 与新格式 {"eat": ts, "drink": ts, ...}
    last = state.get("last_self_care") or {}
    prev = {}
    if isinstance(last, dict):
        if "kind" in last and "at" in last:
            prev[str(last.get("kind"))] = _num(last.get("at"), 0.0)
        else:
            for k, v in last.items():
                if k in SELF_CARE:
                    prev[k] = _num(v, 0.0)
    # 蓝军反证：脏时间戳（NaN/负数/未来时刻/字符串）会让「现在 - 记录」变成大数或负数，
    # 从而 fail-open 绕过冷却。这里统一归一：未来时刻夹到 now（视为刚做过，fail-closed），
    # 非法/过小值归 0（无记录）；无论哪种，写回时都会被清洗成合法值，自愈。
    clean = {}
    for k, v in prev.items():
        v = _num(v, 0.0)
        if v <= 0:
            continue
        clean[k] = min(v, now)
    prev = clean
    if now - prev.get(kind, 0.0) < SELF_CARE_COOLDOWN:
        return None

    # 消毒：先归一再增减，避免把 NaN/负数（外部写入的脏数据）原样带进持久化 state
    for k in ("hunger", "thirst", "energy"):
        if k in state:
            out[k] = _clamp(state.get(k))
    for k, delta in SELF_CARE[kind].items():
        out[k] = round(_clamp(_num(out.get(k)) + delta), 6)
    prev[kind] = now
    out["last_self_care"] = {k: round(v, 3) for k, v in prev.items() if v}
    out["last_update"] = now
    return out


def load_integrated(path, now=None):
    """读 + 积分（不写盘）。文件缺失/损坏时抛给调用方按其既有契约处理。"""
    with open(path, encoding="utf-8-sig") as f:
        state = json.load(f)
    if not isinstance(state, dict):
        raise ValueError("state 不是 object")
    return integrate(state, now)


def persist(path, state):
    """单写手落盘：原子替换，权限与目录自动创建。"""
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    payload = json.dumps(state, ensure_ascii=False, indent=1)
    fd, tmp = tempfile.mkstemp(prefix=".life_state.", suffix=".tmp", dir=d)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return path


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description="life_state 读时积分（不写盘，除非 --persist）")
    ap.add_argument("--state", required=True)
    ap.add_argument("--now", type=float, default=None)
    ap.add_argument("--persist", action="store_true")
    a = ap.parse_args()
    st = load_integrated(a.state, a.now)
    print(json.dumps({k: st[k] for k in ("last_update", "_tick", "hunger", "thirst", "energy") if k in st}, ensure_ascii=False, indent=1))
    if a.persist:
        persist(a.state, st)
        print("persisted")
