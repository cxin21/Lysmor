# M2-3 进度投影审查报告（`turn/progress.js` + `index.js` 接线 + `/turn/state`）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

日期：2026-12-17｜审查者：rev-m2-3｜范围：`dsh-plugin/lysmor-companion/src/turn/progress.js`（546 行，新）、`tests/progress.test.mjs`（16 例，新）、`src/index.js` 中 progress 接线（import、progressProjector、session/event 与 agent/assistant-stream 钩子、1s tick interval、GET /turn/state、`__lysmorTest` 暴露）

## 1. 结论

**`needs_revision`（不通过）**。进度投影器主体（8 类归类、阶段转换、注入时钟下 elapsedMs/silentMs、tick ≥1s 节流、不泄漏、文案表、digest ≤200 字、work/end 保留、单一 unref 定时器、dispose 清理、路由方法校验）实现扎实，既有 16 例与全量测试均绿；但独立探针发现 **1 个阻塞缺陷（B-1）**：工具运行期任何 `agent/assistant-stream` 帧（含 `tool-call-delta`、`text-delta`、`start`，以及投影器层的 `assistant/*` 事件）都会把 `phase='tool'` 覆盖成 `streaming`，直接违反 S-21「工具期应显示『跑命令… 第 N 步』」与设计 §4.3 状态机（`streaming ├─ tool-call-delta ─▶ tool`）。另外发布产物 `lib/` 未重建（H-1），若按 `package.json` 的 `main/exports` 加载则 M2-3（连同 M2-1 `vis.js`）完全不在部署物里。

另有 3 个中危：`sessions()` 无 TTL/无淘汰导致与会话数线性增长、`userTextOf` 对 `data.message.source.kind` 的插件注入过滤缺失、`digestFor` 仍旧且 `progressProjector.digest` 未接线（后两项部分属已知 deferred，但前者已在真实 shape 候选中复现失败）。

审查对象基线 sha256（审查开始/结束一致）：

| 文件 | sha256 |
|---|---|
| `src/turn/progress.js` | `e01243185eeca5d9921b5b38c28e401331ffc503354da4e4b6197bb88cacbc3e` |
| `src/index.js` | `7a6d1c4115cb892b34763a905b2fa7e421617ad2048d266b2a42a4aa4324bd4d` |
| `tests/progress.test.mjs` | `b2de72a220ac9c50f75c357ae372fc88445800beeaa30d1eddda761350f3f1fc` |
| `lib/index.js`（旧构建，未随 M2 更新） | `c1de814799b6b88022225214134f1e82cce097864a92c675ccd2838ad821756b` |

硬约束遵守：未改 `src/`、`tests/`、`docs/`（本报告除外）；未提交 git；变异为内存备份临时改 `src/turn/progress.js`，每组结束后立刻写回并校验 sha256 与基线一致；所有临时探针/结果在未跟踪目录 `.out/rev-m2-3/`。

## 2. 必做 1：测试结果

| 命令（cwd=`dsh-plugin/lysmor-companion`） | tests | pass | fail | skipped | 备注 |
|---|---:|---:|---:|---:|---|
| `node --test tests/progress.test.mjs tests/events.test.mjs tests/events-sse.test.mjs tests/say-wiring.test.mjs tests/runtime-apply.test.mjs tests/interrupt-note.test.mjs` | 71 | 71 | 0 | 0 | 首次与变异恢复后各跑一次，均全绿（约 2.6–3.0s）；未遇到 vis.js/splitter.js 瞬时红 |
| `node --test tests/`（全量） | 347 | 346 | 0 | 1 | 唯一 skip：`baseline-cli.test.mjs` 的「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」（CI 环境变量未设，非本次回归）；耗时约 36.8s |

结论：作者声称的 16 例与既有套件全部通过，**但 16 例全绿并不能覆盖 B-1（工具期 + assistant-stream 交叠）**，见 §5.6。

## 3. 设计对照表

