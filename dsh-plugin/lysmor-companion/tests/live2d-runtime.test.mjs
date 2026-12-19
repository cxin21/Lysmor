/** Live2D 动作运行时回归：真加载 lib/index.js、真调 apply() 注册出来的真实路由与工具。
 * 覆盖：POST /live2d/action（归一/入队/拒绝未知动作/405）、GET /live2d/actions（since 游标/不回放历史）、
 *       lysmor_live2d 工具（list / 触发 / 未知动作如实报错）。
 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-live2d-rt-'))
}
const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')

function makeCtx(routes, tools) {
  const disposers = []
  const ctx = {
    get: () => null,
    console: { info() {}, warn() {}, error() {}, debug() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    on: () => {},
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    tools: { register: (def) => { tools.push(def) } },
    commands: { register: () => {} },
    connection: {},
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch { /* ignore */ } } },
  }
  ctx.webServer = {
    origin: 'http://127.0.0.1:59997',
    register: (def) => { routes.set(def.path, def); return () => {} },
    registerUpgrade: () => {},
  }
  return ctx
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code) { this.statusCode = code },
    write() {},
    end(body) { this.body = body },
  }
}

function jsonReq(method, url, body) {
  const req = { method, url, headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59997 } }
  if (body !== undefined) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
    const handlers = {}
    req.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn) }
    setImmediate(() => {
      if (raw) for (const fn of handlers.data || []) fn(Buffer.from(raw, 'utf8'))
      for (const fn of handlers.end || []) fn()
    })
  }
  return req
}

async function call(routes, pathname, opts = {}) {
  const def = routes.get(pathname.split('?')[0])
  assert.ok(def, '必须注册路由 ' + pathname)
  const res = makeRes()
  await def.handler(jsonReq(opts.method || 'GET', pathname, opts.body), res)
  return { status: res.statusCode, json: (() => { try { return JSON.parse(String(res.body || '{}')) } catch { return null } })() }
}

