# 通话中插话 · 「她继续干活」的双线设计（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 回应的问题：「通话期间我随时插话、而她仍在正常思考并继续干活；不要把她调用工具的过程和思考内容读出来（只读对我的回复），也就是不展示、不朗读、不进对话流；我的对话非必要不打断工作与思考，但必须被立即响应；如果我的话与当前工作相关，就要直接打断并插入到当前的工作和思考里。」
>
> 本文只做调研与设计，**不修改任何代码**。
>
> 与既有文档的分工：`docs/research/ext-2026-12-17/03-realtime.md` 回答「该不该说、什么时候算说完」（端点检测 / turn-taking / 打断阈值 / AEC）；`docs/research/2026-12-17-realtime-latency.md` 回答「从说完到被听见，时间花在哪、别人怎么省」（流式 ASR/TTS/队列/打点）。**本文回答第三个问题：她正在干活时我插话，我的话去哪了、她的工具与思考去哪了、怎样做到「话被立刻接住 + 活不中断」。** 不复述前两文的结论，只在需要时引用。

## 0. 一页结论

1. **现状只有两个极端，没有中间态。** ①她不在朗读时，用户的插话经 ASR 后走 `inputActions.submit()`，而该接口在宿主里写死 `submit('queue')` → `agent.followup()` → **next-turn 排队**，必须等当前轮（可能含几十秒工具）结束才被处理（facade.ts:196、commands.ts:399-400）；②她正在朗读时，用户说满 500ms 且持续 2s，barge-in commit → `POST /interrupt` → `agent.cancel({keepInbox:true})`，**当前轮被中止**（client.js:2483-2490、index.js:2353-2378）。前者「等」，后者「中止」，都不是「插入并继续」。
2. **宿主已经提供了正确的原语，只是插件没用。** DSH 的 `agent.steer(msg)` 把消息放进 next-step 收件箱：运行中的 agent 在**下一个 step 边界**消费它，同一轮继续、已做的工作保留；`agent.inject(msg)` 只在下一次 pre-step 作为上下文、不唤醒；`agent.followup(msg)` 才是下一轮（agent.ts:181-189、290、363-383）。直调 `agent.steer` 没有运行态检查，空闲时会开新轮（wakeDriver 注释：wake sent while idle always opens its turn boundary）；`session/steer-unavailable` 属于「对已排队消息执行 steer 动作」的另一条 RPC（commands.ts:511-521），与语音投递无关。插件没走 steer，是因为 composer 的 `submit()` 不接受 mode。
3. **「只读回复」今天只做到一半。** 朗读侧：工具轮被 `markWorkTurn` 整轮掐掉，轮末只念最后一条 assistant 消息（index.js:635-648、706-733），`reasoning-delta` 不进 TTS（index.js:671-677 只处理 `text-delta`）；但**工具调用之前已经成句的旁白仍可能被念出**（700ms 宽限内先出声、遇 tool-call 再 cut），且「一轮以工具结束、没有收尾文本」时现状会把工具前的旁白当成 final 念出来。展示侧：**通话窗不显示正文**（只有状态灯与计时，client.js:2742-2752）；工具卡片与 reasoning 行显示在 DSH 聊天转录里。**必须说清楚：本设计并没有把「不展示」实现成「转录里看不到」。** 宿主的 `foldedReplies` 是「**完成的轮**折叠过程行后保留哪些助手回复」（chat-settings.ts:26-33、presentation-policy.ts:27-60），进行中的轮、展开后、全局设置等情况下过程行仍可见——所以现在的可行答案是「**通话通道不展示 + 转录可折叠（审计视图）**」，真要「通话期间转录也看不到」需要通话态皮肤（CSS，需 DOM 实测，[未验证]）或宿主提供 per-session 展示开关（当前没有）。**这是对需求的部分满足，需要产品确认口径**（§4.6 P1-6）。
4. **「不进对话流」需要一个显式契约，今天没有。** 会话里 assistant 的中间说明与最终回复同为 `assistant/message`；轮次写回鱼脑只取「本轮 user + 最后一条 assistant」（index.js:737-798），记忆侧已近似「只记回复」；但转录/上下文/语音三处对「哪条算对话」没有统一判据。本文把它定为 `final / commentary / tool` 三级（§4.1），并把不变量写成「语音里不出现 tool/reasoning/未播 commentary」。
5. **最优解不是单点优化，而是分车道，且默认单线、按需升级。** **工作线（W）**继续跑工具与思考，只把**最终回复**送进语音；**通话线（T）**在用户插话时立刻接话，与工作线解耦；两线之间一个**闸门**判定这句话该不该并进工作：相关→`steer`（或流式阶段 `cancel+followup` 的硬打断）进 W 当前轮；停止→`cancel`；无关→只走 T；新任务→`followup` 排队并把确认交给 T。工具与思考只以**进度状态**（步骤、类别、耗时）出现在通话 UI，不进语音、不进对话流。T 的会话载体、宿主前提尚未验证（§5.2），所以 P0 不依赖它。
6. **落地分三步**：P0 单线（投递切到 `agent.steer`、barge 不再 cancel、中止轮写回兜底、收紧 final 判据、预录确认音、进度状态机与 `/voice/events`）；P1 引入 T 与闸门分类器（并做 T 的宿主探针）；P2 通话气泡、长工具后台化治理。
7. **外部证据（16 个仓库、17 条条目，含 2 条反例）支持这套结构**：Codex 的 `StartOrSteer`、`MessagePhase`、`QuietReasoningStatus`、`SessionInputSaved`、`NonSteerableTurnKind`；opencode 的默认 steer 与清理窗口；LiveKit/pipecat 的异步工具与「先答用户、后补结果、不重复」；semantic-router 的可校准路由；Claude SDK 的块类型分层；Claude Code 状态栏；Home Assistant 的字段级隔离；AG-UI 的 activity 事件流。**没有一家做「双脑并行」——开源的主流是「同一会话不等工具」**，所以 T 被定位为长工具期间的补充，而不是默认路径（§3.2）。
8. **与需求尚未闭合的三点（如实标注）**：①「相关就打断」在工具执行期间只能做到 step 边界插入；要更硬只能在**模型流式阶段**用 `cancel + followup` 续跑（§4.3.5），工具执行中不支持；②「不展示」需产品在「审计视图可折叠」与「通话态 CSS 皮肤（未验证）」之间选；③ T 的侧栏隐藏/归属未验证，默认单线不受影响。

## 1. 现状链路与问题（读码核实）

### 1.1 一次「通话中插话」经过的环节

```text
用户开口
  │ ① 浏览器 VAD：80ms 一帧；静音 700ms 且语音 ≥350ms 才断句（client.js:2245、2501-2509）
  │ ② MediaRecorder 整段 → webm/opus → decodeAudioData → 16k WAV（client.js:2410-2418）
  ▼
POST /voice/asr（整段，非流式）→ MiMo 一次性返回完整文本（index.js:2301、voice.js:607）
  │ ③ onstop 回调里 deliverText(text)（client.js:2419-2422、2397-2401）
  ▼
stepDelivery()：写进 DSH 输入框草稿 → inputActions.submit()（client.js:2347-2395）
  │ ④ 宿主 InputActions.submit 固定 queue 模式（facade.ts:196）
  ▼
mode='queue' → agent.followup(msg) → next-turn 收件箱（commands.ts:399-400、agent.ts:177-179）
  │ ⑤ 当前轮仍在跑：消息显示为「排队」，等本轮 turn/end 后才开新轮
  ▼
（另一条路）若她正在朗读且用户持续发声：barge commit → /interrupt → cutSpeech + agent.cancel(keepInbox)（client.js:2483-2490、index.js:2364-2375）
```

三种状态下的真实结果：

| 她此刻的状态 | 用户插话后发生什么 | 用户感知 | 工作结果 |
|---|---|---|---|
| 空闲（没有 turn） | queue 提交 → 宿主开新轮，正常回答 | 正常，但有 ASR 整段 + 入框 + 首音延迟 | 无工作可打断 |
| 正在跑 turn（说话中或工具中） | queue 提交 → **next-turn 排队**，本轮继续跑完 | 说完后**没有任何即时反馈**（通话条仍是「她在想…」）；要等本轮结束才听到回应 | 工作保留，但插话被推迟，可能与工作脱节 |
| 正在朗读，用户持续发声 ≥2s | barge commit → **中止当前轮** | 停播 + 「已打断」提示 | **本轮中止**：`turn/end(aborted)` 仍落盘，已发生的 `tool/call`/`tool/result` 与中断的 assistant 文本都在历史里；丢的是**收尾与后续动作**，以及（现状）本轮的写回——见 §1.3 与 P0-2 |

补充读码事实：

- 通话条只显示三种静态文案（`在听你说` / `她在想…` / `她在说`）与计时（[client.js:1666]、[client.js:2686-2691]）；没有「第几步/在做什么/还要多久」。
- `callPhase='thinking'` 只在 ASR 提交那一刻置一次（[client.js:2416]），之后到下一次朗读/聆听才更新；整个工具轮期间它就是「她在想…」。
- 输入框忙时 `stepDelivery` 会等并重试，但**不是绝不丢**：30s 超时会丢弃并提示「发送失败：输入框一直忙」（client.js:2360），草稿里已有别的字时也会丢弃并提示「语音没有覆盖它」（client.js:2389）。另外「输入框忙」与「agent 忙」是两件事：agent 忙时输入框是 plain，消息会立刻以 queue 形式进入队列，用户看不到它去了哪。

### 1.2 定位一：工具调用与思考内容，在哪里被「展示 / 朗读 / 写进对话流」

| 通道 | 当前路径 | 工具调用 | 思考（reasoning） | 中间说明（commentary） | 最终回复 |
|---|---|---|---|---|---|
| 朗读（TTS） | `agent/assistant-stream` → `speakStreamFrame`（index.js:652-686） | 命中 `tool-call-delta` 即 `markWorkTurn`：整轮静音、已开口则 `cutSpeech`（index.js:635-648） | `reasoning-delta` 不在处理分支内 → **不朗读** | 在 tool-call 到达前可能已入队（700ms grace，index.js:607）；随后被 cut，**可能听到半句** | 轮末 `turn-stopping` 取最后一条 assistant 消息整段入队（index.js:706-733） |
| 展示（DSH 转录） | 宿主聊天渲染 | 工具卡片照常显示 | reasoning 行照常显示（`ReasoningRow`） | 作为 assistant 气泡显示 | 显示 |
| 展示（插件通话窗） | `HerVideoCall`/callbar | 不显示 | 不显示 | 不显示 | 不显示（只有状态灯） |
| 对话流（会话事实） | DSH session log | `tool/*` 独立事件 | reasoning 块 | `assistant/message`（与最终回复同型） | `assistant/message` |
| 记忆/写回 | `turn-stopping` → outbox（index.js:737-798） | 不进 | 不进（`messageTextOf` 只取 `type==='text'`，index.js:78-83） | 会作为「最后一条」进入 `assistant` 字段 | 同上 |

由此得到三个结论：

1. **工具调用本身没有进语音**，问题不在「念了工具名」，而在「工具之前的旁白可能被念一半」与「工具之后只念最后一条」这两个边界。
2. **思考内容没有进语音**（`reasoning-delta` 未处理），但**在转录里可见**；如果产品要求「不展示」，要么靠转录视图折叠（宿主已有 `foldedReplies`/`transcriptView` 设置，见 §1.5），要么在通话态加皮肤层隐藏。
3. **「不进对话流」目前没有判据**：中间说明与最终回复在会话里同型；唯一现成的判据是「本轮最后一条 assistant 消息」——它被 `turn-stopping` 当作「要念的那条」，也恰好是写回鱼脑的那条。这个判据可以直接升格为契约（§4.2 的 `final` 定义）。

### 1.3 定位二：插话时，执行中的轮次被怎样对待

DSH 的轮次模型（读 app.asar 内 `@deepseek-ai/dsh-agent-loop/src/agent.ts`、`inbox.ts`）：

- 一个 turn 由若干 step 组成；每个 step 开头 `preStep()` 从收件箱 `claim(target)`：**先取走全部 next-step，再取一条 next-turn**（agent.ts:290、inbox.ts:201-207）。所以「空闲时被 steer」也会在下一次 preStep 被消费（并开新轮）。
- `followup` = `send(msg,'next-turn',true)`；`steer` = `send(msg,'next-step',true)`；`inject` = `send(msg,'next-step',false)`（agent.ts:177-189）。
- **steer 的语义是「插到下一步」**：正在执行的工具不会被中断；工具结果落盘、`step/end` 之后，下一步的上下文里就带上用户这句话，同一轮继续；只要 `inbox.nextStep` 非空，turn 就不会结束（`turnEnds && inbox.nextStep.length===0` 才 `break`，agent.ts:378-383）。
- **直调 `agent.steer` 没有运行态检查**：宿主的 prompt 分支只按 `mode` 分发（commands.ts:399-400），空闲时 steer 会开新轮（wakeDriver 注释：「A wake sent while idle always opens its turn boundary」）；`session/steer-unavailable` 属于另一条 RPC——对**已排队消息**执行 steer 动作（commands.ts:511-521），与语音投递无关。
- **没有 `expectedTurnId`**：DSH 的 `steer` 不接受 turn 参数（agent.ts:181-183），宿主不会因为「轮已换」而拒绝；「轮已换」只能由插件自己比对 `turn/start` 记录得出（§4.10.1 的 `expired` 因此是插件自算，不是宿主拒绝）。

中止路径的两个真实后果（这是 P0 必须补的）：

1. **`agent/turn-stopping` 只在成功路径 dispatch**：`turnEnds && nextStep.length===0` 时才发（agent.ts:378-382）；abort 走 `catch` 直接 `throw`（agent.ts:405），只会落一条 `turn/end(aborted)`。而插件的轮次写回完全挂在 turn-stopping 上（index.js:737-798）——所以用户说「停」之后，这一轮（用户说了什么、她做到哪、为什么停）**永远不会进鱼脑**；`interruptNote` 只补一句「上一轮只念到 N 秒」（index.js:334-341）。表现为「她记得自己被打断，但不记得你叫她停」。
2. **先 steer、后 stop 会让指令滞留**：steer 已进 next-step，随后 `cancel({keepInbox:true})` 中止当前轮；`wakeRequested` 只在「abort 阶段收到唤醒型 send」或 maintenance 时置位（agent.ts:171-174、239-241），此前那条 steer 不会置位；driver 收敛时只在 `wakeRequested && hasPending` 才重启（agent.ts:279-281），于是 next-step 里的那条指令**无人唤醒**，要等用户下一句话（新 followup 开轮，`claim('next-turn')` 顺带取走）才会被消费。而 T 很可能已经说过「好，记下了，这一步完了就按这个来」——承诺落空且无提示。

对照 Lysmor 的现状：

- 语音投递走 composer `submit()`，它没有 mode 参数、固定 `submit('queue')`（facade.ts:196）；所以插件今天**没有任何路径**能 steer。
- 唯一会「影响执行中轮次」的路径是 barge-in 的 `agent.cancel({keepInbox:true})`（index.js:2372）：中止当前 turn，保留收件箱里排队的用户消息；代价是本轮收尾丢失 + 写回丢失（上面第 1 条）。
- 结论：现状是「**队列等待**」与「**中止**」二选一，缺的正是中间态「**插入并继续**」；而且中止还带两个坑（写回断点、指令滞留），P0 要一起补。
### 1.4 七个问题（后文设计逐条对应）

| 编号 | 问题 | 证据 |
|---|---|---|
| P1 | **相关插话被当成下一轮**：与当前任务直接相关的话（「改成用另一个文件」「先别删那个」）也要等本轮结束，且新一轮缺少「我正在做什么」的接续语境 | §1.1、§1.3；`submit('queue')`→`followup` |
| P2 | **无关插话没有即时回应通道**：只有等轮末，或取消工作；「立即响应」在架构上不存在 | §1.1 三态表；通话条无反馈 |
| P3 | **「只读回复」的边界靠 700ms 宽限 + 遇工具即掐**：旁白可能被念半句；工具轮结束只念最后一条（可能漏掉中间的必要交代） | index.js:607、635-648、706-733 |
| P4 | **没有进展信号**：工具执行期间通话条停在静态文案（且 `callPhase` 由播放态驱动：client.js:2309 在 speaking/listening 间切换，`thinking` 只在 ASR 提交时置一次 2416，所以工具轮常见「在听你说」），无步骤/耗时/在做什么；用户无法判断「她在干活」还是「她没听见」 | client.js:1666、2309、2416、2686-2691 |
| P5 | **打断即作废**：cancel 中止整轮，没有「停下这一小步、保留已完成、按新指令继续」的粒度 | index.js:2353-2378；agent.cancel 语义 |
| P6 | **中止轮不写回**：`turn-stopping` 只在成功路径触发，abort 后插件拿不到轮末钩子 → 被中止的那一轮永远不进鱼脑 | agent.ts:378-382、405；index.js:737-798 |
| P7 | **先 steer 再 stop 会让指令滞留**：cancel 保留 next-step 但不置 `wakeRequested`，收敛后不自唤醒，指令要等用户下一句话才被消费 | agent.ts:171-174、239-241、279-281；inbox.ts:201-207 |

