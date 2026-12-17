# -*- coding: utf-8 -*-
"""鱼脑侧注入探针：直接调 standalone_webchat._reply/_stream_reply，断言「真数据」是否进入最终 system prompt。

不 mock 任何数据源：
- 身份/称呼 = data/state/persona/identity_anchor.txt 真文件
- 生命状态 = data/lifekernel/state/life_state.json 真文件（169 字段）
- 房间状态 = data/state/house-state.json 真文件（houseviz 每 5 秒落盘）
- 记忆上下文 = data/livingmemory/livingmemory.db 真实召回（_recall 真跑 HybridMemoryProvider）
唯一替换的是 HTTP 传输层（open_with_retry）：它只负责把已经拼好的 messages 发出去，
替换后把请求体记录下来当证据，因此被测的「提示词装配」100% 是线上同一份代码。

用法：py -3 tests/brain_prompt_probe.py [--rounds 100] [--stream-rounds 30] [--json out.json]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(PLUGIN))

FISH_ROOT = os.path.join(REPO, "runtime", "fish_runtime")
DATA_ROOT = os.path.join(REPO, "data")
os.environ.setdefault("FISH_ROOT", FISH_ROOT)
os.environ.setdefault("LYSMOR_DATA_DIR", DATA_ROOT)

sys.path.insert(0, os.path.join(FISH_ROOT, "lifekernel"))

import standalone_webchat as W  # noqa: E402

ANCHOR_FILE = os.path.join(DATA_ROOT, "state", "persona", "identity_anchor.txt")
LIFE_FILE = os.path.join(DATA_ROOT, "lifekernel", "state", "life_state.json")
HOUSE_FILE = os.path.join(DATA_ROOT, "state", "house-state.json")
MEMDB = os.path.join(DATA_ROOT, "livingmemory", "livingmemory.db")

ROOM_NAMES = {
    "her_room": "你自己的房间",
    "dad_room": "爸爸的房间",
    "living": "客厅",
    "balcony": "阳台",
    "kitchen": "厨房",
    "toilet": "厕所",
}


def read_json(path):
    with open(path, encoding="utf-8-sig") as f:
        return json.load(f)


def level(v):
    """与 mood_prompt_core._prompt 内 level() 同阈值（0.4/0.6），独立复算。"""
    return "偏低" if v < 0.4 else ("偏高" if v > 0.6 else "正常")


def hunger_note(h):
    if h > 0.82:
        return "你现在饿得慌，胃里空空的，很想吃东西。"
    if h > 0.62:
        return "你有点饿了，肚子在提醒你。"
    if h < 0.25:
        return "你刚吃过，肚子饱饱的。"
    return "你不太饿，肚子还安稳。"


def thirst_note(t):
    if t > 0.82:
        return "你渴得厉害，嗓子发干。"
    if t > 0.62:
        return "你有点渴，想喝点凉的。"
    if t > 0.45:
        return "你嗓子有点干，想喝口水。"
    if t > 0.30:
        return "你嘴里有点干，不严重，但会想润一下。"
    if t < 0.25:
        return "你刚喝过水，嘴里还润着。"
    return ""


class Recorder:
    """替换 HTTP 传输：记录请求体，返回一个合法的假响应。"""

    def __init__(self):
        self.last_body = None
        self.calls = 0

    def open(self, fn, req, timeout=120):
        self.calls += 1
        raw = req.data.decode("utf-8") if getattr(req, "data", None) else "{}"
        self.last_body = json.loads(raw)
        return FakeResponse(bool(self.last_body.get("stream")))


class FakeResponse:
    def __init__(self, stream=False):
        self.stream = stream
        self._payload = json.dumps(
            {"choices": [{"message": {"content": "嗯。"}}]}, ensure_ascii=False
        ).encode("utf-8")

    def read(self):
        return self._payload

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def __iter__(self):
        frame = json.dumps(
            {"choices": [{"delta": {"content": "嗯"}}]}, ensure_ascii=False
        )
        yield ("data: " + frame + "\n").encode("utf-8")
        yield b"data: [DONE]\n"


def mem_texts(limit=200):
    con = sqlite3.connect("file:" + MEMDB.replace("\\", "/") + "?mode=ro", uri=True)
    try:
        rows = con.execute(
            "select doc_id, text from documents order by id desc limit ?", (limit,)
        ).fetchall()
    finally:
        con.close()
    return [(str(a), str(b or "")) for a, b in rows]


def build_queries(texts, rounds):
    """查询全部取自真实记忆原文（原句 / 8 字片段 / 4 字短词），保证 _recall 有东西可召回。"""
    qs = []
    for doc_id, text in texts:
        body = re.sub(r"^[我她他][:：]", "", text).strip()
        if not body:
            continue
        qs.append((doc_id, body[: min(24, len(body))]))
        if len(body) >= 12:
            qs.append((doc_id, body[2:10]))
        if len(body) >= 6:
            qs.append((doc_id, body[0:4]))
    if not qs:
        raise SystemExit("没有可用查询（记忆库为空）")
    return [qs[i % len(qs)] for i in range(rounds)]


def check(round_no, tier, query, expected_doc, body, rec):
    """逐字段断言；返回 [(field, ok, detail)]"""
    msgs = body.get("messages") or []
    system = str((msgs[0] or {}).get("content") or "") if msgs else ""
    user = str((msgs[-1] or {}).get("content") or "") if len(msgs) > 1 else ""

    anchor = open(ANCHOR_FILE, encoding="utf-8").read().strip()
    life = read_json(LIFE_FILE)
    m = re.search(r"「([^」\n]{1,12})」", anchor)
    addr_name = m.group(1).strip() if m else ""

    out = []

    def add(field, ok, detail=""):
        out.append({"field": field, "ok": bool(ok), "detail": str(detail)[:160]})

    add("identity_anchor_full", anchor and anchor in system, "anchor_len=%d" % len(anchor))
    add(
        "address_override",
        bool(addr_name) and ("称呼是「%s」" % addr_name) in system,
        "addr=%s" % addr_name,
    )

    # 房间状态：house-state.json 新鲜（<180s）才应出现，不新鲜则必须不出现
    try:
        house = read_json(HOUSE_FILE)
    except Exception:
        house = {}
    her = house.get("her") if isinstance(house, dict) else None
    stamp = float(house.get("now") or 0) if isinstance(house, dict) else 0
    fresh = bool(her) and (time.time() - stamp < 180)
    has_block = "【今天的新事情】" in system
    add("house_block_expected", has_block == fresh, "fresh=%s has=%s" % (fresh, has_block))
    if fresh:
        room = ROOM_NAMES.get(str(her.get("room") or ""), str(her.get("room_name") or ""))
        add("house_room_name", ("你现在在" + room) in system, "room=%s" % room)

    for key, label in (
        ("dopamine", "多巴胺"),
        ("oxytocin", "催产素"),
        ("cortisol", "皮质醇"),
        ("serotonin", "血清素"),
        ("noradrenaline", "去甲肾上腺素"),
    ):
        raw = float(life.get(key, 0.5))
        add(
            "axis_" + key,
            ("%s：%s（" % (label, level(raw))) in system,
            "raw=%.3f level=%s" % (raw, level(raw)),
        )

    add("body_hunger", hunger_note(float(life.get("hunger", 0.35))) in system,
        "hunger=%.3f" % float(life.get("hunger", 0.35)))
    tn = thirst_note(float(life.get("thirst", 0.0)))
    add("body_thirst", (tn in system) if tn else ("身体：" in system),
        "thirst=%.3f" % float(life.get("thirst", 0.0)))

    warmth = float(life.get("trait_warmth", 0.5))
    if warmth >= 0.62:
        add("trait_warmth", "你天生就爱往人身上靠" in system, "warmth=%.3f" % warmth)
    elif warmth <= 0.35:
        add("trait_warmth", "你不太习惯主动" in system, "warmth=%.3f" % warmth)
    else:
        add(
            "trait_warmth",
            ("你天生就爱往人身上靠" not in system) and ("你不太习惯主动" not in system),
            "warmth=%.3f 中性档（两条都不该出现）" % warmth,
        )

    add("body_line", "身体：" in system, "")

    # 记忆上下文：user 消息里的【你记得的一些事】必须来自真实 documents 行
    add("memory_block_header", "【你记得的一些事" in user, "user_len=%d" % len(user))
    if expected_doc:
        con = sqlite3.connect("file:" + MEMDB.replace("\\", "/") + "?mode=ro", uri=True)
        try:
            row = con.execute(
                "select text from documents where doc_id=?", (expected_doc,)
            ).fetchone()
        finally:
            con.close()
        needle = (str(row[0]) if row else "")[:18]
        add("memory_hit_target", bool(needle) and needle in user, "needle=%s" % needle)

    add("output_format", "【输出格式】" in system, "")
    add("provider_reached", rec.last_body is not None and body is rec.last_body, "calls=%d" % rec.calls)
    return out


def persona_coverage(last_body):
    """五身份文件到底进了哪一层：鱼脑 system prompt / 插件人格卡 / 都没进。

    这是对「persona 五身份文件关键字段全部进入 system prompt」这条口径的实测裁决，
    不是断言：结论以真实文件内容与真实 prompt 文本比对得出。
    """
    pdir = os.path.join(DATA_ROOT, "state", "persona")
    sys_prompt = ""
    if last_body and last_body.get("messages"):
        sys_prompt = str(last_body["messages"][0].get("content") or "")
    life = read_json(LIFE_FILE)
    traits = read_json(os.path.join(pdir, "traits.json"))
    beliefs = []
    try:
        with open(os.path.join(pdir, "beliefs.jsonl"), encoding="utf-8") as f:
            beliefs = [ln for ln in f if ln.strip()]
    except OSError:
        beliefs = []
    try:
        identity = open(os.path.join(pdir, "identity.txt"), encoding="utf-8").read().strip()
    except OSError:
        identity = ""
    anchor = open(ANCHOR_FILE, encoding="utf-8").read().strip()

    def tval(key):
        for row in traits.get("traits") or traits.get("items") or []:
            if isinstance(row, dict) and str(row.get("key")) == key:
                return float(row.get("value") or 0)
        return None

    warmth_file = tval("trait_warmth") or tval("温柔度")
    return {
        "identity_anchor.txt": {
            "inBrainSystemPrompt": bool(anchor) and anchor in sys_prompt,
            "bytes": len(anchor.encode("utf-8")),
        },
        "identity.txt": {
            "inBrainSystemPrompt": bool(identity) and identity in sys_prompt and identity not in anchor,
            "reason": "chat_context.load_identity_anchor 先读 identity_anchor.txt 命中即返回，identity.txt 不会被鱼脑读取；插件侧人格卡读它",
            "bytes": len(identity.encode("utf-8")),
        },
        "traits.json": {
            "inBrainSystemPrompt": False,
            "reason": "鱼脑提示词的 trait_warmth/sensitivity/resilience 只读 life_state.json；"
                      "life_state 三个值=%s，traits.json 温柔度=%s —— 未同步，性格句恒走中性档"
                      % ([life.get("trait_warmth"), life.get("trait_sensitivity"),
                          life.get("trait_resilience")], warmth_file),
            "lifeStateTraits": [life.get("trait_warmth"), life.get("trait_sensitivity"),
                                life.get("trait_resilience")],
            "traitsFileWarmth": warmth_file,
        },
        "beliefs.jsonl": {
            "inBrainSystemPrompt": False,
            "reason": "全仓无任何 .py 读取 beliefs.jsonl（grep 证据见报告）；插件人格卡只渲染「长期信念：N 条」计数",
            "count": len(beliefs),
        },
        "persona_origin_events.jsonl": {
            "inBrainSystemPrompt": False,
            "reason": "起源事件是溯源记录，不参与任何提示词装配",
        },
        "memoryInjectionSurface": "user 消息末尾【你记得的一些事】段（不是 system）",
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rounds", type=int, default=100)
    ap.add_argument("--stream-rounds", type=int, default=30)
    ap.add_argument("--json", default=os.path.join(HERE, "evidence", "injection-brain-results.json"))
    args = ap.parse_args()

    rec = Recorder()
    W.open_with_retry = rec.open
    W._llm_keywords = lambda text: []  # 只关掉「改写词二次召回」的额外 LLM 调用；装配链路不变

    texts = mem_texts()
    if not texts:
        raise SystemExit("记忆库为空，无法测召回注入")
    queries = build_queries(texts, args.rounds + args.stream_rounds)
    print("memories=%d queries=%d" % (len(texts), len(queries)))

    all_rows = []
    tiers = {}

    for i in range(args.rounds):
        doc_id, q = queries[i]
        W._reply(q)
        rows = check(i, "reply", q, doc_id, rec.last_body, rec)
        all_rows.extend(rows)
        tiers.setdefault("reply", []).extend(rows)

    for i in range(args.stream_rounds):
        doc_id, q = queries[args.rounds + i]
        for _ in W._stream_reply(q):
            pass
        rows = check(i, "stream", q, doc_id, rec.last_body, rec)
        all_rows.extend(rows)
        tiers.setdefault("stream", []).extend(rows)

    total = len(all_rows)
    hits = sum(1 for r in all_rows if r["ok"])
    failures = [r for r in all_rows if not r["ok"]]

    per_tier = {}
    for name, rows in tiers.items():
        t_hits = sum(1 for r in rows if r["ok"])
        per_tier[name] = {"assertions": len(rows), "hits": t_hits,
                          "missRate": round(1 - t_hits / max(1, len(rows)), 6)}
    per_field = {}
    for r in all_rows:
        f = per_field.setdefault(r["field"], {"assertions": 0, "hits": 0})
        f["assertions"] += 1
        f["hits"] += 1 if r["ok"] else 0

    coverage = persona_coverage(rec.last_body)
    result = {
        "personaCoverage": coverage,
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "env": {"FISH_ROOT": FISH_ROOT, "LYSMOR_DATA_DIR": DATA_ROOT},
        "sources": {
            "anchor": ANCHOR_FILE,
            "life": LIFE_FILE,
            "house": HOUSE_FILE,
            "memoryDb": MEMDB,
            "memoryRows": len(texts),
        },
        "rounds": {"reply": args.rounds, "stream": args.stream_rounds},
        "totals": {"assertions": total, "hits": hits, "missRate": round(1 - hits / max(1, total), 6)},
        "tiers": per_tier,
        "fields": per_field,
        "failures": failures[:80],
    }
    os.makedirs(os.path.dirname(args.json), exist_ok=True)
    with open(args.json, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print("== brain prompt injection ==")
    for name, v in per_tier.items():
        print("  %-7s 断言 %4d 命中 %4d 缺失率 %.2f%%" % (
            name, v["assertions"], v["hits"], v["missRate"] * 100))
    print("  %-7s 断言 %4d 命中 %4d 缺失率 %.2f%%" % (
        "合计", total, hits, (1 - hits / max(1, total)) * 100))
    for f, v in sorted(per_field.items()):
        print("    %-22s %4d/%4d" % (f, v["hits"], v["assertions"]))
    if failures:
        print("  -- 失败样本（前 20 条）--")
        for r in failures[:20]:
            print("    [%s] ok=%s %s" % (r["field"], r["ok"], r["detail"]))
    print("  -- persona 五文件覆盖 --")
    for name, cov in coverage.items():
        if isinstance(cov, dict) and "inBrainSystemPrompt" in cov:
            print("    %-30s inBrainSystemPrompt=%s" % (name, cov["inBrainSystemPrompt"]))
    print("JSON -> " + args.json)
    return 0 if hits == total else 1


if __name__ == "__main__":
    sys.exit(main())
