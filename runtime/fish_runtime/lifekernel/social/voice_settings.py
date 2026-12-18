# -*- coding: utf-8 -*-
"""In-call voice recognition settings (告知/识人模式).

Design: docs/design-social-profiles-and-network-2026-12-18.md §7.1 / §7.5
Contract: docs/design-social-wiring-contract-2026-12-18.md §1

Only this module writes `<data_root>/state/social/voiceprints/settings.json`.
The file is metadata only (no biometric data) and is written atomically.
"""
from __future__ import annotations

import copy
import datetime
import json
import os
import tempfile

from .errors import ValidationError
from .ledger import resolve_data_root

__all__ = [
    'DEFAULT_NOTICE_TEXT',
    'read_voice_settings',
    'write_voice_settings',
    'call_consent_policy',
    'settings_path',
]

# Default in-call notice shown/read to participants before speaker recognition.
DEFAULT_NOTICE_TEXT = (
    '本次通话可能开启通话识人模式：小满会识别说话人的声音，用于更新人物档案与声纹模板。'
    '参与者可以随时拒绝；拒绝后不会为其建立声纹模板或保存声音样本。'
)

ALLOWED_SCOPES = ('enroll', 'auto_update', 'match')
MAX_NOTICE_TEXT = 2000
MAX_NOTICE_VERSION = 64
MAX_CALL_ID = 200


def _defaults():
    return {
        'enabled': False,
        'notice_text': DEFAULT_NOTICE_TEXT,
        'notice_version': 'v1',
        'scope': ['enroll', 'auto_update'],
        'auto_update': True,
        'updated_at': None,
    }


def settings_path(data_root=None):
    root = resolve_data_root(data_root)
    return os.path.join(root, 'state', 'social', 'voiceprints', 'settings.json')


