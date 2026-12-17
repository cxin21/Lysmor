# -*- coding: utf-8 -*-
"""Generate structured first-run data for a brand-new fish.

The user's persona words are NOT written into the chat system prompt as a
personality script. They are used to generate structured seed data:
traits, relationship, origin memories, beliefs, physiological baseline and
self narrative. The runtime then drives behavior from those records.

Only the user's configured OpenAI-compatible API is called. No project server.
"""
from __future__ import annotations

import argparse
import copy
import importlib.util
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fish_migrate as mig  # noqa: E402
_TOOLS_S = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "code", "tools")
if _TOOLS_S not in sys.path:
    sys.path.insert(0, _TOOLS_S)
from jsonio import read_json   # 2026-12-16：显式关闭句柄

SYSTEM_PROMPT = """你是 Lysmor 的新鱼鱼初始化数据生成器。你只输出 JSON，不要 Markdown，不要解释。
用户会给你：名字、人设词、和用户的关系、称呼、世界观、边界。
你要把这些词转化成结构化数据，而不是直接写成行为指令。
输出 JSON：
{
  "identity_anchor": "最少的事实：她是谁、和用户什么关系、怎么称呼用户",
  "identity_text": "身份事实 + 关系 + 基本边界，不能包含具体说话风格教程",
  "traits": {"warmth":0.0,"sensitivity":0.0,"resilience":0.0,"trust":0.0},
  "relationship": {"trust":0.0,"affection":0.0,"dependence":0.0,"loneliness":0.0},
  "origin_memories": [{"kind":"identity|relation|habit|preference|event|wound","text":"一段具体记忆","importance":0.0}],
  "beliefs": [{"proposition":"她相信的事","confidence":0.0,"evidence_origin_ids":[]}],
  "life_state_overrides": {"dopamine":0.0,"oxytocin":0.0,"cortisol":0.0,"serotonin":0.0,"noradrenaline":0.0,"energy":0.0,"hunger":0.0,"thirst":0.0,"valence":0.0,"activity":"她正在做什么"},
  "self_narrative": "她对自己的叙述，第一人称",
  "opening": "她可能说的第一句话"
}
硬规则：
- 所有 traits/relationship/生理值在 0~1。
- origin_memories 8~20 条，必须是具体经历/习惯/关系事实，不是形容词。
- beliefs 3~8 条。
- 不要把“温柔/黏人”等词直接写成语气指令；把它们变成记忆、习惯、关系与生理基线。
- 不生成真实用户隐私，不编造未提供的事实。
"""


def _default_state():
    here = os.path.dirname(os.path.abspath(__file__))
    core = os.path.join(here, "fish_runtime", "lifekernel", "mood_prompt_core.py")
    if not os.path.isfile(core):
        core = os.path.join(here, "runtime", "fish_runtime", "lifekernel", "mood_prompt_core.py")
    if os.path.isfile(core):
        spec = importlib.util.spec_from_file_location("fish_seed_core", core)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        return copy.deepcopy(mod.DEFAULTS)
    # fallback minimal state; runtime will merge defaults
    return {
        "dopamine": 0.45, "oxytocin": 0.45, "cortisol": 0.35,
        "serotonin": 0.55, "noradrenaline": 0.5, "energy": 0.6,
        "hunger": 0.3, "thirst": 0.3, "valence": 0.1,
        "emotion_level": "平静", "activity": "发呆",
    }


def _clamp(v, default=0.5):
    try:
        x = float(v)
    except Exception:
        x = default
    return max(0.0, min(1.0, x))


