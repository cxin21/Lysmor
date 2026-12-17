# -*- coding: utf-8 -*-
"""F-11 静态取证：life_state 的字段里，哪些**全仓没有任何赋值点**。

为什么要有这个：审计说「170 个字段里 160 个没有写入者、却被提示词当实时身体信号消费」。
「观测窗（field-audit）」只能看到「这段时间没变」；静态扫描能说「代码里没有写它的地方」。
两者互补：field-audit 看运行时，本工具看代码。

用法：`py -3 code/tools/scan_state_fields.py`（只读；打印摘要，不写仓库文件）。
"""
from __future__ import annotations
"""F-11 静态取证：life_state 的字段里，哪些**全仓没有任何赋值点**。

比「等观测窗」更硬：观测窗只能看到「这段时间没变」，静态扫描能说「代码里没有写它的地方」。
只读，不改任何文件（报告写到 docs/ 由调用方决定）。
"""
import io
import json
import os
import re
import sys

ROOT = os.getcwd()
sys.path.insert(0, os.path.join(ROOT, 'runtime', 'fish_runtime', 'lifekernel'))
sys.path.insert(0, os.path.join(ROOT, 'runtime', 'fish_runtime'))
os.environ.setdefault('FISH_ROOT', os.path.join(ROOT, 'runtime', 'fish_runtime'))
import mood_prompt_core as mpc

defaults = dict(getattr(mpc, 'DEFAULTS', {}) or {})
keys = [k for k in defaults if not k.startswith('__')]

scan_dirs = ['runtime/fish_runtime', 'code', 'dsh-plugin/lysmor-companion/src']
files = []
for d in scan_dirs:
    for base, _dirs, names in os.walk(os.path.join(ROOT, d)):
        if any(x in base for x in ('.bak', '__pycache__', 'node_modules', '.tmp')):
            continue
        for n in names:
            if n.endswith(('.py', '.js')):
                files.append(os.path.join(base, n))

# 赋值模式：["key"] = / ['key'] = / ["key"]+= / "key": value 出现在 update({...}) 里也认
assign_res = {}
for k in keys:
    kq = re.escape(k)
    assign_res[k] = [
        re.compile(r'\[\s*["\']' + kq + r'["\']\s*\]\s*[-+*/]?='),
        re.compile(r'["\']' + kq + r'["\']\s*:\s*'),   # 字典构造/update 里出现
    ]

writers = {k: [] for k in keys}
for f in files:
    try:
        src = io.open(f, encoding='utf-8', errors='ignore').read()
    except OSError:
        continue
    rel = os.path.relpath(f, ROOT).replace(os.sep, '/')
    if rel.endswith('mood_prompt_core.py'):
        continue   # schema 本体不算生产者
    for k in keys:
        if assign_res[k][0].search(src):
            writers[k].append(rel + ' [assign]')
        elif assign_res[k][1].search(src) and 'persist' in src:
            writers[k].append(rel + ' [dict]')

no_writer = sorted([k for k in keys if not writers[k]])
with_writer = sorted([k for k in keys if writers[k]])

# 提示词里被消费（读）的字段
try:
    core_src = io.open(os.path.join(ROOT, 'runtime/fish_runtime/lifekernel/mood_prompt_core.py'),
                       encoding='utf-8', errors='ignore').read()
except OSError:
    core_src = ''
consumed = sorted([k for k in keys if ("'" + k + "'") in core_src or ('"' + k + '"') in core_src])

report = {
    'total_fields': len(keys),
    'with_writer': len(with_writer),
    'no_writer': len(no_writer),
    'consumed_in_prompt': len(consumed),
    'no_writer_but_consumed': sorted([k for k in no_writer if k in consumed]),
    'no_writer_list': no_writer,
    'with_writer_list': with_writer,
}
print('total', report['total_fields'], 'with_writer', report['with_writer'],
      'no_writer', report['no_writer'], 'consumed', report['consumed_in_prompt'],
      'consumed_but_frozen', len(report['no_writer_but_consumed']))
print('no_writer 前 12:', ', '.join(no_writer[:12]))
if '--json' in sys.argv:
    print(json.dumps(report, ensure_ascii=False, indent=1))
print('with_writer:', ', '.join(with_writer))


def emit_producers_module(path: str) -> None:
    """把静态扫描结果落成 lifekernel/state_producers.py（F-11 的单一事实源）。"""
    lines = [
        '# -*- coding: utf-8 -*-',
        '"""字段生产者登记（F-11）——本文件由 code/tools/scan_state_fields.py 生成，不要手改。',
        '',
        '用法：python code/tools/scan_state_fields.py --emit-producers runtime/fish_runtime/lifekernel/state_producers.py',
        '',
        '口径：NO_PRODUCER = 全仓没有任何赋值点的业务字段（出厂常量，不是实时信号）。',
        'PRODUCERS    = 有写入者的业务字段。',
        '"""',
        '',
        'NO_PRODUCER = frozenset({',
    ]
    for k in report['no_writer_list']:
        lines.append('    %r,' % k)
    lines += ['})', '', 'PRODUCERS = frozenset({']
    for k in report['with_writer_list']:
        lines.append('    %r,' % k)
    lines += ['})', '', 'TOTAL = %d' % report['total_fields'], '']
    with io.open(path, 'w', encoding='utf-8', newline='\n') as f:
        f.write('\n'.join(lines))
    print('wrote', path, 'no_producer', len(report['no_writer_list']))


if '--emit-producers' in sys.argv:
    _idx = sys.argv.index('--emit-producers')
    if _idx + 1 >= len(sys.argv):
        print('用法：--emit-producers <输出路径>')
        sys.exit(2)
    emit_producers_module(sys.argv[_idx + 1])
