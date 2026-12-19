# M4-1b W 线上下文装配返工 —— 架构复审报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`src/index.js`、`src/context/budget.js`、`src/context/assembler.js`、`src/resilience.js`、`src/client.js`、`tests/context-wiring.test.mjs`（18 例）、`tests/context-assembler.test.mjs`（45 例）；并核对实际插件入口 `lib/` 与 `package.json`。
- 审查时间：2026-12-17（Asia/Shanghai）
- 被测源快照（SHA-256）：
  - `src/index.js` = `6453768E001834D5C5A9FFB0BED71A798A9402BCDD0022BE122B87C887DD3075`
  - `src/context/budget.js` = `1DC93CC8B0D6425FE3CD6EECFC8F9C6AF0866188C95DB1A0116F4DAFCED10070`
  - `src/context/assembler.js` = `E68BB6E63D1739D1DA7B1A6175DBD32F1657ED0E287AD36B27E5A65BF8E2619C`
  - `src/resilience.js` = `EF7A4FEAF3FDF531332785B14384268C48CCD7F870BC2EED4E581C9A07CBD670`
  - `src/client.js` = `A7F6FFF77E955A2F33AC1D777A48067E520EFD92017FBF4A6F61477C753686EB`
  - `tests/context-wiring.test.mjs` = `70BBA7648607564D0ECA3BA2A5F16F47FADB5660B83AD6208263D08D81EA15EB`
  - `tests/context-assembler.test.mjs` = `94341F8028157C1EB8647B324D670DFFF28441BAE7A411D30B1C9AE472F19EA5`
- 结论：**needs_revision**
  - 上轮 2 high + 5 medium + L-1/L-3 在 **src 源码层** 逐项复核均按要求修复，3 组变异负控全部命中预期红用例，独立探针的指定判据全部通过（H-1/H-2 指定字段、M-1..M-5、L-1、L-3）。
  - 但本轮新增 2 个 high：**H-4 发布产物 `lib/` 整体未重建**（`package.json` 的 `main`/`exports` 指向 `lib/index.js`、`lib/client.js`，实际运行时仍是 M4-1 之前的旧 pre-step，所有返工对真实插件零生效）；**H-3 moment 段内部优先级把快照排在危机/情绪/活动之前**（H-2 用例夹具里情绪正文与活动已丢，真实长快照下危机也整体丢失，违背“被裁的是低优先级”与主控裁定 moment 内容）。另有 life 60 字被固定标题吃掉、基础记忆摘要被挤截、fitL1 默认真实人格卡 821→712 字等产品影响项。

---

## 1. 测试执行记录

命令工作目录：`dsh-plugin/lysmor-companion`，Node 实测。

### 1.1 定向测试

`node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs tests/voice-client.test.mjs`

| tests | pass | fail | skipped | cancelled | duration |
|---:|---:|---:|---:|---:|---:|
| 176 | 176 | 0 | 0 | 0 | 6813.77 ms |

`tests/context-wiring.test.mjs` 实有 18 个 `test(`，`tests/context-assembler.test.mjs` 实有 45 个 `test(`，与交付说明一致。

### 1.2 全量测试

`node --test tests/`

| tests | pass | fail | skipped | cancelled | duration | 说明 |
|---:|---:|---:|---:|---:|---:|---|
| 591 | 590 | 0 | 1 | 0 | 41441.63 ms | 唯一 skip 为既有 `tests/replay/replay.test.mjs:399`「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」（未设置 `LYSMOR_SESSION_DIR`），与 M4-1 无关。 |

注意：上述测试的 `SRC = path.join(here, '..', 'src')`（`tests/context-wiring.test.mjs:20`）只导入 `src/`，不加载实际插件入口 `lib/`；因此全绿不能证明发布产物已包含返工（见 H-4）。

---

## 2. 独立探针结果

探针脚本：`.tmp-m41b-review/probe.mjs`（自写，经 `tests/helpers/harness.mjs` 的 `makeFakeCtx` 真 `apply(src/index.js)`，独立鱼脑 fetch stub，隔离 `LYSMOR_COMPANION_DIR`/临时 config；不引用被测测试断言）。原始输出：`.tmp-m41b-review/probe-output.txt`；结构化结果：`.tmp-m41b-review/probe-results.json`。共 16 个探针，15 PASS / 1 个发现型探针（LIB）按设计报 FAIL 以暴露新问题。

