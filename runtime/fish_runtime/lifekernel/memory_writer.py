# -*- coding: utf-8 -*-
"""M4-2 统一记忆写者 + FTS 一致性维护。

所有对 documents 表的 INSERT / UPDATE / DELETE 都必须经过本模块的 write()：
  - 同一事务内同步 livingmemory_memories_fts（只覆盖 active 行）
  - 写入层显式处理三处时间表示：
      outbox created_at: ISO UTC（输入）
      documents.created_at: 本地 YYYY-MM-DD HH:MM:SS
      metadata.create_time: 同一时刻的 epoch 秒（float）
  - 幂等：同一 runId + textSha 重放只落一条；doc_id 冲突也不重复写
  - 静态守卫（tests_py/test_static_guard.py）禁止其他生产 Python 裸写 documents

命令行入口：
  python memory_writer.py --verify-fts --db PATH
  python memory_writer.py --rebuild-fts --db PATH
  python memory_writer.py --verify-timestamps --db PATH
"""
from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

FTS_TABLE = "livingmemory_memories_fts"
TOMBSTONE_TABLE = "memory_tombstones"
LOCAL_TIME_FMT = "%Y-%m-%d %H:%M:%S"
_LOCAL_RE = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$")


class MemoryWriterError(RuntimeError):
    """写入/校验失败。"""


def text_sha(text):
    return hashlib.sha256(str(text or "").encode("utf-8")).hexdigest()


def active_sql(alias=""):
    """SQL 条件：status 缺省/空时按 active 处理；坏 JSON 也按 active（与既有读端一致）。"""
    p = (alias.rstrip(".") + ".") if alias else ""
    return (
        "(json_valid(" + p + "metadata) = 0 OR "
        "COALESCE(json_extract(CASE WHEN json_valid(" + p + "metadata) THEN " + p +
        "metadata ELSE '{}' END, '$.status'), 'active') = 'active')"
    )


def parse_local_created_at(value):
    """严格解析本地时间字符串；ISO/其它格式一律抛 ValueError（负控会变红）。"""
    s = str(value or "")
    if not _LOCAL_RE.match(s):
        raise ValueError("created_at 必须是本地 YYYY-MM-DD HH:MM:SS，得到: %r" % (s[:40],))
    return _dt.datetime.strptime(s, LOCAL_TIME_FMT)


def parse_iso_utc_to_epoch(value):
    """outbox 的 ISO UTC（也接受带偏移的 ISO）-> epoch 秒。"""
    s = str(value or "").strip()
    if not s:
        raise ValueError("空的 ISO 时间")
    if s.endswith("Z") or s.endswith("z"):
        s = s[:-1] + "+00:00"
    dt = _dt.datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=_dt.timezone.utc)
    return float(dt.timestamp())


def _format_local(epoch):
    return time.strftime(LOCAL_TIME_FMT, time.localtime(float(epoch)))


def _resolve_times(row, md, now=None):
    """返回 (本地 created_at 字符串, epoch 秒)。

    规则：row.created_at 存在时按其原表示解析：
      - 本地 YYYY-MM-DD HH:MM:SS -> 本地时区 epoch
      - ISO（含 T/Z/偏移）-> 按 ISO 解析（outbox 的 ISO UTC）
      - 其它 -> 抛 ValueError（fail-closed，不写坏行）
    否则用 row.created_at_ts / metadata.create_time / now 作为 epoch。
    """
    now = float(now if now is not None else time.time())
    raw = row.get("created_at")
    if raw is not None and str(raw).strip() != "":
        s = str(raw).strip()
        if _LOCAL_RE.match(s):
            epoch = parse_local_created_at(s).timestamp()
        elif ("T" in s) or re.search(r"(Z|[+-]\d{2}:?\d{2})$", s):
            epoch = parse_iso_utc_to_epoch(s)
        else:
            raise ValueError("无法识别的 created_at: %r" % (s[:40],))
    else:
        raw_ts = row.get("created_at_ts")
        if raw_ts is None:
            raw_ts = md.get("create_time")
        if raw_ts is None:
            raw_ts = row.get("at")
        if raw_ts is None:
            epoch = now
        else:
            try:
                epoch = float(raw_ts)
            except (TypeError, ValueError):
                raise ValueError("create_time 不是 epoch 秒: %r" % (raw_ts,))
            if not (epoch > 0):
                epoch = now
    return _format_local(epoch), float(epoch)


