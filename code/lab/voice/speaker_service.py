"""本地声纹 HTTP 侧车（M7 Stage 3，Python 标准库）。

把现有实验室声纹能力（code/lab/voice/speaker_lib.py + people/ 登记）包成仅本机可访问的
HTTP 服务，供 Lysmor 插件 /__lysmor-companion/voice/speaker/probe 代理调用。

接口：
  GET  /health  -> 200 JSON {ok: true, available: bool, reason?: str}
  POST /verify  JSON {audio: base64 WAV} ->
       200 {ok: true, score: float}（可用；score 为与 role==owner 登记向量的最大 cosine，夹在 0..1）
       200 {ok: false, code: "E_SPEAKER_UNAVAILABLE", error: str}（依赖/模型/登记缺失或推理失败）
       413 body 超过 4MB；400 JSON/audio 非法。
  POST /diarize JSON {audio: base64 WAV, ownerThreshold?, guestThreshold?, clusterThreshold?} ->
       200 {ok: true, durationMs, speechMs, noiseMs, segments:[{startMs,endMs,kind,speakerKey,speakerLabel,personId,profileMatched,owner,ownerScore,score}], speakers}
       按能量 VAD 切句 + 短时谱特征剔除环境音/噪音 + 句内 WeSpeaker 嵌入说话人变化点拆分；
       每个语音片段与 legacy people/ 及 runtime/fish_runtime/state/social/voiceprints 保管库档案匹配（只读，不写审计）。
  POST /embed JSON {audio: base64 WAV, channel?} ->
       200 {ok: true, embedding:[float...], dimension:N, model:'wespeaker_resnet34', model_version:'', channel}
       仅本机 http_api 内部使用：不写审计/不落盘/不记录向量。
  POST /call/open|/call/utterance|/call/confirm|/call/reject|/call/end|/call/status
       -> 通话识人会话（CallVoiceSession）接口，默认关闭；一次性 voiceToken 由 /diarize 签发，
          只在内存里保存 embedding 且用后即焚；响应递归脱敏，绝不回显向量/路径。
  GET  /call/status?call_id=... -> 查询内存会话状态（未知 call_id 返回 {ok:true,active:false}）。

依赖与资产（部署方自行安装并核实模型/权重许可）：
  pip install onnxruntime librosa soundfile
  模型：code/lab/voice/models/wespeaker_resnet34.onnx（官方 WeSpeaker/wespeaker-voxceleb-resnet34，
        Apache-2.0，25.3MB，不随仓库捆绑）
  登记：code/lab/voice/people/voices.npz + people.json（至少一个 role == "owner" 的登记）

启动：
  python code/lab/voice/speaker_service.py --host 127.0.0.1 --port 8765

资源占用（2026-12-18 本机实测，Python311 + onnxruntime 1.32 + librosa 0.11，合成音频）：
  · 默认把 BLAS/OpenMP/Numba 线程限制为 1（可在启动前用环境变量覆盖）：侧车首次 /verify 后
    工作集约 260MB、私有提交约 250MB；稳态单次 /verify 约 0.1–0.2s，冷启动约 2.3s。
  · 若不限制线程，16 核机器上私有提交可到约 1.2GB（工作集仍约 260MB）——默认已限制。
  · 未登记 people/ 或缺少依赖/模型时 /health 报 available:false + reason，不加载模型。

注意（如实声明）：本机已用官方 ONNX 模型与合成音频跑通真实推理与内存实测；
**未做真人语音的 EER/ROC 或识别准确率校准**，不能宣称已实测准确率。模型/权重许可由部署方核实。

隐私：不保存音频（临时 wav 在 finally 删除）、不写 people/记忆、不对外发请求、不回显音频内容。
"""
from __future__ import annotations

import argparse
import base64
import binascii
import hmac
import ipaddress
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

# M7 内存优化：必须在 speaker_lib / numpy / onnxruntime 导入前限制线程池；
# 16 核机器上不限制时 numpy OpenBLAS 等会预留约 1GB 私有提交（工作集仍约 260MB）。
# 如需更高吞吐可在启动侧车前显式设置这些环境变量（例如 OPENBLAS_NUM_THREADS=4）。
for _k in ("OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS", "NUMBA_NUM_THREADS"):
    os.environ.setdefault(_k, "1")

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_PATH = os.path.join(HERE, "models", "wespeaker_resnet34.onnx")
PEOPLE_DIR = os.path.join(HERE, "people")
NPZ_PATH = os.path.join(PEOPLE_DIR, "voices.npz")
PEOPLE_JSON_PATH = os.path.join(PEOPLE_DIR, "people.json")
MAX_BODY_BYTES = 4 * 1024 * 1024
MAX_DRAIN_BYTES = 32 * 1024 * 1024


