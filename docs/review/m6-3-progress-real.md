# M6-3 审查报告：progress.js 真实数据修复（B-1 / H-2 / H-3 / M-1 / M-2 / M-4）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 审查者：rev-m6-3（独立审查，未修改 src/tests/其他 docs；仅写本报告与 `.out/rev-m6-3/` 工件，未提交 git）。
> 审查日期：2026-12-18。基线：`src/turn/progress.js` 799 行，sha256 `33207f26699905e16a89cbc869ca4f06092d98464a34eae350286f4708b2876d`；`tests/progress.test.mjs` 30 例，sha256 `7fff6adb0bd98f4d1cbc890c195a1e6cccb3451ee1adeca1feb06470228f2c95`；旧版（HEAD）`progress.js` sha256 `99b65def4d38af30a571bef961e71965f67a9c61718588bc65aa67824cf51eb8`。

## 0. 结论

**pass（附集成条件）**。M6-3 的六项修复（B-1 / H-2 / H-3 / M-1 / M-2 / M-4）在源码逻辑、独立探针、真接线探针、真实会话回放与三组变异负控上全部成立：无 blocker；B-1 结束态复活归零（真实回放 0 次）、H-3 turn/end 的 goalGist 非空来源 100% 为真实 user（旧 14.3%）、H-2/M-1 工具期 shell 展示占比 96.6%→74.6%（按时间 99.9%→33.3%）、M-2 并行 pending 与 callId 兼容成立、M-4 label 在真实 S-22 样本上由 379s→419s 变为 1s→41s 且 elapsedMs/silentMs 语义不变、泄漏 0。

**唯一 high（集成门禁，非本卡逻辑缺陷）**：`lib/turn/progress.js` 仍是旧版（680 行，sha256 `086c9d8c4d44b29c4ca469e348c443c6430cd89fb99bfa0459f4f66f94890039`），而 `package.json` 的 `main`/`exports` 指向 `lib/index.js`；测试导入的是 `src/`。主控须在 M6 收尾统一执行 `node build.mjs` 重建 `lib/` 并核对 src/lib 一致后再部署/验收（与 m2-3b 的 H-1 同性质；本轮并行会话的 say/client/config/index 同样未重建，故不建议本卡单独 build）。

| 级别 | 数量 | 摘要 |
|---|---|---|
| blocker | 0 | — |
| high | 1 | H-1 `lib/` 构建产物未重建，运行时仍是旧 progress.js |
| medium | 2 | R-1 PTC 细化未写回 pendingTools 且不校验 rootCallId（并发下类别回退/串扰，合成复现，真实 0 次）；R-2 带 callId 但不匹配时仍删最早 pending，且 stray tool/result 会把 streaming 打成 thinking（真实稳定快照 0 次） |
| low | 8 | L-1..L-8（M-1 归一化/启发式边界、M-4 digest.elapsed 与 label 秒数口径、H-2 最后内层类别驻留、digest.task 空值面、sessions()/turn/state 保留 ended、role/source 边界、重复 turn/end 被忽略等） |

## 1. 审查范围与 diff 核对

### 1.1 改动范围

- `git diff --stat`：`src/turn/progress.js` +214/-?（799 行）、`tests/progress.test.mjs` +442 行（24 旧例全保留 + 6 新例 = 30 例，无旧例删除）。
- 同轮工作树其他改动属于并行会话：`src/client.js`、`src/config.js`、`src/turn/say.js`、`src/turn/admission.js`、`src/turn/vis.js`、`src/index.js` 及对应测试（M6-1/其他卡）。逐行核对 `src/index.js` 的 diff 只有三处 M6-1 改动：`/voice/say` 透传 `t0/seq/epoch`、sayService `reorderWindowMs`、卸载 `dispose`；**未触碰 progress 接线**（`projectProgress`、`/turn/state`、1s tick 循环均与 HEAD 一致）。
- 审查者在变异负控期间临时改过 `src/turn/progress.js` 三次，每次均按字节恢复并校验 sha256 回到 `33207f26…`；未改任何其他 src/tests/docs。

### 1.2 既有断言更新（test 5 / 7 / 8 / 12）判定：均为语义收紧或必要适配，非放松

| 用例 | 旧断言/夹具 | 新断言/夹具 | 判定 |
|---|---|---|---|
| test 5 `elapsedMs/silentMs 精确…` | tool/call 于 t=6000 时 label 期望 `… · 5s`（turn elapsed） | 期望 `… · 0s`（tool elapsed）；同例仍断言 `frame.elapsedMs=5000`、`silentMs=0`、t=9000 时 elapsedMs=8000/silentMs=3000/tick 字段 | 符合 M-4 新语义；未削弱 elapsedMs/silentMs 断言，非放松 |
| test 7 `statePayload 只在…变化时非空` | 单次 grep call → 单次 result → thinking | call 带 `callId:'c1'`；追加并行 `c2`；断言 c1 result 后仍 `phase=tool`、statePayload null，c2 result 后才回 thinking | M-2 语义收紧（要求全部 pending 完成），新增中间态断言 |
| test 8 `goalGist：user 消息前 80 字…` | reset 后直接发 user/message（旧逻辑会建状态） | 先发 `turn/start` 再发 user/message；其余 80 字截断、system-reminder 剥离、plugin 注入忽略、digest ≤200 字/不含工具名路径等断言全部保留 | 夹具适配 B-1「无状态 user/message 不建状态」；负向行为由新 test 26 显式断言（no-state 不创建状态）。属性测试本身未放松 |
| test 12 `B-1：tool 运行期…` | t=3000 时 label 期望 `看文件… · 第 2 步 · 2s`（turn elapsed） | 期望 `… · 1s`（tool 2000 发起，3000 时工具已跑 1s）；phase/category/silentMs/tool 对象/stateChanged 断言不变 | 符合 M-4；与 test 5 同口径，非放松 |