| 设计条款 | 要求 | 实现/证据 | 判定 |
|---|---|---|---|
| §5.5-1 唯一投影器 | `turn/progress.js` 订阅 `session/event`，产出 WorkFrame/ProgressSnapshot；只读元数据（type/turn/step/name/callId/error），不读 arguments/content | `src/index.js:37,346-358,742-761`：`projectProgress` 调 `onEvent`，变更时 `statePayload` 经 eventBus 发 `work/state`；另从 `agent/assistant-stream` 钩子注入合成事件（`:723-738`）。`onEvent` 对 tool/call 只取 `name` 归类后丢弃，不存 name；不读 arguments/content；user/message 仅取前 80 字作 goalGist（设计明确允许，见下） | 基本通过；**但投影器被合成事件越权改相（B-1）**，且插件注入过滤有嵌套 source 缺口（M-2） |
| §5.5-2 文案表 | thinking「她在想… · Ns」；tool「{类别}… · 第 N 步 · Ns」；streaming「她在说」；finalizing「她在整理…」；aborted「已停止」 | `progress.js:70-110`：`labelFor` 实测输出 `她在想… · 8s`、`跑命令… · 第 2 步 · 8s`（8 类中文全对）、`她在说`、`她在整理…`、`已停止`、`空闲`（idle 默认）；不含工具名/路径（`labelFor` 忽略 `tool.name`/`tool.path`） | 通过 |
| §5.5-3 SSE | `/voice/events` 推 `work/state`（变更即推）与 `work/progress`（≥1s 节流）；客户端与播放态合并 speaking 优先 | 服务端：`statePayload` 按 `phase/turn/step/category` 去重，同 key 不重推；`tick` 首 tick 发、之后距上次发布 <1000ms 返回 null；真实 1s interval 实测发出。客户端：`src/client.js`、`lib/client.js` 均无 `work/state`/`work/progress`/`/turn/state` 引用 | 服务端通过；客户端消费属 M2 后续（未覆盖，见 §8） |
| §5.5-4 静默阈值 | `silentMs>20s` 且开关开启 → 预录「还在跑…」（1 次/30s，默认关闭） | `silentMs` 正确计算（snapshot/ work/progress 都有）；全仓无 `nudge`/`progress.nudgeEnabled` 配置或触发逻辑，也无 30s 冷却 | **未实现（deferred，不阻断）**；默认关闭，记遗留 |
| §5.5-5 共用 digest | T 与闸门用同一份 digest（§3.5） | 投影器有 `digest()`（字段 task/step/elapsed/last、≤200 字、无工具名/路径）；但 `index.js` 从未调用 `progressProjector.digest`；仍在用 M1 的 `digestFor`（`index.js:3057-3100`，传给 sayService `:3103`），其从 `ownEvents()` 读 assistant 正文截 200 字作 `last` | **未打通（M-3，deferred）**：§3.5「不允许模型自述」与「共用一份」尚未达成 |
| §3.2 WorkFrame | `{session,lane,turn?,step?,phase,tool?:{name,category,startedAt},elapsedMs,lastProgressAt,goalGist?}` | `frame()` 返回 `session,lane,phase,elapsedMs,lastProgressAt`, 可选 `turn/step/goalGist`, `tool:{category,startedAt}`；**刻意不含 `tool.name`**（注释与测试均明确「不保存 name」）；无状态返回 idle 默认帧 `{session,lane:'work',phase:'idle',elapsedMs:0,lastProgressAt:0}`；附录 TurnFrame/StepFrame/ToolFrame 未在本模块实现 | 字段除 `tool.name` 外齐全；缺 name 是隐私上的收紧（S-21 要无工具名），但类型与设计文档漂移（L-1）；ToolFrame 等未实现 |
| §3.5 ProgressSnapshot | `{session,turn?,step?,phase,label,category?,elapsedMs,silentMs}` | `snapshot()` 实测 tool 期键恰为 `session,turn,step,phase,label,category,elapsedMs,silentMs`；无状态/未知会话 `{session,phase:'idle',label:'空闲',elapsedMs:0,silentMs:0}`；不含 goalGist/tool name/args/content | 通过 |
| §3.5 GateDigest | `{task,step,elapsed,last}`，≤200 字，仅闸门/T | `digest()` 四键齐全；截断 80/40/16/32，理论最大 168 字，实测 40/85/25 字；`task=goalGist`（80 字）、step 类别中文、last「她在想/正在看文件/她在说/已停止/空闲」均无工具名/路径；`last` 用类别而非设计示例的路径（更符合 S-21 无路径） | 通过（但未接线，见 §5.5-5） |
| §3.7 work/state | `{phase,turn,step,category?,elapsedMs}` | `payloadOfState` 按需带 turn/step/category + elapsedMs；实测同步发布；所有 work/state 键白名单校验通过；turn/start 时无 step 则省略 step（可选字段语义，旧 M0-2 也如此） | 通过（字段形状）；被 B-1 污染 phase 除外 |
| §3.7 work/progress | `{turn,step,elapsedMs,silentMs}`（≥1s 节流） | `tick()` payload 固定四键，无 step 时 `null` 占位；实测真实定时器首轮/次轮 payload 键与数值正确，elapsed/silent 单调增长 | 通过 |
| §3.7 work/end | `{turn,reason}`，轮末权威事件 | `index.js:751-757` 在 `turn/end` 原样发布 `{turn,reason:kind}`；实测 completed/aborted/interrupted/error 四类均保留，且随后发 `work/state` idle/aborted | 通过 |
| §8 S-21 三步工具轮 | 依次显示类别+步数，无工具名/参数/结果；tool 在 tool/call 后 ≤100ms | tool/call 同步到达（实测 emit 调用内完成，dTool < 100ms）且 payload 为 `{phase:'tool',turn,step,category:'shell',elapsedMs}`，无工具名/参数/路径/结果；**但工具运行中再来任意 assistant-stream 帧会翻成「她在说」**（5/5 复现，B-1） | **不通过（B-1）** |
| §8 S-22 工具 41s | 文案持续计时；`silentMs` 增长；静默占比 <0.5% | 纯投影：tool 运行中 t=4000→7000 silentMs 0→3000、label 3s→6s；真实 1s tick：1010→2020/2021ms，silentMs 同步增长不被 tick 重置；工具结束后 `silentMs` 归 0；无 20s nudge（默认关） | 计时/节流通过；nudge 未实现（deferred）；UI 是否被 B-1 打断另计 |
| §8 S-23 播放中 SSE 断线 | 3s 轮询 `/turn/state` 兜底；恢复不重复播 | 服务端：断线（取消订阅）后 `/turn/state` 仍返回最新 snapshot（既有测试 + 本探针路由）；SSE 重连续传由 M0-2 覆盖；客户端 3s 轮询与播放去重未实现（client.js 无引用） | 服务端兜底通过；客户端轮询/去重属后续 |
| §6 F-12 SSE 断线 | 3s 轮询兜底，文案仍更新 | 同 S-23：`/turn/state` 快照更新正确（工具→结果→思考实测）；客户端轮询缺失 | 服务端通过；客户端后续 |
| §6 F-27 长工具（>60s） | `work/progress` `silentMs` 进度条 | 投影器与 SSE 产出 `silentMs`，实测持续增长；进度条/UI 与 20s 提示未实现 | 数据面通过；UI/nudge 后续 |
| §4.3 工作轮状态机 | idle→thinking→tool→thinking；streaming ├─ text-delta；├─ **tool-call-delta ─▶ tool**；tool/result 才离 tool | 投影器把 `assistant/stream*`/`assistant/stream/chunk`/`assistant-stream` 以及 `assistant/message` 无条件置 `streaming` 并 `tool=null`（`progress.js:366-378`）；`tool-call-delta` 未映射到 tool；index 钩子也不看 chunk 类型 | **不通过（B-1）** |
| 旧 M0-2 work/state `reason` 移除兼容 | §3.7 work/state 无 reason；work/end 保留 reason | 旧实现（仍留在 `lib/index.js:735-745`）在 idle 的 work/state 带 `reason:kind`；新 `payloadOfState` 无 reason。`events.test.mjs` 只用事件总线测 work/state（`{phase:'thinking'}` 等），`events-sse.test.mjs` 同样自造总线事件，`say-wiring.test.mjs` 只发 turn/end 不消费 work/state；全仓无测试断言 work/state.reason。`progress.test.mjs` 断言 work/state 键白名单与 work/end `{turn,reason}`。`client.js`/`lib/client.js` 无 work/state 引用 | 仓内无兼容性破坏；外部若曾读 work/state.reason 需改读 work/end（符合 §3.7）；记录为低风险提示 |

## 4. 必做 2：独立探针（脚本 `.out/rev-m2-3/probe-pure.mjs`、`probe-wire.mjs`，结果 JSON/TAP 同目录）

### 4.1 纯投影器探针 `probe-pure.mjs`：125 条断言，124 pass / 1 fail

失败项：`goalGist:ignore-nested-plugin-source`（见 M-2）。其余逐条：

**分类（12 个指定名字全中）**：`read→fs-read`、`grep→fs-read`、`write→fs-write`、`edit→fs-write`、`bash→shell`、`pwsh→shell`、`search→search`、`web→web`、`fetch→web`、`subagent→subagent`、`schedule→schedule`、`unknown→other`；`TOOL_CATEGORIES` 恰 8 类，`CATEGORY_LABELS` 8 个中文类别对应 `看文件/写文件/跑命令/查找/查资料/叫助手/排计划/忙一下`。

