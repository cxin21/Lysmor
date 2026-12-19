# 实时语音 / 视频通话与 LLM 任务执行延迟调研（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 回应的问题：「开启语音和视频通话时，每说一句话、或者让 LLM 执行任务，都要等很久才会得到回复。」
> 本文件只做调研与建议，**不修改任何代码**。与既有 `docs/research/ext-2026-12-17/03-realtime.md` 的分工：03 调研「该不该说」（端点检测 / turn-taking / 口型）；本文只回答「从说完到被听见/看见，时间花在哪、别人怎么省」。不重复 03 已覆盖的 9 个项目（pipecat、smart-turn、silero-vad、vocode-core、TEN、kyutai delayed-streams、kokoro、rhubarb-lip-sync、lipsync-2d）。

## 0. 一页结论

1. **不是单点慢，是 7 段串行等待叠出来的。** 当前通话链路里每一段都在等上一段完全结束：700ms 静音断句 → 整段上传 ASR → 整段文本写输入框再 submit → 每轮 pre-step 先等鱼脑召回（预算 800ms，冷启动 1500ms）→ LLM 首字 → 首句攒够 12 字 + 再压 700ms 静默窗口 → 400ms 轮询 → TTS 首包。典型一轮约 4–7 秒（估算，§1.3），其中**纯本地人为等待 ≥ 2.2s**，与模型快慢无关。
2. **工具轮是最大的感知延迟**：只要这一轮出现任何一次工具调用，`markWorkTurn`（`index.js:635`）会把整轮朗读掐掉（连已开口的中间说明也立刻停播），直到 `turn-stopping` 才把最后一条回复整段入队；工具执行期间**完全静音、没有提示音、没有状态播报**。用户说「让她执行任务要等很久」主要就是这一段无反馈静默。
3. **视频帧当前不在同一条链路里**，不存在「视频帧拖慢音频」：插件视频通话窗（`client.js:2703 HerVideoCall`）只做 Live2D 大画面 + 本地 `<video>` 画中画，摄像头帧不上传、不进 ASR/LLM/TTS。真正可能抢资源的是另一条**旧视频服务**（`code/video/server.py` 的摄像头/屏幕 loop + 本地 Ollama 视觉模型），当前插件通话不经过它；是否在后台占 CPU 需实测（§7 未核实）。
4. **先做不换模型的**：先补分段打点（§5 P0-1，没有尺子就无法验收），再做：① 工具轮不再静音，改「预录 filler + 工具后结果重开」，并把首句 700ms 阻塞窗口降到 150–200ms；② 首句 12→6–8 字、后续块放大、从句降级、TTS 并发；③ 队列轮询改事件推送；④ 断句拆成 softEnd/reopen/hold 三件套；⑤ 视频帧处理永远 worker + 有界过期队列，不进音频车道。

## 1. 当前链路：等待发生在哪一阶段（读码核实）

### 1.1 链路总览（通话模式，读码核实）

```text
用户开口
  │ ① 本地 RMS VAD，80ms 一帧（client.js:2245）
  ▼
静音 ≥700ms 才停录（client.js:2501-2505）           ← 必须等整句结束，且固定等 700ms
  │ ② MediaRecorder 整段 webm/opus → decodeAudioData → OfflineAudioContext 重采样 16k → WAV（client.js:2775 blobToWav16k）
  ▼
单次 POST /voice/asr（整段上传，非流式）（client.js:2409-2415；index.js:2305；voice.js:607 transcribe）
  │ ③ MiMo ASR 一次性返回完整文本（无 partial）
  ▼
文本写进 DSH 输入框，再 submit（client.js:2347 stepDelivery：200ms 轮询 + 400ms 防重复写）
  │ ④ 输入框非 plain 时最多等 30s（client.js:2355-2362）
  ▼
DSH 一轮开始：agent/pre-step 先 await 鱼脑 promptFragment + recallMemories（预算 800ms，冷启动 1500ms，index.js:464）
  │ ⑤ 超时才降级用缓存
  ▼
宿主 LLM 流式 text-delta（agent/assistant-stream）
  │ ⑥ 出现任何 tool-call-delta → markWorkTurn：整轮不朗读（index.js:635-650）
  │ ⑦ 否则进 createSpeechSplitter：首句 minFirst=12 字才放行（voice.js:323-324）
  │    且首句还要压 SPEECH_GRACE_MS=700ms 窗口（index.js:607）
  ▼
queueSpeak 入队 → 浏览器每 400ms 轮询 /voice/queue（client.js:2859）
  │ ⑧ 轮询延迟 0–400ms
  ▼
POST /voice/stream（index.js:2427）→ streamSynthesize MiMo mimo-v2.5-tts SSE pcm16 24k（voice.js:524）
  │ ⑨ 等 TTS 首包
  ▼
WebAudio 每块到达即播（client.js:1716 push，10ms 调度）
```

### 1.2 逐段事实与代价（读码核实；数字除配置常量外均为估算）

| # | 阶段 | 代码位置 | 当前行为 | 串行代价 | 性质 |
|---|---|---|---|---|---|
| ① | 断句 | `client.js:2245` | VAD `silenceMs=700, minSpeechMs=350, intervalMs=80` | 话音结束→提交固定 ≈0.70–0.78s | 人为配置 |
| ② | 录制与重采样 | `client.js:2775` | 整段 MediaRecorder → 解码 → 16k WAV | 随句长线性（3s 语音约几十~百 ms，未实测） | 结构性 |
| ③ | ASR | `client.js:2409` / `index.js:2305` / `voice.js:607` | 整段 wav 一次 POST，非流式，等完整文本 | 远端整段识别，未打点（未核实） | 结构 + 上游 |
| ④ | 入框提交 | `client.js:2347-2405` | 200ms 轮询 + 400ms 防重复写 + 最多 30s 等输入框空闲 | ≈0.2–0.6s | 人为轮询 |
| ⑤ | pre-step 召回 | `index.js:410-498`（预算 `:464`） | 每轮先 await 鱼脑 fragment + recall，预算 800/1500ms | ≤0.8s（冷启 1.5s）才进入模型 | 人为预算 |
| ⑥ | 工具轮静音 | `index.js:635-650`、`727-763` | 任何 tool-call-delta → 整轮不念；turn-stopping 才整段念最后一条 | 整个工具执行时长（数秒~数十秒）无声 | 结构性 |
| ⑦ | 首句门槛 | `voice.js:323-324`、`index.js:607` | `minFirst=12` 字；首句压 `SPEECH_GRACE_MS=700ms`（可用 env `LYSMOR_SPEECH_GRACE_MS` 覆盖） | 首句可合成后 ≥0.7s 才入队 | 人为配置 |
| ⑧ | 队列轮询 | `client.js:2859` | setInterval 400ms | 平均 0.2s，最坏 0.4s | 人为轮询 |
| ⑨ | TTS 首包 | `voice.js:524` | MiMo 流式 SSE pcm16；每句一次请求 | 上游首包，未打点（未核实） | 上游 |

读码补充（容易漏判的细节）：
- 闲聊轮只要没有工具调用，`end` 帧到达时 `drainPending` 会清掉 grace 定时器直接入队，**短回复不会额外吃 700ms**；700ms 卡的是「长回复的第一句」和工具轮被切断的那一刻。
- 工具轮结束后 `turn-stopping` 把「最后一条 assistant 消息」`stripForSpeech(maxChars=400)` 后**一次**入队（`index.js:727`），客户端拿整段发一个 `/voice/stream` 请求；同时 splitter 本身也带 `hardCap=maxChars=400`（`voice.js:326`、`index.js:609`）——**超过 400 字的回复会被截断念不全**（顺带发现的缺陷，不是延迟问题）。
- 打断链路齐全：语音打断 `BARGE`（`client.js:1707`：duck 立即静音 / suspend 500ms / commit 2000ms，热身 3000ms）；commit 时 `POST /interrupt` → 清未播队列（cut）+ `agent.cancel()` 取消当前 turn（`index.js:2362-2385`）。问题不是不能打断，而是**等待太久**。
- 播放器每块到达即 `start(at)`（`client.js:1716-1745`），无首块缓冲门槛；`stop()` 对每个源 `stop(0)` 硬停、无淡出（可能有爆音）。
- 每句一次 `/voice/stream` 请求，客户端 `chainRef` **串行**排队（`client.js:2843-2856`）：第 2 句的 TTS 要等第 1 句音频流**读完后**才发起，长回复中间会出现句间空隙。
- 全仓无 `first_audio_ms`、`asr_ms`、`ttft_ms`、`grace_ms`、`queue_poll_ms` 等打点（grep 零命中）；也没有任何 earcon / filler（`assets/` 只有 live2d，无音频文件；grep `earcon|filler|提示音` 无命中）。`callPhase='thinking'` 是静态 UI 标签（`client.js:1666` 文案「她在想…」，`:2416` 在 ASR 提交后置一次），工具执行期间**不更新**，也不发声。
- `/voice/stream` 已带 `x-accel-buffering: no`（`index.js:2451`），代理缓冲不是主因。

