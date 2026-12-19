# M3-5 阶段集成审查报告（M3：闸门与 T）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查人：rev-m3-5
- 日期：2026-12-17
- 范围：M3-1 模型分类层、M3-2 T 线载体探针与运行时、M3-3 上下文预算与装配、M3-4 接线，以及 `lib/` 最终产物
- 依据：`docs/research/2026-12-17-system-refactor.md` §5.3/§5.4/§5.5/§5.6/§3.9/§7.1 M3/§8 S-10、S-17..S-20/§8.3 负控/§6 F-18、F-19；`docs/review/m3-{1,1b,2,2b,2c,2d,3,3b,4,4b}-*.md`、`docs/review/v4-progress.md`
- 基线版本（sha256）：
  - `src/index.js` = `AA5F8132C1CBE67AE57378DD1FD7E4F6EB4563FC61434D89E426A29C556EE928`
  - `src/turn/classifier.js` = `CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8`
  - `src/turn/lane.js` = `67D8ECAD0079672D0DD01074F588EF67CA69EEE84634E2CDCA366B447812E205`
  - `src/context/budget.js` = `C352C4D630E6724E1E0091F762B7152ED9B8D320EA51395FBB0EC681DBBA48A0`
  - `src/context/assembler.js` = `0BE8EE3CA1C2C9C8A2C4EB5CD5E5FE5BC589DC7ECD59B541ECB128B703C5E58F`
  - `src/turn/say.js` = `2CE6B914ACE67B78434314D0C213D2A9A5759F4467E36D87EB1FF1DB67D5F0C8`
  - `src/config.js` = `063B2A8A3673C8720B133D33B3A09521E25175565F111323B15C3C8D55E0FD42`

## 结论

**needs_revision（1 个 high 必须在本期收口；无 blocker）。**

M3-1..M3-4 的单卡实现本身均已按各自报告关闭；最终态在假宿主 O2 形状下，S-10/S-17/S-18/S-19/S-20 与回滚/回归/变异负控全部实测符合，lib 与 src 逐文件一致。但集成后发现一个必须由 lead/负责人明确处置的 high：

- **H-1（high，集成缺口）：`src/context/assembler.js` 与 `context/budget.js` 的 W 线上下文装配没有接入生产路径。** `src/index.js` 仅 import `assembleTalkContext`（用于 T）与 `isCompactionEvent`（用于 T compaction），没有 `createAssembler` / `assembleStep` / `assembleL2` / `fitL1` 调用；W 的 `agent/pre-step` 仍是旧的 `section.js` + `promptFragment`/`recallMemories` + `withBudget(800/1500ms)` 路径。设计 §5.6 落点明确要求替换 `section.js` 装配并在 `index.js:369/410` 调用新装配器；m3-3 报告也写明「M3-4 接线时应补真实时钟/失败路径/real pre-step 调用/p95≤300ms 实测」。当前 M3-3 的分层预算、预取、召回缓存、L1 compaction 重取在生产中均不生效（只有 `assembleTalkContext` 被 T 用上）。**这是必须在本期关闭或由 lead 明确书面裁定延后到 M4 的偏差**；若接受延后，则其余问题均为 medium/low，可带标记关账。

除 H-1 外，未发现新的 blocker；S-10/S-18 的真实宿主/TTS 部分按已知原因 deferred（现网真实宿主恒 O4，S-18 p50≤1.2s 无法在真实链路实测）。

## 1. 测试实跑

| 命令 | tests | pass | fail | skipped | 备注 |
|---|---:|---:|---:|---:|---|
| 指定 11 个测试文件（m3-wiring/classifier/talk-lane/context-assembler/say-wiring/config/runtime-apply/speech-wiring/progress/events/events-sse） | 269 | 269 | 0 | 0 | exit 0 |
| 全量 `node --test tests/` | 570 | 569 | 0 | 1 | exit 0；唯一 skip 为 `tests/replay/replay.test.mjs`「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」，未设该环境变量，非 M3 失败 |

`lib/` 与 `src/` 逐文件 sha256 对比：src 文件 31 个、lib 文件 31 个、并集 31 个，**0 个不一致 / 0 个缺失**（含子目录 `context/`、`turn/`、`speech/`、`sys/`、`shared/`；`lib/index.js` sha256 与 `src/index.js` 同为 `AA5F8132…`）。

