# M7 设计基线：三项提高项落地（2026-12-18）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)；位于 research/ 的 canonical 例外（仅 M7 三项）

> 假设：基线 commit `8449ebc`（M6 + addressee WP-A/B/C 已验收）；本机没有 WeSpeaker 模型文件、onnxruntime、librosa（code/lab/voice/models 为空，Python 只有 numpy/soundfile/sounddevice），因此 Stage 3 的本地声纹桥只能做可测试的服务/桥接契约，真实 EER/ROC 与模型许可不在本轮验收内，不伪造结果。每阶段独立实现 → 独立审查（代码+设计对照+负控）→ lead 复核 → 提交；未通过不进入下一阶段。

## Stage 1：Barge 说话人门（client.js + config.js + tests）

### 目标与非目标
- 目标：她正在播放 TTS（`SPEECH.isAudible()`）时，若可选声纹 provider 判定当前持续说话的人是旁人（`ownerScore ≤ addressee.speaker.rejectThreshold` 且 `wakeWord !== true`），则不触发播放挂起（suspend）与 commit（停止/清队列/上报打断）；阿澈或无法判定时保持现有 barge 行为。
- 非目标：不改 `src/barge.js` 三段阈值（minVoiceMs 500 / resumeMs 2000 / warmupMs 3000 / backchannelMs 400）；不改非播放期 VAD/ASR；不新增模型权重；不做每帧 ONNX 推理。

### 配置（config.js）
- 新增 `addressee.bargeGate.enabled`（默认 true；bool 归一/BOOL_PATHS）。门控仅在存在 provider 且 enabled=true 时生效；无 provider/关闭 → 与旧路径完全一致。
- 复用 `addressee.speaker.rejectThreshold`（0.45）与 `addressee.speaker.probeTimeoutMs`（150；barge 探测预算同值）。不再加新数值配置（除 enabled）。

### 客户端数据流（client.js `createWorkletVadEngine`，可提取纯 helper 供 VM 测试）
- 在 onMessage 的播放态 barge 分支中：
  1. 立即 duck：首个有声帧照旧 `onBargeDuck`（duck 是可逆的短时压低，不中断工作；旁人说时不 suspend/commit）。
  2. 采集 voiced PCM：播放态且 voiced 时把当前帧 `data.samples`（actx 采样率，通常 48k）累积进本段 buffer（上限约 4s 样本，避免无限增长）；静音帧（voiced=false）或退出播放时清空 buffer 并复位本段门控状态。
  3. 启动一次探测：当本段累积 voiced 时长（按样本/采样率）首次达到 **300ms** 且本段尚未探测、且 provider 可用（`window.__lysmorSpeaker.probe` 函数，或 Stage 3 的内置 HTTP probeUrl 由后续阶段接入；本阶段先支持 window provider）→ 将 buffer 降采样到 16k 调 `probe(samples16k)`（Promise.race probeTimeoutMs，默认 150ms；异常/超时/非法返回 → gate='unknown'）。每段只探测一次，不每帧探测。
  4. 事件门控（包装 base barge.frame 的结果）：
     - `duck` → 立即 onBargeDuck。
     - `resume`（短促声音结束）→ 照旧 onBargeResume + barge.reset；丢弃本段 gate 状态/buffer。
     - `suspend` / `commit` 到达时：若 gate 仍 pending → 记下 pendingEvent（若随后还有 commit 覆盖为 commit），暂不调用 onBargeSuspend/onBargeCommit；若 gate='owner'|'unknown' → 立即按原样调用；若 gate='other' → 不调用 suspend/commit，执行取消：若尚未调用过 suspend（只 duck 过）则调用 onBargeResume 恢复音量，`barge.reset()`，并置 `suppressOther=true` 直到出现静音帧（voiced=false）才清除；suppress 期间忽略本段 barge 事件且不再探测。
     - pending 期间 gate 解析为 'other' → 丢弃 pendingEvent，执行上面的取消（onBargeResume 若 ducked + barge.reset + suppressOther=true）；解析为 owner/unknown → 依次应用 pendingEvent（suspend → onBargeSuspend；commit → 若尚未 suspend 则先 onBargeSuspend 再 onBargeCommit？保持 base 语义：base 只有在 suspended 后才会给 commit；若 pending 同时含 suspend 与 commit 则按序调用）。
     - 若在 pending 期间静音导致 base 发出 resume：按原样 onBargeResume + barge.reset，清 pending/gate/buffer。
  5. `wakeWord===true` 覆盖 other → 视为 owner。provider 缺失 / 超时 / 抛错 / 返回非法分数 → unknown → 旧行为（绝不因门控失败而阻止阿澈打断）。
  6. 非播放态：清理 gate 状态；保持原 `barge.reset()`。
