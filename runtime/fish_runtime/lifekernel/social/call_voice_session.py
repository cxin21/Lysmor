# -*- coding: utf-8 -*-
"""Call-time speaker identification / session orchestration over VoiceprintCustody + SocialStore.

Design: docs/design-social-profiles-and-network-2026-12-18.md §3.4 / §7 / §9
Contract: docs/design-social-implementation-contract-2026-12-18.md §5

This module never accepts raw audio, never runs model inference, and never
writes files itself.  The caller supplies in-memory utterance embeddings,
quality and a coarse temporary acoustic cluster id.  Only two existing public
storage APIs are used for persistence:

* SocialStore (ledger / provisional acquaintance cards / learned soft claims)
* VoiceprintCustody (consent metadata, templates + .npy vectors, versions)

The immediate in-call label is computed in memory before any persistence step
and persistence failures are captured in the returned result instead of being
raised into the call loop.  Default is OFF: enabled=False writes nothing.
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import json
import math
import os
import queue
import threading
import time
import uuid
from collections.abc import Iterable, Mapping

import numpy as np

from .errors import (
    AuthorityError as _SocialAuthorityError,
    NotFoundError as _SocialNotFoundError,
    ValidationError as _SocialValidationError,
)
from .resolve import resolve_address, resolve_owner
from .voiceprints import (
    AuthorityError as _VoiceprintAuthorityError,
    ConsentError,
    CustodyError,
    NotFoundError as _VoiceprintNotFoundError,
    ValidationError as VoiceprintValidationError,
    VoiceprintCustody,
)


class AuthorityError(_VoiceprintAuthorityError, _SocialAuthorityError):
    """Caller lacks owner authority (catchable as either module's AuthorityError)."""


class NotFoundError(_VoiceprintNotFoundError, _SocialNotFoundError):
    """Referenced person/template does not exist (catchable from either hierarchy)."""


class ValidationError(VoiceprintValidationError, _SocialValidationError):
    """Invalid input for an owner/session operation (catchable from either hierarchy)."""

__all__ = [
    'CallVoiceSession',
    'CallVoiceSessionError',
    'SessionDisabledError',
    'ConsentPolicyError',
    'AuthorityError',
    'ConsentError',
    'CustodyError',
    'NotFoundError',
    'ValidationError',
    'VoiceprintValidationError',
    'normalize_consent_policy',
    'NEUTRAL_TEXT',
    'DISABLED_TEXT',
]

NEUTRAL_TEXT = '另一位声音'
DISABLED_TEXT = '未开启识人'
DEFAULT_ACQUAINTANCE_NAME = '初识的客人'
DEFAULT_MODEL = 'wespeaker_resnet34'

_ALLOWED_NOTICE_METHODS = {
    'room_notice', 'in_call_notice', 'in_call_notified', 'call_notice',
    'notice', 'notified', 'in_call_informed', 'in_call_announcement',
    'explicit_in_call',
}
_ALLOWED_SESSION_SCOPES = {'enroll', 'auto_update', 'match'}
_NEGATIVE_CONSENT = {
    'denied', 'declined', 'refused', 'objected', 'withdrawn', 'revoked',
    'opt_out', 'opted_out', 'optout',
}
_POSITIVE_CONSENT = {
    'granted', 'no_objection', 'not_objected', 'notified_no_objection',
    'informed_no_objection', 'notified',
}
# Serialises lightweight custody-ledger snapshots.  Write paths keep their own
# custody file lock; this lock only protects concurrent readers.
_CUSTODY_SCAN_LOCK = threading.RLock()
_ALLOWED_OBSERVATION_FIELDS = {'recent', 'impression'}
_EXCLUDED_FLAGS = (
    'excluded', 'is_excluded', 'mixed', 'is_mixed', 'multi_speaker',
    'multiple_speakers', 'music', 'has_music', 'is_music', 'overlap',
    'is_overlap', 'echo', 'is_echo', 'tts', 'is_tts', 'self_tts', 'noise',
    'noisy',
)
_EXCLUDED_TOKENS = {
    'excluded', 'mixed', 'music', 'overlap', 'echo', 'tts', 'noise', 'noisy',
    'unusable', 'multi_speaker', 'multiple_speakers',
}
_CLUSTER_REFUSAL_KEYS = (
    'opt_out_clusters', 'refused_clusters', 'objected_clusters',
    'cluster_opt_out', 'opt_out_cluster_ids', 'opt_out_speaker_clusters',
    'opted_out_clusters',
)
_PARTICIPANT_REFUSAL_KEYS = (
    'opt_out_participants', 'refused_participants', 'objected_participants',
    'participant_opt_out', 'opt_out_participant_ids', 'opt_out_people',
    'opted_out_participants',
)


class CallVoiceSessionError(Exception):
    """Base error for the call-time session orchestration layer."""


class SessionDisabledError(CallVoiceSessionError):
    """A persistent/owner action was attempted while the feature is off or unconsented."""


class ConsentPolicyError(CallVoiceSessionError):
    """The call notice / refusal policy is missing or malformed."""


# ---------------------------------------------------------------------------
# small pure helpers
# ---------------------------------------------------------------------------

def _truthy(value):
    if value is None or value is False:
        return False
    if isinstance(value, str):
        return value.strip().lower() not in ('', 'false', '0', 'no', 'none', 'null')
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return value != 0
    if isinstance(value, (list, tuple, set, dict)):
        return len(value) > 0
    return bool(value)


def _find_audio_field(value, prefix=''):
    """Return the path of any audio/pcm/wav-like key, or None.

    Audio fields are rejected outright; embeddings are numeric arrays and are
    never traversed.  The check is recursive over plain mappings/sequences so
    nested metadata cannot smuggle audio bytes in either.
    """
    if isinstance(value, Mapping):
        for key, val in value.items():
            key_text = str(key)
            low = key_text.lower()
            path = (prefix + '.' + key_text) if prefix else key_text
            if any(tok in low for tok in ('audio', 'pcm', 'wav')):
                return path
            if isinstance(val, (Mapping, list, tuple)):
                found = _find_audio_field(val, path)
                if found:
                    return found
    elif isinstance(value, (list, tuple)):
        for idx, item in enumerate(value):
            if isinstance(item, (Mapping, list, tuple)):
                found = _find_audio_field(item, '%s[%d]' % (prefix, idx))
                if found:
                    return found
    return None


def _collect_strings(value, target):
    if isinstance(value, str):
        if value.strip():
            target.add(value.strip())
    elif isinstance(value, Mapping):
        for key, val in value.items():
            if isinstance(key, str) and key.strip():
                if val is None or val is True:
                    target.add(key.strip())
                elif isinstance(val, str) and val.strip().lower() in (
                    'opt_out', 'opted_out', 'optout', 'refused', 'denied',
                    'objected', 'withdrawn', 'revoked', 'true', '1', 'yes',
                ):
                    target.add(key.strip())
                elif isinstance(val, Mapping):
                    flag = any(_truthy(val.get(k)) for k in (
                        'opt_out', 'opted_out', 'optout', 'refused', 'objected',
                        'withdrawn',
                    ) if k in val)
                    status = str(val.get('status') or val.get('consent_status') or '').strip().lower()
                    if flag or status in _NEGATIVE_CONSENT:
                        target.add(key.strip())
                    else:
                        _collect_strings(val, target)
                elif isinstance(val, (list, tuple, set)):
                    _collect_strings(val, target)
    elif isinstance(value, (list, tuple, set)):
        for item in value:
            _collect_strings(item, target)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        target.add(str(value))


def _parse_flag_mapping(value, target):
    """Collect participant ids marked as opted-out in a participants mapping/list."""
    if isinstance(value, Mapping):
        for key, val in value.items():
            if isinstance(val, bool):
                if val:
                    target.add(str(key).strip())
            elif isinstance(val, str):
                if val.strip().lower() in (
                    'opt_out', 'opted_out', 'optout', 'refused', 'denied',
                    'objected', 'withdrawn', 'revoked',
                ):
                    target.add(str(key).strip())
            elif isinstance(val, Mapping):
                flag = any(_truthy(val.get(k)) for k in (
                    'opt_out', 'opted_out', 'optout', 'refused', 'objected',
                    'withdrawn',
                ) if k in val)
                if flag or str(val.get('status') or val.get('consent_status') or '').strip().lower() in _NEGATIVE_CONSENT:
                    target.add(str(key).strip())
    elif isinstance(value, (list, tuple, set)):
        for item in value:
            if isinstance(item, Mapping):
                ident = item.get('id') or item.get('participant_id') or item.get('person_id') or item.get('cluster') or item.get('speaker_cluster')
                if ident is None:
                    continue
                flag = any(_truthy(item.get(k)) for k in (
                    'opt_out', 'opted_out', 'optout', 'refused', 'objected',
                    'withdrawn',
                ) if k in item)
                status = str(item.get('status') or item.get('consent_status') or '').strip().lower()
                if flag or status in _NEGATIVE_CONSENT:
                    target.add(str(ident).strip())
            # Plain string entries in a participants roster are not refusals;
            # only explicit flags / negative statuses mark someone opted out.


def normalize_consent_policy(policy):
    """Validate and normalise a call-notice consent policy.

    Accepted shape (flat, or nested under room_notice/notice/consent):

        {
          'method': 'room_notice',
          'notice_ref': 'notice-2026-12-18-call-1',
          'notice_version': 'v1',              # optional but recommended
          'scope': ['enroll', 'auto_update'],  # enroll required for new cards
          'opt_out': ['p_...', 'A'],           # participants/clusters who refused
          'opt_out_participants': [...],       # optional explicit split
          'opt_out_clusters': [...],           # optional explicit split
        }

    Raises ConsentPolicyError when the policy cannot authorise a call-time
    notice-based voiceprint workflow.
    """
    if not isinstance(policy, Mapping):
        raise ConsentPolicyError('consent_policy must be a mapping')
    flat = dict(policy)
    for key in ('room_notice', 'notice', 'call_notice', 'consent'):
        nested = policy.get(key)
        if isinstance(nested, Mapping):
            for nk, nv in nested.items():
                flat.setdefault(nk, nv)
    if isinstance(flat.get('room_notice'), Mapping):
        for nk, nv in flat['room_notice'].items():
            flat.setdefault(nk, nv)

    method_raw = flat.get('method') or flat.get('consent_method') or flat.get('notice_method') or 'room_notice'
    if not isinstance(method_raw, str) or not method_raw.strip():
        raise ConsentPolicyError('consent policy method must be a non-empty string')
    method = method_raw.strip().lower()
    if method not in _ALLOWED_NOTICE_METHODS:
        raise ConsentPolicyError('consent policy method must be a call notice method (e.g. room_notice)')

    notice_ref_raw = flat.get('notice_ref')
    if notice_ref_raw is None:
        notice_ref_raw = flat.get('notice_id') or flat.get('notice_reference')
    notice_version_raw = None
    for key in ('notice_version', 'notice_text_version', 'text_version', 'version'):
        if flat.get(key) is not None:
            notice_version_raw = flat.get(key)
            break
    notice_ref = None
    if isinstance(notice_ref_raw, str) and notice_ref_raw.strip():
        notice_ref = notice_ref_raw.strip()
    elif notice_ref_raw is not None and not isinstance(notice_ref_raw, (dict, list, tuple, set, bool)):
        notice_ref = str(notice_ref_raw).strip() or None
    notice_version = ''
    if notice_version_raw is not None:
        if isinstance(notice_version_raw, (dict, list, tuple, set, bool)):
            raise ConsentPolicyError('notice_version must be a string/number')
        notice_version = str(notice_version_raw).strip()
    if not notice_ref:
        if notice_version:
            notice_ref = 'notice_version:' + notice_version
        else:
            raise ConsentPolicyError('consent policy needs notice_ref or a notice text version')

    scope_raw = flat.get('scope')
    if scope_raw is None:
        scope_raw = flat.get('scopes') or flat.get('purposes')
    if scope_raw is None:
        raise ConsentPolicyError('consent policy needs scope')
    if isinstance(scope_raw, str):
        scope_items = [part.strip().lower() for part in scope_raw.replace(';', ',').split(',') if part.strip()]
    elif isinstance(scope_raw, Iterable) and not isinstance(scope_raw, (Mapping, bytes, bytearray)):
        scope_items = []
        for item in scope_raw:
            if not isinstance(item, str):
                raise ConsentPolicyError('scope entries must be strings')
            token = item.strip().lower()
            if token:
                scope_items.append(token)
    else:
        raise ConsentPolicyError('scope must be a string or iterable of strings')
    scope = []
    for token in scope_items:
        if token not in _ALLOWED_SESSION_SCOPES:
            raise ConsentPolicyError('unknown consent scope: %s' % token)
        if token not in scope:
            scope.append(token)
    if not (set(scope) & {'enroll', 'auto_update'}):
        raise ConsentPolicyError('scope must include enroll and/or auto_update')

    opt_out_participants = set()
    opt_out_clusters = set()

    def _parse_opt_out_value(key, value):
        if value is None:
            return
        if key in _CLUSTER_REFUSAL_KEYS:
            _collect_strings(value, opt_out_clusters)
            return
        if key in _PARTICIPANT_REFUSAL_KEYS:
            _collect_strings(value, opt_out_participants)
            return
        if key in ('opt_out', 'opted_out', 'optout', 'opt_out_ids', 'opt_out_list'):
            if isinstance(value, Mapping):
                for subkey, subval in value.items():
                    low = str(subkey).strip().lower()
                    if low in ('participants', 'participant_ids', 'people', 'persons', 'participant'):
                        _collect_strings(subval, opt_out_participants)
                    elif low in ('clusters', 'cluster_ids', 'speakers', 'speaker_clusters', 'cluster'):
                        _collect_strings(subval, opt_out_clusters)
                    else:
                        _parse_flag_mapping(value, opt_out_participants)
                        return
            else:
                # A flat set of refused participants/cluster ids: checked against
                # both ids during processing, so this stays unambiguous.
                _collect_strings(value, opt_out_participants)
                _collect_strings(value, opt_out_clusters)
            return
        if key in ('refused', 'objected', 'refused_ids'):
            if isinstance(value, Mapping):
                for subkey, subval in value.items():
                    low = str(subkey).strip().lower()
                    if 'cluster' in low:
                        _collect_strings(subval, opt_out_clusters)
                    else:
                        _collect_strings(subval, opt_out_participants)
            else:
                _collect_strings(value, opt_out_participants)
                _collect_strings(value, opt_out_clusters)
            return
        if key == 'participants':
            _parse_flag_mapping(value, opt_out_participants)
            return

    for key in list(flat.keys()):
        if key in ('opt_out', 'opted_out', 'optout', 'opt_out_ids', 'opt_out_list', 'participants') or key in _CLUSTER_REFUSAL_KEYS or key in _PARTICIPANT_REFUSAL_KEYS or key in ('refused', 'refused_ids', 'objected'):
            _parse_opt_out_value(key, flat.get(key))
    for key in _CLUSTER_REFUSAL_KEYS:
        if key in flat:
            _collect_strings(flat.get(key), opt_out_clusters)
    for key in _PARTICIPANT_REFUSAL_KEYS:
        if key in flat:
            _collect_strings(flat.get(key), opt_out_participants)

    custom_evidence = []
    if flat.get('evidence') is not None:
        ev = flat.get('evidence')
        if isinstance(ev, (list, tuple)):
            custom_evidence = copy.deepcopy(list(ev))
        else:
            custom_evidence = [copy.deepcopy(ev)]
    # ensure evidence is JSON serialisable early
    try:
        json.dumps(custom_evidence, ensure_ascii=False, allow_nan=False)
    except Exception as exc:
        raise ConsentPolicyError('consent policy evidence is not JSON-serialisable: %s' % exc)

    return {
        'method': method,
        'notice_ref': notice_ref,
        'notice_version': notice_version,
        'scope': scope,
        'opt_out_participants': opt_out_participants,
        'opt_out_clusters': opt_out_clusters,
        'evidence': custom_evidence,
    }


def _normalize_embedding(value):
    if value is None or isinstance(value, (str, bytes, bytearray, Mapping)):
        raise ValueError('embedding must be a numeric vector')
    try:
        raw = np.asarray(value)
    except Exception as exc:
        raise ValueError('embedding is not a valid vector: %s' % exc)
    if raw.dtype.kind not in ('f', 'i', 'u'):
        raise ValueError('embedding must contain numeric values')
    if raw.ndim != 1 or raw.size == 0:
        raise ValueError('embedding must be a non-empty 1-D vector')
    arr = raw.astype(np.float64, copy=True)
    if not np.all(np.isfinite(arr)):
        raise ValueError('embedding contains NaN or infinity')
    norm = float(np.linalg.norm(arr))
    if not math.isfinite(norm) or norm <= 1e-8:
        raise ValueError('embedding has zero or near-zero norm')
    arr = arr / norm
    out = arr.astype(np.float32)
    n32 = float(np.linalg.norm(out.astype(np.float64)))
    if not math.isfinite(n32) or n32 <= 1e-8:
        raise ValueError('embedding cannot be normalised')
    if abs(n32 - 1.0) > 1e-7:
        out = (out.astype(np.float64) / n32).astype(np.float32)
    return out


def _cosine(a, b):
    score = float(np.dot(np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)))
    return max(-1.0, min(1.0, score))


