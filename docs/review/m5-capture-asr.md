# M5 采集升级（AudioWorklet 采集 + 两级 ASR preview/final + 协议/预算 + 回退）审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查日期：2026-12-17
- 审查对象：`dsh-plugin/lysmor-companion` 的 `src/speech/asr.js`、`src/audio/capture.js`、`src/index.js`、`src/voice.js`、`src/client.js`、`tests/m5-asr.test.mjs`、`tests/m5-wiring.test.mjs`、`tests/index.js`、`lib/`。
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.1、§3.9、§7.1、§8 S-01/S-02。
- 约束遵守：未改 `src/`、`tests/` 的最终内容；仅对 `src/index.js`、`lib/index.js`、`src/client.js` 做临时变异并已逐字节恢复（恢复前后 SHA-256 一致，见变异记录）；未提交 git；仅新增本报告。

## 结论：**needs_revision（不能关账/推送）**

纯模块、协议、预算、回退主路径和大部分安全边界实现正确，现有测试全绿；但独立探针确认两处默认口径下的功能缺陷，必须在推送前修：

1. **Blocker — 默认参数下 reopen 800ms 窗口实际只有约 300ms**：preview 400ms 之后，静音到 700ms 就发 final/discard 并结束段；`reopenMs=800` 在默认 `silenceMs=700` 下永远不会被真正等到。语音在 preview 后 600~750ms 恢复（仍在 800ms reopen 窗口内）会被切成两段、不会产生 reopen；此时又因 pending-turn 1.5s 合并未接线而变成两个 turn。纯模块与客户端内联状态机、真实 `createWorkletVadEngine` VM 流程均复现。
2. **High — Worklet 路径 PCM collector 从通话开始持续累积空闲静音，不在段起点重置/裁剪**：10.24s 空闲静音 + 1.024s 语音的独立探针，preview WAV 为 **11.904s**、final WAV 为 **12.16s**（按段本应约 1~2s）。长静音会让 ASR 变慢/变贵、识别变差；空闲约 5.5 分钟后 16k 单声道 PCM 超过 `voice.asr.maxBytes` 10MB，首次开口必然 400「音频过大」。该问题在默认 `preview=false` 也成立。

其余 Medium/Low 见问题清单；`pending-turn 1.5s 合并 deferred` 单独可不作为 M5 关账的独立 blocker，但它与 Blocker-1 叠加使「长停顿切成两个 turn」从设计已承诺行为退化为实际可见缺陷，必须先修 reopen 再决定是否续做合并接线。

## 1. 测试与一致性

### 1.1 必跑测试

| 运行 | 结果 |
|---|---|
| `node --test tests/m5-wiring.test.mjs tests/m5-asr.test.mjs tests/voice-client.test.mjs tests/voice-runtime.test.mjs tests/voice-stream.test.mjs tests/voice-split.test.mjs tests/barge.test.mjs tests/playback-client.test.mjs tests/auth-guard.test.mjs` | **tests 110 / suites 0 / pass 110 / fail 0 / cancelled 0 / skipped 0**（duration ≈1010ms） |
| `node --test tests/`（全量） | **tests 782 / pass 781 / fail 0 / skipped 1 / cancelled 0**（duration ≈50.8s，exit 0） |
| 变异恢复后复跑 `tests/m5-wiring.test.mjs tests/m5-asr.test.mjs` | **tests 47 / pass 47 / fail 0 / skipped 0**（exit 0） |

- 全量唯一 skip：`集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）`（非 M5 相关）。
- `lib↔src` 一致性：递归比对 `src/` 39 个文件与 `lib/` 39 个文件，`diffs=0`。关键 SHA-256（src 与 lib 完全相同）：
  - `index.js`: `2ECD43EAC92F21D56B36999769FE0B92C75C3AA983F491E2888280CDB4187AE0`
  - `client.js`: `49624A9DBB50D25E0250ABCCB46D42020AF977A93015DD43862B1C3BE636089A`
  - `speech/asr.js`: `B1ECF12D5F9BF7C7FB09421C5A763FF0A96224AD8A5B8C5CE43D6A9D84F8CA4A`
  - `audio/capture.js`: `8E14EF100CE5591C0021241C18926ABDF6995FFC41706BF6329A1C09968005BA`
  - `voice.js`: `7B756924E9A6DFAC550A9D1D56C2ECC11AB9646FEC3B3375548A65C4F1065E2A`

## 2. 设计对照表（§5.1 第 1-4 条、失败回退、§8 S-01/S-02）

