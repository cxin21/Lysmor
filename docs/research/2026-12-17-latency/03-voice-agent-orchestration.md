# 语音 agent 端到端编排：流水线并行、抢占式生成、打断与取消
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

调研范围：语音 agent 的编排层（不是单个模型）。只回答一件事：从「用户说完一句 / LLM 开始干活」到「用户听到声音」，这些项目各自把哪一段砍掉了、用什么代价换的。
证据级别说明：**源码/一手文档** = 我读了仓库里的源码或仓库内设计文档并给出文件:行；**README 声称** = 项目自报数字，未复现；**未核实** = 只有二手或只看到引用未看到实现。

---

## 1. livekit/agents —— 抢占式生成 + 可暂停打断 + 「只把播出去的算进历史」

① https://github.com/livekit/agents （Apache-2.0，约 15.6k star，未归档）

② 机制（源码）：

- **抢占式生成（preemptive generation）**：不等 VAD 判「说完」。STT 一给出 final transcript（`audio_recognition.py#L1404-L1421`）或 preflight transcript（`#L1462-L1468`），立刻用该文本起一次 `_generate_reply(..., schedule_speech=False)`（`agent_activity.py#L3241-L3247`），即 LLM 先跑、但不排播。
  - 三道闸：用户已说超过 `max_speech_duration=10.0s` 不预生成（`#L3223-L3227`）；每轮最多 `max_retries=3` 次（`#L3229-L3230`）；`enabled` 默认 True、`preemptive_tts` 默认 **False**（`turn.py#L244-L249`）。
  - **收编条件**：最终 transcript、chat_ctx、tools、tool_choice 全部等价才采用（`agent_activity.py#L3143-L3151`）；用户又说话导致 transcript 变了就立刻取消（`#L3260-L3273`）；若被「已开口的上一句」挡住，则在被打断后重试（`#L3174-L3201`）。这是一套完整的「猜-校验-丢弃」状态机。
  - `preemptive_tts=True` 时甚至在 speech 还没被调度前就开始切句合成（`#L4587-L4597`）。
- **打断不是 kill，是 pause**：检测到用户音频活动后，若开启 pause，则 `audio_output.pause()` + 状态回 `listening`，并把该 speech 记为 `_paused_speech`（`#L2929-L2942`）；默认 `false_interruption_timeout=2.0s`、`resume_false_interruption=True`（`turn.py#L196-L201`）——咳嗽/「嗯」这类假打断会在 2s 内把话接着说下去。`interrupt()` 会先取消抢占式生成（`#L2152`），再把当前与队列中的 speech 逐个 interrupt，返回的 Future 要等**playout 真正结束**才 resolve（`#L2185-L2191`）。
- **只把「播出去的」写进历史**：`_ForwardOutput.forwarded_text` 在 `played=="skipped"` 时返回空串，`partial` 时用 TTS 对齐的 `synchronized_transcript`（`generation.py#L743-L750`）；打断后先 `clear_buffer()` 再 `wait_for_playout()` 拿 `playback_position`（`#L804-L826`）。写回 chat_ctx 的 assistant 消息文本就是 `forwarded_text`，并带 `interrupted` 标记（`agent_activity.py#L4859-L4887`）。
- **首个音频的度量**：`llm_node_ttfs`（time to first sentence）、`tts_node_ttfb`、`playback_latency`、`e2e_latency = started_speaking_at - user.stopped_speaking_at`（`#L4816-L4832`）。
- **端点检测**：默认 fixed，`min_delay=0.5s / max_delay=3.0s`；流式 turn detector 下收到 `0.3s / 2.5s`；`dynamic` 模式用 EMA(alpha=0.9) 学用户停顿（`turn.py#L155-L167`，`endpointing.py#L50-L95`、`#L203-L241`）。
- **工具调用期间**：agent 说话结束但 tool 仍在跑时状态置 `thinking` 而不是 `listening`（`agent_activity.py#L4899-L4909`）；支持 `ToolFlag.CANCELLABLE` 的工具时自动给 LLM 暴露 `cancel_task` / `get_running_tasks`（`#L783-L791`）。
- **filler 机制存在，但接线未核实**：`voice/filler_scheduler.py#L19-L124` 是一个「session 空闲满 delay 就 `session.say(filler)`，agent/用户一开口就重置 dwell，可配 interval / max_steps」的调度器；但我在这几个文件里 grep 不到它的 import 点，**是否在 main 生效未核实**。

