# Lysmor 语音 / 视频通话功能技术与实现评审报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 评审日期：2026-12-18
- 评审基线：当前工作区（`git HEAD aa86bd8` 加未提交改动；`call-hub.js`、`call-tools.js`、`social/`、`call-branches.js` 等主通话文件当前为未跟踪文件）。已校验主插件 `src/` 与 `lib/` 相关文件哈希一致。
- 评审范围：DSH 插件通话链路、旧独立 `code/video` 视频通话页、本地声纹侧车与社交通话识人会话语义层；只读分析，未修改业务代码、未提交补丁。
- 证据标记：**【已确认】**直接读代码/配置/文档可核对；**【推断】**依据命名、调用关系或运行时行为推断，未做真机动态验证；**【缺失】**在项目代码中未找到对应实现。

> 核心结论：本项目当前实现的是「用户 ↔ 本机 AI 伴侣」的语音陪伴与本地摄像头陪看，不是人与人之间的 RTC 通话。代码中没有 WebRTC（`RTCPeerConnection`/SDP/ICE/TURN）、SFU/MCU、来电振铃/接听、多方通话或远程视频流。主插件所谓“视频通话”只是打开本地摄像头小窗并继续走同一套语音链路；旧 `code/video` 页也仅上传离散 JPEG 帧给视觉模型。项目自己的 `dsh-plugin/lysmor-companion/README.md:150`（R12 能力边界）已明确承认这一点。若评审的隐含前提是“真实音视频通话”，这是必须先对齐的范围缺口，而不是普通 Bug。

## 一、整体架构

### 1.1 产品语义与能力边界

| 评审项 | 当前实现 | 结论/证据 |
|---|---|---|
| 通话对象 | 用户与 DSH 中的 AI 控制会话（Lysmor 小满） | 【已确认】`src/call-hub.js:13-29` `CALL_CONTROL_PROMPT` 定义控制会话为“全局语音/视频通话主会话”；无对端用户/号码/房间 |
| 呼叫发起 | 点击语音/视频图标 → `POST /call/start` → 创建或复用控制会话 | 【已确认】`src/client.js:4894` `startCall`；`src/index.js:4747-4759`；`src/call-hub.js:276-333` `start` |
| 来电振铃/接听/拒接 | 无来电、无振铃、无接听/拒接 | 【缺失】全仓未找到 `ring`/`incoming`/`acceptCall`/`rejectCall` 等通话振铃协议；`callHub.start` 只接受本页主动发起 |
| 语音传送 | 浏览器采集 → 16k WAV/Opus 录音 → HTTP 上传 ASR；回复由云端 TTS 合成 → HTTP/SSE 回浏览器播放 | 【已确认】`src/client.js:4584-4869`、`src/voice.js:519-641`、`src/speech/asr.js` |
| 实时传输协议 | HTTP POST 轮询 + SSE 音频流；主插件无 WebSocket、无 WebRTC | 【已确认】主插件仅见 `EventSource`/SSE 与 `fetch`；全仓检索 `RTCPeerConnection` 在源码中 0 命中；仅 `code/video` 旧页使用 WebSocket 传消息与音频 Blob |
| 视频/摄像头 | 主插件视频窗仅本地 `getUserMedia({video:320x240,audio:false})` 预览，muted，自采集不回传、不编码、不传输 | 【已确认】`src/client.js:5174-5255` `HerVideoCall`，尤其 `:5188`、`:5233`；无视频上传或对端视频 |
| 旧 `code/video` 视频 | 本地摄像头预览 + 周期截 JPEG `POST /api/look` 给视觉模型；无实时视频流/对端画面 | 【已确认】`code/video/static/app.js:1477-1525` `captureFrame`；`code/video/server.py:4284-4297` `api_look`；【缺失】MJPEG/RTP/WebRTC 视频传输 |
| 多方通话 / 会议 | 主插件全局单通话（单进程一个 `active`），无多方房间；旧分支路径有 Meeting 笔记但属旧按会话分支且不用于全局通话 | 【已确认】`src/call-hub.js:181-185` 单例 `active`；`src/index.js:6179-6208` 控制会话排除分支；【缺失】多人媒体混流/转发 |
| 远程部署/跨设备 | 主插件同源访问本机 DSH Web；旧页支持局域网/HTTPS 访问本机服务 | 【已确认】`src/host/middleware.js` 同源/回环/令牌规则；`code/video/server.py:1887-1915` `gate_middleware` |

结论【已确认】：正常意义上的“视频通话”（双方实时音视频）在本项目**缺失**。当前“语音通话”和“视频通话”共享同一条语音对话控制面，“视频通话”只增加本地摄像头画中画与 Live2D 大窗。该边界在 `dsh-plugin/lysmor-companion/README.md:150` 有项目自述。

### 1.2 涉及的模块、目录与关键文件

| 层次 | 目录/文件 | 关键类、函数、配置 | 职责 |
|---|---|---|---|
| 客户端通话界面与入口 | `dsh-plugin/lysmor-companion/src/client.js` | `HerDock` `:5006`、`HerPopup` `:5090`、`HerVideoCall` `:5174`、`HerCallHUD` `:5276`、`HerSpeakWatcher` `:5504`、`CALL` `:4377`、`SPEECH` `:3133` | 通话按钮、全局 HUD、视频窗、采集/VAD、ASR 交付、TTS 播放、打断、心跳与监控 |
| 客户端音频纯逻辑 | `src/audio/capture.js`、`src/speech/asr.js`、`src/barge.js` | `WORKLET_SOURCE`、`encodeWav`、`createPcmCollector`；`createEndpointMachine`、`createRequestTracker`；`createBargeMachine` | AudioWorklet 处理源码、PCM/WAV/重采样；端点断句与请求水位；本地打断状态机 |
| 服务端通话控制面 | `src/call-hub.js`、`src/call-tools.js` | `createCallHub`、`start/state/heartbeat/end`、`handleSay`、`verifyCallOwner`、`controlVoiceprintDecision`、`createCallControlToolGuard`；`registerCallTools` | 全局单通话、控制会话生命周期、TTL、文本投递、控制会话工具白名单与 7 个会话管理工具 |
| 服务端路由与语音接入 | `src/index.js`、`src/voice.js`、`src/host/middleware.js`、`src/config.js` | `/call/*`、`/voice/*` 路由；`routeGuard`；`resolveVoice`、`synthesize`、`streamSynthesize`、`transcribe`、`createSpeechSplitter` | HTTP 路由、鉴权/限流/体积限制、ASR/TTS 上游 MiMo 接入、设置与配置默认值 |
| 旧按会话通话分支 | `src/turn/call-branches.js`、`branch-protocol.js`、`call-control.js`、`call-speech.js`、`addressee.js` | `createCallBranchManager`、`parseListenerDecision`、`fastCallDecision`、`renderCallSpeech` | 旧按会话通话的 Listener/Speaker/Talk/Meeting 可见子代理分支；全局 `/call/*` 控制会话已显式绕过，仅保留兼容/回归面 |
| 本地声纹侧车 | `code/lab/voice/speaker_service.py`、`call_voice_runtime.py`、`diarize_lib.py`、`speaker_lib.py` | `SpeakerHandler`、`_diarize_payload`、`CallVoiceRegistry`、`CallVoiceSession` 接入、`diarize_pcm` | 本机 WeSpeaker ONNX 声纹向量/拆分；一次性 `voiceToken`；通话识人会话；仅回环、无音频落盘 |
| 社交识人域 | `runtime/fish_runtime/lifekernel/social/call_voice_session.py`、`voiceprints.py`、`voice_settings.py`、`http_api.py`、`standalone_static/social.js` | `CallVoiceSession`、`VoiceprintCustody`、`call_consent_policy`、`write_voice_settings` | 通话中初识/确认/更新声纹的同意门、拒绝词、异步持久化、人物档案与声纹保管库；默认关闭 |
| 旧独立视频通话页 | `code/video/server.py`、`code/video/static/app.js`、`code/video/panel_stream.py` | `_ws_session`、`handle_text`、`_stream_reply`、`transcribe_audio`、`tts_base64`、`gate_middleware`、`api_look`；前端 `connectWS`、`startRecording`、`captureFrame`、`startCam` | 独立 8003/8004「TA视频通话」页：WebSocket 文本/音频消息 + 本地 Windows ASR + Edge TTS/Piper + 摄像头 JPEG 视觉帧；仍由 `open_entry.py:31`、`configure.py:43,50` 启动配置 |
| 设计/说明文档 | `README.md`、`docs/architecture.md`、`docs/design-detached-call-control-2026-12-18.md`、`dsh-plugin/lysmor-companion/docs/voice.md`、`voice-conversation-design.md`、`dsh-plugin/lysmor-companion/README.md`、`docs/design-social-profiles-and-network-2026-12-18.md`、`docs/research/2026-12-18-visible-call-branches-design.md` | — | 架构与能力边界、独立控制会话设计、旧分支设计、社交声纹同意设计；多处存在版本/默认值漂移，见第五节 |
| 测试资产 | `dsh-plugin/lysmor-companion/tests/{call-hub,call-hardening,call-tools,voice*,speaker*,barge*,m5-asr,addressee*}.test.mjs`；`tests/test_social_call_voice_session.py`、`test_social_voice_sidecar.py`、`test_social_voice_http_ui.py` | — | 存在单测/静态/Node VM 测试与 Python 测试；本次为静态评审未重新执行。项目 README 自述真实麦克风/多标签页端到端未自动验证（`README.md:124,142`） |

### 1.3 当前主架构（DSH 插件，现行路径）

```text
┌──────────────────────────── 浏览器 (DSH Web, 同源) ────────────────────────────┐
│ HerDock / HerPopup / HerCallHUD / HerVideoCall                                  │
│   │ 点击语音/视频 → CALL.startCall(mode)                                         │
│   ├─ CALL (模块级单例)                                                         │
│   │   ├─ GET /voice/status → 校验 ready / blockers → getUserMedia(audio)      │
│   │   ├─ AudioWorklet(6144帧 RMS+Float32) 或 MediaRecorder(webm/opus) 回退      │
│   │   ├─ VAD → 16k 单声道 PCM16 WAV → POST /voice/asr (base64 JSON 或 raw WAV) │
│   │   └─ POST /voice/say {session=controlSid, callToken, text, addressee}       │
│   ├─ HerSpeakWatcher → 每400ms GET /voice/queue?session=controlSid → SPEECH    │
│   │   └─ POST /voice/stream (SSE, PCM16 24k mono base64) → WebAudio 顺序播放     │
│   ├─ HerVideoCall → getUserMedia(video 320x240) 仅本地 muted 预览 + Live2D        │
│   └─ 心跳 8s POST /call/heartbeat；/call/state 轮询 2.5s；speech /interrupt      │
└──────────────────────────────────┬──────────────────────────────────────────────┘
                                   │ 同源 HTTP / SSE（routeGuard）
┌──────────────────────────────────▼──────────────────────────────────────────────┐
│ DSH 插件服务端 (src/index.js，挂在宿主 webServer)                                │
│  guardRoute(host/middleware.js): Origin/Sec-Fetch-Site/回环或token/限流/体积上限  │
│  ├─ /call/state|start|heartbeat|end → callHub (call-hub.js)                     │
│  │    单 Promise 队列 → 全局唯一 active{callId,callToken,mode,controlSid,...}   │
│  │    ensureWorkspace → workspaceRegistry.create(Lysmor-Sessions)               │
│  │    sessionController.create(session-<uuid>) / rename / prompt / cancel       │
│  ├─ /voice/asr → voice.js transcribe() → HTTPS → MiMo mimo-v2.5-asr            │
│  ├─ /voice/say 控制分支 → controlVoiceprintDecision → callHub.handleSay        │
│  │    → sessionController.prompt(queue|steer) → 控制会话(DSH Agent) 执行/派发    │
│  ├─ /voice/queue|played|interrupt|stream → 队列、播放进度、打断、TTS 代理         │
│  │    /voice/stream → voice.js streamSynthesize() → MiMo mimo-v2.5-tts SSE      │
│  ├─ /voice/speaker/probe|diarize → 代理本机回环声纹侧车（Bearer 可选）            │
│  └─ onCallActive/onCallEnded → setVoiceMode(controlSid, voice|video|off)        │
└───────────────────────────────┬───────────────────────────────┬─────────────────┘
                                │ 本机 HTTP                     │ HTTPS (外网)
┌───────────────────────────────▼──────────────┐   ┌────────────▼─────────────────┐
│ 本地声纹侧车 code/lab/voice/speaker_service.py │   │ 小米 MiMo 云 API              │
│  ThreadingHTTPServer, loopback Host/Origin    │   │ /v1/chat/completions          │
│  /verify /diarize /embed /call/*              │   │  ASR(音频 data URL) / TTS SSE │
│  → CallVoiceRegistry → CallVoiceSession       │   └──────────────────────────────┘
│  → VoiceprintCustody(JSONL/向量) + Voice settings(默认关闭)                      │
└───────────────────────────────────────────────┘
```

架构要点（均为【已确认】）：

