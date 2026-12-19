# 02 · 工具调用与推理不进用户可见/朗读通道 + 状态下沉为进度提示
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

> 调研日期：2026-12-17。调研范围：只联网读上游仓库源码/官方文档，未改动 Lysmor 仓库任何代码。
> 视角：reasoning/analysis 通道 vs commentary/tool preamble 通道 vs final answer 的分层；UI 如何只展示最终答复、把工具与思考折叠成进度/状态；可借鉴的事件协议与展示策略。

## 0. 结论先行（给 Lysmor 的三条硬结论）

1. **「思考/工具不进对话流」这件事在上游不是靠前端过滤，而是靠协议里一等的分层字段。** Codex 在 protocol 层给了 `MessagePhase { commentary, partial_answer, final_answer }` 与 `TurnItem::Reasoning` 独立条目；Claude Agent SDK 把 `ThinkingBlock` / `ToolUseBlock` / `TextBlock` 做成同一条消息里的不同类型块。前端（或语音层）只做「选哪几类渲染」的选择题，而不是去猜文本语义。→ Lysmor 的 `bridge.js`/`index.js` 应从 DSH 事件里派生一个**显式 channel 字段**，`voice.js` 只订阅 `commentary` 与 `final` 两个子类，工具/思考/进度一律不投递。
2. **「状态下沉为进度提示」的标准做法是：把 reasoning 折叠进它前后的工具调用组里，而不是单独一行。** Codex 的 `ActivityDetails` 文件头注释写得很直白：把 hidden reasoning 夹在 activity calls 之间保留，但不破坏这个紧凑的分组；预览只给 3 行。→ 对应 Lysmor：`markWorkTurn` 现在「一出现 tool-call 就整轮静音」是**过度抑制**；应该改成「工具调用折叠为一个 progress 槽位，槽位的内容由 commentary/preamble 或 commentary 缺失时的状态行填充」。
3. **语音通道需要一个「静默」通道类别，且它和被朗读的通道共用一个 id/phase。** Codex 实时语音里的 `RealtimeOutbound::QuietReasoningStatus` 给 reasoning 状态加 `[STATUS]` 前缀、限长 256 字节，且 V1 解析器直接丢弃它（不朗读）；同一套 `handoff_id` 上另有 `StandaloneHandoff`/`HandoffUpdate` 带 `Option<MessagePhase>`，让语音侧能分辨「这是 commentary（可念）」还是「这是 final（一定要念）」。→ Lysmor 应显式建 `quiet` 通道：进 UI 状态栏/进度条，但**不可朗读**；并给每条语音播报带上 phase，避免把中间说明当结论念。

**另外一个直接可用的架构结论**：Codex 的实时语音把「用户说话 → 交给 agent」明确建模为 `RealtimeHandoffMode { Start, Steer }`。也就是说，**同一句用户话，要么开新一轮，要么 steer 进正在跑的这一轮**——这正是 Lysmor 现在缺的那个二选一（`inputActions.submit()` 写死 next-turn queue，或 `agent.cancel()` 作废整轮）。见 §1.4。

---

## 1. openai/codex —— reasoning 隐藏、commentary/final 分相、activity 折叠、语音侧的 quiet 通道与 steer

- **GitHub**：https://github.com/openai/codex （`main` 分支；GitHub API `pushed_at` = 2026-12-17T03:03:11Z，license Apache-2.0，未归档）
- **证据级别**：**A（读源码）**。逐个 `raw.githubusercontent.com` 读了下列文件并核对了行号：
  - `codex-rs/protocol/src/models.rs`
  - `codex-rs/protocol/src/items.rs`
  - `codex-rs/protocol/src/protocol.rs`
  - `codex-rs/protocol/src/realtime.rs`
  - `codex-rs/tui/src/history_cell/mod.rs`、`activity_group.rs`、`activity_details.rs`、`activity_preview.rs`、`spoken_artifacts.rs`
  - `codex-rs/core/src/realtime_conversation.rs`
  - 目录结构用 `api.github.com/repos/openai/codex/contents/...` 核对（`codex-rs/tui/src/history_cell/` 下确有 `activity_*.rs` 与 `spoken_artifacts.rs`）。
- **未读**：`codex-rs/tui/src/chatwidget.rs`（体量大）、`codex-rs/core/src/session/*`（`route_realtime_handoff` 的实现细节）。涉及这两处的内容标「未核实」。

### 1.1 核心机制 A：`MessagePhase` —— 把「中间说明」和「最终答复」变成协议字段

`codex-rs/protocol/src/models.rs` L1060-1076：

```rust
/// Classifies assistant text as commentary, a partial answer, or a terminal answer.
///
/// Providers do not emit this consistently, so callers must treat `None` as
/// "phase unknown" and keep compatibility behavior for legacy models.
pub enum MessagePhase {
    /// Mid-turn assistant text (for example preamble/progress narration).
    /// Additional tool calls or assistant output may follow before turn
    /// completion.
    Commentary,
    /// Stable answer text that may be followed by more assistant output or tools.
    PartialAnswer,
    /// The assistant's declared terminal answer text for the current turn.
    FinalAnswer,
}
```

同一文件 L1170-1182，`ResponseItem::Message` 携带该字段，注释明确了降级契约：

```rust
// Optional output-message phase (for example: "commentary", "final_answer").
// Availability varies by provider/model, so downstream consumers must
// preserve fallback behavior when this is absent.
pub phase: Option<MessagePhase>,
```

`codex-rs/protocol/src/items.rs` L220-226 直接写明这个字段的**用途就是渲染层**：

```rust
/// Optional phase metadata carried through from `ResponseItem::Message`.
///
/// This is currently used by TUI rendering to distinguish mid-turn
/// commentary from a final answer and avoid status-indicator jitter.
pub phase: Option<MessagePhase>,
```

**可借鉴之处**：这是「不让中间说明看起来像结论」的**协议级**解法。三个值覆盖了三种现实：preamble（可念/可显示为进度）、半成品答复（可显示但不可当结论）、终局答复。且**默认值语义是 None = 未知**，调用方必须自己决定降级行为——这让「老模型没有 phase」不会静默变成「所有消息都是 final」。

### 1.2 核心机制 B：`TurnItem` 一等条目 + reasoning 折叠进 activity group

`items.rs` L60-75 的 `TurnItem` 枚举把这些做成**不同类型**而不是不同文本：

```rust
pub enum TurnItem {
    UserMessage(UserMessageItem),
    FunctionCallOutput(FunctionCallOutputItem),
    HookPrompt(HookPromptItem),
    AgentMessage(AgentMessageItem),
    Plan(PlanItem),
    Reasoning(ReasoningItem),
    CommandExecution(CommandExecutionItem),
    DynamicToolCall(DynamicToolCallItem),
    CollabAgentToolCall(CollabAgentToolCallItem),
    SubAgentActivity(SubAgentActivityItem),
    WebSearch(WebSearchItem),
    ImageView(ImageViewItem),
    // Item whose schema and lifecycle details are owned by an extension.
}
```

`ReasoningItem` 只带**摘要**，不带原始思维链（L257-261）：`pub struct ReasoningItem { pub id: String, pub summary_text: Vec<String>, ... }`。

关键在 TUI 侧怎么处理它。`codex-rs/tui/src/history_cell/mod.rs` L204-208 定义了「cell 可以选择吸收 reasoning」：

```rust
pub(crate) trait HistoryCell: std::fmt::Debug + Send + Sync + Any {
    /// Retain reasoning inside an activity group, or return it for normal insertion.
    /// Call positions stay fixed as in-flight calls complete; other history cells decline it.
    fn append_reasoning(&mut self, cell: Box<dyn HistoryCell>) -> Result<(), Box<dyn HistoryCell>> {
        Err(cell)
    }
```

而 `history_cell/activity_details.rs` 的模块注释（L1-6）把设计意图写死了：

```rust
//! Retain hidden reasoning between activity calls without breaking their compact group.
//!
//! Positions count preceding calls. Prepending history shifts those positions while sharing the
//! original immutable detail cells, so expanded output keeps its chronological source content.
//! Raw projection follows each cell's contract, retaining terminal input while hiding reasoning.
```

配套的 `activity_group.rs`（整个文件 40 行）只有两个字段，语义在文件头：

```rust
//! Ordered calls and transcript details for adjacent activity groups.
//! Call positions stay fixed as in-flight calls complete. Prepending older calls shifts the
//! shared detail positions without recreating live clocks or discarding raw terminal input.
pub(crate) struct ActivityGroup<T> { pub(crate) calls: Vec<T>, pub(crate) details: ActivityDetails }
```

`activity_preview.rs` 给了折叠后的预览预算：`const DETAIL_PREVIEW_LINES: usize = 3;`，以及一个「能透出多少」的枚举：

```rust
pub(crate) enum ActivityDisclosure {
    Generic,
    /// Retained output lines not fully visible in the preview, excluding storage omissions.
    OutputLines(usize),
}
```

**可借鉴之处**：这是「工具调用折叠成进度」的完整形态——
1. reasoning **不丢**，作为 detail 挂在「它发生在第几个 call 之后」的位置上（`ActivityDetails.entries: Vec<(usize, Arc<dyn HistoryCell>)>`）；
2. 折叠态只给 3 行预览 + 「还有 N 行」的 disclosure；
3. 展开态保时序（prepend 历史时只平移 position，不重建 cell）。
→ Lysmor 的语音侧可以直接借这个结构：**一轮工作 = 一个 activity group**，`voice.js` 只念 group 的**首行摘要**与**终局答复**，中间 call 与 reasoning 全部进 detail（UI 可展开、语音不念）。

