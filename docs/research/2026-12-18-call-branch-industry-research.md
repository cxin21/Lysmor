# 音视频通话分支：业界设计对照与响应速度评估（2026-12-18）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 回答的问题：别的 AI 助理 / 语音 Agent / 会议助理，怎么处理「通话主体判断、要不要回应、要不要打断并插入原工作」？我们的 v4「可见通话分支」是不是最优？响应速度有没有问题？
> 证据口径：访问日期 2026-12-18；优先引用官方文档与厂商工程博客原文；第三方 benchmark 明确标注为第三方自报；「我们」指当前工作区 v4 设计稿与代码，真实宿主 / 真实通话时延尚未实测，因此速度结论是**结构性判断 + 业界参照**，不是对我们实测 p50/p95 的判决。
> 关联文档：[可见通话分支设计](2026-12-18-visible-call-branches-design.md)、[通话轮次/打断调研](2026-12-18-research-full-duplex.md)、[说话人/对谁说话调研](2026-12-18-research-speaker-addressee.md)、[实时延迟调研](2026-12-17-realtime-latency.md)。

## 0. 一页结论

1. **方向是对的**：把「通话对话」和「主会话 W 执行任务」分成两层，W 仍是唯一执行者、唯一事实源；口语稿只是派生展示，不写回记忆；不整篇照读。这正是 OpenAI 2026 年 GPT-Live 的「full-duplex 对话模型 + backend delegation」架构，也是 Gemini Live 新模型在做的「边聊边后台推理」。
2. **机制不是最优**：我们把「通话导演 Listener」和「语音表达 Speaker」做成了**每次 W 版本变化就冻结、下一次冷 fork、继承 W 完整已完成轮次和同款模型**的可见子会话；而 GPT-Live / Gemini Live / LiveKit / Pipecat 都把「轮次判断、打断、语音表达」放在**常驻、轻量、热状态**的通话层。
3. **响应速度有结构性风险，且目前没有数据证明没问题**：工作指令路径是「说完 → 静音断句 → 整段 ASR → Listener fork → admission → W 执行 → turn/end → Speaker 新 fork → TTS 首包」。其中 Listener、Speaker 都是冷启动重型分支，W 执行期间默认没有即时口头确认；配置里的 Listener 12 s / Speaker 15 s 只是超时上限，不是可用延迟目标。
4. **打断路径也偏慢**：客户端在分支模式下只用声纹/声学做 duck（压低播放），要等服务端 Listener 判定 accepted 才真正停播。业界主流是**先立即停播/清空未播 TTS（反射），再判断是不是真打断、要不要恢复或取消任务**。
5. **会议记录路径不完整**：我们的 Meeting 分支只处理「进入 Listener 的语音」，而 stop / backchannel 快路径根本不进 Listener；这会让会议笔记漏句。Google Meet、Granola、Otter 等会议助理是**全量旁路记录 + 异步整理**，与「要不要回应」完全解耦。
6. **最值得先做的不是换更大的模型**，而是：① 立刻停播与语义判定解耦；② 加即时 ack / 可核实的进度播报；③ 去掉 Speaker 的额外整轮改写（让 W 在最终输出里直接带 voiceSummary，Speaker 只做兜底）；④ Listener 用小模型 + 小上下文；⑤ 把「每个 W 版本 fork 一次」改成「常驻通话会话 + 从 W 增量接收摘要 / 进度 / 结果」。

## 1. 业界把这件事拆成了五个独立问题

### 1.1 五个问题，五种机制，不能混成一个「要不要回应」

| # | 问题 | 业界典型机制 | 关键事实 |
|---|---|---|---|
| 1 | 有没有人在说、说完了吗（endpointing） | 服务端 VAD、语义 VAD、turn detector、Smart Turn | OpenAI Realtime 有 `server_vad`（静音计时）与 `semantic_vad`（语义分类器判断「是否说完」，按概率提前或等超时）；`eagerness` 控制多快接话，`create_response` / `interrupt_response` 是对话模式开关 |
| 2 | 是不是对我说的、我该不该主动接（addressee / proactivity） | 唤醒词 / 按钮；声学设备指向模型；视觉注视/头部朝向；模型级 proactivity；系统提示策略 | **语义 VAD 不回答这个问题**，它只判断「这句说完了没有」；Gemini Live 的 Proactive audio 明确写「模型可以主动决定不回应不相关的内容」；Alexa Conversation Mode 用头部朝向 + 音频 DVAD 判断 device-directed speech 和是否期待回应 |
| 3 | 要不要停掉当前朗读（barge-in / 抢话） | 本地 VAD 立即停播 + 清空缓冲；忽略词 / 最短词数 / 预测模型区分 backchannel 与真打断；假打断恢复 | LiveKit adaptive interruption 专门区分真 barge-in 与「嗯嗯、好的」；ElevenLabs 有 interruption ignore terms；Pipecat 抢话时立即取消在途 LLM/TTS 并 flush 未播音频 |
| 4 | 要不要改原任务：插入、排队、纠正、取消（task steering） | 任务/语音分离；后台工作默认继续；应用决定 cancel；工具级取消开关；结果版本化 | GPT-Live 明确：「停止说话」只是让语音层让出，「取消预订」才是后台动作；打断语音后后台继续跑，由应用决定完成还是取消。Pipecat 里函数调用只有 `cancel_on_interruption=True` 才随打断取消，`FunctionCallResultFrame` 默认保留 |
| 5 | 怎么说出来（speech rendering） | 语音层即时 ack、进度 commentary、把已验证结果改写成口语、流式 TTS | GPT-Live：自动确认（`acknowledgement_delay_ms` 可调，可发空 thinking 抑制）、`session.commentary.append` 让模型改写后说、`session.thinking.append` 只给静默上下文；官方还建议后台「答案保持简洁，避免额外调用只为了改写成口语」 |

