# 通话独立会话与 Lysmor-Sessions 内置工作区设计（定稿）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

日期：2026-12-18
范围：`dsh-plugin/lysmor-companion` 的语音通话 / 视频通话控制面、内置工作区、DSH 工作区/会话管理工具与客户端通话生命周期。

## 1. 背景与问题

旧实现把语音/视频通话挂在当前会话输入坞的 `HerDock` 上：

- 通话状态、麦克风、VAD、ASR、TTS 触发都拥有一个当前 `sid`；切换会话/工作区导致 `HerDock` 卸载即 `endCall()` 并释放租约。
- 通话入口在按会话的弹窗里，弹窗又依赖 `bound`、`primary` 和全局 `/voice/session-mode` 会话租约。
- 理智模式是按会话的（`session-state` 里每个 `sid` 的 `rational`），弹窗也是按会话挂载的。直接做“全局通话”会和这两处状态源冲突。
- 聊天/agent 的会话执行绑定在工作区，语音不能在指定工作区新建指定模型/预设的会话、给已有会话发消息或查询所有工作区/会话。

## 2. 定稿原则

1. **通话是全局单例控制面，不是任何用户工作区会话的附属物。** 同一宿主进程同一时刻只允许一个活动通话；切换当前查看的 DSH 会话或工作区、关闭/打开按会话弹窗、切换语音/视频模式都不能结束通话。
2. **通话的控制会话真实存在于 DSH 中，固定归属内置工作区 `Lysmor-Sessions`。** 插件在数据目录 `<STATE_DIR>/workspaces/Lysmor-Sessions` 创建目录并经宿主 `workspaceRegistry.create(dir, 'Lysmor-Sessions')` 注册工作区；名称固定为 `Lysmor-Sessions`。每次新通话由宿主 `sessionController.create({ workspaceId, sessionId: session-<随机 UUID> })` 显式传全新 sessionId 在该工作区创建一个全新的控制会话（不传 sessionId 时 DSH 会复用工作区里的空白会话）；挂断保留其会话记录，下一次通话创建新会话。旧控制会话不自动删除。
3. **语音只进入控制会话，不写入用户当前查看的会话。** 通话的 ASR 文本发到 `/voice/say` 时使用 `session = controlSid`；服务端识别出该 `sid` 是活动控制会话后直接走控制会话投递路径，不经过旧 branch/Talk/T 线，也不写任何用户会话的输入框。
4. **始终按会话的东西保留按会话：** 用户会话的绑定、理智模式、输入坞「她」按钮、悬停弹窗、普通文本会话的自动朗读判定仍按各自会话；目标会话的理智模式不会被通话工具顺手改动。
5. **通话自己的“按会话设置”只有一份：** 控制会话在 session-state 里标记 `{ bound: true, control: true }`，并拥有自己的 `rational`。它不抢占用户的 `__primary`；`isActiveSession` 对 `control:true` 的会话放行，所以控制会话能用她的人格与理智提示，但不会把别的主会话挤下线。
6. **全局 UI 与按会话 UI 分工：**
   - 按会话 `HerDock` 只负责本会话绑定/解绑、悬停打开弹窗、本会话理智；卸载时绝不停麦、不停通话。
   - `HerPopup` 保留按会话悬停弹窗（本会话常规交互、本会话理智），其中语音/视频按钮触发或挂断全局通话；弹窗不再持有麦克风/VAD。
   - 新全局 `HerCallHUD`（`shell.overlay` 常驻）在通话期间出现在任意工作区/会话之上：显示语音/视频、控制会话所在工作区 `Lysmor-Sessions`、听/想/说相位与时长、**控制会话专属理智开关**、挂断按钮。用户不依赖当前会话是否有输入坞/弹窗也能看到并挂断。
   - 视频窗 `HerVideoCall` 以全局通话模式为准显示，不再要求当前会话绑定或匹配旧 `callSid`。
7. **旧按会话通话租约/门禁客户端路径退役。** 新客户端使用 `/call/*`；旧 `/voice/session-mode` 服务端路由可保留给旧客户端/回归兼容，但新全局通话不使用它，也不再因“另一个会话正在通话”禁用按钮——因为同一时刻只有全局这一个通话，按钮行为是加入/切换/挂断当前全局通话。

## 3. 服务端设计

### 3.1 新模块 `src/call-hub.js`

`createCallHub({ ctx, stateDir, now, ttlMs, log, onControlCreated, onCallActive, onCallEnded, isControlBusy, cancelControl, isControlState })`

