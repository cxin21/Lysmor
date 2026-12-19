import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('P6 workshop 接线：live2dGetWorkshop 传入真实曝光 rig catalog，并随 modelId/modelHash/runtime.at 变化失效缓存', () => {
  const src = fs.readFileSync(path.join(plugin, 'src', 'index.js'), 'utf8')
  assert.ok(src.includes("let live2dWorkshopSig = ''"))
  const a = src.indexOf('  function live2dGetWorkshop() {')
  const b = src.indexOf('  async function live2dSidecarInvoke(', a)
  assert.ok(a > 0 && b > a)
  const block = src.slice(a, b)
  assert.ok(block.includes('exposureRigCatalog()'), '必须从真实曝光 rig 取 catalog')
  assert.ok(block.includes('createWorkshop({ stateDir: STATE_DIR, catalog:'), '必须把 catalog 传给 createWorkshop')
  assert.ok(block.includes('cat.modelId') && block.includes('cat.modelHash') && block.includes('LIVE2D_RUNTIME_PARAMS.at'), '缓存签名必须含 modelId/modelHash/runtime.at')
  assert.ok(block.includes('live2dWorkshopSig === sig'))
})