### 1.3 核心机制 C：实时语音里的 quiet 通道与 `CodexResponseHandoffMode`

`codex-rs/protocol/src/realtime.rs` L20-60 定义了实时会话的条目与帧：

```rust
/// A frame holds one or more payloads, at most one per channel. They share one ID,
/// observation time, and seal. Currently, `voice_transcript` is required.
pub struct RealtimeFrameChannels { pub voice_transcript: RealtimeVoiceTranscript }

pub enum RealtimeItemContent {
    RealtimeSessionStarted,
    Frame { channels: RealtimeFrameChannels },
    TranscriptSegment { role: RealtimeTranscriptRole, text: String },
    BemItemPromoted { turn_id: String, item_id: String, presentation: BemItemPresentation },
    RealtimeSessionClosed { outcome: RealtimeSessionOutcome, ... },
    TurnInputAccepted { handoff_id, turn_id, mode: RealtimeHandoffMode, source_event_ids, input_item_id, input },
    SessionInputSaved { reason: SessionInputReason, source_event_ids, input_item_id, input },
}
```

注意 `BemItemPromoted.presentation` 的语义（同文件 L100-108）：**「How an existing agent item is presented in the realtime conversation」**，取值 `WholeItem | InlineMarkdown | InlineVisualization { index }`——即「agent 侧已有的条目，要以什么粒度投进语音会话」。这正好是 Lysmor 那道设计题的另一种建模：不是「要不要念工具调用」，而是「把 agent 的哪个 item、以什么粒度 promote 到语音通道」。

`codex-rs/protocol/src/protocol.rs` L1959-1964 给了**投影模式**枚举：

```rust
pub enum CodexResponseHandoffMode {
    #[default]
    Thinking,
    Commentary,
    BemTags,
}
```

即：把 agent 的工作投影进实时通道时，可以选择「播报 thinking 状态」「播报 commentary 文本」还是「播报结构化 BEM 标签」。**这就是一个可配置的「念什么」开关**，与 Lysmor 需要的「只念 commentary/final、不念 reasoning/tool」是同一维度的设计。

`codex-rs/core/src/realtime_conversation.rs` 里 quiet 通道的实现（L108、L1289-1317）：

```rust
const REALTIME_REASONING_STATUS_MAX_BYTES: usize = 256;
```

```rust
pub(crate) async fn send_reasoning_status(&self, text: &str) -> CodexResult<()> {
    let Some(handoff) = handoff.filter(|handoff| {
        handoff.backend_reasoning_status
            && !handoff.client_managed_handoffs
            && handoff.event_parser == RealtimeEventParser::FramelessBidi
    }) else { return Ok(()); };
    let Some(handoff_id) = handoff.stream.lock().await.active_handoff.clone() else { return Ok(()); };
    let text = take_bytes_at_char_boundary(text, REALTIME_REASONING_STATUS_MAX_BYTES);
    handoff.output_tx.send(RealtimeOutbound::QuietReasoningStatus {
        handoff_id,
        text: format!("[STATUS] {text}"),
    }).await
}
```

而 `RealtimeOutbound`（L482-516）把「静默状态」与「要念的东西」分成不同变体，并给后者都挂上 phase：

```rust
enum RealtimeOutbound {
    QuietReasoningStatus { handoff_id: String, text: String },
    StandaloneHandoff { text: String, phase: Option<MessagePhase> },
    StandaloneSpeech { text: String },
    HandoffUpdate { handoff_id: String, text: String, phase: Option<MessagePhase> },
    HandoffAppend { handoff_id: String, text: String, phase: Option<MessagePhase> },
    CompletedHandoff { handoff_id: String, text: String, phase: Option<MessagePhase> },
    HandoffCompleteAck { handoff_id: String },
}
```

**最强的一条证据**在同文件 L3337-3340（V1 事件解析器分支）：

```rust
match handoff_output {
    RealtimeOutbound::QuietReasoningStatus { .. } => Ok(()),
```

即：**reasoning 状态在 V1 通道里被直接丢弃，绝不进入朗读**；而在 `FramelessBidi` 通道里以 `[STATUS] ` 前缀、≤256 字节的形式送入（供上层的状态显示）。

**可借鉴之处**：Lysmor 可以直接抄这个三段式——`quiet`（状态，可显示不可念，限长截断）/ `speech`（可念，无 phase 也要念）/ `handoff`（可念且必须标 phase：commentary 还是 final）。限长截断（`take_bytes_at_char_boundary`，保证不切坏 UTF-8）对中文尤其重要：Lysmor 若是按字节截断会把汉字切坏。

**不能照搬**：Codex 的 quiet 通道只在 `backend_reasoning_status=true && !client_managed_handoffs && parser==FramelessBidi` 时启用——它是**服务端/传输协议**决定的（OpenAI realtime 后端的私有通道），Lysmor 没有这个后端，只能在自己的 WebSocket 上模拟。另外 `[STATUS]` 是给模型读的文本标记，不是给用户看的 UI 字段；Lysmor 不该把 `[STATUS]` 这种串泄露到 UI。

### 1.4 核心机制 D：`RealtimeHandoffMode { Start, Steer }` —— 插话的二选一

`codex-rs/protocol/src/realtime.rs` L76-82：

```rust
pub enum RealtimeHandoffMode {
    Start,
    Steer,
}
```

配合同文件 `TurnInputAccepted` 的注释（L60-67）：**「Durable acceptance of the exact bounded input used by an agent turn」**——语音转写交给 agent 的那一刻，要**持久化记录**这次投递用的是 `Start` 还是 `Steer`、以及 source event ids 与最终的 input。

→ 这直接回答了 Lysmor 的核心缺陷：现在只有两条路（`submit()` 走 next-turn 排队 / `cancel()` 作废整轮），而 Codex 的答案是第三条也是**默认**的一条：`Steer`（把话插进当前轮，同一轮继续）。DSH 0.3.0-rc.2 本身就有 `agent.steer(msg)`（next-step 收件箱，同一轮继续），所以 Lysmor 缺的不是宿主能力，而是**插件层的策略与状态记录**。

### 1.5 对 Lysmor 的具体启示

| 落点 | 改法 | 依据 |
| --- | --- | --- |
| `bridge.js` | 把 DSH 事件映射成 `{ channel, phase, text }` 三元组：`channel ∈ {quiet, commentary, final, tool}`；`phase` 直接对应 commentary/final。不要在下游靠启发式猜。 | §1.1、§1.3 |
| `index.js`（`markWorkTurn`） | 去掉「出现 tool-call 就整轮静音」。改为：tool-call 只**创建一个 activity group 的 call 槽位**，语音层不念；有 commentary 就念 commentary；没有就念一行 quiet 状态。 | §1.2 |
| `voice.js` | 只订阅 `channel ∈ {commentary, final}`；`quiet` 只推给 UI 状态条，并做 **UTF-8 安全截断**（照 `take_bytes_at_char_boundary` 的思路按字符边界截）。 | §1.3 |
| 插话策略 | 新增 `interjection → agent.steer()` 作为默认路径；`followup` 仅在「与当前工作无关/用户明说要换个话题」时用；**彻底去掉 `agent.cancel()` 这条 barge-in 路径**。 | §1.4 |
| 状态记录 | 每次插话落一条 `{handoff_id, mode: start\|steer, source_event_ids, input}`，便于事后诊断「这句话为什么插进去了/为什么排到下一轮」。 | §1.4 |

---
## 2. openai/openai-cookbook —— tool preamble（commentary 通道）与「先 commentary 后 analysis」的时序规则

- **GitHub**：https://github.com/openai/openai-cookbook （`main`；`pushed_at` = 2026-12-16T22:13:06Z，license MIT，未归档）
- **证据级别**：**B+（官方文档，一手的模型行为规范）**，非代码。读的是两个 notebook 的**原始 ipynb JSON**（不是渲染后的 Markdown），所以下引行号是 **ipynb 源码的行号**，不是文档章节行号：
  - `examples/gpt-5/gpt-5_prompting_guide.ipynb`
  - `examples/gpt-5/gpt-5-1_prompting_guide.ipynb`
  - 另核对了 `examples/gpt-5/gpt-5-2_prompting_guide.ipynb`（其中 commentary/preamble 关键词命中 0 次，故不引用）。
- **注意**：这是「对模型行为的官方规范」，不是某个产品的实现。它的价值在于**给出了一套被 OpenAI 自己训练进模型的分层约定**，Lysmor 可以直接把同一套约定写进 persona/system prompt。

### 2.1 核心机制 A：Tool preambles —— 模型被训练成「边干边说」

`gpt-5_prompting_guide.ipynb` 原始 JSON L83-96：

```
"### Tool preambles\n"
"We recognize that on agentic trajectories monitored by users, intermittent model updates on what it's doing with its tool calls and why can provide for a much better interactive user experience - the longer the rollout, the bigger the difference these updates make. To this end, GPT-5 is trained to provide clear upfront plans and consistent progress updates via “tool preamble” messages. \n"
"You can steer the frequency, style, and content of tool preambles in your prompt—from detailed explanations of every single tool call to a brief upfront plan and everything in between. This is an example of a high-quality preamble prompt:\n"
```

它给的 prompt 模板（L89-93）：

