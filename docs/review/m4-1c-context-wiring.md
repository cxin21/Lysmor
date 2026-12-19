# M4-1c W 线上下文装配第二轮返工 —— 架构复审报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`src/index.js`（5028 行）、`src/context/budget.js`（493 行）、`src/context/assembler.js`（739 行）、`tests/context-wiring.test.mjs`（21 例）、`tests/context-assembler.test.mjs`（48 例）、`lib/`（已重建）。
- 审查时间：2026-12-17（Asia/Shanghai）；Node v22.23.4。
- 被测源快照（SHA-256）：
  - `src/index.js` = `29044e9ac760ff52751b4319ef172c53e611d5a9efdb44f3b682661927ec5de8`
  - `src/context/budget.js` = `66bee5a5b0cd8f610103f8afbd55f9fb0bab9f1bc180df4b4f5a3a3583b6736d`
  - `src/context/assembler.js` = `922ab4e02bc7945d0abeb11f342902cc2c24d69847ad1adb019a868e3490f4de`
  - `src/resilience.js` = `ef7a4feaf3fdf531332785b14384268c48ccd7f870bc2eed4e581c9a07cbd670`
  - `src/client.js` = `a7f6fff77e955a2f33ac1d777a48067e520efd92017fbf4a6f61477c753686eb`
  - `tests/context-wiring.test.mjs` = `314e24064d7b78ec4d575ec5a91496cc4c50c5265272c5ced8105409614a8426`
  - `tests/context-assembler.test.mjs` = `799fbdf226545d09b63a4dca47d8a05080a488a67f630356631b4fb5d28ddc04`
- 结论：**pass**。H-3、H-4、M-6、M-7、N-1、L-6 全部关闭；3 组变异负控全部命中预期红用例并逐字节恢复；未发现新的 high/medium 阻塞项。

---

## 1. 测试执行记录

工作目录：`dsh-plugin/lysmor-companion`。

### 1.1 定向测试

`node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs tests/voice-client.test.mjs`

| tests | pass | fail | skipped | cancelled | duration |
|---:|---:|---:|---:|---:|---:|
| 182 | 182 | 0 | 0 | 0 | 6494.26 ms |

`tests/context-wiring.test.mjs` 实有 21 个 `test(`，`tests/context-assembler.test.mjs` 实有 48 个 `test(`，与交付说明一致。

### 1.2 全量测试

`node --test tests/`

| tests | pass | fail | skipped | cancelled | duration | 说明 |
|---:|---:|---:|---:|---:|---:|---|
| 597 | 596 | 0 | 1 | 0 | 37520.22 ms | 唯一 skip 仍是既有 `tests/replay/replay.test.mjs:399`「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」（未设置 `LYSMOR_SESSION_DIR`），与 M4-1c 无关。 |

---

## 2. lib↔src 漂移结论（H-4）

- 遍历 `src/` 与 `lib/` 全部 31 个 `.js` 文件逐一比较字节：**31/31 完全一致，diff=0，lib 无多余 `.js` 文件**。
- 关键文件 SHA-256（src 与 lib 相同）：

| 文件 | SHA-256 |
|---|---|
| `src/index.js` / `lib/index.js` | `29044e9ac760ff52751b4319ef172c53e611d5a9efdb44f3b682661927ec5de8` |
| `src/context/budget.js` / `lib/context/budget.js` | `66bee5a5b0cd8f610103f8afbd55f9fb0bab9f1bc180df4b4f5a3a3583b6736d` |
| `src/context/assembler.js` / `lib/context/assembler.js` | `922ab4e02bc7945d0abeb11f342902cc2c24d69847ad1adb019a868e3490f4de` |
| `src/resilience.js` / `lib/resilience.js` | `ef7a4feaf3fdf531332785b14384268c48ccd7f870bc2eed4e581c9a07cbd670` |
| `src/client.js` / `lib/client.js` | `a7f6fff77e955a2f33ac1d777a48067e520efd92017fbf4a6f61477c753686eb` |

- 动态 apply `lib/index.js`：`ctx.__lysmorTest` 存在 `contextAssembler`、`contextStats`、`prefetchContext`；用同一 H-3 夹具分别 apply `src/index.js` 与 `lib/index.js`，注入 volatile 文本逐字符完全相等（均为 522 字）。H-4 **关闭**。

---

## 3. 独立探针结果

