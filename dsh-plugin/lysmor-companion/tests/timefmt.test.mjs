/** 记忆渲染与时间归一回归（设计 §3.2.3/§3.2.4）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const { relTime, stampShort, parseTs } = await load('timefmt.js')
const { renderMemoryContext, MEMORY_RENDER } = await load('memory.js')
const { renderRecall } = await load('section.js')

const NOW = new Date(2026, 11, 17, 3, 0, 0).getTime() // 宿主本地 2026-12-17 03:00

test('timefmt：解析三种存储形态（秒 / 毫秒 / 本地时间串）', () => {
  assert.equal(parseTs(1766000000) * 1, 1766000000000, '秒级时间戳按秒解析')
  assert.equal(parseTs(1766000000123), 1766000000123, '毫秒级原样')
  const local = parseTs('2026-12-16 15:23:00')
  assert.equal(new Date(local).getHours(), 15, '无时区串按宿主本地时区解析，不能当 UTC')
  assert.equal(parseTs('2026-12-16T15:23:00+08:00'), local)
  assert.equal(parseTs(''), null)
  assert.equal(parseTs(null), null)
  assert.equal(parseTs('not-a-date'), null)
})

test('timefmt：相对时间六档 + 未来判异常（不硬编码时区）', () => {
  assert.equal(relTime(new Date(2026, 11, 17, 1, 30).getTime(), NOW), '今天 01:30')
  assert.equal(relTime(new Date(2026, 11, 16, 15, 23).getTime(), NOW), '昨天 15:23')
  assert.equal(relTime(new Date(2026, 11, 14, 10, 0).getTime(), NOW), '3 天前')
  assert.equal(relTime(new Date(2026, 11, 7, 10, 0).getTime(), NOW), '1 周前')
  assert.equal(relTime(new Date(2026, 11, 5, 10, 0).getTime(), NOW), '1 周前', '12 天 = 1 周前')
  assert.equal(relTime(new Date(2026, 9, 20, 10, 0).getTime(), NOW), '2026-10-20', '>=30 天给日期')
  assert.equal(relTime(new Date(2026, 11, 18, 3, 0).getTime(), NOW), '（时间异常）', '未来时间必须显式异常')
  assert.equal(relTime(null, NOW), '')
  assert.equal(stampShort(new Date(2026, 11, 16, 15, 23).getTime()), '12-16 15:23')
  assert.equal(stampShort(undefined), '')
})

test('记忆渲染：条数 ≤5、总字符 ≤600，超限必须显式注明（不静默丢）', () => {
  assert.deepEqual(MEMORY_RENDER, { maxItems: 5, maxChars: 600 })
  const items = Array.from({ length: 9 }, (_, i) => ({
    text: '第' + (i + 1) + '条记忆' + '内容'.repeat(40),
    createdAt: new Date(2026, 11, 16, 15, 23).toISOString(),
  }))
  const text = renderMemoryContext({ ok: true, path: 'X:/db', total: 9, items }, { now: NOW })
  const body = text.split('\n').filter((l) => l.startsWith('- '))
  assert.ok(body.length <= 5, '条数必须 ≤5，实际 ' + body.length)
  const bodyChars = body.join('\n').length
  assert.ok(bodyChars <= 600, '记忆正文必须 ≤600 字符，实际 ' + bodyChars)
  assert.match(body[0], /^- \[昨天 15:23\] 第1条记忆/, '渲染行必须带相对时间')
  assert.match(text, /另有 \d+ 条按 5 条 \/ 600 字符预算未注入/, '被裁掉必须注明')
  assert.match(text, /共 9 条，这里只注入 5 条（按重要度、新近与长期事实综合挑选）/)
})

test('记忆渲染：不可读/空库如实说明；无 createdAt 时不伪造时间', () => {
  assert.match(renderMemoryContext({ ok: false, path: 'X:/nope.db', error: 'ENOENT' }), /记忆库当前不可读（ENOENT）/)
  assert.match(renderMemoryContext({ ok: true, path: 'X:/e.db', total: 0, items: [] }), /记忆库存在但还没有条目/)
  const t2 = renderMemoryContext({ ok: true, path: 'X:/db', total: 1, items: [{ text: '无时间的一条' }] }, { now: NOW })
  assert.match(t2, /^- 无时间的一条$/m, '缺 createdAt 时不能编一个时间戳')
})

test('召回渲染：有 createdAt 时带 MM-DD HH:MM，没有时不编；空召回如实说明', () => {
  const t = renderRecall([
    { text: '她说在翻日记', createdAt: new Date(2026, 11, 16, 15, 23).toISOString() },
    { text: '没有时间的条目' },
  ], { now: NOW })
  assert.match(t, /- \[12-16 15:23\] 她说在翻日记/)
  assert.match(t, /- 没有时间的条目/)
  assert.match(renderRecall([]), /没有召回到相关记忆/)
})
