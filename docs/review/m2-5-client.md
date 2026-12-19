# M2-5 客户端审查：播放并发/淡出、已播边界、进度合并、SSE 兜底、turnBefore、TTS 回退
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`dsh-plugin/lysmor-companion/src/client.js`（M2-5 改动）、`tests/playback-client.test.mjs`（16 例）；交叉核对 `src/index.js`、`src/shared/events.js`、`src/turn/progress.js`、`lib/` 与既有测试。
- 审查时间：2026-12-17 17:52–18:05（Asia/Shanghai）。最终快照（18:04）：`src/client.js` = `lib/client.js` sha256 `d8e81fd0890d59ce41f1d9fe74cb570c37f96643f74efaf2ed42b150a432f01f`；`src/index.js` = `lib/index.js` `637ad56dfcd0e35fa2d9e276cb3cf14f2a5d77d84ceeac222dbcd79d0b692ad5`；`src/shared/events.js` = `lib/shared/events.js` `e5078be1b56915f4…`；src/lib 27 个文件逐文件 sha256 全部一致（0 mismatch）。
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.3/§3.7/§4.4/§4.7/§5.2 第 5 条/§5.5 第 3 条；`docs/review/m1-4-integration.md` M-1；`docs/review/m2-3b-progress.md`；`docs/review/m2-2c-splitter.md`。
- 硬约束：未修改 `src/`、`tests/`、`lib/` 或除本报告外的 `docs/`；未提交 git。变异实验对 `src/client.js` 做了临时写入，全部从内存备份恢复并逐字节校验 sha256（基线/恢复后均为 `d8e81fd0…`）；临时探针与日志全部在 `.out/rev-m2-5/`。
- 并发变更说明：审查早期（17:52–18:02）并行会话在 17:54 更新了 `tests/voice-stream.test.mjs`、17:58 更新了 `src/index.js` / `lib/index.js` / `tests/speech-wiring.test.mjs`，并在收到本审查早期 blocker 反馈后于 18:02:19 把 `src/shared/events.js` 与 `lib/shared/events.js` 的 `encodeSse` 改为发送完整 LyEvent 信封，同时重建 `lib/`。本报告按 18:04 最终工作树取数；两个过程中发现的 blocker 均已关闭并经独立探针复核（见 §0.1）。

## 0. 结论

**pass**（最终快照无 blocker / high；审查早期发现并上报的 2 个 blocker 已由主控并行修复，经本轮独立探针与逐文件 hash 复核关闭；遗留 medium/low 见 §7，建议后续卡片收敛，不阻塞 M2-5 验收）。

### 0.1 审查过程中发现并已关闭的两个 blocker

| 早期问题 | 当时的证据 | 修复后独立复核（最终树） | 状态 |
|---|---|---|---|
| **B-1（曾为 blocker）SSE 线格式不匹配**：服务端 `encodeSse()` 曾只发送 `data: <payload 平铺 JSON>`，客户端 `handleSse()` 读取完整 LyEvent 信封 `msg.session/msg.type/msg.payload`，导致真实帧下 `p={}`、`work/state` 把 work 重置为 idle、progress 全丢、session 过滤失效、跨会话 `speech/cut` 误停播。 | 17:52–18:01 时 `src/shared/events.js:123-130` `encodeSse` 只序列化 `e.payload`；VM 探针当时 6.4/6.5 实测失败（work 被重置为 idle）。 | 18:02:19 后 `encodeSse` 序列化完整 `e`（`{v,seq,id,ts,session,lane,type,payload}`），`event:` 仍为类型、`id:` 仍为游标；`src/lib/shared/events.js` 同 hash `e5078be1…`。本审查探针直接用生产 `createEventBus()+encodeSse()` 生成帧喂给客户端 `handleSse`：**6.4 work/state（step=5,turn=8）通过、6.4b work/progress（step=6,elapsedMs=2500,silentMs=1200,phase 保持 tool,callPhase 保持 listening）通过、6.5 另一会话真实帧被忽略通过**；最终 74/74。tests/events*.test、progress.test 已更新解析断言，最终全量 407 测全绿。 | **关闭** |
| **B-2（曾为 blocker，构建产物）`lib/index.js` 落后 `src/index.js`**：旧 lib 的 `/voice/played` 仍发布 `speech/cut`，而客户端收到任何 `speech/cut` 都 `SPEECH.stop()`，按旧包入口运行会在首次约 200ms 已播回报后自切播放；同时 M2-4 最新“入队≠已播”账本逻辑未进包。 | 17:58 时 `src/index.js` `637ad56d…` vs `lib/index.js` `7f4dc005…`（Compare-Object 90 行差异），旧 `lib/index.js:2880-2885` 发布 `speech/cut`；`package.json` main/exports 指向 lib/index.js。 | 主控已 `node build.mjs` 重建；本审查逐文件比对 `src/`(27 文件) 与 `lib/`(27 文件)：**0 mismatch**，`src/index.js` 与 `lib/index.js` 同为 `637ad56d…`，`lib/client.js` 同 `d8e81fd0…`。当前 `src/index.js:2871-2918` 与 `lib/index.js` 的 `/voice/played` 均只更新快照/已播账本并回 200，不发布 `speech/cut`；`speech-wiring.test.mjs` 20/20 通过（含“不发布 speech/cut”断言）。 | **关闭** |