**归一（30 个用例全中）**：`Read`/`READ_FILE`/`readFile`/`ReadFile`/`GREP`/`list_directory`/`mcp__srv__list_mcp_resources`→fs-read；`WriteFile`/`write_file`/`Edit`→fs-write；`BASH`/`PowerShell`/`PWSH`/`shell_exec`/`run_command`→shell；`mcp__github__search_issues`→search；`WebSearch`/`web_search`/`mcp__srv__web_fetch`→web；`spawn_agent`/`DelegateTask`→subagent；`mcp__srv__schedule_create`/`CronCreate`→schedule；`unknown_tool`/`___`/空串/空白/`专有工具`→other；坏输入 null/undefined/123/{}/[] 全 other。

**启发式边界观察（非错误，但可误分类）**：`todo_write→fs-write`、`task_create→fs-write`、`read_url→fs-read`、`run_tests→shell`、`notebook_edit→fs-write`、`apply_patch→fs-write`、`execute_terminal_command→shell`、`mcp__srv__search_symbol→search`、`get_file_problems→other`、`web_fetch→web`。属 token 前缀/后缀启发式的已知局限（L-3）。

**文案表**：`labelFor({phase:'thinking',elapsedMs:8000})`=`她在想… · 8s`，0ms=`她在想… · 0s`；`{phase:'tool',step:2,elapsedMs:8000,tool:{category:'shell'}}` 与 flat `category` 两种形状均=`跑命令… · 第 2 步 · 8s`；8 类逐一 `cn… · 第 3 步 · 41s`；streaming=`她在说`、finalizing=`她在整理…`、aborted=`已停止`、idle/未知/null=`空闲`；带 `tool.name='read_file'`、`tool.path='/secret/a.txt'` 的帧输出仍=`看文件… · 第 1 步 · 0s`（不泄漏）。

**阶段转换 + 注入时钟精确断言（clock 起点 1000）**：

| 时刻 | 事件 | 实际 statePayload / snapshot / frame | 断言 |
|---|---|---|---|
| 1000 | turn/start{turn:3} | state `{phase:'thinking',turn:3,elapsedMs:0}`；frame `{session,lane:'work',turn:3,phase:'thinking',elapsedMs:0,lastProgressAt:1000}` 无 step/tool；label `她在想… · 0s`；digest `{task:'',step:'',elapsed:'0s',last:'她在想'}` | 通过 |
| 2500 | step/start{turn:3,step:2} | state `{phase:'thinking',turn:3,step:2,elapsedMs:1500}`；silentMs 0；label `她在想… · 1s` | 通过 |
| 4000 | tool/call{turn:3,step:2,name:'bash',arguments:{command:'echo SECRET'}} | state `{phase:'tool',turn:3,step:2,category:'shell',elapsedMs:3000}`；frame.tool `{category:'shell',startedAt:4000}` 且键仅 `category,startedAt`；label `跑命令… · 第 2 步 · 3s`；silentMs 0；首 tick `{turn:3,step:2,elapsedMs:3000,silentMs:0}` | 通过 |
| 7000 | 无事件（工具运行中） | elapsedMs 6000、silentMs 3000、label `跑命令… · 第 2 步 · 6s`、lastProgressAt 仍 4000 | 通过 |
| 7000 | tool/result{turn:3,step:2,callId:'c-1',content:'SECRET-RESULT'} | phase thinking、tool 消失、state `{phase:'thinking',turn:3,step:2,elapsedMs:6000}`、silentMs 0 | 通过 |
| 8000 | assistant/message{turn:3,message:{content:[{type:'text',text:'SECRET-TEXT'}]}} | phase streaming；state `{phase:'streaming',turn:3,step:2,elapsedMs:7000}`；label 她在说 | 通过 |
| 9000 | turn/end{turn:3,reason:{kind:'completed'}} | phase idle；state `{phase:'idle',turn:3,step:2,elapsedMs:8000}`；label 空闲；frame.elapsedMs=8000 | 通过 |
| 20000 | 无事件 | frame.elapsedMs 仍 8000（冻结）；snapshot.elapsedMs 8000、silentMs 11000 | 通过 |

**结束原因（clock 100→turn/start；600 tool/call pwsh；1100 turn/end；3100 观察）**：`aborted`、`interrupted` → phase `aborted`、label `已停止`、digest.last `已停止`；`completed`、`error`、`max-tokens`、缺失 reason → phase `idle`、label `空闲`、digest.last `空闲`；六种 elapsedMs 均冻结 1000、t=3100 时 silentMs 均 2000、tool 均清空。`reason:'aborted'`（字符串）→ aborted；无 reason → idle。

**不泄漏（独立机密：SECRET-ARGS-9f3 / SECRET-RESULT-8a2 / SECRET-TEXT-7c1 / SECRET-TOOL `mcp__secret__read_file` / SECRET-PATH `/secret/project/keys.txt` / SECRET-CALLID-5e5 / SECRET-REASON-4d4，并把 SECRET 放在 tool/call arguments、tool/result content/output/arguments、assistant/message 正文、turn/end reason.detail 以及 user goal 中）**：对 turn/start → user/message → step/start → tool/call → tool/result → assistant/stream → assistant/message → turn/end 各阶段收集 `frame/snapshot/digest/statePayload/tick payload` 共 7 组，整个 JSON blob 中上述机密串、工具名、路径、`"arguments"`、`"content"`、`"name"` 全部 **0 命中**（`leakHits: []`）；`frame.tool` 键仅 `category,startedAt`；state 在 tool 期仅 `{phase:'tool',turn:7,step:1,category:'fs-read',elapsedMs:2000}`；tick 仅 `{turn:7,step:1,elapsedMs:2000,silentMs:2000}`；snapshot 键恰 8 个（session/turn/step/phase/label/category/elapsedMs/silentMs）且不含 goal。**goalGist 边界**：`frame.goalGist` 与 `digest.task` 含用户目标前缀（设计允许，仅给 T/闸门）；snapshot/statePayload/tick 的 JSON 不含 goal 前缀；`digestTotalChars=40`。

**digest 上限与 goalGist 过滤**：超长 goal 下 goalGist 恰 80 字且为原文前缀，digest 总计 85 字 ≤200；step=123456/bash/elapsed=999s 的 digest 总计 25 字（理论截断上限 80+40+16+32=168 ≤200）；`<system-reminder>` 被剥离，顶层 `data.source.kind='plugin:...'` 注入被忽略；**但 `data.message.source.kind='plugin:dsh-lysmor-companion/volatile'` 的嵌套 shape 未忽略，goalGist 从 `真正用户任务` 被覆盖为 `VOLATILE-INJECTED-STATE-SHOULD-NOT-BE-GOAL`（M-2，失败项）**；跨 turn 的旧 goal 在新 turn/start 时清空、新 user/message 后取新目标（通过）。

