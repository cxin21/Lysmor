# -*- coding: utf-8 -*-
"""M4 记忆召回只读接口。

只负责把查询变成 memory_refs；不写记忆库，不改 mood state。
真实记忆库适配器后续接入，本模块先定义协议和静态测试实现。
"""
from __future__ import annotations

import logging

LOG = logging.getLogger(__name__)

import hashlib
import json
import math
import os
import re
import sqlite3
import time
from dataclasses import dataclass
from typing import Iterable, Protocol

try:
    import memory_writer as _mw
except ImportError:  # pragma: no cover - 包方式导入兜底
    from . import memory_writer as _mw


# 召回公式 v2（默认）：0.5*rel + 0.3*importance + 0.2*exp(-ageDays/30)
# legacy：旧乘性公式 rel * 0.995^ageHours * (0.5 + importance)，仅用于 A/B。
DEFAULT_WEIGHTS = {"rel": 0.5, "importance": 0.3, "recency": 0.2}
_FORMULAS = ("v2", "legacy")


def _clamp01(x):
    try:
        x = float(x)
    except (TypeError, ValueError):
        return 0.0
    if x != x:  # NaN
        return 0.0
    return max(0.0, min(1.0, x))


def recall_weights(override=None):
    """权重配置：显式 override > 环境变量 LYSMOR_RECALL_WEIGHTS(JSON) > 默认 0.5/0.3/0.2。"""
    w = dict(DEFAULT_WEIGHTS)
    env = os.environ.get("LYSMOR_RECALL_WEIGHTS")
    if env:
        try:
            obj = json.loads(env)
            if isinstance(obj, dict):
                for k in DEFAULT_WEIGHTS:
                    if obj.get(k) is not None:
                        w[k] = float(obj[k])
        except (ValueError, TypeError):
            pass
    if isinstance(override, dict):
        for k in DEFAULT_WEIGHTS:
            if override.get(k) is not None:
                w[k] = float(override[k])
    return w


def score_memory(rel, importance, age_days, formula="v2", weights=None):
    """单条 memory 来源记忆的最终分数（0..1）。age_days 为负数按 0 处理。"""
    rel = _clamp01(rel)
    importance = _clamp01(importance)
    try:
        age_days = max(0.0, float(age_days))
    except (TypeError, ValueError):
        age_days = 0.0
    f = str(formula or "v2").strip().lower()
    if f == "legacy":
        age_h = age_days * 24.0
        return _clamp01(rel * (0.995 ** age_h) * (0.5 + importance))
    if f != "v2":
        raise MemoryRecallError("不支持 recall formula: %r" % (formula,))
    w = recall_weights(weights)
    recency = math.exp(-age_days / 30.0)
    return _clamp01(w["rel"] * rel + w["importance"] * importance + w["recency"] * recency)


# 反刍防护（2026-12-16）：她难过时，不该把「旧伤心事」翻出来排前面。
# 目的（人话）：难过时更容易想起难过的事（mood-congruent recall，Bower 1981），
# 而在陪伴型角色上这会变成**反刍螺旋**（research-c §1.3/§3.1.5 把 rumination 列为
# 恢复变慢的主因之一）。所以这里只做**单向抑制**：当前效价明显为负时，
# 把「当时也很负」的记忆排序分打折——不是删除、不是改写，只是不主动递到她眼前。
_STATE_CACHE = {"at": 0.0, "valence": None}
_MOOD_DAMP_FACTOR = 0.6      # 负向记忆在负向心情下的排序折扣
_MOOD_NOW_NEG = -0.15        # 当前效价低于此值算「她正难受」
_MOOD_SNAP_NEG = -0.20       # 记忆快照效价低于此值算「那是件伤心事」