**一句话：轮次（说完）≠ 对谁说 ≠ 该回应 ≠ 停播 ≠ 改任务。** 我们 v4 用一个 Listener 同时回答 2、4，又让客户端 duck 等 Listener 决定 3；这是把可以并行的独立判断串成了一条长链。

### 1.2 与我们最接近的业界架构：GPT-Live 的「对话层 + 后台委托」

OpenAI 在 2026 年推出的 GPT-Live（文档当前为 `gpt-live-1.1`）就是「语音对话」与「推理/工具/任务」分离：

- **GPT-Live 负责说**：能边听边说（full duplex），听、说、决定何时请后台帮忙；用 `session.instructions` 描述说话风格与委托策略。
- **后台负责做**：可以是 Responses 模型，也可以接你自己的 agent / harness（client delegation）。后台可以继续工作，即使用户打断了助手说话；**由应用决定继续完成还是取消**（官方原文：Backend work can continue when the caller interrupts the assistant; your application decides whether to finish or cancel it）。
- **说话策略是明确分开的提示段**：`Backchannel policy`（听者反馈）、`Interruption policy`（被抢话时让出）、`Delegation policy`（何时交后台）。示例委托策略写：「需要后台能力或仔细推理时委托；能凭对话或仍有效的结果回答时不委托；等待期间不要猜结果」。
- **背景声 / 旁人对话**：官方给的提示配方是「Do not treat a cough, music, or nearby conversation as a new request」；「只响应选定请求」场景写「Respond when the user asks about [supported topic] or addresses you directly. Otherwise, keep listening.」——**这是模型提示级策略，不是硬保证**。
- **即时反馈**：后台任务运行时，可以用 `session.commentary.append` 提供「想让模型说出来」的已核实更新（如“我在查可预约时间”“订好了周四下午两点”）；`session.thinking.append` 提供不必说出的进度/事实；`session.thinking.append` 空内容可抑制待发的自动确认。文档示例给 `acknowledgement_delay_ms: 800`，给应用留时间决定要不要自动 ack。
- **结果改写**：`commentary.append` 的内容是**训练模型去改写（paraphrase）**的，不是逐字念；若必须逐字读（法律披露等）另有 exact 路径。官方延迟优化建议后台「Return the facts and status... Avoid long explanations and extra model calls just to rewrite results for speech.」——**不要把改写口语做成又一轮昂贵调用**。
- **投机与过期**：官方建议应用可从转写增量提前做 speculative lookup（例如用户还在说偏好时先查可用性），但「later speech can change the request. Discard outdated results」；纠错/改期时后台更新 active task，忽略旧请求结果。
- **打断不是取消**：提示指南明确「Handle changes to a task separately from interruptions to speech. 'Stop talking' asks the assistant to yield; 'Cancel my booking' asks the backend to take an action... Stopping speech leaves backend work running.」；还提醒 GPT-Live 的提示只能鼓励让出，不能精确控制何时停止，模型可能在打断后短暂继续说——需要实测。

**这对我们的映射非常直接**：W 就是「backend agent」，我们的 Talk/Listener/Speaker 合起来是 GPT-Live 的「voice conversation」；我们的 admission（steer/inject/followup/cancel）对应它的 delegation/steer/cancel。差别在于：GPT-Live 的对话层是一个**常驻的全双工语音会话**，后台结果通过事件注入让它改写；我们是**每遇到 W 更新就冷 fork 一个文本子会话**来做判断和改写。

### 1.3 Gemini Live：proactivity 与异步调度进入了模型原生能力

