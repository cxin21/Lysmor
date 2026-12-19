# M3-2 审查报告：T 线载体探针与运行时 `src/turn/lane.js`
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：[lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)（1481 行，新）、[talk-lane.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/talk-lane.test.mjs>)（600 行，26 例，新）、[tests/index.js:75](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/index.js#L75>) 登记行。
- 审查基线 SHA-256：
  - `lane.js`：`5e20b90cdbd3de6ea710d926290ddffb1f786440b3d91fe7a8644159358a91ef`
  - `talk-lane.test.mjs`：`65532cb8ac5303f743b828409396d5a6c130d508138d8ef222b880c16d3093ac`
  - `tests/index.js`：`41914782c24529c89e8b54b23af9706a3c3d32ce447073a5ef68b63e78994b7e`
  - 审查结束时三个目标文件 SHA 均未变；3 组变异全部已逐字节恢复。
- 运行环境：Windows，Node `v22.23.4`。
- 设计依据：[2026-12-17-system-refactor.md](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §5.4（904–930）、§4.7 X7（798）、§8 S-17..S-20（1211–1214）与负控（1262）、§6 F-18/F-19（1099–1100）、§3.9（629）；上下文装配 [budget.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/context/budget.js>) `assembleTalkContext`。
- 审查期间并行会话修改了 `src/context/budget.js`、`tests/context-assembler.test.mjs`（与 M3-3 相关）；本报告目标文件未受影响，最终全量复跑以并行更新后的树为准。

## 结论

**needs_revision**。

纯逻辑主路径、上下文四段预算、幂等顺序复用、挂断清理、事件脱敏、负控 `toolCalls>0` 和 3 组指定变异都成立：专项 26/26、最终全量 524 例 523 pass / 0 fail / 1 skip；独立探针的 30 项契约断言全过，7 项按设计判据构造的缺陷探针全部命中（`unexpectedFailures=[]`）。

但存在会直接击穿验收前提的问题，修掉前不建议通过：

1. **B-1（blocker）**：`isolation` 对**只返回字符串会话 id** 的创建结果直接按“信任创建参数”判通过；`getSession` 只回 `{id}` 时也通过。独立探针实测 `carrier='O1'` 且 `isolation.ok=true`，违反“只有创建结果带 `origin:'side'` 或 `meta.parentSession` 才通过”，会把未证实归属/隐藏的载体误判成 O1/O2。
2. **H-1（high）**：`listSessions` / `searchSessions` 返回 `undefined` / `null` 被当成“结果不含 T”，`isolation` 假阳性。
3. **H-2（high）**：运行时创建 T 后调用 `restrictTools(talkId, [])`，但完全忽略其返回值/异常；实测返回 `{ok:false,effective:false}` 或抛错时 `ensure` 仍 `ok:true` 并保存映射、发 `talk/created`。T “不调工具”的第一层门没有 fail-closed。
4. **H-3（high）**：并发两次 `ensure(same session)` 没有 in-flight 去重/原子占位；异步 `forkSide` 下实测创建两个不同 T、`created=2`、两个都 `isTalk=true`，违反 F-18/X6 的“双 T 不得发生”。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令/时点 | tests | pass | fail | skipped | 结果与备注 |
|---|---:|---:|---:|---:|---|
| `node --test tests/talk-lane.test.mjs`（首跑） | 26 | 26 | 0 | 0 | exit 0；duration ≈186ms；26 例全绿 |
| `node --test tests/`（首跑） | 523 | 503 | 19 | 1 | exit 1；19 个失败全部在 `context-assembler.test.mjs`/上下文装配相关（如 `assembleL2 各段预算`、`recall 返回空`、H-01、M-02×4、M-03、M-04、FNV32 等）；当时并行会话正在修改 `budget.js` |
| `node --test tests/`（第二次） | 523 | 509 | 13 | 1 | exit 1；13 个失败仍全部属于 `context-assembler.test.mjs` 的同类断言（首跑 19 项中的 13 项）；`talk-lane` 26 例仍全过 |
| `node --test tests/`（并行更新后最终重跑，日志时间 2026-12-17 11:18:19 UTC） | 524 | 523 | 0 | 1 | exit 0；总例数因并行会话新增 +1；skip 为真实会话目录用例 `未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）` |

- 首跑、第二次的失败均**不是** `lane.js`/`talk-lane.test.mjs` 引起：期间 `talk-lane` 26 例始终全绿，且并行会话在 11:16:51 UTC 修改 `budget.js` 与 `context-assembler.test.mjs` 后，最终全量已全绿。
- `tests/index.js:75` 已 `import './talk-lane.test.mjs'`；最终全量里本卡 26 例均执行并通过。
- 变异运行中专项分别 25/26、25/26、23/26；恢复原字节后的最终全量包含专项 26/26 全绿。

## 2. 设计对照表

| 设计要求 | 实现证据 | 判定 |
|---|---|---|
| T 是升级路径；仅 `talk` 或长工具占用时启用；work 长工具只改 `answerBy`，`lane` 仍 W | [lane.js:502-534](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L502-L534>)：talk+O1/O2/O3→T/T；talk+disabled→W；talk+O4→W；work 长工具 `elapsed>=longToolMs`（默认 5000）且 enabled+非 O4→`{lane:'W',answerBy:'T',reason:'long-tool'}`；4999→W；stop/note/newtask/backchannel/未知→W | 核心矩阵 pass；缺失/未知 carrier、truthy enabled fail-open 见 M-2 |
| 载体 O1→O2→O3→O4；每候选输出 5 项检查，失败汇总 reasons，探针异常不抛 | [lane.js:455-499](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L455-L499>)；独立探针 O1 全过、list/search 泄露各退 O2、O1/O2 失败进 O3、全失败 O4 `fallback:true`、reasons 含 O1/O2/O3；同步抛与异步 reject 均落 O4 不抛 | 基本路径 pass；isolation 假阳性见 B-1/H-1；O3 门槛见 M-3 |
| O1 走宿主 fork（side）或 O2 `agents.create`+meta(parent)；isolation 需 `origin:'side'` 或 `meta.parentSession`，且 list/search 不可见 | [lane.js:199-257](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L199-L257>) 对象带 origin:side/meta.parent 通过，origin:main/缺字段对象拒绝；但 primitive 字符串走“按侧会话创建参数信任” `ok:true`，且 `list/search` 返回 null/undefined 被视作不含 T | **FAIL（B-1 blocker、H-1 high）** |
| O3 由 subagent 承载；探针 5 项输出结论，失败退 O4 | [lane.js:446-451](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L446-L451>) 对 O3 只要求 `capability && restrict`；独立补充探针 list/search 明确含 T（`isolation=false`）时仍返回 `carrier:'O3',fallback:false`；现有测试 `tests/talk-lane.test.mjs:115` 标题也写明“subagentCreate + restrict 通过即可” | **口径风险（M-3 medium，需设计确认）**；与 S-17“探针失败则 O4”/T 不可见验收存在张力 |
| T 四段上下文每次 pre-step 重建，总 ≤1400；人格≤400/契约≤200/摘要≤200/窗口≤600，窗口最多最近 6 条 | [lane.js:1090-1167](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1090-L1167>) 调 `assembleTalkContext`；独立探针实测四段齐全、码点计数 ≤1400、各段 ≤上限、8 条窗口仅保留 3..8、digest 对象 `task/step/elapsed/last` 拼成带标签文本、超长四段仍 ≤1400 且完整契约在 | pass（使用既有 budget.js；T 自身未写第二套预算算法） |
| T 四不做：不调工具（restrictTools([])）、不写鱼脑（isActiveSession）、不引用工具参数/结果、不声称完成动作 | 契约文本 [lane.js:14](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L14>) 63 字**仅提示层**；创建时调用 `restrictTools(talkId,[])` 但忽略失败（H-2）；`ask` 对结果 `toolCalls>0` / `toolCallCount>0` 事后判 `tool-violation`，计 stats 且不返回正文（负控有效），但不能撤回已执行的工具；`writebackExempt` 仅静态返回 true，`isTalk` API 有但写回过滤未接线 | **实现层不完整/H-2；其余待集成** |
| 写回豁免：不写鱼脑，靠 `isActiveSession` 过滤；探针须输出 writebackExempt | 探针固定 5 项含 `writebackExempt`，实际仅 `creation.id===PROBE_PARENT` 的极端情况判失败，其余恒 `ok:true`（[lane.js:385-390](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L385-L390>)）；提供 `isTalk/talkSessionFor`，但 [index.js:628-637](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L628-L637>) `speechGate` 与写回均未接 T | **仅占位/提示层，待接线**（用户已声明不接线；列为集成前置，不是本卡“已隔离”） |
| §3.9 talk 默认：`enabled:false`、`firstAudioBudgetMs:1200`、`maxTokens:160` | lane 内严格 `enabled===true`，缺省/1/字符串 true 不探针不创建；`talk:{enabled:true}` 实测下发 `maxTokens=160,budgetMs=1200`；但 `src/config.js` DEFAULTS 无 `talk` 段、无 `schemaVersion`（grep 0 命中） | lane 默认 pass；插件配置默认未落地见 L-1 |
| 幂等 `boundSession→talkSessionId` 落盘、创建前反查、热重载复用不重建（F-18/X6/S-20） | Map 映射保存 + persist 回调；二次 ensure reused；新 lane 同 mappingStore + exists 真复用旧 T；exists 假新建覆盖；`listAllTalkIds` 旧 T 反查复用；`talkId===bound session` 拒绝并 dispose；**但并发 ensure 无去重实测双建**；无主孤儿会被任意 session 收养 | 顺序/热重载 pass；**并发 FAIL（H-3）**；孤儿归属风险 M-4 |
| 每步重建契约 + compaction 后重注入（F-19/X7） | [lane.js:1415-1438](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1415-L1438>) 每步返回 `{contract,chars,reinjected}`；`compacted:true` 调 `reinject(talkId,{contract})` 并计数；无映射/无方法/同步抛不抛；**异步 reject 或 resolve false 仍报 `reinjected:true` 并 +1** | 同步路径 pass；**异步失败假成功 M-1** |
| `ask` 参数 maxTokens/budgetMs、成功返回 text/latencyMs；空/超时/异常 → `ok:false degraded` 不抛；`toolCalls>0` → `tool-violation` + stats；事件不含正文 | 实测 payload/custom 99/777/默认 160/1200；成功 text/latencyMs/firstAudioMs；空白回复 empty/degraded；25ms budget 超时 <500ms；同步 throw/async reject/ok:false → error/degraded；注入 toolCalls=1、数组、toolCallCount=2 全部 `tool-violation` 且 `toolViolations=1`；`talk/reply` 仅 `{session,ok,chars}`，事件串不含用户文本/回复正文 | pass（受 adapter 上报能力限制，见未覆盖） |
| 挂断：dispose 调用，dispose 抛错也清理，映射删、之后 ask 拒、isTalk false、talkSessionFor null、closed 记录（S-19） | 实测 dispose 被调用、mapping 删除、persist 再次触发、`talk/hangup`、`ask`→`hungup` 不再 send；dispose 同步抛/异步 reject/返回 false/{ok:false} 均清理并 `{ok:true,disposed:false}`；同 lane 再 ensure 同 session→`{ok:false,reason:'hungup'}` 不新建；新 lane 实例（closedSessions 为本实例内存）可重新建新 T | pass；重建语义见下 |
| 不接线：`index.js` 引用 0、`speechGate` 未改、无全局状态 | 全 `src/`/`lib/` 检索 `turn/lane`、`createTalkLane`、`probeCarriers`、`decideLane`、`talkSessions` 仅命中 [lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>) 自身及测试；[index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>) 0 引用、`speechGate` 无 T 分支；`lib/turn/` 无 lane.js 构建产物；`tests/index.js:75` 已登记 | 属实（构建/接线留给后续集成） |

## 3. 独立探针结果

审查者自写临时脚本（不在仓库内）：`C:\Users\Administrator\AppData\Local\Temp\m3-2-independent-probe.mjs`，自建 fake adapter（未复制测试夹具/断言）。共 37 项：30 项契约检查 **全部 PASS**；7 项按设计判据构造的 `FINDING` 检查 **全部命中缺陷**（`unexpectedFailures=[]`）。另有 O3 isolation=false 补充探针、并发 ensure 探针。

### 3.1 `probeCarriers`

- **O1 全过**：`carrier:'O1', fallback:false`，`checks` 恰为 `capability/isolation/restrict/lifecycle/writebackExempt` 5 项且都有 detail；创建参数 `origin:'side'`、`parentSession:'__lysmor_talk_probe__'`；`restrictTools(id,[])` 实调；探针会话已 dispose。
- **O1 isolation 失败 → O2**：分别让 `listSessions` 返回 `[{id:leaked}]`、`searchSessions` 返回 `[leaked]`，两次均选 O2，`reasons` 有 `O1.isolation`；`searchSessions` 泄露同样进 reasons。
- **O1/O2 失败 → O3**：fork/create 抛错时选 O3，5 项在；**全失败 → O4**：`fallback:true`，`reasons` 同时含 O1、O2、O3 的失败原因，`checks` 仍 5 项。观察：O4 的 `checks` 只取最后候选 O3 的 5 项（其中 `writebackExempt` 仍 true），全候选明细只在 `reasons`。
- **异常不抛**：`adapter.probe` 同步抛、`adapter.probe` 异步 reject、三个 creator 异步 reject，均被转成检查失败并最终 O4，不 reject 给调用方。
- **元信息判据（对象路径）**：`{origin:'side'}`、`{meta:{parentSession:...}}` 对象通过；`{origin:'main'}`、无 `origin/parent/meta` 的裸对象不通过（reasons 有 `O1.isolation: 创建结果不是侧会话` / `缺少 origin:side 或 meta.parentSession`）。
- **B-1 实测（字符串 id 放行）**：
  - `forkSide:()=> 'talk-1'` + `exists:()=>true` + list/search 空：`carrier:'O1'`、`isolation:{ok:true, detail:'创建结果仅返回会话 id（按侧会话创建参数信任）'}`；代码还允许 `getSession` 返回 `{id}`（无任何元信息）时保持 `ok:true`，实测仍 O1。对象缺元信息会失败、字符串缺元信息却成功，判据不一致。
  - **结论：会让 O1/O2 误判通过。** 宿主若只回传 id（或 getter 不回传 origin/meta），无法证明“side 已建立”“meta 保留”“不出现在侧栏/搜索”；O1 一旦这样被选中，O2 不再探测，S-17/S-18 的载体隔离前提被绕过。修正方向：字符串/无元信息一律 `isolation=false`，不因创建参数是 side 就推定结果成立；若必须靠 getter 证成，则要求 getter 返回明确 `origin:'side'` 或 `parentSession`。
- **H-1 实测（list/search 无返回）**：创建对象确带 `origin:'side'`，但 `listSessions()=>undefined`、`searchSessions()=>null` 时 `isolation.ok=true` 且 `carrier:'O1'`。[lane.js:259-260](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L259-L260>) 对 `null/undefined` 直接 `{valid:true,found:false}`；这是把“没有证据”当“隔离成立”，异常返回值应判不可验证。
- **探针生命周期残留观察**：`dispose` 返回 false 时，O1/O2/O3 每个候选都创建了探针会话，全部未删除（独立探针 sessions 剩 3 个：`talk-1/talk-2/talk-3`），且代码在调用 dispose 前已置 `state.disposed=true`（[lane.js:375-377](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L375-L377>)），之后不再重试清理；O3 仍以 `fallback:false` 被选中。

### 3.2 `decideLane`

- 必测矩阵全部精确匹配：talk+O1/O2/O3 → `{lane:'T',answerBy:'T',reason:'talk'}`；talk+disabled → W/W disabled；talk+O4 → W/W fallback；work+`toolRunning:true`+`toolElapsedMs:5000`+enabled+O1 → `{lane:'W',answerBy:'T',reason:'long-tool'}`；`4999` → W/W work；短工具 100ms / 非 running 99999 / 无工具 / disabled / O4 → answerBy W；stop/note/newtask/backchannel/未知路由均 W/W；null/{} 不抛。
- **M-2 实测（fail-open）**：`decideLane({route:'talk',talkEnabled:true})`（无 carrier）、`carrier:'UNKNOWN'`、`talkEnabled:'true'` 三者均返回 `lane:T,answerBy:T,reason:'talk'`。[lane.js:505-507](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L505-L507>) 用 `p.carrier !== 'O4'` 推 `carrierOk`，缺省/未知都被当成可用；而 `createTalkLane` 对 enabled 是严格 `===true`。缺 carrier 或非法输入应安全回 W（只在 carrier∈{O1,O2,O3} 且 `talkEnabled===true` 时放行）。

### 3.3 `createTalkLane` / `ensure`

- **enabled 非 true**：`false`、`1`、字符串 `'true'`、`talk:{}`、无 config 五种输入均返回 `{ok:false,enabled:false,carrier:'O4',reason:'disabled'}`，`adapter.probe/fork` 调用 0、mapping 0、persist 0、events 0、stats.probes/created 0。
- **默认值**：配置 `{talk:{enabled:true}}` 时 `ask` 实际发 `maxTokens:160,budgetMs:1200`。
- **O4**：无 probe 的宿主适配器全失败（异步 probe 也 reject）时，`ensure` `ok:false,carrier:'O4',fallback:true,reasons` 非空；`talk/probe-failed` 只发一次且带 reasons；两次 ensure 后 stats `probes=1,probesFailed=1,created=0`；异步 probe 调 15 次=3 候选×5 项，第二次走缓存不增加。
- **创建 T**：`restrictTools` 收到 `[talkId, []]`；创建参数 parentSession=w1、origin=side、meta.probe=true；mapping `w1→talkId` 保存；persist=1；`talk/created` payload `{session,talkSessionId,carrier}`；`isTalk(talkId)=true`、`isTalk(w1)=false`、`talkSessionFor(w1)=talkId`；stats probes1/created1/reused0。
- **第二次 ensure 复用**：同 id、reused:true、fork/restrict 调用仍各 1、persist 仍 1、stats created1/reused1/probes1。
- **热重载**：新 lane 实例共享 Map + 同一 adapter（exists 真）→ reused:true、同旧 id、fork/restrict 不增加、新实例 created0/reused1、无 `talk/created` 事件、isTalk/talkSessionFor 成立。
- **exists false 覆盖 + 反查复用**：mapping 预置 `w1→'stale-talk'`、exists 对 stale 假时新建并覆盖映射（created1、fork1）；`listAllTalkIds` 返回 `{id:'old-talk',parentSession:'w1'}` 且 exists 真时 `reused:true,talkSessionId:'old-talk'`、fork0、映射保存、isTalk 真。
- **talkId 等于 bound session**：adapter 给 `id:'w1'` → ensure `{ok:false,reason:'invalid-id'}`；mapping 未写、isTalk('w1') false、dispose 被尝试传 w1、created0、无 talk/created。
- **H-2 实测（restrict 失败不阻断）**：`probe:()=>true` 宿主下让 `restrictTools` 返回 `{ok:false,effective:false}`：实测调用 1 次后仍返回 `{ok:true,carrier:'O1',talkSessionId:'talk-1',session:'w1',reused:false}` 并写映射；让 `restrictTools` 直接抛 `restrict exploded` 同样成功（错误被 safeCall 吞掉）。代码 [lane.js:1017-1022](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1017-L1022>) 既不检查结果也不在失败时 dispose/拒建；探针侧 `restrictOutcomeBad` 也把 `undefined`/null 视为成功（[lane.js:312-319](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L312-L319>)）。
- **H-3 实测（并发双 T）**：adapter 的 `forkSide` 每次延迟 15ms 返回新 id，`Promise.all([lane.ensure({session:'w1'}), lane.ensure({session:'w1'})])` → 两次 `.ok:true`、id `talk-1` 与 `talk-2`、forkCalls `['w1','w1']`、mapping 最后只剩 `w1→talk-2`、stats `{created:2,reused:0}`、两个 id `isTalk=true`。`ensure` 全路径无 in-flight promise/占位（[lane.js:1047-1084](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1047-L1084>)），异步创建期间第二次调用看不到任何映射。
- **M-4 实测（无主孤儿）**：`listAllTalkIds:[{id:'ownerless-orphan'}]`（无 parentSession）、exists 真、mapping 空，`ensure({session:'who-am-i'})` 返回 `reused:true,talkSessionId:'ownerless-orphan'`、mapping 被写为 `who-am-i→ownerless-orphan`、fork0。排序仅把明确匹配 parent 的排前，ownerless 仍可被任意 session 收养（[lane.js:973-990](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L973-L990>)），存在跨会话上下文归属/串线风险。

### 3.4 `ask`

- **四段与预算**：深冻结的 `{session,text,persona,digest,window}` 入参；`sendTalk` payload 的 `system` 码点总数 ≤1400，解析四标题 `【人格】/【通话契约】/【工作摘要】/【对话窗】` 均存在，段体分别 ≤400/200/200/600；包含 persona 全文、完整 `TALK_CONTRACT`（63 字）、digest 的 `task/step/elapsed/last` 值；8 条 window 仅保留 `WIN-3..WIN-8`，不含 1/2。超长 persona 4000/digest 2000/6×1000 window 仍 ≤1400 且四段上限成立、契约完整；字符串 digest/window 也支持。
- **参数与返回**：默认 maxTokens160/budgetMs1200；自定义 99/777 原样传；成功结果 `{ok:true,text:'REPLY-OK',latencyMs:17,firstAudioMs:9}`；stats `asks=1,firstAudioSamples=[9],lastLatencyMs=17,latencySamples=[17],lastFirstAudioMs=9`。
- **脱敏**：`talk/reply` payload 精确为 `{session:'w1',ok:true,chars:10}`；事件串不含用户原文 `USER-UTTERANCE-SECRET`、不含回复正文 `REPLY-OK`。
- **空/异常/超时**：回复 `'   '`、`''`、`{text:'\n\t'}` 均 `{ok:false,reason:'empty',degraded:true}` 且 `emptyReplies=1`、事件 ok:false chars:0；25ms `firstAudioBudgetMs` + 永不 resolve 的 `sendTalk` 在 <500ms 返回 `{ok:false,reason:'timeout',degraded:true}`；`sendTalk` 同步 throw、async reject、返回 `{ok:false}` 均 `{ok:false,reason:'error',degraded:true}` 不抛。
- **负控（真实注入工具）**：`sendTalk` 返回正文 + `toolCalls:1`、`toolCalls:[{}]`、或 `toolCallCount:()=>2`，三种情况 `ask` 均精确返回 `{ok:false,reason:'tool-violation'}`，stats `toolViolations=1`，事件/返回值不含工具回复正文；未注入时同一正文成功，故是注入导致失败，负控有判别力。
- **自动 ensure / 坏输入**：未 ensure 首次 `ask` 自动创建并发送；`ask(null)`、`ask({session:''})` 返回 `{ok:false,reason:'invalid'}` 不抛，未发 `sendTalk`。

### 3.5 `hangup` / 关闭状态

- 正常：dispose 收到 talkId、mapping 删除、persist 二次、`talk/hangup` payload `{session}`、stats.hangup1、isTalk false、talkSessionFor null；之后 `ask` 返回 `{ok:false,reason:'hungup'}` 且 sendTalk 调用数不增；同实例 `ensure` 同 session 返回 `{ok:false,reason:'hungup',carrier:'O1'}`，fork 不增、created 仍 1。
- **再次 ensure 同 session 语义**：同 lane 内 `closedSessions` 阻断重建；但新 lane 实例（模拟热重载）的 `closedSessions` 为新空 Set，且旧映射已删，`ensure('w1')` 会重新创建新 T（实测 p1=`talk-1`, p2=`talk-2`, forkCalls=2）。即“挂断为单实例终态，不跨热重载持久化”；若集成把旧异步任务接到新实例，可能给已挂断绑定又建新 T，建议集成时明确调用生命周期/持久化 closed 标记。
- dispose 四种失败（同步抛、async reject、返回 false、async {ok:false}）全部 `ok:true,disposed:false`，mapping 清、isTalk false、talkSessionFor null、后续 ask/ensure 均 `hungup`。
- 无映射 `hangup('never-opened')` 也加入 closed，之后 ensure 返回 hungup、fork0；`hangup(null)` 返回 invalid 不抛。

### 3.6 `onStep`

- 每步返回 `{contract:TALK_CONTRACT,chars:63,reinjected:false/true}`；`compacted:false` 不调 `reinject`、不计数；`compacted:true` 调 `[talkId,{contract:TALK_CONTRACT}]` 并 `reinjected:true`、`compactionReinjections+1`；连续两次 compacted 计数到 2；无 mapping 时 false 不调用；adapter 无 `reinject` 或同步抛错时不抛、返回 false、计数不增；`onStep(null)` 返回契约不抛。
- **M-1 实测**：`reinject: async ()=>{throw new Error('reinject-async-boom')}` 与 `async ()=>false` 两种，`onStep` 均立即返回 `reinjected:true`，等待后 stats 仍 `compactionReinjections=1`、调用 1 次。[lane.js:1426-1430](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1426-L1430>) 在调用时先 +1/置 true，异步结果/拒绝被静默吞；sync throw 才 catch 回 false。

### 3.7 stats 副本、坏输入、冻结入参与全局

- `stats()` 每次返回新对象；`firstAudioSamples` 会 slice，改返回数组/改 `created` 不影响内部；`latencySamples/latencyMs/lastLatencyMs/lastFirstAudioMs` 通过非枚举属性可读且 `latencySamples` 也是 slice，修改不影响内部。注意这些延迟字段不可枚举，`JSON.stringify(stats())`/对象展开会丢（见 L-3）。
- 冻结 config/talk、ensure 入参、ask 入参/digest/window、递归冻结数组；调用后内容不变、不抛。`emit`/`persist` 同步抛均吞掉，不阻断 ensure/ask。`emit`/`persist` 抛错场景下仍能成功 ask。
- `ensure(null/{}), hangup(null), isTalk(null), talkSessionFor(null), onStep(null), ask(null)` 全部不抛；`TALK_CONTRACT` 63 字≤200 且包含四不做关键词；`CARRIERS` 顺序冻结。
- 动态 import 前快照 `Reflect.ownKeys(globalThis)`，运行 probe、decideLane、ensure、ask、onStep、hangup、stats 后无新增/删除全局键；模块无全局状态。

## 4. 变异负控记录

三组均实际改写 [lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)、立即跑 `node --test tests/talk-lane.test.mjs`，并在 `finally` 写回原字节；每个变异前后校验 SHA-256 与逐字节复比。基线：`5e20b90cdbd3de6ea710d926290ddffb1f786440b3d91fe7a8644159358a91ef`。

| 组 | 变异内容 | 变异后 SHA-256 | tests/pass/fail | 变红的测试 | 恢复 SHA |
|---|---|---|---|---|---|
| a | 删掉 `createNew` 中创建后 `restrictTools(talkId, [])` 的调用块（[lane.js:1017-1022](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1017-L1022>)） | `28a5a48c0b2485c8e486113300b6594d02d238f6e4733049cf91b60c9a77f2ab` | 26 / 25 / 1，exit1 | `ensure 创建 T：restrictTools(id, [])、保存映射、persist、事件与 stats` | 恢复为基线 `5e20b90cdbd3de6ea710d926290ddffb1f786440b3d91fe7a8644159358a91ef`，byteIdentical=true |
| b | 删掉 `ask` 中 `directTools > 0` 或 `countedTools > 0` 的整个 `tool-violation` 判定块（[lane.js:1291-1297](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1291-L1297>)） | `d0e99f47432ab51c0c41aaebaf46b804c691718c983492a90244e51cb25d82fb` | 26 / 25 / 1，exit1 | `ask：负控 toolCalls>0 或 toolCallCount>0 → tool-violation，不返回正文` | 恢复为基线 `5e20b90cdbd3de6ea710d926290ddffb1f786440b3d91fe7a8644159358a91ef`，byteIdentical=true |
| c | 删掉 ensure 的映射复用分支与 `ensurePending` 反查，改成每次 `createNew`（[lane.js:1071-1083](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1071-L1083>)） | `959f57264bb4b1e095e0b1b7a216f1abba4b1d6133f16dae4ae7a9f517ef1235` | 26 / 23 / 3，exit1 | `第二次 ensure 幂等复用：created 1 / reused 1 / 不再创建`；`热重载：新 lane 实例 + 同一 mappingStore + exists 为真 → 复用旧 T 不创建`；`反查：adapter.listAllTalkIds 有旧 T 且存在 → 不新建第二个 T` | 恢复为基线 `5e20b90cdbd3de6ea710d926290ddffb1f786440b3d91fe7a8644159358a91ef`，byteIdentical=true |

- **没有不变红的组**；现有测试对 a/b/c 三处都有真实判别力。
- 注意 a/b/c 变红只证明现有测试会抓这些点；B-1/H-1/H-2/H-3/M-1/M-2 是现有 26 例未覆盖的新增缺口（独立探针已抓到）。例如 H-2 的 `restrictTools` 失败不被断言，a 仍只测“调用发生”；B-1 字符串 id 没有用例；并发 ensure 没有用例。

## 5. 问题清单

### blocker

- **B-1 `isolation` 对仅字符串 id / 无元信息 getter 放行，O1/O2 可误判通过**
  - 位置：[lane.js:233-255](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L233-L255>)（`wasObject=false` 时 `unknown.ok=true`，注释“按侧会话创建参数信任”）；对象缺元信息反而 `ok:false`。
  - 证据：独立探针 `forkSide:()=> 'talk-1'` + exists 真 → `carrier:'O1'`、`isolation.ok:true`；getter 返回 `{id}` 亦 O1。
  - 影响：无法证明 side/origin/meta 被宿主保留，O1 被选中后不会再试 O2；S-17/S-18 的“探针前置、失败退 O4”失效。
  - 建议：不是对象或没有明确 `origin==='side'` / `meta.parentSession`（含 getter 查回）一律判 isolation 失败；不要把调用参数侧别当结果证据；补回归用例覆盖字符串/裸对象/getter 缺字段。

### high

- **H-1 `listSessions`/`searchSessions` 的 `null/undefined`（及其他非可识别返回）被当“不含 T”**
  - 位置：[lane.js:259-260](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L259-L260>) `if (raw == null) return {valid:true,found:false}`（[lane.js:298-309](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L298-L309>)）。
  - 证据：创建对象带 `origin:'side'`，list 返回 `undefined`、search 返回 `null` 仍 `carrier:'O1'`、`isolation.ok:true`。
  - 影响：宿主 API 返回空值/接口适配错时反而判隔离，和 B-1 同属 fail-open；违背 S-17“探针失败退 O4”。
  - 建议：不可识别/空返回应给 `isolation=false` 且 detail 明示；只接受可解析的列表（空数组可）。

- **H-2 运行时忽略 `restrictTools(talkId, [])` 失败/异常，仍把 T 判 ready 并映射**
  - 位置：[lane.js:1017-1022](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1017-L1022>)；探针侧 `restrictOutcomeBad` 对 undefined/null 也按成功（[lane.js:312-319](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L312-L319>)）。
  - 证据：`probe:()=>true` 下 `restrictTools` 返回 `{ok:false,effective:false}` 或同步抛错，实测 `ensure` 均 `ok:true`、mapping 写入、talk/created 发出。
  - 影响：T 四不做的第一层门失效；若宿主 restrict 拒绝/不支持而探针 `adapter.probe` 又放行，T 可带工具执行，事后 `toolCalls` 检测只能不返回正文，不能撤销工具副作用；S-18 `tool/call=0` 无法保证。
  - 建议：运行时把 `restrictTools` 返回 `false/{ok:false,effective:false}`、抛错/Promise reject 视为创建失败（dispose 刚创建的 T，不写映射、不发 talk/created）；探针的 restrict 通过需明确有效结果或定义 void 语义并在宿主适配层核实；补禁止/失败路径测试。

- **H-3 并发 `ensure` 同 session 无 in-flight 去重，实测双建 T（F-18/X6）**
  - 位置：[lane.js:1047-1084](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1047-L1084>)、[lane.js:996-1029](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L996-L1029>)：创建 `await` 前未占位，映射在创建返回后才写。
  - 证据：15ms 异步 fork + `Promise.all` 两次 ensure 同 w1 → `talk-1`/`talk-2` 都 ok 都 isTalk，`created:2`，mapping 只保留后写 talk-2。
  - 影响：真实宿主创建/重试或热重载并行时会留下两个 T（其中一个孤儿），违反 S-20/F-18“双 T 不新建”和单脑约束；后续消息可能落到旧/新不同会话。
  - 建议：lane 实例内按 session 复用同一个 in-flight Promise（创建第一刻即登记），跨 lane 实例通过 mappingStore 原子 claim/持久化锁；加入并发 ensure 回归（不修改现有测试也可新增）。

### medium

- **M-1 `onStep` 对异步 `reinject` 失败（reject/返回 false）仍报成功并累计**
  - 位置：[lane.js:1426-1430](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1426-L1430>)。
  - 证据：async throw 与 async `false` 均返回 `reinjected:true`、`compactionReinjections=1`（同步 throw 才 false/0）。
  - 影响：T 被 compaction 后契约重注入实际失败却计成功，F-19 的“检测→重注入”闭环失真，统计误导排障。
  - 建议：若 `reinject` 返回 thenable，让 `onStep` 返回对应 Promise，在 resolve 为 false/ok:false 或 reject 时不置 true、不累加（可另计失败计数）；同步路径保持现契约。

- **M-2 `decideLane` 对缺/未知 carrier 与 truthy enabled fail-open**
  - 位置：[lane.js:505-507](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L505-L507>) `carrierOk = p.carrier !== 'O4'`、`enabled = Boolean(p.talkEnabled)`。
  - 证据：缺 carrier、`carrier:'UNKNOWN'`、`talkEnabled:'true'` 均 `answerBy:'T'`。
  - 影响：探针尚未完成/结果缺失/脏配置时可能把回答路由给不存在的 T；与 O4 默认退 W 的安全方向相反。
  - 建议：只接受 `O1/O2/O3`（严格白名单）且 `talkEnabled===true`；其它一律 `{lane:'W',answerBy:'W'}`，补坏输入矩阵。

- **M-3 O3 放行门槛只看 capability+restrict，isolation=false / lifecycle 失败仍选 O3**
  - 位置：[lane.js:446-451](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L446-L451>)；测试 [talk-lane.test.mjs:115](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/talk-lane.test.mjs#L115>) 标题亦写“subagentCreate + restrict 通过即可”。
  - 证据：补充探针仅提供 `subagentCreate`，让 `listSessions/searchSessions` 明确返回 O3 会话 → `checks.isolation.ok=false`、reasons 有 `O3.isolation: 结果包含 T 会话`，但仍返回 `carrier:'O3',fallback:false`；dispose 返回 false 时 lifecycle=false 也仍 O3，并残留探针会话。
  - 影响：若 O3 不满足“T 不出现在侧栏与搜索”以及探针可清理，S-17/S-18 验收口径下不应作为成功载体；至少与 §5.4 验收“不出现在侧栏与搜索（专项探针）”存在口径冲突。
  - 建议：请设计/产品确认 O3 是否豁免 isolation/lifecycle；若按 S-17“探针 5 项任一失败退回 O4”，应要求 O3 五项通过（或明示 O3 仅可提示/不可承载敏感会话并调整验收）。现有测试锁定了较松口径，修复时需同时对齐测试/设计，不宜静默放行 `isolation.ok=false`。

- **M-4 反查 `listAllTalkIds` 会收养无 parent 的孤儿 T，归属可能串到别的绑定会话**
  - 位置：[lane.js:945-994](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L945-L994>)（排序允许 `parentSession` 缺省项，且只在存在显式 parent/owner 冲突时跳过）。
  - 证据：`listAllTalkIds:[{id:'ownerless-orphan'}]` + exists 真、mapping 空 → `ensure('who-am-i')` reused `ownerless-orphan`、mapping 写入。
  - 影响：热重载/临时 list 返回历史孤儿时，可能把上一个通话 T 的上下文复用给新绑定会话，构成跨会话串线；若两个实例各自看不到对方映射，同一孤儿还可被多次复用（本 lane 内 talkIds 会挡同实例第二次）。
  - 建议：反查只在明确 `parentSession===session` 或 mappingStore 有 owner 记录时复用；无主孤儿默认不复用，另走可审计的清理/认领流程。

- **M-5 探针清理失败不重试，会在宿主残留临时探针会话**
  - 位置：[lane.js:365-381](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L365-L381>)（调用 dispose 前已 `state.disposed=true`）、[lane.js:431-439](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L431-L439>)。
  - 证据：dispose 返回 false 时，O1/O2/O3 三个探针会话全部残留（sessions 至少 3），且仍选 O3；probe 对同名 parent `__lysmor_talk_probe__` 无删除补偿。
  - 影响：每次 carrier 探测失败/回退可能制造 1–3 个临时会话；宿主 dispose 异常或延迟时长期残留，S-19 “无残留会话”受污染。
  - 建议：记录探针会话并在 finally 对所有未确认清理 id 尝试 dispose（可重试/报告残留），清理失败时不要把对应候选判为 pass 或至少显式暴露 `orphans`；集成层启动/关机时清扫。

### low / 集成前置

- **L-1 `src/config.js` 未落地 §3.9 的 talk 默认段/schemaVersion**：lane 的兜底 `enabled:false/maxTokens:160/firstAudioBudgetMs:1200` 实现正确且独立探针通过，但 [config.js:18-93](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/config.js#L18-L93>) 的 `DEFAULTS` 没有 `talk` 字段，grep `talk|firstAudioBudgetMs|schemaVersion` 0 命中。因本卡“不接线”，列为集成前置；接线前需补配置默认/校验/迁移，避免调用方只传 `{}` 时永远 disabled。
- **L-2 O4 报告的 checks 只保留最后一个候选（O3）的 5 项**：[lane.js:467-472](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L467-L472>)。全候选失败原因在 `reasons`（正常），但只看 `checks` 的 UI/日志会误以为只有 O3 失败，且 O3 的 `writebackExempt.ok=true` 出现在 O4 报告中。建议 O4 返回聚合摘要或标明 `checksFrom:'O3'`，至少文档化。
- **L-3 stats 的延迟字段不可枚举**：[lane.js:1453-1474](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1453-L1474>) `latencySamples/latencyMs/lastLatencyMs/lastFirstAudioMs` 通过 `defineProperty(enumerable:false)` 挂载；直接属性读取和副本都正常，但 `JSON.stringify(stats())` 或 `{...stats()}` 会丢延迟观测，若后续事件/健康面板依赖序列化会看不到。现有测试显式断言 `Object.keys` 不含这些键，判断为有意兼容；建议后续统一可观测 schema，避免隐性丢字段。
- **L-4 写回豁免目前仅占位**：`writebackExempt` 为静态 true（除探针 id 命中常量），[lane.js:385-390](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L385-L390>)；提供 `isTalk/talkSessionFor` 但 `index.js` 写回与 `speechGate` 均未接线（检索 0 引用）。本卡范围声明不接线时它是待办而非当前回归，但集成时必须把 `isTalk` 接入所有写回路径并验证 T 不写鱼脑，否则 S-17 的 writebackExempt 只是名义通过。

## 6. 未覆盖与建议

1. **真实宿主能力全部未核实（高风险未知）**：本卡只用 fake adapter 验证协议面。`fork`/宿主 side conversation、`agents.create`、`dsh-subagent` 的真实签名；宿主是否保留 `origin:'side'`/`meta.parentSession`；`list()` 是否真的不过滤 side、`search()` 过滤规则；`restrictTools` 的真实 API 形状/返回语义（void 还是 ok/effective）与是否即时生效；`dispose` 是否真释放、`listAllTalkIds` 真实返回形状；`reinject`/compaction 事件接口，都需在真实 DSH 版本上做能力适配和端到端探针。
2. **首音预算只是约定**：lane 只把 `firstAudioBudgetMs` 作为 `sendTalk` 的**整体**超时和 payload `budgetMs`（[lane.js:1251-1257](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1251-L1257>)），不会测量 TTS 首音；`firstAudioMs` 完全依赖 adapter 自报，缺失不补、不校验。S-18 的 `talk_first_audio_ms p50 ≤1.2s` / S-17 的探针报告仍待真实打点（TTS 入队/首帧）验证，预算不等于达成。
3. **工具隔离最终依赖宿主与 wire 层**：`restrictTools([])` 失效时当前运行时仍放行（H-2）；`ask` 只在 adapter 结果带 `toolCalls` 或实现 `toolCallCount` 时检测，方法缺失/抛错会返回 0（[lane.js:1207-1218](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1207-L1218>)）。事后检测不能阻止已发生的文件/命令副作用；集成层需额外接宿主 `tool/call` 事件按 talkId 计数并对 T 设硬隔离，同时定义 toolCallCount 不可用时的 fail-closed 策略。
4. **T 四不做的软硬层边界**：`TALK_CONTRACT` 只约束提示词；不引用工具参数/结果、不声称完成动作没有独立 validator，完全依赖模型遵守；不写鱼脑靠后续 `isActiveSession` 写回过滤；不调工具靠宿主 restrict + 事后检测。建议集成验收明确每一条对应的硬门/监控，不要把契约文本当 enforcement。
5. **接线清单**：`src/index.js` speechGate 增加 `talkSessions.has(sid)` 分支/lane=talk；section/pre-step 分流 T 四段上下文并每步调用 `onStep`；路由/通话生命周期调 `decideLane/ensure/ask/hangup`；写回过滤接入 `isTalk`；构建产物补 `lib/turn/lane.js`；配置 schema 补 talk 段。当前这些均为 0 引用，符合“不接线”范围，但意味着不能把本报告模块测试绿当作 S-17..S-20 端到端通过。
6. **探针/孤儿治理**：上线前对真实宿主验证探针会话不会计入侧栏/历史或清理干净；增加最大候选/超时与残留报告；`listAllTalkIds` 的无主孤儿不要自动收养（M-4）。
7. **并发/生命周期**：除了 ensure in-flight 去重（H-3），应明确挂断后的 `closedSessions` 是否跨热重载持久化；若旧绑定同一 session 的迟到异步操作可在新 lane 再建 T，需要 generation/epoch 机制避免幽灵 T。
8. **建议优先修复顺序**：B-1/H-1（isolation fail-closed）→ H-2（restrictTools 结果/异常闭环）→ H-3（并发占位）→ M-1/M-2/M-3；每项先补独立回归/负控再修，确认现有 26 例和 3 组变异仍红绿有效。
