import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')
test('P4 导演重建/禁用：ensureLive2dDirector 在替换前清理全部 thinking/settle 定时器', () => {
  const src = fs.readFileSync(path.join(plugin, 'src', 'index.js'), 'utf8')
  const fn = src.indexOf('  function ensureLive2dDirector() {')
  const end = src.indexOf('  function live2dDirectorEnabled()', fn)
  assert.ok(fn > 0 && end > fn)
  const block = src.slice(fn, end)
  assert.ok(block.includes('if (live2dDirector) clearLive2dDirectorTimers()'))
  assert.ok(block.includes('live2dDirector = createLive2dDirector({'))
  const ci = src.indexOf('  function clearLive2dDirectorTimers() {')
  assert.ok(ci > 0)
  const cblock = src.slice(ci, ci + 320)
  assert.ok(cblock.includes('live2dThinkingTimers.values()'))
  assert.ok(cblock.includes('live2dSettleTimers.values()'))
  assert.ok(cblock.includes('live2dThinkingTimers.clear()') && cblock.includes('live2dSettleTimers.clear()'))
})
