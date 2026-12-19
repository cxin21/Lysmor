/** live2d-motion.js：协议常量、校验/编译（全部错误码）、确定性采样、混合器。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SCHEMA_VERSION, MOTION_SCHEMA_VERSION, MOTION_PROTOCOL, MOTION_LIMITS, REALTIME_LIMITS, EASINGS,
  STAGE_RANGES, CAMERA_RANGES, validateMotionProgram, validateRealtimeCues,
  compileMotionProgram, compileRealtimeCues, sampleKeys, sampleMotionClip, ease, createClipMixer,
} from '../src/live2d-motion.js'

const CATALOG = {
  controls: [
    { id: 'ParamAngleX', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamAngleY', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamAngleZ', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamArmRA', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamEyeLOpen', min: 0, max: 1, neutral: 1, drive: 'normal', owner: 'runtime' },
    { id: 'ParamEyeROpen', min: 0, max: 1, neutral: 1, drive: 'normal', owner: 'runtime' },
    { id: 'ParamEyeBallX', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamEyeBallY', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamMouthForm', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamMouthOpenY', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'tts' },
    { id: 'ParamMouthAux', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'tts' },
    { id: 'ParamLookX', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'look' },
    { id: 'ParamGestureBowl', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamGestureWave', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamGestureCheer', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
    { id: 'ParamPhysicsDrive', min: -1, max: 1, neutral: 0, drive: 'excluded', owner: 'physics-only' },
  ],
  excluded: [
    { id: 'ParamPhysicsOut', reason: 'physics-output' },
    { id: 'PartOpacityBody', reason: 'part-opacity-direct' },
  ],
  gestureGroups: [
    { id: 'ParamGestureBowl', exclusiveWith: ['ParamGestureWave', 'ParamGestureCheer'], prop: 'g4_bowl' },
    { id: 'ParamGestureWave', exclusiveWith: ['ParamGestureBowl', 'ParamGestureCheer'], prop: 'g1_wave' },
    { id: 'ParamGestureCheer', exclusiveWith: ['ParamGestureBowl', 'ParamGestureWave'], prop: 'g2_cheer' },
  ],
  capabilities: {
    freeClip: true, cameraTracks: true, stageTracks: true,
    armControls: 'parameter-only', legControls: 'parameter-only-unverified',
    arbitraryObjectGrab: false, walk: false, supportedProps: ['g4_bowl', 'acc_rice'],
  },
  supportedProps: ['g4_bowl', 'acc_rice'],
}

function approx(actual, expected, eps = 1e-9, msg = '') {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${msg} 非有限数：${actual}`)
  assert.ok(Math.abs(actual - expected) <= eps, `${msg} 期望 ${expected}，实际 ${actual}`)
}

function baseProgram(patch = {}) {
  return {
    schemaVersion: 1,
    name: '测试动作',
    durationMs: 1000,
    loop: false,
    fadeInMs: 0,
    fadeOutMs: 0,
    priority: 2,
    tracks: [
      { control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0.8, 'linear'], [1, 0, 'linear']] },
    ],
    ...patch,
  }
}

function track(control, blend, keys) {
  return { control, blend, keys }
}

/** 生成合法 keys（首 0 末 1 严格递增、首尾 v=0、中间峰值 peak）。 */
function makeKeys(count, peak = 0.5) {
  assert.ok(count >= 3)
  const keys = [[0, 0]]
  const mid = count - 2
  for (let i = 1; i <= mid; i++) {
    const t = i / (count - 1)
    const v = i === Math.ceil(mid / 2) ? peak : (i % 2 ? peak * 0.5 : -peak * 0.5)
    keys.push([t, v])
  }
  keys.push([1, 0])
  return keys
}

function richProgram(patch = {}) {
  return {
    schemaVersion: 1,
    name: '探头招手再退回',
    durationMs: 2600,
    loop: false,
    fadeInMs: 200,
    fadeOutMs: 300,
    priority: 2,
    overrideBlink: true,
    overrideLook: true,
    tracks: [
      track('ParamAngleZ', 'additive', [[0, 0, 'linear'], [0.2, 0.7, 'easeOut'], [0.55, 0.4, 'linear'], [0.8, 0.2, 'linear'], [1, 0, 'linear']]),
      track('ParamArmRA', 'override', [[0, 0, 'linear'], [0.25, 0.8, 'easeOut'], [0.6, 0.6, 'linear'], [1, 0, 'linear']]),
      track('ParamEyeLOpen', 'additive', [[0, 0], [0.3, 0], [0.42, -0.9], [0.55, 0], [1, 0]]),
    ],
    stageTracks: [
      { property: 'x', from: -0.9, to: -0.2, start: 0, end: 0.35, easing: 'easeOutCubic' },
      { property: 'scale', from: 0.95, to: 1.05, start: 0, end: 0.35, easing: 'easeOutCubic' },
      { property: 'x', from: -0.2, to: 1.0, start: 0.65, end: 1, easing: 'easeInCubic' },
    ],
    cameraTracks: [
      { property: 'zoom', from: 1, to: 1.18, start: 0, end: 0.4, easing: 'easeOutCubic' },
      { property: 'x', from: 0, to: 0.18, start: 0.1, end: 0.6, easing: 'easeInOutCubic' },
    ],
    events: [
      { at: 0.12, op: 'expression', name: 'smile' },
      { at: 0.68, op: 'expression', name: 'smile' },
    ],
    ...patch,
  }
}

test('协议常量：schemaVersion、限值、缓动、舞台/镜头范围与 live2d.js 对齐', () => {
  assert.equal(SCHEMA_VERSION, 1)
  assert.equal(MOTION_SCHEMA_VERSION, 1)
  assert.equal(MOTION_PROTOCOL.schemaVersion, 1)
  assert.equal(MOTION_LIMITS.tracks.min, 1)
  assert.equal(MOTION_LIMITS.tracks.max, 24)
  assert.equal(MOTION_LIMITS.keysPerTrack.min, 3)
  assert.equal(MOTION_LIMITS.keysPerTrack.max, 24)
  assert.equal(MOTION_LIMITS.totalKeys, 256)
  assert.deepEqual(MOTION_LIMITS.durationMs, { min: 500, max: 8000 })
  assert.deepEqual(REALTIME_LIMITS.durationMs, { min: 300, max: 5000 })
  assert.equal(REALTIME_LIMITS.cuesMax, 3)
  assert.equal(REALTIME_LIMITS.tracks.max, 40)
  assert.equal(REALTIME_LIMITS.keysPerTrack.max, 64)
  assert.equal(REALTIME_LIMITS.totalKeys, 512)
  assert.deepEqual(MOTION_LIMITS.fadeMs, { min: 0, max: 1000 })
  assert.deepEqual(MOTION_LIMITS.priority, { min: 0, max: 3 })
  assert.equal(MOTION_LIMITS.significance, 0.08)
  assert.deepEqual(EASINGS, ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step', 'easeOutCubic', 'easeInCubic', 'easeInOutCubic'])
  assert.deepEqual(STAGE_RANGES, { x: [-1, 1], y: [-1, 1], scale: [0.6, 1.6] })
  assert.deepEqual(CAMERA_RANGES, { zoom: [0.6, 2.2], x: [-1, 1], y: [-1, 1] })
})

test('合法样例：校验不修改输入，编译保留映射/轨道/时间轴/事件', () => {
  const prog = richProgram()
  const snapshot = JSON.stringify(prog)
  const v = validateMotionProgram(prog, CATALOG)
  assert.equal(v.ok, true, JSON.stringify(v))
  assert.equal(v.program, prog)
  assert.equal(JSON.stringify(prog), snapshot)

  const c = compileMotionProgram(prog, CATALOG)
  assert.equal(c.ok, true, JSON.stringify(c))
  const clip = c.clip
  assert.equal(clip.name, '探头招手再退回')
  assert.equal(clip.durationMs, 2600)
  assert.equal(clip.loop, false)
  assert.equal(clip.fadeInMs, 200)
  assert.equal(clip.fadeOutMs, 300)
  assert.equal(clip.priority, 2)
  assert.equal(clip.overrides.overrideBlink, true)
  assert.equal(clip.overrides.overrideLook, true)
  assert.equal(clip.tracks.length, 3)

  const z = clip.tracks[0]
  assert.equal(z.control, 'ParamAngleZ')
  assert.equal(z.controlIndex, CATALOG.controls.findIndex((x) => x.id === 'ParamAngleZ'))
  assert.equal(z.min, -30); assert.equal(z.max, 30); assert.equal(z.neutral, 0)
  assert.equal(z.blend, 'additive')
  assert.deepEqual(z.keys[1], [0.2, 0.7, 'easeOut'])
  assert.equal(z.easingTable[0], 'linear')
  // 第三轨未写 easing：编译补默认 linear
  assert.deepEqual(clip.tracks[2].keys[1], [0.3, 0, 'linear'])
  assert.equal(clip.tracks[2].controlIndex, CATALOG.controls.findIndex((x) => x.id === 'ParamEyeLOpen'))
  assert.equal(clip.tracks[2].min, 0); assert.equal(clip.tracks[2].max, 1); assert.equal(clip.tracks[2].neutral, 1)
  assert.equal(clip.stageTracks.length, 3)
  assert.equal(clip.stageTracks[0].easing, 'easeOutCubic')
  assert.equal(clip.cameraTracks.length, 2)
  assert.deepEqual(clip.events, [{ at: 0.12, op: 'expression', name: 'smile' }, { at: 0.68, op: 'expression', name: 'smile' }])

  // 可选字段缺省值
  const minimal = { schemaVersion: 1, durationMs: 500, tracks: [track('ParamAngleX', 'additive', [[0, 0], [0.5, 0.2], [1, 0]])] }
  const c2 = compileMotionProgram(minimal, CATALOG)
  assert.equal(c2.ok, true, JSON.stringify(c2))
  assert.equal(c2.clip.priority, 2)
  assert.equal(c2.clip.loop, false)
  assert.equal(c2.clip.fadeInMs, 0)
  assert.equal(c2.clip.fadeOutMs, 0)
  assert.equal(c2.clip.restore, false)
  assert.equal(c2.clip.tracks[0].keys[0][2], 'linear')
  assert.deepEqual(c2.clip.stageTracks, [])
  assert.deepEqual(c2.clip.cameraTracks, [])
  assert.deepEqual(c2.clip.events, [])
  // 编译失败返回校验失败结构（不是异常）
  const bad = compileMotionProgram({ ...minimal, tracks: [] }, CATALOG)
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'LIMIT_EXCEEDED')
})

