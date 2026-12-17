# -*- coding: utf-8 -*-
"""本轮新增链路（D-01/D-02/D-03/F-03/D-06）的回归测试。

都走纯函数/临时目录，不碰真实 data/；每条断言对应一个曾经真实存在的断点。
"""
from __future__ import annotations

import json
import math
import os
import sqlite3
import sys
import tempfile
import time
import unittest


def _read_json(path):
    """读 JSON 文件（显式关闭；旧写法 json.load(open(...)) 会漏句柄）。"""
    with open(path, encoding="utf-8") as f:
        return json.load(f)
from pathlib import Path

LK = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

import life_tick as lt  # noqa: E402
import memory_consolidate as mc  # noqa: E402


T0 = 1_800_000_000.0


class SelfCareTests(unittest.TestCase):
    def test_eat_reduces_hunger_and_cooldown_is_per_kind(self):
        st = {"hunger": 1.0, "thirst": 1.0, "energy": 0.2, "last_update": T0}
        a = lt.apply_self_care(st, "eat", T0)
        self.assertAlmostEqual(a["hunger"], 0.45, places=3)
        self.assertIsNone(lt.apply_self_care(a, "eat", T0 + 60), "同动作冷却内必须拒绝")
        b = lt.apply_self_care(a, "drink", T0 + 60)
        self.assertIsNotNone(b, "不同动作不共享冷却槽")
        self.assertIsNone(lt.apply_self_care(b, "eat", T0 + 120), "交替动作不能绕过冷却")
        self.assertIsNotNone(lt.apply_self_care(b, "eat", T0 + 1900), "冷却结束后可再执行")

    def test_old_single_slot_format_still_respected(self):
        st = {"hunger": 1.0, "thirst": 1.0, "energy": 0.3,
              "last_self_care": {"at": T0, "kind": "eat"}}
        self.assertIsNone(lt.apply_self_care(st, "eat", T0 + 60))

    def test_dirty_state_is_sanitized(self):
        dirty = {"hunger": float("nan"), "thirst": -5, "energy": float("inf")}
        out = lt.apply_self_care(dirty, "eat", T0)
        for k in ("hunger", "thirst", "energy"):
            self.assertEqual(out[k], 0.0, k + " 必须被归一成有限合法值")

    def test_future_timestamp_is_fail_closed(self):
        st = {"hunger": 1.0, "thirst": 1.0, "energy": 0.3,
              "last_self_care": {"eat": T0 + 99999}}
        self.assertIsNone(lt.apply_self_care(st, "eat", T0), "未来时间戳视为刚做过，不能放行")


class EventTests(unittest.TestCase):
    BASE = {"hunger": 1.0, "thirst": 1.0, "energy": 0.5, "oxytocin": 0.3, "valence": 0.0}

    def test_fridge_meal_and_water_drink(self):
        out, n = lt.apply_events(self.BASE, [
            {"type": "fridge_meal", "why": "hungry"},
            {"type": "water_drink", "why": "thirsty"},
        ], T0)
        self.assertEqual(n, 2)
        self.assertAlmostEqual(out["hunger"], 0.5, places=3)
        self.assertAlmostEqual(out["thirst"], 0.6, places=3)

    def test_deltas_are_clamped_and_unknown_types_ignored(self):
        out, n = lt.apply_events(self.BASE, [
            {"type": "self_play", "oxytocin": 1.0, "valence": 0.9},
            {"type": "nonsense", "hunger": -0.4},
        ], T0)
        self.assertEqual(n, 1, "白名单外的事件类型不应用")
        self.assertEqual(out["oxytocin"], 1.0)
        self.assertEqual(out["valence"], 0.9)
        self.assertEqual(out["hunger"], 1.0, "未知类型不得改 hunger")


