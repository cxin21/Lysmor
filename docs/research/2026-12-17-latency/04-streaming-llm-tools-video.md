# 04 · 流式 LLM / 工具调用期反馈 / 长任务异步化 / 音视频并行
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

调研路线：流式 LLM 输出、工具调用期间的状态反馈、长任务异步化、音视频并行。抓取时间 2026-12-17，均取各仓库 `main`/`master` 分支与官方文档站点。
证据级别记号：**[源码]** = 直接读到源码/规范原文；**[文档]** = 读到仓库内文档或官方文档站原文；**[README 声称，未复现]** = 仅项目自述数字（本轮无性能数字可引，均未出现）；**[未核实]** = 只看到线索，没读到一手代码。
排除名单（03-realtime.md 已调研）：pipecat、smart-turn、silero-vad、vocode-core、ten-framework、delayed-streams-modeling、kokoro、rhubarb-lip-sync、lipsync-2d。

---

## 1. vercel/ai（AI SDK）

- ① repo：<https://github.com/vercel/ai>（GitHub API 2026-12-17：license 字段 `NOASSERTION`，多包 monorepo 未逐包核实；28.6k star）
- ② 怎么处理延迟
  - **[源码]** 一次响应是一条**贯穿全部工具轮次**的 SSE 流，不是「文本流结束 → 工具 → 再开一条流」。`packages/ai/src/ui-message-stream/ui-message-chunks.ts` 定义了完整 chunk 词表：文本 `text-start/delta/end`；工具入参 `tool-input-start`(L51)/`tool-input-delta`(L62)/`tool-input-available`(L67)/`tool-input-error`(L78)；审批 `tool-approval-request`(L90)/`tool-approval-response`(L100)；工具结果 `tool-output-available`(L108)/`tool-output-error`(L118)/`tool-output-denied`(L127)；推理 `reasoning-*`；自定义 `data-${string}`(L203)；**步骤边界 `start-step`(L213)/`finish-step`(L216)/`reset-step`(L219)**；整条消息 `start`(L222)/`finish`(L227)/`abort`(L242)。
  - **[文档]** `content/docs/04-ai-sdk-ui/50-stream-protocol.mdx` L117：数据流用 SSE 承载（ping 保活、可重连）；L341/354/367 给出原始帧例：模型还在吐 JSON 时前端已经能收到 `tool-input-start` → `tool-input-delta`（如 `"inputTextDelta":"San Francisco"`）→ `tool-input-available`。前端因此在**工具参数尚未生成完**时就能显示「正在决定怎么查」而不是空白。
  - **[文档]** 同一流的 `data-*` 自定义段可承载任意进度：`content/docs/04-ai-sdk-ui/20-streaming-data.mdx` L64-113，`writer.write({type:'data-notification', data:{message:'Processing your request...'}, transient:true})`；`transient:true` 不进消息历史，只给 UI；同一 `id` 的 data part 再次写入即更新原 part（L99-102 reconciliation）。这就是「工具执行中」最小成本的进度通道。
  - **[文档]** 工具执行是流里的一步：`content/docs/03-ai-sdk-core/15-tools-and-tool-calling.mdx` L399-401，`stopWhen` 打开多步后，模型调用工具→自动把工具结果回填→继续生成，直到无工具调用或满足停止条件；整段都在同一条流上，由 `start-step`/`finish-step` 分隔。审批不暂停执行：L246 说明需要人工审批时先返回 `tool-approval-request` part，第二次请求再继续。
  - **[文档]** UI 侧的状态机：`content/docs/04-ai-sdk-ui/03-chatbot-tool-usage.mdx` L190-234，按 `part.state` 分派 `input-streaming` / `input-available` / `approval-requested` / `approval-responded` / `output-available` / `output-error`。
