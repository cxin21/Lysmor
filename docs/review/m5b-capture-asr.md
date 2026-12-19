# M5 采集/ASR 返工复审报告（F1–F4 与 Lows）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查日期：2026-12-17
- 审查对象：`dsh-plugin/lysmor-companion` 的 `src/speech/asr.js`、`src/audio/capture.js`、`src/client.js`、`src/host/middleware.js`、`src/index.js`、`lib/` 及 `tests/m5-asr.test.mjs`、`tests/m5-wiring.test.mjs`、`tests/auth-guard.test.mjs`。
- 上轮报告：`docs/review/m5-capture-asr.md`（needs_revision：F1 Blocker、F2 High、F3/F4 Medium、Low F6–F10、F11 pending-turn deferred）。
- 约束遵守：未修改 `src/`、`tests/`、其他 `docs/`；仅做了一次临时变异并在测试结束后逐字节恢复（SHA-256 校验见 §4）；未提交 git；未留下临时文件（探针脚本位于系统临时目录，未入库）。本轮只新增本报告。

## 结论：**pass（可在推送前关账，带非阻塞残余与 deferred 清单）**

上轮 F1/F2/F3/F4 与本轮点名的全部 Low 均已真实关闭：默认参数的 reopen 窗口完整生效；Worklet PCM 不再累积空闲静音；`WORKLET_SOURCE` 两侧逐字符一致且带 `samples` 可在全局 VM 执行；preview/final 限流分桶且客户端带 query+header、中文错误提示；同值 requestId 幂等丢弃、LRU 1024 不再被 201 个 session 干扰、raw >12MB 返回 413、504 带全协议字段、`asr.decode` 0ms 可查。现有测试全绿；变异负控按预期变红并已逐字节恢复。

非阻塞残余：F2 的 final WAV 含收尾静音，独立实测 2.432s（比粗略口径“≈1–2.3s”高 0.132s，系 1200ms 收段等待 + 128ms 帧量化，非空闲累积）；LRU 到 1024 容量边界淘汰时仍会丢失被淘汰 session 的水位；F4 的桶归属读 query/header 而非 `body.isFinal`；F5 的 endpoint/tracker 内联副本仍靠测试而非单一来源；pending-turn 1.5s 合并、真实浏览器与真实 MiMo 网络仍 deferred。均不构成本轮返工阻塞项，见 §6。

## 1. 测试与 lib↔src 一致性

| 运行（cwd=`dsh-plugin/lysmor-companion`） | 结果 |
|---|---|
| `node --test tests/m5-asr.test.mjs tests/m5-wiring.test.mjs tests/auth-guard.test.mjs` | **tests 82 / pass 82 / fail 0 / skipped 0**，exit 0（31+27+24） |
| `node --test tests/`（全量） | **tests 794 / pass 793 / fail 0 / skipped 1 / cancelled 0**，exit 0，duration≈50.4s；唯一 skip 为 `集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）`（未设环境变量，非 M5） |
| 变异恢复后复跑上述三个聚焦文件 | **tests 82 / pass 82 / fail 0**，exit 0 |

- `src/` 与 `lib/` 递归比对：`srcFiles=39`、`libFiles=39`、`diffs=0`（所有同名文件 SHA-256 完全相同，无单边文件）。行数：`index.js=5589`、`client.js=4591`、`speech/asr.js=447`、`audio/capture.js=252`、`host/middleware.js=338`，与交接一致。
- 关键文件 SHA-256（src 与 lib 相同，均为小写）：
  - `index.js`: `24b9314b83aa70237ebafdba374917e8d7539f1df07968576d2dfd516cad37ba`
  - `client.js`: `24b7803263e550f3518e212b4eb148f25252f4867cc98d35b6551fe7c13e520a`
  - `speech/asr.js`: `43986cacf42575cbaaaecc37b19ceb83422c1c8e3ef6db2ee00b291ec2d3c6ae`
  - `audio/capture.js`: `e3377989a4efaa00c06f0dd52189c889c56ef43cd244f37fcc748ba424d0ca4c`
  - `host/middleware.js`: `3c7ac6e575401d47efff480ce07efabdacd19db65d96c59e7350a3d5f17bc3da`
  - `voice.js`: `7b756924e9a6dfac550a9d1d56c2ecc11ab9646fec3b3375548a65c4f1065e2a`
  - `config.js`: `47810db3cca414f7ffd8e2ac5a54b4442a4ab5b0021b96f635c55fd719d24722`