```
<tool_preambles>
- Always begin by rephrasing the user's goal in a friendly, clear, and concise manner, before calling any tools.
- Then, immediately outline a structured plan detailing each logical step you'll follow. - As you execute your file edit(s), narrate each step succinctly and sequentially, marking progress clearly. 
- Finish by summarizing completed work distinctly from your upfront plan.
</tool_preambles>
```

并在总结里把这条列为「agentic 工作流提升表现的要点」之一（L306）：`Requesting thorough and descriptive tool-calling preambles that continually update the user on task progress improves performance in agentic workflows.`

**关键结构证据**（L99-120）：同一份输出里 `reasoning` item 与 `message` item 是**并列的两种 item**：

```
"output": [
  { "id": "rs_...", "type": "reasoning", "summary": [ { "type": "summary_text", "text": "**Determining weather response**\n\nI need to answer..." } ] },
  { "id": "msg_...", "type": "message", "status": "completed",
    "content": [ { "type": "output_text", "text": "I'm going to check a live weather service to get the current conditions in San Francisco..." } ],
    "role": "assistant" },
  { "id": "fc_..." , ... }
```

→ **reasoning 有自己的 item 类型且只暴露 `summary_text`（摘要）**；用户可见文本是另一个 `message` item。这与 §1.2 的 `ReasoningItem.summary_text` 完全同构。

### 2.2 核心机制 B：`<user_updates_spec>` —— 进度播报的**频率与内容**被写成硬规则

`gpt-5-1_prompting_guide.ipynb` L98-127（小节标题 `### Eliciting user updates`）。先给定义（L100）：

> "User updates, also called preambles, are a way for GPT-5.1 to share upfront plans and provide consistent progress updates as assistant messages during a rollout. User updates can be adjusted along four major axes: frequency, verbosity, tone, and content."

然后是可直接抄的节奏规则（L106-124，节选）：

```
<user_updates_spec>
You'll work for stretches with tool calls — it's critical to keep the user updated as you work.
<frequency_and_length>
- Send short updates (1–2 sentences) every few tool calls when there are meaningful changes.
- Post an update at least every 6 execution steps or 8 tool calls (whichever comes first).
- If you expect a longer heads‑down stretch, post a brief heads‑down note with why and when you'll report back; when you resume, summarize what you learned.
- Only the initial plan, plan updates, and final recap can be longer, with multiple bullets and paragraphs
</frequency_and_length>
<content>
- Before the first tool call, give a quick plan with goal, constraints, next steps.
- Always state at least one concrete outcome since the prior update (e.g., “found X”, “confirmed Y”), not just next steps.
- If a longer run occurred (>6 steps or >8 tool calls), start the next update with a 1–2 sentence synthesis and a brief justification for the heads‑down stretch.
- End with a brief recap and any follow-up steps.
</content>
</user_updates_spec>
```

### 2.3 核心机制 C：`<user_update_immediacy>` —— **commentary 必须早于 analysis**

同文件 L129-135：

```
In longer-running model executions, providing a fast initial assistant message can improve perceived latency and user experience. We can achieve this behavior with GPT-5.1 through clear prompting.
<user_update_immediacy>
Always explain what you're doing in a commentary message FIRST, BEFORE sampling an analysis thinking message. This is critical in order to communicate immediately to the user.
</user_update_immediacy>
```

**这是本节最重要的一条**：它把「先说话再思考」定为**通道间的先后约束**——不是因为想说话，而是为了**感知延迟**。对 Lysmor 的语音场景，这条几乎可以原样搬：用户说完话，她要**先在 commentary 通道吐一句「我看到了，我先查一下 X」**，然后才开始 reasoning / tool。这直接解决「她沉默 8 秒用户以为掉线」的体验问题，而且不需要任何额外 LLM 调用（同一次生成里的第一个 commentary 消息）。

### 2.4 可借鉴之处

1. **进度播报不是 UI 装饰，是模型被训练过的能力**。Lysmor 在 persona 里加一段 `<user_updates_spec>`（可大幅简化：语音场景 1 句、最多 20 字、每次工具调用完成就更新），就能让 commentary 自然存在于同一轮输出里——**不用第二个 LLM，不违反单脑原则**。
2. **频率有具体数字可抄**：「每 6 个 execution step 或 8 次 tool call（先到者）至少一次更新」。语音场景应更密（用户在看/听着，沉默 3 秒就慌），但机制相同：**由 step/tool 计数驱动，而不是定时器**。
3. **commentary 先行**（§2.3）是解决感知延迟的正解；比「先 cancel 再重来」便宜得多。
4. **内容要求「至少一个具体成果」**（"found X" 而不是 "working on it"）——这条能直接变成 Lysmor 的 progress 文案规范，避免她念废话。

### 2.5 不能照搬的原因

- 这些是 **prompt 约定**，不是协议强制。模型（尤其非 GPT-5 系）不保证遵守；Codex 因此在 protocol 层加了 `Option<MessagePhase>` 并规定「None 时降级」（见 §1.1）。**Lysmor 不能假设 commentary 一定存在**：必须实现「无 commentary 时的兜底状态行」（例如「正在执行第 N 步」）。
- 「每 6 步/8 tool calls」是为**文本终端**调的；语音场景 8 次工具调用可能已经过了 1 分钟。数字要重调。
- cookbook 是教学材料，不是可依赖的 API；它是「怎么提示模型」，不是「怎么解析事件」。

### 2.6 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| persona / system prompt（`index.js` 注入） | 加 `<tool_preambles>` + `<user_updates_spec>` 的语音精简版：开口第一句先复述用户诉求，然后一句计划；之后每次工具调用结束给一句不超过 20 字的进展；结束给一句结论。 |
| `voice.js` | 依赖 commentary 作为「进度播报」的主要来源；**不要**去念 tool name 或参数。 |
| 感知延迟 | 落实 §2.3：她的**第一段输出必须是 commentary**，即使还没开始调工具。这比任何「思考中…」音效都有效。 |
| progress 文案门槛 | 照 L119：每次更新必须含一个**具体成果**，否则不发。 |

---

## 3. anthropics/claude-agent-sdk-python —— 同一条消息流里用「块类型」分层

- **GitHub**：https://github.com/anthropics/claude-agent-sdk-python （`main`；`pushed_at` = 2026-12-16T23:59:21Z，license MIT，未归档）
- **证据级别**：**A（读源码）**。读了 `src/claude_agent_sdk/types.py`（128 KB，逐段核对行号）。
- **未读/未核实**：`query()` 的实际事件分发实现、`include_partial_messages` 对 `ThinkingBlock` 是否下发的影响（types 里没有找到开关与 thinking 的关联）。

### 3.1 核心机制：`content: list[ContentBlock]` —— 块级多态

`types.py` L1436-1467：

```python
# Content block types
@dataclass
class TextBlock:
    """Text content block."""
    text: str

@dataclass
class ThinkingBlock:
    """Thinking content block."""
    thinking: str
    signature: str

@dataclass
class ToolUseBlock:
    """Tool use content block."""
    id: str
    name: str
    input: dict[str, Any]

@dataclass
class ToolResultBlock:
    """Tool result content block."""
    tool_use_id: str
    content: str | list[dict[str, Any]] | None = None
    is_error: bool | None = None
```

而消息外壳只是把它装起来（L1635-1647）：

```python
@dataclass
class AssistantMessage:
    """Assistant message with content blocks."""
    content: list[ContentBlock]
    model: str
    parent_tool_use_id: str | None = None
    error: AssistantMessageError | None = None
    usage: dict[str, Any] | None = None
    message_id: str | None = None
    stop_reason: str | None = None
    session_id: str | None = None
    uuid: str | None = None
```

另有四类**非内容**消息，构成「消息流里混着元数据」的分层（L1660-1668、L1962-1979、L2025-2030）：

```python
@dataclass
class SystemMessage:
    """System message with metadata.
    For ``subtype == "init"``, ``data`` is the session metadata frame
    """
    subtype: str
    data: dict[str, Any]

@dataclass
class ResultMessage:      # subtype / duration_ms / is_error / num_turns / total_cost_usd / usage / result ...

@dataclass
class StreamEvent:        # 流式增量
    """Stream event for partial message updates during streaming."""
    uuid: str
    session_id: str
    event: dict[str, Any]  # The raw Anthropic API stream event
```

### 3.2 可借鉴之处

1. **把「思考」和「工具」做成块的类型，而不是字段上的布尔**：消费者用 `isinstance(block, ThinkingBlock)` 就能一次性过滤掉思考与工具，永远不需要解析文本前缀。Lysmor 的 `bridge.js` 同理：给每个下行事件一个 `kind`（`thinking | tool_use | tool_result | text | progress`），`voice.js` 只 `switch` 一次。
2. **`ThinkingBlock` 带 `signature`**：说明思考块是**需要原样回传**的不透明载荷（用于多轮里保持思考连续性）。→ Lysmor 应把 reasoning **保留在会话记录里**（不能因为不朗读就丢弃），否则后续 turn 的上下文会缺片段。这与 §1.2 的「reasoning 折叠但不丢」是同一个结论，从两个独立实现得到。
3. **`SystemMessage(subtype, data)` + `ResultMessage`** 示范了「状态与统计走独立消息类型，不混进 assistant 文本」。→ Lysmor 的「进度/状态」应该走自己的消息类型（或 DSH 的自定义事件），**绝不能靠 assistant 文本里塞 `[STATUS]` 之类标记再解析**。

