/** P0-1 打点回归（设计 §0.5 尺子 2 / §5.11）：环形容量、最近秩分位、meta 防文本泄漏、measure 记录失败。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const m = await load('sys/metrics.js')

test('无样本：snapshot 不报错，count=0 且 stages 为空对象', () => {
  const inst = m.createMetrics()
  const snap = inst.snapshot()
  assert.deepEqual(snap, { count: 0, stages: {} })
  assert.deepEqual(Object.keys(snap.stages), [])
  assert.equal(inst.samples().length, 0)
})

test('环形容量 50：写 60 条后只剩 50 条，最老的被淘汰', () => {
  const inst = m.createMetrics()
  for (let i = 1; i <= 60; i++) inst.record('vad_commit_ms', i, { ok: true })
  const snap = inst.snapshot()
  assert.equal(snap.count, 50, 'count 是缓冲里的条数，不是历史总数')
  const st = snap.stages.vad_commit_ms
  assert.equal(st.n, 50)
  assert.equal(st.min, 11, '1..10 这 10 条必须被淘汰')
  assert.equal(st.max, 60)
  assert.equal(st.last, 60, 'last 是最新一条，按写入顺序取')
  assert.equal(inst.samples()[0].ms, 11, '样本窗口起点必须是第 11 条')
  assert.equal(inst.samples().length, 50)
})

test('容量可配置（但不进配置界面）：capacity=3 只留最近 3 条', () => {
  const inst = m.createMetrics({ capacity: 3 })
  for (const ms of [5, 6, 7, 8]) inst.record('decode_ms', ms)
  const st = inst.snapshot().stages.decode_ms
  assert.equal(st.n, 3)
  assert.deepEqual(inst.samples().map((s) => s.ms), [6, 7, 8])
})

test('最近秩分位：1..100 的确定性样本 p50/p95/p99 = 50/95/99', () => {
  const inst = m.createMetrics({ capacity: 200 })
  for (let i = 1; i <= 100; i++) inst.record('decode_ms', i)
  const st = inst.snapshot().stages.decode_ms
  assert.deepEqual(st, { n: 100, p50: 50, p95: 95, p99: 99, min: 1, max: 100, last: 100 })
})

test('最近秩分位：取真实样本，不做线性插值（4 条的 p50 是 2，不是 2.5）', () => {
  const inst = m.createMetrics()
  for (const ms of [1, 2, 3, 4]) inst.record('route_ms', ms)
  const st = inst.snapshot().stages.route_ms
  assert.equal(st.p50, 2, 'ceil(0.5*4)=2 → 升序第 2 个')
  assert.equal(st.p95, 4, 'ceil(0.95*4)=4 → 升序第 4 个')
  assert.equal(st.p99, 4)
})

test('meta：100 字符字符串被丢弃、数值/布尔/短字符串保留、对象数组不存', () => {
  const inst = m.createMetrics()
  inst.record('route_ms', 12, {
    text: '她'.repeat(100),
    len: 3,
    ok: true,
    stage: 'route_ms',
    blob: { a: 1 },
    arr: [1, 2],
    nil: null,
  })
  const meta = inst.samples()[0].meta
  assert.equal(Object.prototype.hasOwnProperty.call(meta, 'text'), false, '超长字符串不得入库（防误存正文）')
  assert.equal(meta.len, 3)
  assert.equal(meta.ok, true)
  assert.equal(meta.stage, 'route_ms', '≤64 字符的枚举字符串保留')
  assert.equal('blob' in meta, false)
  assert.equal('arr' in meta, false)
  assert.equal('nil' in meta, false)
})

test('meta 边界：64 字符保留、65 字符丢弃；__proto__ 输入不污染原型', () => {
  assert.deepEqual(m.sanitizeMeta({ a: 'x'.repeat(m.MAX_META_STRING) }), { a: 'x'.repeat(64) })
  assert.deepEqual(m.sanitizeMeta({ a: 'x'.repeat(m.MAX_META_STRING + 1) }), {})
  const polluted = m.sanitizeMeta(JSON.parse('{"__proto__":{"x":1},"ok":true}'))
  assert.deepEqual(polluted, { ok: true })
  assert.equal({}.x, undefined, '原型不得被改写')
  assert.deepEqual(m.sanitizeMeta(null), {})
  assert.deepEqual(m.sanitizeMeta('纯文本'), {})
})

test('断言：负时长 / 非数字 / 空 stage 当场抛错，不记假数据', () => {
  const inst = m.createMetrics()
  assert.throws(() => inst.record('x_ms', -1), />= 0/)
  assert.throws(() => inst.record('x_ms', Number.NaN), />= 0/)
  assert.throws(() => inst.record('x_ms', Infinity), />= 0/)
  assert.throws(() => inst.record('', 1), /stage/)
  assert.throws(() => inst.record(undefined, 1), /stage/)
  assert.deepEqual(inst.snapshot(), { count: 0, stages: {} }, '失败的写入不得留下样本')
})

test('measure：同步/异步成功记 ok:true；抛错仍记录 ok:false 且原异常可捕获', async () => {
  const inst = m.createMetrics()
  assert.equal(inst.measure('sync_ok', () => 42), 42)
  assert.equal(await inst.measure('async_ok', async () => 'x'), 'x')

  const boom = new Error('上游超时')
  assert.throws(() => inst.measure('sync_fail', () => { throw boom }), (e) => e === boom)
  await assert.rejects(inst.measure('async_fail', async () => { throw boom }), (e) => e === boom)

  const snap = inst.snapshot()
  assert.equal(snap.count, 4, '成功与失败都必须记录，异常不得打断打点')
  for (const stage of ['sync_ok', 'async_ok', 'sync_fail', 'async_fail']) {
    assert.equal(snap.stages[stage].n, 1, stage + ' 必须有一笔')
    assert.ok(snap.stages[stage].last >= 0, stage + ' 时长必须非负')
  }
  const samples = inst.samples()
  assert.deepEqual(samples.map((s) => [s.stage, s.meta.ok]), [
    ['sync_ok', true], ['async_ok', true], ['sync_fail', false], ['async_fail', false],
  ], 'ok 必须如实反映成败')
  for (const s of samples) {
    assert.ok(s.ts > 0 && s.ts <= Date.now(), '每条都要有墙钟 ts（仅用于展示，不参与计时）')
  }
})

test('measure：非函数抛错、同步返回值原样透传（不吞返回）', () => {
  const inst = m.createMetrics()
  assert.throws(() => inst.measure('x', 42), /fn/)
  const obj = { a: 1 }
  assert.equal(inst.measure('pass', () => obj), obj)
})

test('resetMetrics：单例清空（测试之间不串数据）', () => {
  m.resetMetrics()
  m.record('vad_commit_ms', 5)
  assert.equal(m.snapshot().count, 1)
  m.resetMetrics()
  assert.deepEqual(m.snapshot(), { count: 0, stages: {} })
  assert.deepEqual(m.samples(), [])
})

test('measure：打点自身失败不得顶掉原始异常/返回值（M-1 回归）', async () => {
  const inst = m.createMetrics()
  // stage 为空会让 record 抛 TypeError；measure 必须仍然抛原始异常，而不是 metrics 的错误。
  const boom = new Error('ORIGINAL')
  assert.throws(() => inst.measure('', () => { throw boom }), (e) => e === boom, '同步失败必须保留原异常')
  await assert.rejects(inst.measure('', async () => { throw boom }), (e) => e === boom, '异步失败必须保留原异常')
  // 成功路径同理：打点失败不能把成功返回变抛错。
  assert.equal(inst.measure('', () => 42), 42, '同步成功必须原样返回')
  assert.equal(await inst.measure('', async () => 'x'), 'x', '异步成功必须原样返回')
  assert.equal(inst.snapshot().count, 0, '非法 stage 的记录被丢弃，但调用结果不受影响')
})