- ③ 可借鉴：把「工具轮次」建模为**同一条流内的 step**，而不是「打断语音、等最终答复」；工具入参在生成阶段就流式外发；`data-*` transient 事件给 UI/语音层做进度提示；`tool-input-*` 让「LLM 开始干活」本身成为可显示的中间态。
- ④ 不能照搬：TypeScript 生态（`useChat`/React），Lysmor 的宿主是 DSH（JS 插件 + 本地 Python 鱼脑），无法引入其前端运行时；协议是这个仓库内部的 UI 消息流（非标准），只能作为事件模型参照；许可证需按子包核实（见①）。
- ⑤ 对 Lysmor 的启示
  - 把 `index.js:602-700` 的「遇 tool-call-delta 就整轮静音」改成 **step 状态机**：在 `agent/assistant-stream` 钩子里维护 `stepStart/stepEnd`（工具开始即发一个 `step` 事件到已有的 `/voice/queue`），工具结束再开下一 step，而不是丢弃整轮语音。
  - 新增一个与 `/voice/queue` 并列的 `/voice/events`（或复用现有 SSE 路由），只承载 `data-*` 同构的 transient 事件：`{type:'tool-progress', tool, phase:'start|running|done', message}`。语音层只消费这个，不依赖 DSH 内部事件细节。
  - `tool-input-delta` 的思路可映射到 DSH：**收到 tool-call-delta 的第一帧就发 `tool-progress:start`**（而不是等 700ms grace 后再决定是否朗读），此时口播一句极短 filler（见项目 5），比沉默强。

---

## 2. langchain-ai/langgraph

- ① repo：<https://github.com/langchain-ai/langgraph>（MIT；46.4k star）
- ② 怎么处理延迟
  - **[源码]** `libs/langgraph/langgraph/types.py` L133-146 定义 `StreamMode = Literal["values","updates","checkpoints","tasks","debug","messages","custom","tools"]`，docstring 说明每模的语义：`messages` = 逐个 token 吐出 LLM 消息并带元数据；`custom` = 节点内用 `StreamWriter` 发自定义数据；**`tasks` = 任务开始/结束事件（含结果与错误）**；`checkpoints` = 每当产生 checkpoint 发事件。
  - **[文档]** `get_stream_writer()` 在节点/工具内部写进度，例如 `writer({"status": "thinking of a joke..."})`（<https://docs.langchain.com/oss/python/langgraph/streaming> 的 Custom data 段）；可同时 `stream_mode=["updates","custom"]` 既拿节点状态更新又拿自定义进度。
  - **[源码]** `types.py` L969 起 `interrupt(value)` docstring：在节点内首次调用抛 `GraphInterrupt`，把 `value` 交给客户端；客户端用 `Command` 的 `resume` 恢复；**必须启用 checkpointer**（依赖持久化图状态）；恢复时**该节点从头重跑**（非续点），可多次 `interrupt` 按顺序匹配 resume 值。
  - 长任务语义：每次 step 后落 checkpoint，因此「轮次中断/进程崩溃」后可恢复；`tasks` 流模把「任务开始/结束」变成外部可观察事件，不需要改被调函数。
- ③ 可借鉴：进度事件不必由业务方自造——`tasks`（开始/结束/错误）和 `custom`（任意阶段消息）分离得干净；`interrupt` 把「等待用户/外部输入」显式化，恢复基于持久状态。
- ④ 不能照搬：LangGraph 是 Python/TS 的图编排框架，要求整个 agent 由它调度；DSH 的轮次归宿主所有，插件不能接管图执行。许可证 MIT 可用，但引入整套运行时对单机插件过重；`interrupt` 语义依赖其 checkpoint 模型，无法直接映射到 DSH 的 `agent/pre-step` 钩子。
- ⑤ 对 Lysmor 的启示
  - 在插件层自建一个**极小的任务表**（`Map<turnId, {step, toolCallId, status}>`），用 `tasks` 语义产出两个事件：`tool.started` / `tool.finished`，直接写进 `/voice/queue` 旁的 SSE 流；`agent/turn-stopping` 时补 `run.finished`。
  - `index.js:760-790` 目前把「最终答复」当成唯一入队时机；改用「step 级」入队：每个 `text-delta` 段在 `finish` 后即可入队，不必等 `turn-stopping`；工具轮期间允许播报一句「我看一下」类 `custom` 状态（受项目 5 的 filler 机制约束）。
  - 若要「工具结果回来后接着刚才那句说」：给每个 tool call 保留 `resumeToken`，在 `agent/assistant-stream` 收到新 step 的首个 delta 时判断是否与上一 step 连续，决定是续播还是新起一句。