职责：
- **内置工作区**：`ensureWorkspace()`（单飞 memo）创建目录并调用 `ctx.get('workspaceRegistry').create(dir, 'Lysmor-Sessions')`；若已存在同路径但标题不对则 `setTitle('Lysmor-Sessions')`；宿主无 `workspaceRegistry` 时返回可读错误（不假装可用）。`init()` 在 apply 后异步预热，路由/工具调用时按需 await。
- **全局唯一通话状态**（进程内内存态）：`{ callId, mode: 'voice'|'video', controlSid, workspace: {id,title,path}, startedAt, updatedAt }`。所有变更串行化（promise 队列），并发 `start` 只创建一次控制会话/一个 callId。
- **生命周期方法：**
  - `state()`：先执行过期检测（`now - updatedAt >= ttlMs` 视为掉线：内部结束并 `onCallEnded`）；返回给客户端的只读快照：`{ ok:true, active, callId, mode, controlSid, workspace, startedAt, updatedAt, ttlMs }`。
  - `start({ mode })`：`voice`/`video`。若当前有活动且控制会话仍存在（`sessionController.list()` 可见）：更新 `mode` 与 `updatedAt`，保留同一 `controlSid`（语音↔视频只换通道，不换控制会话、不断上下文）；若是新通话/旧控制会话已不可见：`sessionController.create({ workspaceId })` 新建控制会话，重命名标题为 `语音通话 · HH:mm`（失败不致命，记日志），标记 control 会话状态，设活动状态并 `onCallActive(controlSid, mode)`。
  - `heartbeat({ callId })`：匹配且活动则更新 `updatedAt`；不匹配返回 `active:false`。
  - `end({ callId })`：匹配则清空活动并 `onCallEnded(controlSid)`；不匹配幂等返回当前状态。只结束通话，不取消已投递给目标会话的任务、不删除控制会话日志。
- **控制会话判定**：`isActiveControlSession(sid)`（活动且等于 controlSid）用于 `/voice/say` 拦截与 branch 守卫；`isControlSessionRecord(sid)` 通过 session-state 的 `control:true` 判定，用于提示注入与“不要主动消息投递到控制会话”。
- **控制语音投递 `handleSay({ session, text, utteranceId })`：**
  1. 必须匹配活动 `controlSid`，否则 `{ok:false, error:'通话已结束'}`。
  2. 确定性规则（无 LLM）：纯附和/应答（嗯、嗯嗯、好的、好、行、可以、收到、ok 等）→ `{ok:true, ignored:true, route:{route:'backchannel'}, ack:null}`，不打断她的播报；纯停止命令（停、停下、停止、别做了、等等、等一下、打住、先停）→ 若有活动控制轮次调用 `cancelControl`，返回 `route:{route:'stop'}, ack:'好，停了' / '好，没在做'`。
  3. 其余全部作为用户消息投递给控制会话：`sessionController.prompt({ sessionId: controlSid, requestId: utteranceId || randomUUID, mode: isControlBusy(controlSid) ? 'steer' : 'queue', content:[{type:'text',text}], ... })` 传入 `AbortController.signal`。空闲用 `queue` 启动新轮；控制会话在思考/调工具/流式时用 `steer`。返回 `{ok:true, control:true, route:{route:'work'}, admission:{result: mode==='steer'?'steered':'accepted'}, ack:''}`。失败返回可读错误（供客户端提示并恢复聆听）。
  - 投递通过 DSH `sessionController.prompt`，消息来源是用户（`user/message`），会话区可见；不自建第二聊天记录、不写用户当前会话。
- **TTS 与 branch 守卫**：`onCallActive` 由 index 调 `setVoiceMode(sid, mode)` 但明确跳过 branch/Talk 支线；`branchModeFor` / `branchSpeechActive` 对控制会话返回 false，从而改走已有非分支流式/轮末朗读路径，`speechGate` 因 `bound` + `voiceMode` 生效；`onCallEnded` 在清空 active 之前先调 `setVoiceMode(sid,'off')`（确保控制分支能识别该 sid）清队列/停流并保留控制会话状态。

### 3.2 服务端路由（挂在现有 webServer 注入处）

- `GET  /__lysmor-companion/call/state`
- `POST /__lysmor-companion/call/start`  body `{ mode: 'voice'|'video' }`
- `POST /__lysmor-companion/call/heartbeat` body `{ callId }`
- `POST /__lysmor-companion/call/end` body `{ callId }`

统一 JSON：成功 `{ok:true, active, callId, mode, controlSid, workspace, startedAt, updatedAt, ttlMs}`；服务缺失/失败 `{ok:false, error}` 并给 4xx/5xx。默认 TTL 60s（`LYSMOR_CALL_TTL_MS >= 50` 可覆盖），客户端每 8s 心跳。`GET /voice/say` 处理顺序调整：解析并校验 session/text 后，若 `callHub.isActiveControlSession(sid)` 直接交给 `handleSay`；否则维持旧 branch/gate/Talk 路径不变。旧 `/voice/session-mode` 保留兼容但新通话不用。

