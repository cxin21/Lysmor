# 双线并行：前台即时对话 × 后台持续任务 / 长任务异步化 / 工具执行不阻塞对话（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 子调研 r-lanes。只做联网调研，未改 Lysmor 任何代码。所有结论来自 2026-12-17 对 GitHub 源码的实际 `web_fetch` 读取；行号为当日 `main` 分支 raw 文本行号。未读到的内容一律写「未核实」。

## 0. 本题要回答什么

Lysmor 通话中用户随时插话，她仍在正常思考并继续干活；她的工具调用与思考不进对话流、不朗读；用户对话非必要不打断工作但必须被立即响应；插话与当前工作相关时，应插进当前工作而不是作废重来。当前实现的两个硬约束：

- `client.js` 把 ASR 文本写进 DSH 输入框再 `submit`，而 `inputActions.submit()` 固定 queue 模式 → 用户的话只能变成 next-turn 排队，要等当前轮结束。
- 被打断时调 `agent.cancel()`，当前轮整个取消、工作作废；朗读层遇到 tool-call 整轮静音（`markWorkTurn`），轮末才念最后一条。

DSH 0.3.0-rc.2 宿主已有 `agent.steer(msg)`（next-step 收件箱，运行中的 agent 在下一个 step 边界消费、同一轮继续）、`agent.followup(msg)`（next-turn）、`agent.inject(msg)`（不唤醒）。本文件只回答「别人怎么让前台继续说话、后台继续干活、工具结果异步回到对话」。

## 1. 一页结论

1. 「前台即时响应」与「后台工具完成」在同一条对话流里靠三件事解耦：① 工具一启动就把控制权还给模型（LiveKit 首次 `ctx.update()` 把进度作为工具合成返回值释放当前步；pipecat 的 `cancel_on_interruption=False` 让 LLM 不等结果继续对话）；② 工具的后续进展/结果以「迟到的对话消息」注入（pipecat 的 started/intermediate/final 三条消息；LiveKit 的延迟回复 `_deliver_reply` + 模板）；③ 用一段显式策略告诉模型「迟到的结果仍欠用户一句话：先回答用户刚说的，再把结果补在同一条回复末尾，不要重复已说过的」。
2. 「先说话再干活」是被验证过的兜底契约：openai-realtime-agents 的 chat-supervisor 在系统提示里强制「调用 supervisor 工具前必须先说一句 filler」，因为其工具调用在实时会话里是同步阻塞的；LiveKit 把同类需求做成运行时能力（`RunContext.with_filler`：工具阻塞期间会话空闲达阈值就自动播报 filler）。两者都证明：在真正阻塞的工具调用前/中，必须有来自会话本身的一句「接过话头」。
3. 「不要把整轮静音」有直接可借的规则：LiveKit 的延迟回复模板区分「结果还在对话尾部」与「用户已经说了别的」，前者直接总结，后者让模型判断是否已说过、只说没说过的那部分，甚至可以空回复；pipecat 的常驻指令要求「先回答用户，再附带结果」。这正对应 Lysmor 现在 `markWorkTurn` 一刀切静音的问题。
4. 插话进入当前工作：这些框架的答案是「不在工具执行期取消对话轮，而是让新用户消息继续进入同一会话上下文」。pipecat 异步工具在对话继续时把结果作为 developer 消息追加；LiveKit 在 `ctx.update()` 后设 `tool_choice=none` 防止重复调同一工具，并在同一 agent 的 chat_ctx 上继续。对 Lysmor 的直接映射：用 `agent.steer()` 把用户插话送进当前轮的下一步边界，而不是 queue 等待或 `cancel()` 作废（宿主已有原语，缺的是把语音链路切过去 + 工具轮不再整轮静音 + 后台结果回注策略）。
5. 真正「双脑」模式（前台快模型 + 后台强模型）在开源里只有 openai-realtime-agents 的 chat-supervisor 一个清晰样本，且它是阻塞式工具调用 + filler 覆写，不是真并行；LiveKit 的 `AgentTask` 是「把会话交给子 agent 执行任务，完成后合并上下文并恢复父 agent」，也不是并行。要「边聊边干」得靠异步工具/后台结果回注（LiveKit `AsyncToolset`、pipecat 异步工具消息协议）或宿主自己的事件循环。
6. 许可证都能用（MIT / Apache-2.0 / BSD-2-Clause），但没有一个是 JS/DSH 插件架构；可搬的是协议与状态机，不是代码。