- **Proactive audio**：Gemini 文档原文「When this feature is enabled, Gemini can proactively decide not to respond if the content is not relevant.」当前文档标注：在 Gemini Live 1、Gemini 4 Live、Gemini 3.8 Live 等较新模型上**永久启用**（传 `proactive_audio: false` 会报错）；在 Gemini 2.5 Flash Live 上可配置；Gemini 3.1 Flash Live Preview 不支持。也就是「不相关就不接话」正从应用侧提示变成模型内建行为。
- **异步函数调用 / 后台推理**：能力对照表列出较新模型支持 `NON_BLOCKING` 异步函数调用（默认），以及函数响应调度 `SILENT`、`WHEN_IDLE`、`INTERRUPTED`；部分模型支持「后台推理期间的口头进度更新（Spoken progress updates during background reasoning）」。含义是：工具/任务在后台跑时对话不冻结，进度何时说、何时静默是调度策略，而不是等工具返回再统一开口。
- **Duplex 1**：文档描述为「full-duplex overlapping audio-visual stream」（v1beta，Live Interactions API），同时说明这种全双工自动轮次模型**不提供自定义 VAD 旋钮**，与旧的 turn-based + barge-in 模型不同。行业前沿在把轮次/打断/回应做成语音模型原生能力，而不是外挂一个文本大模型当裁判。
- 对我们：即使不自研语音模型，也可以借鉴其**能力分层**——判听/停播用专用小模型或本地模型；后台任务异步；进度是显式的调度策略。

### 1.4 编排框架（LiveKit / Pipecat / ElevenLabs）：把反射与语义判定分层

| 框架 | 轮次 / 说完 | 抢话 / 打断 | 任务与历史 |
|---|---|---|---|
| **LiveKit Agents** | 默认启用多模态 turn detector（同时看语义和声学线索），并叠 VAD；文档建议多数场景用 turn detector，**VAD-only 仅用于最小延迟**或 turn detector 不支持的语言；也可把轮次交给 Realtime 模型服务端 | 默认 `interruption.enabled=true`；`adaptive` 模式（Cloud/dev + STT 默认）区分真打断与 backchannel；VAD 检测到语音即暂停朗读，假打断可恢复 | 工具可标记 `CANCELLABLE`；不可打断语音 `allow_interruptions=False`；区分「暂停朗读」与取消工作 |
| **Pipecat** | Smart Turn v3：本地 ONNX 模型，据官方文档可在普通 CPU 快速推理，识别语调与语言线索判断轮次结束；配 Silero VAD | 用户开口立即广播 `InterruptionFrame`：取消在途 LLM、清空 TTS 缓冲、丢弃未播音频，官方称「roughly one audio write」内静音；`interruptible=False` 的帧（如 `FunctionCallResultFrame`）保留；函数调用仅 `cancel_on_interruption=True` 时取消 | `enable_interruptions=False` 只是不打断当前朗读，用户说的话仍转写并作为正常轮次排队；上下文只提交**实际已播出的**文本 |
| **ElevenLabs Agents** | turn eagerness（eager/normal 等）控制多快接话；嘈杂环境检测 | interruption ignore terms：用户只回「okay / got it」时继续说不算打断，「okay, wait」仍能打断；可整体禁用打断（法律披露等场景） | Soft timeout：LLM 慢时先说「嗯…让我想想」类 filler，避免尴尬静默；LLM 结果到了再继续说 |

**共同模式：停播是本地/即时的反射，语义只决定「要不要接、要不要恢复、要不要取消任务」；不是先跑语义模型再决定停不停。**

### 1.5 通话主体判断：声纹不是答案，业界用多模态证据

- **Alexa Conversation Mode**（Amazon Science，2021）：不用唤醒词时，靠**视觉设备指向 + 音频 DVAD** 判断 customer speech 是否 directed at the device、是否 expected a reply。视觉侧估计视野内每个人的头部朝向；音频侧用可分离 CNN 输入 log frequency filterbank energies 判断是否在对设备说。官方称加入 DVAD 后相对纯视觉方案显著降低误唤醒（如环境噪声误唤醒降约 80%、Alexa 自身回答触发误唤醒降约 42%）。它也明确指出多人场景更难：一句「How about a comedy?」可能是对 Alexa 说，也可能是对另一个人说。
- **Gemini Proactive audio**：由多模态模型自己判断内容是否相关（见上）。
- **GPT-Live**：提示级策略 + 全双工语音模型；没有把声纹当开关。
- **CellCog 生产实验**（厂商自报，2026-11-19，英文、合成人声、脚本化 30 秒会议，共 680 通）：让 GPT-Live 做会议里的「声音前台」，背后有 AI employee 作答。前 560 通中：
  - 直接提问被交给后台：GPT-Live-1 为 **134/160（84%）**，GPT-Live-1.1 为 **91/160（57%）**；1.1 自己回答 **67/160（42%）**，其中 14 次承认不知道或需要查；1 自己回答 26 次（16%）。后台没信息时，声音前台自己答就出现编造评审人姓名。
  - 两人互相聊天、从未叫它时，**完全静默**只有 GPT-Live-1 **35/80（44%）**、1.1 **19/80（24%）**；1.1 多数只是插一两个词（43/80 说 1–2 个词，18/80 说 3 个词以上）。
  - 别人聊过之后有人直接提问：交接 39/40 与 38/40；空房间保持安静 40/40 与 39/40；从提问到**第一个声音**中位数 1.3 s 与 1.2 s（他们后台替身固定在交接后 3 s 回复，所以这不是「得到答案」的时延）。
  - 结论：**即使是 2026 年前沿的全双工语音模型，提示级的「该不该接、该不该交给后台」仍不稳定**；模型版本更新会让交接率大幅漂移，必须用真实会议场景做回归。我们的 Listener 用文本模型 + 提示，不会自动更好；需要评测集而不是只靠 prompt。

