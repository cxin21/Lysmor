# -*- coding: utf-8 -*-
"""融合策略实测探针 v2（只读，不修改任何源码）。

背景：contract 档 218 查询上，chain（生产链 W._recall 的现有融合）213/218=97.71%，
provider 直调（原句单路）210/218=96.33%，两组失败集合几乎不相交 —— 说明「改写词召回」
确实补到了原句漏掉的查询，而现有按分数合并又会把原句已经命中的结果挤出 top-5。

本探针在同一批查询、同一份语料（scratch 副本）上量 5 种候选融合策略，给 implementer
一个可直接实现的方案与预期数字（不改源码、不写生产库）：

- P0  raw    : 原句单路 provider top-5
- P1  chain  : 现有策略（原句 + 改写词，改写词按 s*0.5 合并后按分数取前 5）
- P2  pin2   : 原句前 2 条固定，其余按 chain 分数顺序补位
- P3  pin1   : 原句前 1 条固定，其余按 chain 分数顺序补位
- P4  boost  : chain 分数 + 原句命中的文档加权 +0.2（不固定槽位）

判定：expect 文档 id 出现在最终 top-5 即命中（与 measure-recall.mjs 的 gradeChain 同口径）。

用法: PYTHONIOENCODING=utf-8 py -3 tests/recall_fusion_probe.py
输出: tests/evidence/recall/fusion-probe.json
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(PLUGIN))
LK = os.path.join(REPO, 'runtime', 'fish_runtime', 'lifekernel')
DB = os.path.join(HERE, 'evidence', 'recall', 'scratch-livingmemory.db')
QUERIES = os.path.join(HERE, 'evidence', 'recall', 'queries-contract.json')
OUT = os.path.join(HERE, 'evidence', 'recall', 'fusion-probe.json')
LIMIT = 5


def ids_of(refs):
    out = []
    for r in refs:
        mid = str(r.memory_id)
        out.append(mid.split(':', 1)[1] if ':' in mid else mid)
    return out


def main():
    sys.path.insert(0, LK)
    from memory_recall import HybridMemoryProvider
    import standalone_webchat as W
    W.MEMDB = DB

    with open(QUERIES, encoding='utf-8') as f:
        queries = json.load(f)['queries']

    prov = HybridMemoryProvider(DB)
    rows = []
    for q in queries:
        expect = set(q.get('expect') or [])
        raw_refs = prov.recall(q['q'], limit=LIMIT)
        raw_ids = ids_of(raw_refs)
        raw_scores = {}
        for r in raw_refs:
            d = str(r.memory_id).split(':', 1)[1]
            raw_scores[d] = max(raw_scores.get(d, 0.0), float(r.score))

        merged = dict(raw_scores)
        keywords = []
        kw_best = max(raw_scores.values(), default=0.0)
        if kw_best < 0.4:
            try:
                keywords = W._llm_keywords(q['q'])
            except Exception:
                keywords = []
            for kw in keywords:
                for r in prov.recall(kw, limit=LIMIT):
                    d = str(r.memory_id).split(':', 1)[1]
                    merged[d] = max(merged.get(d, 0.0), float(r.score) * 0.5)
        chain_ids = [d for d, _ in sorted(merged.items(), key=lambda kv: -kv[1])][:LIMIT]

        def pin(k):
            out = list(raw_ids[:k])
            for d in chain_ids:
                if len(out) >= LIMIT:
                    break
                if d not in out:
                    out.append(d)
            return out[:LIMIT]

        boost = dict(merged)
        for d in raw_ids[:3]:
            boost[d] = min(1.0, boost.get(d, 0.0) + 0.2)
        boost_ids = [d for d, _ in sorted(boost.items(), key=lambda kv: -kv[1])][:LIMIT]

        rows.append({
            'id': q['id'], 'q': q['q'], 'type': q['type'], 'rule': q.get('rule'),
            'expect': sorted(expect), 'rawTop5': raw_ids, 'chainTop5': chain_ids,
            'keywords': keywords,
            'p_raw': raw_ids, 'p_chain': chain_ids, 'p_pin2': pin(2),
            'p_pin1': pin(1), 'p_boost': boost_ids,
        })

    keys = ['p_raw', 'p_chain', 'p_pin2', 'p_pin1', 'p_boost']
    summary = {}
    for k in keys:
        hit = sum(1 for r in rows if set(r['expect']) & set(r[k]))
        summary[k] = {'hits': hit, 'n': len(rows),
                      'rate': round(100.0 * hit / max(1, len(rows)), 2)}
    per = {}
    for r in rows:
        t = per.setdefault(r['type'], {'n': 0})
        t['n'] += 1
        for k in keys:
            t.setdefault(k, 0)
            if set(r['expect']) & set(r[k]):
                t[k] += 1

    best = max(keys, key=lambda k: summary[k]['hits'])
    result = {
        'db': DB, 'count': len(rows), 'limit': LIMIT,
        'summary': summary, 'perType': per, 'bestPolicy': best,
        'failures': {k: [{'id': r['id'], 'q': r['q'], 'type': r['type'],
                          'expect': r['expect'], 'got': r[k]}
                         for r in rows if not (set(r['expect']) & set(r[k]))]
                     for k in keys},
        'rows': rows,
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=1)

    print('queries=%d limit=%d db=%s' % (len(rows), LIMIT, os.path.basename(DB)))
    for k in keys:
        s = summary[k]
        print('  %-8s %3d/%3d = %6.2f%%' % (k, s['hits'], s['n'], s['rate']))
    for t in ('long', 'short', 'english', 'paraphrase'):
        v = per.get(t, {})
        print('  - %-11s n=%3d ' % (t, v.get('n', 0)) +
              '  '.join('%s %3d' % (k, v.get(k, 0)) for k in keys))
    for k in keys:
        print('failures %s: %d -> %s' % (
            k, len(result['failures'][k]),
            [f['id'] for f in result['failures'][k]]))
    prov.close()


if __name__ == '__main__':
    main()