class LonelinessTests(unittest.TestCase):
    def test_loneliness_grows_with_silence_and_crosses_threshold_around_10h(self):
        base = {"hunger": 0.2, "thirst": 0.2, "energy": 0.8, "valence": 0.0}
        for hours, low, high in ((0, 0.10, 0.20), (10, 0.50, 0.60), (20, 0.90, 1.0)):
            st = dict(base, last_user_at=T0 - hours * 3600, last_update=T0 - 60)
            out = lt.integrate(st, T0)
            self.assertGreaterEqual(out["loneliness"], low, "h=%d" % hours)
            self.assertLessEqual(out["loneliness"], high, "h=%d" % hours)

    def test_relief_after_contact_is_gradual_not_instant(self):
        st = {"hunger": 0.2, "thirst": 0.2, "energy": 0.8, "valence": 0.0,
              "last_user_at": T0 - 1, "last_update": T0 - 1, "loneliness": 0.63}
        out = lt.integrate(st, T0)
        self.assertGreater(out["loneliness"], 0.5, "接触后不应 90 秒内砸到基线")
        self.assertLess(out["loneliness"], 0.63)

    def test_restart_cannot_reset_loneliness(self):
        st = {"hunger": 0.2, "thirst": 0.2, "energy": 0.8, "valence": 0.0,
              "last_user_at": T0 - 12 * 3600, "last_update": T0 - 60}
        out = lt.integrate(st, T0)
        self.assertAlmostEqual(out["loneliness"], 0.63, places=2)


class ValenceSignTests(unittest.TestCase):
    def test_negative_valence_survives_integration(self):
        st = {"hunger": 0.2, "thirst": 0.2, "energy": 0.8, "valence": -0.6,
              "last_user_at": T0 - 1, "last_update": T0 - 1800}
        out = lt.integrate(st, T0)
        self.assertLess(out["valence"], 0.0, "负价态不能被钳成 0")
        self.assertGreater(out["valence"], -0.6, "仍应按半衰期衰减")


class MemoryConsolidateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        for sub in ("livingmemory", "video", "state"):
            os.makedirs(os.path.join(self.root, sub), exist_ok=True)
        self.db = os.path.join(self.root, "livingmemory", "livingmemory.db")
        con = sqlite3.connect(self.db)
        con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)")
        con.commit()
        con.close()
        self.queue = os.path.join(self.root, "video", "pending_memories.json")
        with open(self.queue, "w", encoding="utf-8") as f:
            json.dump([{"time": T0, "importances": 0.6,
                        "messages": [{"role": "user", "content": "在看海"},
                                     {"role": "assistant", "content": "记得"}],
                        "source": "companion"}], f, ensure_ascii=False)

    def tearDown(self):
        self.tmp.cleanup()

    def _count(self):
        con = sqlite3.connect(self.db)
        n = con.execute("SELECT COUNT(*) FROM documents").fetchone()[0]
        con.close()
        return n

    def test_queue_to_documents_is_idempotent_and_clears(self):
        r1 = mc.consume_all(self.root)
        self.assertEqual(r1["video"]["written"], 1, r1)
        self.assertEqual(self._count(), 1)
        self.assertEqual(_read_json(self.queue), [], "队列消费后应清空")
        r2 = mc.consume_all(self.root)
        self.assertEqual(r2["video"]["written"], 0)
        self.assertEqual(self._count(), 1, "幂等：不得重复写")

    def test_failed_insert_keeps_queue(self):
        bad_db = os.path.join(self.root, "livingmemory", "nope-dir", "x.db")
        r = mc.consume_video_queue(self.queue, bad_db)
        self.assertFalse(r["ok"])
        self.assertEqual(r["left"], 1, "写库失败必须保留队列（不丢）")
        self.assertEqual(len(_read_json(self.queue)), 1)

    def test_dsh_turns_cursor_prevents_duplicates(self):
        turns = os.path.join(self.root, "state", "dsh_turns.jsonl")
        with open(turns, "w", encoding="utf-8") as f:
            f.write(json.dumps({"at": T0, "user": "你是谁", "assistant": "小满"}, ensure_ascii=False) + "\n")
        r1 = mc.consume_all(self.root)
        self.assertEqual(r1["dsh"]["written"], 1, r1)
        r2 = mc.consume_all(self.root)
        self.assertEqual(r2["dsh"]["written"], 0, "游标没推进会重复写")
        self.assertEqual(r2["video"]["written"], 0)
        self.assertEqual(self._count(), 2, "1 条 video + 1 条 dsh，第二轮不得新增")

    def test_failure_does_not_advance_dsh_cursor(self):
        """蓝军指出：旧实现 finally 无条件推游标，异常时会把未提交的行当已处理→永久丢记忆。"""
        turns = os.path.join(self.root, "state", "dsh_turns.jsonl")
        with open(turns, "w", encoding="utf-8") as f:
            f.write(json.dumps({"at": T0, "user": "第一句", "assistant": "答一"}, ensure_ascii=False) + "\n")
        cursor = os.path.join(self.root, "state", "dsh_turns_cursor.json")
        # 把 documents 表删掉，制造真实的写库失败（不是 doc_id 重复）
        con = sqlite3.connect(self.db)
        con.execute("DROP TABLE documents")
        con.commit()
        con.close()
        r = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertFalse(r["ok"], r)
        self.assertFalse(os.path.exists(cursor), "失败时不得写游标（否则重试会跳过这些行）")
        # 恢复表后重试：应真的写进去（证明没有丢）
        con = sqlite3.connect(self.db)
        con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)")
        con.commit()
        con.close()
        r2 = mc.consume_dsh_turns(turns, cursor, self.db)
        self.assertTrue(r2["ok"], r2)
        self.assertEqual(r2["written"], 1, r2)
        self.assertTrue(os.path.exists(cursor))