### 1.6 会议助理：主流是「只记不抢话」的旁路平面

- Google Meet 的 **Take notes for me**：Gemini 在通话中记笔记并整理到 Google Docs；它是笔记功能，不是会议里的发言者。
- **Granola**：主打「AI notepad」，用电脑系统音频，不需要会议机器人入会；记录/行动项/可检索。
- **Otter**：AI Notetaker、转写、说话人识别、跨会议问答；交互发生在会后/侧栏，而不是在会议里抢着说话。
- 对我们的启示：**会议记录与「是否回应」是两种不同召回率的任务**。记录要尽量全（高召回、可异步、可后处理）；回应要极保守（高精度、实时）。用同一个 Listener 门控同时决定两者，必然二选一：要么漏记，要么为了记全而在不该说话时更激进。

## 2. 对照我们的 v4：哪些做对了，哪些不是最优

### 2.1 逐项对照

| 设计点 | 我们的 v4 | 业界对照 | 判定 |
|---|---|---|---|
| 通话层与执行层分离 | 可见子代理分支做 Listener/Talk/Speaker/Meeting；W 唯一执行与写回 | GPT-Live：语音前台 + backend delegation；Gemini Live：对话模型 + 异步工具/后台推理 | **方向正确** |
| 唯一事实源 | W canonical final 写回鱼脑记忆；Speaker 口语稿只是派生展示 | GPT-Live 区分 transcript / played audio / backend progress；Pipecat 只把实际播出文本写入上下文 | **正确** |
| 不整篇照读 | 分支模式关闭 W 流式/整轮 TTS；Speaker 输出短口语稿；失败给固定短模板或静音，绝不退回读全文 | GPT-Live commentary 改写；ElevenLabs soft timeout 用短 filler 过渡 | **原则正确，但实现多了一次串行改写调用** |
| 声纹只作证据 | `voiceprint-other` 不封死语义；声纹只是 Listener 提示字段；唤醒词/称呼/停止词规则快路径 | Alexa：视觉 + 声学 DVAD；Gemini：多模态 proactivity；GPT-Live：提示策略 | **方向正确；视频场景缺视觉证据** |
| 会议默认只记不答 | `meetingMode` 默认关；开启后明确称呼/直接提问才 respond；主人对旁人指令不自动插入 | Google Meet / Granola / Otter：只记不抢话；GPT-Live 的 selected-requests 提示 | **原则正确；采集门控不完整** |
| 分支生命周期 | 同一 W 版本复用；W seq 任一增加 → 旧分支冻结保留、下一次从最新 W 重新 `startActivation`；stale 丢弃并最多重试一次 | GPT-Live / Gemini 是一个持续会话，后台状态以增量事件注入；不要求每次后台更新就重建对话状态 | **不是最优：通话最忙时分支最冷、通话记忆被切碎** |
| 分支模型与上下文 | 继承 W 的 preset/模型（默认 `reasoningEffort: off`）；fork seed 是 W 已完成轮次；prompt 另外再塞 digest、最近已说、finalText 等 | LiveKit 多模态 turn detector、Pipecat Smart Turn v3（本地小模型）、ElevenLabs/OpenAI 的专用实时模型 | **过重：判听/改写不需要也不应该携带完整 W 历史** |
| 超时与失败 | Listener 12000 ms、Speaker 15000 ms、Talk 12000 ms、Meeting 10000 ms；Listener 失败/非法/stale → 不回应不插入；Speaker 失败 → 短模板或静音 | 会话级首音目标通常约 1 s 量级；ElevenLabs 在 LLM 慢时先给 filler | **超时值离对话可用性太远；fail-safe 对 W 安全，对通话体验不友好** |
| 打断 | 分支模式客户端只 duck；`/voice/say` 返回 accepted 才停播并上报打断，ignored 恢复 | Pipecat 立即取消/清空；LiveKit VAD 即暂停再判真/假打断；ElevenLabs ignore terms | **反了：停播等了整条 ASR+LLM 判定** |
| 动作落地 | 设计有 steer_work/cancel/inject 等 action；实现 `routeClassifier` 只归并成 work/talk/note/newtask；模型返回 cancel 或 inject 可能落到 work 路径 | GPT-Live 明确区分语音让出、任务取消、纠正更新 active task；Pipecat 工具取消有独立开关 | **设计对、落地有缺口（实现偏差）** |

