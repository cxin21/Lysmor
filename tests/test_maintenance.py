# -*- coding: utf-8 -*-
"""A#9 周期维护：以前只有 CLI 没有调度器（备份从不运行）。

这里锁住：① 超过 24h 才备份；② 10 分钟节流；③ 失败不推进 last_backup（下轮重试）；
④ 成功写 last_backup 且落盘。
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))
for p in (str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)


class MaintenanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原（蓝军 batch18）
        os.environ['LYSMOR_DATA_DIR'] = cls.tmp.name
        import standalone_webchat as w
        cls.w = w
        from _isolation import rebind_paths
        cls._saved = rebind_paths(w, cls.tmp.name)

    @classmethod
    def tearDownClass(cls):
        from _isolation import restore_paths
        restore_paths(cls.w, getattr(cls, '_saved', None))
        if getattr(cls, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = cls._old_env
        cls.tmp.cleanup()

    def setUp(self):
        self.w._MAINT['at'] = 0.0
        try:
            os.unlink(self.w.MAINT_STATE)
        except OSError:
            pass

    def test_due_when_never_backed_up(self):
        self.assertIn('backup', self.w.maintenance_due(1_800_000_000.0, {}))   # 从没备份过 -> 到期

    def test_not_due_within_24h(self):
        st = {'last_backup': 1_800_000_000.0}
        self.assertNotIn('backup', self.w.maintenance_due(1_800_000_000.0 + 3600, st))

    def test_due_after_24h(self):
        st = {'last_backup': 1_800_000_000.0}
        self.assertIn('backup', self.w.maintenance_due(1_800_000_000.0 + 24 * 3600 + 1, st))

    def test_throttled_within_10min(self):
        calls = []
        self.w._MAINT['at'] = 0.0
        first = self.w._periodic_maintenance(1_800_000_000.0, runner=lambda n: calls.append(n) or {'ok': True})
        second = self.w._periodic_maintenance(1_800_000_060.0, runner=lambda n: calls.append(n) or {'ok': True})
        self.assertEqual([d[0] for d in first], ['backup', 'nightly'], '从没跑过 -> 第一次两件都做')
        self.assertEqual(second, [], '10 分钟内应节流')

    def test_success_records_last_backup(self):
        self.w._MAINT['at'] = 0.0
        done = self.w._periodic_maintenance(1_800_000_000.0, runner=lambda n: {'ok': True})
        self.assertEqual([d[0] for d in done], ['backup', 'nightly'])
        st = self.w._maint_load()
        self.assertEqual(float(st.get('last_backup')), 1_800_000_000.0)

    def test_failure_does_not_advance_last_backup(self):
        self.w._MAINT['at'] = 0.0
        self.w._periodic_maintenance(1_800_000_000.0, runner=lambda n: {'ok': False, 'error': 'boom'})
        st = self.w._maint_load()
        self.assertEqual(float(st.get('last_backup') or 0), 0.0, '失败不该推进时间戳（下轮重试）')
        self.assertIn('boom', str(st.get('last_backup_result')))



    def test_nightly_due_and_not_due(self):
        self.assertIn('nightly', self.w.maintenance_due(1_800_000_000.0, {}))
        st = {'last_backup': 1_800_000_000.0, 'last_nightly': 1_800_000_000.0}
        self.assertEqual(self.w.maintenance_due(1_800_000_000.0 + 60, st), [])
        self.assertIn('nightly', self.w.maintenance_due(1_800_000_000.0 + 24 * 3600 + 1, st))



    def test_failure_backoff_blocks_retry_for_1h(self):
        """失败后退避 1 小时：否则每次重启/每 10 分钟就重跑整条 persona 链。"""
        now = 1_800_000_000.0
        st = {'last_backup': now, 'last_backup_result': 'ok',
              'last_nightly': 0.0, 'last_nightly_result': '1',
              'last_nightly_attempt': now}
        self.assertNotIn('nightly', self.w.maintenance_due(now + 600, st), '失败后 10 分钟不该重试')
        self.assertIn('nightly', self.w.maintenance_due(now + 3700, st), '过了 1 小时应允许重试')

    def test_success_has_no_backoff(self):
        now = 1_800_000_000.0
        st = {'last_backup': now, 'last_backup_result': 'ok',
              'last_nightly': 0.0, 'last_nightly_result': 'ok',
              'last_nightly_attempt': now}
        # nightly 从没成功过（last_nightly=0）-> 到期即做，成功不受退避限制
        self.assertIn('nightly', self.w.maintenance_due(now, st))


if __name__ == "__main__":
    unittest.main()