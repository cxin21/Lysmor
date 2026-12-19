# 证据与一致性审查（review-d2）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 审查对象：`docs/research/2026-12-17-interjection.md`。
> 版本说明：**该文档在本次审查期间被连续改版**（762 → 881 → 920 → 945 行）。我的取证基线是 920 行版（2026-12-17 11:43 读取，含 §6「审查与修订记录」）；§5 的复核基线是 945 行版（11:46）。因此本文以**节号 + 引文**为主锚点，行号是上述两个时点的读取值；若再次改版，行号会漂移，节号与引文不会。
> 方法：外部断言用 `web_fetch` 抓 `raw.githubusercontent.com` / GitHub API 的当日文本逐条核对（不依赖子代理转述）；宿主方用 `C:/Users/Administrator/AppData/Local/Temp/dshx` 解出副本读码；仓库方读 `dsh-plugin/lysmor-companion/src`；交叉引用逐处 grep。未修改任何代码。
> **修订状态**：本文件写于 920 行版；作者随后据其完成 11 条修订（945 行版），我已在 §5 逐条复核改后文字。看结论请直接读 §5。
> 与 review-d1 的分工：d1 是设计红队（三条需求覆盖 + 源码推导），本文是**证据审计 + 一致性**；d1 的 F1–F14 已被作者写进 §6 并大多修复，本文只补它没覆盖的角度，**并对「已修复」的部分做复核**（发现一处漏改，见 D2-1）。

## 0. 摘要

证据侧的整体质量**高于一般调研稿**：我逐条抓了 13 个外部仓库/文档的原始文本，Codex / opencode / LiveKit / pipecat / GPT-5 cookbook / claude-agent-sdk / chat-supervisor / Home Assistant 的**关键断言逐字成立**；宿主侧的 20 余处行号抽查也全部命中（含 `facade.ts:196` 的 `submit('queue')`、`commands.ts:399-401`、`agent.ts:181-189`、`inbox.ts:201-207`、`state/controller.ts:219`、`turn/end{reason:{kind:'aborted'}}`、`interrupted:true`）。§2 的「已复核 / 源码·子代理 / 文档·子代理」三级标注**总体上诚实**，没有发现把子代理线索写成已复核的情况。

仍然成立且值得改的问题集中在三处：**一处漏改的自相矛盾（D2-1）**、**一处跨文档口径冲突（D2-2）**、**一处结论表与设计节的张力（D2-3）**；其余为编号/引用精度问题。**没有发现需要推翻结构的错误**。

## 1. 外部项目核对（说对了 / 说过头了 / 无法核实）

### 1.1 子代理说对了（我抓原文本复现，逐字成立）

