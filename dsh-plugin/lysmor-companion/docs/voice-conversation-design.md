# 语音对话设计（当前 DSH 会话内、真实对话） · 2026-12-16

> **已过时（历史设计）**：按会话的“用语音给当前会话发消息”入口、`inputActions` 草稿自动提交与 `stepDelivery`/`useInput` 重试链路已移除；当前客户端只保留语音通话/视频通话两个入口，ASR 文本只走 `/voice/asr` → `/voice/say`，失败只提示不再回退写当前会话 composer。以下内容保留为当时设计记录。

## 0. 结论

- TTS「读出来点了没用」不是播放器问题，是**接口地址与 Key 类型不匹配**：Key 是 Token Plan（`tp-` 前缀），请求打到了按量付费地址 `api.xiaomimimo.com`，上游稳定返回 `401 invalid_key`。
- 已在 `voice.js` 修好：按 Key 前缀选地址（`tp-`/`ttp-` → `token-plan-<cn|sgp|ams>`，`sk-` → 按量付费），并在 401 时把这条规则写进错误文本。
- 「读出来」按钮已删除（`conversation.chat.assistant-actions` 不再注册）；语音的目标入口是语音对话，不是逐条朗读。
- 语音对话应当**直接在当前 DSH 会话里发生**：用户说话 → ASR → 作为真实用户消息提交到当前会话 → 她在会话里流式回复 → 按句流式朗读。不建第二个聊天框，不另存对话。

## 1. 根因（实测数据）

| 请求 | 结果 |
| --- | --- |
| `tp-` Key → `https://api.xiaomimimo.com/v1/chat/completions`（原实现） | `401 invalid_key` |
| `tp-` Key → `https://token-plan-cn.xiaomimimo.com/v1`（同请求体） | `200`，返回音频 |
| `tp-` Key → `token-plan-sgp` / `token-plan-ams` | `401 invalid_key`（本账号只在中国集群） |

- MiMo 官方 FAQ：Token Plan Key 格式 `tp-xxxxx`，与按量付费 `sk-xxxxx` 相互独立、**不可混用**；Token Plan 的 Base URL 以 Token Plan 页面为准（中国 `https://token-plan-cn.xiaomimimo.com/v1`）。
- 修复后实测：流式 `mimo-v2.5-tts`（pcm16，24kHz 单声道）首块 ~0.4s、7 块、总 ~1.07s；非流式 design 模型返回 mp3。

## 2. 现状链路（已存在，复用而不是重写）

```text
浏览器麦克风 → MediaRecorder(webm/opus) → 重采样 16k wav
  → POST /__lysmor-companion/voice/asr → MiMo mimo-v2.5-asr
  → 文本写入 DSH composer 草稿（inputActions.setDraft/insertText）→ inputActions.submit()
  → 当前 DSH 会话产生一条真实 user/message（会话区实时可见）
  → Agent 回复（会话区流式显示）
  → 插件 session/event(assistant/message) 入播放队列
  → 浏览器轮询 /voice/queue → POST /voice/stream（SSE，PCM16 分块）→ WebAudio 顺序播放
  打断：SPEECH.stop() 清空 AudioBufferSourceNode 队列 + abort 上游 fetch
```

- 关键事实：`conversation.input.left` 槽位拿到的 `inputActions` 含 `setDraft / insertText / submit`（DSH `dsh-client-ui-conversation/src/client/contract/input.ts`）。`submit()` 与用户按回车同一条提交路径，因此会话区会像真打字一样实时出现消息。
- 服务端投递另一条路：`agent.followup(message)`（`@deepseek-ai/dsh-agent` 类型定义），当前用于她的主动消息；语音输入**不**走这条，避免消息来源被标成插件而不是用户。

## 3. 调研要点（用于决定设计取舍）

- Deepgram《Text chunking for TTS》：按句切分最稳；语音助手建议 50–100 字符一块；先出声比整段自然度更重要。https://developers.deepgram.com/docs/tts-text-chunking
- AssemblyAI《Streaming LLM output to TTS》：三件事——句子切分、结束时把缓冲区剩余文本 flush、打断时**取消合成并丢弃没播的音频**，且要能连续打断两次。https://www.assemblyai.com/blog/stream-llm-output-to-tts
- ElevenLabs《Audio streaming》：块越小首字延迟越低，但断句/韵律更差；块大小是延迟与自然度的取舍。https://elevenlabs.io/docs/eleven-api/concepts/audio-streaming
- MiMo：`mimo-v2.5-tts` 支持真流式（`stream: true` + `audio.format: pcm16`）；`voicedesign` / `voiceclone` 的流式只在推理结束后回一次，因此对话必须用 preset 模型 + 自然语言语气指令（现有实现已经如此）。
- DSH 事实：`agent/assistant-stream` 事件带 `{type: start|chunk|end}` 帧，`chunk.chunk` 为 `text-delta`（`@deepseek-ai/dsh-llm/src/types.ts`、`dsh-agent/src/runtime-types.ts`）。这允许**不等整条回复写完**就按句合成。