### 1.5 与既有调研/设计的边界（避免重复）

- **03-realtime** 已覆盖：VAD/端点两层的必要性、barge-in 阈值与 backchannel 守卫、AEC、口型。本文不重复；只在 §3 引用其「barge-in 只停播、不解决未播文本」的结论，说明它同样没解决「插入并继续」。
- **2026-12-17-realtime-latency** 已覆盖：整段 ASR、首句 12 字、700ms grace、400ms 轮询、TTS 并发、工具轮静音（其 P0-2 建议 filler）、打点（P0-1）、事件推送（P1-4）。本文**不复述这些时延优化**；本文的 P0 改动直接建立在它的 P0-1/P0-2/P1-4 之上，只补它没有的「车道与插话路由」。
- **design-v3** 已有：D9 打断三态（backchannel/barge_in/stop）与「未播字符数」；单脑白名单 `SPEAK_SITES`（W1 主轮 / W2 cue→followup / W3 工具输出不朗读）。本文与 D9 兼容，但把 D9 的「打断」扩展为「插话路由」，并新增一条发言点（旁线会话）需要登记进白名单。
- 本文新增：**车道模型（W/T）、插话闸门（相关性路由）、steer 落点、可见性契约（final/commentary/tool 三级）、进度状态机**。

### 1.6 事实与证据级别

| 级别 | 含义 | 本文中的例子 |
|---|---|---|
| [本仓读码] | 作者读 Lysmor 仓库代码确认，给出行号 | VAD 700ms、queue 提交、markWorkTurn、turn-stopping 取最后一条 |
| [宿主读码] | 作者从 `D:/DSH/resources/app.asar` 解出 `@deepseek-ai/dsh-*` 源码确认 | steer/followup/inject 语义、composer submit 固定 queue、inbox placement |
| [未运行] | 只读代码，未在真实浏览器/会话里跑过 | 工具卡与 reasoning 行的实际渲染、steer 消息在转录中的即时外观 |
| [待验证] | 设计依赖但本机未验证的宿主能力 | 插件 `ctx.agents.create()` 创建旁线会话、侧栏是否隐藏、`setup` 里限制工具 |

> 包名与解出目录的对应：`dsh-agent-loop`→`agent-loop`、`dsh-api-session-controller`→`api-sess`、`dsh-client-ui-conversation`→`ui-conv`、`dsh-client-ui-chat`→`ui-chat`、`dsh-session`→`dsh-session`、`dsh-tools`→`dsh-tools`、`dsh-llm`→`dsh-llm`。本文引用宿主行号时用包名，便于对照 app.asar。

## 2. 外部项目清单（16 个仓库 / 17 条机制条目，按四条路线分组）

> 共 16 个仓库、17 条条目：`anthropics/claude-agent-sdk-python` 从两个角度各记一条（A4 插话语义 / C2 通道分层），其余一仓一条。
>
> 证据级别说明：**[已复核]** = 本文作者亲自抓取 raw 源码/协议文件核对过关键断言；**[源码·子代理]** = 调研子代理读了源码并给了行号，本文作者抽查了其中一部分；**[文档·子代理]** = 只读官方文档；**[未核实]** = 仅有线索。所有行号以 2026-12-17 抓取当天为准，上游改动后会漂移。

### 2.A 中途插话的三态：steer / queue / interrupt

#### A1 openai/codex —— `StartOrSteer` 单一入口 + `expectedTurnId` 乐观锁 + 不可 steer 阶段枚举
- **链接**：https://github.com/openai/codex （Apache-2.0，`pushed_at` 2026-12-17）
- **证据**：[源码·已复核] 协议层 `codex-rs/protocol/src/realtime.rs` 的 `RealtimeHandoffMode { Start, Steer }` 与 `TurnInputAccepted`、`SessionInputSaved`；[源码·子代理] `core/src/session/turn_input.rs`、`turn.rs`、`input_queue.rs`、`state/turn.rs`。
- **核心机制**：
  1. **一个决策点**：提交的输入是「开新 turn」还是「steer 当前 turn」，只由 `turn_input.rs` 决定；`StartOrSteer` 先尝试 `session.steer_input(...)`，拿到 `NoActiveTurn` 才降级为开新 turn（子代理读 `turn_input.rs:553-635`）。调用方不需要预判忙闲。
  2. **step 边界消费**：steered 输入进入 `ActiveTurn.pending_input`，在「下一次采样前」才写入模型历史；工具执行完、`has_pending_input` 为真时 `needs_follow_up = true`，本轮不结束、继续下一 step（子代理读 `turn.rs:591-614`、`807-824`）。
  3. **乐观锁**：`TurnSteerParams.expectedTurnId` 是前置条件，轮次已换则明确失败，绝不落到错误的 turn（[已复核] schema 文件 `TurnSteerParams.ts`）。
  4. **不可 steer 阶段显式枚举**：`NonSteerableTurnKind = "review" | "compact"`（[已复核]）。
  5. **语音侧三态**：`TurnInputAccepted.mode = Start|Steer`；另有 `SessionInputSaved`（「保存进模型历史，但不开 turn、不 steer」）——即**第三种处置：只记不说**（[已复核] `realtime.rs`）。
  6. **静默状态通道**：`RealtimeOutbound::QuietReasoningStatus` 把 reasoning 状态以 `[STATUS]` 前缀、≤256 字节送 UI，V1 解析器直接丢弃不朗读（子代理读 `core/src/realtime_conversation.rs:1289-1317`、`:3337-3340`）。
  7. **协议字段 `phase: Option<MessagePhase>`**：`Commentary | PartialAnswer | FinalAnswer` 定义在 `protocol/src/models.rs`，随 `ResponseItem::Message` 携带；`items.rs` 注释写明它「used by TUI rendering to distinguish mid-turn commentary from a final answer and avoid status-indicator jitter」；缺省 `None` 必须走降级契约（[已复核] models.rs、items.rs）。
- **可借鉴**：`StartOrSteer` 的「先试 steer、失败降级」消除了「用户说话时轮刚好结束」的竞态；`expectedTurnId` 可防止插话投错轮；`NonSteerableTurnKind` 让「不能插」成为显式状态而不是静默丢弃；`SessionInputSaved` 给「记下来但不打断」一个一等身份。
- **不能照搬**：Rust/JSON-RPC 的 app-server 架构；Codex 的 steer 面向单用户编码终端，没有「她在朗读」「backchannel」「第二条对话线」的概念；`[STATUS]` 是给模型读的标记而非 UI 字段，不能直接泄漏到界面。
- **对 Lysmor 的启示**：插件的语音投递应封装成 `admitUtterance(text, {expectedTurnId})`，内部实现「运行中→steer；无活动轮/已换轮→followup/新轮；不可 steer 阶段→排队并告知」；`SessionInputSaved` 正好对应我们的 `note` 路由（`agent.inject`）。

#### A2 anomalyco/opencode（原 sst/opencode）—— 持久化 inbox + `delivery` 可翻转 + 打断清理窗口 + `continued` 续跑
- **链接**：https://github.com/anomalyco/opencode （MIT，默认分支 `dev`；`sst/opencode` 会重定向到此）
- **证据**：[源码·子代理] `packages/core/src/session/inbox.ts`、`prompt.ts`、`run-coordinator.ts`（`dev` 分支新架构）。
- **核心机制**：
  1. **delivery 是一等字段**：`Delivery = steer | queue`，默认 `steer`（`prompt.ts:51` 的 `request.input.delivery ?? "steer"`）；同一条待处理输入可以在两档之间翻转，不需要撤回重发（`inbox.ts:275-295`）。
  2. **step 边界由纯函数 `plan(pending, reach)` 决定**：steer 永远先于 queued prompt 被消费；queued prompt 只在空闲边界（`reach='input'`）才提升；控制项（compaction/move）优先于 steer，且 steer 文本必须在压缩检查点之后 verbatim 保留（`inbox.ts:545-564`）。
  3. **打断的清理窗口**：`interrupt` 置 `stopping`；中断前记录的 wake 归旧意图丢弃，清理期间新到的输入算新准入、settle 后正常重启（`run-coordinator.ts:159-178`）。
  4. **`continued`**：中断后可以选择「在被中断的 turn 内继续」，而不是从零开新活（`run-coordinator.ts:17-21`）。
- **可借鉴**：「同一句话可先 queue 再翻 steer」对语音特别有用——ASR 结果先落一条 pending（默认 steer），若检测到轮已结束再翻 queue/新轮；「压缩时 steer 文本不进摘要」是一条我们也会踩的坑（compaction 后用户刚说的话被摘要吞掉）；清理窗口是 cancel 竞态的正解。
- **不能照搬**：Effect-TS + SQLite 的单体架构；`plan()` 的 `reach` 由 runner 在每个边界传入，插件层没有等价钩子；DSH 只有 `steer/followup/inject` 三个动作，没有「翻转已排队消息的 delivery」的 API。
- **对 Lysmor 的启示**：插件自建 `pendingUtterances` 表（id/text/delivery/createdAt/expectedTurnId），在 `agent/status` 与 `agent/inbox/*` 事件上维护；cancel 期间新输入先落表、待 `turn/end` 再投递；压缩（`dsh-command-compact`）期间禁止 steer、改投 followup。

#### A3 openinterpreter/openinterpreter（Codex 的 fork）—— 五态 admission 状态机
- **链接**：https://github.com/openinterpreter/openinterpreter （Apache-2.0；README 自述是 Codex 的 fork，旧 Python 实现已不在 main）
- **证据**：[已复核] `NonSteerableTurnKind = "review" | "compact"`；[源码·子代理] `codex-rs/tui/src/app_server_session/user_message_submission.rs:45-52`、`:218-247`、`:373-399`，`app-server/src/request_processors/turn_processor.rs`，`core/src/session/input_queue.rs:127-132`。
- **核心机制**：客户端把「用户说的一句话」的归宿显式建模成五态：`Started / Steered / StartResponse / Duplicate / Queued`；有活动轮先 `turn_steer(expectedTurnId)`，成功即 `Steered`；「不可 steer」降级 `Queued`；「轮已消失」清掉本地 active turn 改走新一轮。服务端输入队列写明「steer 优先于其它待处理输入」，并单独留 `queued_steer` 槽。
- **可借鉴**：这套枚举就是我们要在插件里实现的「插话回执」；`Duplicate` 态解决「同一次语音被两个轮询器重复投递」；降级链的每一步都有明确判据而不是 try/catch 吞异常。
- **不能照搬**：它是 Codex 的 fork，与上游 main 会漂移；协议与队列实现绑定 Rust 运行时；没有语音/朗读约束。
- **对 Lysmor 的启示**：`/voice/say` 的返回值直接照抄这五态（可改名 `steered|queued|started|duplicate|expired`），客户端据此显示「已插入当前工作 / 已排队 / 已开新轮」，而不是笼统的「发送成功」。

#### A4 anthropics/claude-agent-sdk-python（Claude Code 的 SDK）—— 反例：没有 mid-turn steer，只有排队 + interrupt + rewind
- **链接**：https://github.com/anthropics/claude-agent-sdk-python （MIT；配套 CLI 仓库 https://github.com/anthropics/claude-code 不含实现源码）
- **证据**：[源码·子代理] `src/claude_agent_sdk/client.py:290-332/410-439/612-692/697/790`、`_internal/query.py:147-153/1019-1022`。**未核实**：CLI 内部如何决定「排队还是插入」（闭源）。
- **核心机制**：`query()` 只把 user message 写进传输流，不做忙闲判断；`queued_turn_count(message)` 的注释直接说明「result 产出时 CLI 里还压着若干条 prompt，之后每条各产生自己的 turn」——即**运行中的话只会排队**；`interrupt()` 是独立的控制请求（仅 streaming 模式）；`rewind_files(user_message_id)` 按用户消息 UUID 回滚工作区文件，`resume` 恢复会话。
- **可借鉴**：「排队 turn 数」暴露给客户端，UI 可显示「已排队 N 条」；interrupt 走独立控制通道；文件级 rewind 让取消后可回到某个用户消息的快照；多 prompt 并存时的「读边界」划分（每次只取属于本次 prompt 的 result）。
- **不能照搬**：关键行为在闭源 CLI 内；Python 子进程 + NDJSON；DSH 已有 `steer/followup/inject` 一等 API，不需要再造队列。
- **对 Lysmor 的启示**：这是「steer 不是普遍能力」的证据——产品必须同时支持「只能排队」的宿主：当 `steer` 不可用时，用「排队 + 预录确认 + 进度」保证体验，而不是假设插话总能插入。另外，DSH 的 `followup` 正是它的 `queue`，我们的增量是在队列之上提供 steer 选项。
#### A5 aaif-goose/goose（原 block/goose）—— 反向样本：一个 session 只允许一个 run，语音 live 与 run 互斥
- **链接**：https://github.com/aaif-goose/goose （Apache-2.0；`block/goose` 重定向到此）
- **证据**：[源码·子代理] `crates/goose/src/agents/active_run.rs`（`ActiveRunRegistry`、`StartRunError`、`start_prompt_run`/`start_live`/`cancel_agent_run`/`remove_agent_run`）。**未核实**：上层收到 `AgentRunExists` 后是报错还是排队；`execute.rs`/`moim` 未读。
- **核心机制**：一个 session 同时只允许一个 agent run；重复提交直接返回 `StartRunError::AgentRunExists { run_id }`；语音/实时交互（live）与 agent run 互斥（`LiveVoiceInteractionExists`）；取消是指向 run 的 token；`remove_agent_run(session_id, run_id)` 只在 run_id 匹配时移除，防止旧 run 的收尾删掉新 run。
- **可借鉴**：把「语音交互中」当成一等状态并与 run 并列记录；错误里带回 `run_id`，让调用方据此决定排队/steer/报错；cancel 清理带 id 校验（防「旧 turn 清理删掉新 turn」）。
- **不能照搬**：goose 的选择是互斥，与 Lysmor「通话中她要能干活」相反——只能借状态建模，不能借策略。
- **对 Lysmor 的启示**：我们的 live 与 run **必须并存**，因此不能用「一会话一 run」的全局锁，只能用「一个 run 一个 steer 队列」；cancel 后带 turnId 校验再清理 UI 状态。

#### A6 cline/cline —— 两个中断域：整轮 abort 与「只打断当前模型请求」
- **链接**：https://github.com/cline/cline （Apache-2.0）
- **证据**：[源码·子代理] `sdk/packages/agents/src/agent-runtime.ts:613-614`（`abortController` 与 `modelSteerController` 两个域）、`:645-648`（`notifyPendingUserMessage()` 只 abort 当前模型请求，注释「running tools finish normally」）、`:918-929`（被打断后记录已生成部分 → `turn-finished` → `continue`）、`:650-666`（`abort(reason)` 才是整轮终止）。
- **核心机制**：**请求级中断**与**整轮中断**是两个独立的 AbortController。用户插话触发请求级中断：当前模型请求被 abort，**正在跑的工具照常完成**；已生成的部分内容被记录，随后 `continue` 继续循环（不抛错、不执行本次响应里尚未执行的 tool calls）。只有显式 `abort(reason)` 才终止整轮。
- **可借鉴**：这是「打断思考但不作废工作」的**中间档**——比 steer（等边界）更硬，比 cancel（整轮中止）更轻；「工具照常完成」明确划定了可打断的边界；部分内容保留使得续跑有上下文。
- **不能照搬**：TypeScript SDK 的运行时；DSH 只有整轮 `cancel`，没有请求级 abort 的公开 API（[待验证] 是否有内部等价物）。
- **对 Lysmor 的启示**：把 `work` 拆成三档：L1 `steer`（默认，等 step 边界）、L2 **请求级中断**（仅当当前在模型流式生成、无工具执行时，用 `cancel + followup(带已生成摘要)` 近似）、L3 `stop`（整轮取消，显式叫停）。DSH 缺 L2 时，L2 只在「无工具在跑」时启用，否则退回 L1（§4.3.5）。

### 2.B 插话判定与路由

