/** E8 共享 mixer：构建注入 + Node createClipMixer 与真实 lib/client.js 逐帧一致性（loop/fade/restore/steal/事件一次性/过期/ack）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { compileMotionProgram, createClipMixer } from '../src/live2d-motion.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.resolve(here, '..')
const libClientPath = path.join(plugin, 'lib', 'client.js')
const libClientSrc = fs.readFileSync(libClientPath, 'utf8')
const srcClient = fs.readFileSync(path.join(plugin, 'src', 'client.js'), 'utf8')
const motionSrc = fs.readFileSync(path.join(plugin, 'src', 'live2d-motion.js'), 'utf8')
const buildSrc = fs.readFileSync(path.join(plugin, 'build.mjs'), 'utf8')
const coreSrc = fs.readFileSync(path.join(plugin, 'src', 'live2d-mixer-core.js'), 'utf8')

const CATALOG = {
  controls: [
    { id: 'ParamAngleZ', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamArmRA', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
  ],
  excluded: [],
  gestureGroups: [],
  capabilities: { freeClip: true },
}
const CONTROLS = ['ParamAngleZ', 'ParamArmRA']

function approx(actual, expected, eps = 1e-9, msg = '') {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${msg} 非有限数：${actual}`)
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} 期望 ${expected}，实际 ${actual}`)
}
function track(control, blend, keys) { return { control, blend, keys } }
function program(patch = {}) {
  return {
    schemaVersion: 1, name: 'parity', durationMs: 1000, loop: false, fadeInMs: 0, fadeOutMs: 0, priority: 2,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
    ...patch,
  }
}
function mk(patch = {}) {
  const res = compileMotionProgram(program(patch), CATALOG)
  assert.equal(res.ok, true, '测试程序必须编译成功：' + JSON.stringify(res))
  return res.clip
}

/** 加载真实构建产物 lib/client.js（含 build.mjs 注入的采样 core + mixer core），模拟浏览器 __ModuleLoader__。 */
function loadBuiltClient() {
  const clockRef = { now: 1000 }
  let registration = null
  const acks = []
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    performance: { now: () => clockRef.now },
    Date,
    setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout, setInterval, clearInterval,
    URLSearchParams, AbortController,
    fetch: function (url, init) {
      try { if (String(url).indexOf('/live2d/ack') >= 0) acks.push(JSON.parse(init.body)) } catch (e) {}
      return Promise.resolve({ ok: true, status: 200, headers: { get: () => 'application/json' }, json: function () { return Promise.resolve({ ok: true }) }, text: function () { return Promise.resolve('{}') } })
    },
    __ModuleLoader__: { load(def) { registration = def } },
  }
  sandbox.window = sandbox
  vm.runInNewContext(libClientSrc, sandbox, { filename: libClientPath })
  assert.ok(registration && registration.id === 'dsh-lysmor-companion', '构建产物 client 必须被 __ModuleLoader__ 捕获')
  assert.ok(sandbox.__LYSMOR_SHARED_SAMPLING__ && typeof sandbox.__LYSMOR_SHARED_SAMPLING__.ease === 'function', '构建注入共享采样 core')
  assert.ok(sandbox.__LYSMOR_SHARED_MIXER__ && typeof sandbox.__LYSMOR_SHARED_MIXER__.createClipMixer === 'function', '构建注入共享纯 mixer 运行时')
  const exp = registration.factory(function require(id) { return id === 'react' ? { createElement: function () { return null } } : {} })
  const T = exp.__lysmorLive2dTest
  assert.ok(T && typeof T.pushClip === 'function' && typeof T.attachHook === 'function', '__lysmorLive2dTest 测试句柄')
  T.updateFeatures({ clipMixer: true })
  return { sandbox, exp, T, acks, clockRef }
}

function makeFakeModel(initial) {
  const params = Object.create(null)
  for (const k of Object.keys(initial || {})) params[k] = initial[k]
  const exprCalls = []
  const writes = []
  const coreModel = {
    getParameterValueById: function (id) { return Object.prototype.hasOwnProperty.call(params, id) ? params[id] : 0 },
    setParameterValueById: function (id, v) { params[id] = v; writes.push({ id, v }) },
  }
  const internalModel = {
    coreModel,
    width: 100, height: 100,
    motionManager: { expressionManager: { definitions: [] } },
    update: function () {},
  }
  const model = { internalModel, expression: function (x) { exprCalls.push(x) } }
  return { model, params, writes, exprCalls, coreModel, get(id) { return coreModel.getParameterValueById(id) }, tick() { internalModel.update() } }
}