| # | 项目 | 文档断言 | 我核到的原文/位置 | 判定 |
|---|---|---|---|---|
| 1 | openai/codex | `RealtimeHandoffMode{Start,Steer}`、`TurnInputAccepted`、`SessionInputSaved`（「保存进模型历史，但不开 turn、不 steer」） | `codex-rs/protocol/src/realtime.rs`：`TurnInputAccepted{mode: RealtimeHandoffMode,..}`、`SessionInputSaved` 注释 *"Transcript input saved in model history without starting or steering an agent turn."* | ✅ 一致 |
| 2 | openai/codex | `QuietReasoningStatus` `[STATUS]` 前缀、≤256 字节、V1 解析器丢弃 | `core/src/realtime_conversation.rs`：`format!("[STATUS] {text}")`、`REALTIME_REASONING_STATUS_MAX_BYTES: usize = 256`、`RealtimeEventParser::V1 => match … QuietReasoningStatus { .. } => Ok(())` | ✅ 一致（三处逐字） |
| 3 | openai/codex | `StartOrSteer` 先 steer、`NoActiveTurn` 才开新轮；steer 在 next-step 边界消费；`has_pending_input` 驱动续 step；`NonSteerableTurnKind="review"\|"compact"` | `turn_input.rs:553-573`（`steer_input(..)` 的 `Ok` → `Steered`，`Err(NotSubmittedReason::NoActiveTurn)` → 开新 turn）；`turn.rs:591/600/807-824`（`needs_follow_up = model_needs_follow_up \|\| has_pending_input \|\| resume_prompt`）；schema 文件逐字 | ✅ 一致（含行号） |
| 4 | anomalyco/opencode | `delivery` 默认 `steer`；`plan(pending, reach)` 的优先级；`continued`；interrupt 清理窗口 | `prompt.ts`：`delivery: request.input.delivery ?? "steer"`；`inbox.ts`：`export function plan(pending, reach): Boundary`，compaction 注释 *"…their text stays verbatim after the checkpoint, not inside its summary"*；`run-coordinator.ts`：`continued` 与 `interrupt` docstring | ✅ 一致 |
| 5 | livekit/agents | `RunContext.update` 首次释放控制权、后续合并为延迟回复；`silent` 语义；`with_filler` | `voice/events.py`：*"The first update releases control to the LLM with `message` as the tool's synthetic return; subsequent updates are coalesced into a deferred reply."*；`silent` 段；`_filler_schedulers`/`reset_dwell` | ✅ 一致（docstring 逐字） |
| 6 | pipecat-ai/pipecat | 三条消息 `started`(role=tool) / `intermediate`(developer) / `final`(developer，取消也走 final)；`_STARTED_DESCRIPTION`；常驻「先答用户、后补结果、不重复」 | `aggregators/async_tool_messages.py`：模块 docstring 逐字列出三条消息与角色；`_STARTED_DESCRIPTION = "This tool is still running… Do not call it again and do not invent a result…"`；`ASYNC_TOOL_INSTRUCTIONS`：*"answer that first, then add the result at the end of that same reply — never before your answer … do not repeat or rephrase your earlier reply"* | ✅ 一致（三段逐字） |
| 7 | openai/openai-cookbook | 「每 6 个 execution step 或 8 次 tool call 至少一次」；「先发 commentary 再采样 analysis」 | `gpt-5-1_prompting_guide.ipynb`：*"Post an update at least every 6 execution steps or 8 tool calls (whichever comes first)"*；*"Always explain what you're doing in a commentary message FIRST, BEFORE sampling an analysis thinking message"*（注意：**只在 5-1 那本**，`gpt-5_prompting_guide.ipynb` 里没有这两段，它只有 tool preamble 段） | ✅ 一致 |
| 8 | anthropics/claude-agent-sdk-python | `TextBlock/ThinkingBlock(signature)/ToolUseBlock/ToolResultBlock`、`AssistantMessage/SystemMessage/ResultMessage/StreamEvent` | `types.py`：TextBlock 1438、ThinkingBlock 1445、ToolUseBlock 1453、ToolResultBlock 1462、AssistantMessage 1635、SystemMessage 1660、ResultMessage 1962、StreamEvent 2025 —— 与文档 `1436-1467 / 1635-1668 / 1962-2030` 吻合 | ✅ 一致 |
| 9 | anthropics/claude-agent-sdk-python（A4 反例） | 没有 mid-turn steer；`interrupt()` 独立；`rewind_files`；`queued_turn_count` | `client.py`：`async def interrupt` 328、`async def rewind_files` 410、`queued_turn_count` 697、790 | ✅ 结论成立；**行号 612-692 未覆盖 697**（见 D2-11） |
| 10 | anthropics/claude-code | 仓库不含 CLI 实现源码；license 字段为 null | 根目录只有 `.claude*`/`docs` 侧内容（`examples`/`plugins`/`scripts`/`mods`/`Script`），无 CLI src；GitHub API `license: null` | ✅ 一致 |
| 11 | openai/openai-realtime-agents | 「调用 supervisor 前必须先说一句 filler，之后必须调用」 | `chatSupervisor/index.ts`：*"Before calling getNextResponseFromSupervisor, you MUST ALWAYS say something to the user … After the filler phrase YOU MUST ALWAYS call the getNextResponseFromSupervisor tool"* | ✅ 一致（逐字） |
| 12 | openinterpreter/openinterpreter | README 自述是 Codex 的 fork；`NonSteerableTurnKind` 同源 | README:47 *"Open Interpreter is a fork of OpenAI's Codex…"*；树里有 `codex-rs/` 与 `FORK_DELTA.md`；该仓自己的 `NonSteerableTurnKind.ts` 同为 `"review" \| "compact"` | ✅ 一致（注：GitHub API `fork:false`，属**源码级 fork**，不矛盾） |
| 13 | home-assistant/core | `AssistantContent.content/thinking_content/tool_calls` 三字段 | `components/conversation/chat_log.py:291-299`：`content: str \| None`、`thinking_content: str \| None`、`tool_calls: list[llm.ToolInput] \| None` | ✅ 一致（含行号区间） |
| 14 | cline/cline（A6） | 两个中断域；`notifyPendingUserMessage()` 只 abort 当前模型请求，注释「running tools finish normally」 | `sdk/packages/agents/src/agent-runtime.ts:614` `private modelSteerController?: AbortController;`；`:645-647` 注释与 `this.modelSteerController?.abort()` | ✅ 一致 |