## 2. M3-1..M3-4 汇总

| 任务 | 独立审查结论 | 最终态与集成观察 |
|---|---|---|
| M3-1 `src/turn/classifier.js`（404 行） | m3-1 → needs_revision（H-1 寒暄误杀等）→ m3-1b **pass** | 规则优先→模型（maxTokens=20、250ms 预算）→低置信/超时/坏 JSON 回默认 work/L1；`gate.modelEnabled=false` 跳过模型。集成探针：talk/work/model 路径与规则 stop/backchannel 不调 llm 均通过；`obviousChitchat`「顺便今天几号」未被本地吞掉，正常走模型。遗留 L 级项见 §7。 |
| M3-2 `src/turn/lane.js`（1809 行） | m3-2 → needs_revision → 2b/2c → m3-2d **pass** | O1→O2→O3→O4 探针 5 项、isolation 须显式元信息+list/search 有效列表、restrict fail-closed、并发 inFlight/claim 去重、挂断后 closedSessions 全异步窗口复查、探针会话 dispose/retry/orphans。集成探针：O2 就绪/O4 回退/工具违规/挂断/热重载复用全部通过；真实宿主形状恒 O4。 |
| M3-3 `src/context/{budget,assembler}.js`（443+726 行） | m3-3 → needs_revision（整步 deadline 等）→ m3-3b **pass** | 模块级（预算/标题口径/预取/召回失败/单调时钟/compaction 事件识别/变异 3 组）通过。**但集成层只见 `assembleTalkContext` + `isCompactionEvent` 被 `index.js` 引用；`createAssembler`/`assembleStep`/L1/L2 分层装配在 `src/` 生产路径零调用 → H-1。** |
| M3-4 `src/index.js` 等接线 | m3-4 → needs_revision（B-1/H-1/H-2/H-3/M-1/M-2/M-3）→ m3-4b 7/8 关闭，M-2 部分，**pass（附裁定）** | 分类器入 say、T 入 index、T pre-step/speechGate/写回豁免/挂断/热重载、nudge、config 默认与归一均按报告工作。集成探针与变异负控验证见 §3/§4；H-2 单一朗读出口与 B-1 负控真红。M-2 坏映射孤儿按裁定带入 M4。 |

## 3. 设计对照表（§7.1 M3 与 §8 S-10/S-17..S-20）

### 3.1 §7.1 M3 主要交付 / 开关回滚