③ 可借鉴：抢占式生成的「猜-校验-丢弃」三件套；打断=pause+2s 假打断恢复；历史只记「已播」前缀；四个首帧指标的定义。

④ 不能照搬：整套跑在 LiveKit WebRTC room/agent worker 上，依赖 `rtc.AudioFrame`、room IO、服务端 turn detector 模型；语义 turn detector 是额外模型（本机 CPU 中文不现实）；Python asyncio 多任务结构与 DSH 插件 + 浏览器两端拆分的形态不同。

⑤ 对 Lysmor：

- **预取记忆可提前到「用户还在说」**：现在第 5 步是提交后才 `await promptFragment+recallMemories`（800ms 预算）。抄 LiveKit 的 preflight：VAD 检测到 speech 后每来一次 ASR partial 就发起一次 recall，带 transcript 指纹；最终 transcript 与指纹等价才采用，否则丢弃。等价判定按「规范化后完全相等」，不做模糊匹配。
- **打断要落「已播边界」**：Lysmor 现在停播只清 WebAudio 队列，chat 历史仍是整段。需要为每个已入队句子记录 `audioStartAt`，停播时算 `playedMs`，把它换算成「已播字数」（中文按 4.8 字/秒或 TTS 返回的 timing），截断后写回历史并标记 `interrupted`。这是 LiveKit `forwarded_text` 的最小可移植版。
- **700ms 静音不是只能二选一**：`silenceMs` 可降到 400ms，配一个 800ms 的「软断点重开窗口」——窗口内用户再出声就把这次 ASR 结果当新 revision 丢弃（见下一节 speech-to-speech）。
- **工具轮不该静音**：见第 5 节，改成「filler + 继续听」。

---

## 2. huggingface/speech-to-speech —— 软断点 + 800ms 提交延迟 + generation 计数器取消 + 延迟账本

① https://github.com/huggingface/speech-to-speech （Apache-2.0，约 14.0k star）

② 机制（一手文档 + 仓库内设计文档）：

- **流水线**：VAD → STT → LLM → TTS 四个组件**各自一个线程、队列相连**（`README.md#L129-L136`），本机全本地跑，对客户端说 OpenAI Realtime 协议。
- **软断点（soft end）与重开**：Silero 结束分段后 STT/LLM **可以先跑**；完整轮立刻处理并用 `--speculative_reopen_ms`（默认 800ms）延迟「提交输出」；不完整轮先等 `--smart_turn_incomplete_delay_ms`（600ms）再开跑，输出被 `--smart_turn_max_wait_ms`（2s）兜住。两种等待期内用户又说话 → 该轮作为**更新的 revision 重开**，累积音频重新送入，旧 revision 的成果在到达用户前丢弃（`README.md#L865-L874`）。
- **状态机**：`LISTENING / SOFT_ENDED / ANSWERING / CLOSED` 由 turn tracker 拥有；「更新的轮次会丢弃尚未提交的旧工作，已接受的输出允许放完」（`#L876-L881`）。
- **提交前压住协议事件**：只要该轮还可能重开，服务端就扣住 `input_audio_buffer.speech_stopped` 与最终转写；提交后一次性发 stop + commit + user item + final transcript（`#L892-L895`）。这就是「先算、后认账」。
- **取消用 generation 计数器（CancelScope）**：`cancel()` 使 generation++ 并置 `discarding`；LLM/TTS 每个 token 检查 `is_stale(gen)`；send loop 丢掉「旧 generation」的音频与文本，但要保留 usage 与 `__RESPONSE_DONE__` 哨兵，直到匹配 generation 的哨兵到达才清 `discarding`（仓库内设计文档 `src/speech_to_speech/api/openai_realtime/README.md#L535-L581`）。没有计时器、没有 sleep 猜。
- **历史只留「听到的」**：被取消的回复只保留已发给客户端音频对应的转写，未合成的文本丢弃；最后一段还在合成时按实测语速（未测到前 12 字/秒）估时长；WebSocket 下服务端自己估播放进度（假定客户端实时播放），客户端可用 `conversation.item.truncate` 上报真实播放位置**覆盖**估算；被切的消息标 `incomplete`、文本为已听前缀（`#L259-L314`）。
- **假打断恢复**：`--min_interruption_words` 打开后，打断先「挂起」而非取消——生成继续跑、输出被扣住；打断轮转写词数不足/为空则判为假打断，把「未播的那段（从静音间隙往前 600ms 起）+ 期间新生成的 + 之后的实时输出」接着播；`false_interruption_timeout_ms` 默认 2000ms（`#L611-L623`）。
- **延迟账本**：每个 response 结束打一条 INFO，字段含 `stt / llm / llm_first_tts / tts_ttfa / e2e / vad_settle / vad_decision / hold / llm_rounds`，示例 `e2e=2.01s vad_settle=0.61s hold=0.24s`（`docs/response-latency.md#L6-L9`）；`hold` 就是「等提交/等重开窗口」的时间。
- 工具调用：文档有「Long-running tools」「Start-and-notify: the pattern to prefer for work that takes minutes」两节（`.../README.md#L414-L444`），**具体实现未读**，只登记其存在。