### 1.3 一轮对话的时间预算（估算，需 §5 P0-1 打点替换）

```text
VAD 静音等待        700 ms    (配置常量，确定)
重采样/编码          50 ms    (估算)
ASR 整段识别         ?        (未打点；云端整段，保守按 800–1500 ms 估)
入框+submit        200–600 ms (代码 200ms 轮询 ×1–3 拍)
pre-step 召回      100–800 ms (预算上限 800ms；鱼脑本地快时更少)
LLM 首字           ?        (模型相关，未打点)
首句门槛+grace      0–700 ms (首句有标点后还要等 700ms；短回复 flush 不吃)
队列轮询            0–400 ms (平均 200 ms)
TTS 首包           ?        (未打点)
────────────────────────────────────────
固定/人为段合计 ≈ 1.1–3.0 s（不含 ASR/LLM/TTS 三个上游）
整轮典型        ≈ 4–7 s（估算，实际用打点替换）
```

### 1.4 工具轮（让 LLM 执行任务）为什么「特别久」

- 进入工具轮的唯一信号是 `tool-call-delta` / `block-start(tool*)`（`index.js:643-648`）。命中后 `markWorkTurn`（`index.js:635`）：`work=true`、清 pending、若已开口立刻 `cutSpeech` 停播。之后整轮无任何 TTS，直到 `agent/turn-stopping`（`index.js:725-763`）从 `session.ownEvents()` 倒找最后一条 `assistant/message` 整段入队。结果：从「她开始干活」到「她报结果」之间是**纯静音**，加上工具执行时间，感知就是「她是不是没听见」。
- 即使工具只花 200ms，这一轮也不念中间说明，只念最后一句；而 LLM 面板上已经有流式文字在动——语音用户看不到。
- `agent/pre-step` 在工具循环里每一步都会触发；读码看它每步都会执行召回 await（`appendVolatile` 有跨轮同文本去重与 1500 字截断，`index.js:433-453`），**所以多步工具轮可能反复吃 800ms 预算**（每步是否真触发需实测，§7）。
- 预读队列在打断后进 `pendingCues` 等待，且 cue 闸门在通话中直接 defer（`cue.js` `if (ctx.callActive) defer`），**主动 cue 不会与通话抢 turn**——这条已排除。

### 1.5 视频通话与「视频帧处理」的真实位置

- 插件视频通话窗（`client.js:2703-2750`）：`getUserMedia({video:{width:320,height:240}})` 只设到本地 `<video>` 画中画；**无帧上传、无帧处理、无 VLM 调用**。音频走同一条通话链路。所以视频通话与语音通话的延迟差异≈摄像头打开那一下，**不存在视频帧占用音频链路**。
- 旧视频服务 `code/video/server.py`（当前插件通话不经过）：有 `camera_interval_ms` 默认 15000 的摄像头 loop、`screen_companion_loop`、`dad_presence_loop`，`describe_frame` 调本地 Ollama `qwen3-vl:8b`（fallback `qwen3-vl:4b`），`aiohttp.ClientTimeout(total=90)`，且 `llm_reply` 是 `stream:False`（`server.py:1923-1960`）。若它在后台跑，8B 视觉推理在 CPU 上会抢资源；**需实测是否在跑、是否与通话重叠**。
- 若以后要在通话里做摄像头理解：按 §3-D5（aiortc/有界队列/过期丢弃）与 §3-C1（AvatarRunner 音频主时钟）设计，帧永远不进音频请求线程。

## 2. 调研方法与范围

- 日期 2026-12-17。方法：4 个调研子代理按路线分工，读 GitHub README / raw 源码 / 官方 docs / 规范，不看二手转述；**未运行任何模型/服务，未测本机延迟**。主文档作者对仓库侧事实逐条读码核实（§1），对外部项目按子代理给的行号抽查关键机制。
- 原始调研文件（每个项目带来源与行号，本文只做压缩）：`docs/research/2026-12-17-latency/01-streaming-asr.md`（8 项）、`02-incremental-tts.md`（6 项）、`03-voice-agent-orchestration.md`（6 项）、`04-streaming-llm-tools-video.md`（7 项，其中 livekit/agents 与 03 重复计 1）。
- 去重后**独立项目 26 个**（≥10）。证据级别记号：**[本仓读码]** = 主文档作者读本仓代码确认；**[源码·子代理]** = 子代理读项目源码并给行号，本文件未二次复核；**[文档]** = 子代理读官方 docs/规范；**[README 声称]** = 项目自报数字，未复现；**[未核实]** = 仅见线索。

## 3. 项目清单（按路线分组；每项：链接 / 怎么处理延迟 / 可借鉴 / 不能照搬 / 对 Lysmor 的启示）

### 3.A 流式 ASR 与「提前提交」（目标：不等整句结束）

#### A1 ufal/whisper_streaming —— LocalAgreement-2：两次假设一致才提交
- 链接：https://github.com/ufal/whisper_streaming ｜ 证据：**[源码·子代理]**（`whisper_online.py` L359-L526）、3.3s 延迟为 **[README 声称]**；项目自述 2025 起被 SimulStreaming 取代。
- 怎么处理延迟：`HypothesisBuffer.flush()` 取**最后两次 insert 的最长公共前缀**才提交（L396-L417），n-gram 去重（L378-L394），每轮对整个缓冲区重解码（L477-L526）；VAD 仅作门控（VAC 500ms 静音收句）。
- 可借鉴：「提交/假设」两层状态是任何非流式模型做伪流式的通用骨架；判据是纯文本比较，零模型成本。
- 不能照搬：每轮重解码整缓冲，CPU 随句长线性涨；Whisper 系、中文标点弱。
- 对 Lysmor 的启示：继续用云端 MiMo 非流式 ASR 时，**唯一能借的提交判据就是文本一致法**；可先做「整段 ASR 的 preview/final 两级 + 旧结果作废」，再谈换模型。

#### A2 ggml-org/whisper.cpp（`examples/stream`）—— 滑窗伪流式的反例
- 链接：https://github.com/ggml-org/whisper.cpp ｜ 证据：**[源码·子代理]**（`stream.cpp` L20-L28, L129-L143；`stream/README.md` L3-L36）。
- 怎么处理延迟：`step_ms=3000 / length_ms=10000` 每 3 秒把最近 10 秒整窗重解码；默认输出用 ANSI 原地重写；`--step 0` 才切 VAD 门控滑窗。
- 可借鉴：`--step` 与 `--length` 解耦、用 VAD 门控省算力；`--step 0` 的 VAD 门控与浏览器 wasm 版是可运行的对照。
- 不能照搬：**无一致性提交语义**，文本会反复改写，不能当下游（LLM/TTS）的输入源；示例模型 `base.en`。
- 对 Lysmor 的启示：反面教材。如果只把「整段上传」改成滑窗分块却不加「已提交/未提交」两层状态，输入框里的字会跳变，比现在更糟。

#### A3 k2-fsa/sherpa-onnx —— 原生流式模型 + 三档 endpoint 规则
- 链接：https://github.com/k2-fsa/sherpa-onnx ｜ 证据：**[源码·子代理]**（`endpoint.h` L41-L52、`online-recognizer.cc` L130-L131）+ 文档（wasm 中文 demo、14M 中文模型）。
- 怎么处理延迟：原生流式 zipformer transducer，chunk-16 帧（≈160ms）+ left-128 上下文；endpoint 三规则 `2.4s 无字 / 1.2s 有字后 / 20s 强制断`；命中后可重置 encoder state；wasm 可跑中英。
- 可借鉴：「出字」与「断句」是两件事——模型出增量、规则判句尾；三档规则比单一静音阈值稳；中文 14M 可作离线退路。
- 不能照搬：换成它就等于换 ASR 供应商，中文 CER/热词要重测；模型几十 MB 随插件分发与现在「一个 HTTP 接口」架构不同。
- 对 Lysmor 的启示：即使不换模型，也可照抄结构——`/voice/asr` 返回 `{text, isFinal}`，浏览器 `isFinal=false` 先渲染、true 再 submit；端点参数照抄为预提交三档（400ms / 600ms / 15000ms）。

#### A4 QuentinFuxa/WhisperLiveKit —— AlignAtt：用注意力判「词说完」
- 链接：https://github.com/QuentinFuxa/WhisperLiveKit ｜ 证据：**[源码·子代理]**（`simul_whisper/config.py` L8-L16、`eow_detection.py` L62-L72、`simul_whisper.py` L393/L438）+ 文档；许可证未核实。
- 怎么处理延迟：cross-attention 判「注意力已看到哪帧」、CIF 词边界阈值 0.999，词级提交（不等静音）；同时带 LocalAgreement 实现；`language` 默认 `zh`，`segment_length=1.0`、`audio_max_len=20`。
- 可借鉴：提交判据粒度到**词**，比两轮一致更早；CIF 词边界 = 「一个词说完就提交」；中文默认说明路线非英文玩具。
- 不能照搬：需要 Whisper 的 cross-attention 张量，强绑定 Whisper 系 backend；MiMo 云端接口不暴露 attention，**结构上无法迁移**；依赖 torch。
- 对 Lysmor 的启示：不可迁移部分说清；可借的是「**字级提交 + 先预合成后播放**」：首 4–6 个字就发起 TTS 预合成（不播），提交满 12 字再放行，把合成藏进用户还在说话的窗口。

