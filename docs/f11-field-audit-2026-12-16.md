# F-11 字段静态取证（2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 问题（审计 F-11）：`life_state` 有 166 个业务字段，但绝大多数没有写入者——
> 是出厂默认值，却被提示词/面板当成「实时身体信号」消费（「稳定的假细节」）。

## 1. 结论（静态扫描，可复现）

命令：`py -3 code/tools/scan_state_fields.py`

| 项 | 数 |
| --- | --- |
| DEFAULTS 里的业务字段 | **166** |
| 全仓有赋值点（写入者） | **17** |
| 全仓**无任何赋值点** | **149** |
| 在 `mood_prompt_core` 里被读取/消费 | **166**（全部） |
| 无写入者但仍被消费 | **149** |

**有写入者的 17 个**：activity, anger, asleep, blood_volume, cortisol, dopamine, dread, fear, glucose, hunger, last_update, oxytocin, serotonin, sleep_mem_at, sleep_started_at, thirst, worry。

（注：`blood_volume`/`glucose` 的写入者来自事件/机械，属于「有但可能是低频」；其余 149 个是确定没有。）

## 2. 这意味着什么

- 提示词里大量分支读这些字段（`if adenosine > …`、`if pain > …`、`if cramps > …` …）——
  因为默认值不满足阈值，这些分支**永远不会触发**：不是「她一直不疼」，而是「疼这条线压根没人拉」。
- 面板若照读默认值展示（如「痛经 0」「脱水 0」），用户看到的是**从来没变过的数字**。
- 运行时 `GET /api/field-audit` 是同一事实的另一视角：现役 `total 179 / moved 11 / frozen 167`（1 小时窗口）。

## 3. 两条路（需要拍板，我不擅自决定）

| 选项 | 含义 | 代价 | 建议适用 |
| --- | --- | --- | --- |
| **A 补生产者** | 给这些维度各补一个小 tick/事件，让「疼痛/经期/膀胱/腺苷…」真的会动 | 大：每个维度要有生理依据；没依据的等于编数字 | 只建议给**能诚实建模**的少数（如 adenosine 随睡眠压力、bladder 随喝水） |
| **B 停消费** | 在提示词/面板里把这些字段标为「未实现/历史」，不再拿常量当当下感受 | 中：要逐条改 `mood_prompt_core` 的分支与面板字段 | 建议先做：对所有**结构上没有生产者**的字段 |

## 4. 本轮已做的（不涉及拍板的那部分）

- 把「字段有假动态」的具体例子修了：`sleep_started_at` / `sleep_mem_at` 补上真生产者（F-11 实例）。
- 工具化：`code/tools/scan_state_fields.py`（可随时复跑，输出 17/149 与字段名单）。
- 运行时视角：`GET /api/field-audit`（观测窗口径，已在现役）。