### 1.3 对外字段与不泄漏

| 出口 | 字段集合（实测） | 变化 |
|---|---|---|
| SSE `work/state` | `phase,turn?,step?,category?,elapsedMs` | 未变（无 name/arguments/result/正文/goalGist/toolElapsedMs） |
| SSE `work/progress`（tick） | `turn,step,elapsedMs,silentMs` | 未变 |
| SSE `work/end` | `turn,reason` | 未变（index.js 原样保留） |
| `GET /turn/state` snapshot | `session,turn?,step?,phase,label,category?,elapsedMs,silentMs` | 未变（无 toolElapsedMs/goalGist） |
| `frame()`（内部/测试缝） | 原字段 + **`toolElapsedMs`（仅 phase=tool 且 st.tool 时）** | 新增字段仅内部使用（`labelFor`/`snapshot`/`digest` 内部），不进入 SSE/HTTP/tick/statePayload；`frame` 原本就含 `goalGist`，非对外出口。未越界到对外契约；设计 §3.2 WorkFrame 未列该字段，属内部扩展（见 L-3/设计对照） |
| `digest()` | `task,step,elapsed,last` | 未变；`task` 仅真实 user 文本（≤80 字），不读工具名/参数/结果/模型正文 |

不泄漏原则仍成立：代码只读事件元数据（type/turn/step/工具名仅用于归类后丢弃、PTC `data.name` 仅归类、`job/registered.kind` 仅 shell 信号不读 label、真实 user 前 80 字仅入 goalGist）；`pendingTools` 仅内部 `{callId,category,startedAt}`，callId 不进任何投影输出。独立探针、真接线探针与 348 会话真实回放（356,511 个不同输出串）均 0 命中工具名/参数片段/命令 label/敏感键；`digest.task` 中工具名子串从旧 252 降至 4（均来自真实用户文本自身，如用户提到 run_code）。

## 2. 修复逐项对照

