/** P2/P3 集成回归：真加载 src/index.js、真 apply、真调工具/路由。
 * 覆盖：rig 只读画像、animate dryRun 校验、非法程序结构化拒绝、未握手拒发、握手后入队、同 turn 2 次上限、ack/status 元数据、reset 恢复。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
const here = path.dirname(fileURLToPath(import.meta.url))
const srcEntry = path.join(here, '..', 'src', 'index.js')

function makeCtx(routes, tools) {
  const disposers = []
  const ctx = {
    get: () => null,
    console: { info() {}, warn() {}, error() {}, debug() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    on: () => {},
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch {} },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    tools: { register: (def) => { tools.push(def) } },
    commands: { register: () => {} },
    connection: {},
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch {} } },
  }
  ctx.webServer = { origin: 'http://127.0.0.1:59996', register: (def) => { routes.set(def.path, def); return () => {} }, registerUpgrade: () => {} }
  return ctx
}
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

test('P2/P3：rig 画像 / dryRun 校验 / 授权门控 / clip 入队 / 2 次上限 / ack / reset', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-fm-'))
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ live2d: { freeMotion: { enabled: true }, clipMixer: { enabled: true } } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: 'fm-handshake-probe', 'fm-handshake-probe': { bound: true, rational: false } }), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map(); const tools = []
  const ctx = makeCtx(routes, tools)
  t.after(() => { try { ctx.dispose() } catch {}; globalThis.fetch = oldFetch; delete process.env.LYSMOR_COMPANION_DIR; fs.rmSync(dir, { recursive: true, force: true }) })
  const mod = await import(pathToFileURL(srcEntry).href + '?fm=' + Date.now())
  await mod.apply(ctx)
  const tool = tools.find(x => x.name === 'lysmor_live2d')
  assert.ok(tool)
  assert.ok(tool.parameters.properties.op.enum.includes('animate'), '开启 freeMotion 后 schema 必须暴露 animate')
  assert.ok(tool.description.includes('op=animate'), '开启后描述才说明 animate')
  assert.ok(tool.parameters.properties.program && tool.parameters.properties.cues && tool.parameters.properties.dryRun)

  // rig 只读画像
  const rig = JSON.parse(await tool.execute({ op: 'rig' }))
  assert.equal(rig.ok, true, JSON.stringify(rig).slice(0, 300))
  assert.ok(rig.totalControls > 20)
  assert.ok(rig.capabilities && rig.capabilities.arbitraryObjectGrab === false && rig.capabilities.legControls === 'parameter-only-unverified')
  assert.ok(rig.modelId === 'deepseek-niang' || rig.modelId === 'c_0120')
  const rigFull = JSON.parse(await tool.execute({ op: 'rig', detail: 'full', limit: 3 }))
  assert.equal(rigFull.ok, true)
  assert.ok(Array.isArray(rigFull.controls) && rigFull.controls.length <= 3, 'full 分页受 limit 限制')
  const rigRefs = JSON.parse(await tool.execute({ op: 'rig', detail: 'references' }))
  assert.equal(rigRefs.ok, true)

  // list 仍兼容且带协议/开关
  const list = JSON.parse(await tool.execute({ op: 'list' }))
  assert.equal(list.ok, true); assert.equal(list.protocolVersion, 2); assert.equal(list.freeMotion.enabled, true)

  const good = { schemaVersion: 1, name: '歪头招手', durationMs: 2000, priority: 2, fadeInMs: 100, fadeOutMs: 200, tracks: [{ control: 'ParamAngleZ', blend: 'override', keys: [[0, 0], [0.3, 0.6, 'easeOut'], [0.7, 0.4, 'linear'], [1, 0]] }] }
  const dry = JSON.parse(await tool.execute({ op: 'animate', program: good, dryRun: true }))
  assert.equal(dry.ok, true, JSON.stringify(dry).slice(0, 300)); assert.equal(dry.dryRun, true); assert.equal(dry.validation.status, 'ok')
  assert.ok(dry.summary && dry.summary[0].durationMs === 2000 && dry.summary[0].tracks === 1)
  // dryRun 不入队：新实例队列 latest 仍为 0
  assert.equal((await call(routes, '/__lysmor-companion/live2d/actions')).json.latest, 0, 'dryRun 不得入队')

  const badUnknown = JSON.parse(await tool.execute({ op: 'animate', dryRun: true, program: { ...good, tracks: [{ control: 'ParamTail', blend: 'override', keys: [[0, 0], [0.3, 0.6], [1, 0]] }] } }))
  assert.equal(badUnknown.ok, false); assert.equal(badUnknown.validation.status, 'rejected'); assert.equal(badUnknown.validation.code, 'UNKNOWN_CONTROL')
  assert.ok(typeof badUnknown.validation.retry_reason === 'string' && badUnknown.validation.retry_reason.length > 0)
  const badRange = JSON.parse(await tool.execute({ op: 'animate', dryRun: true, program: { ...good, tracks: [{ control: 'ParamAngleZ', blend: 'override', keys: [[0, 0], [0.3, 1.7], [1, 0]] }] } }))
  assert.equal(badRange.ok, false); assert.equal(badRange.validation.code, 'OUT_OF_RANGE')
  const badPhys = JSON.parse(await tool.execute({ op: 'animate', dryRun: true, program: { ...good, tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0], [0.3, 0.6], [0.3, 0.4], [1, 0]] }] } }))
  assert.equal(badPhys.ok, false); assert.ok(['TIME_INVALID', 'SCHEMA_INVALID'].includes(badPhys.validation.code), badPhys.validation.code)
  const badGrab = JSON.parse(await tool.execute({ op: 'animate', dryRun: true, program: { ...good, semantic: 'grab-any' } }))
  assert.equal(badGrab.ok, false); assert.equal(badGrab.validation.code, 'UNSUPPORTED_SEMANTIC')

  // 未握手客户端：实际 animate 拒绝，不入队；E7 起非 dryRun 失败尝试也计入该 sid 配额（用独立 sid，避免污染主流程）
  const probeExec = { agent: { session: { id: 'fm-handshake-probe' } } }
  const noClient = JSON.parse(await tool.execute({ op: 'animate', program: good }, probeExec))
  assert.equal(noClient.ok, false); assert.equal(noClient.code, 'E_CLIENT_UNSUPPORTED'); assert.equal(noClient.attemptsRemaining, 1)
  assert.equal((await call(routes, '/__lysmor-companion/live2d/actions')).json.latest, 0)

  // 新客户端握手（真 POST /live2d/meta）
  const hello = await call(routes, '/__lysmor-companion/live2d/meta', { method: 'POST', body: { params: [{ id: 'ParamAngleZ', min: -30, max: 30, def: 0 }], protocolVersion: 2, supports: ['animate', 'clipMixer', 'cameraTracks', 'stageTracks'], modelId: 'test', modelHash: '' } })
  assert.equal(hello.status, 200); assert.equal(hello.json.ok, true); assert.equal(hello.json.protocolVersion, 2)

  const q1 = JSON.parse(await tool.execute({ op: 'animate', program: good }))
  assert.equal(q1.ok, true, JSON.stringify(q1).slice(0, 300)); assert.equal(q1.validation.status, 'ok'); assert.equal(q1.queued.op, 'animate'); assert.equal(q1.queued.durationMs, 2000); assert.equal(q1.attemptsRemaining, 1)
  assert.equal((await call(routes, '/__lysmor-companion/live2d/actions?since=0')).json.items[1 - 1].op, 'animate')
  const after1 = await call(routes, '/__lysmor-companion/live2d/actions?since=0')
  assert.equal(after1.json.items.length, 1)
  assert.equal(after1.json.items[0].op, 'animate')
  assert.equal(after1.json.items[0].kind, 'clip')
  assert.equal(after1.json.items[0].ttlMs, 15000)
  assert.equal(after1.json.items[0].protocolVersion, 2)
  assert.equal(after1.json.items[0].clip.durationMs, 2000)
  assert.ok(after1.json.items[0].clip.tracks[0].control === 'ParamAngleZ')

  const q2 = JSON.parse(await tool.execute({ op: 'animate', program: good }))
  assert.equal(q2.ok, true); assert.equal(q2.attemptsRemaining, 0)
  const q3 = JSON.parse(await tool.execute({ op: 'animate', program: good }))
  assert.equal(q3.ok, false); assert.equal(q3.code, 'E_ANIMATE_LIMIT')

  // 客户端 ack + 状态出口
  const ack = await call(routes, '/__lysmor-companion/live2d/ack', { method: 'POST', body: { seq: q1.queued.seq, status: 'completed', latencyMs: 1800, source: 'tool' } })
  assert.equal(ack.status, 200); assert.equal(ack.json.recorded, true)
  const st = await call(routes, '/__lysmor-companion/live2d/status')
  assert.equal(st.status, 200); assert.equal(st.json.ok, true); assert.equal(st.json.features.freeMotion, true)
  assert.ok(st.json.acks.some(a => a.seq === q1.queued.seq && a.status === 'completed' && a.latencyMs === 1800))
  assert.ok(st.json.clientCapabilities.supports.includes('clipMixer'))

  // reset 清空动画尝试计数（旧 reset 行为仍可用）
  const rst = JSON.parse(await tool.execute({ op: 'reset' }))
  assert.equal(rst.ok, true)
  const qAfter = JSON.parse(await tool.execute({ op: 'animate', program: good }))
  assert.equal(qAfter.ok, true, 'reset 后本轮 animate 尝试计数应重置')

  // 关闭开关后 FEATURE_DISABLED（同一实例直接改配置不现实；验证 config 默认关闭下由 schema 门控已在 exposure 快照覆盖）
})

test('P2/P3：freeMotion 默认关闭时 schema 不暴露 animate 且实际调用 FEATURE_DISABLED', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-fm-off-'))
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({}), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map(); const tools = []
  const ctx = makeCtx(routes, tools)
  t.after(() => { try { ctx.dispose() } catch {}; globalThis.fetch = oldFetch; delete process.env.LYSMOR_COMPANION_DIR; fs.rmSync(dir, { recursive: true, force: true }) })
  const mod = await import(pathToFileURL(srcEntry).href + '?foff=' + Date.now())
  await mod.apply(ctx)
  const tool = tools.find(x => x.name === 'lysmor_live2d')
  assert.ok(tool)
  assert.equal(tool.parameters.properties.op.enum.includes('animate'), false, '默认关闭时 schema 不暴露 animate')
  assert.equal(tool.description.includes('op=animate'), false)
  assert.ok(tool.parameters.properties.op.enum.includes('rig'), 'rig 只读查询常开')
  const good = { schemaVersion: 1, durationMs: 1000, tracks: [{ control: 'ParamAngleZ', blend: 'override', keys: [[0, 0], [0.3, 0.5], [1, 0]] }] }
  const blocked = JSON.parse(await tool.execute({ op: 'animate', program: good }))
  assert.equal(blocked.ok, false); assert.equal(blocked.code, 'FEATURE_DISABLED')
  const dry = JSON.parse(await tool.execute({ op: 'animate', program: good, dryRun: true }))
  assert.equal(dry.ok, true, 'dryRun 是只读校验，默认关闭也可用于开发预览')
  const list = JSON.parse(await tool.execute({ op: 'list' }))
  assert.equal(list.freeMotion.enabled, false)
})
