# M6-2 真实 DSH 会话日志回放验证报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 验证对象：`src/turn/vis.js`、`src/turn/progress.js`、`src/speech/splitter.js`（以及它们在真实日志上的整体表现）。本报告只写本文件；未修改 `src/`、`tests/` 或其他 `docs/`；临时脚本与中间数据在 `.out/m6-2/`（已被忽略，未提交）；原始会话日志只读未改。

## 0. 摘要结论

1. **日志形状与 vis/progress 的基本字段假设对齐**：每行一个 JSON 事件；除首个 `type:'session'` 头外，所有事件都有 `seq`（严格 +1）与 `time`（毫秒 epoch，非降）；turn 号真实存在于 `data.turn`（752/752 个 `turn/start` 有）；`tool/call` 的 `name`/`callId` 在 `data.name`/`data.callId`；`tool/result` 的 callId 只在 `data.message.toolCallId`（与 `data.message.source.callId`）。vis 与 progress 对这些字段的读取都与真实日志兼容。
2. **vis 在 342 个会话 / 752 个真实 turn 上总体工作正常**：final 非空 596 轮（79.3%），final=null 156 轮；**121 轮**有 assistant 文本但被工具屏障挡住（`before-tool-result` 119 + `before-tool-call` 2）——旧「取最后一条 assistant」逻辑会念，vis 正确判为不朗读（S-05/R-06 在真实数据上成立）。未发现「判出 final 但其实是 steer 前的旧旁白」样例（final 后仍有 user 消息的轮 0 个）。
3. **但 vis 对真实异常轮没有护栏**：7 个 `turn/end:max-tokens` 轮被 LLM 失控输出到 31.7 万–51.0 万字符，vis 仍判 `final`（占全部 final 字符的 **57.5%**、splitter 全部 pieces 的 **62.0%**，单片最多 11,871 句）；另有 16 个 final 含 DSML 工具调用残片。若接入 TTS，会把这些垃圾按 final 朗读。
4. **splitter 与真实 final 的形态严重错配**：真实 final 是长 Markdown 报告（596 个 final，字符数 p50=1,578、p90=6,775、max=510,105；409 个列表密集、277 个表格、76 个含代码围栏、471 个含行内代码、77 个含 URL）。`splitForSpeech(final=true)` 下 **589/596（98.8%）degraded**；91.6% 的 final 至少含一片硬切（48/60 字符，共 29,629 片），96% 的 final 含逗号降级切（15,239 片）；即使排除失控轮，中位每轮仍被切成 33 片。
5. **progress 在真实日志上被 PTC 派发器改写**：`tool/call` 的 83.6% 是 `run_code`（21,055/25,196），`categorizeTool('run_code')` 得 `shell`，于是 **85.7%** 的工具期只显示「跑命令…」；真实的事务性工具调用藏在 `tool/ptc-dispatch-start`/`tool/ptc-dispatch`（25,251 条、88 个工具名：`ops_bash` 11,686、`pwsh` 2,386、`read` 1,660、`web_fetch` 1,527、`write` 1,404、`edit` 1,192、`apply_patch` 519…），progress 完全不识别；14,559 条 `job/registered`（bash/pwsh）也被忽略。S-21 的「看文件… 第 N 步 / 跑命令… 第 N 步」在真实 PTC 会话里几乎永远只说「跑命令」。
6. **【blocker】progress 的会话复活/僵尸问题**：真实日志中每个 turn 结束约 15ms 后常紧接一条 `user/message`（`source.kind='dsh-context-compression'`，内容是「CCI turn 尾卡…」；另有 `dsh-rewind`），progress 的 `user/message` 分支把已 `idle`/`endedAt!=null` 的状态重置为 `thinking`。回放结束 140 个被跟踪会话中 138 个在 `turn/end` 之后仍非 idle（139 thinking + 1 tool），最久 elapsed 达 185,333 秒；1s 定时器调 `tick()` 在「最后事件 +1s」对 **140/140** 个会话返回 `work/progress`（137 个是已结束会话的僵尸 thinking），且这些状态 `endedAt=null`，TTL 永远不淘汰、`maxSessions` 也清不掉。
7. **goalGist 被注入上下文污染**：真实 `user/message` 中只有 308/4,576（6.7%）`source.kind='user'`；`userTextOf()` 只过滤 `plugin:` 前缀（506 条），其余 3,000+ 条注入上下文（`time-context`、`runtime-context`、`agent-instructions`、`agent-message`、`subagent-settled`、`dsh-context-compression`…）都以 `role:'user'` 放行。749 个 turn/end 里 734 个有 goalGist，**只有 106 个（14.4%）来自真正的 `user` 消息**，其余 85.6% 是系统注入文本（如 `Time sampled…`、`Agent lead sent a message:…`）。T/闸门用的 `digest.task` 因此在多数轮里不是用户请求。
8. **数据泄漏检查通过**：304,802 个不同的 projector 输出串中，94 个真实工具名在非 `digest.task` 字段命中 **0** 次；400 个参数片段命中 0 次；输出字段只含白名单键。`digest.task` 内出现的 23 次工具名/1 次 `arguments` 字样都只是用户/注入文本恰好包含这些词（goalGist 本身）。
9. **真实日志里没有顶层流式帧 / reasoning-* 事件**：`assistant-stream`、`assistant/stream/*`、`tool-call-delta`、`reasoning-*`、`turn/finalizing` 在 45 种顶层事件中一个都没有；assistant 的流式回放记录嵌在 `assistant/message.data.stream`（数组，entry 类型 `chunk`/`reasoning-chunks`/`tool-call-chunks`/`text-chunks`）。因此 progress 的流式分支与「工具期 assistant-text/tool-call-delta 交叠保持 tool」在真实日志中未被触发（工具期 0 条 assistant/message、0 条 step/start、0 条 user/message）；该保证只能靠单测。
10. **基线测试全绿**：`node --test tests/turn-vis.test.mjs tests/splitter.test.mjs tests/progress.test.mjs` → 24+35+24 = **83 tests / 83 pass / 0 fail**。

## 1. 数据来源与样本量

- 日志根目录：`C:/Users/Administrator/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--/`（每个会话子目录一个 `session.v4.jsonl.zstd`；多帧 zstd 拼接，逐帧按魔数解压；读取复用 `tests/replay/sessions.mjs` 的 `decodeSessionFile`）。
- 样本：**该工作区全部 342 个会话**（不是仅最近 25 个）。同时做过最近 25 个会话的初步 survey（25 会话、27,109 事件、52 个 turn），分布与全体一致。
- 大小：342 个文件合计 **316.0 MB**（压缩），86,659 个 zstd 帧，解压后 0 条 badLines、0 个解码错误。
- 时间范围：事件 `time` 最小 `2026-12-12T02:10:26.048Z`，最大 `2026-12-17T16:22:52.245Z`（跨度 134.2 小时，即北京时间 12-12 10:10 至 12-18 00:22 左右）。
- 会话来源：header 中 `origin:'subagent'` 330 个，主会话 12 个；`agentPreset:'ptc'` 普遍存在（子代理会话头部可见）。
- 事件总数：首次全量 census 为 **218,973** 条（含 342 条 header），分析过程因活动会话仍在追加增长到 219,687 条。**报告所有计数都是某次回放运行时的快照**；当前任务/兄弟子代理的日志在分析期间持续写入，复跑会有几十条量级的差异，不影响比例结论。
- Node v22.23.4；所有临时脚本在 `.out/m6-2/`（见 §9）；原始日志未修改。

## 2. 真实事件形状与模块假设核对

### 2.1 行格式与定序

- 文件是 zstd 多帧拼接，解压后每行一个 JSON 值，每行一个事件；第一行是会话 header（`type:'session'`）。
- header 形状：`{type:'session', version:4, id:'<session-id>', createdAt:<ms>, cwd:'...', parentSession?:'...', isSeeded:false, origin?:'subagent', delegationDepth?:1, agentPreset?:'ptc'}`；**没有 `seq`/`time`/`data`**。header.id 与目录名 342/342 一致。
- 非 header 事件：`{type: string, seq: number, time: number(ms epoch), data: object}`；可选 `surfaceOp`（如 system/message）。
- 定序实测（218,653 条非 header 事件）：`seq` 全部存在、严格递增且每次 +1（0 缺口、0 逆序）；`time` 全部存在、0 次倒退；同一毫秒 6,615 次（需 seq 作第二排序键）。
- vis 的 `orderEvents` 对「完整事件数组（含 header）」会因 header 缺 `time`/`seq` 而放弃排序、按传入顺序处理；真实文件顺序就是严格 seq 顺序，所以结果正确（仅是健壮性边角，见 L-1）。

### 2.2 顶层事件类型统计（top 30 + 总数）

全量 census（342 会话；当时总计 218,973 条事件、45 种顶层类型）：

```
25203  tool/ptc-dispatch-start
25200  tool/ptc-dispatch
25172  tool/call
25170  tool/result
24359  step/start
24356  step/end
24333  assistant/message
14549  job/registered
14534  job/settled
 4576  user/message
 2733  agent/inbox/spliced
 1114  system/message
 1112  request/header
  752  turn/start
  749  turn/end
  467  sandbox/mode
  467  approval/policy
  351  request/context
  345  permission/preset
  342  session
  261  subagent/catalog
  257  compaction/prune
  251  workspace/changes
  237  todo/write
  219  plugin:translator/request
  219  plugin:translator/result
  208  subagent/descriptor
  202  model/selection
  153  assistant/attempt
  131  compaction/start
  --- 其余 15 种：compaction/end 131, llm/retry 130, llm/retry-started 130, session/title 100,
      session/title-llm-request 90, compaction/summary 90, developer/message 80, session/end-seed 77,
      command/run 35, command/done 35, goal/change 31, deliverables/presented 13, agent-preset/selected 4,
      working-directory/change 3, team/mode 2
```

