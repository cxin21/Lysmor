# -*- coding: utf-8 -*-
"""静态守卫：除 memory_writer.py 外，生产 Python 不得裸写 documents。

M3 加固：AST 扫描可执行字符串（忽略注释与 docstring），覆盖大小写、OR REPLACE、
schema 限定/引号/方括号标识符、多行、字符串拼接/常量传播/f-string/%/format。
"""
from __future__ import annotations

import ast
import io
import re
import tempfile
import tokenize
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SKIP_DIRS = {
    ".git", "tests", "tests_py", "docs", "dsh-plugin", "__pycache__",
    ".harness", ".out", ".codegraph", ".agent-teams", ".tmp-m42", "node_modules",
}
_IDENT = r'''(?:"[A-Za-z_]\w*"|\[[A-Za-z_]\w*\]|`[A-Za-z_]\w*`|'[A-Za-z_]\w*'|[A-Za-z_]\w*)'''
_TABLE = r'''(?:"documents"|\[documents\]|`documents`|'documents'|documents\b)'''
RAW_RX = re.compile(
    r"\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+"
    r"(?:(?:" + _IDENT + r")\s*\.\s*)*" + _TABLE,
    re.IGNORECASE,
)


def _match_sql(text):
    if not isinstance(text, str) or not text:
        return None
    t = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    t = re.sub(r"--[^\n]*", " ", t)
    t = re.sub(r"\s+", " ", t)
    m = RAW_RX.search(t)
    return m.group(0) if m else None


def _docstring_ids(tree):
    ids = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", None) or []
            if body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant) \
                    and isinstance(body[0].value.value, str):
                ids.add(id(body[0].value))
    return ids


def _eval_str(node, env):
    if isinstance(node, ast.Constant):
        return node.value if isinstance(node.value, str) else None
    if isinstance(node, ast.Name):
        return env.get(node.id) if isinstance(env.get(node.id), str) else None
    if isinstance(node, ast.JoinedStr):
        parts = []
        for v in node.values:
            if isinstance(v, ast.Constant) and isinstance(v.value, str):
                parts.append(v.value)
            elif isinstance(v, ast.FormattedValue):
                got = _eval_str(v.value, env)
                parts.append(got if got is not None else " ? ")
        return "".join(parts)
    if isinstance(node, ast.BinOp):
        if isinstance(node.op, ast.Add):
            left = _eval_str(node.left, env)
            right = _eval_str(node.right, env)
            if left is None or right is None:
                return None
            return left + right
        if isinstance(node.op, ast.Mod):
            left = _eval_str(node.left, env)
            if left is None:
                return None
            if isinstance(node.right, ast.Tuple):
                vals = [_eval_str(x, env) for x in node.right.elts]
            else:
                vals = [_eval_str(node.right, env)]
            if any(x is None for x in vals):
                return left
            try:
                return left % tuple(vals) if len(vals) != 1 else left % vals[0]
            except (TypeError, ValueError):
                return left
        return None
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
            and node.func.attr == "format":
        base = _eval_str(node.func.value, env)
        if base is None:
            return None
        args = [_eval_str(a, env) for a in node.args]
        kwargs = {kw.arg: _eval_str(kw.value, env) for kw in node.keywords if kw.arg}
        if any(a is None for a in args) or any(v is None for v in kwargs.values()):
            return base
        try:
            return base.format(*args, **kwargs)
        except (IndexError, KeyError, ValueError):
            return base
    return None


def _collect_env(tree):
    env = {}
    for _ in range(4):
        changed = False
        for node in ast.walk(tree):
            targets = []
            value = None
            if isinstance(node, ast.Assign):
                targets = node.targets
                value = node.value
            elif isinstance(node, ast.AnnAssign) and node.value is not None:
                targets = [node.target]
                value = node.value
            elif isinstance(node, ast.NamedExpr):
                targets = [node.target]
                value = node.value
            if value is None:
                continue
            got = _eval_str(value, env)
            if not isinstance(got, str):
                continue
            for tgt in targets:
                if isinstance(tgt, ast.Name) and env.get(tgt.id) != got:
                    env[tgt.id] = got
                    changed = True
        if not changed:
            break
    return env


def _is_str_root(node):
    if isinstance(node, ast.Constant):
        return isinstance(node.value, str)
    if isinstance(node, ast.JoinedStr):
        return True
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Mod)):
        return True
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) \
            and node.func.attr == "format":
        return True
    return False