#### A5 KoljaB/RealtimeSTT —— 两级文本：Live-flush Preview + 精修 Final
- 链接：https://github.com/KoljaB/RealtimeSTT ｜ 证据：**[文档]**（README 1.2.0 说明 L19-L46、L63-L82）+ 数字 **[README 声称]**（12s 英文：live-flush 48ms / tail 149ms / 整轮重解 ~710ms，CPU Linux x86-64，未复现）。
- 怎么处理延迟：检测到停顿时在流式模型 state **副本**上解码未 finalize 段，直播流不打断；精修只解最新段拼到已识别文本；`previewRequestId` 让后一次作废前一次；快/慢两模型分工。
- 可借鉴：**preview 可被覆盖、final 才是权威** 的两态协议；state 副本解码；tail-anchored 让成本不随轮长增长。
- 不能照搬：快路径依赖 sherpa-onnx 英文模型（中文未验证）；只在 Linux x86-64 实测；依赖面宽。
- 对 Lysmor 的启示：最值得照抄的形态——`/voice/asr` 拆 `preview` + `final`（带 `previewRequestId`）；同一 MiMo 也能两级：preview 只发最近 2 秒 + 上文提示，final 发整段。

#### A6 usefulsensors/moonshine —— 端侧流式模型，80ms lookahead
- 链接：https://github.com/usefulsensors/moonshine ｜ 证据：**[源码·子代理]**（`moonshine-streaming-model.h` L27-L70）+ 文档（wasm STT 示例）；80ms 换算与中文精度 **[未核实]**。
- 怎么处理延迟：`frame_len=80`、`total_lookahead=16`（≈80ms）、decoder KV cache 只算新增；`on_text`（partial）/`on_line`（final）两回调；浏览器 wasm 可跑。
- 可借鉴：几乎与说话同步的 80ms 级 lookahead；partial/final 两回调接口干净；「原地改写 partial、final 才落行」。
- 不能照搬：需引入其模型与 onnxruntime；中文精度未核实；权重首次下载与插件「装好即用」有摩擦。
- 对 Lysmor 的启示：若做完全离线通话，它是浏览器内闭环候选；短期只借接口形状（每 ~100ms 推 partial，每句 final），分块 100–300ms。

#### A7 alphacep/vosk-api —— 最轻的真流式，42MB 中文模型
- 链接：https://github.com/alphacep/vosk-api ｜ 证据：**[源码·子代理]**（`test_microphone.py` L75-L81）+ 文档（`vosk-model-small-cn-0.22` = 42M）；许可证/热词 API **[未核实]**。
- 怎么处理延迟：`AcceptWaveform()` 返回 False 时 `PartialResult()` 直接给当前假设；帧级、无需一致性策略；小模型纯 CPU。
- 可借鉴：42MB + CPU + 真流式是离线兜底最低门槛；布尔返回把「是否成句」与「当前假设」一次给全。
- 不能照搬：Kaldi 时代模型，中文 CER 落后 zipformer/paraformer；只适合 fallback。
- 对 Lysmor 的启示：作为 MiMo 不可达时的离线降级通道（42MB 可随插件分发）；接口统一为 `{text, isFinal}`。

#### A8 modelscope/FunASR —— 中文流式 Paraformer：600ms 一块 + cache
- 链接：https://github.com/modelscope/FunASR ｜ 证据：**[文档·子代理]**（README L151、L232-L243、L200）+ GGUF CER 为 **[README 声称]**。
- 怎么处理延迟：必须用流式 checkpoint；`chunk_size=[0,10,5]`=600ms/块，跨块传 `cache`（只算新增），`is_final` 标记末块；`encoder_chunk_look_back=4`；`Paraformer-zh-streaming` 220M，配 FSMN-VAD/标点。
- 可借鉴：600ms/cache/look_back 是中文流式最成熟的参数组合；look_back 是把「延迟 vs 精度」做成旋钮的范例。
- 不能照搬：600ms 首字最坏值比 sherpa 160ms 粗；220M + torch，CPU 推理压力大，示例多 CUDA。
- 对 Lysmor 的启示：若本地化中文 ASR，这是起点参数集；更合理是混合：**本地出 partial，云端 MiMo 出 final**（即 RealtimeSTT 的两级）。

### 3.B 增量 TTS、首音与取消（目标：文本还没完就先出声、取消零浪费）

#### B1 OHF-Voice/piper1-gpl —— 首块 32 帧、后续按「剩余可播×0.5」自适应
- 链接：https://github.com/OHF-Voice/piper1-gpl（旧 `rhasspy/piper` 已归档）｜ 证据：**[源码·子代理]**（`docs/STREAMING.md` L3-L15、`libpiper/src/piper.cpp` L37-L48, L989-L1007）+ 文档。许可证 **GPL-3.0-or-later**（`docs/LICENSING.md`）。
- 怎么处理延迟：默认整句合成；流式路径把 VITS 拆 encoder/decoder（encoder 仍每句一次、decoder 分块）；首块固定 32 帧≈0.37s 音频，起播后按 `buffered = 已生成−已播`、`budget = 0.5*buffered` 自适应 24–256 帧；块间各 12 帧上下文使结果等价整句。
- 可借鉴：首块单独小、后续按消费速度反推；用「剩余可播时长」当节流阀；首块带对齐信息可立刻做口型/字幕。
- 不能照搬：GPL-3.0 不能抄代码进插件；它没解决「文本流式」——encoder 仍需整句；端侧 VITS 中文音色与 MiMo 不同档。
- 对 Lysmor 的启示：Lysmor `minFirst=12` 字≈2.5s 音频，是 piper 首块的 ~7 倍——但真正的浪费是 700ms grace + 400ms 轮询 + 工具静音；**首块降到 6–8 字、后续块放大到 20–48 字**，并把 12 字缩成「预合成不播放」的门槛。

#### B2 remsky/Kokoro-FastAPI —— 三级切分 + 断连即取消
- 链接：https://github.com/remsky/Kokoro-FastAPI ｜ 证据：**[源码·子代理]**（`text_processor.py` L80-L89/L197-L255、`tts_service.py` L323-L449、`openai_compatible.py` L260-L300/L384-L388、`config.py` L64-L66）；首 token 为 **[README 声称]**（GPU@400≈300ms、老 i7 CPU≈3.5s、M3 Pro≈<1s，并自认块越小语调瑕疵越多）。
- 怎么处理延迟：句→从句（`,;:，、；：` 含中文）→词三级切分；token 预算 175/250/450 双阈值打包；增量 mux；每个 chunk yield 前查 `is_disconnected` + `aclosing`；响应头 `X-Accel-Buffering: no`。
- 可借鉴：三级切分含中文全角标点；min/max 双阈值；断连检查前置；`X-Accel-Buffering: no`（Lysmor 已有，保留）。
- 不能照搬：175–250 token 的打包是为长文吞吐，照搬到首音会等到 10s+；Kokoro-82M 中文自然度未验证。
- 对 Lysmor 的启示：双阈值改 `firstMin=6 / firstMax=18`、后续 `chunkMin=20 / chunkMax=48`；**加从句降级**（20 字还没句号就按 `，、；：` 切，现在长句会一直等到句末）；SSE 每块写前查 `res.destroyed`/AbortSignal。

#### B3 FunAudioLLM/CosyVoice —— 首块小、块长几何增长、overlap 去重
- 链接：https://github.com/FunAudioLLM/CosyVoice ｜ 证据：**[源码·子代理]**（`cosyvoice/cli/model.py` L40-L46, L192-L212；`cosyvoice.py` L80-L103）+ 150ms 为 **[README 声称]**；权重许可 **[未核实]**。
- 怎么处理延迟：25Hz token；首块 `2×frame_rate`=50 token≈2s 音频、上限 100 token、相邻块 overlap 20 token；块长每块 ×2 几何增长；消费后只砍已用 hop、保留 overlap；文本仍是句级喂入（README 的 Bi-Streaming 与代码有差）。
- 可借鉴：首块小、之后几何放大；overlap 独立于 hop + 重叠区淡入淡出，小块不炸音；消费即裁剪（重连不重复出声）。
- 不能照搬：0.5B + flow + HiFi-GAN 需 GPU；云端 MiMo 只给 pcm16，拿不到 token 就没有 hop/overlap 可调。
- 对 Lysmor 的启示：把 hop 语义翻成字数（首块 8 → 16 → 32 封顶）；**优先砍 grace 而不是继续砍字数**；重连按「已播句子 id + 句内偏移」续。

