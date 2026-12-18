# -*- coding: utf-8 -*-
"""常驻周期维护步骤：把真实记忆/对话增量抽取为社交提案。

由 persona_daily.py（standalone_webchat 的 nightly 维护链实际执行）调用。
打印简洁 JSON 摘要；正常或部分来源失败返回 0，只有入口异常/致命失败返回 1，
避免周期维护因模型缺省/上游故障每 10 分钟反复重试。
"""
from __future__ import annotations

import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
LIFEKERNEL = os.path.join(ROOT, 'runtime', 'fish_runtime', 'lifekernel')
if LIFEKERNEL not in sys.path:
    sys.path.insert(0, LIFEKERNEL)

from social.ingest import run_social_ingest  # noqa: E402


def main(argv=None):
    try:
        result = run_social_ingest()
    except Exception as exc:  # noqa: BLE001 - fatal entrypoint failure
        print(json.dumps({'ok': False,
                          'error': '%s: %s' % (type(exc).__name__, exc)},
                         ensure_ascii=False))
        return 1
    if not isinstance(result, dict):
        print(json.dumps({'ok': False, 'error': 'invalid ingest result'},
                         ensure_ascii=False))
        return 1
    # Concise summary: the ingest result already contains counts/short ids only.
    summary = {
        'ok': bool(result.get('ok', False)),
        'data_root': result.get('data_root'),
        'dry_run': bool(result.get('dry_run', False)),
        'collected': result.get('collected'),
        'created': result.get('created'),
        'duplicates': result.get('duplicates'),
        'skipped': result.get('skipped'),
        'errors': result.get('errors'),
        'sources': result.get('sources'),
        'state_path': result.get('state_path'),
        'error_details': result.get('error_details'),
    }
    print(json.dumps(summary, ensure_ascii=False, sort_keys=True))
    if result.get('fatal') is True:
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())