---

## 3. openai/openai-agents-python

- ① repo：<https://github.com/openai/openai-agents-python>（MIT；31.3k star）
- ② 怎么处理延迟
  - **[源码]** `src/agents/stream_events.py` 定义三类事件：`raw_response_event`（原样透传 LLM 流），`run_item_stream_event`（包装 RunItem，`name` 取值：`message_output_created`、`handoff_requested`、`handoff_occured`、`tool_called`、`tool_search_called`、`tool_search_output_created`、`tool_output`、`reasoning_item_created`、`mcp_approval_requested/response`、`mcp_list_tools`），`agent_updated_stream_event`（换 agent）。
  - **[文档]** <https://openai.github.io/openai-agents-python/streaming/>：`Runner.run_streamed()` 返回 `RunResultStreaming`，`result.stream_events()` 是异步事件流；文档明确「streaming 让调用方展示进度更新与部分响应」；并警告**不能只消费到最后一个 token 就退出**——session 持久化、审批记账、历史压缩等后处理可能在最后一个可见 token 之后才完成，`result.is_complete` 才是最终状态。
  - **[文档]** 同页：`message_output_created` 只表示「一条消息生成完」，之后仍可调工具并再写一条；示例里先「起草报告」再调工具保存再确认，「只有确认那条才是 final output」，由应用决定哪些消息展示给用户（「Choose which messages to show in chat」）。工具事件 `tool_called`/`tool_output` 是独立的进度点。
- ③ 可借鉴：**把「模型 token」与「运行项（消息/工具调用/工具结果/交接）」拆成两类事件**，UI/语音层可以一个都不丢、按类型决定要不要说出口；对「哪些消息算最终答复」显式选择，而不是默认最后一条。
- ④ 不能照搬：Python 框架，负责整个 run 生命周期（含会话、审批、handoff），而 DSH 的 run 由宿主驱动、插件只能挂在 pre-step / assistant-stream / turn-stopping 上；事件是 Python 对象，不能直接跨进浏览器；无中文/延迟参数可调。
- ⑤ 对 Lysmor 的启示
  - 在 `voice.js` 现有 `createSpeechSplitter` 前加一层「run-item 归类」：`tool-call-delta` → `tool_called`（触发 filler，或至少更新事件流）；`tool result` → `tool_output`（决定是否补一句「找到了」）；`text-delta` → `message_output_created`（走原 TTS 链）。
  - 「最后一个 token 之后还有收尾」的警告直接对应 Lysmor 的 `turn-stopping` 竞态：**TTS 入队不能以最后一条 delta 为结束标志**，应以 `turn-stopping` 后的最终状态为准；但首音可以更早发（见上条），两者解耦。

---

## 4. Model Context Protocol 规范（modelcontextprotocol/modelcontextprotocol）

