# -*- coding: utf-8 -*-
"""守卫：测试绝不能写进真实数据目录。

2026-12-16 真实事故（不是假设）：
  `HOUSE_EVENTS` 等路径在 import standalone_webchat 时就绑定到真实 `data/`。
  测试里只设 `LYSMOR_DATA_DIR` 已经太晚 → `_log_chat_appraisal` 把 **112 条**
  假事件（t=1000.0 / 2000.0 / 3000.0）写进真实的 `data/state/mood_events.jsonl`；
  现役 8791 反复消费这些假事件，把她的效价拉到 **-0.989**、
  多巴胺/皮质醇顶到 1.0、易怒 0.91 —— 她的「心情」被测试写坏了。

这个测试就是那道闸：真实数据文件里出现**合成时间戳**（t < 1e8）即失败。
"""
from __future__ import annotations

import json
import os
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
import sys as _sys_guard
_TESTS_DIR = Path(__file__).resolve().parent
if str(_TESTS_DIR) not in _sys_guard.path:
    _sys_guard.path.insert(0, str(_TESTS_DIR))
MOOD_EVENTS = ROOT / 'data' / 'state' / 'mood_events.jsonl'


class LiveDataNotPollutedTests(unittest.TestCase):
    def test_no_synthetic_mood_events_in_live_data(self):
        if not MOOD_EVENTS.exists():
            self.skipTest('还没有真实情绪事件文件（正常）')
        bad = []
        for line in MOOD_EVENTS.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            try:
                ev = json.loads(line)
            except ValueError:
                bad.append(('unparsable', line[:80]))
                continue
            t = float(ev.get('t') or 0)
            # 真实事件用 time.time()（>1e9）；合成时间戳是 1000/2000/3000 这种
            if t < 1e8:
                bad.append((t, str(ev.get('type'))))
        self.assertEqual(bad, [], '真实 mood_events.jsonl 里混进了合成时间戳事件：%r' % (bad[:5],))

    def test_cursor_not_beyond_file(self):
        cur = ROOT / 'data' / 'state' / 'mood_events_cursor.json'
        if not (MOOD_EVENTS.exists() and cur.exists()):
            self.skipTest('没有游标/文件，跳过')
        line = int(json.loads(cur.read_text(encoding='utf-8')).get('line') or 0)
        total = len([x for x in MOOD_EVENTS.read_text(encoding='utf-8').splitlines() if x.strip()])
        self.assertLessEqual(line, total, '游标超过了文件行数（会重放历史事件）')



class RuntimeGuardTests(unittest.TestCase):
    """运行期护栏：时间戳离现在超过一天的事件不得被应用（合成/陈旧）。"""

    def test_synthetic_event_is_skipped_in_consume(self):
        """合成时间戳（t=1000）的事件不得被应用；真实事件必须生效（否则用例空转绿）。"""
        import json as _json
        import tempfile
        import time
        from _isolation import isolated_webchat

        tmp = tempfile.TemporaryDirectory()
        fr = str(ROOT / 'runtime' / 'fish_runtime')
        try:
            # 上下文管理器负责：进入时 reload 到临时根、退出时还原 env 再 reload 回真实根。
            # （蓝军 batch18：手工挨个还原属性会漏 31 个派生常量 + OUTCOME_TRACKER）
            with isolated_webchat(tmp.name, fish_root=fr) as w:
                os.makedirs(os.path.dirname(w.STATE), exist_ok=True)
                with open(w.STATE, 'w', encoding='utf-8') as f:
                    _json.dump({'last_update': time.time(), 'valence': 0.0, 'energy': 0.5,
                                'dopamine': 0.55, 'oxytocin': 0.5, 'cortisol': 0.3,
                                'serotonin': 0.55, 'noradrenaline': 0.5, 'irritability': 0.2,
                                'hunger': 0.3, 'thirst': 0.3, 'adrenaline': 0.4,
                                'anger': 0.0, 'fear': 0.0, 'worry': 0.0, 'sadness': 0.0,
                                'happiness': 0.5, 'asleep': False, 'loneliness': 0.3,
                                'importance': 0.5, 'rumination': 0.4,
                                'trait_resilience': 0.58}, f)
                os.makedirs(os.path.dirname(w.HOUSE_EVENTS), exist_ok=True)
                now = time.time()
                with open(w.HOUSE_EVENTS, 'w', encoding='utf-8') as f:
                    f.write(_json.dumps({'type': 'chat_appraisal', 't': 1000.0, 'valence': -0.2}) + chr(10))
                    f.write(_json.dumps({'type': 'water_drink', 't': now, 'thirst': -0.2}) + chr(10))
                os.makedirs(os.path.dirname(w.MOOD_EVENTS_CURSOR), exist_ok=True)
                with open(w.MOOD_EVENTS_CURSOR, 'w', encoding='utf-8') as f:
                    _json.dump({'line': 0, 'at': now}, f)
                w._MOOD_EVENTS['at'] = 0.0
                w._apply_mood_events(now)
                with open(w.STATE, encoding='utf-8') as f:
                    after = _json.load(f)
                _val = after.get('valence')
                self.assertIsNotNone(_val, '状态里应有 valence')
                self.assertGreaterEqual(float(_val), -0.05, '合成时间戳事件不该改变她的效价')
                _th = after.get('thirst')
                self.assertIsNotNone(_th, '状态里应有 thirst')
                # 注意：不能用 `after.get('thirst') or 1.0` —— thirst 恰好 0.0 时是假值！
                self.assertLess(float(_th), 0.35, '真实事件必须被应用，否则用例空转绿')
        finally:
            tmp.cleanup()


if __name__ == "__main__":
    unittest.main()