#### B4 canopyai/Orpheus-TTS —— 真 token 级：28 token（≈0.34s）就起播
- 链接：https://github.com/canopyai/Orpheus-TTS ｜ 证据：**[源码·子代理]**（`decoder.py` L60-L67, L94-L110, L114-L141；`engine_class.py` L98-L132）；~200ms/~100ms 为 **[README 声称]**；中文覆盖 **[未核实]**。
- 怎么处理延迟：Llama-3B 吐 SNAC token，vLLM 逐 token 入队、解码独立线程；攒 28 token（4 帧≈0.34s）开播，之后每 7 token 一块（≈80ms）；README roadmap 自认实时包偶发跳帧。
- 可借鉴：「起播门限是最小上下文不是整句」；LLM 生成与音频解码并行；按帧对齐切片。
- 不能照搬：必须 GPU；中文未核实；固定 2048:4096 窗口+跳帧说明不是拿即用。
- 对 Lysmor 的启示：首块目标 0.3–0.4s 音频对应中文 2 字（会破音），中文合理首块 6–8 字/1.3–1.7s 并用重叠补偿；**别把「整轮是否工具调用」当首音前置**——先投机合成首块，tool-call 到达再丢弃，最坏白合一句。

#### B5 2noise/ChatTTS —— 用「丢前两批」换稳定的反例
- 链接：https://github.com/2noise/ChatTTS ｜ 证据：**[源码·子代理]**（`core.py` L197-L208, L460-L508）；许可证 **[README 声称/源码确认]**：代码 AGPLv3+、权重 CC BY-NC 4.0。
- 怎么处理延迟：`stream_batch=24` token/批、`stream_speed=12000` 采样/次、`pass_first_n_batches=2` 丢弃前两批（第 3 批才出声）——宁可延后换稳定。
- 可借鉴：反面教材；恒定采样切片让每块大小可预测；「承认开头不稳定」的诚实。
- 不能照搬：AGPL + 非商用权重不能碰；丢前两批首音必然更慢；base 模型稳定性一般。
- 对 Lysmor 的启示：用「重叠/上下文」换稳定，不要用「丢弃/等待」换稳定；SSE 帧大小取 0.25–0.5s 音频（24k×2B → 12–24KB）。

#### B6 rany2/edge-tts —— 逐帧 yield、只对零产出块重试
- 链接：https://github.com/rany2/edge-tts ｜ 证据：**[源码·子代理]**（`communicate.py` L122-L126, L261-L354, L386-L413；`LICENSE`）——除 `srt.py` MIT 外 **LGPLv3**。
- 怎么处理延迟：文本按 4096 **字节**切块（无语义）、每块一次 WebSocket、收到二进制帧即 yield、`turn.end` 才结束；重试只补「零产出」的块（`if yielded: raise`）。
- 可借鉴：「已产出不重试」的幂等规则；逐帧 flush 不等整轮；单请求字节上限。
- 不能照搬：LGPL 不能抄代码；依赖微软在线服务；按字节切中文一块≈1365 字，首音救不了。
- 对 Lysmor 的启示：给每个 chunk 一个 `(turnId, sentenceId, offsetBytes)`，重连只补未播；取消靠停迭代/AbortController（插件侧 `req.on('close')` 已做）。

### 3.C 语音 agent 端到端编排（流水线并行、投机、打断与状态）

#### C1 livekit/agents —— 抢占式生成 + pause 打断 + 只把已播写进历史
- 链接：https://github.com/livekit/agents ｜ 证据：**[源码·子代理]**（`agent_activity.py` L3143-L3273/L4859-L4909、`generation.py` L743-L826、`turn.py` L155-L167/L196-L249、`audio_recognition.py` L1404-L1468）；`filler_scheduler` 接线 **[未核实]**。
- 怎么处理延迟：STT 出 final/preflight transcript 就 **preemptive generation**（LLM 先跑不排播；最终 transcript/ctx/tools 等价才采纳，不等价取消；`max_speech_duration`/重试上限）；打断是 `audio_output.pause()` + `_paused_speech`，`false_interruption_timeout=2.0s` 内恢复；历史只写 `forwarded_text`（已播前缀）+ interrupted 标记；打点 `llm_node_ttfs / tts_node_ttfb / playback_latency / e2e_latency`；端点默认固定 0.5–3.0s，dynamic 用 EMA 学停顿；工具执行中状态是 `thinking` 而非 listening。
- 可借鉴：「猜-校验-丢弃」；pause+2s 恢复；历史按已播截断；四个首帧指标定义；`thinking` 状态。
- 不能照搬：依赖 LiveKit WebRTC room/worker 与服务端 turn detector 模型；asyncio 结构与 DSH 插件形态不同。
- 对 Lysmor 的启示：① pre-step 召回可改 preflight：partial 到达即带指纹发起 recall，final 等价才用；② 打断按 `playedMs` 换算已播字数写回历史；③ 端点改三件套（见 §5）；④ 打点字段直接照抄。

#### C2 huggingface/speech-to-speech —— 软断点 + 800ms 重开窗口 + generation 取消 + 延迟账本
- 链接：https://github.com/huggingface/speech-to-speech ｜ 证据：**[文档·子代理]**（仓库内设计文档 `.../openai_realtime/README.md` L259-L314/L414-L444/L535-L581/L611-L623/L865-L895；`docs/response-latency.md` L6-L9）；源码未逐行读。
- 怎么处理延迟：VAD/STT/LLM/TTS 四线程队列流水线；Silero 结束分段即先跑 STT/LLM，完整轮用 `--speculative_reopen_ms` 默认 800ms 延迟提交、窗口内再说话则作**新 revision** 重开；提交前扣住协议事件；取消用 generation 计数器逐 token 查 stale；被取消回复只保留已播转写（客户端可用 `item.truncate` 覆盖）；假打断挂起不取消、2s 内续播；延迟账本字段 `stt/llm/llm_first_tts/tts_ttfa/e2e/vad_settle/vad_decision/hold/llm_rounds`（示例 e2e=2.01s）。
- 可借鉴：软断点+重开；提交前扣住；generation 计数取消；`hold` 单独计时能直接指出 Lysmor 700ms grace 花在哪；假打断挂起。
- 不能照搬：服务端替客户端估播放进度（Lysmor 是浏览器自己播，必须浏览器上报）；Smart Turn 需额外模型；默认栈非中文。
- 对 Lysmor 的启示：`silenceMs=700` 拆三件：`softEnd=400`（先断句先发 ASR）/`reopen=800`（窗口内再出声作新 revision 丢弃旧结果）/`hold≤250`（首音）；打点字段照抄 8 个。

#### C3 KoljaB/RealtimeVoiceChat —— 首句 quick_answer 交棒，overhang 不丢
- 链接：https://github.com/KoljaB/RealtimeVoiceChat ｜ 证据：**[源码·子代理]**（`code/speech_pipeline_manager.py` L330-L404/L442-L533/L534-L700/L773-L832；`code/server.py` L280-L287/L376-L511；`code/turndetect.py` L1-L25）；README 明确不再积极维护。
- 怎么处理延迟：LLM 找第一个自然句边界即出 `quick_answer`，越过边界的 `overhang` 留给 final worker；final TTS 用生成器继续吃同一 `llm_generator`；新 partial 与原文本相似度 ≥0.95 才不打断（否则 generation 计数+Event 握手 abort）；队列满丢最旧并告警；句尾分类器插值停顿阈值。
- 可借鉴：句边界一到就交棒；overhang 概念；相似度阈值防误取消；丢最旧背压。
- 不能照搬：线程+Event 强同步模型；依赖重（README 建议 CUDA）；句尾分类器英文；已停更。
- 对 Lysmor 的启示：splitter 显式返回 `{sentence, overhang}`；**TTS 请求改为并发**（首句发出后下一句可并发）；取消加「相似度 ≥0.95 不打断」规则。

#### C4 bolna-ai/bolna —— 工具前必说一句：提示词 + 预录 wav
- 链接：https://github.com/bolna-ai/bolna ｜ 证据：**[源码·子代理]**（`task_manager.py` L1029-L1030/L1131-L1146/L2890-L2960/L5366/L9214-L9217；filler 目录赋值 **[未核实]**）。
- 怎么处理延迟：`use_fillers` 把 FILLER_PROMPT 拼进 system prompt；`message_category=='filler'` 直接读本地 `{text}.wav` 不走 TTS；函数调用前 `compute_function_pre_call_message`；打断按词数阈值默认 3 + 意外打断短语表；每轮延迟行（`llm_start_ms`、`llm_first_buffer_generation_latency` 等）。
- 可借鉴：filler 两层（提示词契约 + 预录音频零 TTS 延迟）；词数打断阈值；延迟字段设计。
- 不能照搬：电话链路；filler 依赖模型配合；托管控制台闭源。
- 对 Lysmor 的启示：`tool-call-delta` 一到立刻播预录 filler（「我看一下」，本地 wav/pcm，零合成延迟）；`markWorkTurn` 语义改「正文不读、filler 照读」；打断加「首包 ASR ≥2 字才算真打断」。

