# 03 · 实时语音 / 视频交互 —— 外部项目对照调研
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

- 调研日期：2026-12-17。
- 范围：端点检测与 turn-taking、打断（barge-in）与可恢复打断、半双工 vs 全双工、流式 TTS 首音延迟、AEC/回声、低延迟传输、通话中视觉输入、口型同步。
- 方法：web_search 找候选，web_fetch 抓 GitHub repo/API/raw；未运行任何模型或服务，未做主观听感/延迟实测。每项标注证据类型。
- 已覆盖清单规避：本文件 8 个仓库均不在给定已覆盖清单中。`pipecat-ai/smart-turn` 与已覆盖的 `pipecat-ai/pipecat` 同组织，但它是独立的 turn-detection 模型仓库，不是同一个项目，故纳入并单独说明。

## 0. 核实级别与限制

| # | 项目 | 最后 push（GitHub API） | 核实级别 |
|---|---|---|---|
| 1 | `pipecat-ai/smart-turn` | 2026-11-09 | 我读了 raw README + `inference.py`；未跑模型 |
| 2 | `snakers4/silero-vad` | 2026-11-26 | 我读了 raw README + `utils_vad.py`；未跑模型 |
| 3 | `vocodedev/vocode-core` | 2024-11-15 | 我读了 raw 源码 + `docs/`；未运行 |
| 4 | `TEN-framework/ten-framework`（原 TEN-Agent 重定向） | 2026-12-16 | 我读了 raw 源码；`property.json` 抓取为空/部分 raw 连接重置，未使用 |
| 5 | `kyutai-labs/delayed-streams-modeling` | 2026-01-26 | 我读了 raw README + `scripts/tts_pytorch_streaming.py` + `configs/config-tts.toml`；未跑模型 |
| 6 | `hexgrad/kokoro` | 2025-08-06 | 我读了 raw README + `kokoro/pipeline.py` + issue #287；未跑模型 |
| 7 | `DanielSWolf/rhubarb-lip-sync` | 2026-12-12 | 只读了 raw README；未读源码、未运行 |
| 8 | `Lumonopolis/lipsync-2d` | 2026-11-26（创建于 2026-11-24） | 我读了 raw README + 部分 raw 源码；未下载权重、未复现 benchmark |

**抓取与未核实说明**：
- TEN 的 `ten_turn_detection/property.json`、`ten_vad_python/property.json` 通过 GitHub API 读到的是空对象 `{}`，部分 raw 请求出现 `ECONNRESET`；本文的默认值只取自能读到的 `config.py`，没有使用抓取失败的 property 内容。
- Smart Turn 的「10ms on some CPUs」、Silero 的「30+ms chunk <1ms」、Kyutai 的「0.5s/2.5s delay」、Kokoro 的「82M」、Lipsync-2D 的「40ms lookahead / 11–16× real-time」均为项目 README 声称，本文未独立复现，均按「README 声称」处理。
- Rhubarb 只读了 README，不能证明代码里不存在未文档化的实时路径；本文只把「README 描述的离线 CLI」作为事实。

## 1. 逐项目对照

### 1.1 pipecat-ai/smart-turn

**① repo**：https://github.com/pipecat-ai/smart-turn