- ① repo：<https://github.com/modelcontextprotocol/modelcontextprotocol>（GitHub API license `NOASSERTION`，未核实具体协议文本许可；9.9k star）
- ② 怎么处理延迟
  - **[源码/规范]** `docs/specification/2025-11-25/basic/utilities/progress.mdx`：请求在 `_meta.progressToken` 里带 token；接收方发 `notifications/progress`，字段 `progress`（**每次必须递增**，即使 total 未知）、可比 `total`、可选 `message`（**SHOULD 提供人类可读的进度信息**）；完成/终止后**必须停止**通知；双方 **SHOULD 做限流**防刷屏；task 型请求的 token 在整个 task 生命周期内复用。
  - **[源码/规范]** `.../utilities/cancellation.mdx`：`notifications/cancelled {requestId, reason}`；接收方 SHOULD 停止处理、释放资源、**不再为该请求发响应**；可能晚到（请求已完成），双方 MUST 优雅处理竞争；「**Application UIs SHOULD indicate when cancellation is requested**」。
  - **[源码/规范]** `.../utilities/tasks.mdx`：tasks 是「durable state machines … intended for requestor polling and deferred result retrieval」（L14）；**两阶段响应**：服务端立刻返回 `CreateTaskResult`（含 taskId、status、statusMessage、ttl），真实结果稍后经 `tasks/result` 取（L123-126）；L173 明确指出「host 应用可能希望在 task 执行期间**把控制权还给模型**」；工具在 `tools/list` 里用 `execution.taskSupport: required|optional|forbidden` 声明是否支持 task 化；取消 task 用 `tasks/cancel` 而非 `notifications/cancelled`；`tasks/list` 可枚举。**spec 自标 tasks 为 experimental（L9）**。
- ③ 可借鉴：这是「工具执行期反馈」的协议级蓝图——**立即 ack（taskId）＋ 进度通知（递增 progress + 人类可读 message）＋ 事后取结果（tasks/result）＋ 可取消（带 reason）**；`message` 字段天然适合转成一句中文口播；限流要求提醒别把每个 token 都变成 TTS。
- ④ 不能照搬：MCP 是 host↔client↔server 的 JSON-RPC 协议，DSH 插件不是 MCP server（内部调用不经 JSON-RPC），tasks 仍是实验特性；把每条工具调用都包成 task 需要协议两端都支持 `tasks.requests.tools.call`；规范不规定 UI 与语音行为。
- ⑤ 对 Lysmor 的启示
  - 把「一次工具调用」按 task 语义落成插件内对象：`{taskId, tool, status:'working', statusMessage:'我在查…', progress:0..1, ttlMs}`；`/voice/events` 暴露给浏览器；**`statusMessage` 直接用作 filler 文本**（限流：同 token 至少间隔 1.5-2s 才再播，避免刷屏，参考 spec 的 rate limiting 要求）。
  - 取消语义对齐：浏览器的「停止/打断」→ 插件发取消 → 对正在跑的 TTS 流（`/voice/stream` SSE）与待播句子都发「stop」事件；对应 `notifications/cancelled` 的「不要再发响应」：SSE 流关闭后不再排队残余句子。
  - `tasks/result` 的「延迟取结果」映射到 `turn-stopping` 后的最终答复：**首音可以来自 progress/filler，终音来自 tasks/result**，两条路径分开实现，互不阻塞。

---

## 5. livekit/agents

- ① repo：<https://github.com/livekit/agents>（Apache-2.0；15.6k star）
- ② 怎么处理延迟
  - **[源码]** `livekit-agents/livekit/agents/voice/tool_executor.py` L331-339：`execute()` 的 docstring 是「**Run tool. Returns when the first `ctx.update()` lands or the tool returns.**」——工具第一次上报进度时就**提前返回**，让对话继续；工具本体作为 asyncio task 留在 `_running_tasks`；有 `get_running_tasks`/`cancel_task`/`cancel_all`/`drain`、`_enqueue_reply`/`_deliver_reply`（延迟回复）与 `AsyncToolOptions`（update/duplicate/reply 的模板）。
  - **[源码]** `.../voice/filler_scheduler.py`：`_FillerScheduler` —— docstring「Background task that fires filler speech during a long-running step」；循环 `wait_for_idle()` → 等 `delay`（被 agent 说话/用户说话/tool 拿到话语权则重置）→ 播 `source` → 按 `interval` 重试，`max_steps` 封顶；`reset_dwell()` 供 `ctx.update()` 调用，「工具刚拿到话语权时暂停 pending filler，等 idle 后再重新计 delay」。**【未核实：未在 voice/ 包内找到该类的调用点，可能是尚未接线的内部组件】**。
  - **[源码]** `.../voice/avatar/_runner.py`：`AvatarRunner` = 「generates synchronized avatar video based on received audio」；构造参数 `_queue_size_ms: int = 100`（注释「queue size of the AV synchronizer」）、`_playback_position`、`_audio_playing`、`_lazy_publish`。即**视频由音频驱动、带 100ms 级同步队列**，不是两条独立竞速的管线。
  - **[源码]** `.../voice/room_io/_input.py`：`_ParticipantInputStream` 同时管理 `rtc.VideoStream | rtc.AudioStream`，每个流有独立 `_forward_task = asyncio.create_task(...)`，按帧 `_process_frame`；音频/视频各是独立 asyncio 任务、独立 stream 对象（`_ParticipantVideoInputStream` 继承同基类），不是同一把锁/同一线程串行。