### 2.2 不是「我们的方向错了」，而是「载体选得太重」

v4 的设计动机是：让通话里的判断和表达也**可见、可审计、可继承上下文**，这在 DSH 里用 fork 子代理是最顺手的做法。但 GPT-Live 的经验说明：**对话层需要的不是 W 的全量历史，而是持续的通话状态 + 当前任务摘要 + 已验证的进度/结果**。我们 prompt 里已经自己带了 digest、recentSpoken、finalText 这些精简字段，说明这些信息足够；fork 进来的 W 完整 seed 对 Listener/Speaker 是冗余上下文，只会增加预填充 token、首 token 延迟和成本。

更关键的是生命周期耦合：

- W 每完成一个工具轮/任务，`session.seq` 就前进；**这正是 W 最忙、用户最可能插话或追问的时候**。此时旧 Listener/Talk/Speaker 全部冻结，下一次请求必须从最新 W 冷 fork。
- 冷 fork 意味着新的模型调用、新的 prefilling（seed 比上次更大）；而热分支在 W 安静时才有用——需求曲线正好相反。
- 被冻结的分支还保留着通话中的判断历史（比如用户说过「我在开会，别接话」「那是我朋友」）；新 fork 的 seed 只来自 W，而 Talk/ignore/note 类语音通常不写进 W，于是新分支**不知道刚才通话里发生过什么**，只能靠 prompt 里的最近已说摘要。
- 结果是：通话记忆碎片化、重复误判、stale 重试再花一轮。GPT-Live 的对话会话是一个连续体，W 的状态通过 `thinking/commentary` 增量注入；Gemini Live 的新模型更把对话与后台推理放在同一实时会话里。

### 2.3 会议记录：门控位置放错了

- 设计稿写明：`callBranches.meetingMode` 开启后，每条进入 Listener 的语音会异步交给 Meeting 分支生成笔记；快路径 `stop/backchannel` 的语音不会进入 Meeting。
- 问题：会议里大量内容恰恰是旁人之间的讨论、短应答、停顿，这些要么被规则快路径吞掉，要么被 Listener 判为 `target=other/ignore` 后根本不到 Meeting。
- 正确拆法：**采集/转写旁路始终开启**，全量（或按 VAD 切段）进入异步笔记队列；Meeting 不需要先经过「是否回应」的判听。回应是另一条从同一份转写派生出的门控。Granola / Otter / Google Meet 的笔记都不是「先判断要不要回答再决定记不记」。
- 说话人归属：我们目前没有说话人分离、不保存录音、不生成会末总结；声纹只作参考是对的。会议笔记若要分人，应优先用会议平台身份/日历/多模态，再考虑离线 diarization；不要用声纹直接下身份结论。

## 3. 响应速度：问题在哪、业界是什么量级

### 3.1 我们的两条关键路径（按当前代码/配置）

**A. 通话中用户说了一句工作指令**

```text
用户开口
  → 本地 VAD；静音窗口（既有链路约 700 ms）
  → 整段 ASR（非流式，拿到 final 文本）
  → /voice/say：重排/去重；分支模式只有 stop/backchannel 等确定规则走快路径
  → Listener 分支：W 忙时大概率是冷 fork（继承 W 模型/preset + 完整已完成轮次 seed + prompt 摘要）
     预算：maxTokens 160，reasoningEffort off，超时 12000 ms
  → 解析 JSON、校验置信度/freshness → admission
  → W 执行（任务耗时不可控；期间没有面向用户的即时口头确认）
  → W turn/end（seq 前进）
  → Speaker 分支：因为 W seq 刚前进，几乎必然是新的冷 fork；输入 canonical final（截到 6000 字）+ 摘要
     预算：maxTokens 320，超时 15000 ms
  → 解析 SpeechPlan → splitter/sanitize/cap → TTS 队列 → TTS 首包 → 出声
```

**结论**：对工作指令，用户听到第一句话的时间 ≈ 断句 + 整段 ASR + 判听(可能冷 fork) + W 任务时间 + Speaker(必然冷 fork) + TTS 首包。W 任务时间是刚性的；但前后两端我们各自又加了一次「冷分支模型调用」。如果 W 只是回答一个很快的问题，固定开销可能比 W 本身还长。

**B. 用户抢话 / 想打断**

```text
用户开口 → 客户端声学/声纹证据触发 duck（压低播放，不停止）
  → 仍要等服务端 ASR final → Listener 判定 accepted
  → 才真正停播并上报打断；ignored 则恢复播放
```