- **控制面与媒体面分离**：`src/call-hub.js` 注释明确“本模块不接触麦克风/浏览器，只持有控制会话身份、生命周期与语音文本投递”（`:1-3`）；浏览器端 `CALL` 负责麦克风、VAD、ASR、播放、心跳（`src/client.js:4374-4377`）。
- **单宿主单通话**：`createCallHub` 内部 `active` 单变量 + Promise 队列 `enqueue`（`src/call-hub.js:181-191`），`start` 串行执行（`:276-333`），同一时刻只允许一个通话，语音↔视频仅更新 `mode` 并复用 `controlSid`。
- **控制会话是真实 DSH 会话**：固定放在内置工作区 `Lysmor-Sessions`（`src/call-hub.js:10,193-216`），每次新通话通过 `sessionController.create({workspaceId, sessionId: 'session-'+uuid})` 新建（`:304-310`），挂断保留会话记录；session-state 写入 `{bound:true, control:true}`（`src/index.js:3207-3209`）。
- **旧按会话分支已被主动隔离**：`branchModeFor` / `branchSpeechActive` 对 `callHub.isControlSession(sid)` 恒返回 `false`（`src/index.js:6179-6184,6203-6208`）；当前客户端只调用 `/call/*`，未再调用旧 `/voice/session-mode` 或 `/talk/state`（仅保留 API 常量 `src/client.js:32,42`，无调用点）。
- **三方接入边界**：外部实时通信 SDK 完全未接入；唯一云端语音供应商为小米 MiMo（`src/voice.js:13-22,57-62`）；本地只有 WeSpeaker ONNX 声纹侧车（`speaker_service.py:24-28`）；AI 回复与工具调度由 DSH 宿主 `sessionController`/`agents`/`tools` 提供。

### 1.4 旧独立 `code/video` 架构（仍被启动配置引用）

【已确认】`open_entry.py:31` 将 `("视频通话", "video/server.py", "video")` 列入启动项，`configure.py:43,50` 与根 `config.example.json:17-18` 配置端口 `8003/8004`；根 `README.md:184` 说明 `打开入口.cmd` 已包含视频服务（默认 8003）。因此它仍是当前仓库的一部分，而非仅历史文件。

```text
浏览器 code/video/static/app.js
  ├─ WebSocket /ws?sid=<localStorage callSid>（JSON 文本 + 二进制音频 Blob）
  ├─ MediaRecorder(webm/opus 等) → ws.send(arrayBuffer)
  ├─ 本地摄像头 getUserMedia(video only) 预览（不发送实时视频流）
  │    ├─ 周期 canvas→JPEG → POST /api/look（视觉帧）
  │    └─ 每 3s 320px JPEG → POST /api/presence（只在场检测）
  └─ JSON {status,delta,audio(base64 mp3),reply,error} ← WebSocket
                    │
code/video/server.py (aiohttp, :8003 HTTP / :8004 HTTPS)
  ├─ gate_middleware：回环免口令；非回环需 ?t=/cookie/Bearer + Origin 同源
  ├─ _ws_session：二进制→ffmpeg→faster-whisper/Windows asr_helper；文本/ASR文本→handle_text
  ├─ handle_text → _stream_reply → LLM SSE → 分句并发 TTS（edge-tts，失败退本地 piper）
  └─ 全局 CALL_HISTORIES/ACTIVE_SID/CLIENTS 等内存状态
```

---

## 二、通话主流程

以下按“发起 → 振铃 → 接通 → 媒体建立 → 弱网/设备切换 → 挂断”追踪现行主插件路径；每一步给出文件、符号、行号与证据等级。

### 步骤 0：入口与前置条件

- 【已确认】**入口**：按会话弹窗 `HerPopup` 底部两个按钮（`data-lysmor-call=voice|video`）调用 `HER_CTL.call(kind)`（`src/client.js:5129-5132,5164-5168`）；全局弹窗 `HerCallHUD` 也暴露语音/视频/挂断按钮（`:5406-5409`）；`HER_CTL` 在 `CALL` 初始化时绑定 `HER_CTL.call = startCall`、`hangup = endCall`（`:4985-4987`）。越狱式旧 `HerDock` 入口不再承担通话逻辑；`HerDock` 只做绑定/悬停（`:5006-5051`）。
- 【已确认】**音频解锁**：`startCall` 入口同步调用 `SPEECH.unlock()`（`:4894-4896`），在用户手势中创建/恢复 AudioContext，防止自动播放策略挂起首块 TTS（`:3155-3163`）。
- 【已确认】**就绪检查延迟发生在开麦前**：`CALL.startVad` 先 `fetchJson(API.voiceStatus)`（`:4687`），若 `ready === false` 取 `blockers[0]` 提示并 `endCall()`（`:4689-4695`）。

### 步骤 1：呼叫发起（控制面建立）

1. 【已确认】`CALL.startCall(kind)` 确定 `k = kind === 'video' ? 'video' : 'voice'`，记录按会话弹窗矩形用于 FLIP 动效，取当前 `HER_UI.sid`/`dshCurrentId()` 作为 `originSid`，`POST /call/start {mode, originSid?}`，15s 超时（`src/client.js:4894-4934`）。若本页已在通话且点击另一模式，则走模式切换分支，携带 `callId/callToken` 重新 POST `/call/start`（`:4897-4913`）。
2. 【已确认】服务端路由 `/__lysmor-companion/call/start`（`src/index.js:4747-4759`）经 `readJsonBody` 后调用 `callHub.start({mode, callId, callToken, originSid})`；成功后调用 `sidecarOpenCall(callId, controlSid)`（`:4755`）。
3. 【已确认】`createCallHub.start`（`src/call-hub.js:276-333`）：
   - `normalizeCallMode` 只接受 `voice|video`（`:72-74,277-278`）；
   - `enqueue` 串行化（`:279`）；`ensureWorkspace()` 懒创建 `STATE_DIR/workspaces/Lysmor-Sessions` 并调用 `workspaceRegistry.create(dir, 'Lysmor-Sessions')`，必要时 `setTitle`（`:196-216`）；
   - `expireIfNeeded()` 先清理超时旧通话（`:281,246-251`）；
   - 若已有 `active`：只有相同 `callId` 且相同 `callToken` 才被视为同一持有者（`:284-291`）；同一持有者且控制会话仍存在时仅更新 `mode/updatedAt`，模式改变时触发 `onCallActive`，返回带 token 的快照（`:292-301`）；否则抛 `E_CALL_BUSY`；
   - 新通话：`withTimeout(sessionController.create({workspaceId, sessionId:'session-'+randomUUID()}), 15000, 'CALL_CREATE_TIMEOUT')`（`:305-308`）；`controlSid` 加入 `controlIds`，触发 `onControlCreated`（`index.js:3207-3209` 写 session-state `bound/control`）；尝试 `sc.rename` 为 `语音通话 · HH:mm`（`:313-318`）；
   - 生成 `callId: 'call-'+uuid`、`callToken: uuid`，写入 `active`（`:319-329`）；触发 `onCallActive`（`index.js:3210-3214`：`setVoiceMode(sid,mode)` + `sidecarOpenCall`）；返回 `snapshot(active, true)`（含 `callToken`）。
4. 【已确认】客户端收到 `{ok:true, active:true, callId, callToken, controlSid, mode, workspace,...}` 后 `applyCallState(d)` 写入 `st.callId/st.callToken/st.controlSid/st.startedAt` 与 `HER_UI`（`callKind/callId/controlSid/callWorkspace` 等，`src/client.js:4458-4483`），`startHeartbeat()` 启动 8s 心跳（`:4437-4450,4939`），设 `callPhase='connecting'`（`:4940`），调用 `startVad(k)`（`:4941`）。
5. 【推断】`sidecarOpenCall` 是 fire-and-forget，失败仅标记 `sidecarOpenState`，心跳路由会在后续最多再试一次（`src/index.js:621-640,4767-4769`）；因此侧车未启动不会阻断通话建立，只会导致后续声纹/社交 token 功能降级。

### 步骤 2：振铃（缺失项）

- 【缺失】当前主插件没有 `INVITE`/offer/answer/ringing/被叫接听流程，也没有“等待对方接听”状态；`/call/start` 成功即服务端 `active=true`。前端唯一的等待态是本地媒体准备期间的 `connecting`（`src/client.js:4940`）。
- 【缺失】没有接听/拒接按钮或 API。项目能力边界文档 `dsh-plugin/lysmor-companion/README.md:150` 明确写“不含……来电振铃/接听、多方通话或远程实时视频”。
- 【推断】若评审要求包含“来电振铃/接听”，需作为新能力单独立项；不能按现有控制面补一个 UI 状态就宣称完成，因为缺少被叫端、会话路由与媒体协商。

### 步骤 3：接通与媒体准备

1. 【已确认】`CALL.startVad(kind)`（`src/client.js:4666-4877`）：若浏览器无 `navigator.mediaDevices.getUserMedia`，提示“浏览器不支持录音”并返回 false（不结束服务端通话，靠后续失败/用户挂断/TTL 清理，属边缘缺陷）；若 `st.hands` 已为 true（如 voice↔video 切换）直接复用现有采集；否则构造新的 `v` 状态对象（`stream/actx/analyser/rec/engine/barge/closed` 等）。
2. 【已确认】先清旧流、`SPEECH.stop()`（`:4686`），再 `GET /voice/status`（`:4687`）。服务端 `index.js:4792-4823` 返回 `voiceStatus(cfg)` + `ready/blockers` + `addressee.speaker`（`probeTimeoutMs/rejectThreshold/matchThreshold/provider/probeUrl/diarizeUrl/diarizeTimeoutMs/failCloseOnUnavailable`）+ `bargeGate` + `callBranches`。**状态响应不含 `serviceUrl`/`serviceToken`**（`:4809` 注释与实现）。
3. 【已确认】`getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true, deviceId?:{exact}}})`（`src/client.js:4718-4721`）；`AudioContext` 创建（`:4736-4737`）；绑定 `atrack.onended` 与 `devicechange`（`:4724-4734`）；`v.barge.begin(Date.now())`（`:4739`）；设置 `st.local=true`、`HER_UI` 相位 `listening`（`:4740-4745`）。
4. 【已确认】采集引擎选择：`chooseCaptureMode({AudioWorkletNode, audioContext, AudioContext})`（`:4803-4804`；纯逻辑 `src/audio/capture.js:250-252`）。优先 `createWorkletVadEngine`（异步 `audioWorklet.addModule(blobUrl)`），失败 `.catch` 回退 `startLegacy()`（`src/client.js:4805-4868`）；无 AudioWorklet 时直接 `startLegacy()`。
5. 【推断】“接通”在本实现中并非单一原子事件：服务端在 `/call/start` 成功时就已 `active=true`，而浏览器麦克风真正可用是在 `getUserMedia` 与音频引擎初始化成功后（`startVad` 内）。若此时权限被拒或设备不可用，catch 会 `stopVad(); markMsg(...); endCall()`（`:4870-4875`），再向服务端发 `/call/end` 收尾，避免“幽灵通话”。

### 步骤 4：媒体建立——上行（麦克风 → ASR → 控制会话）

#### 4.1 AudioWorklet 路径（默认）

