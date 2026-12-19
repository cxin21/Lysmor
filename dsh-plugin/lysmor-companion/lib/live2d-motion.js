import { ease, sampleKeys } from './live2d-sampling-core.js'
import { DEFAULT_STAGE, DEFAULT_CAMERA, STAGE_RANGES, CAMERA_RANGES, sampleMotionClip, sampleClip, createClipMixer } from './live2d-mixer-core.js'
/**
 * Live2D 自由动作协议的纯函数核心（P1/P2）：
 *   - MotionProgram / MotionClip / 实时 cue 的 schema 常量与限值；
 *   - validateMotionProgram / validateRealtimeCues / compileMotionProgram；
 *   - 确定性采样 ease / sampleKeys / sampleMotionClip 与运行时混合器 createClipMixer。
 *
 * 本文件是纯 ESM：不依赖 DOM、Node 内置模块、网络或任何第三方库，宿主与浏览器可共用。
 * 所有校验失败都返回 { ok:false, code, retry_reason, path, ... }；不修改输入、不静默截断越界值。
 *
 * 采样约定（与设计 §8/§9/§10 对齐，并明确实现细节）：
 *   - 关键帧 [t, v, easing?]：t 为归一化时间 0..1，v 为归一化幅度 -1..1；
 *     easing 附属在“离开该关键帧”的区段上（key i 的 easing 控制 [t_i, t_{i+1}]），缺省 linear。
 *   - target(v) = neutral + v * (v >= 0 ? (max - neutral) : (neutral - min))，再夹紧 [min,max]。
 *   - override：base + (target - base) * w；additive：base + (target - neutral) * w；w 为淡入淡出权重。
 *   - fadeIn/fadeOut 为线性包络（两者取较小值）；t<0 / NaN 视为 0，t 超出时长夹紧到 durationMs；
 *     到达 durationMs 时 w=0，override 恢复 base、additive 零增量，随后混合器清理该 clip。
 */

export const SCHEMA_VERSION = 1
export const schemaVersion = SCHEMA_VERSION
export const MOTION_SCHEMA_VERSION = SCHEMA_VERSION
export const PROTOCOL_VERSION = SCHEMA_VERSION

export const ERROR_CODES = Object.freeze([
  'SCHEMA_INVALID', 'UNKNOWN_CONTROL', 'PHYSICS_OUTPUT', 'UNOWNED_OR_LOCKED', 'OUT_OF_RANGE',
  'TIME_INVALID', 'ENDPOINTS_NONZERO', 'TOO_FLAT', 'GESTURE_CONFLICT', 'LIMIT_EXCEEDED', 'UNSUPPORTED_SEMANTIC',
])

/* 采样/混合运行时常量与实现单源在 ./live2d-mixer-core.js（与既有 src/live2d.js 的 STAGE_RANGES / CAMERA_RANGES / STAGE_DEFAULTS 对齐）；本模块 import 后在底部 re-export，保持旧 API。 */
export const CAMERA_PRESETS = Object.freeze(['face', 'bust', 'half', 'full'])

export const EASING_NAMES = Object.freeze(['linear', 'easeIn', 'easeOut', 'easeInOut', 'step', 'easeOutCubic', 'easeInCubic', 'easeInOutCubic'])
export const EASINGS = EASING_NAMES
const EASING_SET = new Set(EASING_NAMES)

export const MOTION_LIMITS = Object.freeze({
  tracks: Object.freeze({ min: 1, max: 24 }),
  keysPerTrack: Object.freeze({ min: 3, max: 24 }),
  totalKeys: 256,
  durationMs: Object.freeze({ min: 500, max: 8000 }),
  fadeMs: Object.freeze({ min: 0, max: 1000 }),
  priority: Object.freeze({ min: 0, max: 3 }),
  nameLength: Object.freeze({ min: 1, max: 64 }),
  stageTracksMax: 8,
  cameraTracksMax: 8,
  eventsMax: 16,
  significance: 0.08,
  realtime: Object.freeze({
    cuesMax: 3,
    tracks: Object.freeze({ min: 1, max: 40 }),
    keysPerTrack: Object.freeze({ min: 3, max: 64 }),
    totalKeys: 512,
    durationMs: Object.freeze({ min: 300, max: 5000 }),
    fadeMs: Object.freeze({ min: 0, max: 1000 }),
    priority: Object.freeze({ min: 0, max: 3 }),
    nameLength: Object.freeze({ min: 1, max: 64 }),
    stageTracksMax: 8,
    cameraTracksMax: 8,
    eventsMax: 16,
  }),
})
export const LIMITS = MOTION_LIMITS
export const REALTIME_LIMITS = MOTION_LIMITS.realtime
export const SIGNIFICANCE_THRESHOLD = MOTION_LIMITS.significance
// 扁平限值别名，便于调用方/测试直接引用（与 MOTION_LIMITS / REALTIME_LIMITS 同源）。
export const MIN_TRACKS = 1
export const MAX_TRACKS = 24
export const MIN_KEYS_PER_TRACK = 3
export const MAX_KEYS_PER_TRACK = 24
export const MAX_TOTAL_KEYS = 256
export const MIN_DURATION_MS = 500
export const MAX_DURATION_MS = 8000
export const MIN_FADE_MS = 0
export const MAX_FADE_MS = 1000
export const MIN_PRIORITY = 0
export const MAX_PRIORITY = 3
export const REALTIME_MAX_CUES = 3
export const REALTIME_MIN_DURATION_MS = 300
export const REALTIME_MAX_DURATION_MS = 5000
export const REALTIME_MAX_TRACKS = 40
export const REALTIME_MAX_KEYS_PER_TRACK = 64
export const REALTIME_MAX_TOTAL_KEYS = 512
export const MOTION_PROTOCOL = Object.freeze({
  schemaVersion: SCHEMA_VERSION,
  limits: MOTION_LIMITS,
  easings: EASING_NAMES,
  stageRanges: STAGE_RANGES,
  cameraRanges: CAMERA_RANGES,
  cameraPresets: CAMERA_PRESETS,
  errorCodes: ERROR_CODES,
})

