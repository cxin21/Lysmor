"""本地声纹 HTTP 侧车（M7 Stage 3，Python 标准库）。

把现有实验室声纹能力（code/lab/voice/speaker_lib.py + people/ 登记）包成仅本机可访问的
HTTP 服务，供 Lysmor 插件 /__lysmor-companion/voice/speaker/probe 代理调用。

接口：
  GET  /health  -> 200 JSON {ok: true, available: bool, reason?: str}
  POST /verify  JSON {audio: base64 WAV} ->
       200 {ok: true, score: float}（可用；score 为与 role==owner 登记向量的最大 cosine，夹在 0..1）
       200 {ok: false, code: "E_SPEAKER_UNAVAILABLE", error: str}（依赖/模型/登记缺失或推理失败）
       413 body 超过 4MB；400 JSON/audio 非法。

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
import ipaddress
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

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

_LOCK = threading.Lock()
_STATE = {
    "checked": False,
    "available": False,
    "reason": None,
    "lib": None,
    "owners": None,
    "encoder": None,
}


def _fail(reason: str) -> dict:
    _STATE["available"] = False
    _STATE["reason"] = reason
    return {"available": False, "reason": reason}


def _check_available() -> dict:
    """懒加载依赖/模型/登记；任何缺失都不抛错，返回 available:false + reason。"""
    with _LOCK:
        if _STATE["checked"]:
            out = {"available": bool(_STATE["available"])}
            if _STATE["reason"]:
                out["reason"] = _STATE["reason"]
            return out
        _STATE["checked"] = True
        try:
            if HERE not in sys.path:
                sys.path.insert(0, HERE)
            import speaker_lib  # noqa: F401  (内部 import numpy/librosa/onnxruntime)
        except Exception as exc:  # ImportError / ModuleNotFoundError 等
            name = getattr(exc, "name", None)
            if isinstance(exc, ModuleNotFoundError) and name:
                return _fail("missing_dependency:" + str(name))
            if isinstance(exc, ImportError):
                return _fail("missing_dependency")
            return _fail("speaker_lib_import_failed:" + type(exc).__name__)
        if not os.path.isfile(MODEL_PATH):
            return _fail("missing_model")
        if not os.path.isfile(NPZ_PATH):
            return _fail("no_enrollment")
        if not os.path.isfile(PEOPLE_JSON_PATH):
            return _fail("no_owner_enrollment")
        try:
            with open(PEOPLE_JSON_PATH, "r", encoding="utf-8") as fh:
                meta = json.load(fh)
        except Exception:
            return _fail("invalid_people_json")
        if not isinstance(meta, dict):
            return _fail("invalid_people_json")
        owner_names = [k for k, v in meta.items() if isinstance(v, dict) and v.get("role") == "owner"]
        if not owner_names:
            return _fail("no_owner_enrollment")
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
            return _fail("invalid_enrollment")
        if not owners:
            return _fail("no_owner_enrollment")
        _STATE["lib"] = speaker_lib
        _STATE["owners"] = owners
        _STATE["available"] = True
        _STATE["reason"] = None
        return {"available": True}


def _get_encoder():
    with _LOCK:
        if _STATE["encoder"] is None:
            _STATE["encoder"] = _STATE["lib"].SpeakerEncoder()
        return _STATE["encoder"]


def _health_payload() -> dict:
    st = _check_available()
    out = {"ok": True, "available": bool(st.get("available"))}
    if not out["available"]:
        out["reason"] = st.get("reason") or "unavailable"
    return out


def _unavailable(reason: str) -> dict:
    return {"ok": False, "code": "E_SPEAKER_UNAVAILABLE", "error": str(reason or "unavailable")}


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
            if status in (405, 413):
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

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._send(200, _health_payload())
            return
        self._send(404, {"ok": False, "code": "E_NOT_FOUND", "error": "not found"})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path != "/verify":
            self._send(404, {"ok": False, "code": "E_NOT_FOUND", "error": "not found"})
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
        st = _check_available()
        if not st.get("available"):
            self._send(200, _unavailable(st.get("reason") or "unavailable"))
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
    args = ap.parse_args(argv)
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
