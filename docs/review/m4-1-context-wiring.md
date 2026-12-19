# M4-1 W 线上下文装配接线 —— 架构审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`src/index.js` M4-1 接线（createAssembler / fetchL1 / fetchL2 / recall / prefetchContext / markCompaction / W pre-step / session/compacted / session/event / voice 路由 / __lysmorTest）、`src/config.js` `DEFAULTS.context` + `BOOL_PATHS`、`tests/context-wiring.test.mjs`、`tests/index.js`
- 审查时间：2026-12-17（Asia/Shanghai）
- 被测源快照：`src/index.js` SHA-256 = `a6595aa9b4b6d0304555347bba750cf8589b1571c3e56bfc67dd283c9340db21`（变异后已逐字节恢复并复核同一 SHA）
- 结论：**needs_revision**
  - 接线主干可用：普通 W 轮、只第一步召回、预取命中、诚实降级、compaction 重注入、回滚、去重、breaker 基本语义均经独立探针通过；3 组变异负控全部命中预期红测试；定向 159/159、全量 580/581（1 skip）通过。
  - 但 §5.6-1 分层预算的字段映射存在 **2 个 high**（L1 契约被并入 persona 后截掉 `USAGE_RULES` 尾部；L2 将 fragment+快照+生命摘要全部塞进 60 字 `life` 预算导致快照/生命/片段尾部被裁掉），另有若干 medium 的预取成本、热重载重复 L1、ASR sid 缺口、breaker 冷却顺延问题。修正这些问题前不应以“§5.6 完整落地”关账。

---

## 1. 测试执行记录

命令工作目录：`dsh-plugin/lysmor-companion`，Node 实测（与仓库一致）。

### 1.1 定向测试

`node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs`

| tests | pass | fail | skipped | duration |
|---:|---:|---:|---:|---:|
| 159 | 159 | 0 | 0 | 7112 ms |

### 1.2 全量测试

`node --test tests/`

| tests | pass | fail | skipped | duration | 说明 |
|---:|---:|---:|---:|---:|---|
| 581 | 580 | 0 | 1 | 40058 ms | 唯一 skip 为既有“集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR”。本轮无瞬时红，无需重跑。 |

`tests/index.js` 已登记 `tests/context-wiring.test.mjs`（第 74 行）与 `tests/context-assembler.test.mjs`（第 73 行），全量入口覆盖 11 例新回归。

---

## 2. 独立探针结果

探针脚本（自写、经 `tests/helpers/harness.mjs` 的 `makeFakeCtx` 真 `apply(src/index.js)`，隔离 `LYSMOR_COMPANION_DIR` 与假鱼脑 fetch stub）：`.tmp-m41-review/probe.mjs`；原始输出 `.tmp-m41-review/probe-output.txt` / `mutation-results.json`。共 19 个探针，18 PASS / 1 FAIL；其中 P5x 是**故意把可疑行为判为不通过**的发现型探针，P8b 通过后其细节揭示了冷却顺延现象。所有时钟除 P8/P8b 为验证 breaker 冷却临时给 `Date.now` 加偏移外均为真实单调/墙钟；P8 结束已恢复。