### 4.2 节流探针（注入时钟，结果全通过）

| 调用 | 返回 |
|---|---|
| `tick('t')`（clock=0，首 tick） | `{type:'work/progress',payload:{turn:2,step:1,elapsedMs:0,silentMs:0}}` |
| `tick('t',999)` / `tick('t',500)` | `null` / `null` |
| `tick('t',1000)` | `{turn:2,step:1,elapsedMs:1000,silentMs:1000}` |
| `tick('t',1000)` 再来 / `tick('t',1999)` | `null` / `null`（<1s 不发） |
| `tick('t',2000)` | `{...,elapsedMs:2000,silentMs:2000}` |
| clock=3000 时 `tick('t')` | `{...,elapsedMs:3000,silentMs:3000}`；frame.lastProgressAt 仍 0、snapshot.silentMs=3000（tick 不改反馈时刻） |
| tool/result@3500 后 `tick('t')`@3500 | `null`（距上次 tick 500ms） |
| @4000 `tick('t')` | `{turn:2,step:1,elapsedMs:4000,silentMs:500}`（工具结束后 silentMs 从 3500 起算） |
| 结束后 `tick('t',10000)` / aborted 会话 / 未知会话 | 均 `null` |
| 无 step 的 turn/start 后 `tick('t3',0)` | `{turn:5,step:null,elapsedMs:0,silentMs:0}`，四键顺序固定 |
| 新 turn 重置节流后 `tick('t4',500)` | 非空，turn=7 |

**silentMs 随工具运行增长且不被 tick 重置**：tool/call@6000 后 t=9000/12000 的 snapshot.silentMs=3000/6000，frame.lastProgressAt 保持 6000；tool/result 刷新为 0；tick 只更新 `lastTickAt`。

### 4.3 真实接线探针 `probe-wire.mjs`：57 条断言，52 pass / 5 fail（5 条全为 B-1 优先级）

真 harness `makeFakeCtx` + 真 `apply(src/index.js)`（`LYSMOR_TEST_HOOKS=1`、临时状态目录、fetch stub），真注册路由与 SSE `/voice/events`。

**同步时序（无任何 sleep，emit 返回后立即读 SSE）**：

| 事件 | 最近 work/state / work/end | 断言 |
|---|---|---|
| session/event `turn/start{turn:1}` | `work/state {phase:'thinking',turn:1,elapsedMs:0}`，键 `elapsedMs,phase,turn`；emit 耗时 <100ms | 同步通过 |
| `step/start{turn:1,step:2}` | `{phase:'thinking',turn:1,step:2,elapsedMs:…}` | 通过 |
| `tool/call{turn:1,step:2,name:'bash',callId:'SECRET-CALLID-5e5',arguments:{command:'echo SECRET-ARGS-9f3',path:'/secret/project/keys.txt'},content:'SECRET-RESULT-8a2'}` | 同步 `{phase:'tool',turn:1,step:2,category:'shell',elapsedMs:…}`，键恰 `category,elapsedMs,phase,step,turn`，去掉 elapsedMs 后等于 `{phase:'tool',turn:1,step:2,category:'shell'}`；frame.tool 键仅 `category,startedAt`；`/turn/state?session=` 的 snapshot 为 `{session,turn:1,step:2,phase:'tool',category:'shell',label:'跑命令… · 第 2 步 · Ns',elapsedMs,silentMs}` 键恰 8 个；emit 耗时 <100ms | 通过 |
| `tool/result{turn:1,step:2,…,content:'SECRET-RESULT-8a2',arguments:{…}}` | `{phase:'thinking',turn:1,step:2,elapsedMs:…}`，无 category 键 | 通过 |
| `agent/assistant-stream` start（agent.session.id=sid） | `{phase:'streaming',turn:1,step:2,elapsedMs:…}` | 通过 |
| 同 attempt 的 text-delta（`SECRET-STREAM-TEXT-6b0`）/reasoning-delta / tool-call-delta / `end` | work/state 计数不变（同 phase 去重）；SSE 正文不含 chunk text；tool-call-delta 在「无工具运行」时仍 streaming（未映射到 tool，与 §4.3 不符，归入 B-1） | 去重/不泄漏通过；映射见 B-1 |
| session/event `assistant/message`（正文 `SECRET-TEXT-MSG-7c1`） | phase 保持 streaming，不重复推 work/state | 通过 |
| `turn/end{turn:1,reason:{kind:'completed'}}` | `work/end` payload 恰 `{turn:1,reason:'completed'}`；随后 `work/state` phase idle、turn 1、step 2、elapsedMs 数值；label 空闲；wait 120ms 后 snapshot.elapsedMs 不变（冻结），silentMs 只增 | 通过 |
| turn 2 `tool/call pwsh` → `turn/end{reason:'aborted'}` | `work/end {turn:2,reason:'aborted'}`；work/state phase aborted；/turn/state label 已停止 | 通过 |
| turn 3 `turn/end{reason:'interrupted'}` | `work/end {turn:3,reason:'interrupted'}`；work/state 与 snapshot 均 aborted | 通过 |
| turn 4 `turn/end{reason:'error'}` | `work/end {turn:4,reason:'error'}`；work/state idle | 通过 |

**接线不泄漏**：整个 SSE 正文（4243 字节，40 个 work/state 事件 + work/end，env A 不足 1s 故 0 个 progress）对 `SECRET-ARGS-9f3 / SECRET-RESULT-8a2 / SECRET-TEXT-7c1 / SECRET-STREAM-TEXT-6b0 / SECRET-PATH / SECRET-CALLID-5e5 / SECRET-GOAL-目标文字-9z / SECRET-REASONING / read_file / pwsh / "bash" / arguments / toolName / goalGist` 全部 **0 命中**；所有 work/state payload 键均在 `phase,turn,step,category,elapsedMs` 白名单内。`/turn/state`（单会话、全部、未知会话）正文同样 0 命中。

**goalGist 边界（真实接线）**：发 user/message 含 `SECRET-GOAL-目标文字-9z` 后，`seam.progressProjector.frame(sid).goalGist` 与 `digest(sid).task` 均为该串；SSE 正文不含该串（`sseHasGoal:false`），`/turn/state?session=` 响应不含该串且 snapshot 键无 goalGist/task（`stateHasGoal:false`）。即设计允许的 frame/digest 保留、SSE/HTTP/语音面不出现——**通过**。