## 2. 调研方法

- 存在性/活跃度/许可：`https://api.github.com/repos/<owner>/<repo>`（2026-12-17 拉取，字段 `pushed_at` / `license.spdx_id` / `archived`）。
- 源码：`https://raw.githubusercontent.com/<owner>/<repo>/main/<path>` 逐行读取；文内行号即该原始文本行号。

## 3. 项目清单

### 3.1 openai/openai-realtime-agents —— chat-supervisor：前台话术 agent + 后台 supervisor，靠「先说话再调工具」契约覆盖阻塞

- 链接：https://github.com/openai/openai-realtime-agents （MIT；pushed_at 2026-01-07；7039 stars；未归档；约 11 个月未推送）
- 证据级别：源码级。实际读取 `src/app/agentConfigs/chatSupervisor/index.ts`（122 行）与 `src/app/agentConfigs/chatSupervisor/supervisorAgent.ts`（320 行）全文（raw.githubusercontent.com，main 分支）。未读 `src/app/api/responses` 路由与前端 hook 全文（未核实其错误处理与并发细节）。
- 核心机制：
  - 两模型分工：前台 `RealtimeAgent`（语音实时模型，voice: sage）只挂一个工具 `getNextResponseFromSupervisor`（index.ts:110-112；提示词 index.ts:25-26 明确 You can ONLY call getNextResponseFromSupervisor / NEVER call them directly）。后台是 Responses API 的 `gpt-4.1`（supervisorAgent.ts:285），带自己的工具集 `lookupPolicyDocument` / `getUserAccountInfo` / `findNearestStore`（supervisorAgent.ts:94-148）；前台提示把这些工具写成「仅供收集参数参考，绝不直接调用」（index.ts:39-55）。
  - 「必须先说再调工具」的契约写在提示词里：index.ts:64-67 —— Before calling getNextResponseFromSupervisor, you MUST ALWAYS say something to the user (see the 'Sample Filler Phrases' section). Never call getNextResponseFromSupervisor without first saying something to the user. / After the filler phrase YOU MUST ALWAYS call the getNextResponseFromSupervisor tool. ... Do not skip the filler phrase, even if the user has just provided information or context. filler 词表在 index.ts:76-82（Just a second. / Let me check. / One moment. 等），第二个示例在 index.ts:103-108。
  - supervisor 调用本身是同步阻塞的：`getNextResponseFromSupervisor` 的 execute（supervisorAgent.ts:272-317）把整段对话历史（history.filter(log => log.type === 'message')，supervisorAgent.ts:282）与最近一条用户消息的关键上下文拼进 body（295-300），POST /api/responses 并强制 `parallel_tool_calls: false`（supervisorAgent.ts:157）。`handleToolCalls`（supervisorAgent.ts:186-253）在 while 循环里反复：收集 function_call（201）→ 本地执行 `getToolResponse`（225；样例数据在 sampleData.ts，169-180）→ 把 function_call / function_call_output 追加进 body（236-248）→ 再次请求（252），直到没有工具调用、取最终文本（203-218）。整个循环都在实时会话的这一次工具执行里，前台 agent 在此期间拿不到新指令。
  - 因此本质是：用一句会话内 filler 覆盖掉 supervisor 多轮工具循环的静默时间，而不是并行。用户打断时实时模型是否被中断由实时 API 行为决定，本仓库前端代码未逐行核实（未核实）。
