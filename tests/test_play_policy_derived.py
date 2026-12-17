# -*- coding: utf-8 -*-
"""F-21 回归：陪玩策略必须吃「真算出来」的开心/难过，而不是不存在的键+默认值。

曾经的 bug：life_state 里没有 happiness/sadness 两个键，read_profile 走默认 0.4/0.1，
于是 choose() 永远只有「困，调小音量」一个分支（蓝军实测 fatigue=0.682 恒触发）。
"""
from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'code' / 'lab' / 'hands'), str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel')):
    if p not in sys.path:
        sys.path.insert(0, p)

import play_policy as pp  # noqa: E402


BASE = {
    'dopamine': 0.45, 'oxytocin': 0.45, 'cortisol': 0.2, 'serotonin': 0.6,
    'adrenaline': 0.05, 'crh': 0.15, 'acetylcholine': 0.45, 'endorphin': 0.45,
    'energy': 0.8, 'hunger': 0.3, 'thirst': 0.3, 'loneliness': 0.2,
    'anger': 0.0, 'irritability': 0.0, 'fear': 0.0, 'valence': 0.1, 'asleep': False,
}


class PlayPolicyDerivedTests(unittest.TestCase):
    def test_sadness_comes_from_state_not_constant(self):
        sad = dict(BASE, serotonin=0.2, cortisol=0.75, oxytocin=0.3)
        calm = dict(BASE)
        self.assertGreater(pp.read_profile(sad)['sadness'], pp.read_profile(calm)['sadness'] + 0.2,
                         '难过必须由状态算出来（不同状态不能同分）')

    def test_sad_state_reaches_a_different_branch_than_tired(self):
        sad = pp.read_profile(dict(BASE, serotonin=0.2, cortisol=0.75, oxytocin=0.3))
        tired = pp.read_profile(dict(BASE, energy=0.2))
        a, b = pp.choose(sad), pp.choose(tired)
        self.assertNotEqual(json.dumps(a, sort_keys=True), json.dumps(b, sort_keys=True),
                            '难过与累必须走不同分支：%r vs %r' % (a, b))
        self.assertEqual(a['why'].startswith('sadness'), True, a)
        self.assertEqual(b['why'].startswith('fatigue'), True, b)

    def test_happy_healthy_is_not_forced_into_tired_branch(self):
        p = pp.read_profile(dict(BASE, energy=0.85, serotonin=0.8, dopamine=0.7, cortisol=0.15))
        out = pp.choose(p)
        self.assertNotIn('fatigue', out.get('why', ''), '精力足时不该走「困」分支：%r' % (out,))


if __name__ == "__main__":
    unittest.main()