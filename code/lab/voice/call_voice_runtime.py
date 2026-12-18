"""In-memory call-voice runtime for the local speaker sidecar.

This module holds the pieces that must stay inside the sidecar process:

* data-root resolution shared by SocialStore / VoiceprintCustody / voice_settings;
* a thread-safe registry of CallVoiceSession instances keyed by call_id;
* per-call in-memory acoustic prototypes (v1, v2, ...) for /diarize;
* random one-time voice tokens (short TTL, bounded capacity) handed from
  /diarize to /call/utterance;
* recursive response sanitising (never echo embeddings / vectors / paths).

Nothing in here writes audio or embeddings to disk.  Embeddings only live in
memory (session buffers, prototypes and pending tokens) and are dropped when
the call ends or the token is consumed/expired.
"""
from __future__ import annotations

import copy
import math
import numbers
import os
import re
import secrets
import sys
import threading
import time
from collections.abc import Mapping

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
RUNTIME_ROOT = os.path.join(REPO_ROOT, "runtime", "fish_runtime")

DEFAULT_MODEL = "wespeaker_resnet34"
DEFAULT_MODEL_VERSION = ""
DEFAULT_CHANNEL = "default"
CLUSTER_THRESHOLD = 0.60
TOKEN_TTL_SECONDS = 180.0
CALL_TTL_SECONDS = 7200.0
MAX_CALLS = 128
MAX_TOKENS = 1024
MAX_CLUSTERS = 64
MAX_CALL_ID_LEN = 200
ENDED_CALL_TTL_SECONDS = 24 * 60 * 60.0
MAX_ENDED_CALLS = 4096

_UNSET = object()

DEFAULT_SETTINGS = {
    "enabled": False,
    "notice_text": "",
    "notice_version": "v1",
    "scope": ["enroll", "auto_update"],
    "auto_update": True,
    "updated_at": None,
}

# Explicit phrases participants use to refuse voiceprint enrolment/recording.
REFUSAL_PHRASES = (
    "别记我声音",
    "别记我的声音",
    "别录我声音",
    "别录我的声音",
    "不要记录我的声音",
    "不要记录我声音",
    "别用我的声纹",
    "别用我声纹",
    "不要用我的声纹",
    "不要用我声纹",
    "我拒绝声纹",
    "拒绝声纹",
    "拒绝声纹识别",
    "拒绝声纹采集",
    "别采集我的声音",
    "不要采集我的声音",
    "别保存我的声音",
    "不要保存我的声音",
    "别记住我的声音",
    "不要记住我的声音",
    "别识别我的声音",
    "不要识别我的声音",
    "停止记录我的声音",
)

_REFUSAL_PREFIX = r"(?:别|不要|不用|不准|不许|不可以|不能|不同意|不接受|反对|拒绝|请勿|禁止|停止|不想让你|不想被)"
_REFUSAL_VERB = r"(?:记录|记下|记住|记|录制|录下|录音|录|保存|存下|存|用|使用|采集|收集|识别|学习|分析|留存|追踪)"
_REFUSAL_OBJECT = r"(?:我的?|我)?(?:声音|声纹|语音|声线|嗓音|说话声)"
_REFUSAL_RE = re.compile(
    _REFUSAL_PREFIX + r"[^。！？!?\n]{0,6}" + _REFUSAL_VERB + r"[^。！？!?\n]{0,8}" + _REFUSAL_OBJECT
)

_FORBIDDEN_EXACT_KEYS = {
    "embedding",
    "embeddings",
    "vector",
    "vectors",
    "path",
    "paths",
    "audio",
    "raw_audio",
    "rawaudio",
    "wav",
    "npy",
    "template_bytes",
}


class UnknownCallError(Exception):
    """Raised when an operation addresses a call_id not in the registry."""


class CallReuseError(Exception):
    """Raised when open_call reuses a call_id that has already ended."""


def _ensure_runtime_path():
    if RUNTIME_ROOT not in sys.path:
        sys.path.insert(0, RUNTIME_ROOT)


def _strip_state_suffix(raw):
    path = os.path.abspath(os.path.expanduser(str(raw).strip()))
    if os.path.basename(path).lower() == "state":
        path = os.path.dirname(path)
    return path


