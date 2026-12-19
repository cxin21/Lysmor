/** M4-4a 形象与表情：presence/motion 纯模块 + live2d priority 默认 2 + moodface 钩子/静态回退。
 * 覆盖 §5.9 第 1-3 条、S-32。E15：已删除死模块 presence/expression.js、presence/lipsync.js 及仅测死码的用例。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { PRIORITY, PRIORITY_NAME, normalizePriority, toMotionCall, recordMotionResult } from '../src/presence/motion.js'
import { normalizeCommand } from '../src/live2d.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const moodfacePath = path.resolve(here, '../../../code/video/static/live2d/moodface.js')
const moodfaceSrc = fs.readFileSync(moodfacePath, 'utf8')
const live2dSrc = fs.readFileSync(path.join(here, '../src/live2d.js'), 'utf8')
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps

function loadMoodface() {
  const timers = []
  const intervals = []
  const sandbox = {
    location: { search: '?vivid=0', port: '8003', hostname: '127.0.0.1' },
    document: { hidden: true },
    URLSearchParams,
    fetch: async () => { throw new Error('offline') },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length },
    clearTimeout: () => {},
    setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length },
    performance: { now: () => 0 },
  }
  sandbox.window = sandbox
  vm.runInNewContext(moodfaceSrc, sandbox, { filename: moodfacePath })
  return { sandbox, timers, intervals }
}

// ---------------- motion（§5.9 第 1 条 / S-32） ----------------

test('motion：PRIORITY 与 PRIORITY_NAME 映射固定且冻结', () => {
  assert.deepEqual(PRIORITY, { IDLE: 1, NORMAL: 2, FORCE: 3 })
  assert.deepEqual(PRIORITY_NAME, { 1: 'IDLE', 2: 'NORMAL', 3: 'FORCE' })
  assert.equal(Object.isFrozen(PRIORITY), true)
  assert.equal(Object.isFrozen(PRIORITY_NAME), true)
})

test('motion：normalizePriority 缺省/非数字回落到 NORMAL=2（不再 || 3）', () => {
  assert.equal(normalizePriority(undefined), 2)
  assert.equal(normalizePriority(null), 2)
  assert.equal(normalizePriority(NaN), 2)
  assert.equal(normalizePriority('2'), 2)
  assert.equal(normalizePriority('abc'), 2)
  assert.equal(normalizePriority({}), 2)
  assert.equal(normalizePriority(Infinity), 2)
  assert.equal(normalizePriority(-Infinity), 2)
  assert.equal(normalizePriority(undefined, 0), 0)
  assert.equal(normalizePriority('bad', 1), 1)
})

test('motion：normalizePriority 保留 0/1/2/3，越界夹紧，小数截断', () => {
  for (const v of [0, 1, 2, 3]) assert.equal(normalizePriority(v), v)
  assert.equal(normalizePriority(-1), 0)
  assert.equal(normalizePriority(-0.9), 0)
  assert.equal(normalizePriority(4), 3)
  assert.equal(normalizePriority(99), 3)
  assert.equal(normalizePriority(2.9), 2)
  assert.equal(normalizePriority(3.9), 3)
  assert.equal(Object.is(normalizePriority(-0), 0), true)
})

test('motion：toMotionCall 输出 {group,index,priority}，priority 默认 2 且保留 0', () => {
  assert.deepEqual(toMotionCall({ group: 'idle', index: 2 }), { group: 'idle', index: 2, priority: 2 })
  assert.deepEqual(toMotionCall({ group: ' happy ', index: 1, priority: 0 }), { group: 'happy', index: 1, priority: 0 })
  assert.deepEqual(toMotionCall({ priority: 3 }), { group: 'idle', index: 0, priority: 3 })
  assert.deepEqual(toMotionCall({ group: '', index: -5, priority: 'x' }), { group: 'idle', index: 0, priority: 2 })
  assert.deepEqual(toMotionCall(null), { group: 'idle', index: 0, priority: 2 })
})

test('live2d.normalizeCommand(op=motion)：priority 默认 2，0 拒绝，越界夹紧，返回对象含 priority', () => {
  const dflt = normalizeCommand({ op: 'motion', group: 'idle', index: 0 })
  assert.equal(dflt.ok, true)
  assert.equal(dflt.item.priority, 2)
  assert.equal('priority' in dflt.item, true)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 0 }).ok, false)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 1 }).item.priority, 1)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 3 }).item.priority, 3)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 99 }).item.priority, 3)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: -1 }).ok, false)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 'nope' }).item.priority, 2)
})

test('live2d.js 源码使用 normalizePriority 且不再保留旧的 priority 默认 3 夹紧', () => {
  assert.ok(live2dSrc.includes("import { normalizePriority } from './presence/motion.js'"))
  assert.ok(live2dSrc.includes('const priority = normalizePriority(b.priority)'))
  assert.equal(live2dSrc.includes('clampInt(b.priority, 1, 3, 3)'), false)
})

test('motion：recordMotionResult 成功不写日志；resolve false 转成可见 rejected 并写日志', () => {
  const logs = []
  const ok = recordMotionResult(true, { log: (e) => logs.push(e) })
  assert.deepEqual(ok, { ok: true, rejected: false })
  assert.equal(logs.length, 0)
  const bad = recordMotionResult(false, { log: (e) => logs.push(e), op: 'motion' })
  assert.deepEqual(bad, { ok: false, rejected: true, reason: 'motion-rejected' })
  assert.equal(logs.length, 1)
  assert.equal(logs[0].rejected, true)
  assert.equal(logs[0].reason, 'motion-rejected')
  assert.equal(logs[0].op, 'motion')
})

test('motion：recordMotionResult 处理 Promise resolve false / reject / throw（同步与异步）', async () => {
  const logs = []
  const log = (e) => logs.push(e)
  const resolvedFalse = await recordMotionResult(Promise.resolve(false), log)
  assert.deepEqual(resolvedFalse, { ok: false, rejected: true, reason: 'motion-rejected' })
  const rejected = await recordMotionResult(Promise.reject(new Error('no such motion')), { log })
  assert.deepEqual(rejected, { ok: false, rejected: true, reason: 'no such motion' })
  const thrownSync = recordMotionResult(() => { throw new Error('boom') }, { log })
  assert.deepEqual(thrownSync, { ok: false, rejected: true, reason: 'boom' })
  const thrownAsync = await recordMotionResult(() => Promise.reject(new Error('async boom')), { log })
  assert.deepEqual(thrownAsync, { ok: false, rejected: true, reason: 'async boom' })
  const errValue = recordMotionResult(new Error('passed error'), { log })
  assert.deepEqual(errValue, { ok: false, rejected: true, reason: 'passed error' })
  assert.equal(logs.length, 5)
  assert.ok(logs.every((e) => e.ok === false && e.rejected === true && typeof e.reason === 'string'))
  const logger = { warns: [], warn(...args) { this.warns.push(args) } }
  recordMotionResult(false, { logger })
  assert.equal(logger.warns.length, 1)
})

// ---------------- moodface（§5.9 第 2/3 条 / S-33） ----------------

test('moodface 静态：不再含 setInterval(paint) / 600ms 回零，文件头写明依据 §5.9', () => {
  assert.equal(moodfaceSrc.includes('setInterval(paint'), false)
  assert.equal(/setInterval\s*\(\s*(?:\(\)\s*=>\s*)?paint/.test(moodfaceSrc), false)
  assert.equal(/setInterval\s*\([^)]*600/.test(moodfaceSrc), false)
  assert.ok(moodfaceSrc.includes('§5.9'))
  assert.ok(moodfaceSrc.includes('S-33'))
  assert.ok(moodfaceSrc.includes('setInterval(tick, POLL_MS)'), '仅保留情绪轮询')
})

test('moodface 静态：含 beforeModelUpdate 注册逻辑、FRAME_ORDER 顺序与钩子不可用静态分支', () => {
  assert.ok(moodfaceSrc.includes('beforeModelUpdate'))
  assert.ok(moodfaceSrc.includes('registerBeforeModelUpdate'))
  assert.ok(moodfaceSrc.includes('tryAttachHook'))
  assert.ok(moodfaceSrc.includes('paintStatic'))
  assert.ok(moodfaceSrc.includes("__companionMoodfaceMode = hooked ? 'hook' : 'static'"))
  assert.ok(moodfaceSrc.includes("const FRAME_ORDER = ['mouth', 'expression', 'blink', 'look']"))
  const orderLine = moodfaceSrc.split('\n').find((l) => l.includes('const FRAME_ORDER')) || ''
  const iMouth = orderLine.indexOf('mouth'); const iExpr = orderLine.indexOf('expression')
  const iBlink = orderLine.indexOf('blink'); const iLook = orderLine.indexOf('look')
  assert.ok(iMouth >= 0 && iMouth < iExpr && iExpr < iBlink && iBlink < iLook)
  assert.ok(moodfaceSrc.includes('function paintStatic'), '回退静态表情写入函数存在')
})

test('moodface 静态：保留 __companionFlashExpression/__companionShowExpression 等对外函数', () => {
  for (const api of [
    '__companionFlashExpression', '__companionShowExpression', '__companionRegisterCore',
    '__companionSetExpression', '__companionExpression', '__companionRefreshMood',
  ]) assert.ok(moodfaceSrc.includes(api), '缺少对外 API：' + api)
  assert.ok(moodfaceSrc.includes('window.__companionLockExpression'))
  assert.ok(moodfaceSrc.includes('window.__companionMood = s'))
})

test('moodface 运行时：有 beforeModelUpdate 注册 API 时挂钩子并按口型→表情→眨眼→look 写参数', () => {
  const { sandbox, intervals } = loadMoodface()
  const writes = []
  const core = {
    hook: null,
    beforeModelUpdate(fn) { this.hook = fn },
    setParameterValueById(key, value) { writes.push([key, value]) },
  }
  sandbox.__companionRegisterCore(core)
  assert.equal(sandbox.__companionMoodfaceMode, 'hook')
  assert.equal(typeof core.hook, 'function')
  sandbox.__companionLevel = 0.4
  sandbox.__companionSetExpression('exp04_blush')
  sandbox.__companionLookParams = { ParamEyeBallX: 0.4, ParamEyeBallY: -0.2 }
  writes.length = 0
  core.hook()
  const first = (pred) => writes.findIndex(pred)
  const mouth = first(([k]) => k === 'ParamMouthOpenY')
  const expr = first(([k, v]) => k === 'PARAM_EXP4' && v === 1)
  const blink = first(([k]) => k === 'ParamEyeLOpen')
  const look = first(([k]) => k === 'ParamEyeBallX')
  for (const [label, idx] of Object.entries({ mouth, expr, blink, look })) assert.ok(idx >= 0, label + ' 参数应被写入')
  assert.ok(mouth < expr && expr < blink && blink < look, '写入顺序必须是 mouth→expression→blink→look')
  assert.ok(near(writes[mouth][1], 0.88))
  assert.ok(writes[blink][1] >= 0.06 && writes[blink][1] <= 1)
  assert.equal(writes[look][1], 0.4)
  assert.ok(writes.some(([k, v]) => k === 'ParamEyeROpen' && v >= 0.06 && v <= 1))
  assert.ok(intervals.every((iv) => iv.ms !== 600), '不得注册 600ms 回零定时器')
})

test('moodface 运行时：core.on(beforeModelUpdate) 的 EventEmitter 形状也可挂钩子', () => {
  const { sandbox } = loadMoodface()
  const handlers = []
  const writes = []
  const core = {
    on(event, fn) { handlers.push([event, fn]) },
    setParameterValueById(key, value) { writes.push([key, value]) },
  }
  sandbox.__companionRegisterCore(core)
  assert.equal(sandbox.__companionMoodfaceMode, 'hook')
  assert.equal(handlers.length, 1)
  assert.equal(handlers[0][0], 'beforeModelUpdate')
  writes.length = 0
  sandbox.__companionSetExpression('exp05_oo')
  handlers[0][1]()
  assert.ok(writes.some(([k, v]) => k === 'PARAM_EXP5' && v === 1))
  assert.ok(writes.some(([k]) => k === 'ParamMouthOpenY'))
})

test('moodface 运行时：旧 core 无钩子时走静态表情——只写一次、不周期清写、不加 600ms 定时器', () => {
  const { sandbox, intervals, timers } = loadMoodface()
  const intervalsAtLoad = intervals.length
  const timersAtLoad = timers.length
  const writes = []
  const core = { setParameterValueById(key, value) { writes.push([key, value]) } }
  sandbox.__companionRegisterCore(core)
  assert.equal(sandbox.__companionMoodfaceMode, 'static')
  assert.ok(writes.length > 0)
  assert.ok(writes.every(([k]) => k.startsWith('PARAM_EXP')), '静态回退只写表情参数')
  assert.equal(intervals.length, intervalsAtLoad, '注册旧 core 不得新增周期定时器')
  assert.equal(timers.length, timersAtLoad, '注册旧 core 不得新增定时器')
  assert.ok(intervals.every((iv) => iv.ms !== 600))
  const before = writes.length
  sandbox.__companionSetExpression('exp04_blush')
  assert.ok(writes.length > before, '换表情时静态写一次')
  assert.equal(writes.filter(([k, v]) => k === 'PARAM_EXP4' && v === 1).length, 1)
  assert.equal(intervals.length, intervalsAtLoad)
  assert.equal(timers.length, timersAtLoad)
})

test('moodface 运行时：flash/show/setExpression 对外语义保持（want 与恢复）', () => {
  const { sandbox, timers } = loadMoodface()
  const writes = []
  sandbox.__companionRegisterCore({ setParameterValueById(k, v) { writes.push([k, v]) } })
  assert.equal(sandbox.__companionSetExpression('exp04_blush'), 'exp04_blush')
  assert.equal(sandbox.__companionExpression(), 'exp04_blush')
  const timersBeforeFlash = timers.length
  sandbox.__companionFlashExpression('exp05_oo', 50)
  assert.equal(sandbox.__companionExpression(), 'exp05_oo')
  assert.equal(timers.length, timersBeforeFlash + 1)
  assert.ok(writes.some(([k, v]) => k === 'PARAM_EXP5' && v === 1))
  timers[timers.length - 1].fn()
  assert.equal(sandbox.__companionExpression(), 'exp04_blush')
  sandbox.__companionShowExpression('exp08_omouth', 100)
  assert.equal(sandbox.__companionExpression(), 'exp08_omouth')
  assert.equal(sandbox.__companionLockExpression, true)
  assert.ok(writes.some(([k, v]) => k === 'PARAM_EXP8' && v === 1))
  timers[timers.length - 1].fn()
  assert.equal(sandbox.__companionLockExpression, false)
})
