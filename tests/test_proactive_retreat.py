# -*- coding: utf-8 -*-
"""F-13 退让阶梯回归（research-c §3.3.5）。

目的（人话）：没被回，她该「用行为证明她理解成你忙」——少说、安静几天，
而不是发消息质问；退让不是惩罚，所以不写情绪。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import proactive_retreat as pr  # noqa: E402


class RetreatLadderTests(unittest.TestCase):
    def setUp(self):
        self.now = time.time()

    def test_streak_escalates_cool48_7d(self):
        st = pr._empty()
        st = pr.on_ignored(st, self.now)
        self.assertEqual(st['level'], pr.COOL_1)
        st = pr.on_ignored(st, self.now + 60)
        self.assertEqual(st['level'], pr.SILENT_48)
        st = pr.on_ignored(st, self.now + 120)
        self.assertEqual(st['level'], pr.SILENT_7D)
        self.assertEqual(st['ignored_streak'], 3)

    def test_reply_resets_to_normal(self):
        st = pr.on_ignored(pr.on_ignored(pr._empty(), self.now), self.now + 1)
        self.assertTrue(pr.blocked(st, self.now + 2)[0])
        st = pr.on_replied(st, self.now + 3)
        self.assertEqual(st['level'], pr.NORMAL)
        self.assertFalse(pr.blocked(st, self.now + 3)[0])

    def test_expiry_unblocks(self):
        st = pr.on_ignored(pr._empty(), self.now)
        until = float(st['until'])
        self.assertTrue(pr.blocked(st, until - 60)[0], '到点前仍锁')
        self.assertFalse(pr.blocked(st, until + 1)[0], '到点后自动解除')

    def test_dnd_blocks_24h(self):
        st = pr.on_dnd(pr._empty(), self.now)
        self.assertEqual(st['level'], pr.DND)
        self.assertTrue(pr.blocked(st, self.now + 3600)[0])
        self.assertFalse(pr.blocked(st, self.now + 25 * 3600)[0])

    def test_dnd_intent_matches_only_clear_phrasings(self):
        self.assertTrue(pr.dnd_intent('我在忙，先别发'))
        self.assertTrue(pr.dnd_intent('静音一会儿'))
        self.assertFalse(pr.dnd_intent('今天在忙什么呢'))
        self.assertFalse(pr.dnd_intent(''))

    def test_save_load_roundtrip(self):
        tmp = tempfile.TemporaryDirectory()
        path = str(Path(tmp.name) / 'retreat.json')
        try:
            st = pr.on_ignored(pr._empty(), self.now)
            pr.save(path, st)
            got = pr.load(path)
            self.assertEqual(got['level'], pr.COOL_1)
            self.assertEqual(got['ignored_streak'], 1)
            self.assertAlmostEqual(float(got['until']), float(st['until']), places=3)
        finally:
            tmp.cleanup()

    def test_load_missing_file_is_normal(self):
        self.assertEqual(pr.load('/nonexistent/x.json')['level'], pr.NORMAL)


class RetreatDecisionWiringTests(unittest.TestCase):
    """接线：被退让锁挡住时，主动决策必须 allow=False（不是只写状态不接线）。"""

    def test_blocked_retreat_refuses_proactive(self):
        tmp = tempfile.TemporaryDirectory()
        try:
            import os
            os.environ['LYSMOR_DATA_DIR'] = tmp.name
            import standalone_webchat as w
            now = time.time()
            st = pr.on_ignored(pr._empty(), now)
            pr.save(w.RETREAT_STATE, st)
            _rec, pol = w._engine_proactive_decision(now)
            # 刚启动 90 秒内是 startup_grace，先把它排除掉再断言退让锁
            self.assertIn(pol.get('reason'), ('retreat_cool_1', 'startup_grace'))
            if pol.get('reason') == 'startup_grace':
                _rec2, pol2 = w._engine_proactive_decision(now + 120)
                self.assertEqual(pol2.get('reason'), 'retreat_cool_1')
                self.assertFalse(pol2.get('allow'))
            else:
                self.assertFalse(pol.get('allow'))
        finally:
            tmp.cleanup()



class DshTurnResetsRetreatTests(unittest.TestCase):
    """蓝军抓到的缺口：DSH 原生主通道 /api/turn 的用户回话必须清零退让、识别 dnd。

    以前只接了 /api/send，而「日常对话在 DSH 会话里」走的正是 /api/turn——
    于是 silent_48 期间她在 DSH 里被回话也一直锁着。
    """

    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        os.environ['LYSMOR_DATA_DIR'] = self.tmp.name
        import standalone_webchat as w
        self.w = w
        st = pr.on_ignored(pr.on_ignored(pr._empty(), time.time()), time.time() + 1)
        pr.save(w.RETREAT_STATE, st)
        self.assertNotEqual(pr.load(w.RETREAT_STATE)['level'], pr.NORMAL)

    def tearDown(self):
        self.tmp.cleanup()

    def test_normal_reply_resets_retreat(self):
        self.w._record_dsh_turn('爸我回来啦', '嗯，我在。')
        self.assertEqual(pr.load(self.w.RETREAT_STATE)['level'], pr.NORMAL,
                         'DSH 里回话必须清零退让（否则 silent_48 期间她永远被锁）')

    def test_dsh_reply_can_set_dnd(self):
        self.w._record_dsh_turn('我在忙，先别发', '好，那我不吵你。')
        self.assertEqual(pr.load(self.w.RETREAT_STATE)['level'], pr.DND,
                         'DSH 里说「在忙/别发」也要进 dnd')

    def test_empty_user_does_not_reset(self):
        self.w._record_dsh_turn('', '（她主动说了一句）')
        self.assertNotEqual(pr.load(self.w.RETREAT_STATE)['level'], pr.NORMAL,
                            '没有用户文本时（她自言自语）不该清零')


if __name__ == "__main__":
    unittest.main()