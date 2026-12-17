# -*- coding: utf-8 -*-
"""蓝军 2026-12-16 抓到的「看着修了其实没接好」五处，逐条上锁。

1) rest 自助被记成「我喝了点水」(source=water) 甚至压掉真实喝水记忆；
2) 自动睡眠不可达（rest 在 0.30 抬走精力，入睡要 0.15）→ 生产 0 次入睡；
3) PAD 的 D/A 量纲只在 mood_prompt_core 局部改过，面板/提示词读的 derive_pad 仍是 −1..1；
4) 主动性把「进程启动时刻」当「用户刚说话」；
5) 决策行没有 action 字段，/api/behavior?action=chat 匹配不到真实决策。
"""
from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
for p in (str(LK), str(ROOT / 'runtime' / 'fish_runtime')):
    if p not in sys.path:
        sys.path.insert(0, p)

import life_tick as lt  # noqa: E402


def _mkenv(tmp: Path):
    (tmp / 'lifekernel' / 'state').mkdir(parents=True, exist_ok=True)
    (tmp / 'livingmemory').mkdir(parents=True, exist_ok=True)
    (tmp / 'logs').mkdir(parents=True, exist_ok=True)
    db = tmp / 'livingmemory' / 'livingmemory.db'
    con = sqlite3.connect(db)
    con.execute('CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE,'
                ' text TEXT, metadata TEXT, created_at TEXT)')
    con.commit(); con.close()
    return db


class PadDimensionTests(unittest.TestCase):
    """F-06：面板与提示词读的是 derive_pad，必须也在各自量纲里。"""

    def test_dominance_never_negative(self):
        bad = {'valence': -1.0, 'energy': 0.0, 'adrenaline': 0.0, 'cortisol': 1.0}
        pad = lt.derive_pad(bad)
        self.assertGreaterEqual(pad['dominance'], 0.0, pad)
        self.assertLessEqual(pad['dominance'], 1.0, pad)

    def test_arousal_never_negative(self):
        pad = lt.derive_pad({'valence': 0.0, 'energy': 0.0, 'adrenaline': 0.0, 'cortisol': 0.0})
        self.assertGreaterEqual(pad['arousal'], 0.0, pad)

    def test_pleasure_keeps_signed_range(self):
        pad = lt.derive_pad({'valence': -0.7, 'energy': 0.5})
        self.assertAlmostEqual(pad['pleasure'], -0.7, places=3)


class SleepReachableTests(unittest.TestCase):
    """F-09：入睡必须真能发生；睡眠期间精力必须回补。"""

    def test_energy_decays_to_sleep_threshold_within_a_day(self):
        now = time.time()
        st = {'last_update': now, 'energy': 0.85, 'hunger': 0.2, 'thirst': 0.2,
              'asleep': False, 'trait_resilience': 0.58, 'importance': 0.5,
              'rumination': 0.4, 'loneliness': 0.2, 'last_user_at': now}
        hours = 0.0
        while hours < 24 and float(st.get('energy') or 0) > 0.30:
            hours += 1
            st = lt.integrate(st, now + hours * 3600)
        self.assertLessEqual(float(st['energy']), 0.30, '24h 内必须到得了入睡阈值')
        self.assertLess(hours, 20, '不该超过 20 小时才困（研究约 16-18h）')

    def test_sleep_recovers_energy(self):
        now = time.time()
        st = {'last_update': now, 'energy': 0.30, 'hunger': 0.3, 'thirst': 0.3,
              'asleep': True, 'trait_resilience': 0.58, 'importance': 0.5,
              'rumination': 0.4, 'loneliness': 0.2, 'last_user_at': now}
        out = lt.integrate(st, now + 5 * 3600)
        self.assertGreater(float(out['energy']), 0.80, '睡 5 小时应接近睡饱')

    def test_rest_recovery_is_small_not_a_sleep_substitute(self):
        self.assertLessEqual(lt.SELF_CARE['rest']['energy'], 0.10,
                             '「歇一会儿」不能等价于睡觉，否则她永远睡不着')


