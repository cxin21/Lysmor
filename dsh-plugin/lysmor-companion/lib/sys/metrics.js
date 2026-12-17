/** 打点（M0-1 / P0-1）：环形缓冲，只存时长与长度/枚举，绝不存文本（设计 §0.5 尺子 2 / §5.11）。
 *
 *  出口只有一个只读路由 GET /__lysmor-companion/voice/timings（见 index.js）。
 *  刻意不做：不落盘、不上报、不采样、不进配置界面（容量只能由 createMetrics 给定）。
 *  失败模式：打点自身不能影响被测调用 —— measure 在调用结束后记一笔，并把原始异常原样抛出。
 */

const DEFAULT_CAPACITY = 50
// meta 里超过这个长度的字符串一律丢弃：防误把转写/正文塞进打点（§0.5「不存文本」）。
const MAX_META_STRING = 64
const BLOCKED_META_KEYS = ['__proto__', 'constructor', 'prototype']

// 单调时钟：时长绝不用 Date.now()（墙钟会被 NTP 拨动，能算出负时长）。
const monoMs = () => {
  const hrtime = typeof process !== 'undefined' && process.hrtime
  if (hrtime && typeof hrtime.bigint === 'function') return Number(hrtime.bigint()) / 1e6
  return performance.now()
}

/** meta 白名单：布尔 / 有限数字 / ≤64 字符的字符串；其余（对象、数组、超长文本、null…）丢弃。 */
export function sanitizeMeta(meta) {
  const out = {}
  if (!meta || typeof meta !== 'object') return out
  for (const key of Object.keys(meta)) {
    if (BLOCKED_META_KEYS.indexOf(key) >= 0) continue
    const v = meta[key]
    if (typeof v === 'boolean') out[key] = v
    else if (typeof v === 'number') { if (Number.isFinite(v)) out[key] = v }
    else if (typeof v === 'string') { if (v.length <= MAX_META_STRING) out[key] = v }
  }
  return out
}

/** 最近秩（nearest-rank）分位：sorted 升序、p ∈ (0,1]，无样本返回 null。 */
function nearestRank(sorted, p) {
  if (!sorted.length) return null
  const rank = Math.ceil(p * sorted.length)
  const idx = Math.min(sorted.length - 1, Math.max(0, rank - 1))
  return sorted[idx]
}

export function createMetrics(options) {
  const o = options || {}
  const capacity = Math.max(1, Math.floor(Number(o.capacity) || DEFAULT_CAPACITY))
  let ring = []

  function record(stage, ms, meta) {
    if (typeof stage !== 'string' || !stage) throw new TypeError('metrics.record: stage 必须是非空字符串')
    const v = Number(ms)
    // 负时长只可能来自「拿墙钟当计时」或调用方传错，必须当场炸掉而不是记一条假数据。
    if (!Number.isFinite(v) || v < 0) throw new TypeError('metrics.record: ms 必须是 >= 0 的有限数字')
    ring.push({ stage, ms: v, ts: Date.now(), meta: sanitizeMeta(meta) })
    if (ring.length > capacity) ring = ring.slice(ring.length - capacity)
  }

  function snapshot() {
    const grouped = new Map()
    for (const e of ring) {
      let g = grouped.get(e.stage)
      if (!g) { g = { ms: [], last: e.ms }; grouped.set(e.stage, g) }
      g.ms.push(e.ms)
      g.last = e.ms
    }
    const stages = {}
    for (const [stage, g] of grouped) {
      const sorted = g.ms.slice().sort((a, b) => a - b)
      const entry = {
        n: sorted.length,
        p50: nearestRank(sorted, 0.5),
        p95: nearestRank(sorted, 0.95),
        p99: nearestRank(sorted, 0.99),
        min: sorted[0],
        max: sorted[sorted.length - 1],
        last: g.last,
      }
      // stage 是同仓枚举名，仍用 defineProperty：'__proto__' 这类键不能改写返回对象的原型。
      Object.defineProperty(stages, stage, { value: entry, enumerable: true, configurable: true, writable: true })
    }
    return { count: ring.length, stages }
  }

  /** measure 专用：打点自身失败（stage 笔误/ms 非法）绝不能顶掉被测调用（§5.11 自述契约）。 */
  function safeRecord(stage, ms, meta) {
    try { record(stage, ms, meta) } catch { /* 打点坏了就丢：返回值与原异常优先 */ }
  }

  function measure(stage, fn) {
    if (typeof fn !== 'function') throw new TypeError('metrics.measure: fn 必须是函数')
    const t0 = monoMs()
    let out
    try {
      out = fn()
    } catch (e) {
      safeRecord(stage, monoMs() - t0, { ok: false })
      throw e
    }
    if (out && typeof out.then === 'function') {
      return out.then(
        (value) => { safeRecord(stage, monoMs() - t0, { ok: true }); return value },
        (e) => { safeRecord(stage, monoMs() - t0, { ok: false }); throw e },
      )
    }
    safeRecord(stage, monoMs() - t0, { ok: true })
    return out
  }

  function reset() { ring = [] }

  /** 原始环形内容（只读副本）：测试/排障要确认 meta 真的没存文本。路由不暴露它。 */
  function samples() {
    return ring.map((e) => ({ stage: e.stage, ms: e.ms, ts: e.ts, meta: Object.assign({}, e.meta) }))
  }

  return { record, snapshot, measure, reset, samples, capacity }
}

// 进程内单例：路由与将来的调用点共用这一份，重置只给测试用。
const defaultMetrics = createMetrics()

export const record = defaultMetrics.record
export const snapshot = defaultMetrics.snapshot
export const measure = defaultMetrics.measure
export const samples = defaultMetrics.samples
export function resetMetrics() { defaultMetrics.reset() }

export { DEFAULT_CAPACITY, MAX_META_STRING }