- 现有 `createBargeLocal` 与 `src/barge.js` 常量不变。

### 验收测试（tests/barge-gate.test.mjs 或并入 addressee-wiring；注册 tests/index.js）
- VM/源码切片验证：
  a) provider 返回 ownerScore 0.10、wakeWord false，持续 voiced 帧 3s → onBargeDuck 1 次，onBargeSuspend 0 次、onBargeCommit 0 次；静音后 onBargeResume 1 次，随后再说话会重新探测（第二次可不同结果）。
  b) provider 返回 0.90 → 在 500ms 后 suspend、再持续 2s 后 commit（考虑探测延迟，时间推进留余量），与旧行为一致。
  c) provider 缺失 / 抛错 / 永不 resolve（超时）→ 仍 suspend/commit（旧行为）。
  d) provider 返回 0.10 但 wakeWord true → 仍 suspend/commit。
  e) addressee.bargeGate.enabled=false → 不调用 provider，仍 suspend/commit。
  f) 旁人说（other）之后阿澈紧接着说（静音后新段，provider 0.9）→ 新段正常 suspend/commit。
  g) 非播放态 provider 不被调用；关闭/清理不泄漏定时器。
- 回归：全量 node --test tests/（当前基线 908 tests / 907 pass / 1 skip / 0 fail）；barge.test.mjs、m5-wiring、playback-client、addressee* 全绿。
- 负控：a) 去掉 other 判定（始终按 owner）→ a) 用例必红；b) 把 timeout/异常当 other → c) 用例必红；c) 关闭 enabled 检查 → e) 必红。恢复后 sha 一致。

## Stage 2：H-4 长回复朗读上限（voice.speakMaxChars）

### 默认与配置
- 新增 `voice.speakMaxChars`：默认 **800**，整数范围 0..20000；0 = 不限制（旧行为）。`voice.tts.maxChars`（400，单块 TTS 合成上限）不变。
- 语义：每个 W 线 turn 实际送入 TTS 队列的朗读文本总量上限 800 字符（`sanitizeForSpeech` 之后的字符数，按 Unicode 码点计更佳）；超过时在不超过剩余预算的最后一句末标点（。！？!?；;…\n）处截断，无句末标点则硬截断到剩余预算；**不追加任何合成语音**（不违反单脑/不编造她的话）；T 线（lane='talk'）回答不受该上限约束（保持短答完整）；writeback/rememberedText 仍使用 vis 的完整 final 文本（写回不截断）；被截断信息可记入队列/事件诊断（只含字符数，不含正文），不进入语音事件正文。
- 实时读配置：每轮开始/入队时读当前 config（改动下一轮生效）；非法值归一（NUM_RANGES）。
- 新纯模块 `src/speech/speakcap.js`：`capSpeechText(text, maxChars)` → `{ text, truncated, originalChars, spokenChars }`（maxChars<=0/非数 → 不截断；按码点计；句末标点优先；不拆 surrogate pair；不改入参）；`remainingSpeechBudget(maxChars, spokenChars)` 或等价 helper。供 index 使用与单测。