## 1. 最终测试基线（实际输出）

最终工作树（2026-12-17 18:04 实测）：

| 命令 | tests | pass | fail | skipped | exit | 输出文件 |
|---|---:|---:|---:|---:|---:|---|
| `node --test tests/playback-client.test.mjs tests/voice-client.test.mjs tests/barge.test.mjs tests/say-wiring.test.mjs tests/voice-stream.test.mjs tests/config.test.mjs` | 56 | 56 | 0 | 0 | 0 | `.out/rev-m2-5-subset-final.txt` |
| `node --test tests/` | 407 | 406 | 0 | 1 | 0 | `.out/rev-m2-5-full-final.txt` |

- 指定子集分文件：`playback-client` 16/16、`voice-client` 7/7、`barge` 5/5、`say-wiring` 16/16、`voice-stream` 1/1、`config` 11/11。
- 全量唯一 skip：`集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR`，既有环境型用例。
- 过程记录（如实）：审查早期（并行会话 17:54/18:02 修改之前）同一指定子集曾为 56 / 55 pass / 1 fail / 0 skip（`voice-stream.test.mjs` P1「第一句够门槛就入队，不等 end 帧」actual 0，原因是 splitter 对终止符连跑在非 final 需等后继字符，属旧断言与 M2-2c 口径不一致）；同期全量 404 / 402 pass / 1 fail / 1 skip。并行会话更新 voice-stream 测试、修 speech-wiring/已播事件、重建 lib 并改 SSE 信封后，最终复跑全绿；client.js hash 全程未变。
- 主控另报 `events/events-sse/progress/playback-client/say-wiring/speech-wiring` 98/98；本审查用上述 subset/full 实跑覆盖，结果一致。

## 2. 设计对照表

| 设计要点 | 代码/验证结果 | 判定 |
|---|---|---|
| §5.2-5 同一 lane 最多 2–3 并发 `/voice/stream` | `TTS_CONCURRENCY=2`；`pumpFetch` 按 `inflight < 2` 启动。VM ①：3 句同步 enqueue 只发 2 个请求，第 1 个流关闭后第 3 个才发起；不会超 2 在途。 | pass（常规顺序） |
| §5.2-5 按 seq 排程，后句不得先于前句进 WebAudio | `compareItems` 按 seq/order；`pumpSchedule` 只让当前最小 seq 未 `scheduledAll` 的队头进 `pushPcm`。VM ②：第 2 句 fetch 先完成时不创建任何 AudioBufferSourceNode；第 1 句到达后先排 0.4s，再在 0.41s 起排 0.2s，严格顺序。 | pass；边界风险见 M-1 |
| §5.2-5 stop() 前 20–60ms 线性淡出 | stop 中 `linearRampToValueAtTime(0, t+0.04)`，40ms 后 `stopSources`。VM ③：ramp 参数 (0, t+0.04) 精确、gen 0→1、stop 后迟到 chunk 不再创建 source、39ms 未硬停/41ms 已硬停。 | pass（真机音质未验证） |
| §3.3 `POST /voice/played {lane,sentenceId,offsetChars,at}`（+ session） | 客户端 body 含 `session/lane/sentenceId/offsetChars/at`，缺 sid/sentenceId 不报，失败静默；offset = round(已播秒/总秒×chars) clamp。VM ④：播放中 body 字段齐全、partial 合理（如 6/100）、stop 强制 partial、句末强制满 chars=100、200ms 内两 tick 只报一次。 | pass（lane 硬编码见 M-5） |
| §5.5-3 客户端合并状态与播放态：speaking 优先，不覆盖 callPhase | `herCallLabel` 先判 `callPhase==='speaking' || SPEECH.isActive()` 返回「她在说」，再映射 work.phase；`HER_WORK` 只写 `HER_UI.work`，无 `HER_UI.callPhase=`。VM ⑦ 15 个文案分支全过，callPhase 未被修改；8 类类别表与 `src/turn/progress.js` 逐项一致。 | pass |
| §5.5-3 SSE 断线 3s 轮询 `/turn/state`，5s 重连，成功停轮询；无 EventSource 直接轮询 | VM ⑥：EventSource URL 为 `/voice/events?session=sess-A`；onerror 关闭 ES、立即 poll + 3s interval + 5s retry；poll body 映射 phase/step/turn/elapsedMs/silentMs 正确；5s 后新建 ES，onopen 清掉两个 timer，之后 15s 不再 poll；close 清掉全部 timer/ES/work/queued/sid；无 EventSource 时直接 3s 轮询且 close 无泄漏。 | pass（轮询路径）；SSE 真实帧解析已由 6.4/6.4b/6.5 复核通过 |
| §3.7 事件：五类事件订阅、按 type/session 过滤、重连不重复播 | 监听 5 类；`speech/queued` 只更新 `HER_UI.speechQueued`，不调用 enqueue/speak；`speech/cut` 才停播；watcher 唯一播放入口是 `SPEECH.enqueue` + `SPEECH.meta`；`seen[_id]` 去重，watcher 首次 `init=1` 只取游标，之后 `since=` seq。 | pass（真实信封过滤/状态见 6.2–6.8；边界见 M-1） |
| §3.3 已播即算 / 失败回退 | TTS HTTP 500、网络 reject → VM ⑤ 每条失败各出一次「我说不出来，你看字」，后续句仍被抓取并在第 3 句到达后真正创建 source。`deliverText` 409/404/200 ok:false/网络错/同步 throw 均回退 `stepDelivery` 且 pending 文本保留（VM ⑧）。 | pass（错误提示显示时长见 L-2） |
| M1-4 M-1：`deliverText` 传 `turnBefore` | 有数字参数才进 `sayBody.turnBefore`；录音在 `mr.onstop` 提交 ASR 前取 `HER_WORK.currentTurn()`；SSE/work 或轮询 state 更新 `lastTurn`。VM ⑧：传 3 → body.turnBefore=3；不传且 currentTurn=9 → 9；都不存在则无字段。 | 部分 pass：非数字/起点为 null 时会回落到投递时 currentTurn（见 M-3） |

