# -*- coding: utf-8 -*-
"""轻量记忆召回：给空间/视频/主动消息这类“不走 livingmemory 钩子”的场景用。

只读 livingmemory.db，不写、不改、不删。
优先按关键词找，找不到就退回最近几条，保证永远不会把她的嘴封死。
"""

import hashlib
import json
import os
import sqlite3
import sys
import time
from jsonio import read_json   # 2026-12-16：显式关闭句柄

NUDGE_TS = r"data\state\persona\recall_nudge_ts.json"


def _maybe_nudge():
    """旧通道 侧（空间/主动消息）召回命中最重要记忆时，也轻轻碰一下身体：
    与视频侧同一通道，冷却用文件（跨进程共享，5 分钟）。"""
    try:
        con = _connect()
        try:
            rows = con.execute(
                "select text, metadata from documents "
                "WHERE (json_valid(metadata) = 0 "
                " OR coalesce(json_extract(metadata, '$.status'), 'active') = 'active') "
                "ORDER BY id DESC LIMIT 6").fetchall()
        finally:
            con.close()
        imp, top = 0.0, ""
        for text, meta in rows:
            try:
                imp = max(imp, float((json.loads(meta or "{}")).get("importance") or 0))
            except Exception:
                pass
            if not top and text:
                top = (text or "").strip()
        if imp < 0.70 or not top:
            return
        now = time.time()
        try:
            last = float(read_json(NUDGE_TS).get("at") or 0)
        except Exception:
            last = 0.0
        if now - last < 300:
            return
        with open(NUDGE_TS, "w", encoding="utf-8") as f:
            json.dump({"at": now}, f)
        path = r"data\video\mood_events.jsonl"
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps({"text": "我忽然想起：" + top[:80], "t": now}, ensure_ascii=False) + "\n")
    except Exception:
        pass

DB = r"data\livingmemory\livingmemory.db"
MAX_CHARS = 160

# 2026-11-05 补：和记忆库的归档规则保持一致。
# 归档（status=archived）的记忆已经被移出召回索引，这里再按 id/时间硬取，
# 就会出现"旧通道 那头想不起、空间和主动消息却翻出来说过"的错位——
# video/server.py 早就过滤了，这里漏了（见灾后复活 §44）。
ACTIVE = ("(json_valid(metadata) = 0 "
          " OR coalesce(json_extract(metadata, '$.status'), 'active') = 'active')")


def _connect():
    return sqlite3.connect("file:%s?mode=ro" % DB.replace("\\", "/"), uri=True,
                           timeout=2.0)


def _row_to_text(row):
    text, meta, created = row
    text = " ".join(str(text or "").split())
    if not text:
        return ""
    try:
        m = json.loads(meta or "{}")
    except Exception:
        m = {}
    try:
        imp = float(m.get("importance", 0.0) or 0.0)
    except Exception:
        imp = 0.0
    if imp < 0.12:
        return ""
    day = str(created or "")[:10]
    if len(text) > MAX_CHARS:
        text = text[:MAX_CHARS].rstrip() + "…"
    return ("[%s] %s" % (day, text)) if day else text


def _row_meta(row):
    """从行里取 metadata 字典（失败返回 {}）。"""
    try:
        return json.loads(str(row[1] or "{}")) or {}
    except Exception:
        return {}