- 【已确认】Worklet 源码 `WORKLET_SOURCE`（`src/client.js:107`，与 `src/audio/capture.js:32-71` 同源）：`LysmorRmsProcessor` 取 `inputs[0][0]` 单声道 Float32，累计平方和并填充 `Float32Array(6144)`，每累计 ≥6144 帧发 `{rms, frames, samples}` 到主线程（约 128ms@48k / 139ms@44.1k），返回 true 保持运行。
- 【已确认】主线程 `createWorkletVadEngine`（`:873-1474`）：`collector = createPcmCollector({sampleRate: actx.sampleRate||48000, targetRate:16000})`（`:882`）；`machine = createEndpointMachine({minSpeechMs, silenceMs, previewSilenceMs: previewMinMs, reopenMs, maxSegmentMs, previewEnabled})`（`:883-890`）；`tracker = createRequestTracker({prefix:'asr-'})`（`:891`）。
- 【已确认】`onMessage`（`:1382-1437`）每帧：计算 `voiced = rms >= (playback ? duringSpeech : threshold)`；调用 `machine.feed({now, voiced})`；按返回事件 `preview/reopen/final/discard` 调 `handleEvent`（`:1343-1362`）；仅在段活跃期间把 `samples` 推入 `collector`（`:1419-1436`）。VAD 默认常量在主插件为 `threshold=0.045, duringSpeech=0.09, minSpeechMs=350, maxSegmentMs` 来自配置 `voice.asr.maxSegmentMs=30000`，`silenceMs` 来自 `/voice/status`（默认 800），`intervalMs=80` 仅用于旧 MediaRecorder 路径（`:4373,4706-4717`）；纯机器默认值见 `src/speech/asr.js:121-143`。
- 【已确认】`sendFinal`（`:1194-1342`）：`collector.finish()` 取得整段 PCM，`downsampleTo16k`（此处 `fin.samples` 已是 16k；再次调用 16k 原样拷贝，`capture.js:172-177`）→ `encodeWav(samples,16000)` → `bytesToBase64(wav)`。若状态下发 `diarizeUrl` 且样本≥800：先 `probeDiarizeViaHttp(diarizeUrl, samples, session, diarizeTimeoutMs)`（`:1268-1279`）；成功则过滤 `kind==='speech' && duration>=120ms` 的片段（`:1282-1286`），**按顺序串行**对每个片段 `samples.slice(startMs*16, endMs*16)` → WAV → base64 → `postAsr({audio,isFinal:true,requestId,session,clientMode:'worklet'})`（`:1293-1316`）；汇总各段文本后逐条 `deliverText`（`:1325-1331`）。无 diarize/失败时 `fallbackSingle()` 整段 WAV 调 ASR（`:1230-1267`）；纯噪音/无语音时提示并恢复聆听（`:1287,1319-1323`）。
- 【已确认】`postAsr` 在 `startVad` 中定义（`:4839-4855`）：`content-type: application/json`，header `x-lysmor-asr-kind: preview|final`，携带 `x-lysmor-call-token`，URL `/voice/asr?session=<controlSid>[&preview=1]`，15s fetch 超时。`/voice/asr` 服务端路由（`src/index.js:5207-5332`）：限制 JSON 16MB / raw 12MB；解析 base64/校验；**控制会话校验 `callHub.verifyCallOwner(sid, x-lysmor-call-token)`**，失败 409 `E_CALL_OWNER`（`:5272-5279`）；按 sid 维护 `createRequestTracker` LRU 1024，低水位 requestId 直接 `dropped:true`（`:5184-5202,5280-5287`）；预算默认 `ASR_BUDGETS {previewMs:1500, finalMs:4000}`（`src/speech/asr.js:52`，可用环境变量覆盖）；`transcribe(cfg,{audio,mime,signal})`（`src/voice.js:629-641`）→ `buildAsrRequest`（`:295-308`）→ MiMo `/chat/completions`；超时 504 `E_TIMEOUT_UPSTREAM`；错误映射为 `asrErrorText`（`client.js:621-631`）。
- 【已确认】ASR 结果回到客户端后，`deliverText`（`client.js:4498-4581`）向 `/voice/say` POST：`session=controlSid`、`text`、`utteranceId`、`callToken`、可选 `turnBefore/t0/seq/epoch`、脱敏后的 `addressee` 证据白名单（`inCall/ownerScore/wakeWord/duringPlayback/speechMs/echoRisk/speakerKey/speakerLabel/personId/voiceToken/profileMatched/owner/diarized/segmentStartMs/segmentEndMs`），15s 超时。失败则 `callPhase='degraded'` + 提示 + `bargeOutcome('fallback')`。

#### 4.2 MediaRecorder 回退路径（旧浏览器 / Worklet 失败）

- 【已确认】`startLegacy()`（`client.js:4746-4802`）用 `AnalyserNode(fftSize=1024)` 每 80ms 算 RMS；`startRecorder`（`:4584-4639`）用 `MediaRecorder`，优先 `audio/webm;codecs=opus`；`onstop` 得到 Blob → `blobToWav16k`（`:5461-5480`，新建 AudioContext `decodeAudioData` + OfflineAudioContext 重采样 16k）→ raw WAV POST `/voice/asr`，并同样采集 `collectAddresseeEvidence` 证据后 `deliverText`。
- 【已确认】默认配置 `voice.asr.preview=false`（`src/config.js:141-152`），所以正常情况下 preview 端点不会被客户端触发；`/voice/asr` 对 preview 使用独立限流桶（`middleware.js:34-47,233-242`）。

#### 4.3 服务端 `/voice/say` 控制分支与 AI 投递

- 【已确认】`/__lysmor-companion/voice/say`（`src/index.js:5432-5617`）：解析 session/text；先判 `callHub.isControlSession(sid)`；若真则：
  1. `callHub.verifyCallOwner(sid, body.callToken)` 失败返回 409（`:5443-5447`）；
  2. 若带 `addressee` 对象：先若存在 `voiceToken` 且有 active callId，`await speakerSidecarPost('/call/utterance', {call_id, token: voiceToken, text, utterance_id}, 2500)`（`:5452-5463`），成功则用返回的 `label.text/label.label` 覆盖本地展示 `speakerLabel`（不覆盖 `owner/profileMatched/wakeWord/ownerScore`），并构造 `social` 摘要（`:5464-5472`）；
  3. `ctrlCfg = loadConfig().addressee`；`ctrlGate = controlVoiceprintDecision(text, ctrlRawAd, ctrlCfg)`（`call-hub.js:84-114`）；不放行返回 200 `{ignored:true, route:{route:'none',reason,...}}`，不调用 `handleSay`（`index.js:5474-5485`）；
  4. 若首条消息且 `active.originSid` 未发送过背景，取 `recentTalkWindowFor(originSid,{excludePlugin:true})` 最近 6 条拼 `originBrief`（`:5487-5494`）；
  5. `await callHub.handleSay({session,text,utteranceId,callToken,originBrief})`（`:5495`）；错误映射 502/409/400；
  6. 若接受且非 ignored/backchannel/none，按 `utteranceId` 去重（`callAckSent` Map ≤256）入队短 ack 到 `speakQueue`（`queueSpeak`、`speakSeq += 1`，kind `ack`，lane `work`，phase `ack`）（`:5502-5515`）；
  7. 返回 `out`（可带 `social`）。
- 【已确认】`callHub.handleSay`（`src/call-hub.js:378-422`）：校验 `isControlSession`、空文本、`callToken`（若提供）；`classifyControlUtterance`（`:117-123`）将纯附和/应答归 `backchannel` 忽略，纯停止词归 `stop`（若 `isControlBusy` 则 `cancelControl(sid)` 调 `sessionController.cancel`），其余：`mode = busy ? 'steer' : 'queue'`（`:397-398`），16k/15s `AbortController`，`await sc.prompt({sessionId: sid, requestId, mode, content:[{type:'text',text:promptText}]}, signal)`（`:402-412`）；首条消息拼接 `originBrief` 后置 `originBriefSent=true`（`:406-411`）；返回 `route:'work', admission: steered/accepted`。
- 【已确认】控制会话的回复不走流式长文朗读：`branchSpeechActive`/`branchModeFor` 对 control 返回 false（`index.js:6179-6184,6203-6208`）；`speakStreamFrame` 对 control 直接 return（`:2480-2481`）；轮末 `agent/turn-stopping` 钩子（`:2857-2930`）命中 `callHub.isControlSession(sid)` 时调 `enqueueControlCallFinalText(sid, v, finalTurn, finalText)`（`:2927`）：读 `callBranches.speechMaxChars`（默认 96，夹 24..400，`config.js:59-84`），`renderCallSpeech`（`src/turn/call-speech.js:116-160`）提取/裁剪口语稿，调用 `enqueueTurnFinalText` 切句入 `speakQueue`（`index.js:2822-2832,2712-2820`）。

### 步骤 5：媒体建立——下行（TTS → WebAudio 播放 → 打断）

1. 【已确认】`HerSpeakWatcher`（`client.js:5504-5554`）：通话中 `targetSid = controlSid`、`allow = true`（不要求当前查看会话 bound）；首次轮询 `init=1` 只取游标不回放；之后每 400ms GET `/voice/queue?session=<target>&since=<cursor>`（`:5532-5550`）。处理 `cut` 项时 `SPEECH.stop()`；有文本项则 `SPEECH.meta` + `SPEECH.enqueue({text,_id})`。
2. 【已确认】`SPEECH` 引擎（`client.js:3133-3618`）：`/voice/queue` 返回 `concurrency` 时 `setConcurrency`（1..4，默认 2）；`enqueue` 建 item（`seq/order/chars/gen/requestBody/...`），`pumpFetch` 启动 `startFetch`：`POST /voice/stream`（`API.voiceStream`），`AbortController` + 12s stall 定时器（每次读活动重置，`:3420-3498`）；响应可为 SSE 或 JSON，`readStream` 解析 `data:` 行，收 `msg.pcm` base64 入队；流结束 `item.received=true` 触发 `pumpSchedule`（`:3481-3488`）。
3. 【已确认】服务端 `/__lysmor-companion/voice/stream`（`index.js:5750-5798`）：解析 `{text}` 或 `{session,messageId}`（缓存文本 `msgText`）；写入 SSE 头；`new AbortController` 监听 `res.on('close')` 中止上游；先发 `{ready:true,sampleRate:24000}`；`await streamSynthesize(cfg,{text,signal,onChunk})`；每块发 `{i,pcm}`，结束 `{done:true}` 或 `{error,...}`。
4. 【已确认】`src/voice.js` `streamSynthesize`（`:546-626`）：`resolveVoice` 取配置；`stripForSpeech` 截断清洗；`buildStreamTtsRequest` 固定预设模型 `mimo-v2.5-tts`、`audio.format='pcm16'`、`stream:true`（`:263-278,89-91`）；`fetch(v.baseUrl+'/chat/completions')` 带 `api-key` 与 `Authorization: Bearer`；读 SSE 行解析 `choices[0].delta.audio.data`（`parseStreamDelta` `:283-292`），每块回调 `onChunk`；`v.timeoutMs` 默认 60s 作为总超时；不支持 reader 或非 SSE 时退回整段 JSON（`:575-614`）。
5. 【已确认】客户端 `SPEECH.pushPcm`（`client.js:3285-3330`）：base64→bytes→Int16 小端→Float32（除以 32768）→`ctx.createBuffer(1,n,24000)`→`BufferSource→gain→destination`；按句 `seq` 排序调度（`pumpSchedule` `:3332-3353`）；`ctx.state==='suspended'` 尝试 `resume()` 并提示“声音被浏览器暂停了…”（`:3294-3299`）。`/voice/played` 进度回报：播放期间每 100ms ticker 计算当前 item 偏移，按 200ms 节流 + 句末强制上报（`:3135,3210-3266,5379-5428`）。
6. 【已确认】打断/全双工：`installBargeIn` 全局 pointerdown/keydown 若 `SPEECH.isAudible()` 直接 `SPEECH.stop()`（`:3867-3873`）；VAD 播放中阈值提高到 `duringSpeech=0.09`（`:4373`），`createBargeLocal`（`:3826-3854`）与纯 `src/barge.js:12-66` 同参数：`warmupMs=3000` 热身、首有声帧 `duck`（`SPEECH.duck()`：gain 归零 + `ctx.suspend()`，队列保留）、连续有声 ≥500ms `suspend`、≥2s `commit`（本地 `SPEECH.stop()` + `reportInterrupt(controlSid, playedMs, {cancel:false})`，`:4772-4781,4831-4838`）、2s 内静音 `resume`（`:3500-3525`）。Worklet 路径还可启用播放态声纹门（`bargeGate`）：仅当证据明确 `owner` 才允许 suspend/commit，旁人/未知/超时只 duck 后恢复（`:909-1162`）。
7. 【已确认】`reportInterrupt` 发 `POST /interrupt {session, played_ms, cancel:false}`（`:3856-3865`）；服务端 `/interrupt`（`index.js:5620-5655`）只记录 `played_ms`/`lastInterrupt`、`cutSpeech(sid)` 清未播队，默认 `interrupt.bargeCancels=false`（`config.js:91`），不取消控制会话当前轮次。

### 步骤 6：视频模式分支

- 【已确认】`CALL.startCall('video')` 与语音发起完全同路径，仅 `mode='video'`。服务端 `callHub.start` 若同持有者已有通话则只改 `active.mode='video'` 并触发 `onCallActive`，复用 `controlSid/callId`（`call-hub.js:292-301`）；`setVoiceMode` 对 control 通话只确保 `callSessionIds` 存在，不启动旧 Talk/branch（`index.js:2087-2101`）。
- 【已确认】客户端 `applyCallState` 将 `callKind='video'`、`call=true`；`HerVideoCall` 的 `open = herCallIs('video') && herCallOn() && HER_UI.call === true`（`:5177`）；进入时 `getUserMedia({video:{width:320,height:240[,deviceId:{exact}]}, audio:false})`（`:5186-5189`），把流赋给 `<video muted autoPlay playsInline>`（`:5191,5233`），Live2D 舞台优先级 20（`:5232`）。离开/切换模式时 effect cleanup 停止所有 video tracks 并清 `srcObject`（`:5211-5216`）。
- 【已确认】视频窗不发送任何帧给服务端或模型；**主插件无视频帧上传代码**。这一点与旧 `code/video` 不同：旧页会每若干秒把 canvas JPEG POST `/api/look` 给视觉模型，但也不是实时视频流。

### 步骤 7：弱网、超时与设备切换