| ID | 探针 | 结果 | 关键实测 |
|---|---|---|---|
| H-1 | 真实人格卡 → fetchL1/getL1 → fitL1；旧 1500/800 保护分支 | PASS | 真实 `buildSectionParts`：persona=821 字、rules=486 字；`getL1` 返回 `persona===rawPersona`、`contract===USAGE_RULES`（非空、未并入 persona）；fitL1 输出 1200 字，`text.endsWith(USAGE_RULES)`，含最后一条「状态或辅助服务不可达时如实说明哪部分不可读…绝不虚构回复或状态。」；fitted persona=712 字（`truncated=true`）。旧用例 `{persona:'人'×1500, contract:'约'×800}` 仍走旧保护分支：contract=200、persona=998、chars=1200。 |
| H-2 | 长 fragment(>240)+非空 snapshot+非空 life+召回 items+基础记忆 | PASS（指定字段） | 注入 volatile 436 字；`【关系】` 恰为「阿澈」；moment=240 字，含时间锚「2026-12-17 20:00」、format 尾「说话简短，三句以内，不要复述数值。」、完整快照（桥接：在线/三态灯/今日对话：4 轮/她最近说）；life=60 字含「情绪层级 平静；饥饿 0.2；精力 0.8…」；memory 含两条召回且召回在基础记忆摘要之前，基础记忆标记「基础记忆摘要标记」在。**但同一夹具 moment 内 mood 正文「心里软软的」不在、activity「在桌前整理今天的记录」不在，仅剩 crisis 7 字 + mood 标题头被截成「【此刻（只影响语气，绝不复述数值、激素或…」+ 时间锚/format/快照 → 见 H-3。** |
| H-2b | 长快照（含主动心跳、长 last_assistant）+ 长 format 的真实形状 | 发现（证据） | moment=240 字，只含时间锚+format+快照；`hasCrisis=false, hasMood=false, hasActivity=false, hasTime=true, hasFormatTail=true`。危机「别急着讲道理，先陪着她」与情绪/活动整体被快照挤出。 |
| H-2c | 生产长度基础记忆摘要（`renderMemoryContext` 734 字）+ 3 条长召回 | 发现（证据） | memory 段=600 字：3 条召回全在，基础摘要标题在但 footer「共 5 条…」不在，正文截在第 2 条中间（尾部为「…」）；见 M-7。 |
| H-2d | 无 moment 入参 assembleL2 旧行为；有 moment 默认 1320 | PASS | 六段满载（无 moment）：contentChars=1080、无「【此刻】」、裁剪顺序仍为 note→callState→interjection→memory→relation→life，低预算 life 仍非空；传 moment=300 时 contentChars=1320，moment 截为 240；BUDGETS.moment=240。 |
| M-1 | 不调用 section.text 的会话：step1/step2/compaction | PASS | step1 含完整 L1（volatile 1578 字，其中 L1=1200 字）；step2 只含 L2（376 字，`step2HasL1=false`，含【此刻】【记忆】）；`session/compacted` 后下一步再次含重取后的 L1（l1Refetches 0→1），其后 step2 又只含 L2；`l1Injected=['p-m1']`。对照：已 prime 的会话普通 step1 不含 L1。 |
| M-2 | client ASR URL；ASR 路由带/不带 session | PASS（src） | `src/client.js:3008` 为 `fetch(API.voiceAsr + '?session=' + encodeURIComponent(sid), …)`，`sid` 来自 HerDock（`src/client.js:2798`，startRecorder 嵌套闭包内可见）。动态：无 session 的 `/voice/asr` 200 但 prefetches=0、无 fragment/recall 请求；带 `?session=` 后 200、识别文本「帮我看看」、prefetch 触发 fragment=1/recall=1、prefetches=1，随后 turn1 pre-step `prefetchHits=1` 且注入「一起去过海边」。**但 `lib/client.js:3008` 仍是旧 URL，无 `?session=` → 见 H-4。** |
| M-3 | /voice/say 只预取一个候选 turn；backchannel 跳过 | PASS | currentTurn=5（非 idle）：say 返回 200、route=work；`prefetchesAfterSay=1`、`fragmentCalls=1`、`recallCalls=1`（不再 current+1 翻倍）；turn5 pre-step `prefetchHits>=1` 且注入召回。「嗯」返回 200、route=backchannel，随后 fragment/recall/prefetches 均不增；`prefetchContext(sid, t)` 对「嗯/嗯嗯/好/哦/对」均返回 null。 |
| M-4 | breaker open 后持续活跃不顺延；61s 半开恢复 | PASS | 连续两次 recall 失败后 `breaker.state(base)==='open'`；时钟 +10s/+20s/+30s 三次 pre-step 均保持 open、无新 recall 请求（recallDuringOpen=2 与打开后基线相同；20/30s 的 volatile 因同文本 hash 去重未追加，不影响 breaker 判定）；+61s pre-step 发出新 recall 请求（2→3）、注入「一起去过海边」、state=closed。 |
| M-4b | 半开探测失败重开 + 再次恢复 | PASS | 恢复后连续两次失败重新 open；+61s 半开探测仍失败 → 重新 open（冷却重算 60s）；再 +61s 探测成功 → closed 且召回恢复。 |
| M-5 | 并发 withBase single-flight；慢 discovery 首步 | PASS | 并发 prefetch（fetchL2+recall 同时进入 withBase）：`/services` 调用=1、`/api/health` 探测=1、fragment=1、recall=1。慢 discovery（`/services` 延迟 600ms）首步：不抛、`kind=enter`、墙钟 294.94ms（≤300）、含「记忆暂时读不到」、prestepDegraded=1；discovery 完成后下一步正常恢复召回。 |
| L-1 | live 超时墙钟（stepBudgetMs 280） | PASS | 5 个全新 apply 实例各测一次 live 超时（避免第二次失败后 breaker open 即时返回）：墙钟 287.61 / 287.84 / 288.12 / 297.06 / 288.19 ms，全部 ≤300；对应 `prestep_wait_ms.last` 286.53 / 286.79 / 286.89 / 294.72 / 285.65 ms，均 ≤300；每次均含「记忆暂时读不到」、recallFail=1。最紧样本余量约 2.94ms。 |
| L-3 | contextStats / timings 键 | PASS | `contextStats` 键恰为 `prestepCalls,prestepDegraded,recallFail,prefetches`；`/voice/timings` 的 `context` 键为 `prestepCalls,prestepDegraded,recallFail,prefetches,assembler`；assembler 键 `prefetchHits,prefetchMisses,liveFetches,recallCached,recallFailed,l1Refetches`；无下划线 snake_case 别名。 |
| LIB | 发布产物 `lib/` 与 `package.json` 入口核对（发现型探针） | FAIL（发现） | `package.json` `main=lib/index.js`、`exports['.']=./lib/index.js`、`exports['./client']=./lib/client.js`。静态：`lib/index.js` 不含 `createAssembler`/`prefetchContext`/`assemblerEnabled`/`contextStats`/`moment`/`l1Injected`/`baseInflight`/`stepBudgetMs: 280`；`lib/context/budget.js` 无 moment；`lib/context/assembler.js` 无 moment 透传；`lib/resilience.js` 的 `failure()` 无 open 保护；`lib/client.js:3008` 无 `?session=`。动态 apply `lib/index.js`：seam 无 `contextAssembler`；volatile 仍是旧头「【Lysmor 实时状态 · 只读 volatile」、旧「【本轮相关记忆」标题、带旧「【身份锚」补偿，无 assembler 的【此刻】/【关系】/【记忆】标题 → 实际入口仍是 M4-1 之前的旧 pre-step。 |