#### B1 aurelio-labs/semantic-router —— 路由 = N 条 route + 分层阈值 + 未过线返回空 name + 可校准
- **链接**：https://github.com/aurelio-labs/semantic-router （MIT）
- **证据**：[源码·子代理] `routers/base.py:82-186`、`routers/indexed.py:33-137`、`routers/decision.py:19-52`、`routers/compose.py:14-99`、`calibration.py:1-28`。
- **核心机制**：每条 route 有原始分；阈值三层（单次调用 > route > router）；`_choose` 先按原始分排序、再用校准概率过滤；没有 route 过线时返回带 `calibrated` 标记的 `RouteChoice`，让调用方区分「没匹配」与「没校准」；`Chain` 组合子只把「没把握」的 query 交给下一个 router。
- **可借鉴**：把「这句话属于哪条线」做成可解释的分数与阈值，而不是 if/else 词表；`Chain` 天然对应「规则层（毫秒）→ 模型层（250ms）」的快慢级联；上游没有名为 `none-of-these` 的枚举：`_choose()` 在无人过线时返回 **name 为空的 `RouteChoice(calibrated=...)`**，靠 `calibrated` 区分「没匹配」与「没校准」——这是约定而非 API 保证。**我们**需要一个显式的「都不是」结果（§4.3.1），不要硬塞最接近的 route。
- **不能照搬**：它是文本分类库，没有「当前工作」上下文；`IndexedRouter` 需要 embedding 模型（通话路径上再加一个模型不划算）；1.x/0.x API 漂移；校准需要标注样本，冷启动没有。
- **对 Lysmor 的启示**：`src/router.js` 的接口按 `{route, confidence, calibrated, evidence}` 设计；先做无模型版（词表 + 与 digest 的实体重合 + 句式），攒够通话日志再拟合校准；阈值按场景分档（她在朗读时 `stop` 阈值调低）。

#### B2 RasaHQ/rasa —— 插话记成 `LoopInterrupted` 事件，而不是取消重来
- **链接**：https://github.com/RasaHQ/rasa （Apache-2.0，3.6.x）
- **证据**：[源码·子代理] `core/processor.py:856-886`、`core/actions/loops.py:14-41`、`core/actions/forms.py:392-421`、`shared/core/events.py:1820-1846`、`core/policies/rule_policy.py:254-281`、`rule_policy.py:1212-1224`（`LoopInterrupted(True)` 的发射点）。
- **核心机制**：长任务 = active loop；当一句话从「岔路」返回 loop 时，RulePolicy 发 `LoopInterrupted(True)`（`rule_policy.py:1212-1224`，`returning_from_unhappy_path`），告诉 loop「刚才那句已被别的策略消费，不要当 slot 输入」——**插话是事件，不是取消**；form 在「这一步取不到任何 slot」时抛 `ActionExecutionRejection`「本步弃权」，让其它策略接手。
- **可借鉴**：「插话 = 事件 + 打断标记」而不是「取消重来」；「本步弃权」原语（当前行动声明「这一步我不独占」）；把 `interrupted_count / last_interjection_kind` 作为后续策略的输入特征。
- **不能照搬**：Rasa 是回合制串行（`lock_store` 一会话一消息），照抄解决不了「立即响应」；它假设 action 短且可重新预测，DSH 的一轮是长时流式多工具；需要 stories/rules 训练。
- **对 Lysmor 的启示**：给每个工作轮维护 `WorkFrame {goal, step, status, interjections[]}`；插话时把 `status` 置 `interrupted` 并记类型；轮末把插话统计写进日志，作为阈值校准与「要不要先小结一句」的依据。

#### B3 OpenVoiceOS/ovos-core —— round 一等对象 + 定向 stop / 全局 stop + handler 生命周期元事件
- **链接**：https://github.com/OpenVoiceOS/ovos-core （Apache-2.0，`dev`）
- **证据**：[源码·子代理] `ovos_core/intent_services/working_session.py:1-34`、`ovos_core/intent_services/stop_service.py:38-56`、`ovos_core/intent_services/converse_service.py:25-55`、`ovos_core/intent_services/dispatcher.py:15-42`。
- **核心机制**：每句话一个 transient `round`（`utterance_id` 键，不落盘，未闭合超 32 个淘汰最老）；stop 分「定向 stop（最近一个活跃可停的 handler）」与「全局 stop」；dispatcher 对每个 handler 恰好发一个终态事件（complete/error/timeout），默认超时 5 分钟；converse 让技能短暂占住话轮并带超时。
- **可借鉴**：round 对象让「插话与工作如何对齐」有锚点；stop 分级（停最近的动作 vs 停一切）；进度摘要只允许用 handler 的元事件（start/step/terminal），天然不泄露参数；「占话轮 + 超时」对应「她在追问时用户下一句应优先当回答」。
- **不能照搬**：消息总线 + 插件技能架构，依赖 OVOS 生态；它的 stop 是停技能/停音频，不是取消 agent 推理轮；大量语义在外部规范文档里（子代理未读规范原文）。
- **对 Lysmor 的启示**：`voice.js`/`index.js` 引入 `round` 记账（`{roundId, kind, openedAt, closedAt, resolution}`）与 `floorHolder`（她追问时占话轮，超时释放）；取消分 `stopTargeted`（停播 + 下一步让出，不销毁）与 `stopAll`（真 cancel）。

### 2.C 通道分层与「状态下沉」

#### C1 openai/openai-cookbook（GPT-5 prompting guide）—— tool preamble 与「commentary 先于 analysis」
- **链接**：https://github.com/openai/openai-cookbook （MIT）
- **证据**：[文档·子代理] `examples/gpt-5/gpt-5_prompting_guide.ipynb`、`gpt-5-1_prompting_guide.ipynb` 原始 ipynb JSON（行号为 ipynb 源码行）。
- **核心机制**：模型被训练成用「tool preamble」边说边干（一次性 upfront plan + 持续进度更新）；`<user_updates_spec>` 把频率写成硬规则（「每 6 个 execution step 或 8 次 tool call 至少一次」「每次更新至少一个具体成果」）；`<user_update_immediacy>` 要求「先发 commentary 再采样 analysis」，理由是感知延迟。
- **可借鉴**：进度播报的**频率由 step/tool 计数驱动**而不是定时器；「commentary 先行」改善感知延迟；「至少一个具体成果」避免念废话。
- **不能照搬**：这是 prompt 约定而非协议强制，非 GPT-5 系模型不保证遵守；数字是为文本终端调的，语音场景要重调；Lysmor 的用户要求「只读回复」，所以 commentary **不能照它那样念出来**，只能作为进度素材（见 §3 的反例讨论）。
- **对 Lysmor 的启示**：把「进度更新」写进 W 的 system 段（每 N 步或每 M 秒一句 ≤20 字的进展，必须含具体成果），但**只用于 UI 进度与 T 的 digest，不进 TTS**；把「先说话」交给 T（§4.2），而不是让 W 念 commentary。

#### C2 anthropics/claude-agent-sdk-python —— 同一条消息流里用「块类型」分层
- **链接**：https://github.com/anthropics/claude-agent-sdk-python （MIT）
- **证据**：[源码·子代理] `src/claude_agent_sdk/types.py:1436-1467`、`:1635-1668`、`:1962-2030`。
- **核心机制**：`AssistantMessage.content` 是 `list[ContentBlock]`，块类型为 `TextBlock / ThinkingBlock(signature) / ToolUseBlock / ToolResultBlock`；另有非内容消息 `SystemMessage(subtype,data)`、`ResultMessage`、`StreamEvent`。消费者用类型过滤，不解析文本前缀。
- **可借鉴**：把「思考/工具/文本」做成**类型**而不是布尔字段；thinking 块带 `signature` 说明「不朗读 ≠ 可丢弃」，会话记录必须保留；状态与统计走独立消息类型，不能塞进 assistant 文本再解析。
- **不能照搬**：这是 Python SDK 的客户端类型，不是 wire protocol；`signature` 依赖 Anthropic 的 thinking 校验；SDK 里没有 TodoWrite/status 事件。
- **对 Lysmor 的启示**：`bridge.js` 做唯一归一化点，产出 `{kind: 'thinking'|'tool_use'|'tool_result'|'text'|'status', ...}`；下游（voice/UI/记忆）只 switch 一次；reasoning 必须留在会话与转录里，只是不朗读。

#### C3 anthropics/claude-code —— 状态栏作为独立于对话流的「状态汇」（仅文档级证据）
- **链接**：https://github.com/anthropics/claude-code （仓库**不含** CLI 实现源码；本节只依据官方 docs）
- **证据**：[文档·子代理] docs.claude.com 的 statusline 页面全文；子代理用 contents API 核对过仓库根目录无 CLI 代码。**未核实**：thinking 行如何折叠、TodoWrite 如何渲染。
- **核心机制**：状态栏是一个独立行，接收 JSON（cwd/session/model/cost/context_window 等）并渲染；它不替换原有 footer，属于「与转录分开的状态通道」。
- **可借鉴**：「进度/状态」与「对话流」是两个通道，各有自己的渲染位置与数据契约；状态数据优先用宿主可精确计算的事实（step、耗时、token），而不是模型措辞（会幻觉）；`transcript_path` 作为一等字段，UI 可自行读转录做二次渲染。
- **不能照搬**：进程外 shell 脚本扩展点；闭源、无法核实内部折叠策略；单行文本不是富 UI。
- **对 Lysmor 的启示**：通话界面新增状态区，数据源是 DSH 的 `session/event`（step/tool/耗时），**永不进语音**；用户问「你在忙什么」时用模板口述状态，而不是让模型自由发挥。

#### C4 home-assistant/core（Assist / Conversation）—— 字段级隔离：content / thinking_content / tool_calls 是不同字段
- **链接**：https://github.com/home-assistant/core （Apache-2.0，`dev`）
- **证据**：[源码·子代理] `components/conversation/chat_log.py:160-162/290-326/415-439`、`components/conversation/default_agent.py:477-575/1724-1785`。
- **核心机制**：`AssistantContent` 有 `content`、`thinking_content`、`tool_calls` 三个字段，工具结果另设 `ToolResultContent`；默认 agent 收尾用 `async_add_assistant_content_without_tools(...)` 只写纯文本；`continue_conversation` 是「最后一条 content 是否以问号结尾」的标点启发式；默认 agent 是确定性级联（trigger → intents 逐个试 → gazetteer → 显式 `NO_INTENT_MATCH`），「没匹配就把句子留给调用方」。
- **可借鉴**：**字段级隔离是「不展示/不朗读工具与思考」最干净的实现**——不是靠 UI 过滤或朗读层静音，而是写入时就分字段；确定性优先、模型兜底；「无匹配」显式返回并带一句可说的话；优先级规则写死（自定义句子 > 内置）。
- **不能照搬**：HA 的 intent 依赖 hassil 模板匹配与实体注册表；`continue_conversation` 只是标点启发式，不能当话轮状态唯一依据；默认 agent 不做工具循环。
- **对 Lysmor 的启示**：转录写入改成三字段 `content`（可朗读/可展示）/`thinking`（仅日志）/`toolCalls`（仅日志或折叠），朗读层只订阅 `content`；路由实现「确定性优先」；话轮是否继续用显式 `expectsReply` 字段而不是猜标点。

#### C5 ag-ui-protocol/ag-ui —— 结构化 activity 流与独立 id 空间
- **链接**：https://github.com/ag-ui-protocol/ag-ui （协议仓库，[文档·子代理]）
- **证据**：[文档·子代理] 官方事件协议文档。**未核实**：具体 SDK 的默认展示实现。
- **核心机制**：事件分为多条并行的流（文本、工具调用、状态、活动）；`ActivitySnapshot`/`ActivityDelta` 带 `activityType`、结构化 JSON content 与**独立的 messageId 空间**（不能与 text/reasoning 复用 id）；`ReasoningMessage*` 只暴露 summary/partial，不暴露原始 CoT。
- **可借鉴**：进度/活动是**结构化事件**而不是模型正文截断；活动有独立 id 空间，便于 UI 做增量更新与去重；reasoning 以 summary 形态对外。
- **不能照搬**：它是面向 UI 的跨端协议，DSH 已有自己的 session projection 与事件流；引入会重复。
- **对 Lysmor 的启示**：§4.4 的 `/voice/events` 与 digest 按「结构化活动 + 独立 id」设计（`activityId` 与语音 `sentenceId` 分开），不要复用 assistant 文本或它的 id。


**补充（不单列条目，详见子文件 02）**：google-gemini/gemini-cli 的 `settingsSchema.ts` 把 `inlineThinkingMode` 默认设为 `'off'`、标题栏用 `◇ Ready / ✋ Action Required / ✦ Working` 三态（状态在标题而非正文）；OpenHands 的 `splitInlineThink` 在渲染前保守剥离开头的 `<think>` 块（只在开头、只剥首个、未闭合按流式处理）。前者支撑「思考默认不展示」，后者是 §4.1「朗读前防御性剥离」的依据。

### 2.D 双线并行与异步工具

#### D1 livekit/agents —— 异步工具：首次 `ctx.update()` 就把控制权还给 LLM；延迟回复两套模板；`with_filler`
- **链接**：https://github.com/livekit/agents （Apache-2.0）
- **证据**：[已复核] `voice/events.py` 的 `RunContext.update` docstring（「The first update releases control to the LLM with message as the tool's synthetic return; subsequent updates are coalesced into a deferred reply」）；[源码·子代理] `voice/tool_executor.py:339-720`、`llm/async_toolset.py:37-55`、`voice/agent.py:898-1171`。
- **核心机制**：工具在 `asyncio.create_task` 里跑，`await first_update_fut` 先把「第一条进展」当成工具返回值释放当前步（等价于非阻塞）；后续 update 合并成一次延迟回复；`_deliver_reply` 等会话空闲后按「结果还在对话尾部 / 已被新消息压过去」选两套模板（尾部→总结；被压过→只补没说过、可空回复）；`silent=True` 时只让模型看到、不要求说话；`with_filler` 在会话空闲达阈值时自动播 filler；`AgentTask` 是「会话交棒给子任务」而非并行。
- **可借鉴**：「进度即返回值」的协议（第一次 update 释放控制权 + 限制 `tool_choice=none` 防重复调用）；延迟回复的去重模板；filler 的「空闲阈值」触发条件；工具生命周期事件（started/updated/ended）直接可做 UI 进度。
- **不能照搬**：Python + LiveKit AgentSession/AgentActivity 运行时；`generate_reply` 与我们「话由 DSH 会话生成」的单脑约束不同层。
- **对 Lysmor 的启示**：DSH 没有「异步工具返回值」，但有**后台任务**（`run_in_background` + jobs 轮询）——用提示词契约把长命令赶进后台，等价于「第一次 update 释放控制权」，让 step 边界快速到来，steer 的等待从「工具时长」降到「一次模型往返」。

#### D2 pipecat-ai/pipecat —— 异步工具的三条消息 + 常驻说话策略 + 真取消工具
- **链接**：https://github.com/pipecat-ai/pipecat （BSD-2-Clause）
- **证据**：[已复核] `async_tool_messages.py` 的 `_STARTED_DESCRIPTION`；[源码·子代理] `services/llm_service.py:1421-1500/2240-2330`、`processors/aggregators/async_tool_messages.py`、`utils/async_tool_cancellation.py`、`frames/frames.py:2877-2905`。
- **核心机制**：`register_function(..., cancel_on_interruption=False)` 把工具标为异步——LLM 不等结果继续对话，结果稍后以 developer 消息注入；三条消息：`started`（role=tool，「还在跑，别重复调用、别编结果」）、`intermediate`（role=developer）、`final`（role=developer，取消也走 final）；常驻指令要求「先回答用户还没答的话，再把结果补在同一条回复末尾，已说过的不重复」；提供 `cancel_<name>` 工具并注明「只有真取消才算取消，嘴上说取消不算」。
- **可借鉴**：「先答用户、后补结果、不重复」的顺序契约（可直接改写成中文进 W 的提示词）；「中间结果不解除超时」；「取消要真取消」的补丁工具设计；started 消息明确告诉模型「别编结果」。
- **不能照搬**：Python 帧流水线；它的 developer 消息可直改对话上下文，我们只能靠 steer/followup/inject；不同实时服务对中间结果支持不一。
- **对 Lysmor 的启示**：W 收到 steer 的插话后，下一 step 的第一句应是「回答用户」，然后继续任务并汇报进展——这条要写进 section；后台结果回注时附「先答用户、别重复」的外包装文本。

#### D3 openai/openai-realtime-agents —— chat-supervisor：用「必须先说一句」覆盖阻塞（并非真并行）
- **链接**：https://github.com/openai/openai-realtime-agents （MIT；仓库约 11 个月未推送）
- **证据**：[源码·子代理] `src/app/agentConfigs/chatSupervisor/index.ts:25-112`、`supervisorAgent.ts:94-317`；[本文复核] 只核对了 README 层面的双 agent 结构，未逐行复核 TS。
- **核心机制**：前台实时语音 agent 只挂一个工具 `getNextResponseFromSupervisor`；系统提示强制「调用该工具前必须先说一句 filler，且之后必须调用」；后台 supervisor 是 gpt-4.1，带自己的工具集，同步阻塞地跑多轮工具循环；本质是**用 filler 覆盖静默**，不是并行。
- **可借鉴**：「先接过话头再干活」的提示契约与 filler 词表；「前台只负责说、后台只负责查与做」的角色切分。
- **不能照搬**：需要第二个 LLM 直接决策（违反单脑）；工具循环期间前台拿不到新指令；React/Next.js 演示、久未更新；英文客服词表。
- **对 Lysmor 的启示**：不要复制「双脑 + filler」，而要复制它的「契约」：**任何会让用户等待的动作之前，必须先有一句来自会话的短句**——在我们的设计里这句由 T 承担（或 P0 的预录 ack），而不是让 W 念 commentary。

