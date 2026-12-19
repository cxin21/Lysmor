/** M7 Stage 1：播放态 barge 说话人门（client.js createWorkletVadEngine + config.js addressee.bargeGate）。
 * 用 node:vm 切出 client.js 的内联纯逻辑与 worklet 引擎，并直接用 client.js 的真实 createBargeLocal 状态机驱动 onMessage 时序。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { loadClientBarge } from './helpers/client-inline.mjs'
const { createBargeMachine } = loadClientBarge()
import { DEFAULTS, normalizeConfig } from '../src/config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8').replace(/\r\n/g, '\n')
const configSrc = fs.readFileSync(path.join(here, '..', 'src', 'config.js'), 'utf8').replace(/\r\n/g, '\n')

function sliceBetween(src, start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, 'client.js 缺少标记区段：' + start)
  return src.slice(i + start.length, j)
}

const pure = sliceBetween(clientSrc, '// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
const engine = sliceBetween(clientSrc, '// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
const gateStatusFnStart = clientSrc.indexOf('function isValidSameOriginProbePath(u) {')
const gateStatusFnEnd = clientSrc.indexOf('function createWorkletVadEngine(opts) {', gateStatusFnStart)
assert.ok(gateStatusFnStart >= 0 && gateStatusFnEnd > gateStatusFnStart, 'client.js 必须保留 resolveBargeGateStatus 纯 helper')
const gateStatusHelperSrc = clientSrc.slice(gateStatusFnStart, gateStatusFnEnd)

function loadResolveBargeGateStatus() {
  const sandbox = { Number, Math, isFinite, NaN, Infinity }
  sandbox.globalThis = sandbox
  vm.runInNewContext(gateStatusHelperSrc + '\n;globalThis.__resolveBargeGateStatus = resolveBargeGateStatus;', sandbox)
  const fn = sandbox.__resolveBargeGateStatus
  return (st) => Object.assign({}, fn(st))
}

function makeHarness() {
  const created = { nodes: [] }
  class FakeBlob {
    constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type }
  }
  class FakeNode {
    constructor(ctx, name) {
      this.ctx = ctx
      this.name = name
      this.port = { postMessage() {}, onmessage: null }
      created.nodes.push(this)
    }
    connect() {}
    disconnect() {}
  }
  const FakeURL = {
    createObjectURL() { return 'blob:fake-barge-gate' },
    revokeObjectURL() {},
  }
  const timers = new Map()
  let nextId = 1
  function fakeSetTimeout(fn, ms) {
    const id = nextId++
    timers.set(id, { fn, ms })
    return id
  }
  function fakeClearTimeout(id) {
    timers.delete(id)
  }
  function fireTimers() {
    const pending = Array.from(timers.values())
    timers.clear()
    for (const t of pending) t.fn()
  }
  const windowObj = {}
  const sandbox = {
    console,
    Buffer,
    Float32Array,
    Int16Array,
    Uint8Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Promise,
    Date,
    isFinite,
    NaN,
    Infinity,
    TypeError,
    RangeError,
    Blob: FakeBlob,
    URL: FakeURL,
    AudioWorkletNode: FakeNode,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    window: windowObj,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + engine + '\n;globalThis.__createWorkletVadEngine = createWorkletVadEngine;', sandbox)
  return {
    createWorkletVadEngine: sandbox.__createWorkletVadEngine,
    created,
    window: windowObj,
    sandbox,
    activeTimers: () => timers.size,
    fireTimers,
  }
}

function makeEngine(h, extra) {
  const events = []
  const barge = createBargeMachine()
  barge.begin(0)
  let playback = true
  let clock = 3000
  const opts = Object.assign({
    actx: {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: async () => {} },
      createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    },
    stream: {},
    session: 's-barge-gate',
    previewEnabled: false,
    previewMinMs: 400,
    reopenMs: 800,
    speakerProbeTimeoutMs: 150,
    addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150 } },
    threshold: 0.045,
    duringSpeech: 0.09,
    minSpeechMs: 350,
    silenceMs: 700,
    maxSegmentMs: 15000,
    barge,
    isPlayback: () => playback,
    now: () => clock,
    markMsg: () => {},
    deliverText: () => {},
    currentTurn: () => 1,
    onPhase: () => {},
    postAsr: () => Promise.resolve({ ok: false }),
    onBargeDuck: () => events.push({ type: 'duck', at: clock }),
    onBargeSuspend: () => events.push({ type: 'suspend', at: clock }),
    onBargeResume: () => events.push({ type: 'resume', at: clock }),
    onBargeCommit: () => { events.push({ type: 'commit', at: clock }); barge.reset() },
  }, extra || {})
  return { opts, events, barge, setPlayback: (v) => { playback = v }, setClock: (v) => { clock = v } }
}

function makeStartVadHarness(statusProvider) {
  const i = clientSrc.indexOf('function startVad(callKind) {')
  const j = clientSrc.indexOf('function endCall() {', i)
  assert.ok(i >= 0 && j > i, 'client.js 必须保留 startVad..endCall 区段')
  const fn = clientSrc.slice(i, j)
  const state = { getUserMediaCalls: 0, engineCalls: 0, fetchCalls: [], captured: [], messages: [] }
  const sandbox = {
    console, Buffer, Promise, Date, Math, Number, String, Array, Object, JSON, RegExp, isFinite, NaN, Infinity, TypeError, RangeError,
    setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { mediaDevices: { getUserMedia: () => { state.getUserMediaCalls += 1; return Promise.resolve({ getTracks: () => [] }) } } },
    API: { voiceStatus: '/__lysmor-companion/voice/status', config: '/__lysmor-companion/config' },
    fetchJson: (u) => { state.fetchCalls.push(u); return statusProvider() },
    isNum: (v) => typeof v === 'number' && Number.isFinite(v),
    markMsg: (m) => { state.messages.push(String(m)) }, stopDelivery: () => {}, herGateBlocked: () => false, herGateTitle: () => '', finishTracks: () => {}, herVoiceMode: () => Promise.resolve(true), herEmit: () => {},
    HER_WORK: { open() {}, close() {}, currentTurn() { return 1 } },
    SPEECH: { stop() {}, isAudible() { return true }, duck() {}, suspend() {}, resume() {}, playedMs() { return 0 } },
    herCallOn: () => false, herSet: () => {}, herSetHandsfreeLocal: () => {}, markRec: () => {}, deliverText: () => {},
    handsRef: { current: false }, mediaRef: { current: null }, vadRef: { current: null }, recRef: { current: false },
    createBargeLocal: () => createBargeMachine(),
    chooseCaptureMode: () => 'worklet',
    createWorkletVadEngine: (opts) => { state.engineCalls += 1; state.captured.push(opts); return Promise.resolve({ close() {} }) },
    VAD: { threshold: 0.045, duringSpeech: 0.09, minSpeechMs: 350, silenceMs: 700, maxSegmentMs: 15000, intervalMs: 80 },
    reportInterrupt: () => {}, sid: 's-startvad',
    st: { vad: null, hands: false, rec: false, local: false, chunks: [], callId: 'call-vm', controlSid: 's-startvad' },
    currentCallSid: () => 's-startvad',
    endCall: () => {},
    window: { AudioContext: class { constructor() { this.sampleRate = 48000; this.destination = {}; this.audioWorklet = { addModule: async () => {} } } }, __lysmorSpeaker: null },
    AudioWorkletNode: class {},
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(gateStatusHelperSrc + '\n' + fn + '\n;globalThis.__startVad = startVad;', sandbox, { timeout: 1000 })
  return { state, sandbox, startVad: sandbox.__startVad }
}

const tick = () => new Promise((r) => setImmediate(r))
const deferred = () => {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const count = (events, type) => events.filter((e) => e.type === type).length
const FRAME_MS = 80
const SAMPLES_PER_FRAME = 3840 // 80ms @ 48k

function feed(node, eng, t, voiced, opts) {
  eng.setClock(t)
  const len = (opts && opts.samplesLen) || SAMPLES_PER_FRAME
  const samples = new Float32Array(len)
  if (voiced) samples.fill(0.2)
  node.port.onmessage({ data: { rms: voiced ? 0.2 : 0.01, frames: len, samples } })
}

async function feedUntil(node, eng, startT, stopFn, maxFrames) {
  let t = startT
  const limit = maxFrames || 80
  for (let i = 0; i < limit; i += 1) {
    feed(node, eng, t, true)
    await tick()
    t += FRAME_MS
    if (stopFn && stopFn()) break
  }
  return t
}

test('h 源码断言：引擎含 barge 回调路径、window.__lysmorSpeaker.probe 与 bargeGate.enabled 检查', () => {
  for (const name of ['onBargeDuck', 'onBargeSuspend', 'onBargeResume', 'onBargeCommit']) {
    assert.ok(engine.includes(name), '引擎必须保留回调路径：' + name)
  }
  assert.ok(engine.includes('window.__lysmorSpeaker'), '必须从 window.__lysmorSpeaker 取 provider')
  assert.ok(engine.includes('window.__lysmorSpeaker.probe'), '必须检查 window.__lysmorSpeaker.probe 函数')
  assert.ok(engine.includes('.probe(samples16k)'), '必须调用 provider.probe(samples16k)')
  assert.ok(engine.includes('bargeGate.enabled'), '必须读取/检查 bargeGate.enabled')
  assert.ok(engine.includes('bargeGateEnabled'), '必须存在 enabled 门控判断')
  assert.ok(!engine.includes('fetchJson'), '引擎不得发起 /config 请求')
  assert.ok(!engine.includes('API.config'), '引擎不得引用 API.config')
  assert.ok(!engine.includes('gateConfigPending'), '引擎不得保留异步配置 pending 态')
  assert.ok(!engine.includes('samples16k = merged'), 'downsample 失败不得回退未降采样样本')
  assert.ok(engine.includes("gate = 'unknown'"), 'downsample 失败按 unknown 处理且不探测')
  assert.ok(configSrc.includes('bargeGate: { enabled: true }'), 'config.js DEFAULTS 必须含 bargeGate.enabled 默认 true')
  assert.ok(configSrc.includes("'addressee.bargeGate.enabled'"), 'BOOL_PATHS 必须包含 addressee.bargeGate.enabled')
  assert.deepEqual(DEFAULTS.addressee.bargeGate, { enabled: true })
})

test('a provider 判 other：只 duck 不 suspend/commit；静音复位后重新探测，owner 时正常打断', async () => {
  const h = makeHarness()
  let result = { ownerScore: 0.10, wakeWord: false }
  const probeCalls = []
  h.window.__lysmorSpeaker = { probe: (samples) => { probeCalls.push(samples); return Promise.resolve(result) } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 38; i += 1) {
    feed(node, eng, t, true); await tick(); t += FRAME_MS
    if (i === 3) {
      assert.equal(probeCalls.length, 1, '320ms 触发单次探测')
      assert.equal(probeCalls[0].length, 5120, 'probe 收到 16k 降采样样本（320ms -> 5120）')
      assert.equal(count(eng.events, 'resume'), 0, 'other 在 320ms 解析后不得提前 resume')
    }
    if (i < 7) assert.equal(count(eng.events, 'resume'), 0, 'base suspend 到达前（<3560ms）不得 resume')
    if (i === 7) {
      assert.equal(count(eng.events, 'resume'), 1, 'base suspend 帧才取消并 resume')
      assert.equal(eng.events.find((e) => e.type === 'resume').at, 3560, 'resume 时刻必须与 base suspend 帧一致（3560ms）')
    }
  }
  assert.equal(count(eng.events, 'duck'), 1, '首个有声帧 duck 1 次')
  assert.equal(count(eng.events, 'suspend'), 0, '旁人说不得 suspend')
  assert.equal(count(eng.events, 'commit'), 0, '旁人说不得 commit')
  assert.equal(probeCalls.length, 1, '本段只探测一次')
  assert.equal(probeCalls[0].length, 5120, 'probe 收到 16k 降采样样本（320ms -> 5120）')
  assert.equal(h.activeTimers(), 0, 'probe 快速解析后 gate 定时器已清')
  for (let i = 0; i < 3; i += 1) { feed(node, eng, t, false); await tick(); t += FRAME_MS }
  assert.equal(count(eng.events, 'resume'), 1, '取消时恢复音量（只 duck 过），静音后仍为 1 次')
  assert.equal(count(eng.events, 'duck'), 1, 'suppress 期间不重复 duck')
  // 静音帧清除 suppressOther/buffer/gate；下一段 provider 改判 owner → 正常 suspend + 2s commit
  result = { ownerScore: 0.90, wakeWord: false }
  const t2 = await feedUntil(node, eng, t, () => count(eng.events, 'commit') >= 1, 60)
  assert.equal(probeCalls.length, 2, '新段重新探测一次')
  assert.equal(count(eng.events, 'duck'), 2, '新段首个有声帧重新 duck')
  assert.equal(count(eng.events, 'suspend'), 1, 'owner 新段 suspend 1 次')
  assert.equal(count(eng.events, 'commit'), 1, 'owner 新段 commit 1 次')
  assert.equal(count(eng.events, 'resume'), 1, '新段无多余 resume')
  assert.ok(t2 > t)
  ctrl.close()
})

test('b provider 判 owner（0.90）：约 500ms suspend，再约 2s commit（与旧时序一致）', async () => {
  const h = makeHarness()
  let seen = null
  h.window.__lysmorSpeaker = { probe: (samples) => { seen = samples; return Promise.resolve({ ownerScore: 0.90, wakeWord: false }) } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
  assert.ok(seen, 'provider 必须被调用')
  assert.equal(seen.length, 5120)
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 1)
  assert.equal(count(eng.events, 'commit'), 1)
  assert.equal(count(eng.events, 'resume'), 0)
  const suspend = eng.events.find((e) => e.type === 'suspend')
  const commit = eng.events.find((e) => e.type === 'commit')
  const suspendDelay = suspend.at - 3000
  const commitDelay = commit.at - suspend.at
  assert.ok(suspendDelay >= 500 && suspendDelay <= 720, 'suspend 约 500ms（80ms 步进）：' + suspendDelay)
  assert.ok(commitDelay >= 2000 && commitDelay <= 2200, 'commit 在 suspend 后约 2s：' + commitDelay)
  assert.ok(eng.events.indexOf(suspend) < eng.events.indexOf(commit), 'suspend 必须先于 commit')
  ctrl.close()
})

test('c 无 provider 保持旧 barge；有 provider 但抛错/拒绝/非法/超时/仅 score → fail-closed 不打断', async () => {
  // 1) 无 provider：旧路径 suspend+commit
  {
    const h = makeHarness()
    const eng = makeEngine(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
    assert.equal(count(eng.events, 'suspend'), 1, '无 provider 仍 suspend')
    assert.equal(count(eng.events, 'commit'), 1, '无 provider 仍 commit')
    assert.equal(count(eng.events, 'duck'), 1)
    assert.equal(count(eng.events, 'resume'), 0)
    ctrl.close()
  }
  const providerCases = [
    { name: 'probe 同步抛错', probe: () => { throw new Error('sync boom') } },
    { name: 'probe reject', probe: () => Promise.reject(new Error('async boom')) },
    { name: '非法返回', probe: () => Promise.resolve({ ownerScore: 'bad', wakeWord: false }) },
    { name: '仅 score 字段（非契约）', probe: () => Promise.resolve({ score: 0.90, wakeWord: false }) },
  ]
  for (const pc of providerCases) {
    const h = makeHarness()
    let calls = 0
    h.window.__lysmorSpeaker = { probe: () => { calls += 1; return pc.probe() } }
    const eng = makeEngine(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedUntil(node, eng, 3000, () => count(eng.events, 'resume') >= 1, 80)
    assert.equal(calls, 1, pc.name + '：只探测一次')
    assert.equal(count(eng.events, 'duck'), 1, pc.name + '：先 duck')
    assert.equal(count(eng.events, 'suspend'), 0, pc.name + '：未知不得 suspend')
    assert.equal(count(eng.events, 'commit'), 0, pc.name + '：未知不得 commit')
    assert.equal(count(eng.events, 'resume'), 1, pc.name + '：恢复音量')
    ctrl.close()
  }
  // 永不 resolve → 超时 → unknown → fail-closed（不打断）
  {
    const h = makeHarness()
    let calls = 0
    h.window.__lysmorSpeaker = { probe: () => { calls += 1; return new Promise(() => {}) } }
    const eng = makeEngine(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 8; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
    assert.equal(calls, 1)
    assert.equal(count(eng.events, 'suspend'), 0, '探测 pending 期间 suspend 暂存')
    h.fireTimers() // 触发超时定时器（确定性）
    await tick()
    assert.equal(count(eng.events, 'suspend'), 0, '超时 unknown 不得 suspend')
    await feedUntil(node, eng, t, () => count(eng.events, 'resume') >= 1, 80)
    assert.equal(count(eng.events, 'duck'), 1)
    assert.equal(count(eng.events, 'commit'), 0, '超时 unknown 不得 commit')
    assert.equal(count(eng.events, 'resume'), 1)
    assert.equal(calls, 1, '每段只探测一次')
    ctrl.close()
  }
})

test('d provider 返回 ownerScore 0.10 但 wakeWord=true：视为 owner，仍 suspend/commit', async () => {
  const h = makeHarness()
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.10, wakeWord: true }) } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
  assert.equal(calls, 1)
  assert.equal(count(eng.events, 'suspend'), 1)
  assert.equal(count(eng.events, 'commit'), 1)
  assert.equal(count(eng.events, 'resume'), 0)
  ctrl.close()
})

test('e 显式注入 addressee.bargeGate.enabled=false：不调用 probe，仍 suspend/commit', async () => {
  const cfg = normalizeConfig({ addressee: { bargeGate: { enabled: false } } }).config
  assert.equal(cfg.addressee.bargeGate.enabled, false)
  const h = makeHarness()
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
  const eng = makeEngine(h, { addressee: { bargeGate: { enabled: false }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150 } } })
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
  assert.equal(calls, 0, 'enabled=false 时不得调用 probe')
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 1, '关闭门控仍按旧行为 suspend')
  assert.equal(count(eng.events, 'commit'), 1, '关闭门控仍按旧行为 commit')
  assert.equal(count(eng.events, 'resume'), 0)
  ctrl.close()
})

test('f 非播放态不探测；短于 300ms 的 voiced 不触发 probe 且 backchannel resume 正常', async () => {
  // 非播放态
  {
    const h = makeHarness()
    let calls = 0
    h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
    const eng = makeEngine(h)
    eng.setPlayback(false)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 20; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
    assert.equal(calls, 0, '非播放态 provider 不被调用')
    assert.equal(eng.events.length, 0, '非播放态不产生 barge 事件')
    ctrl.close()
  }
  // 短促 backchannel：3 帧 * 80ms = 240ms < 300ms
  {
    const h = makeHarness()
    let calls = 0
    h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
    const eng = makeEngine(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 3; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
    feed(node, eng, t, false); await tick(); t += FRAME_MS
    assert.equal(calls, 0, '不足 300ms 不触发 probe')
    assert.equal(count(eng.events, 'duck'), 1)
    assert.equal(count(eng.events, 'suspend'), 0)
    assert.equal(count(eng.events, 'commit'), 0)
    assert.equal(count(eng.events, 'resume'), 1, 'backchannel resume 正常')
    assert.equal(eng.barge.state(), 'idle')
    ctrl.close()
  }
})

test('g 静音帧清 suppressOther：旁人说 → 静音 → 阿澈说（owner）→ 正常 suspend/commit', async () => {
  const h = makeHarness()
  let result = { ownerScore: 0.10, wakeWord: false }
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve(result) } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 8; i += 1) {
    feed(node, eng, t, true); await tick();
    if (i < 7) assert.equal(count(eng.events, 'resume'), 0, 'base suspend 到达前不 resume')
    t += FRAME_MS
  }
  assert.equal(calls, 1)
  assert.equal(count(eng.events, 'resume'), 1)
  assert.equal(eng.events.find((e) => e.type === 'resume').at, 3560, 'base suspend 帧才 resume')
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  // 静音帧清除 suppressOther/buffer/gate
  for (let i = 0; i < 2; i += 1) { feed(node, eng, t, false); await tick(); t += FRAME_MS }
  result = { ownerScore: 0.90, wakeWord: false }
  await feedUntil(node, eng, t, () => count(eng.events, 'commit') >= 1, 80)
  assert.equal(calls, 2, '静音后新段重新探测')
  assert.equal(count(eng.events, 'duck'), 2)
  assert.equal(count(eng.events, 'suspend'), 1)
  assert.equal(count(eng.events, 'commit'), 1)
  assert.equal(count(eng.events, 'resume'), 1)
  ctrl.close()
})

test('close 清理 gate 定时器：pending 探测在 close 后不再触发回调且无活动定时器', async () => {
  const h = makeHarness()
  const d = deferred()
  h.window.__lysmorSpeaker = { probe: () => d.promise }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 4; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(h.activeTimers(), 1, 'pending 探测应有 1 个超时定时器')
  ctrl.close()
  assert.equal(h.activeTimers(), 0, 'close 必须清掉 gate 定时器')
  d.resolve({ ownerScore: 0.10, wakeWord: false })
  await tick(); await tick()
  h.fireTimers()
  await tick()
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'resume'), 0, 'close 后 pending 探测解析不得回调 resume')
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
})
test('i pending→other：base suspend 暂存后解析 other → resume 1 次、无 suspend/commit，静音后复位可再门控', async () => {
  const h = makeHarness()
  const d = deferred()
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return d.promise } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 8; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(calls, 1)
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 0, 'base suspend 到达时 gate pending → 暂存不回调')
  assert.equal(count(eng.events, 'resume'), 0)
  assert.equal(h.activeTimers(), 1, 'pending 期间有超时定时器')
  d.resolve({ ownerScore: 0.10, wakeWord: false })
  await tick(); await tick()
  assert.equal(count(eng.events, 'resume'), 1, '解析 other 后恢复音量一次')
  assert.equal(count(eng.events, 'suspend'), 0, '暂存 suspend 不得转发')
  assert.equal(count(eng.events, 'commit'), 0)
  assert.equal(eng.barge.state(), 'idle', 'cancelOther 必须 resetBarge')
  assert.equal(h.activeTimers(), 0, '解析后 gate 定时器已清')
  const afterResolve = eng.events.length
  for (let i = 0; i < 4; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(eng.events.length, afterResolve, 'suppressOther 期间不产生 barge 事件')
  assert.equal(calls, 1, 'suppressOther 期间不重复探测')
  feed(node, eng, t, false); await tick(); t += FRAME_MS
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.90, wakeWord: false }) } }
  await feedUntil(node, eng, t, () => count(eng.events, 'commit') >= 1, 80)
  assert.equal(calls, 2, '静音复位后新段重新探测')
  assert.equal(count(eng.events, 'duck'), 2, '新段重新 duck')
  assert.equal(count(eng.events, 'suspend'), 1, '新 owner 段 suspend 1 次')
  assert.equal(count(eng.events, 'commit'), 1, '新 owner 段 commit 1 次')
  assert.equal(count(eng.events, 'resume'), 1)
  ctrl.close()
})

test('j pending→静音：base resume 先到后晚解析 provider 不再回调、无定时器泄漏', async () => {
  const h = makeHarness()
  const d = deferred()
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return d.promise } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 4; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(calls, 1)
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'resume'), 0)
  assert.equal(h.activeTimers(), 1)
  feed(node, eng, t, false); await tick(); t += FRAME_MS
  assert.equal(count(eng.events, 'resume'), 1, '静音时 base resume 正常一次')
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  assert.equal(h.activeTimers(), 0, '静音复位清 gate 定时器')
  const before = eng.events.length
  d.resolve({ ownerScore: 0.10, wakeWord: false })
  await tick(); await tick()
  assert.equal(eng.events.length, before, '晚解析不得再产生任何 barge 事件')
  assert.equal(count(eng.events, 'resume'), 1)
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  assert.equal(h.activeTimers(), 0, '无残留定时器')
  ctrl.close()
})

test('k provider 晚注入：引擎创建时无 provider，后续注入后下一段 voiced 探测并门控', async () => {
  const h = makeHarness()
  const eng = makeEngine(h, { addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150 } } })
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  let t = 3000
  for (let i = 0; i < 2; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  feed(node, eng, t, false); await tick(); t += FRAME_MS
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'resume'), 1)
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
  for (let i = 0; i < 8; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(calls, 1, '晚注入 provider 后下一段应探测一次')
  assert.equal(count(eng.events, 'duck'), 2)
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  assert.equal(count(eng.events, 'resume'), 2, '第二段 other 在 base suspend 帧 resume 一次')
  assert.equal(h.activeTimers(), 0)
  ctrl.close()
})

test('l suppressOther 期间 ASR/VAD 仍正常：machine.feed 持续调用且静音后触发 final postAsr', async () => {
  const h = makeHarness()
  let calls = 0
  const probeLengths = []
  h.window.__lysmorSpeaker = { probe: (samples) => { calls += 1; probeLengths.push(samples && samples.length); return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
  const postAsrCalls = []
  const eng = makeEngine(h, { postAsr: (payload) => { postAsrCalls.push(payload); return Promise.resolve({ ok: false }) } })
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  const origFeed = ctrl.machine.feed
  let machineFeeds = 0
  ctrl.machine.feed = function (x) { machineFeeds += 1; return origFeed.call(this, x) }
  let t = 3000
  for (let i = 0; i < 12; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
  assert.equal(calls, 1, '本段 gate 探测一次')
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  assert.equal(count(eng.events, 'resume'), 1)
  assert.equal(machineFeeds, 12, 'voiced 每帧仍进入 machine.feed')
  const callsAfterVoiced = calls
  let silenceFrames = 0
  while (silenceFrames < 20 && !postAsrCalls.some((p) => p.isFinal === true)) {
    feed(node, eng, t, false); await tick(); t += FRAME_MS; silenceFrames += 1
  }
  const finalCall = postAsrCalls.find((p) => p.isFinal === true)
  assert.ok(finalCall, 'suppressOther 期间 VAD final 仍触发 final ASR')
  assert.ok(finalCall.audio && finalCall.audio.length > 0, 'final ASR 携带 PCM 音频')
  assert.ok(machineFeeds > 12, 'suppress 期间 machine.feed 持续调用')
  assert.equal(callsAfterVoiced, 1, 'suppress 的 voiced 帧期间不重复探测')
  assert.equal(probeLengths.filter((n) => n === 5120).length, 1, 'gate 探测（5120 样本）仅一次；final 证据探测另算')
  assert.equal(count(eng.events, 'suspend'), 0)
  assert.equal(count(eng.events, 'commit'), 0)
  ctrl.close()
})

test('m startVad 同步注入 /voice/status 配置；/voice/status 字段齐全且引擎无 /config 请求', () => {
  const i = clientSrc.indexOf('function startVad(callKind) {')
  const j = clientSrc.indexOf('function endCall() {', i)
  assert.ok(i >= 0 && j > i, 'client.js 必须保留 startVad..endCall 区段')
  const vad = clientSrc.slice(i, j)
  assert.ok(vad.includes('resolveBargeGateStatus(stResp)'), 'startVad 必须通过 resolveBargeGateStatus(stResp) 归一 /voice/status')
  assert.ok(vad.includes('var gateCfg = resolveBargeGateStatus(stResp)'), 'startVad 必须在注入前调用 fail-closed helper')
  assert.ok(!vad.includes('bgCfg.enabled !== false'), 'startVad 不得保留 enabled !== false 的失败开放回退')
  assert.equal(clientSrc.includes('bgCfg.enabled !== false'), false, 'client.js 不得保留 enabled !== false 的失败开放逻辑')
  assert.ok(gateStatusHelperSrc.includes('st.addressee'), 'helper 读取 /voice/status 的 addressee')
  assert.ok(vad.includes('rejectThreshold'), 'startVad 读取 speaker.rejectThreshold')
  assert.ok(gateStatusHelperSrc.includes('0.45'), 'status 缺失 rejectThreshold 时默认 0.45')
  assert.ok(vad.includes('addressee: acfg.addressee'), 'createWorkletVadEngine 必须同步注入 addressee')
  assert.ok(!engine.includes('fetchJson') && !engine.includes('API.config'), '引擎不得拉取 /config')
  const indexSrc = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8').replace(/\r\n/g, '\n')
  const vi = indexSrc.indexOf("path: '/__lysmor-companion/voice/status'")
  assert.ok(vi >= 0, 'index.js 必须保留 /voice/status 路由')
  const seg = indexSrc.slice(vi, indexSrc.indexOf("'lysmor-companion: voice status'", vi))
  assert.ok(seg.includes('bargeGate'), '/voice/status 必须下发 bargeGate')
  assert.ok(seg.includes('rejectThreshold'), '/voice/status 必须下发 speaker.rejectThreshold')
  assert.ok(seg.includes('probeTimeoutMs'), '/voice/status 必须下发 speaker.probeTimeoutMs')
})

test('n /voice/status 失败/错误/缺字段 fail-closed 动态归一（resolveBargeGateStatus）', () => {
  const resolve = loadResolveBargeGateStatus()
  const defaults = { enabled: false, rejectThreshold: 0.45, matchThreshold: 0.7, probeTimeoutMs: 600, provider: 'none', probeUrl: '' }
  const cases = [
    { name: 'a status=null（fetch reject 等价）→ enabled:false 默认值', input: null, want: defaults },
    { name: 'b status={ok:false, enabled:true} → enabled:false', input: { ok: false, addressee: { bargeGate: { enabled: true } } }, want: defaults },
    { name: 'c1 status 为字符串 → enabled:false', input: 'not-json', want: defaults },
    { name: 'c2 status 为 undefined → enabled:false', input: undefined, want: defaults },
    { name: 'c3 status 为数字 → enabled:false', input: 42, want: defaults },
    { name: 'd status 成功但 enabled=false → enabled:false', input: { ok: true, addressee: { bargeGate: { enabled: false } } }, want: defaults },
    { name: 'e status 成功 enabled=true 且带 speaker 配置 → 精确归一', input: { ok: true, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.5, probeTimeoutMs: 40 } } }, want: { enabled: true, rejectThreshold: 0.5, matchThreshold: 0.7, probeTimeoutMs: 40, provider: 'none', probeUrl: '' } },
    { name: 'f status 成功但缺 addressee → enabled:false', input: { ok: true }, want: defaults },
    { name: 'g 非法 speaker 字段回退/夹紧', input: { ok: true, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 5, probeTimeoutMs: 5000 } } }, want: { enabled: true, rejectThreshold: 0.45, matchThreshold: 0.7, probeTimeoutMs: 1000, provider: 'none', probeUrl: '' } },
    { name: 'h 非布尔 enabled 不启用', input: { ok: true, addressee: { bargeGate: { enabled: 'true' } } }, want: defaults },
  ]
  for (const c of cases) {
    assert.deepEqual(resolve(c.input), c.want, c.name)
  }
})

test('o 引擎级：resolveBargeGateStatus fail-closed 注入不探测走旧路径；成功 enabled=true 注入探测生效', async () => {
  const resolve = loadResolveBargeGateStatus()
  // status=null（请求失败/reject 等价）→ 注入 enabled=false：provider 存在也不得探测，旧 suspend/commit 行为不变。
  {
    const h = makeHarness()
    const probeCalls = []
    h.window.__lysmorSpeaker = { probe: (samples) => { probeCalls.push(samples); return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
    const cfg = resolve(null)
    assert.deepEqual(cfg, { enabled: false, rejectThreshold: 0.45, matchThreshold: 0.7, probeTimeoutMs: 600, provider: 'none', probeUrl: '' })
    const eng = makeEngine(h, {
      speakerProbeTimeoutMs: cfg.probeTimeoutMs,
      addressee: { bargeGate: { enabled: cfg.enabled }, speaker: { rejectThreshold: cfg.rejectThreshold, probeTimeoutMs: cfg.probeTimeoutMs } },
    })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
    assert.equal(probeCalls.length, 0, 'status 失败 fail-closed 后 provider 不得被探测')
    assert.equal(count(eng.events, 'duck'), 1)
    assert.equal(count(eng.events, 'suspend'), 1)
    assert.equal(count(eng.events, 'commit'), 1)
    assert.equal(count(eng.events, 'resume'), 0)
    assert.equal(h.activeTimers(), 0)
    ctrl.close()
  }
  // status 成功且明确 enabled=true（含自定义 speaker 配置）→ 注入 enabled=true：provider 探测生效，other 不打断。
  {
    const h = makeHarness()
    const probeCalls = []
    h.window.__lysmorSpeaker = { probe: (samples) => { probeCalls.push(samples); return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
    const cfg = resolve({ ok: true, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.5, probeTimeoutMs: 40 } } })
    assert.deepEqual(cfg, { enabled: true, rejectThreshold: 0.5, matchThreshold: 0.7, probeTimeoutMs: 40, provider: 'none', probeUrl: '' })
    const eng = makeEngine(h, {
      speakerProbeTimeoutMs: cfg.probeTimeoutMs,
      addressee: { bargeGate: { enabled: cfg.enabled }, speaker: { rejectThreshold: cfg.rejectThreshold, probeTimeoutMs: cfg.probeTimeoutMs } },
    })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 38; i += 1) {
      feed(node, eng, t, true); await tick(); t += FRAME_MS
    }
    assert.equal(probeCalls.length, 1, 'status 成功 enabled=true 后 provider 探测生效')
    assert.equal(probeCalls[0].length, 5120)
    assert.equal(count(eng.events, 'duck'), 1)
    assert.equal(count(eng.events, 'suspend'), 0)
    assert.equal(count(eng.events, 'commit'), 0)
    assert.equal(count(eng.events, 'resume'), 1)
    assert.equal(eng.events.find((e) => e.type === 'resume').at, 3560)
    assert.equal(h.activeTimers(), 0)
    ctrl.close()
  }
})

test('p startVad 真实切片：/voice/status pending 不创建引擎；失败/错误形态注入 false 且真实引擎不探测；成功 enabled=true 才探测', async () => {
  // pending 期间不创建 getUserMedia/引擎；晚返回仍先注入 false 再创建引擎。
  {
    const d = deferred()
    const sv = makeStartVadHarness(() => d.promise)
    sv.startVad('voice')
    await tick(); await tick()
    assert.equal(sv.state.fetchCalls.length, 1)
    assert.equal(sv.state.fetchCalls[0], '/__lysmor-companion/voice/status')
    assert.equal(sv.state.getUserMediaCalls, 0, 'status pending 期间不得 getUserMedia')
    assert.equal(sv.state.engineCalls, 0, 'status pending 期间不得创建引擎')
    d.resolve({ ok: true, addressee: { bargeGate: { enabled: false } } })
    for (let i = 0; i < 6; i += 1) await tick()
    assert.equal(sv.state.engineCalls, 1, 'status 返回后才创建引擎')
    assert.equal(sv.state.captured[0].addressee.bargeGate.enabled, false)
    assert.ok(!sv.state.fetchCalls.some((u) => /\/config$/.test(u)), 'startVad 不得请求 /config')
  }
  const failDefaults = { bargeGate: { enabled: false }, speaker: { rejectThreshold: 0.45, matchThreshold: 0.7, probeTimeoutMs: 600, provider: 'none', probeUrl: '' } }
  const cases = [
    { name: 'status reject', provider: () => Promise.reject(new Error('status unavailable')), want: failDefaults, statusOk: false },
    { name: 'status {ok:false, enabled:true}', provider: () => Promise.resolve({ ok: false, addressee: { bargeGate: { enabled: true } } }), want: failDefaults, statusOk: false },
    { name: 'status 非 JSON 字符串', provider: () => Promise.resolve('<html>403</html>'), want: failDefaults, statusOk: false },
    { name: 'status 缺 addressee', provider: () => Promise.resolve({ ok: true }), want: failDefaults, statusOk: false },
    { name: 'status 成功 enabled=false（自定义 speaker）', provider: () => Promise.resolve({ ok: true, addressee: { bargeGate: { enabled: false }, speaker: { rejectThreshold: 0.8, probeTimeoutMs: 120 } } }), want: { bargeGate: { enabled: false }, speaker: { rejectThreshold: 0.8, matchThreshold: 0.7, probeTimeoutMs: 120, provider: 'none', probeUrl: '' } }, statusOk: true },
    { name: 'status 成功 enabled=true（自定义 speaker）', provider: () => Promise.resolve({ ok: true, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.8, probeTimeoutMs: 120 } } }), want: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.8, matchThreshold: 0.7, probeTimeoutMs: 120, provider: 'none', probeUrl: '' } }, statusOk: true },
  ]
  for (const c of cases) {
    const sv = makeStartVadHarness(c.provider)
    sv.startVad('voice')
    for (let i = 0; i < 8; i += 1) await tick()
    assert.equal(sv.state.engineCalls, 1, c.name + '：status 结束后创建引擎')
    const cap = sv.state.captured[0]
    assert.deepEqual(JSON.parse(JSON.stringify(cap.addressee)), c.want, c.name + '：注入值')
    assert.equal(cap.speakerProbeTimeoutMs, c.want.speaker.probeTimeoutMs, c.name + '：顶层 speakerProbeTimeoutMs')
    // 把 startVad 实际捕获的注入值送进真实引擎：失败/disabled → probe 0 + 旧 suspend/commit；enabled=true → probe 1 + other 不打断。
    const h = makeHarness()
    const probeCalls = []
    h.window.__lysmorSpeaker = { probe: (samples) => { probeCalls.push(samples); return Promise.resolve({ ownerScore: 0.10, wakeWord: false }) } }
    const eng = makeEngine(h, { addressee: JSON.parse(JSON.stringify(cap.addressee)), speakerProbeTimeoutMs: cap.speakerProbeTimeoutMs })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    if (c.want.bargeGate.enabled === true) {
      let t = 3000
      for (let i = 0; i < 38; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
      assert.equal(probeCalls.length, 1, c.name + '：enabled=true 探测生效')
      assert.equal(count(eng.events, 'duck'), 1, c.name)
      assert.equal(count(eng.events, 'suspend'), 0, c.name)
      assert.equal(count(eng.events, 'commit'), 0, c.name)
      assert.equal(count(eng.events, 'resume'), 1, c.name)
      assert.equal(eng.events.find((e) => e.type === 'resume').at, 3560, c.name)
    } else {
      await feedUntil(node, eng, 3000, () => count(eng.events, 'commit') >= 1, 60)
      assert.equal(probeCalls.length, 0, c.name + '：fail-closed/disabled 不得调用 provider')
      assert.equal(count(eng.events, 'duck'), 1, c.name)
      assert.equal(count(eng.events, 'suspend'), 1, c.name + '：旧 suspend 行为')
      assert.equal(count(eng.events, 'commit'), 1, c.name + '：旧 commit 行为')
      assert.equal(count(eng.events, 'resume'), 0, c.name)
    }
    assert.equal(h.activeTimers(), 0, c.name + '：无定时器泄漏')
    ctrl.close()
  }
})

test('d2 provider 返回灰区 ownerScore 0.55：不达 matchThreshold 0.7，不得当主人打断', async () => {
  const h = makeHarness()
  let calls = 0
  h.window.__lysmorSpeaker = { probe: () => { calls += 1; return Promise.resolve({ ownerScore: 0.55, wakeWord: false }) } }
  const eng = makeEngine(h)
  const ctrl = await h.createWorkletVadEngine(eng.opts)
  const node = h.created.nodes[0]
  await feedUntil(node, eng, 3000, () => count(eng.events, 'resume') >= 1, 80)
  assert.equal(calls, 1)
  assert.equal(count(eng.events, 'duck'), 1)
  assert.equal(count(eng.events, 'suspend'), 0, '灰区不得 suspend')
  assert.equal(count(eng.events, 'commit'), 0, '灰区不得 commit')
  assert.equal(count(eng.events, 'resume'), 1)
  ctrl.close()
})

test('v4 分支 barge：声纹不单独 cancel/commit；只 duck，由 /voice/say 语义结果决定 resume/commit', async () => {
  for (const outcome of ['accepted', 'ignored']) {
    const h = makeHarness()
    let probeCalls = 0
    let captured = null
    h.window.__lysmorSpeaker = { probe: () => { probeCalls += 1; return Promise.resolve({ ownerScore: 0.1, wakeWord: false }) } }
    const eng = makeEngine(h, {
      branchBargeMode: true,
      deliverText: (text, turn, meta) => { captured = { text, turn, meta } },
      postAsr: (payload) => Promise.resolve({ ok: true, requestId: payload && payload.requestId, text: '把待办记一下' }),
    })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    // 连续说 >2s：旧路径会 suspend/commit；分支模式只能 duck，等待语义结果。
    for (let i = 0; i < 32; i += 1) { feed(node, eng, t, true); await tick(); t += FRAME_MS }
    assert.equal(probeCalls, 0, outcome + '：分支模式不得用声纹探针门控')
    assert.equal(count(eng.events, 'duck'), 1, outcome + '：首个有声帧 duck 1 次')
    assert.equal(count(eng.events, 'suspend'), 0, outcome + '：不得本地 suspend')
    assert.equal(count(eng.events, 'commit'), 0, outcome + '：不得本地 commit')
    // 静音结束 -> ASR final -> deliverText 携带 bargeOutcome 回调。
    for (let i = 0; i < 40 && !captured; i += 1) { feed(node, eng, t, false); await tick(); await tick(); t += FRAME_MS }
    var outcomeCb = captured && captured.meta ? (captured.meta.bargeOutcome || (captured.meta.addressee && captured.meta.addressee.__bargeOutcome)) : null
    assert.ok(captured && captured.meta && typeof outcomeCb === 'function', outcome + '：必须带 bargeOutcome 回调')
    assert.equal(count(eng.events, 'commit'), 0, outcome + '：语义结果前不得 commit')
    outcomeCb(outcome)
    if (outcome === 'accepted') {
      assert.equal(count(eng.events, 'commit'), 1, 'accepted：服务端接纳后 commit 停播')
    } else {
      assert.equal(count(eng.events, 'commit'), 0, 'ignored：不 commit')
      assert.ok(count(eng.events, 'resume') >= 1, 'ignored：恢复/保持播放')
    }
    ctrl.close()
  }
})
