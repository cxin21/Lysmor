# -*- coding: utf-8 -*-
"""Tests for 人物志 voiceprint settings / HTTP API / UI wiring.

All tests use temporary data roots and temporary loopback servers only; the
real repository data/ is never touched.
"""
from __future__ import annotations

import base64
import copy
import json
import os
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
RT = ROOT / 'runtime' / 'fish_runtime'
TESTS_DIR = Path(__file__).resolve().parent
for _p in (str(LK), str(RT), str(TESTS_DIR)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from social import SocialStore, http_api, voice_settings  # noqa: E402
from social.errors import ValidationError as CoreValidationError  # noqa: E402
from _isolation import isolated_webchat  # noqa: E402

STATIC = LK / 'standalone_static'
MODEL = 'wespeaker_resnet34'
AUDIO_LIMIT = 16 * 1024 * 1024
SOCIAL_LIMIT = 1024 * 1024

ENV_KEYS = (
    'LYSMOR_DATA_DIR', 'FISH_DATA_ROOT', 'FISH_ROOT',
    'LYSMOR_SPEAKER_URL', 'LYSMOR_SPEAKER_SERVICE_URL', 'LYSMOR_SPEAKER_TOKEN',
)


def make_wav(tag=b'P1', total=256):
    """Build a minimal RIFF/WAVE-looking byte string with a tag at offset 20."""
    raw = bytearray(total)
    raw[0:4] = b'RIFF'
    struct.pack_into('<I', raw, 4, max(0, total - 8))
    raw[8:12] = b'WAVE'
    if total >= 20:
        raw[12:16] = b'fmt '
        struct.pack_into('<I', raw, 16, 16)
    end = min(total, 20 + len(tag))
    if end > 20:
        raw[20:end] = tag[:end - 20]
    return bytes(raw)


def wav_b64(tag=b'P1', *, data_url=True, total=256):
    encoded = base64.b64encode(make_wav(tag, total)).decode('ascii')
    if data_url:
        return 'data:audio/wav;base64,' + encoded
    return encoded


def decode_tag(audio_b64):
    raw = audio_b64
    if raw.startswith('data:'):
        raw = raw.split(',', 1)[1]
    data = base64.b64decode(raw)
    return bytes(data[20:32]).rstrip(b'\x00')


def fake_embed_factory(mapping, *, model=MODEL, version='v1', calls=None):
    def fake(audio_b64, *, data_root=None, model_requested=None, channel='default', **kwargs):
        tag = decode_tag(audio_b64)
        if calls is not None:
            calls.append((tag, channel, data_root))
        if tag not in mapping:
            raise AssertionError('unexpected audio tag: %r' % (tag,))
        vec = list(mapping[tag])
        return {
            'embedding': vec,
            'dimension': len(vec),
            'model': model,
            'model_version': version,
            'channel': channel or 'default',
        }
    return fake


def walk_keys(value):
    if isinstance(value, dict):
        for key, val in value.items():
            yield str(key)
            yield from walk_keys(val)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_keys(item)


def assert_safe_payload(testcase, payload):
    for key in walk_keys(payload):
        low = key.lower()
        testcase.assertNotIn('embedding', low, key)
        testcase.assertNotIn('vector', low, key)
        testcase.assertFalse(low.endswith('.npy'), key)
        testcase.assertNotIn(low, ('path', 'file_path', 'vector_path'), key)
    text = json.dumps(payload, ensure_ascii=False).lower()
    testcase.assertNotIn('embedding', text)
    testcase.assertNotIn('vector', text)
    testcase.assertNotIn('.npy', text)


def header(headers, name):
    want = name.lower()
    for k, v in (headers or {}).items():
        if str(k).lower() == want:
            return v
    return None


class FakeSpeakerHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _send(self, code, payload):
        if isinstance(payload, bytes):
            data = payload
        else:
            data = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        length = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(length) if length else b''
        try:
            body = json.loads(raw.decode('utf-8')) if raw else None
        except Exception:
            body = None
        self.server.requests.append({
            'path': self.path,
            'authorization': self.headers.get('Authorization'),
            'body': body,
        })
        mode = getattr(self.server, 'mode', 'ok')
        if mode == 'ok':
            ch = body.get('channel') if isinstance(body, dict) else 'default'
            return self._send(200, {
                'ok': True,
                'embedding': [0.6, 0.8, 0.0, 0.0],
                'dimension': 4,
                'model': MODEL,
                'model_version': 'v-test',
                'channel': ch or 'default',
            })
        if mode == 'okfalse':
            return self._send(200, {'ok': False, 'code': 'E_SPEAKER_UNAVAILABLE', 'error': 'down'})
        if mode == 'http503':
            return self._send(503, {'ok': False, 'code': 'E_SPEAKER_UNAVAILABLE', 'error': 'down'})
        if mode == 'badjson':
            return self._send(200, b'not-json')
        if mode == 'noembedding':
            return self._send(200, {'ok': True})
        if mode == 'badembedding':
            return self._send(200, {'ok': True, 'embedding': ['x', 1.0]})
        return self._send(500, {'ok': False})


def start_fake_speaker(mode='ok'):
    httpd = ThreadingHTTPServer(('127.0.0.1', 0), FakeSpeakerHandler)
    httpd.requests = []
    httpd.mode = mode
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread, httpd.server_address[1]


class VoiceSettingsUnitTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='lysmor-voice-settings-')
        self.root = self._tmp.name

    def tearDown(self):
        self._tmp.cleanup()

    def test_defaults_corrupt_and_unknown_keys(self):
        d = voice_settings.read_voice_settings(self.root)
        self.assertEqual(d, {
            'enabled': False,
            'notice_text': voice_settings.DEFAULT_NOTICE_TEXT,
            'notice_version': 'v1',
            'scope': ['enroll', 'auto_update'],
            'auto_update': True,
            'updated_at': None,
        })
        self.assertTrue(d['notice_text'].strip())
        self.assertIn('拒绝', d['notice_text'])
        self.assertFalse(os.path.exists(voice_settings.settings_path(self.root)))

        path = voice_settings.settings_path(self.root)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as fh:
            fh.write('{broken json')
        self.assertEqual(voice_settings.read_voice_settings(self.root), d)

        for bad in ([], 'text', {'enabled': 'yes', 'notice_text': 123, 'notice_version': [],
                                 'scope': ['bogus'], 'auto_update': 'true', 'updated_at': 5}):
            with open(path, 'w', encoding='utf-8') as fh:
                json.dump(bad, fh)
            self.assertEqual(voice_settings.read_voice_settings(self.root), d)

        with open(path, 'w', encoding='utf-8') as fh:
            json.dump({
                'enabled': True,
                'notice_text': '自定义告知',
                'notice_version': 'v9',
                'scope': ['enroll', 'match', 'match', 'unknown'],
                'auto_update': False,
                'updated_at': '2026-12-18T00:00:00Z',
                'unknown_key': 'ignored',
            }, fh, ensure_ascii=False)
        got = voice_settings.read_voice_settings(self.root)
        self.assertTrue(got['enabled'])
        self.assertEqual(got['notice_text'], '自定义告知')
        self.assertEqual(got['notice_version'], 'v9')
        self.assertEqual(got['scope'], ['enroll', 'match'])
        self.assertFalse(got['auto_update'])
        self.assertEqual(got['updated_at'], '2026-12-18T00:00:00Z')
        self.assertNotIn('unknown_key', got)

    def test_write_validation_persistence_and_scope_coupling(self):
        out = voice_settings.write_voice_settings(
            self.root,
            {'enabled': True, 'notice_text': '  告知：通话里可能识别声音，可拒绝。  ',
             'notice_version': 'v2', 'auto_update': False, 'scope': ['enroll', 'match', 'match']},
            now='2026-12-18T01:02:03Z',
        )
        self.assertEqual(out['enabled'], True)
        self.assertEqual(out['notice_text'], '告知：通话里可能识别声音，可拒绝。')
        self.assertEqual(out['notice_version'], 'v2')
        self.assertEqual(out['auto_update'], False)
        self.assertEqual(out['scope'], ['enroll', 'match'])
        self.assertEqual(out['updated_at'], '2026-12-18T01:02:03Z')
        path = voice_settings.settings_path(self.root)
        with open(path, encoding='utf-8') as fh:
            disk = json.load(fh)
        self.assertEqual(disk, out)
        leftovers = [n for n in os.listdir(os.path.dirname(path)) if n.endswith('.tmp')]
        self.assertEqual(leftovers, [])
        self.assertEqual(voice_settings.read_voice_settings(self.root), out)

        out2 = voice_settings.write_voice_settings(self.root, {'auto_update': True},
                                                    now='2026-12-18T01:02:04Z')
        self.assertIn('auto_update', out2['scope'])
        out3 = voice_settings.write_voice_settings(self.root, {'scope': 'enroll, match'},
                                                    now='2026-12-18T01:02:05Z')
        self.assertTrue(out3['auto_update'])
        self.assertIn('auto_update', out3['scope'])
        self.assertIn('enroll', out3['scope'])
        self.assertIn('match', out3['scope'])

        before = voice_settings.read_voice_settings(self.root)
        bad_patches = [
            'not-a-dict', [],
            {'enabled': 1}, {'enabled': 'true'},
            {'notice_text': ''}, {'notice_text': '  '}, {'notice_text': 5},
            {'notice_text': 'x' * 2001},
            {'notice_version': ''}, {'notice_version': 4}, {'notice_version': 'v' * 65},
            {'scope': 5}, {'scope': []}, {'scope': ['bogus']}, {'scope': ['enroll', 1]},
            {'auto_update': 'yes'},
            {'unknown': 1},
            {'enabled': True, 'scope': ['match']},
            {'notice_text': 'ok', 'writer': 'owner'},
        ]
        for patch in bad_patches:
            with self.assertRaises(CoreValidationError, msg=repr(patch)):
                voice_settings.write_voice_settings(self.root, patch)
        self.assertEqual(voice_settings.read_voice_settings(self.root), before)

    def test_call_consent_policy(self):
        self.assertIsNone(voice_settings.call_consent_policy(self.root, 'c1'))
        self.assertIsNone(voice_settings.call_consent_policy(self.root, None))
        voice_settings.write_voice_settings(self.root, {'enabled': True}, now='2026-12-18T02:00:00Z')
        settings = voice_settings.read_voice_settings(self.root)
        for bad in (None, '', '   ', 'x' * 201, 123):
            with self.assertRaises(CoreValidationError, msg=repr(bad)):
                voice_settings.call_consent_policy(self.root, bad)
        policy = voice_settings.call_consent_policy(self.root, 'call-abc')
        self.assertEqual(policy['method'], 'in_call_notice')
        self.assertEqual(policy['notice_ref'], 'call:call-abc')
        self.assertEqual(policy['notice_version'], 'v1')
        self.assertEqual(policy['notice_text'], settings['notice_text'])
        self.assertEqual(policy['scope'], ['enroll', 'auto_update'])
        self.assertEqual(policy['evidence'], [{
            'type': 'call_notice',
            'notice_text': settings['notice_text'],
            'notice_version': 'v1',
            'call_id': 'call-abc',
        }])
        other = voice_settings.call_consent_policy(self.root, 'call-def')
        self.assertNotEqual(policy['notice_ref'], other['notice_ref'])

        voice_settings.write_voice_settings(self.root, {'auto_update': False},
                                            now='2026-12-18T02:00:01Z')
        policy2 = voice_settings.call_consent_policy(self.root, 'call-abc')
        self.assertEqual(policy2['scope'], ['enroll'])
        inline = voice_settings.call_consent_policy(None, 'inline', settings={
            'enabled': True, 'notice_text': 'inline notice', 'notice_version': 'v7',
            'auto_update': True, 'scope': ['enroll', 'auto_update'],
        })
        self.assertEqual(inline['notice_ref'], 'call:inline')
        self.assertEqual(inline['notice_text'], 'inline notice')
        self.assertEqual(inline['scope'], ['enroll', 'auto_update'])