| 交付/开关 | 判定 | 实测依据与说明 |
|---|---|---|
| `turn/gate` 模型层 | **通过**（附 low） | 假 llm 返回 talk→/voice/say `route.route=talk, source=model`；返回 work→work/L1→父 steer；llm 调用参数 `purpose=route, maxTokens=20`。`gate.modelEnabled=false`：未知句 llm 0 次、`route.route=work, source=default, level=L1`，父 steer 1 次；「停」仍 `stop/rule/L3`、llm 0。 |
| `turn/lane` T 探针 O1–O4 | **通过**（模块/假宿主）；真实宿主 O4 | 默认 talk 关：state `enabled=false, carrier=O4, fallback=true, talkSessionId=null`，`probes.checks` 5 项齐全，进入 voice 不建 T。talk 开 + list 含 side（无 search 的真实形状）：`carrier=O4, fallback=true, checks.isolation.ok=false`，reasons 含 `O2.isolation: listSessions 结果包含 T 会话；searchSessions 不可用…`，probe 会话被 dispose，父 create 0。隔离满足：`carrier=O2, fallback=false, talkSessionId=talk-1`，5 项 checks 全 true，restrictTools(talk-1, []) 已调。 |
| TTS 闸门 / 单一朗读出口 | **部分/通过（假宿主 O2）** | speechGate T 分支绕过 T 自身 bound、按 parent voice/voiceSpeak/autoSpeak 判定；T 自身流式/轮末/入队均被 `isTalkActive` 拦截，T 回复只由 `/voice/say` 入父会话队列 `lane:'talk', kind:'chat'`。S-19 挂断后父队列只剩 cut 标记，T 队列无残留。限制：O4 ack 只在响应/UI 文本，未进朗读队列（M-2）；真实 TTS/ASR 端到端未跑（deferred）。 |
| compaction 安全 | **部分**：T 通过；W 未接入新装配器 | T：每步 `buildTalkPreStep` 重建 `assembleTalkContext`（persona+contract+digest+window，含 `TALK_CONTRACT`），实测长度 235/212 ≤1400，同 turn 同 hash 不重复注入；发送 `session/compacted` 触发 `onStep` → `agent.inject(talk-1)` 重注入契约，`compactionReinjections` 1→。W：`isCompactionEvent` 只服务 talkLane 分支，未调用 `context/assembler` 的 `noteCompaction`/L1 重取 → 归入 H-1。 |
| 长工具后台化提示 | **未实现 / 遗留** | 全 `src/` 无 longTool 后台化实现/提示文案；唯一相关是 §5.5 的静默 nudge（`progress.nudgeEnabled` 默认 false，仅 voice 通话+已绑定触发固定 filler「还在跑，稍等我一下」，不是后台化，不进对话/记忆）。`decideLane` 的 `work + longTool → answerBy:'T'` 分支在模块内存在，但 `index.js` 只在 `route==='talk'` 调 `decideLane`，work 一律 admission→W；属 §5.4(1) 设计漂移，见 M-4。 |
| 开关回滚 | **通过** | 关 T（`talk.enabled=false`）：talk 路由 → `lane=work, ack=O4_ACK, talk.reason='no-talk-lane'`，父 agent 零调用、不建 T、state O4。关分类器（`gate.modelEnabled=false`）：llm 0 次，规则优先、未知句默认 work/L1。`gate.enabled=false` 的 409 回滚由既有 M1 测试覆盖（本次未重跑独立探针）。 |
| config 默认值 §3.9 | **M3 字段通过；完整 v4 schema 部分** | `DEFAULTS.gate={enabled:true,modelEnabled:true,modelBudgetMs:250,minConfidence:0.6,defaultRoute:'work'}`；`talk={enabled:false,carrier:'probe',maxTokens:160,firstAudioBudgetMs:1200}`；`progress={nudgeEnabled:false,nudgeAfterMs:20000,nudgeEveryMs:30000}`；`interrupt.bargeCancels=false`；voice `graceMs/splitMinFirst/splitMaxFirst/splitRest=200/8/60/32` 与 §3.9 一致；非法值归一/夹取由 config 测试覆盖。§3.9 中 `schemaVersion:4`、`memory`/`presence`/`obs`、`voice.asr.mode/preview/previewMinMs/reopenMs`、`voice.tts.cacheSize/fallback` 尚未在 DEFAULTS 出现（属 M4 范围，见 M-7）。 |

### 3.2 §8 场景验收