| 项 | 实现要点（progress.js） | 独立验证证据 | 判定 |
|---|---|---|---|
| **B-1** | 结束态（`endedAt!=null` 或 phase idle/aborted）总闸：除 `turn/start` 外所有事件忽略；`user/message` 仅活跃轮内真实用户可更新 goalGist/feedback，无状态不建状态；结束态不再被注入/迟到事件复活，endedAt 保留 → TTL 可淘汰；`tick()` 对结束态返回 null | pure probe B-1 3 项全过；wire probe W-B-1 过（真 apply：SSE 无新帧、/turn/state 保持 idle/aborted、elapsed 冻结、tick null、1s 定时器不产生 work/progress、turn/start 重开）；真实回放复活 262→0、end 后非 idle 139→0、tick 143/145→4/6（4 个均为真实活跃，ended 0） | **关闭** |
| **H-2** | 识别 `tool/ptc-dispatch-start`：仅 tool 期读 `data.name` 归类并细化当前 `st.tool.category`（保留 startedAt，不离开 tool、不刷新 feedback、不存 name/args）；`tool/ptc-dispatch` 不离开 tool；外层 `tool/result` 才回 thinking；`job/registered` 仅在 tool 期且类别 other/shell 时按 kind（归类为 shell）→shell，不读 label | pure probe H-2 过（8 名映射、stateChanged、不离开 tool、job 行为、泄漏 0）；wire probe W-H-2 过（SSE category shell→fs-read→…、无 name/args/content 泄漏）；真实回放 tool 快照 shell 96.6%→74.6%、时间占比 99.9%→33.3%；job/registered 14,753 次 tool 期内全部一致（jobChanged=0、误伤 0） | **关闭**（并发边界见 R-1/L-4） |
| **H-3** | `isRealUserMessage` 白名单：role 必须显式 `user`（顶层或嵌套，给出即须为 user，至少一处显式 user），source.kind 须为 `user` 或缺省；任何其他 kind（plugin:*、time-context、runtime-context、agent-instructions、skill-catalog、agent-message、subagent-settled、agent-teams、ptc-mode、dsh-context-compression、dsh-rewind、compact-checkpoint、tool-jobs、goal、model-selection、yugoo-design 等）拒绝；拒绝不改 gist/不刷 feedback | pure probe H-3 过（22 类注入顶层+嵌套、无 source 旧 fixture 接受、role 非 user/缺失拒绝、活跃轮 steer 不改 phase、tool 期真实 user 不改 feedback）；wire probe W-H-3 过（真实 user 设 digest.task、注入不覆盖不刷 feedback、SSE/HTTP 无 goalGist）；真实回放：真实 user 消息 309/309 全部 role=user 且 setGist，arrivedEnded=0/arrivedNoState=0；turn/end 非空 gist 来源 user 106/741（14.3%）→270/270（100%） | **关闭** |
| **M-1** | `TOOL_EXACT` 精确表（真实工具名 + 误类修正）优先于 token 启发式；修正 todo_write/create_goal→other、job_list→other、list_agents→subagent、run_design_skill→other、unlag_refresh/lysmor_push→other、ops_inspect_local_file/ops_glob→fs-read、read_url→web；compact 后缀匹配改为前缀≥4/后缀≥5 防 sh/ls/rm 误判；8 类枚举不变 | pure probe M-1 过（旧用例+真实名+大小写/连字符/点/斜杠/冒号/空格/驼峰归一）；真实回放 inner 映射修正：ops_inspect_local_file other→fs-read 446、list_agents fs-read→subagent 289、run_design_skill shell→other 142、todo_write fs-write→other 62、job_list fs-read→other 26、lysmor_push shell→other 7、create_goal fs-write→other 5、unlag_refresh shell→other 3；outer 对应修正 173/3/1/1 | **关闭**（归一化边界见 L-1/L-2） |
| **M-2** | `pendingTools` 按 callId 维护（兼容 tool/call 的 `data.callId` 与 result 的 `data.message.toolCallId`/`data.message.source.callId`/`data.callId`）；仅 pending 清空才离开 tool，否则回退到剩余最新一项（保留其 category/startedAt）；无 callId/对不上时移除最早一项（旧 fixture 兼容）；turn/start、step/start（非 tool 期）、assistant 流、finalizing、turn/end 清空 pending | pure probe M-2 过（2/3 并行、乱序、无 callId、多余 result、step/start 保持 tool、assistant/message 在 tool 期忽略、stream 清 pending、turn/end 清 pending、单 call 旧 fixture）；wire probe W-M-2 过（SSE 依次 tool→tool→thinking）；真实回放 25,496 call / 25,494 result，稳定快照 matched 100%、unmatched 0、resultsWithoutOpen 0；76 次连续 tool/call 按 pending 处理 | **关闭**（兜底策略见 R-2） |
| **M-4** | `frame()` 在 tool 期给出 `toolElapsedMs = max(0, now - tool.startedAt)`；`labelFor` tool 期用 `toolElapsedMs`（无字段旧帧回落 elapsedMs），thinking 仍用 turn elapsed；`elapsedMs`/`silentMs`/tick payload 字段语义不变；PTC 改类别不改 startedAt | pure probe M-4 过（turn 145s / tool 45s → label 45s、thinking 146s/149s、tick 字段固定）；wire probe W-M-4 过（Date.now 注入，经真 apply + /turn/state：label `跑命令… · 第 46 步 · 45s`、elapsedMs 145000、silentMs 45000，tool/result 后 `她在想… · 145s`）；真实 S-22 会话 63846881 turn3 step46（45.869s）：旧 379s/386s/398s/419s → 新 1s/8s/20s/41s，elapsedMs 379887→419887 与 silentMs 1000→41000 两端完全一致 | **关闭** |

## 3. 独立探针（自写，`.out/rev-m6-3/`）

- `probe-pure.mjs`：直调 `createProgressProjector`/`categorizeTool`/`labelFor`，**10/10 pass**：B-1 结束态生命周期（注入 21 种 kind × 顶层/嵌套、role 缺失、迟到 real user、迟到 tool/call/result/assistant/stream/step/PTC/job、turn/start 重开、aborted/interrupted/error/blocked/max-tokens、TTL/LRU 只淘汰 ended 且 active 永不淘汰）、H-3 白名单（22 类注入、嵌套/顶层、无 source 旧 fixture、role 非 user/缺失、tool 期真实 user 不刷 feedback）、H-2（8 名 PTC 映射、stateChanged、job/registered、tool 期外忽略、泄漏 0）、M-1（约 120 个映射与归一用例 + 8 类枚举冻结）、M-2（并行/乱序/无 callId/多余 result/pending 清空/单 call 旧行为）、M-4（45s/145s、tick 字段、文案表）、回归（tick 999/1000 节流、statePayload 去重、字段集合、aborted、坏输入）。
- `probe-wire.mjs`：真 `apply(src/index.js)`（`tests/helpers/harness.mjs` 假宿主 + `session/event` 发射 + 真 `/voice/events` SSE + 真 `/turn/state` 路由 + index 1s 定时器等待 1.15s），**6/6 pass**：W-B-1（结束后注入/迟到事件无 SSE 帧、HTTP idle/aborted、elapsed 冻结、tick null、1s 定时器不对 ended 发 work/progress、turn/start 重开）、W-H-3（真实 user 写 digest.task；21 类注入不改不刷；SSE/HTTP 不含 goalGist）、W-H-2（PTC 细化经 SSE work/state 推 category、ptc-dispatch 不发帧、job/registered 不改非 other/shell、外层 result 回 thinking、全链路无泄漏且 SSE/HTTP 无 toolElapsedMs）、W-M-2（并行 call/乱序 result/单 call）、W-M-4（Date.now 注入下 /turn/state 45s vs 145s、frame.toolElapsedMs 45000 内部可见而 HTTP 无该字段）、W-regression（405、未知 sid idle、work/end 保留、active 会话 1s 定时器产 work/progress 且字段固定、ended 无 work/progress、总体无泄漏）。