- 实现声称的 794 tests / 793 pass / 1 skip 与独立全量结果一致。

## 2. 关闭表

| 编号 | 上轮级别/问题 | 本轮独立证据 | 判定 |
|---|---|---|---|
| **F1** | Blocker：默认 reopen 窗口仅约 300ms，preview 后 600–750ms 再发声被切段、无 reopen | 纯模块默认参数 600ms/750ms 均 `preview → reopen`、`segments=1, reopens=1`，收尾静音 1199ms 无 final、1200ms 才 1 个 final；客户端内联引擎同输入同结果，`reqs=[asr-1(preview), asr-3(preview), asr-4(final)]`，仅 1 个 final 请求、仅 1 次 `deliverText`；停 300/600ms 不切段；`previewEnabled=false` 仍 700ms final；边界 1599ms 可 reopen、1600ms final+新段。详见 §3.1 | **关闭** |
| **F2** | High：Worklet PCM collector 从通话起累积空闲静音；10.24s 空闲+1.024s 语音 → WAV 11.904s/12.16s | 客户端 VM：先 80 帧空闲静音（10.24s，0 请求），再 8 帧语音（1.024s）+静音到 final：preview WAV **1.664s**、final WAV **2.432s**（非 12s），首段 2 个请求；再空闲 2.56s 后第二段 0.512s 语音，final WAV **1.92s**，不累积（`< 首段 final`）。详见 §3.2 与 §6 O-1 | **关闭（带残余注记）** |
| **F3** | Medium：`src/audio/capture.js` 的 `WORKLET_SOURCE` 与 `client.js` 内联字符串漂移 | 内联字符串与模块导出逐字符相等（true，1321 chars）；两者分别在无 window/document 的全局 VM 以 `AudioWorkletProcessor`/`registerProcessor`/`sampleRate=48000` 执行，均注册 `lysmor-rms-processor`，48×128 帧后回传 1 条，keys `['frames','rms','samples']`、frames=6144、rms=0.25、samples 长度 6144、sample0=0.25，`process` 全 true。详见 §3.3 | **关闭** |
| **F4** | Medium：preview 开启后 10/min 固定限流误伤 final、429 英文提示 | 守卫：query `preview=1` 与仅 header `x-lysmor-asr-kind: preview` 各自/共享 preview 桶 30 次 200、第 31 次 429 `RATE_LIMITED`；preview 耗尽后 final 仍 10 次 200、第 11 次 429。真 apply 路由同样 30 preview 200 / 31 429 且 final 10/11 不受影响；客户端 fetch 带 `&preview=1` 与 `x-lysmor-asr-kind` preview/final；VM 下 429→「太快了，慢一点」、504→「听不清，再说一次」，无英文泄漏、不 `deliverText`。详见 §3.4 | **关闭** |
| F5 | Low：两套内联纯逻辑重复、无漂移守卫 | `WORKLET_SOURCE` 逐字符一致已有测试与独立探针；endpoint/tracker 等仍为 `src/speech/asr.js` 与 `client.js` 内联双份（本轮新增双侧默认 reopen 用例并通过）。属非阻塞残余，见 §6 O-4 | **部分缓解（非阻塞残余）** |
| F6 | Low：同值 requestId 重放被重新接受并再调上游 | 纯 tracker：`accept('asr-3')=true`，再次 `'asr-3'`/`3` 均 false，旧 `'asr-2'` false，`'asr-4'` true 后重复 false。真 apply：`asr-2`→200 正常；旧 `asr-1`→`dropped:true,text:'',latencyMs:0`；重放 `asr-2`→`dropped:true,text:''` 且 upstream 不增；`asr-3` 新值正常；数字 9 接受、重复 9 dropped。 | **关闭** |
| F7 | Low：asrTrackers 上限 200 为 FIFO 淘汰、重置水位 | 201 session 后 s0 旧 `asr-1` 仍 `dropped:true`，upstreamCalls=201 不再增；LRU 1024：建 1024 个 session→touch s0→再建 26 个，s0 旧 id 仍 dropped、s27 旧 id 仍 dropped（未被错淘）、仅 s1 被淘汰后旧 `asr-1` 被接受并调用上游 1 次。容量边界淘汰仍会重置 LRU 水位（残余，见 §6 O-2）。 | **关闭（带残余）** |
| F8 | Low：raw body >12MB 返回 502 而非 413 | 真 apply：12MB+16（12582928）字节 raw `audio/wav` → **413** `{ok:false,code:'E_TOO_LARGE',error:'音频过大'}`，upstreamCalls=0。 | **关闭** |
| F9 | Low：S-01 无 `decode_ms` 打点 | 真 apply：`clientMode:'worklet'` 请求后 `/voice/timings` 有 `asr.decode`：`stage.n=1,last=0`，最近记录 `{stage:'asr.decode',ms:0,meta.mode:'worklet'}`；紧随之前的多次非 worklet 请求未增加该 stage 计数（n 仍为 1）；timings JSON 不含识别文本。 | **关闭** |
| F10 | Low：504 缺 `isFinal/requestId/latencyMs` | 真 apply 短预算（env 40ms）+慢上游：preview 504 返回 `{ok:false,code:'E_TIMEOUT_UPSTREAM',error:'听不清，再说一次',isFinal:false,requestId:'asr-1',latencyMs:0}`（实测 52ms）；final 504 返回 `isFinal:true,requestId:'asr-2',latencyMs:0`；两请求均确实发起上游（calls=2），timings 中对应 `meta.ok=false`。 | **关闭** |
| F11 | Low/评估：pending-turn 1.5s 合并 deferred | `mergeTranscript/shouldMerge` 仍只在 `src/speech/asr.js` 与 `client.js` 定义/内联，无生产调用；`client.js:674-675` 注释仍写「pending-turn 1.5s 合并尚未接线……deferred」。F1 修后默认 600–750ms 停顿不再切段，此项仍为 deferred（见 §5）。 | **deferred（保持上轮口径，不作为 M5 阻塞）** |