const PROGRAM_ALLOWED_KEYS = new Set([
  'schemaVersion', 'name', 'durationMs', 'loop', 'fadeInMs', 'fadeOutMs', 'priority',
  'tracks', 'stageTracks', 'cameraTracks', 'events', 'semantic',
  'overrideMouth', 'overrideBlink', 'overrideLook', 'restore',
])
const CUE_META_KEYS = new Set(['type', 'seq', 'turn', 'step', 'sid', 'source'])
const TRACK_KEYS = new Set(['control', 'blend', 'keys'])
const ANIM_TRACK_KEYS = new Set(['property', 'from', 'to', 'start', 'end', 'easing'])
const EVENT_KEYS = new Set(['at', 'op', 'name', 'preset'])
const EVENT_OPS = new Set(['expression', 'emotion', 'preset'])
const STAGE_PROPS = ['x', 'y', 'scale']
const CAMERA_PROPS = ['zoom', 'x', 'y']
const SAFE_EVENT_NAME_RE = /^[A-Za-z0-9_\-\u4e00-\u9fff\p{L}\p{N} ]{1,64}$/u
const DEFAULT_TTL_MS = 15000
const EPS = 1e-9

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v)
}

function fail(code, path, retry_reason, extra) {
  const out = { ok: false, code, retry_reason, path }
  if (extra && typeof extra === 'object') {
    for (const k of Object.keys(extra)) {
      if (extra[k] !== undefined) out[k] = extra[k]
    }
  }
  return out
}

/* 共享采样核心：ease / sampleKeys 单源在 ./live2d-sampling-core.js（Node 与浏览器注入同一源码）。 */
export { ease, sampleKeys }

/* ───────────────────────────── catalog helper ───────────────────────────── */

function buildCatalogView(catalog) {
  const src = isPlainObject(catalog) ? catalog : {}
  const rawControls = Array.isArray(src.controls) ? src.controls : []
  const controls = []
  const controlMap = new Map()
  for (let i = 0; i < rawControls.length; i++) {
    const c = rawControls[i]
    if (!isPlainObject(c) || typeof c.id !== 'string' || !c.id) continue
    if (controlMap.has(c.id)) continue
    controls.push(c)
    controlMap.set(c.id, { control: c, index: i })
  }
  const aliases = isPlainObject(src.aliases) ? src.aliases : (isPlainObject(src.controlAliases) ? src.controlAliases : {})
  const excludedMap = new Map()
  if (Array.isArray(src.excluded)) {
    for (const e of src.excluded) {
      if (isPlainObject(e) && typeof e.id === 'string' && !excludedMap.has(e.id)) excludedMap.set(e.id, String(e.reason || ''))
    }
  }
  const gestureGroups = Array.isArray(src.gestureGroups) ? src.gestureGroups : []
  const capabilities = isPlainObject(src.capabilities) ? src.capabilities : {}
  const supportedProps = Array.isArray(src.supportedProps) ? src.supportedProps.slice()
    : (Array.isArray(capabilities.supportedProps) ? capabilities.supportedProps.slice() : [])
  const significance = isFiniteNumber(src.significance) && src.significance >= 0 ? src.significance : DEFAULT_SIGNIFICANCE()
  return { src, controls, controlMap, aliases, excludedMap, gestureGroups, capabilities, supportedProps, significance }
}

function DEFAULT_SIGNIFICANCE() {
  return MOTION_LIMITS.significance
}

function resolveControl(view, rawId) {
  let entry = view.controlMap.get(rawId)
  if (!entry && typeof view.aliases[rawId] === 'string') {
    const mapped = view.aliases[rawId]
    entry = view.controlMap.get(mapped)
  }
  return entry || null
}

function availableControls(view) {
  const out = []
  for (const c of view.controls) {
    if (typeof c.id !== 'string') continue
    if (c.id === 'ParamMouthOpenY' || c.id === 'PartOpacity' || c.id.startsWith('PartOpacity')) continue
    const drive = c.drive === undefined ? 'normal' : c.drive
    if (drive !== 'normal') continue
    if (c.owner === 'physics-only' || c.owner === 'tts') continue
    out.push(c.id)
    if (out.length >= 80) break
  }
  return out
}

/* ───────────────────────────── semantic capability ───────────────────────────── */

function normalizedSemantic(s) {
  return String(s).trim().toLowerCase().replace(/[\s_]+/g, '-')
}

function semanticDemand(semantic) {
  const raw = String(semantic || '')
  const norm = normalizedSemantic(raw)
  const wantsAnyGrab = /grab-any|pick-any|pickup-any|catch-any|arbitrary-?grab|grab-arbitrary|pick-arbitrary|any-?object-?grab|任意物体抓取|任意抓取|抓取任意/.test(norm)
    || /grab|pick|catch|抓|拿/.test(norm) && /any|arbitrary|任意/.test(norm)
  const wantsWalk = /walk-fullbody|fullbody-walk|full-body-walk|fullbody|full-body|walk|walking|gait|jog|run|dance|走路|行走|步态|全身步态|全身跳舞|跳舞/.test(norm)
  return { wantsAnyGrab, wantsWalk }
}