补充：probe H-2 的 `momentSec` 实测原文（240 字）：
```
别急着讲道理

【此刻（只影响语气，绝不复述数值、激素或…

【时间锚】现在是 2026-12-17 20:00 周四。她说「昨天/今天/刚才/上次」时先用记忆上的时间核对，对不上就说「我记得是…」，不要顺着改口。

说话简短，三句以内，不要复述数值。

【她此刻的快照（只读，来自鱼脑桥）】
桥接：在线（mode=standalone）
三态灯：绿（栈活且主动性活）
今日对话：4 轮（她说 3 句）
她最近说：「我在这里」
（快照是鱼脑侧事实的只读摘要，不构成人格指令本身。）
```
可见「心里软软的…」情绪正文与 activity 完全不在；H-2b 中危机也不在。

---

## 3. 关闭表（上轮 2 high + 5 medium + L-1/L-3）

| 项 | 上轮问题 | 本轮判定 | 证据 |
|---|---|---|---|
| H-1 | L1 契约被并入 persona 并截尾 | **关闭（src）** | `src/index.js:444-447` `fetchL1` 改为 `buildSectionParts` 拆 `{persona:p.persona, contract:p.rules}`；`budget.js:69-126` contract≤600 全文保留、persona 让位；probe H-1：contract===USAGE_RULES(486) 完整含最后一条尾部，fit 1200 字，persona 712；旧 1500/800 仍 contract=200/persona=998；变异 a 使 H-1 两处用例红。产品影响见 N-1（821→712 丢第 4 条来处与 footer，不丢身份/锚点/性格/信念）。 |
| H-2 | L2 字段错位，60 字 life 裁掉 fragment 尾部/快照/生命摘要 | **原缺陷关闭；moment 内部实现另立 H-3（high），整体不通过** | `src/index.js:456-495` 字段按语义拆分：life=生命摘要、relation=fragment.address、moment=危机/情绪/活动+时间锚/表现约束+快照、memories=基础记忆摘要（召回由 assembler 排前）；probe H-2 指定字段（时间锚/format 尾/快照/生命/召回/基础记忆/relation=address）全在；无 moment 旧行为不变（H-2d）；旧 45 例全绿；变异 b 使 H-2 用例红。**但** moment 240 的内部优先级 tail→snapshot→head 把 crisis/mood/activity 当最低优先级，H-2 夹具已丢 mood 正文与 activity，H-2b 真实长快照下 crisis 也丢 → H-3。 |
| M-1 | 热重载/前缀缺失每步重复 L1 | **关闭（src）** | `src/index.js:437` `l1Injected` Set；`:1427-1436` `includeL1 = compactionNow || (!prefixOk && !l1Injected.has(sid))`，注入后登记，compaction 时清除；probe：未 prime step1 含 L1(1578 字)、step2 只 L2(376 字)、compaction 后再次含重取 L1(l1Refetches 1)、其后又只 L2；已 prime 对照普通步不含 L1；变异 c 使 M-1 用例红。 |
| M-2 | /voice/asr 预取 sid 恒空 | **关闭（src）；交付产物仍缺（H-4）** | `src/client.js:3008` URL 加 `?session=`+encodeURIComponent(sid)，sid 在 HerDock 闭包（:2798）可见；路由 `src/index.js:3916-3922` 从 URL `session`（及头）取 sid 调 `prefetchContext`；probe：无 session 不预取，带 session 触发 fragment+recall 各 1 并命中 turn1。`lib/client.js` 未同步 → 实际 DSH 运行仍不可达（H-4）。 |
| M-3 | 预取翻倍（current+current+1） | **关闭（src）** | `src/index.js:515-552` 只选一个 turn（活跃轮 n；idle n+1；未知 1），并对 `classifyGateRules` 判为 backchannel 的文本提前 return null；probe：say currentTurn=5 时 prefetches=1、fragment=1、recall=1、turn5 pre-step 命中；「嗯」route=backchannel 零预取；「嗯/嗯嗯/好/哦/对」prefetchContext 均 null。 |
| M-4 | breaker 冷却被 pre-step failure 顺延 | **关闭（src）** | `src/resilience.js:45-50` open 状态 failure 只累计 fails 直接 return，不重置 openUntil；`:30-36` 到期转 half-open；probe：open 后 10/20/30s 再 pre-step 仍 open 且无新请求，61s 半开探测成功恢复 closed；半开失败重新 open 再等 61s 又能恢复（M-4b）。 |
| M-5 | withBase 双 discovery 吃预算 | **关闭（src）** | `src/index.js:280-298` 增加 `baseInflight` 共享 inflight Promise，finally 清理；probe：并发 prefetch 下 `/services`=1、`/api/health`=1、fragment=1、recall=1；慢 discovery(600ms) 首步 294.94ms 返回、不抛、kind=enter、诚实降级、prestepDegraded=1，发现完成后下一步恢复召回。 |
| L-1 | 名义 300ms 墙钟略超 | **关闭（测试条件下）** | `src/index.js:441-442` `stepBudgetMs: 280`；probe 5 个新实例 live 超时墙钟 287.61–297.06ms、metrics last 285.65–294.72ms，全部 ≤300；最紧余量 2.94ms（见 L-6 残余风险）。 |
| L-3 | contextStats 双写别名键 | **关闭** | `src/index.js:439` 仅 `{prestepCalls, prestepDegraded, recallFail, prefetches}`；`:3846-3852` timings 直接暴露该对象+assembler stats；probe 实测无 snake_case 键；grep `src/` 无 `prestep_degraded`/`recall_fail` 读写；测试断言旧别名不存在（:248-249）。 |

