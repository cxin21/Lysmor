import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInlineParser, drainInlineFlush } from '../src/live2d-inline.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('drainInlineFlush：空值安全归一化；保留 text/actions/rejected（含真实 parser 尾部未闭合标记）', () => {
  assert.deepEqual(drainInlineFlush(null), { text: '', actions: [], rejected: [] })
  assert.deepEqual(drainInlineFlush({ text: '尾', actions: [{ command: 'nod' }], rejected: [{ code: 'UNCLOSED', length: 4 }] }), {
    text: '尾', actions: [{ command: 'nod' }], rejected: [{ code: 'UNCLOSED', length: 4 }],
  })
  const p = createInlineParser({})
  const fed = p.feed('你好⟦m:no')
  assert.equal(fed.text, '你好')
  const tail = drainInlineFlush(p.flush())
  assert.equal(tail.text, '')
  assert.ok(tail.rejected.length >= 1, '未闭合内联标记在尾部 flush 必须保留拒绝记录')
  assert.equal(tail.rejected[0].code, 'UNCLOSED')
})

test('E3：index 只经正式 llm/stream 出站钩子过滤；assistant-stream 不再伪装改写/不保留死 parser 状态', () => {
  const index = fs.readFileSync(path.join(plugin, 'src', 'index.js'), 'utf8')
  assert.ok(index.includes("ctx.on('llm/stream'"), '必须挂到宿主正式 llm/stream waterfall')
  assert.ok(index.includes('transformInlineOutboundStream(source'), '必须包装返回给 agent-loop 的 chunk 流')
  assert.equal(index.includes('live2dInlineParsers'), false, '旧 per-session parser 状态必须移除')
  assert.equal(index.includes('createInlineParser'), false, '解析器只在出站变换模块内使用')
  assert.equal(index.includes('drainInlineFlush'), false)
  const start = index.indexOf('function live2dOnAssistantFrame(payload) {')
  const end = index.indexOf('inlineOutboundHookReady = installLive2dInlineOutboundHook()', start)
  assert.ok(start > 0 && end > start)
  const block = index.slice(start, end)
  assert.equal(block.includes('parser.feed'), false, 'assistant-stream 帧不得再尝试解析/改写（emit 返回值会被丢弃）')
  assert.equal(block.includes('⟦m:'), false)
  assert.equal(block.includes('live2dDispatchInline'), false, 'inline 动作只能由 llm/stream 钩子派发')
})

test('出站变换模块在流终止前消费尾部 flush（文本/拒绝计数），不静默丢弃', () => {
  const mod = fs.readFileSync(path.join(plugin, 'src', 'live2d-inline-outbound.js'), 'utf8')
  assert.ok(mod.includes("from './live2d-inline.js'"))
  assert.ok(mod.includes('drainInlineFlush(parser.flush())'))
  assert.ok(mod.includes('function finish()'))
  assert.ok(mod.includes('for (const out of transform.finish()) yield out'))
})