## 3. 独立探针（VM 动态执行）

- 脚本：`.out/rev-m2-5/probe.mjs`（审查者自写，不依赖作者测试断言；从 `src/client.js` 切片并在 `node:vm` 执行真实 `SPEECH/HER_WORK/herWorkSec+herCallLabel/deliverText`，配假 `window/AudioContext/fetch/ReadableStream/EventSource/定时器/时钟`；另直接 import 当前 `src/shared/events.js` 的 `createEventBus/encodeSse` 生产真实线格式帧）。
- 输出：`.out/rev-m2-5/probe-output.txt`、`.out/rev-m2-5/probe-results.json`。
- 最终基线：**SUMMARY checks=74 pass=74 fail=0**，exit=0。

| 组 | 覆盖与实测 | 结果 |
|---|---|---|
| ① 并发/顺序/预取 | 3 句入队只 2 请求；第 1 句流 done 后第 3 请求才发起；第 1 句先出 0.4s 音频，句末 played force 上报 text.length；第 1 句结束前第 2/3 句音频未先排。 | 5/5 pass |
| ② 严格 seq | 第 2 句流先完成 → 0 个 source；第 1 句到达后 source 顺序 0.4s@0.01 → 0.2s@0.41；第 1 句 onended 后顺序不变、已报满 chars。 | 3/3 pass |
| ③ stop 淡出/gen | linearRamp(0,t+0.04)、gen+1、迟到 chunk 不建 source、40ms 才硬停；另观测高 seq 先入队会先播（3.6 记录风险）。 | 6/6 pass |
| ④ played/offset | body 字段、部分 offset、100ms tick 内 200ms 节流、stop 强制 partial、句末强制满值、offsetCharsFor 边界（0/25/26/clamp）。 | 6/6 pass |
| ⑤ TTS 失败 | 第 1 句 HTTP 500、第 2 句网络 reject 各出一次「我说不出来，你看字」，第 3 句仍抓取并调度 source。 | 3/3 pass |
| ⑥ HER_WORK/SSE/轮询 | URL、五类事件、**真实 encodeSse 信封**下 work/state（6.4）、work/progress（6.4b）、跨会话忽略（6.5）、queued/cut、断线 3s+5s、open 停轮询、close 无泄漏、无 EventSource 直接轮询、session 切换、poll 挂起风险。 | 24/24 pass |
| ⑦ herCallLabel | 非通话空串、speaking（callPhase 或 SPEECH）优先于 tool、thinking/tool/streaming/finalizing/aborted/idle 文案、tool 无 step/0 step 不显示第 0 步、未知 category→忙一下、video 同样、callPhase 全程未被改写、类别表 8 键一致。 | 16/16 pass |
| ⑧ deliverText/turnBefore/回退 | 数字 turnBefore 进 body；无参回落 currentTurn；无 currentTurn 时省略；字符串无 currentTurn 省略；**字符串且 currentTurn=5 仍注入 5（观测到）**；success ack 不写草稿不回退；409/404/200-not-ok/网络 reject/同步 throw 均调用 stepDelivery 且 pending 保留、timer 已设。 | 11/11 pass（8.5 记风险） |