## 4. 真实日志回放（旧 vs 新，同一快照）

### 4.1 口径与快照

- 只读真实 DSH 会话目录 `C:/Users/Administrator/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--`；**未修改原始日志**。
- 回放快照：**348 个会话 / 222,025 条带 time 事件**（M6-2 为 342 / 218,871；活跃会话在持续追加，审查期间 347→348、后续复扫到 222,713 条，故所有对比均为**同一内存快照上旧/新两版对照**，并列出 M6-2 已发布数字供参照）。解码 0 失败、0 坏行。
- 事件提取修正：`.out/m6-2/progress-replay.mjs`/`progress-replay2.mjs` 中 `tool/result` 被前面的 `step/start || tool/result` 分支提前捕获，其 `callId` 提取分支不可达（M6-2 旧代码不读 callId 所以无影响；若原样复用于 M6-3 会让每个 result 走「无 callId 移除最早」）。本次自写回放脚本把 `tool/result` 的 `data.message.toolCallId || data.message.source.callId` 正确传入，真实回放 25,494/25,494 全部按 callId 配对（稳定快照 unmatched=0）。
- 旧版使用 `git show HEAD:…/progress.js` 另存为 `.out/rev-m6-3/progress-old.mjs`；新版为当前 `src/turn/progress.js`；两者均用 `now: () => event.time` 全局合并时间线回放（同刻按 sid、seq；逐会话时间戳实测 0 倒挂）。
- 已知脚本工件：`.out/rev-m6-3/replay.mjs`、`replay-summary.json`、`replay-stdout.txt`、`analyze.mjs`、`anomaly2.mjs`、`s22.mjs`、`probe-pure.mjs`、`probe-wire.mjs`、`mutation-results.json`。

### 4.2 前后对比数字

| 指标 | M6-2（旧，342 会话） | 本次旧（348 会话） | 本次新（348 会话） |
|---|---|---|---|
| 结束态被 `user/message` 复活次数（idle/aborted→thinking） | 259（dsh-context-compression 257 + dsh-rewind 2） | **262**（260 + 2） | **0** |
| 最后一个 turn/end 后仍有 user/message 且无新 turn/start 的会话 | 138（137 无新 turn/start） | 144 | 144（事件仍到达但全部被忽略；复活 0） |
| 回放结束 tracked states / 非 idle / turn/end 后非 idle | 140 / 138（139 thinking+1 tool；138 hadTurnEnd） | 145 / 143（141 thinking+2 tool；**139** after turn/end） | **6 / 4**（2 tool+2 thinking，均为真实活跃；**afterTurnEnd=0**） |
| 最后事件 +1000ms 调 `tick()` 返回非 null | 140/140 | 143/145（141 thinking+2 tool 僵尸） | **4/6**（仅 4 个真实活跃返回；2 个 ended idle 返回 null；ended 会话 tick=0） |
| 回放期间 maxStates | 140 | 145 | **11** |
| TTL 淘汰次数 / 淘汰前 phase / 误删活跃 / 淘汰会话数 | 294 / 仅 idle(292)+aborted(2) / 0 / 15 | 2383 / idle 2381+aborted 2 / 0 / 348 | 2536 / idle 2534+aborted 2 / **0** / 348 |
| turn/end 时 goalGist 非空数 | 734 | 741 | **270** |
| 其中最后写入来源为真实 `user` | 106（**14.4%**） | 106（**14.3%**） | **270（100%）**；其余 486 个 turn/end 为空（无真实用户消息） |
| 真实 user/message 总数 / 成功写入 gist / 落在 ended 或 no-state / 缺 role | 308 / — | 309 / 309 / 0 / 0 | 309 / 309 / 0 / 0（role 形状全部 `top=user msg=(absent)`） |
| goalGist 变更来源种类 | 20+ 种（time-context 587、agent-message 326、user 308…） | 20 种（time-context 586、agent-message 339、user 309…） | **仅 user 309** |
| 外层 tool/call 类别（shell 占比） | shell 21,590/25,196 = 85.7% | shell 21,890/25,496 = 85.9%（other 387、fs-write 63、fs-read 3140） | shell 21,889/25,496 = 85.9%（other 201、fs-write 56、fs-read 3334） |
| 工具期快照类别（tool 态全部 snapshot） | 未列（旧代码只可能按外层名） | shell 96.6%、fs-read 2.9%、other 0.4%、fs-write 0.1%、subagent/search/web 约 0 | **shell 74.6%**、fs-read 10.0%、fs-write 6.1%、other 3.3%、web 3.0%、subagent 2.8%、search 0.1%、schedule 0.0% |
| 工具期时间加权类别 | 未列 | shell 99.9%、other 0.1% | **shell 33.3%**、other 34.3%、subagent 25.7%、web 6.0%、fs-read 0.4%、search 0.3%、fs-write 0.0% |
| 内层 `tool/ptc-dispatch-start` 名称分布（后一次快照 25,747 条） | shell 56.4%、fs-read 13.2%、fs-write 12.6%、web 6.4%、subagent 4.0%、other 7.1%（M6-2 口径） | shell 14,422、fs-read 3,530、fs-write 3,284、other 1,794、web 1,617、subagent 1,033、search 65、schedule 2 | shell 14,270、fs-read 3,661、fs-write 3,217、other 1,593、web 1,617、subagent 1,322、search 65、schedule 2 |
| 输出泄漏（工具名/参数片段/内层参数/命令 label/敏感键） | 0 / 0 / — / — / 0 | 0 / 0 / 0 / 0 / 0（348,155 串） | **0 / 0 / 0 / 0 / 0**（356,511 串）；digest.task 工具名子串 252→4（均为真实用户文本自身） |
| 不同 label 数 | 26,200 | 26,488 | 8,439 |