## 3. 独立探针结果

探针为临时目录中自写脚本，直接 import `src/speech/asr.js`、`src/audio/capture.js`、`src/host/middleware.js`，或驱动真实 `lib/index.js apply` + 假 ctx/假 fetch（未使用测试文件内的断言逻辑）。

### 3.1 F1：默认参数 reopen 窗口（纯模块与客户端内联引擎）

纯模块（`createEndpointMachine({previewEnabled:true})`，默认 `silenceMs=700,previewSilenceMs=400,reopenMs=800`）：

| 场景（毫秒） | 实测事件/统计 | 断言结果 |
|---|---|---|
| 0;T → 400;F → 800;F → 1400;F → 1400;T → 1700;T → 1700;F → 2100;F → 2899;F → 2900;F | 800 发 `preview`；1400 时无 final、再发 T 得 `reopen`；2100 第二个 `preview`；2899 无事件；2900 得 `final`；`segments=1, previews=2, reopens=1, finals=1, discarded=0` | **通过**（preview 后 600ms 再发声，同段） |
| 0;T → 400;F → 800;F → 1550;F → 1550;T → … → 3050;F | 800 `preview`；1550（preview 后 750ms）无 final、发 T 得 `reopen`；2250 第二 `preview`；3049 无 final；3050 `final`；统计同上 | **通过** |
| 停 300ms：0;T → 400;F → 700;F → 700;T → 1500;T → 1500;F → 1900;F → 2699;F → 2700;F | 700 时无 preview/final/reopen，同段继续；1900 才 preview；2699 无 final；2700 final；`segments=1, previews=1, reopens=0, finals=1` | **通过** |
| 停 600ms：0;T → 400;F → 800;F → 1000;F → 1000;T → 1500;T → 1500;F → 1900;F → 2700;F | 800 preview；1000（preview 后 200ms）无 final、发 T 得 `reopen`；1900 再 preview；2700 final；`segments=1, previews=2, reopens=1, finals=1` | **通过** |
| 边界：preview@800 后 1599 再发声；另机 1600 再发声 | 1599：无事件后 T→`[{reopen}]`（`segments=1,reopens=1`）；1600：F 先得 `[{final}]` 并结束段，再 T 开新段（`segments=2,reopens=0,finals=1`） | **通过**（窗口边界合理，无重复 final） |
| `previewEnabled:false`（默认）0;T → 400;F → 800;F → 1099;F → 1100;F | 400/800 无 preview；1099 无 final；1100 得 1 个 `final`；`segments=1, previews=0, reopens=0, finals=1` | **通过**（仍 700ms final） |

