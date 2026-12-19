# M3-4 接线审查报告（分类器 / T 线 / speechGate / 写回豁免 / 挂断 / 热重载 / nudge）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：[config.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/config.js>)、[say.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/say.js>)、[index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>)、[m3-wiring.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs>)（16 例）、[tests/index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/index.js>) 登记。
- 设计依据：[2026-12-17-system-refactor.md](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §3.9、§5.3、§5.4、§5.5、§7.1、§8 S-10/S-17..S-20 与负控要求。
- 基线 SHA-256（审查开始）：
  - `config.js` `063B2A8A3673C8720B133D33B3A09521E25175565F111323B15C3C8D55E0FD42`
  - `src/turn/say.js` `8185D8995104C12D8E2AD44832C9D5385E4A716101F42B9C74A7FFF8E203723B`
  - `src/index.js` `7DD12DEF7657831737FE963EEDE9DF930119DC0F2B367AFCE82ED414BBF23DFD`
  - `src/turn/lane.js` 开始审查时 `AA18F0298D5CDB25B926DB3D23AD88800283B5D9451D2AE5F95D9C9669AC9FE5`（1773 行，M3-2 终态）。审查过程中该文件于 19:46:51 被外部改动为 `67D8ECAD0079672D0DD01074F588EF67CA69EEE84634E2CDCA366B447812E205`（非本审查修改）；`index.js/config.js/say.js` 哈希始终未变。独立探针与 `m3-wiring` 在当前 lane 上复跑结果一致。
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`；仅临时变异 `src/index.js` 做负控并逐字节恢复；未提交 git。

## 结论

**needs_revision**。

基础接线（config 默认/归一、分类器规则→模型→默认降级、`gate.modelEnabled`/`talk.enabled` 可关、O4 回执、假宿主 O2 ensure/复用/挂断/热重载映射复用、pre-step 上下文、写回豁免、nudge 默认关闭与重复节流）大部分按设计工作；但存在 1 个 blocker、3 个 high、3 个 medium：

1. **B-1（blocker）**：`createHostTalkAdapter` 没有任何 `toolCallCount` / ownEvents 工具调用检查，`sendTalk` 始终返回 `{ok:true,text,latencyMs}`；lane 的 `tool-violation` 判据拿不到 `toolCalls`，真实链路下 T 调工具仍被当成功并把正文入队。S-18 负控实测失败。
2. **H-1（high）**：`routeCallModel` 调用宿主 `llm.stream` 时丢掉了 `maxTokens: 20`（实际参数仅 `provider,model,system,messages,signal,purpose`）。
3. **H-2（high）**：`speechGate` T 分支虽绕过 bound 通过，但 T 的 `turn-stopping` 朗读把正文入到 `talk-1` 自己的队列且 `lane:'work'`，不是父会话 `lane:'talk'` 队列；客户端只轮询父会话，T 队列成不可达残留。
4. **H-3（high）**：真实已安装 DSH 宿主适配契约与实现的 `createHostTalkAdapter` 不匹配：`@deepseek-ai/dsh-agent` 的 `agents` 服务有 `create/get/list`，没有 `createSession/forkSide/restrictTools/searchSessions`；`agents.create(options)` 需要 `sessionId` 等并返回 `{agent, dispose}`，适配器传 `{parentSession,origin,meta}` 且按 `.id` 解读；真实宿主下 T 探针会失败恒退 O4，且 `dispose` 也不匹配（handle.dispose 未保存）。
5. **M-1（medium）**：S-17 要求的探针 5 项结论未在 `/talk/state` 暴露（仅聚合 stats + 失败 reasons 字符串），`recordTalkResult` 丢弃了 `r.checks`。
6. **M-2（medium）**：映射文件损坏时静默 `{}` 并新建 T，旧 T 仍存活成孤儿（S-20 双 T 风险）；仅映射完好时热重载复用通过。
7. **M-3（medium）**：变异 a（删除三处写回豁免 `isTalk` 判断）后 16/16 仍绿，未按要求打红 → 测试存在判别缺口（外层事件守卫与未绑定 inactive 分支掩盖）。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令/时点 | tests | pass | fail | skipped | exit | 备注 |
|---|---:|---:|---:|---:|---:|---|
| 指定 7 文件命令（初始，lane 改动前） | 124 | 124 | 0 | 0 | 0 | duration 6565ms |
| 指定 7 文件命令（当前树，lane 改动后复跑） | 124 | 124 | 0 | 0 | 0 | duration 6489ms |
| `node --test tests/`（初始，lane 改动前） | 558 | 557 | 0 | 1 | 0 | duration 35971ms |
| `node --test tests/`（当前树复跑） | 562 | 561 | 0 | 1 | 0 | duration 36053ms；期间并行新增 4 例 |

- skip 为 [replay.test.mjs:401](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/replay/replay.test.mjs#L401>)：未设置 `LYSMOR_SESSION_DIR`，不是 M3-4 失败。
- `tests/index.js` 已登记 `./m3-wiring.test.mjs`（第 76 行）；现有测试未见为本卡放松断言；`m3-wiring.test.mjs` 16 例无 skip/todo。

## 2. 设计对照表

| 设计点 | 判定 | 代码/探针证据 |
|---|---|---|
| §3.9 `gate/talk/progress` 默认值 | 通过 | 探针 `config.defaults`：`gate={enabled:true,modelEnabled:true,modelBudgetMs:250,minConfidence:0.6,defaultRoute:'work'}`；`talk={enabled:false,carrier:'probe',maxTokens:160,firstAudioBudgetMs:1200}`；`progress={nudgeEnabled:false,nudgeAfterMs:20000,nudgeEveryMs:30000}` |
| 字符串布尔归一、NUM_RANGES 夹取、`gate.defaultRoute` 非法归 `work` | 通过 | 探针 `config.normalize` 11 项 fixes：`'false'/'0' → false`、`'true' → true`、预算 5→10/9999→2000、minConf 2→1/-1→0、talk.maxTokens 1→16/5000→1000、firstAudio 99999→10000/10→200、nudge 1→1000/999999→600000/0→1000、defaultRoute `stop`/`bogus` → `work` 且留 fixes |
| §7.1 关 `gate.modelEnabled` 回规则+默认 work | 通过 | 探针 `classifier.modelEnabled=false`：llm 调用 0、`route:'work', source:'default', level:'L1'`、父 steer 1 次；`停` 规则 `stop/L3/cancel` 且 llm 0 |
| 分类器模型输出 talk/work | 部分通过 | talk→`source:'model',route:'talk'`，默认 talk 关闭→`lane:'work', ack:O4_ACK`，父 0 调用；work→model/L1、steer 恰 1 次；低置信 0.3 / 坏 JSON / 抛错 / budget 20ms 超时（35ms 返回）→default work/L1；llm 服务缺失→default work 不 500；**但传给 llm 的参数缺 `maxTokens:20`**（H-1） |
| §7.1 关 `talk.enabled` 回 O4 | 通过 | 探针 `T.O4 default`：`talk.enabled=false` + voice 模式 → talk 句 `lane:'work'`、`ack:'稍等，我手头还在忙，做完再答你'`、`talk:{ok:false,reason:'no-talk-lane'}`、父 0 steer/followup/inject/cancel、createSession 0、outbox 空、state enabled false/carrier O4/fallback true/talkSessionId null、非 GET `/talk/state` 405、响应无用户正文。未开 voice 模式仍按绑定走 O4（只要求 bound，不要求 voiceMode） |
| `gate.enabled=false` 回滚 | 通过 | 409 `GATE_DISABLED`，llm 0，父 0 调用 |
| T 是升级路径（talk 走 T，work/stop 不受影响） | 通过（work 长工具路径见 L-1） | 假宿主：`talk` → T followup 1 次、父调用 0；`work` → 父 steer 1 次、T followup 0；`stop` → 父 cancel 1 次、无 T |
| S-10 长工具中 talk 由 T 答、W 不受影响 | 假宿主通过；真实宿主见 H-3 | 父已 `turn/start + tool/call` 在工具中：talk 句 → T 回复入父 `/voice/queue` `lane:'talk'`，父 agent 调用 0；T 消息不含工具名/参数/结果（`secret_tool_xyz/secretarg/secretresult` 均未出现）。注意仅测到假宿主即时回复，未量真实首音 p50≤1.2s |
| S-17 探针 5 项、失败 O4 且 `/talk/state` 明示 | 部分失败（M-1） | 失败路径：无 create 能力的宿主 → `/talk/state` `carrier:'O4', fallback:true, talkSessionId:null, reasons` 12 条含 `O1.capability: forkSide 不可用` 等；发 `talk/probe ok:false`；talk 句回 O4 ack；父 0 调用。**但成功/失败 `/talk/state.probes` 仅聚合计数，无 5 项 checks 结论** |
| S-18 T `tool/call=0` 隔离与负控 | **失败（B-1）** | 假宿主 `ownEvents` 在 followup 后追加 `tool/call` + `tool/result` + assistant 消息带 `toolCalls`：`/voice/say` 仍返回 `lane:'talk', talk:{ok:true,text:'这是带工具调用的回答'}`，父队列出现该正文，`/talk/state.probes.toolViolations=0`；未返回 `tool-violation` |
| T 四不做：不写鱼脑/不引用工具细节/不声称完成 | 部分通过 | 写回豁免实测 turn-stopping + turn/end(aborted) outbox 空、`abortEvents=0`、无 `talk-1|` 写回账本、session-state 无 talk-1；父正常写回仍写入 outbox（source=text）；T 消息 digest 不含工具名/参数/结果。但“不调工具”的检测/限制见 B-1/H-3 |
| S-19 挂断清理 | 假宿主通过；真实宿主与 T 朗读队列见 H-2/H-3 | `voice/mode off` → `dispose('talk-1')`、host 会话删除、映射清除、`talk/state` talkSessionId null/carrier O4/enabled false/fallback true、发 `talk/hangup`；之后 talk 句 `lane:'work'` O4 ack、父 0；再次 voice → stale lane 重建新建 `talk-2`（旧 closedSessions 不复用）。未测真实宿主 dispose；speechGate 入到 talk-1 队列的项挂断未清 |
| S-20 热重载不产生第二个 T | 映射完好时通过；损坏时失败（M-2） | 同 STATE_DIR 新 harness：ensure 探测后 exists('talk-1') 真，复用持久映射，父 createSession 总数仍 1、state talk-1、stats reused=1；映射指向不存在 talk-999 时遗忘并新建 talk-1；**talk-lane.json 损坏时新建 talk-2 且旧 talk-1 仍存活（create 总数 2）** |
| T pre-step 上下文四段 ≤1400、不要求 T 绑定 | 通过 | 探针：talk-1 不在 store 绑定仍注入一条 `talk-context`（id `lysmor-talk-ctx-5`, role user, source `plugin:dsh-lysmor-companion/talk-context`），含 `TALK_CONTRACT`、固定 persona `小满`、digest 字段（`elapsed: 0s` 等）、窗口原文，总长 188 ≤1400；同 decision 二次不重复；compaction 事件触发 `inject` 一条契约消息，下一步重建 |
| 写回豁免父会话正常写回 | 通过 | 见上，父 outbox 记录 `sid=s-rev, source=text, user/assistant` 正确，无 T 内容混入 |
| speechGate T 分支（T 绕过 bound、voice 配置启用） | 分支通过但队列归属/ lane 错（H-2） | 父 voice 模式、voice.enabled/autoSpeak true、T 未绑定：T 的 `agent/turn-stopping` 能通过门禁入队；实测进 `talk-1` 队列 `{lane:'work',kind:'final'}`，父队列空；父未绑定仅 talk 映射时同样通过。设计要求的 `lane:'talk'` 与客户端父会话轮询不一致 |
| nudge 默认关闭 / 开启阈值 / 重复 / 不进写回 | 通过（边界风险见 L-2） | 默认 `nudgeEnabled:false` 等 1.3s filler=0；开启 `1000/1000` 1.35s 内 `/voice/queue` 出现 `kind:'filler', id:/^nudge-\d+$/, text:'还在跑，稍等我一下'`，父 agent 调用 0、outbox 空；续等到约 2.65s 累计 2 条，间隔 1010–1013ms；`turn/end` 后 1.2s 不再新增 |
| `/talk/state` 非 GET 405、响应不含用户正文/回复 | 通过 | 405；带唯一用户句 `秘密暗号葡萄园XYZ` 与 T 回复 `T的秘密回复只在队列` 的场景，state/事件 JSON 均不含二者；state 仅 enabled/carrier/fallback/reasons/talkSessionId/probes；无正文泄漏。暴露面风险见 L-3 |

## 3. 独立探针结果

- 自写脚本（仓库外）：`C:/Users/ADMINI~1/AppData/Local/Temp/rev-m34-probe.mjs`，使用 [harness.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/helpers/harness.mjs>) + 临时 `LYSMOR_COMPANION_DIR`/config；未改仓库测试文件。
- 结果：**33 例，29 pass / 4 fail（exit 0，失败为断言捕获的产品缺陷）**；在 lane 改动前（AA18…）与改动后（67D8…）各跑一次，结果一致：

1. `classifier.talk+llm args` FAIL：`maxTokens expected 20, actual=undefined keys=provider,model,system,messages,signal,purpose`。其余断言（route/source/confidence/O4/lane/ack/llm 调用 1 次/purpose/provider/model）通过。
2. `T.S17 checks exposed in /talk/state?` FAIL：`probes` keys 只有 `probes,probesFailed,created,reused,hangup,compactionReinjections,toolViolations,asks,emptyReplies,firstAudioSamples,orphans`，无 5 项 `checks`。
3. `T.S18 NEGATIVE tool/call` FAIL：见上，实际 `talk.ok:true`、正文入父队列、`toolViolations=0`。
4. `speechGate T queue destination/lane contract` FAIL：实际父队列 `items:[]`，`talk-1` 队列 `[{lane:'work',kind:'final',text:'通话线语音门禁回复。'}]`。

通过项摘要：config defaults/normalize；classifier work/lowConf/badJson/throw/timeout/stop/modelOff/noLlm/gateDisabled；O4 默认与无 voice 模式；T 启用 ensure(`talk-1`, origin side/meta parent/restrictTools `[talk-1,[]]`/state O2/probe 事件无正文)；S-17 失败 O4+reasons；T say 入父队列且父 0 调用、无工具细节；空回复超时 fail ack 不入队；work 路由 steer 不调 T；pre-step/compaction；写回豁免+父写回；speechGate 绕过 bound；挂断/再 ensure talk-2；热重载复用；映射损坏降级观察（旧 T 孤儿）；stale 映射替换；nudge 开关/重复/结束停止；state 隐私与 405。

## 4. 变异负控记录

基线 `src/index.js` SHA-256 `7DD12DEF7657831737FE963EEDE9DF930119DC0F2B367AFCE82ED414BBF23DFD`。每组实际写盘、运行 `node --test tests/m3-wiring.test.mjs`，`finally` 写回原 Buffer 并校验 SHA 与逐字节一致。结果文件（临时）`rev-m34-probe-results.json` / 运行输出见下：

| 组 | 变异内容（index.js） | 变异后 SHA-256 | m3-wiring 结果 | 判定 | 恢复 |
|---|---|---|---|---|---|
| a | 删除三处写回豁免 isTalk 判断：`writebackTurn` 的 `if (isTalkActive(sid)) return {written:false,...'talk'}`、`handleAbortedTurn` 的 `if (!sid || isTalkActive(sid)) return`、turn-stopping 写回前的 `if (isTalkActive(sid)) return` | `26121194957A94035607CBF2134F99370858A07FF0593828C5BE012178A77FA3` | exit 0；16 tests / 16 pass / **0 fail** | **未变红 = 缺口（M-3）**：`session/event` 外层 `!isTalkActive(evSid)` 守卫仍挡住 abort；`writebackTurn` 又被 `isActiveSession('talk-1')===false` 兜住 | 原 SHA `7DD1…`，byteIdentical=true |
| a2（补充诊断，非要求组） | 在 a 基础上同时去掉 `session/event` 外层 `!isTalkActive(evSid)` 守卫（`if (evSid && !isTalkActive(evSid))` → `if (evSid)`） | `E3EBDF572301932F6127D48DA72FF0A705E3F2EDAD3B471EF416B7BEDB6F3561` | exit 1；16 / 15 pass / **1 fail**：`T 写回豁免：talk 会话 turn-stopping 与 turn/end(aborted) 都不写 outbox/鱼脑` | 变红仅靠 `sayDiag.abortEvents===0` 断言；outbox 仍空（因 inactive），说明显式写回豁免并非测试直接承载点 | 原 SHA，byteIdentical=true |
| b | `sayService` 注入的 `modelEnabled` 回调改为恒 `() => true`（`gate.modelEnabled=false` 仍进入模型层调 llm） | `848C31D9E677CA11E4D5FFCA9696EFFD0A173AE6F6F871368FC60E98E6040D89` | exit 1；16 / 15 pass / **1 fail**：`分类器：gate.modelEnabled=false → 不调 llm、规则 null 回默认 work/L1；规则句「停」不调 llm` | 符合预期打红 | 原 SHA，byteIdentical=true |
| c | 去掉 nudge 默认关闭守卫：`if (pcfg.nudgeEnabled !== true) return` → `if (false && pcfg.nudgeEnabled !== true) return` | `5C57B6F3BC985C3FBFEAE137E4D97085A66AD9F673C1553C0750B4E0180F2CB7` | exit 1；16 / 15 pass / **1 fail**：`nudge 默认关闭：同样等待 1.3s 不出现 filler` | 符合预期打红 | 原 SHA，byteIdentical=true |

恢复后复跑：`src/index.js` SHA 与基线一致 `7DD1…`；`m3-wiring` 16/16 pass；`config.js/say.js` 哈希仍为基线；`lane.js` 为外部改动后的 `67D8…`（本审查未改 lane）。

## 5. 问题清单

### B-1（blocker）T 工具调用违规在真实接线下永远检测不到（S-18 负控失败）

- 位置：[index.js:572-619](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L572-L619>) `createHostTalkAdapter().sendTalk`：只把 `ownEvents` 里的 assistant 文本抽成 `{ok:true,text,latencyMs}`，没有统计 `tool/call`、assistant `toolCalls`；adapter 未提供 `toolCallCount`（全文件 grep 无）。[lane.js:1513-1602](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1513-L1602>) `ask` 只从 `res.toolCalls` 或 `adapter.toolCallCount(talkId)` 判违规。
- 证据：`tests/m3-wiring.test.mjs` 16 例没有工具违规负控；独立探针 `T.S18 NEGATIVE`：假 T 的 ownEvents 追加 `tool/call`/`tool/result` 且 assistant message 带 `toolCalls:[{id:'tc1',name:'secret_tool'}]`，`/voice/say` 返回 `talk:{ok:true,text:'这是带工具调用的回答'}`，`/voice/queue` 出现该正文，`probes.toolViolations=0`。
- 影响：S-18 负控（给 T 放工具 tool/call=0 必须失败）不成立；即使 T 真调用了工具，正文仍会入队；目前只依赖 `restrictTools([])` 提示/限制层，没有事实检测与 fail-closed。
- 建议：`sendTalk` 在读取 assistant 文本同时扫描同 baseline 之后事件中的 `tool/call`（含 `data.call`/`message.toolCalls` 等实际宿主形状）并返回 `toolCalls` 计数；或 adapter 提供 `toolCallCount(talkId)` 从 ownEvents 计数；lane.ask 已有判据可直接复用。补一条与验收一致的假宿主负控（要求 `tool-violation` 且不入队）。

### H-1（high）分类器模型请求未传 `maxTokens: 20`

- 位置：[index.js:4093-4110](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L4093-L4110>) `routeCallModel`：构造 `svc.stream({provider, model, system, messages, signal, purpose:'route'})`，没有把 `r.maxTokens`（[classifier.js:329-335](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/classifier.js#L329-L335>) 已传 20）转发给宿主 llm.stream；`createClassifier` 的 maxTokens 只停在 classifier 层。
- 证据：独立探针捕获的 llm 参数 keys = `provider,model,system,messages,signal,purpose`，`maxTokens=undefined`；`purpose==='route'`、provider/model 来自 config 均正确。
- 影响：设计 §5.3 模型层明确规定 `llm.stream({purpose:'route', maxTokens:20})`，当前分类请求可输出长文，250ms 预算与输出成本不可控（classifier 只截断 4096 字符）。
- 建议：`routeCallModel` 传 `maxTokens: Number.isInteger(r.maxTokens)&&r.maxTokens>0 ? r.maxTokens : 20`（并核对真实宿主 llm stream 的参数名/格式），加探针断言。

### H-2（high）speechGate T 分支的朗读入错队列且 lane 标为 work

- 位置：[index.js:1146-1163](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1146-L1163>) `speechGate` 对 T 取 parent 的 voice 模式/配置后返回 v；但 `speakStreamFrame`（[index.js:1350-1414](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1350-L1414>)）与 `agent/turn-stopping` 朗读（[index.js:1632-1683](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1632-L1683>)）仍用 `sid=talk-1` 调 `enqueueTurnFinalText(sid,...)`；`enqueueSentences` 固定写 `lane:'work',kind:'final'`（[index.js:1263-1288](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1263-L1288>)）。客户端轮询父会话队列（[client.js:3433](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/client.js#L3433>)），`/voice/say` 又单独向父队列入 `lane:'talk'`（[index.js:3603-3607](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3603-L3607>)）。
- 证据：独立探针父 voice+voice.enabled：T turn-stopping 通过门禁后 `talk-1` 队列出现 `{lane:'work',kind:'final'}`，父队列 `items:[]`；父未绑定仅 talk 映射同样通过。
- 影响：真实宿主 T 回复会同时走 sendTalk 轮询（父队列 lane talk）和全局 turn-stopping/流式（talk-1 队列 lane work）；后者永远不被客户端播放，浪费队列/产生 `speech/queued` SSE（session=talk-1, lane=work）与潜在重复记账；S-19 挂断也不会清 talk-1 队列残留。设计 §5.4(5) 要的是绕过 bound 且 `lane=talk`。
- 建议：明确单一朗读出口：若 `/voice/say` 已负责入队 T 回复，则 T 会话的流式/轮停止朗读应跳过（`if (isTalkActive(sid)) return` 在语音提取/入队处）；或统一把 T 的 `sid` 映射回 parent 并以 `lane:'talk'` 入队、去重。补父队列/ talk 队列/SSE lane 断言。

### H-3（high）真实 DSH 宿主适配契约不匹配，T 在现网恒退 O4 且挂断无法 dispose

- 证据（只读解包 `D:/DSH/resources/app.asar` 当前安装）：`dsh/node_modules/@deepseek-ai/dsh-agent/lib/index.js` 的 `AgentRegistry`（`super(ctx,'agents')`）方法只有 `create/resume/createFromData/register/enter/get/list/disposeInitiators...`；没有 `createSession`、`forkSide`、`restrictTools`、`searchSessions`。`create(options)` 经 factory 要求 `options.sessionId` 等，返回 `Promise<{agent, dispose}>`（`initializeAgent` return `{agent, dispose}`，见 `@deepseek-ai/dsh-agent-loop`）；`restrictTools` 实际是 `ctx.tools.restrict({allow,deny})`，仅 scoped `agent.ctx` 可用，context-global 会抛错（`@deepseek-ai/dsh-tools`）。`@deepseek-ai/dsh-subagent` 用 `childCtx.tools.restrict`。
- 接线现状：[index.js:472-505](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L472-L505>) 把 `svc.create` 包成 `adapter.createSession(args)` 传 `{parentSession, origin, meta}`（meta 带 origin:side/parentSession/probe:true）；[index.js:553-571](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L553-L571>) `dispose` 只认 `agent.dispose()` 或 `s.dispose(id)`，真实句柄是 `{agent, dispose}` 且服务无 `dispose(id)`；`lane.js` 的 `idOf` 不认 `.agent.id`。`listSessions` 仅映射 `svc.list`，`searchSessions` 无对应实现（真实服务无 search）。
- 影响：真实宿主 probe 的 O1（forkSide 不存在）/O2（create 参数/返回 id 不匹配，或创建报错）/O3（subagentCreate 不存在）全失败 → 恒 O4；`talk.enabled=true` 不会产生 T。即使某路径创建成功，适配器不保存 handle，挂断调用 `dispose` 会返回 false，无法清理真实 T（S-19）。O4 作为失败回退本身安全（对话仍可 O4 ack），但本卡的 S-18/S-19/S-20 “T 就绪”验收只在假宿主成立，不能宣称现网已具备 T 能力。
- 建议：按真实 `agents.create` 契约适配（生成 talk sessionId、正确 meta/options、保存 `{agent, dispose}` 供 hangup 调用、解析 AgentHandle）；隔离检查用真实 `service.get/list` + session header/meta 的真实形状；限制工具用 `agent.ctx.tools.restrict({allow:[]})`（或确认 agent.ctx 可用），仍失败即 O4 并在 `/talk/state`/UI 明示“宿主不支持通话旁路线”；将 `talk.enabled` 默认保持 false，并在交付说明写明当前 O4。

### M-1（medium）S-17 探针 5 项结论未暴露

- 位置：[index.js:749-766](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L749-L766>) `recordTalkResult` 只保留 enabled/carrier/fallback/ok/reasons/talkSessionId，丢弃 `r.checks`；[index.js:3711-3732](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3711-L3732>) `/talk/state` 返回 `talkLane.stats()` 聚合计数；`talk/probe` 事件 payload 只有 `{carrier,fallback,ok,enabled}`。
- 证据：成功 state `probes` 无 checks；失败 state reasons 含 12 条 `O1/O2/O3.<check>: ...` 字符串，可看出失败项但非 5 项结构化结论；探针 `T.S17 checks exposed` 失败。
- 建议：cache.talk 保存 `checks`（capability/isolation/restrict/lifecycle/writebackExempt 每项 ok/detail），`/talk/state` 原样暴露（不含正文），事件可带 checks 摘要；失败仍 O4。

### M-2（medium）映射损坏/缺失导致新建 T 且旧 T 成孤儿；持久化失败不反馈

- 位置：[index.js:638-688](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L638-L688>) 读取 `talk-lane.json` 解析异常静默 `mappings={}`；`persist()` 失败仅 warn、`set()` 仍返回 true；无 `listAllTalkIds`/宿主反查可发现旧 T（真实适配器也没实现 listAllTalkIds）。
- 证据：热重载同目录映射完好 → 复用 talk-1（pass）；把文件写坏 `{broken json` → 新实例 ensure 建 `talk-2`，旧 `talk-1` 仍在 host sessions 中，父会话 create 调用累计 2；独立探针 `T.mapping corrupt degrade` 记录该残留。stale id talk-999 → 正确遗忘并建 talk-1。
- 建议：损坏文件先备份/隔离并记录告警；persist 返回值传播；尽量用宿主 metadata/parentSession 反查已有 T 并 dispose 孤儿或明确展示 degraded；映射写失败时 /talk/state 标 `.persistError`；补损坏/缺失/写失败回归。

### M-3（medium）写回豁免测试判别力缺口（变异 a 未红）

- 证据：变异 a 删除 `writebackTurn`/`handleAbortedTurn`/turn-stopping 三处显式 `isTalkActive` 写回守卫后，`m3-wiring` 仍 16/16 绿（详见 §4）。原因是 [index.js:1500](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1500>) 外层 `if (evSid && !isTalkActive(evSid))` 不进 abort 分支；即使进了，`writebackTurn` 的 `isActiveSession('talk-1', store)===false` 返回 `inactive` 也挡住 outbox 写入。补充 a2 去掉外层守卫才靠 `sayDiag.abortEvents===0` 变红。
- 影响：测试不能证明“写回豁免由 isTalk 判断承载”；若未来 T 被误登记绑定/active 或外层守卫调整，写回豁免可能失效而测试不红。
- 建议（不改测试的审查口径下仅记录）：加一条 T 的 id 同时出现在 store active（或 mock isActiveSession 为 true）的负控，断言显式 isTalk 守卫仍阻止 outbox；或移除冗余双守卫并让测试直接断言写回入口对 talk 早退。

### Low

- **L-1**：`decideLane` 的 `work + longTool → answerBy:'T'` 分支未接线：`/voice/say` 仅 `route==='talk'` 时调用 `decideLane`（[index.js:3581-3614](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3581-L3614>)），`work` 一律 admission steer W，未计算工具持续时长。与 §5.4(1)“work 且 W 长工具占用时启用 T”有设计漂移；若卡口径确定为“只有 talk 走 T”，请同步设计或测试说明。
- **L-2**：nudge 无语音门禁：`checkProgressNudges` 遍历 projector 所有会话，仅跳过 `isTalkActive`（[index.js:4391-4429](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L4391-L4429>)），未查 bound/voiceMode/voice.enabled；开启后未通话会话也会排入 filler（队列可达但客户端不播），`lastNudge` 不随 turn/end 清理（按 sid 增长）。1s tick + 一次性 timeout 实测间隔 1010–1013ms，精度可接受。
- **L-3**：`/talk/state` 读全局 `cache.talk`（最后一次 ensure/failure/hangup 累积态），非按 session；失败 reasons 可带宿主原始异常文本（截断 200 字，可能含路径/内部细节），路由沿用现有本地无鉴权面。已验证不含用户正文/回复。
- **L-4**：`say.js` 文件头注释仍写“分类器（模型层）是 M3：本卡不接模型…（source:'default'）”，实际已接 `classifyUtterance`/`classifier`；注释过时，易误导后续维护。
- **L-5**：T persona 为 index 固定常量 `TALK_PERSONA`（[index.js:77](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L77>)），不随人格卡/用户 persona 文件/理智模式变化；digest 来自 `progressProjector.digest`（已验证不含工具名/参数/结果），T 的 ask 窗口取父会话最近 6 条、pre-step 窗口取 T 自身 ownEvents。产品上需确认固定 persona 可接受。
- **L-6**：talk 失败/ O4 的预录 ack 只作为 `/voice/say` 响应字段返回，服务端未入 `/voice/queue`；依赖客户端读取 ack 自行播放，未在本卡独立验证客户端消费路径。
- **L-7**：映射文件位于 `STATE_DIR/talk-lane.json`（写回豁免探针确认 outbox/session-state 无 talk-1 记录；映射本身有记录属正常）；真实宿主未做端到端语音/TTS 首音延迟验证，S-18 的 p50≤1.2s 未实测。

## 6. 未覆盖与建议

- 未在真实 `dsh web` 注入场景跑端到端（无受控真实宿主进程）；真实宿主能力结论来自解包当前 `app.asar` 源码，属静态取证。建议修 H-3 后增加真实 `agents` 服务的契约探针/集成测试，否则保持 `talk.enabled=false` 并明确 UI 只支持 O4。
- 未实测真实 LLM 流式 `llm.stream` 返回形态与 `maxTokens` 字段是否被宿主接受；H-1 修复时一并验证。
- 未测真实 T 首音 p50、工具隔离给 T 放工具的宿主级负控（当前仅假宿主负控且已证明 B-1 失败）；修复后需按 §8.3 真做负控并让测试变红。
- 未改测试以弥补 M-3；建议下一轮补上写回豁免的判别性用例、工具违规负控、speechGate 队列归属/ lane、mapping 损坏告警、maxTokens 参数断言。
- 建议修复顺序：B-1（S-18 隔离 fail-closed）→ H-3（真实宿主契约/O4 明示）→ H-1（maxTokens）→ H-2（speechGate 单一入队）→ M-1/M-2/M-3 → Low 项。