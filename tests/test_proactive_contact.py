# -*- coding: utf-8 -*-
"""主动性「接触时刻」回归测试（2026-12-16 修）。

曾经的真 bug：standalone_webchat.LAST_USER 初值 = 进程启动时刻，而策略层把它当
「用户上次说话」用 —— 于是每次重启都等于「用户刚说过话」，主动性被压 30 分钟，
日志理由还写 user_just_spoke（根本没人说话）。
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
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
for p in (str(LK), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import initiative_chat_policy as pol  # noqa: E402


def _record():
    return {'drives': {'asleep': False}, 'potential_action': True,
            'chosen_intent': {'intent_kind': 'seek_connection', 'reasons': ['社交需要 0.63']}}


class ChatPolicyContactTests(unittest.TestCase):
    def setUp(self):
        self.now = time.time()
        self.kw = dict(now=self.now, quiet_start=0.0, quiet_end=0.0)

    def test_long_silence_allows_proactive(self):
        out = pol.decide(_record(), last_user_at=self.now - 12 * 3600, **self.kw)
        self.assertTrue(out['allow'], out)
        self.assertEqual(out['reason'], 'state_driven')

    def test_recent_message_blocks_for_30_minutes(self):
        out = pol.decide(_record(), last_user_at=self.now - 300, **self.kw)
        self.assertFalse(out['allow'])
        self.assertEqual(out['reason'], 'user_just_spoke')


class ContactRestoreTests(unittest.TestCase):
    """重启后必须恢复真实接触时刻，而不是把启动时刻当接触。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        os.makedirs(self.dir / 'lifekernel' / 'state', exist_ok=True)
        self._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原（蓝军 batch18）
        self._old_fish = os.environ.get('FISH_ROOT')
        os.environ['LYSMOR_DATA_DIR'] = str(self.dir)

    def tearDown(self):
        if getattr(self, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = self._old_env
        if getattr(self, '_old_fish', None) is None:
            os.environ.pop('FISH_ROOT', None)
        else:
            os.environ['FISH_ROOT'] = self._old_fish
        self.tmp.cleanup()

    def test_last_user_state_is_gone_not_just_zeroed(self):
        import standalone_webchat as w
        # 根因从结构上消失：那个「初值 = 进程启动时刻」的 LAST_USER 已删除，
        # 策略层只认 USER_CONTACT（启动时从 life_state.last_user_at 恢复）。
        self.assertFalse(hasattr(w, 'LAST_USER'),
                         'LAST_USER 应已删除，而不是留一个会被误读为「用户刚说话」的值')
        self.assertTrue(hasattr(w, 'USER_CONTACT'))
        self.assertTrue(callable(getattr(w, '_restore_user_contact', None)))

    def test_restore_reads_persisted_contact_time(self):
        import standalone_webchat as w
        stamp = time.time() - 12 * 3600
        state = self.dir / 'lifekernel' / 'state' / 'life_state.json'
        state.write_text(json.dumps({'last_user_at': stamp}), encoding='utf-8')
        w.USER_CONTACT['at'] = 0.0
        got = w._restore_user_contact(str(state))
        self.assertAlmostEqual(got, stamp, places=2)
        self.assertAlmostEqual(float(w.USER_CONTACT['at']), stamp, places=2)

    def test_restore_is_safe_when_state_missing(self):
        import standalone_webchat as w
        w.USER_CONTACT['at'] = 0.0
        self.assertEqual(w._restore_user_contact(str(self.dir / 'nope.json')), 0.0)


if __name__ == "__main__":
    unittest.main()