| 场景 | 判定 | 实测证据（独立探针） | 遗留/原因 |
|---|---|---|---|
| S-10 W 跑长工具，说「顺便今天几号」 | **部分（假宿主 O2 通过；真实宿主 deferred）** | 假 llm 返回 talk；父会话 voice + task O2 talk-1 ready；emit 父 `turn/start`+`tool/call` 使 progress `phase='tool'`；POST /voice/say「顺便今天几号」→ 200 `route.route=talk/source=model`，`talk.ok=true` 文本「今天是十二月十七号。」，`ack=null`，`lane=talk`；父队列恰 1 条 `lane:'talk', kind:'chat'`，无 work 项；响应 `talk.latencyMs=0`、实测墙钟 4ms（≤1300ms）；父 agent steer/followup/inject/cancel 全 0；父 ownEvents 长度不变且不含该句；progress snapshot/digest 与事件总线均不含用户原句；T 仅收 1 次 followup，`toolViolations=0, asks=1`；发给 T 的 system 212 字 ≤1400 含 `TALK_CONTRACT`，user 段含「用户：顺便今天几号」；T 的 turn-stopping/aborted 后 outbox 空、`abortEvents=0`、无 `talk-1|` 写回账本。 | 真实宿主当前恒 O4（见 §5），T 回复路径不可达；T 关/载体失败回退仅返回 O4 ack 响应字段，未入朗读队列，用户听不到（M-2）；`firstAudioMs` 未上报（M-3）。 |
| S-17 `talk.enabled` 通话开始探针 5 项；失败 O4，UI 明示 | **部分**：后端通过；UI 明示缺失 | 默认关闭 state `enabled:false, carrier:O4, fallback:true`，`probes.checks` 5 项 `capability/isolation/restrict/lifecycle/writebackExempt`，结构 `{id,ok,detail}`；talk 开+list 含 T → O4/fallback/`checks.isolation.ok=false`/reasons 含 O2.isolation 原因/probe dispose/父零调用；隔离满足 → O2/fallback:false/talk-1/5 项全 true。真实形状（list 全量、无 searchSessions、无 forkSide/subagent）→ O4，reasons 同时含 `O2.isolation` 与 `searchSessions 不可用`，talk 句 O4 ack、父零调用、无 T followup。 | **UI 明示未实现**：`src/client.js` 无 `/talk/state`/talk/state/carrier/fallback 消费，无任何界面显示探针结论或 O4 原因（M-1）。另失败时 `probes.checks` 取最后候选 O3 的检查项而非最终 O4/O2 结论（N-3 low，reasons 仍准确）。 |
| S-18 T 已就绪长工具中问无关问题；T 首音 p50 ≤1.2s；W 不受影响；T `tool/call`=0；负控给 T 放工具必须失败 | **部分（假宿主 O2 正/负控通过；真实 p50/TTS deferred）** | 正控同 S-10：T 回复入父队列，父零调用，`stats.toolViolations=0 asks=1`，T ownEvents 无 `tool/call`。负控两形状各实测：① ownEvents 追加 `assistant/message` 文本 + `tool/call` 事件 → `/voice/say` 返回 `lane:'talk', talk.ok:false, reason:'tool-violation', ack=TALK_FAIL_ACK`，违规正文未入队，`probes.toolViolations=1`；② `assistant/message.message.toolCalls=[{id:'tc1',name:'bash'}]` → 同样 `tool-violation`，未入队，`toolViolations=2`；两例父 agent 零调用。 | 真实宿主 O4，无 T 可测首音；真实 TTS/ASR 未跑，p50≤1.2s 未实测（deferred）。`adapter.sendTalk` 只返回 `latencyMs`（文本首字到达代理），不返回 `firstAudioMs`，`probes.firstAudioSamples` 恒空、响应 `talk` 无 `firstAudioMs`（M-3）。延迟 `tool/call` 竞态 N-4 low、违规后 T 粘滞 N-5 low 仍未修。 |
| S-19 挂断：T 不再收消息；两 lane 清空；无残留会话 | **通过（假宿主 O2）**；真实宿主 O4 下无 T（N/A） | 建立 talk-1 并完成一次 T 回复后 POST `/voice/session-mode {mode:'off'}`：host `dispose` 记录含 `talk-1` 且 host 会话已删除；`/talk/state` `talkSessionId:null, carrier:O4, fallback:true`；`talk-lane.json` mappings 空 `{}`，`talkMappingStore.get(sid)=null`；父队列 items 仅 `{id:'cut-2',cut:true}` 无正文残留；再 POST /voice/say talk 句 → `lane:'work', ack:O4_ACK, talk:{ok:false,reason:'no-talk-lane'}`；T followup 数不再增加（1→1）；父 agent 零调用。 | 挂断后 `/talk/state.enabled` 变 false（即使配置 talk.enabled=true），属运行时 active 语义观察（L-7）。`talkLaneStale` 旧 lane 在下次 ensure 前保留、迟到 T 事件边界 N-7 low。 |
| S-20 热重载插件再通话不产生第二个 T | **通过（正常映射）** | 同一 STATE_DIR + 同一假宿主服务，instance1 voice 建 `talk-1`，`talk-lane.json` `{version:1,mappings:{sid:'talk-1'}}`，父 create 计数 1；cleanup(keepDir) 后 instance2 同 dir/store/服务 apply，再 voice：`/talk/state` `talkSessionId=talk-1, carrier=O2`，`probes.reused=1, created=0`，父 create 计数仍 1，host sessions 仅 `[sid, talk-1]` 无 `talk-2`。 | 映射文件损坏的 M-2 残余（坏映射→.bad 备份+告警+重建，旧 T 可能孤儿/重建新 T）仍为 medium，已由 lead 裁定接受带入 M4（M-5）；正常热重载路径不受影响。 |