def _required_token() -> str:
    return str(os.environ.get("LYSMOR_SPEAKER_TOKEN") or "").strip()

_LOCK = threading.Lock()
_STATE = {
    "checked": False,
    "available": False,
    "reason": None,
    "lib": None,
    "owners": None,
    "encoder": None,
    "model_available": False,
    "model_reason": None,
    "legacy_key": None,
    "legacy_available": False,
    "legacy_reason": None,
}


def _fail(reason: str) -> dict:
    _STATE["available"] = False
    _STATE["reason"] = reason
    _STATE["model_available"] = False
    _STATE["model_reason"] = reason
    return {"available": False, "reason": reason}


def _check_legacy_locked():
    """Validate/load legacy people/ owner enrollment; caller holds _LOCK.

    Returns (available, reason, owners).  Missing legacy files are *not* a
    model/encoder failure: only /verify needs this owner enrollment.
    """
    key = (NPZ_PATH, PEOPLE_JSON_PATH, str(_file_stamp(NPZ_PATH)), str(_file_stamp(PEOPLE_JSON_PATH)))
    if "legacy_key" in _STATE and _STATE.get("legacy_key") == key:
        return bool(_STATE.get("legacy_available")), _STATE.get("legacy_reason"), _STATE.get("owners")

    def fail(reason):
        _STATE["legacy_key"] = key
        _STATE["legacy_available"] = False
        _STATE["legacy_reason"] = reason
        _STATE["owners"] = None
        return False, reason, None

    if not os.path.isfile(PEOPLE_JSON_PATH) or not os.path.isfile(NPZ_PATH):
        return fail("no_owner_enrollment")
    try:
        with open(PEOPLE_JSON_PATH, "r", encoding="utf-8") as fh:
            meta = json.load(fh)
    except Exception:
        return fail("invalid_people_json")
    if not isinstance(meta, dict):
        return fail("invalid_people_json")
    owner_names = [k for k, v in meta.items() if isinstance(v, dict) and v.get("role") == "owner"]
    if not owner_names:
        return fail("no_owner_enrollment")
    try:
        import numpy as np
        owners = {}
        z = np.load(NPZ_PATH, allow_pickle=False)
        try:
            for name in owner_names:
                if name in z.files:
                    owners[name] = z[name]
        finally:
            try:
                z.close()
            except Exception:
                pass
    except Exception:
        return fail("invalid_enrollment")
    if not owners:
        return fail("no_owner_enrollment")
    _STATE["legacy_key"] = key
    _STATE["legacy_available"] = True
    _STATE["legacy_reason"] = None
    _STATE["owners"] = owners
    return True, None, owners


def _check_available(require_legacy: bool = False) -> dict:
    """懒加载依赖/模型；/verify 另查 legacy owner 登记。

    模型 + speaker_lib 可用即返回 available:true（/embed、/diarize 不再依赖
    legacy people/）。 require_legacy=True 时额外要求 legacy owners，缺失返回
    available:false + no_owner_enrollment。任何缺失都不抛错。
    """
    with _LOCK:
        if not _STATE.get("checked"):
            _STATE["checked"] = True
            try:
                if HERE not in sys.path:
                    sys.path.insert(0, HERE)
                import speaker_lib  # noqa: F401  (内部 import numpy/librosa/onnxruntime)
            except Exception as exc:  # ImportError / ModuleNotFoundError 等
                name = getattr(exc, "name", None)
                if isinstance(exc, ModuleNotFoundError) and name:
                    reason = "missing_dependency:" + str(name)
                elif isinstance(exc, ImportError):
                    reason = "missing_dependency"
                else:
                    reason = "speaker_lib_import_failed:" + type(exc).__name__
                _fail(reason)
            else:
                if not os.path.isfile(MODEL_PATH):
                    _fail("missing_model")
                else:
                    _STATE["lib"] = speaker_lib
                    _STATE["model_available"] = True
                    _STATE["model_reason"] = None
                    _STATE["available"] = True
                    _STATE["reason"] = None
        model_ok = bool(_STATE.get("model_available", False))
        if not model_ok:
            reason = _STATE.get("model_reason") or _STATE.get("reason") or "unavailable"
            out = {"available": False, "reason": reason}
            if require_legacy:
                out["model_available"] = False
                out["legacy_verify_available"] = False
                out["legacy_verify_reason"] = reason
            return out
        legacy_ok, legacy_reason, _owners = _check_legacy_locked()
        if require_legacy:
            if not legacy_ok:
                return {
                    "available": False,
                    "reason": legacy_reason or "no_owner_enrollment",
                    "model_available": True,
                    "legacy_verify_available": False,
                    "legacy_verify_reason": legacy_reason or "no_owner_enrollment",
                }
            return {"available": True, "model_available": True, "legacy_verify_available": True}
        out = {"available": True}
        if "legacy_available" in _STATE:
            out["legacy_verify_available"] = bool(legacy_ok)
            if not legacy_ok:
                out["legacy_verify_reason"] = legacy_reason or "no_owner_enrollment"
        return out