### 1.2 文档说过头了（只三处，且都是措辞层）

- **D2-4 [medium] §2.B1 / §3 C8 的「显式 none-of-these」**：源码里没有这个一等结果。`semantic_router/routers/base.py` 的 `_choose()` 结尾是 `return picks[0] if picks else RouteChoice(calibrated=self.calibrated)` —— 未过线时返回**name 为空**的 `RouteChoice`，靠 `calibrated` 区分「没匹配」与「没校准」；没有名为 `none-of-these` 的 route/字段/枚举。§2.B1 的「核心机制」写对了（「返回带 `calibrated` 标记的 RouteChoice」），但标题、「可借鉴」与 C8 又升格成「显式 none-of-these / 必须是一等结果」，等于把本文的设计词投射成上游事实。建议改成「空 name 的 RouteChoice + `calibrated` 标记（约定，非 API 保证）」，并把「需要一个一等 none 结果」写成**我们的**要求。
- **D2-7 [low] §2.C1「reasoning 与 message 是两种 item（reasoning 只暴露 summary）」**：不在所引两本 notebook 里（全文 grep `reasoning summary` 零命中；两本 notebook 讲的是 tool preamble、`<user_updates_spec>`、`<user_update_immediacy>`）。这条本身很可能是真的（Responses API），但作为「文档·子代理」证据不成立。建议移到 [未核实]，或改引 Responses API 的 reasoning summary 文档；同时把已核对成立的两条（6 步/8 次、commentary 先行）标为已复核。
- **D2-11 [low] 引用精度三处**：①A4 的 `client.py:612-692` 覆盖的是 `receive_response`(612) 与 `_receive_until_idle`(669)，而 `queued_turn_count` 的引用点从 697 起（区间差 5 行）；②§2.B3 的四条路径只有第一条带目录，`ovos_core/stop_service.py` 实测 **404**，三个文件实际都在 `ovos_core/intent_services/` 下（contents API 已确认 `converse_service.py`/`dispatcher.py`/`stop_service.py` 均在该目录），且 `stop_service.py:26-52` 的起点落在 import/常量区，`class StopService` 与其 docstring 实际在 38-52；③§2.B2 证据列 `rule_policy.py:254-281`，而机制引的是 `1212-1224`（后者才是发射点，我核到 `_rule_prediction(... events=[LoopInterrupted(True)] if returning_from_unhappy_path else [])` 在 1224）。

### 1.3 无法核实（我未取得原文，不能判定）

- OVOS dispatcher 的「默认超时 5 分钟」：我核到模块 docstring 的「每个 handler 恰好一个终态（complete/error/timeout）」成立，但没核到 5 分钟这个默认常量。
- A5 goose（`aaif-goose/goose` 的 `active_run.rs`、`LiveVoiceInteractionExists`）、C5 AG-UI（`ActivitySnapshot/ActivityDelta`、独立 messageId 空间）、C4 的 `continue_conversation` 标点启发式与 `NO_INTENT_MATCH` 级联：未抓原文，按 [源码·子代理]/[文档·子代理] 接受，但**不应作为验收基线**。
> 说明：这三项正好是 C9 与 C4/C5 结论的承重点。文档已在 §5.2 用 U 列把它们标成待验证，口径是对的；建议在 §3 引用时也只写到「支持这个方向」，不要写成已证。

## 2. 内部一致性与交叉引用

### 2.1 已核对通过的部分（先记结论，避免只挑刺）