def current_valence(max_age: float = 60.0):
    """读当前效价（-1..1）；读不到返回 None（**不假装是 0**）。60s 缓存。"""
    now = time.time()
    if _STATE_CACHE["valence"] is not None and (now - float(_STATE_CACHE["at"])) < max_age:
        return float(_STATE_CACHE["valence"])
    try:
        import json as _json
        root = os.environ.get("LYSMOR_DATA_DIR")
        if not root:
            here = os.path.dirname(os.path.abspath(__file__))
            root = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(here))), "data")
        path = os.path.join(root, "lifekernel", "state", "life_state.json")
        with open(path, encoding="utf-8-sig") as f:
            st = _json.load(f)
        v = float(st.get("valence"))
        _STATE_CACHE["at"] = now
        _STATE_CACHE["valence"] = v
        return v
    except Exception:  # noqa: BLE001
        _STATE_CACHE["at"] = now
        _STATE_CACHE["valence"] = None
        return None


class MemoryRecallError(RuntimeError):
    pass


# ---- 问句 → 检索词（中文 FTS5 默认分词器不切词，整句短语几乎匹配不到）----
# 用户问「我今天面试怎么样了？」时，记忆里存的是「我：我今天面试没过，有点难受」：
# 整句既不是 FTS 的 token，也不是子串。所以要先把问句拆成内容词/2-4 字 n-gram，
# 再逐词 LIKE 扫描按命中词数与词长打分。整句/精确子串仍然优先（分数更高）。
_QUESTION_NOISE = (
    "怎么样", "怎么", "如何", "什么", "为什么", "为啥", "多少", "哪个", "哪些",
    "哪里", "哪儿", "是否", "有没有", "是不是", "能不能", "可不可以", "可以",
    "请问", "帮我", "我想知道", "告诉我", "你还记得", "还记得", "记得",
    "吗", "呢", "吧", "啊", "呀", "嘛", "哦", "嗯", "了", "的", "地", "得",
)
_STOP_CHARS = set("我你他她它的了吗呢吧啊呀嘛是在有和就都也不很个这那要会能就还")
_CJK_RUN = re.compile(r"[\u4e00-\u9fff]+|[A-Za-z0-9_]+")


def query_terms(query: str, *, max_terms: int = 16) -> list[str]:
    """把一句中文问句拆成可 LIKE 的内容词。

    去问句词/语气词 → 切出中文段与英文数字段 → 每段产出整段与 4/3/2 字 n-gram。
    按段轮流取词：每段先给整段，再给长 n-gram、短 n-gram。早先「按长度全局取前 N」
    会让长句的 4 字窗口把「一句话」「感觉」这类真正会出现在记忆原话里的短词全挤掉。
    同义/口语改写（「你在不在」→「在吗」）不靠词法，由上层 LLM 改写回退补召回。
    """
    s = str(query or "")
    for w in _QUESTION_NOISE:
        s = s.replace(w, " ")
    seen = set()
    out: list[str] = []

    def valid(term: str) -> bool:
        term = term.strip()
        return len(term) >= 2 and term not in seen

    # 原句与去噪句各切一遍：去噪后「在吗」会消失，原句保留它才有用。
    for source in (str(query or ""), s):
        buckets: list[list[str]] = []
        for run in _CJK_RUN.findall(source):
            if re.fullmatch(r"[A-Za-z0-9_]+", run):
                buckets.append([run])
                continue
            cand = [run]
            n = len(run)
            for k in (4, 3, 2):
                if n < k:
                    continue
                for i in range(0, n - k + 1):
                    cand.append(run[i:i + k])
            # 段内：整段优先，然后长的在前
            seen_l: list[str] = []
            for t in [cand[0]] + sorted(cand[1:], key=len, reverse=True):
                if t not in seen_l:
                    seen_l.append(t)
            buckets.append(seen_l)
        # 每段各自维护游标：当前词若是重复/无效就往后跳，避免卡住整轮导致提前退出。
        cursors = [0] * len(buckets)
        while len(out) < max_terms:
            progressed = False
            for bi, b in enumerate(buckets):
                while cursors[bi] < len(b) and not valid(b[cursors[bi]]):
                    cursors[bi] += 1
                if cursors[bi] < len(b):
                    term = b[cursors[bi]].strip()
                    cursors[bi] += 1
                    seen.add(term)
                    out.append(term)
                    progressed = True
                    if len(out) >= max_terms:
                        break
            if not progressed:
                break
    return out[:max_terms]