def _call_check_available(require_legacy: bool = False) -> dict:
    """Call _check_available tolerating test monkeypatches with/without params."""
    fn = _check_available
    variants = [((), {"require_legacy": bool(require_legacy)}), ((bool(require_legacy),), {}), ((), {})]
    last_exc = None
    for args, kwargs in variants:
        try:
            return fn(*args, **kwargs)
        except TypeError as exc:
            last_exc = exc
            continue
    if last_exc is not None:
        raise last_exc
    return {"available": False, "reason": "unavailable"}


def _get_encoder():
    with _LOCK:
        if _STATE["encoder"] is None:
            _STATE["encoder"] = _STATE["lib"].SpeakerEncoder()
        return _STATE["encoder"]


_PROFILE_CACHE = {"at": 0.0, "key": "", "profiles": []}


def _file_stamp(path):
    try:
        st = os.stat(path)
        return (int(st.st_mtime_ns), int(st.st_size))
    except OSError:
        return None


def _resolve_data_root_fallback():
    """Same priority/state rules as call_voice_runtime.resolve_data_root (import fallback)."""
    for env_name in ("LYSMOR_DATA_ROOT", "LYSMOR_SOCIAL_ROOT", "LYSMOR_DATA_DIR", "FISH_DATA_ROOT"):
        raw = os.environ.get(env_name)
        if raw and str(raw).strip():
            path = os.path.abspath(os.path.expanduser(str(raw).strip()))
            if os.path.basename(path).lower() == "state":
                path = os.path.dirname(path)
            return path
    repo = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
    data = os.path.join(repo, "data")
    if os.path.exists(os.path.join(data, "lifekernel", "state", "life_state.json")):
        return data
    return os.path.join(repo, "runtime", "fish_runtime")


def _social_candidate_roots():
    """Only the currently resolved data root; never append repo/runtime fallbacks."""
    try:
        if HERE not in sys.path:
            sys.path.insert(0, HERE)
        import call_voice_runtime
        root = call_voice_runtime.resolve_data_root()
    except Exception:
        root = _resolve_data_root_fallback()
    return [os.path.abspath(root)]


