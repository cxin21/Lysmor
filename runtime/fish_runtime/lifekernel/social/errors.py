# -*- coding: utf-8 -*-
"""Single-source social state core: error hierarchy."""
from __future__ import annotations


class SocialError(Exception):
    """Base class for all social-state errors."""


class AuthorityError(SocialError):
    """The writer/layer is not allowed to perform this change."""


class ValidationError(SocialError):
    """Payload or state is structurally invalid."""


class NotFoundError(SocialError):
    """A referenced person/claim/relation/merge/proposal does not exist (or was deleted)."""
