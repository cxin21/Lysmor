# 全双工语音对话：轮次判定、打断、AEC 与对 Lysmor 的启示（2026-12-18）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 调研日期：**2026-12-18**｜只做联网调研，不改代码、不写 git。
> 方法：直接 web_fetch 官方文档/源码/论文页；打不开的页面只保留搜索摘要并明确标注，不把摘要当全文。
> 核实级别：**A = web_fetch 成功（官方文档/源码/论文页）**；**B = web_fetch 成功但为厂商博客/README 自述**；**C = 仅搜索摘要或未能打开**。
> 本文延迟/准确率数字均为原文自报，未复现；厂商文档默认值可能随版本变化。

## 0. 一页结论

1. 2026 年主流不再是“VAD 静音计时”单点，而是分层级联：VAD → endpointing/轮次模型 →（可选）语义/声学 turn model 或 STT 内置 turn detection → 打断门控。LiveKit、Pipecat、OpenAI、Deepgram、AssemblyAI、Speechmatics、ElevenLabs、Gemini 都提供了多层旋钮。
2. “说完”与“打断”是两条不同的判定。LiveKit 文档明确：VAD 只做语音活动；turn detector 判断用户是否说完；打断判断用户是否在抢话。Pipecat 也把 turn start（是否打断）与 turn stop（是否说完）分开。
3. 成熟产品的打断默认是“先停、再决定是否恢复”，而不是“永久取消一切”：LiveKit 默认暂停朗读并在假打断（2s 无转写）后恢复；Pipecat 广播 InterruptionFrame 取消 LLM/TTS/队列但保留不可打断帧；OpenAI 区分 interrupt_response、response.cancel 与 conversation.item.truncate。
4. “真的取消生成”与“只压低/暂停”是策略选择：主流框架提供门控（时长/词数/声学模型/词表）、暂停/恢复、取消+截断、工具级不可打断；**音量 duck 不是主流框架标准原语**，只在个别工程博客/小项目中出现（见 §4.1）。
5. 假打断恢复的三种成熟做法：①暂停后恢复（LiveKit resume_false_interruption）；②投机生成先算不播、确认后再播（LiveKit preemptive generation、Deepgram EagerEndOfTurn 草稿、Timbal speculative generation）；③取消草稿（Deepgram TurnResumed、Timbal 丢弃未确认回复）。
6. 历史只记“用户实际听到的”是行业共识：LiveKit 截断到已播部分；Pipecat 只提交已播文本；OpenAI 用 conversation.item.truncate 的 audio_end_ms；Timbal 标记 interrupted 并保留已听文本；RoomKit 记录 played_ms 而不是按比例切字符串。
7. AEC 必须放在打断判定之前：Deepgram 建议优先用浏览器/OS 原生 AEC（getUserMedia({echoCancellation:true})），并指出 AEC 需要播放参考信号与时间对齐；RoomKit 用“前 6 秒播放期内，与已播回复逐词相同的转写视为回声”的软件 echo guard 兜底；过激 AEC 会同时削弱用户双讲语音，使 barge-in 更难。
8. 对 Lysmor 最重要的一条：把“工作线继续跑”与“通话线是否出声/是否插入”解耦；用户说话先经过回声门 + 短时门控 + backchannel 判定 + 相关性路由，再决定 ignore / 仅更新状态 / steer 进当前轮 / cancel+followup / 直接回答 / hold；不要一听到声音就 agent.cancel()，也不要把所有插话都排到下一轮。

## 1. 主流框架与托管服务的 turn detection / endpointing

### 1.1 LiveKit Agents（Apache-2.0，GitHub API 2026-12-18：15,622 stars，pushed 2026-12-17）