| 设计条目 | 实现/证据 | 判定 |
|---|---|---|
| §5.1-1 采集：getUserMedia → MediaStreamAudioSourceNode → AudioWorkletNode；100-200ms 块 RMS 回主线程；主线程 VAD + 拼 PCM；断句后不 decode，直接 WAV 头 + 上传；MediaRecorder fallback | `client.js:598-763` 创建 Blob URL → `addModule` → `createMediaStreamSource` → `AudioWorkletNode` → `port.onmessage`；`client.js:3920-4084` 先读 `/voice/status` 再 getUserMedia，能力探测 worklet，失败 `startLegacy`；VM 实测：6144 帧块（128ms@48k，100-200ms 内）回 `{rms,frames,samples}`，RMS 阈值驱动 VAD，`collector.push(samples)` 拼 PCM，`encodeWav` 手工 44 字节头，不调用 `decodeAudioData`；`startLegacy` 保留 `blobToWav16k` + raw `audio/wav` body。**但 PCM collector 空闲静音累积（F2）**，且 `src/audio/capture.js` 的 WORKLET_SOURCE 与客户端内联版本已漂移（F3）。 | 主路径通过；**High 修复项** |
| §5.1-2 两级断句：preview 400ms `isFinal:false`（单次）；400-1200ms 内再次有声 reopen 作废 preview（requestId 单调）；继续同段；final 700ms；`minSpeechMs 350`/`maxSegmentMs 15000` 保留；`previewEnabled` 开关；误切 1.5s 合并 | 纯模块与 inline 状态机：300ms 停顿不切段（单段，0 final）；preview 400ms 单次；<350ms discard、350ms 边界 final；15000ms 强制 final(`maxSegment:true`)；`previewEnabled=false` 只产 final；短窗口 reopen（preview 后 100-240ms）发 `reopen`，同段最终仅一个 final；旧 preview 响应被 tracker/`previewId=null` 丢弃；interim 只 `markMsg` 不 `deliverText`。**但默认 silenceMs=700 在 preview 后 300ms 就 final/discard，reopen 800ms 窗口实际失效（F1）**：`asr.js:218-249`/`client.js:456-487`。**1.5s 合并 `mergeTranscript/shouldMerge` 只有纯函数与测试，未在任何生产路径 import/调用**（`client.js:652-653` 自认 deferred）。 | 500ms 短停顿/短窗口通过；**Blocker 修复项 + 合并 deferred** |
| §5.1-3 ASR 协议：`POST /voice/asr {audio,isFinal,requestId}` → `{text,isFinal,requestId,latencyMs}`；服务端只返回文本，不做意图；旧 requestId 结果丢弃 | 服务端独立 harness 实测：legacy raw 200 且回 `isFinal/requestId:null/latencyMs`；JSON dataURL 与纯 base64 preview/final 200，字段回显正确，上游收到解码后的 `data:audio/wav;base64,...`；坏 JSON/缺 audio/空 audio/非字符串/非法 base64 → 400 `E_BAD_REQUEST` 且 upstream calls=0；旧 `asr-1` 返回 `{dropped:true,text:'',latencyMs:0}` 不调 transcribe；新值/跨 session/数字 id 正常；same-id 重放当前会被重新接受（F6）；无意图字段，仅 text。 | 通过（含 Low F6） |
| §5.1-4 预算：preview ≤1.5s、final ≤4s；超时 `E_TIMEOUT_UPSTREAM` 不静默；客户端提示「听不清，再说一次」 | `ASR_BUDGETS={1500,4000}` 冻结；env `LYSMOR_ASR_PREVIEW_MS/FINAL_MS` 短预算独立探针：35ms → 504 `{ok:false,code:'E_TIMEOUT_UPSTREAM',error:'听不清，再说一次'}`，preview/final 均实测通过；记录 `asr.preview`/`asr.final` 失败打点 `meta.ok=false`；客户端 `sendFinal` 对 `!res.ok` 显示 `res.error`，预览失败静默由 final 兜底。成功打点包含 `asr.preview`/`asr.final` 且 `/voice/timings` 不含识别文本（`leaksText:false`）。 | 通过 |
| 失败回退：worklet 不可用 → MediaRecorder 整段；PCM/上传失败 → 可回落 wav dataURL；ASR 全失败显示听不清、不写记忆不推进 turn | 能力探测（无 AudioWorkletNode/audioContext.audioWorklet → `mediarecorder`）；`addModule` reject 时 revokeObjectURL、无节点残留，`startVad` 的 catch 调 `startLegacy()`；legacy 路径保留 raw body + `decodeAudioData` + `audio/wav`；客户端 worklet final 网络失败/超时 `markMsg` 显示错误，不调用 `deliverText`（不推进 turn）。「PCM 上传失败→wav dataURL」未见单独回退分支：客户端 always base64 JSON，服务端对 JSON 支持 dataURL/base64；属合理等价实现，未发现半途回退缺陷。 | 通过（fallback 行为证据） |
| §3.9 voice.asr 默认 | `config.js:99-107`：`mode:'final', preview:false, previewMinMs:400, reopenMs:800, maxBytes:10485760`；`voiceStatus`（`voice.js:173-215`）实测 `/voice/status` 返回 `asr.preview/previewMinMs/reopenMs/mode` 与默认 false/400/800/final；配置覆盖 333/555 后如实回显。 | 通过 |
| §7.1 开关/回滚：`voice.asr.preview` 默认关；可回 MediaRecorder | preview 默认 false；客户端仅在 `acfg.preview===true` 时启用 preview；`previewEnabled=false` VM 只发 1 个 final；MediaRecorder 旧路径保留；但 `window.__lysmorAsrMode` 仅标记不提供显式运行期开关（需靠配置+能力回退）。 | 基本通过（观察项） |
| §8 S-01：3s 语音无 decode，`decode_ms=0` 打点 | worklet 引擎源码/VM 无 `decodeAudioData`；`window.__lysmorAsrDecodeMs=0`、`__lysmorAsrMode='worklet'` 已设置（`client.js:737-740`）。但 `/voice/timings` 没有 `decode_ms` 指标/打点（只设 window 全局，且 stop 后不重置），无法通过服务端/指标门禁量化 S-01。**真实浏览器 deferred**。 | 标记存在、指标不足（Low F7）；真实浏览器 deferred |
| §8 S-02：10 句含句中停顿，300ms 停顿不切两 turn、preview 作废无残留 | 300ms 停顿 VM/纯模块实测：单段 1 final、preview 1（400ms 时单发）无残留；短窗口 reopen 与旧响应丢弃 VM 通过（旧 preview 响应 `旧预览` 不显示、不提交）。**对 600ms 级停顿（reopen 800ms 语义）实测切成 2 段、reopens=0**（F1）；真实回放 deferred。 | 300ms 用例通过；**reopen 默认口径失败（Blocker）**；真实回放 deferred |