### 4.3 回放结论

- **B-1**：旧版复现 M6-2 现象（262 次复活、139 个 turn/end 后非 idle、tick 143/145、maxStates 145）；新版复活 **0**、turn/end 后非 idle **0**、ended 会话 tick **0**、maxStates 145→**11**，TTL 只淘汰 idle/aborted（2534/2），activeEvicted=0。结束态 `endedAt` 保留，注入不再清掉 endedAt，TTL 正常到期淘汰；`turn/start` 可正常重开（探针验证）。
- **H-3**：真实 user/message 309 条全部 `role=user` 且 `source.kind='user'`，全部写入 gist（309/309），落在 ended/no-state 的 0 条、缺 role 的 0 条；turn/end 非空 gist 从 741 个（user 仅 106，14.3%）变为 270 个（user 270，**100%**）；注入种类（time-context/runtime-context/agent-instructions/skill-catalog/agent-message/subagent-settled/agent-teams/ptc-mode/dsh-context-compression/dsh-rewind/compact-checkpoint/tool-jobs/goal/model-selection/yugoo-design/plugin:* 等）不再写入 gist。注意：无真实用户消息的 turn（自动/子代理轮）现在 task 为空（486/756），见 L-5。
- **H-2 / M-1**：run_code 内层工具可见，工具期快照 shell 占比 96.6%→74.6%，按时间 99.9%→33.3%；时间加权 other/subagent 较高主要来自长等待工具（ask_user_question/compress/wait_agent 等）与最后内层类别驻留（见 L-4）。内层名称映射修正按预期生效（ops_inspect_local_file→fs-read、list_agents→subagent、run_design_skill/todo_write/job_list/lysmor_push/create_goal/unlag_refresh→other 等）；外层 run_code 仍按设计暂标 shell（收到 PTC 前），故外层分布变化不大（shell 85.9%→85.9%，other 387→201、fs-write 63→56、fs-read 3140→3334）。
- **job/registered**：tool 期内 14,753 次（bash 12,151 / pwsh 2,602），全部到达时类别已是 shell（jobChanged=0），无一次误伤非 other/shell 类别（jobIgnoredOtherCat=0）；只读 kind、不读 label，回放 0 泄漏。作为无 PTC 信号时的 shell 兜底成立。
- **M-2**：25,496 call / 25,494 result，callId 全部可配对（稳定快照 matched=100%、unmatched=0、resultsWithoutOpen=0）；76 次 tool 期内连续 call 均按 pending 处理；回放首跑曾出现 1 次 unmatched（带 callId 的 result 落在另一 open call 上），随后两次复扫均为 0，且无法在文件 seq 顺序中复现（逐会话时间 0 倒挂、空 callId 0），判定为活跃会话追加时的瞬时读快照伪影，不是真实数据形态；即便如此新版兜底也未抛错/未泄漏。
- **M-4**：真实 S-22 样本 `63846881-c646-4fd3-b052-0eef944b4327` turn3 step46 run_code（45,869ms）：旧 label 379s→386s→398s→419s；新 label **1s→8s→20s→41s**；两版 `elapsedMs` 379887→419887、`silentMs` 1000→41000、tick payload 字段与数值完全一致（`{turn,step,elapsedMs,silentMs}`）。

## 5. 变异负控（3 组，真做、逐字节恢复、记 sha256）

基线 `src/turn/progress.js` sha256：`33207f26699905e16a89cbc869ca4f06092d98464a34eae350286f4708b2876d`。

| 组 | 变异 | 变异后 sha256 | `node --test tests/progress.test.mjs` | 独立探针 | 恢复校验 |
|---|---|---|---|---|---|
| a | 删除结束态总闸（顶部 ended 门 + user/message ended 返回），恢复旧式 user/message 把 idle/aborted 重置为 thinking | `be3825a0efb409a63f5a67fd00a62435b0903f73a9f0d705b67e61bedf5ae9c2` | 30 例 29 pass / **1 fail**：`not ok 26 B-1：turn/end 后注入 user/message 不复活…` | 6 pass / **4 fail**（B-1 结束态、B-1 aborted、B-1 TTL、M-2） | `33207f26…` 一致 |
| b | 禁用 `tool/ptc-dispatch-start` 分支（`if (false && …)`） | `f158d5b17502b5758dd7ffdc6a21bbebff3e86bb20a228d60f586dbae8cbdcaa` | 30 例 28 pass / **2 fail**：`not ok 28 H-2…`、`not ok 30 M-4…`（M-4 用例经 PTC 改类别到看文件，一并变红） | 8 pass / **2 fail**（H-2、M-4） | `33207f26…` 一致 |
| c | `isRealUserMessage` 放宽回只排 `plugin:`（恢复旧 role/source 过滤） | `9b82ea67ba0a6c2f4c6032404a4ca63a4e3df59ae31895402f82ec6726c0910a` | 30 例 29 pass / **1 fail**：`not ok 27 H-3…` | 9 pass / **1 fail**（H-3，首个 time-context） | `33207f26…` 一致 |

