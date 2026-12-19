# 增量 TTS / 首音优化 / 提前开始合成 —— 6 个项目的一手调研
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

调研范围：只回答「文本还在流式产出时怎么切、首音由什么决定、流式 TTS 怎么取消」。
全部证据来自 GitHub raw 源码 / README / 官方 docs（2026-12-17 抓取）。**未运行任何代码、未 clone、未装依赖**。
下列「源码确认」= 我读到对应文件与行；「README 声称」= 项目自报数字，我没有复现。

排除项：任务点名的 9 个仓库（pipecat、smart-turn、silero-vad、vocode、TEN、delayed-streams、kokoro 原仓、rhubarb、lipsync-2d）一个都没收录。
fish-speech / GPT-SoVITS / index-tts / k2-fsa 我**没有**取得足够的首音级证据，按「查不到就不写」处理，未纳入。

---

## 1. rhasspy/piper（现 OHF-Voice/piper1-gpl）

**repo**：https://github.com/OHF-Voice/piper1-gpl （旧仓 rhasspy/piper 已归档，本调研读的是新仓）

### ① 它到底怎么处理延迟

piper 有两条路径，差别很大，必须先分清：

- **默认路径是「整句合成完再返回」**。官方 streaming 文档第一句就写明：默认 `libpiper` 会把一整句合成完，`piper_synthesize_next` 才返回音频；长句要等好几秒才出声。来源：`docs/STREAMING.md#L3`
- **流式路径 = 把 VITS 拆成 encoder/decoder 两个 ONNX**：encoder 仍然**每句跑一次**，decoder 按块解码，每次 `piper_synthesize_next` 返回下一块。来源：`docs/STREAMING.md#L5`（"runs the encoder once per sentence and then the decoder in chunks"）

拆分方式是用脚本导出 `model.encoder.onnx` / `model.decoder.onnx`，`piper_create` 发现两个文件就自动走流式、不加载整模型（`docs/STREAMING.md#L9-L15`）。

**关键在块大小怎么定，这是全文最值得抄的一段**（`libpiper/src/piper.cpp#L37-L48`）：

```
STREAM_CONTEXT_FRAMES     = 12   // 每侧上下文帧，> decoder 感受野
STREAM_FIRST_CHUNK_FRAMES = 32   // 首块故意小
STREAM_MIN_CHUNK_FRAMES   = 24
STREAM_MAX_CHUNK_FRAMES   = 256
STREAM_BUFFER_SHARE       = 0.5  // 解码耗时 ≤ 剩余未播音频的一半
```

自适应块长的实现（`piper.cpp#L989-L1007`）：

- 还没起播（或每帧秒数未知）→ 直接返回 `STREAM_FIRST_CHUNK_FRAMES`(32)。
- 起播后：`buffered = 已生成音频秒数 - 已过播放秒数`，`budget_frames = 0.5 * buffered / 每帧秒数`，再减去 `2*CONTEXT`，最后 clamp 到 `[24, 256]`。
- 解码时块两侧各带 12 帧上下文，所以分块解码结果与整句一次解码等价（`piper.cpp#L1032-L1038`、`docs/STREAMING.md#L19`）。

另一处细节：句与句之间可以插静音（`src/piper_tts/voice.py#L151-L183`），`synthesize()` 是**按句 yield** 的生成器（`voice.py#L453-L482`）；CLI 的 `--output-raw` 把 chunk 直接写 stdout 并 flush（`src/piper_tts/__main__.py#L217-L221`）。

### ② 可借鉴之处

1. **首块单独设小值，后续块按「消费速度」反推**，而不是全流程一个固定块长。32 帧 vs 256 帧是 8 倍差。
2. **用「剩余可播时长」当节流阀**（0.5 系数）比固定 sleep / 固定轮询稳：既不断播，也不无限攒。
3. **首块随音频一起返回对齐信息**（音素/id 对齐，`STREAMING.md#L23`），下游可以立刻做口型/字幕而不必等整句。