def recent(limit=3, query=None):
    """返回最近的记忆摘要列表；任何异常都返回 []。

    2026-11-22 加「情绪一致性召回」（拟人化）：在已拉到的候选里，按
    「关键词命中 + 记忆里的感觉×此刻的她」重排——难过时想起难过的事。
    只重排、不增删候选，权重 MOOD_WEIGHT 可调（0=关闭/回滚）。"""
    out = []
    seen = set()
    try:
        con = _connect()
        try:
            cand = []  # (is_keyword, row)
            q = (query or "").strip()
            if q:
                like = "%" + q[:40] + "%"
                try:
                    for row in con.execute(
                            "select text, metadata, created_at from documents "
                            "where text like ? and " + ACTIVE + " "
                            "order by created_at desc limit ?", (like, max(1, limit * 2))):
                        cand.append((True, row))
                except sqlite3.Error:
                    pass
            for row in con.execute(
                    "select text, metadata, created_at from documents "
                    "where " + ACTIVE + " "
                    "order by created_at desc limit ?", (max(4, limit * 3),)):
                cand.append((False, row))
            # 感觉匹配（2026-12-16 修正）：原来 import 的 mood_recall 模块**全仓不存在**，
            # 整段被 except 吞掉 -> 「心情相似度加权」从来没生效过（死分支）。
            # 现役召回走 memory_recall.py（时效×重要性，含反刍防护）；这里只取当前效价，
            # 用 memory_recall.current_valence 做**单向抑制**：难过时不把旧伤心事往前排。
            cur = None
            try:
                # code/tools/recall.py -> 上三级才是仓库根（蓝军抓过：少一层 dirname 导致
                # 指向不存在的 code/runtime/...，import 永远失败，防护从未生效）
                _lk = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(
                                   os.path.abspath(__file__)))),
                                   "runtime", "fish_runtime", "lifekernel")
                if _lk not in sys.path:
                    sys.path.insert(0, _lk)
                import memory_recall as _mr   # 现役召回模块（含反刍防护口径）
                cur = _mr.current_valence()
            except Exception:
                cur = None
            scored = []
            sims = []
            now_ts = time.time()
            for kw, row in cand:
                line = _row_to_text(row)
                if not line:
                    continue
                # 新近度（3 天从 1 衰减到 0）：保住"最近的事优先"，感觉只做轻微重排
                try:
                    import datetime as _dt
                    _t = time.mktime(_dt.datetime.strptime(str(row[2] or "")[:19], "%Y-%m-%d %H:%M:%S").timetuple())
                    recency = 1.0 - min(1.0, (now_ts - _t) / (3 * 86400.0))
                except Exception:
                    recency = 0.0
                s = (2.0 if kw else 0.0) + recency
                if cur is not None:
                    try:
                        snap = _row_meta(row).get("mood_snapshot") or {}
                        sv = snap.get("valence")
                        if sv is not None and float(cur) <= -0.15 and float(sv) <= -0.20:
                            s *= 0.6   # 反刍防护（与 memory_recall 同一口径）
                            sims.append(-0.6)
                    except Exception:
                        pass
                scored.append((s, line))
            scored.sort(key=lambda x: -x[0])
            seen_bodies = set()
            for s, line in scored:
                if line in seen:
                    continue
                body = line.split("] ", 1)[-1] if line.startswith("[") else line
                bh = hashlib.sha256(body.encode("utf-8")).hexdigest()
                if bh in seen_bodies:
                    continue
                seen.add(line)
                seen_bodies.add(bh)
                out.append(line)
                if len(out) >= limit:
                    break
            # 影子日志那段也依赖不存在的 mood_recall（死分支），一并删除；
            # 现在召回重排可直接观察 sims（上面已记录负数标记）。
        finally:
            con.close()
    except Exception:
        return []
    return out


def context(limit=3, query=None, header=None):
    """拼成可直接塞进 system prompt 的段落；没有记忆时返回空串。"""
    # shadow 埋点（学习式检索 Phase 0）：只记录，不改行为
    try:
        import sys as _sys
        import os as _os
        _sys.path.insert(0, _os.path.dirname(_os.path.abspath(__file__)))
        import retrieval_shadow as _rs
        _rs.log("recall_context", query=(query or ""), features=_rs.features(query), mood=_rs._mood())
    except Exception:  # noqa: BLE001
        pass
    lines = recent(limit=limit, query=query)
    try:
        import retrieval_shadow as _rs
        _rs.log("recall_result", query=(query or ""), returned=len(lines))
    except Exception:  # noqa: BLE001
        pass
    _maybe_nudge()
    # 钉子（点名锚+承诺+72h原话）：常驻注入，不占召回预算
    try:
        import nails as _nails
        _nb = _nails.nails_block()
    except Exception:  # noqa: BLE001
        _nb = ""
    if not lines and not _nb:
        return ""
    head = header or ("# 你记得的最近的事（你自己的经历，不是设定；不要逐条复述，"
                      "但怎么影响你说话，由你自己决定）")
    out = head + "\n" + "\n".join("- " + x for x in lines)
    if _nb:
        out = "[钉子] " + _nb + "\n" + out
    return out


if __name__ == "__main__":
    import sys
    q = sys.argv[1] if len(sys.argv) > 1 else None
    print(context(limit=5, query=q))
