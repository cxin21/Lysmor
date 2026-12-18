# -*- coding: utf-8 -*-
"""Regression tests for review findings B-2, H-2, and H-3 (core wiring)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from social.ledger import SocialStore, resolve_data_root  # noqa: E402
from social.voiceprints import VoiceprintCustody, _resolve_data_root as vp_resolve_root  # noqa: E402
from social.call_voice_session import CallVoiceSession, CallVoiceSessionError  # noqa: E402
from social import voice_settings as vs  # noqa: E402

MODEL = 'wespeaker_resnet34'
DIM = 8


def _norm(arr):
    a = np.asarray(arr, dtype=np.float64)
    return a / np.linalg.norm(a)


def _basis(i):
    v = np.zeros(DIM, dtype=np.float64)
    v[i] = 1.0
    return v.astype(np.float32)


NEW = _basis(2)
NEW2 = _basis(3)
OWNER = _basis(0)
OTHER = _basis(1)


def _policy(notice_ref='call:notice', *, scope=('enroll',), method='in_call_notice', notice_text='NOTICE'):
    return {
        'method': method,
        'notice_ref': notice_ref,
        'notice_version': 'v1',
        'notice_text': notice_text,
        'scope': list(scope),
        'evidence': [],
    }


def _utt(uid, cluster, vec, **extra):
    d = {
        'utterance_id': uid, 'embedding': vec, 'quality': 0.9,
        'duration_ms': 1500, 'speaker_cluster': cluster,
        'model': MODEL, 'model_version': '', 'channel': 'default',
    }
    d.update(extra)
    return d


def _consents(custody):
    path = Path(custody.ledger_path)
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding='utf-8').splitlines():
        if not line.strip():
            continue
        ev = json.loads(line)
        if ev.get('kind') == 'consent.recorded':
            out.append(ev['payload']['consent'])
    return out


class CallVoiceConsentRegressions(unittest.TestCase):
    def new_env(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        root = td.name
        return root, SocialStore(root), VoiceprintCustody(root)

    def _session(self, *args, **kwargs):
        s = CallVoiceSession(*args, **kwargs)
        self.addCleanup(s.close)
        return s

    # ------------------------------------------------------------------ B-2
    def test_b2_revoked_notice_consent_disables_active_session_zero_writes(self):
        root, store, custody = self.new_env()
        session = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:b2'), session_id='call-b2')
        cid = session._ensure_consent()
        self.assertEqual(session._ensure_consent(), cid)
        rev = custody.revoke_consent(cid, by='owner')
        self.assertTrue(rev.get('revoked'))
        self.assertFalse(session.effective_enabled)
        self.assertFalse(session.persistence_enabled)
        # Even a caller forcing the enabled flag cannot bypass the revocation.
        session.enabled = True
        with self.assertRaises(CallVoiceSessionError):
            session._ensure_consent()
        store_before = Path(store.events_path).read_bytes() if Path(store.events_path).exists() else b''
        consent_before = [c for c in _consents(custody)]
        for i in range(2):
            r = session.process_utterance(_utt('b2-u%d' % i, 'v1', NEW, text='你好呀'))
            self.assertFalse(r['accepted'])
            self.assertEqual(r['reason'], 'consent_denied')
        session.flush_pending(timeout=5.0)
        st = custody.status()
        pst = store.status()
        self.assertEqual(st['template_count'], 0)
        self.assertEqual(st['active_template_count'], 0)
        self.assertEqual(pst['persons_active'], 0)
        self.assertEqual(len(_consents(custody)), len(consent_before))
        self.assertTrue(all(c.get('person_id') is None for c in _consents(custody)))
        events = store.events() if Path(store.events_path).exists() else []
        self.assertFalse(any(e.get('kind') == 'person.created' for e in events))
        if Path(store.events_path).exists():
            self.assertEqual(Path(store.events_path).read_bytes(), store_before)
        # A fresh call works normally.
        fresh = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:b2-fresh'), session_id='call-b2-fresh')
        fresh.process_utterance(_utt('b2-f1', 'v1', NEW, text='你好呀'))
        r2 = fresh.process_utterance(_utt('b2-f2', 'v1', NEW, text='今天天气不错'))
        self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
        fresh.flush_pending(timeout=5.0)
        self.assertEqual(fresh.outcome_for('b2-f2')['deferred']['enroll']['status'], 'enrolled')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertTrue(fresh.effective_enabled)

    def test_b2_revoked_event_scanned_even_with_bad_lines(self):
        root, store, custody = self.new_env()
        session = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:b2-lines'), session_id='call-b2-lines')
        cid = session._ensure_consent()
        with open(custody.ledger_path, 'a', encoding='utf-8') as fh:
            fh.write('{broken partial line\n')
            fh.write(json.dumps({
                'id': 'vpe_regression_revoke', 'seq': 9999, 'at': '2026-12-18T00:00:00Z',
                'kind': 'consent.revoked',
                'payload': {'consent_id': cid, 'by': 'owner'},
            }) + '\n')
        self.assertFalse(session.effective_enabled)
        self.assertTrue(session._globally_denied())
        with self.assertRaises(CallVoiceSessionError):
            session._ensure_consent()

    def test_b2_nonce_and_notice_text_make_consent_event_unique_per_session(self):
        root, store, custody = self.new_env()
        probe = self._session(store, custody)
        nonce = probe._session_nonce
        self.assertEqual(len(nonce), 32)
        int(nonce, 16)
        s1 = self._session(store, custody, enabled=True,
                           consent_policy=_policy('call:replay', notice_text='NOTICE ONE'),
                           session_id='call-replay')
        cid1 = s1._ensure_consent()
        self.assertEqual(s1._ensure_consent(), cid1)
        s2 = self._session(store, custody, enabled=True,
                           consent_policy=_policy('call:replay', notice_text='NOTICE TWO'),
                           session_id='call-replay')
        cid2 = s2._ensure_consent()
        self.assertNotEqual(cid2, cid1)
        s3 = self._session(store, custody, enabled=True,
                           consent_policy=_policy('call:replay', notice_text='NOTICE ONE'),
                           session_id='call-replay')
        cid3 = s3._ensure_consent()
        self.assertNotIn(cid3, (cid1, cid2))
        globals_ = [c for c in _consents(custody) if c.get('person_id') is None]
        self.assertEqual(len(globals_), 3)
        self.assertEqual({c['id'] for c in globals_}, {cid1, cid2, cid3})

    # ------------------------------------------------------------------ H-2
    def _assert_cleanup_state(self, store, custody, root):
        st = custody.status()
        self.assertEqual(st['template_count'], 0)
        self.assertEqual(st['active_template_count'], 0)
        self.assertEqual(store.status()['persons_active'], 0)
        self.assertEqual(list(Path(root).rglob('*.npy')), [])
        state = custody._load_state()
        self.assertFalse(any(c.get('person_id') is not None for c in state['consents'].values()))
        kinds = [e.get('kind') for e in store.events()]
        self.assertIn('person.deleted', kinds)

    def test_h2_opt_out_while_create_person_blocked_leaves_no_card_or_template(self):
        root, store, custody = self.new_env()
        session = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:h2-create'), session_id='call-h2-create')
        original = store.create_person
        entered = threading.Event()
        release = threading.Event()
        def slow_create(*args, **kwargs):
            entered.set()
            if not release.wait(8.0):
                raise RuntimeError('create_person barrier timeout')
            return original(*args, **kwargs)
        store.create_person = slow_create
        self.addCleanup(setattr, store, 'create_person', original)
        try:
            r1 = session.process_utterance(_utt('h2c-u1', 'v1', NEW, text='你好呀'))
            self.assertEqual(r1['deferred']['learning']['status'], 'buffered')
            r2 = session.process_utterance(_utt('h2c-u2', 'v1', NEW, text='今天天气不错'))
            self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
            self.assertTrue(entered.wait(5.0), 'enroll job never entered create_person')
            r3 = session.process_utterance(_utt('h2c-u3', 'v1', NEW, text='别记我声音，我拒绝声纹', opt_out=True))
            self.assertFalse(r3['accepted'])
            self.assertEqual(r3['reason'], 'opted_out')
            self.assertTrue(r3['label'].get('opted_out'))
        finally:
            release.set()
        fl = session.flush_pending(timeout=10.0)
        self.assertTrue(fl['done'])
        out = session.outcome_for('h2c-u2')
        self.assertIsNotNone(out)
        enroll = out['deferred']['enroll']
        self.assertIn(enroll.get('status'), ('blocked', 'cancelled'))
        self.assertNotEqual(enroll.get('status'), 'enrolled')
        self.assertEqual(session._clusters['v1']['pending_samples'], [])
        self.assertFalse(session._clusters['v1']['enroll_pending'])
        self._assert_cleanup_state(store, custody, root)
        self.assertFalse(session.outcome_for('h2c-u2')['deferred'].get('enroll', {}).get('person_id'))

    def test_h2_opt_out_while_custody_enroll_blocked_deletes_template_and_card(self):
        root, store, custody = self.new_env()
        session = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:h2-enroll'), session_id='call-h2-enroll')
        original = custody.enroll
        entered = threading.Event()
        release = threading.Event()
        def slow_enroll(*args, **kwargs):
            entered.set()
            if not release.wait(8.0):
                raise RuntimeError('custody.enroll barrier timeout')
            return original(*args, **kwargs)
        custody.enroll = slow_enroll
        self.addCleanup(setattr, custody, 'enroll', original)
        try:
            session.process_utterance(_utt('h2e-u1', 'v1', NEW, text='你好呀'))
            r2 = session.process_utterance(_utt('h2e-u2', 'v1', NEW, text='今天天气不错'))
            self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
            self.assertTrue(entered.wait(5.0), 'enroll job never entered custody.enroll')
            r3 = session.process_utterance(_utt('h2e-u3', 'v1', NEW, text='别记我声音，我拒绝声纹', opt_out=True))
            self.assertEqual(r3['reason'], 'opted_out')
        finally:
            release.set()
        fl = session.flush_pending(timeout=10.0)
        self.assertTrue(fl['done'])
        out = session.outcome_for('h2e-u2')
        self.assertIn(out['deferred']['enroll'].get('status'), ('blocked', 'cancelled'))
        self._assert_cleanup_state(store, custody, root)
        kinds = [json.loads(x).get('kind') for x in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines() if x.strip()]
        self.assertIn('consent.revoked', kinds)

    def test_h2_opt_out_blocks_inflight_update_before_consider_update(self):
        root, store, custody = self.new_env()
        store.create_person(writer='owner', display_name='阿澈', person_id='p_owner',
                            provisional=False, is_owner=True, basis='owner_setup')
        cons = custody.record_consent('p_owner', status='granted', scope=('enroll', 'auto_update'),
                                      method='explicit_in_call', by='owner',
                                      evidence=[{'type': 'user_statement', 'ref': 'setup'}],
                                      notice_ref='setup-consent-p_owner')
        custody.enroll('p_owner', OWNER, consent_id=cons['id'], model=MODEL,
                       model_version='', channel='default', quality=0.9, writer='owner',
                       status='confirmed', bind='owner_confirm', evidence_ref='owner_setup')
        samples = [
            {'label': 'p_owner', 'embedding': OWNER},
            {'label': 'p_owner', 'embedding': _norm(np.asarray(OWNER) + 0.03 * np.asarray(OTHER)).astype(np.float32)},
            {'label': 'p_other_calib', 'embedding': OTHER},
            {'label': 'p_other_calib', 'embedding': _norm(np.asarray(OTHER) + 0.03 * np.asarray(OWNER)).astype(np.float32)},
        ]
        custody.calibrate(samples, model=MODEL, threshold=0.8, margin_threshold=0.05,
                          provenance='synthetic_regression_only')
        session = self._session(
            store, custody, enabled=True,
            consent_policy=_policy('call:h2-update', scope=('enroll', 'auto_update')),
            session_id='call-h2-update')
        original = custody.get_template
        entered = threading.Event()
        release = threading.Event()
        def slow_get_template(tid):
            entered.set()
            if not release.wait(8.0):
                raise RuntimeError('get_template barrier timeout')
            return original(tid)
        custody.get_template = slow_get_template
        self.addCleanup(setattr, custody, 'get_template', original)
        try:
            r1 = session.process_utterance(_utt('h2u-u1', 'A', OWNER, text='你好呀'))
            self.assertEqual(r1['label']['kind'], 'matched')
            self.assertEqual(r1['deferred']['update']['status'], 'queued')
            self.assertTrue(entered.wait(5.0), 'update job never entered get_template')
            r2 = session.process_utterance(_utt('h2u-u2', 'A', OWNER, text='别记我声音，我拒绝声纹', opt_out=True))
            self.assertEqual(r2['reason'], 'opted_out')
        finally:
            release.set()
        fl = session.flush_pending(timeout=10.0)
        self.assertTrue(fl['done'])
        out = session.outcome_for('h2u-u1')
        self.assertFalse(out['deferred']['update']['accepted'])
        self.assertFalse(out['deferred']['update']['updated'])
        self.assertEqual(out['deferred']['update']['reason'], 'opted_out')
        self.assertEqual(custody.status()['template_count'], 1)
        kinds = [json.loads(x).get('kind') for x in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines() if x.strip()]
        self.assertNotIn('template.versioned', kinds)


class DataRootCoreRegressions(unittest.TestCase):
    ENV_KEYS = ('LYSMOR_DATA_ROOT', 'LYSMOR_SOCIAL_ROOT', 'LYSMOR_DATA_DIR', 'FISH_DATA_ROOT')

    def setUp(self):
        self._saved = {k: os.environ.get(k) for k in self.ENV_KEYS}
        for k in self.ENV_KEYS:
            os.environ.pop(k, None)
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        self.td = td.name
        self.a = os.path.join(self.td, 'A')
        self.b = os.path.join(self.td, 'B')
        os.makedirs(self.a)
        os.makedirs(self.b)

    def tearDown(self):
        for k, v in self._saved.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

    def _assert_root_all(self, expected):
        self.assertEqual(os.path.normcase(resolve_data_root()), os.path.normcase(expected))
        self.assertEqual(os.path.normcase(vp_resolve_root()), os.path.normcase(expected))
        self.assertEqual(os.path.normcase(vs.settings_path()),
                         os.path.normcase(os.path.join(expected, 'state', 'social', 'voiceprints', 'settings.json')))

    def test_lysmor_data_root_alone_used_by_ledger_voiceprints_and_settings(self):
        os.environ['LYSMOR_DATA_ROOT'] = self.a
        self._assert_root_all(self.a)

    def test_lysmor_data_root_beats_data_dir_and_social_root_beats_data_dir(self):
        os.environ['LYSMOR_DATA_ROOT'] = self.a
        os.environ['LYSMOR_DATA_DIR'] = self.b
        self._assert_root_all(self.a)
        os.environ.pop('LYSMOR_DATA_ROOT')
        os.environ['LYSMOR_SOCIAL_ROOT'] = self.a
        self._assert_root_all(self.a)
        os.environ['LYSMOR_DATA_ROOT'] = '   '
        self._assert_root_all(self.a)

    def test_state_suffix_stripped_and_env_stripped_for_all_env_sources(self):
        os.environ['LYSMOR_DATA_ROOT'] = '  ' + os.path.join(self.a, 'state') + '  '
        self._assert_root_all(self.a)
        os.environ.pop('LYSMOR_DATA_ROOT')
        os.environ['LYSMOR_SOCIAL_ROOT'] = os.path.join(self.a, 'STATE')
        self._assert_root_all(self.a)
        os.environ.pop('LYSMOR_SOCIAL_ROOT')
        os.environ['LYSMOR_DATA_DIR'] = os.path.join(self.a, 'state')
        self._assert_root_all(self.a)
        os.environ.pop('LYSMOR_DATA_DIR')
        os.environ['FISH_DATA_ROOT'] = os.path.join(self.a, 'state')
        self._assert_root_all(self.a)

    def test_data_dir_only_still_works_and_explicit_root_never_strips_state(self):
        os.environ['LYSMOR_DATA_DIR'] = self.b
        self._assert_root_all(self.b)
        explicit = os.path.join(self.a, 'state')
        self.assertEqual(os.path.normcase(resolve_data_root(explicit)), os.path.normcase(explicit))
        self.assertEqual(os.path.normcase(vp_resolve_root(explicit)), os.path.normcase(explicit))

    def test_standalone_webchat_header_uses_same_env_priority_and_state_strip(self):
        env = dict(os.environ)
        for k in self.ENV_KEYS:
            env.pop(k, None)
        env['LYSMOR_DATA_ROOT'] = os.path.join(self.a, 'state')
        env['LYSMOR_DATA_DIR'] = self.b
        code = ("import sys; sys.path.insert(0, %r); import standalone_webchat as w; print(w.DATA_ROOT)"
                % str(LK))
        proc = subprocess.run([sys.executable, '-X', 'utf8', '-c', code], env=env,
                              capture_output=True, text=True, encoding='utf-8',
                              errors='replace', timeout=60)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        out = proc.stdout.strip().splitlines()[-1]
        self.assertEqual(os.path.normcase(out), os.path.normcase(self.a))

    def test_standalone_webchat_social_data_root_matches_data_root(self):
        cases = (
            {'LYSMOR_DATA_DIR': os.path.join(self.a, 'state')},
            {'LYSMOR_DATA_ROOT': self.a, 'LYSMOR_DATA_DIR': self.b},
        )
        for overrides in cases:
            env = dict(os.environ)
            for k in self.ENV_KEYS:
                env.pop(k, None)
            env.update(overrides)
            code = ("import json, sys; sys.path.insert(0, %r); "
                    "import standalone_webchat as w; "
                    "print(json.dumps([w.DATA_ROOT, w._social_data_root()]))"
                    % str(LK))
            proc = subprocess.run([sys.executable, '-X', 'utf8', '-c', code], env=env,
                                  capture_output=True, text=True, encoding='utf-8',
                                  errors='replace', timeout=60)
            self.assertEqual(proc.returncode, 0, proc.stderr)
            roots = json.loads(proc.stdout.strip().splitlines()[-1])
            self.assertEqual([os.path.normcase(x) for x in roots],
                             [os.path.normcase(self.a), os.path.normcase(self.a)])


if __name__ == '__main__':
    unittest.main()