### ③ 不能照搬的原因

- **许可证**：引擎是 **GPL-3.0-or-later**（`docs/LICENSING.md#L9-L12`）。链接 libpiper 或抄它的 C++ 实现进 Lysmor 插件会传染；只能借鉴算法思想。
- **它并没有解决「文本还在流式产出」**：encoder 仍然要整句。它解决的是「一句话内部的首音」，属于第二层优化。
- 端侧 VITS 的中文音色自然度、韵律与云端 MiMo 不在一个档位；改用 piper 等于换产品音色，不是优化链路。

### ④ 对 Lysmor 的启示

- **首块量级对齐**：piper 首块 32 latent 帧 ≈ 0.37s 音频（VITS hop≈11.6ms@22.05k）。而 Lysmor `createSpeechSplitter` 的 `minFirst=12` 字，按中文 4.8 字/秒 ≈ **2.5 秒音频**，是 piper 首块的近 7 倍——首音大半耗在「攒字」上，不是模型慢。
- **改法**：首块降到 **6-8 字**（≈1.3-1.7s 音频），且第二块起改用「已缓冲未播秒数」驱动预取：客户端维护 `bufferSec`，`bufferSec < 0.6` 立刻拉下一块，把 `client.js:2859` 的固定 400ms 轮询降级为 idle 兜底。
- **别学它的 encoder 整句**：Lysmor 是云端 preset 流式（pcm16 24k），拿不到模型内部，只能在**文本侧**做等价的「首块小、后续大」。

---

## 2. remsky/Kokoro-FastAPI（FastKoko）

**repo**：https://github.com/remsky/Kokoro-FastAPI

### ① 它到底怎么处理延迟

这是「OpenAI 兼容 `/v1/audio/speech` + 流式 chunked 响应」的工程封装，切分逻辑全在文本侧，一共三级降级：

1. **先按 Unicode 句边界切**：`get_sentence_info()` 用 `unicode_sentences(text)` 逐句产出并**惰性**音素化（`api/src/services/text_processing/text_processor.py#L80-L89`）。
2. **超长句再按从句切**：`split_clauses()` 用 `[,;:，、；：]`（含中文全角）切，仍超限再按词二分（`text_processor.py#L217-L230`、`#L197-L214`）。
3. **按 token 预算贪心打包**：`pack()` 填到 `target_max`，只有当还没到 `min_tokens` 时才允许越过 `target_max` 冲到 `max_tokens`（`#L233-L255`）；预算来自配置 `target_min_tokens=175 / target_max_tokens=250 / absolute_max_tokens=450`（`api/src/core/config.py#L64-L66`）。**注意这是 token 数，不是字数**。

流式出口：`generate_audio_stream()` 边生成边 yield（`api/src/services/tts_service.py#L323-L337`、`#L417-L449`）；格式转换器是增量 mux（`api/src/services/streaming_audio_writer.py#L28-L139`），不是攒完再转。

**取消语义做得比多数项目认真**（`api/src/routers/openai_compatible.py#L260-L300`）：

- `aclosing(...)` 包住生成器，异常/断连都会 close 掉上游；
- **每 yield 一个 chunk 前检查一次 `client_request.is_disconnected`**，断连就 `break`；
- 响应头带 `X-Accel-Buffering: no`、`Cache-Control: no-cache`、`Transfer-Encoding: chunked`（`openai_compatible.py#L384-L388`），防 nginx 攒包。

README 自报的首 token 数据（`README.md#L403-L410`，**README 声称，未复现**）：

| 条件 | 首 token |
|---|---|
| GPU @ chunk 400 | ~300ms |
| CPU（老 i7）@ 200 | ~3500ms |
| CPU（M3 Pro）@ 200 | ~<1s |

并且明写一句关键的取舍：**"Artifacts in intonation can increase with smaller chunks"**（chunk 越小，语调瑕疵越多）。

### ② 可借鉴之处

