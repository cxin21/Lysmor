# -*- coding: utf-8 -*-
"""Tests for consent-gated voiceprint custody (social.voiceprints).

All tests use synthetic L2-normalised vectors and temporary data roots;
they never touch the real repository data/ directory.
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
LK = ROOT / 'runtime' / 'fish_runtime' / 'lifekernel'
if str(LK) not in sys.path:
    sys.path.insert(0, str(LK))

try:
    from social import voiceprints as vpmod  # type: ignore
except Exception:
    spec = importlib.util.spec_from_file_location('social_voiceprints_under_test', LK / 'social' / 'voiceprints.py')
    vpmod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = vpmod
    spec.loader.exec_module(vpmod)

VoiceprintCustody = vpmod.VoiceprintCustody
ConsentError = vpmod.ConsentError
AuthorityError = vpmod.AuthorityError
ValidationError = vpmod.ValidationError
NotFoundError = vpmod.NotFoundError
CustodyError = vpmod.CustodyError

MODEL = 'wespeaker_resnet34'


def _now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace('+00:00', 'Z')


def vec(*coords):
    arr = np.asarray(coords, dtype=np.float64)
    return (arr / np.linalg.norm(arr)).astype(np.float32)


def basis(dim, index, noise_index=None, noise=0.0):
    arr = np.zeros(dim, dtype=np.float64)
    arr[index] = 1.0
    if noise_index is not None:
        arr[noise_index] = noise
    return (arr / np.linalg.norm(arr)).astype(np.float32)


def walk_json_keys(value):
    if isinstance(value, dict):
        for k, v in value.items():
            yield str(k)
            yield from walk_json_keys(v)
    elif isinstance(value, (list, tuple)):
        for item in value:
            yield from walk_json_keys(item)


FORBIDDEN_KEYS = {'embedding', 'embeddings', 'vector', 'vectors', 'raw_audio', 'audio', 'npy', 'template_bytes'}


class FakeLedgerStore:
    def __init__(self):
        self._events = []
        self._next_seq = 1
        self.snapshot = {'schema_version': 1, 'revision': 0, 'persons': {}}

    def add(self, kind, payload, *, writer='owner', evidence=None, event_id=None, seq=None):
        if seq is None:
            seq = self._next_seq
        self._next_seq = max(self._next_seq, seq + 1)
        ev = {
            'id': event_id or ('evt_%04d' % seq),
            'seq': seq,
            'recorded_at': _now(),
            'kind': kind,
            'writer': writer,
            'basis': 'test',
            'confidence': 1.0,
            'evidence': evidence or [],
            'payload': copy.deepcopy(payload),
        }
        self._events.append(ev)
        self.snapshot['revision'] = len(self._events)
        return ev

    def events(self, **kwargs):
        return [copy.deepcopy(e) for e in self._events]

    def read_snapshot(self):
        return copy.deepcopy(self.snapshot)


class VoiceprintCustodyTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='lysmor_vp_test_')
        self.root = self._tmp.name
        self.vp = VoiceprintCustody(self.root)

    def tearDown(self):
        self._tmp.cleanup()

    # helpers
    def _consent(self, pid, **kwargs):
        return self.vp.record_consent(pid, **kwargs)

    def _enroll(self, pid, embedding, **kwargs):
        consent = kwargs.pop('consent', None)
        if consent is None:
            consent = self._consent(pid)
        kwargs.setdefault('consent_id', consent['consent_id'] if isinstance(consent, dict) else consent)
        return self.vp.enroll(pid, embedding, **kwargs)

    def _thresholds(self, threshold=0.75, margin=0.15):
        return {'threshold': threshold, 'margin_threshold': margin}

    def _calibrate_file(self, threshold=0.75, margin_threshold=0.15, model=MODEL, version=''):
        d = 4
        samples = []
        for i in range(3):
            base = basis(d, i)
            samples.append(('p%d' % i, base))
            samples.append(('p%d' % i, basis(d, i, (i + 1) % d, 0.12)))
            samples.append(('p%d' % i, basis(d, i, (i + 2) % d, 0.10)))
        res = self.vp.calibrate(samples, model=model, model_version=version,
                                threshold=threshold, margin_threshold=margin_threshold,
                                provenance='synthetic_unittest_fixture')
        return res

    def _npy_files(self):
        td = Path(self.vp.templates_dir)
        if not td.exists():
            return []
        return sorted(p for p in td.iterdir() if p.suffix == '.npy')

    def _ledger_events(self):
        path = Path(self.vp.ledger_path)
        if not path.exists():
            return []
        return [json.loads(line) for line in path.read_text(encoding='utf-8').splitlines() if line.strip()]

    # 1. consent gates
    def test_enroll_without_consent_refused_and_no_vector_lands(self):
        base = vec(1, 0, 0, 0)
        with self.assertRaises(ConsentError):
            self.vp.enroll('p1', base)
        self.assertEqual(self._npy_files(), [])
        self.assertFalse(Path(self.vp.calibration_path).exists())
        # generic consent for another person cannot authorize p1
        other = self._consent('p2')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p1', base, consent_id=other['consent_id'])
        self.assertEqual(self._npy_files(), [])
        # explicit denial does not authorize
        denied = self._consent('p1', status='denied', scope=())
        with self.assertRaises(ConsentError):
            self.vp.enroll('p1', base, consent_id=denied['consent_id'])
        self.assertEqual(self._npy_files(), [])
        # A notice method never bypasses the explicit enroll scope.
        notice = self._consent('p3', status='no_objection', scope=(), method='in_call_notice',
                               notice_ref='call#1', subject_label='table 3')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p3', base, consent_id=notice['consent_id'])
        self.assertEqual(self._npy_files(), [])
        notice2 = self._consent('p4', scope=(), method='in_call_notice')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p4', base, consent_id=notice2['consent_id'])
        self.assertEqual(self._npy_files(), [])
        # A person-level notice consent that includes the enroll scope qualifies.
        notice_ok = self._consent('p5', status='no_objection', scope=('enroll',),
                                  method='in_call_notice', notice_ref='call#2')
        tpl = self.vp.enroll('p5', base, consent_id=notice_ok['consent_id'])
        self.assertEqual(tpl['status'], 'confirmed')
        self.assertEqual(len(self._npy_files()), 1)

    def test_enroll_persists_float32_normalised_vector_only_and_validates(self):
        consent = self._consent('p1')
        raw = np.asarray([3.0, 4.0, 0.0, 0.0], dtype=np.float64)
        tpl = self.vp.enroll('p1', raw, consent_id=consent['consent_id'], channel='phone', quality=0.9)
        self.assertEqual(tpl['status'], 'confirmed')
        self.assertEqual(tpl['bind'], 'owner_confirm')
        self.assertEqual(tpl['person_id'], 'p1')
        self.assertEqual(tpl['version'], 1)
        files = self._npy_files()
        self.assertEqual(len(files), 1)
        self.assertEqual(files[0].name, tpl['id'] + '.npy')
        arr = np.load(files[0], allow_pickle=False)
        self.assertEqual(arr.dtype, np.float32)
        self.assertEqual(arr.shape, (4,))
        self.assertAlmostEqual(float(np.linalg.norm(arr)), 1.0, places=6)
        self.assertTrue(np.allclose(arr, np.asarray([0.6, 0.8, 0.0, 0.0], dtype=np.float32), atol=1e-6))
        # No raw audio or unexpected file types are written.
        all_files = [p for p in Path(self.vp.dir).rglob('*') if p.is_file()]
        self.assertTrue(all(p.suffix in ('.npy', '.jsonl', '.json') or p.name == '.lock' for p in all_files))
        # Validation
        for bad in ([], [0, 0, 0], [float('nan'), 1.0], 'not-a-vector', [1, 'x']):
            with self.assertRaises(ValidationError):
                self.vp.enroll('p1', bad, consent_id=consent['consent_id'])
        with self.assertRaises(ValidationError):
            self.vp.enroll('p1', raw, consent_id=consent['consent_id'], quality=1.5)

    def test_authority_matrix_and_self_initial_acquaintance(self):
        base = vec(1, 0, 0, 0)
        consent = self._consent('p_self')
        # self can only create acquaintance/pending self_initial bindings
        with self.assertRaises(AuthorityError):
            self.vp.enroll('p_self', base, consent_id=consent['consent_id'], writer='self', status='confirmed', bind='owner_confirm')
        with self.assertRaises(AuthorityError):
            self.vp.enroll('p_self', base, consent_id=consent['consent_id'], writer='self', status='confirmed', bind='self_initial')
        with self.assertRaises(AuthorityError):
            self.vp.enroll('p_self', base, consent_id=consent['consent_id'], writer='agent')
        acq = self.vp.enroll('p_self', base, consent_id=consent['consent_id'], writer='self', bind='self_initial')
        self.assertEqual(acq['status'], 'acquaintance')
        self.assertEqual(acq['bind'], 'self_initial')
        # authority gates on other mutations
        with self.assertRaises(AuthorityError):
            self.vp.revoke_consent(consent['consent_id'], by='self')
        with self.assertRaises(AuthorityError):
            self.vp.bind(acq['id'], 'p_self', by='self')
        with self.assertRaises(AuthorityError):
            self.vp.reject(acq['id'], 'p_self', by='self')
        with self.assertRaises(AuthorityError):
            self.vp.unbind(person_id='p_self', by='self')
        with self.assertRaises(AuthorityError):
            self.vp.delete_person_voiceprints('p_self', by='self')
        with self.assertRaises(AuthorityError):
            self.vp.rollback(acq['id'], by='self')
        # acquaintance is recognised as acquaintance, not confirmed
        m = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(m['decision'], 'acquaintance')
        self.assertEqual(m['person_id'], 'p_self')
        self.assertEqual(m['template_id'], acq['id'])
        # auto-update refuses non-confirmed binding
        upd = self.vp.consider_update(acq['id'], base, quality=0.95, thresholds=self._thresholds())
        self.assertFalse(upd['accepted'])
        self.assertEqual(upd['reason'], 'binding_not_confirmed')
        # owner promotion to confirmed
        bound = self.vp.bind(acq['id'], 'p_self', by='owner', basis='owner confirmed identity')
        self.assertEqual(bound['status'], 'confirmed')
        m2 = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(m2['decision'], 'confirmed')

    # 2. revocation
    def test_revoked_consent_excludes_template_and_disables_auto_learning(self):
        base = vec(1, 0, 0, 0)
        consent = self._consent('p1')
        tpl = self.vp.enroll('p1', base, consent_id=consent['consent_id'])
        before = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(before['decision'], 'confirmed')
        st = self.vp.status('p1')
        self.assertTrue(st['auto_learn_allowed'])
        self.assertTrue(st['auto_update_consent'])
        revoked = self.vp.revoke_consent(consent['consent_id'])
        self.assertTrue(revoked['revoked'])
        self.assertEqual(revoked['status'], 'revoked')
        after = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(after['decision'], 'unknown')
        self.assertIsNone(after['person_id'])
        self.assertEqual(after['candidates'], [])
        st2 = self.vp.status('p1')
        self.assertFalse(st2['auto_learn_allowed'])
        self.assertFalse(st2['auto_update_consent'])
        self.assertEqual(st2['consent_status'], 'revoked')
        upd = self.vp.consider_update(tpl['id'], base, quality=0.95, thresholds=self._thresholds())
        self.assertFalse(upd['accepted'])
        self.assertEqual(upd['reason'], 'no_auto_update_consent')
        self.assertEqual(len(self._npy_files()), 1)

    # 3. model/version isolation
    def test_model_and_version_are_strictly_isolated(self):
        v1 = vec(1, 0, 0, 0)
        consent = self._consent('p1')
        tpl = self.vp.enroll('p1', v1, consent_id=consent['consent_id'], model='m_a', model_version='v1')
        # missing/empty version are equivalent
        tpl_empty = self.vp.enroll('p2', vec(0, 1, 0, 0), consent_id=self._consent('p2')['consent_id'],
                                   model='m_b', model_version=None)
        self.assertEqual(tpl_empty['model_version'], '')
        m_empty = self.vp.match(vec(0, 1, 0, 0), model='m_b', model_version=None, thresholds=self._thresholds())
        self.assertEqual(m_empty['decision'], 'confirmed')
        self.assertEqual(m_empty['template_id'], tpl_empty['id'])
        # same query against original version works
        ok = self.vp.match(v1, model='m_a', model_version='v1', thresholds=self._thresholds())
        self.assertEqual(ok['decision'], 'confirmed')
        self.assertEqual(ok['template_id'], tpl['id'])
        # wrong version and wrong model never compare
        for kwargs in (
            {'model': 'm_a', 'model_version': 'v2'},
            {'model': 'm_a', 'model_version': ''},
            {'model': 'm_b', 'model_version': 'v1'},
        ):
            res = self.vp.match(v1, thresholds=self._thresholds(), **kwargs)
            self.assertEqual(res['decision'], 'unknown')
            self.assertEqual(res['candidates'], [])
            self.assertIsNone(res['person_id'])
        # even without calibration the wrong model yields no candidates
        res_u = self.vp.match(v1, model='m_a', model_version='v2')
        self.assertEqual(res_u['decision'], 'uncalibrated')
        self.assertEqual(res_u['candidates'], [])
        # update refuses a model/version mismatch from its template
        upd_bad_v = self.vp.consider_update(tpl['id'], v1, quality=0.9, model='m_a', model_version='v2',
                                            thresholds=self._thresholds())
        self.assertFalse(upd_bad_v['accepted'])
        self.assertEqual(upd_bad_v['reason'], 'model_mismatch')
        upd_bad_m = self.vp.consider_update(tpl['id'], v1, quality=0.9, model='other',
                                            thresholds=self._thresholds())
        self.assertFalse(upd_bad_m['accepted'])
        self.assertEqual(upd_bad_m['reason'], 'model_mismatch')

    # 4. open-set decisions
    def test_uncalibrated_fails_closed_and_writes_no_calibration_file(self):
        base = vec(1, 0, 0, 0)
        tpl = self._enroll('p1', base)
        self.assertFalse(Path(self.vp.calibration_path).exists())
        res = self.vp.match(base)
        self.assertEqual(res['decision'], 'uncalibrated')
        self.assertIsNone(res['person_id'])
        self.assertIsNone(res['template_id'])
        self.assertEqual(len(res['candidates']), 1)
        self.assertEqual(res['candidates'][0]['person_id'], 'p1')
        self.assertGreater(res['score'], 0.99)
        self.assertFalse(Path(self.vp.calibration_path).exists())
        # no calibration -> automatic update refused without changing anything
        upd = self.vp.consider_update(tpl['id'], base, quality=0.95)
        self.assertFalse(upd['accepted'])
        self.assertFalse(upd['updated'])
        self.assertEqual(upd['reason'], 'uncalibrated')
        self.assertEqual(len(self._npy_files()), 1)
        self.assertEqual(self.vp.get_template(tpl['id'])['lifecycle'], 'active')
        # thresholds override is enough for tests without touching production file
        res2 = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(res2['decision'], 'confirmed')
        self.assertFalse(Path(self.vp.calibration_path).exists())

    def test_match_confirm_unknown_and_ambiguous_by_score_and_margin(self):
        p1_vec = vec(1, 0, 0, 0)
        t1 = self._enroll('p1', p1_vec)
        # single high score + large margin => confirmed
        good = self.vp.match(p1_vec, thresholds=self._thresholds(threshold=0.75, margin=0.15))
        self.assertEqual(good['decision'], 'confirmed')
        self.assertEqual(good['person_id'], 'p1')
        self.assertEqual(good['template_id'], t1['id'])
        self.assertGreaterEqual(good['score'], 0.75)
        self.assertGreaterEqual(good['margin'], 0.15)
        self.assertAlmostEqual(good['margin'], good['score'], places=6)
        # low score => unknown
        low = self.vp.match(vec(0, 1, 0, 0), thresholds=self._thresholds(threshold=0.75, margin=0.05))
        self.assertEqual(low['decision'], 'unknown')
        self.assertIsNone(low['person_id'])
        self.assertLess(low['score'], 0.75)
        # two distinct people with close scores => margin too small => ambiguous
        v2 = vec(0.98, 0.2, 0.0, 0.0)
        t2 = self._enroll('p2', v2)
        amb = self.vp.match(vec(1, 0, 0, 0), thresholds=self._thresholds(threshold=0.75, margin=0.15))
        self.assertEqual(amb['decision'], 'ambiguous')
        self.assertIsNone(amb['person_id'])
        self.assertIsNone(amb['template_id'])
        self.assertEqual([c['person_id'] for c in amb['candidates']], ['p1', 'p2'])
        self.assertGreaterEqual(amb['candidates'][0]['score'], 0.75)
        self.assertGreaterEqual(amb['candidates'][1]['score'], 0.75)
        expected_margin = amb['candidates'][0]['score'] - amb['candidates'][1]['score']
        self.assertAlmostEqual(amb['margin'], expected_margin, places=6)
        self.assertLess(amb['margin'], 0.15)
        # same two enrolled, but query aligns with p1 far more strongly => confirmed p1
        far_p2 = vec(0, 1, 0, 0)
        # replace p2 age by new person in fresh custody for clean separation
        with tempfile.TemporaryDirectory() as td:
            vp2 = VoiceprintCustody(td)
            vp2.record_consent('p1')
            vp2.enroll('p1', p1_vec)
            vp2.record_consent('p2')
            vp2.enroll('p2', far_p2)
            res = vp2.match(p1_vec, thresholds=self._thresholds(threshold=0.75, margin=0.15))
            self.assertEqual(res['decision'], 'confirmed')
            self.assertEqual(res['person_id'], 'p1')
            self.assertGreater(res['margin'], 0.9)
            # thresholds are configurable per call
            res_strict = vp2.match(p1_vec, thresholds={'threshold': 0.99, 'margin_threshold': 0.15})
            self.assertEqual(res_strict['decision'], 'confirmed')  # score=1.0
            res_high_thr = vp2.match(vec(0.6, 0.8, 0, 0), model='wespeaker_resnet34',
                                      thresholds={'threshold': 0.99, 'margin_threshold': 0.05})
            self.assertEqual(res_high_thr['decision'], 'unknown')

    # 5. calibration
    def test_calibrate_computes_and_writes_threshold_file_with_provenance(self):
        res = self._calibrate_file(threshold=0.8, margin_threshold=0.12)
        path = Path(self.vp.calibration_path)
        self.assertTrue(path.exists())
        data = json.loads(path.read_text(encoding='utf-8'))
        self.assertEqual(data['model'], MODEL)
        self.assertEqual(data['model_version'], '')
        self.assertEqual(data['provenance'], 'synthetic_unittest_fixture')
        self.assertEqual(data['sample_count'], 9)
        self.assertEqual(data['identity_count'], 3)
        self.assertGreater(data['same_person_pairs'], 0)
        self.assertGreater(data['different_person_pairs'], 0)
        self.assertEqual(data['threshold'], 0.8)
        self.assertEqual(data['margin_threshold'], 0.12)
        self.assertEqual(res['threshold'], 0.8)
        self.assertNotIn('embedding', path.read_text(encoding='utf-8'))
        tpl = self._enroll('p_real', vec(1, 0, 0, 0))
        match = self.vp.match(vec(1, 0, 0, 0))
        self.assertEqual(match['decision'], 'confirmed')
        self.assertEqual(match['template_id'], tpl['id'])
        # another model/version has no calibration entry and stays uncalibrated
        other = self.vp.match(vec(1, 0, 0, 0), model_version='v2')
        self.assertEqual(other['decision'], 'uncalibrated')
        # derived thresholds are deterministic and finite when not explicitly provided
        with tempfile.TemporaryDirectory() as td:
            vp2 = VoiceprintCustody(td)
            samples = []
            for i in range(3):
                samples.append(('a', basis(6, 0, 1, 0.06 + 0.02 * i)))
                samples.append(('b', basis(6, 3, 4, 0.06 + 0.02 * i)))
            derived = vp2.calibrate(samples, model='m', model_version='1', provenance='derived_fixture')
            self.assertTrue(-1.0 <= derived['threshold'] <= 1.0)
            self.assertTrue(0.0 <= derived['margin_threshold'] <= 2.0)
            self.assertEqual(derived['sample_count'], 6)
            vp2.record_consent('pa')
            vp2.enroll('pa', basis(6, 0, 1, 0.08), model='m', model_version='1')
            dm = vp2.match(basis(6, 0, 1, 0.08), model='m', model_version='1')
            self.assertEqual(dm['decision'], 'confirmed')
        # calibration needs real labelled pairs; refuses insufficient evidence
        with tempfile.TemporaryDirectory() as td:
            vp3 = VoiceprintCustody(td)
            with self.assertRaises(vpmod.CalibrationError):
                vp3.calibrate([('only', vec(1, 0, 0, 0))], model='m', model_version='')
            with self.assertRaises(vpmod.CalibrationError):
                vp3.calibrate([('a', vec(1, 0, 0, 0)), ('b', vec(0, 1, 0, 0))], model='m', model_version='')
            self.assertFalse(Path(vp3.calibration_path).exists())

    # 6. automatic update
    def test_auto_update_new_version_rollback_and_add_sample_alias(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        base = vec(1, 0, 0, 0)
        sample = vec(0.995, 0.1, 0.0, 0.0)  # cosine ~0.995 with base
        t1 = self._enroll('p1', base, quality=0.9)
        old_path = Path(self.vp.templates_dir) / (t1['id'] + '.npy')
        old_bytes = old_path.read_bytes()
        res = self.vp.consider_update(t1['id'], sample, quality=0.95, evidence_ref='call#42')
        self.assertTrue(res['accepted'])
        self.assertTrue(res['updated'])
        t2 = res['new_template']
        self.assertNotEqual(t2['id'], t1['id'])
        self.assertEqual(t2['version'], 2)
        self.assertEqual(t2['supersedes'], t1['id'])
        self.assertEqual(t2['bind'], 'auto_update')
        self.assertEqual(t2['status'], 'confirmed')
        self.assertEqual(t2['person_id'], 'p1')
        old_after = self.vp.get_template(t1['id'])
        self.assertEqual(old_after['superseded_by'], t2['id'])
        self.assertEqual(old_after['lifecycle'], 'superseded')
        self.assertFalse(old_after['active'])
        # old version kept for rollback, unchanged
        self.assertTrue(old_path.exists())
        self.assertEqual(old_path.read_bytes(), old_bytes)
        self.assertTrue((Path(self.vp.templates_dir) / (t2['id'] + '.npy')).exists())
        # match now uses the new version; old vector still resembles and new sample too
        m_new = self.vp.match(sample)
        self.assertEqual(m_new['decision'], 'confirmed')
        self.assertEqual(m_new['template_id'], t2['id'])
        st = self.vp.status('p1')
        self.assertEqual(st['template_count'], 2)
        self.assertEqual(st['active_template_count'], 1)
        self.assertEqual(st['template_counts']['superseded'], 1)
        self.assertIsNotNone(st['last_used_at'])
        # rollback by old (superseded) template id
        restored = self.vp.rollback(t1['id'], by='owner')
        self.assertEqual(restored['id'], t1['id'])
        self.assertEqual(restored['status'], 'confirmed')
        self.assertTrue(restored['active'])
        self.assertIsNone(restored['superseded_by'])
        retired = self.vp.get_template(t2['id'])
        self.assertEqual(retired['lifecycle'], 'rolled_back')
        self.assertFalse(retired['active'])
        m_old = self.vp.match(base)
        self.assertEqual(m_old['decision'], 'confirmed')
        self.assertEqual(m_old['template_id'], t1['id'])
        # add_sample alias works and rollback can also be invoked with the newer template id
        res2 = self.vp.add_sample(t1['id'], sample, quality={'score': 0.91})
        self.assertTrue(res2['accepted'])
        t3 = res2['template']
        self.assertEqual(t3['version'], 3)
        self.assertEqual(t3['supersedes'], t1['id'])
        self.assertEqual(self.vp.status('p1')['active_template_count'], 1)
        restored2 = self.vp.rollback(t3['id'], by='owner')
        self.assertEqual(restored2['id'], t1['id'])
        self.assertEqual(restored2['status'], 'confirmed')
        self.assertEqual(self.vp.status('p1')['active_template_count'], 1)
        # rolling back an initial version with no predecessor is refused
        with self.assertRaises(ValidationError):
            self.vp.rollback(t1['id'], by='owner')

    def test_auto_update_rejects_bad_samples_quality_consent_binding_and_channels_without_downgrade(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        base = vec(1, 0, 0, 0)
        good_sample = vec(0.995, 0.1, 0.0, 0.0)
        tpl = self._enroll('p1', base, quality=0.9, channel='phone')
        tpl_path = Path(self.vp.templates_dir) / (tpl['id'] + '.npy')
        original_bytes = tpl_path.read_bytes()
        before = self.vp.get_template(tpl['id'])
        before_status = self.vp.status('p1')
        # poor quality
        r = self.vp.consider_update(tpl['id'], good_sample, quality=0.2)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'quality_below_threshold')
        # outlier / wrong person sample -> match not confirmed
        r = self.vp.consider_update(tpl['id'], vec(0, 1, 0, 0), quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'match_unknown')
        r = self.vp.consider_update(tpl['id'], vec(-1, 0, 0, 0), quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'match_unknown')
        # channel mismatch
        r = self.vp.consider_update(tpl['id'], good_sample, quality=0.95, channel='landline')
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'channel_mismatch')
        # same channel explicitly is compatible
        r_ok_channel = self.vp.consider_update(tpl['id'], good_sample, quality=0.95, channel='phone')
        self.assertTrue(r_ok_channel['accepted'])
        # roll back so we keep testing the original template
        self.vp.rollback(tpl['id'], by='owner')
        # everything above except the one accepted channel update must leave template intact
        self.assertEqual(self.vp.get_template(tpl['id'])['active'], True)
        self.assertEqual(self.vp.get_template(tpl['id'])['version'], 1)
        self.assertEqual(self.vp.status('p1')['active_template_count'], 1)
        # ensure original vector still byte-identical and usable after all rejections
        self.assertEqual(tpl_path.read_bytes(), original_bytes)
        m = self.vp.match(base)
        self.assertEqual(m['decision'], 'confirmed')
        self.assertEqual(m['template_id'], tpl['id'])
        # insufficient consent scope (enroll only)
        self.vp.record_consent('p_scope', scope=('enroll',))
        t_scope = self.vp.enroll('p_scope', vec(0, 1, 0, 0))
        r = self.vp.consider_update(t_scope['id'], good_sample, quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'no_auto_update_consent')
        # revoked consent
        c_rev = self.vp.record_consent('p_rev')
        t_rev = self.vp.enroll('p_rev', vec(0, 0, 1, 0), consent_id=c_rev['consent_id'])
        self.vp.revoke_consent(c_rev['consent_id'])
        r = self.vp.consider_update(t_rev['id'], good_sample, quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'no_auto_update_consent')
        # acquaintance binding
        c_acq = self.vp.record_consent('p_acq')
        t_acq = self.vp.enroll('p_acq', vec(0, 0, 0, 1), consent_id=c_acq['consent_id'], writer='self',
                               status='acquaintance', bind='self_initial')
        r = self.vp.consider_update(t_acq['id'], good_sample, quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'binding_not_confirmed')
        # person id resolution rejects too when no confirmed binding exists
        r = self.vp.consider_update('p_acq', good_sample, quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'binding_not_confirmed')
        # accepted auto update through person id resolves the active confirmed template
        r = self.vp.consider_update('p1', good_sample, quality=0.95)
        self.assertTrue(r['accepted'])
        self.assertEqual(r['template']['person_id'], 'p1')
        self.assertGreater(r['template']['version'], 1)

    # 7. reject / bind / unbind
    def test_reject_quarantines_template_until_owner_rebinds_or_enrolls_anew(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        base = vec(1, 0, 0, 0)
        tpl = self._enroll('p1', base)
        m = self.vp.match(base)
        self.assertEqual(m['decision'], 'confirmed')
        q = self.vp.reject(tpl['id'], 'p1', by='owner', reason='not actually p1')
        self.assertEqual(q['lifecycle'], 'quarantined')
        self.assertEqual(q['status'], 'quarantined')
        self.assertTrue(q['quarantined'])
        self.assertFalse(q['active'])
        after = self.vp.match(base)
        self.assertEqual(after['decision'], 'unknown')
        self.assertEqual(after['candidates'], [])
        st = self.vp.status('p1')
        self.assertEqual(st['template_counts']['quarantined'], 1)
        self.assertFalse(st['auto_learn_allowed'])
        # automatic update targeting the quarantined template is rejected
        r = self.vp.consider_update(tpl['id'], base, quality=0.95)
        self.assertFalse(r['accepted'])
        self.assertEqual(r['reason'], 'target_quarantined')
        # owner can reinstate the isolated template by re-binding after re-confirmation
        bound = self.vp.bind(tpl['id'], 'p1', by='owner', basis='owner rechecked sample')
        self.assertEqual(bound['status'], 'confirmed')
        self.assertTrue(bound['active'])
        self.assertFalse(bound['quarantined'])
        m2 = self.vp.match(base)
        self.assertEqual(m2['decision'], 'confirmed')
        self.assertEqual(m2['template_id'], tpl['id'])
        # candidate/person-level rejection quarantines all active templates and records candidate marker
        q_list = self.vp.reject(None, 'p1', by='owner', reason='not p1')
        self.assertEqual(len(q_list), 1)
        self.assertEqual(q_list[0]['status'], 'quarantined')
        self.assertEqual(self.vp.match(base)['decision'], 'unknown')
        # owner enrolling anew clears the owner's candidate rejection
        tpl2 = self.vp.enroll('p1', base, consent_id=self.vp.status('p1')['consents'][0]['id'])
        self.assertEqual(self.vp.match(base)['decision'], 'confirmed')
        self.assertEqual(self.vp.match(base)['template_id'], tpl2['id'])

    def test_unbind_template_and_person_excludes_from_matching(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        t1 = self._enroll('p1', vec(1, 0, 0, 0))
        t2 = self._enroll('p2', vec(0, 1, 0, 0))
        # unbind one template by keyword
        u1 = self.vp.unbind(template_id=t1['id'], by='owner')
        self.assertEqual(u1['lifecycle'], 'unbound')
        self.assertEqual(u1['status'], 'unbound')
        self.assertFalse(u1['active'])
        self.assertEqual(self.vp.match(vec(1, 0, 0, 0))['decision'], 'unknown')
        self.assertFalse(self.vp.status('p1')['auto_learn_allowed'])
        # vector file remains until explicit deletion; deletion still removes it
        self.assertTrue((Path(self.vp.templates_dir) / (t1['id'] + '.npy')).exists())
        # unbind a person's templates
        u2 = self.vp.unbind(person_id='p2', by='owner')
        self.assertEqual(len(u2), 1)
        self.assertEqual(u2[0]['status'], 'unbound')
        self.assertEqual(self.vp.match(vec(0, 1, 0, 0))['decision'], 'unknown')
        # rollback cannot revive an unbound lineage
        with self.assertRaises(ValidationError):
            self.vp.rollback(t1['id'], by='owner')

    # 8. deletion / tombstones
    def test_delete_person_voiceprints_removes_all_vectors_and_leaves_minimal_tombstone(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        base = vec(1, 0, 0, 0)
        sample = vec(0.995, 0.1, 0.0, 0.0)
        other = self._enroll('other', vec(0, 1, 0, 0))
        consent = self._consent('p1', subject_label='person one label', notice_ref='call#9')
        t1 = self.vp.enroll('p1', base, consent_id=consent['consent_id'])
        upd = self.vp.consider_update(t1['id'], sample, quality=0.95)
        self.assertTrue(upd['accepted'])
        t2 = upd['template']
        files_before = self._npy_files()
        self.assertEqual(len(files_before), 3)
        st_before = self.vp.status('p1')
        forbidden_in_status = set(walk_json_keys(st_before)) & FORBIDDEN_KEYS
        self.assertEqual(forbidden_in_status, set())
        tomb = self.vp.delete_person_voiceprints('p1', by='owner', reason='owner privacy delete')
        self.assertTrue(tomb['tombstone'])
        self.assertFalse(tomb['biometric'])
        self.assertEqual(tomb['person_id'], 'p1')
        self.assertEqual(tomb['templates_deleted'], 2)
        self.assertEqual(tomb['consents_deleted'], 1)
        remaining = self._npy_files()
        self.assertEqual([p.name for p in remaining], [other['id'] + '.npy'])
        self.assertFalse((Path(self.vp.templates_dir) / (t1['id'] + '.npy')).exists())
        self.assertFalse((Path(self.vp.templates_dir) / (t2['id'] + '.npy')).exists())
        st = self.vp.status('p1')
        self.assertEqual(st['templates'], [])
        self.assertEqual(st['template_count'], 0)
        self.assertEqual(st['consents'], [])
        self.assertEqual(st['consent_count'], 0)
        self.assertTrue(st['tombstoned'])
        self.assertFalse(st['auto_learn_allowed'])
        self.assertEqual(st['tombstone']['person_id'], 'p1')
        self.assertEqual(st['tombstone']['biometric'], False)
        # tombstone carries no subject label / notice / evidence / vectors
        tomb_text = json.dumps(st['tombstone'], ensure_ascii=False)
        self.assertNotIn('person one label', tomb_text)
        self.assertNotIn('call#9', tomb_text)
        self.assertEqual(set(walk_json_keys(st)) & FORBIDDEN_KEYS, set())
        # p1 no longer matches; other person untouched
        self.assertEqual(self.vp.match(base)['decision'], 'unknown')
        self.assertEqual(self.vp.match(vec(0, 1, 0, 0))['person_id'], 'other')
        # ledger has append-only tombstone event and never stored embedding arrays
        events = self._ledger_events()
        self.assertTrue(any(e['kind'] == 'person.voiceprints_deleted' for e in events))
        self.assertTrue(any(e['kind'] == 'ledger.observed' or e['kind'] == 'template.enrolled' for e in events))
        for ev in events:
            self.assertEqual(set(walk_json_keys(ev.get('payload', {}))) & FORBIDDEN_KEYS, set())
        # repeated deletion is idempotent: same tombstone, no extra ledger line
        n_lines = len(Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines())
        tomb_again = self.vp.delete_person_voiceprints('p1', by='owner')
        self.assertEqual(tomb_again['deleted_at'], tomb['deleted_at'])
        n_lines2 = len(Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines())
        self.assertEqual(n_lines, n_lines2)

    # 9. status metadata / read-only
    def test_status_is_metadata_only_and_read_only(self):
        # fresh status does not create the custody directory or files
        summary = self.vp.status()
        self.assertEqual(summary['template_count'], 0)
        self.assertEqual(summary['persons'], {})
        self.assertFalse(Path(self.vp.dir).exists())
        base = vec(0.6, 0.8, 0.0, 0.0)
        tpl = self._enroll('p1', base)
        self.vp.match(base, thresholds=self._thresholds())
        before_lines = Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines()
        person_st = self.vp.status('p1')
        global_st = self.vp.status()
        after_lines = Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines()
        self.assertEqual(before_lines, after_lines)
        self.assertEqual(set(walk_json_keys(person_st)) & FORBIDDEN_KEYS, set())
        self.assertEqual(set(walk_json_keys(global_st)) & FORBIDDEN_KEYS, set())
        # the actual embedding component values must not appear as a stored list/value in status
        text = json.dumps([person_st, global_st], ensure_ascii=False)
        self.assertNotIn('0.6000000238418579', text)
        self.assertNotIn('0.800000011920929', text)
        self.assertTrue(person_st['auto_learn_allowed'])
        self.assertEqual(person_st['templates'][0]['id'], tpl['id'])
        self.assertEqual(person_st['templates'][0]['version'], 1)
        # unknown person returns empty metadata, not an error
        empty = self.vp.status('nobody')
        self.assertEqual(empty['template_count'], 0)
        self.assertFalse(empty['auto_learn_allowed'])
        self.assertEqual(set(walk_json_keys(empty)) & FORBIDDEN_KEYS, set())

    # 10. ledger lifecycle sync
    def test_sync_with_ledger_lifecycle_merge_split_archive_restore_delete_idempotent(self):
        self._calibrate_file(threshold=0.75, margin_threshold=0.15)
        dim = 8
        consent_arch = self._consent('p_arch')
        t_arch = self.vp.enroll('p_arch', basis(dim, 0), consent_id=consent_arch['consent_id'])
        consent_del = self._consent('p_del')
        t_del = self.vp.enroll('p_del', basis(dim, 1), consent_id=consent_del['consent_id'])
        consent_m = self._consent('p_m')
        t_m = self.vp.enroll('p_m', basis(dim, 2), consent_id=consent_m['consent_id'])
        consent_t = self._consent('p_t')
        t_t = self.vp.enroll('p_t', basis(dim, 3), consent_id=consent_t['consent_id'])
        consent_q = self._consent('p_q')
        t_q = self.vp.enroll('p_q', basis(dim, 4), consent_id=consent_q['consent_id'])
        self.vp.reject(t_q['id'], 'p_q', by='owner', reason='bad binding')
        store = FakeLedgerStore()
        # unknown event kind is observed and processed idempotently
        store.add('person.created', {'person_id': 'p_arch', 'display_name': 'A'})
        ev_arch = store.add('person.archived', {'person_id': 'p_arch'})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(res['processed'], 2)
        self.assertEqual(res['archived'], ['p_arch'])
        self.assertEqual(len(res['ignored']), 1)
        self.assertEqual(self.vp.status('p_arch')['person_status'], 'archived')
        self.assertFalse(self.vp.status('p_arch')['auto_learn_allowed'])
        # archived person excluded from matching; calibrated -> unknown with no p_arch candidate
        m_arch = self.vp.match(basis(dim, 0))
        self.assertEqual(m_arch['decision'], 'unknown')
        self.assertNotIn('p_arch', [c['person_id'] for c in m_arch['candidates']])
        # repeat sync is idempotent (no new ledger lines, processed=0)
        ledger_count = len(self._ledger_events())
        res_repeat = self.vp.sync_with_ledger(store)
        self.assertEqual(res_repeat['processed'], 0)
        self.assertEqual(len(self._ledger_events()), ledger_count)
        # restore archived person
        store.add('person.restored', {'person_id': 'p_arch'})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(res['restored'], ['p_arch'])
        self.assertEqual(self.vp.status('p_arch')['person_status'], 'active')
        m_rest = self.vp.match(basis(dim, 0))
        self.assertEqual(m_rest['decision'], 'confirmed')
        self.assertEqual(m_rest['person_id'], 'p_arch')
        # archive + restore keeps a quarantined template quarantined
        store.add('person.archived', {'person_id': 'p_q'})
        store.add('person.restored', {'person_id': 'p_q'})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(self.vp.status('p_q')['person_status'], 'active')
        qrec = self.vp.get_template(t_q['id'])
        self.assertTrue(qrec['quarantined'])
        self.assertEqual(qrec['lifecycle'], 'quarantined')
        self.assertEqual(self.vp.match(basis(dim, 4))['decision'], 'unknown')
        # merge: templates and consents follow target; recorded merge provenance
        ev_merge = store.add('person.merged', {'merge_id': 'mrg_1', 'source_ids': ['p_m'], 'target_id': 'p_t'})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(res['moved_templates'], [t_m['id']])
        self.assertEqual(self.vp.status('p_m')['person_status'], 'merged')
        self.assertEqual(self.vp.status('p_m')['merged_into'], 'p_t')
        self.assertEqual(self.vp.get_template(t_m['id'])['person_id'], 'p_t')
        self.assertEqual(len(self.vp.get_template(t_m['id'])['merge_history']), 1)
        self.assertEqual(self.vp.status('p_t')['consent_count'], 2)
        self.assertEqual(self.vp.status('p_m')['consent_count'], 0)
        m_m = self.vp.match(basis(dim, 2))
        self.assertEqual(m_m['decision'], 'confirmed')
        self.assertEqual(m_m['person_id'], 'p_t')
        # split referencing merge event id restores source person and quarantines involved templates pending owner
        store.add('person.split', {'merge_event_id': ev_merge['id'], 'reason': 'wrong merge'})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(res['restored_persons'], ['p_m'])
        self.assertIn(t_m['id'], res['quarantined_templates'])
        self.assertEqual(self.vp.status('p_m')['person_status'], 'active')
        self.assertEqual(self.vp.get_template(t_m['id'])['lifecycle'], 'quarantined')
        self.assertEqual(self.vp.get_template(t_t['id'])['lifecycle'], 'active')
        self.assertEqual(self.vp.status('p_m')['consent_count'], 1)
        self.assertEqual(self.vp.match(basis(dim, 2))['decision'], 'unknown')
        self.assertEqual(self.vp.match(basis(dim, 3))['person_id'], 'p_t')
        # owner re-confirms the quarantined template back to the restored source person
        rebound = self.vp.bind(t_m['id'], 'p_m', by='owner', basis='owner confirmed after split')
        self.assertEqual(rebound['status'], 'confirmed')
        self.assertTrue(rebound['active'])
        m_m2 = self.vp.match(basis(dim, 2))
        self.assertEqual(m_m2['decision'], 'confirmed')
        self.assertEqual(m_m2['person_id'], 'p_m')
        # delete via ledger purges vector files, templates and consents; leaves tombstone; durable idempotent
        ev_del = store.add('person.deleted', {'person_id': 'p_del', 'reason': 'privacy', 'purge': True})
        res = self.vp.sync_with_ledger(store)
        self.assertEqual(res['deleted'], ['p_del'])
        self.assertIn(t_del['id'], res['removed_templates'])
        self.assertEqual(len(res['tombstones']), 1)
        self.assertFalse((Path(self.vp.templates_dir) / (t_del['id'] + '.npy')).exists())
        st_del = self.vp.status('p_del')
        self.assertEqual(st_del['templates'], [])
        self.assertEqual(st_del['consents'], [])
        self.assertTrue(st_del['tombstoned'])
        self.assertEqual(st_del['tombstone']['biometric'], False)
        self.assertNotIn('privacy', [k for k in st_del['tombstone'] if k == 'subject_label'])
        self.assertEqual(self.vp.match(basis(dim, 1))['decision'], 'unknown')
        # duplicate event ids in the store feed and transition unchanged
        store._events.append(copy.deepcopy(ev_arch))
        store._events.append(copy.deepcopy(ev_del))
        ledger_count = len(self._ledger_events())
        res_dup = self.vp.sync_with_ledger(store)
        self.assertEqual(res_dup['processed'], 0)
        self.assertEqual(len(self._ledger_events()), ledger_count)
        self.assertEqual(self.vp.status('p_del')['templates'], [])
        self.assertEqual(self.vp.get_template(t_t['id'])['lifecycle'], 'active')
        # a fresh custody instance on the same data_root observes the same durable state
        vp_new = VoiceprintCustody(self.root)
        self.assertEqual(vp_new.status('p_del')['tombstoned'], True)
        self.assertEqual(vp_new.status('p_m')['person_status'], 'active')
        self.assertEqual(vp_new.get_template(t_m['id'])['status'], 'confirmed')
        self.assertEqual(vp_new.sync_with_ledger(store)['processed'], 0)
        # ledger metadata contains no embedding/vector/audio payload keys
        for ev in self._ledger_events():
            self.assertEqual(set(walk_json_keys(ev.get('payload', {}))) & FORBIDDEN_KEYS, set())

    # 11. idempotent event ids / duplicate ledger lines
    def test_duplicate_event_ids_and_duplicate_ledger_lines_are_idempotent(self):
        base = vec(1, 0, 0, 0)
        c1 = self.vp.record_consent('p1', event_id='evt_consent_1')
        c2 = self.vp.record_consent('p1', event_id='evt_consent_1')
        self.assertEqual(c1['id'], c2['id'])
        self.assertEqual(self.vp.status('p1')['consent_count'], 1)
        t1 = self.vp.enroll('p1', base, consent_id=c1['id'], event_id='evt_enroll_1')
        lines_before = Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines()
        t2 = self.vp.enroll('p1', vec(0, 1, 0, 0), consent_id=c1['id'], event_id='evt_enroll_1')
        self.assertEqual(t1['id'], t2['id'])
        lines_after = Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines()
        self.assertEqual(lines_before, lines_after)
        self.assertEqual(len(self._npy_files()), 1)
        # duplicate raw line in append-only ledger is ignored on replay
        text = Path(self.vp.ledger_path).read_text(encoding='utf-8').splitlines()
        with open(self.vp.ledger_path, 'a', encoding='utf-8', newline='\n') as fh:
            fh.write(text[0] + '\n')
        vp2 = VoiceprintCustody(self.root)
        self.assertEqual(vp2.status('p1')['consent_count'], 1)
        self.assertEqual(vp2.status('p1')['template_count'], 1)
        self.assertEqual(vp2.match(base, thresholds=self._thresholds())['decision'], 'confirmed')

    # 12. concurrency / persistence sanity
    def test_two_instances_on_same_root_share_state_and_append_safely(self):
        base = vec(1, 0, 0, 0)
        c = self.vp.record_consent('p1')
        t1 = self.vp.enroll('p1', base, consent_id=c['id'])
        vp2 = VoiceprintCustody(self.root)
        self.assertEqual(vp2.status('p1')['template_count'], 1)
        m = vp2.match(base, thresholds=self._thresholds())
        self.assertEqual(m['decision'], 'confirmed')
        self.assertEqual(m['template_id'], t1['id'])
        c2 = vp2.record_consent('p2')
        t2 = vp2.enroll('p2', vec(0, 1, 0, 0), consent_id=c2['id'])
        self.assertEqual(self.vp.status('p2')['template_count'], 1)
        self.assertEqual(self.vp.get_template(t2['id'])['person_id'], 'p2')

    # 13. call-level consent (session-bound, self_initial only) and notice scope
    def test_call_level_notice_consent_is_session_bound_and_scope_enforced(self):
        base = vec(1, 0, 0, 0)
        with self.assertRaises(ValidationError):
            self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                   method='in_call_notice', notice_ref='call#77')
        notice = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                        method='in_call_notice', subject_label='guest at table 2',
                                        notice_ref='call#77', session_id='call-sess-77')
        self.assertEqual(notice['session_id'], 'call-sess-77')
        # No implicit fallback to global person_id=None consents.
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_new', base)
        # A global notice never authorises owner_confirm/confirmed enrollment.
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_new', base, consent_id=notice['id'], session_id='call-sess-77',
                           writer='owner', status='confirmed', bind='owner_confirm')
        # Wrong or missing session is rejected.
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_new', base, consent_id=notice['id'], session_id='other-session',
                           writer='self', status='acquaintance', bind='self_initial')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_new', base, consent_id=notice['id'], writer='self',
                           status='pending', bind='self_initial')
        self.assertEqual(self._npy_files(), [])
        tpl = self.vp.enroll('p_new', base, consent_id=notice['id'], session_id='call-sess-77',
                             writer='self', status='acquaintance', bind='self_initial')
        self.assertEqual(tpl['consent_id'], notice['id'])
        st = self.vp.status('p_new')
        self.assertEqual(st['consent_count'], 1)
        m = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(m['decision'], 'acquaintance')
        self.assertEqual(m['person_id'], 'p_new')
        self.assertFalse(st['auto_learn_allowed'])
        # The consumed notice cannot enroll another person even in the same session.
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_other', vec(0, 1, 0, 0), consent_id=notice['id'],
                           session_id='call-sess-77', writer='self', status='acquaintance',
                           bind='self_initial')
        self.assertEqual(len(self._npy_files()), 1)
        # Owner confirmation needs a person-level consent, not the global notice.
        with self.assertRaises(ConsentError):
            self.vp.bind(tpl['id'], 'p_new', by='owner', basis='confirm', consent_id=notice['id'])
        personal = self.vp.record_consent('p_new', status='granted', scope=('enroll',))
        promoted = self.vp.bind(tpl['id'], 'p_new', by='owner', basis='confirm')
        self.assertEqual(promoted['status'], 'confirmed')
        self.assertEqual(promoted['consent_id'], personal['id'])
        self.assertEqual(self.vp.match(base, thresholds=self._thresholds())['decision'], 'confirmed')
        # enroll-only scope (even with a notice method) never authorises auto_update.
        c_only = self.vp.record_consent('p_only', status='granted', scope=('enroll',),
                                        method='in_call_notice', notice_ref='notice-only')
        t_only = self.vp.enroll('p_only', vec(0, 0, 1, 0), consent_id=c_only['id'])
        upd = self.vp.consider_update(t_only['id'], vec(0, 0, 1, 0), quality=0.99,
                                      thresholds=self._thresholds())
        self.assertFalse(upd['accepted'])
        self.assertEqual(upd['reason'], 'no_auto_update_consent')
        # thresholds override with only threshold (margin defaults to 0) works
        self.assertEqual(self.vp.match(base, thresholds={'threshold': 0.9})['decision'], 'confirmed')

    # 14. global / per-person refusals and consent expiry
    def test_global_refusal_revokes_old_global_consent_and_blocks_reuse(self):
        for idx, neg_status in enumerate(('denied', 'refused', 'opted_out', 'withdrawn')):
            base = basis(8, idx)
            pid = 'p_global_%d' % idx
            sess = 'sess-%d' % idx
            notice = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                            method='room_notice', notice_ref='room-%d' % idx,
                                            session_id=sess)
            self.vp.enroll(pid, base, consent_id=notice['id'], session_id=sess, writer='self',
                           status='acquaintance', bind='self_initial')
            self.assertEqual(len(self._npy_files()), idx + 1)
            self.vp.record_consent(None, status=neg_status, scope=('enroll',),
                                   method='room_notice', notice_ref='room-%d' % idx, session_id=sess)
            st = self.vp.status(pid)
            self.assertTrue(st['consents'][0]['revoked'])
            self.assertFalse(st['auto_learn_allowed'])
            self.assertEqual(st['consent_status'], 'revoked')
            with self.assertRaises(ConsentError):
                self.vp.enroll('p_after_%d' % idx, basis(8, idx + 1), consent_id=notice['id'],
                               session_id=sess, writer='self', status='pending', bind='self_initial')
            self.assertEqual(len(self._npy_files()), idx + 1)
            m = self.vp.match(base, thresholds=self._thresholds())
            self.assertNotEqual(m.get('person_id'), pid)
            self.assertEqual(m['decision'], 'unknown')
        # A global refusal without notice_ref/session revokes every active global notice.
        c1 = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                    method='room_notice', notice_ref='nA', session_id='sA')
        t1 = self.vp.enroll('p_glob_a', basis(8, 5), consent_id=c1['id'], session_id='sA',
                            writer='self', status='acquaintance', bind='self_initial')
        c2 = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                    method='in_call_notice', notice_ref='nB', session_id='sB')
        t2 = self.vp.enroll('p_glob_b', basis(8, 6), consent_id=c2['id'], session_id='sB',
                            writer='self', status='acquaintance', bind='self_initial')
        self.vp.record_consent(None, status='denied', scope=('enroll',), method='room_notice')
        for pid, old, sess in (('p_glob_a', c1, 'sA'), ('p_glob_b', c2, 'sB')):
            self.assertTrue(self.vp.status(pid)['consents'][0]['revoked'])
            with self.assertRaises(ConsentError):
                self.vp.enroll('p_reuse_' + pid, basis(8, 7), consent_id=old['id'], session_id=sess,
                               writer='self', status='acquaintance', bind='self_initial')
        self.assertEqual(self.vp.match(basis(8, 5), thresholds=self._thresholds())['decision'], 'unknown')
        self.assertEqual(self.vp.match(basis(8, 6), thresholds=self._thresholds())['decision'], 'unknown')

    def test_person_level_denied_blocks_old_consent_and_matching(self):
        base = vec(1, 0, 0, 0)
        old = self.vp.record_consent('p_denied', status='granted', scope=('enroll', 'auto_update'))
        tpl = self.vp.enroll('p_denied', base, consent_id=old['id'])
        self.assertEqual(self.vp.match(base, thresholds=self._thresholds())['decision'], 'confirmed')
        self.vp.record_consent('p_denied', status='denied', scope=('enroll',))
        self.assertTrue(self.vp.status('p_denied')['consents'][0]['revoked'])
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_denied', base, consent_id=old['id'])
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_denied', base)
        m = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(m['decision'], 'unknown')
        self.assertIsNone(m['person_id'])
        self.assertFalse(self.vp.status('p_denied')['auto_learn_allowed'])
        upd = self.vp.consider_update(tpl['id'], base, quality=0.99, thresholds=self._thresholds())
        self.assertFalse(upd['accepted'])
        self.assertEqual(upd['reason'], 'no_auto_update_consent')
        # A fresh person-level consent recorded after the refusal works again.
        fresh = self.vp.record_consent('p_denied', status='granted', scope=('enroll',))
        tpl2 = self.vp.enroll('p_denied', base, consent_id=fresh['id'])
        self.assertEqual(tpl2['consent_id'], fresh['id'])
        m2 = self.vp.match(base, thresholds=self._thresholds())
        self.assertEqual(m2['decision'], 'confirmed')
        self.assertEqual(m2['template_id'], tpl2['id'])

    def test_expired_consent_never_authorizes_enroll_or_match(self):
        base = vec(1, 0, 0, 0)
        expired = self.vp.record_consent('p_exp', scope=('enroll', 'auto_update'),
                                         valid_until='2000-01-01T00:00:00Z')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_exp', base, consent_id=expired['id'])
        self.assertEqual(self._npy_files(), [])
        future = self.vp.record_consent('p_future', scope=('enroll',),
                                        expires_at='2999-01-01T00:00:00Z')
        tpl = self.vp.enroll('p_future', base, consent_id=future['id'])
        self.assertEqual(self.vp.match(base, thresholds=self._thresholds())['decision'], 'confirmed')
        old_notice = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                            method='room_notice', notice_ref='n-expired',
                                            session_id='s-expired', valid_until='2000-01-01T00:00:00Z')
        with self.assertRaises(ConsentError):
            self.vp.enroll('p_late', vec(0, 1, 0, 0), consent_id=old_notice['id'],
                           session_id='s-expired', writer='self', status='acquaintance',
                           bind='self_initial')
        self.assertEqual(len(self._npy_files()), 1)

    # 15. channel isolation in match (M-1)
    def test_match_channel_filter_isolates_phone_and_headset(self):
        base = vec(1, 0, 0, 0)
        th = {'threshold': 0.9, 'margin_threshold': 0.2}
        c = self.vp.record_consent('p_phone', scope=('enroll', 'auto_update'))
        tpl = self.vp.enroll('p_phone', base, consent_id=c['id'], channel='phone')
        m_phone = self.vp.match(base, channel='phone', thresholds=th)
        self.assertEqual(m_phone['decision'], 'confirmed')
        self.assertEqual(m_phone['person_id'], 'p_phone')
        self.assertEqual(m_phone['channel'], 'phone')
        self.assertEqual(m_phone['channel'], m_phone['candidates'][0]['channel'])
        for wrong in ('headset', 'landline'):
            m_bad = self.vp.match(base, channel=wrong, thresholds=th)
            self.assertNotEqual(m_bad['decision'], 'confirmed')
            self.assertIsNone(m_bad['person_id'])
            self.assertEqual(m_bad['candidates'], [])
            self.assertEqual(m_bad['channel'], wrong)
        # default/any remain wildcards per _channels_compatible.
        for wildcard in ('default', 'any'):
            m_wild = self.vp.match(base, channel=wildcard, thresholds=th)
            self.assertEqual(m_wild['decision'], 'confirmed')
            self.assertEqual(m_wild['person_id'], 'p_phone')
            self.assertEqual(m_wild['channel'], m_wild['candidates'][0]['channel'])
        m_none = self.vp.match(base, thresholds=th)
        self.assertEqual(m_none['decision'], 'confirmed')
        self.assertEqual(m_none['channel'], m_none['candidates'][0]['channel'])
        c2 = self.vp.record_consent('p_head', scope=('enroll',))
        self.vp.enroll('p_head', vec(0, 1, 0, 0), consent_id=c2['id'], channel='headset')
        m_other = self.vp.match(vec(0, 1, 0, 0), channel='phone', thresholds=th)
        self.assertNotEqual(m_other['decision'], 'confirmed')
        self.assertNotIn('p_head', [x['person_id'] for x in m_other['candidates']])
        m_head = self.vp.match(vec(0, 1, 0, 0), channel='headset', thresholds=th)
        self.assertEqual(m_head['decision'], 'confirmed')
        self.assertEqual(m_head['person_id'], 'p_head')
        self.assertEqual(m_head['channel'], 'headset')
        upd = self.vp.consider_update(tpl['id'], base, quality=0.99, channel='headset', thresholds=th)
        self.assertFalse(upd['accepted'])
        self.assertEqual(upd['reason'], 'channel_mismatch')

    # 16. tombstone privacy (H-1)
    def test_tombstones_are_pii_free_even_for_legacy_ledger_entries(self):
        base = vec(1, 0, 0, 0)
        c = self._consent('p_secret')
        self.vp.enroll('p_secret', base, consent_id=c['id'])
        secret = '敏感姓名丙'
        tomb = self.vp.delete_person_voiceprints('p_secret', reason='删除理由：' + secret)
        allowed = {'person_id', 'kind', 'tombstone', 'biometric', 'deleted_at', 'by',
                   'templates_deleted', 'consents_deleted'}
        self.assertTrue(set(tomb.keys()) <= allowed)
        st = self.vp.status('p_secret')
        self.assertTrue(set(st['tombstone'].keys()) <= allowed)
        self.assertNotIn('reason', st['tombstone'])
        self.assertEqual(st['templates'], [])
        self.assertEqual(st['consents'], [])
        self.assertEqual(st['template_count'], 0)
        self.assertEqual(st['tombstone']['biometric'], False)
        self.assertEqual(st['tombstone']['templates_deleted'], 1)
        ledger_text = Path(self.vp.ledger_path).read_text(encoding='utf-8')
        self.assertNotIn(secret, ledger_text)
        self.assertNotIn('删除理由', ledger_text)
        self.assertNotIn(secret, json.dumps(self.vp.status(), ensure_ascii=False))
        # Simulate a legacy custody-ledger event whose stored tombstone still had free text.
        legacy = {
            'id': 'vpe_legacy_tomb', 'seq': 999, 'at': '2026-01-01T00:00:00Z',
            'kind': 'ledger.person_deleted',
            'payload': {
                'ledger_event_id': 'evt_legacy', 'person_id': 'p_old',
                'tombstone': {
                    'person_id': 'p_old', 'kind': 'voiceprint_tombstone', 'tombstone': True,
                    'biometric': False, 'deleted_at': '2026-01-01T00:00:00Z', 'by': 'ledger',
                    'reason': '旧理由' + secret, 'subject_label': secret,
                    'templates_deleted': 2, 'consents_deleted': 1,
                },
                'source': 'ledger', 'at': '2026-01-01T00:00:00Z',
            },
        }
        with open(self.vp.ledger_path, 'a', encoding='utf-8', newline='\n') as fh:
            fh.write(json.dumps(legacy, ensure_ascii=False) + '\n')
        vp2 = VoiceprintCustody(self.root)
        st_old = vp2.status('p_old')
        self.assertTrue(st_old['tombstoned'])
        self.assertNotIn('reason', st_old['tombstone'])
        self.assertNotIn('subject_label', st_old['tombstone'])
        self.assertEqual(st_old['tombstone']['templates_deleted'], 2)
        self.assertEqual(st_old['tombstone']['consents_deleted'], 1)
        self.assertTrue(set(st_old['tombstone'].keys()) <= allowed)
        all_status = json.dumps(vp2.status(), ensure_ascii=False)
        self.assertNotIn(secret, json.dumps(st_old, ensure_ascii=False))
        self.assertNotIn(secret, all_status)
        self.assertNotIn('旧理由', all_status)

    # 17. proposal merge / split / cascade delete sync (B-1)
    def test_proposal_merge_split_and_cascade_delete_sync_real_store(self):
        from social import SocialStore
        root = self.root
        vp = VoiceprintCustody(root)
        store = SocialStore(root)
        store.create_person(writer='owner', display_name='源甲', person_id='p_src', basis='owner')
        store.create_person(writer='owner', display_name='目标甲', person_id='p_tgt', basis='owner')
        th = {'threshold': 0.75, 'margin_threshold': 0.15}
        v_src = vec(0, 0, 1, 0)
        c = vp.record_consent('p_src', scope=('enroll', 'auto_update'))
        t_src = vp.enroll('p_src', v_src, consent_id=c['id'])
        npy = Path(vp.templates_dir) / (t_src['id'] + '.npy')
        self.assertTrue(npy.exists())
        prop = store.propose_merge(['p_src'], 'p_tgt', writer='agent', basis='dup')
        pid_prop = prop['payload']['proposal_id']
        dec = store.decide_proposal(pid_prop, accept=True, writer='owner', basis='ok', note='merge')
        self.assertFalse(any(e.get('kind') == 'person.merged' for e in store.events()))
        # Owner lifecycle writes now auto-reconcile custody; an explicit sync is idempotent.
        fresh = VoiceprintCustody(root)
        self.assertEqual(fresh.get_template(t_src['id'])['person_id'], 'p_tgt')
        self.assertEqual(fresh.status('p_src')['person_status'], 'merged')
        res = vp.sync_with_ledger(store)
        self.assertEqual(res['processed'], 0)
        self.assertEqual(vp.get_template(t_src['id'])['person_id'], 'p_tgt')
        self.assertEqual(vp.status('p_src')['person_status'], 'merged')
        self.assertEqual(vp.status('p_src')['merged_into'], 'p_tgt')
        self.assertEqual(vp.status('p_src')['template_count'], 0)
        self.assertEqual(vp.status('p_tgt')['consent_count'], 1)
        m_merged = vp.match(v_src, thresholds=th)
        self.assertEqual(m_merged['decision'], 'confirmed')
        self.assertEqual(m_merged['person_id'], 'p_tgt')
        # idempotent repeat creates no new custody ledger lines
        n_before = len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines())
        res_again = vp.sync_with_ledger(store)
        self.assertEqual(res_again['processed'], 0)
        self.assertEqual(res_again['reconciled'], [])
        self.assertEqual(len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines()), n_before)
        # split by decision event id restores source and quarantines the merged template
        store.split_merge(dec['id'], writer='owner', reason='wrong merge 源甲')
        # split_merge also auto-reconciles custody; explicit sync stays idempotent.
        vp_after = VoiceprintCustody(root)
        self.assertEqual(vp_after.get_template(t_src['id'])['lifecycle'], 'quarantined')
        self.assertEqual(vp_after.status('p_src')['person_status'], 'active')
        self.assertEqual(vp_after.match(v_src, thresholds=th)['decision'], 'unknown')
        res_split = vp.sync_with_ledger(store)
        self.assertEqual(res_split['processed'], 0)
        self.assertEqual(vp.status('p_src')['person_status'], 'active')
        self.assertEqual(vp.get_template(t_src['id'])['lifecycle'], 'quarantined')
        self.assertTrue(vp.get_template(t_src['id'])['split_pending_owner'])
        self.assertEqual(vp.status('p_src')['consent_count'], 1)
        self.assertEqual(vp.match(v_src, thresholds=th)['decision'], 'unknown')
        rebound = vp.bind(t_src['id'], 'p_src', by='owner', basis='owner confirmed after split')
        self.assertEqual(rebound['status'], 'confirmed')
        m_rebound = vp.match(v_src, thresholds=th)
        self.assertEqual(m_rebound['decision'], 'confirmed')
        self.assertEqual(m_rebound['person_id'], 'p_src')
        # second pair: proposal merge then privacy-delete target cascades to the source
        store.create_person(writer='owner', display_name='源乙', person_id='p_src2', basis='owner')
        store.create_person(writer='owner', display_name='目标乙', person_id='p_tgt2', basis='owner')
        v2 = vec(0, 1, 0, 0)
        c2 = vp.record_consent('p_src2', scope=('enroll',))
        t2 = vp.enroll('p_src2', v2, consent_id=c2['id'])
        npy2 = Path(vp.templates_dir) / (t2['id'] + '.npy')
        prop2 = store.propose_merge(['p_src2'], 'p_tgt2', writer='agent', basis='dup')
        store.decide_proposal(prop2['payload']['proposal_id'], accept=True, writer='owner', basis='ok')
        vp.sync_with_ledger(store)
        self.assertEqual(vp.get_template(t2['id'])['person_id'], 'p_tgt2')
        secret_reason = '删除目标 隐私姓名乙'
        store.delete_person('p_tgt2', writer='owner', basis='privacy', reason=secret_reason)
        snap = store.read_snapshot()
        self.assertEqual(snap['persons']['p_tgt2']['status'], 'deleted')
        self.assertEqual(snap['persons']['p_src2']['status'], 'deleted')
        # delete_person notifies custody; the sweep must remove the moved .npy and both persons
        vp2 = VoiceprintCustody(root)
        res_del = vp2.sync_with_ledger(store)
        self.assertFalse(npy2.exists())
        m_deleted = vp2.match(v2, thresholds=th)
        self.assertEqual(m_deleted['decision'], 'unknown')
        self.assertIsNone(m_deleted['person_id'])
        for pid in ('p_tgt2', 'p_src2'):
            st = vp2.status(pid)
            self.assertTrue(st['tombstoned'])
            self.assertEqual(st['person_status'], 'deleted')
            self.assertEqual(st['template_count'], 0)
            self.assertEqual(st['consents'], [])
            self.assertNotIn('reason', st['tombstone'])
            self.assertEqual(st['tombstone']['biometric'], False)
        self.assertEqual(vp2.status('p_tgt2')['tombstone']['templates_deleted'], 1)
        self.assertEqual(vp2.status('p_src2')['tombstone']['templates_deleted'], 0)
        self.assertNotIn(secret_reason, json.dumps(vp2.status(), ensure_ascii=False))
        self.assertNotIn('隐私姓名乙', json.dumps(vp2.status(), ensure_ascii=False))
        self.assertNotIn(secret_reason, Path(vp2.ledger_path).read_text(encoding='utf-8'))
        # repeat sync is fully idempotent
        lines = Path(vp2.ledger_path).read_text(encoding='utf-8').splitlines()
        res_rep = vp2.sync_with_ledger(store)
        self.assertEqual(res_rep['processed'], 0)
        self.assertEqual(res_rep['reconciled'], [])
        self.assertEqual(len(Path(vp2.ledger_path).read_text(encoding='utf-8').splitlines()), len(lines))
        # direct probe path: merge proposal accepted then target deleted BEFORE any explicit sync
        store.create_person(writer='owner', display_name='源丙', person_id='p_src3', basis='owner')
        store.create_person(writer='owner', display_name='目标丙', person_id='p_tgt3', basis='owner')
        v3 = vec(0, 0, 0, 1)
        c3 = vp2.record_consent('p_src3', scope=('enroll',))
        t3 = vp2.enroll('p_src3', v3, consent_id=c3['id'])
        npy3 = Path(vp2.templates_dir) / (t3['id'] + '.npy')
        prop3 = store.propose_merge(['p_src3'], 'p_tgt3', writer='agent', basis='dup')
        store.decide_proposal(prop3['payload']['proposal_id'], accept=True, writer='owner', basis='ok')
        store.delete_person('p_tgt3', writer='owner', basis='privacy', reason='删除目标丙')
        vp3 = VoiceprintCustody(root)
        vp3.sync_with_ledger(store)
        self.assertFalse(npy3.exists())
        m3 = vp3.match(v3, thresholds=th)
        self.assertEqual(m3['decision'], 'unknown')
        self.assertIsNone(m3['person_id'])
        for pid in ('p_tgt3', 'p_src3'):
            st = vp3.status(pid)
            self.assertTrue(st['tombstoned'])
            self.assertEqual(st['person_status'], 'deleted')
            self.assertEqual(st['template_count'], 0)
            self.assertNotIn('reason', st['tombstone'])
        self.assertNotIn('删除目标丙', json.dumps(vp3.status(), ensure_ascii=False))
        self.assertNotIn('删除目标丙', Path(vp3.ledger_path).read_text(encoding='utf-8'))

    def test_snapshot_reconciliation_handles_merge_split_and_cascade_without_events(self):
        with tempfile.TemporaryDirectory(prefix='lysmor_vp_snap_') as root:
            vp = VoiceprintCustody(root)
            th = {'threshold': 0.75, 'margin_threshold': 0.15}
            v1 = basis(8, 1)
            c = vp.record_consent('p_s', scope=('enroll',))
            t = vp.enroll('p_s', v1, consent_id=c['id'])
            npy = Path(vp.templates_dir) / (t['id'] + '.npy')
            fake = FakeLedgerStore()
            fake.snapshot = {'schema_version': 1, 'revision': 1, 'persons': {
                'p_s': {'id': 'p_s', 'status': 'merged', 'merged_into': 'p_t'},
                'p_t': {'id': 'p_t', 'status': 'active', 'merged_into': None},
            }}
            res = vp.sync_with_ledger(fake)
            self.assertIn(t['id'], res['moved_templates'])
            self.assertEqual(vp.get_template(t['id'])['person_id'], 'p_t')
            self.assertEqual(vp.status('p_s')['person_status'], 'merged')
            self.assertEqual(vp.status('p_s')['merged_into'], 'p_t')
            self.assertEqual(vp.match(v1, thresholds=th)['person_id'], 'p_t')
            n1 = len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines())
            again = vp.sync_with_ledger(fake)
            self.assertEqual(again['reconciled'], [])
            self.assertEqual(again['processed'], 0)
            self.assertEqual(len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines()), n1)
            # snapshot reports the source active again (split) without any person.split event
            fake.snapshot['persons']['p_s'] = {'id': 'p_s', 'status': 'active', 'merged_into': None}
            fake.snapshot['revision'] = 2
            res_split = vp.sync_with_ledger(fake)
            self.assertIn('p_s', res_split['restored_persons'])
            self.assertIn(t['id'], res_split['quarantined_templates'])
            self.assertEqual(vp.status('p_s')['person_status'], 'active')
            self.assertEqual(vp.get_template(t['id'])['lifecycle'], 'quarantined')
            self.assertEqual(vp.status('p_s')['consent_count'], 1)
            self.assertEqual(vp.status('p_t')['consent_count'], 0)
            self.assertEqual(vp.match(v1, thresholds=th)['decision'], 'unknown')
            n2 = len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines())
            self.assertEqual(vp.sync_with_ledger(fake)['reconciled'], [])
            self.assertEqual(len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines()), n2)
            # cascading privacy tombstone appears only in the snapshot
            fake.snapshot['persons']['p_s'] = {'id': 'p_s', 'status': 'deleted',
                                               'deleted_at': '2026-12-18T00:00:00Z', 'merged_into': None}
            fake.snapshot['persons']['p_t'] = {'id': 'p_t', 'status': 'deleted',
                                               'deleted_at': '2026-12-18T00:00:00Z', 'merged_into': None}
            fake.snapshot['revision'] = 3
            res_del = vp.sync_with_ledger(fake)
            self.assertIn('p_s', res_del['deleted'])
            self.assertIn('p_t', res_del['deleted'])
            self.assertIn(t['id'], res_del['removed_templates'])
            self.assertFalse(npy.exists())
            for pid in ('p_s', 'p_t'):
                st = vp.status(pid)
                self.assertTrue(st['tombstoned'])
                self.assertEqual(st['person_status'], 'deleted')
                self.assertEqual(st['template_count'], 0)
                self.assertEqual(st['consents'], [])
                self.assertNotIn('reason', st['tombstone'])
            n3 = len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines())
            rep_del = vp.sync_with_ledger(fake)
            self.assertEqual(rep_del['deleted'], [])
            self.assertEqual(rep_del['reconciled'], [])
            self.assertEqual(len(Path(vp.ledger_path).read_text(encoding='utf-8').splitlines()), n3)

    def test_proposal_merge_split_resolvable_by_merge_id_alias(self):
        with tempfile.TemporaryDirectory(prefix='lysmor_vp_mid_') as root:
            vp = VoiceprintCustody(root)
            th = {'threshold': 0.75, 'margin_threshold': 0.15}
            v1 = basis(8, 2)
            c = vp.record_consent('p_s', scope=('enroll',))
            t = vp.enroll('p_s', v1, consent_id=c['id'])
            fake = FakeLedgerStore()
            fake.add('merge.proposed', {'proposal_id': 'mrgp_alias', 'source_ids': ['p_s'], 'target_id': 'p_t'})
            dec = fake.add('proposal.decided', {'proposal_id': 'mrgp_alias', 'decision': 'accepted'})
            fake.snapshot = {'schema_version': 1, 'revision': 2, 'persons': {
                'p_s': {'id': 'p_s', 'status': 'merged', 'merged_into': 'p_t'},
                'p_t': {'id': 'p_t', 'status': 'active', 'merged_into': None},
            }}
            res = vp.sync_with_ledger(fake)
            self.assertIn(t['id'], res['moved_templates'])
            self.assertEqual(vp.get_template(t['id'])['person_id'], 'p_t')
            merge_id = 'mrg_' + hashlib.sha256((dec['id'] + '|mrgp_alias').encode('utf-8')).hexdigest()[:12]
            fake.add('person.split', {'merge_event_id': merge_id, 'reason': 'split by merge id'})
            fake.snapshot['persons']['p_s'] = {'id': 'p_s', 'status': 'active', 'merged_into': None}
            fake.snapshot['revision'] = 3
            res2 = vp.sync_with_ledger(fake)
            self.assertIn('p_s', res2['restored_persons'])
            self.assertIn(t['id'], res2['quarantined_templates'])
            self.assertEqual(vp.get_template(t['id'])['lifecycle'], 'quarantined')
            self.assertEqual(vp.match(v1, thresholds=th)['decision'], 'unknown')

    # 18. alternate calibration sample formats
    # 17b. M-8: a global refusal withdraws call-notice derived per-person consents
    def test_global_refusal_revokes_notice_derived_person_consents_but_not_owner_grants(self):
        th = {'threshold': 0.9, 'margin_threshold': 0.2}
        for idx, neg_status in enumerate(('denied', 'refused', 'opted_out', 'withdrawn')):
            base = basis(8, idx)
            other = basis(8, idx, 7, 0.05)
            pid = 'p_notice_%d' % idx
            sess = 'call-sess-%d' % idx
            notice = self.vp.record_consent(None, status='no_objection', scope=('enroll',),
                                            method='room_notice', notice_ref='notice-%d' % idx,
                                            session_id=sess)
            person = self.vp.record_consent(pid, status='no_objection', scope=('enroll', 'auto_update'),
                                            method='room_notice', by='owner',
                                            notice_ref='notice-%d' % idx, session_id=sess)
            tpl = self.vp.enroll(pid, base, consent_id=person['id'], quality=0.98)
            self.assertEqual(self.vp.match(base, thresholds=th)['decision'], 'confirmed')
            self.assertTrue(self.vp.status(pid)['auto_learn_allowed'])
            # Global refusal for the same notice/session: both the global consent
            # and the notice-derived per-person consent are revoked.
            self.vp.record_consent(None, status=neg_status, scope=('enroll',),
                                   method='room_notice', notice_ref='notice-%d' % idx,
                                   session_id=sess)
            st = self.vp.status(pid)
            self.assertEqual(st['consent_status'], 'revoked')
            self.assertTrue(all(c['revoked'] for c in st['consents']))
            self.assertFalse(st['auto_update_consent'])
            self.assertFalse(st['auto_learn_allowed'])
            m = self.vp.match(base, thresholds=th)
            self.assertEqual(m['decision'], 'unknown')
            self.assertIsNone(m['person_id'])
            # consider_update on the old notice-derived template is rejected.
            upd = self.vp.consider_update(tpl['id'], base, quality=0.99, thresholds=th)
            self.assertFalse(upd['accepted'])
            self.assertFalse(upd['updated'])
            self.assertEqual(upd['reason'], 'no_auto_update_consent')
            upd_p = self.vp.consider_update(pid, base, quality=0.99, thresholds=th)
            self.assertFalse(upd_p['accepted'])
            self.assertEqual(upd_p['reason'], 'no_auto_update_consent')
            # Neither the old global notice nor the revoked person consent can be reused.
            with self.assertRaises(ConsentError):
                self.vp.enroll('p_reuse_g_%d' % idx, other, consent_id=notice['id'],
                               session_id=sess, writer='self', status='acquaintance',
                               bind='self_initial')
            with self.assertRaises(ConsentError):
                self.vp.enroll(pid, other, consent_id=person['id'])
            # Fresh explicit owner consent + rebind restores matching.
            fresh = self.vp.record_consent(pid, status='granted', scope=('enroll',),
                                           method='explicit_in_call')
            rebound = self.vp.bind(tpl['id'], pid, by='owner', basis='reconfirm',
                                   consent_id=fresh['id'])
            self.assertEqual(rebound['status'], 'confirmed')
            m2 = self.vp.match(base, thresholds=th)
            self.assertEqual(m2['decision'], 'confirmed')
            self.assertEqual(m2['person_id'], pid)
        # A global refusal without notice_ref/session revokes every notice-derived
        # per-person consent, but never explicit owner person-level grants.
        owner_vec = basis(8, 5)
        c_owner = self.vp.record_consent('p_owner_keep', status='granted',
                                         scope=('enroll', 'auto_update'),
                                         method='explicit_in_call')
        self.vp.enroll('p_owner_keep', owner_vec, consent_id=c_owner['id'], quality=0.98)
        c_call_confirm = self.vp.record_consent('p_owner_call', status='granted',
                                                scope=('enroll', 'auto_update'),
                                                method='owner_confirmed_in_call',
                                                notice_ref='notice-0', session_id='call-sess-0')
        self.vp.enroll('p_owner_call', basis(8, 6), consent_id=c_call_confirm['id'], quality=0.98)
        self.vp.record_consent(None, status='denied', scope=('enroll',), method='room_notice')
        st_owner = self.vp.status('p_owner_keep')
        self.assertEqual(st_owner['consent_status'], 'granted')
        self.assertFalse(st_owner['consents'][0]['revoked'])
        self.assertTrue(st_owner['auto_learn_allowed'])
        m_owner = self.vp.match(owner_vec, thresholds=th)
        self.assertEqual(m_owner['decision'], 'confirmed')
        self.assertEqual(m_owner['person_id'], 'p_owner_keep')
        st_call = self.vp.status('p_owner_call')
        self.assertEqual(st_call['consent_status'], 'granted')
        self.assertFalse(st_call['consents'][0]['revoked'])
        m_call = self.vp.match(basis(8, 6), thresholds=th)
        self.assertEqual(m_call['decision'], 'confirmed')
        self.assertEqual(m_call['person_id'], 'p_owner_call')
        for idx in range(4):
            meths = [(c['method'], c['revoked']) for c in self.vp.status('p_notice_%d' % idx)['consents']]
            self.assertIn(('room_notice', True), meths)
            self.assertIn(('explicit_in_call', False), meths)

    # 19b. L-2: consider_update(person_id) reports channel/model mismatch accurately
    def test_consider_update_person_id_reports_channel_mismatch_and_keeps_template(self):
        base = basis(6, 0)
        th = {'threshold': 0.9, 'margin_threshold': 0.2}
        c = self.vp.record_consent('p_chan', status='granted', scope=('enroll', 'auto_update'))
        tpl = self.vp.enroll('p_chan', base, consent_id=c['id'], quality=0.95, channel='phone')
        before_tpl = self.vp.get_template(tpl['id'])
        npy_path = Path(self.root) / 'state' / 'social' / 'voiceprints' / 'templates' / (tpl['id'] + '.npy')
        self.assertTrue(npy_path.exists())
        before_bytes = npy_path.read_bytes()
        r1 = self.vp.consider_update('p_chan', base, quality=0.99, channel='headset', thresholds=th)
        self.assertFalse(r1['accepted'])
        self.assertFalse(r1['updated'])
        self.assertEqual(r1['reason'], 'channel_mismatch')
        after_tpl = self.vp.get_template(tpl['id'])
        self.assertEqual({k: v for k, v in after_tpl.items() if k != 'last_used_at'},
                         {k: v for k, v in before_tpl.items() if k != 'last_used_at'})
        self.assertEqual(npy_path.read_bytes(), before_bytes)
        st = self.vp.status('p_chan')
        self.assertEqual(st['template_count'], 1)
        self.assertEqual(st['templates'][0]['lifecycle'], 'active')
        self.assertEqual(st['templates'][0]['version'], 1)
        self.assertEqual(self.vp.match(base, channel='phone', thresholds=th)['decision'], 'confirmed')
        r2 = self.vp.consider_update('p_chan', base, quality=0.99, model='other_model', thresholds=th)
        self.assertFalse(r2['accepted'])
        self.assertFalse(r2['updated'])
        self.assertEqual(r2['reason'], 'model_mismatch')
        after_tpl2 = self.vp.get_template(tpl['id'])
        self.assertEqual({k: v for k, v in after_tpl2.items() if k != 'last_used_at'},
                         {k: v for k, v in before_tpl.items() if k != 'last_used_at'})
        self.assertEqual(npy_path.read_bytes(), before_bytes)
        r3 = self.vp.consider_update(tpl['id'], base, quality=0.99, channel='headset', thresholds=th)
        self.assertFalse(r3['accepted'])
        self.assertEqual(r3['reason'], 'channel_mismatch')
        # Non-active targets still report target_not_active.
        c2 = self.vp.record_consent('p_arch', status='granted', scope=('enroll', 'auto_update'))
        t2 = self.vp.enroll('p_arch', basis(6, 1), consent_id=c2['id'], quality=0.95)
        self.vp.unbind(template_id=t2['id'], by='owner')
        r_arch = self.vp.consider_update('p_arch', basis(6, 1), quality=0.99, thresholds=th)
        self.assertFalse(r_arch['accepted'])
        self.assertEqual(r_arch['reason'], 'target_not_active')
        # Positive control: same channel is accepted and versions normally.
        r4 = self.vp.consider_update('p_chan', base, quality=0.99, channel='phone', thresholds=th)
        self.assertTrue(r4['accepted'])
        self.assertTrue(r4['updated'])
        self.assertEqual(r4['new_template']['version'], 2)
        self.assertEqual(r4['new_template']['channel'], 'phone')


    def test_calibrate_accepts_mapping_and_grouped_sample_formats(self):

        # mapping label -> list of embeddings
        mapping = {
            'alice': [basis(4, 0, 1, 0.1), basis(4, 0, 1, 0.15)],
            'bob': [basis(4, 1, 2, 0.1), basis(4, 1, 2, 0.15)],
        }
        res = self.vp.calibrate(mapping, model='m_map', model_version='1',
                                threshold=0.8, margin_threshold=0.2, provenance='mapping_fixture')
        self.assertEqual(res['sample_count'], 4)
        self.assertEqual(res['identity_count'], 2)

        self.vp.record_consent('alice')
        self.vp.enroll('alice', basis(4, 0, 1, 0.1), model='m_map', model_version='1')
        m = self.vp.match(basis(4, 0, 1, 0.1), model='m_map', model_version='1')
        self.assertEqual(m['decision'], 'confirmed')
        # grouped dict format
        with tempfile.TemporaryDirectory() as td:
            vp2 = VoiceprintCustody(td)
            samples = [
                {'person_id': 'a', 'embeddings': [basis(4, 2, 3, 0.1), basis(4, 2, 3, 0.15)]},
                {'person_id': 'b', 'embeddings': [basis(4, 3, 2, 0.1), basis(4, 3, 2, 0.15)]},
            ]
            res2 = vp2.calibrate(samples, model='m_grp', model_version='2', threshold=0.8,
                                 margin_threshold=0.2, provenance='grouped_fixture')
            self.assertEqual(res2['sample_count'], 4)
            self.assertTrue(Path(vp2.calibration_path).exists())



if __name__ == '__main__':
    unittest.main(verbosity=2)

    def test_calibrate_accepts_mapping_and_grouped_sample_formats(self):

        # mapping label -> list of embeddings
        mapping = {
            'alice': [basis(4, 0, 1, 0.1), basis(4, 0, 1, 0.15)],
            'bob': [basis(4, 1, 2, 0.1), basis(4, 1, 2, 0.15)],
        }
        res = self.vp.calibrate(mapping, model='m_map', model_version='1',
                                threshold=0.8, margin_threshold=0.2, provenance='mapping_fixture')
        self.assertEqual(res['sample_count'], 4)
        self.assertEqual(res['identity_count'], 2)

        self.vp.record_consent('alice')
        self.vp.enroll('alice', basis(4, 0, 1, 0.1), model='m_map', model_version='1')
        m = self.vp.match(basis(4, 0, 1, 0.1), model='m_map', model_version='1')
        self.assertEqual(m['decision'], 'confirmed')
        # grouped dict format
        with tempfile.TemporaryDirectory() as td:
            vp2 = VoiceprintCustody(td)
            samples = [
                {'person_id': 'a', 'embeddings': [basis(4, 2, 3, 0.1), basis(4, 2, 3, 0.15)]},
                {'person_id': 'b', 'embeddings': [basis(4, 3, 2, 0.1), basis(4, 3, 2, 0.15)]},
            ]
            res2 = vp2.calibrate(samples, model='m_grp', model_version='2', threshold=0.8,
                                 margin_threshold=0.2, provenance='grouped_fixture')
            self.assertEqual(res2['sample_count'], 4)
            self.assertTrue(Path(vp2.calibration_path).exists())



if __name__ == '__main__':
    unittest.main(verbosity=2)