function checkSemanticSupport(semantic, view) {
  const { wantsAnyGrab, wantsWalk } = semanticDemand(semantic)
  if (!wantsAnyGrab && !wantsWalk) return { ok: true }
  const caps = view.capabilities
  const props = view.supportedProps
  const missing = []
  if (wantsAnyGrab) {
    const grabOk = caps.arbitraryObjectGrab === true
    if (!grabOk) missing.push('任意物体抓取（当前模型只有固定道具表达式，arbitraryObjectGrab=false，没有任意物体挂点/IK）')
  }
  if (wantsWalk) {
    const legs = caps.legControls === undefined ? '' : String(caps.legControls)
    const legsUnverified = /unverified/i.test(legs)
    let walkOk = false
    if (!legsUnverified) {
      if (caps.walk === true || caps.fullBodyWalk === true || caps.walkFullBody === true) walkOk = true
      else if (Array.isArray(caps.supportedSemantics)) {
        const set = new Set(caps.supportedSemantics.map(normalizedSemantic))
        if (set.has('walk-fullbody') || set.has('walk')) walkOk = true
      }
    }
    if (!walkOk) {
      missing.push(`全身步态/走路（legControls=${legs || '未声明'}${legsUnverified ? '，腿部参数仅 parameter-only-unverified' : ''}，walk 未 supported）`)
    }
  }
  if (missing.length === 0) return { ok: true }
  return {
    ok: false,
    retry_reason: `语义 "${semantic}" 当前模型不支持：${missing.join('；')}。当前仅支持上半身参数曲线与固定道具/表情开关（supportedProps=${props.length ? props.join('/') : '无'}）；可用 stage/camera 轨道近似位移或改用模型自带 motion，请不要生成冒充该语义的曲线。`,
    capabilities: caps,
    supportedProps: props,
  }
}

/* ───────────────────────────── validation ───────────────────────────── */

function limitsFor(mode) {
  if (mode === 'cue') {
    const r = MOTION_LIMITS.realtime
    return {
      tracks: r.tracks, keysPerTrack: r.keysPerTrack, totalKeys: r.totalKeys,
      durationMs: r.durationMs, fadeMs: r.fadeMs, priority: r.priority, nameLength: r.nameLength,
      stageTracksMax: r.stageTracksMax, cameraTracksMax: r.cameraTracksMax, eventsMax: r.eventsMax,
    }
  }
  return {
    tracks: MOTION_LIMITS.tracks, keysPerTrack: MOTION_LIMITS.keysPerTrack, totalKeys: MOTION_LIMITS.totalKeys,
    durationMs: MOTION_LIMITS.durationMs, fadeMs: MOTION_LIMITS.fadeMs, priority: MOTION_LIMITS.priority, nameLength: MOTION_LIMITS.nameLength,
    stageTracksMax: MOTION_LIMITS.stageTracksMax, cameraTracksMax: MOTION_LIMITS.cameraTracksMax, eventsMax: MOTION_LIMITS.eventsMax,
  }
}

function getRanges(catalog, view, kind) {
  const base = kind === 'stage' ? STAGE_RANGES : CAMERA_RANGES
  let custom = null
  if (isPlainObject(catalog)) {
    const bag = kind === 'stage' ? catalog.stageRanges : catalog.cameraRanges
    const nested = isPlainObject(catalog.ranges) ? catalog.ranges[kind] : null
    if (isPlainObject(nested)) custom = nested
    else if (isPlainObject(bag)) custom = bag
  }
  const out = {}
  for (const prop of Object.keys(base)) {
    const r = custom && Array.isArray(custom[prop]) ? custom[prop] : null
    out[prop] = r && r.length === 2 && isFiniteNumber(r[0]) && isFiniteNumber(r[1]) && r[1] >= r[0] ? [r[0], r[1]] : base[prop]
  }
  return out
}

function validateAnimTracks(raw, kind, catalog, view, L) {
  if (raw === undefined) return { ok: true, tracks: [] }
  if (!Array.isArray(raw)) return fail('SCHEMA_INVALID', kind, `${kind} 必须是数组`)
  const maxN = kind === 'stageTracks' ? L.stageTracksMax : L.cameraTracksMax
  if (raw.length > maxN) return fail('LIMIT_EXCEEDED', kind, `${kind} 最多 ${maxN} 条，实际 ${raw.length} 条`)
  const props = kind === 'stageTracks' ? STAGE_PROPS : CAMERA_PROPS
  const baseKind = kind === 'stageTracks' ? 'stage' : 'camera'
  const ranges = getRanges(catalog, view, baseKind)
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i]
    const p = `${kind}[${i}]`
    if (!isPlainObject(t)) return fail('SCHEMA_INVALID', p, `${kind} 每条必须是对象`)
    for (const k of Object.keys(t)) {
      if (!ANIM_TRACK_KEYS.has(k)) return fail('SCHEMA_INVALID', `${p}.${k}`, `${kind} 含未知字段 "${k}"；仅允许 property/from/to/start/end/easing`)
    }
    if (typeof t.property !== 'string' || !props.includes(t.property)) {
      return fail('SCHEMA_INVALID', `${p}.property`, `${kind} property 必须是 ${props.join('/')} 之一${kind === 'cameraTracks' && t.property === 'preset' ? '；preset 切换请用 events' : ''}`)
    }
    for (const f of ['from', 'to']) {
      if (!isFiniteNumber(t[f])) return fail('SCHEMA_INVALID', `${p}.${f}`, `${kind}.${f} 必须是有限数字`)
      const [lo, hi] = ranges[t.property]
      if (t[f] < lo || t[f] > hi) {
        return fail('OUT_OF_RANGE', `${p}.${f}`, `${kind}.${t.property}.${f}=${t[f]} 超出允许范围 [${lo}, ${hi}]（不会静默夹紧）`)
      }
    }
    for (const f of ['start', 'end']) {
      if (!isFiniteNumber(t[f])) return fail('SCHEMA_INVALID', `${p}.${f}`, `${kind}.${f} 必须是有限数字`)
    }
    if (t.start < 0 || t.start > 1) return fail('TIME_INVALID', `${p}.start`, `${kind}.start=${t.start} 必须在 [0,1] 内`)
    if (t.end < 0 || t.end > 1) return fail('TIME_INVALID', `${p}.end`, `${kind}.end=${t.end} 必须在 [0,1] 内`)
    if (!(t.end > t.start)) return fail('TIME_INVALID', `${p}.end`, `${kind}.end=${t.end} 必须大于 start=${t.start}`)
    let easing = 'linear'
    if (t.easing !== undefined) {
      if (typeof t.easing !== 'string' || !EASING_SET.has(t.easing)) {
        return fail('SCHEMA_INVALID', `${p}.easing`, `${kind}.easing 仅允许 ${EASING_NAMES.join('/')}`)
      }
      easing = t.easing
    }
    out.push({ property: t.property, from: t.from, to: t.to, start: t.start, end: t.end, easing })
  }
  return { ok: true, tracks: out }
}