def _coerce_metadata(raw):
    if isinstance(raw, dict):
        return dict(raw)
    if raw is None or raw == "":
        return {}
    if isinstance(raw, str):
        try:
            obj = json.loads(raw)
        except (ValueError, TypeError) as exc:
            raise ValueError("metadata 不是合法 JSON: %s" % str(exc)[:80])
        if not isinstance(obj, dict):
            raise ValueError("metadata 必须是 JSON 对象")
        return dict(obj)
    raise ValueError("metadata 类型不支持: %s" % type(raw).__name__)


def _table_exists(con, name):
    return con.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1", (name,)
    ).fetchone() is not None


def ensure_tombstone_schema(con):
    """遗忘/纠错墓碑：阻止已删除或已归档的派生记忆被回放重新抽取。"""
    con.execute(
        "CREATE TABLE IF NOT EXISTS " + TOMBSTONE_TABLE + " ("
        "doc_id TEXT PRIMARY KEY, original_id INTEGER, action TEXT, "
        "reason TEXT, why TEXT, at TEXT)"
    )


def record_tombstone(con, doc_id, *, original_id=None, action="forget", reason="", why=""):
    if not doc_id:
        raise ValueError("tombstone 需要 doc_id")
    ensure_tombstone_schema(con)
    con.execute(
        "INSERT OR REPLACE INTO " + TOMBSTONE_TABLE +
        " (doc_id, original_id, action, reason, why, at) VALUES (?,?,?,?,?,?)",
        (str(doc_id), original_id, str(action or "")[:40], str(reason or "")[:120],
         str(why or "")[:400], time.strftime(LOCAL_TIME_FMT)),
    )


def is_tombstoned(con, doc_id):
    if not doc_id:
        return False
    try:
        if not _table_exists(con, TOMBSTONE_TABLE):
            return False
        return con.execute(
            "SELECT 1 FROM " + TOMBSTONE_TABLE + " WHERE doc_id = ? LIMIT 1",
            (str(doc_id),),
        ).fetchone() is not None
    except sqlite3.Error:
        return False


def _has_id_column(con):
    try:
        return any(r[1] == "id" for r in con.execute("PRAGMA table_info(documents)"))
    except sqlite3.Error:
        return False


def _backfill_active_fts(con):
    """把 documents 中当前 active 且正文非空的行全部写入 FTS（rowid = documents.rowid）。"""
    if not _table_exists(con, "documents"):
        return 0
    rows = con.execute(
        "SELECT rowid, doc_id, text FROM documents WHERE " + active_sql()
    ).fetchall()
    n = 0
    for rowid, doc_id, text in rows:
        content = "" if text is None else str(text)
        if content == "":
            # 空正文无法用整行短语 MATCH 验证，不进入 FTS（verify_fts 同样不计入）。
            continue
        con.execute(
            "INSERT INTO " + FTS_TABLE + "(rowid, content, doc_id) VALUES (?,?,?)",
            (int(rowid), content, str(doc_id)),
        )
        n += 1
    return n


def ensure_fts_schema(con):
    """确保 FTS 表存在；旧库缺表时建表并立即回填所有 active 旧行（M2）。"""
    if not _table_exists(con, FTS_TABLE):
        con.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS " + FTS_TABLE +
            " USING fts5(content, doc_id UNINDEXED)"
        )
        _backfill_active_fts(con)
        return True
    return False


def _sync_fts(con, rowid, doc_id, text, active):
    """把某一行的 FTS 状态对齐：先删该行旧索引（按 doc_id / rowid），active 再插入。"""
    con.execute(
        "DELETE FROM " + FTS_TABLE + " WHERE doc_id = ? OR rowid = ?",
        (doc_id, int(rowid)),
    )
    if active and str(text or "") != "":
        con.execute(
            "INSERT INTO " + FTS_TABLE + "(rowid, content, doc_id) VALUES (?,?,?)",
            (int(rowid), str(text or ""), str(doc_id)),
        )