## 3. 独立探针结果

自写脚本位于临时目录（不入库），全部直接 import `src` 或驱动真实 `lib/index.js apply + 假 MiMo fetch`；结果如下。

### 3.1 纯模块（`m5-review-pure.mjs`，exit 0）

- S-02 300ms 续说：events `[preview, final]`，stats `{segments:1,previews:1,reopens:0,finals:1,discarded:0}`。
- preview 单次：400ms 后 preview，850/1000ms 无事件，1100ms final；stats 1 preview / 1 final。
- 短窗口 reopen：preview@800 → voice@900 产出 `reopen`（同段 1 段、1 preview、1 reopen、0 final）。
- **默认 reopen 长窗口（重点）**：`previewEnabled:true` 默认 `silenceMs:700, reopenMs:800`，feed `[0,T],[400,F],[800,F]` 在 800ms 发 preview；feed `[1400,T]`（距 preview 600ms，<800ms reopenMs）实际 events `[preview, final]`，stats `{segments:2, previews:1, reopens:0, finals:1}`，没有 reopen，新段开始。显式 `silenceMs:1200` 时同样输入才得到 `[preview, reopen]`、`segments:1`。结论：默认配置 reopen 窗口被 700ms final 截断，生效窗口仅 300ms。
- previewEnabled=false：仅 1 个 final（1100ms），previews=0、无 reopen。
- <350ms discard（349ms → discard）；350ms 边界 final；15000ms 强制 final `{type:'final',isFinal:true,maxSegment:true}`。
- tracker：`asr-1/asr-2/asr-3` 单调；accept 旧值 `asr-2/asr-1` 为 false、`asr-3` 为 true；**同值 `asr-3` 再次 accept 仍为 true、数字 3 也 true**（F6）；reset 后重新 `asr-1`；非法 id false。
- merge/shouldMerge：中文重叠 `今天天气`+`天气怎么样`=`今天天气怎么样`；英文 `hello world`；gap 1500 合并、1501 不合并；window 500 时 gap 600 不合并、400 合并；window 5000 受 maxWindow 1500 封顶（gap 1600 → 仅返回 next）。
- encodeWav：长度 50=44+2*3，`RIFF/WAVE/fmt /data`，RIFF size 42、fmt size 16、PCM=1、mono=1、sr=16000、byteRate=32000、blockAlign=2、bits=16、dataSize=6，小端样本 `-32768,0,32767`。
- downsampleTo16k：48k/44.1k 常数信号均 1600 样本；24k `[0,2,4,6]` 插值 `[0,3,6]`；collector 48k 双块 100ms → frames 1600、durationMs 100、首样本 0.5。
- `src/audio/capture.js` WORKLET_SOURCE 用 `new Function` 与 global-scope VM 模拟 `AudioWorkletProcessor/registerProcessor/sampleRate`：注册 `lysmor-rms-processor`，48×128 帧块 → post 1 条 `{rms:0.25,frames:6144}`，`process` 全部 `return true`；**该版本的 message 没有 `samples` 字段**（`hasSamples:false`，见 F3）。

### 3.2 服务端真 apply harness（`m5-review-server.mjs`，exit 0）