### 3.3 不能照搬的原因

- 这是 **Python SDK 的客户端类型**，不是 wire protocol；`StreamEvent.event` 直接透传 Anthropic 原始事件，意味着分层是**SDK 的封装**，不是协议保证。Lysmor 接的是 DSH 的宿主事件，DSH 没有 `ThinkingBlock` 这种块类型，需要自己在 `bridge.js` 里做归一化。
- `signature` 依赖 Anthropic 的 thinking 校验机制，DeepSeek/DSH 侧没有对应物，不能照抄语义。
- SDK 没有 `TodoWrite`/status 事件（我 grep 全文件无命中）——所以「用 TodoWrite 做进度」不是从 SDK 层能抄到的，得看 Claude Code 本体（闭源，见 §4 的说明）。

### 3.4 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `bridge.js` | 定义并**唯一**负责归一化：`{kind, text, tool?, phase?}`。`kind ∈ {thinking, tool_use, tool_result, text, status}`。下游任何模块不得再解析文本。 |
| 会话记录 | thinking 事件必须**写进转录/记忆**（照 `ThinkingBlock` 保留 signature 的思路），只是不朗读、不进对话流。 |
| 状态通道 | 用独立的 `status` 消息类型表达「正在做第 N 步 / 卡在 X」，不要复用 assistant 文本。 |

---

## 4. anthropics/claude-code —— 状态下沉：状态栏作为独立的「状态汇」

- **GitHub**：https://github.com/anthropics/claude-code （`main`；`pushed_at` = 2026-12-17T00:54:41Z，**license 字段为 null**（`LICENSE.md` 存在但 GitHub 未识别为 SPDX），未归档）
- **证据级别**：**C+（官方文档，非源码）**。⚠️ 重要限定：**该仓库不含 Claude Code 实现源码**。我用 `api.github.com/repos/anthropics/claude-code/contents/` 核对了根目录，只有 `.claude-plugin/`、`.claude/`、`examples/`、`plugins/`、`Script/`、`mods/`、`scripts/`、`CHANGELOG.md`、`LICENSE.md`、`README.md` 等，**没有 CLI 本体代码**。因此本节只依据官方文档页，且明确标注为文档级证据。
  - 文档：https://docs.claude.com/en/docs/claude-code/statusline（读全文 HTML 并抽文本）
  - 文档索引：https://docs.claude.com/llms.txt （用于确认页面存在与页面结构）
- **未核实**：TodoWrite 的计划清单在 UI 上如何渲染、thinking 行在终端里如何折叠/展开、hooks 对展示的影响——**没有源码可读，也没有找到包含这些细节的官方页面，故不写结论**（已列入文末「未核实清单」）。

### 4.1 核心机制：状态栏是一个**独立于转录流**的汇，输入是结构化 JSON

文档原文（statusline 页「How status lines work」之前的定义段）：

> "The status line is a customizable bar at the bottom of Claude Code that runs any shell script you configure. **It receives JSON session data on stdin and displays whatever your script prints**, giving you a persistent, at-a-glance view of context usage, costs, git status, or anything else you want to track."

> "The status line renders in **its own row above the built-in footer badges** and doesn't replace them."

它收到的 JSON 结构（文档「Full JSON schema」段，字段逐个核对）：

```json
{
  "cwd": "/current/working/directory",
  "session_id": "abc123...",
  "session_name": "my-session",
  "prompt_id": "550e8400-e29b-41d4-a716-446655440000",
  "transcript_path": "/path/to/transcript.jsonl",
  "model": { "id": "claude-opus-5-5", "display_name": "Opus" },
  "workspace": { "current_dir": "...", "project_dir": "...", "added_dirs": [] },
  "cost": { "total_cost_usd": ..., "total_duration_ms": ..., "total_lines_added": ..., "total_lines_removed": ... },
  "context_window": { "total_input_tokens": ..., "context_window_size": ..., "used_percentage": ..., "remaining_percentage": ... }
}
```

字段清单在文档「Available data」段逐条列出（`model.display_name`、`cost.total_cost_usd`、`context_window.used_percentage`、`session_id`、`transcript_path`、`worktree.*`、`prompt_cache`、`rate_limits.spend_limit.*` 等）。

### 4.2 可借鉴之处（这是本节的核心价值）

1. **「进度/状态」是一个与对话流**不同**的通道，有自己的渲染位置（一独立行）和自己的数据契约（JSON stdin）。** 这正是 Lysmor 该有的形状：`voice.js` 念的是对话流（commentary/final），而「第 3 步 / 正在跑测试 / 上下文 62%」这类东西进**状态区**——UI 上有位置，语音上**默认不念**，只在用户问「你在干嘛」时按需口述。
2. **状态数据是「会话事实」而不是「模型措辞」**：`used_percentage`、`total_duration_ms`、`total_lines_added` 都是宿主可精确计算的数字。→ Lysmor 的进度条应优先用**DSH 宿主提供的事实**（当前 step、工具名、已用时、token），而不是让模型自己描述——**模型措辞会幻觉，宿主计数不会**。
3. **`transcript_path`**：文档把「转录文件路径」作为一等字段暴露给状态脚本，意味着状态展示方可以自己去读转录做二次渲染。→ Lysmor 的 UI 可以直接读 DSH 转录 JSONL 来做「折叠后的时间线」，而不必让插件把每条事件都转成 UI 消息。

### 4.3 不能照搬的原因

- 状态栏是 **shell 脚本 + stdin JSON** 的进程外扩展点，Claude Code 为此付出「每次更新起一个进程」的代价；Lysmor 是浏览器内的插件，应该用事件推送而不是起进程。
- 闭源：**无法核实**它内部如何决定「哪些 thinking 行显示、哪些折叠」，因此本节的机制只能作为**形态参考**，不能作为实现参考。
- 它的状态栏是**单行/多行文本**，不是富 UI；Lysmor 需要的是可折叠的 activity 卡片（§1.2 更合适）。

### 4.4 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `client.js` / 通话界面 | 新增一个**状态区**（通话界面顶部或头像旁），数据源 = DSH 宿主事实 `{step, toolName, elapsedMs, contextPct}`；该区**永不进语音**。 |
| `voice.js` | 明确三档：`speak`（commentary/final）、`status-only`（工具与 reasoning）、`silent`（心跳/内部事件）。当前代码只有「静音/朗读」两档，这是缺口。 |
| 按需口述 | 用户问「你在做什么」→ 把当前 `status` 区内容用一句模板念出来（模板化，不额外调 LLM）。 |

---
## 5. anomalyco/opencode（原 sst/opencode）—— 消息 part 的 tagged union + `System.description` 的「双文本」

- **GitHub**：https://github.com/anomalyco/opencode （**注意**：`sst/opencode` 现在 302 到 `anomalyco/opencode`；默认分支是 **`dev`** 不是 `main`）。`pushed_at` = 2026-12-17T03:12:25Z，license MIT，未归档。
- **证据级别**：**A（读源码）**，读到 schema 定义层。
  - `packages/schema/src/session-message.ts`（14117 B）
  - `packages/schema/src/session-inbox.ts`（4692 B）
  - 入口链路核对：`packages/core/src/session/message.ts`（116 B，只有两行 `export * as SessionMessage from "@opencode/schema/session-message"` / `export *`，说明 part 的真实定义在 schema 包）。
- **未核实**：TUI 侧如何折叠/展开 reasoning 与 tool（仓库已重构为 `packages/tui/src/{app.tsx,routes,feature-plugins}`，我没能在时间预算内定位到具体渲染文件，**不写结论**）。

### 5.1 核心机制 A：assistant 内容是 `text | reasoning | tool` 的 tagged union

`session-message.ts` L175-212：

```ts
export const AssistantTool = Schema.Struct({
  type: Schema.tag("tool"),
  id: Schema.String,
  name: Schema.String,
  executed: Schema.Boolean.pipe(optional),
  native: Native.pipe(optional),
  state: ToolState,
  time: Schema.Struct({ created: ..., ran: ..., completed: ... }),
})

export const AssistantText = Schema.Struct({
  type: Schema.tag("text"),
  text: Schema.String,
  native: Native.pipe(optional),
})

export const AssistantReasoning = Schema.Struct({
  type: Schema.tag("reasoning"),
  text: Schema.String,
  native: Native.pipe(optional),
  time: Schema.Struct({ created: DateTimeUtcFromMillis, completed: DateTimeUtcFromMillis.pipe(optional) }).pipe(optional),
})

export const AssistantContent = Schema.Union([AssistantText, AssistantReasoning, AssistantTool]).pipe(
  Schema.toTaggedUnion("type"),
)
```

而 `ToolState`（L168-173）自己又是一个按 `status` 分派的 union：

```ts
export const ToolState = Schema.Union([ToolStateStreaming, ToolStateRunning, ToolStateCompleted, ToolStateError]).pipe(
  Schema.toTaggedUnion("status"),
)
```

其中 `ToolStateStreaming` 带 `input: Schema.String`（还在流式拼参数）、`ToolStateRunning` 带 `metadata`（进度信息）、`Completed/Error` 带 `content`。

**可借鉴之处**：
1. **`reasoning` 是 assistant 内容里的一等 part**，与 `text` 平级、有自己的 `time.created/completed`——这使「thinking 持续了多久」成为可测量的事实（正好可以驱动 Lysmor 的「她正在思考」状态时长，而不用模型自述）。
2. **tool 的 `status` 是状态机而不是布尔**：`streaming → running → completed|error`。→ Lysmor 的进度提示可以直接由这个状态机驱动（「正在准备参数」/「正在执行」/「完成」），不需要额外事件。

