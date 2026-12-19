/** P6：真实 deepseek-niang rig catalog 作为 createWorkshop 默认 catalog 的端到端路径验证（save/list/preview/export 均不逐调用传 catalog）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorkshop } from '../src/live2d-workshop.js'
import { loadRigCatalog } from '../src/live2d-rig.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')

function program() {
  return {
    schemaVersion: 1,
    name: '默认画像招手',
    durationMs: 1200,
    loop: false,
    fadeInMs: 200,
    fadeOutMs: 300,
    priority: 2,
    tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0.6, 'linear'], [1, 0, 'linear']] }],
  }
}

test('P6 真实 rig defaultCatalog：save/list/preview/exportMotion3 不逐调用传 catalog 也能完成；无 catalog 实例必须 CATALOG_REQUIRED', (t) => {
  const assetsDir = path.join(PLUGIN_ROOT, 'assets', 'live2d')
  const realCat = loadRigCatalog({ assetsDir })
  assert.ok(realCat && realCat.ok !== false, '真实 rig catalog 必须可加载')
  assert.ok(realCat.modelId && realCat.modelHash, '真实 catalog 必须带 modelId/modelHash')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-workshop-real-default-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  const ws = createWorkshop({ stateDir: path.join(tmp, 'state-default'), catalog: realCat })
  const saved = ws.save({ name: '默认画像验证招手', program: program(), modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(saved.ok, true, 'save 使用 defaultCatalog 必须成功: ' + JSON.stringify(saved))
  assert.ok(saved.id)
  const listed = ws.list({ modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(listed.ok, true)
  assert.ok((listed.entries || []).some((x) => x.id === saved.id), 'list 应包含刚保存动作')
  const prev = ws.preview({ id: saved.id, modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(prev.ok, true, 'preview 使用 defaultCatalog 必须成功: ' + JSON.stringify(prev))
  const outDir = path.join(tmp, 'export-default')
  fs.mkdirSync(outDir, { recursive: true })
  const exp = ws.exportMotion3({ id: saved.id, modelId: realCat.modelId, modelHash: realCat.modelHash, outDir })
  assert.equal(exp.ok, true, 'exportMotion3 使用 defaultCatalog 必须成功: ' + JSON.stringify(exp))
  assert.ok(fs.existsSync(exp.path), '导出的 motion3 文件必须存在: ' + exp.path)

  const wsNoCat = createWorkshop({ stateDir: path.join(tmp, 'state-nocat') })
  const denied = wsNoCat.save({ name: '无目录对照', program: program(), modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'CATALOG_REQUIRED', '负控：无默认 catalog 的实例仍必须 CATALOG_REQUIRED')
})
