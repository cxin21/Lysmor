# 状态所有权（恢复版）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；范围：所有权矩阵/单一 writer 原则；当前实现以 ADR 0001 与代码为准

> 本文把 v0.8.9《代谢与反射弧》里的“单次 feedback / 单一 owner”原则写回仓库。
> 背景：v0.8.8 `4807f0d` 一次性同步了 8 个行为模块，之后
> `metabolism_budget` 与 `initiative_feedback` 同时存在，但没有明确单写者。

## 唯一 owner 表

| 数据/文件 | 唯一 owner | 其他模块 |
|---|---|---|
| `life_state.json` 的 energy / blood_volume / glucose / hunger / thirst | `metabolism_budget.step()`（参考模型，当前未接线） | 只读 |
| 情绪/关系 deltas（loneliness、sadness、oxytocin 等） | 正式 feedback writer（当前未在开源 runtime 接线） | 只读 |
| `proactive_pending.json` | `outcome_tracker.OutcomeTracker` | 只读 |
| `standalone_proactive.json` | `proactive_state` | 只读 |
| `mood_event_queue.jsonl` | `kernel_event_queue` | 只读 |
| `standalone_chat.db` | `standalone_webchat` | 只读 |
| `code/webchat/data/chat.db` | 运行数据，不进安装包 | 不打包 |

## 规则

```text
1. 一个 state 字段只能有一个 writer。
2. feedback 只在真实 outcome 后结算一次；没有 outcome 不补资源。
3. metabolism 管库存与 hunger/thirst 派生；feedback 不得写 hunger/thirst。
4. 没有 owner 的字段，宁可不写，也不允许“顺手回填”。
```

## 已执行的收口

```text
删除：initiative_feedback.py（第二写入者，且无 runtime 调用方）
删除：initiative_video_policy.py / initiative_phase5_arbiter.py（无引用 shadow）
删除：nonverbal_behavior.py 及其 shadow 线程（无生产路径）
保留：metabolism_budget.py 作为唯一库存参考模型
保留：outcome_tracker / proactive_state / behavior_arbiter / initiative_engine
      作为已接线路径
```

当前开源 runtime **没有**正式写 `life_state` 的 writer；因此 hunger/thirst
不会被任何模块偷偷改。将来接线时只能由 `metabolism_budget` 写库存字段。