三组均满足「去掉修复 → 对应用例必须红」；恢复后当前文件 sha256 与基线逐字节一致（`.out/rev-m6-3/mutation-results.json`）。

## 6. 设计对照与问题清单

### 6.1 设计对照结论

- **M-4 标签语义（tool 秒数 vs turn elapsed）**：符合 S-22 与 §5.5。S-22「工具 41s｜观察｜文案持续计时」在真实样本上现在是 1s→41s，而不是 turn 起累计的 379s→419s；`elapsedMs` 仍是 turn elapsed（WorkFrame/§3.2 语义），`silentMs` 仍是 `now-lastFeedbackAt`，tick payload 不变。设计 §5.5 的 tool「{类别}… · 第 N 步 · Ns」未明说 Ns 归属，本次以 M6-2 M-4 建议落地为工具自身计时，建议在 §5.5/验收口径补一句「tool 的 Ns=当前工具已运行时长；thinking 的 Ns=turn elapsed」。残留小不一致：tool 期 `digest.elapsed` 仍为 turn elapsed，与 label 秒数不同源；工具结束瞬间 label 从工具秒数跳回 turn 秒数（如 41s→419s）——见 L-3。
- **H-2 嵌套并发未做栈是否可接受**：对当前真实数据可接受。348 会话回放中 `ptc-dispatch-start` 发生在多 pending 期间 **0 次**（whileMultiPending=0），稳定快照 rootCallId 不匹配 0 次；`tool/ptc-dispatch` 不离开 tool、不重置 startedAt 符合 M6-2 建议（「可保留嵌套栈/最后活跃子调用」）。但代码未按 rootCallId 过滤且不把 PTC 细化写回 `pendingTools`，并发场景存在潜在回退（R-1）与最后内层类别驻留（L-4），建议至少把细化类别同步到当前 pending 项或按 rootCallId 匹配。
- **job/registered 范围**：只读 kind、只在 tool 期、只把 other/shell 提升为 shell（kind 归类须为 shell）；不读 label/命令原文。真实回放 14,753 次全部在 shell 类别上（无变化、无误伤、无泄漏），定位为 PTC 信号缺失时的兜底是安全的。若未来出现「读文件期间注册后台 shell job」，按设计保持 fs-read 不被覆盖也合理。
- **无匹配 callId 的兜底**：当前逻辑在 callId 缺失**或给出但对不上**且 pending 非空时都会删最早 pending；另外 pending 为空时任何 tool/result（含 stray/多余 result）都会把 phase 置 thinking（在 streaming 期会打断「她在说」）。真实稳定快照 unmatched=0/resultsWithoutOpen=0，风险为潜在（R-2）；建议仅当 result 无 callId 时才回落「删最早」，带 callId 但对不上时忽略并计数。
- **role 缺失拒绝的兼容风险**：真实日志 4,641/4,641 条 user/message 均为顶层 `role:'user'`（无缺失），真实 user 306–309 条全带 role；无 source 旧 fixture 仍接受（顶层/嵌套）。因此拒绝 role 缺失对真实宿主零回归，仅影响无 role 的旧夹具（测试 test 8 已补 turn/start+role；旧测试无删除）。残余边界：source 为对象但无 kind/空 kind 会被当作「缺省」接受；`user-approval`/`working-directory` 等非 user kind 会被拒绝（不在任务列出的注入 kind 中，按白名单原则正确，若宿主把 user-approval 当真实用户输入需产品确认）——见 L-7。
- **frame 新增 toolElapsedMs 是否越界**：不越界到对外契约。SSE `work/state`/`work/progress`、`/turn/state` snapshot、`statePayload`、`tick.payload` 字段集合与数值语义均未变，且实测这些出口不含 `toolElapsedMs`/`goalGist`；`frame()` 本就是内部/测试缝对象（原已含 goalGist），新增字段仅在 phase=tool 时出现、供 `labelFor` 计算工具秒数，旧帧无该字段时回落 elapsedMs。设计 §3.2 WorkFrame 未列该字段，建议作为内部字段在头注释/设计注记即可（L-3）。

### 6.2 问题清单

#### blocker
无。

#### high
| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| **H-1** | `lib/turn/progress.js` 仍是旧版（680 行，无 PTC/无 isRealUserMessage/无 toolElapsedMs，sha `086c9d8c…`），而运行时入口 `package.json main/exports` 指向 `lib/index.js`；单测导入 `src/`，绿测不能证明部署物生效。该状态在 HEAD 即存在（m2-3b H-1 同性质），本轮并行改动均未 build。 | `src/turn/progress.js` sha `33207f26…` vs `lib/turn/progress.js` sha `086c9d8c…`；lib 文件 hasPtc=false/hasToolElapsed=false，680 行；git status 未显示 lib 修改。 | 主控在 M6 收尾统一执行 `cd dsh-plugin/lysmor-companion && node build.mjs`，核对 `src/` 与 `lib/` 对应文件 sha 一致后再做 M6-3 验收/部署。 |