def _is_active_meta(md):
    status = md.get("status")
    if status is None or str(status) == "":
        return True
    return str(status) == "active"


def _find_existing(con, rowid=None, doc_id=None, id_value=None):
    has_id = _has_id_column(con)
    id_expr = "id" if has_id else "NULL"
    if rowid is not None:
        return con.execute(
            "SELECT rowid, " + id_expr + " AS id, doc_id, text, metadata, created_at FROM documents WHERE rowid = ?",
            (int(rowid),)).fetchone()
    if id_value is not None:
        if not has_id:
            return con.execute(
                "SELECT rowid, NULL AS id, doc_id, text, metadata, created_at FROM documents WHERE rowid = ?",
                (int(id_value),)).fetchone()
        return con.execute(
            "SELECT rowid, id, doc_id, text, metadata, created_at FROM documents WHERE id = ?",
            (int(id_value),)).fetchone()
    if doc_id is not None:
        return con.execute(
            "SELECT rowid, " + id_expr + " AS id, doc_id, text, metadata, created_at FROM documents WHERE doc_id = ?",
            (str(doc_id),)).fetchone()
    return None


def _do_insert(con, row, run_id, sha):
    doc_id = row.get("doc_id") or row.get("docId")
    if not doc_id:
        raise ValueError("insert 需要 row.doc_id")
    doc_id = str(doc_id)
    text = "" if row.get("text") is None else str(row.get("text"))
    md = _coerce_metadata(row.get("metadata"))
    if "status" not in md or md.get("status") in (None, ""):
        md["status"] = "active"
    created_local, epoch = _resolve_times(row, md)
    md["create_time"] = epoch
    sha = sha or row.get("textSha") or md.get("text_sha") or text_sha(text)
    md["text_sha"] = sha
    run_id = run_id or row.get("runId") or md.get("run_id") or ""
    if run_id:
        md["run_id"] = str(run_id)
    has_id = _has_id_column(con)
    id_expr = "id" if has_id else "NULL AS id"

    # 幂等 1：同 runId + textSha 重放只落一条（S-28）
    if run_id:
        try:
            hit = con.execute(
                "SELECT rowid, " + id_expr + ", doc_id FROM documents "
                "WHERE json_valid(metadata) = 1 AND json_extract(metadata,'$.run_id') = ? "
                "AND json_extract(metadata,'$.text_sha') = ? LIMIT 1",
                (str(run_id), sha)).fetchone()
        except sqlite3.Error:
            hit = None
        if hit is not None:
            return {"ok": True, "action": "duplicate", "reason": "run_id+text_sha",
                    "rowid": hit[0], "id": hit[1], "doc_id": hit[2]}
    # 幂等 2：doc_id 已存在（旧行为：显式查重，不吞真错误）
    old = con.execute(
        "SELECT rowid, " + id_expr + ", doc_id FROM documents WHERE doc_id = ? LIMIT 1", (doc_id,)
    ).fetchone()
    if old is not None:
        return {"ok": True, "action": "duplicate", "reason": "doc_id",
                "rowid": old[0], "id": old[1], "doc_id": old[2]}

    cur = con.execute(
        "INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)",
        (doc_id, text, json.dumps(md, ensure_ascii=False), created_local),
    )
    rowid = cur.lastrowid
    if rowid is None:
        got = con.execute("SELECT rowid FROM documents WHERE doc_id = ?", (doc_id,)).fetchone()
        rowid = got[0] if got else None
    active = _is_active_meta(md)
    _sync_fts(con, rowid, doc_id, text, active)
    id_val = None
    if has_id:
        try:
            got2 = con.execute("SELECT id FROM documents WHERE rowid = ?", (int(rowid),)).fetchone()
            id_val = got2[0] if got2 else None
        except sqlite3.Error:
            id_val = None
    return {"ok": True, "action": "inserted", "rowid": int(rowid), "id": id_val,
            "doc_id": doc_id,
            "fts": "inserted" if (active and text != "") else "skipped",
            "created_at": created_local, "create_time": epoch}


