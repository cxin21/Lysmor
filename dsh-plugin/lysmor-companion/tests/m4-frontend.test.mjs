/** M4-5 前端接线：client.js priority/拒绝记录 + 健康卡片 + 通话线提示；视频页 live2d.js core 钩子适配器与 moodface 联动。
 *  静态断言 + vm 假 PIXI / 假 React 运行时回归（§5.9 / §5.10 / §5.11-4 / S-17 / S-32 / S-34 / S-35 / F-1..F-4）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { EXPRESSION_PRESETS } from '../src/presence/expression.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.resolve(here, '../src/client.js')
const clientSrc = fs.readFileSync(clientPath, 'utf8')
const videoLive2dPath = path.resolve(here, '../../../code/video/static/live2d/live2d.js')
const widget2Live2dPath = path.resolve(here, '../../../code/video/static/live2d/live2d2.js')
const moodfacePath = path.resolve(here, '../../../code/video/static/live2d/moodface.js')
const videoLive2dSrc = fs.readFileSync(videoLive2dPath, 'utf8')
const widget2Live2dSrc = fs.readFileSync(widget2Live2dPath, 'utf8')
const moodfaceSrc = fs.readFileSync(moodfacePath, 'utf8')

const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const nodeText = (n) => !n ? '' : (n.tag === '#text' ? n.text : ((n.children || []).map(nodeText).filter(Boolean).join(' ')))
async function pollWant(sandbox, expression) {
  sandbox.fetch = async () => ({ ok: true, json: async () => ({ expression, expression_reason: 'test' }) })
  sandbox.__lastFaceAt = 0
  await sandbox.__companionRefreshMood()
}

/** client.js 是经典 __ModuleLoader__ bundle；在 vm 里截获 factory，并追加一个仅测试用的 __test 导出句柄。 */
function loadClient(opts) {
  opts = opts || {}
  const marker = '  exports.apply = apply'
  assert.ok(clientSrc.includes(marker), 'client.js 必须保留 exports.apply = apply 标记')
  const expose = '  exports.__test = { API: API, live2dCommand: live2dCommand, live2dDispatch: live2dDispatch, live2dRecordMotionRejected: live2dRecordMotionRejected, healthStatusOf: healthStatusOf, extractTimings: extractTimings, extractTimingStages: extractTimingStages, hasRecentTimings: hasRecentTimings, fmtClock: fmtClock, talkStateUnavailable: talkStateUnavailable, HER_CTL: HER_CTL, HER_UI: HER_UI, SystemView: SystemView, Pill: Pill }\n' + marker
  const instrumented = clientSrc.replace(marker, expose)
  let registration = null
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    fetch: opts.fetch || (async () => ({ ok: true, json: async () => ({ ok: true }) })),
    setTimeout: opts.setTimeout || setTimeout, clearTimeout: opts.clearTimeout || clearTimeout,
    setInterval: opts.setInterval || setInterval, clearInterval: opts.clearInterval || clearInterval,
    URLSearchParams, Date,
    __ModuleLoader__: { load(def) { registration = def } },
  }
  sandbox.window = sandbox
  vm.runInNewContext(instrumented, sandbox, { filename: clientPath })
  assert.ok(registration && registration.id === 'dsh-lysmor-companion', 'client factory 应被 __ModuleLoader__ 捕获')
  const fakeReact = opts.react || { createElement: function () { return null } }
  const exp = registration.factory(function require(id) { return id === 'react' ? fakeReact : {} })
  assert.ok(exp && exp.__test, '__test 句柄应导出')
  return { sandbox, exp, test: exp.__test }
}

/** 视频页 live2d.js + moodface.js 的联合 vm 沙箱（假 PIXI + 假 coreModel）。 */
function makeCoreModel() {
  const writes = []
  return {
    writes,
    setParameterValueById(id, value) { writes.push([id, value]); return true },
    getParameterValueById() { return 0 },
    getParameterIndex() { return 0 },
    getParameterMinimumValue() { return -1 },
    getParameterMaximumValue() { return 1 },
    getParameterDefaultValue() { return 0 },
  }
}

async function runVideoPage(opts) {
  const withOn = !opts || opts.withOn !== false
  const coreModel = makeCoreModel()
  const model = {
    width: 800,
    height: 600,
    internalModel: {},
  }
  model.internalModel.coreModel = coreModel
  const listeners = {}
  if (withOn) model.internalModel.on = function (event, fn) { (listeners[event] = listeners[event] || []).push(fn); return this }
  let resolveModel = null
  const modelPromise = new Promise((resolve) => { resolveModel = () => resolve(model) })
  const timers = []
  const intervals = []
  const errors = []
  const sandbox = {
    console: { log() {}, warn() {}, error(...args) { errors.push(args) } },
    location: { search: '?vivid=0', port: '8003', hostname: '127.0.0.1' },
    URLSearchParams,
    document: {
      title: '', hidden: true,
      getElementById(id) { return id === 'live2d' ? { width: 800, height: 600 } : null },
      createElement() { return { getContext() { return null } } },
      querySelector() { return null },
      head: { appendChild() {} },
    },
    performance: { now: () => 1000 },
    innerWidth: 800,
    innerHeight: 600,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length },
    clearTimeout() {},
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    fetch: async () => ({ ok: true, json: async () => ({ ok: true, items: [], latest: 0 }) }),
    PIXI: {
      Application: function () {
        return {
          stage: { addChild() {} },
          ticker: { add(cb) { sandbox.__tickerCb = cb } },
          renderer: { width: 800, height: 600, resolution: 1, render() {}, resize() {} },
          view: {},
          destroy() {},
        }
      },
      Container: function () { return { addChild() {}, scale: { set() {} }, x: 0, y: 0 } },
      live2d: { Live2DModel: { from() { return modelPromise } } },
    },
  }
  sandbox.window = sandbox
  const ctx = vm.createContext(sandbox)
  // 真实页面顺序：live2d.js 先加载（模型 await 中），moodface.js 随后定义 __companionRegisterCore。
  vm.runInContext(videoLive2dSrc, ctx, { filename: videoLive2dPath })
  vm.runInContext(moodfaceSrc, ctx, { filename: moodfacePath })
  let captured = null
  const origRegister = sandbox.__companionRegisterCore
  sandbox.__companionRegisterCore = (c) => { captured = c; return origRegister(c) }
  resolveModel()
  let waited = 0
  while ((!sandbox.__live2dReady || !sandbox.__companionMoodfaceMode) && waited < 1000) {
    await sleep(5)
    waited += 5
  }
  assert.equal(sandbox.__live2dReady, true, '假 PIXI 模型应完成加载')
  return { sandbox, model, coreModel, listeners, captured, timers, intervals, errors, ctx }
}