真实线格式复核（6.4/6.4b/6.5，最终源码 `encodeSse`）：

```text
wire = "id: work:1\nevent: work/state\ndata: {\"v\":1,\"seq\":1,\"id\":\"work:1\",\"ts\":...,\"session\":\"sess-A\",\"lane\":\"work\",\"type\":\"work/state\",\"payload\":{\"phase\":\"tool\",\"category\":\"shell\",\"step\":5,\"turn\":8,\"elapsedMs\":1234}}\n\n"
→ client work = {phase:'tool', category:'shell', step:5, turn:8, elapsedMs:1234, silentMs:0, at:...}
work/progress wire → step:6, elapsedMs:2500, silentMs:1200，phase 保持 tool，callPhase 保持 listening
另一会话 sess-OTHER 的真实帧 → 被 msg.session 过滤丢弃，work 保持原值
```

## 4. 与服务端契约核对表（最终 18:04 工作树）

| 契约 | 服务端（src 与 lib 同 hash） | 客户端 | 结论 |
|---|---|---|---|
| `POST /voice/played` body | `src/index.js:2871-2918` 读 `session`（缺失 400）、`lane`（talk 否则 work）、`sentenceId`、`offsetChars`（clamp 0..1e6）、可选 `itemId`；`at` 忽略，快照 `updatedAt=Date.now()`；按 `queuedBySession` 的 sentenceId 更新已播账本；不发布任何事件。 | 发 `session/lane:'work'/sentenceId/offsetChars/at`；忽略响应；postJson reject 静默。 | **匹配**（`at` 为设计上报字段但服务端不消费可接受；lane 当前只 work，见 M-5） |
| `GET /voice/events` SSE 线格式 | `src/shared/events.js:123-130` `encodeSse` 现写 `id: lane:seq`、`event: type`、`data: JSON.stringify(e)`（完整 LyEvent 信封单行 JSON）；`createSseHandler` 原样 `write(encodeSse(e))`；内部 bus 对象即 `{v,seq,id,ts,session,lane,type,payload}`。 | `handleSse` JSON.parse(`ev.data`)，读 `msg.session/msg.type/msg.payload`；监听器按 event type 收到 5 类。 | **匹配**（6.4/6.4b/6.5 实测；events/events-sse/progress 测试已更新） |
| `/voice/events?session=` 会话过滤 | 服务端 handler 未读 `session` query，全量广播；但每帧 data 带 session。 | 客户端传 `?session=`，按 `msg.session != null && String(msg.session) !== String(st.sid)` 丢弃其他会话帧；真实帧 6.5 验证丢弃。 | **匹配设计“客户端按当前会话过滤消费”**（服务端广播使非目标 tab 收到但被丢弃，流量略多；非阻塞）。 |
| `speech/cut` 语义 | src/lib：仅 `markWorkTurn` 在工具出现时发布 `speech/cut`（index.js:767-769）；`/voice/played` 不发布。`lib/index.js` 已重建与 src 同 hash。 | 收到任何 `speech/cut` 都 `SPEECH.stop()`，忽略 payload lane/sentenceId/offsetChars。 | 当前 work-only 场景**匹配**；跨 lane/跨会话风险见 M-5 / B-1 已关闭（session 过滤生效）。 |
| `GET /turn/state?session=` | `src/index.js:2760-2783` 返回 `{ok:true, at, state}`；state 为 snapshot：`{session, phase, label, elapsedMs, silentMs, turn?, step?, category?}`（progress.js:562-586）。 | `applyPollState` 读 `d.ok/d.state`，映射 phase/category/step/turn/elapsedMs/silentMs，at 用本地 Date.now；兼容 `d.states[]`。 | **匹配**（VM 6.11 实测 step/turn/elapsedMs 落入 work；label 未用但客户端自行拼文案，合理）。 |
| `GET /voice/queue` item | `src/index.js:715-725` enqueue `{id, seq, lane:'work', kind, turn, sentenceId, text, chars:text.length, at}`；`init=1` 只回 cursor，`since` 按 seq 过滤（2832-2848）。 | watcher `SPEECH.meta({_id:id, sentenceId, lane, turn, seq, session:sid, chars})` + `enqueue({text,_id})`；首次 init=1、之后 since=cursor；cut 立即 stop。 | **基本匹配**：item 字段齐全；`meta.chars` 在 enqueue 内未消费（body 无 chars → 用 `text.length`，当前与 server 相等，见 L-1）。 |
| `POST /voice/stream` | `src/index.js:3016-3064` 读 `body.text`（或 session+messageId），响应 `text/event-stream`：`data: {ready:true,sampleRate}` → `data: {i,pcm}` → `data: {done:true}` / `{error}`；HTTP 非 2xx JSON。 | `startFetch` POST `item.requestBody`（watcher 给 `{text,_id}`）；`readStream` 处理 `data:` 行的 `pcm/error/ok:false`，忽略 ready/done；非 SSE/JSON/HTTP 错走 failItem。 | **匹配**（VM ①–⑤ 实测流解析/失败分支）。 |
| 构建产物 lib | package.json main/exports = lib/index.js；src/lib 27 文件逐字节一致（0 mismatch），index/client/events/progress hash 均相等。 | —— | **匹配**（B-2 关闭；后续任何 src 改动仍需重建 lib）。 |

