# -*- coding: utf-8 -*-
"""Read-only chat context: history, memory recall, identity anchor, kernel notice."""
from __future__ import annotations

import os
import sqlite3

from kernel_event_queue import append_event
from memory_recall import HybridMemoryProvider


def load_history(store_path: str, limit: int = 8) -> list[dict]:
    if not os.path.exists(store_path):
        raise FileNotFoundError(store_path)
    con = sqlite3.connect("file:" + store_path.replace("\\", "/") + "?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    try:
        rows = list(con.execute(
            "select role,content from messages order by id desc limit ?",
            (int(limit),)))[::-1]
    finally:
        con.close()
    return [{"role": "user" if r["role"] == "user" else "assistant",
             "content": str(r["content"] or "")} for r in rows]


def recall_memories(memdb_path: str, text: str, limit: int = 3) -> list[str]:
    # 2026-12-13：首次运行还没有 livingmemory.db，等于还没有记忆，聊天侧降级为
    # 空记忆（原样抛 MemoryRecallError 会让 /api/send 每条消息断连）。缺库以外的
    # 失败（库损坏、FTS 缺表）仍然向上抛，不掩盖真实故障。
    if not os.path.exists(memdb_path):
        return []
    provider = HybridMemoryProvider(memdb_path)
    try:
        return [str(r.text or "").strip() for r in provider.recall(text, limit=limit)
                if str(r.text or "").strip()]
    finally:
        provider.close()


def load_identity_anchor(root: str) -> str:
    for name in ("identity_anchor.txt", "identity.txt"):
        path = os.path.join(root, "state", "persona", name)
        try:
            with open(path, encoding="utf-8") as f:
                text = f.read()
        except FileNotFoundError:
            continue
        if text.strip():
            return text
    return ""


def append_kernel_notice(queue_path: str, text: str, now: float) -> dict:
    return append_event(
        queue_path,
        {"text": str(text or "")[:1200], "source": "webchat"},
        source="webchat",
        now=float(now),
    )