③ 可借鉴：800ms 软断点 + 重开；提交前扣住协议事件；generation 计数器取消；把「hold」单独计时（能直接指出 Lysmor 那 700ms grace 花在哪）。

④ 不能照搬：它是**服务端**替客户端管播放进度（WebSocket 估算 / WebRTC 服务端 pacing），Lysmor 是浏览器自己播、插件在中间，估算位置没有权威来源，必须让浏览器上报；Smart Turn v3.2 是额外 ONNX 模型（CPU 可跑但中文效果未验证，且与本项目已调研的 smart-turn 重复）；默认栈是 Parakeet/Qwen3-TTS，中文要换。

⑤ 对 Lysmor：

- 把 `VAD.silenceMs=700` 拆成三件事：`softEndMs=400`（先断句、先发 ASR）、`reopenMs=800`（窗口内新语音 = 新 revision，丢弃旧 ASR 结果）、`holdMs`（首帧最多压到 200–300ms，别用 700ms）。
- 现在 `stepDelivery` 的 200ms 轮询 + 400ms 防重复写，本质是「等输入框空闲」；可借鉴它「提交是一次性的、由状态机决定」，把「写入输入框」提前到 softEnd 之后、ASR final 之前，final 到了再 submit，省掉一整段串行。
- 逐 token 检查 `is_stale(gen)` 是最省的取消实现：鱼脑侧给每次 LLM/TTS 生成打 `gen`，插件侧 `markWorkTurn` 时 `gen++`，比现在的「整轮不读」更细。
- 立刻补 `first_audio_ms` 一类打点，字段直接照抄它那 8 个（stt/llm_first_tts/tts_ttfa/e2e/vad_settle/hold/llm_rounds/tts=cut）。

---

## 3. KoljaB/RealtimeVoiceChat —— 首句 quick answer 交棒给 TTS，剩余 token 流由 TTS 直接消费

① https://github.com/KoljaB/RealtimeVoiceChat （Apache-2.0，约 3.9k star；README 明确「不再积极维护，只合 PR」）

② 机制（源码）：

- **quick_answer**：LLM worker 逐 token 累积，用 `TextContext.get_context()` 找第一个自然句边界；找到就把该句设为 `quick_answer`、把 `overhang`（越过边界的那几个 token）留下、置 `llm_answer_ready_event` 通知 quick TTS worker（`code/speech_pipeline_manager.py#L330-L404`，边界判定 `#L393-L404`）。
- **两个 TTS worker 接力**：quick worker 只合成 `quick_answer`（`#L534-L641`）；final worker 等 quick 结束且未被取消后，用生成器先吐 `overhang`、再继续迭代**同一个 `llm_generator`** 取剩余 token（`#L643-L700`）——即 LLM 流的所有权从 LLM worker 移交给 TTS，中间不落地成完整字符串。
- **取消靠词面相似度**：新 partial 到达时 `check_abort()` 用 `text_similarity.calculate_similarity` 与当前生成文本比较，`>=0.95` 视为同一句、不打断；否则同步 abort（`#L442-L533`）。abort 是 generation 计数器 + 一组 `stop_*_request/finished` Event 的握手，带 7s 超时和「状态不一致」告警（`#L773-L832`）。
- **首帧下发**：服务端把 PCM 按块 base64 推到 WebSocket（`code/server.py#L376-L511`），队列满则丢块并告警「Possible lag」（`#L280-L287`）——背压是「丢最旧」，不是阻塞。
- **断句用分类模型**：`code/turndetect.py#L1-L25` 载入 `KoljaB/SentenceFinishedClassification`，把「句尾概率」线性插值成停顿阈值（prob 0→1.0s，1→0.0s）。
- **一个诚实的反例**：quick TTS worker 里 `tts_quick_allowed_event` 的等待被注释掉、直接 `allowed_to_speak = True`（`#L582-L598`），注释写着「Temporarily bypass wait」。也就是说「首音前先确认不是误打断」这层门在这里被放弃了。

