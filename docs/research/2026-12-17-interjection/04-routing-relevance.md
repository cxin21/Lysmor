# 04 · 插话相关性判定与路由 + 通话中的对话状态管理 —— 外部项目对照调研
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

- 调研日期：2026-12-17。
- 调研者：子代理 r-route（只做联网调研，**未改 Lysmor 任何代码**，未运行任何被测项目）。
- 范围：如何判定用户一句话属于哪一类（backchannel / 与当前工作相关的指令 / 无关闲聊 / 停止指令 / 进度询问），如何路由到不同处理线，如何给前台快线提供工作进度摘要而不泄露工具细节，以及「边工作边对话」的对话状态机 / 双通道设计。
- 方法：`web_fetch` 抓 GitHub API（元数据）、`raw.githubusercontent.com`（源码）、README；每项标注「我实际读了什么」与行号。所有行号链接指向抓取当刻的默认分支，上游改动后行号会漂移。
- 诚信约定：找不到证据的地方写「未核实」，不用二手描述补空。

## 0. 核实级别总表

| # | 项目 | 最后 push（API） | 许可 | 我实际读了什么 | 级别 |
|---|---|---|---|---|---|
| 1 | `aurelio-labs/semantic-router` | 2026-12-08 | MIT | README + `routers/base.py`、`routers/indexed.py`、`routers/compose.py`、`routers/decision.py`、`route.py`、`calibration.py` | 源码级，未运行 |
| 2 | `RasaHQ/rasa`（3.6.x） | 2026-12-13 | Apache-2.0 | `core/processor.py`、`core/policies/rule_policy.py`、`core/actions/forms.py`、`core/actions/loops.py`、`shared/core/events.py` | 源码级，未运行 |
| 3 | `openinterpreter/openinterpreter` | 2026-12-14 | Apache-2.0 | tree、README、`codex-rs/app-server-protocol/schema/typescript/v2/{TurnSteerParams,NonSteerableTurnKind,QueuedSubmission}.ts`、`app-server/tests/suite/v2/turn_steer.rs`、`app-server/src/request_processors/{turn_processor,thread_input}.rs`、`tui/src/app_server_session/user_message_submission.rs`、`core/src/session/input_queue.rs` | 源码级，未运行 |
| 4 | `OpenVoiceOS/ovos-core`（dev） | 2026-12-14 | Apache-2.0 | `ovos_core/intent_services/` 目录表 + `working_session.py`、`stop_service.py`、`converse_service.py`、`dispatcher.py`、`service.py`（头/关键注释） | 源码级，未运行 |
| 5 | `home-assistant/core`（dev） | 2026-12-17 | Apache-2.0 | `components/conversation/chat_log.py`、`components/conversation/default_agent.py`、`components/conversation/const.py`、`components/conversation/agent_manager.py` | 源码级，未运行 |
| — | 4 个被排除的候选 | — | — | 见 §6（每个都给了排除依据） | 源码/README 级 |

> 本文**没有**第 6 个「采用」的项目：给该路线找的第 6、7 个候选（OpenHands / humanlayer / NeMo-Guardrails / 旧版 open-interpreter）经核实都已改形或改道，见 §6。宁缺毋滥，不用二手描述凑数。

---

## 1. aurelio-labs/semantic-router —— 「这句话属于哪条线」做成可校准的置信度

**① 链接**：https://github.com/aurelio-labs/semantic-router

**② 证据级别**：源码级。读了 `README.md`、`semantic_router/routers/base.py`、`routers/indexed.py`、`routers/compose.py`、`routers/decision.py`、`route.py`、`calibration.py`。未运行，未复现其准确率/延迟。

**③ 核心机制**

