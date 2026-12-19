import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')
test('P7 /live2d/status：observability 在 sidecarStats 之后构建，并优先使用 director 富统计（浅拷贝 metrics）', () => {
  const src = fs.readFileSync(path.join(plugin, 'src', 'index.js'), 'utf8')
  const a = src.indexOf("path: '/__lysmor-companion/live2d/status',")
  const b = src.indexOf("'lysmor-companion: live2d status')", a)
  assert.ok(a > 0 && b > a)
  const block = src.slice(a, b)
  const statsAt = block.indexOf('sidecarStats = null')
  const obsAt = block.indexOf('obs = buildLive2dObservability(')
  assert.ok(statsAt > 0 && obsAt > statsAt, 'obs 必须在 sidecarStats 之后构建')
  assert.ok(block.includes('sidecar: sidecarStats || LIVE2D_METRICS.sidecar'))
  assert.ok(block.includes('Object.assign({}, LIVE2D_METRICS,'), '必须浅拷贝 metrics，不得改全局 LIVE2D_METRICS')
})
