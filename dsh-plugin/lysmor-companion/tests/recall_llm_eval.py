# -*- coding: utf-8 -*-
"""召回正确率探针（真实链路）：直接调 standalone_webchat._recall()，含 LLM 改写回退。

判据（与 captain 口径一致）：话题级「可接受子串集合」命中，不用单条子串——
15 条真实记忆里同一话题同时有「我：…」与「她：…」两行，只接受其中一行会把
「召回到同话题的另一行」误判成漏检。

对照组：同一次运行里，对同一批查询再跑一遍纯词法
(chat_context.recall_memories_scored)，用于给出「LLM 改写回退带来多少增益」。

语料：data/livingmemory/livingmemory.db 的 15 条真实聊天（不复制、不改写、不造数据）。
查询集：6 话题 × 18 变体 = 108 条，全部写在本文件 TOPICS 里，可直接复现。

用法：py -3 tests/recall_llm_eval.py [--json out.json] [--limit 5]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)
REPO = os.path.dirname(os.path.dirname(PLUGIN))
FISH_ROOT = os.path.join(REPO, "runtime", "fish_runtime")
DATA_ROOT = os.path.join(REPO, "data")
os.environ.setdefault("FISH_ROOT", FISH_ROOT)
os.environ.setdefault("LYSMOR_DATA_DIR", DATA_ROOT)
sys.path.insert(0, os.path.join(FISH_ROOT, "lifekernel"))

import standalone_webchat as W  # noqa: E402
import chat_context as CTX  # noqa: E402

MEMDB = W.MEMDB

# 话题 -> (可接受子串集合, 该话题的真实记忆原文，仅用于报告展示)
TOPICS = {
    "greet": {
        "accept": ["在吗", "在呢", "在的", "你在", "怎么突然问"],
        "source": ["我：在吗", "她：在呢\n怎么突然问\n想我啦 (*/ω＼*)"],
    },
    "tired": {
        "accept": ["累", "力气", "疲惫", "沙发"],
        "source": ["我：今天有点累", "她：听你说了两遍累，是真的没什么力气了吧\n要不别纠结吃什么了，来我这儿，我给你弄点热的"],
    },
    "dinner": {
        "accept": ["晚饭", "吃", "热的"],
        "source": ["我：晚饭吃点什么好呢", "她：在的在的\n累了就先把身子往沙发上一丢\n晚饭…想吃热的还是随便扒两口"],
    },
    "interview": {
        "accept": ["面试", "没过", "难受"],
        "source": ["我：我今天面试没过，有点难受", "她：没过啊…难受是应该的，别急着消化\n不是你的问题，这次就是不合适"],
    },
    "lag": {
        "accept": ["愣了一下", "卡", "缓过来", "不知道先说什么"],
        "source": ["我：刚才是不是有点卡住了", "她：嗯…刚才愣了一下，不是卡\n看到你说难受，我有点不知道先说什么\n现在缓过来了，你说吧"],
    },
    "mood": {
        "accept": ["一句话", "心情", "想笑"],
        "source": ["我：用一句话说说你现在的心情", "她：就一句话：你难受的时候，我一点想笑的心思都没有"],
    },
}

# 每话题 18 条变体：原句/另一行/短词/问句/同义改写/长句/英文/中英混排/口语/转述/时间/情绪/反问/省略/名词/近义/长段/总结
VARIANTS = {
    "greet": [
        "我：在吗",
        "她：在呢 怎么突然问 想我啦",
        "在吗",
        "你在不在啊",
        "我喊你你听得见吗",
        "我刚才问你在不在你怎么不回我，是不是又跑去阳台了",
        "are you there",
        "在吗 are you there",
        "在嘛在嘛",
        "她说过她在的，随时都能找到",
        "昨天晚上十点我问她在不在",
        "我有点想找人说说话",
        "人呢",
        "哈喽",
        "在",
        "你在这儿吗",
        "我发了消息一直没动静，想知道她是不是在",
        "一句话：她一直都在",
    ],
    "tired": [
        "我：今天有点累",
        "她：听你说了两遍累，是真的没什么力气了吧",
        "累",
        "我今天好累啊",
        "我整个人都没什么力气",
        "下班回来往沙发上一坐就不想动了，一点精神都提不起来",
        "i feel exhausted today",
        "今天好累 exhausted",
        "我累了",
        "她说累了就把身子丢沙发上",
        "下午三点多的时候我特别累",
        "身上沉，不想动",
        "乏",
        "有点撑不住了",
        "疲惫",
        "我没什么精神",
        "连续加了两天班，回家连饭都不想吃，只想躺着缓一缓",
        "总结：她听我说累",
    ],
    "dinner": [
        "我：晚饭吃点什么好呢",
        "她：晚饭…想吃热的还是随便扒两口",
        "晚饭",
        "晚上吃啥",
        "待会儿吃什么好",
        "今天下班晚，回家路上一直在想晚饭是煮面还是热点剩菜",
        "dinner what to eat",
        "晚饭 dinner 吃啥",
        "吃点啥呢",
        "她说想吃热的就给我弄点热的",
        "六点半了该想晚饭了",
        "我饿了",
        "吃饭",
        "肚子饿",
        "晚饭吃啥好",
        "晚上那顿还没着落",
        "冰箱里没什么菜，想着随便煮点面又觉得没意思，想问她想吃什么",
        "一句话：晚饭吃什么",
    ],
    "interview": [
        "我：我今天面试没过，有点难受",
        "她：没过啊…难受是应该的",
        "面试",
        "面试怎么样了",
        "今天面试挂了",
        "上午去面了一家公司，聊到最后还是没过，回来路上心里堵得慌",
        "interview failed today",
        "面试 interview 没过",
        "面完没戏了",
        "她说没过不是我的问题",
        "今天下午面试完心情很差",
        "我有点难受",
        "没通过",
        "面试结果",
        "凉了",
        "这次面试没过",
        "投了两个月简历，好不容易进了终面，结果还是被刷下来，觉得自己挺没用的",
        "总结：面试没过她安慰我",
    ],
    "lag": [
        "我：刚才是不是有点卡住了",
        "她：嗯…刚才愣了一下，不是卡",
        "卡",
        "你刚才怎么没反应",
        "刚才是不是卡了一下",
        "发完消息等了好一会儿她才回，我以为是网络卡住了，结果是她在想怎么开口",
        "you froze just now",
        "刚才卡住了 lag",
        "你愣神了",
        "她说她愣了一下不是卡",
        "几分钟前那次回复特别慢",
        "怎么突然不说话",
        "没反应",
        "延迟",
        "卡了一下",
        "刚才那下像是愣住了",
        "消息发出去半天没有回音，我盯着屏幕看，怀疑是不是她那边出了状况",
        "总结：她愣了一下不是卡",
    ],
    "mood": [
        "我：用一句话说说你现在的心情",
        "她：就一句话：你难受的时候，我一点想笑的心思都没有",
        "心情",
        "你现在心情怎么样",
        "你开心吗",
        "我想知道她此刻到底是什么感觉，让她别绕圈子，一句话讲清楚",
        "how do you feel right now",
        "你现在的心情 mood",
        "你现在啥感觉",
        "她说我难受的时候她笑不出来",
        "刚才问了她心情",
        "你难过吗",
        "情绪",
        "感觉如何",
        "什么心情",
        "用一句话说心情",
        "我问她如果只用一句话形容现在的心情会怎么说，她答得让我有点意外",
        "总结：一句话说心情",
    ],
}


def judge(texts, accept):
    for t in texts:
        for a in accept:
            if a and a in t:
                return a
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=5)
    ap.add_argument("--json", default=os.path.join(HERE, "evidence", "recall", "recall-llm-results.json"))
    args = ap.parse_args()

    if not os.path.exists(MEMDB):
        raise SystemExit("记忆库不存在：%s" % MEMDB)

    rows = []
    kw_ok = 0
    kw_fail = []
    started = time.time()

    for topic, conf in TOPICS.items():
        accept = conf["accept"]
        for idx, q in enumerate(VARIANTS[topic]):
            # 真实链路：_recall 内含词法 + (低分时) LLM 改写回退
            got = W._recall(q, limit=args.limit)
            hit = judge(got, accept)
            # 对照：纯词法
            scored = CTX.recall_memories_scored(MEMDB, q, args.limit)
            lex_texts = [t for t, _ in scored]
            lex_hit = judge(lex_texts, accept)
            best = max([s for _, s in scored], default=0.0)

            used_kw = []
            if best < W._RECALL_MIN_SCORE:
                used_kw = W._llm_keywords(q)
                if used_kw:
                    kw_ok += 1
                else:
                    kw_fail.append(q)

            rows.append({
                "topic": topic,
                "variant": idx,
                "q": q,
                "limit": args.limit,
                "hybridHit": bool(hit),
                "hybridMatch": hit,
                "got": [t[:120] for t in got],
                "lexicalHit": bool(lex_hit),
                "lexicalBest": round(best, 6),
                "rewriteWords": used_kw,
            })

    def rate(key):
        ok = sum(1 for r in rows if r[key])
        return ok, len(rows), round(ok / max(1, len(rows)), 6)

    h_ok, h_n, h_rate = rate("hybridHit")
    l_ok, l_n, l_rate = rate("lexicalHit")
    per_topic = {}
    for r in rows:
        d = per_topic.setdefault(r["topic"], {"n": 0, "hybrid": 0, "lexical": 0})
        d["n"] += 1
        d["hybrid"] += 1 if r["hybridHit"] else 0
        d["lexical"] += 1 if r["lexicalHit"] else 0

    failures = [r for r in rows if not r["hybridHit"]]
    result = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "method": "_recall() 真实链路（HybridMemoryProvider + LLM 改写回退）；判据=话题可接受子串集合，top-%d" % args.limit,
        "memoryDb": MEMDB,
        "elapsedSec": round(time.time() - started, 1),
        "queries": len(rows),
        "hybrid": {"hits": h_ok, "total": h_n, "rate": h_rate},
        "lexicalOnly": {"hits": l_ok, "total": l_n, "rate": l_rate},
        "rewrite": {"triggered": kw_ok + len(kw_fail), "returnedWords": kw_ok,
                    "empty": len(kw_fail), "emptySamples": kw_fail[:10]},
        "perTopic": per_topic,
        "failures": failures,
        "rows": rows,
    }
    os.makedirs(os.path.dirname(args.json), exist_ok=True)
    with open(args.json, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)

    print("== recall (real _recall, topic-set judge) ==")
    print("  memoryDb=%s queries=%d elapsed=%.1fs" % (MEMDB, len(rows), result["elapsedSec"]))
    print("  hybrid(含LLM改写)  top-%d 命中 %d/%d = %.2f%%" % (args.limit, h_ok, h_n, h_rate * 100))
    print("  lexical-only 对照  top-%d 命中 %d/%d = %.2f%%" % (args.limit, l_ok, l_n, l_rate * 100))
    print("  LLM 改写：触发 %d 次，返回词 %d 次，空 %d 次" % (
        kw_ok + len(kw_fail), kw_ok, len(kw_fail)))
    for t, d in per_topic.items():
        print("    %-10s hybrid %2d/%2d   lexical %2d/%2d" % (t, d["hybrid"], d["n"], d["lexical"], d["n"]))
    if failures:
        print("  -- 失败样本 --")
        for r in failures:
            print("    [%s v%02d] %s" % (r["topic"], r["variant"], r["q"]))
            print("        got=%s" % json.dumps([x[:60] for x in r["got"]], ensure_ascii=False))
    print("JSON -> " + args.json)
    return 0


if __name__ == "__main__":
    sys.exit(main())
