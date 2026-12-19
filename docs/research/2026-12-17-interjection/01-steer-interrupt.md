# 01 · 工作中途插入用户输入 / steer / interrupt & resume
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 调研日期：**2026-12-17**｜调研子代理：r-steer｜主题：agent 正在跑一轮时用户又说话，框架怎么处理（排队 / 顶掉 / 插入下一步 / 取消后可恢复 / 并入当前 turn 而不作废已有工作）
>
> 方法：通过 GitHub API + raw.githubusercontent.com 读取各仓**默认分支**（除 opencode 为 `dev` 外均为 `main`）在 2026-12-17 当日的源码与 schema（行号以当日抓取为准）；只读 README、元数据或二手材料的地方会明确标注。本文档不修改 Lysmor 代码。
>
> 背景约束（来自派单）：Lysmor = DSH 插件 `dsh-plugin/lysmor-companion` + 浏览器语音通话界面；当前 `inputActions.submit()` 写死 queue 模式（agent 在跑时用户的话变成 next-turn 排队）；barge-in 走 `agent.cancel()` 整轮作废；单脑原则（她的话只能由 DSH 会话生成）。DSH 0.3.0-rc.2 宿主提供 `agent.steer(msg)` / `agent.followup(msg)` / `agent.inject(msg)`。

## 0. 总览（按「对 Lysmor 的可迁移度」粗排）

| 项目 | 一句话机制 | 迁移度 | 备注 |
|---|---|---|---|
| [openai/codex](#1-openaicodex) | `StartOrSteer` 统一入口：有活动 turn 就 steer（入队、下个 step 边界作为用户消息并入当前 turn），没有就开新 turn；另有独立 `turn/interrupt` | ★★★★★ | 语义与 DSH 的 steer/followup/cancel 几乎一一对应 |
| [anomalyco/opencode](#2-anomalycoopencode原-sstopencode) | 持久化 inbox：每条待处理输入带 `delivery: steer \| queue`，step 边界按 `plan()` 决定提升哪些；steer 先于排队 prompt；`interrupt` 有 reason 且区分「中断后 continued 继续」 | ★★★★★ | 显式处理了「steer 与 queue 共存」「compaction/move 控制项穿插」「中断清理窗口」 |
| [anthropics/claude-agent-sdk-python](#6-anthropicsclaude-agent-sdk-pythonclaude-code-的-python-sdk) | 没有 mid-turn steer：运行中再发 prompt 由 CLI 排队成后续 turn（`queued_turn_count` 暴露队列深度）；`interrupt()` 是独立控制请求；`rewind_files()` 按 user message 回滚文件 | ★★★☆☆ | 证明「排队」是最省事的默认，而「插话」需要额外机制 |
| [block/goose](#4-blockgoose--aaif-goosegoose) | 一个 session 只能有一个 run，第二次提交返回 `AgentRunExists{run_id}`（不排队不插入）；语音 live 与 agent run 互斥 | ★★☆☆☆ | 反向样本：互斥策略与 Lysmor 目标相反，只借状态建模与 run_id 精确清理 |
| [cline/cline](#5-clinecline) | 两个中断域：`notifyPendingUserMessage()` 只 abort 当前模型请求（工具照常完成），循环 `continue` 重新采样而不抛错；整轮终止是另一个 `abort(reason)` | ★★★★☆ | 与 Lysmor「插话不废工作」最贴合的现成实现，但插件拿不到请求级句柄 |

> OpenHands 在本轮不适用（仓库已重构为多 agent 控制台，见 §3）；aider / autogen 未深入（见 §7-8）。langgraph 仅作交叉引用（见文末重复说明）。

---

## 1. openai/codex

### ① 链接与元数据
- GitHub：https://github.com/openai/codex
- 元数据（GitHub API，2026-12-17）：`full_name=openai/codex`，`license=Apache-2.0`，`default_branch=main`，`pushed_at=2026-12-17T03:03:11Z`，`archived=false`，约 138.8k stars。
- 结构：Rust 实现（`codex-rs/`），核心在 `codex-rs/core/src/session/`，对外 JSON-RPC 在 `codex-rs/app-server-protocol/src/protocol/v2/turn.rs` 与 `codex-rs/app-server/`。

### ② 证据级别
**源码级（已核实）**：2026-12-17 直接读取 `main` 分支以下文件并核对了行号：
- `codex-rs/core/src/session/turn_input.rs`（TurnInput 决策入口、`start_or_steer`）
- `codex-rs/core/src/session/turn.rs`（turn 主循环里 `pending_input` 的消费时机）
- `codex-rs/core/src/session/input_queue.rs`（`TurnInputQueue::get_pending_input/has_pending_input`、`TurnInput` 结构）
- `codex-rs/core/src/state/turn.rs`（`ActiveTurn.pending_input`、`MailboxDeliveryPhase` 的 steer 重开当前 turn 注释）
- `codex-rs/app-server/tests/suite/v2/turn_steer.rs`、`turn_interrupt.rs`（行为测试名与断言）
- `codex-rs/app-server-protocol/schema/typescript/v2/TurnSteerParams.ts`、`QueuedSubmission.ts`、`NonSteerableTurnKind.ts`（由 Rust 类型生成的 TS schema，带注释）

未核实：浏览器/IDE 客户端实现细节、`steer_input` 在 `session/turn_input.rs` 之外的具体定义位置（它作为 `Session` 方法被调用，本次未定位到定义文件）、TUI 的 Esc 键绑定代码。

### ③ 核心机制
**a) 单一决策点：submitted input 是开新 turn 还是 steer 当前 turn。**
`turn_input.rs:2-6` 模块注释：*"This is the one place Core decides whether submitted input starts a turn, steers an active turn, or is rejected. It replies after that decision; it does not wait for user-prompt hooks, updating the in-memory model context, rollout persistence, or sampling."*
请求按模式分发（`turn_input.rs:346-376`）：`TurnInputMode::StartOrSteer`（默认入口）→ `start_or_steer`；另有 `StartIfIdle`、`ContinueIfIdle`（带 `expected_previous_turn_id`）。

**b) 先尝试 steer，失败（无活动 turn）则降级为开新 turn——同一个调用路径。**
`turn_input.rs:553-635`：`start_or_steer` 先调 `session.steer_input(...)`；返回 `Ok((turn_id, root_turn_id))` 即 `TurnInputSubmission::Steered`；若 `Err(NotSubmittedReason::NoActiveTurn)`（第 573 行），则走「开始新 turn」分支（构造 turn_context、`spawn_task`），把这份输入当作新 turn 的初始输入。也就是说**客户端不需要预判 agent 是否在忙**：忙则插入，闲则新开。
`turn_input.rs:269-280` 的 `apply_steered` 注释：*"Applies only persistent settings after steering succeeds. The active turn keeps its existing context; subsequent turns see the update."*——steer 不改当前 turn 的模型上下文/工具集，只把输入并入。

**c) steer 的输入放在活动 turn 的 `pending_input` 队列里，在下一次采样（step 边界）前才写入模型历史。**
`state/turn.rs:139`：`ActiveTurn` 持有 `pending_input: TurnInputQueue`；`state/turn.rs:56-74` 的 `MailboxDeliveryPhase` 注释明确写到 *"If the same task later gets explicit same-turn work again (a steered user prompt or a tool call after an untagged preamble), we reopen `CurrentTurn`"*——即 steer 会重新打开「当前 turn」的投递阶段。
`turn.rs:591-614` 的 turn 主循环：*"Pending input is drained into history before building the next model request."* 并在 `turn.rs:600-602` 留了一条很诚实的注释：*"Note that pending_input would be something like a message the user submitted through the UI while the model was running. Though the UI may support this, the model might not."* 首步不消费（`turn.rs:469` `can_drain_pending_input = input.is_empty()`；采样完成并执行完工具后才置 `true`，`turn.rs:787`）。

**d) 有待处理输入 → 本轮不结束，继续下一 step。**
`turn.rs:807-824`：采样+工具执行结束后查询 `sess.input_queue.has_pending_input(&sess.active_turn)`，然后 `needs_follow_up = model_needs_follow_up || has_pending_input || resume_prompt`——用户插话本身驱动下一 step 继续。`input_queue.rs:608-644` `get_pending_input` 原子地 `std::mem::take(&mut turn_state.pending_input)`；`input_queue.rs:650-671` `has_pending_input`。
`input_queue.rs:25` 注释：*"Host capture metadata belonging to one input, including steers within another turn."*——steer 携带自己的 metadata（来源、dictation 等）。

**e) 客户端协议：steer 必须带 `expectedTurnId` 前置条件；有些 turn 不可 steer。**
`TurnSteerParams.ts`（生成自 Rust）：`{threadId, clientUserMessageId?, input: UserInput[], expectedTurnId}`，注释：*"Required active turn id precondition. The request fails when it does not match the currently active turn."* 测试 `turn_steer.rs:45-105`：turn 不存在 → JSON-RPC `-32600`，analytics `rejection_reason: "no_active_turn"`。
`NonSteerableTurnKind.ts`：`"review" | "compact"`——review 和 compact 这类 turn 不接受 steer。
`QueuedSubmission.ts`：`{id, input, clientUserMessageId, responsesapiClientMetadata}`，注释 *"Metadata retained with this input, including across reconnect and restoration."*——排队/插入的输入跨重连持久化。