### index.js 数据流（W 线流式 + 轮末 final）
- 每个 W turn 维护已入队朗读字符计数（或复用 queuedBySession/sentenceSeqByTurn 结构）：`streamSpeech` 的 `pushSentences` 与轮末 final 的 `splitForSpeech`→入队路径都要经过预算：累计已入队字符 + 新句子字符 ≤ 上限；若某句超出剩余预算，用 `capSpeechText` 截断到剩余预算（若剩余为 0 则不再入队该句/后续句）；截断后句子入队并结束本轮朗读预算。流式先念过的句子计入该轮预算；工具轮 commentary 流式已念也计入（口径：每轮朗读总量上限）；轮末 final 若预算已用尽则不重复朗读 final（写回仍完整 final）。
- 轮末 final 路径：`sanitizeForSpeech` 后应用预算（若尚未超）再 split；注意现有 streamSpeech 已把整段流式念过且无工具时，`spokeTurns` 防止轮末重念——保持不变；截断只在入队侧，不改变 vis/rememberedText/outbox。
- T 线 `queueSpeak(... lane:'talk')` 调用点不走该预算（不改 lane talk 行为）。ack 不入 TTS。
- 诊断：队列 item 可附 `truncated:true`（可选，不强制）；如需事件仅 `speech/truncated {turn, originalChars, spokenChars}` 无正文（可选，测试可断言）。

### 验收测试（tests/speak-cap.test.mjs + 现有 speech-wiring/m2 测试）
- 纯模块：≤上限不变；>上限在句末截断；无标点硬截；maxChars=0 不限；多字节/emoji 不拆坏；originalChars 正确。
- 接线（harness 真 apply + 捕获 /voice/queue 或 queueSpeak）：completed final 长文本（如 2000 字）→ 入队总朗读字符 ≤800 且文本是前缀、在句末；写回 rememberedText/outbox 仍含完整 final 末尾标记；短文本不变；`voice.speakMaxChars=0` → 全量入队；流式 chunk + final 总预算 ≤800；T 线回答不受限（可测 queue lane talk 文本完整）。
- 回归：全量 node --test tests/；既有 speech-wiring/playback-client/say-wiring 等若因新默认 800 失败，核对是否长文本用例：仅按新契约做最小适配（不放松其它断言），在报告列出。
- 负控：a) 去掉预算截断 → 长文本用例必红；b) 把截断同时作用于写回 → 写回完整用例必红；c) 把 T 线也套预算 → T 线用例必红。恢复 sha 一致。

## Stage 3：本地声纹 provider 桥（HTTP 侧车契约）

### 配置
- `addressee.speaker.provider`：'none' | 'http'，默认 'none'；`addressee.speaker.serviceUrl` 默认 ''；`addressee.speaker.serviceToken` 默认 ''；`addressee.speaker.serviceTimeoutMs` 默认 800（100..5000，整数）。`probeTimeoutMs`（客户端等待，默认 150）与 `enabled` 沿用。
- 新增 config 归一/BOOL/字符串清理与测试；配置 API 脱敏不得泄漏 serviceToken（/config 的响应里 token 字段脱敏为 *** 或沿用现有 secret 规则，核对 config 脱敏逻辑）。