- ③ 可借鉴：①「工具首次进度即让对话继续」+ 延迟回复，是把长工具调用从对话轮里摘出去的标准做法；②filler 的 delay/interval/max_steps 与「用户或 agent 说话即重置」是可直接抄的参数模型；③音视频同步用**音频驱动视频 + 小队列**，而不是双管线硬对齐。
- ④ 不能照搬：依赖 LiveKit 房间（rtc 轨道、participant、worker 进程模型），Lysmor 是单机浏览器+本地插件；Apache-2.0 可用，但 `AgentSession` 整套与 DSH 的 `agent/*` 钩子不兼容；`filler_scheduler` 在当前 main 的调用点未核实，不能当作稳定 API 依赖。
- ⑤ 对 Lysmor 的启示
  - 在 `index.js` 里给每个 tool call 加 `firstUpdateReturn`：`agent/assistant-stream` 第一次看到该 `toolCallId` 的 delta 时立即触发一次 `filler` 入队（参数：`delay=250ms` 起、`interval=2500ms`、`maxSteps=2`，在用户说话或下一段 text-delta 到达时取消），**替代当前「整轮不朗读」**。
  - filler 文本不要固定「嗯…」，用一句与工具语义弱相关的短句（如「我看看」「稍等」），并在 tool 完成时立刻 `cancel` 未播的 filler（避免和正式答复叠音）。
  - 视频通话窗（`client.js HerVideoCall`）若要加摄像头理解：按 AvatarRunner 的思路**以音频时间轴为主时钟**，视频帧只做带时间戳的旁路样本，进独立队列（见项目 6），不参与音频管线调度。

---

## 6. aiortc/aiortc（音视频并行的背压层）

- ① repo：<https://github.com/aiortc/aiortc>（BSD-3-Clause；5.1k star）
- ② 怎么处理延迟
  - **[源码]** `src/aiortc/rtcrtpreceiver.py` L77-114：解码在**独立线程** `decoder_worker`（`input_q: queue.Queue` → `output_q: asyncio.Queue`），解码结果用 `asyncio.run_coroutine_threadsafe(output_q.put(frame), loop)` 投回事件循环；L267 `self._queue: asyncio.Queue = asyncio.Queue()` **无界**——消费端慢时不会丢帧，只会让队列变长（延迟/内存上涨）。
  - **[源码]** `src/aiortc/jitterbuffer.py` L11 `MAX_VIDEO_WAIT = VIDEO_CLOCK_RATE`（1 秒时长的抖动缓冲上限），配合 `_remove_frames`/`smart_remove`(L202) 丢弃过旧帧——**有界丢弃发生在抖动缓冲层，不在传输层**。
  - **[源码]** `src/aiortc/rtcrtpsender.py`：`_run_rtp`(L535) 循环里 `enc_frame = await self._next_encoded_frame(codec, track)`；`_next_encoded_frame` L455 `data = await track.recv()`，L477 编码走 `run_in_executor`（CPU 密集工作不占事件循环）；发送循环由 `track.recv()` 的节奏驱动，即**背压＝await 拉取**，写不快时自然让上游变慢；另有 keyframe 请求/丢弃逻辑（L420, L529, L592）。