/**
 * 同时驱动 Node createClipMixer 与真实构建客户端：
 * 每次 sample(t) 时 client.internalModel.update() 触发 beforeModelUpdate/update 钩子里的应用层，Node mixer 用同一时刻/同一基线采样，
 * 逐帧断言 params（所有控制）、stage、camera、events（expression/preset）、lifecycle ack 完全一致。
 */
function createParityHarness(initial) {
  const client = loadBuiltClient()
  const baseline = Object.assign({ ParamAngleZ: 0, ParamArmRA: 0 }, initial || {})
  const model = makeFakeModel(baseline)
  client.T.attachHook(model.model)
  const nodeClock = { now: 1000 }
  const nodeMixer = createClipMixer({ clock: () => nodeClock.now, defaultTtlMs: null, stealFadeMs: 120 })
  const nodeStage = { x: 0, y: 0, scale: 1 }
  const nodeCam = { preset: 'bust', zoom: 1, x: 0, y: 0 }
  function setNow(t) { client.clockRef.now = t; nodeClock.now = t }
  function push(clip, meta) {
    meta = meta || {}
    const item = Object.assign({ op: 'animate' }, meta, { clip })
    const before = client.acks.length
    const ret = client.T.pushClip(model.model, item)
    const nr = nodeMixer.push(clip, Object.assign({ source: 'tool' }, meta, { baseStage: { ...nodeStage }, baseCamera: { ...nodeCam } }))
    assert.equal(nr.ok, true, 'node push ok')
    if (nr.duplicate) assert.equal(ret, 'duplicate')
    else if (nr.blocked) assert.equal(ret, 'blocked')
    else assert.equal(ret, 'animate')
    const newAcks = client.acks.slice(before)
    if (ret === 'animate') {
      assert.equal(newAcks.length, 1, 'animate push 只回 running ack')
      const a = newAcks[0]
      assert.equal(a.status, 'running'); assert.equal(a.seq, nr.seq); assert.equal(a.source, meta.source || 'tool')
      assert.equal(a.turn == null ? null : a.turn, meta.turn == null ? null : meta.turn)
      assert.equal(a.step == null ? null : a.step, meta.step == null ? null : meta.step)
    } else {
      assert.equal(newAcks.length, 0, ret + ' 不应回 running ack')
    }
    return { ret, nr }
  }
  function sample(t) {
    setNow(t)
    const beforeAcks = client.acks.length
    const beforeExpr = model.exprCalls.length
    model.tick()
    const out = nodeMixer.sample(t, baseline, { stage: { ...nodeStage }, camera: { ...nodeCam } })
    const newAcks = client.acks.slice(beforeAcks).filter((a) => a.status !== 'running')
    const life = out.lifecycle || []
    assert.equal(newAcks.length, life.length, `生命周期 ack 数不一致 @${t}: acks=${JSON.stringify(newAcks)} life=${JSON.stringify(life)}`)
    for (let i = 0; i < life.length; i++) {
      const a = newAcks[i]; const l = life[i]
      assert.equal(a.seq, l.seq, `ack seq @${t}`)
      assert.equal(a.status, l.type, `ack status @${t}`)
      assert.equal(a.source, l.source || 'tool', `ack source @${t}`)
      assert.equal(a.turn == null ? null : a.turn, l.turn == null ? null : l.turn, `ack turn @${t}`)
      assert.equal(a.step == null ? null : a.step, l.step == null ? null : l.step, `ack step @${t}`)
      if (l.type === 'completed') assert.equal(a.latencyMs, l.latencyMs, `ack latencyMs @${t}`)
      if (l.type === 'cancelled') assert.equal(a.reason, l.reason || 'superseded', `ack reason @${t}`)
    }
    // 参数：Node 输出有的控制按输出值（含收尾 base）；未输出的控制客户端应回到基线
    for (const id of CONTROLS) {
      const expected = Object.prototype.hasOwnProperty.call(out.params, id) ? out.params[id] : (baseline[id] || 0)
      approx(model.get(id), expected, 1e-9, `t=${t} 参数 ${id} 客户端=${model.get(id)} Node=${expected}`)
    }
    // 舞台/镜头：与 Node 输出（及 touched 标志）逐步同步
    if (out.stageTouched) { nodeStage.x = out.stage.x; nodeStage.y = out.stage.y; nodeStage.scale = out.stage.scale }
    if (out.cameraTouched) { nodeCam.zoom = out.camera.zoom; nodeCam.x = out.camera.x; nodeCam.y = out.camera.y }
    if (typeof out.camera.preset === 'string') nodeCam.preset = out.camera.preset
    approx(client.T.stage.place.x, nodeStage.x, 1e-9, `t=${t} stage.x`)
    approx(client.T.stage.place.y, nodeStage.y, 1e-9, `t=${t} stage.y`)
    approx(client.T.stage.place.scale, nodeStage.scale, 1e-9, `t=${t} stage.scale`)
    approx(client.T.stage.cam.zoom, nodeCam.zoom, 1e-9, `t=${t} cam.zoom`)
    approx(client.T.stage.cam.x, nodeCam.x, 1e-9, `t=${t} cam.x`)
    approx(client.T.stage.cam.y, nodeCam.y, 1e-9, `t=${t} cam.y`)
    assert.equal(client.T.stage.cam.preset, nodeCam.preset, `t=${t} cam.preset`)
    // 事件：expression 执行与 Node events 一致；preset 事件由应用层写 cam.preset
    const expectedExpr = (out.events || []).filter((e) => e.op === 'expression' && e.name).map((e) => String(e.name))
    const gotExpr = model.exprCalls.slice(beforeExpr)
    assert.deepEqual(gotExpr, expectedExpr, `t=${t} expression 事件`)
    return { out, newAcks, expr: gotExpr }
  }
  return { client, model, baseline, nodeMixer, nodeStage, nodeCam, setNow, push, sample, acks: client.acks }
}