### 插件端点（index.js）
- 新增 `POST /__lysmor-companion/voice/speaker/probe`（guardRoute 同其它 voice 路由）：请求 JSON `{ session, audio }`，audio 为 base64 WAV（16k mono）。校验：method POST；session 必须已绑定且活跃（复用现有 isActiveSession/绑定校验，未绑定 400/503 同现有口径）；audio 必须是字符串、长度上限（base64 ≤ 3MB，解码后约 ≤2MB；超限 413/400）；JSON 解析失败 400。
- 判定：config.addressee.enabled!==false && config.addressee.speaker.enabled!==false && provider==='http' && serviceUrl 是合法 http(s) URL；否则返回 200 `{ok:false, code:'E_SPEAKER_UNAVAILABLE'}`（客户端回退 null，不报错）。不向未授权地址发请求（仅 http/https；空/非法 → unavailable）。
- 代理：POST serviceUrl，content-type application/json，body `{audio, sampleRate:16000}`；若有 serviceToken 加 `authorization: Bearer <token>`；AbortController 超时 serviceTimeoutMs；读取 JSON；接受 `{ok:true, score: 0..1}` 或 `{ok:true, ownerScore:0..1}`；非 2xx / 超时 / 非法 JSON / 越界 → 200 `{ok:false, code:'E_SPEAKER_UNAVAILABLE'}`；成功 → 200 `{ok:true, ownerScore: score}`。响应/日志不得回显 audio 或 token。
- /voice/status 的 addressee.speaker 增加 `provider` 与 `probeUrl`（仅 provider==='http' && enabled 时给插件端点路径；不给 serviceUrl/token）。客户端 startVad 读 probeUrl 并传给 createWorkletVadEngine；collectAddresseeEvidence：window.__lysmorSpeaker.probe 优先；否则若 opts.probeUrl 存在 → 用内置 HTTP probe：把 samples16k encodeWav→base64 POST 到 probeUrl（同源路径），timeout probeTimeoutMs；成功 ok+ownerScore 有限 → {ownerScore, wakeWord:false}；失败/超时/非法 → null/false；绝不 throw。barge gate（Stage 1）的 provider 也复用同一探测入口（若 Stage 3 在 Stage 1 之后，可把 barge 的 provider 调用统一到 collect helper 或保持 window provider + probeUrl 两路；在 Stage 3 实现时统一）。
- 本地侧车脚本 `code/lab/voice/speaker_service.py`（Python 标准库 http.server + 现有 speaker_lib）：GET /health → {ok:true, available:bool, reason?}；POST /verify 接收 {audio}（base64 WAV），写临时 wav → SpeakerEncoder.embed_wav → 与 people/voices.npz 中登记为 owner 的向量（或所有已登记向量取 owner）算 cosine → 返回 {ok:true, score}；依赖缺失/模型/登记不存在时优雅返回 {ok:false, code:'E_SPEAKER_UNAVAILABLE', error}（/health 报 available:false, reason）。**本机缺 models/wespeaker_resnet34.onnx、onnxruntime、librosa，脚本无法真跑模型；只能语法检查/缺依赖降级测试，不得宣称已实测 EER/ROC**；文档写清安装与启动命令及许可由接入方核实。
- 测试（tests/speaker-bridge.test.mjs）：harness 真 HTTP + 假侧车 Node http server：合法 score → 端点返回 ownerScore；侧车 500/超时/非法 JSON/分数越界 → ok:false；provider none/缺 serviceUrl → ok:false 且不发起外部请求；未绑定 session 拒绝；超大 audio 拒绝；token 头正确且响应不泄漏 token/audio；/voice/status 返回 probeUrl/provider 不泄漏 serviceUrl/token；客户端 VM 内置 HTTP probe（stub fetch）成功/失败/超时回退；external window provider 优先。Python 脚本做 py_compile 与缺依赖运行（用系统 Python311 或 bundled）确认返回优雅错误（不要求模型）。
- 负控：a) 删除 provider http 分支 → 成功用例红；b) 不校验 score 范围/超时 → 非法/超时用例红；c) 客户端 probe 失败不回落 null 或抛错 → VM 用例红。恢复 sha 一致。

## 阶段门禁（每阶段完成后由独立审查者执行）
1. 设计对照：逐条核对上述输入→判定→输出→失败降级、配置项、非目标是否被遵守；指出偏差。
2. 证据复核：亲自跑定向 + 全量 node --test tests/；核对 lib（lead 重建后）src↔lib 41/41；负控至少 1-2 组真做并恢复 sha；不接受自述。
3. 产出 `docs/review/2026-12-18-m7-stageN-review.md`（pass / needs_revision + 问题分级）；needs_revision 由 lead 返工后再审，pass 后才进入下一阶段。
4. lead 在每阶段 pass 后更新方案文档对应“未做项/已落地”、更新 v4-progress 台账、重建 lib、提交（可每阶段一提交）并 push。