#### C5 openai/openai-realtime-agents —— 把等待写进提示词契约
- 链接：https://github.com/openai/openai-realtime-agents ｜ 证据：**[源码·子代理]**（`src/app/agentConfigs/chatSupervisor/index.ts` L64-L92）+ README 自报 2s（单例截图，**[README 声称]**）。
- 怎么处理延迟：Chat-Supervisor 双模型；提示词硬约束「调用 getNextResponseFromSupervisor 前必须 ALWAYS 先对用户说一句」+ Sample Filler Phrases；supervisor 返回可直接朗读的句子。
- 可借鉴：不消灭等待而保证等待里已有人话；兜底固定句；返回可直接朗读句减少改写。
- 不能照搬：依赖 Realtime API 服务端 VAD/打断；双模型在单机等于多一次大模型调用。
- 对 Lysmor 的启示：在插件注入的系统段加一条硬规则「调用任何工具前，先输出一句 ≤15 字口头语」，配合 C4 的预录 wav 兜底；与 `markWorkTurn` 二选一（建议选 filler）。

#### C6 google-gemini/live-api-web-console —— 浏览器停播三步 + scheduledTime 作已播边界
- 链接：https://github.com/google-gemini/live-api-web-console ｜ 证据：**[源码·子代理]**（`src/lib/audio-streamer.ts` L183-L245）；其余源码未读。
- 怎么处理延迟：`startTime=max(scheduledTime,currentTime)` 预调度；队列空时 100ms 轮询补料；`stop()` = 清 queue + `gain.linearRampToValueAtTime(0, currentTime+0.1)` + 200ms 后重建 gain；`resume` 重置 `scheduledTime=currentTime+initialBufferTime`。
- 可借鉴：停播必须「清队列+短淡出+重建节点」；`scheduledTime` 是可靠已排游标；首帧缓冲 `initialBufferTime`。
- 不能照搬：服务端 VAD/打断；无 ASR/TTS 队列、无中文、无 DSH 宿主 LLM。
- 对 Lysmor 的启示：Lysmor `stop()` 已对每个源 `stop(0)`（不会继续出声），**缺的是 20–80ms 淡出**（防爆音）；`playedMs()` 已用 `ctx.currentTime` 等效于 `scheduledTime` 时钟，不需要重造，只需把字/句边界记下来。

### 3.D 流式 LLM 输出、工具调用期反馈、长任务异步化、音视频并行

#### D1 vercel/ai（AI SDK）—— 一条 SSE 贯穿全部工具轮次
- 链接：https://github.com/vercel/ai ｜ 证据：**[源码/文档·子代理]**（`ui-message-chunks.ts` L51-L242；`content/docs/.../50-stream-protocol.mdx` L117/L341-L367；`20-streaming-data.mdx` L64-L113；`tools-and-tool-calling.mdx` L246/L399-L401）；子包许可 **[未核实]**（根仓库 API 报 NOASSERTION）。
- 怎么处理延迟：一次响应一条 SSE 贯穿多 step；`text-*`、`tool-input-start/delta/available/error`、`tool-output-*`、`reasoning-*`、`data-*` transient、`start-step/finish-step`、`abort`；工具参数还在生成就能显示 `tool-input-delta`；`data-*` transient 不进历史，同 id 覆盖。
- 可借鉴：把工具轮建模为**同一条流内的 step** 而不是「打断语音等最终答复」；工具入参流式外发；transient 进度事件给语音层。
- 不能照搬：TS/React 前端运行时；协议是内部 UI 消息流非标准。
- 对 Lysmor 的启示：`index.js:635` 的「整轮静音」改 step 状态机：见 `tool-call-delta` 第一帧发 `tool-progress:start`（并播 filler），工具结束开下一 step；新增 `/voice/events` 只承载 transient progress。

#### D2 langchain-ai/langgraph —— tasks/custom 流模式与持久化
- 链接：https://github.com/langchain-ai/langgraph ｜ 证据：**[源码/文档·子代理]**（`langgraph/types.py` L133-L146/L969；docs streaming 页）；MIT。
- 怎么处理延迟：`StreamMode` 八模；`messages` 逐 token；`custom` 由节点内 `get_stream_writer()` 发进度；`tasks` 给任务开始/结束/错误事件；每 step checkpoint；`interrupt` 暂停、`Command.resume` 恢复需 checkpointer。
- 可借鉴：进度事件与节点状态分离（tasks vs custom）；「等待外部输入」显式化。
- 不能照搬：图编排框架接管整个 agent 生命周期；DSH 轮次归宿主，插件不能接管执行；interrupt 依赖其 checkpoint 模型。
- 对 Lysmor 的启示：插件自建极小任务表 `Map<turnId,{step,toolCallId,status}>`，发 `tool.started/finished`；结果首句可在 step 结束即入队，不必等 turn-stopping。

#### D3 openai/openai-agents-python —— 模型 token 与运行项两类事件
- 链接：https://github.com/openai/openai-agents-python ｜ 证据：**[源码/文档·子代理]**（`src/agents/stream_events.py`；官方 streaming 文档）；MIT。
- 怎么处理延迟：`raw_response_event`（原始 LLM 流）vs `run_item_stream_event`（`tool_called`/`tool_output`/`handoff_*`/`message_output_created`）vs `agent_updated`；文档明确「最后可见 token 之后仍有后处理，`is_complete` 才是终态」；由应用选择哪些消息算最终答复。
- 可借鉴：两类事件分离；终态与「最后一条可见文本」解耦；显式选择「哪条算最终答复」。
- 不能照搬：Python 框架掌管 run 生命周期；事件对象不能进浏览器。
- 对 Lysmor 的启示：splitter 前加「run-item 归类」：tool-call→tool_called（filler）、tool output→tool_output、text-delta→message（TTS）；TTS 入队与 turn-stopping 解耦：首音可早发，终态以 turn-stopping 为准。

#### D4 Model Context Protocol 规范 —— 协议级进度/取消/任务
- 链接：https://github.com/modelcontextprotocol/modelcontextprotocol ｜ 证据：**[规范·子代理]**（`docs/specification/2025-11-25/basic/utilities/progress.mdx`、`cancellation.mdx`、`tasks.mdx` L9/L14/L123-L126/L173）；tasks 为 experimental；仓库许可见 **[未核实]**。
- 怎么处理延迟：`progressToken` + `notifications/progress`（`progress` 严格递增、可带 `message` 人类可读、完成后必停、接收方 SHOULD 限流）；`notifications/cancelled{requestId,reason}` 且 UI SHOULD 显示已请求取消；tasks 两阶段响应（立即返回 taskId/status/statusMessage/ttl，结果经 `tasks/result` 后取）、`tasks/cancel`。
- 可借鉴：进度通知带人类可读 message 可直接变口播；限流防刷屏；立即 ack + 事后取结果 + 可取消。
- 不能照搬：JSON-RPC 协议两端都要支持；tasks 仍 experimental；不规定 UI/语音行为。
- 对 Lysmor 的启示：`/voice/events` 的字段照抄（taskId/tool/status/statusMessage/progress/ttl）；`statusMessage` 作 filler 文本、同 token ≥1.5–2s 限流；取消时 SSE 关闭后不再排队残余句子。

#### D5 aiortc/aiortc —— 音视频并行的背压分层
- 链接：https://github.com/aiortc/aiortc ｜ 证据：**[源码·子代理]**（`rtcrtpreceiver.py` L77-L114/L267；`jitterbuffer.py` L11/L202；`rtcrtpsender.py` L420-L592）；BSD-3。
- 怎么处理延迟：解码在独立线程（`queue.Queue` → `asyncio.Queue`，`asyncio.Queue()` 无界）；有界丢弃发生在抖动缓冲 `MAX_VIDEO_WAIT=VIDEO_CLOCK_RATE`（1s）；发送由 `await track.recv()` 驱动形成背压；CPU 重编码走 `run_in_executor`。
- 可借鉴：解码线程 + 有界抖动丢弃 + await 背压；CPU 密集不进事件循环；「谁丢、丢哪层、按什么时间戳丢」要约定。
- 不能照搬：Python WebRTC 栈；接收队列无界是反例，要改有界+丢弃。
- 对 Lysmor 的启示：视频帧采集与 VLM 推理放独立 worker，结果经有界队列（maxsize=2，满丢最旧，带 deadline 如 3s 过期）；禁止在 `/voice/asr`、`/voice/queue` 线程同步等 VLM；旧 `code/video` 的 90s 超时要加 deadline 与「新帧覆盖待处理槽」。

#### D6 crewAIInc/crewAI —— 类型化事件总线 + 后台任务回调
- 链接：https://github.com/crewAIInc/crewAI ｜ 证据：**[文档·子代理]**（event-listener 文档、tasks 文档）；MIT。
- 怎么处理延迟：全局 `BaseEventListener` 订阅 `ToolUsageStarted/Finished/Error`（带 duration）、`TaskStarted/Completed/Failed` 等；`Task(async_execution=True, callback=...)` 声明式后台执行 + 完成回调。
- 可借鉴：进度来自事件总线而非散落调用点；事件自带 duration；「发起」与「取结果」解耦。
- 不能照搬：角色/任务编排框架与 DSH 会话/钩子不兼容；事件是进程内回调，非低延迟设计。
- 对 Lysmor 的启示：插件做最小事件总线（`events.js`）：`tool.usage.started/finished`、`turn.started/finished` 由 `agent/*` 钩子发射；`/voice/queue` 与 `/voice/events` 只订阅；耗时工具「先 ack + 后台跑 + 回调再注入」。