1. **项目数口径自洽**：§2 标题「16 个仓库 / 17 条机制条目」、§0-7、§5.1-5 三处一致；条目实数 A1–A6 + B1–B3 + C1–C5 + D1–D3 = **17**，去重后 **16 个仓库**（claude-agent-sdk 在 A4 与 C2 各出现一次），与「含 2 条反例」也对得上（A4/A5）。
2. **节号引用全部存在**：§4.1–§4.10（含 4.3.5、4.3.6、4.4.4、4.10.4）、§2.A1–A6/B1–B3/C1–C5/D1–D3、§5.1–5.3、§6 逐条 grep，无悬空节号；§3 的 C4→§2.C4、C9→§2.A4/A5 都落在真实条目上。
3. **「默认单线 vs 双线」的口径已统一**：§0-5（「默认单线、按需升级」）、§3.2、§4.2.2（「T 是升级路径」「P0 阶段没有 T」）、§5.1-2、§4.3.6 矩阵一致，不再有旧版的「T 在用户插话时立刻接话」无条件表述。
4. **「final 判据」四处一致**：§0-3、§4.1 表、P0-3 改法/验收、§5.1-3 都写成「最后一条 + 晚于最后一个 `tool/result` + 已播即算（provisional）」，并新增 S10 回归。
5. **宿主行号抽查全部命中**（这是本稿最扎实的部分）：`facade.ts:196`（`submit: () => { this.submit('queue') }`）、`commands.ts:399-401`（`request.mode === 'steer' ? steer : followup`）、`agent.ts:181-189`（followup/steer/inject）、`inbox.ts:201-207`（claim 先取 next-step 再取一条 next-turn）、`inbox.ts:314/205`（`agent/inbox/inserted|claimed`）、`state/controller.ts:219`（`placement: 'steering' \| 'context'`）、`dsh-tools/src/index.ts:278-295`（`restrict`）、`dsh-agent/src/index.ts:67-133/193-196`（`CreateAgentOptions.meta`、`AgentHandle.dispose`）、`dsh-session/src/validation.ts:46-48`（origin ∈ subagent/side/rewind）、`dsh-session/src/types.ts:204/337`（`turn/end` 的 `aborted`、assistant 事件 `interrupted: true`）、`list.ts:181-183`（**只在 `search()` 过滤**）与 `list.ts:110-143`（`list()` 不过滤）、`chat-settings.ts`（`foldedReplies ['all','final']`、`transcriptView ['compact','standard','detailed','verbose']`、`collapseTiming ['completion','next-input']`、`foldCompletedTurns`（在 `presentation-policy.ts`））、`tests/single-brain.test.mjs:32/53-58/64-71`（ids 恰为 W1-W3、`llm.stream(`/`.followup(` 唯一）、`client.js:1778-1782/2309/2742-2752`、`index.js:591-600/635-648/671-677/706-733/751-766/2364-2375`。
6. **两处「自我纠错」经核实是对的**：①`ApiSessionList.list()` 确实不过滤 origin（旧版把侧栏隐藏当既有规则是错的，现版已降级为 [未验证]）；②`classifyLlmPurpose` 对未知 purpose 返回 `{ok:true, purpose:'other'}`（现版说「增列 `route` 只是可观测性」成立）。

### 2.2 仍然存在的问题

#### D2-1 [high] §4.1「转录折叠」仍把 `foldedReplies='final'`+`compact` 叫作「不展示」的零侵入实现 —— 与 §0-3 / §5.1-3 / P1-6 / P2-2 / §6-F1 自相矛盾，且优先级写成 P2（已被提升为 P1）