def validate_seed(seed):
    problems = []
    if not isinstance(seed, dict):
        return {"ok": False, "problems": ["seed not object"]}
    anchor = str(seed.get("identity_anchor") or "").strip()
    if len(anchor) < 10:
        problems.append("identity_anchor too short")
    traits = seed.get("traits") or {}
    if not isinstance(traits, dict):
        problems.append("traits not object")
        traits = {}
    for k in ("warmth", "sensitivity", "resilience", "trust"):
        if k not in traits:
            problems.append("trait missing: " + k)
    rel = seed.get("relationship") or {}
    for k in ("trust", "affection", "dependence", "loneliness"):
        if k not in rel:
            problems.append("relationship missing: " + k)
    mems = seed.get("origin_memories") or []
    if not isinstance(mems, list) or not (8 <= len(mems) <= 20):
        problems.append("origin_memories must be 8..20")
    for m in mems:
        if not isinstance(m, dict) or len(str(m.get("text") or "").strip()) < 6:
            problems.append("bad origin memory")
            break
    beliefs = seed.get("beliefs") or []
    if not isinstance(beliefs, list) or not (3 <= len(beliefs) <= 8):
        problems.append("beliefs must be 3..8")
    if not str(seed.get("self_narrative") or "").strip():
        problems.append("self_narrative empty")
    return {"ok": not problems, "problems": problems}


def _level(score):
    levels = ["生疏", "熟悉", "亲近", "日常相处", "黏在一起"]
    return levels[min(len(levels) - 1, max(0, int(score * len(levels))))]


