/** M4-3 协议握手 protocolVersion/held + outbox 四类错误 + 三处时间表示（设计 §5.8/§3.8/§3.10/S-30/S-31）。
 * 纯函数/状态机/held 队列单测 + 真 apply src/index.js 的握手→held→恢复补投集成回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const load = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)
const protocol = await load('brain/protocol.js')
const outboxMod = await load('outbox.js')
const bridge = await load('bridge.js')

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-proto-config-'))
}
const configMod = await load('config.js')
const TEST_CONFIG_PATH = configMod.CONFIG_PATH

const waitTick = (ms) => new Promise((r) => setTimeout(r, ms))
const tmpDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-' + tag + '-'))
const cleanDir = (dir) => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
const readJsonl = (file) => {
  try { return fs.readFileSync(file, 'utf8').split('\n').map((s) => s.trim()).filter(Boolean).map((s) => JSON.parse(s)) }
  catch { return [] }
}

// ── 1. parseHealth / compatible / protocolState ─────────────────────────────

test('parseHealth：返回 {ok, protocolVersion, schemaVersion}；缺字段/非整数/坏输入视为未知', () => {
  assert.deepEqual(protocol.parseHealth({ ok: true, protocolVersion: 4, schemaVersion: 4 }),
    { ok: true, protocolVersion: 4, schemaVersion: 4 })
  assert.deepEqual(protocol.parseHealth('{"ok":true,"protocolVersion":4,"schemaVersion":4}'),
    { ok: true, protocolVersion: 4, schemaVersion: 4 })
  assert.deepEqual(protocol.parseHealth({ ok: true }), { ok: true, protocolVersion: null, schemaVersion: null })
  assert.deepEqual(protocol.parseHealth({ ok: true, protocolVersion: '4', schemaVersion: 4 }),
    { ok: true, protocolVersion: null, schemaVersion: 4 })
  assert.deepEqual(protocol.parseHealth(null), { ok: false, protocolVersion: null, schemaVersion: null })
  assert.deepEqual(protocol.parseHealth('not-json'), { ok: false, protocolVersion: null, schemaVersion: null })
})

test('compatible：本地/远端双版本都相等才兼容；protocol 或 schema 任一不匹配/缺失都 false', () => {
  assert.equal(protocol.LOCAL_PROTOCOL_VERSION, 4)
  assert.equal(protocol.LOCAL_SCHEMA_VERSION, 4)
  const local = { protocolVersion: 4, schemaVersion: 4 }
  assert.equal(protocol.compatible(local, { protocolVersion: 4, schemaVersion: 4 }), true)
  assert.equal(protocol.compatible(local, { protocolVersion: 999, schemaVersion: 4 }), false)
  assert.equal(protocol.compatible(local, { protocolVersion: 4, schemaVersion: 3 }), false)
  assert.equal(protocol.compatible(local, { protocolVersion: null, schemaVersion: 4 }), false)
  assert.equal(protocol.compatible(local, null), false)
  assert.equal(protocol.compatible(undefined, { protocolVersion: 4, schemaVersion: 4 }), true, '缺省 local 用本地常量')
})

test('createProtocolState：可注入 now；version 不匹配 shouldHold=true，unreachable 不占用 held 判定', () => {
  const fixed = Date.parse('2026-12-17T00:00:00.000Z')
  const st = protocol.createProtocolState(undefined, { now: () => fixed })
  assert.equal(st.get().compatible, null)
  assert.equal(st.shouldHold(), false)
  st.update({ compatible: false, reason: 'version', remote: { ok: true, protocolVersion: 999, schemaVersion: 4 } })
  assert.equal(st.get().compatible, false)
  assert.equal(st.get().reason, 'version')
  assert.equal(st.get().checkedAt, '2026-12-17T00:00:00.000Z')
  assert.equal(st.shouldHold(), true, 'version 不匹配必须进 held')
  assert.equal(st.get().remote.protocolVersion, 999)
  st.update({ compatible: false, reason: 'unreachable', remote: null })
  assert.equal(st.shouldHold(), false, '离线/不可达走 outbox 四类错误重试，不是版本 held')
  st.update({ compatible: true, reason: null, remote: { ok: true, protocolVersion: 4, schemaVersion: 4 } })
  assert.equal(st.isCompatible(), true)
  assert.equal(st.shouldHold(), false)
})

// ── 2. held store ───────────────────────────────────────────────────────────

test('held store append/scan：写 <dir>/turns.jsonl、保留 ISO created_at、阈值内 warn=false', () => {
  const dir = tmpDir('held-scan')
  try {
    const t = Date.parse('2026-12-16T02:00:00.000Z')
    const held = protocol.createHeldStore({ dir, now: () => t })
    const a = held.append({ sid: 's1', turn: 1, turn_id: 'trn_a', created_at: '2026-12-16T02:00:00.000Z' })
    const b = held.append({ sid: 's1', turn: 2, turn_id: 'trn_b' })
    assert.equal(a.created_at, '2026-12-16T02:00:00.000Z', '保留 outbox 的 ISO UTC 时间')
    assert.equal(b.created_at, '2026-12-16T02:00:00.000Z', '缺省用注入 now 的 ISO UTC')
    assert.ok(fs.existsSync(path.join(dir, 'turns.jsonl')), '独立 held/turns.jsonl')
    const rows = readJsonl(path.join(dir, 'turns.jsonl'))
    assert.equal(rows.length, 2)
    assert.deepEqual(rows.map((r) => r.turn_id), ['trn_a', 'trn_b'])
    const sc = held.scan()
    assert.equal(sc.count, 2)
    assert.ok(sc.bytes > 0)
    assert.equal(sc.oldestAt, '2026-12-16T02:00:00.000Z')
    assert.equal(sc.newestAt, '2026-12-16T02:00:00.000Z')
    assert.equal(sc.warn, false)
  } finally { cleanDir(dir) }
})

test('held scan 告警：>100 条 warn、最旧 >7 天 warn、bytes>maxBytes warn', () => {
  const dir1 = tmpDir('held-warn-count')
  const dir2 = tmpDir('held-warn-age')
  const dir3 = tmpDir('held-warn-bytes')
  const now = Date.parse('2026-12-17T00:00:00.000Z')
  try {
    const h1 = protocol.createHeldStore({ dir: dir1, now: () => now })
    for (let i = 0; i < 101; i++) h1.append({ sid: 's', turn: i, created_at: '2026-12-17T00:00:00.000Z' })
    const s1 = h1.scan()
    assert.equal(s1.count, 101)
    assert.equal(s1.warn, true, '>100 条必须告警')
    assert.ok(s1.reasons.includes('count'))
    const h2 = protocol.createHeldStore({ dir: dir2, now: () => now })
    h2.append({ sid: 's', turn: 1, created_at: new Date(now - 8 * 24 * 3600 * 1000).toISOString() })
    const s2 = h2.scan()
    assert.equal(s2.warn, true, '>7 天必须告警')
    assert.ok(s2.reasons.includes('age'))
    const h3 = protocol.createHeldStore({ dir: dir3, now: () => now, maxBytes: 10 })
    h3.append({ sid: 's', turn: 1, created_at: '2026-12-17T00:00:00.000Z' })
    const s3 = h3.scan()
    assert.equal(s3.warn, true, '超过 maxBytes 必须告警')
    assert.ok(s3.reasons.includes('bytes'))
  } finally { cleanDir(dir1); cleanDir(dir2); cleanDir(dir3) }
})

test('held drain：按序补投，成功一条才移除一条；失败保留失败条目及后续', async () => {
  const dir = tmpDir('held-drain')
  try {
    const held = protocol.createHeldStore({ dir })
    for (const id of ['a', 'b', 'c']) held.append({ turn_id: 'trn_' + id, sid: 's', turn: id })
    const calls = []
    const r1 = await held.drain(async (rec) => {
      calls.push(rec.turn_id)
      if (rec.turn_id === 'trn_b') return { ok: false, status: 500 }
      return { ok: true, status: 200 }
    })
    assert.deepEqual(calls, ['trn_a', 'trn_b'], '按序发送并在失败处停止')
    assert.equal(r1.sent, 1)
    assert.equal(r1.failed, true)
    assert.equal(r1.remaining, 2)
    assert.deepEqual(readJsonl(path.join(dir, 'turns.jsonl')).map((r) => r.turn_id), ['trn_b', 'trn_c'], '成功的 a 已移除，b/c 保留')
    const calls2 = []
    const r2 = await held.replay({ send: async (rec) => { calls2.push(rec.turn_id); return { status: 200 } } })
    assert.deepEqual(calls2, ['trn_b', 'trn_c'])
    assert.equal(r2.sent, 2)
    assert.equal(r2.failed, false)
    assert.equal(held.scan().count, 0)
  } finally { cleanDir(dir) }
})

test('held drain 异常：抛错不吞且条目保留；clear 清空', async () => {
  const dir = tmpDir('held-throw')
  try {
    const held = protocol.createHeldStore({ dir })
    held.append({ turn_id: 'trn_x', sid: 's', turn: 1 })
    held.append({ turn_id: 'trn_y', sid: 's', turn: 2 })
    const r = await held.drain(async () => { throw new Error('ECONNREFUSED') })
    assert.equal(r.sent, 0)
    assert.equal(r.failed, true)
    assert.match(String(r.error), /ECONNREFUSED/)
    assert.equal(held.scan().count, 2, '失败必须保留全部条目')
    held.clear()
    const sc = held.scan()
    assert.equal(sc.count, 0)
    assert.equal(sc.bytes, 0)
  } finally { cleanDir(dir) }
})

// ── 3. outbox 四类错误 / 退避 / held 路由 ──────────────────────────────────

test('outbox classifyError：timeout/refused/http-4xx/http-5xx/version 五类归一', () => {
  assert.equal(outboxMod.classifyError(null, 400), 'http-4xx')
  assert.equal(outboxMod.classifyError(null, 404), 'http-4xx')
  assert.equal(outboxMod.classifyError(null, 503), 'http-5xx')
  assert.equal(outboxMod.classifyError({ name: 'TimeoutError' }), 'timeout')
  assert.equal(outboxMod.classifyError({ code: 'ETIMEDOUT' }), 'timeout')
  assert.equal(outboxMod.classifyError({ code: 'E_TIMEOUT_UPSTREAM' }), 'timeout')
  assert.equal(outboxMod.classifyError({ code: 'ECONNREFUSED' }), 'refused')
  assert.equal(outboxMod.classifyError({ name: 'TypeError', message: 'fetch failed', cause: { code: 'ECONNREFUSED' } }), 'refused')
  assert.equal(outboxMod.classifyError({ code: 'E_HTTP_4XX' }), 'http-4xx')
  assert.equal(outboxMod.classifyError({ code: 'E_HTTP_5XX' }), 'http-5xx')
  assert.equal(outboxMod.classifyError({ class: 'version' }), 'version')
  assert.equal(outboxMod.classifyError({ code: 'E_VERSION_MISMATCH' }), 'version')
  assert.equal(outboxMod.classifyError('turn http 400'), 'http-4xx')
})

test('outbox backoffDelay：refused 0.5/1/2/4…s 上限 30s；timeout/5xx 用退避表；4xx/version 不重试', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 12].map((n) => outboxMod.backoffDelay('refused', n)),
    [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000])
  assert.equal(outboxMod.backoffDelay('timeout', 0), 1000)
  assert.equal(outboxMod.backoffDelay('timeout', 2), 15000)
  assert.equal(outboxMod.backoffDelay('http-5xx', 1), 4000)
  assert.equal(outboxMod.backoffDelay('http-4xx', 0), 0)
  assert.equal(outboxMod.backoffDelay('version', 0), 0)
  assert.equal(outboxMod.backoffDelay('refused', 1, { refusedBackoffMs: [7, 9] }), 9)
})

test('outbox 4xx：直接 dead（errorClass=http-4xx，byClass 计数，游标前进不堵队头）', async () => {
  const dir = tmpDir('ob-4xx')
  const ob = outboxMod.createOutbox({ dir, send: async () => ({ status: 400 }) })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u1', assistant: 'a1' })
    ob.append({ sid: 's', turn: 2, user: 'u2', assistant: 'a2' })
    await ob.drain()
    const sc = ob.scan()
    assert.equal(sc.pending, 0)
    assert.equal(sc.poison, 2)
    assert.equal(sc.byClass['http-4xx'], 2)
    const dead = readJsonl(path.join(dir, 'dead.jsonl'))
    assert.equal(dead.length, 2)
    assert.equal(dead[0].errorClass, 'http-4xx')
    assert.equal(dead[0].status, 400)
    assert.match(dead[0].reason, /http 400/)
  } finally { ob.stop(); cleanDir(dir) }
})

test('outbox 5xx/timeout：不推进游标、退避重试，恢复后成功且不产生死信', async () => {
  const dir = tmpDir('ob-5xx')
  let n = 0
  const ob = outboxMod.createOutbox({
    dir, backoffMs: [5, 5],
    send: async () => {
      n += 1
      if (n === 1) return { status: 503 }
      if (n === 2) throw Object.assign(new Error('upstream timeout'), { name: 'TimeoutError' })
      return { status: 200 }
    },
  })
  try {
    const row = ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    await ob.drain()
    assert.equal(ob.scan().pending, 1, '5xx 不得推进游标')
    assert.equal(ob.readCursor().offset, 0)
    for (let i = 0; i < 40 && ob.scan().pending > 0; i++) await waitTick(10)
    assert.equal(n, 3, '5xx→timeout→成功 共尝试 3 次')
    const sc = ob.scan()
    assert.equal(sc.pending, 0)
    assert.equal(sc.poison, 0, '重试成功不应产生死信')
    assert.ok(row.turn_id.startsWith('trn_'))
  } finally { ob.stop(); cleanDir(dir) }
})

test('outbox refused：连接被拒按退避重试不推进游标；窗口过期进 dead 且带 errorClass', async () => {
  const dir = tmpDir('ob-refused')
  let attempts = 0
  const ob = outboxMod.createOutbox({
    dir, refusedBackoffMs: [5, 5], windowMs: 60 * 60 * 1000,
    send: async () => { attempts += 1; throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) },
  })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    await ob.drain()
    assert.equal(ob.scan().pending, 1)
    assert.equal(ob.readCursor().offset, 0)
    await waitTick(15)
    assert.ok(attempts >= 2, 'refused 应按退避自动重试：attempts=' + attempts)
    // 模拟窗口过期（创建时间改为 2 小时前）→ 下一次失败转 dead，带 refused 分类
    ob.stop()
    const shard = path.join(dir, 'outbox-0000.jsonl')
    const row = JSON.parse(fs.readFileSync(shard, 'utf8').trim())
    row.created_at = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
    fs.writeFileSync(shard, JSON.stringify(row) + '\n')
    const ob2 = outboxMod.createOutbox({
      dir, windowMs: 1,
      send: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) },
    })
    try {
      await ob2.drain()
      const sc = ob2.scan()
      assert.equal(sc.pending, 0)
      assert.equal(sc.poison, 1)
      assert.equal(sc.byClass.refused, 1)
      const dead = readJsonl(path.join(dir, 'dead.jsonl'))
      assert.equal(dead[0].errorClass, 'refused')
    } finally { ob2.stop() }
  } finally { ob.stop(); cleanDir(dir) }
})

test('outbox version → held（不占队头）：首条 version 进 held、第二条继续发送，dead 为空', async () => {
  const dir = tmpDir('ob-version')
  const heldDir = tmpDir('ob-version-held')
  const held = protocol.createHeldStore({ dir: heldDir })
  const sent = []
  const ob = outboxMod.createOutbox({
    dir, held,
    send: async (rec) => {
      sent.push(rec.turn_id)
      if (rec.turn === 1) { const e = new Error('E_VERSION_MISMATCH'); e.class = 'version'; e.code = 'E_VERSION_MISMATCH'; throw e }
      return { status: 200 }
    },
  })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u1', assistant: 'a1' })
    ob.append({ sid: 's', turn: 2, user: 'u2', assistant: 'a2' })
    await ob.drain()
    const sc = ob.scan()
    assert.equal(sc.pending, 0, 'version 条目不得堵住队头')
    assert.equal(sc.poison, 0)
    assert.equal(sc.held, 1, 'scan().held 暴露 held 计数')
    assert.equal(sent.length, 2, '两条都被处理：version 进 held，后一条正常发送')
    const heldRows = readJsonl(path.join(heldDir, 'turns.jsonl'))
    assert.equal(heldRows.length, 1)
    assert.equal(heldRows[0].turn, 1)
    assert.match(heldRows[0].created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'held 保留 ISO UTC')
    assert.equal(held.scan().count, 1)
  } finally { ob.stop(); cleanDir(dir); cleanDir(heldDir) }
})

test('outbox onBeforeSend 钩子：返回 {held:true} 时不调用 send、记录进 held、释放游标', async () => {
  const dir = tmpDir('ob-hook')
  const heldDir = tmpDir('ob-hook-held')
  const held = protocol.createHeldStore({ dir: heldDir })
  let called = 0
  const ob = outboxMod.createOutbox({
    dir, held,
    onBeforeSend: async () => ({ held: true, reason: 'E_VERSION_MISMATCH' }),
    send: async () => { called += 1; return { status: 200 } },
  })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    await ob.drain()
    assert.equal(called, 0, 'onBeforeSend 判 held 后不得实际发送')
    assert.equal(ob.scan().pending, 0)
    assert.equal(held.scan().count, 1)
    assert.equal(ob.scan().held, 1)
  } finally { ob.stop(); cleanDir(dir); cleanDir(heldDir) }
})

// ── 3b. 审查 M-1/M-2/M-3 回归 ───────────────────────────────────────────────

test('M-1 冷启动发现失败归 refused：0.5/1/2/4s 退避（不再回落 timeout）', async () => {
  const discoveryErr = new Error('endpoint discovery failed: no candidate responded with mode=standalone')
  assert.equal(outboxMod.classifyError(discoveryErr), 'refused', '发现失败消息必须归 refused')
  assert.equal(outboxMod.classifyError({ code: 'EHOSTUNREACH' }), 'refused')
  assert.equal(outboxMod.classifyError({ code: 'ENOTFOUND' }), 'refused')
  assert.equal(outboxMod.classifyError({ cause: { code: 'ENETUNREACH' } }), 'refused')
  assert.deepEqual([0, 1, 2, 3].map((n) => outboxMod.backoffDelay('refused', n)), [500, 1000, 2000, 4000])
  // 真 discoverEndpoint 失败抛出的错误必须自带 refused 分类
  const oldFetch = globalThis.fetch
  const prevPort = process.env.LYSMOR_FISH_PORT
  const prevNo = process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES
  process.env.LYSMOR_FISH_PORT = '1'
  process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = '1'
  globalThis.fetch = async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }
  try {
    let thrown = null
    try { await bridge.discoverEndpoint(() => {}, {}) } catch (e) { thrown = e }
    assert.ok(thrown, '无候选时必须抛错')
    assert.equal(outboxMod.classifyError(thrown), 'refused')
    assert.equal(thrown.errorClass, 'refused')
  } finally {
    globalThis.fetch = oldFetch
    if (prevPort === undefined) delete process.env.LYSMOR_FISH_PORT; else process.env.LYSMOR_FISH_PORT = prevPort
    if (prevNo === undefined) delete process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES; else process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = prevNo
  }
  // outbox 走 refused 退避并最终成功，不产生死信
  const dir = tmpDir('ob-discovery-refused')
  const logs = []
  let n = 0
  const ob = outboxMod.createOutbox({
    dir, refusedBackoffMs: [5, 10, 20, 40], log: (lvl, msg) => logs.push(msg),
    send: async () => {
      n += 1
      if (n <= 4) throw new Error('endpoint discovery failed: no candidate responded with mode=standalone')
      return { status: 200 }
    },
  })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    await ob.drain()
    assert.equal(ob.scan().pending, 1)
    assert.equal(ob.readCursor().offset, 0)
    for (let i = 0; i < 80 && ob.scan().pending > 0; i++) await waitTick(10)
    assert.equal(n, 5, '发现失败 4 次后退避重试成功')
    const retryLogs = logs.filter((m) => /outbox retry in/.test(m))
    assert.deepEqual(retryLogs.map((m) => Number(/retry in (\d+)ms/.exec(m)[1])), [5, 10, 20, 40])
    assert.ok(retryLogs.every((m) => /\[refused\]/.test(m)), '全部按 refused 分类重试：' + retryLogs.join(' | '))
    const sc = ob.scan()
    assert.equal(sc.pending, 0)
    assert.equal(sc.poison, 0)
  } finally { ob.stop(); cleanDir(dir) }
})

test('M-2 408/429 归可重试 timeout（不 dead）；其它 4xx 仍直接 dead', async () => {
  assert.equal(outboxMod.classifyError(null, 408), 'timeout')
  assert.equal(outboxMod.classifyError(null, 429), 'timeout')
  assert.equal(outboxMod.classifyError({ status: 429, errorClass: 'http-4xx' }), 'timeout', '显式 http-4xx 但 status=429 仍可重试')
  assert.equal(outboxMod.classifyError('turn http 408'), 'timeout')
  for (const s of [400, 401, 403, 404, 422]) assert.equal(outboxMod.classifyError(null, s), 'http-4xx', 'status ' + s)
  assert.equal(outboxMod.classifyError(null, 503), 'http-5xx')
  const dir = tmpDir('ob-408-429')
  const logs = []
  let n = 0
  const ob = outboxMod.createOutbox({
    dir, backoffMs: [5, 5], log: (lvl, msg) => logs.push(msg),
    send: async () => {
      n += 1
      if (n === 1) return { status: 429 }
      if (n === 2) return { status: 408 }
      return { status: 200 }
    },
  })
  try {
    ob.append({ sid: 's', turn: 1, user: 'u', assistant: 'a' })
    await ob.drain()
    assert.equal(ob.scan().pending, 1)
    for (let i = 0; i < 80 && ob.scan().pending > 0; i++) await waitTick(10)
    assert.equal(n, 3, '429→408→200 共尝试 3 次')
    const sc = ob.scan()
    assert.equal(sc.pending, 0)
    assert.equal(sc.poison, 0, '408/429 不得进死信')
    assert.equal(sc.byClass['http-4xx'], 0)
    assert.ok(logs.some((m) => /\[timeout\]/.test(m)), '408/429 应按 timeout 退避重试')
  } finally { ob.stop(); cleanDir(dir) }
})

test('M-3 held 补投持续 4xx：持久计数满 3 次移入 held/dead.jsonl 并继续后续；scan 暴露 dead/lastError', async () => {
  const dir = tmpDir('held-4xx-dead')
  const fixed = Date.parse('2026-12-17T00:00:00.000Z')
  try {
    const h1 = protocol.createHeldStore({ dir, now: () => fixed })
    for (const id of ['a', 'b', 'c']) h1.append({ turn_id: 'trn_' + id, sid: 's', turn: id })
    const calls = []
    const send = async (rec) => {
      calls.push(rec.turn_id)
      if (rec.turn_id === 'trn_a') return { ok: false, status: 422 }
      return { ok: true, status: 200 }
    }
    const r1 = await h1.drain(send)
    assert.equal(r1.failed, true)
    assert.equal(r1.sent, 0)
    assert.equal(r1.remaining, 3)
    assert.deepEqual(calls, ['trn_a'], '首次 4xx 保留当前及后续')
    let sc = h1.scan()
    assert.equal(sc.dead, 0)
    assert.match(String(sc.lastError), /http 422/)
    assert.equal(sc.lastErrorClass, 'http-4xx')
    assert.equal(sc.lastErrorStatus, 422)
    assert.ok(fs.existsSync(h1.stateFile), '失败计数持久化到 held 旁 state.json')
    // 新实例重启后仍记得此前失败次数
    const h2 = protocol.createHeldStore({ dir, now: () => fixed })
    const r2 = await h2.drain(send)
    assert.equal(r2.failed, true)
    assert.equal(r2.sent, 0)
    assert.equal(r2.remaining, 3)
    assert.deepEqual(calls, ['trn_a', 'trn_a'])
    sc = h2.scan()
    assert.equal(sc.dead, 0, '两次 4xx 尚未进死信')
    const r3 = await h2.drain(send)
    assert.equal(r3.failed, false)
    assert.equal(r3.sent, 2, '第 3 次 4xx 移入死信后继续补投 b/c')
    assert.equal(r3.dead, 1)
    assert.equal(r3.remaining, 0)
    assert.deepEqual(calls, ['trn_a', 'trn_a', 'trn_a', 'trn_b', 'trn_c'])
    sc = h2.scan()
    assert.equal(sc.count, 0)
    assert.equal(sc.dead, 1, 'scan().dead 暴露死信计数')
    assert.match(String(sc.lastError), /http 422/)
    const dead = readJsonl(path.join(dir, 'dead.jsonl'))
    assert.equal(dead.length, 1)
    assert.equal(dead[0].errorClass, 'http-4xx')
    assert.equal(dead[0].status, 422)
    assert.equal(dead[0].attempts, 3)
    assert.equal(dead[0].record.turn_id, 'trn_a')
  } finally { cleanDir(dir) }
})

test('M-3 held 补投 5xx/timeout/refused/408/429 保留当前及后续，不自动 dead', async () => {
  const dir = tmpDir('held-transient')
  try {
    const held = protocol.createHeldStore({ dir })
    held.append({ turn_id: 'trn_a', sid: 's', turn: 1 })
    held.append({ turn_id: 'trn_b', sid: 's', turn: 2 })
    const calls = []
    for (let i = 0; i < 5; i++) {
      const r = await held.drain(async (rec) => { calls.push(rec.turn_id); return { ok: false, status: 503 } })
      assert.equal(r.failed, true)
      assert.equal(r.remaining, 2)
    }
    assert.ok(calls.every((id) => id === 'trn_a'), '5xx 不得跳过当前条目')
    let sc = held.scan()
    assert.equal(sc.count, 2)
    assert.equal(sc.dead, 0)
    assert.equal(sc.lastErrorStatus, 503)
    // 429/408 连续多次仍可重试、不累计为永久 4xx
    for (const status of [429, 408, 429, 408]) {
      const r = await held.drain(async () => ({ ok: false, status }))
      assert.equal(r.failed, true)
      assert.equal(r.remaining, 2)
    }
    sc = held.scan()
    assert.equal(sc.count, 2)
    assert.equal(sc.dead, 0)
    assert.equal(sc.lastErrorClass, 'timeout')
    const rThrow = await held.drain(async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) })
    assert.equal(rThrow.failed, true)
    assert.equal(rThrow.errorClass, 'refused')
    sc = held.scan()
    assert.equal(sc.count, 2)
    assert.equal(sc.dead, 0)
    const rOk = await held.drain(async (rec) => { calls.push(rec.turn_id); return { ok: true, status: 200 } })
    assert.equal(rOk.failed, false)
    assert.equal(rOk.sent, 2)
    assert.equal(held.scan().count, 0)
    assert.equal(held.scan().dead, 0)
  } finally { cleanDir(dir) }
})

// ── 4. 三处时间表示 + 幂等键透传 + 负控 S-31 ───────────────────────────────

test('postTurn 三处时间表示同一时刻（<1s）且 idempotencyKey 透传（Header + body）', async () => {
  const iso = '2026-12-16T02:00:00.000Z'
  const oldFetch = globalThis.fetch
  const captured = []
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), init, body: JSON.parse(init.body) })
    return { ok: true, status: 200 }
  }
  try {
    const row = { sid: 's1', turn: 7, user: '你好', assistant: '在呢', turn_id: 'trn_abc123', created_at: iso }
    await bridge.postTurn('http://127.0.0.1:9', 'tok', row)
    const req = captured[0]
    assert.equal(req.url, 'http://127.0.0.1:9/api/turn')
    assert.equal(req.body.created_at, outboxMod.toLocalSql(iso), 'POST /api/turn 的 created_at 必须是本地 SQL 时间')
    assert.match(req.body.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    assert.notEqual(req.body.created_at, iso, '禁止把 ISO 原样发给鱼脑')
    assert.equal(req.init.headers['idempotency-key'], 'trn_abc123', 'Header Idempotency-Key 透传')
    assert.equal(req.body.idempotencyKey, 'trn_abc123', 'body idempotencyKey 透传')
    assert.equal(req.body.turn_id, 'trn_abc123')
    // 三处表示：outbox ISO UTC / documents.created_at 本地 SQL / metadata.create_time epoch 秒
    const outboxIso = row.created_at
    const docLocal = req.body.created_at
    const createTime = outboxMod.epochSecondsOf(outboxIso)
    const tOut = Date.parse(outboxIso)
    const tDoc = outboxMod.parseLocalSql(docLocal)
    const tMeta = createTime * 1000
    assert.ok(Number.isFinite(tOut) && Number.isFinite(tDoc) && Number.isFinite(tMeta))
    const spread = Math.max(tOut, tDoc, tMeta) - Math.min(tOut, tDoc, tMeta)
    assert.ok(spread < 1000, '三处时间必须表示同一时刻（<1s），实际 spread=' + spread + 'ms')
    // 只有 idempotencyKey 没有 turn_id 时也透传
    await bridge.postTurn('http://127.0.0.1:9', 'tok', { user: 'u', assistant: 'a', idempotencyKey: 'idem-only', created_at: iso })
    assert.equal(captured[1].body.idempotencyKey, 'idem-only')
    assert.equal(captured[1].init.headers['idempotency-key'], 'idem-only')
  } finally { globalThis.fetch = oldFetch }
})

test('负控 S-31：ISO 原样写 documents.created_at → 严格本地解析/age 计算变红（返回 null，不静默 age=0）', () => {
  const iso = '2026-12-16T02:00:00.000Z'
  const now = Date.parse('2026-12-16T03:00:00.000Z')
  assert.equal(outboxMod.parseLocalSql(iso), null, '严格本地解析必须拒绝 ISO')
  const badAge = outboxMod.ageHoursFromCreatedAt(iso, now)
  assert.equal(badAge, null, 'ISO 直写时 age 不得算出 0/有限值（负控必须抓到）')
  assert.equal(Number.isFinite(badAge), false)
  const local = outboxMod.toLocalSql(iso)
  assert.match(local, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  const goodAge = outboxMod.ageHoursFromCreatedAt(local, now)
  assert.ok(Number.isFinite(goodAge) && Math.abs(goodAge - 1) < 0.01, '合法本地时间 age≈1h，实际 ' + goodAge)
})

// ── 5. bridge.handshake ────────────────────────────────────────────────────

test('handshake：版本一致 true；伪造 protocolVersion=999 / schema 不匹配 / 缺字段 → reason=version', async () => {
  const makeFetch = (body) => async () => ({ ok: true, status: 200, json: async () => body })
  const good = await bridge.handshake('http://x', 't', { fetch: makeFetch({ ok: true, mode: 'standalone', protocolVersion: 4, schemaVersion: 4 }) })
  assert.equal(good.compatible, true)
  assert.equal(good.reason, null)
  assert.equal(good.remote.protocolVersion, 4)
  const badP = await bridge.handshake('http://x', 't', { fetch: makeFetch({ ok: true, mode: 'standalone', protocolVersion: 999, schemaVersion: 4 }) })
  assert.equal(badP.compatible, false)
  assert.equal(badP.reason, 'version')
  assert.equal(badP.remote.protocolVersion, 999)
  const badS = await bridge.handshake('http://x', 't', { fetch: makeFetch({ ok: true, mode: 'standalone', protocolVersion: 4, schemaVersion: 3 }) })
  assert.equal(badS.compatible, false)
  assert.equal(badS.reason, 'version')
  const legacy = await bridge.handshake('http://x', 't', { fetch: makeFetch({ ok: true, mode: 'standalone' }) })
  assert.equal(legacy.compatible, false)
  assert.equal(legacy.reason, 'version', '缺字段视为未知/不匹配')
  assert.equal(legacy.remote.protocolVersion, null)
  const down = await bridge.handshake('http://x', 't', { fetch: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) } })
  assert.equal(down.compatible, false)
  assert.equal(down.reason, 'unreachable')
})

// ── 6. 真 apply src/index.js：version 不匹配 → writeback 进 held；恢复后补投 ──

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => {
    for (const fn of listeners.get(name) || []) {
      if (name === 'session/event') await fn(a, b)
      else await fn(a, async () => b || { kind: 'enter', messages: [] })
    }
  }
  return listeners
}

let loadSeq = 0
async function withPlugin(fn, opts = {}) {
  const dir = tmpDir('proto-rt')
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const state = { version: 999, turns: [] }
  const server = http.createServer((req, res) => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }
    if (req.method === 'GET' && req.url === '/api/health') {
      return send(200, { ok: true, mode: 'standalone', port: server.address().port, protocolVersion: state.version, schemaVersion: 4, ts: Math.floor(Date.now() / 1000) })
    }
    if (req.method === 'POST' && req.url === '/api/turn') {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        let body = null
        try { body = JSON.parse(raw) } catch { body = null }
        state.turns.push({ headers: req.headers, body })
        send(200, { ok: true, saved: true, accepted: true })
      })
      return
    }
    if (req.url === '/api/proactive-status') return send(200, { live: false, proactive_disabled: false })
    if (req.url === '/api/today-summary') return send(200, { ok: true })
    send(404, { ok: false })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const fishPort = server.address().port
  const sid = 'proto-rt-sid'
  const cfgText = JSON.stringify(Object.assign({ bridge: { port: fishPort, fishRuntimeDir: fishRuntime } }, opts.config || {}))
  fs.writeFileSync(path.join(dir, 'config.json'), cfgText, 'utf8')
  // config.js 的 CONFIG_PATH 在模块首次 import 时固化（模块缓存跨 withPlugin 共享），同步写到实际读取路径。
  if (TEST_CONFIG_PATH !== path.join(dir, 'config.json')) {
    fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true })
    fs.writeFileSync(TEST_CONFIG_PATH, cfgText, 'utf8')
  }
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: sid, [sid]: { bound: true, rational: false } }), 'utf8')
  const prev = {
    dir: process.env.LYSMOR_COMPANION_DIR,
    hooks: process.env.LYSMOR_TEST_HOOKS,
    port: process.env.LYSMOR_FISH_PORT,
    noDefault: process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES,
    fetch: globalThis.fetch,
  }
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  process.env.LYSMOR_FISH_PORT = String(fishPort)
  process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = '1'
  const h = makeFakeCtx({})
  if (opts.allowAuto) h.ctx.__lysmorTestHooks = false
  installOn(h.ctx)
  let mod = null
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?proto=' + (++loadSeq) + '-' + encodeURIComponent(dir))
    await mod.apply(h.ctx)
    await fn({ h, dir, sid, state, seam: h.ctx.__lysmorTest, server, fishPort })
  } finally {
    try { h.dispose() } catch { /* ignore */ }
    await new Promise((r) => server.close(r))
    globalThis.fetch = prev.fetch
    if (prev.dir === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prev.dir
    if (prev.hooks === undefined) delete process.env.LYSMOR_TEST_HOOKS; else process.env.LYSMOR_TEST_HOOKS = prev.hooks
    if (prev.port === undefined) delete process.env.LYSMOR_FISH_PORT; else process.env.LYSMOR_FISH_PORT = prev.port
    if (prev.noDefault === undefined) delete process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES; else process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = prev.noDefault
    cleanDir(dir)
  }
}

