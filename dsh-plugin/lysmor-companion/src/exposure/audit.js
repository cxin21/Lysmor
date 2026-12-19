/** 暴露审计（M2）：只记录元数据，不保存正文/敏感内容。
 *  设计：docs/design-single-source-exposure-2026-12-19.md §5.6 D / §7.1 审计隐私。
 *
 *  API:
 *    createAudit({ capacity = 80 }) -> { capacity, record(meta), entries(), clear() }
 *    setAuditSink(fn) / getAuditSink()  — 主会话把 recordInjection 接到 sink
 *    recordExposure(meta)               — 有 sink 转发给 sink，否则写模块环形缓存
 *
 *  record(meta) 只接受白名单元数据字段：manifestVersion / entryIds / channel / scope /
 *  chars / hash / at / turn / session / kind / source；任何正文（text/body/prompt/content）
 *  都不会被保留或转发。hash 由调用方按实际渲染文本计算（sha256 hex）。
 */

function sanitizeMeta(meta) {
  const m = meta && typeof meta === 'object' ? meta : {}
  const num = (v, fallback) => {
    const n = Number(v)
    return Number.isFinite(n) ? n : fallback
  }
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '')
  const entryIds = Array.isArray(m.entryIds)
    ? m.entryIds.filter(x => typeof x === 'string' && x).slice(0, 128).map(x => x.slice(0, 160))
    : []
  const out = {
    manifestVersion: num(m.manifestVersion, null),
    entryIds,
    channel: str(m.channel, 120),
    scope: str(m.scope, 120),
    chars: Math.max(0, num(m.chars, 0)),
    hash: str(m.hash, 128),
    at: num(m.at, Date.now()),
  }
  if (typeof m.turn === 'string' || (typeof m.turn === 'number' && Number.isFinite(m.turn))) {
    out.turn = typeof m.turn === 'string' ? m.turn.slice(0, 120) : m.turn
  }
  if (typeof m.session === 'string' && m.session) out.session = m.session.slice(0, 160)
  if (typeof m.kind === 'string' && m.kind) out.kind = m.kind.slice(0, 40)
  if (typeof m.source === 'string' && m.source) out.source = m.source.slice(0, 60)
  return out
}

/** 元数据环形缓存；默认容量 80（不落盘、不保存正文）。 */
export function createAudit({ capacity = 80 } = {}) {
  const cap = Number.isInteger(capacity) && capacity > 0 ? capacity : 80
  let buf = []
  function record(meta) {
    const entry = sanitizeMeta(meta)
    buf.push(entry)
    if (buf.length > cap) buf.splice(0, buf.length - cap)
    return { ...entry, entryIds: entry.entryIds.slice() }
  }
  function entries() {
    return buf.map(e => ({ ...e, entryIds: e.entryIds.slice() }))
  }
  function clear() {
    buf = []
  }
  return { capacity: cap, record, entries, clear }
}

export const defaultAudit = createAudit({ capacity: 80 })
let sink = null

/** 设置全局审计 sink（主会话把 recordInjection 接进来）；传 null/undefined 清除。 */
export function setAuditSink(fn) {
  if (fn == null) sink = null
  else if (typeof fn === 'function') sink = fn
  return sink
}

export function getAuditSink() {
  return sink
}

/** 记录一次暴露：有 sink 转发白名单元数据；无 sink 写模块环形缓存。永不抛出、永不记正文。 */
export function recordExposure(meta) {
  if (sink) {
    try {
      const out = sink(sanitizeMeta(meta))
      if (out !== undefined) return out
      return sanitizeMeta(meta)
    } catch {
      // sink 故障不能打断模型调用；退回模块环形缓存，保留元数据证据。
      return defaultAudit.record(meta)
    }
  }
  return defaultAudit.record(meta)
}

/** 默认环形缓存（供测试/诊断按 entryId 查看；不暴露写入口）。 */
export function getDefaultAudit() {
  return defaultAudit
}
