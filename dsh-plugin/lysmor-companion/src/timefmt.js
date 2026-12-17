/** 时间归一（纯函数，可在测试里注入 now）：存储永远是绝对时间，相对词只在渲染时算（设计 §3.2.3）。 */

const pad = (n) => String(n).padStart(2, '0')

/** 解析多种时间表示：数字（秒或毫秒）、ISO 字符串、'YYYY-MM-DD HH:MM(:SS)'（按宿主本地时区）。 */
export function parseTs(ts) {
  if (ts == null) return null
  if (typeof ts === 'number') {
    if (!Number.isFinite(ts) || ts <= 0) return null
    return ts < 1e12 ? Math.round(ts * 1000) : Math.round(ts)
  }
  const s = String(ts).trim()
  if (!s) return null
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)).getTime()
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** 相对时间：同天/昨天带钟点，2..6 天前，7..29 天前按周，>=30 天给日期，未来判异常。 */
export function relTime(ts, now = Date.now()) {
  const t = parseTs(ts)
  if (t == null) return ''
  const n = parseTs(now) || Date.now()
  if (t > n + 60_000) return '（时间异常）'
  const d = new Date(t)
  const nd = new Date(n)
  const days = Math.round((startOfDay(nd) - startOfDay(d)) / 86400000)
  const hhmm = pad(d.getHours()) + ':' + pad(d.getMinutes())
  if (days <= 0) return '今天 ' + hhmm
  if (days === 1) return '昨天 ' + hhmm
  if (days <= 6) return days + ' 天前'
  if (days <= 29) return Math.floor(days / 7) + ' 周前'
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}

/** 紧凑时间戳（MM-DD HH:MM）：用于 episode / 对话摘录行。 */
export function stampShort(ts) {
  const t = parseTs(ts)
  if (t == null) return ''
  const d = new Date(t)
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes())
}