| ID | 探针 | 结果 | 关键实测 |
|---|---|---|---|
| P1 | 普通 W 轮装配器注入/来源/记录/调用次数 | PASS | volatile 1 条、role=user、source=`plugin:dsh-lysmor-companion/volatile`、id=`lysmor-volatile-1`；文本含【状态】【记忆】与召回“一起去过海边”，不含 L1 全文；recordInjection 行存在（preview 173 字）；`/api/prompt-fragment`=1、`/api/recall`=1；stats.liveFetches=1、prestepCalls=1/prestepDegraded=0。**同时测到 L1：fetchL1 返回 persona=1309 字、contract=0 字，fitL1 后 text=1200 字，末尾 `USAGE_RULES` 的“状态或辅助服务不可达时如实说明哪部分不可读…”被截掉（l1TailHasFinalUsageRule=false）** |
| P2a | recall 抛错 → 诚实文案 | PASS | kind=enter；含“记忆暂时读不到”，不含“没有召回到相关记忆/没有相关记忆”；recallFailed≥1、contextStats.recallFail=1、prestepDegraded=1 |
| P2b | recall 挂起超时 | PASS | wall 304 ms；含“记忆暂时读不到”、无假空文案；recallFail=1 |
| P2c | fetchL2 抛错 | PASS | 不抛错、kind=enter；保留召回“一起去过海边”；含“此刻状态部分读不到”，不含“记忆暂时读不到”；prestepDegraded+1、recallFail=0 |
| P2d | 鱼脑整体断开 vs 读成功 0 条 | PASS | 全 reject：仅“记忆暂时读不到”（12 字），无“没有相关记忆”；读成功 items=[]：含“没有相关记忆”，无“记忆暂时读不到”——两者可区分 |
| P3 | 只第一步召回 / 跨 turn 重召回 | PASS | turn10 step1：fragment=1,recall=1；同 turn step2：fragment=2,recall=1（复用召回、L2 重建见“平静2”）；turn11 step1：fragment=3,recall=2；recallCached≥1 |
| P4a | prefetchContext 命中 + timings | PASS | 预取后 pre-step：prefetchHits=1、liveFetches=0、pre-step 期间鱼脑零新请求（累计 fragment=1/recall=1）；命中墙钟 1.54 ms，timings.last=0.62 ms；`stages.prestep_wait_ms` n=1、p50=p95=0.62 有限数；`context.assembler.prefetchHits=1` |
| P4b | /voice/say 预取 + currentTurn 已知成本 | PASS（并暴露翻倍） | /voice/say 200、route=backchannel；prefetches=1；随后 pre-step 命中；currentTurn=5 时一次 prefetchContext 发起 fragment=2、recall=2（共 4 个鱼脑 API 请求，含 `/services`+`health` 共 8 个 fetch）——预测 current 与 current+1 使懒取数请求翻倍 |
| P4c | 未命中 live 预算 | PASS（实测略超 300） | 鱼脑延迟 1000 ms，pre-step wall 313.58 ms、metrics last=312.52 ms；在 300ms 名义预算附近返回（超时后诚实降级“记忆暂时读不到”）；prefetchHits=0、liveFetches=1 |
| P5 | compaction 全路径 | PASS | 常规步不含 L1 全文；`session/event` type=session/compacted 后 compactionPending=true；下一步含完整 L1（1200 字）与【记忆】，l1Refetches 0→1，pending 清除；再下一步仅 L2、l1Refetches 仍 1；`session/compacted` 钩子后再触发一次：含 L1、l1Refetches=2、其后恢复仅 L2；payload.compaction=true 同效 |
| P5x | 未调用 section.text（热重载/前缀缺失）时常规步 | **FAIL（发现）** | 不 primeSection 时两步 volatile 均含完整 1200 字 L1（每步文本 1375 字），即 prefixMode 缺失时 includeL1 恒 true，普通步每步重复注入整份 L1 |
| P6a | assemblerEnabled=false 回滚 | PASS | 旧 volatile 头、旧“本轮相关记忆”渲染；新 assembler 零取数；prestep_wait_ms 计数不增；fragment.json/recall.json stale 写入；prefetchContext 返回 null |
| P6b | 旧路径 stale/1500 上限/800·1500 预算 | PASS | 预置 stale 在鱼脑全 reject 时回退并注明“此刻状态取自缓存/实时取数不可用:error”；超长输入 old 文本恰为 1500 字并带“状态摘要过长已截断”；首步 1000ms 慢鱼脑成功（墙钟 1019ms，1500ms 预算内），第二步 1000ms 慢鱼脑约 922ms 超时走 stale（800ms 预算仍生效） |
| P6c | rational 旧逻辑 | PASS | 含“当前模式】绝对理智”+“【时间锚】”；无召回注入；liveFetches=0、prestepCalls=0、fragment/recall=0 |
| P6d | T（isTalkActive）旧 buildTalkPreStep | PASS | talk-context 1 条、含 TALK_CONTRACT 与“小满”、171 字 ≤1400；W assembler 零取数、prestepCalls=0、鱼脑 0 次 |
| P7 | 整步/跨轮同内容去重 | PASS | 首步 1 条；同 turn step2 新增 0 条；不同 turn 相同内容新增 0 条（appendVolatile hash 命中直接 return）；L2 变化后新增 1 条 |
| P8 | breaker 基本语义 + 无双预算 | PASS | 连续 2 次 recall 失败后打开：第 1 次失败仍请求（f=1,r=1），第 2 次失败（f=2,r=2），打开期间下一步 0 新请求（f=2,r=2，墙钟 0.36~10ms）且仍 enter+“记忆暂时读不到”；时钟拨 61s 且鱼脑恢复：半开成功（f=3,r=3，召回恢复）；下一步继续请求（f=4,r=4）；静态切片确认 fetchL2/recall 适配器内**不含 `withBudget`**（无双层超时） |
| P8b | breaker 打开后 pre-step 对冷却的影响 | PASS（并暴露顺延） | 打开后 30s 再 pre-step（breaker 仍 open，无新请求），若 61s 再 pre-step 仍会因“open 状态下 breaker.failure”把 openUntil 顺延到当前+60s（实测 61s、92s 仍不恢复）；只有静默满 60s 不再触发失败（92s 直接测）才半开恢复（f=3,r=3，召回恢复） |
| P9 | config 默认/归一 + timings 不泄漏正文 | PASS | DEFAULTS.context={assemblerEnabled:true,prefetchEnabled:true}；normalizeConfig 把字符串 'false'/'0' 归一为 false；BOOL_PATHS 含两项；timings JSON 440 字符，检查“一起去过海边/基础记忆摘要/在桌前/阿澈/今天有点累/本会话就是她/记忆暂时读不到”均不出现 |

