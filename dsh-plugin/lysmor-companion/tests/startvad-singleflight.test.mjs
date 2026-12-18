/** M-1 回归：startVad 单飞 + pending 取消（真实客户端切片 VM）。
 * 覆盖：重复点击（/voice/status pending、getUserMedia pending）、stopVad 取消 pending（晚到 stream 释放）、
 * herVoiceMode 返回 false 不启动、mode pending 不提前拉 status、getUserMedia reject 清理后可重试、
 * 正常 stopVad 释放 engine/stream/AudioContext、晚到 engine 在已 stopVad 时被关闭。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')
const helperStart = clientSrc.indexOf('function isValidSameOriginProbePath(u) {')
const helperEnd = clientSrc.indexOf('function createWorkletVadEngine(opts) {', helperStart)
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'client.js 必须保留 probe helper 与 resolveBargeGateStatus 区段')
const helperSrc = clientSrc.slice(helperStart, helperEnd)
const vadStart = clientSrc.indexOf('function stopVad() {')
const vadEnd = clientSrc.indexOf('function endCall() {', vadStart)
assert.ok(vadStart >= 0 && vadEnd > vadStart, 'client.js 必须保留 stopVad..startVad 区段')
const vadSrc = clientSrc.slice(vadStart, vadEnd)

const tick = () => new Promise((r) => setImmediate(r))
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }

function makeHarness() {
  const state = { fetchCalls: [], modeCalls: [], messages: [], getUserMediaCalls: 0, engineCalls: 0, engineClosed: 0, acCreated: 0, acClosed: 0, tracksStopped: 0, streams: [], engines: [], herSets: [] }
  const makeStream = () => { const s = { getTracks: () => [{ stop: () => { state.tracksStopped += 1 } }] }; state.streams.push(s); return s }
  let getMediaImpl = () => Promise.resolve(makeStream())
  let fetchImpl = () => Promise.resolve({ ok: true, addressee: { bargeGate: { enabled: false }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150, provider: 'none', probeUrl: '' } } })
  let modeImpl = () => Promise.resolve(true)
  let engineImpl = () => Promise.resolve({ close() { state.engineClosed += 1 } })
  class FakeAC { constructor() { state.acCreated += 1; this.sampleRate = 48000; this.destination = {}; this.audioWorklet = { addModule: async () => {} } } close() { state.acClosed += 1 } }
  const sandbox = {
    console, Buffer, Promise, Date, Math, Number, String, Array, Object, JSON, RegExp, isFinite, NaN, Infinity, TypeError, RangeError, setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { mediaDevices: { getUserMedia: (...a) => { state.getUserMediaCalls += 1; return getMediaImpl(...a) } } },
    API: { voiceStatus: '/__lysmor-companion/voice/status', config: '/__lysmor-companion/config' },
    fetchJson: (u) => { state.fetchCalls.push(u); return fetchImpl(u) },
    isNum: (v) => typeof v === 'number' && Number.isFinite(v),
    markMsg: (m) => { state.messages.push(String(m)) },
    stopDelivery: () => {}, herGateBlocked: () => false, herGateTitle: () => '',
    finishTracks: (stream) => { if (!stream) return; try { stream.getTracks().forEach((t) => t.stop()) } catch (e) {} },
    herVoiceMode: (m) => { state.modeCalls.push(m); return modeImpl(m) },
    herEmit: () => {},
    HER_WORK: { open() {}, close() {}, currentTurn() { return 1 } },
    SPEECH: { stop() {}, isAudible() { return false }, duck() {}, suspend() {}, resume() {}, playedMs() { return 0 } },
    herCallOn: () => false, herSet: (patch) => { state.herSets.push(patch) }, herSetHandsfreeLocal: () => {}, markRec: () => {}, deliverText: () => {}, reportInterrupt: () => {},
    handsRef: { current: false }, mediaRef: { current: null }, vadRef: { current: null }, recRef: { current: false }, HER_CTL: { rec: false }, setRec: () => {},
    createBargeLocal: () => ({ begin() {}, reset() {}, frame() { return null }, warmingUp() { return false } }),
    chooseCaptureMode: () => 'worklet',
    createWorkletVadEngine: (opts) => { state.engineCalls += 1; state.engines.push(opts); return engineImpl(opts) },
    VAD: { threshold: 0.045, duringSpeech: 0.09, minSpeechMs: 350, silenceMs: 700, maxSegmentMs: 15000, intervalMs: 80 },
    sid: 's-startvad-race',
    window: { AudioContext: FakeAC, __lysmorSpeaker: null },
    AudioWorkletNode: class {},
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(helperSrc + '\n' + vadSrc + '\n;globalThis.__startVad = startVad; globalThis.__stopVad = stopVad;', sandbox, { timeout: 1500 })
  return { state, sandbox, startVad: sandbox.__startVad, stopVad: sandbox.__stopVad, makeStream,
    setStatus: (fn) => { fetchImpl = fn }, setMedia: (fn) => { getMediaImpl = fn }, setMode: (fn) => { modeImpl = fn }, setEngine: (fn) => { engineImpl = fn } }
}

test('M-1 重复点击在 /voice/status pending 期间只发一次 status、只开一路麦克风', async () => {
  const h = makeHarness()
  const ds = deferred()
  h.setStatus(() => ds.promise)
  h.startVad('voice')
  await tick()
  h.startVad('voice')
  h.startVad('voice')
  await tick()
  assert.equal(h.state.fetchCalls.length, 1, '重复点击不得重复请求 /voice/status')
  assert.equal(h.state.getUserMediaCalls, 0, 'status pending 期间不得请求麦克风')
  assert.equal(h.sandbox.handsRef.current, true, '入口应同步占位')
  ds.resolve({ ok: true, addressee: { bargeGate: { enabled: false } } })
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.getUserMediaCalls, 1, '只应调用一次 getUserMedia')
  assert.equal(h.state.engineCalls, 1, '只应创建一个引擎')
  assert.equal(h.state.acCreated, 1, '只应创建一个 AudioContext')
  assert.equal(h.state.streams.length, 1)
  assert.ok(h.sandbox.vadRef.current && h.sandbox.vadRef.current.stream === h.state.streams[0])
  h.startVad('voice')
  await tick()
  assert.equal(h.state.getUserMediaCalls, 1, '已启动后再次点击不得重复开麦')
  assert.equal(h.state.engineCalls, 1)
})

test('M-1 重复点击在 getUserMedia pending 期间只开一路麦克风', async () => {
  const h = makeHarness()
  const dm = deferred()
  h.setMedia(() => dm.promise)
  h.startVad('voice')
  for (let i = 0; i < 5; i += 1) await tick()
  assert.equal(h.state.getUserMediaCalls, 1)
  assert.equal(h.state.acCreated, 0)
  h.startVad('voice')
  await tick()
  assert.equal(h.state.getUserMediaCalls, 1, 'getUserMedia pending 期间重复点击不得再开一路')
  assert.equal(h.state.engineCalls, 0)
  dm.resolve(h.makeStream())
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.acCreated, 1)
  assert.equal(h.state.engineCalls, 1)
  assert.equal(h.state.streams.length, 1)
})

test('M-1 pending 期间 stopVad：取消 /voice/status pending，不请求麦克风', async () => {
  const h = makeHarness()
  const ds = deferred()
  h.setStatus(() => ds.promise)
  h.startVad('voice')
  await tick()
  h.stopVad()
  assert.equal(h.sandbox.handsRef.current, false)
  assert.equal(h.sandbox.vadRef.current, null)
  ds.resolve({ ok: true })
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.getUserMediaCalls, 0, '已取消的 pending 不得再开麦')
  assert.equal(h.state.acCreated, 0)
  assert.equal(h.state.engineCalls, 0)
})

test('M-1 pending 期间 stopVad：晚到的 getUserMedia stream 被 stop，不建 AudioContext/引擎', async () => {
  const h = makeHarness()
  const dm = deferred()
  h.setMedia(() => dm.promise)
  h.startVad('voice')
  for (let i = 0; i < 5; i += 1) await tick()
  assert.equal(h.state.getUserMediaCalls, 1)
  h.stopVad()
  assert.equal(h.sandbox.handsRef.current, false)
  assert.equal(h.sandbox.vadRef.current, null)
  dm.resolve(h.makeStream())
  for (let i = 0; i < 6; i += 1) await tick()
  assert.equal(h.state.tracksStopped, 1, '晚到 stream 的 track 必须被 stop')
  assert.equal(h.state.acCreated, 0, '已取消不得创建 AudioContext')
  assert.equal(h.state.engineCalls, 0, '已取消不得创建引擎')
  assert.equal(h.state.streams.length, 1)
})

test('M-1 herVoiceMode 返回 false（409/无 sid）时不拉 status、不启动麦克风', async () => {
  const h = makeHarness()
  h.setMode(() => Promise.resolve(false))
  h.startVad('voice')
  for (let i = 0; i < 6; i += 1) await tick()
  assert.deepEqual(h.state.modeCalls, ['voice'])
  assert.equal(h.state.fetchCalls.length, 0, 'mode 被拒绝不得请求 status')
  assert.equal(h.state.getUserMediaCalls, 0, 'mode 被拒绝不得请求麦克风')
  assert.equal(h.state.engineCalls, 0)
  assert.equal(h.state.acCreated, 0)
  assert.equal(h.sandbox.handsRef.current, false, '失败后应释放入口占位')
  assert.equal(h.sandbox.vadRef.current, null)
})

test('M-1 herVoiceMode pending 时不提前请求 status/getUserMedia，resolve(true) 后才继续', async () => {
  const h = makeHarness()
  const dm = deferred()
  h.setMode(() => dm.promise)
  h.startVad('voice')
  await tick()
  assert.deepEqual(h.state.modeCalls, ['voice'])
  assert.equal(h.state.fetchCalls.length, 0)
  assert.equal(h.state.getUserMediaCalls, 0)
  dm.resolve(true)
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.fetchCalls.length, 1)
  assert.equal(h.state.getUserMediaCalls, 1)
  assert.equal(h.state.engineCalls, 1)
})

test('M-1 getUserMedia reject：清理占位并提示，之后可重新启动', async () => {
  const h = makeHarness()
  h.setMedia(() => Promise.reject(new Error('denied')))
  h.startVad('voice')
  for (let i = 0; i < 8; i += 1) await tick()
  assert.ok(h.state.messages.some((m) => m.includes('麦克风不可用')), '失败应提示麦克风不可用')
  assert.equal(h.sandbox.handsRef.current, false, '失败后 handsRef 应复位')
  assert.equal(h.sandbox.vadRef.current, null, '失败后 vadRef 应清空')
  assert.equal(h.state.acCreated, 0)
  assert.equal(h.state.engineCalls, 0)
  h.setMedia(() => Promise.resolve(h.makeStream()))
  h.startVad('voice')
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.getUserMediaCalls, 2)
  assert.equal(h.state.engineCalls, 1, '重试应能正常创建引擎')
  assert.ok(h.sandbox.vadRef.current, '重试后应有活动 vad')
})

test('M-1 正常启动后 stopVad 释放 engine/stream/AudioContext；晚到 engine 也会被关闭', async () => {
  const h = makeHarness()
  const de = deferred()
  h.setEngine(() => de.promise)
  h.startVad('voice')
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.acCreated, 1)
  assert.equal(h.state.engineCalls, 1)
  h.stopVad()
  assert.equal(h.state.tracksStopped, 1, 'stopVad 应 stop stream tracks')
  assert.equal(h.state.acClosed, 1, 'stopVad 应 close AudioContext')
  assert.equal(h.sandbox.handsRef.current, false)
  assert.equal(h.sandbox.vadRef.current, null)
  let lateClosed = 0
  de.resolve({ close() { lateClosed += 1 } })
  for (let i = 0; i < 4; i += 1) await tick()
  assert.equal(lateClosed, 1, 'stopVad 之后晚到的 engine 必须被 close')
})

test('VAD 断句配置：/voice/status.asr.silenceMs/maxSegmentMs 注入引擎，缺省 1800/30000', async () => {
  const h = makeHarness()
  h.startVad('voice')
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h.state.engineCalls, 1)
  assert.equal(h.state.engines[0].silenceMs, 1800, '默认静音等待 1800ms（避免自然停顿被提前提交）')
  assert.equal(h.state.engines[0].maxSegmentMs, 30000, '默认单段上限 30000ms')
  h.stopVad()
  const h2 = makeHarness()
  h2.setStatus(() => Promise.resolve({ ok: true, asr: { silenceMs: 2500, maxSegmentMs: 45000 }, addressee: { bargeGate: { enabled: false } } }))
  h2.startVad('voice')
  for (let i = 0; i < 8; i += 1) await tick()
  assert.equal(h2.state.engineCalls, 1)
  assert.equal(h2.state.engines[0].silenceMs, 2500, 'status 的 asr.silenceMs 必须透传到引擎')
  assert.equal(h2.state.engines[0].maxSegmentMs, 45000, 'status 的 asr.maxSegmentMs 必须透传到引擎')
  h2.stopVad()
})