## 4. 独立探针结果

- 探针脚本：`.out/m3-5-probe/m35-probe.mjs`（临时脚本，未改 `tests/`；真 `apply` `src/index.js` + 自写假 ctx/假宿主/假 llm；`globalThis.fetch` 固定拒绝，避免触网/鱼脑）。
- 基线结果文件：`.out/m3-5-probe/probe-results-baseline.json`。
- **基线：75/75 检查通过，0 失败，exit 0。** 覆盖：config 默认 6 项、S-17 默认/隔离失败/真实宿主形状/O2 就绪 12 项、S-10/S-18 正控 17 项、S-18 负控 7 项、S-19 挂断 10 项、S-20 热重载 4 项、回滚 model/talk 6 项、规则不调 llm 2 项、nudge 3 项、写回豁免（talk-1 在 store bound）4 项、T pre-step/compaction 3 项等。
- 关键实测数值：S-10 墙钟 4ms、`talk.latencyMs=0`；T system 212 字、pre-step talk-context 235 字（均 ≤1400 且含契约）；S-19 dispose `['probe-1','talk-1']`、映射 `{}`；S-20 `reused=1, created=0, parentCreates=1`；nudge 默认关/非 voice 无 filler、bound+voice 1.35s 内出现 `nudge-1` 固定文案；写回豁免 talk-1 outbox `[]`，父会话正常写回 1 条。
- 真实宿主只读核对（`D:/DSH/resources/app.asar`，244,850,868 字节，mtime 2026-12-16 16:00:44；解包到 `.out/m3-5-probe/real-host/`，只读副本）：
  1. `@deepseek-ai/dsh-agent/src/index.ts`：`AgentRegistry` 方法为 `constructor/setFactory/create/resume/createFromData/register/enter/announce/get/list`；无 `createSession/forkSide/fork/restrictTools/searchSessions/subagentCreate`。`create(options: CreateAgentOptions): Promise<AgentHandle>`（454-464）；`CreateAgentOptions` 要求 `sessionId`，`meta` 字段 `{cwd,parentSession,isSeeded,origin,delegationDepth,agentPreset}`（67-133）；`AgentHandle {agent, dispose(): Promise<void>}`（193-196）；`get(id)`（648-650）；`list()` 返回全部 live agents（656-658）。
  2. `@deepseek-ai/dsh-tools/src/index.ts:273-295`：`restrict(filter)` 必须 scoped ctx（`agent.ctx`），context-global 抛错；`allow:[]` 合法（`allow===undefined && deny===undefined` 才拒绝，空 allow 无 unknown 名），返回 disposer。
  3. `@deepseek-ai/dsh-agent-loop/src/agent.ts:117-119,177-199`：Agent 暴露 `ctx`、`followup/steer/inject/cancel`；`@deepseek-ai/dsh-session/src/session.ts:41-47,107`：`Session.header/id/ownEvents()`；`validation.ts:535-546` `buildSessionHeader` 只拷贝已知 meta 字段（`probe:true` 被忽略）。
  4. 适配器 `createHostTalkAdapter`（`src/index.js:456-797`）按上述契约发 `create({sessionId, meta:{...parentSession,origin:'side'}, agentOptions})`，保存 `{handle,agent}`，`dispose` 优先 `handle.dispose()`；`listSessions` 映射 `svc.list()` 全量 live agents，故真实形状下 `O2.isolation` 因 list 含 T 且 `searchSessions` 不可用失败 → 诚实退 O4；探针会话被 dispose；`talk.enabled` 默认 false（`src/config.js:42`），进入 voice 不调用 `startTalkEnsure` → **现网不会误建 T**。集成探针「S-17-real-shape」独立验证了该结论（O4、父零调用、无 T followup）。

## 5. 变异负控记录（真做、逐字节恢复、核对 sha256）