- 【已确认】心跳：`startHeartbeat` 每 8s `POST /call/heartbeat {callId, callToken}`，`postJson` 5s 超时（`client.js:4437-4450`）；成功返回 `active:false` 或 `callId` 变化则 `remoteEnded()`；连续 2 次失败/异常 `markDegraded('网络不稳定')`（`:4444,4448`），恢复成功 `hbFails=0` 并清该降级文案（`:4445-4446`）。
- 【已确认】服务端 TTL：`createCallHub` 默认 `ttlMs=60000`（可 `LYSMOR_CALL_TTL_MS>=50` 覆盖，`call-hub.js:169-172`）；`state()`/`heartbeat()`/`start()` 先 `expireIfNeeded()`，若 `now-updatedAt >= ttlMs` 调 `finishActive('expired')`（`:246-251,335-352`）：先 `onCallEnded(controlSid,'expired')`（`index.js:3215-3219`：`setVoiceMode(sid,'off')` 清流/队列并 `cutSpeech`，再 `sidecarEndCall`），再清 `active` 与 `controlIds`（`:236-244`）。
- 【已确认】客户端监控：`CALL.ensureMonitor` 首次调用（`applyVoice` 中，`client.js:5555-5569` 调 `CALL.ensureMonitor`）立即 `poll()` 并每 2.5s GET `/call/state`（`:4946-4983`）；若服务端 active 且非本页持有，`applyCallState(d)` 并标记 `callDegraded='另一标签页正在通话'`；服务端 inactive 而本地以为在通话则 `remoteEnded()`。
- 【已确认】`remoteEnded()`（`:4485-4495`）清心跳、`stopVad()`、`SPEECH.stop()`、清 `callId/token/controlSid`、重置 UI；不发送 `/call/end`（因为远端/服务端已结束）。
- 【已确认】麦克风设备切换 `HER_CTL.setAudioDevice(id)`（`:4989-4993`）：写 `HER_UI.audioDeviceId`，若本地通话中则同步 `stopVad(); startVad(ck)`；`startVad` 用新 `deviceId:{exact}` 重新 `getUserMedia`。`devicechange` 事件只调 `refreshDevices()` 刷新列表（`:4732-4734`），不会热迁移正在采集的轨道。
- 【已确认】摄像头设备切换 `HER_CTL.setVideoDevice(id)` 只改 `HER_UI.videoDeviceId` 并 `herEmit()`（`:4994`）；`HerVideoCall` 的 effect 依赖 `[open, HER_UI.videoDeviceId]`（`:5217`），触发 cleanup 停旧流再以新 deviceId 重开（`:5181-5217`）。HUD/视频窗的设备下拉分别列 `audioInputs/videoInputs`（`:5246-5253,5414-5417`），输入来自 `refreshDevices` 的 `enumerateDevices`（`:4413-4432`）。

### 步骤 8：挂断

- 【已确认】`CALL.endCall()`（`client.js:4879-4892`）：保存 `callId/callToken`；`clearHeartbeat()`；`stopVad()`（清 VAD timer、移除 devicechange 监听、断开 onended、stop MediaRecorder、关闭 worklet engine、断 port、revoke Blob URL、断开 source、停止 tracks、关闭 AudioContext，`:4641-4663`）；`SPEECH.stop()`（`gen++`、上报已播边界、abort 所有 fetch、淡出并停止 sources，`:3531-3571`）；清本地 `st`/`HER_UI`；`if (cid) postJson(API.callEnd,{callId:cid,callToken:tok},6000).catch(()=>{})`（fire-and-forget）。
- 【已确认】服务端 `callHub.end`（`call-hub.js:355-362`）在队列中检查 `active && callId && token && callId===active.callId && token===active.callToken`，匹配才 `finishActive('user')`；否则幂等返回当前快照（不误挂别人的通话）。`/call/end` 路由在确实离开 active 时调 `sidecarEndCall(beforeCallId)`（`index.js:4781-4785`）。
- 【已确认】`finishActive`（`call-hub.js:236-244`）：先 `onCallEnded(old.controlSid, reason)`（清语音模式/队列/流 + sidecar end），再 `active=null`、`controlIds.delete(old.controlSid)`。控制会话本身不删除、不归档（`design-detached-call-control-2026-12-18.md:18`；代码未发现删除调用）。
- 【已确认】客户端无 `beforeunload/pagehide` 结束上报（全文件检索无监听）；设计文档明确让 TTL 清理（`design-detached-call-control-2026-12-18.md:90`）。这意味着直接关标签页/浏览器崩溃后，服务端要等 TTL（默认 60s）过期才释放 active。

### 步骤 9：旧 `code/video` 路径（独立对照）

1. 【已确认】前端页面加载即 `connectWS()`（`code/video/static/app.js:317-321`）：`new WebSocket(`${proto}://${location.host}/ws?sid=${callSid}`)`，`callSid` 来自 localStorage UUID（`:298-312`）；断线指数退避重连（`delay=min(12000,900*1.8^(retry-1 capped 5))`，`:326-334`）；服务端 `_ws_session`（`code/video/server.py:3141-3257`）在 `COMPANION.on` 时阻止普通用户端接入（pet/panel 除外），发送 `{type:'ready'}`（`:3190`）。
2. 【已确认】语音发起：点击麦克风 `startRecording`（`app.js:1066-1131`）：`ensureMicMeter()` 先 `getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}})`（`:210-212`）；`MediaRecorder` 优先 `audio/webm;codecs=opus`（`:1053-1064`）；`recorder.start(200)`，`onstop` 得 Blob 后 `ws.send(await blob.arrayBuffer())`（`:1123`）；若 socket 非 OPEN 提示“刚才那段没发出去”并重连（`:1113-1118`）。非安全上下文手机用 `<input capture>` 上传 `/api/voice`（`:959-1021`）。
3. 【已确认】服务端 `_ws_session` 收到 BINARY（`server.py:3191-3237`）：发 `status:listening` → `transcribe_audio(bytes)`（`:2145-2182`：写临时 webm → `ffmpeg` 转 16k 单声道 wav → `ASR_SEM(2)` 下 `faster-whisper`，失败回退 `asr_helper.exe`/Windows 识别 → finally 删临时文件）→ 空文本/疑似回声/噪声过滤 → 设置 `WAKE_STATE['until']=now+25` 声纹通过后的连续对话窗口 → `handle_text(ws, history, text, staging_key, remember, is_pico)`。
4. 【已确认】`handle_text`（`:2325-2410`）：发 `status:thinking`；记忆纠错/视觉意图分支；`_stream_reply`（`:2241-2322`）：`llm_stream`（`:2185-2239`）读 DeepSeek/LLM SSE 增量 → 分句 → 并发（Semaphore 3）`tts_base64`（`:2076-2130`：Edge TTS `zh-CN-XiaoyiNeural`，2 次各 6s 超时，失败用本地 piper `local_tts.synth_mp3`；LRU `_TTS_CACHE` max 64 仅缓存≤40字 edge 成功句）→ 逐句 `ws.send_json({type:'audio',audio:base64,format:'mp3',seq,turnId})`；同步发 `delta`，结束发 `reply` + `status:idle`。失败抛 `error` 并回 idle（`:2406-2410`）。
5. 【已确认】视频/视觉：`startCam`（`app.js:1688-1748`）`getUserMedia` 仅 `audio:false,video:{facingMode,width,height,frameRate}` 本地预览；`captureFrame`（`:1477-1525`）把 `<video>` 画到 canvas→JPEG Blob→`POST /api/look`（服务端 `api_look` 只保存 `WEB_LAST_FRAME` 内存帧，`:4284-4297`）；`presencePing`（`app.js:1439-1465`）每 3s 发 320px JPEG 到 `/api/presence`；无任何实时视频流。
6. 【已确认】无传统挂断语义；断开 WS 时路由结束，若 `remember` 则 `_flush_staged('video_call', staging_key)` 补刷记忆（`server.py:3247-3252`）；`api_voice`/`api_chat` 则按 HTTP 请求−响应处理并写内存历史（`:3788-3845`）。

---

## 三、状态机与数据结构

### 3.1 服务端全局通话状态（`call-hub.js`）

```text
        ┌──────────────┐   start(mode) 且无 active / 旧 control 不可见   ┌────────────────────┐
        │   IDLE       │ ───────────────────────────────────────────────▶ │ ACTIVE (唯一单例)   │
        │ active=null  │                                                │ {callId,callToken,  │
        └──────────────┘ ◀────────────── finishActive(reason) ─────────── │ mode,controlSid,    │
               ▲                                                         │ workspace,originSid,│
               │                                                         │ startedAt,updatedAt}│
               │                                                         └─────────┬──────────┘
               │                                                                   │
               │   end(匹配 callId+token) / TTL 到期 / dispose / control 会话消失       │
               │                                                                   ▼
               │                                                    start(同 callId+callToken)
               │                                                    → 复用/切 mode，不换会话
               │                                                    heartbeat(匹配) → updatedAt=now
               └─────────────────────────────────────────────────────┘
       状态补充：onCallActive(mode 改变/新建) → setVoiceMode + sidecarOpenCall
                 onCallEnded → setVoiceMode(off) 清流/队列 + sidecarEndCall
```

- 【已确认】持久状态（`session-state.json`）：控制会话被写 `{bound:true, control:true}`（`index.js:3207-3209`）；`isActiveSession` 对 `control===true` 直接放行，不占 `__primary`（`index.js:229-237`）；控制会话禁止解绑/接管（设计文档与 `/rational` 路由逻辑，`design-detached-call-control:75`）。
- 【已确认】并发模型：Node 单线程事件循环 + `callHub` 内部 `chain = Promise.resolve()` 串行队列（`call-hub.js:184-191`）；`start/state/heartbeat/end/dispose` 全入队，避免并发 `start` 创建两个控制会话。`ensureWorkspace` 用 `workspacePending` 单飞（`:196-216`）。`handleSay` 不入 `enqueue`（直接异步 prompt），依赖 `sessionController.prompt` 与宿主自身并发控制；`isControlBusy` 由宿主 `workStates.has(sid) || isTurnActive(sid)` 提供（`index.js:3220`）。
- 【已确认】`active` 字段：`callId`、`callToken`（UUID，仅在 start/resume 响应带出，`snapshot(includeToken)`）、`mode: voice|video`、`controlSid`、`workspace:{id,title,path}`、`originSid`、`originBriefSent`、`startedAt`、`updatedAt`（`call-hub.js:319-329,218-234`）。

### 3.2 客户端状态机（`CALL` / `HER_UI`）

```text
UI callPhase:
  idle ──startCall→ connecting ──vad就绪→ listening ──ASR完成/发送→ thinking
    ▲                  │                    ▲                         │
    │                  │失败/无权限/endCall   │ say ignored / ASR失败     │ TTS播放/被接受
    │                  ▼                    │                         ▼
    └── remoteEnded / endCall ── degraded ◀── 识别失败/TTS失败/2次心跳失败/非持有页观察 speaking
                                      │
                                      └─ 成功播报/聆听恢复（部分路径）

本地所有权标志 (CALL.st)：local=true 持有麦克风/VAD；local=false 仅观察其他标签页 HUD
handsfree (st.hands=true) 与 vad 状态对象绑定；starting/switching 单飞防重入
```

- 【已确认】`HER_UI` 字段（`client.js:3061`）：`call/callKind/callPhase/callSince/callId/controlSid/callToken/callDegraded/queueDepth/callWorkspace/audioInputs/videoInputs/audioDeviceId/videoDeviceId` 等；其中 `callKind` 为 `''|'voice'|'video'`，`herCallOn()` 判断非空（`:3070-3071`）。
- 【已确认】`CALL.st` 字段（`:4378-4382`）：`callId, callToken, controlSid, startedAt, local, starting, switching, hbFails, media, chunks, rec, hands, vad, toastTimer, hbTimer, monitorTimer, speechSub, monitorStarted, thinkAt`。
- 【已确认】相位写入点：`connecting` 于 startCall `:4940`；`listening` 于 applyCallState `:4479`、startVad 成功 `:4744`、ASR/ignored/finish 回调 `:4556-4573,4780,4837,1213,1256-1257,1322`；`thinking` 于 startRecorder onstop `:4606`、sendFinal `:1236,1288`、deliverText 等待；`speaking` 由 `SPEECH.subscribe` 驱动 `:4951-4954`；`degraded` 由 `markDegraded`（`:4402-4406`）及 `herCallLabel` 读取 `callDegraded`（`:3079-3086`）；watchdog 在 monitor poll 中 25s 将卡住的 `thinking` 拉回 `listening`（`:4968-4972`）。
- 【已确认】观察者/多标签页：`ensureMonitor` poll 中若 `!st.local` 且服务端 active，则 `applyCallState` 并 `markDegraded('另一标签页正在通话')`（`:4960-4967`）；点击同类型 `startCall` 在 `!st.local` 时直接提示“通话已在其他标签页进行，请在发起页面继续或挂断”（`:4899-4902`）。

### 3.3 ASR 端点状态机（`src/client.js` 内联 + `src/speech/asr.js`）

```text
IDLE ──voiced──▶ SEG_ACTIVE (voicedMs 累计)
  ▲                 │ 静音达到 silenceMs / maxSegmentMs
  │                 ├─ voicedMs < minSpeechMs → discard
  │                 └─ voicedMs ≥ minSpeechMs → final (isFinal:true)
  │
  └─ reopen: preview 后 silenceMs 内再次 voiced → 重新接续（emit reopen）

请求水位 RequestTracker：next() 单调递增 → accept(id) 只接受 seq > acceptedSeq（拒绝过期/并发旧响应）
```