客户端内联引擎（取自 `client.js` 的 M5 inline pure + worklet engine 区段在 node:vm 中运行，默认 `previewEnabled:true, previewMinMs=400, reopenMs=800, silenceMs=700, minSpeechMs=350, maxSegmentMs=15000`，每帧 6144 样本）：

- 600ms 停顿：`feed(0,voiced)`、`feed(400,silent)`、`feed(800,silent)` → 1 个 preview 请求（`asr-1,isFinal:false`）；`feed(1400,silent)` 仍仅 1 个请求且 `finals=0`；`feed(1400,voiced)` 后 `reopens=1,segments=1,finals=0`；继续到 1700 停、`feed(2100,silent)` 第 2 个 preview（`asr-3`）；`feed(2899,silent)` 仍 2 个请求；`feed(2900,silent)` 得第 3 个请求 `asr-4,isFinal:true`。最终 `stats={segments:1,previews:2,reopens:1,finals:1,discarded:0}`，`finalRequests=1`，请求序列 `['asr-1'(false),'asr-3'(false),'asr-4'(true)]`；解析全部响应后 `delivered=[{text:'你好世界',turnBefore:7}]` 恰好 1 次。
- 750ms 停顿：`feed(1550,voiced)` 前无 final，后 `reopens=1,segments=1`；3050 时得 final；`stats` 同 600ms 场景，`finalRequests=1`，`reqs=3`。
- 停 300ms：`feed(0,V),400,S,700,S` 无请求、`previews=0`；`feed(700,V)` 无 reopen、`segments=1`；1900 才 preview、2700 final；`stats={segments:1,previews:1,reopens:0,finals:1,discarded:0}`、`finalRequests=1`。
- 停 600ms：`feed(0,V),400,S,800,S` 得 preview；`feed(1000,S)` 无 final；`feed(1000,V)` 后 `reopens=1,segments=1`；1900 第二 preview、2700 final；`stats={segments:1,previews:2,reopens:1,finals:1,discarded:0}`、`finalRequests=1`。
- `previewEnabled:false`：`feed(0,V),400,S,1099,S` 无请求；`feed(1100,S)` 得唯一请求 `asr-1,isFinal:true`；`stats={segments:1,previews:0,reopens:0,finals:1,discarded:0}`。

结论：F1 在纯模块与真实内联引擎两条路径均关闭；600/750ms 再发声不再切段，`previewEnabled=false` 语义不回退。

### 3.2 F2：Worklet PCM 不累积空闲静音

客户端 VM（`previewEnabled:true`，每 128ms 一帧、每帧 6144 样本）：

- 先喂 **80 条静音帧**（10.24s，rms=0.01）：`reqs=0`、`segments=0`（空闲静音不产请求、不进段）。
- 再喂 **8 条语音帧**（1.024s，rms=0.2），随后逐帧静音直到 final：共 **2 个请求**（preview + final），`stats={segments:1,previews:1,reopens:0,finals:1,discarded:0}`。
- 解码两份请求的 base64 WAV（16k 单声道 16bit，时长=(bytes-44)/2/16000）：**preview WAV = 1.664s**，**final WAV = 2.432s**；不是修复前的 11.904s/12.16s。
- 解析 final 响应「第一段」后 `delivered=1`；再空闲 20 帧（2.56s）+ 4 帧语音（0.512s）+静音到 final：本段新增 2 个请求，**第二段 final WAV = 1.92s**，小于首段 final（不累积第一段/空闲样本），`stats={segments:2,previews:2,reopens:0,finals:2,discarded:0}`，`delivered=2`。
- 说明：final 2.432s = 1.024s 语音 + 约 1.408s 收尾静音，来自默认 1200ms 收段等待（`previewSilenceMs + reopenMs`）与 128ms 帧量化，是本段尾部静音而非空闲前导；相对“≈1–2.3s”口径高 0.132s，但远低于 12s 且第二段不增长。见 §6 O-1。
- 额外静态确认：`onMessage` 仅在段处于活动/段起点时把 samples 推入 collector，段起点/旧段结束切换时先结算旧段再 reset 新段（`client.js:742-766`）；空闲帧 `wasActive=false` 且未开始新段时不 push。