### 3.3 DSH 工作区/会话管理工具（`src/call-tools.js`）

注册为全局 agent 工具（与现有 `lysmor_*` 工具一致，使用 `ctx.tools.register` + string output JSON）：

1. `lysmor_workspaces_list()` → `{ok:true, workspaces:[{ id, title, path, builtin, sessionCount, sessionIds }]}`；`builtin` 仅当路径/标题等于内置 `Lysmor-Sessions`。只读，通过 `ctx.workspaceRegistry.list()`。
2. `lysmor_sessions_list({ workspace?, limit? })` → 通过 `ctx.sessionController.list({}, signal)` 拿可见会话（含 `projections.values.title`、running、blank、updatedAt 等），用 `workspaceRegistry.list()` 的 `sessionIds` 关联工作区；`workspace` 可用 id 或标题/标题不区分大小写精确匹配；返回 `sessionId, title, workspaceId, workspaceTitle, path, running, blank, agentAvailable, updatedAt, agentPreset`。默认 50 上限 100。
3. `lysmor_models_list()` → `{ok:true, default:{provider,model,reasoningEffort?}, providers:[{id, name?}], models:[{provider, id, name}]}`，通过 `ctx.llm.listProviders()/listModels(providerId)`，单个 provider 报错只记 `errors`，不整体假失败；工具供控制会话在创建会话前查可用模型。
4. `lysmor_session_create({ workspace, prompt?, title?, agentPreset?, provider?, model?, reasoningEffort? })`：
   - 解析工作区（id / 标题不区分大小写精确；失败列出可选工作区）。
   - 若给 `agentPreset`：`ctx.agentPresets.list()` 存在时按 id 或名称精确匹配并拒绝 `broken` 预设（失败列出可用预设）；无 presets 服务时透传由宿主判定。
   - 若给 model：解析 `provider/model` 或仅 `model`（遍历所有 provider 的 `listModels` 做精确 id/name 匹配；0/多匹配报可读错误）；若仅给 provider 必须同时给 model；用 `ctx.llm.resolveCallConfig` 存在时预检；模型预检失败不创建会话。
   - `created = await sessionController.create({ workspaceId, sessionId: session-<随机 UUID>, agentPreset? })`（强制新 sessionId，避免宿主复用工作区空白会话）；有模型时**不调用会保存全局默认模型的** `sessionController.selectModel`，而是 `const {agent} = await sessionController.resolveAgent(sessionId)` 后 `await agent.model.select(selection)`（模型预检已通过 `llm.resolveCallConfig`）；有 title 则 `rename({sessionId,title})`（失败记 warning 不丢已建会话）；有 prompt 则 `prompt({sessionId, requestId: randomUUID(), mode:'queue', content:[{type:'text',text:prompt}]}, AbortSignal.timeout(15000))`。
   - 返回 `{ok:true, sessionId, workspaceId, workspace, title, agentPreset, model, promptSent, warnings}`；任何阶段失败返回 `{ok:false, error, stage, ...已创建信息}`，不谎报成功。
5. `lysmor_session_send({ session, text, mode? })`：`session` 先按精确 sessionId，再在 `sessions_list` 结果里按标题精确/不区分大小写匹配；同名多个列候选报错；默认 `mode:'queue'`（可选 `steer`）；`sessionController.prompt({ sessionId, requestId: randomUUID(), mode, content:[{type:'text',text}], signal })`；返回 `{ok:true, sessionId, title, mode, accepted:true}`。不删除/归档/改模型/改预设。

工具说明与系统提示词补充（`order:121` 的 `lysmor:call-control` section，仅对 `control:true` 会话下发）：说明当前是全局通话控制会话、归属 `Lysmor-Sessions`；用简洁口语回复，不把工具结果/ID 生硬念出；需要管理其他工作区/会话时先查列表再创建/发消息；目标或模型/预设不明确时先问或列出可选项，工具失败如实告诉用户。此操作性契约在理智模式下也保留（不是情绪化人格内容）；原有 `lysmor:companion` section 对控制会话因 `bound+control` 生效，理智开关走该控制会话自己的 `rational`。控制会话在提示注入/主动消息目标过滤中不占用 primary，也不收主动推送（`targets` 过滤 `!st.control`）；`/rational` 禁止 `bound:false` 解绑 control 会话（返回 409，响应含 `control` 标记供客户端隐藏/阻止解绑）。

## 4. 客户端设计

### 4.1 模块级 `CALL` 控制器（脱离 React/HerDock 生命周期）

把原在 `HerDock` 闭包里的 `deliverText / startRecorder / stopVad / startVad / endCall / startCall` 等麦克风、VAD、ASR、打断通话逻辑提取为模块级单例 `CALL`：