**`/turn/state` 路由**：GET 无 session → 200 `{ok:true,at:number,states:[…]}`（每项 snapshot），`?foo=1&session=<sid>` → 200 `{ok:true,at,state:{…}}`；未知 session → 200 `{ok:true,at,state:{session:'ghost-xyz',phase:'idle',label:'空闲',elapsedMs:0,silentMs:0}}`；`?session=` 空值 → 200 返回 `states` 数组而非单对象（行为记录，L-5）；POST/PUT/DELETE/PATCH → 405 `{ok:false,error:'method not allowed'}`（四法均测）；响应无机密/工具名/goal。

### 4.4 状态优先级专项（B-1 的直接证据）

**真实钩子/帧（probe-wire）**：每个场景都先 turn/start→step/start→tool/call（name=`read_file`，含 SECRET 参数），确认 before 状态为 `tool` / label `看文件… · 第 1 步 · 0s`，再注入实际会到达 `agent/assistant-stream` 钩子或 `session/event` 的帧，观察最后一帧 work/state 与 `/turn/state`：

| 场景（turn） | 注入 | before work/state | after work/state | after /turn/state label | 是否被误翻 streaming |
|---|---|---|---|---|---|
| 5 | `agent/assistant-stream` frame `{type:'chunk', chunk:{type:'tool-call-delta', name:'read_file', argumentsDelta:…}}` | `{phase:'tool',turn:5,step:1,category:'fs-read',elapsedMs:0}` | `{phase:'streaming',turn:5,step:1,elapsedMs:0}`（category 被清） | `她在说`（phase streaming） | **是（应为 tool）** |
| 6 | 同钩子 frame chunk `text-delta`（SECRET-STREAM-TEXT） | 同上 turn 6 | `{phase:'streaming',turn:6,step:1,elapsedMs:0}` | `她在说` | **是** |
| 7 | 同钩子 frame `{type:'start'}` | 同上 turn 7 | `{phase:'streaming',turn:7,step:1,elapsedMs:0}` | `她在说` | **是** |
| 8 | `session/event {type:'assistant/stream',data:{turn:8}}` | 同上 turn 8 | `{phase:'streaming',turn:8,step:1,elapsedMs:0}` | `她在说` | **是** |
| 9 | `session/event {type:'assistant/message',…}` | 同上 turn 9 | `{phase:'streaming',turn:9,step:1,elapsedMs:0}` | `她在说` | **是** |

合计 `priorityFlippedCount=5/5`。**纯投影器层同样**：对 `assistant/stream`、`assistant/stream/start`、`assistant/stream/chunk`、`assistant-stream`、`assistant/message` 五种事件在 tool 期注入，全部从 `tool`（`跑命令… · 第 1 步 · 0s`）翻成 `streaming`（`她在说`），并继续发出 `{phase:'streaming',turn:1,step:1,elapsedMs:2000}`。根因：`progress.js:366-378` 的 assistant 分支无条件 `st.phase='streaming'; st.tool=null`；`index.js:735` 把 `frame.type==='start'||'chunk'` 一律合成 `{type:'assistant/stream'}`，丢失 chunk 类型（`tool-call-delta` 未按 §4.3 映到 tool），也未检查当前是否 tool 运行期。

**为什么现有 16 例全绿仍漏掉**：`tests/progress.test.mjs` 的接线 `agent/assistant-stream` 用例（约 744-772 行）在 `turn/start` 后直接发 `start`/`chunk`，从未在 `tool/call` 之后发 chunk；纯投影用例只测了 `assistant/stream` 从 thinking/streaming 出发，没有 tool→stream 的负向断言；无 mutation 要求「tool 期不受 stream 影响」。

### 4.5 定时器专项（真实等待，不是注入时钟替代）

在 harness 进程中包装 `setInterval/clearInterval`（透传原始实现）捕获 apply 期间创建的全部 interval：

- **单一定时器**：`createdDuringApply` = `[6000, 1000]`（6000ms 为既有 polling timer，1000ms 恰一个 progress timer）；`oneSecondCount=1`。
- **unref**：progress Timeout `hasRef() === false`（apply 内 `progressTimer.unref()` 生效），`_idleTimeout=1000`。
- **真实触发**：登记两个会话 `tick-A`、`tick-B`（turn 1/2，step/start，tool/call bash/read_file；`tick-A` 还带用户 goal `SECRET-GOAL-TICK-8z`）。emit 返回瞬间 `work/progress` 数为 0；`await wait(1250)` 后收到 2 帧：turn 1 与 turn 2 各一帧，`elapsedMs=1010, silentMs=1010`（均 ≥900，实测等待 1261ms），载荷键恰 `turn,step,elapsedMs,silentMs`，数值均 number；SSE 正文无 `SECRET`、无 `bash`/`read_file`（progress 不含工具名/参数/goal）。
- **连续两轮**：再 wait 1050ms 后累计 4 帧；turn 1：1010→2020ms、silentMs 1010→2020；turn 2：1010→2021ms、silentMs 1010→2021（单调增长，无重复）；每秒 1 帧，符合 ≥1s 节流。
- **结束后停发**：两会话 `turn/end`（completed/aborted）后记录 `atEnd=4`，wait 1150ms 后仍为 4。
- **dispose 清理**：新活跃会话 `tick-C`（turn 9，tool/call pwsh）后 `envB.dispose()`：`cleared.includes(progressHandle)===true`、`progressHandle._destroyed===true`；wait 1250ms 后 progress 数仍为 `beforeDispose=4`（不再发帧）。
- **多会话隔离**：s1/s2 的状态与 turn 互不串扰（纯探针同测：s1 tool/result 后 s1 thinking、s2 仍 tool；reset s1 后 s2 仍 tool；若 reset s1 后 frame(s1) idle）。
- **测试环境说明**：现有测试用真实 `setTimeout 1250ms` + 源码正则（`setInterval(` 恰好 2 处、`unref`、`clearInterval`）；本次独立探针用真实等待 + 运行时捕获句柄/clearInterval 行为补强，未用 fake timer 替代真实触发验证。

### 4.6 `sessions()` 增长（TTL 缺失）

- 纯投影器：连续 60 个会话 turn/start→turn/end 后 `sessions().length=60`；把注入时钟推进 10 小时（`10*60*60*1000`）后仍 60，`frame('sess-0').phase` 仍 idle；只能手动 `reset('sess-0')`（返回 true、length 59、frame 变 ghost idle）。
- 真实接线 Env C：seed 45 个会话（每个 turn/start→tool/call bash→turn/end completed）后，`seam.progressProjector.sessions().length=45`，`GET /turn/state`（无 session）返回 45 项、全部 idle、响应约 4261 字节；手动 `reset('old-0')` 后路由返回 44 项——但 `index.js` 全文没有任何 `progressProjector.reset` 调用，turn/end 不淘汰，tick 每秒遍历全部历史会话（仅跳过非活跃）。