def resolve_data_root():
    """Resolve the data root used for SocialStore, VoiceprintCustody and settings.

    Priority: LYSMOR_DATA_ROOT (strip trailing /state) -> LYSMOR_SOCIAL_ROOT
    (strip trailing /state) -> legacy LYSMOR_DATA_DIR/FISH_DATA_ROOT -> repo
    data/ when lifekernel/state/life_state.json exists -> runtime/fish_runtime.
    """
    for env_name in ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT"):
        raw = os.environ.get(env_name)
        if raw and str(raw).strip():
            return _strip_state_suffix(raw)
    data = os.path.join(REPO_ROOT, "data")
    if os.path.exists(os.path.join(data, "lifekernel", "state", "life_state.json")):
        return data
    return RUNTIME_ROOT


def _import_voice_settings():
    _ensure_runtime_path()
    try:
        from lifekernel.social import voice_settings  # type: ignore
        return voice_settings
    except Exception:
        pass
    try:
        import social.voice_settings as voice_settings  # type: ignore
        return voice_settings
    except Exception:
        return None


def load_voice_settings(root, settings_module=None):
    mod = settings_module if settings_module is not None else _import_voice_settings()
    if mod is None:
        return copy.deepcopy(DEFAULT_SETTINGS)
    try:
        settings = mod.read_voice_settings(root)
    except Exception:
        return copy.deepcopy(DEFAULT_SETTINGS)
    if not isinstance(settings, Mapping):
        return copy.deepcopy(DEFAULT_SETTINGS)
    return dict(settings)


def build_call_consent_policy(root, call_id, settings, settings_module=None, nonce=None):
    mod = settings_module if settings_module is not None else _import_voice_settings()
    if mod is None:
        return None
    try:
        try:
            return mod.call_consent_policy(root, call_id, settings=settings, nonce=nonce)
        except TypeError as exc:
            if "nonce" not in str(exc):
                raise
            return mod.call_consent_policy(root, call_id, settings=settings)
    except Exception:
        return None


def _social_classes():
    _ensure_runtime_path()
    from lifekernel.social.ledger import SocialStore  # type: ignore
    from lifekernel.social.voiceprints import VoiceprintCustody  # type: ignore
    from lifekernel.social.call_voice_session import CallVoiceSession  # type: ignore
    return SocialStore, VoiceprintCustody, CallVoiceSession


# --------------------------------------------------------------------- validation / helpers
def validate_call_id(value):
    if not isinstance(value, str):
        raise ValueError("call_id must be a string")
    cid = value.strip()
    if not cid or len(cid) > MAX_CALL_ID_LEN:
        raise ValueError("call_id must be non-empty and <=200 characters")
    return cid