③ 可借鉴：句边界一出现就交棒（而不是等整段 LLM 结束）；overhang 概念（越过句界的半句不能丢）；用「文本相似度 ≥0.95」避免 partial 抖动触发误取消；队列满丢最旧并计数。

④ 不能照搬：线程 + `threading.Event` 的强同步模型（Lysmor 是单线程 JS + 子进程/HTTP）；RealtimeSTT/RealtimeTTS 依赖重（README 自己写「强烈建议 CUDA GPU」）；`kolja/SentenceFinishedClassification` 是英文语料训练的句尾分类器，中文未验证；项目已停止维护。

⑤ 对 Lysmor：

- 现在的 `createSpeechSplitter(minFirst=12)` 已经有了「首句更短」的思路，但缺 **overhang**：切句时把超出边界的半句留给下一段，而不是丢回 LLM。鱼脑 `voice.js` 的 splitter 应显式返回 `{sentence, overhang}`，并让 TTS 队列按 overhang 续接。
- 400ms 轮询 `/voice/queue` 可以保留，但「取到句子 → POST /voice/stream」应允许**并发多条**（当前是逐条），否则第 2 句要等第 1 句合成完——这正是 quick/final 双 worker 想解决的事。
- 取消判定加一条便宜规则：新 partial 与「正在合成的句子」相似度 ≥0.95 就不打断（中文用去掉标点后的字符级 LCS 即可，不必上模型），能明显减少 VAD 抖动导致的半句截断。

---

## 4. bolna-ai/bolna —— 电话 agent 的 filler 工程：系统提示里写死「先说一句」，工具调用前预录 wav

① https://github.com/bolna-ai/bolna （MIT，约 0.9k star）

② 机制（源码，`bolna/agent_manager/task_manager.py`）：

- **filler 是配置项**：`use_fillers` 默认 False，仅非 turn-based 会话开启（`#L1029-L1030`）；开启后把 `FILLER_PROMPT` 拼进 system prompt 的 Note 段（`#L2890-L2891`、`#L2958-L2960`），即让 LLM 自己决定说「嗯/我看看」这类词。
- **filler 也有预录音频**：`message_category == "filler"` 的文本直接从 `self.filler_preset_directory/{text}.wav` 读本地文件，不走 TTS（`#L9214-L9217`）。**该目录的赋值位置未逐一核对**。
- **工具调用前的一句是单独的文案函数**：函数调用路径上先 `compute_function_pre_call_message(...)` 得到 pre-call 语句再合成/发送（`#L5366`、`#L5391`、`#L10598`、`#L10661-L10663`；s2s 模型下用 `trigger_response(instructions="Say exactly this, and nothing else: ...")` 强制说出）。
- **打断按词数**：`number_of_words_for_interruption` 默认 **3**（`#L1131-L1134`，可按节点覆盖 `#L1696-L1702`），配合 `ACCIDENTAL_INTERRUPTION_PHRASES` 与 `InterruptionManager`（`#L1139-L1146`）过滤「嗯/okay」类误打断；真打断时 `cancel_in_flight_response()` 取消在途 LLM（`#L1670-L1674`）。
- **延迟账本**：`_stamp_llm_latency_dict` 把 `llm_start_ms / input_tokens / output_tokens / cached_tokens / response_text` 等写进每轮 row（`#L1307-L1343`），另有 `llm_first_buffer_generation_latency`（`#L4167-L4168`）与 `optimize_latency` 开关（`#L1012`）。

③ 可借鉴：把「工具/长任务前必须说一句」做成**提示词契约 + 可替换的固定音频**两层；用词数阈值而不是纯 VAD 判打断；延迟 row 的字段设计。

④ 不能照搬：电话链路（8k 重采样、Twilio/Plivo、output loop 的 sleep 背压）与浏览器无关；filler 依赖 LLM 配合（提示词工程），模型不听话时会退化成「先沉默」；MIT 但托管 API/控制台闭源，部分能力只在云端。

⑤ 对 Lysmor：

- 现在第 8 步「出现 tool-call → 整轮静音」是**策略选择**，不是技术限制。最小改动：tool-call-delta 一到，立刻播一条预录 filler（本地 wav，几十 KB，零 TTS 延迟），例如「我看一下」；再把 `markWorkTurn` 的语义从「这轮不读」改成「这轮的正文不读、filler 照读」。
- filler 分两级：短 filler（0.5–1s，wav）覆盖 1–3s 的工具耗时；长任务（>5s）再补一条「还在查」的 filler，用 `interval` 控制，避免复读。
- 打断阈值别只看 VAD：Lysmor 的 `minSpeechMs=350` 只保证「有声」，不保证「有词」。加一条「首包 ASR 至少 2 个字才真打断」，否则「嗯」会反复截断。

