/** presence/lipsync.js — 口型与播放同源（§5.9 第 4 条）。
 *
 * 口型完全由播放时钟（elapsedMs / durationMs）与音频电平/包络驱动，
 * 不创建、不读取第二个 <audio>（避免双时钟漂移）。全部为纯函数/确定性计算。
 */

function clamp01(n) {
  return Math.max(0, Math.min(1, n))
}

function toFiniteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : NaN
  }
  return NaN
}

/** 包络采样：支持 [v0,v1,...]（按进度均匀分布并线性插值）与 [[t,v],...]（t∈0..1）。
 *  非法/空包络返回 null（调用方按 1 处理）；结果夹紧到 0..1。 */
function sampleEnvelope(envelope, progress) {
  if (!Array.isArray(envelope) || envelope.length === 0) return null
  const isPair = Array.isArray(envelope[0])
  if (isPair) {
    const pts = envelope
      .filter((pt) => Array.isArray(pt) && pt.length >= 2)
      .map((pt) => ({ t: toFiniteNumber(pt[0]), v: toFiniteNumber(pt[1]) }))
      .filter((pt) => Number.isFinite(pt.t) && Number.isFinite(pt.v))
    if (!pts.length) return null
    if (progress <= pts[0].t) return clamp01(pts[0].v)
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1]
      const b = pts[i]
      if (progress <= b.t) {
        const span = b.t - a.t
        const k = span > 0 ? (progress - a.t) / span : 1
        return clamp01(a.v + (b.v - a.v) * k)
      }
    }
    return clamp01(pts[pts.length - 1].v)
  }
  const values = envelope.map(toFiniteNumber).filter((v) => Number.isFinite(v))
  if (!values.length) return null
  if (values.length === 1) return clamp01(values[0])
  const pos = clamp01(progress) * (values.length - 1)
  const i = Math.floor(pos)
  const frac = pos - i
  const a = values[i]
  const b = values[Math.min(values.length - 1, i + 1)]
  return clamp01(a + (b - a) * frac)
}

function hashString(text) {
  let h = 2166136261
  for (const ch of String(text)) {
    h ^= ch.codePointAt(0) || 0
    h = Math.imul(h, 16777619) >>> 0
  }
  return h >>> 0
}

/** 无 level/envelope 时的文本兜底：由文本与播放时钟决定的可复现音节起伏（0..1）。 */
function textAmplitude(text, elapsedMs) {
  const chars = Array.from(String(text)).filter((ch) => !/\s/.test(ch))
  if (!chars.length) return 0
  const h = hashString(text)
  const rateMs = 120 + (h % 61) // 每个音节的时长随文本确定性变化
  const index = Math.floor(elapsedMs / rateMs)
  const phase = (elapsedMs / rateMs) % 1
  const code = chars[index % chars.length].codePointAt(0) || 1
  const depth = 0.5 + 0.35 * ((code % 7) / 6)
  const syllable = 0.35 + 0.65 * Math.sin(Math.PI * phase)
  return clamp01(depth * syllable)
}

/** 播放时钟 → 口型张开度 0..1（纯函数、确定性）。
 *
 *  - elapsedMs <= 0、elapsedMs >= durationMs、durationMs <= 0 或非有限数 → 0；
 *  - level 有限时作为主振幅（0..1）；未提供 level 但有 text 时用确定性音节起伏兜底；
 *  - envelope（数组或 [[t,v],...]）作为额外乘法包络；
 *  - gain 默认 1；最终夹紧到 0..1。
 */
export function opennessAt(input) {
  const cfg = input && typeof input === 'object' ? input : {}
  const elapsedMs = toFiniteNumber(cfg.elapsedMs)
  const durationMs = toFiniteNumber(cfg.durationMs)
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(durationMs)) return 0
  if (elapsedMs <= 0 || durationMs <= 0 || elapsedMs >= durationMs) return 0
  const progress = elapsedMs / durationMs
  const gainRaw = toFiniteNumber(cfg.gain)
  const gain = cfg.gain === undefined || cfg.gain === null ? 1 : (Number.isFinite(gainRaw) ? Math.max(0, gainRaw) : 1)
  let envelopeFactor = 1
  if (cfg.envelope !== undefined && cfg.envelope !== null) {
    if (Array.isArray(cfg.envelope)) {
      const sampled = sampleEnvelope(cfg.envelope, progress)
      if (sampled !== null) envelopeFactor = sampled
    } else {
      const single = toFiniteNumber(cfg.envelope)
      if (Number.isFinite(single)) envelopeFactor = clamp01(single)
    }
  }
  const levelRaw = toFiniteNumber(cfg.level)
  let amplitude
  if (cfg.level !== undefined && cfg.level !== null && Number.isFinite(levelRaw)) {
    amplitude = clamp01(levelRaw)
  } else if (typeof cfg.text === 'string' && cfg.text.length) {
    amplitude = textAmplitude(cfg.text, elapsedMs)
  } else {
    amplitude = 0
  }
  return clamp01(amplitude * gain * envelopeFactor)
}

/** 有状态口型采样器：只吃调用方给的播放时钟（elapsedMs/durationMs/level），
 *  内部记录单调非递减的最后时间戳——时间回拨的旧样本返回 0，不重新张嘴；
 *  reset() 清掉时钟状态（下一句从头开始）。gain 在创建时固定。 */
export function createLipsync(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const rawGain = toFiniteNumber(opts.gain)
  const fixedGain = opts.gain === undefined || opts.gain === null ? 1 : (Number.isFinite(rawGain) ? Math.max(0, rawGain) : 1)
  let lastElapsed = null
  return {
    sample(input = {}) {
      const cfg = input && typeof input === 'object' ? input : {}
      const elapsed = toFiniteNumber(cfg.elapsedMs)
      if (!Number.isFinite(elapsed)) return 0
      if (lastElapsed !== null && elapsed < lastElapsed) return 0
      lastElapsed = elapsed
      return opennessAt({ ...cfg, gain: fixedGain })
    },
    reset() {
      lastElapsed = null
    },
  }
}