- **位置**：§4.1 最后一条「转录折叠」（920 行版 380 行）；对照 §0-3（13 行）、§5.1-3（866 行）、P1-6（716-722 行）、P2-2（730-733 行）、§6-F1（905 行）。
- **问题**：d1 的 blocker F1 已在四处改成「部分满足 / 审计视图」，但 §4.1 这一条**漏改**，原文仍是：「**「不展示」的零侵入实现就是 `foldedReplies='final'` + `compact`**（全局设置，非 per-session；若要做到「只在通话时折叠」，需要 P2 的皮肤层，见 §4.6）。」这与 §0-3「本设计并没有把『不展示』实现成『转录里看不到』」、P2-2 标题「审计视图，不是『不展示』」、以及 P1-6「折叠只作用于完成的轮」直接冲突；并且它把皮肤层写成 **P2**，而 P1-6 已把皮肤提升为 **P1**（同一文档两个优先级）。§6-F1 的「本文的处理」也只列了 §0-3/§5.1-3/P2-2/P1-6，没列 §4.1。
- **影响**：实施者若从 §4.1（可见性契约，最像「规范」的一节）出发，会得出「不需要皮肤、不需要产品确认」的结论，正是 d1 判为 blocker 的那条失败路径。文档层面则出现「同一事实两处相反」的硬伤。
- **建议**：把该条改为「折叠只作用于**完成的轮**，进行中/展开态仍可见，因此它是**审计视图**、不是通话期隐藏；真正的隐藏见 P1-6（皮肤，P1）或产品口径」，删掉「零侵入实现就是…」整句与「P2 的皮肤层」的指向；并在 §6-F1 的处理栏补上「§4.1 同步改写」。

#### D2-2 [high] §4.8 断言与 latency 文档 P0-2「不冲突」，但两文对 `markWorkTurn` 与 commentary 的要求**正好相反**（且 latency 文档未同步修改）

- **位置**：§4.8 第 2 条（776 行）；对照 `docs/research/2026-12-17-realtime-latency.md` 的 P0-2（该文件 mtime 10:59，**在本轮修订中没有改**）。
- **问题**：latency 文档 P0-2 的三步里，第 1 步要求「**调用任何工具前，先输出一句不超过 15 字的口头语**」（即主动制造 commentary），第 3 步明确「改 `markWorkTurn` 语义：从『整轮不念』改为『正文不念、filler 照读、**短中间说明（≤15 字）可念**』」。而本文 P0-3 要求「work 态下 text-delta 一律记为 commentary，**不入队**」，验收写「`/voice/queue` 里不出现 commentary」，§3.1 更把「念 commentary」列为明确不采纳。两份文档都在仓库里、都标 P0、都改同一段代码（`markWorkTurn`/`speakStreamFrame`），实施时必然二选一。§4.8 却写「不冲突；latency 文档的『filler 两层』仍然成立」。
- **建议**：§4.8 改成显式切分——「本文只吸收 latency P0-2 的**第 2 步（预录 filler）**；第 1 步的提示词契约与第 3 步的『短说明可念』**本文不采纳**，实施以本文 P0-3 为准」。同时建议在 latency 文档 P0-2 处加一行反向指针（否则下一个人读 latency 会照旧实现「念短说明」）。

#### D2-3 [medium] §3-C6「取消是显式意图，不是插话的副作用」与 §4.3.5 的 L2（相关插话触发 `cancel+followup`）冲突，C6 未标注这条例外

- **位置**：§3 C6（287 行）、§0-5（15 行）、§4.3.5（499-519 行）、§5.1-4（867 行）。
- **问题**：C6 作为共性结论写「取消是显式意图，不是插话的副作用」，其反证条件只覆盖「用户把打断朗读也视为停止工作」；但 §4.3.5 的 L2 恰恰让 **`work` 类插话**（非 stop）在「流式生成且无工具在跑」时触发 `cancel`。§0-8① 与 §5.1-4 承认了「硬打断」，但 C6 仍以普适句陈述，读者在 C1–C9 做取舍时会拿到自相矛盾的规则。
- **建议**：在 C6 后加半句「（例外：§4.3.5 的 L2 在无工具执行的流式阶段用 `cancel` 近似请求级中断，属有意偏离，理由与代价见该节）」；或在 C6 的反证条件里加「若产品认为『相关插话也不许中止当前生成』，则 L2 应删除，只留 L1/L3」。

#### D2-4 [medium]（同 §1.2）semantic-router「显式 none-of-these」措辞过头 —— 见 1.2 第 1 条

#### D2-5 [medium] `MessagePhase` / `TurnItem` 被结论反复当证据引用，但 §2 没有对应条目（可追溯性缺口）

