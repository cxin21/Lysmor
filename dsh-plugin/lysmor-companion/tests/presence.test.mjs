/** M4-4a 形象与表情：presence 纯模块 + live2d priority 默认 2 + moodface 钩子/静态回退。
 * 覆盖 §5.9 第 1-4 条、S-32/S-33，以及 S-33 负控（错标 overrideEye=block 必须变红）。 */
import test from 'node:test'
import assert, { AssertionError } from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { PRIORITY, PRIORITY_NAME, normalizePriority, toMotionCall, recordMotionResult } from '../src/presence/motion.js'
import { FRAME_ORDER, EXPRESSION_PRESETS, EMOTION_PRESETS, resolveOverride, applyExpressionHook } from '../src/presence/expression.js'
import { opennessAt, createLipsync } from '../src/presence/lipsync.js'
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

test('live2d.normalizeCommand(op=motion)：priority 默认 2，0 保留，越界夹紧，返回对象含 priority', () => {
  const dflt = normalizeCommand({ op: 'motion', group: 'idle', index: 0 })
  assert.equal(dflt.ok, true)
  assert.equal(dflt.item.priority, 2)
  assert.equal('priority' in dflt.item, true)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 0 }).item.priority, 0)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 1 }).item.priority, 1)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 3 }).item.priority, 3)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 99 }).item.priority, 3)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: -1 }).item.priority, 0)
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

// ---------------- expression（§5.9 第 2/3 条 / S-33） ----------------

test('expression：FRAME_ORDER 固定为口型→表情→眨眼→look 且冻结', () => {
  assert.deepEqual([...FRAME_ORDER], ['mouth', 'expression', 'blink', 'look'])
  assert.equal(Object.isFrozen(FRAME_ORDER), true)
})

test('expression：preset 表含 happy/calm/sad/low/sleepy/tired，声明合法 params 与 override 策略', () => {
  for (const name of ['happy', 'calm', 'sad', 'low', 'sleepy', 'tired']) {
    assert.ok(EXPRESSION_PRESETS[name], '缺少 preset：' + name)
  }
  assert.equal(EMOTION_PRESETS, EXPRESSION_PRESETS)
  for (const [name, preset] of Object.entries(EXPRESSION_PRESETS)) {
    assert.equal(typeof preset.params, 'object', name + '.params')
    for (const key of Object.keys(preset.params)) assert.match(key, /^PARAM_EXP[2-8]$/, name + ' 参数应在 PARAM_EXP2..8')
    for (const field of ['overrideMouth', 'overrideEye', 'overrideLook']) {
      assert.ok(['none', 'block', 'blend'].includes(preset[field]), name + '.' + field + ' 非法')
    }
  }
  assert.equal(EXPRESSION_PRESETS.happy.overrideEye, 'none', 'S-33 负控基准：happy 的 overrideEye 应为 none')
})

test('expression：resolveOverride 缺省 none、非法值回落 none、block/blend 保留', () => {
  assert.deepEqual(resolveOverride({}), { mouth: 'none', eye: 'none', look: 'none' })
  assert.deepEqual(resolveOverride(undefined), { mouth: 'none', eye: 'none', look: 'none' })
  assert.deepEqual(resolveOverride({ overrideMouth: 'block', overrideEye: 'blend', overrideLook: 'bogus' }), { mouth: 'block', eye: 'blend', look: 'none' })
  assert.deepEqual(resolveOverride(EXPRESSION_PRESETS.happy), { mouth: 'none', eye: 'none', look: 'none' })
  assert.deepEqual(resolveOverride('sad'), { mouth: 'none', eye: 'none', look: 'blend' })
})