def _do_update(con, row, run_id, sha):
    old = _find_existing(con, rowid=row.get("rowid"), id_value=row.get("id"),
                         doc_id=row.get("doc_id"))
    if old is None:
        raise LookupError("要更新的记忆不存在: %r" % ({k: row.get(k) for k in ("id", "doc_id", "rowid")},))
    rowid, id_val, doc_id, old_text, old_meta_raw, old_created = old
    try:
        old_md = json.loads(old_meta_raw or "{}")
        if not isinstance(old_md, dict):
            old_md = {}
    except (ValueError, TypeError):
        old_md = {}
    if "metadata" in row and row.get("metadata") is not None:
        md = _coerce_metadata(row.get("metadata"))
    else:
        md = dict(old_md)
    patch = row.get("metadata_patch")
    if isinstance(patch, dict):
        md.update(patch)
    # 单字段便捷写法（row.status / importance / pinned ...）
    for k in ("status", "importance", "pinned", "duplicate_of", "superseded_by", "archived_reason"):
        if k in row and row.get(k) is not None:
            md[k] = row.get(k)
    text = old_text if row.get("text") is None else str(row.get("text"))
    # H2：update 只写调用方显式传入的字段。run_id/text_sha 属于审计戳，
    # 仅当调用方在 spec 里显式传 runId / textSha 时才写入；绝不自动补算。
    if run_id:
        md["run_id"] = str(run_id)
    if sha:
        md["text_sha"] = str(sha)
    created_local = old_created
    if row.get("created_at") is not None or row.get("created_at_ts") is not None:
        created_local, epoch = _resolve_times(row, md)
        md["create_time"] = epoch
    con.execute(
        "UPDATE documents SET text = ?, metadata = ?, created_at = ? WHERE rowid = ?",
        (text, json.dumps(md, ensure_ascii=False), created_local, int(rowid)),
    )
    active = _is_active_meta(md)
    _sync_fts(con, rowid, doc_id, text, active)
    return {"ok": True, "action": "updated", "rowid": int(rowid), "id": id_val,
            "doc_id": doc_id,
            "fts": "inserted" if (active and text != "") else "removed"}


def _do_delete(con, row):
    old = _find_existing(con, rowid=row.get("rowid"), id_value=row.get("id"),
                         doc_id=row.get("doc_id"))
    if old is None:
        return {"ok": True, "action": "missing"}
    rowid, id_val, doc_id = old[0], old[1], old[2]
    con.execute("DELETE FROM " + FTS_TABLE + " WHERE doc_id = ? OR rowid = ?",
                (doc_id, int(rowid)))
    con.execute("DELETE FROM documents WHERE rowid = ?", (int(rowid),))
    return {"ok": True, "action": "deleted", "rowid": int(rowid), "id": id_val, "doc_id": doc_id}


def write(spec, *, conn=None):
    """统一写者。spec = {op, row, runId, textSha, db?}。

    - op: "insert" | "update" | "delete"
    - row: insert: {doc_id, text, metadata, created_at?}
           update: {id|doc_id|rowid, metadata?, metadata_patch?, text?, created_at?}
    - conn 或 spec["con"]：调用方的 sqlite3 连接；传入时本函数不 commit/rollback，
      由调用方在同一事务里 commit/rollback（documents 与 FTS 在同一连接同一事务）。
    - 未传连接时用 spec["db"]/spec["db_path"] 打开连接，自动 BEGIN IMMEDIATE/COMMIT，
      异常回滚。
    """
    if not isinstance(spec, dict):
        raise TypeError("write(spec) 需要 dict")
    op = str(spec.get("op") or "").lower()
    row = spec.get("row")
    if not isinstance(row, dict):
        raise ValueError("write 需要 row 字典")
    run_id = spec.get("runId") if spec.get("runId") is not None else spec.get("run_id")
    sha = spec.get("textSha") if spec.get("textSha") is not None else spec.get("text_sha")
    con = conn if conn is not None else spec.get("con") or spec.get("conn")
    owned = False
    if con is None:
        db = spec.get("db") or spec.get("db_path")
        if not db:
            raise ValueError("write 需要 sqlite 连接或 db 路径")
        con = sqlite3.connect(str(db), timeout=10, isolation_level=None)
        owned = True
    try:
        if owned:
            con.execute("BEGIN IMMEDIATE")
        ensure_fts_schema(con)
        if op in ("insert", "create"):
            res = _do_insert(con, row, run_id, sha)
        elif op in ("update", "patch"):
            res = _do_update(con, row, run_id, sha)
        elif op in ("delete", "remove"):
            res = _do_delete(con, row)
        else:
            raise ValueError("不支持的 op: %r" % (op,))
        if owned:
            con.execute("COMMIT")
        return res
    except Exception:
        if owned:
            try:
                con.execute("ROLLBACK")
            except sqlite3.Error:
                pass
        raise
    finally:
        if owned:
            try:
                con.close()
            except sqlite3.Error:
                pass