- 定位：不去「等 LLM 生成」做决策，而是用相似度在毫秒级决定；README 说明仓库有两条发布线，`main` 是 1.x，围绕 **calibrated confidence / decision models / composable routers** 重建（[README.md:21](https://github.com/aurelio-labs/semantic-router/blob/main/README.md#L21)）。
- **打分与决策分离**：`BaseRouter` 唯一的抽象方法是 `async def _scores(query) -> dict[str, float]`，注释「raw score for every route, higher means more likely」；`probabilistic` 类属性标注「raw scores are already probabilities (system one models)」（[routers/base.py:82-111](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/base.py#L82-L111)）。
- **三层阈值优先级**：单次调用的 `threshold` > 该 route 的 `confidence_threshold` > router 的（[base.py:147-152](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/base.py#L147-L152)、[base.py:165-169](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/base.py#L165-L169)）。
- **「都不是」是一等结果**：`_choose` 先按**原始分**排序（注释：calibration 只表示有多确定，绝不能改变排序），再用校准概率过阈值；全不过线时返回的 `RouteChoice` 仍带 `calibrated` 标记，调用方能区分「没匹配」与「没校准所以不敢信」（[base.py:154-186](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/base.py#L154-L186)）。README 讲得很直白：默认总有 route 胜出，要让它敢说「都不是」，得用没见过的一批标注 query 校准（[README.md:110](https://github.com/aurelio-labs/semantic-router/blob/main/README.md#L110)）；校准后 `confidence_threshold=0.5` 才是真概率（[README.md:124](https://github.com/aurelio-labs/semantic-router/blob/main/README.md#L124)）。
- **校准是单调映射**：`calibration.py` 首行「turn a raw router score into P(route is correct). monotonic, so ranking never changes」，支持 `platt`/`isotonic`（[calibration.py:1-11](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/calibration.py#L1-L11)），`fit()` 要求正负样本都存在（[calibration.py:21-28](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/calibration.py#L21-L28)）。
- **两种路由器**：(a) `IndexedRouter` 把示例话语 embed 进索引，`top_k=5`、`aggregation` 默认 `mean`（支持 `max`/`sum`），可做 `alpha=0.7` 的 dense+sparse 混合（[routers/indexed.py:33-37](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/indexed.py#L33-L37)、[indexed.py:121-137](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/indexed.py#L121-L137)）；(b) `DecisionRouter` 把每条 route 的 `description`（没有则前 5 条示例话语）交给 decision model，一次调用回答一个 choice 问题，默认问题「Which route does the user's message belong to?」（[routers/decision.py:19-52](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/decision.py#L19-L52)）。
- **组合子**：`Chain` = 按顺序试 router，第一个置信度过线的回答；实现上只把前面**没把握**的 query 送去下一个，最后一个无条件回答（[routers/compose.py:14-18](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/compose.py#L14-L18)、[compose.py:55-92](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/compose.py#L55-L92)）。`Merge` = 同时问所有 router，各 route 置信度加权平均（[compose.py:95-99](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/compose.py#L95-L99)）。

**④ 可借鉴**

- route 设计：`backchannel` / `related_instruction` / `unrelated_chat` / `stop` / `status_query` 五条，各带自己的阈值；**必须有「都不是」出口**，不能硬塞进最近的一条。
- **Chain 直接对应快线/慢线**：无模型分类器（词表+相似度）先判，只有它没把握才升级（LLM 判一次或直接交给主人格）。
- **校准**比阈值本身更重要：先攒她真实通话里的标注（说了什么 / 该走哪条线），拟合单调映射，0.5 才有「更可能对而非错」的含义。
- `_choose` 的「先按原始分排序、再用概率过滤」顺序要照抄，避免校准把相关性顺序搞乱。

**⑤ 不能照搬**

- 它是**文本分类库**，没有多轮状态、没有「当前工作在做什么」：route 只有静态话语/描述，DecisionRouter 的 question 是静态 instructions（[decision.py:44-52](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/routers/decision.py#L44-L52)）。判「与当前工作相关」必须把工作上下文喂进去，这层要自己写。
- 依赖 encoder/索引或外部 decision model 服务；通话路径上再加 embedding 模型有冷启动与内存成本。
- 1.x/0.x 双线并存、API 多次变动；1.x 的 `Route` 用 `confidence_threshold`（[route.py](https://github.com/aurelio-labs/semantic-router/blob/main/semantic_router/route.py)），0.x 的字段名我**未核实**。照抄必须 pin 版本。
- 校准需要正负样本，冷启动拿不到；早期只能固定阈值。

**⑥ 对 Lysmor 的启示**

- 在 `voice.js` 之后、`index.js` 之前加一层 `routeUtterance(text, workCtx) -> {route, confidence, calibrated, evidence}`，**只出判决、不产生副作用**，由 `index.js` 分派。
- 阈值三层照抄；她朗读时把 `stop` 的阈值临时下调（emergency override）。
- 先做无模型版：词表 + 与当前工作摘要的实体/关键词重合度 + 句长/疑问句式 → 0–1 分；日志攒够再拟合校准曲线。

---

## 2. RasaHQ/rasa —— 用事件把「长任务被插话」记成 interrupted，而不是作废

**① 链接**：https://github.com/RasaHQ/rasa

**② 证据级别**：源码级。读了 3.6.x 的 `core/processor.py`、`core/policies/rule_policy.py`、`core/actions/forms.py`、`core/actions/loops.py`、`shared/core/events.py`。未运行、未训练。

**③ 核心机制**

- **事件日志驱动，且「一次请求 = 一整轮」**：`MessageProcessor` 持有 `tracker_store` 与 `lock_store`（[core/processor.py:99-103](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L99-L103)）。`handle_message` 是单协程：记消息 → 抽 slot → `await self._run_prediction_loop(...)` → 存 tracker → 若输出通道是 `CollectingOutputChannel` 则一次性返回 `message.output_channel.messages`（[processor.py:152-178](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L152-L178)）。也就是说**调用方要等整轮预测循环跑完才拿到回复**。`lock_store.lock` 在 `processor.py` 里只出现一次，是提醒路径（[processor.py:578-582](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L578-L582)）；`handle_message` 自身不加锁，per-message 的锁在 HTTP 层，**未核实**。
- **预测循环跑到「该听了」为止**：`_run_prediction_loop` 注释「keep taking actions decided by the policy until it chooses to 'listen'」（[processor.py:856-886](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L856-L886)），另有 `max_number_of_predictions` 上限（[processor.py:829-854](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L829-L854)）。
- **长任务 = active loop**：`LoopAction.run` 骨架「未激活则激活 → 未完成则 `do()` → 完成后 `deactivate()`」（[core/actions/loops.py:14-41](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/actions/loops.py#L14-L41)）。form 就是一种 loop。
- **插话是事件，不是取消**：`LoopInterrupted` 类注释「Event added by FormPolicy and RulePolicy. Notifies form action whether or not to validate the user input.」，参数说明「This e.g. happens when a user is within a form, and is de-railing the form-filling by asking FAQs.」「`is_interrupted`: True if the loop execution was interrupted, and ML policies had to take over the last prediction.」（[shared/core/events.py:1820-1846](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/shared/core/events.py#L1820-L1846)）——**是 ML 策略接管「上一次预测」，loop 本身没被销毁**。
- **发射点很精确**：`RulePolicy._rule_prediction(...)` 返回 `PolicyPrediction(..., events=[LoopInterrupted(True)] if returning_from_unhappy_path else [])`（[rule_policy.py:1212-1224](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/policies/rule_policy.py#L1212-L1224)），而 `returning_from_unhappy_path` 由 `_find_action_from_rules` 得出（[rule_policy.py:1182-1208](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/policies/rule_policy.py#L1182-L1208)）。也就是说：**当「从岔路返回」的规则被命中时，才发这个事件**，告诉 form「刚才那句用户在岔路里被消费了，别把它当 slot 输入」。
- **配套特征**：`rule_policy.py` 定义 `LOOP_WAS_INTERRUPTED = "loop_was_interrupted"` 与 `DO_NOT_PREDICT_LOOP_ACTION`，并按「active_loop 之后预测的还是不是 loop 动作」标注（[rule_policy.py:74-75](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/policies/rule_policy.py#L74-L75)、[rule_policy.py:254-281](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/policies/rule_policy.py#L254-L281)）。
- **「本步弃权」原语**：form 在「取了 slot 但一个都没取到、且用户没手动拒绝」时抛 `ActionExecutionRejection`，注释说明目的是「it will allow other policies to predict another action」（[core/actions/forms.py:392-421](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/actions/forms.py#L392-L421)）；`_user_rejected_manually` 检查 validation 事件里的 `ActionExecutionRejected`（[forms.py:300-312](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/actions/forms.py#L300-L312)）。

**④ 可借鉴**

- **插话 = 事件 + 标记**，不是 `cancel`。这正是 Lysmor 设计题的核心：当前轮不要被作废，应记「用户在第 N 步插话、类型 X」，工作目标不变，答完继续。
- **「被消费」语义**：Rasa 在**返回岔路时**才发 `LoopInterrupted(True)`，等于告诉长任务「那句话不是给你的」。Lysmor 必须有等价信号，否则工作轮会把前台已消费的话当成新指令重复执行。
- **本步弃权**：长任务的一步可以说「这一步我不独占，先让别人处理」——对应工作轮在 step 边界让出一段给前台。
- **interrupted 作为状态参与后续决策**：让「要不要先小结一句」由「刚才被打断过几次」决定。

**⑤ 不能照搬**

- Rasa 的**一轮同步到底**：`handle_message` 把整个预测循环 await 完才返回消息列表（[processor.py:152-178](https://github.com/RasaHQ/rasa/blob/3.6.x/rasa/core/processor.py#L152-L178)）。这恰好是 Lysmor 现在的病（用户的话必须等当前轮），照抄解决不了「立即响应」。
- 它假设单个 action 很短、可被策略重新预测；DSH 一轮是长时间流式、可能跑几十个工具调用的 agent loop，没有「重新预测上一步」的等价物。
- 需要 stories/rules 与 ML 策略训练，Lysmor 没有标注剧本；能借的只是**状态建模方式**。
- `LoopInterrupted` 的原义窄（「这一步要不要校验用户输入」），不能当完整插话分类器。

**⑥ 对 Lysmor 的启示**

- `index.js` 给每轮维护 `WorkFrame { goal, step, phase, status, interjections[] }`，`status: running | interrupted | yielding | done`；插话时置 `interrupted` 并记录类型，**不 cancel**。
- 做一个 `consumeInterjection(kind)`：当插话被前台线消费（已答完）时，向工作轮发一个等价于 `LoopInterrupted(True)` 的标记，防止它把这句话当新任务。
- 照 `ActionExecutionRejection` 做 `yieldToForeground()`：声明本步可让出，答完继续；`interrupted_count` 进可观测日志。

---

## 3. openinterpreter/openinterpreter（现为 Codex 的 fork）—— steer / interrupt / queue 三态，与「不可 steer 的轮次」

**① 链接**：https://github.com/openinterpreter/openinterpreter （原 `OpenInterpreter/open-interpreter` 重定向至此）

**② 证据级别**：源码级（协议定义 + 客户端 admission + 服务端入口 + 队列优先级）。读了 README、tree、`TurnSteerParams.ts`、`NonSteerableTurnKind.ts`、`QueuedSubmission.ts`、`app-server/tests/suite/v2/turn_steer.rs`、`app-server/src/request_processors/turn_processor.rs`、`tui/src/app_server_session/user_message_submission.rs`、`core/src/session/input_queue.rs`。未编译、未运行。

**③ 核心机制**

- **先纠前提**：这个仓库现在**不是**原来的 Python `interpreter`。README：「Open Interpreter is a fork of OpenAI's Codex, with a focus on emulating the agent harness that gets the best performance out of low-cost models.」（[README.md:47](https://github.com/openinterpreter/openinterpreter/blob/main/README.md#L47)），用 `/harness` 切换（[README.md:49](https://github.com/openinterpreter/openinterpreter/blob/main/README.md#L49)）。我按 tree 过滤 `^interpreter/` 与 `open_interpreter` 得到 **0 个 Python 文件**——旧 Python 版的「运行中打断 / 语音模式」不在 main，本文**不拿它当证据**。
- **协议层把「运行中插话」拆成三件事**：`turn/interrupt`（中断当前轮）、`turn/steer`（把用户输入插进**当前正在跑的轮**）、`turn/start` + 本地排队。
- `TurnSteerParams = {threadId, clientUserMessageId?, input, expectedTurnId}`，`expectedTurnId` 注释「Required active turn id precondition. The request fails when it does not match the currently active turn.」（[TurnSteerParams.ts](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/TurnSteerParams.ts)）——**乐观并发**：只允许 steer 你「以为在跑」的那一轮。
- **不是所有轮次都能 steer**：`NonSteerableTurnKind = "review" | "compact"`（[NonSteerableTurnKind.ts](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/NonSteerableTurnKind.ts)）。审阅轮与上下文压缩轮拒绝插话。
- **排队是显式对象、可跨重连恢复**：`QueuedSubmission = {id, input, clientUserMessageId, responsesapiClientMetadata}`，注释「Metadata retained with this input, including across reconnect and restoration.」（[QueuedSubmission.ts](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server-protocol/schema/typescript/v2/QueuedSubmission.ts)）。
- **客户端 admission 状态机（最值得抄）**：`UserMessageAdmission = Started | Steered | StartResponse | Duplicate | Queued`（[user_message_submission.rs:45-52](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/tui/src/app_server_session/user_message_submission.rs#L45-L52)）。逻辑：有 `active_turn` 就先 `turn_steer(thread_id, turn_id, ...)`；成功即 `Steered`；错误为「active turn not steerable」→ **降级 `Queued`**；错误为 steer race（`Missing` = 轮已结束）→ 清 `active_turn` 并跳出，改走新一轮（[user_message_submission.rs:218-247](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/tui/src/app_server_session/user_message_submission.rs#L218-L247)、[user_message_submission.rs:373-399](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/tui/src/app_server_session/user_message_submission.rs#L373-L399)）。
- **服务端**：`turn_steer` → `turn_steer_inner` → `thread.steer_turn(TurnInputRequest…)`，返回 `TurnInputSubmission::Steered {turn_id, root_turn_id}` 或 `Started`（[turn_processor.rs:388-398](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server/src/request_processors/turn_processor.rs#L388-L398)、[turn_processor.rs:1344-1360](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server/src/request_processors/turn_processor.rs#L1344-L1360)、[turn_processor.rs:846-852](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server/src/request_processors/turn_processor.rs#L846-L852)）。
- **优先级写死**：输入队列注释「Steering takes precedence when several kinds of input are pending together.」，并定义 `InputQueueActivity { Mailbox, Steer }`（[core/src/session/input_queue.rs:127-132](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/core/src/session/input_queue.rs#L127-L132)），另有独立 `queued_steer` 槽（[input_queue.rs:161-167](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/core/src/session/input_queue.rs#L161-L167)）。
- 测试：`turn_steer_requires_active_turn` 用不存在的 `expected_turn_id` 断言报错（[turn_steer.rs:44-90](https://github.com/openinterpreter/openinterpreter/blob/main/codex-rs/app-server/tests/suite/v2/turn_steer.rs#L44-L90)）。

**④ 可借鉴**

- **三态而非两态**：Lysmor 现在只有「排队（next-turn）」与「取消（cancel）」；Codex 有 **steer / queue / interrupt**，默认优先 steer——正是「把用户的话插进当前工作和思考里，原工作继续」。
- **降级链显式**：steer → 不可 steer 则 queue → 轮已结束则开新轮，每一步有判据（not steerable / turn missing / duplicate），不是 try/catch 吞异常。
- **`expectedTurnId` 前置条件**：插话要绑「她说这句话时正在跑的那一轮」，解决 VAD 断句 + ASR 延迟期间轮已结束的真实竞态。
- **不可 steer 阶段要枚举**（review/compact 那样），才能给出正确降级与用户提示。

**⑤ 不能照搬**

- Rust + JSON-RPC 的 CLI/桌面架构，与 DSH 的 Cordis 插件模型、`agent.steer/followup/inject` 不同层；只能借协议形状与 admission 状态机。
- 面向单用户终端的编码 agent，没有「语音打断 / 她在朗读 / backchannel」约束，也没有「前台快线」概念。
- **未核实**：steered 输入是「立刻打断当前 sampling 用新上下文重发」还是「等当前 step 结束、下次请求并入上下文」。只读到队列与 admission 层，没读到采样层的取消/合并逻辑，故不作断言。
- 仓库是 Codex 的 fork（上游 `openai/codex`）；本文行号以本 fork main 为准，跨仓库引用需重核。
- 旧 Python 版 open-interpreter 的打断/语音实现**没有本次源码证据**，不引用二手说法。

**⑥ 对 Lysmor 的启示**

- `index.js` 把写死 queue 的 `inputActions.submit()` 换成 `admitUserUtterance(text, {activeTurnId, steerable})` → `steered | queued | started`：
  - 有 active turn 且 `steerable` → `agent.steer(msg)`（同轮继续，next-step 消费）；
  - 有 active turn 但不可 steer（工具不可分/收尾/压缩中）→ `agent.followup(msg)`，并让前台立刻说一句「这步做完就看你说的」；
  - 无 active turn → 正常 submit 新轮。
- `voice.js` 维护 `activeTurnId`，轮结束即清空；ASR 回来时若已失效，按「开新轮」处理（对应 Missing 分支），**不要硬 steer**。
- 把「不可 steer 阶段」做成 `workPhase` 枚举暴露给路由层，避免静默丢弃。

---

## 4. OpenVoiceOS/ovos-core —— 每句话一个 round，stop 分定向/全局，converse 占住话轮

**① 链接**：https://github.com/OpenVoiceOS/ovos-core

**② 证据级别**：源码级。读了 `ovos_core/intent_services/` 目录表与 `working_session.py`、`stop_service.py`、`converse_service.py`、`dispatcher.py`、`service.py`（头/关键注释）。未运行、未接硬件。

**③ 核心机制**

- **目录即路由表**：`ovos_core/intent_services/` 下有 `service.py`、`dispatcher.py`、`converse_service.py`、`stop_service.py`、`fallback_service.py`、`manifest.py`、`working_session.py`。
- **每句话一个「工作轮次」对象，但不落地**：`working_session.py` 模块注释「The working session of each utterance round (OVOS-SESSION-2 §2.2). A transient cache, never durable state: a session is registered when its utterance enters the lifecycle and dropped when the lifecycle ends.」，键是 `utterance_id`，「so a handler frame that arrives mid-round finds the object the pipeline works on」；命名 session 在两条 utterance 之间**不保留状态**（[intent_services/working_session.py:1-14](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/working_session.py#L1-L14)）。未闭合的 round 超过 `_MAX_OPEN_ROUNDS = 32` 淘汰最老的，注释说明「Reaching the bound means terminals are going missing; the eviction only stops that leaking」（[working_session.py:25-34](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/working_session.py#L25-L34)）。
- **stop 是两类匹配，不是一条命令**：`StopService` 类注释「A stop utterance gives one of two Matches」——(a) 对 `<skill_id>:stop` 的**定向 stop**，目标由 §4 ping-pong 找「最近一个活跃且可停的 handler」（无响应则取最近候选）；(b) 对 `<pipeline_id>:global_stop` 的**全局 stop**，用于「stop everything」词表或无活跃 handler；黑名单去掉所有候选时插件主动弃权。`Match.updated_session` 携带 session drain（[intent_services/stop_service.py:38-52](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/stop_service.py#L38-L52)）。另有 `PreDrainSnapshot {was_active, utt_state}` 按 `(utterance_id, skill_id)` 记录 match 被 drain 前的状态，注释特意说明键是 round，避免同 session 的新 utterance 挤掉仍在跑的 stop（[stop_service.py:26-33](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/stop_service.py#L26-L33)）。
- **converse：让一个技能短暂占住话轮**：`ConverseService` 自述「Intent Service handling conversational skills」，维护 `_consecutive_activations`，按 `(utterance, skill_id)` 派发 `skill.converse`，注释强调「the dispatch belongs to this session; only an ack carrying the same session may resolve it (a concurrent converse dispatch to the same skill in another session must not cross-resolve)」（[converse_service.py:30-55](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/converse_service.py#L30-L55)）。等待技能响应的超时 `CONVERSE_HANDLER_TIMEOUT = 5*60`（[converse_service.py:25-27](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/converse_service.py#L25-L27)），并从 `ovos_workshop.permissions` 引入 `ConverseMode`/`ConverseActivationMode` 控制「谁有权占用话轮」（[converse_service.py:16](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/converse_service.py#L16)）。
- **handler 被当作长任务且有生命周期**：`dispatcher.py` 注释「PIPELINE-1 §7 dispatch and §8 handler lifecycle. Emits `ovos.intent.handler.start` before each `<skill_id>:<intent_name>` dispatch and exactly one terminal (`complete`/`error`/timeout) after it.」，默认超时 `DEFAULT_HANDLER_TIMEOUT = 5*60`，注释「handlers are long-running by design (§6.5) so this is generous」（[intent_services/dispatcher.py:15-42](https://github.com/OpenVoiceOS/ovos-core/blob/dev/ovos_core/intent_services/dispatcher.py#L15-L42)）。

**④ 可借鉴**

- **round 是一等对象**：每次开口（含插话）一个 `round`，带 `utterance_id` 与状态（received → classified → answered / merged），显式关闭，超时上限淘汰。比现在「文本塞进输入框」多一层可观测性，也是「插话与工作如何对齐」的锚点。
- **stop 的两级**：定向停「最近在干活的东西」vs 全局停一切，语义不同；Lysmor 现在一刀切 `cancel()`，正好缺这层。
- **生命周期只发元事件**：start + 恰好一个 terminal —— 前台进度摘要的天然素材，不需读工具参数，天然不泄露细节。
- **converse 的「占话轮 + 超时」**：对应「她正在追问/确认时，用户下一句应优先当回答而不是新指令」。

**⑤ 不能照搬**

- 消息总线 + 插件技能架构（`ovos_bus_client`、`FakeBus`、`ConfidenceMatcherPipeline`），依赖 `ovos_workshop`/`ovos_plugin_manager`/`ovos_spec_tools`，无法在 DSH 插件里复现。
- 它的 stop 是**停技能/停音频**，不是「取消一个正在推理的 agent 轮」。
- 大量行为写在外部规范（`OVOS-STOP-1`/`PIPELINE-1`/`OVOS-SESSION-2`）的 § 里，我只读到代码内引用，**未读规范原文**，故不对「§4 ping-pong」「§5.2 drain」的细节作断言。
- 它的 round 是「一句话一轮」，没有「一轮长任务跨多句话」的模型。

**⑥ 对 Lysmor 的启示**

- `voice.js`/`bridge.js` 引入 `round {roundId, kind: speech|interjection|stop, openedAt, closedAt, resolution}`，与 DSH turn 分开记账。
- 取消路径改两级：`stopTargeted()`（停朗读 + 让工作轮在 step 边界让出，不销毁）/ `stopAll()`（才真正 `agent.cancel()`）。
- 进度摘要只用元事件：`work.started` / `work.step(n, phase)` / `work.terminal(kind)`；**phase 用抽象类目**（检索/写文件/跑命令/整理），不出现路径、命令、参数。
- `floorHolder {owner, until}`：她追问时置位，下一句先按回答处理，超时释放。

---

## 5. home-assistant/core（Assist / Conversation）—— 把「思考/工具/对用户说的话」拆成不同字段；确定性级联 + 显式无匹配

**① 链接**：https://github.com/home-assistant/core

**② 证据级别**：源码级。读了 `homeassistant/components/conversation/chat_log.py`（39KB）、`components/conversation/default_agent.py`（82KB，重点段）、`components/conversation/const.py`、`components/conversation/agent_manager.py`（头部）。未运行 HA。

**③ 核心机制**

- **同一条 assistant 消息里，正文与「思考/工具」是分开的字段**：`AssistantContent` 有 `content`、`thinking_content`、`tool_calls: list[llm.ToolInput] | None`、`native`（[chat_log.py:290-300](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L290-L300)）；工具结果另设 `ToolResultContent`，带 `tool_call_id`/`tool_name`/`result`（[chat_log.py:318-326](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L318-L326)）。**数据模型层面就允许「日志里有工具与思考，但对用户只呈现 content」**——这正是 Lysmor 要的「不展示/不朗读工具调用与思考，但仍留在会话里」。
- **写入时就分「带不带工具」两条通道**：`async_add_assistant_content_without_tools(...)` 名字即语义（不含 tool_calls 的纯文本写入）；默认 agent 收尾处正是用它写纯文本回复（[chat_log.py:160-162](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L160-L162)、[default_agent.py:521-526](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L521-L526)）。
- **对话是否继续 = 一个便宜启发式**：`continue_conversation` 只看最后一条 assistant 消息的 `content` 是否以问号结尾（`"?"`、希腊问号 `";"`、中文全角 `"？"`、阿拉伯 `"؟"`）（[chat_log.py:415-434](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L415-L434)）。另有 `unresponded_tool_results` 判断最后一条是不是 tool_result（[chat_log.py:436-439](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L436-L439)）。
- **默认 agent 是一条确定性级联，不是「一律丢给 LLM」**：`_async_handle_message` 依次 (1) 句子 trigger 命中 → 跑自动化并生成回复；(2) 未命中 → `async_recognize_intents`，取 ranked 结果，若有未匹配实体或为空则走 gazetteer 兜底；(3) 仍未得 → `_async_process_intent_results` 按顺序逐个试（「Process recognized intents in order, until one finds its targets.」，前面的结果 `discard_no_targets=True`，最后一个才允许报无目标）；(4) 全不行 → 返回 `NO_INTENT_MATCH` 的结构化错误（[default_agent.py:477-530](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L477-L530)、[default_agent.py:532-553](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L532-L553)、[default_agent.py:555-575](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L555-L575)）。
- **「没匹配上就把这句话留给调用方」**：gazetteer 兜底路径里有注释「Nothing was found, so leave the sentence to the caller」，返回 `None` 而不是编一个结果（[default_agent.py:1724-1734](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L1724-L1734)）。
- **匹配有优先级，不是纯相似度**：`_recognize_strict` 的注释「Search intents for strict matches to user input, in the order to try them.」；自定义句子排第一，命中后把内置结果全丢掉（「Custom sentences rank first… When one did, the built-in results are dropped so none can replace it.」）；「名字命中」通常压过 domain/area 命中（[default_agent.py:1741-1785](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L1741-L1785)）。
- **ChatLog 是可订阅的事件源**：`DATA_CHAT_LOGS` + `DATA_SUBSCRIPTIONS` + `async_subscribe_chat_logs`，事件类型 `CREATED/UPDATED/CONTENT_ADDED/DELETED`（[chat_log.py:26-29](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L26-L29)、[chat_log.py:58-62](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L58-L62)、[chat_log.py:137-139](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L137-L139)、[chat_log.py:451-462](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/chat_log.py#L451-L462)）。
- **agent 是可选实体**：`agent_manager.py` 管理 agent 与 `IntentSource`（CONFIG/TRIGGER）的来源配置（[agent_manager.py:1-45](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/agent_manager.py#L1-L45)、[default_agent.py:299-312](https://github.com/home-assistant/core/blob/dev/homeassistant/components/conversation/default_agent.py#L299-L312)）。

**④ 可借鉴**

- **字段级隔离**是「不展示工具与思考」最干净的实现：不是靠 UI 过滤，而是**写入时就分字段**。Lysmor 的转录/朗读只读 `content`，`tool_calls`/`thinking_content` 进日志不进语音通道。
- **确定性优先、模型兜底**：HA 的默认 agent 完全不调 LLM，先把「能确定判的」判完，最后给一个明确的 `NO_INTENT_MATCH`。对 Lysmor 的 `backchannel`/`stop` 这类**低歧义类别**，应走同样的确定性优先路径，只有 `related`/`unrelated` 的灰区才升级到模型。
- **「无匹配」要显式返回并带一句可说的话**（HA 用 `ErrorKey.NO_INTENT` 生成 error speech），而不是静默或硬猜。
- **优先级规则要写死**（自定义句子 > 内置；名字 > 区域），避免相似度抖动导致同一句话在不同时刻走不同线。
- **`continue_conversation` 这种廉价信号**可以用，但要意识到它只是标点启发式。

**⑤ 不能照搬**

- HA 的 intent 是 `hassil` 模板匹配（`recognize_ranked`/`recognize_all`）+ 实体注册表，需要「意图模板 + 实体清单」这套基础设施；Lysmor 没有，也不必引入。
- `continue_conversation` 只看标点：她的回复若以「？」结尾但其实是修辞问句，会误判为「等回答」；反过来陈述句追问会漏判。**只能当辅助信号，不能当话轮状态的唯一依据**。
- ChatLog 的抽象绑定 `homeassistant.helpers.chat_session`/`llm.ToolInput` 等 HA 内部类型，不能直接搬。
- HA 的默认 agent 不做工具调用循环；真正的 agent 循环在 LLM 集成里。本文没有核实那部分，故不对「LLM agent 如何在工具循环中插话」作断言。

**⑥ 对 Lysmor 的启示**

- `index.js` 的转录写入改为三字段：`content`（可朗读/可展示）、`thinking`（仅日志）、`toolCalls`（仅日志，或折叠展示）。**朗读层只订阅 content 字段**，从数据层根除「tool-call 让整轮静音」的问题。
- 路由实现「确定性优先」：`stop` 词表 → `backchannel` 小词表 + 时长 → `status_query` 固定句式 → 都不中才进语义/模型判定；`NO_MATCH` 要有兜底话术（例如「我没听清，你是想让我停下，还是接着说？」）。
- 给「话轮是否继续」一个显式字段（`expectsReply`），由生成侧在产出时决定（是否提问），而不是事后猜标点；标点启发式只做交叉校验。

---

## 6. 考察过但**不采用**的候选（附排除依据）

这一节的意义是防止后续 agent 重复踩坑——这几个名字看起来都对题，但按 2026-12-17 的实际状态都不能作为证据。

| 候选 | 我看到的事实 | 排除理由 |
|---|---|---|
| `All-Hands-AI/OpenHands` | API 返回 `OpenHands/OpenHands`（MIT，push 2026-12-17，95.7k stars）。tree 共 3592 个文件，顶层是 `.agents`、`electron`、`playwright.config.ts`、`package.json` 一类的 Electron/TS 布局；`.py` 只剩测试夹具与脚本（如 `.agents/skills/verify-openhands/scripts/fixtures/*.py`），**没有** `openhands/controller/agent_controller.py` | 该项目已重构为 Electron/TS 应用，Python agent controller 不在 main；「运行中插话」的旧实现无法取证。**未核实新架构里是否有等价能力**，故不用 |
| `humanlayer/humanlayer` | API：Apache-2.0，push 2026-12-06，13k stars；README 第 3 行「HumanLayer runs coding agents (Claude Code, Codex, OpenCode, Pi) on your machines and lets your team steer them from one place: tasks, sessions, plans, and reviews…」；仓库是 Turborepo，`apps/riptide-*`（ui/electron/daemon/api/migrator…），第 17-18 行是镜像 Claude Code/OpenCode/Pi 会话的插件 | 已从「HITL 审批 SDK」转为「多人协作的 coding agent 工作台」。虽然名字仍对题，但其机制是会话镜像与团队协作，不是「通话中插话分类」；旧 `require_approval` 语义**未核实**是否还在。不用 |
| `NVIDIA/NeMo-Guardrails` | API 重定向到 `NVIDIA-NeMo/Guardrails`（license 字段 `NOASSERTION`，README 徽章写 Apache-2.0，push 2026-12-16，7.7k stars）。README 第 16-19 行自述「programmable safety and security controls to LLM and agentic applications」；第 27 行「Version 0.25.0 deprecates `LLMRails`… Use `Guardrails` for new integrations」；能力是 check mode/proxy mode + tool rails（第 41-49 行） | 已从「对话 rails / Colang 流程状态机」转向「安全策略检查」。它现在解决的是「拦/改工具调用与输出」，不是「判定这句话该走哪条线」。**Colang 流程状态机是否仍是一等能力未核实**，不用 |
| 旧 Python 版 `open-interpreter`（`interpreter/` 包） | tree 过滤 `^interpreter/` 与 `open_interpreter` 得到 **0 个 .py**；仓库已是 Codex fork | 旧版的「Ctrl-C 打断 / `--voice` 语音模式」在 main 上**没有源码**；不引用任何二手描述。（其 fork 后的 steer/queue 机制见 §3） |

> 另外两个本来很对题但**已在既有调研中覆盖**的项目：`livekit/agents`、`pipecat`（turn/interrupt）、`langchain-ai/langgraph`（`interrupt()` 人机中断）。按任务要求只交叉引用，不重复条目（见 §9）。

---

## 7. 横向对照与对 Lysmor 的设计建议

### 7.1 五个项目各自解决了设计题的哪一块

| 设计题子问题 | 最相关项目 | 它给出的答案 |
|---|---|---|
| 这句话属于哪条线 | semantic-router | N 条 route + 三层阈值 + 显式 none-of-these + 可校准概率；`Chain` 做快线/慢线级联 |
| 插话不能作废当前工作 | Rasa | 长任务=active loop；岔路返回时发 `LoopInterrupted(True)`，告诉 loop「那句被前台消费了」；`ActionExecutionRejection` 允许本步弃权 |
| 立即响应 vs 继续干活 | Codex(OpenInterpreter fork) | steer / queue / interrupt 三态，默认优先 steer；`expectedTurnId` 防串轮；不可 steer 的轮次显式枚举 |
| 停止指令的粒度 | OVOS | 定向 stop（最近活跃 handler，ping-pong 找）vs 全局 stop；round 有 id/生命周期/上限淘汰 |
| 进度摘要不泄露细节 | HA + OVOS | HA：`content`/`thinking_content`/`tool_calls` 字段级隔离；OVOS：只发 start/terminal 元事件 |
| 话轮该不该继续 | HA | `continue_conversation`（标点启发式）+ `unresponded_tool_results`；可借形状，不可当唯一依据 |

### 7.2 建议的路由表（可直接实现的一版）

| route | 首要信号（确定性） | 兜底信号 | 动作 | 降级 |
|---|---|---|---|---|
| `stop` | 停止词表（停/别说了/等一下/不用了/取消），**优先于所有规则** | 极短句 + 祈使语气 | 停播；`stopTargeted` 或 `stopAll` | 若正在不可 steer 阶段，仍先停播，再排队取消 |
| `backchannel` | 1–3 词小词表（嗯/对/好/是/行/哦/继续）+ 无问句 | 与上一条 assistant 高度重合 | **不停播、不 steer**；记一条；可选极短应声 | 连续 N 次 backchannel 后升级为「你还要我继续吗」 |
| `status_query` | 固定句式（到哪了/在干嘛/还要多久/怎么样了） | 含「进度/好了吗」 | 用元事件生成摘要，**不读工具细节** | 无元事件则说「刚开始，还没到能报的步骤」 |
| `related_instruction` | 与当前工作 goal/phase/实体重合 + 指令式 | 语义相似度过阈值 | `agent.steer()`（同轮）+ 即时复述确认 | 不可 steer 时 `agent.followup()` + 口头告知 |
| `unrelated_chat` | 与工作无重合 + 闲聊特征 | 低置信 | 工作可让出→先答；否则 `followup` + 口头告知 | 连续多条则建议「先停下手里的事」 |
| `none_of_these` | 全部低于阈值 | — | 反问澄清（HA 的 `NO_INTENT_MATCH` 做法） | 不要硬塞进最近的一条 |

实现要点：
- 判定顺序**从最确定到最不确定**（HA 的级联思路），`stop` 永远第一优先，且**绕过「≤N 词忽略」规则**（vocode 的坑，见既有 03-realtime）。
- 每条 route 有自己的阈值；`confidence_threshold = 0.5` 只在有校准数据后才有概率含义（semantic-router 的做法），否则用固定阈值并在日志里标 `calibrated: false`。
- 排序与阈值分离：先按原始分排序，再按概率过滤。

### 7.3 双通道状态机（工作通道 + 前台通道）

```
                 前台通道（毫秒级，永不被工作阻塞）
用户开口 → ASR → routeUtterance(text, workCtx)
   ├ stop            → 停播 + （定向/全局）停止
   ├ backchannel     → 记一条，不停播
   ├ status_query    → 元事件摘要 → 朗读
   ├ related         → 复述确认 + steer 进工作轮
   ├ unrelated       → 工作可让出？先答 : followup 排队
   └ none            → 澄清反问
                          │ related / status 才触达工作轮
                          ▼
                 工作通道（长任务，不被 cancel）
WorkFrame { goal, step, phase, status, interjections[] }
  status: running → interrupted → running → done
  step 边界消费 steer 收件箱；每步只发元事件（start/step/terminal）
```

不变式（照 Rasa / Codex 的判据改写）：
1. **插话永不作废 WorkFrame**：只有 `stopAll` 才结束它。
2. **被前台消费的插话要回执**：向工作轮发「这句不是给你的」（Rasa 的 `LoopInterrupted(True)` 语义），否则它会当新任务重复执行。
3. **插话绑定轮次**：携带 `expectedTurnId`；轮已结束则按新轮处理，不硬插（Codex 的 Missing 分支）。
4. **每个工作轮恰好一个终态事件**：complete / error / cancelled（OVOS 的 handler 生命周期）。
5. **前台只读元事件**：不读工具名、参数、路径、命令输出。

### 7.4 进度摘要协议（不泄露工具细节）

只允许这四类事件进前台：

| 事件 | 字段 | 允许朗读 | 说明 |
|---|---|---|---|
| `work.started` | `{workId, goalSpeech}` | 是 | goalSpeech 由生成侧给一句人话，不含实现细节 |
| `work.step` | `{workId, n, phase}` | 是（节流） | phase ∈ {检索, 阅读, 写文件, 跑命令, 整理, 检查}，**不含具体对象** |
| `work.terminal` | `{workId, kind: complete\|error\|cancelled, summarySpeech?}` | 是 | 终态；error 只报「出错了」，细节进日志 |
| `work.blocked` | `{workId, needsUser: bool}` | 是 | 需要用户决定时，这才是应该主动开口的时机 |

反例（**禁止**进前台）：工具名、文件路径、命令字符串、diff、堆栈、reasoning 文本、token 数、模型名。
节流：每 N 步或每 M 秒最多一条 step 提示；用户 `status_query` 可打破节流。

### 7.5 与 DSH 现有能力的映射

| DSH API | 语义 | 对应本文的哪条线 |
|---|---|---|
| `agent.steer(msg)` | 运行中的 agent 在下一个 step 边界消费，同一轮继续 | `related_instruction`；对应 Codex `turn/steer` |
| `agent.followup(msg)` | next-turn 排队 | `unrelated_chat` 且工作轮不可让出；对应 Codex `Queued` |
| `agent.inject(msg)` | 不唤醒 | `backchannel` 中值得记但不值得回的内容 |
| `agent.cancel()` | 取消整轮 | **只对应 `stopAll`**；现在被当 barge-in 默认动作，是要修的核心缺陷 |

### 7.6 朗读层（交叉引用既有 03-realtime）

- 现状「出现 tool-call 就整轮静音、轮末只念最后一条 assistant」属于**结果对、过程缺失**：用户长时间听不到任何东西，无法判断她是否还在干活。
- 建议改为 7.4 的元事件驱动短提示；素材只来自元事件。
- barge-in 判定与本文共用同一个 `routeUtterance`：`backchannel` 不停播、`stop` 立即停播、`related` 停播并 steer。需要 `voice.js` 暴露 `playedMs`/`chunkMs` 才能度量（chunk 边界对打断延迟的影响见 `docs/research/ext-2026-12-17/03-realtime.md` 对 vocode 的 `RateLimitInterruptionsOutputDevice` 分析）。

### 7.7 落地顺序建议（最小改动优先）

1. **数据层先拆字段**（HA 的做法）：`content` / `thinking` / `toolCalls`，朗读只订阅 `content`。这一步就能消掉「tool-call 静音整轮」。
2. **路由层先做确定性版**（stop / backchannel / status 三条词表 + none 出口），灰区先一律当 `related` 交给 steer，观察日志。
3. **admission 三态**（steer / followup / started）+ `activeTurnId` 绑定，替换写死 queue 的 submit。
4. **回执机制**（被消费的插话通知工作轮），修「重复执行」类 bug。
5. 最后再上语义分类/校准；没有日志前不上模型。

---

## 8. 未核实清单

1. **semantic-router 的准确率/延迟**：README 声称毫秒级；`benchmarks/accuracy.py`、`benchmarks/latency.py` 未读、未运行。
2. **semantic-router 0.x/1.x 差异细节**：只读 README 的双线说明，未读 `v0` 分支。
3. **Rasa 运行时行为**：只读事件定义、`_rule_prediction` 发射点、form 的 rejection 逻辑；**未跑**一个「form 被 FAQ 打断再恢复」的对话，故「恢复后从哪个 slot 继续」属实现推断而非实测。
4. **Rasa Pro / CALM 的 flow 打断**：3.6.x 默认分支没有 `rasa/core/flows`；CALM 是商业版，未核实。
5. **Codex steer 的采样层语义**：steered 输入是打断当前 sampling 还是等 step 结束并入上下文，未读到。
6. **Codex `turn/interrupt` 对已产生工作的影响**（是否保留部分输出、是否记录中断原因），未读 `turn_interrupt_tests.rs` 细节。
7. **旧 Python 版 open-interpreter 的打断/语音实现**：main 上已无 Python 代码，未查历史 tag/分支，故不做任何机制断言。
8. **OVOS 规范原文**（`OVOS-STOP-1`/`PIPELINE-1`/`OVOS-SESSION-2`）：只读代码内 § 引用，未读规范；「§4 ping-pong」算法未核实。
9. **OVOS `converse` 的完整激活条件**：`ConverseMode`/`ConverseActivationMode` 定义在 `ovos_workshop`（另一仓库），未读。
10. **HA 的 LLM 集成如何在其内部工具循环中处理插话**：`default_agent.py` 只做 intent，不含 LLM 工具循环；对应集成未读。
11. **HA 的 `prefer_local_intents` 类开关**：我在 `conversation/const.py` 与 `helpers/llm.py` 里**没有搜到**该标识符，故本文不引用「优先本地 intent」这一说法。
12. **OpenHands 新架构 / humanlayer 新架构 / NeMo 新版 Colang 状态机**：只读到 README 与顶层结构，能力细节未核实（见 §6）。

## 9. 与既有调研的重复说明

- `livekit/agents`、`pipecat`、`vocode` 的 turn/interrupt 已在 `docs/research/ext-2026-12-17/03-realtime.md` 与 `docs/research/2026-12-17-realtime-latency.md` 覆盖；本文只在 §7.6 交叉引用 vocode 的 chunk 结论。
- `langchain-ai/langgraph`（`interrupt()` 人机中断）、`openai/openai-agents-python`（handoff/guardrail）已在 `2026-12-17-realtime-latency.md` 覆盖，本文不展开。若后续要做「前台/后台双 agent 的 handoff」，应回该文件，而不是在此重复。
- 与 `03-realtime.md` 的分工：那边解决「什么时候算说完 / 怎么打断音频」；本文解决「说完之后这句话走哪条线、当前工作怎么不被打断、进度怎么报」。
- 本文未重复已覆盖清单里的任何一条完整条目。

## 10. 一页结论（给 lead）

1. **结论一：对照项目里没有一个是「插话式语音 + 长任务 agent」的完整解**。最接近的是 Codex 的 steer/queue/interrupt 三态（协议层已经把它产品化）与 Rasa 的「插话记为事件、任务不作废」（状态层）。Lysmor 要自己做的是把两者拼起来：**Codex 的分派三态 + Rasa 的回执语义 + semantic-router 的可校准判决 + HA 的字段隔离 + OVOS 的两级 stop**。
2. **结论二：`inputActions.submit()` 写死 queue 是当前架构的根因**，应替换为 `admitUserUtterance() -> steered|queued|started`，并绑 `expectedTurnId`。
3. **结论三：`agent.cancel()` 不应作为 barge-in 的默认动作**；只有明确的 `stopAll` 才取消。定向停止应在「停播 + 工作轮让出」层解决。
4. **结论四：「不展示工具与思考」应在数据层做**（HA 的 `content`/`thinking_content`/`tool_calls` 三字段），而不是在朗读层做静音——后者正是当前「tool-call 整轮静音」的由来。
5. **结论五：先确定性、后模型**。stop/backchannel/status 三条用词表与小规则就能覆盖大部分；只有 `related`/`unrelated` 的灰区需要语义或模型，且必须有 `none_of_these` 出口（HA 的 `NO_INTENT_MATCH`）。
6. **结论六：进度摘要只允许元事件**（started/step+n+phase/terminal/blocked），禁止工具名、路径、命令、reasoning 进前台。