**f) interrupt 是另一条独立 RPC，语义是「中止正在跑的 turn」。**
`turn_interrupt.rs` 测试：`turn_interrupt_aborts_running_turn`（46 行）、`turn_interrupt_rejects_completed_turn`（181 行）、`turn_interrupt_resolves_pending_command_approval_request`（249 行，中断会解除挂起的命令审批）、`turn_interrupt_closes_late_command_approval_from_completed_turn`（409 行）。

### ④ 可借鉴之处
1. **一个入口两种结局**：`steer` 尝试失败自动降级为「新 turn」，调用方无需判断忙闲——避免了「用户说话时刚好轮末」这种竞态。
2. **step 边界消费**：steer 不是抢占式打断当前工具调用，而是在下一个模型请求前把用户消息写进历史，原工作继续。
3. **`has_pending_input` 直接驱动 turn 续跑**：插话不会丢，也不会要求用户再说一次。
4. **`expectedTurnId` 乐观锁**：客户端带着它以为的 turn id 来，turn 已经换了就明确失败，绝不落到错误的 turn 上。
5. **`NonSteerableTurnKind`**：明确列出不可插入的 turn 类型（review/compact），而不是静默丢消息。
6. **输入持久化（QueuedSubmission 跨重连）**：语音/WebSocket 场景的断线重连后，用户说过的话仍在。

### ⑤ 不能照搬的原因
- 代码是 Rust + JSON-RPC app-server 架构；Lysmor 是 Node 写的 DSH 插件 + 浏览器端，只能借语义不能借实现。
- codex 的「steered input 作为普通 user message 进历史」意味着**模型会看到用户插话发生在工具调用之间**；DSH 的 `agent.steer(msg)` 的注入形态（是否作为 user message、是否进转录、是否触发新 step）需以 DSH 0.3.0 源码为准，本文未核实。
- `NonSteerableTurnKind` 是 codex 自身对 review/compact 的产品定义，DSH 未必有等价物。
- 许可 Apache-2.0 无碍，但实现语言/事件模型差异让直接复用不可能。

### ⑥ 对 Lysmor 的启示
- **index.js / bridge.js**：语音通话转写出来的文本，不要固定走 `followup`。在 agent 运行中时优先尝试 `agent.steer(text)`；若宿主抛「当前无活动 turn / 不可 steer」这类等价错误，再 fallback 到 `followup` 或新 turn。封装一个 `deliverUserTurn(text, {expectedTurnId})`，内部处理 Busy→Steer、Idle→Start 的降级（对应 codex `start_or_steer`）。
- **取消逻辑**：barge-in 时若用户只是「说了一句新要求」，走 steer，不要 `agent.cancel()`；只有用户明确喊停/纠错（或当前 turn 属于不可 steer 类型）才 `cancel()`。这与 codex 把 interrupt 做成独立 RPC 一致：打断是显式意图，不是插话的副作用。
- **竞态**：语音断句到文本落地有几百毫秒延迟；轮末刚好结束的时刻，`steer` 会因 no active turn 失败——必须有「失败→降级为 followup/新 turn」的路径，否则用户的话会被吞。
- **step 边界即延迟**：用户插话到被模型处理，要等当前 step 的采样+工具执行完。对通话来说，可先给**本地即时应答**（不调 LLM 的填充语/提示音，或一句模板「嗯，我记下了」——注意单脑原则：不能自己调 LLM 对话，但可播固定「收到」音效/提示），并在 UI 上显示「已插入当前工作」。
- **禁止在 compaction/review 等环节 steer**：Lysmor 需在自己的状态机上暴露「她正在压缩上下文」，此时插话排队而非 steer（对应 `NonSteerableTurnKind`）。

