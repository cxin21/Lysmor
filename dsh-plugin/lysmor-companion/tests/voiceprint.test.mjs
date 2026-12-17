/** WP-A 声纹纯模块测试：向量归一 / cosine 边界 / 注册 / band 打分与非法输入。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  VOICEPRINT_DEFAULTS,
  normalizeVector,
  cosineSimilarity,
  enrollVoice,
  scoreEmbedding,
} from '../src/speech/voiceprint.js'

test('VOICEPRINT_DEFAULTS：默认阈值与最小样本数', () => {
  assert.deepEqual(VOICEPRINT_DEFAULTS, { matchThreshold: 0.7, rejectThreshold: 0.45, minSamples: 2 })
  assert.ok(Object.isFrozen(VOICEPRINT_DEFAULTS))
})

test('normalizeVector：合法向量 L2 归一化新数组；非法/零向量 → null；不改入参', () => {
  const input = [3, 4]
  const out = normalizeVector(input)
  assert.ok(Math.abs(out[0] - 0.6) < 1e-12)
  assert.ok(Math.abs(out[1] - 0.8) < 1e-12)
  assert.notEqual(out, input, '必须返回新数组')
  assert.deepEqual(input, [3, 4], '不得修改入参')
  const unit = normalizeVector([7])
  assert.deepEqual(unit, [1])
  const negative = normalizeVector([-3, 4])
  assert.ok(Math.abs(negative[0] + 0.6) < 1e-12)
  assert.ok(Math.abs(negative[1] - 0.8) < 1e-12)
  const norm = Math.sqrt(out.reduce((s, x) => s + x * x, 0))
  assert.ok(Math.abs(norm - 1) < 1e-12)
  for (const v of [null, undefined, 'x', 42, {}, [], [0], [0, 0, 0], [NaN, 1], [1, Infinity], [1, -Infinity], ['1', 2], [1, null], [[1], 2]]) {
    assert.equal(normalizeVector(v), null, '非法向量应返回 null：' + JSON.stringify(v))
  }
})

test('cosineSimilarity：相同=1、反向=-1、正交=0、clamp 到 [-1,1]；非法输入 null', () => {
  assert.equal(cosineSimilarity([1, 2, 3], [1, 2, 3]), 1)
  assert.equal(cosineSimilarity([0.3, -0.4, 0.85], [0.3, -0.4, 0.85]), 1)
  assert.equal(cosineSimilarity([3, 4], [6, 8]), 1, '同向缩放向量=1')
  assert.equal(cosineSimilarity([1, 2, 3], [-1, -2, -3]), -1)
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1)
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0)
  assert.equal(cosineSimilarity([1, 0], [0, 5]), 0)
  // 浮点结果必须在 [-1,1] 且对称
  const a = [0.1, 0.7, -0.3, 0.5]
  const b = [-0.2, 0.4, 0.6, 0.1]
  const ab = cosineSimilarity(a, b)
  const ba = cosineSimilarity(b, a)
  assert.ok(ab >= -1 && ab <= 1)
  assert.ok(Math.abs(ab - ba) < 1e-12)
  // 输入不变
  const snapA = a.slice()
  const snapB = b.slice()
  cosineSimilarity(a, b)
  assert.deepEqual(a, snapA)
  assert.deepEqual(b, snapB)
  const bads = [
    [null, [1, 0]], [[1, 0], null], [undefined, [1, 0]], ['x', [1, 0]], [42, [1, 0]], [{}, [1, 0]],
    [[], []], [[], [1, 0]], [[1, 0], []], [[1, 0], [1, 0, 0]], [[1, 0, 0], [1, 0]],
    [[0, 0], [1, 0]], [[1, 0], [0, 0]], [[0, 0], [0, 0]], [[-0, 0], [1, 0]],
    [[NaN, 1], [1, 0]], [[1, 0], [NaN, 1]], [[Infinity, 1], [1, 0]], [['1', 0], [1, 0]], [[1, null], [1, 0]],
  ]
  for (const [x, y] of bads) {
    assert.equal(cosineSimilarity(x, y), null, '应返回 null：' + JSON.stringify([x, y]))
  }
})

test('enrollVoice：过滤非法样本、不足样本 → null、centroid 为均值再归一、字段与不可变性', () => {
  assert.equal(enrollVoice({ embeddings: [[1, 0]] }), null, '默认 minSamples=2，单样本不足')
  assert.equal(enrollVoice({ embeddings: [[1, 0], 'bad'] }), null, '非法样本被过滤后不足 2')
  assert.equal(enrollVoice({ embeddings: [[1, 0], null, [0, 0], ['x', 1], [NaN, 1]] }), null)
  assert.equal(enrollVoice({ embeddings: [[1, 0], [0, 1]], minSamples: 3 }), null)
  assert.equal(enrollVoice({ embeddings: [] }), null)
  assert.equal(enrollVoice({ embeddings: 'not-array' }), null)
  assert.equal(enrollVoice({}), null)
  assert.equal(enrollVoice(null), null)
  assert.equal(enrollVoice(), null)

  const raw = [[1, 0], [0, 0], null, ['x', 1], [0, 1], [3, 4]]
  const snap = structuredClone(raw)
  const p = enrollVoice({ embeddings: raw, now: 1700000000000 })
  assert.equal(p.version, 1)
  assert.equal(p.createdAt, 1700000000000)
  assert.deepEqual(raw, snap, '不得修改入参')
  assert.equal(p.embeddings.length, 3, '应只保留 3 个合法样本')
  assert.ok(Math.abs(p.embeddings[0][0] - 1) < 1e-12)
  assert.ok(Math.abs(p.embeddings[1][1] - 1) < 1e-12)
  assert.ok(Math.abs(p.embeddings[2][0] - 0.6) < 1e-12)
  assert.ok(Math.abs(p.embeddings[2][1] - 0.8) < 1e-12)
  assert.ok(p.centroid && p.centroid.length === 2)
  const expected = normalizeVector([(1 + 0 + 0.6) / 3, (0 + 1 + 0.8) / 3])
  assert.ok(Math.abs(p.centroid[0] - expected[0]) < 1e-12)
  assert.ok(Math.abs(p.centroid[1] - expected[1]) < 1e-12)
  const cnorm = Math.hypot(p.centroid[0], p.centroid[1])
  assert.ok(Math.abs(cnorm - 1) < 1e-12)

  const same = enrollVoice({ embeddings: [[1, 0], [1, 0]], minSamples: 2, now: 0 })
  assert.equal(same.createdAt, 0, 'now=0 应原样保留')
  assert.deepEqual(same.centroid, [1, 0])
  assert.equal(same.version, 1)
  const one = enrollVoice({ embeddings: [[0, 2]], minSamples: 1 })
  assert.equal(one.embeddings.length, 1)
  assert.deepEqual(one.embeddings[0], [0, 1])
  assert.deepEqual(one.centroid, [0, 1])
  assert.ok(typeof one.createdAt === 'number')
})

test('enrollVoice：默认 createdAt 取 Date.now（在调用区间内）', () => {
  const before = Date.now()
  const p = enrollVoice({ embeddings: [[1, 0], [0, 1]] })
  const after = Date.now()
  assert.ok(p.createdAt >= before && p.createdAt <= after, 'createdAt 应为当前时间')
})

test('scoreEmbedding：owner / other / uncertain / invalid band 与 score', () => {
  const profile = { embeddings: [[1, 0]] }
  const owner = scoreEmbedding([1, 0], profile)
  assert.deepEqual(owner, { score: 1, band: 'owner', reason: 'ok' })
  assert.deepEqual(scoreEmbedding([0.6, 0.8], profile).band, 'uncertain')
  const gray = scoreEmbedding([0.6, 0.8], profile)
  assert.ok(gray.score > 0.45 && gray.score < 0.7, '灰区分数应落在阈值之间：' + gray.score)
  assert.deepEqual(scoreEmbedding([0, 1], profile), { score: 0, band: 'other', reason: 'ok' })
  assert.deepEqual(scoreEmbedding([-1, 0], profile), { score: -1, band: 'other', reason: 'ok' })
  // 阈值边界包含等号：score>=match owner；score<=reject other
  assert.deepEqual(scoreEmbedding([1, 0], profile, { matchThreshold: 1, rejectThreshold: 0.45 }), { score: 1, band: 'owner', reason: 'ok' })
  assert.deepEqual(scoreEmbedding([0, 1], profile, { matchThreshold: 0.5, rejectThreshold: 0 }), { score: 0, band: 'other', reason: 'ok' })
  // 0 分在自定义更窄阈值下为 uncertain
  assert.deepEqual(scoreEmbedding([0, 1], profile, { matchThreshold: 0.5, rejectThreshold: -0.5 }), { score: 0, band: 'uncertain', reason: 'ok' })
  // 取 profile.embeddings 中最大 cosine（非第一个）
  const multi = { embeddings: [[0.6, 0.8], [0, 1], [1, 0]] }
  assert.deepEqual(scoreEmbedding([1, 0], multi), { score: 1, band: 'owner', reason: 'ok' })
  const multi2 = { embeddings: [[0, 1], [-1, 0], [0.6, 0.8]] }
  const r2 = scoreEmbedding([0.6, 0.8], multi2)
  assert.equal(r2.band, 'owner')
  assert.ok(r2.score > 0.999999)
  // 不修改入参
  const emb = [1, 0]
  const snapProfile = structuredClone(profile)
  const thresholds = { matchThreshold: 1, rejectThreshold: 0 }
  scoreEmbedding(emb, profile, thresholds)
  assert.deepEqual(emb, [1, 0])
  assert.deepEqual(profile, snapProfile)
  assert.deepEqual(thresholds, { matchThreshold: 1, rejectThreshold: 0 })
})

test('scoreEmbedding：阈值 merge DEFAULTS（部分/非法阈值回落默认，不改入参）', () => {
  const profile = { embeddings: [[0.6, 0.8]] } // 与 [1,0] cosine≈0.6
  // 默认：0.45 < 0.6 < 0.7 → uncertain
  assert.equal(scoreEmbedding([1, 0], profile).band, 'uncertain')
  // 部分阈值：matchThreshold 0.5 → 0.6 >= 0.5 → owner（reject 默认 0.45）
  const t1 = { matchThreshold: 0.5 }
  assert.equal(scoreEmbedding([1, 0], profile, t1).band, 'owner')
  assert.deepEqual(t1, { matchThreshold: 0.5 })
  // 部分阈值：rejectThreshold 0.65 → 0.6 <= 0.65 → other（match 默认 0.7）
  const t2 = { rejectThreshold: 0.65 }
  const r2 = scoreEmbedding([1, 0], profile, t2)
  assert.equal(r2.band, 'other')
  assert.deepEqual(t2, { rejectThreshold: 0.65 })
  // 非法阈值类型/NaN 回落默认
  assert.equal(scoreEmbedding([1, 0], profile, { matchThreshold: 'abc', rejectThreshold: NaN }).band, 'uncertain')
  assert.equal(scoreEmbedding([1, 0], profile, null).band, 'uncertain')
  assert.equal(scoreEmbedding([1, 0], { embeddings: [[1, 0]] }, { matchThreshold: 'x', rejectThreshold: 0 }).band, 'owner')
})

test('scoreEmbedding：无效 embedding/profile → {score:null, band:unknown, reason:invalid}，永不 throw', () => {
  const invalid = { score: null, band: 'unknown', reason: 'invalid' }
  const goodProfile = { embeddings: [[1, 0]] }
  const goodEmb = [1, 0]
  for (const emb of [null, undefined, [], [0, 0], [NaN, 1], [Infinity, 1], ['1', 0], [1, 0, 0], 'x', 42, {}]) {
    assert.deepEqual(scoreEmbedding(emb, goodProfile), invalid, 'embedding 非法：' + JSON.stringify(emb))
  }
  for (const prof of [null, undefined, {}, { embeddings: [] }, { embeddings: null }, { embeddings: 'x' }, { embeddings: 42 }, { embeddings: [[0, 0]] }, { embeddings: [null, 'x'] }, { embeddings: [[1, 0, 0]] }]) {
    assert.deepEqual(scoreEmbedding(goodEmb, prof), invalid, 'profile 非法：' + JSON.stringify(prof))
  }
  assert.deepEqual(scoreEmbedding([1, 0], { embeddings: [[0, 0], [1, 0]] }), { score: 1, band: 'owner', reason: 'ok' }, '跳过非法参考向量')
  // 永不 throw：getter 抛错
  const evilProfile = {}
  Object.defineProperty(evilProfile, 'embeddings', { get() { throw new Error('boom') } })
  assert.deepEqual(scoreEmbedding(goodEmb, evilProfile), invalid)
  const evilThresholds = {}
  Object.defineProperty(evilThresholds, 'matchThreshold', { get() { throw new Error('boom') } })
  assert.deepEqual(scoreEmbedding(goodEmb, goodProfile, evilThresholds), invalid)
  // 与 enrollVoice 集成：用注册后的 profile 打分
  const enrolled = enrollVoice({ embeddings: [[1, 0], [0.9, 0.1]], now: 1 })
  assert.equal(scoreEmbedding([1, 0], enrolled).band, 'owner')
  assert.equal(scoreEmbedding([0, 1], enrolled).band, 'other')
})

test('对抗性输入：抛错 getter / 异常数组元素 / revoked Proxy 不 throw（返回 null 或 invalid）', () => {
  const invalid = { score: null, band: 'unknown', reason: 'invalid' }
  const evil = []
  Object.defineProperty(evil, '0', { get() { throw new Error('idx boom') } })
  evil.length = 1
  assert.equal(normalizeVector(evil), null, '元素 getter 抛错 → null')
  assert.equal(cosineSimilarity(evil, [1, 0]), null)
  assert.equal(cosineSimilarity([1, 0], evil), null)
  assert.equal(normalizeVector([0.5, 0.5, { toString() { throw new Error('boom') } }]), null)
  const revoked = Proxy.revocable([1, 0], {})
  revoked.revoke()
  assert.equal(normalizeVector(revoked.proxy), null, 'revoked Proxy → null')
  assert.equal(cosineSimilarity(revoked.proxy, [1, 0]), null)
  assert.equal(cosineSimilarity([1, 0], revoked.proxy), null)
  assert.deepEqual(scoreEmbedding(evil, { embeddings: [[1, 0]] }), invalid, 'embedding 元素异常 → invalid')
  assert.deepEqual(scoreEmbedding([1, 0], { embeddings: [evil] }), invalid, '参考向量元素异常 → invalid')
  assert.deepEqual(scoreEmbedding([1, 0], { embeddings: [[1, 0]] }, { get matchThreshold() { throw new Error('th boom') } }), invalid)
  assert.equal(enrollVoice({ embeddings: [evil, revoked.proxy, [1, 0]] }), null, '异常样本被过滤且不 throw（不足 2 个有效样本）')
  const enrolled = enrollVoice({ embeddings: [evil, [1, 0], [0.9, 0.1]] })
  assert.ok(enrolled && Array.isArray(enrolled.embeddings) && enrolled.embeddings.length === 2, '异常样本被跳过，有效样本仍可注册')
})