def _now_iso(now=None):
    if now is None:
        dt = datetime.datetime.now(datetime.timezone.utc)
    elif isinstance(now, datetime.datetime):
        dt = now
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=datetime.timezone.utc)
    elif isinstance(now, str):
        text = now.strip()
        if not text:
            raise ValidationError('now 不能为空')
        return text
    else:
        raise ValidationError('now 必须是时间字符串或 datetime')
    return dt.astimezone(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def _atomic_write_json(path, payload):
    directory = os.path.dirname(path)
    os.makedirs(directory, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(prefix='.settings-', suffix='.tmp', dir=directory)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as fh:
            json.dump(payload, fh, ensure_ascii=False, indent=2, sort_keys=True)
            fh.write('\n')
            fh.flush()
            try:
                os.fsync(fh.fileno())
            except OSError:
                pass
        os.replace(tmp_path, path)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise


def _norm_scope_value(raw):
    """Validate/normalize a scope list or string for writes."""
    if isinstance(raw, str):
        parts = [p for p in raw.replace(',', ' ').split() if p]
    elif isinstance(raw, (list, tuple)):
        parts = []
        for item in raw:
            if not isinstance(item, str):
                raise ValidationError('scope 只能包含字符串')
            text = item.strip()
            if text:
                parts.append(text)
    else:
        raise ValidationError('scope 必须是列表或字符串')
    out = []
    for part in parts:
        if part not in ALLOWED_SCOPES:
            raise ValidationError('scope 只允许 enroll、auto_update、match')
        if part not in out:
            out.append(part)
    if not out:
        raise ValidationError('scope 不能为空')
    return out


def _read_raw(path):
    if not os.path.isfile(path):
        return None
    try:
        with open(path, 'r', encoding='utf-8') as fh:
            data = json.load(fh)
    except Exception:
        return None
    return data if isinstance(data, dict) else None


def _sanitize_stored(raw):
    """Tolerant read path: corrupt/typed-wrong fields fall back to defaults."""
    out = _defaults()
    if not isinstance(raw, dict):
        return out
    enabled = raw.get('enabled')
    if isinstance(enabled, bool):
        out['enabled'] = enabled
    notice_text = raw.get('notice_text')
    if isinstance(notice_text, str) and notice_text.strip() and len(notice_text) <= MAX_NOTICE_TEXT:
        out['notice_text'] = notice_text
    notice_version = raw.get('notice_version')
    if isinstance(notice_version, str) and notice_version.strip() and len(notice_version) <= MAX_NOTICE_VERSION:
        out['notice_version'] = notice_version.strip()
    auto_update = raw.get('auto_update')
    if isinstance(auto_update, bool):
        out['auto_update'] = auto_update
    scope_raw = raw.get('scope')
    scope_parts = None
    if isinstance(scope_raw, str):
        scope_parts = scope_raw.replace(',', ' ').split()
    elif isinstance(scope_raw, (list, tuple)):
        scope_parts = list(scope_raw)
    if scope_parts is not None:
        cleaned = []
        for part in scope_parts:
            if not isinstance(part, str):
                continue
            token = part.strip()
            if token in ALLOWED_SCOPES and token not in cleaned:
                cleaned.append(token)
        if cleaned:
            out['scope'] = cleaned
    # Keep auto_update and scope consistent even on partially corrupt files.
    if out['auto_update']:
        if 'auto_update' not in out['scope']:
            out['scope'].append('auto_update')
    else:
        out['scope'] = [s for s in out['scope'] if s != 'auto_update']
    if out['enabled'] and 'enroll' not in out['scope']:
        out['scope'].insert(0, 'enroll')
    updated_at = raw.get('updated_at')
    if isinstance(updated_at, str) and updated_at.strip():
        out['updated_at'] = updated_at.strip()
    return out


def read_voice_settings(data_root=None):
    """Return complete, sanitized voice settings; never raises on corrupt files."""
    path = settings_path(data_root)
    raw = _read_raw(path)
    return _sanitize_stored(raw)


def write_voice_settings(data_root=None, patch=None, *, now=None):
    """Validate patch, merge with current settings, atomically persist and return full settings."""
    if patch is None:
        patch = {}
    if not isinstance(patch, dict):
        raise ValidationError('设置补丁必须是 JSON 对象')
    allowed = {'enabled', 'notice_text', 'notice_version', 'scope', 'auto_update'}
    unknown = sorted(str(k) for k in patch.keys() if k not in allowed)
    if unknown:
        raise ValidationError('不支持的设置字段：' + '、'.join(unknown))

    current = read_voice_settings(data_root)
    updated = copy.deepcopy(current)

    if 'enabled' in patch:
        val = patch['enabled']
        if not isinstance(val, bool):
            raise ValidationError('enabled 必须是布尔值')
        updated['enabled'] = val
    if 'notice_text' in patch:
        val = patch['notice_text']
        if not isinstance(val, str):
            raise ValidationError('notice_text 必须是字符串')
        text = val.strip()
        if not text:
            raise ValidationError('notice_text 不能为空')
        if len(text) > MAX_NOTICE_TEXT:
            raise ValidationError('notice_text 不能超过 2000 个字符')
        updated['notice_text'] = text
    if 'notice_version' in patch:
        val = patch['notice_version']
        if not isinstance(val, str):
            raise ValidationError('notice_version 必须是字符串')
        text = val.strip()
        if not text:
            raise ValidationError('notice_version 不能为空')
        if len(text) > MAX_NOTICE_VERSION:
            raise ValidationError('notice_version 不能超过 64 个字符')
        updated['notice_version'] = text
    if 'auto_update' in patch:
        val = patch['auto_update']
        if not isinstance(val, bool):
            raise ValidationError('auto_update 必须是布尔值')
        updated['auto_update'] = val
    if 'scope' in patch:
        updated['scope'] = _norm_scope_value(patch['scope'])

    # Couple auto_update and scope per contract.
    if updated['auto_update']:
        if 'auto_update' not in updated['scope']:
            updated['scope'].append('auto_update')
    else:
        updated['scope'] = [s for s in updated['scope'] if s != 'auto_update']
    if updated['enabled'] and 'enroll' not in updated['scope']:
        raise ValidationError('开启通话识人模式时 scope 必须包含 enroll')

    updated['updated_at'] = _now_iso(now)
    path = settings_path(data_root)
    _atomic_write_json(path, updated)
    return copy.deepcopy(updated)


def call_consent_policy(data_root=None, call_id=None, *, settings=None, nonce=None):
    """Build per-call consent policy; None when in-call recognition is disabled."""
    if settings is None:
        settings = read_voice_settings(data_root)
    if not isinstance(settings, dict):
        settings = _defaults()
    if not settings.get('enabled'):
        return None
    if (not isinstance(call_id, str) or not call_id.strip()
            or len(call_id.strip()) > MAX_CALL_ID):
        raise ValidationError('call_id 必须是非空字符串且不超过 200 个字符')
    call_id = call_id.strip()
    if nonce is not None and not isinstance(nonce, str):
        raise ValidationError('nonce 必须是字符串')
    nonce = (nonce or '').strip()
    notice_text = settings.get('notice_text')
    if not isinstance(notice_text, str) or not notice_text.strip():
        notice_text = DEFAULT_NOTICE_TEXT
    notice_version = settings.get('notice_version')
    if not isinstance(notice_version, str) or not notice_version.strip():
        notice_version = 'v1'
    stored_scope = settings.get('scope')
    if not isinstance(stored_scope, (list, tuple)):
        stored_scope = []
    auto_update = bool(settings.get('auto_update')) and ('auto_update' in stored_scope)
    scope = ['enroll'] + (['auto_update'] if auto_update else [])
    notice_ref = 'call:' + call_id + ((':' + nonce) if nonce else '')
    evidence = {
        'type': 'call_notice',
        'notice_text': notice_text,
        'notice_version': notice_version,
        'call_id': call_id,
    }
    if nonce:
        evidence['open_nonce'] = nonce
    return {
        'method': 'in_call_notice',
        'notice_ref': notice_ref,
        'notice_version': notice_version,
        'notice_text': notice_text,
        'scope': scope,
        'evidence': [evidence],
    }
