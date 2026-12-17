# -*- coding: utf-8 -*-
"""主动消息推送队列：写入 / 读取 的可回归验证。

为什么要有：`initiative_decisions.jsonl` 里 55 条全部 allow=false（她在睡），
于是「主动消息 → push_queue.jsonl → 插件 /api/push 拉取」这条链**从来没被真正跑过**。
这条链坏掉时唯一的表现是「她永远不主动」，日志里看不出来。

这里用隔离数据根覆盖两侧：写入（_push_append）与读取（_push_items，HTTP handler 调的就是它）。
真实「模型生成一条主动消息」仍要等她醒着——但队列本身的正确性不再靠运气。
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


class PushQueueTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        lk = str(ROOT / 'runtime' / 'fish_runtime' / 'lifekernel')
        fr = str(ROOT / 'runtime' / 'fish_runtime')
        for p in (lk, fr):
            if p not in sys.path:
                sys.path.insert(0, p)
        from _isolation import isolated_webchat
        self._cm = isolated_webchat(self.tmp.name, fish_root=fr)
        self.w = self._cm.__enter__()

    def tearDown(self):
        self._cm.__exit__(None, None, None)
        self.tmp.cleanup()

    def test_missing_queue_is_empty_not_error(self):
        items, last = self.w._push_items(0)
        self.assertEqual(items, [])
        self.assertEqual(last, 0)

    def test_append_seq_is_monotonic(self):
        self.assertEqual(self.w._push_append('第一句'), 1)
        self.assertEqual(self.w._push_append('第二句'), 2)
        with open(self.w.PUSH_FILE, encoding='utf-8') as f:
            lines = [ln for ln in f if ln.strip()]
        self.assertEqual(len(lines), 2)

    def test_corrupt_line_does_not_break_seq(self):
        os.makedirs(os.path.dirname(self.w.PUSH_FILE), exist_ok=True)
        with open(self.w.PUSH_FILE, 'w', encoding='utf-8') as f:
            f.write('{"seq": 3, "ts": 0, "text": "ok"}' + chr(10))
            f.write('{broken' + chr(10))
        self.assertEqual(self.w._push_append('新的一句'), 4)

    def test_reader_filters_by_since(self):
        for i in range(3):
            self.w._push_append('第 %d 句' % (i + 1))
        items, last = self.w._push_items(0)
        self.assertEqual([i['seq'] for i in items], [1, 2, 3])
        self.assertEqual(last, 3)
        items, last = self.w._push_items(2)
        self.assertEqual([i['seq'] for i in items], [3])
        self.assertEqual(last, 3)

    def test_reader_caps_at_50(self):
        for i in range(60):
            self.w._push_append('x%d' % i)
        items, last = self.w._push_items(0)
        self.assertEqual(len(items), 50)
        self.assertEqual(items[-1]['seq'], 60)
        self.assertEqual(last, 60)


if __name__ == '__main__':
    unittest.main()