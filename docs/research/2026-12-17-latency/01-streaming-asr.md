# 流式 ASR / 边说边识别 / 提前提交（不等整句）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

调研范围：把「用户说完一句」到「拿到可用文本」的等待压下来的开源实现。
对照基线是 Lysmor 现状：700ms 静音断句 → 整段 webm 上传 → MiMo ASR 一次性整段非流式 → 才拿到文本。

证据标记约定：
- **源码级**：我读了具体源码文件确认机制（给 raw 链接 + 行号）。
- **文档级**：我读了 README / 官方 docs 的机制描述，未逐行读实现。
- **README 自报**：项目自己给的数字，**未复现**。

---

## 1. ufal/whisper_streaming —— LocalAgreement：两次假设一致才提交

**① 仓库** https://github.com/ufal/whisper_streaming

**② 怎么处理延迟（源码级）**
- 核心类是 `HypothesisBuffer`（[whisper_online.py#L359](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L359)），三个字段：`committed_in_buffer`（已提交）、`buffer`（上一轮假设）、`new`（本轮假设）。
- `flush()` 的注释直接写明：返回 **最后两次 insert 的最长公共前缀**（[#L396-L397](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L396)）。实现就是拿 `new[0]` 和 `buffer[0]` 逐词比，相同才 `commit` 并推进 `last_commited_time`，一不同立刻 `break`（[#L399-L417](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L399)）。这就是 LocalAgreement-2：**同一段前缀被两次独立解码都认可，才认为它稳定**。
- `insert()` 还会做 n-gram 去重（最多回看 5 个词），把与新假设重叠的已提交词丢掉，避免重复（[#L378-L394](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L378)）。
- `process_iter()` 每轮对**整个 audio_buffer 重新解码**，然后只把 `flush()` 出来的已提交部分返回（[#L477-L526](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L477)）；未确认的尾巴单独由 `complete()` 给出，不上报（[#L423-L424](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L423)）。
- 断句不用 VAD 也能工作：靠「提交」自然推进；但提供了 `VACOnlineASRProcessor`，用 silero VAD 的 500ms 静音**立刻结束当前 utterance**（[#L629-L635](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L629)），VAC 采样粒度 0.04s（[#L776](https://raw.githubusercontent.com/ufal/whisper_streaming/main/whisper_online.py#L776)）。
- README 的机制描述与代码一致：n 次连续更新在某个前缀上一致即提交，缓冲区按「已确认完整句」滚动（[README#L230-L241](https://raw.githubusercontent.com/ufal/whisper_streaming/main/README.md#L230)）。
- 延迟数字：论文摘要称**未分段长语音上 3.3 秒延迟**（[README#L10](https://raw.githubusercontent.com/ufal/whisper_streaming/main/README.md#L10)）——**README 自报，未复现**。
- 项目自己已声明 2025 年起被 SimulStreaming 取代（[README#L4](https://raw.githubusercontent.com/ufal/whisper_streaming/main/README.md#L4)、[#L267-L275](https://raw.githubusercontent.com/ufal/whisper_streaming/main/README.md#L267)）。

**③ 可借鉴**
- 「**提交**（commit）」与「**假设**（hypothesis）」分离，是伪流式的通用骨架：任何非流式模型都能套。
- 提交判据是**纯文本比较**，不依赖模型输出置信度、不依赖 attention，实现成本极低。
- 缓冲按「已提交完整句」滚动 + init_prompt 带上文，避免每次重解码丢了前文。

**④ 不能照搬**
- 每轮**重解码整个 growing buffer**，CPU 成本随句子长度线性涨；句子越长越慢，延迟不封顶。
- 依赖 Whisper 系模型（faster-whisper / whisper_timestamped / OpenAI API），中文标点与断句不是它的强项。
- 默认 min-chunk-size 的具体默认值我只在 `--help` 文本里见到语义，未在代码里核实数值（**未核实**）。

**⑤ 对 Lysmor 的启示**
- 在 `voice.js` 里加一个 `StreamingAsrSession`：维护 `committedText` / `lastHypothesis`，每次 partial 结果到达时按 LocalAgreement-2 比较，**只有连续两次一致的前缀才允许写进输入框**。这直接消掉「必须等 700ms 静音」这一个约束。
- 提交粒度取**词/字**而不是句：中文按字比较即可（无需分词器），比较成本可忽略。
- `client.js` 的 VAD 不要删，改成**两级触发**：`silenceMs=300~500` 触发「预提交/预跑 LLM」，`silenceMs=700` 才 final。VAD 从「唯一断句器」降级为「提交时机的一个信号」。
- 量级估算（**估算，非实测**）：把「等整句」换成「边说边提交」，首字文本可提前 **0.5–2s**（取决于语速与句长），但在 Lysmor 现有链路里这段省下的时间会被下游 `SPEECH_GRACE_MS=700` 与 400ms 队列轮询吃掉一部分，必须先打点再谈收益。

---

## 2. ggml-org/whisper.cpp —— 滑窗伪流式的「反例基线」

**① 仓库** https://github.com/ggml-org/whisper.cpp （`examples/stream`）

**② 怎么处理延迟（源码级）**
- 默认参数：`step_ms = 3000`、`length_ms = 10000`、`keep_ms = 200`、`vad_thold = 0.6`（[stream.cpp#L20-L28](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/stream.cpp#L20)）。语义是：每 3 秒醒来一次，把最近 10 秒音频整窗重解码。
- 启动时做参数收敛：`keep_ms = min(keep_ms, step_ms)`、`length_ms = max(length_ms, step_ms)`，并关掉时间戳（`no_timestamps = !use_vad`）、关掉上文（`no_context |= use_vad`）（[stream.cpp#L129-L143](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/stream.cpp#L129)）。
- README 自认这是 **naive** 做法：「每半秒采样一次音频并持续转写」（[README#L3-L4](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/README.md#L3)）。
- 关键缺陷写在输出格式一节：默认模式是**一块滚动文本，用 ANSI 擦行原地重写**，适合终端、不适合管道（[README#L28-L35](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/README.md#L28)）。也就是说它**没有一致性提交**，每次结果都可能整体改写前文。
- `--step 0` 才切到「滑窗 + VAD」：只有检测到语音活动才转写最近 `--length` 毫秒，输出带时间戳、可解析的块（[README#L13-L26](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/README.md#L13)）。
- 官方提供浏览器版：`examples/stream.wasm`（[README#L79-L81](https://raw.githubusercontent.com/ggml-org/whisper.cpp/master/examples/stream/README.md#L79)）。

**③ 可借鉴**
- `--step` 与 `--length` 解耦（步长 << 窗长）是伪流式的最小实现，参数含义直观，可用来做「先跑通再优化」的对照。
- 用 VAD 作为**门控**（没语音就不解码）省 CPU，这个思路在单机 CPU 场景很值钱。

**④ 不能照搬**
- 每次整窗重解码 + 原地重写输出，**无法作为下游（LLM/TTS）的提交源**，文本会反复变。
- 示例依赖 SDL2 抓麦，示例模型是 `base.en`，中文要换模型且精度/速度都需重测。

**⑤ 对 Lysmor 的启示**
- 反面教材价值更大：Lysmor 现在「整段 WAV 一次性 POST」在体验上等价于 whisper.cpp 的默认模式，只是把重解码换成了等一次返回。**如果只把上传改成滑窗、不加一致性提交，输入框里的字会跳变**，比现在更糟。所以第一步必须同时引入「已提交/未提交」两层状态。
- 可以直接抄的参数：`keep_ms` 式的「尾部重叠」——Lysmor 分块上传时保留 200–500ms 重叠，能显著降低切字错误。

---

## 3. k2-fsa/sherpa-onnx —— 原生流式模型 + 三档 endpoint 规则

**① 仓库** https://github.com/k2-fsa/sherpa-onnx

**② 怎么处理延迟（源码级 + 文档级）**
- 它**不需要伪流式技巧**：用的是原生流式 transducer（zipformer），模型内部带 chunk 状态，喂一块出一块增量文本（README 首行能力表：ASR 同时支持 streaming / non-streaming，[README#L99](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/README.md#L99)）。
- chunk 粒度体现在模型文件名上：官方流式 zipformer 的 encoder 叫 `encoder-epoch-20-avg-1-chunk-16-left-128.onnx`，即 **chunk = 16 帧、left context 128 帧**（按 10ms 帧移换算约 160ms，此处换算为我的推算）（zipformer 模型页的文件清单，见 https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-transducer/zipformer-transducer-models.html 中 `encoder-...-chunk-16-left-128.onnx` 一节）。160ms 就是「首字」的理论粒度。
- 「这句话说完了」由 endpoint 三规则判定，默认值写在头文件：`rule1{false, 2.4, 0}`（2.4s 静音，哪怕没解出字）、`rule2{true, 1.2, 0}`（解出过字后 1.2s 静音）、`rule3{false, 0, 20}`（说满 20s 强制断）（[endpoint.h#L41-L52](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/sherpa-onnx/csrc/endpoint.h#L41)）。
- endpoint 命中后可选**重置 encoder state**，避免下一句被上一句污染（[online-recognizer.cc#L130-L131](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/sherpa-onnx/csrc/online-recognizer.cc#L130)）。
- 浏览器端确实能做：官方 wasm 演示里包含「中文+英文 Zipformer 实时识别」，纯浏览器打开即可（[README#L163-L179](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/README.md#L163)）。
- 端侧 CPU 可行性有明确证据：`sherpa-onnx-streaming-zipformer-zh-14M-2023-02-23`「Suitable for Cortex A7 CPU」（[README#L289](https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/README.md#L289)）。

**③ 可借鉴**
- **「流式出字」与「断句」是两件事**：出字靠模型 chunk，断句靠 endpoint 规则。Lysmor 现在把两者绑在 `silenceMs=700` 上，这是根本性的耦合。
- 三档规则的分工（无字超时 / 有字后超时 / 超长强制断）比单一静音阈值稳，值得原样搬。
- 中文 14M 模型给了一条「不联网也能跑」的退路。

**④ 不能照搬**
- 换成 sherpa 意味着**换 ASR 供应商**（从 MiMo 云端变本地 onnx），中文 CER、热词、方言能力都要重新评测，不是纯延迟优化。
- 160ms chunk 是模型决定的，改不了；想让首字更快只能换更小/更激进的模型。
- wasm 演示是「把模型放浏览器」，对 Lysmor 意味着几十 MB 模型随插件分发，与现在「服务端一个 HTTP 接口」的架构差异很大。

**⑤ 对 Lysmor 的启示**
- 参数落点：`client.js` 的 `VAD.silenceMs=700` 可以保留为 **final 判定**，另加一组 sherpa 式规则做**预提交**：`ruleA: 无声 400ms`、`ruleB: 有字后 600ms`、`ruleC: 说满 15s`（现有 `maxSegmentMs=15000` 正好可复用）。
- 若短期不换模型，也可以只借它的**结构**：`/voice/asr` 返回体里加 `isFinal` 字段，浏览器按 `isFinal=false` 的文本先渲染、`isFinal=true` 再定稿并 submit。这是零模型迁移成本的一步。
- 量级估算（**估算**）：首字从「说完 + 700ms + 整段 ASR」变成「说中 + ~160–600ms」，对 3–8 秒的句子，首字提前量约 **1–3s**；但 Lysmor 的 ASR 在云端、还要上传，实际能拿到多少取决于上传与推理耗时，**必须先打点**。

---

## 4. QuentinFuxa/WhisperLiveKit —— AlignAtt：用 cross-attention 判「词说完」

**① 仓库** https://github.com/QuentinFuxa/WhisperLiveKit

**② 怎么处理延迟（源码级）**
- 一个仓库里并存三种策略：Simul-Whisper/Streaming（**AlignAtt**）、WhisperStreaming（**LocalAgreement**）、以及 Qwen3-ASR 的 causal 流式编码器（[README#L29-L34](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/README.md#L29)）。
- 它对「为什么不直接用滑窗」的回答写在 README：Whisper 是为完整语句训练的，切小段会丢上下文、把词从音节中间切断（[README#L37](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/README.md#L37)）。
- AlignAtt 的核心参数（[simul_whisper/config.py#L8-L16](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/whisperlivekit/simul_whisper/config.py#L8)）：`segment_length=1.0`（每秒一段）、`frame_threshold=4`、`audio_min_len=1.0`、`audio_max_len=20.0`、`language` 默认 `zh`。**默认语言就是中文**，这点很少见。
- 判「一个词说完了」用 CIF（cumulative integrate-and-fire）：`fire_at_boundary()` 里阈值 `0.999`，积分越过阈值就认为到词边界（[eow_detection.py#L62-L72](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/whisperlivekit/simul_whisper/eow_detection.py#L62)）。
- 判「哪些 token 已经稳定」靠 decoder 的 cross-attention：`_process_cross_attention()` / `_get_attended_frames()`（[simul_whisper.py#L393](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/whisperlivekit/simul_whisper/simul_whisper.py#L393)、[#L438](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/whisperlivekit/simul_whisper/simul_whisper.py#L438)），也就是「注意力还没看到的音频对应的词不能提交」。
- 同时保留了 LocalAgreement 实现，注释与 whisper_streaming 同源（[local_agreement/online_asr.py#L11-L96](https://raw.githubusercontent.com/QuentinFuxa/WhisperLiveKit/main/whisperlivekit/local_agreement/online_asr.py#L11)）。

**③ 可借鉴**
- **提交的判据可以是「模型看到了多少音频」，而不是「两次结果一样」**。AlignAtt 的粒度是词，比 LocalAgreement 的 2 轮一致更早、更稳。
- CIF 词边界检测 = 「一个词说完就能提交」，不需要等句尾标点或静音。这对 Lysmor 的「她听到半句就能开始想」是直接对口的机制。
- 中文是默认语言，说明这条路线在中文上是被实际用过的，不是只有英文 demo。

**④ 不能照搬**
- AlignAtt 需要拿到 Whisper 的 cross-attention 张量，**强绑定 Whisper 系 backend**；MiMo 的 ASR 接口不暴露 attention，**结构上无法迁移**。
- 依赖 torch + whisper 权重，单机 CPU 上比 sherpa 重得多；`audio_max_len=20` 意味着每轮最多重算 20 秒。
- 我未核对其许可证与商用条款（**未核实**）。

**⑤ 对 Lysmor 的启示**
- 不可迁移的部分要说清楚：**如果 Lysmor 继续用云端 MiMo 的非流式 ASR，AlignAtt 用不上**。能借的是它的「提交判据分层」思想：
  - 第一层（可迁移）：**字级提交**——中文按字累计，只有被后续音频「重新解码仍一致」的字才提交（等价 LocalAgreement，但按字）。
  - 第二层（不可迁移）：attention 对齐，等哪天本地跑 Whisper 再说。
- 参数落点：把 `createSpeechSplitter` 的 `minFirst=12 字` 与新增长文本提交打通——**先出 4–6 个字就能开始 TTS 预合成**（不播放），等提交满 12 字再放行播放。这是把「TTS 合成时间」藏进「用户还在说」的窗口里。

---

## 5. KoljaB/RealtimeSTT —— 两级文本：流式 Preview + 精修 Final（最接近 Lysmor 需求）

**① 仓库** https://github.com/KoljaB/RealtimeSTT

**② 怎么处理延迟（文档级，README 1.2.0 说明）**
- 它把问题定义得和 Lysmor 一模一样：语音助手每次用户停顿都要判断「这轮说完没有、说了什么」，**越早拿到可靠转写，越早能启动 LLM**（[README#L19-L23](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L19)）。
- 三个具体机制（[README#L25-L37](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L25)）：
  1. **Live-flush Preview**：检测到停顿时，在**流式模型 state 的副本**上解码「尚未 finalize 的那段音频」，直播流本身不被打断；精修文本随后作为独立的 `previewRecord` 事件到达，还能再加一级 `previewRefined`。
  2. **Tail-anchored Preview**：精修模型只解**最新一段音频**再拼到已识别文本上，成本不随轮次长度增长；拼接无法证明时回退到整轮重解。
  3. 两级模型分工：`nemotron_ort`（sherpa-onnx streaming, 560ms chunk, int8, CPU）出实时文本，`parakeet` 在 finalization 时精修整轮。
- 数字（实测一次，**README 自报，未复现**）：12 秒英文，live-flush Preview **48ms**、tail 模式 **149ms**、整轮重解 **约 710ms**，均为 CPU / Linux x86-64（[README#L39-L46](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L39)）。
- 它明确说「反复重转写一个越来越长的缓冲」比「流式模型只算新帧」差得多（[README#L79-L82](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L79)）。
- 协议层用 `previewRequestId` 区分每一次停顿请求（[README#L63-L65](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L63)），天然支持「后一次停顿作废前一次」。

**③ 可借鉴**
- **48ms vs 710ms 的对比就是「提前提交」的全部价值**：停顿一出现，不必等整轮重解，先给一个 50ms 级的可用文本。
- 「在 state 副本上解码」是工程上最关键的一招：既拿 partial，又不破坏直播流状态。
- 两级文本（快速可替换的 partial / 权威 final）与 UI 上的「预览态 vs 定稿态」一一对应。

**④ 不能照搬**
- 快路径依赖 sherpa-onnx 的 nemotron/orukeet 模型（英文为主、25 种欧洲语言），**中文未验证**。
- CPU 快路径只在 Linux x86-64 上测过（[README#L43-L46](https://raw.githubusercontent.com/KoljaB/RealtimeSTT/master/README.md#L43)），Lysmor 主力是 Windows 单机，不能假设同性能。
- 依赖面很宽（onnxruntime 固定版本、sherpa 模型包、VAD 后端），装进 DSH 插件成本高。

**⑤ 对 Lysmor 的启示**
- 这是**最值得照抄的形态**：`/voice/asr` 拆成两次回答——`preview`（停顿即回，可被下一次覆盖）+ `final`（权威）。插件侧 `voice.js:607 transcribe` 拆成 `transcribePreview()` / `transcribeFinal()`。
- 浏览器侧改法：`client.js` 不再等 `silenceMs=700` 才发整段，而是**每 300–500ms 发一个块**（或停顿 300ms 时发一次 preview 请求），带 `previewRequestId`；收到 `final` 才 submit。
- 两级模型可以先不换：**同一个 MiMo 模型也能做两级**——preview 只发「最近 2 秒 + 上文提示」，final 发整段。省下的是「等整段上传 + 整段推理」里最贵的那一段。
- 量级估算（**估算**）：12 秒句子上，preview 路径比整轮重解快 **5–10 倍**（48ms vs 710ms 是 README 数字，Lysmor 云端 ASR 达不到，但同比例关系可期）；对 Lysmor 而言，「说完到有字」从「700ms + 整段往返」压到「300–500ms + 一次小请求」，**估 0.8–1.5s**。

---

## 6. usefulsensors/moonshine —— 端侧流式模型：80ms lookahead

**① 仓库** https://github.com/usefulsensors/moonshine

**② 怎么处理延迟（源码级）**
- 定位是「给实时语音 agent 用的端侧工具包」，README 明说「为实时流优化，在用户还在说话时就把活干了」（[README#L11-L12](https://raw.githubusercontent.com/usefulsensors/moonshine/main/README.md#L11)）。
- 流式模型配置写死在头文件里（[moonshine-streaming-model.h#L27-L43](https://raw.githubusercontent.com/usefulsensors/moonshine/main/core/moonshine-streaming-model.h#L27)）：`frame_len = 80`（每帧 80 个采样点，16k 下 = 5ms）、`total_lookahead = 16`（**编码器前瞻 16 帧 ≈ 80ms，此处换算为我的推算**）、decoder 6 层 / 320 维 / vocab 32768 / max_seq_len 448。
- 流式状态里带 **decoder self-attention 的 KV cache**（`k_self` / `v_self`）与前端卷积 buffer、memory 累加器（[#L45-L70](https://raw.githubusercontent.com/usefulsensors/moonshine/main/core/moonshine-streaming-model.h#L45)）——这就是「只算新增、不重算历史」的实现基础。
- 浏览器可跑：官方 release 里有 `web-stt.tar.gz`，「浏览器内实时语音识别，走 WebAssembly，什么都不上传」（[docs/examples.md#L13](https://raw.githubusercontent.com/usefulsensors/moonshine/main/docs/examples.md#L13)）。
- API 形态就是 partial/final 两回调：`mic.on_text(rewriter.partial).on_line(rewriter.final)`（[mic_transcription.py#L47](https://raw.githubusercontent.com/usefulsensors/moonshine/main/examples/python/mic_transcription.py#L47)），示例里 `LineRewriter` 专门做「原地改写 partial 行、final 才落行」（[#L10-L26](https://raw.githubusercontent.com/usefulsensors/moonshine/main/examples/python/mic_transcription.py#L10)）。
- 体积叙事：从「比 Whisper Large V3 更准」一直到 **1MB 的 tiny 模型**（[README#L13](https://raw.githubusercontent.com/usefulsensors/moonshine/main/README.md#L13)）——README 自报。

**③ 可借鉴**
- **80ms 级 lookahead** 说明「首字」可以做到几乎与说话同步；这是伪流式（等一次完整解码）永远达不到的。
- `on_text`（partial）/ `on_line`（final）两个回调的接口设计干净，正好对应 Lysmor 需要的两态。
- 「原地改写 partial、final 才落行」在 UI 上就是 Lysmor 输入框该有的行为。

**④ 不能照搬**
- 需要引入 moonshine 自己的模型与 onnxruntime（C++ core，多语言 binding），**不是能塞进现有 HTTP 调用的一层**。
- 中文能力：中文属于它 streaming 支持的语言之一，但**中文精度我没找到可信评测（未核实）**，不能拿英文结论外推。
- 模型权重需首次下载，与 DSH 插件「装好即用」的预期有摩擦。

**⑤ 对 Lysmor 的启示**
- 若哪天要做「完全离线通话」，moonshine 的 wasm 路径是**浏览器内闭环**的最佳候选：`client.js` 里已有的 16k 重采样链路可直接喂给它，ASR 连上传都省了。
- 短期可借的只有接口形状：`on_text` 每 ~100ms 一次、`on_line` 每句一次。Lysmor 的 `/voice/asr/stream` 应按这个节奏推事件，而不是等整段。
- 参数落点：分块上传大小取 **100–300ms**（对应它的 80ms lookahead 与本机调度抖动），大于 300ms 就浪费了「早」的意义。

---

## 7. alphacep/vosk-api —— 最轻的「真流式」：边喂边出字，42MB 中文模型

**① 仓库** https://github.com/alphacep/vosk-api

**② 怎么处理延迟（源码级）**
- 流式 API 就是一个循环：`if rec.AcceptWaveform(data): print(rec.Result()) else: print(rec.PartialResult())`（[test_microphone.py#L75-L81](https://raw.githubusercontent.com/alphacep/vosk-api/master/python/example/test_microphone.py#L75)）。`AcceptWaveform` 返回 False 就说明「还没说完」，此时 `PartialResult()` 给出**当前假设**——这就是边喂边出字，帧级、无需一致性策略、无需 VAD 断句。
- README 自述：模型小（50Mb 级）、支持流式 API、可动态改词表（[README#L10-L11](https://raw.githubusercontent.com/alphacep/vosk-api/master/README.md#L10)）。
- 中文模型的真实体积我核到了：`vosk-model-small-cn-0.22` = **42M**（vosk 官方 models 页 Chinese 小节，https://alphacephei.com/vosk/models）。

**③ 可借鉴**
- **42MB + 纯 CPU + 真流式**，是「不联网也能边说边识」的最低门槛方案，适合做兜底。
- `AcceptWaveform` 的布尔返回把「是否成句」和「当前假设」一次给全，接口极简。
- 支持运行时热词/词表重配，对「她记得你的名字」这类个性化有直接价值。

**④ 不能照搬**
- Kaldi 时代的模型，中文 CER 明显落后于 zipformer/paraformer 系；只适合当 fallback，不适合当主力。
- 我未核对其许可证细节与商用限制（**未核实**）。
- 词表热配的确切 API 我只看到 README 一句话，未读实现（**未核实**）。

**⑤ 对 Lysmor 的启示**
- 可以作为「**离线降级通道**」：`voice.js` 在 MiMo 不可达时切到本地 vosk（42MB 随插件分发可接受），至少保证「说完有字」。
- 更重要的是它的**接口语义**值得直接照抄：`/voice/asr` 的响应应该是 `{text, isFinal}` 而不是裸文本。这样浏览器侧不用改协议就能从「等一段」平滑过渡到「边出边改」。

---

## 8. modelscope/FunASR —— 中文流式 Paraformer：600ms 一块 + cache

**① 仓库** https://github.com/modelscope/FunASR

**② 怎么处理延迟（文档级，README 示例）**
- 流式的正确用法写得很明确：必须用**流式 checkpoint**，不能拿离线模型切块（「Use the streaming checkpoint and per-session cache, not an offline checkpoint」，[README#L151](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L151)）。
- 具体喂法（[README#L232-L243](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L232)）：
  - `chunk_size = [0, 10, 5]`，注释直接写 **600 ms chunks**；
  - `chunk_stride = chunk_size[1] * 960`；
  - 每块调用 `model.generate(input=chunk, cache=cache, is_final=(i==n-1), chunk_size=..., encoder_chunk_look_back=4, decoder_chunk_look_back=1)`；
  - **`cache` 是跨块传递的状态**，这就是「不重解码历史」的关键。
- 模型规模：`Paraformer-zh-streaming` **220M**，中英（[README#L200](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L200)）。
- 中文生态齐：FSMN-VAD、CT-punc 标点、CAM++ 说话人、时间戳都能拼（[README#L206](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L206)、[#L265-L266](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L265)）。
- 端侧另有 GGUF 单二进制路线，README 自报「中文 CER 比 whisper.cpp 低约 3 倍」（[README#L321-L326](https://raw.githubusercontent.com/modelscope/FunASR/main/README.md#L321)）——**README 自报，未复现**。

**③ 可借鉴**
- **600ms chunk + 跨块 cache** 是中文流式最成熟的工程参数组合，`is_final` 显式标记最后一块，语义干净。
- `encoder_chunk_look_back=4` / `decoder_chunk_look_back=1` 这种「回看几块」的参数，是把「延迟 vs 精度」做成可调旋钮的范例。

**④ 不能照搬**
- 600ms 的 chunk 意味着**首字最坏要等 600ms + 推理**，比 sherpa 的 160ms chunk 粗；想更快只能调小 chunk 并接受精度下降。
- 220M + torch，单机 CPU 推理压力明显；README 示例里 `device` 多处是 `cuda`。
- 引入它等于引入一个 Python 推理栈，与 Lysmor「插件 + 鱼脑（Python）」的结构尚可兼容，但与现在「ASR 走云端 HTTP」是两套东西。

**⑤ 对 Lysmor 的启示**
- 如果决定**本地化中文 ASR**，FunASR 的 600ms/cache/look_back 是起点参数集；落到 `voice.js` 就是：维护 per-call `cache`（或 per-session），每 600ms 调一次 `generate`，`is_final` 由 `silenceMs` 触发。
- 与云端 MiMo 混合也是合理架构：**本地 FunASR 出 partial（600ms 一块），云端 MiMo 出 final（精度兜底）**——这正是 RealtimeSTT 的两级形态，只是换成中文栈。
- 量级估算（**估算**）：本地 600ms chunk、CPU 上 220M 模型 RTF 若在 0.3–0.6，则「说完到有 final」≈ 600ms(末块) + 300–600ms(推理) ≈ **1s 内**；相对现在「上传 + 整段云端推理」通常更快，但要用实测 RTF 才能定。

---

## 横向对照表

| 项目 | 路线 | 关键机制 | 首音/首字策略 | 打断/取消语义 | 证据级别 |
| --- | --- | --- | --- | --- | --- |
| ufal/whisper_streaming | 伪流式（非流式模型 + 一致性提交） | 每轮重解码整缓冲；`flush()` 取最后两次假设的最长公共前缀才提交；n-gram 去重；VAC 500ms 静音立即收句 | 两次一致的前缀即可用，粒度=词 | 重解码整缓冲；无显式取消，`init()` 重置状态 | 源码级（机制）；3.3s 延迟为 README 自报 |
| ggml-org/whisper.cpp | 滑窗伪流式（反例基线） | `--step` 3s / `--length` 10s 整窗重解码；`--step 0` 切 VAD 门控滑窗；终端原地 ANSI 重写 | 无提交语义，输出会被整体改写 | 无；只能重启进程 | 源码级（参数与收敛逻辑） |
| k2-fsa/sherpa-onnx | 原生流式模型 | zipformer transducer，chunk-16（160ms）/left-128；endpoint 三规则 2.4s / 1.2s / 20s；endpoint 后可重置 encoder state | 每个 chunk 出增量 token，粒度 160ms | 有 stream/endpoint 重置；浏览器 wasm 可跑中文 | 源码级（endpoint.h）+ 文档级（chunk 命名） |
| QuentinFuxa/WhisperLiveKit | AlignAtt（注意力对齐） | cross-attention 判「已稳定到哪帧」；CIF 词边界阈值 0.999；`segment_length=1.0`/`frame_threshold=4`/`audio_max_len=20`；默认语言 zh；同时带 LocalAgreement | 词级 EOW，词说完即提交，不等静音 | session/new_speaker 级刷新；依赖 attention 张量 | 源码级（config/ eow/ attention 入口） |
| KoljaB/RealtimeSTT | 两级：流式 partial + 精修 final | 停顿触发 live-flush，在 **state 副本**上只解未 finalize 的音频；tail 模式只解新增段；`previewRequestId` 作废旧请求 | 停顿即出 preview（自报 48ms） | 后一次 preview 覆盖前一次；final 独立事件 | 文档级 + README 自报数字（未复现） |
| usefulsensors/moonshine | 端侧流式模型（自带状态） | `frame_len=80`(5ms)、`total_lookahead=16`(≈80ms)、decoder KV cache；wasm 浏览器内闭环 | 约 80ms lookahead，边说边出 | 流式 state 可重建；`on_text`/`on_line` 两回调 | 源码级（config 与 state 结构）；体积/精度为 README 自报 |
| alphacep/vosk-api | 真流式（Kaldi） | `AcceptWaveform()` 布尔 + `PartialResult()` 直接给当前假设；`small-cn-0.22` 42MB | 帧级，喂进去就能取假设 | `Reset()` 清状态；无「提交」概念 | 源码级（示例循环）+ 文档级（模型体积） |
| modelscope/FunASR | 中文流式 Paraformer | `chunk_size=[0,10,5]`=600ms/块；跨块 `cache`；`encoder_chunk_look_back=4`；`is_final` 收尾 | 每块出增量，首字最坏 ~600ms | cache 丢弃即作废；`is_final` 标记终止 | 文档级（README 示例）；GGUF CER 为 README 自报 |

**读表要点（对 Lysmor）**：
1. 只有 sherpa / vosk / moonshine / FunASR 是**真流式**（模型内部有状态、只算新增）；whisper_streaming / whisper.cpp 是**伪流式**（反复重解码），前者的「提交」逻辑可以借，后者的实现方式不要借。
2. 「提交判据」有三种，成本递增：文本一致（whisper_streaming）< 词边界 CIF（WLK）< 模型原生增量 token（sherpa/FunASR/moonshine）。Lysmor 若继续用云端非流式 ASR，**只有第一种可用**。
3. 「断句」与「出字」必须解耦：sherpa 用 endpoint 规则、RealtimeSTT 用 pause 事件、WLK 用 EOW 提交。Lysmor 现在把两者都压在 `silenceMs=700` 上，是首要改造点。
4. 全部项目里，**没有任何一个**把「等 VAD 静音 → 整段非流式识别」作为低延迟方案；这印证 Lysmor 现状链路在首字上结构性吃亏。
5. Lysmor 自身缺 `first_audio_ms` / 各段耗时打点（主导者已核实），**上述所有量级估算都必须用实测替换后才能进方案**。