test('expression：applyExpressionHook 按 FRAME_ORDER 合成，后面的层覆盖同名参数', () => {
  const layers = {
    mouth: { ParamMouthOpenY: 0.8, ParamMouthForm: 0.1 },
    expression: { PARAM_EXP2: 1 },
    blink: { ParamEyeLOpen: 0.3, ParamMouthForm: 0.2 },
    look: { ParamEyeBallX: 0.5, ParamMouthForm: 0.9 },
  }
  const out = applyExpressionHook(layers, EXPRESSION_PRESETS.happy)
  assert.equal(out.ParamMouthOpenY, 0.8)
  assert.equal(out.PARAM_EXP2, 1)
  assert.equal(out.PARAM_EXP4, 1)
  assert.equal(out.PARAM_EXP5, -1)
  assert.equal(out.ParamEyeLOpen, 0.3)
  assert.equal(out.ParamEyeBallX, 0.5)
  assert.equal(out.ParamMouthForm, 0.9, 'look 层最后写，应覆盖 mouth/expression/blink')
  const ordered = applyExpressionHook({
    look: { ParamOrderProbe: 4 }, blink: { ParamOrderProbe: 3 },
    expression: { ParamOrderProbe: 2 }, mouth: { ParamOrderProbe: 1 },
  }, {})
  assert.equal(ordered.ParamOrderProbe, 4)
})

test('expression：applyExpressionHook 支持数组层且仍按 FRAME_ORDER 合成', () => {
  const layers = [
    { name: 'look', params: { ParamOrderProbe: 4 } },
    { name: 'blink', params: { ParamOrderProbe: 3 } },
    { name: 'mouth', params: { ParamOrderProbe: 1 } },
    { name: 'expression', params: { ParamOrderProbe: 2 } },
  ]
  assert.equal(applyExpressionHook(layers, {}).ParamOrderProbe, 4)
  const partial = applyExpressionHook(layers.slice(0, 2), {})
  assert.equal(partial.ParamOrderProbe, 4)
  assert.equal(applyExpressionHook([{ kind: 'blink', params: { ParamOrderProbe: 3 } }], {}).ParamOrderProbe, 3)
})

test('expression：overrideMouth=block 完全抑制口型层，blend 按 amount 乘 (1-amount)', () => {
  const layers = { mouth: { ParamMouthOpenY: 0.8, ParamMouthForm: 0.4 } }
  const none = applyExpressionHook(layers, { params: {}, overrideMouth: 'none' })
  assert.equal(none.ParamMouthOpenY, 0.8)
  const blocked = applyExpressionHook(layers, { params: {}, overrideMouth: 'block' })
  assert.equal(blocked.ParamMouthOpenY, 0)
  assert.equal(blocked.ParamMouthForm, 0)
  const blended = applyExpressionHook(layers, { params: {}, overrideMouth: 'blend' })
  assert.ok(near(blended.ParamMouthOpenY, 0.4))
  const custom = applyExpressionHook(layers, { params: {}, overrideMouth: 'blend', amount: 0.25 })
  assert.ok(near(custom.ParamMouthOpenY, 0.6))
  const blockedAmount = applyExpressionHook(layers, { params: {}, overrideMouth: 'block', amount: 0.5 })
  assert.equal(blockedAmount.ParamMouthOpenY, 0, 'block 固定完全抑制（不受 blend 的 preset.amount 影响）')
})

test('expression：overrideLook=block/blend 抑制 look 层；多处 amount 用 1-Σamount 乘法', () => {
  const layers = {
    expression: { params: {}, overrideLook: 'blend', amount: 0.25 },
    look: { ParamEyeBallX: 0.8 },
  }
  const preset = { params: {}, overrideLook: 'blend', amount: 0.5 }
  const out = applyExpressionHook(layers, preset)
  assert.ok(near(out.ParamEyeBallX, 0.8 * 0.25), '1 - (0.5 + 0.25) = 0.25')
  const blocked = applyExpressionHook({ look: { ParamEyeBallX: 0.8 } }, { params: {}, overrideLook: 'block' })
  assert.equal(blocked.ParamEyeBallX, 0)
  const clamped = applyExpressionHook({ look: { ParamEyeBallX: 0.8 } }, { params: {}, overrideLook: 'block', amount: 2 })
  assert.equal(clamped.ParamEyeBallX, 0)
})