- **三级切分（句→从句→词）**，且从句标点集直接含 `，、；：`，中文可用，不用另写规则。
- **min/max 双阈值打包**：低于 min 继续攒、高于 max 必切，避免「一句 3 个字」和「一段 60 个字」两种极端。
- **每个 chunk 前查断连 + aclosing**，比「发完再看」省一次完整合成。
- **`X-Accel-Buffering: no`** —— Lysmor 的 `/voice/stream` SSE 若在代理后面，缺这个头会凭空多出几十到几百 ms 攒包。

### ③ 不能照搬的原因

- **175-250 token 的打包是为长文吞吐，不是首音**。一个 175 token 的块对应十几秒语音；直接照搬到 Lysmor 会让首音等到 10s 以上。它默认调用方传短文本（README 示例都是 `"Hello world!"`）。
- Kokoro-82M 中文虽在支持列表（`README.md#L44`），82M 参数的中文自然度**未验证**，不该拿来替 MiMo。
- 仓库 Apache-2.0、模型 Apache-2.0（`LICENSE` 首行；模型卡未逐一核对），许可是干净的，问题在音质/语言而非法律。

### ④ 对 Lysmor 的启示

- **把 `minFirst=12` 换成双阈值**：`firstMin=6 字 / firstMax=18 字`（首块），后续 `chunkMin=20 / chunkMax=48 字`。首块只要求「能开口」，不要求语义完整。
- **补一条从句降级**：中文里 20 字还没遇到 `。！？` 时，用 `，、；：` 再切一刀，避免长句把首音拖到句末（现在 `createSpeechSplitter` 是等标点，长句会一直等）。
- **断连检查放进 SSE 循环**：`/voice/stream` 现在按块写；应每块写前查 `req.destroyed` / `AbortSignal`，用户点「停止」或切窗口时立刻停合成，而不是把整段合成完再丢。

---

## 3. FunAudioLLM/CosyVoice

**repo**：https://github.com/FunAudioLLM/CosyVoice

### ① 它到底怎么处理延迟

CosyVoice 是「LLM 生成 25Hz 语音 token → flow matching → HiFi-GAN」的三段式，流式发生在 token 层。

**文本侧并不是 token 级流式**（这点与它的宣传口径有差）：`inference_*()` 都是先 `frontend.text_normalize(tts_text, split=True)`，然后 `for i in ...` 逐句送模型；`stream=True` 只影响声学侧。来源：`cosyvoice/cli/cosyvoice.py#L80-L90`（`inference_sft`）、`#L91-L103`（`inference_zero_shot`）。
README 则声称 **Bi-Streaming（text-in + audio-out）且延迟低至 150ms**（`README.md#L19`）——**README 声称，未复现**；从代码看文本仍是句级喂入，150ms 应是「首包音频」而非「首字吞吐」。

**首块与后续块的参数**（`cosyvoice/cli/model.py#L40-L46`，CosyVoice2 类）：

```
token_min_hop_len = 2 * flow.input_frame_rate   # 首块
token_max_hop_len = 4 * flow.input_frame_rate   # 上限
token_overlap_len = 20                          # 相邻块重叠 token
```

25Hz 模型下即：**首块 50 token ≈ 2s 音频**，上限 100 token ≈ 4s，重叠 20 token ≈ 0.8s。

**块长几何增长 + 消费后只砍已用部分**（`model.py#L192-L212`）：

- 先等 `token_hop_len + token_overlap_len` 个 token 才出第一块；
- 每次 yield 后 `token_hop_len = min(token_max_hop_len, int(token_hop_len * stream_scale_factor))`，`stream_scale_factor=2`；
- 同时 `tts_speech_token_dict[uuid] = dict[uuid][token_hop_len:]`，即**保留 overlap 再砍**，避免块边界重复推理；
- 注释直说目的：`# increase token_hop_len for better speech quality`（`#L208`）。

v1 实现同构，`token_hop_len=25 / max=4x / scale=2`，注释是 `# increase token_hop_len incrementally to avoid duplicate inference`（`model.py#L255-L262`）。

