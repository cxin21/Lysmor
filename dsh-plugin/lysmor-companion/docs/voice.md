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
  - `shell.overlay`：`lysmor-her-popup`（按会话悬浮弹窗）+ `lysmor-call-hud`（全局通话 HUD，通话中在任意会话/工作区常驻，含模式、控制工作区、相位/时长、控制会话理智开关、挂断）+ `lysmor-her-video`（全局视频通话窗，仅视频通话时显示）+ `lysmor-voice-watch`（自动朗读观察者，无渲染）。
  - `conversation.chat.assistant-actions` / `conversation.composer.dock`：旧的「读出来」与按会话语音输入入口已移除；语音统一走通话链路。
- 弹窗（`HerPopup` + `HerStage` + `Live2DView`）内容：形象占主体（缺模型/运行时退回原生 SVG Coo 并写明原因）、她的此刻（活动 1–2 行 + 精力/口渴/情绪细条）、底部图标条：语音通话 / 视频通话 / 绝对理智（仅本会话）；通话中在形象与按钮之间显示通话条（相位点 + 文案 + 时长 + 挂断）。按会话弹窗只在当前会话 `bound=true` 且悬停/点击打开时显示。
- **全局通话（2026-12-18 重构；设计见 `docs/design-detached-call-control-2026-12-18.md`）**：
  - 服务端 `src/call-hub.js` 在宿主进程内持有唯一活动通话，不归属于任何用户工作区会话；控制会话固定归属内置工作区 `Lysmor-Sessions`（数据目录 `<STATE_DIR>/workspaces/Lysmor-Sessions`，首次使用自动经 `workspaceRegistry.create(dir, Lysmor-Sessions)` 创建/校正标题，出现在 DSH 工作区列表）。
  - 控件：`GET /__lysmor-companion/call/state`、`POST /call/start {mode, originSid?}`、`POST /call/heartbeat {callId, callToken}`、`POST /call/end {callId, callToken}`。`start` 返回仅发起者持有的 `callToken`，`state` 快照不返回 token；心跳/挂断/切换/控制语音投递必须同时匹配 `callId`（或控制会话）与 `callToken`，第二个标签页只能看到“另一标签页通话中”，不能静默开麦或挂断。每次新通话通过 `sessionController.create({workspaceId, sessionId: session-<随机 UUID>})` 强制新建控制会话；voice↔video 原持有者复用同一控制会话与 callId；挂断保留记录，下次新建。`start` 接收来源 `originSid`，首条控制消息会附带该来源会话最近 6 条摘要作背景（只注入一次）。TTL 60s（`LYSMOR_CALL_TTL_MS>=50`），客户端每 8s 心跳（带 5s 超时），掉线自动过期并触发 `onCallEnded(controlSid)`。
  - 控制会话在 session-state 持久标记 `{bound:true, control:true}`，不占 `__primary`；`isActiveSession` 对 control 放行，所以仍有她的身份/记忆/理智注入。`/rational` 响应带 `control`；控制会话不能解绑（POST `bound:false`/`toggle-bound` → 409），但可以切自己的 `rational`。
  - 客户端模块级 `CALL` 单例（`src/client.js`，不随 `HerDock` 挂载/卸载）管理麦克风/VAD/ASR/心跳/全局监控；切换 DSH 会话/工作区不断线。`applyVoice` 调一次 `CALL.ensureMonitor()`：订阅 SPEECH 更新 `HER_UI.speaking`/通话相位，并每 2.5s 轮询 `/call/state` 同步别处开始/结束的通话。
  - 通话语音入口：麦克风 → `/voice/asr?session=<controlSid>`（带 `x-lysmor-call-token`）→ `POST /voice/say` 的 control 分支 `callHub.handleSay`（在旧 gate/branch 之前）：纯附和（嗯/好的/收到/ok…）忽略不打断；纯停止（停/停下/打住…）调用 `sessionController.cancel({sessionId:controlSid})`；其余用 `sessionController.prompt({sessionId:controlSid, mode: 忙碌时 steer 否则 queue, ...}, signal)` 直接投给控制会话，不写任何用户会话输入框。接受后立即入队一句短 ack（按 utteranceId 去重）；控制会话不做长文流式朗读，轮末用 `renderCallSpeech` 生成长度上限为 `callBranches.speechMaxChars`（默认 96）的短口语稿再入队。`HerSpeakWatcher` 轮询 `voice/queue?session=controlSid` → `SPEECH.enqueue` 播放。
  - **明确边界**：`callBranches` 的 Listener/Speaker/Talk/Meeting 可见分支只服务旧按会话通话路径；全局 `/call/*` 控制会话在 `branchModeFor`/`branchSpeechActive` 返回 false、客户端 `branchBargeMode=false`，不启用 Meeting 自动记录。全局通话用“短 ack + 轮末短口语稿 + 调度者控制会话”实现同类体验，不再让文档/测试误以为两套链路已合并。
  - 理智隔离：弹窗的 `RationalIcon` 仍绑定当前查看/绑定会话；全局 HUD 的 `RationalIcon` 绑定 `HER_UI.controlSid`（`scopeLabel=通话控制会话`、`surface=call`），切通话理智不改当前/目标会话，反之亦然。
  - 视频通话窗 `HerVideoCall` 只在 `herCallIs("video") && herCallOn() && HER_UI.call` 时显示（不要求当前会话绑定）；摄像头流只在打开视频窗期间存在。旧的按会话租约 `/voice/session-mode` 与 `/talk/state` 客户端轮询/门禁已移除（服务端旧路由保留兼容，新客户端不再调用）。