class EmbedAudioSidecarTests(unittest.TestCase):
    def setUp(self):
        self._saved_env = {k: os.environ.get(k) for k in ENV_KEYS}
        for key in ('LYSMOR_SPEAKER_URL', 'LYSMOR_SPEAKER_SERVICE_URL', 'LYSMOR_SPEAKER_TOKEN'):
            os.environ.pop(key, None)
        self.httpd, self.thread, self.port = start_fake_speaker('ok')
        self._closed = False

    def tearDown(self):
        if not self._closed:
            try:
                self.httpd.shutdown()
                self.httpd.server_close()
                self.thread.join(timeout=5)
            except Exception:
                pass
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def _close_speaker(self):
        if not self._closed:
            self._closed = True
            self.httpd.shutdown()
            self.httpd.server_close()
            self.thread.join(timeout=5)

    def test_embed_success_through_real_urllib_env_base_and_token(self):
        base = 'http://127.0.0.1:%d' % self.port
        self.assertEqual(http_api._speaker_base_url(), 'http://127.0.0.1:8765')

        os.environ['LYSMOR_SPEAKER_URL'] = base + '/verify'
        os.environ['LYSMOR_SPEAKER_SERVICE_URL'] = 'http://127.0.0.1:9/ignored'
        os.environ['LYSMOR_SPEAKER_TOKEN'] = 'tok-123'
        self.assertEqual(http_api._speaker_base_url(), base)
        wav = make_wav(b'P1', total=512)
        data_url = 'data:audio/wav;base64,' + base64.b64encode(wav).decode('ascii')
        result = http_api._embed_audio_b64(data_url, channel='phone')
        self.assertEqual(result['embedding'], [0.6, 0.8, 0.0, 0.0])
        self.assertEqual(result['dimension'], 4)
        self.assertEqual(result['model'], MODEL)
        self.assertEqual(result['model_version'], 'v-test')
        self.assertEqual(result['channel'], 'phone')
        self.assertEqual(len(self.httpd.requests), 1)
        req = self.httpd.requests[0]
        self.assertEqual(req['path'], '/embed')
        self.assertEqual(req['authorization'], 'Bearer tok-123')
        self.assertEqual(req['body'].get('audio'), base64.b64encode(wav).decode('ascii'))
        self.assertEqual(req['body'].get('channel'), 'phone')
        self.assertIsInstance(req['body'].get('audio'), str)
        self.assertNotIn('data:', req['body'].get('audio'))

        # /diarize suffix is stripped; bare base64 is accepted without token.
        os.environ['LYSMOR_SPEAKER_URL'] = base + '/diarize/'
        os.environ.pop('LYSMOR_SPEAKER_TOKEN', None)
        bare = base64.b64encode(wav).decode('ascii')
        result2 = http_api._embed_audio_b64(bare, model=MODEL, channel='default')
        self.assertEqual(result2['embedding'], [0.6, 0.8, 0.0, 0.0])
        req2 = self.httpd.requests[-1]
        self.assertEqual(req2['path'], '/embed')
        self.assertIsNone(req2['authorization'])

        # LYSMOR_SPEAKER_SERVICE_URL fallback when LYSMOR_SPEAKER_URL is empty.
        os.environ['LYSMOR_SPEAKER_URL'] = ''
        os.environ['LYSMOR_SPEAKER_SERVICE_URL'] = base
        result3 = http_api._embed_audio_b64(data_url)
        self.assertEqual(result3['model_version'], 'v-test')
        self.assertEqual(len(self.httpd.requests), 3)

    def test_embed_validation_and_sidecar_failures(self):
        base = 'http://127.0.0.1:%d' % self.port
        os.environ['LYSMOR_SPEAKER_URL'] = base
        valid = wav_b64(b'P1')
        for bad in ('', '   ', 'not base64 !!!', 'data:audio/wav,abc',
                    base64.b64encode(b'not wav data at all').decode('ascii'),
                    'data:audio/wav;base64,' + base64.b64encode(b'short').decode('ascii'),
                    None, 123):
            with self.assertRaises(http_api.ValidationError, msg=repr(bad)):
                http_api._embed_audio_b64(bad)
        # Oversized decoded WAV (>2MB) is rejected before any sidecar call.
        big = wav_b64(b'BIG', total=2 * 1024 * 1024 + 1)
        with self.assertRaises(http_api.ValidationError):
            http_api._embed_audio_b64(big)
        self.assertEqual(len(self.httpd.requests), 0)

        for mode in ('okfalse', 'http503', 'badjson', 'noembedding', 'badembedding'):
            self.httpd.mode = mode
            with self.assertRaises(http_api.ApiAbort, msg=mode) as ctx:
                http_api._embed_audio_b64(valid)
            self.assertEqual(ctx.exception.status, 503)
            self.assertEqual(ctx.exception.code, 'speaker_unavailable')
        self.assertEqual(len(self.httpd.requests), 5)
        self.assertEqual(self.httpd.requests[0]['path'], '/embed')

        # A closed port is also a safe 503 speaker_unavailable.
        self._close_speaker()
        with self.assertRaises(http_api.ApiAbort) as ctx:
            http_api._embed_audio_b64(valid)
        self.assertEqual(ctx.exception.status, 503)
        self.assertEqual(ctx.exception.code, 'speaker_unavailable')


class SocialVoiceHttpBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='lysmor-voice-http-')
        self.root = self._tmp.name
        self._saved_env = {k: os.environ.get(k) for k in ENV_KEYS}
        for key in ('LYSMOR_SPEAKER_URL', 'LYSMOR_SPEAKER_SERVICE_URL', 'LYSMOR_SPEAKER_TOKEN'):
            os.environ.pop(key, None)
        self._ctx = isolated_webchat(self.root)
        self.w = self._ctx.__enter__()
        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), self.w.Handler)
        self.port = self.httpd.server_address[1]
        self.base = 'http://127.0.0.1:%d' % self.port
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.store = SocialStore(self.root)
        self._extra_servers = []

    def tearDown(self):
        try:
            self.httpd.shutdown()
            self.httpd.server_close()
            self.thread.join(timeout=5)
        finally:
            for httpd, thread in self._extra_servers:
                try:
                    httpd.shutdown()
                    httpd.server_close()
                    thread.join(timeout=5)
                except Exception:
                    pass
            self._ctx.__exit__(None, None, None)
            for k, v in self._saved_env.items():
                if v is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = v
            self._tmp.cleanup()

    def http(self, method, path, body=None, headers=None, owner=True):
        hdrs = dict(headers or {})
        data = None
        if body is not None:
            if isinstance(body, (bytes, bytearray)):
                data = bytes(body)
            elif isinstance(body, str):
                data = body.encode('utf-8')
            else:
                data = json.dumps(body, ensure_ascii=False).encode('utf-8')
            hdrs.setdefault('Content-Type', 'application/json')
        if owner and str(method).upper() == 'POST' and 'X-Lysmor-Owner' not in hdrs:
            hdrs['X-Lysmor-Owner'] = '1'
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=hdrs)
        try:
            with self.opener.open(req, timeout=25) as resp:
                return resp.status, dict(resp.headers.items()), resp.read()
        except urllib.error.HTTPError as exc:
            try:
                payload = exc.read()
            finally:
                exc.close()
            return exc.code, dict(exc.headers.items()), payload

    def get_json(self, path, headers=None):
        status, hdrs, raw = self.http('GET', path, headers=headers)
        try:
            data = json.loads(raw.decode('utf-8'))
        except Exception:
            data = None
        return status, data, hdrs, raw

    def post_json(self, path, body, headers=None, owner=True):
        status, hdrs, raw = self.http('POST', path, body=body, headers=headers, owner=owner)
        try:
            data = json.loads(raw.decode('utf-8'))
        except Exception:
            data = None
        return status, data, hdrs, raw

    def create_person(self, name, person_id):
        status, data, _, raw = self.post_json('/api/social/people', {
            'display_name': name, 'person_id': person_id,
        })
        self.assertEqual(status, 200, raw[:500])
        self.assertTrue(data.get('ok'), data)
        return data

    def record_consent(self, person_id, scope='enroll,auto_update', status='granted',
                       method='explicit_in_call'):
        st, data, _, raw = self.post_json('/api/social/voiceprints/consent', {
            'person_id': person_id, 'status': status, 'method': method, 'scope': scope,
        })
        self.assertEqual(st, 200, raw[:500])
        self.assertTrue(data.get('ok'), data)
        consent = data.get('result') or {}
        return consent.get('consent_id') or consent.get('id')