- ③ 可借鉴：「线程解码 + asyncio 队列 + 有界抖动缓冲丢弃 + await 背压」的四层分工；**CPU 密集（解码/推理）永远不进事件循环**；一旦某条队列无界，就必须约定「谁丢、丢到哪一层、按什么时间戳丢」。
- ④ 不能照搬：Python WebRTC 栈，Lysmor 不做点对点 RTP；`asyncio.Queue()` 无界这一事实说明**别照抄它的接收队列**，要改成有界+丢弃；BSD-3 许可证本身没问题。
- ⑤ 对 Lysmor 的启示
  - 若做视频理解：**摄像头帧采集与 VLM 推理放独立 worker**（Python 鱼脑侧线程/进程，或浏览器侧独立 `MediaStreamTrackProcessor` 读取器），结果经有界队列（如 `maxsize=2`，满了丢最旧帧——对应 `MAX_VIDEO_WAIT` 的「过期即弃」）交给主事件循环；**禁止在 `/voice/asr`、`/voice/queue` 的请求线程里同步等 VLM**。
  - 旧 `code/video/server.py` 的 `describe_frame` 超时 90s 且 `camera_interval_ms=15000`：按此模型应改成「发现新帧才覆盖待处理槽位 + 任务带 deadline（如 3s 过期丢弃）」，绝不让视频推理阻塞 LLM 回复生成。
  - 音频侧参考其「发送循环 await 拉取」：`/voice/stream` SSE 的 TTS 流若下游（浏览器播放）来不及，应让服务端感知（backpressure/ack）或按句限流，而不是无限缓存 PCM。

---

## 7. crewAIInc/crewAI

- ① repo：<https://github.com/crewAIInc/crewAI>（MIT；62.0k star）
- ② 怎么处理延迟
  - **[文档]** <https://docs.crewai.com/en/concepts/event-listener>：全局事件总线（`BaseEventListener`），类型化事件覆盖生命周期——工具使用 `ToolUsageStartedEvent` / `ToolUsageFinishedEvent` / `ToolUsageErrorEvent`（带 execution duration）；任务 `TaskStartedEvent`/`TaskCompletedEvent`/`TaskFailedEvent`；Agent `AgentExecutionStartedEvent`/`Completed`/`Error`；MCP `MCPToolExecutionStartedEvent`/`Completed`（含 duration）。监听器与业务代码解耦，可只订阅「工具开始/结束」做进度展示。
  - **[文档]** <https://docs.crewai.com/en/concepts/tasks> Task Attributes：`async_execution: bool`（默认 False，「Whether the task should be executed asynchronously」）与 `callback`（「Function/object to be executed after task completion」）——**后台执行 + 完成回调**的声明式写法；`context` 可把其他 task 输出作为本 task 输入。
- ③ 可借鉴：进度事件应该来自**事件总线**而不是散落在调用点；「工具开始/结束」事件自带 duration，前端/语音层只做订阅即可；长任务用 `async_execution + callback` 把「发起」与「取结果」解耦。
- ④ 不能照搬：CrewAI 是角色协作 + 任务编排框架（依赖 LLM、工具、crew 进程模型），与 DSH 的会话/钩子体系不兼容；MIT 可用但引入成本高；其事件总线是进程内回调，没有面向语音/低延迟的设计。
- ⑤ 对 Lysmor 的启示
  - 在插件里做一个最小事件总线（`voice.js` 或新文件 `events.js`）：`tool.usage.started/finished`、`turn.started/finished`，由 `agent/*` 钩子发射；**浏览器 `/voice/queue` 与 `/voice/stream` 只订阅，不再在钩子里写 UI 判断**，便于后续 400ms 轮询接口改成事件推送。
  - 「后台执行 + 回调」映射到 DSH 侧的耗时工具（搜索、截图、VLM）：工具一进来先回一个 `accepted` 事件（让 LLM 可以继续说），完成后再把结果作为新消息/事件注入，避免 `stepDelivery` 的 30s 输入框等待（`client.js` stepDelivery 200ms 轮询那条路）。