- 管理工具（`src/call-tools.js`，走宿主公开服务，不直接写数据库/文件系统）：`lysmor_workspaces_list`（列出全部工作区，标记 builtin）、`lysmor_sessions_list({workspace?,limit?})`（读 `sessionController.list`，关联工作区/agentPreset，过滤 subagent/side）、`lysmor_models_list`（聚合 provider/model 与默认选择，只读）、`lysmor_session_create({workspace, prompt?, title?, agentPreset?, provider?, model?, reasoningEffort?})`（强制新 sessionId；模型只装到新会话自己的 agent：`resolveAgent(sid).agent.model.select(...)`，绝不调用会改全局默认模型的 `sessionController.selectModel`；不碰 rational/bound/primary）、`lysmor_session_send({session,text,mode?})`（sessionId 或唯一标题；queue/steer；不改模型/预设/理智/绑定）。控制会话另获 `order:121` 的 `lysmor:call-control` 操作性契约 section。

- **2026-12-18 追加：全局弹窗、边框动效与派发监控**：
  - 通话期间在任意 DSH 会话/工作区显示完整全局弹窗 `.lh-global-pop`（`HerCallHUD`，`shell.overlay` id `lysmor-call-hud`）：绑定 `Lysmor-Sessions` 的控制会话（`data-lysmor-control-sid`），展示她的 Live2D 舞台/状态/活动、相位/时长、语音/视频切换、挂断、控制会话专属 `RationalIcon(surface=call)` 与工作区/控制会话标识；`data-lysmor-global-popup=open` 表示常驻。切换当前 DSH 会话/工作区不卸载；按会话 `HerPopup` 在通话期间隐藏（`open && !herCallOn()`），挂断后恢复。
  - 边框：`.lh-global-pop::before` 使用流动渐变描边（`lh-border-flow` 7s），`::after` 内层高光/柔光斜向表面；升级动效：`CALL.startCall` 捕获按会话弹窗矩形 `HER_UI.callOrigin`（无弹窗则 fallback `HER_UI.rect`），全局弹窗挂载后用 `el.animate` FLIP 式 `translate/scale/opacity/blur` 从旧矩形展开 620ms（`cubic-bezier(.22,1,.36,1)`），无起点用 `lh-global-enter`；`prefers-reduced-motion` 禁用。
  - 管理工具追加：`lysmor_session_update({session, bound?, rational?, takeover?})`：按 sessionId/唯一标题管理某会话是否绑定 Lysmor（`bound`）与是否启用绝对理智（`rational`）；新建会话 `lysmor_session_create` 默认 `bound=true, rational=false`；通话控制会话托管不可解绑（bound=false 报错）也不能 takeover，可切自身 rational；工具直接读写宿主 session-state（通过 `sessionState.getStore/saveStore`），不碰全局默认模型，不自动设置/抢占插件既有的 `__primary` 主会话机制：无主会话时 bound 即 `active:true`（不写 `__primary`）；已有别的主会话时默认只绑定为附着会话（`active:false`），只有明确 `takeover:true` 且 `bound:true` 才接管 `__primary`；`bound:false` 清除本会话的主会话资格（若是主会话）。`lysmor_delegations_list()`：以调用者 `exec.agent` 的会话为 owner，返回通过 `lysmor_session_create/send` 记录的任务状态（`dispatched/running/queued/waiting_input/completed/missing`，实时结合 `sessionController.state` 的 running/queue/pendingInput）以及子代理任务：优先调用 DSH 原生 `subagents.listDescendants(owner)`（返回 mode/name/label/path/activity 与诊断行），服务不可用或失败时回退 `sessionController.list` 中 `origin=subagent && parentSessionId=owner`。`lysmor_sessions_list` 返回每个会话 `bound/rational/control/primary/active`。
  - 控制会话提示词新增「调度者/监听者，不是执行者」：自己不执行任何任务（不读写文件/改代码/运行命令），只通过 `subagent/subagent_fork` 派代理、`lysmor_session_create` 新建会话、`lysmor_session_send` 向已有会话派发任务，派发后必须周期性调用 `lysmor_delegations_list` 监控自己派发的任务并汇报；`lysmor_session_update` 可用于按用户要求调整 bound/rational，若返回 active:false 说明已有别的主会话，只有用户明确要求切换主会话时才传 takeover:true。
  - **自审补充（DSH 机制）**：除提示词外，利用 DSH 的 `tools.guard` 注册控制会话工具守卫（`createCallControlToolGuard`，`index apply` 时通过 `ctx.tools.guard` + `ctx.effect` 安装）：当 `exec.agent` 是通话控制会话（`callHub.isControlSessionRecord`）时，只放行 `lysmor_workspaces_list` / `lysmor_sessions_list` / `lysmor_models_list` / `lysmor_session_create` / `lysmor_session_send` / `lysmor_session_update` / `lysmor_delegations_list` 以及 `subagent` / `subagent_fork` / `subagent_*` / `list_subagent_models`，其余工具（bash/read/write/edit/pwsh 等）直接拒绝并提示改用派发/监控；普通会话不受影响。