### ② 可借鉴之处

- **「首块小、之后每块 ×2 直到上限」的几何增长**：第一块只求快，后续块变大以提升音质与吞吐，且不会一次跳到最大导致长静音。
- **重叠窗口（overlap）独立于 hop**：块与块之间保留 0.8s 上下文，切点在重叠区内做淡入淡出（`fade_in_out`，`model.py#L172`），所以小块不炸音。
- **消费即裁剪**：只从缓冲头部砍掉已消费的 hop，保留 overlap —— 这是「流式重放/重连不重复出声」的正确姿势。

### ③ 不能照搬的原因

- 自托管要 0.5B LLM + flow + HiFi-GAN，**必须有 GPU**；Lysmor 是单机 + 云端 TTS，本地跑不动，也不该为了首音把模型搬回本地。
- token 粒度（25Hz）是模型内部量，云端 MiMo 只给 pcm16 24k，**拿不到 token 就没有 hop/overlap 可调**。
- 模型权重许可见 HF 模型卡（**未核实**），代码 Apache-2.0（`LICENSE` 首行）。

### ④ 对 Lysmor 的启示

- **把 CosyVoice 的 hop 语义翻译成字数**：首块 50 token ≈ 2s 音频，说明「2 秒音频」在工业实现里已算激进的首块；Lysmor 现在 12 字 ≈ 2.5s，处在同一量级但还要再叠 700ms grace，等于白送。**优先砍 grace，而不是继续砍字数**。
- **几何增长直接可用**：首句 8 字 → 次句 16 字 → 再后 32 字封顶（约 1.7s / 3.3s / 6.7s 音频），比现在「一直 12 字起、逐句同长」更少请求数、更少切点破音。
- **重叠去重**：`/voice/stream` 若做重连/重试，记住「已播出到的句子 id + 句内偏移」，只补未播部分（对齐 CosyVoice 的「砍 hop 留 overlap」）。

---

## 4. canopyai/Orpheus-TTS

**repo**：https://github.com/canopyai/Orpheus-TTS

### ① 它到底怎么处理延迟

Orpheus 是 Llama-3B 骨干直接吐 SNAC 音频 token，**真正的 token 级流水**：vLLM 每产一个 token 就进队列（`orpheus_tts_pypi/orpheus_tts/engine_class.py#L98-L129`），解码器侧异步消费（`#L131-L132` → `tokens_decoder_sync`）。

**首块门限写得很直白**（`orpheus_tts_pypi/orpheus_tts/decoder.py#L94-L110`）：

```python
if count % 7 == 0 and count > 27:      # 攒够 28 个 token 才开始解码
    buffer_to_proc = buffer[-28:]      # 固定取最近 28 个
    audio_samples = convert_to_audio(buffer_to_proc, count)
    yield audio_samples
```

7 个 token = 1 个 SNAC 帧（≈80ms@24k），28 token ≈ **4 帧 ≈ 0.34s 音频**；之后每 7 token 出一块（≈80ms）。解码后只取 `audio_hat[:, :, 2048:4096]` 这一个窗口（`decoder.py#L60-L67`）。

README 自报：**~200ms 流式延迟，输入也流式可到 ~100ms**（`README.md#L21`，**README 声称，未复现**）。同时 README 的 roadmap 自认：`Fix glitch in realtime streaming package that occasionally skips frames`（`README.md#L164`）——与上面「固定只取 2048:4096 窗口」的写法吻合。

### ② 可借鉴之处

- **「起播门限」是最小上下文，不是整句**：28 token ≈ 0.34s 音频就敢开播，之后 80ms 一块。这给了一个可对标的数：**首块 300-400ms 音频就够，不需要 2 秒**。
- **token 队列 + 独立解码线程**（`decoder.py#L114-L141`）：LLM 生成与音频解码并行，谁慢谁不挡谁 —— 对应 Lysmor 应是「LLM 流 → 切句 → TTS 请求」三级流水，而不是串行等句。
- **7 的整数倍对齐**：解码器有固定帧结构时，按帧对齐切 token，不按字节/字数拍脑袋。

