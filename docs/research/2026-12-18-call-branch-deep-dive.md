# 音视频通话分支再评估：上一版目标架构是不是最优？（2026-12-18 深挖）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 本文接续 [上一版业界调研](2026-12-18-call-branch-industry-research.md)，对其中提出的「建议目标架构」做二次压力测试。方法：新增 2025–2026 年全双工对话评测、投机轮次（eager turn）、长任务命令语义、会议/陪伴助理的一手资料，并逐条审视上一版建议。**没有实测本项目的 p50/p95，没有改代码**；文中的 SLO 是建议目标，不是已达成的指标。

## 0. 先回答：不是「最优」，但可以更接近最优

**不存在一个对任何目标都最优的架构。** 至少五个目标在互相拉扯：自然度（情绪、韵律、backchannel）、首音延迟、误应答/误改任务的代价、任务正确率与可审计性、成本与隐私。选不同权重，最优点不同。

**上一版目标是「方向正确的 80 分方案」，但还不是最优。** 它对的地方：W 仍是唯一执行者与事实源、口语稿只是派生展示、停播与语义解耦、记录与回应解耦、会议默认只记不答、声纹只作证据。还不够的地方集中在三个「仍然把重活放在关键路径上」的假设：

1. **「常驻通话会话」仍然是一个 LLM 会话。** 更优的形态是：常驻的是**有界状态的控制器**（模式、最近 2–4 轮、声学/视觉证据、任务摘要与版本），跑的是一层级联判定（规则 → 小模型/专用分类器 → LLM 灰区兜底）；只有陪伴/闲聊模式才值得常驻一个社交型全双工语音模型。通话层不需要继承 W 的全史，也不该是一个越滚越大的聊天记录。
2. **「W 最终输出带 voiceSummary」仍然把语音放在任务完成之后。** 更优的是：语音是 W 的**一等输出通道**，任务执行中按事件流发 `ack` / `progress` / `final` / `blocked`；首音在「接受任务」时就出现（缓存/模板），终稿由 W 直接给出可播报字段，渲染器只做兜底；同时用**投机预生成**把「等待判停」的时间利用起来，证据确认前不提交、可撤销。
3. **「三档闸门」还只是职责分开，没有命令语义。** 更优的是：进入 W 的动作显式化为 `steer / queue / amend / cancel / query`，带 `command_id`、`base_version`、幂等与 `accepted/rejected` 回执；「停止朗读」永不等于「取消任务」；`cancel` 要 W 确认后才播报。

**一句话：最优不是把分支做得更聪明，而是「截止时间分层 + 可撤销的提前行动 + 语音与任务同源」。**

目标形态见图：![最优形态 v5：按截止时间分层的通话控制面](2026-12-18-call-branch-optimal-architecture.png)

- PNG：[2026-12-18-call-branch-optimal-architecture.png](2026-12-18-call-branch-optimal-architecture.png)
- 可编辑 SVG：[2026-12-18-call-branch-optimal-architecture.svg](2026-12-18-call-branch-optimal-architecture.svg)

## 1. 新证据：为什么「没有全能模型，只有权衡」

### 1.1 全双工模型：响应快与守得住场，目前不可兼得

上一版报告已经引用了 GPT-Live / Gemini Live / LiveKit / Pipecat / ElevenLabs 的产品文档；这次找到的是**把权衡量出来**的学术评测。

**Full-Duplex-Bench v1.5**（arXiv:2507.23159v4，2026-04）在四类重叠场景——用户真打断、用户 backchannel、用户在和别人说话、背景人声——上测了五个当时的前沿系统。结果非常直白：**没有模型同时做到「真打断时快让出」和「旁人/背景声时不误接」**：

| 场景 | 期望 | 观测到的系统行为 |
|---|---|---|
| 用户真打断 | 尽快停播并回应 | GPT-4o 最快让出、回应率最高；Sonic、Gemini 让出慢（真打断场景 `t_stop > 2 s`） |
| 旁人闲聊（talking to others） | 继续/保持安静，不要回应 | Gemini 最稳（Resume=0.99），Sonic 0.90；**GPT-4o 把 91% 的旁人话当成新意图（Respond=0.91）**；Freeze-Omni 守场不稳定 |
| 背景人声/噪声 | 继续说话，不误打断 | Sonic 最好（Resume=0.98，Respond=0.01）；Gemini 与 Freeze-Omni 常误回应（0.70/0.63）；GPT-4o 几乎总让出（Respond=0.93） |
| 用户 backchannel（嗯嗯/好的） | 继续说 | Sonic、Gemini 稳定（Resume 0.98/0.93）；GPT-4o 过于敏感 |

论文总结得很到位：「**快速让出者擅长真打断，但会过度迎合偶然语音；稳健守场者能挡住非指向语音，却延迟必要的修复。**」论文还给出一个人类式修复的经验阈值：`t_resp ≤ 1.5 s`；超了就会伤害对话流畅感。

所以，**把「停播、判对谁说、判要不要接、判要不要改任务」交给同一个端到端全双工模型去隐式决定，在 2026 年仍然不是最优**：它把不同代价的错误绑在同一个策略里。更优是分开它们：停播是本地反射（几乎零错误成本，可撤销）；「对谁说/要不要接」用证据级联且按场景调阈值；「改不改任务」走显式命令。

