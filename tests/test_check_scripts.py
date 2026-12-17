# -*- coding: utf-8 -*-
"""check_scripts.py 的回归：不许「一个脚本都没扫到」还报合格（空洞放行）。

来历（2026-12-16）：该检查器的 ROOT 还写着旧的 r"data"、EXTRA 是占位路径，
于是实际扫 0 个脚本却打印「全部合格」——修好路径后立刻抓到 6 个真问题。
"""
from __future__ import annotations

import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / 'code' / 'tools' / 'check_scripts.py'


class CheckScriptsTests(unittest.TestCase):
    def test_scan_finds_scripts_and_passes_on_repo(self):
        out = subprocess.run([sys.executable, str(TOOL)], cwd=str(ROOT),
                             capture_output=True, text=True, timeout=180,
                             encoding='utf-8', errors='replace')
        self.assertEqual(out.returncode, 0, out.stdout[-600:] + out.stderr[-400:])
        self.assertNotIn('检查无效', out.stdout, '不该是「一个都没扫到」')
        m = re.search(r'检查了 (\d+) 个脚本', out.stdout)
        self.assertIsNotNone(m, out.stdout[-400:])
        self.assertGreaterEqual(int(m.group(1)), 5, '扫到的脚本数太少，说明根目录又错了')

    def test_lf_only_cmd_is_reported(self):
        tmp = tempfile.TemporaryDirectory()
        try:
            bad = Path(tmp.name) / 'bad.cmd'
            bad.write_bytes(b'@echo off\necho hi\n')
            sys.path.insert(0, str(TOOL.parent))
            import check_scripts as cs
            cs.problems.clear()
            self.assertFalse(cs.check_file(str(bad)), 'LF-only 的 .cmd 必须被判不合格')
            self.assertIn('LF-ONLY', [k for k, _p, _w in cs.problems])
        finally:
            tmp.cleanup()

    def test_ps1_with_chinese_and_no_bom_is_reported(self):
        tmp = tempfile.TemporaryDirectory()
        try:
            bad = Path(tmp.name) / 'bad.ps1'
            bad.write_bytes('Write-Host "你好"'.encode('utf-8'))
            sys.path.insert(0, str(TOOL.parent))
            import check_scripts as cs
            cs.problems.clear()
            self.assertFalse(cs.check_file(str(bad)), 'BOM 缺失检查应当对中文 .ps1 生效')
        finally:
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()