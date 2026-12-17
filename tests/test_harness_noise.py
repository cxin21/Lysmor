# -*- coding: utf-8 -*-
"""harness 噪声过滤：<system-reminder>/<goal_round> 不该被当成「用户说的话」进记忆。

实见（2026-12-16）：记忆库 dsh-1f8458b3b82f 里存着整段
「Time sampled while preparing turn 1, step 1: …」，那是 harness 元数据，
不是对话；它污染了自我叙事与召回。
"""
from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

# 2026-12-16（蓝军 batch19）：这里原本 setdefault FISH_ROOT，但 import 期设置的环境变量
# 没有对应还原点 → 全量跑完后 FISH_ROOT 被留成仓库路径。模块本身按 __file__ 找 runtime，
# 不需要这一行。
import standalone_webchat as w  # noqa: E402


class HarnessNoiseTests(unittest.TestCase):
    def test_system_reminder_block_removed(self):
        raw = '<system-reminder>\nTime sampled while preparing turn 1\n</system-reminder>你好呀'
        self.assertEqual(w._strip_harness_noise(raw), '你好呀')

    def test_goal_round_block_removed(self):
        raw = '<goal_round>\nObjective: ...\n</goal_round>\n继续'
        self.assertEqual(w._strip_harness_noise(raw), '继续')

    def test_normal_text_untouched(self):
        self.assertEqual(w._strip_harness_noise('今天有点累'), '今天有点累')

    def test_empty_input(self):
        self.assertEqual(w._strip_harness_noise(''), '')
        self.assertEqual(w._strip_harness_noise(None), '')

    def test_multiline_body_kept_when_no_tags(self):
        txt = '第一行\n第二行 1 < 2'
        self.assertEqual(w._strip_harness_noise(txt), txt)


if __name__ == "__main__":
    unittest.main()