- 可借鉴之处：
  - 「先接过话头再干活」的提示契约与 filler 词表（可改写成中文短句，用于 DSH 会话内工具轮的前置说明，不引入第二个模型）。
  - 「前台只负责说、后台只负责查与做」的角色切分；以及「参数收集由前台完成、工具由后台调用」的提示结构。
- 不能照搬的原因：① 需要第二个 LLM（gpt-4.1 supervisor）直接决策，违反 Lysmor 单脑原则；② 工具调用是阻塞式，工具循环期间前台无法被喂新指令，只是用 filler 掩盖；③ 仓库是 React + Next.js 演示（/api/responses 服务端代理、样例数据），且已 11 个月未更新；④ 前台提示是英文客服场景，词表与策略需重写。
- 对 Lysmor 的启示：
  - 不引入第二个 LLM：把 supervisor 的「后台」替换成 DSH 会话本身的工作轮；把「前台」替换成同一会话里 DSH 生成的短句（工具轮不再静音时，由流里的中间 assistant 文本或预置 cue 承担 filler）。
  - 关键不是复制双脑，而是复制它的契约：在耗时工具执行前，会话必须先生成/播放一句不承诺结果的短句。落到 `index.js` 的工具轮处理：检测到 tool-call-delta 时先让已产出的文本按句朗读，而不是 `markWorkTurn` 把整轮掐掉。

### 3.2 livekit/agents —— 异步工具（`ctx.update()` + 延迟回复）、`AsyncToolset`、`with_filler`、`AgentTask`

- 链接：https://github.com/livekit/agents （Apache-2.0；pushed_at 2026-12-17；15613 stars；未归档）
- 证据级别：源码级。实际读取 `livekit-agents/livekit/agents/voice/tool_executor.py`（846 行，读 1-200、320-720 并 grep 全文件）、`voice/events.py`（645 行，读 RunContext 48-300）、`voice/agent.py`（1218 行，读 AgentTask 898 起）、`llm/async_toolset.py`（96 行全文）、`llm/tool_context.py`（grep ToolFlag）、`tests/test_agent_task.py`（前 160 行）。未读官方文档站 docs.livekit.io（仓库内无 docs 目录，文档在别的仓库，未核实）。
- 核心机制：
  - 异步工具 = 工具在报告进展后继续跑，LLM 先拿到进展作为合成返回值。`_ToolExecutor.execute` 的注释（tool_executor.py:339）：Run tool. Returns when the first `ctx.update()` lands or the tool returns. 实现上工具在 `asyncio.create_task` 里跑（449），`await first_update_fut` 先返回（516）。`RunContext.update()`（events.py:181-204）文档写明：The first update releases control to the LLM with message as the tool's synthetic return; subsequent updates are coalesced into a deferred reply. 首次 update 置 `_reply_tool_choice = none`（events.py:262），注释解释「进度报告不是结果，限制该步不能再调工具，防止模型对还在查重复调用同一工具」；并打标 `_function_call.extra['__livekit_agents_tool_non_blocking'] = True`（events.py:264）。`silent=True` 时消息记给模型但不要求说话（events.py:200-203、237-239：reply_required = False）。
  - 后续进展与最终结果走「延迟回复」：`_enqueue_reply`（tool_executor.py:563-601）把 [function_call, function_call_output] 插进 chat_ctx/history 并登记 `_pending_updates`；`_deliver_reply`（602-720）等会话空闲（wait_for_idle，609/611）后 `session.generate_reply(instructions=...)`（697-701），并按「结果是否还在对话尾部」选模板（686-693）：尾部用 `REPLY_INSTRUCTIONS_AT_TAIL`（73-74：New results arrived from background tool calls ... Summarize the results naturally. Do NOT repeat information you have already told the user.）；已被新消息压过去则用 `REPLY_INSTRUCTIONS_MAYBE_COVERED`（78-82：You may have already mentioned them ... If you already told the user everything in these results, reply with an empty response ... Never repeat information you have already told the user.）。
  - 重复调用治理：`on_duplicate` 四档（allow / replace / reject / confirm），提示模板在 tool_executor.py:52-69；内置工具 `lk_agents_get_running_tasks`、`lk_agents_cancel_task`（181-200），仅当 `ToolFlag.CANCELLABLE`（tool_context.py:184-187）且允许打断才可取消（tool_executor.py:518-531）。
  - `AsyncToolset`（async_toolset.py:37-55）：session 作用域工具集，Background updates from tools in this toolset are delivered to whichever agent is current at delivery time, so a `ctx.update()` started under agent A still completes after a handoff to agent B；docstring 给出完整用法（45-54）：`@function_tool(on_duplicate=confirm, flags=ToolFlag.CANCELLABLE)` 内两次 `await ctx.update(...)` 再 return。
  - filler 自动兜底：`RunContext.with_filler`（events.py:120-161）：工具阻塞期间，后台调度器等会话持续空闲 delay 秒后播放 source（字符串或 (step)->SpeechHandle|str|None），可设 interval 周期重复；`RunContext.foreground()`（163-179）用于「等待空闲后独占发言地」包住 `await AgentTask()` 或直接 generate_reply。
  - `AgentTask`（agent.py:898 起，class AgentTask(Agent, Generic[TaskResult_T])）：只能在 tool 函数或 on_enter/on_exit 里 await（1013-1016 抛错）；await 时把会话活动切到任务 agent（previous_activity=pause，1087），任务完成时把任务 chat_ctx 合并回旧 agent（1160-1168）再 resume（1168-1171）；cancel()（953-958）中断并完成 ToolError。测试 `tests/test_agent_task.py` 展示用法：工具内 result = await InstantTask(instructions=instant) 后 self.session.say(one moment while I pull that up.)（156-157），以及 on_enter 里 await GreetingTask() 链式（87-95）。它是「会话交棒给子任务」，不是「后台并行干活」，但展示了「长任务期间由谁来说话」的路线。
  - 工具生命周期事件：ToolCallStarted / ToolCallUpdated / ToolCallEnded / ToolReplyUpdated（tool_executor.py:467-469、506-512、702-708），供 UI 展示进度。