对「小满说到一半，阿澈说：等一下，改成周三」这种正常打断，停播延迟包含整段 ASR + 判听；用户会感觉「她还在说 / 只是变小声了」。业界把停播当本地反射（Pipecat：一个音频写周期量级；LiveKit：VAD 检测到语音即暂停），语义只决定是否恢复、是否回应、是否改任务。

### 3.2 我们的时间预算与目标差距

| 指标 | 当前配置/事实 | 业界参照 | 评价 |
|---|---|---|---|
| 本地停播 | 等 Listener accepted；此前仅 duck | Pipecat 立即取消在途 LLM/TTS 并 flush 未播音频；LiveKit VAD 即暂停朗读 | **最该先改** |
| 判听上限 | Listener 超时 12000 ms | 对话首音常在 1 s 量级；语义保守设置可达 2–4 s（见 3.3） | 12 s 不是延迟目标；最坏会长时间沉默 |
| 任务完成后的终稿首音 | Speaker 超时 15000 ms；W turn/end 后新 fork | GPT-Live 用常驻会话 commentary 改写；ElevenLabs 慢时先 filler | 预算太宽；冷 fork 叠加 |
| W 执行期间的反馈 | 默认无口头 ack / 进度；只等 turn/end | GPT-Live 自动确认可配、commentary 进度；ElevenLabs soft timeout filler | **缺一层** |
| 实测 p50/p95 | 设计稿标注真实宿主、真实浏览器探针尚未执行；无分阶段打点数据 | 第三方 benchmark 可作量级参照 | **不能声称快或慢到具体毫秒，必须补尺子** |

### 3.3 业界延迟数字（第三方/厂商自报，非我们实测）

| 来源与口径 | 数字 | 说明 |
|---|---|---|
| Apptycoons 第一方基准，2026-10-26，OpenAI Realtime 180 轮，从用户音频结束到回复首音 | Server VAD 500 ms：gpt-realtime-2.1 **p50 1.0 s**（p90 1.2 s）；mini **0.9 s**（p90 1.1 s）。Semantic VAD 默认 eagerness：**4.5 s / 4.4 s**；eagerness high：**2.4 s / 2.4 s**。模型本身耗时约 0.65–0.72 s；轮次判定 p50：server VAD 0.3 s，semantic 默认 3.8 s，high 1.7 s | 说明**轮次判定设置主导首音等待**；语义判停越保守，延迟越以秒计 |
| Cekura Speech-to-Speech 真实人类通话榜（第三方，访问日 2026-12-18 页面） | GPT Realtime 2.1 p50 **2.16 s**（p90 2.94 s）；Gemini Live 1 **1.34 s**（p90 1.58）；ElevenLabs Agents **0.86 s**（p90 1.10）；Retell Agents **0.90 s**（p90 1.19） | 不同平台配置/工具不同，只作量级参照；说明成熟托管语音 Agent 首音约 1 s 上下 |
| webrtcHacks 手工抓包（2025-04，OpenAI Realtime WebRTC，仅 3 个样本） | 约 **1.7 s** | 早期版本、样本小，仅作历史对照 |
| CellCog 会议实验（厂商自报，2026-11-19，680 通脚本电话） | 从提问到第一个声音中位数 **1.2–1.3 s**；后台替身在交接后固定 **3 s** 才回复 | 「首音快」不等于「答案快」；且该实验里直接提问只有 57%–84% 被正确交给后台，说明判听/交接本身是瓶颈与风险 |

**解读**：

1. 行业里「首音约 1 s」是正常水平；用最保守的语义 VAD 可能掉到 4 s 以上，所以 LiveKit / Pipecat / ElevenLabs 都提供快路径 + 更聪明的打断/忽略策略，而不是把所有情况交给最重的语义判断。
2. 我们的 12 s / 15 s 是**安全超时**，不是目标。真正的问题是架构上默认路径就要过两次冷分支模型调用，且没有 ack/进度兜底；即使典型值不是 12 s，也很难稳定在 1 s 量级。
3. 语音表达（Speaker）本可以几乎不增加端到端时间：GPT-Live 明确建议后台返回简洁答案、避免为了改写成语音再额外调用模型；我们的做法是 W 给长文，再新 fork 一个继承 W 的模型改写成 320 token 的口语稿，正好是它建议避免的那条路。

## 4. 建议：保留 v4 的正确内核，换掉重载体

![建议目标架构：通话平面 / 工作平面分离](2026-12-18-call-branch-target-architecture.png)

图：[可编辑 SVG](2026-12-18-call-branch-target-architecture.svg)｜[PNG](2026-12-18-call-branch-target-architecture.png)。这是**建议目标架构**，不是当前已实现架构。

### P0：不推翻 v4 也能先做的（收益最大）

