/** 声纹纯逻辑（全双工插话方案 §4.2 / §6.1）：向量归一、cosine、注册、band 打分。
 *
 *  纯 ESM、无 IO、无全局状态；不依赖具体声纹模型（嵌入由外部 provider 提供）。
 *  阈值仅为初值，待真实样本标定；所有函数对非法输入返回 null / invalid，不抛错。
 *  许可说明：本文件为原创纯逻辑代码，不包含/不授权任何嵌入模型、权重或外部服务；模型权重与服务许可由接入 provider 方另行核实。
 */

export const VOICEPRINT_DEFAULTS = Object.freeze({
  matchThreshold: 0.7,
  rejectThreshold: 0.45,
  minSamples: 2,
})

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

function validVector(v) {
  try {
    if (!Array.isArray(v) || v.length === 0) return false
    for (let i = 0; i < v.length; i++) {
      if (!isFiniteNumber(v[i])) return false
    }
    return true
  } catch {
    return false
  }
}

/** L2 归一化新数组；非数组/空/含非有限数字/零向量 → null。不修改入参。 */
export function normalizeVector(v) {
  try {
    if (!validVector(v)) return null
    let sum = 0
    for (let i = 0; i < v.length; i++) sum += v[i] * v[i]
    if (!Number.isFinite(sum) || sum <= 0) return null
    const norm = Math.sqrt(sum)
    if (!Number.isFinite(norm) || norm <= 0) return null
    const out = new Array(v.length)
    for (let i = 0; i < v.length; i++) out[i] = v[i] / norm
    return out
  } catch {
    return null
  }
}

/** cosine 相似度：长度相同非空有限数字；零向量/非数组/长度不等/不可计算 → null；结果 clamp 到 [-1,1]。 */
export function cosineSimilarity(a, b) {
  try {
    if (!validVector(a) || !validVector(b) || a.length !== b.length) return null
    let dot = 0
    let sumA = 0
    let sumB = 0
    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i]
      sumA += a[i] * a[i]
      sumB += b[i] * b[i]
    }
    if (!Number.isFinite(dot) || !Number.isFinite(sumA) || !Number.isFinite(sumB)) return null
    if (sumA <= 0 || sumB <= 0) return null
    const denom = Math.sqrt(sumA * sumB)
    if (!Number.isFinite(denom) || denom <= 0) return null
    let s = dot / denom
    if (!Number.isFinite(s)) return null
    if (s > 1) s = 1
    if (s < -1) s = -1
    // 浮点误差吸附：相同/反向向量必须精确得到 1 / -1。
    if (s > 1 - 1e-12) s = 1
    else if (s < -1 + 1e-12) s = -1
    return s === 0 ? 0 : s
  } catch {
    return null
  }
}

/** 注册声纹：过滤非法样本；有效样本数 < minSamples（默认 2）→ null；返回归一化样本、centroid 与 createdAt。 */
export function enrollVoice(input) {
  try {
    const it = isPlainObject(input) ? input : {}
    const list = Array.isArray(it.embeddings) ? it.embeddings : []
    const need = isFiniteNumber(it.minSamples) ? it.minSamples : VOICEPRINT_DEFAULTS.minSamples
    const normed = []
    for (const sample of list) {
      const v = normalizeVector(sample)
      if (v) normed.push(v)
    }
    if (normed.length === 0 || normed.length < need) return null
    const dim = normed[0].length
    let sameDim = true
    for (const v of normed) {
      if (v.length !== dim) { sameDim = false; break }
    }
    let centroid = null
    if (sameDim) {
      const mean = new Array(dim).fill(0)
      for (const v of normed) {
        for (let i = 0; i < dim; i++) mean[i] += v[i]
      }
      for (let i = 0; i < dim; i++) mean[i] /= normed.length
      centroid = normalizeVector(mean)
    }
    let createdAt
    if (typeof it.now === 'function') createdAt = it.now()
    else if (it.now !== undefined && it.now !== null) createdAt = it.now
    else createdAt = Date.now()
    return { version: 1, embeddings: normed, centroid, createdAt }
  } catch {
    return null
  }
}

function resolveThresholds(thresholds) {
  const t = isPlainObject(thresholds) ? thresholds : {}
  return {
    matchThreshold: isFiniteNumber(t.matchThreshold) ? t.matchThreshold : VOICEPRINT_DEFAULTS.matchThreshold,
    rejectThreshold: isFiniteNumber(t.rejectThreshold) ? t.rejectThreshold : VOICEPRINT_DEFAULTS.rejectThreshold,
  }
}

function invalidScore() {
  return { score: null, band: 'unknown', reason: 'invalid' }
}

/** 对 profile.embeddings 逐个 cosine 取最大分，按阈值落 band；无效输入 → {score:null, band:'unknown', reason:'invalid'}。永不 throw。 */
export function scoreEmbedding(embedding, profile, thresholds) {
  try {
    if (!isPlainObject(profile) || !Array.isArray(profile.embeddings) || profile.embeddings.length === 0) return invalidScore()
    if (!validVector(embedding)) return invalidScore()
    let best = null
    for (const ref of profile.embeddings) {
      const s = cosineSimilarity(embedding, ref)
      if (s === null) continue
      if (best === null || s > best) best = s
    }
    if (best === null) return invalidScore()
    const { matchThreshold, rejectThreshold } = resolveThresholds(thresholds)
    let band = 'uncertain'
    if (best >= matchThreshold) band = 'owner'
    else if (best <= rejectThreshold) band = 'other'
    return { score: best, band, reason: 'ok' }
  } catch {
    return invalidScore()
  }
}