| 探针 | 结果 |
|---|---|
| legacy raw body（`audio/wav`） | 200 `{ok:true,text:'你好呀',model:'mimo-v2.5-asr',isFinal:true,requestId:null,latencyMs>=0}`；上游收到 `data:audio/wav;base64,...` |
| JSON dataURL preview | 200，`isFinal:false`、`requestId:'asr-1'`、`latencyMs` 数字；上游 data 前缀 `data:audio/wav;base64,` 且尾部即原 base64 |
| JSON 纯 base64 final | 200，`isFinal:true`、`requestId:7`、`latencyMs` 数字；upstream calls=1 |
| 坏 JSON / 缺 audio / 空 audio / 非字符串 audio / 非法 base64 | 全部 400 `{ok:false,code:'E_BAD_REQUEST',error:...}`；upstream calls=0（无 500/崩溃） |
| requestId | `asr-2` 接受→旧 `asr-1` 返回 `{ok:true,dropped:true,text:'',isFinal:true,requestId:'asr-1',latencyMs:0}` 且不调上游；新 `asr-3` 接受；cross-session `asr-1` 不 dropped；数字 5 接受/4 dropped；**同值 `asr-3` 重放再次被接受并新增上游调用**（calls=5，F6） |
| 短预算超时 | preview env=35ms：504 `E_TIMEOUT_UPSTREAM`/`听不清，再说一次`，耗时 42ms，upstream calls=1，`asr.preview` 最近 meta `{ok:false}`；final env=35ms：504 同错误；失败不静默 |
| `/voice/status` | 配置 preview=true/previewMinMs=333/reopenMs=555/mode=final → 200 asr 各字段一致且顶层 mode=final；再设 preview=false/400/800 → asr.preview=false |
| metrics | preview 200 + final 200 后 `/voice/timings` 含 `asr.preview` 与 `asr.final` stage；有 `meta.ok===true`；timings JSON 不含识别文本（`leaksText:false`） |
| 体积上限 | 11MB 原始音频（JSON base64 body 15.38MB，<16MB 读入上限）→ 400 `{ok:false,error:'音频过大（11534336 字节，上限 10485760）'}`、upstream 0；13MB 原始音频 JSON（body 18.18MB）→ 400 `E_BAD_REQUEST` `请求体读取失败：body too large`、upstream 0；13MB raw body → **502** `{ok:false,error:'body too large'}`、upstream 0（F8）；说明 JSON 路径有效限制为 16MB body→~12MB 解码，再受 voice.asr.maxBytes 10MB 拦截；非法 base64 400 |
| requestId Map 上限 200 / 淘汰 | 假时钟每请求 +6s 补桶；201 个 session（`s0..s200`）各发 `asr-1` 全部 200；之后 `s0` 再发旧 `asr-1` 被重新接受（`dropped` 缺省、text 正常），calls=204；说明 Map 有界但 FIFO 淘汰会清掉水位、允许旧 id 重放（F7） |
| 鉴权/限流守卫 | 非回环无 token POST → 401 `UNAUTHORIZED`；同源外 Origin → 403 `CROSS_ORIGIN`；非回环带 `Authorization: Bearer tok-m5` → 200；回环同 env 11 次 → 前 10 次 200、第 11 次 429 `{ok:false,code:'RATE_LIMITED',error:'too many requests',retryAfterMs:5992}`；`/voice/asr` 确实经 `guardRoute` 包装并受 M4-4b 限流（F4 见下） |
| 方法/Content-Type | GET `/voice/asr` → 405；`application/json; charset=utf-8` → 200，isFinal 正确 |

### 3.3 客户端 VM / 静态（`m5-review-client.mjs`，exit 0）

