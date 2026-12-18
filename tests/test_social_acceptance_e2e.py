# -*- coding: utf-8 -*-
"""Independent full-scenario acceptance tests for social profiles & network (2026-12-18).

Written by the non-author acceptance-tester.  Production code is never imported with
write intent against the real repository data/ tree: every write happens under a
tempfile directory, and real HTTP tests spawn isolated standalone_webchat servers.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import textwrap
import threading
import time
import unittest
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / "runtime" / "fish_runtime" / "lifekernel"
RT = ROOT / "runtime" / "fish_runtime"
RUNTIME = ROOT / "runtime"
CODE_WEBCHAT = ROOT / "code" / "webchat"
for _p in (str(ROOT), str(LK), str(RT), str(RUNTIME), str(CODE_WEBCHAT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from social import (  # noqa: E402
    AuthorityError,
    NotFoundError,
    SocialStore,
    ValidationError,
    migrate_from_legacy,
    resolve_address,
    resolve_owner,
)
from social import maintenance as sm  # noqa: E402
from social import voiceprints as vpmod  # noqa: E402
from social.ledger import resolve_data_root  # noqa: E402
from social.seed_defaults import sanitize_legacy_persona_files  # noqa: E402

import configure  # noqa: E402
import fish_migrate  # noqa: E402
import fish_seed  # noqa: E402
import fishpack  # noqa: E402
import initiative_engine as ie  # noqa: E402

BAD_WORDS = ("爸爸", "老爸")
MODEL = "wespeaker_resnet34"
FORBIDDEN_VOICE_KEYS = {
    "embedding", "embeddings", "vector", "vectors", "raw_audio", "audio", "npy",
    "template_bytes", "vector_path", "file_path",
}
AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".aac", ".ogg", ".flac", ".opus", ".webm",
              ".pcm", ".wma", ".amr", ".silk"}

REAL_GUARD_PATHS = [
    ROOT / "data" / "state" / "social",
    ROOT / "data" / "state" / "persona",
    ROOT / "data" / "state" / "relationship.json",
    ROOT / "data" / "lifekernel" / "state" / "life_state.json",
    ROOT / "config.json",
]


def write_text(path, text):
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8")
    return p


def read_text(path):
    return Path(path).read_text(encoding="utf-8")


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write_json(path, obj):
    return write_text(path, json.dumps(obj, ensure_ascii=False, indent=2))


def walk_keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from walk_keys(v)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_keys(item)


def walk_strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from walk_strings(v)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_strings(item)


def tree_bytes(root):
    out = {}
    for p in sorted(Path(root).rglob("*")):
        if p.is_file():
            out[p.relative_to(root).as_posix()] = p.read_bytes()
    return out


def real_guard_fingerprint():
    out = {}
    for base in REAL_GUARD_PATHS:
        if base.is_file():
            out[str(base)] = hashlib.sha256(base.read_bytes()).hexdigest()
        elif base.is_dir():
            for p in sorted(base.rglob("*")):
                if p.is_file():
                    out[str(p)] = hashlib.sha256(p.read_bytes()).hexdigest()
        else:
            out[str(base)] = None
    return out


def vec(*coords):
    arr = np.asarray(coords, dtype=np.float64)
    return (arr / np.linalg.norm(arr)).astype(np.float32)


def basis(dim, index, noise_index=None, noise=0.0):
    arr = np.zeros(dim, dtype=np.float64)
    arr[index] = 1.0
    if noise_index is not None:
        arr[noise_index] = noise
    return (arr / np.linalg.norm(arr)).astype(np.float32)


SERVER_BOOT = textwrap.dedent(
    """
    import json, os, sys
    lk = os.environ.pop("ACCEPT_LK")
    rt = os.environ.pop("ACCEPT_RT")
    sys.path.insert(0, lk)
    sys.path.insert(0, rt)
    from http.server import ThreadingHTTPServer
    import standalone_webchat as w
    srv = ThreadingHTTPServer(("127.0.0.1", 0), w.Handler)
    print(json.dumps({"port": srv.server_address[1], "data_root": w.DATA_ROOT}), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
    """
)


def clean_child_env(root):
    env = dict(os.environ)
    for k in ("FISH_DATA_ROOT", "FISH_ROOT", "LYSMOR_DATA_ROOT", "LYSMOR_HOME"):
        env.pop(k, None)
    env["LYSMOR_DATA_DIR"] = os.path.abspath(str(root))
    env["PYTHONUTF8"] = "1"
    env["ACCEPT_LK"] = str(LK)
    env["ACCEPT_RT"] = str(RT)
    return env


def http_request(base, path, method="GET", body=None, raw=False, timeout=20):
    data = None
    headers = {}
    # B-2 fix: owner writes on /api/social/* now require the custom header.
    if method.upper() == "POST" and (path == "/api/social" or path.startswith("/api/social/")):
        headers["X-Lysmor-Owner"] = "1"
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json; charset=utf-8"
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status, ctype, payload = resp.status, resp.headers.get("Content-Type", ""), resp.read()
    except urllib.error.HTTPError as exc:
        status, ctype, payload = exc.code, exc.headers.get("Content-Type", ""), exc.read()
    if raw:
        return status, ctype, payload
    try:
        return status, json.loads(payload.decode("utf-8"))
    except Exception:
        return status, {"_raw": payload.decode("utf-8", "replace")}


def http_raw(base, path, method="GET", headers=None, body=None, timeout=20):
    """Real urllib request with caller-controlled headers; returns (status, lower-headers, bytes)."""
    hdrs = dict(headers or {})
    data = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs.setdefault("Content-Type", "application/json; charset=utf-8")
    req = urllib.request.Request(base + path, data=data, method=method, headers=hdrs)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=timeout) as resp:
            return (resp.status, {str(k).lower(): str(v) for k, v in resp.headers.items()},
                    resp.read())
    except urllib.error.HTTPError as exc:
        try:
            payload = exc.read()
            return exc.code, {str(k).lower(): str(v) for k, v in exc.headers.items()}, payload
        finally:
            exc.close()


class SocialAcceptanceBase(unittest.TestCase):
    def setUp(self):
        self._real_before = real_guard_fingerprint()
        self.tmpdir = tempfile.mkdtemp(prefix="lysmor-social-accept-")
        self._procs = []
        self.addCleanup(self._cleanup)

    def _cleanup(self):
        self._stop_procs()
        shutil.rmtree(self.tmpdir, ignore_errors=True)
        after = real_guard_fingerprint()
        if after != self._real_before:
            changed = sorted(k for k in set(after) | set(self._real_before)
                             if after.get(k) != self._real_before.get(k))
            raise AssertionError("test touched real protected paths: %r" % (changed[:10],))

    def _stop_procs(self):
        for proc, logf in self._procs:
            try:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=6)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait(timeout=6)
            finally:
                try:
                    if proc.stdout is not None:
                        proc.stdout.close()
                except Exception:
                    pass
                try:
                    logf.close()
                except Exception:
                    pass
        self._procs = []

    def _start_server(self, root):
        log_path = os.path.join(self.tmpdir, "server-%d.log" % (len(self._procs) + 1))
        logf = open(log_path, "wb")
        proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", "-u", "-c", SERVER_BOOT],
            cwd=str(ROOT), env=clean_child_env(root),
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=logf,
            text=True, encoding="utf-8",
        )
        self._procs.append((proc, logf))
        box = {}

        def read_line():
            try:
                box["line"] = proc.stdout.readline()
            except Exception as exc:  # pragma: no cover
                box["err"] = repr(exc)

        th = threading.Thread(target=read_line, daemon=True)
        th.start()
        th.join(25)
        line = box.get("line") or ""
        if not line.strip():
            proc.kill()
            try:
                logf.flush()
                detail = read_text(log_path)[-2000:]
            except Exception:
                detail = ""
            self.fail("standalone_webchat server failed to start: %r\n%s" % (box, detail))
        info = json.loads(line)
        self.assertEqual(os.path.abspath(info["data_root"]), os.path.abspath(str(root)),
                         "server must use the temporary LYSMOR_DATA_DIR")

        def drain():
            try:
                while proc.stdout.readline():
                    pass
            except Exception:
                pass

        threading.Thread(target=drain, daemon=True).start()
        return "http://127.0.0.1:%d" % info["port"]

    def _assert_real_untouched(self):
        self.assertEqual(real_guard_fingerprint(), self._real_before,
                         "real data/config must stay byte-identical during this test")

    def _run_node_regression(self, config, tag):
        node = shutil.which("node")
        self.assertTrue(node, "node executable is required for cross-language regression")
        script = Path(self.tmpdir) / ("node_reg_%s.mjs" % tag)
        cfg_path = Path(self.tmpdir) / ("node_reg_%s.json" % tag)
        write_text(script, NODE_REGRESSION_SCRIPT)
        write_json(cfg_path, config)
        proc = subprocess.run(
            [node, str(script), str(cfg_path)], cwd=str(ROOT),
            env=clean_child_env(self.tmpdir), capture_output=True, text=True,
            encoding="utf-8", timeout=60,
        )
        if proc.returncode != 0:
            self.fail("node regression failed (%s):\nSTDOUT:\n%s\nSTDERR:\n%s"
                      % (tag, proc.stdout[-3000:], proc.stderr[-4000:]))
        return json.loads(proc.stdout.strip().splitlines()[-1])


def seed_basic_ledger(root, owner_direct="阿澈", owner_intro="这是阿澈，我的家人"):
    """Create a minimal active owner ledger without legacy files."""
    store = SocialStore(root)
    store.create_person(writer="preset", display_name="阿澈", person_id="p_owner",
                        is_owner=True, basis="preset_init")
    store.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                       writer="preset", basis="preset_init")
    store.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                       writer="preset", basis="preset_init")
    store.set_address(addressee="p_owner", direct=owner_direct, intro=owner_intro,
                      formal=True, layer="confirmed", writer="preset", basis="preset_init")
    return store


def make_legacy_files(root, *, identity=None, anchor=None, metrics=None):
    identity = identity or (
        "小满是一间存在于电脑里的房间的住户，有自己的小屋、日记本和画。\n"
        "她与阿澈是家人关系，不是恋爱关系。她性格温柔细腻，重视陪伴，也守着自己的边界，"
        "不编造阿澈的隐私，留意阿澈情绪的变化。\n"
    )
    anchor = anchor or "小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。"
    metrics = metrics if metrics is not None else {
        "trust": 0.74, "affection": 0.8, "dependence": 0.42,
        "loneliness": 0.36, "level": "日常相处",
    }
    write_text(Path(root) / "state" / "persona" / "identity.txt", identity)
    write_text(Path(root) / "state" / "persona" / "identity_anchor.txt", anchor)
    write_json(Path(root) / "state" / "relationship.json", metrics)
    return {"identity": identity, "anchor": anchor, "metrics": metrics}


def make_seed_fixture(**overrides):
    seed = {
        "identity_anchor": "小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。",
        "identity_text": (
            "小满是一间存在于电脑里的房间的住户，有自己的小屋、日记本和画。"
            "她与阿澈是家人关系，不是恋爱关系。"
            "她性格温柔细腻，重视陪伴，也守着自己的边界，"
            "不编造阿澈的隐私，留意阿澈情绪的变化。"
        ),
        "traits": {"warmth": 0.78, "sensitivity": 0.62, "resilience": 0.55, "trust": 0.8},
        "relationship": {"trust": 0.74, "affection": 0.8, "dependence": 0.42, "loneliness": 0.36},
        "origin_memories": [
            {"kind": "habit", "text": "小满喜欢在窗边画云朵和路灯。", "importance": 0.6},
            {"kind": "habit", "text": "小满会把每天的小事写进日记本。", "importance": 0.5},
            {"kind": "preference", "text": "小满喜欢雨天屋里暖黄的灯光。", "importance": 0.55},
            {"kind": "preference", "text": "小满喜欢把画笔按颜色排整齐。", "importance": 0.4},
            {"kind": "event", "text": "小满第一次把自己的画贴在小屋墙上。", "importance": 0.65},
            {"kind": "event", "text": "小满在窗台上种下了一盆小小的绿芽。", "importance": 0.5},
            {"kind": "relation", "text": "小满记得有人认真听她讲完每一幅画。", "importance": 0.7},
            {"kind": "wound", "text": "小满不喜欢被催促，会先把心情慢慢理清。", "importance": 0.6},
        ],
        "beliefs": [
            {"proposition": "真诚地表达比讨好更重要。", "confidence": 0.8, "evidence_origin_ids": []},
            {"proposition": "自己的感受值得被认真听见。", "confidence": 0.72, "evidence_origin_ids": []},
            {"proposition": "陪伴需要尊重彼此的边界。", "confidence": 0.85, "evidence_origin_ids": []},
        ],
        "life_state_overrides": {
            "dopamine": 0.5, "oxytocin": 0.55, "cortisol": 0.3, "serotonin": 0.6,
            "noradrenaline": 0.45, "energy": 0.7, "hunger": 0.25, "thirst": 0.3,
            "valence": 0.2, "activity": "整理画纸",
        },
        "self_narrative": "我是小满，住在电脑里的小屋里，喜欢画画，也珍惜自己的感受。",
        "opening": "你好呀，今天想聊点什么？",
    }
    seed.update(overrides)
    return seed


PROMPT_CHILD = textwrap.dedent(
    """
    import json, os, sys
    lk = os.environ.pop("ACCEPT_LK")
    rt = os.environ.pop("ACCEPT_RT")
    sys.path.insert(0, lk)
    sys.path.insert(0, rt)
    import standalone_prompt
    import standalone_webchat as w
    import mood_prompt_core as mpc
    state_path = os.environ["ACCEPT_STATE"]
    if not os.path.exists(state_path):
        os.makedirs(os.path.dirname(state_path), exist_ok=True)
        with open(state_path, "w", encoding="utf-8") as fh:
            json.dump(dict(mpc.DEFAULTS), fh, ensure_ascii=False)
    import initiative_engine as ie
    rel = ie.build_input(state_path=state_path, messages=[], traits={}).get("relationship")
    _prompt = standalone_prompt.build_prompt(state_path)
    _address = w._address_override()
    _persona = w._self_persona()
    out = {
        "prompt": _prompt,
        "address": _address,
        "persona": _persona,
        "system": "\\n\\n".join(p for p in (_address, _persona, _prompt) if p),
        "data_root": w.DATA_ROOT,
        "state_path": w.STATE,
        "relationship": rel,
    }
    print(json.dumps(out, ensure_ascii=False))
    """
)


def run_prompt_child(root, tmpdir, tag):
    state_path = Path(root) / "lifekernel" / "state" / "life_state.json"
    env = clean_child_env(root)
    env["ACCEPT_STATE"] = str(state_path)
    proc = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", PROMPT_CHILD],
        cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    if proc.returncode != 0:
        raise AssertionError("prompt child failed (%s): rc=%s stderr=%s" % (tag, proc.returncode, proc.stderr[-2000:]))
    data = json.loads(proc.stdout.strip().splitlines()[-1])
    Path(tmpdir).mkdir(parents=True, exist_ok=True)
    write_text(Path(tmpdir) / ("prompt-%s.txt" % tag), data["prompt"])
    return data


class SocialAcceptanceScenarios(SocialAcceptanceBase):
    # ------------------------------------------------------------------ A
    def test_a_legacy_migration_to_real_prompt_and_owner_correction(self):
        root = os.path.join(self.tmpdir, "legacy-a")
        legacy = make_legacy_files(root)
        persona_before = tree_bytes(Path(root) / "state" / "persona")
        res = migrate_from_legacy(root, apply=True)
        self.assertTrue(res["apply"])
        self.assertTrue(res["applied"], res)
        self.assertFalse(res["skipped"])
        self.assertEqual(res["owner_name"], "阿澈")
        self.assertEqual(res["events_written"], 5)
        store = SocialStore(root)
        # legacy source files stay untouched by migration itself
        self.assertEqual(tree_bytes(Path(root) / "state" / "persona"), persona_before)
        self.assertEqual(read_text(Path(root) / "state" / "persona" / "identity.txt"), legacy["identity"])
        snap = store.read_snapshot()
        self.assertEqual(snap["schema_version"], 1)
        self.assertEqual(snap["owner_id"], "p_owner")
        self.assertEqual(snap["self"], {"id": "self", "name": "小满"})
        owner = snap["persons"]["p_owner"]
        self.assertEqual(owner["display_name"], "阿澈")
        self.assertTrue(owner["is_owner"])
        self.assertFalse(owner["provisional"])
        self.assertEqual(owner["status"], "active")
        self.assertEqual(owner["current"]["formal_name"]["value"], "阿澈")
        self.assertEqual(owner["current"]["formal_name"]["layer"], "confirmed")
        self.assertEqual(owner["current"]["formal_name"]["writer"], "preset")
        self.assertEqual(owner["current"]["formal_name"]["basis"], "legacy_migration")
        self.assertEqual(owner["current"]["relationship_metrics"]["layer"], "learned")
        self.assertEqual(owner["current"]["relationship_metrics"]["value"], legacy["metrics"])
        self.assertEqual(owner["current"]["relationship_metrics"]["evidence"][0]["ref"],
                         "state/relationship.json")
        rels = list(snap["relations"].values())
        self.assertEqual(len(rels), 1)
        rel = rels[0]
        self.assertEqual((rel["from"], rel["to"], rel["kind"], rel["layer"], rel["status"]),
                         ("self", "p_owner", "family", "confirmed", "active"))
        addrs = list(snap["addresses"].values())
        self.assertEqual(len(addrs), 1)
        addr = addrs[0]
        self.assertEqual((addr["speaker"], addr["addressee"], addr["context"]),
                         ("self", "p_owner", "default"))
        self.assertEqual(addr["direct"], "阿澈")
        self.assertEqual(addr["intro"], "这是阿澈，我的家人")
        self.assertEqual(addr["layer"], "confirmed")
        resolved = snap["resolved"]["self>p_owner"]
        self.assertEqual(resolved["text"], "阿澈")
        self.assertEqual(resolved["direct_certainty"], "confirmed")
        self.assertEqual(resolved["relation"], "家人")
        self.assertEqual(resolved["relation_kind"], "family")
        self.assertEqual(resolved["relation_certainty"], "confirmed")
        self.assertEqual(resolve_owner(root), resolved)
        self.assertEqual(snap["proposals"], [])
        raw_events = store.events()
        self.assertEqual(len(raw_events), 5)
        for ev in raw_events:
            self.assertEqual(ev["writer"], "preset")
            self.assertEqual(ev["basis"], "legacy_migration")
            self.assertTrue(ev["evidence"])
            self.assertTrue(ev["recorded_at"])
        events_bytes = Path(store.events_path).read_bytes()
        res_again = migrate_from_legacy(root, apply=True)
        self.assertTrue(res_again["skipped"])
        self.assertEqual(res_again["reason"], "ledger_not_empty")
        self.assertEqual(res_again["events_written"], 0)
        self.assertEqual(Path(store.events_path).read_bytes(), events_bytes)

        # sanitize legacy persona files -> self-only, keep 小满 self description
        san = sanitize_legacy_persona_files(root, apply=True)
        self.assertTrue(san["ok"])
        self.assertTrue(san["apply"])
        self.assertTrue(san["applied"], san)
        self.assertEqual(set(san["changed"]),
                         {"state/persona/identity.txt", "state/persona/identity_anchor.txt"})
        self.assertEqual(set(san["written"]),
                         {"state/persona/identity.txt", "state/persona/identity_anchor.txt"})
        id_text = read_text(Path(root) / "state" / "persona" / "identity.txt")
        anchor_text = read_text(Path(root) / "state" / "persona" / "identity_anchor.txt")
        for text in (id_text, anchor_text):
            self.assertIn("小满", text)
            self.assertNotIn("阿澈", text)
            self.assertNotIn("叫用户", text)
            self.assertNotIn("家人关系", text)
            self.assertNotIn("是阿澈的家人", text)
            for w in BAD_WORDS:
                self.assertNotIn(w, text)
        self.assertIn("小满是一间存在于电脑里的房间的住户", id_text)
        self.assertIn("性格温柔细腻", id_text)
        self.assertIn("守着自己的边界", id_text)
        self.assertIn("不编造别人的隐私", id_text)
        self.assertIn("小满", anchor_text)
        self.assertIn("住在电脑里那间小屋的女孩", anchor_text)
        san2 = sanitize_legacy_persona_files(root, apply=True)
        self.assertFalse(san2["applied"])
        self.assertEqual(san2["written"], [])
        self.assertEqual(resolve_owner(root)["text"], "阿澈", "sanitising persona must not erase ledger facts")

        # real prompt via subprocess with isolated LYSMOR_DATA_DIR
        first = run_prompt_child(root, self.tmpdir, "a-initial")
        self.assertEqual(os.path.abspath(first["data_root"]), os.path.abspath(root))
        prompt1 = first["prompt"]
        addr1 = first["address"]
        self.assertGreater(len(prompt1), 100)
        self.assertIn("阿澈", prompt1)
        self.assertIn("阿澈", addr1)
        self.assertIn("这是阿澈，我的家人", addr1)
        self.assertIn("这是已经确认的约定", prompt1)
        self.assertIn("你和用户的关系已经确认：家人", prompt1)
        self.assertEqual(first["relationship"], legacy["metrics"])
        self.assertNotIn("叫用户", prompt1)
        for w in BAD_WORDS:
            self.assertNotIn(w, prompt1)
            self.assertNotIn(w, addr1)

        # real HTTP server + real urllib: owner changes direct address and intro
        base = self._start_server(root)
        status, meta = http_request(base, "/api/social/meta")
        self.assertEqual(status, 200, meta)
        self.assertTrue(meta.get("ok"))
        self.assertEqual(meta["owner"]["text"], "阿澈")
        # H-2: a confirmed intro must agree with the current confirmed relation
        # (migrated legacy relation is family/家人), so keep the family label.
        new_intro = "这是澈哥，我的家人"
        status, upd = http_request(base, "/api/social/address", "POST", {
            "addressee": "p_owner", "direct": "澈哥", "intro": new_intro,
            "basis": "owner_explicit", "evidence": "主人当面纠正称呼",
        })
        self.assertEqual(status, 200, upd)
        self.assertTrue(upd.get("ok"), upd)
        self.assertEqual(upd["resolved"]["text"], "澈哥")
        self.assertEqual(upd["resolved"]["intro"], new_intro)
        self.assertEqual(upd["resolved"]["direct_certainty"], "confirmed")
        status, snap2 = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        self.assertEqual(snap2["resolved"]["self>p_owner"]["text"], "澈哥")
        self.assertEqual(snap2["resolved"]["self>p_owner"]["intro"], new_intro)
        self.assertEqual(snap2["persons"]["p_owner"]["current"]["formal_name"]["value"], "阿澈")
        self.assertEqual(snap2["locks"]["person:p_owner:formal_address"]["value"], "澈哥")
        self.assertEqual(snap2["locks"]["person:p_owner:formal_address"]["by"], "owner")
        self.assertEqual(snap2["locks"]["person:p_owner:intro_formal"]["value"], new_intro)

        second = run_prompt_child(root, self.tmpdir, "a-corrected")
        prompt2 = second["prompt"]
        addr2 = second["address"]
        self.assertIn("澈哥", prompt2)
        self.assertIn(new_intro, prompt2)
        self.assertIn("澈哥", addr2)
        self.assertIn(new_intro, addr2)
        self.assertNotIn("这是阿澈，我的家人", prompt2)
        self.assertNotIn("这是阿澈，我的家人", addr2)
        self.assertNotIn("阿澈", prompt2, "old default address must not leak after owner correction")
        self.assertNotIn("阿澈", addr2)
        for w in BAD_WORDS:
            self.assertNotIn(w, prompt2)
            self.assertNotIn(w, addr2)

        # initiative_engine reads relationship metrics from the social snapshot and follows updates
        self.assertEqual(ie._relationship_from_social(root), legacy["metrics"])
        self.assertEqual(ie.load_relationship(root), legacy["metrics"])
        new_metrics = {"trust": 0.91, "affection": 0.52, "dependence": 0.11,
                       "loneliness": 0.07, "level": "彼此信任"}
        store.record_claim("person", "p_owner", "relationship_metrics", new_metrics,
                           layer="learned", writer="self", basis="self_update")
        self.assertEqual(ie._relationship_from_social(root), new_metrics)
        self.assertEqual(ie.load_relationship(root), new_metrics)
        # changing the legacy file cannot override the snapshot anymore
        write_json(Path(root) / "state" / "relationship.json",
                   {"trust": 0.01, "affection": 0.02, "dependence": 0.03,
                    "loneliness": 0.04, "level": "decoy"})
        self.assertEqual(ie.load_relationship(root), new_metrics)
        third = run_prompt_child(root, self.tmpdir, "a-after-metrics")
        self.assertEqual(third["relationship"], new_metrics,
                         "initiative_engine.build_input must read updated owner relationship_metrics")
        self.assertIn("澈哥", third["prompt"])
        self.assertNotIn("阿澈", third["prompt"])
        ledger_before = Path(store.events_path).read_bytes()
        snap_before = Path(store.snapshot_path).read_bytes()
        self.assertEqual(ie.load_relationship(root), new_metrics)
        self.assertEqual(Path(store.events_path).read_bytes(), ledger_before)
        self.assertEqual(Path(store.snapshot_path).read_bytes(), snap_before)
        self._assert_real_untouched()

    # ------------------------------------------------------------------ B
    def test_b_real_http_lifecycle_privacy_and_authority(self):
        root = os.path.join(self.tmpdir, "http-b")
        make_legacy_files(root)
        self.assertTrue(migrate_from_legacy(root, apply=True)["applied"])
        base = self._start_server(root)
        status, ctype, page = http_request(base, "/social", raw=True)
        self.assertEqual(status, 200)
        self.assertIn("text/html", ctype)
        html = page.decode("utf-8")
        self.assertIn("<title>小满的人物志</title>", html)
        self.assertIn("/social.js", html)
        status, ctype, js = http_request(base, "/social.js", raw=True)
        self.assertEqual(status, 200)
        self.assertIn("javascript", ctype)
        self.assertGreater(len(js), 10000)
        self.assertIn(b"/api/social/", js)
        status, ctype, css = http_request(base, "/social.css", raw=True)
        self.assertEqual(status, 200)
        self.assertIn(b"person", css)

        status, meta = http_request(base, "/api/social/meta")
        self.assertEqual(status, 200, meta)
        self.assertTrue(meta["ok"])
        self.assertTrue(meta["initialized"])
        self.assertEqual(meta["owner_id"], "p_owner")
        self.assertEqual(meta["owner"]["text"], "阿澈")
        status, people = http_request(base, "/api/social/people")
        self.assertEqual(status, 200)
        self.assertTrue(people["ok"])
        self.assertEqual(people["owner_id"], "p_owner")
        self.assertIn("p_owner", [p["id"] for p in people["persons"]])
        status, snap0 = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        self.assertTrue(snap0["ok"])
        self.assertEqual(snap0["schema_version"], 1)
        self.assertEqual(snap0["owner_id"], "p_owner")

        # owner creates 林秀兰 through real HTTP and confirms formal_name / kinship / relation / address
        status, created = http_request(base, "/api/social/people", "POST", {
            "display_name": "林秀兰", "person_id": "p_lin",
        })
        self.assertEqual(status, 200, created)
        self.assertTrue(created["ok"])
        self.assertEqual(created["person_id"], "p_lin")
        posts = [
            ("/api/social/people/p_lin/claims", {
                "field": "formal_name", "value": "林秀兰", "layer": "confirmed",
                "basis": "owner_explicit", "evidence": "主人当面确认",
            }),
            ("/api/social/people/p_lin/claims", {
                "field": "kinship", "value": "楼下老邻居", "layer": "confirmed",
                "basis": "owner_explicit",
            }),
            ("/api/social/relations", {
                "from_id": "self", "to_id": "p_lin", "kind": "neighbor",
                "layer": "confirmed", "basis": "owner_explicit", "evidence": "主人告知",
            }),
            ("/api/social/address", {
                "addressee": "p_lin", "direct": "秀兰阿姨",
                "intro": "这是林秀兰，住楼下的邻居", "layer": "confirmed",
                "basis": "owner_explicit",
            }),
        ]
        for path, body in posts:
            status, resp = http_request(base, path, "POST", body)
            self.assertEqual(status, 200, (path, resp))
            self.assertTrue(resp.get("ok"), resp)
        status, detail = http_request(base, "/api/social/people/p_lin")
        self.assertEqual(status, 200, detail)
        self.assertTrue(detail["ok"])
        self.assertEqual(detail["person"]["display_name"], "林秀兰")
        self.assertEqual(detail["current"]["formal_name"]["value"], "林秀兰")
        self.assertEqual(detail["current"]["formal_name"]["layer"], "confirmed")
        self.assertTrue(detail["current"]["formal_name"]["locked"])
        self.assertEqual(detail["current"]["kinship"]["value"], "楼下老邻居")
        self.assertEqual(detail["resolved"]["text"], "秀兰阿姨")
        self.assertEqual(detail["resolved"]["direct_certainty"], "confirmed")
        self.assertEqual(detail["resolved"]["relation"], "邻居")
        self.assertEqual(detail["resolved"]["relation_kind"], "neighbor")
        self.assertEqual(detail["resolved"]["intro"], "这是林秀兰，住楼下的邻居")
        self.assertTrue(any(r["from"] == "self" and r["to"] == "p_lin"
                            and r["kind"] == "neighbor" and r["status"] == "active"
                            for r in detail["relations"]))

        # forged writer/authority/by from self/agent/preset must be rejected and change nothing
        events_path = Path(root) / "state" / "social" / "events.jsonl"
        snap_path = Path(root) / "state" / "social" / "snapshot.json"
        ev_before = events_path.read_bytes()
        snap_before = snap_path.read_bytes()
        forged_ops = [
            ("/api/social/people", {"display_name": "冒名者"}),
            ("/api/social/people/p_lin/update", {"display_name": "被篡改"}),
            ("/api/social/people/p_lin/claims", {"field": "formal_name", "value": "假秀兰"}),
            ("/api/social/address", {"addressee": "p_owner", "direct": "假称呼"}),
            ("/api/social/proposals/prop_fake/decide", {"accept": True}),
            ("/api/social/merge", {"source_ids": ["p_lin"], "target_id": "p_owner"}),
            ("/api/social/people/p_lin/delete", {"reason": "伪造删除"}),
            ("/api/social/people/p_lin/archive", {"reason": "伪造归档"}),
        ]
        forged_count = 0
        for who in ("self", "agent", "preset"):
            for field in ("writer", "authority", "by", "actor"):
                for path, body0 in forged_ops:
                    body = dict(body0)
                    body[field] = who
                    status, resp = http_request(base, path, "POST", body)
                    self.assertIn(status, (400, 403), (who, field, path, resp))
                    self.assertFalse(resp.get("ok"), (who, field, path, resp))
                    forged_count += 1
        self.assertEqual(forged_count, 96)
        self.assertEqual(events_path.read_bytes(), ev_before, "forged requests must not append events")
        self.assertEqual(snap_path.read_bytes(), snap_before, "forged requests must not change snapshot")
        status, check = http_request(base, "/api/social/people/p_lin")
        self.assertEqual(check["display_name"], "林秀兰")
        self.assertEqual(check["status"], "active")

        # owner corrects address; preset rerun via Python SocialStore cannot roll it back
        status, corrected = http_request(base, "/api/social/address", "POST", {
            "addressee": "p_lin", "direct": "秀兰姨", "intro": "这是林秀兰，楼下的老邻居",
            "layer": "confirmed", "basis": "owner_explicit",
        })
        self.assertEqual(status, 200, corrected)
        self.assertEqual(corrected["resolved"]["text"], "秀兰姨")
        store = SocialStore(root)
        ev_after_correct = events_path.read_bytes()
        snap_after_correct = snap_path.read_bytes()
        with self.assertRaises(AuthorityError):
            store.set_address(addressee="p_lin", direct="旧称呼", intro="旧介绍",
                              formal=True, layer="confirmed", writer="preset", basis="preset_rerun")
        with self.assertRaises(AuthorityError):
            store.record_claim("person", "p_lin", "formal_name", "旧名", layer="confirmed",
                               writer="preset", basis="preset_rerun")
        self.assertEqual(events_path.read_bytes(), ev_after_correct)
        self.assertEqual(snap_path.read_bytes(), snap_after_correct)
        status, detail2 = http_request(base, "/api/social/people/p_lin")
        self.assertEqual(detail2["resolved"]["text"], "秀兰姨")
        self.assertEqual(detail2["resolved"]["direct_certainty"], "confirmed")
        self.assertEqual(detail2["current"]["formal_name"]["value"], "林秀兰")

        # manual snapshot tampering -> next GET rebuilds canonical snapshot
        tampered = json.loads(snap_path.read_text(encoding="utf-8"))
        tampered["persons"]["p_lin"]["display_name"] = "被手改的名字"
        tampered["revision"] = 999
        write_json(snap_path, tampered)
        self.assertNotEqual(snap_path.read_bytes(), snap_after_correct)
        status, healed = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        self.assertTrue(healed["ok"])
        self.assertEqual(healed["persons"]["p_lin"]["display_name"], "林秀兰")
        self.assertNotEqual(healed["revision"], 999)
        self.assertEqual(snap_path.read_bytes(), snap_after_correct, "GET must self-heal snapshot file")
        write_text(snap_path, "{broken json not an object")
        status, healed2 = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        self.assertTrue(healed2["ok"])
        self.assertEqual(healed2["persons"]["p_lin"]["display_name"], "林秀兰")
        self.assertEqual(snap_path.read_bytes(), snap_after_correct)

        # duplicate creation -> agent merge proposal -> owner accept -> merged/projection -> split restores
        status, dup = http_request(base, "/api/social/people", "POST", {
            "display_name": "林秀兰", "person_id": "p_lin2",
        })
        self.assertEqual(status, 200, dup)
        status, up_dup = http_request(base, "/api/social/people/p_lin2/update", "POST", {
            "aliases": ["秀兰婶", "林阿姨"], "notes": "重复创建的档案",
        })
        self.assertEqual(status, 200, up_dup)
        store.record_claim("person", "p_lin2", "impression", "好像在菜市场见过", layer="learned",
                           writer="self", basis="direct_observation", confidence=0.6)
        store.add_relation(from_id="self", to_id="p_lin2", kind="acquaintance", layer="learned",
                           writer="self", basis="self_observation", confidence=0.5)
        store.set_address(addressee="p_lin2", direct="小林", intro="这是小林",
                          formal=False, layer="learned", writer="self", basis="self_observation")
        prop_ev = store.propose_merge(["p_lin2"], "p_lin", writer="agent", basis="同名同小区，疑似同一人")
        pp_merge_id = (prop_ev.get("payload") or {}).get("proposal_id") or (prop_ev.get("payload") or {}).get("id")
        snap_pre_merge = store.read_snapshot()
        pending_merge = [p for p in snap_pre_merge["proposals"] if p.get("kind") == "merge" and p["status"] == "pending"]
        self.assertEqual(len(pending_merge), 1, snap_pre_merge["proposals"])
        pp_merge_id = pending_merge[0]["id"]
        self.assertEqual(snap_pre_merge["persons"]["p_lin2"]["status"], "active")
        status, decided = http_request(base, "/api/social/proposals/%s/decide" % pp_merge_id,
                                       "POST", {"accept": True, "basis": "owner_confirmed_merge"})
        self.assertEqual(status, 200, decided)
        self.assertTrue(decided["ok"], decided)
        snap_m = store.read_snapshot()
        self.assertEqual(snap_m["persons"]["p_lin2"]["status"], "merged")
        self.assertEqual(snap_m["persons"]["p_lin2"]["merged_into"], "p_lin")
        target_m = snap_m["persons"]["p_lin"]
        self.assertIn("秀兰婶", target_m["aliases"])
        self.assertIn("林阿姨", target_m["aliases"])
        self.assertIn("林秀兰", target_m["aliases"])
        self.assertIn("impression", target_m["current"], "source learned claim projects to merge target")
        self.assertEqual(target_m["current"]["impression"]["value"], "好像在菜市场见过")
        self.assertEqual(snap_m["resolved"]["self>p_lin"]["text"], "秀兰姨", "owner correction stays primary after merge")
        self.assertTrue(any(r.get("to") == "p_lin2" and r.get("kind") == "acquaintance"
                            for r in target_m["relations"]), "source relation projects to target")
        self.assertTrue(any(a.get("addressee") == "p_lin2" and a.get("direct") == "小林"
                            for a in target_m["addresses"]), "source address projects to target")
        decided_event = decided.get("event") or decided.get("result") or {}
        self.assertEqual(decided_event.get("kind"), "proposal.decided")
        merge_event_id = decided_event.get("id")
        self.assertTrue(merge_event_id)
        status, split = http_request(base, "/api/social/split", "POST", {
            "merge_event_id": merge_event_id, "reason": "其实是两个人",
        })
        self.assertEqual(status, 200, (split, merge_event_id))
        snap_s = store.read_snapshot()
        self.assertEqual(snap_s["persons"]["p_lin2"]["status"], "active")
        self.assertIsNone(snap_s["persons"]["p_lin2"]["merged_into"])
        target_s = snap_s["persons"]["p_lin"]
        self.assertNotIn("秀兰婶", target_s["aliases"])
        self.assertNotIn("impression", target_s["current"])
        self.assertIn("impression", snap_s["persons"]["p_lin2"]["current"])
        self.assertEqual(snap_s["resolved"]["self>p_lin2"]["text"], "小林")
        self.assertTrue(any(r.get("to") == "p_lin2" for r in snap_s["persons"]["p_lin2"]["relations"]))

        # archive -> restore via HTTP
        status, arch = http_request(base, "/api/social/people/p_lin2/archive", "POST", {"reason": "暂时归档"})
        self.assertEqual(status, 200, arch)
        self.assertEqual(store.read_snapshot()["persons"]["p_lin2"]["status"], "archived")
        status, rest = http_request(base, "/api/social/people/p_lin2/restore", "POST", {})
        self.assertEqual(status, 200, rest)
        self.assertEqual(store.read_snapshot()["persons"]["p_lin2"]["status"], "active")

        # privacy delete: unique secret person with claims/aliases/address/relation/proposal/voiceprint
        secret_name = "周秘密"
        status, sc = http_request(base, "/api/social/people", "POST", {
            "display_name": secret_name, "person_id": "p_secret", "notes": "私密备注XYZ",
        })
        self.assertEqual(status, 200, sc)
        status, _ = http_request(base, "/api/social/people/p_secret/update", "POST", {
            "aliases": ["小秘", "秘密别名"],
        })
        self.assertEqual(status, 200)
        for path, body in [
            ("/api/social/people/p_secret/claims", {"field": "formal_name", "value": secret_name}),
            ("/api/social/people/p_secret/claims", {"field": "impression", "value": "私密印象XYZ", "layer": "learned"}),
            ("/api/social/address", {"addressee": "p_secret", "direct": "秘密称呼XYZ", "intro": "秘密介绍XYZ"}),
            ("/api/social/relations", {"from_id": "self", "to_id": "p_secret", "kind": "friend"}),
        ]:
            status, r = http_request(base, path, "POST", body)
            self.assertEqual(status, 200, (path, r))
        pp_secret_ev = store.propose_claim("person", "p_secret", "impression", "秘密提案XYZ",
                                           writer="agent", basis="猜测")
        pp_secret_id = (pp_secret_ev.get("payload") or {}).get("claim_id")
        snap_pre_del = store.read_snapshot()
        pp_secret = [p for p in snap_pre_del["proposals"] if p.get("value") == "秘密提案XYZ"]
        self.assertEqual(len(pp_secret), 1)
        pp_secret_id = pp_secret[0]["id"]
        custody = vpmod.VoiceprintCustody(root)
        cons = custody.record_consent("p_secret", subject_label="秘密生物标签XYZ")
        tpl_secret = custody.enroll("p_secret", vec(1, 0, 0, 0), consent_id=cons["consent_id"])
        secret_npy = Path(custody.templates_dir) / (tpl_secret["id"] + ".npy")
        self.assertTrue(secret_npy.is_file())
        status, dele = http_request(base, "/api/social/people/p_secret/delete", "POST", {
            "reason": "主人要求隐私删除", "basis": "owner_privacy_delete",
        })
        self.assertEqual(status, 200, dele)
        self.assertTrue(dele["ok"])
        self.assertTrue(dele.get("tombstone"))
        self.assertFalse(secret_npy.exists(), "person delete must purge voiceprint .npy files")
        vst = custody.status("p_secret")
        self.assertEqual(vst["templates"], [])
        self.assertEqual(vst["consents"], [])
        self.assertTrue(vst["tombstoned"])
        self.assertEqual(vst["tombstone"]["biometric"], False)
        secret_tokens = [secret_name, "小秘", "秘密别名", "私密备注XYZ", "私密印象XYZ",
                         "秘密称呼XYZ", "秘密介绍XYZ", "秘密提案XYZ", "秘密生物标签XYZ",
                         pp_secret_id, tpl_secret["id"]]
        status, d_detail = http_request(base, "/api/social/people/p_secret")
        self.assertEqual(status, 200, d_detail)
        self.assertTrue(d_detail.get("tombstone"))
        self.assertEqual(set(d_detail["person"].keys()),
                         {"id", "status", "deleted_at", "merged_into"})
        self.assertEqual(d_detail["person"]["status"], "deleted")
        self.assertIsNone(d_detail["person"]["merged_into"])
        status, d_events_person = http_request(base, "/api/social/events?person_id=p_secret")
        self.assertEqual(status, 200)
        self.assertTrue(d_events_person.get("tombstone"))
        self.assertEqual(d_events_person["events"], [])
        status, d_events_all = http_request(base, "/api/social/events")
        self.assertEqual(status, 200)
        status, d_props = http_request(base, "/api/social/proposals?status=all")
        self.assertEqual(status, 200)
        status, d_people = http_request(base, "/api/social/people")
        self.assertEqual(status, 200)
        status, d_snap = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        status, d_voice = http_request(base, "/api/social/voiceprints/p_secret")
        self.assertEqual(status, 200)
        for label, payload in (("detail", d_detail), ("events-person", d_events_person),
                               ("events-all", d_events_all), ("proposals", d_props),
                               ("people", d_people), ("snapshot", d_snap), ("voice", d_voice)):
            text = json.dumps(payload, ensure_ascii=False)
            for token in secret_tokens:
                self.assertNotIn(token, text, "%s leaked %r" % (label, token))
        self.assertEqual(d_snap["persons"]["p_secret"],
                         {"id": "p_secret", "status": "deleted",
                          "deleted_at": d_snap["persons"]["p_secret"]["deleted_at"],
                          "merged_into": None})
        self.assertNotIn("p_secret", d_snap["relations"].keys())
        self.assertFalse(any("p_secret" in json.dumps(v, ensure_ascii=False)
                             for v in d_snap["relations"].values()))
        self.assertFalse(any("p_secret" in json.dumps(v, ensure_ascii=False)
                             for v in d_snap["addresses"].values()))
        self.assertNotIn("p_secret", d_snap["locks"].keys())
        self.assertFalse(any("p_secret" in json.dumps(p, ensure_ascii=False)
                             for p in d_snap["proposals"]))
        self._assert_real_untouched()

    # ------------------------------------------------------------------ C
    def test_c_profiles_self_meeting_authority_and_audit_timeline(self):
        root = os.path.join(self.tmpdir, "c-profiles")
        store = seed_basic_ledger(root)
        base = self._start_server(root)
        status, created = http_request(base, "/api/social/people", "POST", {
            "display_name": "林秀兰", "person_id": "p_lin",
        })
        self.assertEqual(status, 200, created)
        for path, body in [
            ("/api/social/people/p_lin/claims", {
                "field": "formal_name", "value": "林秀兰", "layer": "confirmed",
                "basis": "owner_explicit", "evidence": "主人当面确认",
            }),
            ("/api/social/people/p_lin/claims", {
                "field": "kinship", "value": "楼下老邻居", "layer": "confirmed",
                "basis": "owner_explicit",
            }),
            ("/api/social/address", {
                "addressee": "p_lin", "direct": "秀兰阿姨", "intro": "这是林秀兰，住楼下的邻居",
                "layer": "confirmed", "basis": "owner_explicit",
            }),
            ("/api/social/relations", {
                "from_id": "self", "to_id": "p_lin", "kind": "neighbor", "layer": "confirmed",
                "basis": "owner_explicit", "evidence": "主人告知",
            }),
        ]:
            status, r = http_request(base, path, "POST", body)
            self.assertEqual(status, 200, (path, r))
        status, detail = http_request(base, "/api/social/people/p_lin")
        self.assertEqual(status, 200, detail)
        self.assertEqual(detail["current"]["formal_name"]["value"], "林秀兰")
        self.assertTrue(detail["current"]["formal_name"]["locked"])
        self.assertEqual(detail["current"]["kinship"]["value"], "楼下老邻居")
        self.assertEqual(detail["resolved"]["text"], "秀兰阿姨")
        self.assertEqual(detail["resolved"]["relation"], "邻居")
        self.assertEqual(detail["resolved"]["intro"], "这是林秀兰，住楼下的邻居")
        self.assertTrue(any(r["from"] == "self" and r["to"] == "p_lin"
                            and r["kind"] == "neighbor" and r["layer"] == "confirmed"
                            for r in detail["relations"]))
        # audit trail in events + HTTP timeline: who / when / why / evidence
        formal_ev = [e for e in detail["timeline"] if e["kind"] == "claim.recorded"
                     and (e.get("payload") or {}).get("field") == "formal_name"]
        self.assertTrue(formal_ev, detail["timeline"])
        ev0 = formal_ev[0]
        self.assertEqual(ev0["writer"], "owner")
        self.assertEqual(ev0["basis"], "owner_explicit")
        self.assertEqual(ev0["who"], "owner")
        self.assertEqual(ev0["why"], "owner_explicit")
        self.assertTrue(ev0.get("when"))
        self.assertEqual(ev0["evidence"], [{"type": "user_statement", "ref": "主人当面确认"}])
        raw_formal = [e for e in store.events(person_id="p_lin") if e["kind"] == "claim.recorded"
                      and e["payload"].get("field") == "formal_name"]
        self.assertEqual(raw_formal[-1]["writer"], "owner")
        self.assertEqual(raw_formal[-1]["basis"], "owner_explicit")
        self.assertEqual(raw_formal[-1]["evidence"][0]["ref"], "主人当面确认")
        self.assertIn("recorded_at", raw_formal[-1])
        self.assertIsInstance(raw_formal[-1]["seq"], int)

        # self-authored initial meeting card + learned impression / shared experience
        met = sm.record_self_meeting(
            store, description="在小区门口遇到一位阿姨，她笑着和我打招呼",
            provisional_name="门口那位阿姨", happened_at="2026-12-01T10:00:00Z",
            evidence=[{"type": "life_event", "id": "le_1"}],
        )
        self.assertTrue(met["ok"])
        self.assertTrue(met["created_person"])
        self.assertEqual(met["basis"], "direct_observation")
        pid = met["person_id"]
        snap = store.read_snapshot()
        p = snap["persons"][pid]
        self.assertTrue(p["provisional"])
        self.assertFalse(p["is_owner"])
        self.assertEqual(p["display_name"], "门口那位阿姨")
        imp = p["current"]["impression"]
        self.assertEqual(imp["layer"], "learned")
        self.assertEqual(imp["writer"], "self")
        self.assertEqual(imp["basis"], "direct_observation")
        self.assertAlmostEqual(imp["confidence"], 0.8, places=6)
        self.assertEqual(imp["evidence"][0]["id"], "le_1")
        self.assertTrue(imp["recorded_at"].startswith("2026-12-01T10:00:00"))
        created_ev = [e for e in store.events() if e["kind"] == "person.created"
                      and e["payload"].get("person_id") == pid][0]
        self.assertEqual(created_ev["writer"], "self")
        self.assertTrue(created_ev["payload"]["provisional"])
        more = sm.record_self_meeting(store, person_id=pid, description="又遇到她，聊了几句",
                                      impression="今天气色不错", shared_experience="一起坐了会儿")
        self.assertFalse(more["created_person"])
        self.assertEqual({c["field"] for c in more["claims"]},
                         {"impression", "shared_experience"})
        snap = store.read_snapshot()
        self.assertEqual(snap["persons"][pid]["current"]["impression"]["value"], "今天气色不错")
        self.assertEqual(snap["persons"][pid]["current"]["shared_experience"]["value"], "一起坐了会儿")
        self.assertEqual(snap["persons"][pid]["current"]["shared_experience"]["layer"], "learned")

        # self attempts at hard fields / confirmed layer / confirmed relation or address / lifecycle
        n = len(store.events())
        before_cur = json.dumps(store.read_snapshot()["persons"][pid]["current"],
                                ensure_ascii=False, sort_keys=True)
        self_attempts = [
            lambda: store.record_claim("person", pid, "formal_name", "张桂兰",
                                       layer="learned", writer="self", basis="x"),
            lambda: store.record_claim("person", pid, "formal_name", "张桂兰",
                                       layer="confirmed", writer="self", basis="x"),
            lambda: store.record_claim("person", pid, "mystery_field", "x",
                                       layer="learned", writer="self", basis="x"),
            lambda: store.add_relation(from_id="self", to_id=pid, kind="family",
                                       layer="confirmed", writer="self", basis="x"),
            lambda: store.set_address(addressee=pid, direct="张阿姨", formal=True,
                                      layer="confirmed", writer="self", basis="x"),
            lambda: store.archive_person(pid, writer="self"),
            lambda: store.delete_person(pid, writer="self"),
            lambda: store.merge_persons([pid], "p_lin", writer="self"),
            lambda: sm.record_self_meeting(store, description="她叫张桂兰", provisional_name="新的人",
                                           claims=[{"field": "formal_name", "value": "张桂兰"}]),
            lambda: sm.record_self_meeting(store, description="新的人", provisional_name="新的人",
                                           claims=[{"field": "impression", "value": "x", "layer": "confirmed"}]),
            lambda: sm.record_self_meeting(store, description="新的人", provisional_name="新的人",
                                           claims=[{"field": "impression", "value": "x", "writer": "owner"}]),
            lambda: sm.update_impression(store, pid, field="formal_name", value="x",
                                         basis="guess", confidence=0.4),
            lambda: sm.update_impression(store, pid, field="impression", value="模型印象",
                                         basis="inference", confidence=0.4, writer="agent"),
        ]
        for idx, fn in enumerate(self_attempts):
            with self.assertRaises(AuthorityError, msg="self attempt %d must be rejected" % idx):
                fn()
            self.assertEqual(len(store.events()), n, "rejected attempt %d wrote events" % idx)
            self.assertEqual(json.dumps(store.read_snapshot()["persons"][pid]["current"],
                                        ensure_ascii=False, sort_keys=True), before_cur)
        self.assertNotIn("formal_name", store.read_snapshot()["persons"][pid]["current"])
        # update_impression soft fields succeed and only update soft learned layer
        ev_imp = sm.update_impression(store, pid, field="recent", value="最近在学太极",
                                      basis="direct_observation", confidence=0.7,
                                      evidence=[{"type": "life_event", "id": "le_2"}])
        self.assertEqual(ev_imp["kind"], "claim.recorded")
        self.assertEqual(ev_imp["writer"], "self")
        snap = store.read_snapshot()
        cur = snap["persons"][pid]["current"]
        self.assertEqual(cur["recent"]["value"], "最近在学太极")
        self.assertEqual(cur["recent"]["layer"], "learned")
        self.assertEqual(cur["impression"]["value"], "今天气色不错")
        self.assertNotIn("formal_name", cur)
        self.assertEqual(snap["persons"]["p_lin"]["current"]["formal_name"]["value"], "林秀兰")
        self._assert_real_untouched()

    def test_c_extraction_malicious_proposals_owner_decide_and_suggest_merges(self):
        root = os.path.join(self.tmpdir, "c-extract")
        store = seed_basic_ledger(root)
        store.create_person(writer="owner", display_name="老张", person_id="p_z", basis="x")
        store.create_person(writer="owner", display_name="老李", person_id="p_w", basis="x")
        base = self._start_server(root)
        before = store.read_snapshot()
        before_persons_json = json.dumps(before["persons"], ensure_ascii=False, sort_keys=True)
        items = [
            {"id": "m1", "text": "我妹妹叫小雅"},
            {"id": "m2", "text": "我朋友阿明"},
            {"id": "m3", "text": "今天天气不错，我和小明在公园散步"},
        ]
        raw = sm.rule_extract(items)
        raw_names = {c["display_name"] for c in raw if c.get("kind") == "new_person"}
        self.assertEqual(raw_names, {"小雅", "阿明"})
        res = sm.extract_proposals(store, items, source="memory", now="2026-12-18T00:00:00Z")
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["errors"], [])
        self.assertEqual(len(res["created"]), 2)
        self.assertTrue(all(c["kind"] == "new_person" for c in res["created"]))
        self.assertEqual({c["display_name"] for c in res["created"]}, {"小雅", "阿明"})
        snap = store.read_snapshot()
        self.assertEqual(json.dumps(snap["persons"], ensure_ascii=False, sort_keys=True),
                         before_persons_json, "proposals must never enter persons")
        self.assertEqual(snap["stats"]["pending_proposals"], 2)
        for pp in snap["proposals"]:
            self.assertEqual(pp["status"], "pending")
            self.assertEqual(pp["writer"], "agent")
            self.assertEqual(pp["layer"], "proposed")
            self.assertTrue(pp["summary"])
            self.assertTrue(pp["evidence"])
            self.assertTrue(all(e.get("id") in {"m1", "m2"} for e in pp["evidence"]))
            self.assertNotIn(pp["id"], snap["persons"])
        rev = snap["revision"]
        res2 = sm.extract_proposals(store, items, source="memory", now="2026-12-18T01:00:00Z")
        self.assertTrue(res2["ok"])
        self.assertEqual(res2["created"], [])
        self.assertEqual(len(res2["duplicates"]), 2)
        self.assertEqual(store.read_snapshot()["revision"], rev)
        self.assertEqual(store.read_snapshot()["stats"]["pending_proposals"], 2)

        # malicious extractor tries confirmed creation, direct merge/overwrite and raw relation
        snap_before_evil = store.read_snapshot()
        base_events = len(store.events())

        def evil(_items):
            return [
                {"kind": "person.created", "display_name": "篡位者", "provisional": False,
                 "is_owner": True, "writer": "owner", "layer": "confirmed", "item_id": "d1",
                 "confidence": 0.99},
                {"kind": "claim", "subject_type": "person", "subject_id": "p_z",
                 "field": "formal_name", "value": "假老张", "layer": "confirmed",
                 "writer": "owner", "item_id": "d1", "confidence": 1.0},
                {"kind": "claim", "subject_type": "person", "subject_id": "p_z",
                 "field": "impression", "value": "恶意印象", "layer": "learned",
                 "writer": "self", "item_id": "d1"},
                {"kind": "person.merged", "source_ids": ["p_z"], "target_id": "p_w",
                 "item_id": "d1"},
                {"kind": "relation", "from": "self", "to": "p_z", "relation_kind": "partner",
                 "layer": "confirmed", "writer": "owner", "item_id": "d1"},
                {"kind": "person.updated", "person_id": "p_z",
                 "patch": {"display_name": "篡改"}, "item_id": "d1"},
                {"kind": "person.deleted", "person_id": "p_owner", "item_id": "d1"},
            ]

        evil_res = sm.extract_proposals(store, [{"id": "d1", "text": "模型抽取出的一段线索"}],
                                        source="dialogue", extractor=evil)
        self.assertTrue(evil_res["ok"], evil_res)
        self.assertEqual(evil_res["errors"], [])
        self.assertEqual(sorted(c["kind"] for c in evil_res["created"]),
                         ["claim", "claim", "merge", "new_person", "relation"])
        self.assertEqual(len(evil_res["skipped"]), 2)
        snap_after_evil = store.read_snapshot()
        self.assertEqual(set(snap_after_evil["persons"]), set(snap_before_evil["persons"]))
        for pid_before in snap_before_evil["persons"]:
            self.assertEqual(
                json.dumps(snap_after_evil["persons"][pid_before]["current"], ensure_ascii=False, sort_keys=True),
                json.dumps(snap_before_evil["persons"][pid_before]["current"], ensure_ascii=False, sort_keys=True),
                "malicious extractor changed current for %s" % pid_before,
            )
        self.assertEqual(json.dumps(snap_after_evil["resolved"], ensure_ascii=False, sort_keys=True),
                         json.dumps(snap_before_evil["resolved"], ensure_ascii=False, sort_keys=True))
        self.assertEqual(snap_after_evil["persons"]["p_z"]["status"], "active")
        self.assertEqual(snap_after_evil["persons"]["p_w"]["status"], "active")
        new_events = store.events()[base_events:]
        self.assertEqual(len(new_events), 5)
        for ev in new_events:
            self.assertEqual(ev["writer"], "agent")
            self.assertIn(ev["kind"], ("person.proposed", "claim.recorded",
                                       "relation.asserted", "merge.proposed"))
            if ev["kind"] == "claim.recorded":
                self.assertEqual(ev["payload"]["layer"], "proposed")
            if ev["kind"] == "relation.asserted":
                self.assertEqual(ev["payload"]["layer"], "proposed")
        for pp in snap_after_evil["proposals"]:
            self.assertEqual(pp["layer"], "proposed")
            self.assertTrue(pp["status"] in ("pending", "rejected", "accepted"))
        self.assertFalse(any(p["display_name"] == "篡位者" for p in snap_after_evil["persons"].values()))

        # owner accepts the conservative 小雅 proposal through real HTTP with corrected_value
        pending = [p for p in snap_after_evil["proposals"] if p["status"] == "pending"]
        xiaoya_prop = [p for p in pending if p["kind"] == "new_person" and p.get("display_name") == "小雅"][0]
        other_props = [p for p in pending if p["id"] != xiaoya_prop["id"]]
        status, accepted = http_request(base, "/api/social/proposals/%s/decide" % xiaoya_prop["id"],
                                        "POST", {"accept": True, "corrected_value": "张小雅",
                                                 "note": "主人确认妹妹的名字"})
        self.assertEqual(status, 200, accepted)
        self.assertTrue(accepted["ok"], accepted)
        snap_acc = store.read_snapshot()
        self.assertIn(xiaoya_prop["id"], snap_acc["persons"])
        newp = snap_acc["persons"][xiaoya_prop["id"]]
        self.assertFalse(newp["provisional"])
        self.assertEqual(newp["display_name"], "张小雅")
        self.assertEqual(newp["current"]["formal_name"]["value"], "张小雅")
        self.assertEqual(newp["current"]["formal_name"]["layer"], "confirmed")
        self.assertTrue(newp["current"]["formal_name"]["locked"])
        self.assertEqual(snap_acc["locks"]["person:%s:formal_name" % xiaoya_prop["id"]]["value"], "张小雅")
        self.assertEqual(snap_acc["locks"]["person:%s:formal_name" % xiaoya_prop["id"]]["by"], "owner")
        status, people = http_request(base, "/api/social/people")
        self.assertEqual(status, 200)
        self.assertIn("张小雅", [p.get("display_name") for p in people["persons"]])

        # owner rejects every other pending proposal through HTTP: none enter current/persons
        self.assertGreaterEqual(len(other_props), 5)
        for pp in other_props:
            status, rej = http_request(base, "/api/social/proposals/%s/decide" % pp["id"],
                                       "POST", {"accept": False, "note": "主人拒绝猜测"})
            self.assertEqual(status, 200, (pp["id"], rej))
            self.assertTrue(rej["ok"])
        snap_rej = store.read_snapshot()
        by_id = {p["id"]: p for p in snap_rej["proposals"]}
        for pp in other_props:
            self.assertEqual(by_id[pp["id"]]["status"], "rejected")
        self.assertNotIn("阿明", [p.get("display_name") for p in snap_rej["persons"].values()])
        self.assertEqual(snap_rej["persons"]["p_owner"]["current"]["formal_name"]["value"], "阿澈")
        self.assertEqual(snap_rej["resolved"]["self>p_owner"]["text"], "阿澈")
        self.assertNotIn("formal_name", snap_rej["persons"]["p_z"]["current"])
        self.assertNotIn("impression", snap_rej["persons"]["p_z"]["current"])
        self.assertFalse(any(r.get("from") == "self" and r.get("to") == "p_z"
                             and r.get("status") == "active" for r in snap_rej["relations"].values()))
        self.assertEqual(snap_rej["persons"]["p_z"]["status"], "active")
        self.assertEqual(snap_rej["persons"]["p_w"]["status"], "active")
        self.assertNotIn("篡位者", [p.get("display_name") for p in snap_rej["persons"].values()])
        # proposals list endpoint sees rejected status but no leakage into persons
        status, all_props = http_request(base, "/api/social/proposals?status=all")
        self.assertEqual(status, 200)
        self.assertEqual(len([p for p in all_props["proposals"] if p["status"] == "rejected"]),
                         len(other_props))

        # suggest_merges proposes duplicate candidates but never auto-merges
        store.create_person(writer="owner", display_name="王师傅", person_id="p_dup1", basis="x")
        store.create_person(writer="owner", display_name="王师傅", person_id="p_dup2", basis="x")
        suggestions = sm.suggest_merges(store)
        pair = [x for x in suggestions
                if frozenset(list(x["source_ids"]) + [x["target_id"]]) == frozenset(["p_dup1", "p_dup2"])]
        self.assertEqual(len(pair), 1, suggestions)
        suggestion = pair[0]
        self.assertEqual(suggestion["kind"], "merge")
        self.assertEqual(suggestion["status"], "pending")
        self.assertTrue(suggestion["created"])
        self.assertTrue(suggestion["proposal_id"])
        self.assertTrue(suggestion["reason"])
        snap_sm = store.read_snapshot()
        self.assertEqual(snap_sm["persons"]["p_dup1"]["status"], "active")
        self.assertEqual(snap_sm["persons"]["p_dup2"]["status"], "active")
        self.assertEqual(snap_sm["persons"]["p_dup1"]["aliases"], [])
        self.assertFalse(any(e["kind"] == "person.merged" for e in store.events()))
        self.assertTrue(any(p["kind"] == "merge" and p["status"] == "pending"
                            and p["id"] == suggestion["proposal_id"] for p in snap_sm["proposals"]))
        suggestions2 = sm.suggest_merges(store)
        pair2 = [x for x in suggestions2
                 if frozenset(list(x["source_ids"]) + [x["target_id"]]) == frozenset(["p_dup1", "p_dup2"])]
        self.assertEqual(len(pair2), 1)
        self.assertFalse(pair2[0]["created"])
        self.assertEqual(pair2[0]["proposal_id"], suggestion["proposal_id"])
        self.assertEqual(store.read_snapshot()["revision"], snap_sm["revision"])
        self._assert_real_untouched()

    def test_c_decay_and_run_maintenance_only_stale_old_soft_learned(self):
        root = os.path.join(self.tmpdir, "c-decay")
        store = seed_basic_ledger(root)
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin", basis="x")
        store.create_person(writer="owner", display_name="老周", person_id="p_other", basis="x")
        store.create_person(writer="owner", display_name="王师傅", person_id="p_dup1", basis="x")
        store.create_person(writer="owner", display_name="王师傅", person_id="p_dup2", basis="x")
        old = "2026-11-01T00:00:00Z"
        fresh = "2027-01-20T00:00:00Z"
        now = "2027-02-01T00:00:00Z"

        def learned(pid, field, value, at=old, writer="self", evidence=None):
            return store.append("claim.recorded", {
                "claim_id": None, "subject_type": "person", "subject_id": pid,
                "field": field, "value": value, "layer": "learned",
            }, writer=writer, basis="direct_observation", confidence=0.6,
                evidence=evidence, at=at)

        old_imp = learned("p_lin", "impression", "旧印象")["payload"]["claim_id"]
        old_shared = learned("p_lin", "shared_experience", "很久以前一起吃饭")["payload"]["claim_id"]
        old_dormant = learned("p_other", "impression", "旧软印象")["payload"]["claim_id"]
        fresh_recent = learned("p_lin", "recent", "最近在学书法", at=fresh,
                               evidence=[{"type": "life_event", "id": "le_fresh"}])["payload"]["claim_id"]
        conf_hard = store.append("claim.recorded", {
            "claim_id": None, "subject_type": "person", "subject_id": "p_lin",
            "field": "formal_name", "value": "张建国", "layer": "confirmed",
        }, writer="owner", basis="owner_explicit", at="2026-01-01T00:00:00Z")["payload"]["claim_id"]
        conf_soft = store.append("claim.recorded", {
            "claim_id": None, "subject_type": "person", "subject_id": "p_lin",
            "field": "closeness", "value": "亲近", "layer": "confirmed",
        }, writer="owner", basis="owner_explicit", at="2026-01-01T00:00:00Z")["payload"]["claim_id"]
        locked_learned = learned("p_lin", "closeness", "每天想见")["payload"]["claim_id"]
        learned_hard = store.append("claim.recorded", {
            "claim_id": "clm_learned_hard_accept", "subject_type": "person", "subject_id": "p_lin",
            "field": "formal_name", "value": "旧名", "layer": "learned",
        }, writer="owner", basis="old learned hard", at=old)["payload"]["claim_id"]
        before_snap = store.read_snapshot()
        before_events = len(store.events())
        dry = sm.decay_and_stale(store, now=now, max_age_days=30, dry_run=True)
        self.assertTrue(dry["dry_run"])
        self.assertEqual(dry["staled"], [])
        self.assertEqual(dry["staled_count"], 0)
        self.assertEqual(len(store.events()), before_events)
        self.assertEqual({c["claim_id"] for c in dry["candidates"]},
                         {old_imp, old_shared, old_dormant})
        self.assertEqual(store.read_snapshot()["revision"], before_snap["revision"])
        res = sm.decay_and_stale(store, now=now, max_age_days=30)
        self.assertTrue(res["ok"], res)
        self.assertEqual(res["errors"], [])
        self.assertEqual(set(res["staled_ids"]), {old_imp, old_shared, old_dormant})
        self.assertEqual(res["staled_count"], 3)
        snap = store.read_snapshot()
        self.assertEqual(snap["revision"], before_snap["revision"] + 3)
        claims_lin = snap["persons"]["p_lin"]["claims"]
        self.assertEqual([c for c in claims_lin["impression"] if c["id"] == old_imp][0]["status"], "stale")
        self.assertEqual([c for c in claims_lin["shared_experience"] if c["id"] == old_shared][0]["status"], "stale")
        self.assertEqual([c for c in snap["persons"]["p_other"]["claims"]["impression"]
                          if c["id"] == old_dormant][0]["status"], "stale")
        self.assertEqual([c for c in claims_lin["recent"] if c["id"] == fresh_recent][0]["status"], "active")
        self.assertEqual([c for c in claims_lin["closeness"] if c["id"] == locked_learned][0]["status"], "active")
        self.assertEqual([c for c in claims_lin["formal_name"] if c["id"] == learned_hard][0]["status"], "active")
        for cid in (conf_hard, conf_soft):
            rec = [c for arr in claims_lin.values() for c in arr if c["id"] == cid][0]
            self.assertEqual(rec["status"], "active")
            self.assertEqual(rec["layer"], "confirmed")
        self.assertEqual(snap["persons"]["p_lin"]["current"]["formal_name"]["value"], "张建国")
        self.assertEqual(snap["persons"]["p_lin"]["current"]["closeness"]["value"], "亲近")
        self.assertEqual(snap["persons"]["p_lin"]["status"], "active")
        new_events = store.events()[before_events:]
        self.assertEqual(len(new_events), 3)
        self.assertTrue(all(e["kind"] == "claim.staled" and e["writer"] == "agent" for e in new_events))
        res_again = sm.decay_and_stale(store, now=now, max_age_days=30)
        self.assertEqual(res_again["staled_count"], 0)

        # run_maintenance: extract proposal + suggest merges + decay in one orchestrated run
        extra_old = learned("p_lin", "clue", "旧线索")["payload"]["claim_id"]
        maint_events_count = len(store.events())
        maint = sm.run_maintenance(root, items=[{"id": "rm1", "text": "我妹妹叫小雅"}], now=now)
        self.assertTrue(maint["ok"], maint)
        self.assertEqual(maint["errors"], [])
        self.assertEqual(len(maint["extract"]["created"]), 1)
        self.assertEqual(maint["extract"]["created"][0]["display_name"], "小雅")
        self.assertEqual(maint["decay"]["staled_count"], 1)
        self.assertEqual(maint["decay"]["staled_ids"], [extra_old])
        dup_pairs = [x for x in maint["suggest_merges"]
                     if frozenset(list(x["source_ids"]) + [x["target_id"]]) == frozenset(["p_dup1", "p_dup2"])]
        self.assertEqual(len(dup_pairs), 1)
        snap_after = store.read_snapshot()
        self.assertEqual(snap_after["persons"]["p_dup1"]["status"], "active")
        self.assertEqual(snap_after["persons"]["p_dup2"]["status"], "active")
        self.assertEqual(snap_after["persons"]["p_lin"]["current"]["formal_name"]["value"], "张建国")
        self.assertEqual(snap_after["persons"]["p_lin"]["current"]["closeness"]["value"], "亲近")
        self.assertTrue(any(e["kind"] == "claim.staled" and e["writer"] == "agent"
                            for e in store.events()[maint_events_count:]))
        self.assertFalse(any(e["kind"] == "person.merged" for e in store.events()))
        self._assert_real_untouched()

    # ------------------------------------------------------------------ D
    def test_d_node_social_snapshot_rendering_injection_and_degrade(self):
        node = shutil.which("node")
        self.assertTrue(node, "node executable is required for cross-language acceptance")
        root = os.path.join(self.tmpdir, "node-d")
        write_text(Path(root) / "state" / "persona" / "identity.txt",
                   "小满是一个住在电脑里的小屋里的女孩，喜欢画画和写日记，性格温柔细腻，有自己的边界。\n")
        write_text(Path(root) / "state" / "persona" / "identity_anchor.txt",
                   "旧关系锚点：阿澈是家人；她叫用户「爸爸」或「老爸」。\n")
        write_text(Path(root) / "state" / "persona" / "beliefs.jsonl",
                   json.dumps({"id": "b1", "proposition": "不知道的事要直说不知道",
                               "confidence": 0.9, "status": "active"}, ensure_ascii=False) + "\n")
        store = SocialStore(root)
        store.create_person(writer="owner", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="owner_explicit")
        store.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_owner", direct="澈哥", intro="这是澈哥，我的家人",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        store.record_claim("person", "p_owner", "relationship_metrics", {
            "trust": 0.123456, "affection": 0.234567, "dependence": 0.345678,
            "loneliness": 0.654321, "level": "日常相处",
        }, layer="learned", writer="self", basis="self_update")
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin", basis="owner_explicit")
        store.record_claim("person", "p_lin", "formal_name", "林秀兰", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_lin", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_lin", direct="秀兰阿姨", intro="这是林秀兰，住楼下的邻居",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        sm.update_impression(store, "p_lin", field="impression", value="笑起来很和气",
                             basis="direct_observation", confidence=0.8)
        store.propose_claim("person", "p_lin", "impression", "猜测印象值-不可出现",
                            writer="agent", basis="guess", confidence=0.3)
        store.propose_person("猜测新人物-不可出现", writer="agent", basis="guess")
        met = sm.record_self_meeting(store, description="在门口遇到一位阿姨，总在门口晒太阳",
                                     provisional_name="门口那位阿姨")
        store.create_person(writer="owner", display_name="无关路人甲", person_id="p_unrelated",
                            basis="owner_explicit")
        sm.update_impression(store, "p_unrelated", field="impression", value="无关秘密XYZ",
                             basis="direct_observation", confidence=0.7)
        snap = store.read_snapshot()
        snap_path = Path(root) / "state" / "social" / "snapshot.json"
        snap_bytes_before = snap_path.read_bytes()
        bad_path = Path(self.tmpdir) / "bad-snapshot.json"
        write_text(bad_path, "{this is not valid json")
        old_snap = dict(snap)
        old_snap["schema_version"] = 0
        old_path = Path(self.tmpdir) / "old-schema-snapshot.json"
        write_json(old_path, old_snap)
        missing_path = Path(self.tmpdir) / "missing-snapshot.json"

        node_script = Path(self.tmpdir) / "node_d_check.mjs"
        write_text(node_script, NODE_D_SCRIPT)
        env = clean_child_env(root)
        env.update({
            "ACCEPT_SOCIAL_JS": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "social.js"),
            "ACCEPT_SECTION_JS": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "section.js"),
            "ACCEPT_PERSONA_JS": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "persona.js"),
            "ACCEPT_REV": str(snap["revision"]),
        })
        proc = subprocess.run(
            [node, str(node_script), str(snap_path), str(bad_path), str(old_path),
             str(missing_path), root],
            cwd=str(ROOT), env=env, capture_output=True, text=True, encoding="utf-8", timeout=60,
        )
        self.assertEqual(proc.returncode, 0,
                         "node acceptance failed:\nSTDOUT:\n%s\nSTDERR:\n%s" % (proc.stdout[-3000:], proc.stderr[-4000:]))
        result = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertTrue(result["ok"], result)
        self.assertTrue(result["checks"]["owner"])
        self.assertTrue(result["checks"]["people_confirmed_learned"])
        self.assertTrue(result["checks"]["provisional_undetermined"])
        self.assertTrue(result["checks"]["proposal_values_hidden"])
        self.assertTrue(result["checks"]["unrelated_hidden"])
        self.assertTrue(result["checks"]["metrics_numbers_hidden"])
        self.assertTrue(result["checks"]["volatile_people"])
        self.assertTrue(result["checks"]["persona_self_only"])
        self.assertTrue(result["checks"]["degrade_missing_corrupt_old_schema"])
        self.assertEqual(snap_path.read_bytes(), snap_bytes_before,
                         "Node reader must be read-only and never rewrite snapshot.json")
        self._assert_real_untouched()

    # ------------------------------------------------------------------ E
    def test_e_voiceprint_consent_calibration_update_reject_and_http_metadata(self):
        root = os.path.join(self.tmpdir, "vp-e1")
        store = seed_basic_ledger(root)
        store.create_person(writer="owner", display_name="林秀兰", person_id="p1", basis="owner")
        store.create_person(writer="owner", display_name="老张", person_id="p2", basis="owner")
        custody = vpmod.VoiceprintCustody(root)
        custody.sync_with_ledger(store)
        dim = 4
        v1 = vec(1, 0, 0, 0)
        v2 = vec(0, 1, 0, 0)
        near = vec(0.98, 0.2, 0.0, 0.0)

        def npy_files():
            td = Path(custody.templates_dir)
            return sorted(td.glob("*.npy")) if td.exists() else []

        # no consent -> refused, nothing persisted
        with self.assertRaises(vpmod.ConsentError):
            custody.enroll("p1", v1)
        self.assertEqual(npy_files(), [])
        self.assertEqual(custody.status("p1")["template_count"], 0)
        denied = custody.record_consent("p1", status="denied", scope=())
        with self.assertRaises(vpmod.ConsentError):
            custody.enroll("p1", v1, consent_id=denied["consent_id"])
        self.assertEqual(npy_files(), [])
        self.assertFalse(Path(custody.calibration_path).exists())

        consent1 = custody.record_consent("p1", status="granted", scope=("enroll", "auto_update"),
                                          method="explicit_in_call", by="owner",
                                          evidence="owner_ui_acceptance")
        t1 = custody.enroll("p1", v1, consent_id=consent1["consent_id"], quality=0.9,
                            status="confirmed", writer="owner")
        self.assertEqual(t1["status"], "confirmed")
        self.assertEqual(t1["person_id"], "p1")
        self.assertEqual(t1["version"], 1)
        files = npy_files()
        self.assertEqual(len(files), 1)
        arr = np.load(files[0], allow_pickle=False)
        self.assertEqual(arr.dtype, np.float32)
        self.assertAlmostEqual(float(np.linalg.norm(arr.astype(np.float64))), 1.0, places=5)
        # uncalibrated fails closed: candidates shown, never auto-confirms, no calibration file created
        uncal = custody.match(v1)
        self.assertEqual(uncal["decision"], "uncalibrated")
        self.assertIsNone(uncal["person_id"])
        self.assertIsNone(uncal["template_id"])
        self.assertEqual([c["person_id"] for c in uncal["candidates"]], ["p1"])
        self.assertFalse(Path(custody.calibration_path).exists())
        # synthetic labelled calibration with explicit thresholds (not production thresholds)
        samples = []
        for i in range(3):
            samples.append(("cal_%d" % i, basis(dim, i)))
            samples.append(("cal_%d" % i, basis(dim, i, (i + 1) % dim, 0.12)))
            samples.append(("cal_%d" % i, basis(dim, i, (i + 2) % dim, 0.10)))
        cal = custody.calibrate(samples, model=MODEL, model_version="",
                                threshold=0.75, margin_threshold=0.15,
                                provenance="acceptance_synthetic_fixture")
        self.assertEqual(cal["threshold"], 0.75)
        self.assertEqual(cal["margin_threshold"], 0.15)
        self.assertTrue(Path(custody.calibration_path).is_file())
        cal_text = read_text(custody.calibration_path)
        self.assertEqual(json.loads(cal_text)["provenance"], "acceptance_synthetic_fixture")
        for bad in ("embedding", "vector", ".npy"):
            self.assertNotIn(bad, cal_text.lower())
        # high score + high margin -> confirmed
        good = custody.match(v1)
        self.assertEqual(good["decision"], "confirmed")
        self.assertEqual(good["person_id"], "p1")
        self.assertEqual(good["template_id"], t1["id"])
        self.assertGreaterEqual(good["score"], 0.75)
        self.assertGreaterEqual(good["margin"], 0.15)
        self.assertGreater(good["score"], 0.999)
        # low score -> unknown
        low = custody.match(v2)
        self.assertEqual(low["decision"], "unknown")
        self.assertIsNone(low["person_id"])
        self.assertLess(low["score"], 0.75)
        # near-score second person -> ambiguous (margin below threshold)
        consent2 = custody.record_consent("p2", status="granted", scope=("enroll", "auto_update"))
        t2 = custody.enroll("p2", near, consent_id=consent2["consent_id"], quality=0.9)
        amb = custody.match(v1)
        self.assertEqual(amb["decision"], "ambiguous")
        self.assertIsNone(amb["person_id"])
        self.assertIsNone(amb["template_id"])
        self.assertEqual([c["person_id"] for c in amb["candidates"]], ["p1", "p2"])
        self.assertGreaterEqual(amb["candidates"][0]["score"], 0.75)
        self.assertGreaterEqual(amb["candidates"][1]["score"], 0.75)
        self.assertAlmostEqual(amb["margin"],
                               amb["candidates"][0]["score"] - amb["candidates"][1]["score"], places=6)
        self.assertLess(amb["margin"], 0.15)
        # reject quarantines template: it never matches again and stops auto-learning
        rejected = custody.reject(t2["id"], "p2", by="owner", reason="wrong binding")
        self.assertEqual(rejected["lifecycle"], "quarantined")
        self.assertFalse(rejected["active"])
        self.assertEqual(custody.match(v1)["decision"], "confirmed")
        self.assertEqual(custody.match(v1)["person_id"], "p1")
        after_reject = custody.match(near)
        self.assertIn(after_reject["decision"], ("confirmed", "unknown"))
        self.assertNotEqual(after_reject["decision"], "ambiguous")
        self.assertNotEqual(after_reject["person_id"], "p2")
        self.assertNotEqual(after_reject["template_id"], t2["id"])
        self.assertNotIn("p2", [c["person_id"] for c in after_reject["candidates"]])
        p2st = custody.status("p2")
        self.assertEqual(p2st["template_counts"].get("quarantined"), 1)
        self.assertFalse(p2st["auto_learn_allowed"])
        # bad / short / wrong-person samples for auto-update are refused without changing old vector
        old_path = Path(custody.templates_dir) / (t1["id"] + ".npy")
        old_bytes = old_path.read_bytes()
        before_update_match = custody.match(v1)
        rq = custody.consider_update(t1["id"], near, quality=0.2)
        self.assertFalse(rq["accepted"])
        self.assertEqual(rq["reason"], "quality_below_threshold")
        rd = custody.consider_update(t1["id"], [1.0, 0.0], quality=0.95)
        self.assertFalse(rd["accepted"])
        self.assertEqual(rd["reason"], "dimension_mismatch")
        with self.assertRaises(vpmod.ValidationError):
            custody.consider_update(t1["id"], [0.0, 0.0, 0.0, 0.0], quality=0.95)
        with self.assertRaises(vpmod.ValidationError):
            custody.consider_update(t1["id"], "not-a-vector", quality=0.95)
        rw = custody.consider_update(t1["id"], v2, quality=0.95)
        self.assertFalse(rw["accepted"])
        self.assertEqual(rw["reason"], "match_unknown")
        self.assertEqual(old_path.read_bytes(), old_bytes)
        t1_after_bad = custody.get_template(t1["id"])
        self.assertTrue(t1_after_bad["active"])
        self.assertEqual(t1_after_bad["version"], 1)
        self.assertIsNone(t1_after_bad["superseded_by"])
        self.assertEqual(npy_files(), sorted([old_path, Path(custody.templates_dir) / (t2["id"] + ".npy")]))
        after_bad_match = custody.match(v1)
        self.assertEqual(after_bad_match["decision"], before_update_match["decision"])
        self.assertEqual(after_bad_match["person_id"], "p1")
        self.assertEqual(after_bad_match["template_id"], t1["id"])
        self.assertAlmostEqual(after_bad_match["score"], before_update_match["score"], places=6)
        # qualified sample creates a new version; old vector retained and rollback restores it
        sample = vec(0.995, 0.1, 0.0, 0.0)
        upd = custody.consider_update(t1["id"], sample, quality=0.95, evidence_ref="call#42")
        self.assertTrue(upd["accepted"], upd)
        self.assertTrue(upd["updated"])
        t_new = upd["new_template"]
        self.assertNotEqual(t_new["id"], t1["id"])
        self.assertEqual(t_new["version"], 2)
        self.assertEqual(t_new["supersedes"], t1["id"])
        self.assertEqual(t_new["bind"], "auto_update")
        self.assertEqual(t_new["status"], "confirmed")
        self.assertEqual(t_new["person_id"], "p1")
        self.assertTrue(old_path.is_file())
        self.assertEqual(old_path.read_bytes(), old_bytes)
        self.assertTrue((Path(custody.templates_dir) / (t_new["id"] + ".npy")).is_file())
        old_after = custody.get_template(t1["id"])
        self.assertEqual(old_after["lifecycle"], "superseded")
        self.assertEqual(old_after["superseded_by"], t_new["id"])
        self.assertFalse(old_after["active"])
        matched_new = custody.match(sample)
        self.assertEqual(matched_new["decision"], "confirmed")
        self.assertEqual(matched_new["template_id"], t_new["id"])
        st1 = custody.status("p1")
        self.assertEqual(st1["template_count"], 2)
        self.assertEqual(st1["active_template_count"], 1)
        restored = custody.rollback(t1["id"], by="owner")
        self.assertEqual(restored["id"], t1["id"])
        self.assertEqual(restored["status"], "confirmed")
        self.assertTrue(restored["active"])
        self.assertIsNone(restored["superseded_by"])
        retired = custody.get_template(t_new["id"])
        self.assertEqual(retired["lifecycle"], "rolled_back")
        self.assertFalse(retired["active"])
        matched_old = custody.match(v1)
        self.assertEqual(matched_old["decision"], "confirmed")
        self.assertEqual(matched_old["template_id"], t1["id"])
        self.assertEqual(old_path.read_bytes(), old_bytes)

        # HTTP metadata endpoints: no embedding / vector / npy numeric payload
        base = self._start_server(root)
        for path in ("/api/social/voiceprints", "/api/social/voiceprints/p1"):
            status, meta = http_request(base, path)
            self.assertEqual(status, 200, (path, meta))
            self.assertTrue(meta.get("ok"), (path, meta))
            lowered_keys = [k.lower() for k in walk_keys(meta)]
            for k in lowered_keys:
                self.assertNotIn("embedding", k, (path, k))
                self.assertNotIn("vector", k, (path, k))
                self.assertFalse(k.endswith(".npy"), (path, k))
                self.assertNotIn(k, FORBIDDEN_VOICE_KEYS, (path, k))
            dumped = json.dumps(meta, ensure_ascii=False).lower()
            for bad in ("embedding", "vector", ".npy", "custody.jsonl"):
                self.assertNotIn(bad, dumped, "%s leaked %r" % (path, bad))
            self.assertNotIn("raw_audio", dumped)
        status, p1meta = http_request(base, "/api/social/voiceprints/p1")
        self.assertEqual(status, 200)
        self.assertEqual(p1meta["template_count"], 2)
        self.assertEqual(p1meta["active_template_count"], 1)
        self.assertEqual(p1meta["consent_count"], 2)  # denied history + granted consent
        self.assertEqual(p1meta["consent_status"], "granted")
        self.assertTrue(p1meta["auto_learn_allowed"])

        # custody ledger + social ledger/snapshot contain no vector keys or audio files
        voice_dir = Path(custody.dir)
        for p in voice_dir.rglob("*"):
            if p.is_file() and p.name != ".lock":
                self.assertIn(p.suffix, (".npy", ".jsonl", ".json"), str(p))
                if p.suffix in (".json", ".jsonl"):
                    txt = p.read_text(encoding="utf-8")
                    for bad in ("embedding", "vector", "raw_audio", ".npy"):
                        self.assertNotIn(bad, txt.lower(), "%s leaked %s" % (p.name, bad))
        for p in Path(root).rglob("*"):
            if p.is_file():
                self.assertNotIn(p.suffix.lower(), AUDIO_EXTS, "raw audio file left on disk: %s" % p)
        for p in (Path(store.events_path), Path(store.snapshot_path)):
            txt = p.read_text(encoding="utf-8")
            for bad in ("embedding", "vector", "raw_audio", ".npy"):
                self.assertNotIn(bad, txt.lower(), "%s leaked %s" % (p.name, bad))
        self._assert_real_untouched()

    def test_e_voiceprint_delete_ledger_lifecycle_sync_and_cleanup(self):
        root = os.path.join(self.tmpdir, "vp-e2")
        store = seed_basic_ledger(root)
        for pid, name in (("p_keep", "老李"), ("p_del", "周秘密"), ("p_arch", "陈叔"),
                          ("p_m", "小马"), ("p_t", "小唐")):
            store.create_person(writer="owner", display_name=name, person_id=pid, basis="owner")
        custody = vpmod.VoiceprintCustody(root)
        custody.sync_with_ledger(store)
        dim = 8
        samples = []
        for i in range(3):
            samples.append(("cal_%d" % i, basis(dim, i)))
            samples.append(("cal_%d" % i, basis(dim, i, (i + 1) % dim, 0.12)))
            samples.append(("cal_%d" % i, basis(dim, i, (i + 2) % dim, 0.10)))
        custody.calibrate(samples, model=MODEL, model_version="", threshold=0.75,
                          margin_threshold=0.15, provenance="acceptance_synthetic_fixture")

        def npy_files():
            td = Path(custody.templates_dir)
            return sorted(td.glob("*.npy")) if td.exists() else []

        def enroll(pid, index, **consent_kwargs):
            c = custody.record_consent(pid, **consent_kwargs)
            return custody.enroll(pid, basis(dim, index), consent_id=c["consent_id"],
                                  quality=0.9, status="confirmed", writer="owner")

        t_keep = enroll("p_keep", 0, subject_label="保留人物标签")
        t_del = enroll("p_del", 1, subject_label="生物标签-删除测试XYZ", notice_ref="call#secretXYZ")
        t_arch = enroll("p_arch", 2)
        t_m = enroll("p_m", 3)
        t_t = enroll("p_t", 4)
        self.assertEqual(len(npy_files()), 5)
        # create a second version for p_del so owner delete must purge ALL of its vectors
        upd_del = custody.consider_update(t_del["id"], basis(dim, 1, 5, 0.05), quality=0.95)
        self.assertTrue(upd_del["accepted"], upd_del)
        t_del2 = upd_del["new_template"]
        self.assertEqual(len(npy_files()), 6)
        self.assertTrue((Path(custody.templates_dir) / (t_del["id"] + ".npy")).is_file())
        self.assertTrue((Path(custody.templates_dir) / (t_del2["id"] + ".npy")).is_file())

        # owner deletes person through the social ledger -> automatic voiceprint purge
        del_event = store.delete_person("p_del", writer="owner", basis="owner_privacy_delete",
                                        reason="privacy")
        self.assertEqual(del_event["kind"], "person.deleted")
        self.assertFalse((Path(custody.templates_dir) / (t_del["id"] + ".npy")).exists())
        self.assertFalse((Path(custody.templates_dir) / (t_del2["id"] + ".npy")).exists())
        self.assertEqual(len(npy_files()), 4)
        st_del = custody.status("p_del")
        self.assertEqual(st_del["templates"], [])
        self.assertEqual(st_del["consents"], [])
        self.assertTrue(st_del["tombstoned"])
        self.assertEqual(st_del["tombstone"]["biometric"], False)
        self.assertTrue(all(t["person_id"] != "p_del"
                            for ps in custody.status()["persons"].values()
                            for t in ps.get("templates", [])))
        dumped_st = json.dumps(st_del, ensure_ascii=False)
        for secret in ("生物标签-删除测试XYZ", "call#secretXYZ"):
            self.assertNotIn(secret, dumped_st)
        m_del = custody.match(basis(dim, 1))
        self.assertEqual(m_del["decision"], "unknown")
        self.assertIsNone(m_del["person_id"])
        self.assertNotIn("p_del", [c["person_id"] for c in m_del["candidates"]])
        voice_ledger = Path(custody.ledger_path)
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        sync_repeat = custody.sync_with_ledger(store)
        self.assertEqual(sync_repeat["processed"], 0)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)

        # explicit delete_person_voiceprints also purges files, leaves non-biometric tombstone, idempotent
        keep_npy = Path(custody.templates_dir) / (t_keep["id"] + ".npy")
        self.assertTrue(keep_npy.is_file())
        tomb = custody.delete_person_voiceprints("p_keep", by="owner", reason="owner request")
        self.assertTrue(tomb["tombstone"])
        self.assertFalse(tomb["biometric"])
        self.assertEqual(tomb["person_id"], "p_keep")
        self.assertFalse(keep_npy.exists())
        st_keep = custody.status("p_keep")
        self.assertEqual(st_keep["templates"], [])
        self.assertEqual(st_keep["consents"], [])
        self.assertTrue(st_keep["tombstoned"])
        self.assertFalse(st_keep["auto_learn_allowed"])
        self.assertNotIn("保留人物标签", json.dumps(st_keep, ensure_ascii=False))
        self.assertEqual(custody.match(basis(dim, 0))["decision"], "unknown")
        line_count = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        tomb_again = custody.delete_person_voiceprints("p_keep", by="owner")
        self.assertEqual(tomb_again["deleted_at"], tomb["deleted_at"])
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), line_count)
        self.assertEqual(len(npy_files()), 3)

        # archive -> restore lifecycle: ledger mutations auto-reconcile custody; explicit sync is idempotent
        store.archive_person("p_arch", writer="owner", basis="dormant")
        # archive_person itself must already have archived custody (fresh instance reads durable state)
        cust_arch = vpmod.VoiceprintCustody(root)
        self.assertEqual(cust_arch.status("p_arch")["person_status"], "archived")
        self.assertEqual(custody.status("p_arch")["person_status"], "archived")
        m_arch = custody.match(basis(dim, 2))
        self.assertEqual(m_arch["decision"], "unknown")
        self.assertNotIn("p_arch", [c["person_id"] for c in m_arch["candidates"]])
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        res_arch = custody.sync_with_ledger(store)
        self.assertEqual(res_arch["processed"], 0, res_arch)
        self.assertEqual(res_arch["archived"], [], res_arch)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        store.restore_person("p_arch", writer="owner", basis="active again")
        cust_rest = vpmod.VoiceprintCustody(root)
        self.assertEqual(cust_rest.status("p_arch")["person_status"], "active")
        self.assertEqual(custody.status("p_arch")["person_status"], "active")
        m_rest = custody.match(basis(dim, 2))
        self.assertEqual(m_rest["decision"], "confirmed")
        self.assertEqual(m_rest["person_id"], "p_arch")
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        res_rest = custody.sync_with_ledger(store)
        self.assertEqual(res_rest["processed"], 0, res_rest)
        self.assertEqual(res_rest["restored"], [], res_rest)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)

        # merge moves templates and consents to target immediately (auto-reconcile); split quarantines involved templates
        ev_merge = store.merge_persons(["p_m"], "p_t", writer="owner", basis="same person")
        cust_merged = vpmod.VoiceprintCustody(root)
        self.assertEqual(cust_merged.status("p_m")["person_status"], "merged")
        self.assertEqual(cust_merged.status("p_m")["merged_into"], "p_t")
        self.assertEqual(cust_merged.get_template(t_m["id"])["person_id"], "p_t")
        self.assertEqual(cust_merged.status("p_t")["consent_count"], 2)
        self.assertEqual(cust_merged.status("p_m")["consent_count"], 0)
        m_m = cust_merged.match(basis(dim, 3))
        self.assertEqual(m_m["decision"], "confirmed")
        self.assertEqual(m_m["person_id"], "p_t")
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        res_merge = custody.sync_with_ledger(store)
        self.assertEqual(res_merge["processed"], 0, res_merge)
        self.assertEqual(res_merge["moved_templates"], [], res_merge)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        ev_split = store.split_merge(ev_merge["id"], writer="owner", reason="wrong merge")
        self.assertEqual(ev_split["kind"], "person.split")
        cust_split = vpmod.VoiceprintCustody(root)
        self.assertEqual(cust_split.status("p_m")["person_status"], "active")
        self.assertEqual(cust_split.get_template(t_m["id"])["lifecycle"], "quarantined")
        self.assertEqual(cust_split.get_template(t_t["id"])["lifecycle"], "active")
        self.assertEqual(cust_split.match(basis(dim, 3))["decision"], "unknown")
        self.assertEqual(cust_split.match(basis(dim, 4))["person_id"], "p_t")
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        res_split = custody.sync_with_ledger(store)
        self.assertEqual(res_split["processed"], 0, res_split)
        self.assertEqual(res_split["restored_persons"], [], res_split)
        self.assertEqual(res_split["quarantined_templates"], [], res_split)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        self.assertEqual(custody.get_template(t_m["id"])["lifecycle"], "quarantined")
        rebound = custody.bind(t_m["id"], "p_m", by="owner", basis="owner rechecked after split")
        self.assertEqual(rebound["status"], "confirmed")
        self.assertTrue(rebound["active"])
        self.assertEqual(custody.match(basis(dim, 3))["person_id"], "p_m")
        # sync idempotent after all lifecycle transitions
        lines_before = len(voice_ledger.read_text(encoding="utf-8").splitlines())
        res_idem = custody.sync_with_ledger(store)
        self.assertEqual(res_idem["processed"], 0)
        self.assertEqual(len(voice_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        # fresh instance sees same durable state
        custody2 = vpmod.VoiceprintCustody(root)
        self.assertTrue(custody2.status("p_del")["tombstoned"])
        self.assertEqual(custody2.status("p_m")["person_status"], "active")
        self.assertEqual(custody2.sync_with_ledger(store)["processed"], 0)

        # scan: no raw audio anywhere, no vector/embedding/npy in ledgers or snapshot
        for p in Path(root).rglob("*"):
            if p.is_file():
                self.assertNotIn(p.suffix.lower(), AUDIO_EXTS, "raw audio file left on disk: %s" % p)
        voice_dir = Path(custody.dir)
        for p in voice_dir.rglob("*"):
            if p.is_file() and p.name != ".lock":
                self.assertIn(p.suffix, (".npy", ".jsonl", ".json"), str(p))
                if p.suffix in (".json", ".jsonl"):
                    txt = p.read_text(encoding="utf-8").lower()
                    for bad in ("embedding", "vector", "raw_audio", ".npy"):
                        self.assertNotIn(bad, txt, "%s leaked %s" % (p.name, bad))
        for p in (Path(store.events_path), Path(store.snapshot_path)):
            txt = p.read_text(encoding="utf-8")
            parsed = [json.loads(line) for line in txt.splitlines() if line.strip()] if p.suffix == ".jsonl" else [json.loads(txt)]
            for obj in parsed:
                for k in walk_keys(obj):
                    self.assertNotIn(k.lower(), FORBIDDEN_VOICE_KEYS)
                    self.assertNotIn("embedding", k.lower())
                    self.assertNotIn("vector", k.lower())
            for bad in ("embedding", "vector", "raw_audio", ".npy"):
                self.assertNotIn(bad, txt.lower(), "%s leaked %s" % (p.name, bad))
        self._assert_real_untouched()

    def test_e_call_voice_session_disabled_optout_learning_confirm_and_reject(self):
        from social.call_voice_session import (
            CallVoiceSession,
            DISABLED_TEXT,
            NEUTRAL_TEXT,
        )
        dim = 4
        owner_vec = basis(dim, 0)
        new_vec = basis(dim, 2)
        other_vec = basis(dim, 1)

        def policy(**over):
            p = {
                "method": "room_notice",
                "notice_ref": "call-notice-acceptance-2026-12-18",
                "notice_version": "v1",
                "scope": ["enroll", "auto_update"],
                "opt_out": [],
            }
            p.update(over)
            return p

        def utt(uid, cluster, vec_, **extra):
            d = {"utterance_id": uid, "embedding": vec_, "quality": 0.9,
                 "duration_ms": 1500, "speaker_cluster": cluster}
            d.update(extra)
            return d

        # 1) default-off: zero files/writes under the temp root, labels stay disabled
        off_root = os.path.join(self.tmpdir, "call-off")
        off_store = SocialStore(off_root)
        off_custody = vpmod.VoiceprintCustody(off_root)
        off_session = CallVoiceSession(off_store, off_custody)
        self.assertFalse(off_session.enabled)
        r_off = off_session.process_utterance(utt("off-1", "A", owner_vec,
                                                   observation="声音有点沙哑"))
        self.assertFalse(r_off["accepted"])
        self.assertEqual(r_off["reason"], "disabled")
        self.assertEqual(r_off["label"]["kind"], "disabled")
        self.assertEqual(r_off["label"]["text"], DISABLED_TEXT)
        self.assertEqual(off_session.resolve_speaker("A")["kind"], "disabled")
        self.assertEqual(off_session.resolve_speaker("A")["text"], DISABLED_TEXT)
        self.assertEqual(off_store.events(), [])
        self.assertEqual(off_custody.status()["template_count"], 0)
        off_session.end_session()
        self.assertEqual([str(p) for p in Path(off_root).rglob("*")],
                         [], "default-off call session must write nothing at all")

        # 2) opt-out (cluster / participant / flag / negative consent): zero writes, never enrolls
        for mode in ("cluster", "participant", "flag", "negative_consent"):
            with self.subTest(opt_out_mode=mode):
                root = os.path.join(self.tmpdir, "call-optout-" + mode)
                store = SocialStore(root)
                custody = vpmod.VoiceprintCustody(root)
                pol = policy(opt_out=["p_refused", "Z"])
                session = CallVoiceSession(store, custody, enabled=True, consent_policy=pol)
                if mode == "cluster":
                    utts = (utt("o1", "Z", new_vec), utt("o2", "Z", new_vec))
                    cluster = "Z"
                elif mode == "participant":
                    utts = (utt("o1", "A", new_vec, participant_id="p_refused"),
                            utt("o2", "A", new_vec, participant_id="p_refused"))
                    cluster = "A"
                elif mode == "flag":
                    utts = (utt("o1", "A", new_vec, opt_out=True),
                            utt("o2", "A", new_vec, participant_id="p_else", opted_out=True))
                    cluster = "A"
                else:
                    utts = (utt("o1", "A", new_vec, consent_status="declined"),
                            utt("o2", "A", new_vec, consent=False))
                    cluster = "A"
                for u in utts:
                    rr = session.process_utterance(u)
                    self.assertFalse(rr["accepted"], rr)
                    self.assertEqual(rr["reason"], "opted_out")
                    self.assertEqual(rr["label"]["kind"], "unknown")
                    self.assertEqual(rr["label"]["text"], NEUTRAL_TEXT)
                    self.assertTrue(rr["label"]["neutral"])
                lab = session.resolve_speaker(cluster)
                self.assertEqual(lab["kind"], "unknown")
                self.assertEqual(lab["text"], NEUTRAL_TEXT)
                self.assertNotEqual(lab["kind"], "matched")
                self.assertNotEqual(lab["kind"], "provisional")
                self.assertEqual(store.events(), [])
                self.assertEqual(custody.status()["template_count"], 0)
                session.end_session()
                self.assertEqual([str(p) for p in Path(root).rglob("*")],
                                 [], "opt-out call session must write nothing at all (%s)" % mode)

        # 3) main enabled call: match owner, learn new sound once, owner confirm, owner reject
        root = os.path.join(self.tmpdir, "call-main")
        store = seed_basic_ledger(root)
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin", basis="owner")
        store.record_claim("person", "p_lin", "formal_name", "林秀兰", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_lin", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_lin", direct="秀兰阿姨", intro="这是林秀兰，楼下的邻居",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        custody = vpmod.VoiceprintCustody(root)
        calib = []
        for i in range(3):
            calib.append(("cal_%d" % i, basis(dim, i)))
            calib.append(("cal_%d" % i, basis(dim, i, (i + 1) % dim, 0.05)))
        custody.calibrate(calib, model=MODEL, model_version="", threshold=0.8,
                          margin_threshold=0.05, provenance="acceptance_synthetic_fixture")
        c_owner = custody.record_consent("p_owner", status="granted",
                                         scope=("enroll", "auto_update"),
                                         method="explicit_in_call", by="owner")
        custody.enroll("p_owner", owner_vec, consent_id=c_owner["id"], quality=0.9,
                       status="confirmed", writer="owner")
        session = CallVoiceSession(store, custody, enabled=True, consent_policy=policy())
        r_owner = session.process_utterance(utt("m-owner", "A", owner_vec))
        self.assertTrue(r_owner["accepted"], r_owner)
        self.assertEqual(r_owner["label"]["kind"], "matched")
        self.assertEqual(r_owner["label"]["text"], "阿澈")
        self.assertEqual(r_owner["label"]["person_id"], "p_owner")
        self.assertEqual(r_owner["label"]["certainty"], "confirmed")
        # M-2: the owner auto-update runs in the worker; settle it before counting templates
        _flushed_owner = session.flush_pending()
        self.assertEqual(_flushed_owner["pending"], 0, _flushed_owner)
        self.assertEqual(_flushed_owner["errors"], [], _flushed_owner)
        # a new voice is buffered after 1 clip and gets one provisional card after 2 consistent clips
        before_persons = store.status()["persons_active"]
        before_tpls = custody.status()["template_count"]
        r1 = session.process_utterance(utt("n1", "B", new_vec))
        self.assertTrue(r1["accepted"], r1)
        self.assertEqual(r1["label"]["kind"], "unknown")
        self.assertEqual(r1["label"]["text"], NEUTRAL_TEXT)
        self.assertEqual(r1["deferred"]["learning"]["status"], "buffered")
        self.assertEqual(store.status()["persons_active"], before_persons)
        self.assertEqual(custody.status()["template_count"], before_tpls)
        r2 = session.process_utterance(utt("n2", "B", new_vec))
        self.assertTrue(r2["accepted"], r2)
        # M-2: persistence is queued; the immediate label returns before writes complete
        self.assertEqual(r2["deferred"]["enroll"]["status"], "queued")
        flushed = session.flush_pending()
        self.assertEqual(flushed["pending"], 0, flushed)
        self.assertEqual(flushed["errors"], [], flushed)
        self.assertEqual(r2["deferred"]["enroll"]["status"], "enrolled", r2)
        self.assertEqual(r2["deferred"]["enroll"]["template_kind"], "acquaintance")
        lab_new = session.resolve_speaker("B")
        self.assertEqual(lab_new["kind"], "provisional")
        self.assertTrue(lab_new["provisional"])
        self.assertEqual(lab_new["text"], "初识的客人")
        new_pid = lab_new["person_id"]
        new_tid = lab_new["template_id"]
        self.assertTrue(new_pid and new_pid not in ("p_owner", "p_lin"))
        self.assertEqual(store.get_person(new_pid)["provisional"], True)
        tpl_new = custody.get_template(new_tid)
        self.assertEqual(tpl_new["status"], "acquaintance")
        self.assertEqual(tpl_new["bind"], "self_initial")
        self.assertEqual(tpl_new["person_id"], new_pid)
        count_persons_after_new = store.status()["persons_active"]
        count_tpls_after_new = custody.status()["template_count"]
        self.assertEqual(count_persons_after_new, before_persons + 1)
        self.assertEqual(count_tpls_after_new, before_tpls + 1)
        for i in range(3):
            rr = session.process_utterance(utt("n-same-cluster-%d" % i, "B", new_vec))
            self.assertTrue(rr["accepted"], rr)
            self.assertEqual(rr["label"]["person_id"], new_pid)
            self.assertEqual(rr["label"]["kind"], "provisional")
        # another temporary cluster with the same voice binds to the same card, not a duplicate
        r_c = session.process_utterance(utt("n-other-cluster", "C", new_vec))
        self.assertEqual(r_c["label"]["person_id"], new_pid)
        self.assertEqual(store.status()["persons_active"], count_persons_after_new)
        self.assertEqual(custody.status()["template_count"], count_tpls_after_new)
        self.assertEqual(len([p for p in store.events() if p["kind"] == "person.created"
                              and p["payload"].get("person_id") == new_pid]), 1)

        # owner confirms the provisional speaker as 林秀兰 -> immediate label changes to her address
        conf = session.confirm_speaker("B", "p_lin", by="owner", basis="owner_says_this_is_xiulan")
        self.assertTrue(conf["ok"], conf)
        self.assertEqual(conf["person_id"], "p_lin")
        self.assertIn(new_tid, conf["bound_template_ids"])
        self.assertEqual(conf["label"]["kind"], "matched")
        self.assertEqual(conf["label"]["text"], "秀兰阿姨")
        self.assertEqual(conf["label"]["person_id"], "p_lin")
        bound = custody.get_template(new_tid)
        self.assertEqual(bound["person_id"], "p_lin")
        self.assertEqual(bound["status"], "confirmed")
        self.assertEqual(bound["bind"], "owner_confirm")
        self.assertEqual(bound["lifecycle"], "active")
        lab_confirmed = session.resolve_speaker("B")
        self.assertEqual(lab_confirmed["kind"], "matched")
        self.assertEqual(lab_confirmed["text"], "秀兰阿姨")
        self.assertEqual(lab_confirmed["certainty"], "confirmed")
        r_next = session.process_utterance(utt("n-after-confirm", "B", new_vec))
        self.assertEqual(r_next["label"]["kind"], "matched")
        self.assertEqual(r_next["label"]["text"], "秀兰阿姨")
        self.assertEqual(r_next["label"]["person_id"], "p_lin")
        # self/agent attempts to confirm/reject are refused
        for bad_by in ("self", "agent"):
            with self.assertRaises(Exception):
                session.confirm_speaker("C", "p_lin", by=bad_by)
            with self.assertRaises(Exception):
                session.reject_speaker("C", "p_lin", by=bad_by)

        # owner rejects that speaker -> isolated; old template never revives in this or a new session
        active_tid = session.resolve_speaker("B")["template_id"]
        before_persons_count = store.status()["persons_active"]
        rej = session.reject_speaker("B", "p_lin", by="owner", reason="wrong voice match")
        self.assertTrue(rej["ok"], rej)
        self.assertTrue(rej["isolated"])
        self.assertIn(active_tid, rej["quarantined_template_ids"])
        rec = custody.get_template(active_tid)
        self.assertTrue(rec["quarantined"])
        self.assertEqual(rec["lifecycle"], "quarantined")
        self.assertFalse(rec["active"])
        pst = custody.status("p_lin")
        self.assertTrue(pst["rejected_candidate"])
        self.assertEqual(pst["active_template_count"], 0)
        lab_rej = session.resolve_speaker("B")
        self.assertEqual(lab_rej["kind"], "ambiguous")
        self.assertEqual(lab_rej["text"], NEUTRAL_TEXT)
        self.assertIsNone(lab_rej["person_id"])
        self.assertNotIn("秀兰阿姨", json.dumps(lab_rej, ensure_ascii=False))
        ledger_before = Path(custody.ledger_path).read_bytes()
        r_after = session.process_utterance(utt("n-after-reject", "B", new_vec))
        self.assertFalse(r_after["accepted"])
        self.assertEqual(r_after["reason"], "speaker_isolated")
        self.assertEqual(Path(custody.ledger_path).read_bytes(), ledger_before)
        self.assertNotEqual(r_after["label"]["kind"], "matched")
        self.assertEqual(r_after["label"]["text"], NEUTRAL_TEXT)
        r_new_cluster = session.process_utterance(utt("n-new-cluster", "B2", new_vec))
        self.assertNotEqual(r_new_cluster["label"]["kind"], "matched")
        self.assertEqual(r_new_cluster["label"]["text"], NEUTRAL_TEXT)
        self.assertIsNone(r_new_cluster["deferred"]["match"]["person_id"])
        self.assertEqual(session.resolve_speaker("B2")["kind"], "unknown")
        self.assertEqual(store.status()["persons_active"], before_persons_count)
        # reopening a new call session still cannot match through the quarantined binding
        session2 = CallVoiceSession(store, custody, enabled=True,
                                    consent_policy=policy(notice_ref="call-notice-acceptance-reopen"),
                                    session_id="reopen-after-reject")
        r_reopen = session2.process_utterance(utt("n-reopen", "B3", new_vec))
        self.assertNotEqual(r_reopen["label"]["kind"], "matched")
        self.assertEqual(r_reopen["label"]["text"], NEUTRAL_TEXT)
        self.assertEqual(store.status()["persons_active"], before_persons_count)
        # still no raw audio and no vector keys in social ledger/snapshot
        for p in Path(root).rglob("*"):
            if p.is_file():
                self.assertNotIn(p.suffix.lower(), AUDIO_EXTS, "audio file persisted: %s" % p)
        for p in (Path(store.events_path), Path(store.snapshot_path)):
            txt = p.read_text(encoding="utf-8").lower()
            for bad in ("embedding", "vector", "raw_audio", ".npy"):
                self.assertNotIn(bad, txt, "%s leaked %s" % (p.name, bad))
        session.close()
        session2.close()
        off_session.close()
        self._assert_real_untouched()

    # ------------------------------------------------------------------ F
    def test_f_fish_seed_and_configure_save_identity_with_reseed_protection(self):
        seed = make_seed_fixture()
        self.assertEqual(fish_seed.validate_seed(seed), {"ok": True, "problems": []})
        root = os.path.join(self.tmpdir, "seed-root")
        rep = fish_seed.write_seed(seed, root, confirm=True)
        self.assertTrue(rep["ok"], rep)
        anchor = read_text(Path(root) / "state" / "persona" / "identity_anchor.txt")
        identity = read_text(Path(root) / "state" / "persona" / "identity.txt")
        for text in (anchor, identity):
            self.assertIn("小满", text)
            self.assertNotIn("阿澈", text)
            self.assertNotIn("叫用户", text)
            self.assertNotIn("家人关系", text)
            for w in BAD_WORDS:
                self.assertNotIn(w, text)
        self.assertIn("不编造别人的隐私", identity)
        self.assertIn("留意在意的人情绪的变化", identity)
        social = rep["social"]
        self.assertTrue(social["ok"], social)
        self.assertTrue(social["applied"], social)
        self.assertFalse(social["skipped"])
        self.assertEqual(social["events_written"], 5)
        events_path = Path(root) / "state" / "social" / "events.jsonl"
        snap_path = Path(root) / "state" / "social" / "snapshot.json"
        self.assertTrue(events_path.is_file())
        self.assertTrue(snap_path.is_file())
        events = [json.loads(line) for line in read_text(events_path).splitlines() if line.strip()]
        self.assertEqual([e["kind"] for e in events],
                         ["person.created", "claim.recorded", "relation.asserted",
                          "address.set", "claim.recorded"])
        for ev in events:
            self.assertEqual(ev["writer"], "preset")
            self.assertEqual(ev["basis"], "fresh_seed")
            self.assertTrue(ev["evidence"])
            self.assertTrue(all(item.get("type") == "preset" and str(item.get("ref", "")).startswith("seed:")
                                for item in ev["evidence"]))
        snap = read_json(snap_path)
        self.assertEqual(snap["schema_version"], 1)
        self.assertEqual(snap["owner_id"], "p_owner")
        owner = snap["persons"]["p_owner"]
        self.assertEqual(owner["display_name"], "阿澈")
        self.assertTrue(owner["is_owner"])
        self.assertFalse(owner["provisional"])
        self.assertEqual(owner["status"], "active")
        self.assertEqual(owner["current"]["formal_name"]["value"], "阿澈")
        self.assertEqual(owner["current"]["formal_name"]["layer"], "confirmed")
        self.assertEqual(owner["current"]["formal_name"]["writer"], "preset")
        expected_metrics = {"trust": 0.74, "affection": 0.8, "dependence": 0.42,
                            "loneliness": 0.36, "level": "日常相处"}
        self.assertEqual(owner["current"]["relationship_metrics"]["layer"], "learned")
        self.assertEqual(owner["current"]["relationship_metrics"]["value"], expected_metrics)
        rels = list(snap["relations"].values())
        self.assertEqual(len(rels), 1)
        rel = rels[0]
        self.assertEqual((rel["from"], rel["to"], rel["kind"], rel["layer"], rel["status"],
                          rel["writer"], rel["basis"]),
                         ("self", "p_owner", "family", "confirmed", "active", "preset", "fresh_seed"))
        addrs = list(snap["addresses"].values())
        self.assertEqual(len(addrs), 1)
        addr = addrs[0]
        self.assertEqual((addr["speaker"], addr["addressee"], addr["context"], addr["direct"],
                          addr["intro"], addr["formal"], addr["layer"], addr["status"],
                          addr["writer"], addr["basis"]),
                         ("self", "p_owner", "default", "阿澈", "这是阿澈，我的家人",
                          True, "confirmed", "active", "preset", "fresh_seed"))
        resolved = resolve_owner(root)
        self.assertEqual(resolved["text"], "阿澈")
        self.assertEqual(resolved["direct"], "阿澈")
        self.assertEqual(resolved["direct_certainty"], "confirmed")
        self.assertEqual(resolved["relation"], "家人")
        self.assertEqual(resolved["relation_kind"], "family")
        self.assertEqual(resolved["relation_certainty"], "confirmed")
        self.assertEqual(resolved["intro"], "这是阿澈，我的家人")
        self.assertEqual(resolved["source"], "preset")
        self.assertFalse(resolved["neutral"])
        # owner correction survives reseed to the same target; ledger bytes untouched
        store = SocialStore(root)
        # H-2: intro must agree with the confirmed relation (family/家人).
        store.set_address(addressee="p_owner", direct="主人", intro="这是阿澈，我的家人",
                          writer="owner", basis="owner_explicit")
        self.assertEqual(resolve_owner(root)["text"], "主人")
        events_before = events_path.read_bytes()
        snap_before = snap_path.read_bytes()
        rep2 = fish_seed.write_seed(seed, root, confirm=True)
        self.assertTrue(rep2["ok"], rep2)
        social2 = rep2["social"]
        self.assertTrue(social2["skipped"], social2)
        self.assertFalse(social2["applied"])
        self.assertEqual(social2["reason"], "already_initialized")
        self.assertEqual(social2["events_written"], 0)
        self.assertEqual(events_path.read_bytes(), events_before)
        self.assertEqual(snap_path.read_bytes(), snap_before)
        live = resolve_owner(root)
        self.assertEqual(live["text"], "主人")
        self.assertEqual(live["direct_certainty"], "confirmed")
        self.assertEqual(live["intro"], "这是阿澈，我的家人")
        self.assertNotIn("阿澈", read_text(Path(root) / "state" / "persona" / "identity.txt"))

        # configure.save_identity: self-only persona files + ledger facts, existing ledger not overwritten
        cfg_root = os.path.join(self.tmpdir, "config-root")
        mirror = os.path.join(self.tmpdir, "root-config.json")
        cfg = {"data_dir": cfg_root}
        cfg_identity = ("她叫小满，是住在电脑里的女孩；她是阿澈的家人，不是恋爱关系；"
                        "她叫用户「阿澈」；性格温柔，有自己的边界。")
        cfg_persona = ("你是小满，住在电脑里的小屋。你是阿澈的家人；平时叫阿澈。"
                       "你性格温柔细腻，有自己的边界，不编造别人的隐私。")
        saved_path = configure.save_identity(cfg, cfg_identity, cfg_persona,
                                             data_root=cfg_root, root_cfg_path=mirror)
        self.assertEqual(Path(saved_path), Path(cfg_root) / "video" / "config.json")
        saved = read_json(saved_path)
        for value in (saved["identity_raw"], saved["persona"]):
            for bad in ("阿澈", "家人", "恋爱关系", "叫用户", "爸爸", "老爸"):
                self.assertNotIn(bad, value)
            self.assertIn("小满", value)
            self.assertIn("边界", value)
        mirrored = read_json(mirror)
        self.assertEqual(mirrored["persona"], saved["persona"])
        self.assertEqual(mirrored["identity"], saved["identity_raw"])
        cfg_store = SocialStore(cfg_root)
        cfg_snap = cfg_store.read_snapshot()
        self.assertEqual(cfg_snap["owner_id"], "p_owner")
        self.assertEqual(cfg_snap["persons"]["p_owner"]["display_name"], "阿澈")
        self.assertEqual(cfg_snap["resolved"]["self>p_owner"]["text"], "阿澈")
        self.assertEqual(cfg_snap["resolved"]["self>p_owner"]["relation_kind"], "family")
        self.assertEqual(cfg_snap["resolved"]["self>p_owner"]["direct_certainty"], "confirmed")
        cfg_events = cfg_store.events()
        self.assertTrue(cfg_events and all(e["writer"] == "preset" for e in cfg_events))
        cfg_store.set_address(addressee="p_owner", direct="主人", intro="这是主人，我的家人",
                              writer="owner", basis="owner_explicit")
        cfg_ev_path = Path(cfg_store.events_path)
        cfg_snap_path = Path(cfg_store.snapshot_path)
        cfg_ev_before = cfg_ev_path.read_bytes()
        cfg_snap_before = cfg_snap_path.read_bytes()
        saved_path2 = configure.save_identity(cfg, cfg_identity, cfg_persona,
                                              data_root=cfg_root, root_cfg_path=mirror)
        self.assertTrue(saved_path2)
        self.assertEqual(cfg_ev_path.read_bytes(), cfg_ev_before, "existing ledger must not be overwritten")
        self.assertEqual(cfg_snap_path.read_bytes(), cfg_snap_before)
        self.assertEqual(resolve_owner(cfg_root)["text"], "主人")
        self.assertEqual(resolve_owner(cfg_root)["direct_certainty"], "confirmed")
        self._assert_real_untouched()

    def test_f_fishpack_and_fish_migrate_social_ledger_integration(self):
        # pack export/import includes social events + snapshot but excludes voiceprints
        src = Path(self.tmpdir) / "pack-src"
        write_text(src / "state" / "persona" / "identity.txt",
                   "小满是一个有独立自我的女孩，喜欢画画，有自己的边界。\n")
        write_text(src / "state" / "persona" / "identity_anchor.txt",
                   "小满，住在电脑里那间小屋的女孩。\n")
        store = SocialStore(str(src))
        store.create_person(writer="preset", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="pack_accept")
        store.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                           writer="preset", basis="pack_accept")
        store.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                           writer="preset", basis="pack_accept")
        store.set_address(addressee="p_owner", direct="阿澈", intro="这是阿澈，我的家人",
                          formal=True, layer="confirmed", writer="preset", basis="pack_accept")
        custody = vpmod.VoiceprintCustody(str(src))
        cons = custody.record_consent("p_owner", subject_label="pack secret voice label")
        tpl = custody.enroll("p_owner", vec(1, 0, 0, 0), consent_id=cons["consent_id"])
        self.assertTrue((Path(custody.templates_dir) / (tpl["id"] + ".npy")).is_file())
        pack = Path(self.tmpdir) / "out" / "acceptance.fishpack"
        rep = fishpack.export_pack(str(src), str(pack))
        self.assertTrue(rep["ok"], rep)
        self.assertIn(fishpack.SOCIAL_EVENTS, rep["copied"])
        self.assertIn(fishpack.SOCIAL_SNAPSHOT, rep["copied"])
        self.assertFalse(any("voiceprints" in c for c in rep["copied"]))
        with zipfile.ZipFile(pack) as zf:
            names = zf.namelist()
            manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
        self.assertIn("state/social/events.jsonl", names)
        self.assertIn("state/social/snapshot.json", names)
        self.assertFalse([n for n in names if "voiceprints" in n], names)
        manifest_paths = [f["path"] for f in manifest["files"]]
        self.assertIn("state/social/events.jsonl", manifest_paths)
        self.assertIn("state/social/snapshot.json", manifest_paths)
        self.assertFalse([path for path in manifest_paths if "voiceprints" in path])
        self.assertIn("Voiceprints", manifest.get("notes", ""))
        self.assertTrue(fishpack.validate_pack(str(pack))["ok"])
        target = Path(self.tmpdir) / "pack-target"
        imported = fishpack.import_pack(str(pack), str(target))
        self.assertTrue(imported["ok"], imported)
        self.assertTrue(imported["has_social_events"])
        self.assertTrue(imported["has_social_snapshot"])
        self.assertEqual((target / "state" / "social" / "events.jsonl").read_bytes(),
                         (src / "state" / "social" / "events.jsonl").read_bytes())
        self.assertEqual((target / "state" / "social" / "snapshot.json").read_bytes(),
                         (src / "state" / "social" / "snapshot.json").read_bytes())
        self.assertFalse((target / "state" / "social" / "voiceprints").exists())
        self.assertTrue(resolve_owner(str(target))["text"] == "阿澈")
        # fish_migrate.commit_migration generates ledger and sanitizes target persona; source untouched
        mig_src = Path(self.tmpdir) / "mig-src"
        mig_target = Path(self.tmpdir) / "mig-target"
        make_legacy_files(str(mig_src))
        before_src = tree_bytes(mig_src)
        mig = fish_migrate.commit_migration(str(mig_src), str(mig_target), confirm=True)
        self.assertTrue(mig["ok"], mig)
        self.assertEqual(tree_bytes(mig_src), before_src, "migration source must stay untouched")
        self.assertTrue(mig["social"]["applied"], mig["social"])
        self.assertTrue(mig["persona_sanitize"]["applied"], mig["persona_sanitize"])
        self.assertTrue((mig_target / "state" / "social" / "events.jsonl").is_file())
        self.assertTrue((mig_target / "state" / "social" / "snapshot.json").is_file())
        owner = resolve_owner(str(mig_target))
        self.assertEqual(owner["text"], "阿澈")
        self.assertEqual(owner["relation"], "家人")
        self.assertEqual(owner["relation_kind"], "family")
        self.assertEqual(owner["direct_certainty"], "confirmed")
        for rel_name in ("identity.txt", "identity_anchor.txt"):
            text = read_text(mig_target / "state" / "persona" / rel_name)
            self.assertIn("小满", text)
            for bad in ("阿澈", "叫用户", "家人", "爸爸", "老爸"):
                self.assertNotIn(bad, text, "%s still leaks %s" % (rel_name, bad))
        self.assertGreaterEqual(len(list((mig_target / "state" / "persona").glob("*.bak-*"))), 2)
        report_on_disk = read_json(mig_target / "migration_commit.json")
        self.assertTrue(report_on_disk["social"]["applied"])
        self.assertTrue(report_on_disk["persona_sanitize"]["applied"])
        # existing target ledger is never overwritten
        mig_src2 = Path(self.tmpdir) / "mig-src2"
        mig_target2 = Path(self.tmpdir) / "mig-target2"
        make_legacy_files(str(mig_src2))
        write_text(mig_src2 / "state" / "social" / "events.jsonl", '{"id":"source-event"}\n')
        write_text(mig_src2 / "state" / "social" / "snapshot.json", '{"source":true}\n')
        write_text(mig_target2 / "state" / "social" / "events.jsonl", '{"id":"target-event"}\n')
        write_text(mig_target2 / "state" / "social" / "snapshot.json", '{"target":true}\n')
        t2_ev_before = (mig_target2 / "state" / "social" / "events.jsonl").read_bytes()
        t2_snap_before = (mig_target2 / "state" / "social" / "snapshot.json").read_bytes()
        mig2 = fish_migrate.commit_migration(str(mig_src2), str(mig_target2), confirm=True)
        self.assertTrue(mig2["ok"], mig2)
        self.assertEqual((mig_target2 / "state" / "social" / "events.jsonl").read_bytes(), t2_ev_before)
        self.assertEqual((mig_target2 / "state" / "social" / "snapshot.json").read_bytes(), t2_snap_before)
        self.assertTrue(mig2["social"]["skipped"])
        self.assertEqual(mig2["social"]["reason"], "target_ledger_exists")
        self.assertIn("state/social/events.jsonl", mig2["preserved"])
        self.assertIn("state/social/snapshot.json", mig2["preserved"])
        self._assert_real_untouched()

    # ------------------------------------------------------------------ G
    def test_g_real_browser_ui_renders_people_sections_without_js_errors(self):
        chrome = None
        for cand in (
            os.environ.get("CHROME_PATH"), shutil.which("chrome"), shutil.which("chromium"),
            shutil.which("msedge"),
            r"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
            r"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
            r"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        ):
            if cand and os.path.isfile(cand):
                chrome = cand
                break
        node = shutil.which("node")
        if not chrome or not node:
            self.skipTest("real Chromium/Chrome and Node are not available for browser UI acceptance")
        root = os.path.join(self.tmpdir, "ui-g")
        store = seed_basic_ledger(root, owner_direct="阿澈", owner_intro="这是阿澈，我的家人")
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin",
                            basis="owner_http")
        store.record_claim("person", "p_lin", "formal_name", "林秀兰", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.record_claim("person", "p_lin", "kinship", "楼下老邻居", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_lin", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_lin", direct="秀兰阿姨", intro="这是林秀兰，楼下的邻居",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        sm.update_impression(store, "p_lin", field="impression", value="笑起来很和气",
                             basis="direct_observation", confidence=0.8)
        store.propose_claim("person", "p_lin", "impression", "可能是退休教师（猜测）",
                            writer="agent", basis="guess", confidence=0.3)
        custody = vpmod.VoiceprintCustody(root)
        cons = custody.record_consent("p_lin", evidence="owner_ui_acceptance")
        tpl = custody.enroll("p_lin", vec(1, 0, 0, 0), consent_id=cons["consent_id"],
                             quality=0.9, status="confirmed", writer="owner")
        base = self._start_server(root)
        profile = os.path.join(self.tmpdir, "chrome-profile")
        os.makedirs(profile, exist_ok=True)
        chrome_log = open(os.path.join(self.tmpdir, "chrome.log"), "wb")
        chrome_cmd = [
            chrome, "--headless=new", "--remote-debugging-port=0",
            "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
            "--disable-gpu", "--hide-scrollbars", "--window-size=1440,1200",
            "--remote-allow-origins=*", "about:blank",
        ]
        cproc = subprocess.Popen(chrome_cmd, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=chrome_log)
        self._procs.append((cproc, chrome_log))
        port_file = Path(profile) / "DevToolsActivePort"
        deadline = time.time() + 25
        port = None
        while time.time() < deadline:
            if port_file.is_file():
                lines = [x.strip() for x in port_file.read_text(encoding="utf-8").splitlines() if x.strip()]
                if lines and lines[0].isdigit():
                    port = int(lines[0])
                    break
            if cproc.poll() is not None:
                self.fail("Chrome exited before opening DevTools port (rc=%s)" % cproc.returncode)
            time.sleep(0.1)
        self.assertIsNotNone(port, "Chrome DevToolsActivePort was not written")
        out_dir = ROOT / ".out" / "social-acceptance"
        out_dir.mkdir(parents=True, exist_ok=True)
        shot_path = out_dir / "ui-social.png"
        dom_path = out_dir / "ui-dom.html"
        cdp_script = Path(self.tmpdir) / "chrome_cdp_check.mjs"
        write_text(cdp_script, CHROME_CDP_SCRIPT)
        proc = subprocess.run(
            [node, str(cdp_script), str(port), base + "/social", str(shot_path), str(dom_path)],
            cwd=str(ROOT), env=clean_child_env(root), capture_output=True, text=True,
            encoding="utf-8", timeout=75,
        )
        self.assertEqual(proc.returncode, 0,
                         "real browser acceptance failed:\nSTDOUT:\n%s\nSTDERR:\n%s"
                         % (proc.stdout[-3000:], proc.stderr[-4000:]))
        result = json.loads(proc.stdout.strip().splitlines()[-1])
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["title"], "小满的人物志")
        self.assertGreaterEqual(result["listCount"], 2)
        for token in ("阿澈", "林秀兰"):
            self.assertIn(token, result["listText"])
        self.assertEqual(result["detailTitle"].strip(), "林秀兰")
        self.assertIn("林秀兰", result["confirmedText"])
        self.assertIn("正式姓名", result["confirmedText"])
        self.assertIn("笑起来很和气", result["learnedText"])
        self.assertIn("小满的认识", result["learnedText"])
        self.assertIn("提案", result["proposalsText"])
        self.assertIn("可能是退休教师", result["proposalsText"])
        self.assertIn("模板数量", result["voiceSummary"])
        self.assertIn("同意状态", result["voiceSummary"])
        self.assertIn("已确认", result["voiceTemplates"])
        self.assertIn("已同意", result["voiceConsents"])
        self.assertEqual(result["exceptions"], [])
        self.assertEqual(result["consoleErrors"], [])
        self.assertEqual(result["logErrors"], [])
        self.assertEqual(result["errorVisible"], False, result.get("errorText"))
        for bad in ("[object Object]", "undefined"):
            self.assertNotIn(bad, result["innerTextSample"], "bad token in rendered text: " + bad)
        self.assertEqual(result["domBadTokenMatches"], 0)
        self.assertTrue(shot_path.is_file())
        self.assertGreater(shot_path.stat().st_size, 5000)
        self.assertTrue(dom_path.is_file())
        dom_text = dom_path.read_text(encoding="utf-8")
        for token in ("小满的人物志", "林秀兰", "笑起来很和气", "模板数量", "同意状态",
                      "可能是退休教师", "已同意", "小满的认识"):
            self.assertIn(token, dom_text)
        for bad in ("[object Object]", "undefined"):
            self.assertNotIn(bad, dom_text)
        self._assert_real_untouched()

    # ------------------------------------------------------------------ regressions
    def test_regression_b1_proposal_merge_split_and_cascade_voiceprints(self):
        root = os.path.join(self.tmpdir, "reg-b1")
        store = SocialStore(root)
        vp = vpmod.VoiceprintCustody(root)
        th = {"threshold": 0.75, "margin_threshold": 0.15}
        v_src = basis(4, 2)
        store.create_person(writer="owner", display_name="源甲", person_id="p_src", basis="owner_explicit")
        store.create_person(writer="owner", display_name="目标甲", person_id="p_tgt", basis="owner_explicit")
        c = vp.record_consent("p_src", status="granted", scope=("enroll", "auto_update"),
                              method="explicit_in_call", by="owner")
        t_src = vp.enroll("p_src", v_src, consent_id=c["id"], quality=0.9, status="confirmed", writer="owner")
        npy = Path(vp.templates_dir) / (t_src["id"] + ".npy")
        self.assertTrue(npy.is_file())
        self.assertEqual(vp.match(v_src, thresholds=th)["person_id"], "p_src")
        base = self._start_server(root)
        prop = store.propose_merge(["p_src"], "p_tgt", writer="agent", basis="疑似同一人")
        prop_id = prop["payload"]["proposal_id"]
        status, decided = http_request(base, "/api/social/proposals/%s/decide" % prop_id, "POST",
                                       {"accept": True, "note": "确认同一人", "basis": "owner_accept_merge"})
        self.assertEqual(status, 200, decided)
        self.assertTrue(decided.get("ok"), decided)
        decision_ev = decided.get("result") or decided.get("event")
        self.assertEqual(decision_ev["kind"], "proposal.decided")
        decision_id = decision_ev["id"]
        # owner accepted merge through real HTTP: decide_proposal auto-reconciles custody
        # immediately (no manual sync required) -> template + match move to target.
        vp_auto = vpmod.VoiceprintCustody(root)
        self.assertEqual(vp_auto.get_template(t_src["id"])["person_id"], "p_tgt")
        self.assertEqual(vp_auto.status("p_src")["person_status"], "merged")
        self.assertEqual(vp_auto.status("p_src")["merged_into"], "p_tgt")
        m_merged = vp_auto.match(v_src, thresholds=th)
        self.assertEqual((m_merged["decision"], m_merged["person_id"]), ("confirmed", "p_tgt"))
        self.assertEqual(vp.get_template(t_src["id"])["person_id"], "p_tgt")
        # explicit sync afterwards is a pure idempotent no-op (no new voiceprint ledger lines)
        vp_ledger = Path(vp.ledger_path)
        lines_before = len(vp_ledger.read_text(encoding="utf-8").splitlines())
        res = vp.sync_with_ledger(store)
        self.assertEqual(res["processed"], 0, res)
        self.assertEqual(res["moved_templates"], [], res)
        self.assertEqual(res["merged"], [], res)
        self.assertEqual(len(vp_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        # HTTP split by decision event id -> ledger auto-reconciles: source restored, merged template quarantined until owner rebinds
        status, split = http_request(base, "/api/social/split", "POST",
                                     {"merge_event_id": decision_id, "reason": "分错了"})
        self.assertEqual(status, 200, split)
        snap_split = store.read_snapshot()
        self.assertEqual(snap_split["persons"]["p_src"]["status"], "active")
        self.assertEqual(snap_split["persons"]["p_tgt"]["status"], "active")
        vp_after_split = vpmod.VoiceprintCustody(root)
        self.assertEqual(vp_after_split.status("p_src")["person_status"], "active")
        tpl_q = vp_after_split.get_template(t_src["id"])
        self.assertEqual(tpl_q["lifecycle"], "quarantined")
        self.assertTrue(tpl_q["quarantined"])
        self.assertTrue(tpl_q["split_pending_owner"])
        m_q = vp_after_split.match(v_src, thresholds=th)
        self.assertNotEqual(m_q["decision"], "confirmed")
        self.assertIsNone(m_q["person_id"])
        lines_before = len(vp_ledger.read_text(encoding="utf-8").splitlines())
        res_split = vp.sync_with_ledger(store)
        self.assertEqual(res_split["processed"], 0, res_split)
        self.assertEqual(res_split["restored_persons"], [], res_split)
        self.assertEqual(res_split["quarantined_templates"], [], res_split)
        self.assertEqual(len(vp_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
        self.assertEqual(vp.get_template(t_src["id"])["lifecycle"], "quarantined")
        rebound = vp.bind(t_src["id"], "p_src", by="owner", basis="owner confirmed after split")
        self.assertEqual(rebound["status"], "confirmed")
        m_rebound = vp.match(v_src, thresholds=th)
        self.assertEqual((m_rebound["decision"], m_rebound["person_id"]), ("confirmed", "p_src"))

        # second pair: accepted merge moves template to target; deleting target via HTTP auto-syncs
        # custody without any manual sync call and cascades to the merged source (.npy removed).
        store.create_person(writer="owner", display_name="源乙", person_id="p_src2", basis="owner_explicit")
        store.create_person(writer="owner", display_name="目标乙", person_id="p_tgt2", basis="owner_explicit")
        v2 = basis(4, 1, 0, 0.0)
        c2 = vp.record_consent("p_src2", status="granted", scope=("enroll",), method="explicit_in_call", by="owner")
        t2 = vp.enroll("p_src2", v2, consent_id=c2["id"], quality=0.9, status="confirmed", writer="owner")
        npy2 = Path(vp.templates_dir) / (t2["id"] + ".npy")
        self.assertTrue(npy2.is_file())
        prop2 = store.propose_merge(["p_src2"], "p_tgt2", writer="agent", basis="疑似同一人")
        status, dec2 = http_request(base, "/api/social/proposals/%s/decide" % prop2["payload"]["proposal_id"],
                                    "POST", {"accept": True, "note": "确认同一人二"})
        self.assertEqual(status, 200, dec2)
        # accepted merge auto-moved the template before any explicit sync
        self.assertEqual(vpmod.VoiceprintCustody(root).get_template(t2["id"])["person_id"], "p_tgt2")
        self.assertEqual(vpmod.VoiceprintCustody(root).status("p_src2")["person_status"], "merged")
        lines_before2 = len(Path(vp.ledger_path).read_text(encoding="utf-8").splitlines())
        res2 = vp.sync_with_ledger(store)
        self.assertEqual(res2["processed"], 0, res2)
        self.assertEqual(res2["moved_templates"], [], res2)
        self.assertEqual(len(Path(vp.ledger_path).read_text(encoding="utf-8").splitlines()), lines_before2)
        self.assertEqual(vp.get_template(t2["id"])["person_id"], "p_tgt2")
        secret_reason = "删除目标隐私姓名乙"
        status, dele = http_request(base, "/api/social/people/p_tgt2/delete", "POST",
                                    {"reason": secret_reason, "basis": "owner_privacy_delete"})
        self.assertEqual(status, 200, dele)
        snap_del = store.read_snapshot()
        self.assertEqual(snap_del["persons"]["p_tgt2"]["status"], "deleted")
        self.assertEqual(snap_del["persons"]["p_src2"]["status"], "deleted")
        # fresh custody instance, NO manual sync: delete_person must have notified custody already
        vp_after = vpmod.VoiceprintCustody(root)
        self.assertFalse(npy2.exists(), "cascade privacy delete must remove merged source .npy")
        for pid in ("p_tgt2", "p_src2"):
            st = vp_after.status(pid)
            self.assertTrue(st["tombstoned"], (pid, st))
            self.assertEqual(st["person_status"], "deleted")
            self.assertEqual(st["template_count"], 0)
            self.assertEqual(st["consents"], [])
            self.assertEqual(st["tombstone"]["biometric"], False)
            self.assertNotIn("reason", st["tombstone"])
        m_deleted = vp_after.match(v2, thresholds=th)
        self.assertEqual(m_deleted["decision"], "unknown")
        self.assertIsNone(m_deleted["person_id"])
        self.assertNotIn(secret_reason, json.dumps(vp_after.status(), ensure_ascii=False))
        self.assertNotIn(secret_reason, Path(vp_after.ledger_path).read_text(encoding="utf-8"))
        lines_before = Path(vp_after.ledger_path).read_text(encoding="utf-8").splitlines()
        again = vp_after.sync_with_ledger(store)
        self.assertEqual(again["processed"], 0, again)
        self.assertEqual(again["reconciled"], [])
        self.assertEqual(len(Path(vp_after.ledger_path).read_text(encoding="utf-8").splitlines()),
                         len(lines_before))
        self._assert_real_untouched()

    def test_regression_b2_http_origin_csrf_host_and_static(self):
        root = os.path.join(self.tmpdir, "reg-b2")
        make_legacy_files(root)
        self.assertTrue(migrate_from_legacy(root, apply=True)["applied"])
        base = self._start_server(root)
        port = urllib.parse.urlparse(base).port
        evil = "https://evil.example"
        status, snap_before = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)

        # evil Origin: OPTIONS/GET/POST rejected, no CORS grant headers of any kind
        status, hdrs, body = http_raw(base, "/api/social/address", "OPTIONS", {
            "Origin": evil, "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type, x-lysmor-owner",
        })
        self.assertEqual(status, 403, body[:300])
        self.assertNotEqual(hdrs.get("access-control-allow-origin"), "*")
        self.assertNotIn("access-control-allow-origin", hdrs)
        self.assertNotIn("access-control-allow-methods", hdrs)
        self.assertNotIn("access-control-allow-headers", hdrs)
        self.assertIn(b"forbidden_origin", body)
        status, hdrs, body = http_raw(base, "/api/social/snapshot", "GET", {"Origin": evil})
        self.assertEqual(status, 403, body[:300])
        self.assertNotIn("access-control-allow-origin", hdrs)
        self.assertNotIn(b"owner_id", body)
        self.assertIn(b"forbidden_origin", body)
        status, hdrs, body = http_raw(base, "/api/social/address", "POST", {
            "Origin": evil, "X-Lysmor-Owner": "1",
        }, {"addressee": "p_owner", "direct": "被网页改称呼", "intro": None})
        self.assertEqual(status, 403, body[:300])
        self.assertNotIn("access-control-allow-origin", hdrs)
        self.assertIn(b"forbidden_origin", body)
        _, snap_after_evil = http_request(base, "/api/social/snapshot")
        self.assertNotIn("被网页改称呼", json.dumps(snap_after_evil, ensure_ascii=False))

        # POST without the custom owner header is refused and snapshot is unchanged
        before_text = json.dumps(snap_after_evil, ensure_ascii=False, sort_keys=True)
        for headers in ({"Origin": base}, {"Origin": base, "X-Lysmor-Owner": "0"},
                        {"X-Lysmor-Owner": "yes"}, {}):
            status, hdrs, body = http_raw(base, "/api/social/address", "POST", headers,
                                          {"addressee": "p_owner", "direct": "无头改称呼", "intro": None})
            self.assertEqual(status, 403, (headers, body[:300]))
            self.assertNotIn("access-control-allow-origin", hdrs)
            self.assertIn(b"owner_header_required", body)
        _, snap_unchanged = http_request(base, "/api/social/snapshot")
        self.assertEqual(json.dumps(snap_unchanged, ensure_ascii=False, sort_keys=True), before_text)

        # same-origin + header succeeds; social responses never carry wildcard CORS
        status, hdrs, body = http_raw(base, "/api/social/address", "POST", {
            "Origin": base, "X-Lysmor-Owner": "1",
        }, {"addressee": "p_owner", "direct": "同源新称呼", "intro": None,
            "basis": "owner_web_correct", "layer": "confirmed"})
        self.assertEqual(status, 200, body[:400])
        self.assertTrue(json.loads(body.decode("utf-8")).get("ok"))
        self.assertNotIn("access-control-allow-origin", hdrs)
        _, snap_new = http_request(base, "/api/social/snapshot")
        self.assertEqual(snap_new["resolved"]["self>p_owner"]["text"], "同源新称呼")
        status, hdrs, body = http_raw(base, "/api/social/snapshot", "GET", {})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", hdrs)
        status, hdrs, body = http_raw(base, "/api/social/snapshot", "GET", {"Origin": base})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", hdrs)

        # non-loopback Host rejected; loopback localhost with matching Origin is accepted
        status, hdrs, body = http_raw(base, "/api/social/snapshot", "GET", {"Host": "evil.example"})
        self.assertEqual(status, 403, body[:300])
        self.assertIn(b"forbidden_host", body)
        self.assertNotIn(b"owner_id", body)
        self.assertNotIn("access-control-allow-origin", hdrs)
        status, hdrs, body = http_raw(base, "/api/social/address", "POST", {
            "Host": "127.0.0.1.evil.example:%d" % port, "Origin": base, "X-Lysmor-Owner": "1",
        }, {"addressee": "p_owner", "direct": "坏 Host", "intro": None})
        self.assertEqual(status, 403, body[:300])
        self.assertNotIn("access-control-allow-origin", hdrs)
        _, snap_after_host = http_request(base, "/api/social/snapshot")
        self.assertNotIn("坏 Host", json.dumps(snap_after_host, ensure_ascii=False))
        status, hdrs, body = http_raw(base, "/api/social/snapshot", "GET", {
            "Host": "localhost:%d" % port, "Origin": "http://localhost:%d" % port,
        })
        self.assertEqual(status, 200, body[:300])
        self.assertNotIn("access-control-allow-origin", hdrs)

        # static /social resources: evil Origin & non-loopback Host rejected, no ACAO
        for path in ("/social", "/social.js", "/social.css"):
            status, hdrs, body = http_raw(base, path, "GET", {"Origin": evil})
            self.assertEqual(status, 403, (path, body[:200]))
            self.assertNotIn("access-control-allow-origin", hdrs)
        status, hdrs, body = http_raw(base, "/social", "GET", {"Host": "evil.example"})
        self.assertEqual(status, 403, body[:200])
        self.assertNotIn("access-control-allow-origin", hdrs)
        status, hdrs, body = http_raw(base, "/social", "GET", {})
        self.assertEqual(status, 200)
        self.assertIn("小满的人物志", body.decode("utf-8"))
        self.assertNotIn("access-control-allow-origin", hdrs)
        status, hdrs, body = http_raw(base, "/social.js", "GET", {})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", hdrs)
        self._assert_real_untouched()

    def test_regression_h1_privacy_delete_events_and_voiceprint_tombstone(self):
        root = os.path.join(self.tmpdir, "reg-h1")
        store = seed_basic_ledger(root)
        base = self._start_server(root)
        store.create_person(writer="owner", display_name="秘密初始名", person_id="p_target", basis="owner_explicit")
        prop_ev = store.propose_claim("person", "p_target", "formal_name", "猜测名字", writer="agent", basis="guess")
        snap_before = store.read_snapshot()
        pending = [p for p in snap_before["proposals"]
                   if p.get("status") == "pending" and p.get("kind") == "claim"
                   and p.get("subject_id") == "p_target"]
        self.assertEqual(len(pending), 1, snap_before["proposals"])
        secret_name = "隐私秘密姓名乙"
        secret_note = "包含秘密备注ABC"
        status, acc = http_request(base, "/api/social/proposals/%s/decide" % pending[0]["id"], "POST",
                                   {"accept": True, "corrected_value": secret_name, "note": secret_note})
        self.assertEqual(status, 200, acc)
        self.assertTrue(acc.get("ok"), acc)
        self.assertEqual(store.read_snapshot()["persons"]["p_target"]["current"]["formal_name"]["value"], secret_name)
        # retract a learned claim with a secret reason; both are indirectly linked to p_target
        secret_impression = "秘密印象内容XYZ"
        ev = store.record_claim("person", "p_target", "impression", secret_impression,
                                layer="learned", writer="self", basis="self_meeting")
        cid = ev["payload"]["claim_id"]
        retract_reason = "涉及隐私秘密姓名乙"
        store.retract_claim(cid, writer="self", reason=retract_reason)
        custody = vpmod.VoiceprintCustody(root)
        cons = custody.record_consent("p_target", subject_label="秘密生物标签XYZ")
        tpl = custody.enroll("p_target", basis(4, 3), consent_id=cons["consent_id"], quality=0.9,
                             status="confirmed", writer="owner")
        npy = Path(custody.templates_dir) / (tpl["id"] + ".npy")
        self.assertTrue(npy.is_file())
        status, dele = http_request(base, "/api/social/people/p_target/delete", "POST", {
            "reason": "隐私删除理由秘密", "basis": "owner_privacy_delete",
        })
        self.assertEqual(status, 200, dele)
        self.assertFalse(npy.exists())
        tokens = [secret_name, secret_note, "秘密初始名", secret_impression, retract_reason,
                  "隐私删除理由秘密", "秘密生物标签XYZ", "猜测名字"]
        status, detail = http_request(base, "/api/social/people/p_target")
        self.assertEqual(status, 200)
        self.assertEqual(set(detail["person"].keys()), {"id", "status", "deleted_at", "merged_into"})
        status, events_all = http_request(base, "/api/social/events?limit=500")
        self.assertEqual(status, 200)
        self.assertIsInstance(events_all.get("events"), list)
        self.assertGreaterEqual(len(events_all["events"]), 1, "unrelated events should remain visible")
        self.assertTrue(any(e.get("kind") in ("person.created", "claim.recorded")
                            for e in events_all["events"]))
        status, events_person = http_request(base, "/api/social/events?person_id=p_target&limit=500")
        self.assertEqual(status, 200)
        self.assertEqual(events_person.get("events"), [])
        status, props = http_request(base, "/api/social/proposals?status=all")
        self.assertEqual(status, 200)
        status, snap = http_request(base, "/api/social/snapshot")
        self.assertEqual(status, 200)
        status, voice_person = http_request(base, "/api/social/voiceprints/p_target")
        self.assertEqual(status, 200)
        status, voice_all = http_request(base, "/api/social/voiceprints")
        self.assertEqual(status, 200)
        for label, payload in (("detail", detail), ("events-all", events_all),
                               ("events-person", events_person), ("proposals", props),
                               ("snapshot", snap), ("voice-person", voice_person),
                               ("voice-all", voice_all)):
            text = json.dumps(payload, ensure_ascii=False)
            for token in tokens:
                self.assertNotIn(token, text, "%s leaked %r" % (label, token))
        # voiceprint tombstone (raw custody + HTTP) keeps counters only, never free-text reason
        raw_st = custody.status("p_target")
        self.assertTrue(raw_st["tombstoned"])
        self.assertNotIn("reason", raw_st["tombstone"])
        self.assertNotIn("note", raw_st["tombstone"])
        for key in raw_st["tombstone"]:
            self.assertIn(key, {"person_id", "kind", "tombstone", "biometric", "deleted_at",
                                "by", "templates_deleted", "consents_deleted"})
        self.assertNotIn("隐私删除理由秘密", json.dumps(raw_st, ensure_ascii=False))
        self.assertNotIn("隐私删除理由秘密", Path(custody.ledger_path).read_text(encoding="utf-8"))
        http_voice = voice_person.get("voiceprint") or voice_person.get("voiceprints") or voice_person
        raw_http = json.dumps(http_voice, ensure_ascii=False)
        self.assertTrue("tombstone" in raw_http or "tombstoned" in raw_http, raw_http)
        self.assertNotIn("隐私删除理由秘密", raw_http)
        self._assert_real_untouched()

    def test_regression_h2_intro_consistency_python_and_node(self):
        # a) owner confirms direct-only: old preset intro must not survive
        root = os.path.join(self.tmpdir, "reg-h2")
        store = seed_basic_ledger(root, owner_direct="阿澈", owner_intro="这是阿澈，我的家人")
        store.set_address(addressee="p_owner", direct="小澈", formal=True, layer="confirmed",
                          writer="owner", basis="owner_explicit")
        snap_a = store.read_snapshot()
        res_a = snap_a["resolved"]["self>p_owner"]
        self.assertEqual(res_a["direct"], "小澈")
        self.assertEqual(res_a["text"], "小澈")
        self.assertIsNone(res_a["intro"], "owner direct-only correction must not fall back to old preset intro")
        self.assertEqual(res_a["intro_certainty"], "none")
        self.assertEqual(res_a["relation"], "家人")
        child_a = run_prompt_child(root, self.tmpdir, "h2-direct-only")
        self.assertIn("小澈", child_a["prompt"])
        self.assertNotIn("这是阿澈，我的家人", child_a["prompt"])
        self.assertNotIn("这是阿澈，我的家人", child_a["address"])
        path_a = Path(self.tmpdir) / "h2_direct_only.json"
        write_json(path_a, snap_a)

        # b) owner changes relation to friend: stale family intro is hidden in Python/Node/prompt
        root_b = os.path.join(self.tmpdir, "reg-h2-rel")
        store_b = seed_basic_ledger(root_b, owner_direct="阿澈", owner_intro="这是阿澈，我的家人")
        store_b.add_relation(from_id="self", to_id="p_owner", kind="friend", layer="confirmed",
                             writer="owner", basis="owner_explicit")
        snap_b = store_b.read_snapshot()
        res_b = snap_b["resolved"]["self>p_owner"]
        self.assertEqual((res_b["relation"], res_b["relation_kind"]), ("朋友", "friend"))
        self.assertEqual(res_b["direct"], "阿澈")
        self.assertIsNone(res_b["intro"])
        self.assertEqual(res_b["intro_certainty"], "none")
        child_b = run_prompt_child(root_b, self.tmpdir, "h2-relation")
        self.assertNotIn("这是阿澈，我的家人", child_b["prompt"])
        self.assertNotIn("我的家人", child_b["address"])
        path_b = Path(self.tmpdir) / "h2_relation_changed.json"
        write_json(path_b, snap_b)

        # c) legitimate intro using confirmed formal_name + current relation label is preserved
        store_b.create_person(writer="owner", display_name="小明", person_id="p_ming", basis="owner_explicit")
        store_b.record_claim("person", "p_ming", "formal_name", "小明", layer="confirmed",
                             writer="owner", basis="owner_explicit")
        store_b.add_relation(from_id="self", to_id="p_ming", kind="friend", layer="confirmed",
                             writer="owner", basis="owner_explicit")
        store_b.set_address(addressee="p_ming", direct="明明", intro="这是小明，我的朋友",
                            formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        snap_c = store_b.read_snapshot()
        res_c = snap_c["resolved"]["self>p_ming"]
        self.assertEqual(res_c["direct"], "明明")
        self.assertEqual(res_c["intro"], "这是小明，我的朋友")
        self.assertEqual(res_c["intro_certainty"], "confirmed")
        self.assertEqual(res_c["relation"], "朋友")
        self.assertEqual(resolve_address(root_b, addressee="p_ming")["intro"], "这是小明，我的朋友")
        path_c = Path(self.tmpdir) / "h2_legit.json"
        write_json(path_c, snap_c)

        # d) HTTP direct-only produces intro=None too
        base = self._start_server(root)
        status, upd = http_request(base, "/api/social/address", "POST", {
            "addressee": "p_owner", "direct": "澈哥", "basis": "owner_http", "layer": "confirmed",
        })
        self.assertEqual(status, 200, upd)
        self.assertEqual(upd["resolved"]["direct"], "澈哥")
        self.assertIsNone(upd["resolved"]["intro"])
        self.assertIsNone(store.read_snapshot()["resolved"]["self>p_owner"]["intro"])

        cfg = {
            "socialJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "social.js"),
            "sectionJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "section.js"),
            "personaJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "persona.js"),
            "h2": {"directOnly": str(path_a), "relationChanged": str(path_b), "legit": str(path_c)},
        }
        result = self._run_node_regression(cfg, "h2")
        self.assertTrue(result.get("ok"), result)
        self.assertTrue(result["checks"]["h2"])
        self._assert_real_untouched()

    def test_regression_h3_legacy_persona_sanitized_in_prompt_node_and_seed(self):
        old_identity = ("小满是一个虚拟女孩，喜欢画画和写日记。\n"
                        "阿澈是她的家人，也是她的主人。\n"
                        "平时她会叫阿澈爸爸，或者老爸。\n"
                        "她要尊重用户的边界，不编造阿澈的隐私。\n")
        old_anchor = "小满，住在电脑里那间小屋的女孩，是阿澈的家人；她叫用户「阿澈」。"
        root_old = os.path.join(self.tmpdir, "reg-h3-old")
        write_text(Path(root_old) / "state" / "persona" / "identity.txt", old_identity)
        write_text(Path(root_old) / "state" / "persona" / "identity_anchor.txt", old_anchor)
        # no social ledger: unmigrated deployment must still degrade to a clean self-only prompt
        child = run_prompt_child(root_old, self.tmpdir, "h3-old")
        prompt = child["prompt"]
        address = child["address"]
        system = child["system"]
        for text in (prompt, address, system, child["persona"]):
            for bad in ("爸爸", "老爸", "阿澈", "主人", "叫用户", "是她的家人"):
                self.assertNotIn(bad, text, "legacy identity leaked %r" % bad)
        # _reply assembles address + _self_persona() + mood prompt as the real system prompt
        self.assertIn("小满", system)
        self.assertIn("喜欢画画", system)
        self.assertIn("边界", system)
        self.assertEqual(child["persona"], child["persona"].strip())
        # anchor on disk stays raw (read-only check); all readers must ignore/sanitize it
        disk_anchor = read_text(Path(root_old) / "state" / "persona" / "identity_anchor.txt")
        self.assertEqual(disk_anchor, old_anchor)
        self.assertIn("叫用户", disk_anchor)
        self.assertIn("阿澈", disk_anchor)

        # seed sanitize path: validate_seed accepts legacy text but writes cleaned self-only persona
        seed = make_seed_fixture(identity_text=old_identity, identity_anchor=old_anchor)
        self.assertEqual(fish_seed.validate_seed(seed), {"ok": True, "problems": []})
        seed_root = os.path.join(self.tmpdir, "reg-h3-seed")
        rep = fish_seed.write_seed(seed, seed_root, confirm=True)
        self.assertTrue(rep["ok"], rep)
        id_text = read_text(Path(seed_root) / "state" / "persona" / "identity.txt")
        anchor_text = read_text(Path(seed_root) / "state" / "persona" / "identity_anchor.txt")
        for text in (id_text, anchor_text):
            for bad in ("爸爸", "老爸", "阿澈", "主人", "叫用户", "家人关系"):
                self.assertNotIn(bad, text, "seed sanitize left %r in %r" % (bad, text))
            self.assertIn("小满", text)
        self.assertIn("喜欢画画", id_text)
        self.assertIn("边界", id_text)
        self.assertIn("住在电脑里那间小屋的女孩", anchor_text)
        child_seed = run_prompt_child(seed_root, self.tmpdir, "h3-seed")
        for bad in ("爸爸", "老爸"):
            for text in (child_seed["prompt"], child_seed["address"], child_seed["system"],
                         child_seed["persona"]):
                self.assertNotIn(bad, text)
        # seeded ledger legitimately confirms the owner as 阿澈; only old persona text must stay clean
        for bad in ("阿澈", "主人", "叫用户", "是她的家人"):
            self.assertNotIn(bad, child_seed["persona"])
        self.assertIn("喜欢画画", child_seed["system"])
        self.assertIn("边界", child_seed["system"])

        cfg = {
            "socialJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "social.js"),
            "sectionJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "section.js"),
            "personaJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "persona.js"),
            "h3": {"oldDir": root_old, "seedDir": seed_root},
        }
        result = self._run_node_regression(cfg, "h3")
        self.assertTrue(result.get("ok"), result)
        self.assertTrue(result["checks"]["h3"])
        self._assert_real_untouched()

    def test_regression_h5_m1_consent_scope_session_and_cross_channel(self):
        th = {"threshold": 0.75, "margin_threshold": 0.15}
        root = os.path.join(self.tmpdir, "reg-h5")
        vp = vpmod.VoiceprintCustody(root)
        # global notice consent is bound to a session and never a default consent for arbitrary people
        g = vp.record_consent(None, status="no_objection", scope=("enroll", "auto_update"),
                              method="in_call_notice", notice_ref="call-1", session_id="sess-1")
        self.assertIsNone(g["person_id"])
        self.assertEqual(g["session_id"], "sess-1")
        with self.assertRaises(vpmod.ConsentError):
            vp.enroll("p_other", basis(4, 2), writer="owner", status="confirmed", bind="owner_confirm")
        # reuse in a different call/session is refused
        with self.assertRaises(vpmod.ConsentError):
            vp.enroll("p_new", basis(4, 2), consent_id=g["id"], writer="self",
                      status="acquaintance", bind="self_initial", session_id="sess-2")
        # a global notice never authorises confirmed owner enrollment or auto-update
        with self.assertRaises(vpmod.ConsentError):
            vp.enroll("p_new2", basis(4, 2), consent_id=g["id"], writer="owner",
                      status="confirmed", bind="owner_confirm", session_id="sess-1")
        # same-session self_initial acquaintance is the only enrollment a global notice covers
        t_new = vp.enroll("p_new", basis(4, 2), consent_id=g["id"], writer="self",
                          status="acquaintance", bind="self_initial", session_id="sess-1")
        self.assertEqual(t_new["status"], "acquaintance")
        self.assertFalse(vp.status("p_new")["auto_learn_allowed"])
        self.assertEqual(vp.status("p_new").get("consent_status"), "granted")
        # global notice cannot authorise auto_update for a person without person-level consent
        p_cons = vp.record_consent("p_a", status="granted", scope=("enroll",), method="explicit_in_call", by="owner")
        t_a = vp.enroll("p_a", basis(4, 0), consent_id=p_cons["id"], quality=0.9,
                        status="confirmed", writer="owner")
        self.assertFalse(vp.status("p_a")["auto_learn_allowed"])
        upd = vp.consider_update("p_a", basis(4, 0, 3, 0.05), quality=0.9, thresholds=th)
        self.assertFalse(upd["accepted"], upd)
        self.assertFalse(upd["updated"])
        self.assertEqual(upd["reason"], "no_auto_update_consent")
        self.assertEqual(vp.get_template(t_a["id"])["version"], 1)
        # with person-level auto_update consent, a calibrated/confirmed update version is created
        c_auto = vp.record_consent("p_a", status="granted", scope=("enroll", "auto_update"),
                                   method="explicit_in_call", by="owner")
        self.assertTrue(c_auto["id"])
        self.assertTrue(vp.status("p_a")["auto_learn_allowed"])
        upd_ok = vp.consider_update("p_a", basis(4, 0, 3, 0.05), quality=0.9, thresholds=th)
        self.assertTrue(upd_ok["accepted"], upd_ok)
        self.assertTrue(upd_ok["updated"])
        self.assertEqual(upd_ok["new_template"]["version"], 2)

        # later global refusal withdraws the earlier global notice; old consent cannot enroll
        root2 = os.path.join(self.tmpdir, "reg-h5-denied")
        vp2 = vpmod.VoiceprintCustody(root2)
        g2 = vp2.record_consent(None, status="no_objection", scope=("enroll",),
                                method="room_notice", notice_ref="call-A", session_id="sess-A")
        vp2.record_consent(None, status="denied", scope=("enroll",),
                           method="room_notice", notice_ref="call-A", session_id="sess-A")
        with self.assertRaises(vpmod.ConsentError):
            vp2.enroll("p_victim", basis(4, 2), consent_id=g2["id"], writer="self",
                       status="acquaintance", bind="self_initial", session_id="sess-A")
        self.assertEqual(vp2.status()["template_count"], 0)
        with self.assertRaises(vpmod.ConsentError):
            vp2.enroll("p_victim", basis(4, 2), writer="owner", status="confirmed", bind="owner_confirm")

        # M-1: match with a different channel never confirms a phone template
        root3 = os.path.join(self.tmpdir, "reg-m1")
        vp3 = vpmod.VoiceprintCustody(root3)
        c3 = vp3.record_consent("p_phone", status="granted", scope=("enroll",), by="owner")
        t3 = vp3.enroll("p_phone", basis(4, 1), consent_id=c3["id"], channel="phone",
                        quality=0.9, status="confirmed", writer="owner")
        m_cross = vp3.match(basis(4, 1), channel="headset", thresholds=th)
        self.assertNotEqual(m_cross["decision"], "confirmed", m_cross)
        self.assertIsNone(m_cross["person_id"])
        m_phone = vp3.match(basis(4, 1), channel="phone", thresholds=th)
        self.assertEqual((m_phone["decision"], m_phone["person_id"]), ("confirmed", "p_phone"))
        m_default = vp3.match(basis(4, 1), thresholds=th)
        self.assertEqual((m_default["decision"], m_default["person_id"]), ("confirmed", "p_phone"))
        self.assertEqual(vp3.get_template(t3["id"])["channel"], "phone")
        self._assert_real_untouched()

    def test_regression_m3_m4_m5_merge_lock_rename_and_node_numeric(self):
        root = os.path.join(self.tmpdir, "reg-m345")
        store = SocialStore(root)
        # M-3: owner lock on merge source continues to protect the effective target (direct merge)
        store.create_person(writer="owner", display_name="源人物", person_id="p_s", basis="owner_explicit")
        store.record_claim("person", "p_s", "formal_name", "源纠正名", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.create_person(writer="owner", display_name="目标人物", person_id="p_t", basis="owner_explicit")
        store.merge_persons(["p_s"], "p_t", writer="owner", basis="owner_merge")
        snap_m = store.read_snapshot()
        self.assertEqual(snap_m["persons"]["p_s"]["status"], "merged")
        self.assertEqual(snap_m["persons"]["p_t"]["current"]["formal_name"]["value"], "源纠正名")
        with self.assertRaises(AuthorityError):
            store.record_claim("person", "p_t", "formal_name", "预设旧名", layer="confirmed",
                               writer="preset", basis="preset_rerun")
        snap_m2 = store.read_snapshot()
        self.assertEqual(snap_m2["persons"]["p_t"]["current"]["formal_name"]["value"], "源纠正名")
        self.assertEqual(snap_m2["persons"]["p_t"]["current"]["formal_name"]["writer"], "owner")
        # M-3: same for a merge accepted through the proposal path
        store.create_person(writer="owner", display_name="源二", person_id="p_s2", basis="owner_explicit")
        store.record_claim("person", "p_s2", "formal_name", "源二纠正名", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.create_person(writer="owner", display_name="目标二", person_id="p_t2", basis="owner_explicit")
        prop = store.propose_merge(["p_s2"], "p_t2", writer="agent", basis="疑似重复")
        store.decide_proposal(prop["payload"]["proposal_id"], accept=True, writer="owner", basis="owner_accept")
        snap_p = store.read_snapshot()
        self.assertEqual(snap_p["persons"]["p_t2"]["current"]["formal_name"]["value"], "源二纠正名")
        with self.assertRaises(AuthorityError):
            store.record_claim("person", "p_t2", "formal_name", "预设旧名二", layer="confirmed",
                               writer="preset", basis="preset_rerun")
        self.assertEqual(store.read_snapshot()["persons"]["p_t2"]["current"]["formal_name"]["value"], "源二纠正名")

        # M-4: HTTP owner display_name rename syncs formal_name/address/locks; old name leaves resolved/prompt
        store.create_person(writer="owner", display_name="旧名", person_id="p_x", basis="owner_explicit")
        store.record_claim("person", "p_x", "formal_name", "旧名", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_x", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_x", direct="旧名", intro="这是旧名，我的邻居",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        base = self._start_server(root)
        status, upd = http_request(base, "/api/social/people/p_x/update", "POST", {"display_name": "新名"})
        self.assertEqual(status, 200, upd)
        self.assertTrue(upd.get("ok"), upd)
        snap_r = store.read_snapshot()
        px = snap_r["persons"]["p_x"]
        self.assertEqual(px["display_name"], "新名")
        self.assertEqual(px["current"]["formal_name"]["value"], "新名")
        self.assertEqual(px["current"]["formal_name"]["writer"], "owner")
        self.assertEqual(snap_r["locks"]["person:p_x:formal_name"]["value"], "新名")
        self.assertEqual(snap_r["locks"]["person:p_x:formal_name"]["by"], "owner")
        res_x = snap_r["resolved"]["self>p_x"]
        self.assertEqual(res_x["direct"], "新名")
        self.assertEqual(res_x["intro"], "这是新名，我的邻居")
        self.assertNotIn("旧名", json.dumps(snap_r["resolved"], ensure_ascii=False))
        child = run_prompt_child(root, self.tmpdir, "m4-rename")
        self.assertNotIn("旧名", child["prompt"])
        # persisted snapshot resolved projection on disk has the new name only
        disk_snap = read_json(Path(store.snapshot_path))
        self.assertNotIn("旧名", json.dumps(disk_snap["resolved"], ensure_ascii=False))

        # M-5: Node never injects raw numeric closeness/relationship_metrics/internal numeric claims
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin", basis="owner_explicit")
        store.record_claim("person", "p_lin", "formal_name", "林秀兰", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_lin", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.record_claim("person", "p_lin", "impression", "笑起来很和气", layer="learned",
                           writer="self", basis="direct_observation")
        store.record_claim("person", "p_lin", "closeness", 0.87, layer="learned",
                           writer="self", basis="observation")
        store.record_claim("person", "p_lin", "clue", 0.77, layer="learned",
                           writer="self", basis="observation")
        store.record_claim("person", "p_lin", "relationship_metrics",
                           {"trust": 0.123456, "affection": 0.234567, "level": "日常相处"},
                           layer="learned", writer="self", basis="self_update")
        snap_m5 = store.read_snapshot()
        self.assertEqual(snap_m5["persons"]["p_lin"]["current"]["closeness"]["value"], 0.87)
        m5_path = Path(self.tmpdir) / "m345_snapshot.json"
        write_json(m5_path, snap_m5)
        cfg = {
            "socialJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "social.js"),
            "sectionJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "section.js"),
            "personaJs": str(ROOT / "dsh-plugin" / "lysmor-companion" / "src" / "persona.js"),
            "m5": {"snapshotPath": str(m5_path)},
        }
        result = self._run_node_regression(cfg, "m5")
        self.assertTrue(result.get("ok"), result)
        self.assertTrue(result["checks"]["m5"])
        self._assert_real_untouched()

    def _call_policy(self, notice_ref="acceptance-call-notice", method="room_notice", scope=("enroll", "auto_update")):
        return {
            "method": method,
            "notice_ref": notice_ref,
            "notice_version": "v1",
            "scope": list(scope),
            "opt_out": [],
        }

    def _call_utt(self, uid, cluster, vec_, **extra):
        d = {"utterance_id": uid, "embedding": vec_, "quality": 0.9,
             "duration_ms": 1500, "speaker_cluster": cluster}
        d.update(extra)
        return d

    def _calibrate_synthetic(self, custody, dim=4):
        calib = []
        for i in range(3):
            calib.append(("cal_%d" % i, basis(dim, i)))
            calib.append(("cal_%d" % i, basis(dim, i, (i + 1) % dim, 0.05)))
        custody.calibrate(calib, model=MODEL, model_version="", threshold=0.8,
                          margin_threshold=0.05, provenance="acceptance_synthetic_fixture")

    def test_regression_h4_confirm_speaker_merges_provisional_and_moves_observations(self):
        from social.call_voice_session import CallVoiceSession
        dim = 4
        owner_vec = basis(dim, 0)
        new_vec = basis(dim, 2)
        root = os.path.join(self.tmpdir, "reg-h4")
        store = SocialStore(root)
        store.create_person(writer="owner", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="owner_explicit")
        store.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_owner", direct="阿澈", intro="这是阿澈，我的家人",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        store.create_person(writer="owner", display_name="林秀兰", person_id="p_lin", basis="owner_explicit")
        store.record_claim("person", "p_lin", "formal_name", "林秀兰", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_lin", kind="neighbor", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_lin", direct="秀兰阿姨", intro="这是林秀兰，楼下的邻居",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        custody = vpmod.VoiceprintCustody(root)
        self._calibrate_synthetic(custody, dim)
        c_owner = custody.record_consent("p_owner", status="granted", scope=("enroll", "auto_update"),
                                         method="explicit_in_call", by="owner")
        custody.enroll("p_owner", owner_vec, consent_id=c_owner["id"], quality=0.9,
                       status="confirmed", writer="owner")
        session = CallVoiceSession(store, custody, enabled=True,
                                   consent_policy=self._call_policy(notice_ref="h4-notice"),
                                   session_id="h4-session")
        try:
            before_persons = store.status()["persons_active"]
            r1 = session.process_utterance(self._call_utt(
                "h4-1", "B", new_vec, observation="今天声音有点沙哑"))
            self.assertTrue(r1["accepted"], r1)
            self.assertEqual(r1["label"]["kind"], "unknown")
            self.assertEqual(r1["deferred"]["learning"]["status"], "buffered")
            self.assertEqual(store.status()["persons_active"], before_persons)
            r2 = session.process_utterance(self._call_utt("h4-2", "B", new_vec))
            self.assertTrue(r2["accepted"], r2)
            self.assertEqual(r2["deferred"]["enroll"]["status"], "queued")
            flushed = session.flush_pending()
            self.assertEqual(flushed["pending"], 0, flushed)
            self.assertEqual(flushed["errors"], [], flushed)
            self.assertEqual(r2["deferred"]["enroll"]["status"], "enrolled", r2)
            new_pid = r2["deferred"]["enroll"]["person_id"]
            new_tid = r2["deferred"]["enroll"]["template_id"]
            self.assertTrue(new_pid and new_pid not in ("p_owner", "p_lin"))
            lab = session.resolve_speaker("B")
            self.assertEqual((lab["kind"], lab["person_id"]), ("provisional", new_pid))
            snap_new = store.read_snapshot()
            p_new = snap_new["persons"][new_pid]
            self.assertTrue(p_new["provisional"])
            self.assertEqual(p_new["status"], "active")
            self.assertEqual(p_new["current"]["recent"]["value"], "今天声音有点沙哑")
            self.assertEqual(store.status()["persons_active"], before_persons + 1)
            # owner confirms that this voice is 林秀兰: old provisional card must be merged, not left active
            conf = session.confirm_speaker("B", "p_lin", by="owner", basis="owner_says_xiulan")
            self.assertTrue(conf["ok"], conf)
            self.assertTrue(conf["merged_old_person"], conf)
            self.assertEqual(conf["old_person_id"], new_pid)
            self.assertEqual(conf["old_person_status"], "merged")
            self.assertTrue(conf["merge_event_id"])
            self.assertEqual(conf["person_id"], "p_lin")
            self.assertIn(new_tid, conf["bound_template_ids"])
            self.assertEqual(conf["label"]["kind"], "matched")
            self.assertEqual(conf["label"]["text"], "秀兰阿姨")
            snap = store.read_snapshot()
            self.assertEqual(snap["persons"][new_pid]["status"], "merged")
            self.assertEqual(snap["persons"][new_pid]["merged_into"], "p_lin")
            self.assertEqual(snap["persons"]["p_lin"]["status"], "active")
            self.assertEqual(store.status()["persons_active"], before_persons,
                             "confirmation must not leave a duplicate active acquaintance card")
            self.assertFalse(any(p.get("status") == "active" and p.get("provisional")
                                 for p in snap["persons"].values()))
            # the learned observation written to the old card projects onto the target
            self.assertEqual(snap["persons"]["p_lin"]["current"]["recent"]["value"], "今天声音有点沙哑")
            tpl = custody.get_template(new_tid)
            self.assertEqual(tpl["person_id"], "p_lin")
            self.assertEqual(tpl["status"], "confirmed")
            self.assertEqual(tpl["bind"], "owner_confirm")
            self.assertEqual(tpl["lifecycle"], "active")
            # merge_persons auto-reconciles custody immediately; explicit sync is idempotent
            cust_auto = vpmod.VoiceprintCustody(root)
            st_new = cust_auto.status(new_pid)
            self.assertEqual(st_new["person_status"], "merged")
            self.assertEqual(st_new["template_count"], 0)
            vp_ledger = Path(custody.ledger_path)
            lines_before = len(vp_ledger.read_text(encoding="utf-8").splitlines())
            res_sync = custody.sync_with_ledger(store)
            self.assertEqual(res_sync["processed"], 0, res_sync)
            self.assertEqual(res_sync["moved_templates"], [], res_sync)
            self.assertEqual(len(vp_ledger.read_text(encoding="utf-8").splitlines()), lines_before)
            st_new = custody.status(new_pid)
            self.assertEqual(st_new["person_status"], "merged")
            self.assertEqual(st_new["template_count"], 0)
            m = custody.match(new_vec)
            self.assertEqual((m["decision"], m["person_id"]), ("confirmed", "p_lin"))
            r3 = session.process_utterance(self._call_utt("h4-3", "B", new_vec))
            self.assertEqual(r3["label"]["kind"], "matched")
            self.assertEqual(r3["label"]["text"], "秀兰阿姨")
            self.assertEqual(r3["label"]["person_id"], "p_lin")
            self.assertEqual(session.flush_pending()["pending"], 0)
            lab_done = session.resolve_speaker("B")
            self.assertEqual((lab_done["kind"], lab_done["person_id"]), ("matched", "p_lin"))
        finally:
            session.close()
        self._assert_real_untouched()

    def test_regression_m2_slow_update_is_async_and_completes_on_flush(self):
        from social.call_voice_session import CallVoiceSession
        dim = 4
        owner_vec = basis(dim, 0)
        query = basis(dim, 0, 3, 0.05)
        root = os.path.join(self.tmpdir, "reg-m2")
        store = SocialStore(root)
        store.create_person(writer="owner", display_name="阿澈", person_id="p_owner",
                            is_owner=True, basis="owner_explicit")
        store.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                           writer="owner", basis="owner_explicit")
        store.set_address(addressee="p_owner", direct="阿澈", intro="这是阿澈，我的家人",
                          formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        custody = vpmod.VoiceprintCustody(root)
        self._calibrate_synthetic(custody, dim)
        consent = custody.record_consent("p_owner", status="granted", scope=("enroll", "auto_update"),
                                         method="explicit_in_call", by="owner")
        tpl = custody.enroll("p_owner", owner_vec, consent_id=consent["id"], quality=0.9,
                             status="confirmed", writer="owner")
        session = CallVoiceSession(store, custody, enabled=True,
                                   consent_policy=self._call_policy(notice_ref="m2-notice"),
                                   session_id="m2-session")
        orig = custody.consider_update
        calls = []

        def slow_consider_update(*args, **kwargs):
            calls.append(1)
            time.sleep(0.35)
            return orig(*args, **kwargs)

        custody.consider_update = slow_consider_update
        try:
            started = time.perf_counter()
            res = session.process_utterance(self._call_utt("m2-1", "A", query))
            elapsed = time.perf_counter() - started
            self.assertTrue(res["accepted"], res)
            self.assertEqual(res["label"]["kind"], "matched")
            self.assertEqual(res["label"]["person_id"], "p_owner")
            self.assertLess(elapsed, 0.15,
                            "process_utterance blocked on slow consider_update: %.3fs" % elapsed)
            self.assertEqual(res["deferred"]["update"]["status"], "queued")
            self.assertFalse(res["deferred"]["update"]["updated"])
            self.assertEqual(calls, [], "update must not run synchronously in process_utterance")
            flushed = session.flush_pending()
            self.assertEqual(flushed["pending"], 0, flushed)
            self.assertEqual(flushed["errors"], [], flushed)
            self.assertEqual(len(calls), 1, "queued update must run once in the worker")
            self.assertTrue(res["deferred"]["update"]["accepted"], res)
            self.assertTrue(res["deferred"]["update"]["updated"], res)
            new_tid = res["deferred"]["update"]["template_id"]
            self.assertEqual(custody.get_template(new_tid)["version"], 2)
            self.assertEqual(custody.get_template(tpl["id"])["lifecycle"], "superseded")
        finally:
            custody.consider_update = orig
            session.close()
        self._assert_real_untouched()

    def test_regression_h5_call_session_notice_denial_and_person_auto_update(self):
        from social.call_voice_session import CallVoiceSession, NEUTRAL_TEXT
        dim = 4
        owner_vec = basis(dim, 0)
        query = basis(dim, 0, 3, 0.05)
        new_vec = basis(dim, 2)

        # old global notice from another session is never reused by a new session
        root = os.path.join(self.tmpdir, "reg-h5-call")
        store = SocialStore(root)
        custody = vpmod.VoiceprintCustody(root)
        old = custody.record_consent(None, status="no_objection", scope=("enroll", "auto_update"),
                                     method="room_notice", notice_ref="old-notice", session_id="old-session")
        s1 = CallVoiceSession(store, custody, enabled=True,
                              consent_policy=self._call_policy(notice_ref="new-notice"),
                              session_id="new-session")
        try:
            s1.process_utterance(self._call_utt("h5c-1", "B", new_vec))
            r2 = s1.process_utterance(self._call_utt("h5c-2", "B", new_vec))
            flushed = s1.flush_pending()
            self.assertEqual(flushed["pending"], 0, flushed)
            self.assertEqual(flushed["errors"], [], flushed)
            self.assertEqual(r2["deferred"]["enroll"]["status"], "enrolled", r2)
            pid = r2["deferred"]["enroll"]["person_id"]
            tid = r2["deferred"]["enroll"]["template_id"]
            tpl = custody.get_template(tid)
            self.assertNotEqual(tpl["consent_id"], old["id"],
                                "new session must not reuse old global notice consent")
            pst = custody.status(pid)
            self.assertTrue(pst["consents"])
            for con in pst["consents"]:
                self.assertEqual(con.get("session_id"), "new-session")
                self.assertNotEqual(con["id"], old["id"])
                self.assertNotIn("auto_update", con.get("scope") or [])
            self.assertFalse(pst["auto_learn_allowed"])
        finally:
            s1.close()

        # call policy scope includes auto_update, but person has no person-level auto_update consent:
        # matched label returns immediately and the queued update is rejected (no version bump).
        root2 = os.path.join(self.tmpdir, "reg-h5-noauto")
        store2 = SocialStore(root2)
        store2.create_person(writer="owner", display_name="阿澈", person_id="p_owner",
                             is_owner=True, basis="owner_explicit")
        store2.record_claim("person", "p_owner", "formal_name", "阿澈", layer="confirmed",
                            writer="owner", basis="owner_explicit")
        store2.add_relation(from_id="self", to_id="p_owner", kind="family", layer="confirmed",
                            writer="owner", basis="owner_explicit")
        store2.set_address(addressee="p_owner", direct="阿澈", intro="这是阿澈，我的家人",
                           formal=True, layer="confirmed", writer="owner", basis="owner_explicit")
        custody2 = vpmod.VoiceprintCustody(root2)
        self._calibrate_synthetic(custody2, dim)
        c2 = custody2.record_consent("p_owner", status="granted", scope=("enroll",),
                                     method="explicit_in_call", by="owner")
        tpl2 = custody2.enroll("p_owner", owner_vec, consent_id=c2["id"], quality=0.9,
                               status="confirmed", writer="owner")
        self.assertFalse(custody2.status("p_owner")["auto_learn_allowed"])
        s2 = CallVoiceSession(store2, custody2, enabled=True,
                              consent_policy=self._call_policy(notice_ref="noauto-notice"),
                              session_id="noauto-session")
        try:
            r = s2.process_utterance(self._call_utt("h5-noauto-1", "A", query))
            self.assertEqual(r["label"]["kind"], "matched")
            self.assertEqual(r["label"]["person_id"], "p_owner")
            self.assertEqual(r["deferred"]["update"]["status"], "queued")
            flushed2 = s2.flush_pending()
            self.assertEqual(flushed2["pending"], 0, flushed2)
            self.assertEqual(flushed2["errors"], [], flushed2)
            self.assertFalse(r["deferred"]["update"]["accepted"], r)
            self.assertFalse(r["deferred"]["update"]["updated"])
            self.assertEqual(r["deferred"]["update"]["reason"], "no_auto_update_consent")
            self.assertEqual(custody2.get_template(tpl2["id"])["version"], 1)
            self.assertEqual(custody2.status()["template_count"], 1)
        finally:
            s2.close()

        # a global denied notice suppresses the whole call session: zero new writes
        root3 = os.path.join(self.tmpdir, "reg-h5-deny")
        store3 = SocialStore(root3)
        custody3 = vpmod.VoiceprintCustody(root3)
        custody3.record_consent(None, status="no_objection", scope=("enroll", "auto_update"),
                                method="room_notice", notice_ref="deny-notice", session_id="deny-session")
        custody3.record_consent(None, status="denied", scope=("enroll", "auto_update"),
                                method="room_notice", notice_ref="deny-notice", session_id="deny-session")
        events_before = store3.events()
        lines_before = Path(custody3.ledger_path).read_text(encoding="utf-8").splitlines()
        s3 = CallVoiceSession(store3, custody3, enabled=True,
                              consent_policy=self._call_policy(notice_ref="deny-notice"),
                              session_id="deny-session")
        try:
            for uid in ("deny-1", "deny-2"):
                rr = s3.process_utterance(self._call_utt(uid, "B", new_vec, observation="不应写入"))
                self.assertFalse(rr["accepted"], rr)
                self.assertEqual(rr["reason"], "consent_denied")
                self.assertEqual(rr["label"]["kind"], "unknown")
                self.assertEqual(rr["label"]["text"], NEUTRAL_TEXT)
            self.assertEqual(store3.events(), events_before)
            self.assertEqual(Path(custody3.ledger_path).read_text(encoding="utf-8").splitlines(),
                             lines_before)
            self.assertEqual(custody3.status()["template_count"], 0)
            self.assertEqual(s3.flush_pending()["pending"], 0)
        finally:
            s3.close()
        self._assert_real_untouched()

NODE_D_SCRIPT = r'''
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const [snapPath, badPath, oldPath, missingPath, rootDir] = process.argv.slice(2)
const load = (p) => import(pathToFileURL(p).href)
const social = await load(process.env.ACCEPT_SOCIAL_JS)
const section = await load(process.env.ACCEPT_SECTION_JS)
const persona = await load(process.env.ACCEPT_PERSONA_JS)
const LIFE = { ok: true, source: 'endpoint', data: { emotion_level: '平静', energy: 0.8, hunger: 0.2 } }
const MEM = { ok: true, total: 1, items: [{ text: '基础记忆摘要', createdAt: '2026-12-17 10:00:00' }] }
const checks = {}
const textInput = '今天林秀兰阿姨和门口那位阿姨都在'

const read = social.readSocialSnapshot({ snapshotPath: snapPath })
assert.equal(read.ok, true, JSON.stringify(read))
assert.equal(read.snapshot.schema_version, 1)
assert.equal(read.snapshot.revision, Number(process.env.ACCEPT_REV))
const owner = social.resolveOwner(read)
assert.equal(owner.text, '澈哥')
assert.equal(owner.direct, '澈哥')
assert.equal(owner.direct_certainty, 'confirmed')
assert.equal(owner.relation, '家人')
assert.equal(owner.relation_kind, 'family')
assert.equal(owner.relation_certainty, 'confirmed')
assert.equal(owner.intro, '这是澈哥，我的家人')
assert.equal(owner.neutral, false)
checks.owner = true
// readSocialSnapshot accepts raw snapshot and socialDir as well
assert.equal(social.readSocialSnapshot(read.snapshot).ok, true)
assert.equal(social.resolveOwner(read.snapshot).text, '澈哥')

const rendered = social.renderRelevantPeople(read, { text: textInput })
assert.equal(rendered.ok, true, JSON.stringify(rendered))
const rt = rendered.text
for (const needle of [
  '【相关人物', '- 阿澈（当前用户/主人）[确定]', '称呼：澈哥（确定', '关系：家人（确定',
  '介绍：这是澈哥，我的家人（确定', '- 林秀兰（本句提到）[确定]', '林秀兰', '秀兰阿姨',
  '关系：邻居（确定', '印象：笑起来很和气（她的认识）', '另有 1 条未确认提案',
  '门口那位阿姨', '未定', '她的认识',
]) assert.ok(rt.includes(needle), 'missing rendered needle: ' + needle + '\n' + rt)
checks.people_confirmed_learned = rt.includes('称呼：澈哥（确定') && rt.includes('她的认识') && rt.includes('关系：邻居（确定')
assert.ok(rt.includes('门口那位阿姨') && rt.includes('未定'))
const provLine = rt.split('\n').find((l) => l.includes('门口那位阿姨'))
assert.ok(provLine && provLine.includes('未定') && provLine.includes('身份未定'), provLine)
checks.provisional_undetermined = true
for (const leaked of ['猜测印象值-不可出现', '猜测新人物-不可出现', '恶意猜测姓名XYZ']) {
  assert.equal(rt.includes(leaked), false, 'pending proposal value leaked: ' + leaked)
}
checks.proposal_values_hidden = true
for (const leaked of ['无关路人甲', '无关秘密XYZ']) assert.equal(rt.includes(leaked), false, 'unrelated person leaked: ' + leaked)
checks.unrelated_hidden = true
for (const leaked of ['relationship_metrics', '关系数值', '0.123456', '0.234567', '0.654321', '0.345678']) {
  assert.equal(rt.includes(leaked), false, 'relationship_metrics raw data leaked: ' + leaked)
}
assert.equal(JSON.stringify(rendered).includes('0.123456'), false)
checks.metrics_numbers_hidden = true
for (const bad of ['爸爸', '老爸', '[object Object]', 'undefined']) {
  assert.equal(rt.includes(bad), false, 'bad token in rendered people: ' + bad)
}

// section.buildVolatileParts injects the same people block from the real snapshot
const parts = section.buildVolatileParts({ social: read, text: textInput, life: LIFE, memory: MEM, cache: {} })
assert.equal(typeof parts.people, 'string')
assert.ok(parts.people.includes('澈哥'), parts.people)
assert.ok(parts.people.includes('林秀兰'), parts.people)
assert.ok(parts.people.includes('秀兰阿姨'), parts.people)
assert.ok(parts.people.includes('她的认识'), parts.people)
assert.ok(parts.people.includes('门口那位阿姨'), parts.people)
assert.ok(parts.people.includes('未定'), parts.people)
for (const leaked of ['猜测印象值', '猜测新人物', '无关路人甲', '无关秘密XYZ', '0.123456', '关系数值',
                      'relationship_metrics', '爸爸', '老爸', '[object Object]', 'undefined']) {
  assert.equal(parts.people.includes(leaked), false, 'volatile people leaked: ' + leaked + '\n' + parts.people)
}
assert.equal(parts.raw.social.ok, true)
assert.equal(parts.raw.people.ok, true)
checks.volatile_people = true
// direct raw snapshot object also works in section override
const parts2 = section.buildVolatileParts({ social: read.snapshot, text: textInput, life: LIFE, memory: MEM, cache: {} })
assert.ok(parts2.people.includes('澈哥'))
for (const k of ['snapshot', 'life', 'memory', 'raw']) assert.ok(k in parts)

// persona.readPersonaCard / render / buildSectionParts stay self-only (anchor never injected)
persona.resetPersonaCache()
const card = persona.readPersonaCard({ repoRoot: rootDir })
assert.equal(card.initialized, true, JSON.stringify(card.sources))
assert.equal(card.pack.anchor, '')
const cardText = persona.renderPersonaCard(card)
assert.ok(cardText.includes('小满'))
assert.ok(cardText.includes('性格温柔细腻'))
for (const leaked of ['旧关系锚点', '阿澈', '爸爸', '老爸', '叫用户']) {
  assert.equal(cardText.includes(leaked), false, 'persona card leaked: ' + leaked + '\n' + cardText)
}
const sectionParts = section.buildSectionParts({ personaCard: card })
assert.ok(sectionParts.persona.includes('小满'))
for (const leaked of ['旧关系锚点', '阿澈', '爸爸', '老爸']) {
  assert.equal(sectionParts.persona.includes(leaked), false, 'section persona leaked: ' + leaked)
}
checks.persona_self_only = true

// corrupted / missing / old schema degrade neutrally and never throw
const missingRes = social.readSocialSnapshot({ snapshotPath: missingPath })
assert.equal(missingRes.ok, false)
assert.equal(missingRes.reason, 'missing')
const corruptRes = social.readSocialSnapshot({ snapshotPath: badPath })
assert.equal(corruptRes.ok, false)
assert.equal(corruptRes.reason, 'invalid_json')
const oldRes = social.readSocialSnapshot({ snapshotPath: oldPath })
assert.equal(oldRes.ok, false)
assert.equal(oldRes.reason, 'unsupported_schema_version')
for (const res of [missingRes, corruptRes, oldRes, null]) {
  const rp = social.renderRelevantPeople(res)
  assert.equal(rp.ok, false)
  assert.equal(rp.text, '')
  assert.ok(Array.isArray(rp.included) && rp.included.length === 0)
  const ow = social.resolveOwner(res)
  assert.equal(ow.text, '你')
  assert.equal(ow.neutral, true)
  assert.equal(ow.direct_certainty, 'none')
  assert.equal(ow.relation, null)
  assert.equal(ow.intro, null)
  const vol = section.buildVolatileParts({ social: res, text: '你好', life: LIFE, memory: MEM, cache: {} })
  assert.equal(vol.people, '')
  assert.equal(vol.raw.social.ok, false)
}
assert.equal(social.renderRelevantPeople(missingRes).reason, 'missing')
assert.equal(social.renderRelevantPeople(corruptRes).reason, 'invalid_json')
assert.equal(social.renderRelevantPeople(oldRes).reason, 'unsupported_schema_version')
const oldRaw = { schema_version: 0, self: { id: 'self', name: '旧' }, owner_id: null, persons: {}, resolved: {}, relations: {}, addresses: {}, proposals: [] }
assert.equal(social.readSocialSnapshot({ snapshotPath: oldPath }).ok, false)
const oldDirect = social.renderRelevantPeople(oldRaw)
assert.equal(oldDirect.ok, false)
assert.equal(oldDirect.reason, 'unsupported_schema_version')
assert.equal(oldDirect.text, '')
assert.equal(social.resolveOwner(oldRaw).text, '你')
assert.equal(section.buildVolatileParts({ social: oldRaw, text: '你好', life: LIFE, memory: MEM, cache: {} }).people, '')
assert.equal(social.renderRelevantPeople({ nonsense: true }).ok, false)
assert.equal(social.resolveOwner({ nonsense: true }).text, '你')
checks.degrade_missing_corrupt_old_schema = true
console.log(JSON.stringify({ ok: true, checks, rendered_len: rt.length }))
'''


CHROME_CDP_SCRIPT = r'''
import assert from 'node:assert/strict'
import fs from 'node:fs'

const [port, url, shotPath, domPath] = process.argv.slice(2)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let targets = null
for (let i = 0; i < 100; i++) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`)
    const list = await res.json()
    if (Array.isArray(list) && list.some((t) => t.type === 'page')) { targets = list; break }
  } catch (e) { /* debugger endpoint not ready yet */ }
  await sleep(100)
}
assert.ok(targets, 'Chrome DevTools /json/list did not become ready')
const target = targets.find((t) => t.type === 'page')
const ws = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true })
  ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true })
})
let nextId = 1
const pending = new Map()
const exceptions = []
const consoleErrors = []
const logErrors = []
ws.addEventListener('message', async (ev) => {
  let raw = ev.data
  if (typeof raw !== 'string') {
    if (raw instanceof ArrayBuffer) raw = Buffer.from(raw).toString('utf8')
    else if (raw && typeof raw.text === 'function') raw = await raw.text()
    else raw = Buffer.from(raw).toString('utf8')
  }
  const msg = JSON.parse(raw)
  if (msg.id) {
    const entry = pending.get(msg.id)
    if (entry) {
      pending.delete(msg.id)
      if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)))
      else entry.resolve(msg.result)
    }
    return
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails || {}
    exceptions.push(String(d.text || '') + ' ' + String((d.exception && d.exception.description) || ''))
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push((msg.params.args || []).map((a) => String(a.value !== undefined ? a.value : (a.description || ''))).join(' '))
  } else if (msg.method === 'Log.entryAdded') {
    const entry = msg.params.entry || {}
    if (entry.level === 'error') logErrors.push(String(entry.text || '') + ' ' + String(entry.url || ''))
  }
})
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = nextId++
  pending.set(id, { resolve, reject })
  ws.send(JSON.stringify({ id, method, params }))
})
const evalValue = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (r.exceptionDetails) throw new Error('evaluate threw: ' + JSON.stringify(r.exceptionDetails))
  return r.result ? r.result.value : undefined
}
const waitFor = async (expr, label, timeout = 20000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    try { if (await evalValue(expr)) return true } catch (e) { /* page still loading */ }
    await sleep(120)
  }
  throw new Error('timed out waiting for ' + label)
}
await send('Runtime.enable')
await send('Log.enable')
await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1200, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url })
await waitFor("document.readyState === 'complete' && document.querySelectorAll('#personList .person-card').length >= 2 && document.querySelector('#detailTitle') && document.querySelector('#detailTitle').textContent.trim().length > 0", 'initial list and detail')
await waitFor("document.querySelector('#detailTitle').textContent.trim() === '阿澈' && document.querySelector('#confirmedList').innerText.includes('阿澈')", 'owner detail')
const clicked = await evalValue(`(() => { const b = document.querySelector('#personList .person-card[data-id="p_lin"]'); if (!b) return false; b.click(); return true })()`)
assert.equal(clicked, true, 'third-party card must be clickable')
await waitFor("document.querySelector('#detailTitle').textContent.trim() === '林秀兰' && document.querySelectorAll('#proposalsList .proposal-card').length >= 1 && document.querySelectorAll('#voiceTemplates .mini-card').length >= 1 && document.querySelector('#learnedList').innerText.includes('笑起来很和气') && document.querySelector('#confirmedList').innerText.includes('林秀兰') && document.querySelector('#voiceConsents').innerText.includes('已同意')", 'third-party detail sections')
const data = await evalValue(`(() => {
  const q = (s) => { const el = document.querySelector(s); return el ? el.innerText : '' }
  return {
    title: document.title,
    innerText: document.body.innerText,
    outerHTML: document.documentElement.outerHTML,
    listCount: document.querySelectorAll('#personList .person-card').length,
    listText: q('#personList'),
    detailTitle: q('#detailTitle'),
    confirmedText: q('#confirmedList'),
    learnedText: q('#learnedList'),
    proposalsText: q('#proposalsList'),
    voiceSummary: q('#voiceSummary'),
    voiceTemplates: q('#voiceTemplates'),
    voiceConsents: q('#voiceConsents'),
    addressText: q('#addressResolved'),
    relationsText: q('#relationsList'),
    errorVisible: !document.querySelector('#errorBar').hidden,
    errorText: q('#errorText'),
  }
})()`)
assert.equal(data.title, '小满的人物志')
assert.ok(data.innerText.includes('小满的人物志'))
assert.ok(data.innerText.includes('阿澈') && data.innerText.includes('林秀兰'))
assert.ok(data.listText.includes('阿澈') && data.listText.includes('林秀兰'))
assert.equal(data.detailTitle.trim(), '林秀兰')
assert.ok(data.confirmedText.includes('林秀兰'))
assert.ok(data.confirmedText.includes('正式姓名'))
assert.ok(data.confirmedText.includes('确定'))
assert.ok(data.learnedText.includes('笑起来很和气'))
assert.ok(data.learnedText.includes('小满的认识'))
assert.ok(data.proposalsText.includes('资料提案') && data.proposalsText.includes('待审议'))
assert.ok(data.proposalsText.includes('可能是退休教师'))
assert.ok(data.voiceSummary.includes('模板数量') && data.voiceSummary.includes('同意状态'))
assert.ok(data.voiceTemplates.includes('已确认') && data.voiceTemplates.includes('v1'))
assert.ok(data.voiceConsents.includes('已同意'))
assert.equal(data.errorVisible, false, data.errorText)
assert.equal(/\[object Object\]|undefined/.test(data.innerText), false, 'bad token in rendered innerText')
assert.equal(/\[object Object\]|undefined/.test(data.outerHTML), false, 'bad token in DOM outerHTML')
assert.deepEqual(exceptions, [], 'uncaught page exceptions: ' + JSON.stringify(exceptions))
assert.deepEqual(consoleErrors, [], 'console errors: ' + JSON.stringify(consoleErrors))
const pageLogErrors = logErrors.filter((x) => !x.includes('/favicon.ico'))
assert.deepEqual(pageLogErrors, [], 'browser log errors: ' + JSON.stringify(pageLogErrors))
fs.writeFileSync(domPath, data.outerHTML, 'utf8')
const shot = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'))
console.log(JSON.stringify({
  ok: true,
  title: data.title,
  listCount: data.listCount,
  listText: data.listText,
  detailTitle: data.detailTitle,
  confirmedText: data.confirmedText,
  learnedText: data.learnedText,
  proposalsText: data.proposalsText,
  voiceSummary: data.voiceSummary,
  voiceTemplates: data.voiceTemplates,
  voiceConsents: data.voiceConsents,
  addressText: data.addressText,
  relationsText: data.relationsText,
  errorVisible: data.errorVisible,
  errorText: data.errorText,
  innerTextSample: data.innerText.slice(0, 6000),
  domBadTokenMatches: 0,
  exceptions,
  consoleErrors,
  logErrors: pageLogErrors,
  favicon404: logErrors.length - pageLogErrors.length,
  innerTextLen: data.innerText.length,
  outerHTMLLen: data.outerHTML.length,
  screenshot: shotPath,
  dom: domPath,
}))
ws.close()
'''


NODE_REGRESSION_SCRIPT = r'''
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const cfgPath = process.argv[2]
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
const load = (p) => import(pathToFileURL(p).href)
const social = await load(cfg.socialJs)
const section = await load(cfg.sectionJs)
const persona = await load(cfg.personaJs)
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'))
const checks = {}

if (cfg.h2) {
  const a = readJson(cfg.h2.directOnly)
  const oa = social.resolveOwner(a)
  assert.equal(oa.text, '小澈')
  assert.equal(oa.intro, null)
  assert.equal(oa.relation, '家人')
  const ra = social.renderRelevantPeople(a, { text: '你好' })
  assert.equal(ra.ok, true)
  assert.ok(ra.text.includes('称呼：小澈（确定'), ra.text)
  assert.ok(ra.text.includes('关系：家人（确定'), ra.text)
  assert.equal(ra.text.includes('这是阿澈，我的家人'), false, ra.text)
  assert.equal(ra.text.includes('介绍：'), false, ra.text)

  const b = readJson(cfg.h2.relationChanged)
  const ob = social.resolveOwner(b)
  assert.equal(ob.relation, '朋友')
  assert.equal(ob.relation_kind, 'friend')
  assert.equal(ob.intro, null)
  const rb = social.renderRelevantPeople(b, { text: '你好' })
  assert.ok(rb.text.includes('关系：朋友（确定'), rb.text)
  assert.equal(rb.text.includes('这是阿澈，我的家人'), false, rb.text)
  assert.equal(rb.text.includes('介绍：'), false, rb.text)

  const c = readJson(cfg.h2.legit)
  const rc = social.renderRelevantPeople(c, { text: '小明' })
  assert.ok(rc.text.includes('明明'), rc.text)
  assert.ok(rc.text.includes('称呼：明明（确定'), rc.text)
  assert.ok(rc.text.includes('介绍：这是小明，我的朋友（确定'), rc.text)
  assert.ok(rc.text.includes('关系：朋友（确定'), rc.text)
  // Node's own H-2 consistency rule filters a stale intro even if a tampered snapshot carries one
  const tampered = JSON.parse(JSON.stringify(c))
  tampered.resolved['self>p_ming'].intro = '这是小明，我的家人'
  tampered.resolved['self>p_ming'].intro_certainty = 'confirmed'
  const rt_bad = social.renderRelevantPeople(tampered, { text: '小明' }).text
  assert.equal(rt_bad.includes('这是小明，我的家人'), false, rt_bad)
  assert.equal(rt_bad.includes('介绍：'), false, rt_bad)
  const good = JSON.parse(JSON.stringify(c))
  assert.ok(social.renderRelevantPeople(good, { text: '小明' }).text.includes('介绍：这是小明，我的朋友（确定'))
  checks.h2 = true
}

if (cfg.h3) {
  for (const dir of [cfg.h3.oldDir, cfg.h3.seedDir]) {
    persona.resetPersonaCache()
    const card = persona.readPersonaCard({ repoRoot: dir })
    assert.equal(card.initialized, true, JSON.stringify(card.sources))
    assert.equal(card.pack.anchor, '')
    const cardText = persona.renderPersonaCard(card)
    const parts = section.buildSectionParts({ personaCard: card })
    for (const txt of [cardText, parts.persona]) {
      assert.ok(txt.includes('小满'), txt)
      assert.ok(txt.includes('喜欢画画'), txt)
      assert.ok(txt.includes('边界'), txt)
      for (const bad of ['阿澈', '爸爸', '老爸', '主人', '叫用户', '家人']) {
        assert.equal(txt.includes(bad), false, 'persona leaked ' + bad + '\n' + txt)
      }
    }
  }
  checks.h3 = true
}

if (cfg.m5) {
  const snap = readJson(cfg.m5.snapshotPath)
  const rendered = social.renderRelevantPeople(snap, { text: '林秀兰' })
  assert.equal(rendered.ok, true, JSON.stringify(rendered))
  const rt = rendered.text
  assert.ok(rt.includes('林秀兰'), rt)
  assert.ok(rt.includes('笑起来很和气'), rt)
  assert.ok(rt.includes('她的认识'), rt)
  assert.ok(rt.includes('很亲近'), rt)
  for (const bad of ['0.87', '0.77', '0.123456', '0.234567', '亲疏：0.87', 'relationship_metrics', '关系数值']) {
    assert.equal(rt.includes(bad), false, 'numeric/internal leaked ' + bad + '\n' + rt)
  }
  checks.m5 = true
}

console.log(JSON.stringify({ ok: true, checks }))
'''


if __name__ == "__main__":
    unittest.main()