## 明确未做/非目标（贯穿 M7）
- 真实设备外放/耳机 AEC、真实声纹 EER/ROC、真实麦克风旁聊 A/B、真实 TTS 打断与真实宿主 T 线/O4 端到端；模型权重不捆绑；在线 diarization/声学 KWS；pending-turn 合并；多页并发；awaitingReply 答“好”语义改造；configMeta UI 分组（除非后续另开阶段）。
## 落地状态（2026-12-18 收口）
- **Stage 1 Barge 说话人门：PASS，commit 96abe92。** 审查 docs/review/2026-12-18-m7-stage1-review.md（needs_revision：H1 异步 /config 卡死、H2 失败路径忽略 disabled、M1 拉整份 /config、M2 other 提前 resume、M3 测试缺口）→ 返工 → docs/review/2026-12-18-m7-stage1-rereview.md（最终 PASS；独立探针 99/99；负控 n1/n2/n3 真红并恢复）。全量 927 tests / 926 pass / 1 skip / 0 fail；barge-gate 17/17。
- **Stage 2 H-4 长回复朗读上限：PASS，commit fc31589。** 审查 docs/review/2026-12-18-m7-stage2-review.md（needs_revision：M1 turn=null 孤儿流预算绕过/残留、L1 布尔强转 0/1、L2 metrics 清理过粗）→ 返工 → docs/review/2026-12-18-m7-stage2-rereview.md（PASS；probe-w 66/66、probe-talk 8/8、追加 45/45；负控真红并恢复）。全量 945 tests / 944 pass / 1 skip / 0 fail。
- **Stage 3 本地声纹 provider 桥：PASS（两轮审查），最终全量 964 tests / 963 pass / 1 skip / 0 fail。** 审查 docs/review/2026-12-18-m7-stage3-review.md（needs_revision：S3-01 High 控制字符绕过 probeUrl 同源校验；S3-02 chunked 超限 ECONNRESET；S3-03 Python 413 不稳定；S3-04 上游响应无界缓冲；S3-05~S3-09 Low）→ 返工 → docs/review/2026-12-18-m7-stage3-rereview.md（PASS：S3-01~S3-09 全部关闭；定向 146/146；全量 964/963/1/0；负控 4 组真红并恢复）。
- **Stage 3 交付物**：src/config.js（addressee.speaker provider/serviceUrl/serviceToken/serviceTimeoutMs 默认/归一/脱敏 fixes）、src/index.js（POST /__lysmor-companion/voice/speaker/probe 代理端点：readProbeBody 排空超限 413、流式 64KB 上游上限、编码/重定向/超时/score 校验、会话绑定、敏感不回显；/voice/status 仅下发 provider/probeUrl）、src/client.js（isValidSameOriginProbePath 拒绝 C0/反斜杠并校验 origin；probeSpeakerViaHttp 失败/超时回 null；collectAddresseeEvidence 与 barge gate 统一 window provider 优先、HTTP probeUrl 回退；provider 必须 http）、code/lab/voice/speaker_service.py（Python 标准库侧车：/health、/verify、缺依赖/模型/登记优雅降级、owner-only、drain 超限 413、loopback host 校验、非 GET/POST 405 JSON、临时 wav 删除）、tests/speaker-bridge.test.mjs（含真实 socket 413/流式上限）、tests/speaker-service-python.test.mjs（Python 自动化：py_compile、host 拒绝、启动/health/verify/超限 413/405/退出清理）。
- **Stage 3 非阻塞残余 Low（审查复核记录，未阻塞 pass）**：S3-R1 >16MB Content-Length 硬上限分支立即 413 在真实 socket 可能 ECONNRESET（4MB–16MB 与 chunked 正常 413）；S3-R2 --host ::1 校验通过但 Python ThreadingHTTPServer AF_INET 绑定抛 gaierror（不监听、无暴露）；S3-R3 Python drain 无单连接超时（慢客户端占 daemon 线程）；S3-R4 无 getReader 回退环境；S3-R5 collect 内部 helper 不校验 provider（生产路径 startVad 已校验）。
- **内存口径（实测/未实测分开）**：默认 provider='none'，不启动侧车、不加载模型，额外常驻内存 0 MB。实测降级模式侧车（Python311 启动 speaker_service.py --port 29177，缺 onnxruntime/librosa/模型，/health available:false reason missing_dependency:librosa）Working Set 23.8 MB / Private 13.7 MB，随后已关闭无残留。**模型加载后的常驻内存、真实声纹打分、EER/ROC 未在本机实测**（本机无 models/wespeaker_resnet34.onnx、onnxruntime、librosa），不能把 23.8 MB 当作加载模型后的内存，也不能宣称已实测识别准确率；模型/权重许可由部署方核实。
- **Stage 3 部署说明**：pip install onnxruntime librosa soundfile；模型放 code/lab/voice/models/wespeaker_resnet34.onnx；登记 people/voices.npz + people.json（至少一个 role=owner）；启动 python code/lab/voice/speaker_service.py --host 127.0.0.1 --port 8765；插件配置 addressee.speaker.provider='http'、serviceUrl='http://127.0.0.1:8765/verify'、按需 serviceToken。

