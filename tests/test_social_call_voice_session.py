# -*- coding: utf-8 -*-
"""Tests for call-time identification/session orchestration.

All tests use temporary data roots, real SocialStore + real VoiceprintCustody,
and synthetic L2-normalised embeddings.  No real data/ is touched and no audio
bytes ever enter the session.
"""
from __future__ import annotations

import copy
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

from social.ledger import SocialStore
from social.voiceprints import VoiceprintCustody, AuthorityError, ConsentError
from social.call_voice_session import (
    CallVoiceSession,
    SessionDisabledError,
    ConsentPolicyError,
    normalize_consent_policy,
    NEUTRAL_TEXT,
    DISABLED_TEXT,
)
_RawCallVoiceSession = CallVoiceSession

MODEL = 'wespeaker_resnet34'
DIM = 8


def _norm(arr):
    arr = np.asarray(arr, dtype=np.float64)
    return arr / np.linalg.norm(arr)


def _basis(i):
    v = np.zeros(DIM, dtype=np.float64)
    v[i] = 1.0
    return v.astype(np.float32)


def _mix(a, b, w=0.03):
    return _norm((1.0 - w) * np.asarray(a, dtype=np.float64) + w * np.asarray(b, dtype=np.float64)).astype(np.float32)


OWNER = _basis(0)
OTHER = _basis(1)
NEW = _basis(2)
NEW2 = _basis(3)
MID = _norm(np.asarray(OWNER, dtype=np.float64) + np.asarray(OTHER, dtype=np.float64)).astype(np.float32)
WEAK = None  # built explicitly when needed


def _policy(scope=('enroll', 'auto_update'), *, notice_ref='call-notice-2026-12-18',
            notice_version='v1', opt_out=None, **extra):
    p = {
        'method': 'room_notice',
        'notice_ref': notice_ref,
        'notice_version': notice_version,
        'scope': list(scope),
        'opt_out': list(opt_out or []),
    }
    p.update(extra)
    return p


def _calibrate(custody, threshold=0.8, margin=0.05):
    samples = [
        {'label': 'p_owner', 'embedding': OWNER},
        {'label': 'p_owner', 'embedding': _mix(OWNER, OTHER, 0.03)},
        {'label': 'p_other_calib', 'embedding': OTHER},
        {'label': 'p_other_calib', 'embedding': _mix(OTHER, OWNER, 0.03)},
    ]
    return custody.calibrate(
        samples, model=MODEL, threshold=threshold,
        margin_threshold=margin, provenance='synthetic_test_only',
    )


def _setup_person(store, custody, *, person_id='p_owner', name='阿澈', vector=None,
                  is_owner=True, channel='default', enroll=True, auto_update_consent=True,
                  relationship=None):
    vector = OWNER if vector is None else vector
    store.create_person(
        writer='owner', display_name=name, person_id=person_id,
        provisional=False, is_owner=bool(is_owner), basis='owner_setup',
    )
    store.record_claim(
        'person', person_id, 'formal_name', name, layer='confirmed',
        writer='owner', basis='owner_explicit', confidence=1.0,
    )
    store.set_address(
        addressee=person_id, speaker='self', context='default',
        direct=name, intro='这是%s' % name, formal=True,
        layer='confirmed', writer='owner', basis='owner_explicit',
    )
    if relationship:
        store.add_relation(
            from_id='self', to_id=person_id, kind=relationship,
            layer='confirmed', writer='owner', basis='owner_explicit',
        )
    template = None
    consent = None
    if enroll:
        scope = ('enroll', 'auto_update') if auto_update_consent else ('enroll',)
        consent = custody.record_consent(
            person_id, status='granted', scope=scope,
            method='explicit_in_call', by='owner',
            evidence=[{'type': 'user_statement', 'ref': 'owner_setup'}],
            notice_ref='setup-consent-' + person_id,
        )
        template = custody.enroll(
            person_id, vector, consent_id=consent['id'], model=MODEL,
            model_version='', channel=channel, quality=0.9,
            writer='owner', status='confirmed', bind='owner_confirm',
            evidence_ref='owner_setup',
        )
    return template, consent


def _files(root):
    return sorted(str(p) for p in Path(root).rglob('*') if p.is_file())


def _all_paths(root):
    return sorted(str(p) for p in Path(root).rglob('*'))


def _utt(uid, cluster, vec, *, quality=0.9, duration_ms=1500, **extra):
    d = {
        'utterance_id': uid, 'embedding': vec, 'quality': quality,
        'duration_ms': duration_ms, 'speaker_cluster': cluster,
    }
    d.update(extra)
    return d


def _template_ids(custody):
    return list(custody.status().get('persons', {}).keys())


def _consents(custody):
    path = Path(custody.ledger_path)
    if not path.exists():
        return []
    lines = [json.loads(x) for x in path.read_text(encoding='utf-8').splitlines() if x.strip()]
    return [e['payload']['consent'] for e in lines if e.get('kind') == 'consent.recorded']


AUDIO_EXTS = {'.wav', '.pcm', '.mp3', '.ogg', '.flac', '.m4a', '.aac', '.raw', '.webm'}


