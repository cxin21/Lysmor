"""为 TA 记忆库与人格/状态文件生成完整备份，验证通过后轮换旧备份。

用法:
  python make_backup.py                         # 备份 + 验证 + 轮换
  python make_backup.py --dry-run               # 只备份并验证，不轮换
  python make_backup.py --drill <manifest.json> # 恢复演练：校验/解包到临时目录，报缺失
  python make_backup.py --db PATH --data-dir DIR --backup-dir DIR

备份包 = livingmemory_complete_<stamp>.db
        + livingmemory_complete_<stamp>_files/（data/state/persona/**、self_emotion.json、
          relationship.json、scars.json、her_notes.jsonl、self.json 等）
        + livingmemory_complete_<stamp>.manifest.json（逐文件 sha256）
        + livingmemory_complete_<stamp>_restore.py（同一脚本副本，用于恢复演练）

恢复演练只解包到临时目录并校验，不覆盖真实数据；缺失/哈希不符/DB 损坏都返回非 0。
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time

DB = r"data\livingmemory\livingmemory.db"
BACKUP_DIR = r"data\livingmemory\backups"
TABLES = ("documents", "livingmemory_memories_fts", "memory_atoms", "graph_entries",
          "graph_nodes", "graph_edges")
# 相对 data/ 的备份目标（目录递归；文件逐个）。
STATE_TARGETS = (
    "state/persona",
    "state/self_emotion.json",
    "state/relationship.json",
    "state/scars.json",
    "state/her_notes.jsonl",
    "state/self.json",
)


class BackupError(RuntimeError):
    pass


def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def snapshot(src, dst):
    con = sqlite3.connect(f"file:{src}?mode=ro", uri=True)
    out = sqlite3.connect(dst)
    with out:
        con.backup(out)
    out.close()
    con.close()


def stats(path):
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    cur = con.cursor()
    integrity = cur.execute("PRAGMA integrity_check").fetchone()[0]
    counts = {}
    for t in TABLES:
        try:
            counts[t] = cur.execute(f'select count(*) from "{t}"').fetchone()[0]
        except sqlite3.Error:
            counts[t] = None
    con.close()
    return integrity, counts


def _collect_state_files(data_dir):
    """返回 (files, missing_targets)，files 为相对 data_dir 的 POSIX 路径列表。"""
    files = []
    missing = []
    for rel in STATE_TARGETS:
        p = os.path.join(data_dir, *rel.split("/"))
        if os.path.isdir(p):
            for root, dirs, names in os.walk(p):
                dirs.sort()
                for name in sorted(names):
                    if name.endswith((".tmp", ".lock")):
                        continue
                    full = os.path.join(root, name)
                    if not os.path.isfile(full):
                        continue
                    r = os.path.relpath(full, data_dir).replace(os.sep, "/")
                    files.append(r)
        elif os.path.isfile(p):
            files.append(rel)
        else:
            missing.append(rel)
    return files, missing


def _source_rel(path, data_dir):
    try:
        rel = os.path.relpath(os.path.abspath(path), os.path.abspath(data_dir))
        if not rel.startswith(".."):
            return rel.replace(os.sep, "/")
    except ValueError:
        pass
    return os.path.basename(path)


def _cleanup_package(db_path, files_dir, manifest_path, restore_path):
    for p in (db_path, manifest_path, restore_path):
        try:
            if os.path.exists(p):
                os.remove(p)
        except OSError:
            pass
    if files_dir and os.path.isdir(files_dir):
        shutil.rmtree(files_dir, ignore_errors=True)


def make_backup(db_path=None, data_dir=None, backup_dir=None, *, dry_run=False,
                rotate=True, stamp=None):
    """生成完整备份，返回结果字典。失败抛/返回 ok=False。"""
    db_path = os.path.abspath(db_path or DB)
    backup_dir = os.path.abspath(backup_dir or BACKUP_DIR)
    if data_dir is None:
        # data/livingmemory/livingmemory.db -> data
        data_dir = os.path.dirname(os.path.dirname(db_path))
        if os.path.basename(os.path.dirname(db_path)) != "livingmemory":
            data_dir = os.environ.get("LYSMOR_DATA_DIR") or "data"
    data_dir = os.path.abspath(data_dir)
    if not os.path.isfile(db_path):
        return {"ok": False, "rc": 2, "error": "source db missing: " + db_path}
    os.makedirs(backup_dir, exist_ok=True)
    stamp = stamp or time.strftime("%Y%m%d_%H%M%S")
    final_db = os.path.join(backup_dir, f"livingmemory_complete_{stamp}.db")
    tmp_db = os.path.join(backup_dir, f".tmp_snapshot_{stamp}.db")
    files_dir_name = f"livingmemory_complete_{stamp}_files"
    files_dir = os.path.join(backup_dir, files_dir_name)
    manifest_path = os.path.join(backup_dir, f"livingmemory_complete_{stamp}.manifest.json")
    restore_path = os.path.join(backup_dir, f"livingmemory_complete_{stamp}_restore.py")

    src_integrity, src_counts = stats(db_path)
    if src_integrity != "ok":
        return {"ok": False, "rc": 2, "error": "source integrity: %s" % src_integrity,
                "counts": src_counts}

    snapshot(db_path, tmp_db)
    b_integrity, b_counts = stats(tmp_db)
    if b_integrity != "ok" or b_counts != src_counts:
        return {"ok": False, "rc": 3, "error": "backup verify failed",
                "integrity": b_integrity, "source_counts": src_counts, "backup_counts": b_counts,
                "tmp": tmp_db}

    artifacts = []
    try:
        # 清理同名旧文件（同 stamp 重跑）
        if os.path.isdir(files_dir):
            shutil.rmtree(files_dir)
        state_files, missing_targets = _collect_state_files(data_dir)
        # 与上一份备份清单对比：上一份有、这一份源侧消失的文件也要报缺失（防静默丢人格文件）。
        # 已知局限（L5）：只对比“最新上一份 manifest”一次；轮换后旧 manifest 被清理，
        # 若源文件持续缺失，下一轮不会再次出现 missing_vs_previous（固定必需目标仍由
        # STATE_TARGETS 报缺）。要长期兜底可另存累计已知文件基线或配置固定清单。
        try:
            prev_manifests = sorted(
                [p for p in glob.glob(os.path.join(backup_dir, "livingmemory_complete_*.manifest.json"))
                 if os.path.abspath(p) != os.path.abspath(manifest_path)],
                key=os.path.getmtime, reverse=True)
            if prev_manifests:
                with open(prev_manifests[0], encoding="utf-8") as pf:
                    prev_m = json.load(pf)
                prev_sources = [a.get("source") for a in (prev_m.get("artifacts") or [])
                                if a.get("kind") == "state"]
                now_set = set(state_files)
                for src_rel in prev_sources:
                    if src_rel and src_rel not in now_set:
                        missing_targets = list(missing_targets) + ["missing_vs_previous:" + src_rel]
        except Exception:  # noqa: BLE001
            pass
        for rel in state_files:
            src = os.path.join(data_dir, *rel.split("/"))
            dst = os.path.join(files_dir, *rel.split("/"))
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            shutil.copy2(src, dst)
            src_sha = _sha256_file(src)
            dst_sha = _sha256_file(dst)
            if src_sha != dst_sha:
                raise BackupError("copy hash mismatch: " + rel)
            artifacts.append({
                "kind": "state", "source": rel,
                "backup": files_dir_name + "/" + rel,
                "sha256": src_sha, "bytes": os.path.getsize(dst),
            })
        db_sha = _sha256_file(tmp_db)
        artifacts.insert(0, {
            "kind": "db", "source": _source_rel(db_path, data_dir),
            "backup": os.path.basename(final_db),
            "sha256": db_sha, "bytes": os.path.getsize(tmp_db),
        })
        os.replace(tmp_db, final_db)
        try:
            shutil.copy2(os.path.abspath(__file__), restore_path)
        except Exception:  # noqa: BLE001
            restore_path = None
        manifest = {
            "schemaVersion": 1,
            "stamp": stamp,
            "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
            "dbCounts": src_counts,
            "missing_targets": missing_targets,
            "restore_script": os.path.basename(restore_path) if restore_path else None,
            "artifacts": artifacts,
        }
        tmp_manifest = manifest_path + ".tmp"
        with open(tmp_manifest, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        os.replace(tmp_manifest, manifest_path)
    except Exception as exc:  # noqa: BLE001
        _cleanup_package(final_db, files_dir, manifest_path, restore_path)
        try:
            if os.path.exists(tmp_db):
                os.remove(tmp_db)
        except OSError:
            pass
        return {"ok": False, "rc": 3, "error": str(exc)[:300]}

    if rotate and not dry_run:
        for p in sorted(glob.glob(os.path.join(backup_dir, "livingmemory_complete_*"))):
            if os.path.abspath(p) in {os.path.abspath(final_db), os.path.abspath(files_dir),
                                      os.path.abspath(manifest_path),
                                      os.path.abspath(restore_path or "")}:
                continue
            try:
                if os.path.isdir(p):
                    shutil.rmtree(p)
                else:
                    os.remove(p)
            except OSError:
                pass
        for side in (final_db + "-wal", final_db + "-shm"):
            if os.path.exists(side):
                try:
                    os.remove(side)
                except OSError:
                    pass

    return {
        "ok": True, "rc": 0, "db": final_db, "manifest": manifest_path,
        "files_dir": files_dir, "restore_script": restore_path,
        "counts": src_counts, "state_files": len(state_files),
        "missing_targets": missing_targets,
        "artifacts": artifacts, "dry_run": bool(dry_run),
    }


def restore_drill(manifest_path, *, extract=True):
    """恢复演练：校验 manifest 每个 artifact 存在且 sha256 一致；解包到临时目录。

    返回 {ok, checked, missing:[], mismatch:[], errors:[], extracted}。
    缺失文件必须使 ok=False（S-29），不静默成功。
    """
    out = {"ok": False, "checked": 0, "missing": [], "mismatch": [],
           "errors": [], "extracted": 0, "manifest": os.path.abspath(str(manifest_path))}
    if not os.path.isfile(manifest_path):
        out["errors"].append("manifest_missing")
        return out
    try:
        with open(manifest_path, encoding="utf-8") as f:
            manifest = json.load(f)
    except Exception as exc:  # noqa: BLE001
        out["errors"].append("manifest_unreadable: %s" % str(exc)[:120])
        return out
    base = os.path.dirname(os.path.abspath(manifest_path))
    for m in (manifest.get("missing_targets") or []):
        out["missing"].append("source_target:" + str(m))
    artifacts = manifest.get("artifacts") or []
    if not artifacts:
        out["errors"].append("manifest_has_no_artifacts")
    tmpdir = tempfile.mkdtemp(prefix="lysmor_restore_drill_") if extract else None
    try:
        for a in artifacts:
            rel = str(a.get("backup") or "")
            src = os.path.join(base, *rel.split("/"))
            if not os.path.isfile(src):
                out["missing"].append(rel)
                continue
            try:
                actual = _sha256_file(src)
            except OSError as exc:
                out["errors"].append("read_failed:%s:%s" % (rel, str(exc)[:80]))
                continue
            if actual != a.get("sha256"):
                out["mismatch"].append(rel)
                continue
            if a.get("kind") == "db":
                try:
                    integrity, counts = stats(src)
                except Exception as exc:  # noqa: BLE001
                    out["errors"].append("db_check_failed:%s" % str(exc)[:120])
                    continue
                if integrity != "ok":
                    out["errors"].append("db_integrity:%s" % integrity)
                    continue
                if manifest.get("dbCounts") and counts != manifest.get("dbCounts"):
                    out["errors"].append("db_counts_mismatch")
                    continue
            if tmpdir:
                dst = os.path.join(tmpdir, *rel.split("/"))
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copy2(src, dst)
                if _sha256_file(dst) != a.get("sha256"):
                    out["mismatch"].append(rel)
                    continue
                out["extracted"] += 1
            out["checked"] += 1
        out["ok"] = (not out["missing"] and not out["mismatch"] and not out["errors"]
                     and out["checked"] > 0)
        return out
    finally:
        if tmpdir:
            shutil.rmtree(tmpdir, ignore_errors=True)


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            pass
    ap = argparse.ArgumentParser(description="Lysmor 完整备份 / 恢复演练")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--db", default=DB)
    ap.add_argument("--data-dir", default=None)
    ap.add_argument("--backup-dir", default=BACKUP_DIR)
    ap.add_argument("--stamp", default=None)
    ap.add_argument("--drill", metavar="MANIFEST", default=None)
    args = ap.parse_args(argv)

    if args.drill:
        res = restore_drill(args.drill)
        print(json.dumps(res, ensure_ascii=False))
        if not res.get("ok"):
            if res.get("missing"):
                print("❌ 恢复演练失败：备份缺失 %d 项：%s" % (
                    len(res["missing"]), res["missing"][:10]))
            if res.get("mismatch"):
                print("❌ 恢复演练失败：sha256 不符 %d 项：%s" % (
                    len(res["mismatch"]), res["mismatch"][:10]))
            if res.get("errors"):
                print("❌ 恢复演练失败：%s" % res["errors"][:5])
            return 1
        print("✅ 恢复演练通过：%d 个文件校验并解包到临时目录" % res.get("checked", 0))
        return 0

    print("源库:", args.db)
    res = make_backup(args.db, args.data_dir, args.backup_dir,
                      dry_run=args.dry_run, rotate=not args.dry_run, stamp=args.stamp)
    if not res.get("ok"):
        print("备份失败:", res.get("error"))
        if res.get("counts"):
            print("源库统计:", res.get("counts"))
        if res.get("source_counts"):
            print("源库统计:", res.get("source_counts"))
            print("备份统计:", res.get("backup_counts"))
        return int(res.get("rc") or 3)
    print("源库统计:", res.get("counts"))
    print("大小:", os.path.getsize(res["db"]), "bytes")
    print("状态文件:", res.get("state_files"), "个 | manifest:", res.get("manifest"))
    if res.get("missing_targets"):
        print("⚠ 源侧缺失目标:", res.get("missing_targets"))
    print("验证通过，新备份:", res.get("db"))
    if args.dry_run:
        print("dry-run：不轮换旧备份。")
    else:
        print("\n完成。当前本地备份:")
        for p in sorted(glob.glob(os.path.join(args.backup_dir, "livingmemory_complete_*.db"))):
            print("  ", p, os.path.getsize(p), "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