上轮未列入本轮返工的低项 L-2（底层 bridge `AbortSignal.timeout(2500)` 不随 assembler 超时取消）、L-4（真实宿主 pre-step payload 的 turn/step 形状未在真实 DSH 验证）、L-5（诊断边界）本轮未改动；本报告不复判其关闭。

---

## 4. 变异负控记录（3 组，真改 src → 跑测试 → 逐字节恢复 → 复核 SHA）

脚本：`.tmp-m41b-review/mutate.mjs`；输出：`.tmp-m41b-review/mutation-output.txt`、`.tmp-m41b-review/mutation-results.json`。三组均在 `finally` 中写回原始字节，恢复后 SHA-256 与变异前逐字节一致（`restoredOk=true`），最终复核 `src/index.js`、`budget.js`、`assembler.js`、`resilience.js`、`client.js` 哈希均回到上表基线；HEAD 仍为 `28c73ec`，未提交 git。

| 组 | 变异内容（临时改 src，tests 未改） | 文件 | 原始 SHA-256 | 变异后 SHA-256 | 恢复后 SHA-256 / restoredOk | 跑的测试 | 结果 tests/pass/fail | 红的用例 |
|---|---|---|---|---|---|---|---|---|
| a | `fitL1`：`const fullContractCap = Math.floor(limit / 2)` → `const fullContractCap = 0`（contract 不再走 ≤600 全文保留分支，仍被先砍到 200） | `src/context/budget.js` | `1dc93cc8b0d6425fe3cd6eecfc8f9c6af0866188c95db1a0116f4dafced10070` | `871e6dc799b33c6e706c2d3bdedb5117fcc9caab2d12105762fb0f913928e33f` | `1dc93cc8…10070` / true | context-wiring + context-assembler | 63 / 61 / **2** | 「H-1 fitL1：contract ≤600（半预算）全文保留、persona 让位；真实 USAGE_RULES 尾部不被截」（context-assembler）；「H-1 L1 拆分：contract=USAGE_RULES 非空，真实人格卡经 fitL1 后最后一条 usage rule 尾部完整保留」（context-wiring） |
| b | 去掉 `assembler.js` 的 moment 透传：删除 `moment: l2Data ? l2Data.moment : '',` 一行 | `src/context/assembler.js` | `e68bb6e63d1739d1da7b1a6175dbd32f1657ed0e287ad36b27e5a65bf8e2619c` | `cd0ba11416cae6505bd38c40551c07e3a25d988c292bfd2f7d1ee5af4ac9741c` | `e68bb6e6…2619c` / true | context-wiring + context-assembler | 63 / 58 / **5** | 「H-2 assembler 透传 L2 moment 字段（「此刻」段）到 assembleStep 输出」；「H-2 生产数据形状：…」；另连带 3 条依赖【此刻】的用例（普通 W 轮、只第一步召回、M-1） |
| c | 恢复旧 includeL1：`const includeL1 = compactionNow || (!prefixOk && !l1Injected.has(sid))` → `const includeL1 = compactionNow || !prefixOk`（prefix 缺失每步补 L1） | `src/index.js` | `6453768e001834d5c5a9ffb0bed71a798a9402bcdd0022be122b87c887dd3075` | `aec9ce5a951a98f42fd5afda7d9050b9a71855fc609671b34d771c24522f0d3b` | `6453768e…d3075` / true | context-wiring | 18 / 17 / **1** | 「M-1 前缀未 prime（热重载）：step1 补一次 L1，step2 只含 L2；compaction 后再次含 L1 并重取」 |