- 【已确认】`createEndpointMachine`（`src/speech/asr.js:134-333`）：默认 `minSpeechMs=350, silenceMs=700, previewSilenceMs=400, reopenMs=800, maxSegmentMs=15000, previewEnabled=false`；实际主插件通过 `acfg` 覆写：`silenceMs` 来自配置默认 800、`maxSegmentMs` 30000、`previewMinMs` 400、`reopenMs` 800（`client.js:4706-4717`；`config.js:141-152`）；事件类型 `preview/reopen/final(含 maxSegment:true)/discard`（`asr.js:178-189,255`）。
- 【已确认】`createRequestTracker`（`asr.js:62-119`）：`acceptedSeq` 单调水位；客户端 `sendPreview/sendFinal` 与服务端 `/voice/asr` 各维护一份（服务端 `asrTrackers` LRU 1024，`index.js:5184-5202`）；客户端响应回来仍用 `tracker.accept(res.requestId||rid)` 二次过滤（`client.js:1183-1187,1245-1246,1308-1310`）。
- 【已确认】端点机异常保护：`advance` 内 `guard<64` 防死循环（`asr.js:196-261`）；`feed` 对 `now < lastNow` 钳制（`:271-272`）。合并语义 `shouldMerge(gapMs, windowMs=1500)`、`mergeTranscript` 仅存在于纯逻辑模块与测试；主插件内联注释明确“pending-turn 1.5s 合并尚未接线，避免已 deliverText 首段被二次提交造成重复 turn”（`client.js:1192-1193`）。

### 3.4 打断与播放状态机（`barge.js` / `client.js` / `SPEECH`）

```text
barge machine (speaking=true 时):
  idle ──首 voiced 帧→ duck ──连续有声≥500ms→ suspended ──连续有声≥2s→ committed
    ▲                    │静音(任意长短)                 │静音
    └── reset ───────────┴── resume（<400ms 标 backchannel；≥500ms 到 suspended 则 2s 内 resume）
    warmupMs=3000：前 3 秒不判打断（AEC 热身）

SPEECH 队列：enqueue 按 seq 预取（并发≤2）→ pumpSchedule 仅队头可入 WebAudio 时间线
  duck: gain=0 + ctx.suspend()（位置冻结）
  resume: 200ms 线性恢复 gain 1
  stop: gen++、abort 在途 fetch、40ms 淡出后停 sources、清未播 item、played 上报
```

- 【已确认】`barge.js:12` `BARGE_DEFAULTS={minVoiceMs:500,resumeMs:2000,warmupMs:3000,backchannelMs:400}`，与 `client.js:3132` `BARGE` 常量一致；测试 `barge.test.mjs` 比对常量。状态字段 `state: idle|duck|suspended|committed`、`voicedSince/suspendedAt/armAt`（`barge.js:16-19`）。
- 【已确认】扬声器门状态（Worklet 内）：`gate = null|'pending'|'owner'|'other'|'unknown'`，`pendingEvents` 暂存 suspend/commit，`duck` 不等待门直接执行；`owner` 才放行 suspend/commit，其他 verdict 取消/恢复（`client.js:909-1162`）；`GATE_MIN_VOICED_MS=300`、`GATE_MAX_SECONDS=4`、默认 `reject=0.45, match=0.7, timeout=600ms`（`:913-917`）。

### 3.5 语音队列、播放账本与打断数据结构

| 结构 | 位置 | 字段/语义 |
|---|---|---|
| 队列项 `speakQueue` item | `index.js:2317-2327`、`:5509-5511`、`:2077-2081` | `{id:'sp-'+seq, seq 单调递增, lane:'work', kind:'ack'|'final'|'chat', turn, sentenceId, text, chars, at}`；`cut` 标记 `{id:'cut-'+seq, seq, cut:true, at}` |
| `queuedBySession` / `spokenByTurn` / `spokeTurns` | `index.js:2251-2268,2277-2286`；`played` 路由 `:5380-5428` | `queuedBySession: Map<sid,Map<sentenceId,{turn,text,chars,truncated?}>>`；`spokenByTurn: Map<sid,Map<turn,{turn,items:[{sentenceId,text,offsetChars,turn}]}>>`；`spokeTurns: Map<sid,{turn,at,text}>`；客户端 `/voice/played` 上报已播字符边界才登记“已播”，不把入队当已播（`:5401`） |
| `streamSpeech` / `cur` | `index.js:2198-2250,2474-2530` | `{attemptId,turn,work,spoke,buf,emitted,sentenceSeq,queued,pending,graceTimer,maxChars,speechOpts,graceMs}`；`markWorkTurn` 遇到工具调用即撤销本轮流式朗读 |
| `playbackState`(截断) | `index.js:5392-5400` | `{lane,sentenceId,offsetChars,ducked:false,updatedAt,itemId?}`；只保存最近快照 |
| `SPEECH` item | `client.js:3598-3602` | `{key,seq,order,sentenceId,lane,turn,session,chars,gen,requestBody,started,received,failed,scheduledAll,chunks,fetchDur,duration,audioStart,audioEnd,pendingSrc,lastPushedSrc,lastReportAt,finalReported,resolveDone,resolved}` |
| 客户端 `CALL.st` / `v` | `client.js:4378-4382,4676` | `v={stream,actx,analyser,buf,rec,recording,startedAt,lastVoiceAt,timer,barge,engine,closed,asrCfg}` |
| `callHotState` / `callAckSent` / `callFinalDispatched` | `index.js:2073-2075,6502-6520` | 旧分支热控制有界状态（最近已说4/最近指令）、ack 去重 Map≤256、终稿派发去重 Map≤256（120s TTL） |

### 3.6 声纹侧车与社交域状态

- 【已确认】`CallVoiceRegistry`（`code/lab/voice/call_voice_runtime.py:320-351`）：`_lock=RLock`，`_calls` 活动会话 `rec={call_id,root,store,custody,session,created_at,last_used,lock,enabled_by_override}`；`_tokens: Map<token,{call_id,payload(含 embedding),expires_at,seq}>`；`_clusters: Map<call_id,{prototypes:[{cluster,centroid,count}],next}>`；`_opt_out: Map<call_id,set<cluster>>`；`_ended` 记录结束的 callId 24h/4096 条防复用。常量：`TOKEN_TTL_SECONDS=180`、`CALL_TTL_SECONDS=7200`、`MAX_CALLS=128`、`MAX_TOKENS=1024`、`MAX_CLUSTERS=64`（`:33-44`）。
- 【已确认】`CallVoiceSession`（`runtime/fish_runtime/lifekernel/social/call_voice_session.py:620-723`）：每通话一个实例；`_clusters/entry` 保存说话人标签/样本/状态；`_queue=queue.Queue()` + daemon worker 线程懒启动做异步落库；`_outcomes/_public_results` 保存异步任务结果快照；`_ended` 后 fail-closed。`effective_enabled = enabled && policy!=None && !_ended && !_policy_denied && !_globally_denied()`（`:726-729`）；`process_utterance`（`:2074-2360+`）按顺序做：拒绝原始音频字段→cluster 校验→禁用/无效策略 fail-closed→拒绝词 opt-out（零落库）→全局拒绝→质量门槛→孤立 cluster 拒绝→声纹匹配（confirmed/ambiguous/unknown）→标签与异步持久化任务。
- 【已确认】同意默认值：`voice_settings._defaults()` `enabled:False, notice_text=DEFAULT_NOTICE_TEXT, scope:['enroll','auto_update'], auto_update:True`（`voice_settings.py:41-49`）；`call_consent_policy` 在 enabled=False 时返回 None，否则生成 `method:'in_call_notice', notice_ref:'call:'+call_id, scope:['enroll', ('auto_update')?]` 与 evidence（`:248-283`）。侧车 `_diarize_payload` 只要有 `call_id` 且 `effective_enabled` 才 `augment_diarize_segments` 签发一次性 `voiceToken`（`call_voice_runtime.py:636-700`）；token 在 `/call/utterance` 中 `consume_token` 立即删除（`:576-590,715-727`）。
- 【已确认】侧车响应脱敏：`sanitize_result` 递归移除 `embedding/vectors/path/paths/audio/wav/...` 等禁止键（`call_voice_runtime.py:91-104,263-301`）；`_diarize_payload` 显式 `seg.pop('embedding')/.pop('quality')`（`speaker_service.py:523-528`）。
- 【已确认】旧分支状态：`createCallBranchManager`（`src/turn/call-branches.js:72-209`）`branches: Map<lockKey,BranchRecord>`、`byChild`、`records`（上限300）、`pending: Map<childId,entry>`、`locks: Map`，记录 `state:'active'|'frozen'`、`baseSeq`（最后 `turn/end` seq，`branchConversationVersion` `:23-43`）、`frozenReason/frozenAt`；`withLock` 串行 key；`armPending` 超时默认 2500ms 并 `host.interrupt`（`:142-176`）。该模块仅旧按会话通话在 `branchModeFor`/`branchSpeechActive` 为真时使用，全局控制会话恒为 false。

### 3.7 对外接口与配置清单

#### A. 主插件同源 HTTP 路由（均经 `guardRoute`，`src/index.js:3812-3834`）

| 路由 | 方法 | 入参/返回关键字段 | 鉴权/限制 | 实现位置 |
|---|---|---|---|---|
| `/call/state` | GET | `{ok,active,callId,mode,controlSid,workspace,originSid,busy,startedAt,updatedAt,ttlMs}`（**不含 callToken**） | routeGuard 读规则：回环或 token；无 token 不返回 | `index.js:4737-4746`；`call-hub.js:335-341,218-234` |
| `/call/start` | POST | `{mode, callId?, callToken?, originSid?}` → 快照+`callToken`；错误 `E_CALL_BUSY` 409 / `BAD_MODE` 400 / 无宿主 503 | 写：同源/sec-fetch-site/token；无额外 token | `index.js:4747-4759`；`call-hub.js:276-333` |
| `/call/heartbeat` | POST | `{callId,callToken}` → 快照（无效返回 active:false） | 写规则 + callHub 双匹配 | `index.js:4760-4773`；`call-hub.js:343-353` |
| `/call/end` | POST | `{callId,callToken}` → 快照（不匹配幂等不结束） | 写规则 + 双匹配 | `index.js:4774-4789`；`call-hub.js:355-362` |
| `/voice/status` | GET | `voiceStatus(cfg)` + `ready/blockers` + `addressee` 下发的 speaker 配置（不含 serviceUrl/token）+ `callBranches` 状态 | GET 规则 | `index.js:4792-4823` |
| `/voice/asr` | POST raw WAV 或 JSON `{audio,isFinal,requestId,session,clientMode}` | `{ok,text,isFinal,requestId,latencyMs,dropped?}` / 错误码 400/409/413/429/504/502 | POST；独立限流 asr 10/min、preview 30/min；JSON≤16MB、raw≤12MB；控制会话校验 callToken | `index.js:5207-5332`；`middleware.js:34-47` |
| `/voice/say` | POST | `{session,text,utteranceId?,callToken?,addressee?...}` → 控制分支 `{ok,control,ignored?,route,admission,ack?,requestId?,social?}` | POST；限流 say 30/min；控制会话校验 callToken；声纹门 | `index.js:5432-5617` |
| `/voice/queue` | GET `session&since`/`init=1` | `{ok,items:[...],count,cursor,concurrency,streamSpeak}` | GET 规则；无 callToken | `index.js:5353-5375` |
| `/voice/played` | POST | `{session,lane,sentenceId,offsetChars,itemId?,at}` | POST 规则；无 callToken | `index.js:5379-5428` |
| `/interrupt` | POST | `{session,played_ms,cancel?}` → `{ok,cut,cancelled,why}` | POST 规则；无 callToken | `index.js:5620-5655` |
| `/voice/stream` | POST | `{text}` 或 `{session,messageId}` → SSE `ready`/`pcm`/`done`/`error` | POST 规则；**无独立限流桶** | `index.js:5750-5798` |
| `/voice/speaker/probe` | POST | `{session,audio(base64 WAV)}` → `{ok,ownerScore}` / `E_SPEAKER_UNAVAILABLE` | 4MB body / 2MB audio / JSON 限；active session + addressee/speaker 配置；代理侧车 | `index.js:4844-4971` |
| `/voice/speaker/diarize` | POST | `{session,audio,callId?}` → `{ok,durationMs,speechMs,noiseMs,segments:[...]}` | 同上；侧车返回可能带 `voiceToken`；代理超时 8s 默认（配置另限） | `index.js:4973-5075` |
| `/voice/tts` | POST | `{text,style?,mode?,prompt?,voice?}` → `{ok,audio,mime,ms,cached}` | 限流 tts 30/min | `index.js:5166-5178`；`voice.js:519-538` |
| `/voice/speak-mode` / `/voice/session-mode` / `/talk/state` / `/voice/meeting/notes` 等 | GET/POST | 旧按会话或兼容接口 | routeGuard；新客户端不调用（`client.js` 无调用点） | `index.js:5657-5744,4826-4839` |
| `/voice/events`（SSE） | GET | 事件 `work/state`, `work/progress`, `work/end`, `speech/queued`, `speech/cut` | GET 规则；支持 Last-Event-ID 续传与 15s 心跳注释 | `index.js:5131-5137`；`host` 事件流实现 |

#### B. 侧车 HTTP 接口（仅回环；`speaker_service.py`）