---

## 5. openai/openai-realtime-agents —— 用提示词强制「先 filler、再调工具」，把等待变成对话的一部分

① https://github.com/openai/openai-realtime-agents （MIT，约 7.0k star）

② 机制（源码 + README）：

- Chat-Supervisor 模式：realtime 小模型负责对话与收集信息，重活交给文本大模型（`gpt-4.1`）当 supervisor；README 自报「『give me a moment to check on that』说完到下一句开始约 2s」（**README 声称，单例截图，未复现**）。
- 关键在于它把「等待」写成硬约束：`src/app/agentConfigs/chatSupervisor/index.ts#L64-L67` —— *"Before calling getNextResponseFromSupervisor, you MUST ALWAYS say something to the user... Never call ... without first saying something"*，并给出 Sample Filler Phrases（`#L79-L81`：「One moment.」「Give me a moment.」）；supervisor 返回 `# Message\n...` 让 chat agent 直接念（`#L91-L92`）。
- 也就是说：它没有消灭 2s 的工具等待，而是**保证用户在这 2s 里已经听到了一句人话**，并且这句话是模型自己生成的（不是固定音效）。

③ 可借鉴：把「工具前必说一句」写成 prompt 契约 + 兜底固定句；supervisor 返回「可直接朗读的句子」而不是结构化结果，减少一次改写。

④ 不能照搬：依赖 Realtime API 的服务端 VAD/打断与音频输出（`response.cancel` 等事件由服务端语义定义），Lysmor 是宿主 LLM 流 + 自己切句，没有等价的服务端打断；双模型方案在单机上等于多一次大模型调用，延迟只会更差。

⑤ 对 Lysmor：

- 最省的一招：在 DSH 的系统提示/工具描述里加一条硬规则——「调用任何工具前，先输出一句不超过 15 字的口头语（如『我看一下』）」。配合第 4 节的预录 wav 兜底，即使模型漏了也不静音。
- 工具返回后不要整段重写：让模型只输出「结论首句」，剩余细节按需展开；否则首音又被整段生成拖住。
- 这条与第 8 步的 `markWorkTurn` 直接冲突，必须二选一：要么保留「工具轮全静音」，要么接受「filler + 结果首句」。建议后者，并把 filler 计入「本轮已开口」，这样 `SPEECH_GRACE_MS` 的 700ms 判断可以缩短到 200ms（已经开口就不必再等）。

---

## 6. google-gemini/live-api-web-console —— 浏览器侧「停播」的正确做法：清队列 + 100ms 淡出 + 重建 gain

① https://github.com/google-gemini/live-api-web-console （Apache-2.0，未归档）

② 机制（源码 `src/lib/audio-streamer.ts`）：

- 播放用 `AudioBufferSourceNode` 预调度：`startTime = max(scheduledTime, currentTime)`，`scheduledTime = startTime + duration`（`#L183-L187`），队列空且流未结束时用 100ms 间隔的 `setInterval` 轮询补料（`#L189-L212`）。
- `stop()`：`isPlaying=false`、`isStreamComplete=true`、**清空 audioQueue**、`scheduledTime` 重置到 `currentTime`，然后 `gainNode.gain.linearRampToValueAtTime(0, currentTime+0.1)`，200ms 后断开旧 gain、新建 gain 接回 destination（`#L215-L236`）。
- `resume()`：`scheduledTime = currentTime + initialBufferTime`，gain 回 1（`#L238-L245`）。
- README 说明它是 Live API over websocket 的 React starter，含流式播放、麦克风/摄像头/屏幕采集。**除播放器外未读其余源码。**

③ 可借鉴：停播必须做「队列清空 + 短淡出 + 重建节点」三步，否则 `AudioBufferSourceNode` 已经 `start()` 的缓冲会继续出声，出现「已打断但还在说」；`scheduledTime` 是唯一可靠的「已排到哪」游标。

④ 不能照搬：它是 Live API 服务端 VAD/打断，客户端只负责播；没有 ASR/TTS 队列、没有中文、没有 DSH 宿主 LLM。

⑤ 对 Lysmor：