- **2026-12-18 第三轮修复：Live2D 单例、声纹拆分多说话人与全局弹窗拖拽**：
  - `Live2DView` 不再在卸载时销毁形象：`LIVE2D_STAGE` 持有单例 PIXI app/model/canvas，组件只管 attach/detach；切换 DSH 会话、overlay 重挂、按会话弹窗让位给全局弹窗时 canvas 重新挂到新 host，模型/动作/口型不丢。
  - 全局弹窗 `.lh-global-pop` 可拖拽：`onPointerDown/Move/Up` 只在非按钮元素且移动≥3px 后 `setPointerCapture`，位置存 `localStorage[lysmor-global-pop-pos]`，重挂恢复并夹在视口内；不干扰双击切换视频。边框改为 `@property --lh-rim-angle` conic 金属流光（1.6px 蒙版描边）+ `backdrop-filter` 玻璃高光 + 分层阴影，拖动态加深投影。
  - 声纹多说话人：本地侧车新增 `POST http://127.0.0.1:8765/diarize`（`diarize_lib.py`），返回 `segments:[{startMs,endMs,kind,speakerKey,speakerLabel,personId,profileMatched,owner,ownerScore,score}]`；`kind=noise` 的环境音/噪音不送 ASR，`kind=speech` 按说话人变化点拆分并与 legacy/social 声纹档案匹配（只读）。插件代理 `/__lysmor-companion/voice/speaker/diarize`；`/voice/status.addressee.speaker` 新增 `diarizeUrl/diarizeTimeoutMs`（默认 **1200ms**，可配 `addressee.speaker.diarizeTimeoutMs` 200..5000）；超时直接回退单段 ASR，不再同步阻塞 8 秒。侧车支持可选 `LYSMOR_SPEAKER_TOKEN` / `--token` 的 Bearer 校验，插件 `serviceToken` 已走 `Authorization: Bearer`。
  - 客户端 worklet `sendFinal` 对 final 音频先做 diarize，再对每个语音片段分别 ASR，按片段携带 `ownerScore/owner/speakerLabel/personId/profileMatched/diarized/segmentStartMs/EndMs` 交付；纯噪音不发 `/voice/say`；diarize 不可用/超时回退旧单段。`sanitizeAddresseeEvidence` 白名单同步保留这些字段。
  - 控制会话 `/voice/say` 前置声纹门 `controlVoiceprintDecision`：主人匹配或文本唤醒/称呼放行；明确识别出的旁人/灰区/未知拒绝并返回 `{ok:true,ignored:true,route:{route:none,reason}}`。侧车故障/超时导致完全无声纹证据时，默认降级放行并标记 `voiceprint-unavailable-open`（`degraded:true`），避免整通电话失声；需严格模式时设 `addressee.speaker.failCloseOnUnavailable=true`。