| 组 | 变异（仅 `src/index.js`，探针 import `src/index.js`） | 变异后 sha256（`src/index.js`） | 探针结果 | 恢复后 sha256 |
|---|---|---|---|---|
| a | `/voice/say` talk 分支入队 `queueSpeak(sid,{...,lane:'talk',...})` 改为 `lane:'work'` | `032B76A0D170F61252B364CC07F2DBC8A65E497BC5F29DD7998DB4AF08D0C501` | **真红**：75 项中 73 pass / 2 fail，exit 1。失败项：`S-10 :: T 回复入父队列 lane=talk 恰 1 条、kind=chat、无 work 入队`（队列实际 `lane:'work'`）；`S-18 :: 正控：T 回复入父队列 lane=talk（单一朗读出口）`。 | `AA5F8132…EE928` = 基线 = `lib/index.js`，逐字节一致 |
| b1（字面：仅 sendTalk 的 toolCalls 统计归零） | `sendTalk.scan` 中 `tools += toolCallsInEvent(ev)` → `tools += 0`（返回的 `toolCalls` 随之恒 0） | `7AA596B179F34CF77DCFCE7B9C5B46C7CA3990BAB565B0AF5F85AB5AD053AA84` | **未变红**：75/75 pass，exit 0。原因不是测试缺口断言缺失，而是同一违规还有第二层独立检测 `adapter.toolCallCount(talkId)`（`src/index.js:732-739`）扫描 `ownEvents` 后由 `lane.ask` 的 `countedTools` 判 `tool-violation`；记入「缺口观察（字面单层变异被双层防线掩盖）」。 | 恢复后 `AA5F8132…` ✅ |
| b2（有效：把 sendTalk 与 toolCallCount 的 toolCalls 统计全部归零，等效禁用违规计数） | b1 + `adapter.toolCallCount` 中 `n += toolCallsInEvent(ev)` → `n += 0` | `EAD69B0ABEADF73AFFAC9BDB7CB87BDD4EB7D28B040D3D0F45EB502F4A243564` | **真红**：75 项中 69 pass / 6 fail，exit 1。S-18 负控形状 A/B 均变为 `talk.ok:true` 文本入队、`toolViolations=0`：`形状A（tool/call 事件）：talk.ok=false reason=tool-violation`、`形状A：违规正文不入队`、`形状A：toolViolations=1`、`形状B（message.toolCalls）：talk.ok=false reason=tool-violation`、`形状B：违规正文不入队`、`形状B：toolViolations 递增到 2`。 | `AA5F8132…` = 基线 = `lib/index.js`，逐字节一致 ✅ |

- 变异 a/b 的探针全部输出分别保存在 `.out/m3-5-probe/probe-results-mutation-a.json`、`probe-results-mutation-b1.json`、`probe-results-mutation-b2.json`。
- 约束核对：未修改 `tests/`；未提交 git；`src/` 仅在变异窗口内临时改动并已恢复，恢复后 `src/index.js` 与 `lib/index.js` sha 均回到基线 `AA5F8132…`。

## 6. 问题清单

### Blocker
无。

### High（必须在本期收口，或由 lead 明确裁定延后）
- **H-1（high）`context/assembler.js` / `context/budget.js` 的 W 线分层装配未接线，M3-3 生产行为为空。** 证据：`src/index.js` 仅 `import { assembleTalkContext } from './context/budget.js'`（:42）与 `import { isCompactionEvent } from './context/assembler.js'`（:43）；全 `src/` 搜索 `createAssembler|assembleStep|assembleL2|fitL1` 命中只在 `assembler.js` 自身与 `budget.js` 自身；`index.js` 的 W `agent/pre-step`（:1202-1291）仍直接调 `promptFragment`/`recallMemories` + `withBudget(800/1500ms)`，系统段仍由 `section.js` 生成（:1161-1179）。影响：§5.6 的 L1≤1200/L2 分层预算、VAD 预取与哈希校验、只首步召回缓存、L1 compaction 重取在生产完全不生效；m3-3 评审已写明「M3-4 接线时应补」。**修复建议**：M3 内把 `createAssembler` 接入 `agent/pre-step`（真实单调时钟、真实 fetchL1/L2/recall 适配、compaction 事件 `noteCompaction`、p95≤300ms 量测）并保留旧路径回滚开关；若 lead 裁定 M3 只交付模块、M4 再接，请在台账记录偏离并接受 §5.6 验收延后。