## 3. 共性结论（每条带反证条件）

| # | 结论 | 证据 | 反证条件（什么时候它不成立） |
|---|---|---|---|
| C1 | **「插话」的默认处置是 steer，不是 queue 也不是 cancel。** Codex 的 `StartOrSteer` 先试 steer、失败才开新轮；opencode 的 `delivery` 默认就是 `steer`；LiveKit/pipecat 的异步工具让对话在工具运行中继续。 | §2.A1、§2.A2、§2.D1、§2.D2 | 若宿主没有「下一步收件箱」（DSH 的 `steer` 被移除），三态退化为 queue/cancel，本设计的 P1 车道成为唯一解 |
| C2 | **steer 的生效粒度是 step 边界，不是抢占正在跑的工具。** Codex 在「下一次采样前」才把 pending input 写进历史；opencode 由 `plan()` 在边界消费；DSH 的 `preStep` claim 同构。 | §2.A1、§2.A2、§1.3 | 若未来宿主提供工具级取消/异步工具返回值（LiveKit 的 `ctx.update` 等价物），边界延迟可降到毫秒级 |
| C3 | **「立即响应」必须由另一条通道保证，不能指望工作轮。** 所有样本要么用 filler/ack 覆盖阻塞（chat-supervisor、bolna），要么把工具做成非阻塞（LiveKit/pipecat）；没有人靠「让工作轮更快」来解决长工具期间的对话。 | §2.D3、§2.D1、§2.D2 | 若长工具全部后台化且 step 边界 ≤1s，单线 steer + 预录 ack 就够，第二条会话可省 |
| C4 | **「思考/工具」与「对用户的话」在上游是协议级分层，不是前端猜。** Codex 有 `MessagePhase`、`TurnItem`、`QuietReasoningStatus`；Claude SDK 有 `ThinkingBlock/ToolUseBlock/TextBlock`；GPT-5 有 reasoning item 与 message item。 | §2.C1、§2.C2、§2.A1、§2.C4 | DSH 没有 phase 字段，只能按「轮末最后一条 + 是否晚于最后一个 tool/result」派生；若派生判据在真实轮次里误判 >5%，需要推动宿主加 phase |
| C5 | **「状态下沉」是独立通道：可显示、不可朗读、可查询、不可混入对话流。** Codex 的 quiet 通道限长 256 字节且 V1 直接丢弃；Claude Code 的状态栏是独立行 + JSON；OVOS 只发 handler 元事件。 | §2.A1、§2.C3、§2.B3 | 若状态通道需要模型措辞（例如「她此刻的心情」），只能由会话生成后降级为文本，不能用宿主计数器替代 |
| C6 | **取消是显式意图，不是插话的副作用；且 cancel 有清理窗口。** Codex 把 `turn/interrupt` 做成独立 RPC；opencode 的 interrupt 区分「旧意图的 wake」与「清理期的新准入」；pipecat 要求「真取消，嘴上说取消不算」。（**例外**：§4.3.5 的 L2 在「无工具执行的流式阶段」用 `cancel + followup` 近似请求级中断，属有意偏离；若产品不接受，删掉 L2、只留 L1/L3。） | §2.A1、§2.A2、§2.D2 | 若用户把「打断朗读」也视为「停止工作」，则 barge 即 cancel 是合理产品选择——但那需要产品明确，而不是实现默认 |
| C7 | **后台结果回到对话时有顺序契约：先答用户、后补结果、不重复。** pipecat 的常驻指令与 LiveKit 的两套延迟回复模板是同一结论的两种写法。 | §2.D1、§2.D2 | 若结果已过时或无价值（用户已换话题），允许空回复；契约要允许「什么都不说」 |
| C8 | **相关性判定要可解释、可校准、允许「都不是」。** semantic-router 的分层阈值 + 未过线返回空 name + 单调校准（「都不是」由调用方约定）；Rasa 把插话记成事件特征；OVOS 用 round 记账。 | §2.B1、§2.B2、§2.B3 | 若标注样本始终不足（<50 条），校准不可行，只能用固定阈值 + 规则兜底 |
| C9 | **多数系统宁可串行也不并发：语音 live 与 agent run 互斥（goose `LiveVoiceInteractionExists`）、运行中的输入只能排队（Claude Code 无 steer）、工具调用阻塞对话（chat-supervisor）。** Lysmor 要的是「并存」，必须显式设计并发，而不是默认获得。 | §2.A4、§2.A5、§2.D3 | 若 DSH 后续提供「同一会话多路并发」或异步工具返回值，第二条会话的必要性下降 |

三条横向观察（对设计取舍影响最大）：

1. **开源里没有真正的「双脑并行」样本。** chat-supervisor 是「阻塞工具 + filler 覆盖」，LiveKit 的 `AgentTask` 是「会话交棒」，pipecat 的异步工具是「同一会话不等结果」。真正并行的只有「异步工具 + 延迟回复」。→ Lysmor 若要第二条对话线，必须清楚它是**补充**（保证长工具期间也能对话），而不是主流架构的复刻。
2. **所有样本都把「用户可见文本」与「内部过程」分开存储与分发**，没有一个是「先全念、再靠前端过滤」。→ 我们的 `final/commentary/tool` 契约与上游同构，不是发明。
3. **「进度」全部来自宿主事实（step/tool/耗时），没有一个依赖模型自述。** → 通话条与 T 的 digest 必须用 `session/event` 计算，不能让模型自己说「我在第 3 步」。

### 3.1 一条被明确否定的外部建议

两个子代理都建议「工具轮不要整轮静音，把工具前的 commentary 念出来当进度播报」（依据 GPT-5 的 tool preamble 与 LiveKit 的延迟回复）。**本文不采纳**，理由：用户的要求是「不要把她调用工具的过程和她的思考内容读出来（仅读对用户的回复），也就是不展示、不朗读、不进对话流」。commentary 正是「调用工具的过程」，念它违反需求。可采纳的是它的**结构**：commentary 仍然产生、仍然进会话上下文与 UI 进度，但**不进 TTS**；用户需要的那句「我在听」由 T 或预录 ack 提供。这一条会写进 §4.7 的「放弃的建议」。

### 3.2 设计取舍：为什么是「默认单线、按需升级双线」而不是二选一

两条路线都能自洽：

| 维度 | 单线（steer 为主 + 长工具后台化 + 预录 ack） | 双线（W + T side 会话） |
|---|---|---|
| 无关闲聊的实质回应 | 要等 step 边界（后台化后 ~1–2s，长同步工具时更久） | 独立会话，~1s，且不污染 W 上下文 |
| 工作上下文洁净度 | 闲聊进入 W 的下一步上下文 | W 不受影响（只按需 inject 摘要） |
| 实现成本/风险 | 低（只改投递与提示词） | 中高（会话生命周期、双上下文、播放仲裁） |
| 依赖 | 仅 `agent.steer/followup` | 额外依赖 `agents.create` + side 会话 + 工具禁用 |
| 失败模式 | 长工具期间「只能确认、不能实质回答」 | 两个声音、身份漂移、会话泄漏 |

**结论**：把单线作为 **P0**（保证「不再等、不再作废、有确认、有进度」），把双线作为 **P1**（只在「W 正被长工具占住」或「判定为无关闲聊」时启用）。闸门决定何时启用 T——这不是「二选一」，而是「默认单线、必要时升级」。这样即使 `agents.create` 在某个宿主版本不可用，产品仍然可用（降级为 P0）。

## 4. 最优设计与改动建议（按优先级）

### 4.0 总览：两线一闸（按需启用），三条不变量

设计目标可以拆成三句互不冲突的约束：

1. **她的话只有一种进语音：final。** 工具、思考、工具前的旁白都不进语音；语音里出现的每一句都是「对用户的回复」。
2. **用户的每一句话都必须被立刻接住。** 接住不等于马上办完：立刻有一句回应（确认或闲聊），同时按这句话的性质决定它去哪条线。
3. **工作线不因为对话而作废。** 只有显式「停/取消/改方向」才中止工作；其余最多是「插入下一步」或「记下来等这轮做完」。

```text
                         ┌──────────────────────────────┐
  用户语音 ──ASR(final)──▶│  闸门 Gate                    │
                         │  规则(0ms) + 分类(≤250ms)      │
                         └───────┬───────────┬──────────┘
                    work/stop    │           │  talk/newtask/note
                                 ▼           ▼
                 ┌───────────────────────┐  ┌──────────────────────────┐
                 │ 工作线 W（主会话 turn）│  │ 通话线 T（side 会话）     │
                 │ steer→下一步 / cancel  │  │ 只说话、不调工具、不写记忆 │
                 │ 工具+思考：不朗读不进流 │  │ 回复立刻 TTS             │
                 └───────────┬───────────┘  └────────────┬─────────────┘
                             │ 只把 final 送 TTS          │
                             ▼                            ▼
                 ┌──────────────────────────────────────────────┐
                 │ 播放仲裁：用户插话 > T > W final；可 duck/停播 │
                 └──────────────────────────────────────────────┘
                             ▲
                 ┌───────────┴──────────────┐
                 │ 进度状态机（session 事件） │→ /voice/events → 通话条 + T 的 digest
                 └──────────────────────────┘
```

三条不变量（任何实现都必须满足，否则方案不成立）：

| 不变量 | 含义 | 违反的后果 |
|---|---|---|
| I1 单脑 | 她说的每一句都由一个 **DSH 会话**生成；插件不直接编话、不拿旁路 LLM 当嘴 | 人格漂移、记忆分裂、无法审计 |
| I2 单轮一驱 | 一个会话同一时刻只有一个 turn 在跑（DSH 的硬约束） | 想要「边聊边干」就必须有第二条会话，或接受插话等边界 |
| I3 事实源唯一 | 会话日志是事实源；旁线不复制主会话历史，只按需注入摘要 | 两份历史互相污染 |

### 4.1 可见性契约：final / commentary / tool 三级

今天「哪条算她的话」没有显式定义，只有两个巧合：`markWorkTurn` 让工具轮整轮不念，`turn-stopping` 念「最后一条 assistant 消息」。本设计把它升格为契约：

| 级别 | 定义 | 语音 | 通话 UI | 转录 | 写回鱼脑 | 进入 T 的上下文 |
|---|---|---|---|---|---|---|
| **final** | 一轮中**最后一条** assistant 文本消息，且位于最后一次 `tool/result` 之后（若本轮有工具）；否则就是本轮唯一/最后一条文本。**另加「已播即算」**：一旦某句入队并播放，就视为对用户说过的话（provisional），即使后续 steer 延长本轮、它回溯性地不再是轮末最后一条 | ✅ 朗读 | ✅ 对话气泡 | ✅ 显示 | ✅ 写回 = 已播句子 ∪ 轮末 final（取并集） | ✅ |
| **commentary** | 同一轮里其余 assistant 文本（工具前的「我看一下」「先查一下」） | ❌ | ❌ | 折叠（默认） | ❌ 现状本来也只写最后一条 | 仅以「进度摘要」形态进入，原文不注入 |
| **tool** | `tool/call`、`tool/result`、`reasoning-*` 块 | ❌ | ❌ | 折叠（默认） | ❌ | 只折算为进度（类别/状态/耗时），不含参数与结果 |

判定实现（全部落在插件侧，不需要改宿主）：

- **流式阶段**：`speakStreamFrame` 只处理 `text-delta`（现状，index.js:671-677）；遇到 `tool-call-delta`/`block-start(tool*)` 就进入 work 态并 `cutSpeech`（现状，index.js:635-648）。新增：work 态下把后续 text-delta 记为 commentary，不入队。
- **轮末阶段**：`turn-stopping` 扫描 `session.ownEvents()`（现状，index.js:716-723）时，新增两个判据：① 该消息之后必须没有新的 `tool/call`；② 若本轮存在 `tool/result`，该消息必须晚于最后一个 `tool/result`。不满足 → 本轮无 final，**不朗读**。这修掉一个现存缺口：如果一轮以工具结束、模型没写收尾文本，现状会把工具前的旁白当成 final 念出来。
- **写回**：现状已经只取最后一条 assistant（index.js:751-766），与新契约一致；只需按同一判据过滤，避免把 commentary 当 final 写进鱼脑。
- **朗读前的防御性剥离**：即使 reasoning 不进处理分支，某些模型仍会把思考写进正文（`<think>...</think>`）。朗读前做一次**保守剥离**（照 OpenHands 的 `splitInlineThink`：只在开头、只剥首个、未闭合按流式处理，§2 子文件 02），避免把思考念出来。
- **不变量 1 的精确表述**：`语音里不出现 tool/reasoning/未播 commentary`；「轮末最后一条」只是判 final 的近似，不能反过来用「final」描述流式阶段已经播出的句子（§6 R10）。
- **更彻底的做法（数据层隔离）**：home-assistant 的 `ChatLog` 把 `content` / `thinking_content` / `tool_calls` 做成三个字段，写入时就分开，朗读只订阅 `content`（§2.C4）。DSH 的 assistant 消息本身只有 content 区块，插件改不了写入；但可以在自己的投影层（`bridge.js`/转发给 TTS 与 T 的那一层）做同样的三字段归一化，效果等价：**朗读/对话流吃 `content`，转录/审计吃三份**。
- **转录折叠（审计视图，不是「不展示」）**：宿主已有 `transcriptView`（compact/standard/detailed/verbose）、`foldedReplies`（all/final）、`collapseTiming`（completion/next-input）三个设置（chat-settings.ts:26-33、presentation-policy.ts:27-60），`foldCompletedTurns=true` 时**完成的轮**会把过程行折进整轮控制，且是全局设置。因此 `foldedReplies='final'` + `compact` 只是「审计视图更清爽」：**进行中的轮、展开后、未完成的轮过程行仍可见**。真正的通话期隐藏见 §4.6 **P1-6（皮肤，需 DOM 实测）**或产品认可口径；不要再把它写成「零侵入实现不展示」。

由此，「工具调用与思考不进对话流」有了可验收的定义：
- **语音流**里不出现 tool/commentary（可用打点断言）；
- **写回鱼脑的轮次记录**里不出现 tool/commentary（现状已满足，补判据后严格满足）；
- **通话 UI** 不渲染 tool/commentary（现状通话条本来就不渲染，只需不新增）；
- **T 的上下文**只拿 final 与进度摘要，不拿原文（§4.2.2）。

### 4.2 两条车道

#### 4.2.1 工作线 W：主会话，改造点只有四个

W 就是今天已绑定的 DSH 会话与它的 turn，**不需要新建任何东西**。要改的是四处：

1. **入口**：语音不再走 composer 的 `inputActions.submit()`（它写死 queue，facade.ts:196），改走插件新路由（如 `POST /__lysmor-companion/voice/say`），由插件拿 `resolveAgent(sid)` 直接调 `agent.steer()` / `agent.followup()` / `agent.cancel()`。这样才拿得到 mode。
2. **插话**：相关的话 `steer`（next-step，下一步被 claim，同一轮继续；agent.ts:181-189、201-207）；`agent/inbox/claimed` 事件可回报「已在下一步接住」。
3. **中断语义**：barge-in 只做「停播 + 清未播 + 上报已播边界」，**不再默认 cancel**；取消只由闸门的 `stop` 触发（§4.3）。这直接修掉 P5。
4. **朗读**：按 §4.1 只念 final；工具轮不再依赖「整轮静音」这一个粗暴开关，而是「work 态下 text-delta 一律记为 commentary」。

一个容易被忽略的细节：DSH 的 `claim('next-turn')` 会**先清空 next-step 队列**再取一条 next-turn（inbox.ts:201-207）。这意味着 steer 的消息无论 agent 当时是运行还是空闲，都会在下一次 preStep 被消费；空闲时 steer 等价于「开一个新轮」。所以插件可以统一用 steer 处理「马上要她看到」的话，用 followup 处理「排到本轮之后」的话，不需要自己维护两套队列。

#### 4.2.2 通话线 T：一个可选的对话会话（载体三选一，均待验证）

**什么时候需要 T**：I2 决定了一个会话同时只能跑一个 turn。W 处在 step 边界时（多数时刻），单线 steer 就够；但只要 W 正被一个长工具占住（step 边界迟迟不到），同一会话内就只能等，而且与工作无关的闲聊也不该塞进 W 的上下文。T 是为这两种时刻准备的**升级路径**：默认单线（§3.2），当 W 被占住或闸门判为 `talk` 时才启用。**P0 阶段没有 T，用预录 ack 顶替这一职责；T 在 P1 上线后接管。**