---

## 2. anomalyco/opencode（原 sst/opencode）

### ① 链接与元数据
- GitHub：https://github.com/sst/opencode → GitHub API 重定向为 **https://github.com/anomalyco/opencode**（`full_name=anomalyco/opencode`）。
- 元数据（GitHub API，2026-12-17）：`license=MIT`，`default_branch=dev`，`pushed_at=2026-12-17T03:12:25Z`，约 233.6k stars。
- 注意：默认分支是 `dev`，且仓库在 2026 年已迁移到 `packages/core`（Effect-TS）新架构；旧版 `packages/opencode/src/session/` 路径已不存在（contents API 404 已核实）。本文引用均基于 `dev` 分支新架构。

### ② 证据级别
**源码级（已核实）**：2026-12-17 读取 `dev` 分支：
- `packages/core/src/session/inbox.ts`（`Promotable`/`Reach` 注释、`plan()`、`promote`、`steer()`/`queue()`、`boundary`）
- `packages/core/src/session/prompt.ts`（`Input.delivery` 默认 `"steer"`）
- `packages/core/src/session/run-coordinator.ts`（`Coordinator` 接口注释、`wake` 合并、`interrupt` 清理窗口）
- 目录结构通过 GitHub contents API 核实（`packages/core/src/session/` 下存在 `inbox.ts`、`prompt.ts`、`run-coordinator.ts`、`compaction.ts`、`revert.ts` 等）。

未核实：`packages/schema` 里 `Delivery` 的完整枚举与 `session-inbox` schema；服务端 HTTP/RPC 层如何暴露「steer 一条已排队消息」；TUI 的 abort 键位；`revert.ts`（撤销/回滚）细节未读。

### ③ 核心机制
**a) 持久化 inbox：待处理输入是一条条带 `delivery` 的记录。**
`inbox.ts:66-78` 的类型注释直接给出了两档语义：
- `Promotable = "input" | "steer"`：*"Which pending input `promote` may consume: 'steer' promotes steers only (a step boundary mid-work), while 'input' also allows one queued input when no steers are waiting (the idle boundary, where the Session picks up fresh work)."*
- `Reach = Promotable | "control"`：*"How far past steers a boundary may reach into the queue: 'steer' takes steers only, 'control' also takes a control at the queue head while queued prompts stay parked, and 'input' also takes a queued prompt there."*

**b) 新用户输入默认就是 steer；同一 id 可在 steer/queue 之间切换。**
`prompt.ts:31` 定义 `delivery?: SessionInbox.Delivery`；`prompt.ts:51` `delivery: request.input.delivery ?? "steer"`——**不指定时默认 steer**。
`inbox.ts:275-295`：`steer(input)` 与 `queue(input)` 都只是发一条 `InboxDeliveryChanged` 事件改 `delivery` 字段（`inbox.ts:413-434` 的表更新逻辑里 `delivery === "steer" ? "queue" : "steer"`）。这意味着「用户先说了一句话被排队，后来点一下改成 steer」「先 steer 后改回排队」都是同一记录的属性翻转。

**c) step 边界由一个纯函数 `plan(pending, reach)` 决定消费哪些。**
`inbox.ts:545-564`：
- 先取 `steers`（`delivery === "steer"` 的项）按准入顺序；
- `prompts = takeWhile(steers, isPrompt)`，`control = steers.find(isControl)`；
- 若 control 存在且（steer 里没有 prompt 或 control 是 `compaction`）→ 先处理该 control（注释：*"A move changes the context's Location: never pull compaction across it. Within that boundary, compact before promoting even earlier steers so their text stays verbatim after the checkpoint, not inside its summary."*）；
- 否则若有 steers 中的 prompt → `Promote` 这些 prompt；
- 否则看队头 queued：是 prompt 则只有 `reach==="input"` 才提升（否则 `Parked`，排队继续等）；是 control 则 `reach==="steer"` 时 `Parked`，否则返回该 control。
`inbox.ts:297-305` `promote` 注释：*"Promotes pending input into visible messages and returns the promoted count, or undefined when the runner must first handle a pending control. Steered compaction takes priority over pending prompts, without crossing a move. Only the 'input' scope may fall through to one queued input."*
类型 `Boundary = Control | Promote(items) | Parked | Empty`（`inbox.ts:535-543`）。

**d) 执行器（coordinator）：一个 key 一次只有一个执行 fiber，wake 会合并、中断会区分「中断意图」与「清理期间新来的输入」。**
`run-coordinator.ts:37-44`：*"One execution is a busy period for one key: one fiber that drains from the first wake until the key would stay idle. `pendingWake` is the doorbell... The doorbell closes the gap between a drain's last eligibility check and the idle transition."*
`run-coordinator.ts:148-157` `wake`：*"Coalesced wakes keep the widest scope: 'input' subsumes 'steer'."* 合并时 scope 取更宽的 `input`。
`run-coordinator.ts:159-178` `interrupt`：置 `stopping`；*"Wakes recorded so far belong to the interrupted intent; the interrupt claims them. Wakes arriving during cleanup are new admissions and restart normally at settle."*——**中断前录的 wake 归旧意图，清理期间新到的 wake 算新准入、settle 后正常重启**；且 *"callers like the interrupt endpoint must acknowledge immediately even when finalizers are slow"*（`fork(Fiber.interrupt(owner))` 后立即返回 true）。
`run-coordinator.ts:17-21` `run`：*"`continued` starts it inside an interrupted turn instead of at fresh work."*——中断后可以「续」原 turn 而不是从零开新活；测试名 `input_queue_distinguishes_new_agent_input_from_pending_steering`（`input_queue.rs:841` 是 codex 的，不要混）——此处为 opencode 的 coordinator 语义。

**e) 「move」是上下文位置变更控制项，compaction 不得跨过它**（`inbox.ts:555-558` 注释）。即队列里除了 prompt 还有会自动改变上下文的控制项，边界规划必须先处理它们。