def query_chars(query: str, *, max_chars: int = 8) -> list[str]:
    """最后兜底：问句里的实字（单字）。

    只在多字词一个都没命中时才用，分数最低：中文里「我累了」与「今天有点累」
    只共享一个「累」，2 字 n-gram 抓不到，单字能。噪声由低分与最后兜底控制。
    """
    s = str(query or "")
    for w in _QUESTION_NOISE:
        s = s.replace(w, " ")
    out: list[str] = []
    for run in _CJK_RUN.findall(s):
        if re.fullmatch(r"[A-Za-z0-9_]+", run):
            continue
        for ch in run:
            if ch in _STOP_CHARS or ch in out:
                continue
            out.append(ch)
    return out[:max_chars]


def _fts_score(weight: float, rank: float) -> float:
    """Map FTS5 negative-BM25 rank to a 0..1 relevance score.

    SQLite FTS5 exposes ``rank`` as negative BM25: more relevant rows have
    a *more negative* rank.  ``abs(rank)`` would invert relevance.
    """
    relevance = max(0.0, -float(rank or 0.0))
    return max(0.0, min(1.0, float(weight) * relevance / (1.0 + relevance)))


@dataclass(frozen=True)
class MemoryRef:
    memory_id: str
    text: str
    score: float = 0.0
    source: str = "memory"

    def __post_init__(self):
        if not self.memory_id or not isinstance(self.memory_id, str):
            raise MemoryRecallError("memory_id 不能为空")
        if not (0.0 <= float(self.score) <= 1.0):
            raise MemoryRecallError("score 必须在 0..1")


class MemoryProvider(Protocol):
    def recall(self, query: str, *, limit: int = 5) -> list[MemoryRef]:
        ...


class StaticMemoryProvider:
    """测试/离线用：只读固定记忆。"""

    def __init__(self, memories: Iterable[MemoryRef]):
        self._memories = list(memories)

    def recall(self, query: str, *, limit: int = 5) -> list[MemoryRef]:
        q = str(query or "").strip()
        if not q:
            raise MemoryRecallError("query 不能为空")
        hits = [m for m in self._memories if q in m.text]
        hits.sort(key=lambda m: -float(m.score))
        return hits[:max(0, int(limit))]


def recall_refs(provider: MemoryProvider, query: str, *,
                limit: int = 5) -> tuple[list[str], list[MemoryRef]]:
    if not isinstance(query, str) or not query.strip():
        raise MemoryRecallError("query 不能为空")
    if not isinstance(limit, int) or limit < 1:
        raise MemoryRecallError("limit 必须 >= 1")
    refs = provider.recall(query, limit=limit)
    if not isinstance(refs, list):
        raise MemoryRecallError("provider 必须返回 list")
    ids = []
    for ref in refs:
        if not isinstance(ref, MemoryRef):
            raise MemoryRecallError("provider 返回了非 MemoryRef")
        ids.append(ref.memory_id)
    if len(set(ids)) != len(ids):
        raise MemoryRecallError("memory_refs 不能重复")
    return ids, refs


class HybridMemoryProvider:
    """只读多路召回：memories + graph entries + atoms，FTS + CJK 子串补召回。"""

    def __init__(self, path: str, *, formula=None, weights=None):
        self._db = SqliteMemoryProvider(path, formula=formula, weights=weights)

    def recall(self, query: str, *, limit: int = 5) -> list[MemoryRef]:
        return self._db.recall(query, limit=limit, mode="hybrid")

    def close(self):
        self._db.close()


