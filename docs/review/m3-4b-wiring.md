# M3-4b 复审报告（M3-4 返工：T 工具违规检测 / maxTokens / 单一朗读出口 / 真实宿主契约 / 探针 checks / 映射持久化 / 写回豁免判别力 / nudge 门禁）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：[index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>)（4726 行）、[say.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/say.js>)（295 行）、[config.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/config.js>)（560 行）、[m3-wiring.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs>)（24 例）。
- 上一轮报告：[m3-4-wiring.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m3-4-wiring.md>)（needs_revision：B-1/H-1/H-2/H-3/M-1/M-2/M-3 + L-2）。
- 基线 SHA-256（审查开始与结束时一致）：
  - `src/index.js` `AA5F8132C1CBE67AE57378DD1FD7E4F6EB4563FC61434D89E426A29C556EE928`
  - `src/turn/say.js` `2CE6B914ACE67B78434314D0C213D2A9A5759F4467E36D87EB1FF1DB67D5F0C8`
  - `src/config.js` `063B2A8A3673C8720B133D33B3A09521E25175565F111323B15C3C8D55E0FD42`（与上轮相同）
  - `src/turn/lane.js` `67D8ECAD0079672D0DD01074F588EF67CA69EEE84634E2CDCA366B447812E205`
  - `tests/m3-wiring.test.mjs` `E5BF7171AF4C560ED9D14A35817B90FA99F29F3B30DD2F3167C181122CBD99F2`
- 硬约束遵守：未改 `src/`、`tests/`、其它 `docs/`；仅临时变异 `src/index.js` 做负控并逐字节恢复；未提交 git。

## 结论

**needs_revision（仅因 M-2 部分关闭：映射损坏时的孤儿/双 T 残余；其余 7 项关闭，无 blocker/high）**。

- 上轮的 1 个 blocker（B-1）与 3 个 high（H-1/H-2/H-3）均已实质修复并有独立探针/变异负控证据：
  - B-1：三种工具调用形状均返回 `talk.ok:false, reason:'tool-violation'`，正文不入父队列，`stats.toolViolations` 逐次递增；变异 a 使 2 例 B-1 负控变红。
  - H-1：`llm.stream` 实收参数含 `maxTokens:20`、`purpose:'route'`、正确 provider/model。
  - H-2：T 回复只入父会话 `lane:'talk', kind:'chat'` 恰 1 条；`talk-1` 队列为空，无 `session=talk-1` 的 `speech/queued`/`work/final`；挂断无残留；变异 b 使 H-2 测试变红。
  - H-3：适配器已按真实 `AgentRegistry.create({sessionId,meta,agentOptions}) → Promise<{agent,dispose}>`、`get/list`、`agent.ctx.get('tools').restrict({allow:[]})` 适配；真实形状宿主下因 `O2.isolation`（`listSessions` 结果包含 T）+ `searchSessions` 不可用而诚实退 O4，探针会话被 dispose，父会话 0 调用；字符串/空对象/抛错/缺方法全部 fail-closed 退 O4。