### ④ 可借鉴之处
1. **delivery 是一等字段且可翻转**：同一条消息可先 `queue` 后改 `steer`（或反之），不需要撤回重发。对语音场景：转写先「暂存为 queue」，若 200ms 内检测到 agent 正在跑且用户语气是插入，再翻成 steer——不需要重写消息。
2. **默认 steer**：`prompt.ts:51` 默认 `delivery ?? "steer"`，即产品默认就是「插话进当前 work」。
3. **`plan()` 的优先级**：steer 永远先于 queued prompt 被消费；queued prompt 只在空闲边界（`reach==="input"`）才被提升。这保证了「用户之前在排队的话」不会抢掉「现在正在说的插话」。
4. **控制项（compaction/move）穿插时先处理控制项再提升 steer**，且 steer 文本要在压缩检查点之后 verbatim 保留（不进摘要）——防止用户刚说的话被 compaction 吞进摘要里。
5. **中断的清理窗口语义**：中断前到达的 wake 归被中断的意图（丢弃），清理期间新到的输入重新准入——这解决了「cancel 刚发出，用户又插话」的竞态。
6. **`continued` 续跑**：中断后能选择「接着被中断的 turn 继续」而不是开新 turn，正是「用户对话非必要不打断工作」在被打断后的兜底。

### ⑤ 不能照搬的原因
- opencode 是 TypeScript + Effect-TS + Drizzle/SQLite 的单体，`inbox` 的 `serialized(sessionID)` 锁、`SessionInboxTable`、bus 事件都需要数据库与 Effect 运行时；Lysmor 侧只能借状态机模型。
- 它把「用户输入」与「agent 间通信/compaction/move」统一成同一条 inbox 上的 item 类型；DSH 的 `steer/followup/inject` 是宿主 API，插件无法直接操作宿主的 turn 内部队列，只能在 DSH API 之上做一层更薄的分发。
- `plan()` 的 `reach` 由 runner 在每个边界传入，具体调用点（runner 循环）本次未读，细节未核实。
- MIT 许可无碍。

### ⑥ 对 Lysmor 的启示
- **index.js**：维护一个插件级 `pendingUtterances`（id, text, delivery: 'steer'|'queue', createdAt），不要把「怎么投递」写死在 `inputActions.submit()`。默认 `steer`；如果宿主报错（无活动 turn/不可 steer）则落为 `followup` 队列。
- **bridge.js**：发送后若宿主返回的 turn id 与预期不符（turn 已换），明确丢弃该次 steer 并走新 turn，不要盲目重试（对应 codex `expectedTurnId`）。
- **client.js / voice.js**：当前朗读层「出现 tool-call 就整轮静音、轮末只念最后一条 assistant」的规则，在 steer 场景下需要检查：**用户插话后模型可能在同一 turn 里继续输出新的 assistant 文本**，轮末「最后一条」可能仍是工具调用后的收尾句——建议把「最后一条 assistant 消息」的判定改为「最后一条非工具、带最终文本的 assistant 消息」，并确认 steer 触发的续 step 不会让轮末朗读错位。
- **cancel 的替代**：barge-in 只有在用户明确要打断（「停」「等一下」「不对」）时才 `agent.cancel()`；若只是补充信息，走 steer。cancel 之后若宿主支持，用「续原 turn」的思路让用户的下一条话作为新 turn 的输入并带上被中断工作的上下文摘要（opencode `continued` 的启发）。
- **清理窗口**：`cancel()` 是异步的（agent 还在收尾），此时用户新说的话必须**在 cancel 完成后再投递**，否则可能投进一个正在死的 turn。可在 index.js 记录 `cancelling` 状态，把新输入暂存，等 turn 结束事件后再按 steer/followup 投递。

---

## 3. All-Hands-AI/OpenHands（→ OpenHands/OpenHands）：本轮**未收录机制**，只记录「不适用」的事实

### ① 链接与元数据
- GitHub：https://github.com/All-Hands-AI/OpenHands → GitHub API 返回 `full_name=OpenHands/OpenHands`（`license=MIT`，`default_branch=main`，`pushed_at=2026-12-17T02:09:08Z`，约 95.7k stars）。

### ② 证据级别
**只读 README + 目录结构（已核实「它是什么」，未核实任何 pause/resume 实现）**：
- 读取 `README.md`（16,762 字节，2026-12-17，`main`）。
- 目录结构通过 GitHub contents API 核实：根目录是 TypeScript/Electron 应用（`src/`、`electron/`、`vite.config.ts`、`react-router.config.ts`、`playwright.config.ts`、`package.json`），**没有 `openhands/` Python 包**。
- 尝试 raw 抓取 `openhands/controller/agent_controller.py`、`openhands/server/session/session.py` 均失败（文件不存在于 `main`）。

### ③ 核心机制（README 自述）
README 首屏：**"Agent Canvas — The self-hosted developer control center for coding agents and automations"**，并写明 *"Run OpenHands, Claude Code, Codex, Gemini, Pi, OpenCode, or any ACP-compatible agent across local, remote, and cloud backends."*
即：这个仓库已从「Python agent 本体」重构为「多 agent 的控制台/前端」，agent 通过 **ACP 协议**跑在本地/Docker/VM/云后端。

### ④ 结论：为什么本轮不收录它的机制
- 派单要求核实的是「pause/resume、interrupt、事件流」这些 agent 本体行为；这些代码在 2026-12-17 的 `main` 上**不在本仓库**。
- 若把老版本（Python `openhands/controller`）的行为写进来，会是**基于印象的二手描述**，违反「不得编造」的要求，因此不写。
- 如需覆盖，正确做法是另找承载 agent 本体的仓库/版本（本轮未定位，标注未核实）。

### ⑤ 对 Lysmor 的启示（架构形态层面，非源码机制）
- 它把「控制台」与「agent 后端」用协议（ACP）解耦：控制台只做会话管理、多路复用、事件展示。这与 Lysmor 的**单脑原则**同构——插件只做编排与呈现，对话只由 DSH 会话生成；不要为了「插话」在插件里再造一个 LLM 调用。
- 反面教训：一旦 agent 变成外部进程，**运行中插话就必须经过协议**（发消息 vs 取消重开），这正是本次调研要回答的问题；控制台无法直接改后端 turn 的内部状态。