- **位置**：§0-7（17 行）、§3 C4（285 行）、§5.1-5（868 行）、U8（882 行）都写 Codex 的 `MessagePhase`；而 §2.A1 的证据与六条机制只覆盖 `RealtimeHandoffMode`/`TurnInputAccepted`/`SessionInputSaved`/`QuietReasoningStatus`/`NonSteerableTurnKind`，**全文 §2 没有 MessagePhase 的链接、机制与「不能照搬」**。§5.3 也说子文件 02 有「Codex MessagePhase/quiet 通道」，但正文没落成条目。
- **我复核到、可直接补进去的证据**：`codex-rs/protocol/src/items.rs` 的 `pub phase: Option<MessagePhase>`，注释写明用于「distinguish mid-turn commentary from a final answer and avoid status-indicator jitter」；`MessagePhase` 定义在 `codex-rs/protocol/src/models.rs:1066`，是**三值枚举** `Commentary / PartialAnswer / FinalAnswer`，且上游自己写明 *"Providers do not emit this consistently, so callers must treat `None` as 'phase unknown' and keep compatibility behavior for legacy models."*；`TurnItem` 在 `items.rs` 中出现 22 次（名字是真实的，不必删）。
- **顺带一处需要精确化**：§0-7 把 `MessagePhase` 简写成「（commentary/final 协议字段）」，丢掉了 `PartialAnswer` 与「可能为 None、上游不保证发出」这一句——而后者**恰好是本文「DSH 只能派生 final」这条设计的直接支撑**。建议引用时写成「三值 phase + 可能缺失」。
- **影响**：结论 C4（「思考/工具与对用户的话在上游是协议级分层」）的最强证据在 §2 找不到落点，与「关键结论可追溯」的要求不符；U8 的「已复核 MessagePhase」也没有对应的 §2 条目可挂。
- **建议**：在 §2.A1 增一条机制「协议字段 `phase: Option<MessagePhase>`（commentary/final）+ `TurnItem`」，把 `items.rs` 的注释作为「可显示不可念」的直接依据；或若不想扩条目，就把 §0-7/C4/§5.1-5 的 `MessagePhase` 换成 A1 已有的 `QuietReasoningStatus`，保持一一对应。

#### D2-6 [medium] 两套 `F` 编号同名不同义，正文 4 处 `Fxx` 引用指向不明

- **位置**：§4.7 失败模式表 **F1–F12**（751-762 行）与 §6 审查记录 **F1–F14**（905-918 行）共用 `F` 前缀；正文引用：§4.1「（F10）」（378 行）、§4.2.2「见 F14/dsh-tools:278-295」（427 行）、P1-1「——F14」（685 行）、P1-3「（F9）」（700 行）。
- **问题**：§4.7 的 F10 = 「T 被 compaction 吃掉契约」，§6 的 F10 = 「已播文本与写回不一致」；§4.7 的 F9 = 「T 被创建两个」，§6 的 F9 = 「note 无持久化」。上面 4 处正文引用**都没写来自哪张表**。另外 427 与 685 都引 F14，但一处讲 `tools.restrict` 合法性、一处讲 purpose 归 `other`，而 F14 本身是「引用小错」的合并项，指向不精确。
- **影响**：读者按号索引会指错；这是「可追溯」类文档最容易踩的坑，也让 §6 的修订记录失去索引价值。
- **建议**：§6 改用 `R1–R14`（Review），正文统一写成 `§6 R10`；F14 拆成两条（`restrict({allow:[]})` 合法性 / 未知 purpose 归 `other`）。

#### D2-8 [low] §2 分组与编号不一致：A6（cline）位于「### 2.B 插话判定与路由」下

- **位置**：`### 2.B 插话判定与路由`（174 行）紧跟 `#### A6 cline`（176 行）；§2 开头声明「按四条路线分组」（2.A 三态 / 2.B 判定 / 2.C 通道 / 2.D 双线）。
- **问题**：编号前缀与所在分组不匹配（A1–A5 在 2.A，A6 在 2.B），按号索引会找错节；这大概是把 cline 当「补充反例」塞进 B 节造成的。
- **建议**：改号为 `B0`，或在 2.A 末尾保留 A6 并把 2.B 的第一条编号顺延；两者选一即可。

#### D2-10 [low] 子文件条目数与正文条目数无对照说明