## 5. 回归审视

- **voice-client.test P1/P2**：P1 对 `SPEECH.enqueue/speak/gen` 与 watcher `init=1/since=` 的断言均落在非注释代码（去注释脚本验证 true）；P2 第 42 行 `vad.includes('reportInterrupt(sid, ms)')` **仍只由注释满足**（去注释后 false；实际代码是 `reportInterrupt(sid, ms, { cancel: false })`，新签名由 say-wiring/独立探针覆盖）。与 m1-4 L-1 同一测试卫生 low，非本轮改松。
- **barge.test**：5/5 通过；门限常量与 client 比对仍有效（本卡未改门槛/duck-suspend-resume 语义）。
- **say-wiring.test**：16/16 通过；客户端 deliverText 成功/失败回退与 barge cancel:false 断言仍在（静态）；本次独立 VM 8.x 动态确认 409/404/200-not-ok/网络/throw 回退与 body turnBefore。
- **speech-wiring.test**：最终 20/20 通过（含 /voice/played 不发 speech/cut、已播账本、cut/写回）；`tests/voice-stream.test.mjs` 最终 1/1 通过（已由并行会话更新旧断言）。
- **watcher 游标/去重/cut**：`cursorRef=-1` 首次 init=1 取 cursor 后不回放；之后 `&since=<cursor>`；`_id` 在 SPEECH`seen` 去重防重连/双轮询重播；`cut` 立刻 `SPEECH.stop()` 并清 chain（chainRef 现已无串行用途，保留兼容无行为影响）；SSE `speech/queued` 不触发播放。上述正确；风险在轮询重叠/cut 竞态（M-1）。
- **新测试 test 覆盖边界**：`playback-client.test.mjs` 16/16 全绿，但除 offsetCharsFor/类别表/herCallLabel 用 vm 外，SPEECH/HER_WORK/deliverText 大量是字符串 includes；未用真实 encodeSse 帧（现由本审查探针补证）；未验证 server played 与客户端联动；未测 fetch 挂起/超时、项增长、高 seq 晚到、非数字 turnBefore+currentTurn 非空；变异 c2 证明“静态测试对 onSseDown 内部删 startPolling”无判别力（§6）。

## 6. 变异负控（真做、真跑、恢复并校验 sha256）

基线 `src/client.js` 全量 sha256：`d8e81fd0890d59ce41f1d9fe74cb570c37f96643f74efaf2ed42b150a432f01f`。每组均由 `.out/rev-m2-5/mutate.mjs` 从内存原文写入变异、运行 `node --test tests/playback-client.test.mjs`、finally 写回原文并重算 hash；结果文件 `.out/rev-m2-5/mutation-results.json`，各组输出 `mutation-*.txt`。