- 状态：`callId`、`controlSid`、`media`、`vad`、`hands`、`chunks`、`rec`、`toastTimer`、`hbTimer`、`monitorTimer`、`starting` 等；不再绑定任何 `sid`。ASR/发言/打断一律用 `CALL.controlSid`。
- `CALL.ensureMonitor()`：首次调用启动 2.5s `GET /call/state` 监控 + 订阅 `SPEECH`（更新 `HER_UI.speaking`、通话相位 listening/speaking）。页面切换会话/工作区不会卸载模块级定时器。监控到服务端通话结束（TTL/别处挂断）→ 本地静默收尾停止麦克风/播放，不再 POST end。
- `CALL.startCall(kind)`：
  - 已在本页本地通话：点相同类型 → `endCall()`；点另一类型 → `POST /call/start {mode}` 切模式、保留同一控制会话/麦克风，仅更新 UI 与视频窗。
  - 本地未通话但服务端已有活动（另一标签页/重连）→ 先按服务端状态应用；若点击加入则启动本地麦克风；若只显示则 HUD 可挂断。
  - 无通话：`POST /call/start {mode}` 成功拿到 `{active, callId, controlSid, mode, workspace, startedAt}` 后，更新 `HER_UI`（`callKind/call/controlSid/callId/callWorkspace/callSince/callPhase`），启动 8s 心跳，再启动本地麦克风 VAD。麦克风失败则提示并 `POST /call/end` 收尾，避免幽灵通话。
- VAD/ASR 与原来相同，但：不再调用旧 `herVoiceMode`/会话租约；不再 `HER_WORK.open(当前 sid)`；`branchBargeMode=false`（不走监听分支）；`/voice/asr?session=controlSid`；`deliverText` 用 `session: controlSid` POST `/voice/say`，失败只提示并恢复聆听；`reportInterrupt(controlSid, ms,{cancel:false})`。
- `CALL.endCall()`（用户挂断）：停止 VAD/录音/流、清相位与 toast、停 8s 心跳、`POST /call/end {callId}`、重置 UI；`window.beforeunload` 不发送 end（让 TTL 清理；切会话/路由不触发 end）。
- `CALL.deliverText` 等保持原静态函数名/语义，便于旧回归切片；不再有任何写当前会话 composer 的路径。

### 4.2 按会话组件与全局组件

- `HerDock`：仅保留绑定轮询（`/rational?session=sid` 的 `bound/control`）、`HER_UI.sid/bound` 发布、悬停打开、点击绑定/解绑（`control:true` 会话点击只打开弹窗，不可解绑）。移除本地的 VAD/录音/门禁/通话清理/SPEECH 订阅；卸载不触碰 `CALL`。`data-state` 仍可从 `bound/rec/speaking` 读取（rec 来自 `HER_CTL.rec`）。
- `HerPopup`：只在当前会话 `bound` 悬停时显示（与之前一致）；通话期间即使当前会话未绑定，由全局 HUD 负责可见/挂断。弹窗底部语音/视频按钮调用 `CALL.startCall`；没有会话互斥禁用、没有租约续期 effect；`RationalIcon(sessionId = 当前 sid, scopeLabel='本会话')` 仍然只切当前会话理智。去掉旧 `/talk/state` 与 `talkUnavailable` UI（新通话不用 Talk 线）。
- `HerCallHUD`（新增，注册 `shell.overlay` id `lysmor-call-hud` order 93）：`herCallOn()` 时固定在视口（右下）显示，包含 `data-lysmor-call-hud`、模式（语音/视频）、`Lysmor-Sessions` 工作区名、相位文案/时长、`RationalIcon(controlSid, scopeLabel='通话控制会话', surface='call')` 与挂断按钮。样式加 `.lh-call-hud` 复用现有 tokens。
- `HerVideoCall`：`open = herCallIs('video') && herCallOn() && HER_UI.call === true`，不要求 `bound` 或匹配当前会话；摄像头流只随视频模式开关，语音↔视频切换不重建控制会话；挂断走 `HER_CTL.hangup`。
- `HerSpeakWatcher`：轮询目标改为：若 `herCallOn() && controlSid` → `controlSid`；否则 `当前 bound sid`。`bound` 门槛改为 `callActive || bound`，`autoOn` 仍以 `/voice/status.autoSpeak` 为准；目标切换时重置游标并 `init=1`。这样通话期间切到任意工作区/未绑定会话，控制会话的回复仍持续被朗读；挂断后回到当前会话绑定朗读规则。
- 模块级 `SPEECH` 订阅与 `CALL.ensureMonitor()` 在 `applyVoice` 中启动一次，不再依赖任何 `HerDock` 挂载。

## 5. 状态与兼容边界