- M-1、M-3、L-2 关闭。M-2 的告警、`.bad` 备份、`persistError`/`degraded` 反馈、映射完好热重载复用均关闭；但**损坏映射 + 旧 T 仍存活**的热重载场景在 O2 可通过的假宿主上仍新建 `talk-2` 且 `talk-1` 继续存活（P18），原 M-2 的“孤儿/双 T”风险未被 `listAllTalkIds` 实际兜住，故 M-2 判**部分关闭**。
- 新增 2 个 medium（M-2 孤儿残余、单测假宿主形状与真实不一致）与若干 low（探针 checks 取最后候选而非最终结论、延迟 tool/call 竞态、工具违规后 T 永久失效、lastNudge 不清理）。无新增 blocker/high。
- 若产品明确接受“损坏映射仅告警+重建，不要求自动收养/清理旧 T”，则其余 7 项均已关闭，可按 pass 收口；按原 M-2 缺陷描述（映射损坏避免孤儿/双 T）本次判 needs_revision。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令 | tests | pass | fail | skipped | exit | duration | 备注 |
|---|---:|---:|---:|---:|---:|---:|---|
| `node --test tests/m3-wiring.test.mjs tests/say-wiring.test.mjs tests/config.test.mjs tests/runtime-apply.test.mjs tests/speech-wiring.test.mjs tests/progress.test.mjs` | 125 | 125 | 0 | 0 | 0 | 6389ms | `m3-wiring` 24 例全绿 |
| `node --test tests/` | 570 | 569 | 0 | 1 | 0 | 35980ms | skip 为 [replay.test.mjs:401](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/replay/replay.test.mjs#L401>)（未设 `LYSMOR_SESSION_DIR`），非 M3-4 失败 |

- `m3-wiring.test.mjs` 由 16 例增至 24 例，无 skip/todo；新增 H-3 真实契约、B-1 负控 2 例、H-2 单一朗读出口、M-2 损坏/落盘失败、M-3 写回豁免判别力、L-2 nudge 门禁；分类器 talk 例新增 `maxTokens===20` 断言。
- 未发现为本卡放松既有断言；H-1 断言在 [m3-wiring.test.mjs:273](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs#L273>)。

## 2. 关闭表

| 编号 | 判定 | 证据（代码 + 独立探针） |
|---|---|---|
| **B-1** | **关闭** | [index.js:475-507](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L475-L507>) `toolCallsInMessage`/`toolCallsInEvent` 统计 `tool/call`、`message.toolCalls`/`tool_calls`、content 块 `tool-call`/`tool_call`/`tool_use`/`function_call`；[index.js:732-739](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L732-L739>) `toolCallCount` 扫描 ownEvents；[index.js:755-780](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L755-L780>) `sendTalk` baseline 后扫描并返回 `toolCalls`；[lane.js:1597-1603](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1597-L1603>) `directTools>0 || countedTools>0 → tool-violation`。独立探针 P12：三种形状依次 `talk.ok:false, reason:'tool-violation'`，`/voice/queue` 无该正文，`probes.toolViolations` 1→2→3；P12b 干净 T 正常回复 `ok:true` 入父队列 1 条。变异 a 使 B-1 两例负控红。残余 low：N-4/N-5。 |
| **H-1** | **关闭** | [index.js:4376-4384](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L4376-L4384>) 传 `purpose:'route'` 与 `maxTokens: Number.isInteger(r.maxTokens)&&r.maxTokens>0 ? r.maxTokens : 20`；[m3-wiring.test.mjs:273](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs#L273>) 断言。独立探针 P05 捕获 `llm.stream` 参数 keys=`provider,model,system,messages,signal,purpose,maxTokens`，`maxTokens=20, purpose='route', provider='fake-prov', model='fake-model'`；且 talk 默认关闭回 O4 ack、父 0 调用。 |
| **H-2** | **关闭** | 单一出口：[index.js:3861-3865](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3861-L3865>) T 回复入父会话 `queueSpeak(sid,{kind:'chat',lane:'talk'})`；T 自身跳过：`enqueueSentences` [1501-1503](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1501-L1503>)、`speakStreamFrame` [1606-1607](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1606-L1607>)、`enqueueTurnFinalText` [1809-1811](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1809-L1811>)、`agent/turn-stopping` [1895-1896](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1895-L1896>)；assistant/message 缓存前 [1790-1795](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1790-L1795>) `isTalkActive(sid)` 早退，不写入 `msgText`。独立探针 P09（父 voice 模式 + voice.enabled/autoSpeak + T 正常回复）：父队列恰 1 条 `{lane:'talk',kind:'chat',text:'我在呢，怎么啦'}`、无 work 项；`talk-1` 队列 0 条；对 T 额外注入 `agent/assistant-stream` start/chunk/end 与 `agent/turn-stopping` 后仍无 `talk-1` 队列项、无 `session=talk-1` 的 `speech/queued` 或 `work/final`；`voice→off` 后 `talk-1` 被 dispose、队列空、映射清除、state 回 O4、后续 talk 句回 work O4 ack。变异 b 使 H-2 测试红。 |
| **H-3** | **关闭**（附测试桩保真新问题 N-2） | 真实宿主只读核对（`D:/DSH/resources/app.asar` 解包）：`@deepseek-ai/dsh-agent` `src/index.ts`：`AgentHandle {agent, dispose():Promise<void>}`（193-196）、`create(options: CreateAgentOptions): Promise<AgentHandle>`（454-464）、`get(id): Agent\|undefined`（648-650）、`list(): Agent[]` 返回全部 live agents（656-658）、无 `forkSide/createSession/subagentCreate/searchSessions/dispose(id)`；`CreateAgentOptions` 需 `sessionId` + `meta {cwd,parentSession,isSeeded,origin,delegationDepth,agentPreset}` + `agentOptions`（67-133）；`buildSessionHeader` 只拷贝已知 meta 字段（`dsh-session/src/validation.ts:535-545`），额外 `probe:true` 被忽略；`@deepseek-ai/dsh-tools/src/index.ts:273-295` `restrict(filter)` 要求 scoped ctx，`agent.ctx.tools.restrict({allow:[]})` 合法并返回 disposer；`dsh-agent-loop/src/agent.ts:117-119` Agent 暴露 `ctx`，`177-179` `followup(input)`。适配器 [index.js:544-586](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L544-L586>) 按真实契约生成 sessionId、meta、agentOptions 并保存 `{handle,agent}`；[666-683](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L666-L683>) `restrictTools` 走 `agent.ctx.get('tools').restrict({allow:list})`；[684-717](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L684-L717>) dispose 先调用保存的 `handle.dispose()`；[608-615](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L608-L615>) listSessions 映射真实 `svc.list()`（含 side）。独立探针 P14 真实形状假宿主：`voice` 后 `/talk/state` `carrier:'O4', fallback:true, enabled:true, talkSessionId:null`，reasons 含 `O1.capability: forkSide 不可用`、`O2.isolation: listSessions 结果包含 T 会话；searchSessions 不可用，无法确认隔离`、`O3.capability: subagentCreate 不可用`；探针会话已 `dispose`；未为父建 T；talk 句 `lane:'work', ack:O4_ACK, talk.reason:'no-talk-lane'`，父 0 调用。P15 缺方法/`create` 返回字符串、`{}`、`{agent:'not-an-object'}`、`undefined`、抛错 6 变体全部 O4、`talkSessionId:null`、checks 5 项、父 0 调用（fail-closed）。 |
| **M-1** | **关闭**（探针保真 low：N-3） | [index.js:937-973](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L937-L973>) `normalizeTalkChecks` 固定 5 项 `capability/isolation/restrict/lifecycle/writebackExempt`，每项 `{id,ok:boolean,detail:string}`；[991-1014](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L991-L1014>) `recordTalkResult` 保存 checks 与 persist 状态；[3968-4005](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3968-L4005>) `/talk/state` 输出 `probes.checks`、`persistWarning/persistError/degraded`，非 GET 405。独立探针 P07（默认关闭）：checks 5 项全有 ok/detail（capability/isolation/restrict/lifecycle=false，writebackExempt=true），POST/PUT/DELETE 均 405；P08 O2 成功 5 项全 true；P14/P16 O4 失败 5 项全有 ok/detail；P16 带唯一用户句 `秘密暗号葡萄园XYZ` 与 T 回复 `T的秘密回复只在队列`：state 响应与事件 JSON 均不含二者；POST/PUT/PATCH/DELETE 405。 |
| **M-2** | **部分关闭** | 已关闭部分：[index.js:799-884](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L799-L884>) 损坏 JSON/结构非法时 `persistWarning` + 复制 `.bad` + `safeLog('warn')`；`persist()` 失败置 `persistError` 并返回 false；[974-1014](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L974-L1014>)、[3981-4000](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3981-L4000>) `/talk/state` 暴露 `persistWarning/persistError/degraded`；[1015-1057](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1015-L1057>) 挂断清理映射。独立探针 P17：预写 `{broken json` 新实例 ensure 后 `persistWarning` 含损坏原因、`degraded:true`、`talk-lane.json.bad` 逐字节等于坏文件、重建映射 `s-corrupt→talk-1`；P19：加载后把 `talk-lane.json` 置为目录使 rename 失败，`/talk/state` 得 `persistError:'talk 映射落盘失败：EPERM ... rename ...'`、`degraded:true`，内存仍 `talk-1`；P11：映射完好热重载复用 `talk-1`，父 T create 次数保持 1。**未关闭部分**：P18 在旧 `talk-1` 仍存活时把映射写坏后同 STATE_DIR 新实例 ensure：有 `persistWarning` 与 `.bad`，但 `talkSessionId:'talk-2'`、`carrier:'O2'`，`host.sessions` 同时存在 `talk-1` 与 `talk-2`，父 T create 累计 2 次 → 孤儿/双 T 仍在。原因：[index.js:718-731](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L718-L731>) `listAllTalkIds` 依赖 `list/listSessions`，而 O2 可通过的假宿主 `list()` 过滤 side；真实形状宿主 `list()` 虽含 side，但 O2 isolation 先失败退 O4（[lane.js:1355-1369](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1355-L1369>) 不进入 reverseLookup），旧 T 也不会被收养/清理。现有 M-2 用例只测“无旧 T 的新实例 + 坏文件”，未覆盖已有 T 的损坏热重载。 |
| **M-3** | **关闭** | 显式写回守卫：[index.js:1968-1969](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1968-L1969>) `writebackTurn` 首部 `if (isTalkActive(sid)) return {written:false,skipped:true,reason:'talk'}`；[1753](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1753>) 外层 `!isTalkActive(evSid)` 守卫；[1895-1896](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1895-L1896>) turn-stopping 早退。新用例 [m3-wiring.test.mjs:776-812](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs#L776-L812>) 把 `talk-1` 同时登记 store `bound:true`。独立探针 P20：同场景 `turn-stopping` + `turn/end(aborted)` 后 outbox 为空、`sayDiag.abortEvents=0`、`writebackDone` 无 `talk-1|*`；父 `turn-stopping` 后 outbox 恰 1 条 `{sid:parent, source:'text', assistant 含 '好的，我先看看'}`。 |
| **L-2** | **关闭** | [index.js:4681-4682](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L4681-L4682>) `if (isTalkActive(sid)) continue; if (!speechGate(sid)) continue`；`speechGate` [1394-1410](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1394-L1410>) 要求已 bound、voice 模式、voice.enabled/autoSpeak、voiceSpeak 未关。独立探针 P21（nudge 开启 1000/1000，voice 配置启用）：(a) 已 bound 但未通话 → filler 0；(b) 未 bound 但 voice 模式 → filler 0；(c) 已 bound + voice 模式 → filler 1 条 `kind:'filler', id:/^nudge-\d+$/, text:'还在跑，稍等我一下'`，父 agent 0 调用、outbox 空。P22 nudge 默认关闭 → filler 0。 |

## 3. 独立探针结果

- 自写脚本（仓库外）：`C:/Users/Administrator/AppData/Local/Temp/rev-m34b-probe.mjs`，结果 `C:/Users/Administrator/AppData/Local/Temp/rev-m34b-probe-results.json`；使用仓库 `tests/helpers/harness.mjs` 的 `makeFakeCtx` + 临时 `LYSMOR_COMPANION_DIR`/config；未改仓库测试或源码。
- 最终结果：**24 例，24 pass / 0 fail**（断言失败会记录为 fail；全部通过后另记录 observations）。覆盖：
  - 配置/分类器回归：P01 默认值（gate/talk/progress 全字段）；P02 归一（10 条 fixes，数值夹取/字符串布尔/非法 defaultRoute→work）；P03 规则「停」`stop/rule` 且 llm 0、父 cancel 1；P04 `modelEnabled=false` llm 0、`work/default/L1`、父 steer 1；P05 H-1 `maxTokens=20, purpose=route, provider=fake-prov, model=fake-model` 且 talk 默认关闭回 O4 ack、父 0 调用；P06 模型 work → steer 父 1 次；P23 llm 缺失 → default work 不 500。
  - O2 假宿主与回归：P08 `ensure` 建 `talk-1`，`create` 参数含非空 `sessionId`、`meta:{parentSession:s-m3, probe:true, origin:'side'}`、`agentOptions:{provider:'fake',model:'m',maxTokens:160}`；`restrict(talk-1, [])` 被调；state `carrier:'O2', fallback:false, talkSessionId:'talk-1'`，5 项 checks 全 true；P09 H-2（见上）；P10 T pre-step 注入 1 条 `lysmor-talk-ctx-5`，含 `TALK_CONTRACT`、`小满`、窗口原文，总长 **188 ≤ 1400**，同 decision 二次不重复；P11 完好映射热重载复用 `talk-1`、父 T create 仍 1；P12/P12b B-1 负控与正常回复；P22 nudge 默认关 0 filler。
  - H-3：P14 真实形状假宿主（仅 `create/get/list`，`list()` 返回全部 live Agent 含 side，无 `searchSessions`/`forkSide`/`subagentCreate`/`dispose(id)`；Agent 仅 `ctx.get('tools')` 暴露 restrict）→ O4，原因合理，探针会话被 handle.dispose 清理，未建父 T，父 0 调用；P15 六种畸形/缺方法宿主全部 O4/fail-closed，checks 5 项、父 0 调用。
  - M-1：P07/P08/P14/P16 覆盖默认关闭、成功、失败三种状态的 checks 形状；P16 隐私（用户句/T 回复均不出现在 state 或事件 JSON）与 405。
  - M-2：P17 坏文件新实例（warning/.bad/degraded/重建映射）；P18 坏文件热重载且有旧 T（观察：talk-2 与旧 talk-1 并存，见 N-1）；P19 落盘失败（`persistError`/`degraded`）；P11 完好热重载复用。
  - M-3：P20 见上。
  - L-2：P21/P22 见上。
- 探针 observations 摘要：`failureChecks` 在 O4 失败时为 `[capability:false(subagentCreate 不可用), isolation:false(无法验证隔离: 未创建探针会话), restrict:false, lifecycle:false, writebackExempt:true]`；`stickyAfterViolation={talk:{ok:false,reason:'tool-violation'},lane:'talk',queuedTalk:0}`；`delayedToolRace={talk:{ok:true,text:'先说话再调工具'},lane:'talk',queuedTalk:1,toolViolations:0}`。

## 4. 真实宿主只读核对（H-3 依据）

解包路径：`D:/DSH/resources/app.asar`（244,850,868 字节，只读；临时解包到系统 temp）。核对结论：

1. `dsh/node_modules/@deepseek-ai/dsh-agent/src/index.ts`：`AgentRegistry` 仅 `create/resume/createFromData/register/enter/announce/get/list/...`；`create(options)` 要求 `sessionId`，`meta` 字段为 `cwd/parentSession/isSeeded/origin/delegationDepth/agentPreset`，返回 `Promise<AgentHandle>` = `{agent, dispose():Promise<void>}`；`list()` 返回所有 live `Agent[]`（含 `origin:'side'` 的 T），`get(id)` 返回 `Agent|undefined`；无 `forkSide`/`searchSessions`/`subagentCreate`/`dispose(id)`。
2. `dsh/node_modules/@deepseek-ai/dsh-tools/src/index.ts:273-295`：`tools.restrict(filter)` 必须 scoped ctx（`agent.ctx`），`allow:[]` 合法（`allow`/`deny` 均非 undefined），返回 disposer；context-global 调用会抛错。适配器只在 `agent.ctx.get('tools')` / `agent.ctx.tools` / `agent.tools` 上调用，未退到全局。
3. `dsh/node_modules/@deepseek-ai/dsh-agent-loop/src/agent.ts:117-119,177-187`：真实 Agent 暴露 `ctx`、`followup`/`steer`/`inject`，`session` 为 Session（`dsh-session/src/session.ts:41-47,107` 有 `header`、`id`、`ownEvents(): readonly SessionEvent[]`）。
4. 事件形状：`dsh-session/src/types.ts:341-349,361` `assistant/message` data 为 `{turn,step,message}`，`tool/call` data 为 `{turn,step,callId,name,arguments}`；`dsh-llm/src/types.ts:112-115,149` assistant content 的 tool call 块 `type:'tool-call'`——适配器三类计数覆盖。
5. 分类器 `llm.stream` 契约：`dsh-llm/src/types.ts:564-606` `GenerateOptions` 确有 `maxTokens?: number`（587）与 `purpose?: Purpose`（605），H-1 参数名与真实 API 一致。
6. 真实宿主当前结论：O1 无 `forkSide`/`fork` → capability 失败；O2 创建探针成功但 `adapter.listSessions()` 如实映射 `svc.list()` 全部 live Agent → `O2.isolation` 报 `listSessions 结果包含 T 会话`，且真实宿主无 search 接口 → `searchSessions 不可用，无法确认隔离`；O3 无 `subagentCreate` → capability 失败；最终诚实退 **O4**，父会话 O4 ack、零 W 调用。原因合理：真实 `list()` 包含 side 会话且无 search 隔离面，不能把 T 误报为“已隔离”；探针会话被 `{agent,dispose}` 的 dispose 清理。
7. 测试假宿主形状偏差（N-2）：`tests/m3-wiring.test.mjs:127-189` `makeHost` 的 `svc` 提供真实 `AgentRegistry` 不存在的 `searchSessions(){return []}`，且默认 `list()` 过滤 side 会话（真实 `list()` 返回全部 live agents 含 side）。因此默认假宿主 O2 通过依赖非真实形状；真实形状下 O2 必失败退 O4。新 H-3 测试用 `listIncludesSide:true` 覆盖了 O4 路径，但假宿主仍带 `searchSessions`。

## 5. 变异负控记录

基线 `src/index.js` SHA-256 `AA5F8132C1CBE67AE57378DD1FD7E4F6EB4563FC61434D89E426A29C556EE928`。临时脚本 `C:/Users/Administrator/AppData/Local/Temp/rev-m34b-mutate.cjs` 真实写盘变异 → 运行 `node --test tests/m3-wiring.test.mjs` → `finally` 写回原 Buffer 并校验 SHA 逐字节一致；未提交 git。

| 组 | 变异内容（index.js） | 变异后 SHA-256 | m3-wiring 结果 | 判定 | 恢复 |
|---|---|---|---|---|---|
| a | 去掉工具调用统计（恒 0）：`sendTalk` 扫描循环 `tools += toolCallsInEvent(ev)` → `tools += 0`，同时 `adapter.toolCallCount` 循环 `n += toolCallsInEvent(ev)` → `n += 0`（lane.ask 还会独立调用 `adapter.toolCallCount`，故两路一起归零以复现上轮“adapter 不统计工具调用”） | `DAFC5698A11E7C1551840909CA4A62C9427CE06C46C44B8A67A21F860C7EBB95` | exit 1；24 tests / 22 pass / **2 fail**：`not ok 18` B-1 tool/call 负控、`not ok 19` B-1 assistant message.toolCalls 负控 | **符合预期打红** | 原 SHA `AA5F…`，byteIdentical=true |
| b | 去掉 T 的轮末朗读跳过：`agent/turn-stopping` 中 `if (isTalkActive(sid)) return`（连同 H-2 注释行）替换为注释占位 | `C88875FBE4D98594858A051132411EBCCBED03A5FCBEDEDC2E64B2097902321E` | exit 1；24 tests / 23 pass / **1 fail**：`not ok 20` H-2 单一朗读出口 | **符合预期打红**（T 的 work/final/speech 路径重新暴露） | 原 SHA `AA5F…`，byteIdentical=true |

恢复后复核：`src/index.js` SHA 回到 `AA5F…`；`say.js/config.js/lane.js/m3-wiring.test.mjs` 哈希与基线一致；`m3-wiring` 24/24 绿（恢复后全套回归见 §1）。

## 6. 新问题清单

### Blocker / High

- 无。

### Medium

**N-1（medium，M-2 残余）损坏映射热重载仍产生第二个 T 并遗留旧 T 孤儿。**
- 位置：[index.js:718-731](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L718-L731>) `adapter.listAllTalkIds` 只用 `svc.list/listSessions`；[lane.js:1094-1144](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1094-L1144>) `reverseLookup` 只收养 `listAllTalkIds` 返回且 `parentSession===session` 的条目；[lane.js:1355-1388](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1355-L1388>) O4 时不进入映射/反查/创建。
- 证据：独立探针 P18（测试默认 O2 假宿主，`list()` 过滤 side）：env1 ensure 得 `talk-1`；保留 host.sessions、写坏 `talk-lane.json` 后 env2 ensure 得 `talkSessionId:'talk-2', carrier:'O2'`，`host.sessions` 含 `talk-1` 与 `talk-2`，父 T create 累计 2 次；`.bad`/warning 存在但不阻止双 T。真实形状宿主：`list()` 含 side 但 O2 isolation 先失败退 O4（P14），旧 T 既不被收养也不被 dispose。
- 影响：S-20“热重载不产生第二个 T”在损坏映射 + 已有 T 场景仍不成立（假宿主上泄漏旧 T；真实宿主上旧 T 未清理/未收养）。测试 M-2 只覆盖“无旧 T 的新实例”，未覆盖此路径。
- 建议：为反查提供不受侧栏过滤影响的来源（宿主原始 registry / metadata 按 parentSession 扫描，或保留上一次映射的内存镜像）；发现无法收养/无法确认的旧 T 时显式 dispose 或标注 orphan 并在 `/talk/state` 暴露；补“已有 T + 写坏映射 + 热重载”用例，断言不新建第二 T 或旧 T 被清理。

**N-2（medium，H-3 测试保真）`makeHost` 假宿主形状与当前真实 `AgentRegistry` 不一致。**
- 位置：[m3-wiring.test.mjs:127-189](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/m3-wiring.test.mjs#L127-L189>)：`svc.searchSessions(){return []}` 真实宿主不存在；默认 `list()` 过滤 `origin==='side'` 的 Agent，而真实 `list()` 返回全部 live Agent（含 side）。
- 证据：真实宿主解包（§4）；独立探针 P14 用真实形状（无 `searchSessions`、`list()` 全量）→ O4，reasons 含 `searchSessions 不可用`；而现有 O2 ensure/复用/挂断/热重载用例均在带 `searchSessions` + 过滤 list 的桩上通过。新 H-3 用例只切 `listIncludesSide:true`，仍未去掉 `searchSessions`。
- 影响：单测的“O2 就绪”证明的是当前真实宿主不存在的契约形状；真实宿主始终 O4，S-10/S-18/S-19/S-20 的 T 行为仅在线下桩成立。不改变“适配器对真实宿主诚实 O4”的结论，但易误导后续把 O2 当现网能力。
- 建议：把“真实形状桩”（无 search、list 全量、仅 create/get、无 dispose(id)）作为 H-3 主桩；另设明确的“可启用 T 的扩展宿主”桩并注释其非现网契约；补一条断言真实形状下 O2 必不通过。

### Low

- **N-3（low，M-1 保真）** `/talk/state.probes.checks` 在 O4 失败时是“最后候选（O3）的 checks”，不是最终 O4/各候选合并结论：[index.js:955-972](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L955-L972>) 用 `reasons` 中最后一个 `O?.` 前缀重建，lane.ensure 的 O4 返回未带 `checks`（[lane.js:1363-1369](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1363-L1369>)）。实测 P14/P16 checks 显示 `subagentCreate 不可用`/`未创建探针会话`，真正失败的 `O2.isolation` 只在 `reasons`；5 项字段齐全但语义不是最终探针结论。建议 lane.ensure 直接返回合并/最终 `checks`，`recordTalkResult` 原样保存。
- **N-4（low，B-1 竞态健壮性）** `sendTalk` 在扫描到首条 assistant 文本即返回（[index.js:773-779](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L773-L779>)），`lane.ask` 随后只采样一次 `readToolCount`（[lane.js:1597-1603](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1597-L1603>)）。独立探针 P13：先落纯文本 assistant/message、60ms 后再单独落 `tool/call` → `/voice/say` 返回 `talk.ok:true` 且正文入队、`toolViolations:0`。当前真实宿主把 tool-call 块放在同一 `assistant/message`（随后 `tool/call`，见 `dsh-tools/src/batch.ts:243-249`），故现实路径大概率不会触发；但若宿主事件顺序/流式落盘变化即可漏判。建议等待 `turn/end` 或短 settle 后再判定，或对同一轮后续 tool 事件回查并撤回已入队项。
- **N-5（low，B-1 fail-closed 副作用）** `adapter.toolCallCount` 统计 T 的全部历史 ownEvents（[index.js:732-739](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L732-L739>)），一旦出现过任何工具事件，之后每次 `/voice/say` 都返回 `tool-violation`（P12 观察 `stickyAfterViolation={ok:false,reason:'tool-violation'}, queuedTalk:0`），T 无法自愈，直到挂断重建。安全方向正确，但建议在违规后主动 dispose/重建 T，或按 baseline 计数。
- **N-6（low，L-2 残余，非本轮引入）** `lastNudge`（[index.js:4652,4686-4700](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L4652>)）不随 `turn/end`/挂断清理；新 turn 在 `nudgeEveryMs` 内开始时可能被旧的 `lastNudge` 节流而不出 filler。不影响本轮“未通话不排、通话才排”的门禁结论。
- **N-7（low，H-2 清理边界）** 挂断后 `talkLaneStale=true`，但旧 `talkLane` 在下次 ensure 前仍保留；`isTalkActive` 经 `lane.isTalk` 对已 retired 的 talkId 返回 false，若真实宿主在 dispose 完成前再吐 `talk-1` 的迟到事件，会按普通未绑定会话处理（写回因 inactive 挡住、语音因未 bound 挡住，但会进入 projectProgress/workStates）。当前 dispose 同步发起后旧 T 立即从 host sessions 删除，风险低；可在 hangup 时同步把 talkId 加入进程级 retired 集合。

## 7. M3 遗留到 M4 / 真实联调清单

1. **真实宿主 T 能力**：当前真实 `AgentRegistry.list()` 返回全部 live Agent（含 side）且无 search 隔离面，`O2.isolation` 必失败 → 恒 O4。M4 需产品/宿主侧决定：提供“侧栏可见列表/隔离查询”能力，或明确接受 O4 为唯一现网形态并在 UI/文档标注 `talk.enabled` 的 T 路径仅对支持该契约的宿主生效。
2. **N-1 孤儿治理**：损坏映射 + 已有 T 的反查/收养/清理；补热重载损坏映射用例（断言无双 T/无残留）。
3. **N-2 测试桩保真**：拆分真实形状桩与扩展宿主桩，避免把假宿主 O2 当真实宿主能力。
4. **N-3 探针结论**：lane.ensure 返回最终/合并 checks；`/talk/state` 展示最终 carrier 的五项结论，`reasons` 保留各候选失败明细。
5. **N-4/N-5 工具违规**：等待轮末/后续 tool 事件再确认；违规后自动挂断/重建 T，避免永久失效与竞态漏判。
6. **真实联调未覆盖项**：未在真实 `dsh web` 进程内跑端到端（无受控真实宿主进程）；真实 LLM 流式 `llm.stream` 是否接受 `purpose:'route', maxTokens:20`（源码签名支持，未实调）；T 首音 p50≤1.2s、真实 TTS/客户端消费 `lane:'talk',kind:'chat'` 队列、真实 `agent/assistant-stream`/`agent/turn-stopping` 事件顺序、真实宿主上 hot reload 时 T 的所有权/dispose 行为（Cordis fiber 归属）均需 M4 真机验证。
7. **N-6/N-7 低优先**：`lastNudge` 清理、挂断时进程级 retired talkId 同步，可与 M4 清理一并处理。

## 8. 附：关键证据文件（临时，非交付物）

- 独立探针脚本：`C:/Users/Administrator/AppData/Local/Temp/rev-m34b-probe.mjs`；结果：`C:/Users/Administrator/AppData/Local/Temp/rev-m34b-probe-results.json`（24/24 pass，含 observations）。
- 变异脚本：`C:/Users/Administrator/AppData/Local/Temp/rev-m34b-mutate.cjs`；输出已记录于 §5。
- 真实宿主只读解包：`C:/Users/Administrator/AppData/Local/Temp/rev-asar/`（来自 `D:/DSH/resources/app.asar`，只读，无仓库改动）。