class MemoryCorrectTests(unittest.TestCase):
    """D-12：「纠正记忆」以前指向不存在的 CLI → 必挂。这里验证工具语义。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        os.makedirs(os.path.join(self.root, "livingmemory"), exist_ok=True)
        self.db = os.path.join(self.root, "livingmemory", "livingmemory.db")
        con = sqlite3.connect(self.db)
        con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)")
        con.execute("INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)",
                    ("old-1", "我们刚才在看海", json.dumps({"source": "video_dialog", "status": "active"}), "2026-12-16 07:00:00"))
        con.commit()
        con.close()
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "tools"))
        import memory_correct as mc2
        self.mc = mc2
        self.mc.DB = self.db

    def tearDown(self):
        self.tmp.cleanup()

    def test_find_and_apply_archives_old_and_adds_new(self):
        items = self.mc.find("看海")
        self.assertEqual(len(items), 1, items)
        rid = items[0]["id"]
        res = self.mc.apply_fix(rid, "我们那天在看海，你记得", "视频里纠正")
        self.assertTrue(res["ok"], res)
        con = sqlite3.connect(self.db)
        old = con.execute("select json_extract(metadata,'$.status'), json_extract(metadata,'$.archived_reason') from documents where id=?", (rid,)).fetchone()
        new = con.execute("select doc_id, text, json_extract(metadata,'$.replaces') from documents where doc_id=?", (res["new_id"],)).fetchone()
        con.close()
        self.assertEqual(old, ("archived", "memory_correct"), "旧记忆必须归档而不是删除（留底）")
        self.assertIsNotNone(new)
        self.assertEqual(new[1], "我们那天在看海，你记得")
        self.assertEqual(new[2], "old-1", "新记忆要记下它替换了谁")
        left = self.mc.find("看海")
        self.assertEqual(len(left), 1, left)
        self.assertNotEqual(left[0]["id"], rid, "归档的旧条不得再出现（只留新的）")
        self.assertIn("我们那天在看海", left[0]["text"])

    def test_apply_rejects_empty_text_and_missing_id(self):
        self.assertFalse(self.mc.apply_fix(1, "  ")["ok"])
        self.assertFalse(self.mc.apply_fix(99999, "x")["ok"])

    def test_video_path_points_to_existing_tool(self):
        src = (Path(__file__).resolve().parents[1] / "code" / "video" / "server.py").read_text(encoding="utf-8")
        self.assertIn('"runtime", "fish_runtime", "tools", "memory_correct.py"', src,
                      "video 的 MEMFIX_TOOL 必须指向真实存在的单一实现")
        tool = Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "tools" / "memory_correct.py"
        self.assertTrue(tool.exists(), "工具文件必须存在：%s" % tool)


class LifeEventMemoryTests(unittest.TestCase):
    """生活事件→记忆（D-22 补）：吃/喝/睡写低权重记忆，窗口内去重，带 create_time。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        os.makedirs(os.path.join(self.root, "livingmemory"), exist_ok=True)
        os.makedirs(os.path.join(self.root, "logs"), exist_ok=True)
        self.db = os.path.join(self.root, "livingmemory", "livingmemory.db")
        con = sqlite3.connect(self.db)
        con.execute("CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)")
        con.commit(); con.close()
        from _isolation import isolated_webchat
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"))
        self._cm = isolated_webchat(self.root, fish_root=str(Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime"))
        self.w = self._cm.__enter__()

    def tearDown(self):
        self._cm.__exit__(None, None, None)
        self.tmp.cleanup()

    def test_food_is_deduped_within_window_and_recorded_after(self):
        now = time.time()
        self.assertTrue(self.w._remember_life_event("food", now=now))
        self.assertFalse(self.w._remember_life_event("food", now=now + 60), "2 小时窗口内不得重复写")
        self.assertTrue(self.w._remember_life_event("food", now=now + 7300), "过了窗口再吃应再记一条")
        con = sqlite3.connect(self.db)
        rows = con.execute("select text, metadata from documents order by id").fetchall()
        con.close()
        self.assertEqual(len(rows), 2, rows)
        md = json.loads(rows[0][1])
        self.assertEqual(md["source"], "food")
        self.assertAlmostEqual(md["create_time"], now, places=3)
        self.assertEqual(md["status"], "active")

    def test_sleep_memory_has_text_and_low_importance(self):
        self.assertTrue(self.w._remember_life_event("sleep", "我睡着了", now=time.time(), importance=0.35))
        con = sqlite3.connect(self.db)
        text, md = con.execute("select text, metadata from documents").fetchone()
        con.close()
        self.assertEqual(text, "我睡着了")
        d = json.loads(md)
        self.assertEqual(d["source"], "sleep")
        self.assertTrue(0 < d["importance"] <= 0.4)


class ImportanceRuminationTests(unittest.TestCase):
    """F-04：importance/rumination 必须由内核维护，否则半衰期乘法修正是空转。"""

    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "runtime" / "fish_runtime" / "lifekernel"))
        import life_tick
        self.lt = life_tick
        self.now = time.time()

    def _state(self, **kw):
        st = {"last_update": self.now, "trait_resilience": 0.58, "importance": 0.3,
              "rumination": 0.2, "hunger": 0.3, "thirst": 0.3, "energy": 0.6,
              "loneliness": 0.2, "asleep": False, "sadness": 0.5, "valence": 0.0}
        st.update(kw)
        return st

    def test_integrate_decays_importance_by_six_hour_half_life(self):
        out = self.lt.integrate(self._state(importance=0.8), self.now + 6 * 3600)
        self.assertAlmostEqual(out["importance"], 0.4, places=3)
        out2 = self.lt.integrate(self._state(importance=0.8), self.now + 12 * 3600)
        self.assertAlmostEqual(out2["importance"], 0.2, places=3)

    def test_rumination_decays_on_research_constant(self):
        # research-c §3.1.4: r_decay = exp(-t/10800)
        out = self.lt.integrate(self._state(rumination=0.6, loneliness=0.1), self.now + 3 * 3600)
        self.assertAlmostEqual(out["rumination"], 0.6 * math.exp(-1.0), places=3)

    def test_rumination_grows_only_when_awake_and_lonely(self):
        lonely = self.lt.integrate(self._state(rumination=0.3, loneliness=0.5), self.now + 3600)
        quiet = self.lt.integrate(self._state(rumination=0.3, loneliness=0.1), self.now + 3600)
        asleep = self.lt.integrate(self._state(rumination=0.3, loneliness=0.5, asleep=True), self.now + 3600)
        self.assertGreater(lonely["rumination"], quiet["rumination"])
        self.assertAlmostEqual(asleep["rumination"], quiet["rumination"], places=6, msg="睡着时不该增长")

    def test_big_event_raises_importance_and_negative_raises_rumination(self):
        st = self._state(importance=0.1, rumination=0.1)
        out, n = self.lt.apply_events(st, [{"type": "fridge_meal", "valence": -0.35}], now=self.now)
        self.assertEqual(n, 1)
        self.assertAlmostEqual(out["importance"], 1.0, places=3)
        self.assertAlmostEqual(out["rumination"], 1.0, places=3)

    def test_positive_event_does_not_raise_rumination(self):
        st = self._state(importance=0.1, rumination=0.1)
        out, _ = self.lt.apply_events(st, [{"type": "self_play", "valence": 0.1, "oxytocin": 0.02}], now=self.now)
        self.assertGreater(out["importance"], 0.1)
        self.assertAlmostEqual(out["rumination"], 0.1, places=6, msg="正向事件不该拉起反刍")

    def test_big_event_emotion_lasts_longer_than_small_one(self):
        """研究的目的：同样 1 小时，「大事」剩下的情绪应显著多于「小事」。"""
        big = self.lt.integrate(self._state(sadness=0.8, importance=0.95, rumination=0.8), self.now + 3600)
        small = self.lt.integrate(self._state(sadness=0.8, importance=0.05, rumination=0.05), self.now + 3600)
        self.assertGreater(big["sadness"], small["sadness"] * 1.5,
                           "大事情必须气更久：%r vs %r" % (big["sadness"], small["sadness"]))