## 5. 必做 3：变异负控（真改真跑真恢复，全部被杀死，无缺口）

脚本 `.out/rev-m2-3/mutate.mjs`；结果 `.out/rev-m2-3/mutation-results.json`，逐组原始 TAP `.out/rev-m2-3/mutation-*.tap.txt`。基线 `src/turn/progress.js` sha `e0124318…cbc3e`；每组运行 `node --test tests/progress.test.mjs`（16 例）。

| 组 | 变异（仅 `src/turn/progress.js`） | 变异后文件 sha256 | 结果（16 例） | 失败测试 | 恢复后 sha | 判定 |
|---|---|---|---|---|---|---|
| a | 去掉 tick 1000ms 节流：`if (st.lastTickAt != null && (t - st.lastTickAt) < 1000) return null` → `if (false && …) return null` | `e7a38285811f0ad5b2bad7994f564e03dc57cbd19c6fb4eb19ed18ac67c88aba` | 15 pass / **1 fail** | `tick 节流：首 tick 发布；+999 null；+1000 发布；连续 tick null；结束后不发布；payload 形状固定` | `e0124318…cbc3e` 一致 | ** killed，无缺口** |
| b | 把工具名存进状态并进 statePayload：tool/call 处 `st.tool = {category,startedAt:t,name}`；`payloadOfState` 增加 `payload.toolName = st.tool.name` | `562ba4e4a775bb767464f5ed7de78bcd59b07d9b389630ff8eb799cb7b5738c9` | 11 pass / **5 fail** | ① 阶段转换（tool 对象键断言）；② statePayload 去重（state 期望）；③ 不泄漏（纯投影）；④ 接线：session/event 序列（SSE 不泄漏）；⑤ 接线：1s 定时器（SSE 不含工具名） | `e0124318…cbc3e` 一致 | **killed，无缺口** |
| c | 去掉 tool/call 的 `st.phase='tool'` 处理（保留 `st.tool` 赋值） | `7704b4bf1c3c929ba275bc5b78daa023147702bc4c7fa8d40176f9d566f7a53f` | 8 pass / **8 fail** | 阶段转换；elapsedMs/silentMs；statePayload；goalGist；不泄漏；坏输入/多会话；GET /turn/state；session/event 接线序列 | `e0124318…cbc3e` 一致 | **killed，无缺口** |

所有变异仅改 `src/turn/progress.js`，每组 `finally` 内存备份写回并校验；全部结束后 `finalSha===baseSha`、`src/index.js` 与 `tests/progress.test.mjs` sha 未变；随后复跑 `tests/progress.test.mjs` 16/16 pass、指定 6 文件 71/71 pass。

## 6. 必做 4：只读元数据 / SSE 语音面 / digest 边界核对（汇总）

- **投影器内部**只保存 `turn/step/phase/startedAt/tool.category/tool.startedAt/lastFeedbackAt/lastTickAt/goalGist/reason`；不保存 name/arguments/content/结果/assistant 正文；`toolNameOf` 只取 name 送 `categorizeTool` 后丢弃。
- **frame** 允许带 goalGist（设计 §3.2 明确只给 T/闸门）；实测 frame 含 user 前 80 字，**snapshot/statePayload/tick payload 均不含**。**digest.task** 含 goalGist（设计允许给 gate/T），digest 其余字段无工具名/路径/参数/正文。
- **SSE 面**：work/state 与 work/progress（以及 work/end）payload 均不含 goalGist/工具名/参数/结果/assistant 正文；真实接线整个 SSE 正文 0 命中机密（§4.3）；`/turn/state` 响应（单/全/未知）同样 0 命中。**结论：goalGist 只进 frame/digest，未进 SSE 语音面**（符合设计边界）。
- **work/end 保留**：completed/aborted/interrupted/error 均发并保持 `{turn,reason}`；`turn/end` 后同时发 work/state idle/aborted。旧 M0-2 的 work/state idle `reason` 字段已移除；既有测试与客户端无依赖（§3 最后一行）。
- **投影失败隔离**：`projectProgress`/钩子各自 try-catch；既有测试 mock `onEvent` 抛错仍缓存 assistant/message、不 reject；新钩子失败不影响流式朗读/工作状态记账。

## 7. 问题清单

### B-1（blocker）工具运行期被 `assistant/assistant-stream` 任意帧/事件覆盖成 `streaming`

- **位置**：`src/turn/progress.js:366-378`（assistant 分支无条件 `st.phase='streaming'; st.tool=null`）；`src/index.js:723-738`（`agent/assistant-stream` 对 `start`/`chunk` 一律 `projectProgress(stSid,{type:'assistant/stream'})`，不看 `frame.chunk.type`，不看当前 phase/是否工具运行中）。
- **证据**：probe-wire 5/5 场景（真实钩子 frame chunk `tool-call-delta`、chunk `text-delta`、frame `start`、session/event `assistant/stream`、`assistant/message` 在 tool/call 之后）都从 before `{phase:'tool',turn:N,step:1,category:'fs-read'}` 变为 after `{phase:'streaming',turn:N,step:1}`，label 从「看文件… · 第 1 步 · 0s」变「她在说」；纯投影器 5 个 alias 同样复现。既有 16 例全绿（测试盲区见 §4.4）。
- **违反**：S-21「工具期显示『跑命令… 第 N 步』，无工具名/参数/结果」、设计 §4.3 状态机（`streaming ├─ tool-call-delta ─▶ tool（cutSpeech）`；只有 `tool/result` 离 tool）；也会让 L2 打断判据（`workStateFor` 的 `toolRunning`/`streaming` 也受钩子 `cur.streaming` 影响）在真实交叠时误判为可 L2 的 streaming。
- **建议修复**：
  1. 不要用丢失类型的合成 `{type:'assistant/stream'}` 驱动 phase；把 `frame.type` 与 `frame.chunk.type` 透传给投影器（或在钩子出口按类型映射）：`text-delta`→streaming（仅当当前非 tool）；`tool-call-delta`→tool（按 §4.3，且不在工具已运行时降级）；`frame.type==='start'` 仅在 `tool/result` 之后进入 streaming；`frame.type==='end'` 不改相。
  2. 投影器层加优先级保护：`phase==='tool'` 时 `assistant/*`/`assistant-stream` 事件不得覆盖 phase/tool（至少直到 `tool/result`、`turn/end`、新 `step/start`）；`assistant/message` 同理。`tool/call` 仍在 ≤100ms 同步置 tool。
  3. 增加回归：tool/call 后注入 tool-call-delta/text-delta/start/assistant-stream/assistant/message，断言 work/state 仍 tool、label 仍类别+步数、不重复推；tool/result 后新 attempt start 才转 streaming；可加变异负控（去掉 tool 期保护必红）。

