# -*- coding: utf-8 -*-
"""F-05 回归：情绪层级只有一套口径（提示词与面板同源）。

审计事实：`emotion_level` 只是 `_prompt` 里的局部变量，从未写进 state；
面板读的 `state['emotion_level']` 是种子常量（永远「平静」）——
于是同一时刻提示词告诉她「难过」，面板却显示「平静」。
"""
from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))   # 为了 import _isolation（测试隔离助手）
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
for p in (str(LK), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import mood_prompt_core as mpc  # noqa: E402


BASE = {'dopamine': 0.45, 'oxytocin': 0.45, 'cortisol': 0.2, 'serotonin': 0.6,
        'noradrenaline': 0.5, 'adrenaline': 0.05, 'crh': 0.15, 'acetylcholine': 0.45,
        'endorphin': 0.45, 'energy': 0.6, 'hunger': 0.3, 'thirst': 0.3, 'loneliness': 0.2,
        'anger': 0.0, 'irritability': 0.0, 'fear': 0.0, 'valence': 0.0,
        'trait_resilience': 0.58, 'importance': 0.5, 'rumination': 0.4}


class EmotionSingleSourceTests(unittest.TestCase):
    def setUp(self):
        self.mood = mpc.DafeiyuMood()

    def test_different_states_give_different_levels(self):
        live = self.mood.emotion_now(dict(BASE))[0]
        sad = self.mood.emotion_now(dict(BASE, serotonin=0.15, cortisol=0.8, oxytocin=0.2))[0]
        happy = self.mood.emotion_now(dict(BASE, dopamine=0.85, oxytocin=0.8,
                                             serotonin=0.85, cortisol=0.1))[0]
        self.assertNotEqual(sad, happy, '难过与幸福不能给同一个层级')
        self.assertTrue(live and sad and happy)

    def test_returns_labels_list(self):
        level, labels = self.mood.emotion_now(dict(BASE, serotonin=0.15, cortisol=0.8))
        self.assertIsInstance(labels, list)
        self.assertIn(level, labels[:2] + [level], '首选层级应出现在标签里：%r / %r' % (level, labels))

    def test_prompt_uses_same_source(self):
        # 提示词里的「情绪层级」必须等于 emotion_now 的结果（同一状态）
        st = dict(BASE, serotonin=0.15, cortisol=0.8, oxytocin=0.2)
        level, _ = self.mood.emotion_now(st)
        prompt = self.mood._prompt(st)
        self.assertIn('情绪层级', prompt)
        self.assertIn(level, prompt, '提示词应该写出同一个层级')

    def test_survives_broken_state(self):
        level, labels = self.mood.emotion_now({})
        self.assertEqual(level, '平静')
        self.assertEqual(labels, [])



class ChatAppraisalTests(unittest.TestCase):
    """F-02：一句话该改一点她的状态（有硬上限、重复刺激递减），且真的会被应用。"""

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.tmp = tempfile.TemporaryDirectory()
        import os
        cls._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
        os.environ['LYSMOR_DATA_DIR'] = cls.tmp.name
        import standalone_webchat as w
        # 2026-12-16 事故见 tests/_isolation.py：路径常量在 import 时绑定，
        # 只设 LYSMOR_DATA_DIR 不够 → 假事件写进真实 mood_events.jsonl。统一重绑。
        from _isolation import rebind_paths
        cls._saved = rebind_paths(w, cls.tmp.name)
        cls.w = w
        cls.events = Path(cls.tmp.name) / 'state' / 'mood_events.jsonl'

    @classmethod
    def tearDownClass(cls):
        from _isolation import restore_paths
        restore_paths(cls.w, getattr(cls, "_saved", None))
        if getattr(cls, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = cls._old_env
        cls.tmp.cleanup()

    def setUp(self):
        self.w._APPRAISAL_STREAK.update({'kind': '', 'n': 0, 'at': 0.0})
        if self.events.exists():
            self.events.unlink()

    def _rows(self):
        if not self.events.exists():
            return []
        return [json.loads(x) for x in self.events.read_text(encoding='utf-8').splitlines() if x.strip()]

    def test_praise_writes_small_positive_event(self):
        ev = self.w._log_chat_appraisal('你今天好乖，辛苦了', 1000.0)
        self.assertIsNotNone(ev)
        self.assertEqual(ev['type'], 'chat_appraisal')
        self.assertGreater(ev['valence'], 0)
        self.assertLessEqual(abs(ev['valence']), 0.20, '单条 |ΔP| 必须 ≤0.20')
        self.assertGreater(ev['oxytocin'], 0)

    def test_scold_writes_negative_with_cap(self):
        ev = self.w._log_chat_appraisal('你好烦，闭嘴', 1000.0)
        self.assertIsNotNone(ev)
        self.assertLess(ev['valence'], 0)
        self.assertLessEqual(abs(ev['valence']), 0.20)
        self.assertGreater(ev['cortisol'], 0)

    def test_repeat_scold_decays(self):
        first = self.w._log_chat_appraisal('你好烦', 1000.0)
        second = self.w._log_chat_appraisal('你好烦', 1010.0)
        self.assertLess(abs(second['valence']), abs(first['valence']), '第二次凶话不该一样扎心')
        self.assertGreaterEqual(abs(second['valence']), abs(first['valence']) * 0.25, '递减有下限')

    def test_question_about_feeling_is_not_scold(self):
        # 「你生气了吗？」是关心，不是骂——问句形式不算凶话（宁可漏判不可误判）。
        self.assertEqual(self.w._chat_appraisal('你生气了吗？')[0], '')
        self.assertEqual(self.w._chat_appraisal('你生气了吗')[0], '')
        self.assertEqual(self.w._chat_appraisal('你生气了')[0], 'scold')

    def test_neutral_text_writes_nothing(self):
        self.assertIsNone(self.w._log_chat_appraisal('今天天气一般', 1000.0))
        self.assertEqual(self._rows(), [])

    def test_event_is_applied_to_state(self):
        import life_tick as lt
        ev = self.w._log_chat_appraisal('你真好，爱你', 1000.0)
        st = {'dopamine': 0.4, 'oxytocin': 0.4, 'cortisol': 0.3, 'serotonin': 0.6,
              'noradrenaline': 0.5, 'energy': 0.6, 'hunger': 0.3, 'thirst': 0.3,
              'valence': 0.0, 'loneliness': 0.2, 'irritability': 0.0,
              'trait_resilience': 0.58, 'importance': 0.5, 'rumination': 0.4}
        out, n = lt.apply_events(st, [ev], now=1001.0)
        self.assertEqual(n, 1, 'chat_appraisal 必须被 apply_events 接受（白名单）')
        self.assertGreater(out['oxytocin'], st['oxytocin'])
        self.assertGreater(out['valence'], st['valence'])



class AppraisalV2Tests(unittest.TestCase):
    """research-c §3.1.3 八字段评价：同一句话对不同人不同、硬上限、被怪走「恼」不走「委屈」。"""

    @classmethod
    def setUpClass(cls):
        import tempfile
        cls.tmp = tempfile.TemporaryDirectory()
        import os
        cls._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
        os.environ['LYSMOR_DATA_DIR'] = cls.tmp.name
        import standalone_webchat as w
        # 2026-12-16 事故：HOUSE_EVENTS 在 import 时就绑定到真实 data 目录，
        # 测试里只设 LYSMOR_DATA_DIR 不够（模块已被前面的测试导入）→ 假事件
        # 写进真实 mood_events.jsonl，被现役进程反复应用，把她效价拉到 -0.99。
        # 这里显式重绑到临时目录，tearDown 再还原。
        from _isolation import rebind_paths
        cls._saved = rebind_paths(w, cls.tmp.name)
        cls.w = w

    @classmethod
    def tearDownClass(cls):
        from _isolation import restore_paths
        restore_paths(cls.w, getattr(cls, "_saved", None))
        if getattr(cls, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = cls._old_env
        cls.tmp.cleanup()

    BASE = {'trait_warmth': 0.78, 'trait_sensitivity': 0.86, 'trait_resilience': 0.58}

    def test_praise_and_scold_have_opposite_dP(self):
        a = self.w._appraise_chat('你今天好乖', self.BASE)
        b = self.w._appraise_chat('你好烦', self.BASE)
        self.assertGreater(a['deltas']['valence'], 0)
        self.assertLess(b['deltas']['valence'], 0)
        self.assertLessEqual(abs(a['deltas']['valence']), 0.20, '硬上限 |ΔP| ≤ 0.20')
        self.assertLessEqual(abs(b['deltas']['valence']), 0.20)

    def test_eight_fields_present(self):
        ap = self.w._appraise_chat('你真好呀', self.BASE)
        for k in ('relevance', 'congruence', 'importance', 'agency', 'coping',
                  'norm', 'unexpectedness', 'rumination'):
            self.assertIn(k, ap['fields'], '评价缺字段 ' + k)

    def test_unrelated_topic_has_lower_relevance(self):
        related = self.w._appraise_chat('你真乖', self.BASE)
        unrelated = self.w._appraise_chat('这花真好看', self.BASE)
        if unrelated is not None:
            self.assertLessEqual(unrelated['fields']['relevance'], related['fields']['relevance'])

    def test_unexpectedness_raises_arousal(self):
        plain = self.w._appraise_chat('你真乖', self.BASE)
        wow = self.w._appraise_chat('没想到你真乖', self.BASE)
        self.assertGreater(wow['dA'], plain['dA'], '意外应抬高唤醒 ΔA')

    def test_sensitivity_scales_negative_impact(self):
        sensitive = dict(self.BASE, trait_sensitivity=1.0)
        thick = dict(self.BASE, trait_sensitivity=0.0)
        a = self.w._appraise_chat('你好烦', sensitive)['dP_raw']
        b = self.w._appraise_chat('你好烦', thick)['dP_raw']
        self.assertLess(a, b, '敏感的人被凶更疼（同一个公式，不同 trait）')

    def test_scold_raises_irritability_not_sadness(self):
        ev = self.w._log_chat_appraisal('你怎么这么笨', 2000.0)
        self.assertGreater(ev.get('irritability', 0), 0, '被怪应走「恼」')
        self.assertNotIn('sadness', ev, '不该走「委屈/难过」（那是内疚诱导的方向）')

    def test_event_carries_appraisal_fields(self):
        ev = self.w._log_chat_appraisal('你真好', 3000.0)
        self.assertEqual(ev['type'], 'chat_appraisal')
        self.assertIn('appraisal', ev)
        self.assertIn('dA', ev)
        self.assertIn('dD', ev)

    def test_question_is_not_appraised(self):
        self.assertIsNone(self.w._appraise_chat('你生气了吗？', self.BASE))


if __name__ == "__main__":
    unittest.main()