class ProactiveFeedbackWiringTests(unittest.TestCase):
    """蓝军抓到的「半接线」：outcome_tracker 写的 proactive_feedback 事件没有增量键，
    apply_events 一律 applied=0 —— 「被回了」的正向反馈从来没进过她的状态。"""

    def setUp(self):
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime' / 'fish_runtime' / 'lifekernel'))
        import life_tick
        self.lt = life_tick
        self.now = time.time()
        self.base = {'last_update': self.now, 'oxytocin': 0.5, 'cortisol': 0.3, 'valence': 0.0,
                     'hunger': 0.3, 'thirst': 0.3, 'energy': 0.6, 'loneliness': 0.2,
                     'trait_resilience': 0.58, 'importance': 0.5, 'rumination': 0.4}

    def test_replied_gives_positive_bump(self):
        out, n = self.lt.apply_events(self.base, [{'type': 'proactive_feedback', 'status': 'replied', 't': self.now}], now=self.now)
        self.assertEqual(n, 1, '被回的事件必须真的被应用（以前 applied=0）')
        self.assertGreater(out['oxytocin'], self.base['oxytocin'])
        self.assertLess(out['cortisol'], self.base['cortisol'])

    def test_ignored_changes_nothing_emotional(self):
        out, n = self.lt.apply_events(self.base, [{'type': 'proactive_feedback', 'status': 'ignored', 't': self.now}], now=self.now)
        self.assertEqual(n, 0, '被忽略不该改任何情绪（F-16）')
        self.assertEqual(out['oxytocin'], self.base['oxytocin'])
        self.assertEqual(out['cortisol'], self.base['cortisol'])


if __name__ == "__main__":
    unittest.main()