test('expression：S-33 负控——错标 overrideEye=block 会抑制眨眼参数（红），正确 none 不抑制（绿）', () => {
  const layers = { blink: { ParamEyeLOpen: 0.75, ParamEyeROpen: 0.75 } }
  const happy = EXPRESSION_PRESETS.happy
  assert.equal(happy.overrideEye, 'none')
  const green = applyExpressionHook(layers, happy)
  assert.equal(green.ParamEyeLOpen, 0.75, '正确标 none 时眨眼不被抑制')
  assert.equal(green.ParamEyeROpen, 0.75)
  const mislabeled = { ...happy, overrideEye: 'block' }
  const red = applyExpressionHook(layers, mislabeled)
  assert.equal(red.ParamEyeLOpen, 0, '错标 block 后眨眼参数被抑制')
  assert.equal(red.ParamEyeROpen, 0)
  assert.throws(
    () => assert.equal(red.ParamEyeLOpen, 0.75, '眨眼不应被抑制'),
    (err) => err instanceof AssertionError,
    '把 overrideEye 错标为 block 时，「眨眼不被抑制」的断言必须失败（负控红）'
  )
  const blended = applyExpressionHook(layers, { ...happy, overrideEye: 'blend' })
  assert.ok(near(blended.ParamEyeLOpen, 0.375))
})

test('expression：applyExpressionHook 是纯函数，不修改 layers/preset/result 入参', () => {
  const layers = {
    mouth: { ParamMouthOpenY: 0.8 },
    blink: { params: { ParamEyeLOpen: 0.5 }, weight: 0.5 },
    look: { ParamEyeBallX: 0.3 },
  }
  const preset = { params: { PARAM_EXP4: 1 }, overrideMouth: 'block', overrideEye: 'none', overrideLook: 'blend', amount: 0.5 }
  const layersSnapshot = structuredClone(layers)
  const presetSnapshot = structuredClone(preset)
  Object.freeze(layers.mouth); Object.freeze(layers.blink.params); Object.freeze(layers.blink); Object.freeze(layers.look); Object.freeze(layers)
  Object.freeze(preset.params); Object.freeze(preset)
  const out = applyExpressionHook(layers, preset)
  assert.deepEqual(structuredClone(layers), layersSnapshot)
  assert.deepEqual(structuredClone(preset), presetSnapshot)
  assert.notEqual(out, layers)
  assert.equal(out.ParamMouthOpenY, 0)
  assert.ok(near(out.ParamEyeLOpen, 0.25))
  assert.ok(near(out.ParamEyeBallX, 0.15))
  const out2 = applyExpressionHook(layers, preset)
  assert.notEqual(out, out2)
  assert.deepEqual(out, out2)
})

// ---------------- lipsync（§5.9 第 4 条） ----------------

test('lipsync：opennessAt 边界 elapsed<=0 / 结束 / 非法时长为 0', () => {
  assert.equal(opennessAt({ elapsedMs: 0, durationMs: 1000, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: -50, durationMs: 1000, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 1000, durationMs: 1000, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 1200, durationMs: 1000, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 100, durationMs: 0, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 100, durationMs: -1, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: NaN, durationMs: 1000, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 100, durationMs: NaN, level: 0.8 }), 0)
  assert.equal(opennessAt({ elapsedMs: 100, durationMs: 1000, level: 0 }), 0)
  assert.equal(opennessAt(), 0)
})

