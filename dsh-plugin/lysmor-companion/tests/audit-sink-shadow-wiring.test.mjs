import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(HERE, '..', 'src')
const indexSrc = fs.readFileSync(path.join(SRC, 'index.js'), 'utf8')
const clientSrc = fs.readFileSync(path.join(SRC, 'client.js'), 'utf8')

test('M2 全表面审计：index 接线 setAuditSink，aux/TTS/context 汇入主账本且主注入不重复', () => {
  assert.ok(indexSrc.includes("import { recordExposure, setAuditSink, getAuditSink } from './exposure/audit.js'"))
  assert.ok(indexSrc.includes('setAuditSink(auditSink)'), '必须调用 setAuditSink')
  assert.ok(indexSrc.includes("if (channel.startsWith('injected:')) return meta"), '主注入不得重复 push')
  assert.ok(indexSrc.includes('if (!row.kind) row.kind ='), 'aux/TTS/context 行必须有可区分 kind')
})

test('Live2D shadow 兜底不变量：shadow/无导演状态时不抑制 auto；auto 计入观测桶', () => {
  assert.ok(indexSrc.includes('!live2dDirectorOwning(sid)'), 'auto 条件必须使用 owning 判定')
  assert.ok(indexSrc.includes("if (d.shadow === true) return false"), 'shadow 不得接管 auto')
  assert.ok(indexSrc.includes('actionsBySource: { llm: 0, inline: 0, director: 0, runtime: 0, auto: 0 }'))
  assert.ok(indexSrc.includes('LIVE2D_METRICS.actionsBySource.auto'), 'auto 动作必须计入指标')
})

test('真实客户端上报模型身份；服务端按 catalog 补全 modelHash', () => {
  assert.ok(clientSrc.includes("LIVE2D_CTL.modelId = (i === 0 ? 'deepseek-niang' : 'c_0120')"), '加载成功必须记录实际模型 ID')
  assert.ok(clientSrc.includes('modelId: LIVE2D_CTL.modelId || \'\''), '握手必须上报实际 modelId')
  assert.ok(!clientSrc.includes("modelId: '', modelHash: ''"), '不得再上报空模型身份')
  assert.ok(indexSrc.includes('const cat = exposureRigCatalog()'), '服务端必须能按 catalog 补全 hash')
  assert.ok(indexSrc.includes('clientModelHash = String(cat.modelHash'), 'catalog modelHash fallback 必须存在')
})