### 5.2 核心机制 B：`System.text` 与 `System.description` —— 双文本

同文件 L104-112：

```ts
export const System = Schema.Struct({
  ...Base,
  type: Schema.tag("system"),
  /** The model-facing update text, frozen at emit time. */
  text: Schema.String,
  /** A short human-readable summary for transcript display. */
  description: Schema.String.pipe(optional),
})
```

`Synthetic`（L96-102）同样有 `text` + `description`。

**这是本节最有价值的一条**：opencode 在 schema 层就承认「给模型看的文本」和「给人看的摘要」是**两个字段**，而不是让 UI 去截断/改写模型文本。→ 对应 Lysmor 当前的一个隐患：`turn-stopping` 时把「最后一条 assistant 消息」整条拿去念，而那条消息是**写给模型/用户两用的**；正确做法是让宿主/插件产出**独立的 `description`** 作为状态行与语音摘要。

### 5.3 核心机制 C（与插话主题直接相关）：`Delivery = steer | queue`，且**默认 steer**

`session-inbox.ts` L11-15：

```ts
export const Delivery = Schema.Literals(["steer", "queue"]).annotate({
  identifier: "Session.Inbox.Delivery",
  description:
    "steer delivers before the agent's next model call, even mid-work. queue waits until the agent finishes its current work, then delivers one queued item at a time. Sending defaults to steer.",
})
```

inbox 的 item 是 `user | synthetic | compaction | move`，每个都带 `delivery`（L60-70 附近的 `UserItem`/`SyntheticItem`/... 每个 `Schema.Struct({..., delivery: Delivery})`）。

→ **这是一条可以直接引用的行业默认值**：一个成熟编码 agent 的「发送」语义**默认是 steer（插进当前工作）**，queue 才需要显式选择。Lysmor 现在的 `inputActions.submit()` 写死 queue，与这个默认值正好相反。

### 5.4 不能照搬的原因

- 用 **Effect Schema + tagged union** 建模，类型安全很强，但需要重写 DSH 事件的序列化层；Lysmor 是 JS 插件，只能在内存里做等价归一化。
- `native` 字段是**按 provider 回放的原始数据**，Lysmor 没有多 provider 回放需求。
- 上面 `Delivery` 属于 inbox 的**写入语义**，与 DSH 的 `steer/followup/inject` 不是一一对应（opencode 的 steer 是「下一次模型调用前」，DSH 的 steer 是「下一个 step 边界」），语义接近但不能假设完全相同——**这一点需要 Lysmor 实测 DSH steer 的消费时机**（我未核实 DSH 侧实现细节）。

### 5.5 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `bridge.js` | 输出 `{type: "text"\|"reasoning"\|"tool", ...}` 的带 tag 结构（等价于 `AssistantContent`）；tool 带 `status: streaming\|running\|completed\|error`。 |
| 状态行 | **新增 `description` 字段**：每条 assistant 消息除了原文，由插件算一句 ≤20 字的人话摘要（用于语音进度与 UI 状态），**不要把原文截断当摘要**。 |
| 插话 | 把 `delivery: "steer"` 设为默认，`queue` 需要显式理由（例如用户在讲无关话题）。 |

---
## 6. ag-ui-protocol/ag-ui —— 事件协议层：reasoning / activity / text 三套独立消息流

- **GitHub**：https://github.com/ag-ui-protocol/ag-ui （`main`；`pushed_at` = 2026-12-16T08:48:20Z，license MIT，未归档）
- **证据级别**：**B（官方协议文档，一手）**。读了 ADR/概念文档页全文（HTML→文本），未读 SDK 源码。
  - https://docs.ag-ui.com/concepts/events （「Events」概念页，事件类型与语义的权威定义）
  - 该页首部标注「Event Types Overview / Reasoning Events / Activity Events」，并明确有 `Thinking Events (Deprecated)` 与新的 `Reasoning Events` 并存——说明协议层经历过「thinking → reasoning」的迁移。
- **未核实**：SDK 的实现细节（TS/Python）、`Reasoning` 专页、各 SDK 的前端渲染（是否需要额外开关）——未读。

### 6.1 核心机制 A：事件分类本身就是一套「通道」

文档「Event Types Overview」的表格（原文）：

```
| Category            | Description                                     |
| Lifecycle Events    | Monitor the progression of agent runs           |
| Text Message Events | Handle streaming textual content                |
| Tool Call Events    | Manage tool executions by agents                |
| State Management    | Synchronize state between agents and UI         |
| Activity Events     | Represent ongoing activity progress             |
| Subagent Events     | Track subagents and attribute their output      |
| Special Events      | Support custom functionality                    |
| Draft Events        | Proposed events under development               |
```

→ **`Text Message` / `Tool Call` / `Reasoning` / `Activity` 是四套并行的流**，各有自己的 Start/Content/End 三连（或 Snapshot/Delta）。前端要「不展示思考」只需不订阅 Reasoning 通道——**不需要过滤文本**。

### 6.2 核心机制 B：`ReasoningMessage*` —— 仅暴露摘要，不给原始 CoT

文档「Reasoning Events」节开头的原文：

> "Reasoning events support LLM reasoning visibility and continuity, enabling chain-of-thought reasoning **while maintaining privacy**. These events allow agents to surface **reasoning signals (e.g., summaries)** and support **encrypted reasoning items for state carry-over across turns**—especially under `store:false` or zero data retention policies—**without exposing raw chain-of-thought**."

事件形状：

```
ReasoningStart             { messageId }
ReasoningMessageStart      { messageId, role: "reasoning" }
ReasoningMessageContent    { messageId, delta }   // 多个 delta 拼接
ReasoningMessageEnd        { messageId }
ReasoningMessageChunk      { messageId, delta }   // 第一个 chunk 隐式 start，空 delta 或下一条非 reasoning 事件隐式 close
ReasoningEncryptedValue    // 加密的 reasoning item，用于跨轮状态携带
```

`ReasoningMessageStart` 的说明原文：`This message will contain the visible portion of the agent's reasoning that should be displayed to users (e.g., a summary or partial chain-of-thought).`

**可借鉴之处**：
1. **「可见的思考」和「原始 CoT」是两个东西**：协议里流转的是「summary / partial CoT」，原始 CoT 只以**加密 item** 形式用于状态续传。→ Lysmor 若要在 UI 里给用户看「她正在想什么」，应只展示 **reasoning 摘要**（DSH 的 reasoning delta 是否可安全展示需另行判断），**并且绝不能把 reasoning 送进 TTS**。
2. **reasoning 是一套独立 messageId 空间**（下一节的 activity 也如此）——不允许与 text 复用 id。→ Lysmor 的事件 id 要按 channel 分域，避免「思考片段被当成正文结尾」这类串流 bug。

### 6.3 核心机制 C：`ActivitySnapshot` / `ActivityDelta` —— 进度是**结构化状态**，不是文本

文档「Activity Events」节（原文摘录）：

> "**ActivitySnapshot** Delivers a complete snapshot of an activity message."
> - `messageId` — Identifier for the `ActivityMessage` this event updates
> - `activityType` — Activity discriminator (for example `"PLAN"`, `"SEARCH"`)
> - `content` — **Structured JSON payload representing the full activity state**
> - `replace` — Optional. Defaults to `true`. When `false`, ignore the snapshot if the message already exists

> "**ActivityDelta** Applies incremental updates to an existing activity using **JSON Patch** operations."
> - `patch` — Array of **RFC 6902 JSON Patch** operations to apply to the activity data
> - "Activity deltas should be applied in order to the previously synchronized activity content. If an application detects divergence, it can request or emit a fresh `ActivitySnapshot` to resynchronize."

以及一条**关键的 id 规则**（文档在 Activity 节前后的说明）：

> "(messageId) **must not be reused by a text or reasoning message, and vice versa.** Those carry different shapes of `content` — **a structured object for activity, a string for text and reasoning** — so a shared id has no coherent meaning."

**这是「状态下沉为进度提示」最完整的协议级答案**：
- 进度不是「assistant 文本里的一行」也不是「另一条 assistant 消息」，而是一个**独立的 `ActivityMessage`**，内容是**结构化 JSON**（`activityType` 如 `PLAN`/`SEARCH`，`content` 是该活动的状态对象）；
- 用 snapshot（全量）+ delta（RFC 6902 patch，可乱序检测、可重新同步）维护；
- 与 text/reasoning **id 空间隔离**，所以进度更新永远不会被误认为「她又说了句话」。

→ Lysmor 可以直接映射：`activityType: "TOOL" | "PLAN" | "SEARCH"`，`content: {tool, status, elapsedMs}`；语音层**永不订阅** Activity 通道，UI 只渲染它。

### 6.4 不能照搬的原因

- AG-UI 是**前后端之间的 wire protocol**，要求 agent 端按此协议发事件；DSH 宿主的原生事件不是 AG-UI 格式，Lysmor 若引入它需要写一层 adapter（`bridge.js` 的职责），收益是「标准化的通道语义」，成本是「多一层映射」。**不建议为 Lysmor 引入整个 AG-UI**，建议只**借概念**。
- `ActivityDelta` 用 JSON Patch（RFC 6902）表达增量，对单机插件而言过重；Lysmor 直接推全量小对象（几十字节）即可。
- `ReasoningEncryptedValue` 依赖 provider 的加密 thinking item，DSH/DeepSeek 无对应物。
- 协议文档未说明各 SDK 前端**默认**是否展示 reasoning/activity；「默认隐藏」需要 Lysmor 自己保证（我未核实 SDK 默认行为）。

