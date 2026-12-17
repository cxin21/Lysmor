# -*- coding: utf-8 -*-
"""S-29：备份包含人格/状态文件，逐文件 sha256；删文件后恢复演练报缺失。"""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
from helpers import ROOT, make_documents_db  # noqa: E402

spec = importlib.util.spec_from_file_location("make_backup_mod", str(ROOT / "code" / "tools" / "make_backup.py"))
mb = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mb)


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class BackupTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.data = root / "data"
        (self.data / "livingmemory").mkdir(parents=True)
        (self.data / "state" / "persona").mkdir(parents=True)
        self.db = make_documents_db(self.data / "livingmemory" / "livingmemory.db")
        self.state_files = {
            "state/persona/traits.json": '{"warmth": 0.78}\n',
            "state/persona/beliefs.jsonl": '{"id": 1}\n',
            "state/persona/identity_anchor.txt": "我是 Lysmor\n",
            "state/self_emotion.json": '{"valence": 0.1}\n',
            "state/relationship.json": '{"name": "user"}\n',
            "state/scars.json": '[]\n',
            "state/her_notes.jsonl": '{"note": "今天很好"}\n',
            "state/self.json": '{"narrative": "n"}\n',
        }
        for rel, content in self.state_files.items():
            p = self.data / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(content, encoding="utf-8")
        self.backup_dir = root / "backups"

    def tearDown(self):
        self.tmp.cleanup()

    def test_s29_backup_manifest_hashes_and_drill_detects_missing(self):
        res = mb.make_backup(str(self.db), str(self.data), str(self.backup_dir),
                             stamp="20261217_120000")
        self.assertTrue(res.get("ok"), res)
        manifest_path = res["manifest"]
        manifest = json.loads(Path(manifest_path).read_text(encoding="utf-8"))
        by_source = {a["source"]: a for a in manifest["artifacts"]}
        for rel in ("state/persona/traits.json", "state/persona/beliefs.jsonl",
                    "state/self_emotion.json", "state/relationship.json",
                    "state/scars.json", "state/her_notes.jsonl"):
            self.assertIn(rel, by_source, "备份 manifest 缺少 " + rel)
            src = self.data / rel
            self.assertEqual(by_source[rel]["sha256"], _sha(str(src)))
            self.assertTrue((Path(manifest_path).parent / by_source[rel]["backup"]).is_file())
        # DB 也在 manifest 中且哈希一致
        self.assertEqual(by_source["livingmemory/livingmemory.db"]["sha256"], _sha(str(res["db"])))
        # 健康包演练必须绿
        drill = mb.restore_drill(manifest_path)
        self.assertTrue(drill["ok"], drill)
        self.assertGreaterEqual(drill["checked"], 7 + 1)
        # 负控：删掉备份包里的一个 persona 文件，演练必须报缺失而不是静默成功
        traits_backup = Path(manifest_path).parent / by_source["state/persona/traits.json"]["backup"]
        traits_backup.unlink()
        bad = mb.restore_drill(manifest_path)
        self.assertFalse(bad["ok"], bad)
        self.assertIn(by_source["state/persona/traits.json"]["backup"], bad["missing"])
        # CLI --drill 也返回非 0
        rc = mb.main(["--drill", manifest_path])
        self.assertNotEqual(rc, 0)

    def test_s29_missing_source_target_recorded_and_drill_red(self):
        # 删掉一个 persona 源文件后重做备份：manifest 记录 missing_targets?（目录仍在时仍会漏单文件，
        # 因此验证顶层目标缺失场景：删掉整个 her_notes 单文件目标）
        (self.data / "state" / "her_notes.jsonl").unlink()
        res = mb.make_backup(str(self.db), str(self.data), str(self.backup_dir),
                             stamp="20261217_120001")
        self.assertTrue(res.get("ok"), res)
        self.assertIn("state/her_notes.jsonl", res.get("missing_targets") or [])
        drill = mb.restore_drill(res["manifest"])
        self.assertFalse(drill["ok"], drill)
        self.assertTrue(any("her_notes.jsonl" in x for x in drill["missing"]))

    def test_s29_deleted_persona_file_vs_previous_backup_reported(self):
        res1 = mb.make_backup(str(self.db), str(self.data), str(self.backup_dir),
                              stamp="20261217_130000")
        self.assertTrue(res1["ok"], res1)
        self.assertTrue(mb.restore_drill(res1["manifest"])["ok"])
        # 删掉源侧一个 persona 文件后再做备份：必须与上一份清单对比并报缺失
        (self.data / "state" / "persona" / "traits.json").unlink()
        res2 = mb.make_backup(str(self.db), str(self.data), str(self.backup_dir),
                              stamp="20261217_130001")
        self.assertTrue(res2["ok"], res2)
        self.assertTrue(any("traits.json" in x for x in res2.get("missing_targets") or []))
        drill2 = mb.restore_drill(res2["manifest"])
        self.assertFalse(drill2["ok"], drill2)
        self.assertTrue(any("traits.json" in x for x in drill2["missing"]))


if __name__ == "__main__":
    unittest.main()