test('Live2D 命令路由与 lysmor_live2d 工具：真 apply 后入队/轮询/拒绝非法命令', async (t) => {
  const routes = new Map()
  const tools = []
  const ctx = makeCtx(routes, tools)
  t.after(() => ctx.dispose())
  const mod = await import(pathToFileURL(libEntry).href + '?v=' + Date.now())
  await mod.apply(ctx)

  assert.ok(routes.has('/__lysmor-companion/live2d/actions'), '缺 actions 路由')
  assert.ok(routes.has('/__lysmor-companion/live2d/action'), '缺 action 路由')
  assert.ok(routes.has('/__lysmor-companion/live2d/meta'), '缺 meta 路由')
  assert.equal(routes.get('/__lysmor-companion/live2d/actions').kind, 'exact')
  assert.equal(routes.get('/__lysmor-companion/live2d/action').kind, 'exact')
  const keys = [...routes.keys()]
  assert.ok(keys.indexOf('/__lysmor-companion/live2d/actions') < keys.indexOf('/__lysmor-companion/live2d'), 'exact 路由必须先于 prefix 注册')

  const tool = tools.find((x) => x.name === 'lysmor_live2d')
  assert.ok(tool, '必须注册 lysmor_live2d 工具')
  assert.ok(tool.description.includes('Live2D'))
  assert.deepEqual(tool.parameters.required, ['op'])
  const list = JSON.parse(await tool.execute({ op: 'list' }))
  assert.equal(list.ok, true)
  assert.equal(list.clientConnected, false, '形象还没轮询过时必须如实报未连接')
  assert.ok(list.motions.some((m) => m.id === 'idle'))
  assert.ok(list.motions.every((m) => list.motionGroups.some((g) => g.group === m.id)), 'op=list 只列当前模型真实存在的 motion 组')
  if (list.model === 'deepseek-niang') {
    assert.equal(list.motions.some((m) => m.id === 'selfie'), false, 'DeepSeek娘 v4z7 没有 selfie motion，不得列为可用')
    assert.ok(list.motionsUnavailable.includes('selfie'), '不可用 motion 要如实列在 motionsUnavailable')
    assert.ok(list.motions.some((m) => m.id === 'Upper Wave'), '应列出模型自带上半身动作组')
    assert.ok(list.expressions.some((e) => e.name === 'smile' && e.label === '笑眼'), '应带中文 label')
  }
  assert.ok(list.presets.some((p) => p.id === 'nod'))
  assert.ok(Array.isArray(list.motionGroups) && list.motionGroups.length > 0, 'op=list 必须给出 motion 组')
  assert.ok(list.params.length > 100, 'op=list 必须给出模型全部可写参数')
  assert.ok(list.params.some((p) => p.id === 'ParamAngleX'), '参数表必须含标准参数')

  const first = await call(routes, '/__lysmor-companion/live2d/actions')
  assert.equal(first.status, 200)
  assert.equal(first.json.latest, 0)
  assert.deepEqual(first.json.items, [])

  const trig = JSON.parse(await tool.execute({ op: 'action', action: '微笑', note: '笑一个' }))
  assert.equal(trig.ok, true)
  assert.equal(trig.queued.op, 'action')
  assert.equal(trig.queued.action, 'smile')
  assert.equal(trig.queued.seq, 1)

  const post = await call(routes, '/__lysmor-companion/live2d/action', { method: 'POST', body: { op: 'action', action: '点头' } })
  assert.equal(post.status, 200)
  assert.equal(post.json.op, 'action')
  assert.equal(post.json.seq, 2)

  const params = await call(routes, '/__lysmor-companion/live2d/action', { method: 'POST', body: { op: 'params', params: { ParamAngleX: 18, ParamEyeLOpen: 0.3 }, durationMs: 400, hold: true } })
  assert.equal(params.status, 200)
  assert.equal(params.json.op, 'params')
  assert.equal(params.json.seq, 3)

  const got = await call(routes, '/__lysmor-companion/live2d/actions?since=0')
  assert.equal(got.status, 200)
  assert.equal(got.json.latest, 3)
  assert.deepEqual(got.json.items.map((x) => x.op), ['action', 'action', 'params'])
  assert.equal(got.json.items[0].action, 'smile')
  assert.equal(got.json.items[1].action, 'nod')
  assert.deepEqual(got.json.items[2].params, { ParamAngleX: 18, ParamEyeLOpen: 0.3 })
  const afterPoll = JSON.parse(await tool.execute({ op: 'list' }))
  assert.equal(afterPoll.clientConnected, true, '形象轮询过（≤5s）后必须报在线')
  const rest = await call(routes, '/__lysmor-companion/live2d/actions?since=3')
  assert.deepEqual(rest.json.items, [])
  assert.equal(rest.json.latest, 3)

  const badTool = await tool.execute({ op: 'action', action: '跳舞' })
  assert.match(badTool, /命令不可用/)
  assert.match(badTool, /未知动作：跳舞/)
  const bad = await call(routes, '/__lysmor-companion/live2d/action', { method: 'POST', body: { op: 'action', action: 'dance' } })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.ok, false)
  assert.match(String(bad.json.error), /未知动作：dance/)
  const badParams = await call(routes, '/__lysmor-companion/live2d/action', { method: 'POST', body: { op: 'params', params: { 'bad name': 1 } } })
  assert.equal(badParams.status, 400)
  assert.equal((await call(routes, '/__lysmor-companion/live2d/actions?since=3')).json.latest, 3, '非法命令不得入队')
  const wrong = await call(routes, '/__lysmor-companion/live2d/action', { method: 'GET' })
  assert.equal(wrong.status, 405)

  const meta = await call(routes, '/__lysmor-companion/live2d/meta', { method: 'POST', body: { params: [{ id: 'ParamAngleX', min: -30, max: 30, def: 0 }] } })
  assert.equal(meta.status, 200)
  assert.equal(meta.json.count, 1)
  const list2 = JSON.parse(await tool.execute({ op: 'list' }))
  const angle = list2.params.find((p) => p.id === 'ParamAngleX')
  assert.equal(angle.min, -30)
  assert.equal(angle.max, 30)

  const cam = JSON.parse(await tool.execute({ op: 'camera', preset: 'face', zoom: 9, note: '近景' }))
  assert.equal(cam.ok, true)
  assert.equal(cam.queued.op, 'camera')
  assert.equal(cam.queued.preset, 'face')
  assert.equal(cam.queued.zoom, 2.2)
  const st = JSON.parse(await tool.execute({ op: 'stage', x: -9, y: 0.5, scale: 9 }))
  assert.equal(st.ok, true)
  assert.equal(st.queued.op, 'stage')
  assert.equal(st.queued.x, -1)
  assert.equal(st.queued.y, 0.5)
  assert.equal(st.queued.scale, 1.6)
  if (list.model === 'deepseek-niang') {
    const ex = JSON.parse(await tool.execute({ op: 'expression', name: '笑眼' }))
    assert.equal(ex.ok, true)
    assert.equal(ex.queued.name, 'smile')
    const act = JSON.parse(await tool.execute({ op: 'action', action: 'Upper Wave' }))
    assert.equal(act.ok, true)
    assert.equal(act.queued.action, 'Upper Wave')
  }
})
