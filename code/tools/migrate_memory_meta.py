#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""记忆 metadata 迁移（设计 §3.2.2，幂等，不做 ALTER TABLE）。

只给已有 documents 行补 metadata JSON 的默认键：tier/mode/valid_from/heat。
写入统一走 memory_writer（同时保持 FTS 一致；带 run_id/text_sha）。
用法：python code/tools/migrate_memory_meta.py [--db PATH] [--dry-run]
"""
from __future__ import annotations

import argparse
import json
import os
import sqlite3
import sys
import time

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DB = os.path.join(_ROOT, 'data', 'livingmemory', 'livingmemory.db')
_LK = os.path.join(_ROOT, 'runtime', 'fish_runtime', 'lifekernel')
if _LK not in sys.path:
    sys.path.insert(0, _LK)
import memory_writer as _mw  # noqa: E402

_J = "CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END"
_PENDING_WHERE = (
    "json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, '$.tier') IS NULL"
)


def count_rows(db_path):
    conn = sqlite3.connect(db_path)
    try:
        return conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0]
    finally:
        conn.close()


def pending_rows(db_path):
    conn = sqlite3.connect(db_path)
    try:
        return conn.execute("SELECT COUNT(*) FROM documents WHERE " + _PENDING_WHERE).fetchone()[0]
    finally:
        conn.close()


def _fill_defaults(meta_raw, created_at):
    try:
        md = json.loads(meta_raw or "{}")
    except (TypeError, ValueError):
        md = {}
    if not isinstance(md, dict):
        md = {}
    if md.get("tier") is None:
        md["tier"] = "M2"
    if md.get("mode") is None:
        md["mode"] = "normal"
    if md.get("valid_from") is None:
        md["valid_from"] = created_at
    if md.get("heat") is None:
        md["heat"] = 0.2
    return md


def migrate(db_path, dry_run=False):
    """执行迁移；返回 {ok, total, pending_before, changed, pending_after}。"""
    conn = sqlite3.connect(db_path, timeout=10)
    try:
        total = conn.execute('SELECT COUNT(*) FROM documents').fetchone()[0]
        before = conn.execute("SELECT COUNT(*) FROM documents WHERE " + _PENDING_WHERE).fetchone()[0]
        if dry_run:
            return {'ok': True, 'total': total, 'pending_before': before, 'changed': 0,
                    'pending_after': before, 'dry_run': True}
        rows = conn.execute(
            "SELECT id, text, metadata, created_at FROM documents WHERE " + _PENDING_WHERE +
            " ORDER BY id").fetchall()
        run_id = "migrate_memory_meta:%s" % time.strftime("%Y%m%d%H%M%S")
        changed = 0
        for rid, text, meta_raw, created_at in rows:
            md = _fill_defaults(meta_raw, created_at)
            _mw.write({
                "op": "update", "row": {"id": rid, "metadata": md},
                "runId": run_id, "textSha": _mw.text_sha(text), "con": conn,
            })
            changed += 1
        conn.commit()
        after = conn.execute("SELECT COUNT(*) FROM documents WHERE " + _PENDING_WHERE).fetchone()[0]
        return {'ok': True, 'total': total, 'pending_before': before, 'changed': changed,
                'pending_after': after, 'run_id': run_id}
    except Exception:
        try:
            conn.rollback()
        except sqlite3.Error:
            pass
        raise
    finally:
        conn.close()


def main(argv=None):
    ap = argparse.ArgumentParser(description='记忆 metadata 迁移（幂等）')
    ap.add_argument('--db', default=DEFAULT_DB)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args(argv)
    if not os.path.isfile(args.db):
        print('错误：找不到记忆库 ' + args.db)
        return 2
    res = migrate(args.db, dry_run=args.dry_run)
    print(res)
    return 0 if res.get('ok') else 1


if __name__ == '__main__':
    sys.exit(main())