1. **先装尺子**：在通话路径打点 `t_speech_end → t_asr_final → t_listener_enqueue/first_token/end → t_admission → t_w_turn_end → t_speaker_enqueue/first_token/end → t_tts_first_audio → t_audible`，按 work/talk/note/stop 分路统计 p50/p95；同时记录 fork 是冷启还是复用、seed token 数。没有这些数据不要调超时。
2. **停播本地反射化**：VAD/声学触发先立即暂停播放并缓存未播音频（或淡出+清空），不等 ASR/Listener；随后判听结果决定：backchannel/other → 继续或丢弃已生成未播部分；真打断 → 提交截断（只把实际播出的写入历史）并进入回应/任务闸。参考 LiveKit/Pipecat/ElevenLabs 的 ignore terms 与假打断恢复。
3. **加即时 ack 与进度层**：work 指令一旦被规则或 Listener 接受，通话层立即给一句预录/短 TTS 的「好，我看一下」；W 执行期间用已验证的里程碑做简短 commentary（不猜结果、不承诺未完成的事）；Listener 失败时不要 12 s 静默，改为短停顿提示或请用户重说。
4. **去掉 Speaker 的额外整轮改写**：让 W 在最终输出中同时产出 `voiceSummary`（屏幕仍显示完整 canonical final）；有 voiceSummary 时直接 sanitize→TTS，无/过长时才让轻量 Speaker 兜底。Speaker 用独立小模型 + 小上下文（finalText + 最近已说），超时降到秒级（建议 ≤2–3 s，需实测）；首句就绪即流式 TTS，不等整段口语稿。
5. **Listener 减重**：用小模型/专用分类器或规则+小模型融合，上下文只给「通话策略 + 最近通话 + 当前任务摘要 + 声学/视觉证据」，不要把 W 完整 fork seed 当判听上下文。DSH 可见性若必须保留，可让可见分支只做审计/展示，推理走轻量通道（或自定义 provider 只带精简 seed）。
6. **修动作映射**：`routeClassifier` 必须保留 `cancel` / `inject` 等 action 语义；为每种 action 写「规则未命中、模型返回」的回归测试，避免 `cancel` 落到 `work`。

### P1：结构性改动（把「分支」变成真正的通话平面）

7. **常驻通话会话，而不是每 W 版本 fork**：通话开始时 fork 一次（或建一个持续子会话）；之后 W 的更新以**增量事件**推给它：状态摘要、已验证进度、完成结果 + 版本号；它自己的判听/闲聊/已说历史一直累积。W 的结果带版本，旧版本结果被新任务/纠正覆盖时丢弃即可，不必冻结整个对话层。这对应 GPT-Live 的 `thinking/commentary` 与 Gemini 的异步调度。
8. **三档闸门独立**：记录闸（全量音频/转写旁路 → 异步会议笔记/会末摘要，不依赖判听）；回应闸（Talk/直接答复，只影响通话层）；任务闸（唯一改 W 的 admission）。三者可同时发生：用户说「记一下，然后帮我改周五」→ 记录闸记下，任务闸改 W，回应闸给 ack。
9. **会议后处理异步化**：批量转写/纠错/分人/摘要放离线或低优先级队列；说话人归属优先用会议平台身份、日历、多模态证据，声纹仅作参考。
10. **视频通话加视觉证据**：若摄像头帧可用，加入头部朝向/注视/口型/是否面向屏幕等**本地、低帧率**证据，仅作为判听融合特征（参考 Alexa 的视觉+音频融合），不要上传整段视频；同时保留隐私开关与「无摄像头时降级」路径。

### 建议的验收指标（起点，需用实测校准）

- 本地抢话停播：从用户开口到播放停止 ≤ 100–200 ms；假打断恢复不丢句。
- 明确被叫到（唤醒词/称呼/按钮）到 ack 首音：≈ 1 s 内；普通语义判听到回应首音：p50 ≤ 1.5 s、p95 ≤ 3 s（若达不到，就应快路径多承担、灰区明确说「稍等」）。
- W 完成（turn/end）到终稿首音：p50 ≤ 1–1.5 s，p95 ≤ 3 s；Speaker 不得成为主路径。
- 会议笔记召回：对非 backchannel 的有效发言覆盖率 ≥ 95%，不能因 Listener ignore/快路径漏记；回应 precision 单独评测，不拿记录召回换抢话率。
- 判听回归集至少覆盖：旁人对话、电视/录音、主人对旁人下指令、会议直接点名、纠正改期、长停顿、假打断、方言/噪声。

## 5. 来源