#### 附加：浏览器端音频采集与播放并行（规范级）
- `MediaRecorder.start(timeslice)`：即使给 timeslice，每块仍是容器片段，整段 `decodeAudioData` 仍要等 `stop()` 后的完整 webm/opus（MDN MediaRecorder）。Lysmor 的 700ms 静音 + 收尾 + 解码重采样串在同一关键路径，与流式 ASR 不兼容。
- `AudioWorkletNode` 的 `AudioWorkletProcessor` 在 **Web Audio 渲染线程** 跑（与主线程分离），可块级算 RMS 并边录边推 100–200ms PCM 小包（MDN AudioWorkletNode）；`http://127.0.0.1` 属本地安全上下文可用。`MediaStreamTrackProcessor` 仅 Chrome/Edge 系，不能作跨浏览器唯一方案（**[未核实·本机]**）。
- Web Audio 调度在独立音频线程执行，`setTimeout` 会被主线程阻塞推迟；`AudioBufferSourceNode.start(when)` 可指定绝对音频时间点（web.dev《A Tale of Two Clocks》、MDN）。Lysmor 的 `push()` 已用音频时钟 `nextAt` 连续排程，方向正确；缺的是「句间并发预取」与「淡出」。

## 4. 共性结论（每条带反证条件）

- **C1 延迟是串行叠加，「固定等待」与「无反馈静默」占大头。** 本仓读码：①700ms 静音 + ⑧400ms 轮询 + ⑦700ms grace + ④200–600ms 入框 + ⑤≤800ms pre-step ≈ 2.2–3.0s 与模型无关。反证条件：若 §5 P0-1 打点显示上游 ASR/LLM/TTS 首包合计占 >70%，则优先级应改为换模型/换 ASR 供应商。
- **C2 工程界把「出字/出句」与「断句/提交」解耦。** 8 个 ASR 项目没有一个用「VAD 静音 → 整段识别」作为低延迟方案（A1–A8）。反证条件：若 MiMo 推出服务端流式 partial 且首字 <200ms，外部实现的伪流式提交法就不必自建。
- **C3 首块小 + 后续放大是三家独立共识**（piper 32→256 帧、CosyVoice 50→100 token、Orpheus 28 token 起播）。Lysmor 缺的是「后续放大」与「去 grace」，不是把首块继续砍到 2 字（中文 2 字必破音）。反证条件：若首块 6–8 字实测音质显著变差，则首块保持 10–12 字，只砍 grace 与轮询。
- **C4 「先算后认账」比「先等再算」省。** LiveKit preemptive generation、speech-to-speech 800ms reopen、Orpheus 起播、Kokoro/WhisperLiveKit 的提前合成，都是先产出可丢弃的结果。代价是丢弃成本要可控（无副作用）。反证条件：若 LLM/TTS 调用昂贵或有副作用（工具调用），投机只能限定在无工具的纯文本首句；Lysmor 的工具轮建议用 filler 而不是投机正文。
- **C5 工具轮不应静音；filler 要两层（提示词契约 + 预录音频）。** bolna、openai-realtime-agents 的提示词硬约束 + 预录 wav 是最便宜的做法；Lysmor 现在 `markWorkTurn` 全静音是策略选择不是技术限制。反证条件：若产品设定「她干活时绝不插话」，则需改为纯视觉状态反馈（UI 进度条/字符），仍优于无反馈。
- **C6 取消的正确单位是 generation/请求作用域 + 已播边界。** LiveKit `forwarded_text`、speech-to-speech generation 计数、RealtimeVoiceChat 相似度 abort。Lysmor 已有 `playedMs` 与 `agent.cancel`，缺的是「按已播字数截断历史」。反证条件：若无 `agent.cancel` 或 agent 侧不回传 cancel 结果（当前 `cancelled` 字段可为 false），需以 L1/L2（停播+清队）为主。
- **C7 轮询相位是隐性延迟。** 400ms 队列轮询 + 200ms 输入框轮询 + 400ms 防重复写 = 最多 ~1s 纯相位延迟。事件推送（SSE/长轮询）可消掉；最小改动可降间隔。反证条件：若宿主 webServer 对 SSE 分块缓冲或代理不可控，保留轮询并只降间隔。
- **C8 「流式」由首音实测定义，不由 API 形状定义。** Kokoro 段级 yield、ChatTTS 丢前两批、edge-tts 字节切块。Lysmor 全仓无 `first_audio_ms`（本仓读码）。反证条件：若实测证明首音确在整句合成前到达，可宣称流式。
- **C9 音视频并行 = 音频主车道 + 视频独立 worker + 事件插入。** aiortc 的分层、LiveKit AvatarRunner「音频驱动视频」。Lysmor 现状视频帧不进链路（本仓读码），所以现在没有帧处理的延迟；未来加视觉时按此分层。反证条件：若未来在通话里做连续 VLM，需单独测 CPU 抢占（Ollama 8B 在 CPU 上可能拖慢整机）。
- **C10 打点是前提。** 没有分段打点就无法归因也无法验收；字段可直接照抄 speech-to-speech 的 8 个与 LiveKit 的 4 个首帧定义。反证条件：无——这条没有反例，只有「先测再改」的成本。

## 5. 按优先级落地的改动建议（每条：问题/依据/改法/落点/代价/验收）

### P0（不换模型、最大体感收益）

#### P0-1 全链路分段打点（先建尺子）
- 问题：`first_audio_ms` 等全仓零打点，所有估算无法验证。
- 依据：§1；C10；speech-to-speech 延迟账本。
- 改法：新增一个轻量计时对象，字段：`vad_commit_ms / decode_ms / asr_upload_ms / asr_first_byte_ms / asr_done_ms / delivery_submit_ms / prestep_wait_ms / llm_first_delta_ms / first_sentence_ready_ms / grace_wait_ms / queue_dispatch_ms / tts_first_chunk_ms / first_played_ms / e2e_ms`。落点：`client.js`（VAD 停录时间戳、blob 开始、fetch 开始、deliver 提交时刻、首 PCM 到达、首块 `src.start` 时刻）；`index.js`（`/voice/asr` 计时、pre-step 预算用时、`queueSpeak` 与 grace 用时、`/voice/stream` 首 chunk 时刻）。存内存环形 20 条 + 新增本机只读路由 `/__lysmor-companion/voice/timings`（**只存时间戳与长度，不存文本**）。
- 代价：约 1 个新模块 + 两端埋点；无行为变化。
- 验收：20 条样本（短句/长句/工具轮各约 7 条）产出 p50/p90 各段，回填本文 §1.3；`e2e_ms - sum(各段)` ≤50ms。

#### P0-2 工具轮不再静音：filler + 结果重开

> **2026-12-17 补充（与插话调研对齐）**：本条第 1 步（调工具前必须先说一句）与第 3 步（短中间说明 ≤15 字可念）与 `docs/research/2026-12-17-interjection.md` 的可见性契约冲突——该文要求 commentary **不进 TTS**（用户明确「只读对用户的回复」）。**实施以该文 P0-3 为准：只保留本条第 2 步（预录 filler）**；本条第 1/3 步不采纳。
- 问题：`markWorkTurn`（`index.js:635`）遇任何 tool-call-delta 就整轮不朗读；工具执行期间完全无声。
- 依据：§1.4、§3.C4/§3.C5/§3.D1/§3.D4。
- 改法（三步，可分批上）：
  1. **提示词契约**（最小、零代码风险）：在插件 `section.js` 稳定前缀末或工具说明里加一句硬规则：「调用任何工具前，先输出一句不超过 15 字的口头语（如『我看一下』）；不要用括号或动作描写。」（对齐 openai-realtime-agents L64-L67）。
  2. **预录 filler 兜底**：插件在通话开始时用现有 `streamSynthesize` 预合成 3–5 条短句（「嗯」「我看一下」「稍等」）缓存 PCM（按 `v.tts.streamVoice`/style 作缓存键，容量 64 的 `cache` 已有），或仓库内放 3 条 pcm16 24k 小文件；`tool-call-delta` 第一帧且本轮尚未开口时，立刻 `queueSpeak` 一条 filler（item 加 `kind:'filler', turn, toolCallId`）。
  3. **改 `markWorkTurn` 语义**：从「整轮不念」改为「正文不念、filler 照读、短中间说明（≤15 字）可念」；工具结束后 `turn-stopping` 的结果照旧整段入队。已开口的正文句子若遇 tool-call 仍立即 `cutSpeech`，但紧接着补 filler。