// ---------------- client.js：priority 默认 2 / 0 保留 / 拒绝记录（F-1 / F-2 / S-32） ----------------

/** 陪玩窗口（widget2.html → live2d2.js + moodface.js）的联合 vm 沙箱。 */
async function runWidget2Page(opts) {
  const withOn = !opts || opts.withOn !== false
  const coreModel = makeCoreModel()
  const model = { width: 800, height: 600, internalModel: { coreModel } }
  const listeners = {}
  if (withOn) model.internalModel.on = function (event, fn) { (listeners[event] = listeners[event] || []).push(fn); return this }
  let resolveModel = null
  const modelPromise = new Promise((resolve) => { resolveModel = () => resolve(model) })
  const timers = []
  const intervals = []
  const errors = []
  const sandbox = {
    console: { log() {}, warn() {}, error(...args) { errors.push(args) } },
    location: { search: '?compact=1&vivid=0', port: '8003', hostname: '127.0.0.1' },
    URLSearchParams,
    document: {
      hidden: true,
      getElementById(id) { return id === 'live2d' ? { width: 800, height: 600 } : null },
      createElement() { return { getContext() { return null } } },
      querySelector() { return null },
      head: { appendChild() {} },
    },
    performance: { now: () => 1000 },
    innerWidth: 800,
    innerHeight: 600,
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length },
    clearTimeout() {},
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length },
    clearInterval() {},
    addEventListener() {},
    removeEventListener() {},
    fetch: async () => ({ ok: true, json: async () => ({ expression: '', expression_reason: '' }) }),
    PIXI: {
      Application: function () {
        return {
          stage: { addChild() {} },
          ticker: { add(cb) { sandbox.__tickerCb = cb } },
          renderer: { width: 800, height: 600, resolution: 1, render() {}, resize() {} },
          view: {},
          destroy() {},
        }
      },
      Container: function () { return { addChild() {}, scale: { set() {} }, x: 0, y: 0 } },
      live2d: { Live2DModel: { from() { return modelPromise } } },
    },
  }
  sandbox.window = sandbox
  const ctx = vm.createContext(sandbox)
  vm.runInContext(widget2Live2dSrc, ctx, { filename: widget2Live2dPath })
  vm.runInContext(moodfaceSrc, ctx, { filename: moodfacePath })
  let captured = null
  const origRegister = sandbox.__companionRegisterCore
  sandbox.__companionRegisterCore = (c) => { captured = c; return origRegister(c) }
  resolveModel()
  let waited = 0
  while ((!sandbox.__live2dReady || !sandbox.__companionMoodfaceMode) && waited < 1000) {
    await sleep(5)
    waited += 5
  }
  assert.equal(sandbox.__live2dReady, true, '假 PIXI 模型应完成加载（live2d2）')
  return { sandbox, model, coreModel, listeners, captured, timers, intervals, errors, ctx }
}

/** 迷你 React hooks 运行时 + 可编程 fetch：在 node:vm 中真实执行 SystemView 源码并渲染成普通节点树。
 *  只实现本页用到的 createElement/useState/useEffect；嵌套的 Card/Pill/Table 均为无状态组件。 */
async function renderSystemView(opts) {
  opts = opts || {}
  let hookIndex = 0
  const states = []
  let effects = []
  const effectDeps = []
  let tree = null
  let scheduled = false
  let view = null
  const requests = []
  const timers = []
  function requestRender() {
    if (scheduled) return
    scheduled = true
    queueMicrotask(function () { scheduled = false; flush() })
  }
  const react = {
    createElement: function (type, props) {
      const kids = Array.prototype.slice.call(arguments, 2)
      const p = Object.assign({}, props || {})
      if (kids.length === 1) p.children = kids[0]
      else if (kids.length > 1) p.children = kids
      return { type: type, props: p }
    },
    useState: function (initial) {
      const i = hookIndex++
      if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial
      const set = function (v) {
        const next = typeof v === 'function' ? v(states[i]) : v
        if (Object.is(next, states[i])) return
        states[i] = next
        requestRender()
      }
      return [states[i], set]
    },
    useEffect: function (fn, deps) {
      const i = hookIndex++
      effects.push({ i: i, fn: fn, deps: deps })
    },
  }
  function renderNode(node) {
    if (node == null || node === false || node === true) return null
    if (typeof node === 'string' || typeof node === 'number') return { tag: '#text', props: {}, children: [], text: String(node) }
    if (Array.isArray(node)) return node.map(renderNode).filter(Boolean)
    if (typeof node.type === 'function') return renderNode(node.type(node.props))
    const props = Object.assign({}, node.props || {})
    const rawKids = props.children
    delete props.children
    const children = []
    const push = (x) => {
      if (x == null || x === false || x === true) return
      if (Array.isArray(x)) { x.forEach(push); return }
      const r = renderNode(x)
      if (Array.isArray(r)) r.forEach((y) => y && children.push(y))
      else if (r) children.push(r)
    }
    push(rawKids)
    return { tag: node.type, props: props, children: children }
  }
  function flush() {
    hookIndex = 0
    effects = []
    const rendered = renderNode({ type: view.test.SystemView, props: {} })
    tree = { tag: '#root', props: {}, children: Array.isArray(rendered) ? rendered.filter(Boolean) : (rendered ? [rendered] : []) }
    const pending = effects.slice()
    for (const eff of pending) {
      const prev = effectDeps[eff.i]
      const changed = !prev || !eff.deps || prev.length !== eff.deps.length || eff.deps.some((d, idx) => !Object.is(d, prev[idx]))
      if (!changed) continue
      effectDeps[eff.i] = eff.deps ? eff.deps.slice() : null
      eff.fn()
    }
  }
  function textOf(node) {
    if (!node) return ''
    if (node.tag === '#text') return node.text
    return (node.children || []).map(textOf).filter(Boolean).join(' ')
  }
  function collect(node, out) {
    if (!node) return out
    if (node.tag && node.tag !== '#text') out.push(node)
    for (const c of node.children || []) collect(c, out)
    return out
  }
  const fetchImpl = opts.fetch || (async () => ({ ok: true, json: async () => ({ ok: true }) }))
  view = loadClient({
    react,
    fetch: async function (url, o) {
      requests.push(String(url))
      return fetchImpl(String(url), o)
    },
    setInterval: function (fn, ms) { timers.push({ fn, ms }); return timers.length },
    clearInterval: function () {},
  })
  flush()
  return {
    ...view,
    requests,
    timers,
    getTree: () => tree,
    getText: () => textOf(tree),
    nodes: () => collect(tree, []),
  }
}

async function waitUntil(pred, timeoutMs = 1500) {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) return false
    await sleep(2)
  }
  return true
}