- **位置**：§5.3（892-895 行）：「01…5 条」「02…8 条」「03…3 条」「04…5 条 + 4 个排除候选」= 21 条；正文 §2 是 17 条。
- **问题**：两者不是同一口径（子文件有未采用项，如 OpenHands 的 `splitInlineThink` 只在 §4.1 正文出现并指向子文件 02，正文无 §2 条目；Gemini CLI 同理）。读者会以为漏了条目。
- **建议**：§5.3 加一句「正文采用 17 条；子文件中未采用/重复的条目保留在原文，正文引用时直接指子文件」。

## 3. 与既有文档的重复/冲突

| 既有文档 | 关系 | 判定 |
|---|---|---|
| `ext-2026-12-17/03-realtime.md` | 本文明说「不复述」，只在 §3 引用其「barge-in 只停播、不解决未播文本」与 backchannel/vocode ≤3 词 | ✅ 无重复；引用的两处我核到 03 里确有（vocode 的 `LOW_INTERRUPT_SENSITIVITY_BACKCHANNEL_UTTERANCE_LENGTH_THRESHOLD=3`） |
| `2026-12-17-realtime-latency.md` | P0-1 打点、P1-4 `/voice/events` 复用（本文补 payload）✅；**P0-2 的 `markWorkTurn` 与 commentary 规则与本文冲突**（见 D2-2） | ⚠️ 一处冲突 |
| `design-v3-research-driven-2026-12-17.md` | D9 三态（backchannel/barge_in/stop，stop=丢弃 turn）与本文一致；本文新增 L2；`SPEAK_SITES` W1–W3 与 `LLM_PURPOSES` 现状与本文 P0-6/P1-5 的改法对得上 | ✅ 兼容；**唯二口径差**：P1-5 与 §4.8 说本文「取代 D9 的『打断=cancel』隐含假设」／「改语义」，但 D9 原文已是 `barge_in（停播并听）` 与 `stop（立即停播并丢弃当前 turn）`，**并没有「打断即 cancel」的假设**——D9 缺的是「插话路由」而不是「打断≠cancel」。建议措辞改为「补 D9 未覆盖的插话路由与 L2 档」；P1-5 要加 `route` 与 D13 验收「`LLM_PURPOSES` 长度不变」有张力（但本文已说明未知 purpose 归 `other`，`route` 非行为前置，**建议在 P1-5 注一句「D13 该断言改为『只允许新增非对话用途，dialogue 仍 403』」**，避免两条设计互卡） |

## 4. 汇总

| 编号 | 严重度 | 一句话 | 位置 |
|---|---|---|---|
| D2-1 | high | §4.1 仍把 `foldedReplies='final'+compact` 当「不展示」的零侵入实现，与 §0-3/§5.1-3/P1-6/P2-2 矛盾，且皮肤优先级写成 P2 | §4.1「转录折叠」 |
| D2-2 | high | §4.8 称与 latency P0-2「不冲突」，但 P0-2 第 1/3 步要求「念短中间说明」，与本文 P0-3/§3.1 相反 | §4.8 第 2 条 vs latency P0-2 |
| D2-3 | medium | C6「取消是显式意图」与 §4.3.5 L2（插话触发 cancel）冲突，未标例外 | §3 C6 / §4.3.5 |
| D2-4 | medium | semantic-router「显式 none-of-these」过头：实为 name 为空的 RouteChoice + calibrated | §2.B1 / C8 |
| D2-5 | medium | `MessagePhase`/`TurnItem` 被结论反复引用，§2 无对应条目 | §0-7 / C4 / §5.1-5 / U8 |
| D2-6 | medium | §4.7 与 §6 两套 F 编号同名不同义，正文 4 处引用指向不明 | §4.7 / §6 / 378/427/685/700 |
| D2-7 | low | 「reasoning 只暴露 summary」不在所引 notebook 里 | §2.C1 |
| D2-8 | low | A6（cline）编号与所在分组（2.B）不一致 | §2.B 开头 |
| D2-9 | low | P1-5/§4.8 说 D9 隐含「打断=cancel」，与 D9 原文不符（D9 已是 barge_in 停播 / stop 丢弃）；D9 缺的是插话路由 | P1-5 / §4.8 第 1 条 |
| D2-10 | low | 子文件条目数（21）与正文条目数（17）无对照说明 | §5.3 |
| D2-11 | low | 三处引用精度：A4 行号未覆盖 697；OVOS 路径缺目录（`ovos_core/stop_service.py` 实测 404）；B2 证据列漏 1212-1224 | §2.A4 / §2.B3 / §2.B2 |

