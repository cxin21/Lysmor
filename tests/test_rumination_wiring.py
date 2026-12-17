# -*- coding: utf-8 -*-
"""反刍（rumination）事件字段接线（2026-12-16）。

背景：research-c 的核心结论之一是「重要性与反刍几乎解释一半的情绪时长差异」
（Verduyn 2015）。评价器 `_appraise_chat` 一直在算 `rumination`（被凶 0.55 / 普通 0.35）
并写进事件，但 `apply_events` 只认 `_EVENT_FIELDS` 里的字段，**rumination 不在其中**
—— 算了却从没用过（半接线）。

修法：事件自带的 rumination 也能抬高状态（取 max，不叠加）。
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


class RuminationWiringTests(unittest.TestCase):
    def _state(self, **kw):
        st = {'rumination': 0.2, 'importance': 0.5, 'valence': 0.0,
              'hunger': 0.3, 'thirst': 0.3, 'oxytocin': 0.5}
        st.update(kw)
        return st

    def test_event_rumination_from_appraisal_is_applied(self):
        """**真实形状**：_log_chat_appraisal 把维度放在 ev['appraisal'] 里。

        我第一版只读顶层键、测试也手造顶层键 → 测试绿但生产永远不生效（形状不符的空转）。
        这条用例按生产形状写。
        """
        ev = {'type': 'chat_appraisal', 't': 1.0,
              'appraisal': {'rumination': 0.35, 'importance': 0.5, 'congruence': 0.8},
              'valence': 0.1}
        out, n = lt.apply_events(self._state(), [ev], 1000.0)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(float(out['rumination']), 0.35, places=4,
                               msg='appraisal.rumination 必须进状态（以前算了不用）')

    def test_top_level_rumination_still_supported(self):
        ev = {'type': 'chat_appraisal', 'valence': 0.1, 'rumination': 0.35, 't': 1.0}
        out, _ = lt.apply_events(self._state(), [ev], 1000.0)
        self.assertAlmostEqual(float(out['rumination']), 0.35, places=4)

    def test_rumination_takes_max_not_sum(self):
        ev = {'type': 'chat_appraisal', 'valence': 0.1, 'rumination': 0.35, 't': 1.0}
        out, _ = lt.apply_events(self._state(rumination=0.6), [ev], 1000.0)
        self.assertAlmostEqual(float(out['rumination']), 0.6, places=4,
                               msg='rumination 是强度不是增量：不能被叠加/覆盖成更小')

    def test_negative_event_still_raises_rumination(self):
        ev = {'type': 'chat_appraisal', 'valence': -0.2, 't': 1.0}
        out, _ = lt.apply_events(self._state(rumination=0.1), [ev], 1000.0)
        self.assertGreater(float(out['rumination']), 0.4, '负性事件的既有规则不能被破坏')

    def test_rumination_drives_half_life(self):
        """验收信号：rumination 真的进了半衰期（否则写进去也没用）。"""
        lo = lt.half_life('anger', rumination=0.0)
        hi = lt.half_life('anger', rumination=1.0)
        self.assertGreater(hi, lo, '反刍越高，同一情绪的恢复越慢')



    def test_appraisal_only_event_is_not_skipped(self):
        """只带 appraisal、没有情绪增量的事件也必须算「已应用」。

        蓝军 batch19：这段逻辑原先在 `if changed:` 里 → 纯 appraisal 事件 applied=0，
        新接线在那种形状下空转。现网事件都带 valence，所以没暴露。
        """
        ev = {'type': 'chat_appraisal', 't': 1.0, 'appraisal': {'rumination': 0.5}}
        out, n = lt.apply_events(self._state(rumination=0.1), [ev], 1000.0)
        self.assertEqual(n, 1, '只带 appraisal 的事件也必须被应用，否则是空转')
        self.assertAlmostEqual(float(out['rumination']), 0.5, places=4)

    def test_praise_event_uses_appraisal_rumination(self):
        """判别力更强的负控：夸奖事件（0.35）没有负性增量，只能靠新接线生效。"""
        ev = {'type': 'chat_appraisal', 't': 1.0, 'valence': 0.12,
              'appraisal': {'rumination': 0.35, 'congruence': 0.8}}
        out, n = lt.apply_events(self._state(rumination=0.1), [ev], 1000.0)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(float(out['rumination']), 0.35, places=4,
                               msg='夸奖事件只能靠 appraisal.rumination 生效（负性规则不触发）')


if __name__ == "__main__":
    unittest.main()