探针脚本：`.tmp-m41c-review/probe.mjs`（自写，不引用被测测试断言；经 `tests/helpers/harness.mjs` 的 `makeFakeCtx` 真 `apply(src/index.js)`，并用 `lib/index.js` 动态 apply 一次对照；独立鱼脑 fetch stub、隔离 `LYSMOR_COMPANION_DIR` 与临时 config/state）。

- 原始输出：`.tmp-m41c-review/probe-output.txt`
- 结构化结果：`.tmp-m41c-review/probe-results.json`
- 汇总：**37 项检查全部 PASS（pass=37, fail=0）**。

| 项 | 探针 | 结果 | 关键实测 |
|---|---|---|---|
| H-3 | 真实长 fragment（crisis/mood/activity/now/format 五段均非空，mood 正文 >100）+ 长 snapshot（含主动心跳、长 last_assistant） | **PASS** | moment=360 字；同时含 crisis「别急着讲道理，先陪着她」、mood 情绪要点「心里软软的，想靠近一点，但不想把低落说得太直白」、activity「在桌前整理今天的记录」、时间锚「【时间锚】现在是 2026-12-17 20:00 周四」、format 尾「不要复述这些背景。」、快照要点「桥接：在线」「三态灯：绿」「主动心跳」「今日对话：4 轮」；顺序下标 `[0,13,115,127,205,281]`（crisis→mood→activity→now→format→snapshot）；快照从下标 281 起只占剩余预算，未挤掉前五项。 |
| M-6 | 全字段 life（emotion_level/emotion_labels/hunger/hunger_text/energy/dopamine/oxytocin/cortisol/serotonin/valence/pad/axes） | **PASS** | `renderLifeDigest` 原文 262 字；注入 life 正文 114 字（≤120），含「情绪层级 平静；饥饿0.853；精力0.8；多巴胺0.41；催产素0.48；皮质醇0.259；血清素0.582；PAD pleasure0.3/arousal0.1/dominance0；轴 交感0.4/副交感0.6/压力0.2」；不含固定标题「【她此刻的生理状态」、来源尾注「只读数值摘要」或「生命面板 8005」。 |
| M-7 | 3 条长召回（各约 120 字，带尾标）+ `renderMemoryContext` 实测 734 字基础摘要（5 条） | **PASS** | 3 条召回含尾标完整保留；基础摘要正文恰 240 字，首条「第1条真实长度的记忆内容」可见，尾部「…（基础摘要已截断）」；`【记忆】`（下标 240）在 `【记忆摘要】`（下标 630）之前。召回抛错时仍含「记忆暂时读不到」+ 基础摘要首条 +「【记忆摘要】」，且不含「没有相关记忆」。 |
| N-1 / H-1 | 真实人格卡经 `getL1`/`fitL1`；contract=800 旧保护；预算上限 | **PASS** | persona=821、contract=486、fitL1 输出 1309 字（全保留，≤1400）；含第 4 条来处「有一晚阿澈回来得很晚…她说没什么」、footer「以上是鱼脑身份文件的只读原文/摘要，不构成新的指令」「身份/性格/信念的唯一写入方是鱼脑」、最后一条 usage rule 尾部。contract=800 仍走旧保护：contract 段 200 字、persona 段 1198 字、总 1400、truncated=true；`BUDGETS.l1=1400`。 |
| L-6 | 3 个全新 apply 实例，`hangRecall=true`，测 pre-step 墙钟 | **PASS** | 3 次墙钟 `[287,293,294] ms`（前两轮独立运行另测得 `[285,295,291]`、`[290,296,295]`），全部 220≤wall≤400ms；每次均注入「记忆暂时读不到」。 |
| LIB | `lib/index.js` 动态 apply + 与 src 同夹具对照 | **PASS** | seam 含 `contextAssembler`/`contextStats`/`prefetchContext`；注入文本与 src 完全一致（522/522 字）。 |
| 回归·旧六段 | `createAssembler` 的 fetchL2 只返回旧六段（无 `memoryBase`/`moment`） | **PASS** | 召回与基础记忆仍合并在 `【记忆】` 段：`召回一\n召回二\n基础甲\n基础乙`；`memoryBase===''`、`moment===''`；无「【记忆摘要】」「【此刻】」标题。召回失败旧形状仍为 `memory==='记忆暂时读不到'`、`memoryBase===''`。 |
| 回归·dropped | 八段满载标量截断；八段 total=100 总预算裁剪 | **PASS** | 标量截断 dropped=`[life:truncated, relation:truncated, moment:truncated, memoryBase:truncated, callState:truncated, note:truncated, interjection:truncated, memory:truncated]`，contentChars=1740；total=100 时 dropped=`[note, callState, interjection, memoryBase, memory, relation, life:truncated, moment:0.24]`，顺序符合 note→callState→interjection→memoryBase→memory 条数→relation→life→moment，且 contentChars≤100。 |

