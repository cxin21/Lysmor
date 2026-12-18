# -*- coding: utf-8 -*-
"""One-way, idempotent migration of legacy persona/relationship facts into the social ledger.

Only reads legacy files (state/persona/*, state/relationship.json) and only
writes <data_root>/state/social/ via SocialStore.  Legacy files are never
modified.  The ledger stays the single source of truth.
"""
from __future__ import annotations

import json
import os
import re

from .errors import SocialError
from .ledger import SocialStore
from .seed_defaults import DEFAULT_INTRO, DEFAULT_OWNER_DIRECT, DEFAULT_OWNER_NAME

LEGACY_OWNER_FALLBACK = DEFAULT_OWNER_NAME
METRIC_KEYS = ('trust', 'affection', 'dependence', 'loneliness', 'level')
_OWNER_RE = re.compile(r'叫用户\s*[『「“"\'‘]([^』」”"\'’]+)[』」”"\'’]')


def _read_text(path):
    try:
        with open(path, 'r', encoding='utf-8-sig') as f:
            return f.read()
    except OSError:
        return None


def parse_owner_name_from_anchor(text):
    if not text:
        return LEGACY_OWNER_FALLBACK
    m = _OWNER_RE.search(text)
    if m:
        name = m.group(1).strip()
        if name:
            return name
    return LEGACY_OWNER_FALLBACK


def _load_metrics(data_root, warnings):
    path = os.path.join(data_root, 'state', 'relationship.json')
    raw = _read_text(path)
    metrics = {}
    if raw is None:
        warnings.append('state/relationship.json missing; relationship_metrics recorded as {}')
        return metrics
    try:
        obj = json.loads(raw)
    except Exception as exc:
        warnings.append('state/relationship.json unreadable (%s); relationship_metrics recorded as {}' % exc)
        return metrics
    if not isinstance(obj, dict):
        warnings.append('state/relationship.json is not an object; relationship_metrics recorded as {}')
        return metrics
    for key in METRIC_KEYS:
        if key in obj and obj[key] is not None:
            metrics[key] = obj[key]
    return metrics


def build_migration_plan(data_root):
    """Read legacy files (read-only) and return (owner_name, specs, warnings)."""
    anchor_path = os.path.join(data_root, 'state', 'persona', 'identity_anchor.txt')
    anchor_text = _read_text(anchor_path)
    owner_name = parse_owner_name_from_anchor(anchor_text)
    using_default_owner = owner_name == DEFAULT_OWNER_NAME
    direct = DEFAULT_OWNER_DIRECT if using_default_owner else owner_name
    intro = DEFAULT_INTRO if using_default_owner else '这是%s，我的家人' % owner_name
    warnings = []
    if anchor_text is None:
        warnings.append('state/persona/identity_anchor.txt missing; default owner name used')
    metrics = _load_metrics(data_root, warnings)
    # Every migrated event cites state/relationship.json as legacy evidence,
    # with the primary source file first.
    anchor_ev = [{'type': 'preset', 'ref': 'state/persona/identity_anchor.txt'},
                 {'type': 'preset', 'ref': 'state/relationship.json'}]
    identity_ev = [{'type': 'preset', 'ref': 'state/persona/identity.txt'},
                   {'type': 'preset', 'ref': 'state/relationship.json'}]
    rel_ev = [{'type': 'preset', 'ref': 'state/relationship.json'}]
    specs = [
        {
            'kind': 'person.created',
            'payload': {'person_id': 'p_owner', 'display_name': owner_name,
                        'provisional': False, 'is_owner': True},
            'writer': 'preset', 'basis': 'legacy_migration', 'confidence': 1.0,
            'evidence': anchor_ev,
        },
        {
            'kind': 'claim.recorded',
            'payload': {'claim_id': 'clm_legacy_formal_name', 'subject_type': 'person',
                        'subject_id': 'p_owner', 'field': 'formal_name',
                        'value': owner_name, 'layer': 'confirmed'},
            'writer': 'preset', 'basis': 'legacy_migration', 'confidence': 1.0,
            'evidence': anchor_ev,
        },
        {
            'kind': 'relation.asserted',
            'payload': {'relation_id': 'rel_legacy_family', 'from': 'self',
                        'to': 'p_owner', 'kind': 'family', 'layer': 'confirmed'},
            'writer': 'preset', 'basis': 'legacy_migration', 'confidence': 1.0,
            'evidence': identity_ev,
        },
        {
            'kind': 'address.set',
            'payload': {'address_id': 'addr_legacy_default', 'speaker': 'self',
                        'addressee': 'p_owner', 'context': 'default',
                        'direct': direct, 'intro': intro,
                        'formal': True, 'layer': 'confirmed'},
            'writer': 'preset', 'basis': 'legacy_migration', 'confidence': 1.0,
            'evidence': anchor_ev,
        },
        {
            'kind': 'claim.recorded',
            'payload': {'claim_id': 'clm_legacy_relationship_metrics', 'subject_type': 'person',
                        'subject_id': 'p_owner', 'field': 'relationship_metrics',
                        'value': metrics, 'layer': 'learned'},
            'writer': 'preset', 'basis': 'legacy_migration', 'confidence': 1.0,
            'evidence': rel_ev,
        },
    ]
    return owner_name, specs, warnings


def migrate_from_legacy(data_root=None, *, apply=False):
    """Plan or apply legacy migration.  Idempotent: a non-empty ledger is untouched."""
    store = SocialStore(data_root)
    owner_name, specs, warnings = build_migration_plan(store.data_root)
    result = {
        'apply': bool(apply),
        'applied': False,
        'skipped': False,
        'reason': None,
        'data_root': store.data_root,
        'social_dir': store.social_dir,
        'owner_name': owner_name,
        'planned': specs,
        'written': [],
        'events_written': 0,
        'existing_events': 0,
        'revision': 0,
        'warnings': warnings,
    }
    if not apply:
        # Dry-run: never create directories/files or touch the lock.
        existing = []
        if os.path.isfile(store.events_path):
            _raw, existing = store._read_events_raw()
        result['existing_events'] = len(existing)
        result['revision'] = len(existing)
        if existing:
            result['skipped'] = True
            result['reason'] = 'ledger_not_empty'
            result['planned'] = []
        return result
    with store._exclusive(create=True):
        _raw, existing = store._read_events_raw()
        result['existing_events'] = len(existing)
        if existing:
            result['skipped'] = True
            result['reason'] = 'ledger_not_empty'
            result['planned'] = []
            result['revision'] = len(existing)
            return result
        written = []
        for spec in specs:
            ev, _wrote = store._append_locked(
                spec['kind'], spec['payload'], writer=spec['writer'],
                basis=spec['basis'], confidence=spec.get('confidence'),
                evidence=spec.get('evidence'),
            )
            written.append(ev)
        result['applied'] = True
        result['written'] = written
        result['events_written'] = len(written)
        result['revision'] = len(existing) + len(written)
    return result