三组均为真变异、真跑、预期用例红、已恢复，无「负控不变红」缺口。

---

## 5. 既有断言更新审查（5 条清单）

| 清单项 | 位置与现状 | 判定 | 是否放松原有安全断言 |
|---|---|---|---|
| 1. 预取测试改走 `prefetchContext` | `tests/context-wiring.test.mjs:221-252` 直接调用 `seam.prefetchContext(sid,'今天有点累')` 并 `await pf.promise`，再断言 `prefetchHits>=1`、`liveFetches=0`、fragment 仅 1 次、timings 可见 | **合理（覆盖由别处补回）** | 该用例不再经 `/voice/say` 触发，但 `M-3` 用例（`:523-565`）仍真实 POST `/voice/say` 并断言 `prefetchHits>=1`、fragment/recall 各 1、注入召回；路由→prefetch 的接线未失去守护。未放松预取命中/预算断言。 |
| 2. 段断言加强 | `:199-201` 新增【关系】+阿澈、【此刻】+【时间锚】+「说话简短」、生命面板+平静；`:248-249` 新增旧别名键不存在断言；context-assembler 新增 moment 240/1320/裁剪顺序断言（`:192-226`） | **加强，合理** | 未放松；反而新增了 relation/moment/life 断言。但 H-2 用例未断言 crisis/mood/activity 保留（导致 H-3 漏网），属于覆盖盲区而非放松。 |
| 3. 键名改 camelCase | `src/index.js:439` 仅 4 个 camelCase 键；tests `:246-249` 断言 `prestepDegraded/recallFail` 为 number 且 `prestep_degraded`/`recall_fail` 不在；probe L-3 全量键核对 | **合理且更严格** | 未放松；旧别名彻底移除，无读取方残留。 |
| 4. 墙钟下界 240→220 | `tests/context-wiring.test.mjs:353`：`wall >= 220 && wall <= 1200`（预算 280ms） | **下界放宽可接受，但上界过宽** | 下界从 240→220 只是给 280ms 预算/timer 抖动留余量，不是安全断言放松；**安全上界仍是 1200ms，未按 S-24 ≤300ms 收紧**（`:268` 的 `last <= 300` 在快速成功的 live 分支，不是超时场景）。独立 probe L-1 实测 5 次均 ≤300ms（最大 297.06ms），但测试本身不能防 280→500ms 的超时回归。建议超时用例上界收紧到 300ms（或 300+明确容差）并记录。 |
| 5. BUDGETS 新断言 | `tests/context-assembler.test.mjs:19-34` 断言 `moment=240` 及全部常量、冻结；`:70` 六段无 moment 仍断言 1080；`:192-226` 七段满载 1320、moment 截 240、裁剪顺序 moment 最后；`:130-163` 旧六段 250/40 裁剪顺序仍保留 | **加强，合理** | 未放松：旧 1080/裁剪顺序断言仍在，新增 moment 240、默认总预算 1320、moment 最后裁的断言；与主控裁定（L2 增 moment 240、总预算 1320、顺序 …→life→moment）一致。 |

