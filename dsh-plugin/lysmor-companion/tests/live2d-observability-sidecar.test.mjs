import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLive2dObservability } from '../src/live2d-observability.js'
test('P7 观测 sidecar：保留 attempts/unsupported/breakerOpen/lastErrorCode，breakerOpen 参与 sidecarBreaker 比值，未知字段/超长错误码不外泄', () => {
  const obs = buildLive2dObservability({ metrics: { sidecar: { calls: 5, attempts: 7, unsupported: 2, breakerOpen: 1, ok: 3, secret: '不应该出现', lastErrorCode: 'E'.repeat(80) } } })
  const sc = obs.counters.sidecar
  assert.equal(sc.attempts, 7)
  assert.equal(sc.unsupported, 2)
  assert.equal(sc.breakerOpen, 1)
  assert.equal(sc.lastErrorCode.length, 32)
  assert.equal(Object.prototype.hasOwnProperty.call(sc, 'secret'), false)
  assert.equal(obs.ratios.sidecarOk, 0.6)
  assert.equal(obs.ratios.sidecarBreaker, 0.2)
  const outer = buildLive2dObservability({ metrics: { sidecar: { calls: 4, breaker: 1, breakerOpen: 0 } } })
  assert.equal(outer.ratios.sidecarBreaker, 0, '显式 breakerOpen（含0）优先于旧 breaker 字段')
  const zero = buildLive2dObservability({ metrics: { sidecar: { calls: 0, attempts: 2 } } })
  assert.equal(zero.ratios.sidecarOk, null)
})