- 可借鉴之处：
  - 「进度即工具返回值」的协议：第一次 update 就释放当前步、限制 tool_choice=none；后续 update 合并成一次延迟回复。
  - 延迟回复的两套模板（still at tail / maybe covered）——直接解决「结果回来时用户已经问了别的」的说话顺序与去重。
  - `with_filler` 的「空闲达阈值才播」策略（避免对快工具也插话）。
  - 取消/重复调用治理与 CANCELLABLE 标记。
- 不能照搬的原因：① Python + LiveKit AgentSession/AgentActivity 活动模型，AgentSession、SpeechHandle、RunContext 均为其运行时对象，DSH 插件（JS）没有对应物；② AgentTask 依赖私有活动切换与 RunState 监视，复杂度高；③ AsyncToolset 的延迟回复依赖其 generate_reply 触发模型，而 Lysmor 的单脑原则是「话由 DSH 会话生成」，需要映射成 DSH 的 steer/followup 而非另起 generate_reply。
- 对 Lysmor 的启示：
  - 阅读层（`index.js` 流处理）：工具轮出现时不再整轮静音。等价于 ctx.update()：允许工具调用前的 assistant 文本（或一段固定 cue）先按句播；工具执行期间不朗读 tool-call/reasoning 帧（保持现状）；结果回来后按 LiveKit 两模板区分「结果还在最后」与「用户已经说了别的」决定朗读哪一段。
  - 对话注入层：把后台结果作为「迟到的消息」写回 DSH 会话（inject 不唤醒 / followup / steer 视情况），并附一段策略文本（先回答用户、再补结果、别重复）。
  - `client.js` 的 barge-in：改「打断=取消整轮」为「打断=停播 + 把用户新话用 `agent.steer()` 送进当前轮」；`agent.cancel()` 仅保留给用户明确要求停止任务。

