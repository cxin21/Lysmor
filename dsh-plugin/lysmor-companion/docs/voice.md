# 语音面设计（小米 MiMo · TTS + ASR）

她的会话就是 DSH 会话。语音是这条会话的输入/输出外壳：说话进来、把回复读出来。
实现全部落在 `dsh-plugin/lysmor-companion`，不依赖鱼脑在线，不新增第二个聊天框。

## 1. 配置（唯一事实源：~/.dsh/lysmor-companion/config.json → voice 段）

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `voice.enabled` | false | 总开关；关闭时所有语音请求直接拒绝，不偷发请求 |
| `voice.provider` | mimo | 目前只接小米 MiMo |
| `voice.apiKey` | '' | MiMo API Key；env `MIMO_API_KEY` / `LYSMOR_VOICE_API_KEY` 兜底 |
| `voice.baseUrl` | https://api.xiaomimimo.com/v1 | OpenAI 兼容 /chat/completions |
| `voice.tts.mode` | design | design（文本描述生成音色）/ preset（预置音色）/ clone（音频复刻） |
| `voice.tts.format` | mp3 | mp3 / wav |
| `voice.tts.presetVoice` | 冰糖 | mode=preset 时使用（冰糖/茉莉/苏打/白桦/Mia/Chloe/Milo/Dean） |
| `voice.tts.styleTag` | '' | 合成前插入正文开头的风格标签，如「温柔」 |
| `voice.tts.maxChars` | 400 | 单次朗读字数上限 |
| `voice.design.prompt` | 内置 HER_VOICE_PROMPT | voicedesign 模型的 user 消息（她的音色描述） |
| `voice.asr.language` | zh | auto / zh / en |
| `voice.asr.maxBytes` | 10MB | 音频上限 |
| `voice.autoSpeak` | true | 绑定会话里她的回复自动朗读 |
| `voice.timeoutMs` | 60000 | 上游请求超时 |

值域由 `normalizeConfig` 纠正并留 `fixes` 回执（同 model/art 段）。
系统页「配置 · 语音」由 `configMeta` 的 voice 段自动渲染，并带实时 `voiceStatus`（缺 Key 时如实显示阻塞）。

## 2. 上游协议（MiMo V2.5）

- TTS：`POST {baseUrl}/chat/completions`
  - `messages[0]` role=user = 音色描述（voicedesign）或语气指令
  - `messages[1]` role=assistant = 要读出的正文
  - `audio: { format: 'mp3'|'wav', voice? }`；返回 `choices[0].message.audio.data`（base64）
- ASR：同入口，model=`mimo-v2.5-asr`
  - `content: [{type:'input_audio', input_audio:{data:'data:audio/wav;base64,...'}}]`
  - `asr_options: { language }`；返回 `choices[0].message.content`
- 鉴权：请求头同时带 `api-key` 与 `Authorization: Bearer`（文档两种任选其一）
- 只支持 wav/mp3：浏览器 webm/opus 录音先在客户端解码、降采样到 16k 单声道 WAV 再上传

## 3. 她的音色（不克隆真人）

她是虚拟角色，不拿真人音频做 voiceclone；用 `mimo-v2.5-tts-voicedesign` + 文本描述定音：

> 二十岁出头的年轻女声，普通话，音色清亮但不尖，带一点很轻的沙哑暖意，气息偏轻。语速偏慢，句子之间有自然的停顿，尾音软下来、不刻意拖长。说话方式安静克制、不太用力，像在自己房间里小声讲话：亲近但不甜腻，不夸张、不高亢、不做作。不是播音腔，不是客服腔，也不是刻意卖萌的夹子音。

存为 `voice.design.prompt`；可在系统页改字、试听。

## 4. 路由（同源、浏览器可达）

