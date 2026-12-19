/** Live2D 确定性采样核心（P1/P5 单源）：Node 的 src/live2d-motion.js 直接 import，
 *  浏览器由 build.mjs 把同一源码注入 lib/client.js 并挂到 window.__LYSMOR_SHARED_SAMPLING__。
 *  约束：t 夹紧 [0,1]，NaN→0；未知 easing 退化为 linear；插值结果夹紧 [-1,1]（端点按关键帧原值返回，关键帧范围由编译校验）；不依赖 DOM/Node。 */
export const EASE_FNS = Object.freeze({
  linear: (t) => t,
  easeIn: (t) => t * t,
  easeOut: (t) => 1 - Math.pow(1 - t, 2),
  easeInOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  step: (t) => (t >= 1 ? 1 : 0),
  easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
  easeInCubic: (t) => t * t * t,
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
})

function clamp01Safe(t) {
  if (typeof t !== 'number' || Number.isNaN(t)) return 0
  if (t === Infinity) return 1
  if (t === -Infinity) return 0
  return t < 0 ? 0 : (t > 1 ? 1 : t)
}

/** 命名缓动；t 夹紧到 [0,1]，非数字/NaN 安全返回 0 处取值，未知名称退化为 linear。 */
export function ease(name, t) {
  const x = clamp01Safe(t)
  const fn = typeof name === 'string' && Object.prototype.hasOwnProperty.call(EASE_FNS, name) ? EASE_FNS[name] : EASE_FNS.linear
  const y = fn(x)
  return Number.isFinite(y) ? y : x
}

function resolveEasingFn(spec, easingTable) {
  if (typeof spec === 'function') return spec
  if (typeof spec === 'string') {
    if (easingTable && typeof easingTable === 'object' && !Array.isArray(easingTable) && typeof easingTable[spec] === 'function') {
      return easingTable[spec]
    }
    if (typeof easingTable === 'function') {
      try {
        const custom = easingTable(spec)
        if (typeof custom === 'function') return custom
      } catch { /* fall through to builtin */ }
    }
    if (Object.prototype.hasOwnProperty.call(EASE_FNS, spec)) return EASE_FNS[spec]
    return EASE_FNS.linear
  }
  if (typeof easingTable === 'function') return easingTable
  return EASE_FNS.linear
}

/** 确定性采样归一化关键帧 [t, v, easing?]，t∈[0,1]，v 夹紧 [-1,1]。 */
export function sampleKeys(keys, t, easingTable) {
  const x = clamp01Safe(t)
  if (!Array.isArray(keys) || keys.length === 0) return 0
  const pt = (k) => {
    if (!Array.isArray(k)) return null
    const tt = Number(k[0])
    const vv = Number(k[1])
    return { t: Number.isFinite(tt) ? tt : null, v: Number.isFinite(vv) ? vv : 0, raw: k }
  }
  const first = pt(keys[0])
  if (!first || first.t === null) return 0
  if (x <= first.t) return first.v
  let prev = first
  for (let i = 1; i < keys.length; i++) {
    const cur = pt(keys[i])
    if (!cur || cur.t === null) continue
    if (x >= cur.t) { prev = cur; continue }
    const span = cur.t - prev.t
    if (!(span > 0)) return cur.v
    let spec = prev.raw.length > 2 ? prev.raw[2] : undefined
    if ((spec === undefined || spec === null) && Array.isArray(easingTable)) spec = easingTable[i - 1]
    const fn = resolveEasingFn(spec, easingTable)
    const s = (x - prev.t) / span
    let e = fn(s)
    if (!Number.isFinite(e)) e = s
    const raw = prev.v + (cur.v - prev.v) * e
    let v = Number.isFinite(raw) ? raw : prev.v
    if (v < -1) v = -1
    else if (v > 1) v = 1
    return v
  }
  const last = pt(keys[keys.length - 1])
  return last && last.t !== null ? last.v : prev.v
}