补充探针观察：冷启动首次 P1（未等待预热）曾出现第一次 pre-step 中 `/api/recall` 实际调用 0 次、recallFailed=1，且该步 metrics 耗时明显高于 300ms；等待 100ms 后重跑 P1 正常（fragment=1、recall=1）。原因与 `withBase()` 无并发 single-flight、fetchL2 与 recall 同时各自跑 `discoverEndpoint`（含 `/services` 与候选端口 health 探测）且该冷启动开销计入整步 300ms 预算有关。详见问题 M-5。

---

## 3. 设计对照表（§5.6 / §5.5-5 / §8 S-24、S-25）

| 设计条款 | 对照结果 | 证据与偏差 |
|---|---|---|
| §5.6-1 L1 人格+契约 ≤1200，每会话冻结、compaction 后重取 | **部分（high 偏差）** | 冻结与 compaction 重取成立（P5，l1Refetches 0→1→2）。但 fetchL1 把 `buildSectionText()`（人格卡+USAGE_RULES）整体放在 `persona` 字段、`contract:''`（index.js 428-430）。实测 persona 原始 1309 字 >1200，fitL1 因 contract 为空走 persona 截断，截掉 USAGE_RULES 尾部 109 字（最后一条“状态或辅助服务不可达时如实说明…”及 lysmor_send 条尾部），契约最小 200 字保护（budget.js 81-87）完全未触发 → 见 H-1。 |
| §5.6-1 L2 分层预算：life/情绪 60、关系 60、记忆 top-k 600、callState 120、note 120、interjection 120；超限按序裁剪 | **不通过（high 偏差）** | budget.js 自身正确（测试 context-assembler 通过），但接线字段错位：index.js 442-455 把 `renderPromptFragment(fragment)`（crisis/address/mood/activity/time/format）+ snapshot + life digest 全拼进 `life`，`relation:''`（address 被塞在 life 文本内）；assembleL2 对 life 做 60 字硬截（budget.js 212-218），导致 fragment 60 字之后的 activity/time/format 以及整个 snapshot/生命摘要被整体丢弃。实测 P1 注入 volatile 仅 173 字；关系预算 60 空置。记忆方面 `memories: parts.memory`（完整记忆摘要）与召回 items 同列但排在召回项之后，600 字预算下摘要可能被截/丢 → 见 H-2。 |
| §5.6-2 预取与哈希校验：key `sid|turn|hash`，命中即用，规范化全文二次校验；失败现场取 ≤300ms | **基本通过（成本/来源有偏差）** | assembler 键 `sid+'|'+turn+'|'+hash`，命中比对 normalizedText（P4a/P4b 命中）；live 不命中受整步 race 约束（P4c，实测 313ms 略高于名义 300）。/voice/say 在 admission 前预取、默认 turn 未知时预测 turn1（P4b 命中）。/voice/say 在 currentTurn 已知时同时预取 current 与 current+1 → 2×fragment+2×recall 请求/次（P4b：fragment=2, recall=2），只可能消费一个，另一个留在缓存占位/过期（不产生错记忆，因 hash+全文+turn 校验与一次性消费）；/voice/asr 路由有预取代码，但真实客户端 `lib/client.js:3008` 的 `fetch(API.voiceAsr,{method:'POST',headers:{'content-type':'audio/wav'},body:wav})` **不带 session 查询参数，也不带 x-lysmor-session/x-session 头**（只带 content-type），故真实客户端 ASR 路径 sid 恒空、预取永不触发 → M-2/M-3。 |
| §5.6-3 只第一步召回，同 turn 2..N 复用 | **通过** | assembler stepNo>1 读 turnCache（且 clearOtherTurns 按 sid 限权）；P3：turn10 step1 recall=1，step2 recall 仍 1、fragment=2；turn11 step1 recall 重新为 2。 |
| §5.6-4 compaction 安全：L1 重取并重注入，L2 每步重建不依赖历史 | **基本通过（风险点）** | P5 验证 session/event(session/compacted)、session/compacted 钩子、payload.compaction 均触发；下一步含完整 L1 且 l1Refetches+1，再下一步仅 L2；L2 每步 live 重建。注意：热重载后 section.text 未被宿主重新调用时 prefixMode 缺失 → 普通步每步重复注入整份 L1（P5x）；compaction 事件名/session/compacted 是否真实宿主存在未在真实宿主验证（见风险）。 |
| §5.6-5 诚实降级：召回失败注入“记忆暂时读不到”，与“没有相关记忆”区分 | **通过** | P2a/P2b/P2c/P2d 全过；buildMemories（assembler.js 168-177）在 recallState.ok!==true 时只返回“记忆暂时读不到”，成功空结果才追加“没有相关记忆”；被熔断时同样落“记忆暂时读不到”。fetchL2 失败不抛错、pre-step 仍 enter、degraded 计数+1。 |
| S-24 预取已开：prestep_wait_ms p50≤50ms（预热后）、p95≤300ms、不命中≤300ms | **通过但边界略超** | P4a 命中墙钟 1.54ms、timings last 0.62ms、n=1、有限 p50/p95；P4c live 未命中 313.58ms（metrics last 312.52ms），超出名义 300ms 约 12-14ms（timer 过冲，属 L 级）。复跑需多暖样本统计 p50/p95（见未覆盖）。 |
| S-25 鱼脑断开：turn 继续；“记忆暂时读不到”，不冒充没有记忆 | **通过** | P2d 全 reject → 12 字仅“记忆暂时读不到”且 kind=enter；成功 0 条 →“没有相关记忆”，二者可区分；P2c L2 失败仍保留成功召回并追加“此刻状态部分读不到”。 |
| §5.5-5 共用 digest（M2-3 已把 digestFor 切 progressProjector） | 未涉及回退 | 本次 M4-1 diff 未触碰 progressProjector/digestFor；T 路径仍走既有 buildTalkPreStep；无证据表明共用 digest 被破坏。 |
| 回滚（context.assemblerEnabled=false 旧路径） | **通过** | P6a/P6b：旧头、旧召回渲染、stale 读写、1500 上限、800/1500ms 预算（冷启成功 1019ms，第二次 800ms 预算实测 922ms 超时走 stale）均保持；P6a 确认新 assembler 零取数、不记 prestep_wait_ms、prefetchContext 返回 null。rational/T 各自旧路径 P6c/P6d 通过。 |
| 不重复注入（appendVolatile 哈希去重） | **通过** | P7：同 turn 连续步、跨 turn 相同内容均不 push（prev.hash===hash return）；内容变化后重新 push；同 turn id 复用。注意常规步 L1 重复由 prefixMode 决定（P5x）。 |
| breaker 语义与预算 | **部分（medium 偏差）** | 新路径：fetchL2/recall 只查 breaker.allow，失败抛错由 assembler 捕获；pre-step 统一 breaker.success/failure（index.js 1371-1376）；适配器内无 withBudget，无双层超时（P8 静态切片 false）。但熔断打开期间每次 pre-step 仍调用 breaker.failure，把 openUntil 重置为 now+60s，持续有轮次时无法进入 half-open 探测恢复（P8b）；prefetch 失败不更新 breaker。 |
| 观测只读 / 不泄漏正文 | **通过** | P9：/voice/timings 仅 ok/count/stages/context（numeric stats），无召回/记忆/人格/fragment 文本；metrics meta 只有 {ok:true}；contextStats 仅计数。recordInjection 的 preview 含 600 字文本仅在内存 cache/测试缝，不在 timings。 |
| config 默认与回滚开关 | **通过（待 M4-7 衔接）** | DEFAULTS.context 两项 true；BOOL_PATHS 含两项，normalizeConfig 对字符串布尔归一（P9）。 |