test('client.js 静态：旧 Number(item.priority) || 3 与硬编码 motion(..., 0, 3) 均消失', () => {
  assert.equal(clientSrc.includes('Number(item.priority) || 3'), false, 'F-1：旧 || 3 必须移除')
  assert.equal(clientSrc.includes('model.motion(action, 0, 3)'), false, 'F-1：live2dDispatch 硬编码 3 必须移除')
  assert.ok(clientSrc.includes('Number.isFinite(Number(item.priority)) ? Number(item.priority) : 2'), 'motion 默认 2 且保留显式 0')
  assert.ok(clientSrc.includes('var pr = Number.isFinite(Number(priority)) ? Number(priority) : 2'), 'dispatch 同样默认 NORMAL=2 且保留 0')
  assert.ok(clientSrc.includes('live2dInvokeMotion(model, groupKey, 0, pr)'), 'dispatch 经统一拒绝记录路径（支持模型 motion 组名大小写不敏感匹配）')
  assert.ok(clientSrc.includes('__lysmorMotionRejected'), 'F-2：拒绝记录窗口存在')
  assert.ok(clientSrc.includes('动作被模型拒绝'), 'F-2：拒绝要有可见提示')
})

test('client.js VM：motion 缺省 priority=2、显式 0 保留、显式 3 保留', () => {
  const { test: t } = loadClient()
  const calls = []
  const model = { motion(group, index, priority) { calls.push({ group, index, priority }); return Promise.resolve(true) } }
  assert.equal(t.live2dCommand(model, { op: 'motion', group: 'idle', index: 1 }), 'motion')
  assert.equal(t.live2dCommand(model, { op: 'motion', group: 'happy', index: 0, priority: 0 }), 'motion')
  assert.equal(t.live2dCommand(model, { op: 'motion', group: 'sleepy', index: 2, priority: 3 }), 'motion')
  assert.deepEqual(calls[0], { group: 'idle', index: 1, priority: 2 })
  assert.equal(calls[1].priority, 0, 'priority:0 不得静默变 3')
  assert.equal(calls[1].group, 'happy')
  assert.equal(calls[2].priority, 3)
})

test('client.js VM：live2dDispatch 走默认 2，Promise resolve false 记入 __lysmorMotionRejected 并提示', async () => {
  const { sandbox, test: t } = loadClient()
  const notices = []
  t.HER_CTL.notice = (m) => notices.push(m)
  const calls = []
  const model = {
    internalModel: { motionManager: { definitions: { happy: {} } } },
    motion(group, index, priority) { calls.push({ group, index, priority }); return Promise.resolve(false) },
  }
  assert.equal(t.live2dDispatch(model, 'happy'), 'motion')
  await tick()
  assert.deepEqual(calls[0], { group: 'happy', index: 0, priority: 2 })
  const arr = sandbox.window.__lysmorMotionRejected
  assert.ok(Array.isArray(arr) && arr.length === 1)
  assert.equal(arr[0].group, 'happy')
  assert.equal(arr[0].index, 0)
  assert.equal(arr[0].priority, 2)
  assert.equal(arr[0].reason, 'motion-rejected')
  assert.equal(typeof arr[0].at, 'number')
  assert.ok(notices.some((m) => String(m).includes('动作被模型拒绝')), '模型拒绝要调用 markMsg 可见提示')
})

test('client.js VM：action 命令走 live2dDispatch，同样默认 2 且保留显式 0', () => {
  const { test: t } = loadClient()
  const calls = []
  const model = {
    internalModel: { motionManager: { definitions: { happy: {} } } },
    motion(group, index, priority) { calls.push({ group, index, priority }); return Promise.resolve(true) },
  }
  assert.equal(t.live2dCommand(model, { op: 'action', action: 'happy' }), 'motion')
  assert.equal(t.live2dCommand(model, { op: 'action', action: 'happy', priority: 0 }), 'motion')
  assert.equal(calls[0].priority, 2)
  assert.equal(calls[1].priority, 0)
})

test('client.js VM：motion Promise reject 记录原因（不静默吞掉）', async () => {
  const { sandbox, test: t } = loadClient()
  const notices = []
  t.HER_CTL.notice = (m) => notices.push(m)
  const model = { motion() { return Promise.reject(new Error('no such motion')) } }
  assert.equal(t.live2dCommand(model, { op: 'motion', group: 'idle', index: 4, priority: 0 }), 'motion')
  await tick()
  const arr = sandbox.window.__lysmorMotionRejected
  assert.equal(arr.length, 1)
  assert.equal(arr[0].group, 'idle')
  assert.equal(arr[0].index, 4)
  assert.equal(arr[0].priority, 0)
  assert.match(arr[0].reason, /no such motion/)
  assert.ok(Number.isFinite(arr[0].at))
  assert.ok(notices.length >= 1)
})

test('client.js VM：motion 同步 throw 记录 rejected 并返回 unknown（不吞）', () => {
  const { sandbox, test: t } = loadClient()
  const notices = []
  t.HER_CTL.notice = (m) => notices.push(m)
  const model = { motion() { throw new Error('boom') } }
  const ret = t.live2dCommand(model, { op: 'motion', group: 'angry', index: 1 })
  assert.equal(ret, 'unknown')
  const arr = sandbox.window.__lysmorMotionRejected
  assert.equal(arr.length, 1)
  assert.equal(arr[0].group, 'angry')
  assert.equal(arr[0].priority, 2)
  assert.match(arr[0].reason, /boom/)
  assert.ok(notices.some((m) => String(m).includes('动作被模型拒绝')))
})

test('client.js VM：__lysmorMotionRejected 最多保留 20 条（丢最旧留最新）', () => {
  const { sandbox, test: t } = loadClient()
  for (let i = 0; i < 25; i++) t.live2dRecordMotionRejected('g' + i, i, 2, 'rejected-' + i)
  const arr = sandbox.window.__lysmorMotionRejected
  assert.equal(arr.length, 20)
  assert.equal(arr[0].group, 'g5')
  assert.equal(arr[19].group, 'g24')
  assert.equal(arr[19].reason, 'rejected-24')
})

// ---------------- client.js：健康卡片 / 打点 / 通话线提示（§5.11-4 / S-17 / S-35） ----------------