### 3.3 F3：`WORKLET_SOURCE` 一致性 + VM 全局执行

- `src/audio/capture.js` 导出 `WORKLET_SOURCE` 长度 1321 chars，不含 `window.`/`document.`。
- VM 读取 `client.js` 的 M5 inline pure 区段后，`m5.WORKLET_SOURCE === capture.WORKLET_SOURCE` 为 **true**；`WORKLET_PROCESSOR_NAME` 相等。
- 模块导出源码在仅含 `AudioWorkletProcessor`（Fake 基类，port.postMessage 收集）、`registerProcessor`、`sampleRate:48000`、`Float32Array/Number/Math` 的全局 VM 中执行：注册名 `lysmor-rms-processor`；实例 `process([[128帧×0.25]])` 调用 48 次全部返回 true；post 1 条，普通对象 keys `['frames','rms','samples']`，`frames=6144`，`rms=0.25`，`samples` 长度 6144 且 `samples[0]=0.25`。
- 用客户端内联字符串重复同一全局 VM：`name=lysmor-rms-processor`、keys 同上、frames=6144、rms=0.25、samplesLen=6144、sample0=0.25、allTrue=true。
- `client.js` 的 engine 区段中 `decodeAudioData` 出现次数 0；包含 `addModule` 与 `new Blob([WORKLET_SOURCE]`；worklet 路径的 `startVad` 保留 `createWorkletVadEngine`、`chooseCaptureMode`、`startLegacy()` 回退；legacy `startRecorder` 区段仍含 `decodeAudioData`、`'content-type': 'audio/wav'`、`blobToWav16k(blob)`。`chooseCaptureMode` 三态：完整能力→`worklet`，若有 `AudioWorkletNode` 无 `audioContext.audioWorklet`→`mediarecorder`，空对象→`mediarecorder`。

### 3.4 F4：限流分桶 + 客户端 fetch + 中文提示

直接 `createRouteGuard`（`src/host/middleware.js`，注入固定时钟）：

| 探针 | 结果 |
|---|---|
| 默认 limits | `asr:{capacity:10,refillPerMin:10}`、`asrPreview:{capacity:30,refillPerMin:30}`、`tts/say:{30,30}` |
| query `?preview=1` 连续 30 次 | 30 次全部 allow；第 31 次 `{allow:false,status:429,code:'RATE_LIMITED',error:'too many requests',retryAfterMs:2000}` |
| 仅 header `x-lysmor-asr-kind: preview` 连续 30 次 | 30 次全部 allow；第 31 次同样 429/RATE_LIMITED/retryAfterMs=2000 |
| preview 桶耗尽后 final（无 preview 标记） | 前 10 次 200；第 11 次 429 `RATE_LIMITED`、retryAfterMs=6000（说明 preview 不挤占 final） |
| query/header 共享 preview 桶 | 15 次 query + 15 次 header（含 `PREVIEW` 大小写）全 allow；下一次无论 query 还是 header 都 429 |
| 桶补充 | preview 耗尽后推进 60s，query preview 恢复 allow |

真 apply 路由 `/__lysmor-companion/voice/asr`（假 ctx + 假 fetch，固定假时钟）：

