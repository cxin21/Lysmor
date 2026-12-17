/** Resilience helpers: per-step budget, circuit breaker, stale cache (design P0-4 / §3.3.4). */
import fs from 'node:fs'
import path from 'node:path'

export async function withBudget(promise, ms, now) {
  const budget = Math.max(1, Number(ms) || 0)
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, timedOut: true, value: undefined }), budget)
    if (timer && typeof timer.unref === 'function') timer.unref()
  })
  try {
    const value = await Promise.race([
      Promise.resolve(promise).then((v) => ({ ok: true, timedOut: false, value: v })),
      timeout,
    ])
    return value
  } finally { if (timer) clearTimeout(timer) }
}

export function createBreaker(opts) {
  const o = Object.assign({ failThreshold: 2, failRate: 0.5, windowMs: 30000, cooldownMs: 60000 }, opts || {})
  const now = o.now || Date.now
  const st = new Map()
  function ent(key) {
    let e = st.get(key)
    if (!e) { e = { fails: 0, recent: [], openUntil: 0, halfOpen: false }; st.set(key, e) }
    return e
  }
  function state(key) {
    const e = ent(key)
    const t = now()
    if (e.openUntil && t < e.openUntil) return 'open'
    if (e.openUntil && t >= e.openUntil) { e.openUntil = 0; e.halfOpen = true; return 'half-open' }
    return 'closed'
  }
  function allow(key) { return state(key) !== 'open' }
  function success(key) {
    const e = ent(key)
    e.fails = 0; e.recent = []; e.openUntil = 0; e.halfOpen = false
  }
  function failure(key) {
    const e = ent(key)
    const t = now()
    // 已处于打开状态：只累计失败，不重置/顺延冷却窗口。
    // 否则持续活跃的会话每次 pre-step 失败都会把 openUntil 推到 now+cooldown，永远进不了 half-open 探测。
    if (e.openUntil && t < e.openUntil) {
      e.fails += 1
      return
    }
    e.fails += 1
    e.recent.push(t)
    e.recent = e.recent.filter((x) => t - x <= o.windowMs)
    // Only consecutive failures (reset by success) open the circuit. A failure-rate
    // rule needs a success counter; without one it opens on the first miss.
    if (e.halfOpen || e.fails >= o.failThreshold) {
      e.openUntil = t + o.cooldownMs
      e.halfOpen = false
    }
  }
  function reset() { st.clear() }
  return { allow, success, failure, state, reset }
}

export function readStale(file, opts) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || typeof raw !== 'object') return null
    const at = Number(raw.at) || 0
    const maxAge = Number((opts && opts.maxAgeMs) || 24 * 3600 * 1000)
    if (!at || Date.now() - at > maxAge) return null
    return { at, payload: raw.payload }
  } catch { return null }
}

export function writeStale(file, payload, now) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify({ at: now || Date.now(), payload }))
    fs.renameSync(tmp, file)
  } catch { /* stale cache is best-effort */ }
}