test('client.js 静态：API 常量含 sysHealth/sysTimings + 设置页 fetch 健康与打点回落', () => {
  assert.ok(clientSrc.includes("sysHealth: '/__lysmor-companion/sys/health'"))
  assert.ok(clientSrc.includes("sysTimings: '/__lysmor-companion/sys/timings'"))
  assert.ok(clientSrc.includes("voiceTimings: '/__lysmor-companion/voice/timings'"))
  assert.ok(clientSrc.includes('fetchJson(API.sysHealth)'))
  assert.ok(clientSrc.includes('fetchJson(API.sysTimings)'))
  assert.ok(clientSrc.includes('fetchJson(API.voiceTimings)'), 'sys/timings 失败回落 /voice/timings')
  assert.ok(clientSrc.includes("outbox: '/__lysmor-companion/outbox'") && clientSrc.includes('fetchJson(API.outbox)'), 'held 计数从 /outbox 的 protocol.held 容错补齐（/sys/health 未内联时）')
  assert.ok(clientSrc.includes('setInterval(loadAll, 10000)'), '进入设置页拉取并每 10s 刷新')
  assert.ok(clientSrc.includes('健康状态不可用'), '健康接口失败必须明示不可用（不显示假绿）')
  assert.ok(clientSrc.includes("ok: 'ok'") && clientSrc.includes("degraded: 'warn'") && clientSrc.includes("failed: 'bad'") && clientSrc.includes("unknown: 'mute'"), '四态颜色映射')
})

test('client.js 静态：健康卡片展示四态文案、held.count/warn/reasons、failedFaces、skippedChecks、最近 5 条打点', () => {
  assert.ok(clientSrc.includes("var HEALTH_LABEL = { ok: '正常', degraded: '降级', failed: '失败', unknown: '未知' }"))
  assert.ok(clientSrc.includes('protocolVersion'))
  assert.ok(clientSrc.includes('held.count') || clientSrc.includes('heldCount'))
  assert.ok(clientSrc.includes('heldWarn') && clientSrc.includes('held.reasons'))
  assert.ok(clientSrc.includes('failedFaces'))
  assert.ok(clientSrc.includes('skippedChecks'))
  assert.ok(clientSrc.includes("cols: ['name', 'ms', 'at']"), '最近 5 条打点简表列 name/ms/at')
  assert.ok(clientSrc.includes('最近打点'))
  assert.ok(clientSrc.includes('未采集'))
  assert.ok(clientSrc.includes('arr.slice(-5)'), '只显示最近 5 条')
})

test('client.js VM：healthStatusOf 只接受四态；extractTimings 优先 recent（stage/ms/ts）取最近 5 条，无 recent 回退 stages.last', () => {
  const { test: t } = loadClient()
  for (const st of ['ok', 'degraded', 'failed', 'unknown']) assert.equal(t.healthStatusOf({ status: st }), st)
  assert.equal(t.healthStatusOf({ status: 'green' }), null)
  assert.equal(t.healthStatusOf(null), null)
  assert.equal(t.healthStatusOf({}), null)

  const recent = Array.from({ length: 10 }, (_, i) => ({ stage: 'stage-' + i, ms: i + 1, ts: 1700000000000 + i * 1000 }))
  const rows = t.extractTimings({ ok: true, recent, stages: { prestep: { last: 9 } } })
  assert.equal(rows.length, 5)
  assert.deepEqual(rows.map((r) => r.name), ['stage-5', 'stage-6', 'stage-7', 'stage-8', 'stage-9'], '最近 10 条里取最后 5 条（最新）')
  assert.equal(rows[4].ms, 10)
  assert.equal(rows[4].at, 1700000009000, 'at 保留 ts 原值，由 fmtClock 格式化为 HH:mm:ss')
  assert.equal(t.hasRecentTimings({ ok: true, recent }), true)

  const stages = t.extractTimings({ ok: true, recent: [], stages: { prestep: { last: 42, p50: 20 }, tts: { last: 7 } } })
  assert.equal(t.hasRecentTimings({ ok: true, stages: { prestep: { last: 42 } } }), false)
  assert.equal(stages.length, 2)
  assert.equal(stages[0].name, 'prestep')
  assert.equal(stages[0].ms, 42)
  assert.equal(stages[0].at, '', 'stages 回退没有样本时间戳')
  assert.equal(stages[1].ms, 7)
  const st = t.extractTimingStages({ ok: true, stages: { prestep: { n: 3, p50: 20, p95: 25, last: 42 }, tts: { n: 1, p50: 5, p95: 9, last: 7 } } })
  assert.equal(st.length, 2)
  assert.equal(st[0].name, 'prestep')
  assert.equal(st[1].name, 'tts')
  assert.equal(st[0].p50, 20)
  assert.equal(st[0].p95, 25)
  assert.equal(st[1].p95, 9)
  assert.equal(t.extractTimingStages({ ok: true, recent: [] }).length, 0)
  assert.equal(t.extractTimings(null).length, 0)
  assert.equal(t.extractTimings({ ok: true }).length, 0)
  const ts = new Date(2026, 11, 17, 9, 8, 7).getTime()
  assert.equal(t.fmtClock(ts), '09:08:07')
  assert.equal(t.fmtClock(Math.floor(ts / 1000)), '09:08:07', '秒级时间戳也能格式化')
  assert.equal(t.fmtClock(''), '—')
})

test('client.js 静态：全局通话 HUD 与 /call/state；旧 Talk 通话线提示已移除', () => {
  assert.ok(clientSrc.includes("callState: '/__lysmor-companion/call/state'"))
  assert.ok(clientSrc.includes("callStart: '/__lysmor-companion/call/start'"))
  assert.ok(clientSrc.includes('fetchJson(API.callState)'))
  assert.ok(clientSrc.includes('HerCallHUD'))
  assert.ok(clientSrc.includes('data-lysmor-call-hud'))
  assert.equal(clientSrc.includes('通话线不可用'), false)
  assert.equal(clientSrc.includes('HER_UI.talkUnavailable'), false)
})

test('client.js VM：talkStateUnavailable 对失败/降级/探针失败为 true，对未启用/正常为 false', () => {
  const { test: t } = loadClient()
  assert.equal(t.talkStateUnavailable(null), true)
  assert.equal(t.talkStateUnavailable({ ok: false, error: 'x' }), true)
  assert.equal(t.talkStateUnavailable({ ok: true, unavailable: true }), true)
  assert.equal(t.talkStateUnavailable({ ok: true, degraded: true }), true)
  assert.equal(t.talkStateUnavailable({ ok: true, enabled: true, carrier: 'O4', fallback: true, probes: { checks: [{ id: 'capability', ok: false }] } }), true, '已启用但探针失败退回 O4 → 不可用')
  assert.equal(t.talkStateUnavailable({ ok: true, enabled: true, carrier: 'O1', fallback: false, probes: { checks: [{ id: 'capability', ok: true }] } }), false)
  assert.equal(t.talkStateUnavailable({ ok: true, enabled: false, carrier: 'O4', fallback: true, probes: { checks: [{ id: 'capability', ok: false }] } }), false, 'talk 未启用不算通话线故障')
})