**载体不是既定的（这是本文最需要实测的地方）**。宿主里的「side conversation」是一个 **fork 构造**：`fork(at completed prefix)` + `meta{origin:'side', parentSession}` + `createFromData` + `workspace.attachSession(childId)`（commands.ts:300-317），它会继承父会话前缀、被钳在 completed prefix、并归入同一 workspace。而 P1-2 提议的 `agents.create` 是**全新会话 + 一个 `origin:'side'` header**（dsh-agent/src/index.ts:67-133）——两者在继承历史、面包屑、工作区归属、持久化上都不同构。

另外，**「subagent/side 不出现在侧栏」这条我只在 `search()` 里读到过滤**（list.ts:181-183），而 `ApiSessionList.list()`（list.ts:110-143）对 `origin` 没有任何过滤；`ConversationSession.tsx:90-92` 是面包屑上溯逻辑。所以「侧栏隐藏」**[未验证]**，不能当验收基线。

| 选项 | 做法 | 优点 | 代价/风险 |
|---|---|---|---|
| **O1 fork 型 side** | 走宿主的 fork（`origin:'side'`，继承前缀），插件持有子会话 | 宿主语义完整（面包屑、workspace 归属、可能的隐藏规则）；T 天然知道前情 | 需要 session controller 的 fork 能力（插件能否调 [待验证]）；T 会继承工作历史（含工具/思考）→ 必须投影裁剪 + 契约约束；每次通话一个 fork |
| **O2 新建会话** | `agents.create` + `meta{origin:'side', parentSession}` | 上下文最干净（不继承工具细节）；装配完全由插件控制 | 侧栏/工作区归属/清理都要自理（可能落「未分组」）；header 的 `origin:'side'` 是否产生面包屑 [待验证] |
| **O3 subagent 承载** | 用 `dsh-subagent` 的父子生命周期 | 天然父会话归属与清理收口；并发受限可控 | 它是模型面工具（`spawn/continuation`），插件直接调用 [待验证]；subagent 有 delegationDepth 等自身语义 |
| **O4 不做** | 只有 W，加预录 ack | 零新增依赖，P0 即完整 | 长工具期间只能「确认」，不能实质回答无关问题 |

**推荐**：P1 先做 O2 的最小探针（创建 → 列会话列表与侧栏 → 收一条消息 → `dispose()` → 查持久化残留），不成立再试 O1/O3；无论哪种，T 的上下文都由插件按下面四段装配，不继承工具细节。

T 的上下文（每次 pre-step 由插件注入，全部有界）：

| 段 | 内容 | 预算 |
|---|---|---|
| 人格 | 与 W 同一张人格卡的精简版（身份/关系/语气），不加工具说明 | ≤400 字 |
| 通话线契约 | 「你只负责即时对话；你只有进度摘要，没有工具细节；涉及正在做的事，只确认不猜；不声称已完成任何动作；每次 ≤2 句」 | ≤200 字 |
| 工作摘要 | 任务一句话（取本轮 user 消息前 80 字）+ 当前 step/工具类别 + 已用时 + 最近一次进度 | ≤200 字 |
| 对话窗 | 最近 6 条：用户话 + W 的 final + T 自己的回复 | ≤600 字 |

**T 不做的四件事**（写进契约并用测试守）：不调工具（`tools.restrict({allow: []})` 已确认可用，（dsh-tools:278-295 已确认空 allow 合法））、不写鱼脑（T 不登记为 bound 会话，`turn-stopping` 的写回钩子按 `isActiveSession` 过滤，index.js:737-798）、不引用工具参数/结果、不声称「我已经改好了」。

**T 的语音必须显式接进管线**：插件所有朗读先过 `speechGate(sid)`，它要求 `store[sid].bound === true` 且 `voiceMode(sid) === 'voice'`（index.js:591-600）；T 两者都没有 → `speakStreamFrame` 与轮末朗读会**静默返回**（index.js:652-658、713-714）。所以 P1-2 必须同时加一条 `talkSessions.has(sid)` 的闸门分支（绕过 bound、lane 固定 `talk`），否则「T 首音 ≤1.2s」不成立。

**T 与 W 的同步**：默认**不同步原文**。只在两种情况下用 `agent.inject()` 给 W 留一条 context（不唤醒、不改轮，宿主渲染为 `placement:'context'`，state/controller.ts:219）：① 闲聊里出现了会影响后续的事实/承诺（「我明天出差」「以后别用那个库」）；② 一次通话结束时的一段摘要（≤120 字）。注入内容由插件从 T 的对话里抽取，**不把 T 的原文塞进 W**。

**T 的生命周期**：随通话创建、挂断 `dispose()`（`AgentHandle.dispose()` 会 stop loop、unregister、把 session 从 store 移除，dsh-agent/src/index.ts:193-196）；插件热重载会丢内存态，需要幂等键（`boundSession → talkSessionId`，或按 `parentSession` 反查已有 T）避免建出第二个 T（§4.7 F9）。
#### 4.2.3 为什么不是「插件自己调 LLM 当嘴」

最省事的做法是插件直接 `llm.stream()` 生成一句回复。但它违反 I1：`src/single-brain.js` 的 `SPEAK_SITES` 明确列出「谁能产生她的话」（W1 主轮 / W2 cue→followup / W3 工具输出不朗读；本文新增 W4 通话线 / W5 voice/say），`LLM_PURPOSES` 直接把 `dialogue` 判为 403（未知 purpose 归 `other` 放行，所以 `route` 的增列只是可观测性，不是行为前置）。绕过它会让「她的话」出现第三个来源，人格一致性与审计都失去锚点。side 会话是**在规则内**拿到第二条车道的方式：它仍是一个 DSH 会话，仍由同一份人格段驱动，只是工具被禁、上下文被裁剪。

若宿主版本不支持 `agents.create`/side 会话（老版本），降级方案见 §4.7 的反证条件：退回「单线 steer + 预录确认音」，牺牲的是「无关闲聊的实质回应」，保留「相关插话插入 + 立即确认」。

### 4.3 插话闸门：判定「这句话该去哪」

#### 4.3.1 判定原则（第一性）

相关性不是「话里有没有任务词」，而是：**这句话会不会改变或约束当前任务的下一步动作**。据此把用户的一句话分成六类，判定只需要「任务目标 + 当前 step 正在做什么 + 已完成到哪」这三样（即 §4.4 的 digest），不需要把工具参数交给判定器。

| 路由 | 判据（人话） | 例子 | 动作 | 用户听到 |
|---|---|---|---|---|
| `backchannel` | 不携带信息、不改变动作 | 「嗯」「对」「好」「继续」 | 不路由、不朗读 | 无（或 0.2s 的「嗯」） |
| `work` | 约束/修正/追问**当前**任务，且不换目标 | 「用另一个文件」「为什么先查这个」「别删那个」「以后别用那个库」 | `agent.steer()`（默认 L1；满足 §4.3.5 条件时升 L2） | T/ack 的确认，W 在下一步接住并继续 |
| `stop` | 要求终止当前动作 | 「停」「别做了」「取消」 | `agent.cancel({keepInbox:true})` + 清播 + §4.3.4 的滞留处理 | T：「好，停了」 |
| `note` | 补充信息/偏好，**不约束当前动作** | 「我对花生过敏」「记住我喜欢短的」 | `agent.inject()`（不唤醒）+ 通话结束写 outbox note | T：「这轮我记着了，通话完我写进记忆」 |
| `talk` | 与当前工作无关的对话 | 「今天几号」「你累不累」 | 只走 T | T 直接回答 |
| `newtask` | 一个新的、与当前任务无关的请求 | 「帮我把 README 翻译一下」 | `agent.followup()` 排队 | T：「好，手头这个做完就做」 |

三条边界要写清楚，否则实现会走偏：

- **`work` 不是「取消」而是「插入」**：steer 只在 step 边界生效，不会中止正在跑的工具（§4.3.5 的 L2 也只在「无工具在跑」时可用）。用户说「别删那个」时如果删除已在执行，工具仍会跑完——这是 DSH 的粒度，必须如实告诉用户（T 的话术不能承诺「已经停下了」）。真要中止只有 `stop`。
- **`note` 与 `work` 的分界是「是否约束当前动作」，不是「有没有时间副词」**：「以后别用那个库」约束的是当前任务的后续动作，必须判 `work`；只有纯粹的偏好自述（不指向当前任务）才判 `note`。`note` 的承诺也要诚实：`inject` 的消息在写回时会被跳过（index.js:755 只认非 `plugin:` 源），所以它**不会自动进鱼脑记忆**，必须走 §4.3.4 的持久化路径，否则「记下了」是假承诺。
- **`newtask` 不能静默排队**：今天的 queue 提交没有可见性（通话条不显示），用户会以为她没听见；T 的确认句是这条路由的必要组成部分。
#### 4.3.2 规则层（0ms，先跑）

顺序执行、命中即返回，用一张表维护（顺序即优先级）：

1. **纯语气词/确认词**（≤4 字，白名单）→ `backchannel`（对齐 03-realtime 的 backchannel 守卫与 vocode 的 ≤3 词规则）。
2. **句首停词**（「停」「别」「不要」「取消」）且后面没有补语 → `stop`；若「等一下」后面还有内容（「等一下，用 B 文件」）→ 不判 stop，交给第 3/5 步。
3. **含任务实体/指代的祈使句**（「这个/那个/刚才/上面/继续/改成/换成/别/以后」＋ digest 里的任务关键词或文件名）→ **`work`**（这条优先于第 4 步，避免「以后别用那个库」被误判成 note）。
4. **不指向当前任务的偏好自述**（「我…」「记住…」「我喜欢…」且无任务指代）→ `note`。
5. 其余 → 交给模型层。

规则层的价值不是准确率，而是**把最常见的 60% 变成 0 延迟**，并给模型层兜底一个可解释的默认。两个实现约束：

- **按 `utteranceId`/到达时间排序后再投递**：连续两句在几百毫秒内到达时，两次分类耗时不同可能让 steer 的落序与说话顺序相反。
- **同轮内语义重复的 steer 合并**（同一句被 ASR 重复识别、或用户重复强调），否则 next-step 里会出现两条一样的指令。
#### 4.3.3 模型层（≤250ms，非对话用途）

用宿主 `llm` 服务直接跑一个极小的分类请求（不是新会话、不产生她的话，因此不违反 I1）：

```text
system: 你是通话插话路由器。只输出 JSON：{"route":"backchannel|work|stop|note|talk|newtask","confidence":0..1,"why":"≤12字"}
user: 【任务】{digest.task}
      【当前】第{step}步 · {toolCategory} · 已用{elapsed}s · 最近进度：{lastProgress}
      【她说】{utterance}
```

- 预算 250ms（`AbortController`），失败/超时 → 走默认策略（§4.3.4）。
- 输出 5–20 token，成本可忽略；`purpose` 用 `route`（需在 `single-brain.js` 的 `LLM_PURPOSES` 增列；它仍是非对话用途，`classifyLlmPurpose` 的 dialogue 禁令不变）。
- 与 T 的回复**并行发起**：分类不阻塞「立刻接话」——这是把「路由延迟」从用户可感知路径里拿掉的关键。

#### 4.3.4 动作、失败回退与两个竞态

| 条件 | 动作 |
|---|---|
| 规则命中 | 直接执行，不再等模型 |
| 模型给出 route 且 confidence ≥0.6 | 执行该 route |
| 模型低置信 / 超时 / 报错 | **默认 `work`**（把话 steer 进去，由 W 自己判断；代价是可能污染工作上下文，但不会漏掉指令）；若话明显是社交寒暄（含「吗/呢/呀」且无任务指代）则降为 `talk` |
| route 未定（250ms 内）时说什么 | 只播**不含承诺**的中性短句（「嗯，我在」）；若随后判 `stop`，再补「好，停了」；不允许中性句说「记下了」 |
| `steer` 调用失败 | 只可能是会话已销毁/API 不可用；**不会因为忙闲失败**。失败→`followup`，并在 UI 标注「已改为排队/新轮」 |
| `stop` 后收件箱非空 | **补一次 `followup`（唤醒）**，把「刚才你插话的那条仍在队列」一并交代；UI 标注「有未执行的插话，已重新排队」（§1.3 的滞留） |
| `stop` 之后本轮写回 | 监听 `turn/end` 的 `reason=aborted`，用 `ownEvents` 取本轮 user + 最后一次进度 + stop 意图，写一条 `source:'stop'` 记录（P0-2 的兜底） |
| `cancel` 清理窗口内新输入 | 先落插件 `pendingUtterances`，等 `turn/end` 后再投；清理时带 `turnId` 校验，旧轮收尾不得改写新轮状态（goose `remove_agent_run(session,run_id)` 语义） |
| `cancel` 失败 | 只停播，如实告知「没停下来」，不谎称已停 |
| T 不可用（载体创建失败/超时） | 用预录确认音顶替（P0-4），并记录降级计数 |

#### 4.3.5 三档打断：L1 steer / L2 请求级中断 / L3 stop

「相关就打断并插入」在实现上不是一档，而是三档。外部证据：cline 把 `abortController`（整轮）与 `modelSteerController`（**仅当前模型请求**，注释写明 running tools finish normally）分成两个域（§2.A6）；Codex 的 `turn/interrupt` 与 `turn/steer` 也是两条 RPC（§2.A1）。

| 档 | 做法 | 何时可用 | 代价 | 延迟 |
|---|---|---|---|---|
| **L1 steer（默认）** | `agent.steer(msg)`，下一步被 claim 时并入 | 任何运行中/空闲 | 无（工作不丢） | = 当前 step 剩余时间（长工具可能几十秒） |
| **L2 请求级中断（近似）** | `cancel` 当前轮 + 立刻 `followup(「刚才你说到 X；用户插话：Y；按 Y 继续」)` | **仅当没有工具在执行、正在流式生成时**（这是最便宜的打断点） | 丢本次响应里尚未执行的 tool calls、丢未播文本；靠 followup 续跑（历史里保留了中断的 assistant 文本，`interrupted:true`） | 约一次模型往返（1–3s） |
| **L3 stop** | `cancel({keepInbox:true})` + 清播 + 兜底写回 | 用户显式叫停 | 本轮收尾与后续动作丢失 | ≤1 chunk（工具是否及时退出取决于工具是否响应 signal） |

判据（写进闸门，不要靠感觉）：

```text
用户的话命中 stop 词/语义        → L3
当前有工具在执行                → L1（工具不可打断，如实告知）
当前在流式生成且插话是修正/追问  → L2（若语气是叫停则 L3）
当前在流式生成且插话是无关闲聊    → 只走 T（不碰 W）
当前空闲                        → followup 开新轮（或 steer，等价）
```

**为什么 DSH 只能「近似」L2**：`agent.cancel` 是整轮粒度，没有公开的「只 abort 当前 LLM 请求」API；而 cline 的 `modelSteerController` 之所以安全，是因为它明确「工具照常完成」。所以本文只在「无工具在跑」时启用 L2——此时 cancel 最接近请求级中断，且不会误杀工具。

#### 4.3.6 路由 × 工作线状态矩阵（避免「常态双声」）

§4.3.1 的「用户听到」列只写了理想情况；实际谁说第一句取决于 W 的状态与 T 是否在场：

| 路由 | W 空闲 | W 工具中（T 在场） | W 工具中（无 T） | W 流式中 |
|---|---|---|---|---|
| backchannel | 不回应 | 不回应 | 不回应 | 不回应 |
| work | W 直接接（新轮） | T 说确认 + L1 steer | 预录 ack + L1 steer | L2（cancel+followup）或 L1 |
| stop | W 无轮可停 → T/ack 说明 | T「好，停了」+ L3 | 预录「好，停了」+ L3 | L3 |
| note | W inject（下一步可见） | T「这轮记着」+ inject | 预录 ack + inject | inject（下一次 pre-step 可见） |
| talk | W 直接答（新轮） | T 答 | 预录 ack + 排队 | 等本轮结束（或 T 答） |
| newtask | W followup 开新轮 | T 确认 + followup | 预录 ack + followup | followup（轮末执行） |

这张表是 §0-5「T 在用户插话时立刻接话」的精确化：**T 不是常态**——W 空闲或流式可打断时，W 自己说；只有「W 被长工具占住」或「判为 talk」时才由 T 接。
### 4.4 进度状态机：把「她在干活」变成可感知的状态

#### 4.4.1 数据源（全部是现成事件）

| 事件 | 字段 | 用途 |
|---|---|---|
| `turn/start` / `turn/end` | turn、reason | 进出工作态；时长 |
| `step/start` / `step/end` | turn、step | 「第 N 步」 |
| `tool/call` | name、callId、turn/step | 工具类别、开始计时（**参数不读**） |
| `tool/result` | callId、error? | 结束计时、成功/失败（**结果不读**） |
| `agent/status` | running/idle | 兜底状态（宿主取消路径可能没有 turn/end） |
| `agent/assistant-stream` | text-delta / tool-call-delta / reasoning-delta | 区分「在说话」与「在干活」 |

