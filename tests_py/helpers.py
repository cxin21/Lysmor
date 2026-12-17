# -*- coding: utf-8 -*-
"""tests_py 公共夹具：所有 DB 都建在临时目录，绝不碰真实 data/。"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / "runtime" / "fish_runtime" / "lifekernel"
FR = ROOT / "runtime" / "fish_runtime"
for p in (str(LK), str(FR)):
    if p not in sys.path:
        sys.path.insert(0, p)

import memory_writer as mw  # noqa: E402


def make_documents_db(path, *, with_fts=True, with_extra_tables=True):
    con = sqlite3.connect(str(path))
    con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE,"
                " text TEXT, metadata TEXT, created_at TEXT)")
    if with_fts:
        con.execute("CREATE VIRTUAL TABLE livingmemory_memories_fts USING fts5(content, doc_id UNINDEXED)")
    if with_extra_tables:
        con.execute("CREATE VIRTUAL TABLE livingmemory_graph_entries_fts USING fts5(content, entry_id UNINDEXED)")
        con.execute("CREATE VIRTUAL TABLE memory_atoms_fts USING fts5(content, atom_id UNINDEXED)")
    con.commit()
    con.close()
    return str(path)


def insert(con_or_db, doc_id, text, metadata, created_at=None, run_id=None, text_sha=None):
    spec = {
        "op": "insert",
        "row": {"doc_id": doc_id, "text": text, "metadata": metadata},
        "runId": run_id or doc_id,
        "textSha": text_sha if text_sha is not None else mw.text_sha(text),
    }
    if created_at is not None:
        spec["row"]["created_at"] = created_at
    if isinstance(con_or_db, sqlite3.Connection):
        spec["con"] = con_or_db
    else:
        spec["db"] = str(con_or_db)
    return mw.write(spec)


def local_ago(days=0, seconds=0):
    ts = time.time() - days * 86400 - seconds
    return time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(ts)), ts
