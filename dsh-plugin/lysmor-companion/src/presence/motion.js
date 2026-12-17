/** presence/motion.js — 动作优先级与库拒绝的可见记录（§5.9 第 1 条 / S-32）。
 *
 * 设计要点：
 *  - priority 显式映射：1→IDLE、2→NORMAL、3→FORCE，默认 NORMAL=2；不再用 `|| 3`。
 *  - 0 是合法优先级（保留为 0），不得静默变 3；有限数字夹紧到 0..3 并截断小数。
 *  - 库拒绝（Promise resolve false / reject / throw）必须转成可见的 {ok:false,rejected:true,reason}，
 *    并通过注入的 log 记录，避免「命令发了但没反应」被静默吞掉。
 */

export const PRIORITY = Object.freeze({ IDLE: 1, NORMAL: 2, FORCE: 3 })
export const PRIORITY_NAME = Object.freeze({ 1: 'IDLE', 2: 'NORMAL', 3: 'FORCE' })

/** 归一化动作优先级：非数字/undefined/null/NaN/非有限数 → fallback（默认 2=NORMAL）；
 *  有限数字 → Math.max(0, Math.min(3, Math.trunc(n)))，0 原样保留。
 *  注意：只接受 typeof number 的有限值，字符串等非数字一律走 fallback。 */
export function normalizePriority(v, fallback = PRIORITY.NORMAL) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback
  return Math.max(0, Math.min(3, Math.trunc(v)))
}

/** 把归一化后的命令项转成传给 Live2D 库的 motion 调用参数。 */
export function toMotionCall(item) {
  const it = item && typeof item === 'object' ? item : {}
  const rawGroup = it.group == null ? 'idle' : String(it.group).trim()
  const group = rawGroup || 'idle'
  const rawIndex = Number(it.index)
  const index = Number.isFinite(rawIndex) ? Math.max(0, Math.min(999, Math.trunc(rawIndex))) : 0
  return { group, index, priority: normalizePriority(it.priority) }
}

function motionOk() {
  return { ok: true, rejected: false }
}

function motionRejected(reason) {
  return { ok: false, rejected: true, reason: reason == null || reason === '' ? 'motion-rejected' : String(reason) }
}

function outcomeOf(value) {
  if (value === false) return motionRejected('motion-rejected')
  if (value instanceof Error) return motionRejected(value.message || 'motion-error')
  if (value && typeof value === 'object' && value.ok === false && value.rejected === true) {
    return motionRejected(value.reason)
  }
  return motionOk()
}

function normalizeOptions(opts) {
  if (typeof opts === 'function') return { log: opts }
  if (opts && typeof opts === 'object') return opts
  return {}
}

function logOutcome(opts, outcome) {
  if (!outcome || outcome.ok) return
  const log = opts.log || opts.logger
  if (!log) return
  const entry = { ...outcome }
  if (opts.op !== undefined) entry.op = opts.op
  if (opts.meta && typeof opts.meta === 'object') Object.assign(entry, opts.meta)
  try {
    if (typeof log === 'function') log(entry)
    else if (typeof log.warn === 'function') log.warn('[presence/motion] motion rejected:', entry)
    else if (typeof log.error === 'function') log.error('[presence/motion] motion rejected:', entry)
  } catch { /* 日志本身失败不能反过来打断动作 */ }
}

/** 把库调用的结果转成可见记录。
 *
 * 支持：
 *  - `result` 为 true/false 等同步结果；
 *  - `result` 为 Promise/thenable（resolve false 或 reject 都记为 rejected）；
 *  - `result` 为函数（在 try/catch 里执行，同步 throw 也记为 rejected）；
 *  - `result` 为 Error（调用方自己 try/catch 后传入）。
 * 同步输入返回普通对象；Promise/thenable 输入返回 Promise<对象>。
 * 第二个参数可传 log 函数，或 `{log, logger, op, meta}`；只有拒绝时写日志。
 */
export function recordMotionResult(result, opts = {}) {
  const options = normalizeOptions(opts)
  if (typeof result === 'function') {
    let value
    try {
      value = result()
    } catch (err) {
      const out = motionRejected(err && err.message ? err.message : 'motion-threw')
      logOutcome(options, out)
      return out
    }
    return recordMotionResult(value, options)
  }
  if (result && (typeof result === 'object' || typeof result === 'function') && typeof result.then === 'function') {
    return Promise.resolve(result).then(
      (value) => {
        const out = outcomeOf(value)
        logOutcome(options, out)
        return out
      },
      (err) => {
        const reason = err && err.message ? err.message : (typeof err === 'string' && err ? err : 'motion-rejected')
        const out = motionRejected(reason)
        logOutcome(options, out)
        return out
      }
    )
  }
  const out = outcomeOf(result)
  logOutcome(options, out)
  return out
}