def _load_profiles():
    """读取已同意用于 match 的人物声纹：legacy people/ + 社交域 VoiceprintCustody（只读，不写审计）。

    仅读取当前解析出的唯一数据根（存在账本/快照时）；legacy people/ 按 HERE 常量且仅在文件存在时加载。
    """
    import numpy as np
    repo = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
    runtime_root = os.path.join(repo, "runtime", "fish_runtime")
    pairs = []
    roots = _social_candidate_roots()
    for root in roots:
        social = os.path.join(root, "state", "social")
        ledger = os.path.join(social, "voiceprints", "custody.jsonl")
        snap = os.path.join(social, "snapshot.json")
        if os.path.exists(ledger) or os.path.exists(snap):
            pairs.append((root, ledger, snap))
    stamp_parts = ["roots:" + "|".join(roots),
                   str(_file_stamp(NPZ_PATH)), str(_file_stamp(PEOPLE_JSON_PATH))]
    for _root, ledger, snap in pairs:
        stamp_parts.append(str((_file_stamp(ledger), _file_stamp(snap))))
    key = "|".join(stamp_parts)
    now = time.time()
    if _PROFILE_CACHE["profiles"] and _PROFILE_CACHE["key"] == key and (now - _PROFILE_CACHE["at"]) < 5.0:
        return _PROFILE_CACHE["profiles"]
    profiles = []
    if os.path.isfile(NPZ_PATH) and os.path.isfile(PEOPLE_JSON_PATH):
        try:
            meta = {}
            try:
                with open(PEOPLE_JSON_PATH, "r", encoding="utf-8") as fh:
                    meta = json.load(fh)
            except Exception:
                meta = {}
            z = np.load(NPZ_PATH, allow_pickle=False)
            try:
                for name in z.files:
                    vec = np.asarray(z[name], dtype=np.float32).ravel()
                    n = float(np.linalg.norm(vec)) if vec.size else 0.0
                    if n <= 1e-9:
                        continue
                    info = meta.get(name) if isinstance(meta.get(name), dict) else {}
                    owner = info.get("role") == "owner"
                    label = info.get("name") or info.get("display_name") or name
                    rec = {"id": "legacy:" + str(name), "personId": "owner" if owner else "legacy:" + str(name),
                           "label": str(label), "owner": bool(owner), "vector": vec / n, "source": "legacy"}
                    inner = info.get("inner_sim")
                    if owner and isinstance(inner, (int, float)) and 0.0 < float(inner) <= 1.0:
                        # 老的单模板主人登记自相似只有 0.68；固定 0.7 会把本人也判成 uncertain。
                        # 用登记自相似留 0.05 余量作为该档案的阈值，仍不低于 0.55。
                        rec["matchThreshold"] = max(0.55, min(0.70, float(inner) - 0.05))
                    profiles.append(rec)
            finally:
                try:
                    z.close()
                except Exception:
                    pass
        except Exception:
            pass
    try:
        if runtime_root not in sys.path:
            sys.path.insert(0, runtime_root)
        from lifekernel.social import voiceprints as vp
        for root, ledger, snap_path in pairs:
            if not os.path.exists(ledger):
                continue
            try:
                cust = vp.VoiceprintCustody(root)
                state = cust._load_state()
                owner_id = None
                labels = {}
                try:
                    if os.path.exists(snap_path):
                        with open(snap_path, "r", encoding="utf-8") as fh:
                            snap = json.load(fh)
                        if isinstance(snap, dict):
                            owner_id = snap.get("owner_id") if isinstance(snap.get("owner_id"), str) else None
                            persons = snap.get("persons")
                            if isinstance(persons, dict):
                                for pid, rec in persons.items():
                                    if isinstance(rec, dict):
                                        nm = rec.get("name") or rec.get("display_name") or rec.get("direct_address")
                                        if isinstance(nm, str) and nm.strip():
                                            labels[str(pid)] = nm.strip()
                                        if rec.get("is_owner") is True and not owner_id:
                                            owner_id = str(pid)
                except Exception:
                    pass
                for rec in state.get("templates", {}).values():
                    try:
                        if rec.get("lifecycle") != "active" or not rec.get("active") or rec.get("quarantined"):
                            continue
                        pid = rec.get("person_id")
                        if not pid:
                            continue
                        con = state.get("consents", {}).get(rec.get("consent_id"))
                        try:
                            if not vp._consent_authorizes(con, "match"):
                                continue
                        except Exception:
                            continue
                        vec = cust._load_vector(rec.get("id"))
                        if vec is None:
                            continue
                        vec = np.asarray(vec, dtype=np.float32).ravel()
                        n = float(np.linalg.norm(vec)) if vec.size else 0.0
                        if n <= 1e-9:
                            continue
                        is_owner = bool(owner_id and str(pid) == str(owner_id))
                        label = labels.get(str(pid)) or ("当前用户" if is_owner else str(pid))
                        profiles.append({"id": "social:%s:%s" % (str(pid), str(rec.get("id"))), "personId": str(pid),
                                         "label": label, "owner": is_owner, "vector": vec / n, "source": "social"})
                    except Exception:
                        continue
            except Exception:
                continue
    except Exception:
        pass
    _PROFILE_CACHE["at"] = now
    _PROFILE_CACHE["key"] = key
    _PROFILE_CACHE["profiles"] = profiles
    return profiles


_CALL_REGISTRY = None
_CALL_REGISTRY_LOCK = threading.Lock()