class SqliteMemoryProvider:
    """只读 memory DB 搜索；绝不写库。

    依赖 livingmemory.db 的 livingmemory_memories_fts(content, doc_id)。
    查询失败显式抛错，不回退到假记忆。
    """

    def __init__(self, path: str, *, formula=None, weights=None, legacy=False):
        self.path = os.path.abspath(path)
        if not os.path.exists(self.path):
            raise MemoryRecallError("memory DB 不存在: %s" % self.path)
        uri = "file:%s?mode=ro" % self.path.replace("\\", "/")
        self._conn = sqlite3.connect(uri, uri=True, timeout=3.0)
        self._conn.row_factory = sqlite3.Row
        self.formula = ("legacy" if legacy else
                        (formula or os.environ.get("LYSMOR_RECALL_FORMULA") or "v2")).strip().lower()
        if self.formula not in _FORMULAS:
            raise MemoryRecallError("不支持 recall formula: %r" % (self.formula,))
        self.weights = recall_weights(weights)
        self._has_docs = self._has_table("documents")
        self._protected_hashes = set()
        self.invalid_time_count = 0

    def close(self):
        try:
            self._conn.close()
        except Exception as exc:
            raise

    def _apply_recency_importance(self, hits: dict) -> set:
        """按 v2（默认）或 legacy 重算 memory 来源分数；返回受保护 mid 集合。

        受保护 = metadata.importance >= 0.8 或 metadata.pinned is True。
        只作用于 source == memory；graph/atoms 无时间戳，不臆造。
        """
        protected_mids = set()
        self.invalid_time_count = 0
        ids = [mid.split(":", 1)[1] for mid, ref in hits.items()
               if ref.source == "memory" and ":" in mid]
        if not ids:
            return protected_mids
        placeholders = ",".join("?" for _ in ids)
        rows = self._conn.execute(
            "SELECT doc_id, created_at, metadata FROM documents WHERE doc_id IN (%s) AND " % placeholders +
            _mw.active_sql(), tuple(ids)).fetchall()
        info = {}
        for r in rows:
            doc_id = str(r[0])
            # created_at 必须是本地 YYYY-MM-DD HH:MM:SS；ISO/缺失/损坏按 30 天中性年龄降权并计数，
            # 不能按 age=0 拿满额 recency（L3）。
            age_days = 30.0
            try:
                created = _mw.parse_local_created_at(str(r[1]))
                age_h = max(0.0, (time.time() - created.timestamp()) / 3600.0)
                age_days = age_h / 24.0
            except (TypeError, ValueError):
                age_days = 30.0
                self.invalid_time_count += 1
            importance = 0.5
            snap_v = None
            pinned = False
            try:
                md = json.loads(r[2] or "{}")
                if not isinstance(md, dict):
                    md = {}
                importance = max(0.0, min(1.0, float(md.get("importance", 0.5))))
                pinned = md.get("pinned") is True
                raw_v = (md.get("mood_snapshot") or {}).get("valence")
                if raw_v is not None:
                    snap_v = float(raw_v)
            except (TypeError, ValueError, json.JSONDecodeError):
                importance = 0.5
            info[doc_id] = (age_days, importance, snap_v, pinned)
        for mid, ref in list(hits.items()):
            if ref.source != "memory" or ":" not in mid:
                continue
            doc_id = mid.split(":", 1)[1]
            if doc_id not in info:
                continue
            age_days, importance, snap_v, pinned = info[doc_id]
            score = score_memory(ref.score, importance, age_days,
                                 self.formula, self.weights)
            # 反刍防护：她此刻明显难受时，别把「当时也难受」的记忆往前排（只降权，不删）
            if snap_v is not None:
                try:
                    cur_v = current_valence()
                except Exception:  # noqa: BLE001
                    cur_v = None
                if cur_v is not None and cur_v <= _MOOD_NOW_NEG and snap_v <= _MOOD_SNAP_NEG:
                    damp = _MOOD_DAMP_FACTOR + (1.0 - _MOOD_DAMP_FACTOR) * float(importance)
                    score = max(0.0, score * damp)
            if importance >= 0.8 or pinned:
                protected_mids.add(mid)
            hits[mid] = MemoryRef(ref.memory_id, ref.text, round(score, 6), ref.source)
        return protected_mids

    def _has_table(self, name):
        try:
            return self._conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1", (name,)
            ).fetchone() is not None
        except sqlite3.Error:
            return False

    def _active_memory_ids(self, ids):
        ids = [str(x) for x in ids if x]
        if not ids:
            return set()
        if not self._has_table("documents"):
            return set(ids)
        placeholders = ",".join("?" for _ in ids)
        try:
            rows = self._conn.execute(
                "SELECT doc_id FROM documents WHERE doc_id IN (%s) AND " % placeholders +
                _mw.active_sql(), tuple(ids)).fetchall()
        except sqlite3.Error:
            return set()
        return {str(r[0]) for r in rows}

    def _select_hits(self, hits, limit):
        """正文 SHA256 去重 + 重要/pinned 至少保 1 条不被顶部截断。"""
        ordered = sorted(hits.values(), key=lambda x: (-float(x.score), str(x.memory_id)))
        deduped = []
        seen_hash = set()
        for ref in ordered:
            h = hashlib.sha256(str(ref.text or "").encode("utf-8")).hexdigest()
            if h in seen_hash:
                continue
            seen_hash.add(h)
            deduped.append(ref)
        limit = int(limit)
        selected = deduped[:limit]
        if limit > 0 and len(deduped) > limit and self._protected_hashes:
            if not any(hashlib.sha256(str(r.text or "").encode("utf-8")).hexdigest()
                       in self._protected_hashes for r in selected):
                for cand in deduped[limit:]:
                    h = hashlib.sha256(str(cand.text or "").encode("utf-8")).hexdigest()
                    if h in self._protected_hashes:
                        selected[-1] = cand
                        break
        return selected

    def _exec_mem_query(self, table, id_col, where_tpl, args, limit_param, want_rank=False):
        """按 active 过滤执行 FTS/LIKE 查询；documents 存在时 join 过滤 status='active'。

        where_tpl 里的 {T} 会替换成表别名（或表名）。
        """
        if table == "livingmemory_memories_fts" and self._has_docs:
            cols = ("livingmemory_memories_fts.%s AS rid, livingmemory_memories_fts.content AS content" % id_col)
            if want_rank:
                cols += ", livingmemory_memories_fts.rank AS rank"
            order = " ORDER BY livingmemory_memories_fts.rank" if want_rank else ""
            sql = ("SELECT " + cols + " FROM livingmemory_memories_fts "
                   "JOIN documents ON documents.doc_id = livingmemory_memories_fts.doc_id WHERE " +
                   where_tpl.replace("{T}", "livingmemory_memories_fts") + " AND " +
                   _mw.active_sql("documents") + order + " LIMIT ?")
            return self._conn.execute(sql, tuple(args) + (int(limit_param),)).fetchall()
        cols = "%s AS rid, content" % id_col + (", rank" if want_rank else "")
        order = " ORDER BY rank" if want_rank else ""
        sql = ("SELECT %s FROM %s WHERE %s%s LIMIT ?" %
               (cols, table, where_tpl.replace("{T}", table), order))
        return self._conn.execute(sql, tuple(args) + (int(limit_param),)).fetchall()

    def _active_filter_and_dedupe(self, refs, limit, protected_mids=None):
        if self._has_docs:
            mem_ids = [r.memory_id.split(":", 1)[1] if r.memory_id.startswith("memory:") else r.memory_id
                       for r in refs if r.source == "memory"]
            active_ids = self._active_memory_ids(mem_ids)
            refs = [r for r in refs if r.source != "memory" or
                    (r.memory_id.split(":", 1)[1] if r.memory_id.startswith("memory:") else r.memory_id)
                    in active_ids]
        ordered = sorted(refs, key=lambda x: (-float(x.score), str(x.memory_id)))
        seen = set()
        deduped = []
        protected_hashes = getattr(self, "_protected_hashes", set()) or set()
        for ref in ordered:
            h = hashlib.sha256(str(ref.text or "").encode("utf-8")).hexdigest()
            if h in seen:
                continue
            seen.add(h)
            deduped.append(ref)
        selected = deduped[:int(limit)]
        if limit > 0 and len(deduped) > int(limit) and protected_hashes:
            if not any(hashlib.sha256(str(r.text or "").encode("utf-8")).hexdigest()
                       in protected_hashes for r in selected):
                for cand in deduped[int(limit):]:
                    h = hashlib.sha256(str(cand.text or "").encode("utf-8")).hexdigest()
                    if h in protected_hashes:
                        selected[-1] = cand
                        break
        return selected

    def recall(self, query: str, *, limit: int = 5,
               mode: str = "fts", formula=None) -> list[MemoryRef]:
        q = str(query or "").strip()
        if not q:
            raise MemoryRecallError("query 不能为空")
        if not isinstance(limit, int) or limit < 1:
            raise MemoryRecallError("limit 必须 >= 1")
        if mode not in ("fts", "substring", "hybrid"):
            raise MemoryRecallError("不支持 recall mode: %r" % mode)
        old_formula = self.formula
        if formula:
            self.formula = str(formula).strip().lower()
            if self.formula not in _FORMULAS:
                self.formula = old_formula
                raise MemoryRecallError("不支持 recall formula: %r" % (formula,))
        self._protected_hashes = set()
        try:
            if mode == "hybrid":
                # 只读多路词法召回：memories / graph entries / atoms。
                # 不是“语义模型”，但比单路 FTS 覆盖更多结构化记忆。
                specs = (
                    ("livingmemory_memories_fts", "doc_id", "memory", 1.0),
                    ("livingmemory_graph_entries_fts", "entry_id", "graph", 0.9),
                    ("memory_atoms_fts", "atom_id", "atom", 0.8),
                )
                hits = {}
                phrase = '"' + q.replace('"', '""') + '"'
                for table, id_col, source, weight in specs:
                    try:
                        rows = self._exec_mem_query(table, id_col, "{T} MATCH ?",
                                                    (phrase,), int(limit) * 2, want_rank=True)
                    except sqlite3.Error as exc:
                        raise MemoryRecallError(
                            "hybrid 查询 %s 失败: %s" % (table, exc)) from exc
                    for r in rows:
                        rank = float(r["rank"] or 0.0)
                        score = _fts_score(weight, rank)
                        mid = "%s:%s" % (source, r["rid"])
                        if mid not in hits or score > hits[mid].score:
                            hits[mid] = MemoryRef(mid, str(r["content"]), score, source)
                    if not rows:
                        # 中文 FTS 分词可能切碎整词；hybrid 明确增加 CJK 子串补召回。
                        try:
                            rows = self._exec_mem_query(table, id_col, "content LIKE ?",
                                                        ("%" + q + "%",), int(limit), False)
                        except sqlite3.Error as exc:
                            raise MemoryRecallError(
                                "hybrid 子串查询 %s 失败: %s" % (table, exc)) from exc
                        for r in rows:
                            mid = "%s:%s" % (source, r["rid"])
                            score = round(0.4 * weight, 6)
                            if mid not in hits or score > hits[mid].score:
                                hits[mid] = MemoryRef(mid, str(r["content"]), score, source)
                if len(hits) < int(limit):
                    # 整句短语与整句子串都没命中时，用问句拆出的内容词逐词 LIKE 兜底。
                    fallback_terms = query_terms(q)
                    for term in fallback_terms:
                        for table, id_col, source, weight in specs:
                            try:
                                rows = self._exec_mem_query(table, id_col, "content LIKE ?",
                                                            ("%" + term + "%",), int(limit) * 2, False)
                            except sqlite3.Error as exc:
                                raise MemoryRecallError(
                                    "hybrid 词法兜底查询 %s 失败: %s" % (table, exc)) from exc
                            for r in rows:
                                content = str(r["content"])
                                matched = [x for x in fallback_terms if x in content]
                                if not matched:
                                    continue
                                longest = max(len(x) for x in matched)
                                chars = sum(len(x) for x in matched)
                                score = round(min(0.39, 0.02 + 0.012 * chars + 0.01 * longest) * weight, 6)
                                mid = "%s:%s" % (source, r["rid"])
                                if mid not in hits or score > hits[mid].score:
                                    hits[mid] = MemoryRef(mid, content, score, source)
                if len(hits) < int(limit):
                    # 最后兜底：问句实字的单字命中。
                    for ch in query_chars(q):
                        for table, id_col, source, weight in specs:
                            try:
                                rows = self._exec_mem_query(table, id_col, "content LIKE ?",
                                                            ("%" + ch + "%",), int(limit), False)
                            except sqlite3.Error as exc:
                                raise MemoryRecallError(
                                    "hybrid 单字兜底查询 %s 失败: %s" % (table, exc)) from exc
                            for r in rows:
                                mid = "%s:%s" % (source, r["rid"])
                                score = round(0.02 * weight, 6)
                                if mid not in hits or score > hits[mid].score:
                                    hits[mid] = MemoryRef(mid, str(r["content"]), score, source)
                # 召回公式 v2（默认）：0.5*rel + 0.3*importance + 0.2*exp(-ageDays/30)
                try:
                    protected = self._apply_recency_importance(hits)
                except sqlite3.Error as exc:
                    LOG.warning("召回时近度/重要性修正失败（按字面分返回）：%s", str(exc)[:160])
                    protected = set()
                if self._has_docs:
                    mem_ids = [mid.split(":", 1)[1] for mid, ref in hits.items()
                               if ref.source == "memory" and ":" in mid]
                    active_ids = self._active_memory_ids(mem_ids)
                    for mid in list(hits):
                        if hits[mid].source == "memory":
                            did = mid.split(":", 1)[1] if ":" in mid else ""
                            if did not in active_ids:
                                hits.pop(mid, None)
                self._protected_hashes = {
                    hashlib.sha256(str(hits[mid].text or "").encode("utf-8")).hexdigest()
                    for mid in protected if mid in hits}
                return self._active_filter_and_dedupe(list(hits.values()), int(limit))
            if mode == "substring":
                try:
                    rows = self._exec_mem_query("livingmemory_memories_fts", "doc_id",
                                                "content LIKE ?", ("%" + q + "%",),
                                                int(limit) * 3, False)
                except sqlite3.Error as exc:
                    raise MemoryRecallError("memory substring 查询失败: %s" % exc) from exc
                refs = [MemoryRef(str(r["rid"]), str(r["content"]), 0.5) for r in rows]
                return self._active_filter_and_dedupe(refs, int(limit))
            # 用短语查询，避免用户文本里的 FTS 操作符改变语义
            phrase = '"' + q.replace('"', '""') + '"'
            try:
                rows = self._exec_mem_query("livingmemory_memories_fts", "doc_id",
                                            "{T} MATCH ?", (phrase,), int(limit) * 3, True)
            except sqlite3.Error as exc:
                raise MemoryRecallError("memory 查询失败: %s" % exc) from exc
            out = []
            for r in rows:
                rank = float(r["rank"] or 0.0)
                score = _fts_score(1.0, rank)
                out.append(MemoryRef(str(r["rid"]), str(r["content"]), score))
            if self._has_docs and out:
                hits = {"memory:" + x.memory_id: x for x in out}
                try:
                    protected = self._apply_recency_importance(hits)
                except sqlite3.Error:
                    protected = set()
                self._protected_hashes = {
                    hashlib.sha256(str(hits[mid].text or "").encode("utf-8")).hexdigest()
                    for mid in protected if mid in hits}
                return self._active_filter_and_dedupe(list(hits.values()), int(limit))
            return self._active_filter_and_dedupe(out, int(limit))
        finally:
            self.formula = old_formula