### Medium（带入 M4，按题面标注）
- **M-1（medium）S-17「失败则 O4，UI 明示」未实现**：`src/client.js` 全文件无 `/talk/state` 或 `carrier/fallback/probes.checks` 消费，用户看不到载体/O4 原因/探针结论；后端已通过 `/talk/state` 完整暴露，仅前端缺失。
- **M-2（medium）O4 ack 仅在响应字段/UI 文本，不进语音队列**：`/voice/say` O4 分支仅返回 `ack: O4_ACK`（`index.js:3870-3871`），`client.js:2984` 只 `markMsg(d.ack||'')`，没有 `queueSpeak`/TTS；现网真实宿主恒 O4 且 `talk.enabled` 默认 false，talk 路由在真实通话中实际听不到任何回应（只剩界面提示），S-10 的「≤1.3s 听到回答」在 O4/默认路径达不成。
- **M-3（medium）T 首音打点缺失**：`createHostTalkAdapter.sendTalk` 返回 `{ok,text,toolCalls,latencyMs}`（`index.js:774/778/780`），从不返回 `firstAudioMs`；`lane.ask` 的 `firstAudioSamples` 因此恒空，`/voice/say` 的 `talk` 也不回传 `firstAudioMs`。S-18 的 `≤1.2s` 只有文本首字 `latencyMs` 代理与 `/talk/state.probes.firstAudioSamples=[]` 现状；真实 TTS 首音与 p50 未测，需与真实宿主/TTS 一并接线。
- **M-4（medium）「长工具后台化提示」未实现，`work + longTool → answerBy T` 未接线**：§7.1 M3 交付项缺失；`decideLane` 纯函数支持 `route:'work', toolRunning:true, toolElapsedMs>=5000` → `{lane:'W', answerBy:'T', reason:'long-tool'}`，但 `index.js:3844` 仅 `decideLane({route:'talk',...})`，work 一律 admission→父 steer；也没有任何长工具后台化/提示文案（nudge 仅静默 filler，默认关闭）。
- **M-5（medium，M-2 残余）映射文件损坏重建时旧 T 孤儿/第二个 T**：正常热重载 S-20 通过；映射损坏走 `.bad` 备份+`persistWarning`+重建（m3-wiring 与独立观察一致），旧 T 未被回收（O2 通过的假宿主 list 不含 side，`listAllTalkIds` 反查不到；真实宿主 list 全量但 O2 isolation 先失败不建 T）。按 v4-progress 裁定接受，带入 M4。
- **M-6（medium，测试保真）单元测试假宿主形状与真实宿主不一致**：`tests/m3-wiring.test.mjs` 的 `makeHost` 默认 `list()` 过滤 side、提供 `searchSessions()=>[]`；真实 `AgentRegistry.list()` 返回全部 live agents 且无 `searchSessions`。因此单测/多数既有报告的「O2 就绪」只证明桩形状；独立探针的 S-17-real-shape 已确认真实形状恒 O4。建议 M4 以真实 Registry 契约补集成测试或明确假宿主差异。
- **M-7（medium，M4 范围）§3.9 config schema v4 未完整落地**：M3 相关 gate/talk/progress/interrupt/voice 拆分参数默认值符合；但 `schemaVersion:4`、`memory`、`presence`、`obs`、`voice.asr.mode/preview/previewMinMs/reopenMs`、`voice.tts.cacheSize/fallback` 尚未实现/迁移（旧字段→v4 映射也未做），随 M4 关闭。