- 会话状态文件 `session-state.json` 新增每会话 `control:true`（仅控制会话，永久保留以便用户打开历史通话会话时仍有人格）；不改变用户会话的 `bound/rational/__primary`。
- 旧服务端 `/voice/session-mode`、sayService branch/Talk 路径保留原样以兼容旧客户端与既有回归；新客户端不再调用它们，控制会话明确绕开。
- 没有 `sessionController`/`workspaceRegistry` 的宿主：`/call/state` 返回 `{ok:false,error}`，客户端提示不可用并禁用启动；不影响其他插件功能。
- 控制工作区不删除、不归档；用户在工作区列表可看到 `Lysmor-Sessions` 及其通话记录。会话创建/发消息只通过白名单工具，不直接操作数据库/文件系统。
- TTL 60s + 心跳 8s 清理浏览器异常关闭；单宿主进程内串行保证并发 start 只产生一个控制会话；不自动取消已投递到目标会话的任务。

## 6. 验收

1. 单测（fake ctx）：CallHub 创建/复用 `Lysmor-Sessions` 工作区；并发 start 单会话；voice↔video 保持 controlSid；心跳续期/TTL 过期/挂断清理与 onCallActive/onCallEnded 回调；handleSay 直接 prompt（queue/steer）、附和忽略、停止取消；CallTools 的工作区/会话/模型解析、create/send 成功与错误路径。
2. 客户端静态/VM 回归：CALL 控制器不再依赖当前 sid/HerDock；无旧 composer 回退；call/start/heartbeat/end 接线；弹窗理智仍按当前会话、HUD 理智按 controlSid；watcher 通话时 polling controlSid；HerDock 无卸载停麦/释放旧租约；旧 per-session gate 客户端代码移除。
3. 全量 `node --test tests` 通过（既有 979 用例按新架构更新预期），`node build.mjs` 同步 `lib/`。
4. 隔离宿主验证：临时 DSH profile/STATE_DIR 下加载插件，调用 call/start 检查 `Lysmor-Sessions` 工作区出现在 workspaceRegistry，控制会话 id 在返回中且可 /voice/say 投递 prompt（如可用）；不触碰桌面 62258 进程。

---

## 9. 追加迭代（2026-12-18 晚：全局弹窗动效 / 会话设置与派发监控）

1. **全局通话弹窗**：`HerCallHUD` 升级为完整 `.lh-global-pop`，在 `shell.overlay` 中常驻于任意会话/工作区之上，绑定 `Lysmor-Sessions` 的控制会话（`data-lysmor-control-sid`、RationalIcon scopeLabel=通话控制会话、surface=call）；展示 Live2D 舞台、生命状态、相位/时长、语音/视频切换、挂断、控制会话理智开关。按会话 `HerPopup` 在通话期间隐藏（`!herCallOn()`），挂断恢复。切换当前会话不触发卸载/停止通话。
2. **高级边框与升级动效**：`.lh-global-pop::before` 流动渐变描边（`lh-border-flow`）+ `::after` 高光内层/柔光阴影；`CALL.startCall` 在起呼前捕获按会话弹窗的 `getBoundingClientRect()` 存入 `HER_UI.callOrigin`，全局弹窗挂载后通过 Web Animations `el.animate` 从旧矩形 FLIP 展开到目标位置（translate/scale/opacity/blur，620ms），无起点时用 CSS `lh-global-enter`；尊重 `prefers-reduced-motion`；`resetUiCall` 清空起点。
3. **会话设置工具**：新增 `lysmor_session_update({session,bound?,rational?,takeover?})`，通过宿主 session-state（index 注入 `sessionState:{getStore,saveStore}`）按会话设置绑定与绝对理智；`lysmor_session_create` 新会话默认 `bound=true, rational=false`；控制会话禁止 `bound=false` 与 `takeover`（可切自己的 rational）；不调用 `selectModel`（不改全局默认模型），不自动设置/抢占插件既有的 `__primary` 主会话机制：无主会话时 bound 即 `active:true`（不写 `__primary`）；已有别的主会话时默认只绑定为附着会话（`active:false`），仅 `takeover:true` 且 `bound:true` 才接管 `__primary`；`bound:false` 清除本会话主会话资格（若它正是主会话）。`lysmor_sessions_list` 增补 `bound/rational/control/primary/active` 字段。
4. **派发监控与主会话职责**：`CALL_CONTROL_PROMPT` 明确控制会话是调度者/监听者、不执行任何任务；派发途径：`subagent`/`subagent_fork`（DSH 子代理）、`lysmor_session_create`（新会话带初始任务/默认绑定）、`lysmor_session_send`（已有会话 queue/steer）。新增 `lysmor_delegations_list()`：返回当前调用会话（`exec.agent`）通过本工具创建的/发送的会话任务状态（`dispatched/running/queued/waiting_input/completed/missing`，实时读取 `sessionController.state`）以及子代理任务：优先用 DSH 原生 `subagents.listDescendants(owner)` 返回的目录（含 mode/name/label/path/activity/诊断），不可用时回退 `sessionController.list` 的 `origin=subagent && parentSessionId=owner`；记录按 owner 保内存 LRU 50 条，提示词要求周期性调用它监控并汇报。
5. **测试**：call-tools 新增 session_update（含 primary/active/takeover）/delegations_list（含原生 subagents.listDescendants 目录）单测与执行上下文 exec 传递；bridge/protocol 工具数 23；voice-client 新增全局弹窗/边框/动效测试；call-hub 提示词断言覆盖不执行任务/派发/监控。另用独立探针 `.out/verify-session-tools.mjs` 通过注册后的 execute 验证 7 个会话管理工具的完整链路（8 项 PASS）。
6. **自审补充（DSH 机制）**：控制会话「不执行任务」不只靠提示词：利用 DSH `tools.guard` 注册 `createCallControlToolGuard`（`index apply` 通过 `ctx.tools.guard` + `ctx.effect` 安装），对 `exec.agent` 属于通话控制会话（`callHub.isControlSessionRecord`，含历史持久 `control:true` 会话）的调用，只放行 `CALL_CONTROL_ALLOWED_TOOLS`（7 个会话管理/监控工具 + `subagent` / `subagent_fork` / `subagent_*` / `list_subagent_models`），其余工具拒绝并给出改用派发/监控的提示；普通会话不受影响。子代理监控优先采用 DSH `subagents.listDescendants(owner)` 原生目录（含 activity/mode/name/path 与诊断），失败才回退 `sessionController.list` 扫描。