test('SCHEMA_INVALID：缺字段/类型错/未知顶层字段/嵌套未知字段/非法事件', () => {
  const cases = [
    [(() => { const p = baseProgram(); delete p.schemaVersion; return p })(), 'schemaVersion'],
    [baseProgram({ schemaVersion: 2 }), 'schemaVersion'],
    [baseProgram({ evil: 'x' }), 'evil'],
    [baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0], [0.5, 0.5], [1, 0]], extra: 1 }] }), 'tracks[0].extra'],
    [baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'multiply', keys: [[0, 0], [0.5, 0.5], [1, 0]] }] }), 'tracks[0].blend'],
    [baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 'x'], [0.5, 0.5], [1, 0]] }] }), 'tracks[0].keys[0]'],
    [baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'bogus'], [0.5, 0.5], [1, 0]] }] }), 'tracks[0].keys[0]'],
    [baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear', 'extra'], [0.5, 0.5], [1, 0]] }] }), 'tracks[0].keys[0]'],
    [baseProgram({ name: '' }), 'name'],
    [baseProgram({ name: 'x'.repeat(65) }), 'name'],
    [baseProgram({ durationMs: '1000' }), 'durationMs'],
    [baseProgram({ loop: 'yes' }), 'loop'],
    [baseProgram({ priority: '2' }), 'priority'],
    [baseProgram({ overrideBlink: 'true' }), 'overrideBlink'],
    [baseProgram({ semantic: 123 }), 'semantic'],
    [baseProgram({ events: [{ at: 0.5, op: 'script', name: 'evil' }] }), 'events[0].op'],
    [baseProgram({ events: [{ at: 0.5, op: 'expression', name: 'http://evil.example/x.js' }] }), 'events[0].name'],
    [baseProgram({ events: [{ at: 0.5, op: 'expression', name: 'smile', url: 'http://evil' }] }), 'events[0].url'],
    [baseProgram({ events: [{ at: 0.5, op: 'preset', name: 'closeup' }] }), 'events[0].name'],
    [baseProgram({ stageTracks: [{ property: 'preset', from: 0, to: 1, start: 0, end: 1 }] }), 'stageTracks[0].property'],
    [baseProgram({ cameraTracks: [{ property: 'preset', from: 0, to: 1, start: 0, end: 1 }] }), 'cameraTracks[0].property'],
    [baseProgram({ stageTracks: [{ property: 'x', from: 0, to: 0.2, start: 0, end: 1, easing: 'bounce' }] }), 'stageTracks[0].easing'],
    [null, ''],
    [[], ''],
  ]
  for (const [prog, path] of cases) {
    const r = validateMotionProgram(prog, CATALOG)
    assert.equal(r.ok, false, `应拒绝 ${path}`)
    assert.equal(r.code, 'SCHEMA_INVALID', `path=${path} 实际 ${r.code}: ${r.retry_reason}`)
    assert.equal(r.path, path)
    assert.equal(typeof r.retry_reason, 'string')
    assert.ok(r.retry_reason.length > 0)
  }
})

test('UNKNOWN_CONTROL：未知控制拒绝并给出可用控制建议', () => {
  const r = validateMotionProgram(baseProgram({ tracks: [track('ParamNotExist', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])] }), CATALOG)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'UNKNOWN_CONTROL')
  assert.equal(r.path, 'tracks[0].control')
  assert.match(r.retry_reason, /ParamNotExist/)
  assert.ok(Array.isArray(r.availableControls))
  assert.ok(r.availableControls.includes('ParamAngleZ'))
  assert.ok(!r.availableControls.includes('ParamMouthOpenY'))
  assert.ok(!r.availableControls.includes('ParamPhysicsOut'))
  assert.ok(r.retry_reason.length <= 300)
})

test('PHYSICS_OUTPUT：excluded 物理输出与 drive!=normal 均拒绝', () => {
  for (const id of ['ParamPhysicsOut', 'ParamPhysicsDrive']) {
    const r = validateMotionProgram(baseProgram({ tracks: [track(id, 'additive', [[0, 0], [0.5, 0.5], [1, 0]])] }), CATALOG)
    assert.equal(r.ok, false, id)
    assert.equal(r.code, 'PHYSICS_OUTPUT', `${id}: ${r.code}`)
    assert.equal(r.path, 'tracks[0].control')
    assert.match(r.retry_reason, /物理|physics/i)
  }
})

test('UNOWNED_OR_LOCKED：口型永远拒绝、PartOpacity 永远拒绝、眨眼/视线需声明', () => {
  const mouthKeys = [[0, 0], [0.5, 0.5], [1, 0]]
  // ParamMouthOpenY 即使 overrideMouth:true 也永远拒绝
  for (const patch of [{}, { overrideMouth: true }]) {
    const r = validateMotionProgram(baseProgram({ ...patch, tracks: [track('ParamMouthOpenY', 'additive', mouthKeys)] }), CATALOG)
    assert.equal(r.ok, false)
    assert.equal(r.code, 'UNOWNED_OR_LOCKED')
    assert.match(r.retry_reason, /TTS|口型/)
    assert.match(r.retry_reason, /ParamMouthForm/)
  }
  // PartOpacity：catalog excluded 中或任意 PartOpacity* 前缀一律拒绝
  for (const id of ['PartOpacityBody', 'PartOpacity', 'PartOpacity7']) {
    const r = validateMotionProgram(baseProgram({ tracks: [track(id, 'override', mouthKeys)] }), CATALOG)
    assert.equal(r.ok, false, id)
    assert.equal(r.code, 'UNOWNED_OR_LOCKED', `${id}: ${r.code}`)
  }
  // 眨眼默认 runtime：未声明拒绝，声明 overrideBlink:true 后允许
  const eye = baseProgram({ tracks: [track('ParamEyeLOpen', 'additive', [[0, 0], [0.3, 0], [0.42, -0.9], [0.55, 0], [1, 0]])] })
  const noBlink = validateMotionProgram(eye, CATALOG)
  assert.equal(noBlink.ok, false)
  assert.equal(noBlink.code, 'UNOWNED_OR_LOCKED')
  assert.match(noBlink.retry_reason, /overrideBlink/)
  assert.equal(validateMotionProgram({ ...eye, overrideBlink: true }, CATALOG).ok, true)
  assert.equal(validateMotionProgram({ ...eye, overrideBlink: false }, CATALOG).code, 'UNOWNED_OR_LOCKED')
  // look 所有权：需要 overrideLook:true
  const look = baseProgram({ tracks: [track('ParamLookX', 'override', mouthKeys)] })
  assert.equal(validateMotionProgram(look, CATALOG).code, 'UNOWNED_OR_LOCKED')
  assert.match(validateMotionProgram(look, CATALOG).retry_reason, /overrideLook/)
  assert.equal(validateMotionProgram({ ...look, overrideLook: true }, CATALOG).ok, true)
  // 一般 tts 控制：需 overrideMouth:true（ParamMouthOpenY 除外）
  const aux = baseProgram({ tracks: [track('ParamMouthAux', 'override', mouthKeys)] })
  assert.equal(validateMotionProgram(aux, CATALOG).code, 'UNOWNED_OR_LOCKED')
  assert.equal(validateMotionProgram({ ...aux, overrideMouth: true }, CATALOG).ok, true)
})

