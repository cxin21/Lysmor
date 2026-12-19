import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.join(here, '..')

test('P1 SSE 客户端退避：500ms*2^n + jitter、封顶 30s、pending 不被轮询绕过、onopen 重置', () => {
  const client = fs.readFileSync(path.join(plugin, 'src', 'client.js'), 'utf8')
  const a = client.indexOf('  function live2dSseBackoffMs(attempt) {')
  assert.ok(a > 0)
  const fnBlock = client.slice(a, a + 520)
  assert.ok(fnBlock.includes('Math.pow(2, n)'))
  assert.ok(fnBlock.includes('0.8 + Math.random() * 0.4'))
  assert.ok(fnBlock.includes('Math.min(30000'))
  assert.ok(client.includes("if (LIVE2D_SSE.retryTimer && LIVE2D_SSE.sid === sid) return"), 'pending 退避期间轮询不得绕过')
  const cStart = client.indexOf('  function live2dConnectEvents() {')
  const errAt = client.indexOf('    es.onerror = function () {', cStart)
  assert.ok(cStart >= 0 && errAt > cStart)
  const errBlock = client.slice(errAt, errAt + 1800)
  assert.ok(errBlock.includes('live2dSseBackoffMs(attempt)'))
  assert.ok(errBlock.includes('LIVE2D_SSE.retryAttempt = attempt + 1'))
  assert.ok(errBlock.includes('LIVE2D_SSE.retryTimer = setTimeout('))
  assert.ok(errBlock.includes('LIVE2D_SSE.es === es) LIVE2D_SSE.es = null'))
  assert.ok(client.includes('LIVE2D_SSE.retryAttempt = 0; LIVE2D_SSE.nextRetryMs = 0; LIVE2D_SSE.lastEventAt = Date.now()'))
  assert.ok(client.includes("if (LIVE2D_SSE.retryTimer) clearTimeout(LIVE2D_SSE.retryTimer)"))
  assert.ok(client.includes('sseBackoffMs: live2dSseBackoffMs'))
})