### Low（带入 M4/长期清理）
- **L-1 classifier 低项（m3-1/1b）**：`RouteResult.source` 用 `'default'` 与设计 §3.4 枚举不一致；`why` 泄漏清洗偏严；`gate.modelBudgetMs` 配置允许 2000ms、`routeClassifier` 上限 2000，未硬夹到设计 250ms（默认值 250 正确）；`:315` stop→L3 不可达死分支；解析器在首个 `{...}` 语法损坏时跳过并接受后续 JSON；寒暄 shortcut 记 `source:'model', confidence:1` 但未调模型。
- **L-2 lane 低项（m3-2b/2c/2d/4b）**：R-3 同步回调重入 hangup；R-4 首次 dispose 失败时 hangupHandledTalkIds 过早登记；N-3 O4 失败时 `probes.checks` 取最后候选（O3）而非最终结论（独立探针实测 O4 时 checks.detail 为 `subagentCreate 不可用`/`未创建探针会话`，真正 `O2.isolation` 在 reasons）；N-4 assistant 文本先到、`tool/call` 延迟落盘竞态；N-5 出现工具事件后 T 永久 tool-violation 直到挂断；N-6 `lastNudge` 不随 turn/end/挂断清理；N-7 挂断后旧 talkId 迟到事件进入 progress 投影边界；N-1/N-2/N-4(lane) 直接 probe 边界。
- **L-3 context 低项（m3-3b）**：L-06 L2 超时但 recall 快速成功仍整体判 recallFailed 并丢弃成功召回；L-07 fetchL2/recall 无取消（晚到结果已不入缓存但底层任务继续）；新-01 注入冻结时钟会使 deadline 退化（未来接线不得注入冻结/慢时钟）；新-02 turnCache `sid|turn` 分隔符碰撞；新-03 抛错 getter 穿透；新-04 recall 条目 `{memory}` 字段与 `memoryTextOf` 不一致。
- **L-4 T 人格固定**：`TALK_PERSONA` 是 `src/index.js:77` 硬编码常量（≤400 字），未从人格卡/精简人格派生，未按会话动态化。
- **L-5 `/talk/state` 暴露面**：仅 GET、非 GET 405、响应/事件不含用户正文或 T 回复正文（独立探针验证）；但暴露内部会话 id、候选失败明细、持久化错误与探针统计，无鉴权/loopback 专项测试，随 M4 鉴权收口复核。
- **L-6 nudge 精度**：1s tick + 一次性 setTimeout + `lastNudge` 不清理；默认关闭已验证且仅在 bound+voice 模式触发；开启后定时精度/轮次边界仍为 low。
- **L-7 挂断后 state `enabled:false`**：配置 `talk.enabled=true` 挂断后 `/talk/state.enabled=false`（运行时 active 语义），与配置语义可能混淆，建议 M4 统一展示口径。

## 7. M3 遗留到 M4 的清单

1. **真实宿主 O4 与真实联调**：真实 DSH `agents.list()` 含 side 且无 search → 恒 O4；真实 T 线、S-18 p50≤1.2s、真实 TTS/ASR 端到端、真实 `agent.ctx.tools.restrict({allow:[]})` 行为均未在真实进程实测（deferred）。
2. **H-1 若裁定延后**：`context/assembler` 接入 W pre-step（真实单调时钟、失败路径、compaction noteCompaction、预取/召回缓存、p95≤300ms 打点）与旧路径回滚。
3. **M-4**：work+longTool→answerBy T 接线 + 长工具后台化提示（§7.1 M3 遗留交付项）。
4. **M-1/M-2/M-3**：真实 T 首音打点（adapter 上报 firstAudioMs/p50）、O4 ack 进朗读队列（真正「听到」预录 ack）、前端消费 `/talk/state` 明示载体/回退原因。
5. **T 人格与上下文**：固定 `TALK_PERSONA` 改为人格卡精简派生；/talk/state 暴露面鉴权/展示收敛。
6. **M-5/M-6**：坏映射旧 T 孤儿回收（重启/热重载反查或创建前清理）与单测假宿主形状对齐真实 AgentRegistry。
7. **nudge 精度/清理**（lastNudge、tick 边界）；**L 级遗留**：classifier L-1 各项、lane R-3/R-4/N-3..N-7、context 新-01..04 与 L-06/L-07、挂断后 state.enabled 语义。
8. **config schema v4 收口**：schemaVersion/memory/presence/obs/asr preview/tts fallback 等 §3.9 其余字段与旧字段迁移（M4 范围）。

## 8. 证据文件

- 审查报告：`docs/review/m3-5-integration.md`（本文件）
- 独立探针：`.out/m3-5-probe/m35-probe.mjs`；基线 `.out/m3-5-probe/probe-results-baseline.json`；变异 `.out/m3-5-probe/probe-results-mutation-{a,b1,b2}.json`
- 真实宿主只读解包：`.out/m3-5-probe/real-host/`（来自 `D:/DSH/resources/app.asar` 只读副本）
- 测试输出：`.out/m3-5-focused-tests.txt`、`.out/m3-5-full-tests.txt`