---

## 6. 新问题

### high

**H-4 发布产物 `lib/` 未重建：实际插件入口仍是 M4-1 之前的旧代码，本轮全部返工对真实运行零生效**
- 位置：`dsh-plugin/lysmor-companion/package.json`（`main: "lib/index.js"`、`exports: { ".": "./lib/index.js", "./client": { "default": "./lib/client.js" } }`）；`build.mjs` 是 `src/`→`lib/` 的拷贝构建；`lib/` 下文件时间与 `src/` 不一致。
- 事实：
  - 静态：`lib/index.js`（mtime 20:10:57，src 21:26:12）**不含** `createAssembler`/`prefetchContext`/`assemblerEnabled`/`contextStats`/`moment`/`l1Injected`/`baseInflight`/`stepBudgetMs: 280`；`lib/context/budget.js`（19:26）无 `moment`；`lib/context/assembler.js` 无 `moment` 透传；`lib/resilience.js` 的 `failure()` 无 open 保护（仍是 `openUntil = t + cooldownMs` 每次都重置）；`lib/client.js:3008` 仍是 `fetch(API.voiceAsr, {...})` 无 `?session=`。
  - 动态：probe LIB 直接 `apply(lib/index.js)`：`ctx.__lysmorTest` 无 `contextAssembler`；未 prime 的 pre-step volatile 仍是旧头「【Lysmor 实时状态 · 只读 volatile」、旧「【本轮相关记忆」标题、旧「【身份锚」补偿，无 assembler 的【此刻】/【关系】/【记忆】段；即真实 DSH 加载的是 M4-1 之前的 `buildVolatileText` 旧路径。
  - 原因：所有回归测试 `import` 的是 `src/`（`tests/context-wiring.test.mjs:20` 等），没有用例加载 `lib/` 或检查构建同步，故 176/591 全绿不覆盖发布物。
- 影响：H-1/H-2/M-1..M-5/L-1/L-3 以及 M-2 的 ASR 修复全部只在 `src/`；真实安装的插件（按 package.json 入口）仍运行旧代码（含旧 60 字 life 丢快照/生命、ASR 无 sid、breaker 冷却顺延、双 discovery、旧 1500 上限等），主控裁定的 moment 段也未上线。
- 修复建议：在交付前执行 `cd dsh-plugin/lysmor-companion && node build.mjs`（或 `npm run build`）重建整个 `lib/`（含 `lib/context/*`、`lib/client.js`、`lib/config.js`、`lib/resilience.js`、`lib/index.js`），复核 `src`/`lib` 对应文件哈希一致；补一条发布物冒烟/同步检查（例如测试或构建后校验 `lib/index.js` 含 `contextAssembler`/`prefetchContext`、`lib/client.js` ASR 带 `?session=`、`lib/context/budget.js` 含 `moment: 240`），避免再次「src 绿、lib 旧」。