---

## 10. 2026-12-18 第三轮：切会话 Live2D、声纹拆分与全局弹窗体验

1. **切会话 Live2D 丢失修复**：`Live2DView` 卸载不再销毁 canvas/model；改为模块级 `LIVE2D_STAGE` 单例（PIXI Application + Live2DModel + canvas + 动作轮询），组件仅 attach/detach，DSH overlay 因切会话/工作区重挂时复用同一渲染实例。
2. **全局弹窗拖拽与边框**：`.lh-global-pop` 支持指针拖拽（交互元素豁免、移动阈值 3px 后 capture、视口夹紧、`localStorage[lysmor-global-pop-pos]` 持久化）；边框升级为 `@property --lh-rim-angle` conic 金属流光 + 蒙版描边 + `backdrop-filter` 玻璃内高光 + 分层阴影。
3. **声纹优先 / 音频拆分**：新增 `code/lab/voice/diarize_lib.py` 与侧车 `/diarize`、插件代理、voice status 字段。流程：能量 VAD → 谱平坦度/过零率剔除环境音/噪音 → 句内 1.2s/0.4s 窗口嵌入聚类 → 说话人边界（窗口中心中点）→ 每段与 legacy/social 人物档案匹配。客户端对每个 speech 子段分别 ASR、携带说话人/片段证据交付；噪音片段不送 ASR/不驱动主会话。
4. **控制会话声纹门**：`controlVoiceprintDecision` 放在 `call-hub.js`；控制 `/voice/say` 仅在主人声纹匹配或明确称呼/唤醒时 `handleSay`，旁人和未知/灰区/声纹不可用一律 ignored；保留无 addressee 的旧内部调用兼容。
5. **验证**：新增 `tests/voice-diarize.test.mjs`、控制声纹门单测；Python 合成音频探针验证 diarize_lib（两说话人切分 + 噪音剔除）与 HTTP `/diarize` 返回；未做真人语音准确率/EER 校准，不宣称识别准确率。

---

## 10. 第三轮排障（2026-12-18 17:30 之后：Live2D 跨会话丢失 / 声纹门卡死 / 思考相位）