function validateEvents(raw, view, L) {
  if (raw === undefined) return { ok: true, events: [] }
  if (!Array.isArray(raw)) return fail('SCHEMA_INVALID', 'events', 'events 必须是数组')
  if (raw.length > L.eventsMax) return fail('LIMIT_EXCEEDED', 'events', `events 最多 ${L.eventsMax} 个，实际 ${raw.length} 个`)
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const ev = raw[i]
    const p = `events[${i}]`
    if (!isPlainObject(ev)) return fail('SCHEMA_INVALID', p, 'event 必须是对象')
    for (const k of Object.keys(ev)) {
      if (!EVENT_KEYS.has(k)) return fail('SCHEMA_INVALID', `${p}.${k}`, `event 含未知字段 "${k}"；仅允许 at/op/name/preset`)
    }
    if (!isFiniteNumber(ev.at)) return fail('SCHEMA_INVALID', `${p}.at`, 'event.at 必须是有限数字')
    if (ev.at < 0 || ev.at > 1) return fail('OUT_OF_RANGE', `${p}.at`, `event.at=${ev.at} 必须在 [0,1] 内`)
    if (typeof ev.op !== 'string' || !EVENT_OPS.has(ev.op)) {
      return fail('SCHEMA_INVALID', `${p}.op`, `event.op 仅允许 ${Array.from(EVENT_OPS).join('/')}`)
    }
    let name
    if (ev.op === 'preset') {
      if (ev.name !== undefined && ev.preset !== undefined && ev.name !== ev.preset) {
        return fail('SCHEMA_INVALID', `${p}.name`, 'event.name 与 event.preset 冲突')
      }
      name = ev.name !== undefined ? ev.name : ev.preset
      if (typeof name !== 'string' || !CAMERA_PRESETS.includes(name)) {
        return fail('SCHEMA_INVALID', `${p}.${ev.name !== undefined ? 'name' : 'preset'}`, `preset 事件仅允许 ${CAMERA_PRESETS.join('/')}`)
      }
    } else {
      if (ev.preset !== undefined) return fail('SCHEMA_INVALID', `${p}.preset`, 'preset 字段仅用于 op="preset" 事件')
      name = ev.name
      if (typeof name !== 'string' || name.length === 0 || name.length > 64 || !SAFE_EVENT_NAME_RE.test(name)) {
        return fail('SCHEMA_INVALID', `${p}.name`, `${ev.op} 事件需要 1..64 字符的安全短名称（字母/数字/中文/下划线/连字符/空格，不得含 URL、脚本或可执行内容）`)
      }
    }
    out.push({ at: ev.at, op: ev.op, name })
  }
  return { ok: true, events: out }
}

function overlapTime(keysA, keysB) {
  const times = new Set()
  for (const k of keysA) if (Array.isArray(k)) times.add(k[0])
  for (const k of keysB) if (Array.isArray(k)) times.add(k[0])
  const ts = Array.from(times).sort((a, b) => a - b)
  for (const t of ts) {
    if (Math.abs(sampleKeys(keysA, t)) > EPS && Math.abs(sampleKeys(keysB, t)) > EPS) return t
  }
  for (let i = 0; i + 1 < ts.length; i++) {
    const mid = (ts[i] + ts[i + 1]) / 2
    if (Math.abs(sampleKeys(keysA, mid)) > EPS && Math.abs(sampleKeys(keysB, mid)) > EPS) return mid
  }
  return null
}

function validateGestureConflicts(validatedTracks, view) {
  const byControl = new Map()
  for (const t of validatedTracks) {
    if (!byControl.has(t.id)) byControl.set(t.id, [])
    byControl.get(t.id).push(t)
  }
  const pairs = []
  const pairSeen = new Set()
  for (const g of view.gestureGroups) {
    if (!isPlainObject(g) || typeof g.id !== 'string' || !g.id) continue
    const others = Array.isArray(g.exclusiveWith) ? g.exclusiveWith : []
    for (const o of others) {
      if (typeof o !== 'string' || !o || o === g.id) continue
      const key = [g.id, o].sort().join('\u0000')
      if (pairSeen.has(key)) continue
      pairSeen.add(key)
      pairs.push([g.id, o])
    }
  }
  for (const [a, b] of pairs) {
    const ta = byControl.get(a); const tb = byControl.get(b)
    if (!ta || !tb) continue
    for (const x of ta) {
      for (const y of tb) {
        const at = overlapTime(x.keys, y.keys)
        if (at !== null) {
          const second = x.index >= y.index ? x : y
          const first = second === x ? y : x
          return fail('GESTURE_CONFLICT', `tracks[${second.index}].control`,
            `${first.id} 与 ${second.id} 互斥（手势/道具开关），在归一化时间 ${Number(at.toFixed(4))} 同时非零；请分相位切换并让交接处回到 0，不要同时驱动互斥手势`,
            { conflict: { a: first.id, b: second.id, at } })
        }
      }
    }
  }
  return null
}

