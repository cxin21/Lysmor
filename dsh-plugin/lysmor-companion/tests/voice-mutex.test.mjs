/** 会话互斥运行时回归（真 apply + 真路由）：
 *  - 语音 / 视频通话全进程同一时刻只允许一个 DSH 会话持有；别的会话 POST 必须 409，且 gate.canStart=false。
 *  - 同一会话内 voice↔video 互斥切换放行（先停后开）。
 *  - 释放（mode=off）后别的会话可接手；旧持有者再抢回必须被拒。
 *  - 持有方不再续租（hb）时租约按 TTL 过期，不把别的会话永久锁死。 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')
const cfgEntry = path.join(here, '..', 'src', 'config.js')
const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function makeCtx(routes, listeners) {
  const disposers = []
  const ctx = {
    get: () => null,
    console: { info() {}, warn() {}, error() {}, debug() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    on: (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) },
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    tools: { register: () => {} },
    commands: { register: () => {} },
    connection: {},
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch { /* ignore */ } } },
  }
  ctx.webServer = {
    origin: 'http://127.0.0.1:59997',
    register: (def) => { routes.set(def.path, def.handler); return () => {} },
    registerUpgrade: () => {},
  }
  return ctx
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

async function call(routes, pathname, opts) {
  const o = opts || {}
  const def = routes.get(String(pathname).split('?')[0])
  assert.ok(def, '必须注册路由 ' + pathname)
  const res = {
    statusCode: 0, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code, h) { this.statusCode = code; Object.assign(this.headers, h || {}) },
    write() {}, end(b) { this.body = b },
  }
  await def(jsonReq(o.method || 'GET', pathname, o.body), res)
  return { status: res.statusCode, json: (() => { try { return JSON.parse(String(res.body || '{}')) } catch { return null } })() }
}

const MODE = '/__lysmor-companion/voice/session-mode'
const setMode = (routes, session, mode) => call(routes, MODE, { method: 'POST', body: { session, mode } })
const readMode = (routes, session) => call(routes, MODE + '?session=' + encodeURIComponent(session))

test('会话互斥：语音/视频同一时刻只允许一个会话持有，另一会话被 409 拒绝且按钮门禁为 false', async (t) => {
  const { loadConfig, saveConfig } = await import(pathToFileURL(cfgEntry).href)
  const before = loadConfig()
  saveConfig({ voice: { enabled: true, apiKey: 'k-mutex', autoSpeak: true } })
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mutex-'))
  const prevEnv = process.env.LYSMOR_COMPANION_DIR
  const prevTtl = process.env.LYSMOR_CALL_LEASE_TTL_MS
  process.env.LYSMOR_COMPANION_DIR = stateDir
  process.env.LYSMOR_CALL_LEASE_TTL_MS = '1500'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  fs.writeFileSync(path.join(stateDir, 'session-state.json'), JSON.stringify({ 's-a': { bound: true }, 's-b': { bound: true } }), 'utf8')
  const routes = new Map()
  const listeners = new Map()
  const ctx = makeCtx(routes, listeners)
  t.after(() => {
    globalThis.fetch = oldFetch
    ctx.dispose()
    saveConfig(before)
    if (prevEnv === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevEnv
    if (prevTtl === undefined) delete process.env.LYSMOR_CALL_LEASE_TTL_MS
    else process.env.LYSMOR_CALL_LEASE_TTL_MS = prevTtl
  })
  const mod = await import(pathToFileURL(libEntry).href + '?v=mutex-' + Date.now())
  await mod.apply(ctx)

  // A 开会话语音：拿到租约
  const a1 = await setMode(routes, 's-a', 'voice')
  assert.equal(a1.status, 200, JSON.stringify(a1.json))
  assert.equal(a1.json.mode, 'voice')
  assert.equal(a1.json.gate.mine, true, '持有者 gate.mine 必须为 true')
  assert.equal(a1.json.gate.canStart, true)

  // B 想开语音：409，且 B 的 gate 显示被 A 占着、按钮禁用
  const b1 = await setMode(routes, 's-b', 'voice')
  assert.equal(b1.status, 409, '别的会话必须被拒：' + JSON.stringify(b1.json))
  assert.equal(b1.json.ok, false)
  assert.equal(b1.json.mode, 'off', '被拒时本会话模式必须保持 off')
  assert.equal(b1.json.gate.canStart, false, '被占时 canStart 必须为 false（客户端据此禁用按钮）')
  assert.equal(b1.json.gate.alive, true)
  assert.equal(b1.json.gate.mine, false)
  assert.equal(b1.json.gate.holder.session, 's-a')
  assert.equal(b1.json.gate.holder.mode, 'voice')
  assert.ok(String(b1.json.error || '').includes('另一个会话'), '错误信息要能直接展示给用户')

  // B 想开视频：同样被拒（语音/视频共用同一把锁）
  const b2 = await setMode(routes, 's-b', 'video')
  assert.equal(b2.status, 409, '视频也必须被同一把锁挡住')

  // B 回读：模式仍是 off，门禁 false
  const bg = await readMode(routes, 's-b')
  assert.equal(bg.status, 200)
  assert.equal(bg.json.mode, 'off')
  assert.equal(bg.json.gate.canStart, false)

  // 同一会话内 voice → video：互斥切换放行
  const a2 = await setMode(routes, 's-a', 'video')
  assert.equal(a2.status, 200, JSON.stringify(a2.json))
  assert.equal(a2.json.mode, 'video')
  assert.equal(a2.json.gate.holder.mode, 'video')

  // A 释放后 B 才能接手
  const a3 = await setMode(routes, 's-a', 'off')
  assert.equal(a3.status, 200)
  assert.equal(a3.json.gate.alive, false)
  const b3 = await setMode(routes, 's-b', 'voice')
  assert.equal(b3.status, 200, JSON.stringify(b3.json))
  assert.equal(b3.json.gate.mine, true)
  // 旧持有者再抢：必须被拒，不能把 B 顶掉
  const a4 = await setMode(routes, 's-a', 'voice')
  assert.equal(a4.status, 409, '旧持有者不得抢走 B 的租约')
  assert.equal(a4.json.gate.holder.session, 's-b')

  // B 停止续租后租约按时过期：不用等 A 主动解锁，A 也能开（不把会话锁死）
  await wait(1600)
  const ag = await readMode(routes, 's-a')
  assert.equal(ag.json.gate.alive, false, 'TTL 到期后租约必须自动失效')
  assert.equal(ag.json.gate.canStart, true)
  const a5 = await setMode(routes, 's-a', 'voice')
  assert.equal(a5.status, 200, '过期后必须能重新获取')
  assert.equal(a5.json.gate.mine, true)
})