| 路由 | 方法 | 说明 |
| --- | --- | --- |
| `/__lysmor-companion/voice/status` | GET | 只读状态：缺 Key/未启用时给 blockers |
| `/__lysmor-companion/voice/tts` | POST JSON `{text, style?, mode?, prompt?, voice?}` | 合成，返回 `{ok, audio(base64), mime, ms, cached}` |
| `/__lysmor-companion/voice/asr` | POST 原始 wav/mp3 字节 | 识别，返回 `{ok, text, ms}` |
| `/__lysmor-companion/voice/stream` | POST JSON `{text}` 或 `{session, messageId}` | **流式朗读（SSE）**：`text/event-stream`，每块 `data: {"i":n,"pcm":"<base64 PCM16 24kHz mono>"}`，收尾 `data: {"done":true}`；客户端断开即 abort 上游 |
| `/__lysmor-companion/voice/queue?session&since` | GET | 自动朗读队列（内存，不落盘；**只放文本**，合成交给浏览器端 `/voice/stream`） |
| `/__lysmor-companion/voice/speak-mode` | POST `{session, on}` | 按会话开关自动朗读，写 session-state.json |

## 5. 前端接入（DSH 原生插槽，与「她」同源控制）

- 位置（2026-12-16 二次调整：输入坞只留「她」一个按钮）：
  - `conversation.input.left`：**只注册 `lysmor-her`**（「她」绑定按钮 `HerDock`）。悬停（仅 `bound=true`）→ 打开弹窗；点击 → 绑定/解绑。
  - `shell.overlay`：`lysmor-her-popup`（悬浮弹窗，移入保持、移出 180ms 后消失；通话中常驻）+ `lysmor-her-video`（视频通话悬浮窗，通话中常驻，点 ✕ 挂断）+ `lysmor-voice-watch`（自动朗读观察者，无渲染）。
  - `conversation.chat.assistant-actions`：🔊「读出来」仍保留在每条回复下面的消息动作行（不是输入坞按钮区），点它走流式接口 `{session, messageId}`。
- 弹窗（`HerPopup` + `HerStage` + `Live2DView`）内容：形象占主体（缺模型/运行时退回原生 SVG Coo 并写明原因）、她的此刻（活动 1–2 行 + 精力/口渴/情绪细条）、底部两钮（语音通话 / 视频通话）+ 绝对理智；通话中在形象与按钮之间显示通话条（相位点 + 文案 + 时长 + 挂断）。「更多」菜单连同「工作台」「看完整生命」两个入口已整块移除（弹窗不做页签跳转，工作台仍可从输入坞的「她」按钮以外的入口进）；陪玩开停、紧急停、先藏起来按钮此前已移除（桌宠模块已删，那套驱动在 DSH Web 内没有落点）。
- 弹窗视觉：改用 DSH 主题令牌（`--dsw-alias-bg-base` / `label-*` / `border-l1` / `state-business-primary`），白/黑卡片随主题切换、不透明；结构是「形象舞台（顶部状态条 + 底部活动与三条细指标）+ 底部图标条」，16px 圆角、1px 描边、柔和外阴影；不再使用深青绿渐变与霓虹光晕。
  - 原桌宠交互迁移：拖动角色（舞台内位移）、单击戳一戳（`/__lysmor-companion/data?src=pettouch`）、双击打开视频对话、状态展示（此刻/生命圆条）。桌面透明置顶窗、屏幕读取、模拟输入、右键系统菜单、OBS 源仍属 Electron 桌面版能力，DSH Web 内不复制（弹窗内用菜单行替代右键菜单）。
- 通话（2026-12-16 重做）：弹窗只留两种通话入口，都是「接听 → 挂断」一整段连续通话，不再分「点按说话 / 免提」两个开关。
  - 状态机：`HER_UI.callKind`（`voice`/`video`）+ `callPhase`（`listening`/`thinking`/`speaking`）+ `callSince`；`startCall(kind)` 起麦进入 listening，ASR 提交转 thinking，播放转 speaking，播完回 listening，直到 `endCall()`。
  - 连续性：通话期间麦克风常开，VAD 静音 0.7s 自动断句（`VAD.silenceMs=700`）；播放结束不再触发 `herVoiceMode(off)`（旧实现会掉出通话），租约只在挂断 / 切会话 / 卸载时释放。
  - 实时性：她的话按句流式入队（`SPEECH.enqueue`，句间不打断）；播放中检测到用户开口立刻 `SPEECH.stop()`（abort SSE + `stop(0)` + 清队列），延迟 ≤ 一个分块，然后立即回到聆听。
  - 弹窗常驻：`herCallOn()` 参与 `herLocked()`、弹窗 `open` 判定与收起按钮显隐，鼠标移出不收起。