test('OUT_OF_RANGE：归一化 v 越界不静默夹紧；stage/camera/event 越界拒绝', () => {
  const prog = baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 1.7], [1, 0]])] })
  const r = validateMotionProgram(prog, CATALOG)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'OUT_OF_RANGE')
  assert.equal(r.path, 'tracks[0].keys[1]')
  assert.match(r.retry_reason, /\[-1,1\]/)
  assert.equal(prog.tracks[0].keys[1][1], 1.7, '校验器不得修改输入或静默改值')
  assert.equal(validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, -1.01], [1, 0]])] }), CATALOG).code, 'OUT_OF_RANGE')

  const stageBad = validateMotionProgram(baseProgram({ stageTracks: [{ property: 'scale', from: 2.5, to: 1, start: 0, end: 1 }] }), CATALOG)
  assert.equal(stageBad.ok, false)
  assert.equal(stageBad.code, 'OUT_OF_RANGE')
  assert.equal(stageBad.path, 'stageTracks[0].from')
  assert.equal(validateMotionProgram(baseProgram({ stageTracks: [{ property: 'x', from: 0, to: -1.2, start: 0, end: 1 }] }), CATALOG).path, 'stageTracks[0].to')
  const camBad = validateMotionProgram(baseProgram({ cameraTracks: [{ property: 'zoom', from: 2.5, to: 1, start: 0, end: 1 }] }), CATALOG)
  assert.equal(camBad.code, 'OUT_OF_RANGE')
  assert.equal(camBad.path, 'cameraTracks[0].from')
  assert.equal(validateMotionProgram(baseProgram({ cameraTracks: [{ property: 'y', from: 0, to: 1.5, start: 0, end: 1 }] }), CATALOG).code, 'OUT_OF_RANGE')
  const evBad = validateMotionProgram(baseProgram({ events: [{ at: 1.2, op: 'emotion', name: 'gentle' }] }), CATALOG)
  assert.equal(evBad.code, 'OUT_OF_RANGE')
  assert.equal(evBad.path, 'events[0].at')
})

test('TIME_INVALID：关键帧首尾/严格递增，以及 stage/camera start/end 非法', () => {
  const badKeys = [
    [[0.1, 0], [0.5, 0.5], [1, 0]],
    [[0, 0], [0.5, 0.5], [0.9, 0]],
    [[0, 0], [0.5, 0.5], [0.5, 0.3], [1, 0]],
    [[0, 0], [0.6, 0.5], [0.4, 0.6], [1, 0]],
  ]
  for (const keys of badKeys) {
    const r = validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', keys)] }), CATALOG)
    assert.equal(r.ok, false, JSON.stringify(keys))
    assert.equal(r.code, 'TIME_INVALID', `${JSON.stringify(keys)} -> ${r.code}: ${r.retry_reason}`)
    assert.match(r.path, /^tracks\[0\]\.keys\[\d+\]$/)
  }
  for (const [start, end] of [[0.5, 0.5], [0.6, 0.4], [-0.1, 0.5], [0.2, 1.2]]) {
    const rs = validateMotionProgram(baseProgram({ stageTracks: [{ property: 'x', from: 0, to: 0.2, start, end }] }), CATALOG)
    assert.equal(rs.code, 'TIME_INVALID', `stage ${start}..${end}`)
    const rc = validateMotionProgram(baseProgram({ cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start, end }] }), CATALOG)
    assert.equal(rc.code, 'TIME_INVALID', `camera ${start}..${end}`)
  }
})

test('ENDPOINTS_NONZERO：首/尾关键帧必须为 0', () => {
  const first = validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0.2], [0.5, 0.8], [1, 0]])] }), CATALOG)
  assert.equal(first.ok, false)
  assert.equal(first.code, 'ENDPOINTS_NONZERO')
  assert.equal(first.path, 'tracks[0].keys[0]')
  const last = validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0.3]])] }), CATALOG)
  assert.equal(last.code, 'ENDPOINTS_NONZERO')
  assert.equal(last.path, 'tracks[0].keys[2]')
  // evaluate at t=0 with eps? no, exact required
})

test('TOO_FLAT：低于显著阈值拒绝，阈值可由 catalog.significance 覆盖且 >= 边界通过', () => {
  const flat = validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.05], [1, 0]])] }), CATALOG)
  assert.equal(flat.ok, false)
  assert.equal(flat.code, 'TOO_FLAT')
  assert.equal(flat.path, 'tracks[0].keys')
  assert.match(flat.retry_reason, /0\.08/)
  const zero = validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.3, 0], [0.5, 0], [1, 0]])] }), CATALOG)
  assert.equal(zero.code, 'TOO_FLAT')
  // 恰好等于阈值通过
  assert.equal(validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.08], [1, 0]])] }), CATALOG).ok, true)
  // catalog.significance 覆盖（更敏感）
  const sensitive = { ...CATALOG, significance: 0.02 }
  assert.equal(validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.05], [1, 0]])] }), sensitive).ok, true)
  const strict = { ...CATALOG, significance: 0.1 }
  assert.equal(validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.08], [1, 0]])] }), strict).code, 'TOO_FLAT')
  // 多个 key 时取中间最大绝对值，负峰同样有效
  assert.equal(validateMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.3, 0.01], [0.6, -0.6], [1, 0]])] }), CATALOG).ok, true)
})

test('GESTURE_CONFLICT：互斥手势同相位非零拒绝；分相位切换允许', () => {
  const conflict = validateMotionProgram(baseProgram({
    tracks: [
      track('ParamGestureBowl', 'override', [[0, 0], [0.2, 1], [0.8, 1], [1, 0]]),
      track('ParamGestureWave', 'override', [[0, 0], [0.3, 1], [0.7, 1], [1, 0]]),
    ],
  }), CATALOG)
  assert.equal(conflict.ok, false)
  assert.equal(conflict.code, 'GESTURE_CONFLICT')
  assert.match(conflict.path, /^tracks\[\d+\]\.control$/)
  assert.match(conflict.retry_reason, /ParamGestureBowl/)
  assert.match(conflict.retry_reason, /ParamGestureWave/)
  assert.ok(conflict.conflict)
  assert.equal(conflict.conflict.a, 'ParamGestureBowl')
  assert.equal(conflict.conflict.b, 'ParamGestureWave')

  // 三个互斥手势两两都检查
  const three = validateMotionProgram(baseProgram({
    tracks: [
      track('ParamGestureBowl', 'override', [[0, 0], [0.5, 1], [1, 0]]),
      track('ParamGestureCheer', 'override', [[0, 0], [0.4, 0.5], [0.6, 0.5], [1, 0]]),
    ],
  }), CATALOG)
  assert.equal(three.code, 'GESTURE_CONFLICT')

  // 分相位：Bowl 非零仅 [0,0.4]，Wave 非零仅 [0.5,1] → 无重叠
  const sequential = validateMotionProgram(baseProgram({
    tracks: [
      track('ParamGestureBowl', 'override', [[0, 0], [0.2, 1], [0.4, 0], [0.6, 0], [1, 0]]),
      track('ParamGestureWave', 'override', [[0, 0], [0.4, 0], [0.5, 1], [0.75, 1], [1, 0]]),
    ],
  }), CATALOG)
  assert.equal(sequential.ok, true, JSON.stringify(sequential))

  // 非互斥控制并行不受影响
  const fine = validateMotionProgram(baseProgram({
    tracks: [
      track('ParamGestureBowl', 'override', [[0, 0], [0.5, 1], [1, 0]]),
      track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.5], [1, 0]]),
    ],
  }), CATALOG)
  assert.equal(fine.ok, true)
})