- **内联 WORKLET_SOURCE 真实全局作用域**：`vm.createContext({AudioWorkletProcessor: FakeAWP, registerProcessor, sampleRate:48000, Float32Array, Number, Math})` 运行源码（无 window/document）：注册名 `lysmor-rms-processor`，48 个 128 帧块后 post 1 条，keys `['rms','frames','samples']`，frames=6144，rms=0.25，samples 为 `Float32Array(6144)` 且 sample0=0.25，全部 `process` 返回 true；源码不含 window/document。**实际生产 worklet 源可执行且带 samples**。
- **inline vs src WORKLET_SOURCE**：不相等（client 1321 chars，src 986 chars；client `samples: samples` 存在，src 不存在）。
- **inline endpoint machine vs src/speech/asr.js 语义一致**：5 组配置（默认/preview true/silence 1200/reopen 0/min 100+max 1000）× 80 个确定性随机输入序列 × 60 步，共 **400 场景、0 mismatch**（事件序列与 stats 全一致）。即两者共享同一 F1 缺陷，但内部一致。
- **引擎 VM 主流程**（真实 inline 源码，`createWorkletVadEngine`）：`addModule` 调用 1 次（`blob:fake-worklet-1`，Blob type application/javascript）；创建 source+node，node.name=`lysmor-rms-processor`，`port.onmessage` 函数；6144 帧消息驱动 VAD：voiced→preview（payload keys `audio,isFinal,requestId,session`，`isFinal:false`、rid=`asr-1`、WAV 以 RIFF 开头）；短窗口 reopen → `markMsg('')`、stats reopens=1、不重复发请求；旧 preview 响应 `旧预览` 被 tracker 丢弃（不显示、不 deliver）；继续语音→preview2（rid `asr-3`）→interim `你好` 只显示不 deliver（delivered=0）；静音 700→final（rid `asr-4`, `isFinal:true`）→resolve 后 deliverText `你好世界`（turnBefore=7，仅 1 次）；清理 `ctrl.close()`：revokeObjectURL `blob:fake-worklet-1`、node disconnected、source disconnected、`port.onmessage=null`；`stopVad` 静态确认调用 `v.actx.close()`（引擎 close 本身不 close AudioContext，由 stopVad 统一关闭）。
- **previewEnabled=false**：同一引擎仅 1 个 final 请求（`isFinal:true, rid:'asr-1'`），previews=0；无 preview。
- **addModule 失败**：Promise reject 透传 `/addModule failed/`，已 revoke Blob URL、无 AudioWorkletNode 残留；`startVad` 的 catch 静态确认调用 `startLegacy()`；能力选择 `chooseCaptureMode`（无 API / 有 node 无 ctx → `mediarecorder`；完整 → `worklet`）。legacy `startRecorder` 静态确认 `content-type: audio/wav`、`body: wav`、`blobToWav16k(blob)`、`__lysmorAsrMode='mediarecorder'`。
- **静态接线**：先 `fetchJson(API.voiceStatus)` 后 getUserMedia；包含 `chooseCaptureMode`、`createWorkletVadEngine(`、worklet 分支 catch `startLegacy()`、`window.__lysmorAsrMode='worklet'`、`__lysmorAsrDecodeMs=0`；`previewEnabled: acfg.preview === true`；postAsr JSON 带 session；引擎 region 内无 `decodeAudioData`；`stopVad` 含 engine.close、`v.actx.close()`、revokeObjectURL、disconnect。
- **默认 reopen 600ms 复现（引擎级）**：语音 3×128ms→静音消息使 preview@896ms 发出（previewAt=784）；在 1400ms 重新有声（距 preview 616ms < reopenMs 800，静音已 1016ms > silenceMs 700）：实际发出 `[{isFinal:false,rid:'asr-1'},{isFinal:true,rid:'asr-2'}]`，`stats {segments:2, previews:1, reopens:0, finals:1}`，没有 reopen。
- **空闲静音累积复现（引擎级）**：先喂 80 条静音消息（每 128ms，共 10.24s，无段、无 ASR 请求），再喂 8 条语音消息（1.024s）后静音至 final：preview WAV bytes=380972、frames=190464（16k 下 **11.904s**）；final WAV bytes=389164、frames=194560（**12.16s**）。实际语音段仅 ~1.0s + 后续静音，说明 collector 把通话开始以来的空闲静音全部带上（F2）。
- `pending-turn 1.5s 合并`：引擎代码注释明确「尚未接线」，源码中无 `mergeTranscript/shouldMerge` 生产调用。

## 4. 变异负控记录（全部真做并逐字节恢复）

统一命令：`node --test tests/m5-wiring.test.mjs`（`cwd=dsh-plugin/lysmor-companion`）。

| 组 | 变异 | 原 SHA-256 → 变异 SHA-256 | 结果 | 恢复后 SHA-256 / 逐字节 |
|---|---|---|---|---|
| a 服务端 | `src/index.js` 与 `lib/index.js`（测试加载 lib）把 `if (!tracker.accept(requestId)) {` 改成 `tracker.accept(requestId); if (false) {`（禁用旧 id 丢弃） | `2ecd43ea…4187ae0` → `d5c18b619aee8d947d66f375054e6e89b001f064590f124897955102a1438cc3`（src/lib 同） | exit=1；`# tests 18 # pass 17 # fail 1`；**not ok 6 - M5 路由：requestId 旧值 dropped（latencyMs 0 且不调 transcribe），新值接受，按 session 分桶** 红 | src/lib 均恢复 `2ecd43ea…4187ae0`，byteEqual=true |
| b 客户端 preview | `src/client.js` `sendPreview` payload `isFinal: false` → `true`（仅该 payload） | `49624a9d…36089a` → `0da403f368be7a22fe746658730a60c745ad33f8d12ce4c913da3e6132c2dd6c` | exit=1；`# tests 18 # pass 16 # fail 2`；not ok 11 客户端静态（要求 `isFinal: false`）+ **not ok 16 - VM 假 AudioWorklet 流程** 红 | `49624a9d…36089a`，byteEqual=true |
| c 客户端 worklet | `src/client.js` 在 `node = new AudioWorkletNode(...)` 后注入 `try { if (actx.decodeAudioData) actx.decodeAudioData(new ArrayBuffer(0)) } catch (e) {}` | `49624a9d…36089a` → `c9b5f0305ecc0cdf3177535c065cf3b90e1caf80cad3f1062a634211e522caab` | exit=1；`# tests 18 # pass 17 # fail 1`；**not ok 11 客户端静态（要求 worklet 路径不得含 decodeAudioData）** 红 | `49624a9d…36089a`，byteEqual=true |