- 落点：`index.js:635-650`（`markWorkTurn` / `streamChunkIsTool`）、`index.js:515-535`（`queueSpeak` 支持 `kind`）、`client.js` `SPEECH.enqueue`（filler 用同一 SSE 或直接播放预取 PCM，需加 `seq` 防乱序）、`section.js` 提示词。
- 代价：小；注意 filler 与正式答复叠音（filler 在下一段正文入队时先 `cancel` 未播 filler）。
- 验收：工具轮从「tool-call 到首声」≤300ms（打点 `tool_feedback_ms`）；采样 20 轮工具轮无叠音、无「刚说一半就被吞」；`/voice/queue` 顺序 `filler < message`。

#### P0-3 砍掉人为等待：grace、首块与轮询
- 问题：`SPEECH_GRACE_MS=700` 阻塞首句（`index.js:607`）；`minFirst=12`（`voice.js:323`）；队列 400ms 轮询（`client.js:2859`）；入框 200ms 轮询 + 400ms 防重复写（`client.js:2347-2405`）。
- 依据：§1.2；§3.B1/B2/B4；§3.C2/C3；C1/C3/C7。
- 改法：
  1. `SPEECH_GRACE_MS` 默认 700→**150–200ms**（或仅当「本轮前 3 轮有工具调用 / 用户在派任务」时用 500ms）；有了 P0-2 的 filler 与 cut 语义，误播中间说明的代价已被压低。
  2. splitter：`minFirst` 12→**6–8**；`minRest` 16、`maxRest` 100 → 后续 **20–48**（几何放大：6/8 → 16 → 32 封顶）；当首句 20 字仍无句末标点且已到 `maxFirst`，按 `，、；：` 切一刀（现无从句降级，长句会等到句末）；显式返回 overhang。
  3. 队列：把 400ms `setInterval` 轮询改成长轮询/SSE（新路由 `/voice/queue/stream`，`queueSpeak` 时立即 flush；保留 400ms 轮询兜底）。最小改法：轮询间隔 400→120ms 并让 `queueSpeak` 后 client 的当前 poll 立即触发（页面可见性隐藏时退回 400ms）。
  4. 入框：`stepDelivery` 200→50ms；去掉 400ms `d.wrote` 守卫，改用 `insertText` 返回值 + 草稿哈希判定；若宿主 `inputActions` 有直接 `submit(text)` 能力则直通（需查宿主 API，§7）。
- 落点：`index.js:607`、`voice.js:323-336`/`404-440`、`client.js:2859`、`client.js:2347-2405`。
- 代价：低。验收：`first_sentence_ready_ms → queue_dispatch_ms` p50 ≤50ms（原 ~600ms）；`vad_commit_ms` 不变；打点显示聊聊轮首音下降 ≥0.8s。

#### P0-4 TTS 并发与已播边界
- 问题：客户端 `chainRef` 串行（`client.js:2843-2856`）：第 2 句要等第 1 句流读完才发起；打断只清 WebAudio 队列，未把「已播字数」写回上下文；`stop()` 硬停无淡出。
- 依据：§3.C3/C6/B3；C6。
- 改法：① 句子级并发：`SPEECH.enqueue` 支持按 `seq` 并发请求 `/voice/stream`，播放仍由 `nextAt` 顺序排程，乱序到达按 `seq` 放入待播表；最多 2–3 条并发。② `stop()` 前 20–60ms `gain` 线性淡出再 `source.stop`（防爆音）。③ 打断时把 `playedMs` 按 TTS 返回的文本/时长比对换算为「已播句 + 句内比例」，写进 `interruptNote`（D9 已要求「未播字符数」，此处补「已播边界」）。④ 长回复改为按句入队而不是整段一次（修 `maxChars=400` 截断：turn-stopping 路径先送 splitter 再逐句入队，或把上限提到如 2000 并分块）。
- 落点：`client.js` SPEECH（1700-1850）、`index.js:727`、`voice.js:326`、`index.js:609`。
- 验收：10 句长回复「句间空隙」p50 ≤100ms；打断后 80ms 内静音；`interrupt` 响应含未播字符数与已播边界；不再在 400 字处截断。

#### P0-5 录制路径去阻塞（MediaRecorder → AudioWorklet 采集）
- 问题：整段 MediaRecorder 只能 `stop()` 后拿到可解码完整文件 → 断句、编码、重采样、上传全串行；无法做流式/两级 ASR。
- 依据：§3 附加；A5/A6。
- 改法：`getUserMedia → MediaStreamAudioSourceNode → AudioWorkletNode`，在渲染线程按块算 RMS 并推 16k PCM 小包（100–200ms）到主线程；VAD 仍在主线程做决策（或 worklet 内初判、主线程确认），断句后不再需要 decodeAudioData+OfflineAudioContext，直接拼 PCM 发 `/voice/asr`；保留 MediaRecorder 路径作旧浏览器 fallback。首步可先做「PCM 直传」并保留现有 VAD/gRPC 逻辑，不改协议（后端 `transcribe` 接受 wav/pcm 二进制；当前 `buildAsrRequest` 以 data URL 传 wav；支持 raw PCM 需加 WAV 头或改 mime）。
- 落点：`client.js` 采集函数（2240-2520）、`voice.js` `buildAsrRequest`、`index.js:2305`。
- 代价：中（浏览器音频改动，需真机验证）。验收：3s 语音的 `decode_ms` 从 ~50ms 级别降为 0；`/voice/asr` 可接收 PCM 分块；旧浏览器回退正常。

### P1（结构性收益，需小改协议）

#### P1-1 断句三件套：softEnd / reopen / hold
- 问题：单个 `silenceMs=700` 同时承担「断句」与「防误切」。
- 依据：§3.C2、§3.A5/A3；03-realtime 的端点两层结论。
- 改法：VAD 静音到 **400ms** 即先停录并发一次 ASR（preview）；若 400–1200ms 窗口内再次有声，则本次 preview 作废（`previewRequestId`），继续录同一段直到下一次 400ms 静音再发 final（把重开窗口做成 800ms 内的 revision 语义）；`minSpeechMs=350` 保留；`maxSegmentMs=15000` 保留。
- 落点：`client.js:2445-2515`（startVad）、`index.js:2305`、`voice.js:607`。
- 代价：中（每句可能多 1 次 ASR 请求；需限流与幂等）。验收：误切率对比；`first_partial_ms` p50 比 700ms 方案少 ≥250ms；ASR 请求数增幅 ≤1.5×。

#### P1-2 两级 ASR 协议：`/voice/asr` 返回 `{text, isFinal, requestId}`
- 问题：`/voice/asr` 只有「整段→完整文本」一种形态；无法提前把字送入 LLM/输入框。
- 依据：§3.A5/A3/A7；§3.C2。
- 改法：`transcribe` 增加 `transcribePreview()`（只取最近 2–3s + 上文提示，返回 `isFinal:false` + `requestId`）；final 用整段；浏览器对 `isFinal:false` 只更新输入框草稿（预览态，可被覆盖），`isFinal:true` 才 submit；`requestId` 单调，后到旧请求结果丢弃。协议形状对齐 RealtimeSTT 的 `previewRequestId`。
- 落点：`voice.js`（transcribe 新函数）、`index.js:2305`、`client.js:2409-2420`、`client.js:2347`。
- 代价：中。验收：preview 首字 p50 与 final 耗时；预览文本被覆盖时输入框无残留；最终提交文本与 unbuffered 整段一致。

#### P1-3 pre-step 召回抢占（避免每步等 800ms）
- 问题：`agent/pre-step` 每步 await fragment+recall，预算 800/1500ms。
- 依据：§1.2 ⑤；§3.C1 preemptive generation。
- 改法：在 VAD 检测到用户开始说话时（或首次收到 ASR partial）就带「当前部分文本哈希」发起 fragment/recall 预取并缓存；`pre-step` 只校验哈希：命中直接用，不命中（用户改了话）才现场取且预算降到 300ms；同时确认 pre-step 是否在工具循环每步都触发——若是，只在第一步做召回，后续 step 复用（`volatileState` 已有去重，可加 `step` 判断避免每步 await）。
- 落点：`client.js` startVad（说话开始事件发到插件？或 ASR preview 到达时）、`index.js:410-498`。
- 验收：`prestep_wait_ms` p50 从 ~数百 ms 降到 ≤50ms（预热后）；不命中时降级可读。

#### P1-4 事件推送取代轮询 + 进度事件
- 问题：`/voice/queue` 400ms 轮询；无可听见/看见的「工具执行中」进度。
- 依据：§3.D1/D4/D6；C7。
- 改法：新增 `/voice/events`（SSE，带 `Last-Event-ID`）推送 `tool-start / tool-progress / tool-end / turn-start / turn-end`（只传事件元数据与 ≤60 字 statusMessage，不传正文）；客户端按事件更新 `callPhase` 与可选的 TTS filler；`/voice/queue` 改为「事件+REST 兜底」。
- 落点：`index.js` 新路由 + 现有 `speakStreamFrame` 发射、`client.js` `HerSpeakWatcher`/`HerVideoCall`。
- 验收：队列分发延迟 p50 ≤30ms；进度事件在工具开始 ≤100ms 到达；断线重连不重复播。

