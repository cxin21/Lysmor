/** M0-2 统一事件信封回归（设计 §3.1/§3.7/§5.5）：信封字段、seq/id、环形 50、replayFrom 续传与 resync、
 *  payload 清洗（拒正文键 / 超 2KB 整体拒）、subscribe 取消、counts、SSE 线格式。
 *  纯模块在这里测；SSE 路由工厂在 tests/events-sse.test.mjs，真实 apply 注册在 tests/runtime-apply.test.mjs。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const ev = await load('shared/events.js')

const fields = (over) => Object.assign({
  session: 's1',
  lane: 'work',
  type: 'work/state',
  payload: { phase: 'thinking', turn: 1 },
}, over || {})

test('信封：publish 补齐 v/id/seq/ts，保留 session/lane/type 与清洗后的 payload', () => {
  const bus = ev.createEventBus()
  const e = bus.publish(fields({ payload: { phase: 'thinking', turn: 3, step: 1 } }))
  assert.equal(e.v, 1, '信封版本必须是 1')
  assert.equal(e.seq, 1)
  assert.equal(e.id, 'work:1', 'id = <lane>:<seq>')
  assert.equal(e.lane, 'work')
  assert.equal(e.type, 'work/state')
  assert.equal(e.session, 's1')
  assert.deepEqual(e.payload, { phase: 'thinking', turn: 3, step: 1 })
  assert.equal(typeof e.ts, 'number')
  assert.ok(Number.isInteger(e.ts) && e.ts >= 0, 'ts 是单调毫秒（§3.1），不依赖墙钟')
  const e2 = bus.publish({ session: 's', lane: 'work', type: 'work/state', payload: { phase: 'thinking' } })
  assert.ok(e2.ts >= e.ts, 'ts 单调不减（NTP 回拨不会让事件时间倒流）')
  assert.ok(!('text' in e.payload))
})

test('seq 单调 +1、id 带各自 lane：跨 lane 也共用同一串 seq', () => {
  const bus = ev.createEventBus()
  bus.publish(fields())
  const second = bus.publish(fields({ lane: 'talk', type: 'call/state', payload: { state: 'idle' } }))
  const third = bus.publish(fields())
  assert.equal(second.seq, 2)
  assert.equal(second.id, 'talk:2')
  assert.equal(third.seq, 3)
  assert.equal(third.id, 'work:3', 'seq 是全局单调，不是每条 lane 各自计数')
})

test('环形 50：写 60 条后只剩最近 50 条，最老 10 条被淘汰', () => {
  const bus = ev.createEventBus()
  for (let i = 1; i <= 60; i++) bus.publish(fields({ payload: { phase: 'thinking', turn: i } }))
  const all = bus.replayFrom('')
  assert.equal(all.resync, true, '空 lastId 视为未命中')
  assert.equal(all.events.length, 50)
  assert.equal(all.events[0].seq, 11, '1..10 必须被淘汰')
  assert.equal(all.events[49].seq, 60)
  assert.equal(bus.counts().published, 60, 'published 是历史次数，不是环内条数')
})

test('replayFrom 命中：只回 lastId 之后的事件，不带 resync', () => {
  const bus = ev.createEventBus()
  for (let i = 1; i <= 4; i++) bus.publish(fields({ payload: { phase: 'thinking', turn: i } }))
  const out = bus.replayFrom('work:2')
  assert.equal(out.resync, false)
  assert.deepEqual(out.events.map((e) => e.id), ['work:3', 'work:4'])
  const newest = bus.replayFrom('work:4')
  assert.equal(newest.resync, false)
  assert.deepEqual(newest.events, [], '命中最新一条：补发为空但不算 resync')
})

test('replayFrom 未命中：返回环形全部并带 resync（含已被淘汰的旧 id / 陌生 id）', () => {
  const bus = ev.createEventBus({ capacity: 3 })
  for (let i = 1; i <= 5; i++) bus.publish(fields({ payload: { phase: 'thinking', turn: i } }))
  const stale = bus.replayFrom('work:1')
  assert.equal(stale.resync, true, '已知但已淘汰的 id 只能 resync')
  assert.deepEqual(stale.events.map((e) => e.id), ['work:3', 'work:4', 'work:5'])
  const unknown = bus.replayFrom('nope:999')
  assert.equal(unknown.resync, true)
  assert.equal(unknown.events.length, 3)
  const empty = bus.replayFrom()
  assert.equal(empty.resync, true)
  assert.equal(empty.events.length, 3)
})

test('payload 清洗：正文/工具细节键按名拒绝，只留布尔/有限数字/≤64 字符串', () => {
  const bus = ev.createEventBus()
  const e = bus.publish(fields({
    payload: {
      phase: 'thinking',
      turn: 2,
      ok: true,
      text: '不许进来',
      content: '不许进来',
      arguments: { a: 1 },
      args: ['x'],
      reasoning: '不许进来',
      thinking: '不许进来',
      result: '不许进来',
      output: '不许进来',
      diff: '不许进来',
      patch: '不许进来',
      Content: '大小写也不许进来',
      long: 'x'.repeat(65),
      obj: { a: 1 },
      arr: [1, 2],
      nil: null,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
    },
  }))
  assert.deepEqual(Object.keys(e.payload).sort(), ['ok', 'phase', 'turn'])
  assert.deepEqual(e.payload, { phase: 'thinking', turn: 2, ok: true })
  assert.equal(bus.counts().dropped, 0, '被丢的键不影响整条事件')
})

test('payload result 键：只放行 admission 结果枚举（§3.7），任意文本照旧丢弃', () => {
  const bus = ev.createEventBus()
  const ok = bus.publish(fields({ type: 'utterance/admitted', payload: { id: 'u-1', result: 'steered', turnBefore: 2 } }))
  assert.deepEqual(ok.payload, { id: 'u-1', result: 'steered', turnBefore: 2 })
  const bad = bus.publish(fields({ type: 'utterance/admitted', payload: { id: 'u-2', result: '工具结果正文', turnBefore: 2 } }))
  assert.deepEqual(bad.payload, { id: 'u-2', turnBefore: 2 }, '非枚举的 result 仍被丢弃')
  const obj = bus.publish(fields({ payload: { result: { a: 1 } } }))
  assert.deepEqual(obj.payload, {}, '非字符串 result 被丢弃')
})

test('payload 超 2KB：整体拒绝，返回 null 并计入 dropped（不入环、不推订阅者）', () => {
  const bus = ev.createEventBus()
  const big = {}
  for (let i = 0; i < 40; i++) big['k' + i] = 'x'.repeat(64)
  assert.ok(Buffer.byteLength(JSON.stringify(big)) > 2048, '样本本身必须超过 2KB')
  assert.equal(ev.sanitizePayload(big), null)
  const seen = []
  bus.subscribe((e) => seen.push(e))
  assert.equal(bus.publish(fields({ payload: big })), null)
  assert.deepEqual(seen, [])
  assert.deepEqual(bus.counts(), { published: 0, dropped: 1, subscribers: 1 })
  assert.equal(bus.replayFrom('').events.length, 0)
})

test('payload 非对象（null / 数组 / 字符串）整体拒绝', () => {
  const bus = ev.createEventBus()
  assert.equal(ev.sanitizePayload(null), null)
  assert.equal(ev.sanitizePayload([1, 2]), null)
  assert.equal(ev.sanitizePayload('text'), null)
  assert.equal(bus.publish(fields({ payload: 'oops' })), null)
  assert.equal(bus.counts().dropped, 1)
})

test('encodeSse：id/event/data 三段 + 空行，data 必须是单行 JSON', () => {
  const bus = ev.createEventBus()
  const e = bus.publish(fields({ payload: { phase: 'thinking', turn: 1 } }))
  const out = ev.encodeSse(e)
  assert.ok(out.startsWith('id: work:1\nevent: work/state\ndata: '), 'id/event/data 三段')
  assert.ok(out.endsWith('\n\n'), '以空行结束')
  const env = JSON.parse(out.split('\n')[2].slice(6))
  assert.equal(env.session, 's1', 'data 必须带 session（客户端会话过滤）')
  assert.equal(env.type, 'work/state')
  assert.deepEqual(env.payload, { phase: 'thinking', turn: 1 })
  assert.equal(typeof env.seq, 'number')
  const nl = ev.encodeSse({ id: 'work:2', type: 'work/state', payload: { phase: 'a\nb' } })
  const dataLine = nl.split('\n')[2]
  assert.ok(dataLine.startsWith('data: '))
  assert.equal(nl.split('\n\n')[0].split('\n').length, 3, '正文里的换行必须被转义，不能多出一行')
  assert.ok(dataLine.indexOf('\\n') > 0, '换行要编码成字面 \\n')
})

test('sseComment：`: <text>\\n\\n`，文本换行被压平（防注入额外字段）', () => {
  assert.equal(ev.sseComment('resync'), ': resync\n\n')
  assert.equal(ev.sseComment('heartbeat'), ': heartbeat\n\n')
  assert.equal(ev.sseComment('a\nb\r\nc'), ': a b c\n\n')
})

test('subscribe：返回取消函数；取消后不再收到，重复取消幂等', () => {
  const bus = ev.createEventBus()
  const got = []
  const off = bus.subscribe((e) => got.push(e.id))
  bus.publish(fields())
  assert.deepEqual(got, ['work:1'])
  assert.equal(bus.counts().subscribers, 1)
  off()
  off()
  assert.equal(bus.counts().subscribers, 0)
  bus.publish(fields())
  assert.deepEqual(got, ['work:1'], '取消后不能再收到事件')
})

test('订阅者抛异常：不影响发布者与其他订阅者（SSE 断了不影响对话）', () => {
  const bus = ev.createEventBus()
  const got = []
  bus.subscribe(() => { throw new Error('boom') })
  bus.subscribe((e) => got.push(e.id))
  const e = bus.publish(fields())
  assert.equal(e.id, 'work:1')
  assert.deepEqual(got, ['work:1'])
  assert.equal(bus.counts().published, 1)
})

test('counts：{published, dropped, subscribers} 三段计数', () => {
  const bus = ev.createEventBus()
  const off = bus.subscribe(() => {})
  bus.publish(fields())
  // 只命中正文键 → 清洗成 {} 仍然发布（不是丢弃）：丢键是清洗，丢整条只有「非对象/超 2KB」。
  bus.publish(fields({ payload: { text: '正文不许进来' } }))
  assert.deepEqual(bus.counts(), { published: 2, dropped: 0, subscribers: 1 })
  bus.publish(fields({ payload: [{ content: 'x' }] }))
  assert.deepEqual(bus.counts(), { published: 2, dropped: 1, subscribers: 1 })
  off()
  assert.deepEqual(bus.counts(), { published: 2, dropped: 1, subscribers: 0 })
})
