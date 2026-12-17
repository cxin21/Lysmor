# -*- coding: utf-8 -*-
"""召回评测执行器：只读真实 memory_recall.HybridMemoryProvider / SqliteMemoryProvider。

用法: py -3 tests/recall_eval.py <job.json> <out.json>
job.json: {lifekernel_dir, db, modes:[hybrid|fts], queries:[{id,q,type,expect:[doc_id]}]}
"""
import json
import sys
import traceback


def main():
    job_path, out_path = sys.argv[1], sys.argv[2]
    with open(job_path, encoding='utf-8') as f:
        job = json.load(f)
    sys.path.insert(0, job['lifekernel_dir'])
    from memory_recall import HybridMemoryProvider, SqliteMemoryProvider

    out = {'db': job['db'], 'docCount': job.get('docCount'), 'providers': {}}

    # chain 模式：走生产链 standalone_webchat._recall（词法 + LLM 改写关键词补召回）
    if 'chain' in (job.get('modes') or []):
        try:
            import standalone_webchat as W
            W.MEMDB = job['db']
            rows = []
            for q in job['queries']:
                row = {'id': q['id'], 'q': q['q'], 'type': q['type'],
                       'expect': q.get('expect') or [], 'source': q.get('source')}
                try:
                    texts = W._recall(q['q'], 5)
                    row['gotTexts'] = [str(t)[:400] for t in texts]
                    row['got'] = [{'id': '', 'text': str(t)[:400]} for t in texts]
                except Exception as exc:
                    row['got'] = []
                    row['gotTexts'] = []
                    row['error'] = repr(exc)
                rows.append(row)
            out['providers']['chain'] = rows
        except Exception as exc:
            out['providers']['chain'] = {'fatal': repr(exc)}

    for mode in [m for m in (job.get('modes') or ['hybrid']) if m != 'chain']:
        try:
            if mode == 'hybrid':
                prov = HybridMemoryProvider(job['db'])
            else:
                prov = SqliteMemoryProvider(job['db'])
        except Exception as exc:
            out['providers'][mode] = {'fatal': repr(exc)}
            continue
        rows = []
        for q in job['queries']:
            row = {'id': q['id'], 'q': q['q'], 'type': q['type'],
                   'expect': q.get('expect') or [], 'source': q.get('source')}
            try:
                if mode == 'hybrid':
                    refs = prov.recall(q['q'], limit=5)
                else:
                    refs = prov.recall(q['q'], limit=5, mode=mode)
                row['got'] = [{'id': r.memory_id, 'score': r.score,
                               'text': (r.text or '')[:200]} for r in refs]
            except Exception as exc:
                row['got'] = []
                row['error'] = repr(exc)
            rows.append(row)
        try:
            prov.close()
        except Exception:
            pass
        out['providers'][mode] = rows
    with open(out_path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print('OK', out_path)


if __name__ == '__main__':
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(1)