## 4. block/goose（→ aaif-goose/goose）

### ① 链接与元数据
- GitHub：https://github.com/block/goose → GitHub API 返回 `full_name=aaif-goose/goose`（`license=Apache-2.0`，`default_branch=main`，`pushed_at=2026-12-16T22:54:57Z`，约 57.8k stars）。
- Rust 实现（`crates/goose/`），agent 层在 `crates/goose/src/agents/`。

### ② 证据级别
**源码级（部分核实）**：2026-12-17 读取 `main`：
- `crates/goose/src/agents/active_run.rs`（全文件 200+ 行，`ActiveRunRegistry`、`StartRunError`、`start_prompt_run` / `start_live` / `finish_live` / `cancel_agent_run` / `remove_agent_run`）
- `crates/goose/src/agents/mod.rs`（模块清单，确认 `active_run`、`state_machine`、`moim` 等模块存在）

**未核实**：① 上层（goose-server / 客户端）在收到 `StartRunError::AgentRunExists` 后是报错、排队还是丢弃——本次未能读到调用方；② `crates/goose/src/agents/agent.rs` 与 `execute.rs` 抓取超时（文件过大，20s 超时），未读；③ `moim` 模块（疑似 voice/interaction 相关）未读；④ GitHub contents API 在本次调研中途触发限流，未能遍历目录。

### ③ 核心机制
**a) 一个 session 同时只允许一个 agent run；再次提交直接返回错误，而不是排队或插入。**
`active_run.rs:38-69` `start_prompt_run`：若 `state.agent_run` 已存在 → `Err(StartRunError::AgentRunExists { run_id })`（第 49-53 行）；若 `live_active` → `Err(StartRunError::LiveVoiceInteractionExists)`（第 54-56 行）。
`StartRunError` 三个变体（`active_run.rs:19-23`）：`AgentRunExists{run_id}`、`LiveVoiceInteractionExists`、`LiveVoiceInteractionMissing`。

**b) 语音/实时交互（live）与 agent run 在同一个 session 上互斥。**
`active_run.rs:143-159` `start_live`：`if runs.contains_key(session_id) { return false; }`——只要该 session 有 run（agent 或 live），就不能再开 live；`active_run.rs:71-94` `start_live_delegation`：live 期间要委派给 agent 时，若无 live 状态返回 `LiveVoiceInteractionMissing`，若已有 agent run 返回 `AgentRunExists`。

**c) 取消是指向 run 的 cancellation token；run 结束后按 run_id 精确移除。**
`active_run.rs:114-118` `cancel_agent_run` → `cancel_token.cancel()`；`active_run.rs:120-141` `remove_agent_run(session_id, run_id)` 仅在 run_id 匹配时移除（防止旧 run 的收尾把新 run 删掉）。

### ④ 可借鉴之处
1. **`run_id` 精确匹配的移除/取消**：`remove_agent_run` 校验 run_id，避免「旧 turn 的清理删掉新 turn」这类竞态——Lysmor 在 cancel + 立即 re-submit 时必须防这个。
2. **把「语音交互中」当成一等状态**（`live_active`），与 agent run 并列记录，而不是隐含在 UI 里。
3. **`StartRunError::AgentRunExists { run_id }` 把在跑的 run id 返回给调用方**：调用方可以据此决定「排队 / steer / 报错」，而不是拿到一个笼统的 busy。

### ⑤ 不能照搬的原因
- goose 的选择是**互斥**：有 run 就不许新 prompt（至少 registry 层如此），与 Lysmor 想要的「插话进当前工作」相反；只能借它的状态建模，不能借它的策略。
- 上层是否排队未核实，因此不能断言 goose 的用户体验就是「报错」。
- Rust + session 级 registry；DSH 插件侧只能用 JS 维护等价状态。
- Apache-2.0 许可无碍。

### ⑥ 对 Lysmor 的启示
- **index.js**：维护 `{ runId, status: 'idle'|'running'|'cancelling', live: boolean }`，并在 cancel 后**带 runId 校验**再清理状态（对应 `remove_agent_run`）；barge-in 触发的 cancel 完成后，只有当 runId 仍是当初那个才允许把「已取消」写回 UI，否则说明已有新 turn 开始。
- **设计层**：goose 把「语音 live」与「agent run」互斥，是一种值得显式拒绝的方案——Lysmor 恰恰要打破它（通话中她要能干活）。把这个差异写进 ADR：**我们的 live 与 run 必须并存**，因此不能用「一个 session 一个 run」的全局锁，只能用「一个 run 一个 steer 队列」。
- **错误语义**：宿主若返回 busy，插件应拿到 run id（或等价标识），据此把用户输入定向到该 run 的 steer，而不是笼统地排队到下一轮。

## 5. cline/cline

### ① 链接与元数据
- GitHub：https://github.com/cline/cline（`license=Apache-2.0`，`default_branch=main`，`pushed_at=2026-12-16T20:55:43Z`，约 72.2k stars）。
- 结构（2026-12-17 已重构）：根目录为 `apps/` + `sdk/packages/{core,agents,sdk,shared,llms,ui}`；agent 运行时在 `sdk/packages/agents/src/agent-runtime.ts`。

### ② 证据级别
**源码级（核心已核实）**：2026-12-17 读取 `main`：
- `sdk/packages/agents/src/agent-runtime.ts`（98,846 字节，逐行核对了下列行号）
- 目录结构通过 GitHub contents API 核实（`sdk/packages/core/src/session/services/`、`sdk/packages/core/src/cline-core/` 等）

**未核实**：谁调用 `notifyPendingUserMessage()`（应在 `sdk/packages/core` 或 `apps/` 的会话层，本次未定位到调用点）；UI 层如何把「运行中用户输入」排进消息列表；`sdk/packages/core/src/session/user-run-messages.ts` 只读了前 140 行（是显示/run-span 逻辑，不是队列）。

### ③ 核心机制：**两个中断域——「砍整轮」与「只砍当前模型请求」**
**a) 两个 AbortController 各管一层。**
`agent-runtime.ts:613-614`：`private abortController?: AbortController;` 与 `private modelSteerController?: AbortController;`。

