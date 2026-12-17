"""OutcomeTracker 行为测试（临时目录，不碰真实状态）。"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from outcome_tracker import OutcomeTracker  # noqa: E402


class OutcomeTrackerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="lysmor-outcome-")
        self.pending = os.path.join(self.tmp.name, "pending.json")
        self.log = os.path.join(self.tmp.name, "outcome.jsonl")
        self.events = os.path.join(self.tmp.name, "events.jsonl")
        self.tracker = OutcomeTracker(self.pending, self.log, self.events, enabled=True)

    def tearDown(self):
        self.tmp.cleanup()

    def test_mark_then_user_reply_resolves_and_clears(self):
        self.tracker.mark_pending("continue_topic", 1000.0)
        self.assertTrue(os.path.exists(self.pending))
        self.tracker.on_user(1001.0)
        self.assertFalse(os.path.exists(self.pending))
        with open(self.log, encoding="utf-8") as f:
            row = json.loads(f.readline())
        self.assertEqual(row["action"], "resolved")
        self.assertEqual(row["result"]["status"], "replied")

    def test_ten_minutes_is_not_ignored(self):
        # F-16（2026-12-16）：窗口从 600s 改成 6h——十分钟没回多半只是没看手机，
        # 以前这时候就判「被忽略」，还会给她加难过（现在不加了，见下一条）。
        self.tracker.mark_pending("seek_connection", 1000.0)
        self.tracker.expire(1000.0 + 601)
        self.assertTrue(os.path.exists(self.pending), "601 秒不该判忽略")

    def test_expire_after_six_hours_is_ignored(self):
        import outcome_tracker as _ot
        self.tracker.mark_pending("seek_connection", 1000.0)
        self.tracker.expire(1000.0 + float(_ot.REPLY_WINDOW) + 1)
        self.assertFalse(os.path.exists(self.pending))
        with open(self.log, encoding="utf-8") as f:
            row = json.loads(f.readline())
        self.assertEqual(row["action"], "expired")
        self.assertEqual(row["result"]["status"], "ignored")

    def test_ignored_carries_no_emotional_penalty(self):
        # research-c §3.3.5：退让不是惩罚——她可以更安静，但不能因此难过/更孤独/皮质醇升高。
        import proactive_outcome as _po
        fb = _po.feedback(_po.IGNORED)
        for key in ("sadness", "cortisol", "loneliness"):
            self.assertFalse(fb.get(key), "ignored 不得写 %s（会把被忽略变成委屈来源）" % key)
        self.assertLess(fb["next_chat_multiplier"], 1.0, "行为上要退让：下次更少主动")
        self.assertGreater(fb["next_silent_multiplier"], 1.0, "行为上要更安静")
        rep = _po.feedback(_po.REPLIED)
        self.assertGreater(rep.get("oxytocin", 0), 0, "被回了仍应给正向反馈")

    def test_disabled_does_not_write(self):
        tracker = OutcomeTracker(self.pending, self.log, self.events, enabled=False)
        tracker.mark_pending("x", 1000.0)
        self.assertFalse(os.path.exists(self.pending))

    def test_expire_before_window_keeps_pending(self):
        self.tracker.mark_pending("x", 1000.0)
        self.tracker.expire(1100.0)
        self.assertTrue(os.path.exists(self.pending))

    def test_reads_last_status_and_ignored_streak(self):
        rows = [
            {"action": "resolved", "result": {"status": "replied"}},
            {"action": "expired", "result": {"status": "ignored"}},
            {"action": "expired", "result": {"status": "ignored"}},
        ]
        with open(self.log, "w", encoding="utf-8") as f:
            for row in rows:
                f.write(json.dumps(row) + "\n")
        self.assertEqual(self.tracker.last_status(), "ignored")
        self.assertEqual(self.tracker.recent_ignored_count(), 2)

    def test_no_log_means_no_status(self):
        self.assertEqual(self.tracker.last_status(), "")
        self.assertEqual(self.tracker.recent_ignored_count(), 0)


if __name__ == "__main__":
    unittest.main()