### ③ 不能照搬的原因

- 3B Llama 骨干 + SNAC 24k 解码器，**必须 GPU**；单机 CPU 不现实。
- **中文**：只有 multilingual research release（`README.md` 的 4/2025 更新段），语言清单我**未核实**，不能假设含中文。
- 代码 Apache-2.0（`LICENSE` 首行），权重许可见 HF 模型卡（**未核实**）。
- 上面那个 2048:4096 固定窗口 + roadmap 自认跳帧，说明它的实时包不是「拿来即用」的成熟实现。

### ④ 对 Lysmor 的启示

- **首块目标定成 0.3-0.4s 音频**：中文按 4.8 字/秒，0.4s 只有 2 字，必然破音。所以中文合理首块应在 **6-8 字 / 1.3-1.7s**，并接受「首块略破」用重叠淡入补偿 —— 这正是 CosyVoice 的 overlap 思路。
- **别再把「整轮是否工具调用」当成首音前置条件**：Orpheus 是「先出声，再继续生成」，Lysmor 现在是「先判定整轮性质，再决定要不要出声」，判定窗口 700ms 直接加到首音上。改成「先投机合成首块，tool-call-delta 到达再丢弃」，最坏情况只是白合成 1 句（≈1 次 TTS 请求成本）。
- **tool 执行期的静音要用 filler 补**：Orpheus/ChatTTS 都没有这个能力，但 Lysmor 有天然落点 —— 预合成「嗯 / 我看看 / 稍等」3-5 条常驻音频，`tool-call-delta` 一出现就播，把 #8 的「整轮静音」变成「有反馈的等待」。

---

## 5. 2noise/ChatTTS

**repo**：https://github.com/2noise/ChatTTS

### ① 它到底怎么处理延迟

ChatTTS 是「GPT 生成语音 token → DVAE/Vocos 解码」，流式在 token 批层。默认参数（`ChatTTS/core.py#L197-L208`）：

```python
stream_batch = 24          # 每 24 个 token 解一次
stream_speed = 12000       # 每次最多吐 12000 采样（24k → 0.5s）
pass_first_n_batches = 2   # 前 2 批直接丢，不出声
```

流式循环（`core.py#L460-L508`）：`pass_batch_count <= pass_first_n_batches` 时 `continue`（**丢弃前两批**），之后每次切 `[length, length+12000)` 采样 yield；最后把剩余补齐并按能量过滤静音列（`#L505-L508`）。也就是说：**第一批音频要等到第 3 个 batch 才出现**。这是一个明确的「用首音换稳定」的取舍。

### ② 可借鉴之处

- **反面教材价值最高**：它承认前两批解码不稳定（GPT 起始 token 抖动），所以宁可不播。Lysmor 的 `SPEECH_GRACE_MS=700` 是同一类判断，但**方向反了**：ChatTTS 是「先算再丢」，Lysmor 是「先等再算」。
- `stream_speed` 这个「按采样数切片」的写法（而不是按句）可以让播放端拿到的块大小恒定，便于 WebAudio 排程。
- 固定 `stream_batch` 让每块解码开销可预测，方便做背压。

### ③ 不能照搬的原因

- **许可证最硬**：代码 **AGPLv3+**，权重 **CC BY-NC 4.0**（README 的 Licenses 段；`LICENSE` 为 AGPLv3）。AGPL + 非商用，Lysmor 不能碰代码，也不能用权重。
- 开源版是 4 万小时**未 SFT** 的 base 模型，音质/稳定性不如宣传；中文可用但韵律一般。
- 丢前 2 批 = 首音必然多等 2 个 batch，与 Lysmor 的目标相反。

### ④ 对 Lysmor 的启示

