# -*- coding: utf-8 -*-
"""F-22 / F-23 回归：回复条数与未完成话题张力（审计指出 0 测试覆盖）。

F-22：_pick_target 是随机权重 + 10 条文规则，从来没人测过边界。
F-23：derive_open_loop 是窄规则（只有「她最后一条是问句」才算），张力曲线要「先快后慢」，
     不能 30 分钟就顶格（旧实现 54 分钟到 1.0，等于一直很挂念）。
"""
from __future__ import annotations

import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import initiative_engine as ie  # noqa: E402
import mood_prompt_core as mpc  # noqa: E402


class OpenLoopTensionTests(unittest.TestCase):
    def setUp(self):
        self.now = time.time()

    def _tension(self, hours):
        msgs = [{'role': 'assistant', 'length': 5, 'ts': self.now - hours * 3600, 'is_question': True}]
        return ie.derive_open_loop(msgs, self.now)['tension']

    def test_half_hour_reaches_importance_not_beyond(self):
        self.assertAlmostEqual(self._tension(0.5), 0.55, places=2)

    def test_tension_keeps_growing_slowly_after_30_minutes(self):
        t1, t6, t10 = self._tension(1), self._tension(6), self._tension(10)
        self.assertGreater(t1, self._tension(0.5), '30 分钟后不应停住')
        self.assertGreater(t6, t1)
        self.assertGreater(t10, t6)
        self.assertLessEqual(self._tension(48), 1.0)

    def test_only_her_unanswered_question_counts(self):
        q = [{'role': 'assistant', 'length': 5, 'ts': self.now - 600, 'is_question': True}]
        plain = [{'role': 'assistant', 'length': 5, 'ts': self.now - 600, 'is_question': False}]
        user_last = [{'role': 'user', 'length': 5, 'ts': self.now - 60, 'is_question': False}]
        self.assertIsNotNone(ie.derive_open_loop(q, self.now))
        self.assertIsNone(ie.derive_open_loop(plain, self.now), '不是问句不算未完成话题（窄规则）')
        self.assertIsNone(ie.derive_open_loop(user_last, self.now), '用户已回，不算未完成')


class PickTargetBoundaryTests(unittest.TestCase):
    def setUp(self):
        self.mood = mpc.DafeiyuMood()

    def _pick(self, **kw):
        args = dict(valence=0.0, energy=0.6, clinginess=0.3, irritability=0.2, loneliness=0.2)
        args.update(kw)
        return self.mood._pick_target(args['valence'], args['energy'], args['clinginess'],
                                      args['irritability'], args['loneliness'], {})

    def test_always_in_range(self):
        for _ in range(50):
            self.assertIn(self._pick(), (1, 2, 3, 4))

    def test_exhausted_or_irritable_speaks_short(self):
        for _ in range(20):
            self.assertLessEqual(self._pick(energy=0.2), 2, '累时话短')
            self.assertLessEqual(self._pick(irritability=0.9), 2, '烦时话短')

    def test_very_clingy_and_lonely_speaks_more(self):
        for _ in range(20):
            self.assertGreaterEqual(self._pick(clinginess=0.9, loneliness=0.8), 3, '黏人时多说')

    def test_angry_speaks_least(self):
        for _ in range(20):
            self.assertLessEqual(self.mood._pick_target(0.0, 0.6, 0.3, 0.2, 0.2,
                                                        {'anger': 0.9}), 2)


if __name__ == "__main__":
    unittest.main()