---

## 横向对照表

| 项目 | 路线 | 关键机制 | 首音/首字策略 | 打断/取消语义 | 证据级别 |
|---|---|---|---|---|---|
| vercel/ai | 流式 LLM + 工具入参流 + 渐进 UI | 单条 SSE 贯穿多 step；`tool-input-start/delta/available`、`data-*` transient、`start-step/finish-step`、`abort` | 首 token 即外发；工具参数未生成完也可显示 | `abort` chunk + 流关闭 | [源码]+[文档] |
| langgraph | 状态图流式 + 长任务持久化 | `stream_mode` 8 模；`tasks` 开始/结束事件；`custom` writer 从节点内发进度；每 step checkpoint | messages 模式逐 token | `interrupt` 抛异常暂停、`Command.resume` 恢复；需 checkpointer | [源码]+[文档] |
| openai-agents-python | 运行事件流 | `raw_response_event` / `run_item_stream_event`（tool_called、tool_output、handoff…）/ `agent_updated` | 原始 delta 直通 | 未专门验证；流迭代器结束即 run 结束 | [源码]+[文档] |
| MCP 规范 | 协议级进度与任务 | `progressToken` + `notifications/progress`（递增、可带人类可读 message）；task 两阶段响应 + `tasks/result`；`tasks/cancel` | （协议，不涉及语音） | `notifications/cancelled{requestId,reason}`；UI 应显示已请求取消 | [源码/规范]（tasks 为 experimental） |
| livekit/agents | 实时语音 agent | 工具首次 `ctx.update()` 即返回；`_FillerScheduler`；`AvatarRunner` 音频驱动视频 + 100ms 同步队列；音/视频独立 asyncio 流任务 | 工具执行中播 filler（delay/interval/max_steps） | `cancel_task`/`cancel_all`；用户/agent 说话重置 filler | [源码]（filler 调用点未核实） |
| aiortc | 音视频并行传输/背压 | 解码线程 + asyncio 队列（无界）+ 有界抖动缓冲丢弃 + `await recv()` 背压；编码走 executor | 不适用 | 轨道替换/`MediaStreamError` 结束 | [源码] |
| crewAI | 长任务异步 + 事件总线 | `ToolUsageStarted/Finished` 等类型化事件 + duration；`Task(async_execution, callback)` | 不适用 | 未专门验证 | [文档] |

---

## 浏览器端音频采集与播放的并行（AudioWorklet vs MediaRecorder、WebAudio 播放调度）

### 采集：MediaRecorder 整段录制是首音与断句的结构性瓶颈
- **[规范/MDN]** `MediaRecorder.start(timeslice)`：传 `timeslice` 后媒体被切成该时长的**独立 chunk**，否则默认「recording the media in a single large chunk」；`dataavailable` 在每 `timeslice` 或整段录完时触发（<https://developer.mozilla.org/en-US/docs/Web/API/MediaRecorder>，`start()` 与 `dataavailable` 段）。即：即使设了 timeslice，每个 chunk 仍是容器片段，Lysmor 的 `blobToWav16k`（整段 `decodeAudioData`）仍要等 `stop()` 才能拿到可解码的完整 webm/opus——**700ms 静音 + MediaRecorder 收尾 + 解码重采样 串在同一条关键路径上**，与流式 ASR 不兼容。
- **[MDN]** `AudioWorkletNode` 的 `AudioWorkletProcessor`「does the actual audio processing in a **Web Audio rendering thread**」，与主线程分离；节点与 processor 之间用 `MessagePort` 双向通信（<https://developer.mozilla.org/en-US/docs/Web/API/AudioWorkletNode>，描述段与 `port` 属性）。
- **[推断·未在 Lysmor 实测]** 因此更优路径：`getUserMedia → MediaStreamAudioSourceNode → AudioWorkletNode`，在 processor 的 `process()` 里按块算 RMS 并在块上直接推给主线程/累积成 16k PCM 小包（100–200ms）**边录边发**，不再等 `MediaRecorder.stop()`；RMS VAD 的 700ms `silenceMs` 仍可保留为「断句确认」，但**ASR 请求可先发、后补停**（用 WebSocket/分块 POST），首字等待从「整句时长+编码」降为「最后一块+ASR 首字」。注意：AudioWorklet 只能在安全上下文用（MDN 同页 Note），Lysmor 的 `http://127.0.0.1` 属于本地安全上下文，可用；实际效果未在本轮验证。
- **[未核实]** `MediaStreamTrackProcessor`（Insertable Streams）可把 Track 变成 `ReadableStream<VideoFrame>`，但 MDN 标注 **Limited availability**（Chrome/Edge 系；Firefox/Safari 未支持），不能作为 Lysmor 跨浏览器的唯一方案。