---

## 4. 变异负控记录（3 组，真变异→跑测试→恢复→复核 SHA）

执行脚本：`.tmp-m41-review/mutate.mjs`；结果文件：`.tmp-m41-review/mutation-results.json`。原文件 SHA-256 = `a6595aa9b4b6d0304555347bba750cf8589b1571c3e56bfc67dd283c9340db21`；每组 after 恢复 SHA 均与原始一致（restoredOk=true）。

| 组 | 变异内容（src/index.js 临时改，测试/未提交不改） | 变异后 SHA-256 | 定向测试结果（tests/context-wiring.test.mjs） | 红的用例 | 结论 |
|---|---|---|---|---|---|
| a | 去掉 compaction 的 noteCompaction（markCompaction 与 pre-step 两处）且 assembleStep 的 `compaction` 恒传 false → L1 永不重取 | `0aea18a6e3f27729c3732aa655a9f25b8632b677fa643728fcfb182629076691` | tests=11 pass=10 fail=1 skipped=0 exit=1 | 「compaction：会话压缩事件 → noteCompaction、L1 重取（l1Refetches +1）且本轮注入 L1 契约；下一普通步不再重复 L1」 | 负控有效，必需红 ✓ |
| b | recall 适配器失败/异常/breaker-open 一律吞成 `{ok:true, items:[]}`（把读失败伪装成空结果） | `9811814f9fb5a7bcd83fdc7c0f9c76df27c339190896fa2cc9a857bfd04fbecc` | tests=11 pass=10 fail=1 skipped=0 exit=1 | 「诚实降级：recall 抛错 → 「记忆暂时读不到」且无假「没有相关记忆」；pre-step 仍返回 decision」 | 负控有效，必需红 ✓ |
| c | 去掉 `ctxCfg.assemblerEnabled !== false` 判断（恒走新路径） | `e1add6802e554711d2dd26c8994b1bc77588eacac780f0648239b5bfcc49571f` | tests=11 pass=10 fail=1 skipped=0 exit=1 | 「回滚：context.assemblerEnabled=false → 旧路径（旧 volatile 头/实时取数写 stale），stale 回退可用且不产生 prestep_wait_ms」 | 负控有效，必需红 ✓ |