test('真 apply：伪造 protocolVersion=999 → 对话/工具仍可用、writeback 进 held 不写 outbox；恢复 4 后按序补投且时间一致', async () => {
  await withPlugin(async ({ h, dir, sid, state, seam }) => {
    assert.ok(seam, '测试缝应存在')
    await seam.runHandshake()
    assert.equal(seam.protoState.compatible, false)
    assert.equal(seam.protoState.reason, 'version')
    assert.equal(seam.protoState.remote.protocolVersion, 999)
    // 对话/工具面仍可用：工具数保持 16，outbox 路由可读协议快照
  assert.equal(h.rec.tools.length, 26)
    const rOutbox = await h.call('/__lysmor-companion/outbox')
    assert.equal(rOutbox.status, 200)
    assert.equal(rOutbox.json.protocol.compatible, false)
    assert.equal(rOutbox.json.protocol.reason, 'version')
    assert.equal(rOutbox.json.protocol.local.protocolVersion, 4)
    assert.equal(rOutbox.json.protocol.remote.protocolVersion, 999)
    const rPanel = await h.call('/__lysmor-companion/panel')
    assert.equal(rPanel.status, 200)
    assert.equal(rPanel.json.protocol.compatible, false, '面板可读 protocol 快照')
    assert.equal(rPanel.json.protocol.held.warn, false)
    const capTool = h.rec.tools.find((t) => t.name === 'lysmor_capabilities')
    const caps = JSON.parse(await capTool.execute({}))
    assert.equal(caps.protocol.compatible, false)
    assert.equal(caps.protocol.held.count, 0)
    // version 不匹配下写回一轮：必须进 held，不进 outbox，也不 POST /api/turn
    const events = [
      { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '协议不匹配的用户' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '协议不匹配的助手' }] } } },
    ]
    const agent = { session: { id: sid, ownEvents: () => events } }
    await h.ctx.emit('agent/turn-stopping', { agent, turn: 1 })
    await waitTick(40)
    const outboxShard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
    const outboxRows = readJsonl(outboxShard)
    assert.equal(outboxRows.length, 0, 'version 不匹配不得 append 到 outbox（不占队头/不动游标）')
    const heldFile = path.join(dir, 'held', 'turns.jsonl')
    const heldRows = readJsonl(heldFile)
    assert.equal(heldRows.length, 1, '写回必须进独立 held/turns.jsonl')
    assert.equal(heldRows[0].user, '协议不匹配的用户')
    assert.equal(heldRows[0].assistant, '协议不匹配的助手')
    assert.match(heldRows[0].created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'held 保留 ISO UTC')
    assert.match(heldRows[0].turn_id, /^trn_/)
    assert.equal(state.turns.length, 0, 'version 不匹配期间不得 POST /api/turn')
    const rOutbox2 = await h.call('/__lysmor-companion/outbox')
    assert.equal(rOutbox2.json.protocol.held.count, 1)
    assert.ok(rOutbox2.json.protocol.held.bytes > 0)
    // 升级完成：握手恢复 4/4 → held 按序补投（POST /api/turn），三处时间同一时刻
    state.version = 4
    await seam.runHandshake()
    assert.equal(seam.protoState.compatible, true)
    assert.equal(state.turns.length, 1, '恢复后 held 记录必须补投到 /api/turn')
    const sent = state.turns[0]
    assert.equal(sent.body.user, '协议不匹配的用户')
    assert.equal(sent.body.assistant, '协议不匹配的助手')
    assert.equal(sent.body.idempotencyKey, heldRows[0].turn_id, 'idempotencyKey 沿用 turn_id')
    assert.equal(sent.headers['idempotency-key'], heldRows[0].turn_id)
    assert.match(sent.body.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, '补投时 created_at 转本地 SQL')
    const tOutbox = Date.parse(heldRows[0].created_at)
    const tDoc = outboxMod.parseLocalSql(sent.body.created_at)
    const tMeta = outboxMod.epochSecondsOf(heldRows[0].created_at) * 1000
    const spread = Math.max(tOutbox, tDoc, tMeta) - Math.min(tOutbox, tDoc, tMeta)
    assert.ok(spread < 1000, '补投三处时间误差必须 <1s，实际 spread=' + spread + 'ms')
    assert.equal(seam.held.scan().count, 0, '补投成功后 held 清空')
    assert.equal(readJsonl(heldFile).length, 0)
    const rOutbox3 = await h.call('/__lysmor-companion/outbox')
    assert.equal(rOutbox3.json.protocol.compatible, true)
    assert.equal(rOutbox3.json.protocol.held.count, 0)
  })
})

