/** P0-1/P0-4/P0-7 回归：outbox 至少一次 + 幂等、预算/熔断/stale cache、配置 fail-closed、primary 归属。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const SRC = path.join(here, '..', 'src')
const mod = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

test('outbox：成功才推进游标；重复 drain 不重发；4xx 进 dead 并前进', async () => {
  const { createOutbox, turnId, normalizeText } = await mod('outbox.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ob-'))
  const sent = []
  let fail500 = 0
  const ob = createOutbox({
    dir,
    backoffMs: [5, 5],
    send: async (rec) => {
      if (fail500 > 0) { fail500 -= 1; return { status: 500 } }
      sent.push(rec.turn_id)
      return { status: 200 }
    },
  })
  try {
    const rec = { sid: 's1', turn: 1, user: 'u', assistant: 'a\r\nb ' }
    const saved = ob.append(rec)
    assert.equal(saved.turn_id, turnId('s1', 1, rec.assistant))
    assert.equal(saved.turn_id, turnId('s1', 1, 'a\nb'), 'CRLF 必须归一，否则同一轮两个 id')
    assert.equal(normalizeText('  a\r\nb '), 'a\nb')
    fail500 = 1
    await ob.drain()
    assert.equal(sent.length, 0, '5xx 不得推进游标')
    await new Promise((r) => setTimeout(r, 40))
    await ob.drain()
    assert.deepEqual(sent, [saved.turn_id], '成功一次后只投递一次')
    await ob.drain()
    assert.equal(sent.length, 1, '已 acked 的条目不得重发')
    // 400 -> dead，游标前进
    ob.append({ sid: 's1', turn: 2, user: 'u2', assistant: 'a2' })
    const ob2 = createOutbox({ dir, send: async () => ({ status: 400 }) })
    await ob2.drain()
    assert.equal(ob2.scan().pending, 0, '永久 4xx 必须前进，否则队头堵死')
    assert.equal(ob2.scan().poison, 1, 'dead 计数可见')
  } finally { ob.stop(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('outbox：重试窗口过期转 poison（不无限重试）', async () => {
  const { createOutbox } = await mod('outbox.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ob2-'))
  const ob = createOutbox({ dir, windowMs: 1, send: async () => ({ status: 503 }) })
  try {
    const row = ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    // 把 created_at 改成很久以前，模拟窗口过期
    const shard = path.join(dir, 'outbox-0000.jsonl')
    const old = JSON.parse(fs.readFileSync(shard, 'utf8').trim())
    old.created_at = new Date(Date.now() - 7200_000).toISOString()
    fs.writeFileSync(shard, JSON.stringify(old) + '\n')
    await ob.drain()
    assert.equal(ob.scan().pending, 0, '过期条目必须离开 pending')
    assert.equal(ob.scan().poison, 1)
    assert.ok(row.turn_id)
  } finally { ob.stop(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('resilience：预算超时、熔断打开/半开、stale cache 往返', async () => {
  const { withBudget, createBreaker, readStale, writeStale } = await mod('resilience.js')
  const slow = new Promise((r) => setTimeout(() => r('late'), 200))
  const a = await withBudget(slow, 20)
  assert.equal(a.ok, false)
  assert.equal(a.timedOut, true)
  const b = await withBudget(Promise.resolve('ok'), 100)
  assert.deepEqual(b, { ok: true, timedOut: false, value: 'ok' })

  let t = 1000
  const br = createBreaker({ now: () => t, failThreshold: 2, cooldownMs: 100 })
  assert.equal(br.allow('k'), true)
  br.failure('k'); assert.equal(br.state('k'), 'closed', '一次失败不熔断')
  br.failure('k'); assert.equal(br.state('k'), 'open', '连续两次失败必须熔断')
  assert.equal(br.allow('k'), false)
  t += 101
  assert.equal(br.state('k'), 'half-open')
  br.success('k'); assert.equal(br.state('k'), 'closed')

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-stale-'))
  try {
    const f = path.join(dir, 'fragment.json')
    writeStale(f, { mood: 'M' })
    const got = readStale(f, { maxAgeMs: 100000 })
    assert.equal(got.payload.mood, 'M')
    fs.writeFileSync(f, JSON.stringify({ at: Date.now() - 10000, payload: { mood: 'old' } }))
    const expired = readStale(f, { maxAgeMs: 5000 })
    assert.equal(expired, null, '过期缓存不得使用')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('config：坏 JSON 时 load 回落默认，save 必须拒绝且原文件字节不变并留 .bak', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-cfg-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  const cfg = await import('file://' + path.join(SRC, 'config.js').replace(/\\/g, '/') + '?t=' + Date.now())
  const file = path.join(dir, 'config.json')
  try {
    assert.equal(cfg.saveConfig({ model: { topP: 0.5 } }).ok, true)
    const good = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, '{ broken json', 'utf8')
    const bad = fs.readFileSync(file, 'utf8')
    const loaded = cfg.loadConfig()
    assert.equal(loaded.model.topP, cfg.DEFAULTS.model.topP, '运行期仍可用默认值')
    const res = cfg.saveConfig({ model: { topP: 0.7 } })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'config-corrupt')
    assert.equal(fs.readFileSync(file, 'utf8'), bad, '坏文件绝不能被覆盖')
    assert.ok(cfg.configFault() && cfg.configFault().stage === 'parse', '故障态可见')
    fs.writeFileSync(file, good, 'utf8')
    const ok = cfg.saveConfig({ model: { topP: 0.7 } })
    assert.equal(ok.ok, true)
    assert.ok(fs.existsSync(file + '.bak'), '每次成功写前保留 .bak')
    assert.equal(cfg.loadConfig().model.topP, 0.7)
  } finally {
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