test('LIMIT_EXCEEDED：时长/轨道/关键帧/总关键帧/fade/priority/事件/舞台轨道上限', () => {
  const expectLimit = (prog, pathPart) => {
    const r = validateMotionProgram(prog, CATALOG)
    assert.equal(r.ok, false, `应超限 path=${pathPart}`)
    assert.equal(r.code, 'LIMIT_EXCEEDED', `${pathPart}: ${r.code} ${r.retry_reason}`)
    if (pathPart) assert.ok(r.path.startsWith(pathPart), `path ${r.path} 应以 ${pathPart} 开头`)
  }
  expectLimit(baseProgram({ durationMs: 499 }), 'durationMs')
  expectLimit(baseProgram({ durationMs: 8001 }), 'durationMs')
  assert.equal(validateMotionProgram(baseProgram({ durationMs: 500 }), CATALOG).ok, true)
  assert.equal(validateMotionProgram(baseProgram({ durationMs: 8000 }), CATALOG).ok, true)

  const one = () => track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])
  expectLimit(baseProgram({ tracks: [] }), 'tracks')
  expectLimit(baseProgram({ tracks: Array.from({ length: 25 }, () => one()) }), 'tracks')
  assert.equal(validateMotionProgram(baseProgram({ tracks: Array.from({ length: 24 }, () => one()) }), CATALOG).ok, true)

  expectLimit(baseProgram({ tracks: [track('ParamAngleZ', 'additive', makeKeys(25))] }), 'tracks[0].keys')
  expectLimit(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [1, 0]])] }), 'tracks[0].keys')
  // 24 条轨道 × 11 个关键帧 = 264 > 256（每条都合法）
  const manyKeys = makeKeys(11)
  expectLimit(baseProgram({ tracks: Array.from({ length: 24 }, () => track('ParamAngleZ', 'additive', manyKeys)) }), 'tracks[')
  // 总 key <=256 通过：20 × 11 = 220
  assert.equal(validateMotionProgram(baseProgram({ tracks: Array.from({ length: 20 }, () => track('ParamAngleZ', 'additive', manyKeys)) }), CATALOG).ok, true)

  expectLimit(baseProgram({ fadeInMs: 1001 }), 'fadeInMs')
  expectLimit(baseProgram({ fadeOutMs: -1 }), 'fadeOutMs')
  assert.equal(validateMotionProgram(baseProgram({ fadeInMs: 1000, fadeOutMs: 0 }), CATALOG).ok, true)
  expectLimit(baseProgram({ priority: 4 }), 'priority')
  expectLimit(baseProgram({ priority: -1 }), 'priority')
  expectLimit(baseProgram({ priority: 1.5 }), 'priority')
  expectLimit(baseProgram({ events: Array.from({ length: 17 }, (_, i) => ({ at: i / 20, op: 'expression', name: 'smile' })) }), 'events')
  expectLimit(baseProgram({ stageTracks: Array.from({ length: 9 }, () => ({ property: 'x', from: 0, to: 0.1, start: 0, end: 1 })) }), 'stageTracks')
  expectLimit(baseProgram({ cameraTracks: Array.from({ length: 9 }, () => ({ property: 'zoom', from: 1, to: 1.1, start: 0, end: 1 })) }), 'cameraTracks')
})

test('UNSUPPORTED_SEMANTIC：任意抓取/全身步态在无能力模型上拒绝并带 capabilities/supportedProps', () => {
  for (const semantic of ['grab-any', 'walk-fullbody', '任意物体抓取', '全身步态']) {
    const r = validateMotionProgram(baseProgram({ semantic }), CATALOG)
    assert.equal(r.ok, false, semantic)
    assert.equal(r.code, 'UNSUPPORTED_SEMANTIC', `${semantic}: ${r.code}`)
    assert.equal(r.path, 'semantic')
    assert.ok(r.capabilities && r.capabilities.arbitraryObjectGrab === false)
    assert.ok(r.capabilities.legControls.includes('unverified'))
    assert.deepEqual(r.supportedProps, ['g4_bowl', 'acc_rice'])
    assert.match(r.retry_reason, /g4_bowl/)
    assert.match(r.retry_reason, /任意|固定道具|步态|walk/)
  }
  // 能力声明支持后可放行（不是一刀切）
  const grabOk = { ...CATALOG, capabilities: { ...CATALOG.capabilities, arbitraryObjectGrab: true } }
  assert.equal(validateMotionProgram(baseProgram({ semantic: 'grab-any' }), grabOk).ok, true)
  const walkVerified = { ...CATALOG, capabilities: { ...CATALOG.capabilities, legControls: 'verified', walk: true } }
  assert.equal(validateMotionProgram(baseProgram({ semantic: 'walk-fullbody' }), walkVerified).ok, true)
  // 仅 legControls 标 verified 但 walk 未 supported 仍拒绝
  const walkNotSupported = { ...CATALOG, capabilities: { ...CATALOG.capabilities, legControls: 'verified', walk: false } }
  assert.equal(validateMotionProgram(baseProgram({ semantic: 'walk-fullbody' }), walkNotSupported).code, 'UNSUPPORTED_SEMANTIC')
  // 普通语义不误伤
  assert.equal(validateMotionProgram(baseProgram({ semantic: '探头招手' }), CATALOG).ok, true)
  assert.equal(validateMotionProgram(baseProgram({ semantic: 'wave' }), CATALOG).ok, true)
})