test('E8 静态：客户端只保留应用层（无独立采样/完成判定/状态），build.mjs 注入共享 mixer core，Node 单源', () => {
  assert.equal(/function\s+live2dClipRange\s*\(/.test(srcClient), false, '客户端不得再有本地 live2dClipRange 采样')
  assert.equal(/LIVE2D_CTL\.clips|clipSeqs|clipSeqOrder/.test(srcClient), false, '客户端不得保留独立 clips/seq 状态')
  assert.equal(/var _finished = _elapsed >= _dur/.test(srcClient), false, '客户端不得自己判定完成')
  assert.equal(/live2dClipSampleKeys\(_tr\.keys/.test(srcClient), false, '客户端不得逐轨自行采样 keys')
  assert.ok(srcClient.includes('__LYSMOR_SHARED_MIXER__'), '客户端读取注入的共享 mixer')
  assert.ok(srcClient.includes('createClipMixer({'), '客户端通过共享 createClipMixer 建实例')
  assert.ok(srcClient.includes('_mx.sample(_mixNow'), '客户端调用共享 sample')
  assert.ok(srcClient.includes('_mixOut.lifecycle'), '客户端按共享生命周期 ack')
  assert.ok(srcClient.includes('_mixOut.stageTouched'), '客户端写共享舞台输出')
  assert.ok(coreSrc.includes('export function createClipMixer'), '共享 core 导出 createClipMixer')
  assert.ok(motionSrc.includes("from './live2d-mixer-core.js'"), 'Node live2d-motion import 共享 core')
  assert.equal(/function createClipMixer\(/.test(motionSrc), false, 'live2d-motion 不再保留第二份 mixer 实现')
  assert.ok(buildSrc.includes('live2d-mixer-core.js') && buildSrc.includes('__LYSMOR_SHARED_MIXER__'), 'build.mjs 注入 mixer core')
  assert.ok(libClientSrc.endsWith(srcClient), 'lib/client.js 应为注入后的 src/client.js（已执行 build.mjs）')
  assert.ok(libClientSrc.includes('window.__LYSMOR_SHARED_MIXER__ = __mixer'), 'lib/client.js 含注入 mixer 全局')
  assert.ok(libClientSrc.includes('function createClipMixer(options = {})'), 'lib/client.js 含共享 mixer 源码')
  assert.ok(libClientSrc.length > srcClient.length + 5000, '注入内容实际存在')
})

test('E8 一致性：Node createClipMixer 与 lib/client.js 注入运行时逐帧一致（fade/restore/loop/steal/过期/事件/ack）', () => {
  const h = createParityHarness()
  const { client, model } = h

  // A：非 loop，fadeIn/fadeOut 200ms，restore:true，stage/camera 轨道，expression+preset 事件
  const clipA = mk({
    durationMs: 1200, priority: 2, fadeInMs: 200, fadeOutMs: 200, restore: true, name: 'A',
    tracks: [
      track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]]),
      track('ParamArmRA', 'override', [[0, 0], [0.3, 0.8], [1, 0]]),
    ],
    stageTracks: [
      { property: 'x', from: -0.8, to: -0.2, start: 0, end: 1, easing: 'linear' },
      { property: 'scale', from: 0.9, to: 1.1, start: 0, end: 1, easing: 'linear' },
    ],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
    events: [
      { at: 0.2, op: 'expression', name: 'smile' },
      { at: 0.6, op: 'preset', name: 'face' },
    ],
  })
  h.setNow(1000)
  let r = h.push(clipA, { seq: 101, source: 'llm', turn: 1, step: 1, ttlMs: 5000 })
  assert.equal(r.ret, 'animate')
  let out = h.sample(1100)
  // t=1100 elapsed100 u=.08333 fadeIn w=.5：ParamAngleZ target ~5？只校验客户端=Node，以及 fade 确实使幅值小于无 fade 中间值
  approx(client.T.state.clipMixer.size(), 1)
  for (const t of [1150, 1250, 1350, 1500, 1750, 1900, 2000, 2100, 2190, 2200]) h.sample(t)
  // 2200ms = elapsed 1200 → 完成：参数回基线、stage/camera 回 push 基线（默认）、cam.preset 由 preset 事件改为 face
  assert.equal(model.get('ParamAngleZ'), 0)
  assert.equal(model.get('ParamArmRA'), 0)
  approx(client.T.stage.place.x, 0); approx(client.T.stage.place.y, 0); approx(client.T.stage.place.scale, 1)
  approx(client.T.stage.cam.zoom, 1); approx(client.T.stage.cam.x, 0); approx(client.T.stage.cam.y, 0)
  assert.equal(client.T.stage.cam.preset, 'face')
  assert.equal(client.T.state.clipMixer.size(), 0)
  let doneA = h.acks.filter((a) => a.seq === 101 && a.status === 'completed')
  assert.equal(doneA.length, 1); assert.equal(doneA[0].latencyMs, 1200)
  assert.equal(doneA[0].turn, 1); assert.equal(doneA[0].step, 1)

  // B：loop:true，TTL 2600；循环两周期不 completed，TTL 到 5600 时 expired；事件每周期一次
  const clipB = mk({
    durationMs: 1000, priority: 1, loop: true, fadeInMs: 100, fadeOutMs: 100, name: 'B',
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
    stageTracks: [{ property: 'x', from: -0.5, to: 0.5, start: 0, end: 1, easing: 'linear' }],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.1, start: 0, end: 1, easing: 'linear' }],
    events: [{ at: 0.4, op: 'expression', name: 'loopMid' }],
  })
  h.setNow(3000)
  r = h.push(clipB, { seq: 102, source: 'director', turn: 2, step: 1, ttlMs: 2600 })
  assert.equal(r.ret, 'animate')
  const timesB = [3050, 3100, 3250, 3300, 3400, 3500, 3600, 3800, 4000, 4200, 4350, 4400, 4500, 5000, 5200, 5500, 5590]
  // 跨周期实际循环（关键帧均值 .8 × 最大幅度 30）：
  // t=3400 elapsed400 cycle0 local400 u=.4 w=min(1,4,6)=1 → 19.2；
  // t=4400 elapsed1400 cycle1 local400 u=.4 → 19.2；
  // t=5200 elapsed2200 cycle2 local200 u=.2 → 9.6。fade 只作用于周期首尾各 100ms。
  const cycleValues = new Map()
  for (const t of timesB) {
    const frame = h.sample(t)
    // 循环期间（含回绕）一直活跃、没有 completed/expired
    assert.equal(client.T.state.clipMixer.size(), 1, `loop clip 应在 ${t} 仍活跃`)
    assert.equal(h.acks.filter((a) => a.seq === 102 && (a.status === 'completed' || a.status === 'expired' || a.status === 'cancelled')).length, 0, `loop clip 不得提前结束 @${t}`)
    if (t === 3400 || t === 4400 || t === 5200) {
      cycleValues.set(t, { client: model.get('ParamAngleZ'), node: frame.out.params.ParamAngleZ })
    }
  }
  approx(cycleValues.get(3400).client, 19.2, 1e-9, 't=3400 cycle0 local400')
  approx(cycleValues.get(4400).client, 19.2, 1e-9, 't=4400 cycle1 local400')
  approx(cycleValues.get(5200).client, 9.6, 1e-9, 't=5200 cycle2 local200')
  approx(cycleValues.get(5200).node, 9.6, 1e-9, 'Node t=5200 cycle2 local200')
  const loopExpr = model.exprCalls.filter((x) => x === 'loopMid')
  assert.equal(loopExpr.length, 3, 'loop 事件在三个周期各触发一次（5500ms 为 cycle2），周期内重复采样不重发')
  out = h.sample(5600)
  assert.equal(out.out.lifecycle && out.out.lifecycle[0].type, 'expired')
  assert.equal(client.T.state.clipMixer.size(), 0)
  const expAcks = h.acks.filter((a) => a.seq === 102 && a.status === 'expired')
  assert.equal(expAcks.length, 1); assert.equal(expAcks[0].source, 'director')

  // C → D：C priority2 运行中，D priority3 同 control 抢占 → C steal 淡出 120ms 后 cancelled/superseded 且旧 stage/camera 复位
  // B 为非 restore 的循环 clip，过期后其最后一个 stage/camera 采样（x=.09/zoom=1.059）按契约保留；
  // 先显式 reset，隔离出零基线场景验证 C 的 steal 复位（非零基线收敛另有共享 mixer 单测覆盖）。
  h.setNow(6000)
  assert.equal(client.T.command(model.model, { op: 'reset', seq: 199 }), 'reset')
  h.nodeMixer.clear()
  h.nodeStage.x = 0; h.nodeStage.y = 0; h.nodeStage.scale = 1
  h.nodeCam.preset = 'bust'; h.nodeCam.zoom = 1; h.nodeCam.x = 0; h.nodeCam.y = 0
  assert.equal(client.T.state.clipMixer.size(), 0)
  const clipC = mk({
    durationMs: 2000, priority: 2, name: 'C',
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
    stageTracks: [{ property: 'x', from: -0.8, to: -0.2, start: 0, end: 1, easing: 'linear' }],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  })
  const clipD = mk({
    durationMs: 1000, priority: 3, name: 'D',
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.2], [1, 0]])],
    stageTracks: [{ property: 'scale', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  })
  h.setNow(6000)
  r = h.push(clipC, { seq: 103, source: 'llm', turn: 3, step: 1, ttlMs: 8000 })
  assert.equal(r.ret, 'animate')
  h.sample(6500) // C elapsed500 u=.25 → x=-0.65 zoom=1.05
  approx(client.T.stage.place.x, -0.65); approx(client.T.stage.cam.zoom, 1.05)
  r = h.push(clipD, { seq: 104, source: 'llm', turn: 4, step: 1, ttlMs: 8000 })
  assert.equal(r.ret, 'animate')
  out = h.sample(6560) // steal+60：C 权重 .5
  approx(client.T.stage.place.x, -0.316, 1e-9, '客户端 steal 淡出中 C 的 stage.x')
  approx(client.T.stage.place.scale, 1.012, 1e-9, 'D 的 stage.scale 接管')
  approx(client.T.stage.cam.zoom, 1.028, 1e-9, '客户端 steal 淡出中 C 的 camera.zoom')
  assert.equal(h.acks.filter((a) => a.status === 'cancelled').length, 0)
  out = h.sample(6620) // steal+120：C cancelled 且旧轨复位；D 继续
  const cancelC = h.acks.filter((a) => a.seq === 103 && a.status === 'cancelled')
  assert.equal(cancelC.length, 1)
  assert.equal(cancelC[0].reason, 'superseded'); assert.equal(cancelC[0].source, 'llm')
  assert.equal(cancelC[0].turn, 3); assert.equal(cancelC[0].step, 1)
  approx(client.T.stage.place.x, 0, 1e-9, 'C 被抢占后旧 stage.x 不残留')
  approx(client.T.stage.cam.zoom, 1, 1e-9, 'C 被抢占后旧 camera.zoom 不残留')
  approx(client.T.stage.place.scale, 1.024)
  assert.equal(client.T.state.clipMixer.size(), 1)
  assert.equal(client.T.state.clipMixer.list()[0].seq, 104)
  for (const t of [6700, 7000, 7500]) h.sample(t)
  const doneD = h.acks.filter((a) => a.seq === 104 && a.status === 'completed')
  assert.equal(doneD.length, 1)
  // D 非 restore：结束时 stage.scale 停在最终 1.2（C 已不在，x 保持复位后的 0）
  approx(client.T.stage.place.scale, 1.2); approx(client.T.stage.place.x, 0)
  assert.equal(client.T.state.clipMixer.size(), 0)

  // E：TTL 300 < duration 1000 的 loop clip：到期 expired，不再输出；客户端参数回基线
  const clipE = mk({ durationMs: 1000, loop: true, priority: 1, name: 'E' })
  h.setNow(8000)
  r = h.push(clipE, { seq: 105, source: 'director', turn: 5, step: 1, ttlMs: 300 })
  assert.equal(r.ret, 'animate')
  h.sample(8100)
  assert.equal(client.T.state.clipMixer.size(), 1)
  out = h.sample(8300)
  assert.equal(out.out.lifecycle && out.out.lifecycle[0].type, 'expired')
  const expE = h.acks.filter((a) => a.seq === 105 && a.status === 'expired')
  assert.equal(expE.length, 1); assert.equal(expE[0].source, 'director'); assert.equal(expE[0].turn, 5)
  assert.equal(client.T.state.clipMixer.size(), 0)
  assert.equal(model.get('ParamAngleZ'), 0)

  // 汇总事件：clipA smile 一次；clipB loopMid 两周期各一次；preset face 一次（cam.preset 已验）
  assert.deepEqual(model.exprCalls, ['smile', 'loopMid', 'loopMid', 'loopMid'])
})