def _scan_source(path, text):
    hits = []
    try:
        tree = ast.parse(text, filename=str(path))
    except SyntaxError:
        # 回退：只扫字符串 token（正常生产文件不会走到这里）。
        try:
            for tok in tokenize.generate_tokens(io.StringIO(text).readline):
                if tok.type == tokenize.STRING:
                    m = _match_sql(tok.string)
                    if m:
                        hits.append((str(path), tok.start[0], m))
        except tokenize.TokenError:
            pass
        return hits
    doc_ids = _docstring_ids(tree)
    env = _collect_env(tree)
    seen = set()

    def walk(node):
        if not isinstance(node, ast.AST):
            return
        if isinstance(node, ast.Constant) and id(node) in doc_ids:
            return
        if _is_str_root(node):
            val = _eval_str(node, env)
            m = _match_sql(val)
            if m:
                key = (node.lineno, m)
                if key not in seen:
                    seen.add(key)
                    hits.append((str(path), node.lineno, m))
            return
        for child in ast.iter_child_nodes(node):
            walk(child)

    walk(tree)
    return hits


def scan(paths):
    hits = []
    for p in paths:
        try:
            text = Path(p).read_text(encoding="utf-8")
        except Exception:
            continue
        hits.extend(_scan_source(p, text))
    return hits


def production_py_files(root=ROOT):
    out = []
    for p in root.rglob("*.py"):
        parts = set(p.parts)
        if parts & SKIP_DIRS:
            continue
        if any(part.startswith("fish_runtime.bak") or part.startswith(".tmp") for part in p.parts):
            continue
        rel = p.relative_to(root).as_posix()
        if rel == "runtime/fish_runtime/lifekernel/memory_writer.py":
            continue
        out.append(p)
    return out


class StaticGuardTests(unittest.TestCase):
    def test_no_raw_document_writes_outside_memory_writer(self):
        hits = scan(production_py_files())
        msg = "\n".join("%s:%s: %s" % h for h in hits)
        self.assertEqual(hits, [], "发现绕过 memory_writer.py 的裸写：\n" + msg)

    def test_negative_control_guard_catches_raw_insert_and_update(self):
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "bad.py"
            f.write_text('con.execute("INSERT INTO documents(doc_id,text) VALUES(?,?)")\n'
                         'con.execute("UPDATE documents SET metadata=? WHERE id=?")\n',
                         encoding="utf-8")
            hits = scan([f])
            self.assertEqual(len(hits), 2)
            self.assertEqual([h[1] for h in hits], [1, 2])

    def test_memory_writer_is_the_only_place_with_raw_sql(self):
        p = ROOT / "runtime" / "fish_runtime" / "lifekernel" / "memory_writer.py"
        text = p.read_text(encoding="utf-8")
        self.assertTrue(RAW_RX.search(text))
        self.assertNotIn(str(p), [str(x) for x in production_py_files()])

    def test_m3_guard_catches_sql_variants(self):
        samples = [
            'con.execute("UPDATE OR REPLACE documents SET text=?")\n',
            'con.execute("UPDATE main.documents SET text=?")\n',
            "con.execute('INSERT INTO \"documents\"(doc_id) VALUES (?)')\n",
            'con.execute("UPDATE [documents] SET text=?")\n',
            'con.execute("DELETE FROM documents WHERE id=?")\n',
            'con.execute("REPLACE INTO documents(id, text) VALUES (?,?)")\n',
            'con.execute("INSERT OR REPLACE INTO main.[documents](id) VALUES (?)")\n',
            'con.execute("""insert\n  into\n  main."documents"(doc_id) values (?)""")\n',
            'sql = "INSERT " + "INTO documents(doc_id) VALUES (?)"\ncon.execute(sql)\n',
            'table = "documents"\ncon.execute("UPDATE " + table + " SET text=?")\n',
            'con.execute("DELETE FROM " + "main." + "documents")\n',
        ]
        with tempfile.TemporaryDirectory() as d:
            for i, src in enumerate(samples):
                f = Path(d) / ("bad_%d.py" % i)
                f.write_text(src, encoding="utf-8")
                hits = scan([f])
                self.assertTrue(hits, "变体必须被抓到: " + src)

    def test_m3_guard_ignores_comments_and_docstrings(self):
        src = (
            '"""模块说明：不要在这里写 UPDATE documents SET x=1 或 INSERT INTO documents。"""\n'
            'def f():\n'
            '    """函数说明：DELETE FROM documents 是禁止的；REPLACE INTO documents 也是。"""\n'
            '    # UPDATE documents SET text=? 这一行是注释\n'
            '    return "SELECT text FROM documents WHERE id=?"\n'
        )
        with tempfile.TemporaryDirectory() as d:
            f = Path(d) / "ok.py"
            f.write_text(src, encoding="utf-8")
            self.assertEqual(scan([f]), [], "注释/文档字符串/只读 SELECT 不应误报")


if __name__ == "__main__":
    unittest.main()