class SocialVoiceHttpFlowTests(SocialVoiceHttpBase):
    def test_voiceprints_settings_default_persist_and_invalid_patch(self):
        self.create_person('甲', 'p_a')
        st, data, _, raw = self.get_json('/api/social/voiceprints')
        self.assertEqual(st, 200, raw[:500])
        self.assertTrue(data.get('ok'))
        settings = data.get('settings')
        self.assertEqual(settings['enabled'], False)
        self.assertEqual(settings['notice_text'], voice_settings.DEFAULT_NOTICE_TEXT)
        self.assertEqual(settings['notice_version'], 'v1')
        self.assertEqual(settings['scope'], ['enroll', 'auto_update'])
        self.assertEqual(settings['auto_update'], True)
        self.assertIsNone(settings['updated_at'])
        self.assertIsNone(data.get('calibration'))
        assert_safe_payload(self, data)

        st, data2, hdrs, raw = self.get_json('/api/social/voiceprints/settings')
        self.assertEqual(st, 200, raw[:300])
        self.assertTrue(data2.get('ok'))
        self.assertTrue(data2.get('initialized'))
        self.assertEqual(data2.get('settings'), settings)
        self.assertIsNone(header(hdrs, 'Access-Control-Allow-Origin'))

        invalid_patches = [
            {'enabled': 'yes'},
            {'notice_text': '   '},
            {'notice_text': 'x' * 2001},
            {'notice_version': ''},
            {'scope': ['bogus']},
            {'auto_update': 'no'},
            {'unknown': True},
            {'enabled': True, 'scope': ['match']},
        ]
        for patch in invalid_patches:
            st, resp, _, raw = self.post_json('/api/social/voiceprints/settings', patch)
            self.assertEqual(st, 400, (patch, raw[:300]))
            self.assertFalse(resp.get('ok'))
            self.assertEqual(resp.get('code'), 'invalid_request')
        st, after_bad, _, _ = self.get_json('/api/social/voiceprints/settings')
        self.assertEqual(after_bad.get('settings'), settings)

        new_text = '自定义告知：本次通话可能识别说话人更新档案；参与者可拒绝，拒绝后不建立声纹。'
        st, saved, _, raw = self.post_json('/api/social/voiceprints/settings', {
            'enabled': True,
            'notice_text': '  ' + new_text + '  ',
            'notice_version': 'v2',
            'scope': ['enroll', 'match'],
            'auto_update': False,
        })
        self.assertEqual(st, 200, raw[:500])
        self.assertTrue(saved.get('ok'))
        s = saved.get('settings') or {}
        self.assertTrue(s.get('enabled'))
        self.assertEqual(s.get('notice_text'), new_text)
        self.assertEqual(s.get('notice_version'), 'v2')
        self.assertEqual(s.get('scope'), ['enroll', 'match'])
        self.assertFalse(s.get('auto_update'))
        self.assertTrue(isinstance(s.get('updated_at'), str) and s.get('updated_at'))
        self.assertIn('voiceprints', saved)
        self.assertTrue(saved['voiceprints'].get('available'))
        assert_safe_payload(self, saved)

        st, persisted, _, _ = self.get_json('/api/social/voiceprints/settings')
        self.assertEqual(st, 200)
        self.assertEqual(persisted.get('settings'), s)
        st, overall, _, _ = self.get_json('/api/social/voiceprints')
        self.assertEqual(overall.get('settings'), s)
        self.assertIsNone(overall.get('calibration'))

        # Persisted in the temporary root only.
        path = voice_settings.settings_path(self.root)
        self.assertTrue(os.path.isfile(path))
        self.assertTrue(path.startswith(os.path.abspath(self.root)))

        # auto_update True restores the scope item; disabling persists off.
        st, saved2, _, raw = self.post_json('/api/social/voiceprints/settings', {
            'enabled': False, 'auto_update': True,
        })
        self.assertEqual(st, 200, raw[:300])
        self.assertFalse(saved2['settings']['enabled'])
        self.assertTrue(saved2['settings']['auto_update'])
        self.assertIn('auto_update', saved2['settings']['scope'])
        self.assertIn('enroll', saved2['settings']['scope'])

        # Identity spoofing in a settings body is rejected by the owner guard.
        st, resp, _, _ = self.post_json('/api/social/voiceprints/settings', {
            'enabled': True, 'writer': 'self',
        })
        self.assertEqual(st, 403)
        self.assertEqual(resp.get('code'), 'forbidden')

    def test_owner_guard_origin_host_and_body_limits(self):
        self.create_person('甲', 'p_a')
        # Evil origin GET/POST rejected with no wildcard CORS.
        st, data, hdrs, raw = self.get_json('/api/social/voiceprints/settings',
                                            headers={'Origin': 'https://evil.example'})
        self.assertEqual(st, 403, raw[:200])
        self.assertEqual(data.get('error'), 'forbidden_origin')
        self.assertIsNone(header(hdrs, 'Access-Control-Allow-Origin'))

        for hdrs_in in (
            {},
            {'Origin': self.base},
            {'X-Lysmor-Owner': '0'},
            {'X-Lysmor-Owner': 'yes'},
        ):
            st, data, hdrs, raw = self.post_json(
                '/api/social/voiceprints/settings', {'enabled': True}, headers=hdrs_in, owner=False)
            self.assertEqual(st, 403, (hdrs_in, raw[:200]))
            self.assertEqual(data.get('error'), 'owner_header_required')
            self.assertIsNone(header(hdrs, 'Access-Control-Allow-Origin'))
        st, data, _, raw = self.post_json(
            '/api/social/voiceprints/settings', {'enabled': True},
            headers={'Origin': 'https://evil.example'})
        self.assertEqual(st, 403, raw[:200])
        self.assertEqual(data.get('error'), 'forbidden_origin')
        st, data, _, raw = self.get_json('/api/social/voiceprints/settings',
                                         headers={'Host': 'evil.example'})
        self.assertEqual(st, 403, raw[:200])
        self.assertEqual(data.get('error'), 'forbidden_host')
        # No rejected request may have persisted settings.
        self.assertFalse(os.path.exists(voice_settings.settings_path(self.root)))

        # Body limit rule: audio endpoints 16MB, all other social POSTs 1MB.
        for path in ('/api/social/voiceprints/enroll', '/api/social/voiceprints/match',
                     '/api/social/voiceprints/calibrate',
                     '/api/social/voiceprints/enroll?x=1'):
            self.assertEqual(self.w._social_post_body_limit(path), AUDIO_LIMIT, path)
        for path in ('/api/social/voiceprints/settings', '/api/social/voiceprints/consent',
                     '/api/social/people', '/api/social/address', '/api/social/voiceprints/sync'):
            self.assertEqual(self.w._social_post_body_limit(path), SOCIAL_LIMIT, path)

        big_text = 'x' * (SOCIAL_LIMIT + 1024)
        st, _, raw = self.http('POST', '/api/social/voiceprints/settings',
                               body=json.dumps({'notice_text': big_text}).encode('utf-8'))
        self.assertEqual(st, 413, raw[:200])
        self.assertIn(b'request_too_large', raw)
        self.assertFalse(os.path.exists(voice_settings.settings_path(self.root)))

        # A >1MB audio-body POST is accepted by the relaxed limit and handled.
        large_audio = wav_b64(b'LG', total=1000 * 1024)  # base64 JSON > 1MB
        self.assertGreater(len(large_audio), SOCIAL_LIMIT)
        fixed = {'embedding': [1.0, 0.0, 0.0, 0.0], 'dimension': 4,
                 'model': MODEL, 'model_version': '', 'channel': 'default'}
        with mock.patch.object(http_api, '_embed_audio_b64', return_value=fixed):
            st, data, _, raw = self.post_json('/api/social/voiceprints/match',
                                              {'audio': large_audio})
        self.assertEqual(st, 200, raw[:300])
        self.assertTrue(data.get('ok'))
        self.assertEqual(data['result']['decision'], 'uncalibrated')
        assert_safe_payload(self, data)

        # Malformed / negative Content-Length are rejected without reading a body.
        def raw_post(content_length_value):
            req = ('POST /api/social/voiceprints/settings HTTP/1.1\r\n'
                   'Host: 127.0.0.1:%d\r\n'
                   'X-Lysmor-Owner: 1\r\n'
                   'Content-Type: application/json\r\n'
                   'Content-Length: %s\r\n'
                   'Connection: close\r\n\r\n' % (self.port, content_length_value))
            with socket.create_connection(('127.0.0.1', self.port), timeout=5) as sock:
                sock.sendall(req.encode('ascii'))
                chunks = []
                while True:
                    part = sock.recv(4096)
                    if not part:
                        break
                    chunks.append(part)
            return b''.join(chunks)
        resp_bad = raw_post('abc')
        self.assertIn(b'400', resp_bad.split(b'\r\n', 1)[0])
        self.assertIn(b'bad json', resp_bad)
        resp_neg = raw_post('-1')
        self.assertIn(b'413', resp_neg.split(b'\r\n', 1)[0])
        self.assertIn(b'request_too_large', resp_neg)

    def test_bad_wav_missing_consent_and_real_sidecar_failure(self):
        self.create_person('甲', 'p_a')
        # Bad WAV/base64/payload validation happens before any sidecar call (real helper).
        st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
            'person_id': 'p_a', 'audio': base64.b64encode(b'not a wav').decode('ascii'),
        })
        self.assertEqual(st, 400, raw[:300])
        self.assertEqual(data.get('code'), 'invalid_request')
        st, data, _, raw = self.post_json('/api/social/voiceprints/match', {
            'audio': 'data:audio/wav;base64,!!!not-base64!!!',
        })
        self.assertEqual(st, 400, raw[:300])
        st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
            'person_id': 'p_a',
        })
        self.assertEqual(st, 400, raw[:300])
        st, data, _, raw = self.post_json('/api/social/voiceprints/calibrate', {
            'samples': [{'person_id': 'p_a', 'audio': base64.b64encode(b'not a wav').decode('ascii')},
                        {'person_id': 'p_b', 'audio': wav_b64(b'PB')}],
        })
        self.assertEqual(st, 400, raw[:300])
        self.assertEqual(data.get('code'), 'invalid_request')

        vectors = {b'PA': [1.0, 0.0, 0.0, 0.0]}
        fake_calls = []
        fake = fake_embed_factory(vectors, calls=fake_calls)
        with mock.patch.object(http_api, '_embed_audio_b64', side_effect=fake):
            # Valid audio but no consent -> ConsentError mapped to 403; no vector lands.
            valid = wav_b64(b'PA')
            st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
                'person_id': 'p_a', 'audio': valid,
            })
            self.assertEqual(st, 403, raw[:500])
            self.assertFalse(data.get('ok'))
            self.assertEqual(data.get('code'), 'consent_denied')
            assert_safe_payload(self, data)
            st, data, _, _ = self.post_json('/api/social/voiceprints/enroll', {
                'person_id': 'p_a', 'audio': valid, 'consent_id': 'vc_missing',
            })
            self.assertEqual(st, 403)
            self.assertEqual(data.get('code'), 'consent_denied')
            templates_dir = os.path.join(self.root, 'state', 'social', 'voiceprints', 'templates')
            self.assertFalse(os.path.isdir(templates_dir) and os.listdir(templates_dir))
        # fake calls should include only the two consent-checked embeds (bad audio never embedded)
        self.assertEqual(len(fake_calls), 2)

        # Real temporary sidecar over real urllib: success and failure on routes.
        speaker, speaker_thread, speaker_port = start_fake_speaker('ok')
        self._extra_servers.append((speaker, speaker_thread))
        os.environ['LYSMOR_SPEAKER_URL'] = 'http://127.0.0.1:%d/verify' % speaker_port
        os.environ['LYSMOR_SPEAKER_TOKEN'] = 'sidecar-token'
        consent_id = self.record_consent('p_a')
        valid = wav_b64(b'PA')
        st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
            'person_id': 'p_a', 'audio': valid, 'consent_id': consent_id,
            'channel': 'headset', 'status': 'acquaintance',
        })
        self.assertEqual(st, 200, raw[:500])
        self.assertTrue(data.get('ok'))
        self.assertEqual(len(speaker.requests), 1)
        req = speaker.requests[0]
        self.assertEqual(req['path'], '/embed')
        self.assertEqual(req['authorization'], 'Bearer sidecar-token')
        self.assertEqual(req['body'].get('channel'), 'headset')
        self.assertEqual(req['body'].get('audio'), base64.b64encode(make_wav(b'PA')).decode('ascii'))
        tmpl = data.get('template') or data.get('result') or {}
        self.assertEqual(tmpl.get('model'), MODEL)
        self.assertEqual(tmpl.get('model_version'), 'v-test')
        self.assertEqual(tmpl.get('channel'), 'headset')
        self.assertEqual(tmpl.get('person_id'), 'p_a')
        self.assertEqual(tmpl.get('bind_status'), 'acquaintance')
        assert_safe_payload(self, data)

        speaker.mode = 'http503'
        st, data, _, raw = self.post_json('/api/social/voiceprints/match', {'audio': valid})
        self.assertEqual(st, 503, raw[:400])
        self.assertFalse(data.get('ok'))
        self.assertEqual(data.get('code'), 'speaker_unavailable')
        assert_safe_payload(self, data)
        speaker.mode = 'okfalse'
        st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
            'person_id': 'p_a', 'audio': valid, 'consent_id': consent_id,
        })
        self.assertEqual(st, 503)
        self.assertEqual(data.get('code'), 'speaker_unavailable')
        self.assertEqual(len(speaker.requests), 3)

    def test_uncalibrated_then_calibrated_match_bind_and_reject(self):
        self.create_person('甲', 'p_a')
        self.create_person('乙', 'p_b')
        self.create_person('丙', 'p_c')
        consent_a = self.record_consent('p_a')
        consent_b = self.record_consent('p_b')
        consent_c = self.record_consent('p_c')
        mapping = {
            b'PA': [1.0, 0.0, 0.0, 0.0],
            b'PB': [0.0, 1.0, 0.0, 0.0],
            b'PC': [0.0, 0.0, 1.0, 0.0],
            b'A1': [0.995, 0.1, 0.0, 0.0],
            b'A2': [0.99, 0.141, 0.0, 0.0],
            b'B1': [0.1, 0.995, 0.0, 0.0],
            b'B2': [0.141, 0.99, 0.0, 0.0],
            b'QQ': [-1.0, 0.0, 0.0, 0.0],
        }
        fake = fake_embed_factory(mapping, version='v1')
        with mock.patch.object(http_api, '_embed_audio_b64', side_effect=fake):
            # Enroll p_a confirmed and p_b acquaintance using real consent.
            st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
                'person_id': 'p_a', 'audio': wav_b64(b'PA'), 'consent_id': consent_a,
                'channel': 'default',
            })
            self.assertEqual(st, 200, raw[:500])
            tmpl_a = data.get('template') or {}
            self.assertEqual(tmpl_a.get('person_id'), 'p_a')
            self.assertEqual(tmpl_a.get('writer'), 'owner')
            self.assertEqual(tmpl_a.get('bind'), 'owner_confirm')
            self.assertEqual(tmpl_a.get('status'), 'confirmed')
            self.assertEqual(tmpl_a.get('bind_status'), 'confirmed')
            self.assertEqual(tmpl_a.get('consent_id'), consent_a)
            self.assertEqual(tmpl_a.get('evidence_ref'), 'owner_ui_enroll')
            self.assertEqual(tmpl_a.get('quality'), 1.0)
            self.assertTrue(tmpl_a.get('template_id'))
            assert_safe_payload(self, data)
            template_a_id = tmpl_a['template_id']

            st, data, _, raw = self.post_json('/api/social/voiceprints/enroll', {
                'person_id': 'p_b', 'audio': wav_b64(b'PB'), 'consent_id': consent_b,
                'status': 'acquaintance',
            })
            self.assertEqual(st, 200, raw[:500])
            tmpl_b = data.get('template') or {}
            self.assertEqual(tmpl_b.get('person_id'), 'p_b')
            self.assertEqual(tmpl_b.get('status'), 'acquaintance')
            self.assertTrue(tmpl_b.get('template_id'))
            template_b_id = tmpl_b['template_id']
            assert_safe_payload(self, data)

            # Uncalibrated: candidates only, never confirmed; no calibration file.
            st, data, _, raw = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'PA'), 'top_k': 5,
            })
            self.assertEqual(st, 200, raw[:500])
            result = data.get('result') or {}
            self.assertEqual(result.get('decision'), 'uncalibrated')
            self.assertIsNone(result.get('person_id'))
            self.assertIsNone(result.get('template_id'))
            self.assertTrue(result.get('candidates'))
            self.assertEqual(result['candidates'][0]['person_id'], 'p_a')
            self.assertIsNone(result.get('threshold'))
            self.assertIsNone(result.get('margin_threshold'))
            self.assertFalse(os.path.exists(os.path.join(
                self.root, 'state', 'social', 'voiceprints', 'calibration.json')))
            assert_safe_payload(self, data)
            st, overall, _, _ = self.get_json('/api/social/voiceprints')
            self.assertIsNone(overall.get('calibration'))
            self.assertFalse(overall.get('calibration_available'))

            # Calibration negatives.
            for bad_body in (
                {},
                {'samples': []},
                {'samples': 'nope'},
                {'samples': [{'person_id': 'p_a', 'audio': wav_b64(b'A1')}] * 25},
                {'samples': [{'person_id': 'p_a', 'audio': wav_b64(b'A1')}]},
                {'samples': [{'person_id': 'p_a', 'audio': wav_b64(b'A1')},
                             {'person_id': 'p_a', 'audio': wav_b64(b'A2')}]},
                {'samples': [{'person_id': 'p_a'}, {'person_id': 'p_b', 'audio': wav_b64(b'B1')}]},
                {'samples': [{'audio': wav_b64(b'A1')}, {'person_id': 'p_b', 'audio': wav_b64(b'B1')}]},
                {'samples': [{'person_id': 'p_a', 'audio': wav_b64(b'A1')},
                             {'person_id': 'p_b', 'audio': wav_b64(b'B1')}], 'threshold': 'high'},
            ):
                st, err, _, raw = self.post_json('/api/social/voiceprints/calibrate', bad_body)
                self.assertEqual(st, 400, (bad_body, raw[:400]))
                self.assertFalse(err.get('ok'))
                assert_safe_payload(self, err)
            self.assertFalse(os.path.exists(os.path.join(
                self.root, 'state', 'social', 'voiceprints', 'calibration.json')))

            # Successful calibration: 4 real-shaped samples across two identities.
            cal_samples = [
                {'person_id': 'p_a', 'audio': wav_b64(b'A1')},
                {'person_id': 'p_a', 'audio': wav_b64(b'A2')},
                {'person_id': 'p_b', 'audio': wav_b64(b'B1')},
                {'person_id': 'p_b', 'audio': wav_b64(b'B2')},
            ]
            st, data, _, raw = self.post_json('/api/social/voiceprints/calibrate', {
                'samples': cal_samples,
                'provenance': 'tests_real_authorized_samples',
                'model_version': 'v1',
            })
            self.assertEqual(st, 200, raw[:600])
            self.assertTrue(data.get('ok'))
            cal = data.get('calibration') or {}
            for key in ('threshold', 'margin_threshold', 'model', 'model_version',
                        'provenance', 'sample_count', 'identity_count', 'calibrated_at', 'source'):
                self.assertIn(key, cal)
            self.assertNotIn('samples', cal)
            self.assertNotIn('calibrations', cal)
            self.assertIsInstance(cal['threshold'], float)
            self.assertIsInstance(cal['margin_threshold'], float)
            self.assertEqual(cal['model'], MODEL)
            self.assertEqual(cal['model_version'], 'v1')
            self.assertEqual(cal['provenance'], 'tests_real_authorized_samples')
            self.assertEqual(cal['sample_count'], 4)
            self.assertEqual(cal['identity_count'], 2)
            self.assertEqual(cal['source'], 'calibration.json')
            self.assertTrue(cal.get('calibrated_at'))
            self.assertTrue(data['voiceprints'].get('calibration_available'))
            assert_safe_payload(self, data)

            st, overall, _, raw = self.get_json('/api/social/voiceprints')
            self.assertEqual(st, 200, raw[:400])
            self.assertEqual(overall.get('calibration'), cal)
            self.assertTrue(overall.get('calibration_available'))
            assert_safe_payload(self, overall)
            st, person_vp, _, _ = self.get_json('/api/social/voiceprints/p_a')
            self.assertEqual(st, 200)
            self.assertEqual(person_vp.get('calibration'), cal)
            assert_safe_payload(self, person_vp)

            # Now a matching sample confirms p_a (threshold and margin met).
            st, data, _, raw = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'PA'),
            })
            self.assertEqual(st, 200, raw[:500])
            result = data.get('result') or {}
            self.assertEqual(result.get('decision'), 'confirmed', result)
            self.assertEqual(result.get('person_id'), 'p_a')
            self.assertEqual(result.get('template_id'), template_a_id)
            self.assertGreaterEqual(result.get('score'), result.get('threshold'))
            self.assertGreaterEqual(result.get('margin'), result.get('margin_threshold'))
            self.assertIsInstance(result.get('candidates'), list)
            assert_safe_payload(self, data)

            # Acquaintance template yields acquaintance decision, not confirmed.
            st, data, _, _ = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'PB'),
            })
            self.assertEqual(st, 200)
            self.assertEqual(data['result'].get('decision'), 'acquaintance', data['result'])
            self.assertEqual(data['result'].get('person_id'), 'p_b')
            assert_safe_payload(self, data)

            # An unrelated embedding is below threshold -> unknown, no person.
            st, data, _, _ = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'QQ'),
            })
            self.assertEqual(st, 200)
            self.assertEqual(data['result'].get('decision'), 'unknown', data['result'])
            self.assertIsNone(data['result'].get('person_id'))
            assert_safe_payload(self, data)

            # Bind template_a to p_c (owner confirm path).
            st, data, _, raw = self.post_json('/api/social/voiceprints/bind', {
                'template_id': template_a_id, 'person_id': 'p_c', 'basis': 'tests rebind',
            })
            self.assertEqual(st, 200, raw[:500])
            self.assertEqual((data.get('result') or {}).get('person_id'), 'p_c')
            self.assertEqual((data.get('template') or {}).get('person_id'), 'p_c')
            self.assertEqual((data.get('person_voiceprints') or {}).get('person_id'), 'p_c')
            self.assertEqual((data.get('person_voiceprints') or {}).get('active_template_count'), 1)
            assert_safe_payload(self, data)
            st, data, _, _ = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'PA'),
            })
            self.assertEqual(data['result'].get('person_id'), 'p_c')

            # Reject the p_c candidate -> its template is quarantined and safe.
            st, data, _, raw = self.post_json('/api/social/voiceprints/reject', {
                'candidate_person_id': 'p_c', 'reason': 'not actually p_c',
            })
            self.assertEqual(st, 200, raw[:500])
            self.assertTrue(data.get('ok'))
            self.assertIsInstance(data.get('result'), list)
            self.assertTrue(data['result'])
            self.assertTrue(any(t.get('lifecycle') == 'quarantined' or t.get('quarantined')
                                for t in data['result']), data['result'])
            assert_safe_payload(self, data)

            # Reject a specific template.
            st, data, _, raw = self.post_json('/api/social/voiceprints/reject', {
                'template_id': template_b_id, 'reason': 'wrong voice',
            })
            self.assertEqual(st, 200, raw[:500])
            tmpl = data.get('result') or {}
            self.assertTrue(tmpl.get('lifecycle') == 'quarantined' or tmpl.get('quarantined'), tmpl)
            assert_safe_payload(self, data)
            st, data, _, _ = self.post_json('/api/social/voiceprints/match', {
                'audio': wav_b64(b'PB'),
            })
            self.assertEqual(st, 200)
            self.assertNotIn('p_b', [c.get('person_id') for c in data['result'].get('candidates') or []])
            assert_safe_payload(self, data)

            # Bind/reject negatives.
            self.assertEqual(self.post_json('/api/social/voiceprints/bind', {})[0], 400)
            self.assertEqual(self.post_json('/api/social/voiceprints/bind', {
                'template_id': 'vt_missing', 'person_id': 'p_c'})[0], 404)
            self.assertEqual(self.post_json('/api/social/voiceprints/reject', {})[0], 400)
            self.assertEqual(self.post_json('/api/social/voiceprints/reject', {
                'template_id': 'vt_missing', 'candidate_person_id': 'p_a'})[0], 404)

    def test_calibrate_model_mismatch_and_explicit_thresholds(self):
        self.create_person('甲', 'p_a')
        self.create_person('乙', 'p_b')
        valid_map = {b'A1': [1.0, 0.0, 0.0, 0.0], b'B1': [0.0, 1.0, 0.0, 0.0]}
        samples = [
            {'person_id': 'p_a', 'audio': wav_b64(b'A1')},
            {'person_id': 'p_b', 'audio': wav_b64(b'B1')},
        ]
        responses = [
            {'embedding': [1.0, 0.0, 0.0, 0.0], 'dimension': 4, 'model': MODEL,
             'model_version': 'v1', 'channel': 'default'},
            {'embedding': [0.0, 1.0, 0.0, 0.0], 'dimension': 4, 'model': MODEL,
             'model_version': 'v2', 'channel': 'default'},
        ]
        with mock.patch.object(http_api, '_embed_audio_b64', side_effect=responses):
            st, data, _, raw = self.post_json('/api/social/voiceprints/calibrate', {
                'samples': samples,
            })
            self.assertEqual(st, 400, raw[:400])
            self.assertFalse(data.get('ok'))
        self.assertFalse(os.path.exists(os.path.join(
            self.root, 'state', 'social', 'voiceprints', 'calibration.json')))

        # Wrong model name from sidecar is rejected as calibration inconsistency.
        bad_model = {'embedding': [1.0, 0.0, 0.0, 0.0], 'dimension': 4,
                     'model': 'other_model', 'model_version': '', 'channel': 'default'}
        with mock.patch.object(http_api, '_embed_audio_b64', return_value=bad_model):
            st, data, _, raw = self.post_json('/api/social/voiceprints/calibrate', {
                'samples': samples,
            })
            self.assertEqual(st, 400, raw[:300])

        fake = fake_embed_factory(valid_map, version='v3')
        with mock.patch.object(http_api, '_embed_audio_b64', side_effect=fake):
            st, data, _, raw = self.post_json('/api/social/voiceprints/calibrate', {
                'samples': samples,
                'provenance': 'explicit_threshold_fixture',
                'threshold': 0.81,
                'margin_threshold': 0.22,
            })
            self.assertEqual(st, 200, raw[:500])
            cal = data.get('calibration') or {}
            self.assertEqual(cal.get('threshold'), 0.81)
            self.assertEqual(cal.get('margin_threshold'), 0.22)
            self.assertEqual(cal.get('model_version'), 'v3')
            self.assertEqual(cal.get('sample_count'), 2)
            self.assertEqual(cal.get('identity_count'), 2)
            assert_safe_payload(self, data)