# ---------------- FTS 一致性检查 / 重建 ----------------

def _open_conn(db_or_con):
    if isinstance(db_or_con, sqlite3.Connection):
        return db_or_con, False
    path = str(db_or_con)
    con = sqlite3.connect("file:" + path.replace("\\", "/") + "?mode=ro", uri=True, timeout=5)
    return con, True


def verify_fts(db_or_con):
    """校验 FTS 只覆盖 active 行且逐条整行 content 全等 MATCH 命中。

    返回 {ok, active, fts, missing:[doc_id], extra:[doc_id], errors:[...]}。
    返回绿必须同时满足：
      1) fts 行数 == active 行数
      2) 每条 active 行能用整行 content（短语转义）MATCH，且命中的 FTS 行
         content 与 doc_id 都与该行全等
      3) FTS 中没有非 active / 不存在的 doc_id
    """
    con, close = _open_conn(db_or_con)
    out = {"ok": False, "active": None, "fts": None,
           "missing": [], "extra": [], "errors": []}
    try:
        if not _table_exists(con, FTS_TABLE):
            out["errors"].append("fts_table_missing")
            return out
        rows = con.execute(
            "SELECT id, doc_id, text FROM documents WHERE " + active_sql()
        ).fetchall()
        # 空正文 active 行无法做整行 MATCH，按“不索引、不计入 FTS 覆盖”处理（L2），
        # 但仍用 active_total/empty_active 如实报出。
        indexable = []
        empty_active = 0
        for rid, doc_id, text in rows:
            text_s = "" if text is None else str(text)
            if text_s == "":
                empty_active += 1
                continue
            indexable.append((rid, str(doc_id), text_s))
        out["active_total"] = len(rows)
        out["empty_active"] = empty_active
        out["active"] = len(indexable)
        active_ids = {doc_id for _rid, doc_id, _text in indexable}
        out["fts"] = int(con.execute("SELECT COUNT(*) FROM " + FTS_TABLE).fetchone()[0])
        fts_rows = con.execute("SELECT doc_id, content FROM " + FTS_TABLE).fetchall()
        fts_ids = {str(r[0]) for r in fts_rows}
        out["extra"] = sorted(fts_ids - active_ids)
        for rid, doc_id, text in indexable:
            phrase = '"' + text.replace('"', '""') + '"'
            try:
                hits = con.execute(
                    "SELECT doc_id, content FROM " + FTS_TABLE + " WHERE " + FTS_TABLE + " MATCH ?",
                    (phrase,)).fetchall()
            except sqlite3.Error as exc:
                out["errors"].append("match_failed:%s:%s" % (doc_id, str(exc)[:80]))
                continue
            matched = any(str(h[0]) == doc_id and str(h[1]) == text for h in hits)
            if not matched:
                out["missing"].append(doc_id)
        if out["active"] != out["fts"]:
            out["errors"].append("count_mismatch:active=%s fts=%s" % (out["active"], out["fts"]))
        if out["extra"]:
            out["errors"].append("extra_fts_rows:%d" % len(out["extra"]))
        if out["missing"]:
            out["errors"].append("missing_active_rows:%d" % len(out["missing"]))
        out["ok"] = (not out["errors"]) and not out["missing"] and not out["extra"]
        return out
    finally:
        if close:
            con.close()