#### medium
| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| **R-1** | H-2×M-2 交互：`tool/ptc-dispatch-start` 只改 `st.tool`，不更新 `pendingTools` 中对应项的 category，也不校验 `rootCallId` 是否属于当前 pending。并发调用时，另一个调用完成后回退到被细化过的调用会丢失 PTC 类别（回退为外层 run_code→shell）；不同 root 的 PTC 事件会覆盖当前最新调用的类别。 | pure probe 合成复现：c1 run_code→ptc read（fs-read），再 c2 subagent；c2 result 后 c1 类别变回 shell（期望 fs-read）。真实 348 会话回放 whileMultiPending=0、refinementLost=0、稳定快照 rootMismatch=0（未触发）。 | 在 `pendingTools` 项上保存/更新 refined category（按 rootCallId 匹配当前 callId 时），回退时取 refined；或明确文档化为已知限制并在 `tool/ptc-dispatch-start` 增加 rootCallId 校验（不匹配忽略）。 |
| **R-2** | 无匹配 callId 兜底偏宽：`tool/result` 即使带了 callId、只要在 pending 里找不到就删除最早 pending；pending 为空时多余/迟到 result 也会把 phase 置 thinking（例如 streaming 期）。 | 代码 line 551-554：`if (idx < 0 && pending.length > 0) idx = 0`；pure probe：pending [c1,c2] 收到 callId='stray' 的 result 会删掉 c1；streaming 期 `tool/result(callId:'ghost')` 把 phase 从 streaming 改为 thinking。真实稳定快照 unmatched=0/resultsWithoutOpen=0，无实害。 | 仅当 result 没有 callId 时才回落删最早；带 callId 但不匹配时忽略并计数/日志；pending 为空时 tool/result 不改变 phase（除非当前确为 tool）。 |

#### low
| ID | 问题 | 证据 | 建议 |
|---|---|---|---|
| **L-1** | M-1 精确表未覆盖驼峰复合名：`TodoWrite→fs-write`、`CreateGoal→fs-write`、`JobList→fs-read`、`ListAgents→fs-read`、`RunDesignSkill→shell`，与注释「驼峰归一」不符。真实工具名均为 snake_case，回放不受影响。 | pure probe 实测；`categorizeTool` 先查 lower/underscore 精确表，再拆词走 token 启发式，复合名因此落回旧误类。 | 先把驼峰拆词并 join('_') 后再查 TOOL_EXACT（或同时查 lower 与 underscore 形式的驼峰展开）。 |
| **L-2** | M-1 启发式边界：(a) fs-read 新增 token `file`/`inspect` 后，`file_write`/`file_edit` 因 token 顺序先命中 `file` 被判 fs-read（应为 fs-write）；(b) compact 后缀门槛≥5 后，4 字关键词后缀不再命中：`pdfread`/`githubfind`→other（旧版 fs-read/search），`filelist` 仍因前缀 `file` 命中 fs-read。真实工具名无此类。 | pure probe 实测。 | (a) 将 `file`/`inspect` 只用于复合精确映射或在 token 规则中后置/要求与 read 类词组合；(b) 对 4 字关键词保留后缀匹配但仅限足够长的 compact（或只对 sh/ls/rm 等短词收紧）。 |
| **L-3** | M-4 口径小不一致：tool 期 label 的 Ns 为工具自身时长，但 `digest.elapsed` 仍为 turn elapsed（同一时刻 UI 与 T/gate 看到不同秒数）；工具结束瞬间 label 秒数从工具时长跳回 turn 累计（真实 S-22：41s→约 420s）。 | 代码 `digest` 用 `frame.elapsedMs`；真实 S-22 回放与 probe。 | 设计 §5.5/验收口径注明 tool Ns=tool elapsed、thinking Ns=turn elapsed；若产品希望 T/闸门与 label 同源，再评估 digest.elapsed 是否改用 tool elapsed（本卡未改 digest 字段，保守正确）。 |
| **L-4** | H-2 无嵌套栈：`tool/ptc-dispatch` 结束后类别停留在最后内层工具，直到下一次 dispatch-start 或外层 result；无内层并发栈。真实回放 whileMultiPending=0、rootMismatch=0，当前数据可接受；但时间加权工具类别会被最后内层/长等待工具主导（other 34.3%、subagent 25.7%，快照口径 shell 74.6%）。 | 真实回放 toolTimePct vs snapshotToolPct；M6-2 建议允许保留最后活跃子调用。 | 可接受；如未来产品要更精确，可在 `tool/ptc-dispatch` 回退到外层类别或维护子调用栈（按 subCallId/rootCallId）。 |
| **L-5** | H-3 后无真实用户消息的 turn 的 `digest.task` 为空：turn/end 非空 741→270，空 15→486（约 64% 的 turn/end 为空）。这是诚实的（不再拿注入文本冒充任务），但 T/闸门在自动/子代理轮拿到的 task 为空。 | 真实回放 gistNonEmpty；`gate.js` 的 `digestTokens` 与 `say.js`/`digestTextFor` 对空 task 均安全（省略/空 token）。 | 产品/闸门确认可接受空 task；如需在自动轮展示目标，可另设字段（不要回退到注入文本）。 |
| **L-6** | `sessions()`/`GET /turn/state`（无 session）在 TTL（默认 300s）内仍列出已结束会话（idle/aborted）；m6-2 §7 曾建议「sessions() 不含已结束会话」。tick/1s 定时器对它们返回 null、不发 work/progress，无 B-1 风暴。 | 真实回放 endState total 6（2 idle ended + 4 active）；探针 W-B-1 all-states 含 ended idle。 | 当前实现与 M-1 TTL 设计一致，可接受；若产品不想在 all-states 看到已结束会话，可在 `/turn/state` 或 `sessions()` 过滤 ended（不影响 TTL 淘汰）。 |
| **L-7** | 兼容边界：(a) role 缺失/非 user 被拒（真实日志 0 缺失；旧夹具已适配）；(b) source 为对象但缺 kind 或空 kind 被当作缺省而接受；(c) `user-approval`/`working-directory` 等非 user kind 被拒（不在任务列出的注入清单中）。 | 真实日志 role/source 统计；pure probe role/source 边界。 | (a) 保持（H-3 明确要求）；(b) 如宿主保证 source.kind 必填，可改为「无 source 才兼容缺省，有 source 必须 kind='user'」；(c) 与产品确认 user-approval 是否应算真实用户目标。 |
| **L-8** | 重复/迟到 `turn/end` 在已结束态被总闸忽略，不再刷新 endedAt/reason（旧版会重设 endedAt）。属于「结束态冻结」的合理副作用，但会改变 TTL 起点与 reason 覆盖语义。 | pure probe 结束态忽略列表；代码 line 469-471 在 turn/end 分支之前。 | 可接受；在头注释注明「endedAt 取首次 turn/end；重复 turn/end 忽略」。 |