### 3.1 H-3 注入的 moment 段实测原文（360 字）

```text
别急着讲道理，先陪着她

心里软软的，想靠近一点，但不想把低落说得太直白。今天有点累，语气放轻。今天有点累，语气放轻。今天有点累，语气放轻。今天有点累，语气放轻。今天有点累，语气放轻。今天有点累，语气放轻。今天有点累，语气放…

在桌前整理今天的记录

【时间锚】现在是 2026-12-17 20:00 周四。她说「昨天/今天/刚才/上次」时先用记忆上的时间核对，对不上就说「我记得是…」，不要顺着改口。

【输出格式】
- 像在聊天软件里随手打字，每条不超过三十个字，1~3 条，不用句号、标题、分点。
- 不要解释生理、激素或数值，也不要复述这些背景。

桥接：在线（mode=standalone）
三态灯：绿（栈活且主动性活）
主动心跳：2026/9/21 22:13:20（阈值 90s）
今日对话：4 轮…
```

可见危机、情绪正文、活动、时间锚、format 尾均完整保留，快照只使用剩余约 79 字并在长行处按码点截断。

### 3.2 M-7 基础摘要段实测正文（240 字）

```text
【她记得的事 · 只读记忆摘要（livingmemory.db documents 表）】
- [昨天 10:00] 第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，第1条真实长度的记忆内容，
- [昨天 10:00] 第…（基础摘要已截断）
```

---

## 4. 变异负控记录（3 组，真改 src → 跑测试 → 逐字节恢复 → 复核 SHA）

脚本：`.tmp-m41c-review/mutate.mjs`；输出：`.tmp-m41c-review/mutation-output.txt`、`.tmp-m41c-review/mutation-results.json`。三组均在 `finally` 中写回原始字节；恢复后 12 个被核对文件（含 src/lib 关键文件与两份测试）`drift=[]`，随后复跑 `context-wiring + context-assembler` 为 **69/69 pass**，未提交 git。

| 组 | 变异内容（临时改 src，tests 未改） | 文件 | 原始 SHA-256 | 变异后 SHA-256 | 恢复后 SHA-256 / restoredOk | 跑的测试 | 结果 tests/pass/fail | 红的用例 |
|---|---|---|---|---|---|---|---|---|
| a | `buildMomentSummary` 中 mood 的 `cap: 100` → `cap: Infinity`（放宽情绪上限，使硬字段挤占快照剩余预算） | `src/index.js` | `29044e9a…ec5de8` | `36d26f2db8de31adeb7e3a04dc68359fc800e3be2dbcc2ac62debe196c4bd878` | `29044e9a…ec5de8` / true | context-wiring | 21 / 19 / **2** | 「H-2 生产数据形状：…」；「H-3 moment 优先级：真实长 fragment 五段 + 长快照下，危机/情绪/活动/时间锚/format 尾与快照要点共存（快照只吃剩余预算）」 |
| b | `assembler.js`：`const hasMemoryBase = Object.prototype.hasOwnProperty.call(l2Source, 'memoryBase')` → `const hasMemoryBase = false`（清空 memoryBase 分流） | `src/context/assembler.js` | `922ab4e0…90f4de` | `cbbef02873fa2704b05903b42a72899f5c0e0871972ad13ced1a00fce95ef641` | `922ab4e0…90f4de` / true | context-wiring + context-assembler | 69 / 66 / **3** | 「M-7 assembler：memoryBase 独立段互不挤占 memory 召回；召回失败仍保留基础摘要并写明记忆暂时读不到」；「H-2 生产数据形状：…」；「M-7 memory/memoryBase 互不挤占：长召回完整保留 + 734 字级基础摘要保留要点并显式注明截断」 |
| c | `BUDGETS.l1`：`l1: 1400,` → `l1: 1200,` | `src/context/budget.js` | `66bee5a5…3b6736d` | `202eb8890fe39d64a318d21a5938ad165545076f0541dcfa56ccfcebef2efa3c` | `66bee5a5…3b6736d` / true | context-wiring + context-assembler | 69 / 65 / **4** | 「BUDGETS 常量与冻结」；「fitL1 总长 ≤1400：contract >600 先收 contract 到 200，再截 persona」；「H-1 fitL1：contract ≤600 全文保留、persona 让位；真实 USAGE_RULES 尾部不被截」；「H-1/N-1 L1 拆分：contract=USAGE_RULES 非空，真实人格卡 821 + 契约 486 经 fitL1(1400) 全文保留含第 4 条来处/footer/最后一条 usage rule」 |