test('validateRealtimeCues：最多 3 个 cue、实时档限值、逐条校验并带 cueIndex', () => {
  const cue = (patch = {}) => ({
    type: 'cue', seq: 1, durationMs: 1000, fadeInMs: 100, fadeOutMs: 100,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.3, 0.65], [0.7, 0.4], [1, 0]])],
    ...patch,
  })
  const ok = validateRealtimeCues({ cues: [cue({ seq: 1, sid: 's-1', turn: 3, step: 4 }), cue({ seq: 2, durationMs: 300 }), { durationMs: 5000, tracks: [track('ParamAngleX', 'override', [[0, 0], [0.5, 0.3], [1, 0]])] }] }, CATALOG)
  assert.equal(ok.ok, true, JSON.stringify(ok))
  assert.equal(ok.cues.length, 3)

  // 实时档允许 300..5000；程序档不接受的 400ms 在 cue 里合法
  assert.equal(validateRealtimeCues({ cues: [cue({ durationMs: 400 })] }, CATALOG).ok, true)
  assert.equal(validateRealtimeCues({ cues: [cue({ durationMs: 299 })] }, CATALOG).code, 'LIMIT_EXCEEDED')
  const tooLong = validateRealtimeCues({ cues: [cue(), cue({ durationMs: 5001 })] }, CATALOG)
  assert.equal(tooLong.code, 'LIMIT_EXCEEDED')
  assert.equal(tooLong.cueIndex, 1)
  assert.equal(tooLong.path, 'durationMs')

  // 最多 3 个 cue；0 个/4 个整批拒绝
  assert.equal(validateRealtimeCues({ cues: [] }, CATALOG).code, 'LIMIT_EXCEEDED')
  const four = validateRealtimeCues({ cues: [cue(), cue(), cue(), cue()] }, CATALOG)
  assert.equal(four.code, 'LIMIT_EXCEEDED')
  assert.equal(four.path, 'cues')
  assert.equal(four.cueIndex, undefined)

  // 实时档 tracks 1..40（41 拒绝；40 接受）
  const tr = () => track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])
  assert.equal(validateRealtimeCues({ cues: [cue({ tracks: Array.from({ length: 40 }, tr) })] }, CATALOG).ok, true)
  const tooManyTracks = validateRealtimeCues({ cues: [cue(), cue({ tracks: Array.from({ length: 41 }, tr) })] }, CATALOG)
  assert.equal(tooManyTracks.code, 'LIMIT_EXCEEDED')
  assert.equal(tooManyTracks.cueIndex, 1)
  assert.equal(tooManyTracks.path, 'tracks')

  // keys 3..64；65 拒绝，64 接受
  const k64 = makeKeys(64, 0.6)
  assert.equal(validateRealtimeCues({ cues: [cue({ tracks: [track('ParamAngleZ', 'additive', k64)] })] }, CATALOG).ok, true)
  const k65 = validateRealtimeCues({ cues: [cue({ tracks: [track('ParamAngleZ', 'additive', makeKeys(65, 0.6))] })] }, CATALOG)
  assert.equal(k65.code, 'LIMIT_EXCEEDED')
  assert.equal(k65.cueIndex, 0)
  assert.equal(validateRealtimeCues({ cues: [cue({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [1, 0]])] })] }, CATALOG).code, 'LIMIT_EXCEEDED')

  // 单 cue 总 keys <=512：9 × 60 = 540 > 512 拒绝；8 × 60 = 480 接受
  const k60 = makeKeys(60, 0.6)
  const tooManyKeys = validateRealtimeCues({ cues: [cue({ tracks: Array.from({ length: 9 }, () => track('ParamAngleZ', 'additive', k60)) })] }, CATALOG)
  assert.equal(tooManyKeys.code, 'LIMIT_EXCEEDED')
  assert.equal(tooManyKeys.cueIndex, 0)
  assert.ok(tooManyKeys.path.startsWith('tracks['))
  assert.equal(validateRealtimeCues({ cues: [cue({ tracks: Array.from({ length: 8 }, () => track('ParamAngleZ', 'additive', k60)) })] }, CATALOG).ok, true)

  // 逐条业务校验带 cueIndex
  const unknown = validateRealtimeCues({ cues: [cue(), cue(), cue({ tracks: [track('ParamGhost', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])] })] }, CATALOG)
  assert.equal(unknown.code, 'UNKNOWN_CONTROL')
  assert.equal(unknown.cueIndex, 2)
  assert.equal(unknown.path, 'tracks[0].control')
  const phys = validateRealtimeCues({ cues: [cue(), cue({ tracks: [track('ParamPhysicsOut', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])] })] }, CATALOG)
  assert.equal(phys.code, 'PHYSICS_OUTPUT'); assert.equal(phys.cueIndex, 1)
  const flat = validateRealtimeCues({ cues: [cue({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.01], [1, 0]])] })] }, CATALOG)
  assert.equal(flat.code, 'TOO_FLAT'); assert.equal(flat.cueIndex, 0)
  const noBlink = validateRealtimeCues({ cues: [cue({ tracks: [track('ParamEyeLOpen', 'additive', [[0, 0], [0.2, -0.8], [0.5, -0.8], [1, 0]])] })] }, CATALOG)
  assert.equal(noBlink.code, 'UNOWNED_OR_LOCKED'); assert.equal(noBlink.cueIndex, 0)
  assert.equal(validateRealtimeCues({ cues: [cue({ overrideBlink: true, tracks: [track('ParamEyeLOpen', 'additive', [[0, 0], [0.2, -0.8], [0.5, -0.8], [1, 0]])] })] }, CATALOG).ok, true)

  // 批次顶层白名单/类型
  assert.equal(validateRealtimeCues(null, CATALOG).code, 'SCHEMA_INVALID')
  assert.equal(validateRealtimeCues({ cues: [cue()], extra: 1 }, CATALOG).code, 'SCHEMA_INVALID')
  assert.equal(validateRealtimeCues({ cues: [cue({ type: 'motion' })] }, CATALOG).code, 'SCHEMA_INVALID')
  assert.equal(validateRealtimeCues({ cues: [cue({ schemaVersion: 2 })] }, CATALOG).code, 'SCHEMA_INVALID')

  // 统一编译整批
  const compiled = compileRealtimeCues({ cues: [cue({ seq: 7 }), cue({ seq: 8 })] }, CATALOG)
  assert.equal(compiled.ok, true, JSON.stringify(compiled))
  assert.equal(compiled.clips.length, 2)
  assert.equal(compiled.clips[0].seq, 7)
  assert.equal(compiled.clips[0].cue, true)
  assert.equal(compiled.clips[0].controlIds.includes('ParamAngleZ'), true)
})

test('ease：8 种命名缓动公式、越界/NaN 安全、未知名称退化 linear', () => {
  approx(ease('linear', 0.25), 0.25)
  approx(ease('easeIn', 0.5), 0.25)
  approx(ease('easeOut', 0.5), 0.75)
  approx(ease('easeInOut', 0.25), 0.125)
  approx(ease('easeInOut', 0.75), 0.875)
  assert.equal(ease('step', 0), 0)
  assert.equal(ease('step', 0.99), 0)
  assert.equal(ease('step', 1), 1)
  approx(ease('easeOutCubic', 0.5), 0.875)
  approx(ease('easeInCubic', 0.5), 0.125)
  approx(ease('easeInOutCubic', 0.25), 0.0625)
  approx(ease('easeInOutCubic', 0.75), 0.9375)
  approx(ease('linear', -3), 0)
  approx(ease('linear', 9), 1)
  approx(ease('linear', NaN), 0)
  approx(ease('nope', 0.4), 0.4)
  approx(ease(undefined, 0.4), 0.4)
})

test('sampleKeys：线性/命名缓动/easingTable/越界夹紧/NaN 安全', () => {
  const keys = [[0, 0], [0.5, 1], [1, 0]]
  approx(sampleKeys(keys, 0), 0)
  approx(sampleKeys(keys, 0.25), 0.5)
  approx(sampleKeys(keys, 0.5), 1)
  approx(sampleKeys(keys, 0.75), 0.5)
  approx(sampleKeys(keys, 1), 0)
  // 越界夹紧到端点值，NaN 当作 0
  approx(sampleKeys(keys, -2), 0)
  approx(sampleKeys(keys, 2), 0)
  approx(sampleKeys(keys, NaN), 0)
  approx(sampleKeys(keys, Infinity), 0)
  approx(sampleKeys([], 0.5), 0)

  // easing 附属在离开该关键帧的区段：key1 的 easeOut 控制 [0.5,1]
  const eased = [[0, 0, 'linear'], [0.5, 1, 'easeOut'], [1, 0, 'linear']]
  approx(sampleKeys(eased, 0.25), 0.5)
  approx(sampleKeys(eased, 0.75), 0.25) // 1 + (0-1)*easeOut(0.5)=1-0.75
  const cubic = [[0, 0, 'easeOutCubic'], [1, 1, 'linear']]
  approx(sampleKeys(cubic, 0.5), 0.875)
  const step = [[0, 0, 'linear'], [0.5, 0.6, 'step'], [1, 0, 'linear']]
  approx(sampleKeys(step, 0.6), 0.6)
  approx(sampleKeys(step, 0.7499), 0.6)
  approx(sampleKeys(step, 0.75), 0.6) // step 保持前值直到区段终点
  approx(sampleKeys(step, 0.999), 0.6)
  approx(sampleKeys(step, 1), 0) // 末帧值
  // easing 字符串既可在 key 第三项，也可用 easingTable（数组/映射）
  const plain = [[0, 0], [1, 1]]
  approx(sampleKeys(plain, 0.5, ['easeIn']), 0.25)
  approx(sampleKeys([[0, 0, 'easeIn'], [1, 1]], 0.5, { easeIn: (t) => t * t * t }), 0.125)
  approx(sampleKeys([[0, 0, 'easeOut'],[1, 1]], 0.5), 0.75)
  // 非法 keys 不抛异常/不返回 NaN
  for (const bad of [null, undefined, [], [[NaN, NaN]], [[0, 'x'], [1, 'y']]]) {
    const v = sampleKeys(bad, 0.5)
    assert.ok(Number.isFinite(v))
  }
})