### H-1（high）发布产物 `lib/` 未重建：`package.json` 指向的入口不含 M2-3（也不含 M2-1 vis）

- **位置/证据**：`package.json:6` `main: lib/index.js`，`exports['.']: ./lib/index.js`；`lib/turn/` 仅有 `admission.js, gate.js, say.js`，缺 `lib/turn/progress.js` 与 `lib/turn/vis.js`；`lib/index.js` sha=`c1de814799b6b88022225214134f1e82cce097864a92c675ccd2838ad821756b`，与 `docs/review/m1-4-integration.md` 记录的 M1-4 `src/index.js` sha 相同，停留旧 M0-2 实现（旧 work/state 还带 `reason`，无 `progressProjector`、无 `/turn/state`、无 progressTimer）；`src/index.js` 时间 16:29 比 `lib/index.js` 15:09 新。全部测试导入 `src/index.js`，因此不暴露此漂移。
- **影响**：按 DSH 插件正常加载（`package.json` main/exports）时 M2-3 进度投影与 `/turn/state` 全部不存在，M2-1 `vis.js` 也不存在；验收若不重建打包会全假绿。
- **建议**：交付前执行 `node build.mjs`（或在 M2 集成分支统一构建）并核对 `src/` 与 `lib/` 逐文件 sha 相等（至少 `lib/index.js`、`lib/turn/progress.js`、`lib/turn/vis.js`），在验收/CI 加构建一致性检查；本审查不替作者改 `lib/`。

### M-1（medium）`sessions()` 无 TTL/容量上限，结束会话永久保留；`/turn/state` 与每秒 tick 随历史会话数线性增长

- **位置**：`progress.js:183-187, 532-543`（states Map 只在 reset 删；`sessions()` 明确含已结束）；`index.js:2516`（无 session 时遍历全部 sessions 返回 states）、`:3341`（tick 每秒遍历全部）；全文无 `progressProjector.reset` 调用、无会话关闭/TTL 钩子。
- **证据**：纯探针 60 个已结束会话，模拟 10 小时后仍 60；真接线 45 个已结束会话 → sessions 45、/turn/state states 45、响应 4261B；手动 reset 才降到 44/59。
- **影响**：长驻宿主进程中每个会话（含 goalGist 80 字、若干时间戳）永不释放；`GET /turn/state`（无 session）响应与 tick 循环 O(N) 增长，多会话/长期运行存在内存与响应体膨胀，且无 session 列表会暴露历史 session id（与 L-5 叠加）。
- **建议**：turn/end 后保留短 TTL（如 5–10 分钟，供轮询/UI 收尾）再淘汰，或 LRU 上限（如 200 会话）；在 tick 中顺带清理过期 idle/aborted；`/turn/state` 无 session 时只返回活跃+近期结束会话或支持 `limit/activeOnly`；补证据测试（超过 TTL 后 sessions()/states 不再增长）。设计未规定 TTL，属工程风险，不单独阻断。

### M-2（medium）`userTextOf` 插件注入过滤漏掉 `data.message.source.kind` 嵌套 shape，goalGist 可被插件 volatile 文本覆盖

- **位置**：`progress.js:154-175`（`:158` 只检查 `data.source.kind`，`:160` 才取 `msg = data.message || data`，未检查 `msg.source.kind`）。
- **证据**：纯探针 `goalGist:ignore-nested-plugin-source` 失败：先发 `{data:{turn:1,message:{role:'user',content:[{type:'text',text:'真正用户任务'}]}}}`，再发 `{data:{turn:1,message:{role:'user',source:{kind:'plugin:dsh-lysmor-companion/volatile'},content:[{type:'text',text:'VOLATILE-INJECTED-STATE-SHOULD-NOT-BE-GOAL'}]}}}` → goalGist 从 `真正用户任务` 变 `VOLATILE-...`。既有测试（progress.test.mjs:341-344）只测了顶层 `data.source.kind`，所以未发现。
- **影响**：真实 host 的 `user/message` 常把 `source` 放在 `message` 里（见 tests/turn-vis 等 fixture）；插件自己经 pre-step 注入的 volatile 状态若以 user/message 事件出现，会被当作用户目标写进 frame.goalGist 和 digest.task（80 字内部状态文本进入给 T/闸门的 digest）；不泄漏到 SSE（已实测），但违反「goalGist = 本轮 user 消息前 80 字」与代码注释「去 plugin 注入」。
- **建议**：同时检查 `data.source` 与 `msg.source`（`(data.source || msg.source || {}).kind`），`source.kind` 以 `plugin:` 开头（或 role 非 user）则拒绝；补嵌套 shape 单测。

### M-3（medium，已知 deferred 但需登记）`digestFor` 未替换，`progressProjector.digest` 未接线；旧实现仍从 assistant 正文取 `last`

- **位置**：`index.js:3057-3100` 定义 `digestFor`（注释自认「M2 progress.js 落地后由它替换」），`:3101-3107` 传给 `sayService`；全文无 `progressProjector.digest(` 调用（仅 `__lysmorTest` 暴露）。旧 `digestFor` 用 `ownEvents()` 读 `assistant/message` 正文 `t.slice(0,200)` 作 `last`，读 `user/message` 原文 80 字作 `task`。
- **影响**：设计 §5.5-5「T 与闸门用同一份 digest」与 §3.5「digest 不允许模型自述」未达成；T/闸门当前仍可能拿到 assistant 自述的 200 字「last」与 tool name fallback（`sayDigests.last` 在 index.js:780 写入工具名）；且线上面 已有两类 digest 口径不一致。M2-3 投影器本身的 digest（四字段、≤200、无工具名）已合格，只差接线。
- **建议**：M2 后续把 `sayService` 的 `digestFor` 切到 `progressProjector.digest`（或由 projector 提供适配字段，`last` 不再取模型正文）；切换前在评审/发布说明标 deferred，避免 T 上线使用旧口径。

### L-1（low）WorkFrame 与设计的类型漂移：`tool.name` 缺失、TurnFrame/StepFrame/ToolFrame 未实现