恢复后复跑 `m5-wiring + m5-asr` 47/47 绿；`src`/`lib` 全树再次比对 0 diff。未提交 git。

## 5. 问题清单

### Blocker

**F1 — 默认参数下 reopen 800ms 窗口被 700ms 静音断句截断，reopen 实际只生效约 300ms（功能/语义缺陷）**

- 位置：`src/speech/asr.js:218-249`（advance 静音分支的 `toFinal`/`toPreview` 同时取阈值，`toFinal` 先于 reopen 窗口结束）；客户端内联 `src/client.js:456-487`；默认参数 `src/speech/asr.js:114-121`、`src/client.js:352-359`、`config.js:99-107`；引擎传参 `src/client.js:608-615`。
- 现象：preview 在 400ms 静音发出；到 700ms 静音即 final 或 discard 并 `endSegment()`；`reopenMs=800` 是相对 preview 发出时刻，但段在 preview 后约 300ms 就结束了。默认参数下「preview 后 400~1200ms 内再次有声」这一设计窗口不可能成立（除前 300ms 外）。
- 独立证据：纯模块 `[0,T],[400,F],[800,F],[1400,T]` → preview@800，1400 时已 final，`segments:2, reopens:0`；只有显式 `silenceMs:1200` 才 reopen；引擎 VM preview@896，1400 重新有声 → requests `[preview, final]`、`segments:2, reopens:0`。现有测试 `m5-asr` 的 reopen 用 900ms（preview 后 100ms），或 `silenceMs:2000`，未覆盖默认完整窗口。
- 影响：S-02/§5.1-2 的「preview 作废、同段继续、最终仅一个 final」在默认常见停顿（preview 后 300~800ms）失效；单句被切成两段；叠加 pending-turn 合并 deferred 会变成两个 turn，正是 M5 要消除的误切。
- 建议修复：`previewEnabled && previewSentThisSilence` 时，在 reopen 窗口结束（`previewAt + reopenMs`）前不得 final/discard；例如静音断句阈值改为 `max(silenceMs, previewSilenceMs + reopenMs)`（默认 1200ms）或在 preview 之后延长到 reopenMs 到期再收段。同步修 `src/speech/asr.js` 与客户端内联副本并补默认参数 reopen 600/750ms 及边界测试。

### High

**F2 — Worklet 路径 PCM collector 从通话开始持续累积空闲静音，不在段起点重置/裁剪**

- 位置：`src/client.js:704-726`：`onMessage` 对每条 worklet 消息都 `collector.push(samples)`，与 `machine` 是否处于段内无关；collector 只在 `sendFinal`（`src/client.js:654-659`）和 `discard`（`src/client.js:696-701`）重置；段开始时没有 reset/裁剪。`sendFinal` 用整个 collector 生成整段 WAV（preview 同）。
- 证据：引擎 VM 先喂 10.24s 静音消息（无段、无 ASR 请求），再喂 1.024s 语音 + 静音：preview WAV 11.904s，final WAV 12.16s（16k 单声道）；空闲超过约 327s（10MB/32KB/s）后首次 final 的 audio 超过 `voice.asr.maxBytes=10485760`，服务端 `voice.js:632` 直接 400「音频过大」，无法识别。
- 影响：默认 preview=false 也存在；闲置 hands-free 通话后首次识别极慢/识别被前导静音污染，5.5 分钟后必失败；每次 preview 还要对整个累积缓冲重采样，长通话 CPU/内存增长。
- 建议修复：在 segment 开始时清空 collector（或记录 segment start 并在 buildAudio 时仅取段内样本）；`sendPreview` 不要重置 collector；可在 `machine.feed` 事件 `final`/`discard` 时重置，并在首次 voiced 开始时重置。补「空闲 N 秒后首句 WAV 时长仅含当前段」回归测试。

### Medium

**F3 — `src/audio/capture.js` 的 WORKLET_SOURCE 与生产内联版本已漂移；纯模块测试未覆盖带 samples 的生产 worklet**

- 位置：`src/audio/capture.js:30-62`（postMessage `{rms,frames}`，无 samples），`src/client.js:93-95`（内联字符串含 `_buf` 与 `{rms,frames,samples}`，1321 vs 986 chars，二者不相等）；`src/audio/capture.js:5-9` 注释与 client 注释称同语义。
- 影响：`tests/m5-asr.test.mjs:539-580` 只验证无 samples 的 src 版本；生产 client 的带 samples 版本没有纯模块级回归；后续只改 capture.js 不会影响生产 worklet，漂移会继续扩大。
- 建议：单一来源生成/构建时注入内联 WORKLET_SOURCE；或把带 samples 版本同步回 capture.js 并加「client inline === src WORKLET_SOURCE」断言；同时为带 samples 版本补 vm 全局作用域测试。

