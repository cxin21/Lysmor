# -*- coding: utf-8 -*-
"""Read-only chat context: history, memory recall, identity anchor, kernel notice."""
from __future__ import annotations

import os
import sqlite3
import hashlib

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
        out = []
        seen = set()
        for r in provider.recall(text, limit=limit):
            txt = str(r.text or "").strip()
            if not txt:
                continue
            h = hashlib.sha256(txt.encode("utf-8")).hexdigest()
            if h in seen:
                continue
            seen.add(h)
            out.append(txt)
        return out
    finally:
        provider.close()


def recall_memories_scored(memdb_path: str, text: str,
                            limit: int = 3) -> list[tuple[str, float]]:
    """与 recall_memories 同一实现，但把分数一并返回，供上层判断"召回到的是不是噪声"。"""
    if not os.path.exists(memdb_path):
        return []
    provider = HybridMemoryProvider(memdb_path)
    try:
        out = []
        seen = set()
        for r in provider.recall(text, limit=limit):
            txt = str(r.text or "").strip()
            if txt:
                h = hashlib.sha256(txt.encode("utf-8")).hexdigest()
                if h in seen:
                    continue
                seen.add(h)
                out.append((txt, float(getattr(r, "score", 0.0) or 0.0)))
        return out
    finally:
        provider.close()


def load_identity_anchor(root: str) -> str:
    """LEGACY 兼容读取旧身份锚点（优先 identity_anchor.txt）。

    仅保留给旧调用方/迁移工具；称呼与关系事实一律走 social.resolve_owner，
    不得再把 identity_anchor.txt 注入聊天提示词或从里面解析称呼。
    """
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