## 4. 设计

### 4.1 目标

1. 语音输入落进当前会话，作为真实用户消息（`source.kind = user`），会话区即时更新。
2. 她的回复按句流式朗读：第一句先出声，不等全文。
3. 打断语义：新的语音输入 / 用户点击 / 按键 → 立即停止播放并清空未播队列，延迟 ≤ 一个分块。
4. 语音只是 I/O 外壳：不生成回复、不另存对话、不改桥的单脑契约。

### 4.2 回复侧：按句流式 TTS（核心改动）

```text
agent/assistant-stream(text-delta)
  → 句缓冲（在 。！？!?…；;\n 处切；首块 12–40 字、后续 50–100 字；仍在生成时不切）
  → 每句 POST /voice/stream {text}（=== MiMo 流式）
  → 浏览器 WebAudio 队列顺序播放（每句一个 mini 队列，句间不重叠）
  → end 帧到达：flush 余下文本为最后一句
```

- 句切分器放在 `voice.js` 纯函数（`createSpeechSplitter` / `splitSpeechChunks`），单测覆盖：中文标点、英文句点、无标点长句强制切、结尾 flush、代码块丢弃、总量上限。
- 服务端只做「文本 → 音频」；句切分在宿主侧按 `agent/assistant-stream` 的 text-delta 增量做（`src/index.js` 的 `speakStreamFrame`），首句够门槛就入队；`assistant/message` 保留为兜底（没有流式事件的旧宿主、或这一轮流式没产出文本），已按句念过的轮次用 `spokeTurns` 去重，不再整条重念。
- 已实现（2026-12-16，P1）：帧契约来自 DSH `AssistantStreamFrame`（start/chunk/end；chunk.chunk 为 `StreamChunk`，取 `type: 'text-delta'`）。队列条目带单调 `seq`，浏览器用 `since=<seq>` 取增量、`init=1` 首轮只取游标不回放；播放器 `SPEECH.enqueue` 把分块追加到同一条 WebAudio 时间线（句间连续、不打断上一句），`SPEECH.stop` 用代际号挡掉迟到分块。

### 4.3 输入侧：会话内真实对话

- 说话中：按钮显示聆听态；ASR 返回后**直接提交**（现有 `setDraft + submit`），不再让用户确认。
- 提交后：会话区出现用户消息；她的回复流式显示并同时朗读。
- 两种模式（已实现，P2）：
  - 点按说话（默认，权限与误触可控）：点一下开录，再点一下结束并提交；
  - 免提（VAD）：本地 RMS 检测（`fftSize=1024`），说话门限 0.045（她说话时抬到 0.09 并开 `echoCancellation`），静音 **1.2s** 自动断句提交，单段上限 15s；麦克风常开、她说完自动继续听。VAD 全部在浏览器侧，不新增服务。
- 打断与抢占：开始录音即 `SPEECH.stop()`；免提时播放中检测到用户说话同样立刻 `SPEECH.stop()`（清空未播队列）。若 Agent 还在生成，新一句按 DSH 的提交语义进入下一轮。
- 提交重试（P2）：`deliverText` → `stepDelivery` 每 200ms 看 `useInput` 的 `phase/draft`——`sending/claimed/adjudicating` 时不写不提交、等回 `plain`；写入后等草稿确认再 `submit()`，提交后 1.8s 草稿仍是这句则重试（最多 6 次）；草稿里有用户自己打的字时绝不覆盖，如实提示。

### 4.4 状态与反馈

- 「她」按钮的三个状态（已实现）：空闲 `idle` / 聆听 `listening`（点按或免提录音中）/ 说话 `speaking`（TTS 播放中，点麦克风即停）。状态写在按钮 `data-state`，弹窗标题与麦克风提示同步变化。
- ASR 识别文本先短暂显示在弹窗 toast（1.5s），再消失；失败如实显示上游错误（含 401 提示）。
- 不做字幕面板：文本本来就在会话区，重复一遍是噪音。