test('sampleMotionClip：t=0/中/1/越界/NaN 确定性，additive/override 公式与夹紧', () => {
  // 简化 clip：duration 1000，无 fadeIn/fadeOut
  const additive = compileMotionProgram(baseProgram({
    fadeInMs: 0, fadeOutMs: 0,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0, 'linear'], [0.5, 0.8, 'linear'], [1, 0, 'linear']])],
  }), CATALOG).clip
  // t=250 → u=.25 → v=.4 → target=12；base 5 + 12 = 17
  approx(sampleMotionClip(additive, 250, { ParamAngleZ: 5 }).params.ParamAngleZ, 17)
  // t=500 → v=.8 → target=24；base 0 + 24 = 24
  approx(sampleMotionClip(additive, 500, { ParamAngleZ: 0 }).params.ParamAngleZ, 24)
  // 最终 clamp 到 max=30：base 20 + 24 = 44 → 30
  approx(sampleMotionClip(additive, 500, { ParamAngleZ: 20 }).params.ParamAngleZ, 30)
  // t=0 / t=1000 / 越界 / NaN：v=0 → 零增量，保留 base
  approx(sampleMotionClip(additive, 0, { ParamAngleZ: 5 }).params.ParamAngleZ, 5)
  approx(sampleMotionClip(additive, 1000, { ParamAngleZ: 5 }).params.ParamAngleZ, 5)
  approx(sampleMotionClip(additive, 99999, { ParamAngleZ: 5 }).params.ParamAngleZ, 5)
  approx(sampleMotionClip(additive, -500, { ParamAngleZ: 5 }).params.ParamAngleZ, 5)
  approx(sampleMotionClip(additive, NaN, { ParamAngleZ: 5 }).params.ParamAngleZ, 5)
  // 越界夹紧等价
  assert.deepEqual(sampleMotionClip(additive, 99999, { ParamAngleZ: 5 }), sampleMotionClip(additive, 1000, { ParamAngleZ: 5 }))
  assert.deepEqual(sampleMotionClip(additive, NaN, { ParamAngleZ: 5 }), sampleMotionClip(additive, 0, { ParamAngleZ: 5 }))
  // 缺省 base：additive 以 neutral 为基线
  approx(sampleMotionClip(additive, 500).params.ParamAngleZ, 24)

  // override：target(v)=neutral+v*(v>=0?max-neutral:neutral-min)
  // ParamArmRA -1..1 neutral 0；v=.8 → target .8；base .3 → base+(target-base)*1 = .8
  const override = compileMotionProgram(baseProgram({
    tracks: [track('ParamArmRA', 'override', [[0, 0], [0.5, 0.8], [1, 0]])],
  }), CATALOG).clip
  approx(sampleMotionClip(override, 500, { ParamArmRA: 0.3 }).params.ParamArmRA, 0.8)
  approx(sampleMotionClip(override, 250, { ParamArmRA: 0.3 }).params.ParamArmRA, 0.4) // v=.4 -> target .4
  // 结束（t=duration）恢复 base，即使 fade 为 0 且 base≠neutral
  approx(sampleMotionClip(override, 1000, { ParamArmRA: 0.3 }).params.ParamArmRA, 0.3)
  approx(sampleMotionClip(override, 2000, { ParamArmRA: 0.3 }).params.ParamArmRA, 0.3)
  // 中间 v=0（t=0）且无 fadeIn：override 写入 neutral(0)
  approx(sampleMotionClip(override, 0, { ParamArmRA: 0.3 }).params.ParamArmRA, 0)

  // ParamEyeLOpen 0..1 neutral 1，v=-0.9 → target=1+(-.9)*(1-0)=0.1；additive base 1 + (0.1-1) = 0.1
  const blink = compileMotionProgram(baseProgram({
    overrideBlink: true,
    tracks: [track('ParamEyeLOpen', 'additive', [[0, 0], [0.3, 0], [0.42, -0.9], [0.55, 0], [1, 0]])],
  }), CATALOG).clip
  approx(sampleMotionClip(blink, 420, { ParamEyeLOpen: 1 }).params.ParamEyeLOpen, 0.1)
  // base 0.5 时 additive: 0.5 + (0.1-1) = -0.4 clamp 到 min 0
  approx(sampleMotionClip(blink, 420, { ParamEyeLOpen: 0.5 }).params.ParamEyeLOpen, 0)
  // 偏置映射：负向走 neutral-min、正向走 max-neutral（ParamAngleZ 对称 ±30；自定义非对称范围）
  const asym = {
    controls: [{ id: 'ParamAsym', min: 10, max: 30, neutral: 20, drive: 'normal', owner: 'clip' }],
    excluded: [], gestureGroups: [], capabilities: {}, supportedProps: [],
  }
  const asymClip = compileMotionProgram(baseProgram({ tracks: [track('ParamAsym', 'override', [[0, 0], [0.25, 1], [0.5, 0], [0.75, -1], [1, 0]])] }), asym).clip
  // u=.25 → v=1 → target=20+1*(30-20)=30；u=.75 → v=-1 → target=20-1*(20-10)=10
  approx(sampleMotionClip(asymClip, 250, { ParamAsym: 20 }).params.ParamAsym, 30)
  approx(sampleMotionClip(asymClip, 750, { ParamAsym: 20 }).params.ParamAsym, 10)

  // baseValues 支持 Map 与按 controlIndex 的数组
  const baseMap = new Map([['ParamAngleZ', 5]])
  approx(sampleMotionClip(additive, 250, baseMap).params.ParamAngleZ, 17)
  const idx = additive.tracks[0].controlIndex
  const arr = new Float32Array(CATALOG.controls.length)
  arr[idx] = 5
  approx(sampleMotionClip(additive, 250, arr).params.ParamAngleZ, 17)
})

test('sampleMotionClip：fadeIn/fadeOut 线性包络，结束后恢复基线', () => {
  const additive = compileMotionProgram(baseProgram({
    durationMs: 1000, fadeInMs: 200, fadeOutMs: 200,
    tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])],
  }), CATALOG).clip
  // t=100: u=.1, v=.16, target=4.8, w=min(100/200,(900)/200)=.5 → base 3 + 4.8*.5 = 5.4
  approx(sampleMotionClip(additive, 100, { ParamAngleZ: 3 }).params.ParamAngleZ, 5.4)
  // t=500: u=.5, v=.8, target=24, w=1 → 3+24=27
  approx(sampleMotionClip(additive, 500, { ParamAngleZ: 3 }).params.ParamAngleZ, 27)
  // t=900: 剩余 100 → w=.5；v=.16 → 3+2.4=5.4
  approx(sampleMotionClip(additive, 900, { ParamAngleZ: 3 }).params.ParamAngleZ, 5.4)
  // t=1000 / 越界：w=0 → 基线 3
  approx(sampleMotionClip(additive, 1000, { ParamAngleZ: 3 }).params.ParamAngleZ, 3)
  approx(sampleMotionClip(additive, 1500, { ParamAngleZ: 3 }).params.ParamAngleZ, 3)

  const override = compileMotionProgram(baseProgram({
    durationMs: 1000, fadeInMs: 200, fadeOutMs: 200,
    tracks: [track('ParamArmRA', 'override', [[0, 0], [0.5, 0.8], [1, 0]])],
  }), CATALOG).clip
  const base = { ParamArmRA: 0.5 }
  // t=100: v=.16 target=.16, w=.5 → .5 + (.16-.5)*.5 = .33
  approx(sampleMotionClip(override, 100, base).params.ParamArmRA, 0.33)
  // t=500: target .8, w=1 → .8
  approx(sampleMotionClip(override, 500, base).params.ParamArmRA, 0.8)
  // t=900: v=.16 target .16 w=.5 → .33
  approx(sampleMotionClip(override, 900, base).params.ParamArmRA, 0.33)
  // t=1000 / 越界：override 恢复 base
  approx(sampleMotionClip(override, 1000, base).params.ParamArmRA, 0.5)
  approx(sampleMotionClip(override, 5000, base).params.ParamArmRA, 0.5)

  // 无 fade 的 additive 在 t=0 也零增量
  const noFade = compileMotionProgram(baseProgram({ fadeInMs: 0, fadeOutMs: 0, tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])] }), CATALOG).clip
  approx(sampleMotionClip(noFade, 0, { ParamAngleZ: 7 }).params.ParamAngleZ, 7)
})

