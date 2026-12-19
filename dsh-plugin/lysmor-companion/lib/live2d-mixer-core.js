/** Live2D 共享纯 clip mixer 运行时（E8/E16 单源，无 DOM/Node/第三方依赖）。
 *  Node 的 src/live2d-motion.js 直接 import 并 re-export；浏览器由 build.mjs 与 sampling-core 一起注入 lib/client.js，
 *  挂到 window.__LYSMOR_SHARED_MIXER__；客户端只保留应用层（写 Cubism 参数/舞台/事件/ack）。
 *  约定：参数/舞台/镜头采样与淡入淡出由 sampleMotionClip 负责；优先级低→高叠加（同优先级按 push 顺序）；
 *  新 clip 与活跃旧 clip 冲突且 priority >= 旧 priority 时旧 clip 进入 steal 淡出（默认 120ms，结束后 cancelled/superseded）；
 *  loop clip 按周期回绕（TTL/取消/抢占仍生效），事件每周期至多触发一次；非 loop 事件整个生命周期只触发一次；
 *  seen 记录在条目完成/过期/取消后转为有界 tombstone（保留窗口 + 容量上限），长跑不增长。 */
import { ease, sampleKeys } from './live2d-sampling-core.js'

export const DEFAULT_STAGE = Object.freeze({ x: 0, y: 0, scale: 1 })
export const DEFAULT_CAMERA = Object.freeze({ zoom: 1, x: 0, y: 0 })
export const STAGE_RANGES = Object.freeze({ x: [-1, 1], y: [-1, 1], scale: [0.6, 1.6] })
export const CAMERA_RANGES = Object.freeze({ zoom: [0.6, 2.2], x: [-1, 1], y: [-1, 1] })
export const MIXER_DEFAULT_TTL_MS = 15000
export const MIXER_STEAL_FADE_MS = 120
export const MIXER_MAX_SEEN = 512
export const MIXER_SEQ_RETENTION_MS = 30000

const EPS = 1e-9
const STAGE_PROPS = ['x', 'y', 'scale']
const CAMERA_PROPS = ['zoom', 'x', 'y']

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v)
}

function normalizeStage(raw, fallback) {
  const base = isPlainObject(fallback) ? fallback : DEFAULT_STAGE
  const src = isPlainObject(raw) ? raw : {}
  const out = {}
  for (const prop of STAGE_PROPS) {
    out[prop] = isFiniteNumber(src[prop]) ? src[prop] : (isFiniteNumber(base[prop]) ? base[prop] : DEFAULT_STAGE[prop])
  }
  return out
}

function normalizeCamera(raw, fallback) {
  const base = isPlainObject(fallback) ? fallback : DEFAULT_CAMERA
  const src = isPlainObject(raw) ? raw : {}
  const out = {}
  for (const prop of CAMERA_PROPS) {
    out[prop] = isFiniteNumber(src[prop]) ? src[prop] : (isFiniteNumber(base[prop]) ? base[prop] : DEFAULT_CAMERA[prop])
  }
  const preset = typeof src.preset === 'string' ? src.preset : (typeof base.preset === 'string' ? base.preset : undefined)
  if (preset !== undefined) out.preset = preset
  return out
}

function lookupBase(baseValues, id, index) {
  if (baseValues === null || baseValues === undefined) return undefined
  if (baseValues instanceof Map) return baseValues.get(id)
  if (Array.isArray(baseValues) || (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(baseValues))) {
    return index >= 0 ? baseValues[index] : undefined
  }
  if (typeof baseValues === 'object' && Object.prototype.hasOwnProperty.call(baseValues, id)) return baseValues[id]
  return undefined
}

function baseValueFor(baseValues, id, index) {
  const b = lookupBase(baseValues, id, index)
  return isFiniteNumber(b) ? b : undefined
}