test('lipsync：opennessAt 中间随 level/gain 变化并夹紧 0..1', () => {
  const mid = { elapsedMs: 500, durationMs: 1000 }
  assert.equal(opennessAt({ ...mid, level: 0.5 }), 0.5)
  assert.equal(opennessAt({ ...mid, level: 0.2 }), 0.2)
  assert.equal(opennessAt({ ...mid, level: 0.5, gain: 2 }), 1)
  assert.equal(opennessAt({ ...mid, level: 0.5, gain: 0.5 }), 0.25)
  assert.equal(opennessAt({ ...mid, level: 0.5, gain: 0 }), 0)
  assert.equal(opennessAt({ ...mid, level: 1.4 }), 1)
  assert.equal(opennessAt({ ...mid, level: -0.2 }), 0)
  assert.notEqual(opennessAt({ ...mid, level: 0.2 }), opennessAt({ ...mid, level: 0.7 }))
})

test('lipsync：opennessAt 纯函数确定性，envelope 与 text 兜底也确定性生效', () => {
  const a = { elapsedMs: 250, durationMs: 1000, level: 0.6, gain: 0.8, envelope: [0, 0.5, 1] }
  const b = { elapsedMs: 250, durationMs: 1000, level: 0.6, gain: 0.8, envelope: [0, 0.5, 1] }
  assert.equal(opennessAt(a), opennessAt(b))
  assert.ok(opennessAt(a) > 0)
  const envSample = opennessAt({ elapsedMs: 500, durationMs: 1000, level: 0.8, envelope: [0, 1, 0] })
  assert.equal(envSample, 0.8)
  const withLowEnv = opennessAt({ elapsedMs: 500, durationMs: 1000, level: 0.8, envelope: [0.25, 0.25] })
  assert.equal(withLowEnv, 0.2)
  const text1 = opennessAt({ elapsedMs: 200, durationMs: 1000, text: '你好呀今天也要开心' })
  const text2 = opennessAt({ elapsedMs: 200, durationMs: 1000, text: '你好呀今天也要开心' })
  assert.equal(text1, text2)
  assert.ok(text1 > 0 && text1 <= 1)
  assert.equal(opennessAt({ elapsedMs: 1000, durationMs: 1000, text: '结尾' }), 0)
  assert.equal(opennessAt({ elapsedMs: 200, durationMs: 1000, text: '   ' }), 0)
})

test('lipsync：createLipsync({gain}) sample 随 level/gain 变化，结束归零，同参数确定性', () => {
  const l1 = createLipsync({ gain: 1 })
  const l2 = createLipsync({ gain: 0.5 })
  assert.equal(l1.sample({ elapsedMs: 0, durationMs: 1000, level: 0.8 }), 0)
  const a = l1.sample({ elapsedMs: 250, durationMs: 1000, level: 0.8 })
  assert.equal(a, 0.8)
  assert.equal(l2.sample({ elapsedMs: 250, durationMs: 1000, level: 0.8 }), 0.4)
  assert.equal(l1.sample({ elapsedMs: 300, durationMs: 1000, level: 0.4 }), 0.4)
  assert.notEqual(l1.sample({ elapsedMs: 350, durationMs: 1000, level: 0.9 }), 0.4)
  assert.equal(l1.sample({ elapsedMs: 1000, durationMs: 1000, level: 0.9 }), 0)
  assert.equal(l1.sample({ elapsedMs: 1500, durationMs: 1000, level: 0.9 }), 0)
})

test('lipsync：createLipsync 单调时钟拒绝回拨旧样本，reset 后可重新开始', () => {
  const l = createLipsync()
  assert.equal(l.sample({ elapsedMs: 200, durationMs: 1000, level: 0.9 }), 0.9)
  assert.equal(l.sample({ elapsedMs: 100, durationMs: 1000, level: 0.9 }), 0, '时间回拨的旧样本不得重新张嘴')
  assert.equal(l.sample({ elapsedMs: 300, durationMs: 1000, level: 0.5 }), 0.5)
  l.reset()
  assert.equal(l.sample({ elapsedMs: 100, durationMs: 1000, level: 0.5 }), 0.5, 'reset 后时钟从头开始')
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