| 组 | 临时变异 | 变异后 sha256 | 运行结果（tests/pass/fail/skipped，exit） | 变红用例（not ok） | 恢复后 sha256 |
|---|---|---|---|---|---|
| a | `if (isNum(tb)) sayBody.turnBefore = tb` → `if (false) ...`（去掉 turnBefore 注入） | `55aa16bc8bbebb5e89069bfdd0a8341c9a3495240c9869f217e9c50e99ed324b` | 16 / 15 / 1 / 0，exit=1 | `deliverText body 仅在 turnBefore 为有限数字时携带；语音起点从 work/state 或 /turn/state 取轮号` | `d8e81fd0…` ✅ |
| b | `if (speaking) return '她在说'` → `if (false && speaking) ...`（herCallLabel 忽略 speaking 优先） | `f7ef54c8f07fb33c82da12e2a9d2e4d56101826ab60b6a61fa46bb9397093a49` | 16 / 15 / 1 / 0，exit=1 | `herCallLabel 合并规则：speaking 优先；thinking/tool/streaming/finalizing/aborted/idle 文案` | `d8e81fd0…` ✅ |
| c | `es.onerror = ...; onSseDown()` 去掉 `onSseDown()`（断线不启动轮询兜底） | `38452d9a39627ee98c389bf401d55d0d28537f424b23f36283fd5d3af10e1ba5` | 16 / 15 / 1 / 0，exit=1 | `SSE 断线 → 关闭 EventSource 并每 3000ms 轮询 /turn/state；每 5s 重连，成功后停轮询` | `d8e81fd0…` ✅ |
| c2（额外缺口探针） | `onSseDown()` 内只删 `startPolling()`（保留 closeEs/startRetry） | `301533ad703eef1173645dfe83390bf0699b31942955a1098497da0c4c7a1600` | 16 / **16 / 0** / 0，exit=0 | **无（静态测试假绿缺口）**；同一变异下独立 VM 探针 73-check 版本 69 pass / 4 fail：**6.10/6.11/6.12**（onerror 后无 3000ms timer、无立即 poll、无 3s 重复 poll）及 6.23（pollBusy 观测项因无 poll 假失败），见 `.out/rev-m2-5/probe-c2-output.txt` / `c2-probe-summary.txt` | `d8e81fd0…` ✅（探针后基线复跑 74/74） |

结论：a/b/c 三组必做负控真红并逐字节恢复；c2 暴露 `playback-client.test` 的静态断言把 `startPolling()` 按整个 work 区段 includes，未限定在 `onSseDown` 内，删掉断线兜底的真实调用仍 16/16 绿——属测试判别力缺口（low/medium，建议改断言为对 onSseDown 函数体切片断言或直接用 VM 行为测试，不改生产逻辑）。

## 7. 问题清单（最终快照遗留）

