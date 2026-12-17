# -*- coding: utf-8 -*-
"""F-17 回归：仲裁器的「随机」必须是真的随机；单候选时要短路而不是伪装。

审计指出：只有一个候选（引擎没给 chat 意图）时，Gumbel 抽样仍只会选它——
那不是带随机性的仲裁，是伪装；同时那些权重常数没有依据，至少在代码里写清标定口径。
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import behavior_arbiter as ba  # noqa: E402


def _rec(social=0.7, fatigue=0.2, intents=None):
    return {'appraisal': {'social_deficit': social, 'fatigue': fatigue},
            'intents': intents if intents is not None else [
                {'intent_kind': 'seek_connection', 'urgency': 0.8}]}


class ArbiterSingleCandidateTests(unittest.TestCase):
    def test_single_candidate_short_circuits(self):
        r = ba.choose(_rec(social=0.1, fatigue=0.9, intents=[]), seed=3)
        self.assertEqual(r['selected'], ba.SILENT)
        self.assertTrue(r.get('single_candidate'), '单候选必须标记，不假装随机')
        self.assertEqual(r['probabilities'], {ba.SILENT: 1.0})

    def test_two_candidates_are_probabilistic(self):
        r = ba.choose(_rec(), seed=3)
        self.assertFalse(r.get('single_candidate'))
        self.assertAlmostEqual(sum(r['probabilities'].values()), 1.0, places=3)
        self.assertIn(ba.SILENT, r['probabilities'])

    def test_same_seed_is_reproducible(self):
        a = ba.choose(_rec(), seed=11)
        b = ba.choose(_rec(), seed=11)
        self.assertEqual(a['selected'], b['selected'])
        self.assertEqual(a['scores'], b['scores'])

    def test_high_social_low_fatigue_favours_speaking(self):
        probs = ba.choose(_rec(social=0.95, fatigue=0.05), seed=5)['probabilities']
        self.assertGreater(probs.get('seek_connection', 0.0), probs.get(ba.SILENT, 0.0),
                           '社交需求高、不累时应更倾向开口：%r' % probs)

    def test_low_social_high_fatigue_shifts_towards_silence(self):
        # 注意：引擎只在 urgency 过阈时才产生意图，所以高 urgency 时 chat 仍会赢——
        # 这是设计（意图出现本身就意味着「很想说」）。这里只断言**相对移动**：
        # 同样的 urgency 下，低社交+高疲劳必须让沉默概率明显更高。
        lo = ba.choose(_rec(social=0.05, fatigue=0.95), seed=5)['probabilities']
        hi = ba.choose(_rec(social=0.95, fatigue=0.05), seed=5)['probabilities']
        self.assertGreater(lo.get(ba.SILENT, 0.0), hi.get(ba.SILENT, 0.0),
                           '低社交+高疲劳时沉默概率应更高：%r vs %r' % (lo, hi))
        self.assertLess(lo.get('seek_connection', 0.0), hi.get('seek_connection', 0.0))


if __name__ == "__main__":
    unittest.main()