#### 4.4.2 投影与文案

```text
workState = {
  phase: 'idle' | 'thinking' | 'tool' | 'finalizing' | 'speaking',
  turn, step, tool: { name, category, startedAt }, elapsedMs, lastProgressAt
}
```

`category` 由工具名映射（只给类别，不给参数）：文件读写→「看文件/改文件」、bash/pwsh→「跑命令」、搜索→「查资料」、web→「上网查」、subagent→「让子代理去办」、schedule→「排日程」、其它→「处理」。

通话条文案（替代现在静态的「她在想…」，client.js:1666、2686-2691）：

| phase | 文案 | 例子 |
|---|---|---|
| thinking | 她在想… · {n}s | 「她在想… · 3s」 |
| tool | {category}… · 第{step}步 · {n}s | 「看文件… · 第 2 步 · 8s」 |
| finalizing | 她在整理… | 「她在整理…」 |
| speaking | 她在说 | 现状保留 |

超过阈值（默认 20s）仍无进展时，可加一句**预录**轻提示（「还在跑，稍等我一下」，1 次/30s，不进对话流、不写记忆）；这是可选项，默认关闭，避免吵。

#### 4.4.3 对外通道

新增 `/__lysmor-companion/voice/events`（SSE；与 `2026-12-17-realtime-latency.md` 的 P1-4 同一方案，本文只补 payload）：

```json
{"type":"work/tool","turn":3,"step":2,"category":"fs-read","label":"看文件","at":1734500000000}
{"type":"work/progress","turn":3,"step":2,"elapsedMs":8200}
{"type":"work/final","turn":3,"chars":120}
{"type":"talk/reply","chars":36,"ack":true}
{"type":"work/end","turn":3,"reason":"completed"}
```

约束：只传类别/计数/耗时，不传工具名原文（避免暴露 `bash` 参数）、不传结果、不传 reasoning；同一 turn 内 ≥1s 才推一次；断线重连用 `Last-Event-ID`。

#### 4.4.4 digest（同一份投影喂给 T 与闸门）

```text
任务：把 docs 里的旧链接批量换掉
当前：第 2 步 · 看文件 · 已用 8s · 最近进度：正在读 docs/design-v3.md
```

digest 由插件从 `session.ownEvents()` 计算，长度 ≤200 字，随每次插话刷新；它是 T 与闸门共用的唯一「工作视角」，因此两者的说法不会互相矛盾。

### 4.5 播放仲裁：两条线同时想说话时听谁的

现状：服务端一个 `speakQueue`（index.js:503-523），客户端每 400ms 轮询（latency 文档已核实），每个 item 各自发一次 `/voice/stream`（client.js:2843-2856 串行链）；打断是 `cutSpeech` 清整队 + `stop()` 硬停。两条线共用它必须补三样东西：**车道标签、优先级、独立的已播边界**。

#### 4.5.1 item 形状（向后兼容：新字段可选）

```json
{"id":"sp-42","seq":42,"text":"好，记下了","lane":"talk","kind":"ack","turn":3,"at":1734500000000}
```

| 字段 | 取值 | 用途 |
|---|---|---|
| `lane` | `work` / `talk` | 仲裁与统计；缺省 `work`（旧客户端不受影响） |
| `kind` | `final` / `ack` / `filler` / `chat` | `ack` 可被同一 lane 的新 ack 顶掉；`final` 不可被 `chat` 顶掉（见下表） |
| `turn` | 轮次号 | 轮末收尾与「这条属于哪一轮」 |

#### 4.5.2 仲裁规则

| 场景 | 规则 | 理由 |
|---|---|---|
| 用户在说话（VAD voiced） | 立即 duck 当前播放（现有 barge L1），commit 后停播并清「正在播的 lane 的未播」 | 用户优先；但**不再 cancel W** |
| T 的 `ack` 到达时 W 的 `final` 正在播 | T 的 ack 不打断，排在下一句之前；若 W final 剩余 >6s，先 duck 播 ack 再恢复 | 确认要快，但不吞掉正文 |
| W 的 `final` 到达时 T 正在播 | 等 T 说完当前句（≤3s）再播；若 T 已说 >3s，duck T 到句末 | 用户刚问过，先听完回答 |
| 同一 lane 多条 pending | 按 `seq` 顺序；`ack` 只保留最新一条 | 防叠音 |
| 通话结束 | 清两条 lane 的队列 | 现状 `endCall` 已 `SPEECH.stop()` |

#### 4.5.3 已播边界（打断后写回）

现状 `playedMs()` 只记全局秒数（client.js:1778-1782），`interruptNote` 只说「只念到 N 秒」（index.js:334-341）。两条线之后必须分 lane 记：`{lane, sentenceId, charOffset}`，写入 `/interrupt` 的 `played` 字段，并在下一轮 volatile 里分别说明「主线的哪句没念完」「通话线的哪句没念完」。否则 W 会以为 T 的确认也属于自己说过的话。

### 4.6 改动清单（按优先级；每条：问题 / 改法 / 落点 / 代价 / 验收 / 风险）

#### P0（不新建会话；先把「等、中止、不可见」三件事修掉）

##### P0-1 语音入口从 composer 切到 agent API（并登记新发言点 W5）
- **问题**：`inputActions.submit()` 固定 queue → 运行中插话必然等到轮末（facade.ts:196、commands.ts:399-400）。
- **改法**：新增 `POST /__lysmor-companion/voice/say`（body `{session, text, route, utteranceId}`）；实现里 `resolveAgent(sid)`（已有，index.js:2748-2760），按 route 调 `steer`/`followup`/`cancel`；`client.js` 的 `deliverText`（client.js:2397-2401）改为先调该路由，失败再回落现有 `inputActions`。route 先由规则层给出（§4.3.2），默认 `work`。**注意三点**：①直调 `agent.steer` 不会因忙闲失败（空闲会开新轮）；②DSH 没有 `expectedTurnId`，`expired` 由插件比对 `turn/start` 自算；③这是**第二个「她的话」入口**，必须登记 `SPEAK_SITES` 的 `W5 = voice/say`，并同步 `tests/single-brain.test.mjs`（它断言 `SPEAK_SITES` ids 恰为 W1-W3、`.followup(` 唯一、`llm.stream(` 唯一——见 P0-6）。
- **落点**：`src/index.js` 新路由 + `deliverText`；`src/client.js:2397-2401`；`src/single-brain.js`；`tests/single-brain.test.mjs`。
- **代价**：低；不改宿主。
- **验收**：① agent 运行中发一句 `work`，1s 内 `agent/inbox/inserted`（next-step），当前 turn 不结束、无新 turn；② 空闲时同一条消息开新 turn；③ 宿主无 `agents` 服务时回落 composer 且行为与今天一致；④ `node --test` 全绿（含更新后的单脑断言）。
- **风险**：`source.kind:'user'` 是否被宿主接受（[待验证]）；不接受则改 `{kind:'plugin:dsh-lysmor-companion/voice'}`，但模型可能按 context 而非用户指令处理——需在提示词里声明「这是用户刚说的话」。

##### P0-2 barge-in 不再中止工作轮，并补齐中止轮的两个坑
- **问题**：①用户在她朗读时打断，`/interrupt` 直接 `agent.cancel()`（index.js:2364-2375、client.js:2483-2490）；②中止轮不触发 `turn-stopping`（agent.ts:378-382、405），本轮永不写回鱼脑（index.js:737-798）；③先 steer 后 stop 会让指令滞留（agent.ts:171-174、239-241、279-281）。
- **改法**：①`/interrupt` 默认只做 L1/L2（停播、清未播、记已播边界），新增显式 `cancel:true` 参数，只有闸门判 `stop`（L3）时才传；②新增**中止兜底写回**：监听 `turn/end` 的 `reason.kind==='aborted'`，从 `ownEvents` 取本轮 user + 最后一次进度 + stop 意图，写一条 `source:'stop'` 记录；③`stop` 分支在 `cancel` 后检查 `agent.inbox.nextStep/nextTurn` 非空则补一次 `followup`（触发唤醒），并在 UI 标注「有未执行的插话，已重新排队」。
- **落点**：`src/index.js:2353-2378`、`src/client.js:2483-2490`、`src/index.js:737-798`（写回扩展）、`src/client.js`（提示）。
- **代价**：低-中。
- **验收**：①工具轮进行中用户打断朗读 → `turn/end` 不在 1s 内出现、工具继续、轮末仍有 final；②显式 `cancel:true` 后 30s 内出现一条 `source:'stop'` 的 outbox 记录；③「先 steer『用 B 文件』再 stop」后 5s 内该指令被消费（或 UI 明确显示已重新排队）；④`node --test` 全绿。
- **风险**：中止原因若被宿主记为 `disposed` 等其它 kind，需要按 `reason` 白名单判断；工具是否及时退出取决于工具是否响应 signal（S3 的 1s 口径需按此分档）。

##### P0-3 final 判据收紧 + commentary 不入队 + 已播即算
- **问题**：轮末取「最后一条 assistant」，可能取到工具前的旁白；`turn-stopping` 只取最后一条，导致「已播出的前一句」不进写回（F10）；模型可能把思考写进正文。
- **改法**：①`turn-stopping` 加判据「该消息之后无 `tool/call`，且若本轮有 `tool/result` 则必须晚于最后一个」；②`speakStreamFrame` 在 work 态下把 text-delta 记为 commentary（不入队）；③写回改为「已播句子 ∪ 轮末 final」（维护 `playedSentences` 集合，按句 id）；④朗读前做保守 `<think>` 剥离。
- **落点**：`src/index.js:635-648、706-733、737-798`；新增纯函数 `classifyTurnSpeech(events)` 与 `playedSentences` 记账。
- **代价**：低；可能让「工具轮结束无收尾文本」的轮次完全静音——这是正确行为。
- **验收**：构造 4 种轮次（纯文本 / 文本→工具→文本 / 工具→无收尾 / 文本→steer→文本），只有 final 与已播句子被朗读与写回；`/voice/queue` 里不出现 commentary；含 `<think>` 的样本不被念出。

##### P0-4 即时确认音（预合成，无 LLM 延迟）
- **问题**：即使 P0-1 让插话进入下一步，用户仍要等 step 边界才有声音；长工具期间是纯静默。
- **改法**：通话开始时预合成 4 条短句（「嗯」「好，记下了」「这一步完了就按你说的来」「好，停了」），按 `streamVoice/style` 做键缓存；`voice/say` 在 **route 确定后**才入队对应 ack（route 未定时只播不含承诺的「嗯」），同一 turn 内 ack 去重（只留最新）；与 T 上线后由 T 接管（P1-2）。
- **落点**：`src/index.js`（预合成/缓存/入队）、`src/client.js` SPEECH（kind/lane 去重）。
- **代价**：低（通话开始 4 次合成）。
- **验收**：`interject_ack_ms` p50 ≤150ms（缓存命中）；20 次插话无叠音、无「ack 与 final 抢麦」、无「先承诺后判 stop」的矛盾句。
- **风险**：固定句机械；4 条轮换 + T 接管。

##### P0-5 进度状态机 + `/voice/events` + 通话条文案
- **问题**：工具期只有静态文案，且 `callPhase` 由播放态驱动（client.js:2309），工具轮常见「在听你说」。
- **改法**：插件在 `session/event` 上维护 §4.4.2 的 `workState`；新增 SSE `/voice/events`；客户端把 callbar 文案替换为 §4.4.2 的表（**与播放态合并，而不是替换 `callPhase`**：speaking 优先，其次 tool/thinking）；保留 3s 轮询兜底。
- **落点**：`src/index.js`（事件投影 + 路由）、`src/client.js:1666、2686-2691`（文案）、新增 `src/progress.js`（纯函数）。
- **代价**：中低。
- **验收**：工具轮中 `work/tool` 事件在 `tool/call` 后 ≤100ms 到达；文案与 `session.ownEvents()` 对得上；SSE 断开时回落轮询且不重复播；她说话时仍显示「她在说」。
- **风险**：`tool/call` 时序需实测；否则以 `assistant-stream` 的 `tool-call-delta` 作为开始信号。

##### P0-6 契约测试（无行为变化，但会先挂）
- **问题**：final/commentary/tool 三级只是文档；且现有单脑测试比文档假设更严——`tests/single-brain.test.mjs:32` 断言 `SPEAK_SITES` ids 恰为 `['W1','W2','W3']`、`:53-58` 断言 `llm.stream(` 唯一、`:64-71` 断言 `.followup(` 唯一。P0-1 会新增 W5 与一个 `followup(` 调用点，P1-1 会新增 `llm.stream(` 调用点 → 测试先红。
- **改法**：①新增纯函数 `classifyTurnSpeech(events)` 单测覆盖 4 种轮次；②`SPEAK_SITES` 增 `W5 = voice/say`，更新 ids 断言；③`followup`/`llm.stream` 的唯一性断言改为「白名单 + 理由」：允许 `voice/say` 的 followup（W5）与 `router.js` 的分类调用（purpose `route`，非对话），并在测试注释里写清为什么仍满足单脑。
- **落点**：`src/index.js`（抽纯函数）、`src/single-brain.js`、`tests/*.mjs`。
- **验收**：`node --test tests/*.mjs` 全绿；新增断言能挡住「未登记的发言点」。

##### P0-7 打点与回归集（否则 P0 无法验收）
- **改法**：在 `/voice/say`、`agent/inbox/inserted|claimed`、`turn/end` 上打点：`interject_ack_ms`、`steer_claim_ms`、`abort_writeback_ms`、`stuck_steer_count`；把 §4.9 的 S1–S8 做成脚本化场景（可在测试宿主里跑）。
- **验收**：P0 上线后一周内能给出这四个指标的 p50/p95；`stuck_steer_count` 为 0。

#### P1（引入通话线 T 与闸门：无关对话也能立刻实质回应；先做探针）

##### P1-1 闸门 v1：规则 + 非对话分类器（先过测试许可）
- **问题**：P0 只有规则层，`work` 是默认值，闲聊会被塞进工作上下文。
- **改法**：新增 `src/router.js`（纯函数 + 注入 `classify` 回调），实现 §4.3.3 的提示词与 JSON 解析；`classify` **复用现有代理路由的 `llm.stream` 调用点**（`purpose:'route'`；未知 purpose 会计入 `other`，增列 `route` 只是可观测性——§6 R14）；在 `single-brain.test.mjs` 里把「router 分类调用」列为第二允许点并写明理由（非对话用途、不产生她的话）；分类与 T 的回复并行；route 未定期间只播中性短句（§4.3.4）。
- **落点**：新模块 + `src/index.js`（voice/say 调用）+ `src/single-brain.js` + 测试。
- **代价**：中；每次插话一次小模型调用（可缓存最近 3 句同类判定）。
- **验收**：40 句标注集（每类 ≥5 句）准确率 ≥85%、`talk`/`work` 混淆 ≤10%；分类 p95 ≤250ms；超时全部落到默认策略且不阻断语音；测试全绿。
- **风险**：小模型在中文短句上不稳 → 规则层权重加大、默认 `work`，并允许用户一句话纠正（「不是这个」→ 重新路由）。

##### P1-2 通话线 T：先做载体探针，再谈功能
- **问题**：无关对话要「立刻实质回应」，单会话做不到（I2）；但 T 的**载体**（§4.2.2 的 O1/O2/O3）在宿主里都未验证，且「侧栏隐藏」只有 `search()` 的证据（list.ts:181-183），`list()` 不过滤（list.ts:110-143）。
- **准入探针（必须先做，失败就退回单线）**：按 O2 → O1 → O3 的顺序各写一个最小探针，验证 5 件事：①插件作用域能创建；②创建后列 `ApiSessionList.list()` 与侧栏，看是否出现/落在哪个工作区；③能收一条消息并产出回复；④`dispose()` 后 session store 与持久化没有残留；⑤`meta.cwd`/`parentSession` 被接受。
- **改法（探针通过后）**：`ctx.get('agents').create({ sessionId, meta:{ cwd, parentSession: sid, origin:'side' }, agentOptions:{ provider, model: cfg.model.talkModel || cfg.model.model, maxTokens: 160 }, setup })`；`setup(agentCtx)` 用 `agentCtx.tools.restrict({ allow: [] })`（已确认合法：空 allow = 隐藏全部继承工具，dsh-tools:278-295）；T 的 section 走现有 `systemPrompt.section` 按 `talkSessions` 分流；T 的 pre-step 注入 §4.2.2 四段；**必须同时加 `speechGate` 的 T 分支**（index.js:591-600：`talkSessions.has(sid)` 绕过 bound 检查、lane 固定 `talk`），否则 T 的回复静默；幂等键（`boundSession → talkSessionId` 落盘或按 `parentSession` 反查）防热重载后建出第二个 T；每步重建 T 的契约段，防 compaction 把契约丢掉。
- **落点**：`src/index.js`（通话生命周期 + section/pre-step 分流 + speechGate 分支）、新增 `src/talklane.js`。
- **代价**：中高；创建会话有一次开销，需在通话开始时预热。
- **验收**：①探针 5 项通过并写下结论；②T 的 turn 里 `tool/call` 数为 0；③T 的 turn-stopping 不写鱼脑；④T 的回复出现在 `/voice/queue` 且 `lane='talk'`；⑤`talk_first_audio_ms` p50 ≤1.2s（预热后）；⑥挂断后 T 不再接收任何消息且无残留；⑦热重载后再通话不会出现两个 T。
- **风险**：载体可能全部不成立 → 退回 O4（单线 + 预录 ack），产品仍可用；O1 会继承工作历史，需投影裁剪；O2 可能落「未分组」，需说明。