- **不要用「丢弃」换稳定，要用「重叠」换稳定**：ChatTTS 丢前 2 批 ≈ 丢 0.2-0.5s 音频；Lysmor 若担心首块破音，正确做法是让 MiMo 多给 1 句上下文（首块 8 字但请求里带前一句尾部），而不是多等 700ms。
- **`stream_speed=12000` 的恒定切片**可映射到 `/voice/stream` 的 SSE 帧大小：每帧 0.25-0.5s 音频（24k×2B → 12-24KB），既不会小包过多，也不会一次憋 2s。

---

## 6. rany2/edge-tts

**repo**：https://github.com/rany2/edge-tts

### ① 它到底怎么处理延迟

这是「微软 Edge 在线 TTS 的 WebSocket 客户端」，延迟机制几乎全在协议层：

- **文本按 4096 字节切块**，不是按句：`split_text_by_byte_length(..., 4096, ...)`（`src/edge_tts/communicate.py#L122-L126`）。这是单条 SSML 消息的上限，属于「防超时/防超大包」，**没有语义**。
- **每块顺序开一次 WebSocket**：`for ... in self.texts:` 内层 `async with session.ws_connect(...)`（`#L261-L280`、`#L391-L401`），一块播完再发下一块。
- **收到二进制帧立刻 yield**，不攒句、不等 `turn.end`（`#L314-L354`）；`turn.end` 只用来结束这一块（`#L306-L311`）。
- **重试只补「零产出」的块**：`if yielded or retries >= self.max_retries: raise`，即这一块只要已经吐过音频就绝不重试，避免重复出声（`#L407-L413`）。

取消语义：`stream()` 只允许调用一次（`#L386-L388`）；退出 `async with` 即关 WebSocket（`#L261-L280`），上游随之断开；没有显式的「停止播放」API，靠消费方停止迭代。

### ② 可借鉴之处

- **「零产出才重试」的幂等规则**：非常适合 Lysmor 的 `/voice/stream` SSE 重连 —— 已经播过的句子不再重发。
- **逐帧 flush，不等整轮结束**：这是「边收边播」的最小实现，证明「首音」可以做到「第一帧到达即播」。
- **单请求字节上限**：防止一条超长文本把首包拖死，思路可借（Lysmor 可给单次 `/voice/stream` 设「最多 N 字 / 最多 M 秒」）。

### ③ 不能照搬的原因

- **许可证**：`src/edge_tts/srt.py` 是 MIT，**其余全部 LGPLv3**（`LICENSE#L1-L2`）。LGPL 动态链接尚可，但把代码抄进插件不行。
- **依赖微软在线服务**：ToS、可用性、隐私（文本出境）都不适合一个常驻的中文伴聊产品；而且它给的是 mp3 48kbps 24k，不是 pcm16，链路要重写。
- **按字节切分对中文不友好**：4096 字节 ≈ 1365 个汉字，一块能播 4 分钟，首音根本救不了；它的低延迟来自「服务端边合成边推流」，不是切分。

### ④ 对 Lysmor 的启示

- **4096 字节这个数字提醒**：真正的语义切分必须自己做，协议层的字节上限不是切句策略；Lysmor 的 `createSpeechSplitter` 方向是对的，只是阈值偏大（12 字 + 700ms）。
- **「已播不重发」要写进状态机**：给每个 chunk 一个 `(turnId, sentenceId, offsetBytes)`，重连时从 offset 续，不要重发整句（对齐 edge-tts 的 `yielded` 标志）。
- **取消靠「停止迭代」而不是「发停止命令」**：客户端 `AbortController.abort()` SSE + 清空未播队列，插件侧在 `req.on('close')` 停掉对 MiMo 的请求 —— 与 Kokoro 的 `is_disconnected` 检查是同一件事。

---

## 横向对照表

