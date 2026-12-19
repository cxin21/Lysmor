/** 共享纯 clip mixer（E8/E16）：Node createClipMixer 单源、loop/steal/fade/restore/事件一次性/过期、seen 裁剪、cancel 空参、口型文案。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  compileMotionProgram, createClipMixer, sampleMotionClip, sampleClip,
  DEFAULT_STAGE, DEFAULT_CAMERA, STAGE_RANGES, CAMERA_RANGES,
} from '../src/live2d-motion.js'
import {
  createClipMixer as coreCreateClipMixer, sampleMotionClip as coreSampleMotionClip,
  MIXER_DEFAULT_TTL_MS, MIXER_STEAL_FADE_MS, MIXER_MAX_SEEN, MIXER_SEQ_RETENTION_MS,
} from '../src/live2d-mixer-core.js'

const CATALOG = {
  controls: [
    { id: 'ParamAngleZ', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamArmRA', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamMouthForm', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamMouthOpenY', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'tts' },
    { id: 'ParamMouthAux', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'tts' },
  ],
  excluded: [],
  gestureGroups: [],
  capabilities: { freeClip: true },
}

function approx(actual, expected, eps = 1e-9, msg = '') {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${msg} 非有限数：${actual}`)
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} 期望 ${expected}，实际 ${actual}`)
}

function track(control, blend, keys) { return { control, blend, keys } }

function program(patch = {}) {
  return {
    schemaVersion: 1,
    name: 'mixer测试',
    durationMs: 1000,
    loop: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    priority: 2,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
    ...patch,
  }
}

function mk(patch = {}) {
  const res = compileMotionProgram(program(patch), CATALOG)
  assert.equal(res.ok, true, '测试程序必须编译成功：' + JSON.stringify(res))
  return res.clip
}

test('单源：live2d-motion 的 createClipMixer/sampleMotionClip 与共享 core 为同一函数绑定，旧常量/API 保留', () => {
  assert.equal(createClipMixer, coreCreateClipMixer)
  assert.equal(sampleMotionClip, coreSampleMotionClip)
  assert.equal(sampleClip, sampleMotionClip)
  assert.equal(DEFAULT_STAGE.x, 0); assert.equal(DEFAULT_CAMERA.zoom, 1)
  assert.deepEqual(STAGE_RANGES.scale, [0.6, 1.6]); assert.deepEqual(CAMERA_RANGES.zoom, [0.6, 2.2])
  assert.equal(MIXER_DEFAULT_TTL_MS, 15000)
  assert.equal(MIXER_STEAL_FADE_MS, 120)
  assert.ok(MIXER_MAX_SEEN >= 256)
  assert.ok(MIXER_SEQ_RETENTION_MS >= MIXER_DEFAULT_TTL_MS)
})

test('共享 mixer：fadeIn/fadeOut 线性包络，到结尾权重归零恢复基线并返回 completed 生命周期', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const clip = mk({ fadeInMs: 200, fadeOutMs: 200 })
  const r = mixer.push(clip, { seq: 'fade', source: 'llm', turn: 3, step: 4 })
  assert.equal(r.ok, true); assert.equal(r.blocked, false)
  // t=100ms: u=.1 → v=.16 → target=4.8；w=min(100/200,(1000-100)/200)=.5 → 2.4
  let s = mixer.sample(1100, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 2.4)
  assert.equal(s.lifecycle, undefined)
  // t=950ms: u=.95 → v=.08 → target=2.4；w=(1000-950)/200=.25 → 0.6
  s = mixer.sample(1950, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 0.6)
  assert.equal(s.lifecycle, undefined)
  // t=1000ms: finished → w=0 → 回到 base；完成帧仍返回最终 base 参数（客户端写入后恢复基线）并清理
  s = mixer.sample(2000, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 0)
  assert.equal(mixer.size(), 0)
  assert.equal(s.lifecycle.length, 1)
  assert.equal(s.lifecycle[0].type, 'completed')
  assert.equal(s.lifecycle[0].seq, 'fade')
  assert.equal(s.lifecycle[0].source, 'llm')
  assert.equal(s.lifecycle[0].turn, 3); assert.equal(s.lifecycle[0].step, 4)
  assert.equal(s.lifecycle[0].latencyMs, 1000)
})

test('共享 mixer：stage/camera 非 restore 结束停在最终 to；restore:true 回 push 基线；无 clip 不再触碰舞台', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const baseStageSnap = { x: 0.3, y: 0.1, scale: 1.05 }
  const baseCamSnap = { preset: 'bust', zoom: 1.05, x: 0.2, y: 0.1 }
  const tracks = {
    stageTracks: [
      { property: 'x', from: -0.8, to: -0.2, start: 0, end: 1, easing: 'linear' },
      { property: 'scale', from: 0.9, to: 1.1, start: 0, end: 1, easing: 'linear' },
    ],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  }
  // restore:true
  mixer.push(mk({ ...tracks, restore: true }), { seq: 'restore', baseStage: baseStageSnap, baseCamera: baseCamSnap })
  let s = mixer.sample(1500, { ParamAngleZ: 0 }, { stage: { ...baseStageSnap }, camera: { ...baseCamSnap } })
  assert.equal(s.stageTouched, true); assert.equal(s.cameraTouched, true)
  approx(s.stage.x, -0.5); approx(s.stage.scale, 1.0); approx(s.stage.y, 0.1)
  approx(s.camera.zoom, 1.1); approx(s.camera.x, 0.2); approx(s.camera.y, 0.1); assert.equal(s.camera.preset, 'bust')
  s = mixer.sample(2000, { ParamAngleZ: 0 }, { stage: { x: -0.5, y: 0.1, scale: 1.0 }, camera: { preset: 'bust', zoom: 1.1, x: 0.2, y: 0.1 } })
  approx(s.stage.x, 0.3); approx(s.stage.scale, 1.05); approx(s.stage.y, 0.1)
  approx(s.camera.zoom, 1.05); approx(s.camera.x, 0.2); approx(s.camera.y, 0.1)
  assert.equal(s.lifecycle[0].type, 'completed')
  assert.equal(mixer.size(), 0)

  // restore:false（默认）：结束帧取最终 to，保持最终态
  mixer.clear(); now = 3000
  mixer.push(mk({ ...tracks, restore: false }), { seq: 'final', baseStage: baseStageSnap, baseCamera: baseCamSnap })
  s = mixer.sample(3500, { ParamAngleZ: 0 }, { stage: { ...baseStageSnap }, camera: { ...baseCamSnap } })
  approx(s.stage.x, -0.5); approx(s.stage.scale, 1.0); approx(s.camera.zoom, 1.1)
  s = mixer.sample(4000, { ParamAngleZ: 0 }, { stage: { x: -0.5, y: 0.1, scale: 1.0 }, camera: { preset: 'bust', zoom: 1.1, x: 0.2, y: 0.1 } })
  approx(s.stage.x, -0.2); approx(s.stage.scale, 1.1); approx(s.stage.y, 0.1)
  approx(s.camera.zoom, 1.2); approx(s.camera.x, 0.2); approx(s.camera.y, 0.1)
  assert.equal(s.stageTouched, true); assert.equal(s.cameraTouched, true)
  assert.equal(s.lifecycle[0].type, 'completed'); assert.equal(mixer.size(), 0)
  // 之后无活跃 clip：不再声明触碰舞台/镜头
  const after = mixer.sample(4100, { ParamAngleZ: 0 }, { stage: { x: -0.2, y: 0.1, scale: 1.1 }, camera: { preset: 'bust', zoom: 1.2, x: 0.2, y: 0.1 } })
  assert.equal(after.stageTouched, undefined); assert.equal(after.cameraTouched, undefined)
  approx(after.stage.x, -0.2); approx(after.camera.zoom, 1.2, 1e-9, '应用层据 touched 标志保留最终态')
})

test('共享 mixer：loop:true 按周期回绕且不提前 completed；TTL 到期返回 expired 并清理', () => {
  let now = 5000
  const mixer = createClipMixer({ clock: () => now })
  const r = mixer.push(mk({ loop: true }), { seq: 'loop', ttlMs: 2500, source: 'director' })
  assert.equal(r.ok, true)
  let s = mixer.sample(5250, {})
  approx(s.params.ParamAngleZ, 12) // u=.25 → v=.4 → 12
  s = mixer.sample(5500, {}); approx(s.params.ParamAngleZ, 24)
  s = mixer.sample(6500, {}); approx(s.params.ParamAngleZ, 24) // cycle 1, local=500
  assert.equal(s.lifecycle, undefined, '循环中不得提前 completed')
  s = mixer.sample(7000, {}); approx(s.params.ParamAngleZ, 0) // cycle 2, local=0
  assert.equal(mixer.size(), 1)
  assert.equal(mixer.list()[0].loop, true)
  s = mixer.sample(7500, { ParamAngleZ: 3 }) // now == startAt + ttlMs
  assert.deepEqual(s.params, {})
  assert.equal(s.lifecycle.length, 1)
  assert.equal(s.lifecycle[0].type, 'expired'); assert.equal(s.lifecycle[0].seq, 'loop'); assert.equal(s.lifecycle[0].source, 'director')
  assert.equal(mixer.size(), 0)
})

test('共享 mixer：loop 事件每个周期至多一次（回绕时补齐上周期尾部和下一周期头部），非 loop 整个生命周期只触发一次', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const loopEv = mk({ loop: true, events: [{ at: 0.5, op: 'expression', name: 'mid' }, { at: 0.95, op: 'expression', name: 'tail' }] })
  mixer.push(loopEv, { seq: 'loopEv', ttlMs: 2500 })
  const seen = []
  const times = [1100, 1600, 1600, 1900, 2050, 2200, 2600, 2700]
  for (const t of times) {
    const s = mixer.sample(t, {})
    for (const ev of s.events) seen.push(ev.name)
  }
  // cycle0: 1600 跨过 .5(mid)；1900 到 u=.9 时 tail(.95) 尚未到；
  // 2050 已回绕到 cycle1 local=.05 → 补齐上周期尾部 (.9,1] 发 tail，新周期头部 [0,.05] 无；2600 cycle1 local=.6 → mid 第二次。
  assert.deepEqual(seen, ['mid', 'tail', 'mid'])
  assert.equal(mixer.size(), 1) // 循环条目仍在（TTL 2500 到 3500 才过期）

  mixer.clear(); now = 5000
  const once = mk({ events: [{ at: 0.2, op: 'expression', name: 'once' }, { at: 0.8, op: 'expression', name: 'late' }] })
  mixer.push(once, { seq: 'once' })
  const fired = []
  for (const t of [5100, 5300, 5300, 5400, 5900, 6000, 6100]) {
    const s = mixer.sample(t, {})
    for (const ev of s.events) fired.push(ev.name)
  }
  assert.deepEqual(fired, ['once', 'late'], '非 loop 每个事件只触发一次，重复采样/结束帧不重发')
  assert.equal(mixer.size(), 0)
})

test('共享 mixer：steal 淡出（新 clip priority>=旧且冲突）——旧 clip 120ms 内权重衰减，结束返回 cancelled/superseded 且无残留', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const oldClip = mk({ durationMs: 2000, priority: 2 })
  const newClip = mk({ durationMs: 1000, priority: 3 })
  mixer.push(oldClip, { seq: 'old', ttlMs: 10000, source: 'director' })
  now = 1500
  let s = mixer.sample(1500, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 12) // old dur=2000：elapsed=500 → u=.25 → v=.4 → 12

  const pr = mixer.push(newClip, { seq: 'new', ttlMs: 10000, source: 'llm', turn: 9, step: 2 })
  assert.equal(pr.ok, true); assert.equal(pr.blocked, false)
  assert.equal(mixer.size(), 2)
  assert.equal(mixer.list().find((e) => e.seq === 'old').stealAt, 1500)

  // steal+60ms：old elapsed=560 u=.28 → v=.448 → target 13.44；旧权重 .5 → 6.72；新 elapsed=60 u=.06 → target 2.88；additive → 9.6
  now = 1560
  s = mixer.sample(1560, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 9.6, 1e-9, 'steal 淡出中间值')
  assert.equal(s.lifecycle, undefined)
  // steal+119ms：old target=14.856，旧权重 1/120 → 0.1238；新 target=5.712 → 5.8358
  now = 1619
  s = mixer.sample(1619, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 5.8358, 1e-6, '淡出末段')
  assert.equal(s.lifecycle, undefined)
  // steal+120ms：旧 clip ws=0 输出基线后移除并回 cancelled
  now = 1620
  s = mixer.sample(1620, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 5.76, 1e-9)
  assert.equal(s.lifecycle.length, 1)
  assert.equal(s.lifecycle[0].type, 'cancelled'); assert.equal(s.lifecycle[0].seq, 'old')
  assert.equal(s.lifecycle[0].reason, 'superseded'); assert.equal(s.lifecycle[0].source, 'director')
  assert.equal(mixer.size(), 1)
  // 新 clip 自然结束：completed；之后旧 clip 不再出现/不残留
  now = 2500
  s = mixer.sample(2500, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 0)
  assert.equal(s.lifecycle.length, 1); assert.equal(s.lifecycle[0].type, 'completed'); assert.equal(s.lifecycle[0].seq, 'new')
  assert.equal(s.lifecycle[0].turn, 9); assert.equal(s.lifecycle[0].step, 2); assert.equal(s.lifecycle[0].latencyMs, 1000)
  assert.equal(mixer.size(), 0)
  now = 2600
  s = mixer.sample(2600, { ParamAngleZ: 7 })
  assert.deepEqual(s.params, {})
  assert.equal(s.lifecycle, undefined)
})

test('共享 mixer：同优先级新 clip 抢占旧 clip；低优先级后推不抢高优先级且按 priority 低→高叠加', () => {
  let now = 3000
  const mixer = createClipMixer({ clock: () => now })
  const a = mk({ priority: 2, tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.2], [1, 0]])] })
  const b = mk({ priority: 2, tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.6], [1, 0]])] })
  mixer.push(a, { seq: 'a' })
  mixer.push(b, { seq: 'b' }) // b priority 2 >= a 2 且同 control → a stolen
  assert.equal(mixer.list().find((e) => e.seq === 'a').stealing, true)
  now = 3120
  let s = mixer.sample(3120, {})
  assert.equal(s.lifecycle.length, 1); assert.equal(s.lifecycle[0].type, 'cancelled'); assert.equal(s.lifecycle[0].seq, 'a')
  approx(s.params.ParamAngleZ, 4.32, 1e-9, '只剩 b：u=.12 → v=.144 → 4.32')
  assert.equal(mixer.size(), 1)

  // 低优先级后推：旧高优先级不被 steal，sampling 仍按优先级低→高叠加
  mixer.clear(); now = 4000
  const high = mk({ priority: 3, tracks: [track('ParamArmRA', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])] })
  const low = mk({ priority: 1, tracks: [track('ParamArmRA', 'override', [[0, 0], [0.5, 0.5], [1, 0]])] })
  mixer.push(high, { seq: 'hi' })
  mixer.push(low, { seq: 'lo' })
  assert.equal(mixer.size(), 2)
  assert.equal(mixer.list().find((e) => e.seq === 'hi').stealing, false)
  assert.equal(mixer.list().find((e) => e.seq === 'lo').stealing, false)
  now = 4500
  s = mixer.sample(4500, { ParamArmRA: 0 })
  // 低 override: 0+(.5-0)*1=.5；高 additive: .5+(.5-0)*1=1.0 clamp 到 1
  approx(s.params.ParamArmRA, 1.0)
  assert.equal(s.lifecycle, undefined)
})

test('共享 mixer：stage/camera steal 淡出向旧 clip 基线收敛，结束帧复位旧轨不残留，新 clip 接续', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const oldStage = mk({
    priority: 2, durationMs: 2000,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
    stageTracks: [{ property: 'x', from: -0.8, to: -0.2, start: 0, end: 1, easing: 'linear' }],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  })
  const newStage = mk({
    priority: 3, durationMs: 1000,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.2], [1, 0]])],
    stageTracks: [{ property: 'scale', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  })
  mixer.push(oldStage, { seq: 'oldS', baseStage: { x: 0, y: 0, scale: 1 }, baseCamera: { zoom: 1, x: 0, y: 0 } })
  now = 1500
  let s = mixer.sample(1500, { ParamAngleZ: 0 }, { stage: { x: 0, y: 0, scale: 1 }, camera: { preset: 'bust', zoom: 1, x: 0, y: 0 } })
  approx(s.stage.x, -0.65); approx(s.camera.zoom, 1.05)
  assert.equal(s.stageTouched, true); assert.equal(s.cameraTouched, true)

  const baselineSnap = { stage: { x: -0.65, y: 0, scale: 1 }, camera: { preset: 'bust', zoom: 1.05, x: 0, y: 0 } }
  mixer.push(newStage, { seq: 'newS', baseStage: { x: -0.65, y: 0, scale: 1 }, baseCamera: { preset: 'bust', zoom: 1.05, x: 0, y: 0 } })
  // old dur=2000：steal+60ms → old elapsed=560 u=.28：x=-0.632 向基线0收敛一半=-0.316；zoom=1.056 向1收敛一半=1.028；新 scale=1.012
  now = 1560
  s = mixer.sample(1560, { ParamAngleZ: 0 }, baselineSnap)
  approx(s.stage.x, -0.316); approx(s.camera.zoom, 1.028); approx(s.stage.scale, 1.012)
  assert.equal(s.lifecycle, undefined)
  // steal+120ms：旧 clip ws=0 → x 回到 0、zoom 回到 1，然后移除；新 scale=1.024
  now = 1620
  s = mixer.sample(1620, { ParamAngleZ: 0 }, { stage: { x: -0.316, y: 0, scale: 1.012 }, camera: { preset: 'bust', zoom: 1.028, x: 0, y: 0 } })
  approx(s.stage.x, 0); approx(s.camera.zoom, 1.0); approx(s.stage.scale, 1.024)
  assert.equal(s.lifecycle.length, 1); assert.equal(s.lifecycle[0].type, 'cancelled'); assert.equal(s.lifecycle[0].seq, 'oldS')
  assert.equal(mixer.size(), 1)
  assert.equal(mixer.list()[0].seq, 'newS')
})

test('E16：cancel 空参统一取消全部（undefined/null/空对象/仅 reason），显式错误类型拒绝，返回移除条目元数据', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  mixer.push(mk({ priority: 3 }), { seq: 'h', source: 'llm', turn: 1, step: 2 })
  mixer.push(mk({ priority: 1 }), { seq: 'l', source: 'director', turn: 3 })
  assert.equal(mixer.size(), 2)
  const c = mixer.cancel()
  assert.equal(c.ok, true); assert.equal(c.cancelled, 2); assert.deepEqual(c.seqs, ['h', 'l'])
  assert.equal(c.entries.length, 2); assert.equal(c.entries[0].source, 'llm'); assert.equal(c.entries[0].step, 2)
  assert.equal(mixer.size(), 0)

  for (const [seq, arg] of [['n', null], ['u', undefined], ['o', {}], ['r', { reason: 'reset' }]]) {
    mixer.push(mk({}), { seq })
    const res = mixer.cancel(arg)
    assert.equal(res.ok, true, 'cancel(' + String(arg) + ')')
    assert.equal(res.cancelled, 1)
    assert.equal(mixer.size(), 0)
    if (arg && arg.reason) assert.equal(res.reason, 'reset')
  }
  assert.equal(mixer.cancel(true).ok, false)
  // 过滤取消仍可用
  mixer.push(mk({ priority: 3 }), { seq: 'f1', source: 'director', turn: 5 })
  mixer.push(mk({ priority: 1 }), { seq: 'f2', source: 'llm', turn: 5 })
  assert.equal(mixer.cancel({ source: 'director' }).cancelled, 1)
  assert.equal(mixer.size(), 1)
  assert.equal(mixer.cancel({ turn: 5 }).cancelled, 1)
  assert.equal(mixer.size(), 0)
})

test('E16：seen 在完成/过期后转为有界 tombstone，保留窗口内防晚到重复、窗口后/超容量裁剪，长跑不增长', () => {
  let now = 1000
  const shortClip = mk({ durationMs: 500 })
  const mixer = createClipMixer({ clock: () => now, maxSeen: 8, seqRetentionMs: 1000 })
  mixer.push(shortClip, { seq: 's0', ttlMs: 5000 })
  now = 1500
  let s = mixer.sample(now, {})
  assert.equal(s.lifecycle[0].type, 'completed')
  let st = mixer.stats()
  assert.equal(st.entries, 0); assert.equal(st.seenActive, 0); assert.equal(st.seenDone, 1)
  assert.equal(mixer.push(shortClip, { seq: 's0' }).duplicate, true, '完成后保留窗口内仍拒绝迟到重复 seq')
  now = 2600 // 1500+1000 保留期已过
  mixer.sample(now, {})
  assert.equal(mixer.stats().seen, 0, '到期 tombstone 随采样裁剪')
  const again = mixer.push(shortClip, { seq: 's0' })
  assert.equal(again.ok, true); assert.equal(again.duplicate, false, '保留期后可重新接受同 seq')

  // 长跑 100 条：容量上限 8，seen 不增长；最新仍拒绝、最旧被淘汰
  let t2 = 10000
  const m2 = createClipMixer({ clock: () => t2, maxSeen: 8, seqRetentionMs: 60000 })
  for (let i = 0; i < 100; i++) {
    const r = m2.push(shortClip, { seq: 'k' + i, ttlMs: 5000 })
    assert.equal(r.ok, true); assert.equal(r.duplicate, false); assert.equal(r.seq, 'k' + i)
    t2 += 500
    const out = m2.sample(t2, { ParamAngleZ: 0 })
    assert.equal(out.lifecycle && out.lifecycle[0].type, 'completed', 'i=' + i)
    assert.equal(out.lifecycle[0].seq, 'k' + i)
    assert.equal(m2.size(), 0)
    const stats = m2.stats()
    assert.ok(stats.seen <= 8, 'long-run seen bounded at i=' + i + ': ' + stats.seen)
    assert.equal(stats.seenActive, 0)
  }
  assert.equal(m2.stats().seen, 8)
  assert.equal(m2.push(shortClip, { seq: 'k99' }).duplicate, true, '最新 tombstone 仍在')
  assert.equal(m2.push(shortClip, { seq: 'k0' }).duplicate, false, '最旧 tombstone 已随容量裁剪')
  // 过期路径同样把 seen 条目转 done 并在窗口后裁剪
  let t3 = 30000
  const m3 = createClipMixer({ clock: () => t3, maxSeen: 4, seqRetentionMs: 1000 })
  m3.push(mk({ loop: true }), { seq: 'exp', ttlMs: 200 })
  t3 += 200
  const ex = m3.sample(t3, {})
  assert.equal(ex.lifecycle[0].type, 'expired')
  assert.equal(m3.stats().seenDone, 1)
  t3 += 1000
  m3.sample(t3, {})
  assert.equal(m3.stats().seen, 0, '过期 tombstone 也被裁剪')
})

test('E16：ParamMouthOpenY 报错文案明确 overrideMouth:true 也不适用（含别名解析），不误导为加开关即可', () => {
  const aliasCatalog = { ...CATALOG, aliases: { MouthOpenAlias: 'ParamMouthOpenY' } }
  const mouthKeys = [[0, 0], [0.5, 0.5], [1, 0]]
  for (const control of ['ParamMouthOpenY', 'MouthOpenAlias']) {
    for (const overrideMouth of [false, true]) {
      const p = program({
        tracks: [track(control, 'additive', mouthKeys)],
        ...(overrideMouth ? { overrideMouth: true } : {}),
      })
      const r = (control === 'ParamMouthOpenY'
        ? compileMotionProgram(p, CATALOG)
        : compileMotionProgram(p, aliasCatalog))
      assert.equal(r.ok, false, control + ' overrideMouth=' + overrideMouth)
      assert.equal(r.code, 'UNOWNED_OR_LOCKED')
      assert.match(r.retry_reason, /ParamMouthOpenY/)
      assert.match(r.retry_reason, /TTS/)
      assert.match(r.retry_reason, /overrideMouth:true 也不适用/)
      assert.match(r.retry_reason, /ParamMouthForm/)
      assert.equal(/未显式声明 overrideMouth/.test(r.retry_reason), false, '不得让调用方误以为加 overrideMouth:true 就能写口型开合')
    }
  }
  // 一般 TTS 控制仍可通过 overrideMouth:true 覆盖（文案修正不影响该契约）
  const aux = program({ tracks: [track('ParamMouthAux', 'override', mouthKeys)] })
  const noFlag = compileMotionProgram(aux, CATALOG)
  assert.equal(noFlag.code, 'UNOWNED_OR_LOCKED')
  assert.match(noFlag.retry_reason, /显式声明 overrideMouth:true/)
  assert.equal(compileMotionProgram({ ...aux, overrideMouth: true }, CATALOG).ok, true)
})