| 路由 | 说明 | 关键校验 |
|---|---|---|
| `GET /health` | `{ok,available,reason?}`，不加载模型 | `_origin_host_ok()` 要求 Host 为回环、Origin 同 authority（`:676-686,695-702`） |
| `POST /verify` | `{audio:base64 WAV}` → `{ok,score}` 与 owner 向量最大 cosine | JSON Content-Type、Body≤4MB、可选 Bearer（未设 token 时 `_authorized` 直接 true，`:669-674`）、WAV RIFF 校验 |
| `POST /diarize` | `{audio, ownerThreshold?, guestThreshold?, clusterThreshold?, call_id?, channel?}` → 分段结果；有 `call_id` 时内部签发 `voiceToken`（响应不含 embedding/quality） | 同上；`_load_profiles()` 读 legacy + social 档案；ThreadingHTTPServer 每请求一线程（`:908`） |
| `POST /embed` | 仅内部 `http_api` 使用，返回 embedding，不写审计/磁盘 | 同上；**未在插件路由中直接暴露** |
| `POST /call/open|/call/utterance|/call/confirm|/call/reject|/call/end` 与 `GET /call/status` | `CallVoiceRegistry` 操作；一次性 voiceToken/声纹会话/确认/拒绝/结束 | 可选 Bearer；`/call/open` 的 enabled/consent_policy 覆盖默认被拒（除非环境变量 `LYSMOR_SPEAKER_ALLOW_OVERRIDES=1`，`call_voice_runtime.py:866-892`）；`/call/utterance` 必须有效 voiceToken 或显式 embedding+cluster（路由层无法从插件外部直接提供 embedding，因 `handle_call_post` 接受 body，但 HTTP 层允许，见风险） |

#### C. 旧 `code/video` 接口

| 接口 | 方法/协议 | 说明 |
|---|---|---|
| `/`、`/static/*`、`/manifest.json`、`/sw.js` 等 | GET | 静态页，无缓存；`gate_middleware` 门禁 |
| `/ws?sid=<sid>[&panel=1|&pet=1]` | WebSocket | 客户端→服务端：TEXT JSON `{text}` / BINARY 音频 Blob；服务端→客户端 JSON：`ready/status/delta/audio/reply/error/blocked/sleep/awake`；服务端 `aiohttp WS heartbeat=25`，客户端指数退避重连 |
| `/api/voice` | POST raw audio | 非安全上下文手机上传音频；`transcribe_audio`→`llm_reply`→`tts_safe`→JSON `{text,audio,format,transcript,expression?}`（`server.py:3819-3845`） |
| `/api/chat` | POST `{text}` | 文本轮：`llm_reply`+TTS 返回 JSON（`:3788-3816`） |
| `/api/look` | POST JPEG | 存 `WEB_LAST_FRAME` 供视觉模型；不返回 caption（`:4284-4297`） |
| `/api/presence` | POST JPEG | 人脸在场检测（`:387`） |
| `/api/voice_enroll/start|cancel`、`/api/pico_*` 等 | POST/GET | 声纹采集/眼镜/PICO 邻接功能；不在主通话链路 |

#### D. 配置项（主插件默认值，`src/config.js`）

- `voice.enabled=false`、`provider='mimo'`、`baseUrl`、`timeoutMs=60000`、`autoSpeak=true`、`streamSpeak=true`、`speakMaxChars=800`（`:104-122`）；`voice.tts.mode='design'`, `format='mp3'`, `stream=true`, `streamVoice='冰糖'`, `maxChars=400`, `concurrency=2`, `cacheSize=64`, `fallback=['mimo','text']`（`:123-136`）；`voice.asr.{language:'zh',maxBytes:10485760,mode:'final',preview:false,previewMinMs:400,reopenMs:800,silenceMs:800,maxSegmentMs:30000}`（`:141-152`）。
- `addressee.{enabled:true,semanticEnabled:true,modelBudgetMs:600,minConfidence:0.65,defaultTarget:'her',wakeWords:['小满','小满同学','Lysmor']}`；`addressee.speaker.{enabled:true,matchThreshold:0.7,rejectThreshold:0.45,probeTimeoutMs:600,provider:'none',serviceUrl:'',serviceToken:'',serviceTimeoutMs:800,diarizeTimeoutMs:1200,failCloseOnUnavailable:false}`；`bargeGate.enabled=true`（`:43-54`）。
- `talk.enabled=false`、`carrier:'probe'`、`firstAudioBudgetMs:1200`（`:55-56`）；`callBranches.{enabled:true,provider:'fork',reasoningEffort:'off',listenerTimeoutMs:12000,speakerTimeoutMs:15000,talkTimeoutMs:12000,meetingTimeoutMs:10000,listenerMaxTokens:512,speakerMaxTokens:512,talkMaxTokens:512,meetingMaxTokens:512,listenerMinConfidence:0.65,meetingMode:false,retryStaleOnce:true,fallbackSpeech:true,speechMode:'local',speechMaxChars:96,classifierEnabled:true,classifierBudgetMs:800,classifierMaxTokens:96}`（`:57-84`）；`interface` 等其余见 `config.js`。
- `interrupt.bargeCancels=false`（`:90-91`）；`playback.concurrency=2`（`:98-99`）。运行期配置文件路径由 `CONFIG_DIR` 决定（默认 `~/.dsh/lysmor-companion/config.json`，`config.js:14-16`）；不是仓库内 `config.json`（根 `config.example.json` 只用于主框架/口令/端口模板）。

#### E. DSH 工具与内置工作区接口

- 【已确认】控制会话工具白名单：`CALL_CONTROL_ALLOWED_TOOLS` = `lysmor_workspaces_list / lysmor_sessions_list / lysmor_models_list / lysmor_session_create / lysmor_session_send / lysmor_session_update / lysmor_delegations_list / subagent / subagent_fork / list_subagent_models` 以及任意 `subagent_*`（`call-hub.js:32-48`）；`createCallControlToolGuard`（`:51-70`）在 `ctx.tools.guard` 安装（`index.js:3229-3243`），仅控制会话受约束，普通会话不受影响。
- 【已确认】`call-tools.js` 实现 7 个管理工具（`CALL_TOOL_DEFS` `:205`、`createCallToolHandlers` `:243`、`registerCallTools` `:593`）；`lysmor_session_create` 强制新 `session-<uuid>`，有模型时只对 `resolveAgent(sid).agent.model.select` 选择会话模型，不调用 `sessionController.selectModel`（`design-detached-call-control:67-73`；代码在 `call-tools.js` `create` handler）；`lysmor_session_update` 通过注入的 `sessionState` 管理 bound/rational/takeover。

---

## 四、异常与降级

### 4.1 主插件异常/降级矩阵

| 场景 | 触发点/证据 | 实际行为 | 判断/缺口 |
|---|---|---|---|
| 启动时另一通话活动且无同持有者凭证 | `call-hub.js:284-291`；`index.js:4731-4735` | 409 `{ok:false,code:'E_CALL_BUSY',error:'已有通话进行中…'}`，客户端 toast | 【已确认】互斥生效；但与“无 token 第二页”叠加会锁死 60s，见风险 R2 |
| 无 `workspaceRegistry`/`sessionController` | `call-hub.js:200-201,282-283`；`index.js:4734` | 503/500 可读错误，不假成功 | 【已确认】 |
| `sessionController.create` 超时/异常 | `call-hub.js:305-309`（15s `CALL_CREATE_TIMEOUT`） | 抛 `CREATE_FAILED`/错误；客户端提示无法启动，不启动麦克风 | 【已确认】`withTimeout` `:127-140` |
| 非法 `mode` | `call-hub.js:277-278` | 400 `BAD_MODE` | 【已确认】 |
| `/call/start` 前端 15s 超时/网络失败 | `client.js:4906-4912,4934-4942` | `st.starting/switching=false`，提示；无本地通话建立 | 【已确认】服务端如果已创建但响应丢失，客户端没拿到 callToken，会变成无人持有的 active（TTL 清理）→ 类似 R2 |
| 语音未就绪（无 Key/未开启/provider 非 mimo） | `client.js:4687-4695`；`voice.js:175-218` blockers | 提示 blockers[0] 并 `endCall()`，服务端收到 /call/end 收尾 | 【已确认】不会开麦 |
| 浏览器不支持 getUserMedia | `client.js:4667-4668` | `markMsg('浏览器不支持录音')`，返回 false；**不调用 endCall** | 【已确认】服务端通话仍 active，依赖用户再点挂断/TTL；小缺口 |
| 麦克风权限被拒/设备被占用/无设备 | `client.js:4721,4870-4875` | `stopVad()`、提示 `麦克风不可用：<message>`、`endCall()`（停止并 POST /call/end） | 【已确认】整通语音通话结束；不会回退到默认设备或仅文字继续 |
| 麦克风 track 断开 | `client.js:4724-4731` | 提示“正在重连…”、`markDegraded('麦克风已断开')`、`stopVad()`，400ms 后若仍在通话 `startVad(ck)`（仍用同一 `HER_UI.audioDeviceId`）；若仍失败 getUserMedia reject → endCall | 【已确认】无清除失效 deviceId 的 fallback；短暂失败即结束通话 |
| 摄像头权限被拒/设备不可用 | `client.js:5204-5209` | 视频窗内错误 toast `摄像头不可用：...`，`refreshDevices()`；**通话不结束、语音链路继续** | 【已确认】降级为纯语音 + Live2D；无自动重试 |
| 摄像头 track 断开 | `client.js:5194-5201` | 设 `camErr='摄像头已断开，请重新选择设备'`、提示；清空 streamRef 并 stop tracks；`refreshDevices()`；如设备从列表消失清除 `videoDeviceId` 触发 effect 可能重开默认摄像头，否则需手动重选 | 【已确认/推断】 |
| 语音切换/设备切换 | `client.js:4989-4996,5174-5217` | 麦克风切换 `stopVad();startVad(ck)` 同步调用不 await；旧 MediaRecorder `onstop` 无 closed/call 校验，可能在新设备/通话开始后仍执行 ASR 并 deliverText（旧 sid 仍有效时） | 【推断，代码路径可确认】风险 R4 |
| ASR 返回错误（400/429/504/上游失败） | `client.js:621-631,1241-1266,1305-1323,4618-4635`；`index.js:5315-5325` | `asrErrorText` 映射“太快了/听不清/再说一次”；`onDegraded('识别失败，可看文字')` 或提示；`resumeBranchDuck` 恢复聆听；空/丢弃回 listening；`clearDegraded` 仅在下次 `startVad` 成功调用（`:4743`） | 【已确认】瞬时 ASR 失败会持续显示 degraded 直到重启 VAD；不会重试当前段 |
| ASR 限流（10/min final） | `middleware.js:34-47,228-267,319-322`；`client.js:4848-4852` | 429 `RATE_LIMITED` + `retryAfterMs`；客户端提示“太快了，慢一点”并 degrades | 【已确认】多说话人 diarize 拆多段串行提交时更易触顶 |
| diarize 超时/侧车失败 | `client.js:773-849,1268-1281,1338-1341`；`index.js:4973-5075` | 代理/侧车返回 `ok:false` 或超时，`probeDiarizeViaHttp` resolve null → `fallbackSingle()` 旧单段 ASR（带声纹 probe 证据，若 provider=http 但 probe 超时则 ownerScore:null） | 【已确认】不阻塞通话；但多一次网络等待 |
| 声纹门判定 | `call-hub.js:84-114`；`index.js:5474-5485` | 明确 owner/wake 放行；明确旁人 other-speaker / 低分 / 灰区 / 未知忽略并返回 `ignored:true,route:'none',reason`；侧车不可用且 failCloseOnUnavailable=false → `voiceprint-unavailable-open` 放行并标 degraded；true → 拒绝 | 【已确认】默认 fail-open（provider=none 时 speakerActive=false，基本全放行）；需严格时配置 `failCloseOnUnavailable=true` |
| social `/call/utterance` 失败/超时 | `index.js:5452-5473`；`speakerSidecarPost` `:589-618`（2.5s timeout） | catch 返回 null，`ctrlSocial` 不变；仍继续声纹门与投递 | 【已确认】不阻断；但成功路径在关键路径同步 await（最高 2.5s） |
| TTS 流首块/帧间超时 | `client.js:3428-3436`（12s 无活动 abort）；`voice.js:562,618-620`（60s 总超时） | `failItem`：清 item chunks、提示“我说不出来，你看文字”、`HER_UI.callDegraded='语音合成失败，可看文字'`、`callPhase='degraded'`、`pumpFetch/pumpSchedule` | 【已确认】文字仍在控制会话/UI；不自动重试该句 |
| TTS 非流式/旧接口错误 | `voice.js:488-516,519-538` | `postJson` 抛 HTTP/超时/401 提示（含 key 类型与地址提示）；路由返回 400/502 | 【已确认】不吞错 |
| 音频上下文被自动播放策略挂起 | `client.js:3294-3299,3140-3163` | `resume()` 尝试；首次提示“声音被浏览器暂停了，点一下通话按钮或刷新页面”；用户手势解锁 | 【已确认】提示但无自动恢复保证 |
| 播放中用户插话 | `client.js:3826-3854,909-1162`；`barge.js:12-66` | 见 3.4；`commit` 后本地停止并 POST `/interrupt cancel:false`；随后 ASR 文本按新 `/voice/say` 投递 | 【已确认】真正取消 AI 轮次依赖新文本进入 `handleSay` 后 `steer`；`/interrupt` 不取消（默认） |
| 心跳连续失败 | `client.js:4443-4448` | `hbFails>=2` → `markDegraded('网络不稳定')`；**不停止 VAD/录音，不本地计时结束**；网络恢复后清降级 | 【已确认】服务端 TTL 到后下次成功心跳返回 active:false 才收尾；若 fetch 一直 reject，本地可能长期保持通话、麦克风不释放（风险 R7） |
| 服务端通话 TTL 过期 | `call-hub.js:246-251`；`index.js:3215-3219` | `finishActive('expired')` → 清 voiceMode/队列/cut、sidecar end；client 2.5s poll 发现 inactive 或 next heartbeat 发现 active:false → `remoteEnded()` 停麦/停播/重置 | 【已确认】 |
| 页面刷新/崩溃/新标签页 | `client.js:4458-4483,4894-4942,4879-4892`；`call-hub.js:368-370` | 刷新后 `/call/state` 无 callToken；`st.callToken` 不恢复；第二页 HUD 的挂断发空 token，服务端 `end` 不匹配不结束；新通话 `/call/start` 被 `E_CALL_BUSY` 拒绝直到 TTL（默认 60s） | 【已确认】高风险生命周期缺陷 R2 |
| 服务端缺失/路由未初始化 | `index.js:4742,4752,4765,4779`；`callHub=null` | 503 `{ok:false,error:'通话控制面未初始化'}` | 【已确认】 |
| 控制会话工具越权 | `call-hub.js:51-70`；`index.js:3229-3243` | `tools.guard` 对 `isControlSessionRecord(sid)` 只放行白名单及 `subagent_*`；其余返回中文拒绝提示，交宿主拒绝执行 | 【已确认】依赖宿主 `ctx.tools.guard` 存在；旧宿主无 guard 时仅提示词约束（风险 R12/说明） |
| 控制会话轮次 prompt 失败/超时 | `call-hub.js:402-415`（15s AbortController） | 返回 `{ok:false,code:'E_PROMPT_FAILED'}`，路由 502；客户端 `failDelivery` 设 degraded 并提示 | 【已确认】不自动重试；若 `originBriefSent` 未置位下次再试带背景 |
| 旧 `code/video` WS 断线 | `app.js:314-334,1113-1118,1203-1209` | 指数退避重连（max 12s）；页面回前台若 CLOSED/CLOSING 立即重连；录音结束若 socket 非 OPEN 放弃该段并提示重说 | 【已确认】不缓存重发；正在生成中的旧请求结果可能丢失 |
| 旧 `code/video` ASR/TTS/权限 | `server.py:2076-2182,2241-2322`；`app.js:190-251,959-955,1818-1913` | 麦克风权限先重试一次（NotAllowedError 延迟 180ms）；ASR faster-whisper 失败退 Windows；TTS edge 失败退 piper，仍失败 `tts_safe` 返回空音频让文字继续；摄像头打开/切换多重 fallback；权限栏 20s 刷新 | 【已确认】降级做得较细；但无真实端到端准确率/并发验证 |
| 旧 `code/video` 闸门 | `server.py:1886-1915` | 非本机无 token → `/api/*` 与 `/ws` 401 JSON；页面 403 提示；本机直接放行（**不做 Origin 校验**） | 【已确认】localhost 恶意页面可通过 WS 跨源连接，见 R3 |