**官方文档（一手）**
- OpenAI：Getting started with GPT-Live — https://developers.openai.com/api/docs/guides/live.md
- OpenAI：Prompting GPT-Live（Backchannel / Interruption / Delegation policy、背景噪声、selected requests、stop talking vs cancel task）— https://developers.openai.com/api/docs/guides/live-prompting.md
- OpenAI：Delegation and tools in GPT-Live（自动确认、commentary/thinking、打断后后台继续、投机查询、避免额外改写调用）— https://developers.openai.com/api/docs/guides/live-delegation.md
- OpenAI：Managing GPT-Live sessions（上下文摘要、播放/转写/后台进度分开）— https://developers.openai.com/api/docs/guides/live-conversations.md
- OpenAI：Voice agents（GPT-Live / Realtime / chained pipeline 三种架构）— https://developers.openai.com/api/docs/guides/voice-agents.md
- OpenAI：Voice activity detection（server_vad / semantic_vad / eagerness / create_response / interrupt_response）— https://platform.openai.com/docs/guides/realtime-vad （canonical: https://developers.openai.com/api/docs/guides/realtime-vad）
- Google：Gemini Live API capabilities guide（Proactive audio、NON_BLOCKING 异步函数调用、SILENT/WHEN_IDLE/INTERRUPTED、Duplex 1、后台推理口头进度）— https://ai.google.dev/gemini-api/docs/live-guide
- LiveKit：Turns overview（多模态 turn detector、VAD-only 最小延迟、adaptive interruption、假打断恢复）— https://docs.livekit.io/agents/build/turns/
- Pipecat：Smart Turn Overview（v3 本地 ONNX、语调/语言线索）— https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview
- Pipecat：Interruptions（立即取消/清空/flush、不可打断帧、函数取消开关、只提交已播文本）— https://docs.pipecat.ai/pipecat/fundamentals/interruptions
- ElevenLabs：Conversation flow（soft timeout filler、interruption ignore terms、turn eagerness、嘈杂环境检测）— https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow
- Amazon Science：New Alexa feature enables natural, multiparty interactions（Conversation Mode 视觉+音频 DVAD、device-directedness）— https://www.amazon.science/blog/new-alexa-feature-enables-natural-multiparty-interactions
- Google Meet Help："Take notes for me" in Google Meet — https://support.google.com/meet/answer/14754931
- Granola 官网（无需会议机器人的 AI 记事本）— https://www.granola.ai/
- Otter 官网（AI Notetaker / 转写 / 说话人识别）— https://otter.ai/

**第三方 / 厂商自报（非同行评审，数字为原文自报）**
- Apptycoons：Voice Agent Latency Benchmark 2026: OpenAI Realtime API（180 轮，server/semantic VAD 对照）— https://apptycoons.com/research/voice-agent-latency-benchmark
- Cekura：GPT Realtime 2.1 on Speech-to-Speech Benchmark（真实人类通话首音 p50/p90/p95 对比）— https://benchmarks.cekura.ai/speech-to-speech/real-calls/openai-realtime
- CellCog：GPT-Live-1.1 vs GPT-Live-1: We Ran 680 Test Calls（会议声音前台交接率、旁人说话静默率、首音中位数）— https://cellcog.ai/blog/gpt-live-1-1-vs-gpt-live-1/
- webrtcHacks：Measuring the response latency of OpenAIs WebRTC-based Realtime API（2025-04，约 1.7 s，3 个手工样本）— https://webrtchacks.com/measuring-the-response-latency-of-openais-webrtc-based-real-time-api/

**本项目现状（读码 / 文档核实）**
- v4 设计：[2026-12-18-visible-call-branches-design.md](2026-12-18-visible-call-branches-design.md)（§C3 实时打断 vs 分支回合慢、§C13 预算、§C15 事件关联）
- 配置默认值：[config.js](../../dsh-plugin/lysmor-companion/src/config.js) `callBranches`（listenerTimeoutMs 12000、speakerTimeoutMs 15000、talkTimeoutMs 12000、meetingTimeoutMs 10000、reasoningEffort off、maxTokens 160/320/160/160）
- 提示构造：[branch-protocol.js](../../dsh-plugin/lysmor-companion/src/turn/branch-protocol.js) `buildListenerPrompt` / `buildSpeakerPrompt` / `buildTalkPrompt` / `buildMeetingPrompt`
- 既有链路打点与等待：[2026-12-17-realtime-latency.md](2026-12-17-realtime-latency.md)（约 700 ms 静音断句、整段 ASR、工具轮静默等）
- 既有打断/全双工调研：[2026-12-18-research-full-duplex.md](2026-12-18-research-full-duplex.md)；对谁说话调研：[2026-12-18-research-speaker-addressee.md](2026-12-18-research-speaker-addressee.md)

**核实限制**：官方页面可能随版本更新（尤其模型名、默认值、能力对照表）；第三方基准的测试脚本、地区、模型版本与生产环境不同；CellCog 为厂商自报且是英文合成语音；我们没有复跑任何外部基准，也没有测到 v4 的真实 p50/p95。