| ID | 级别 | 问题 | 证据/影响 | 建议 |
|---|---|---|---|---|
| M-1 | medium | 并发预取/顺序边界：高 seq 先入队或低 seq 晚到、watcher 轮询重叠、cut/stop 竞态 | `SPEECH.pumpSchedule`（client.js:1915-1935）只对已入队 items 取最小 seq，无低水位等待；VM 3.6：seq2 先入队立即播放，seq1 后到只能排在 seq2 后。watcher `poll` 每 400ms 发起且 fetches 不串行（client.js:3422-3444），慢响应可能乱序：旧响应（较小 seq）晚于新响应到达；SSE speech/cut 停播后，一个 cut 之前生成的 in-flight `/voice/queue` 响应仍可把旧 commentary enqueue 并在新 gen 下重新出声（随后下一轮队列 cut 才停）。 | watcher 串行化 poll（in-flight 时不发下一次或按请求代际丢弃旧响应）；记录 cut epoch/已消费 cursor，cut 后丢弃早于 cut 的队列响应；如需严格跨轮 seq，给每 lane 维护 expectedSeq/等待窗口而不是仅排当前数组。 |
| M-2 | medium | 挂起 fetch 无超时：/voice/stream 与轮询 request 永不 settle | `startFetch` 仅 stop 时 abort（client.js:1994-2060），无超时；两条流挂死时 `inflight=2` 永不释放，后续全部 items 堆积且不播放（watcher 持续 enqueue，server 仅保留最近 64 条）。HER_WORK poll `pollBusy` 只依赖 fetch 完成/失败（2295-2306），fetch 挂起则之后每 3s poll 被跳过（VM 6.23：polls=1, pollBusy=true，通过的风险观测项）。 | 给 TTS fetch/read 与 poll fetch 加 AbortController timeout（如 15–30s），超时走 failItem/静默并释放 inflight/pollBusy；限制 SPEECH.items 上限（丢弃最旧未播并 resolveDone）并补挂起请求测试。 |
| M-3 | medium | turnBefore 回落逻辑违背「非数字不放」且可能掩盖 X1 | `deliverText`（client.js:2960-2962）`tb = isNum(turnBefore) ? turnBefore : HER_WORK.currentTurn()`：显式传非数字 '3' 且 currentTurn=5 时仍发 5（VM 8.5）；录音在 ASR 起点的 `turnBefore` 若为 null，投递时又取 currentTurn，若 ASR 期间新 turn 已到会把起点轮号变成新轮，expired 判定被绕过。 | 区分「未传参」（可回退）与「显式传非数字/已记录 null」：录音路径传明确数字或显式禁止投递时回退，不再用投递时 currentTurn 覆盖已采集起点；补客户端动态测试覆盖非数字+currentTurn 非空、ASR 期间翻轮。 |
| M-4 | medium | 生命周期清理缺口：SPEECH 全局音频不随组件卸载/切会话/HER_WORK.close 停止；endCall 后仍 bound 不再订阅进度 | HerDock effect（client.js:2848-2863）只 unSp/stopVad/stopDelivery，不 `SPEECH.stop()`；watcher effect cleanup（3444）只清 interval，不 stop；HER_WORK.close 不碰 SPEECH。切会话/卸载后旧会话音频继续播，`st.items/seen/fades/playedTimer` 可能残留；`endCall()` 3106 调 `HER_WORK.close()`，但 HerDock effect 依赖只有 `[sid,bound]`（2878-2882），仍 bound 时不会自动 reopen，直到下次 startVad 或 bound/sid 变化。 | 在 watcher/HerDock 卸载、sid 切换、HER_WORK.close（或显式 endCall）时调用 SPEECH.stop() 并清 seen/items（或按会话隔离）；HER_WORK 生命周期与通话/绑定状态统一由单一 effect 驱动（增加 callOn 依赖或在 endCall 后若 bound 重新 open）。 |
| M-5 | medium（M3 前向） | lane 硬编码/忽略：played 恒发 lane:'work'；speech/cut 忽略 lane/sentenceId | `postPlayed` client.js:1816 `lane:'work'`，而 item.lane/meta.lane 已解析（2151）；PlaybackState §3.3 与 SpeechItem 支持 lane work/talk。当前 server 仅 enqueue lane:'work'，所以现状不坏，但 T 线（talk lane）接入后会错记账本/停错 lane。 | `postPlayed` 用 `item.lane || 'work'`；`speech/cut` 按 payload.lane 与当前 lane 选择性 stop，并可用 payload.offsetChars/sentenceId 校验当前句；相应测试改为断言非硬编码。 |
| M-6 | low/medium | SSE 重连不发送 Last-Event-ID，onopen 立即停轮询无最后一次补齐 | connect 每次 `new EventSource(url)`（client.js:2324-2336），不读取 `ev.lastEventId`，新实例不会带 Last-Event-ID，服务端 replayFrom 用不上；断线期间靠 poll 补状态，但 onopen 立即 stopPolling/stopRetry（2338-2342），若 work/end 恰在最后一次 poll 后、重连前发生会错过，显示停留旧 phase；queue watcher 仍轮询可补 cut，但 work 显示可能陈旧直到下一事件。 | 保留 EventSource 实例让浏览器自动重连带 Last-Event-ID（或自管 lastEventId 并在 onopen 做一次 `pollOnce()` 同步），重连后收到 resync/状态补齐再停轮询；测试覆盖断线间隙事件不丢状态。 |
| L-1 | low | `SPEECH.meta.chars` 未进 item.chars（enqueue 只用 body.chars 或 text.length） | client.js:2158 取 `(body && isNum(body.chars)) ? ... : txt.length`；watcher 只 enqueue({text,_id})（3438），meta.chars 被忽略。当前 server item.chars 定义为 text.length（index.js:723），数值相等不显现；若未来 chars 口径变化（例如服务端清洗/截断不同）offset 上限与句末上报会错。 | enqueue 增加 `isNum(meta.chars)` 回退（同时保留 body.chars 优先），并补单测。 |
| L-2 | low | TTS 失败提示仅显示 1.5s 自动消失 | module markMsg→HER_CTL.notice→inner markMsg；inner 清除条件 `!/失败|不可用|不支持|忙|已有别的字/`（client.js:2815-2822），文案「我说不出来，你看字」不含这些词 → 1.5s 清 toast；消息文本气泡仍在。 | 把「说不出来/语音」等纳入持久错误正则，或让 TTS 失败走专用持久提示；不影响文本回退保底。 |
| L-3 | low | voice-client P2 `reportInterrupt(sid, ms)` 断言仍仅被注释满足 | 去注释后 `startVad` 不含该旧签名，实际为新签名 `reportInterrupt(sid, ms, { cancel: false })`；P1 三项去注释后仍为 true。 | 更新该断言为真实新签名（不阻塞，本审查不改 tests）。 |
| L-4 | low | `playback-client.test` 判别力缺口：无真实 encodeSse 帧、c2 静态假绿、未测挂起/乱序/非数字+currentTurn | 变异 c2（onSseDown 删 startPolling）→ playback-client 16/16 pass；VM 新增变红 6.10/6.11/6.12。测试对 SPEECH/HER_WORK/deliverText 多为字面 includes；HER_WORK 的 mock 事件用信封而非生产 encodeSse 输出（现由本审查探针 6.4/6.4b/6.5 补证，但作者测试未覆盖）。 | 增加 VM 行为测试（或把本报告探针精简入 tests，登记 package）；断言 onSseDown 切片而非全 work includes；补真实帧契约测试与挂起/乱序/负面输入。 |
| L-5 | low | stop 后 40ms 淡出窗口内新音频到达会硬切旧 source 并 resetGain(1) | pushPcm（client.js:1875-1884）发现 `st.fades.length` 即 `flushFades(); resetGain(1)`，提前结束正在进行的 40ms fade 并硬停旧源，快速“停→新句”可能在淡出未完成时产生轻微 click；仅新句在 40ms 内到达时。 | 让旧 fade 自然完成，新源单独接新 gain 或等 fade timer（40ms）结束后再 reset；非阻塞，真机听感验证。 |
| L-6 | low | 诊断性/内存细节：seen 满 300 按 object key 首个淘汰（非严格 LRU）；重复 _id 早退时 meta 未删除（metas 上限 300）；`st.items` 正常完结会移除，挂起见 M-2。 | 常规会话无显著增长（seen/metas ≤~301/300），items 在 stop/末句 end 清空；仅长会话重复/挂起时风险。 | 可选：seen 用 Map 严格 FIFO/LRU 并按会话清理；重复早退也 delete meta；加长会话内存断言。 |