def write_seed(seed, target_root, confirm=False):
    rep = validate_seed(seed)
    if not rep.get("ok"):
        return {"ok": False, "error": "invalid_seed", "validate": rep}
    if not confirm:
        return {"ok": False, "error": "confirmation_required", "seed": seed}
    target_root = os.path.abspath(target_root)
    import shutil
    backup = None
    if os.path.isdir(target_root) and os.listdir(target_root):
        backup = target_root + ".bak-" + time.strftime("%Y%m%d-%H%M%S")
        shutil.copytree(target_root, backup)
    os.makedirs(os.path.join(target_root, "state", "persona"), exist_ok=True)
    os.makedirs(os.path.join(target_root, "lifekernel", "state"), exist_ok=True)
    os.makedirs(os.path.join(target_root, "livingmemory"), exist_ok=True)
    anchor = str(seed.get("identity_anchor") or "").strip()
    identity = str(seed.get("identity_text") or anchor).strip()
    open(os.path.join(target_root, "state", "persona", "identity_anchor.txt"), "w", encoding="utf-8").write(anchor)
    open(os.path.join(target_root, "state", "persona", "identity.txt"), "w", encoding="utf-8").write(identity)
    tr = seed.get("traits") or {}
    now = time.strftime("%Y-%m-%d %H:%M:%S")
    traits = {
        "schema_version": 1,
        "signed": {
            "trait_warmth": {"label": "温柔度", "value": _clamp(tr.get("warmth")), "base_value": _clamp(tr.get("warmth")), "status": "signed", "updated_at": now, "history": []},
            "trait_sensitivity": {"label": "敏感度", "value": _clamp(tr.get("sensitivity")), "base_value": _clamp(tr.get("sensitivity")), "status": "signed", "updated_at": now, "history": []},
            "trait_resilience": {"label": "韧性", "value": _clamp(tr.get("resilience")), "base_value": _clamp(tr.get("resilience")), "status": "signed", "updated_at": now, "history": []},
            "dad_model": {"label": "对用户的可靠感", "value": _clamp(tr.get("trust")), "base_value": _clamp(tr.get("trust")), "status": "signed", "updated_at": now, "history": []},
        },
    }
    json.dump(traits, open(os.path.join(target_root, "state", "persona", "traits.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    rel = seed.get("relationship") or {}
    trust = _clamp(rel.get("trust")); aff = _clamp(rel.get("affection"))
    dep = _clamp(rel.get("dependence")); lonely = _clamp(rel.get("loneliness"))
    relationship = {
        "schema_version": 1, "observed_at": now, "source": "fresh_seed",
        "trust": trust, "affection": aff, "dependence": dep, "loneliness": lonely,
        "level": _level((trust + aff + dep) / 3.0), "events": [],
    }
    json.dump(relationship, open(os.path.join(target_root, "state", "relationship.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    with open(os.path.join(target_root, "state", "persona", "beliefs.jsonl"), "w", encoding="utf-8") as f:
        for i, b in enumerate(seed.get("beliefs") or []):
            row = {"id": "b_seed_%02d" % i, "proposition": str(b.get("proposition") or ""),
                   "confidence": _clamp(b.get("confidence"), 0.6), "evidence": [],
                   "status": "active", "signed_by": "fresh_seed", "created_at": now}
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    with open(os.path.join(target_root, "state", "persona", "persona_origin_events.jsonl"), "w", encoding="utf-8") as f:
        for i, m in enumerate(seed.get("origin_memories") or []):
            row = {"id": "origin_seed_%02d" % i, "kind": str(m.get("kind") or "event"),
                   "text": str(m.get("text") or ""), "importance": _clamp(m.get("importance"), 0.6),
                   "source": "fresh_seed", "status": "candidate", "created_at": now}
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    narrative = str(seed.get("self_narrative") or "").strip()
    self_ctx = {"updated": time.time(), "did": 0, "failed": 0, "wants": 0,
                "summary": narrative[:200], "narrative": narrative}
    json.dump(self_ctx, open(os.path.join(target_root, "state", "self.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    state = _default_state()
    # 人格特质真值来自 traits.json（signed）；state 的 0.5 只是出厂占位，初始化时写入同一份 signed 值，
    # 否则 mood_prompt_core 与 lifeviz 会一直显示 0.5，与人格档案不一致。
    for state_key, tr_key in (("trait_warmth", "warmth"), ("trait_sensitivity", "sensitivity"),
                              ("trait_resilience", "resilience"), ("dad_model", "trust")):
        if tr.get(tr_key) is not None:
            state[state_key] = _clamp(tr.get(tr_key))
    over = seed.get("life_state_overrides") or {}
    for k in ("dopamine", "oxytocin", "cortisol", "serotonin", "noradrenaline",
              "energy", "hunger", "thirst", "valence"):
        if k in over:
            state[k] = _clamp(over[k], 0.5)
    state["last_update"] = time.time()
    state["last_msg"] = time.time()
    state["emotion_level"] = state.get("emotion_level") or "平静"
    state["activity"] = str(over.get("activity") or "发呆")
    json.dump(state, open(os.path.join(target_root, "lifekernel", "state", "life_state.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    report = {"ok": True, "target": target_root, "backup": backup,
              "origins": len(seed.get("origin_memories") or []),
              "beliefs": len(seed.get("beliefs") or []),
              "at": now, "confirmation": "explicit"}
    json.dump(report, open(os.path.join(target_root, "seed_report.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return report


def generate(fields, config_path):
    api = mig._load_api(config_path)
    prompt = {"name": fields.get("name"), "persona_words": fields.get("persona_words"),
              "relationship": fields.get("relationship"),
              "user_address": fields.get("user_address"),
              "world": fields.get("world"), "boundaries": fields.get("boundaries")}
    req = urllib.request.Request(
        api["base"] + "/chat/completions",
        data=json.dumps({
            "model": api["model"],
            "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                         {"role": "user", "content": json.dumps(prompt, ensure_ascii=False)}],
            "stream": False, "temperature": 0.7, "max_tokens": 1600,
        }, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={"Authorization": "Bearer " + api["key"], "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=api["timeout"]) as r:
        obj = json.loads(r.read().decode("utf-8"))
    text = str(obj["choices"][0]["message"]["content"] or "").strip()
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("model did not return JSON")
    return json.loads(text[start:end + 1])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True)
    ap.add_argument("--config", default=os.environ.get("FISH_LLM_CONFIG") or "")
    ap.add_argument("--data-root", required=True)
    ap.add_argument("--confirm", action="store_true")
    args = ap.parse_args()
    fields = read_json(args.input, encoding="utf-8-sig")   # 原样保留 utf-8-sig（BOM 文件）
    seed = generate(fields, args.config)
    out = write_seed(seed, args.data_root, confirm=args.confirm)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    return 0 if out.get("ok") else 2


if __name__ == "__main__":
    raise SystemExit(main())