- **2026-12-18 追加（第三轮排障）**：
  - **Live2D 舞台所有权**：每个 `Live2DView` 只渲染 React 稳定的 `.lh-stage-host` 空容器，canvas 由 `live2dStageRegister/Unregister` 管理；`live2dStagePick` 只选 active 且优先级最高 host（会话弹窗 1、全局弹窗 10、视频窗 20；视频通话时全局弹窗让位）。切会话/overlay 重挂只重挂同一 canvas，`live2dStageResize` 以 host 实测尺寸 `renderer.resize` + `live2dStageFit` 重排模型；会话弹窗通话时 active=false、挂断后恢复。
  - **声纹档案数据根与阈值**：侧车读取 `data/state/social`（snapshot + voiceprints/custody）与 legacy `people/`，兼容 `runtime/fish_runtime`；legacy 主人按 inner_sim 校准阈值（当前 0.68 → 0.63）；diarized `profileMatched && owner:true` 直接放行；diarize 默认超时 1200ms（上限 5000ms）。
  - **相位与降级**：客户端相位为 `connecting / listening / thinking / speaking / degraded / idle`；开始通话先显示“正在接通…”，语音未就绪（`/voice/status.ready===false`）在开麦前直接拦截并释放通话，不制造幽灵通话。ASR/TTS/网络失败进入持久 `degraded` 文案（如“语音合成失败，可看文字”）；CALL monitor 25s thinking 看门狗只在服务端 `busy===false`、队列为空且无播放时提醒，避免误判仍在执行。VAD 默认静音等待 **800ms**（可配 300..10000ms）。
  - **设备与网络加固**：主插件枚举 `audioinput/videoinput`，HUD/视频窗可选麦克风/摄像头，`deviceId` 约束生效；音频/视频轨 `onended` 会提示并尝试重建/停止，视频权限被拒不再静默。客户端 `/call/*`、心跳、ASR、`/voice/say` 调用有超时；`/voice/stream` 有 12s 无分块停顿超时并按项失败继续；服务端 `sessionController.list/create` 分别有 3s/15s 超时。`/call/start` 响应错误码 `E_CALL_BUSY` → HTTP 409。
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