### 4.6 会话互斥（语音 / 视频共用一把全局锁）

- 宿主侧唯一事实源：`voice/session-mode` 持有全局通话租约（`CALL_LEASE_TTL_MS = 60s`，只允许一个 session）。同一时刻全进程只允许一个 DSH 会话处于 `voice` / `video`；另一个会话 POST 直接 **409**（`ok:false`、`gate.canStart:false`、`holder:{session,mode}`），错误信息可直接展示。
- 读接口 `GET voice/session-mode?session=` 返回 `{ mode, gate }`：`gate.canStart` 为 false 时，弹窗底部**语音 / 免提 / 视频按钮全部 disabled** 并展示「另一个会话正在进行语音/视频通话」，双击形象开视频同样被门禁拦住（弹窗底部有多行的 `data-lysmor-gate="blocked"` 提示）。
- 持有方每 8s 用 `hb:1` 续租；关页/切走不续租，TTL 到期自动释放并把旧会话的 `voice` 模式关掉（停止自动朗读），不会把别的会话永久锁死。
- 释放时机：主动关闭通话 / 切离开持有会话（卸载释放语音）/ 切到视频前先停语音；同会话内 `voice ↔ video` 切换放行，先停掉对方。
- 视频窗挂在打开它的会话上（`HER_UI.callSid`），切到别的会话不展示别人的视频窗。
- 回归：`tests/voice-mutex.test.mjs`（真 apply：A 持有→B 语音/视频均 409、同会话切换放行、释放后接手、旧持有者抢回被拒、TTL 过期可重取）；`tests/voice-client.test.mjs` 新增门禁/禁用/409 退回断言。

### 4.5 延迟预算（实测 + 估算）

| 环节 | 现状/目标 |
| --- | --- |
| 录音结束 → ASR 文本 | 约 0.6–1.5s（网络 + 模型，未逐次测量） |
| 提交 → 首段回复可见 | 由 LLM 首 token 决定（DSH 流式，通常 < 1s） |
| 首句 → 首块音频 | 实测流式首包 ~0.4s，整句 ~1.0s |
| 打断生效 | 立刻（清空队列 + abort），≤ 一个分块 |

## 5. 分期（P1/P2 已于 2026-12-16 落地）

- **P0（已做）**：修 Token Plan 地址；删除「读出来」；保留自动朗读与流式播放。
- **P1（已做）**：`voice.js` 的 `createSpeechSplitter` + 宿主 `agent/assistant-stream` 逐句入队；队列 seq 游标与 `init=1`；播放器改 `enqueue`（追加不打断）+ 代际号挡迟到分块。回归：`tests/voice-split.test.mjs`（6 例）、`tests/voice-stream.test.mjs`（真 apply + 假帧 + 真路由）。
- **P2（已做）**：免提 VAD（1.2s 静音断句、播放中打断、她说完自动继续听）、三态 `data-state`、`useInput` 驱动的提交重试与「不覆盖用户草稿」保护、ASR 文本 1.5s toast。入口：弹窗底部「免提」按钮（`data-lysmor-handsfree`）；偏好存 `localStorage: lysmor.herHandsfree.v1`。
- **P3（可选，未做）**：ASR 流式（MiMo `stream: true` 目前是整段音频的流式返回，不是增量上传，收益有限）。

## 6. 未核实 / 风险

- 免提 VAD 的实测未做：门限（0.045 / 播放中 0.09）、1.2s 静音、AEC 是否真的压住外放回声，只在 Node 侧验证了代码路径，**没有真麦克风回归**。首次真机试听需要按设备调整 `VAD.threshold` 与 `duringSpeech`。
- 「她」按钮三态、免提按钮、弹窗 toast 的实际渲染与打断时序，只在 Node 测试与构建层验证，未做真浏览器点击回归。
- `agent/assistant-stream` 的 payload 形状（`{ agent, frame }`）取自 DSH 类型定义（`dsh-agent/src/runtime-types.ts:156-200`）；线上宿主若只发 `{ frame }`，本插件会静默退回 `assistant/message` 整条朗读（不会崩，但首句延迟回到 P0 水平）。
- 队列没有跨进程持久化：插件重载后正在播的回复不会续播（语音是外壳，会话事实不受影响）。
- `inputActions.submit()` 在 `sending/claimed` 阶段被拒的具体错误形态未逐一验证；P2 需要实测后再定重试策略。
- Token Plan 集群：本账号实测仅中国集群可用；换账号/换地区需在配置 `voice.tokenPlanCluster` 调整。