# -*- coding: utf-8 -*-
"""服务端路由的「接线自检」：路由引用的函数必须真的存在。

来历（2026-12-16 蓝军抓到的 FAILED）：我用「整段替换」改内容闸门时，
把紧挨着插入的 `_field_audit_update()` 连同旧块一起删掉了，但 `/api/field-audit`
的路由还在 → 现役 curl 000。这类「看似修了其实没接线」必须由测试拦住。
"""
from __future__ import annotations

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


class RouteWiringTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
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

    def test_field_audit_function_exists(self):
        w = self.w
        self.assertTrue(hasattr(w, '_field_audit_update'),
                        '路由 /api/field-audit 调它，函数必须存在（曾被整段替换误删）')
        self.assertTrue(hasattr(w, 'FIELD_BASELINE'), '基线路径常量也必须在')

    def test_field_audit_runs_on_temp_state(self):
        import json
        w = self.w
        os.makedirs(os.path.dirname(w.STATE), exist_ok=True)
        with open(w.STATE, 'w', encoding='utf-8') as f:
            json.dump({'a': 1.0, 'b': 2.0, '__x': 1}, f)
        first = w._field_audit_update()
        self.assertTrue(first.get('ok'), first)
        self.assertEqual(first.get('total'), 2, '应只数业务字段（跳过 __ 前缀）')
        second = w._field_audit_update()
        self.assertTrue(second.get('ok'), second)
        self.assertEqual(second.get('frozen_count'), 2, '两次不变应全部记入冻结')
        with open(w.STATE, 'w', encoding='utf-8') as f:
            json.dump({'a': 5.0, 'b': 2.0}, f)
        third = w._field_audit_update()
        self.assertEqual(third.get('moved'), 1, '变过的字段应计入 moved')

    def test_routes_reference_existing_helpers(self):
        """把路由里引用的模块级私有函数全捞出来，逐个确认存在。"""
        import re
        src = (ROOT / 'runtime' / 'fish_runtime' / 'lifekernel' / 'standalone_webchat.py').read_text(encoding='utf-8')
        names = set(re.findall(r'_json\(\d+, (_[a-z_]+)\(', src))
        self.assertTrue(names, '应从源码里捞到至少一个路由调用的 helper')
        missing = [n for n in names if not hasattr(self.w, n)]
        self.assertEqual(missing, [], '这些路由调用的函数不存在：%r' % missing)

        missing = [n for n in names if not hasattr(self.w, n)]
        self.assertEqual(missing, [], '这些路由调用的函数不存在：%r' % missing)

    def test_curated_route_helpers_exist(self):
        """通用正则在「路由返回 dict 字面量」时覆盖不到，这里补一份点名清单。

        （蓝军指出：上一版只覆盖 2 个 helper。点名清单不完美，但比只靠正则可靠。）
        """
        names = (
            '_field_audit_update', '_chat_appraisal', '_log_chat_appraisal',
            '_engine_proactive_decision', '_history', '_push_append', '_proactive_save',
            '_outcome_on_user', '_outcome_expire', '_apply_mood_events', '_auto_sleep',
        )
        missing = [n for n in names if not hasattr(self.w, n)]
        self.assertEqual(missing, [], '这些被路由/主循环引用的函数不存在：%r' % missing)



class NoDuplicateModuleConstantsTests(unittest.TestCase):
    """模块级常量重复定义 = 后一个静默覆盖前一个（我这轮真踩过：_CHAT_PRAISE 两份）。

    「整段替换」式改法很容易留下重复块，而 Python 不报错、旧值生效——
    只能靠静态检查拦住。
    """

    def test_no_duplicate_top_level_assignments(self):
        import ast
        src = (ROOT / 'runtime' / 'fish_runtime' / 'lifekernel' / 'standalone_webchat.py').read_text(encoding='utf-8')
        tree = ast.parse(src)
        seen = {}
        dup = []
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        seen.setdefault(t.id, []).append(node.lineno)
        for name, lines in seen.items():
            if len(lines) > 1:
                dup.append((name, lines))
        self.assertEqual(dup, [], '模块级常量被重复定义（后者覆盖前者）：%r' % dup)


if __name__ == "__main__":
    unittest.main()