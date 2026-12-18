/** H-4 长回复朗读上限：纯函数、无 IO、不改入参、不抛异常。
 *
 * 语义（M7 Stage 2 / 设计基线 2026-12-18）：
 *  - 所有长度按 Unicode 码点（Array.from）计，不拆 surrogate pair；
 *  - maxChars 非有限或 <= 0 → 不限制（text 原样返回，truncated=false）；
 *  - maxChars 为有限正数 → floor 后作为上限；码点数 <= 上限不截断；
 *  - 超过上限：在不超过上限的前缀内找最后一个句末标点（。！？!?；;…\n），
 *    截到该标点（及其后紧跟的右引号/右括号）之后；找不到或位置不在 >0 → 硬截断到上限；
 *  - 返回的 text 是原样前缀（不 trim），调用方按需处理。
 */

const ENDERS = new Set(Array.from('。！？!?；;…\n'))
const CLOSERS = new Set(Array.from('”’」』）)】]》"\''))

function safeString(v) {
  if (v == null) return ''
  if (typeof v === 'string') return v
  try { return String(v) } catch { return '' }
}

/** maxChars 归一：返回 { unlimited, limit }；unlimited=true 表示不限制。 */
function normalizeLimit(maxChars) {
  let n
  try { n = Number(maxChars) } catch { return { unlimited: true, limit: Infinity } }
  if (!Number.isFinite(n) || n <= 0) return { unlimited: true, limit: Infinity }
  return { unlimited: false, limit: Math.floor(n) }
}

/** 按码点截断朗读文本。返回 { text, truncated, originalChars, spokenChars }。 */
export function capSpeechText(text, maxChars) {
  const src = safeString(text)
  const chars = Array.from(src)
  const originalChars = chars.length
  const { unlimited, limit } = normalizeLimit(maxChars)
  if (unlimited || originalChars <= limit) {
    return { text: src, truncated: false, originalChars, spokenChars: originalChars }
  }
  if (limit <= 0) {
    return { text: '', truncated: true, originalChars, spokenChars: 0 }
  }
  const prefix = chars.slice(0, limit)
  let cut = -1
  // 句末标点必须在位置 > 0（0 号位单独一个句末标点不足以作为句末）
  for (let i = prefix.length - 1; i >= 1; i--) {
    if (ENDERS.has(prefix[i])) { cut = i + 1; break }
  }
  if (cut > 0) {
    // 右引号/右括号一并包含，但不超过上限（prefix 已按 limit 截好）
    while (cut < prefix.length && CLOSERS.has(prefix[cut])) cut += 1
  } else {
    cut = limit
  }
  const out = prefix.slice(0, cut).join('')
  return { text: out, truncated: true, originalChars, spokenChars: cut }
}

/** 剩余朗读预算：maxChars 非有限或 <= 0 → Infinity（不限制）；
 *  否则 max(0, floor(maxChars) - floor(spokenChars))，按码点。 */
export function remainingSpeechBudget(maxChars, spokenChars) {
  const { unlimited, limit } = normalizeLimit(maxChars)
  if (unlimited) return Infinity
  let spoken = 0
  try {
    const n = Number(spokenChars)
    if (Number.isFinite(n) && n > 0) spoken = Math.floor(n)
  } catch { spoken = 0 }
  return Math.max(0, limit - spoken)
}