test('sampleMotionClip：舞台/镜头轨道与参数共享同一归一化时间轴，结束保持最终态，restore 才回基线', () => {
  const clip = compileMotionProgram(richProgram({ fadeInMs: 0, fadeOutMs: 0 }), CATALOG).clip
  const T = 2600
  const at = (u) => sampleMotionClip(clip, T * u, { ParamAngleZ: 0, ParamArmRA: 0, ParamEyeLOpen: 1 })

  const s0 = at(0)
  approx(s0.stage.x, -0.9); approx(s0.stage.scale, 0.95); approx(s0.stage.y, 0)
  approx(s0.camera.zoom, 1); approx(s0.camera.x, 0); approx(s0.camera.y, 0)
  assert.equal(s0.camera.preset, undefined)
  assert.deepEqual(s0.events, [])
  // 参数也在同一时刻起势：ParamAngleZ v=0（v=0）；ParamArmRA override v=0 → neutral 0
  approx(s0.params.ParamAngleZ, 0)
  approx(s0.params.ParamArmRA, 0)
  approx(s0.params.ParamEyeLOpen, 1)

  // u=0.175 位于 stage x/scale 首段 [0,0.35] 中点：s=.5，easeOutCubic=.875
  const s175 = at(0.175)
  approx(s175.stage.x, -0.9 + 0.7 * 0.875)
  approx(s175.stage.scale, 0.95 + 0.1 * 0.875)
  // u=0.2 位于 camera zoom [0,0.4] 中点 s=.5 → .875；camera x [0.1,0.6] s=.2 → easeInOutCubic=.032
  approx(at(0.2).camera.zoom, 1 + 0.18 * 0.875)
  approx(at(0.2).camera.x, 0.18 * 0.032)
  approx(at(0.2).camera.y, 0)
  // 参数轨同时推进：u=.2 在 ParamAngleZ 第一段 [0,0.2] 末尾 v=.7 → target=21；additive base0 → 21
  approx(at(0.2).params.ParamAngleZ, 21)
  // u=.2 时 ParamArmRA 在 [0,0.25]（离开 key0 的 easing 为 linear）的 s=.8 → v=.8*.8=.64 → target .64
  approx(at(0.2).params.ParamArmRA, 0.64)

  // u=0.5：stage x 首段已结束于 -0.2，第二段 0.65 尚未开始 → 保持 -0.2；camera x [0.1,0.6] s=.8 → .968
  const s500 = at(0.5)
  approx(s500.stage.x, -0.2)
  approx(s500.stage.scale, 1.05)
  approx(s500.camera.zoom, 1.18)
  approx(s500.camera.x, 0.18 * 0.968)
  // events 累计到 u=.5：包含 0.12 一条
  assert.deepEqual(s500.events.map((e) => e.at), [0.12])

  // u=0.65：stage x 第二段刚起步 s=0 → -0.2；u=0.825 s=.5 easeInCubic(.5)=.125 → -0.2+1.2*.125=-0.05
  approx(at(0.65).stage.x, -0.2)
  approx(at(0.825).stage.x, -0.2 + 1.2 * 0.125)
  // 末态：stage x=1, scale=1.05；camera zoom=1.18, x=.18；events 两条
  const s1 = at(1)
  approx(s1.stage.x, 1); approx(s1.stage.scale, 1.05); approx(s1.stage.y, 0)
  approx(s1.camera.zoom, 1.18); approx(s1.camera.x, 0.18)
  assert.deepEqual(s1.events.map((e) => e.at), [0.12, 0.68])
  // 超过时长仍停在最终态（除非 restore）
  const sBeyond = sampleMotionClip(clip, T * 10, {})
  approx(sBeyond.stage.x, 1); approx(sBeyond.camera.zoom, 1.18)

  // restore:true 时结束后回默认基线与镜头
  const restoreClip = compileMotionProgram(richProgram({ restore: true, fadeInMs: 0, fadeOutMs: 0 }), CATALOG).clip
  const rEnd = sampleMotionClip(restoreClip, T, {})
  assert.deepEqual(rEnd.stage, { x: 0, y: 0, scale: 1 })
  assert.deepEqual(rEnd.camera, { zoom: 1, x: 0, y: 0 })
  const rMid = sampleMotionClip(restoreClip, T * 0.2, {})
  approx(rMid.camera.zoom, 1 + 0.18 * 0.875)

  // preset 事件：在 at 之后才出现在 camera.preset（走 events，不在 cameraTracks 里写 preset）
  const withPreset = compileMotionProgram(richProgram({
    fadeInMs: 0, fadeOutMs: 0,
    events: [{ at: 0.5, op: 'preset', name: 'face' }, { at: 0.7, op: 'emotion', name: 'gentle' }],
  }), CATALOG).clip
  assert.equal(sampleMotionClip(withPreset, T * 0.49, {}).camera.preset, undefined)
  assert.equal(sampleMotionClip(withPreset, T * 0.5, {}).camera.preset, 'face')
  assert.equal(sampleMotionClip(withPreset, T, {}).camera.preset, 'face')
  assert.deepEqual(sampleMotionClip(withPreset, T, {}).events.map((e) => e.op), ['preset', 'emotion'])
})

test('sampleMotionClip：未知 control 忽略，不输出 NaN；空/非法 clip 安全', () => {
  const clip = compileMotionProgram(baseProgram(), CATALOG).clip
  // 往已编译 clip 里注入脏轨：未知 id、缺 control、controlIndex=-1、keys 含 NaN
  const dirty = {
    ...clip,
    tracks: [
      ...clip.tracks,
      { control: 'ParamGhost', controlIndex: -1, blend: 'additive', min: -1, max: 1, neutral: 0, keys: [[0, 0], [0.5, 1], [1, 0]] },
      { control: '', blend: 'additive', min: -1, max: 1, neutral: 0, keys: [[0, 0], [0.5, 1], [1, 0]] },
      { blend: 'additive', keys: [[0, 0], [0.5, 1], [1, 0]] },
      { control: 'ParamAngleZ', controlIndex: 2, blend: 'additive', min: -30, max: 30, neutral: 0, keys: [[0, NaN], [0.5, NaN], [1, 0]] },
    ],
  }
  const s = sampleMotionClip(dirty, 500, { ParamGhost: 9 })
  assert.ok(!('ParamGhost' in s.params))
  assert.ok(!('' in s.params))
  for (const v of Object.values(s.params)) assert.ok(Number.isFinite(v))
  for (const v of Object.values(s.stage)) assert.ok(Number.isFinite(v))
  for (const v of Object.values(s.camera)) if (typeof v === 'number') assert.ok(Number.isFinite(v))
  // 非法 clip
  for (const bad of [null, undefined, {}, { durationMs: 1000, tracks: 'x' }]) {
    const r = sampleMotionClip(bad, NaN, null)
    assert.deepEqual(r, { params: {}, stage: { x: 0, y: 0, scale: 1 }, camera: { zoom: 1, x: 0, y: 0 }, events: [] })
  }
})