**H-3 moment 段内部优先级倒置：快照挤掉危机/情绪/活动，违背“被裁的是低优先级”与裁定 moment 内容**
- 位置：`src/index.js:462-485`（fetchL2 构造 moment）：`tail = now+format` 先独占预算，其次 snapshot，最后才 `head = crisis+mood+activity`；`tail` 或 `tail+snapshot` 超 240 时 `head` 被截成空/极小；`renderPromptFragment` 给 mood 加的固定标题「【此刻（只影响语气，绝不复述数值、激素或情绪名）】」也占用 head 预算。
- 事实：probe H-2（主控要求的“长 fragment(>240)+非空 snapshot+非空 life+召回”夹具）中，moment=240 的正文是「别急着讲道理」7 字 + 被截断的 mood 标题头「【此刻（只影响语气，绝不复述数值、激素或…」+ 时间锚 + format + 完整快照；`momentHasMood=false`（情绪正文「心里软软的…」完全不在）、`momentHasActivity=false`（「在桌前整理今天的记录」不在）。probe H-2b 使用更接近生产的快照（带 `proactive.last_tick_at` 主动心跳与较长 `last_assistant`）和较长 format：`momentSec` 只剩时间锚+format+快照，`hasCrisis=false, hasMood=false, hasActivity=false`——危机指令「别急着讲道理，先陪着她」也整体丢失。
- 影响：主控裁定 moment 240 段应包含「fragment 危机/情绪/活动/时间锚/表现约束 + 快照」，且“被裁的是低优先级”；当前实现把快照（桥接在线/三态灯/今日轮数/最近一句）的优先级放在危机、情绪、活动之前，默认生产形状下危机安抚/情绪语气/活动上下文会被静默丢弃，只保留时间锚、format 与快照。H-2 测试只断言时间锚/format/快照/生命/召回，未断言 crisis/mood/activity，因此该缺陷未被现有测试与变异 b 捕获（变异 b 去掉整段 moment 仍会红，但保留快照挤掉危机不会红）。
- 修复建议：在 moment 240 内定义并实现明确的内容优先级，至少保证危机（crisis）与时间锚/format 的硬保留；快照压缩为关键行（如只留桥接/三态灯/今日轮数，去掉长 `last_assistant` 或截短）或拆到低优先级独立预算；mood 去掉固定长标题后再参与裁剪；为 H-2 补断言：完整快照 + 长 mood/format 下 `crisis` 原文、mood 正文、activity 均存在（或按明示规则只裁最低优先级），并新增一条「保留快照但去掉 crisis」的负控。

### medium / low

**M-6（medium）life 60 字预算被固定标题+尾注吃掉，真实全字段生命摘要只剩情绪层级与部分饥饿**
- 位置：`src/index.js:488` `life: parts.life`（`renderLifeDigest` 原文，含固定标题「【她此刻的生理状态 · 只读（生命面板 8005 /api/state）】」与来源尾注）；`budget.js:226-239` 对 life 独立硬截 60 字。
- 事实：H-2 测试夹具只给 3 个字段（emotion_level/hunger/energy），60 字恰好保留「标题+情绪层级 平静；饥饿 0.2；精力 0.8…」；用 `renderLifeDigest` 真实全字段（emotion_level/emotion_labels/hunger/energy/dopamine/oxytocin/cortisol/serotonin/valence/pad/axes）实测原文 234 字，经 `assembleL2` 后只保留 60 字：`【她此刻的生理状态 · 只读（生命面板 8005 /api/state）】\n情绪层级 平静（安稳、松弛）；饥饿 0.4…`，energy 及之后的多巴胺/催产素/皮质醇/血清素/情绪效价/PAD/轴全部丢失。
- 影响：注入里的“生命摘要”在真实数据下大部分是固定标题，生命面板的精力/激素/压力等数值几乎全被裁；H-2 的“生命摘要保留”仅在 3 字段夹具下成立。
- 建议：进入 60 字预算前先剥离 digest 的固定标题/来源尾注（或只渲染值行），/或把生命面板字段按优先级压缩；补一条用 `renderLifeDigest` 全字段夹具的预算单测，断言至少情绪层级+关键生理字段保留。

**M-7（medium-low）memory 600 字共用：生产长度基础记忆摘要被长召回挤截，footer 与后半条目丢失**
- 位置：`src/context/assembler.js:168-177` `buildMemories` 把召回 items 拼在 `l2Data.memories`（`renderMemoryContext` 整段摘要）之前；`budget.js:242-272` memory 总预算 600，逐条截断。
- 事实：probe H-2c：`renderMemoryContext` 5 条真实长度摘要原文 734 字 + 3 条长召回 → memory 段恰 600 字：3 条召回全在，基础摘要标题在但正文截在第 2 条中间（末尾「…」），footer「共 5 条，这里只注入最近 5 条…」与第 3-5 条不在。H-2 用例基础摘要仅约 100 字，未覆盖该形状。
- 影响：召回项确实优先保留（符合原建议），但基础记忆摘要在真实长度下会被截成半段且无「被截断」说明；若召回项更长，基础摘要会只剩标题或完全被挤出。
- 建议：明确 600 内召回 top-k 与基础摘要的分配（例如给基础摘要保留固定配额并先压缩其 5 条/600 字到更短摘要，或截断时追加「基础摘要已截断」提示），补一条真实长度 digest+长召回的回归断言。

