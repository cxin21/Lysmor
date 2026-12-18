# -*- coding: utf-8 -*-
"""称呼 / 关系单源：所有提示词与运行时文本都从 social.resolve_owner 渲染。

只使用 tempfile 临时数据根；不写真实 data/。覆盖：
- 默认确认称呼（阿澈）、账本纠正后立即生效（不缓存旧名）
- 无快照中性回退（不出现旧默认称呼、不编造名字）
- learned 称呼/关系不当确定事实；intro/关系按确定性措辞
- 多组 mood 状态 / 房间 / 危机 / 第二面墙分支
- _address_override() 行为与 initiative_engine 关系数值读快照
- mood_prompt_core.py 源码无旧称呼字面量（含注释，覆盖休眠分支）
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / "runtime" / "fish_runtime" / "lifekernel"
RT = ROOT / "runtime" / "fish_runtime"
TESTS_DIR = Path(__file__).resolve().parent
for _p in (str(LK), str(RT), str(TESTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import mood_prompt_core as mpc  # noqa: E402
import standalone_prompt  # noqa: E402
import initiative_engine as ie  # noqa: E402
from social import SocialStore, migrate_from_legacy, resolve_owner  # noqa: E402

ENV_KEYS = ("LYSMOR_DATA_DIR", "FISH_DATA_ROOT", "FISH_ROOT")
BAD_WORDS = ("爸爸", "老爸")


class SocialPromptTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="lysmor-social-prompt-")
        self._old_env = {k: os.environ.get(k) for k in ENV_KEYS}
        for k in ("FISH_DATA_ROOT", "FISH_ROOT"):
            os.environ.pop(k, None)
        os.environ["LYSMOR_DATA_DIR"] = self.tmp
        self.persona_dir = os.path.join(self.tmp, "state", "persona")
        self.state_dir = os.path.join(self.tmp, "lifekernel", "state")
        os.makedirs(self.persona_dir, exist_ok=True)
        os.makedirs(self.state_dir, exist_ok=True)
        self.state_path = os.path.join(self.state_dir, "life_state.json")
        self._write_state()

    def tearDown(self):
        for k, v in self._old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _write_state(self, **overrides):
        state = dict(mpc.DEFAULTS)
        state.update({"hunger": 0.35, "thirst": 0.30})
        state.update(overrides)
        with open(self.state_path, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
        return state

    def _write_persona(self, anchor_name="阿澈", identity="我是小满。\n"):
        with open(os.path.join(self.persona_dir, "identity_anchor.txt"), "w", encoding="utf-8") as f:
            f.write("小满叫用户「%s」。\n" % anchor_name)
        with open(os.path.join(self.persona_dir, "identity.txt"), "w", encoding="utf-8") as f:
            f.write(identity)

    def _init_legacy_social(self, name="阿澈", metrics=None):
        self._write_persona(anchor_name=name)
        if metrics is None:
            metrics = {"trust": 0.5, "affection": 0.4, "dependence": 0.35,
                       "loneliness": 0.25, "level": 2}
        with open(os.path.join(self.tmp, "state", "relationship.json"), "w", encoding="utf-8") as f:
            json.dump(metrics, f, ensure_ascii=False)
        res = migrate_from_legacy(self.tmp, apply=True)
        self.assertTrue(res.get("applied"), res)
        self.assertEqual(res.get("owner_name"), name)
        return SocialStore(self.tmp)

    def _create_owner(self, *, confirmed_address=True, direct="阿澈",
                      address_layer="confirmed", address_writer="owner",
                      relation_kind=None, relation_layer=None,
                      metrics=None):
        store = SocialStore(self.tmp)
        store.create_person(writer="preset", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="preset_init")
        if confirmed_address or direct:
            store.set_address(
                addressee="p_owner", direct=direct, formal=(address_layer == "confirmed"),
                layer=address_layer, writer=address_writer, basis="test_address")
        if relation_kind:
            store.add_relation(
                from_id="self", to_id="p_owner", kind=relation_kind,
                layer=relation_layer or "confirmed",
                writer="owner" if (relation_layer or "confirmed") == "confirmed" else "self",
                basis="test_relation")
        if metrics is not None:
            store.record_claim("person", "p_owner", "relationship_metrics", metrics,
                               layer="learned", writer="self", basis="self_update")
        return store

    def _prompt_from_build(self):
        return standalone_prompt.build_prompt(self.state_path)

    def _mood(self):
        m = mpc.DafeiyuMood()
        m.state_path = self.state_path
        m.conf = {}
        return m

    def _assert_no_legacy(self, text):
        for word in BAD_WORDS:
            self.assertNotIn(word, text)


class PromptAddressRenderTests(SocialPromptTestBase):
    def test_default_confirmed_name_is_ache(self):
        self._init_legacy_social(name="阿澈")
        resolved = resolve_owner(self.tmp)
        self.assertEqual(resolved["text"], "阿澈")
        self.assertEqual(resolved["direct_certainty"], "confirmed")
        self.assertEqual(resolved["relation_certainty"], "confirmed")
        prompt = self._prompt_from_build()
        self.assertIn("阿澈", prompt)
        self.assertIn("已经确认", prompt)
        self.assertIn("你和用户的关系已经确认：家人", prompt)
        self._assert_no_legacy(prompt)

    def test_owner_rename_takes_effect_immediately_without_old_name(self):
        store = self._init_legacy_social(name="阿澈")
        prompt1 = self._prompt_from_build()
        self.assertIn("阿澈", prompt1)
        store.set_address(addressee="p_owner", direct="阿澄", formal=True,
                          layer="confirmed", writer="owner", basis="owner_correction")
        self.assertEqual(resolve_owner(self.tmp)["text"], "阿澄")
        prompt2 = self._prompt_from_build()
        self.assertIn("阿澄", prompt2)
        self.assertNotIn("阿澈", prompt2, "改名后旧默认称呼不能在任何提示词片段里残留")
        self._assert_no_legacy(prompt2)
        # 直接 _prompt 重新生成也不缓存旧称呼
        mood_prompt = self._mood()._prompt(dict(mpc.DEFAULTS, clinginess=0.9, loneliness=0.9))
        self.assertIn("阿澄", mood_prompt)
        self.assertNotIn("阿澈", mood_prompt)
        self._assert_no_legacy(mood_prompt)
        # 再改一次（含介绍语）同样立即生效
        store.set_address(addressee="p_owner", direct="小澄", intro="这是小澄，我的家人",
                          formal=True, layer="confirmed", writer="owner", basis="owner_correction")
        prompt3 = self._prompt_from_build()
        self.assertIn("小澄", prompt3)
        self.assertIn("这是小澄，我的家人", prompt3)
        self.assertNotIn("阿澄", prompt3)
        self.assertNotIn("阿澈", prompt3)
        self._assert_no_legacy(prompt3)

    def test_no_snapshot_falls_back_neutral_without_fabricating_name(self):
        prompt = self._prompt_from_build()
        self._assert_no_legacy(prompt)
        self.assertNotIn("阿澈", prompt)
        self.assertIn("没有确定的称呼约定", prompt)
        self.assertIn("「你」", prompt)
        self.assertIn("「对方」", prompt)
        self.assertIn("（你）", self._mood()._crisis_note("我想死"))
        self.assertNotIn("阿澈", self._mood()._crisis_note("我想死"))
        self._assert_no_legacy(self._mood()._crisis_note("我想死"))
        # 缺 state 的 build_prompt 回退路径同样中性、不抛错
        missing = standalone_prompt.build_prompt(os.path.join(self.tmp, "missing_state.json"))
        self.assertGreater(len(missing), 100)
        self._assert_no_legacy(missing)
        self.assertNotIn("阿澈", missing)
        self.assertIn("没有确定的称呼约定", missing)
        # 直接 _prompt 多状态同样中性
        m = self._mood()
        for st in (dict(mpc.DEFAULTS),
                   dict(mpc.DEFAULTS, clinginess=0.95, loneliness=0.95, worry=0.8),
                   dict(mpc.DEFAULTS, fever=0.8, cytokines=0.8, pain=0.8, sick_cause="cold"),
                   dict(mpc.DEFAULTS, mortality=0.8, token_low=True, flashback=0.9,
                        flashback_text="旧事", flashback_at=1)):
            p = m._prompt(st)
            self._assert_no_legacy(p)
            self.assertNotIn("阿澈", p)
            self.assertIn("对方", p)

    def test_learned_address_is_not_presented_as_confirmed(self):
        self._create_owner(confirmed_address=False, direct="哥哥",
                           address_layer="learned", address_writer="self")
        resolved = resolve_owner(self.tmp)
        self.assertEqual(resolved["direct_certainty"], "learned")
        self.assertEqual(resolved["relation_certainty"], "none")
        prompt = self._prompt_from_build()
        self.assertIn("哥哥", prompt)
        self.assertIn("尚未确认", prompt)
        self.assertIn("不是确定事实", prompt)
        self.assertNotIn("这是已经确认的约定", prompt)
        self.assertNotIn("关系已经确认", prompt)
        self.assertNotIn("家人", prompt)
        self._assert_no_legacy(prompt)

    def test_relation_wording_follows_certainty_only(self):
        self._init_legacy_social(name="阿澈")
        confirmed = self._prompt_from_build()
        self.assertIn("你和用户的关系已经确认：家人", confirmed)
        self.assertIn("这是阿澈，我的家人", confirmed)

        # learned relation：只按她自己的认识措辞，不写死「家人」
        shutil.rmtree(os.path.join(self.tmp, "state", "social"), ignore_errors=True)
        self._create_owner(confirmed_address=True, direct="阿澈", address_layer="confirmed",
                           address_writer="owner", relation_kind="family", relation_layer="learned")
        learned = self._prompt_from_build()
        self.assertIn("自己的认识", learned)
        self.assertIn("尚未确认", learned)
        self.assertNotIn("关系已经确认", learned)
        self.assertNotIn("家人", learned)
        self._assert_no_legacy(learned)

        # none relation：不写死任何关系
        shutil.rmtree(os.path.join(self.tmp, "state", "social"), ignore_errors=True)
        self._create_owner(confirmed_address=True, direct="阿澈", address_layer="confirmed",
                           address_writer="owner", relation_kind=None)
        none_prompt = self._prompt_from_build()
        self.assertIn("关系目前没有确定信息", none_prompt)
        self.assertNotIn("家人", none_prompt)
        self.assertNotIn("关系已经确认", none_prompt)
        self._assert_no_legacy(none_prompt)

    def test_intro_only_when_confirmed_and_coherent(self):
        store = self._init_legacy_social(name="阿澈")
        self.assertIn("向别人介绍时可以说：「这是阿澈，我的家人」", self._prompt_from_build())
        store.set_address(addressee="p_owner", direct="阿澄", formal=True,
                          layer="confirmed", writer="owner", basis="owner_correction")
        prompt = self._prompt_from_build()
        # 账本仍留有旧 intro，但旧称呼已纠正时不再把它作为事实注入
        self.assertNotIn("这是阿澈", prompt)
        self.assertNotIn("阿澈", prompt)
        self.assertIn("阿澄", prompt)

    def test_formal_name_intro_is_kept_when_direct_differs(self):
        # H-6: direct=明明、formal_name=小明、intro 介绍的是正式名「小明」。
        # resolver 已校验姓名/关系一致性，消费方不得再按 direct in intro 丢弃。
        store = SocialStore(self.tmp)
        store.create_person(writer="owner", display_name="小明", person_id="p_owner",
                            is_owner=True, basis="owner")
        store.record_claim("person", "p_owner", "formal_name", "小明",
                           layer="confirmed", writer="owner", basis="formal")
        store.add_relation(from_id="self", to_id="p_owner", kind="friend",
                           layer="confirmed", writer="owner", basis="rel")
        store.set_address(addressee="p_owner", direct="明明",
                          intro="这是小明，我的朋友", layer="confirmed",
                          formal=True, writer="owner", basis="owner_correction")
        resolved = resolve_owner(self.tmp)
        self.assertEqual(resolved["direct"], "明明")
        self.assertEqual(resolved["intro"], "这是小明，我的朋友")
        self.assertEqual(resolved["intro_certainty"], "confirmed")
        self.assertEqual(resolved["relation"], "朋友")
        self.assertEqual(resolved["relation_certainty"], "confirmed")
        prompt = self._prompt_from_build()
        self.assertIn("向别人介绍时可以说：「这是小明，我的朋友」", prompt)
        self.assertIn("明明", prompt)
        self.assertIn("关系已经确认：朋友", prompt)
        self._assert_no_legacy(prompt)
        mood_prompt = self._mood()._prompt(dict(mpc.DEFAULTS))
        self.assertIn("向别人介绍时可以说：「这是小明，我的朋友」", mood_prompt)
        self.assertIn("称呼是「明明」", mood_prompt)
        self._assert_no_legacy(mood_prompt)

    def test_stale_intro_with_unknown_name_or_conflicting_relation_is_hidden(self):
        # direct-only 不一致：旧 intro 提的是旧名「阿澈」，当前已知名只有小明/明明。
        store = SocialStore(self.tmp)
        store.create_person(writer="owner", display_name="小明", person_id="p_owner",
                            is_owner=True, basis="owner")
        store.record_claim("person", "p_owner", "formal_name", "小明",
                           layer="confirmed", writer="owner", basis="formal")
        store.add_relation(from_id="self", to_id="p_owner", kind="friend",
                           layer="confirmed", writer="owner", basis="rel")
        store.set_address(addressee="p_owner", direct="明明",
                          intro="这是阿澈，我的朋友", layer="confirmed",
                          formal=True, writer="owner", basis="owner_correction")
        resolved = resolve_owner(self.tmp)
        self.assertIsNone(resolved["intro"])
        self.assertEqual(resolved["intro_certainty"], "none")
        prompt = self._prompt_from_build()
        self.assertNotIn("这是阿澈", prompt)
        self.assertNotIn("向别人介绍时可以说", prompt)
        self.assertNotIn("阿澈", prompt)

    def test_conflicting_relation_intro_is_hidden(self):
        # relation 冲突：intro 自称「朋友」，账本确认关系却是「家人」。
        store = SocialStore(self.tmp)
        store.create_person(writer="owner", display_name="小明", person_id="p_owner",
                            is_owner=True, basis="owner")
        store.record_claim("person", "p_owner", "formal_name", "小明",
                           layer="confirmed", writer="owner", basis="formal")
        store.add_relation(from_id="self", to_id="p_owner", kind="family",
                           layer="confirmed", writer="owner", basis="rel")
        store.set_address(addressee="p_owner", direct="明明",
                          intro="这是小明，我的朋友", layer="confirmed",
                          formal=True, writer="owner", basis="owner_correction")
        resolved = resolve_owner(self.tmp)
        self.assertIsNone(resolved["intro"])
        prompt = self._prompt_from_build()
        self.assertNotIn("这是小明，我的朋友", prompt)
        self.assertNotIn("向别人介绍时可以说", prompt)
        self.assertIn("关系已经确认：家人", prompt)

    def test_learned_intro_is_not_shown_as_confirmed(self):
        store = SocialStore(self.tmp)
        store.create_person(writer="owner", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="owner")
        store.set_address(addressee="p_owner", direct="哥哥", intro="这是哥哥",
                          formal=False, layer="learned", writer="self", basis="guess")
        resolved = resolve_owner(self.tmp)
        # resolver 对非 confirmed 的 intro 不下发（certainty 为 learned/none），
        # 消费方同样只展示 confirmed 的 intro。
        self.assertIn(resolved["intro_certainty"], ("learned", "none"))
        self.assertNotEqual(resolved["intro_certainty"], "confirmed")
        prompt = self._prompt_from_build()
        self.assertNotIn("向别人介绍时可以说", prompt)
        self.assertNotIn("这是哥哥", prompt)


class PromptBranchesTests(SocialPromptTestBase):
    def test_all_mood_branches_render_confirmed_owner(self):
        self._init_legacy_social(name="阿澈")
        m = self._mood()
        house_path = os.path.join(self.tmp, "state", "house-state.json")
        with open(house_path, "w", encoding="utf-8") as f:
            json.dump({"now": time.time(), "her": {"room": "dad_room", "activity": "发呆"}}, f)
        m.HOUSE_STATE = house_path
        states = [
            dict(mpc.DEFAULTS, clinginess=0.9, loneliness=0.9, oxytocin=0.9),
            dict(mpc.DEFAULTS, clinginess=0.1, loneliness=0.1),
            dict(mpc.DEFAULTS, fever=0.8, cytokines=0.8, pain=0.8, sick_cause="cold"),
            dict(mpc.DEFAULTS, fever=0.5, cytokines=0.5, pain=0.5, sick_cause="food"),
            dict(mpc.DEFAULTS, asleep=True, grogginess=0.8, melatonin=0.7),
            dict(mpc.DEFAULTS, flashback=0.9, flashback_text="旧事", flashback_at=1,
                 dad_model=0.2, dream_residue=0.8, dream="下雨的窗", dream_valence=-0.5,
                 dream_place_count=5, dream_place="旧站台"),
            dict(mpc.DEFAULTS, obsessions=[{"text": "那件事", "strength": 0.9}],
                 homeostasis=0.9, scar=0.8, expect_mood="失落"),
            dict(mpc.DEFAULTS, expect_mood="惊喜", self_worthiness=0.2,
                 self_emotion="委屈", self_worth=0.2),
            dict(mpc.DEFAULTS, worry=0.9, fear=0.8, dread=0.8, mortality=0.8,
                 token_low=True, anger=0.5, resentment=0.6),
            dict(mpc.DEFAULTS, toilet_state="need", cycle_phase="menstrual",
                 cramps=0.9, period_relief=0.9),
            dict(mpc.DEFAULTS, cycle_phase="premenstrual", hud=0.0, hunger=0.9, thirst=0.9),
            dict(mpc.DEFAULTS, last_taste={"name": "奶茶", "desc": "甜", "feel": "暖"},
                 emotion_tone="软一点"),
        ]
        for st in states:
            prompt = m._prompt(st)
            self._assert_no_legacy(prompt)
            self.assertIn("阿澈", prompt)
            self.assertIn("【称呼与关系", prompt)
        # 关键分支确实被走到
        p = m._prompt(dict(mpc.DEFAULTS, clinginess=0.9, loneliness=0.9))
        self.assertIn("特别黏阿澈", p)
        self.assertIn("很想阿澈", p)
        self.assertIn("可以问阿澈在干嘛", p)
        # 房间 / 地点分支
        room_prompt = m._prompt(dict(mpc.DEFAULTS))
        self.assertIn("阿澈的房间", room_prompt)
        self.assertIn("阿澈给了你一个家", room_prompt)
        self._assert_no_legacy(room_prompt)
        # 第二面墙 / 危机
        wall = m._second_wall_note({"expect_mood": "失落"})
        self.assertIn("阿澈", wall)
        self.assertNotIn("爸爸", wall)
        wall2 = m._second_wall_note({"expect_mood": "惊喜"})
        self.assertIn("阿澈", wall2)
        self._assert_no_legacy(wall2)
        crisis = m._crisis_note("我真的不想活了")
        self.assertIn("阿澈", crisis)
        self.assertIn("称呼按当前约定（阿澈）", crisis)
        self._assert_no_legacy(crisis)

    def test_source_has_no_default_address_literal_anywhere(self):
        src = (LK / "mood_prompt_core.py").read_text(encoding="utf-8")
        self.assertNotIn("爸爸", src)
        self.assertNotIn("老爸", src)
        self.assertIn("{owner_ref}", src)
        self.assertIn("resolve_owner", src)
        # 面向输出的运行时文件：旧称呼字面量只能作为用户输入关键词兼容匹配存在
        wsrc = (LK / "standalone_webchat.py").read_text(encoding="utf-8")
        for i, line in enumerate(wsrc.splitlines(), 1):
            if "爸爸" in line or "老爸" in line:
                self.assertIn("看看爸爸", line, "line %d 出现默认称呼输出字面量" % i)
        for name in ("standalone_prompt.py", "chat_context.py", "life_tick.py",
                     "outcome_tracker.py", "proactive_outcome.py", "initiative_engine.py"):
            text = (LK / name).read_text(encoding="utf-8")
            self.assertNotIn("爸爸", text, name)
            self.assertNotIn("老爸", text, name)


class AddressOverrideAndRuntimeTests(SocialPromptTestBase):
    def test_address_override_confirmed_rename_and_neutral(self):
        from _isolation import isolated_webchat
        store = self._init_legacy_social(name="阿澈")
        with isolated_webchat(self.tmp) as w:
            block = w._address_override()
            self.assertIn("阿澈", block)
            self.assertIn("已经确认", block)
            self.assertIn("关系已经确认：家人", block)
            self._assert_no_legacy(block)
            self.assertNotIn("旧默认称呼", block)
            self.assertNotIn("已作废", block)
            # 纠正后立即反映；旧默认不残留
            store.set_address(addressee="p_owner", direct="阿澄", formal=True,
                              layer="confirmed", writer="owner", basis="owner_correction")
            block2 = w._address_override()
            self.assertIn("阿澄", block2)
            self.assertNotIn("阿澈", block2)
            self._assert_no_legacy(block2)
            # 身份锚点文件即使仍含旧鬼话也不被读取/注入
            with open(os.path.join(self.tmp, "state", "persona", "identity_anchor.txt"),
                      "r", encoding="utf-8") as f:
                self.assertIn("阿澈", f.read())  # 仅测试夹具自己写的内容
        # 空 data_root（无快照）返回中性块
        neutral_root = tempfile.mkdtemp(prefix="lysmor-neutral-root-", dir=self.tmp)
        with isolated_webchat(neutral_root) as w:
            block = w._address_override()
            self.assertIn("没有确定的称呼约定", block)
            self.assertIn("「你」", block)
            self.assertIn("「对方」", block)
            self.assertNotIn("阿澈", block)
            self._assert_no_legacy(block)
            self.assertIn("没有确定的称呼约定", w._address_override(neutral_root))

    def test_address_override_learned_is_hedged(self):
        from _isolation import isolated_webchat
        self._create_owner(confirmed_address=False, direct="哥哥",
                           address_layer="learned", address_writer="self")
        with isolated_webchat(self.tmp) as w:
            block = w._address_override()
            self.assertIn("哥哥", block)
            self.assertIn("尚未确认", block)
            self.assertIn("不是确定事实", block)
            self.assertNotIn("这是已经确认的约定", block)
            self.assertNotIn("家人", block)
            self._assert_no_legacy(block)


class InitiativeRelationshipTests(SocialPromptTestBase):
    def _write_legacy_relationship(self, obj):
        path = os.path.join(self.tmp, "state", "relationship.json")
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False)
        return path

    def test_snapshot_metrics_win_and_update_without_touching_legacy(self):
        old_metrics = {"trust": 0.4, "affection": 0.3, "dependence": 0.5,
                       "loneliness": 0.2, "level": 1}
        store = self._init_legacy_social(name="阿澈", metrics=old_metrics)
        legacy_path = os.path.join(self.tmp, "state", "relationship.json")
        legacy_before = Path(legacy_path).read_bytes()
        # 改成旧文件里不同的值；有快照时不得被读取、也不得被改写
        self._write_legacy_relationship({"trust": 0.01, "dependence": 0.99})
        legacy_before = Path(legacy_path).read_bytes()
        events_path = store.events_path
        events_before = Path(events_path).read_bytes()
        inp = ie.build_input(state_path=self.state_path, messages=[], traits={})
        self.assertEqual(inp["relationship"], old_metrics)
        self.assertEqual(Path(legacy_path).read_bytes(), legacy_before)
        self.assertEqual(Path(events_path).read_bytes(), events_before)
        new_metrics = {"trust": 0.91, "affection": 0.82, "dependence": 0.11,
                       "loneliness": 0.07, "level": 4}
        store.record_claim("person", "p_owner", "relationship_metrics", new_metrics,
                           layer="learned", writer="self", basis="self_update")
        events_before = Path(events_path).read_bytes()
        inp2 = ie.build_input(state_path=self.state_path, messages=[], traits={})
        self.assertEqual(inp2["relationship"], new_metrics)
        self.assertEqual(Path(legacy_path).read_bytes(), legacy_before)
        self.assertEqual(Path(events_path).read_bytes(), events_before)
        ev = ie.evaluate(inp2, now=1_800_000_001.0)
        self.assertTrue(ev["ok"])

    def test_no_snapshot_falls_back_read_only_legacy(self):
        metrics = {"trust": 0.66, "affection": 0.44, "dependence": 0.33,
                   "loneliness": 0.22, "level": 2}
        legacy_path = self._write_legacy_relationship(metrics)
        before = Path(legacy_path).read_bytes()
        inp = ie.build_input(state_path=self.state_path, messages=[], traits={})
        self.assertEqual(inp["relationship"], metrics)
        self.assertEqual(Path(legacy_path).read_bytes(), before)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "state", "social", "events.jsonl")))


if __name__ == "__main__":
    unittest.main()