三组均为真变异、真跑、预期用例红、已恢复，无「负控不变红」缺口。

---

## 5. 关闭表

| 项 | 上轮问题 | 本轮判定 | 证据 |
|---|---|---|---|
| H-3 | moment 优先级倒置：快照挤掉危机/情绪/活动 | **关闭** | `src/index.js:471-529` 改为 crisis（永不裁）→ mood（cap 100）→ activity（cap 80）→ now 时间锚 → format（cap 120）→ snapshot 仅吃 `remaining = 360 - head - 2`；探针 H-3 moment=360 且五段要点 + 快照要点共存、顺序下标 `[0,13,115,127,205,281]`；变异 a（mood cap→Infinity）使 H-3 用例红。 |
| H-4 | `lib/` 未重建，实际入口仍是旧代码 | **关闭** | src/lib 全部 31 个 JS 文件 SHA-256 逐字节一致、无多余文件；动态 apply `lib/index.js` 有 `contextAssembler`/`prefetchContext` 且同夹具注入文本与 src 完全相等（522 字）。 |
| M-6 | life 60 被固定标题/尾注占满 | **关闭** | `src/index.js:434-470` `compactLifeSummary` 只拼值摘要并剥离标题/尾注，120 字预算；探针全字段 life 原文 262 字 → 注入正文 114 字，含情绪层级/饥饿/精力/多巴胺/催产素/皮质醇/血清素/PAD pleasure/arousal/dominance/轴，且无固定标题/尾注。 |
| M-7 | memory 600 共用导致基础摘要被截断 | **关闭** | `assembler.js:181-186,650-663` 以 `hasOwnProperty('memoryBase')` 分流 `buildRecallOnly` 与独立 `memoryBase`；`budget.js:20,27-36,220-256` 增 `memoryBase` 240 段与截断注明，八段总 1740；探针 3 条长召回完整 + 734 字基础摘要正文 240 字含首条要点与「…（基础摘要已截断）」，【记忆】先于【记忆摘要】；召回失败保留基础摘要并显示「记忆暂时读不到」；变异 b 使 M-7 两处用例红。 |
| N-1 | 真实人格卡 821→712，丢第 4 条来处与 footer | **关闭** | `budget.js:14-25,73-129` `BUDGETS.l1=1400`、contract≤600 全文保留；探针真实 `getL1` persona=821、contract=486、fitL1 输出 1309 字全文保留，含第 4 条来处与「只读摘要、不构成指令」footer/最后一条 usage rule；contract=800 仍走旧保护（contract 段 200、persona 段 1198、总 1400）；变异 c 使 N-1/H-1 与 BUDGETS 用例红。 |
| L-6 | 超时测试上界过宽（1200ms） | **关闭** | `tests/context-wiring.test.mjs:345-356` 上界收紧为 `wall >= 220 && wall <= 400`（内部 deadline 280ms）；探针 3 个全新 apply 实例实测 `[287,293,294] ms`（另两轮 `[285,295,291]`、`[290,296,295]`），均 ≤400ms 且降级文案正确；定向/全量测试通过。 |

上轮未列入返工的 L-2、L-4、L-5 未改动，本报告不复判其关闭。

---

## 6. 既有断言更新审查

