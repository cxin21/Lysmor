"""mood prompt 公共 seam 的行为测试。

只测 standalone_prompt.build_prompt(state_path)：
- 不 import 私有 _prompt；
- 不读写真实 FISH_ROOT/记忆/state；
- 所有 state 都是临时合成数据。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from unittest import mock
from pathlib import Path

LIFEKERNEL = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LIFEKERNEL) not in sys.path:
    sys.path.insert(0, str(LIFEKERNEL))

import standalone_prompt  # noqa: E402
import mood_prompt_core  # noqa: E402


BASE_STATE = {
    "dopamine": 0.5,
    "oxytocin": 0.45,
    "cortisol": 0.2,
    "serotonin": 0.65,
    "noradrenaline": 0.5,
    "hunger": 0.35,
    "thirst": 0.30,
    "last_update": 0,
    "last_msg": 0,
}


class MoodPromptTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="lysmor-mood-test-")
        self.path = os.path.join(self.tmp.name, "state.json")
        self.root = self.tmp.name
        os.makedirs(os.path.join(self.root, "houseviz"), exist_ok=True)
        with open(os.path.join(self.root, "houseviz", "house-state.json"), "w", encoding="utf-8") as f:
            json.dump({"now": __import__("time").time(), "her": {"room": "living"}}, f)
        self._env = mock.patch.dict(os.environ, {"FISH_ROOT": self.root}, clear=False)
        self._env.start()

    def tearDown(self):
        self._env.stop()
        self.tmp.cleanup()

    def _write(self, state, bom=False):
        text = json.dumps(state, ensure_ascii=False)
        encoding = "utf-8-sig" if bom else "utf-8"
        with open(self.path, "w", encoding=encoding) as f:
            f.write(text)

    def _prompt(self, **overrides):
        state = dict(BASE_STATE)
        state.update(overrides)
        self._write(state)
        return standalone_prompt.build_prompt(self.path)

    def test_returns_non_empty_prompt(self):
        prompt = self._prompt()
        self.assertIsInstance(prompt, str)
        self.assertGreater(len(prompt), 100)

    def test_prompt_contains_no_nan_or_inf(self):
        prompt = self._prompt()
        lowered = prompt.lower()
        self.assertNotIn("nan", lowered)
        self.assertNotIn("inf", lowered)

    def test_high_hunger_mentions_hunger(self):
        self.assertIn("饿得慌", self._prompt(hunger=0.90))

    def test_low_hunger_does_not_claim_hunger(self):
        prompt = self._prompt(hunger=0.10)
        self.assertNotIn("饿得慌", prompt)
        self.assertNotIn("有点饿", prompt)
        self.assertIn("饱饱", prompt)

    def test_high_thirst_mentions_thirst(self):
        self.assertIn("渴得厉害", self._prompt(thirst=0.90))

    def test_low_thirst_says_recently_drank(self):
        self.assertIn("刚喝过水", self._prompt(thirst=0.10))

    def test_high_and_low_energy_produce_different_prompts(self):
        high = self._prompt(noradrenaline=0.95, adenosine=0.0,
                            glucose=0.9, fever=0.0, pain=0.0)
        low = self._prompt(noradrenaline=0.05, adenosine=0.9,
                           glucose=0.2, fever=0.8, pain=0.8)
        self.assertNotEqual(high, low)
        self.assertIn("很精神", high)
        self.assertIn("懒懒的", low)

    def test_state_file_is_not_mutated(self):
        self._write(BASE_STATE)
        before = Path(self.path).read_bytes()
        standalone_prompt.build_prompt(self.path)
        after = Path(self.path).read_bytes()
        self.assertEqual(before, after)

    def test_missing_state_raises(self):
        """契约已变（2026-12-13）：首次运行还没有 canonical state 时按出厂默认值生成提示词。

        旧契约是抛 FileNotFoundError，那会让 /api/send 在首启每条消息都断连；
        新契约故意「不抛、退回默认」——所以这里断言的是「能生成且非空」，不是异常。
        """
        prompt = standalone_prompt.build_prompt(os.path.join(self.tmp.name, "missing.json"))
        self.assertIsInstance(prompt, str)
        # 不能只断言「非空串」：那样返回任意垃圾也算过。要有出厂默认提示词的真实结构：
        # 长度与已知段标题都在（蓝军 2026-12-16 指出原断言偏弱）。
        self.assertGreaterEqual(len(prompt.strip()), 300, "默认提示词太短，不像完整 prompt")
        self.assertIn('【你现在的神经状态', prompt, '缺少出厂默认提示词的第一段')

    def test_invalid_json_raises(self):
        with open(self.path, "w", encoding="utf-8") as f:
            f.write("{not-json")
        with self.assertRaises(json.JSONDecodeError):
            standalone_prompt.build_prompt(self.path)

    def test_bom_encoded_state_is_accepted(self):
        self._write(BASE_STATE, bom=True)
        prompt = standalone_prompt.build_prompt(self.path)
        self.assertGreater(len(prompt), 100)


if __name__ == "__main__":
    unittest.main()
