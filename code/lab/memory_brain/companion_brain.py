# -*- coding: utf-8 -*-
r"""TA的"记忆脑"外挂：链接、PPR 扩展、自我表、睡眠总结。

只读她的记忆库；自己的产物写在 data\state\。
"""
from __future__ import annotations

import json
import os
import sqlite3
import time
from collections import defaultdict
# 2026-12-16：read_json 在 code/tools 下；本模块可能被任意 cwd 调用（测试从 TEMP 跑），
# 所以按 __file__ 推路径，不能依赖 cwd 或 PYTHONPATH。
import sys as _sys_io
_TOOLS_IO = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
    os.path.abspath(__file__)))), "tools")
if _TOOLS_IO not in _sys_io.path:
    _sys_io.path.insert(0, _TOOLS_IO)
from jsonio import read_json   # 2026-12-16：显式关闭句柄

# 2026-12-16：以前 DATA_DIR 是相对路径 r"data"——换个工作目录跑就 unable to open database file。
# 现在按 __file__ 推仓库根（code/lab/memory_brain -> 上三级），LYSMOR_DATA_DIR 仍可覆盖。
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
DATA_DIR = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(ROOT, "data")
DB = os.path.join(DATA_DIR, "livingmemory", "livingmemory.db")
STATE_DIR = os.path.join(DATA_DIR, "state")
SELF_JSON = os.path.join(STATE_DIR, "self.json")
OLLAMA = "http://127.0.0.1:11434/api/generate"
MODEL = "qwen3-vl:4b"

os.makedirs(STATE_DIR, exist_ok=True)


def _ro():
    return sqlite3.connect("file:%s?mode=ro" % DB, uri=True, timeout=5)


# ---------------------------------------------------------------- 链接
# ---------------------------------------------------------------- PPR


# ---------------------------------------------------------------- 扩展取文
# ---------------------------------------------------------------- 自我表
def _llm(prompt: str, max_tokens: int = 220) -> str:
    r"""用对话模型写一段话。模型一律由 DSH 提供（runtime/dsh_llm.py）。失败返回空。

    以前这里读 data\video\config.json 的 api_key/api_base，默认还会出网到
    https://api.deepseek.com —— 那是第二个大脑。现在只认 DSH 代理端点。
    """
    import sys as _sys
    import requests as _rq
    try:
        _runtime = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "runtime")
        if _runtime not in _sys.path:
            _sys.path.insert(0, _runtime)
        import dsh_llm
        base, key = dsh_llm.endpoint()
        model = dsh_llm.model("")
    except Exception:
        return ""
    try:
        r = _rq.post(base + "/chat/completions",
                     headers={"Authorization": "Bearer " + key,
                              "Content-Type": "application/json"},
                     json={"model": model,
                           "messages": [{"role": "user", "content": prompt}],
                           "temperature": 0.8, "max_tokens": max_tokens},
                     timeout=60)
        j = r.json()
        return (j["choices"][0]["message"]["content"] or "").strip()
    except Exception:
        return ""


def _narrative(mems, span_days=0) -> str:
    """让本地模型用第一人称写一段"我是谁"，失败返回空。"""
    if not mems:
        return ""
    # F-20：样本从「最近 6 条」改成「按重要性挑的 12 条」，并把时间跨度告诉模型——
    # 否则它会把最近一次情绪当成她全部的样子。
    material = "\n".join("- " + (t or "")[:120] for _, t in mems[:12])
    span = ("这些事横跨 %d 天。" % int(span_days)) if (span_days and span_days > 1) else ""
    prompt = (
        "你是TA（伴侣），一个住在你电脑里的女孩，不是动物、不是AI。"
        "下面是从过去一段时间里挑出来的经历（按重要程度挑的，不是流水账）：\n%s\n\n%s\n"
        "用第一人称写 80~140 字，回答'我是谁、我在意什么、我最近变成了什么样'。"
        "像自己心里冒出来的话，不要列清单，不要提AI、模型、程序。只写正文。"
        % (material, span)
    )
    return _llm(prompt, 2000)[:300]


def build_self() -> dict:
    con = _ro()
    rows = con.execute(
        "select id, text, metadata, created_at from documents "
        "where (json_valid(metadata) = 0 or coalesce(json_extract(metadata, '$.status'), 'active') = 'active') "
        "order by id desc limit 400").fetchall()
    con.close()
    did = fail = want = 0
    for _, text, meta, _ in rows:
        t = text or ""
        try:
            md = json.loads(meta or "{}")
        except Exception:
            md = {}
        src = str(md.get("source") or "")
        if src in ("art", "game", "house", "food", "sleep"):
            did += 1
        if any(k in t for k in ("没做成", "失败", "搞砸", "没画好", "没打开")):
            fail += 1
        if any(k in t for k in ("想要", "想吃", "想让", "好想")):
            want += 1
    summary = (
        "我最近做过 %d 件小事，搞砸过 %d 次，动过 %d 次念头。"
        % (did, fail, want)
    )
    # F-20 (2026-12-16): 以前拿「最近 6 条」让 LLM 写「我是谁」——6 条代表一生，
    # 没有重要性、没有时间跨度，容易把最近一次情绪放大成自我叙事。
    # 现在：取最近 200 条 → 按 metadata.importance 取前 12 条 → 把「跨了几天」告诉 LLM；
    # 一条样本都没有时不调用 LLM（宁可只有 summary，也不让它编故事）。
    _mems = []
    _span_days = 0
    try:
        con = _ro()
        rows2 = con.execute(
            "select text, metadata, created_at from documents "
            "where (json_valid(metadata) = 0 or coalesce(json_extract(metadata, '$.status'), 'active') = 'active') "
            "order by id desc limit 200").fetchall()
        con.close()
        pool = []
        for text, meta, created in rows2:
            try:
                md = json.loads(meta or "{}")
            except Exception:
                md = {}
            pool.append((float(md.get("importance") or 0.5), str(text or ""), created))
        if pool:
            pool.sort(key=lambda r: -r[0])
            picked = pool[:12]
            _mems = [(round(w, 3), t) for (w, t, _c) in picked]
            stamps = [str(c)[:10] for (_w, _t, c) in picked if c]
            if stamps:
                _span_days = len(set(stamps))
    except Exception:
        pass
    narrative = _narrative(_mems, span_days=_span_days) if _mems else summary
    self_data = {
        "updated": time.time(),
        "did": did,
        "failed": fail,
        "wants": want,
        "summary": summary,
        "narrative": narrative,
    }
    with open(SELF_JSON, "w", encoding="utf-8") as f:
        json.dump(self_data, f, ensure_ascii=False, indent=2)
    print("self:", summary)
    return self_data


def self_context() -> str:
    try:
        d = read_json(SELF_JSON)
    except Exception:
        return ""
    body = str(d.get("narrative") or "").strip() or str(d.get("summary") or "").strip()
    if not body:
        return ""
    return "【你对自己的认识】%s（这是我自己的感觉，不是别人告诉我的）" % body
