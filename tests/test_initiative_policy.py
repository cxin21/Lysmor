"""主动聊天策略的状态新鲜度回归测试。"""
from __future__ import annotations

import sys
import time
import unittest
from pathlib import Path

LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from initiative_chat_policy import decide  # noqa: E402


class ChatPolicyTests(unittest.TestCase):
    def setUp(self):
        self.now = time.mktime((2026, 12, 10, 12, 0, 0, 0, 0, -1))
        self.record = {
            "drives": {"asleep": False},
            "potential_action": True,
            "chosen_intent": {"intent_kind": "continue_topic"},
        }

    def test_missing_state_is_not_reported_as_asleep(self):
        """F-12：读不到状态 ≠ 她睡着了。日志若混在一起，排障会查错方向。"""
        result = decide({}, now=self.now)
        self.assertFalse(result["allow"])
        self.assertEqual(result["reason"], "state_uncomputable")

    def test_asleep_state_has_its_own_reason(self):
        result = decide({"drives": {"asleep": True}}, now=self.now)
        self.assertFalse(result["allow"])
        self.assertEqual(result["reason"], "asleep")

    def test_fresh_state_can_allow(self):
        result = decide(self.record, now=self.now)
        self.assertTrue(result["allow"], result)

    def test_stale_state_is_blocked(self):
        """闸门本身仍然有效：显式启用 max_state_age 时，过期状态必须被拒。

        A#1 之后默认 max_state_age=0（读时由 life_tick 现积分，文件年龄不再是拒绝理由），
        所以这条用例要显式传参，而不是依赖默认值——否则测的是「默认关闭」，不是闸门。
        """
        self.record["state_age_sec"] = 301.0
        result = decide(self.record, now=self.now, max_state_age=300)
        self.assertFalse(result["allow"])
        self.assertEqual(result["reason"], "state_stale")

    def test_fresh_state_age_near_boundary_allows(self):
        self.record["state_age_sec"] = 300.0
        result = decide(self.record, now=self.now, max_state_age=300)
        self.assertTrue(result["allow"], result)

    def test_default_does_not_reject_by_file_age(self):
        """A#1 契约：默认不按文件年龄拒绝（状态由 life_tick 读时积分，本来就该是新鲜的）。"""
        self.record["state_age_sec"] = 10 * 3600.0
        result = decide(self.record, now=self.now)
        self.assertTrue(result["allow"], result)
        self.assertNotEqual(result["reason"], "state_stale")


if __name__ == "__main__":
    unittest.main()
