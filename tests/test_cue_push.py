# -*- coding: utf-8 -*-
"""P0-3：鱼脑主动路径只写结构化 cue（facts），不再生成正文。"""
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


class CuePushTests(unittest.TestCase):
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

    def _lines(self):
        with open(self.w.PUSH_FILE, encoding='utf-8') as f:
            return [json.loads(ln) for ln in f if ln.strip()]

    def test_cue_has_facts_and_no_body(self):
        seq = self.w._push_append(kind='hungry', facts=['她饿了'], urgency=0.8, ttl=120, cooldown_key='hungry')
        self.assertEqual(seq, 1)
        rec = self._lines()[0]
        self.assertEqual(rec['kind'], 'hungry')
        self.assertEqual(rec['facts'], ['她饿了'])
        self.assertEqual(rec['urgency'], 0.8)
        self.assertEqual(rec['ttl'], 120)
        self.assertEqual(rec['cooldown_key'], 'hungry')
        self.assertTrue(str(rec.get('id', '')).startswith('cue-'))
        self.assertNotIn('text', rec, 'cue 不得携带正文')

    def test_legacy_text_call_still_writes_text(self):
        self.w._push_append('旧句')
        rec = self._lines()[0]
        self.assertEqual(rec['text'], '旧句')
        self.assertNotIn('facts', rec)

    def test_proactive_loop_no_longer_generates_text(self):
        src = (ROOT / 'runtime' / 'fish_runtime' / 'lifekernel' / 'standalone_webchat.py').read_text(encoding='utf-8')
        # 第二套 prompt 栈已移除：主动路径不再调用 _reply/_proactive_prompt/_proactive_context/_proactive_gate
        for name in ('_proactive_prompt', '_proactive_context', '_proactive_gate', '_proactive_content_ok', '_proactive_anchor', '_question_quota_left'):
            self.assertNotIn('def ' + name, src, name + ' 应为已移除的死代码')
        self.assertNotIn('_push_append(reply)', src, '主动路径不得再写正文')
        self.assertIn("action\": \"cue\"", src, '主动决策应记 action=cue')


if __name__ == '__main__':
    unittest.main()