def _get_call_registry():
    """Lazy in-process call-voice registry (tests may replace _CALL_REGISTRY)."""
    global _CALL_REGISTRY
    if _CALL_REGISTRY is None:
        with _CALL_REGISTRY_LOCK:
            if _CALL_REGISTRY is None:
                if HERE not in sys.path:
                    sys.path.insert(0, HERE)
                import call_voice_runtime
                _CALL_REGISTRY = call_voice_runtime.CallVoiceRegistry()
    return _CALL_REGISTRY


def _optional_call_id(body):
    if not isinstance(body, dict):
        return None
    if "call_id" not in body or body.get("call_id") is None:
        return None
    val = body.get("call_id")
    if not isinstance(val, str) or not val.strip() or len(val.strip()) > 200:
        raise ValueError("call_id must be a non-empty string <=200 chars")
    return val.strip()


def _channel_from_body(body):
    if not isinstance(body, dict):
        return "default"
    val = body.get("channel")
    if val is None:
        return "default"
    if not isinstance(val, str):
        raise ValueError("channel must be a string")
    return val.strip() or "default"


def _embed_payload(body, wav):
    """WAV bytes -> normalized WeSpeaker embedding (no disk write, no audit, no vector logs)."""
    try:
        import diarize_lib
        import numpy as np
        try:
            channel = _channel_from_body(body)
        except ValueError as exc:
            return {"ok": False, "code": "E_BAD_REQUEST", "error": str(exc)}
        st = _call_check_available(False)
        if not st.get("available"):
            return _unavailable(st.get("reason") or "unavailable")
        enc = _get_encoder()
        pcm = diarize_lib.decode_wav_bytes(wav)
        if pcm.size == 0:
            return _unavailable("empty_audio")
        vec = enc.embed_pcm(pcm)
        arr = np.asarray(vec, dtype=np.float32).ravel()
        if arr.size == 0 or not bool(np.all(np.isfinite(arr))):
            return _unavailable("bad_embedding")
        embedding = [float(x) for x in arr.tolist()]
        return {
            "ok": True,
            "embedding": embedding,
            "dimension": len(embedding),
            "model": "wespeaker_resnet34",
            "model_version": "",
            "channel": channel,
        }
    except Exception as exc:
        detail = ("%s: %s" % (type(exc).__name__, str(exc)))[:200]
        return _unavailable(detail)


def _diarize_payload(body, wav, registry=None):
    """WAV bytes -> 声纹说话人拆分结果；失败返回 {ok:false, code, error}（不抛到 HTTP handler）。"""
    try:
        import diarize_lib
        import numpy as np
        st = _call_check_available(False)
        if not st.get("available"):
            return {"ok": False, "code": "E_SPEAKER_UNAVAILABLE", "error": st.get("reason") or "unavailable"}
        call_id = _optional_call_id(body)
        enc = _get_encoder()
        pcm = diarize_lib.decode_wav_bytes(wav)
        if pcm.size < 160:
            if call_id:
                try:
                    reg = registry if registry is not None else _get_call_registry()
                    reg.open_call(call_id)
                except Exception:
                    pass
            return {"ok": True, "durationMs": int(round(pcm.size / 16.0)), "segments": [], "speakers": [], "speechMs": 0, "noiseMs": 0}

        def embed(samples):
            return enc.embed_pcm(np.asarray(samples, dtype=np.float32))

        def _num(v, default, lo, hi):
            try:
                x = float(v)
            except Exception:
                return default
            if not (x == x) or x < lo or x > hi:
                return default
            return x

        out = diarize_lib.diarize_pcm(
            pcm, profiles=_load_profiles(), embed_fn=embed,
            owner_threshold=_num(body.get("ownerThreshold"), 0.7, 0.0, 1.0),
            guest_threshold=_num(body.get("guestThreshold"), 0.60, 0.0, 1.0),
            cluster_threshold=_num(body.get("clusterThreshold"), 0.58, 0.0, 1.0),
            include_embeddings=bool(call_id),
        )
        if not isinstance(out, dict):
            return {"ok": False, "code": "E_SPEAKER_UNAVAILABLE", "error": "bad_diarize_output"}
        out["ok"] = True
        if call_id:
            try:
                channel = _channel_from_body(body)
                reg = registry if registry is not None else _get_call_registry()
                reg.augment_diarize_segments(call_id, out.get("segments") or [], channel=channel)
            except Exception:
                # 识人失败绝不能阻塞/破坏 diarize；只是不签发 token。
                pass
        # /diarize 响应绝不包含 embedding（即使调用方传了 call_id）；
        # quality 仅用于内部 token 缓存，旧响应字段保持不变。
        for seg in out.get("segments") or []:
            if isinstance(seg, dict):
                seg.pop("embedding", None)
                seg.pop("quality", None)
        return out
    except Exception as exc:
        detail = ("%s: %s" % (type(exc).__name__, str(exc)))[:200]
        return {"ok": False, "code": "E_SPEAKER_UNAVAILABLE", "error": detail}