- 30 次 preview（交替 query `?preview=1` 与 header `x-lysmor-asr-kind:preview`，各自独立 session/requestId）全部 **200**、`isFinal:false`，upstreamCalls=30；第 31 次 preview → **429** `{code:'RATE_LIMITED',error:'too many requests',retryAfterMs:2000}`，upstreamCalls 仍 30。
- 随后 final 连续 10 次（不同 session）全部 **200**、`isFinal:true`，upstreamCalls 升至 40；第 11 次 final → **429** `RATE_LIMITED`、retryAfterMs=6000，upstreamCalls 仍 40。
- 客户端 fetch（`src/client.js:4104-4119` 的 `postAsr`）：`fetch(API.voiceAsr + '?session=' + encodeURIComponent(sid) + (isPrev ? '&preview=1' : ''), { headers: { 'content-type': 'application/json', 'x-lysmor-asr-kind': isPrev ? 'preview' : 'final' }, ... })`；静态探针 `vadHasPreviewQuery=true`、`vadHasPreviewHeader=true`。
- 客户端 VM 错误提示：`postAsr` 返回 `{ok:false,status:429,code:'RATE_LIMITED',error:'too many requests'}` → `markMsg` 收到「太快了，慢一点」，无英文 `too many requests`，`delivered=0`；返回 504 `{ok:false,status:504,code:'E_TIMEOUT_UPSTREAM',error:'听不清，再说一次',isFinal:true,requestId:'asr-1',latencyMs:0}` → 收到「听不清，再说一次」，无英文泄漏，`delivered=0`。

### 3.5 Low 与上轮通过项回归抽查（真 apply 或纯/静态探针）

| 项目 | 独立结果 |
|---|---|
| legacy raw `audio/wav` | 200，`{ok:true,text:'好的',model:'mimo-v2.5-asr',ms:1,isFinal:true,requestId:null,latencyMs:1}`；上游收到 `data:audio/wav;base64,...` |
| JSON dataURL preview | 200，`ok:true,isFinal:false,requestId:'asr-1',latencyMs` 为 number 且 ≥0；上游 data 以 `data:audio/wav;base64,<原b64>` 开头（已剥离/解码再发） |
| JSON 纯 base64 final | 200，`ok:true,isFinal:true,requestId:7`；上游 data 以原 b64 结尾 |
| 旧/同值 requestId dropped 不调 transcribe | 会话 s-req：`asr-2` 接受（text '好的'，upstream+1）；旧 `asr-1` → 200 `dropped:true,text:'',isFinal:true,requestId:'asr-1',latencyMs:0` 且上游不增；同值 `asr-2` → `dropped:true,text:''` 且上游不增；新 `asr-3` 接受（+1）；数字 9 接受、重复 9 dropped（+0）。本组 upstreamDelta=3，只来自 `asr-2`/`asr-3`/数字9 三次新值 |
| 预算 504 `E_TIMEOUT_UPSTREAM` | 见 F10：preview 与 final 均 504，error「听不清，再说一次」，上游 calls=2，metrics 最新 `meta.ok=false` |
| `/voice/status` 的 asr 字段 | 默认 `asr={preview:false,previewMinMs:400,reopenMs:800,mode:'final'}`；覆盖后 `{preview:true,previewMinMs:321,reopenMs:444,mode:'final'}` 且顶层 `mode:'final'` |
| worklet 路径无 `decodeAudioData` | engine 区段 `decodeAudioData` 出现 0 次；legacy `startRecorder` 才有（`decodeAudioData` true、`blobToWav16k` true） |
| MediaRecorder 回退 | `chooseCaptureMode` 无 API/无 audioWorklet→`mediarecorder`；`startVad` 同时含 worklet 分支与 `startLegacy()` 回退；addModule 失败时引擎 reject 并 revokeObjectURL（测试亦覆盖，独立静态确认） |
| 201 session 后水位 | 见 F7：201 个 session 各接受 `asr-2` 后，s0 旧 `asr-1` 仍 dropped，upstreamCalls=201 |
| LRU 1024 | 建 1024 session→touch s0（`asr-3` 刷新）→再建 26 个新 session：s0 旧 `asr-2` dropped（保留）、s27 旧 `asr-1` dropped（保留）、s1 旧 `asr-1` accepted（唯一被淘汰、text '好的'），upstreamDelta=1（仅 s1 调用） |
| raw >12MB | 12582928 字节 raw → 413 `E_TOO_LARGE` `音频过大`，upstreamCalls=0 |
| S-01 decode 打点 | `/voice/timings` 有 `asr.decode` stage `{n:1,last:0}`，最近记录 `{ms:0,meta:{mode:'worklet'}}`；timings 不含识别文本；非 worklet 请求不增加 n |
| 成功 asr.preview/final 打点 | timings 同时有 `asr.preview`（n=2）与 `asr.final`（n=8），recent 中含 `meta.ok:true` 项，无识别文本 |