无负控不变红；无需记为测试缺口。恢复后 `Get-FileHash src/index.js -SHA256` = `A6595AA9B4B6D0304555347BBA750CF8589B1571C3E56BFC67DD283C9340DB21`，与变异前一致；未提交 git。

---

## 5. 问题清单

### high

**H-1 L1 契约被并入 persona 并被 1200 字预算截尾（默认数据即触发）**
- 位置：`src/index.js:427-430`（fetchL1 返回 `persona: buildSectionText(...), contract:''`）；`src/context/budget.js:65-106`（fitL1 对 contract 有 200 字保护，但 contract 为空时不生效）。
- 事实：P1 实测 `buildSectionText` 全量 1309 字；经 fitL1 输出 1200 字，`contract` 字段 0 字；`l1TailHasFinalUsageRule=false`，最后一条“状态或辅助服务不可达时如实说明哪部分不可读…”以及前一条 lysmor_send 尾部被截掉。design §5.6-1 要求“L1 人格与契约 ≤1200”，并预留 contract 最小 200 字；接线把契约（USAGE_RULES）当 persona 尾部，裁剪切掉了最需要保留的诚实降级约束，恰好与 S-25 的“诚实降级”主张相冲突。
- 修复建议：fetchL1 拆成 `const p = buildSectionParts({ ...dataRoots(), cache }); return { persona: p.persona, contract: p.rules }`（或让 buildSectionText 拆出 persona/rules 两段；理智模式不在 L1 新路径中），不要用拼接后的整段冒充 persona；用真实人格卡测 fitL1 输出，断言 contract 完整保留（或按 fitL1 规则最小保留 200 字）。