def _health_payload() -> dict:
    st = _call_check_available(False)
    out = {"ok": True, "available": bool(st.get("available"))}
    if not out["available"]:
        out["reason"] = st.get("reason") or "unavailable"
    elif "legacy_verify_available" in st:
        out["legacy_verify_available"] = bool(st.get("legacy_verify_available"))
        if not out["legacy_verify_available"]:
            out["legacy_verify_reason"] = st.get("legacy_verify_reason") or st.get("legacy_reason") or "no_owner_enrollment"
    return out


def _unavailable(reason: str) -> dict:
    return {"ok": False, "code": "E_SPEAKER_UNAVAILABLE", "error": str(reason or "unavailable")}


_LOOPBACK_NAMES = ("127.0.0.1", "localhost", "::1")


def _parse_loopback_host_header(raw):
    """Parse an HTTP Host header into (host, normalized_port) or None."""
    if not isinstance(raw, str):
        return None
    h = raw.strip()
    if not h or any(ch in h for ch in "/\\@?# \t\r\n"):
        return None
    port = None
    if h.startswith("["):
        idx = h.find("]")
        if idx < 0:
            return None
        host = h[1:idx]
        rest = h[idx + 1:]
        if rest:
            if not rest.startswith(":"):
                return None
            port = rest[1:]
        if host.lower() != "::1":
            return None
    elif h.lower() == "::1":
        host = "::1"
    elif h.lower().startswith("::1:"):
        host = "::1"
        port = h[4:]
    elif ":" in h:
        if h.count(":") != 1:
            return None
        host, port = h.split(":", 1)
        if host.lower() not in ("127.0.0.1", "localhost"):
            return None
    else:
        host = h
        if host.lower() not in ("127.0.0.1", "localhost"):
            return None
    host = host.lower()
    if host not in _LOOPBACK_NAMES:
        return None
    if port is not None:
        if not port.isdigit():
            return None
        p = int(port)
        if p < 1 or p > 65535:
            return None
    norm_port = None if (port is None or int(port) == 80) else str(int(port))
    return host, norm_port


def _origin_matches_authority(origin, authority):
    if not isinstance(origin, str) or not origin.strip() or not isinstance(authority, tuple):
        return False
    raw = origin.strip()
    if any(ch.isspace() for ch in raw):
        return False
    try:
        parts = urlsplit(raw)
    except Exception:
        return False
    if parts.scheme.lower() != "http":
        return False
    if parts.username is not None or parts.password is not None:
        return False
    if parts.path not in ("", "/") or parts.query or parts.fragment:
        return False
    host = (parts.hostname or "").lower()
    if host not in _LOOPBACK_NAMES:
        return False
    try:
        port = parts.port
    except ValueError:
        return False
    norm_port = None if (port is None or port == 80) else str(port)
    return (host, norm_port) == authority