### 3.3 pipecat-ai/pipecat —— 异步工具消息协议：started / intermediate / final + 常驻说话策略 + 取消工具

- 链接：https://github.com/pipecat-ai/pipecat （BSD-2-Clause；pushed_at 2026-12-17；17859 stars；未归档）
- 证据级别：源码级。实际读取：`src/pipecat/services/llm_service.py`（2847 行，grep + 读 1421-1500、2240-2330）、`src/pipecat/services/async_tool_llm_extension.py`（169 行，读 1-140）、`src/pipecat/processors/aggregators/async_tool_messages.py`（读 1-120）、`src/pipecat/utils/async_tool_cancellation.py`（读 1-60）、`src/pipecat/frames/frames.py`（grep + 读 FunctionCallInProgressFrame 2877-2905）。未读 tests 里端到端行为用例全文（未核实具体时序）。
- 核心机制：
  - 异步工具的注册开关：`register_function(..., cancel_on_interruption=False)`（llm_service.py:1421-1467）文档（1442-1452）：When False the call is treated as asynchronous: the LLM continues the conversation immediately without waiting for the result, and the result is injected later via a developer message. 中间结果用 result_callback(..., properties=FunctionCallResultProperties(is_final=False))（121-130、2255-2270）；is_final=False 只对 async call 有效，且不解除超时（2283-2291 注释：只有 final 才清 deadline，否则进度报告会让挂死的工具无限期运行）。final 时广播 FunctionCallResultFrame 并追加 BackgroundWorkFinishedFrame（2303-2306）。
  - 三条消息的协议（async_tool_messages.py:9-29）：工具启动追加 started（role=tool）；每次中间结果追加 intermediate（role=developer）；结束追加 final（role=developer），取消也走 final 并携带取消通知。The final message exists so a result that arrives after the LLM has moved on still reaches it. When the result arrives first ... the started message is overwritten with the result, as for a synchronous call, and no final message is written.
  - 对模型的描述文本：`_STARTED_DESCRIPTION`（78-81）：This tool is still running. You will be given its result later. Do not call it again and do not invent a result in the meantime.；`_INTERMEDIATE_DESCRIPTION`（85-88）；`_CANCELLED_DESCRIPTION`（97-103）。注释还解释为何不描述消息形状（防止模型模仿协议 payload 再调工具，73-77）。
  - 常驻策略 `ASYNC_TOOL_INSTRUCTIONS`（110-119，注释 105-109 说明为什么常驻而不是只随结果到达）：A result that has arrived is owed to the user, whatever the conversation has moved on to. If the user has said something you have not answered yet, answer that first, then add the result at the end of that same reply — never before your answer. If you have already answered everything the user said, deliver just the result — do not repeat or rephrase your earlier reply.
  - 取消工具（async_tool_llm_extension.py:29-42）：cancellable_by_llm=True 的工具自动获得 cancel_<name> 工具并附带说明（async_tool_cancellation.py:26-43：Only the call stops the work: saying you cancelled it ... leaves it running and its result will still arrive and contradict you.）；`_cancel` 从 params.llm.running_function_calls() 找候选（130-137）。
  - 帧：FunctionCallInProgressFrame（frames.py:2877-2905）带 cancel_on_interruption 与 group_id（同一 LLM 输出批次共享，用于「最后一条完成时只触发一次 LLM」）。
- 可借鉴之处：
  - 三条角色消息（tool / developer / developer）的划分——哪些让模型看到、哪些让用户听到，可分别控制。
  - ASYNC_TOOL_INSTRUCTIONS 的「先答用户、再把结果补在同一条回复末尾、已说过不重复」可直接改写成中文进 Lysmor 的 prompt/section。
  - 「取消要真取消，光说取消不算」的补丁工具设计；以及中间结果不重置超时。
