# -*- coding: utf-8 -*-
"""纠正记忆（D-12）：视频/陪玩侧的「纠正 关键词 => 正确内容」依赖这个 CLI，但它全仓不存在。

设计（人话）：
  她说错的旧记忆不直接抹掉，而是标成 archived（留底、可追溯），再写入一条新的、
  标 source=memory_correct、replaces=旧 id 的记忆。这样「我记的是新的」与
  「旧的那条我留着当底」两句承诺同时成立。

接口（与 code/video/server.py 的 _memfix_tool 约定一致）：
  --find <关键词> --json            → {"ok":true,"items":[{"id","when","text"}]}
  --apply --id N --text <新内容> --why <原因> --json
                                    → {"ok":true,"old_id":N,"new_id":"<doc_id>"}
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
import time

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
_LK = os.path.join(_ROOT, "runtime", "fish_runtime", "lifekernel")
if _LK not in sys.path:
    sys.path.insert(0, _LK)
import memory_writer as _mw  # noqa: E402

DATA = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), "data")
DB = os.path.join(DATA, "livingmemory", "livingmemory.db")


def _connect():
    if not os.path.exists(DB):
        raise FileNotFoundError(DB)
    return sqlite3.connect(DB, timeout=10)


def find(keyword: str, limit: int = 10):
    kw = str(keyword or "").strip()
    items = []
    con = _connect()
    try:
        escaped = kw.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        rows = con.execute(
            "select id, text, metadata, created_at from documents "
            "where text like ? escape '\\' and " + _mw.active_sql() +
            " order by id desc limit ?",
            ("%" + escaped + "%", int(limit)),
        ).fetchall()
    finally:
        con.close()
    for rid, text, meta, created in rows:
        try:
            md = json.loads(meta or "{}")
        except Exception:  # noqa: BLE001
            md = {}
        if str(md.get("status") or "active") != "active":
            continue
        items.append({"id": rid, "when": str(created or ""), "text": str(text or "")[:200]})
    return items


def apply_fix(rid: int, text: str, why: str = ""):
    new_text = str(text or "").strip()
    if not new_text:
        return {"ok": False, "error": "新内容为空"}
    con = _connect()
    try:
        row = con.execute("select id, doc_id, text, metadata from documents where id = ?", (int(rid),)).fetchone()
        if not row:
            return {"ok": False, "error": "没有第 %d 条记忆" % int(rid)}
        old_id, old_doc_id, old_text, old_meta = row
        try:
            md = json.loads(old_meta or "{}")
        except Exception:  # noqa: BLE001
            md = {}
        if not isinstance(md, dict):
            md = {}
        status = str(md.get("status") or "active")
        if status != "active":
            return {"ok": False, "error": "只能纠正 active 记忆（当前状态：%s）" % status}
        md["status"] = "archived"
        md["archived_reason"] = "memory_correct"
        md["archived_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        md["archived_why"] = str(why or "")[:200]
        run_id = "memory_correct:%s:%s" % (int(old_id), int(time.time() * 1000))
        upd = _mw.write({
            "op": "update", "row": {"id": int(old_id), "metadata": md},
            "runId": run_id, "textSha": _mw.text_sha(old_text), "con": con,
        })
        if upd.get("action") != "updated":
            con.rollback()
            return {"ok": False, "error": "旧记忆归档失败"}
        derived_archived = 0
        try:
            drows = con.execute(
                "select rowid, metadata from documents where json_valid(metadata) = 1 "
                "and json_extract(metadata,'$.derived_from') = ?",
                (str(old_doc_id or ""),),
            ).fetchall()
        except sqlite3.Error:
            drows = []
        for drowid, dmeta_raw in drows:
            try:
                dmd = json.loads(dmeta_raw or "{}")
                if not isinstance(dmd, dict):
                    dmd = {}
            except Exception:  # noqa: BLE001
                dmd = {}
            if str(dmd.get("status") or "active") != "active":
                continue
            dmd["status"] = "archived"
            dmd["archived_reason"] = "memory_correct_parent"
            dmd["archived_at"] = md["archived_at"]
            dmd["archived_by"] = "fix"
            _mw.write({"op": "update", "row": {"rowid": int(drowid), "metadata": dmd}, "con": con})
            derived_archived += 1
        new_doc_id = "fix-%d-%d" % (int(old_id), int(time.time_ns()))
        new_meta = {
            "source": "memory_correct",
            "create_time": time.time(),
            "importance": 0.8,
            "status": "active",
            "replaces": str(old_doc_id or ""),
            "why": str(why or "")[:200],
        }
        ins = _mw.write({
            "op": "insert",
            "row": {"doc_id": new_doc_id, "text": new_text[:4000], "metadata": new_meta},
            "runId": run_id, "textSha": _mw.text_sha(new_text[:4000]), "con": con,
        })
        if ins.get("action") != "inserted":
            con.rollback()
            return {"ok": False, "error": "写入新记忆失败（doc_id 冲突或未写入）"}
        facts_written = 0
        if str(md.get("source") or "") in ("dsh_turn", "video_dialog"):
            try:
                import memory_consolidate as _mc
                for fact in _mc.extract_durable_memories(new_text):
                    canon = _mc._canonical_fact(fact["text"])
                    fdoc = "fixfact-" + hashlib.sha1(
                        (new_doc_id + "|" + fact["kind"] + "|" + canon).encode("utf-8")
                    ).hexdigest()[:12]
                    fmeta = {
                        "source": "dsh_memory", "kind": fact["kind"],
                        "importance": fact["importance"], "pinned": fact["pinned"],
                        "status": "active", "channel": "memory_correct",
                        "create_time": time.time(), "derived_from": new_doc_id,
                    }
                    if fact.get("slot"):
                        fmeta["slot"] = fact["slot"]
                    fres = _mw.write({
                        "op": "insert",
                        "row": {"doc_id": fdoc, "text": fact["text"], "metadata": fmeta},
                        "runId": "fixfact:" + new_doc_id + ":" + fdoc,
                        "textSha": _mw.text_sha(fact["text"]), "con": con,
                    })
                    if fres.get("action") == "inserted":
                        facts_written += 1
                        _mc._archive_superseded(con, fact.get("kind"), fact.get("slot"), fdoc)
            except Exception:  # noqa: BLE001
                pass
        con.commit()
        return {"ok": True, "old_id": int(old_id), "new_id": new_doc_id,
                "old_text": str(old_text or "")[:120],
                "derived_archived": derived_archived, "facts_written": facts_written}
    except Exception:
        try:
            con.rollback()
        except sqlite3.Error:
            pass
        raise
    finally:
        con.close()


def forget(rid: int, why: str = ""):
    """按用户要求遗忘一条记忆：经统一写者删除 documents 行并同步移除 FTS，永久不可召回。"""
    con = _connect()
    try:
        row = con.execute("select id, doc_id, metadata from documents where id = ?", (int(rid),)).fetchone()
        if not row:
            return {"ok": False, "error": "没有第 %d 条记忆" % int(rid)}
        old_id, old_doc_id, meta_raw = row
        try:
            md = json.loads(meta_raw or "{}")
            if not isinstance(md, dict):
                md = {}
        except Exception:  # noqa: BLE001
            md = {}
        _mw.record_tombstone(con, old_doc_id, original_id=int(old_id), action="forget",
                             reason=str(md.get("source") or ""), why=why)
        deleted_derived = 0
        try:
            children = con.execute(
                "select id, doc_id from documents where json_valid(metadata) = 1 "
                "and json_extract(metadata,'$.derived_from') = ?",
                (str(old_doc_id or ""),),
            ).fetchall()
        except sqlite3.Error:
            children = []
        for child_id, child_doc in children:
            _mw.record_tombstone(con, child_doc, original_id=int(child_id), action="forget",
                                 reason="derived_from:" + str(old_doc_id), why=why)
            dres = _mw.write({"op": "delete", "row": {"id": int(child_id)}, "con": con})
            if dres.get("action") == "deleted":
                deleted_derived += 1
        res = _mw.write({"op": "delete", "row": {"id": int(old_id)}, "con": con})
        con.commit()
        return {"ok": True, "forgotten": True, "id": int(old_id), "doc_id": str(old_doc_id or ""),
                "why": str(why or "")[:200], "deleted": bool(res.get("action") == "deleted"),
                "deleted_derived": deleted_derived}
    except Exception:
        try:
            con.rollback()
        except sqlite3.Error:
            pass
        raise
    finally:
        con.close()


def main(argv=None):
    global DB
    ap = argparse.ArgumentParser()
    ap.add_argument("--find")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--forget", action="store_true")
    ap.add_argument("--id", type=int)
    ap.add_argument("--text")
    ap.add_argument("--why", default="")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--db", default=DB)
    args = ap.parse_args(argv)
    if args.db:
        DB = args.db
    try:
        if args.find is not None:
            out = {"ok": True, "items": find(args.find)}
        elif args.apply:
            if args.id is None or not args.text:
                out = {"ok": False, "error": "需要 --id 与 --text"}
            else:
                out = apply_fix(args.id, args.text, args.why)
        elif args.forget:
            if args.id is None:
                out = {"ok": False, "error": "需要 --id"}
            else:
                out = forget(args.id, args.why)
        else:
            out = {"ok": False, "error": "需要 --find、--apply 或 --forget"}
    except Exception as exc:  # noqa: BLE001
        out = {"ok": False, "error": str(exc)[:200], "db": DB}
    print(json.dumps(out, ensure_ascii=False))
    return 0 if out.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