class SpeakerHandler(BaseHTTPRequestHandler):
    server_version = "LysmorSpeakerService/1"

    def log_message(self, fmt, *args):  # 不打印请求体/音频；保持安静
        return

    def _send(self, status: int, payload: dict, head_only: bool = False) -> None:
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            if status in (405, 413, 415, 403):
                self.send_header("Connection", "close")
                self.close_connection = True
            self.end_headers()
            if not head_only:
                self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _method_not_allowed(self, head_only: bool = False) -> None:
        self._send(405, {"ok": False, "code": "E_METHOD_NOT_ALLOWED", "error": "method not allowed"}, head_only=head_only)

    def do_PUT(self):
        self._method_not_allowed()

    def do_DELETE(self):
        self._method_not_allowed()

    def do_PATCH(self):
        self._method_not_allowed()

    def do_OPTIONS(self):
        self._method_not_allowed()

    def do_HEAD(self):
        self._method_not_allowed(head_only=True)

    def _authorized(self) -> bool:
        required = _required_token()
        if not required:
            return True
        presented = str(self.headers.get("Authorization") or "")
        return hmac.compare_digest(presented, "Bearer " + required)

    def _origin_host_ok(self) -> bool:
        authority = _parse_loopback_host_header(self.headers.get("Host"))
        if authority is None:
            self._send(403, {"ok": False, "code": "E_FORBIDDEN_HOST", "error": "loopback Host required"})
            return False
        origins = self.headers.get_all("Origin") or []
        if origins:
            if len(origins) != 1 or not _origin_matches_authority(origins[0], authority):
                self._send(403, {"ok": False, "code": "E_FORBIDDEN_ORIGIN", "error": "cross-origin request refused"})
                return False
        return True

    def _content_type_is_json(self) -> bool:
        vals = self.headers.get_all("Content-Type") or []
        if len(vals) != 1:
            return False
        media = str(vals[0] or "").split(";", 1)[0].strip().lower()
        return media == "application/json"

    def do_GET(self):
        parsed = urlsplit(self.path)
        path = parsed.path
        if not self._origin_host_ok():
            return
        if path == "/health":
            self._send(200, _health_payload())
            return
        if path == "/call/status":
            if not self._authorized():
                self._send(401, {"ok": False, "code": "E_UNAUTHORIZED", "error": "bearer token required"})
                return
            qs = parse_qs(parsed.query, keep_blank_values=True)
            cid_raw = (qs.get("call_id") or [None])[0]
            try:
                if HERE not in sys.path:
                    sys.path.insert(0, HERE)
                import call_voice_runtime
                cid = call_voice_runtime.validate_call_id(cid_raw)
                payload = _get_call_registry().status(cid)
            except ValueError as exc:
                self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": str(exc)[:200]})
                return
            except Exception:
                self._send(500, {"ok": False, "code": "E_INTERNAL", "error": "internal error"})
                return
            self._send(200, payload)
            return
        self._send(404, {"ok": False, "code": "E_NOT_FOUND", "error": "not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if not self._origin_host_ok():
            return
        if path not in ("/verify", "/diarize") and path != "/embed" and not path.startswith("/call/"):
            self._send(404, {"ok": False, "code": "E_NOT_FOUND", "error": "not found"})
            return
        if not self._content_type_is_json():
            self._send(415, {"ok": False, "code": "E_UNSUPPORTED_MEDIA_TYPE", "error": "Content-Type must be application/json"})
            return
        if not self._authorized():
            self._send(401, {"ok": False, "code": "E_UNAUTHORIZED", "error": "bearer token required"})
            return
        try:
            raw = self._read_body()
        except ValueError as exc:
            if str(exc) == "too_large":
                self.close_connection = True
                self._send(413, {"ok": False, "code": "E_BODY_TOO_LARGE", "error": "body too large"})
            else:
                self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "invalid body"})
            return
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "invalid json"})
            return
        if not isinstance(body, dict):
            self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "invalid json"})
            return
        if path.startswith("/call/"):
            try:
                if HERE not in sys.path:
                    sys.path.insert(0, HERE)
                import call_voice_runtime
                status, payload = call_voice_runtime.handle_call_post(
                    _get_call_registry(), path, body,
                    allow_overrides=(os.environ.get("LYSMOR_SPEAKER_ALLOW_OVERRIDES") == "1"),
                )
            except Exception:
                status, payload = 500, {"ok": False, "code": "E_INTERNAL", "error": "internal error"}
            self._send(status, payload)
            return
        if path in ("/diarize", "/embed"):
            try:
                _channel_from_body(body)
                if path == "/diarize":
                    _optional_call_id(body)
            except ValueError as exc:
                self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": str(exc)[:200]})
                return
        audio = body.get("audio")
        if not isinstance(audio, str) or not audio:
            self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "missing audio"})
            return
        try:
            wav = base64.b64decode(audio, validate=True)
        except (binascii.Error, ValueError):
            self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "invalid base64 audio"})
            return
        if len(wav) < 12 or wav[:4] != b"RIFF" or wav[8:12] != b"WAVE":
            self._send(400, {"ok": False, "code": "E_BAD_REQUEST", "error": "invalid wav"})
            return
        if path == "/embed":
            self._send(200, _embed_payload(body, wav))
            return
        if path == "/diarize":
            self._send(200, _diarize_payload(body, wav))
            return
        st = _call_check_available(True)
        if not st.get("available"):
            self._send(200, _unavailable(st.get("reason") or "unavailable"))
            return
        if not (_STATE.get("owners") or {}):
            self._send(200, _unavailable("no_owner_enrollment"))
            return
        tmp_path = None
        try:
            fd, tmp_path = tempfile.mkstemp(prefix="lysmor-spk-", suffix=".wav")
            with os.fdopen(fd, "wb") as fh:
                fh.write(wav)
            enc = _get_encoder()
            vec = enc.embed_wav(tmp_path)
            lib = _STATE["lib"]
            owners = _STATE["owners"] or {}
            best = None
            for _name, owner_vec in owners.items():
                try:
                    sc = float(lib.cosine(vec, owner_vec))
                except Exception:
                    continue
                if sc != sc:  # NaN
                    continue
                if best is None or sc > best:
                    best = sc
            if best is None:
                self._send(200, _unavailable("no_owner_enrollment"))
                return
            # 插件代理只接受 0..1；cosine 负值按 0 处理。
            score = max(0.0, min(1.0, float(best)))
            self._send(200, {"ok": True, "score": score})
        except Exception as exc:
            detail = ("%s: %s" % (type(exc).__name__, str(exc)))[:200]
            self._send(200, _unavailable(detail))
        finally:
            if tmp_path:
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    def _read_body(self) -> bytes:
        cl = self.headers.get("Content-Length")
        if cl is None:
            raise ValueError("no_length")
        try:
            n = int(cl)
        except (TypeError, ValueError):
            raise ValueError("bad_length")
        if n < 0:
            raise ValueError("bad_length")
        if n > MAX_BODY_BYTES:
            # S3-03：先按上限排空并丢弃入站请求体，再回 413，避免未读数据触发 RST 吞掉响应；
            # 超过 MAX_DRAIN_BYTES 的恶意超大流才强制关闭。
            self._drain_body(n)
            raise ValueError("too_large")
        chunks = []
        remaining = n
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 65536))
            if not chunk:
                raise ValueError("short_body")
            chunks.append(chunk)
            remaining -= len(chunk)
        return b"".join(chunks)

    def _drain_body(self, n: int) -> None:
        remaining = min(n, MAX_DRAIN_BYTES)
        while remaining > 0:
            try:
                chunk = self.rfile.read(min(remaining, 65536))
            except Exception:
                break
            if not chunk:
                break
            remaining -= len(chunk)
        if n > MAX_DRAIN_BYTES:
            self.close_connection = True