function sampleRangeTracks(tracks, defaults, ranges, u, finished, restore) {
  const out = { ...defaults }
  if (!Array.isArray(tracks) || tracks.length === 0) return out
  if (finished && restore) return out
  for (const prop of Object.keys(defaults)) {
    if (prop === 'preset') continue
    const list = []
    for (let i = 0; i < tracks.length; i++) {
      const t = tracks[i]
      if (isPlainObject(t) && t.property === prop && isFiniteNumber(t.from) && isFiniteNumber(t.to) && isFiniteNumber(t.start) && isFiniteNumber(t.end)) list.push({ t, i })
    }
    if (list.length === 0) continue
    list.sort((a, b) => (a.t.start - b.t.start) || (a.i - b.i))
    let chosen = null
    for (const item of list) {
      if (u >= item.t.start) chosen = item // start 相同时后面的覆盖前面
    }
    let value
    if (!chosen) {
      value = list[0].t.from // 尚未到第一条轨道的起点：保持其起始值
    } else if (u >= chosen.t.end) {
      value = chosen.t.to // 轨道结束后停在最终值
    } else {
      const span = chosen.t.end - chosen.t.start
      const s = span > 0 ? (u - chosen.t.start) / span : 1
      const e = ease(chosen.t.easing, s)
      value = chosen.t.from + (chosen.t.to - chosen.t.from) * e
    }
    const r = ranges[prop]
    if (Array.isArray(r) && r.length === 2 && isFiniteNumber(r[0]) && isFiniteNumber(r[1])) value = clamp(value, r[0], r[1])
    if (Number.isFinite(value)) out[prop] = value
  }
  return out
}

/**
 * 确定性采样一个已编译（或结构兼容的）clip。
 * @param {object} clip compileMotionProgram 返回的 clip（或 {ok:true,clip} 包装）
 * @param {number} tMs clip 本地时间（ms）；NaN→0，<0→0，>durationMs→durationMs
 * @param {object|Map|Array} [baseValues] 基线参数值（对象/Map 按控制 ID，数组/类型化数组按 controlIndex）
 * @param {object|number} [opts] 可选：weightScale（0..1 额外层权重，用于 steal 淡出）、baseStage/baseCamera（restore 与未触碰属性基线）
 * @returns {{params:object, stage:{x:number,y:number,scale:number}, camera:{preset?:string,zoom:number,x:number,y:number}, events:object[]}}
 */