**b) `notifyPendingUserMessage()` = 只中断当前模型请求，正在跑的工具照常完成。**
`agent-runtime.ts:645-648`：
```ts
/** Interrupt only the current model request; running tools finish normally. */
notifyPendingUserMessage(): void {
	this.modelSteerController?.abort();
}
```
这是本次调研中**最贴近 Lysmor 需求的一条现成实现**：用户插话时不动整轮、不动已在执行的工具，只把「当前这次模型请求」掐掉，让循环带着新输入重新采样。

**c) steer 控制器只活在「单次模型请求」的作用域内。**
`agent-runtime.ts:1639-1646` `generateAssistantMessage()`：每次请求新建 `AbortController` 赋给 `modelSteerController`，`finally` 里清空；`1658-1667` `issuePreparedRequest()` 同构（重试也各自有独立 steer 域）。因此「插话」只能打断正在进行的那次请求，不会误伤后续请求。

**d) 被 steer 打断后：记录已生成的部分，然后 `continue` 进入下一轮采样，而不是抛错结束。**
`agent-runtime.ts:921-929`：
```ts
if (interrupted) {
	await this.emit({ type: "turn-finished", snapshot: this.snapshot(), ... });
	continue;
}
```
注意它**跳过了本次响应里的 tool calls**（`toolCalls` 的解析与执行在 921 之后才发生），也就是「模型刚说到一半被打断，这半句里带的工具调用不执行」——避免执行一个被截断/半成品的工具调用。

**e) 真正的「终止整个 run」是另一个方法，且带原因与生命周期事件。**
`agent-runtime.ts:650-666` `abort(reason?)`：写 `state.lastError`、发 `TASK_CANCELLED_EVENT`、`abortController.abort(abortError)`；`346-360` 定义 `AgentRuntimeAbortError`（默认消息 "Run aborted"）。
`641-643` `continue(input?)` 与 `run(input)` 都走 `execute(input)`——即「续跑」与「新跑」共用同一条执行路径。

### ④ 可借鉴之处
1. **把「插话」与「取消」做成两个不同粒度的中断域**（模型请求 vs 整个 run）。Lysmor 现在只有 `agent.cancel()` 这一档，等于用砍整轮来实现插话。
2. **被 steer 打断的那半句仍然落库为 assistant 消息**（`recordAssistantMessage` 在 919 行、`interrupted` 判断在 921 行），历史不会丢；但**不执行其工具调用**。
3. **打断后 `continue` 而不是 `return`**：同一个 run 继续跑，用户感知是「她听到了，继续干活」，而不是「任务失败」。
4. **每次模型请求独立 steer 域**，避免「插话」的取消信号延迟到下一次请求才生效（或误伤下一次请求）。

### ⑤ 不能照搬的原因
- cline 自己实现 agent loop（`execute()` 里的 while + 采样 + 工具执行），所以能在「请求」这一层插取消；**DSH 插件没有这一层控制权**——`agent.steer()` 由宿主在 step 边界消费，插件拿不到「中断当前模型请求」的句柄。
- TypeScript SDK（`@cline/agents`）+ VS Code/CLI 宿主；Lysmor 是 DSH 插件 + 浏览器端。
- `notifyPendingUserMessage()` 的调用方未核实，无法确认它的完整触发条件（是否也用于「用户输入排队」的场合）。
- Apache-2.0 许可无碍。

### ⑥ 对 Lysmor 的启示
- **设计层（最重要）**：Lysmor 应把「插话」定义为 **turn 级 steer**（交给 `agent.steer()`），把「打断」定义为 **run 级 cancel**（`agent.cancel()`）。cline 证明这两件事必须分开，否则插话就要付出「工作作废」的代价。
- **index.js**：`barge-in` 分支不要无条件 `cancel()`；先判断用户这句话的意图（插话/纠正/叫停）。可维护 `cancelDomain: 'none'|'turn'|'run'` 的语义，避免混用。
- **client.js 朗读层**：cline 的 `interrupted` 告诉我们「被打断的半句仍是正式消息」。朗读层要能识别「这一条 assistant 消息是被截断的」——否则会把半句话当完整句子念出来。建议在流事件里标记「本段因插话提前结束」，朗读时**只念完整句/到断点为止**，并避免把 tool-call 前的半句当作轮末总结。
- **反馈**：DSH 的 steer 在 step 边界才生效，若当前正在跑一个长工具（例如跑测试 30s），用户插话后要等工具结束。UI/语音上必须给「已收到，正在等这一步结束」的即时反馈，否则用户会以为她没听见（这是 cline 的「请求级中断」也解决不了的，因为工具不能被打断）。

## 6. anthropics/claude-agent-sdk-python（Claude Code 的 Python SDK）

### ① 链接与元数据
- GitHub：https://github.com/anthropics/claude-agent-sdk-python（`license=MIT`，`default_branch=main`，`pushed_at=2026-12-16T23:59:21Z`，约 8.8k stars）
- 配套宿主：Claude Code CLI（https://github.com/anthropics/claude-code ，该仓只托管 issue/文档，`license` 字段为空、代码不公开；`pushed_at=2026-12-17T00:54:41Z`）。SDK 通过子进程 + NDJSON 流与 CLI 通信。

### ② 证据级别
**源码级（SDK 层，已核实）**：2026-12-17 读取 `main` 分支：
- `src/claude_agent_sdk/client.py`：`query()`（290-326）、`interrupt()`（328-332）、`receive_response()`（612-659）、`_receive_until_idle()`（669-692+）、`rewind_files()`（410-439）、`materialize_resume_session` 调用（130-139）
- `src/claude_agent_sdk/_internal/query.py`：`queued_turn_count()`（147-153）、`interrupt()` 控制请求（1019-1022）

**未核实**：CLI 内部实现（闭源）——「运行中收到 user message 是排成下一个 turn 还是插入当前 turn」的判定在 CLI 里；SDK 注释只能间接证明「CLI 侧维护排队 turn 计数」。

### ③ 核心机制
**a) 没有 mid-turn steer 的公开 API；运行中再发 prompt 会被 CLI 排队成后续 turn。**
`client.py:290-326` `query()` 只是把 `{type:"user", message:{role:"user", content:...}}` 写进传输流（`await self._transport.write(json.dumps(message) + "\n")`），不做忙闲判断。
`query.py:147-153` `queued_turn_count(message)` 注释：*"How many of the app's prompts were still queued in the CLI when this `result` was produced. Above 0 means at least one more turn, with its own result, will follow."*——**即「排队等下一轮」的直接证据**：当前 result 出来时 CLI 还压着若干条用户 prompt，之后每条各产生自己的 result/turn。