- 不能照搬的原因：① pipecat 是 Python 帧流水线（Frame/Processor），Lysmor 是 DSH JS 插件 + 浏览器端，没有 registry/aggregator 这一层；② 它的 developer 消息是它能直接改对话上下文的通道，Lysmor 改 DSH 对话的通道是 agent.steer/followup/inject 或输入框，语义不同；③ 实时语音服务对中间结果支持不一（1447-1452 提到 accepts_intermediate_function_call_results 会丢弃），别假设 DSH 模型层有等价能力。
- 对 Lysmor 的启示：
  - `voice.js` / `index.js` 朗读策略：把工具轮当异步工具处理——工具启动时播 started（或已有文本），中间进度可选播报（默认 silent），结束时若用户在说话则把结果排到用户回答之后（对应 ASYNC_TOOL_INSTRUCTIONS 的顺序规则）。
  - 对话文本注入：后台结果回注时，用与 pipecat 相同的「developer 外包装」告诉模型这是后台结果、别重复、先答用户。
  - 任务取消：用户说「别查了/算了」时，用 agent.cancel() 取消的是后台任务而非整段对话；或在插件层维护运行中任务表（对应 running_function_calls）。

<!-- MORE: 后续项目（openai-agents-python、adk-python、autogen、TEN、cloudflare/agents）待核实后追加 -->

## 4. 对 Lysmor 的共性启示（暂定，待补更多项目后修订）

1. 把「插话」和「任务生命周期」分开：用户说话只应改变「听/说」状态（停播、进 steer），不应自动取消任务。pipecat/LiveKit 的用户打断默认只影响说话与同步工具；异步任务的取消要显式请求（取消工具 / CANCELLABLE + 允许打断）。→ `client.js` 的 barge-in 分支、`agent.cancel()` 调用点。
2. 工具是对话的一部分，不应屏蔽整轮：异步工具协议把「工具进行中」作为模型可见、用户可听（可静音）的消息，而非静音整轮。→ `index.js` 的 `markWorkTurn` 需要重写为「只静音 tool-call/reasoning 帧，不静音中间文本；工具进度走独立 cue 通道」。
3. 后台结果回注要有说话顺序策略：先答用户、后补结果、不重复。→ 新增一段 section/prompt + 回注路径（agent.inject / followup / steer 选择）。
4. 先说话再干活的 filler 是必要兜底：要么由模型生成（实时模型/DSH 中间文本），要么由运行时触发（with_filler 的「空闲达阈值才播」）。→ `index.js` 工具轮入口 + `voice.js` 的 cue 队列。

## 5. 未核实清单

- openai-realtime-agents：/api/responses 路由实现、前端 useRealtime 在用户打断期间对正在执行工具的行为、LICENSE 文件原文（API 返回 MIT，未读文件）。
- livekit/agents：官方文档站是否已把 AsyncToolset / with_filler / AgentTask 写成正式文档（仓库内无 docs 目录）；AgentActivity 中 scheduling_paused、_unheard_results 的完整交互未逐行读；真实 LLM 适配层对 reply_required 的支持差异未读。
- pipecat：FunctionCallResultFrame 在 LLMUserContextAggregator / LLMAssistantContextAggregator 中的具体注入代码未读；realtime 服务对 parse_message 的处理未读；tests 未读。
- 以上均基于 2026-12-17 的 main 分支快照，之后行号可能漂移。

## 6. 与既有调研的重复说明

- 既有 `docs/research/ext-2026-12-17/03-realtime.md` 已覆盖 pipecat-ai/smart-turn、silero-vad、vocode-core、TEN-framework（作为实时语音框架条目）、kyutai delayed-streams、kokoro、rhubarb、lipsync-2d；`docs/research/2026-12-17-realtime-latency.md` 已覆盖 livekit/agents、openai/openai-realtime-agents、pipecat、openai-agents-python、TEN 等（作为低延迟/编排条目）。本文件不重复其端点检测/TTS/延迟测量结论，只取「双线并行 / 异步工具 / 后台结果回注」这条线重新读源码；TEN 若在本文件出现，是本条线的独立核实条目。
