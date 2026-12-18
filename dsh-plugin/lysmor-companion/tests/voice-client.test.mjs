/** P1/P2 客户端契约的源码级回归（不启动浏览器）：
 *  - 按句播放：watcher 走 SPEECH.enqueue（追加、不打断上一句），不再用 speak() 逐句 stop；队列游标用 seq + init=1。
 *  - 免提 VAD、三态、弹窗语音/视频入口：关键代码存在且语义点齐全；
 *  - 按会话“用语音给当前会话发消息”的旧 composer 草稿/提交链路已移除。
 * 这是「接线存在性」检查，不是行为验证——真正的麦克风/回声/打断时序需要真浏览器，见设计文档 §6。 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')

function slice(start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, '必须能找到代码区段：' + start)
  return src.slice(i, j)
}

test('P1：播放器有 enqueue（追加不打断）与代际号；watcher 用 enqueue + seq 游标', () => {
  const speech = slice('var SPEECH = (function () {', '// 打断：播放中用户点击或按键')
  assert.ok(speech.includes('function enqueue(body)'), '必须提供 enqueue')
  assert.ok(speech.includes('function speak(body) { stop(); return enqueue(body) }'), 'speak = 先停再追加（单句试听/兜底）')
  assert.ok(speech.includes('if (gen !== st.gen)'), '打断后迟到的分块必须被代际号挡掉')
  assert.ok(speech.includes('st.gen += 1'), 'stop() 必须推进代际号')
  const watcher = slice('function HerSpeakWatcher() {', 'function applyVoice(ctx) {')
  assert.ok(watcher.includes('SPEECH.enqueue({ text: it.text, _id: it.id })'), '自动朗读必须逐句追加，不能每句 stop 掉上一句')
  assert.equal(watcher.includes('SPEECH.speak('), false, '自动朗读不得用 speak()（会打断正在播的上一句）')
  assert.ok(watcher.includes("'&init=1'"), '首次轮询必须 init=1：只取游标不回放')
  assert.ok(watcher.includes("'&since=' + cursorRef.current"), '游标必须按 seq 传 since')
  assert.equal(watcher.includes('it.at > lastRef'), false, '旧的时间戳游标必须删掉（同毫秒会丢句）')
})

test('P2：免提 VAD 参数与打断接线', () => {
  assert.ok(src.includes('var VAD = { threshold: 0.045, duringSpeech: 0.09, silenceMs: 800'), '通话门限与默认 800ms 静音断句必须写死在可审计的位置')
  assert.ok(src.includes('asrCfg.silenceMs'), 'startVad 必须读取 /voice/status 下发的静音等待配置')
  assert.ok(src.includes('asrCfg.maxSegmentMs'), 'startVad 必须读取 /voice/status 下发的单段上限配置')
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('echoCancellation: true'), '免提必须请求回声消除（外放场景）')
  assert.ok(vad.includes('v.barge.frame('), '打断必须走 L1 状态机（duck→suspend→commit/resume）')
  assert.ok(vad.includes('SPEECH.duck()'), '首个有声帧必须 duck（冻结播放位置、不清队列）')
  assert.ok(vad.includes("ev.type === 'commit'") && vad.includes('SPEECH.stop()'), '2s 后仍有人说才提交打断：停播并清队列')
  assert.ok(vad.includes('reportInterrupt(sid, ms, { cancel: true })'), '真打断必须上报 played_ms 并取消服务端当前 turn（真实打断）')
  assert.ok(vad.includes('VAD.silenceMs'), '静音断句用统一常量')
  assert.ok(vad.includes('VAD.maxSegmentMs'), '单段必须封顶，不能一直录')
  assert.ok(src.includes('function stopVad()'), '必须有统一的停止/清理入口（卸载、切模式都走它）')
})

test('按会话语音发消息入口已移除：不得残留 composer 草稿/提交与重试链路', () => {
  for (const legacy of ['function stepDelivery()', 'function stopDelivery()', 'pendingRef', 'deliveryTimer', 'deliverRef', 'useInput', 'inputActions', 'HER_CTL.stopVoice']) {
    assert.equal(src.includes(legacy), false, '按会话语音发消息旧链路必须清除：' + legacy)
  }
  const deliver = slice('function deliverText(text) {', '// ---- 录音：一段音频')
  assert.equal(deliver.includes('stepDelivery'), false, '失败不得回退到当前会话输入框提交')
  assert.equal(deliver.includes('setDraft'), false, '不得写当前会话草稿')
  assert.ok(deliver.includes('failDelivery'), '失败走显式提示并恢复聆听')
})

test('通话：三态与弹窗通话入口', () => {
  assert.ok(src.includes("'data-state': stateName"), '「她」按钮要暴露空闲/聆听/说话三态')
  assert.ok(src.includes("var stateName = !bound ? 'off' : (rec ? 'listening' : (speaking ? 'speaking' : 'idle'))"))
  assert.ok(src.includes("'data-lysmor-call': 'voice'"), '弹窗要有语音通话入口（可被测试定位）')
  assert.ok(src.includes("'data-lysmor-call': 'video'"), '弹窗要有视频通话入口')
  assert.ok(src.includes("'data-lysmor-callbar'"), '通话中必须显示通话条（相位 / 时长 / 挂断）')
  assert.ok(src.includes('var toast = msgOfTalk'), '免提时也要能看到识别文本/错误 toast')
})

test('全局通话：/call/* 控制面、不依赖会话租约；打断走队列 cut', () => {
  assert.ok(src.includes("callStart: '/__lysmor-companion/call/start'"))
  assert.ok(src.includes("callHeartbeat: '/__lysmor-companion/call/heartbeat'"))
  assert.ok(src.includes("callEnd: '/__lysmor-companion/call/end'"))
  assert.ok(src.includes("callState: '/__lysmor-companion/call/state'"))
  const call = slice('function startCall(kind) {', 'function ensureMonitor() {')
  assert.ok(call.includes('postJson(API.callStart, startBody, 15000)') || call.includes('postJson(API.callStart, { mode: k, callId: st.callId, callToken: st.callToken }, 15000)'), '通话启动走全局 /call/start 并带超时/持有者凭据')
  assert.ok(call.includes('startHeartbeat()'), '通话中按心跳续期')
  assert.ok(call.includes('startVad(k)'), '服务端返回控制会话后才起麦克风')
  assert.ok(call.includes("if (st.local && herCallIs(k)) { endCall(); return }"), '本地通话中再点同类型才挂断')
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('currentCallSid()'), '通话只能投给服务端分配的控制会话')
  assert.equal(vad.includes('herVoiceMode('), false, '起麦不再依赖旧会话租约门禁')
  assert.ok(vad.includes('resolveBargeGateStatus(stResp)'))
  assert.ok(vad.includes('branchBargeMode = false'), '控制会话不走旧 Listener 分支')
  assert.ok(src.includes('CALL.ensureMonitor()'), '全局通话监控在 applyVoice 常驻启动')
  const watcher = slice('function HerSpeakWatcher() {', 'function applyVoice(ctx) {')
  assert.ok(watcher.includes('var targetSid = (callOn && controlSid) ? controlSid'), '通话中朗读跟控制会话')
  assert.ok(watcher.includes('if (it.cut) { SPEECH.stop(); chainRef.current = Promise.resolve(); return }'))
  const vcall = slice('function HerVideoCall() {', 'function HerCallHUD() {')
  assert.ok(vcall.includes("herCallIs('video') && herCallOn() && HER_UI.call === true"), '视频窗以全局通话为准')
  assert.ok(vcall.includes('var vc = { width: 320, height: 240 }') && vcall.includes('getUserMedia({ video: vc, audio: false })'), '视频通话使用本地摄像头画中画（支持 deviceId 约束）')
  assert.ok(vcall.includes('streamRef.current = st'), '视频通话必须持有本地摄像头流')
  assert.ok(vcall.includes('st.getTracks().forEach'), '视频窗卸载必须停摄像头')
  for (const legacy of ['toggleRec', 'VideoPanel', 'CompanionView', '说一句', '按住说话', '停止说话', '停止录音', 'videoAudio', 'wsVideo', 'videoJson', 'videoLook', 'ws/video', 'video/audio', 'video/json', 'video/look', '再点一下停止', '点麦克风可打断', "if (n === 'mic')", "if (n === 'wave')", 'speakMessage']) {
    assert.equal(src.includes(legacy), false, '旧说一句/按住说话或 8003 旧视频舞台残留必须清除：' + legacy)
  }
  assert.equal((src.match(/data-lysmor-call':/g) || []).length, 4, '按会话弹窗与全局通话弹窗各有语音/视频两个入口（共 4 个按钮）')
  assert.ok(src.includes('function herSetHandsfreeLocal(v)'), '免提状态函数必须存在')
})

test('全局单例与按会话弹窗：无旧会话互斥门禁，切换会话不断线；HUD 理智只切控制会话', () => {
  for (const legacy of ['function herGateBlocked()', 'function herGateTitle()', 'function herVoiceMode(', 'HER_CTL.mode', 'HER_CTL.sid', 'HER_WORK.open(sid)']) {
    assert.equal(src.includes(legacy), false, '旧按会话通话门禁残留：' + legacy)
  }
  const popup = slice('function HerPopup() {', 'function HerVideoCall() {')
  assert.ok(popup.includes('var open = bound && !HER_UI.hidden && HER_UI.open === true'), '按会话弹窗仍只在当前会话绑定+悬停时出现')
  assert.ok(popup.includes("HER_CTL.call('voice')") && popup.includes("HER_CTL.call('video')"))
  assert.ok(popup.includes("jsx(RationalIcon, { key: 'rat', sessionId: sidOfNow()"), '弹窗理智仍绑定当前会话')
  const hud = slice('function HerCallHUD() {', 'function sidOfNow() {')
  assert.ok(hud.includes('data-lysmor-call-hud'), '全局 HUD 常驻')
  assert.ok(hud.includes("sessionId: HER_UI.controlSid, scopeLabel: '通话控制会话', surface: 'call'"), 'HUD 理智只绑控制会话')
  assert.ok(src.includes("scope.slots.register({ name: 'shell.overlay', id: 'lysmor-call-hud', order: 93 }, HerCallHUD)"))
  const dock = slice('function HerDock(props) {', '// 精简图标')
  for (const bad of ['stopVad()', 'endCall()', 'herVoiceMode(', 'HER_WORK.open(', 'API.voiceMode']) assert.equal(dock.includes(bad), false, 'HerDock 挂载/卸载不得操作全局通话：' + bad)
})

test('通话：连续性与相位（听 → 想 → 说 → 再听），不因播放结束掉出通话', () => {
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes("herSet({ callKind: ck, callPhase: 'listening', callSince: st.startedAt || Date.now()"), '起麦即进入通话态（callKind + 相位 + 起始时间）')
  assert.ok(vad.includes("if (herCallOn()) herSet({ callPhase: 'listening' })"), '检测到用户开口即回到聆听相位')
  assert.ok(src.includes("if (herCallOn()) herSet({ callPhase: 'thinking' })"), 'ASR 提交后进入思考相位')
  assert.ok(src.includes("if (herCallOn()) { var ph = on ? 'speaking' : (HER_UI.callDegraded ? 'degraded' : 'listening')"), '播放状态驱动 说 / 听 / 降级 相位，通话中不释放租约')
  const end = slice('function endCall() {', 'function startCall(kind) {')
  assert.ok(end.includes('stopVad()'), '挂断必须停麦')
  assert.ok(end.includes('SPEECH.stop()'), '挂断必须停播并清队列')
  assert.ok(end.includes('resetUiCall()'), '挂断必须清通话态')
  assert.ok(src.includes("herSet({ call: false, callKind: '', callPhase: 'idle', callSince: 0, callSid: null, callId: '', controlSid: '', callWorkspace: null, handsfree: false })"), '全局通话态复位字段齐全')
  assert.ok(src.includes('function herCallLabel()'), '通话条必须有相位文案')
  assert.ok(src.includes('function herCallClock(since)'), '通话条必须有时长')
  assert.ok(src.includes('function herLocked() { return herCallOn() || HER_CTL.rec === true }'), '通话/录音中弹窗锁住不自动关闭')
  assert.ok(src.includes('data-lysmor-her-call'), '视频通话窗必须存在')
})

test('全局通话弹窗：任意会话常驻、绑定 Lysmor-Sessions 控制会话、高级流光边框与从会话弹窗升级的 FLIP 动效', () => {
  const hud = slice('function HerCallHUD() {', 'function sidOfNow() {')
  assert.ok(hud.includes("className: 'lh-global-pop'"), '全局通话弹窗使用独立全局样式')
  assert.ok(hud.includes("'data-lysmor-global-popup': 'open'"), '全局弹窗可定位')
  assert.ok(hud.includes("'data-lysmor-control-sid': HER_UI.controlSid || ''"), '全局弹窗绑定控制会话')
  assert.ok(hud.includes("HER_UI.callWorkspace && HER_UI.callWorkspace.title") && hud.includes('Lysmor-Sessions'), '全局弹窗展示绑定工作区')
  assert.ok(hud.includes('useFetch(API.studio'), '全局弹窗复用她的状态数据')
  assert.ok(hud.includes('el.animate(') && hud.includes('HER_UI.callOrigin'), '从会话弹窗升级时按旧矩形做 FLIP 展开动效')
  assert.ok(hud.includes("scopeLabel: '通话控制会话'") && hud.includes("surface: 'call'"), '全局弹窗理智开关只作用控制会话')
  assert.ok(hud.includes("herCallIs('voice')") && hud.includes("herCallIs('video')") && hud.includes('HER_CTL.hangup'), '全局弹窗内可切换通话模式/挂断')
  const cssStart = src.indexOf("'.lh-global-pop{")
  const cssEnd = src.indexOf("'.lh-call-stage{", cssStart)
  assert.ok(cssStart >= 0 && cssEnd > cssStart)
  const css = src.slice(cssStart, cssEnd)
  assert.ok(css.includes('.lh-global-pop::before') && css.includes('lh-rim-spin') && css.includes('conic-gradient'), '全局弹窗边框使用 conic 金属流光 + 内高光高级样式')
  assert.ok(src.includes('@property --lh-rim-angle') && css.includes('backdrop-filter'), '注册可动画的角度属性并带玻璃内层高光')
  assert.ok(css.includes('data-lysmor-global-dragging') && css.includes('backdrop-filter'), '拖拽态与玻璃内层高光样式存在')
  assert.ok(hud.includes('onPointerDown: onDragDown') && hud.includes('onPointerMove: onDragMove') && hud.includes('saveGlobalPopPos'), '全局弹窗支持指针拖拽并持久化位置')
  assert.ok(src.includes("localStorage.getItem('lysmor-global-pop-pos')"), '全局弹窗位置在切换会话/重挂后可恢复')
  assert.ok(src.includes('window.PIXI.Application') && src.includes('LIVE2D_STAGE') && src.includes('live2dStagePick') && src.includes('live2dStageRegister'), 'Live2D 舞台为跨会话单例，按 active/priority 选唯一 host，不随会话切换销毁')
  assert.ok(src.includes("className: 'lh-stage-host'") && src.includes('live2dStageRegister(host, { active: active, priority: priority, tag: tag })'), 'Live2DView 使用 React 托管的稳定 host，避免重渲染误删 canvas')
  assert.ok(src.includes("active: !herCallIs('video'), priority: 10, tag: 'global', quiet: true"), '全局弹窗舞台优先级 10，视频窗打开时让位')
  assert.ok(src.includes("priority: 20, tag: 'video'"), '视频窗舞台优先级 20')
  const popupStage = slice('function HerPopup() {', 'function HerVideoCall() {')
  assert.ok(popupStage.includes("active: !herCallOn()"), '通话中会话弹窗舞台非 active，挂断/切换时按优先级重新选 owner')
  assert.ok(css.includes('lh-global-enter'), '全局弹窗有入场动效')
  assert.ok(css.includes('prefers-reduced-motion'), '尊重减少动效偏好')
  const popup = slice('function HerPopup() {', 'function HerVideoCall() {')
  assert.ok(popup.includes('var open = bound && !HER_UI.hidden && HER_UI.open === true && !herCallOn()'), '通话中按会话弹窗让位给全局弹窗')
  const start = slice('function startCall(kind) {', 'function ensureMonitor() {')
  assert.ok(start.includes('[data-lysmor-her-popup="open"]') && start.includes('HER_UI.callOrigin = org'), '升级前记录会话弹窗的位置')
  assert.ok(src.includes('HER_UI.callOrigin = null'), '结束通话时清空升级起点')
})