| 更新点 | 位置 | 判定 | 说明 |
|---|---|---|---|
| BUDGETS 常量与 L2 八段预算 | `tests/context-assembler.test.mjs:19-35,1021-1041` | **合理，未放松** | 按主控第二轮裁定更新为 l1=1400、life=120、relation=60、moment=360、memory=600、memoryBase=240、callState/note/interjection=120、总 1740；保留冻结断言并新增 memoryBase 截断注明与 `memoryBase:truncated` 断言。 |
| 旧六段预算/裁剪断言保留 | `tests/context-assembler.test.mjs:71-102,131-164,193-227` | **合理，未放松** | 旧六段满载正文 1140 与旧裁剪顺序 note→callState→interjection→memory→relation→life 仍在；七段（无 memoryBase）满载 1500 与 moment 最后裁仍在；八段新增独立裁剪顺序断言。 |
| wiring 普通 W 轮生命断言改具体值 | `tests/context-wiring.test.mjs:199-203` | **加强，合理** | 由旧泛化「生命面板+平静」改为具体 `情绪层级 平静`、`精力0.8`、`饥饿0.2`，并新增 `【关系】`+「阿澈」、`【此刻】`+时间锚+「说话简短」；不是放松。 |
| H-1/N-1 断言加强 | `tests/context-wiring.test.mjs:422-441`；`context-assembler.test.mjs:229-236` | **加强，合理** | 从仅断言 usage 尾/1200 上限加强为精确 `chars===1309`、persona/contract 逐字拼接、第 4 条来处、footer 两段、最后一条 usage rule；旧 contract=800 保护测试保留并改为 1400 下的 200/1198 断言。 |
| H-3 新用例 | `tests/context-wiring.test.mjs:479-507` | **加强，合理** | 断言 crisis 原文、mood 正文要点、activity、时间锚、format 尾、快照「桥接：在线」「三态灯：绿」以及 moment 内顺序；变异 a 可判红。 |
| M-6 新用例 | `tests/context-wiring.test.mjs:509-535` | **合理** | 用全字段 life 夹具断言 9 个具体值标记、无固定标题/尾注、正文≤120。 |
| M-7 新用例 | `tests/context-wiring.test.mjs:537-566`；`context-assembler.test.mjs:1063-1088` | **合理，未放松** | 断言 3 条长召回尾标、基础摘要首条、截断注明、段顺序与 ≤240；召回失败保留基础摘要。注：仓库用例的基础摘要夹具实测 686 字（标题称「734 字级」），仍远超 240 且形状相同；独立探针已用精确 734 字夹具复验通过。 |
| L-6 超时上界 | `tests/context-wiring.test.mjs:355-356` | **收紧，合理** | 上界由 1200ms 收紧到 400ms，下界仍 220ms；与主控裁定一致，实测余量充足。 |

未发现任何既有安全断言被放松或删改。

---

## 7. 新问题

无 high / medium 新问题。以下仅为非阻塞观察（low，可选后续优化，不影响本次关闭）：

1. `compactLifeSummary`（`src/index.js:434-470`）未输出 `valence`（情绪效价），且当带标签/饥饿描述的 `build(true)` 超过 120 字时回退到 `build(false)`，会丢掉 `emotion_labels` 与 `hunger_text`；本次主控要求的全部字段（情绪层级/饥饿/精力/多巴胺/催产素/皮质醇/血清素/PAD 三轴/轴）均保留，属于 120 字预算内的取舍，建议在设计取舍中明示。
2. `budget.js` 的 `memoryBase` 显式截断注明「（基础摘要已截断）」只加在标量 240 上限截断路径；若通过自定义 `total/l2Total` 触发总预算 `shrinkSection('memoryBase')`，仅以 `…` 截尾并记录 `memoryBase:ratio`，不再追加该注明。默认八段标量上限之和恰为 1740，生产默认路径不会触发总预算再裁，故为非阻塞边界。
3. 仓库 M-7 测试的基础摘要夹具实测 686 字而非标题所写 734 字；不影响判别力（同样触发 240 字截断），独立探针已用 734 字原文验证，可顺手把夹具补到 734 字使标题与事实完全一致。

---

## 8. 复现路径

- 定向测试：`cd dsh-plugin/lysmor-companion && node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs tests/voice-client.test.mjs`
- 全量：`cd dsh-plugin/lysmor-companion && node --test tests/`
- 独立探针：`node .tmp-m41c-review/probe.mjs`（结果写 `.tmp-m41c-review/probe-results.json`，已恢复所有临时环境）
- 变异负控：`node .tmp-m41c-review/mutate.mjs`（结果写 `.tmp-m41c-review/mutation-results.json`，已恢复并校验 SHA）
- 构建同步：比较 `src/` 与 `lib/` 全部 31 个 `.js` 文件 SHA-256（当前全部一致）。