**H-2 L2 字段错位导致 60 字 life 预算裁掉 fragment 尾部、快照与生命摘要**
- 位置：`src/index.js:442-455`（`lifeParts.push(fragText); if(parts.snapshot) lifeParts.push(parts.snapshot); if(parts.life) lifeParts.push(parts.life); life: lifeParts.join('\n')`, `relation:''`, `memories: parts.memory`）；`src/context/budget.js:198-218`（life 独立按 60 字 cutText，不是总预算兜底，直接硬截）。
- 事实：renderPromptFragment 按 crisis/address/mood/activity/now/format 顺序拼多段；在其后还追加 snapshot 与 renderLifeDigest。无论 fragment 是否超过 60 字，snapshot 与生命摘要都位于 60 字之后，必然被 cutText 丢弃；fragment 超 60 字时 activity/时间锚/format 也丢；address 关系信息被塞进 life 而非 relation（relation 预算 60 空置）。P1 实测注入的 volatile 全文仅 173 字（life 段 60 字 + 记忆段等），快照/生命/片段后续内容不在注入里；旧路径 buildVolatileText 原本完整注入 snapshot/life。记忆段把完整记忆摘要当作一个字符串与召回 items 合并，600 字总预算下摘要在召回项之后容易被整体裁掉。
- 修复建议：按语义拆分——fragment 中 address 归 relation（或独立沟通字段）；mood/crisis/activity/format 与生命摘要按设计分配（若设计要 60 字 life，就应只放 60 字以内的生命/情绪摘要，而不是把整段 fragment+snapshot+life 拼接后让 cutText 随机截断）；明确 snapshot 与 fragment 是否属于 L2 预算的哪一段（预算表需补段或合并前先定优先级/裁剪策略）；memories 中召回 items 与基础记忆摘要分别排序并明确谁先被裁；为字段映射补一个“生产数据形状”的预算单测（长 fragment + 非空 snapshot + 非空 life）。

### medium

**M-1 热重载/前缀未重新取时，普通步每步重复注入完整 L1**
- 位置：`src/index.js:1377-1383`：`const includeL1 = compactionNow || !prefixMode || !prefixMode.bound`；`sectionMode` 仅在 `systemPrompt.section.text` 被宿主调用时写入（1260-1263）。宿主按会话冻结 section 至 compaction（section.js 注释及 E-01），插件热重载后新实例 `sectionMode` 为空（或绑定状态在 section 取空后才变），宿主不再重新调 section.text。
- 事实：P5x 不调用 section.text 时，step1/step2 两条 volatile 均包含完整 L1（每步 1375 字，其中 L1=1200）；普通步本应只注入 L2，且 appendVolatile 的 hash 去重因 L2 每步变化无法阻止。
- 建议：区分“前缀从未建立/当前实例没观测到”与“稳定前缀真正需要补”；热重载应通过持久化/轻量方式得知宿主已冻结的前缀是否存在，或仅对首个普通步补一次 L1（记录已补状态），不要每步 `includeL1`；至少避免在 `prefixMode` 缺失时每步重复整份 L1。补充热重载/前缀未 prime 的回归测试。

**M-2 /voice/asr 预取在真实客户端不可达（sid 恒空）**
- 位置：`lib/client.js:3008` 实际提交 `fetch(API.voiceAsr, { method:'POST', headers:{'content-type':'audio/wav'}, body:wav })`；`src/index.js:3860-3867` 仅从 URL `session` 查询参数或 `x-lysmor-session`/`x-session` 头读 sid。
- 事实：客户端 ASR 请求不带任何 session 标识，所以 `sid===''` → 不调用 prefetchContext；§5.6-2 所说“VAD 开始说话/首个 ASR preview 预取”在真实语音链路只剩 /voice/say 识别完成后、admission 前的一次预取（不是说话早期/预览阶段）。虽然 /voice/say 预取仍让 P4a/P4b 通过，但 ASR 路由的 3866 行在现网客户端是死分支。
- 建议：在客户端 ASR fetch 的 URL 加 `?session=` + encodeURIComponent(sid)（或明确头），并补一条客户端到路由的接线回归；明确 ASR preview 是否真的存在（当前是一次整段转写完成），按实际阶段写文档/验收口径。

**M-3 /voice/say 预测 current+current+1 使鱼脑请求翻倍，缓存占位/过期成本**
- 位置：`src/index.js:491-503`：currentTurn 已知时 `turns.push(n, n+1)`，循环对每个 turn 调 `assembler.prefetch`；assembler 每个 prefetch 都并发调用 `fetchL2`+`recall`（runPrefetch）。另 /voice/say 对 backchannel 等不产生 W pre-step 的轮次也先预取。
- 事实：P4b 实测 currentTurn=5 时一次 prefetchContext 发 fragment=2、recall=2（加 /services、/api/health 共 8 fetch）；其中只有 pre-step 对应 turn 的 entry 会被消费，另一个 entry 留 30s 或占 maxPrefetch=16 名额（不会错注入，hash+norm+turn 验证与一次性消费保证了正确性，但成本翻倍且可能挤掉真正有用的预取）。即使 pre-step 的实际 turn 与预测不符（见 L-4），两路都成废请求并触发 live 再取。
- 建议：仅在确实需要覆盖“旧轮尾部或新一轮前”且能用更精确信号（turnBefore/turn 事件）时预取一个候选；或改成同一文本只保留一个通用 prefetch（按 sid|hash，不绑定 turn 预测），命中后再校验 turn；对 backchannel/明确不进入 W pre-step 的轮次跳过预取；给 /voice/timings 暴露 prefetch discard 计数以便真机核算成本。