def rebuild_fts(db_or_con):
    """清空并重建 FTS，只写入 status='active' 行（rowid = documents.rowid）。"""
    con, close = _open_conn(db_or_con)
    if close:
        # rebuild 需要写权限，重新打开读写连接
        path = str(db_or_con)
        con.close()
        con = sqlite3.connect(path, timeout=10, isolation_level=None)
    try:
        if close:
            con.execute("BEGIN IMMEDIATE")
        ensure_fts_schema(con)
        con.execute("DELETE FROM " + FTS_TABLE)
        rows = con.execute(
            "SELECT rowid, doc_id, text FROM documents WHERE " + active_sql() +
            " AND text IS NOT NULL AND text <> ''"
        ).fetchall()
        for rowid, doc_id, text in rows:
            con.execute(
                "INSERT INTO " + FTS_TABLE + "(rowid, content, doc_id) VALUES (?,?,?)",
                (int(rowid), "" if text is None else str(text), str(doc_id)))
        if close:
            con.execute("COMMIT")
        res = verify_fts(con if not close else db_or_con)
        res["rebuilt"] = len(rows)
        return res
    except Exception:
        if close:
            try:
                con.execute("ROLLBACK")
            except sqlite3.Error:
                pass
        raise
    finally:
        if close:
            try:
                con.close()
            except sqlite3.Error:
                pass


def verify_timestamps(db_or_con):
    """检查三处时间表示：created_at 本地格式、metadata.create_time 同刻 epoch 秒。"""
    con, close = _open_conn(db_or_con)
    out = {"ok": False, "checked": 0, "issues": []}
    try:
        rows = con.execute("SELECT id, created_at, metadata FROM documents").fetchall()
        out["checked"] = len(rows)
        for rid, created, meta_raw in rows:
            issue = []
            epoch = None
            if not _LOCAL_RE.match(str(created or "")):
                issue.append("created_at_not_local:%r" % (str(created)[:30],))
            else:
                try:
                    epoch = parse_local_created_at(str(created)).timestamp()
                except ValueError:
                    issue.append("created_at_unparseable")
            md = None
            try:
                md = json.loads(meta_raw or "{}")
            except (ValueError, TypeError):
                issue.append("metadata_invalid_json")
            ct = None
            if isinstance(md, dict):
                ct = md.get("create_time")
            if not isinstance(ct, (int, float)) or isinstance(ct, bool):
                issue.append("create_time_missing_or_not_number")
            elif epoch is not None and abs(float(ct) - epoch) > 1.0:
                issue.append("create_time_mismatch:%.1fs" % (float(ct) - epoch))
            if issue:
                out["issues"].append({"id": rid, "created_at": created, "issues": issue})
        out["ok"] = not out["issues"]
        return out
    finally:
        if close:
            con.close()


def _default_db():
    root = os.environ.get("LYSMOR_DATA_DIR")
    if root:
        return os.path.join(root, "livingmemory", "livingmemory.db")
    # runtime/fish_runtime/lifekernel/memory_writer.py -> parents[0]=lifekernel,
    # parents[1]=fish_runtime, parents[2]=runtime, parents[3]=repo root。
    repo_root = Path(__file__).resolve().parents[3]
    return str((repo_root / "data" / "livingmemory" / "livingmemory.db").resolve())


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            pass
    ap = argparse.ArgumentParser(description="统一记忆写者 / FTS 一致性检查")
    ap.add_argument("--db", default=_default_db())
    ap.add_argument("--verify-fts", action="store_true")
    ap.add_argument("--rebuild-fts", action="store_true")
    ap.add_argument("--verify-timestamps", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if not os.path.isfile(args.db):
        print("错误：找不到记忆库 " + args.db)
        return 2
    if args.rebuild_fts:
        res = rebuild_fts(args.db)
        print(json.dumps(res, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    if args.verify_fts:
        res = verify_fts(args.db)
        if args.json:
            print(json.dumps(res, ensure_ascii=False))
        else:
            print(("✅ FTS 一致" if res.get("ok") else "❌ FTS 不一致") +
                  " active=%s fts=%s missing=%s extra=%s errors=%s" % (
                      res.get("active"), res.get("fts"), res.get("missing"),
                      res.get("extra"), res.get("errors")))
        return 0 if res.get("ok") else 1
    if args.verify_timestamps:
        res = verify_timestamps(args.db)
        print(json.dumps(res, ensure_ascii=False))
        return 0 if res.get("ok") else 1
    ap.print_help()
    return 0


if __name__ == "__main__":
    sys.exit(main())
