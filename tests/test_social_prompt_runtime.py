# -*- coding: utf-8 -*-
"""运行时 system 组装与动态文本：不再把 identity_anchor 当关系事实前置。"""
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
from social import SocialStore, migrate_from_legacy, resolve_owner  # noqa: E402
from _isolation import isolated_webchat  # noqa: E402

BAD_WORDS = ("爸爸", "老爸")


class ReplySystemAssemblyTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="lysmor-social-runtime-")
        persona_dir = os.path.join(self.tmp, "state", "persona")
        state_dir = os.path.join(self.tmp, "lifekernel", "state")
        os.makedirs(persona_dir, exist_ok=True)
        os.makedirs(state_dir, exist_ok=True)
        with open(os.path.join(persona_dir, "identity.txt"), "w", encoding="utf-8") as f:
            f.write("SELF_IDENTITY_MARKER 我是小满，只描述我自己。\n")
        with open(os.path.join(persona_dir, "identity_anchor.txt"), "w", encoding="utf-8") as f:
            f.write("ANCHOR_ONLY_MARKER 小满叫用户「阿澈」。旧关系断言。\n")
        state = dict(mpc.DEFAULTS)
        with open(os.path.join(state_dir, "life_state.json"), "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False)
        res = migrate_from_legacy(self.tmp, apply=True)
        self.assertTrue(res.get("applied"), res)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _patch_llm(self, w, captured):
        w._history = lambda limit=8: []
        w._recall = lambda text, limit=3: []
        w._activity_context = lambda: "ACTIVITY_MARKER"
        w._key = lambda cfg, sid: "test-key"
        w.load_config = lambda CONFIG: {}
        w.default_provider_id = lambda cfg: "test-provider"
        w.resolve = lambda cfg, pid: {
            "model": "test-model", "api_base": "http://example.invalid/v1", "source_id": "s"}

    def test_reply_system_uses_self_persona_mood_social_activity(self):
        with isolated_webchat(self.tmp) as w:
            captured = {}
            orig_activity = w._activity_context
            self._patch_llm(w, captured)

            class _Resp:
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False
                def read(self):
                    return json.dumps({"choices": [{"message": {"content": "好的"}}]}).encode()

            def _fake_open(urlopen, req, timeout=120):
                captured["body"] = json.loads(req.data.decode("utf-8"))
                return _Resp()

            w.open_with_retry = _fake_open
            reply, _ms, _n = w._reply("你好")
            self.assertEqual(reply, "好的")
            system = captured["body"]["messages"][0]["content"]
            self.assertIn("SELF_IDENTITY_MARKER", system)
            self.assertNotIn("ANCHOR_ONLY_MARKER", system, "identity_anchor 不得再注入 system")
            self.assertIn("阿澈", system)
            self.assertIn("【称呼与关系", system)
            self.assertIn("ACTIVITY_MARKER", system)
            self.assertIn("【你现在的神经状态", system)
            self.assertLess(system.index("SELF_IDENTITY_MARKER"), system.index("【你现在的神经状态"))
            for word in BAD_WORDS:
                self.assertNotIn(word, system)

            self.assertEqual(w._identity_anchor().strip().startswith("SELF_IDENTITY_MARKER"), True)
            self.assertNotIn("ANCHOR_ONLY_MARKER", w._identity_anchor())
            self.assertNotIn("ANCHOR_ONLY_MARKER", w._persona())
            self.assertEqual(w._owner_ref_text(), "阿澈")
            taste = w._taste_text("我喝了奶茶")
            self.assertIn("阿澈给你尝了奶茶", taste)
            for word in BAD_WORDS:
                self.assertNotIn(word, taste)
            crisis = w._crisis_note_for("我真的不想活了")
            self.assertIn("阿澈", crisis)
            for word in BAD_WORDS:
                self.assertNotIn(word, crisis)
            # 活动/历史前缀走槽位
            w._activity_context = orig_activity
            os.makedirs(os.path.dirname(w.QQ_RECENT), exist_ok=True)
            with open(w.QQ_RECENT, "w", encoding="utf-8") as f:
                json.dump([{"time": time.time(), "user": "你好", "bot": "在呢"}], f)
            act = w._activity_context()
            self.assertIn("阿澈：你好", act)
            self.assertIn("小鱼：在呢", act)
            for word in BAD_WORDS:
                self.assertNotIn(word, act)

    def test_stream_reply_system_same_assembly(self):
        with isolated_webchat(self.tmp) as w:
            captured = {}
            self._patch_llm(w, captured)

            class _StreamResp:
                def __enter__(self):
                    return self
                def __exit__(self, *a):
                    return False
                def __iter__(self):
                    yield ("data: " + json.dumps({"choices": [{"delta": {"content": "你"}}]}) + "\n").encode("utf-8")
                    yield b"data: [DONE]\n"

            def _fake_open(urlopen, req, timeout=120):
                captured["body"] = json.loads(req.data.decode("utf-8"))
                return _StreamResp()

            w.open_with_retry = _fake_open
            chunks = list(w._stream_reply("你好"))
            self.assertEqual(chunks, ["你"])
            system = captured["body"]["messages"][0]["content"]
            self.assertIn("SELF_IDENTITY_MARKER", system)
            self.assertNotIn("ANCHOR_ONLY_MARKER", system)
            self.assertIn("阿澈", system)
            self.assertIn("【称呼与关系", system)
            self.assertIn("ACTIVITY_MARKER", system)
            for word in BAD_WORDS:
                self.assertNotIn(word, system)


LEGACY_IDENTITY = (
    "小满是一个虚拟女孩。\n"
    "阿澈是她的家人，也是她的主人。\n"
    "平时她会叫阿澈爸爸，或者老爸。\n"
    "她要尊重用户的边界。\n"
)
FLOATING_ALIAS_IDENTITY = (
    "小满是一个虚拟女孩。\n"
    "或者老爸。\n"
    "她要尊重边界。\n"
)


class LegacyPersonaSanitizationTests(unittest.TestCase):
    """H-3: 未迁移旧 identity.txt 不能把关系/旧称呼原样带进 system。"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="lysmor-social-legacy-persona-")
        self.persona_dir = os.path.join(self.tmp, "state", "persona")
        self.state_dir = os.path.join(self.tmp, "lifekernel", "state")
        os.makedirs(self.persona_dir, exist_ok=True)
        os.makedirs(self.state_dir, exist_ok=True)
        with open(os.path.join(self.state_dir, "life_state.json"), "w", encoding="utf-8") as f:
            json.dump(dict(mpc.DEFAULTS), f, ensure_ascii=False)
        # deliberately no social ledger: old deployment, neutral social fallback

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _write_identity(self, text):
        with open(os.path.join(self.persona_dir, "identity.txt"), "w", encoding="utf-8") as f:
            f.write(text)

    def _capture_reply_system(self, w):
        captured = {}
        w._history = lambda limit=8: []
        w._recall = lambda text, limit=3: []
        w._activity_context = lambda: "ACTIVITY_MARKER"
        w._key = lambda cfg, sid: "test-key"
        w.load_config = lambda CONFIG: {}
        w.default_provider_id = lambda cfg: "test-provider"
        w.resolve = lambda cfg, pid: {
            "model": "test-model", "api_base": "http://example.invalid/v1", "source_id": "s"}

        class _Resp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return json.dumps({"choices": [{"message": {"content": "好的"}}]}).encode()

        def _fake_open(urlopen, req, timeout=120):
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp()

        w.open_with_retry = _fake_open
        w._reply("你好")
        return captured["body"]["messages"][0]["content"]

    def _assert_self_only(self, text):
        self.assertIn("小满是一个虚拟女孩", text)
        self.assertIn("边界", text)
        for word in BAD_WORDS:
            self.assertNotIn(word, text)
        self.assertNotIn("阿澈", text, "旧关系断言/旧 owner 名必须被清洗掉")
        self.assertNotIn("她的主人", text)
        self.assertNotIn("或者老爸", text)

    def test_old_identity_txt_is_sanitized_before_any_prompt_use(self):
        self._write_identity(LEGACY_IDENTITY)
        with open(os.path.join(self.persona_dir, "identity_anchor.txt"), "w", encoding="utf-8") as f:
            f.write("小满叫用户「阿澈」。旧 anchor 关系断言。\n")
        with isolated_webchat(self.tmp) as w:
            for getter in (w._persona, w._self_persona, w._identity_anchor):
                text = getter()
                self._assert_self_only(text)
            system = self._capture_reply_system(w)
            self._assert_self_only(system)
            self.assertIn("ACTIVITY_MARKER", system)
            for word in BAD_WORDS:
                self.assertNotIn(word, system)

    def test_floating_dangling_alias_line_is_removed(self):
        self._write_identity(FLOATING_ALIAS_IDENTITY)
        with isolated_webchat(self.tmp) as w:
            persona = w._self_persona()
            self._assert_self_only(persona)
            system = self._capture_reply_system(w)
            self._assert_self_only(system)


class FormalNameIntroRuntimeTests(unittest.TestCase):
    """H-6: 正式名介绍经 resolver 单源保留进真实 build_prompt / system / address。"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="lysmor-social-formal-intro-")
        persona_dir = os.path.join(self.tmp, "state", "persona")
        state_dir = os.path.join(self.tmp, "lifekernel", "state")
        os.makedirs(persona_dir, exist_ok=True)
        os.makedirs(state_dir, exist_ok=True)
        with open(os.path.join(persona_dir, "identity.txt"), "w", encoding="utf-8") as f:
            f.write("SELF_IDENTITY_MARKER 我是小满，只描述我自己。\n")
        with open(os.path.join(state_dir, "life_state.json"), "w", encoding="utf-8") as f:
            json.dump(dict(mpc.DEFAULTS), f, ensure_ascii=False)
        res = migrate_from_legacy(self.tmp, apply=True)
        self.assertTrue(res.get("applied"), res)
        store = SocialStore(self.tmp)
        store.record_claim("person", "p_owner", "formal_name", "小明",
                           layer="confirmed", writer="owner", basis="formal")
        store.add_relation(from_id="self", to_id="p_owner", kind="friend",
                           layer="confirmed", writer="owner", basis="rel")
        store.set_address(addressee="p_owner", direct="明明",
                          intro="这是小明，我的朋友", layer="confirmed",
                          formal=True, writer="owner", basis="owner_correction")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _capture_reply_system(self, w):
        captured = {}
        w._history = lambda limit=8: []
        w._recall = lambda text, limit=3: []
        w._activity_context = lambda: "ACTIVITY_MARKER"
        w._key = lambda cfg, sid: "test-key"
        w.load_config = lambda CONFIG: {}
        w.default_provider_id = lambda cfg: "test-provider"
        w.resolve = lambda cfg, pid: {
            "model": "test-model", "api_base": "http://example.invalid/v1", "source_id": "s"}

        class _Resp:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def read(self):
                return json.dumps({"choices": [{"message": {"content": "好的"}}]}).encode()

        def _fake_open(urlopen, req, timeout=120):
            captured["body"] = json.loads(req.data.decode("utf-8"))
            return _Resp()

        w.open_with_retry = _fake_open
        w._reply("你好")
        return captured["body"]["messages"][0]["content"]

    def test_formal_name_intro_reaches_build_prompt_address_and_system(self):
        resolved = resolve_owner(self.tmp)
        self.assertEqual(resolved["direct"], "明明")
        self.assertEqual(resolved["intro"], "这是小明，我的朋友")
        self.assertEqual(resolved["intro_certainty"], "confirmed")
        self.assertEqual(resolved["relation"], "朋友")
        state_path = os.path.join(self.tmp, "lifekernel", "state", "life_state.json")
        prompt = standalone_prompt.build_prompt(state_path)
        self.assertIn("向别人介绍时可以说：「这是小明，我的朋友」", prompt)
        self.assertIn("你现在对用户的称呼是「明明」", prompt)
        self.assertIn("关系已经确认：朋友", prompt)
        for word in BAD_WORDS:
            self.assertNotIn(word, prompt)
        with isolated_webchat(self.tmp) as w:
            override = w._address_override()
            self.assertIn("这是小明，我的朋友", override)
            self.assertIn("明明", override)
            self.assertIn("小明", override)
            self.assertNotIn("称呼已作废", override)
            for word in BAD_WORDS:
                self.assertNotIn(word, override)
            system = self._capture_reply_system(w)
            self.assertIn("SELF_IDENTITY_MARKER", system)
            self.assertIn("向别人介绍时可以说：「这是小明，我的朋友」", system)
            self.assertIn("称呼是「明明」", system)
            self.assertIn("关系已经确认：朋友", system)
            self.assertIn("ACTIVITY_MARKER", system)
            for word in BAD_WORDS:
                self.assertNotIn(word, system)


if __name__ == "__main__":
    unittest.main()