## 8. 未覆盖与真机需要的验证

本机无真实浏览器 WebAudio / EventSource / DSH 宿主，以下只做到 VM 逻辑与假时钟，必须真机复核：

1. **真实浏览器 WebAudio**：AudioContext 时钟推进、`linearRampToValueAtTime` 在真实输出上的 40ms 淡出听感/是否还有 click、多 source 无缝排程、`onended` 触发时机、autoplay 解锁与 suspended 状态、duck/suspend/resume 的音量/时钟冻结、40ms 内再次入队的 L-5。
2. **真实 EventSource 与生产 SSE 帧**：最终 `encodeSse` 信封在真实浏览器 EventSource 的 event 名/data 解析、Last-Event-ID 重连、3s 轮询期间/关闭后计时器无泄漏、跨会话隔离、断线->轮询->重连切换时显示与状态（本审查已用真实 encodeSse 字符串在 VM 验证解析与过滤）。
3. **真实服务端 + 打包产物**：lib 已与 src 一致，但仍需在真机跑一次「播放→/voice/played→SSE」确认不自切、真实 DSH 会话里 turnBefore 起点/翻转判 expired、TTS 失败时气泡提示实际可见时长、`/voice/queue` watcher 与 SSE 并发下 cut/stop 不竞态。
4. **性能/内存**：长会话（>300 句、多次切会话/reconnect/挂起请求）下 items/seen/metas 与定时器（poll/reconnect/fade/playedTicker/toast）快照；当前已证 HER_WORK close 清三个 timer、SPEECH 自然结束清 playedTicker/fade，但全局 SPEECH 在卸载/切会话不保证清（M-4）。

## 9. 建议后续收敛顺序

1. 并行修复已完成的 B-1/B-2 在后续任何 `src/` 改动后都要重新 `node build.mjs` 并保持 src/lib 27 文件零漂移（本轮已确认）。
2. 建议下一卡先处理 M-3（turnBefore 严格有限数字注入 + 动态测试）、M-1（watcher 串行化/cut epoch）、M-2（fetch 超时/上限）、M-4（SPEECH 生命周期清理）与 M-5 lane 参数；补 L-4 的 VM/真实帧测试与 L-3 的旧断言。
3. 按 §8 做真机 WebAudio/EventSource/DSH 集成验证后，M2-5 即可完全关账。

## 10. 审查过程产物

- `.out/rev-m2-5/probe.mjs`、`probe-output.txt`、`probe-results.json`：74 checks / 74 pass / 0 fail；含 16 herCallLabel、11 deliverText/回退、5 播放并发/顺序、6 stop/淡出、6 played/offset、3 TTS 失败、24 HER_WORK（含真实 encodeSse work/state、work/progress、跨会话帧与观测风险 6.23）。
- `.out/rev-m2-5/mutation-results.json`、`mutation-{a,b,c,c2}.txt`、`mutation-output.txt`、`probe-c2-output.txt`、`c2-probe-summary.txt`：变异 a/b/c 真红、c2 暴露静态缺口并在 VM 中变红；所有恢复 sha256 = `d8e81fd0…`。
- `.out/rev-m2-5-subset-final.txt`、`.out/rev-m2-5-full-final.txt`、`.out/rev-m2-5-subset.txt`（早期失败记录）、`.out/rev-m2-5-full.txt`（早期记录）、`.out/rev-m2-5-speechwiring.txt`（20/20）。
- 本报告为唯一写入 `docs/` 的文件；`git` 未提交；未改 `src/`、`tests/`、`lib/`（最终 `src/client.js` sha 与基线一致；最终 src/lib 27/27 文件 hash 一致）。