1. **Live2D 舞台所有权**：旧 `LIVE2D_STAGE` 把单个 canvas 直接 append 到 React 管理的 `.lh-stage`（fallback 兄弟节点），且每个 `Live2DView` 都在 mount 时无条件 attach；多视图（会话弹窗隐藏仍挂载、全局弹窗、视频窗）并存时 canvas 被抢走，React 重渲染/overlay 重挂后宿主被清空，表现为切会话后全局形象丢失、会话弹窗只剩部分/头像缺失。修复：每个 `Live2DView` 渲染稳定空 host `.lh-stage-host`，canvas 只 append 到该 host；`LIVE2D_STAGE.hosts` 登记所有 host，`live2dStagePick` 只选 active 且优先级最高者（session 1 < global 10 < video 20；全局弹窗在视频窗打开时让位）；register/unregister/切换 owner 时重挂同一 canvas、重置 W/H、重新 observe host 并用 rAF+90ms 强制 resize + fit；`live2dStageFit` 仍按模型恒定画布尺寸 × 0.86 留头顶余量。
2. **人物档案数据根**：`speaker_service._load_profiles` 旧代码只看 `runtime/fish_runtime/state/social`，实际运行数据在 `data/state/social`（snapshot.json 与 voiceprints/custody.jsonl），导致社交域声纹永远不加载、只有旧 legacy 主人模板。现在 `_social_candidate_roots()` 同时检查 `LYSMOR_SOCIAL_ROOT`/`LYSMOR_DATA_ROOT`、`<repo>/data`、`<repo>/runtime/fish_runtime`，按实际存在账本的根用 `VoiceprintCustody(root)` 读取；legacy 主人档案按 `inner_sim` 校准 `matchThreshold`（当前 inner_sim 0.68 → 0.63，下限 0.55），`_match_vector` 按各档案阈值筛选并返回 owner/profileMatched。
3. **控制会话声纹门**：`controlVoiceprintDecision` 对 `diarized && profileMatched && owner===true` 直接放行（信任侧车按档案阈值给出的归属）；`profileMatched && owner!==true` 的旁人仍以 other-speaker 忽略；未知/灰区/不可用仍 fail-closed。此前主人匹配分卡在 0.7 以下会被丢，且被丢时客户端不改相位，导致停在「她在想…」且控制会话无任何消息（最新控制会话日志确实只有 session/title，无 user/message）。
4. **超时与相位看门狗**：diarize 默认预算 3.5s（代理、/voice/status、客户端）对真实语音嵌入过短，全部改为默认 8s、上限 20s；客户端 failed/ignored/backchannel/none 时恢复 listening 并显示原因；CALL monitor 对 thinking 相位加 25s 看门狗（SPEECH.isAudible 时不打断），避免任何丢回执/无回复场景永久「她在想」。
5. **测试**：`voice-diarize` 增加数据根/阈值校准/phase 看门狗断言；`call-hub` 增加 diarized owner:true 低分校准放行；`voice-client`/`live2d` 更新 Live2D owner/优先级/host 断言；全量 `node --test tests`：980 tests / 979 pass / 1 skip / 0 fail。

## 11. 2026-12-19 审计整改最终实现同步（E9/E10/E11/E4）