// ---------------- client.js VM 渲染 SystemView：健康卡片 / 打点表 / Pill data-* 透传 / loading 态 ----------------

function baseSystemFetch(overrides) {
  const ts = new Date(2026, 11, 17, 9, 8, 7).getTime()
  const recent = Array.from({ length: 7 }, (_, i) => ({ stage: 's' + i, ms: (i + 1) * 10, ts: ts + i * 1000 }))
  const map = {
    studio: { ok: true, services: [], hub: {}, fish: {}, live2d: {}, paths: {} },
    config: { ok: true, config: {}, meta: { sections: [] } },
    sysHealth: { ok: true, status: 'degraded', protocolVersion: 3, protocol: { held: { count: 2, warn: true, reasons: ['version', 'http-5xx'] } }, failedFaces: ['memory'], skippedChecks: ['voice: disabled'], warnings: ['degraded: voice'] },
    sysTimings: { ok: true, recent, stages: { prestep: { n: 7, p50: 21, p95: 65, last: 70 }, tts: { n: 2, p50: 5, p95: 9, last: 8 } } },
  }
  if (overrides) Object.assign(map, overrides)
  return async function (url) {
    if (url.endsWith('/studio?view=system')) return { ok: true, json: async () => map.studio }
    if (url.endsWith('/config')) return { ok: true, json: async () => map.config }
    if (url.endsWith('/sys/health')) { if (map.sysHealth === 'reject') throw new Error('gateway down'); return { ok: true, json: async () => map.sysHealth } }
    if (url.endsWith('/sys/timings')) { if (map.sysTimings === 'reject') throw new Error('sys timings down'); return { ok: true, json: async () => map.sysTimings } }
    if (url.endsWith('/voice/timings')) return { ok: true, json: async () => map.voiceTimings || { ok: true } }
    if (url.endsWith('/outbox')) return { ok: true, json: async () => map.outbox || { ok: true } }
    return { ok: true, json: async () => ({ ok: true }) }
  }
}

test('client.js VM 渲染 SystemView：健康卡片展示四态/held/failedFaces/skippedChecks，data-health-status 经 Pill 透传到 DOM', async () => {
  const page = await renderSystemView({ fetch: baseSystemFetch() })
  assert.ok(await waitUntil(() => page.getText().includes('degraded')), '健康响应后应渲染 degraded')
  const text = page.getText()
  assert.ok(text.includes('degraded · 降级'))
  assert.ok(text.includes('protocolVersion 3'))
  assert.ok(text.includes('held：2 条') && text.includes('warn=true') && text.includes('version；http-5xx'), 'held count/warn/reasons')
  assert.ok(text.includes('failedFaces：memory'))
  assert.ok(text.includes('skippedChecks：voice: disabled'))
  assert.ok(text.includes('warnings：degraded: voice'))
  assert.ok(page.requests.includes('/__lysmor-companion/sys/health'))
  assert.ok(page.requests.includes('/__lysmor-companion/sys/timings'))
  assert.equal(page.requests.includes('/__lysmor-companion/outbox'), false, '内联 protocol.held 时不再二次请求 /outbox')
  assert.ok(page.timers.some((t) => t.ms === 10000), '进入设置页后每 10s 刷新')
  const badge = page.nodes().find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-health-status'))
  assert.ok(badge, 'Pill 必须把 data-health-status 透传到根元素（不是仅作为 prop 丢弃）')
  assert.equal(badge.tag, 'span')
  assert.equal(badge.props['data-health-status'], 'degraded')
  assert.ok(String(badge.props.className).includes('warn'), 'degraded → warn tone')
  assert.ok(nodeText(badge).includes('degraded · 降级'))
})

test('client.js VM 渲染 SystemView：四态徽章颜色 tone 与文案逐一对应（ok/degraded/failed/unknown）', async () => {
  const cases = [['ok', 'ok', '正常'], ['degraded', 'warn', '降级'], ['failed', 'bad', '失败'], ['unknown', 'mute', '未知']]
  for (const [status, tone, label] of cases) {
    const fetch = baseSystemFetch({
      sysHealth: { ok: true, status, protocolVersion: 3, protocol: { held: { count: 0, warn: false, reasons: [] } }, failedFaces: [], skippedChecks: [], warnings: [] },
    })
    const page = await renderSystemView({ fetch })
    assert.ok(await waitUntil(() => page.getText().includes(status + ' · ' + label)), '应渲染 ' + status)
    const badge = page.nodes().find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-health-status'))
    assert.ok(badge)
    assert.equal(badge.props['data-health-status'], status)
    assert.ok(String(badge.props.className).includes('lx-pill ' + tone), status + ' 的 tone 应为 ' + tone)
  }
})

test('client.js VM 渲染 SystemView：健康请求未返回时显示「检查中…」，不短暂误报「健康状态不可用」', async () => {
  let releaseHealth = null
  let healthRequested = false
  const healthGate = new Promise((resolve) => { releaseHealth = resolve })
  const base = baseSystemFetch()
  const fetch = async function (url) {
    if (url.endsWith('/sys/health')) {
      healthRequested = true
      const hd = await healthGate
      return { ok: true, json: async () => hd }
    }
    if (url.endsWith('/sys/timings')) return { ok: true, json: async () => ({ ok: true, recent: [], stages: {} }) }
    return base(url)
  }
  const page = await renderSystemView({ fetch })
  assert.ok(await waitUntil(() => healthRequested), '应已发起 /sys/health')
  const loadingText = page.getText()
  assert.ok(loadingText.includes('检查中…'), 'loading 时应显示检查中…')
  assert.equal(loadingText.includes('健康状态不可用'), false, 'loading 时不得显示健康状态不可用')
  const badge = page.nodes().find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-health-status'))
  assert.equal(badge.props['data-health-status'], 'checking')
  assert.ok(nodeText(badge).includes('检查中…'))
  releaseHealth({ ok: true, status: 'ok', protocolVersion: 3, protocol: { held: { count: 0, warn: false, reasons: [] } }, failedFaces: [], skippedChecks: [], warnings: [] })
  assert.ok(await waitUntil(() => page.getText().includes('ok · 正常')), '健康返回后切换为真实状态')
  const okBadge = page.nodes().find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-health-status'))
  assert.equal(okBadge.props['data-health-status'], 'ok')
})

