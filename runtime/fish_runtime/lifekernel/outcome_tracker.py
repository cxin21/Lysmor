# -*- coding: utf-8 -*-
"""Proactive outcome lifecycle: pending -> resolved/expired, with a file lock."""
from __future__ import annotations

import json
import logging
import os
import threading
import uuid

LOG = logging.getLogger(__name__)


# F-16（2026-12-16）：判定「她是被忽略还是爸爸在忙」的观察窗。
# 原为 600s（10 分钟就判 ignored）——十分钟没回很可能只是没看手机，
# 按 research-c §3.4 的 6 小时统计窗口对齐。
REPLY_WINDOW = 6 * 3600.0


class OutcomeTracker:
    """Small deep module behind mark/on_user/expire.

    The caller supplies paths and the enablement policy; tests use temp dirs.
    """

    def __init__(self, pending_path: str, log_path: str, events_path: str,
                 *, enabled: bool | None = None):
        self.pending_path = pending_path
        self.log_path = log_path
        self.events_path = events_path
        self._enabled_override = enabled
        self._lock = threading.Lock()

    def enabled(self) -> bool:
        if self._enabled_override is not None:
            return bool(self._enabled_override)
        return os.environ.get("LYSMOR_OUTCOME_ENABLED", "0").strip() == "1"

    def _log(self, obj) -> None:
        os.makedirs(os.path.dirname(self.log_path), exist_ok=True)
        with open(self.log_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n")

    def _save(self, pending: dict) -> None:
        os.makedirs(os.path.dirname(self.pending_path), exist_ok=True)
        tmp = self.pending_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(pending, f, ensure_ascii=False)
        os.replace(tmp, self.pending_path)

    def load(self) -> dict | None:
        try:
            with open(self.pending_path, encoding="utf-8") as f:
                obj = json.load(f)
        except FileNotFoundError:
            return None
        if not isinstance(obj, dict):
            raise ValueError("outcome pending 不是 object")
        return obj

    def clear(self) -> None:
        try:
            os.remove(self.pending_path)
        except FileNotFoundError:
            return

    def _recent_rows(self, limit: int = 50) -> list[dict]:
        try:
            with open(self.log_path, encoding="utf-8") as f:
                lines = f.readlines()[-max(1, int(limit)):]
        except FileNotFoundError:
            return []
        rows = []
        for line in lines:
            if not line.strip():
                continue
            obj = json.loads(line)
            if isinstance(obj, dict):
                rows.append(obj)
        return rows

    @staticmethod
    def _row_status(row: dict) -> str:
        result = row.get("result") if isinstance(row, dict) else None
        if isinstance(result, dict) and result.get("status"):
            return str(result["status"])
        return str((row or {}).get("status") or "")

    def last_status(self) -> str:
        for row in reversed(self._recent_rows()):
            status = self._row_status(row)
            if status:
                return status
        return ""

    def recent_ignored_count(self) -> int:
        count = 0
        for row in reversed(self._recent_rows()):
            status = self._row_status(row)
            if not status:
                continue
            if status != "ignored":
                break
            count += 1
        return count

    def _write_apply_event(self, status: str, pending: dict, now: float) -> None:
        if os.environ.get("LYSMOR_OUTCOME_APPLY", "0").strip() != "1":
            return
        os.makedirs(os.path.dirname(self.events_path), exist_ok=True)
        ev = {"type": "proactive_feedback", "t": float(now),
              "status": str(status or ""), "by": "system",
              "intent": str((pending or {}).get("intent") or ""),
              "id": str((pending or {}).get("id") or "")}
        with open(self.events_path, "a", encoding="utf-8") as f:
            f.write(json.dumps(ev, ensure_ascii=False) + "\n")

    def mark_pending(self, intent: str, now: float) -> None:
        if not self.enabled():
            return
        self._save({"id": uuid.uuid4().hex[:12], "sent_at": float(now),
                    "intent": str(intent or ""), "expires_at": float(now) + REPLY_WINDOW})

    def on_user(self, now: float) -> None:
        if not self.enabled():
            return
        if not self._lock.acquire(blocking=False):
            return
        try:
            pending = self.load()
            if not pending:
                return
            import proactive_outcome as _po
            res = _po.classify(pending, now=float(now),
                               user_replied_at=float(now), reply_window=REPLY_WINDOW)
            self._log({"at": "%.0f" % float(now), "action": "resolved",
                       "result": res,
                       "suggested_feedback": _po.feedback(res["status"])})
            self._write_apply_event(res.get("status"), pending, now)
            self.clear()
            self.last_result = res          # 供调用方（退让阶梯）使用
            return res
        finally:
            self._lock.release()

    def expire(self, now: float) -> None:
        if not self.enabled():
            return
        if not self._lock.acquire(blocking=False):
            return
        try:
            pending = self.load()
            if not pending:
                return
            sent = float(pending.get("sent_at") or 0.0)
            if sent and float(now) - sent > REPLY_WINDOW:
                import proactive_outcome as _po
                res = _po.classify(pending, now=float(now), reply_window=REPLY_WINDOW)
                self._log({"at": "%.0f" % float(now), "action": "expired",
                           "result": res,
                           "suggested_feedback": _po.feedback(res["status"])})
                self._write_apply_event(res.get("status"), pending, now)
                self.clear()
                self.last_result = res      # 供调用方（退让阶梯）使用
                return res
        finally:
            self._lock.release()