def _validate_host(raw):
    h = str(raw or "").strip()
    if not h:
        return None, "empty host"
    probe = h[1:-1] if (h.startswith("[") and h.endswith("]")) else h
    if probe.lower() == "localhost":
        return "localhost", None
    try:
        ip = ipaddress.ip_address(probe)
    except ValueError:
        return None, "host must be a loopback IP address or localhost"
    if ip.is_unspecified:
        return None, "wildcard/unspecified host is refused"
    if not ip.is_loopback:
        return None, "only loopback host is allowed by default"
    return probe, None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Lysmor local speaker verification sidecar (HTTP)")
    ap.add_argument("--host", default="127.0.0.1", help="bind host (default 127.0.0.1; wildcard 0.0.0.0 is refused)")
    ap.add_argument("--port", type=int, default=8765, help="bind port (default 8765)")
    ap.add_argument("--token", default="", help="optional Bearer token (also env LYSMOR_SPEAKER_TOKEN)")
    args = ap.parse_args(argv)
    if args.token:
        os.environ["LYSMOR_SPEAKER_TOKEN"] = args.token
    bind_host, host_err = _validate_host(args.host)
    if host_err:
        sys.stderr.write("[speaker_service] invalid --host %r: %s\n" % (args.host, host_err))
        return 2
    if not (0 <= args.port <= 65535):
        sys.stderr.write("[speaker_service] invalid --port %r: must be 0..65535\n" % (args.port,))
        return 2
    httpd = ThreadingHTTPServer((bind_host, args.port), SpeakerHandler)
    httpd.daemon_threads = True
    host, port = httpd.server_address[:2]
    print("[speaker_service] listening on http://%s:%s" % (host, port), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        try:
            httpd.server_close()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