### 播放：调度交给音频时钟，别用 `setTimeout` 起播
- **[规范/实践]** web.dev《A Tale of Two Clocks》<https://web.dev/articles/audio-scheduling>：Web Audio 的调度在**独立音频线程**执行，「即使你在调试器里把主线程断住，已调度的音频事件仍会准时播放」；反过来 `setTimeout`/`setInterval` 会被布局/GC/主线程阻塞推迟几十毫秒，**不要用 `setTimeout` 直接启动音频事件**；正确做法是 JS 定时器与音频硬件调度配合（lookahead：提前把接下来的缓冲排进音频时间线）。
- **[MDN]** `AudioBufferSourceNode.start(when)` 允许指定绝对音频时间点起播（<https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/start>）。
- **对 Lysmor 现状（`client.js:2859` 400ms 轮询 `/voice/queue`，取句后 `/voice/stream` SSE，WebAudio 边收边播）的直接影响**：①起播只要依赖「收到第一块 PCM → 立刻 `start(0)`」，首音延迟里就永远含 0–400ms 轮询相位；应把 `/voice/queue` 改为事件推送（SSE/WebSocket），或在现有 TTS 流里让首块到达即触发 `ctx.resume()` + 调度。②句子衔接用 `nextStartTime = max(ctx.currentTime, nextStartTime)` 的方式**连续排程**（lookahead 200–300ms），避免每句 `setTimeout` 起播造成句间缝隙与抖动。③打断时停止已调度源并清空「下一句队列」，与 MCP `notifications/cancelled` 的「不再发响应」语义对齐。

### 对音频/视频并行的分层结论（可直接落到 Lysmor）
1. 音频主链路（采集→ASR→LLM→TTS→播放）一条车道，全部用 async/事件队列，绝不放同步 VLM、同步文件 IO。
2. 视频线（摄像头/屏幕帧 + VLM）独立 worker/线程，**有界队列 + 过期丢弃**（参照 aiortc `MAX_VIDEO_WAIT`），结果只以「事件」形式插入音频车道（例如一个 `vision.result` filler 或下一轮上下文），不抢占 TTS/ASR 的请求线程。
3. 共享状态只通过事件总线（参照 crewAI/livekit）传，浏览器每 400ms 轮询的 `/voice/queue` 逐步替换为 SSE 推送；首音时间打点（ASR 首字、LLM 首 token、TTS 首块、播放起播）建议在 `index.js` 与 `client.js` 双侧统一加，当前全仓无打点（已由主导者核实）。

---

## 未核实清单（本轮未拿到一手证据，写作时按此边界处理）
- vercel/ai 子包许可证（根仓库 API 报 NOASSERTION）；MCP 规范仓库许可证。
- livekit `_FillerScheduler` 在 `main` 的调用点（类与参数已读到，接线未核实）。
- openai-agents / crewAI 的取消语义细节（未专门读取消相关源码）。
- 所有性能数字：本轮**未找到任何项目 README 自报的首音/延迟数值**，故全文无「README 声称」类数字。
- AudioWorklet 改造对 Lysmor 实际首音延迟的收益：**未实测**（推断，见浏览器小节）。