### 6.5 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `bridge.js` | 把 DSH 下行事件归到四条通道：`text` / `reasoning` / `tool` / `activity`，各自独立 id 空间。 |
| `client.js` 通话界面 | activity 通道渲染成**结构化进度组件**（`{activityType, content}`），不是一段文字；默认只显示摘要行。 |
| `voice.js` | 订阅白名单：仅 `text`（且需按 §1.1 的 phase 再筛）；`reasoning`/`tool`/`activity` **一律不订阅**。这与现在「见 tool-call 就整轮静音」相比，从「全静音」变成「只念该念的」。 |
| 进度数据模型 | 采用「snapshot + 有则更新的 delta」思路；Lysmor 因是本地单机，用 snapshot 即可，但要**保证 activity 与 text 的 id 不混用**。 |

---
## 7. google-gemini/gemini-cli —— 思考默认关闭 + 状态下沉到窗口标题

- **GitHub**：https://github.com/google-gemini/gemini-cli （`main`；`pushed_at` = 2026-12-17T01:16:32Z，license Apache-2.0，未归档）
- **证据级别**：**A−（读源码，但只读了配置/schema 层，未读渲染层）**。
  - `packages/cli/src/config/settingsSchema.ts`（123115 B）——逐行 grep `thought`，只命中 2 处（见下）。
- **未核实**：thought summary 的实际生成与渲染路径（`includeThoughts` / `ThoughtSummary` 之类）、工具调用在 TUI 里如何折叠。**我只核实了「配置项与默认值」，没有核实「渲染实现」**，故本节结论限定在配置/默认行为层。

### 7.1 核心机制 A：思考行内展示默认 **off**

`settingsSchema.ts` L560-572：

```ts
inlineThinkingMode: {
  type: 'enum',
  label: 'Inline Thinking',
  category: 'UI',
  requiresRestart: false,
  default: 'off',
  description: 'Display model thinking inline: off or full.',
  showInDialog: true,
  options: [
    { value: 'off', label: 'Off' },
    { value: 'full', label: 'Full' },
  ],
},
```

→ **默认 `off`**：一个主流终端 agent 的默认姿态是「**不把思考混进正文**」，要看必须显式开。这与 Lysmor 想要的「不展示她的思考」一致，但它给的是「用户可选开」的**产品化**答案，而不是硬编码屏蔽。

### 7.2 核心机制 B：`showStatusInTitle` + `dynamicWindowTitle` —— 状态区在标题栏

同文件 L573-592：

```ts
showStatusInTitle: {
  type: 'boolean',
  label: 'Show Thoughts in Title',
  category: 'UI',
  requiresRestart: false,
  default: false,
  description:
    'Show Gemini CLI model thoughts in the terminal window title during the working phase',
  showInDialog: true,
},
dynamicWindowTitle: {
  type: 'boolean',
  label: 'Dynamic Window Title',
  category: 'UI',
  requiresRestart: false,
  default: true,
  description:
    'Update the terminal window title with current status icons (Ready: ◇, Action Required: ✋, Working: ✦)',
  showInDialog: true,
},
```

→ 两条互补的「状态下沉」设计：
1. **默认开**（`dynamicWindowTitle: true`）：标题栏显示**状态图标**——`◇ Ready` / `✋ Action Required` / `✦ Working`。这是「用极小的视觉预算表达状态」的范式：三个状态，不需要文字，不占正文。
2. **默认关**（`showStatusInTitle: false`）：若用户想看「思考」，可以让**思考进标题栏**而不是进正文——即「thinking 的最高展示级别是一个瞬时状态行，而不是一段可滚动的正文」。

### 7.3 可借鉴之处

- **「状态」与「思考」可以有独立的展示位置，而且这个位置最好是「不是正文的地方」**（标题栏/状态栏/头像旁）。→ Lysmor 通话界面的正确形状：她说话时头像旁一个 `✦ 工作中 / ✋ 需要你确认 / ◇ 待命` 的状态图标（默认开），而不是在对话流里插一行「正在思考…」。
- **默认值即产品立场**：gemini-cli 把「思考进正文」默认关掉、把「状态图标」默认打开。Lysmor 应照此设定默认：reasoning **永不**进语音，**默认也不**进对话流；状态图标默认开。

### 7.4 不能照搬的原因

- 终端标题栏是**进程级**的唯一 UI 槽位，浏览器插件没有等价物；Lysmor 需自建状态区（见 §4.4）。
- 这是 **TUI 的配置项**，与语音场景无关；`inlineThinkingMode` 的 `full` 模式在通话中会造成「念思考」的风险，Lysmor 不该提供等价开关（或必须与语音通道解耦）。
- 我**没有**核实 gemini-cli 是否对 thought summary 做了裁剪/摘要（例如只取第一句），所以「它怎么把长思考压成一行」这一点不能引用。

### 7.5 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `client.js` 通话界面 | 三态状态图标（`working` / `needs-input` / `idle`），默认开；状态变化用图标 + 微动效，不用文本插进对话流。 |
| 设置项 | 若一定要给「看思考」的开关，让它只影响 **UI 的折叠面板**，**永远不影响语音通道**（两条通道彻底解耦）。 |
| 默认值 | reasoning 默认不进对话流/不进语音；这与 gemini-cli 的 `off` 默认一致。 |

---

## 8. OpenHands（OpenHands/OpenHands）—— 把 thinking 从消息气泡里剥出来，并把工具折叠成组

- **GitHub**：https://github.com/OpenHands/OpenHands （**注意**：`All-Hands-AI/OpenHands` 现在 302 到 `OpenHands/OpenHands`）。`pushed_at` = 2026-12-17T02:09:08Z，license MIT，未归档。
- **证据级别**：**A（读源码）**。
  - `src/components/conversation-events/chat/event-thought-helpers.ts`（4654 B，全读）
  - `src/components/conversation-events/chat/messages.tsx`（59255 B / 1313 行，按关键词逐处核对行号）
- **注意**：仓库已重构为 V1 布局，旧的 `frontend/src/utils/handle-event-for-ui.ts` 路径**已取不到**（raw 返回挑战页/失败）。我改用新路径 `src/components/conversation-events/chat/*`，这些是核实过的。

### 8.1 核心机制 A：`splitInlineThink` —— 把内联 thinking 从消息正文里**剥出来**

`event-thought-helpers.ts` L58-95：

```ts
/**
 * Splits a leading `<think>…</think>` reasoning block out of assistant content
 * so it renders in the collapsible thinking section, not the message bubble.
 * Some models stream reasoning inline instead of via `reasoning_content`.
 *
 * Conservative to avoid mangling normal messages: only a `<think>` at the very
 * start is touched (later occurrences, e.g. quoted in docs, stay verbatim),
 * only the first block is peeled, and an unclosed leading `<think>` is reasoning
 * only while `streaming` — in a finalized message it's literal output.
 */
export const splitInlineThink = (
  content: string,
  options?: { streaming?: boolean },
): { reasoning: string; message: string } => {
  const OPEN = "<think>";
  const CLOSE = "</think>";
  // Only a <think> at the very start is reasoning.
  const leading = content.replace(/^\s+/, "");
  if (!leading.startsWith(OPEN)) {
    return { reasoning: "", message: content };
  }
  const afterOpen = leading.slice(OPEN.length);
  const close = afterOpen.indexOf(CLOSE);
  if (close === -1) {
    // Unclosed: reasoning-in-progress while streaming, else literal output.
    return options?.streaming
      ? { reasoning: afterOpen.trim(), message: "" }
      : { reasoning: "", message: content };
  }
  return {
    reasoning: afterOpen.slice(0, close).trim(),
    message: afterOpen.slice(close + CLOSE.length).trim(),
  };
};
```

**这是整篇调研里与 Lysmor 当前缺陷最贴近的一段代码。** Lysmor 现在的 `turn-stopping` 是「取最后一条 assistant 消息整条念」——若那条消息里混了 `<think>`/reasoning 前缀，就会被念出来。`splitInlineThink` 给出了一套**保守的剥离规则**：
- 只有在**开头**的 `<think>` 才算思考（引用的例子不动）；
- 只剥**第一个**块；
- **未闭合**的 `<think>`：流式时算思考，**定稿后算字面输出**（避免把用户的正常内容误吞）。

### 8.2 核心机制 B：两种 provider 形状归一化

同文件 L31-53：

```ts
/**
 * Extracts extended thinking / reasoning content from an `ActionEvent`.
 *
 * Prefers `reasoning_content` (a plain string produced by many reasoning
 * models). Falls back to the text from `thinking_blocks` (Anthropic
 * extended thinking). Returns an empty string when neither is available.
 */
export const getReasoningContent = (
  action: Partial<Pick<ActionEvent, "reasoning_content" | "thinking_blocks">>,
): string => {
  if (action.reasoning_content) return action.reasoning_content;
  if (action.thinking_blocks?.length) {
    return action.thinking_blocks
      .filter((b): b is ThinkingBlock => b.type === "thinking")
      .map((b) => b.thinking)
      .join("\n\n");
  }
  return "";
};
```