function validateMotion(input, catalog, mode, cueIndex) {
  const withCue = (res) => {
    if (cueIndex !== undefined && res && res.ok === false) res.cueIndex = cueIndex
    return res
  }
  const L = limitsFor(mode)
  if (!isPlainObject(input)) return withCue(fail('SCHEMA_INVALID', '', `${mode === 'cue' ? 'cue' : 'program'} 必须是 JSON 对象`))
  const view = buildCatalogView(catalog)

  // 1) 顶层白名单（防注入）
  for (const k of Object.keys(input)) {
    if (!PROGRAM_ALLOWED_KEYS.has(k) && !(mode === 'cue' && CUE_META_KEYS.has(k))) {
      return withCue(fail('SCHEMA_INVALID', k, `未知顶层字段 "${k}"；仅允许 ${Array.from(PROGRAM_ALLOWED_KEYS).concat(mode === 'cue' ? Array.from(CUE_META_KEYS) : []).join('/')}`))
    }
  }

  // 2) 标量 schema
  if (mode === 'program') {
    if (input.schemaVersion === undefined) return withCue(fail('SCHEMA_INVALID', 'schemaVersion', '缺少 schemaVersion（必须为 1）'))
    if (input.schemaVersion !== SCHEMA_VERSION) return withCue(fail('SCHEMA_INVALID', 'schemaVersion', `schemaVersion 必须为 ${SCHEMA_VERSION}，实际 ${JSON.stringify(input.schemaVersion)}`))
  } else {
    if (input.schemaVersion !== undefined && input.schemaVersion !== SCHEMA_VERSION) {
      return withCue(fail('SCHEMA_INVALID', 'schemaVersion', `schemaVersion 必须为 ${SCHEMA_VERSION}`))
    }
    if (input.type !== undefined && input.type !== 'cue') return withCue(fail('SCHEMA_INVALID', 'type', '实时 cue 的 type 只能是 "cue"'))
    if (input.seq !== undefined && !(isFiniteNumber(input.seq) || (typeof input.seq === 'string' && input.seq.length > 0))) {
      return withCue(fail('SCHEMA_INVALID', 'seq', 'seq 必须是有限数字或非空字符串'))
    }
    for (const k of ['turn', 'step']) {
      if (input[k] !== undefined && !isFiniteNumber(input[k])) return withCue(fail('SCHEMA_INVALID', k, `${k} 必须是有限数字`))
    }
    if (input.source !== undefined && (typeof input.source !== 'string' || input.source.length > 64)) {
      return withCue(fail('SCHEMA_INVALID', 'source', 'source 必须是不超过 64 字符的字符串'))
    }
    if (input.sid !== undefined && (typeof input.sid !== 'string' || input.sid.length === 0 || input.sid.length > 128)) {
      return withCue(fail('SCHEMA_INVALID', 'sid', 'sid 必须是 1..128 字符的字符串'))
    }
  }
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || input.name.length < L.nameLength.min || input.name.length > L.nameLength.max) {
      return withCue(fail('SCHEMA_INVALID', 'name', `name 必须是 ${L.nameLength.min}..${L.nameLength.max} 字符的字符串`))
    }
  }
  if (!isFiniteNumber(input.durationMs)) return withCue(fail('SCHEMA_INVALID', 'durationMs', '缺少 durationMs 或不是有限数字'))
  if (input.durationMs < L.durationMs.min || input.durationMs > L.durationMs.max) {
    return withCue(fail('LIMIT_EXCEEDED', 'durationMs', `durationMs=${input.durationMs} 超出允许范围 ${L.durationMs.min}..${L.durationMs.max}`))
  }
  if (input.loop !== undefined && typeof input.loop !== 'boolean') return withCue(fail('SCHEMA_INVALID', 'loop', 'loop 必须是 boolean'))
  for (const f of ['fadeInMs', 'fadeOutMs']) {
    if (input[f] === undefined) continue
    if (!isFiniteNumber(input[f])) return withCue(fail('SCHEMA_INVALID', f, `${f} 必须是有限数字`))
    if (input[f] < L.fadeMs.min || input[f] > L.fadeMs.max) {
      return withCue(fail('LIMIT_EXCEEDED', f, `${f}=${input[f]} 超出允许范围 ${L.fadeMs.min}..${L.fadeMs.max}`))
    }
  }
  if (input.priority !== undefined) {
    if (!isFiniteNumber(input.priority)) return withCue(fail('SCHEMA_INVALID', 'priority', 'priority 必须是有限数字'))
    if (!Number.isInteger(input.priority) || input.priority < L.priority.min || input.priority > L.priority.max) {
      return withCue(fail('LIMIT_EXCEEDED', 'priority', `priority=${input.priority} 必须是 ${L.priority.min}..${L.priority.max} 的整数`))
    }
  }
  for (const f of ['overrideMouth', 'overrideBlink', 'overrideLook', 'restore']) {
    if (input[f] !== undefined && typeof input[f] !== 'boolean') return withCue(fail('SCHEMA_INVALID', f, `${f} 必须是 boolean`))
  }
  if (input.semantic !== undefined) {
    if (typeof input.semantic !== 'string' || input.semantic.length === 0 || input.semantic.length > 128) {
      return withCue(fail('SCHEMA_INVALID', 'semantic', 'semantic 必须是 1..128 字符的字符串'))
    }
  }

  // 3) 语义能力（模型做不到的目标直接拒绝，不生成垃圾曲线）
  if (typeof input.semantic === 'string') {
    const sem = checkSemanticSupport(input.semantic, view)
    if (!sem.ok) return withCue(fail('UNSUPPORTED_SEMANTIC', 'semantic', sem.retry_reason, { capabilities: sem.capabilities, supportedProps: sem.supportedProps }))
  }

  // 4) tracks 数量/类型上限
  if (!Array.isArray(input.tracks)) return withCue(fail('SCHEMA_INVALID', 'tracks', '缺少 tracks 或 tracks 不是数组'))
  if (input.tracks.length < L.tracks.min || input.tracks.length > L.tracks.max) {
    return withCue(fail('LIMIT_EXCEEDED', 'tracks', `tracks 数量必须在 ${L.tracks.min}..${L.tracks.max} 之间，实际 ${input.tracks.length}`))
  }

  const validatedTracks = []
  let totalKeys = 0
  for (let i = 0; i < input.tracks.length; i++) {
    const tr = input.tracks[i]
    const p = `tracks[${i}]`
    if (!isPlainObject(tr)) return withCue(fail('SCHEMA_INVALID', p, 'track 必须是对象'))
    for (const k of Object.keys(tr)) {
      if (!TRACK_KEYS.has(k)) return withCue(fail('SCHEMA_INVALID', `${p}.${k}`, `track 含未知字段 "${k}"；仅允许 control/blend/keys`))
    }
    if (typeof tr.control !== 'string' || tr.control.length === 0 || tr.control.length > 96) {
      return withCue(fail('SCHEMA_INVALID', `${p}.control`, 'track.control 必须是非空字符串（catalog 控制 ID 或语义别名）'))
    }
    if (tr.blend !== 'additive' && tr.blend !== 'override') {
      return withCue(fail('SCHEMA_INVALID', `${p}.blend`, `track.blend 必须是 "additive" 或 "override"，实际 ${JSON.stringify(tr.blend)}`))
    }

    // 控制归属：先处理永远拒绝的参数
    const rawId = tr.control
    if (rawId === 'PartOpacity' || rawId.startsWith('PartOpacity')) {
      return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, 'PartOpacity 类透明/部件控制不可直写；请驱动主姿势参数或使用模型自带表情/motion'))
    }
    if (rawId === 'ParamMouthOpenY') {
      return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, 'ParamMouthOpenY（口型开合）由 TTS 播放电平独占驱动，clip 不可声明覆盖（顶层 overrideMouth:true 也不适用）；请改用 ParamMouthForm 等表情参数'))
    }
    const exReason = view.excludedMap.get(rawId) || ''
    if (/physics-output/i.test(exReason)) {
      return withCue(fail('PHYSICS_OUTPUT', `${p}.control`, `控制 "${rawId}" 是 physics3 物理输出参数，由物理引擎驱动；请改驱动其输入主姿态参数`))
    }
    if (/part-opacity/i.test(exReason)) {
      return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 属于 PartOpacity 直写，已被 catalog 排除；请改用主姿势/表情参数`))
    }
    const entry = resolveControl(view, rawId)
    if (!entry) {
      return withCue(fail('UNKNOWN_CONTROL', `${p}.control`, `当前模型 catalog 中没有控制 "${rawId}"；请查 op=rig 的可用控制（可用控制见 availableControls）`, { availableControls: availableControls(view) }))
    }
    const ctrl = entry.control
    const drive = ctrl.drive === undefined ? 'normal' : ctrl.drive
    if (drive !== 'normal' || ctrl.owner === 'physics-only') {
      return withCue(fail('PHYSICS_OUTPUT', `${p}.control`, `控制 "${rawId}" 由物理驱动（drive=${drive}, owner=${ctrl.owner || ''}），不能由外部 clip 直接写入；请改驱动主姿态参数`))
    }
    const owner = ctrl.owner === undefined ? 'clip' : ctrl.owner
    if (owner === 'tts') {
      if (ctrl.id === 'ParamMouthOpenY' || rawId === 'ParamMouthOpenY') {
        return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 是 ParamMouthOpenY（口型开合），由 TTS 播放电平独占驱动，clip 不可声明覆盖（顶层 overrideMouth:true 也不适用）；请改用 ParamMouthForm 等表情参数`))
      }
      if (input.overrideMouth !== true) {
        return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 归 TTS 所有，需在顶层显式声明 overrideMouth:true 才允许短时覆盖（ParamMouthOpenY 永远除外）；请改用 ParamMouthForm 等表情参数`))
      }
    } else if (owner === 'runtime') {
      if (input.overrideBlink !== true) {
        return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 默认归运行时（眨眼等），需在顶层显式声明 overrideBlink:true 才允许短时覆盖`))
      }
    } else if (owner === 'look') {
      if (input.overrideLook !== true) {
        return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 归视线/跟随基线（look），需在顶层显式声明 overrideLook:true 才允许覆盖，结束时归还`))
      }
    } else if (owner !== 'clip') {
      return withCue(fail('UNOWNED_OR_LOCKED', `${p}.control`, `控制 "${rawId}" 的 owner="${owner}" 不允许自由 clip 写入`))
    }

    if (!Array.isArray(tr.keys)) return withCue(fail('SCHEMA_INVALID', `${p}.keys`, 'track.keys 必须是 [t, v, easing?] 关键帧数组'))
    const kcount = tr.keys.length
    if (kcount < L.keysPerTrack.min || kcount > L.keysPerTrack.max) {
      return withCue(fail('LIMIT_EXCEEDED', `${p}.keys`, `每条 track 需要 ${L.keysPerTrack.min}..${L.keysPerTrack.max} 个关键帧，实际 ${kcount} 个`))
    }
    totalKeys += kcount
    if (totalKeys > L.totalKeys) {
      return withCue(fail('LIMIT_EXCEEDED', `${p}.keys`, `关键帧总数 ${totalKeys} 超过上限 ${L.totalKeys}`))
    }
    const parsed = new Array(kcount)
    for (let j = 0; j < kcount; j++) {
      const kp = `${p}.keys[${j}]`
      const k = tr.keys[j]
      if (!Array.isArray(k) || (k.length !== 2 && k.length !== 3)) {
        return withCue(fail('SCHEMA_INVALID', kp, '关键帧必须是 [t, v] 或 [t, v, easing]'))
      }
      if (!isFiniteNumber(k[0])) return withCue(fail('SCHEMA_INVALID', kp, '关键帧时间 t 必须是有限数字'))
      if (!isFiniteNumber(k[1])) return withCue(fail('SCHEMA_INVALID', kp, '关键帧值 v 必须是有限数字'))
      let easing = 'linear'
      if (k.length === 3) {
        if (typeof k[2] !== 'string' || !EASING_SET.has(k[2])) {
          return withCue(fail('SCHEMA_INVALID', kp, `关键帧 easing 仅允许 ${EASING_NAMES.join('/')}`))
        }
        easing = k[2]
      }
      parsed[j] = { t: k[0], v: k[1], easing }
    }
    if (parsed[0].t !== 0) return withCue(fail('TIME_INVALID', `${p}.keys[0]`, `track "${rawId}" 首帧时间必须为 0，实际 ${parsed[0].t}`))
    for (let j = 1; j < kcount; j++) {
      if (!(parsed[j].t > parsed[j - 1].t)) {
        return withCue(fail('TIME_INVALID', `${p}.keys[${j}]`, `track "${rawId}" 的关键帧时间必须严格递增：keys[${j}].t=${parsed[j].t} 不大于前一帧 ${parsed[j - 1].t}`))
      }
    }
    if (parsed[kcount - 1].t !== 1) return withCue(fail('TIME_INVALID', `${p}.keys[${kcount - 1}]`, `track "${rawId}" 末帧时间必须为 1，实际 ${parsed[kcount - 1].t}`))
    for (let j = 0; j < kcount; j++) {
      const v = parsed[j].v
      if (v < -1 || v > 1) {
        return withCue(fail('OUT_OF_RANGE', `${p}.keys[${j}]`, `control ${rawId} 第 ${j} 帧归一化值 ${v} 超出允许范围 [-1,1]；请修改数值（不会静默夹紧）`))
      }
    }
    if (parsed[0].v !== 0) return withCue(fail('ENDPOINTS_NONZERO', `${p}.keys[0]`, `track "${rawId}" 首帧 v 必须为 0（实际 ${parsed[0].v}）；请从中性位起势`))
    if (parsed[kcount - 1].v !== 0) return withCue(fail('ENDPOINTS_NONZERO', `${p}.keys[${kcount - 1}]`, `track "${rawId}" 末帧 v 必须为 0（实际 ${parsed[kcount - 1].v}）；请在尾部补 [1,0]`))
    let peak = 0
    for (let j = 1; j < kcount - 1; j++) {
      const a = Math.abs(parsed[j].v)
      if (a > peak) peak = a
    }
    if (!(peak >= view.significance)) {
      return withCue(fail('TOO_FLAT', `${p}.keys`, `track "${rawId}" 动作幅度不足：中间帧最大 |v|=${peak} < 显著阈值 ${view.significance}；请给出至少一个 |v|>=${view.significance} 的非零峰值`))
    }
    validatedTracks.push({ index: i, rawId, id: ctrl.id, keys: parsed.map((k) => [k.t, k.v, k.easing]), blend: tr.blend })
  }

  // 5) 互斥手势同相位检查
  const conflict = validateGestureConflicts(validatedTracks, view)
  if (conflict) return withCue(conflict)

  // 6) stageTracks / cameraTracks / events
  const st = validateAnimTracks(input.stageTracks, 'stageTracks', catalog, view, L)
  if (!st.ok) return withCue(st)
  const ct = validateAnimTracks(input.cameraTracks, 'cameraTracks', catalog, view, L)
  if (!ct.ok) return withCue(ct)
  const ev = validateEvents(input.events, view, L)
  if (!ev.ok) return withCue(ev)

  return { ok: true, program: input }
}

/**
 * 校验 MotionProgram。成功返回 {ok:true, program}（不修改输入）；失败返回 {ok:false, code, retry_reason, path, ...}。
 */
export function validateMotionProgram(program, catalog) {
  return validateMotion(program, catalog, 'program', undefined)
}

/**
 * 校验实时 cue 批次：{cues:[...]}，最多 3 个 cue；每条 cue 的时长/轨道/关键帧限值使用实时档（300..5000ms、40 轨、64 keys/轨、总 512 keys）。
 * 失败结构带 cueIndex（批级错误无 cueIndex）。成功返回 {ok:true, cues}。
 */
export function validateRealtimeCues(payload, catalog) {
  if (!isPlainObject(payload)) return fail('SCHEMA_INVALID', '', '实时 cue 负载必须是 {cues:[...]} 对象')
  for (const k of Object.keys(payload)) {
    if (k !== 'cues') return fail('SCHEMA_INVALID', k, `实时 cue 批次含未知字段 "${k}"；仅允许 cues`)
  }
  if (!Array.isArray(payload.cues)) return fail('SCHEMA_INVALID', 'cues', '缺少 cues 数组')
  if (payload.cues.length < 1 || payload.cues.length > MOTION_LIMITS.realtime.cuesMax) {
    return fail('LIMIT_EXCEEDED', 'cues', `每批 cue 数量必须在 1..${MOTION_LIMITS.realtime.cuesMax} 之间，实际 ${payload.cues.length}`)
  }
  for (let i = 0; i < payload.cues.length; i++) {
    const res = validateMotion(payload.cues[i], catalog, 'cue', i)
    if (!res.ok) return res
  }
  return { ok: true, cues: payload.cues }
}

function resolveRange(ctrl, trackForCompiled) {
  let min = ctrl && isFiniteNumber(ctrl.min) ? ctrl.min : (isFiniteNumber(trackForCompiled && trackForCompiled.min) ? trackForCompiled.min : -1)
  let max = ctrl && isFiniteNumber(ctrl.max) ? ctrl.max : (isFiniteNumber(trackForCompiled && trackForCompiled.max) ? trackForCompiled.max : 1)
  let neutral = ctrl && isFiniteNumber(ctrl.neutral) ? ctrl.neutral : (isFiniteNumber(trackForCompiled && trackForCompiled.neutral) ? trackForCompiled.neutral : 0)
  if (max < min) { const tmp = min; min = max; max = tmp }
  neutral = clamp(neutral, min, max)
  return { min, max, neutral }
}

function buildClip(program, catalog, mode) {
  const view = buildCatalogView(catalog)
  const tracks = []
  for (const tr of program.tracks) {
    const entry = resolveControl(view, tr.control)
    const ctrl = entry ? entry.control : {}
    const r = resolveRange(ctrl, null)
    const keys = tr.keys.map((k) => [k[0], k[1], k.length === 3 ? k[2] : 'linear'])
    const easingTable = keys.map((k) => k[2])
    tracks.push({
      control: ctrl.id || tr.control,
      rawControl: tr.control,
      controlIndex: entry ? entry.index : -1,
      blend: tr.blend,
      min: r.min,
      max: r.max,
      neutral: r.neutral,
      unit: typeof ctrl.unit === 'string' ? ctrl.unit : null,
      keys,
      easingTable,
    })
  }
  const clip = {
    schemaVersion: SCHEMA_VERSION,
    name: typeof program.name === 'string' ? program.name : (mode === 'cue' && program.seq !== undefined ? `cue-${program.seq}` : ''),
    durationMs: program.durationMs,
    loop: program.loop === true,
    fadeInMs: isFiniteNumber(program.fadeInMs) ? program.fadeInMs : 0,
    fadeOutMs: isFiniteNumber(program.fadeOutMs) ? program.fadeOutMs : 0,
    priority: isFiniteNumber(program.priority) ? program.priority : 2,
    restore: program.restore === true,
    semantic: typeof program.semantic === 'string' ? program.semantic : null,
    source: mode === 'cue' ? (typeof program.source === 'string' ? program.source : 'realtime') : 'program',
    overrides: {
      overrideMouth: program.overrideMouth === true,
      overrideBlink: program.overrideBlink === true,
      overrideLook: program.overrideLook === true,
    },
    // 供采样器丢弃未知/脏 control 的已知控制 ID 集合（客户端热路径不查模型字符串）。
    controlIds: view.controls.map((c) => c.id),
    tracks,
    stageTracks: (Array.isArray(program.stageTracks) ? program.stageTracks : []).map((t) => ({
      property: t.property, from: t.from, to: t.to, start: t.start, end: t.end, easing: t.easing || 'linear',
    })),
    cameraTracks: (Array.isArray(program.cameraTracks) ? program.cameraTracks : []).map((t) => ({
      property: t.property, from: t.from, to: t.to, start: t.start, end: t.end, easing: t.easing || 'linear',
    })),
    events: (Array.isArray(program.events) ? program.events : []).map((ev) => {
      const name = ev.op === 'preset' ? (ev.name !== undefined ? ev.name : ev.preset) : ev.name
      return { at: ev.at, op: ev.op, name }
    }),
  }
  if (mode === 'cue') {
    if (program.seq !== undefined) clip.seq = program.seq
    if (program.turn !== undefined) clip.turn = program.turn
    if (program.step !== undefined) clip.step = program.step
    clip.cue = true
  }
  return clip
}

/**
 * 校验并编译为纯内部 clip（不写模型文件、不碰 DOM/时钟）。
 * 成功 {ok:true, clip}；失败返回 validateMotionProgram 的失败结构。
 * 传入 type:"cue" 的实时 cue 也可编译（使用实时档限值）；{cues:[...]} 批量请用 compileRealtimeCues。
 */
export function compileMotionProgram(program, catalog) {
  const mode = isPlainObject(program) && program.type === 'cue' ? 'cue' : 'program'
  const v = validateMotion(program, catalog, mode, undefined)
  if (!v.ok) return v
  return { ok: true, clip: buildClip(program, catalog, mode) }
}

/** 编译整批实时 cue：成功 {ok:true, clips}；失败带 cueIndex。 */
export function compileRealtimeCues(payload, catalog) {
  const v = validateRealtimeCues(payload, catalog)
  if (!v.ok) return v
  const clips = payload.cues.map((cue, i) => {
    const res = validateMotion(cue, catalog, 'cue', i)
    if (!res.ok) return res
    return buildClip(cue, catalog, 'cue')
  })
  return { ok: true, clips }
}

/* ───────────────────────────── runtime sampling / clip mixer ───────────────────────────── */
/* 运行时采样与混合器单源在 ./live2d-mixer-core.js（Node createClipMixer 与浏览器注入共用同一实现）；此处 re-export 保持旧 API。 */
export { STAGE_RANGES, CAMERA_RANGES, DEFAULT_STAGE, DEFAULT_CAMERA, sampleMotionClip, sampleClip, createClipMixer }