## 7. 测试记录

- **progress 单测**：`node --test tests/progress.test.mjs` → **30/30 pass**（多次运行一致，含变异恢复后）。
- **必跑目标集**（progress / events / events-sse / say-wiring / runtime-apply / m3-wiring）：首跑 108 例 **107 pass / 1 fail**，唯一红为 `m3-wiring.test.mjs:220 config：M3 gate/talk/progress 默认值齐全`（并行 M6-1 在 `config.js` 给 gate 默认加了 `reorderWindowMs: 300`，测试尚未同步）；审查末段复跑 **108/108 pass**（并行会话已补齐），progress 30/30。
- **全量 `node --test tests/`**：
  - 首跑：**838 tests / 831 pass / 6 fail / 1 skip**；6 个红均为并行 M6-1 文件：`playback-client.test.mjs`（t0 断言）、`m3-wiring.test.mjs`（reorderWindowMs 默认值）、`m5-wiring.test.mjs` ×2（u-<requestId> 幂等键）、`say-wiring.test.mjs`（M-1 X1 轮号重投）、`interjection-order.test.mjs`（客户端 u-<rid>/t0），无 progress 相关。
  - 末段复跑：**843 tests / 832 pass / 10 fail / 1 skip**；10 个红在 `bridge.test.mjs`×5、`workbench.test.mjs`×2、`protocol-held.test.mjs`×2、`section.test.mjs`×1，错误均为 `ECONNREFUSED (test stub)`/端点不可达——单进程 `tests/index.js` 下 `globalThis.fetch` stub 被并行会话新测试（`interjection-order.test.mjs:597` 等）污染所致；这 4 个文件单独运行全部通过（bridge 9/9、workbench 7/7、protocol-held 23/23、section 16/16），均与 progress 无关。
- 结论：progress 相关 30 例与目标集（并行修复后 108 例）全绿；全量红均为并行会话瞬时/跨文件污染，不是 M6-3 回归。

## 8. 复现工件（`.out/rev-m6-3/`，未提交）

| 文件 | 用途 |
|---|---|
| `probe-pure.mjs` | 独立纯投影器探针（10 组断言，含 M-1 边界与 R-1/R-2 合成复现） |
| `probe-wire.mjs` | 真 apply index.js 的 session/event/SSE/`/turn/state`/1s 定时器探针（6 组） |
| `replay.mjs`、`replay-summary.json`、`replay-stdout.txt` | 348 会话真实日志旧/新同快照回放与对比数字 |
| `progress-old.mjs` | `git show HEAD:…/progress.js` 旧版副本 |
| `analyze.mjs`、`analyze-out.txt`、`anomaly2.mjs`、`anomaly2-out.txt`、`check-order.mjs`、`find-unmatched.mjs`、`s22.mjs`、`probe-shapes.mjs`、`probe-user-order.mjs` | 真实事件形状/用户来源/工具映射/时间顺序/callId 异常/S-22 精确仿真 |
| `mutation-results.json`、`full-test.log`、`full-test2.log` | 变异负控记录与全量测试日志 |

## 9. 最终判定

**pass（附条件：主控统一 `node build.mjs` 重建 `lib/` 后再部署/验收）**。无 blocker；六项修复在源码、独立探针、真接线、真实日志回放与变异负控上均闭环。high H-1 是构建产物滞后（与 m2-3b 同性质）；medium R-1/R-2 是并发/兜底潜在问题，真实 348 会话未触发，建议后续卡或顺手修；low L-1..L-8 为归一化边界、口径注记与兼容确认，不阻塞本卡。