**M-4 breaker 打开期间 pre-step 的 failure 会把冷却顺延，持续活跃时无法恢复**
- 位置：`src/index.js:1371-1376` 在 assembleStep 返回 degraded/recallFailed 时一律 `breaker.failure(b)`；`src/resilience.js:42-54` 每次 failure 都设置 `openUntil = t + cooldownMs`（60s），无 open 状态保护。
- 事实：P8 显示第 1 次失败（fails=1）不开、第 2 次失败打开；P8b 显示打开后 30s 再 pre-step（无新鱼脑请求）把 openUntil 顺延到 30+60=90s；若 61s 再 pre-step 则顺延到 121s，实测 61s 与 92s 均仍不恢复；只有连续 60s 没有 pre-step 才在 92s 后半开恢复。真实对话通常每几十秒就有一轮，熔断可能长期不探测恢复（一直注入“记忆暂时读不到”）。另外 prefetch 失败不调用 breaker.failure，breaker 只在 pre-step 更新。
- 建议：breaker 只在“closed→失败累计”或“half-open 探测失败”时 failure；已经 open 时 short-circuit（显式返回 breaker-open 原因，不再调用 failure 顺延 openUntil），或让 resilience.failure 在 open 状态不重置 openUntil；给 breaker 暴露 state 便于探针/观测（或在 /voice/timings 计数 breakerOpen/halfOpen 探测次数）。

**M-5 冷启动/热重载首次 pre-step：withBase 无 single-flight，fragment 与 recall 并行各自 discoverEndpoint 吃掉 300ms 预算**
- 位置：`src/index.js` `withBase()`（若 `!base` 就 `await discoverEndpoint`，无 in-flight promise 复用）；fetchL2 与 recall 适配器第一步并发调用；discoverEndpoint 先做 /services（timeout 1500ms）再逐个候选 /api/health（各 3000ms）。冷启动/每次插件重载 `base` 为空。
- 事实：独立探针首次 P1（未预热）实测 `/api/recall` 0 次、recallFailed=1，首次步 metrics 明显超出 300ms（同一进程预热后 P1 fragment=1/recall=1 正常）；代码上并发两次 discovery 是确定存在的重复开销，且全部落在 300ms 整步预算内，容易让首次真实对话退化且浪费。
- 建议：`withBase` 用共享 inflight Promise（或提前在 apply 预热/后台发现，不占用 pre-step deadline），至少避免 fetchL2/recall 并发双 discovery；为冷启动首步预算补探针（不预热、慢 discovery）。

### low

**L-1 名义预算 300ms 的真实墙钟略超**
- 位置：assembler.js:443-446/185 默认 stepBudgetMs=300；`src/index.js:1360-1367` 以 metrics 记 prestep_wait_ms。
- 事实：P4c 慢鱼脑场景 wall 313.58ms、metrics last 312.52ms（P2b 304ms），均略高于 300ms；S-24 要求不命中 ≤300ms，严格按墙钟计超约 4-14ms（timer 过冲/事件循环）。属可接受量级但建议在 S-24 记录里明确“300ms 预算+调度过冲”的容差，或把内部 deadline 设 280ms 留余量。

**L-2 底层 bridge 请求 AbortSignal.timeout(2500ms) 不随 assembler/prefetch 超时取消**
- 位置：bridge.js promptFragment/recallMemories 各自 `signal: AbortSignal.timeout(FRAGMENT_TIMEOUT_MS || 2500)`；assembler raceSettled 300ms/prefetch 800ms 只停止等待，不取消底层 fetch。确认没有 withBudget 双重阻塞（P8 静态检查适配器无 withBudget），但超时后的请求仍可在后台存活至 2.5s（若连接挂起会占资源/晚到结果被 invalidated 丢弃，不会污染缓存：finalizePrefetch 检查 token/invalidated）。低风险，可考虑用共享 AbortController 把 assembler 超时传到 fetch。

**L-3 contextStats 双写别名键、语义重复**
- 位置：`src/index.js:425` 初始 `{ prestepCalls, prestepDegraded, recallFail, prefetches, prestep_degraded, recall_fail }`；1369-1370 同时自增两套；/voice/timings 全量返回。可能是为兼容旧字段，但增加误读/漂移风险；建议在 M4-7/后续收敛为一套或在注释标明 deprecated 别名。