**b) `interrupt()` 是独立控制请求，只在 streaming 模式可用。**
`client.py:328-332`：`interrupt()` → `self._query.interrupt()`；`query.py:1019-1022`：置 `self.interrupted = True` 并发送 `{"subtype": "interrupt"}` 控制请求。
`client.py:328` 注释：*"Send interrupt signal (only works with streaming mode)."*
中断后的读结束条件见 `client.py:669-692`（`_receive_until_idle` 文档）：*"after `interrupt()`, at an `idle` with no prompt outstanding, even if this call has read no result"*——中断后要等 CLI 回到 idle 且无未答 prompt。

**c) 多 prompt 并存时的「读边界」：哪些结果属于本次调用。**
`client.py:672-686` 列出的结束条件包括：「一个 result 回答了本次 prompt 而另有一条未答/排队 prompt（那条算下一次调用）」「5 秒内 idle 且本次 prompt 尚未起 turn（其答案归下一次读）」「收到后续 prompt 之后」等——SDK 层为每次 `receive_response()` 划边界。

**d) 取消后恢复：`rewind_files(user_message_id)` 回滚工作区文件；`resume/continue + session_store` 恢复会话。**
`client.py:410-439` `rewind_files()` 按 user message 的 UUID 回滚文件改动；`client.py:130-139` 用 `materialize_resume_session` 把会话从 store 恢复到一个临时 `CLAUDE_CONFIG_DIR` 再 resume。

### ④ 可借鉴之处
1. **把「排队 turn 数」暴露给客户端（`queued_turn_count`）**：调用方知道「还有几条用户话没处理」，UI 可显示「已排队 N 条」，并据此决定是否该打断。
2. **interrupt 走控制通道、与普通消息分离**，且明确限制「仅流式模式」。
3. **文件级 rewind + 会话级 resume**：取消/回滚后不必从零开始，可回到某个用户消息对应的工作区快照。
4. **读边界划分**：多条排队 turn 时，每次读取只取属于本次 prompt 的结果——防止 UI/朗读把「上一轮结果」和「下一轮」拼错。

### ⑤ 不能照搬的原因
- 关键行为在闭源 CLI 内；Python SDK 只是传输层，公开 API 里没有 steer。
- Python 子进程 + NDJSON 模型；DSH 是进程内 agent 服务，`agent.steer/followup/inject` 已是一等 API。
- MIT 许可无碍。

### ⑥ 对 Lysmor 的启示
- **index.js**：DSH 的 `followup` 就是「排队成下一 turn」的同类物。Lysmor 的增量不是再造队列，而是**在队列之上提供 steer 选项**：当某条用户话已被 `followup` 排队、而用户又说了更紧急的话时，用 `agent.steer()` 顶到当前 turn（DSH 是否允许 steer 一条已排队的 followup，本文未核实，需查宿主源码）。
- **client.js 朗读层**：多 turn 排队时，轮末朗读只能念「属于这一轮的最后一条 assistant 文本」；排队 turn 的结果要按序逐个念，不能合并。建议给每条用户话配 id，并跟踪它对应 turn 的完成事件（对应 `queued_turn_count` 的思路）。
- **取消恢复**：若 DSH 的 cancel 后没有文件级 rewind，就让用户的下一句话显式带上「刚才做到哪一步」（引用会话里已有的工具结果/文件状态），而不是让用户重新描述整个任务。

## 7–8. Aider-AI/aider 与 microsoft/autogen：本轮未深入（宁缺毋滥）

两项均已在 2026-12-17 通过 GitHub API 核实仓库存在与元数据，但**未读源码、不写机制描述**，原因如下：

| 项目 | 核实到的元数据 | 本轮不写机制的原因 |
|---|---|---|
| https://github.com/Aider-AI/aider | `license=Apache-2.0`，`default_branch=main`，`pushed_at=2026-05-22T14:02:20Z`，约 50.5k stars，`archived=false` | aider 是 turn-based 的终端 pair-programming REPL（每轮等用户输入再发一次请求）；本轮没有逐行核实它是否存在「运行中插话 / 中断后恢复」的机制，故不凭印象写。 |
| https://github.com/microsoft/autogen | `license=CC-BY-4.0`，`default_branch=main`，`pushed_at=2026-11-12T10:19:36Z`，约 62.0k stars，**`archived=true`**（已归档，2026-11-12 后无推送） | 已归档；其人类输入模型（`UserProxyAgent` / `HandoffTermination` 这类「阻塞等待人类回合」）与「agent 运行中插话」不同轴；本轮未读源码，不写具体机制。 |

> 说明：候选清单允许增删；本文优先把「真正实现了运行中插话」的 codex / opencode / cline 写透，另用 claude-agent-sdk 与 goose 作正反对照，OpenHands 记录「不适用」的事实。

---

## 9. 汇总：对 Lysmor 的具体设计结论（可执行版）

把上面五个项目的证据压成一套可落地的规则：

### 9.1 投递：三级降级链，而不是二选一
```
用户说完一句 → 若当前有活动 turn：agent.steer(text)        // 插进当前工作，work 继续
              → steer 失败（无活动 turn / 不可 steer）：agent.followup(text)   // 排队下一轮
              → 连 followup 也不可用：新 turn（正常 submit）
```
- 依据：codex `start_or_steer` 的「先 steer，`NotSubmittedReason::NoActiveTurn` 则开新 turn」（`turn_input.rs:553-635`）；opencode 默认 `delivery: "steer"`（`prompt.ts:51`）。
- 关键：**调用方不预判忙闲**，由宿主返回的结果决定降级；这样「轮末恰好结束」的竞态不会吞掉用户的话。

### 9.2 何时 cancel：只有显式叫停才 cancel
| 用户说的话 | 应做什么 | 依据 |
|---|---|---|
| 补充信息 / 改需求 / 新约束（「顺便把日志也改了」） | `steer` | codex/cline：steer 不废已有工作 |
| 明确否定 / 叫停（「停」「不对」「先别改」） | `cancel` + 可选重述 | codex 把 interrupt 做成独立 RPC；cline `abort(reason)` 与 steer 分属两个域 |
| 打断她正在朗读（barge-in） | **先停朗读，再判断语义**；不要因为「被打断」就 cancel | 朗读中断 ≠ 工作作废 |

