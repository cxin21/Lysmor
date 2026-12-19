/** SSE 出口工厂回归（M0-2 审查 M-2/M-3）：405、响应头、续传/重同步、连接上限、背压丢弃、关闭清理、心跳。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const ev = await import('file://' + path.join(SRC, 'shared/events.js').replace(/\\/g, '/'))

function makeReq(opts = {}) {
  const req = new EventEmitter()
  req.method = opts.method || 'GET'
  req.headers = opts.headers || {}
  return req
}

function makeRes() {
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.chunks = []
  res.ended = false
  res.destroyed = false
  res.writableLength = 0
  res.writeHead = (code, headers) => { res.status = code; Object.assign(res.headers, headers || {}); return res }
  res.write = (chunk) => { res.chunks.push(String(chunk)); return true }
  res.end = (chunk) => { if (chunk !== undefined) res.chunks.push(String(chunk)); res.ended = true; return res }
  Object.defineProperty(res, 'body', { get: () => res.chunks.join('') })
  return res
}

const connect = (handler, opts = {}) => {
  const req = makeReq(opts)
  const res = makeRes()
  handler(req, res)
  return { req, res }
}

test('非 GET → 405 JSON，且不建立订阅/定时器', () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus })
  const { res } = connect(h, { method: 'POST' })
  assert.equal(res.status, 405)
  assert.match(String(res.headers['content-type']), /application\/json/)
  assert.deepEqual(JSON.parse(res.body), { ok: false, error: 'method not allowed' })
  assert.equal(h.stats().active, 0)
  assert.equal(bus.counts().subscribers, 0)
})

test('GET：四个响应头 + 首帧 : connected + 订阅生效', () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus })
  const { res } = connect(h)
  assert.equal(res.status, 200)
  assert.match(String(res.headers['content-type']), /text\/event-stream/)
  assert.equal(res.headers['cache-control'], 'no-cache')
  assert.equal(res.headers.connection, 'keep-alive')
  assert.equal(res.headers['x-accel-buffering'], 'no')
  assert.match(res.body, /^: connected\n\n/)
  assert.equal(h.stats().active, 1)
  assert.equal(bus.counts().subscribers, 1)
})

test('续传命中：只补 lastId 之后的事件', () => {
  const bus = ev.createEventBus()
  const f = (n) => ({ session: 's', lane: 'work', type: 'work/state', payload: { phase: 'thinking', turn: n } })
  bus.publish(f(1)); bus.publish(f(2)); bus.publish(f(3))
  const h = ev.createSseHandler({ bus })
  const { res } = connect(h, { headers: { 'last-event-id': 'work:1' } })
  const frames = res.body.split('\n\n').filter((b) => b.indexOf('event: work/state') >= 0)
  assert.equal(frames.length, 2, '只补 lastId 之后的两条')
  const env2 = JSON.parse(frames[0].split('\ndata: ')[1])
  assert.equal(env2.session, 's', 'data 信封带 session（客户端按会话过滤）')
  assert.equal(env2.type, 'work/state')
  assert.deepEqual(env2.payload, { phase: 'thinking', turn: 2 })
  assert.match(res.body, /"turn":3/)
  assert.equal(res.body.includes('"turn":1'), false, '命中后不得重发 lastId 自身')
  assert.equal(res.body.includes('sys/resync'), false)
})

test('续传未命中：先 : resync 注释 + sys/resync 事件（无 id），再补环形全部', () => {
  const bus = ev.createEventBus()
  const f = (n) => ({ session: 's', lane: 'work', type: 'work/state', payload: { turn: n } })
  bus.publish(f(1)); bus.publish(f(2))
  const h = ev.createSseHandler({ bus })
  const { res } = connect(h, { headers: { 'last-event-id': 'gone:999' } })
  assert.match(res.body, /^: resync\n\n/)
  assert.match(res.body, /event: sys\/resync\ndata: \{[^\n]*"type":"sys\/resync"[^\n]*"payload":\{"count":2\}\}\n\n/)
  assert.match(res.body, /id: work:1/)
  assert.match(res.body, /id: work:2/)
})

test('连接上限：超过 maxClients → 503；关闭后名额释放', () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus, maxClients: 1 })
  const first = connect(h)
  assert.equal(h.stats().active, 1)
  const second = connect(h)
  assert.equal(second.res.status, 503)
  assert.deepEqual(JSON.parse(second.res.body), { ok: false, error: 'too many event streams' })
  first.res.emit('close')
  assert.equal(h.stats().active, 0, 'close 必须释放名额')
  assert.equal(bus.counts().subscribers, 0, 'close 必须退订')
  const third = connect(h)
  assert.equal(third.res.status, 200)
})

test('背压：写缓冲超限时丢帧并计数，不阻塞 publish', () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus, maxBufferBytes: 1024 })
  const { res } = connect(h)
  const before = res.body.length
  res.writableLength = 2048
  const pub = bus.publish({ session: 's', lane: 'work', type: 'work/state', payload: { turn: 9 } })
  assert.ok(pub, 'publish 本身必须成功（不能因慢客户端失败）')
  assert.equal(res.body.length, before, '慢客户端不应再收到帧')
  assert.equal(h.stats().droppedWrites, 1)
})

test('关闭清理：退订 + 停写；重复 close 幂等', () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus })
  const { res } = connect(h)
  assert.equal(bus.counts().subscribers, 1)
  res.emit('close')
  res.emit('close')
  assert.equal(bus.counts().subscribers, 0)
  const len = res.body.length
  bus.publish({ session: 's', lane: 'work', type: 'work/state', payload: { turn: 2 } })
  assert.equal(res.body.length, len, '关闭后不得再写入')
})

test('心跳：按 heartbeatMs 写 : heartbeat（用 20ms 注入验证周期与内容）', async () => {
  const bus = ev.createEventBus()
  const h = ev.createSseHandler({ bus, heartbeatMs: 20 })
  const { res } = connect(h)
  // 事件循环/系统负载高时固定 70ms 睡醒可能只收到 1 次心跳；有界轮询到至少 2 次，避免时间片抖动造成假红。
  const deadline = Date.now() + 2000
  let beats = 0
  while (Date.now() < deadline) {
    beats = (res.body.match(/: heartbeat/g) || []).length
    if (beats >= 2) break
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.ok(beats >= 2, '至少两次心跳，实际 ' + beats)
  res.emit('close')
})