## 4. 变异负控记录（1 组，真做并逐字节恢复）

变异内容：把两侧 `finalThreshold` 退回 `silenceMs`（同时破坏纯模块与客户端内联防 reopen 阈值保护），即：

- `src/speech/asr.js`：`const finalThreshold = cfg.previewEnabled ? Math.max(cfg.silenceMs, cfg.previewSilenceMs + cfg.reopenMs) : cfg.silenceMs` → `const finalThreshold = cfg.silenceMs`（原 3 行替换为 1 行，仅 1 处）；
- `src/client.js`：内联 endpoint machine 中的同语义 3 行替换为 `const finalThreshold = cfg.silenceMs`（仅 1 处）；
- `lib/` 未变异（测试用 `src` 的纯模块/客户端源码；lib 的完整性另由 §1 哈希保证）。

命令：`node --test tests/m5-asr.test.mjs tests/m5-wiring.test.mjs`（cwd=`dsh-plugin/lysmor-companion`，由临时脚本真跑，末尾 finally 恢复原字节）。

| 文件 | 变异前 SHA-256 | 变异后 SHA-256 | 恢复后 SHA-256 / 逐字节 |
|---|---|---|---|
| `src/speech/asr.js` | `43986cacf42575cbaaaecc37b19ceb83422c1c8e3ef6db2ee00b291ec2d3c6ae` | `1a24c77636349db6581d4ecf6521eb3bbfff7d59d920c09be3d325cd72a16d78` | `43986cacf42575cbaaaecc37b19ceb83422c1c8e3ef6db2ee00b291ec2d3c6ae`，byteEqual=true，shaEqual=true |
| `src/client.js` | `24b7803263e550f3518e212b4eb148f25252f4867cc98d35b6551fe7c13e520a` | `a4186271c2438c50ff6f10ff00249cf98d535e9c96e40a1c94d6d5252cd3ba87` | `24b7803263e550f3518e212b4eb148f25252f4867cc98d35b6551fe7c13e520a`，byteEqual=true，shaEqual=true |

变异后测试：**exit=1；tests 58 / pass 48 / fail 10 / skipped 0**。10 个红灯：

- `m5-asr` 纯模块 6 个：`not ok 4`（S-02 停 300ms 不切段、无 preview）、`not ok 5`（previewEnabled=true 静音 400ms 产 preview）、`not ok 6`（reopen 继续同段）、`not ok 7`（默认参数 600/750ms reopen）、`not ok 8`（默认参数 600ms 停顿不切段）、`not ok 12`（previewEnabled 时短音仍 discard）；
- `m5-wiring` 客户端 VM 4 个：`not ok 48`（内联 endpoint 同语义）、`not ok 49`（内联默认参数 600/750ms 不切段）、`not ok 52`（假 AudioWorklet 流程含 reopen）、`not ok 55`（默认参数 600ms 停顿在引擎里产 reopen）。

恢复验证：两个文件逐字节 equal=true 且 SHA 与变异前一致；复跑三个聚焦测试 **82/82 pass、exit 0**；全 `src/` 与 `lib/` 递归比对再次 **39/39、diffs=0**；未提交 git，未留下临时测试日志（探针/日志在系统临时目录）。

## 5. deferred 记录确认