### 9.3 必须处理的三个竞态
1. **轮末窗口**：ASR 文本落地时 turn 已结束 → steer 报 no active turn → 降级 followup（codex 路径）。
2. **cancel 收尾窗口**：`cancel()` 后 agent 还在收尾，此时新输入不能直接投 → index.js 记 `cancelling`，暂存到 turn 结束事件后按 steer/followup 投（opencode `run-coordinator.ts:159-178`：清理期间到达的 wake 重新准入）。
3. **旧 run 的清理不覆盖新 run**：状态清理必须校验 runId/turnId（goose `remove_agent_run` 的 run_id 匹配、codex `expectedTurnId`）。

### 9.4 延迟是结构性的，必须用「即时反馈」补
- steer 在 **step 边界**才被消费（codex `turn.rs:591-614` 把 pending input 写进下一次模型请求前）；若当前正在跑一个 30 秒的工具，用户插话要等它结束。
- cline 的请求级中断（`agent-runtime.ts:645-648`）能砍「模型流」，但**工具执行不打断**（注释明确 "running tools finish normally"），所以即使有更细的中断域也省不掉这段等待。
- 因此 Lysmor 必须有**不经过 LLM 的即时反馈**：提示音/呼吸灯/一句固定模板（「嗯，我记下了」这类预置语音，不是生成），并在 UI 上显示「已插入当前工作 / 已排队」。这不违反单脑原则——它不生成对话内容，只是状态提示。

### 9.5 朗读层必须区分三类 assistant 输出
| 类型 | 是否朗读 | 依据 |
|---|---|---|
| 工具调用（tool-call） | 否 | 现有实现已静音；cline 的 steer 语义也让工具调用不该被念 |
| reasoning / thinking | 否 | DSH 转录显示但语音不读（现状正确） |
| 被 steer 截断的半句 | **谨慎**：只念到完整句边界，且不要当作轮末总结 | cline `interrupted` 分支把半句仍记为正式 assistant 消息（`agent-runtime.ts:918-929`） |
| 轮末最终文本 | 是 | 现状 |

### 9.6 需要向 DSH 0.3.0-rc.2 宿主核实的四件事（决定实现形态）
1. `agent.steer(msg)` 是否会把 msg 作为 user 消息写进转录（决定通话 UI 是否需要隐藏它）。
2. steer 是否可在「已有 followup 排队」时把那条顶掉，或只能新插一条。
3. `agent.cancel()` 是同步返回还是异步收尾；收尾期间再 steer 会怎样。
4. 长工具执行期间 steer 的生效点（是否真的是下一个 step 边界）。

### 9.7 建议的插件侧状态机（index.js）
```
perSession: {
  turnId, status: 'idle' | 'running' | 'cancelling',
  pending: [{ id, text, delivery: 'steer' | 'followup', createdAt }],
  interruptedBy: 'user-barge-in' | 'user-stop' | null
}
```
- 所有投递都带 `id`，并记录它落到哪个 turnId；turn 结束事件里按 id 清理。
- `cancelling` 期间只入 `pending`，不直接调 steer。

---
## 未核实清单（终版）

按项目列出「读过但没读全 / 读到调用点没读到定义 / 抓取失败」的部分：

- **openai/codex**：`Session::steer_input` 的定义文件与实现（只读到调用点 `turn_input.rs:553` 与 `NotSubmittedReason` 枚举、返回值 `Steered{turn_id, root_turn_id}`）；TUI 的 steer/interrupt 键位；`MisalignmentSteer` 的用途；`input_queue.rs` 中 `pending_input` 的其它写入路径（只读了 `get_pending_input/has_pending_input` 与相关注释）。
- **anomalyco/opencode**：`packages/schema` 中 `Delivery` 枚举与 inbox item 类型全貌；runner 调用 `boundary/promote` 的循环代码；`interrupt` 的 reason 类型枚举；`revert.ts` 撤销语义；`move` 控制项的 payload。
- **anthropics/claude-agent-sdk-python**：CLI 内部如何决定「运行中 user message 排队成下一个 turn」（闭源，未核实）；`rewind_files` 的 CLI 实现；TS SDK 是否已有等价 API（未查）。
- **aaif-goose/goose**：上层（goose-server / 客户端）收到 `StartRunError::AgentRunExists` 后是报错、排队还是丢弃；`crates/goose/src/agents/agent.rs` 与 `execute.rs` 因抓取超时未读；`moim`（疑似 voice/interaction）模块未读；GitHub contents API 中途限流导致未能完整遍历目录。
- **cline/cline**：`notifyPendingUserMessage()` 的调用点（应在 `sdk/packages/core` 或 `apps/` 的会话层，未定位）；运行中用户输入如何进入消息列表；`sdk/packages/core/src/session/user-run-messages.ts` 只读了前 140 行（是显示/run-span 逻辑，不是队列）。
- **OpenHands/OpenHands**：原 Python agent（`openhands/controller/*`）不在 `main`，未找到新地址；未核实其 pause/resume/interrupt。
- **aider / autogen**：只核实到仓库元数据，未读源码。
- **DSH 侧（供整合者核实）**：`agent.steer()` 是否可作为「唯一入口 + 失败降级 followup」；是否允许 steer 一条已排队的 followup；`agent.cancel()` 是同步还是异步完成（「收尾窗口」有多长）；DSH 转录里 steer 进来的用户消息与工具调用卡片如何排序。以上需查 DSH 0.3.0-rc.2 宿主源码。

## 与既有调研重复说明
- 与 `docs/research/2026-12-17-realtime-latency.md` 重合的项目：`langchain-ai/langgraph`、`crewAIInc/crewAI`、`vercel/ai`、`openai/openai-agents-python`、`livekit/agents` 等。本文不再重复其条目；langgraph 的 `interrupt/resume` 仅作交叉引用：LangGraph 的 interrupt 是图执行中的显式暂停-恢复（人机回环），与本文「运行中插话」不同轴，不展开。
- 与 `docs/research/ext-2026-12-17/03-realtime.md` 无项目重合（该文覆盖 VAD/TTS/口型同步）。