## 2026-12-18 真实模型本地安装与内存实测（补充）
- 环境：Python 3.11.9；pip 安装 onnxruntime 1.32.0、librosa 0.11.0（自动安装 numba/llvmlite/scipy/scikit-learn 等）；soundfile 已有。模型采用官方 Wespeaker/wespeaker-voxceleb-resnet34 的 voxceleb_resnet34.onnx（Apache-2.0，25.3MB，SHA256 9FEA6516…E056A1），放 code/lab/voice/models/wespeaker_resnet34.onnx（本地文件不提交；models/ 与 people/ 已加入 .gitignore）。
- 模型兼容性：ONNX 输入 feats [B,T,80]、输出 embs [B,256]；SpeakerEncoder 真跑通（合成 3s 音频得到 256 维归一化向量）。
- 真实侧车实测（临时目录中放合成 owner 登记 + 合成音频，仅验证内存/延迟，不代表真人识别准确率；测完临时目录与登记已删除）：不打任何环境变量、使用补丁后的默认配置：
  - 仅启动：WorkingSet 23.7MB / Private 13.7MB；
  - /health（导入 speaker_lib/librosa/onnxruntime）后：WorkingSet 54.2MB / Private 35.6MB；
  - 首次 /verify（加载 ONNX session）后：WorkingSet 249.9MB / Private 230.5MB，耗时 2106ms；
  - 10 次 /verify 后：WorkingSet 260.9MB / Private 248.6MB / PeakWorkingSet 260.9MB，稳态单次 117–133ms，idle 5s 不变；
  - 未做线程限制前（同机 16 核）：首次 verify 后 WorkingSet 255.3MB / Private 1198.2MB，8 次后 WorkingSet 265.4MB / Private 1215.2MB，稳态约 237ms；仅 import numpy 私有提交即约 498MB。
- 优化落地：speaker_service.py 顶部默认 OPENBLAS_NUM_THREADS/OMP_NUM_THREADS/MKL_NUM_THREADS/NUMBA_NUM_THREADS=1（可用环境变量覆盖）；speaker_lib.py SessionOptions 默认 intra_op_num_threads=1（LYSMOR_SPEAKER_ORT_THREADS 可覆盖）/inter_op_num_threads=1。私有提交从约 1.2GB 降到约 250MB，稳态延迟从约 237ms 降到约 120ms。
- 默认配置 addressee.speaker.provider='none' 时仍不启动侧车、不加载模型，额外常驻 0MB；只有启用侧车后才占用上述内存。
- 仍未实测：真人语音 EER/ROC、跨设备/外放/耳机 AEC、真实麦克风旁聊与打断端到端；模型权重许可 Apache-2.0（由部署方自行核实）。