1. **pending-turn 1.5s 合并**：代码注释仍明确记录 deferred（`src/client.js:674-675`，`lib/client.js:674-675` 同步）：「mergeTranscript/shouldMerge 已按 src/speech/asr.js 同语义内联并提供 VM 测试；pending-turn 1.5s 合并尚未接线……见交付说明 deferred」。独立 grep 确认 `mergeTranscript/shouldMerge` 在 `src/` 只有定义与说明、无生产调用点；上轮报告 F11 已记录。该项按上轮口径仍可 deferred，且 F1 修复后默认 600/750ms 停顿不再产生两段，现实风险显著缩小。
2. **真实浏览器 / 真实 MiMo 网络**：本轮所有探针仍为 node:vm 假 AudioWorklet/假音频帧 + 假 fetch 上游；真实 `AudioWorkletNode` 加载与 MIME/Secure Context、真实麦克风 RMS/AEC、真实 MediaRecorder 回退，以及真实 `mimo-v2.5-asr` 端点/Key/配额/网络时延/WAV 接受度均未执行。该 deferred 缺口记录在上一轮报告 `docs/review/m5-capture-asr.md` §6，并在本报告 §6 继续保留。
3. **记录完整性说明**：仓库 `docs/`（含 companion/docs）中未发现实现方单独的 M5 交付说明文件；`client.js:675` 提到的「交付说明 deferred」目前只在代码注释与上轮审查报告中可追溯，没有独立文档。不影响代码层准出，但建议推送前后把 deferred 项写入交付/发布说明以免丢失。

## 6. 新问题与残余风险（均非阻塞）

- **O-1（F2 注记）**：final WAV 未裁剪收尾静音。独立实测 1.024s 语音的 final 为 **2.432s**（预览 1.664s），比粗略口径上限 2.3s 高 0.132s；原因是 1200ms 收段等待 + 128ms 帧量化，尾部约 1.4s 静音属于本段等待窗口，不是空闲前导累积。第二段 1.92s 证明不累积；如需更短可在上传前按 VAD 结束点裁剪，但非 F2 缺陷。
- **O-2（F7 残余）**：水位表容量 1024 仍为硬上界；当活跃 session 超过 1024 时，LRU 被淘汰者的 tracker 会重置，旧 id 可再次被接受。探针：建 1024 个→touch s0→再建 26 个新 session 后，s1（LRU）被淘汰且旧 `asr-1` 被接受并调用上游 1 次，而 s0/s27 仍保留；201 个 session 的场景已验证不再触发。属有界内存的残留取舍（无空闲 TTL/水位摘要保留），风险限于本机/已鉴权调用方，不阻塞。
- **O-3（F4 设计观察）**：守卫按 query `preview=1` 或 header `x-lysmor-asr-kind:preview` 决定 preview 桶，不看 `body.isFinal`。这是本轮验收口径本身；普通客户端预览/最终路径正确，但改造过的本机调用方可以把 final 请求打 preview 标记以使用 30/min 桶（而非 final 10/min）。本机/鉴权面风险低，若后续要防绕过可按解析后的 `isFinal` 归桶。
- **O-4（F5 残余）**：`WORKLET_SOURCE` 已有逐字符一致守卫，但 endpoint/tracker/encodeWav 等仍是 `src/speech/asr.js` 与 `client.js` 的内联双份；本轮双侧默认 reopen 测试与独立 VM 均通过，未发现语义漂移，但长期仍建议生成或全量 diff 守卫。
- **O-5（deferred）**：pending-turn 合并未接线；真实浏览器 AudioWorklet/MediaRecorder、真实 MiMo 网络 ASR 与真实 S-01/S-02 声学回放未验证。推送前至少应以真实浏览器/设备做一次冒烟补证（不属于本次代码返工）。

## 7. M5 准出结论

- **代码层结论：pass。** 上轮 Blocker/High/Medium 与指定 Low 全部有独立、可复现证据关闭；测试 82/82（聚焦）与 794/793/1 skip（全量）均为绿；lib 与 src 39/39 一致；变异负控 10 红并逐字节恢复。
- **可在推送前关账**（M5 的代码修复已满足上轮要求）。残余 O-1～O-4 非阻塞；O-5 的 pending-turn 合并与真实浏览器/真实 MiMo 网络按上轮口径保留为 deferred，不伪造为已实测。建议推送说明中明确列出这些 deferred 项。