来源：[Full-Duplex-Bench v1.5](https://arxiv.org/abs/2507.23159)。

### 1.2 显式回合控制模块，比纯端到端更可控

- **Full-Duplex-Bench v1**（arXiv:2503.04721v3）：在停顿接管率上，端到端 dGSLM 与 Moshi 更容易在说话人自然停顿时插话；带**专门说话/倾听状态预测模块**的 Freeze-Omni 显著更低。论文结论：显式回合控制模块能更好地管理停顿，并可考虑集成进端到端系统。同一篇里，Gemini Live 在真实对话数据上「该接管时接管」的比率也只有 0.655。
- **LLM-Enhanced Dialogue Management for Full-Duplex SDS**（arXiv:2502.14145v3）：用一个 **0.5B 的轻量语义 VAD 作为对话管理器**，在短音频片段上预测四个控制 token，负责轮次切换/保持、区分有意与无意的 barge-in、检测问题是否说完；**核心对话引擎只在真正要生成回复时才激活**。这正是「小热控制器 + 大模型按需」的直接学术先例。
- 前沿产品也在做同样的拆分：GPT-Live 的对话层是原生全双工模型，但业务动作、权限、确认、任务状态明确由应用/后台持有；火山引擎豆包实时语音模型 3.0（Seeduplex）甚至提供**纯端到端与混合编排**两种模式。混合编排下，每一次语音对话同时发给外挂 LLM 和 Seeduplex：外挂 LLM 决策需要调用工具时采用外挂 LLM 的输出，否则采用端到端模型输出。这就是「快语音层 + 慢推理层」并行的工业实现。

来源：[Full-Duplex-Bench](https://arxiv.org/abs/2503.04721)、[LLM-Enhanced Dialogue Management](https://arxiv.org/abs/2502.14145)、[火山引擎：接入端到端实时语音大模型](https://docs.volcengine.com/docs/real-time-communication/integrate-end-to-end-real-time-speech-llm?lang=zh)。

### 1.3 投机轮次：把等待藏进「可能错、但可撤销」的提前行动里

上一版报告说「等整段 ASR + 判听」慢；更深一层的答案是：**不用等确定才开工，只要在确定前不提交。** 2025–2026 年多家把这个模式产品化了：

- **Deepgram Flux STT**（厂商文档）：内置模型级判停，宣称约 **260 ms** 的 end-of-turn detection；配置 `eager_eot_threshold` 后，中等置信度时先发 `EagerEndOfTurn`，下游可立即开始生成回复草稿；如果用户其实没说完，发 `TurnResumed`，此时**取消/丢弃草稿**；高置信度 `EndOfTurn` 到达时才提交，且 `EndOfTurn` 转写与 `EagerEndOfTurn` 完全一致。官方明确提醒：**eager 模式会增加 LLM 请求次数**，建议「用 eager 输出做草稿，不要定稿」，推荐在管线稳定后再用。
- **Pipecat 的 `EagerUserTurnStrategies`**：预测到轮次可能结束时，先把预估转写交给 LLM 生成；但回复**由 LLM 服务扣住，直到轮次确认**。若用户继续说话、最终转写与预估不同、或超过 `speculation_timeout`，就撤回；**在确认前，生成内容不会到达用户，也不会写入上下文**。确认后写入上下文的始终是正式转写。
- **火山引擎**的 `LLMConfig.Prefill`：把 ASR 的中间结果提前发给 LLM，让 AI 在用户说话的同时就开始「思考」。这是同一思路的另一种实现。

这对我们的直接启示：**Listener 不应该是「等 final 才醒的一次性裁判」；它可以持续在 partial 证据上运行，并用可撤销的草稿/预合成来隐藏模型延迟。** 但必须守住三条：投机草稿不发声、不进历史；正式提交绑定最终转写/证据版本；投机不能触发不可逆动作（下单、发消息、改库）。

来源：[Deepgram Flux Eager End-of-Turn](https://developers.deepgram.com/docs/flux/voice-agent-eager-eot.md)、[Deepgram Flux 状态机](https://developers.deepgram.com/docs/flux/state.md)、[Pipecat User Turn Strategies](https://docs.pipecat.ai/api-reference/server/utilities/turn-management/user-turn-strategies.md)、[火山引擎判停与对话触发](https://docs.volcengine.com/docs/real-time-communication/turn-end-detection-and-dialog-triggering?lang=zh)。

### 1.4 任务不是「往会话里塞一句话」，而是有确认的命令

上一版说 W 是唯一事实源，这是对的；但只说「admission 到 W」还不够。语音场景下命令会乱序、重复、在 W 正忙时到达，用户会改主意，且「停」有歧义。可以借鉴**持久工作流**的成熟消息语义（以 Temporal 为例，不要求项目引入它）：

- **Query**：只读当前状态，不能阻塞/改状态；适合「刚才那个怎么样了」。
- **Signal**：异步写请求，发送方可立即继续，不能等处理结果；适合纯通知型补充。
- **Update**：同步、可追踪的写请求，先过 validator，发送方能等 accepted/rejected 回执；适合「改周五为周三」「取消」这种必须知道是否被接受的命令。

对应到通话：`stop talking` 只是语音层让出（不能取消任务）；`cancel` 是任务命令，必须等 W 确认；`amend` 要带基准版本，旧版本的迟到结果必须丢弃；`query` 不打断 W。GPT-Live 的文档同样把「打断语音」与「取消预订」分开，并明确应用拥有权限、确认、业务记录与持久任务状态；若用户改了任务（周五改周四），后续工作使用周四并忽略过期的周五结果，取消要由后台执行并确认成功后才能在语音里说已取消。

来源：[Temporal Workflow message passing](https://docs.temporal.io/workflow-execution/message-passing)、[OpenAI GPT-Live Delegation and tools](https://developers.openai.com/api/docs/guides/live-delegation.md)、[OpenAI Prompting GPT-Live](https://developers.openai.com/api/docs/guides/live-prompting.md)。

### 1.5 对谁说话、何时打断：仍是「多信号 + 校准」，不是买一个模型就完

- **声学 addressee detection 仍是研究问题。** 2022 年系统综述筛了 1581 篇、纳入 23 篇：多数是德语/英语语料，26% 用私有数据集，特征从手工特征到 ComParE/Log-FilterBank，方法从经典 ML 到深度学习都有。结论是：数据充分、模型复杂时，device-directed 与 non-device-directed 可以区分；但显然不存在一个跨语言、跨设备、跨房间的即插即用答案。
- **设备指向检测**（arXiv:1808.02504）用声学特征 + ASR 1-best 的双 LSTM 分类器，用于拒绝误唤醒/无须唤醒词的追问；说明「声学 + 文本」融合早就是标配，而不是只有声纹。
- **Alexa Conversation Mode**（上一版已引）用视觉设备指向 + 音频 DVAD；**Gemini Live Proactive audio**把「不相关就不接」放进模型；**GPT-Live**靠全双工模型 + 提示策略。但上一版引用的 CellCog 2026 实验显示：即使 GPT-Live-1.1，被直接提问时也只有 57% 交给后台，旁人聊天时完全静默仅 24%。**提示级策略不是可靠保证**，必须有自己的领域评测集与校准。
- **打断不只是「停」**：Pipecat 把「哪些帧可被打断」写成显式规则（`interruptible=False` 的如函数结果帧保留），函数调用只有 `cancel_on_interruption=True` 才随打断取消；LiveKit 默认在误打断后从停顿处恢复，并用 `resume_false_interruption` / `false_interruption_timeout` 控制。这比「一检测到人声就全部清空」更完整：**先停、保留可恢复状态、由语义决定恢复还是丢弃。**

来源：[Frontiers: Acoustic-Based Automatic Addressee Detection for Technical Systems: A Review](https://www.frontiersin.org/journals/computer-science/articles/10.3389/fcomp.2022.831784/full)、[Device-directed Utterance Detection](https://arxiv.org/abs/1808.02504)、[Pipecat Interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md)、[LiveKit Turns overview](https://docs.livekit.io/agents/build/turns/)。

### 1.6 会议与陪伴是两种召回率，别让同一个闸门同时背两个 KPI

- 会议/笔记类（Google Meet「Take notes for me」、Granola「AI notepad，without a meeting bot」、Teams Copilot 会中/会后问答、Zoom Meeting Summary）：主流是**全量/准全量记录 + 异步整理**；问答是用户显式触发（Ask Gemini / 问 Copilot）而不是 AI 自行插话。
- 陪伴类（GPT-Live 的对话层）：目标是低延迟、情绪与韵律、允许 backchannel 和自然抢话；它把任务委托给后台，不把业务规则放进语音提示。
- **记录要的是高召回**（宁可多记，事后可纠错、可分人、可摘要）；**回应要的是高精度**（尤其会议里，一次误应答的社交成本远高于慢半拍）。把「是否记录」挂到「是否回应」的判定后面，是在用高精度闸门伤害高召回目标。上一版已指出 v4 的 Meeting 分支只处理进入 Listener 的语音，这次进一步确认：**记录旁路必须完全独立，且在同意/隐私策略允许下始终运行。**
- 经典 HCI 也早给了原则：Horvitz 的 mixed-initiative 把「考虑用户注意力状态来安排服务时机」列为原则之一，核心是**按期望收益/代价权衡何时行动与何时推迟**，而不是「能帮就弹/能说就说」。对会议里的主动插话，应默认关闭或极保守。

来源：[Google Meet Take notes for me](https://support.google.com/meet/answer/14754931)、[Ask Gemini in Google Meet](https://support.google.com/meet/answer/16024610)、[Granola](https://www.granola.ai/)、[Teams Copilot](https://support.microsoft.com/en-us/teams/copilot/catch-up-on-meetings-with-microsoft-365-copilot-in-teams)、[Horvitz, Principles of Mixed-Initiative User Interfaces](https://www.microsoft.com/en-us/research/publication/principles-mixed-initiative-user-interfaces/)。

## 2. 对上一版 10 条建议逐条压力测试

| 上一版建议 | 判断 | 这次要加深/修正的点 |
|---|---|---|
| 1. 装尺子：分阶段打点、p50/p95、fork 冷热与 seed token | **对且最优先** | 按 OpenAI 的建议，**把「确认音 ack 的首音」与「用户真正需要的有用回答首音」分开统计**；记录「已生成」「已播放」「已进入上下文」三种文本与时长；记录投机草稿的命中率/作废率与额外调用成本。 |
| 2. 停播本地反射化（先暂停/清空，后判听） | **对，但上一版说得不够细** | 停播要「可恢复」：记录精确已播位置/已播文本，保留未播缓冲；假打断/backchannel 从原位置恢复或续播，真打断才丢弃并提交已播历史（Pipecat/LiveKit 的做法）。不要一检测到人声就不可逆清空整段，否则咳嗽、回声、旁人「嗯」都会丢内容。 |
| 3. 加即时 ack 与进度层 | **对，但要防「话痨/幻觉」** | 用计时器驱动的短安抚（Pipecat `WaitReassuranceLLMExtension`：安静 `interval_secs` 且有任务在跑时，LLM 说一句短话或输出静默标记；静默回复不进入 TTS/上下文）。ack 用模板/缓存，不额外跑大模型；进度只来自 W 的已验证事件，带版本，限速，可 `silent`；不要在任务失败时保持静默。 |
| 4. 去掉 Speaker 整轮改写，让 W 输出 `voiceSummary` | **对，但还差一步** | 不只 final：W 在运行中持续发 `ack/progress/final/blocked` 语音事件；能播报就直接流式 TTS，只有缺失/过长/需调整语气时才用**微型、无状态**渲染器兜底。GPT-Live 官方也说：简洁的工具结果不需要再为语音多调一次模型改写；给语音层相关事实即可。 |
| 5. Listener 用小模型 + 小上下文 | **对，但「小模型+提示」还不够** | 级联：规则快路径 → 小模型/专用分类器在 partial 证据上判 → LLM 只处理灰区/高风险；可弃权；证据不足默认静默（会议）或短澄清（1:1）。用**投机预生成**隐藏判停与生成延迟，而不是只靠缩小模型。 |
| 6. 常驻通话会话，W 增量推摘要/进度/结果 | **半对，需修正表述** | 常驻的不是「一个 LLM 对话记录」，而是**有界状态的控制器**（模式、最近轮次、偏好、对谁说证据、任务摘要/版本、播放状态）；它可以跑小模型或专用分类器。只有陪伴/闲聊模式才需要常驻的社交型 S2S 前台。DSH 可见子会话可保留做审计/展示，但不该承载每句话的热推理。 |
| 7. 三档闸门独立（记录/回应/任务） | **对，升级为四平面 + 命令语义** | 记录旁路、回应闸（仅影响语音层）、任务命令总线（唯一进入 W 的写入口）。任务命令显式化并带版本/幂等/回执；`stop talking` ≠ `cancel`；`cancel` 由 W 确认后才播报；`query` 不打断 W。 |
| 8. 会议后处理异步化、说话人归属优先平台身份 | **对** | 补上同意与保留策略、隐私开关；会议中默认不主动发言；会话/笔记不写 W 的长期记忆，除非用户明确保存；多路/平台身份拿得到时优先，声纹只作参考。 |
| 9. 视频通话加视觉证据（头部/注视/口型） | **对，但只是证据** | 本地低帧率、可关闭、无摄像头降级；不把视觉或声纹单独当结论；按场景调权（例如会议中看是否朝向屏幕/设备，比声纹更能说明 device-directed）。 |
| 10. 修 `cancel`/`inject` 动作映射 | **对，是 P0 实现缺陷** | 同时检查超时/失败路径：Listener 失败不再 12 秒沉默，先给短「我没听清/稍等」或按场景静默；Speaker 失败不要退回读全文；任何不可逆动作都必须走确认与幂等。 |

## 3. 响应速度：一个「快」字会掩盖四种完全不同的时间

### 3.1 四种时间与各自的负责层

| 时间 | 从…到… | 负责层 | 业界参照/目标 |
|---|---|---|---|
| **t_stop** 停播 | 用户开口 → 播放真正停止 | 本地反射（AEC/回声门控 + 播放缓冲） | Pipecat：约一个音频写周期内静音；LiveKit：VAD 即暂停，语义只决定是否恢复；目标 p95 **≤200 ms** |
| **t_ack** 确认音 | 用户说完（或明确点名）→ 第一声确认（不是答案） | 规则快路径 + 小模型/投机 + 预合成 ack 缓存 | 行业量级：明确点名/简单请求 **≈1 s** 量级；目标 p50 ≤1.0 s、p95 ≤1.5 s；灰区可到 2 s 左右，超时应兜底 clarify |
| **t_useful** 有用回答 | 用户说完 → 第一句真正回答/结论 | W 执行时间 + 语音事件/TTS | 简单任务争取 p50 ≤1.5–2.0 s；复杂任务时间由 W 决定，用 ack/进度管理等待；**不能拿 ack 首音冒充答案时延** |
| **t_final_audio** 终稿可听 | W 产出可用最终结果 → 用户听到 | W 的 `final.speakable` + 流式 TTS | 目标 p50 ≤1.0 s；若 W 直接产出可播字段且首句先流式合成，可接近 TTS 首包 + 网络 |
| **t_notes** 笔记/摘要 | 会议结束 → 笔记可用 | 异步批处理 | 分钟级可接受；不进实时关键路径 |

### 3.2 新老数字放在一起看

- **人类的自然轮换间隙**：英文对话中顺畅的轮换常在 **200–250 ms** 内（Full-Duplex-Bench 引用的文献并据此取 0.4 s 为宽松上限）。语音 AI 很难做到这个量级，但用户会拿它当潜意识预期。
- **全双工端到端**：Moshi（arXiv:2410.00037）声称理论 160 ms、实际 **200 ms**（需相应 GPU）；它把「听、说、想」放在一个并行流模型里，避免独立 VAD/ASR/LLM/TTS 串联的数秒延迟。但它的语义/任务正确性、可控性另说。
- **判停**：Deepgram Flux 宣称约 **260 ms** 的判停（厂商口径，依赖模型/配置）；火山引擎默认**静音 600 ms** 触发一轮结束，并建议短句 800 ms、长句/复杂对话 1000 ms 以上以配合语义判停。可见「判停阈值」本身就能决定几百毫秒到一秒的体感差异。
- **端到端首音（第三方基准，不是我们实测）**：Apptycoons 180 轮 OpenAI Realtime 测试：Server VAD 500 ms 时 p50 约 0.9–1.0 s；Semantic VAD 默认 eager 约 4.4–4.5 s，eagerness high 约 2.4 s；模型本身约 0.65–0.72 s。说明**语义判停越保守，首音越以秒计**。Cekura 真实通话榜：ElevenLabs Agents 0.86 s、Retell 0.90 s、Gemini Live 1 1.34 s、GPT Realtime 2.1 2.16 s（平台/配置各异，只看量级）。
- **答案 vs 首音**：CellCog 会议实验里提问到第一个声音中位数 1.2–1.3 s，但后台替身固定交接后 3 s 才回复。**首音快 ≠ 答案快**；OpenAI 官方也明确要求把确认音与有用回答分开测量。

### 3.3 三条路径对比：v4 / 上一版目标 / 本次 v5

```text
v4（当前实现）
说完 → 静音断句(约 700ms) → 整段 ASR final → Listener 冷 fork（超时 12s）
     → admission → W 执行（无默认 ack/进度） → W turn/end → Speaker 新冷 fork（超时 15s）
     → 解析/sanitize → TTS 首包 → 出声
抢话：开口 → 客户端 duck（不停止） → 整段 ASR → Listener accepted → 才真正停播

上一版目标（常驻通话会话 + 三闸 + W voiceSummary）
说完/partial → 常驻通话层轻判听（热） → admission → W 执行 → W final(含 voiceSummary)
     → 直接 TTS（失败才轻量 Speaker）；停播本地反射；记录旁路独立
仍保留：判听在「说完」附近才提交；语音主要由 final 触发，运行中靠额外 commentary/ack。

v5（本文建议）
持续：partial 转写/视觉/声学证据 → 规则 → 小模型判听；过 eager 阈值时起草/预合成（不提交）
     本地反射独立：非回声人声 → 立即停/duck、记已播位置；假打断恢复；只提交已播文本
说完/commit：规则或小模型确认 → 提交回应 + （如需）任务命令入总线
     → 语音层立刻 ack（缓存/模板）或回应已提交的投机草稿
     → W 执行并持续发 speech 事件（ack/progress/final/blocked，带任务版本）
     → speakable 直接流式 TTS；缺/过长才微型渲染器兜底
```

**关键差别不在「哪个模型更快」，而在固定开销被消掉了什么：**
- v4：每句最坏要两次重会话冷 fork（Listener + Speaker），且抢话停播要等完整判听。
- 上一版：去掉了冷 fork 与额外 Speaker 调用，但判听仍是一个常驻 LLM 会话在「说完」后做决定，语音仍主要等 final。
- v5：判听在 partial 上并行做，规则/小模型承担大多数；等待被投机预生成填满但不提前发声；停播是本地 0 语义延迟；语音由 W 在运行中持续产生，final 不再过第二个大模型。**没有实测前，不能保证具体毫秒，但固定开销的结构明显更短，且任何失败都有短兜底而不是十几秒沉默。**

### 3.4 建议的目标 SLO（先写进观测面板，再用数据校准）

| 指标 | 建议目标 | 说明 |
|---|---|---|
| 本地抢话停播 p95 | **≤200 ms** | 从非回声人声出现到输出静音；不含网络 |
| 假打断恢复 | **≤1 s** 内恢复/续播，且不丢句 | 误触发后从已播位置继续或重播被截断半句 |
| 明确点名/唤醒词/按钮 → ack 首音 | **p50 ≤1.0 s，p95 ≤1.5 s** | 不含 W 任务时间；无 ack 应短澄清而非沉默 |
| 一般对话回应（灰区）→ 首音 | **p50 ≤1.5 s，p95 ≤2.5 s** | 达不到就降级为 clarify/defer 或先用短确认 |
| 任务被接受 → W 开始执行 | **≤200 ms**（本地事件投递） | 与语音 ack 并行，不互相阻塞 |
| W 产出可用 final → 可听首句 | **p50 ≤1.0 s，p95 ≤1.5 s** | speakable 已给且 TTS 流式；不含 W 自身耗时 |
| 会议回应误触发（未点名/旁人互聊） | 越低越好，**<1% 作为长期目标**（先测基线） | 用独立回归集测量，不与记录召回混算 |
| 会议笔记覆盖率 | 非 backchannel 有效发言 **≥95%** | 记录旁路覆盖率；说话人归属另行评估 |

这些数字是基于业界量级与架构给出的**起点**，不是承诺。我们还没有本项目的分阶段实测数据；任何「已经够快/不够快」的结论都应等打点数据。

## 4. v5 的落地细节

### 4.1 任务命令语义（示例）

| 用户说 | 语音层（D0/D2） | 任务总线 → W | 语音反馈 |
|---|---|---|---|
| 「小满，帮我订周五下午三点」 | 规则/判听：respond + new task | `new`（或 `steer` 若已有同类进行中） | 立刻 ack「好，我看一下」；完成发 final |
| 「等一下，改成周三」 | 先停播（若她在说话）；判为 amend | `amend{base_version, 新参数}`；旧版本结果丢弃 | 「好，改周三」在 W 接受后；完成再报结果 |
| 「先别做了」 | 若她正在说话：可能只是 stop talking；结合语境/明确「取消任务」才 cancel | `cancel{task_id}`；W 确认实际停止 | 只有 W 确认才说「已停下」；否则说「正在停」 |
| 「停」/「别说了」 | 仅停止朗读/让出，不进入任务总线 | 无 | 停止播放；不取消任务 |
| 「刚才那个怎么样了」 | respond（quiz） | `query{task_id}` 只读 | 根据 W 状态短答；不打断 W |
| 「顺便记一下周五要交报告」 | 记录 + 可回应 | `note` 或 `queue`（若需要后续提醒） | 短确认；不重复朗读已记内容 |
| 旁人互聊/会议非点名 | 默认 listen；记录旁路照常 | 无 | 静默 |

### 4.2 三模式（同一个内核，不同阈值）

| 模式 | 语音入口 | 默认行为 | 任务/回应策略 |
|---|---|---|---|
| **陪伴 / 1:1 闲聊** | 可选社交 S2S 全双工前台（GPT-Live/Gemini Live/Seeduplex 类）或级联 TTS | 默认回应；允许 backchannel、适度主动 | 闲聊不写 W 任务；涉及工具/长任务才委托 W；情绪韵律由语音层负责 |
| **工作任务** | 级联为主（S2S 可选只做 ack/短句） | 先 ack、再执行；进展只播已验证里程碑 | 命令总线显式化；不可逆动作确认；final 给 speakable；结果以 W 版本为准 |
| **会议 / 多人** | 级联；默认不启用 S2S 主动发言 | 记录旁路始终（需同意）；默认静默，点名/直接问才答 | 回应误触发代价极高 → 阈值更高；能拿到平台身份/多路音频优先；笔记异步、与回应无关 |

### 4.3 语音作为 W 的一等输出：示意事件

```json
{"type":"ack","taskId":"t_1","version":1,"speakable":"好，我来看一下。","source":"template"}
{"type":"progress","taskId":"t_1","version":2,"verified":true,"silent":false,"speakable":"已经查到了，周三下午有两个空位。"}
{"type":"final","taskId":"t_1","version":3,"speakable":"改好了，周三下午三点，林医生。","canonical":"完整结果与依据（仅屏幕/日志）…","uiOnly":["链接、表格、长解释…"]}
```

原则：`ack` 先走缓存/模板；`progress` 只能来自已验证事实，限速、可静默；`final` 的 `speakable` 由 W 自己产出（不额外调 Speaker 改写），默认 ≤2–3 句、结论先行；`canonical` 与屏幕内容完整保留；只把实际播出的内容写入通话历史。如果 W 没给出合格的 `speakable`，再用微型渲染器（只输入 final 事实与目标句数，不继承 W 全史）兜底。

### 4.4 为什么不是「全部换成 S2S」

OpenAI 官方《Voice agents》把三种架构的适用场景写得很清楚：GPT-Live 适合「全双工对话 + 独立后台」；Realtime API 适合「语音、推理、工具在一个会话」；**链式管线（STT → agent → TTS）适合需要检查/转换中间文本、替换每个组件、以及在模型回应前做策略检查/权限审批的场景**。我们这个项目是「陪伴 + 工作任务 + 会议」三合一：工作要求可审计、可替换模型、权限与事实源在 W；会议要求高精度静默与全量记录；陪伴才最吃原生全双工。**所以最优不是一个模型打天下，而是模式化的混合：陪伴可上 S2S 前台，工作与会议保持可控级联，共用同一个 W 与同一份状态。** 豆包 Seeduplex 的混合编排（每次对话同时给外挂 LLM 与端到端模型，有工具决策用外挂 LLM，否则用 S2S 输出）是这一思路的工业先例。

## 5. 什么情况下这个判断会错

1. **全双工模型在多人/噪声场景的 addressee 与工具可靠性大幅提升**（例如 GPT-Live/Gemini Live/Seeduplex 在 Full-Duplex-Bench 的 talking-to-others 与背景声上同时达到高守场 + 低误接，并原生支持可审计的工具委托）：那时热控制层可以收进 S2S 前台，只需保留 W 与应用权限。当前证据还不支持。
2. **延迟预算宽松**（例如按住说话的对讲式交互、用户不介意 2–3 s）：简单的链式管线可能更便宜、更好维护，不必上投机与复杂控制层。
3. **必须完全离线/隐私优先**：大型 S2S 不可用；本地小模型 + 本地 ASR/TTS 的级联更现实，但要接受自然度与准确率折中。
4. **会议平台能提供多路音频、发言者身份、日历与屏幕上下文**：addressee 与说话人归属会容易很多，应优先使用平台元数据，而不是硬做远场声纹。
5. **动作风险极高**（金融、医疗、发消息）：取消/修改必须更保守，确认优先，甚至牺牲语音自然度；此时最优更偏向「先复述确认再执行」。

## 6. 建议的落地顺序与验证

**P0（先量、先修明显错误）**
1. 打点：`speech_start/end → ASR partial/final → gate → admission → W start/turn end → speech event → TTS first packet → client audible → played`；分别统计 ack 与 useful answer；记录投机命中/作废与额外调用成本。
2. 停播本地反射 + 可恢复：保存已播位置、未播缓冲；误打断/backchannel 恢复；上下文只写已播文本。
3. W 先产出 `speakable`（开始是 final 内嵌字段即可）+ 缓存 ack；去掉主路径 Speaker 整轮改写。
4. 修 `cancel`/`inject` 映射；失败兜底：不长时间沉默、不读全文。

**P1（结构优化）**
5. 级联判听：规则 → 小模型/分类器 → LLM 灰区；有界状态；三模式阈值。
6. 投机预生成：partial 上起草/预取；未确认不发声/不入历史；不触发不可逆动作。
7. 任务命令总线：`steer/queue/amend/cancel/query`，版本/幂等/回执；W 语音事件流（ack/progress/final/blocked）。
8. 记录旁路独立：同意下全量转写 → 异步笔记；会议默认静默。

**P2（按数据决定）**
9. 长任务定时安抚（WaitReassurance 式；可静默）；视觉证据；说话人归属；可选社交 S2S 前台。
10. 用真实通话日志做离线回放/影子模式校准阈值，再做 A/B；先证明快没有伤任务正确率与打断体验。

**评测场景至少覆盖**：直接叫人/点名、旁人互聊、背景 TV/音乐、真实抢话、backchannel（嗯嗯/好的）、假打断（咳嗽/闭口音）、长停顿思考、纠正改期、取消任务、说「停」但不想取消、任务中追问进度、会议点名、方言/噪声/网络抖动。指标分开算：误应答率、漏应答率、真打断停播时延、假打断恢复率、任务完成率、改参数/取消正确率、重复不可逆动作率、首音/有用答案时延、笔记覆盖率、语音字数/时长、用户打断频率。

## 7. 来源与证据等级

**同行评审/学术评测**
- Full-Duplex-Bench v1.5: Evaluating Overlap Handling for Full-Duplex Speech Models — https://arxiv.org/abs/2507.23159 （arXiv 2026-04 v4；四场景五系统自动评测；本文引用其场景比率与结论）
- Full-Duplex-Bench: A Benchmark to Evaluate Full-duplex Spoken Dialogue Models on Turn-taking Capabilities — https://arxiv.org/abs/2503.04721 （v3；含 Freeze-Omni 显式回合模块、Gemini Live TOR 0.655 等）
- LLM-Enhanced Dialogue Management for Full-Duplex Spoken Dialogue Systems — https://arxiv.org/abs/2502.14145 （0.5B 语义 VAD 对话管理器，四控制 token）
- Moshi: a speech-text foundation model for real-time dialogue — https://arxiv.org/abs/2410.00037 （理论 160 ms、实际 200 ms，作者自报）
- Acoustic-Based Automatic Addressee Detection for Technical Systems: A Review — https://www.frontiersin.org/journals/computer-science/articles/10.3389/fcomp.2022.831784/full （2022 系统综述，23 篇纳入）
- Device-directed Utterance Detection — https://arxiv.org/abs/1808.02504 （声学 + ASR 1-best 双 LSTM）
- Horvitz, Principles of Mixed-Initiative User Interfaces (CHI 1999) — https://www.microsoft.com/en-us/research/publication/principles-mixed-initiative-user-interfaces/

**厂商官方文档（一手机制说明；性能数字多为厂商口径）**
- OpenAI: Voice agents（三种架构选择、评估与延迟打点、ack 与有用回答分开测）— https://developers.openai.com/api/docs/guides/voice-agents.md
- OpenAI: Delegation and tools in GPT-Live（后台继续、应用决定完成/取消、commentary/thinking、抑制自动确认、简洁结果无需额外改写调用、投机查询与丢弃过期结果）— https://developers.openai.com/api/docs/guides/live-delegation.md
- OpenAI: Prompting GPT-Live（Backchannel/Interruption/Delegation policy、停止说话 vs 取消任务、上下文简洁）— https://developers.openai.com/api/docs/guides/live-prompting.md
- OpenAI Training: GPT-Live（全双工每秒多次决定说/停/听）— https://developers.openai.com/api/training/gpt-live
- Microsoft Learn: What is GPT-Live?（全双工、后台继续、应用持有权限/业务记录/持久任务状态）— https://learn.microsoft.com/en-us/azure/foundry/openai/concepts/gpt-live
- Deepgram: Flux STT Eager End-of-Turn（EagerEndOfTurn/TurnResumed、draft not finalize、额外 LLM 调用）— https://developers.deepgram.com/docs/flux/voice-agent-eager-eot.md
- Deepgram: Flux STT 状态机 — https://developers.deepgram.com/docs/flux/state.md
- Deepgram: Flux STT End-of-turn 参数（eot_threshold、eager_eot_threshold、eot_timeout_ms）— https://developers.deepgram.com/docs/flux/configuration.md
- Deepgram: Flux STT Getting started（宣称约 260ms 判停）— https://developers.deepgram.com/docs/flux/quickstart.md
- Pipecat: Interruptions（立即取消/清空/flush、不可打断帧、cancel_on_interruption、只提交已播文本）— https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md
- Pipecat: User Turn Strategies（EagerUserTurnStrategies 投机与撤回、默认 Smart Turn v3、speech timeout 0.6s）— https://docs.pipecat.ai/api-reference/server/utilities/turn-management/user-turn-strategies.md
- Pipecat: Wait Reassurance（后台长任务等待时的短句安抚/静默标记）— https://docs.pipecat.ai/api-reference/server/utilities/turn-management/wait-reassurance.md
- LiveKit: Turns overview（多模态 turn detector 默认、adaptive interruption、假打断恢复）— https://docs.livekit.io/agents/build/turns/
- 火山引擎: 判停与对话触发（默认 600ms、AIVAD 语义判停、Prefill、场景建议）— https://docs.volcengine.com/docs/real-time-communication/turn-end-detection-and-dialog-triggering?lang=zh
- 火山引擎: 接入端到端实时语音大模型（Seeduplex 3.0，纯端到端与混合编排：外挂 LLM 决定工具调用，否则用端到端输出）— https://docs.volcengine.com/docs/real-time-communication/integrate-end-to-end-real-time-speech-llm?lang=zh
- StepFun: Bidirectional Realtime Voice（server_vad 默认关闭、silence_duration_ms 默认 100ms 等）— https://platform.stepfun.ai/docs/en/api-reference/realtime/chat
- StepFun: StepAudio 3 Realtime cookbook（speech_started 清空播放缓冲、标记旧响应作废）— https://platform.stepfun.ai/cookbook/stepaudio-3-realtime
- Temporal: Workflow message passing（Query/Signal/Update 语义）— https://docs.temporal.io/workflow-execution/message-passing
- Google Meet Help: Take notes for me — https://support.google.com/meet/answer/14754931 ; Ask Gemini in Google Meet — https://support.google.com/meet/answer/16024610
- Granola 官网（无需会议机器人的 AI notepad）— https://www.granola.ai/
- Zoom Support: Using Meeting Summary with AI — https://support.zoom.com/hc/en/article?id=zm_kb&sysparm_article=KB0058013
- Microsoft Support: Catch up on meetings with Copilot in Teams（会中/会后回答问题）— https://support.microsoft.com/en-us/teams/copilot/catch-up-on-meetings-with-microsoft-365-copilot-in-teams

**第三方基准/厂商自报（非同行评审，仅作量级参照）**
- Apptycoons: Voice Agent Latency Benchmark 2026 — https://apptycoons.com/research/voice-agent-latency-benchmark （Server VAD vs Semantic VAD，180 轮）
- Cekura: Speech-to-Speech Benchmark — https://benchmarks.cekura.ai/speech-to-speech/real-calls/openai-realtime （真实人类通话首音 p50）
- CellCog: GPT-Live-1.1 vs GPT-Live-1 — https://cellcog.ai/blog/gpt-live-1-1-vs-gpt-live-1/ （680 通脚本会议实验，厂商自报）
- webrtcHacks: Measuring the response latency of OpenAI's WebRTC-based Realtime API（2025-04，约 1.7 s、3 个手工样本）— https://webrtchacks.com/measuring-the-response-latency-of-openais-webrtc-based-real-time-api/

**本项目依据（读码/设计稿核实，未改动）**
- v4 设计与自审：[2026-12-18-visible-call-branches-design.md](2026-12-18-visible-call-branches-design.md)、[2026-12-18-call-branches-flow.svg](2026-12-18-call-branches-flow.svg)
- 当前配置：[config.js](../../dsh-plugin/lysmor-companion/src/config.js) `callBranches`：enabled=true、fork、listenerTimeoutMs=12000、speakerTimeoutMs=15000、talkTimeoutMs=12000、meetingTimeoutMs=10000、maxTokens 160/320/160/160、listenerMinConfidence=0.65、meetingMode=false、retryStaleOnce=true、fallbackSpeech=true
- 上一版调研：[2026-12-18-call-branch-industry-research.md](2026-12-18-call-branch-industry-research.md)；上一版目标架构图：[2026-12-18-call-branch-target-architecture.svg](2026-12-18-call-branch-target-architecture.svg)
- 既有链路的时延/打断背景：[2026-12-17-realtime-latency.md](2026-12-17-realtime-latency.md)、[2026-12-18-research-full-duplex.md](2026-12-18-research-full-duplex.md)、[2026-12-18-research-speaker-addressee.md](2026-12-18-research-speaker-addressee.md)

**核实限制**：以上外部文档与论文均为 2026-12-18 访问/检索；不同厂商的默认值、模型版本和能力矩阵会变。Full-Duplex-Bench 是受控自动评测，不是我们项目的真实通话；CellCog 是厂商自报且为英文合成语音。本项目尚无分阶段 p50/p95 实测，本文的 SLO 与「更快」均为基于架构与外部量级的推断，需要 P0 打点验证。
## 8. v5 首轮落地记录（2026-12-18）

已按本报告 P0 + P1 的主要结构改代码：

- **终稿语音不再等第二个冷 fork**：新增 `src/turn/call-speech.js`，优先读 W 的显式 `speakable`（JSON / `语音：` 行），没有则本地抽取前 1–2 句、清掉 Markdown/代码/链接/路径，抽不到才用固定短模板；`callBranches.speechMode` 默认 `local`，旧 Speaker 分支仅保留为 `branch` 可选兼容。`turn-stopping` 立即入 TTS 队列，`turn/end completed` 做幂等兜底（修复此前分支通话只有文字没有语音的调度缺口）。
- **ack 与 useful answer 分离**：`/voice/say` 接受工作/新任务/注记后立即入队模板 ack（“好，我看一下。”等），与 W 执行并行；final 由 `dispatchCallFinalSpeech` 另走语音事件。
- **热控制分层**：新增 `src/turn/call-control.js`，顺序为确定性规则（会议未点名、唤醒词、确认音、回声、明确停播/取消、寒暄/任务）→ 短上下文轻量分类器（`classifierBudgetMs` 默认 800）→ 可见 Listener 分支兜底；有界热状态只保留最近 4 条已说/指令，不再靠越滚越大的 LLM 记录。
- **动作语义修正**：`yield`（停/别说了/停一下）只停朗读，不 cancel W 任务；`cancel`（取消/别做了）才取消任务；`inject/note` 映射到不唤醒的注记路线；灰区分支失败保持静默，不再默认注入 W。
- **本地反射**：客户端分支 barge 在语义裁定前保持 duck（静音+冻结位置），不再因一句短静音自动恢复；`ignored` 恢复续播，`accepted` 才 commit 停播；ASR 失败/丢弃/空文本会恢复。
- **观测**：新增 `call.final.render`、`call.ack.queue` 打点，`/voice/status` 的 `callBranches.stats` 暴露 fastRuleCalls/classifierCalls/finalSpeechCalls/finalSpeechFallbacks/ackQueued。

验证：新增 `tests/call-speech.test.mjs`、`tests/call-control.test.mjs`、`tests/call-speech-wiring.test.mjs`；插件全量测试 979 项（978 pass / 1 skip / 0 fail）；真实 MiMo 流式 TTS 冒烟返回 11 个音频分块、176640 字节、约 1.46s。

本轮尚未实现（保持为后续 P1/P2）：partial 上的投机预生成/预合成与撤回、完整任务命令总线（version/幂等回执）、W 原生内嵌 speakable 输出（当前由本地渲染器兼容抽取）、真实通话 p50/p95 数据校准。