**F4 — preview 使 ASR 请求数上升，但 M4-4b 限流仍固定 10 次/分钟；preview 开启后常规对话很快 429，final 被吞且错误文案原始英文**

- 位置：`src/host/middleware.js:33-37`（asr capacity=10, refillPerMin=10）、`:224-249`；客户端每次 preview/final 都 POST `src/client.js:635-680`，`postAsr` `src/client.js:4064-4071`；final `!res.ok` 直接 `markMsg(res.error)`（`src/client.js:671-673`），429 body error 为 `too many requests`。
- 证据：独立 harness 同 env 11 次请求：前 10 次 200，第 11 次 429 `RATE_LIMITED retryAfterMs=5992`。preview=true 时一段含一次 400ms+ 停顿的语音消耗 2 次额度（preview+final），5 句左右即耗尽；第 11 次若是 final，不 deliverText、显示英文 too many requests。默认 preview=false 仅 final，现有 10 次基准不受影响。
- 建议：preview 开启时为 asr 桶提高容量/补充速率（例如 30/min）或 preview 请求独立桶/消耗更小；客户端对 429 显示「没听清，再说一次」并按 retryAfterMs 提示/重试，不要静默丢 final。

### Low

**F5 — 源模块与客户端两套内联纯逻辑重复维护（已 400 场景一致，但无自动漂移守卫）**

- 位置：`src/speech/asr.js` 与 `src/client.js:91-592`；`src/audio/capture.js` 与 `src/client.js:93-285`。
- 证明：独立 VM 对照 400 场景 0 mismatch（endpoint/tracker/wav/downsample）。但 `tests/m5-wiring` 仅抽检部分行为，没有逐一比对；F3 已出现源与生产 worklet 文本漂移。
- 建议：构建期从纯模块生成内联段，或加 `WORKLET_SOURCE` 等关键常量/行为 diff 测试。

**F6 — requestTracker 允许同值 requestId 重复被接受，重复请求会重调上游而非幂等丢弃**

- 位置：`src/speech/asr.js:91-98`、`src/client.js:329-336`：`if (seq < acceptedSeq) return false`，相等时更新水位返回 true；服务端 `src/index.js:4475-4480` 依赖该结果做 dropped。
- 证据：纯模块 `accept('asr-3')` 连续两次 true；服务端 `asr-3` 重放返回 ok/text 且 upstream calls 增加（calls=5）。语义上「旧」只指更小 id，但网络重试/客户端重复提交会重复计费与延迟。
- 建议：若要求至少一次到恰好幂等，改为 `seq <= acceptedSeq` 拒绝重复（若需要同 id 重试则引入显式 retry 标记）；补同值请求测试。

**F7 — asrTrackers Map 上限 200 是 FIFO 淘汰，淘汰会重置 session 水位，允许旧 requestId 重放**

- 位置：`src/index.js:4405-4417`：`asrTrackers.size > 200` 时 `delete(asrTrackers.keys().next().value)`，普通 Map 不刷新访问顺序，也无空闲时间/LRU。
- 证据：假时钟补限流桶后创建 201 session 各发 `asr-1`；再向被淘汰的 `s0` 发旧 `asr-1` 被接受并调用上游（calls=204）；被淘汰 session 的更旧 id 同样会重新接受。
- 影响：受 localhost/auth 守卫限制，主要风险是攻击者/多客户端可刷 201 个 session 使旧请求重投；内存有界本身成立。建议 LRU + 空闲 TTL，或淘汰时保留水位摘要/仅在空闲足够久后淘汰。

**F8 — 超过 12MB 的 raw body 返回 502（不是 400/413），与 JSON 路径 400 E_BAD_REQUEST 不一致**

- 位置：`src/index.js:4467-4472` raw 分支 `readRawBody(req, 12*1024*1024)` 没有局部 try/catch，外层 catch `:4524` 返回 502 `{ok:false,error:'body too large'}`；JSON 分支 `:4439-4442` 捕获后 400 `{ok:false,code:'E_BAD_REQUEST',error:'请求体读取失败：body too large'}`。
- 证据：13MB raw 探针 → 502 `{ok:false,error:'body too large'}`，upstream 0；13MB JSON → 400 E_BAD_REQUEST。建议 raw 捕获超限返回 413/400 统一错误码，避免把客户端输入问题伪装成上游 502。

**F9 — S-01 只有 `window.__lysmorAsrDecodeMs=0` 全局标记，没有 `decode_ms` 指标/打点入 `/voice/timings`**