def _normalize_quality(value):
    if value is None:
        raise ValueError('quality is required')
    if isinstance(value, bool):
        raise ValueError('quality must be numeric')
    if isinstance(value, (int, float)):
        val = float(value)
    elif isinstance(value, Mapping):
        val = None
        for key in ('score', 'quality', 'value', 'confidence'):
            cand = value.get(key)
            if isinstance(cand, (int, float)) and not isinstance(cand, bool):
                val = float(cand)
                break
        if val is None:
            raise ValueError('quality mapping needs a numeric score/quality value')
    else:
        raise ValueError('quality must be a number in [0, 1] or a mapping with score')
    if not math.isfinite(val) or val < 0.0 or val > 1.0:
        raise ValueError('quality must be within [0, 1]')
    return val


def _normalize_duration(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError('duration_ms must be numeric')
    val = float(value)
    if not math.isfinite(val) or val < 0:
        raise ValueError('duration_ms must be a non-negative finite number')
    return val


def _norm_model(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError('model must be a non-empty string')
    return value.strip()


def _norm_version(value):
    if value is None:
        return ''
    if isinstance(value, bool):
        raise ValueError('model_version must be a string')
    if isinstance(value, (str, int, float)):
        return str(value).strip()
    raise ValueError('model_version must be a string')


def _norm_channel(value):
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        raise ValueError('channel must be a non-empty string')
    return value.strip()


def _norm_cluster(value):
    if value is None:
        return None
    if isinstance(value, str):
        text = value.strip()
        return text or None
    raise ValueError('speaker_cluster must be a non-empty string or None')


def _channels_compatible(a, b):
    a = (a or 'default').strip().lower()
    b = (b or 'default').strip().lower()
    if a == b:
        return True
    return a in ('default', 'any', '') or b in ('default', 'any', '')


def _excluded_reason(utterance):
    for key in _EXCLUDED_FLAGS:
        if key in utterance and _truthy(utterance.get(key)):
            return key
    for key in ('usable', 'is_speech', 'speech'):
        if key in utterance and utterance.get(key) is False:
            return key
    for key in ('excluded_reason', 'filter_reason', 'quality_reason', 'status',
                'kind', 'segment_type', 'segment_kind', 'reason'):
        val = utterance.get(key)
        if isinstance(val, str) and val.strip():
            low = val.strip().lower()
            if any(tok in low for tok in _EXCLUDED_TOKENS):
                return '%s=%s' % (key, val.strip())
    for key in ('tags', 'flags'):
        val = utterance.get(key)
        if isinstance(val, str) and val.strip():
            low = val.strip().lower()
            if any(tok in low for tok in _EXCLUDED_TOKENS):
                return '%s=%s' % (key, val.strip())
        elif isinstance(val, (list, tuple, set)):
            for item in val:
                if isinstance(item, str) and item.strip().lower() in _EXCLUDED_TOKENS:
                    return '%s=%s' % (key, item.strip())
    return None


def _now_session_stats():
    return {
        'utterances': 0,
        'qualified': 0,
        'disabled': 0,
        'invalid_policy': 0,
        'unqualified': 0,
        'audio_rejected': 0,
        'opt_out': 0,
        'matched': 0,
        'provisional': 0,
        'ambiguous': 0,
        'pending': 0,
        'unknown': 0,
        'uncalibrated': 0,
        'updates': 0,
        'updates_rejected': 0,
        'update_errors': 0,
        'rejections': 0,
        'quarantined_templates': 0,
        'confirmations': 0,
        'cards_created': 0,
        'templates_enrolled': 0,
        'observations': 0,
        'inconsistent_samples': 0,
        'errors': 0,
        'ended': 0,
    }


def _policy_refuses_globally(raw_policy):
    """True when the call policy itself says the room notice was refused."""
    if not isinstance(raw_policy, Mapping):
        return False
    layers = [raw_policy]
    for key in ('room_notice', 'notice', 'call_notice', 'consent'):
        nested = raw_policy.get(key)
        if isinstance(nested, Mapping):
            layers.append(nested)
    for layer in layers:
        for key in ('global_denied', 'all_opted_out', 'notice_denied', 'consent_denied'):
            if _truthy(layer.get(key)):
                return True
        for key in ('status', 'consent_status', 'notice_status', 'global_consent_status'):
            val = layer.get(key)
            if isinstance(val, str) and val.strip().lower() in _NEGATIVE_CONSENT:
                return True
    return False


def _policy_notice_text(raw_policy):
    """Extract the exact notice text carried by a call consent policy."""
    if not isinstance(raw_policy, Mapping):
        return ''
    layers = [raw_policy]
    for key in ('room_notice', 'notice', 'call_notice', 'consent'):
        nested = raw_policy.get(key)
        if isinstance(nested, Mapping):
            layers.append(nested)
            for nk in ('room_notice', 'notice', 'call_notice', 'consent'):
                deeper = nested.get(nk)
                if isinstance(deeper, Mapping):
                    layers.append(deeper)
    for layer in layers:
        val = layer.get('notice_text')
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ''


# ---------------------------------------------------------------------------
# session
# ---------------------------------------------------------------------------

class CallVoiceSession:
    """Per-call in-memory speaker labels + consent-gated async learning."""

    def __init__(self, store, custody, session_id=None, enabled=False, consent_policy=None, *,
                 min_duration_ms=800, min_quality=0.6, min_samples=2,
                 consistency_threshold=0.65, thresholds=None, model=DEFAULT_MODEL,
                 model_version='', channel=None,
                 acquaintance_name=DEFAULT_ACQUAINTANCE_NAME,
                 auto_update=True, min_update_quality=None, weak_match_window=0.15,
                 max_pending_samples=8, **kwargs):
        if store is None or custody is None:
            raise CallVoiceSessionError('store and custody are required')
        # tolerate a few natural keyword aliases for tunables
        if 'min_duration' in kwargs and min_duration_ms == 800:
            min_duration_ms = kwargs.pop('min_duration')
        if 'quality_threshold' in kwargs and min_quality == 0.6:
            min_quality = kwargs.pop('quality_threshold')
        if 'temp_name' in kwargs and acquaintance_name == DEFAULT_ACQUAINTANCE_NAME:
            acquaintance_name = kwargs.pop('temp_name')
        if 'provisional_name' in kwargs and acquaintance_name == DEFAULT_ACQUAINTANCE_NAME:
            acquaintance_name = kwargs.pop('provisional_name')
        if session_id is None:
            session_id = 'cvs_' + uuid.uuid4().hex[:12]
        if not isinstance(session_id, str) or not session_id.strip():
            raise CallVoiceSessionError('session_id must be a non-empty string')
        self.store = store
        self.custody = custody
        self.session_id = session_id.strip()
        self.enabled = bool(enabled)
        self.consent_policy = copy.deepcopy(dict(consent_policy)) if isinstance(consent_policy, Mapping) else consent_policy

        try:
            if isinstance(min_duration_ms, bool) or not isinstance(min_duration_ms, (int, float)) or not math.isfinite(float(min_duration_ms)) or float(min_duration_ms) < 0:
                raise ValueError('min_duration_ms must be a non-negative number')
            self.min_duration_ms = float(min_duration_ms)
            self.min_quality = _normalize_quality(min_quality)
            if isinstance(min_samples, bool) or not isinstance(min_samples, int) or min_samples < 1:
                raise ValueError('min_samples must be a positive integer')
            self.min_samples = min_samples
            if isinstance(consistency_threshold, bool) or not isinstance(consistency_threshold, (int, float)) or not (-1.0 <= float(consistency_threshold) <= 1.0):
                raise ValueError('consistency_threshold must be within [-1, 1]')
            self.consistency_threshold = float(consistency_threshold)
            if isinstance(weak_match_window, bool) or not isinstance(weak_match_window, (int, float)) or float(weak_match_window) < 0:
                raise ValueError('weak_match_window must be non-negative')
            self.weak_match_window = float(weak_match_window)
            if isinstance(max_pending_samples, bool) or not isinstance(max_pending_samples, int) or max_pending_samples < 1:
                raise ValueError('max_pending_samples must be a positive integer')
            self.max_pending_samples = max_pending_samples
            self.min_update_quality = self.min_quality if min_update_quality is None else _normalize_quality(min_update_quality)
            if thresholds is not None:
                if not isinstance(thresholds, Mapping) or 'threshold' not in thresholds:
                    raise ValueError('thresholds must be a mapping with threshold')
                # copy the minimal override; custody validates numeric ranges
                self.thresholds = copy.deepcopy(dict(thresholds))
            else:
                self.thresholds = None
            self.model = _norm_model(model)
            self.model_version = _norm_version(model_version)
            self.channel = _norm_channel(channel)
            if not isinstance(acquaintance_name, str) or not acquaintance_name.strip():
                raise ValueError('acquaintance_name must be a non-empty string')
            self.acquaintance_name = acquaintance_name.strip()
        except (ValueError, TypeError) as exc:
            raise CallVoiceSessionError(str(exc)) from exc

        self.auto_update = bool(auto_update)
        self.policy = None
        self.policy_error = None
        if consent_policy is not None:
            try:
                self.policy = normalize_consent_policy(consent_policy)
            except ConsentPolicyError as exc:
                self.policy_error = str(exc)

        self._ended = False
        self._clusters = {}
        self._stats = _now_session_stats()
        self._consent_id = None
        self._session_nonce = uuid.uuid4().hex
        self._last_summary = None
        # Async persistence worker (M-2): only persistence jobs touch custody
        # writes / ledger writes, so the immediate label path never waits on
        # them.  The worker is a daemon thread started lazily on first job.
        self._raw_consent_policy = copy.deepcopy(consent_policy) if isinstance(consent_policy, Mapping) else None
        self._notice_text = _policy_notice_text(self._raw_consent_policy)
        self._policy_denied = _policy_refuses_globally(self._raw_consent_policy)
        self._queue = queue.Queue()
        self._pending_cond = threading.Condition()
        self._pending_jobs = []
        self._pending_count = 0
        self._completed_jobs = 0
        self._worker_lock = threading.RLock()
        self._worker_thread = None
        self._closed = False
        self._async_errors = []
        # Immutable snapshots of async job outcomes, keyed by utterance_id.
        # Worker results never mutate the dicts already returned to callers.
        self._outcomes = {}
        # Caller-facing snapshots from process_utterance(), reconciled only inside
        # explicit flush_pending() calls for legacy callers. Worker threads never
        # touch these objects.
        self._public_results = {}
        # extra unknown keyword options are deliberately tolerated (forward compat)
        self._extra_config = dict(kwargs)

    # ------------------------------------------------------------------ policy / gates
    @property
    def effective_enabled(self):
        return bool(self.enabled and self.policy is not None and not self._ended
                    and not self._policy_denied and not self._globally_denied())

    @property
    def persistence_enabled(self):
        return self.effective_enabled

    def _require_persistence(self, action='operation'):
        if self._ended:
            raise CallVoiceSessionError('call session %s has ended' % self.session_id)
        if not self.enabled:
            raise SessionDisabledError('call-time identification is disabled; %s is not allowed' % action)
        if self.policy is None:
            raise SessionDisabledError('a valid call-notice consent policy is required; %s is not allowed' % action)
        if self._policy_denied or self._globally_denied():
            raise SessionDisabledError('call notice consent was denied; %s is not allowed' % action)

    def _scan_custody_consents(self):
        """Lightweight, lock-guarded snapshot of custody consent records.

        Ignores malformed/partial lines so an append in progress never breaks
        the immediate call path.  Applies consent.revoked and person deletion
        events in ledger order.
        """
        consents = {}
        revoked_ids = set()
        deleted_ids = set()
        ledger = getattr(self.custody, 'ledger_path', None)
        if not isinstance(ledger, str) or not os.path.exists(ledger):
            return consents, revoked_ids, deleted_ids
        try:
            with _CUSTODY_SCAN_LOCK:
                with open(ledger, 'r', encoding='utf-8', errors='replace') as fh:
                    lines = fh.readlines()
        except OSError:
            return consents, revoked_ids, deleted_ids
        for line in lines:
            line = line.strip()
            if not line:
                continue
            try:
                ev = json.loads(line)
            except Exception:
                continue
            if not isinstance(ev, Mapping):
                continue
            kind = ev.get('kind')
            payload = ev.get('payload')
            if not isinstance(payload, Mapping):
                continue
            if kind == 'consent.recorded':
                consent = payload.get('consent')
                if isinstance(consent, Mapping):
                    cid = consent.get('id') or consent.get('consent_id')
                    if isinstance(cid, str) and cid:
                        consents[cid] = dict(consent)
            elif kind == 'consent.revoked':
                cid = payload.get('consent_id')
                if isinstance(cid, str) and cid:
                    revoked_ids.add(cid)
                    rec = consents.get(cid)
                    if isinstance(rec, dict):
                        rec['revoked'] = True
                        if not rec.get('previous_status'):
                            rec['previous_status'] = rec.get('status')
                        rec['status'] = 'revoked'
            elif kind in ('person.voiceprints_deleted', 'ledger.person_deleted'):
                ids = payload.get('consent_ids')
                if isinstance(ids, (list, tuple)):
                    for cid in ids:
                        if isinstance(cid, str) and cid:
                            consents.pop(cid, None)
                            deleted_ids.add(cid)
        for cid in revoked_ids:
            rec = consents.get(cid)
            if isinstance(rec, dict):
                rec['revoked'] = True
                if not rec.get('previous_status'):
                    rec['previous_status'] = rec.get('status')
                rec['status'] = 'revoked'
        return consents, revoked_ids, deleted_ids

    def _consent_record_usable(self, consent, *, revoked=False):
        """True iff consent is a live global notice consent for this session."""
        if not isinstance(consent, Mapping) or revoked:
            return False
        if consent.get('revoked') or consent.get('deleted'):
            return False
        st = str(consent.get('status') or '').strip().lower()
        if st not in _POSITIVE_CONSENT:
            return False
        p = self.policy
        if not isinstance(p, Mapping):
            return False
        if consent.get('person_id') is not None:
            return False
        if consent.get('notice_ref') != p.get('notice_ref'):
            return False
        csid = consent.get('session_id') or consent.get('call_id')
        if csid != self.session_id:
            return False
        if 'enroll' in (p.get('scope') or []) and 'enroll' not in (consent.get('scope') or []):
            return False
        now_dt = datetime.datetime.now(datetime.timezone.utc)
        for key in ('valid_until', 'expires_at'):
            raw = consent.get(key)
            if raw is None or raw == '':
                continue
            try:
                text = str(raw).strip()
                if text.endswith('Z') or text.endswith('z'):
                    text = text[:-1] + '+00:00'
                dt = datetime.datetime.fromisoformat(text)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=datetime.timezone.utc)
                dt = dt.astimezone(datetime.timezone.utc)
            except Exception:
                return False
            if now_dt >= dt:
                return False
        return True

    def _globally_denied(self):
        """True once a matching global notice refusal/revocation exists.

        Reads an append-only custody snapshot without taking the custody write
        lock, so it is safe to call from the immediate path.  A later global
        refusal or consent.revoked event withdraws this session's notice
        consentability; the session then suppresses all further persistence.
        """
        if self._policy_denied:
            return True
        p = self.policy
        notice_ref = p.get('notice_ref') if isinstance(p, Mapping) else None
        consents, revoked_ids, deleted_ids = self._scan_custody_consents()
        for cid, consent in consents.items():
            if not isinstance(consent, Mapping):
                continue
            if consent.get('person_id') is not None:
                continue
            status = str(consent.get('status') or '').strip().lower()
            revoked = bool(consent.get('revoked') or consent.get('deleted') or cid in revoked_ids)
            if not revoked and status not in _NEGATIVE_CONSENT:
                continue
            cref = consent.get('notice_ref')
            csid = consent.get('session_id') or consent.get('call_id')
            if cref is None and csid is None:
                return True
            if cref is not None and notice_ref is not None:
                # Both identify a notice instance. A reused call_id with a new
                # per-open nonce notice_ref must not inherit the old refusal.
                if cref == notice_ref:
                    return True
            else:
                if csid is not None and csid == self.session_id:
                    return True
                if cref is not None and notice_ref is not None and cref == notice_ref:
                    return True
        if self._consent_id is not None:
            if self._consent_id in revoked_ids or self._consent_id in deleted_ids:
                return True
            rec = consents.get(self._consent_id)
            if isinstance(rec, Mapping) and not self._consent_record_usable(
                    rec, revoked=self._consent_id in revoked_ids):
                return True
        return False

    def _ensure_consent(self):
        self._require_persistence('consent')
        if self._policy_denied or self._globally_denied():
            raise CallVoiceSessionError('call notice consent was denied; persistence is disabled for this session')
        if self._consent_id is not None:
            cid = self._consent_id
            consents, revoked_ids, deleted_ids = self._scan_custody_consents()
            rec = consents.get(cid)
            if (cid in revoked_ids or cid in deleted_ids or not isinstance(rec, Mapping)
                    or not self._consent_record_usable(rec, revoked=cid in revoked_ids)):
                raise CallVoiceSessionError('call notice consent %s is no longer valid for this session' % cid)
            return cid
        p = self.policy
        # A global person_id=None notice may only authorise the initial
        # self-binding of a new acquaintance (never auto_update), is bound to
        # this concrete session, and is never reusable by another call.
        custody_scope = ['enroll'] if 'enroll' in p['scope'] else []
        evidence = [{
            'type': 'call_notice',
            'notice_ref': p['notice_ref'],
            'notice_version': p['notice_version'],
            'method': p['method'],
            'scope': list(custody_scope),
            'policy_scope': list(p['scope']),
            'session_id': self.session_id,
            'participants_notice': True,
        }]
        for item in p.get('evidence') or []:
            if isinstance(item, dict):
                d = copy.deepcopy(item)
                d.setdefault('type', 'call_notice')
                evidence.append(d)
            else:
                evidence.append({'type': 'call_notice', 'ref': str(item)})
        seed = json.dumps(
            [self._session_nonce, self._notice_text, self.session_id, p['method'],
             p['notice_ref'], p['notice_version'], sorted(custody_scope)],
            ensure_ascii=False, sort_keys=True,
        ).encode('utf-8')
        event_id = 'call_notice_' + hashlib.sha1(seed).hexdigest()[:20]
        consent = self.custody.record_consent(
            None,
            status='no_objection',
            scope=custody_scope,
            method=p['method'],
            by='owner',
            evidence=evidence,
            subject_label='call_participants',
            notice_ref=p['notice_ref'],
            session_id=self.session_id,
            event_id=event_id,
        )
        cid = consent.get('id') or consent.get('consent_id')
        if not isinstance(cid, str) or not cid:
            raise CallVoiceSessionError('custody did not return a consent id')
        consents, revoked_ids, deleted_ids = self._scan_custody_consents()
        rec = consents.get(cid) if isinstance(consents.get(cid), Mapping) else consent
        if (cid in revoked_ids or cid in deleted_ids
                or not self._consent_record_usable(rec, revoked=cid in revoked_ids)):
            raise CallVoiceSessionError('call notice consent %s is not valid for this session' % cid)
        self._consent_id = cid
        return cid

    def _ensure_person_enroll_consent(self, person_id, *, basis=''):
        """Return a valid person-level enroll consent, recording one if absent.

        Global person_id=None notice consent never authorises a second person
        or auto_update; each new acquaintance / owner-confirmed person needs
        its own traceable consent path.
        """
        self._require_persistence('consent')
        try:
            summary = self.custody.status(person_id)
        except Exception:
            summary = {}
        consents = list(summary.get('consents') or []) if isinstance(summary, Mapping) else []
        last_neg = -1
        for idx, rec in enumerate(consents):
            if not isinstance(rec, Mapping):
                continue
            st = str(rec.get('status') or '').strip().lower()
            if st in _NEGATIVE_CONSENT:
                last_neg = idx
        for rec in reversed(consents[last_neg + 1:]):
            if not isinstance(rec, Mapping) or rec.get('revoked'):
                continue
            if rec.get('person_id') != person_id:
                continue
            st = str(rec.get('status') or '').strip().lower()
            scopes = set(rec.get('scope') or [])
            if st and st not in _NEGATIVE_CONSENT and 'enroll' in scopes:
                cid = rec.get('id') or rec.get('consent_id')
                if isinstance(cid, str) and cid:
                    return cid
        p = self.policy or {}
        notice_ref = p.get('notice_ref') or 'owner-confirmed'
        evidence = [{
            'type': 'owner_confirmation',
            'ref': 'call:%s:confirm:%s' % (self.session_id, person_id),
            'note': basis or 'owner_confirmed_in_call',
            'session_id': self.session_id,
            'notice_ref': notice_ref,
            'method': 'owner_confirmed_in_call',
            'scope': ['enroll'],
        }]
        seed = json.dumps(
            ['owner_person_enroll', self.session_id, person_id, notice_ref, basis or 'owner_confirmed_in_call'],
            ensure_ascii=False, sort_keys=True,
        ).encode('utf-8')
        event_id = 'call_owner_consent_' + hashlib.sha1(seed).hexdigest()[:20]
        con = self.custody.record_consent(
            person_id, status='granted', scope=('enroll',),
            method='owner_confirmed_in_call', by='owner', evidence=evidence,
            subject_label=person_id, notice_ref=notice_ref,
            session_id=self.session_id, event_id=event_id,
        )
        cid = con.get('id') or con.get('consent_id')
        if not isinstance(cid, str) or not cid:
            raise CallVoiceSessionError('custody did not return a person consent id')
        return cid

    @staticmethod
    def _person_enroll_consent_valid(summary, consent_id, person_id):
        """True iff consent_id is an unrevoked, current person-level enroll consent."""
        if not isinstance(summary, Mapping) or not isinstance(consent_id, str) or not consent_id:
            return False
        consents = list(summary.get('consents') or [])
        last_neg = -1
        found_idx = None
        for idx, rec in enumerate(consents):
            if not isinstance(rec, Mapping):
                continue
            st = str(rec.get('status') or '').strip().lower()
            if st in _NEGATIVE_CONSENT:
                last_neg = idx
            cid = rec.get('id') or rec.get('consent_id')
            if cid == consent_id:
                found_idx = idx
        if found_idx is None or found_idx <= last_neg:
            return False
        rec = consents[found_idx]
        if rec.get('revoked'):
            return False
        if rec.get('person_id') != person_id:
            return False
        st = str(rec.get('status') or '').strip().lower()
        if not st or st in _NEGATIVE_CONSENT:
            return False
        return 'enroll' in (rec.get('scope') or [])

    @classmethod
    def _template_already_confirmed(cls, rec, person_id, summary):
        """A template already active/confirmed to person_id under valid consent."""
        if not isinstance(rec, Mapping):
            return False
        if rec.get('lifecycle') != 'active' or not rec.get('active', True) or rec.get('quarantined'):
            return False
        if rec.get('person_id') != person_id or rec.get('bind_status') != 'confirmed':
            return False
        return cls._person_enroll_consent_valid(summary, rec.get('consent_id'), person_id)

    def _entry_template_ids(self, entry):
        tids = []
        if not isinstance(entry, Mapping):
            return tids
        if entry.get('template_id'):
            tids.append(entry['template_id'])
        for t in entry.get('known_template_ids') or []:
            if t and t not in tids:
                tids.append(t)
        return tids

    def _already_confirmed_entry(self, entry, person_id):
        """True iff this cluster is already owner-confirmed to person_id with valid bindings."""
        if not isinstance(entry, Mapping):
            return False
        if (entry.get('opted_out') or entry.get('isolated') or entry.get('pending')
                or entry.get('enroll_pending') or entry.get('pending_samples')):
            return False
        for obs in entry.get('observations') or []:
            if not isinstance(obs, Mapping) or person_id not in (obs.get('written_to') or set()):
                return False
        if entry.get('person_id') != person_id or entry.get('kind') != 'matched' or entry.get('reason') != 'owner_confirmed':
            return False
        chosen = entry.get('template_id')
        if not isinstance(chosen, str) or not chosen:
            return False
        tids = self._entry_template_ids(entry)
        if chosen not in tids:
            return False
        try:
            summary = self.custody.status(person_id)
            chosen_rec = self.custody.get_template(chosen)
        except Exception:
            return False
        if not self._template_already_confirmed(chosen_rec, person_id, summary):
            return False
        for tid in tids:
            if tid == chosen:
                continue
            try:
                rec = self.custody.get_template(tid)
            except Exception:
                rec = None
            if not isinstance(rec, Mapping):
                continue
            if rec.get('lifecycle') != 'active' or not rec.get('active', True) or rec.get('quarantined'):
                continue
            if not self._template_already_confirmed(rec, person_id, summary):
                return False
        return True

    # ------------------------------------------------------------------ async worker
    def _ensure_worker(self):
        with self._worker_lock:
            t = self._worker_thread
            if t is not None and t.is_alive():
                return t
            t = threading.Thread(
                target=self._worker_loop,
                name='call-voice-session-%s' % self.session_id[:24],
                daemon=True,
            )
            self._worker_thread = t
            t.start()
            return t

    def _enqueue_plan(self, plan, res, deferred, errors):
        if self._ended or self._closed:
            return None
        kind = plan.get('kind')
        deferred_key = {'consent': 'consent', 'enroll': 'enroll', 'update': 'update',
                        'observation': 'observation'}.get(kind)
        entry = plan.get('entry')
        job = {
            'kind': kind, 'entry': entry, 'res': res, 'deferred': deferred,
            'errors': errors, 'deferred_key': deferred_key, 'cancelled': False,
            'running': False, 'done': False, 'plan': plan,
        }
        if kind == 'consent':
            job['fn'] = lambda: self._job_consent(res, deferred, errors)
        elif kind == 'enroll':
            job['fn'] = lambda: self._job_enroll(plan, res, deferred, errors)
        elif kind == 'update':
            job['fn'] = lambda: self._job_update(plan, res, deferred, errors)
        elif kind == 'observation':
            job['fn'] = lambda: self._job_observation(plan, res, deferred, errors)
        else:
            return None
        with self._pending_cond:
            self._pending_jobs.append(job)
            self._pending_count += 1
        self._ensure_worker()
        self._queue.put(job)
        return job

    def _worker_loop(self):
        while True:
            job = self._queue.get()
            if job is None:
                self._queue.task_done()
                break
            job['running'] = True
            try:
                if job.get('cancelled'):
                    self._mark_cancelled_job(job)
                else:
                    job['fn']()
            except BaseException as exc:  # never let a worker error escape/stop the call loop
                try:
                    self._record_job_failure(job, exc)
                except Exception:
                    pass
            finally:
                job['done'] = True
                job['running'] = False
                try:
                    self._store_job_outcome(job)
                except Exception:
                    pass
                with self._pending_cond:
                    try:
                        self._pending_jobs.remove(job)
                    except ValueError:
                        pass
                    self._pending_count -= 1
                    self._completed_jobs += 1
                    self._pending_cond.notify_all()
                self._queue.task_done()

    def _mark_cancelled_job(self, job):
        deferred = job.get('deferred') or {}
        key = job.get('deferred_key')
        if key == 'enroll':
            deferred['enroll'] = {'status': 'discarded', 'cancelled': True}
        elif key == 'update':
            deferred['update'] = {'accepted': False, 'updated': False, 'reason': 'discarded'}
        elif key == 'observation':
            deferred['observation'] = {'written': False, 'reason': 'discarded'}
        elif key == 'consent':
            deferred['consent'] = {'recorded': False, 'reason': 'discarded'}

    def _record_job_failure(self, job, exc):
        self._stats['errors'] += 1
        msg = '%s: %s: %s' % (job.get('kind') or 'job', type(exc).__name__, exc)
        errors = job.get('errors')
        if isinstance(errors, list):
            errors.append(msg)
        self._async_errors.append(msg)
        if len(self._async_errors) > 50:
            self._async_errors = self._async_errors[-50:]
        deferred = job.get('deferred') or {}
        key = job.get('deferred_key')
        if key == 'enroll':
            deferred['enroll'] = {'status': 'error', 'error': str(exc)}
            entry = job.get('entry')
            if isinstance(entry, dict):
                entry['enroll_pending'] = False
        elif key == 'update':
            deferred['update'] = {'accepted': False, 'updated': False, 'error': str(exc)}
        elif key == 'observation':
            deferred['observation'] = {'written': False, 'error': str(exc)}
        res = job.get('res')
        if isinstance(res, dict) and errors:
            res['error'] = errors[0]

    def _refresh_result(self, res):
        if not isinstance(res, dict):
            return
        deferred = res.get('deferred')
        if isinstance(deferred, Mapping):
            res['persisted'] = self._result_persisted(deferred)
        errors = res.get('errors')
        if isinstance(errors, list) and errors:
            res['error'] = errors[0]

    def _snapshot_result(self, res):
        """Build an independent public result snapshot (never mutated later)."""
        snap = copy.deepcopy(res)
        deferred = snap.get('deferred')
        if isinstance(deferred, Mapping):
            snap['persisted'] = self._result_persisted(deferred)
        errors = snap.get('errors')
        if isinstance(errors, list):
            errors = list(errors)
            snap['errors'] = errors
            snap['error'] = errors[0] if errors else None
        return snap

    def _store_job_outcome(self, job):
        res = job.get('res')
        if not isinstance(res, dict):
            return
        uid = res.get('utterance_id')
        if not isinstance(uid, str) or not uid:
            return
        deferred = job.get('deferred') or {}
        errors = job.get('errors') or []
        outcome = {
            'utterance_id': uid,
            'job_kind': job.get('kind'),
            'deferred': copy.deepcopy(deferred),
            'errors': list(errors),
            'error': errors[0] if errors else None,
            'persisted': self._result_persisted(deferred),
        }
        with self._worker_lock:
            self._outcomes[uid] = outcome

    def outcome_for(self, utterance_id):
        """Return the latest independent async outcome snapshot for an utterance.

        The dict returned by process_utterance() is a frozen snapshot; use this
        method (or flush_pending()['results']) to read worker results after the
        queue has drained.  Returns None when nothing was recorded.
        """
        if not isinstance(utterance_id, str) or not utterance_id:
            return None
        with self._worker_lock:
            outcome = self._outcomes.get(utterance_id)
            return copy.deepcopy(outcome) if outcome is not None else None

    def _cancel_entry_jobs(self, entry):
        if entry is None:
            return 0
        n = 0
        for job in list(self._pending_jobs):
            if job.get('entry') is entry and not job.get('done') and not job.get('running'):
                job['cancelled'] = True
                n += 1
        return n

    def _cancel_all_jobs(self):
        n = 0
        for job in list(self._pending_jobs):
            if not job.get('done') and not job.get('running'):
                job['cancelled'] = True
                n += 1
        return n

    @staticmethod
    def _refusal_deferred_reason(refusal):
        if refusal in ('opted_out', 'speaker_isolated'):
            return 'opted_out'
        return 'consent_denied'

    def _refusal_reason(self, entry=None):
        """Current participant/session refusal state, or None when allowed."""
        if isinstance(entry, Mapping):
            if entry.get('opted_out'):
                return 'opted_out'
            if entry.get('isolated'):
                return 'speaker_isolated'
        if self._policy_denied or self._globally_denied():
            return 'consent_denied'
        return None

    def _abort_enroll_entry(self, entry, deferred, refusal):
        reason = self._refusal_deferred_reason(refusal)
        if isinstance(entry, dict):
            entry['enroll_pending'] = False
            entry['pending_samples'] = []
            entry['pending_candidate_person_ids'] = []
            self._set_entry_neutral(entry, 'unknown', reason, pending=False, ask=False)
        deferred['enroll'] = {'status': 'blocked', 'cancelled': True, 'reason': reason}

    def _cleanup_unconsented_enrollment(self, person_id, consent_id, template_id, errors, refusal):
        """Remove persistence created by an enroll job that became unauthorised.

        Cleanup is best-effort and never retried in a loop: failures are
        appended to the job errors for later inspection.
        """
        if not isinstance(person_id, str) or not person_id:
            return
        store_reason = ('participant_opted_out'
                        if refusal in ('opted_out', 'speaker_isolated') else 'consent_denied')

        def _note(stage, exc):
            self._stats['errors'] += 1
            msg = 'cleanup_%s: %s: %s' % (stage, type(exc).__name__, exc)
            if isinstance(errors, list):
                errors.append(msg)
            self._async_errors.append(msg)
            if len(self._async_errors) > 50:
                self._async_errors = self._async_errors[-50:]

        if isinstance(consent_id, str) and consent_id:
            try:
                self.custody.revoke_consent(consent_id, by='owner')
            except _VoiceprintNotFoundError:
                pass
            except Exception as exc:
                _note('revoke_consent', exc)
        try:
            self.store.delete_person(person_id, writer='owner',
                                     reason=store_reason, basis='call_refusal')
        except Exception as exc:
            _note('delete_person', exc)
        try:
            self.custody.delete_person_voiceprints(person_id, by='owner',
                                                    reason=store_reason)
        except _VoiceprintNotFoundError:
            pass
        except Exception as exc:
            _note('delete_person_voiceprints', exc)

    def _job_consent(self, res, deferred, errors):
        if self._ended:
            return
        if self._policy_denied or self._globally_denied():
            deferred['consent'] = {'recorded': False, 'reason': 'consent_denied'}
            return
        try:
            cid = self._ensure_consent()
            deferred['consent'] = {
                'recorded': True, 'consent_id': cid,
                'session_id': self.session_id, 'notice_ref': self.policy['notice_ref'],
            }
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'consent: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            deferred['consent'] = {'recorded': False, 'error': str(exc)}
            self._refresh_result(res)

    def _job_observation(self, plan, res, deferred, errors):
        if self._ended:
            return
        entry = plan.get('entry')
        refusal = self._refusal_reason(entry)
        if refusal:
            deferred['observation'] = {'written': False,
                                        'reason': self._refusal_deferred_reason(refusal)}
            return
        try:
            self._ensure_consent()
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'consent: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            deferred['observation'] = {'written': False, 'person_id': plan.get('pid'),
                                       'field': (plan.get('obs') or {}).get('field'),
                                       'error': str(exc)}
            self._refresh_result(res)
            return
        refusal = self._refusal_reason(entry)
        if refusal:
            deferred['observation'] = {'written': False,
                                        'reason': self._refusal_deferred_reason(refusal)}
            self._refresh_result(res)
            return
        obs = plan.get('obs')
        pid = plan.get('pid')
        if isinstance(obs, Mapping) and isinstance(pid, str) and pid:
            self._persist_observation(obs, pid, errors, deferred)
        self._refresh_result(res)

    def _evidence_ref(self, kind, utterance_id, template_id=None):
        notice = self.policy['notice_ref'] if self.policy else ''
        base = 'call:%s:notice:%s:%s:%s' % (self.session_id, notice, kind, utterance_id)
        if template_id:
            base += ':' + str(template_id)
        return base

    def _job_enroll(self, plan, res, deferred, errors):
        if self._ended:
            return
        entry = plan.get('entry')
        refusal = self._refusal_reason(entry)
        if refusal:
            self._abort_enroll_entry(entry, deferred, refusal)
            self._refresh_result(res)
            return
        try:
            self._ensure_consent()
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'consent: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            if self._async_errors and len(self._async_errors) > 50:
                self._async_errors = self._async_errors[-50:]
            refusal = self._refusal_reason(entry)
            if refusal:
                self._abort_enroll_entry(entry, deferred, refusal)
            else:
                deferred['enroll'] = {'status': 'error', 'stage': 'consent', 'error': str(exc)}
                if isinstance(entry, dict):
                    entry['enroll_pending'] = False
                    entry['pending_samples'] = []
                    self._set_entry_neutral(entry, 'unknown', 'enrollment_failed', pending=True, ask=False)
            self._refresh_result(res)
            return
        p = self.policy
        cluster = plan.get('cluster')
        evidence = copy.deepcopy(plan.get('evidence') or [])
        n = int(plan.get('samples') or 0)
        model_use = plan.get('model') or self.model
        version_use = plan.get('model_version') or ''
        channel_use = plan.get('channel') or 'default'
        quality_use = float(plan.get('quality') or 0.0)
        mean_vec = plan.get('mean_vec')
        uid = plan.get('uid') or ''
        pid = None
        pcid = None
        tid = None

        def abort(refusal_reason):
            self._cleanup_unconsented_enrollment(pid, pcid, tid, errors, refusal_reason)
            self._abort_enroll_entry(entry, deferred, refusal_reason)
            self._refresh_result(res)

        refusal = self._refusal_reason(entry)
        if refusal:
            abort(refusal)
            return
        try:
            person_name = self._unique_acquaintance_name(cluster)
            ev = self.store.create_person(
                writer='self', display_name=person_name, provisional=True,
                basis='call_observation', evidence=evidence, confidence=0.5,
            )
            payload = ev.get('payload') if isinstance(ev, Mapping) else None
            pid = payload.get('person_id') if isinstance(payload, Mapping) else None
            if not isinstance(pid, str) or not pid:
                raise CallVoiceSessionError('ledger did not return a person_id')
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'create_person: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            if self._async_errors and len(self._async_errors) > 50:
                self._async_errors = self._async_errors[-50:]
            refusal = self._refusal_reason(entry)
            if refusal:
                abort(refusal)
            else:
                deferred['enroll'] = {'status': 'error', 'stage': 'create_person', 'error': str(exc)}
                if isinstance(entry, dict):
                    entry['enroll_pending'] = False
                    entry['pending_samples'] = []
                    self._set_entry_neutral(entry, 'unknown', 'enrollment_failed', pending=True, ask=False)
            self._refresh_result(res)
            return
        refusal = self._refusal_reason(entry)
        if refusal:
            abort(refusal)
            return
        try:
            # Each new person needs its own person-level notice consent record;
            # a global room notice can never be bound to two different people.
            person_evidence = copy.deepcopy(evidence)
            person_evidence.append({
                'type': 'call_notice_person',
                'notice_ref': p['notice_ref'],
                'notice_version': p['notice_version'],
                'method': p['method'],
                'scope': ['enroll'],
                'session_id': self.session_id,
                'person_id': pid,
                'samples': n,
            })
            seed = json.dumps(
                ['person_notice', self.session_id, pid, p['notice_ref'],
                 p['notice_version'], p['method'], ['enroll']],
                ensure_ascii=False, sort_keys=True,
            ).encode('utf-8')
            person_event_id = 'call_person_notice_' + hashlib.sha1(seed).hexdigest()[:20]
            refusal = self._refusal_reason(entry)
            if refusal:
                abort(refusal)
                return
            person_consent = self.custody.record_consent(
                pid, status='no_objection', scope=('enroll',),
                method=p['method'], by='owner', evidence=person_evidence,
                subject_label=person_name, notice_ref=p['notice_ref'],
                session_id=self.session_id, event_id=person_event_id,
            )
            pcid = person_consent.get('id') or person_consent.get('consent_id')
            if not isinstance(pcid, str) or not pcid:
                raise CallVoiceSessionError('custody did not return a person consent id')
            refusal = self._refusal_reason(entry)
            if refusal:
                abort(refusal)
                return
            template = self.custody.enroll(
                pid, mean_vec, consent_id=pcid, model=model_use,
                model_version=version_use, channel=channel_use, quality=quality_use,
                writer='self', status='acquaintance', bind='self_initial',
                evidence_ref=self._evidence_ref('enroll', uid),
                session_id=self.session_id,
            )
            tid = template.get('id') or template.get('template_id')
            if not isinstance(tid, str) or not tid:
                raise CallVoiceSessionError('custody did not return a template_id')
            refusal = self._refusal_reason(entry)
            if refusal:
                abort(refusal)
                return
            self._stats['cards_created'] += 1
            self._stats['templates_enrolled'] += 1
            deferred['enroll'] = {
                'status': 'enrolled', 'person_id': pid, 'template_id': tid,
                'template_kind': 'acquaintance', 'samples': n,
                'consent_id': pcid, 'person_consent_id': pcid,
                'notice_ref': p['notice_ref'], 'session_id': self.session_id,
            }
        except Exception as exc:
            refusal = self._refusal_reason(entry)
            if refusal:
                self._cleanup_unconsented_enrollment(pid, pcid, tid, errors, refusal)
                self._abort_enroll_entry(entry, deferred, refusal)
                self._refresh_result(res)
                return
            self._stats['errors'] += 1
            msg = 'enroll: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            deferred['enroll'] = {'status': 'person_created_template_failed', 'person_id': pid,
                                  'error': str(exc)}
            if isinstance(entry, dict):
                entry['enroll_pending'] = False
                entry['pending_samples'] = []
                self._set_entry_neutral(entry, 'unknown', 'enrollment_failed', pending=True, ask=False)
            self._refresh_result(res)
            return

        # Clean in-memory profile: map the cluster to the same card from now on.
        if isinstance(entry, dict):
            entry['pending_samples'] = []
            entry['pending_candidate_person_ids'] = []
            entry['enroll_pending'] = False
            created = entry.setdefault('created_person_ids', [])
            if pid not in created:
                created.append(pid)
            label = self._resolve_person_label(pid, tid, kind='acquaintance')
            label['cluster'] = entry['cluster']
            label['speaker_tag'] = entry['speaker_tag']
            self._set_entry_from_person_label(entry, label, reason='self_initial_enrollment')
            if tid not in entry['known_template_ids']:
                entry['known_template_ids'].append(tid)
            if isinstance(res, dict):
                res['current_label'] = copy.deepcopy(label)
                res['person_id'] = pid
                res['template_id'] = tid
                res['kind'] = label.get('kind')
                res['text'] = label.get('text')
            # explicit observations buffered before the card existed belong to it now
            for obs in list(entry.get('observations') or []):
                if pid not in obs.get('written_to', set()):
                    refusal = self._refusal_reason(entry)
                    if refusal:
                        break
                    self._persist_observation(obs, pid, errors, deferred)
        self._refresh_result(res)

    def _auto_update_scope_allowed(self):
        p = self.policy
        return bool(self.auto_update and isinstance(p, Mapping)
                    and 'auto_update' in (p.get('scope') or []))

    def _refresh_settings_authorization(self):
        """Re-read disk settings and synchronize this settings-backed call.

        Override-opened test sessions return their in-memory authorization
        unchanged. Settings-backed sessions must not rely on a registry call
        having synchronized state after an owner changed settings.
        """
        if not getattr(self, '_settings_backed', False):
            return self._auto_update_scope_allowed()
        try:
            mod = getattr(self, '_settings_module', None)
            if mod is None:
                try:
                    from lifekernel.social import voice_settings as mod
                except Exception:
                    try:
                        import social.voice_settings as mod
                    except Exception:
                        mod = None
            if mod is not None:
                settings = mod.read_voice_settings(getattr(self, '_settings_root', None))
            else:
                settings = {}
        except Exception:
            settings = {}
        if not isinstance(settings, Mapping):
            settings = {}
        notice_same = (
            settings.get('notice_text') == getattr(self, '_settings_notice_text', None)
            and settings.get('notice_version') == getattr(self, '_settings_notice_version', None)
        )
        if settings.get('enabled') is not True or not notice_same:
            self.enabled = False
            self.policy = None
            self.auto_update = False
            return False
        scope = settings.get('scope')
        scope = list(scope) if isinstance(scope, (list, tuple)) else []
        auto_allowed = bool(settings.get('auto_update')) and ('auto_update' in scope)
        policy = self.policy
        if not isinstance(policy, Mapping) or not getattr(self, 'enabled', False):
            # Keep a session disabled by an earlier sync disabled (sticky).
            self.auto_update = False
            return False
        new_scope = ['enroll'] + (['auto_update'] if auto_allowed else [])
        try:
            policy['scope'] = new_scope
        except Exception:
            try:
                copied = copy.deepcopy(dict(policy))
                copied['scope'] = new_scope
                self.policy = copied
            except Exception:
                auto_allowed = False
        self.auto_update = bool(auto_allowed)
        return bool(auto_allowed and self._auto_update_scope_allowed())

    def _job_update(self, plan, res, deferred, errors):
        if self._ended:
            return
        entry = plan.get('entry')
        self._refresh_settings_authorization()
        if not self._auto_update_scope_allowed():
            deferred['update'] = {'accepted': False, 'updated': False,
                                  'reason': 'auto_update_disabled'}
            self._refresh_result(res)
            return
        refusal = self._refusal_reason(entry)
        if refusal:
            deferred['update'] = {'accepted': False, 'updated': False,
                                  'reason': self._refusal_deferred_reason(refusal)}
            self._refresh_result(res)
            return
        try:
            self._ensure_consent()
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'consent: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            refusal = self._refusal_reason(entry)
            if refusal:
                deferred['update'] = {'accepted': False, 'updated': False,
                                      'reason': self._refusal_deferred_reason(refusal)}
            else:
                deferred['update'] = {'accepted': False, 'updated': False,
                                      'reason': 'consent_record_unavailable', 'error': str(exc)}
            self._refresh_result(res)
            return
        tid = plan.get('template_id')
        vec = plan.get('vec')
        quality_val = plan.get('quality')
        model = plan.get('model')
        version = plan.get('version')
        channel = plan.get('channel')
        uid = plan.get('uid')
        try:
            rec = self.custody.get_template(tid)
        except Exception as exc:
            rec = None
            errors.append('update_precheck: %s: %s' % (type(exc).__name__, exc))
        if not isinstance(rec, Mapping):
            deferred['update'] = {'accepted': False, 'updated': False, 'reason': 'template_unavailable'}
            self._refresh_result(res)
            return
        if channel is not None and not _channels_compatible(rec.get('channel'), channel):
            deferred['update'] = {'accepted': False, 'updated': False, 'reason': 'channel_mismatch'}
            self._refresh_result(res)
            return
        if rec.get('bind_status') != 'confirmed':
            deferred['update'] = {'accepted': False, 'updated': False, 'reason': 'binding_not_confirmed'}
            self._refresh_result(res)
            return
        update_kwargs = {
            'quality': quality_val,
            'model': model,
            'model_version': version,
            'min_quality': self.min_update_quality,
            'writer': 'self',
            'evidence_ref': self._evidence_ref('update', uid, tid),
        }
        if channel is not None:
            update_kwargs['channel'] = channel
        if self.thresholds is not None:
            update_kwargs['thresholds'] = self.thresholds
        refusal = self._refusal_reason(entry)
        if refusal:
            deferred['update'] = {'accepted': False, 'updated': False,
                                  'reason': self._refusal_deferred_reason(refusal)}
            self._refresh_result(res)
            return
        # Re-check immediately before the custody write: the owner may have
        # switched auto_update off (or narrowed scope) while this job was queued.
        # Re-read disk settings here as well: an in-flight get_template call can
        # span the owner's settings update without any registry request occurring.
        self._refresh_settings_authorization()
        if not self._auto_update_scope_allowed():
            deferred['update'] = {'accepted': False, 'updated': False,
                                  'reason': 'auto_update_disabled'}
            self._refresh_result(res)
            return
        try:
            result = self.custody.consider_update(tid, vec, **update_kwargs)
        except Exception as exc:
            self._stats['update_errors'] += 1
            self._stats['errors'] += 1
            msg = 'update: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            self._async_errors.append(msg)
            deferred['update'] = {'accepted': False, 'updated': False, 'error': str(exc)}
            self._refresh_result(res)
            return
        if isinstance(result, Mapping) and result.get('accepted') and result.get('updated'):
            self._stats['updates'] += 1
            new_tid = None
            if isinstance(result.get('template'), Mapping):
                new_tid = result['template'].get('id') or result['template'].get('template_id')
            if not new_tid and isinstance(result.get('new_template'), Mapping):
                new_tid = result['new_template'].get('id') or result['new_template'].get('template_id')
            prev = result.get('previous_template_id') or tid
            deferred['update'] = {
                'accepted': True, 'updated': True,
                'template_id': new_tid, 'previous_template_id': prev,
            }
            if isinstance(entry, dict):
                entry['template_id'] = new_tid or entry.get('template_id') or tid
                if new_tid and new_tid not in entry['known_template_ids']:
                    entry['known_template_ids'].append(new_tid)
                if tid and tid not in entry['known_template_ids']:
                    entry['known_template_ids'].append(tid)
            if isinstance(res, dict):
                cur = res.get('current_label')
                if isinstance(cur, dict) and new_tid:
                    cur['template_id'] = new_tid
                if new_tid and res.get('person_id') is not None:
                    res['template_id'] = new_tid
        else:
            self._stats['updates_rejected'] += 1
            deferred['update'] = {
                'accepted': False,
                'updated': False,
                'reason': result.get('reason') if isinstance(result, Mapping) else 'rejected',
                'decision': result.get('decision') if isinstance(result, Mapping) else None,
            }
        self._refresh_result(res)

    # ------------------------------------------------------------------ in-memory clusters
    def _new_entry(self, cluster):
        return {
            'cluster': cluster,
            'speaker_tag': '说话人 %s' % cluster,
            'kind': 'unknown',
            'text': NEUTRAL_TEXT,
            'certainty': 'none',
            'provisional': False,
            'neutral': True,
            'ask': False,
            'person_id': None,
            'template_id': None,
            'reason': 'no_observation',
            'pending': False,
            'opted_out': False,
            'isolated': False,
            'rejected_candidate_ids': set(),
            'known_template_ids': [],
            'pending_samples': [],
            'pending_candidate_person_ids': [],
            'observations': [],
            'last_utterance_id': None,
            'enroll_pending': False,
            'created_person_ids': [],
        }

    def _ensure_entry(self, cluster):
        if cluster is None:
            return None
        entry = self._clusters.get(cluster)
        if entry is None:
            entry = self._new_entry(cluster)
            self._clusters[cluster] = entry
        return entry

    def _neutral_label(self, cluster, kind='unknown', reason='', *, speaker_tag=None, pending=False, ask=False, text=NEUTRAL_TEXT):
        if speaker_tag is None and cluster is not None:
            entry = self._clusters.get(cluster)
            speaker_tag = entry['speaker_tag'] if entry else ('说话人 %s' % cluster)
        return {
            'cluster': cluster,
            'speaker_tag': speaker_tag,
            'kind': kind,
            'decision': kind,
            'text': text,
            'label': text,
            'certainty': 'none',
            'provisional': False,
            'neutral': True,
            'ask': bool(ask),
            'pending': bool(pending),
            'person_id': None,
            'template_id': None,
            'reason': reason,
        }

    def _disabled_label(self, cluster, reason='disabled'):
        speaker_tag = None
        if cluster is not None:
            entry = self._clusters.get(cluster)
            speaker_tag = entry['speaker_tag'] if entry else ('说话人 %s' % cluster)
        return {
            'cluster': cluster,
            'speaker_tag': speaker_tag,
            'kind': 'disabled',
            'decision': 'disabled',
            'text': DISABLED_TEXT,
            'label': DISABLED_TEXT,
            'certainty': 'none',
            'provisional': False,
            'neutral': True,
            'ask': False,
            'pending': False,
            'person_id': None,
            'template_id': None,
            'disabled': True,
            'reason': reason,
        }

    def _label_from_entry(self, entry, *, kind=None, text=None, reason=None, pending=None, ask=None):
        kind = entry['kind'] if kind is None else kind
        text = (NEUTRAL_TEXT if kind in ('ambiguous', 'unknown', 'uncalibrated') else entry.get('text', NEUTRAL_TEXT)) if text is None else text
        lab = {
            'cluster': entry['cluster'],
            'speaker_tag': entry['speaker_tag'],
            'kind': kind,
            'decision': kind,
            'text': text,
            'label': text,
            'certainty': 'none',
            'provisional': False,
            'neutral': True,
            'ask': bool(entry.get('ask', False) if ask is None else ask),
            'pending': bool(entry.get('pending', False) if pending is None else pending),
            'person_id': entry.get('person_id'),
            'template_id': entry.get('template_id'),
            'reason': entry.get('reason', '') if reason is None else reason,
        }
        if kind not in ('matched', 'provisional'):
            lab['person_id'] = None
            lab['template_id'] = None
        if entry.get('opted_out'):
            lab['opted_out'] = True
        if entry.get('isolated'):
            lab['isolated'] = True
        if entry.get('pending_candidate_person_ids'):
            lab['candidate_person_ids'] = list(entry['pending_candidate_person_ids'])
        if entry.get('rejected_candidate_ids'):
            lab['rejected_candidate_ids'] = sorted(entry['rejected_candidate_ids'])
        return lab

    def _resolve_person_label(self, person_id, template_id=None, *, kind='confirmed'):
        try:
            person = self.store.get_person(person_id)
        except Exception:
            person = None
        if not isinstance(person, Mapping) or person.get('status') not in ('active', 'archived'):
            return self._neutral_label(None, 'unknown', 'person_unavailable')
        if kind == 'acquaintance' or bool(person.get('provisional')):
            name = person.get('display_name')
            if not isinstance(name, str) or not name.strip():
                name = self.acquaintance_name
            label = {
                'cluster': None,
                'speaker_tag': None,
                'kind': 'provisional',
                'decision': 'provisional',
                'text': name,
                'label': name,
                'display_name': name,
                'certainty': 'provisional',
                'provisional': True,
                'neutral': True,
                'ask': False,
                'pending': False,
                'person_id': person_id,
                'template_id': template_id,
                'reason': 'acquaintance_binding',
            }
            return label
        try:
            if person.get('is_owner'):
                address = resolve_owner(self.store.data_root)
            else:
                address = resolve_address(self.store.data_root, addressee=person_id)
        except Exception:
            address = None
        if not isinstance(address, Mapping):
            address = {
                'speaker': 'self', 'addressee': person_id, 'context': 'default',
                'direct': None, 'direct_certainty': 'none', 'text': '对方',
                'intro': None, 'intro_certainty': 'none', 'relation': None,
                'relation_kind': None, 'relation_certainty': 'none',
                'source': 'none', 'neutral': True,
            }
        text = address.get('text')
        if not isinstance(text, str) or not text:
            text = '对方'
        label = {
            'cluster': None,
            'speaker_tag': None,
            'kind': 'matched',
            'decision': 'matched',
            'text': text,
            'label': text,
            'certainty': address.get('direct_certainty', 'none'),
            'direct_certainty': address.get('direct_certainty', 'none'),
            'provisional': False,
            'neutral': bool(address.get('neutral', False)),
            'ask': False,
            'pending': False,
            'person_id': person_id,
            'template_id': template_id,
            # 明确给出主人归属，控制面声纹门无需依赖插件与侧车 data_root 的路径一致性。
            'is_owner': bool(person.get('is_owner')),
            'reason': 'confirmed_match',
            'address': copy.deepcopy(dict(address)),
            'resolved': copy.deepcopy(dict(address)),
            'direct': address.get('direct'),
            'intro': address.get('intro'),
            'relation': address.get('relation'),
            'source': address.get('source'),
        }
        return label

    def _label_for_entry(self, entry):
        if entry is None:
            return self._neutral_label(None, 'unknown', 'no_observation')
        kind = entry.get('kind', 'unknown')
        if kind in ('matched', 'provisional') and entry.get('person_id'):
            pid = entry['person_id']
            tid = entry.get('template_id')
            want = 'acquaintance' if kind == 'provisional' else 'confirmed'
            label = self._resolve_person_label(pid, tid, kind=want)
            if label.get('kind') == kind:
                label['cluster'] = entry['cluster']
                label['speaker_tag'] = entry['speaker_tag']
                label['reason'] = entry.get('reason') or label.get('reason', '')
                label['pending'] = False
                if entry.get('isolated'):
                    label['isolated'] = True
                return label
            return self._label_from_entry(entry, kind='unknown', text=NEUTRAL_TEXT, reason='person_unavailable', pending=False, ask=False)
        if kind == 'provisional' or kind == 'matched':
            return self._label_from_entry(entry, kind='unknown', text=NEUTRAL_TEXT, reason='person_unavailable', pending=False, ask=False)
        return self._label_from_entry(entry)

    def _set_entry_neutral(self, entry, kind, reason, *, pending=False, ask=False,
                           text=NEUTRAL_TEXT, clear_person=True):
        if entry is None:
            return
        entry['kind'] = kind
        entry['text'] = text
        entry['certainty'] = 'none'
        entry['provisional'] = False
        entry['neutral'] = True
        entry['ask'] = bool(ask)
        entry['pending'] = bool(pending)
        entry['reason'] = reason
        if clear_person:
            entry['person_id'] = None
            entry['template_id'] = None

    def _set_entry_from_person_label(self, entry, label, *, reason=None):
        if entry is None:
            return
        kind = label.get('kind')
        if kind == 'matched':
            entry['kind'] = 'matched'
            entry['text'] = label['text']
            entry['certainty'] = label.get('certainty', 'none')
            entry['provisional'] = False
            entry['neutral'] = bool(label.get('neutral', False))
            entry['ask'] = False
            entry['pending'] = False
            entry['person_id'] = label.get('person_id')
            entry['template_id'] = label.get('template_id')
            entry['reason'] = reason or label.get('reason', 'confirmed_match')
            entry['pending_samples'] = []
            entry['pending_candidate_person_ids'] = []
            tid = entry.get('template_id')
            if tid and tid not in entry['known_template_ids']:
                entry['known_template_ids'].append(tid)
        elif kind == 'provisional':
            entry['kind'] = 'provisional'
            entry['text'] = label['text']
            entry['certainty'] = 'provisional'
            entry['provisional'] = True
            entry['neutral'] = True
            entry['ask'] = False
            entry['pending'] = False
            entry['person_id'] = label.get('person_id')
            entry['template_id'] = label.get('template_id')
            entry['reason'] = reason or label.get('reason', 'acquaintance_binding')
            tid = entry.get('template_id')
            if tid and tid not in entry['known_template_ids']:
                entry['known_template_ids'].append(tid)

    # ------------------------------------------------------------------ public read API
    def status(self):
        p = self.policy
        pending_clusters = [
            k for k, e in self._clusters.items()
            if e.get('pending') and not e.get('opted_out') and not e.get('isolated')
        ]
        clusters = {}
        for key, e in self._clusters.items():
            clusters[key] = {
                'speaker_tag': e.get('speaker_tag'),
                'kind': e.get('kind'),
                'text': e.get('text') or NEUTRAL_TEXT,
                'certainty': e.get('certainty', 'none'),
                'person_id': e.get('person_id'),
                'template_id': e.get('template_id'),
                'provisional': bool(e.get('provisional')),
                'pending': bool(e.get('pending')),
                'reason': e.get('reason', ''),
                'opted_out': bool(e.get('opted_out')),
                'isolated': bool(e.get('isolated')),
                'buffered_samples': len(e.get('pending_samples') or []),
            }
        return {
            'session_id': self.session_id,
            'enabled': self.enabled,
            'effective_enabled': self.effective_enabled,
            'persistence_enabled': self.persistence_enabled,
            'ended': self._ended,
            'policy_valid': p is not None,
            'policy_error': self.policy_error,
            'method': p['method'] if p else None,
            'notice_ref': p['notice_ref'] if p else None,
            'notice_version': p['notice_version'] if p else None,
            'scope': list(p['scope']) if p else [],
            'opt_out_participants': sorted(p['opt_out_participants']) if p else [],
            'opt_out_clusters': sorted(p['opt_out_clusters']) if p else [],
            'thresholds': {
                'min_duration_ms': self.min_duration_ms,
                'min_quality': self.min_quality,
                'min_samples': self.min_samples,
                'consistency_threshold': self.consistency_threshold,
                'min_update_quality': self.min_update_quality,
                'weak_match_window': self.weak_match_window,
            },
            'model': self.model,
            'model_version': self.model_version,
            'channel': self.channel,
            'auto_update': self.auto_update,
            'consent_id': self._consent_id,
            'cluster_count': len(self._clusters),
            'pending_candidates': len(pending_clusters),
            'pending_samples': sum(len(e.get('pending_samples') or []) for e in self._clusters.values()),
            'pending_observations': sum(
                1 for e in self._clusters.values() for obs in (e.get('observations') or [])
                if not obs.get('written_to')
            ),
            'async_pending': self._pending_count,
            'worker_alive': bool(self._worker_thread is not None and self._worker_thread.is_alive()),
            'globally_denied': self._globally_denied(),
            'stats': copy.deepcopy(self._stats),
            'clusters': clusters,
        }

    def resolve_speaker(self, cluster):
        """Return the immediate in-memory decision for a temporary cluster.

        No persistence, no scoring, and no exception escapes into the call path.
        """
        try:
            key = _norm_cluster(cluster)
        except ValueError:
            return self._neutral_label(None, 'unknown', 'invalid_cluster')
        if self._ended:
            if not self.enabled or self.policy is None:
                lab = self._disabled_label(key, 'session_ended')
                lab['reason'] = 'session_ended'
                return lab
            return self._neutral_label(key, 'unknown', 'session_ended', speaker_tag=('说话人 %s' % key) if key else None)
        if not self.enabled:
            return self._disabled_label(key, 'disabled')
        if self.policy is None:
            return self._disabled_label(key, 'invalid_consent_policy')
        if key is None:
            return self._neutral_label(None, 'unknown', 'no_cluster')
        entry = self._clusters.get(key)
        if entry is None:
            return self._neutral_label(key, 'unknown', 'no_observation', speaker_tag='说话人 %s' % key)
        if entry.get('opted_out'):
            lab = self._neutral_label(key, 'unknown', 'opted_out', speaker_tag=entry['speaker_tag'], ask=False)
            lab['opted_out'] = True
            return lab
        try:
            return self._label_for_entry(entry)
        except Exception:
            return self._label_from_entry(entry)

    # ------------------------------------------------------------------ process_utterance
    def process_utterance(self, utterance):
        self._stats['utterances'] += 1
        if not isinstance(utterance, Mapping):
            res = {
                'utterance_id': 'utt_' + uuid.uuid4().hex[:10], 'accepted': False,
                'reason': 'invalid_utterance', 'qualified': False, 'cluster': None,
                'label': self._disabled_label(None, 'invalid_utterance') if not self.enabled else self._neutral_label(None, 'unknown', 'invalid_utterance'),
                'current_label': None, 'kind': None, 'text': None,
                'person_id': None, 'template_id': None, 'persisted': False,
                'deferred': {}, 'errors': ['utterance must be a mapping'], 'error': 'utterance must be a mapping',
            }
            res['current_label'] = res['label']
            res['kind'] = res['label']['kind']; res['text'] = res['label']['text']
            return res
        uid_raw = utterance.get('utterance_id')
        if isinstance(uid_raw, str) and uid_raw.strip():
            uid = uid_raw.strip()
        elif isinstance(uid_raw, (int, float)) and not isinstance(uid_raw, bool):
            uid = str(uid_raw)
        else:
            uid = 'utt_' + uuid.uuid4().hex[:10]
        deferred = {}
        errors = []
        res = {
            'utterance_id': uid, 'accepted': False, 'reason': None, 'qualified': False,
            'cluster': None, 'label': None, 'current_label': None, 'kind': None,
            'text': None, 'person_id': None, 'template_id': None,
            'persisted': False, 'deferred': deferred, 'errors': errors, 'error': None,
        }

        # 1) Raw audio is never accepted.
        audio_path = _find_audio_field(utterance)
        if audio_path:
            self._stats['audio_rejected'] += 1
            err = 'audio fields are not accepted: %s' % audio_path
            errors.append(err)
            res['reason'] = 'audio_not_accepted'
            label = self._disabled_label(None, 'audio_not_accepted') if (not self.enabled or self.policy is None) else self._neutral_label(None, 'unknown', 'audio_not_accepted')
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']; res['error'] = err
            return res

        # 2) cluster resolution (string or None only)
        try:
            cluster = _norm_cluster(utterance.get('speaker_cluster'))
        except ValueError as exc:
            self._stats['unqualified'] += 1
            errors.append('invalid_cluster: %s' % exc)
            res['reason'] = 'invalid_cluster'
            label = self._neutral_label(None, 'unknown', 'invalid_cluster')
            res['label'] = label; res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']; res['error'] = errors[0]
            return res
        res['cluster'] = cluster

        # 3) session ended / disabled / invalid policy: fail closed, zero writes
        if self._ended:
            res['reason'] = 'session_ended'
            label = self.resolve_speaker(cluster)
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            return res
        if not self.enabled:
            self._stats['disabled'] += 1
            if cluster is not None:
                entry = self._ensure_entry(cluster)
                entry['kind'] = 'disabled'; entry['text'] = DISABLED_TEXT
                entry['certainty'] = 'none'; entry['provisional'] = False
                entry['neutral'] = True; entry['ask'] = False; entry['reason'] = 'disabled'
            label = self._disabled_label(cluster, 'disabled')
            res['reason'] = 'disabled'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            return res
        if self.policy is None:
            self._stats['invalid_policy'] += 1
            if cluster is not None:
                entry = self._ensure_entry(cluster)
                entry['kind'] = 'disabled'; entry['text'] = DISABLED_TEXT
                entry['certainty'] = 'none'; entry['provisional'] = False
                entry['neutral'] = True; entry['ask'] = False; entry['reason'] = 'invalid_consent_policy'
            label = self._disabled_label(cluster, 'invalid_consent_policy')
            res['reason'] = 'invalid_consent_policy'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            res['error'] = self.policy_error or 'invalid consent policy'
            return res

        entry = self._ensure_entry(cluster) if cluster is not None else None
        if entry is not None:
            entry['last_utterance_id'] = uid

        # 4) opt-out: refusal wins over everything and produces zero persistence.
        if self._is_opt_out(utterance, cluster, entry):
            self._stats['opt_out'] += 1
            if entry is not None:
                self._cancel_entry_jobs(entry)
                entry['opted_out'] = True
                entry['enroll_pending'] = False
                entry['pending_samples'] = []
                entry['pending_candidate_person_ids'] = []
                entry['isolated'] = False
                entry['observations'] = [o for o in (entry.get('observations') or []) if o.get('written_to')]
                self._set_entry_neutral(entry, 'unknown', 'opted_out', pending=False, ask=False)
                entry['text'] = NEUTRAL_TEXT
            label = self._neutral_label(cluster, 'unknown', 'opted_out',
                                        speaker_tag=entry['speaker_tag'] if entry else ('说话人 %s' % cluster if cluster else None))
            label['opted_out'] = True
            res['reason'] = 'opted_out'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            return res

        # 4b) A global notice refusal withdraws all persistence for this session
        # (no match event, no consent, no card/template/update/observation).
        if self._globally_denied():
            self._cancel_entry_jobs(entry)
            if entry is not None:
                entry['enroll_pending'] = False
                entry['pending_samples'] = []
                self._set_entry_neutral(entry, 'unknown', 'consent_denied', pending=False, ask=False)
            label = self._neutral_label(cluster, 'unknown', 'consent_denied',
                                        speaker_tag=entry['speaker_tag'] if entry else ('说话人 %s' % cluster if cluster else None))
            res['reason'] = 'consent_denied'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            return res

        # 5) quality / purity gate: unqualified fragments never touch storage.
        qualified, qinfo = self._qualify(utterance)
        if not qualified:
            self._stats['unqualified'] += 1
            res['reason'] = qinfo['reason']
            if entry is not None:
                if entry.get('kind') in ('matched', 'provisional'):
                    label = self._label_for_entry(entry)
                else:
                    label = self._label_from_entry(entry)
            else:
                label = self._neutral_label(cluster, 'unknown', qinfo['reason'])
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            res['person_id'] = label.get('person_id'); res['template_id'] = label.get('template_id')
            return res
        res['qualified'] = True
        self._stats['qualified'] += 1
        vec = qinfo['embedding']
        quality_val = qinfo['quality']
        model = qinfo['model']
        version = qinfo['model_version']
        channel = qinfo['channel']

        # 6) isolated / rejected cluster: never auto-match or revive old bindings.
        if entry is not None and entry.get('isolated'):
            label = self._label_for_entry(entry)
            res['accepted'] = False
            res['reason'] = 'speaker_isolated'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            return res

        # 7) persistence (consent record / enroll / update / observation) is queued
        # to the background worker after the immediate label is decided below.
        # 8) open-set match against custody (synchronous, caught)
        match = None
        try:
            match_kwargs = {'model': model, 'model_version': version}
            if channel is not None:
                match_kwargs['channel'] = channel
            if self.thresholds is not None:
                match_kwargs['thresholds'] = self.thresholds
            match = self.custody.match(vec, **match_kwargs)
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'match: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            deferred['match'] = {'error': str(exc)}
            if entry is not None and entry.get('kind') in ('matched', 'provisional'):
                label = self._label_for_entry(entry)
            elif entry is not None:
                label = self._label_from_entry(entry)
            else:
                label = self._neutral_label(cluster, 'unknown', 'match_error')
            res['accepted'] = True
            res['reason'] = 'match_error'
            res['label'] = copy.deepcopy(label); res['current_label'] = copy.deepcopy(label)
            res['kind'] = label['kind']; res['text'] = label['text']
            res['person_id'] = label.get('person_id'); res['template_id'] = label.get('template_id')
            res['error'] = errors[0] if errors else None
            return res

        decision = match.get('decision')
        pid = match.get('person_id')
        tid = match.get('template_id')
        candidates = list(match.get('candidates') or [])

        # unique clear confirmed match: if another candidate is also at/above
        # the calibrated threshold, refuse to guess / update.
        if decision == 'confirmed':
            threshold = match.get('threshold')
            if threshold is not None:
                try:
                    th = float(threshold)
                    others = [
                        c for c in candidates
                        if c.get('person_id') != pid and float(c.get('score', -1.0)) >= th
                    ]
                except Exception:
                    others = []
                if others:
                    decision = 'ambiguous'
                    pid = None
                    tid = None

        deferred['match'] = {
            'decision': match.get('decision'),
            'person_id': match.get('person_id'),
            'template_id': match.get('template_id'),
            'reason': match.get('reason'),
            'candidate_person_ids': [c.get('person_id') for c in candidates if c.get('person_id')],
        }
        if decision != match.get('decision'):
            deferred['match']['effective_decision'] = decision

        immediate_label = None
        plans = []
        existing_provisional = bool(
            entry is not None and entry.get('kind') == 'provisional'
            and entry.get('person_id') and not entry.get('isolated')
        )

        if decision == 'confirmed':
            label = self._resolve_person_label(pid, tid, kind='confirmed') if pid else self._neutral_label(cluster, 'unknown', 'confirmed_without_person')
            if label.get('kind') == 'matched':
                self._stats['matched'] += 1
                immediate_label = copy.deepcopy(label)
                if entry is not None:
                    label['cluster'] = entry['cluster']; label['speaker_tag'] = entry['speaker_tag']
                    self._set_entry_from_person_label(entry, label, reason='confirmed_match')
                # auto-update only for a qualified, consented, unambiguous confirmed match
                self._maybe_auto_update(entry, label, tid, vec, quality_val, model, version,
                                        channel, uid, errors, deferred, res, plans)
            else:
                self._stats['unknown'] += 1
                if entry is not None:
                    self._set_entry_neutral(entry, 'unknown', 'matched_person_unavailable', pending=False)
                    label = self._label_from_entry(entry, kind='unknown', text=NEUTRAL_TEXT,
                                                   reason='matched_person_unavailable', pending=False, ask=False)
                else:
                    label = self._neutral_label(cluster, 'unknown', 'matched_person_unavailable')
                immediate_label = copy.deepcopy(label)

        elif decision == 'acquaintance':
            label = self._resolve_person_label(pid, tid, kind='acquaintance') if pid else self._neutral_label(cluster, 'unknown', 'acquaintance_without_person')
            if label.get('kind') == 'provisional':
                self._stats['provisional'] += 1
                immediate_label = copy.deepcopy(label)
                if entry is not None:
                    label['cluster'] = entry['cluster']; label['speaker_tag'] = entry['speaker_tag']
                    self._set_entry_from_person_label(entry, label, reason='acquaintance_binding')
            else:
                self._stats['unknown'] += 1
                if entry is not None:
                    self._set_entry_neutral(entry, 'unknown', 'acquaintance_person_unavailable', pending=False)
                    label = self._label_from_entry(entry, kind='unknown', text=NEUTRAL_TEXT,
                                                   reason='acquaintance_person_unavailable', pending=False, ask=False)
                else:
                    label = self._neutral_label(cluster, 'unknown', 'acquaintance_person_unavailable')
                immediate_label = copy.deepcopy(label)

        elif decision == 'ambiguous':
            self._stats['ambiguous'] += 1
            if existing_provisional:
                label = self._label_for_entry(entry)
                entry['reason'] = 'ambiguous_keeping_acquaintance'
                immediate_label = copy.deepcopy(label)
                deferred['learning'] = {'status': 'ambiguous_kept_acquaintance', 'person_id': entry.get('person_id')}
            else:
                if entry is not None:
                    entry['pending_candidate_person_ids'] = [c.get('person_id') for c in candidates if c.get('person_id')]
                    entry['pending_samples'] = []
                    self._set_entry_neutral(entry, 'ambiguous', 'ambiguous_match', pending=True, ask=True)
                    label = self._label_from_entry(entry)
                else:
                    label = self._neutral_label(cluster, 'ambiguous', 'ambiguous_match', pending=True, ask=True)
                immediate_label = copy.deepcopy(label)
                deferred['learning'] = {'status': 'pending_confirmation', 'reason': 'ambiguous_match',
                                        'candidate_person_ids': entry.get('pending_candidate_person_ids') if entry else [c.get('person_id') for c in candidates if c.get('person_id')]}

        elif decision in ('unknown', 'uncalibrated'):
            self._stats[decision] += 1
            if existing_provisional:
                label = self._label_for_entry(entry)
                entry['reason'] = '%s_keeping_acquaintance' % decision
                immediate_label = copy.deepcopy(label)
                deferred['learning'] = {'status': 'existing_acquaintance_kept', 'person_id': entry.get('person_id')}
            else:
                weak = self._is_weak_candidate(match)
                if weak:
                    self._stats['pending'] += 1
                    if entry is not None:
                        entry['pending_candidate_person_ids'] = [c.get('person_id') for c in candidates if c.get('person_id')]
                        entry['pending_samples'] = []
                        reason = 'weak_candidate_pending' if decision == 'unknown' else 'uncalibrated_with_candidates'
                        self._set_entry_neutral(entry, decision, reason, pending=True, ask=True)
                        label = self._label_from_entry(entry)
                    else:
                        reason = 'weak_candidate_pending' if decision == 'unknown' else 'uncalibrated_with_candidates'
                        label = self._neutral_label(cluster, decision, reason, pending=True, ask=True)
                    immediate_label = copy.deepcopy(label)
                    deferred['learning'] = {'status': 'pending_confirmation', 'reason': label.get('reason'),
                                            'candidate_person_ids': [c.get('person_id') for c in candidates if c.get('person_id')]}
                else:
                    # Truly new voice (or no templates/calibration yet): consensus buffering.
                    if cluster is None or entry is None:
                        if entry is not None:
                            self._set_entry_neutral(entry, decision, 'no_cluster', pending=False, ask=False)
                            label = self._label_from_entry(entry, kind=decision, reason='no_cluster', pending=False, ask=False)
                        else:
                            label = self._neutral_label(None, decision, 'no_cluster', pending=False, ask=False)
                        immediate_label = copy.deepcopy(label)
                        deferred['learning'] = {'status': 'skipped', 'reason': 'no_cluster'}
                    elif 'enroll' not in self.policy['scope']:
                        self._set_entry_neutral(entry, decision, 'enroll_not_consented', pending=False, ask=False)
                        label = self._label_from_entry(entry, kind=decision, reason='enroll_not_consented', pending=False, ask=False)
                        immediate_label = copy.deepcopy(label)
                        deferred['learning'] = {'status': 'skipped', 'reason': 'enroll_not_consented'}
                    else:
                        immediate_label = self._buffer_new_sound(
                            entry, cluster, decision, vec, quality_val, model, version,
                            channel, uid, errors, deferred, plans,
                        )
                        label = immediate_label
        else:
            # Defensive fallback for unexpected custody decision values.
            self._stats['unknown'] += 1
            if entry is not None:
                self._set_entry_neutral(entry, 'unknown', 'unexpected_match_decision', pending=False, ask=True)
                label = self._label_from_entry(entry, kind='unknown', text=NEUTRAL_TEXT,
                                               reason='unexpected_match_decision', pending=False, ask=True)
            else:
                label = self._neutral_label(cluster, 'unknown', 'unexpected_match_decision', pending=False, ask=True)
            immediate_label = copy.deepcopy(label)

        if immediate_label is None:
            immediate_label = copy.deepcopy(label)

        # 9) explicit observation text only -> learned soft claim; never scores/hard fields
        if not self._is_policy_opted_out_alone(utterance, cluster):
            self._handle_observation(utterance, uid, entry, immediate_label, errors, deferred, plans)

        # 9b) apply synchronous denials before freezing the result snapshot;
        # actual persistence jobs are enqueued only after the snapshot exists.
        enqueue_plans = []
        if plans and not self._ended and not self._closed:
            if self._policy_denied or self._globally_denied():
                for plan in plans:
                    key = {'enroll': 'enroll', 'update': 'update', 'observation': 'observation'}.get(plan.get('kind'))
                    if key:
                        if key == 'update':
                            deferred[key] = {'accepted': False, 'updated': False, 'reason': 'consent_denied'}
                        elif key == 'enroll':
                            deferred[key] = {'status': 'blocked', 'reason': 'consent_denied'}
                        else:
                            deferred[key] = {'written': False, 'reason': 'consent_denied'}
            else:
                enqueue_plans = list(plans)

        # 10) assemble result: immediate label preserved separately from current label
        current_label = self._label_for_entry(entry) if entry is not None else copy.deepcopy(label)
        res['accepted'] = True
        res['reason'] = 'ok'
        res['label'] = copy.deepcopy(immediate_label)
        res['current_label'] = copy.deepcopy(current_label)
        res['kind'] = current_label.get('kind')
        res['text'] = current_label.get('text')
        res['person_id'] = current_label.get('person_id')
        res['template_id'] = current_label.get('template_id')
        res['persisted'] = self._result_persisted(deferred)
        res['errors'] = list(errors)
        res['error'] = errors[0] if errors else None

        # 11) freeze an independent public snapshot BEFORE starting any worker.
        # The worker only mutates the private res/deferred/errors structures and
        # publishes later outcomes through outcome_for()/flush_pending()['results'];. 
        # the object returned here always keeps its queued status and never
        # changes due to worker scheduling.
        public_res = self._snapshot_result(res)
        with self._worker_lock:
            self._public_results[uid] = public_res
            if uid not in self._outcomes:
                self._outcomes[uid] = {
                    'utterance_id': uid,
                    'job_kind': None,
                    'deferred': copy.deepcopy(public_res.get('deferred') or {}),
                    'errors': list(public_res.get('errors') or []),
                    'error': public_res.get('error'),
                    'persisted': bool(public_res.get('persisted')),
                }

        # 12) enqueue persistence jobs AFTER the immediate decision and public
        # snapshot are fixed; nothing below waits for custody/store writes.
        if enqueue_plans:
            self._enqueue_plan({'kind': 'consent'}, res, deferred, errors)
            for plan in enqueue_plans:
                self._enqueue_plan(plan, res, deferred, errors)
        return public_res

    # ------------------------------------------------------------------ qualification / opt-out helpers
    def _is_opt_out(self, utterance, cluster, entry):
        if entry is not None and entry.get('opted_out'):
            return True
        p = self.policy
        if p is None:
            return False
        tokens = set(p['opt_out_participants']) | set(p['opt_out_clusters'])
        if cluster is not None and cluster in tokens:
            return True
        for key in ('participant_id', 'declared_person_id', 'participant', 'person_id',
                    'caller_id', 'speaker_id'):
            val = utterance.get(key)
            if isinstance(val, str) and val.strip() in tokens:
                return True
        for key in ('opt_out', 'opted_out', 'refused', 'consent_refused', 'objected',
                    'participant_opted_out', 'speaker_opted_out'):
            if key in utterance and _truthy(utterance.get(key)):
                return True
        status = utterance.get('consent_status')
        if status is None:
            status = utterance.get('consent')
        if status is False:
            return True
        if isinstance(status, str) and status.strip().lower() in _NEGATIVE_CONSENT:
            return True
        return False

    def _is_policy_opted_out_alone(self, utterance, cluster):
        # Used only as a final defensive guard before writing observation claims.
        if self.policy is None:
            return True
        tokens = set(self.policy['opt_out_participants']) | set(self.policy['opt_out_clusters'])
        if cluster is not None and cluster in tokens:
            return True
        for key in ('participant_id', 'declared_person_id', 'participant', 'person_id'):
            val = utterance.get(key)
            if isinstance(val, str) and val.strip() in tokens:
                return True
        return False

    def _qualify(self, utterance):
        exc = _excluded_reason(utterance)
        if exc:
            return False, {'reason': 'excluded_fragment', 'detail': exc}
        try:
            duration = _normalize_duration(utterance.get('duration_ms'))
        except ValueError as exc:
            return False, {'reason': 'invalid_duration', 'detail': str(exc)}
        if duration < self.min_duration_ms:
            return False, {'reason': 'duration_too_short',
                           'detail': 'duration_ms=%s < %s' % (duration, self.min_duration_ms)}
        try:
            quality_val = _normalize_quality(utterance.get('quality'))
        except ValueError as exc:
            return False, {'reason': 'invalid_quality', 'detail': str(exc)}
        if quality_val < self.min_quality:
            return False, {'reason': 'quality_too_low',
                           'detail': 'quality=%s < %s' % (quality_val, self.min_quality)}
        try:
            vec = _normalize_embedding(utterance.get('embedding'))
        except ValueError as exc:
            return False, {'reason': 'invalid_embedding', 'detail': str(exc)}
        try:
            model = _norm_model(utterance.get('model')) if utterance.get('model') is not None else self.model
        except ValueError as exc:
            return False, {'reason': 'invalid_model', 'detail': str(exc)}
        try:
            version = _norm_version(utterance.get('model_version')) if utterance.get('model_version') is not None else self.model_version
        except ValueError as exc:
            return False, {'reason': 'invalid_model_version', 'detail': str(exc)}
        try:
            if utterance.get('channel') is not None:
                channel = _norm_channel(utterance.get('channel'))
            else:
                channel = self.channel
        except ValueError as exc:
            return False, {'reason': 'invalid_channel', 'detail': str(exc)}
        return True, {
            'embedding': vec, 'quality': quality_val, 'duration_ms': duration,
            'model': model, 'model_version': version, 'channel': channel,
        }

    def _is_weak_candidate(self, match):
        candidates = match.get('candidates') or []
        if not candidates:
            return False
        threshold = match.get('threshold')
        if threshold is None:
            # Cannot judge open-set proximity without calibration -> do not create
            # a new person next to an existing candidate; keep it pending.
            return True
        try:
            th = float(threshold)
            top_score = float(match.get('score', candidates[0].get('score', 0.0)))
        except Exception:
            return True
        return top_score >= th - self.weak_match_window

    # ------------------------------------------------------------------ new-sound consensus / enrollment
    def _unique_acquaintance_name(self, cluster):
        base = self.acquaintance_name
        names = set()
        try:
            snap = self.store.read_snapshot()
            for p in (snap.get('persons') or {}).values():
                if isinstance(p, Mapping) and p.get('status') != 'deleted':
                    dn = p.get('display_name')
                    if isinstance(dn, str):
                        names.add(dn)
        except Exception:
            pass
        if base not in names:
            return base
        candidate = '%s（%s）' % (base, cluster)
        if candidate not in names:
            return candidate
        idx = 2
        while '%s（%s #%d）' % (base, cluster, idx) in names:
            idx += 1
        return '%s（%s #%d）' % (base, cluster, idx)

    def _samples_consistent(self, samples):
        for i in range(len(samples)):
            for j in range(i + 1, len(samples)):
                if _cosine(samples[i]['embedding'], samples[j]['embedding']) + 1e-12 < self.consistency_threshold:
                    return False
        return True

    def _buffer_new_sound(self, entry, cluster, decision, vec, quality_val, model, version,
                          channel, uid, errors, deferred, plans):
        entry['pending_candidate_person_ids'] = []
        entry['isolated'] = False
        if entry.get('enroll_pending'):
            self._set_entry_neutral(entry, decision, 'awaiting_enrollment', pending=True, ask=False)
            deferred['learning'] = {'status': 'enrollment_queued', 'required': self.min_samples}
            return self._label_from_entry(entry, kind=decision, reason='awaiting_enrollment',
                                          pending=True, ask=False)
        sample = {
            'embedding': vec, 'quality': float(quality_val), 'duration_ms': None,
            'model': model, 'model_version': version, 'channel': channel,
            'utterance_id': uid,
        }
        buf = entry.get('pending_samples') or []
        if buf:
            first = buf[0]
            if _norm_version(first.get('model')) != model or _norm_version(first.get('model_version')) != version:
                # model/version vectors are not comparable; start a fresh buffer.
                entry['pending_samples'] = [sample]
                self._set_entry_neutral(entry, decision, 'model_version_changed', pending=True, ask=False)
                deferred['learning'] = {'status': 'buffered', 'samples': 1,
                                        'required': self.min_samples, 'reason': 'model_version_changed'}
                return self._label_from_entry(entry, kind=decision, reason='model_version_changed',
                                              pending=True, ask=False)
            if (first.get('channel') or 'default') != (channel or 'default') and not _channels_compatible(first.get('channel'), channel):
                # Different incompatible channels should not be pooled into one
                # new initial template; keep as pending candidate, never enroll.
                entry['pending_samples'] = []
                entry['pending_candidate_person_ids'] = []
                self._set_entry_neutral(entry, decision, 'inconsistent_channel', pending=True, ask=True)
                self._stats['inconsistent_samples'] += 1
                deferred['learning'] = {'status': 'pending_confirmation', 'reason': 'inconsistent_channel'}
                return self._label_from_entry(entry, kind=decision, reason='inconsistent_channel',
                                              pending=True, ask=True)
        entry['pending_samples'].append(sample)
        if len(entry['pending_samples']) > self.max_pending_samples:
            entry['pending_samples'] = entry['pending_samples'][-self.max_pending_samples:]
        buf = entry['pending_samples']

        if len(buf) >= 2 and not self._samples_consistent(buf):
            # bad/inconsistent clips never become a person or template; clear
            # the vectors and land as a pending candidate (no duplicate cards).
            entry['pending_samples'] = []
            entry['pending_candidate_person_ids'] = []
            self._stats['inconsistent_samples'] += 1
            self._set_entry_neutral(entry, decision, 'inconsistent_samples', pending=True, ask=True)
            deferred['learning'] = {'status': 'pending_confirmation', 'reason': 'inconsistent_samples'}
            return self._label_from_entry(entry, kind=decision, reason='inconsistent_samples',
                                          pending=True, ask=True)

        if len(buf) < self.min_samples:
            self._set_entry_neutral(entry, decision, 'awaiting_more_samples', pending=True, ask=False)
            deferred['learning'] = {'status': 'buffered', 'samples': len(buf),
                                    'required': self.min_samples}
            return self._label_from_entry(entry, kind=decision, reason='awaiting_more_samples',
                                          pending=True, ask=False)

        # consensus reached -> decide to remember (authorized by notice policy);
        # the actual store/custody write happens in the background worker.
        pre_label = self._label_from_entry(entry, kind=decision, reason='new_voice',
                                           pending=True, ask=False)
        n = len(buf)
        refs = [s.get('utterance_id') for s in buf]
        model_use = buf[0].get('model') or self.model
        version_use = buf[0].get('model_version') or ''
        channel_use = buf[0].get('channel') or 'default'
        mean_vec = np.mean(np.stack([np.asarray(s['embedding'], dtype=np.float64) for s in buf], axis=0), axis=0)
        mean_vec = _normalize_embedding(mean_vec)
        quality_use = float(np.mean([float(s.get('quality', 0.0)) for s in buf]))
        evidence = [{'type': 'message', 'ref': r or uid, 'note': 'call_voice_qualified_clip'} for r in refs]
        evidence.append({
            'type': 'call_notice', 'ref': self.policy['notice_ref'],
            'note': 'version=%s; session=%s; samples=%d' % (self.policy['notice_version'], self.session_id, n),
        })
        entry['pending_samples'] = []
        entry['pending_candidate_person_ids'] = []
        entry['enroll_pending'] = True
        self._set_entry_neutral(entry, decision, 'awaiting_enrollment', pending=True, ask=False)
        deferred['enroll'] = {'status': 'queued', 'samples': n, 'required': self.min_samples}
        deferred['learning'] = {'status': 'enrollment_queued', 'samples': n,
                                'required': self.min_samples}
        plans.append({
            'kind': 'enroll', 'entry': entry, 'cluster': cluster,
            'mean_vec': mean_vec, 'model': model_use, 'model_version': version_use,
            'channel': channel_use, 'quality': quality_use, 'evidence': evidence,
            'samples': n, 'uid': uid, 'utterance_ids': refs,
        })
        return pre_label

    # ------------------------------------------------------------------ confirmed auto-update (planning)
    def _maybe_auto_update(self, entry, label, tid, vec, quality_val, model, version,
                           channel, uid, errors, deferred, res, plans=None):
        if not self.auto_update:
            deferred['update'] = {'accepted': False, 'reason': 'auto_update_disabled'}
            return
        if self.policy is None or 'auto_update' not in self.policy['scope']:
            deferred['update'] = {'accepted': False, 'reason': 'auto_update_not_consented'}
            return
        if not isinstance(tid, str) or not tid:
            deferred['update'] = {'accepted': False, 'reason': 'no_template'}
            return
        if plans is None:
            plans = []
        # The actual custody.consider_update (which checks the person's own
        # person-level auto_update consent) runs in the async worker; the
        # immediate matched label never waits for it.
        plans.append({
            'kind': 'update', 'entry': entry, 'template_id': tid, 'vec': vec,
            'quality': quality_val, 'model': model, 'version': version,
            'channel': channel, 'uid': uid,
        })
        deferred['update'] = {'status': 'queued', 'accepted': None, 'updated': False}
    def _remember_observation(self, entry, text, field, utterance_id):
        if entry is None:
            return None
        for obs in entry['observations']:
            if obs.get('utterance_id') == utterance_id and obs.get('text') == text and obs.get('field') == field:
                return obs
        obs = {
            'text': text, 'field': field, 'utterance_id': utterance_id,
            'written_to': set(),
        }
        entry['observations'].append(obs)
        if len(entry['observations']) > 50:
            entry['observations'] = entry['observations'][-50:]
        return obs

    def _persist_observation(self, obs, pid, errors, deferred):
        if pid in obs['written_to']:
            return True
        evidence = [{
            'type': 'message',
            'ref': obs.get('utterance_id') or self.session_id,
            'note': 'call_observation',
        }]
        try:
            ev = self.store.record_claim(
                'person', pid, obs['field'], obs['text'],
                layer='learned', writer='self', basis='direct_observation',
                confidence=0.3, evidence=evidence,
            )
            obs['written_to'].add(pid)
            self._stats['observations'] += 1
            entry = deferred.setdefault('observations', [])
            if isinstance(entry, list):
                entry.append({'written': True, 'person_id': pid, 'field': obs['field']})
            return True
        except Exception as exc:
            self._stats['errors'] += 1
            msg = 'observation: %s: %s' % (type(exc).__name__, exc)
            errors.append(msg)
            deferred['observation'] = {'written': False, 'person_id': pid,
                                       'field': obs['field'], 'error': str(exc)}
            return False

    def _handle_observation(self, utterance, uid, entry, label, errors, deferred, plans=None):
        raw = utterance.get('observation')
        if raw is None:
            return
        nested_field = None
        if isinstance(raw, Mapping):
            nested_field = raw.get('field') or raw.get('observation_field') or raw.get('kind')
            raw = raw.get('text')
        if not isinstance(raw, str):
            errors.append('observation: observation must be explicit text')
            deferred['observation'] = {'written': False, 'error': 'observation must be text'}
            return
        text = raw.strip()
        if not text:
            return
        field = utterance.get('observation_field')
        if field is None:
            field = utterance.get('observation_kind')
        if field is None:
            field = nested_field
        if field is None:
            field = 'recent'
        if not isinstance(field, str) or field.strip() not in _ALLOWED_OBSERVATION_FIELDS:
            errors.append('observation: field must be one of recent/impression')
            deferred['observation'] = {'written': False, 'error': 'invalid_observation_field'}
            return
        field = field.strip()
        pid = None
        if entry is not None and entry.get('kind') in ('matched', 'provisional') and entry.get('person_id'):
            pid = entry['person_id']
        elif entry is None and isinstance(label, Mapping) and label.get('kind') in ('matched', 'provisional') and label.get('person_id'):
            pid = label.get('person_id')
        if plans is None:
            plans = []
        # If this utterance just triggered async enrollment, leave the observation
        # buffered on the entry; the enroll job drains observations once the new
        # card exists (so it never races the worker or targets a missing pid).
        has_enroll_plan = any(p.get('kind') == 'enroll' and p.get('entry') is entry for p in plans)
        obs = self._remember_observation(entry, text, field, uid)
        if obs is None:
            if pid is None or has_enroll_plan:
                return
            obs = {'text': text, 'field': field, 'utterance_id': uid, 'written_to': set()}
        if pid is not None and not has_enroll_plan and not (entry is not None and entry.get('enroll_pending')):
            if plans is not None:
                plans.append({'kind': 'observation', 'entry': entry, 'obs': obs, 'pid': pid})
            else:
                self._persist_observation(obs, pid, errors, deferred)
        # else: buffered in memory on the cluster only; never written until an
        # authorized card/confirmation exists.

    # ------------------------------------------------------------------ owner-only confirm / reject
    def _idempotent_confirm_result(self, entry, key, person_id):
        """Stable response for an already owner-confirmed cluster (no writes)."""
        chosen = entry.get('template_id')
        try:
            summary = self.custody.status(person_id)
        except Exception:
            summary = {}
        bound_ids = []
        for tid in self._entry_template_ids(entry):
            try:
                rec = self.custody.get_template(tid)
            except Exception:
                rec = None
            if self._template_already_confirmed(rec, person_id, summary):
                bound_ids.append(tid)
        if chosen not in bound_ids and bound_ids:
            chosen = bound_ids[-1]
        label = self._resolve_person_label(person_id, chosen, kind='confirmed')
        label['cluster'] = key
        label['speaker_tag'] = entry['speaker_tag']
        label['reason'] = 'owner_confirmed'
        self._stats['confirmations'] += 1
        return {
            'ok': True,
            'cluster': key,
            'person_id': person_id,
            'template_ids': list(bound_ids),
            'bound_template_ids': list(bound_ids),
            'bound': [],
            'template_id': chosen,
            'label': copy.deepcopy(label),
            'text': label.get('text'),
            'errors': [],
            'warnings': [],
            'observations': [],
            'merged_old_person': False,
            'merge_event_id': None,
            'old_person_id': None,
            'old_person_status': None,
            'idempotent': True,
            'already_confirmed': True,
        }

    def confirm_speaker(self, cluster, person_id, *, by='owner', basis=''):
        if by != 'owner':
            raise AuthorityError('only the owner may confirm/rebind a call speaker')
        self._require_persistence('confirm_speaker')
        # Owner confirmation is authoritative and synchronous: settle any async
        # enroll/observation jobs for this call first so the provisional card
        # and its observations exist before promotion.
        self.flush_pending()
        if not isinstance(person_id, str) or not person_id.strip():
            raise ValidationError('person_id must be a non-empty string')
        if basis is not None and not isinstance(basis, str):
            raise ValidationError('basis must be a string')
        basis = basis or ''
        try:
            key = _norm_cluster(cluster)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        if key is None:
            raise ValidationError('cluster is required')
        try:
            target = self.store.get_person(person_id)
        except Exception as exc:
            raise CallVoiceSessionError('could not read person: %s' % exc) from exc
        if not isinstance(target, Mapping) or target.get('status') not in ('active', 'archived'):
            raise NotFoundError('person not found or not active: %s' % person_id)
        if target.get('provisional'):
            raise ValidationError('confirm_speaker target must be a confirmed person')
        entry = self._clusters.get(key)
        if entry is not None:
            if entry.get('opted_out'):
                raise CallVoiceSessionError('cannot confirm an opted-out speaker cluster')
            if self._already_confirmed_entry(entry, person_id):
                return self._idempotent_confirm_result(entry, key, person_id)
        try:
            self._ensure_consent()
        except Exception as exc:
            raise CallVoiceSessionError('could not record call notice consent: %s' % exc) from exc
        try:
            target_consent_id = self._ensure_person_enroll_consent(
                person_id, basis=basis or 'owner_confirmed_in_call')
        except Exception as exc:
            raise CallVoiceSessionError('could not record person-level enroll consent: %s' % exc) from exc
        entry = self._clusters.get(key)
        if entry is None:
            entry = self._ensure_entry(key)
        if entry.get('opted_out'):
            raise CallVoiceSessionError('cannot confirm an opted-out speaker cluster')

        old_pid = entry.get('person_id')
        tids = []
        if entry.get('template_id'):
            tids.append(entry['template_id'])
        for t in entry.get('known_template_ids') or []:
            if t and t not in tids:
                tids.append(t)
        # active templates belonging to the old (e.g. acquaintance) person are
        # part of the temporary group binding being promoted.
        if old_pid and old_pid != person_id:
            try:
                ps = self.custody.status(old_pid)
                for tpl in ps.get('templates') or []:
                    t = tpl.get('id') or tpl.get('template_id')
                    if not t or t in tids:
                        continue
                    if tpl.get('lifecycle') == 'active' and tpl.get('active', True) and not tpl.get('quarantined'):
                        tids.append(t)
            except Exception:
                pass

        try:
            target_summary = self.custody.status(person_id)
        except Exception:
            target_summary = {}
        bound = []
        bind_errors = []
        for tid in tids:
            try:
                rec = self.custody.get_template(tid)
            except Exception:
                rec = None
            if not isinstance(rec, Mapping):
                continue
            if rec.get('lifecycle') in ('deleted', 'superseded', 'rolled_back'):
                continue
            if self._template_already_confirmed(rec, person_id, target_summary):
                bound.append(tid)
                if tid not in entry['known_template_ids']:
                    entry['known_template_ids'].append(tid)
                continue
            try:
                out = self.custody.bind(tid, person_id, by='owner',
                                        basis=basis or 'owner_confirmed_in_call',
                                        consent_id=target_consent_id)
                bound.append(tid)
                if tid not in entry['known_template_ids']:
                    entry['known_template_ids'].append(tid)
                if isinstance(out, Mapping) and out.get('id') and out.get('id') not in entry['known_template_ids']:
                    entry['known_template_ids'].append(out.get('id'))
            except Exception as exc:
                bind_errors.append('%s: %s' % (tid, exc))

        # If there was no template yet but owner confirmation follows qualified
        # buffered clips, enroll the target's template under owner authority.
        if not tids and not bound and entry.get('pending_samples'):
            try:
                buf = entry['pending_samples']
                mean_vec = _normalize_embedding(np.mean(
                    np.stack([np.asarray(s['embedding'], dtype=np.float64) for s in buf], axis=0), axis=0))
                first = buf[0]
                tpl = self.custody.enroll(
                    person_id, mean_vec, consent_id=target_consent_id,
                    model=first.get('model') or self.model,
                    model_version=first.get('model_version') or '',
                    channel=first.get('channel') or 'default',
                    quality=float(np.mean([float(s.get('quality', 0.0)) for s in buf])),
                    writer='owner', status='confirmed', bind='owner_confirm',
                    evidence_ref=self._evidence_ref('owner_confirm', entry.get('last_utterance_id') or self.session_id),
                )
                tid = tpl.get('id') or tpl.get('template_id')
                if tid:
                    bound.append(tid)
                    entry['known_template_ids'].append(tid)
            except Exception as exc:
                bind_errors.append('enroll: %s' % exc)

        if bind_errors and not bound and tids:
            raise CallVoiceSessionError('could not bind voiceprint template(s): %s' % '; '.join(bind_errors))

        # H-4: an owner confirmation of an auto-created provisional card must
        # not leave a duplicate active acquaintance card behind.  Merge it into
        # the confirmed target so learned observations project onto the target.
        merged_old = False
        merge_event_id = None
        old_status = None
        warnings = []
        if old_pid and old_pid != person_id:
            old_person = None
            try:
                old_person = self.store.get_person(old_pid)
            except Exception as exc:
                warnings.append('old_person_unreadable: %s' % exc)
            if isinstance(old_person, Mapping):
                old_status = old_person.get('status')
                is_provisional = bool(old_person.get('provisional'))
                created_here = old_pid in (entry.get('created_person_ids') or [])
                if old_status == 'active' and (is_provisional or created_here):
                    try:
                        mev = self.store.merge_persons(
                            [old_pid], person_id, writer='owner',
                            basis='owner_confirmed_in_call',
                            evidence=[{
                                'type': 'owner_statement',
                                'ref': 'call:%s:confirm:%s' % (self.session_id, old_pid),
                                'note': basis or 'owner_confirmed_in_call',
                            }],
                        )
                        merged_old = True
                        merge_event_id = mev.get('id') if isinstance(mev, Mapping) else None
                        old_status = 'merged'
                    except Exception as exc:
                        warnings.append('merge_old_person_failed: %s' % exc)
                        try:
                            self.store.archive_person(old_pid, writer='owner',
                                                      basis='owner_confirmed_in_call')
                            old_status = 'archived'
                        except Exception as exc2:
                            warnings.append('archive_old_person_failed: %s' % exc2)
                elif old_status == 'active':
                    # Not an auto-created acquaintance card: do not silently merge
                    # a different confirmed person; report it for owner review.
                    warnings.append('old_person_not_provisional:%s' % old_pid)
            if old_pid and old_pid != person_id and old_status in ('merged', 'archived'):
                # Reconcile custody person state with the owner merge/archive so
                # custody.status(old_pid).person_status is merged immediately.
                # Failure is non-fatal: the call label still resolves to target.
                try:
                    self.custody.sync_with_ledger(self.store)
                except Exception as exc:
                    warnings.append('sync_with_ledger_failed: %s' % exc)

        entry['pending_samples'] = []
        entry['pending_candidate_person_ids'] = []
        entry['enroll_pending'] = False
        entry['pending'] = False
        entry['isolated'] = False
        entry['reason'] = 'owner_confirmed'
        entry['rejected_candidate_ids'].discard(person_id)
        chosen_tid = bound[-1] if bound else (entry.get('template_id') if entry.get('person_id') == person_id else None)
        label = self._resolve_person_label(person_id, chosen_tid, kind='confirmed')
        label['cluster'] = key; label['speaker_tag'] = entry['speaker_tag']
        label['reason'] = 'owner_confirmed'
        self._set_entry_from_person_label(entry, label, reason='owner_confirmed')
        entry['template_id'] = chosen_tid
        entry['isolated'] = False
        previous = entry.setdefault('previous_person_ids', [])
        if old_pid and old_pid != person_id and old_pid not in previous:
            previous.append(old_pid)
        created = entry.setdefault('created_person_ids', [])
        if old_pid and old_pid != person_id and old_pid in created:
            created.remove(old_pid)

        # Keep other temporary clusters mapped to the same provisional person or
        # bound templates in sync with the owner's confirmation.
        bound_set = set(bound) | set(tids)
        for other_key, other in self._clusters.items():
            if other is entry or other.get('opted_out'):
                continue
            same_person = old_pid and other.get('person_id') == old_pid
            same_template = bool(set(other.get('known_template_ids') or []) & bound_set) or (
                other.get('template_id') in bound_set)
            if other.get('person_id') == person_id or same_person or same_template:
                other_tid = chosen_tid if chosen_tid else other.get('template_id')
                olabel = self._resolve_person_label(person_id, other_tid, kind='confirmed')
                olabel['cluster'] = other_key; olabel['speaker_tag'] = other['speaker_tag']
                olabel['reason'] = 'owner_confirmed'
                self._set_entry_from_person_label(other, olabel, reason='owner_confirmed')
                other['isolated'] = False
                other['pending'] = False
                other['pending_samples'] = []
                other['enroll_pending'] = False
                other['rejected_candidate_ids'].discard(person_id)
                for t in bound:
                    if t not in other['known_template_ids']:
                        other['known_template_ids'].append(t)

        obs_errors = []
        obs_deferred = {}
        for obs in list(entry.get('observations') or []):
            obs.setdefault('written_to', set())
            if merged_old and old_pid in obs['written_to']:
                # The old card's learned claim is projected onto the target by
                # the owner merge; avoid writing a duplicate claim.
                obs['written_to'].add(person_id)
            if person_id not in obs['written_to']:
                self._persist_observation(obs, person_id, obs_errors, obs_deferred)
        self._stats['confirmations'] += 1
        all_errors = list(bind_errors) + list(obs_errors)
        return {
            'ok': True,
            'cluster': key,
            'person_id': person_id,
            'template_ids': list(bound),
            'bound_template_ids': list(bound),
            'bound': list(bound),
            'template_id': chosen_tid,
            'label': copy.deepcopy(label),
            'text': label.get('text'),
            'errors': all_errors,
            'warnings': warnings,
            'observations': obs_deferred.get('observations', []),
            'merged_old_person': merged_old,
            'merge_event_id': merge_event_id,
            'old_person_id': old_pid if old_pid and old_pid != person_id else None,
            'old_person_status': old_status,
            'idempotent': False,
            'already_confirmed': False,
        }

    def reject_speaker(self, cluster, candidate_person_id, *, by='owner', reason=''):
        if by != 'owner':
            raise AuthorityError('only the owner may reject/quarantine a call speaker candidate')
        self._require_persistence('reject_speaker')
        # settle any pending async enroll/update/observation before isolating
        self.flush_pending()
        if not isinstance(candidate_person_id, str) or not candidate_person_id.strip():
            raise ValidationError('candidate_person_id must be a non-empty string')
        if reason is not None and not isinstance(reason, str):
            raise ValidationError('reason must be a string')
        try:
            key = _norm_cluster(cluster)
        except ValueError as exc:
            raise ValidationError(str(exc)) from exc
        if key is None:
            raise ValidationError('cluster is required')
        entry = self._clusters.get(key)
        if entry is None:
            entry = self._ensure_entry(key)
        reason_text = reason or 'owner_rejected_call_speaker'
        candidate = candidate_person_id.strip()
        errors = []
        quarantined = []

        # Quarantine the specific template(s) this cluster matched / knew for the
        # rejected candidate, then apply candidate-level rejection so no old
        # template of that candidate can keep recognizing through a wrong binding.
        cluster_templates = []
        if entry.get('template_id'):
            cluster_templates.append(entry['template_id'])
        for t in entry.get('known_template_ids') or []:
            if t and t not in cluster_templates:
                cluster_templates.append(t)
        for tid in cluster_templates:
            try:
                rec = self.custody.get_template(tid)
            except Exception:
                rec = None
            if not isinstance(rec, Mapping):
                continue
            if rec.get('person_id') != candidate:
                continue
            if rec.get('quarantined') or rec.get('lifecycle') == 'quarantined':
                if tid not in quarantined:
                    quarantined.append(tid)
                continue
            if rec.get('lifecycle') != 'active' or not rec.get('active', True):
                continue
            try:
                out = self.custody.reject(template_id=tid, candidate_person_id=candidate,
                                           by='owner', reason=reason_text)
                out_id = out.get('id') if isinstance(out, Mapping) else None
                if out_id and out_id not in quarantined:
                    quarantined.append(out_id)
                elif tid not in quarantined:
                    quarantined.append(tid)
            except Exception as exc:
                errors.append('template %s: %s' % (tid, exc))
        try:
            res = self.custody.reject(candidate_person_id=candidate, by='owner', reason=reason_text)
            if isinstance(res, list):
                for rec in res:
                    if isinstance(rec, Mapping):
                        rid = rec.get('id') or rec.get('template_id')
                        if rid and rid not in quarantined:
                            quarantined.append(rid)
        except Exception as exc:
            errors.append('candidate %s: %s' % (candidate, exc))

        affected = False
        for other_key, other in self._clusters.items():
            same_person = other.get('person_id') == candidate
            same_template = bool(set(other.get('known_template_ids') or []) & set(quarantined)) or (
                other.get('template_id') in quarantined)
            if other is entry or same_person or same_template:
                affected = True
                other['pending_samples'] = []
                other['pending_candidate_person_ids'] = []
                other['provisional'] = False
                self._set_entry_neutral(other, 'ambiguous', 'candidate_rejected', pending=True, ask=True)
                other['isolated'] = True
                other['rejected_candidate_ids'].add(candidate)
                if other is not entry and other.get('person_id') == candidate:
                    other['person_id'] = None
                    other['template_id'] = None
        if not affected:
            entry['pending_samples'] = []
            entry['provisional'] = False
            self._set_entry_neutral(entry, 'ambiguous', 'candidate_rejected', pending=True, ask=True)
            entry['isolated'] = True
            entry['rejected_candidate_ids'].add(candidate)
        # Ensure entry itself is marked isolated even if loop had already set it.
        entry['isolated'] = True
        entry['rejected_candidate_ids'].add(candidate)
        self._stats['rejections'] += 1
        self._stats['quarantined_templates'] += len(quarantined)
        label = self._label_for_entry(entry)
        label['isolated'] = True
        label['ask'] = True
        label['text'] = NEUTRAL_TEXT
        label['label'] = NEUTRAL_TEXT
        return {
            'ok': True,
            'cluster': key,
            'candidate_person_id': candidate,
            'quarantined_template_ids': list(quarantined),
            'quarantined': list(quarantined),
            'isolated': True,
            'label': copy.deepcopy(label),
            'text': label.get('text'),
            'errors': errors,
        }

    # ------------------------------------------------------------------ pending / end / summary
    def _result_persisted(self, deferred):
        if isinstance(deferred.get('enroll'), Mapping) and deferred['enroll'].get('status') == 'enrolled':
            return True
        if isinstance(deferred.get('update'), Mapping) and deferred['update'].get('updated'):
            return True
        obs = deferred.get('observations')
        if isinstance(obs, list) and any(isinstance(x, Mapping) and x.get('written') for x in obs):
            return True
        return False

    def flush_pending(self, timeout=None):
        """Wait for queued async persistence jobs to finish.

        Returns counts of jobs completed during this call, remaining pending
        jobs, buffered in-memory samples, and recent async error strings.
        Never raises persistence errors into the call loop.
        """
        deadline = None
        if timeout is not None:
            try:
                deadline = time.monotonic() + max(0.0, float(timeout))
            except (TypeError, ValueError):
                deadline = time.monotonic()
        with self._pending_cond:
            flushed_start = self._completed_jobs
            while self._pending_count > 0:
                if deadline is not None:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        break
                    self._pending_cond.wait(remaining)
                else:
                    self._pending_cond.wait(0.5)
            pending = self._pending_count
            flushed = self._completed_jobs - flushed_start
        pending_samples = sum(len(e.get('pending_samples') or []) for e in self._clusters.values())
        with self._worker_lock:
            results = copy.deepcopy(self._outcomes)
            # Explicit synchronization point: legacy callers read results from
            # the dict originally returned by process_utterance() after calling
            # flush_pending(). Reconcile those snapshots here (never in the
            # worker thread), so a pre-flush read always sees 'queued'.
            for uid, pub in self._public_results.items():
                outcome = self._outcomes.get(uid)
                if not isinstance(outcome, Mapping) or not isinstance(pub, dict):
                    continue
                pub['deferred'] = copy.deepcopy(outcome.get('deferred') or {})
                pub['errors'] = list(outcome.get('errors') or [])
                pub['error'] = outcome.get('error')
                pub['persisted'] = bool(outcome.get('persisted'))
        return {
            'flushed': flushed,
            'completed': flushed,
            'pending': pending,
            'pending_samples': pending_samples,
            'done': pending == 0,
            'errors': list(self._async_errors[-20:]),
            'results': results,
        }

    def close(self, timeout=None):
        """Flush queued work and stop the background worker thread.

        The worker is always a daemon thread; close() joins it after the queue
        drains so no thread is left behind on normal shutdown.
        """
        res = self.flush_pending(timeout=timeout)
        thread_to_stop = None
        with self._worker_lock:
            t = self._worker_thread
            if t is not None and t.is_alive() and res.get('pending', 0) == 0:
                self._queue.put(None)
                thread_to_stop = t
        if thread_to_stop is not None:
            join_timeout = 5.0 if timeout is None else max(0.1, float(timeout))
            thread_to_stop.join(join_timeout)
        with self._worker_lock:
            if self._worker_thread is thread_to_stop and thread_to_stop is not None and not thread_to_stop.is_alive():
                self._worker_thread = None
            if res.get('pending', 0) == 0:
                self._closed = True
            alive = bool(self._worker_thread is not None and self._worker_thread.is_alive())
        res['closed'] = not alive
        return res

    def discard_pending(self):
        discarded_samples = 0
        discarded_observations = 0
        cancelled_jobs = self._cancel_all_jobs()
        for entry in self._clusters.values():
            buf = entry.get('pending_samples') or []
            discarded_samples += len(buf)
            entry['pending_samples'] = []
            entry['enroll_pending'] = False
            kept = []
            for obs in entry.get('observations') or []:
                if obs.get('written_to'):
                    kept.append(obs)
                else:
                    discarded_observations += 1
            entry['observations'] = kept
            entry['pending_candidate_person_ids'] = []
            if entry.get('pending') and entry.get('kind') in ('unknown', 'uncalibrated', 'ambiguous'):
                entry['pending'] = False
                entry['ask'] = False
                if not entry.get('isolated'):
                    entry['reason'] = 'pending_discarded'
        return {
            'ok': True,
            'discarded_samples': discarded_samples,
            'discarded_observations': discarded_observations,
            'cancelled_jobs': cancelled_jobs,
            'persisted': False,
        }

    def _build_summary(self):
        confirmed = 0
        acquaintance = 0
        pending = 0
        for e in self._clusters.values():
            if e.get('opted_out'):
                continue
            kind = e.get('kind')
            if kind == 'matched':
                confirmed += 1
            elif kind == 'provisional':
                acquaintance += 1
            if e.get('pending') and not e.get('isolated') and kind not in ('matched', 'provisional'):
                pending += 1
        stats = copy.deepcopy(self._stats)
        updates = stats.get('updates', 0)
        rejected = stats.get('rejections', 0)
        counts = {
            'confirmed': confirmed,
            'acquaintance': acquaintance,
            'provisional': acquaintance,
            'pending': pending,
            'updates': updates,
            'rejected': rejected,
            'utterances': stats.get('utterances', 0),
            'qualified': stats.get('qualified', 0),
            'opt_out': stats.get('opt_out', 0),
            'cards_created': stats.get('cards_created', 0),
            'templates_enrolled': stats.get('templates_enrolled', 0),
            'observations': stats.get('observations', 0),
            'confirmations': stats.get('confirmations', 0),
            'errors': stats.get('errors', 0),
        }
        return {
            'session_id': self.session_id,
            'ended': True,
            'enabled': self.enabled,
            'persistence_enabled': bool(self.enabled and self.policy is not None),
            'confirmed': confirmed,
            'acquaintance': acquaintance,
            'provisional': acquaintance,
            'pending': pending,
            'updates': updates,
            'updated': updates,
            'rejected': rejected,
            'confirmed_count': confirmed,
            'acquaintance_count': acquaintance,
            'pending_count': pending,
            'update_count': updates,
            'rejected_count': rejected,
            'cards_created': stats.get('cards_created', 0),
            'templates_enrolled': stats.get('templates_enrolled', 0),
            'observations': stats.get('observations', 0),
            'counts': counts,
            'stats': stats,
        }

    def end_session(self):
        if self._ended and self._last_summary is not None:
            return copy.deepcopy(self._last_summary)
        # Drain authorized async persistence before dropping in-memory groups.
        # Persisted acquaintance cards / templates / claims are never deleted.
        try:
            self.close(timeout=5.0)
        except Exception:
            try:
                self.flush_pending(timeout=5.0)
            except Exception:
                pass
        summary = self._build_summary()
        for entry in self._clusters.values():
            entry['pending_samples'] = []
            entry['pending_candidate_person_ids'] = []
            for obs in entry.get('observations') or []:
                obs['written_to'] = set(obs.get('written_to') or ())
        self._clusters.clear()
        self._ended = True
        self._consent_id = None
        self._stats['ended'] += 1
        self._last_summary = copy.deepcopy(summary)
        return copy.deepcopy(summary)
