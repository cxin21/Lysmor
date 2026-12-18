# -*- coding: utf-8 -*-
"""Lysmor fish data pack export/validate.

A .fishpack is a local migration bundle for ONE user's fish data. It can contain
that user's identity, relationship, life state and memory DB. It is never
published in the installer and must be treated as private.

This module does not write official fish data; it only reads a source root and
writes an archive to a caller-selected path.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import tempfile
import time
import zipfile

FORMAT = "lysmor.fishpack"
SCHEMA_VERSION = 1
IDENTITY = "state/persona/identity.txt"
IDENTITY_ANCHOR = "state/persona/identity_anchor.txt"
TRAITS = "state/persona/traits.json"
BELIEFS = "state/persona/beliefs.jsonl"
ORIGINS = "state/persona/persona_origin_events.jsonl"
RELATIONSHIP = "state/relationship.json"
SELF = "state/self.json"
LIFE_STATE = "lifekernel/state/life_state.json"
MEMORY_DB = "livingmemory/livingmemory.db"
SOCIAL_EVENTS = "state/social/events.jsonl"
SOCIAL_SNAPSHOT = "state/social/snapshot.json"
SOCIAL_FILES = (SOCIAL_EVENTS, SOCIAL_SNAPSHOT)
# 声纹等生物特征默认绝不进包；需要单独授权/管理，不能随普通导出泄漏。
SOCIAL_EXCLUDED_PREFIXES = ("state/social/voiceprints/",)

OPTIONAL_FILES = (
    IDENTITY, IDENTITY_ANCHOR, TRAITS, BELIEFS, ORIGINS, RELATIONSHIP, SELF, LIFE_STATE,
    SOCIAL_EVENTS, SOCIAL_SNAPSHOT,
)
SECRET_MARKERS = ("sk-", "api_key", "api-key", "Authorization:", "session.bin")


def _is_excluded_rel(rel):
    norm = str(rel or "").replace("\\", "/").strip()
    while norm.startswith("./"):
        norm = norm[2:]
    norm = norm.lstrip("/")
    if norm == "state/social/voiceprints":
        return True
    return any(norm.startswith(prefix) for prefix in SOCIAL_EXCLUDED_PREFIXES)


def _sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest().upper()


def _snapshot_sqlite(src, dst):
    con = sqlite3.connect("file:" + src.replace("\\", "/") + "?mode=ro", uri=True)
    out = sqlite3.connect(dst)
    try:
        with out:
            con.backup(out)
    finally:
        out.close()
        con.close()


def _manifest_files(stage):
    files = []
    for base, dirs, names in os.walk(stage):
        dirs[:] = [d for d in dirs if d not in ("__pycache__", ".git")]
        for name in sorted(names):
            p = os.path.join(base, name)
            if name == "manifest.json":
                continue
            rel = os.path.relpath(p, stage).replace("\\", "/")
            if _is_excluded_rel(rel):
                continue
            files.append({
                "path": rel,
                "sha256": _sha(p),
                "size": os.path.getsize(p),
            })
    return files


def export_pack(source_root, out_path):
    source_root = os.path.abspath(source_root)
    stage = tempfile.mkdtemp(prefix="fishpack_")
    try:
        copied = []
        for rel in OPTIONAL_FILES:
            src = os.path.join(source_root, rel)
            if not os.path.isfile(src):
                continue
            dst = os.path.join(stage, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(src, "rb") as f:
                data = f.read()
            with open(dst, "wb") as f:
                f.write(data)
            copied.append(rel)
        mem_src = os.path.join(source_root, MEMORY_DB)
        mem_info = None
        if os.path.isfile(mem_src):
            dst = os.path.join(stage, MEMORY_DB)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            _snapshot_sqlite(mem_src, dst)
            copied.append(MEMORY_DB)
            con = sqlite3.connect("file:" + dst.replace("\\", "/") + "?mode=ro", uri=True)
            try:
                mem_info = {"documents": con.execute("select count(*) from documents").fetchone()[0]}
            except Exception:
                mem_info = {"documents": None}
            finally:
                con.close()
        if IDENTITY not in copied and IDENTITY_ANCHOR not in copied:
            raise ValueError("source has no identity.txt or identity_anchor.txt")
        files = _manifest_files(stage)
        manifest = {
            "format": FORMAT,
            "schema_version": SCHEMA_VERSION,
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "private": True,
            "source_root": source_root,
            "files": files,
            "memory": mem_info or {},
            "notes": ("Contains one user's private fish data. Never publish. "
                      "Voiceprints (state/social/voiceprints/) are excluded by default."),
        }
        with open(os.path.join(stage, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=1)
        out_path = os.path.abspath(out_path)
        os.makedirs(os.path.dirname(out_path), exist_ok=True)
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as z:
            for base, dirs, names in os.walk(stage):
                for name in names:
                    p = os.path.join(base, name)
                    z.write(p, os.path.relpath(p, stage).replace("\\", "/"))
        return {
            "ok": True, "pack": out_path, "sha256": _sha(out_path),
            "files": len(files), "copied": copied, "memory": mem_info,
        }
    finally:
        import shutil
        shutil.rmtree(stage, ignore_errors=True)


def _safe_extract_member(name):
    name = str(name or "").replace("\\", "/")
    if name.startswith("/") or ".." in name.split("/"):
        raise ValueError("unsafe pack member: " + name)
    return name


def import_pack(pack_path, target_root, force=False):
    """Extract a validated fishpack into a new target data root.

    Never overwrites an existing non-empty target unless force=True.
    Returns a migration report; does not start services.
    """
    rep = validate_pack(pack_path)
    if not rep.get("ok"):
        return {"ok": False, "error": "invalid_pack", "validate": rep}
    target_root = os.path.abspath(target_root)
    if os.path.isdir(target_root) and os.listdir(target_root) and not force:
        return {"ok": False, "error": "target_not_empty", "target": target_root}
    os.makedirs(target_root, exist_ok=True)
    extracted = []
    skipped_excluded = []
    with zipfile.ZipFile(pack_path) as z:
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        for item in manifest.get("files") or []:
            rel = _safe_extract_member(item.get("path"))
            if _is_excluded_rel(rel):
                skipped_excluded.append(rel)
                continue
            data = z.read(rel)
            got = hashlib.sha256(data).hexdigest().upper()
            if got != str(item.get("sha256") or "").upper():
                raise ValueError("hash mismatch during import: " + rel)
            dst = os.path.join(target_root, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(dst, "wb") as f:
                f.write(data)
            extracted.append(rel)
    report = {
        "ok": True,
        "pack": os.path.abspath(pack_path),
        "pack_sha256": _sha(pack_path),
        "target": target_root,
        "files": extracted,
        "identity": {
            "identity_txt": IDENTITY in extracted,
            "identity_anchor": IDENTITY_ANCHOR in extracted,
        },
        "has_traits": TRAITS in extracted,
        "has_beliefs": BELIEFS in extracted,
        "has_origins": ORIGINS in extracted,
        "has_relationship": RELATIONSHIP in extracted,
        "has_self": SELF in extracted,
        "has_life_state": LIFE_STATE in extracted,
        "has_memory_db": MEMORY_DB in extracted,
        "has_social_events": SOCIAL_EVENTS in extracted,
        "has_social_snapshot": SOCIAL_SNAPSHOT in extracted,
        "skipped_excluded": skipped_excluded,
        "memory": manifest.get("memory") or {},
    }
    report_path = os.path.join(target_root, "migration_report.json")
    with open(report_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    report["report_path"] = report_path
    return report


ENC_MAGIC = b"LYSMOR_FISHPACK_ENC1\n"


def encrypt_pack(pack_path, out_path, password):
    """Password-encrypt a fishpack with scrypt + AES-256-GCM."""
    import hashlib
    import secrets
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    if not password or len(str(password)) < 6:
        raise ValueError("password must be at least 6 chars")
    data = open(pack_path, "rb").read()
    salt = secrets.token_bytes(16)
    nonce = secrets.token_bytes(12)
    key = hashlib.scrypt(str(password).encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    cipher = AESGCM(key)
    blob = cipher.encrypt(nonce, data, b"lysmor-fishpack-v1")
    out = ENC_MAGIC + salt + nonce + blob
    out_path = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(out)
    return {"ok": True, "encrypted": out_path, "sha256": _sha(out_path), "format": "fishpack.enc1"}


def decrypt_pack(enc_path, out_path, password):
    import hashlib
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    raw = open(enc_path, "rb").read()
    if not raw.startswith(ENC_MAGIC):
        raise ValueError("not a fishpack enc1 file")
    body = raw[len(ENC_MAGIC):]
    salt, nonce, blob = body[:16], body[16:28], body[28:]
    key = hashlib.scrypt(str(password).encode("utf-8"), salt=salt, n=2**14, r=8, p=1, dklen=32)
    try:
        data = AESGCM(key).decrypt(nonce, blob, b"lysmor-fishpack-v1")
    except Exception as exc:
        raise ValueError("wrong password or corrupted fishpack") from exc
    out_path = os.path.abspath(out_path)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "wb") as f:
        f.write(data)
    return {"ok": True, "decrypted": out_path, "sha256": _sha(out_path)}


def validate_pack(pack_path):
    problems = []
    warnings = []
    with zipfile.ZipFile(pack_path) as z:
        names = set(z.namelist())
        if "manifest.json" not in names:
            return {"ok": False, "problems": ["manifest.json missing"]}
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        if manifest.get("format") != FORMAT:
            problems.append("bad format")
        if int(manifest.get("schema_version") or 0) != SCHEMA_VERSION:
            problems.append("unsupported schema_version")
        files = manifest.get("files") or []
        for item in files:
            rel = str(item.get("path") or "")
            if rel not in names:
                problems.append("missing: " + rel)
                continue
            data = z.read(rel)
            got = hashlib.sha256(data).hexdigest().upper()
            if got != str(item.get("sha256") or "").upper():
                problems.append("hash mismatch: " + rel)
        for rel in (IDENTITY, IDENTITY_ANCHOR):
            if rel in names:
                text = z.read(rel).decode("utf-8", "ignore")
                if not text.strip():
                    problems.append("empty identity: " + rel)
                if any(m in text for m in SECRET_MARKERS):
                    warnings.append("possible secret marker in " + rel)
        excluded_in_pack = [rel for rel in names if _is_excluded_rel(rel)]
        if excluded_in_pack:
            warnings.append("voiceprint/biometric paths present but import skips them: " + ", ".join(sorted(excluded_in_pack)[:8]))
        required_state = [RELATIONSHIP, LIFE_STATE]
        for rel in required_state:
            if rel not in names:
                warnings.append("missing optional state: " + rel)
    return {"ok": not problems, "problems": problems, "warnings": warnings,
            "format": FORMAT, "schema_version": SCHEMA_VERSION}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("action", choices=("export", "validate", "inspect", "import", "encrypt", "decrypt"))
    ap.add_argument("path")
    ap.add_argument("--out", default="")
    ap.add_argument("--password", default="")
    args = ap.parse_args()
    if args.action == "export":
        out = args.out or (os.path.splitext(args.path)[0] + ".fishpack")
        print(json.dumps(export_pack(args.path, out), ensure_ascii=False, indent=1))
        return 0
    if args.action == "encrypt":
        print(json.dumps(encrypt_pack(args.path, args.out or args.path + ".enc", args.password), ensure_ascii=False, indent=1))
        return 0
    if args.action == "decrypt":
        try:
            rep = decrypt_pack(args.path, args.out or (args.path[:-4] if args.path.endswith(".enc") else args.path + ".dec"), args.password)
        except Exception as exc:
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=1))
            return 2
        print(json.dumps(rep, ensure_ascii=False, indent=1))
        return 0
    if args.action == "import":
        rep = import_pack(args.path, args.out or os.path.join(os.path.splitext(args.path)[0] + "_data"))
        print(json.dumps(rep, ensure_ascii=False, indent=1))
        return 0 if rep.get("ok") else 2
    if args.action == "validate":
        rep = validate_pack(args.path)
        print(json.dumps(rep, ensure_ascii=False, indent=1))
        return 0 if rep["ok"] else 2
    with zipfile.ZipFile(args.path) as z:
        manifest = json.loads(z.read("manifest.json").decode("utf-8"))
        print(json.dumps({k: manifest.get(k) for k in
                          ("format", "schema_version", "created_at", "private", "memory")},
                         ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
