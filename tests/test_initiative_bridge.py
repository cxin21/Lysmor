"""initiative_bridge 动作放行规则测试。"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

import initiative_bridge as bridge  # noqa: E402


def record(kind, *, awake=True, potential=True):
    return {
        "potential_action": potential,
        "drives": {"asleep": not awake},
        "chosen_intent": {"intent_kind": kind},
        "intents": [{"intent_kind": kind}],
    }


class AllowedActionsTests(unittest.TestCase):
    def test_chat_intent_allows_activity(self):
        self.assertIn("activity", bridge.allowed_actions(record("continue_topic")))

    def test_need_intent_does_not_allow_activity(self):
        actions = bridge.allowed_actions(record("seek_food"))
        self.assertIn("eat", actions)
        self.assertNotIn("activity", actions)

    def test_thirst_intent_does_not_allow_activity(self):
        actions = bridge.allowed_actions(record("seek_water"))
        self.assertIn("drink", actions)
        self.assertNotIn("activity", actions)

    def test_rest_intent_does_not_allow_activity(self):
        actions = bridge.allowed_actions(record("rest"))
        self.assertIn("rest", actions)
        self.assertNotIn("activity", actions)

    def test_asleep_or_no_potential_allows_nothing(self):
        self.assertEqual(bridge.allowed_actions(record("continue_topic", awake=False)), set())
        self.assertEqual(bridge.allowed_actions(record("continue_topic", potential=False)), set())

    def test_engine_produced_record_is_gated_the_same_way(self):
        """D-23：夹具必须跟真实引擎产出同构。

        上面的 record() 是手写 dict——引擎要是改了 intents / intent_kind 的字段名，
        那些用例照样全绿（测试绿但断言的是旧契约）。这里直接走
        initiative_engine.evaluate() 生成 record，再喂给 allowed_actions：
        引擎字段一改名，本用例立刻红（变异负控已验证，见 docs/impl-python-finish-2026-12-16.md）。
        """
        import initiative_engine as ie

        state = {"hunger": 0.9, "thirst": 0.1, "energy": 0.8,
                 "asleep": False, "last_update": 1000.0}
        rec = ie.evaluate(
            {"state": state, "messages": [], "traits": {}, "relationship": {}},
            now=1000.0, quiet_start=0.0, quiet_end=0.0,
        )
        self.assertTrue(rec["potential_action"])
        self.assertEqual([x["intent_kind"] for x in rec["intents"]], ["seek_food"])
        actions = bridge.allowed_actions(rec)
        self.assertIn("eat", actions)
        self.assertNotIn("activity", actions)


if __name__ == "__main__":
    unittest.main()