test('client.js VM 渲染 SystemView：健康失败/非法状态显示「健康状态不可用」，不显示假绿也不拉 /outbox', async () => {
  const modes = [
    ['reject', 'reject'],
    ['非法状态', { ok: true, status: 'green' }],
    ['ok:false', { ok: false, error: 'health service down' }],
  ]
  for (const [label, sysHealth] of modes) {
    let outboxCalled = false
    const base = baseSystemFetch({ sysHealth: sysHealth === 'reject' ? 'reject' : sysHealth })
    const fetch = async function (url) {
      if (url.endsWith('/outbox')) outboxCalled = true
      return base(url)
    }
    const page = await renderSystemView({ fetch })
    assert.ok(await waitUntil(() => page.getText().includes('健康状态不可用')), label + ' 应显示健康状态不可用')
    assert.equal(page.getText().includes('ok · 正常'), false, label + ' 不得显示假绿')
    assert.equal(outboxCalled, false, label + ' 失败时不请求 /outbox')
    const badge = page.nodes().find((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-health-status'))
    assert.equal(badge.props['data-health-status'], 'unavailable')
    assert.ok(String(badge.props.className).includes('mute'))
    assert.ok(nodeText(badge).includes('不可用'))
  }
})

test('client.js VM 渲染 SystemView：recent 最近 5 条（stage/ms/HH:mm:ss ts）+ stages p50/p95；无 recent 回退「阶段打点」；sys 失败回落 /voice/timings', async () => {
  const ts = new Date(2026, 11, 17, 9, 8, 7).getTime()
  const page = await renderSystemView({ fetch: baseSystemFetch() })
  assert.ok(await waitUntil(() => page.getText().includes('最近打点（/sys/timings，最近 5 条）')))
  const text = page.getText()
  const cells = page.nodes().filter((n) => n.tag === 'td').map(nodeText)
  // recent 7 条取后 5 条 s2..s6，ms 30..70，ts 09:08:09..09:08:13（本地时区由同一 Date 构造）
  assert.deepEqual(cells.slice(0, 15), ['s2', '30', '09:08:09', 's3', '40', '09:08:10', 's4', '50', '09:08:11', 's5', '60', '09:08:12', 's6', '70', '09:08:13'])
  assert.ok(text.includes('阶段延迟 p50 / p95'), '同时显示 stages 的 p50/p95')
  assert.ok(cells.includes('prestep') && cells.includes('21') && cells.includes('65'), 'prestep p50/p95')
  assert.ok(cells.includes('tts') && cells.includes('5') && cells.includes('9'), 'tts p50/p95')

  const noRecent = baseSystemFetch({ sysTimings: { ok: true, recent: [], stages: { prestep: { n: 2, p50: 20, p95: 30, last: 42 }, tts: { n: 1, p50: 5, p95: 9, last: 7 } } } })
  const pageB = await renderSystemView({ fetch: noRecent })
  assert.ok(await waitUntil(() => pageB.getText().includes('阶段打点（/sys/timings）') && pageB.getText().includes('prestep')), '无 recent 时应回退阶段打点并显示 stage 数据')
  const textB = pageB.getText()
  assert.equal(textB.includes('最近 5 条'), false, '无 recent 时标题不得写最近 5 条')
  const cellsB = pageB.nodes().filter((n) => n.tag === 'td').map(nodeText)
  assert.ok(cellsB.includes('42') && cellsB.includes('7'), '回退 stages.last')
  assert.ok(cellsB.includes('prestep') && cellsB.includes('20') && cellsB.includes('30'), '无 recent 时仍显示 p50/p95')

  const voiceRecent = [{ stage: 'tts', ms: 11, ts }]
  const fallbackFetch = baseSystemFetch({ sysTimings: 'reject', voiceTimings: { ok: true, recent: voiceRecent, stages: { tts: { n: 1, p50: 10, p95: 12, last: 11 } } } })
  const pageC = await renderSystemView({ fetch: fallbackFetch })
  assert.ok(await waitUntil(() => pageC.getText().includes('最近打点（/voice/timings 回落，最近 5 条）')), 'sys/timings 失败回落 /voice/timings')
  assert.ok(pageC.requests.includes('/__lysmor-companion/voice/timings'))
  const cellsC = pageC.nodes().filter((n) => n.tag === 'td').map(nodeText)
  assert.ok(cellsC.includes('tts') && cellsC.includes('11') && cellsC.includes('09:08:07'))
})

// ---------------- 视频页 live2d.js + moodface.js（F-3 / F-4 / S-33/S-34） ----------------

test('视频 live2d.js 静态：传带 beforeModelUpdate/on 的适配器（保留 coreModel），不再传裸 coreModel', () => {
  assert.ok(videoLive2dSrc.includes('function __lysmorCompanionCoreAdapter(model, coreModel)'))
  assert.ok(videoLive2dSrc.includes('window.__companionRegisterCore?.(__lysmorCompanionCoreAdapter(model, core))'))
  assert.equal(videoLive2dSrc.includes('window.__companionRegisterCore?.(core)'), false, '不得再传裸 coreModel')
  assert.ok(videoLive2dSrc.includes('beforeModelUpdate(fn)'))
  assert.ok(videoLive2dSrc.includes("im.on('beforeModelUpdate', fn)"))
  assert.ok(videoLive2dSrc.includes('on(event, fn)'))
  assert.ok(videoLive2dSrc.includes('coreModel,'), '适配器保留旧 coreModel 字段')
  assert.ok(videoLive2dSrc.includes('const adapter'))
  assert.ok(videoLive2dSrc.includes("if (!im || typeof im.on !== 'function') return coreModel"), 'internalModel.on 不可用回退旧 coreModel → moodface static')
})

test('视频 live2d.js + moodface VM：真实页进入 hook 模式，适配器保留 coreModel 且钩子按口型→表情→眨眼→look 写入', async () => {
  const { sandbox, coreModel, listeners, captured, errors } = await runVideoPage({ withOn: true })
  assert.equal(sandbox.__companionMoodfaceMode, 'hook', '有 internalModel.on 时必须进入 hook 模式')
  assert.equal(errors.length, 0, '页面脚本不应报错：' + JSON.stringify(errors))
  assert.ok(captured && typeof captured.beforeModelUpdate === 'function' && typeof captured.on === 'function')
  assert.equal(captured.coreModel, coreModel, '保留旧字段 coreModel 兼容')
  assert.equal(typeof captured.setParameterValueById, 'function')
  assert.equal(typeof captured.getParameterValueById, 'function', 'Proxy 透传 coreModel 其余方法')
  assert.equal(captured.on('notBeforeModelUpdate', () => {}), false)
  assert.equal(captured.beforeModelUpdate(null), false)
  assert.equal(listeners.beforeModelUpdate.length, 1, 'beforeModelUpdate 注册到 internalModel EventEmitter')
  const hook = listeners.beforeModelUpdate[0]

  sandbox.__companionLevel = 0.4
  sandbox.__companionLookParams = { ParamEyeBallX: 0.4, ParamEyeBallY: -0.2 }
  sandbox.__companionSetExpression('exp04_blush')
  coreModel.writes.length = 0
  hook()
  const writes = coreModel.writes
  const first = (pred) => writes.findIndex(pred)
  const mouth = first(([k]) => k === 'ParamMouthOpenY')
  const expr = first(([k, v]) => k === 'PARAM_EXP4' && v === 1)
  const blink = first(([k]) => k === 'ParamEyeLOpen')
  const look = first(([k]) => k === 'ParamEyeBallX')
  for (const [label, idx] of Object.entries({ mouth, expr, blink, look })) assert.ok(idx >= 0, label + ' 参数应被钩子写入')
  assert.ok(mouth < expr && expr < blink && blink < look, '写入顺序必须是 mouth→expression→blink→look')
  assert.ok(near(writes[mouth][1], 0.88))
  assert.equal(writes[look][1], 0.4)
  assert.ok(writes.some(([k]) => k === 'ParamAngleX') === false, '钩子不应写头角度（ticker 的无关参数）')
  assert.equal(captured.getParameterValueById('ParamMouthOpenY'), 0)
})

test('视频 live2d.js + moodface VM：internalModel.on 不可用 → 传旧 coreModel，moodface static 回退不崩', async () => {
  const { sandbox, coreModel, captured, errors } = await runVideoPage({ withOn: false })
  assert.equal(sandbox.__companionMoodfaceMode, 'static')
  assert.equal(errors.length, 0)
  assert.equal(captured, coreModel, '无 on 时原样传旧 coreModel')
  assert.ok(coreModel.writes.length > 0)
  assert.ok(coreModel.writes.every(([k]) => k.startsWith('PARAM_EXP')), 'static 回退只写表情参数')
})

test('视频 live2d.js ticker 协调：hook 模式下不再写 ParamMouthOpenY/look 眼参数；static 下仍写口型', async () => {
  const hookRun = await runVideoPage({ withOn: true })
  assert.equal(typeof hookRun.sandbox.__tickerCb, 'function', 'ticker 回调应被注册')
  hookRun.sandbox.__companionLookParams = { ParamEyeBallX: 0.4 }
  hookRun.coreModel.writes.length = 0
  hookRun.sandbox.__tickerCb()
  const hookWrites = hookRun.coreModel.writes
  assert.equal(hookWrites.some(([k]) => k === 'ParamMouthOpenY'), false, 'hook 模式 ticker 不再写口型（交给钩子顺序写）')
  assert.equal(hookWrites.some(([k]) => k === 'ParamEyeBallX' || k === 'ParamEyeBallY'), false, 'moodface 提供 look 参数时眼球交给钩子')
  assert.ok(hookWrites.some(([k]) => k === 'ParamAngleX'), '头部角度仍由 ticker 驱动')
  assert.ok(hookWrites.some(([k]) => k === 'ParamBreath'))
  delete hookRun.sandbox.__companionLookParams
  hookRun.coreModel.writes.length = 0
  hookRun.sandbox.__tickerCb()
  assert.equal(hookRun.coreModel.writes.some(([k]) => k === 'ParamEyeBallX'), true, '无外部 look 层时 ticker 保留视线跟鼠标')
  assert.equal(hookRun.coreModel.writes.some(([k]) => k === 'ParamMouthOpenY'), false)

  const staticRun = await runVideoPage({ withOn: false })
  staticRun.sandbox.__companionLevel = 0.3
  staticRun.coreModel.writes.length = 0
  staticRun.sandbox.__tickerCb()
  assert.ok(staticRun.coreModel.writes.some(([k]) => k === 'ParamMouthOpenY'), 'static 模式口型仍由 ticker 驱动')
  assert.ok(staticRun.coreModel.writes.some(([k]) => k === 'ParamEyeBallX'))
})

test('moodface F-4 / I-1：真实 /api/mood 返回的 exp* want 在钩子中按情绪声明抑制 look（exp08_worry/exp06_xx/exp05_oo/exp08_chestnut=blend，其余 none）', async () => {
  assert.equal(EXPRESSION_PRESETS.sad.overrideLook, 'blend')
  assert.equal(EXPRESSION_PRESETS.happy.overrideLook, 'none')
  const expNames = ['exp01_mouth', 'exp02_three_mouth', 'exp02_grit', 'exp03_dark', 'exp04_blush', 'exp05_oo', 'exp05_brackets', 'exp06_xx', 'exp07_drool', 'exp08_omouth', 'exp08_worry', 'exp08_chestnut']
  for (const name of expNames) assert.ok(moodfaceSrc.includes('EXPR_OVERRIDES.' + name + ' = Object.freeze('), 'moodface 必须为真实表情名声明 override：' + name)
  const { sandbox, coreModel, listeners } = await runVideoPage({ withOn: true })
  const hook = listeners.beforeModelUpdate[0]
  sandbox.__companionLookParams = { ParamEyeBallX: 0.4 }
  // 真实轮询路径：fetch /api/mood → tick() → want = s.expression（exp*）→ paint → hook
  await pollWant(sandbox, 'exp08_worry')
  assert.equal(sandbox.__companionExpression(), 'exp08_worry', 'want 来自后端真实 expression 字段')
  coreModel.writes.length = 0
  hook()
  const worryLook = coreModel.writes.filter(([k]) => k === 'ParamEyeBallX').pop()
  assert.ok(worryLook, 'exp08_worry 应写 look 参数')
  assert.ok(near(worryLook[1], 0.2), 'exp08_worry → low/sad overrideLook=blend，0.4*0.5=0.2（不是旧 0.4）')
  assert.ok(coreModel.writes.some(([k, v]) => k === 'PARAM_EXP7' && v === -1), 'exp08_worry 表情参数照写')
  assert.ok(coreModel.writes.some(([k]) => k === 'ParamEyeLOpen'), 'overrideEye=none 时眨眼参数正常写出')
  const expected = {
    exp02_three_mouth: 0.4, exp02_grit: 0.4, exp03_dark: 0.4, exp04_blush: 0.4,
    exp05_oo: 0.2, exp05_brackets: 0.4, exp06_xx: 0.2, exp07_drool: 0.4,
    exp08_omouth: 0.4, exp08_worry: 0.2, exp08_chestnut: 0.2,
  }
  for (const [expr, wantLook] of Object.entries(expected)) {
    await pollWant(sandbox, expr)
    assert.equal(sandbox.__companionExpression(), expr)
    coreModel.writes.length = 0
    hook()
    const lk = coreModel.writes.filter(([k]) => k === 'ParamEyeBallX').pop()
    assert.ok(lk, expr + ' 应写 look')
    assert.ok(near(lk[1], wantLook), expr + ' look 应为 ' + wantLook + '（实际 ' + lk[1] + '）')
    assert.ok(coreModel.writes.some(([k]) => k === 'ParamEyeLOpen'), expr + ' overrideEye=none 时眨眼仍写出')
  }
  // 旧情绪别名保留给手动命令路径（不是真实轮询的 want）
  sandbox.__companionSetExpression('sad')
  coreModel.writes.length = 0
  hook()
  const sadLook = coreModel.writes.filter(([k]) => k === 'ParamEyeBallX').pop()
  assert.ok(sadLook && near(sadLook[1], 0.2), '情绪别名 sad 仍按 blend 抑制')
})

test('陪玩窗口 live2d2.js 静态：同样传 beforeModelUpdate/on 适配器（保留 coreModel 字段），不再传裸 coreModel', () => {
  assert.ok(widget2Live2dSrc.includes('function __lysmorCompanionCoreAdapter(model, coreModel)'))
  assert.ok(widget2Live2dSrc.includes('window.__companionRegisterCore?.(__lysmorCompanionCoreAdapter(model, core))'))
  assert.equal(widget2Live2dSrc.includes('window.__companionRegisterCore?.(core)'), false, 'widget2 不得再传裸 coreModel')
  assert.ok(widget2Live2dSrc.includes('beforeModelUpdate(fn)'))
  assert.ok(widget2Live2dSrc.includes("im.on('beforeModelUpdate', fn)"))
  assert.ok(widget2Live2dSrc.includes('on(event, fn)'))
  assert.ok(widget2Live2dSrc.includes('coreModel,'))
  assert.ok(widget2Live2dSrc.includes("if (!im || typeof im.on !== 'function') return coreModel"), 'internalModel.on 不可用回退旧 coreModel → moodface static')
  assert.ok(widget2Live2dSrc.includes('__companionMoodfaceMode'), 'ticker 需按 moodface 模式协调双写')
  assert.ok(widget2Live2dSrc.includes('__companionLookParams'))
})

test('陪玩窗口 live2d2.js + moodface VM：internalModel.on 可用进入 hook 模式并按序写参数；不可用回退 static 不崩', async () => {
  const run = await runWidget2Page({ withOn: true })
  const { sandbox, coreModel, listeners, captured, errors } = run
  assert.equal(sandbox.__companionMoodfaceMode, 'hook', 'live2d2 有 internalModel.on 时必须进入 hook 模式')
  assert.equal(errors.length, 0, '脚本不应报错：' + JSON.stringify(errors))
  assert.ok(captured && typeof captured.beforeModelUpdate === 'function' && typeof captured.on === 'function')
  assert.equal(captured.coreModel, coreModel, '保留旧字段 coreModel 兼容')
  assert.equal(captured.on('notBeforeModelUpdate', () => {}), false)
  assert.equal(captured.beforeModelUpdate(null), false)
  assert.equal(listeners.beforeModelUpdate.length, 1)
  const hook = listeners.beforeModelUpdate[0]
  sandbox.__companionLevel = 0.4
  sandbox.__companionLookParams = { ParamEyeBallX: 0.4, ParamEyeBallY: -0.2 }
  sandbox.__companionSetExpression('exp04_blush')
  coreModel.writes.length = 0
  hook()
  const writes = coreModel.writes
  const first = (pred) => writes.findIndex(pred)
  const mouth = first(([k]) => k === 'ParamMouthOpenY')
  const expr = first(([k, v]) => k === 'PARAM_EXP4' && v === 1)
  const blink = first(([k]) => k === 'ParamEyeLOpen')
  const look = first(([k]) => k === 'ParamEyeBallX')
  for (const [label, idx] of Object.entries({ mouth, expr, blink, look })) assert.ok(idx >= 0, label + ' 参数应被钩子写入')
  assert.ok(mouth < expr && expr < blink && blink < look, 'widget2 钩子写入顺序 mouth→expression→blink→look')
  assert.ok(near(writes[mouth][1], 0.88))
  assert.equal(writes[look][1], 0.4)
  assert.equal(captured.getParameterValueById('ParamMouthOpenY'), 0)

  const staticRun = await runWidget2Page({ withOn: false })
  assert.equal(staticRun.sandbox.__companionMoodfaceMode, 'static')
  assert.equal(staticRun.errors.length, 0)
  assert.equal(staticRun.captured, staticRun.coreModel, '无 on 时原样传旧 coreModel')
  assert.ok(staticRun.coreModel.writes.length > 0)
  assert.ok(staticRun.coreModel.writes.every(([k]) => k.startsWith('PARAM_EXP')), 'static 回退只写表情参数')
})

test('陪玩窗口 live2d2.js ticker 协调：hook 模式不双写口型/眼球；static 下仍写口型与眼球', async () => {
  const hookRun = await runWidget2Page({ withOn: true })
  assert.equal(typeof hookRun.sandbox.__tickerCb, 'function', 'ticker 回调应被注册')
  hookRun.sandbox.__companionLookParams = { ParamEyeBallX: 0.4 }
  hookRun.sandbox.__companionLevel = 0.4
  hookRun.coreModel.writes.length = 0
  hookRun.sandbox.__tickerCb()
  const hookWrites = hookRun.coreModel.writes
  assert.equal(hookWrites.some(([k]) => k === 'ParamMouthOpenY'), false, 'hook 模式 ticker 不写口型（交给 moodface 钩子）')
  assert.equal(hookWrites.some(([k]) => k === 'ParamEyeBallX' || k === 'ParamEyeBallY'), false, 'moodface 提供 look 层时眼球交给钩子')
  assert.ok(hookWrites.some(([k]) => k === 'ParamAngleX'), '头部角度仍由 ticker 驱动')
  assert.ok(hookWrites.some(([k]) => k === 'ParamBreath'))
  delete hookRun.sandbox.__companionLookParams
  hookRun.coreModel.writes.length = 0
  hookRun.sandbox.__tickerCb()
  assert.ok(hookRun.coreModel.writes.some(([k]) => k === 'ParamEyeBallX'), '无外部 look 层时 ticker 保留视线')
  assert.equal(hookRun.coreModel.writes.some(([k]) => k === 'ParamMouthOpenY'), false, 'hook 模式始终不写口型')

  const staticRun = await runWidget2Page({ withOn: false })
  staticRun.sandbox.__companionLevel = 0.3
  staticRun.coreModel.writes.length = 0
  staticRun.sandbox.__tickerCb()
  assert.ok(staticRun.coreModel.writes.some(([k]) => k === 'ParamMouthOpenY'), 'static 模式口型仍由 ticker 驱动')
  assert.ok(staticRun.coreModel.writes.some(([k]) => k === 'ParamEyeBallX'))
})