class SocialVoiceUiStaticTests(unittest.TestCase):
    def test_html_elements_js_bindings_and_safety(self):
        html = (STATIC / 'social.html').read_text(encoding='utf-8')
        js = (STATIC / 'social.js').read_text(encoding='utf-8')
        css = (STATIC / 'social.css').read_text(encoding='utf-8')

        required_ids = [
            'voiceSettingsPanel', 'voiceModeEnabled', 'voiceNoticeText', 'voiceSettingsSaveBtn',
            'voiceEnrollPanel', 'voiceEnrollFile', 'voiceEnrollStatus', 'voiceEnrollChannel',
            'voiceEnrollBtn',
            'voiceMatchPanel', 'voiceMatchFile', 'voiceMatchChannel', 'voiceMatchBtn',
            'voiceMatchResult',
            'voiceBindPanel', 'voiceBindTemplate', 'voiceBindPerson', 'voiceBindBasis',
            'voiceBindBtn', 'voiceRejectPerson', 'voiceRejectTemplate', 'voiceRejectReason',
            'voiceRejectBtn',
            'voiceCalibratePanel', 'voiceCalibrationStatus', 'voiceCalibPerson',
            'voiceCalibFiles', 'voiceCalibProvenance', 'voiceCalibAddBtn', 'voiceCalibClearBtn',
            'voiceCalibBtn', 'voiceCalibSamples', 'voiceCalibHint',
            'voiceConsentSelect', 'voiceConsentForm',
        ]
        panel_ids = {'voiceSettingsPanel', 'voiceEnrollPanel', 'voiceMatchPanel',
                     'voiceBindPanel', 'voiceCalibratePanel'}
        for dom_id in required_ids:
            self.assertIn('id="' + dom_id + '"', html, dom_id)
            if dom_id not in panel_ids:
                self.assertIn("'" + dom_id + "'", js, dom_id)

        # Default off checkbox; editable notice text with default fallback.
        self.assertRegex(html, r'<input id="voiceModeEnabled" type="checkbox">')
        self.assertNotRegex(html, r'id="voiceModeEnabled"[^>]*checked')
        self.assertIn('settings.enabled === true', js)
        self.assertIn('voiceNoticeText', js)
        self.assertIn('maxlength="2000"', html)

        # WAV file inputs + status select + channel input + consent reuse.
        self.assertIn('id="voiceEnrollFile" type="file" accept=".wav,audio/wav"', html)
        self.assertIn('id="voiceMatchFile" type="file" accept=".wav,audio/wav"', html)
        self.assertIn('id="voiceCalibFiles" type="file" accept=".wav,audio/wav" multiple', html)
        self.assertIn('<option value="confirmed">', html)
        self.assertIn('<option value="acquaintance">', html)
        self.assertIn('voiceEnrollStatus', js)
        self.assertIn('voiceEnrollChannel', js)
        self.assertIn("$('voiceConsentSelect').value", js)

        # Required user-facing guidance / warnings.
        for phrase in (
            '默认关闭', '开启即表示会在通话中告知参与者', '登记同意记录',
            '真实', '已获授权', '至少两个不同身份', '未校准', '不持久化',
            '不会确认身份', '不显示向量', '拒绝后不会为其建立声纹模板',
        ):
            self.assertTrue(phrase in html or phrase in js, phrase)

        # Endpoints and methods wired through api().
        for endpoint in (
            '/api/social/voiceprints/settings',
            '/api/social/voiceprints/enroll',
            '/api/social/voiceprints/match',
            '/api/social/voiceprints/bind',
            '/api/social/voiceprints/reject',
            '/api/social/voiceprints/calibrate',
        ):
            self.assertIn(endpoint, js, endpoint)

        # Event bindings for every new action button / select.
        bindings = [
            "$('voiceSettingsSaveBtn').addEventListener('click', handleVoiceSettings)",
            "$('voiceEnrollBtn').addEventListener('click', handleVoiceEnroll)",
            "$('voiceMatchBtn').addEventListener('click', handleVoiceMatch)",
            "$('voiceBindBtn').addEventListener('click', handleVoiceBind)",
            "$('voiceRejectBtn').addEventListener('click', handleVoiceReject)",
            "$('voiceCalibAddBtn').addEventListener('click', handleCalibAdd)",
            "$('voiceCalibClearBtn').addEventListener('click', handleCalibClear)",
            "$('voiceCalibBtn').addEventListener('click', handleCalibSubmit)",
            "'voiceBindTemplate', 'voiceBindPerson', 'voiceRejectPerson', 'voiceRejectTemplate'",
            'updateVoiceActionButtons',
        ]
        for binding in bindings:
            self.assertIn(binding, js, binding)

        # FileReader base64 + browser-memory-only calibration samples.
        self.assertIn('new FileReader()', js)
        self.assertIn('readAsDataURL', js)
        self.assertIn('state.calibSamples', js)
        for forbidden_storage in ('localStorage', 'sessionStorage', 'indexedDB'):
            self.assertNotIn(forbidden_storage, js)
        # Calibration status is read from voiceprints.calibration.
        self.assertIn('voiceprints.calibration', js)
        self.assertIn('voiceCalibrationStatus', js)
        # Decision Chinese labels & caveats.
        for label in ('已确认匹配', '初识匹配', '存在歧义', '未知声音', '未校准'):
            self.assertIn(label, js, label)
        # Calibration status is populated from voiceprints.calibration summary fields.
        for key in ('threshold', 'margin_threshold', 'sample_count', 'identity_count',
                    'provenance', 'calibrated_at'):
            self.assertIn(key, js, key)

        # Calibration total payload budget: server JSON body limit is 16MB; UI
        # reserves overhead via raw WAV <= 11MB and estimated body <= 15.5MB.
        for snippet in (
            'CALIB_MAX_FILE_BYTES = 2 * 1024 * 1024',
            'CALIB_MAX_SAMPLES = 24',
            'CALIB_MAX_TOTAL_RAW_BYTES = 11 * 1024 * 1024',
            'CALIB_SERVER_BODY_LIMIT_BYTES = 16 * 1024 * 1024',
            'CALIB_MAX_ESTIMATED_BODY_BYTES = 15.5 * 1024 * 1024',
            'CALIB_OVER_LIMIT_MESSAGE = \'校准样本总大小过大（服务端单次最多约 16MB），请移除部分样本或压缩为更短 WAV\'',
            'function assertCalibRawBudget(',
            'function assertCalibBodyBudget(',
            'function estimateCalibBodyBytes(',
            'function calibTotalRawBytes(',
            'function calibTotalPayloadBytes(',
            'assertCalibRawBudget(state.calibSamples.concat(incoming))',
            'assertCalibBodyBudget(candidate, calibProvenanceValue())',
            'assertCalibBodyBudget(samples, provenance)',
            'overSizeLimit',
            '当前总大小',
            '上限',
        ):
            self.assertIn(snippet, js, snippet)
        self.assertIn('合计原始大小不超过 11MB', html)
        self.assertIn('请求体估算上限 15.5MB', html)
        self.assertIn('服务端单次最多约 16MB', html)

        # Single fetch wrapper keeps X-Lysmor-Owner on POST; no unsafe DOM APIs.
        self.assertEqual(js.count('fetch('), 1)
        self.assertIn('X-Lysmor-Owner', js)
        for asset in (html, js, css):
            self.assertIsNone(__import__('re').search(r'https?://', asset))
            for unsafe in ('innerHTML', 'outerHTML', 'insertAdjacentHTML'):
                self.assertNotIn(unsafe, asset)
        self.assertIn('.voice-panel', css)
        # Existing voiceprint controls remain present.
        for old_id in ('voiceSummary', 'voiceTemplates', 'voiceConsents',
                       'voiceUnbindBtn', 'voiceRevokeBtn', 'voiceRollbackBtn', 'voiceDeleteBtn'):
            self.assertIn('id="' + old_id + '"', html, old_id)


