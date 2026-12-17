# -*- coding: utf-8 -*-
"""全功能接口检查器（check_features）的自测：判据要能红。

重点不是「现在全绿」，而是**判据有判别力**：期望 200 却拿到 404 必须判 FAIL。
"""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT / 'code' / 'tools') not in sys.path:
    sys.path.insert(0, str(ROOT / 'code' / 'tools'))

import check_features as cf  # noqa: E402


class FeatureCheckerTests(unittest.TestCase):
    def test_checks_are_wellformed(self):
        self.assertGreater(len(cf.CHECKS), 20)
        seen = set()
        for name, port, path, expect in cf.CHECKS:
            self.assertIsInstance(name, str)
            self.assertTrue(8000 <= port <= 9999, port)
            self.assertTrue(path.startswith('/'), path)
            self.assertIn(expect, (200, 404, 405), expect)
            key = (port, path)
            self.assertNotIn(key, seen, '重复的检查项：%r' % (key,))
            seen.add(key)

    def test_probe_down_on_unreachable_port(self):
        # 选一个几乎肯定没人监听的端口：连不上必须判 DOWN，而不是 FAIL
        verdict, code, _ = cf.probe(1, '/', 200, timeout=0.5)
        self.assertEqual(verdict, 'DOWN')
        self.assertIsNone(code)

    def test_verdict_logic_fails_on_mismatch(self):
        # 负控：把 probe 固定成「连上了但状态码不对」→ main 必须返回 1
        with mock.patch.object(cf, 'probe', return_value=('FAIL', 404, '')):
            self.assertEqual(cf.main(quiet=True), 1)

    def test_verdict_logic_incomplete_on_down(self):
        with mock.patch.object(cf, 'probe', return_value=('DOWN', None, '')):
            self.assertEqual(cf.main(quiet=True), 2)

    def test_verdict_logic_pass_when_all_pass(self):
        with mock.patch.object(cf, 'probe', return_value=('PASS', 200, '')):
            # 期望非 200 的项（8010 根 / POST-only 405）在真实探针里也要命中；
            # 这里只验 main 的汇总分支：全 PASS 时返回 0。
            self.assertEqual(cf.main(quiet=True), 0)


if __name__ == "__main__":
    unittest.main()