**注意缺失的类型**（设计/模块注释里提到的）：`assistant-stream`、`assistant/stream`、`assistant/stream/start|chunk|end`、`tool-call-delta`（或任何 `*delta*`）、`reasoning-*`（`reasoning/start|delta|end`）、`turn/finalizing`/`assistant/finalizing`/`finalizing`——全部 0 条。

### 2.3 关键事件形状表

（以下用单引号表示 JSON 键值以便排版；真实日志是标准双引号 JSON。）

| 事件 | 真实形状（实测字段） | 说明 |
|---|---|---|
| `turn/start` | `{type:'turn/start', seq:6, time:1797523795975, data:{turn:1}}` | 752/752 有 `data.turn`；无顶层 `turn` 字段 |
| `turn/end` | `{type:'turn/end', seq:986, time:…, data:{turn:1, reason:{kind:'completed'}}}` | `reason.kind` 分布：completed 691、error 22、blocked 15、aborted 11、max-tokens 7、interrupted 3；aborted 可带 `reason.reason.kind`（如 user 9 条），error 可带 `reason.error.{message,code,status}` |
| `step/start` / `step/end` | `data:{turn:1, step:1}` | 每步 1 对；step 是 turn 内步号（观测到 1…270） |
| `tool/call` | `{type:'tool/call', seq:18, time:…, data:{turn:1, step:1, callId:'call_00_…', name:'run_code', arguments:'{…}'}}` | 25,172 条全部有 `data.name`/`data.callId`/`data.arguments`（字符串或对象形态） |
| `tool/result` | `{type:'tool/result', seq:23, time:…, data:{turn:1, step:1, message:{role:'tool', toolCallId:'call_00_…', source:{kind:'tool', callId:'call_00_…'}, content:[{type:'text', text:'…'}], isError:false, id:'…'}}}` | callId **只在** `data.message.toolCallId` 与 `data.message.source.callId`（25,172/25,172），没有 `data.callId`；部分带 `data.meta`（1,868）或 `data.error`（1,448） |
| `assistant/message` | `{type:'assistant/message', seq:17, time:…, data:{turn:1, step:1, message:{role:'assistant', id:'…', content:[{type:'reasoning',text:'…'},{type:'tool-call',id,name,arguments}], source:{kind:'model',provider:'…',model:'…',replayState:{…}}}, usage:{…}, stream:[…]}}` | content 块类型：`tool-call` 25,174、`reasoning` 16,858、`text` 7,703；24,333 条 assistant/message 中 7,696 条含 text 块、16,639 条不含（其中 12,625 条=reasoning+tool-call，7,089 条=text+tool-call，其余为只有 reasoning/tool-call 等）；7 条含多个 text 块 |
| `user/message` | `{type:'user/message', seq:10, time:…, data:{id:'…', role:'user', content:[{type:'text', text:'…'}], source:{kind:'…', …}}}` | **没有 `data.turn`/`data.step`**；source.kind 见 §2.5；content 块仅 text(5,672) 与 image(65) |
| `tool/ptc-dispatch-start` | `{type:'tool/ptc-dispatch-start', seq:19, time:…, data:{rootCallId:'call_00_…', parentCallId:'call_00_…', subCallId:'call_00_…:ptc:1', name:'pwsh', arguments:{…}}}` | PTC 代码模式内层真实工具调用的开始（25,203 条）；无 turn/step 字段 |
| `tool/ptc-dispatch` | `{… data:{rootCallId, parentCallId, subCallId, name, arguments, isError:false, content:[{type:'text',text}], meta?, error?}}` | 内层调用结束+结果（25,200 条） |
| `job/registered` | `data:{jobId:'pwsh-…', owner:'<sid>', kind:'pwsh' 或 'bash', label:'<命令文本>', startedAt:…, toolCall:{callId:'…:ptc:1', rootCallId:'…'}}` | 14,549 条；kind：bash 12,173 / pwsh 2,386；带 label（命令原文）与工具 callId |
| `job/settled` | 同 registered + `finishedAt,status,cause,detail,producerReported` | 14,534 条 |
| `system/message`、`agent/inbox/spliced`、`assistant/attempt`、`request/header` 等 | 存在但不参与朗读/进度核心；`assistant/attempt` 带 `turn/step/stream`（151 条） | 见 §2.2 计数 |

`assistant/message.data.stream` 形状（30 个最近会话抽样：3,166/3,166 条 assistant/message 都带数组）：entry 类型计数 `chunk` 19,274（chunk.type: block-start/block-end/usage/finish）、`tool-call-chunks` 3,113、`reasoning-chunks` 2,810、`text-chunks` 551；例：`{type:'chunk', time, chunk:{type:'block-start', index:0, blockType:'reasoning'}}`、`{type:'reasoning-chunks', time0, index, dt, texts}`。**它不是顶层事件，也不在 progress.js 的读取路径里**（progress 只看顶层 `event.chunk`/`data.chunk`/`chunkType`/`blockType`/`frameType` 或 `assistant-stream` 类型名）。

### 2.4 与 vis.js / progress.js 假设逐项核对