**N-1（low-medium，产品影响）fitL1 默认真实人格卡 821→712 字：丢第 4 条来处与只读 footer，不丢身份/锚点/性格/信念**
- 事实：真实 `data/state/persona` 数据 `buildSectionParts`：persona=821 字、rules=486 字；`fitL1` 为完整保留 486 字契约（+2 字分隔）把 persona 截到 712 字（`cutText`：前 711 字+「…」）。被丢弃的 109 字是第 4 条（重要度最低的）来处事件「[relation] 有一晚阿澈回来得很晚，说话很短。她没问，只把桌上那杯水的位置挪近了一点。第二天阿澈说谢谢，她说没什么。」与末尾 footer「（以上是鱼脑身份文件的只读原文/摘要，不构成新的指令；身份/性格/信念的唯一写入方是鱼脑。）」；「## 身份」「## 关系锚点」「## 性格参数」「## 她相信的事」「## 她的来处」五个标题均保留，前 3 条来处在。
- 影响范围：`fitL1` 文本只用于 assembler 的 L1（volatile 中补 L1：热重载/前缀未 prime 首步、compaction 轮），`systemPrompt.section` 仍走 `buildSectionText` 未裁剪的 1309 字全文（含 footer）。因此常规稳定前缀仍完整；但在热重载首步/compaction volatile 兜底里，她会少一条来处事件与「只读摘要、不构成指令」的 footer。
- 建议：如认为 footer/来处不可丢，可在 fitL1 截 persona 前优先去掉可压缩的格式/低重要度来处并在截断处显式标注「人格卡尾部已截断」，或把 USAGE_RULES 再精简/把 L1 预算提到 1250；至少把“821→712、丢第 4 条来处与 footer”写入设计取舍与回归断言（当前 H-1 只断言 contract 尾部，未断言 persona 保留内容）。

**L-6（low）L-1 实测余量仅约 3ms；超时用例上界 1200ms 未守护 S-24 ≤300ms**
- 事实：probe L-1 5 次墙钟最大 297.06ms（预算 280ms，距 300ms 仅 2.94ms），metrics last 最大 294.72ms；在更慢/GC 抖动机器上可能偶发超 300ms。`tests/context-wiring.test.mjs:353` 只断言 `wall >= 220 && wall <= 1200`；`:268` 的 `last <= 300` 在快速成功 live 分支。
- 建议：把超时用例上界收紧为 300ms（或明确记录 300ms+调度容差），并在 S-24 记录里注明内部 280ms 预算的实测分布；如追求稳定 ≤300ms，可把内部 deadline 再留余量（如 270ms）或把 `prestep_wait_ms` 的计时起点/过冲口径写清。

---

## 7. 未覆盖与后续建议

1. **真实宿主未启动**：本轮仍全部在 `makeFakeCtx` 离线宿主上真 apply；L-4 的 `agent/pre-step` payload `turn/step` 真实形状、真实 compaction 事件名/载荷、热重载后宿主是否重调 `section.text` 仍未在真实 DSH 验证；本轮 M-1/M-4 探针通过不代表真实宿主 turn 预测一定命中（`prefetchContext` 预测 turn 与 pre-step turn 不一致时仍可能退化为 live 取数）。
2. **构建与发布校验**：H-4 修复后应在构建产物上重跑本报告关键探针（至少 H-1/H-2/M-1/M-2/M-4 的 lib 入口冒烟），并检查 `lib/` 与 `src/` 全部对应文件哈希/标记一致；不要只跑导入 `src/` 的单测。
3. **H-3 修复后的回归**：H-2 用例应补 crisis 原文、mood 正文、activity 在完整快照/长 format 下保留的断言，并新增“快照保留但 crisis 被挤掉”的负控用例；同时核对裁剪顺序在总预算紧张时（自定义 total）moment 仍最后裁、且 moment 内部不先裁危机。
4. **产品口径确认**：life 60 与 memory 600 的预算数值是主控裁定；若保持数值不变，建议在实现层先剥离 digest 固定标题/footer、压缩快照长句，让有限字数真正承载状态值；若允许调预算，应由主控重新裁定。
5. **观测**：`/voice/timings` 仍只暴露计数；breaker 的 `state()` 仅在 seam 中可用，未在 timings 暴露 open/half-open 计数；建议后续只读暴露以观察真实环境 M-4 恢复与预取浪费。

---

## 附：复现路径

- 独立探针：`node .tmp-m41b-review/probe.mjs`（可带参数 `H1 H2 M1 M2 M3 M4 M5 L1 L3 LIB` 单独跑；结果写 `.tmp-m41b-review/probe-results.json`）
- 变异负控：`node .tmp-m41b-review/mutate.mjs`（结果 `.tmp-m41b-review/mutation-results.json`；已恢复原文件）
- 定向测试：`cd dsh-plugin/lysmor-companion && node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs tests/voice-client.test.mjs`
- 全量：`cd dsh-plugin/lysmor-companion && node --test tests/`
- 构建同步核对：比较 `src/` 与 `lib/` 对应文件 SHA-256 / 关键标记；当前 `lib/index.js` 仍为 M4-1 之前旧实现（H-4）。
