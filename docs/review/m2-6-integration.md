# M2 阶段集成审查（M2-6）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m2-6（独立于 M2-1..M2-5 实现者）
- 日期：2026-12-17（Asia/Shanghai）
- 审查对象：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion` 最终态（lib 已重建）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.3、§3.5、§3.7（M2 修订线格式）、§3.9、§5.2、§5.5、§6 F-12/F-27、§7.1 M2、§8 S-03/S-04/S-05/S-21/S-22/S-23、§8.3
- 前置报告：`docs/review/m2-1b-vis.md`、`m2-2c-splitter.md`、`m2-3b-progress.md`、`m2-4b-speech.md`、`m2-5-client.md`、`v4-progress.md`
- 本审查工件：`.out/rev-m2-6/probe.mjs`（独立集成探针，58 checks）、`probe-output.txt`、`probe-results.json`；`probe-m1.mjs`（M1 回归 + 实际 SSE utterance 白名单，9 checks）、`probe-m1-output.txt`、`probe-m1-results.json`；`mut-a/`、`mut-b/`（隔离变异副本）及 `mut-a-tests.txt`、`mut-a-probe.txt`、`mut-b-tests.txt`、`mut-b-probe.txt`
- 硬约束执行：未改 `src/`、`tests/`、`lib/`、其它 `docs/`（仅新增本报告）；未提交 git。变异全部在 `.out/rev-m2-6/mut-*` 隔离副本执行并从原文件恢复并校验 sha256；工作树 `src/shared/events.js`、`src/index.js` 前后 sha 不变。

## 0. 结论

**needs_revision（功能验收通过；仅 1 项 high 回滚开关缺口须在 M2 关账前修复）**

- 功能与跨模块契约：**通过**。独立集成探针 **58/58** 通过，M1 回归探针 **9/9** 通过；全量 `node --test tests/` 实际 **415 tests / 414 pass / 1 skip / 0 fail**，exit 0；`src/` 与 `lib/` 27 文件逐文件 sha256 **0 drift**；`package.json` `main`/`exports` 均指向 `lib/`。
- S-03/S-04/S-05/S-21/S-22/S-23 在独立探针中全部**实测通过**（真实 `src/index.js` `apply`、真实路由/监听/定时器、真实 `eventBus`+`createSseHandler`+`encodeSse`、真实 `/voice/queue`/`/voice/played`/`/turn/state`/`/voice/events`；客户端为真实 `src/client.js` 切片的 node:vm 执行 + 真实 SSE 帧/真实轮询响应）。
- 真实宿主、真实浏览器 WebAudio/EventSource、真机 TTS/ASR 音频端到端仍未执行，列为 **deferred 验证缺口**（见 §9）。
- **唯一必须修（H-1，high）**：§7.1 M2 的回滚开关未真正落地——`playback.concurrency` 配置不存在；客户端 `TTS_CONCURRENCY=2` 硬编码且不读服务端配置；`voice.tts.concurrency` 虽可配置但无消费者；`voice.graceMs` 仅首句投机窗口，不能关闭 M2 新 vis/切句流式或退回「整轮静音 + 串行 TTS」。详见 §7/§8。按任务「high 必须修」口径，M2 暂不可关账，修完 H-1 并复跑基线/探针后可 pass 进入 M3。

## 1. 基线实测

### 1.1 测试与构建

| 项 | 实际结果 | 说明/证据 |
|---|---|---|
| `cd dsh-plugin/lysmor-companion && node --test tests/` | **tests 415 / pass 414 / fail 0 / cancelled 0 / skipped 1 / todo 0**，exit 0，duration ~35.94s | 与预期一致；唯一 skip 为既有环境型用例 `集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）`（未设置环境变量） |
| `src/` ↔ `lib/` | src 27 文件 / lib 27 文件，逐文件 sha256 **27/27 MATCH，0 drift，0 missing，0 extra** | PowerShell `Get-FileHash -Algorithm SHA256` 递归比对 |
| `package.json` | `main: lib/index.js`；`exports["."]: ./lib/index.js`；`exports["./client"].default: ./lib/client.js` | 入口均指向 `lib/` |

关键文件最终 sha256（与 M2-4b 最终快照的 27 文件逐字节一致）：

| 文件 | 行数 | sha256（src = lib） |
|---|---:|---|
| `src/turn/vis.js` | 387 | `92c46b48fcba23beb969697c16d4cfcde37515d67a51cd26cfceba8b3e1c66226` |
| `src/speech/splitter.js` | 557（任务描述约 558；实测 557） | `2ddd147f15bc4a23dce15927d6fe8a505222b10c93e835ff8002f213784f7065` |
| `src/turn/progress.js` | 679 | `086c9d8c4d44b29c4ca469e348c443c6430cd89fb99bfa0459f4f66f94890039` |
| `src/index.js` | 3726（任务描述约 3725；实测 3726） | `a0b5ff7252bd5920626ba5642d694e21b20fb57e635e2155c81f4782d59433b3` |
| `src/config.js` | 537 | `5933d4445a72f090d2ea90c30a1e41774dac555a5bb7771628a5bc16ce783df2` |
| `src/voice.js` | 630 | `d7997b4e90754e5d1e10896250850f7f44d5ca81ec67f0a64ff6f86690ebe861` |
| `src/client.js` | 3534 | `d8e81fd0890d59ce41f1d9fe74cb570c37f96643f74efaf2ed42b150a432f01f` |
| `src/shared/events.js` | 212 | `e5078be1b56915f4b689282a2fad11265852421fb636ba52ee9dd6d591c469a6` |

## 2. M2-1..M2-5 汇总

| 子项 | 交付/最终态 | 前置审查结论 | 本轮核对 | 状态 |
|---|---|---|---|---|
| M2-1 可见性判定 | `src/turn/vis.js`（387 行，24 测试）；`classifyTurnSpeech` 已接入 `index.js` turn-stopping 与 writebackTurn | rev-m2-1b **pass（关账）**；H-1 尾部悬空 tool/call、M-1 sentenceId 去重已关闭 | 全量测试 24/24 通过；S-03/S-04/S-05 集成实测 final/commentary/rememberedText 行为正确 | pass |
| M2-2 切句与 think | `src/speech/splitter.js`（557 行，35 测试）；`splitForSpeech` 已接入流式与轮末 | rev-m2-2c **pass（关账）** | 全量测试 35/35 通过；S-03/S-04/S-23 队列切句、Markdown/think 去重路径通过 | pass |
| M2-3 进度投影 | `src/turn/progress.js`（679 行，24 测试）；`progressProjector` + 1s 定时器 + `/turn/state` + SSE `work/state`/`work/progress` | rev-m2-3b **pass（关账）** | 全量测试 24/24 通过；S-21 十项、S-22 六项、S-23 轮询实测通过；payload 无工具名/参数/结果 | pass（残余见 §8） |
| M2-4 服务端朗读接线 | `src/index.js`（3726 行，speech-wiring 28 例）；`config.js`/`voice.js`/`events.js` | rev-m2-4b **pass**（附 L-4 low 与 O-1 观察） | 全量 28/28 通过；S-03/S-04/S-05 独立探针全部通过；L-4/O-1 仍存在（§8/§10） | pass（附遗留） |
| M2-5 客户端播放/呼叫条/轮询 | `src/client.js`（3534 行，playback-client 16 例） | rev-m2-5 **pass（关账）**；早前 B-1 SSE 信封/B-2 lib 漂移已关闭 | 全量 16/16 通过；本轮 S-21 真实帧解析、S-23 断线轮询/重连/去重实测通过；M-1..M-6 遗留未修（§10） | pass（附遗留） |

## 3. S-03/S-04/S-05/S-21/S-22/S-23 对照表

| 场景 | 设计期望 | 独立探针实测 | 判定 |
|---|---|---|---|
| **S-03 纯文本轮** | 流式 text-delta 多句 → 仅 final/已播进 `/voice/queue`（无 commentary 重复）；轮末 final 念一次；写回 outbox assistant 含 final；`speech/queued` 无正文 | 3 句流式入队，队列文本与 `splitForSpeech(final:true)` 三片完全一致且仅一份；sentenceId `s-3-1..3` 唯一；items 字段齐（id/seq/lane/kind/turn/sentenceId/text/chars）；`speech/queued` 3 条、payload 严格 `{id,lane,kind,seq,chars}`、无正文；`work/final {turn:3,chars}`；outbox assistant 含完整 final 一次；重复 turn-stopping 不追加 | **实测通过**（S03.1–7） |
| **S-04 文本→工具→文本** | 流式旁白入队后 tool-call-delta 立即 cut（`/voice/queue` 出现 `cut:true` 且之后无 text）；tool/result 后新 attempt final 流式入队（sentenceId 不与旁白冲突）；轮末只念 tool 之后 final、旁白不重念；写回 = 已播 ∪ final（未播旁白不进写回） | 旁白 `s-5-1` 入队；tool-call-delta 后队列立即仅 `{cut:true}`，旧 attempt 后续 text-delta/end 不再入队；`speech/cut` 1 条 payload `{lane,sentenceId:'s-5-1',offsetChars:0}`；新 attempt final 流式入队 `s-5-2`/`s-5-3`；轮末队列仍仅 final 两句、`speech/queued` 总 3 条（旁白 1 + final 2）；未播旁白不在 outbox，assistant=final；另测已播旁白整句回报（`/voice/played`）后写回=旁白+final 各一次且顺序正确；SSE 不含工具名/参数/结果 | **实测通过**（S04.1–9、S04b.1–4）；真机音频 deferred |
| **S-05 工具→无收尾** | 全程无 TTS（`/voice/queue` 无新 text 条目）；completed 轮写回跳过（outbox 无该轮记录）；aborted 轮仍写回 `source='stop'` | 含工具前 commentary 的 completed 轮：队列无 text、`speech/queued`=0、无 `work/final`、outbox 无该轮记录；aborted 工具轮无 final：outbox 存在 `source='stop'`、user 正确、无 TTS text | **实测通过**（S05.1–3、S05a.1–2） |
| **S-21 3 步工具轮** | tool/call 后 work/state 同步（phase=tool、category fs-read/shell、step 递增），label「看文件… · 第 1 步」「跑命令… · 第 2 步」；SSE 帧完整信封且无工具名/参数/结果；客户端 HER_WORK 解析真实帧更新 HER_UI.work | 真实 session/event 驱动三步 read_file→bash→write_file：work/state 序列 `[fs-read,1]→[shell,2]→[fs-write,3]`、phase=tool、turn=4；`/turn/state` label 分别含「看文件… · 第 1 步 · 0s」「跑命令… · 第 2 步 · 0s」「写文件… · 第 3 步 · 0s」；每条真实 SSE 帧 data 为完整 LyEvent 信封（v/seq/id/ts/session/lane/type/payload）且 event==type、id==id、id 形如 `work:N`；原始帧与 `/turn/state` 无工具名/路径/参数/结果；客户端 VM 用真实帧更新 HER_UI.work（final phase=tool shell step=2 turn=9），callPhase 保持 listening，speaking 优先逻辑正确 | **实测通过**（S21.1–10、S23.2） |
| **S-22 工具 41s** | 注入时钟/now 推进 → work/progress 每秒（≥1s 节流）带 elapsedMs/silentMs，label 秒数增长；silentMs 持续增长；静默占比（每秒都有 progress 帧） | 捕获真实 1000ms progressTimer 回调 + 注入 now；tool/call(bash, step2) 后逐秒推进 41 次：`work/progress` 41 帧（每秒 1 帧，0 漏拍，payload 严格 `{turn,step,elapsedMs,silentMs}`，turn=9/step=2）；elapsedMs=1000..41000 严格递增，silentMs=1000..41000 持续增长；`/turn/state` label 0s→41s 且保持「跑命令… · 第 2 步 · Ns」，silentMs=41000；静默占比按每秒有帧计 0 漏（100% 覆盖） | **实测通过**（S22.1–6；为注入时钟+真定时器回调，未真实墙钟等 41s；真机/回放长工具 deferred） |
| **S-23 播放中 SSE 断线** | EventSource onerror → 关闭源、3s 轮询 `/turn/state?session=` 继续更新 HER_UI.work、5s 重连、onopen 停轮询；重连后不重复播（SPEECH seen/_id 去重；speech/queued 不触发播放） | 客户端真实切片 VM：连接 `/voice/events?session=s-m26-22`；喂入真实 encodeSse `work/state` 帧更新 work；播放入队真实 queue item 触发 /voice/stream 并创建 AudioBufferSource；onerror 关闭 EventSource、启动 3000ms 轮询 + 5000ms 重连；立即 poll 调用**真实服务端路由** `/turn/state?session=` 得到 phase=tool/shell/step2/elapsedMs=41000/silentMs=41000 并写入 HER_UI.work（播放中 herCallLabel 保持「她在说」优先，底层 work 已更新）；+3s 第二次 poll；+2s 新建 EventSource；onopen 后 15s 内不再 poll 且清除 3000/5000 定时器；重连后真实 `speech/queued` 帧只更新 speechQueued、不发新请求/不新增 source；重复 `_id` 入队被 seen 去重；句末 POST /voice/played 含完整 body；播放结束后呼叫条显示更新后的工具 label（秒数 ≥41）；close 清理 ES/定时器/work | **实测通过**（S23.1–16）；真实浏览器 EventSource/WebAudio 听觉/网络层 deferred |

## 4. 独立探针结果

### 4.1 方法与隔离

- `probe.mjs` 是审查者自写脚本，不依赖作者测试断言：子进程启动即设 `LYSMOR_COMPANION_DIR=<mkdtemp>` 并写入独立 `config.json`/`session-state.json`（规避 `config.js` 首次 import 固化 CONFIG_DIR），`globalThis.fetch` 置为 ECONNREFUSED stub；真加载 `src/index.js`（带 query 避免模块缓存）并调用真实 `apply(makeFakeCtx(...))`；假 agent/session 提供 `ownEvents()` 与真实 `ctx.emit` 监听；通过真实路由 `/__lysmor-companion/...` 调 `/voice/queue`、`/voice/played`、`/voice/session-mode`、`/turn/state`、`/voice/events`；SSE 帧经真实 `createEventBus`+`createSseHandler`+`encodeSse` 写入真实路由响应后解析；客户端使用 `src/client.js` 的 `SPEECH`/`HER_WORK`/`herCallLabel` 真实代码切片在 `node:vm` 执行，配假 AudioContext/EventSource/注入时钟，其中 `/turn/state` 轮询回调真实服务端路由，SSE 帧使用服务端真实输出；S-22 用捕获的真实 1000ms 定时器回调 + 注入 `Date.now` 推进 41 秒。
- 结果：**total 58 / pass 58 / fail 0**（`.out/rev-m2-6/probe-results.json`、`probe-output.txt`）。
- 另一路 `probe-m1.mjs`：同法真 apply + 假 agent（记录/校验 cancel 两参、UserMessage 四字段、inbox 数组形状），真路由测试 M1 回归与 utterance SSE 白名单，结果 **total 9 / pass 9 / fail 0**（`probe-m1-results.json`）。

### 4.2 分组统计

| 分组 | checks | pass | 覆盖摘要 |
|---|---:|---:|---|
| S-03 纯文本轮 | 7 | 7 | 流式多句/去重/sentenceId/字段/事件白名单/outbox/work-final/重复收口 |
| S-04 文本→工具→文本 | 9 | 9 | 旁白入队→cut→无后续 text/final 新 attempt 唯一序号/轮末不重念/事件无正文/写回排除未播旁白/无工具泄漏 |
| S-04b 已播旁白 ∪ final | 4 | 4 | 队列/played 路由/写回顺序与去重/played 不发 speech-cut |
| S-05 工具→无收尾 | 3 | 3 | 含工具前旁白：无 TTS、无 work/final、completed 写回跳过 |
| S-05a 中止工具轮 | 2 | 2 | aborted 无 final 仍写回 source=stop；无 TTS |
| S-21 三步工具轮 + 信封 | 10 | 10 | work/state、label、信封、无泄漏、payload 白名单、客户端真实帧解析 |
| S-22 工具 41s | 6 | 6 | 41 帧每秒、elapsed/silent 增长、payload 白名单、label 增长、静默覆盖 |
| S-23 断线/重连/去重 | 17 | 17 | URL/真实帧/轮询真实响应/3s/5s/onopen 停轮询/重连不重播/played 回报/标签/清理 |
| **合计** | **58** | **58** | exit 0 |
| M1 回归 + utterance SSE | 9 | 9 | say stop/work/steer、turnBefore expired、gate 409、bargeCancels 默认/恢复/显式 false、中止写回 source=stop、数组 inbox 补唤醒、utterance/* 实际 SSE 白名单 |

### 4.3 关键实测值摘录

- S-04：`/voice/queue` 在 tool-call-delta 后为 `[{"cut":true,...}]`；随后队列文本 `s-5-2/s-5-3`，`speech/queued` 3 条；outbox assistant 为 tool 后 final（无「我先看看…」）；已播变体 outbox 为 `已播旁白\n最终答复`。
- S-05：含 commentary `m7a` 的 completed 工具轮 `queue texts=[]`、`speech/queued=0`、`work/final=0`、outbox 无 `sid/turn=7`；aborted 轮 outbox `source='stop'`。
- S-21：三步 work/state tool payload 顺序 `[['fs-read',1],['shell',2],['fs-write',3]]`；`/turn/state` label `看文件… · 第 1 步 · 0s` / `跑命令… · 第 2 步 · 0s` / `写文件… · 第 3 步 · 0s`。
- S-22：progress 首帧 `{turn:9,step:2,elapsedMs:1000,silentMs:1000}`，末帧 `{...,elapsedMs:41000,silentMs:41000}`；每秒钟恰 1 帧。
- S-23：onerror 时 `closed=true`、timers 含 3000/5000；立即 poll 后 work=`{phase:'tool',category:'shell',step:2,turn:9,elapsedMs:41000,silentMs:41000}`；+3s 第 2 次 poll；+5s 新 EventSource；onopen 后 15s 内 poll 计数不增；重连 `speech/queued` 帧 `requests=1/sources 不变`；重复 queue item `requests=1`；句末 played body 含 `session/lane/sentenceId/offsetChars=chars/at`；close 后 timers=0、work=null、sid=''。
- M1：`/voice/say` stop→`cancel({kind:'user'},{keepInbox:true})`；work→`steer` 带 `source.kind='plugin:dsh-lysmor-companion'`；turnBefore 不匹配→`result:'expired'`、0 次 agent 调用；`gate.enabled=false`→409 `GATE_DISABLED`；`interrupt.bargeCancels` 默认 false 不 cancel、true 恢复 cancel、显式 `cancel:false` 优先；`turn/end(aborted)` + inbox `{nextStep:[obj],nextTurn:[]}`→outbox `source=stop` 且 `followup` 恰 1 次；utterance/routed/admitted 实际 SSE 帧 payload 仅白名单键且无用户正文。

## 5. 跨模块契约核对表

| 契约 | 服务端 | 客户端 | 实测/结论 |
|---|---|---|---|
| `GET /voice/queue?session=` item | `index.js:737-747` 入队 `{id,seq,lane:'work',kind:'final',turn,sentenceId,text,chars:text.length,at}`；`:2913-2926` 按 `init=1` 只给 cursor，`since` 过滤；`cutSpeech` 写 `{id,seq,cut:true,at}` | `client.js:3422-3439` watcher：cut→`SPEECH.stop()`；text item→`SPEECH.meta({_id:item.id,sentenceId,lane,turn,seq,session,chars})`+`SPEECH.enqueue({text,_id})` | **匹配**（S03.3/S04.5/S23.4/S23.14）。额外 `at` 客户端忽略；`meta.chars` 在 `SPEECH.enqueue` 未读取（`client.js:2158` 只用 body.chars 或 text.length，当前口径相等；L-1） |
| `POST /voice/played` body ↔ handler | `index.js:2933-2981` 读 session（缺 400）、lane（仅 'talk' 否则 work）、sentenceId、offsetChars（夹 0..1e6）、可选 itemId；`at` 忽略，快照 updatedAt 服务端生成；只更新快照/已播账本，不发 speech/cut；按 queuedBySession 找 turn/text；lane=work 且 offset>0 才记账 | `client.js:1806-1819` 发 `{session,lane:'work',sentenceId,offsetChars,at}`，失败静默；句末 force 满 chars；stop 强制 partial | **匹配（work lane）**（S04b.2/3/4、S23.15）。客户端 lane 恒 work（M-5），talk lane 接入前须改；服务端不消费 `at` 可接受 |
| `GET /voice/events` SSE 帧 ↔ 客户端解析/会话过滤 | `shared/events.js:124-131` `id: lane:seq` / `event: type` / `data: JSON.stringify(完整 LyEvent 信封)`；`createSseHandler` 订阅 bus 写帧，心跳/重连、上限 8、256KB 背压 | `client.js:2240-2265` `handleSse` JSON.parse data，读 `msg.session/type/payload`；`handleMessage` 当 `msg.session != null && String(msg.session)!==String(st.sid)` 丢弃；监听五类事件 | **匹配**（S21.6、S23.2、S23.13；真实帧 event==信封 type、id==信封 id）。服务端广播全量、客户端过滤；客户端重连不带 Last-Event-ID（M-6） |
| `GET /turn/state?session=` ↔ `applyPollState` | `index.js:2840-2863` 返回 `{ok:true,at,state: snapshot}`（session/phase/label/elapsedMs/silentMs/turn?/step?/category?）；无 sid 返回 states[] | `client.js:2275-2306` 读 `d.ok/d.state`（兼容 states[]），映射 phase/category/step/turn/elapsedMs/silentMs，at 用本地 Date.now | **匹配**（S23.7 真实路由响应写入 work；label 客户端自行由 herCallLabel 拼，不依赖服务端 label；无鉴权为既有设计） |
| `POST /voice/say` turnBefore ↔ `say()` | `index.js:3006-3011` 仅有限数字 turnBefore 透传；`turn/say.js` `hasTurnBefore` 判 expectedTurn，不匹配 admission expired；缺省回落当前轮 | `client.js:2945-2962` deliverText 有限数字进 body；`2996` 录音 onstop 提交 ASR 前取 `HER_WORK.currentTurn()` | **基本匹配**（M1 probe M1.3；M3/M2-5 M-3：显式非数字/起点 null 时 deliverText 仍回落投递时 currentTurn，可能掩盖 expired；录音路径已补起点采集） |
| `POST /turn/interrupt` ↔ barge 回滚 | `index.js:3024-3058`：body.cancel 显式布尔优先；缺省由 `interrupt.bargeCancels`（默认 false）决定；cancel 调 `agent.cancel({kind:'user'},{keepInbox:true})` | `client.js:2415-2419` reportInterrupt 对 barge commit 传 `{cancel:false}` | **现状匹配**（M1 probe 1.5–1.7）；新客户端恒显式 false，`bargeCancels:true` 不能恢复新客户端的旧 barge cancel（M1-4-M-2 遗留） |
| SSE payload 白名单（实际 encodeSse 输出） | `sanitizePayload` 另有键名黑名单/值白名单；以下为实际观测 | 客户端只消费所需字段 | 实测：`speech/queued`=`[chars,id,kind,lane,seq]`；`speech/cut`=`[lane,offsetChars,sentenceId]`；`work/final`=`[chars,turn]`；`work/state`=`[phase,turn?,step?,category?,elapsedMs]`；`work/progress`=`[elapsedMs,silentMs,step,turn]`；`utterance/routed`=`[confidence,id,latencyMs,level?,route,source,why]`；`utterance/admitted`=`[fallback?,id,result,route,turnBefore?,...]`（result 仅 admission 枚举）。原始帧无助手正文/思考/工具名/参数/路径/结果/用户正文（S03.4/S04.4/S04.7/S04.9/S21.7/S22.3/M1.9） |
| 构建产物 | `package.json` main/exports → `lib/`；src↔lib 27/27 sha 一致 | — | **匹配**（0 drift） |

## 6. 变异负控记录（真做、隔离副本、恢复并校验 sha）

方法与隔离：复制 `src/`+`tests/`+`package.json` 到 `.out/rev-m2-6/mut-a/dsh-plugin/lysmor-companion` 与 `mut-b/...`，在副本内改源码、跑测试/探针，结束后从工作树原文件恢复副本并核对 sha；工作树 `src/` 未写入。

| 组 | 变异（副本） | 原始 sha256 | 变异后 sha256 | 作者测试结果（副本） | 独立探针结果（副本） | 恢复后 sha256 | 结论/缺口 |
|---|---|---|---|---|---|---|---|
| **a** | `src/shared/events.js` `encodeSse` 的 `JSON.stringify(e)` → `JSON.stringify(e.payload)`（只发 payload） | `E5078BE1B56915F4B689282A2FAD11265852421FB636BA52EE9DD6D591C469A6` | `710D7C7AE9CCCAAAB3CC8501C8087B4725790CDDB0FDDF5E160575F7B12575AD` | `node --test tests/events.test.mjs tests/events-sse.test.mjs tests/playback-client.test.mjs`：**38 tests / 35 pass / 3 fail**，exit 1；红：events.test「encodeSse…」1 例、events-sse「续传命中」「续传未命中…resync」2 例；**playback-client 16/16 仍绿** | exit 1：真实 SSE 帧 data 不再含完整信封/session，探针在 S03.4 解析 `f.json.payload` 处即失败（信封断言红） | `E5078BE1…`（与基线一致，工作树同 sha） | **真红，无缺口（核心契约）**；但 `playback-client.test` 对真实线格式仍无判别力（L-4 测试缺口延续），依赖 events/events-sse + 集成探针兜底 |
| **b** | `src/index.js` turn-stopping 与 writebackTurn 中 classifyTurnSpeech 之后追加旧口径「取最后一条 assistant 原文为 final（无视 tool barrier）」覆盖 `vis.final` | `A0B5FF7252BD5920626BA5642D694E21B20FB57E635E2155C81F4782D59433B3` | `03D7690B04A16F805AEC3A2252F58211E0F569E19F73DA079EF2C6104090AD7A` | `node --test tests/speech-wiring.test.mjs`：**28/28 pass / 0 fail**，exit 0（现有 S-04/S-05 用例未杀死该变异） | exit 1：**58 / 55 pass / 3 fail** —— `S05.1` 工具→无收尾队列出现 commentary text；`S05.2` outbox 出现该轮记录；`S05.3` 发出 `work/final`。S-04 断言未红（55 pass 含全部 S-04） | `A0B5FF72…`（与基线一致，工作树同 sha） | **独立探针真红（S-05 杀死变异），但记两处缺口**：① 作者 `speech-wiring.test` 场景 S-05 未放入工具前 commentary，因而 28/28 假绿；② S-04 现行断言集合在「post-tool final 已作为 assistant/message 事件存在」时对 barrier 删除不敏感（最后一条 assistant 本就是 final），判别场景是 S-05/工具前旁白。未改测试 |

## 7. 回滚开关核对

| 开关 | 现状 | 实测/证据 | 结论 |
|---|---|---|---|
| `gate.enabled` | `config.js:39` 默认 true；`index.js:2993-2996` false→/voice/say 409 `GATE_DISABLED`；客户端 deliverText 非 ok 回退旧输入框提交 | M1 探针 M1.4：409 且零 agent 调用；全量 say-wiring 通过 | **成立**（M1 回滚可用） |
| `interrupt.bargeCancels` | `config.js:40` 默认 false；`index.js:3044-3047` 仅 body.cancel 非布尔时采用；显式布尔优先 | M1 探针 M1.5–1.7：默认不 cancel；true 恢复 `cancel(cause,{keepInbox:true})`；显式 false 优先 | **成立（服务端/旧客户端口径）**；新客户端恒传 `cancel:false`，因此 `bargeCancels:true` 无法恢复新客户端的旧 barge cancel（M1-4-M-2 遗留，见 §10） |
| `voice.graceMs` | `config.js:56` 默认 200，归一夹取 [0,5000]（`:124`）；`resolveVoice` 透传；`index.js:659-667` env `LYSMOR_SPEECH_GRACE_MS` 优先；仅作为首句投机窗口（`pushSentences` `index.js:770-787`） | 全量 config/speech-wiring 测试通过；`index.js` 无「关闭流式切句/恢复旧判定」分支 | **仅调参，不是 §7.1 回滚开关**；不能关回「整轮静音 + 串行 TTS」 |
| `playback.concurrency` | **不存在**（`config.js`/`voice.js` 无此配置键；grep 全 src 无）；客户端 `client.js:1747` `var TTS_CONCURRENCY = 2` 硬编码；客户端不读取服务端配置 | 代码静态核对；客户端仅 UI 调 `/config` 表单，播放并发常量不来自配置 | **缺失**；无法通过开关退回串行 TTS |
| `voice.tts.concurrency` | `config.js:70` 默认 2，归一夹取 [1,4]（`:128`）；`voice.js:116/165` 透传；**全 src 无其它消费者**（TTS 调度/客户端均不用） | 全量 speech-wiring config 断言通过（仅字段存取）；grep 仅 config/voice.js 命中 | **可配但无效**（dead config），不能充当回滚开关 |

**回滚结论**：M2 的 §7.1 要求「开关 `voice.graceMs`、`playback.concurrency`；回滚条件：关回『整轮静音 + 串行 TTS』」**未满足**。当前无法在不改代码/不回退版本的情况下关闭 M2 新朗读行为或把客户端播放退回串行。记为 **H-1（high，必须 M2 内修）**。

## 8. 问题清单

### blocker
- 无。

### high
- **H-1 M2 回滚开关/回滚路径未落地（§7.1）**：`playback.concurrency` 配置缺失；`client.js:1747` `TTS_CONCURRENCY=2` 硬编码且客户端不读配置；`voice.tts.concurrency` 可配无消费者；`voice.graceMs` 仅首句 grace，无法关闭 M2 vis/切句流式或退回「整轮静音 + 串行 TTS」。影响：真实浏览器音频/性能回归时无法按设计开关回滚，只能回退代码版本；M2 关账前必须补可操作的回滚路径（至少新增并下发/读取播放并发配置且支持并发=1 串行；提供能退回旧朗读/静音行为的开关或明确版本回退配方，并补配置/行为测试）。

### medium（含 M2-5 带入遗留）
| ID | 问题 | 证据/影响 | 处置建议 |
|---|---|---|---|
| **M2-6-M-1 / O-1** | 写回 outbox 的 assistant 仍是 raw final（含 Markdown 标记或开头 `<think>…</think>` 思考正文）；`vis.js` 按契约不剥离，`index.js:1200-1201` 直接使用 `vis.rememberedText` | m2-4b 实测 outbox assistant 保留 `**记得带伞**` 与 `<think>秘密推理过程</think>…`；本轮代码 hash 未变，仍成立。风险：思考正文/Markdown 标记进入鱼脑记忆/outbox；若产品口径只要求朗读前清理则可接受 | 需主控/产品裁定是否硬验收；建议在 M3 记忆写入前统一写回清理口径（或明确接受 raw），补回归 |
| **M2-5-M-1** | 并发预取/顺序边界：`SPEECH.pumpSchedule` 只对已入队 items 取最小 seq，无低水位等待；watcher 每 400ms 发一次 poll 且不串行，响应可乱序；cut/stop 无 cut epoch，cut 前 in-flight `/voice/queue` 响应可在 stop 后把旧 commentary 重新 enqueue 并在新 gen 播出 | `client.js:3422-3444`、`:1915-1935`、`:2134-2169`；m2-5 报告已复现（VM 3.6、c2/探针风险）。影响：真实网络抖动下可能出现旧旁白短暂重播/高 seq 先播；本轮 S-04/S-23 无并发 poll 注入，未覆盖该竞态 | medium 可带入 M3，但建议优先修（轮询 in-flight 串行化/代际丢弃、cut epoch、按 lane 低水位）；在真机/压力前必须补动态测试 |
| **M2-5-M-2** | 挂起 fetch 无超时：`/voice/stream` 与 `/turn/state` 轮询 fetch 永不 settle；`startFetch` 只在 stop 时 abort；`pollBusy` 挂起后永久跳过后续轮询；items 无上限 | `client.js:1994-2060`、`:2295-2306`；m2-5 报告 VM 6.23。影响：两条 TTS 流挂死即阻塞全部后续句子且轮询停止 | medium 带入 M3；加 AbortController 超时（15–30s）、items 上限并补挂起测试；真实弱网验证 |
| **M2-5-M-3** | `deliverText` 对显式非数字/已记录 null 的 turnBefore 回落到投递时 `HER_WORK.currentTurn()`，可能把 ASR 起点轮号换成新轮，绕过 expired 判定 | `client.js:2960-2962`、`:2996`；m2-5 报告 VM 8.5。当前录音路径已取起点，但 null/非数字仍回落 | medium 带入 M3；区分「未传参」与「显式非法/已记录」；修后补动态测试 |
| **M2-5-M-4** | 生命周期清理缺口：SPEECH 是全局单例，切会话/组件卸载/HER_WORK.close/endCall 不停止音频、不清 seen/items；HerDock 只有 unSp/stopVad/stopDelivery；endCall 后仍 bound 不再自动 open 进度订阅 | `client.js:2877-2881`、`:3444`、`:2376`、`:3106`；m2-5 报告 §7 | medium 带入 M3；统一生命周期清理（关闭/切 sid 时 SPEECH.stop + 清 seen/items；修 endCall 后订阅状态），真实浏览器验证 |
| **M2-5-M-5** | lane 硬编码/忽略：`postPlayed` 恒 `lane:'work'`；`speech/cut` 收到任何会话内 cut 都 `SPEECH.stop()`，忽略 payload.lane/sentenceId/offsetChars | `client.js:1816`、`:2255-2256`；当前服务端只入 work lane 所以不坏 | medium（M3 前向）；T/talk lane 接入前必须修（按 item.lane 回报、按 lane/sentenceId 选择性停播），补测试 |
| **M2-5-M-6** | SSE 重连不发送 Last-Event-ID；`connect()` 每次 `new EventSource(url)`，onopen 立即停轮询无最后一次补齐；断线间隙若有 work/end 可能显示陈旧 phase | `client.js:2329-2342`；m2-5 报告 §7 | low/medium 带入 M3；保留 EventSource 自动重连（带 Last-Event-ID）或 onopen 先 pollOnce 再停轮询，补断线间隙事件测试 |

### low
| ID | 问题 | 证据/建议 |
|---|---|---|
| **L-4**（m2-4b 新发现） | H-2 去重把被 cut 的 commentary 计入 `enqueueTurnFinalText` 已入队多重集；若 final 与该旁白逐字相同且 final 未经流式入队（只在轮末出现），final 不再朗读 | `index.js:1028-1035` 统计 queuedBySession 全部条目（含已 cut 旁白），`markWorkTurn` 不移除；m2-4b 独立复现 `edge-cut-commentary-equals-final` 失败。low 边界，M3 修：去重排除被 cut commentary，补同文 final 回归 |
| **L-1** | `SPEECH.meta.chars` 未进 item.chars，`enqueue` 只用 body.chars 或 text.length | `client.js:2158`、`:3437`；当前 server chars=text.length 数值相等，仅未来口径变化有风险 |
| **L-2** | TTS 失败提示「我说不出来，你看字」仅显示 ~1.5s（未命中持久错误正则） | `client.js:2815-2822`；文本气泡仍保留，非阻塞 |
| **L-3** | `voice-client.test.mjs:42` 旧断言 `reportInterrupt(sid, ms)` 仍只由注释满足 | 测试卫生 low；未改 tests |
| **L-4（客户端测试）** | `playback-client.test` 对真实 encodeSse 线格式 / onSseDown 内部删 startPolling / 挂起、乱序、非数字 turnBefore 缺判别力；本轮变异 a 下 playback-client 16/16 仍绿 | m2-5 报告 c2 缺口 + 本轮变异 a 实证；依赖 events/events-sse 与本轮独立探针；建议后续补 VM 行为/真实帧测试 |
| **L-5** | stop 后 40ms 淡出窗口内新音频到达会提前 flushFades()/resetGain(1) 硬切旧 source，可能轻微 click | `client.js:1875-1884`；真机听感验证项 |
| **L-6** | seen 满 300 按 object key 首个淘汰非严格 LRU；重复 _id 早退时 meta 未删除；items 挂起风险见 M-2 | `client.js:1770-1776`、`:2137-2144`；诊断/长会话细节 |
| **M2-3 残余** | `progress.nudgeEnabled` 20s 预录提示默认关闭且未实现；`finalizing` 阶段真实接线暂无事件源；孤立 assistant-stream end（无 turn/start）会建 thinking 会话状态（TTL 淘汰）；`/turn/state` 无鉴权（设计表既有） | m2-3b 报告 §残余；均低风险，带入 M3/M4 |
| **M1 遗留（见 §10）** | M1-4-M-1 turnBefore 透传（M2-5 已补客户端 turnBefore，但 M-3 回落缺口仍在）；M1-4-M-2 barge 回滚对新客户端不完整；M1-4-M-3 S-15/X3 utteranceId/t0 排序与同轮语义合并未实现；M1-4-M-4 真实宿主/真机音频 e2e 未跑；低项测试卫生 | 详见 §10 |

## 9. M2 遗留到 M3 的清单与 deferred 验证

### 9.1 遗留处置清单

| 项 | 级别 | 是否应在 M2 内修 | 带入 M3 的风险/说明 |
|---|---|---|---|
| H-1 回滚开关/回滚路径未落地 | **high** | **是（必须修，阻塞 M2 关账）** | 不修则真机音频/进度回归只能回退代码版本；按任务口径 high 必须修 |
| L-4 被 cut commentary 同文 final 去重边界 | low | 否（可 M3） | 仅「final 与工具前旁白逐字相同 + final 未流式入队」双条件；概率低；修时补同文 final 回归并保留已播登记 |
| O-1 / M2-6-M-1 写回 raw Markdown/think | medium（需裁定） | 建议 M2 内由主控裁定；若要求去 Markdown/think 写回则视为 M2 口径未满足 | 风险：<think> 推理正文与 Markdown 标记进入 outbox/鱼脑记忆，与朗读前清理口径不一致；在 M3 记忆统一写者/召回前明确并修最稳妥 |
| M2-5-M-1 watcher 并发乱序/cut 竞态 | medium | 否（但建议 M3 最优先修） | 真实网络抖动下旧 commentary 可能短暂重播或高 seq 先播；S-04/S-23 确定性场景不触发；需真机/压力验证 |
| M2-5-M-2 fetch 无超时/上限 | medium | 否（建议 M3 早期） | 挂起请求永久占并发槽并停轮询；弱网真机可见；需超时/上限 + 挂起测试 |
| M2-5-M-3 turnBefore 回落 | medium | 否（建议 M3 早期） | 显式非数字/起点 null 时可能绕过 expired；影响 M1 X1 的语音入口验收完整性 |
| M2-5-M-4 SPEECH/进度生命周期清理 | medium | 否（建议 M3 早期，T 线前） | 切会话/卸载仍出声、残留 seen/items；endCall 后进度不恢复；需真浏览器/长会话验证 |
| M2-5-M-5 lane 硬编码 work | medium（M3 前向） | 否，但 **T/talk lane 启用前必须修** | M3 双线/T 的 talk lane 会错记 played/错停播；在 M3 开工 T 线前处理 |
| M2-5-M-6 Last-Event-ID/重连补齐 | low/medium | 否（M3） | 断线间隙的 work/end 可能缺失导致呼叫条短暂陈旧；可用 onopen 先 poll 一次兜底 |
| M2-5-L-1..L-6、M2-3 残余 | low | 否 | 低风险测试卫生/诊断/文案/内存细节，登记后续维护卡 |
| M1-4-M-2 barge 回滚对新客户端不完整 | medium（M1 遗留） | 否（M2 范围外；服务端 bargeCancels 可用） | 新客户端 barge commit 恒 cancel:false，无法用配置恢复旧 barge cancel；旧客户端/服务端调用仍可回滚；建议 M3 明确版本回退口径或补客户端配置开关 |
| M1-4-M-3 S-15/X3 排序/语义合并 | medium（M1 遗留） | 否（M3 范围） | 乱序到达会乱序 steer；本轮未扩大；M3/T 阶段处理 |
| M1-4-M-1 turnBefore | medium（M1 遗留，部分关闭） | 否（M2-5 已补客户端透传；M-3 缺口随 M2-5-M-3） | 真实语音入口 expired 依赖录音起点 turnBefore 正确且不被回落覆盖 |
| M1-4-M-4 / M2 defer 真实宿主、真实浏览器音频 e2e | 验证缺口 | M2 无法本地完成，明确 deferred | 见 §9.2 |

### 9.2 deferred 验证缺口与建议方式

1. **真实 DSH 宿主端到端**：本机无真实宿主运行态；本轮探针只到 `makeFakeCtx + 真 apply + 假 agent/session`。建议在真实 DSH 会话启动插件（绑定会话、voice 模式、真实 `agent/assistant-stream` 事件形态含 attemptId/turn/frame.chunk 与真实 `session/event` 顺序），复跑 S-03/S-04/S-05，核对真实 attempt/tool 时延、turn-stopping 触发时 ownEvents 是否已包含 post-tool final assistant/message、outbox 写回与 `/voice/played` 真实回报节奏。
2. **真实浏览器 WebAudio/EventSource**：本机无真实浏览器音频输出；建议 Chromium 打开实际插件页面，用户手势解锁 AudioContext 后验证：`/voice/events` 真实 EventSource 解析完整信封、跨会话过滤、网络断开→3s 轮询→5s 重连→onopen 停轮询、`/voice/played` 200ms 节流/句末满 chars、`TTS_CONCURRENCY=2` 并发与 seq 严格顺序、40ms 线性淡出听感/是否 click、`onended` 时机、duck/suspend/resume、autoplay suspended 恢复、L-5 淡出窗口抢先入队问题、M-1 乱序竞态（可用延迟响应注入）与 M-2 挂起超时（断点/网络限速）。
3. **真机 TTS/ASR 与音频链路**：本轮所有 TTS/ASR 均被 stub 为 ECONNREFUSED，无真实 MiMo 合成 PCM、真实扬声器播放、真实麦克风录音/ASR；建议用有效 API key 做一条真实语音对话（含工具调用旁白、打断、停播），验证首句延迟、PCM 24kHz 播放、真实 `turnBefore` 起点/翻轮 expired、TTS 失败回退文案实际可见时长、长工具 41s 实时秒表与静默提示（nudge 仍默认关闭）。
4. **真实 41s 长工具墙钟**：本轮 S-22 为注入时钟 + 真实 progressTimer 回调逐秒推进；建议在真实环境跑一次 >41s bash，验证真实 1s 定时器抖动下 `work/progress` 每秒不断拍（990ms 容差）与音画/UI 呼叫条持续计时。
5. **性能/内存长会话**：>300 句、多次断线/重连/切会话、挂起 fetch 下检查 SPEECH items/seen/metas 与定时器（M2-5 M-2/M-4/L-6）无泄漏。

## 10. M2 是否可关账

- **功能集成层面**：S-03/S-04/S-05/S-21/S-22/S-23 独立探针全过；M1 回归（/voice/say stop/work/steer、turnBefore expired、中止写回 source=stop、数组 inbox 补唤醒、gate/barge 回滚）全过；全量 415/414/1 skip/0 fail；src↔lib 27/27 零漂移；构建入口指向 lib。**S-03..S-23 与契约层面可视为通过（真实宿主/浏览器/真机 audio 部分 deferred）**。
- **准出口径**：仍有 1 项 **high H-1（§7.1 M2 回滚开关未落地）** 未修；按任务要求「blocker/high 必须修」，**M2 暂不可关账进入 M3**，结论 **needs_revision**。修复 H-1（补 `playback.concurrency`/客户端读取与串行=1 能力，以及至少一条可关闭新朗读行为/退回旧行为的回滚路径与配置测试）后，复跑本报告 §1 基线与独立探针（应保持全绿）即可转 **pass** 关账进入 M3。
- **若主控把回滚开关缺口降级/另裁**：功能层无 blocker；其余问题均为 medium/low（O-1 需口径裁定），可按 §9 清单带入 M3 并优先处理 M2-5-M-1/M-2/M-3/M-4 与 T 线前 M-5。

## 11. 审查工件与约束记录

- 本报告为唯一新增 `docs/` 文件：`docs/review/m2-6-integration.md`。
- 工件：`.out/rev-m2-6/probe.mjs`、`probe-results.json`、`probe-output.txt`（58/58；exit 0）；`probe-m1.mjs`、`probe-m1-results.json`、`probe-m1-output.txt`（9/9；exit 0）；`mut-a/`+`mut-a-tests.txt`+`mut-a-probe.txt`；`mut-b/`+`mut-b-tests.txt`+`mut-b-probe.txt`。
- 未改 `src/`、`tests/`、`lib/` 及其它 `docs/`；未提交 git。最终工作树 `src/shared/events.js` sha `E5078BE1…`、`src/index.js` sha `A0B5FF72…` 与基线一致；src↔lib 27/27 仍零漂移。
