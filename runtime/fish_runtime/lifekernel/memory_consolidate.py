# -*- coding: utf-8 -*-
"""D-06：把「聊过什么」真正写进长期记忆（记忆固化链的唯一消费方）。

为什么需要它（先讲目的）：
  她的长期记忆是 livingmemory.db 的 documents 表。此前只有 persona_guard 会写这张表，
  视频对话只进 data/video/pending_memories.json（队列），DSH 会话只进 dsh_turns.jsonl——
  两者都没有消费方，于是「她记得你昨天说过什么」这件事在数据层根本不成立。
  本模块把这两条来源固化成 documents 行：幂等（doc_id 唯一）、失败不丢（队列保留）、
  不编造（只写真实发生过的原话，importance 低、可被后续总结覆盖）。

设计取舍：
  - 不做 LLM 摘要：摘要需要额外调用与质量判据，先保证「真实发生过的事能落库」；
    摘要可在后续以更高 importance 的条目覆盖同一 doc_id（本模块显式查重后再插入（不用 INSERT OR IGNORE：它会吞掉非重复约束错误）
  - 队列消费后写回剩余项；DSH 轮次用游标（按行号）推进，避免重复写。
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import re
import sqlite3
import time

LOG = logging.getLogger(__name__)

try:
    import memory_writer as _mw
except ImportError:  # pragma: no cover
    from . import memory_writer as _mw


# 2026-12-16（蓝军警告 + 实见）：dsh_turns.jsonl 里混进过 harness 的
# <system-reminder>/<goal_round> 整段元数据（被当成用户原话）。写入侧已剥；
# **读取侧也要剥**——否则游标一旦重置/回放，脏数据会重新灌进记忆。
_NOISE_RX = (
    (re.compile(r"<system-reminder>.*?</system-reminder>", re.S), ""),
    (re.compile(r"<goal_round>.*?</goal_round>", re.S), ""),
)


def strip_noise(text):
    t = str(text or "")
    for rx, rep in _NOISE_RX:
        t = rx.sub(rep, t)
    return t.strip()


def _doc_id(prefix, text):
    return prefix + "-" + hashlib.sha1(text.encode("utf-8")).hexdigest()[:12]


# 2026-12-16（蓝军指出）：反刍防护 / 疤深度 / 自我情绪都读 mood_snapshot，
# 但之前只有「生活事件」写快照，**会话记忆（占大多数）不写** → 那些消费者实际拿不到东西。
# 这里在**唯一写入口**统一注入，让每一条会话记忆都带上「她说话当时的心情」。
_SNAP_CACHE = {"at": 0.0, "snap": None, "root": ""}
_DATA_ROOT_FOR_SNAPSHOT = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), "data")


def _current_snapshot(data_root, max_age=60.0):
    """读 life_state 生成快照；读不到返回 None（**不编**）。60s 缓存。"""
    now = time.time()
    cached_root = _SNAP_CACHE.get("root")
    if _SNAP_CACHE["snap"] is not None and (now - float(_SNAP_CACHE["at"])) < max_age and (not cached_root or cached_root == data_root):
        return dict(_SNAP_CACHE["snap"])
    try:
        path = os.path.join(data_root, "lifekernel", "state", "life_state.json")
        with open(path, encoding="utf-8-sig") as f:
            st = json.load(f)
        if not isinstance(st, dict) or not st:
            return None
        snap = {"valence": st.get("valence"), "energy": st.get("energy"),
                "hunger": st.get("hunger"), "thirst": st.get("thirst"),
                "at": now}
        # 情绪层级用与提示词同一入口（算不出就留空，不编）
        try:
            import mood_prompt_core as _mpc
            lv, lb = _mpc.DafeiyuMood().emotion_now(st)
            snap["emotion"] = lv or ""
            snap["labels"] = list(lb or [])
        except Exception:  # noqa: BLE001
            snap["emotion"] = ""
            snap["labels"] = []
        _SNAP_CACHE["at"] = now
        _SNAP_CACHE["snap"] = dict(snap)
        _SNAP_CACHE["root"] = data_root
        return snap
    except Exception:  # noqa: BLE001
        _SNAP_CACHE["at"] = now
        _SNAP_CACHE["snap"] = None
        _SNAP_CACHE["root"] = data_root
        return None


def _insert(con, doc_id, text, metadata, run_id=None, created_at=None, data_root=None):
    """返回 True 表示新写入，False 表示已存在（幂等）。

    蓝军指出：INSERT OR IGNORE 会吞掉**非 doc_id 重复**的约束错误（NOT NULL/触发器/磁盘满），
    把「写失败」伪装成「已存在」→ 队列被清空、记忆却永远没写进去。
    这里显式查重再插入：真失败直接抛，由调用方保留队列并重试。
    """
    meta = dict(metadata or {})
    if _mw.is_tombstoned(con, doc_id):
        return False
    if "mood_snapshot" not in meta:
        snap = _current_snapshot(data_root or _DATA_ROOT_FOR_SNAPSHOT)
        if snap is not None:
            meta["mood_snapshot"] = snap
    row = {"doc_id": doc_id, "text": text, "metadata": meta}
    if created_at is not None:
        row["created_at"] = created_at
    res = _mw.write({
        "op": "insert",
        "row": row,
        "runId": run_id or meta.get("run_id") or doc_id,
        "textSha": _mw.text_sha(text),
        "con": con,
    })
    return res.get("action") == "inserted"


# ---------------- 长期记忆：从真实对话中抽取可复用事实（不调用 LLM，保守规则） ----------------
# 只抽取用户明确说出的个人资料/偏好/计划/经历；原始整轮仍会保留，事实条目作为高价值补充。
_DURABLE_RULES = (
    ("profile", 0.90, True, re.compile(
        r"(我叫[\u4e00-\u9fffA-Za-z0-9·]{1,12}|我的名字(?:是|叫)|我今年\s*\d{1,3}\s*岁|"
        r"我家?住(?:在)?[\u4e00-\u9fffA-Za-z0-9]{1,16}|我来自[\u4e00-\u9fffA-Za-z0-9]{1,12}|"
        r"我养了|我有一只|我的生日|我的职业|"
        r"我在.{1,20}(?:工作|上班|上学|读书)|我读.{1,6}年级)")),
    ("preference", 0.82, False, re.compile(
        r"(我最喜欢|我喜欢|我不喜欢|我讨厌|我爱吃|我爱喝|我不吃|我过敏|我习惯|我偏好|我害怕|我受不了)")),
    ("plan", 0.78, False, re.compile(
        r"(我明天|我后天|我下周|我下个月|我打算|我计划|我准备|我约了|我要去|提醒我|别忘了|我周末)")),
    ("event", 0.72, False, re.compile(
        r"(我今天|我昨天|我刚才|我刚刚|我最近|我考上了|我通过了|我拿到了|我升职|我搬家|我生病|我发烧|"
        r"我感冒|我失恋|我吵架|我面试|我辞职|我找到工作)")),
)
_TRIVIAL_WORDS = {"嗯", "嗯嗯", "好", "好的", "哦", "噢", "啊", "行", "可以", "收到", "明白", "知道了", "ok", "okay", "谢谢", "嗯哼", "对"}
# 隐私保护：口令/密钥/证件/银行卡/验证码等敏感信息不抽取为长期事实（原始会话仍由上层策略管理）。
_SENSITIVE_RX = re.compile(
    r"(密码|口令|验证码|密钥|api[ _-]?key|token|身份证|银行卡|信用卡|护照|社保|手机号|手机号码|电话号码|微信号|"
    r"(?:住在|家住|居住在)[^，。；\n]{0,30}(?:路|街|巷|弄|号|小区|花园|大厦|单元|栋|室)|"
    r"住址|家庭地址|password|passwd|secret)",
    re.I,
)


def _canonical_fact(text):
    return re.sub(r"[\s，。,.！!？?；;：:、~～…]+", "", str(text or "")).lower()


def _is_trivial_turn(user, assistant):
    u = re.sub(r"[\s，。,.！!？?；;：:、~～…]+", "", str(user or "")).lower()
    a = re.sub(r"[\s，。,.！!？?；;：:、~～…]+", "", str(assistant or "")).lower()
    if not u and not a:
        return True
    if u in _TRIVIAL_WORDS and len(a) <= 30:
        return True
    return False


def _split_sentences(text):
    parts = re.split(r"(?<=[。！？!?；;\n])", str(text or ""))
    out = []
    for p in parts:
        p = re.sub(r"\s+", " ", p).strip()
        if p:
            out.append(p)
    return out


def _split_clauses(sentence):
    """把一句里的并列事实按逗号/顿号拆开，避免一句多事实只保留第一个命中的类别。"""
    parts = re.split(r"[，,、]", str(sentence or ""))
    return [p.strip() for p in parts if p.strip()]


def _question_like(clause):
    s = str(clause or "").strip()
    if not s:
        return False
    if re.search(r"[？?]\s*$", s):
        return True
    return bool(re.search(r"(什么|哪里|哪儿|哪个|哪家|哪位|吗|呢|谁|怎么|为什么|多少|几岁|几点|几个|是不是|有没有|叫什么|来自哪)", s))


def _third_party_like(clause):
    s = str(clause or "").strip()
    if re.match(r"^(?:他|她|他们|她们|它|别人|朋友|同事|同学|老师|妈妈|爸爸|老板|有人|听说|据说)", s):
        return True
    if re.search(r"^(?:他|她|他们|她们).{0,6}(?:说|告诉|让|叫|提醒)", s):
        return True
    return False


def _fact_slot(kind, clause):
    c = re.sub(r"[\s，。,.！!？?；;：:、~～…]+", "", str(clause or ""))
    if not c:
        return None
    if kind == "profile":
        if c.startswith("我叫") or c.startswith("我的名字"):
            return "profile:name"
        if re.search(r"我今年\d{1,3}岁", c):
            return "profile:age"
        if "我的生日" in c:
            return "profile:birthday"
        if re.match(r"^我家?住|^我居住", c):
            return "profile:residence"
        if c.startswith("我来自"):
            return "profile:origin"
        if "我养了" in c or "我有一只" in c:
            return "profile:pet"
        if "我的职业" in c:
            return "profile:job"
        if "年级" in c:
            return "profile:grade"
        if re.search(r"我在.{1,20}(?:工作|上班|上学|读书)", c):
            return "profile:work"
        return None
    if kind == "preference":
        m = re.match(r"^我(?:最|很|超|特别)?(?:喜欢|爱|爱吃|爱喝|不喜欢|讨厌|不吃|过敏|习惯|偏好|害怕|受不了)(.+)$", c)
        if m:
            obj = re.sub(r"(?:了|啦|呀|啊)$", "", m.group(1))
            obj = re.sub(r"^(?:吃|喝)", "", obj)
            if obj and len(obj) <= 24:
                return "preference:" + obj
    return None


def _redact_sensitive_text(text):
    s = str(text or "")
    if not s:
        return ""
    parts = re.split(r"(?<=[。！？!?；;\n])", s)
    out = []
    for p in parts:
        if _SENSITIVE_RX.search(p):
            out.append("[已隐去敏感信息]")
        else:
            out.append(p)
    return "".join(out).strip()


def extract_durable_memories(user_text, assistant_text=None):
    """从用户发言中保守抽取值得长期留存的事实/偏好/计划/经历。

    返回 [{doc_id, text, kind, importance, pinned}]；相同规范化文本使用同一 doc_id 幂等去重。
    不做语义改写、不编造用户没说过的事；assistant 文本不抽取为用户事实。
    """
    if _is_trivial_turn(user_text, assistant_text):
        return []
    facts = []
    seen = set()
    for sentence in _split_sentences(user_text):
        for clause in _split_clauses(sentence):
            if len(clause) < 2:
                continue
            if _question_like(clause) or _third_party_like(clause):
                continue
            if _SENSITIVE_RX.search(clause):
                continue
            if re.search(r"我(?:最|很|超|特别)?(?:喜欢|爱)你(?:了)?$", clause):
                continue
            for kind, importance, pinned, rx in _DURABLE_RULES:
                if not rx.search(clause):
                    continue
                # 截取命中子句核心（最多 240 字），避免把无关内容都塞进去；同句多个事实各自成条。
                trimmed = clause[:240]
                canon = _canonical_fact(trimmed)
                if len(canon) < 3:
                    break
                key = kind + "|" + canon
                if key in seen:
                    break
                seen.add(key)
                slot = _fact_slot(kind, trimmed)
                item = {"doc_id": _doc_id("fact-" + kind, canon), "text": "我：" + trimmed,
                        "kind": kind, "importance": importance, "pinned": bool(pinned)}
                if slot:
                    item["slot"] = slot
                facts.append(item)
                break
    return facts


def _archive_superseded(con, kind, slot, new_doc_id):
    """同一槽位的新事实取代旧事实：旧条目标 superseded 并移出 FTS，保留可追溯。"""
    if not slot:
        return 0
    try:
        rows = con.execute(
            "SELECT rowid, metadata FROM documents WHERE json_valid(metadata) = 1 "
            "AND json_extract(metadata,'$.source') IN ('dsh_memory','memory_correct') "
            "AND json_extract(metadata,'$.kind') = ? AND json_extract(metadata,'$.slot') = ? "
            "AND doc_id != ? AND " + _mw.active_sql(),
            (str(kind), str(slot), str(new_doc_id)),
        ).fetchall()
    except sqlite3.Error:
        return 0
    n = 0
    for rowid, meta_raw in rows:
        try:
            md = json.loads(meta_raw or "{}")
            if not isinstance(md, dict):
                md = {}
        except Exception:  # noqa: BLE001
            md = {}
        md["status"] = "superseded"
        md["superseded_by"] = str(new_doc_id)
        md["superseded_at"] = time.strftime("%Y-%m-%d %H:%M:%S")
        _mw.write({"op": "update", "row": {"rowid": int(rowid), "metadata": md}, "con": con})
        n += 1
    return n


def _entry_text(item):
    msgs = item.get("messages") if isinstance(item, dict) else None
    if isinstance(msgs, list) and msgs:
        bits = []
        for m in msgs:
            if not isinstance(m, dict):
                continue
            role = str(m.get("role") or "")
            content = str(m.get("content") or "").strip()
            if not content:
                continue
            who = "我" if role == "user" else "她"
            bits.append("%s：%s" % (who, content[:400]))
        return "\n".join(bits)
    return str((item or {}).get("summary") or "").strip()


def consume_video_queue(queue_path, db_path, now=None, keep=200):
    """消费视频/陪玩对话队列 -> documents。返回 written/skipped/left/error。"""
    out = {"ok": False, "written": 0, "skipped": 0, "left": 0, "error": None}
    try:
        with open(queue_path, encoding="utf-8") as f:
            items = json.load(f)
        if not isinstance(items, list):
            items = []
    except FileNotFoundError:
        out.update(ok=True)
        return out
    except Exception as exc:  # noqa: BLE001
        out["error"] = "queue_unreadable: %s" % str(exc)[:160]
        return out
    if not items:
        out.update(ok=True)
        return out

    try:
        con = sqlite3.connect(db_path, timeout=10)
    except Exception as exc:  # noqa: BLE001
        out["error"] = "db_unavailable: %s" % str(exc)[:160]
        out["left"] = len(items)
        return out
    try:
        for item in items:
            text = _redact_sensitive_text(_entry_text(item))
            if not text.strip():
                out["skipped"] += 1
                continue
            importance = 0.5
            try:
                importance = max(0.0, min(1.0, float((item or {}).get("importance", 0.5))))
            except (TypeError, ValueError):
                pass
            # create_time 是时间类工具的通用字段（scar_upgrade/self_emotion/make_scenes 都读它）；
            # 以前只写 importance，导致「这条记忆是什么时候的」在时间逻辑里永远是 0。
            meta = {"source": "video_dialog", "importance": importance, "status": "active",
                    "create_time": float((item or {}).get("time") or time.time()),
                    "channel": str((item or {}).get("source") or "companion")}
            doc_id = _doc_id("talk", text)
            run_id = (item or {}).get("idempotencyKey") or (item or {}).get("turn_id") or doc_id
            if _insert(con, doc_id, text[:4000], meta, run_id=run_id):
                out["written"] += 1
            else:
                out["skipped"] += 1
        con.commit()
        out["ok"] = True
    except Exception as exc:  # noqa: BLE001
        out["error"] = "insert_failed: %s" % str(exc)[:160]
        out["left"] = len(items)
        return out
    finally:
        # 2026-12-16：这一块曾在一次误替换里被删掉（连接不关）。蓝军在本机 Python 3.11
        # 复现不出「临时库被锁」，因此按**预防性加固**记录：连接必须在异常路径也关闭。
        try:
            con.close()
        except Exception:  # noqa: BLE001
            pass

    try:
        tmp = queue_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(items[-keep:] if len(items) > keep else [], f, ensure_ascii=False, indent=2)
        os.replace(tmp, queue_path)
    except Exception as exc:  # noqa: BLE001
        out["error"] = "queue_writeback_failed: %s" % str(exc)[:160]
        out["left"] = len(items)
        return out
    out["left"] = 0
    return out


def consume_dsh_turns(turns_path, cursor_path, db_path, limit=200, data_root=None):
    """把 DSH 原生会话轮次（NDJSON 追加写）固化进 documents；用游标防重。"""
    out = {"ok": False, "written": 0, "skipped": 0, "scanned": 0, "warnings": 0,
           "facts_written": 0, "facts_duplicates": 0, "error": None}
    start = 0
    try:
        try:
            with open(cursor_path, encoding="utf-8") as f:
                start = int(json.load(f).get("line") or 0)
        except Exception:  # noqa: BLE001
            start = 0
        try:
            fh = open(turns_path, encoding="utf-8")
        except FileNotFoundError:
            out.update(ok=True)
            return out
        # 2026-12-16：以前 fh 没有关闭（ResourceWarning），长跑会积压句柄。
        # 用 try/finally 兜住，异常路径也不漏。
        con = sqlite3.connect(db_path, timeout=10)
        try:
            for idx, line in enumerate(fh):
                if idx < start:
                    continue
                if idx >= start + limit:
                    break
                line = line.strip()
                if not line:
                    start = idx + 1
                    continue
                try:
                    rec = json.loads(line)
                except Exception:  # noqa: BLE001
                    start = idx + 1
                    continue
                # 读取侧过滤：历史脏行不再进记忆（游标重置/回放也安全）
                user = strip_noise(rec.get("user"))
                assistant = strip_noise(rec.get("assistant"))
                out["scanned"] += 1
                if not (user or assistant):
                    out["skipped"] += 1
                    start = idx + 1
                    continue
                if user or assistant:
                    safe_user = _redact_sensitive_text(user)
                    safe_assistant = _redact_sensitive_text(assistant)
                    text = "我：%s\n她：%s" % (safe_user[:1200], safe_assistant[:1200])
                    # S-31：outbox created_at（ISO UTC）优先；缺省回落投递时刻 at（epoch 秒）。
                    # 统一由 memory_writer 写成 documents.created_at（本地）与
                    # metadata.create_time（同一时刻 epoch 秒）。
                    created_raw = rec.get("created_at")
                    created_valid = None
                    epoch = None
                    if created_raw:
                        try:
                            epoch = _mw.parse_iso_utc_to_epoch(created_raw)
                            created_valid = str(created_raw).strip()
                        except (ValueError, TypeError):
                            try:
                                epoch = _mw.parse_local_created_at(str(created_raw).strip()).timestamp()
                                created_valid = str(created_raw).strip()
                            except (ValueError, TypeError):
                                epoch = None
                    if epoch is None:
                        bad_time = bool(created_raw)
                        try:
                            epoch = float(rec.get("at") or time.time())
                        except (TypeError, ValueError):
                            epoch = time.time()
                        if bad_time:
                            # M1：单条坏 created_at 不阻塞整批/游标，回退到 at/now 并告警计数。
                            out["warnings"] += 1
                            LOG.warning("[记忆固化] 非法 created_at=%r，按 at/now 兜底（epoch=%s）",
                                        str(created_raw)[:60], epoch)
                    meta = {"source": "dsh_turn", "importance": 0.45, "status": "active",
                            "create_time": float(epoch),
                            "channel": "dsh", "at": rec.get("at")}
                    doc_id = _doc_id("dsh", text)
                    run_id = (rec.get("idempotencyKey") or rec.get("idempotency_key")
                              or rec.get("turn_id") or rec.get("run_id") or doc_id)
                    if _insert(con, doc_id, text, meta, run_id=run_id,
                               created_at=created_valid):
                        out["written"] += 1
                    else:
                        out["skipped"] += 1
                    # 长期记忆抽取：只把用户明确说出的资料/偏好/计划/经历固化为高价值事实条目；
                    # 与原始轮次共享同一事务与时间戳；相同事实 doc_id 幂等，不重复写。
                    for fact in extract_durable_memories(user, assistant):
                        fmeta = {"source": "dsh_memory", "kind": fact["kind"],
                                 "importance": fact["importance"], "pinned": fact["pinned"],
                                 "status": "active", "channel": "dsh",
                                 "create_time": float(epoch), "derived_from": doc_id,
                                 "at": rec.get("at")}
                        if fact.get("slot"):
                            fmeta["slot"] = fact["slot"]
                        f_run_id = "fact:" + fact["doc_id"]
                        if _insert(con, fact["doc_id"], fact["text"], fmeta, run_id=f_run_id,
                                   created_at=created_valid, data_root=data_root):
                            out["facts_written"] += 1
                            _archive_superseded(con, fact.get("kind"), fact.get("slot"), fact["doc_id"])
                        else:
                            out["facts_duplicates"] += 1
                start = idx + 1
            con.commit()
            out["ok"] = True
        finally:
            try:
                con.close()
            except Exception:  # noqa: BLE001
                pass
    except Exception as exc:  # noqa: BLE001
        out["error"] = "dsh_turns_failed: %s" % str(exc)[:160]
        return out
    finally:
        # 2026-12-16：fh 以前没关（ResourceWarning 提示句柄未释放，属预防性加固）。
        # 注意 open() 自身失败时 fh 可能还没绑定 —— 先判存在，避免 UnboundLocalError。
        if 'fh' in locals():
            try:
                fh.close()
            except Exception:  # noqa: BLE001
                pass
        # 只有成功提交才推游标：蓝军指出旧实现 finally 无条件写，异常路径会把
        # 「已扫过但未提交」的行算作已处理 → 重试时跳过，记忆永久丢失。
        if out.get("ok"):
            try:
                os.makedirs(os.path.dirname(cursor_path), exist_ok=True)
                tmp_cursor = cursor_path + ".tmp"
                with open(tmp_cursor, "w", encoding="utf-8") as f:
                    json.dump({"line": int(start), "at": time.time()}, f)
                os.replace(tmp_cursor, cursor_path)
            except Exception:  # noqa: BLE001
                pass
    return out


def consume_all(data_root, now=None):
    """一次性消费两条来源；返回两份结果（供日志与面板取证）。"""
    db = os.path.join(data_root, "livingmemory", "livingmemory.db")
    video = consume_video_queue(os.path.join(data_root, "video", "pending_memories.json"), db, now)
    dsh = consume_dsh_turns(
        os.path.join(data_root, "state", "dsh_turns.jsonl"),
        os.path.join(data_root, "state", "dsh_turns_cursor.json"),
        db,
        data_root=data_root,
    )
    return {"video": video, "dsh": dsh}