##### P1-3 T↔W 同步与 note 的持久化
- **问题**：T 与 W 各说各话；`note` 的 inject 在写回时被跳过（index.js:755 只认非 `plugin:` 源）→「记下了」是假承诺（§6 R9）。
- **改法**：①T 的每轮结束后抽取事实/承诺，用 `agent.inject()` 写入 W（`source:{kind:'plugin:dsh-lysmor-companion/talk-note'}`，不唤醒；`placement:'context'`）；②`note` 路由的消息在通话结束（或每 3 条）写入 outbox 的 `call-notes` 字段（`source:'call-note'`），由鱼脑侧合并进记忆——**需要鱼脑侧确认接收**（[待验证]）；在未确认前，T 的话术只能是「这轮我记着了，通话完我写进记忆」而不是「已经记住」。
- **落点**：`src/index.js`（T turn-stopping 钩子）+ 复用 `agent.inject` + outbox 写回扩展。
- **代价**：低。
- **验收**：W 的下一轮 pre-step 上下文里出现 `talk-note`，但 `session/event` 里没有新的 `user/message`；注入总量 ≤200 字/通话；note 的 outbox 记录在通话结束后存在且来源标 `call-note`。
- **风险**：注入过多会稀释工作上下文 → 硬上限 + 去重。

##### P1-4 播放仲裁（lane/priority）
- **问题**：两条线共用一个队列，会抢麦。
- **改法**：按 §4.5 实现 `lane`/`kind` 与仲裁表；客户端 SPEECH 增加「按 lane 的 pending 与已播边界」；`/voice/queue` 不变（多两个可选字段）；仲裁必须同时覆盖 T 的 speechGate 分支（P1-2）。
- **落点**：`src/client.js` SPEECH（1708-1843）、`src/index.js` `queueSpeak`（515-523）。
- **代价**：中。
- **验收**：8 种交错场景（T-ack 与 W-final 互相到达、用户插话、挂断）无叠音、无吞句；打断后两条 lane 的未播都被清。

##### P1-5 单脑白名单与设计文档同步
- **改法**：`SPEAK_SITES` 增 `W4 = talk-lane:side-session`（同一人格段驱动、工具禁用）与 `W5 = voice/say`；`LLM_PURPOSES` 增 `route`；`tests/single-brain.test.mjs` 的 ids/唯一性断言同步（P0-6 已先改一轮）；design-v3 的 D9 章节补「插话路由」并注明本文取代其「打断=cancel」的隐含假设。
- **验收**：`single-brain` 测试覆盖 W1–W5；grep 不到未登记的发言点。

##### P1-6 通话态转录皮肤（把「不展示」真正做实，或取得产品认可）
- **问题**：`foldedReplies='final'` 只是「**完成的轮**折叠过程行」（chat-settings.ts:26-33、presentation-policy.ts:27-60），进行中的轮、展开后、全局设置下过程行仍可见（F1）。所以今天的「不展示」只是「通话窗不展示 + 转录可折叠」。
- **改法（二选一，需要产品拍板）**：①**通话皮肤**：通话开始时给绑定会话的转录容器加根类名，用 CSS 隐藏 process 与 reasoning 行（需要先核对 DOM 结构，[未验证]）；通话结束移除；②**接受审计视图**：明确「DSH 转录是审计视图，可折叠；通话通道不展示」，并把这条写进产品口径，不再声称「不展示」已实现。
- **落点**：`src/client.js`（通话开始/结束加类名 + 注入 style）、DOM 实测；或文档口径。
- **代价**：①低-中（依赖 DOM 稳定性，宿主升级可能破）；②零。
- **验收**：①通话打开时截图里看不到 tool/commentary/reasoning 行，关闭后恢复；或②产品签字认可口径。
- **风险**：DOM 选择器随宿主版本漂移 → 用 `data-` 属性优先、失败静默降级为②。

#### P2（体验与治理）

##### P2-1 通话气泡与进度卡
- 现状通话窗只有状态灯与计时（client.js:2742-2752）。改为：顶部进度卡（任务一句话 + 第 N 步 + 类别 + 耗时），中部两条 lane 的对话气泡（用户话 / W final / T 回复），底部通话控制。只渲染 final 与 T，不渲染 tool/commentary。
- 验收：一次 5 分钟通话后，气泡数与 `session/event` 的 final 数一致；无工具行。

##### P2-2 转录默认折叠（审计视图，不是「不展示」）
- 说明：`foldedReplies='final'` + `transcriptView='compact'` 能减少日常噪音，但它只作用于**完成的轮**（chat-settings.ts:26-33、presentation-policy.ts:27-60），且是全局设置。它是「审计视图更清爽」，**不是通话期间的隐藏**；后者见 P1-6。
- 改法：把这两个设置写进「推荐配置」与设置页说明；不把它当成需求达成的证据。
- 验收：用户按推荐配置后，完成的轮默认只留最终回复、过程行可展开。

##### P2-3 长工具治理
- 问题：steer 只能等 step 边界，长工具（>30s）会让「相关插话」也等很久。
- 改法：① 在插件注入的契约里加一条「预计超过 ~10s 的命令用后台任务跑，再轮询」；② 进度事件里对 `run_in_background` 类工具显示「后台跑着」；③ 闸门对「否定当前工具」的插话（「别跑这个」）给 `stop` 而不是 `work`。
- 验收：3 个长任务样本里，`work` 插话的 `steer_claim_ms` p50 ≤3s（后台化后）；未后台化时如实显示「正在跑命令 · 40s」。

##### P2-4 指标面板与阈值校准
- 改法：把 P0-7 的四个指标与 `misroute_rate`、`double_voice_count` 做成「人格/通话」页签里的面板；用 §4.10.4 的 `interjections` 数据校准闸门阈值（先固定阈值，攒够 ≥50 条标注再拟合单调校准——参考 semantic-router 的做法）。
- 验收：面板能按天看 p50/p95 与误判样本；每季度能回答「阈值该不该调」。

### 4.7 失败模式、反证条件与放弃的建议

| # | 失败模式 | 触发条件 | 缓解 | 反证条件（什么时候该放弃这条设计） |
|---|---|---|---|---|
| F1 | 误判「相关」把闲聊塞进工作上下文 | 分类器把 `talk` 判成 `work` | 默认 `work` 只在低置信时；高置信 `talk` 才单独走 T；用户纠正可重新路由 | 若 40 句集上 `talk→work` 误判 >15%，改为「默认 talk + 显式指令词才 work」 |
| F2 | 误判「无关」导致指令只被确认没执行 | 分类器把 `work` 判成 `talk` | T 的合同要求「涉及正在做的事只确认不猜」；插件对 `talk` 里含任务关键词的句子**同时** `inject` 一条提示给 W；UI 标「已记录，未执行」 | 若出现 ≥1 次「用户以为改了但没改」，改为默认 `work`（宁可污染上下文） |
| F3 | 两条线同时说话 | T 回复与 W final 同时到达 | §4.5 仲裁表 + 单测 8 场景 | 若仲裁实现复杂度超过 P1 预算，退化为「T 只在 W 静默 >2s 时说话」 |
| F4 | 旁线会话创建慢/失败 | 首次创建 1–2s；宿主无 `agents.create` | 通话开始时预热；失败降级为预录 ack + 单线 steer | 若预热后 `talk_first_audio_ms` p95 >2.5s，T 只用于「确认」不做实质回答 |
| F5 | steer 期间副作用已发生 | 用户说「别删」但删除已在跑 | 文档与 T 话术明示粒度；`stop` 才 cancel | 若用户无法接受该粒度，需要 DSH 提供「工具级取消」——当前没有，标记为上游依赖 |
| F6 | 注入污染工作上下文 | T 的摘要注入过多 | 硬上限 200 字/通话 + 去重 + 只注入事实/承诺 | 若 W 的上下文成本上升 >10%，取消 P1-3，改为「用户提到时才注入」 |
| F7 | 宿主版本漂移 | `agents.create`/`inject`/`steer` 私有 API 变化 | 插件版本门禁 + 能力探测（`typeof agent.steer === 'function'`）+ 降级路径 | 若宿主移除 steer（无 next-step 收件箱），整个「插入并继续」不成立，只剩 queue/cancel |
| F8 | 固定确认音机械 | 每次都「好，记下了」 | 4 条轮换 + T 上线后由 T 接管 | 若用户反馈机械感强，ack 只在 `work/stop` 用，`talk` 直接由 T 说 |
| F9 | T 被创建两个 | 插件热重载丢 `talkSessions` | 幂等键（boundSession→talkSessionId 落盘或按 parentSession 反查）；创建前先查 | 若热重载后仍出现两个 T，改用插件级单例注册表（按 boundSession） |
| F10 | T 被 compaction 吃掉契约 | 宿主的压缩轮介入 T | 每步重建 T 的契约段（不依赖一次性注入）；压缩后检测并重注入 | 若每步重注入成本高，改为在压缩轮后插一条 system 提醒 |
| F11 | T 说错了没法纠正 | T 不知道工具细节，却回答了细节 | T 的契约禁止给细节；若已说错，由 W 的 final 覆盖并让 T 说一句「以主线为准」 | 若 T 反复说错，收紧契约到「只确认，不回答任何工作细节」 |
| F12 | T 的对话落盘/被检索 | 每次通话一条会话 | 明确 T 的持久化边界（隐藏/普通会话、保留多久）；在设置里说明「通话线会话不进侧栏/不参与搜索」或定期清理 | 若宿主提供搜索过滤/清理 API，改用它；否则通话后手动清理 |

**替代方案（本文未采纳，但应记录比较）**：
1. **用 subagent 承载 T**（而不是自建 side 会话）：宿主 `dsh-subagent` 有父子归属与生命周期收口，可能在清理与并发上更省事；但它是模型面工具，插件直接调用未验证（U10），且 subagent 有自己的 delegation 语义。P1-2 的探针顺序里把它列为 O3。
2. **硬打断用 L2（cancel+followup）而不是引入第二个会话**：见 §4.3.5；它能在流式阶段把「相关插话」的延迟从「等本轮生成完」降到「一次模型往返」，代价是丢未执行的 tool calls 与未播文本。

**明确放弃的建议**（写下来避免以后重复讨论）：

1. **「让 W 在工具执行中被打断但不取消」**：DSH 没有工具级取消，`cancel` 是整轮粒度；除非上游提供，否则不做。
2. **「插件直接调 LLM 生成她的回复」**：违反 I1，单脑白名单会把 dialogue 判 403；不做。
3. **「把旁线对话合并进主会话历史」**：会让 W 的上下文被闲聊污染，且与「不进对话流」冲突；只做摘要注入。
4. **「用 VAD 静音长短判断相关性」**：与内容无关，03-realtime 已证明端点判定不能承担语义；不做。
5. **「为了实时上 WebRTC/换 ASR」**：本文的问题是路由与车道，不是传输；latency 文档已论证；不做。

### 4.8 与既有设计的兼容

- **design-v3 D9（打断三态）**：D9 已有 backchannel / barge_in（停播并听）/ stop（丢弃当前 turn）；本文**补它未覆盖的部分**：`barge_in` 不再触发 `cancel`（D9 未规定 cancel 归属，本文明确只停播）、新增 L2「请求级中断」（§4.3.5）、把「未播字符数」扩展成分 lane 的已播边界。
- **latency 文档 P0-2（工具轮 filler）**：**只吸收第 2 步（预录 filler）**，做成 P0-4；第 1 步「调工具前先说一句」的提示词契约、第 3 步「短中间说明（≤15 字）可念」**本文不采纳**——用户要求只读对用户的回复，commentary 不进 TTS（§3.1）。实施以本文 P0-3 为准；已在 latency 文档 P0-2 处补一条反向指针，避免后人照旧实现「念短说明」。
- **latency 文档 P1-4（/voice/events）**：本文复用该通道，只补 payload 与进度状态机；两文合并实施时以本文的 payload 为准。
- **单脑白名单**：新增 W4（通话线）与 W5（voice/say）与 `route` 用途；`SPEAK_SITES` 的注释与测试同步；`tests/single-brain.test.mjs` 对 `.followup(`/`llm.stream(` 的唯一性断言必须改成「白名单 + 理由」（P0-6），否则 P0-1/P1-1 会先挂测试。
- **pre-step volatile**：W 的 volatile 继续注入记忆/生命状态；T 的 pre-step 用独立分支，不注入鱼脑召回（保延迟），只注入 digest 与对话窗。

### 4.9 验收场景（可直接做成回归）

| # | 场景 | 期望 |
|---|---|---|
| S1 | 她在跑 15s 的 bash，用户说「顺便问下今天几号」 | ≤1.2s 听到回答；W 的 turn 不中断、结束后 final 照常；W 上下文无这句闲聊（除非注入摘要） |
| S2 | 同上，用户说「把输出存到 out.txt」 | ≤150ms 听到「好，记下了」；`agent/inbox/inserted` 进 next-step；下一步模型看到这句话并照做；turn 未重启 |
| S3 | 同上，用户说「停」 | ≤150ms「好，停了」；turn 在 1s 内 `turn/end(aborted)`；不再有工具输出 |
| S4 | 她在朗读 final，用户打断说「等一下，改成 B」 | 停播；**不 cancel**；「等一下」被路由为 `work` 而非 stop；下一步接住 |
| S5 | 一轮以工具结束且无收尾文本 | 全程无 TTS；写回鱼脑的 assistant 为空或跳过 |
| S6 | 一轮「旁白→工具→final」 | 只念 final；旁白不出现在 `/voice/queue`；写回只含 final |
| S7 | 通话中她做 3 步工具 | 通话条依次显示「看文件… 第1步」「跑命令… 第2步」，无工具名/参数/结果 |
| S8 | 挂断 | T 停止接收；两条 lane 队列清空；无残留朗读 |
| S9 | 先 steer「用 B 文件」，2s 后说「停」 | L3 取消；30s 内出现 `source:stop` 的写回；5s 内「用 B 文件」被重新排队并在 UI 标注 |
| S10 | 她说了两句（第一句已播），用户 steer 延长本轮 | 第一句仍进写回（已播即算）；不出现「说过但没记住」 |

### 4.10 补充：插话的 admission 三态、不可 steer 阶段与提示词契约

#### 4.10.1 一次插话的 admission 结果（照抄 Codex fork 的五态，改名后可观测）

插件对每次语音插话落一条记录，并把它作为 `/voice/say` 的返回：

```text
{utteranceId, session, text, mode:'steer'|'followup', expectedTurnId, result:'steered'|'queued'|'started'|'duplicate'|'expired', at}
```

| result | 含义 | 客户端/UI 呈现 | 用户听到 |
|---|---|---|---|
| `steered` | 进了当前轮的 next-step | 「已插入当前工作」 | T/ack 的确认 |
| `queued` | 当前不可 steer（见 4.10.2），进了 next-turn | 「已排队，本轮结束后处理」 | T：「这步做完就处理」 |
| `started` | 当时没有活动轮，开了新轮 | 正常 | 正常回应 |
| `duplicate` | 同一 utteranceId 被重复投递（双轮询器/重试） | 无变化 | 不重复说 |
| `expired` | ASR 期间轮已换/已结束，`expectedTurnId` 不匹配 | 自动按 `started`/`queued` 重投一次 | 无感 |

- `expectedTurnId` 来自插件在 `turn/start` 时记录的活动轮号；`agent/inbox/inserted` / `agent/inbox/claimed` 事件回报实际结果。
- `duplicate` 用 `utteranceId`（ASR 请求 id）去重：`stepDelivery` 与 `/voice/say` 重试时同一 id 只投一次。
- 竞态处理：ASR 断句（700ms）到投递之间有几百毫秒；若这期间 `turn/end` 已发生，`steer` 会直接开新轮（空闲时 steer 等价于开轮，agent.ts:wakeDriver 注释），不会报错。**DSH 没有 `expectedTurnId`**（agent.ts:181-183），所以 `expired` 只能由插件比对 `turn/start` 记录自算，不能写成「宿主的拒绝」。

#### 4.10.2 不可 steer 的阶段（显式枚举，而不是让 steer 静默失效）