export function sampleMotionClip(clip, tMs, baseValues, opts) {
  if (isPlainObject(clip) && clip.ok === true && isPlainObject(clip.clip)) clip = clip.clip
  const o = typeof opts === 'number' ? { weightScale: opts } : (isPlainObject(opts) ? opts : {})
  const baseStage = normalizeStage(o.baseStage, DEFAULT_STAGE)
  const baseCamera = normalizeCamera(o.baseCamera, DEFAULT_CAMERA)
  const ws = isFiniteNumber(o.weightScale) ? clamp(o.weightScale, 0, 1) : 1
  const result = {
    params: {},
    stage: { ...baseStage },
    camera: { ...baseCamera },
    events: [],
  }
  if (!isPlainObject(clip)) return result
  const duration = isFiniteNumber(clip.durationMs) && clip.durationMs > 0 ? clip.durationMs : 0
  let time = typeof tMs === 'number' && !Number.isNaN(tMs) ? tMs : 0
  if (time < 0) time = 0
  if (duration > 0 && time > duration) time = duration
  if (duration <= 0) time = 0
  const u = duration > 0 ? time / duration : 0
  const finished = duration <= 0 || time >= duration

  // 淡入淡出包络权重（线性，取较小者）；到结尾（finished）强制 w=0，保证 override 恢复 base。
  // weightScale 用于抢占/steal 的短淡出：0 时参数回到 base、stage/camera 回到 clip 基线。
  let w = 1
  if (finished) w = 0
  else {
    const fi = isFiniteNumber(clip.fadeInMs) ? clip.fadeInMs : 0
    const fo = isFiniteNumber(clip.fadeOutMs) ? clip.fadeOutMs : 0
    if (fi > 0) w = Math.min(w, time / fi)
    if (fo > 0) w = Math.min(w, (duration - time) / fo)
    w = clamp(w, 0, 1)
  }
  w = clamp(w * ws, 0, 1)

  const tracks = Array.isArray(clip.tracks) ? clip.tracks : []
  const knownIds = Array.isArray(clip.controlIds) ? new Set(clip.controlIds) : null
  for (const track of tracks) {
    if (!isPlainObject(track) || track.unknown === true) continue
    const id = typeof track.control === 'string' && track.control ? track.control : null
    if (!id) continue // 未知/缺失 control 忽略，不写脏参数
    if (isFiniteNumber(track.controlIndex) && track.controlIndex < 0) continue // 未解析到 catalog 索引的未知 control
    if (knownIds && !knownIds.has(id)) continue
    let min = Number(track.min); let max = Number(track.max); let neutral = Number(track.neutral)
    if (!Number.isFinite(min)) min = -1
    if (!Number.isFinite(max)) max = 1
    if (!Number.isFinite(neutral)) neutral = 0
    if (max < min) { const tmp = min; min = max; max = tmp }
    neutral = clamp(neutral, min, max)
    const blend = track.blend === 'override' ? 'override' : 'additive'
    let v = 0
    if (Array.isArray(track.keys)) v = sampleKeys(track.keys, u, track.easingTable)
    if (!Number.isFinite(v)) v = 0
    const targetRaw = neutral + v * (v >= 0 ? (max - neutral) : (neutral - min))
    const target = clamp(targetRaw, min, max)
    const idx = isFiniteNumber(track.controlIndex) ? track.controlIndex : -1
    const b = lookupBase(baseValues, id, idx)
    const base = isFiniteNumber(b) ? b : neutral
    const raw = blend === 'override' ? (base + (target - base) * w) : (base + (target - neutral) * w)
    if (!Number.isFinite(raw)) continue
    result.params[id] = clamp(raw, min, max)
  }

  const restore = clip.restore === true
  result.stage = sampleRangeTracks(clip.stageTracks, baseStage, STAGE_RANGES, u, finished, restore)
  result.camera = sampleRangeTracks(clip.cameraTracks, baseCamera, CAMERA_RANGES, u, finished, restore)
  if (ws < 1) {
    // steal 淡出：旧 clip 的 stage/camera 向自己的 push 基线收敛（含最终 ws=0 的复位帧）。
    for (const prop of STAGE_PROPS) {
      if (!isFiniteNumber(result.stage[prop])) continue
      const baseVal = isFiniteNumber(baseStage[prop]) ? baseStage[prop] : DEFAULT_STAGE[prop]
      result.stage[prop] = baseVal + (result.stage[prop] - baseVal) * ws
    }
    for (const prop of CAMERA_PROPS) {
      if (!isFiniteNumber(result.camera[prop])) continue
      const baseVal = isFiniteNumber(baseCamera[prop]) ? baseCamera[prop] : DEFAULT_CAMERA[prop]
      result.camera[prop] = baseVal + (result.camera[prop] - baseVal) * ws
    }
  }

  const events = Array.isArray(clip.events) ? clip.events : []
  for (const ev of events) {
    if (!isPlainObject(ev) || !isFiniteNumber(ev.at)) continue
    if (ev.at <= u + EPS) {
      const copy = { ...ev }
      result.events.push(copy)
      if (ev.op === 'preset') {
        const nm = ev.name !== undefined ? ev.name : ev.preset
        if (typeof nm === 'string') result.camera.preset = nm
      }
    }
  }
  return result
}

// 语义别名：与设计文档 sampleClip 的称呼保持一致。
export const sampleClip = sampleMotionClip

