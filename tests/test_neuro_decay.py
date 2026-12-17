# -*- coding: utf-8 -*-
"""神经递质「只升不降」修复（2026-12-16）。

实见：adrenaline 卡在 1.0（state 与 10:11 基线都是 1.0）→ 唤醒度恒高 →
8005 长期显示「心动/兴奋」。根因：BASE_HALF_LIFE 只有情绪词，递质不在衰减表里。

修法：递质按「回落到静息值」衰减（v' = base + (v-base)·0.5^(dt/half_life)）。
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import life_tick as lt  # noqa: E402


def _state(**kw):
    base = {'last_update': 1000.0, 'hunger': 0.3, 'thirst': 0.3, 'energy': 0.6,
            'adrenaline': 1.0, 'cortisol': 1.0, 'dopamine': 1.0, 'oxytocin': 1.0,
            'noradrenaline': 1.0, 'serotonin': 1.0, 'valence': 0.0,
            'irritability': 0.2, 'anger': 0.0, 'worry': 0.0, 'fear': 0.0,
            'dread': 0.0, 'sadness': 0.0, 'importance': 0.5, 'rumination': 0.4,
            'trait_resilience': 0.58, 'loneliness': 0.3, 'asleep': False}
    base.update(kw)
    return base


class NeuroDecayTests(unittest.TestCase):
    def test_adrenaline_falls_toward_baseline_after_one_half_life(self):
        st = _state()
        out = lt.integrate(st, now=1000.0 + 1800.0)   # 一个半衰期（30 分钟）
        base = lt._NEURO_BASELINE['adrenaline']
        expect = base + (1.0 - base) * 0.5
        self.assertAlmostEqual(float(out['adrenaline']), round(expect, 6), places=4,
                               msg='过了一个半衰期应落到 base 与 1.0 的中点附近')
        self.assertLess(float(out['adrenaline']), 1.0, '不能永远是 1.0')

    def test_all_neuro_transmitters_decay(self):
        st = _state()
        out = lt.integrate(st, now=1000.0 + 7200.0)   # 2 小时
        for k in lt._NEURO_BASELINE:
            self.assertLess(float(out[k]), 1.0, '%s 应该回落' % k)

    def test_resting_value_does_not_drift(self):
        st = _state()
        for k, base in lt._NEURO_BASELINE.items():
            st[k] = base
        out = lt.integrate(st, now=1000.0 + 3600.0)
        for k, base in lt._NEURO_BASELINE.items():
            self.assertAlmostEqual(float(out[k]), base, places=5,
                                   msg='%s 处于静息值时不该漂移' % k)

    def test_zero_dt_keeps_values(self):
        st = _state()
        out = lt.integrate(st, now=1000.0)
        self.assertAlmostEqual(float(out['adrenaline']), 1.0, places=5)


if __name__ == "__main__":
    unittest.main()