- 位置：`src/client.js:737-740` 仅设置 window 全局；`stopVad` 不重置这两个诊断全局；服务端打点 `src/index.js:4478/4508/4513-4517` 只记 stage 的 latency/ok（无 decode 字段）。
- 证据：worklet 引擎不含 `decodeAudioData`（源码静态 + VM 无该调用），所以 0 的语义成立；但 S-01 要求「打点 decode_ms=0」，当前只能靠人工读 window 变量，无法通过 timings/metrics/回放采集验证，也未区分真实浏览器是否误走 legacy（legacy 有 decode）。建议在 `/voice/asr`/客户端 timings 记录 `decodeMs:0` 或独立 `asr.decode` stage，并加 `mode` 字段。真实浏览器实测 deferred。

**F10 — 504 超时响应缺少协议字段 `isFinal/requestId/latencyMs`（兼容性提示）**

- 位置：`src/index.js:4507-4510` 返回 `{ok:false,code:'E_TIMEOUT_UPSTREAM',error:'听不清，再说一次'}`；成功/dropped 返回均带 `isFinal/requestId/latencyMs`。客户端 `!res.ok` 用 error 提示可工作，不阻塞；若有其他调用方按统一响应形状解析会对超时缺字段。建议超时也回显 `isFinal/requestId/latencyMs`（requestId 可用于前端关联）并补断言。

**F11 — pending-turn 1.5s 合并 deferred（评估）**

- 现状：`mergeTranscript/shouldMerge` 在 `src/speech/asr.js:321-353` 实现并有纯函数测试，`src/client.js:559-591` 仅内联，`src/client.js:652-653` 注释「尚未接线，避免已 deliverText 的首段被二次提交造成重复 turn」，生产路径没有调用；独立探针确认 400 场景只测状态机，无合并接线证据。
- 评估：若严格按 M5「mistaken split 1.5s 合并」设计项，它是未完成交付；但仅此一项且 S-02 只要求 300ms 停顿，可与产品确认后带债 defer。**不可据此放过 F1**：默认 reopen 窗口失效时，600ms 级停顿会被切成两段且没有合并兜底，直接影响 S-02 设计目标。建议先修 F1，再决定是否在 M5 内接线 pending-turn（或至少把 merge 窗口与 reopen 统一并补端到端用例）。

## 6. 未覆盖 / deferred（真实环境）

- **真实浏览器 AudioWorklet**：真实 `AudioContext`/`AudioWorkletNode`/`audioWorklet.addModule(blobURL)` 的加载 MIME、Secure Context、权限拒绝、`getUserMedia` 实际采样率 44.1/48k、跨域/iframe、Chrome/Firefox/Safari 差异；本轮仅 VM 假实现 + 全局作用域 WORKLET_SOURCE 运行。
- **真实浏览器回退**：无 AudioWorklet 或 addModule CSP/权限失败时真实 `MediaRecorder` 的 mime 支持、blob→`decodeAudioData`→WAV、真 WebM 播放链路未跑。
- **真实 MiMo 网络 ASR**：实际 `mimo-v2.5-asr` 端点、Key/配额、网络延迟与 preview/final 实际首字 p50、真实 WAV 编码/16k 重采样被 MiMo 接受度、base64 10MB/12MB 边界；本轮全部用 fetch stub。
- **真实 S-01 decode_ms/TTFT 指标**：真实 3s 语音 `decode_ms=0`、preview 首字 p50 比 700ms 方案少 ≥250ms、ASR 请求数 ≤1.5×、误切率下降，需真实设备/样本回放；本轮只验证了 worklet 路径无 `decodeAudioData` 与假消息流行为。
- **真实 S-02 回放**：10 句含句中停顿、背景噪声、回声消除、AEC 热身、barge 打断与真实麦克风 RMS 门限；本轮 VM 单音/静音消息序列不等价真实声学，且已发现 F1 默认 reopen 语义缺陷。
- **pending-turn 合并**：deferred（见 F11）；未做端到端 turn 去重/二次提交防护验证。
- **性能/资源**：长通话 collector 内存增长（F2 根因）、worklet 每 6144 帧 24KB Float32 拷贝的 GC/占用、真实 `AudioContext.close()` 时序未压测；本轮只测 10s 空闲复现。
- **限流真实流量**：preview 开启下连续多句触发 429 的真实 UX/重试；本轮 harness 验证桶耗尽行为与客户端错误文案，未做真实多轮对话。

## 7. 审查结论与准出建议

- **结论：needs_revision。** 现有功能主路径/协议/预算/鉴权/回退/测试骨架均通过，但 F1（Blocker）和 F2（High）是默认参数下可复现的功能缺陷，**必须在推送前修复并补默认 reopen 600-750ms、空闲后首句 WAV 时长的回归测试**；修后建议再跑全量 782 测试与上述独立探针。
- F3（内联 WORKLET_SOURCE 漂移）/F4（preview×10/min 限流）/F6/F7/F8/F9/F10 建议本次一并处理或明确记录为后续；F11 deferred 需要单独确认。
- 真实浏览器、真实 MiMo 网络与真实 S-01/S-02 回放事项在本报告标为 deferred，不阻塞纯代码关账结论，但推送前应以真实浏览器/设备补证后关闭。