**② 核心机制（证据类型：我读了 raw README 与 `inference.py`；未跑模型）**：
- 这是一个音频原生 turn-completion 分类器，不是 VAD：输入 16kHz 单声道 PCM 的最后最多 8 秒，用 `WhisperFeatureExtractor(chunk_length=8)` 提特征，ONNX 推理输出 sigmoid 完成概率，`probability > 0.5` 判为 complete（[inference.py:16](https://github.com/pipecat-ai/smart-turn/blob/main/inference.py#L16)、[inference.py:34](https://github.com/pipecat-ai/smart-turn/blob/main/inference.py#L34)、[inference.py:58](https://github.com/pipecat-ai/smart-turn/blob/main/inference.py#L58)）。
- README 的设计是「先由轻量 VAD 检测静音，再对整段用户 turn 跑 Smart Turn」；若推理完成前又检测到新语音，要拿整段 turn（含新音频）重跑，而不是只跑新增片段（[README.md:90-96](https://github.com/pipecat-ai/smart-turn/blob/main/README.md#L90-L96)）。README 声称 23 种语言（含中文）、CPU int8 版约 8MB、某些 CPU 10ms / 多数云实例 <100ms（[README.md:15-22](https://github.com/pipecat-ai/smart-turn/blob/main/README.md#L15-L22)）。
- 版本细节：README 标题写 Smart Turn v3.2，但 `inference.py` 第 7 行加载的是 `smart-turn-v3.1.onnx`（[inference.py:7](https://github.com/pipecat-ai/smart-turn/blob/main/inference.py#L7)）；使用前要核对权重版本/校验和，不能照抄文件名。

**③ 可借鉴点**：把 Lysmor 的端点判断拆成两段：Silero 只产出「候选静音」，Smart Turn 对当前 turn 最后 8 秒给出完成概率，只有概率过阈值才提交 turn。中文句内停顿/换气不会因为 VAD 静音 100ms 就被切成新 turn；同时 Smart Turn 只在静音时跑，CPU 开销可控。保留 `turn_probability` 进日志，用她自己的语音调阈值，而不是套 0.5 不动。

**④ 不可照搬的原因**：它只回答「这段音频是否说完」，不判断「是否该打断」「是否只是嗯一声」；需要保存当前 turn 最多 8 秒的 16k 音频，超长会截掉开头；不是完整 turn-taking 策略（无 backchannel、无视觉、无文本语义）；README 的 10ms/CPU 是声称而非本机实测；v3.1/v3.2 文件名漂移说明模型资产需要 pin。

**⑤ 对 Lysmor 的启示**：建立一个明确的 `EndpointDecision {vad_silence_ms, turn_probability, action}`，而不是在 VAD 回调里直接 `commit()`。对中文，先把「候选静音」设到 200–300ms，再让 Smart Turn 决定；如果她误抢话，优先调高候选静音/概率阈值，而不是把 VAD 的 100ms 全局改成 1s（那会把所有短句都拖慢）。

### 1.2 snakers4/silero-vad

**① repo**：https://github.com/snakers4/silero-vad

**② 核心机制（证据类型：我读了 raw `src/silero_vad/utils_vad.py` 与 README；未跑模型）**：
- 提供流式 `VADIterator`：`threshold=0.5`、`sampling_rate=16000`、`min_silence_duration_ms=100`、`speech_pad_ms=30`，`neg_threshold` 默认 `max(threshold - 0.15, 0.01)`，用于滞回退出（[utils_vad.py:594-632](https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py#L594-L632)）。只支持 8k/16k（[utils_vad.py:635-636](https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py#L635-L636)）。
- 离线 `get_speech_timestamps` 默认 `threshold=0.5`、`min_speech_duration_ms=250`、`min_silence_duration_ms=100`、`speech_pad_ms=30`（[utils_vad.py:281-296](https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py#L281-L296)）。注意 `window_size_samples` 已标注 deprecated、does nothing；实际窗口按采样率取 512（16k）或 256（8k）（[utils_vad.py:350-351](https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py#L350-L351)、[utils_vad.py:381](https://github.com/snakers4/silero-vad/blob/master/src/silero_vad/utils_vad.py#L381)）。
- README 声称 30+ms 的音频块在单 CPU 线程上处理 <1ms（[README.md:117](https://github.com/snakers4/silero-vad/blob/master/README.md#L117)），并支持 ONNX/PyTorch；本文未复测。

**③ 可借鉴点**：把 `VADIterator` 当「常开的前置门」：每 30ms 喂一块，记录 `speech_prob`，用 `neg_threshold` 做双阈值滞回，`speech_pad_ms=30` 保留起音，`min_silence_duration_ms` 只作为候选静音而不是最终 endpoint。对 Lysmor 的 barge-in，再加一个「最短语音时长/ASR 部分词」条件（例如 150–200ms 或出现非语气词），避免咳嗽、键盘声、短促「嗯」直接打断。

**④ 不可照搬的原因**：VAD 没有语义；100ms 静音对中文停顿太激进；`min_silence_duration_ms` 只覆盖 VAD 状态机，不包含 ASR/TTS/网络延迟；它不处理 AEC，若她的 TTS 从外放漏回麦克风，VAD 会把「她自己的声音」当用户语音。它也不做 backchannel/打断意图分类。

**⑤ 对 Lysmor 的启示**：Silero 永远是 gate，不是 commit；把 `vad_silence_ms` 作为可观测指标，和 Smart Turn 的 `turn_probability` 一起进入决策。对无耳机外放场景，播放期间要结合 `echoCancellation` 与播放状态门控 VAD，不能只靠能量阈值。

### 1.3 vocodedev/vocode-core

**① repo**：https://github.com/vocodedev/vocode-core

**② 核心机制（证据类型：我读了 raw `streaming_conversation.py`、`rate_limit_interruptions_output_device.py`、`constants.py`、`docs/open-source/conversation-mechanics.mdx`；未运行）**：
- `StreamingConversation` 用可中断事件队列组织 LLM/TTS/音频；`AgentConfig.interrupt_sensitivity` 分 low（默认）/high（[conversation-mechanics.mdx:32-36](https://github.com/vocodedev/vocode-core/blob/main/docs/open-source/conversation-mechanics.mdx#L32-L36)）。high 下任何 ≥1 词都算打断；low 下 bot 正在说话时，先看词数：`num_words <= LOW_INTERRUPT_SENSITIVITY_BACKCHANNEL_UTTERANCE_LENGTH_THRESHOLD`（值为 3）就直接当 backchannel 忽略，超过 3 词才去匹配 `BACKCHANNEL_PATTERNS`（[streaming_conversation.py:177-189](https://github.com/vocodedev/vocode-core/blob/main/vocode/streaming/streaming_conversation.py#L177-L189)、[streaming_conversation.py:109](https://github.com/vocodedev/vocode-core/blob/main/vocode/streaming/streaming_conversation.py#L109)）。
- `RateLimitInterruptionsOutputDevice` 的注释写明：下一块音频只能在上一块播放完后发送，所以每块 x 秒的音频要等 x 秒才发下一块；默认 `TEXT_TO_SPEECH_CHUNK_SIZE_SECONDS = 0.1`、`PER_CHUNK_ALLOWANCE_SECONDS = 0.01`；块状态有 `ChunkState.INTERRUPTED`（[rate_limit_interruptions_output_device.py](https://github.com/vocodedev/vocode-core/blob/main/vocode/streaming/output_device/rate_limit_interruptions_output_device.py)、[constants.py](https://github.com/vocodedev/vocode-core/blob/main/vocode/streaming/constants.py)）。
- 端点配置是 Deepgram 适配：`vad_threshold_ms=500`、`utterance_cutoff_ms=1000`；`conversation_speed` 按比例缩放等待时间（[conversation-mechanics.mdx:15-18](https://github.com/vocodedev/vocode-core/blob/main/docs/open-source/conversation-mechanics.mdx#L15-L18)、[conversation-mechanics.mdx:42-44](https://github.com/vocodedev/vocode-core/blob/main/docs/open-source/conversation-mechanics.mdx#L42-L44)）。

**③ 可借鉴点**：给 Lysmor 加一个「backchannel 守卫」：她说话时，1–3 词的「嗯/对/好/是/继续/行」不应触发 barge-in；用 ASR 部分结果 + 词数 + 小词表判断；只有「停/等一下/不对/不是」这类显式停止词，或重复/超过阈值，才进入 commit。播放 chunk 大小要显式配置（例如 100ms），并把「从用户开口到播放停止」拆成 `vad_ms + turn_decision_ms + audio_chunk_boundary_ms` 三段计时。

**④ 不可照搬的原因**：仓库最后 push 是 2024-11-15，作为 2026 年的基线已明显停更；默认端点参数绑定 Deepgram；`interrupt_sensitivity` 只有两档，不是语义模型；low 档的代码顺序是「≤3 词一律忽略」，因此连 `stop` 这种不在词表里的短词也可能被忽略（由代码路径推断，未实跑）；它只解决「停止/忽略」的框架层事件，不保存「已生成但未播放」的文本。

**⑤ 对 Lysmor 的启示**：把打断策略做成 `InterruptPolicy`，而不是一个布尔值：区分 `backchannel`（忽略）、`barge_in`（停播并听）、`stop`（立即停播并丢弃当前 turn）。`stop` 词表必须绕开「≤N 词」规则。播放层要暴露 `played_ms` 和 `chunk_ms`，否则无法评估打断延迟。

### 1.4 TEN-framework/ten-framework（原 TEN-Agent）

**① repo**：https://github.com/TEN-framework/ten-framework（请求 `TEN-framework/TEN-Agent` 被 GitHub API 重定向到该仓库；README/代码显示这是 TEN 的语音 agent 示例与扩展集合）

**② 核心机制（证据类型：我读了 raw `ten_vad_python/config.py`、`ten_vad_python/extension.py`、`ten_turn_detection/config.py`、`ten_turn_detection/turn_detector.py`、`voice-assistant-realtime/.../main_python/extension.py`、`voice-assistant-live2d/README.md`；未运行）**：
- VAD 扩展默认 `prefix_padding_ms=120`、`silence_duration_ms=1000`、`vad_threshold=0.5`、`hop_size_ms=16`；用 `TenVad`（`from ten_vad import TenVad`），16k/2-byte 采样，状态只有 `IDLE/SPEAKING`；`silence_window_size = silence_duration_ms // hop_size_ms`，`prefix_window_size = prefix_padding_ms // hop_size_ms`（[config.py:5-8](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_vad_python/config.py#L5-L8)、[extension.py](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_vad_python/extension.py)）。
- 另有一个 `ten_turn_detection` 扩展：默认 `base_url=http://localhost:8000/v1`、`force_threshold_ms=5000`、`temperature=0.1`；`eval(text)` 去标点后把文本发给 OpenAI 兼容端点，返回 `unfinished|finished|wait`，`asyncio.wait_for(..., timeout=5.0)`，超时默认 `Unfinished`（[config.py:5-12](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_turn_detection/config.py#L5-L12)、[turn_detector.py:14-23](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_turn_detection/turn_detector.py#L14-L23)、[turn_detector.py:82-101](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_turn_detection/turn_detector.py#L82-L101)）。它是文本语义判定，不是音频 turn 模型。
- 实时示例里 `ServerInterruptEvent` 来自 MLLM server 的 `DATA_MLLM_OUT_INTERRUPTED`；`_interrupt()` 只向 `agora_rtc` 发送 `flush`（[extension.py:251-256](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/examples/voice-assistant-realtime/tenapp/ten_packages/extension/main_python/extension.py#L251-L256)）。Live2D 示例是「音频驱动的嘴部运动」+ Agora RTC + Minimax TTS（[README.md:3-11](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/examples/voice-assistant-live2d/README.md#L3-L11)）。

**③ 可借鉴点**：配置命名值得抄：`prefix_padding_ms`、`silence_duration_ms`、`hop_size_ms`、`vad_threshold` 让 VAD 行为可审计；`wait` 作为独立判定（「还没说完但先等等」）比只有 finished/unfinished 更细；`ServerInterruptEvent` 把「打断」建模成显式事件，而不是在音频层偷偷停掉。

**④ 不可照搬的原因**：TEN 是完整运行时（TMAN/extension graph）+ Agora RTC 的示例，单机本地的 Lysmor 引入它会把依赖面和运维面放大；VAD 默认 1s 静音，直接当端点太慢；turn detection 是独立 LLM HTTP 调用，5s 超时对实时对话不可接受，且文本判定需要先有 ASR；最关键的，它的打断由 MLLM server 的 `interrupted` 事件驱动，`_interrupt` 只 flush RTC，而 DSH 宿主会话没有对应的服务器侧 cancel——照搬会留下「用户没听到的文本」。另外 `ten_turn_detection/README.md` 仍是模板（只有 `- xxx feature`）（[README.md](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/ten_packages/extension/ten_turn_detection/README.md)），外围文档不成熟。

**⑤ 对 Lysmor 的启示**：借「事件分离」而不借框架：`vad` 事件、`turn` 事件、`interrupt` 事件分开发；`interrupt` 必须同时做两件事：播放器立即 flush + 宿主 turn 标记 `interrupted`/取消或落盘。不要用「RTC flush」代替「大脑停转」。

### 1.5 kyutai-labs/delayed-streams-modeling

**① repo**：https://github.com/kyutai-labs/delayed-streams-modeling

**② 核心机制（证据类型：我读了 raw README、`scripts/tts_pytorch_streaming.py`、`configs/config-tts.toml`；未跑模型）**：
- STT 用 Delayed Streams Modeling：`stt-1b-en_fr` 约 1B、**0.5 秒延迟**、带 semantic VAD；`stt-2.6b-en` 约 2.6B、**2.5 秒延迟**；支持分块流式、词级时间戳；README 称 H100 可实时处理 400 路，L40S 上 Rust server 可 64 路、3× real-time（[README.md:22-35](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/README.md#L22-L35)、[README.md:44-47](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/README.md#L44-L47)）。
- TTS 的 `tts_pytorch.py` 会等全部文本到齐再生成；`tts_pytorch_streaming.py` 才是全流式：`tts_model.mimi.streaming(1)`、`sounddevice.OutputStream(blocksize=1920)`，边解码边写入队列播放（[README.md:238-240](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/README.md#L238-L240)、[tts_pytorch_streaming.py:223-227](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/scripts/tts_pytorch_streaming.py#L223-L227)）。
- `configs/config-tts.toml` 指向 `hf://kyutai/tts-1.6b-en_fr/...` 的 tokenizer，`batch_size=8`，`authorized_ids=["public_token"]`；模型名 `en_fr`，不是中文模型（[config-tts.toml](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/configs/config-tts.toml)）。

**③ 可借鉴点**：把「延迟」当成显式模型参数而不是事后优化：0.5s 与 2.5s 是两种取舍，Lysmor 也应定义 `turn_wait_budget_ms` 并分别测「误切率 / 等待时间」。TTS 侧的 frame-level 播放队列（小块 `blocksize=1920`、边收边播）比整句返回更接近实时；如果 MiMo 只支持整句，就至少按句切分并预取下句。

**④ 不可照搬的原因**：1B/2.6B 模型、H100/L40S 部署，和 Lysmor 的单机 CPU-only 不匹配；STT 只有 en/fr 或 en，没有中文；TTS 模型名也显示 en_fr；Rust/MLX/PyTorch 多实现带来运维复杂度；0.5s 延迟对中文自然对话仍偏高，不能把它当「低延迟」上限。`blocksize=1920` 的样本数也不能直接搬到 MiMo 的输出采样率。

**⑤ 对 Lysmor 的启示**：不要把「上 WebRTC/换模型」当作低延迟主解；先做预算：`VAD 候选静音 + turn 判定 + ASR + LLM 首 token + TTS 首音 + 播放缓冲`，每段打点。Kyutai 的 0.5s 说明「模型级延迟」很难低于半秒；Lysmor 若用云 TTS，首音预算要更紧，必要时只对短句用本地 fallback。

### 1.6 hexgrad/kokoro

**① repo**：https://github.com/hexgrad/kokoro

**② 核心机制（证据类型：我读了 raw README、`kokoro/pipeline.py`、issue #287；未跑模型）**：
- Kokoro-82M，README 称 82M 参数、Apache 许可权重；`KPipeline(lang_code='z')` 对应普通话，`text, voice, speed=1, split_pattern=r'\n+'` 的调用返回 generator（[README.md:3-5](https://github.com/hexgrad/kokoro/blob/main/README.md#L3-L5)、[README.md:48](https://github.com/hexgrad/kokoro/blob/main/README.md#L48)）。
- 但 `KPipeline.__call__` 的 generator 是**按文本段**：先按 `split_pattern`（默认 `\n+`）切段，非英文还会按约 400 字切块；每一块调用 `KPipeline.infer(model, ps, pack, speed)` 整段生成后，才 `yield self.Result(...)`（[pipeline.py:361-396](https://github.com/hexgrad/kokoro/blob/main/kokoro/pipeline.py#L361-L396)、[pipeline.py:399-442](https://github.com/hexgrad/kokoro/blob/main/kokoro/pipeline.py#L399-L442)）。这不是声码器/帧级的真流式。
- issue #287「I've implemented streaming inference, is there interest in a PR?」在抓取时仍为 open，创建于 2025-12-08（[issue #287](https://github.com/hexgrad/kokoro/issues/287)）；主仓未合入该流式实现（按 issue 状态判断，未读该外部实现）。

**③ 可借鉴点**：作为 MiMo 不可用时的 CPU 本地 fallback：82M 足够小，`lang_code='z'` 覆盖普通话；把 `split_pattern` 改成中文句号/问号/感叹号/换行，按短句合成，第一段合成完就播，记录 `first_segment_ms`；常用短句可缓存音频。

**④ 不可照搬的原因**：它是段级生成，不是真流式；第一段如果很长，首音仍会等整段；中文音质/情感/气声未在本机验证；issue #287 未合入说明主仓没有官方流式承诺；它不解决 turn-taking、打断、AEC。若 MiMo 中文质量更好，Kokoro 只能做 fallback，不能作为主 TTS。

**⑤ 对 Lysmor 的启示**：设计「TTS 降级阶梯」：MiMo 云端（主）→ Kokoro 本地（仅短句 fallback）→ 纯文本。只有当 `first_segment_ms` 低于阈值且音频不卡顿时，才把它标成「本地可用」；不要对外宣称流式 TTS，除非首音确实在整句合成前到达。

### 1.7 DanielSWolf/rhubarb-lip-sync

**① repo**：https://github.com/DanielSWolf/rhubarb-lip-sync

**② 核心机制（证据类型：只读了 raw README；未读源码、未运行）**：
- 通过 CLI 分析一个录音文件，输出「什么时间显示哪个嘴型」的时间线。嘴型有 6 个基础 A–F，加 3 个扩展 G/H/X；`--extendedShapes` 默认 `GHX`；JSON 输出含 `metadata` 与 `mouthCues`，每项是 `{start, end, value}`（[README.adoc:75-77](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/master/README.adoc#L75-L77)、[README.adoc:319-329](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/master/README.adoc#L319-L329)）。`--datFrameRate` 默认 24（[README.adoc:176-179](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/master/README.adoc#L176-L179)）。
- 识别器：`pocketSphinx` 默认，只适合英文；非英文用 `--recognizer phonetic`，语言无关但 README 明确说通常不如 PocketSphinx 精确（[README.adoc:144-147](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/master/README.adoc#L144-L147)、[README.adoc:252-256](https://github.com/DanielSWolf/rhubarb-lip-sync/blob/master/README.adoc#L252-L256)）。

**③ 可借鉴点**：把 `mouthCues` JSON 作为口型时间线的稳定契约：音频/文本 → 一组 `{start,end,value}` → Live2D 嘴部参数；A–F 覆盖闭唇（A）、齿音（B）、开口（C/D）、圆唇/噘嘴（E/F），G/H/X 分别对应 F/V 咬唇、长 L、静音/休息位。中文预生成音频（语音消息、离线语音、缓存句子）可以用 `phonetic` 识别器跑 Rhubarb，得到比「音量驱动」更贴音素的口型。

**④ 不可照搬的原因**：它面向已有录音文件的离线处理，README 描述的流程不是实时流；需要完整录音，CLI 启动/分析会引入延迟；`phonetic` 对中文更不精确；默认 PocketSphinx 是英文；它不提供 Live2D 参数映射，也没有流式 API。对实时 TTS，等整句生成后再跑 Rhubarb 会把首音延迟推得更高。

**⑤ 对 Lysmor 的启示**：把口型拆成两条路：离线/缓存音频用 Rhubarb 生成 `mouthCues` 并随音频一起存；实时流用轻量幅度/viseme 驱动，不等 Rhubarb。`mouthCues` schema 作为两条路的公共接口，方便后续替换模型或做 A/B。

### 1.8 Lumonopolis/lipsync-2d（新项目，补充候选）

**① repo**：https://github.com/Lumonopolis/lipsync-2d

**② 核心机制（证据类型：我读了 raw README + 部分 raw 源码；未下载权重、未运行、未复现 benchmark）**：
- 定位是实时多语言 2D 口型/viseme 预测：README 声称 6.55MB FP16（3.57MB INT8）ONNX、7 种语言（含普通话/英语/日语）、浏览器 WASM 11–16× real-time、40ms streaming lookahead、约 1.5ms/帧（[README.md](https://github.com/Lumonopolis/lipsync-2d/blob/main/README.md)）。这些是 README 声称，未独立测。
- 代码侧：`OUTPUT_HZ = 50`（20ms 一帧），`RHUBARB_SHAPES = ("X", "A", ..., "H")`，15 个 Oculus visemes；Web 侧有 `StreamingMelExtractor`、`StreamingResampler`、`stepStreamingMel`、`StreamingMicHandle`；导出器有 `toRhubarbJson`（`metadata` + `mouthCues`），CLI `SUPPORTED_FORMATS` 含 `json/tsv/xml/live2d/godot/blender`；Python `export_live2d_json` 写出 `ParamMouthOpenY`、`ParamMouthForm`（[constants.ts](https://github.com/Lumonopolis/lipsync-2d/blob/main/packages/lipsync-2d-web/src/constants.ts)、[runtime.ts](https://github.com/Lumonopolis/lipsync-2d/blob/main/packages/lipsync-2d-web/src/runtime.ts)、[exporters.py:66-115](https://github.com/Lumonopolis/lipsync-2d/blob/main/python/lipsync_2d/exporters.py#L66-L115)、[cli.py:24](https://github.com/Lumonopolis/lipsync-2d/blob/main/python/lipsync_2d/cli.py#L24)）。
- 仓库元数据：创建于 2026-11-24，抓取时 0 star / 0 fork；权重不在仓库内，README 说从 Hugging Face 下载。

**③ 可借鉴点**：如果它的 50Hz/Live2D 参数映射在真实模型上成立，这比「音量驱动嘴」更接近 Lysmor 的需求：浏览器内 6.5MB ONNX、中文、无需云、直接输出 `ParamMouthOpenY`/`ParamMouthForm`。先用 20 条她的中文语音做离线 A/B：对比 Rhubarb 的 9 嘴型 cue 与 Lipsync-2D 的 cue，量边界 MAE、闭唇误开、静音抖动；通过后再接 `stepStreamingMel`，否则只用它做离线 cue。

**④ 不可照搬的原因**：项目非常新（创建 2 天后抓取）、0 star、benchmark 是自报；HF 权重未下载、未在目标机 WASM/WebGPU 上复现；40ms lookahead 会加到口型链路；`ParamMouthOpenY/ParamMouthForm` 是通用 Live2D 参数名，不等于她的模型已校准；0 star 意味着维护/兼容风险。不能把它作为唯一口型实现，必须有幅度 fallback。

**⑤ 对 Lysmor 的启示**：做一个 `MouthCueProvider` 接口（离线 Rhubarb / 实时 Lipsync-2D / 幅度 fallback 三种实现），默认只启用幅度；Lipsync-2D 作为实验适配器，跑在 worker 里，不阻塞 TTS 播放；只有 A/B 证明口型滞后小于一帧、静音误开可接受，才在设置里开。

## 2. 三个横切问题

### 2.1 通话中的视觉输入
本次读到的 8 个项目里，没有把摄像头/屏幕帧接入 turn-taking 的证据：Smart Turn、Silero、Vocode、Kyutai、Kokoro、Rhubarb/Lipsync-2D 都是音频链路；TEN 的 `voice-assistant-live2d` 是音频驱动的形象输出，不是视觉输入（[README.md:9](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/examples/voice-assistant-live2d/README.md#L9)）。TEN 的 realtime MLLM 是否接收视觉，本次未读其视觉路径，不作结论。对 Lysmor 的判断：视觉只做「用户显式请求的单帧截图/摄像头帧」，异步返回并插入下一轮上下文，不参与 VAD/端点判定；CPU-only 下不跑连续视频 VLM。

### 2.2 AEC/回声
TEN 走 Agora RTC（[README.md:3](https://github.com/TEN-framework/ten-framework/blob/main/ai_agents/agents/examples/voice-assistant-live2d/README.md#L3)），Kyutai 的 Rust server 走 WebSocket（[README.md:46](https://github.com/kyutai-labs/delayed-streams-modeling/blob/main/README.md#L46)）；本次没有看到这些项目在客户端自研 AEC。Lysmor 的浏览器 WebAudio 方案应依赖 `echoCancellation` + 播放期间 VAD 门控/duck，不要自研 AEC；如果未来做原生客户端，再考虑 WebRTC。

### 2.3 低延迟传输
Kyutai 用 WebSocket、TEN 用 Agora RTC，但两者仍有 0.5s/2.5s 或 1s 级 VAD/模型延迟。对单机浏览器，WS/HTTP 足够；不要为了「低延迟」上 mediasoup/aiortc。真正的瓶颈更可能是 turn 判定、TTS 首音和播放 chunk 粒度。

## 3. 跨项目结论

1. **端点检测正在分成两层：廉价 VAD 做 gate，语义/声学模型做 commit。** Silero 默认 100ms 静音、TEN VAD 默认 1000ms 静音，说明单靠静音阈值无法同时满足「不抢话」和「不拖慢」；Smart Turn 用 8s 音频/0.5 概率补上语义，TEN 用独立 LLM 文本判定补语义但 5s 超时不可接受。反例条件：如果本地 ASR partial 足够快且准，纯文本 turn 判定可能取代音频模型；本次没有看到这样的低延迟实现。
2. **这些框架的 barge-in 基本只解决「停止播放」，没有解决「已生成但未播放的文本」。** Vocode 把 chunk 标成 `INTERRUPTED`，TEN 只向 RTC 发 `flush`；本次读到的这两处实现都没有保存 `text[played_chars:]`。Lysmor 已知的「宿主 turn 继续跑完，留下用户没听到的完整回复」不是实现 bug，而是这类架构的共同盲区。反例条件：如果上游 LLM/TTS 支持服务端 cancel，并在 transcript 上记录已播边界，问题可解；本次 8 个项目未提供 DSH 侧的该契约。
3. **本次 8 个项目没有一个是 Lysmor 意义上的全双工。** 它们做的是「低延迟半双工 + 可打断」：Kyutai 的 0.5s STT delay、TEN 的服务器侧 interrupt + RTC flush、Vocode 的 chunk 边界，都不等于「同时连续听/说 + 回声消除」。反例条件：若把 AEC、持续 VAD/ASR 和边听边说都做进浏览器，半双工判断不成立；本次项目没有走这条路。
4. **感知延迟主要由流式粒度决定，而不是传输协议。** Vocode 默认 100ms TTS chunk、Kyutai 用 1920 sample 的输出块、Kokoro 按文本段整段 yield；WebSocket/WebRTC 不会把段级 TTS 变成帧级。反例条件：在丢包/抖动严重的广域网上，传输/抖动缓冲可能主导；Lysmor 是单机本地，首要矛盾是分段与首音。
5. **口型应作为独立的 20–50Hz 时间线，不能绑在 TTS chunk 或音量上。** Rhubarb 用 `mouthCues`（start/end/value）表达 9 个嘴型，Lipsync-2D 用 50Hz + `ParamMouthOpenY/ParamMouthForm`；前者离线准确、后者实时但未验证。反例条件：如果她的 Live2D 只有简单开/合口两档，幅度驱动就够，不需要 9 viseme。

## 4. 可能击穿 Lysmor 的失败模式

1. **假设「VAD 静音 100ms = 用户说完」会挂。** 中文思考停顿、换气、句中停顿会被切成新 turn，她抢话；把静音调到 1s 又会让所有短句反应变慢。8 个项目里 Silero 默认 100ms、TEN 默认 1000ms，正好说明没有单一值能覆盖，必须两层判定 + 按她的语音调参。
2. **假设「打断 = 停播放」会挂。** DSH 宿主 turn 不会因播放器 flush 而停；`text[played_chars:]` 没有落盘，下一轮若把完整 assistant 消息放进上下文，她会引用用户没听到的内容，或重复已经播过的部分。本次读到的 Vocode/TEN 代码里没有看到「未听文本」的保存路径。
3. **假设「TTS 是流式的，首音就快」会挂。** Kokoro 按文本段整段 yield；MiMo 若按整句返回，第一段合成完之前没有声音；如果第一段还很长，用户会以为她没听见。需要 `first_audio_ms` 实测和短句切分，而不是看 API 是否叫 streaming。
4. **假设「浏览器 AEC 足够」会挂。** 外放/高音量时她的 TTS 会漏回麦克风，Silero 把回声当用户语音，触发自打断或误 commit；`echoCancellation` 在部分设备/耳机切换时并不完美。TEN 走 Agora RTC，客户端没有自研 AEC 的代码证据；Lysmor 的 WebAudio 路径没有 RTC 兜底，必须在播放时门控 VAD 并做实测。
5. **假设「口型/视觉可以跟主环路同步」会挂。** Rhubarb 要等完整录音；Lipsync-2D 自报 40ms lookahead 且未验证；视觉若每帧送 VLM，在 CPU-only 机器上会阻塞 turn。结果要么口型滞后/嘴型错，要么首音和打断延迟被侧信道拖垮。