test('M-4 LYSMOR_TEST_HOOKS=1 不再跳过自动握手：启动握手→999→held；poll 自动恢复后补投', async () => {
  await withPlugin(async ({ h, dir, sid, state, seam }) => {
    const waitFor = async (fn, timeoutMs = 6000) => {
      const t0 = Date.now()
      while (Date.now() - t0 < timeoutMs) {
        if (await fn()) return true
        await waitTick(50)
      }
      return false
    }
    assert.ok(await waitFor(() => seam.protoState.checkedAt !== null, 2500), '启动后必须自动完成握手（不靠显式 runHandshake）')
    assert.equal(seam.protoState.compatible, false)
    assert.equal(seam.protoState.reason, 'version')
    const events = [
      { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '自动握手的用户' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '自动握手的助手' }] } } },
    ]
    const agent = { session: { id: sid, ownEvents: () => events } }
    await h.ctx.emit('agent/turn-stopping', { agent, turn: 1 })
    await waitTick(40)
    assert.equal(readJsonl(path.join(dir, 'outbox', 'outbox-0000.jsonl')).length, 0, '版本不匹配不得写 outbox')
    const heldRows = readJsonl(path.join(dir, 'held', 'turns.jsonl'))
    assert.equal(heldRows.length, 1, '自动握手判定 version 后写回直接进 held')
    assert.equal(state.turns.length, 0)
    state.version = 4
    assert.ok(await waitFor(() => state.turns.length >= 1, 7500), 'poll 自动握手恢复 4/4 后必须自动补投 held')
    assert.equal(seam.protoState.compatible, true)
    assert.equal(state.turns[0].body.user, '自动握手的用户')
    assert.equal(state.turns[0].body.idempotencyKey, heldRows[0].turn_id)
    assert.equal(seam.held.scan().count, 0)
  }, { allowAuto: true, config: { proactive: { pollMs: 2000 } } })
})