test('客户端应用层：reset 取消全部 clip 并回 cancelled ack、清空 seq；重复 seq 幂等；FEATURE_DISABLED 回执', () => {
  const h = createParityHarness()
  const { client, model } = h
  const clip = mk({ durationMs: 1000, priority: 2, loop: true })
  h.setNow(1000)
  let r = h.push(clip, { seq: 201, source: 'director', turn: 1, step: 1, ttlMs: 5000 })
  assert.equal(r.ret, 'animate')
  // 重复 seq（直推 pushClip）：mixer 幂等忽略，不回 running
  const before = h.acks.length
  assert.equal(client.T.pushClip(model.model, { op: 'animate', seq: 201, source: 'director', clip }), 'duplicate')
  assert.equal(h.acks.length, before)
  assert.equal(client.T.state.clipMixer.size(), 1)
  h.sample(1200)
  // reset：取消全部并回 cancelled ack，清空 mixer 状态（seq 可复用）
  const beforeReset = h.acks.length
  assert.equal(client.T.command(model.model, { op: 'reset', seq: 999 }), 'reset')
  const resetAcks = h.acks.slice(beforeReset).filter((a) => a.seq === 201 && a.status === 'cancelled')
  assert.equal(resetAcks.length, 1)
  assert.equal(resetAcks[0].source, 'director'); assert.equal(resetAcks[0].turn, 1); assert.equal(resetAcks[0].step, 1)
  assert.equal(client.T.state.clipMixer.size(), 0)
  assert.equal(client.T.stage.place.x, 0); assert.equal(client.T.stage.cam.zoom, 1); assert.equal(client.T.stage.cam.preset, 'bust')
  // reset 后同 seq 可再次入列（clear 重置 seen/nextSeq）
  h.setNow(2000)
  assert.equal(client.T.pushClip(model.model, { op: 'animate', seq: 201, source: 'llm', clip }), 'animate')
  assert.equal(client.T.state.clipMixer.size(), 1)
  // 关闭 clipMixer 开关：回 failed/FEATURE_DISABLED
  client.T.updateFeatures({ clipMixer: false })
  const b2 = h.acks.length
  assert.equal(client.T.pushClip(model.model, { op: 'animate', seq: 202, source: 'llm', clip }), 'disabled')
  const failed = h.acks.slice(b2).filter((a) => a.seq === 202 && a.status === 'failed')
  assert.equal(failed.length, 1); assert.equal(failed[0].errorCode, 'FEATURE_DISABLED')
})
