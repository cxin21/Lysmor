# -*- coding: utf-8 -*-
"""Lysmor social state core — the single source of truth for people, relations and address conventions.

Public API (contract §3): SocialStore, get_store, resolve_address, resolve_owner,
error hierarchy, plus migrate_from_legacy for legacy data.
"""
from __future__ import annotations

from .errors import AuthorityError, NotFoundError, SocialError, ValidationError
from .ledger import SocialStore, get_store, resolve_data_root
from .migrate import migrate_from_legacy
from .resolve import build_resolved, neutral_result, resolve_address, resolve_owner, resolve_one
from .snapshot import SCHEMA_VERSION, canonical_snapshot_bytes, extract_self_name, project_state

__all__ = [
    'SocialError',
    'AuthorityError',
    'ValidationError',
    'NotFoundError',
    'SocialStore',
    'get_store',
    'resolve_address',
    'resolve_owner',
    'migrate_from_legacy',
    'resolve_data_root',
    'SCHEMA_VERSION',
    'canonical_snapshot_bytes',
    'extract_self_name',
    'project_state',
    'build_resolved',
    'resolve_one',
    'neutral_result',
]