### 4.2 降级策略归纳

- 【已确认】**媒体采集降级**：AudioWorklet 失败 → MediaRecorder 整段；麦克风失败 → 结束通话；摄像头失败 → 视频窗报错但语音通话继续。
- 【已确认】**识别降级**：diarize 失败/超时 → 单段 ASR；ASR 失败/超时/丢弃 → 提示恢复聆听并标记 degraded，不写假文本；控制声纹 gate 默认 fail-open（侧车不可用放行并标 `voiceprint-unavailable-open`），严格模式可 fail-closed。
- 【已确认】**合成/播放降级**：流式合成失败/超时 → 文本保留、提示“我说不出来，你看文字”、标 degraded；旧页 edge TTS 失败 → 本地 piper；播放自动策略受限 → 提示点击解锁。
- 【已确认】**网络与生命周期降级**：2 次心跳失败仅标“网络不稳定”，不主动停麦；TTL 60s 到期服务端过期 + 客户端 poll/heartbeat 收尾；关闭页面靠 TTL；第二页/刷新无 token 不能结束，形成等待窗口。
- 【已确认】**旧页降级**：WS 退避重连，但断线期间音频不重发；ASR 主备（Whisper→Windows）、TTS 主备（Edge→Piper）、摄像头镜头多级 fallback、权限/HTTPS 提示。

---

## 五、风险与改进建议

### 5.1 实现质量总评

【已确认】主插件现行通话链路在**单机 AI 陪伴**边界内设计较完整：控制面/客户端职责清晰，`callHub` 用串行队列保证单例，`controlSid` 与 `callToken` 做归属隔离，路由守卫覆盖 Origin/CSRF/限流/体积/路径穿越，前端有 AudioWorklet/MediaRecorder 双路径、端点机、请求水位、打断状态机、TTS 流超时、设备枚举和错误提示；侧车采用仅回环、Host/Origin 校验、响应脱敏、一次性 token、默认关闭的同意门与拒绝词；旧分支被主动隔离；仓库内也有大量对应单测（`call-hub.test.mjs`、`call-hardening.test.mjs`、`call-tools.test.mjs`、`voice-*.test.mjs`、`speaker-*.test.mjs`、`test_social_call_voice_session.py` 等）。

但距离“可直接上线的真实通话”仍有明显差距：【已确认】核心能力边界不是 RTC（无振铃/接听/远程视频/多方）；**主路径仍有若干会实际打断用户体验的生命周期与设备边界缺陷**（多标签/刷新/崩溃后 60s 锁死、第二页挂断无效、麦克风拔出即整通结束、旧 MediaRecorder onstop 竞态、网络不可达时长时间不释放麦克风）；**延迟与性能上**主链路包含 diarize（默认 1200ms 超时）、逐段串行 ASR（每段预算 4s）、`/call/utterance` 同步等待（最高 2.5s）、400ms 队列轮询、主线程 WAV/base64 编码，远未达到实时语音对话的稳定体验；**旧 `code/video` 仍被启动且有独立的鉴权/并发/内存历史问题**；文档与代码默认值存在多处漂移（diarize 8s vs 1200ms/5000ms、silence 1800ms vs 800ms、fail-closed 描述 vs 默认 fail-open）。此外，特征分支代码大部分仍未提交（untracked），可复现评审基线存在流程风险。

### 5.2 风险清单（按优先级）

