# -*- coding: utf-8 -*-
"""Tests for the local speaker sidecar call-voice wiring.

Runs with the bundled Python 3.12 (no onnxruntime needed): the WeSpeaker
encoder is replaced with an injected fake embed_fn / patched encoder.  All
state lives under temporary data roots; the real data/ directory and the
live sidecar on port 8765 are never touched.
"""
from __future__ import annotations

import base64
import copy
import http.client
import io
import json
import math
import os
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.error
import urllib.request
import wave
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
VOICE_DIR = ROOT / "code" / "lab" / "voice"
RUNTIME_DIR = ROOT / "runtime" / "fish_runtime"
for _p in (str(VOICE_DIR), str(RUNTIME_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import call_voice_runtime as cvr
import diarize_lib
import speaker_service
from lifekernel.social import voice_settings
from lifekernel.social.ledger import SocialStore
from lifekernel.social.voiceprints import VoiceprintCustody

MODEL = "wespeaker_resnet34"
DIM = 8
VEC_A = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
VEC_B = [0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]
VEC_C = [0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0]


def make_wav_bytes(seconds=1.6, freq=220.0, sample_rate=16000, amplitude=0.25):
    n = int(seconds * sample_rate)
    t = np.arange(n, dtype=np.float64) / float(sample_rate)
    pcm = np.round(np.sin(2.0 * math.pi * freq * t) * amplitude * 32767.0).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def wav_b64(seconds=1.6, freq=220.0, **kwargs):
    return base64.b64encode(make_wav_bytes(seconds=seconds, freq=freq, **kwargs)).decode("ascii")


def all_files(root):
    return sorted(str(p.relative_to(root)).replace("\\", "/") for p in Path(root).rglob("*") if p.is_file())


def all_paths(root):
    return sorted(str(p.relative_to(root)).replace("\\", "/") for p in Path(root).rglob("*"))


def walk_keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from walk_keys(v)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_keys(item)


def assert_no_vectors(tc, value, label="response"):
    for key in walk_keys(value):
        low = key.lower()
        tc.assertNotIn("embedding", low, "%s leaked key %r" % (label, key))
        tc.assertNotIn("vector", low, "%s leaked key %r" % (label, key))
        tc.assertNotIn(".npy", low, "%s leaked key %r" % (label, key))
        tc.assertNotEqual(low, "path", "%s leaked key %r" % (label, key))
        tc.assertFalse(low.endswith("_path") or low.endswith("paths"), "%s leaked key %r" % (label, key))


class FakeEncoder:
    def __init__(self, vector=None):
        self.vector = np.asarray(vector if vector is not None else VEC_A, dtype=np.float32).ravel()
        self.embed_calls = 0

    def embed_pcm(self, pcm):
        self.embed_calls += 1
        vec = np.asarray(self.vector, dtype=np.float32).ravel()
        n = float(np.linalg.norm(vec))
        return (vec / n if n else vec).astype(np.float32)


def policy_for(call_id, scope=("enroll", "auto_update"), version="v1"):
    notice_text = "本次通话可能识别说话人用于更新人物档案，参与者可以拒绝。"
    return {
        "method": "in_call_notice",
        "notice_ref": "call:" + call_id,
        "notice_version": version,
        "notice_text": notice_text,
        "scope": list(scope),
        "evidence": [{
            "type": "call_notice",
            "notice_ref": "call:" + call_id,
            "notice_version": version,
            "call_id": call_id,
            "notice_text": notice_text,
        }],
    }


def seed_confirmed_person(root, *, person_id="p_owner", name="阿澈", vector=None,
                          enroll=False, is_owner=True):
    store = SocialStore(root)
    custody = VoiceprintCustody(root)
    store.create_person(writer="owner", display_name=name, person_id=person_id,
                        provisional=False, is_owner=bool(is_owner), basis="owner_setup")
    store.record_claim("person", person_id, "formal_name", name, layer="confirmed",
                       writer="owner", basis="owner_explicit", confidence=1.0)
    store.set_address(addressee=person_id, speaker="self", context="default",
                      direct=name, intro="这是%s" % name, formal=True,
                      layer="confirmed", writer="owner", basis="owner_explicit")
    store.add_relation(from_id="self", to_id=person_id, kind="family",
                       layer="confirmed", writer="owner", basis="owner_explicit")
    tpl = None
    consent = None
    if enroll:
        consent = custody.record_consent(
            person_id, status="granted", scope=("enroll", "auto_update"),
            method="explicit_in_call", by="owner",
            evidence=[{"type": "user_statement", "ref": "test_setup"}],
            notice_ref="setup:" + person_id,
        )
        vec = np.asarray(vector if vector is not None else VEC_A, dtype=np.float32)
        tpl = custody.enroll(
            person_id, vec, consent_id=consent["id"], model=MODEL,
            model_version="", channel="default", quality=0.9,
            writer="owner", status="confirmed", bind="owner_confirm",
            evidence_ref="test_setup",
        )
    return store, custody, tpl, consent


def seed_calibrated_owner(root, *, person_id="p_owner", vector=None):
    vector = np.asarray(vector if vector is not None else VEC_A, dtype=np.float32)
    other = np.asarray(VEC_B, dtype=np.float32)
    store = SocialStore(root)
    custody = VoiceprintCustody(root)
    store.create_person(writer="owner", display_name="阿澈", person_id=person_id,
                        provisional=False, is_owner=True, basis="owner_setup")
    cons = custody.record_consent(
        person_id, status="granted", scope=("enroll", "auto_update"),
        method="explicit_in_call", by="owner",
        evidence=[{"type": "user_statement", "ref": "test_setup"}],
        notice_ref="setup-consent-" + person_id,
    )
    custody.enroll(
        person_id, vector, consent_id=cons["id"], model=MODEL, model_version="",
        channel="default", quality=0.9, writer="owner", status="confirmed",
        bind="owner_confirm", evidence_ref="owner_setup",
    )

    def nrm(v):
        a = np.asarray(v, dtype=np.float32)
        n = float(np.linalg.norm(a))
        return (a / n if n else a).astype(np.float32)

    owner = nrm(vector)
    other_n = nrm(other)
    custody.calibrate([
        {"label": person_id, "embedding": owner},
        {"label": person_id, "embedding": nrm(owner + 0.03 * other_n)},
        {"label": "p_other_calib", "embedding": other_n},
        {"label": "p_other_calib", "embedding": nrm(other_n + 0.03 * owner)},
    ], model=MODEL, threshold=0.8, margin_threshold=0.05,
       provenance="synthetic_sidecar_test_only")
    return store, custody, owner


def http_json(method, url, body=None, token=None, raw_body=None):
    if raw_body is not None:
        data = raw_body
    elif body is None:
        data = None
    else:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token is not None:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            payload = {"raw": raw.decode("utf-8", "replace")}
        return exc.code, payload


def raw_http(port, method, path, body=None, headers=None):
    """Send a raw HTTP request with explicit Host/Origin/Content-Type control."""
    if isinstance(body, (bytes, bytearray)):
        data = bytes(body)
    elif body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    else:
        data = None
    hdrs = dict(headers or {})
    if not any(k.lower() == "host" for k in hdrs):
        hdrs["Host"] = "127.0.0.1:%d" % port
    if data is not None and not any(k.lower() == "content-length" for k in hdrs):
        hdrs["Content-Length"] = str(len(data))
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=15)
    try:
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        for k, v in hdrs.items():
            conn.putheader(k, v)
        conn.endheaders(data)
        resp = conn.getresponse()
        raw = resp.read()
        status = resp.status
        resp_headers = {k.lower(): v for k, v in resp.getheaders()}
        try:
            payload = json.loads(raw.decode("utf-8"))
        except Exception:
            payload = {"raw": raw.decode("utf-8", "replace")}
        return status, payload, resp_headers
    finally:
        conn.close()


class VoiceSidecarBase(unittest.TestCase):
    def setUp(self):
        td = tempfile.TemporaryDirectory(prefix="lysmor-call-voice-test-")
        self.addCleanup(td.cleanup)
        self.root = td.name
        self.registry = cvr.CallVoiceRegistry(root=self.root)
        self.addCleanup(self.registry.close)
        self._saved_registry = speaker_service._CALL_REGISTRY
        speaker_service._CALL_REGISTRY = self.registry
        self.addCleanup(self._restore_registry)
        self._saved_token = os.environ.get("LYSMOR_SPEAKER_TOKEN")
        self.addCleanup(self._restore_token)
        self._saved_allow_overrides = os.environ.get("LYSMOR_SPEAKER_ALLOW_OVERRIDES")
        os.environ.pop("LYSMOR_SPEAKER_ALLOW_OVERRIDES", None)
        self.addCleanup(self._restore_allow_overrides)

    def _restore_registry(self):
        speaker_service._CALL_REGISTRY = self._saved_registry

    def _restore_token(self):
        if self._saved_token is None:
            os.environ.pop("LYSMOR_SPEAKER_TOKEN", None)
        else:
            os.environ["LYSMOR_SPEAKER_TOKEN"] = self._saved_token

    def _restore_allow_overrides(self):
        if self._saved_allow_overrides is None:
            os.environ.pop("LYSMOR_SPEAKER_ALLOW_OVERRIDES", None)
        else:
            os.environ["LYSMOR_SPEAKER_ALLOW_OVERRIDES"] = self._saved_allow_overrides

    def enable_settings(self, **patch):
        data = {"enabled": True}
        data.update(patch)
        return voice_settings.write_voice_settings(self.root, data)

    def install_fake_speaker(self, encoder=None, *, available=True, reason="unavailable"):
        encoder = encoder or FakeEncoder()
        saved = {name: getattr(speaker_service, name)
                 for name in ("_check_available", "_get_encoder", "_load_profiles")}
        speaker_service._check_available = ((lambda require_legacy=False: {"available": True}) if available
                                            else (lambda require_legacy=False: {"available": False, "reason": reason}))
        speaker_service._get_encoder = lambda: encoder
        speaker_service._load_profiles = lambda: []

        def restore():
            for name, fn in saved.items():
                setattr(speaker_service, name, fn)

        self.addCleanup(restore)
        return encoder

    def start_http(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), speaker_service.SpeakerHandler)
        httpd.daemon_threads = True
        thread = threading.Thread(target=httpd.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        thread.start()

        def stop():
            httpd.shutdown()
            httpd.server_close()
            thread.join(2.0)

        self.addCleanup(stop)
        return "http://127.0.0.1:%d" % httpd.server_address[1]


class SidecarRuntimeTest(VoiceSidecarBase):
    # ------------------------------------------------------------------ 1 /embed
    def test_embed_endpoint_uses_fake_encoder_without_writes(self):
        encoder = self.install_fake_speaker(FakeEncoder([0.6, 0.8, 0.0, 0.0]))
        wav = make_wav_bytes(0.8, 220.0)
        out = speaker_service._embed_payload({"channel": "desk-mic"}, wav)
        self.assertTrue(out["ok"])
        self.assertEqual(out["dimension"], 4)
        self.assertEqual(out["model"], "wespeaker_resnet34")
        self.assertEqual(out["model_version"], "")
        self.assertEqual(out["channel"], "desk-mic")
        self.assertEqual(len(out["embedding"]), 4)
        self.assertAlmostEqual(out["embedding"][0], 0.6, places=5)
        self.assertAlmostEqual(out["embedding"][1], 0.8, places=5)
        self.assertEqual(encoder.embed_calls, 1)
        default = speaker_service._embed_payload({}, wav)
        self.assertEqual(default["channel"], "default")
        # no audit, no files, no vectors persisted
        self.assertEqual(all_paths(self.root), [])
        # explicit unavailability path
        saved = speaker_service._check_available
        speaker_service._check_available = lambda *args, **kwargs: {"available": False, "reason": "missing_model"}
        try:
            fail = speaker_service._embed_payload({}, wav)
        finally:
            speaker_service._check_available = saved
        self.assertFalse(fail["ok"])
        self.assertEqual(fail["code"], "E_SPEAKER_UNAVAILABLE")
        self.assertIn("missing_model", fail["error"])
        self.assertEqual(all_paths(self.root), [])

    # ------------------------------------------------------------------ 2 default off
    def test_default_disabled_call_and_diarize_zero_writes(self):
        encoder = self.install_fake_speaker(FakeEncoder(VEC_A))
        self.assertEqual(voice_settings.read_voice_settings(self.root)["enabled"], False)
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-off-1"})
        self.assertEqual(status, 200)
        self.assertTrue(opened["ok"])
        self.assertFalse(opened["enabled"])
        self.assertFalse(opened["effective_enabled"])
        self.assertIsNone(opened["policy"])
        # same call_id idempotent
        status2, opened2 = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-off-1"})
        self.assertEqual(status2, 200)
        self.assertEqual(opened, opened2)
        # diarize with call_id must not issue token nor leak embedding
        out = speaker_service._diarize_payload({"call_id": "call-off-1"}, make_wav_bytes(1.6))
        self.assertTrue(out["ok"])
        speech = [s for s in out["segments"] if s.get("kind") == "speech"]
        self.assertTrue(speech, "synthetic sine should be detected as speech")
        for seg in out["segments"]:
            self.assertNotIn("voiceToken", seg)
            self.assertNotIn("embedding", seg)
        assert_no_vectors(self, out, "disabled diarize")
        # explicit utterance on disabled session returns disabled result, zero writes
        status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-off-1", "utterance_id": "off-u1", "embedding": VEC_A,
            "speaker_cluster": "v1", "duration_ms": 1500, "quality": 0.9, "text": "你好",
            "observation": "声音有点沙哑", "observation_field": "recent",
        })
        self.assertEqual(status, 200)
        self.assertFalse(res["accepted"])
        self.assertEqual(res["reason"], "disabled")
        self.assertEqual(res["label"]["kind"], "disabled")
        assert_no_vectors(self, res, "disabled utterance")
        # end summary still writes nothing
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-off-1"})
        self.assertEqual(status, 200)
        self.assertTrue(ended["ended"])
        self.assertEqual(all_paths(self.root), [])
        self.assertEqual(SocialStore(self.root).events(), [])
        self.assertEqual(VoiceprintCustody(self.root).status()["template_count"], 0)

    # ------------------------------------------------------------------ 3 enabled flow
    def test_enabled_settings_call_creates_provisional_card_and_acquaintance_template(self):
        self.enable_settings()
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-on-1"})
        self.assertEqual(status, 200)
        self.assertTrue(opened["ok"])
        self.assertTrue(opened["enabled"])
        self.assertTrue(opened["effective_enabled"])
        self.assertTrue(opened["policy"]["notice_ref"].startswith("call:call-on-1:"))
        self.assertEqual(opened["policy"]["notice_version"], "v1")
        self.assertIn("enroll", opened["policy"]["scope"])
        assert_no_vectors(self, opened, "open")

        # explicit embeddings for deterministic testing
        for idx in range(2):
            status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "call-on-1", "utterance_id": "on-u%d" % (idx + 1),
                "embedding": VEC_C, "speaker_cluster": "v1",
                "duration_ms": 1500, "quality": 0.9, "text": "你好呀",
            })
            self.assertEqual(status, 200)
            self.assertTrue(res["accepted"])
            self.assertTrue(res["qualified"])
            self.assertEqual(res["reason"], "ok")
            self.assertEqual(res["cluster"], "v1")
            assert_no_vectors(self, res, "enabled utterance %d" % idx)
        status, status_payload = cvr.handle_call_post(self.registry, "/call/status", {"call_id": "call-on-1"})
        self.assertEqual(status, 200)
        self.assertTrue(status_payload["ok"])
        self.assertEqual(status_payload["call_id"], "call-on-1")
        self.assertTrue(status_payload["enabled"])
        self.assertEqual(status_payload["status"]["session_id"], "call-on-1")
        assert_no_vectors(self, status_payload, "call status")

        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-on-1"})
        self.assertEqual(status, 200)
        self.assertTrue(ended["ok"])
        self.assertTrue(ended["ended"])
        self.assertIn("summary", ended)
        self.assertGreaterEqual(ended["summary"]["acquaintance"], 1)
        self.assertGreaterEqual(ended["summary"]["cards_created"], 1)
        self.assertGreaterEqual(ended["summary"]["templates_enrolled"], 1)
        assert_no_vectors(self, ended, "call end")
        # removed from registry; status unknown
        self.assertEqual(self.registry.status("call-on-1"), {"ok": True, "active": False})

        # provisional card exists in the social ledger snapshot
        store = SocialStore(self.root)
        snap = store.read_snapshot()
        provisional = [(pid, p) for pid, p in snap.get("persons", {}).items() if p.get("provisional")]
        self.assertEqual(len(provisional), 1)
        pid, person = provisional[0]
        self.assertEqual(person["status"], "active")
        self.assertFalse(person.get("is_owner"))
        self.assertEqual(person.get("display_name"), "初识的客人")
        # no vectors in ledger/snapshot
        snap_text = (Path(self.root) / "state" / "social" / "snapshot.json").read_text(encoding="utf-8")
        events_text = (Path(self.root) / "state" / "social" / "events.jsonl").read_text(encoding="utf-8")
        for text in (snap_text, events_text):
            self.assertNotIn(".npy", text)
            self.assertNotIn('"embedding"', text)
            self.assertNotIn("raw_audio", text)

        # acquaintance template tied to the same person and consent record
        custody = VoiceprintCustody(self.root)
        summary = custody.status(pid)
        self.assertEqual(summary["template_count"], 1)
        tpl = summary["templates"][0]
        self.assertEqual(tpl["status"], "acquaintance")
        self.assertEqual(tpl["bind_status"], "acquaintance")
        self.assertEqual(tpl["lifecycle"], "active")
        self.assertEqual(tpl["person_id"], pid)
        self.assertEqual(tpl["channel"], "default")
        self.assertEqual(tpl["model"], MODEL)
        self.assertEqual(tpl["model_version"], "")
        self.assertEqual(tpl["consent_id"] is not None, True)
        consents = {c["id"]: c for c in summary.get("consents", [])}
        self.assertIn(tpl["consent_id"], consents)
        con = consents[tpl["consent_id"]]
        self.assertEqual(con["person_id"], pid)
        self.assertTrue(con["notice_ref"].startswith("call:call-on-1:"))
        self.assertEqual(con["session_id"], "call-on-1")
        self.assertEqual(con["scope"], ["enroll"])
        self.assertFalse(con.get("revoked"))
        self.assertNotIn(con.get("status"), ("denied", "refused", "revoked"))
        # call-level notice consent also recorded and bound to this call
        ledger_lines = [json.loads(x) for x in Path(custody.ledger_path).read_text(encoding="utf-8").splitlines() if x.strip()]
        call_consents = [e["payload"]["consent"] for e in ledger_lines
                         if e.get("kind") == "consent.recorded"
                         and e["payload"]["consent"].get("person_id") is None]
        self.assertEqual(len(call_consents), 1)
        self.assertTrue(call_consents[0]["notice_ref"].startswith("call:call-on-1:"))
        self.assertEqual(call_consents[0]["session_id"], "call-on-1")
        self.assertEqual(call_consents[0]["method"], "in_call_notice")

    def test_call_open_test_override_enabled_and_policy_unique_notice_ref(self):
        # production default: request-body overrides are refused and write nothing
        body1 = {
            "call_id": "override-1", "enabled": True,
            "consent_policy": policy_for("override-1", scope=("enroll",)),
        }
        status, rejected = cvr.handle_call_post(self.registry, "/call/open", body1)
        self.assertEqual(status, 403)
        self.assertFalse(rejected["ok"])
        self.assertEqual(rejected["code"], "E_OVERRIDE_FORBIDDEN")
        self.assertEqual(self.registry.status("override-1"), {"ok": True, "active": False})
        self.assertEqual(all_paths(self.root), [])
        # explicit test env switch allows the legacy override behavior
        os.environ["LYSMOR_SPEAKER_ALLOW_OVERRIDES"] = "1"
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {
            "call_id": "override-1", "enabled": True,
            "consent_policy": policy_for("override-1", scope=("enroll",)),
        })
        self.assertEqual(status, 200)
        self.assertTrue(opened["effective_enabled"])
        self.assertEqual(opened["policy"], {"notice_ref": "call:override-1", "notice_version": "v1", "scope": ["enroll"]})
        status, opened2 = cvr.handle_call_post(self.registry, "/call/open", {
            "call_id": "override-2", "enabled": True,
            "consent_policy": policy_for("override-2", scope=("enroll",)),
        })
        self.assertEqual(status, 200)
        self.assertNotEqual(opened["policy"]["notice_ref"], opened2["policy"]["notice_ref"])
        self.assertEqual(all_paths(self.root), [])
        # an override-opened session is not disabled by absent settings
        status, utter = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "override-1", "utterance_id": "ovr-u1",
            "embedding": VEC_A, "speaker_cluster": "v1",
            "duration_ms": 1500, "quality": 0.9, "text": "你好",
        })
        self.assertEqual(status, 200)
        self.assertIs(utter.get("ok"), True)
        self.assertTrue(utter["accepted"])

    # ------------------------------------------------------------------ 4 refusal / opt_out
    def test_refusal_phrases_and_opt_out_write_nothing(self):
        self.enable_settings()
        before = all_files(self.root)
        self.assertEqual(before, ["state/social/voiceprints/settings.json"])
        phrases = ["别记我声音", "别录我声音", "不要记录我的声音", "别用我的声纹", "我拒绝声纹"]
        cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-refuse-1"})
        for i, phrase in enumerate(phrases):
            cluster = "r%d" % (i + 1)
            status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "call-refuse-1", "utterance_id": "ref-%d" % i,
                "embedding": VEC_A, "speaker_cluster": cluster,
                "duration_ms": 1500, "quality": 0.9, "text": phrase,
            })
            self.assertEqual(status, 200)
            self.assertFalse(res["accepted"], phrase)
            self.assertEqual(res["reason"], "opted_out", phrase)
            self.assertTrue(res["label"].get("opted_out"), phrase)
            assert_no_vectors(self, res, "refusal")
        # explicit opt_out flag also refuses
        status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-refuse-1", "utterance_id": "ref-flag",
            "embedding": VEC_A, "speaker_cluster": "r-flag",
            "duration_ms": 1500, "quality": 0.9, "text": "今天天气不错", "opt_out": True,
        })
        self.assertEqual(status, 200)
        self.assertEqual(res["reason"], "opted_out")
        # same cluster stays opted out on later normal text (no persistence)
        status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-refuse-1", "utterance_id": "ref-after",
            "embedding": VEC_A, "speaker_cluster": "r1",
            "duration_ms": 1500, "quality": 0.9, "text": "今天天气不错",
        })
        self.assertEqual(status, 200)
        self.assertEqual(res["reason"], "opted_out")
        self.assertTrue(res["label"].get("opted_out"))
        self.assertEqual(all_files(self.root), before)
        self.assertFalse((Path(self.root) / "state" / "social" / "events.jsonl").exists())
        self.assertFalse((Path(self.root) / "state" / "social" / "voiceprints" / "custody.jsonl").exists())
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-refuse-1"})
        self.assertTrue(ended["ended"])
        self.assertEqual(all_files(self.root), before)

    # ------------------------------------------------------------------ 5 confirm_speaker
    def test_confirm_binds_provisional_card_to_confirmed_person_without_duplicate(self):
        self.enable_settings()
        store, custody, _tpl, _consent = seed_confirmed_person(self.root, enroll=False)
        cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-confirm-1"})
        for idx in range(2):
            status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "call-confirm-1", "utterance_id": "cf-u%d" % idx,
                "embedding": VEC_C, "speaker_cluster": "v1",
                "duration_ms": 1500, "quality": 0.9, "text": "你好",
            })
            self.assertEqual(status, 200)
            self.assertTrue(res["accepted"])
        # settle async enrollment before reading the provisional card id
        session = self.registry.get_or_open_session("call-confirm-1")
        session.flush_pending()
        snap = store.read_snapshot()
        provisional = [pid for pid, p in snap["persons"].items() if p.get("provisional")]
        self.assertEqual(len(provisional), 1)
        old_pid = provisional[0]
        cust_before = custody.status(old_pid)
        self.assertEqual(cust_before["template_count"], 1)
        old_tid = cust_before["templates"][0]["id"]

        status, res = cvr.handle_call_post(self.registry, "/call/confirm", {
            "call_id": "call-confirm-1", "cluster": "v1",
            "person_id": "p_owner", "basis": "owner_said_this_is_ache",
        })
        self.assertEqual(status, 200)
        self.assertTrue(res["ok"])
        self.assertIs(res.get("ok"), True)
        self.assertEqual(res["person_id"], "p_owner")
        self.assertEqual(res["old_person_id"], old_pid)
        self.assertEqual(res["old_person_status"], "merged")
        self.assertTrue(res["merged_old_person"])
        self.assertIn(old_tid, res.get("bound_template_ids") or res.get("template_ids") or [])
        self.assertEqual(res["label"]["kind"], "matched")
        self.assertEqual(res["label"]["person_id"], "p_owner")
        self.assertEqual(res["label"]["text"], "阿澈")
        assert_no_vectors(self, res, "confirm")

        # old provisional card merged into target; only one active confirmed person
        old_person = store.get_person(old_pid)
        self.assertEqual(old_person["status"], "merged")
        self.assertEqual(old_person.get("merged_into"), "p_owner")
        target = store.get_person("p_owner")
        self.assertEqual(target["status"], "active")
        self.assertFalse(target.get("provisional"))
        snap2 = store.read_snapshot()
        active_provisional = [pid for pid, p in snap2["persons"].items()
                              if p.get("status") == "active" and p.get("provisional")]
        self.assertEqual(active_provisional, [])

        # template bound to target as confirmed; no duplicate active template
        cust_target = custody.status("p_owner")
        self.assertEqual(cust_target["template_count"], 1)
        tpl = cust_target["templates"][0]
        self.assertEqual(tpl["id"], old_tid)
        self.assertEqual(tpl["person_id"], "p_owner")
        self.assertEqual(tpl["status"], "confirmed")
        self.assertEqual(tpl["bind_status"], "confirmed")
        self.assertEqual(tpl["lifecycle"], "active")
        self.assertFalse(tpl.get("quarantined"))
        self.assertEqual(custody.status()["active_templates"], 1)

        # idempotent second confirm: no new bind, same result markers
        events_before = len(store.events())
        status2, res2 = cvr.handle_call_post(self.registry, "/call/confirm", {
            "call_id": "call-confirm-1", "cluster": "v1", "person_id": "p_owner",
            "basis": "again",
        })
        self.assertEqual(status2, 200)
        self.assertTrue(res2["ok"])
        self.assertTrue(res2.get("idempotent") or res2.get("already_confirmed"))
        self.assertEqual(custody.status("p_owner")["template_count"], 1)
        self.assertEqual(custody.status()["active_templates"], 1)
        self.assertEqual(len(store.events()), events_before)
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-confirm-1"})
        self.assertTrue(ended["ended"])
        assert_no_vectors(self, ended, "end after confirm")

    # ------------------------------------------------------------------ 6 reject_speaker
    def test_reject_speaker_quarantines_template_and_isolates_cluster(self):
        self.enable_settings()
        store, custody, tpl, _consent = seed_confirmed_person(
            self.root, person_id="p_bad", name="误认的人", vector=VEC_B, enroll=True, is_owner=False)
        bad_tid = tpl["id"] if "id" in tpl else tpl["template_id"]
        cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-reject-1"})
        status, first = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-reject-1", "utterance_id": "rj-u1",
            "embedding": VEC_B, "speaker_cluster": "v1",
            "duration_ms": 1500, "quality": 0.9, "text": "你好",
        })
        self.assertEqual(status, 200)
        self.assertTrue(first["accepted"])
        status, res = cvr.handle_call_post(self.registry, "/call/reject", {
            "call_id": "call-reject-1", "cluster": "v1",
            "candidate_person_id": "p_bad", "reason": "owner_says_wrong_person",
        })
        self.assertEqual(status, 200)
        self.assertTrue(res["ok"])
        self.assertIs(res.get("ok"), True)
        self.assertTrue(res["isolated"])
        self.assertEqual(res["candidate_person_id"], "p_bad")
        self.assertIn(bad_tid, res.get("quarantined_template_ids") or res.get("quarantined") or [])
        self.assertEqual(res["label"]["text"], "另一位声音")
        assert_no_vectors(self, res, "reject")
        # custody template quarantined
        rec = custody.get_template(bad_tid)
        self.assertEqual(rec["lifecycle"], "quarantined")
        self.assertTrue(rec.get("quarantined"))
        self.assertFalse(rec.get("active", True))
        self.assertEqual(custody.status("p_bad")["template_counts"]["active"], 0)
        # subsequent same cluster stays isolated and writes no new match events
        ledger_before = Path(custody.ledger_path).read_text(encoding="utf-8")
        status2, after = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-reject-1", "utterance_id": "rj-u2",
            "embedding": VEC_B, "speaker_cluster": "v1",
            "duration_ms": 1500, "quality": 0.9, "text": "你好",
        })
        self.assertEqual(status2, 200)
        self.assertFalse(after["accepted"])
        self.assertEqual(after["reason"], "speaker_isolated")
        self.assertEqual(Path(custody.ledger_path).read_text(encoding="utf-8"), ledger_before)
        status, stat = cvr.handle_call_post(self.registry, "/call/status", {"call_id": "call-reject-1"})
        self.assertEqual(status, 200)
        self.assertTrue(stat["status"]["clusters"]["v1"]["isolated"])
        self.assertEqual(stat["status"]["clusters"]["v1"]["reason"], "candidate_rejected")
        assert_no_vectors(self, stat, "status after reject")

    # ------------------------------------------------------------------ 7 end idempotent
    def test_call_end_is_idempotent_and_returns_sanitized_summary(self):
        self.enable_settings()
        cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-end-1"})
        status, first = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-end-1"})
        self.assertEqual(status, 200)
        self.assertTrue(first["ok"])
        self.assertTrue(first["ended"])
        self.assertIn("summary", first)
        self.assertEqual(first["summary"]["session_id"], "call-end-1")
        self.assertEqual(first["confirmed"], first["summary"]["confirmed"])
        assert_no_vectors(self, first, "end first")
        status, second = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-end-1"})
        self.assertEqual(status, 200)
        self.assertEqual(second, {"ok": True, "ended": False})
        status, unknown = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "never-opened"})
        self.assertEqual(status, 200)
        self.assertEqual(unknown, {"ok": True, "ended": False})
        # subsequent utterance targets a removed call -> 404
        status, err = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-end-1", "embedding": VEC_A, "speaker_cluster": "v1",
            "duration_ms": 1500, "quality": 0.9,
        })
        self.assertEqual(status, 404)
        self.assertEqual(err["code"], "E_UNKNOWN_CALL")
        # unknown status returns exactly the inactive marker
        status, st = cvr.handle_call_post(self.registry, "/call/status", {"call_id": "call-end-1"})
        self.assertEqual(status, 200)
        self.assertEqual(st, {"ok": True, "active": False})

    # ------------------------------------------------------------------ 8 diarize + token + clusters
    def test_diarize_with_call_id_issues_single_use_tokens_and_stable_clusters(self):
        self.enable_settings()
        encoder = self.install_fake_speaker(FakeEncoder(VEC_A))
        wav = make_wav_bytes(1.6, 220.0)
        out1 = speaker_service._diarize_payload({"call_id": "call-diar-1"}, wav)
        self.assertTrue(out1["ok"])
        speech1 = [s for s in out1["segments"] if s.get("kind") == "speech"]
        self.assertTrue(speech1)
        for seg in speech1:
            self.assertTrue(isinstance(seg.get("voiceToken"), str) and seg["voiceToken"].startswith("vtok_"))
            # legacy fields preserved
            for field in ("startMs", "endMs", "kind", "speakerKey", "speakerLabel",
                          "personId", "profileMatched", "owner", "ownerScore", "score"):
                self.assertIn(field, seg)
        for seg in out1["segments"]:
            self.assertNotIn("embedding", seg)
            self.assertNotIn("quality", seg)
        assert_no_vectors(self, out1, "diarize 1")
        tok1 = speech1[0]["voiceToken"]
        # token payload cached inside sidecar memory only
        payload = self.registry._tokens[tok1]["payload"]
        self.assertEqual(payload["cluster"], "v1")
        self.assertEqual(payload["model"], MODEL)
        self.assertEqual(payload["model_version"], "")
        self.assertEqual(payload["channel"], "default")
        self.assertGreaterEqual(payload["duration_ms"], 800)
        self.assertGreaterEqual(payload["quality"], 0.6)
        self.assertLessEqual(payload["quality"], 1.0)

        # second request same voice -> same stable cluster v1, fresh token
        out2 = speaker_service._diarize_payload({"call_id": "call-diar-1", "channel": "phone"}, wav)
        speech2 = [s for s in out2["segments"] if s.get("kind") == "speech"]
        self.assertTrue(speech2)
        tok2 = speech2[0]["voiceToken"]
        self.assertNotEqual(tok1, tok2)
        state = self.registry.cluster_state("call-diar-1")
        self.assertEqual(len(state["prototypes"]), 1)
        self.assertEqual(state["prototypes"][0]["cluster"], "v1")
        self.assertEqual(self.registry._tokens[tok2]["payload"]["channel"], "phone")
        assert_no_vectors(self, out2, "diarize 2")

        # consume token1 via /call/utterance, one-time only
        status, res1 = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-diar-1", "token": tok1, "utterance_id": "diar-u1", "text": "你好呀",
        })
        self.assertEqual(status, 200)
        self.assertTrue(res1["accepted"])
        self.assertTrue(res1["qualified"])
        self.assertEqual(res1["cluster"], "v1")
        self.assertEqual(res1["utterance_id"], "diar-u1")
        assert_no_vectors(self, res1, "token utterance 1")
        status, reused = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-diar-1", "token": tok1, "utterance_id": "diar-u1b",
        })
        self.assertEqual(status, 200)
        self.assertFalse(reused["ok"])
        self.assertEqual(reused["code"], "E_UNKNOWN_TOKEN")
        # token for another call is rejected and not consumed
        status, wrong_call = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-other", "token": tok2, "utterance_id": "diar-wrong",
        })
        self.assertEqual(status, 404)
        # consume token2 on the right call -> same cluster; two samples trigger enrollment
        status, res2 = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-diar-1", "token": tok2, "utterance_id": "diar-u2", "text": "今天不错",
        })
        self.assertEqual(status, 200)
        self.assertTrue(res2["accepted"])
        self.assertTrue(res2["qualified"])
        self.assertEqual(res2["cluster"], "v1")
        assert_no_vectors(self, res2, "token utterance 2")

        # different voice -> new stable cluster v2
        encoder.vector = np.asarray(VEC_B, dtype=np.float32)
        out3 = speaker_service._diarize_payload({"call_id": "call-diar-1"}, wav)
        speech3 = [s for s in out3["segments"] if s.get("kind") == "speech"]
        self.assertTrue(speech3)
        tok3 = speech3[0]["voiceToken"]
        status, res3 = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-diar-1", "token": tok3, "utterance_id": "diar-u3", "text": "另一个人",
        })
        self.assertEqual(status, 200)
        self.assertEqual(res3["cluster"], "v2")
        self.assertEqual([p["cluster"] for p in self.registry.cluster_state("call-diar-1")["prototypes"]], ["v1", "v2"])

        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "call-diar-1"})
        self.assertEqual(status, 200)
        self.assertTrue(ended["ended"])
        self.assertGreaterEqual(ended["summary"]["acquaintance"], 1)
        self.assertGreaterEqual(ended["summary"]["templates_enrolled"], 1)
        # after end tokens invalidated
        status, stale = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "call-diar-1", "token": tok3, "utterance_id": "diar-after",
        })
        self.assertEqual(status, 404)
        snap = SocialStore(self.root).read_snapshot()
        prov = [pid for pid, p in snap["persons"].items() if p.get("provisional")]
        self.assertEqual(len(prov), 1)
        self.assertEqual(VoiceprintCustody(self.root).status(prov[0])["templates"][0]["status"], "acquaintance")

    def test_diarize_lib_include_embeddings_and_quality_default_unchanged(self):
        wav = make_wav_bytes(1.6, 220.0)
        pcm = diarize_lib.decode_wav_bytes(wav)
        enc = FakeEncoder(VEC_A)
        default = diarize_lib.diarize_pcm(pcm, profiles=[], embed_fn=enc.embed_pcm)
        d_speech = [s for s in default["segments"] if s["kind"] == "speech"]
        self.assertTrue(d_speech)
        for seg in default["segments"]:
            self.assertNotIn("embedding", seg)
            self.assertNotIn("quality", seg)
        enriched = diarize_lib.diarize_pcm(pcm, profiles=[], embed_fn=enc.embed_pcm, include_embeddings=True)
        e_speech = [s for s in enriched["segments"] if s["kind"] == "speech"]
        self.assertTrue(e_speech)
        for seg in e_speech:
            self.assertIn("embedding", seg)
            self.assertIn("quality", seg)
            emb = np.asarray(seg["embedding"], dtype=np.float32)
            self.assertEqual(emb.shape, (DIM,))
            self.assertAlmostEqual(float(np.linalg.norm(emb)), 1.0, places=5)
            self.assertGreaterEqual(seg["quality"], 0.6)
            self.assertLessEqual(seg["quality"], 1.0)
        for seg in enriched["segments"]:
            if seg["kind"] != "speech":
                self.assertNotIn("embedding", seg)
        # old fields identical in both modes
        self.assertEqual([s["kind"] for s in default["segments"]], [s["kind"] for s in enriched["segments"]])
        self.assertEqual(default["durationMs"], enriched["durationMs"])
        self.assertEqual(default["speechMs"], enriched["speechMs"])

    # ------------------------------------------------------------------ 9 recursive sanitizer
    def test_sanitizer_recursively_removes_embedding_vector_path_keys(self):
        dirty = {
            "ok": True,
            "embedding": [1.0, 2.0],
            "vector": [3.0],
            "path": "/tmp/x.npy",
            "paths": ["a"],
            "nested": {
                "keep": "yes",
                "template_embedding": [1],
                "vectors": [[1]],
                "weights.npy": "x",
                "raw_audio": "data",
                "list": [{"embedding": [1], "safe": 4, "a_path": "p"}],
            },
            "numbers": [1, 2.5, None],
            "numpy_float": np.float32(0.5),
        }
        clean = cvr.sanitize_result(dirty)
        self.assertEqual(clean["ok"], True)
        self.assertEqual(clean["nested"]["keep"], "yes")
        self.assertEqual(clean["nested"]["list"], [{"safe": 4}])
        self.assertEqual(clean["numbers"], [1, 2.5, None])
        assert_no_vectors(self, clean, "sanitize_result")
        # all public call endpoints already produce sanitized payloads
        self.enable_settings()
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "call-san-1"})
        assert_no_vectors(self, opened, "open sanitized")

    # ------------------------------------------------------------------ 10 real HTTP layer
    def test_real_http_auth_errors_and_full_chain(self):
        token = "sidecar-secret-token"
        os.environ["LYSMOR_SPEAKER_TOKEN"] = token
        self.enable_settings()
        encoder = self.install_fake_speaker(FakeEncoder(VEC_A))
        base = self.start_http()
        wav_b64_str = wav_b64(1.6, 220.0)

        # auth on POST endpoints and GET /call/status; /health stays open
        status, health = http_json("GET", base + "/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        status, unauth = http_json("POST", base + "/call/open", {"call_id": "h-unauth"})
        self.assertEqual(status, 401)
        self.assertEqual(unauth["code"], "E_UNAUTHORIZED")
        status, wrong = http_json("POST", base + "/embed", {"audio": wav_b64_str}, token="wrong")
        self.assertEqual(status, 401)
        status, unauth = http_json("GET", base + "/call/status?call_id=x")
        self.assertEqual(status, 401)

        # 400s: invalid call_id, missing audio, Invalid json, bad call_id length
        status, bad = http_json("POST", base + "/call/open", {"call_id": ""}, token=token)
        self.assertEqual(status, 400)
        self.assertEqual(bad["code"], "E_BAD_REQUEST")
        status, bad = http_json("POST", base + "/call/open", raw_body=b"{not json", token=token)
        self.assertEqual(status, 400)
        status, bad = http_json("POST", base + "/embed", {"audio": wav_b64_str, "channel": 7}, token=token)
        self.assertEqual(status, 400)
        status, bad = http_json("POST", base + "/embed", {"audio": "not-base64!!"}, token=token)
        self.assertEqual(status, 400)
        status, bad = http_json("POST", base + "/diarize", {"call_id": "x" * 201, "audio": wav_b64_str}, token=token)
        self.assertEqual(status, 400)
        status, bad = http_json("GET", base + "/call/status?call_id=", token=token)
        self.assertEqual(status, 400)
        # 404s: unknown call on actions, unknown route
        status, missing = http_json("POST", base + "/call/utterance", {"call_id": "nope", "token": "vtok_x"}, token=token)
        self.assertEqual(status, 404)
        self.assertEqual(missing["code"], "E_UNKNOWN_CALL")
        status, missing = http_json("POST", base + "/call/confirm", {"call_id": "nope", "cluster": "v1", "person_id": "p_owner"}, token=token)
        self.assertEqual(status, 404)
        status, missing = http_json("POST", base + "/call/nope", {"call_id": "nope"}, token=token)
        self.assertEqual(status, 404)
        status, missing = http_json("GET", base + "/nope")
        self.assertEqual(status, 404)

        # /embed over HTTP with fake encoder, no writes
        before = all_files(self.root)
        status, emb = http_json("POST", base + "/embed", {"audio": wav_b64_str, "channel": "phone"}, token=token)
        self.assertEqual(status, 200)
        self.assertTrue(emb["ok"])
        self.assertEqual(emb["dimension"], DIM)
        self.assertEqual(emb["model"], MODEL)
        self.assertEqual(emb["model_version"], "")
        self.assertEqual(emb["channel"], "phone")
        self.assertEqual(len(emb["embedding"]), DIM)
        self.assertEqual(all_files(self.root), before)

        # unknown/inactive call status
        status, st = http_json("GET", base + "/call/status?call_id=unknown-http", token=token)
        self.assertEqual(status, 200)
        self.assertEqual(st, {"ok": True, "active": False})

        # complete chain: open -> diarize(token) -> utterance x2 -> status -> end
        status, opened = http_json("POST", base + "/call/open", {"call_id": "http-call-1"}, token=token)
        self.assertEqual(status, 200)
        self.assertIs(opened.get("ok"), True)
        self.assertTrue(opened["enabled"] and opened["effective_enabled"])
        self.assertTrue(opened["policy"]["notice_ref"].startswith("call:http-call-1:"))
        assert_no_vectors(self, opened, "http open")

        tokens = []
        for _ in range(2):
            status, diar = http_json("POST", base + "/diarize", {
                "audio": wav_b64_str, "call_id": "http-call-1", "channel": "phone",
            }, token=token)
            self.assertEqual(status, 200)
            self.assertTrue(diar["ok"])
            speech = [s for s in diar["segments"] if s.get("kind") == "speech"]
            self.assertTrue(speech)
            self.assertTrue(speech[0].get("voiceToken", "").startswith("vtok_"))
            assert_no_vectors(self, diar, "http diarize")
            tokens.append(speech[0]["voiceToken"])

        for i, tok in enumerate(tokens):
            status, res = http_json("POST", base + "/call/utterance", {
                "call_id": "http-call-1", "token": tok, "text": "你好呀",
                "utterance_id": "http-u%d" % i,
            }, token=token)
            self.assertEqual(status, 200)
            self.assertIs(res.get("ok"), True, "real /call/utterance success must carry ok:true")
            self.assertTrue(res["accepted"])
            self.assertTrue(res["qualified"])
            self.assertEqual(res["cluster"], "v1")
            assert_no_vectors(self, res, "http utterance %d" % i)
        status, unknown_tok = http_json("POST", base + "/call/utterance", {
            "call_id": "http-call-1", "token": "vtok_bogus", "utterance_id": "http-u-bad",
        }, token=token)
        self.assertEqual(status, 200)
        self.assertEqual(unknown_tok["code"], "E_UNKNOWN_TOKEN")
        self.assertIs(unknown_tok.get("ok"), False)
        status, st = http_json("GET", base + "/call/status?call_id=http-call-1", token=token)
        self.assertEqual(status, 200)
        self.assertTrue(st["ok"])
        self.assertIs(st.get("ok"), True)
        self.assertEqual(st["call_id"], "http-call-1")
        self.assertTrue(st["effective_enabled"])
        assert_no_vectors(self, st, "http status")
        status, ended = http_json("POST", base + "/call/end", {"call_id": "http-call-1"}, token=token)
        self.assertEqual(status, 200)
        self.assertIs(ended.get("ok"), True)
        self.assertTrue(ended["ended"])
        self.assertGreaterEqual(ended["summary"]["acquaintance"], 1)
        assert_no_vectors(self, ended, "http end")
        status, again = http_json("POST", base + "/call/end", {"call_id": "http-call-1"}, token=token)
        self.assertEqual(status, 200)
        self.assertEqual(again, {"ok": True, "ended": False})
        status, st = http_json("POST", base + "/call/status", {"call_id": "http-call-1"}, token=token)
        self.assertEqual(st, {"ok": True, "active": False})
        snap = SocialStore(self.root).read_snapshot()
        prov = [pid for pid, p in snap["persons"].items() if p.get("provisional")]
        self.assertEqual(len(prov), 1)
        tpls = VoiceprintCustody(self.root).status(prov[0])["templates"]
        self.assertEqual(len(tpls), 1)
        self.assertEqual(tpls[0]["status"], "acquaintance")
        self.assertGreaterEqual(encoder.embed_calls, 1)

    # ------------------------------------------------------------------ B-1 HTTP security
    def test_http_security_origin_host_content_type_and_override_gate(self):
        os.environ.pop("LYSMOR_SPEAKER_TOKEN", None)
        os.environ.pop("LYSMOR_SPEAKER_ALLOW_OVERRIDES", None)
        self.install_fake_speaker(FakeEncoder(VEC_A))
        base = self.start_http()
        port = urlsplit(base).port
        body = {
            "call_id": "csrf-call", "enabled": True,
            "consent_policy": policy_for("csrf-call", scope=("enroll",)),
        }
        # malicious cross-origin simple POST, no bearer -> refused, zero writes
        status, payload, headers = raw_http(port, "POST", "/call/open", body, {
            "Content-Type": "text/plain", "Origin": "https://evil.example",
        })
        self.assertIn(status, (403, 415))
        self.assertFalse(payload.get("ok"))
        self.assertNotIn("access-control-allow-origin", headers)
        self.assertEqual(self.registry.status("csrf-call"), {"ok": True, "active": False})
        self.assertEqual(all_paths(self.root), [])

        # missing / non-json Content-Type on POST -> 415
        status, payload, _ = raw_http(port, "POST", "/call/open", body, {})
        self.assertEqual(status, 415)
        self.assertEqual(payload.get("code"), "E_UNSUPPORTED_MEDIA_TYPE")
        self.assertFalse(payload.get("ok"))
        for ctype in ("text/plain", "application/x-www-form-urlencoded", "multipart/form-data"):
            status, payload, _ = raw_http(port, "POST", "/call/open", body, {"Content-Type": ctype})
            self.assertEqual(status, 415, ctype)
            self.assertEqual(payload.get("code"), "E_UNSUPPORTED_MEDIA_TYPE")

        # cross-origin Origin even with JSON -> 403; GET /health and /call/status also guarded
        status, payload, _ = raw_http(port, "POST", "/call/open", body, {
            "Content-Type": "application/json", "Origin": "https://evil.example",
        })
        self.assertEqual(status, 403)
        self.assertEqual(payload.get("code"), "E_FORBIDDEN_ORIGIN")
        status, payload, _ = raw_http(port, "GET", "/health", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)
        self.assertEqual(payload.get("code"), "E_FORBIDDEN_ORIGIN")
        status, payload, _ = raw_http(port, "GET", "/call/status?call_id=x", headers={"Origin": "https://evil.example"})
        self.assertEqual(status, 403)

        # malicious Host -> 403 on POST and GET
        status, payload, _ = raw_http(port, "POST", "/call/open", body, {
            "Host": "evil.example", "Content-Type": "application/json",
        })
        self.assertEqual(status, 403)
        status, payload, _ = raw_http(port, "GET", "/health", headers={"Host": "evil.example:80"})
        self.assertEqual(status, 403)
        status, payload, _ = raw_http(port, "GET", "/call/status?call_id=x", headers={"Host": "evil.example"})
        self.assertEqual(status, 403)

        # still zero state writes after all rejected requests
        self.assertEqual(self.registry.status("csrf-call"), {"ok": True, "active": False})
        self.assertEqual(all_paths(self.root), [])

        # loopback Host variants and same-origin http Origin are allowed; no CORS header
        for host in ("127.0.0.1:%d" % port, "localhost:%d" % port, "[::1]:%d" % port):
            status, health, headers = raw_http(port, "GET", "/health", headers={"Host": host})
            self.assertEqual(status, 200, host)
            self.assertTrue(health["ok"])
            self.assertNotIn("access-control-allow-origin", headers)
        status, health, headers = raw_http(port, "GET", "/health", headers={"Origin": base})
        self.assertEqual(status, 200)
        self.assertNotIn("access-control-allow-origin", headers)

        # normal server-to-server JSON without Origin succeeds (case/charset allowed)
        self.enable_settings()
        status, opened, headers = raw_http(port, "POST", "/call/open", {"call_id": "normal-call"}, {
            "Content-Type": "Application/JSON; charset=UTF-8",
        })
        self.assertEqual(status, 200)
        self.assertIs(opened.get("ok"), True)
        self.assertTrue(opened["effective_enabled"])
        self.assertNotIn("access-control-allow-origin", headers)

        # production default refuses override over HTTP; env=1 enables it
        status, denied, _ = raw_http(port, "POST", "/call/open", body, {"Content-Type": "application/json"})
        self.assertEqual(status, 403)
        self.assertEqual(denied.get("code"), "E_OVERRIDE_FORBIDDEN")
        self.assertEqual(self.registry.status("csrf-call"), {"ok": True, "active": False})
        os.environ["LYSMOR_SPEAKER_ALLOW_OVERRIDES"] = "1"
        status, allowed, _ = raw_http(port, "POST", "/call/open", body, {"Content-Type": "application/json"})
        self.assertEqual(status, 200)
        self.assertTrue(allowed["effective_enabled"])

        # /embed also rejects non-JSON POST before touching encoder
        status, payload, _ = raw_http(port, "POST", "/embed", {"audio": wav_b64(0.5)}, {
            "Content-Type": "text/plain",
        })
        self.assertEqual(status, 415)
        self.assertEqual(payload.get("code"), "E_UNSUPPORTED_MEDIA_TYPE")

    # ------------------------------------------------------------------ H-1 ok contract
    def test_success_responses_have_ok_true_and_match_plugin_shape(self):
        self.enable_settings()
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "ok-shape-1"})
        self.assertEqual(status, 200)
        self.assertIs(opened.get("ok"), True)
        status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "ok-shape-1", "utterance_id": "ok-u1",
            "embedding": VEC_A, "speaker_cluster": "v1",
            "duration_ms": 1500, "quality": 0.9, "text": "你好",
        })
        self.assertEqual(status, 200)
        self.assertIs(res.get("ok"), True)
        self.assertTrue(res["accepted"])
        # plugin speakerSidecarPost / social branch: data.ok === true && data.accepted !== undefined
        plugin_accepts = (res.get("ok") is True and res.get("accepted") is not None)
        self.assertTrue(plugin_accepts, "real registry payload must satisfy plugin ok/accepted shape")
        status, bad = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "ok-shape-1", "token": "vtok_bogus", "utterance_id": "ok-bad",
        })
        self.assertEqual(status, 200)
        self.assertIs(bad.get("ok"), False)
        self.assertEqual(bad.get("code"), "E_UNKNOWN_TOKEN")
        status, st = cvr.handle_call_post(self.registry, "/call/status", {"call_id": "ok-shape-1"})
        self.assertEqual(status, 200)
        self.assertIs(st.get("ok"), True)
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "ok-shape-1"})
        self.assertEqual(status, 200)
        self.assertIs(ended.get("ok"), True)
        self.assertTrue(ended["ended"])

    # ------------------------------------------------------------------ M-1 mid-call disable
    def test_disable_settings_mid_call_blocks_tokens_and_utterances(self):
        self.enable_settings()
        self.install_fake_speaker(FakeEncoder(VEC_A))
        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "live-call"})
        self.assertEqual(status, 200)
        self.assertTrue(opened["effective_enabled"])
        out = speaker_service._diarize_payload({"call_id": "live-call"}, make_wav_bytes(1.6))
        self.assertTrue(out["ok"])
        speech = [s for s in out["segments"] if s.get("kind") == "speech"]
        self.assertTrue(speech)
        token = speech[0].get("voiceToken")
        self.assertTrue(token and token.startswith("vtok_"))

        # owner turns the feature off while the call is active
        voice_settings.write_voice_settings(self.root, {"enabled": False})
        recon = self.registry.open_call("live-call")
        self.assertFalse(recon["session"].enabled)
        self.assertFalse(recon["session"].effective_enabled)
        out2 = speaker_service._diarize_payload({"call_id": "live-call"}, make_wav_bytes(1.6))
        self.assertTrue(out2["ok"])
        for seg in out2["segments"]:
            self.assertNotIn("voiceToken", seg)
        status, st = cvr.handle_call_post(self.registry, "/call/status", {"call_id": "live-call"})
        self.assertEqual(status, 200)
        self.assertIs(st.get("ok"), True)
        self.assertFalse(st["enabled"])
        self.assertFalse(st["effective_enabled"])

        store = SocialStore(self.root)
        custody = VoiceprintCustody(self.root)
        events_before = len(store.events())
        templates_before = custody.status()["template_count"]
        for i in range(2):
            status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "live-call", "utterance_id": "off-explicit-%d" % i,
                "embedding": VEC_A, "speaker_cluster": "v1",
                "duration_ms": 1500, "quality": 0.9, "text": "你好",
            })
            self.assertEqual(status, 200)
            self.assertIs(res.get("ok"), True)
            self.assertFalse(res["accepted"])
            self.assertEqual(res["reason"], "disabled")
        # token issued before the switch was turned off is also a no-op now
        status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "live-call", "token": token, "utterance_id": "off-token", "text": "你好",
        })
        self.assertEqual(status, 200)
        self.assertIs(res.get("ok"), True)
        self.assertFalse(res["accepted"])
        self.assertEqual(res["reason"], "disabled")
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "live-call"})
        self.assertEqual(status, 200)
        self.assertTrue(ended["ended"])
        self.assertEqual(len(store.events()), events_before)
        self.assertEqual(custody.status()["template_count"], templates_before)
        self.assertEqual(custody.status()["template_count"], 0)
        self.assertEqual((store.read_snapshot().get("persons") or {}), {})

    # ------------------------------------------------------------------ M-2 call_id reuse
    def test_ended_call_id_cannot_be_reused_and_does_not_reuse_consent(self):
        self.enable_settings()
        def notice_consents(root):
            custody = VoiceprintCustody(root)
            raw = Path(custody.ledger_path).read_text(encoding="utf-8")
            lines = [json.loads(x) for x in raw.splitlines() if x.strip()]
            return [e["payload"]["consent"] for e in lines
                    if e.get("kind") == "consent.recorded"
                    and e["payload"]["consent"].get("person_id") is None]

        status, opened = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "reuse-cid"})
        self.assertEqual(status, 200)
        self.assertTrue(opened["effective_enabled"])
        for i in range(2):
            status, res = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "reuse-cid", "utterance_id": "reuse-u%d" % i,
                "embedding": VEC_A, "speaker_cluster": "v1",
                "duration_ms": 1500, "quality": 0.9, "text": "你好",
            })
            self.assertEqual(status, 200)
            self.assertTrue(res["accepted"])
        status, ended = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "reuse-cid"})
        self.assertEqual(status, 200)
        self.assertTrue(ended["ended"])
        consents_after_call = notice_consents(self.root)
        self.assertGreaterEqual(len(consents_after_call), 1)
        old_consent_id = consents_after_call[0]["id"]
        self.assertTrue(consents_after_call[0]["notice_ref"].startswith("call:reuse-cid:"))

        status, rejected = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "reuse-cid"})
        self.assertEqual(status, 409)
        self.assertEqual(rejected.get("ok"), False)
        self.assertEqual(rejected.get("code"), "E_CALL_ID_REUSED")
        self.assertTrue(rejected.get("error"))
        with self.assertRaises(cvr.CallReuseError):
            self.registry.open_call("reuse-cid")
        self.assertEqual(self.registry.status("reuse-cid"), {"ok": True, "active": False})
        # repeated end remains idempotent
        status, again = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "reuse-cid"})
        self.assertEqual(status, 200)
        self.assertEqual(again, {"ok": True, "ended": False})
        status, unknown = cvr.handle_call_post(self.registry, "/call/end", {"call_id": "never-opened-end"})
        self.assertEqual(status, 200)
        self.assertEqual(unknown, {"ok": True, "ended": False})
        self.assertEqual(len(notice_consents(self.root)), len(consents_after_call))

        # a fresh call_id works and records its own notice consent
        status, fresh = cvr.handle_call_post(self.registry, "/call/open", {"call_id": "fresh-cid"})
        self.assertEqual(status, 200)
        self.assertTrue(fresh["effective_enabled"])
        self.assertTrue(fresh["policy"]["notice_ref"].startswith("call:fresh-cid:"))
        self.assertNotEqual(fresh["policy"]["notice_ref"], opened["policy"]["notice_ref"])
        rec = self.registry.open_call("fresh-cid")
        fresh_consent = rec["session"]._ensure_consent()
        consents_after_fresh = notice_consents(self.root)
        self.assertEqual(len(consents_after_fresh), len(consents_after_call) + 1)
        self.assertNotEqual(fresh_consent, old_consent_id)
        cvr.handle_call_post(self.registry, "/call/end", {"call_id": "fresh-cid"})

    def test_call_id_tombstones_for_ttl_evict_close_and_capacity(self):
        clock = {"t": 1000.0}
        reg = cvr.CallVoiceRegistry(root=self.root, now_fn=lambda: clock["t"],
                                    call_ttl=10.0, ended_ttl=25.0, max_calls=2, max_ended=2)
        self.addCleanup(reg.close)
        reg.open_call("ttl-expire")
        clock["t"] += 11.0
        reg.open_call("fresh")
        with self.assertRaises(cvr.CallReuseError):
            reg.open_call("ttl-expire")
        reg.end_call("fresh")
        with self.assertRaises(cvr.CallReuseError):
            reg.open_call("fresh")
        # ended tombstones expire after ended_ttl
        clock["t"] += 26.0
        reg.open_call("fresh")
        reg.end_call("fresh")

        clock2 = {"t": 2000.0}
        reg2 = cvr.CallVoiceRegistry(root=self.root, now_fn=lambda: clock2["t"], max_calls=2)
        self.addCleanup(reg2.close)
        reg2.open_call("evict-a")
        reg2.open_call("evict-b")
        reg2.open_call("evict-c")
        self.assertEqual(reg2.status("evict-a"), {"ok": True, "active": False})
        with self.assertRaises(cvr.CallReuseError):
            reg2.open_call("evict-a")
        reg2.open_call("closed-call")
        reg2.close()
        with self.assertRaises(cvr.CallReuseError):
            reg2.open_call("closed-call")

        clock3 = {"t": 3000.0}
        reg3 = cvr.CallVoiceRegistry(root=self.root, now_fn=lambda: clock3["t"],
                                     ended_ttl=10000.0, max_ended=2)
        self.addCleanup(reg3.close)
        for cid in ("cap-a", "cap-b", "cap-c"):
            reg3.open_call(cid)
            reg3.end_call(cid)
        self.assertLessEqual(len(reg3._ended), 2)
        with self.assertRaises(cvr.CallReuseError):
            reg3.open_call("cap-c")

    # ------------------------------------------------------------------ M-5 root isolation
    def test_profiles_only_loaded_from_current_data_root(self):
        env_keys = ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT")
        saved_env = {k: os.environ.get(k) for k in env_keys}
        def restore_env():
            for k, v in saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        self.addCleanup(restore_env)
        for k in env_keys:
            os.environ.pop(k, None)
        td = tempfile.TemporaryDirectory(prefix="lysmor-profile-isolation-")
        self.addCleanup(td.cleanup)
        env_root = os.path.join(td.name, "envroot")
        fake_repo = os.path.join(td.name, "fake_repo")
        seed_confirmed_person(env_root, person_id="p_env_only", name="EnvOnly",
                              vector=VEC_A, enroll=True)
        seed_confirmed_person(os.path.join(fake_repo, "data"), person_id="p_fake_prod",
                              name="FakeProd", vector=VEC_B, enroll=True)
        os.environ["LYSMOR_DATA_ROOT"] = env_root

        saved_globals = {name: getattr(speaker_service, name)
                         for name in ("HERE", "MODEL_PATH", "PEOPLE_DIR", "NPZ_PATH", "PEOPLE_JSON_PATH")}
        saved_path = list(sys.path)
        saved_cache = dict(speaker_service._PROFILE_CACHE)

        def restore():
            for name, value in saved_globals.items():
                setattr(speaker_service, name, value)
            sys.path[:] = saved_path
            speaker_service._PROFILE_CACHE.update(saved_cache)

        self.addCleanup(restore)
        speaker_service.HERE = os.path.join(fake_repo, "code", "lab", "voice")
        speaker_service.NPZ_PATH = os.path.join(td.name, "missing", "voices.npz")
        speaker_service.PEOPLE_JSON_PATH = os.path.join(td.name, "missing", "people.json")
        speaker_service._PROFILE_CACHE.update({"at": 0.0, "key": "", "profiles": []})

        roots = speaker_service._social_candidate_roots()
        self.assertEqual([os.path.normcase(r) for r in roots],
                         [os.path.normcase(os.path.abspath(env_root))])
        self.assertNotIn(os.path.normcase(os.path.join(fake_repo, "data")),
                         [os.path.normcase(r) for r in roots])
        profiles = speaker_service._load_profiles()
        social = [p for p in profiles if p.get("source") == "social"]
        person_ids = {p.get("personId") for p in social}
        self.assertIn("p_env_only", person_ids)
        self.assertNotIn("p_fake_prod", person_ids)
        self.assertFalse(any(p.get("source") == "legacy" for p in profiles))

    # ------------------------------------------------------------------ M-6 legacy decoupling
    def test_embed_and_diarize_work_without_legacy_enrollment_but_verify_needs_owner(self):
        env_keys = ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT")
        saved_env = {k: os.environ.get(k) for k in env_keys}
        def restore_env():
            for k, v in saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
        self.addCleanup(restore_env)
        for k in env_keys:
            os.environ.pop(k, None)
        os.environ["LYSMOR_DATA_ROOT"] = self.root
        os.environ.pop("LYSMOR_SPEAKER_TOKEN", None)

        saved_state = speaker_service._STATE
        saved_globals = {name: getattr(speaker_service, name)
                         for name in ("MODEL_PATH", "NPZ_PATH", "PEOPLE_JSON_PATH")}
        saved_cache = dict(speaker_service._PROFILE_CACHE)
        saved_lib = sys.modules.get("speaker_lib")

        def restore():
            speaker_service._STATE = saved_state
            for name, value in saved_globals.items():
                setattr(speaker_service, name, value)
            speaker_service._PROFILE_CACHE.update(saved_cache)
            if saved_lib is None:
                sys.modules.pop("speaker_lib", None)
            else:
                sys.modules["speaker_lib"] = saved_lib

        self.addCleanup(restore)
        td = tempfile.TemporaryDirectory(prefix="lysmor-no-legacy-")
        self.addCleanup(td.cleanup)
        model_file = os.path.join(td.name, "fake-model.onnx")
        Path(model_file).write_bytes(b"fake model")
        speaker_service.MODEL_PATH = model_file
        speaker_service.NPZ_PATH = os.path.join(td.name, "absent", "voices.npz")
        speaker_service.PEOPLE_JSON_PATH = os.path.join(td.name, "absent", "people.json")
        speaker_service._STATE = {
            "checked": False, "available": False, "reason": None, "lib": None,
            "owners": None, "encoder": None, "model_available": False,
            "model_reason": None, "legacy_key": None, "legacy_available": False,
            "legacy_reason": None,
        }
        speaker_service._PROFILE_CACHE.update({"at": 0.0, "key": "", "profiles": []})

        fake_lib = types.ModuleType("speaker_lib")
        class _FakeLibEncoder:
            def embed_pcm(self, pcm):
                return np.asarray(VEC_A, dtype=np.float32)
        fake_lib.SpeakerEncoder = _FakeLibEncoder
        fake_lib.cosine = lambda a, b: 0.0
        sys.modules["speaker_lib"] = fake_lib

        st = speaker_service._check_available()
        self.assertTrue(st.get("available"))
        self.assertFalse(st.get("legacy_verify_available"))
        st_legacy = speaker_service._check_available(require_legacy=True)
        self.assertFalse(st_legacy.get("available"))
        self.assertEqual(st_legacy.get("reason"), "no_owner_enrollment")
        health = speaker_service._health_payload()
        self.assertTrue(health["available"])
        self.assertFalse(health["legacy_verify_available"])
        self.assertEqual(speaker_service._load_profiles(), [])

        wav = make_wav_bytes(0.8, 220.0)
        emb = speaker_service._embed_payload({}, wav)
        self.assertTrue(emb["ok"])
        self.assertEqual(emb["dimension"], DIM)
        diar = speaker_service._diarize_payload({}, make_wav_bytes(1.6))
        self.assertTrue(diar["ok"], diar)
        self.assertIn("segments", diar)

        base = self.start_http()
        status, verify = http_json("POST", base + "/verify", {"audio": wav_b64(1.6)})
        self.assertEqual(status, 200)
        self.assertFalse(verify.get("ok"))
        self.assertEqual(verify.get("code"), "E_SPEAKER_UNAVAILABLE")
        self.assertEqual(verify.get("error"), "no_owner_enrollment")
        status, http_health = http_json("GET", base + "/health")
        self.assertEqual(status, 200)
        self.assertTrue(http_health["available"])
        self.assertFalse(http_health["legacy_verify_available"])
        status, http_embed = http_json("POST", base + "/embed", {"audio": wav_b64(0.8)})
        self.assertEqual(status, 200)
        self.assertTrue(http_embed["ok"])
        self.assertEqual(http_embed["dimension"], DIM)

    # ------------------------------------------------------------------ registry internals
    def test_registry_ttl_capacity_token_lifetime_and_cluster_threshold(self):
        clock = {"t": 1000.0}
        reg = cvr.CallVoiceRegistry(root=self.root, now_fn=lambda: clock["t"],
                                    call_ttl=10.0, token_ttl=5.0,
                                    max_calls=2, max_tokens=2)
        self.addCleanup(reg.close)
        for cid in ("c1", "c2"):
            rec = reg.open_call(cid)
            self.assertFalse(rec["session"].effective_enabled)
        clock["t"] += 1.0
        reg.open_call("c3")
        self.assertEqual(reg.status("c1"), {"ok": True, "active": False})
        self.assertEqual(reg.status("c2")["call_id"], "c2")
        self.assertEqual(reg.status("c3")["call_id"], "c3")
        # enabled override on an active call, tokens bounded + one-time + expiring
        rec = reg.open_call("c4", enabled_override=True,
                            consent_policy_override=policy_for("c4", scope=("enroll",)))
        self.assertTrue(rec["session"].effective_enabled)
        payload = {"embedding": VEC_A, "cluster": "v1", "duration_ms": 1200,
                   "quality": 0.8, "model": MODEL, "model_version": "", "channel": "default"}
        t1 = reg.issue_token("c4", payload)
        t2 = reg.issue_token("c4", payload)
        t3 = reg.issue_token("c4", payload)
        self.assertNotEqual(len({t1, t2, t3}), 1)
        self.assertIsNone(reg.consume_token("c4", t1))  # evicted by capacity
        got = reg.consume_token("c4", t2)
        self.assertIsNotNone(got)
        self.assertEqual(got["cluster"], "v1")
        self.assertIsNone(reg.consume_token("c4", t2))  # single use
        clock["t"] += 6.0
        self.assertIsNone(reg.consume_token("c4", t3))  # expired (TTL 5s)
        # call TTL cleanup
        clock["t"] += 20.0
        self.assertEqual(reg.status("c4"), {"ok": True, "active": False})
        # cluster threshold / stable prototypes
        rec2 = reg.open_call("c5", enabled_override=True,
                             consent_policy_override=policy_for("c5", scope=("enroll",)))
        self.assertTrue(rec2["session"].effective_enabled)
        self.assertEqual(reg.assign_cluster("c5", VEC_A), "v1")
        self.assertEqual(reg.assign_cluster("c5", [0.999, 0.02, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]), "v1")
        self.assertEqual(reg.assign_cluster("c5", VEC_B), "v2")
        self.assertEqual(reg.assign_cluster("c5", VEC_C), "v3")
        # diarize augmentation caches duration/quality/channel/model fields
        segs = [
            {"kind": "noise", "startMs": 0, "endMs": 300},
            {"kind": "speech", "startMs": 500, "endMs": 2300, "embedding": VEC_A, "quality": 0.85},
        ]
        told = reg.augment_diarize_segments("c5", segs, channel="desk", model=MODEL, model_version="")
        self.assertTrue(told)
        self.assertIn("voiceToken", segs[1])
        self.assertNotIn("voiceToken", segs[0])
        cached = reg.consume_token("c5", segs[1]["voiceToken"])
        self.assertEqual(cached["duration_ms"], 1800)
        self.assertAlmostEqual(cached["quality"], 0.85, places=5)
        self.assertEqual(cached["channel"], "desk")
        self.assertEqual(cached["model"], MODEL)
        self.assertEqual(cached["model_version"], "")
        self.assertEqual(cached["cluster"], "v1")

    # ------------------------------------------------------------------ R2 M-1 auto_update/scope sync
    def test_mid_call_auto_update_scope_sync_and_notice_change_disable(self):
        self.enable_settings(auto_update=True, scope=["enroll", "auto_update"],
                             notice_text="NOTICE ONE", notice_version="v1")
        store, custody, owner = seed_calibrated_owner(self.root)
        rec = self.registry.open_call("auto-sync-1")
        session = rec["session"]
        self.assertTrue(rec["open_nonce"])
        self.assertEqual(rec["notice_text"], "NOTICE ONE")
        self.assertEqual(rec["notice_version"], "v1")
        self.assertTrue(session.enabled and session.effective_enabled)
        self.assertTrue(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll", "auto_update"])
        self.assertEqual(session.policy["notice_ref"],
                         "call:auto-sync-1:" + rec["open_nonce"])
        self.assertEqual(session.policy["evidence"][0]["open_nonce"], rec["open_nonce"])

        # Owner turns auto-update off while recognition stays enabled.
        voice_settings.write_voice_settings(self.root, {"auto_update": False})
        st = self.registry.status("auto-sync-1")
        self.assertEqual(st["status"]["scope"], ["enroll"])
        self.assertFalse(st["status"]["auto_update"])
        self.assertFalse(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll"])
        self.assertTrue(session.effective_enabled)

        consider_calls = []
        orig_consider = session.custody.consider_update
        def counted_consider(*args, **kwargs):
            consider_calls.append((args, kwargs))
            return orig_consider(*args, **kwargs)
        session.custody.consider_update = counted_consider
        self.addCleanup(setattr, session.custody, "consider_update", orig_consider)
        status, utt = cvr.handle_call_post(self.registry, "/call/utterance", {
            "call_id": "auto-sync-1", "utterance_id": "auto-off-u1",
            "embedding": owner.tolist(), "speaker_cluster": "A",
            "duration_ms": 1500, "quality": 0.9, "text": "你好呀",
        })
        self.assertEqual(status, 200)
        self.assertIs(utt.get("ok"), True)
        self.assertEqual(utt["label"]["kind"], "matched")
        session.flush_pending(timeout=5.0)
        out = session.outcome_for("auto-off-u1") or utt
        upd = out["deferred"]["update"]
        self.assertIs(upd.get("accepted"), False)
        self.assertEqual(upd.get("reason"), "auto_update_disabled")
        self.assertEqual(consider_calls, [])
        self.assertEqual(custody.status()["template_count"], 1)

        # Re-enabling auto-update in settings is reflected on the next sync.
        voice_settings.write_voice_settings(self.root, {"auto_update": True})
        st2 = self.registry.status("auto-sync-1")
        self.assertEqual(st2["status"]["scope"], ["enroll", "auto_update"])
        self.assertTrue(st2["status"]["auto_update"])
        self.assertTrue(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll", "auto_update"])

        # Changing the disclosed notice text disables the already-open session.
        voice_settings.write_voice_settings(self.root, {"notice_text": "NOTICE CHANGED"})
        st3 = self.registry.status("auto-sync-1")
        self.assertFalse(st3["enabled"])
        self.assertFalse(st3["effective_enabled"])
        self.assertFalse(session.auto_update)
        self.assertIsNone(session.policy)

        # A call opened after that change snapshots the new text; a version
        # change then disables it as well.
        rec2 = self.registry.open_call("auto-sync-2")
        session2 = rec2["session"]
        self.assertTrue(session2.effective_enabled)
        self.assertEqual(rec2["notice_text"], "NOTICE CHANGED")
        voice_settings.write_voice_settings(self.root, {"notice_version": "v2"})
        st4 = self.registry.status("auto-sync-2")
        self.assertFalse(st4["enabled"])
        self.assertFalse(st4["effective_enabled"])
        self.assertFalse(session2.auto_update)
        self.assertIsNone(session2.policy)

        # Override-opened test sessions are untouched by settings/missing policy.
        voice_settings.write_voice_settings(self.root, {"enabled": False})
        override = self.registry.open_call(
            "auto-sync-override", enabled_override=True,
            consent_policy_override=policy_for("auto-sync-override", scope=("enroll",)),
        )
        st5 = self.registry.status("auto-sync-override")
        self.assertTrue(st5["effective_enabled"])
        self.assertTrue(override["session"].auto_update)

    def test_mid_call_scope_reduction_revokes_auto_update_even_if_flag_true(self):
        state = {"settings": {
            "enabled": True, "notice_text": "N", "notice_version": "v1",
            "scope": ["enroll", "auto_update"], "auto_update": True,
        }}
        class MutableSettings:
            @staticmethod
            def read_voice_settings(root):
                return copy.deepcopy(state["settings"])
            @staticmethod
            def call_consent_policy(root, call_id, *, settings=None, nonce=None):
                return voice_settings.call_consent_policy(
                    None, call_id, settings=settings, nonce=nonce)
        reg = cvr.CallVoiceRegistry(root=self.root, settings_module=MutableSettings)
        self.addCleanup(reg.close)
        rec = reg.open_call("scope-cut")
        session = rec["session"]
        self.assertTrue(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll", "auto_update"])
        # Narrow scope while auto_update itself still reads true.
        state["settings"]["scope"] = ["enroll"]
        st = reg.status("scope-cut")
        self.assertTrue(st["effective_enabled"])
        self.assertFalse(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll"])
        self.assertFalse(st["status"]["auto_update"])

    def test_auto_update_disabled_while_update_job_inflight_skips_consider_update(self):
        self.enable_settings(auto_update=True, scope=["enroll", "auto_update"])
        store, custody, owner = seed_calibrated_owner(self.root)
        rec = self.registry.open_call("auto-race")
        session = rec["session"]
        orig_get = session.custody.get_template
        orig_consider = session.custody.consider_update
        entered = threading.Event()
        release = threading.Event()
        consider_calls = []
        def slow_get(tid):
            entered.set()
            if not release.wait(8.0):
                raise RuntimeError("get_template barrier timeout")
            return orig_get(tid)
        def counted_consider(*args, **kwargs):
            consider_calls.append(1)
            return orig_consider(*args, **kwargs)
        session.custody.get_template = slow_get
        session.custody.consider_update = counted_consider
        self.addCleanup(setattr, session.custody, "get_template", orig_get)
        self.addCleanup(setattr, session.custody, "consider_update", orig_consider)
        try:
            status, utt = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "auto-race", "utterance_id": "auto-race-u1",
                "embedding": owner.tolist(), "speaker_cluster": "A",
                "duration_ms": 1500, "quality": 0.9, "text": "你好呀",
            })
            self.assertEqual(status, 200)
            self.assertIs(utt.get("ok"), True)
            self.assertEqual(utt["label"]["kind"], "matched")
            self.assertEqual(utt["deferred"]["update"].get("status"), "queued")
            self.assertTrue(entered.wait(5.0), "update job never entered get_template")
            voice_settings.write_voice_settings(self.root, {"auto_update": False})
            st = self.registry.status("auto-race")
            self.assertFalse(session.auto_update)
            self.assertEqual(session.policy["scope"], ["enroll"])
            self.assertTrue(st["effective_enabled"])
        finally:
            release.set()
        fl = session.flush_pending(timeout=8.0)
        self.assertTrue(fl["done"])
        out = session.outcome_for("auto-race-u1")
        self.assertIsNotNone(out)
        self.assertEqual(out["deferred"]["update"], {
            "accepted": False, "updated": False, "reason": "auto_update_disabled",
        })
        self.assertEqual(consider_calls, [])
        self.assertEqual(custody.status()["template_count"], 1)

    def test_inflight_update_rereads_disk_settings_without_any_registry_call(self):
        # Regression: the worker may already be inside custody.get_template when
        # the owner disables auto_update. No registry/status call occurs in that
        # window, so _job_update itself must re-read settings from disk.
        self.enable_settings(auto_update=True, scope=["enroll", "auto_update"],
                             notice_text="NOTICE UNSYNCED", notice_version="v1")
        store, custody, owner = seed_calibrated_owner(self.root)
        rec = self.registry.open_call("unsynced-auto-off")
        session = rec["session"]
        self.assertIs(session._settings_backed, True)
        orig_get = session.custody.get_template
        orig_consider = session.custody.consider_update
        entered = threading.Event()
        release = threading.Event()
        consider_calls = []
        def slow_get(tid):
            entered.set()
            if not release.wait(8.0):
                raise RuntimeError("get_template barrier timeout")
            return orig_get(tid)
        def counted_consider(*args, **kwargs):
            consider_calls.append(1)
            return orig_consider(*args, **kwargs)
        session.custody.get_template = slow_get
        session.custody.consider_update = counted_consider
        self.addCleanup(setattr, session.custody, "get_template", orig_get)
        self.addCleanup(setattr, session.custody, "consider_update", orig_consider)
        try:
            status, utt = cvr.handle_call_post(self.registry, "/call/utterance", {
                "call_id": "unsynced-auto-off", "utterance_id": "unsynced-u1",
                "embedding": owner.tolist(), "speaker_cluster": "A",
                "duration_ms": 1500, "quality": 0.9, "text": "你好呀",
            })
            self.assertEqual(status, 200)
            self.assertIs(utt.get("ok"), True)
            self.assertEqual(utt["deferred"]["update"].get("status"), "queued")
            self.assertTrue(entered.wait(5.0), "update job never entered get_template")
            # Owner changes the file only; deliberately make NO registry call.
            off = voice_settings.write_voice_settings(self.root, {"auto_update": False})
            self.assertIs(off["enabled"], True)
            self.assertIs(off["auto_update"], False)
            self.assertEqual(off["scope"], ["enroll"])
        finally:
            release.set()
        fl = session.flush_pending(timeout=8.0)
        self.assertTrue(fl["done"])
        out = session.outcome_for("unsynced-u1")
        self.assertIsNotNone(out)
        self.assertEqual(out["deferred"]["update"], {
            "accepted": False, "updated": False, "reason": "auto_update_disabled",
        })
        self.assertEqual(consider_calls, [])
        self.assertFalse(session.auto_update)
        self.assertEqual(session.policy["scope"], ["enroll"])
        self.assertTrue(session.effective_enabled)
        self.assertEqual(custody.status()["template_count"], 1)
        ledger = Path(custody.ledger_path).read_text(encoding="utf-8")
        kinds = [json.loads(line).get("kind") for line in ledger.splitlines() if line.strip()]
        self.assertNotIn("template.versioned", kinds)

    # ------------------------------------------------------------------ R2 M-2 per-open nonce
    def test_consent_policy_nonce_and_cross_registry_reopen_isolates_revocation(self):
        base_settings = {
            "enabled": True, "notice_text": "N", "notice_version": "v9",
            "auto_update": True, "scope": ["enroll", "auto_update"],
        }
        legacy = voice_settings.call_consent_policy(None, "cid", settings=base_settings)
        self.assertEqual(legacy["notice_ref"], "call:cid")
        self.assertNotIn("open_nonce", legacy["evidence"][0])
        nonced = voice_settings.call_consent_policy(
            None, "cid", settings=base_settings, nonce="abc123")
        self.assertEqual(nonced["notice_ref"], "call:cid:abc123")
        self.assertEqual(nonced["evidence"][0]["open_nonce"], "abc123")
        empty_nonce = voice_settings.call_consent_policy(
            None, "cid", settings=base_settings, nonce="")
        self.assertEqual(empty_nonce["notice_ref"], "call:cid")
        self.assertNotIn("open_nonce", empty_nonce["evidence"][0])
        narrowed = voice_settings.call_consent_policy(None, "cid", settings={
            "enabled": True, "notice_text": "N", "notice_version": "v9",
            "auto_update": True, "scope": ["enroll"],
        })
        self.assertEqual(narrowed["scope"], ["enroll"])

        self.enable_settings(auto_update=True, scope=["enroll", "auto_update"],
                             notice_text="NOTICE ONE", notice_version="v1")
        store, custody, owner = seed_calibrated_owner(self.root)

        def consent_records():
            raw = Path(custody.ledger_path).read_text(encoding="utf-8")
            out = {}
            for line in raw.splitlines():
                if not line.strip():
                    continue
                event = json.loads(line)
                if event.get("kind") != "consent.recorded":
                    continue
                con = (event.get("payload") or {}).get("consent") or {}
                if con.get("person_id") is None and con.get("id"):
                    out[con["id"]] = con
            return out

        reg1 = cvr.CallVoiceRegistry(root=self.root)
        self.addCleanup(reg1.close)
        status, opened1 = cvr.handle_call_post(reg1, "/call/open", {"call_id": "nonce-reuse"})
        self.assertEqual(status, 200)
        ref1 = opened1["policy"]["notice_ref"]
        rec1 = reg1.open_call("nonce-reuse")
        nonce1 = rec1["open_nonce"]
        self.assertTrue(nonce1)
        self.assertEqual(ref1, "call:nonce-reuse:" + nonce1)
        self.assertEqual(rec1["session"].policy["evidence"][0]["open_nonce"], nonce1)
        cid1 = rec1["session"]._ensure_consent()
        self.assertEqual(consent_records()[cid1]["notice_ref"], ref1)
        reg1.end_call("nonce-reuse")
        status, rejected = cvr.handle_call_post(reg1, "/call/open", {"call_id": "nonce-reuse"})
        self.assertEqual(status, 409)
        self.assertEqual(rejected.get("code"), "E_CALL_ID_REUSED")

        # New registry simulates process restart after the tombstone is gone;
        # the same call_id gets a different per-open nonce/notice_ref.
        voice_settings.write_voice_settings(self.root, {
            "enabled": True, "notice_text": "NOTICE TWO CHANGED", "notice_version": "v1",
        })
        reg2 = cvr.CallVoiceRegistry(root=self.root)
        self.addCleanup(reg2.close)
        status, opened2 = cvr.handle_call_post(reg2, "/call/open", {"call_id": "nonce-reuse"})
        self.assertEqual(status, 200)
        ref2 = opened2["policy"]["notice_ref"]
        rec2 = reg2.open_call("nonce-reuse")
        nonce2 = rec2["open_nonce"]
        self.assertTrue(nonce2)
        self.assertNotEqual(nonce1, nonce2)
        self.assertNotEqual(ref1, ref2)
        self.assertEqual(ref2, "call:nonce-reuse:" + nonce2)

        # Revoking the previous notice's consent must not poison the new call,
        # even though both share the same call_id/session_id.
        custody.revoke_consent(cid1)
        self.assertFalse(rec2["session"]._globally_denied())
        cid2 = rec2["session"]._ensure_consent()
        self.assertNotEqual(cid1, cid2)
        con2 = consent_records()[cid2]
        self.assertEqual(con2["notice_ref"], ref2)
        self.assertEqual(con2["status"], "no_objection")
        self.assertFalse(rec2["session"]._globally_denied())
        self.assertTrue(rec2["session"].effective_enabled)
        status, utt = cvr.handle_call_post(reg2, "/call/utterance", {
            "call_id": "nonce-reuse", "utterance_id": "nonce-u1",
            "embedding": owner.tolist(), "speaker_cluster": "A",
            "duration_ms": 1500, "quality": 0.9, "text": "你好呀",
        })
        self.assertEqual(status, 200)
        self.assertEqual(utt["label"]["kind"], "matched")
        rec2["session"].flush_pending(timeout=5.0)
        self.assertTrue(rec2["session"].outcome_for("nonce-u1")["deferred"]["update"]["updated"])
        self.assertEqual(custody.status()["template_count"], 2)

    def test_data_root_resolution_env_and_state_suffix(self):
        env_keys = ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT")
        saved = {k: os.environ.get(k) for k in env_keys}

        def restore_env():
            for k in env_keys:
                if saved[k] is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = saved[k]

        self.addCleanup(restore_env)
        for k in env_keys:
            os.environ.pop(k, None)
        td = tempfile.TemporaryDirectory(prefix="lysmor-root-test-")
        self.addCleanup(td.cleanup)
        root = td.name
        # priority order and trailing state stripping for every env name
        priority = ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT")
        for idx, name in enumerate(priority):
            for k in env_keys:
                os.environ.pop(k, None)
            expected = os.path.join(root, "prio-%d" % idx)
            os.environ[name] = os.path.join(expected, "state")
            for later in priority[idx + 1:]:
                os.environ[later] = os.path.join(root, "ignored-%s" % later)
            self.assertEqual(os.path.normcase(cvr.resolve_data_root()), os.path.normcase(expected))
        # sidecar's candidate roots is exactly the single resolved current root
        for k in env_keys:
            os.environ.pop(k, None)
        os.environ["LYSMOR_SOCIAL_ROOT"] = os.path.join(root, "nested", "state")
        self.assertEqual(os.path.normcase(cvr.resolve_data_root()), os.path.normcase(os.path.join(root, "nested")))
        roots = speaker_service._social_candidate_roots()
        self.assertEqual([os.path.normcase(r) for r in roots],
                         [os.path.normcase(os.path.join(root, "nested"))])
        self.assertNotIn(os.path.normcase(os.path.join(str(ROOT), "data")),
                         [os.path.normcase(r) for r in roots])
        # registry explicit root makes SocialStore / VoiceprintCustody / settings agree
        os.environ.pop("LYSMOR_SOCIAL_ROOT")
        reg = cvr.CallVoiceRegistry(root=root)
        self.addCleanup(reg.close)
        voice_settings.write_voice_settings(root, {"enabled": True})
        rec = reg.open_call("root-check")
        self.assertEqual(rec["root"], root)
        self.assertTrue(rec["session"].enabled)
        self.assertTrue(rec["session"].effective_enabled)
        self.assertTrue(rec["session"].policy["notice_ref"].startswith("call:root-check:"))


if __name__ == "__main__":
    unittest.main()
