import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { contextText, CONTEXT_ENTRIES } from '../src/exposure/context.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('C1：记忆空态/基础摘要截断提示全部来自 ContextEntry，模板输出与原字面量一致', () => {
  const ids = new Set(CONTEXT_ENTRIES.map((e) => e.id))
  for (const id of ['ctx.assembler.memory-none', 'ctx.assembler.base-summary-truncated', 'ctx.assembler.degrade.memory-short']) {
    assert.ok(ids.has(id), '缺少 ContextEntry: ' + id)
  }
  assert.equal(contextText('ctx.assembler.memory-none', {}, { noAudit: true }), '没有相关记忆')
  assert.equal(contextText('ctx.assembler.base-summary-truncated', {}, { noAudit: true }), '（基础摘要已截断）')
  assert.equal(contextText('ctx.assembler.degrade.memory-short', {}, { noAudit: true }), '记忆暂时读不到')
  assert.equal(CONTEXT_ENTRIES.length, 27)
})

test('C1 静态约束：assembler/budget 不再硬编码这些提示正文', () => {
  const assembler = fs.readFileSync(path.join(plugin, 'src', 'context', 'assembler.js'), 'utf8')
  const budget = fs.readFileSync(path.join(plugin, 'src', 'context', 'budget.js'), 'utf8')
  for (const term of ["'没有相关记忆'", "'记忆暂时读不到'"]) {
    assert.equal(assembler.includes(term), false, 'assembler 仍硬编码 ' + term)
  }
  assert.equal(budget.includes("'（基础摘要已截断）'"), false, 'budget 仍硬编码截断提示')
  assert.ok(assembler.includes("contextText('ctx.assembler.memory-none'"))
  assert.ok(assembler.includes("contextText('ctx.assembler.degrade.memory-short'"))
  assert.ok(budget.includes("contextText('ctx.assembler.base-summary-truncated'"))
})