| 核对项 | 真实日志 | vis.js | progress.js | 判定 |
|---|---|---|---|---|
| turn 归属 | `data.turn` 存在于 turn/step/tool/assistant；user/message 无；无顶层 turn | `readEventTurn` 优先 `data.turn`，其次 event.turn，缺失用 turn/start..turn/end 区间 | turn/start、tool/call、tool/result、turn/end 读 `data.turn`；user/message 不读 turn | **兼容**。752 轮 `data.turn` 0 缺失；显式 turn 与区间归属 0 冲突；无重复/乱序 turn 号。`assignTurns` 兜底在真实日志中未被需要 |
| 工具名 | `tool/call.data.name`；内层真实名在 `tool/ptc-dispatch-start.data.name`；`job/registered.data.kind` | `toolNameOf` 只读 `data.name/toolName/call.name`，只用于 `.tools[]` 记录，不参与 final 判据 | `toolNameOf` 只读 `tool/call.data.name` 后 `categorizeTool` | vis **兼容**；progress 只拿到 `run_code`（占 83.6%）或直接工具名，**漏掉全部 PTC 内层真实工具名**（见 H-2） |
| callId | call：`data.callId`；result：`data.message.toolCallId` + `data.message.source.callId` | `toolCallIdOf` 兼容三处及 message.callId | progress 不按 callId 配对（只维护单工具状态） | vis 兼容；progress 不配对没问题，但连续多调用会覆盖状态（M-2） |
| assistant 正文 | `data.message.content` 块的 `type==='text'` 才是正文；reasoning 是独立 `reasoning` 块；7,696 条有 text、16,639 条没有 | `contentTextOf` 只取 text 块，忽略 reasoning/tool-call 块 | progress 不读 assistant 正文（只把 assistant/message 当信号） | **正确匹配**；reasoning 不会误入 final/commentary（实测 0 泄漏） |
| reasoning-* | 无顶层 reasoning-* 事件；reasoning 在 assistant/message 的 content 块与 `data.stream` 的 `reasoning-chunks` | 忽略非 assistant/message 类型（无所谓） | 也不处理 reasoning-* 类型；无影响 | 兼容（类型不存在） |
| 流式帧 | 无顶层 `assistant-stream`/`assistant/stream*`/`tool-call-delta`；stream 记录嵌在 `assistant/message.data.stream` | 不处理流式 | `isAssistantStreamType()` 列了 `assistant/stream` 等 5 种类型，`streamMetaOf` 读 `event.chunk`/`data.chunk`/`chunkType`/`blockType`/`frameType`；真实日志 0 命中；`data.stream` 是数组不是 chunk 对象 | **不匹配/未验证**：progress 的流式分支在日志回放中从不触发（M-3）。真实流式可能来自宿主另一钩子 `agent/assistant-stream`，日志无法证明 |
| `turn/finalizing` 等 | 0 条 | — | 有 `finalizing` 分支（`turn/finalizing`/`assistant/finalizing`/`finalizing`） | 真实日志从不进入 finalizing；阶段只有 thinking/tool/streaming/idle/aborted |
| tool/result 形状 | `data.message.toolCallId` 等（见上）；带 `data.error`/`meta` 变体 | 只读 type/order，不读内容/结果 | 不读结果正文；只认类型 | 兼容；结果里的 `data.job` 等不会影响 |
| user/message source | `data.source.kind` 顶层；role 恒为 'user'（注入消息也是）；插件注入既有 `plugin:*` 也有大量非 plugin 的宿主注入（`time-context` 等） | 忽略所有 user/message（不读正文） | `userTextOf` 检查 `data.source`/`message.source` 的 `plugin:` 前缀、role、去 system-reminder 后截 80 字 | **不匹配**：仅过滤 `plugin:` 拦不住真实注入上下文（H-3 / goalGist 污染）；对 vis 无影响 |
| tool/ptc-dispatch-*、job/* | 50,403 + 29,083 条（两者合计排名第一、第二、第八、第九），属于真实工作主路径 | 未知类型整类忽略（无影响；vis 只看 tool/call/tool/result/assistant/message） | 未知事件忽略（不改状态） | **progress 漏掉 PTC 内层工具名/类别（H-2）**；vis 无需关心（final 判据只看外层 tool/call/result 的先后，PTC 事件不改变 turn 内先后语义） |
| 事件定序/字段 | 全量一致；`seq` 全有；`time` 同毫秒 6,615 次 | 有 time 时按 time→seq→原序排序 | 按宿主传入顺序消费（日志文件顺序=seq 序） | 兼容 |
| session header | 无 seq/time；第 0 行 | 完整数组传入时 `allTime`/`allSeq` 为 false → 不排序 | 不读 session 事件或忽略 | 仅健壮性边角（L-1） |

### 2.5 其他形状统计（供核对）

- `user/message` 的 `source.kind`（全量 4,576 条）：`time-context` 1,016、`runtime-context` 739、`plugin:@michengai/dsh-pua/runtime` 368、`agent-instructions` 360、`agent-message` 326、`user` 308、`dsh-context-compression` 257、`subagent-settled` 247、`skill-catalog` 239、`plugin:dsh-lysmor-companion/volatile` 136、`agent-teams` 134、`yugoo-design` 124、`ptc-mode` 96、`compact-checkpoint` 90、`tool-jobs` 42、`goal` 31、`dsh-ops:batching-guidance` 27、`model-selection` 9、`tool-goal` 8、`repeat-tool-reminder` 6、`agent-teams-command` 3、`working-directory` 3、`dsh-rewind` 2、`plugin:progress-goal-goal` 2、`skill-invocation` 2，其余各 1。
- 以 `plugin:` 开头的 kind 共 368+136+2=506 条；即 progress 的 `userTextOf` 只挡掉这 506 条中的一部分（空文本/role 非 user 不设 gist），其余约 4,000 条宿主注入（role='user'）全部有机会写入 goalGist。
- `user/message` 位置：turn 区间内 4,317 条、首个 turn/start 之前 0 条、turn/end 之后（含轮间）259 条（257 条 `dsh-context-compression` + 2 条 `dsh-rewind` 使已结束状态复活；其余为下一轮开始前/上下文注入，详见 B-1 / progress 章节）。
- `tool/call` 真实工具名（外层，39 种）：`run_code` 21,033（首次 census）→ 回放运行时 21,055；`read` 1,454、`grep` 1,401、`ops_bash` 532、`ops_inspect_local_file` 194、`list` 136、`structured_output` 112、`ops_grep` 99、`edit` 50、`compress` 48、`ops_glob` 30、`read_image` 13、`ops_status` 10、`write` 6、`read_skill_resource` 6、`todo_write` 5、`subagent` 4、`job_kill` 4、`web_fetch` 4、`search_context` 4、`decompress` 4、`platform_search` 3、`lysmor_rational_mode` 3、`create_goal` 2、`send_message` 2、`pwsh` 2，其余各 1（`skill`、`acp_status`、`suggest_next_steps`、`job_output`、`acp_read_original_image`、`present`、`get_goal`、`update_goal`、`web_search`、`acp_cache`、`run_design_skill`、`ask_user_question`、`mcp__codegraph__codegraph_explore`）。
- PTC 内层真实工具名（`tool/ptc-dispatch-start`，88 种、25,251 条）：top 见 §5.4；包括 `ops_bash` 11,686、`pwsh` 2,386、`read` 1,660、`web_fetch` 1,527、`write` 1,404、`edit` 1,192、`grep` 904、`apply_patch` 519、`wait_agent` 447、`ops_inspect_local_file` 446、`compress` 365、`plugin_manager` 169、`job_output` 165…（完整见 §5.4）。
- `assistant/message` 中 `data.source.kind` 全为 `model`（24,335 条）；`data.usage` 与 `data.stream` 几乎每条都有（前者 24,329，后者 24,329/24,333）。

## 3. vis.js 回放

### 3.1 方法

对 342 个会话逐个，按 `turn/start.data.turn` 枚举每个 turn，以完整事件数组（含 header，与 decodeSessionFile 输出一致）调用 `classifyTurnSpeech(events, { turn: T })`，再与该 turn 的实际事件片段（turn/start..turn/end 或下一个 turn/start/文件尾）交叉核对轮次模式。

### 3.2 总量与 reason 分布

| 指标 | 数值 |
|---|---|
| 会话数 | 342（主 12 / 子代理 330） |
| 总 turn 数（turn/start） | **752** |
| 有 turn/end | 749（3 个无收尾的进行中会话：2 个子代理 + 主会话 `session-1e1d2d42…` 的 turn 21，回放在其活跃快照上执行） |
| final 非空 | **596**（79.3%） |
| final = null | **156**（20.7%） |
| commentary 非空 | 520 |
| reason=final | **596** |
| reason=before-tool-result | **119**（15.8%） |
| reason=before-tool-call | **2**（0.3%） |
| reason=no-reply | 21（2.8%） |
| reason=no-text | 14（1.9%） |
| replies（含文本 assistant/message 数） | 0:35, 1:204, 2:84, 3:40, 4:44, 5:31, 6:24, 7:28, 8:16, …, 最大 130；多数 turn 有 10–20 条中间文本 |
| 每 turn 的 tool/call 对数 | 0:63, 1:59, 2:31, …, 中位 **24**, 最大 **385**；一条 tool/call 对应一条 tool/result |

**final × turn/end 原因**：

| turn/end reason | final 非空 | final=null | 说明 |
|---|---|---|---|
| completed | 589 | 102 | 正常轮；102 个是工具后无收尾（有 commentary 或无文本） |
| max-tokens | **7** | 0 | 被截断的失控轮全被 vis 判 final（H-1） |
| error | 0 | 22 | 均不朗读（正确） |
| blocked | 0 | 15 | 均不朗读 |
| aborted | 0 | 11 | 均不朗读 |
| interrupted | 0 | 3 | 均不朗读 |
| (no turn/end，进行中) | 0 | 3 | 悬空 tool/call 仍阻断 final（正确） |

### 3.3 轮次模式分类（设计四类 + 真实主模式）

以真实事件片段分类（assistant/message 仅统计含非空 text 块的；user 消息只统计 `source.kind='user'` 且位于 turn/start..turn/end 之间的）：

| 模式 | turn 数 | 占比 | 说明 |
|---|---|---|---|
| **纯文本**（无 tool/call/result，final 非空） | **39** | 5.2% | 其中 18 个 turn 中间有 user 消息（初始请求之外）；多数是短对话 |
| **文本→工具→…→文本**（首个工具事件前已有 assistant 文本，且 final 非空） | **213** | 28.3% | 通常有 20+ 条中间文本；例如主会话 turn6 |
| **工具→…→文本（无前段文本）** | **344** | **45.7%** | **设计未列出的真实主模式**：assistant 一上来只输出 reasoning+tool-call，没有 commentary，工具循环后在轮末给 final |
| **工具→无收尾（有 commentary）** | **122** | 16.2% | 其中 119 `before-tool-result` + 2 `before-tool-call` 的旧逻辑会念（见 3.4）；另 1 个无 turn/end/其他 |
| **工具→无收尾（完全无文本）** | **10** | 1.3% | 有 assistant/message 但只有 reasoning/tool-call 块；对应 reason=no-text（14 中的 10 个） |
| **无工具无回复** | **24** | 3.2% | 多为中止/空轮：其中 reason=no-reply 21 个、no-text 4 个（尾数因 2 个 open turn 归属略有重叠） |
| *跨类别附注：文本→steer→文本* | **20**（18 个 final） | 2.7% | user 类消息出现在 assistant 已出文本之后、且之后还有 assistant 文本；另有 **42** 个 turn 是 `agent-message` 出现在文本之间（子代理收到 lead 消息）；7 个 turn user 消息出现在最后一条 assistant 文本之后（这些均 final=null，无 stale-final 误判） |

### 3.4 「旧逻辑会念但 vis 不念」：121 轮（S-05 / R-06 真实数据证据）

- `final=null` 但本轮存在含文本的 assistant/message 的轮数 = **121**（`before-tool-result` 119 + `before-tool-call` 2）。这些是工具轮中「工具前旁白/进度说明」——旧「取最后一条 assistant」逻辑会把它们当 final 念；vis 按最后工具屏障拒读。
- 典型样例：`session-1e1d2d42…` **turn 14**（`turn/end reason='error'`）：reason=`before-tool-result`，replies=17，tool/call=57（114 条工具事件），commentary 首条以「继续 M2（可见性与朗读）。我先读设计 §5.5…」开头；若旧逻辑会把这段进度旁白朗读出来。
- 其余 10 个 `tool-only-no-text` 轮 reason=`no-text`；21 个 `no-reply` 轮无任何含文本 assistant。
- 结论：S-05（工具→无收尾全程无 TTS）在真实数据上满足；vis 的「严格晚于最后一个 tool/call 和 tool/result」判据有效。

### 3.5 可疑样例核查

1. **max-tokens 失控轮被判 final（7 轮）**——`turn/end.reason.kind='max-tokens'`，但 vis 仍返回 final 且文本是模型重复退化输出：

| session（前缀） | turn | final 字符数 | 场景末尾片段（截断） |
|---|---|---|---|
| `05382a27` | 1 | 332,650 | `…Emit. --- Emit. --- Emit` |
| `3794fc72` | 1 | 380,193 | `…Stop. Emit. End. Done. Stop. End.` |
| `3a0f36cf` | 1 | 431,226 | `…010 description says 3D 房间页…` |
| `5a13b73c` | 1 | 510,105 | `…batch them. Then read flow_design` |
| `85f8f267` | 1 | 395,862 | `…Final. Now. Go. Stop. Write. Emit` |
| `8aa6c75d` | 1 | 321,762 | `…Emit. <br> Done. <br> Emit.` |
| `d81435a2` | 1 | 317,280 | `…Execute. (m06834) Execute` |

  合计 2,689,078 字符，占全部 final 字符（4,675,925）的 **57.5%**；拆出 65,014 pieces，占全部 104,848 pieces 的 **62.0%**；最大单轮 11,871 片。vis 的返回值 `reason='final'` 无 `max-tokens` 标记、无长度/重复度上限。
2. **DSML 工具调用残片被判 final**：**16** 个 final 文本含 `DSML`（如 `</｜｜DSML｜｜ invoke> </｜｜DSML｜｜ calls>`），例：`4d042f28` turn1（32 字符）尾部即为 `</｜｜DSML｜｜ invoke> </｜｜DSML｜｜ calls>`；这些是模型未解析的 tool-call 标记，vis 取 text 块后作为 final，会按普通文本朗读（sanitizer 只把 `|` 变空格，会读出 `DSML invoke calls`）。
3. **「判出 final 但实际是前段旁白」**：未发现。检查「final 之后还有 user 类消息」的轮：0 个；「user 消息在最后一条 assistant 文本之后」的 7 个 turn 全部 final=null（被后续工具阻断）。所以 steer 场景在真实数据里没有造成 stale final。
4. **弱结尾/空 final**：无 final 以 `:`/`…` 结尾（0）；最短 final 1 字符（一行）；final 长度 <120 且有 ≥3 工具对的 10 个短 final 中，5 个是上述 DSML 残片，另有「等你拍板下一步」等正常短句。
5. **进行中会话（无 turn/end）**：`b8b9d93c…` turn1 reason=`before-tool-call`（此前的 assistant 文本被悬空调用阻断）；`d74d0a7a…` turn1 reason=`no-text`（21 条 assistant 全为 reasoning/tool-call）；主会话 `session-1e1d2d42…` turn21 reason=`before-tool-result`。全部 final=null（符合「尾部悬空不朗读」设计）。
6. **turn 号缺失兜底**：752/752 `turn/start` 都有 `data.turn`；显式 `data.turn` 与 turn 区间归属 0 冲突；0 个重复/回退 turn 号；`assignTurns` 的 `iv:`/`loose` 兜底未被真实日志触发（但 user/message 等无 data.turn 的事件靠区间归属正确并入轮次）。

### 3.6 真实样例抽查（脱敏：仅短片段/长度/索引，sid 用前 8 位）

| 类型 | 来源（sid 前缀 / turn） | vis 结果 | 结构要点（真实） | 短摘录（≤30 字） |
|---|---|---|---|---|
| 纯文本 | `session-30c7708d` / turn 1 | final, 42 字符 | replies=1, tool=0, commentary=0, completed | 「唔…刚在睡…」（截断） |
| 文本→工具→文本 | `session-1e1d2d42` / turn 6 | final（1,756 字符） | replies=24（commentary 23）, tool/call=41, completed | 「方案已写完并落盘，未改代码…」 |
| 工具→无收尾 | `session-1e1d2d42` / turn 14 | final=null, reason=before-tool-result | replies=17（commentary 17）, tool/call=57, `turn/end:error`；旧逻辑会念首条 commentary | 「继续 M2（可见性与朗读）…」 |
| 文本→steer→文本 | `session-30c7708d` / turn 6 | final（1,455 字符） | replies=2, tool/call=128, 中文 user 消息 seq 3244 位于两条 assistant 文本之间；final 在 steer 后 | 「[事实] 已按你要求改完…」 |
| 工具→…→文本（无前段） | `session-1e1d2d42` / turn 1 | final（1,775 字符） | replies=40（commentary 39）, tool/call=89；首条 assistant 是工具调用前无文本的 reasoning | 「# 完成：Lysmor 外部调研与设计 v3…」 |
| max-tokens 失控 | `05382a27` / turn 1 | final（332,650 字符！） | replies=1, tool/call=4, commentary=0, `turn/end:max-tokens`；splitter 会拆出数千片 | 「Now I have integration_design.json…」 |

（主要样例的 session id 完整值可用 `session-30c7708d-4754-45c1-9d98-18280e4bbd1a`、`session-1e1d2d42-d3d3-46ff-bf62-1d68372a6c60` 在原始日志中定位；文本均为 assistant 输出的截断片段，不引用用户正文。）

## 4. splitter 回放统计

对 §3 的 596 个非空 final 调 `splitForSpeech(final.text, { final: true })`（默认参数 minFirst=8, maxFirst=60, rest=32, fallbackPunctAt=20, maxRest=48）。

### 4.1 核心统计

| 指标 | 数值 |
|---|---|
| 输入 final 数 / 总字符 | 596 / 4,675,925 |
| final 字符数分布 | p50 **1,578**；p90 **6,775**；p99 317,280；max 510,105；min 1 |
| final 长度桶 | <100：33；100–500：67；500–2,000：254；2,000–10,000：198；≥10,000：44；≥20,000：22 |
| pieces 总数 | **104,848** |
| pieces/final | p50 **33**；p90 135；p99 6,204；max **11,871**；>100 片的 final 81 个，>500 片 19 个，>1,000 片 8 个 |
| degraded=true | **589 / 596 = 98.8%** |
| thinking=true（开头未闭合 `<think>`） | **0** |
| startsWith `<think>` | 0；正文出现字面 `<think>`/`</think>` 的 final 9 个（均为文档/说明提到，不在开头，不会被 stripInlineThink 剥离） |
| pieces=0 | 0；cleaned 为空 0 |
| overhang 非空 / complete=false（final=true） | 0 / 0（final=true 时全部 complete） |
| 流式前缀稳定性抽检 | 150 个 final、17 字符步进分片重放：前缀字段不一致 **0** 次 |

### 4.2 degraded 构成与切分特征

逐片按内容归类（596 final，104,848 片）：

| 片类型 | 片数 | 覆盖 final 数 | 说明 |
|---|---|---|---|
| 硬切（trim 后长度恰为 48=maxRest 或 60=maxFirst） | **29,629** | **546 / 596（91.6%）** | 无标点被迫切在 maxRest/maxFirst；大量落在路径/英文词/数字中间 |
| 降级逗号切（以 `，` `,` `、` `：` `:` 结尾） | **15,239** | **572 / 596（96.0%）** | 首句 ≥20 字、后续句超过 rest=32 后在逗号/顿号/冒号处降级切 |
| 终止符自然切（`。！？!?；;…`、换行、句末 `.`） | 54,677 | — | 自然句末 |
| final 尾段（final=true 冲尾） | 5,303 | — | 其中 20 个 final 的尾段 >32 且非终止符，仅因尾段长度触发 degraded（tailOnly） |

注：一片可同时属于多类（例如硬切恰好落在逗号字符上）；degraded 标记按模块规则聚合，包含尾段超 rest 的贡献。

硬切样例（短片段）：

- 「… §10 剩余假设 16 条 → §11」（48 字，截断在章节号）
- 「… 调研清单索引 25 个仓库… 四份调研原文 01-per」（48 字，截断在文件名 `01-per…`）
- 「… package.json 无 engines.ds」（截断在 `engines.ds…`）
- 「… 04-host.md(18KB/5 项) 七份」、以及一条以 `… A 方案在 M2，state/persona 的 evidence/history 恒为空…` 截断在英文词中的 48 字片。

### 4.3 Markdown / fence / 列表 / 表格特征（真实 final）

| 特征 | final 数（/596） | 备注 |
|---|---|---|
| 列表密集（≥3 行 `-`/`*`/`+` 或 `1.` 开头） | **409（68.6%）** | 清理会去掉列表符，变成连续口语句 |
| 表格样（Markdown 表格行，竖线分隔） | **277（46.5%）** | 竖线符号被当噪声变空格，表格被念成无结构字段串 |
| 含三个反引号的代码围栏 | **76（12.8%）** | `sanitizeForSpeech` 整段丢弃 fenced 内容；0 个 final 清理后为空 |
| 含行内代码（成对反引号） | 471（79.0%） | 反引号剥掉保留内容 |
| 含 URL（http:// 或 https://） | 77（12.9%） | 点号切分规则下 URL 常被硬切/降级切 |
| 原始字符保留率（cleaned/orig） | p10 **0.738**、p50 **0.905**、min **0.009** | 中位删 9.5% 字符；最重的 final 仅保留 0.9%（几乎全是代码/表格） |

结论：模块的阈值/清理假设面向「短口语 reply」，而真实 DSH 的 final 是中文为主的**长 Markdown 报告**（约 7 成带列表、近半带表格/行内代码）。在 `final=true` 一次性切分下 98.8% 被标降级、按 48/60 字符硬切是常态。该行为本身符合 splitter.js 头注释的既定口径（「不保留 Markdown 换行作为切句边界」等），但与 S-03/S-04「朗读 final」的产品预期存在量级偏差（H-4）。

## 5. progress.js 回放

### 5.1 方法

- 342 个会话解码后裁剪为 projector 实际读取的字段，把全部 218,871 条带时间事件**按 time 合并排序**（同刻按 sid、seq），用 `createProgressProjector({ now: () => curT })`，每个事件前 `curT = event.time`；调用 `onEvent(sid, event)` → 若 `stateChanged` 调 `statePayload(sid)` → 每事件后调 `snapshot(sid)`；另在部分节点调 `digest`、`frame`、`tick`。`sid` 用会话目录名（= header.id，342/342 一致）。默认参数：`idleTtlMs=300000`, `maxSessions=200`。
- 说明：真实宿主在 `session/event` 钩子把 `event` 原样传给 `projectProgress(sid, event)`（index.js:457-467, 2251-2269）；本回放以日志事件作为该对象。日志没有顶层流式帧，流式钩子路径未回放。

### 5.2 tool/call → phase 'tool' 与阶段统计

| 指标 | 数值 |
|---|---|
| tool/call 总数 | **25,196** |
| tool/call 后 phase='tool' | **25,196 / 25,196 = 100%**（0 失败） |
| tool/result 总数 | 25,194 |
| 能按 callId 配对到 call 的 result | 25,118（用单槽 openTool 模拟时 76 个结果找不到 open call——全部来自连续多 tool/call 批次，见 M-2；改为按 callId 列表配对后 resultsWithoutOpen=0） |
| 在已经 phase='tool' 时又来的 tool/call | **76**（0.3%；同一 step 内连续多次调用，如两次 `subagent`、连续 `ops_glob`/`ops_inspect_local_file`） |
| phase 快照计数（每事件后 snapshot，共 218,871 次） | tool 105,389；thinking 84,629；streaming 25,308；idle 3,498；aborted 47；finalizing **0** |
| 主要 phase 迁移 | tool→thinking@tool/result 25,118；thinking→streaming@assistant/message 24,357（其中 text:no 16,782、text:yes 7,591）；streaming→tool@tool/call 23,742；thinking→tool@tool/call 1,378；streaming→idle@turn/end 598；thinking→idle@turn/end 137；idle→thinking@turn/start 519；**idle→thinking@user/message 257 + aborted→thinking@user/message 2**；streaming→thinking@step/start 11；thinking→aborted@turn/end 8；aborted→thinking@turn/start 8；streaming→aborted@turn/end 6 |

**工具运行时（inTool）里真正到达的事件类型**（工具期开始时 bucket 统计，25,118 个工具窗口）：

| 事件类型 | 次数 |
|---|---|
| tool/ptc-dispatch-start | 25,251 |
| tool/ptc-dispatch | 25,248 |
| tool/result | 25,118 |
| job/registered | 14,559 |
| job/settled | 14,481 |
| agent/inbox/spliced | 284 |
| subagent/catalog | 198 |
| todo/write | 98 |
| tool/call | 76 |
| plugin:translator/request、plugin:translator/result | 21 / 21 |
| goal/change | 19 |
| deliverables/presented | 13 |
| assistant/message、step/start、user/message、assistant-stream/stream* | **0 / 0 / 0 / 0** |

即真实日志中不存在「工具期 assistant 文本或流式 tool-call-delta 与工具交叠」；B-1 的保护分支（inTool 时忽略 assistant/*、assistant-stream、finalizing；step/start/user/message 只更新字段）在日志回放中**未被触发**，只能由单测覆盖。不过工具期大量到来的 `tool/ptc-dispatch*`、`job/*` 等未知事件被忽略、phase 保持 `tool`（这本身是对的，未发生工具期被覆盖）。

### 5.3 工具期真实工作与 label 文案

- 实际产生「跑命令…」的时段：`run_code` 的 tool/call 后直至其 tool/result，平均 **8,204ms**、最大 **600,938ms**；一个 run_code 内层平均有 1.2 个嵌套工具调用（25,251/21,055），16,966/21,055=80.6% 的 run_code 至少派发过一个 `tool/ptc-dispatch-start`。所以 label 里的「第 N 步」是外层 **step**（真实 `data.step`），工具类别由 `run_code`→shell 决定，内层实际工作只体现在时长里。
- 真实观察到的 label 抽样（labelSeen 共 26,200 个不同字符串）：
  - `看文件… · 第 2 步 · 8s`（真实出现过，fs-read）
  - `跑命令… · 第 1 步 · 17s`、`跑命令… · 第 46 步 · 379s`
  - `写文件… · 第 3 步 · 802s`、`写文件… · 第 2 步 · 234s`
  - `忙一下… · 第 3 步 · 223s`、`忙一下… · 第 1 步 · 17s`
  - `叫助手… · 第 4+ 步 · 94s`、`叫助手… · 第 1 步 · 55s`
  - `查资料… · 第 6 步 · 121s`、`查找… · 第 82 步 · 1206s`
  - `她在想… · 0s`、`她在想… · 17s`、`她在说`、`已停止`、`空闲`
  - 观察到的 tool 类别：shell、fs-read、fs-write、other、subagent、search、web（schedule 未出现）；11 个 phase/category 组合都有真实样本。
- **label 的秒数是「turn 开始以来的 elapsedMs」，不是当前工具/步骤的时长**：`frame.elapsedMs = now - st.startedAt`，`startedAt` 只在 turn/start（或 resurrect 的 user/message、首次 activeState）设置，step/start 只改 `stepStartedAt` 不改 `startedAt`。实测同一 turn 内第 46 步的工具开始于 378s 时，label 显示 `跑命令… · 第 46 步 · 379s`；step/start 后也仍从 turn 起点计时。

### 5.4 真实工具名 → categorizeTool 分类分布

#### 外层 `tool/call`（25,196 次，39 个不同名称）

| categorizeTool 类别 | 次数 | 占比 | 工具名（次数） |
|---|---|---|---|
| **shell** | **21,590** | **85.7%** | run_code 21,055、ops_bash 532、pwsh 2、run_design_skill 1 |
| fs-read | 3,140 | 12.5% | read 1,454、grep 1,401、list 136、ops_grep 99、ops_glob 30、read_image 13、read_skill_resource 6、acp_read_original_image 1 |
| other | 387 | 1.5% | ops_inspect_local_file 194、structured_output 112、compress 48、ops_status 10、job_kill 4、decompress 4、lysmor_rational_mode 3、send_message 2、skill 1、acp_status 1、suggest_next_steps 1、job_output 1、present 1、get_goal 1、update_goal 1、acp_cache 1、ask_user_question 1、mcp__codegraph__codegraph_explore 1 |
| fs-write | 63 | 0.25% | edit 50、write 6、**todo_write 5**、**create_goal 2** |
| search | 7 | 0.03% | search_context 4、platform_search 3 |
| web | 5 | 0.02% | web_fetch 4、web_search 1 |
| subagent | 4 | 0.02% | subagent 4 |
| schedule | 0 | — | — |

#### 内层真实工具（`tool/ptc-dispatch-start`，25,251 次、88 个不同名称；progress 目前完全看不到）

| categorizeTool 类别 | 次数 | 占比 | 工具名（次数，top） |
|---|---|---|---|
| **shell** | **14,242** | **56.4%** | ops_bash 11,686、pwsh 2,386、run_design_skill 142、design_command 14、lysmor_push 7、unlag_refresh 3、terminal_list 2、terminal_open 2 |
| fs-read | 3,343 | 13.2% | read 1,660、grep 904、**list_agents 272**、ops_read_files 132、design_git_read 93、read_image 84、ops_glob 75、ops_grep 65、glob 26、**job_list 26**、ops_stat 4、design_read_review_action 2 |
| fs-write | 3,184 | 12.6% | write 1,404、edit 1,192、apply_patch 519、**todo_write 62**、**create_goal 5**、ops_remove 2 |
| web | 1,617 | 6.4% | web_fetch 1,527、web_search 88、mcp__srv…get_chrome_connect_cli 2 |
| subagent | 1,011 | 4.0% | wait_agent 447、subagent 188、agent_teams_status 106、agent_teams_update_task 106、agent_teams_send_message 70、agent_teams_claim_task 52、agent_teams_create 12、agent_teams_reassign_task 11、agent_teams_delete 8、agent_teams_create_task 6、subagent_fork 2、agent_teams_amend_task 2、agent_teams_approve 1 |
| other | 1,787 | 7.1% | ops_inspect_local_file 446、compress 365、send_message 202、plugin_manager 169、job_output 165、job_kill 95、progress_update 47、get_goal 37、suggest_next_steps 33、skill 25、decompress 20、report_design_clarity 16、design_knowledge_status 15、present 12、lysmor_health 12、context_compression_retrieve 12、update_goal 10、ops_load_sdk 10、lysmor_persona 9、lysmor_capabilities 8、lysmor_rational_mode 7、lysmor_state 7、lysmor_memory 7、acp_status 7、lysmor_proactive 6、lysmor_doodles 6、lysmor_today 5、lysmor_alert 5、lysmor_send 5、context_compression_probe 4、lysmor_screen 4、lysmor_live2d 4、ask_user_question 4、load_workspace_dependencies 2、mcp_connector_status 2、deck_context 2、design_select_review_action 1、select_design_mindset 1 |
| search | 65 | 0.26% | advanced_search 20、research 18、search_context 17、domain_search 5、cache_search 2、multi_search 2、session_search 1 |
| schedule | 2 | 0.01% | schedule_list 2 |

#### 误类 / 归 other 的真实工具名与建议映射

| 真实工具名 | 当前 categorizeTool | 出现（外层 / 内层） | 问题 | 建议 |
|---|---|---|---|---|
| `run_code` | shell | 21,055 / — | 外层 PTC 派发器，包裹 read/write/web/subagent 等真实工作；全部被显示成「跑命令…」 | 不靠名字定论：结合 `tool/ptc-dispatch-start` 的 `name` 细化当前嵌套类别；未收到前可暂标 `other`（「忙一下」）或保持保守 shell 并尽快更新 |
| `ops_inspect_local_file` | other | 194 / 446 | 实际读本地文件信息 | → fs-read（加 token `inspect`/`file`/`stat`） |
| `todo_write` | fs-write（token `write`） | 5 / 62 | 是任务清单写入，不是文件写 | → other（或新增 `plan`/`task` 类；需设计确认；至少不能算「写文件」） |
| `create_goal` / `update_goal` | fs-write（`create`）/ other | 2 / 5 | goal 管理 | → other（或新类别） |
| `list_agents` | fs-read（token `list` 先命中） | 0 / 272 | 是列子代理，不是列文件 | → subagent（或 other） |
| `job_list` | fs-read（token `list`） | 0 / 26 | 列后台任务 | → other（或 subagent/新增 jobs） |
| `run_design_skill` | shell（token `run`） | 1 / 142 | 是技能执行，不是 shell | → subagent/other |
| `unlag_refresh` / `lysmor_push` | shell（compact 以 `sh` 结尾的误命中） | 0 / 3、0 / 7 | `endsWith('sh')` 把 refresh/push 当 sh | 收窄无分隔符匹配规则：`sh` 只做整 token/前缀匹配，不做 endsWith |
| `design_git_read` | fs-read（`read`） | 0 / 93 | 实际跑 git 读命令（可能是 shell） | 可接受；或 → shell（设计视口径） |
| `read_skill_resource` | fs-read | 6 / — | 读技能资源 | 可接受，或 → other |
| `structured_output` | other | 112 / — | 结构化输出控制 | 保持 other 可接受 |
| `compress` / `decompress` | other（`decompress` 不命中 `compress` 的 endsWith） | 48 / 365、4 / 20 | 上下文压缩 | 保持 other 可接受 |
| `mcp__codegraph__codegraph_explore` | other | 1 / — | MCP 外部工具 | 可 → search/fs-read 或 MCP 前缀归 other |
| `wait_agent` | subagent（`agent` token） | 0 / 447 | 等待子代理（合理，但它是等待而非调用） | 可保持 subagent |
| `research` | search（compact endsWith `search`） | 0 / 18 | 网络研究 | 可接受（或 web） |
| `schedule_list` | schedule（`schedule` token 先命中） | 0 / 2 | 正确 | — |
| `skill` / `ask_user_question` / `plugin_manager` / `send_message` / `progress_update` / `get_goal` / `suggest_next_steps` / `present` | other | 外层各 1–2；内层 4–202 | 非文件/非 shell 的真实 DSH 工具 | 保持 other（若产品要更细可扩展类别；当前 8 类无合适类别） |

- `job/registered` 14,549 条（`kind`：bash 12,173、pwsh 2,386；`job/settled` 14,534）在工具期到达但不被识别；`kind` 可作 shell 信号，`label` 含命令原文（不应进任何对外 payload；目前 progress 不读它所以安全）。

### 5.5 label / S-22 仿真

- 真实回放中 `labelFor` 产生的文本与单元测试一致；但真实样本里 `第 N 步` 的 N 可达 46、82、115、270（step 是 turn 内累计步号），不是设计示例里的 1–2 步。
- **S-22 仿真（选中一个 45.9s 的 run_code：`63846881…` turn 3 step 46）**：在该工具进行中按 1s 步进调用 `tick`/`snapshot`：

| 工具开始后 | label | tick payload 的 elapsedMs / silentMs |
|---|---|---|
| +1s | `跑命令… · 第 46 步 · 379s` | 379,887 / 1,000 |
| +8s | `跑命令… · 第 46 步 · 386s` | 386,887 / 8,000 |
| +20s | `跑命令… · 第 46 步 · 398s` | 398,887 / 20,000 |
| +41s | `跑命令… · 第 46 步 · 419s` | 419,887 / 41,000 |

  说明：`tick(sid)` 每 ≥1000ms 返回 `work/progress`，`elapsedMs` 从本 turn 开始累计（379s→419s = +40s，与工具时长 41s 对应增量），`silentMs` 从 tool/call 起算 1s→41s。文案持续计时成立；但若按设计 S-22「工具 41s」期望显示工具自身的 0→41s，当前 label 显示的是 turn 起始时间（379→419s），语义不同（M-4）。

### 5.6 silentMs 与长工具（S-22 相关）

- **工具时长**（25,211 个配对 call→result）：p50 **313ms**、p90 **5,477ms**、p95 **27,740ms**、p99 **120,034ms**、max **600,938ms**；>20s 的调用 **1,507 个（6.0%）**、>60s 649 个（2.6%）、>120s 263 个（1.0%）。最长：`session-8c0e2578-ac1a-4083-8028-dadf099a7ea5` turn12 step9 run_code 600,938ms（600s 超时）；`session-fe9ab379…` turn75 多步 600s。
- **工具期 silentMs 最大值：600,935ms**（同一 `session-8c0e2578…` turn12 step9，事件为 `tool/ptc-dispatch`，label `跑命令… · 第 9 步 · 1128s`）——等于该 tool/call 到末尾嵌套事件的时长；工具进行中 `silentMs` 持续增长（因为 `lastFeedbackAt` 只在 tool/call/tool/result/step/start 等事件更新，嵌套 PTC 事件不更新）。
- 全回放 silentMs 最大值是 **3,808,851ms**（`session-…` turn10 step114，phase=thinking，label `她在想… · 3808s`）——来自 B-1 的僵尸 thinking，不是工具；`silentMs > 20s` 的快照 5,303 次、>60s 2,679 次；若按 nudge 阈值 20s 开启，会命中大量工具（1,507 个长工具）与僵尸。设计上 nudge 默认关闭（config.progress.nudgeEnabled），符合「20s 提示可选」。
- 静默占比口径：`tick` 每 1s 产生 `work/progress`，所以如果「可感知反馈」计入 tick，则工具期每秒都有更新（间隔 ≤1s，满足 <0.5% 的目标）；如果只看事件反馈（`silentMs`），工具期除开始/结束外全程静默（silentMs 从 0 长到工具时长），S-22 的「静默占比」必须明确把 tick 算作反馈，否则口径自相矛盾。需要产品在验收时约定。

### 5.7 TTL 淘汰（now 单调递增、event.time 注入）

- 用全局合并时间序回放（`now` 严格随事件时间非降），修正误把未建状态算成淘汰的 bug 后：**发生 294 次淘汰，涉及 15 个不同会话**；被淘汰前状态全是 `idle`（292 次）或 `aborted`（2 次），**活跃状态（thinking/tool/streaming）被淘汰 0 次**；`activeEvicted=[]`。
- 淘汰后该会话下一条事件类型：turn/start 103、agent/inbox/spliced 103、subagent/catalog 50、session/end-seed 16、command/run 4、goal/change 4、job/settled 3 等；状态随后按新事件重建，无异常。
- 回放期间 `maxStates=140`（< maxSessions 200），所以 maxSessions 的 LRU 路径从未触发；TTL 只淘汰「已 turn/end 且超过 300s 无事件」的会话。
- **但僵尸状态不可淘汰**：被 `user/message` 复活的会话 `endedAt=null`（被 user/message 分支清掉），TTL 的 `s.endedAt != null` 条件不成立；`evict` 第二段的 maxSessions 也只收集 `endedAt != null` 的项。回放结束 140 个状态全部非 idle（138 个 turn/end 后复活 + 2 个当时仍在运行的子代理），它们永远留在 `states`，`tick` 每秒对每个都产 `work/progress`（见 B-1）。

### 5.8 泄漏检查（payload 是否含工具名/参数/结果）

- 回放过程中收集 `snapshot`、`statePayload`、`digest`、label 等全部不同输出 JSON：304,802 个不同字符串（含 snapshot 的 label/silentMs/elapsedMs 组合）。字段键并集：`session, phase, label, elapsedMs, silentMs, turn, step, category, task, elapsed, last`。
- 用 94 个真实工具名（去掉 `read`/`write`/`fs-read` 等类别枚举词）检查：非 `digest.task` 字段命中 **0**；400 个 `arguments` 片段命中 **0**；`arguments`/`file_path`/`callId`/`code`/`command` 等敏感键命中 0（只有 `digest.task` 里注入文本含 `arguments` 一词的 1 例，是用户/注入文本自身内容）。
- `digest.task` 出现工具名子串 23 次（如注入文本「# Batch tool calls… run_code program…」「<skill_content…>」含 `run_code`/`skill`），来源是 goalGist 文本（见 5.9），不是从工具事件泄漏。
- 结构上：`snapshot` 只由白名单字段构成、不含 goalGist；`statePayload`/`tick` 同为白名单；`frame()` 含 `goalGist`，但宿主 `projectProgress` 只发布 `statePayload`，`/turn/state` 只返回 `snapshot`（index.js 4378-4382），故 SSE/HTTP 对外不含 goalGist；`digest()` 的 `task` 供 T/闸门内部使用。模块自身没有泄漏工具名/参数/结果/正文。

### 5.9 goalGist / digest.task 真实来源（H-3 证据）

- `user/message` 共 4,576 条，其中 `source.kind='user'` 仅 **308 条（6.7%）**；`plugin:*` 506 条被 userTextOf 拦截；其余约 3,700 条注入上下文以 `role:'user'` 通过过滤。`gistChangesByKind`（每次 goalGist 真的变化时最后写入者）：`time-context` 587、`agent-message` 326、`user` 308、`dsh-context-compression` 257、`subagent-settled` 246、`agent-teams` 126、`yugoo-design` 124、`ptc-mode` 58、`compact-checkpoint` 43、`tool-jobs` 42、`goal` 31、…
- **turn/end 时的 goalGist 来源（749 个 turn/end）**：非空 734、空 15。非空里只有 **106（14.4%）来自 `user`**；其余 628（85.6%）：`time-context` 295、`agent-message` 165、`subagent-settled` 52、`agent-teams` 42、`compact-checkpoint` 19、`tool-jobs` 17、`dsh-ops:batching-guidance` 13、`tool-goal` 8、`goal` 5、`ptc-mode` 5、`agent-teams-command` 3、`skill-invocation` 2、`repeat-tool-reminder` 1、`model-selection` 1。
- 注入文本 sample（前 40 字）：`Time sampled while preparing turn 1, ste…`、`Agent lead sent a message:`、`Background subagent agents-webchat finis…`、`AgentTeams automatic task assignment fro…`、`Independently review the current Design…`、`# Batch tool calls…`、`<skill_content name='setup…'>`。这些就是 T/闸门 `digest.task` 在真实会话中经常看到的内容，而不是用户请求。

## 6. 偏差清单

### blocker

| ID | 现象与证据 | 影响 |
|---|---|---|
| **B-1** | **已结束会话被 turn/end 后的注入 user/message 复活成 thinking，并永久驻留/触发 tick 风暴。** 证据：`session-64fbe6bc…`：`turn/end` seq 314（turn1, completed）→ `compaction/prune` seq315 → `user/message` seq316（`source.kind='dsh-context-compression'`，内容「CCI turn 尾卡…」，dt=93ms）；全量里 138 个会话在最后一个 turn/end 之后还有 user/message，其中 137 个之后无新 turn/start（全部是 dsh-context-compression，多数在 turn/end 后 6–24ms 内到达）；progress 回放中 `idle>thinking@user/message` 257 次 + `aborted>thinking@user/message` 2 次（分别 dsh-context-compression 257 / dsh-rewind 2）。回放结束 140 个被跟踪状态中 138 个非 idle（139 thinking + 1 tool，138 个 hadTurnEnd），样本 `5dd8ba36…` label `她在想… · 185333s`；在最后事件后 +1000ms 调 `tick()`，**140/140** 个会话返回 `work/progress`（含 137 个结束会话的僵尸）；这些状态 endedAt=null，TTL 0 淘汰、maxSessions 也永远清不掉。 | 违反 §5.5 / §3.5 / S-21/S-22/S-23：真实宿主 1s 定时器会为所有历史僵尸会话持续发 `work/progress`（进程内事件总线 140 条/秒，随运行时长增长；客户端即使按会话过滤也增加负载）；`/turn/state?session=已结束sid` 返回「她在想… · 几万 s」；`digest.last/elapsed` 对 T/闸门错误；会话状态 Map 无界增长（当前 140，超过 200 后只淘汰 ended 项，僵尸无法裁剪）。必须在合并前修。 |

根因代码位置：progress.js `user/message` 分支（455-475 行）在 `phase==='idle' 或 'aborted' 或 endedAt!=null` 时重置为 `thinking` 并 `startedAt=t`、`endedAt=null`；未区分「真实用户新消息」与「turn/end 后宿主/插件注入的上下文」。`evict()`（255-272 行）只淘汰 `endedAt!=null` 状态；`tick()`（621-645 行）只跳过 `endedAt!=null/idle/aborted`，复活后的状态两者都不满足。

### high

| ID | 现象与证据 | 影响 / 建议 |
|---|---|---|
| **H-1** | **vis 把 max-tokens 失控轮判为 final，并朗读 DSML 残片；无长度/结束原因/重复度上限。** 7 个 `turn/end:max-tokens` turn 的 final 长度为 317,280–510,105 字符（如 `5a13b73c…` turn1=510,105；`05382a27…` turn1=332,650），全是重复退化文本（`Emit. Stop. End.` 循环）；合计占所有 final 字符 57.5%、pieces 62.0%（65,014/104,848），单片最多 11,871 片。另有 16 个 final 含 `DSML` 工具调用残片（如 `4d042f28` turn1 32 字符）。 | 设计 §5.2 失败回退说「判不出 final 则不朗读」；当前 vis 返回 `final` 且调用方会按 final 排队 TTS → 数千片垃圾语音/队列堵塞。建议：`classifyTurnSpeech` 增加保护（turn/end reason=max-tokens → 不判 final 或标注 incomplete；final 长度上限/重复检测；text 含 DSML 残片过滤/标记），或明确调用方丢弃策略；补真实样本回归测试。 |
| **H-2** | **PTC 内层工具不可见导致进度类别几乎永远是「跑命令」。** 真实外层 `tool/call` 83.6% 是 `run_code`（21,055/25,196），`categorizeTool('run_code')='shell'`，回放 25,196 次 tool/call 中 21,590（85.7%）类别=shell；但真实工作 80.6% 的 run_code 在内部派发平均 1.2 个工具（总计 25,251 条 `tool/ptc-dispatch-start`、25,200 条 `tool/ptc-dispatch`），内层类别：shell 14,242（56.4%）、fs-read 3,343（13.2%）、fs-write 3,184（12.6%）、web 1,617（6.4%）、subagent 1,011、other 1,787、search 65、schedule 2——即 43.6% 的内层真实调用不是 shell；14,549 条 `job/registered`（bash 12,173/pwsh 2,386）及 `job/settled` 14,534 也不被识别。progress 只看到外层 `run_code`，阶段 label 始终「跑命令…」。 | 违反 §5.5/S-21：真实会话中「看文件…/写文件…/查资料…」等类别错过 96% 以上的内层工具；进度条对用户误导（读文件/写文件时显示「跑命令」）。建议 progress 解析 `tool/ptc-dispatch-start`/`tool/ptc-dispatch`（按 `rootCallId`/`parentCallId`/`subCallId` 归到外层 run_code 工具期，不改变 tool→thinking 的外层 `tool/result` 边界；用内层 `name` 更新当前 category，可保留嵌套栈/最后活跃子调用）；同时用 `job/registered.kind`（bash/pwsh）作 shell 信号。 |
| **H-3** | **goalGist / digest.task 85.6% 来自注入上下文而非用户。** 真实 `user/message` 只有 308/4,576（6.7%）`source.kind='user'`；progress 的 `userTextOf` 仅排除 `plugin:*`（506 条），`time-context`/`runtime-context`/`agent-instructions`/`agent-message`/`subagent-settled`/`agent-teams`/`ptc-mode`/`dsh-context-compression` 等 role='user' 注入都被当作 user 文本写入 goalGist。turn/end 有非空 goalGist 的 734 个 turn 中仅 **106（14.4%）** 最后写入者是 `user`；其余 85.6%（如 time-context 295、agent-message 165、subagent-settled 52…）是注入文本（`Time sampled…`、`Agent lead sent a message:`…）。 | 违反 §3.5/§5.5-5「T 与闸门用同一份 digest，task=用户一句话目标」：T/闸门拿到的 `task` 是系统提示而非用户请求，影响插话路由/答非所问。建议 `userTextOf` 改为**白名单**（只接受 `source.kind==='user'`，子代理 lead 消息可单列 `agent-message` 作 task 而不是覆盖），跳过所有时间/运行时/技能目录/压缩/团队/上下文注入；并可只取 turn/start 后第一条真实 user 消息，不被后续注入覆盖。 |
| **H-4** | **splitter 阈值与真实 final 形态错配：98.8% degraded、长 Markdown 报告被 48/60 字符硬切与逗号降级切成碎片。** 596 finals：degraded 589（98.8%）；91.6% final 含硬切片（29,629 片），96% 含逗号降级片（15,239 片）；final 长度 p50=1,578、p90=6,775；409 list-heavy、277 table-like、76 含 fence、471 含 inline code、77 含 URL；清理保留率 p10=0.738、min=0.009；即使排除 7 个失控轮，中位 33 片/final（p90 135）。硬切实例截断在 `01-per`/`engines.ds`/`→ §11` 等路径或词中间。 | 影响 §5.2/S-03/S-04「朗读 final」的产品质量：真实回复主要是长文报告，按默认参数 TTS 会产生大量 48/60 字符碎片（每片约 1–2 秒语音，中位 33 片需半分钟以上），且列表/表格读成无结构字段串、代码围栏整段丢弃可能删掉重要内容。建议产品决策：只朗读摘要/前 N 字（配合 UI 展示全文）、按段落/标题/列表分块而非固定 48 字符、表格/围栏跳过或转述、提高 maxFirst/rest 或引入可配置策略、限制单轮最大片数；将真实 final 样本加入 splitter 回归集。 |

### medium

| ID | 现象与证据 | 建议 |
|---|---|---|
| **M-1** | **categorizeTool 的误类与 other 面。** 外层 other 387 次（1.5%，18 名），内层 other 1,787（7.1%，38 名）；误类：`todo_write`→fs-write（外 5/内 62）、`create_goal`→fs-write（外 2/内 5）、`ops_inspect_local_file`→other（外 194/内 446）、`list_agents`→fs-read（内 272）、`job_list`→fs-read（内 26）、`run_design_skill`→shell（外 1/内 142）、`unlag_refresh`/`lysmor_push` 因 `endsWith('sh')`→shell（3/7）；`design_git_read`→fs-read（内 93，可接受）；`wait_agent`→subagent（内 447，可接受）。 | 见 §5.4 映射表：增加 `inspect`/`file`/`stat`→fs-read；`list_agents`/`job_list` 等先判 agent/job 再判 list；`todo_write`/`create_goal` 不归 fs-write（→other 或新类别）；`run_design_skill`→other/subagent；移除/收窄 `endsWith('sh')` 的 compact 匹配（防 refresh/push 误中）。补测试覆盖真实 97 个工具名。 |
| **M-2** | **并行/连续 tool/call 批次（76 次，0.3%）**：如一个 step 内先后两次 `subagent`、连续 `ops_glob`/`ops_inspect_local_file`。progress 只保存单个 `st.tool`：后一个 call 覆盖前一个；第一个 tool/result 到达时即把 phase 改回 `thinking`（即使后续 call 尚未 result），类别也只剩最后一个。 | 维护 pending call 计数/集合（按 callId），仅当所有 pending 完成时离开 tool；或按设计 §3.2 的 ToolFrame 多工具数组建模。频率低但 S-21 的多步场景会碰到（尤其 subagent 扇出）。 |
| **M-3** | **流式/阶段形状不匹配与 B-1 未被真实日志覆盖**：真实日志 0 条顶层 `assistant-stream`/`assistant/stream*`/`tool-call-delta`/`reasoning-*`/`turn/finalizing`；stream 记录在 `assistant/message.data.stream`（`chunk`/`reasoning-chunks`/`tool-call-chunks`/`text-chunks`）。progress 的 `isAssistantStreamType/streamMetaOf` 在回放中 0 触发；工具期 0 条 assistant/message / step/start / user/message，所以 B-1「工具期 assistant 文本/工具调用增量不得覆盖 tool」在真实日志上无法验证，只能靠单测。progress 对所有 assistant/message（含 16,782 条无 text 的）都置 `streaming`（占 thinking→streaming 的 68.9%），虽持续时间极短（streaming 总时长 385,234ms/25,308 次≈15ms，max 4,558ms）；`finalizing` 从未进入。 | 与宿主实际流式事件源对齐：确认 `session/event` 是否真收到流式类型，或只从 `agent/assistant-stream` 钩子喂；若流式信息只在 `data.stream`，progress 的 `streamMetaOf` 读不到（它是数组）。补一条合成 fixture 覆盖工具期交叠；文档修正「真实 assistant/message 多为无 text 的 reasoning+tool-call，仅 31.6% 含 text」这一事实，避免把「streaming=她在说」当成真实耗时阶段。 |
| **M-4** | **label 的 `Ns` 是 turn elapsed，不是工具/步骤时长。** S-22 仿真（`63846881…` turn3 step46，工具 45.9s）：+1s 显示 379s，+41s 显示 419s；`silentMs` 才是 1,000→41,000。真实 step 号可达 270（`第 82 步`/`第 46 步`），label 也不展示「工具 41s」本身。 | 产品/设计统一语义：若 S-22 期望工具自身计时用 `silentMs` 或新增 toolElapsedMs；若保留 turn elapsed 则在设计文档/验收口径明确「Ns=turn 起累计」；同时评估 `第 N 步` 在 PTC 超长 turn（>>100 步）时的可读性。 |

### low

| ID | 现象与证据 | 建议 |
|---|---|---|
| **L-1** | `vis.orderEvents` 对完整 decode 输出（含无 time/seq 的 session header）无法触发 time/seq 排序，完全依赖传入顺序；真实文件顺序=严格 seq 序，所以无错判。 | 排序前过滤无 time/seq 的 header 或允许部分缺失时用其余事件排序；加一个含 header 的回归测试。 |
| **L-2** | TTL 淘汰：修正统计后 294 次淘汰 / 15 个会话，淘汰前都是 idle（292）/aborted（2），0 个活跃状态被误删；maxStates=140<200，maxSessions 从未触发；但（与 B-1 相关）非 ended 的僵尸不可淘汰。 | 修 B-1 后，把 `maxSessions` 的裁撤范围覆盖任何非当前活跃 turn 的状态（或按最后事件时间做 LRU），防长期运行累积；当前 TTL 对真正 active 状态未误删，满足设计「活跃永不淘汰」。 |
| **L-3** | 设计 §3.5 `digest.last` 例子是「正在读 docs/design-v3.md」，progress 实现只给 `正在看文件`/`她在说` 等类别词（privacy 收紧，文件头注释写明「不含工具名/路径」）。 | 属设计文档示例与实现口径不一致，以隐私约束为准，更新设计示例即可（不是真实数据 bug）。 |
| **L-4** | `turn/end` 的 `error`/`blocked`/`max-tokens` 在 progress 里都落 `idle`（仅 aborted/interrupted→`aborted`）；真实有 error 22、blocked 15、max-tokens 7。 | 设计只要求 aborted/interrupted→aborted，维持即可；但 max-tokens 与 vis H-1 联动，建议在 vis 侧处理。 |
| **L-5** | `tool/result` 的变体（`data.error` 1,448、`data.meta` 1,868）不影响模块（它们不读）；`data.stream` 使日志体积大（每 assistant/message 都带 chunk 明细），离线回放解码 316MB→约 15s，可接受。 | 回放/统计脚本如需处理全部会话应流式按会话解码并限定字段；生产无需关心。 |

## 7. 给后续卡的建议

1. **P0 修复进度投影的会话生命周期（B-1）**：改 `progress.js` 的 `user/message` 分支——只有真实用户输入（如 `source.kind==='user'`，或宿主显式标记的 steer）才能从 idle/aborted 重新进入 thinking；turn/end 之后由 `dsh-context-compression`、`dsh-rewind`、`time-context` 等注入的 user/message 不得改变 phase/turn/elapsed（或增加 `closed` 标记，只允许 `turn/start` 重新打开会话）。同时 `evict()`/`sessions()`/`tick()` 不要把 ended 会话算活跃；为 `maxSessions` 增加对所有非活动状态的兜底淘汰。补回归：turn/end → compaction/prune → user/message 序列；断言语义、`tick()` 返回 null、`/turn/state` 为 idle、sessions() 不含已结束会话。
2. **P0/P1 处理 PTC 内层工具信号（H-2）**：在 progress.js 识别 `tool/ptc-dispatch-start`/`tool/ptc-dispatch`（按 `rootCallId`/`parentCallId`/`subCallId` 归到当前外层 run_code 工具期），用内层 `name` 的 `categorizeTool` 结果更新当前 category（不要结束外层 tool phase；等外层 `tool/result` 才回 thinking）；`job/registered.kind` 可作 shell 信号。更新 S-21 验收样例：真实 PTC 会话里工具类别应来自内层真实调用，而不是 `run_code`。加 PTC fixture 测试。
3. **P0/P1 修 goalGist 过滤（H-3）**：`userTextOf` 从「排除 plugin:」改为「只接受真实用户源」（`source.kind==='user'`；子代理可单独接受 `agent-message`，但需与 staging/注入区分）；跳过 `time-context`/`runtime-context`/`agent-instructions`/`skill-catalog`/`subagent-settled`/`agent-teams`/`dsh-context-compression`/`ptc-mode`/`compact-checkpoint`/`tool-jobs`/`goal` 等，并只在 turn/start 后取第一条真实 user 文本；保持 `digest.task` 为用户当前目标。补真实来源 kind 的单元测试。
4. **P1 给 vis 加 final 护栏（H-1）**：对 `turn/end reason=max-tokens`（或 final 长度超过阈值/重复度异常/含 DSML 工具标记）不判 final 或附加 `incomplete/oversize` 标记让调用方拒读；至少限制 final 最大字符数/片数。补 `max-tokens` 真实样本回归（可用截断 fixture，不直接搬用户日志原文）。
5. **P1 重新设计 splitter 对真实长回复的策略（H-4）**：先出产品口径——是否整篇朗读长 Markdown？建议优先朗读摘要/前 N 字或按小节/卡片，不整篇；若仍朗读：提高 `rest/maxRest/minFirst/maxFirst`、按段落/标题/列表项切分、表格与代码围栏跳过或只读 caption、URL/路径不在字符中间硬切（保护 token）、限制轮末最大 pieces；用 596 真实 final（或脱敏抽取）做回归统计：degraded 率、硬切率、pieces 分布。
6. **P2 完善 categorizeTool 映射与多调用批次（M-1/M-2）**：按 §5.4 表补映射（inspect/file/stat→fs-read；todo_write/create_goal→other/新类别；list_agents→subagent；job_list→other；run_design_skill→other/subagent；收窄 `endsWith('sh')`）；progress 维护 pending call 集合（多工具状态），只在全部完成后离开 tool；处理 subagent 扇出/并发场景。
7. **P2 修正文档与测试中的形状假设（M-3/L-1/L-3）**：设计 §5.2/§5.5 的 `reasoning-*`、`assistant-stream` 顶层事件与真实日志不符（真实 reasoning 是 content block；stream 在 `assistant/message.data.stream`）；注明 `session/event` 与 `agent/assistant-stream` 两个钩子的分工；progress `streamMetaOf` 兼容 `data.stream` 或改为不依赖；vis `orderEvents` 兼容 header；`digest.last` 示例改为不含路径。
8. **P2 把真实回放纳入回归资产**：把本次 `.out/m6-2/` 的统计脚本固化为可重复的 replay 工具（例如 `tests/replay` 新模式或独立脚本），抽取少量脱敏/合成 fixture 覆盖：PTC `tool/ptc-dispatch*`、`job/*`、`dsh-context-compression` turn 尾注入、max-tokens 退化 final、含 DSML 的短 final、连续多 tool/call、真实 user/message source kinds。注意活动会话会持续追加导致计数漂移，回归请固定快照或排除当天活跃会话。

## 8. 基线测试结果

执行 `cd dsh-plugin/lysmor-companion && node --test tests/turn-vis.test.mjs tests/splitter.test.mjs tests/progress.test.mjs`：

| 文件 | tests | pass | fail |
|---|---|---|---|
| tests/turn-vis.test.mjs | 24 | 24 | 0 |
| tests/splitter.test.mjs | 35 | 35 | 0 |
| tests/progress.test.mjs | 24 | 24 | 0 |
| **合计** | **83** | **83** | **0** |

（在并行会话 impl-m6-1 编辑 `src/client.js`/`src/turn/say.js`/`src/index.js` 期间运行，三个测试文件均不受其影响，全绿；未修改测试文件。）

## 9. 复现脚本（`.out/m6-2/`，未提交）

| 脚本 | 用途 |
|---|---|
| `probe1.mjs`、`probe2.mjs`、`probe3.mjs` | 解压格式、最近 25 会话形状、全量 342 会话事件类型 census |
| `probe4.mjs` | data 键集合、assistant 块类型、user source kinds、tool 名分布、turn/end reason |
| `vis-replay.mjs` | vis 全量 turn 回放：reason、四类模式、旧逻辑会念计数、可疑 steer/final 样本 |
| `splitter-stats.mjs`、`vis-splitter-extra.mjs` | splitter 统计、长度/pieces 分布、degraded 构成、final×endKind、流式前缀稳定性、样例提取 |
| `progress-replay.mjs`、`progress-replay2.mjs` | projector 全量合并时间线回放：phase/迁移、inTool 事件、工具时长/silentMs、僵尸、TTL、S-22 仿真、分类统计 |
| `leak-check.mjs` | payload 白名单字段与工具名/参数片段泄漏检查 |
| `evidence.mjs` | 长工具完整 sid、max-tokens turn 列表、最后 turn/end 后注入 user/message 的 138 会话证据、复活序列样例 |
| `samples.mjs` | `data.stream` 形状、6 个代表性 vis 样例（脱敏） |
| `range.mjs` | 会话数、帧数、时间范围 |

（`.out/m6-2/progress-summary.json` 为一次运行的结构化中间摘要。）