- 默认：AgentSession 自动启用多模态 TurnDetector；它同时读“agent 上一条消息 + 用户本轮音频（语调、音高、节奏）+ 轮次时长”。v1 完整模型只在 LiveKit Inference 提供；v1-mini 本地 CPU 运行。支持 14 种语言，含中文。若未设置且 LLM 是带服务端 turn detection 的 realtime 模型，则用模型自带检测。
- 模式：turn_detector 模型、realtime_llm（OpenAI Realtime / Gemini Live 自带）、vad、stt（AssemblyAI / Deepgram Flux 等 STT 内置）、manual（session.interrupt()/clear_user_turn()/commit_user_turn()）。
- endpointing 默认：固定 min_delay=0.5s / max_delay=3.0s；启用多模态 turn detector 后为 0.3s / 2.5s。dynamic 用 EMA（alpha=0.9）在区间内自适应。若模型约 1 秒内未返回预测，会话直接提交轮次；v1 超时默认回退 v1-mini 并在本会话粘滞。
- 打断默认：interruption.enabled=True；mode=adaptive 在 LiveKit Cloud 或 dev mode 且使用 STT 时默认启用，否则 vad。VAD 模式：检测到用户语音即暂停 agent 朗读，min_duration=0.5s、min_words=0。有 VAD 插件时 VAD 是触发信号，interim 不触发、final 始终可触发；没有 VAD 插件时 interim 也可触发。
- 假打断：false_interruption_timeout=2.0s，resume_false_interruption=True：检测到打断但用户在 2s 内无转写，则从停下的位置恢复朗读。
- adaptive 模型：基于音频区分真实 barge-in 与 backchannel（“uh-huh/okay/right”）；在 agent 开始说话后短暂抑制自适应、改用 VAD 门；backchannel_boundary 默认 (1.0, 1.0) 秒，处理句首纠正被误判与句尾迟到转写被丢弃。
- 不可打断语音与队列：say(..., allow_interruptions=False) 或 run_ctx.disallow_interruptions()；session.interrupt() 按播放顺序打断队列，遇到第一个不可打断项即停，该项及其后继续播；force 才清空整个队列。
- 工具：ToolFlag.CANCELLABLE 允许 LLM 取消运行中工具；工具内可 disallow_interruptions() 保护有外部副作用的调用；默认工具可被用户语音打断。
- 投机生成：preemptive_generation.enabled=True，preemptive_tts=False，max_speech_duration=10.0s，max_retries=3：最终转写到达即提前算 LLM，但只在确认后采用；长轮次跳过。
- 事件：user_interruption_detected（带 probability）、agent_false_interruption、user_state_changed、agent_state_changed（listening/thinking/speaking 等）。
- 来源：[Turns overview](https://docs.livekit.io/agents/build/turns/)、[Turn detector](https://docs.livekit.io/agents/logic/turns/turn-detector/)、[Adaptive interruption handling](https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/)、[Tuning](https://docs.livekit.io/agents/logic/turns/tuning/)、[Silero VAD plugin](https://docs.livekit.io/agents/logic/turns/vad/)、[Tool definition](https://docs.livekit.io/agents/logic/tools/definition/)（均 A）。

### 1.2 Pipecat（BSD-2-Clause，GitHub API：17,878 stars，pushed 2026-12-17）

- 默认 turn stop：TurnAnalyzerUserTurnStopStrategy + LocalSmartTurnAnalyzerV3（自 v0.0.102 起为默认）；VAD 用 Silero，默认 stop_secs=0.2。
- turn 策略：开始侧可用 VAD、转写回退（VAD 没触发但来了转写）、最少词数；结束侧可用 Smart Turn、SpeechTimeoutUserTurnStopStrategy（如 0.6s）、或 turn completeness（FilterIncompleteUserTurnStrategies 让会话 LLM 标 complete/incomplete，或 ClassifierUserTurnStrategies 用小分类器）。
- 组合规则：start 侧任一策略先决定即开始；stop 侧默认所有策略都同意才结束（可设 StrategyMode.FIRST 改为最先决定者）；用户再说话会清除已做出的部分决定。
- 打断：用户 turn start 策略且 enable_interruptions=True 时广播 InterruptionFrame：每个处理器立即取消当前任务并丢弃排队 DataFrame/ControlFrame；interruptible=False 的帧（如 FunctionCallResultFrame、EndFrame）保留；LLM 流式生成中断，cancel_on_interruption=True 的工具调用取消并发 FunctionCallCancelFrame；TTS 停合成、清文本聚合与时间戳、丢待发；transport 清未播音频。背景混音只清 bot 语音。
- 空转写打断：咳嗽/噪声打断但无转写时，默认让 LLM 再跑一次，让 bot 请对方重复或续说，避免对话卡住；可设 empty_user_turn=None 或自定义 EmptyUserTurnConfig。
- 上下文：输出 transport 随播放推进发 TTSTextFrame，未播文本不进上下文；打断时只把已播部分作为 assistant 消息提交。
- 关闭打断：VADUserTurnStartStrategy(enable_interruptions=False) 只是不取消当前轮；用户语音仍会被转写并作为正常 turn 处理，回复排队等当前朗读结束。若想连内容都丢掉，需用 mute 策略（AlwaysUserMuteStrategy、FirstSpeechUserMuteStrategy）。
- backchannel/最少词：MinWordsUserTurnStartStrategy(min_words=3) 可让“okay/yeah”不打断；也可用 Krisp VIVA Interruption Prediction 策略区分真打断与 acknowledgment。
- 工具：@tool_options(cancel_on_interruption=False) 使工具异步执行、不阻塞对话；结果在对话已推进后以 developer message 注入并触发新一次推理；cancellable_by_llm 默认 False，仅在异步工具下有意义。默认 cancel_on_interruption=True：同步，用户打断即取消。
- 来源：[Speech Input & Turn Detection](https://docs.pipecat.ai/pipecat/learn/speech-input.md)、[Interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md)、[Function calling](https://docs.pipecat.ai/pipecat/learn/function-calling.md)、[Smart Turn overview](https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview.md)（均 A）。

### 1.3 OpenAI Realtime API

- 两种 VAD：server_vad 按静音分段；semantic_vad 用语义分类器按“用户是否说完”的概率分段，概率低时等超时，概率高时不等；文档称后者更不容易在用户说话中打断或在没说完时切转写。
- 配置位置：session.update 的 session.audio.input.turn_detection；默认 server_vad。server_vad 参数：threshold（0–1）、prefix_padding_ms、silence_duration_ms、create_response、interrupt_response（示例值 0.5 / 300ms / 500ms）。semantic_vad 参数：eagerness（auto 默认=medium、low、high）、create_response、interrupt_response。
- 事件：input_audio_buffer.speech_started/stopped；create_response 与 interrupt_response 仅对话模式有效，转写模式 VAD 只切音频。
- 打断与截断：对话指南称默认 VAD 检测到用户说话即取消正在进行的响应并在说完后自动新建响应；interrupt_response: false 时 VAD 仍发事件但响应继续，由应用决定何时打断。
- WebRTC/SIP：服务端管理输出音频缓冲，知道已播多少，用户打断时自动截断未播音频。WebSocket：客户端必须：① speech_started 时立即停播并丢该 item 排队音频，记录已播毫秒数；② 发 conversation.item.truncate（item_id、content_index、audio_end_ms）移除未播部分（音频与对应文本）；③ 生成中的响应用 response.cancel；服务端返回 response.done 且 response.status=cancelled；不要等该事件才停播或截断。
- 注意：文档说明模型无法精确对齐转写与音频，truncate 会按音频切点一并去掉未播文本。
- 来源：[Voice activity detection (VAD)](https://developers.openai.com/api/docs/guides/realtime-vad.md)、[Realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations.md)（均 A；经 platform.openai.com 重定向抓取）。

### 1.4 Deepgram Flux（托管 STT，内建 turn detection）

- 状态机：StartOfTurn → EagerEndOfTurn → TurnResumed → … → EndOfTurn；Update 约每 0.25s 转写音频发一次；EagerEndOfTurn 必含非空转写；TurnResumed 只能跟在 EagerEndOfTurn 后；EndOfTurn 转写必与紧邻的 EagerEndOfTurn 相同（若变了必先发 TurnResumed）；EndOfTurn 的 trigger 为 model / manual / timeout。
- 参数：eot_threshold 0.5–1.0，默认 0.7（Voice Agent API 默认 0.8）；eager_eot_threshold 0.3–0.9，默认未设（不启用 eager）；eot_timeout_ms 500–60000，默认 5000。仅当设置了 eager_eot_threshold 才有 EagerEndOfTurn/TurnResumed。eager_eot_threshold 必须 ≤ eot_threshold。
- eager 用法：EagerEndOfTurn 只起草/准备回复；TurnResumed 视为取消信号，取消进行中的回复并等下一次；EndOfTurn 才定稿交付；文档称 EagerEndOfTurn 转写与随后 EndOfTurn 完全一致（无 TurnResumed 时），可缓存复用；成本是更多 LLM 调用。
- barge-in：文档推荐用 StartOfTurn 触发打断，理由是它保证非空转写，比外部 VAD 更少被静音/噪声误触发；外部 VAD 只在需要最低延迟且能容忍更高误触发时使用。Nova-3 流式建议：interim 至少 2 个词或 final 至少 1 个词。
- 来源：[Flux state machine](https://developers.deepgram.com/docs/flux/state.md)、[End-of-turn parameters](https://developers.deepgram.com/docs/flux/configuration.md)、[Eager EOT](https://developers.deepgram.com/docs/flux/voice-agent-eager-eot.md)、[Feature overview](https://developers.deepgram.com/docs/flux/feature-overview.md)、[Audio preprocessing & barge-in](https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in.md)（均 A）。

### 1.5 ElevenLabs Agents

- Conversation flow：turn_timeout（“Take turn after silence”，1–30 秒）；soft_timeout_config：LLM 超过 timeout_seconds（示例 3s）未返回则先播一句 filler（如“Hhmmmm...yeah.”），每轮只触发一次，LLM 返回后仍播正式回复。
- 打断：在 Agent 的 Client Events 里选择是否允许 interruption；interruption_ignore_terms 词表可让“okay / got it”等不打断，而“Okay, wait”仍可打断（wait 不在表内）；预设类别：Acknowledgements、Openers、Confirmations；最多 300 条/agent，每条 ≤20 字符，大小写/标点/全半角归一；merge_with_default_ignore_terms 决定是否并入默认词表。
- Turn eagerness：patient / normal / eager 三档；文档称助手在收到足够词与语言模型输出的逗号后就开始说，而非等完整句。
- Noisy environment detection（Enterprise）：模型在整段通话中检测用户背景中的“第二个人声”；触发时若正在说则停止当前回复（禁打断的回复先说完），再播固定提示，且该提示用户不可打断；每通最多一次。
- 工具打断：interruption_mode 三档：allow（默认，任何时候可打断）、disable_during_tool（仅工具执行期间不可打断，后续回复可打断）、disable_during_tool_and_turn（工具+后续回复都不可打断）；并行多工具取最严格；disable_interruptions 为已弃用布尔别名。
- 来源：[Conversation flow](https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow.md)、[Tool interruptions](https://elevenlabs.io/docs/eleven-agents/customization/tools/tool-configuration/tool-interruptions.md)（均 A，经 .md 抓取）。

### 1.6 Gemini Live API（Google）

- 两代对话范式：gemini-live-1 为 turn-based dialogue with barge-in（GA）；gemini-live-duplex-1（v1beta，2026-12-18 文档标注 not for always-on applications）为 full-duplex overlapping audio-visual stream，连续 24kHz 音频、没有 output.interrupted、自动 turn-taking 且不提供自定义 VAD 旋钮。
- 自动 VAD 配置（Live Interactions / BidiGenerateContent）：start_of_speech_sensitivity、end_of_speech_sensitivity、prefix_padding_ms、silence_duration_ms、activity_handling（start_of_activity_interrupts 或 no_interruption）。文档示例：prefix_padding_ms=20、silence_duration_ms=100。
- 手动/混合 VAD：手动模式发 activity_start/activity_end（WebSocket 支持；WebRTC 拒绝）；Hybrid VAD：服务端保留自动开始检测（带 prefix padding 防吞开头），客户端 VAD 检测到结束时发 audio_stream_end，服务端立即定稿，客户端 VAD 未触发则服务端 VAD 兜底；文档警告客户端阈值过激会截断语音。
- 响应信号：BidiGenerateContent 有 turn_complete 与 interaction_status；Live Interactions 处理 output.audio.stop、output.interrupted、interaction.status_update；Duplex 1 无 output.interrupted，WebSocket 建议播放缓冲保持约 250ms。
- 来源：[Live API capabilities](https://ai.google.dev/gemini-api/docs/live-api/capabilities?hl=en)、[Live interactions](https://ai.google.dev/gemini-api/docs/live-api/live-interactions?hl=en)、[Full-duplex guide](https://ai.google.dev/gemini-api/docs/live-api/duplex?hl=en)（均 A；部分页面首次抓取超时，重试成功）。

### 1.7 Speechmatics

- Realtime STT（Enhanced/Standard）：conversation_config.end_of_utterance_silence_trigger 0–2 秒（0 关闭）；按服务端词级时间戳倒计时，新词到达则重置，静默达标发 final 后再发 EndOfUtterance；建议语音 AI 0.5–0.8s、听写 0.8–1.2s，并保持小于 max_delay。Melia 1 不支持自动静默检测，需客户端 ForceEndOfUtterance。
- Agent STT：StartOfTurn 在第一个词而非第一个声音时发出（咳嗽/关门不会开 turn）；SpeechStarted/SpeechEnded 仅在 vad 模式且只表示语音活动，不是轮次边界，用于打断/UI 反馈，决定回复要看 EndOfTurn。
- 谁结束 turn：turn_config.turn_detection_mode：vad（默认，服务端，默认等 0.2s，可设 min_turn_silence 0.2–3s；VAD 本身不可配）或 external（客户端发 ForceEndOfUtterance 带音频时间戳；不运行 VAD，不发 SpeechStarted/Ended；不发就永不 EndOfTurn）。
- 来源：[Realtime turn detection](https://docs.speechmatics.com/speech-to-text/realtime/turn-detection.md)、[Agent STT turn detection](https://docs.speechmatics.com/speech-to-text/agent-stt/turn-detection.md)（均 A）。

### 1.8 AssemblyAI

- 模型：assemblyai-stt-3-7-realtime-agent；文档称 turn detection 不只靠静默，还基于已说内容判断是否说完（entity-aware endpointing）。
- 两个静默阈值：min_turn_silence（静默到此值即做 end-of-turn 检查；若读起来完整则结束，否则发 partial 保持 turn 打开）与 max_turn_silence（到点强制结束）。mode 预设：min_latency（128/640ms）、balanced（128/1280ms）、max_accuracy（512/1280ms；3.7-realtime 上 max 为 2560ms）。
- entity-aware：turn 以电话号、账号、邮箱、拼写名字、地址、日期等“可能还没说完的实体”结尾时保持打开；文档自报在 Universal-3.6 Pro balanced 下将 phone-number entity error 7.0%→2.2%，median EOT latency 不变，但约十分之一 held turn 的 p90 从 0.83s→1.64s（未复现）。
- 事件：每 turn 一次 SpeechStarted、多个 partial Turn（end_of_turn:false）、一个 final Turn（end_of_turn:true）；SpeechStarted 仅在模型产出真实转写后发出，故文档称它是可靠 barge-in 信号（噪声本身不触发；3.7-Realtime 偶有例外）。
- 打断敏感度：vad_threshold（默认 0.2，越高越不易被噪声/自身 TTS 误触发）、interruption_delay（0–1000ms，默认 0）；噪声或自身 TTS 触发误打断时提高二者或启用 Voice Focus；手动模式用 ForceEndpoint（仅 3.7-realtime-agent 支持，其他模型报 3006）。
- 来源：[Turn Detection](https://www.assemblyai.com/docs/streaming/turn-detection.md)、[Best practices for voice agents](https://www.assemblyai.com/docs/voice-agents/best-practices.md)（均 A）。

### 1.9 横向对照（按“是否可迁移到本地/插件”粗排）

| 方案 | 轮次判定核心 | 打断触发 | 假打断/恢复 | 是否托管/封闭 |
|---|---|---|---|---|
| LiveKit Agents | VAD + 多模态 TurnDetector（音频+上文） | VAD/adaptive 模型/词数/时长 | 2s 无转写恢复；pause/resume | v1 与 adaptive 仅 Cloud Inference；框架开源 |
| Pipecat | Silero VAD + Smart Turn（开源音频模型）+ 可选完整性检查 | turn start 策略；min_words；Krisp VIVA | 空转写默认让 LLM 重问；取消即丢草稿 | 框架与 Smart Turn 开源；Krisp 为第三方 |
| OpenAI Realtime | server_vad（静音）/ semantic_vad（语义分类） | VAD 自动或应用手动 | interrupt_response=false 可继续；截断已播 | 托管、封闭 |
| Deepgram Flux | STT 内置语义感知 EOT + eager 草稿 | StartOfTurn（保证非空转写） | TurnResumed 取消草稿；EndOfTurn 定稿 | 托管、封闭 |
| ElevenLabs | 静默超时 + 词表忽略 + eagerness 三档 | client events + ignore terms | soft timeout filler；恢复未听部分（文档未展开） | 托管、封闭 |
| Gemini Live | 自动 VAD 灵敏度/静音/前缀 + activity_handling；Duplex 1 自动 | 服务端 VAD/模型 | 新 Duplex 1 无 output.interrupted；旧版有 | 托管、封闭；Duplex 1 为 v1beta |
| Speechmatics | 静默阈值（Realtime）或 VAD turn（Agent STT） | SpeechStarted/VAD 或 StartOfTurn | 无自动恢复；external 由应用 | 托管、封闭 |
| AssemblyAI | 语义完整性 + 实体感知 + 两档静默 | SpeechStarted + partial + interruption_delay | 无自动恢复；手动 ForceEndpoint | 托管、封闭 |

## 2. 端点检测与轮次模型：VAD、声学模型、语义模型、研究原型

### 2.1 Silero VAD 与 WebRTC VAD（基础层，开源）

- Silero VAD：GitHub snakers4/silero-vad，MIT，2026-12-18 API：10,923 stars，pushed 2026-11-26。README 自报：30+ms 音频块单 CPU 线程 <1ms；JIT 模型约 2MB；支持 8k/16k；在 6000+ 语言语料上训练；MIT 无遥测/无 key；PyTorch/ONNX 可移植。LiveKit 插件的 Silero 默认：min_speech_duration=0.05s、min_silence_duration=0.55s、prefix_padding_duration=0.5s、max_buffered_speech=60s、activation_threshold=0.5、sample_rate=16000、force_cpu=True。
- WebRTC VAD：wiseman/py-webrtcvad README（A）：是 WebRTC VAD 的 Python 接口；仅接受 16-bit mono PCM，采样率 8/16/32/48k，帧长必须 10/20/30ms；set_mode 0–3，0 最不激进过滤非语音，3 最激进。
- 结论：VAD 只回答“有没有语音活动”，不回答“说完了吗/是不是在打断/是不是在回应”。两者都应作为前端门控，而非轮次语义模型。
- 来源：[Silero VAD README](https://raw.githubusercontent.com/snakers4/silero-vad/master/README.md)、[py-webrtcvad README](https://raw.githubusercontent.com/wiseman/py-webrtcvad/master/README.rst)、GitHub API（均 A）。

### 2.2 Smart Turn（Pipecat 开源音频 turn model）

- 仓库 pipecat-ai/smart-turn，BSD-2-Clause，GitHub API：1,722 stars，pushed 2026-11-09；README 标题 Smart Turn v3.2。
- README 自报：23 种语言含中文；audio-native（直接吃 PCM，捕捉韵律）；在部分 CPU 上最快 10ms、多数云实例 <100ms；CPU int8 量化约 8MB，GPU fp32 约 32MB（GPU 准确率约高 1%）；只在 VAD 检测到静默时运行，需配合轻量 VAD。
- Pipecat 文档：SmartTurnParams.stop_secs=3.0（不完整判定后静默兜底），pre_speech_ms=500，max_duration_secs=8.0（超长滚动窗口）；LocalSmartTurnAnalyzerV3 默认 1 CPU 线程；不完整时由静默兜底。它只输出“这段音频是否说完”，不处理打断/backchannel 文本语义。
- 来源：[Smart Turn README](https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md)、[Smart Turn overview](https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview.md)、GitHub API（均 A；性能数字为 README 自报，未复现）。

### 2.3 LiveKit 多模态 turn detector 与 adaptive interruption model

- 多模态 TurnDetector：读用户音频（音高、语调、节奏）+ agent 上一条消息 + 轮次时长；文档称 v1 无需用户转写即可判断，支持 14 语言含中文。v1 在 LiveKit Inference 提供（自托管用量超出开发额度按请求计费；Build 计划超额回退 v1-mini）；v1-mini 本地 CPU，每份权重约 310–340MB。文本版 turn detector（旧，open weights，<500MB RAM，支持英/西/法/德/意/葡/荷/中/日/韩/印尼/土/俄/印地）已弃用，计划 v2.0 移除，仅推荐给无法用 LiveKit Inference 且需要全开源自包含的场景。
- benchmark：LiveKit 用开源 harness eot-bench 评测多模态 turn detector，并与第三方 leaderboard 对比；文档未给出具体分数（未复现）。
- adaptive interruption model：LiveKit 博客称其为音频模型（音频编码器+CNN），分析检测到用户说话后的前几百毫秒，特征包括波形形状、语音起始强度/锐度、信号时长、音高/节奏等韵律；训练数据来自真实人-人对话中的打断、backchannel 与其他声音；部署在 LiveKit Cloud，数据专有、模型较大不适合打进 agent 容器；Cloud 部署默认启用，Python Agents v1.5.0+/TS v1.2.0+。
- 厂商自报指标（未复现）：500ms overlap 时 precision 86%、recall 100%；拒绝 51% 的 VAD-based barge-in（避免的误报）；64% 情况下比 VAD 更快检测真 barge-in；推理 ≤30ms；触发打断所需音频中位数 216ms；噪声环境与多语言表现稳定。
- 来源：[Turn detector](https://docs.livekit.io/agents/logic/turns/turn-detector/)、[Adaptive interruption blog](https://livekit.com/blog/adaptive-interruption-handling)（A；后者为厂商博客 B）。

### 2.4 VAP / MM-VAP（研究原型）

- VAP：Ekstedt & Skantze，INTERSPEECH 2022，arXiv:2205.09812。任务：把对话视为双方语音活动的动态；自监督预测“投影窗口”内的未来语音活动，无需标注；提出四个 zero-shot 任务（预测 upcoming turn-shifts 与 backchannels），称优于先前工作。项目页：模型增量处理对话，输出未来 2 秒内 256 个 projection-window 状态的概率分布；编码器（CNN-1D 5 层 + LSTM）→ predictor（GPT-like decoder-only，4 层/4 heads/256 dim，AliBi）。
- 开源：ErikEkstedt/VoiceActivityProjection 仓库与预训练权重（examples/ 内 state dict）；README 称训练代码因数据（Switchboard/Fisher/Candor 等非公开）未完全公开；stereo 模型需要双声道分别对应两位说话人，训练用 VAD 作标签，推理只需 stereo 波形；单声道会自动补静音声道。
- MM-VAP：arXiv:2607.07294（2026-07，accepted at IEEE RO-MAN 2026），把音频 VAP 扩展为同步音视频输入（MM-VAP），在 NoXi/NoXi+J 上评测，定位为社交机器人/调解场景研究，非产品。
- 来源：[VAP arXiv](https://arxiv.org/abs/2205.09812)、[VAP project](https://erikekstedt.github.io/VAP/)、[VAP README](https://raw.githubusercontent.com/ErikEkstedt/VoiceActivityProjection/master/README.md)、[MM-VAP arXiv](https://arxiv.org/abs/2607.07294)（均 A）。

### 2.5 Moshi / Kyutai（全双工语音-文本基础模型，研究/开源权重）

- Moshi：arXiv:2410.00037（2024-09）。把口语对话当作 speech-to-speech 生成：基于文本 LM 骨干，用神经音频 codec 的 residual quantizer 生成语音 token，并把自己的语音与用户语音建模为并行流；因而取消显式 speaker turns，可建模重叠、打断与插话；提出“Inner Monologue”先预测时间对齐的文本 token 作为音频 token 前缀，同时可用于流式 ASR/TTS。论文称是首个实时全双工口语 LLM，理论延迟 160ms、实际 200ms（README 称 L4 GPU 上实践整体延迟低至 200ms；均未复现）。
- 仓库：kyutai-labs/moshi，Apache-2.0，GitHub API：11,711 stars，pushed 2026-09-09；含 PyTorch（研究）、MLX（iPhone/Mac）、Rust（生产）三套推理栈与 Mimi codec。
- 注意：Moshi 是语音到语音模型，不是可插拔的“轮次判定器”；它没有独立 backchannel 分类 API，也不直接解决“只朗读最终回复、工具调用不外显”的 agent 编排问题。
- 来源：[Moshi arXiv](https://arxiv.org/abs/2410.00037)、[Moshi README](https://raw.githubusercontent.com/kyutai-labs/moshi/main/README.md)、GitHub API（均 A）。

### 2.6 模型能力边界（避免混用）

| 层 | 回答的问题 | 代表 | 不能做什么 |
|---|---|---|---|
| VAD | 有没有语音活动 | Silero、WebRTC VAD、Krisp VIVA | 不能判断说完/打断/backchannel；易被回声与噪声触发 |
| 声学 turn model | 这段语音是否到一个完整 turn 结束 | Smart Turn v3 | 不理解文本语义/相关性；需 VAD 触发；只给完成度 |
| 语义/上下文 turn model | 结合上文/转写，用户是否说完 | LiveKit TurnDetector v1、OpenAI semantic_vad、Deepgram Flux、AssemblyAI entity-aware、Timbal lexical/local | 多数闭源托管；不等于“是否在打断”或“是否该回应” |
| 声学打断模型 | 当前重叠语音是真打断还是 backchannel/噪声 | LiveKit adaptive interruption、Krisp VIVA interruption prediction | 不判断内容相关性；LiveKit 模型仅 Cloud；对句首/句尾有 cooldown 问题 |
| 预测式 turn-taking | 未来 2s 内谁会说话/是否 turn-shift/backchannel | VAP、MM-VAP | 研究原型；需双方声道/专用训练；非产品 API |
| 全双工 speech-to-speech | 边听边说、重叠、无显式 turn | Moshi、Gemini Live Duplex 1（v1beta） | 取代整个 agent 架构；与工具/单脑编排耦合方式未成熟 |

## 3. AEC、双讲与残留回声

### 3.1 浏览器与开源 AEC 的机制

- MDN echoCancellation：MediaTrackConstraints.echoCancellation 可设 true/false 或 all/remote-only（新值）；true 表示由浏览器决定消除哪些回声，“至少尝试消除 remote-only 那么多，并应尝试消除 all”；false 不消除；浏览器不支持具体类型时值可为 true/false；设为 exact 且无法满足则请求失败。MediaTrackSettings.echoCancellation 是布尔值，表示是否启用；文档示例说明它试图通过滤波抵消扬声器进入麦克风的声音。
- Chrome echoCancellationType（Chrome 博客，2018-06-19，B）：browser 用浏览器软件实现，system 用底层系统实现（当时 macOS/Windows）；未指定时 Chrome 若有硬件 AEC 用硬件，否则用 Chrome 软件 AEC；Chrome 软件 AEC 用内部环回抵消播放音频；getSettings() 可查看实际选择。博客称 macOS 原生实现当时改进了输出设备跟踪；Windows 原生早期测试结果不理想，不建议大规模实验。历史文章，但机制描述仍具参考价值。
- WebRTC AEC3 源码（A，webrtc.googlesource.com，BSD-style）：EchoCanceller3 接口：AnalyzeRender(AudioBuffer* render) 存储分带域 render（扬声器参考）信号；AnalyzeCapture 检测 capture 饱和；ProcessCapture(capture[, linear_output], level_change) 从 capture 中去除回声；SetAudioBufferDelay(int delay_ms) 可提供外部音频缓冲延迟估计；UpdateEchoLeakageStatus(bool) 接收外部检测到的回声泄漏；SetCaptureOutputUsage 在端点静音时可停部分处理。源码树含 neural_residual_echo_estimator/（neural_feature_extractor、neural_residual_echo_estimator_impl 等），说明残留回声估计已有神经模块。
- SpeexDSP AEC（xiph/speexdsp 镜像，GitHub API license 显示 NOASSERTION，头文件为 BSD 式三条款；README 指向 gitlab.xiph.org）：speex_echo_state_init(frame_size, filter_length)：frame_size 对应 10–20ms，filter_length 应一般对应 100–500ms 回声；speex_echo_cancellation(st, rec, play, out) 需同时给麦克风 rec 与扬声器 play 参考（“不额外加播放延迟”的形式）；speex_echo_playback/speex_echo_capture 使用内部播放缓冲，延迟约两帧以适配声卡，“but it could be off!”。支持多通道 speex_echo_state_init_mc(nb_mic, nb_speakers)。
- 来源：[MDN constraints](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation)、[MDN getSettings](https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackSettings/echoCancellation)、[Chrome blog](https://developer.chrome.com/blog/more-native-echo-cancellation/)、[AEC3 echo_canceller3.h](https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/echo_canceller3.h)、[AEC3 目录](https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/)、[neural_residual_echo_estimator](https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/neural_residual_echo_estimator/)、[Speex echo header](https://raw.githubusercontent.com/xiph/speexdsp/master/include/speex/speex_echo.h)（A）。

### 3.2 平台原生 AEC 的实践建议（Deepgram 指南）

- 优先平台原生 AEC：浏览器 getUserMedia({audio:{echoCancellation:true, noiseSuppression:false}}) 启用浏览器 WebRTC AEC；iOS AVAudioSession Voice Processing I/O；Android VOICE_COMMUNICATION 音频模式；PSTN/VoIP 电话内置。原因：平台级 AEC 直接同时拿到麦克风与扬声器输出，时间对齐自动完成，最靠近声源且几乎免费。
- AEC 是动态学习的：算法在音频开始流动时学习声学环境；让 agent 先说一句开场问候，有助于在关键的前几秒内完成校准、减少回声。
- 服务端 AEC 的前提（Advanced）：需要双声道访问（独立麦克风流 + 扬声器参考流，常见于 kiosk/ drive-through 硬件）且两路同帧、零时钟漂移；在 iOS/Web 上做服务端 AEC 则需捕获 TTS 播放作为参考流并做时间对齐，“显著更复杂”。建议：仅当参考信号高于阈值时才让 AEC 工作（对静音跑 AEC 会引入 artifacts）；用 wet/dry 混合而非 100% AEC 输出；过激的 AEC 会同时压制用户语音，使 barge-in 更难。
- 回声泄漏的软件兜底：即使 AEC 后仍会有回声进入 STT；可把已知 TTS 文本与 STT 输出比对，若匹配就丢弃（“轻量软件级回声消除，不需要改音频管线”）；或用 Keyterm 将已知短语映射为空。
- 噪声抑制的取舍：对语音 agent 可减少背景噪声/电视/他人谈话造成的误 barge-in；但对纯转写（预录/流式）文档明确建议不要加噪声抑制，会降低识别准确率；对语音 agent 也要 A/B 测试并按环境调，过激会截断短回答（名字、yes/no）和开头词。
- 来源：[Audio preprocessing & barge-in](https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in.md)、[Voice Agent adaptive echo cancellation](https://developers.deepgram.com/docs/voice-agent-echo-cancellation.md)（均 A）。

### 3.3 残留回声如何造成误打断（工程证据）

- Deepgram：回声/背景噪声会造成误 StartOfTurn，扰乱 turn 生命周期；Flux 的 StartOfTurn 保证非空转写，比外部 VAD 更可靠；若仍用外部 VAD，误报来自任何能量（背景噪声、电视语音、关门）。
- AssemblyAI：文档直接列“background noise or the agent's own TTS audio is triggering false interruptions”的处置：提高 vad_threshold、增大 interruption_delay、启用 Voice Focus（在到达模型前抑制背景音频）。
- RoomKit（第三方框架）：echo_guard_ms 默认 6000：会话累计播放回复音频未达 6 秒时，若流式转写（连续、按顺序）只由正在播放的回复词组成，则无论采用哪种打断策略都视为回声；部分转写最后一个词被截断也可匹配；不打断、不成为用户 turn，最终转写也丢弃（最长延迟 10s）；只要出现一个回复中没有的词（如“Hi, wait”）即算用户语音。有说话人分离的 STT 可在 guard 之后继续区分 agent 自己声音。allow_during_first_ms=200 给播放开头一个免打断宽限期。
- Timbal：用户语音打断不会撤销工具已经完成的外部动作（interrupting speech cannot undo work a tool has already performed），工具可用 interruption_mode opt-out。
- 来源：[Deepgram Flux state](https://developers.deepgram.com/docs/flux/state.md)、[Deepgram deep dive](https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in.md)、[AssemblyAI turn detection](https://www.assemblyai.com/docs/streaming/turn-detection.md)、[RoomKit interruption guide](https://www.roomkit.live/docs/guides/voice-interruption/)、[Timbal turn-taking](https://docs.timbal.ai/voice/turn-taking)（A；RoomKit/Timbal 为第三方框架文档，非头部厂商）。

### 3.4 耳机 vs 扬声器、双讲（工程推论，明确标注）

- 耳机：物理上切断/大幅衰减扬声器到麦克风的声学回声路径，AEC 负担最小、误打断最少；但并非零风险（漏音、骨传导、耳麦麦克风拾音），仍建议保留回声门与最小打断门控。
- 扬声器外放：回声路径强、存在非线性失真与延迟漂移；仅靠浏览器 echoCancellation 可能留下残留回声/非线性回声，被 VAD/STT 当成用户说话，造成“她打断自己”或误触发 barge-in。需要：平台 AEC + 回声门（如 echo guard/参考词匹配）+ 足够强的 backchannel/真打断区分；双讲时过激 AEC 会压制用户语音，需 wet/dry 折中并优先保证用户能打断。
- 以上物理与工程结论为基于 §3.1–§3.3 证据的推论，不是某篇文档的原话；未在 Lysmor 真实设备上测量。

## 4. 打断策略：取消、暂停、duck、排队、hold、fade-out 与历史截断

### 4.1 真正取消生成 vs 仅压低/暂停

- 主流框架默认：LiveKit 检测到用户语音先 audio_output.pause()，确认后停止并截断；假打断可恢复。Pipecat InterruptionFrame 立即取消 LLM/TTS、清队列；但不可打断帧与 cancel_on_interruption=False 的异步工具继续。OpenAI 默认 interrupt_response:true 取消生成，也可设 false 让响应继续由应用决定。
- 暂停/恢复（最接近“stall”）：LiveKit 在 2s 内无转写时从停止处恢复；Timbal 若模型已生成完、但用户只发出空转写或短确认（“Yeah. Okay.”），不重新调用模型，直接恢复未听部分，并为恢复后的播放及随后 1 秒设“忽略确认”窗口，避免连续确认反复打断；未完成的生成则丢弃未播文本。
- 音量 duck（压低 TTS 音量，不取消）：主流框架文档未把它作为标准原语。检索到的个人工程博客（Anas Nasseur，B/C）描述两阶段策略：检测到语音 96ms 后把 TTS 降到 25%，持续 320ms 才停止播放、清队列并取消模型流；并用漏桶计数与约 190ms 静默释放，避免“mm-hm”造成音量抖动；该博客还自述用 echo gate 区分自身回声，并明确“真实麦克风开扬声器仍需人工验证”。结论：duck 是可借鉴的自定义中间态，不是成熟框架默认；适合作为“立即有反应但尚未确认”的低风险反馈。
- 来源：[LiveKit turns](https://docs.livekit.io/agents/build/turns/)、[Pipecat interruptions](https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md)、[OpenAI realtime conversations](https://developers.openai.com/api/docs/guides/realtime-conversations.md)、[Timbal](https://docs.timbal.ai/voice/turn-taking)、[Anas Nasseur blog](https://anasnasseur.com/blog/barge-in-is-a-policy-problem)（A；博客为个人经验 B/C）。

### 4.2 假打断恢复

- LiveKit：false_interruption_timeout + resume_false_interruption；事件 agent_false_interruption；未识别出词（咳嗽/噪声）也会先停，2s 后恢复。
- Pipecat：空转写时默认让 LLM 再跑一次（请对方重复/续说），而不是静默恢复；empty_user_turn 可配置。
- Deepgram Flux：EagerEndOfTurn 后若用户继续说，TurnResumed 取消草稿；最终 EndOfTurn 才交付。
- Timbal：投机生成只在确认后播放；转写词变化则用最终文本重新开始；TurnResumed 立即丢弃草稿；调用者下一句可开新 turn，同时旧模型调用/工具在后台收尾取消。
- OpenAI：WebRTC/SIP 服务端自动截断；WebSocket 客户端在 speech_started 立即停播、丢队列、记录已播毫秒并 truncate；VAD 打断的响应状态 cancelled。
- 来源：同上各官方文档（A）。

### 4.3 说完但未播放的 TTS 与历史

- LiveKit：打断后历史只包含用户实际听到的语音；forwarded_text 为空表示没播过；等待真实播放结束再取 playback position；assistant 消息打 interrupted 标记。
- Pipecat：输出 transport 随播放发 TTSTextFrame，未播文本不进 assistant 上下文；打断时提交“已说出的部分”。
- OpenAI：conversation.item.truncate 用 audio_end_ms 移除未播音频与未播文本；文档说明转写与音频无法精确对齐，因此会按音频切点一并移除文本。
- Timbal：打断取消当前回复、清排队播放；在电话/WebRTC/LiveKit 通话中语音用 100ms 淡出，尾音不计入“已听到”；保留已听词于转写与记忆，消息标 metadata[interrupted]=True，被截断的句子后面给模型看到 [interrupted]，但存储文本保持原样。
- RoomKit：AI 回复事件在文本生成时就写入，不是播放时；打断时记录 interrupted:true、played_ms（如 1840ms）与可选 played_percentage；保留全文而不按比例切字符串，因为按比例切会凭空造出 TTS 并不保证的词边界；模型读到的“已听部分”宁可提前结束也不延后。
- 来源：LiveKit/Pipecat/OpenAI/Timbal/RoomKit 文档（A）。

### 4.4 backchannel（“嗯/好/okay”）不算打断

- LiveKit adaptive：音频模型区分真打断与 backchannel（“uh-huh/okay/right”）、附带声音与背景噪声；Cloud 默认。
- ElevenLabs：interruption_ignore_terms（Acknowledgements/Openers/Confirmations 预设 + 自定义，≤300 条），整句匹配；例：“Okay, got it!” 匹配，“Okay, wait”仍打断。
- Timbal：ignore_backchannels=True 在助手说话时及播放结束后 1 秒内丢弃纯确认（yeah/okay/mhmm/right/got it 等及组合）；“no / wait / hold on / stop / actually”仍打断；在问题之后播放完的确认（如“sí”）是回答，不被丢弃；纯确认匹配忽略大小写/重音/标点。
- Kore.ai：on_caller_backchannel 整句匹配短语（如 uh-huh/okay/go on）；on_hold 识别“hold on”后把静默窗口改为 grace_ms（默认 30000ms）、最多 max_holds（默认 2）次，suppress_response:true 时保持沉默；barge_in_continuation 合并识别器拆开的同一打断片段（window_ms 300–2000、max_hold_ms 500–8000、max_merges 1–20、max_chars 1–20000）。
- RoomKit：PhraseBackchannelDetector 读词：整句只由已知确认词组成则视为 backchannel（okay/mm-hmm/yeah right/merci 等）；但“okay, and what about Calgary?”会因后续词仍打断；故意不列入 wait/huh/no/really/um/well/that's okay 等；流式 partial 逐词增长时，可能成为确认的前缀先“pending”不裁决。
- Pipecat：MinWordsUserTurnStartStrategy(min_words=3) 是词数阈值（不是语义 backchannel 分类）；也可接 Krisp VIVA interruption prediction。
- 反例警示：60db 博客（B/C）指出用时长/词数过滤 backchannel 会把短促的“no”“wait”误杀，导致更严重的“漏掉纠正”；应按“话语功能/floor ownership”而非仅长度分类。
- 来源：[LiveKit adaptive docs](https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/)、[ElevenLabs conversation flow](https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow.md)、[Timbal](https://docs.timbal.ai/voice/turn-taking)、[Kore.ai](https://docs.kore.ai/agent-platform/abl/how-to/handle-voice-turn-taking)、[RoomKit](https://www.roomkit.live/docs/guides/voice-interruption/)、[Pipecat](https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md)、[60db blog](https://60db.ai/blog/backchannels-without-stealing-the-floor)（A；60db 为厂商博客 B/C）。

### 4.5 stall / hold / queue 策略是否存在？

- 没有找到主流框架里名为“stall”的统一策略（检索到的 stall 多指性能卡顿或某个小项目的 hold 计数）。行业里对应概念是 hold / pause / queue / buffer-until-confirm：
  - hold（用户要求暂停）：Kore.ai on_hold 识别“hold on / give me a second”，延长等待并保持沉默；Timbal hold_unfinished_secs 在转写以连词/介词/冠词/填充词结尾时暂缓提交并合并下一句（如“…es que”“because”），但助手说话时不 hold，打断不被延迟。
  - pause/resume（假打断）：LiveKit 2s 恢复；Timbal 恢复未听部分；RoomKit keep_partial_transcript 只记录已听，不阻止打断。
  - queue：RoomKit DISABLED（从不打断，用户语音排队到播放结束）；Pipecat 关闭打断时用户语音仍转写，回复排队到当前朗读结束；LiveKit 队列遇第一个不可打断 speech 停住、其后继续；Kore.ai turn_taking 模式要求整轮播完且不设 backchannel/continuation；ElevenLabs 工具 disable_during_tool(_and_turn) 抑制打断。
  - buffer-until-confirm（投机/草稿）：LiveKit preemptive generation 先算、确认后播；Deepgram EagerEndOfTurn 只起草、EndOfTurn 定稿；Timbal speculative reply 确认前缓冲、TurnResumed 丢弃；Gemini 函数调度有 SILENT/WHEN_IDLE/INTERRUPTED（文档表：支持 function scheduling）。
- 结论：如果需求是“先别急着取消/先挂住”，可组合短时 duck 或静音缓冲 → 0.3–0.5s 确认 → 决定 cancel/resume/queue；不要用固定长 stall（会破坏“立即响应”），也无需发明新原语，复用 pause/resume、queue、hold、buffer-until-confirm 即可。
- 来源：同上；Gemini capabilities（A）。

### 4.6 各框架打断策略速查

| 框架/平台 | 默认动作 | 可配置为“不取消/继续/排队”的机制 | 假打断恢复 | 工具/不可打断 |
|---|---|---|---|---|
| LiveKit | VAD 触发暂停→停止并截断 | allow_interruptions=False、mode=vad/adaptive、discard_audio_if_uninterruptible | 2s 无转写恢复 | disallow_interruptions()、队列停在第一个不可打断项 |
| Pipecat | InterruptionFrame 全链路取消 | enable_interruptions=False（回复排队）、mute 策略、UserTurnResponseCancelFrame 撤回 eager 答案 | 空转写默认让 LLM 重问 | cancel_on_interruption=False 异步工具继续 |
| OpenAI | VAD 自动取消生成并截断 | interrupt_response:false、create_response:false、手动 response.cancel | 无自动恢复（由应用决定） | 无工具级原语；需应用层 |
| Deepgram Flux | StartOfTurn 可触发 barge-in；EagerEndOfTurn 仅草稿 | 仅用 EndOfTurn 的 simple 模式；eot_threshold=1.0 交 ForceEndTurn | TurnResumed 取消草稿 | 无工具原语 |
| ElevenLabs | 默认允许打断 | 关闭 client events；ignore terms；工具 interruption_mode | soft timeout filler（延迟填充，不是恢复） | disable_during_tool(_and_turn) |
| Gemini Live | 自动 VAD，start_of_activity_interrupts 或 no_interruption | activity_handling、手动 VAD、Hybrid VAD | Duplex 1 无 output.interrupted；新模型自动 turn-taking | 函数异步/调度（NON_BLOCKING、SILENT/WHEN_IDLE/INTERRUPTED） |
| Speechmatics | 静默 EOT 或 Agent STT VAD | turn_detection_mode=external 由应用 ForceEndOfUtterance | 无自动恢复 | 无 |
| AssemblyAI | SpeechStarted/partial 可触发打断 | 提高 vad_threshold/interruption_delay、Voice Focus、mode=manual+ForceEndpoint | 无自动恢复 | 无 |
| Kore.ai | barge_in: allow，可按 reply/step/tool 收紧 | disallow、on_overlap、on_hold、turn_taking 模式、on_caller_backchannel | 无自动恢复；on_hold 保持沉默 | 工具回复策略；BARGE_IN: disallow 保护披露/验证码 |
| Timbal | 打断取消并清队列；100ms 淡出 | 工具 interruption_mode、greeting 默认不可打断、ignore_backchannels | 模型已生成完且短确认→恢复未听部分；未完成丢弃 | 工具 opt-out；speculative 缓冲 |
| RoomKit | 默认（按策略）取消 TTS | IMMEDIATE/CONFIRMED/SEMANTIC/DISABLED；DISABLED 排队 | 无自动恢复；记录 played_ms | 策略级；allow_during_first_ms、echo_guard_ms |

## 5. 多模态 / 语义+声学 turn-taking：成熟产品 vs 研究原型

**已产品化（托管、闭源或需云推理）**

- LiveKit 多模态 TurnDetector v1：音频（语调/音高/节奏）+ 上文 + 轮次时长，14 语言含中文；默认启用，Cloud/推理服务；v1-mini 本地 CPU 降级。是“产品默认”而非实验室 demo（A）。
- OpenAI semantic_vad：语义分类器按“说完概率”分段，eagerness 控制最长等待；闭源托管（A）。
- Deepgram Flux：STT 解码内建语义感知 turn detection + eager 草稿/TurnResumed；闭源托管（A）。
- AssemblyAI entity-aware endpointing：基于转写内容判断实体是否未完成；闭源托管（A）。
- LiveKit adaptive interruption model：声学音频模型区分真打断/backchannel，Cloud GA；厂商自报指标见 §2.3（A/B）。
- ElevenLabs：turn eagerness、ignore terms、soft timeout、noisy environment detection（Enterprise）；闭源托管（A）。
- Gemini Live：自动 VAD 灵敏度/前缀/静音/activity_handling；Duplex 1（v1beta）原生全双工自动 turn-taking，无自定义 VAD 旋钮（A）。
- Kore.ai / Timbal / RoomKit：企业/第三方编排层的词表 backchannel、hold、echo guard、可校准路由（A，第三方，成熟度与部署面不如前几家）。

**研究原型或仍不确定**

- VAP / MM-VAP：自监督预测未来 2s 语音活动，能建模 turn-shift 与 backchannel 概率；有开源权重与代码，但训练数据受限、研究基准为主，没有看到主流语音 agent 框架把它作为默认 turn detector（A）。
- Moshi：全双工 speech-to-speech 基础模型，开源权重；论文/README 自报 160ms 理论、200ms 实践；但它是完整对话模型，不是可插拔轮次检测器，产品级 agent 工具编排、只读最终回复、历史截断等仍需外围系统（A）。
- LiveKit adaptive 的边界：文档承认在 agent 轮次开头/结尾可能把真打断误判为 backchannel，用 backchannel_boundary cooldown 兜底；realtime 模型 + 服务端 turn detection 时 adaptive 不可用，且回退是“整轮全有或全无”的 gate（A）。
- “通用语义+声学融合的 backchannel 分类”：头部厂商各做各的（LiveKit 声学模型、ElevenLabs/Kore/Timbal/RoomKit 词表、Pipecat 词数/Krisp），没有统一开放标准；跨语言词表与口音鲁棒性仍不确定（A 的文档 + 合理推论）。
- “stall/queue” 的统一策略：未发现标准命名；只有上述 hold/pause/queue/buffer 组合（A/检索结论）。
- GitHub RFC livekit/agents#8460 “Semantic Barge-in Guard”：仅搜索摘要（C，页面抓取超时），提到用语义 guard 缓解“uh/um/yeah”等填充词造成的假打断；属于提案/讨论，不作为已发布能力。

## 6. 三类分层：可迁移 / 研究或封闭不确定 / 不适用

**A. 行业成熟、可迁移到 Lysmor**

1. 分层判定：VAD（Silero/WebRTC VAD）→ 短时门控（min_duration≈0.5s、min_words）→ 可选语义/声学模型 → 打断策略；不要把 VAD 直接接到 cancel。
2. 先门控后取消：用 duration/word/backchannel 词表/声学模型过滤“嗯、好、okay、got it、咳嗽、背景人声”，但明确保留 no / wait / stop / 等一下 / hold on / actually 为真打断。
3. 假打断恢复与已听截断：暂停/缓冲 2s，无有效转写则恢复；历史只保留已播内容，标记 interrupted。
4. 投机生成：LLM 可提前算，但确认前不播；TTS 默认不提前合成（LiveKit preemptive_tts=False），除非能承担丢弃成本。
5. 工具不中断：有副作用的工具不可打断（disallow_interruptions / interruption_mode=disable_during_tool_and_turn）；只读工具可异步后台跑，结果稍后注入。
6. 回声门：浏览器 getUserMedia({echoCancellation:true})；扬声器场景加软件 echo guard（匹配已播 TTS 文本）、最小打断门控；优先让用户用耳机。
7. 队列与 hold：用户说“等一下”时延长等待不回复；关闭打断时明确是“排队”还是“丢弃”；不可打断语音按队列顺序保护。
8. 事件与可观测：user_interruption_detected(probability)、agent_false_interruption、agent 状态（listening/thinking/speaking）、played_ms、end_of_turn_confidence 等用于调参与复盘。

**B. 仍在研究或封闭/不确定，只能借鉴思路**

- LiveKit 多模态 v1 与 adaptive interruption model：闭源云推理；指标为厂商自报；离线/本地不可直接复现。
- OpenAI semantic_vad、Deepgram Flux、AssemblyAI entity-aware、ElevenLabs noisy environment detection：模型与阈值闭源；可借鉴“语义概率 + eager 草稿 + TurnResumed 取消”的设计，不能照搬内部实现。
- Gemini Live Duplex 1：v1beta、非 always-on；无 output.interrupted；与工具/单脑编排的兼容性未知。
- VAP/MM-VAP、Moshi：研究原型/全双工模型；缺少与 DSH 这种“文本主脑+工具+语音外壳”的直接集成证据；训练数据/许可需逐个核对（VAP 训练代码未公开；Moshi Apache-2.0）。
- “duck 中间态”：只有个人博客/小项目证据，非主流框架原语；可作为低成本 UX 实验，但需真实设备验证。

**C. 不适用于 Lysmor（或不能照搬）**

- 云端 turn detector / adaptive 模型直接作为依赖：Lysmor 是本地 DSH 插件 + 浏览器通话，依赖 LiveKit Cloud/OpenAI/Gemini 托管会把隐私、延迟、可用性绑在外部；可借鉴算法与阈值，不直接调用。
- 用 Moshi/全双工语音模型替换 DSH 主脑：Lysmor 的原则是“她的话只能由 DSH 会话生成”，需要工具调用、reasoning、单脑一致；全双工语音模型会绕开 DSH 的 steer/inject 与会话历史，且工具编排/只读最终回复不成熟。
- 仅靠浏览器 echoCancellation 判断能否打断：AEC 有残留回声、非线性、双讲抑制；必须叠加回声门、最小打断门控与假打断恢复。
- 固定长 stall 或纯 VAD 打断：固定长延迟违背“立即响应”；纯 VAD 在扬声器/噪声/自身 TTS 下误报高（Deepgram、AssemblyAI、RoomKit 均有说明）。
- 把“词数少”等同 backchannel：会把“no/wait/停/等一下”误杀；应使用词表/语义/声学模型并结合“是否是回答/是否在提问之后”判断。
- 照搬 ElevenLabs/Kore.ai 的 300 条短语表：短语表可作第一层，但中文口语、口音、多人背景、部分转写需要更鲁棒的语义/声学层；且短语表维护成本高。

## 7. 对 Lysmor 的启示（一页）

> 背景（来自前序调研，非本文新证据）：Lysmor 当前通话中 ASR 走 inputActions.submit()（宿主写死 queue → agent.followup()，只能等下一轮），朗读中 barge-in 走 agent.cancel() 整轮作废；DSH 0.3.0-rc.2 已有 agent.steer(msg)（下一步边界并入当前轮）、agent.followup(msg)（下一轮）、agent.inject(msg)（仅上下文不唤醒）。下面的启示只依赖这些已知原语与本文外部证据。

### ① 她思考 / 调用工具不外显，但照常干活

- 机制：工作线与语音线解耦。TTS 只允许播放“最终回复”或显式安全的前台短句；reasoning/tool 过程不出声、不进语音对话流；工具执行不因用户说话而默认取消。
- 外部依据：LiveKit 工具默认可被打断，但提供 disallow_interruptions() 保护有外部副作用的调用；Pipecat 默认 cancel_on_interruption=True，但可设 False 让工具异步继续、结果以 developer message 回注；ElevenLabs 工具三档 interruption_mode；Gemini 支持异步函数调用与函数调度；Timbal 明说“打断不会撤销工具已完成的外部动作”。
- 信号：agent_state（thinking/speaking/listening）、工具运行状态、工具是否 mutating（只读 vs 写外部）、用户输入类型（backchannel / 相关指令 / 停止 / 无关）。
- 落地：只读/长工具 → 后台继续 + 仅状态灯/进度事件；写操作 → 当前工具执行期间 disable 打断（类似 disable_during_tool），完成后恢复可打断；用户 steer 只改变下一步计划，不杀工具；最终回复才进 TTS。

### ② 用户非必要不打断但立即响应；相关则注入当前工作

- 机制：三级流水线，不要二选一（全等或全取消）：
  1. 即时层（0–300ms）：回声门 + VAD + 短时门控（LiveKit min_duration=0.5s 是可参考默认；Kore.ai barge_in_continuation 可合并碎片）→ 若像真实用户说话，先给极短反馈（cached ack/filler 或音量 duck；ElevenLabs soft timeout filler 思路）——让用户“被立即接住”，但不急着废掉工作。
  2. 确认层（约 0.3–0.8s）：ASR 流式结果/声学 backchannel 模型/词表 → 判断是“嗯/好/okay/got it”等确认、还是“no/wait/停/等一下/actually”等真打断、还是“相关指令/问题/新任务”。
  3. 路由层：backchannel → 不打断、不回复（或仅 UI 反馈）；与当前工作相关 → agent.steer(msg) 并入下一步（若正在流式生成且必须立刻改口，才 cancel + followup）；停止/取消 → cancel；无关闲聊/新任务 → 通话线直接回应或 followup 排队；当前不可打断工具 → 先记录/排队，工具完成后处理。
- 立即响应的保证：不要用固定长 stall；用“即时短反馈 + 后台确认 + 假打断恢复（LiveKit 2s / Timbal 恢复未听部分）”。对“相关插话”在工具执行期间做不到真正抢占，只能 step 边界 steer（前序调研已指出）；不要为此取消整轮。
- 信号：短时能量/时长、转写是否为空、是否命中 backchannel 词表、声学打断概率（若有）、语义相关性路由（前序 04 已建议 calibrated confidence + “都不是”出口）、当前是否在提问后（“okay” 可能是回答）、用户是否说 hold on（延长等待）、工具是否 running/mutating、是否正在朗读。

### ③ 区分“说给她的”与“是否需要回应”

- 先说给谁：通话中麦克风只有一路时，先排除“不是对她说”的声音：① 自身 TTS 回声（echo guard：与已播回复词序列匹配则丢弃；浏览器 AEC 是前提）；② 背景他人说话（ElevenLabs noisy environment detection 用第二人声模型；RoomKit/STT 可用 diarization；Kore.ai 有 noisy 检测与 ASR Voice Focus）；③ 环境噪声/咳嗽（VAD 能量 ≠ 话语；AssemblyAI/Deepgram 用“非空转写/至少 N 词”减少误报）。
- 再分是否需要回应（建议 5 类输出，避免非黑即白）：

| 类别 | 例子 | 是否打断/是否回应 | 可参考信号/机制 |
|---|---|---|---|
| 回声/背景/噪声 | 自己的 TTS 漏回、电视、旁人 | 否；丢弃 | 回声门词序列匹配、平台 AEC、diarization、非空转写/最小词数 |
| backchannel/确认 | “嗯”“好”“okay”“got it” | 不打断；通常不回复 | 词表（ElevenLabs/Timbal/Kore/RoomKit）、声学模型（LiveKit adaptive）；注意“okay”若是对刚结束问题的回答则是回应 |
| 真打断/纠正/停止 | “no”“wait”“等一下”“stop”“actually”“不是，我是说…” | 立即停止或暂停，必要时取消当前生成 | 非 backchannel 词表、时长/声学模型、语义分类；OpenAI/LiveKit 截断与恢复 |
| 相关指令/补充 | 与当前任务相关的修正、新约束、答案 | 立即接住；steer 入当前轮或取消+重问 | 语义相关性路由（校准置信度 + 无关出口）、当前任务上下文、工具状态 |
| 提问/闲聊/新任务 | 问进度、问别的事、换话题 | 立即回答（通话线）或 followup 排队；不杀当前工具 | 是否疑问句、是否与当前任务相关、会话状态 |

- 可直接落地的判定顺序：echo guard → VAD/最小语音量 → STT partial/final 是否非空 → backchannel 词表/声学模型 → 语义相关性 + 问题上下文 → 路由（ignore / update-state-only / steer / cancel+followup / answer / hold / queue）。每一步都记录决策与置信度，便于用真实通话标注校准。

### 一页落地建议（按优先级）

1. P0：barge-in 不再直接 agent.cancel()；改为“暂停/压低 + 确认窗口 + 路由”；把 inputActions.submit() 的 queue 改成可路由的 steer/followup；工具轮不再整轮 mute，而是只让最终回复进 TTS。
2. P0：加回声门与最小打断门控（含“no/wait/停/等一下/hold on”白名单为真打断）；保留 LiveKit 式 2s 假打断恢复思路；历史只写已播文本。
3. P1：接入可校准的语义路由（backchannel/相关/无关/停止/提问 + “都不是”），对“相关插话”在流式生成阶段允许 cancel+followup、工具执行阶段只 steer；加 hold（“等一下”→延长静默、不回复）。
4. P1：用真实中文通话做 A/B：外放 vs 耳机、有无 echo guard、不同 min_duration/backchannel 词表；指标分开记 false barge-in（误打断）与 missed correction（漏掉纠正/停止）。

## 8. 来源与核实清单（访问日期均为 2026-12-18）

| # | 标题 / 发布方 | URL | 核实级别 | 关键结论 |
|---|---|---|---|---|
| 1 | Turns overview — LiveKit Docs | https://docs.livekit.io/agents/build/turns/ | A（官方文档） | 多模态 turn detector 默认；endpointing 0.5–3.0→0.3–2.5；打断暂停/截断/2s 恢复；不可打断队列；工具 |
| 2 | Turn detector — LiveKit Docs | https://docs.livekit.io/agents/logic/turns/turn-detector/ | A | v1 读上文+音频+轮次时长，14 语言含中文；v1 仅 Cloud Inference；v1-mini 本地；文本版弃用 |
| 3 | Adaptive interruption handling — LiveKit Docs | https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/ | A | 声学模型区分 barge-in/backchannel；cooldown 默认 (1.0,1.0)；realtime gate 全有或全无 |
| 4 | Turn-taking tuning — LiveKit Docs | https://docs.livekit.io/agents/logic/turns/tuning/ | A | 默认值：min_duration 0.5s、min_words 0、false_interruption_timeout 2.0s、preemptive max 10s/retries 3 |
| 5 | Silero VAD plugin — LiveKit Docs | https://docs.livekit.io/agents/logic/turns/vad/ | A | Silero 默认 min_speech 0.05/min_silence 0.55/prefix 0.5/activation 0.5/16k |
| 6 | Tool definition（interruptions/cancellation）— LiveKit Docs | https://docs.livekit.io/agents/logic/tools/definition/ | A | ToolFlag.CANCELLABLE；disallow_interruptions() 保护有副作用工具；缓存 hold 消息 |
| 7 | Adaptive interruption handling in LiveKit Agents — LiveKit Blog | https://livekit.com/blog/adaptive-interruption-handling | B（厂商博客，自报指标） | 音频编码器+CNN；特征含波形/起始/时长/韵律；86% precision/100% recall@500ms、拒绝 51% VAD barge-in、64% 更快、推理 ≤30ms、中位 216ms（未复现） |
| 8 | Turn detection and interruption handling — LiveKit Blog | https://livekit.com/blog/turn-detection-and-interruption-handling | B（厂商博客） | 流程图：VAD→是否说话→是否说完→是否打断；VAD/turn detector/adaptive 关系 |
| 9 | Speech Input & Turn Detection — Pipecat Docs | https://docs.pipecat.ai/pipecat/learn/speech-input.md | A | 默认 Smart Turn + Silero；stop 策略需全部同意（默认）；空转写默认让 LLM 重问；Krisp VIVA |
| 10 | Interruptions — Pipecat Docs | https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md | A | InterruptionFrame 全链路取消；只提交已播文本；关闭打断仍转写并排队；mute 策略；Krisp VIVA backchannel |
| 11 | Function calling — Pipecat Docs | https://docs.pipecat.ai/pipecat/learn/function-calling.md | A | cancel_on_interruption 默认 True；False 则异步工具继续、结果作 developer message 注入；cancellable_by_llm 默认 False |
| 12 | Smart Turn Overview — Pipecat Docs | https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview.md | A | LocalSmartTurnAnalyzerV3 默认；stop_secs 3.0 兜底；pre_speech 500ms；max 8s 滚动窗口；23 语言 |
| 13 | smart-turn README — pipecat-ai | https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md | A（README 自述） | Smart Turn v3.2；BSD-2；23 语言含中文；10ms 部分 CPU/<100ms 多数云；8MB int8/32MB fp32；audio-native |
| 14 | Voice activity detection (VAD) — OpenAI | https://developers.openai.com/api/docs/guides/realtime-vad.md | A（官方文档） | server_vad/semantic_vad；参数 threshold/prefix/silence/eagerness；create_response/interrupt_response；默认 server_vad |
| 15 | Realtime conversations — OpenAI | https://developers.openai.com/api/docs/guides/realtime-conversations.md | A | 打断/截断：WebRTC/SIP 自动截断；WebSocket 停播+conversation.item.truncate+response.cancel；response.done.status=cancelled |
| 16 | Flux STT state machine — Deepgram | https://developers.deepgram.com/docs/flux/state.md | A | StartOfTurn→EagerEndOfTurn→TurnResumed→EndOfTurn；Update ~0.25s；StartOfTurn 推荐 barge-in |
| 17 | End-of-turn detection parameters — Deepgram | https://developers.deepgram.com/docs/flux/configuration.md | A | eot_threshold 0.5–1.0 默认 0.7；eager_eot_threshold 0.3–0.9 默认未设；eot_timeout_ms 500–60000 默认 5000 |
| 18 | Eager End of Turn — Deepgram | https://developers.deepgram.com/docs/flux/voice-agent-eager-eot.md | A | Eager 起草、TurnResumed 取消草稿、EndOfTurn 定稿；transcript 一致可缓存；成本更多 LLM 调用 |
| 19 | Audio preprocessing & barge-in — Deepgram | https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in.md | A | 平台原生 AEC 优先；服务端 AEC 需双声道/零漂移；过激 AEC 伤害 barge-in；外部 VAD 只用于最低延迟容忍误报 |
| 20 | Voice Agent adaptive echo cancellation — Deepgram | https://developers.deepgram.com/docs/voice-agent-echo-cancellation.md | A | 浏览器/电话内置 AEC；Chrome WebRTC AEC；回声与噪声/回放问题区分 |
| 21 | Conversation flow — ElevenLabs Docs | https://elevenlabs.io/docs/eleven-agents/customization/conversation-flow.md | A | turn_timeout 1–30s；soft timeout filler；ignore terms 类别/上限；eagerness；noisy env detection；工具打断模式 |
| 22 | Tool interruptions — ElevenLabs Docs | https://elevenlabs.io/docs/eleven-agents/customization/tools/tool-configuration/tool-interruptions.md | A | interruption_mode allow/disable_during_tool/disable_during_tool_and_turn；并行取最严 |
| 23 | Live API capabilities — Google AI | https://ai.google.dev/gemini-api/docs/live-api/capabilities?hl=en | A | 自动 VAD 参数、手动/混合 VAD、activity_handling、函数异步/调度；Duplex 1 无自定义 VAD |
| 24 | Live interactions — Google AI | https://ai.google.dev/gemini-api/docs/live-api/live-interactions?hl=en | A | 两代范式对比；WebRTC 自动 VAD/WebSocket 手动 VAD；output.audio.stop/interrupted |
| 25 | Full-duplex audio and video with Gemini Live Duplex 1 — Google AI | https://ai.google.dev/gemini-api/docs/live-api/duplex?hl=en | A | Duplex 1 v1beta 全双工；连续 24kHz；无 output.interrupted；自动 turn-taking |
| 26 | Realtime turn detection — Speechmatics Docs | https://docs.speechmatics.com/speech-to-text/realtime/turn-detection.md | A | end_of_utterance_silence_trigger 0–2s；建议 0.5–0.8s；Melia 1 需 ForceEndOfUtterance |
| 27 | Agent STT turn detection — Speechmatics Docs | https://docs.speechmatics.com/speech-to-text/agent-stt/turn-detection.md | A | StartOfTurn 在第一个词；SpeechStarted/Ended 非轮次边界；vad 默认 0.2s 可配至 3s；external 模式 |
| 28 | Turn Detection — AssemblyAI Docs | https://www.assemblyai.com/docs/streaming/turn-detection.md | A | entity-aware endpointing；min/max turn silence 与 mode 预设；SpeechStarted 可靠 barge-in；vad_threshold 0.2/interruption_delay；manual ForceEndpoint |
| 29 | Best practices for voice agents — AssemblyAI Docs | https://www.assemblyai.com/docs/voice-agents/best-practices.md | A | 3.7-realtime-agent；32 语言；实体保持；promptable |
| 30 | Silero VAD README — snakers4 | https://raw.githubusercontent.com/snakers4/silero-vad/master/README.md | A（README 自述） | MIT；8k/16k；30+ms 块 <1ms（自报）；JIT 约 2MB；6000+ 语言训练 |
| 31 | py-webrtcvad README — wiseman | https://raw.githubusercontent.com/wiseman/py-webrtcvad/master/README.rst | A（README） | WebRTC VAD Python 接口；16-bit mono 8/16/32/48k；帧 10/20/30ms；aggressiveness 0–3 |
| 32 | Voice Activity Projection (VAP) — arXiv:2205.09812 | https://arxiv.org/abs/2205.09812 | A（论文页） | 自监督预测未来语音活动；zero-shot turn-shift/backchannel；INTERSPEECH 2022 |
| 33 | VAP project page — Ekstedt | https://erikekstedt.github.io/VAP/ | A | 预测未来 2s、256 状态；CNN-1D+LSTM+4 层 GPT-like predictor；模型/权重开源；训练数据受限 |
| 34 | VoiceActivityProjection README — ErikEkstedt | https://raw.githubusercontent.com/ErikEkstedt/VoiceActivityProjection/master/README.md | A（README） | stereo 模型需双声道；预训练 state dict；训练仓库因非公开数据未公开 |
| 35 | Multimodal VAP for Social Robots — arXiv:2607.07294 | https://arxiv.org/abs/2607.07294 | A（论文页） | MM-VAP 音视频输入；RO-MAN 2026 accepted；NoXi 等研究数据集 |
| 36 | Moshi — arXiv:2410.00037 | https://arxiv.org/abs/2410.00037 | A（论文页） | 全双工 speech-to-speech；并行双音频流；Inner Monologue；理论 160ms/实践 200ms（自报） |
| 37 | Moshi README — kyutai-labs | https://raw.githubusercontent.com/kyutai-labs/moshi/main/README.md | A（README） | Apache-2.0；PyTorch/MLX/Rust 三栈；Mimi codec；L4 GPU 延迟 200ms（自报） |
| 38 | MediaTrackConstraints: echoCancellation — MDN | https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation | A | all/remote-only/true/false；exact 不满足报错；不支持时可忽略 |
| 39 | MediaStreamTrack: getSettings() — MDN | https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackSettings/echoCancellation | A | echoCancellation 布尔；说明减少输入/输出设备串扰 |
| 40 | More native echo cancellation — Chrome for Developers | https://developer.chrome.com/blog/more-native-echo-cancellation/ | B（历史博客 2018-06-19） | echoCancellationType browser/system；默认硬件优先否则软件；软件用内部环回；Windows 原生早期结果不理想 |
| 41 | EchoCanceller3 header — WebRTC source | https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/echo_canceller3.h | A（源码） | AnalyzeRender 参考、ProcessCapture 消回声、SetAudioBufferDelay、UpdateEchoLeakageStatus；含神经残留回声估计 |
| 42 | AEC3 neural_residual_echo_estimator — WebRTC source | https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/neural_residual_echo_estimator/ | A（源码目录） | neural_feature_extractor/neural_residual_echo_estimator_impl 等文件 |
| 43 | speex_echo.h — xiph/speexdsp | https://raw.githubusercontent.com/xiph/speexdsp/master/include/speex/speex_echo.h | A（源码头文件） | init(frame 10–20ms, filter 100–500ms)；cancellation(rec, play, out)；内部播放缓冲延迟约两帧“could be off”；多通道 |
| 44 | Turn-Taking and Interruptions — Timbal Docs | https://docs.timbal.ai/voice/turn-taking | A（第三方框架文档） | 100ms 淡出尾音不计已听；interrupted 标记；短确认恢复未听部分；ignore_backchannels 含 no/wait 例外；speculative 缓冲；工具 interruption_mode |
| 45 | Voice Interruption & Barge-In — RoomKit Docs | https://www.roomkit.live/docs/guides/voice-interruption/ | A（第三方框架文档） | IMMEDIATE/CONFIRMED/SEMANTIC/DISABLED；echo_guard_ms 6000；allow_during_first_ms 200；PhraseBackchannelDetector；played_ms |
| 46 | How to handle barge-in, pauses, and unclear audio — Kore.ai Docs | https://docs.kore.ai/agent-platform/abl/how-to/handle-voice-turn-taking | A（企业平台文档） | on_caller_backchannel；on_hold grace 30000ms/max 2；barge_in_continuation 参数；turn_taking 模式；工具回复策略；TURN_DETECTION eou 0.3–0.9 |
| 47 | Barge-in is a policy problem — Anas Nasseur blog | https://anasnasseur.com/blog/barge-in-is-a-policy-problem | B/C（个人博客，自述测试） | 96ms duck 到 25%、320ms cut、漏桶、190ms 释放；echo gate 自测 23/26 回声块、0/31 用户块（未复现）；作者称真实开扬声器仍需人工验证 |
| 48 | Backchannel detection: keep voice turns under control — 60db Blog | https://60db.ai/blog/backchannels-without-stealing-the-floor | B/C（厂商博客） | backchannel 应按话语功能/floor ownership 分类；仅按长度会误杀“no/wait”；需区分 false interruption 与 missed correction |
| 49 | RFC: Semantic Barge-in Guard — livekit/agents issue #8460 | https://github.com/livekit/agents/issues/8460 | C（仅搜索摘要，页面抓取超时） | 讨论用语义 guard 减少“uh/um/yeah”等填充词假打断；提案，非已发布功能 |
| 50 | GitHub REST API 元数据（silero-vad / smart-turn / moshi / speexdsp / livekit agents / pipecat / VoiceActivityProjection） | https://api.github.com/repos/{owner}/{repo} | A（API） | 许可、stars、pushed_at 见 §1.1、§1.2、§2.1–§2.5 文中标注（2026-12-18 抓取） |

> 未核实/限制：未在 Lysmor 代码或真实设备上跑任何实验；未复现任何厂商性能数字；RoomKit/Timbal/60db/个人博客不是头部厂商一手文档，仅作工程实践参考；LiveKit adaptive 模型、OpenAI semantic_vad、Deepgram Flux、AssemblyAI 内部模型未公开，无法做本地替换；Gemini Live Duplex 1 为 v1beta，能力可能变化。