**L-4 真实宿主 payload.turn/step 形状未验证**
- 位置：`src/index.js:1358-1366/1318`：turn 来自 `payload.turn`；step 缺失时缺省 1。assembler key turn `turnKeyOf` 将 undefined→'na'；prefetchContext 预测 turn 为 1/2 或 current/current+1（数字/字符串）；若真实宿主 pre-step payload 无 turn（或 turn 形态不同），预取 key 永不匹配且每次 step 缺省为 1 会导致每步都召回（违反“只第一步召回”）。现有测试与探针都传数字 turn/step。需在真实 DSH 宿主抓一次 pre-step payload 或对宿主签名做适配（例如从 agent/session 取稳定 turn/step），并把缺失 fallback 做保守处理。

**L-5 打点/诊断边界**
- /voice/timings 经 P9 验证不泄漏正文（440 字只含计数/统计）；`cache.injections` 的 preview 含最多 600 字注入原文（index.js 401），仅内存诊断且有 recordInjection，非路由暴露；测试缝 `__lysmorTest` 仅 LYSMOR_TEST_HOOKS=1 暴露 assembler/stats/prefetchContext，生产不挂。保持现状即可，如未来把 cache.injections 暴露到面板需另做脱敏。

---

## 6. 未覆盖与后续建议

1. **真实宿主探针**：本轮所有 apply/pre-step/compaction 均在 `makeFakeCtx` 离线宿主上，真实 DSH 宿主未启动；需在真机确认：
   - `agent/pre-step` payload 的 `turn`/`step` 字段是否始终存在、类型与取值（决定预取 key 命中与“只第一步召回”是否在真实工具循环成立，对应 L-4）；
   - 真实 compaction 事件名/载荷（本轮覆盖 `session/event` 中 type/reason 含 compact、`session/compacted` 钩子、payload.compaction/compacted/event 标记；若宿主只有其他事件名则 W 重注入不会触发，需按真实名单补 listen）；
   - 热重载后宿主是否重调 `systemPrompt.section.text`（M-1 的真实触发频率）。
2. **/voice/asr 真实链路**：当前客户端不带 sid，ASR 预取实际未触发（M-2）；修复后需补客户端+路由端到端回归，并确认 ASR 阶段是否真能拿到“部分文本”（目前 transcribe 是一次完整响应）。
3. **S-24 统计样本**：独立探针单次命中 last=0.62ms、墙钟 1.54ms、live 313ms；全量 p50/p95 需在预热后多次真实/回放采样（至少 20 次）再与 ≤50ms/≤300ms 门禁对照；建议把 prestep_wait_ms 的冷启动首步与预热后样本分开统计（或打标 warm/cold）。
4. **M4-7 config v4 衔接**：本卡只加 `DEFAULTS.context` 与 `BOOL_PATHS`；M4-7 的 schema v4/迁移/配置面板必须保留 `context.assemblerEnabled`、`context.prefetchEnabled`（默认 true，字符串布尔归一，面板/导出/回读不丢），并决定 L-3 双写计数是否收敛。本轮未看到 config v4 代码，无法核对 schema 迁移。
5. **H-1/H-2 修复后的回归**：需补真实数据形状的断言——L1 拆分后 `contract` 保留尾部规则；L2 长 fragment + 非空 snapshot + 非空 life + 召回摘要各自在预算内的渲染结果与裁剪顺序（当前 context-wiring 只断言“有【状态】【记忆】”，未断言 life/snapshot 内容保留，因此 H-2 不由现有测试守护）。
6. **breaker 观测**：seam 未暴露 breaker 状态（本轮靠 fish 调用计数 + 时钟偏移推断）；建议暴露只读 state/计数并在 /voice/timings 可见，便于真实环境发现 M-4 的冷却顺延。
7. **预取缓存规模**：maxPrefetch=16/30s 的占位与淘汰由代码阅读+请求计数确认，未直接读取内部 Map；M-3 修复后建议加一个 current+1 不污染/不双请求的回归。

---

## 附：复现路径

- 探针：`node .tmp-m41-review/probe.mjs`（结果打印 + `lysmor-m41-probe-results.json` 在系统 temp）
- 变异：`node .tmp-m41-review/mutate.mjs`（结果见 `.tmp-m41-review/mutation-results.json`）
- 定向测试：`cd dsh-plugin/lysmor-companion && node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/section.test.mjs tests/speech-wiring.test.mjs`
- 全量：`cd dsh-plugin/lysmor-companion && node --test tests/`