class CallVoiceSessionTest(unittest.TestCase):
    def new_env(self):
        td = tempfile.TemporaryDirectory()
        self.addCleanup(td.cleanup)
        root = td.name
        return root, SocialStore(root), VoiceprintCustody(root)

    def _session(self, *args, **kwargs):
        session = _RawCallVoiceSession(*args, **kwargs)
        self.addCleanup(session.close)
        return session

    def _async_deferred(self, session, utterance_id):
        out = session.outcome_for(utterance_id)
        self.assertIsNotNone(out, 'no async outcome recorded for %s' % utterance_id)
        return out['deferred']

    def _async_outcome(self, session, utterance_id):
        out = session.outcome_for(utterance_id)
        self.assertIsNotNone(out, 'no async outcome recorded for %s' % utterance_id)
        return out

    # ------------------------------------------------------------------ 1 default off
    def test_default_disabled_zero_writes_and_local_label_only(self):
        root, store, custody = self.new_env()
        session = self._session(store, custody)
        self.assertFalse(session.enabled)
        res = session.process_utterance(_utt('u1', 'A', OWNER, observation='声音有点沙哑'))
        self.assertFalse(res['accepted'])
        self.assertEqual(res['reason'], 'disabled')
        self.assertEqual(res['label']['kind'], 'disabled')
        self.assertEqual(res['label']['text'], DISABLED_TEXT)
        lab = session.resolve_speaker('A')
        self.assertEqual(lab['kind'], 'disabled')
        self.assertEqual(lab['text'], DISABLED_TEXT)
        # zero files/directories created anywhere under the temp data root
        self.assertEqual(_all_paths(root), [])
        self.assertEqual(store.events(), [])
        self.assertEqual(custody.status()['template_count'], 0)
        self.assertEqual(_all_paths(root), [])
        summary = session.end_session()
        self.assertTrue(summary['ended'])
        self.assertEqual(_all_paths(root), [])

    def test_enabled_without_valid_policy_fails_closed_zero_writes(self):
        for bad in (None, {}, {'notice_ref': 'n1'}, {'notice_ref': 'n1', 'scope': []},
                    {'notice_ref': 'n1', 'scope': ['enroll'], 'method': 'secret_always_on'}):
            with self.subTest(policy=bad):
                root, store, custody = self.new_env()
                session = self._session(store, custody, enabled=True, consent_policy=bad)
                res = session.process_utterance(_utt('u1', 'A', OWNER))
                self.assertFalse(res['accepted'])
                self.assertEqual(res['reason'], 'invalid_consent_policy')
                self.assertEqual(res['label']['kind'], 'disabled')
                self.assertEqual(session.resolve_speaker('A')['kind'], 'disabled')
                self.assertEqual(_all_paths(root), [])
                with self.assertRaises(SessionDisabledError):
                    session.confirm_speaker('A', 'p_owner')

    # ------------------------------------------------------------------ 2 matched + update
    def test_confirmed_match_uses_resolved_address_and_auto_updates(self):
        root, store, custody = self.new_env()
        old_tpl, _ = _setup_person(store, custody, person_id='p_owner', name='阿澈',
                                   vector=OWNER, is_owner=True, relationship='family')
        _calibrate(custody)
        old_tid = old_tpl.get('id') or old_tpl.get('template_id')
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        res = session.process_utterance(_utt('u1', 'A', OWNER))
        self.assertTrue(res['accepted'])
        self.assertEqual(res['reason'], 'ok')
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(res['label']['is_owner'], True)
        self.assertEqual(res['label']['text'], '阿澈')
        self.assertEqual(res['label']['certainty'], 'confirmed')
        self.assertEqual(res['label']['person_id'], 'p_owner')
        # persistence is queued to the worker; immediate label did not wait
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        fl = session.flush_pending()
        self.assertTrue(fl['done'])
        self.assertEqual(fl['pending'], 0)
        # worker never mutates the returned snapshot; explicit flush reconciles it
        done = self._async_deferred(session, 'u1')
        self.assertTrue(done['update']['accepted'])
        self.assertTrue(done['update']['updated'])
        self.assertTrue(res['deferred']['update']['updated'])
        new_tid = done['update']['template_id']
        self.assertNotEqual(new_tid, old_tid)
        lab = session.resolve_speaker('A')
        self.assertEqual(lab['kind'], 'matched')
        self.assertEqual(lab['text'], '阿澈')
        self.assertEqual(lab['certainty'], 'confirmed')
        self.assertEqual(lab['person_id'], 'p_owner')
        self.assertIn('阿澈', json.dumps(lab['address'], ensure_ascii=False))
        st = custody.status('p_owner')
        self.assertEqual(st['template_count'], 2)
        self.assertEqual(st['active_template_count'], 1)
        old_rec = custody.get_template(old_tid)
        new_rec = custody.get_template(new_tid)
        self.assertEqual(old_rec['lifecycle'], 'superseded')
        self.assertEqual(old_rec['superseded_by'], new_tid)
        self.assertEqual(new_rec['lifecycle'], 'active')
        self.assertEqual(new_rec['version'], 2)
        self.assertEqual(new_rec['person_id'], 'p_owner')
        self.assertEqual(new_rec['bind_status'], 'confirmed')
        self.assertEqual(new_rec['bind'], 'auto_update')
        npy = list(Path(custody.templates_dir).glob('*.npy'))
        self.assertEqual(len(npy), 2)  # old vector kept for rollback + new version
        # consent metadata is traceable to the call notice
        consents = [e for e in (json.loads(line) for line in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines())
                    if e.get('kind') == 'consent.recorded']
        call_consents = [e['payload']['consent'] for e in consents
                         if e['payload']['consent'].get('person_id') is None]
        self.assertEqual(len(call_consents), 1)
        cc = call_consents[0]
        self.assertEqual(cc['notice_ref'], 'call-notice-2026-12-18')
        self.assertEqual(cc['method'], 'room_notice')
        self.assertEqual(cc['session_id'], session.session_id)
        self.assertEqual(cc['status'], 'no_objection')
        # a global notice consent covers enroll only, never auto_update
        self.assertEqual(sorted(cc['scope']), ['enroll'])
        self.assertTrue(any(ev.get('notice_ref') == 'call-notice-2026-12-18' for ev in cc['evidence']))
        self.assertTrue(any(ev.get('session_id') == session.session_id for ev in cc['evidence']))

    def test_bad_and_excluded_samples_do_not_update_template(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        cases = [
            (_utt('short', 'A', OWNER, duration_ms=500, quality=0.95), 'duration_too_short'),
            (_utt('lowq', 'A', OWNER, duration_ms=1500, quality=0.2), 'quality_too_low'),
            (_utt('excl', 'A', OWNER, excluded=True), 'excluded_fragment'),
            (_utt('mixed', 'A', OWNER, mixed=True), 'excluded_fragment'),
            (_utt('music', 'A', OWNER, music=True), 'excluded_fragment'),
            (_utt('multi', 'A', OWNER, multi_speaker=True), 'excluded_fragment'),
            (_utt('badq', 'A', OWNER, quality='high'), 'invalid_quality'),
            (_utt('baddur', 'A', OWNER, duration_ms=None), 'invalid_duration'),
            (_utt('bademb', 'A', [0.0] * DIM), 'invalid_embedding'),
        ]
        for utt, expected in cases:
            with self.subTest(expected=expected, uid=utt['utterance_id']):
                before = Path(custody.ledger_path).read_bytes()
                res = session.process_utterance(utt)
                self.assertFalse(res['accepted'])
                self.assertEqual(res['reason'], expected)
                # filtered fragments do not even reach custody.match/consent
                self.assertEqual(Path(custody.ledger_path).read_bytes(), before)
                self.assertEqual(custody.status()['template_count'], 1)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(store.status()['events'], len(store.events()))
        # no learned observation was written by a filtered clip
        p = store.get_person('p_owner')
        self.assertNotIn('recent', p.get('current', {}))
        self.assertNotIn('impression', p.get('current', {}))

    # ------------------------------------------------------------------ 3 ambiguous / weak / uncalibrated
    def test_ambiguous_does_not_guess_or_update_and_weak_new_sound_stays_pending(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _setup_person(store, custody, person_id='p_other', name='阿遥', vector=OTHER,
                      is_owner=False)
        _calibrate(custody, threshold=0.6, margin=0.15)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        res = session.process_utterance(_utt('amb1', 'X', MID))
        self.assertTrue(res['accepted'])
        self.assertEqual(res['label']['kind'], 'ambiguous')
        self.assertEqual(res['label']['text'], NEUTRAL_TEXT)
        self.assertTrue(res['label']['neutral'])
        self.assertTrue(res['label']['ask'])
        self.assertIsNone(res['label']['person_id'])
        self.assertEqual(res['deferred']['learning']['status'], 'pending_confirmation')
        lab = session.resolve_speaker('X')
        self.assertEqual(lab['kind'], 'ambiguous')
        self.assertEqual(lab['text'], NEUTRAL_TEXT)
        self.assertTrue(lab['ask'])
        self.assertNotIn('阿澈', lab['text'])
        self.assertNotIn('阿遥', lab['text'])
        self.assertEqual(custody.status()['template_count'], 2)
        self.assertEqual(custody.status('p_owner')['template_count'], 1)
        self.assertEqual(custody.status('p_other')['template_count'], 1)
        self.assertEqual(store.status()['persons_active'], 2)
        kinds = [json.loads(line)['kind'] for line in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()]
        self.assertNotIn('template.versioned', kinds)
        # weak but below-threshold match near the calibrated boundary -> pending, no new person
        weak = _norm(0.52 * np.asarray(OWNER, dtype=np.float64) + math_sqrt(1 - 0.52 * 0.52) * np.asarray(NEW, dtype=np.float64)).astype(np.float32)
        res2 = session.process_utterance(_utt('weak', 'Y', weak))
        self.assertEqual(res2['label']['kind'], 'unknown')
        self.assertEqual(res2['label']['text'], NEUTRAL_TEXT)
        self.assertTrue(res2['label']['pending'])
        self.assertEqual(res2['deferred']['learning']['status'], 'pending_confirmation')
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)
        # single unrelated clip only buffers; no person/template is created
        res3 = session.process_utterance(_utt('new1', 'Z', NEW))
        self.assertEqual(res3['label']['kind'], 'unknown')
        self.assertEqual(res3['label']['text'], NEUTRAL_TEXT)
        self.assertEqual(res3['deferred']['learning']['status'], 'buffered')
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)

    def test_uncalibrated_never_confirms_or_updates_or_duplicates(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        # deliberately no custody.calibrate and no injected thresholds
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        for i in range(3):
            res = session.process_utterance(_utt('u%d' % i, 'A', OWNER))
            self.assertTrue(res['accepted'])
            self.assertEqual(res['label']['kind'], 'uncalibrated')
            self.assertEqual(res['label']['text'], NEUTRAL_TEXT)
            self.assertFalse(res['label']['provisional'])
            self.assertNotEqual(res['label']['kind'], 'matched')
            self.assertFalse(res['deferred'].get('update', {}).get('updated'))
        lab = session.resolve_speaker('A')
        self.assertEqual(lab['kind'], 'uncalibrated')
        self.assertEqual(lab['text'], NEUTRAL_TEXT)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertEqual(len(list(Path(custody.templates_dir).glob('*.npy'))), 1)

    def test_explicit_thresholds_injection_works_without_calibration_file(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        self.assertFalse(os.path.exists(custody.calibration_path))
        session = self._session(
            store, custody, enabled=True, consent_policy=_policy(),
            thresholds={'threshold': 0.8, 'margin_threshold': 0.05},
        )
        res = session.process_utterance(_utt('u1', 'A', OWNER))
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(res['label']['text'], '阿澈')
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        session.flush_pending()
        self.assertTrue(res['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(session, 'u1')['update']['updated'])
        self.assertEqual(custody.status()['template_count'], 2)

    # ------------------------------------------------------------------ 4 new sound consensus
    def test_new_sound_consensus_creates_one_acquaintance_card_and_template(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        # first qualified clip: buffered only, no person/template
        r1 = session.process_utterance(_utt('n1', 'B', NEW))
        self.assertTrue(r1['accepted'])
        self.assertEqual(r1['deferred']['learning']['status'], 'buffered')
        self.assertEqual(r1['deferred']['learning']['samples'], 1)
        self.assertEqual(r1['label']['kind'], 'unknown')
        self.assertEqual(r1['label']['text'], NEUTRAL_TEXT)
        self.assertNotEqual(session.resolve_speaker('B')['kind'], 'provisional')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        # second consistent clip -> self-created provisional card + acquaintance template
        r2 = session.process_utterance(_utt('n2', 'B', NEW))
        self.assertTrue(r2['accepted'])
        # immediate label on the consensus clip is still neutral/pending: the
        # card + template are created asynchronously by the worker.
        self.assertEqual(r2['label']['kind'], 'unknown')
        self.assertEqual(r2['label']['text'], NEUTRAL_TEXT)
        self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertNotEqual(session.resolve_speaker('B')['kind'], 'provisional')
        fl = session.flush_pending()
        self.assertTrue(fl['done'])
        self.assertEqual(r2['deferred']['enroll']['status'], 'enrolled')
        done = self._async_deferred(session, 'n2')
        self.assertEqual(done['enroll']['status'], 'enrolled')
        self.assertEqual(done['enroll']['template_kind'], 'acquaintance')
        lab = session.resolve_speaker('B')
        self.assertEqual(lab['kind'], 'provisional')
        self.assertTrue(lab['provisional'])
        self.assertTrue(lab['neutral'])
        self.assertEqual(lab['text'], '初识的客人')
        self.assertEqual(lab['certainty'], 'provisional')
        new_pid = lab['person_id']
        new_tid = lab['template_id']
        self.assertIsNotNone(new_pid)
        self.assertNotEqual(new_pid, 'p_owner')
        self.assertNotIn('阿澈', lab['text'])
        person = store.get_person(new_pid)
        self.assertTrue(person['provisional'])
        self.assertEqual(person['display_name'], '初识的客人')
        self.assertFalse(person['is_owner'])
        self.assertEqual(store.status()['persons_active'], 2)
        # ledger person.created: writer=self, provisional, basis=call_observation, notice evidence
        events = store.events()
        created = [e for e in events if e['kind'] == 'person.created' and e['payload'].get('person_id') == new_pid]
        self.assertEqual(len(created), 1)
        self.assertEqual(created[0]['writer'], 'self')
        self.assertEqual(created[0]['basis'], 'call_observation')
        self.assertTrue(created[0]['payload']['provisional'])
        self.assertTrue(any(ev.get('ref') == 'call-notice-2026-12-18' for ev in created[0]['evidence']))
        # custody acquaintance template: self/self_initial/acquaintance
        tpl = custody.get_template(new_tid)
        self.assertEqual(tpl['person_id'], new_pid)
        self.assertEqual(tpl['status'], 'acquaintance')
        self.assertEqual(tpl['bind_status'], 'acquaintance')
        self.assertEqual(tpl['bind'], 'self_initial')
        self.assertEqual(tpl['writer'], 'self')
        self.assertEqual(tpl['lifecycle'], 'active')
        self.assertIsNotNone(tpl['consent_id'])
        self.assertEqual(custody.status()['template_count'], 2)
        # consent record used for self_initial is this new person's own
        # traceable call-notice consent bound to this call session
        lines = [json.loads(x) for x in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()]
        cons = [e['payload']['consent'] for e in lines if e['kind'] == 'consent.recorded'
                and e['payload']['consent'].get('id') == tpl['consent_id']][0]
        self.assertEqual(cons['person_id'], new_pid)
        self.assertEqual(cons['notice_ref'], 'call-notice-2026-12-18')
        self.assertEqual(cons['method'], 'room_notice')
        self.assertEqual(cons['session_id'], session.session_id)
        self.assertEqual(cons['status'], 'no_objection')
        self.assertTrue(any(ev.get('type') == 'call_notice' for ev in cons['evidence']))
        self.assertTrue(any(ev.get('person_id') == new_pid for ev in cons['evidence']))
        self.assertIn('enroll', cons['scope'])
        self.assertNotIn('auto_update', cons['scope'])
        # the session-wide room notice is still kept for audit, scoped to enroll
        global_cons = [e['payload']['consent'] for e in lines if e['kind'] == 'consent.recorded'
                       and e['payload']['consent'].get('person_id') is None]
        self.assertEqual(len(global_cons), 1)
        self.assertEqual(global_cons[0]['session_id'], session.session_id)
        self.assertEqual(global_cons[0]['scope'], ['enroll'])
        self.assertEqual(global_cons[0]['notice_ref'], 'call-notice-2026-12-18')
        # same call, same cluster repeated: never a second person or template
        for i in range(3):
            r = session.process_utterance(_utt('n-repeat-%d' % i, 'B', NEW))
            self.assertTrue(r['accepted'])
            self.assertEqual(r['label']['kind'], 'provisional')
            self.assertEqual(r['label']['person_id'], new_pid)
            self.assertEqual(r['label']['text'], '初识的客人')
        lab_after = session.resolve_speaker('B')
        self.assertEqual(lab_after['person_id'], new_pid)
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)
        # a different temporary cluster matching the same acquaintance binding
        # maps to the same card instead of creating a duplicate
        r_other_cluster = session.process_utterance(_utt('n3', 'C', NEW))
        self.assertEqual(r_other_cluster['label']['kind'], 'provisional')
        self.assertEqual(r_other_cluster['label']['person_id'], new_pid)
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)

    def test_inconsistent_clips_never_create_person_or_template(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        r1 = session.process_utterance(_utt('i1', 'M', NEW))
        self.assertEqual(r1['deferred']['learning']['status'], 'buffered')
        r2 = session.process_utterance(_utt('i2', 'M', NEW2))  # orthogonal -> inconsistent
        self.assertEqual(r2['deferred']['learning']['status'], 'pending_confirmation')
        self.assertEqual(r2['deferred']['learning']['reason'], 'inconsistent_samples')
        self.assertTrue(r2['label']['pending'])
        lab = session.resolve_speaker('M')
        self.assertEqual(lab['kind'], 'unknown')
        self.assertEqual(lab['text'], NEUTRAL_TEXT)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertFalse(any(store.events()[i]['kind'] == 'person.created' and store.events()[i]['payload'].get('provisional') for i in range(len(store.events()))))
        # after a clean consistent pair for a fresh cluster, learning can proceed
        session.process_utterance(_utt('k1', 'K', NEW2))
        r4 = session.process_utterance(_utt('k2', 'K', NEW2))
        self.assertEqual(r4['deferred']['enroll']['status'], 'queued')
        session.flush_pending()
        self.assertEqual(r4['deferred']['enroll']['status'], 'enrolled')
        self.assertEqual(self._async_deferred(session, 'k2')['enroll']['status'], 'enrolled')
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)

    # ------------------------------------------------------------------ 5 opt-out
    def test_opt_out_participant_cluster_and_flag_produce_zero_persistence(self):
        for mode in ('cluster', 'participant', 'flag', 'negative_consent'):
            with self.subTest(mode=mode):
                root, store, custody = self.new_env()
                policy = _policy(opt_out=['p_refused', 'Z'])
                session = self._session(store, custody, enabled=True, consent_policy=policy)
                if mode == 'cluster':
                    utt = _utt('o1', 'Z', NEW)
                    utt2 = _utt('o2', 'Z', NEW)
                elif mode == 'participant':
                    utt = _utt('o1', 'A', NEW, participant_id='p_refused')
                    utt2 = _utt('o2', 'A', NEW, participant_id='p_refused')
                elif mode == 'flag':
                    utt = _utt('o1', 'A', NEW, opt_out=True)
                    utt2 = _utt('o2', 'A', NEW, participant_id='p_else', opted_out=True)
                else:
                    utt = _utt('o1', 'A', NEW, consent_status='declined')
                    utt2 = _utt('o2', 'A', NEW, consent=False)
                for u in (utt, utt2):
                    r = session.process_utterance(u)
                    self.assertFalse(r['accepted'])
                    self.assertEqual(r['reason'], 'opted_out')
                    self.assertEqual(r['label']['kind'], 'unknown')
                    self.assertEqual(r['label']['text'], NEUTRAL_TEXT)
                    self.assertTrue(r['label']['neutral'])
                lab = session.resolve_speaker('A' if mode != 'cluster' else 'Z')
                self.assertEqual(lab['kind'], 'unknown')
                self.assertEqual(lab['text'], NEUTRAL_TEXT)
                self.assertNotEqual(lab['kind'], 'matched')
                self.assertNotEqual(lab['kind'], 'provisional')
                self.assertEqual(_all_paths(root), [])
                self.assertEqual(store.events(), [])
                self.assertEqual(custody.status()['template_count'], 0)

    # ------------------------------------------------------------------ 6 confirm
    def test_confirm_speaker_owner_promotes_acquaintance_and_self_is_denied(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        session.process_utterance(_utt('c1', 'B', NEW))
        r2 = session.process_utterance(_utt('c2', 'B', NEW, observation='今天声音有点沙哑'))
        self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
        session.flush_pending()
        done2 = self._async_deferred(session, 'c2')
        self.assertEqual(done2['enroll']['status'], 'enrolled')
        tmp_lab = session.resolve_speaker('B')
        self.assertEqual(tmp_lab['kind'], 'provisional')
        new_pid = tmp_lab['person_id']
        tid = tmp_lab['template_id']
        self.assertTrue(self._async_deferred(session, 'c2')['enroll']['status'] == 'enrolled')
        self.assertEqual(r2['deferred']['enroll']['status'], 'enrolled')
        # observation was written to the acquaintance card as learned soft claim
        p_tmp = store.get_person(new_pid)
        self.assertIn('recent', p_tmp.get('current', {}))
        # self/agent attempts are rejected with AuthorityError and change nothing
        before_events = len(store.events())
        before_tpl = custody.get_template(tid)
        for bad_by in ('self', 'agent'):
            with self.assertRaises(AuthorityError):
                session.confirm_speaker('B', 'p_owner', by=bad_by)
            with self.assertRaises(AuthorityError):
                session.reject_speaker('B', 'p_owner', by=bad_by)
        self.assertEqual(len(store.events()), before_events)
        self.assertEqual(custody.get_template(tid), before_tpl)
        self.assertEqual(session.resolve_speaker('B')['kind'], 'provisional')
        # owner confirmation promotes/binds the acquaintance template to the confirmed person
        out = session.confirm_speaker('B', 'p_owner', by='owner', basis='owner_says_this_is_ache')
        self.assertTrue(out['ok'])
        self.assertEqual(out['person_id'], 'p_owner')
        self.assertIn(tid, out['bound_template_ids'])
        self.assertEqual(out['label']['kind'], 'matched')
        self.assertEqual(out['label']['text'], '阿澈')
        self.assertTrue(out['merged_old_person'])
        self.assertEqual(out['old_person_id'], new_pid)
        self.assertEqual(out['old_person_status'], 'merged')
        tpl = custody.get_template(tid)
        self.assertEqual(tpl['person_id'], 'p_owner')
        self.assertEqual(tpl['bind_status'], 'confirmed')
        self.assertEqual(tpl['status'], 'confirmed')
        self.assertEqual(tpl['bind'], 'owner_confirm')
        self.assertEqual(tpl['lifecycle'], 'active')
        # H-4: the old provisional acquaintance card is merged, not left active
        snap = store.read_snapshot()
        self.assertEqual(snap['persons'][new_pid]['status'], 'merged')
        self.assertEqual(snap['persons'][new_pid]['merged_into'], 'p_owner')
        self.assertEqual(snap['persons']['p_owner']['status'], 'active')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status(new_pid)['template_count'], 0)
        self.assertEqual(custody.status(new_pid).get('person_status'), 'merged')
        self.assertEqual(custody.status(new_pid).get('merged_into'), 'p_owner')
        self.assertEqual(custody.status('p_owner').get('person_status'), 'active')
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        self.assertEqual(custody.status('p_owner')['active_template_count'], 2)
        self.assertEqual(custody.get_template(tid)['person_id'], 'p_owner')
        lab = session.resolve_speaker('B')
        self.assertEqual(lab['kind'], 'matched')
        self.assertEqual(lab['text'], '阿澈')
        self.assertEqual(lab['certainty'], 'confirmed')
        self.assertEqual(lab['person_id'], 'p_owner')
        self.assertEqual(lab['template_id'], tid)
        # explicit observation text also recorded on the confirmed target as soft learned claim
        target = store.get_person('p_owner')
        rec = target['current'].get('recent')
        self.assertIsNotNone(rec)
        self.assertEqual(rec['layer'], 'learned')
        self.assertEqual(rec['writer'], 'self')
        self.assertEqual(rec['basis'], 'direct_observation')
        self.assertEqual(rec['value'], '今天声音有点沙哑')
        self.assertLessEqual(rec['confidence'], 0.5)
        # the learned observation written against the old provisional card is
        # projected onto the target by the merge (same claim, no duplicate write)
        self.assertEqual(rec['subject_id'], new_pid)
        target_items = [e for e in store.events() if e['kind'] == 'claim.recorded'
                        and e['payload'].get('subject_id') == 'p_owner'
                        and e['payload'].get('field') == 'recent']
        self.assertEqual(len(target_items), 0)
        self.assertEqual(len([e for e in store.events() if e['kind'] == 'claim.recorded'
                              and e['payload'].get('field') == 'recent']), 1)
        # repeated owner confirm is idempotent: no new merge/person/template duplication
        events_before_repeat = len(store.events())
        out_repeat = session.confirm_speaker('B', 'p_owner', by='owner')
        self.assertTrue(out_repeat['ok'])
        self.assertFalse(out_repeat['merged_old_person'])
        self.assertEqual(out_repeat['bound_template_ids'], [tid])
        self.assertEqual(len(store.events()), events_before_repeat)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(store.read_snapshot()['persons'][new_pid]['status'], 'merged')
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        # hard facts / address / relation untouched by confirmation
        self.assertEqual(target['display_name'], '阿澈')
        self.assertEqual(target['current']['formal_name']['value'], '阿澈')
        self.assertEqual(target['current']['formal_name']['layer'], 'confirmed')
        addr = [a for a in target['addresses'] if a.get('status') == 'active' and a.get('layer') == 'confirmed']
        self.assertTrue(any(a.get('direct') == '阿澈' for a in addr))
        self.assertTrue(any(r.get('kind') == 'family' and r.get('layer') == 'confirmed' for r in target['relations']))
        # subsequent clip from B is now immediately labelled with the confirmed address
        r3 = session.process_utterance(_utt('c3', 'B', NEW))
        self.assertEqual(r3['label']['kind'], 'matched')
        self.assertEqual(r3['label']['text'], '阿澈')

    # ------------------------------------------------------------------ 7 reject
    def test_reject_speaker_isolates_candidate_and_old_template_cannot_revive(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        r1 = session.process_utterance(_utt('r1', 'A', OWNER))
        self.assertEqual(r1['label']['kind'], 'matched')
        self.assertEqual(r1['label']['text'], '阿澈')
        self.assertEqual(r1['deferred']['update'].get('status'), 'queued')
        session.flush_pending()
        self.assertTrue(r1['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(session, 'r1')['update']['updated'])
        active_tid = session.resolve_speaker('A')['template_id']
        self.assertIsNotNone(active_tid)
        # self cannot reject
        with self.assertRaises(AuthorityError):
            session.reject_speaker('A', 'p_owner', by='self')
        out = session.reject_speaker('A', 'p_owner')
        self.assertTrue(out['ok'])
        self.assertTrue(out['isolated'])
        self.assertIn(active_tid, out['quarantined_template_ids'])
        self.assertEqual(out['errors'], [])
        rec = custody.get_template(active_tid)
        self.assertTrue(rec['quarantined'])
        self.assertEqual(rec['lifecycle'], 'quarantined')
        st = custody.status('p_owner')
        self.assertTrue(st['rejected_candidate'])
        self.assertEqual(st['active_template_count'], 0)
        lab = session.resolve_speaker('A')
        self.assertEqual(lab['kind'], 'ambiguous')
        self.assertEqual(lab['text'], NEUTRAL_TEXT)
        self.assertTrue(lab['ask'])
        self.assertIsNone(lab['person_id'])
        self.assertNotIn('阿澈', lab['text'])
        # further clips on the isolated cluster never reach matching/updating
        before_events = Path(custody.ledger_path).read_bytes()
        r2 = session.process_utterance(_utt('r2', 'A', OWNER))
        self.assertFalse(r2['accepted'])
        self.assertEqual(r2['reason'], 'speaker_isolated')
        self.assertEqual(Path(custody.ledger_path).read_bytes(), before_events)
        self.assertEqual(session.resolve_speaker('A')['kind'], 'ambiguous')
        # even a fresh cluster cannot auto-match the rejected candidate via the old template
        r3 = session.process_utterance(_utt('r3', 'A2', OWNER))
        self.assertEqual(r3['label']['kind'], 'unknown')
        self.assertEqual(r3['label']['text'], NEUTRAL_TEXT)
        self.assertNotEqual(r3['label']['kind'], 'matched')
        self.assertEqual(r3['deferred']['match']['person_id'], None)
        self.assertEqual(session.resolve_speaker('A2')['kind'], 'unknown')
        # no new template version was created after rejection
        self.assertEqual(custody.status()['template_count'], 2)  # v1 superseded + v2 quarantined
        # reopening a new session still refuses to match through the quarantined/rejected binding
        session2 = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                    session_id='reopen-after-reject')
        r4 = session2.process_utterance(_utt('r4', 'A3', OWNER))
        self.assertNotEqual(r4['label']['kind'], 'matched')
        self.assertEqual(r4['label']['text'], NEUTRAL_TEXT)
        self.assertEqual(session2.resolve_speaker('A3')['kind'], 'unknown')
        self.assertEqual(store.status()['persons_active'], 1)

    # ------------------------------------------------------------------ 8 observation soft fields
    def test_explicit_observation_writes_only_learned_soft_claim_no_scores_or_hard_changes(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True,
                                   consent_policy=_policy(scope=['enroll']))
        before = store.get_person('p_owner')
        before_events = store.events()
        r = session.process_utterance(_utt('o1', 'A', OWNER, observation='今天声音有点沙哑'))
        self.assertEqual(r['label']['kind'], 'matched')
        self.assertEqual(r['label']['text'], '阿澈')
        # template was not auto-updated because policy scope lacks auto_update
        self.assertEqual(r['deferred']['update']['reason'], 'auto_update_not_consented')
        fl = session.flush_pending()
        self.assertTrue(fl['done'])
        self.assertEqual(custody.status()['template_count'], 1)
        after = store.get_person('p_owner')
        # only learned soft claim added: recent/impression
        rec = after['current'].get('recent')
        self.assertIsNotNone(rec)
        self.assertEqual(rec['layer'], 'learned')
        self.assertEqual(rec['writer'], 'self')
        self.assertEqual(rec['basis'], 'direct_observation')
        self.assertEqual(rec['value'], '今天声音有点沙哑')
        self.assertLess(rec['confidence'], 0.5)
        self.assertEqual(after['display_name'], before['display_name'])
        self.assertEqual(after['provisional'], before['provisional'])
        self.assertEqual(after['current']['formal_name']['value'], '阿澈')
        self.assertEqual(after['current']['formal_name']['layer'], 'confirmed')
        self.assertNotIn('formal_name', [f for f in ('formal_name',) if after['current']['formal_name']['writer'] == 'self'])
        self.assertEqual(sorted(after['current'].keys()),
                         sorted(set(before['current'].keys()) | {'recent'}))
        self.assertEqual(len(after['relations']), len(before['relations']))
        self.assertEqual(after['relations'][0]['kind'], 'family')
        self.assertEqual(after['relations'][0]['layer'], 'confirmed')
        self.assertEqual([a for a in after['addresses'] if a.get('status') == 'active'],
                         [a for a in before['addresses'] if a.get('status') == 'active'])
        # social ledger contains the observation but no acoustic scores/embeddings
        raw_social = Path(store.events_path).read_text(encoding='utf-8')
        self.assertIn('今天声音有点沙哑', raw_social)
        low = raw_social.lower()
        self.assertNotIn('score', low)
        self.assertNotIn('similarity', low)
        self.assertNotIn('embedding', low)
        self.assertNotIn('"vector"', low)
        self.assertNotIn('owner', rec['evidence'][0].get('ref', '').encode('utf-8').decode())
        self.assertEqual(rec['evidence'][0]['type'], 'message')
        self.assertEqual(rec['evidence'][0]['ref'], 'o1')
        # hard-field injection via observation_field is ignored/refused
        events_before = len(store.events())
        r_bad = session.process_utterance(_utt('o2', 'A', OWNER, observation='其实叫小明',
                                               observation_field='formal_name'))
        self.assertTrue(r_bad['errors'])
        self.assertTrue(any('observation' in e for e in r_bad['errors']))
        self.assertEqual(len(store.events()), events_before)
        still = store.get_person('p_owner')
        self.assertEqual(still['current']['formal_name']['value'], '阿澈')
        self.assertEqual(still['display_name'], '阿澈')
        # without explicit observation text nothing is written to the social ledger
        events_before = len(store.events())
        session.process_utterance(_utt('o3', 'A', OWNER))
        self.assertEqual(len(store.events()), events_before)

    # ------------------------------------------------------------------ 9 audio rejection / no audio files
    def test_audio_fields_rejected_and_no_audio_files_or_bytes_are_persisted(self):
        root, store, custody = self.new_env()
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        sentinel = b'RIFF\x24\x00\x00\x00WAVEfmt PCM_AUDIO_SENTINEL_9f3b'
        utts = [
            _utt('a1', 'A', OWNER, audio=sentinel),
            _utt('a2', 'A', OWNER, pcm=[0, 1, 2, 3]),
            _utt('a3', 'A', OWNER, wav_path='C:/tmp/secret.wav'),
            _utt('a4', 'A', OWNER, audio_blob=sentinel),
            _utt('a5', 'A', OWNER, metadata={'nested': {'raw_pcm': sentinel}}),
        ]
        for u in utts:
            with self.subTest(uid=u['utterance_id']):
                r = session.process_utterance(u)
                self.assertFalse(r['accepted'])
                self.assertEqual(r['reason'], 'audio_not_accepted')
                self.assertTrue(any('audio' in e for e in r['errors']))
        self.assertEqual(_all_paths(root), [])
        self.assertEqual(store.events(), [])
        self.assertEqual(custody.status()['template_count'], 0)
        # even after a valid consenting/normal call, no audio files/bytes exist
        root2, store2, custody2 = self.new_env()
        _setup_person(store2, custody2, vector=OWNER, is_owner=True)
        _calibrate(custody2)
        s2 = self._session(store2, custody2, enabled=True, consent_policy=_policy())
        r = s2.process_utterance(_utt('a6', 'A', OWNER, wav=sentinel))
        self.assertFalse(r['accepted'])
        self.assertEqual(_all_paths(root2)[:0], [])
        # existing metadata/vector files only; scan all for forbidden suffix/content
        files = _files(root2)
        self.assertTrue(files)
        for f in files:
            p = Path(f)
            self.assertNotIn(p.suffix.lower(), AUDIO_EXTS)
            data = p.read_bytes()
            self.assertNotIn(b'RIFF', data)
            self.assertNotIn(b'WAVE', data)
            self.assertNotIn(b'PCM_AUDIO_SENTINEL', data)

    # ------------------------------------------------------------------ 10 end / reopen / discard
    def test_end_session_clears_memory_keeps_persisted_and_process_is_inert(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        session.process_utterance(_utt('e1', 'B', NEW))
        r2 = session.process_utterance(_utt('e2', 'B', NEW))
        self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
        session.flush_pending()
        # returned snapshots are frozen; read persisted resolution after flush
        new_pid = session.resolve_speaker('B')['person_id']
        self.assertIsNotNone(new_pid)
        e3 = session.process_utterance(_utt('e3', 'A', OWNER))
        self.assertEqual(e3['label']['kind'], 'matched')
        session.flush_pending()
        self.assertEqual(session.resolve_speaker('A')['kind'], 'matched')
        self.assertEqual(session.resolve_speaker('B')['kind'], 'provisional')
        events_bytes = Path(store.events_path).read_bytes()
        custody_bytes = Path(custody.ledger_path).read_bytes()
        summary = session.end_session()
        self.assertTrue(summary['ended'])
        self.assertEqual(summary['confirmed'], 1)
        self.assertEqual(summary['acquaintance'], 1)
        self.assertEqual(summary['pending'], 0)
        self.assertEqual(summary['updates'], 1)
        self.assertEqual(summary['rejected'], 0)
        self.assertEqual(summary['counts']['confirmed'], 1)
        self.assertEqual(summary['counts']['acquaintance'], 1)
        self.assertEqual(summary['counts']['updates'], 1)
        self.assertEqual(summary['counts']['cards_created'], 1)
        self.assertEqual(summary['counts']['templates_enrolled'], 1)
        # persisted state is untouched; memory clusters were dropped
        self.assertEqual(Path(store.events_path).read_bytes(), events_bytes)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), custody_bytes)
        self.assertIsNotNone(store.get_person(new_pid))
        self.assertTrue(store.get_person(new_pid)['provisional'])
        self.assertEqual(custody.status('p_owner')['active_template_count'], 1)
        self.assertEqual(custody.status()['template_count'], 3)  # owner v1+v2 + acquaintance
        st = session.status()
        self.assertTrue(st['ended'])
        self.assertEqual(st['cluster_count'], 0)
        self.assertEqual(st['pending_samples'], 0)
        self.assertFalse(st['effective_enabled'])
        for cl in ('A', 'B'):
            lab = session.resolve_speaker(cl)
            self.assertNotEqual(lab['kind'], 'matched')
            self.assertNotEqual(lab['kind'], 'provisional')
            self.assertEqual(lab['text'], NEUTRAL_TEXT)
        # inert after end: no writes, no learning
        before_store = Path(store.events_path).read_bytes()
        before_custody = Path(custody.ledger_path).read_bytes()
        r = session.process_utterance(_utt('late', 'C', NEW))
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'session_ended')
        self.assertEqual(Path(store.events_path).read_bytes(), before_store)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), before_custody)
        # idempotent end
        summary2 = session.end_session()
        self.assertEqual(summary2['confirmed'], 1)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), before_custody)

    def test_discard_pending_does_not_write_or_enroll_and_new_clip_restarts_buffer(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        r1 = session.process_utterance(_utt('d1', 'Q', NEW))
        self.assertEqual(r1['deferred']['learning']['status'], 'buffered')
        social_before = Path(store.events_path).read_bytes()
        custody_before = Path(custody.ledger_path).read_bytes()
        out = session.discard_pending()
        self.assertTrue(out['ok'])
        self.assertFalse(out['persisted'])
        self.assertEqual(out['discarded_samples'], 1)
        self.assertEqual(Path(store.events_path).read_bytes(), social_before)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), custody_before)
        self.assertEqual(session.status()['pending_samples'], 0)
        self.assertEqual(session.status()['pending_candidates'], 0)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        # previously buffered clip is gone: this single new clip cannot enroll
        r2 = session.process_utterance(_utt('d2', 'Q', NEW))
        self.assertEqual(r2['deferred']['learning']['status'], 'buffered')
        self.assertEqual(r2['deferred']['learning']['samples'], 1)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        # second fresh consistent clip completes a new pair
        r3 = session.process_utterance(_utt('d3', 'Q', NEW))
        self.assertEqual(r3['deferred']['enroll']['status'], 'queued')
        session.flush_pending()
        self.assertEqual(r3['deferred']['enroll']['status'], 'enrolled')
        self.assertEqual(self._async_deferred(session, 'd3')['enroll']['status'], 'enrolled')
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)

    def test_reopen_new_session_loads_persisted_acquaintance_and_confirmed_state(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session1 = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                    session_id='call-1')
        session1.process_utterance(_utt('s1', 'B', NEW))
        r2 = session1.process_utterance(_utt('s2', 'B', NEW))
        self.assertEqual(r2['deferred']['enroll']['status'], 'queued')
        session1.flush_pending()
        # returned snapshots are frozen; read persisted resolution after flush
        lab1 = session1.resolve_speaker('B')
        new_pid = lab1['person_id']
        disp = lab1['text']
        self.assertIsNotNone(new_pid)
        summary = session1.end_session()
        self.assertEqual(summary['acquaintance'], 1)
        self.assertEqual(len(store.events()), len(store.events()))
        persons_before = store.status()['persons_active']
        templates_before = custody.status()['template_count']
        # new session, different temporary cluster id -> persistent acquaintance template recognized
        session2 = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                    session_id='call-2')
        r3 = session2.process_utterance(_utt('s3', 'Z', NEW))
        self.assertTrue(r3['accepted'])
        self.assertEqual(r3['label']['kind'], 'provisional')
        self.assertEqual(r3['label']['person_id'], new_pid)
        self.assertEqual(r3['label']['text'], disp)
        lab = session2.resolve_speaker('Z')
        self.assertEqual(lab['kind'], 'provisional')
        self.assertEqual(lab['person_id'], new_pid)
        self.assertTrue(lab['provisional'])
        self.assertEqual(store.status()['persons_active'], persons_before)
        self.assertEqual(custody.status()['template_count'], templates_before)
        # confirmed voice still resolves and may auto-update in the new session
        r4 = session2.process_utterance(_utt('s4', 'O', OWNER))
        self.assertEqual(r4['label']['kind'], 'matched')
        self.assertEqual(r4['label']['text'], '阿澈')
        self.assertEqual(r4['label']['person_id'], 'p_owner')
        self.assertEqual(r4['deferred']['update'].get('status'), 'queued')
        session2.flush_pending()
        self.assertTrue(r4['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(session2, 's4')['update']['updated'])
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        session2.end_session()

    # ------------------------------------------------------------------ 11 failure isolation / config
    def test_update_failure_does_not_affect_immediate_label(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())

        def boom(*args, **kwargs):
            raise RuntimeError('simulated custody write failure')

        orig = custody.consider_update
        self.addCleanup(setattr, custody, 'consider_update', orig)
        custody.consider_update = boom
        res = session.process_utterance(_utt('f1', 'A', OWNER))
        self.assertTrue(res['accepted'])
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(res['label']['text'], '阿澈')
        self.assertEqual(res['label']['certainty'], 'confirmed')
        self.assertEqual(res['current_label']['kind'], 'matched')
        # the write failure happens later in the worker, never in the label return
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        # the returned snapshot is independent from the worker: even after the
        # worker has already failed the job, the caller's dict stays 'queued'
        # with no worker error folded into it until an explicit flush.
        time.sleep(0.02)
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        self.assertEqual(res['errors'], [])
        self.assertIsNone(res['error'])
        fl = session.flush_pending()
        self.assertTrue(fl['done'])
        # explicit flush reconciles the legacy snapshot with the worker outcome
        outcome = self._async_outcome(session, 'f1')
        self.assertEqual(res['errors'], outcome['errors'])
        self.assertIn('simulated custody write failure', res['error'])
        self.assertFalse(res['deferred']['update']['updated'])
        self.assertIn('simulated custody write failure', res['deferred']['update'].get('error', ''))
        outcome = self._async_outcome(session, 'f1')
        self.assertTrue(outcome['errors'])
        self.assertIn('simulated custody write failure', outcome['error'])
        self.assertIn('simulated custody write failure', ' | '.join(fl['errors']))
        self.assertFalse(outcome['deferred']['update']['updated'])
        self.assertIn('simulated custody write failure', outcome['deferred']['update'].get('error', ''))
        self.assertIn('f1', fl['results'])
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(session.resolve_speaker('A')['kind'], 'matched')
        self.assertEqual(session.resolve_speaker('A')['text'], '阿澈')
        self.assertEqual(custody.status()['template_count'], 1)

    def test_channel_mismatch_and_missing_auto_update_scope_skip_updates(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, vector=OWNER, is_owner=True, channel='phone')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy())
        # M-1: match() filters incompatible channels, so a laptop query never
        # confirms against the phone-only template and never updates it.
        r = session.process_utterance(_utt('ch1', 'A', OWNER, channel='laptop'))
        self.assertEqual(r['label']['kind'], 'unknown')
        self.assertEqual(r['label']['text'], NEUTRAL_TEXT)
        self.assertNotEqual(r['label']['kind'], 'matched')
        self.assertFalse(r['deferred'].get('update', {}).get('updated'))
        self.assertEqual(custody.status()['template_count'], 1)
        # compatible channel matches and updates normally
        r2 = session.process_utterance(_utt('ch2', 'A', OWNER, channel='phone'))
        self.assertEqual(r2['label']['kind'], 'matched')
        self.assertEqual(r2['deferred']['update'].get('status'), 'queued')
        session.flush_pending()
        self.assertTrue(r2['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(session, 'ch2')['update']['updated'])
        self.assertEqual(custody.status()['template_count'], 2)
        # without auto_update in policy scope, matching still works but no update even on same channel
        session2 = self._session(store, custody, enabled=True,
                                    consent_policy=_policy(scope=['enroll']),
                                    session_id='enroll-only')
        r3 = session2.process_utterance(_utt('ch3', 'B', OWNER, channel='phone'))
        self.assertEqual(r3['label']['kind'], 'matched')
        self.assertEqual(r3['label']['text'], '阿澈')
        self.assertEqual(r3['deferred']['update']['reason'], 'auto_update_not_consented')
        self.assertEqual(custody.status()['template_count'], 2)
        kinds = [json.loads(line)['kind'] for line in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()]
        # r3 records a match decision (allowed by notice) but never a template version
        self.assertEqual(kinds.count('template.versioned'), 1)
        self.assertEqual(custody.status()['template_count'], 2)

    # ------------------------------------------------------------------ H-4 / H-5 / M-2 regression
    def test_h4_confirm_merges_provisional_card_migrates_observation_and_is_idempotent(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, relationship='family')
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                session_id='call-h4')
        r1 = session.process_utterance(_utt('h4-1', 'B', NEW))
        self.assertEqual(r1['label']['kind'], 'unknown')
        r2 = session.process_utterance(_utt('h4-2', 'B', NEW, observation='今天声音有点沙哑'))
        self.assertEqual(r2['label']['kind'], 'unknown')
        session.flush_pending()
        lab = session.resolve_speaker('B')
        self.assertEqual(lab['kind'], 'provisional')
        old_pid, old_tid = lab['person_id'], lab['template_id']
        self.assertNotEqual(old_pid, 'p_owner')
        self.assertEqual(store.status()['persons_active'], 2)
        old_person = store.get_person(old_pid)
        self.assertTrue(old_person['provisional'])
        self.assertIn('recent', old_person['current'])
        out = session.confirm_speaker('B', 'p_owner', by='owner', basis='owner_says_ache')
        self.assertTrue(out['ok'])
        self.assertTrue(out['merged_old_person'])
        self.assertEqual(out['old_person_id'], old_pid)
        self.assertEqual(out['old_person_status'], 'merged')
        self.assertIn(old_tid, out['bound_template_ids'])
        snap = store.read_snapshot()
        self.assertEqual(snap['persons'][old_pid]['status'], 'merged')
        self.assertEqual(snap['persons'][old_pid]['merged_into'], 'p_owner')
        self.assertEqual(snap['persons']['p_owner']['status'], 'active')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status(old_pid)['template_count'], 0)
        self.assertEqual(custody.status(old_pid).get('person_status'), 'merged')
        self.assertEqual(custody.status(old_pid).get('merged_into'), 'p_owner')
        self.assertEqual(custody.status('p_owner').get('person_status'), 'active')
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        tpl = custody.get_template(old_tid)
        self.assertEqual(tpl['person_id'], 'p_owner')
        self.assertEqual(tpl['bind_status'], 'confirmed')
        self.assertEqual(tpl['bind'], 'owner_confirm')
        target = store.get_person('p_owner')
        self.assertEqual(target['current']['recent']['value'], '今天声音有点沙哑')
        self.assertEqual(target['current']['recent']['layer'], 'learned')
        self.assertEqual(target['current']['recent']['subject_id'], old_pid)
        match = custody.match(NEW, thresholds={'threshold': 0.8, 'margin_threshold': 0.05})
        self.assertEqual(match['decision'], 'confirmed')
        self.assertEqual(match['person_id'], 'p_owner')
        self.assertEqual(session.resolve_speaker('B')['kind'], 'matched')
        self.assertEqual(session.resolve_speaker('B')['text'], '阿澈')
        # L-1: repeat confirm is strictly idempotent.  The second and third
        # calls must not add any store event or custody ledger line, and the
        # template keeps the same consent_id/bind_status binding.
        self.assertFalse(out.get('idempotent'))
        self.assertFalse(out.get('already_confirmed'))
        self.assertEqual(tpl['consent_id'], custody.get_template(old_tid)['consent_id'])
        tpl_before = copy.deepcopy(custody.get_template(old_tid))
        events_before = store.events()
        events_count_before = len(events_before)
        claims_before = len([e for e in events_before if e['kind'] == 'claim.recorded'])
        vp_lines_before = Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()
        vp_bytes_before = Path(custody.ledger_path).read_bytes()
        again = session.confirm_speaker('B', 'p_owner', by='owner')
        self.assertTrue(again['ok'])
        self.assertTrue(again['idempotent'])
        self.assertTrue(again['already_confirmed'])
        self.assertFalse(again['merged_old_person'])
        self.assertEqual(again['errors'], [])
        self.assertEqual(again['warnings'], [])
        self.assertEqual(again['bound'], [])
        self.assertEqual(len(store.events()), events_count_before)
        self.assertEqual(store.events(), events_before)
        self.assertEqual(len([e for e in store.events() if e['kind'] == 'claim.recorded']), claims_before)
        self.assertEqual(Path(custody.ledger_path).read_text(encoding='utf-8').splitlines(), vp_lines_before)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), vp_bytes_before)
        tpl_again = custody.get_template(old_tid)
        self.assertEqual(tpl_again, tpl_before)
        self.assertEqual(tpl_again['consent_id'], tpl_before['consent_id'])
        self.assertEqual(tpl_again['bind_status'], tpl_before['bind_status'])
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(store.read_snapshot()['persons'][old_pid]['status'], 'merged')
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        self.assertIn('阿澈', again['label']['text'])
        # third confirm: still no ledger/store growth; stable idempotent result
        events_before_third = store.events()
        vp_lines_before_third = Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()
        vp_bytes_before_third = Path(custody.ledger_path).read_bytes()
        third = session.confirm_speaker('B', 'p_owner', by='owner')
        self.assertTrue(third['ok'])
        self.assertTrue(third['idempotent'])
        self.assertTrue(third['already_confirmed'])
        self.assertFalse(third['merged_old_person'])
        self.assertEqual(len(store.events()), len(events_before_third))
        self.assertEqual(store.events(), events_before_third)
        self.assertEqual(len(Path(custody.ledger_path).read_text(encoding='utf-8').splitlines()),
                         len(vp_lines_before_third))
        self.assertEqual(Path(custody.ledger_path).read_bytes(), vp_bytes_before_third)
        self.assertEqual(custody.get_template(old_tid), tpl_before)
        self.assertEqual(custody.get_template(old_tid)['consent_id'], tpl_before['consent_id'])
        self.assertEqual(custody.get_template(old_tid)['bind_status'], tpl_before['bind_status'])
        self.assertEqual(third['bound_template_ids'], again['bound_template_ids'])
        self.assertEqual(third['template_id'], again['template_id'])
        self.assertEqual(third['label'], again['label'])
        self.assertEqual(third['text'], again['text'])
        self.assertEqual(third['old_person_id'], None)
        self.assertEqual(third['old_person_status'], None)
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(store.read_snapshot()['persons'][old_pid]['status'], 'merged')
        self.assertEqual(store.read_snapshot()['persons'][old_pid]['merged_into'], 'p_owner')
        self.assertIn('阿澈', third['label']['text'])

    def test_h5_room_notice_consent_bound_to_session_not_reused_across_calls_or_people(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER, is_owner=True)
        _calibrate(custody)
        s1 = self._session(store, custody, enabled=True,
                           consent_policy=_policy(notice_ref='notice-A'), session_id='call-1')
        r1 = s1.process_utterance(_utt('c1', 'A', OWNER))
        self.assertEqual(r1['label']['kind'], 'matched')
        self.assertEqual(r1['deferred']['update'].get('status'), 'queued')
        s1.flush_pending()
        self.assertTrue(r1['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(s1, 'c1')['update']['updated'])
        global1 = [c for c in _consents(custody) if c.get('person_id') is None]
        self.assertEqual(len(global1), 1)
        c1 = global1[0]
        self.assertEqual(c1['session_id'], 'call-1')
        self.assertEqual(c1['notice_ref'], 'notice-A')
        self.assertEqual(c1['scope'], ['enroll'])
        self.assertEqual(c1['status'], 'no_objection')
        # second call with the same notice_ref gets a distinct session-bound consent
        s2 = self._session(store, custody, enabled=True,
                           consent_policy=_policy(notice_ref='notice-A'), session_id='call-2')
        r2 = s2.process_utterance(_utt('c2', 'A', OWNER))
        self.assertEqual(r2['label']['kind'], 'matched')
        s2.flush_pending()
        self.assertTrue(r2['deferred']['update']['updated'])
        self.assertTrue(self._async_deferred(s2, 'c2')['update']['updated'])
        global2 = [c for c in _consents(custody) if c.get('person_id') is None]
        self.assertEqual(len(global2), 2)
        by_session = {c['session_id']: c for c in global2}
        self.assertEqual(set(by_session), {'call-1', 'call-2'})
        self.assertNotEqual(by_session['call-1']['id'], by_session['call-2']['id'])
        c2 = by_session['call-2']
        # old call-1 global consent cannot be replayed to enroll into call-2
        with self.assertRaises(ConsentError):
            custody.enroll('p_replayed', NEW, consent_id=c1['id'], session_id='call-2',
                           writer='self', status='acquaintance', bind='self_initial')
        self.assertEqual(store.get_person('p_replayed') if 'p_replayed' in store.read_snapshot()['persons'] else None, None)
        self.assertEqual(custody.status()['template_count'], 3)  # owner v1, v2, v3 (one per call update)
        # new voice in call-2: builds one acquaintance card with its own person-level consent
        s2.process_utterance(_utt('n1', 'B', NEW))
        rnew = s2.process_utterance(_utt('n2', 'B', NEW))
        self.assertEqual(rnew['deferred']['enroll'].get('status'), 'queued')
        s2.flush_pending()
        self.assertEqual(rnew['deferred']['enroll']['status'], 'enrolled')
        self.assertEqual(self._async_deferred(s2, 'n2')['enroll']['status'], 'enrolled')
        lab = s2.resolve_speaker('B')
        self.assertEqual(lab['kind'], 'provisional')
        new_pid = lab['person_id']
        tpl = custody.get_template(lab['template_id'])
        self.assertEqual(tpl['person_id'], new_pid)
        self.assertNotIn(tpl['consent_id'], {c1['id'], c2['id']})
        person_cons = [c for c in _consents(custody) if c.get('id') == tpl['consent_id']][0]
        self.assertEqual(person_cons['person_id'], new_pid)
        self.assertEqual(person_cons['session_id'], 'call-2')
        self.assertEqual(person_cons['notice_ref'], 'notice-A')
        self.assertEqual(person_cons['scope'], ['enroll'])
        self.assertEqual(person_cons['method'], 'room_notice')
        self.assertEqual(person_cons['status'], 'no_objection')
        # a global refusal withdraws this notice; the session no longer persists anything
        custody.record_consent(None, status='denied', method='room_notice', scope=('enroll',),
                               notice_ref='notice-A')
        store_before = Path(store.events_path).read_bytes()
        cust_before = Path(custody.ledger_path).read_bytes()
        persons_before = store.status()['persons_active']
        templates_before = custody.status()['template_count']
        denied = s2.process_utterance(_utt('deny-1', 'D', NEW2))
        self.assertFalse(denied['accepted'])
        self.assertEqual(denied['reason'], 'consent_denied')
        self.assertEqual(denied['label']['text'], NEUTRAL_TEXT)
        denied2 = s2.process_utterance(_utt('deny-2', 'D', NEW2))
        self.assertFalse(denied2['accepted'])
        self.assertEqual(denied2['reason'], 'consent_denied')
        self.assertEqual(Path(store.events_path).read_bytes(), store_before)
        self.assertEqual(Path(custody.ledger_path).read_bytes(), cust_before)
        self.assertEqual(store.status()['persons_active'], persons_before)
        self.assertEqual(custody.status()['template_count'], templates_before)
        # old global consent stays blocked by the later global refusal
        with self.assertRaises(ConsentError):
            custody.enroll('p_after_deny', NEW2, consent_id=c1['id'], session_id='call-1',
                           writer='self', status='acquaintance', bind='self_initial')
        # a new call under the refused notice cannot persist either
        temp_before = Path(custody.ledger_path).read_bytes()
        s3 = self._session(store, custody, enabled=True,
                           consent_policy=_policy(notice_ref='notice-A'), session_id='call-3')
        r3 = s3.process_utterance(_utt('after-deny', 'A', OWNER))
        self.assertFalse(r3['accepted'])
        self.assertEqual(r3['reason'], 'consent_denied')
        self.assertEqual(Path(custody.ledger_path).read_bytes(), temp_before)
        # explicit policy-level refusal also fails closed with zero writes
        bad_policy = _policy(notice_ref='notice-fresh-denied')
        bad_policy['status'] = 'denied'
        s4 = self._session(store, custody, enabled=True, consent_policy=bad_policy,
                           session_id='call-4')
        self.assertFalse(s4.effective_enabled)
        r4 = s4.process_utterance(_utt('policy-deny', 'A', OWNER))
        self.assertFalse(r4['accepted'])
        self.assertEqual(r4['reason'], 'consent_denied')
        self.assertEqual(Path(custody.ledger_path).read_bytes(), temp_before)

    def test_h5_same_call_multiple_new_voices_each_get_own_consent_and_card_without_duplicates(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER, is_owner=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True,
                                consent_policy=_policy(notice_ref='notice-multi'),
                                session_id='call-multi')
        for i in range(2):
            session.process_utterance(_utt('m%d' % i, 'M', NEW))
        session.flush_pending()
        lab_m = session.resolve_speaker('M')
        self.assertEqual(lab_m['kind'], 'provisional')
        for i in range(2):
            session.process_utterance(_utt('q%d' % i, 'Q', NEW2))
        session.flush_pending()
        lab_q = session.resolve_speaker('Q')
        self.assertEqual(lab_q['kind'], 'provisional')
        self.assertNotEqual(lab_m['person_id'], lab_q['person_id'])
        self.assertEqual(store.status()['persons_active'], 3)  # owner + 2 acquaintance
        self.assertEqual(custody.status()['template_count'], 3)
        tpl_m = custody.get_template(lab_m['template_id'])
        tpl_q = custody.get_template(lab_q['template_id'])
        self.assertEqual(tpl_m['person_id'], lab_m['person_id'])
        self.assertEqual(tpl_q['person_id'], lab_q['person_id'])
        self.assertNotEqual(tpl_m['consent_id'], tpl_q['consent_id'])
        cons_by_id = {c['id']: c for c in _consents(custody)}
        for pid, tpl in ((lab_m['person_id'], tpl_m), (lab_q['person_id'], tpl_q)):
            pc = cons_by_id[tpl['consent_id']]
            self.assertEqual(pc['person_id'], pid)
            self.assertEqual(pc['session_id'], 'call-multi')
            self.assertEqual(pc['notice_ref'], 'notice-multi')
            self.assertEqual(pc['scope'], ['enroll'])
            self.assertEqual(pc['method'], 'room_notice')
        global_cons = [c for c in cons_by_id.values() if c.get('person_id') is None]
        self.assertEqual(len(global_cons), 1)
        self.assertEqual(global_cons[0]['session_id'], 'call-multi')
        # the same call repeated on each cluster never creates duplicate cards
        for i in range(2):
            session.process_utterance(_utt('m-repeat-%d' % i, 'M', NEW))
            session.process_utterance(_utt('q-repeat-%d' % i, 'Q', NEW2))
        session.flush_pending()
        self.assertEqual(store.status()['persons_active'], 3)
        self.assertEqual(custody.status()['template_count'], 3)
        # a second call recognizes the same acquaintances, no new people/templates
        s2 = self._session(store, custody, enabled=True,
                           consent_policy=_policy(notice_ref='notice-multi'),
                           session_id='call-multi-2')
        r = s2.process_utterance(_utt('m-next', 'X', NEW))
        self.assertEqual(r['label']['kind'], 'provisional')
        self.assertEqual(r['label']['person_id'], lab_m['person_id'])
        r2 = s2.process_utterance(_utt('q-next', 'Y', NEW2))
        self.assertEqual(r2['label']['kind'], 'provisional')
        self.assertEqual(r2['label']['person_id'], lab_q['person_id'])
        s2.flush_pending()
        self.assertEqual(store.status()['persons_active'], 3)
        self.assertEqual(custody.status()['template_count'], 3)

    def test_h5_confirmed_match_requires_person_level_auto_update_consent(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, auto_update_consent=False)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True,
                                consent_policy=_policy(scope=['enroll', 'auto_update']),
                                session_id='call-consent')
        res = session.process_utterance(_utt('noau-1', 'A', OWNER))
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(res['label']['text'], '阿澈')
        self.assertEqual(res['label']['certainty'], 'confirmed')
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        session.flush_pending()
        done = self._async_deferred(session, 'noau-1')
        self.assertFalse(done['update']['accepted'])
        self.assertFalse(done['update']['updated'])
        self.assertEqual(done['update']['reason'], 'no_auto_update_consent')
        self.assertEqual(res['errors'], [])
        self.assertEqual(self._async_outcome(session, 'noau-1')['errors'], [])
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertFalse(custody.status('p_owner')['auto_update_allowed'])
        kinds = [json.loads(x)['kind'] for x in Path(custody.ledger_path).read_text(encoding='utf-8').splitlines() if x.strip()]
        self.assertNotIn('template.versioned', kinds)
        # global notice consent (scope enroll) never supplies person-level auto_update
        global_cons = [c for c in _consents(custody) if c.get('person_id') is None]
        self.assertTrue(global_cons)
        self.assertTrue(all(c['scope'] == ['enroll'] for c in global_cons))
        # explicitly grant the person's own auto_update consent -> updates resume
        custody.record_consent('p_owner', status='granted', scope=('enroll', 'auto_update'),
                               method='explicit_in_call', evidence=[{'type': 'owner_statement', 'ref': 'owner_grant'}])
        res2 = session.process_utterance(_utt('noau-2', 'B', OWNER))
        self.assertEqual(res2['label']['kind'], 'matched')
        self.assertEqual(res2['deferred']['update'].get('status'), 'queued')
        session.flush_pending()
        done2 = self._async_deferred(session, 'noau-2')
        self.assertTrue(done2['update']['accepted'])
        self.assertTrue(done2['update']['updated'])
        self.assertEqual(custody.status()['template_count'], 2)
        self.assertEqual(custody.get_template(done2['update']['template_id'])['version'], 2)
        self.assertTrue(custody.status('p_owner')['auto_update_allowed'])

    def test_h5_confirm_records_person_level_enroll_consent_when_target_has_none(self):
        root, store, custody = self.new_env()
        _calibrate(custody)
        store.create_person(writer='owner', display_name='小澈', person_id='p_target',
                            provisional=False, is_owner=False, basis='owner_setup')
        store.set_address(addressee='p_target', speaker='self', context='default',
                          direct='小澈', intro='这是小澈', formal=True, layer='confirmed',
                          writer='owner', basis='owner_explicit')
        self.assertEqual(custody.status('p_target')['consent_count'], 0)
        session = self._session(store, custody, enabled=True,
                                consent_policy=_policy(scope=['enroll']), session_id='call-target')
        session.process_utterance(_utt('t1', 'B', NEW))
        r2 = session.process_utterance(_utt('t2', 'B', NEW, observation='说话轻轻的'))
        session.flush_pending()
        lab = session.resolve_speaker('B')
        self.assertEqual(lab['kind'], 'provisional')
        old_pid, tid = lab['person_id'], lab['template_id']
        out = session.confirm_speaker('B', 'p_target', by='owner', basis='owner_confirmed')
        self.assertTrue(out['ok'])
        self.assertTrue(out['merged_old_person'])
        self.assertEqual(out['label']['kind'], 'matched')
        self.assertEqual(out['label']['is_owner'], False)
        self.assertEqual(out['label']['text'], '小澈')
        pc = [c for c in _consents(custody) if c.get('person_id') == 'p_target'][0]
        self.assertEqual(pc['scope'], ['enroll'])
        self.assertEqual(pc['status'], 'granted')
        self.assertEqual(pc['method'], 'owner_confirmed_in_call')
        self.assertEqual(pc['session_id'], 'call-target')
        self.assertEqual(custody.get_template(tid)['person_id'], 'p_target')
        self.assertEqual(custody.get_template(tid)['consent_id'], pc['id'])
        self.assertFalse(custody.status('p_target')['auto_update_consent'])
        self.assertEqual(custody.status('p_target')['template_count'], 1)
        self.assertEqual(custody.status(old_pid)['template_count'], 0)
        self.assertEqual(custody.status(old_pid).get('person_status'), 'merged')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(store.read_snapshot()['persons'][old_pid]['status'], 'merged')
        self.assertEqual(store.get_person('p_target')['current']['recent']['value'], '说话轻轻的')

    def test_h5_opt_out_participant_and_cluster_never_enroll_even_after_multiple_clips(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER, is_owner=True)
        _calibrate(custody)
        policy = _policy(opt_out=['p_refused', 'Z'], notice_ref='notice-optout')
        session = self._session(store, custody, enabled=True, consent_policy=policy,
                                session_id='call-optout')
        # cluster opt-out: repeated clipped audio is never buffered/enrolled
        for i in range(3):
            r = session.process_utterance(_utt('z%d' % i, 'Z', NEW))
            self.assertFalse(r['accepted'])
            self.assertEqual(r['reason'], 'opted_out')
        # participant opt-out on any cluster: never buffered/enrolled
        for i in range(3):
            r = session.process_utterance(_utt('p%d' % i, 'A', NEW, participant_id='p_refused'))
            self.assertFalse(r['accepted'])
            self.assertEqual(r['reason'], 'opted_out')
        # first clip buffered on K, then the participant refuses: pending buffer is discarded
        session.process_utterance(_utt('k1', 'K', NEW2))
        r_refuse = session.process_utterance(_utt('k2', 'K', NEW2, participant_id='p_refused'))
        self.assertFalse(r_refuse['accepted'])
        self.assertEqual(r_refuse['reason'], 'opted_out')
        # even later clips from the refused participant on a fresh cluster never enroll
        session.process_utterance(_utt('n1', 'N', NEW, participant_id='p_refused'))
        session.process_utterance(_utt('n2', 'N', NEW, participant_id='p_refused'))
        session.flush_pending()
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        self.assertFalse(any(e['kind'] == 'person.created' and e['payload'].get('provisional')
                             for e in store.events()))
        self.assertEqual(session.resolve_speaker('Z')['kind'], 'unknown')
        self.assertEqual(session.resolve_speaker('A')['kind'], 'unknown')
        self.assertEqual(session.resolve_speaker('N')['kind'], 'unknown')

    def test_m2_slow_update_does_not_block_immediate_label(self):
        root, store, custody = self.new_env()
        old_tpl, _ = _setup_person(store, custody, person_id='p_owner', name='阿澈',
                                   vector=OWNER, is_owner=True, auto_update_consent=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                session_id='call-slow-update')
        original = custody.consider_update
        self.addCleanup(setattr, custody, 'consider_update', original)

        def slow_consider_update(*args, **kwargs):
            time.sleep(0.3)
            return original(*args, **kwargs)

        custody.consider_update = slow_consider_update
        t0 = time.monotonic()
        res = session.process_utterance(_utt('slow-1', 'A', OWNER))
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 0.15, 'immediate label waited %.3fs for persistence' % elapsed)
        self.assertEqual(res['label']['kind'], 'matched')
        self.assertEqual(res['label']['text'], '阿澈')
        self.assertEqual(res['label']['certainty'], 'confirmed')
        self.assertEqual(res['deferred']['update'].get('status'), 'queued')
        self.assertFalse(res['deferred']['update'].get('updated'))
        self.assertEqual(custody.status()['template_count'], 1)
        fl = session.flush_pending(timeout=5.0)
        self.assertTrue(fl['done'])
        self.assertGreaterEqual(fl['flushed'], 1)
        self.assertTrue(res['deferred']['update']['updated'])
        done = self._async_deferred(session, 'slow-1')
        self.assertTrue(done['update']['accepted'])
        self.assertTrue(done['update']['updated'])
        self.assertNotEqual(done['update']['template_id'], old_tpl['id'])
        self.assertEqual(custody.status('p_owner')['template_count'], 2)
        self.assertEqual(custody.get_template(done['update']['template_id'])['version'], 2)
        self.assertTrue(session._worker_thread is not None and session._worker_thread.daemon)
        session.end_session()
        self.assertTrue(session._worker_thread is None or not session._worker_thread.is_alive())

    def test_m2_slow_enroll_does_not_block_immediate_label_and_close_joins_worker(self):
        root, store, custody = self.new_env()
        _setup_person(store, custody, person_id='p_owner', name='阿澈', vector=OWNER,
                      is_owner=True, auto_update_consent=True)
        _calibrate(custody)
        session = self._session(store, custody, enabled=True, consent_policy=_policy(),
                                session_id='call-slow-enroll')
        original = custody.enroll
        self.addCleanup(setattr, custody, 'enroll', original)

        def slow_enroll(*args, **kwargs):
            time.sleep(0.3)
            return original(*args, **kwargs)

        custody.enroll = slow_enroll
        r1 = session.process_utterance(_utt('se-1', 'B', NEW))
        self.assertEqual(r1['deferred']['learning']['status'], 'buffered')
        t0 = time.monotonic()
        r2 = session.process_utterance(_utt('se-2', 'B', NEW))
        elapsed = time.monotonic() - t0
        self.assertLess(elapsed, 0.15, 'immediate label waited %.3fs for enrollment' % elapsed)
        self.assertEqual(r2['label']['kind'], 'unknown')
        self.assertEqual(r2['label']['text'], NEUTRAL_TEXT)
        self.assertEqual(r2['deferred']['enroll'].get('status'), 'queued')
        self.assertEqual(store.status()['persons_active'], 1)
        self.assertEqual(custody.status()['template_count'], 1)
        fl = session.flush_pending(timeout=5.0)
        self.assertTrue(fl['done'])
        self.assertEqual(r2['deferred']['enroll']['status'], 'enrolled')
        self.assertEqual(self._async_deferred(session, 'se-2')['enroll']['status'], 'enrolled')
        self.assertEqual(store.status()['persons_active'], 2)
        self.assertEqual(custody.status()['template_count'], 2)
        self.assertEqual(session.resolve_speaker('B')['kind'], 'provisional')
        thread = session._worker_thread
        self.assertIsNotNone(thread)
        self.assertTrue(thread.daemon)
        closed = session.close(timeout=5.0)
        self.assertTrue(closed['closed'])
        self.assertFalse(thread.is_alive())
        self.assertIsNone(session._worker_thread)

    def test_policy_normalization_aliases_and_errors(self):
        p = normalize_consent_policy({
            'room_notice': {'method': 'room_notice', 'notice_ref': 'ref-1',
                            'notice_version': 'v2', 'scope': 'enroll,auto_update'},
            'opt_out': {'participants': ['p1'], 'clusters': ['A']},
            'participants': [{'id': 'p2', 'opted_out': True}, {'id': 'p3'}],
        })
        self.assertEqual(p['notice_ref'], 'ref-1')
        self.assertEqual(p['notice_version'], 'v2')
        self.assertEqual(sorted(p['scope']), ['auto_update', 'enroll'])
        self.assertIn('p1', p['opt_out_participants'])
        self.assertIn('p2', p['opt_out_participants'])
        self.assertNotIn('p3', p['opt_out_participants'])
        self.assertIn('A', p['opt_out_clusters'])
        for bad in (None, 'room_notice', {'notice_ref': 'x'}, {'scope': ['enroll']},
                    {'notice_ref': 'x', 'scope': ['bogus']}):
            with self.assertRaises(ConsentPolicyError):
                normalize_consent_policy(bad)
        # notice_version alone is accepted as traceable versioned notice
        p2 = normalize_consent_policy({'notice_version': 'v9', 'scope': ['enroll']})
        self.assertEqual(p2['notice_ref'], 'notice_version:v9')


def math_sqrt(x):
    return float(np.sqrt(x))


if __name__ == '__main__':
    unittest.main()