CALIB_VM_SCRIPT = r'''const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const code = fs.readFileSync(process.env.SOCIAL_JS_PATH, 'utf8');
class Element {
  constructor(tag, id) { this.nodeType = 1; this.tagName = String(tag || 'div').toUpperCase(); this.id = id || ''; this.children = []; this.listeners = {}; this.attributes = {}; this.dataset = {}; this.className = ''; this.textContent = ''; this.value = ''; this.disabled = false; this.hidden = false; this.checked = false; this.files = []; this.selectedIndex = 0; }
  get options() { return this.children.filter(c => c && c.tagName === 'OPTION'); }
  get firstChild() { return this.children[0] || null; }
  appendChild(child) { if (child) this.children.push(child); return child; }
  removeChild(child) { const i = this.children.indexOf(child); if (i >= 0) this.children.splice(i, 1); return child; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  setAttribute(name, val) { this.attributes[name] = String(val); if (name === 'id') this.id = String(val); }
  focus() {} reset() {} scrollIntoView() {}
  querySelectorAll() { return []; }
}
const elements = new Map();
function getEl(id) { if (!elements.has(id)) elements.set(id, new Element('div', id)); return elements.get(id); }
const docListeners = {};
const document = {
  readyState: 'complete',
  getElementById: getEl,
  createElement: tag => new Element(tag),
  createTextNode: text => ({ nodeType: 3, textContent: String(text) }),
  addEventListener: (type, fn) => { (docListeners[type] = docListeners[type] || []).push(fn); }
};
const calls = [];
function jsonResponse(payload, status) {
  return { ok: !status || status < 400, status: status || 200, text: async () => JSON.stringify(payload) };
}
async function fetchMock(url, init) {
  calls.push({ url, method: (init && init.method) || 'GET', body: init && init.body });
  if (url === '/api/social/meta') return jsonResponse({ initialized: true, revision: 1, self: { name: '\u5c0f\u6ee1' }, owner_id: 'p1' });
  if (url === '/api/social/people') return jsonResponse({ initialized: true, self: { name: '\u5c0f\u6ee1' }, owner: { id: 'p1', display_name: '\u7532' }, persons: [{ id: 'p1', display_name: '\u7532', status: 'active', is_owner: true }, { id: 'p2', display_name: '\u4e59', status: 'active' }] });
  if (url === '/api/social/people/p1') return jsonResponse({ initialized: true, person: { id: 'p1', display_name: '\u7532', status: 'active', is_owner: true, aliases: [], claims: {}, current: {} }, timeline: [] });
  if (url === '/api/social/voiceprints/p1') return jsonResponse({ template_count: 0, active_template_count: 0, consent_status: 'none', consent_count: 0, templates: [], consents: [], settings: { enabled: false, notice_text: '' }, calibration: null });
  if (url === '/api/social/voiceprints') return jsonResponse({ settings: { enabled: false, notice_text: '' }, calibration: null });
  if (url === '/api/social/voiceprints/calibrate') return jsonResponse({ ok: true, calibration: { threshold: 0.7, margin_threshold: 0.1, sample_count: 2, identity_count: 2, provenance: 'test' } });
  return jsonResponse({ ok: true });
}
class FakeFileReader {
  readAsDataURL(file) { this.result = file._dataUrl || ('data:audio/wav;base64,' + Buffer.alloc(file.size || 0).toString('base64')); this.onload && this.onload(); }
}
const sandbox = { document, window: { confirm: () => true }, fetch: fetchMock, FileReader: FakeFileReader, TextEncoder, setTimeout, clearTimeout, console, Buffer, Promise, JSON, Math, Date, Object, Array, String, Number, Error, isFinite, isNaN };
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'social.js' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(pred, label) { for (let i = 0; i < 200; i++) { if (pred()) return; await sleep(5); } throw new Error('timeout waiting for ' + label); }
function file(name, size, dataUrl) { return { name, type: 'audio/wav', size, _dataUrl: dataUrl }; }
async function click(id) { const el = getEl(id); for (const fn of (el.listeners.click || [])) fn({ target: el, preventDefault() {} }); await sleep(10); }
function calibrateCalls() { return calls.filter(c => c.url === '/api/social/voiceprints/calibrate'); }
(async () => {
  await waitFor(() => getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 0 \u4efd\u6837\u672c') && !getEl('voiceCalibAddBtn').disabled, 'initial load');
  assert.ok(getEl('voiceCalibHint').textContent.includes('\u5f53\u524d\u603b\u5927\u5c0f'));
  assert.ok(getEl('voiceCalibHint').textContent.includes('11.00MB'));
  assert.ok(getEl('voiceCalibHint').textContent.includes('15.50MB'));
  // Add one sample for two persons and submit.
  getEl('voiceCalibPerson').value = 'p1';
  getEl('voiceCalibFiles').files = [file('a.wav', 60000)];
  await click('voiceCalibAddBtn');
  getEl('voiceCalibPerson').value = 'p2';
  getEl('voiceCalibFiles').files = [file('b.wav', 60000)];
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 2 \u4efd\u6837\u672c'), 'two samples');
  assert.strictEqual(getEl('voiceCalibBtn').disabled, false);
  await click('voiceCalibBtn');
  await waitFor(() => calibrateCalls().length === 1 && getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 0 \u4efd\u6837\u672c'), 'calibration submit');
  const sent = JSON.parse(calibrateCalls()[0].body);
  assert.strictEqual(sent.samples.length, 2);
  assert.ok(Buffer.byteLength(calibrateCalls()[0].body, 'utf8') <= 15.5 * 1024 * 1024);
  // 5 x 2MB raw accepted (10MB raw, within 11MB and body <=15.5MB), still one identity so cannot submit.
  getEl('voiceCalibPerson').value = 'p1';
  getEl('voiceCalibFiles').files = [0,1,2,3,4].map(i => file('big' + i + '.wav', 2 * 1024 * 1024));
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 5 \u4efd\u6837\u672c'), 'five big samples');
  assert.ok(getEl('voiceCalibHint').textContent.includes('\u539f\u59cb WAV 10.00MB / \u4e0a\u9650 11.00MB'));
  // Sixth 2MB sample exceeds raw budget: rejected before reading, no state change, clear error with used/limit.
  getEl('voiceCalibPerson').value = 'p2';
  getEl('voiceCalibFiles').files = [file('big5.wav', 2 * 1024 * 1024)];
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('errorText').textContent.includes('\u6821\u51c6\u6837\u672c\u603b\u5927\u5c0f\u8fc7\u5927'), 'over total error');
  const err = getEl('errorText').textContent;
  assert.ok(err.includes('\u5df2\u7528'), err);
  assert.ok(err.includes('12.00MB'), err);
  assert.ok(err.includes('\u4e0a\u9650 11.00MB'), err);
  assert.ok(getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 5 \u4efd\u6837\u672c'));
  assert.strictEqual(calibrateCalls().length, 1);
  // Add a small sample for second identity: accepted, calibrate button enabled.
  getEl('voiceCalibFiles').files = [file('tiny.wav', 1024)];
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 6 \u4efd\u6837\u672c'), 'sixth small sample');
  assert.strictEqual(getEl('voiceCalibBtn').disabled, false);
  // Oversized provenance makes estimated JSON body exceed 15.5MB: button disabled and hint warns.
  getEl('voiceCalibProvenance').value = 'x'.repeat(Math.floor(2.5 * 1024 * 1024));
  for (const fn of (getEl('voiceCalibProvenance').listeners.input || [])) fn({ target: getEl('voiceCalibProvenance') });
  assert.strictEqual(getEl('voiceCalibBtn').disabled, true);
  assert.ok(getEl('voiceCalibHint').textContent.includes('\u603b\u5927\u5c0f\u8d85\u51fa\u4e0a\u9650'));
  // Submit still re-validates and makes no request even if handler invoked while disabled.
  await click('voiceCalibBtn');
  await waitFor(() => getEl('errorText').textContent.includes('\u6821\u51c6\u6837\u672c\u603b\u5927\u5c0f\u8fc7\u5927'), 'over body submit error');
  const bodyErr = getEl('errorText').textContent;
  assert.ok(bodyErr.includes('15.50MB'), bodyErr);
  assert.ok(bodyErr.includes('\u4e0a\u9650'), bodyErr);
  assert.strictEqual(calibrateCalls().length, 1);
  // Single-file 2MB limit and 24-sample limit remain enforced.
  await click('voiceCalibClearBtn');
  await waitFor(() => getEl('voiceCalibHint').textContent.includes('\u5df2\u52a0\u5165 0 \u4efd\u6837\u672c'), 'clear');
  getEl('voiceCalibProvenance').value = '';
  getEl('voiceCalibPerson').value = 'p1';
  getEl('voiceCalibFiles').files = [file('too-big.wav', 2 * 1024 * 1024 + 1)];
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('errorText').textContent.includes('WAV \u6587\u4ef6\u4e0d\u80fd\u8d85\u8fc7 2MB'), 'single file limit');
  getEl('voiceCalibFiles').files = Array.from({length: 25}, (_, i) => file('s' + i + '.wav', 1000));
  await click('voiceCalibAddBtn');
  await waitFor(() => getEl('errorText').textContent.includes('\u6821\u51c6\u6837\u672c\u6700\u591a 24 \u4efd'), 'sample count limit');
  assert.strictEqual(calibrateCalls().length, 1);
  console.log('CALIB_VM_OK');
  process.exit(0);
})().catch(err => { console.error(err && err.stack || err); process.exit(1); });'''


class SocialVoiceUiCalibrationLimitVmTests(unittest.TestCase):
    def test_calibration_total_size_limit_runtime_vm(self):
        node = shutil.which('node')
        if not node:
            self.skipTest('node executable is required for social.js VM runtime test')
        with tempfile.TemporaryDirectory(prefix='lysmor-calib-vm-') as tmp:
            script = Path(tmp) / 'calib_vm_check.js'
            script.write_text(CALIB_VM_SCRIPT, encoding='utf-8')
            env = dict(os.environ)
            env['SOCIAL_JS_PATH'] = str(STATIC / 'social.js')
            proc = subprocess.run(
                [node, str(script)],
                cwd=str(ROOT),
                env=env,
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace',
                timeout=60,
            )
        self.assertEqual(
            proc.returncode, 0,
            'social.js calibration VM test failed:\nSTDOUT:\n%s\nSTDERR:\n%s'
            % (proc.stdout[-2000:], proc.stderr[-4000:]))
        self.assertIn('CALIB_VM_OK', proc.stdout)


if __name__ == '__main__':
    unittest.main()