> 追加记录，不改写前文定稿与当日迭代；最终实现与验收见 [audit-remediation-plan-2026-12-19.md](audit-remediation-plan-2026-12-19.md) §5、[IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36。

### 11.1 E9 单一会话状态机（`src/session-state.js`）

- **唯一纯模块**：`effectivePrimary`/`primaryRaw`/`isActiveSession`/`boundCandidateSids`/`electNextPrimary`/`setBound`/`claimPrimary`/`syncPrimary`/`sessionView`；`index.js`、`/lysmor`、`/rational`、`call-tools.js` 的 sessionCreate/sessionUpdate/sessionList 全部改走它，不再各写布尔表达式。
- **显式 primary 语义**：读取路径只认显式 `store.__primary`（非空字符串），空串/缺失=无主，**读取绝不按 bound 自动选举**；`isActiveSession` 普通会话必须 `bound===true` 且 `sid === __primary`；`control:true` 会话始终 active 且不参与 primary 选举/不抢 primary。
- **迁移**：`setBound(store, sid, true)` 在无显式 primary 时让该会话成为 primary，已有 primary 不抢占（`takeover:true` 才接管）；解绑 primary 时按 sid 字典序确定性选举下一个 bound 非 control 或写空串 `''`；解绑非 primary 不动 primary；`claimPrimary(store, sid, takeover)` 供 `/lysmor on`；`syncPrimary` 仅供显式迁移写回（历史夹具用）。清空必须写 `''` 而非 delete——`saveStore` 以 `loadStore()+STORE` 合并，delete 会被磁盘旧值复活。
- **控制会话收尾**：`onCallEnded` 退出 `control` 后回到普通 bound；若当前无显式 primary，则显式认领该控制会话为 primary（否则合理收紧回 unbound 工具面）。未认领 primary 时 `/voice/say` 等仍按 `E_NO_BIND` 拒绝投递（保留 cue no-primary 契约）。
- **测试**：`tests/session-state.test.mjs`（重写为显式 primary 语义）、`tests/exposure-lifecycle-wiring.test.mjs`（E9 路由/抢占/解绑选举/工具面重算）、`tests/call-tools.test.mjs` 及 20 个既有测试夹具补显式 `__primary`（或经 `syncPrimary` 显式迁移，未放宽业务断言）。
- **残余**：`lib/session-state.js` 需主代理最终 `node build.mjs` 刷新为显式 primary 语义（旧 lib 仍自动选举导致 `tests/cue.test.mjs:214` 读 lib 时失败；t9 用临时 lib 副本替换后 cue 8/8 通过）。

### 11.2 E10 控制会话声纹门服务端核验与挂断竞态

- **客户端不自证**：`/voice/say` 控制分支忽略客户端 `addressee` 里的 `owner/ownerScore/profileMatched/diarized/wakeWord/speakerLabel`，只取 `voiceToken`（+ 可选 `utteranceId`）与文本；`client.js` 的 `deliverText`/`evidenceFor` 只发送 `voiceToken` + 片段上下文。
- **服务端核验**：用活动通话 `callId` + `voiceToken` + `text`（+ `utterance_id?`）调用侧车 `POST /call/utterance`（2500ms 超时）；`sidecarVoiceprintEvidence(result, socialOwnerId())` 把侧车响应映射成控制门证据，再由 `controlVoiceprintDecision` 判定（显式 owner 或 `matched/confirmed` 且 `person_id===服务端 owner_id` 才放行；matched 非 owner/provisional/acquaintance → `other-speaker`；unknown/ambiguous/uncalibrated/opted_out/disabled → `voiceprint-unknown`；侧车明确拒绝 `E_UNKNOWN_TOKEN` 也按未确认处理，不当作不可用降级）。无 token/无活动通话/侧车 500 或超时按无任何声学证据走既有 `voiceprint-unavailable-open` 降级，`addressee.speaker.failCloseOnUnavailable=true` 仍拒绝。文本称呼/唤醒词由服务端 `vocativeHit` 判定。
- **挂断竞态**：`handleSay` 为 `sessionController.prompt` 传 `AbortSignal`（15s 超时）；通话结束 `finishActive` 会 abort 在途 prompt 并标记 ended；投递前、prompt 返回后、catch 三处二次检查同一活跃 call，否则返回 `E_CALL_ENDED`（`/voice/say` 映射 409）。`originBriefSent` 仅在 prompt 成功且通话仍有效后置 true；失败返回 `E_PROMPT_FAILED`（502），简报可重发。
- **验证**：`tests/call-hub.test.mjs`（`sidecarVoiceprintEvidence`、handleSay 取消/简报、originBriefSent 3 组）、`tests/social-call-voice.test.mjs`（服务端核验/伪造 owner/sidecar 不可用/E_UNKNOWN_TOKEN）、`tests/voice-diarize.test.mjs`（客户端只提交证据引用）。
- **残余风险**：真实 speaker_service 响应没有显式 `is_owner` 字段，真实 `matched` 依赖服务端读取与侧车同一份 social snapshot 的 `owner_id`；若 `bridge.fishRuntimeDir` 与侧车数据根不一致或快照缺失，matched 按旁人 fail-closed（拒绝，不会误放行），上线前需确认两处数据根一致。既有唤醒词/称呼语义仍允许旁人称呼放行（按原设计）。

### 11.3 E11 delegations 有界并发与总预算

- `call-tools.js` 可配默认值：`concurrency=8`（夹紧 1..32）、`probeTimeoutMs=2500`（10..30000）、`totalTimeoutMs=4000`（50..60000，整轮共享 deadline，含 `sessionController.list`、`listDescendants`、状态探测与列表回退路径）、记录 `ttlMs=6h`（1ms..7d）、`maxOwners=32`（1..1000，按最旧记录淘汰）。
- `mapLimit` 有界并发探测；每条 timeout 取 `min(probeTimeoutMs, remainingMs(deadline))`；`speaker`/子代理状态语义与结果条目保持。记录存于内存 Map（按 owner 分组，每 owner 最多 50 条，`recordDelegation` 仅记录调用方 sid），通话结束通过 `registerCleanup`（index `onCallEnded` 调用 `cleanupCallDelegations(sid)`）清理该控制会话记录；TTL/上限清理兜底。
- **验证**：`tests/call-tools.test.mjs` E11 四组（50 个慢任务有界并发+总预算、listDescendants 挂起、sessionController.list 挂起、记录清理+TTL）。
- **残余**：记录仅进程内内存，不跨宿主重启持久化（重启后按空历史开始）；如后续需要跨重启监控应在有明确需求时再落盘。

### 11.4 E4 语音 env Key 兜底

- `src/voice.js` 的 `resolveVoice(cfg, env = process.env)` 默认读取 `process.env`；`synthesize`/`streamSynthesize`/`transcribe`/`voiceStatus` 均用 `resolveVoice(cfg)`，仅环境变量 `MIMO_API_KEY`/`LYSMOR_VOICE_API_KEY` 可用时 `keySource='env'` 且不再误报缺 Key；显式传入 env 注入的测试隔离仍可用。验证：`tests/voice-env.test.mjs`（3 条，假 fetch 无网络）与 `tests/voice.test.mjs`。
