# -*- coding: utf-8 -*-
"""Config / prompt / pack / migration integration tests for the social ledger.

All writes happen under tempfile directories; the real data/ tree and the repo
config.json are never touched.
"""
from __future__ import annotations

import ast
import json
import os
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / "runtime" / "fish_runtime" / "lifekernel"
RT = ROOT / "runtime"
CODE_WEBCHAT = ROOT / "code" / "webchat"
for _p in (str(ROOT), str(LK), str(RT), str(CODE_WEBCHAT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import configure  # noqa: E402
import fishpack  # noqa: E402
import fish_migrate  # noqa: E402
import standalone_server  # noqa: E402
from social import SocialStore, resolve_owner  # noqa: E402
from social.seed_defaults import seed_social_ledger  # noqa: E402

BAD_ADDRESS_WORDS = ("爸爸", "老爸")


def _write(path, text):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")
    return p


def _read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def _snapshot_tree(root):
    out = {}
    for p in sorted(Path(root).rglob("*")):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = p.read_bytes()
    return out


def _load_video_persona_namespace(root, persona, identity=""):
    """Extract the real owner/persona assembly helpers from code/video/server.py.

    Importing the whole video server pulls in aiohttp/tts/asr and heavy
    module-level side effects, so execute only the relevant function/constant
    nodes from its parsed source against an isolated namespace rooted in temp.
    """
    path = ROOT / "code" / "video" / "server.py"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    wanted = {
        "_social_lifekernel", "_video_social_root", "_self_only_video_persona",
        "_render_owner_block", "_video_owner_block", "_load_persona_gate",
        "persona_base",
    }
    body = []
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name in wanted:
            body.append(node)
        elif isinstance(node, ast.Assign) and any(
                isinstance(t, ast.Name) and t.id == "_NEUTRAL_OWNER" for t in node.targets):
            body.append(node)
    found = {n.name for n in body if isinstance(n, ast.FunctionDef)}
    missing = wanted - found
    if missing:
        raise AssertionError("video server helpers missing: %s" % sorted(missing))
    ns = {
        "os": os, "sys": sys, "json": json,
        "_HERE": str(ROOT / "code" / "video"),
        "_DATA_DIR": str(root),
        "PERSONA": persona,
        "CFG": {"persona": persona, "identity_raw": identity},
        "read_json": lambda p: _read_json(p),
    }
    exec(compile(ast.Module(body=body, type_ignores=[]), str(path), "exec"), ns)
    return ns

class ConfigureSaveIdentityTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="lysmor-config-")
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_save_identity_sanitizes_self_only_and_seeds_ledger(self):
        root = self.tmp / "data"
        mirror = self.tmp / "root-config.json"
        cfg = {"data_dir": str(root)}
        identity = (
            "她叫小满，是住在电脑里的女孩；她是阿澈的家人，不是恋爱关系；"
            "她叫用户「阿澈」；性格温柔，有自己的边界。"
        )
        persona = (
            "你是小满，住在电脑里的小屋。你是阿澈的家人；平时叫阿澈。"
            "你性格温柔细腻，有自己的边界，不编造别人的隐私。"
        )
        path = configure.save_identity(
            cfg, identity, persona, data_root=str(root), root_cfg_path=str(mirror)
        )
        self.assertEqual(Path(path), root / "video" / "config.json")
        saved = _read_json(path)
        for value in (saved["identity_raw"], saved["persona"]):
            self.assertNotIn("阿澈", value)
            self.assertNotIn("家人", value)
            self.assertNotIn("恋爱关系", value)
            self.assertNotIn("叫用户", value)
        self.assertIn("小满", saved["persona"])
        self.assertIn("边界", saved["persona"])
        mirrored = _read_json(mirror)
        self.assertEqual(mirrored["identity"], saved["identity_raw"])
        self.assertEqual(mirrored["persona"], saved["persona"])
        self.assertNotIn("阿澈", mirrored["persona"])
        snap = _read_json(root / "state" / "social" / "snapshot.json")
        self.assertEqual(snap["owner_id"], "p_owner")
        owner = snap["persons"]["p_owner"]
        self.assertEqual(owner["display_name"], "阿澈")
        resolved = snap["resolved"]["self>p_owner"]
        self.assertEqual(resolved["text"], "阿澈")
        self.assertEqual(resolved["relation_kind"], "family")
        self.assertEqual(resolved["direct_certainty"], "confirmed")
        events = (root / "state" / "social" / "events.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertTrue(all(json.loads(line)["writer"] == "preset" for line in events if line.strip()))

    def test_explicit_owner_fields_override_text_and_resolve(self):
        root = self.tmp / "data-explicit"
        mirror = self.tmp / "root-explicit.json"
        path = configure.save_identity(
            {"data_dir": str(root)},
            "她叫小满，性格安静，有自己的边界。",
            "你是小满，性格安静，有自己的边界。",
            data_root=str(root), root_cfg_path=str(mirror),
            owner_name="小明", owner_relation="friend", owner_address="明明",
        )
        self.assertTrue(Path(path).is_file())
        saved = _read_json(path)
        self.assertNotIn("小明", saved["persona"])
        snap = _read_json(root / "state" / "social" / "snapshot.json")
        owner = snap["persons"]["p_owner"]
        self.assertEqual(owner["display_name"], "小明")
        self.assertEqual(list(snap["relations"].values())[0]["kind"], "friend")
        resolved = snap["resolved"]["self>p_owner"]
        self.assertEqual(resolved["text"], "明明")
        self.assertEqual(resolved["relation"], "朋友")
        self.assertEqual(resolved["intro"], "这是小明，我的朋友")

    def test_second_save_does_not_roll_back_owner_correction(self):
        root = self.tmp / "data-existing"
        mirror = self.tmp / "root-existing.json"
        cfg = {"data_dir": str(root)}
        identity = "她叫小满，是阿澈的家人；她叫用户「阿澈」；性格温柔，有自己的边界。"
        persona = "你是小满，是阿澈的家人；性格温柔，有自己的边界。"
        configure.save_identity(cfg, identity, persona, data_root=str(root),
                                root_cfg_path=str(mirror))
        store = SocialStore(str(root))
        store.set_address(addressee="p_owner", direct="主人",
                          intro="这是阿澈，我的主人", writer="owner", basis="owner_explicit")
        self.assertEqual(resolve_owner(str(root))["text"], "主人")
        events_before = Path(store.events_path).read_bytes()
        snap_before = Path(store.snapshot_path).read_bytes()
        configure.save_identity(cfg, identity, persona, data_root=str(root),
                                root_cfg_path=str(mirror))
        self.assertEqual(Path(store.events_path).read_bytes(), events_before)
        self.assertEqual(Path(store.snapshot_path).read_bytes(), snap_before)
        owner = resolve_owner(str(root))
        self.assertEqual(owner["text"], "主人")
        self.assertEqual(owner["direct_certainty"], "confirmed")

    def test_data_dir_pointing_at_video_resolves_parent_as_data_root(self):
        root = self.tmp / "data-video"
        video_dir = root / "video"
        resolved = configure.resolve_social_data_root(data_dir=str(video_dir))
        self.assertEqual(Path(resolved), root)
        cfg = {"data_dir": str(root)}
        path = configure.save_identity(
            cfg, "她叫小满，是阿澈的家人；性格温柔，有自己的边界。",
            "你是小满，性格温柔，有自己的边界。",
            data_dir=str(root), root_cfg_path=str(self.tmp / "root-video.json"),
        )
        self.assertEqual(Path(path), root / "video" / "config.json")
        self.assertTrue((root / "state" / "social" / "events.jsonl").is_file())


class PersonaTextTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="lysmor-persona-")
        self.root = Path(self._tmp.name) / "data"
        self.cfg = {"data_dir": str(self.root)}
        _write(self.root / "video" / "config.json", json.dumps({
            "persona": "你是小满，是阿澈的家人；你叫用户阿澈。你性格温柔，有自己的边界。",
            "identity_raw": "她叫小满，是阿澈的家人；她叫用户「阿澈」；性格温柔，有自己的边界。",
        }, ensure_ascii=False))
        self._env = mock.patch.dict(os.environ, {"LYSMOR_DATA_DIR": str(self.root)}, clear=False)
        self._env.start()
        os.environ.pop("FISH_DATA_ROOT", None)

    def tearDown(self):
        self._env.stop()
        self._tmp.cleanup()

    def _assert_clean(self, text):
        for word in BAD_ADDRESS_WORDS + ("阿澈",):
            self.assertNotIn(word, text)

    def test_no_snapshot_is_neutral_and_sanitized(self):
        out = standalone_server.persona_text(self.cfg)
        self.assertIn("小满", out)
        self.assertIn("性格温柔", out)
        self.assertIn("直接称呼用户时用「你」", out)
        self.assertIn("没有确定的称呼约定", out)
        self._assert_clean(out)

    def test_confirmed_owner_and_rename_follow_ledger(self):
        rep = seed_social_ledger(str(self.root), {
            "owner_name": "周周", "owner_relation": "friend", "owner_address": "周周",
        }, apply=True)
        self.assertTrue(rep["applied"], rep)
        out = standalone_server.persona_text(self.cfg)
        self.assertIn("周周", out)
        self.assertIn("朋友", out)
        self.assertIn("这是已经确认的约定", out)
        self._assert_clean(out)
        store = SocialStore(str(self.root))
        store.set_address(addressee="p_owner", direct="阿明",
                          intro="这是阿明，我的朋友", writer="owner", basis="owner_explicit")
        renamed = standalone_server.persona_text(self.cfg)
        self.assertIn("阿明", renamed)
        self.assertNotIn("周周", renamed)
        self.assertIn("这是阿明，我的朋友", renamed)
        self._assert_clean(renamed)

    def test_learned_address_is_marked_unconfirmed(self):
        root = Path(self._tmp.name) / "data-learned"
        _write(root / "video" / "config.json", json.dumps({
            "persona": "你是小满，性格温柔，有自己的边界。",
            "identity_raw": "她叫小满，性格温柔，有自己的边界。",
        }, ensure_ascii=False))
        store = SocialStore(str(root))
        store.create_person(writer="preset", display_name="阿木", person_id="p_owner",
                            provisional=False, is_owner=True, basis="test")
        store.set_address(addressee="p_owner", direct="阿木", formal=False,
                          layer="learned", writer="self", basis="self_observed")
        with mock.patch.dict(os.environ, {"LYSMOR_DATA_DIR": str(root)}, clear=False):
            os.environ.pop("FISH_DATA_ROOT", None)
            out = standalone_server.persona_text({"data_dir": str(root)})
        self.assertIn("阿木", out)
        self.assertIn("尚未确认", out)
        self.assertNotIn("阿澈", out)
        for word in BAD_ADDRESS_WORDS:
            self.assertNotIn(word, out)


class OwnerIntroConsumptionTests(unittest.TestCase):
    """H-6: consumers must trust resolver-validated intro (formal name != direct)."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="lysmor-intro-")
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _prep_root(self, name):
        root = self.tmp / name / "data"
        _write(root / "video" / "config.json", json.dumps({
            "persona": "你是小满，性格温柔，有自己的边界。",
            "identity_raw": "她叫小满，性格温柔，有自己的边界。",
        }, ensure_ascii=False))
        return root

    def _render_both(self, root):
        cfg = {"data_dir": str(root)}
        with mock.patch.dict(os.environ, {"LYSMOR_DATA_DIR": str(root)}, clear=False):
            os.environ.pop("FISH_DATA_ROOT", None)
            web = standalone_server.persona_text(cfg)
        ns = _load_video_persona_namespace(
            root, "你是小满，性格温柔，有自己的边界。",
            "她叫小满，性格温柔，有自己的边界。")
        with mock.patch.dict(os.environ, {"LYSMOR_DATA_DIR": str(root)}, clear=False):
            os.environ.pop("FISH_DATA_ROOT", None)
            video = ns["persona_base"]()
        return web, video

    def _seed_owner(self, root, relation_kind):
        store = SocialStore(str(root))
        store.create_person(writer="owner", display_name="小明", person_id="p_owner",
                            is_owner=True, basis="owner")
        store.record_claim("person", "p_owner", "formal_name", "小明",
                           layer="confirmed", writer="preset", basis="init")
        store.add_relation(from_id="self", to_id="p_owner", kind=relation_kind,
                           layer="confirmed", writer="preset", basis="init")
        store.set_address(addressee="p_owner", direct="明明",
                           intro="这是小明，我的朋友", writer="preset", basis="init")
        return store

    def test_formal_name_intro_is_kept_by_webchat_and_video(self):
        root = self._prep_root("legal")
        self._seed_owner(root, "friend")
        resolved = resolve_owner(str(root))
        self.assertEqual(resolved.get("direct"), "明明")
        self.assertEqual(resolved.get("intro"), "这是小明，我的朋友")
        web, video = self._render_both(root)
        for out in (web, video):
            self.assertIn("这是小明，我的朋友", out)
            self.assertIn("明明", out)
            self.assertIn("朋友", out)
            self.assertIn("向别人介绍时可以说", out)

    def test_conflicting_relation_intro_is_not_shown(self):
        root = self._prep_root("conflict")
        self._seed_owner(root, "family")
        resolved = resolve_owner(str(root))
        self.assertIsNone(resolved.get("intro"))
        web, video = self._render_both(root)
        for out in (web, video):
            self.assertNotIn("这是小明，我的朋友", out)
            self.assertNotIn("向别人介绍时可以说", out)
            self.assertIn("明明", out)
            self.assertIn("家人", out)

    def test_no_snapshot_stays_neutral_for_webchat_and_video(self):
        root = self._prep_root("none")
        self.assertFalse((root / "state" / "social").exists())
        web, video = self._render_both(root)
        for out in (web, video):
            self.assertIn("没有确定的称呼约定", out)
            self.assertIn("直接称呼用户时用「你」", out)
            self.assertNotIn("向别人介绍时可以说", out)
            for word in BAD_ADDRESS_WORDS + ("阿澈",):
                self.assertNotIn(word, out)

class FishpackSocialTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="lysmor-fishpack-")
        self.tmp = Path(self._tmp.name)
        self.src = self.tmp / "source"
        _write(self.src / "state" / "persona" / "identity.txt", "小满是一个有独立自我的女孩。")
        _write(self.src / "state" / "social" / "events.jsonl",
               '{"id":"evt_1","kind":"person.created"}\n')
        _write(self.src / "state" / "social" / "snapshot.json",
               '{"schema_version":1,"revision":1}\n')
        _write(self.src / "state" / "social" / "voiceprints" / "custody.jsonl",
               '{"consent":"secret"}\n')
        _write(self.src / "state" / "social" / "voiceprints" / "templates" / "t1.npy", "binary")

    def tearDown(self):
        self._tmp.cleanup()

    def test_export_import_includes_social_events_and_snapshot_not_voiceprints(self):
        pack = self.tmp / "out" / "test.fishpack"
        rep = fishpack.export_pack(str(self.src), str(pack))
        self.assertTrue(rep["ok"])
        self.assertIn(fishpack.SOCIAL_EVENTS, rep["copied"])
        self.assertIn(fishpack.SOCIAL_SNAPSHOT, rep["copied"])
        with zipfile.ZipFile(pack) as z:
            names = z.namelist()
            manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        self.assertIn("state/social/events.jsonl", names)
        self.assertIn("state/social/snapshot.json", names)
        self.assertFalse([n for n in names if "voiceprints" in n], names)
        manifest_paths = [f["path"] for f in manifest["files"]]
        self.assertIn("state/social/events.jsonl", manifest_paths)
        self.assertIn("state/social/snapshot.json", manifest_paths)
        self.assertFalse([p for p in manifest_paths if "voiceprints" in p])
        self.assertIn("Voiceprints", manifest.get("notes", ""))
        self.assertTrue(fishpack.validate_pack(str(pack))["ok"])
        target = self.tmp / "target"
        imported = fishpack.import_pack(str(pack), str(target))
        self.assertTrue(imported["ok"], imported)
        self.assertTrue(imported["has_social_events"])
        self.assertTrue(imported["has_social_snapshot"])
        self.assertEqual(
            (target / "state" / "social" / "events.jsonl").read_bytes(),
            (self.src / "state" / "social" / "events.jsonl").read_bytes(),
        )
        self.assertEqual(
            (target / "state" / "social" / "snapshot.json").read_bytes(),
            (self.src / "state" / "social" / "snapshot.json").read_bytes(),
        )
        self.assertFalse((target / "state" / "social" / "voiceprints").exists())


class FishMigrateSocialTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="lysmor-migrate-")
        self.tmp = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def _write_legacy_source(self, root, anchor=None, identity=None):
        _write(root / "state" / "persona" / "identity_anchor.txt",
               anchor or "小满，住在电脑里的小屋，是阿澈的家人；她叫用户「阿澈」。")
        _write(root / "state" / "persona" / "identity.txt",
               identity or "小满性格温柔细腻，有自己的边界；她与阿澈是家人关系，不是恋爱关系。")
        _write(root / "state" / "relationship.json",
               json.dumps({"trust": 0.7, "affection": 0.8, "dependence": 0.4, "loneliness": 0.3}))
        _write(root / "state" / "persona" / "traits.json", "{}\n")

    def test_commit_creates_social_ledger_and_sanitizes_target_persona(self):
        src = self.tmp / "src"
        target = self.tmp / "target"
        self._write_legacy_source(src)
        before = _snapshot_tree(src)
        rep = fish_migrate.commit_migration(str(src), str(target), confirm=True)
        self.assertTrue(rep["ok"], rep)
        self.assertEqual(_snapshot_tree(src), before, "source must stay untouched")
        self.assertTrue(rep["social"]["applied"], rep["social"])
        self.assertTrue(rep["persona_sanitize"]["applied"], rep["persona_sanitize"])
        events_path = target / "state" / "social" / "events.jsonl"
        snap_path = target / "state" / "social" / "snapshot.json"
        self.assertTrue(events_path.is_file())
        self.assertTrue(snap_path.is_file())
        owner = resolve_owner(str(target))
        self.assertEqual(owner["text"], "阿澈")
        self.assertEqual(owner["relation"], "家人")
        for rel in ("identity.txt", "identity_anchor.txt"):
            text = (target / "state" / "persona" / rel).read_text(encoding="utf-8")
            self.assertNotIn("阿澈", text)
            self.assertNotIn("叫用户", text)
            self.assertNotIn("家人", text)
        backups = list((target / "state" / "persona").glob("*.bak-*"))
        self.assertGreaterEqual(len(backups), 2)
        report_on_disk = _read_json(target / "migration_commit.json")
        self.assertTrue(report_on_disk["social"]["applied"])
        self.assertTrue(report_on_disk["persona_sanitize"]["applied"])

    def test_existing_target_ledger_is_not_overwritten(self):
        src = self.tmp / "src2"
        target = self.tmp / "target2"
        self._write_legacy_source(src)
        _write(src / "state" / "social" / "events.jsonl", '{"id":"source-event"}\n')
        _write(src / "state" / "social" / "snapshot.json", '{"source":true}\n')
        _write(target / "state" / "social" / "events.jsonl", '{"id":"target-event"}\n')
        _write(target / "state" / "social" / "snapshot.json", '{"target":true}\n')
        target_events_before = (target / "state" / "social" / "events.jsonl").read_bytes()
        target_snap_before = (target / "state" / "social" / "snapshot.json").read_bytes()
        rep = fish_migrate.commit_migration(str(src), str(target), confirm=True)
        self.assertTrue(rep["ok"], rep)
        self.assertEqual((target / "state" / "social" / "events.jsonl").read_bytes(),
                         target_events_before)
        self.assertEqual((target / "state" / "social" / "snapshot.json").read_bytes(),
                         target_snap_before)
        self.assertTrue(rep["social"]["skipped"])
        self.assertEqual(rep["social"]["reason"], "target_ledger_exists")
        self.assertIn("state/social/events.jsonl", rep["preserved"])
        self.assertIn("state/social/snapshot.json", rep["preserved"])


class SetupCopyTests(unittest.TestCase):
    def test_placeholder_and_prompt_do_not_teach_mixing_owner_relations(self):
        html = (ROOT / "setup" / "static" / "index.html").read_text(encoding="utf-8")
        for old in ("她叫我阿澈", "我们是家人", "叫我满满", "你和她是什么关系"):
            self.assertNotIn(old, html)
        self.assertIn("不要在这里写用户是谁", html)
        self.assertIn("称呼与关系由社交账本单独保存", html)
        self.assertIn("自我人格", html)
        prompt = configure.IDENTITY_META_PROMPT
        self.assertNotIn("和用户是什么关系、平时怎么说话", prompt)
        self.assertIn("只描述「她是谁」", prompt)
        self.assertIn("不要写用户是谁", prompt)
        self.assertIn("社交账本", prompt)
        server_src = (ROOT / "setup" / "server.py").read_text(encoding="utf-8")
        self.assertIn("owner_name=req.get(\"owner_name\")", server_src)
        self.assertIn("owner_address=req.get(\"owner_address\")", server_src)


if __name__ == "__main__":
    unittest.main()