def validate_cluster(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("speaker_cluster must be a non-empty string")
    return value.strip()


def _normalize_vector(value, *, field="embedding"):
    if value is None or isinstance(value, (str, bytes, bytearray, Mapping)):
        raise ValueError("%s must be a numeric vector" % field)
    if hasattr(value, "tolist"):
        try:
            value = value.tolist()
        except Exception:
            pass
    if not isinstance(value, (list, tuple)) or not value:
        raise ValueError("%s must be a non-empty numeric list" % field)
    nums = []
    for item in value:
        if isinstance(item, bool) or not isinstance(item, numbers.Real):
            raise ValueError("%s must contain numeric values" % field)
        f = float(item)
        if not math.isfinite(f):
            raise ValueError("%s contains non-finite values" % field)
        nums.append(f)
    norm = math.sqrt(sum(x * x for x in nums))
    if not math.isfinite(norm) or norm <= 1e-9:
        raise ValueError("%s has zero or near-zero norm" % field)
    return [x / norm for x in nums]


def _cosine(a, b):
    if len(a) != len(b) or not a or not b:
        return 0.0
    # vectors supplied here are already L2-normalised
    val = 0.0
    for x, y in zip(a, b):
        val += float(x) * float(y)
    if not math.isfinite(val):
        return 0.0
    return max(-1.0, min(1.0, val))


def _mean_normalized(a, b, weight_a=1.0, weight_b=1.0):
    # weighted average of two L2-normalised vectors, re-normalised
    out = [weight_a * x + weight_b * y for x, y in zip(a, b)]
    norm = math.sqrt(sum(v * v for v in out))
    if norm <= 1e-12:
        return list(a)
    return [v / norm for v in out]


def text_refuses_voice(text):
    """True for explicit participant refusal phrases (e.g. 别记我声音)."""
    if not isinstance(text, str) or not text.strip():
        return False
    compact = "".join(text.split()).lower()
    for phrase in REFUSAL_PHRASES:
        if phrase in compact:
            return True
    if _REFUSAL_RE.search(compact):
        return True
    return False


def _is_forbidden_key(key):
    k = str(key).strip().lower()
    if k in _FORBIDDEN_EXACT_KEYS:
        return True
    if "embedding" in k or "vector" in k:
        return True
    if ".npy" in k or k.endswith("npy"):
        return True
    if k.endswith("_path") or k.endswith("paths"):
        return True
    return False


def sanitize_result(value):
    """Recursively drop embedding/vector/path/*.npy keys from a response."""
    if isinstance(value, Mapping):
        out = {}
        for k, v in value.items():
            if _is_forbidden_key(k):
                continue
            out[str(k)] = sanitize_result(v)
        return out
    if isinstance(value, (list, tuple)):
        return [sanitize_result(v) for v in value]
    if isinstance(value, (set, frozenset)):
        return [sanitize_result(v) for v in value]
    if value is None or isinstance(value, (str, bool, int, float)):
        return value
    if isinstance(value, numbers.Integral):
        return int(value)
    if isinstance(value, numbers.Real):
        f = float(value)
        return f if math.isfinite(f) else None
    if hasattr(value, "tolist"):
        try:
            return sanitize_result(value.tolist())
        except Exception:
            pass
    return str(value)


def _error_from_session(exc):
    names = {cls.__name__ for cls in type(exc).__mro__}
    message = ("%s: %s" % (type(exc).__name__, str(exc)))[:300]
    if "NotFoundError" in names:
        return 404, {"ok": False, "code": "E_NOT_FOUND", "error": message}
    if "AuthorityError" in names:
        return 403, {"ok": False, "code": "E_FORBIDDEN", "error": message}
    if "ValidationError" in names:
        return 400, {"ok": False, "code": "E_BAD_REQUEST", "error": message}
    for name in ("SessionDisabledError", "CallVoiceSessionError", "ConsentPolicyError",
                 "ConsentError", "CustodyError", "SocialError"):
        if name in names:
            return 400, {"ok": False, "code": "E_CALL_ERROR", "error": message}
    return 500, {"ok": False, "code": "E_INTERNAL", "error": "call action failed"}


class CallVoiceRegistry:
    """Thread-safe call session registry + in-memory tokens/prototypes."""

    def __init__(self, *, root=None, settings_module=None,
                 store_factory=None, custody_factory=None, session_factory=None,
                 token_ttl=TOKEN_TTL_SECONDS, call_ttl=CALL_TTL_SECONDS,
                 max_calls=MAX_CALLS, max_tokens=MAX_TOKENS,
                 cluster_threshold=CLUSTER_THRESHOLD, max_clusters=MAX_CLUSTERS,
                 now_fn=None, token_factory=None,
                 ended_ttl=ENDED_CALL_TTL_SECONDS, max_ended=MAX_ENDED_CALLS):
        self._root = root
        self._settings_module = settings_module
        self._store_factory = store_factory
        self._custody_factory = custody_factory
        self._session_factory = session_factory
        self.token_ttl = float(token_ttl)
        self.call_ttl = float(call_ttl)
        self.max_calls = int(max_calls)
        self.max_tokens = int(max_tokens)
        self.cluster_threshold = float(cluster_threshold)
        self.max_clusters = int(max_clusters)
        self._now = now_fn or time.monotonic
        self._token_factory = token_factory or (lambda: "vtok_" + secrets.token_hex(16))
        self.ended_ttl = float(ended_ttl)
        self.max_ended = int(max_ended)
        self._lock = threading.RLock()
        self._calls = {}
        self._tokens = {}
        self._clusters = {}
        self._opt_out = {}
        self._ended = {}
        self._token_seq = 0

    # ---------------------------------------------------------------- root / session creation
    def current_root(self):
        if self._root is not None:
            return self._root() if callable(self._root) else self._root
        return resolve_data_root()

    def _make_store(self, root):
        if self._store_factory is not None:
            return self._store_factory(root)
        SocialStore, _Custody, _Session = _social_classes()
        return SocialStore(root)

    def _make_custody(self, root):
        if self._custody_factory is not None:
            return self._custody_factory(root)
        _Store, VoiceprintCustody, _Session = _social_classes()
        return VoiceprintCustody(root)

    def _make_session(self, root, call_id, enabled, policy, store, custody):
        if self._session_factory is not None:
            return self._session_factory(store=store, custody=custody, session_id=call_id,
                                         enabled=bool(enabled), consent_policy=policy, root=root)
        _Store, _Custody, CallVoiceSession = _social_classes()
        return CallVoiceSession(store, custody, session_id=call_id,
                                enabled=bool(enabled), consent_policy=policy)

    def _safe_end(self, rec):
        try:
            with rec["lock"]:
                rec["session"].end_session()
        except Exception:
            pass

    def _drop_aux_locked(self, call_id):
        for tok, item in list(self._tokens.items()):
            if item.get("call_id") == call_id:
                self._tokens.pop(tok, None)
        self._clusters.pop(call_id, None)
        self._opt_out.pop(call_id, None)

    def _cleanup_tokens_locked(self, now):
        for tok, item in list(self._tokens.items()):
            try:
                if float(item.get("expires_at", 0.0)) <= now:
                    self._tokens.pop(tok, None)
            except Exception:
                self._tokens.pop(tok, None)

    def _record_ended_locked(self, call_id, now=None):
        if now is None:
            now = self._now()
        self._ended[call_id] = float(now)
        limit = max(1, int(getattr(self, "max_ended", MAX_ENDED_CALLS)))
        if len(self._ended) > limit:
            ordered = sorted(self._ended.items(), key=lambda kv: kv[1])
            for old_cid, _ts in ordered[:len(self._ended) - limit]:
                self._ended.pop(old_cid, None)

    def _prune_ended_locked(self, now):
        ttl = float(getattr(self, "ended_ttl", ENDED_CALL_TTL_SECONDS))
        for cid, ts in list(self._ended.items()):
            try:
                if now - float(ts) >= ttl:
                    self._ended.pop(cid, None)
            except Exception:
                self._ended.pop(cid, None)

    def _sync_session_settings_locked(self, rec):
        """Re-read current settings for non-override sessions under rec["lock"]."""
        if rec.get("enabled_by_override"):
            return
        try:
            settings = load_voice_settings(rec.get("root"), self._settings_module)
        except Exception:
            settings = {}
        if not isinstance(settings, Mapping):
            settings = {}
        session = rec.get("session")
        scope = settings.get("scope")
        scope = list(scope) if isinstance(scope, (list, tuple)) else []
        notice_same = (
            settings.get("notice_text") == rec.get("notice_text")
            and settings.get("notice_version") == rec.get("notice_version")
        )
        if settings.get("enabled") is not True or not notice_same:
            if session is not None:
                # Disabling is sticky for this call: keep the session off and
                # revoke both consent policy and any auto-update flag.
                try:
                    session.enabled = False
                except Exception:
                    pass
                try:
                    session.policy = None
                except Exception:
                    pass
                try:
                    session.auto_update = False
                except Exception:
                    pass
            return
        if session is None:
            return
        auto_allowed = bool(settings.get("auto_update")) and ("auto_update" in scope)
        policy = getattr(session, "policy", None)
        if isinstance(policy, Mapping) and getattr(session, "enabled", False):
            new_scope = ["enroll"] + (["auto_update"] if auto_allowed else [])
            try:
                policy["scope"] = new_scope
            except Exception:
                try:
                    copied = copy.deepcopy(dict(policy))
                    copied["scope"] = new_scope
                    session.policy = copied
                except Exception:
                    auto_allowed = False
            try:
                session.auto_update = bool(auto_allowed)
            except Exception:
                pass
        else:
            # Never re-enable a previously disabled/invalid session from a later
            # settings read; auto-update must remain off along with the policy.
            try:
                session.auto_update = False
            except Exception:
                pass

    def _cleanup_expired(self):
        now = self._now()
        expired = []
        with self._lock:
            self._cleanup_tokens_locked(now)
            self._prune_ended_locked(now)
            for cid, rec in list(self._calls.items()):
                if now - float(rec.get("last_used", rec.get("created_at", now))) > self.call_ttl:
                    self._calls.pop(cid, None)
                    self._drop_aux_locked(cid)
                    self._record_ended_locked(cid, now)
                    expired.append(rec)
        for rec in expired:
            self._safe_end(rec)
        return expired

    # ---------------------------------------------------------------- public registry API
    def open_call(self, call_id, *, enabled_override=_UNSET, consent_policy_override=_UNSET):
        cid = validate_call_id(call_id)
        self._cleanup_expired()
        evicted = []
        existing = None
        with self._lock:
            if cid in self._ended:
                raise CallReuseError("call_id has ended and cannot be reused: %s" % cid)
            rec = self._calls.get(cid)
            if rec is not None:
                rec["last_used"] = self._now()
                existing = rec
            else:
                root = self.current_root()
                settings = load_voice_settings(root, self._settings_module)
                override_in_use = (enabled_override is not _UNSET) or (consent_policy_override is not _UNSET)
                nonce = secrets.token_hex(12)
                if enabled_override is _UNSET:
                    enabled = bool(settings.get("enabled") is True)
                else:
                    enabled = bool(enabled_override)
                if consent_policy_override is not _UNSET:
                    policy = copy.deepcopy(consent_policy_override)
                else:
                    policy = build_call_consent_policy(root, cid, settings, self._settings_module, nonce=nonce)
                store = self._make_store(root)
                custody = self._make_custody(root)
                session = self._make_session(root, cid, enabled, policy, store, custody)
                try:
                    session._settings_backed = not override_in_use
                    if not override_in_use:
                        session._settings_root = root
                        session._settings_module = self._settings_module
                        session._settings_notice_text = (
                            settings.get("notice_text") if isinstance(settings, Mapping) else None
                        )
                        session._settings_notice_version = (
                            settings.get("notice_version") if isinstance(settings, Mapping) else None
                        )
                except Exception:
                    pass
                now = self._now()
                rec = {
                    "call_id": cid,
                    "root": root,
                    "store": store,
                    "custody": custody,
                    "session": session,
                    "created_at": now,
                    "last_used": now,
                    "lock": threading.RLock(),
                    "enabled_by_override": bool(override_in_use),
                    "open_nonce": nonce,
                    "notice_text": settings.get("notice_text") if isinstance(settings, Mapping) else None,
                    "notice_version": settings.get("notice_version") if isinstance(settings, Mapping) else None,
                }
                self._sync_session_settings_locked(rec)
                self._calls[cid] = rec
                if len(self._calls) > max(1, self.max_calls):
                    victims = sorted(self._calls.items(), key=lambda kv: float(kv[1].get("last_used", 0.0)))
                    while len(self._calls) > max(1, self.max_calls):
                        vid, vrec = victims.pop(0)
                        if vid == cid:
                            continue
                        self._calls.pop(vid, None)
                        self._drop_aux_locked(vid)
                        self._record_ended_locked(vid, now)
                        evicted.append(vrec)
        for vrec in evicted:
            self._safe_end(vrec)
        if existing is not None:
            with existing["lock"]:
                with self._lock:
                    still_current = self._calls.get(cid) is existing
                if still_current:
                    self._sync_session_settings_locked(existing)
            return existing
        return rec

    def get_or_open(self, call_id, **kwargs):
        return self.open_call(call_id, **kwargs)

    def get_or_open_session(self, call_id, **kwargs):
        return self.open_call(call_id, **kwargs)["session"]

    def open_payload(self, rec):
        session = rec["session"]
        policy = getattr(session, "policy", None)
        policy_out = None
        if isinstance(policy, Mapping):
            policy_out = {
                "notice_ref": policy.get("notice_ref"),
                "notice_version": policy.get("notice_version"),
                "scope": list(policy.get("scope") or []),
            }
        return {
            "ok": True,
            "call_id": rec["call_id"],
            "enabled": bool(getattr(session, "enabled", False)),
            "effective_enabled": bool(getattr(session, "effective_enabled", False)),
            "policy": policy_out,
        }

    def _get_record(self, call_id):
        cid = validate_call_id(call_id)
        with self._lock:
            return self._calls.get(cid), cid

    # ---------------------------------------------------------------- tokens / clusters
    def issue_token(self, call_id, payload):
        cid = validate_call_id(call_id)
        if not isinstance(payload, Mapping):
            raise ValueError("token payload must be a mapping")
        now = self._now()
        with self._lock:
            if cid not in self._calls:
                raise UnknownCallError(cid)
            self._cleanup_tokens_locked(now)
            if len(self._tokens) >= max(1, self.max_tokens):
                # evict the token expiring soonest (oldest minted first on ties)
                victim = min(self._tokens.items(), key=lambda kv: (float(kv[1].get("expires_at", 0.0)), kv[1].get("seq", 0)))[0]
                self._tokens.pop(victim, None)
            token = self._token_factory()
            while not isinstance(token, str) or not token or token in self._tokens:
                token = "vtok_" + secrets.token_hex(16)
            self._token_seq += 1
            data = copy.deepcopy(dict(payload))
            if "embedding" in data and data["embedding"] is not None:
                data["embedding"] = _normalize_vector(data["embedding"])
            self._tokens[token] = {
                "call_id": cid,
                "payload": data,
                "expires_at": now + self.token_ttl,
                "seq": self._token_seq,
            }
            return token

    def consume_token(self, call_id, token):
        if not isinstance(call_id, str) or not isinstance(token, str):
            return None
        now = self._now()
        with self._lock:
            self._cleanup_tokens_locked(now)
            item = self._tokens.get(token)
            if not isinstance(item, Mapping):
                return None
            if item.get("call_id") != call_id:
                return None
            self._tokens.pop(token, None)
            if float(item.get("expires_at", 0.0)) <= now:
                return None
            return copy.deepcopy(item.get("payload") or {})

    def assign_cluster(self, call_id, embedding, threshold=None):
        cid = validate_call_id(call_id)
        vec = _normalize_vector(embedding)
        thr = self.cluster_threshold if threshold is None else float(threshold)
        with self._lock:
            if cid not in self._calls:
                raise UnknownCallError(cid)
            state = self._clusters.setdefault(cid, {"prototypes": [], "next": 1})
            protos = state["prototypes"]
            best = None
            best_score = -2.0
            for proto in protos:
                score = _cosine(vec, proto["centroid"])
                if score > best_score:
                    best_score = score
                    best = proto
            if best is not None and best_score >= thr:
                count = int(best.get("count", 1))
                # running centroid update; keep exact prototype for tiny counts
                best["centroid"] = _mean_normalized(best["centroid"], vec, float(count), 1.0)
                best["count"] = count + 1
                return best["cluster"]
            if len(protos) < max(1, self.max_clusters):
                name = "v%d" % int(state["next"])
                state["next"] = int(state["next"]) + 1
                protos.append({"cluster": name, "centroid": list(vec), "count": 1})
                return name
            # capacity reached: attach to the closest prototype instead of growing forever
            if best is not None:
                count = int(best.get("count", 1))
                best["centroid"] = _mean_normalized(best["centroid"], vec, float(count), 1.0)
                best["count"] = count + 1
                return best["cluster"]
            name = "v1"
            protos.append({"cluster": name, "centroid": list(vec), "count": 1})
            return name

    def cluster_state(self, call_id):
        with self._lock:
            state = self._clusters.get(call_id)
            if not state:
                return {"prototypes": [], "next": 1}
            return copy.deepcopy(state)

    def augment_diarize_segments(self, call_id, segments, *, channel=DEFAULT_CHANNEL,
                                 model=DEFAULT_MODEL, model_version=DEFAULT_MODEL_VERSION):
        """Open/get the call, and if effective_enabled issue one-time tokens.

        Returns True when tokens were issued.  Embedding never leaves the
        sidecar in the /diarize response; caller strips it before serialising.
        """
        cid = validate_call_id(call_id)
        rec = self.open_call(cid)
        with rec["lock"]:
            with self._lock:
                if self._calls.get(cid) is not rec:
                    return False
            self._sync_session_settings_locked(rec)
            session = rec["session"]
            if not bool(getattr(session, "effective_enabled", False)):
                return False
            chan = str(channel or DEFAULT_CHANNEL).strip() or DEFAULT_CHANNEL
            issued_any = False
            for seg in segments or []:
                if not isinstance(seg, dict):
                    continue
                if seg.get("kind") != "speech":
                    continue
                emb = seg.get("embedding")
                if emb is None:
                    continue
                try:
                    vec = _normalize_vector(emb)
                except Exception:
                    continue
                try:
                    start_ms = float(seg.get("startMs", 0.0))
                    end_ms = float(seg.get("endMs", 0.0))
                    duration_ms = int(round(end_ms - start_ms))
                    if duration_ms < 0:
                        duration_ms = 0
                except Exception:
                    duration_ms = 0
                try:
                    q = float(seg.get("quality"))
                    if not math.isfinite(q):
                        q = 0.0
                    quality = max(0.0, min(1.0, q))
                except Exception:
                    quality = 0.0
                try:
                    cluster = self.assign_cluster(cid, vec)
                    token = self.issue_token(cid, {
                        "embedding": vec,
                        "cluster": cluster,
                        "duration_ms": duration_ms,
                        "quality": quality,
                        "model": model,
                        "model_version": model_version,
                        "channel": chan,
                    })
                except UnknownCallError:
                    return issued_any
                except Exception:
                    continue
                if token:
                    seg["voiceToken"] = token
                    issued_any = True
            return issued_any

    # ---------------------------------------------------------------- call actions
    def utterance(self, call_id, body):
        if not isinstance(body, Mapping):
            raise ValueError("utterance body must be an object")
        self._cleanup_expired()
        rec, cid = self._get_record(call_id)
        if rec is None:
            raise UnknownCallError(cid)
        with rec["lock"]:
            with self._lock:
                if self._calls.get(cid) is not rec:
                    raise UnknownCallError(cid)
            self._sync_session_settings_locked(rec)
            token = body.get("token")
            utt = {}
            if token is not None:
                if not isinstance(token, str):
                    raise ValueError("token must be a string")
                payload = self.consume_token(cid, token)
                if payload is None:
                    return {"ok": False, "code": "E_UNKNOWN_TOKEN", "error": "unknown or expired voice token"}
                for key in ("duration_ms", "quality", "model", "model_version", "channel"):
                    if key in payload and payload[key] is not None:
                        utt[key] = payload[key]
                utt["embedding"] = payload.get("embedding")
                utt["speaker_cluster"] = payload.get("cluster")
            else:
                if "embedding" not in body or "speaker_cluster" not in body:
                    raise ValueError("token or embedding+speaker_cluster is required")
                utt["embedding"] = _normalize_vector(body.get("embedding"))
                utt["speaker_cluster"] = validate_cluster(body.get("speaker_cluster"))
                for key in ("duration_ms", "quality", "model", "model_version", "channel"):
                    if key in body and body[key] is not None:
                        utt[key] = body[key]
            cluster = utt.get("speaker_cluster")
            uid = body.get("utterance_id")
            if uid is not None:
                utt["utterance_id"] = uid
            text = body.get("text")
            if text is not None:
                if not isinstance(text, str):
                    raise ValueError("text must be a string")
                utt["text"] = text
            opt_out = bool(body.get("opt_out")) if "opt_out" in body else False
            if text is not None and text_refuses_voice(text):
                opt_out = True
            with self._lock:
                opted = self._opt_out.setdefault(cid, set())
                if isinstance(cluster, str) and cluster in opted:
                    opt_out = True
                if opt_out and isinstance(cluster, str):
                    opted.add(cluster)
            if opt_out:
                utt["opt_out"] = True
            if "observation" in body:
                utt["observation"] = copy.deepcopy(body.get("observation"))
            if "observation_field" in body:
                utt["observation_field"] = body.get("observation_field")
            session = rec["session"]
            res = session.process_utterance(utt)
            rec["last_used"] = self._now()
            out = sanitize_result(res)
            if isinstance(out, dict):
                out.setdefault("ok", True)
            return out

    def confirm(self, call_id, cluster, person_id, basis=""):
        self._cleanup_expired()
        rec, cid = self._get_record(call_id)
        if rec is None:
            raise UnknownCallError(cid)
        with rec["lock"]:
            with self._lock:
                if self._calls.get(cid) is not rec:
                    raise UnknownCallError(cid)
            self._sync_session_settings_locked(rec)
            res = rec["session"].confirm_speaker(cluster, person_id, by="owner", basis=basis or "")
            rec["last_used"] = self._now()
            out = sanitize_result(res)
            if isinstance(out, dict):
                out.setdefault("ok", True)
            return out

    def reject(self, call_id, cluster, candidate_person_id, reason=""):
        self._cleanup_expired()
        rec, cid = self._get_record(call_id)
        if rec is None:
            raise UnknownCallError(cid)
        with rec["lock"]:
            with self._lock:
                if self._calls.get(cid) is not rec:
                    raise UnknownCallError(cid)
            self._sync_session_settings_locked(rec)
            res = rec["session"].reject_speaker(cluster, candidate_person_id, by="owner", reason=reason or "")
            rec["last_used"] = self._now()
            out = sanitize_result(res)
            if isinstance(out, dict):
                out.setdefault("ok", True)
            return out

    def status(self, call_id):
        cid = validate_call_id(call_id)
        self._cleanup_expired()
        with self._lock:
            rec = self._calls.get(cid)
        if rec is None:
            return {"ok": True, "active": False}
        with rec["lock"]:
            with self._lock:
                if self._calls.get(cid) is not rec:
                    return {"ok": True, "active": False}
            self._sync_session_settings_locked(rec)
            session = rec["session"]
            return {
                "ok": True,
                "call_id": cid,
                "enabled": bool(getattr(session, "enabled", False)),
                "effective_enabled": bool(getattr(session, "effective_enabled", False)),
                "status": sanitize_result(session.status()),
            }

    def end_call(self, call_id):
        cid = validate_call_id(call_id)
        self._cleanup_expired()
        with self._lock:
            rec = self._calls.pop(cid, None)
            if rec is None:
                return {"ok": True, "ended": False}
            self._drop_aux_locked(cid)
            self._record_ended_locked(cid)
        with rec["lock"]:
            summary = sanitize_result(rec["session"].end_session())
        out = {"ok": True, "ended": True, "call_id": cid, "summary": summary}
        # also expose summary fields at top level for convenience
        for k, v in summary.items():
            if k not in out:
                out[k] = v
        return sanitize_result(out)

    def close(self):
        for cid in list(self._calls.keys()):
            try:
                self.end_call(cid)
            except Exception:
                pass
        with self._lock:
            self._tokens.clear()
            self._clusters.clear()
            self._opt_out.clear()
        return True


# ------------------------------------------------------------------------- HTTP-level dispatch
def _validate_call_post_common(body):
    if not isinstance(body, Mapping):
        raise ValueError("request body must be a JSON object")
    return validate_call_id(body.get("call_id"))


def handle_call_post(registry, path, body, allow_overrides=None):
    """Dispatch a POST /call/* dictionary body; returns (http_status, payload)."""
    try:
        if not isinstance(body, Mapping):
            raise ValueError("request body must be a JSON object")
        if path == "/call/open":
            cid = validate_call_id(body.get("call_id"))
            override_requested = ("enabled" in body) or ("consent_policy" in body)
            if override_requested:
                if allow_overrides is None:
                    allowed = os.environ.get("LYSMOR_SPEAKER_ALLOW_OVERRIDES") == "1"
                else:
                    allowed = bool(allow_overrides)
                if not allowed:
                    return 403, {
                        "ok": False,
                        "code": "E_OVERRIDE_FORBIDDEN",
                        "error": "request body overrides are disabled",
                    }
            enabled_override = _UNSET
            if "enabled" in body:
                if not isinstance(body.get("enabled"), bool):
                    raise ValueError("enabled must be a boolean")
                enabled_override = bool(body.get("enabled"))
            policy_override = _UNSET
            if "consent_policy" in body:
                cp = body.get("consent_policy")
                if cp is not None and not isinstance(cp, Mapping):
                    raise ValueError("consent_policy must be an object or null")
                policy_override = copy.deepcopy(cp) if cp is not None else None
            rec = registry.open_call(cid, enabled_override=enabled_override,
                                     consent_policy_override=policy_override)
            return 200, sanitize_result(registry.open_payload(rec))
        if path == "/call/utterance":
            cid = _validate_call_post_common(body)
            res = registry.utterance(cid, body)
            return 200, sanitize_result(res)
        if path == "/call/confirm":
            cid = _validate_call_post_common(body)
            cluster = validate_cluster(body.get("cluster"))
            person_id = body.get("person_id")
            if not isinstance(person_id, str) or not person_id.strip():
                raise ValueError("person_id must be a non-empty string")
            basis = body.get("basis")
            if basis is not None and not isinstance(basis, str):
                raise ValueError("basis must be a string")
            res = registry.confirm(cid, cluster, person_id.strip(), basis or "")
            return 200, sanitize_result(res)
        if path == "/call/reject":
            cid = _validate_call_post_common(body)
            cluster = validate_cluster(body.get("cluster"))
            cand = body.get("candidate_person_id")
            if not isinstance(cand, str) or not cand.strip():
                raise ValueError("candidate_person_id must be a non-empty string")
            reason = body.get("reason")
            if reason is not None and not isinstance(reason, str):
                raise ValueError("reason must be a string")
            res = registry.reject(cid, cluster, cand.strip(), reason or "")
            return 200, sanitize_result(res)
        if path == "/call/end":
            cid = _validate_call_post_common(body)
            return 200, sanitize_result(registry.end_call(cid))
        if path == "/call/status":
            cid = _validate_call_post_common(body)
            return 200, sanitize_result(registry.status(cid))
        return 404, {"ok": False, "code": "E_NOT_FOUND", "error": "not found"}
    except CallReuseError as exc:
        return 409, {"ok": False, "code": "E_CALL_ID_REUSED", "error": str(exc)[:300]}
    except UnknownCallError:
        return 404, {"ok": False, "code": "E_UNKNOWN_CALL", "error": "unknown call"}
    except ValueError as exc:
        return 400, {"ok": False, "code": "E_BAD_REQUEST", "error": str(exc)[:300]}
    except Exception as exc:
        status, payload = _error_from_session(exc)
        return status, payload