**建议的修订顺序**：D2-1（删改一句话，成本最低、收益最高）→ D2-2（§4.8 加半句口径声明 + latency 侧反向指针）→ D2-3/D2-6（结论表加例外；编号改 R）→ D2-5（补 §2.A1 一条或替换术语）→ 其余 low 随手改。

## 5. 复核：作者已按本文件完成修订（截至 2026-12-17 11:46，945 行版）

本文写于 920 行版；在提交前作者已把 D2-1…D2-11 全部改入正文，并在 §6 新增「第二轮（证据与一致性审查）」处置表。我逐条回读**改后的具体文字**，结果如下（这是本文件的最终结论，比第 4 节的清单更新）：

| 编号 | 改后位置与文字 | 复核 |
|---|---|---|
| D2-1 | §4.1「转录折叠（**审计视图，不是「不展示」**）」：明写「进行中的轮、展开后、未完成的轮过程行仍可见…不要再把它写成『零侵入实现不展示』」，并指向 P1-6 | ✅ 修好，且把「哪些场景仍可见」写全了 |
| D2-2 | §4.8「**只吸收第 2 步（预录 filler）**…第 1 步…第 3 步…**本文不采纳**…实施以本文 P0-3 为准」；且 **latency 文档 P0-2 处也已补反向指针**（`docs/research/2026-12-17-realtime-latency.md:329`：「实施以该文 P0-3 为准：只保留本条第 2 步」） | ✅ 双向闭合，这是本条最理想的修法 |
| D2-3 | §3 C6 末尾新增「（**例外**：§4.3.5 的 L2 在『无工具执行的流式阶段』用 `cancel + followup` 近似请求级中断，属有意偏离；若产品不接受，删掉 L2、只留 L1/L3。）」 | ✅ 例外 + 删除条件都写了 |
| D2-4 | §2.B1 标题改「未过线返回空 name」；可借鉴改「上游**没有**名为 none-of-these 的枚举…**我们**需要一个显式的『都不是』结果」；C8 同步 | ✅ 事实与主张已分开 |
| D2-5 | §2.A1 新增第 7 条「协议字段 `phase: Option<MessagePhase>`：`Commentary/PartialAnswer/FinalAnswer`…缺省 `None` 必须走降级契约」 | ✅ 且补上了三值 + None，比我建议的更完整 |
| D2-6 | §6 全部改为 **R1–R14**；正文改为「§6 R10」「§6 R14」 | ✅ 双轨编号消除 |
| D2-7 | §2.C1 已删「reasoning 只暴露 summary」句，该事实改由 §2.A1 的 `items.rs` 承载 | ✅ |
| D2-8 | A6（cline）已移到 2.A 分组末尾（A5 之后、B1 之前） | ✅ |
| D2-9 | §4.8 改为「D9 未规定 cancel 归属，本文补上」 | ✅ |
| D2-10 | §5.3 新增「子文件合计 21 条…正文采用 17 条；未采用项保留在子文件」 | ⚠️ 修好了，但**同一段被复制了两遍**（945 行版 898 与 900 行完全相同），建议删掉一份 |
| D2-11 | A4 证据补 `/612-692/697/790`；OVOS 四条全部补 `ovos_core/intent_services/` 且行号改为 `38-56`；B2 证据补 `rule_policy.py:1212-1224`（标注为发射点） | ✅ 三处都改到位 |

**残留（唯一）**：§5.3 的「口径说明」重复出现两次（945 行版 898/900 行），属编辑时复制粘贴残留，删一行即可；不影响结论。

**总体判断：可以作为最终交付。** 修订后第 4 节的 11 条全部闭合（含两处 high），跨文档冲突（D2-2）已在两份文件里双向标注，证据侧（13 个外部仓库逐字复核 + 20 余处宿主行号命中）成立；**唯一残留是 §5.3 一段重复文字**，删掉即可定稿，无需再送一轮审查。