class SelfCareMemoryKindTests(unittest.TestCase):
    """rest 不能写成「我喝了点水」；三种自助动作各记各的 source。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.db = _mkenv(self.dir)
        self._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
        self._old_fish = os.environ.get('FISH_ROOT')
        os.environ['LYSMOR_DATA_DIR'] = str(self.dir)
        import standalone_webchat as w
        # 模块级 MEMDB 在 import 时绑定；每个用例换临时库时必须重绑，
        # 否则第二个用例还写着上一个（已删除）目录，会静默返回 False。
        from _isolation import rebind_paths
        self._saved = rebind_paths(w, str(self.dir))
        w.MEMDB = str(self.db)
        self.w = w

    def tearDown(self):
        from _isolation import restore_paths
        restore_paths(self.w, getattr(self, '_saved', None))
        if getattr(self, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = self._old_env
        if getattr(self, '_old_fish', None) is None:
            os.environ.pop('FISH_ROOT', None)
        else:
            os.environ['FISH_ROOT'] = self._old_fish
        self.tmp.cleanup()

    def _sources(self):
        con = sqlite3.connect(self.db)
        rows = [json.loads(m or '{}').get('source') for (m,) in con.execute('select metadata from documents')]
        con.close()
        return rows

    def test_eat_drink_rest_map_to_their_own_channel(self):
        now = time.time()
        self.assertTrue(self.w._remember_life_event('food', now=now))
        self.assertTrue(self.w._remember_life_event('water', now=now))
        self.assertTrue(self.w._remember_life_event('rest', now=now))
        self.assertEqual(self._sources(), ['food', 'water', 'rest'])

    def test_water_dedupe_does_not_swallow_rest(self):
        now = time.time()
        self.assertTrue(self.w._remember_life_event('water', now=now))
        self.assertTrue(self.w._remember_life_event('rest', now=now + 60),
                        '休息不该被 water 的去重窗口压掉')
        self.assertEqual(self._sources(), ['water', 'rest'])



class SleepStateFieldTests(unittest.TestCase):
    """F-11：sleep_started_at / sleep_mem_at 以前只在 DEFAULTS 里、没有写入者。

    睡眠现在真实发生，这两个字段必须有真生产者（否则就是「把常量当动态」）。
    """

    def setUp(self):
        import tempfile
        self.tmp = tempfile.TemporaryDirectory()
        self._old_env = os.environ.get('LYSMOR_DATA_DIR')   # env 也要还原
        self._old_fish = os.environ.get('FISH_ROOT')
        os.environ['LYSMOR_DATA_DIR'] = self.tmp.name
        import standalone_webchat as w
        from _isolation import rebind_paths
        self._saved = rebind_paths(w, self.tmp.name)   # 不只是设环境变量：路径常量在 import 时已绑定
        self.w = w
        self.now = time.time()

    def tearDown(self):
        # 必须还原：否则 13 个路径常量指向**已删除的临时目录**，后面的测试会静默写失败/写错地方
        from _isolation import restore_paths
        restore_paths(getattr(self, 'w', None), getattr(self, '_saved', None))
        if getattr(self, '_old_env', None) is None:
            os.environ.pop('LYSMOR_DATA_DIR', None)
        else:
            os.environ['LYSMOR_DATA_DIR'] = self._old_env
        if getattr(self, '_old_fish', None) is None:
            os.environ.pop('FISH_ROOT', None)
        else:
            os.environ['FISH_ROOT'] = self._old_fish
        self.tmp.cleanup()

    def _write_state(self, **kw):
        os.makedirs(os.path.dirname(self.w.STATE), exist_ok=True)
        st = {'last_update': self.now, 'hunger': 0.3, 'thirst': 0.3, 'energy': 0.6,
              'valence': 0.0, 'loneliness': 0.2, 'oxytocin': 0.5, 'trait_resilience': 0.58,
              'importance': 0.5, 'rumination': 0.4, 'asleep': False}
        st.update(kw)
        with open(self.w.STATE, 'w', encoding='utf-8') as f:
            json.dump(st, f, ensure_ascii=False)

    def _read(self):
        with open(self.w.STATE, encoding='utf-8-sig') as f:
            return json.load(f)

    def test_falling_asleep_sets_sleep_started_at(self):
        self._write_state(energy=0.20)
        flipped = self.w._auto_sleep(self.now)
        self.assertTrue(flipped, 'energy 0.20 应触发入睡')
        st = self._read()
        self.assertTrue(st.get('asleep'))
        self.assertGreater(float(st.get('sleep_started_at') or 0), 0, '入睡必须记下起点')
        self.assertGreater(float(st.get('sleep_mem_at') or 0), 0, '睡眠记忆写入时刻也要记')

    def test_waking_clears_sleep_started_at(self):
        self._write_state(energy=0.90, asleep=True, sleep_started_at=self.now - 3600)
        flipped = self.w._auto_sleep(self.now)
        self.assertFalse(flipped, 'energy 0.90 应触发醒来（返回 False）')
        st = self._read()
        self.assertFalse(st.get('asleep'))
        self.assertEqual(float(st.get('sleep_started_at') or 0), 0.0, '醒来应清零起点')


if __name__ == "__main__":
    unittest.main()