- 视频通话（弹窗内按钮 / 双击形象）：同一通话音频链路 + 插件内画面，**不再代理 8003、不跳工作台页签**：`lysmor-her-video` 悬浮窗内是她的 `Live2DView` 大画面、右下角你的摄像头画中画（`getUserMedia({video:true})`，关闭即停轨道）、顶部相位与时长、底部挂断。
- 语音输入链路（两种通话共用）：麦克风 → `/voice/asr` → `inputActions.captureInsertion()/insertText()` + `submit()` 自动发送到当前 DSH 会话 → 她的回复由 `HerSpeakWatcher` 轮询队列拿到文本 → `SPEECH.enqueue` 流式播放。
- 语音对话（弹窗内按钮）：录音 → `/voice/asr` → `inputActions.captureInsertion()/insertText()` + `submit()` 自动发送 → 她的回复由 `HerSpeakWatcher` 轮询队列拿到文本 → `SPEECH.speak({text})` 流式播放。
- 流式播放（`SPEECH`，`src/client.js`）：SSE 每块 base64 PCM16 24kHz → `AudioBufferSourceNode` 按到达顺序排进 WebAudio 队列，边收边播；打断 = `AbortController.abort()`（关掉 SSE）+ `stop(0)` 所有源 + 清空队列。
  - 打断触发：通话中 VAD 检测到用户开口；以及播放中任意 `pointerdown` / `keydown`（捕获阶段，模块级只装一次）。
  - 延迟：打断在同一次事件回调里同步 `stop(0)`，不等待下一个分块；服务端 `res.on('close')` → `abort()` 上游，未播分块不会再产生。
- 同源开关：弹窗显隐 + 侧边栏 Lysmor 页签都读 `/rational?session=` 的 `bound`（=「她·开/她·关」）。
  - 侧边栏页签注册（`sidebarRightTabs.register` + 正文 slot）在 2.5s 轮询里随 `bound` 动态撤下 / 重新注册。
  - 「她·关」同时停掉自动朗读（轮询播放队列的前提是 `bound`）。
- 语音配置未就绪（缺 Key / enabled=false）时状态给出 blocker，路由返回可读错误，不用假成功。
- agent 工具：`lysmor_voice`（action=status/speak/transcribe/preview）
- 失败的语音请求只影响语音外壳，文本回复照常送达

## 6. 流式 TTS（MiMo V2.5）

- 文档口径：`mimo-v2.5-tts` 支持低延迟真流式；`voicedesign` / `voiceclone` 的流式接口目前是兼容模式（推理结束后一次性返回）。
  → 流式固定走 `mimo-v2.5-tts`（preset 音色，默认「冰糖」），用 `voice.tts.streamStyle`（内置 `HER_STYLE_PROMPT`）把语气拉回她那边。
- 请求：`{model:'mimo-v2.5-tts', messages:[{role:'user', content:语气指令},{role:'assistant', content:正文}], audio:{format:'pcm16', voice}, stream:true}`。
- 响应：SSE `choices[0].delta.audio.data` 为 base64 PCM16 24kHz 单声道；`[DONE]` 结束。
- 配置：`voice.tts.stream`（默认 true）、`voice.tts.streamVoice`、`voice.tts.streamStyle`；一次性合成（`/voice/tts`、`/voice/speak-message`）仍按 `voice.tts.mode` 走。
- 相关文件：`src/voice.js`（`buildStreamTtsRequest` / `parseStreamDelta` / `streamSynthesize`）、`src/index.js`（`/voice/stream` 路由）、`src/client.js`（`SPEECH` 玩家 + `HerDock`/`HerPopup`）、`src/config.js`（默认值 + `configMeta`）。
## 6. 验证与边界

- `node --test tests/`（含 `voice.test.mjs` 纯函数 11 例 + `voice-runtime.test.mjs` 真 apply 路由/监听 2 例，含 `/voice/stream` SSE 分块转发）
- 缺 Key / 未启用 / 上游 4xx / 超时都返回 `{ok:false,error}`
- 未做：长文分段朗读、voiceclone、TTS 情绪随生命状态自动变化；voicedesign 真流式上游未开放（流式固定用 preset 音色 + 语气指令）