→ 「思考」在真实系统里有**至少两种承载形状**（字符串 / 结构化块数组）。Lysmor 在 `bridge.js` 归一化时必须同时处理：DSH 的 reasoning delta 是**流式增量字符串**，需要拼接后才能成为一段。

### 8.3 核心机制 C：工具调用折叠成组 + 「渲染为空」的事件

`messages.tsx` L318-323（原文注释）：

```ts
// Fold consecutive action/observation events into collapsible groups so a
// long sequence of tool calls doesn't dominate the chat scroll. The trailing
// run uses `minSize` 1 while the agent works, so the stage it is on is a
// group from its first step instead of a lone row that later jumps into a
// group.
```

L352-357（原文注释）——**有的事件故意渲染成空**：

```ts
// A planning observation that is not the designated preview for its phase
// renders nothing. In the plain list that is invisible (a null render
// contributes no height), but a virtualized row would reserve an estimate
// for it and leave blank scroll space, so drop those rows on the
// virtualized path only.
```

以及思考的挂载方式（L545-548、L1166-1169）：

```ts
const Reasoning =
  /* ... */ ? ThinkingContent
  : CollapsibleThinking;
// ...
{showThinkingLine && (
  /* ... */ data-testid="live-thinking"
)}
```

→ 三层：`CollapsibleThinking`（折叠）/ `ThinkingContent`（展开）/ `live-thinking`（流式时的实时行）。**思考永远不占「消息气泡」的位置**，只作为可折叠附属物或一行实时状态。

### 8.4 不能照搬的原因

- `splitInlineThink` 针对的是 `<think>` 标签这种**特定模型的内联格式**；DSH 不用这个标签。**要抄的是「保守剥离 + 定稿后不剥」的规则形态**，不是标签本身。
- `messages.tsx` 是 React + 虚拟列表（`shouldVirtualize`/`VIRTUALIZATION_THRESHOLD`）+ 会话分组，Lysmor 的通话界面没有这种量级，不需要虚拟化那套复杂度。
- OpenHands 的 `ActionEvent.thought` 是**随动作一起产生**的（每个 action 带自己的 thought），与 DSH 的 reasoning 是**独立流**不同——Lysmor 的 reasoning 可能跨多个工具调用，不能假设「一段思考属于一个动作」。

### 8.5 对 Lysmor 的启示

| 落点 | 改法 |
| --- | --- |
| `voice.js`（朗读前） | 加一道 `stripReasoning(text)`：若最终消息里混入了 reasoning 片段（DSH 的 reasoning 与 text 若在同一条消息里），**朗读前剥掉**，照 `splitInlineThink` 的保守规则（只在开头、只剥第一段、定稿后不剥）。 |
| `bridge.js` | `getReasoningContent` 式归一化：`reasoning` 可能是增量字符串或块数组，统一拼成一个 `reasoningText`，与 `messageText` **分开存放**。 |
| `client.js` 通话界面 | 思考 = 可折叠（默认折叠）+ 流式时一行 `live-thinking`；工具调用 = 折叠成组，组标题给「几步/在做什么」。 |
| 空渲染 | 允许某些事件「存在但渲染为空」（例如内部 planning 事件），不要为了「有事件就必须有 UI」而硬塞一行。 |

---

## 9.（候选未纳入）cline/cline —— 到截止时间未能核实源码

- **GitHub**：https://github.com/cline/cline （`main`；`pushed_at` = 2026-12-16T20:55:43Z，license Apache-2.0，未归档）
- **尝试过**：
  - `webview-ui/src/components/chat/task-header/FocusChain.tsx`（搜索引擎索引里存在，指向 `github.com/cline/cline/blob/8a6441fd/...`）→ **raw 连续 4 次拉取失败**（ECONNRESET / 挑战页）。
  - `webview-ui/src/components/common/ChecklistRenderer.tsx` → 同样失败。
  - `docs/features/focus-chain.mdx` → 拉取失败；`https://docs.cline.bot/features/focus-chain` → **302/内容为「Using Commands」页**，`llms.txt` 索引里已**没有** focus chain 条目（只有一条无关的 `usage/ide.md`）。
  - `README.md` 可正常拉取（说明不是整站封闭，而是这些具体路径已不存在/被移动）。
- **结论**：**不写机制。** 根据「宁缺毋滥」，本节只记录尝试与失败，不作为证据。若后续需要，可换用 commit-pinned 的 github.com blob 页面或本地 clone 再核。

---
## 10. 综合对比（把「通道分层」的四种做法摆在一起）

| 项目 | 分层发生在哪一层 | 思考怎么被排除 | 工具怎么被压缩 | 进度用什么载体 | 对 Lysmor 的直接价值 |
| --- | --- | --- | --- | --- | --- |
| openai/codex | **协议**（`MessagePhase` + `TurnItem`） | `ReasoningItem` 独立条目，只带 `summary_text`；TUI 里作为 activity detail，**不单独成行** | 折叠进 `ActivityGroup`，预览 3 行 + 「还有 N 行」 | `Commentary` 相的 assistant 消息 + activity group | **最高**：phase 字段、activity group、quiet 通道、`Start/Steer` |
| openai-cookbook | **提示词**（模型行为规范） | 无（它不管隐藏，只管「先说话」） | 无 | tool preamble（commentary）消息 | **高**：一句 prompt 换来「先 commentary 后 analysis」与节奏规则 |
| claude-agent-sdk | **类型**（`ContentBlock` 多态） | `ThinkingBlock` 与 `TextBlock` 同列，消费者自己筛 | `ToolUseBlock` / `ToolResultBlock` 独立块 | `SystemMessage` / `ResultMessage` | **中高**：块级归一化的范式；thinking 需保留（signature） |
| claude-code（文档） | **UI 布局**（状态栏） | 未核实（闭源） | 未核实 | 独立状态行，输入为结构化 JSON 会话事实 | **中**：状态是「宿主事实」而非「模型措辞」 |
| anomalyco/opencode | **schema**（tagged union + 双文本） | `AssistantReasoning` 是内容 part，与 text/tool 并列 | `AssistantTool.state` 是 `streaming→running→completed\|error` 状态机 | `System.text` + `System.description` 双字段 | **高**：`description`（人话摘要）字段；`Delivery` 默认 steer |
| ag-ui | **wire protocol**（事件分类） | `ReasoningMessage*` 独立事件族，只给 summary，不给原始 CoT | `ToolCallStart/Args/End/Result` 独立事件族 | `ActivitySnapshot/Delta`，**结构化 JSON + 独立 id 空间** | **最高（概念）**：`activityType`+`content` 的进度消息模型 |
| gemini-cli | **配置/默认值** | `inlineThinkingMode` 默认 `off` | 未核实 | 标题栏状态图标（`◇/✋/✦`）+ 可选 thoughts-in-title | **中**：默认值与三态图标 |
| OpenHands | **前端渲染** | `splitInlineThink` 从正文剥离 + `CollapsibleThinking` | 连续 action/observation 折叠成组；部分事件渲染为空 | 折叠组标题 + `live-thinking` 实时行 | **高**：朗读前的 `stripReasoning` 与折叠组 |

**四种做法的谱系**（从强到弱）：
1. **协议级**（codex、ag-ui）：通道是**类型/事件族**，前端只做订阅选择，不可能误念。
2. **schema 级**（opencode、claude-agent-sdk）：通道是**内容块的 tag**，消费方 switch。
3. **提示词级**（cookbook）：靠模型自觉产出 commentary，宿主不强制。
4. **渲染级**（OpenHands、claude-code、gemini-cli）：事件里都还在，靠 UI 折叠/状态栏/默认开关来「不展示」。

→ **Lysmor 目前处在最弱一档（渲染级）且做反了**：它在「出现 tool-call」时**整轮静音**（把该念的 commentary 也一起静音），而不是「把不该念的排除掉、该念的保留」。**应当往上走一层到 schema 级**：插件内部就把事件归一化成带 `channel`/`phase` 的结构，语音层只订阅。

---

## 11. 给 Lysmor 的整合设计（落到模块）

### 11.1 一条必须先立的原则：区分「她的话」与「系统状态」

单脑原则的准确表述应是：**凡是「以她第一人称说出的话」必须由 DSH 会话生成**。而「第 3 步 / 正在跑测试 / 需要你确认」这类是**系统状态**，可以由宿主事实 + 固定模板产生，**不冒充她说话**（UI 上标为系统状态，语音上默认不念、仅按需口述）。

这条区分解决了当前设计里的一个隐藏冲突：「不朗读工具调用」如果实现成「静音整轮」，就同时杀掉了她的 commentary（那是她的话）；正确做法是**保留 commentary、排除 reasoning/tool**（工具不发话），并把工具状态放进状态区。

### 11.2 `bridge.js`：唯一的归一化层（对应 §1.1 / §5.1 / §6.1）

```js
// 每条向下游的事件都归一化成这个形状，下游不允许再解析文本
{
  id,                       // 按 channel 分域，避免串流（见 §6.3）
  channel: 'text' | 'reasoning' | 'tool' | 'activity',
  phase: 'commentary' | 'partial' | 'final' | null,   // 仅 channel==='text' 有意义
  text,                     // text/reasoning 的正文（reasoning 为拼接后的完整串）
  tool: { name, status },   // status: streaming|running|completed|error
  activity: { type, content }, // 结构化进度（照 §6.3 的 activityType/content）
  ts,
}
```

