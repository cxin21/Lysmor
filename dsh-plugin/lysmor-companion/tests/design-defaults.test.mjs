import test from 'node:test'
import assert from 'node:assert/strict'
import * as cfg from '../src/config.js'
import { normalizeExposureConfig } from '../src/exposure/policy.js'
test('设计对照默认值：exposure 默认 registry/strict，显式 legacy 才回退；clipMixer/其余 Live2D 能力默认关闭', () => {
  const d = cfg.DEFAULTS.exposure
  assert.equal(d.mode, 'registry')
  assert.equal(d.scopeEnforcement, 'strict')
  assert.equal(cfg.DEFAULTS.live2d.clipMixer.enabled, false)
  for (const k of ['freeMotion', 'director', 'lifeLayer', 'contract', 'inlineMarkers', 'workshop']) assert.equal(cfg.DEFAULTS.live2d[k].enabled, false, k)
  const n = normalizeExposureConfig({})
  assert.equal(n.mode, 'registry'); assert.equal(n.scopeEnforcement, 'strict')
  const legacy = normalizeExposureConfig({ exposure: { mode: 'legacy', scopeEnforcement: 'legacy' } })
  assert.equal(legacy.mode, 'legacy'); assert.equal(legacy.scopeEnforcement, 'legacy')
  const s = normalizeExposureConfig({ exposure: { mode: 'registry', scopeEnforcement: 'strict' } })
  assert.equal(s.mode, 'registry'); assert.equal(s.scopeEnforcement, 'strict')
})
