/** P1/P2 客户端契约的源码级回归（不启动浏览器）：
 *  - 按句播放：watcher 走 SPEECH.enqueue（追加、不打断上一句），不再用 speak() 逐句 stop；队列游标用 seq + init=1。
 *  - 免提 VAD、三态、提交重试、弹窗免提入口：关键代码存在且语义点齐全。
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
  assert.ok(src.includes('var VAD = { threshold: 0.045, duringSpeech: 0.09, silenceMs: 1800'), '通话门限与默认 1.8s 静音断句必须写死在可审计的位置')
  assert.ok(src.includes('asrCfg.silenceMs'), 'startVad 必须读取 /voice/status 下发的静音等待配置')
  assert.ok(src.includes('asrCfg.maxSegmentMs'), 'startVad 必须读取 /voice/status 下发的单段上限配置')
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('echoCancellation: true'), '免提必须请求回声消除（外放场景）')
  assert.ok(vad.includes('v.barge.frame('), '打断必须走 L1 状态机（duck→suspend→commit/resume）')
  assert.ok(vad.includes('SPEECH.duck()'), '首个有声帧必须 duck（冻结播放位置、不清队列）')
  assert.ok(vad.includes("ev.type === 'commit'") && vad.includes('SPEECH.stop()'), '2s 后仍有人说才提交打断：停播并清队列')
  assert.ok(vad.includes('reportInterrupt(sid, ms)'), '真打断必须上报 played_ms')
  assert.ok(vad.includes('VAD.silenceMs'), '静音断句用统一常量')
  assert.ok(vad.includes('VAD.maxSegmentMs'), '单段必须封顶，不能一直录')
  assert.ok(src.includes('function stopVad()'), '必须有统一的停止/清理入口（卸载、切模式都走它）')
})

test('P2：提交重试不丢话、不覆盖用户草稿', () => {
  const delivery = slice('function stepDelivery() {', 'function deliverText(text) {')
  assert.ok(delivery.includes("phase !== 'plain'"), '输入框忙（sending/claimed/adjudicating）时必须等，不得硬提交')
  assert.ok(delivery.includes("d.state = 'submitted'"), '提交后要进入确认态，确认草稿被清空才算完成')
  assert.ok(delivery.includes('d.tries > 6'), '重试必须有上限，失败如实告知')
  assert.ok(delivery.includes("if (draft !== '') { pendingRef.current = ''"), '草稿里有用户自己打的字时不得覆盖')
  assert.ok(src.includes('useInput'), '必须用宿主暴露的 useInput 读 phase/draft，不靠猜')
})

test('通话：三态与弹窗通话入口', () => {
  assert.ok(src.includes("'data-state': stateName"), '「她」按钮要暴露空闲/聆听/说话三态')
  assert.ok(src.includes("var stateName = !bound ? 'off' : (rec ? 'listening' : (speaking ? 'speaking' : 'idle'))"))
  assert.ok(src.includes("'data-lysmor-call': 'voice'"), '弹窗要有语音通话入口（可被测试定位）')
  assert.ok(src.includes("'data-lysmor-call': 'video'"), '弹窗要有视频通话入口')
  assert.ok(src.includes("'data-lysmor-callbar'"), '通话中必须显示通话条（相位 / 时长 / 挂断）')
  assert.ok(src.includes('var toast = msgOfTalk'), '免提时也要能看到识别文本/错误 toast')
})

test('互斥：语音 / 视频同一时刻只允许一个会话运行；打断走队列 cut', () => {
  assert.ok(src.includes("voiceMode: '/__lysmor-companion/voice/session-mode'"), '必须有会话模式接口（宿主据此门禁朗读）')
  assert.ok(src.includes('function herVoiceMode(mode)'), '必须有唯一的会话模式切换入口')
  const openCall = slice('function openCall() {', 'var subParts = []')
  assert.ok(openCall.includes("if (HER_CTL.call) HER_CTL.call('video')"), '视频入口必须走统一通话状态机')
  const call = slice('function startCall(kind) {', 'HER_CTL.call = startCall')
  assert.ok(call.includes("var k = kind === 'video' ? 'video' : 'voice'"), '通话类型只有 voice / video')
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('herVoiceMode(ck)'), '通话必须按类型切宿主模式（voice / video）')
  assert.ok(src.includes('try { SPEECH.unlock() } catch (e) {}'), '通话入口必须同步解锁播放 AudioContext')
  assert.ok(src.includes('var sid = HER_UI.sid || dshCurrentId()'), '朗读观察者必须与通话/绑定共用当前会话 id')
  const watcher = slice('function HerSpeakWatcher() {', 'function applyVoice(ctx) {')
  assert.ok(watcher.includes('if (it.cut) { SPEECH.stop(); chainRef.current = Promise.resolve(); return }'), '队列 cut 必须立刻停播并清未播')
  const vcall = slice('function HerVideoCall() {', 'function sidOfNow() {')
  assert.ok(vcall.includes('getUserMedia({ video: { width: 320, height: 240 }, audio: false })'), '视频通话使用本地摄像头画中画')
  assert.ok(vcall.includes('streamRef.current = st'), '视频通话必须持有本地摄像头流')
  assert.ok(vcall.includes('st.getTracks().forEach'), '视频窗卸载必须停摄像头')
  for (const legacy of ['toggleRec', 'VideoPanel', 'CompanionView', '说一句', '按住说话', '停止说话', '停止录音', 'videoAudio', 'wsVideo', 'videoJson', 'videoLook', 'ws/video', 'video/audio', 'video/json', 'video/look']) {
    assert.equal(src.includes(legacy), false, '旧说一句/按住说话或 8003 旧视频舞台残留必须清除：' + legacy)
  }
  assert.equal((src.match(/data-lysmor-call':/g) || []).length, 2, '只保留语音/视频通话两个入口')
  assert.ok(src.includes('function herSetHandsfreeLocal(v)'), '免提状态函数必须存在（此前只有调用没有定义，免提会 ReferenceError）')
})

test('会话互斥：别的会话持有时语音/视频按钮禁用，宿主 409 兜底，持有期间续租', () => {
  // 本地门禁：宿主 gate.canStart=false 时语音 / 视频入口全部禁用，并显示原因。
  assert.ok(src.includes('function herGateBlocked()'), '必须有统一的会话互斥门禁判断')
  assert.ok(src.includes('function herGateTitle()'), '必须能说明是哪个会话占用了通话')
  const popup = slice('function HerPopup() {', 'function HerVideoCall() {')
  assert.ok(popup.includes('disabled: gateBlocked && !herCallOn()'), '通话按钮被别的会话占用时必须 disabled（自己已持有时可挂断）')
  assert.ok(popup.includes('data-lysmor-gate'), '被占用时弹窗要展示原因（data-lysmor-gate）')
  assert.ok(popup.includes('postJson(API.voiceMode, { session: sid, mode: m, hb: 1 })'), '持有通话期间必须按 hb 续租')
  const openCall = slice('function openCall() {', 'var subParts = []')
  assert.ok(openCall.includes('if (herGateBlocked()'), '开视频前必须查会话互斥门禁')
  const call = slice('function startCall(kind) {', 'HER_CTL.call = startCall')
  assert.ok(call.includes('if (herGateBlocked())'), '开始通话前必须查会话互斥门禁')
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('if (herGateBlocked())'), '起麦前必须查会话互斥门禁')
  // 宿主 409 兜底：被拒时本地退回 off 并提示，不进入通话。
  const mode = slice('function herVoiceMode(mode) {', 'function herSetHandsfreeLocal(v)')
  assert.ok(mode.includes('d && d.ok'), '必须检查宿主返回 409/ok=false')
  assert.ok(mode.includes("HER_CTL.mode = 'off'"), '被拒时必须把本地模式退回 off')
  // 切会话/卸载：本会话持有的语音通话一并释放，别的会话才能开。
  assert.ok(src.includes("if ((HER_CTL.mode === 'voice' || HER_CTL.mode === 'video') && HER_CTL.sid === sid)"), '切会话必须释放本会话持有的通话租约')
})

test('通话：连续性与相位（听 → 想 → 说 → 再听），不因播放结束掉出通话', () => {
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes("herSet({ callKind: ck, callPhase: 'listening', callSince: Date.now()"), '起麦即进入通话态（callKind + 相位 + 起始时间）')
  assert.ok(vad.includes("if (herCallOn()) herSet({ callPhase: 'listening' })"), '检测到用户开口即回到聆听相位')
  assert.ok(src.includes("if (herCallOn()) herSet({ callPhase: 'thinking' })"), 'ASR 提交后进入思考相位')
  assert.ok(src.includes("if (herCallOn()) { var ph = on ? 'speaking' : 'listening'"), '播放状态驱动 说 / 听 相位，通话中不释放租约')
  const end = slice('function endCall() {', 'function startCall(kind) {')
  assert.ok(end.includes('stopVad()'), '挂断必须停麦')
  assert.ok(end.includes('SPEECH.stop()'), '挂断必须停播并清队列')
  assert.ok(end.includes("herSet({ call: false, callSid: null, callKind: '', callPhase: 'idle', callSince: 0 })"), '挂断必须清通话态')
  assert.ok(src.includes('function herCallLabel()'), '通话条必须有相位文案')
  assert.ok(src.includes('function herCallClock(since)'), '通话条必须有时长')
  assert.ok(src.includes('function herLocked() { return herCallHere() || herCallOn()'), '通话中弹窗锁住不自动关闭')
  assert.ok(src.includes('data-lysmor-her-call'), '视频通话窗必须存在')
})