`progress.js:413-433` 的 `tool` 仅 `{category,startedAt}`（测试 `:118` 与 `:684` 显式断言无 name），设计 §3.2 写的是 `{name,category,startedAt}`；这是隐私收紧（S-21 无工具名）的可取选择，但需在类型文档/设计同步，避免下游按 name 消费落空。另 §3.2 的 `ToolFrame`（callId/name/ok/background）、`TurnFrame`、`StepFrame` 未在进度投影中实现（当前只用 WorkFrame/ProgressSnapshot/GateDigest）。建议明确「进度投影不产出 ToolFrame，完整帧留待 M2 后续」并在设计标注。

### L-2（low）`finalizing` 阶段在真实接线中无事件源

`progress.js:380-389` 支持 `turn/finalizing`/`assistant/finalizing`/`finalizing` 三种合成名；`index.js` 的 session/event 透传、assistant-stream 钩子均不会发这些类型；除非宿主真实发出其中某个名字，否则真实接线里 `labelFor` 的「她在整理…」不可达（只单测直接调用）。建议核对 DSH 宿主事件表（`turn/finalizing` 是否真实存在/在何时发），若不存在应映射现有事件（如 stream/end 后到 final 写入前）或标注暂不可用。

### L-3（low）启发式归类边界与无 step 文案细节

`categorizeTool` 为 token 前缀/后缀启发式：`todo_write`、`task_create` → `fs-write`（实际不是写文件），`read_url` → `fs-read`（实际可能网络读），`run_tests` → `shell` 合理但 `run_*` 也可能误；当前指定 12 名字与归一全对，属已知近似，建议内置 DSH 工具名到类别的显式映射表/可配置覆盖。另 `labelFor({phase:'tool'})` 无 step 时显示「第 0 步」（`progress.js:101-103`），若 tool/call 先于 step/start 或宿主省略 step 会显示第 0 步；建议缺省时省略「第 N 步」段。

### L-4（low）tick 节流与 1s 定时器边界抖动（理论）

`tick` 判据 `(t - st.lastTickAt) < 1000` 与 `setInterval(...,1000)` 同用 `Date.now()`；若 Node 定时器提前 <1ms 触发（或事件循环对齐导致差 999ms），当轮返回 null 会把发布间隔推到约 2s（漏一拍）。本次真实探针观测 1010ms、2020/2021ms 未触发；既有测试用注入 now 精确 999/1000 不会发现。建议给定时器触发留小容差（如 ≥950ms）或改用 `elapsedMs` 单调基准记录上次发布 elapsed，保持测试仍以 ≥1000ms 节流口径断言。

### L-5（low）`/turn/state` 无鉴权 + `?session=` 空值语义 + 历史会话列表暴露

设计 §3.6 路由表 auth 列写「无（集中）」，实现未加额外 token；路由返回 session id/phase/turn/step/category/label/elapsedMs/silentMs（无参数/结果/正文/goal），按设计属可接受，但若 webServer 可被非本机访问则历史 session id 与节奏可被枚举；建议确认宿主 `webServer` 仅回环/集中鉴权行为，必要时给无 session 列表加 activeOnly/上限或本地 token。`?session=` 空串当前走「全部 states」分支（route `if (sid)`），与未知 session 的 idle 默认不同；可考虑空串按未知处理或 400，并在文档写明。

### L-6（low/info）旧 work/state `reason` 字段移除、nudge 与客户端消费均属后续/可接受项

- 旧 M0-2 `work/state` idle 带 `reason`，新实现移除；仓内无测试/客户端依赖，`work/end {turn,reason}` 保留。对仓外自定义订阅者属行为变更，需在 CHANGELOG/迁移说明中提示改读 work/end（设计 §3.7 已按此收敛，非缺陷）。
- `progress.nudgeEnabled` 与 20s 预录提示、1 次/30s 冷却未实现；默认关闭，标记 deferred，后续 M2 补（不要误在 UI 宣称已有）。
- 客户端呼叫条消费（work/state + work/progress 合并播放态、speaking 优先、不覆盖 callPhase、SSE 断线 3s 轮询 `/turn/state`）未在 `src/client.js`/`lib/client.js` 实现（grep 零引用）；属 M2 后续，本审查服务端已备好 SSE/HTTP 兜底数据面。

### L-7（low/建议）`onEvent.stateChanged` 与 `statePayload.lastStateKey` 双游标 API 隐患

`onEvent` 用 `lastSeenKey` 返回 `stateChanged`，`statePayload` 用 `lastStateKey` 判断是否消费；当前 `projectProgress` 每次 `stateChanged` 同步紧接调用 `statePayload`，两者一致（实测重复事件 stateChanged=false、statePayload=null；首次消费后 null）。若未来有其他消费者先连续调 `onEvent` 不消费、或测试直接调用，可能 `stateChanged=true` 后中间状态被覆盖而漏发；建议统一为一个游标或在注释锁定「必须同步消费」契约。

## 8. 未覆盖与后续建议

- **未做真实 DSH 宿主事件轨迹重放**：本审查的真实性到 harness 的 `ctx.emit('agent/assistant-stream'/'session/event')` 与真 `apply(src/index.js)` 为止，未用真实会话日志验证 `tool-call-delta`/`tool/call` 的宿主实际先后顺序与多工具并行时序；B-1 是由「真实钩子/帧」注入复现（任务明确要求），建议修复后用真实轨迹重放再验。
- **未覆盖**：SSE 断线后客户端 3s 轮询与不重复播（客户端未实现）、播放中 speaking 优先级合并、20s nudge/30s 冷却、T/闸门消费 `progressProjector.digest`、跨会话/大量会话下 tick 的长期内存曲线、真实 WebServer 鉴权/绑定面、`/turn/state` 并发请求与慢客户端。
- **建议验收顺序**：① 修 B-1 并补 tool 期 stream 回归 + 变异负控；② `node build.mjs` 更新 `lib/` 并核对 `src/lib` 全文件 sha 一致（H-1）；③ 修 M-2 嵌套 source 过滤并补单测；④ 视排期补 M-1 TTL/LRU 与 M-3 digest 接线；L-1..L-7 可随文档/后续卡清理。修完 B-1/H-1 后重跑本报告 §2 两命令 + 本目录 `probe-pure.mjs`/`probe-wire.mjs` 应无失败（probe-wire 的 5 条 priority 断言与 probe-pure 的 1 条嵌套 source 断言转绿）。

---

**证据文件**（均在未跟踪 `.out/rev-m2-3/`，不入库）：`probe-pure.mjs`、`probe-pure.json`、`probe-wire.mjs`、`probe-wire.json`、`mutate.mjs`、`mutation-results.json`、`mutation-*.tap.txt`。**本报告**：`docs/review/m2-3-progress.md`。