/* ───────────────────────────── clip mixer ───────────────────────────── */

/**
 * 创建运行时混合器（每个弹窗/引擎实例一个；Node 测试/干跑与浏览器注入共用同一实现）。
 * clock: () => ms 或 {now:()=>ms}；push 时记录 startAt=clock()，sample(tMs) 的 tMs 使用同一时钟（缺省取 clock()）。
 * 选项：defaultTtlMs（缺省 15000；传 null 表示未给 ttlMs 时不过期）、stealFadeMs（缺省 120）、
 *       maxSeen（缺省 512）、seqRetentionMs（完成/过期/取消后 seen tombstone 保留毫秒，缺省 30000）、
 *       readBaseline() => {stage,camera}（浏览器快照当前舞台/镜头作为 clip 基线）。
 * push(clip,{turn,step,seq,source,ttlMs,expiresAt,startAt,delayMs,priority,baseStage,baseCamera})：
 *   重复 seq 幂等忽略；自动 seq 从 1 递增；低优先级不与高优先级冲突抢占，新 clip priority>=旧 clip 且冲突时旧 clip steal 淡出。
 * cancel() / cancel(null) / cancel({}) / cancel({reason}) 取消全部；cancel(seq) 或 cancel({seq,turn,step,source,priority}) 按过滤取消。
 * clear()：清空活跃 clip 与 seq 记录（reset）。
 * sample(tMs, baseValues, baseline)：低优先级先应用、高优先级后应用；返回 params/stage/camera/events，
 *   以及按需出现的 lifecycle（completed/cancelled/expired）、stageTouched、cameraTouched。
 */
