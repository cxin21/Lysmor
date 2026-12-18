# -*- coding: utf-8 -*-
"""Read-only migration report agent for an imported fishpack.

Reads a local migrated data root, builds a bounded dossier, then calls the
user's OpenAI-compatible API to summarize what must be preserved and what needs
adaptation. It never writes to the migrated data root and never calls any
project server; only the user's configured API endpoint is used.
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sqlite3
import sys
import time
import urllib.parse
import urllib.request

_RUNTIME_DIR = os.path.dirname(os.path.abspath(__file__))
_LIFEKERNEL_DIR = os.path.join(_RUNTIME_DIR, "fish_runtime", "lifekernel")
if _LIFEKERNEL_DIR not in sys.path:
    sys.path.insert(0, _LIFEKERNEL_DIR)

MAX_IDENTITY = 5000
MAX_ITEMS = 12
MAX_ITEM_CHARS = 240


def _read(path, limit=MAX_IDENTITY):
    try:
        text = open(path, encoding="utf-8-sig", errors="replace").read()
    except OSError:
        return ""
    return text[:limit]


def _json(path, default):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return default


def _jsonl(path, limit=MAX_ITEMS):
    rows = []
    try:
        with open(path, encoding="utf-8-sig", errors="replace") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    rows.append(json.loads(line))
                except Exception:
                    continue
                if len(rows) >= limit:
                    break
    except OSError:
        pass
    return rows


def _memory_samples(root):
    db = os.path.join(root, "livingmemory", "livingmemory.db")
    if not os.path.isfile(db):
        return {"documents": 0, "samples": []}
    con = sqlite3.connect("file:" + db.replace("\\", "/") + "?mode=ro", uri=True)
    try:
        con.row_factory = sqlite3.Row
        try:
            count = con.execute("select count(*) from documents").fetchone()[0]
        except Exception:
            count = 0
        samples = []
        try:
            for row in con.execute("select text, metadata from documents order by id desc limit ?", (MAX_ITEMS,)):
                samples.append({"text": str(row["text"] or "")[:MAX_ITEM_CHARS],
                                "metadata": str(row["metadata"] or "")[:MAX_ITEM_CHARS]})
        except Exception:
            pass
        return {"documents": count, "samples": samples}
    finally:
        con.close()


def build_dossier(root):
    identity = _read(os.path.join(root, "state", "persona", "identity.txt"))
    anchor = _read(os.path.join(root, "state", "persona", "identity_anchor.txt"))
    traits = _json(os.path.join(root, "state", "persona", "traits.json"), {})
    rel = _json(os.path.join(root, "state", "relationship.json"), {})
    self_ctx = _json(os.path.join(root, "state", "self.json"), {})
    life = _json(os.path.join(root, "lifekernel", "state", "life_state.json"), {})
    beliefs = _jsonl(os.path.join(root, "state", "persona", "beliefs.jsonl"))
    origins = _jsonl(os.path.join(root, "state", "persona", "persona_origin_events.jsonl"))
    life_keys = ["emotion_level", "energy", "hunger", "thirst", "valence",
                 "clinginess", "loneliness", "irritability", "asleep",
                 "activity", "activity_note"]
    return {
        "identity": identity,
        "identity_anchor": anchor,
        "traits": traits,
        "relationship": rel,
        "self": self_ctx,
        "life_state": {k: life.get(k) for k in life_keys},
        "beliefs": beliefs,
        "origins": origins,
        "memory": _memory_samples(root),
    }


SYSTEM_PROMPT = """你是 Lysmor 鱼鱼数据迁移分析器。你只做只读分析，不重写身份、不重写记忆、不改人格。
输入是一份用户鱼鱼的本地快照摘要。请只用 JSON 输出，不要 Markdown，不要额外解释。
JSON 字段：
{
  "identity_summary": "她是谁、和用户的关系，简短事实",
  "relationship_summary": "信任/亲密/依赖/孤独和关系层级",
  "state_summary": "当前生理/情绪/活动",
  "core_memories": [{"text": "需要保留的核心记忆摘要", "importance": 0.0}],
  "personality_observations": ["来自 traits/信念/记忆的观察"],
  "migration_risks": ["迁移时可能丢失或变形的部分"],
  "recommended_actions": ["给迁移器的建议，只读/保留/校验"],
  "do_not_change": ["绝不能改写的内容"]
}
硬规则：
- 不生成新人格，不润色原身份。
- 不把身份改写成行为指令。
- 不删除、不合并、不覆盖原记忆。
- 不确定的内容写进 migration_risks，不要编造。
"""


def _load_api(config_path):
    cfg = _json(config_path, {})
    sources = {str(s.get("id")): s for s in (cfg.get("provider_sources") or []) if isinstance(s, dict)}
    models = [m for m in (cfg.get("provider") or []) if isinstance(m, dict)]
    if not models:
        raise ValueError("no provider in config")
    model = models[0]
    source = sources.get(str(model.get("provider_source_id") or ""))
    if not source:
        raise ValueError("provider source missing")
    base = str(source.get("api_base") or "").rstrip("/")
    parsed = urllib.parse.urlparse(base)
    # 本机回环上的 OpenAI 兼容服务（Ollama / LM Studio / DSH 本地代理）通常是明文 http；
    # 纯本地部署没有 TLS 也能闭环，故放行 loopback 的 http，其余仍强制 https。
    loopback = (parsed.hostname or "") in ("127.0.0.1", "localhost", "::1")
    if (parsed.scheme != "https" and not (parsed.scheme == "http" and loopback)) or not parsed.netloc:
        raise ValueError("api_base must be https (loopback http 亦可用)")
    keys = [str(k).strip() for k in (source.get("key") or []) if str(k).strip()]
    if not keys:
        raise ValueError("api key missing")
    return {
        "base": base,
        "key": keys[0],
        "model": str(model.get("model") or ""),
        "timeout": float(model.get("timeout") or 120),
    }


def call_api(api, dossier):
    body = {
        "model": api["model"],
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": json.dumps(dossier, ensure_ascii=False)},
        ],
        "stream": False,
        "temperature": 0.2,
        "max_tokens": 1200,
    }
    req = urllib.request.Request(
        api["base"] + "/chat/completions",
        data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
        method="POST",
        headers={"Authorization": "Bearer " + api["key"], "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=api["timeout"]) as resp:
        raw = resp.read().decode("utf-8")
    obj = json.loads(raw)
    text = str(obj["choices"][0]["message"]["content"] or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        text = text[text.find("{"):]
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end < 0:
        raise ValueError("model did not return JSON")
    return json.loads(text[start:end + 1])


MIGRATION_FILES = (
    "state/persona/identity.txt",
    "state/persona/identity_anchor.txt",
    "state/persona/traits.json",
    "state/persona/beliefs.jsonl",
    "state/persona/persona_origin_events.jsonl",
    "state/relationship.json",
    "state/self.json",
    "lifekernel/state/life_state.json",
    "livingmemory/livingmemory.db",
    "state/social/events.jsonl",
    "state/social/snapshot.json",
)


def preview_migration(source_root, target_root):
    source_root = os.path.abspath(source_root)
    target_root = os.path.abspath(target_root)
    if source_root == target_root:
        return {"ok": False, "error": "source_equals_target"}
    files = []
    for rel in MIGRATION_FILES:
        src = os.path.join(source_root, rel)
        if os.path.isfile(src):
            files.append({"path": rel, "size": os.path.getsize(src)})
    has_identity = any(x["path"] in ("state/persona/identity.txt",
                                     "state/persona/identity_anchor.txt") for x in files)
    target_files = []
    if os.path.isdir(target_root):
        for base, dirs, names in os.walk(target_root):
            dirs[:] = [d for d in dirs if d not in ("__pycache__", ".git")]
            for n in names:
                target_files.append(os.path.relpath(os.path.join(base, n), target_root).replace("\\", "/"))
    return {
        "ok": bool(files) and has_identity,
        "source": source_root,
        "target": target_root,
        "files": files,
        "target_exists": os.path.isdir(target_root),
        "target_files": len(target_files),
        "requires_confirm": True,
    }


def commit_migration(source_root, target_root, confirm=False):
    preview = preview_migration(source_root, target_root)
    if not preview.get("ok"):
        return {"ok": False, "error": "preview_failed", "preview": preview}
    if not confirm:
        return {"ok": False, "error": "confirmation_required", "preview": preview}
    source_root = os.path.abspath(source_root)
    target_root = os.path.abspath(target_root)
    social_rel_paths = ("state/social/events.jsonl", "state/social/snapshot.json")
    target_ledger_path = os.path.join(target_root, "state", "social", "events.jsonl")
    target_had_ledger = os.path.exists(target_ledger_path)
    backup = None
    if os.path.isdir(target_root) and os.listdir(target_root):
        backup = target_root + ".bak-" + time.strftime("%Y%m%d-%H%M%S")
        shutil.copytree(target_root, backup)
    os.makedirs(target_root, exist_ok=True)
    copied = []
    preserved = []
    for item in preview["files"]:
        rel = item["path"]
        if target_had_ledger and rel in social_rel_paths:
            preserved.append(rel)
            continue
        src = os.path.join(source_root, rel)
        dst = os.path.join(target_root, rel)
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)
        copied.append(rel)
    social_report = None
    if not target_had_ledger:
        try:
            from social import migrate_from_legacy
            social_report = migrate_from_legacy(target_root, apply=True)
        except Exception as exc:  # noqa: BLE001
            social_report = {"ok": False, "error": str(exc)}
    else:
        social_report = {
            "ok": True, "apply": False, "applied": False, "skipped": True,
            "reason": "target_ledger_exists",
        }
    persona_report = None
    warnings = []
    try:
        from social.seed_defaults import sanitize_legacy_persona_files
        persona_report = sanitize_legacy_persona_files(target_root, apply=True, backup=True)
    except Exception as exc:  # noqa: BLE001
        persona_report = {"ok": False, "error": str(exc)}
        warnings.append("persona sanitize failed: " + str(exc))
    if social_report and not social_report.get("ok", True):
        warnings.append("social migration failed: " + str(social_report.get("error") or ""))
    report = {
        "ok": True,
        "source": source_root,
        "target": target_root,
        "backup": backup,
        "files": copied,
        "preserved": preserved,
        "social": social_report,
        "persona_sanitize": persona_report,
        "warnings": warnings,
        "at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "confirmation": "explicit",
    }
    with open(os.path.join(target_root, "migration_commit.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    return report


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-root", required=True)
    ap.add_argument("--config", default=os.environ.get("FISH_LLM_CONFIG") or "")
    ap.add_argument("--out", default="")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()
    root = os.path.abspath(args.data_root)
    dossier = build_dossier(root)
    out = args.out or os.path.join(root, "migration_llm_report.json")
    result = {"ok": True, "mode": "dry_run" if args.dry_run else "api",
              "data_root": root, "dossier_summary": {
                  "identity_chars": len(dossier["identity"]),
                  "anchor_chars": len(dossier["identity_anchor"]),
                  "beliefs": len(dossier["beliefs"]),
                  "origins": len(dossier["origins"]),
                  "memory_documents": dossier["memory"]["documents"],
              }}
    if not args.dry_run:
        if not args.config:
            print(json.dumps({"ok": False, "error": "missing --config"}, ensure_ascii=False))
            return 2
        api = _load_api(args.config)
        result["report"] = call_api(api, dossier)
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print(json.dumps({"ok": True, "out": out, "mode": result["mode"],
                      "dossier_summary": result["dossier_summary"]}, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
