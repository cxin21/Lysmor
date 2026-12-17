# -*- coding: utf-8 -*-
"""F-20 回归：记忆脑的「死模块」已删、路径不再依赖 cwd、self 叙事不再拿 6 条代表一生。

审计事实：build_links/ppr_expand/expand_for_recall 全仓 0 消费者，
链接库与向量缓存从未建成（本地无 embedding 服务）→ 属于「看起来有记忆脑」的死路。
"""
from __future__ import annotations

import os
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MB = ROOT / 'code' / 'lab' / 'memory_brain'


class MemoryBrainCleanupTests(unittest.TestCase):
    def test_dead_ppr_chain_is_gone(self):
        for p in (str(MB),):
            if p not in sys.path:
                sys.path.insert(0, p)
        import companion_brain as b
        for name in ('build_links', 'ppr_expand', 'expand_for_recall', 'load_links'):
            self.assertFalse(hasattr(b, name), '%s 应已删除（0 消费者、依赖不存在的向量缓存）' % name)
        self.assertTrue(hasattr(b, 'build_self'), 'build_self 仍在用（nightly/persona_play）')

    def test_db_path_resolves_outside_repo_cwd(self):
        # 以前 DATA_DIR 是相对路径 r"data"：在别的目录跑就 unable to open database file。
        code = (
            "import sys, os"
            + "; sys.path.insert(0, %r)" % str(MB)
            + "; import companion_brain as b"
            + "; print(os.path.isabs(b.DB), os.path.exists(b.DB))"
        )
        # 同一进程里前面的用例可能把 LYSMOR_DATA_DIR 指到临时目录（会泄漏给子进程）；
        # 本用例测的是「按 __file__ 推仓库根」，必须把这个变量清掉再验。
        env = dict(os.environ)
        env.pop('LYSMOR_DATA_DIR', None)
        out = subprocess.run([sys.executable, '-c', code], cwd=str(Path(os.environ.get('TEMP', '/tmp'))), env=env,
                             capture_output=True, text=True, timeout=60)
        self.assertEqual(out.returncode, 0, out.stderr[-400:])
        self.assertIn('True True', out.stdout, 'DB 必须是绝对路径且真实存在：%r' % out.stdout)


if __name__ == "__main__":
    unittest.main()