- 现在 `client.js` 停播只 `stop()`/清数组，若已经 `source.start()` 的 buffer 还在播，就会「打断后仍有半句」。照抄三步：清 queue → `gain.linearRampToValueAtTime(0, now+0.08)` → 200ms 后重建 gain。
- `scheduledTime` 顺便就是「已播边界」的权威时钟：停播瞬间 `playedSec = scheduledTime - turnStartTime`，可直接喂给第 1 节的 transcript 截断，不需要额外打点。
- 首帧前留 `initialBufferTime`（建议 80–120ms）能显著减少 underrun 卡顿，代价是首音 +0.1s；Lysmor 现在是「收到就 start」，弱网会断续。

---

## 横向对照表

| 项目 | 路线 | 关键机制 | 首音/首字策略 | 打断/取消语义 | 证据级别 |
| --- | --- | --- | --- | --- | --- |
| livekit/agents | WebRTC agent 框架 | 抢占式生成 + 校验收编；打断=pause + 2s 假打断恢复；历史只记已播前缀 | 首句即合成（`preemptive_tts` 默认关）；`llm_node_ttfs` / `tts_node_ttfb` / `playback_latency` / `e2e_latency` 四项打点 | 用户音频活动 → pause，超时 resume；`interrupt()` 等 playout 清空后才 resolve；chat 历史按 `playback_position` 截断 | 源码（多文件带行号） |
| huggingface/speech-to-speech | 本机四线程流水线 + OpenAI Realtime 协议 | 软断点 400ms 级 + 800ms 提交延迟 + revision 重开；generation 计数器取消；提交前扣住协议事件 | 先跑 STT/LLM，输出被 `hold` 住；完整轮立刻处理，不完整轮 +600ms | `cancel()` 使 gen++ 并 discard，逐 token `is_stale` 检查；假打断挂起不取消，可续播 | 仓库内设计文档 + 延迟文档（带行号）；源码未逐行读 |
| KoljaB/RealtimeVoiceChat | 本机 WebSocket + 线程/Event | 首句 quick_answer 交棒 TTS，剩余 token 由 TTS 生成器直接消费；相似度 0.95 判定是否 abort | 首个自然句边界即合成，不等整段 | generation 计数 + stop Event 握手（7s 超时）；partial 相似度 <0.95 才打断 | 源码（带行号） |
| bolna-ai/bolna | 电话 agent 编排 | filler 提示词 + 预录 wav；工具前 pre-call 文案；按词数判打断（默认 3） | 工具/长任务前必说一句；filler 走本地文件不走 TTS | `cancel_in_flight_response()`；`InterruptionManager` + 意外打断短语表 | 源码（带行号）；filler 目录赋值未核实 |
| openai/openai-realtime-agents | Realtime API + 双模型 | 提示词强制「先 filler 再调工具」；supervisor 返回可直接朗读的句子 | 不降首音，降「无回应时间」 | 依赖服务端 Realtime 事件（`response.cancel` 等），未在本仓库实现 | 源码（提示词文件带行号）+ README 自报 2s |
| google-gemini/live-api-web-console | 浏览器 Live API 客户端 | 播放器：预调度 + 清队列 + 100ms 淡出 + 重建 gain | 首帧前 `initialBufferTime` 缓冲 | 客户端 `stop()` 立即静音；服务端 VAD 决定是否真打断 | 源码（audio-streamer.ts 带行号）；其余未读 |

---

## 三个能直接落到 Lysmor 的参数级结论

1. **断句不该是 700ms 一个数**：`softEndMs≈400` + `reopenMs≈800` + `holdMs≈250`。首音前压的时间从 700ms 降到 250ms，代价是「可能重开一次 ASR」，而重开的成本远低于每次都多等 700ms。
2. **历史必须按「已播」截断**：任何打断路径（用户说话、tool-call-delta、切轮）都要先把 `playedSec` 落下来，再截 transcript。否则下一轮 LLM 会以为整段已经说过，出现「你刚说的我没听到」式错位。
3. **工具轮不要静音**：`markWorkTurn` 改成「正文静音、filler 照播」，filler 用预录 wav（10–20KB/条），首条在 tool-call-delta 到达后 ≤100ms 出声；这比任何 TTS 优化都便宜。

> 未核实项汇总：LiveKit `filler_scheduler` 的接线点；speech-to-speech 的 long-running tool 实现细节；bolna `filler_preset_directory` 的赋值；openai-realtime-agents 的 2s 为单例自报；gemini console 除播放器外的源码。
