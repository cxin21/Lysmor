import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('P5 inline action：服务端下发 amp/durationMs，客户端 preset 按 rest 基准缩放并消费 durationMs', () => {
  const server = fs.readFileSync(path.join(plugin, 'src', 'index.js'), 'utf8')
  const start = server.indexOf('  function live2dDispatchInline(sid, action, turn, step) {')
  const end = server.indexOf('  function live2dOnAssistantFrame(payload) {', start)
  const dispatch = server.slice(start, end)
  assert.ok(dispatch.includes('Number.isFinite(Number(p.durationMs))'))
  assert.ok(dispatch.includes('Math.max(0, Math.min(8000, Number(p.durationMs)))'))
  assert.ok(dispatch.includes('Number.isFinite(Number(p.amp))'))

  const client = fs.readFileSync(path.join(plugin, 'src', 'client.js'), 'utf8')
  const a = client.indexOf('  function live2dApplyPreset(model, name, opts) {')
  const b = client.indexOf('  function live2dPushParams(model, item) {', a)
  assert.ok(a >= 0 && b > a)
  const presetFn = client.slice(a, b)
  assert.ok(presetFn.includes('Number(o.amp)'))
  assert.ok(presetFn.includes('Number(o.durationMs)'))
  assert.ok(presetFn.includes('ms: ms, amp: amp'))
  assert.ok(presetFn.includes('Math.max(50, Math.min(8000, dur))'))
  const render = client.indexOf('var __amp = cur.amp == null ? 1 : Math.max(0, Math.min(1, Number(cur.amp)))')
  assert.ok(render > 0, '帧渲染必须消费 preset amp')
  assert.ok(client.includes('__rest + (__v - __rest) * __amp'), 'amp 必须相对首帧 rest 缩放偏差')
  assert.ok(client.includes("live2dDispatch(model, String(item.action || ''), item.priority, item)"))
  assert.ok(client.includes('function live2dDispatch(model, action, priority, opts) {'))
  assert.ok(client.includes('live2dApplyPreset(model, action, opts)'))
})