#### P1-5 已播边界写回与历史一致性
- 问题：打断停播但 chat 历史仍是整段；下一轮她会引用用户没听到的内容。
- 依据：§3.C1 `forwarded_text`、§3.C2 已播转写、D9（未播字符数）。
- 改法：对每个已入队句子记录「文本 + 起始播放时钟」；`stop()`/`reportInterrupt` 时用 `playedMs` 算出「已播到第几句第几字」，写入 `interruptNote`（现 `index.js:334-341` 扩字段）并在下一轮 volatile 里显式说「上一句只念到『…』」；不删会话消息（保持既有契约），只改注入。
- 落点：`client.js` SPEECH 状态（1709-1850）、`client.js` reportInterrupt（1876-1885）、`index.js` `interrupt` 路由（2362-2385）、`index.js` interruptNote。
- 验收：打断后下一轮 volatile 出现已播边界文本；`/interrupt` 响应新增字段；3 组对话不出现「引用未播内容」。

### P2（条件项/离线兜底/视觉）

#### P2-1 音频与视频的隔离设计（未来加视觉时）
- 现状：视频通话不处理帧（§1.5），无需改。
- 改法（若未来做摄像头理解）：独立 worker（Python 鱼脑线程/进程或浏览器 worker）读帧 → 有界队列 `maxsize=2`、满丢最旧、每帧带 deadline（如 3s）→ 结果以 `vision.result` 事件插入音频车道（可作为下一轮上下文或一条 filler）。旧 `code/video` 的 `describe_frame`（90s 超时、camera loop 15s）需加任务 deadline 与「新帧覆盖待处理槽」；通话期间暂停摄像头解释循环（避免 Ollama CPU 抢占）。
- 落点：`code/video/server.py`（若启用）、`client.js` HerVideoCall（未来）。验收：通话中 VLM 任务不增加 `first_audio_ms`；帧队列长度有界。

#### P2-2 本地流式 ASR 兜底
- 可选：sherpa-onnx（160ms chunk、wasm 可用中文）、vosk small-cn（42MB）、FunASR（600ms+中文生态）。先做离线评测（20 条她的中文语音 CER + RTF）再决定；只作 MiMo 不可达/离线的 fallback，并保持 `{text, isFinal}` 同一协议。

#### P2-3 不做清单（本轮明确不采纳）
- 换主 TTS 到 Kokoro/本地 piper（中文音质未验证、GPL 风险）；换主 ASR 到本地（CER 未测、模型分发）；引入 WebRTC/全双工（瓶颈不在传输，03-realtime 已结论）；引入 LiveKit/pipecat 等整套框架（依赖面过大）；用 LLM 做文本 turn 判定（TEN 5s 超时不可接受）；照搬 ChatTTS/edge-tts（AGPL/NC、LGPL 与在线依赖）。

## 6. 失败模式与反例（可能在哪挂）

1. **投机朗读在工具轮误播**：把 grace 降到 150ms 后，如果模型很快给出工具调用，用户可能听到半句工作说明再被切断 → 需要「cut 前先淡出 + 立即说一句『我看一下』」衔接；概率取决于工具调用频率（需打点统计）。
2. **filler 与正文叠音/复读**：filler 未取消就来了正式答复；或长任务连续 filler 变成噪音 → 用 `toolCallId` 取消未播 filler、同 token 限流 ≥1.5–2s、最多 2 声。
3. **VAD 抖动误切**：700→400ms 静音让句内换气被切断 → 必须有 reopen 窗口与 previewRequestId，否则比现在更糟；中文思考停顿多，先测误切率再降。
4. **宿主 SSE 缓冲/代理**：事件推送若被宿主 webServer 或代理缓冲，首事件反而迟到 → 保留 120/400ms 轮询兜底，并实测事件到达时延。
5. **pre-step 抢占注入错记忆**：预取的 recall 与最终文本不一致 → 必须按指纹校验，不一致就不用；不能用模糊匹配。
6. **并发 TTS 乱序/重复**：`seq` 必须单调且客户端去重（现有 `seen` 只按 `_id`）；中断代际 `gen` 要覆盖并发请求（已有 `stcs` 数组可 abort 全部）。
7. **声音爆音/打断残留**：硬 `stop(0)` 无淡出 + 已调度源未清 → 加 20–60ms 淡出、`st.sources` 全清（现有已清）。
8. **视频/视觉 CPU 抢占**：Ollama qwen3-vl:8b 在 CPU 上推理可能与 ASR/TTS 抢核，表现为整机变慢——用 P2-1 隔离与 deadline；通话期间不跑旧视频 loop。
9. **额外 ASR 请求打爆配额/被限流**：softEnd 方案每句多一次 preview → 对 ASR 做并发 1–2、超时丢弃、错误可读，不阻塞 final。
10. **40 字/轮的截断**：`maxChars=400` 截断长回复，用户只听到前 400 字 → 修 §5 P0-4④，别把「听不到后半段」当成延迟或漏听。

## 7. 未核实清单（写作时按此边界处理，不得当结论引用）

| # | 未核实项 | 影响 | 怎么核 |
|---|---|---|---|
| 1 | MiMo ASR 是否支持服务端流式 partial、首字延迟多少 | 决定能否直接做 A3/A5 两级，而非自建 preview | 读 MiMo 官方文档/探针测首字 |
| 2 | MiMo `mimo-v2.5-tts` 流式首包延迟（`tts_first_chunk_ms`） | 决定 P0-3 的收益上限 | P0-1 打点 + 20 条样本 |
| 3 | 本机 `decodeAudioData`+重采样耗时 | 决定 P0-5 优先级 | 正机测 3s/8s 样本 |
| 4 | DSH 宿主 `inputActions` 是否有直接提交文本 API | 决定 P0-3④ 能否去掉入框等待 | 查宿主插件类型/文档 |
| 5 | DSH `useInput` 的 `phase` 在 agent 轮运行期是否为非 `plain`（即「输入框忙 30s」是否会被轮次触发） | 决定是否偶发 30s 级等待 | 宿主源码/实测 |
| 6 | `agent/pre-step` 是否在工具循环的每一步都触发（及 800ms await 的实测频率） | 决定 P1-3 的收益 | 加日志实测 |
| 7 | 宿主 webServer 对 SSE 分块是否即时 flush | 决定 P0-3/P1-4 方案 | 真机测事件到达时延 |
| 8 | 旧 `code/video/server.py` 当前是否在运行、Ollama 是否有负载 | 决定是否真有 CPU 抢占 | 进程/端口/Ollama 查询 |
| 9 | 外部项目 README 数字（RealtimeSTT 48ms/710ms、OpenAI 2s、Kokoro 首 token、Orpheus 200ms、CosyVoice 150ms、whisper_streaming 3.3s）均为项目自报，未复现 | 只能当量级参照，不能进验收 | 调周期复测（可选） |
| 10 | LiveKit `_FillerScheduler` 是否在 main 接线；speech-to-speech long-running tool 实现；bolna `filler_preset_directory` 赋值；openai-realtime-agents 2s 为单例 | 影响「可借鉴」的成熟度判断 | 各自仓库后续再核 |
| 11 | MCP tasks 为 experimental；vercel/ai 子包与 MCP 规范仓库许可 | 协议条款不可商用前需核 | 各仓库 LICENSE/官方说明 |
| 12 | AudioWorklet 方案在目标浏览器/无头环境的实际收益 | 决定 P0-5 | 真机 A/B |

## 8. 原始调研文件索引（含行号来源，按此追溯）

| 文件 | 路线 | 项目数 |
|---|---|---|
| `docs/research/2026-12-17-latency/01-streaming-asr.md` | 流式 ASR / 提前提交：whisper_streaming、whisper.cpp、sherpa-onnx、WhisperLiveKit、RealtimeSTT、moonshine、vosk-api、FunASR | 8 |
| `docs/research/2026-12-17-latency/02-incremental-tts.md` | 增量 TTS / 首音 / 取消：piper、Kokoro-FastAPI、CosyVoice、Orpheus-TTS、ChatTTS、edge-tts | 6 |
| `docs/research/2026-12-17-latency/03-voice-agent-orchestration.md` | 语音 agent 编排：livekit/agents、speech-to-speech、RealtimeVoiceChat、bolna、openai-realtime-agents、live-api-web-console | 6 |
| `docs/research/2026-12-17-latency/04-streaming-llm-tools-video.md` | 流式 LLM/工具反馈/长任务/音视频并行：vercel/ai、langgraph、openai-agents-python、MCP 规范、livekit/agents（与 03 重）、aiortc、crewAI + 浏览器采集小节 | 7（1 重） |

本仓读码位置（等主文档作者直接核对）：`dsh-plugin/lysmor-companion/src/client.js` 2245 / 1707 / 2347-2405 / 2409-2415 / 2501-2505 / 2775 / 2859；`src/index.js` 410-498 / 515-535 / 607 / 635-650 / 727-763 / 2305 / 2362-2385 / 2427-2468；`src/voice.js` 320-455 / 524 / 607；`code/video/server.py` 1122-1197 / 1923-1960。