export function createClipMixer(options = {}) {
  const opt = isPlainObject(options) ? options : {}
  let clockFn
  if (typeof opt.clock === 'function') clockFn = opt.clock
  else if (opt.clock && typeof opt.clock.now === 'function') clockFn = () => opt.clock.now()
  else if (typeof opt.now === 'function') clockFn = opt.now
  else clockFn = () => Date.now()
  const explicitClock = typeof opt.clock === 'function' || !!(opt.clock && typeof opt.clock.now === 'function') || typeof opt.now === 'function'
  const defaultTtlMs = (opt.defaultTtlMs === null || opt.defaultTtlMs === Infinity) ? null
    : (isFiniteNumber(opt.defaultTtlMs) && opt.defaultTtlMs >= 0 ? opt.defaultTtlMs : MIXER_DEFAULT_TTL_MS)
  const stealFadeMs = isFiniteNumber(opt.stealFadeMs) && opt.stealFadeMs >= 0 ? opt.stealFadeMs : MIXER_STEAL_FADE_MS
  const maxSeen = isFiniteNumber(opt.maxSeen) && opt.maxSeen >= 1 ? Math.floor(opt.maxSeen) : MIXER_MAX_SEEN
  const seqRetentionMs = isFiniteNumber(opt.seqRetentionMs) && opt.seqRetentionMs >= 0 ? opt.seqRetentionMs : MIXER_SEQ_RETENTION_MS
  const readBaseline = typeof opt.readBaseline === 'function' ? opt.readBaseline : null

  let entries = []
  let seen = new Map() // seq -> { state: 'active'|'done', expiresAt }
  let nextSeq = 1
  let order = 0

  function readClock() {
    let v
    try { v = Number(clockFn()) } catch { v = NaN }
    return Number.isFinite(v) ? v : Date.now()
  }

  function resolveNow(tMs) {
    if (isFiniteNumber(tMs)) {
      let now = tMs
      // 未显式提供 clock 时，调用方可能把 tMs 当作「push 之后的相对毫秒」传入；
      // 若它小于当前活跃条目最早的 startAt（Date.now 量级），按相对时间平移解释。
      if (!explicitClock && entries.length) {
        let earliest = Infinity
        for (const e of entries) if (e.startAt < earliest) earliest = e.startAt
        if (now < earliest) now = earliest + now
      }
      return now
    }
    return readClock()
  }

  function normalizeClip(clip) {
    if (isPlainObject(clip) && clip.ok === true && isPlainObject(clip.clip)) return clip.clip
    return clip
  }

  function summarize(e) {
    return {
      seq: e.seq, turn: e.turn, step: e.step, source: e.source, priority: e.priority,
      startAt: e.startAt, expiresAt: Number.isFinite(e.expiresAt) ? e.expiresAt : null,
      durationMs: e.clip.durationMs, loop: e.clip.loop === true,
      name: typeof e.clip.name === 'string' ? e.clip.name : '',
      stealAt: e.stealAt, stealing: e.stealAt != null, hasStage: e.hasStage, hasCamera: e.hasCamera,
    }
  }

  function pruneSeen(now) {
    for (const [seq, rec] of seen) {
      if (rec.state === 'done' && rec.expiresAt != null && now >= rec.expiresAt) seen.delete(seq)
    }
  }

  function enforceSeenCap() {
    while (seen.size > maxSeen) {
      let evicted = false
      for (const [seq, rec] of seen) {
        if (rec.state === 'done') { seen.delete(seq); evicted = true; break }
      }
      if (!evicted) break
    }
  }

  function markSeenDone(seq, now) {
    if (seq === undefined || seq === null) return
    seen.delete(seq)
    seen.set(seq, { state: 'done', expiresAt: now + seqRetentionMs })
    enforceSeenCap()
  }

  function entryLiveAt(e, now) {
    if (now >= e.expiresAt) return false
    if (e.clip.loop !== true) {
      const dur = Number(e.clip.durationMs) || 0
      if (now - e.startAt > dur) return false
    }
    return true
  }

  function push(clip, meta) {
    const c = normalizeClip(clip)
    if (!isPlainObject(c) || !Array.isArray(c.tracks) || !Array.isArray(c.stageTracks || []) || !Array.isArray(c.cameraTracks || [])) {
      return { ok: false, error: 'push 需要 compileMotionProgram 产出的 clip' }
    }
    if (!isFiniteNumber(c.durationMs) || c.durationMs <= 0) return { ok: false, error: 'clip.durationMs 无效' }
    const m = isPlainObject(meta) ? meta : {}
    const now = readClock()
    pruneSeen(now)
    let seq = m.seq
    if (seq === undefined || seq === null) {
      while (seen.has(nextSeq)) nextSeq++
      seq = nextSeq++
    } else if (seen.has(seq)) {
      return { ok: true, seq, duplicate: true, ignored: true }
    }
    seen.set(seq, { state: 'active', expiresAt: null })
    enforceSeenCap()
    if (typeof seq === 'number' && Number.isFinite(seq) && seq >= nextSeq) nextSeq = Math.floor(seq) + 1

    const priority = isFiniteNumber(c.priority) ? clamp(Math.round(c.priority), 0, 3)
      : (isFiniteNumber(m.priority) ? clamp(Math.round(m.priority), 0, 3) : 2)
    const source = typeof m.source === 'string' ? m.source : (typeof c.source === 'string' ? c.source : 'unknown')
    const delay = isFiniteNumber(m.delayMs) && m.delayMs > 0 ? m.delayMs : 0
    const startAt = isFiniteNumber(m.startAt) ? m.startAt : now + delay
    let ttlMs
    if (isFiniteNumber(m.ttlMs) && m.ttlMs >= 0) ttlMs = m.ttlMs
    else if (defaultTtlMs !== null) ttlMs = defaultTtlMs
    else ttlMs = Infinity
    const expiresAt = isFiniteNumber(m.expiresAt) ? m.expiresAt : (startAt + ttlMs)

    const controls = new Set()
    for (const tr of c.tracks) {
      if (isPlainObject(tr) && typeof tr.control === 'string' && tr.control) controls.add(tr.control)
    }
    const hasStage = Array.isArray(c.stageTracks) && c.stageTracks.length > 0
    const hasCamera = Array.isArray(c.cameraTracks) && c.cameraTracks.length > 0
    const hasEvents = Array.isArray(c.events) && c.events.length > 0
    if (controls.size === 0 && !hasStage && !hasCamera && !hasEvents) {
      markSeenDone(seq, now)
      return { ok: true, seq, duplicate: false, blocked: true }
    }

    // 新 clip 与活跃旧 clip 冲突且 priority >= 旧：旧 clip 进入短淡出（不立刻删除，采到 ws=0 的复位帧后 cancelled）。
    for (const old of entries) {
      if (!entryLiveAt(old, now)) continue
      if (old.stealAt != null) continue
      let conflict = false
      for (const ctrl of controls) { if (old.controls.has(ctrl)) { conflict = true; break } }
      if (!conflict && hasStage && old.hasStage) conflict = true
      if (!conflict && hasCamera && old.hasCamera) conflict = true
      if (conflict && old.priority <= priority) old.stealAt = now
    }

    let rb = null
    if (readBaseline) { try { rb = readBaseline() } catch { rb = null } }
    const rawStage = isPlainObject(m.baseStage) ? m.baseStage : (isPlainObject(rb) && isPlainObject(rb.stage) ? rb.stage : null)
    const rawCamera = isPlainObject(m.baseCamera) ? m.baseCamera : (isPlainObject(rb) && isPlainObject(rb.camera) ? rb.camera : null)
    const entry = {
      clip: c, seq, turn: m.turn, step: m.step, source, priority, startAt, expiresAt,
      order: order++, lastU: undefined, lastCycle: undefined, stealAt: null,
      controls, hasStage, hasCamera,
      baseStage: normalizeStage(rawStage, DEFAULT_STAGE),
      baseCamera: normalizeCamera(rawCamera, DEFAULT_CAMERA),
    }
    entries.push(entry)
    return { ok: true, seq, duplicate: false, blocked: false, priority, source, turn: entry.turn, step: entry.step, startAt, expiresAt: Number.isFinite(expiresAt) ? expiresAt : null }
  }

  function cancel(arg) {
    const now = readClock()
    let removed = []
    let reason
    if (arg === undefined || arg === null) {
      removed = entries.slice()
    } else if (typeof arg === 'number' || typeof arg === 'string') {
      removed = entries.filter((e) => e.seq === arg)
    } else if (isPlainObject(arg)) {
      reason = arg.reason
      const filterKeys = ['seq', 'turn', 'step', 'source', 'priority'].filter((k) => arg[k] !== undefined)
      if (filterKeys.length === 0) removed = entries.slice()
      else removed = entries.filter((e) => filterKeys.every((k) => e[k] === arg[k]))
    } else {
      return { ok: false, error: 'cancel 需要 seq 或过滤对象（不传 / null / 空对象取消全部）' }
    }
    if (removed.length) {
      const set = new Set(removed)
      entries = entries.filter((e) => !set.has(e))
      for (const e of removed) markSeenDone(e.seq, now)
    }
    const out = { ok: true, cancelled: removed.length, seqs: removed.map((e) => e.seq), entries: removed.map(summarize) }
    if (reason !== undefined) out.reason = reason
    return out
  }

  function clear() {
    const removed = entries.slice()
    entries = []
    seen = new Map()
    nextSeq = 1
    order = 0
    return { ok: true, cleared: removed.length, entries: removed.map(summarize) }
  }

  function list() {
    return entries.slice().sort((a, b) => a.order - b.order).map(summarize)
  }

  function size() { return entries.length }

  function activeControls(tMs) {
    const now = resolveNow(tMs)
    const out = {}
    for (const e of entries) {
      if (now < e.startAt) continue
      if (now >= e.expiresAt) continue
      for (const tr of e.clip.tracks) {
        if (!isPlainObject(tr) || tr.unknown === true) continue
        if (typeof tr.control !== 'string' || !tr.control) continue
        out[tr.control] = true
      }
    }
    return out
  }

  function stats() {
    let seenActive = 0; let seenDone = 0
    for (const rec of seen.values()) { if (rec.state === 'active') seenActive++; else seenDone++ }
    return { entries: entries.length, seen: seen.size, seenActive, seenDone, nextSeq }
  }

  function sample(tMs, baseValues, baseline) {
    const now = resolveNow(tMs)
    const outStage = normalizeStage(isPlainObject(baseline) ? baseline.stage : null, DEFAULT_STAGE)
    const outCamera = normalizeCamera(isPlainObject(baseline) ? baseline.camera : null, DEFAULT_CAMERA)
    let stageTouched = false
    let cameraTouched = false
    const freshEvents = []
    const lifecycle = []

    pruneSeen(now)

    // 1) 先清理 TTL 过期条目（过期帧不写参数/舞台；参数回到调用方基线），其余按开始时间分为 pending/started。
    const alive = []
    for (const e of entries) {
      if (now >= e.expiresAt) {
        lifecycle.push({ type: 'expired', seq: e.seq, turn: e.turn, step: e.step, source: e.source, priority: e.priority })
        markSeenDone(e.seq, now)
        continue
      }
      alive.push(e)
    }
    const pending = []
    const started = []
    for (const e of alive) {
      if (now < e.startAt) pending.push(e)
      else started.push(e)
    }
    const sorted = started.slice().sort((a, b) => (a.priority - b.priority) || (a.order - b.order))

    // 2) 只把本帧参与采样的 clip 涉及的 control 纳入工作集，初始值取 baseValues。
    const touched = new Set()
    const controlIndexById = new Map()
    for (const e of sorted) {
      for (const tr of e.clip.tracks) {
        if (!isPlainObject(tr) || tr.unknown === true) continue
        if (typeof tr.control !== 'string' || !tr.control) continue
        touched.add(tr.control)
        if (!controlIndexById.has(tr.control) && isFiniteNumber(tr.controlIndex) && tr.controlIndex >= 0) controlIndexById.set(tr.control, tr.controlIndex)
      }
    }
    const working = {}
    for (const id of touched) {
      const b = baseValueFor(baseValues, id, controlIndexById.has(id) ? controlIndexById.get(id) : -1)
      if (b !== undefined) working[id] = b
    }

    // 3) 按优先级低→高采样；每帧结束移除 completed / steal 淡出结束的条目。
    const remain = []
    for (const e of sorted) {
      const dur = Number(e.clip.durationMs) || 0
      const elapsed = now - e.startAt
      let stealFactor = 1
      let stealEnded = false
      if (e.stealAt != null) {
        stealFactor = stealFadeMs > 0 ? 1 - clamp((now - e.stealAt) / stealFadeMs, 0, 1) : 0
        if (stealFactor <= 0) { stealFactor = 0; stealEnded = true }
      }
      let local = elapsed
      let finished = false
      let cycle = 0
      if (e.clip.loop === true) {
        if (!(dur > 0)) { local = 0 } else if (elapsed >= dur) {
          cycle = Math.floor(elapsed / dur)
          local = elapsed - cycle * dur
          if (local < 0) local = 0
        } else if (local < 0) local = 0
      } else {
        if (local < 0) local = 0
        if (local >= dur) { local = dur; finished = true }
      }
      const u = dur > 0 ? clamp(local / dur, 0, 1) : 0

      const sampled = sampleMotionClip(e.clip, local, working, { weightScale: stealFactor, baseStage: e.baseStage, baseCamera: e.baseCamera })
      for (const k of Object.keys(sampled.params)) working[k] = sampled.params[k]

      const stTracks = Array.isArray(e.clip.stageTracks) ? e.clip.stageTracks : []
      const stProps = new Set()
      for (const st of stTracks) if (isPlainObject(st) && typeof st.property === 'string') stProps.add(st.property)
      if (stProps.size) {
        let hit = false
        for (const prop of STAGE_PROPS) {
          if (!stProps.has(prop)) continue
          hit = true
          if (isFiniteNumber(sampled.stage[prop])) outStage[prop] = sampled.stage[prop]
        }
        if (hit) stageTouched = true
      }
      const ctTracks = Array.isArray(e.clip.cameraTracks) ? e.clip.cameraTracks : []
      const ctProps = new Set()
      for (const ct of ctTracks) if (isPlainObject(ct) && typeof ct.property === 'string') ctProps.add(ct.property)
      if (ctProps.size) {
        let hit = false
        for (const prop of CAMERA_PROPS) {
          if (!ctProps.has(prop)) continue
          hit = true
          if (isFiniteNumber(sampled.camera[prop])) outCamera[prop] = sampled.camera[prop]
        }
        if (hit) cameraTouched = true
      }
      if (typeof sampled.camera.preset === 'string') outCamera.preset = sampled.camera.preset

      // 事件：非 loop 整个生命周期只触发一次；loop 每个周期至多一次（回绕时补齐上周期尾部 [prev,1] 与新周期头部 [0,u]）。
      let fresh = []
      const evs = Array.isArray(e.clip.events) ? e.clip.events : []
      if (evs.length && dur > 0) {
        const validEv = (ev) => isPlainObject(ev) && isFiniteNumber(ev.at)
        if (e.clip.loop === true) {
          if (e.lastCycle === undefined || e.lastU === undefined) {
            fresh = evs.filter((ev) => validEv(ev) && ev.at >= 0 && ev.at <= u + EPS)
          } else if (cycle > e.lastCycle) {
            const tail = evs.filter((ev) => validEv(ev) && ev.at > e.lastU + EPS && ev.at <= 1 + EPS)
            const head = evs.filter((ev) => validEv(ev) && ev.at >= 0 && ev.at <= u + EPS)
            fresh = tail.concat(head)
          } else if (cycle === e.lastCycle && u > e.lastU + EPS) {
            fresh = evs.filter((ev) => validEv(ev) && ev.at > e.lastU + EPS && ev.at <= u + EPS)
          }
          e.lastCycle = cycle
        } else {
          const prev = e.lastU
          if (prev === undefined) fresh = evs.filter((ev) => validEv(ev) && ev.at >= 0 && ev.at <= u + EPS)
          else if (u > prev + EPS) fresh = evs.filter((ev) => validEv(ev) && ev.at > prev + EPS && ev.at <= u + EPS)
        }
        e.lastU = u
      }
      if (!stealEnded) for (const ev of fresh) freshEvents.push({ ...ev })

      if (stealEnded) {
        lifecycle.push({ type: 'cancelled', seq: e.seq, turn: e.turn, step: e.step, source: e.source, priority: e.priority, reason: 'superseded' })
        markSeenDone(e.seq, now)
        continue
      }
      if (e.clip.loop !== true && finished) {
        lifecycle.push({ type: 'completed', seq: e.seq, turn: e.turn, step: e.step, source: e.source, priority: e.priority, latencyMs: Math.max(0, Math.round(elapsed)) })
        markSeenDone(e.seq, now)
        continue
      }
      remain.push(e)
    }
    entries = pending.concat(remain)

    const params = {}
    for (const id of touched) {
      if (Number.isFinite(working[id])) params[id] = working[id]
    }
    const out = { params, stage: outStage, camera: outCamera, events: freshEvents }
    if (lifecycle.length) out.lifecycle = lifecycle
    if (stageTouched) out.stageTouched = true
    if (cameraTouched) out.cameraTouched = true
    return out
  }

  return { push, cancel, clear, sample, list, size, activeControls, stats }
}