| 编号 | 级别 | 定位（文件:符号/行） | 影响 | 最小改动方向 | 证据类型 |
|---|---|---|---|---|---|
| R1 | P0（若需求含真实通话） | `README.md:150`（R12）；`client.js:5174-5255` `HerVideoCall`；`call-hub.js` 全局无对端/振铃；全仓 `【缺失】` RTC | 产品/评审对“音视频通话”预期与实现严重不符；无振铃、接听、多方、远程音视频、TURN/ICE | 先在验收口径中明确当前为“AI 语音陪伴 + 本地摄像头预览”；如需真人对人/远程视频，必须单独立项引入信令、ICE/TURN、SFU/MCU 或成熟 RTC SDK，并同步重命名 UI/文档，不能用现有链路冒充 | 已确认/缺失 |
| R2 | P1 高 | `call-hub.js:276-291,355-370`；`client.js:4458-4483,4879-4892,4946-4983,5276-5419`；`index.js:4774-4789` | `/call/start` 只在**首次响应**返回 `callToken`，`/call/state` 永不返回；刷新后 `st.callToken` 丢失；第二标签页只能显示 HUD，点“挂断”发送空 token，服务端 `end` 不匹配而无效；新开页 `/call/start` 得 `E_CALL_BUSY`；直接关页/崩溃不发 `/call/end`，active 锁默认 60s 直到 TTL；`/call/start` 响应丢失也会留下无主 call（无 token 可领） | 1) 将 `callToken` 存 `sessionStorage`（按标签页持久，刷新可恢复）；2) `/call/state` 可返回非敏感 `owner:boolean`/`hasOwner`，非持有页禁用/隐藏挂断并提示“由发起页面挂断”；3) 提供同源+用户明确确认的“强制结束/接管”接口或缩短 TTL（如 20s）并把心跳间隔相应调为 5s；4) 监听 `pagehide` 用 `sendBeacon('/call/end',{callId,callToken})` 清理（注意仅持有页发） | 已确认 |
| R3 | P1 安全/维护 | `code/video/server.py:1886-1915` `gate_middleware`；`:3141-3257` `_ws_session`；`code/video/static/app.js:317-334`；`open_entry.py:31`；`configure.py:43,50`；根 `README.md:184` | 旧 8003/8004 仍默认启动并作为“视频通话”入口：回环请求在 Origin 校验**之前**直接放行，`/ws` 握手不校验 Origin → 同机或未受浏览器混合内容/PNA 限制的恶意网页可 WebSocket 跨源连 `127.0.0.1:8003/ws` 读写对话/触发 TTS，或跨站请求 `/api/look` 等（浏览器策略会因环境不同缓解部分远程来源，但服务端自身未做 Origin 校验）；非回环口令放 `?t=` URL 有日志/历史泄漏面；堆叠与主插件重复，维护/行为漂移 | 1) 把 Origin/Host 校验移到回环豁免之前，且 `/ws` 握手强制校验 Origin 与允许的 Host；2) 默认停止启动旧视频服务（或加显式 opt-in 开关），在 README/UI 标注 deprecated，迁移到插件统一入口；3) 口令改 header/cookie 换取，不长期放 query；若仅本机使用设 `VIDEO_HOST=127.0.0.1` | 已确认 |
| R4 | P1/P2 体验/并发 | `client.js:4641-4663` `stopVad`；`:4584-4639` `startRecorder`（`onstop` 无 `v.closed` 检查）；`:4724-4731` `atrack.onended`（重试仍用旧 `audioDeviceId`，失败在 `:4870-4875` `endCall`）；`:4989-4993` `setAudioDevice` 同步 stop/start；`:5194-5208` 摄像头 | 麦克风拔出/系统回收立即重连失败即整通结束；无默认设备 fallback；切换麦克风时旧 MediaRecorder onstop 可能迟到，把旧设备录音在新采集已开始后提交（旧 sid 仍有效时），导致串音/重复回复；摄像头错误只提示，无自动重试 | 1) `startRecorder` 的 `onstop` 捕获并校验所属 `v`/`callId`，`v.closed` 或 call 已切换则丢弃；2) `atrack.onended` 清空 `HER_UI.audioDeviceId` 后先试 `{audio:true}` 默认设备，且单次失败不直接 `endCall`，给用户提示与重试/仅文字选项；3) 切换音频设备时先 await 旧停止/丢弃在途识别，再开新流；4) 设备切换失败保持原流或明确回退 | 已确认+推断 |
| R5 | P1 延迟 | `client.js:1268-1341`（先 await diarize 再按 speech 段 `chain.then` 串行 ASR）、`:4706-4712`（默认 silence 800/maxSegment 30000）、`:5532-5550`（400ms queue 轮询）；`index.js:4817-4818,5019-5020,5452-5463`（social `/call/utterance` 同步 await ≤2.5s）；`config.js:51`（diarizeTimeoutMs 1200） | 用户话音结束到收到首条 ack/首音延迟叠加：diarize worst 1.2s（proxy 默认 8s 但客户端 1.2s 先弃）+ 每 speech 段 ASR worst 4s（多段串行）+ social utterance 2.5s + say→模型响应 + TTS 首块 + 最坏 400ms 队列轮询；一段 30s 录音上传 base64 WAV 体积大 | 1) `/voice/say` 中把 social `/call/utterance` 改为 fire-and-forget（或 ≤150ms 预算，返回 next event 更新标签），不挡控制门与 prompt；2) diarize 与整段 ASR 并行，或限制为只对首段同步、其余后台/并发≤2；3) 缩短默认 `maxSegmentMs` 或改为流式分片上传；4) 用 SSE `/voice/events` 推送替代 400ms 轮询（或至少指数退避/页面 hidden 暂停）；5) 把 diarize 超时预算按实际 P95 校准并埋点 | 已确认 |
| R6 | P2 性能/耗电 | `client.js:1163-1167` `buildAudio`（同步完成拷贝+resample+WAV+base64）、`:107` worklet 每 6144 帧复制 Float32 到主线程、`:3285-3330` 每块 TTS 新 AudioBuffer；`:5548-5551` 每 400ms 轮询；`:3210-3226` 播放 100ms ticker/200ms 上报；`:4946-4983` 2.5s poll | 30s 段约 480k samples：主线程多次拷贝/编码/base64/JSON 序列化可能造成 UI 卡顿；长时通话轮询与定时器带来 CPU/网络/电量消耗；大量 AudioBuffer 分配增加 GC | 1) 把 WAV 编码/base64/重采样移到 Worker 或直接传 Int16 ArrayBuffer；2) worklet 只传必要 RMS + 分段 Int16（Transferable）而非每 batch Float32 拷贝；3) 合并/降低轮询频率或 SSE 推送；4) 页面 hidden 暂停 UI 轮询（音频心跳按需），复用时清理定时器 | 已确认+推断 |
| R7 | P2 稳定性 | `client.js:4440-4449`（仅 reject 累加 hbFails 不清麦）、`:4957-4977`（poll catch 静默）；`call-hub.js:246-251`（TTL）；`client.js:4724-4731` | 网络不可达/服务端挂起时心跳与 poll 均失败，本地不会按 TTL 自动 `remoteEnded()`，麦克风/音频上下文/播放保持开启直至用户手动挂断；降级文案 `callDegraded` 在 ASR 恢复后不自动清除 | 1) 维护 `lastHeartbeatAckAt`，超过 TTL+余量本地执行 `remoteEnded()`/停止采集并提示断线；2) ASR/发送成功后按需清 `callDegraded`；3) 对麦克风断线仅提示+可选重试，不无限静默占用 | 已确认 |
| R8 | P1/P2 安全/运维 | `code/lab/voice/speaker_service.py:669-674`（无 token 默认放行）、`:725-766`（POST 处理）、`:908` `ThreadingHTTPServer`；`index.js:4844-5075`（仅 body/时长限制，无限流桶）、`middleware.js:34-47`（无 speaker 路由限额）；`speaker_service.py:473-522`（`/diarize` 始终加载档案匹配）；`voice_settings.py:41-49`（识别设置默认关闭但只控制持久化） | 侧车本地无鉴权/无线程上限/无并发闸门：本机任意进程可打满 ONNX CPU/内存；插件 `/voice/speaker/probe|diarize` 不在限流桶，长通话每句可触发重推理；即使社交“通话识人”默认关闭，只要 `provider=http`，`/diarize` 仍会用已登记档案做人声识别并返回身份标签（属生物特征处理，隐私告知需覆盖“识别”而非只覆盖“建档/更新”） | 1) 默认强制 token（启动时随机生成并写受限配置文件/环境变量，未设置则拒绝非测试请求），或改用受限命名管道；2) 在代理路由加独立令牌桶与并发 Semaphore（如 1-2），侧车加有界线程池/请求队列；3) 将“本地声纹识别/匹配”与“建档/自动更新”拆成两个显式开关，默认均关，并在 README/UI 写明本地识别范围；4) 限制 `/call/utterance` 无 token 的 embedding 分支仅内部可用 | 已确认+推断 |
| R9 | P2 体验 | `middleware.js:34-47`（final 10/min）；`client.js:1293-1316`（多段串行各一次 final ASR） | 正常快速对话或 diarize 拆出多说话人段时，可能短时间超过 10 次/分钟 final 配额，触发 429，语音被拒并 degraded；多段串行进一步放大延迟 | 1) 在通话活跃会话上给 ASR final 更高/动态配额或使用 token bucket 与服务端 `retryAfterMs` 提示；2) 合并短片段或按说话人轮流合并后再识别；3) 前端对 429 做有限退避重试一次 | 已确认+推断 |
| R10 | P2 文档/可复现 | `dsh-plugin/lysmor-companion/README.md:118,140,146-150`；`design-detached-call-control-2026-12-18.md:39-58`（旧无 token 路由描述）；`config.js:51,150`；`index.js:4816-4818,5019-5020`；`git status`（call-hub 等 untracked） | README 写“diarize 默认 3500→8000ms，上限 20000ms”，实际默认 1200ms/上限 5000ms（`:146` 又写回 1200ms，自相矛盾）；README 写默认静音 1800ms，实际 `config.js:150` 800ms、`:146` 也修正为 800ms；README 136 表述“未知/不可用一律忽略”但实际默认 `failCloseOnUnavailable=false` 放行并标记降级；设计文档旧版写 `call/start` 无 token；主要通话文件未纳入版本控制，评审/回滚/构建可复现性弱 | 1) 以 `config.js`/路由实现为唯一事实源更新 README/设计文档（标注版本/日期），删除或归档过时段落；2) 将 call-hub/call-tools/social/call-branches 及相关测试提交进版本控制并走 PR；3) 在 CI 加配置默认值文档一致性断言（像现有测试对常量比对） | 已确认 |
| R11 | P2 安全纵深 | `call-hub.js:349,359,368-370`（`===`/`String` 比较 token）；`src/index.js:5620-5655` `/interrupt`、`:5379-5428` `/voice/played`、`:5353-5375` `/voice/queue` 无 callToken/owner 校验；`index.js:617-654` sidecarOpen/End 状态 Map 有界 256 | 同一浏览器同源/本机其他进程可读取/污染控制会话队列、插入 cut、伪造已播进度或探测 callId/controlSid；token 比较非常量时间（本地威胁模型下较低） | 1) 对控制会话的 `/voice/queue|played|interrupt` 同样校验 `x-lysmor-call-token` 或一次性会话能力；2) token 比较用 `crypto.timingSafeEqual`（等长缓冲）；3) 不在无关响应暴露 controlSid（仅 HUD 需要处最小展示）；4) 保留状态 Map 上限时同步清理过期 entries | 已确认 |
| R12 | P2 旧页并发/数据 | `code/video/server.py:413-445`（`CLIENTS/CALL_HISTORIES` 全局内存，`ACTIVE_SID` 全局）、`:3178-3187`（每个新 WS 覆盖 `ACTIVE_SID`，历史上限 50 并 pop 最旧）、`:2325-2410`（`OVERLAY_HISTORY`、`WAKE_STATE` 等共享）；`:3247-3252` 结束 flush | 多设备同时连接时后连者覆盖 `ACTIVE_SID`；各连接并发改共享全局/历史，存在串话/串历史/竞态；历史仅内存且截断到 8 条，重启丢失；`/api/chat`、`/api/voice` 与 WS 通道各自写不同历史（`OVERLAY_HISTORY` vs `CALL_HISTORIES`）可能不一致 | 1) 以 `sid` 隔离状态并用每会话锁保护；避免全局 `ACTIVE_SID` 单变量；2) 明确单设备限制或会话归属校验；3) 持久化/保留策略显式化；4) 旧页迁移到统一插件控制面后下线重复实现 | 已确认+推断 |
| R13 | P2 隐私/合规 | `voice.js:13-22,295-308,546-641`（音频/文本发往 MiMo）；`speaker_service.py:42,473-529`（本地不落音频但做声纹匹配）；`runtime/.../voiceprints.py:681-685`（`data/state/social/voiceprints/custody.jsonl` + 向量持久化）；`voice_settings.py:41-49` | 语音内容与文本离开本机到第三方模型（需知悉同意与网络/密钥合规）；本地声纹模板持久化虽默认关闭，但开启后含生物识别数据，UI/文档可能未充分说明保留/删除/同意范围；`/diarize` 本地识别始终开启于 provider=http | 1) 在首次开启 voice/声纹时展示清晰告知（录音外发、声纹本地处理与保留、撤销/删除路径）；2) 为 MiMo 调用做最小化（不附带不必要标识、保留期/网络代理策略）；3) 为声纹保管库提供保留期限/导出删除校验并对接 UI（已有删除 API/UI 线索，见 `social.js:1925-1991`）；4) 将识别开关与学习开关分离 | 已确认+推断 |
| R14 | P2 质量/验证 | 项目自述 `README.md:124,142`（真实麦克风/多标签页端到端未自动验证；真人 EER/ROC 未实测）；`dsh-plugin/lysmor-companion/tests` 多为 Node/VM/静态断言；本报告未运行动态测试 | 纯 Node/VM 测试无法覆盖真实 AudioWorklet MIME/CSP、浏览器自动播放、真实 AEC/回声、硬件权限/拔插、弱网抖动、多标签页/崩溃恢复；声纹准确率与侧车真实负载未知 | 1) 建立真浏览器 E2E/冒烟清单（Chromium/Edge 真 getUserMedia 权限路径、拔插设备模拟、双标签/刷新/崩溃、弱网断连），至少手动验收后记录结果；2) 为关键设备切换/多标签竞态补自动化 VM/集成测试；3) 对声纹识别做真人样本 ROC/EER 与负载压测后再宣称效果 | 已确认/未验证 |

### 5.3 建议的最小落地顺序

1. 【明确范围】先把 R1 的验收口径写清楚：若目标只是 AI 陪伴，统一 UI/README/Demo 文案为“语音通话 / 视频陪伴（本地摄像头）”，避免技术评审按 RTC 标准误判；若目标是真实 RTC，另立项目，不在本链路修补。
2. 【修生命周期】优先 R2（token 持久化/第二页只读/强制释放/缩短 TTL）与 R4（设备断开 fallback、旧 MediaRecorder onstop 防串音）与 R7（本地断线收尾）——这些改动局部、可测、直接影响可用性。
3. 【降延迟与省资源】R5/R6/R9：`/call/utterance` 移出关键路径、diarize 与 ASR 并行/缩短默认分段、队列改 SSE 或降频、WAV/base64 移出主线程、按通话动态配额；配合真机打点验证首音/首字延迟改善。
4. 【收安全与遗留面】R3（旧页默认下线 + Origin 校验 + query token 收敛）、R8（侧车强制 token/并发/限流、识别开关）、R11（token 比较与队列/打断归属）；同步 R10 文档与提交主通话代码，R12 旧页状态隔离/迁移。
5. 【验证闭环】R14 真浏览器/真设备验收矩阵 + 声纹准确率/资源压测；在评审记录中明确“已确认/未验证”的边界，不以单测通过替代真实通话验收。

---

### 附：快速索引（文件 → 关键符号）

- `dsh-plugin/lysmor-companion/src/client.js`：`API`、`WORKLET_SOURCE`、`SPEECH`、`CALL`、`CALL.startCall`、`CALL.endCall`、`CALL.startVad`、`CALL.stopVad`、`CALL.startRecorder`、`CALL.deliverText`、`CALL.ensureMonitor`、`CALL.setAudioDevice`、`CALL.setVideoDevice`、`HerPopup`、`HerVideoCall`、`HerCallHUD`、`HerSpeakWatcher`、`createWorkletVadEngine`、`probeDiarizeViaHttp`、`collectAddresseeEvidence`、`resolveBargeGateStatus`、`reportInterrupt`、`blobToWav16k`。
- `dsh-plugin/lysmor-companion/src/index.js`：`speakerSidecarPost`、`sidecarOpenCall`、`sidecarEndCall`、`controlVoiceprintDecision`（导入）、`setVoiceMode`、`speechGate`、`enqueueSentences`、`enqueueControlCallFinalText`、`speakStreamFrame`、`dispatchCallFinalSpeech`、`branchModeFor`、`branchSpeechActive`、`createCallHub` 注入、`/call/*`、`/voice/asr`、`/voice/say`、`/voice/stream`、`/voice/speaker/*`。
- `dsh-plugin/lysmor-companion/src/call-hub.js`：`createCallHub`、`ensureWorkspace`、`start`、`state`、`heartbeat`、`end`、`handleSay`、`verifyCallOwner`、`isControlSession`、`finishActive`、`expireIfNeeded`、`classifyControlUtterance`、`CALL_CONTROL_PROMPT`、`createCallControlToolGuard`。
- `dsh-plugin/lysmor-companion/src/voice.js`：`resolveVoice`、`voiceStatus`、`buildTtsRequest`、`buildStreamTtsRequest`、`parseStreamDelta`、`buildAsrRequest`、`parseAsrResponse`、`createSpeechSplitter`、`synthesize`、`streamSynthesize`、`transcribe`、`effectiveBaseUrl`。
- `dsh-plugin/lysmor-companion/src/host/middleware.js`：`createRouteGuard`、`DEFAULT_LIMITS`、`RATE_ROUTES`、`hasValidToken`、`sameOrigin`、`checkRateLimit`、`guard`。
- `code/lab/voice/speaker_service.py`：`SpeakerHandler`、`_diarize_payload`、`_embed_payload`、`_get_call_registry`、`_authorized`、`_origin_host_ok`、`_validate_host`、`main`。
- `code/lab/voice/call_voice_runtime.py`：`CallVoiceRegistry`、`open_call`、`issue_token`、`consume_token`、`assign_cluster`、`augment_diarize_segments`、`utterance`、`confirm`、`reject`、`end_call`、`handle_call_post`、`sanitize_result`。
- `runtime/fish_runtime/lifekernel/social/call_voice_session.py`：`CallVoiceSession`、`normalize_consent_policy`、`effective_enabled`、`process_utterance`、`confirm_speaker`、`reject_speaker`、`flush_pending`、`end_session`；`voiceprints.py`：`VoiceprintCustody`、`record_consent`、`revoke_consent`、`delete_person_voiceprints`；`voice_settings.py`：`read_voice_settings`、`write_voice_settings`、`call_consent_policy`。
- `code/video/server.py`：`gate_middleware`、`ws_handler`、`_ws_session`、`transcribe_audio`、`handle_text`、`_stream_reply`、`llm_stream`、`tts_base64`、`tts_safe`、`api_voice`、`api_chat`、`api_look`、`main`；`code/video/static/app.js`：`callSid`、`connectWS`、`ensureMicMeter`、`startRecording`、`captureFrame`、`presencePing`、`openStream`、`switchLens`、`startCam`。
