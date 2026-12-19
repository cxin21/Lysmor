/** E7：animate 非 dryRun 提交在入口计数（含校验失败）、上限前移、dryRun 只读、attempts Map 按 sid/旧 turn 清理。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
const here = path.dirname(fileURLToPath(import.meta.url))
const srcEntry = path.join(here, '..', 'src', 'index.js')

function makeRes() {
  return { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v }, writeHead(code) { this.statusCode = code }, write() {}, end(body) { this.body = body } }
}
function jsonReq(method, url, body) {
  const req = { method, url, headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59996 } }
  if (body !== undefined) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    const handlers = {}
    req.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn) }
    setImmediate(() => { if (raw) for (const fn of handlers.data || []) fn(Buffer.from(raw, 'utf8')); for (const fn of handlers.end || []) fn() })
  }
  return req
}
async function call(routes, pathname, opts = {}) {
  const def = routes.get(pathname.split('?')[0])
  assert.ok(def, '路由未注册 ' + pathname)
  const res = makeRes()
  await def.handler(jsonReq(opts.method || 'GET', pathname, opts.body), res)
  return { status: res.statusCode, json: (() => { try { return JSON.parse(String(res.body || '{}')) } catch { return null } })() }
}
async function makeHarness(t, tag, store = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e7-' + tag + '-'))
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ live2d: { freeMotion: { enabled: true }, clipMixer: { enabled: true } } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(store), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map(); const tools = []; const listeners = new Map(); const disposers = []
  const ctx = {
    get: () => null,
    console: { info() {}, warn() {}, error() {}, debug() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    on: (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) },
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch {} },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    tools: { register: (def) => { tools.push(def) } },
    commands: { register: () => {} },
    connection: {},
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch {} } },
  }
  ctx.webServer = { origin: 'http://127.0.0.1:59996', register: (def) => { routes.set(def.path, def); return () => {} }, registerUpgrade: () => {} }
  ctx.emit = async (name, a, b) => { for (const fn of listeners.get(name) || []) { if (name === 'session/event') await fn(a, b); else await fn(a, async () => b || { kind: 'enter', messages: [] }) } }
  t.after(() => { try { ctx.dispose() } catch {}; globalThis.fetch = oldFetch; delete process.env.LYSMOR_COMPANION_DIR; fs.rmSync(dir, { recursive: true, force: true }) })
  const mod = await import(pathToFileURL(srcEntry).href + '?e7=' + tag + '=' + Date.now() + '=' + Math.random())
  await mod.apply(ctx)
  const tool = tools.find(x => x.name === 'lysmor_live2d')
  assert.ok(tool, 'lysmor_live2d 必须注册')
  assert.ok(ctx.__lysmorTest && ctx.__lysmorTest.animateAttempts instanceof Map, '测试缝必须暴露 animateAttempts Map')
  return { tool, routes, ctx, hooks: ctx.__lysmorTest, attempts: ctx.__lysmorTest.animateAttempts }
}
function execFor(sid) { return { agent: { session: { id: sid } } } }
const good = { schemaVersion: 1, name: '歪头', durationMs: 1200, priority: 2, tracks: [{ control: 'ParamAngleZ', blend: 'override', keys: [[0, 0], [0.3, 0.6], [1, 0]] }] }
const bad = { ...good, tracks: [{ control: 'ParamTail', blend: 'override', keys: [[0, 0], [0.3, 0.6], [1, 0]] }] }

test('E7：animate 入口计数、dryRun 只读与 attempts Map 清理', async (t) => {
  const sid = 'sid-e7-count'; const sidA = 'sid-e7-a'; const sidB = 'sid-e7-b'
  // E9：普通 bound 同时最多一个 active；本用例需三个测试会话都可用工具，用 control 标记保持 active（不抢 primary）。
  const h = await makeHarness(t, 'e7', { [sid]: { bound: true, rational: false, control: true }, [sidA]: { bound: true, rational: false, control: true }, [sidB]: { bound: true, rational: false, control: true } })
  await t.test('非法提交两次即耗尽配额，第三次在入口 E_ANIMATE_LIMIT；dryRun 始终只读不计', async () => {
  const exec = execFor(sid)
  h.hooks.workStates.set(sid, { turn: 1, toolRunning: false, streaming: false })
  assert.equal(h.attempts.size, 0)

  // dryRun（合法/非法/重复）既不计次也不创建条目
  for (let i = 0; i < 3; i++) {
    const dryGood = JSON.parse(await h.tool.execute({ op: 'animate', program: good, dryRun: true }, exec))
    assert.equal(dryGood.ok, true, JSON.stringify(dryGood).slice(0, 300)); assert.equal(dryGood.dryRun, true)
  }
  const dryBad = JSON.parse(await h.tool.execute({ op: 'animate', program: bad, dryRun: true }, exec))
  assert.equal(dryBad.ok, false); assert.equal(dryBad.validation.code, 'UNKNOWN_CONTROL')
  assert.equal(h.attempts.size, 0, 'dryRun 不得写入 attempts Map')

  // 第一次非法：编译器拒绝，也消耗 1 次
  const a1 = JSON.parse(await h.tool.execute({ op: 'animate', program: bad }, exec))
  assert.equal(a1.ok, false); assert.equal(a1.code, 'UNKNOWN_CONTROL'); assert.equal(a1.attemptsRemaining, 1)
  assert.match(a1.hint, /最多尝试 2 次/)
  assert.match(a1.hint, /剩余 1 次/)
  assert.ok(!a1.hint.includes('最多重试 2 次'), '提示不得再声称还能重试 2 次')
  assert.equal(h.attempts.size, 1)
  assert.deepEqual([...h.attempts.values()], [1])

  // 中间穿插 dryRun 不改计数（合法 dryRun 仍只读）
  const midDry = JSON.parse(await h.tool.execute({ op: 'animate', program: good, dryRun: true }, exec))
  assert.equal(midDry.ok, true)
  assert.deepEqual([...h.attempts.values()], [1], 'dryRun 不得递增已用次数')

  // 第二次非法（缺 program 的另一条校验入口）：用完 2 次，提示不得诱导继续重试
  const a2 = JSON.parse(await h.tool.execute({ op: 'animate' }, exec))
  assert.equal(a2.ok, false); assert.equal(a2.code, 'SCHEMA_INVALID'); assert.equal(a2.validation.code, 'SCHEMA_INVALID')
  assert.equal(a2.attemptsRemaining, 0)
  assert.match(a2.hint, /已用尽/)
  assert.ok(!a2.hint.includes('重试'))
  assert.deepEqual([...h.attempts.values()], [2])

  // 第三次非法：在入口直接拒绝，不再返回程序校验错误
  const a3 = JSON.parse(await h.tool.execute({ op: 'animate', program: bad }, exec))
  assert.equal(a3.ok, false); assert.equal(a3.code, 'E_ANIMATE_LIMIT'); assert.equal(a3.validation.code, 'E_ANIMATE_LIMIT')
  assert.equal(a3.attemptsRemaining, 0)
  assert.match(a3.validation.retry_reason, /尝试 2 次/)
  assert.deepEqual([...h.attempts.values()], [2], '超限的第三次不得继续累加')

  // 第三次即便是合法 program 或 dryRun，也不能绕过；dryRun 仍可只读预览
  const a4 = JSON.parse(await h.tool.execute({ op: 'animate', program: good }, exec))
  assert.equal(a4.ok, false); assert.equal(a4.code, 'E_ANIMATE_LIMIT')
  const dryAfter = JSON.parse(await h.tool.execute({ op: 'animate', program: good, dryRun: true }, exec))
  assert.equal(dryAfter.ok, true); assert.equal(dryAfter.dryRun, true)
  assert.deepEqual([...h.attempts.values()], [2])
  })
  h.attempts.clear() // 子测试隔离：上一场景的 attempts 不应污染本场景基线
  await t.test('attempts Map 按 sid 清理旧 turn，turn/start、turn/end、reset 均不随 turn 增长', async () => {
  const execA = execFor(sidA); const execB = execFor(sidB)
  const sessA = { id: sidA, header: { id: sidA } }
  const badCall = async (exec) => JSON.parse(await h.tool.execute({ op: 'animate', program: bad }, exec))

  // 真 session/event 驱动 turn/start：两个会话各自建账
  await h.ctx.emit('session/event', sessA, { type: 'turn/start', data: { turn: 1 } })
  await h.ctx.emit('session/event', sessA, { type: 'turn/start', data: { turn: 1 } })
  await h.ctx.emit('session/event', { id: sidB, header: { id: sidB } }, { type: 'turn/start', data: { turn: 1 } })
  const r1 = await badCall(execA); assert.equal(r1.code, 'UNKNOWN_CONTROL'); assert.equal(r1.attemptsRemaining, 1)
  const r2 = await badCall(execA); assert.equal(r2.code, 'UNKNOWN_CONTROL'); assert.equal(r2.attemptsRemaining, 0)
  const rB = await badCall(execB); assert.equal(rB.code, 'UNKNOWN_CONTROL'); assert.equal(rB.attemptsRemaining, 1)
  assert.equal(h.attempts.size, 2)

  // 新 turn/start：立即清掉同一 sid 的旧 turn，别的 sid 不受影响
  await h.ctx.emit('session/event', sessA, { type: 'turn/start', data: { turn: 2 } })
  assert.equal(h.attempts.size, 1, 'turn/start 后旧 turn 条目必须清理')
  const rA2 = await badCall(execA)
  assert.equal(rA2.attemptsRemaining, 1, '新 turn 从新的 1 次重新计数')
  assert.equal(h.attempts.size, 2)

  // 未收到 turn/start 的 turn 变化：dryRun 只读不清理；真实提交时按 sid 清旧留新
  h.hooks.workStates.set(sidA, { turn: 3, toolRunning: false, streaming: false })
  const keysBeforeDry = [...h.attempts.keys()].sort()
  const dry = JSON.parse(await h.tool.execute({ op: 'animate', program: good, dryRun: true }, execA))
  assert.equal(dry.ok, true)
  assert.deepEqual([...h.attempts.keys()].sort(), keysBeforeDry, 'dryRun 必须完全不改 Map（含不清理旧 turn）')
  const rA3 = await badCall(execA)
  assert.equal(rA3.attemptsRemaining, 1)
  assert.equal(h.attempts.size, 2, '入口清理后同一 sid 仅保留当前 turn')

  // 多个连续 turn：Map 始终只有 A 当前 turn + B 的一条，不随 turn 数增长
  for (let turn = 4; turn <= 40; turn++) {
    h.hooks.workStates.set(sidA, { turn, toolRunning: false, streaming: false })
    const r = await badCall(execA)
    assert.equal(r.code, 'UNKNOWN_CONTROL')
    assert.equal(r.attemptsRemaining, 1)
    assert.equal(h.attempts.size, 2, 'turn=' + turn + ' 时 Map 不应增长')
    const entries = [...h.attempts.keys()].map(k => JSON.parse(k))
    const aEntries = entries.filter(e => e[0] === sidA)
    const bEntries = entries.filter(e => e[0] === sidB)
    assert.equal(aEntries.length, 1); assert.equal(aEntries[0][1], String(turn))
    assert.equal(bEntries.length, 1); assert.equal(bEntries[0][1], '1')
  }

  // turn/end：只清该 sid；reset：清当前 sid 的配额
  await h.ctx.emit('session/event', sessA, { type: 'turn/end', data: { turn: 40, reason: { kind: 'completed' } } })
  assert.equal(h.attempts.size, 1)
  assert.deepEqual([...h.attempts.keys()].map(k => JSON.parse(k)[0]), [sidB])
  const rst = JSON.parse(await h.tool.execute({ op: 'reset' }, execB))
  assert.equal(rst.ok, true)
  assert.equal(h.attempts.size, 0)
  })
})