| 阶段 | 判据（可在插件侧观察） | 处置 |
|---|---|---|
| 上下文压缩 | 会话进入 `dsh-command-compact` 产生的压缩轮（`turn/start` 的 reason / 压缩事件；**需实测事件形状**） | 改 `followup`，并告知「正在压缩上下文，稍后处理」 |
| 维护任务 | `agent.status` 为 `idle` 但 `runMaintenance` 在跑（宿主无公开字段，**需实测**） | 同 `followup` |
| cancel 清理窗口 | 刚调过 `agent.cancel()` 且尚未收到 `turn/end` | **宿主已经处理**：abort 期间到达的唤醒型 send 会自动降级为 next-turn 并 latch（agent.ts:168-175、239-241）；插件不重复实现队列，只做 UI 呈现与「cancel 后补一次唤醒」（P0-2）；清理时带 `turnId` 校验，旧轮收尾不得改写新轮状态（goose 语义） |
| 没有活动轮 | `agent.status === 'idle'` | `started`（`agent.steer` 也可开轮，但用 `followup` 语义更清楚） |

若实测发现 DSH 没有可观察的「压缩/维护」事件，则退化为「任何 `agent.status !== 'running'` 都按 `started/queued` 处理」，并在 UI 如实显示「排队」，不做假承诺。

#### 4.10.3 提示词契约（改 `src/section.js` 或 W/T 的注入段）

**W（主会话）新增三条**（与既有 USAGE_RULES 并列）：

1. 「用户的话可能以插话形式出现在上下文中（标着用户在通话中说的话）。收到时：先用一到两句直接回应/确认，再继续手头任务；不要复述已完成的内容，不要声称没做到的事。」（对齐 pipecat 的常驻指令与 LiveKit 的延迟回复模板）
2. 「预计超过 ~10 秒的操作（长命令、批量处理）优先用后台任务方式执行，并定期给出进展；不要在无进展时让人干等。」
3. 「不要把工具参数、命令、文件路径、原始输出念给用户听——它们是工作细节，不是对用户说的话。」

**T（通话线）契约**（写入 T 的 section 段）：

1. 「你此刻负责即时对话，不是主线程。你只有『任务一句话 + 第几步 + 正在做什么类别 + 已用时』的摘要，没有工具参数与结果。」
2. 「涉及正在做的事：只确认『好，记下了/这步完了就按你说的来』，不要猜细节、不要声称已经改好、不要给完成时间承诺。」
3. 「与工作无关的话：直接简短回答（≤2 句）；不知道就说不知道。」
4. 「不要调用工具；不要描述系统状态；每次最多 2 句、不超过 40 字。」

#### 4.10.4 round 记账（校准数据与可观测性）

每轮通话维护：

```text
WorkFrame { turn, goal(gist), step, toolCategory, startedAt, status:'running'|'interrupted'|'done', interjections:[{utteranceId, route, at, stepAt}] }
Round     { roundId, kind:'speech'|'interjection'|'stop', openedAt, closedAt, resolution }
```

- 所有插话落 `interjections`（route、发生时的 step、耗时），这是后续校准闸门阈值与评估误判的唯一数据源（对齐 Rasa 把 interrupted 作为策略特征、OVOS 的 round）。
- 只存元数据（route/step/耗时/文本哈希），不存工具参数；文本原文是否落盘沿用现有日志策略（插件日志不写对话正文，设计 v3 已有约束）。
- 通话结束时把 `WorkFrame` 的统计写进现有 `outbox`（turn 记录扩展字段），不新建数据库表。

## 5. 结论与剩余假设

### 5.1 最终结论

1. **现状的根因是「两条极端路径 + 缺一条中间路径 + 没有第二条对话线」**：语音提交被 composer 写死为 queue（等轮末），barge-in 又直接 cancel（中止整轮）；而 DSH 已经给了 `steer`（下一步插入、同轮继续）与 `inject`（只记不说），插件没用上。中止还带两个坑：中止轮不触发 `turn-stopping`（不写回），先 steer 后 stop 的指令会滞留。
2. **最优设计是「两线一闸 + 三级可见性 + 三档打断」**：工作线 W 只把 final 送语音、工具与思考只进进度状态；通话线 T 是可选的升级路径（默认单线、必要时启用），负责立刻接话（无关闲聊与确认）；闸门按「会不会改变当前任务的下一步」路由（steer/stop/note/talk/followup）；打断分 L1 steer（边界插入）/ L2 请求级中断（仅流式、无工具时用 cancel+followup 近似）/ L3 stop（整轮取消）。按 P0（单线）→ P1（闸门分类器 + T 探针 + 皮肤）→ P2（气泡/折叠/长工具治理）分三步落地。
3. **「工具与思考不朗读」今天基本成立，但要补三件事**：final 必须晚于最后一个 `tool/result`；「已播即算」的写回并集；朗读前保守剥离 `<think>`。「不展示」只**部分满足**：通话窗不展示；DSH 转录里工具/思考仍显示，`foldedReplies` 只折叠完成的轮——真正隐藏需要通话态皮肤（P1-6，需 DOM 实测）或产品认可「审计视图可折叠」。「不进对话流」= 不进语音、不进写回、不进 T 上下文（转录保留作审计，这是产品口径需要确认的）。
4. **「相关就打断并插入」要分档如实说**：工具执行期间只能 step 边界插入（L1）；流式生成阶段可用 L2 近似立刻打断；工具执行中不能硬打断（DSH 无工具级取消）。这不是实现偷懒，而是宿主粒度，必须写进产品口径。
5. **外部证据（16 个仓库、17 条条目）支持这个方向**：Codex 的 `StartOrSteer`/`MessagePhase`/`QuietReasoningStatus`/`SessionInputSaved`/`NonSteerableTurnKind`；opencode 的默认 steer 与清理窗口；cline 的两个中断域；LiveKit/pipecat 的异步工具与「先答用户后补结果」；Home Assistant 的字段级隔离；semantic-router 的可校准路由。同时有两个反例（Claude SDK 没有 mid-turn steer、goose 把语音与 run 互斥），说明「插话并继续」不是免费得到的。
6. **最大的不确定是宿主能力**（T 的载体、`source.kind:'user'`、`tool/call` 时序、DOM 皮肤）——它们都有降级路径，不影响 P0 的成立。

### 5.2 剩余假设与未核实清单

| # | 假设/未核实 | 影响的结论 | 怎么验证 |
|---|---|---|---|
| U1 | T 的载体三选一（O1 fork / O2 新建 / O3 subagent）能在插件作用域创建，且「侧栏隐藏」成立（list.ts 的过滤只在 search()） | P1-2 的 T | 按 P1-2 的 5 项探针各做一次；失败退回单线 |
| U2 | `agent.steer({source:{kind:'user'}})` 被宿主接受并按用户消息渲染 | P0-1 | 测试会话直接调 `steer`，看 `session/event` 与转录 |
| U3 | `tool/call` 事件在工具执行前落盘 | P0-5 | 跑 3s bash，记录事件到达时间 |
| U4 | `foldedReplies` 只折叠完成的轮（已读 presentation-policy.ts:27-60，未在浏览器验证） | 「不展示」口径 | 浏览器实测进行中轮与展开态 |
| U5 | `dispose()` 后无持久化残留 | P1-2 | 挂断后列会话、查 store 与持久化文件 |
| U6 | 宿主没有可观察的「压缩/维护」事件 | 4.10.2 | grep `dsh-command-compact` 的事件并实测 |
| U7 | side/新建会话的侧栏位置、面包屑、工作区归属（可能落「未分组」） | T 的体验 | 探针里看 `list()` 与侧栏 |
| U8 | 外部项目复核级别：已复核 Codex 的 `MessagePhase`/`RealtimeHandoffMode`/`SessionInputSaved`/`StartOrSteer` 调用点、openinterpreter 的 `NonSteerableTurnKind`、LiveKit `ctx.update` docstring、pipecat `_STARTED_DESCRIPTION`；其余为 `[源码·子代理]`/`[文档·子代理]` | §2 各条启示 | 实施前按需复核 |
| U9 | 许可证：Codex/openinterpreter/opencode/Apache-2.0/MIT/BSD-2 可参考；Claude Code 仓库 license 为 null | — | 不复制代码即可 |
| U10 | `dsh-subagent` 能否被插件直接调用来承载 T | 替代方案 | 读 subagent 服务 API 并试调 |
| U11 | DSH 是否有「只 abort 当前 LLM 请求」的内部 API（cline 的 modelSteerController 等价物） | L2 是否只能近似 | 读 agent-loop / llm 服务代码；目前没有公开 API |
| U12 | 鱼脑侧是否接收 outbox 的 `call-note` 并合并进记忆 | note 的持久化 | 与鱼脑侧确认协议；未确认前话术不承诺 |
| U13 | 通话态 CSS 隐藏的 DOM 选择器 | P1-6 | 浏览器检查转录 DOM，优先 `data-` 属性 |
| U14 | `agent.steer` 能否顶掉已排队的 followup、是否写进转录、长工具期间的实际生效点（r-steer 列出的 4 项） | 路由与验收口径 | 测试会话逐项实测 |

### 5.3 子调研文件索引与说明

- `docs/research/2026-12-17-interjection/01-steer-interrupt.md` —— Codex `StartOrSteer`、opencode inbox/清理窗口、cline 两个中断域、Claude SDK 反例、goose 反向样本（r-steer，5 条已核实；OpenHands / aider / autogen 为未完成占位，不用于证据）
- `docs/research/2026-12-17-interjection/02-channels-progress.md` —— Codex `MessagePhase`/quiet 通道、GPT-5 cookbook、Claude Agent SDK、Claude Code statusline、opencode 消息 part、AG-UI、Gemini CLI、OpenHands splitInlineThink（r-channels，8 条；cline 未纳入并记了原因）
- `docs/research/2026-12-17-interjection/03-dual-lane-async.md` —— chat-supervisor、LiveKit 异步工具、pipecat 异步工具（r-lanes，3 条）
- `docs/research/2026-12-17-interjection/04-routing-relevance.md` —— semantic-router、Rasa、openinterpreter admission、OVOS、Home Assistant（r-route，5 条 + 4 个排除候选）
- `docs/research/2026-12-17-interjection/review-d1.md` —— 设计红队审查（本文已按其结论修订；review-d2 为证据/一致性审查）
> 口径说明：子文件合计 21 条（含未采用与重复项），正文 §2 采用 17 条；未采用项（OpenHands 的 splitInlineThink、Gemini CLI 的 inlineThinkingMode、humanlayer 等）保留在子文件里，正文引用时直接指子文件，不重复列入 §2。

- 既有：`docs/research/ext-2026-12-17/03-realtime.md`、`docs/research/2026-12-17-realtime-latency.md`、`docs/design-v3-research-driven-2026-12-17.md`

## 6. 审查与修订记录

本文在定稿前做了一轮**设计红队审查**（`docs/research/2026-12-17-interjection/review-d1.md`，逐条对回源码）与一轮证据/一致性审查（`review-d2.md`）。红队给出的判断是「初稿不可作为最终交付」，本文按其结论做了修订，记录如下（便于后续追溯「为什么这么写」）：

| 审查项 | 结论 | 本文的处理 |
|---|---|---|
| R1 [blocker] 「不展示」被写成已解决，但 `foldedReplies` 只在完成轮折叠 | 成立 | 改写 §0-3、§5.1-3 为「部分满足」；P2-2 改成「审计视图」；新增 **P1-6 通话态皮肤**（DOM 实测）或产品认可口径 |
| R2 [high] 只做到 step 边界插入，缺硬打断 | 成立 | 新增 **§4.3.5 三档打断**（L1/L2/L3），引 cline 的两个中断域；L2 仅在无工具执行时近似 |
| R3 [high] 中止轮不写回；「工作作废」说过头 | 成立 | §1.3 重写；新增 **P0-2 中止兜底写回**；修正三态表措辞（历史保留，丢的是收尾与写回） |
| R4 [high] 先 steer 后 stop 会滞留 | 成立（已读源码确认 wake 只对 maintenance/abort 期唤醒锁存） | **P0-2** 增加「cancel 后检查 inbox 非空则补 followup」；§4.10.2 删掉自建队列的重复实现 |
| R5 [high] 侧栏隐藏证据不成立；side 是 fork 而非 header 标签 | 成立 | **§4.2.2 重写**为「载体三选一（O1 fork / O2 新建 / O3 subagent）+ 探针」；U1/U7 升级为 P1 准入条件 |
| R6 [high] T 的回复过不了 `speechGate` | 成立 | **P1-2** 明确加 `talkSessions` 闸门分支；验收加「T 回复出现在 `/voice/queue` 且 lane=talk」 |
| R7 [medium] 缺「路由 × T 在场」矩阵 | 成立 | 新增 **§4.3.6 矩阵**；§0-5 的表述精确化为「默认单线、必要时 T」 |
| R8 [medium] note/work 边界与并发顺序 | 成立 | §4.3.2 规则改为「含任务实体的祈使句优先判 work」；新增 route 未定时的中性句规则、utteranceId 排序与去重 |
| R9 [medium] note 的「记下了」无持久化 | 成立 | §4.3.1/§4.3.4 改写 + **P1-3** 增加 `call-note` outbox 路径；未确认前话术不承诺 |
| R10 [medium] 已播文本与写回不一致 | 成立 | §4.1 增加「已播即算（provisional）」，写回改为「已播 ∪ 轮末 final」；验收加 S10 |
| R11 [medium] §1 四处事实错误 | 成立（已逐条核对源码） | 修正 steer 可用性/无 `expectedTurnId`/「绝不丢话」/`callPhase` 驱动源；行号一并订正 |
| R12 [medium] 单脑测试比文档假设更严 | 成立（`SPEAK_SITES` ids 恰为 W1-W3、`followup`/`llm.stream` 唯一） | **P0-6** 明确 W5 与测试白名单改法；P1-1 复用代理路由的 `llm.stream` 调用点 |
| R13 [medium] 未讨论替代与失败模式 | 成立 | §4.7 增加 F9–F12 与「替代方案」（subagent 承载、L2 硬打断）；P1-2 探针含热重载幂等 |
| R14 [low] 引用小错 | 成立 | `AgentHandle` 改为 193-196；删掉「allow 空可能被拒」的兜底说法；补包名/解出目录映射表 |

未采纳的审查暗示只有一条：**「把 commentary 念出来当进度」**（红队未提，两个调研子代理提过）。本文坚持不念，理由见 §3.1——用户要求「只读对用户的回复」。


**第二轮（证据与一致性审查，`review-d2.md`）**：结论是「证据侧成立，只需 1 处删改 + 1 处跨文档口径声明 + 3 处编号/引用订正」，处理如下：

| 审查项 | 结论 | 本文的处理 |
|---|---|---|
| D2-1 [high] §4.1 仍把 `foldedReplies='final'+compact` 当作「不展示」的零侵入实现，且皮肤写成 P2 | 成立（漏改） | §4.1 该条改写为「审计视图，不是不展示」，指向 P1-6；删掉「零侵入」表述 |
| D2-2 [high] §4.8 称与 latency P0-2「不冲突」，但该文第 1/3 步要求念 commentary | 成立 | §4.8 改为「只吸收第 2 步 filler；第 1/3 步不采纳，以本文 P0-3 为准」；并在 latency 文档 P0-2 处加反向指针 |
| D2-3 [medium] C6「取消是显式意图」与 L2 冲突 | 成立 | C6 增加「例外：L2 在无工具流式阶段近似请求级中断」及删除条件 |
| D2-4 [medium] semantic-router「显式 none-of-these」过头 | 成立 | §2.B1 标题与可借鉴、C8 改为「未过线返回空 name + `calibrated`（约定）」 |
| D2-5 [medium] `MessagePhase` 被反复引用但 §2 无落点 | 成立 | §2.A1 增第 7 条机制（`phase: Option<MessagePhase>`，引 models.rs/items.rs） |
| D2-6 [medium] §4.7 与 §6 两套 F 编号同名不同义 | 成立 | §6 全部改为 R1–R14，正文 4 处引用改为「§6 Rxx」 |
| D2-7 [low] 「reasoning 只暴露 summary」不在所引 notebook | 成立 | 删除该句（该事实改由 §2.A1 的 items.rs 承载） |
| D2-8 [low] A6（cline）落在 2.B 分组下 | 成立 | A6 移回 2.A 分组末尾 |
| D2-9 [low] §4.8 说 D9 隐含「打断=cancel」 | 成立 | 改为「D9 未规定 cancel 归属，本文补上」 |
| D2-10 [low] 子文件 21 条与正文 17 条无对照 | 成立 | §5.3 加口径说明 |
| D2-11 [low] 三处引用精度 | 成立 | A4 补 697/790；OVOS 路径补 `ovos_core/intent_services/`；B2 证据补 `rule_policy.py:1212-1224` |

两轮审查的共同点：**证据侧扎实（13 个外部仓库逐字复核、20 余处宿主行号命中），问题集中在「结论与设计节的口径一致性」与「引用精度」**。这也是本文最后 10 处修订的由来。

