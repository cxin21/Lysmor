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
_SNAP_CACHE = {"at": 0.0, "snap": None}
_DATA_ROOT_FOR_SNAPSHOT = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), "data")


def _current_snapshot(data_root, max_age=60.0):
    """读 life_state 生成快照；读不到返回 None（**不编**）。60s 缓存。"""
    now = time.time()
    if _SNAP_CACHE["snap"] is not None and (now - float(_SNAP_CACHE["at"])) < max_age:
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
        return snap
    except Exception:  # noqa: BLE001
        _SNAP_CACHE["at"] = now
        _SNAP_CACHE["snap"] = None
        return None


def _insert(con, doc_id, text, metadata, run_id=None, created_at=None):
    """返回 True 表示新写入，False 表示已存在（幂等）。

    蓝军指出：INSERT OR IGNORE 会吞掉**非 doc_id 重复**的约束错误（NOT NULL/触发器/磁盘满），
    把「写失败」伪装成「已存在」→ 队列被清空、记忆却永远没写进去。
    这里显式查重再插入：真失败直接抛，由调用方保留队列并重试。
    """
    meta = dict(metadata or {})
    if "mood_snapshot" not in meta:
        snap = _current_snapshot(_DATA_ROOT_FOR_SNAPSHOT)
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
            text = _entry_text(item)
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
    out["left"] = 0
    return out


def consume_dsh_turns(turns_path, cursor_path, db_path, limit=200):
    """把 DSH 原生会话轮次（NDJSON 追加写）固化进 documents；用游标防重。"""
    out = {"ok": False, "written": 0, "skipped": 0, "scanned": 0, "warnings": 0,
           "error": None}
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
                    text = "我：%s\n她：%s" % (user[:1200], assistant[:1200])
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
                with open(cursor_path, "w", encoding="utf-8") as f:
                    json.dump({"line": int(start), "at": time.time()}, f)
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
    )
    return {"video": video, "dsh": dsh}