要点：
- **reasoning 必须被拼接并保留**（§3.2、§8.2），只是不投给语音；
- `phase` 为 `null` 时按「最保守」处理：**当作 final 只在轮末念，轮内不当 commentary 念**（照 §1.1 的降级契约）；
- `tool.status` 从 DSH 的工具事件映射成四态状态机（§5.1）。

### 11.3 `voice.js`：订阅白名单 + 三道闸（对应 §1.3 / §8.1 / §8.5）

```
订阅：channel === 'text' && (phase === 'commentary' || phase === 'final')
排除：channel ∈ {'reasoning','tool','activity'}  → 一律不订阅（不静音，是不投递）
闸 1：轮内只念 commentary；final 仅在 turn 结束念一次（避免重复）
闸 2：朗读前 stripReasoning() —— 照 OpenHands 的保守规则（只在开头、只剥第一段、定稿后不剥）
闸 3：UTF-8 安全截断（照 codex take_bytes_at_char_boundary 的思路，按字符/码点边界，不按字节）
```

**替代当前的 `markWorkTurn` 全轮静音**：出现 tool-call 时**禁音的是 tool 通道**（本来就没订阅），而不是整轮。轮内若出现 commentary，照常念；若一整天没有 commentary，则保持安静（这是可接受的：安静 ≠ 整轮作废）。

### 11.4 `index.js`：把「状态」注入为进度，而非文本插话（对应 §1.2 / §5.2 / §7.2）

- 维护一个 `activityGroup`：`{ startedAt, calls: [...], lastStatusline }`；
- 每轮开始给 UI 一个 `activity` 更新（`{type:'WORK', content:{step, tool, elapsedMs}}`），**不写进对话流**；
- 轮末产出 `{phase:'final', text}`，若宿主没有给 final，则由**最后一条非空 commentary** 兜底（并标记 `degraded:true` 便于诊断）；
- 状态文案用**模板**（`正在执行第 N 步` / `刚完成 X`），**不复用模型正文**（§5.2 的 `description` 思路）。

### 11.5 `client.js`：三态状态区 + 可折叠思考 + 折叠工具组（对应 §4.1 / §7.2 / §8.3）

- **状态区**（头像旁）：`✦ 工作中` / `✋ 需要你确认` / `◇ 待命`，三态图标，默认开；
- **工具组**：连续工具调用折叠为一行「已完成 3 步」可展开；展开显示每步一行（参照 codex 预览 3 行 + disclosure `还有 N 行`）；
- **思考**：默认**折叠**（不是不显示）——想看的用户可展开；流式时给一行 `live-thinking`（较暗、单行、可自动消失）；
- **对话流**：只放 `channel==='text'` 的消息（commentary 用次级样式，final 用主样式）。

### 11.6 插话路径：默认 steer，而不是 queue 或 cancel（对应 §1.4 / §5.3）

```
用户开口 → ASR 文本
  ├─ 与当前工作相关（默认）：agent.steer(text)   // 同一轮继续，工作不作废
  ├─ 明确切换话题 / 用户说「等下再说」：agent.followup(text)
  └─ 仅记录不打断：agent.inject(text)

朗读中被打断（barge-in）→ 只停止 TTS 播放，**不调 agent.cancel()**
```

**关键改变**：barge-in 的语义从「取消整轮」降级为「静音+继续听」。这是本节最重要的一条工程建议——`agent.cancel()` 会让工作作废，而用户打断朗读的意图通常只是「我要插话」，不是「作废你刚才干的活」。

### 11.7 最小可行改造顺序（建议）

1. **先拆 `markWorkTurn` 的全轮静音**，改成通道白名单（§11.3）——这一步就能消除「中间说明被吞」与「工具被念」两类问题；
2. **加 `bridge.js` 的 `channel`/`phase` 归一化**（§11.2），没有它前一步只能靠猜测文本；
3. **barge-in 去掉 `agent.cancel()`，改 `agent.steer()`**（§11.6）——解决「工作作废」这个最贵的损失；
4. **加状态区**（§11.5），把「她在干什么」从语音/正文挪到状态；
5. 最后再补 commentary 的 prompt 约定（§2.3/§2.6），让「先说话再思考」稳定出现。

---

## 12. 未核实清单（明确没做的事，避免被当成结论）

| # | 项目 | 未核实内容 | 原因 |
| --- | --- | --- | --- |
| 1 | openai/codex | `codex-rs/core/src/session/*` 里 `route_realtime_handoff` 的实现（`Start`/`Steer` 如何决定、何时写 `TurnInputAccepted`） | 文件体量大且分散，时间预算内未读 |
| 2 | openai/codex | `FramelessBidi` 通道下 `[STATUS]` 文本**是否可能被语音朗读** | 只看到它以文本形式送入 sideband；服务端行为不在仓库内 |
| 3 | openai/codex | TUI 是否有配置项控制 reasoning 是否显示（如 `show_raw_agent_reasoning` 之类） | 未定位到该配置定义，**不在文中下结论** |
| 4 | openai/codex | `tui/src/chatwidget.rs`（体量大）里 phase 的具体消费逻辑 | 未读 |
| 5 | openai-cookbook | 引用的 ipynb 行号是**原始 JSON 行号**，不是渲染后章节行号 | 说明已写在 §2 |
| 6 | anthropics/claude-agent-sdk-python | `query()` 的事件分发实现；thinking 是否仅在开某开关时下发 | 只读了 `types.py` |
| 7 | anthropics/claude-code | TodoWrite 计划清单的 UI 渲染、thinking 行折叠/展开、hooks 对展示的影响 | **仓库无实现源码**，官方文档也未检索到相应页面 |
| 8 | anomalyco/opencode | TUI 如何渲染 reasoning/tool（折叠与否） | 仓库重构为 `packages/tui/src/{app.tsx,routes,feature-plugins}`，未能定位渲染文件 |
| 9 | ag-ui | SDK 前端**默认**是否展示 reasoning/activity；`Reasoning` 概念专页 | 只读了 events 概念页 |
| 10 | google-gemini/gemini-cli | thought summary 的生成与渲染路径、工具调用折叠 | 只核实了 `settingsSchema.ts` 的配置项与默认值 |
| 11 | cline/cline | 全部机制 | 目标源码路径 raw 连续失败、docs 路径 302 到无关页面、docs 索引无该条目（见 §9） |
| 12 | DSH 0.3.0-rc.2 | `agent.steer()` 在「下一个 step 边界」的**确切**消费时机、以及它是否会改变当前轮的工具计划 | 本次只做联网调研，未在 DSH 源码/运行态验证 |
| 13 | 全部项目 | 各项目 `pushed_at`/license 取自 GitHub API（2026-12-17 查询）；其中 claude-code 的 license 字段为 `null`（有 `LICENSE.md`，但 GitHub 未识别 SPDX） | API 原样返回 |

**另注**：调研中途 `api.github.com` 触发了未认证速率限制（60 次/小时），部分「目录列举」改为 `raw.githubusercontent.com` 直取具体文件；`raw` 对个别仓库（cline、OpenHands 旧路径）间歇性 ECONNRESET，已在 §9 与上表注明。

---

## 13. 与既有调研的重复说明

- 本文件所属系列另有：`docs/research/ext-2026-12-17/03-realtime.md`（VAD/实时语音类：pipecat-ai/smart-turn、snakers4/silero-vad、vocodedev/vocode-core、TEN-framework、kyutai-labs/delayed-streams-modeling、hexgrad/kokoro、DanielSWolf/rhubarb-lip-sync、Lumonopolis/lipsync-2d）；`docs/research/2026-12-17-realtime-latency.md`（ASR/TTS/实时框架类：whisper_streaming、whisper.cpp、sherpa-onnx、WhisperLiveKit、RealtimeSTT、moonshine、vosk-api、FunASR、piper1-gpl、Kokoro-FastAPI、CosyVoice、Orpheus-TTS、ChatTTS、edge-tts、livekit/agents、speech-to-speech、RealtimeVoiceChat、bolna、openai-realtime-agents、live-api-web-console、vercel/ai、langgraph、openai-agents-python、MCP spec、aiortc、crewAI）。
- **本文件的 8 个条目与上述两份清单无任何重叠**（逐一核对过）。
- **边界说明（唯一需要交叉引用的点）**：`openai/codex` 的实时语音部分（`protocol/src/realtime.rs`、`core/src/realtime_conversation.rs`）与前两份调研里的「实时语音框架」在**表面主题**上相邻，但本文件只取它的**通道/相位/steer** 设计，不涉及其音频传输、VAD、延迟指标；反之，前两份文件也未涉及 codex。若后续要写「实时语音传输」主题，应另起条目并以那两份为上下文，不重复本文 §1.3 的论证。
- 本文 §11 的落地建议里提到的 `agent.steer` / `agent.followup` / `agent.inject` 属于 **DSH 宿主能力**，不在上述任何一份调研的范围内；本文只使用「DSH 0.3.0-rc.2 已有该 API」这一背景前提，未独立验证其语义（见未核实 #12）。

---

## 14. 一句话总结

上游成熟实现的共识是：**「不展示思考」不是靠前端把文本藏起来，而是让思考在协议/类型里就是另一种东西；「进度」不是一句台词，而是一个结构化状态对象；而「用户插话」的默认语义是 steer（插进当前工作），不是排队、更不是取消。** Lysmor 现在恰好在这三件事上都取了相反的默认值。