| 项目 | 路线 | 关键机制 | 首音/首字策略 | 打断/取消语义 | 证据级别 |
|---|---|---|---|---|---|
| piper | 端侧 ONNX，encoder/decoder 拆分 | encoder 每句一次，decoder 分块；首块 32 帧、后续按「剩余可播×0.5」自适应（24-256 帧），块间 12 帧上下文 | 首块 32 帧≈0.37s 音频；**句内**首音，仍需整句音素化 | 无显式取消；生成器停止即停；`--output-raw` 逐块 flush | 源码 + 官方 docs 确认机制；无实测数字 |
| Kokoro-FastAPI | 自托管 HTTP/WS，OpenAI 兼容 | 句→从句(`，、；：`)→词三级切分；175/250/450 token 双阈值打包；增量 mux | **不为首音优化**（为长文吞吐）；README 自报 GPU@400≈300ms、CPU 老 i7≈3.5s、M3 Pro≈<1s，并称块越小语调瑕疵越多 | 每 chunk 前查 `is_disconnected` + `aclosing`；`X-Accel-Buffering: no` | 源码确认机制；数字为 README 声称 |
| CosyVoice | 自托管 0.5B，token 级流式 | 25Hz token；首块 `2×frame_rate`(=50 token≈2s)、上限 4×、重叠 20 token；块长 ×2 几何增长；消费后砍 hop 留 overlap | 首块≈2s 音频（工业里算激进）；文本仍是**句级**喂入 | 无显式打断；按 uuid 维护 token 缓冲，停迭代即停 | 源码确认 hop/overlap；150ms 为 README 声称 |
| Orpheus-TTS | Llama-3B + SNAC，真 token 级 | vLLM 逐 token 入队；攒 28 token 起播，之后每 7 token 一块（≈80ms）；只取 2048:4096 窗口 | 首块≈0.34s 音频；README 称 ~200ms、输入流式可到 ~100ms | 无显式取消；队列 + 线程，丢缓冲即断 | 源码确认门限；数字为 README 声称；跳帧为 README 自认 |
| ChatTTS | GPT + DVAE/Vocos | `stream_batch=24` token/批；`stream_speed=12000` 采样/次；`pass_first_n_batches=2` 丢前两批 | 第 3 批才出声（**故意延后换稳定**） | 无显式取消；生成器停止即停 | 源码确认；许可 README 确认 |
| edge-tts | 微软在线服务 WS 客户端 | 文本按 4096 **字节**切块，逐块开 WS；收到二进制帧即 yield；只对零产出块重试 | 首音 = 服务端首帧到达（不攒句）；切分无语义 | `stream()` 只能一次；退出 `async with` 关 WS；无停止播放 API | 源码确认；无延迟数字 |

## 三条跨项目结论（可直接落到 Lysmor）

1. **首块就该单独小，后续块放大**：piper 32→256 帧、CosyVoice 50→100 token、Orpheus 28 token 起播，三个独立实现都这么做。Lysmor 现在是「首块 12 字 + 之后每句同长」，缺的是**后续放大**，不是首块再砍。
2. **首音 = TTFB + 攒够首块 + 客户端起播延迟**，三段都要打点。三家给出的首块量级集中在 **0.3-0.4s 音频**（CosyVoice 的 2s 是例外，因为它要保真）；中文换算后 **6-8 字**是下限，12 字不是错，错在 700ms grace + 400ms 轮询 + 整轮工具静音。
3. **取消的正确语义是「停迭代 + 保已播偏移」**：Kokoro 每 chunk 查断连、edge-tts 只补零产出、CosyVoice 砍 hop 留 overlap —— 三者合起来就是 Lysmor 该有的 `abort + offset 续播 + 不重发`。

## 明确未核实 / 未纳入

- 各项目**中文音质**、MiMo 与它们的音色可比性：无一手听测，未写结论。
- CosyVoice 150ms / Orpheus 200ms·100ms / Kokoro 首 token 数字：均为 README 自报，未复现。
- Orpheus 多语种是否含中文、CosyVoice / fish 等权重许可：未核实，未据此下判断。
- fish-speech、GPT-SoVITS、index-tts、k2-fsa：未取得首音级一手证据，**未纳入**（不写猜测）。