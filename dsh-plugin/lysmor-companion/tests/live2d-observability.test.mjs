import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLive2dObservability, safeRatio } from '../src/live2d-observability.js'

test('safeRatio：零分母与非有限值返回 null，正常值四舍五入到 4 位', () => {
  assert.equal(safeRatio(1, 0), null)
  assert.equal(safeRatio(NaN, 2), null)
  assert.equal(safeRatio(1, 3), 0.3333)
  assert.equal(safeRatio(9, 3), 1, '上限钳制为 1')
})

test('buildLive2dObservability：开关矩阵/计数/比率完整，零样本不伪造比率', () => {
  const obs = buildLive2dObservability({
    features: { clipMixer: true, freeMotion: true, director: true, directorMode: 'sidecar', directorShadow: true, lifeLayer: true, contract: true, inlineMarkers: false, inlineMarkersRequested: true, inlineHostFilterConfirmed: false, workshop: true, rationalL0: false },
    metrics: {
      phaseTransitions: 7, actionsBySource: { llm: 2, inline: 1, director: 3, runtime: 4, auto: 5 }, validationReject: { badMotion: 1 },
      queueDropped: { noClient: 2, stale: 1 }, ssePublished: 10, sseDropped: 2,
      ackStatus: { completed: 3, cancelled: 1, expired: 1, failed: 0, running: 0 },
      sidecar: { calls: 4, timeouts: 1, invalid: 0, errors: 1, breaker: 1, fallback: 1, ok: 2 },
      inline: { accepted: 3, rejected: 1 },
    },
    sse: { subscribers: 2, published: 10, dropped: 2 },
  }, 1700000000000)
  assert.equal(obs.rollout.clipMixer, true)
  assert.equal(obs.rollout.inlineMarkers, false)
  assert.equal(obs.rollout.inlineMarkersRequested, true)
  assert.equal(obs.rollout.inlineHostFilterConfirmed, false)
  assert.equal(obs.rollout.directorMode, 'sidecar')
  assert.equal(obs.rollout.rationalL0, false)
  assert.deepEqual(obs.counters.ack, { total: 5, completed: 3, cancelled: 1, expired: 1, failed: 0 })
  assert.equal(obs.counters.sse.subscribers, 2)
  assert.equal(obs.ratios.ackCompleted, 0.6)
  assert.equal(obs.counters.actionsBySource.auto, 5)
  assert.equal(obs.ratios.ackExpired, 0.2)
  assert.equal(obs.ratios.sidecarOk, 0.5)
  assert.equal(obs.ratios.sidecarFallback, 0.25)
  assert.equal(obs.ratios.inlineReject, 0.25)
  assert.equal(obs.ratios.sseDrop, 0.1667)
  assert.equal(obs.ratios.queueStale, 0.3333)
  assert.equal(obs.at, new Date(1700000000000).toISOString())
  assert.equal(obs.rollback.clipMixer, 'live2d.clipMixer.enabled')
})

test('buildLive2dObservability：空输入安全且不携带正文/未知字段', () => {
  const obs = buildLive2dObservability({ metrics: { sidecar: { calls: 0, secret: '不应该出现' }, userText: '私密正文' }, extraSecret: 'x' })
  assert.equal(obs.ratios.sidecarOk, null)
  assert.equal(obs.ratios.ackCompleted, null)
  const text = JSON.stringify(obs)
  assert.equal(text.includes('不应该出现'), false)
  assert.equal(text.includes('私密正文'), false)
  assert.equal(text.includes('extraSecret'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(obs.counters.sidecar, 'secret'), false)
})