test('createClipMixer：优先级、同 control 混合顺序、重复 seq 幂等、取消/过期清理、事件只触发一次', () => {
  let now = 1000
  const mixer = createClipMixer({ clock: () => now })
  const mk = (tracks, extra = {}) => compileMotionProgram(baseProgram({ tracks, ...extra }), CATALOG).clip
  const highOverride = mk([track('ParamArmRA', 'override', [[0, 0], [0.5, 0.5], [1, 0]])], { priority: 3 })
  const lowAdditive = mk([track('ParamArmRA', 'additive', [[0, 0], [0.5, 0.6], [1, 0]])], { priority: 1 })
  // 先 push 高优先级，再 push 低优先级；采样必须按 priority 从低到高：
  // 低 additive base 0 + target(.6) = .6；高 override target(.5) w=1 → .5
  const h = mixer.push(highOverride, { seq: 10, source: 'llm', turn: 1, step: 2 })
  assert.equal(h.ok, true); assert.equal(h.duplicate, false)
  const l = mixer.push(lowAdditive, { seq: 11, source: 'director' })
  assert.equal(l.ok, true)
  assert.equal(mixer.size(), 2)
  let s = mixer.sample(now + 500, {})
  approx(s.params.ParamArmRA, 0.5)
  // 重复 seq 幂等：list 不变、不重启、不重复叠加；即使同 seq 换 clip 也被忽略
  const dup = mixer.push(highOverride, { seq: 10, source: 'llm' })
  assert.equal(dup.ok, true); assert.equal(dup.duplicate, true)
  assert.equal(mixer.size(), 2)
  approx(mixer.sample(now + 500, {}).params.ParamArmRA, 0.5)

  // 反过来：低优先级 override、高优先级 additive → 低写入 .5，高再加 target(.5) → 1.0 clamp
  mixer.clear()
  now = 2000
  const lowOverride = mk([track('ParamArmRA', 'override', [[0, 0], [0.5, 0.5], [1, 0]])], { priority: 0 })
  const highAdd = mk([track('ParamArmRA', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])], { priority: 3 })
  mixer.push(highAdd, { seq: 'a' })
  mixer.push(lowOverride, { seq: 'b' })
  s = mixer.sample(now + 500, { ParamArmRA: 0 })
  approx(s.params.ParamArmRA, 1.0)

  // 同优先级：后 push 的 override 覆盖先 push 的
  mixer.clear(); now = 3000
  const o1 = mk([track('ParamArmRA', 'override', [[0, 0], [0.5, 0.2], [1, 0]])], { priority: 2 })
  const o2 = mk([track('ParamArmRA', 'override', [[0, 0], [0.5, 0.6], [1, 0]])], { priority: 2 })
  mixer.push(o1, { seq: 1 })
  mixer.push(o2, { seq: 2 })
  approx(mixer.sample(now + 500, {}).params.ParamArmRA, 0.6)

  // 取消：cancel(seq) 后高优先级移除，只剩低优先级结果 .6（在上一组 clear 前重设）
  mixer.clear(); now = 4000
  const hi = mk([track('ParamArmRA', 'override', [[0, 0], [0.5, 0.9], [1, 0]])], { priority: 3 })
  const lo = mk([track('ParamArmRA', 'additive', [[0, 0], [0.5, 0.4], [1, 0]])], { priority: 1 })
  mixer.push(hi, { seq: 21, source: 'llm', turn: 5 })
  mixer.push(lo, { seq: 22, source: 'director', turn: 6 })
  approx(mixer.sample(now + 500, {}).params.ParamArmRA, 0.9)
  const c1 = mixer.cancel(21)
  assert.equal(c1.cancelled, 1)
  assert.equal(mixer.size(), 1)
  approx(mixer.sample(now + 500, {}).params.ParamArmRA, 0.4)
  // cancel({reason}) 无过滤字段 → 取消全部
  const c2 = mixer.cancel({ reason: 'reset' })
  assert.equal(c2.cancelled, 1)
  assert.equal(c2.reason, 'reset')
  assert.equal(mixer.size(), 0)
  assert.deepEqual(mixer.sample(now + 500, {}), { params: {}, stage: { x: 0, y: 0, scale: 1 }, camera: { zoom: 1, x: 0, y: 0 }, events: [] })

  // 按 source/turn 过滤取消
  mixer.push(hi, { seq: 31, source: 'director', turn: 7 })
  mixer.push(lo, { seq: 32, source: 'llm', turn: 7 })
  const c3 = mixer.cancel({ source: 'director' })
  assert.equal(c3.cancelled, 1)
  assert.equal(mixer.size(), 1)
  assert.equal(mixer.cancel({ turn: 7 }).cancelled, 1)
  assert.equal(mixer.size(), 0)

  // 结束清理 + 到期恢复基线 + 重复 seq 即使结束也不再接受（迟到回放保护）
  mixer.clear(); now = 5000
  mixer.push(mk([track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])], { durationMs: 1000 }), { seq: 77, source: 'llm' })
  approx(mixer.sample(now + 500, { ParamAngleZ: 5 }).params.ParamAngleZ, 29)
  assert.equal(mixer.size(), 1)
  // 到结尾这一帧：恢复基线并清理
  assert.deepEqual(mixer.sample(now + 1000, { ParamAngleZ: 5 }).params, { ParamAngleZ: 5 })
  assert.equal(mixer.size(), 0)
  const late = mixer.push(mk([track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])], { durationMs: 1000 }), { seq: 77 })
  assert.equal(late.duplicate, true)
  assert.equal(mixer.size(), 0)
  // 过期清理：ttlMs 300 < duration 1000
  now = 6000
  mixer.push(mk([track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])], { durationMs: 1000 }), { seq: 88, ttlMs: 300 })
  assert.equal(mixer.sample(now + 100, { ParamAngleZ: 5 }).params.ParamAngleZ > 5, true)
  // TTL 过期后条目被清理，不再输出该 control 的覆盖值（空 params 即回到调用方基线）
  assert.deepEqual(mixer.sample(now + 300, { ParamAngleZ: 5 }).params, {})
  assert.equal(mixer.size(), 0)

  // 事件只在首次跨过时触发一次；stage/camera 高优先级不触碰的属性不覆盖低优先级结果
  mixer.clear(); now = 7000
  const withEv = compileMotionProgram(baseProgram({
    durationMs: 1000, priority: 1,
    events: [{ at: 0.12, op: 'expression', name: 'smile' }, { at: 0.68, op: 'emotion', name: 'gentle' }],
    stageTracks: [{ property: 'x', from: -0.8, to: -0.2, start: 0, end: 1, easing: 'linear' }],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'linear' }],
  }), CATALOG).clip
  // 共享 mixer 的抢占语义：高优先级与低优先级同 control 冲突会整条 steal 淡出；
  // 这里为验证「高优先级不触碰的 stage/camera/事件不被重置」，改用不冲突的 ParamArmRA 轨。
  const higherNoStage = compileMotionProgram(baseProgram({
    durationMs: 1000, priority: 3,
    tracks: [track('ParamArmRA', 'additive', [[0, 0], [0.5, 0.5], [1, 0]])],
  }), CATALOG).clip
  mixer.push(withEv, { seq: 41, source: 'director' })
  mixer.push(higherNoStage, { seq: 42, source: 'llm' })
  let e1 = mixer.sample(now + 200)
  assert.deepEqual(e1.events.map((e) => e.name), ['smile'])
  approx(e1.stage.x, -0.68) // 高优先级无 stage 轨，不重置低优先级的舞台/镜头
  approx(e1.camera.zoom, 1.04)
  assert.ok(e1.params.ParamAngleZ > 0)
  let e2 = mixer.sample(now + 250)
  assert.deepEqual(e2.events, [], '同一事件不重复触发')
  let e3 = mixer.sample(now + 700)
  assert.deepEqual(e3.events.map((e) => e.name), ['gentle'])
  let e4 = mixer.sample(now + 1000)
  assert.deepEqual(e4.events, [])
  assert.equal(mixer.size(), 0)

  // 循环 clip 在 TTL 内按周期回绕；clear 清空
  mixer.clear(); now = 8000
  const loopClip = mk([track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])], { durationMs: 1000, loop: true })
  mixer.push(loopClip, { seq: 'loop', ttlMs: 5000 })
  approx(mixer.sample(now + 500, {}).params.ParamAngleZ, 24)
  approx(mixer.sample(now + 1500, {}).params.ParamAngleZ, 24)
  approx(mixer.sample(now + 250, {}).params.ParamAngleZ, 12)
  assert.equal(mixer.size(), 1)
  assert.equal(mixer.list().length, 1)
  mixer.clear()
  assert.equal(mixer.size(), 0)
  // push 非法 clip 不抛异常
  const badPush = mixer.push(null, { seq: 1 })
  assert.equal(badPush.ok, false)
})

test('createClipMixer：不传 clock 时 sample 的相对 tMs 可用；sampleMotionClip 接受编译结果包装', () => {
  const compiled = compileMotionProgram(baseProgram({ tracks: [track('ParamAngleZ', 'additive', [[0, 0], [0.5, 0.8], [1, 0]])] }), CATALOG)
  assert.equal(compiled.ok, true)
  // sampleMotionClip 直接接受 compileMotionProgram 的返回值（{ok:true, clip}）或 clip 本体
  approx(sampleMotionClip(compiled, 500, { ParamAngleZ: 0 }).params.ParamAngleZ, 24)
  approx(sampleMotionClip(compiled.clip, 500, { ParamAngleZ: 0 }).params.ParamAngleZ, 24)
  // 不传 clock：push 以 Date.now 记录 startAt，sample(500) 解释为相对 push 的 500ms
  const mixer = createClipMixer()
  const pushed = mixer.push(compiled, { seq: 'rel-1', source: 'test' })
  assert.equal(pushed.ok, true)
  const s = mixer.sample(500, { ParamAngleZ: 0 })
  approx(s.params.ParamAngleZ, 24)
  assert.equal(mixer.size(), 1)
  const end = mixer.sample(1000, { ParamAngleZ: 0 })
  approx(end.params.ParamAngleZ, 0)
  assert.equal(mixer.size(), 0)
})
