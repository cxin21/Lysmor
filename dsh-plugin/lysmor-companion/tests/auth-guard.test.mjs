/** M4-4b 统一路由守卫 + 限流 + LLM 用途门禁 + config 脱敏（设计 §5.12、§6 F-25/F-26、§8 S-38/S-39）。
 * 纯逻辑单测（可注入 token/now/buckets/limits）+ 真 apply src/index.js 的路由级回归与变异负控。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const { createRouteGuard } = await import(pathToFileURL(path.join(SRC, 'host/middleware.js')).href)

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-guard-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const TEST_CONFIG_PATH = cfgMod.CONFIG_PATH

// ── helpers ──────────────────────────────────────────────────────────────────
function reqOf(opts = {}) {
  const headers = Object.assign({ host: '127.0.0.1' }, opts.headers || {})
  const req = { method: opts.method || 'GET', url: opts.url || '/__lysmor-companion/config', headers }
  if (!opts.noSocket) {
    if (opts.socket === undefined) req.socket = { remoteAddress: opts.remoteAddress === undefined ? '127.0.0.1' : opts.remoteAddress }
    else req.socket = opts.socket
  }
  return req
}
const asrReq = () => reqOf({ method: 'POST', url: '/__lysmor-companion/voice/asr' })
const ttsReq = () => reqOf({ method: 'POST', url: '/__lysmor-companion/voice/tts' })
const sayReq = () => reqOf({ method: 'POST', url: '/__lysmor-companion/voice/say' })
const nonLoop = (opts = {}) => reqOf(Object.assign({ remoteAddress: '10.1.2.3' }, opts))

// ── 1. 纯逻辑守卫：只读/写/CSRF/token ───────────────────────────────────────

test('guard 只读 GET/HEAD：回环（127.0.0.1 / ::1 / ::ffff:127.0.0.1）允许；缺 socket/remoteAddress 视为回环兼容测试替身', () => {
  const guard = createRouteGuard({})
  for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
    assert.equal(guard.guard(reqOf({ remoteAddress: addr })).allow, true, addr)
  }
  assert.equal(guard.guard(reqOf({ method: 'HEAD' })).allow, true, 'HEAD 视为只读')
  assert.equal(guard.guard(reqOf({ noSocket: true })).allow, true, '缺 socket 兼容')
  assert.equal(guard.guard(reqOf({ socket: {} })).allow, true, '缺 remoteAddress 兼容')
  assert.equal(guard.guard(reqOf({ url: '/not-protected' })).allow, true, '前缀外路径不受守卫影响')
})

test('guard 非回环 GET 无 token → 401/403；未配置 token 时非回环一律拒绝', () => {
  const noToken = createRouteGuard({})
  const r1 = noToken.guard(nonLoop({ method: 'GET', url: '/__lysmor-companion/config' }))
  assert.equal(r1.allow, false)
  assert.ok([401, 403].includes(r1.status), 'status=' + r1.status)
  const withConfigured = createRouteGuard({ token: 'tk-123' })
  const r2 = withConfigured.guard(nonLoop({ method: 'GET' }))
  assert.equal(r2.allow, false)
  assert.ok([401, 403].includes(r2.status))
  const r3 = withConfigured.guard(nonLoop({ method: 'GET', headers: { authorization: 'Bearer wrong' } }))
  assert.equal(r3.allow, false)
})

test('guard token：Bearer 与 x-lysmor-token 有效 → 非回环 GET/写允许；函数注入多 token 也可用', () => {
  const guard = createRouteGuard({ token: 'tk-123' })
  assert.equal(guard.guard(nonLoop({ method: 'GET', headers: { authorization: 'Bearer tk-123' } })).allow, true)
  assert.equal(guard.guard(nonLoop({ method: 'GET', headers: { 'x-lysmor-token': 'tk-123' } })).allow, true)
  assert.equal(guard.guard(nonLoop({ method: 'POST', headers: { authorization: 'Bearer tk-123' } })).allow, true)
  assert.equal(guard.guard(nonLoop({ method: 'POST', headers: { 'x-lysmor-token': 'tk-123' } })).allow, true)
  assert.equal(guard.guard(nonLoop({ method: 'GET', headers: { authorization: 'bearer tk-123' } })).allow, true, 'Bearer 大小写不敏感')
  const fnGuard = createRouteGuard({ token: () => ['env-tk', 'cfg-tk'] })
  assert.equal(fnGuard.guard(nonLoop({ method: 'GET', headers: { 'x-lysmor-token': 'cfg-tk' } })).allow, true)
  assert.equal(fnGuard.guard(nonLoop({ method: 'GET', headers: { 'x-lysmor-token': 'bad' } })).allow, false)
})

test('guard 写操作：回环无 Origin 允许（本机非浏览器客户端兼容），POST/PUT/PATCH/DELETE 同样规则', () => {
  const guard = createRouteGuard({})
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const r = guard.guard(reqOf({ method, url: '/__lysmor-companion/config' }))
    assert.equal(r.allow, true, method + ' loopback no origin 应允许')
  }
  assert.equal(guard.guard(reqOf({ method: 'POST', noSocket: true })).allow, true, '缺 socket 写也兼容')
})

test('guard 写操作：跨源 Origin → 403（回环/非回环都拒，即使带 token）', () => {
  const guard = createRouteGuard({ token: 'tk-123' })
  const loop = guard.guard(reqOf({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'http://evil.example' } }))
  assert.equal(loop.allow, false)
  assert.equal(loop.status, 403)
  const remote = guard.guard(nonLoop({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'http://evil.example' }, }))
  assert.equal(remote.allow, false)
  assert.equal(remote.status, 403)
  const withToken = guard.guard(reqOf({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'http://evil.example', authorization: 'Bearer tk-123' } }))
  assert.equal(withToken.allow, false)
  assert.equal(withToken.status, 403)
  const nullOrigin = guard.guard(reqOf({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'null' } }))
  assert.equal(nullOrigin.allow, false)
  assert.equal(nullOrigin.status, 403)
})

test('guard 写操作：同源 Origin 或 sec-fetch-site: same-origin 允许；cross-site/same-site 拒绝', () => {
  const guard = createRouteGuard({})
  const sameOrigin = guard.guard(nonLoop({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'http://127.0.0.1:59999' } }))
  assert.equal(sameOrigin.allow, true, '同源 Origin 非回环也允许')
  const sameFetch = guard.guard(nonLoop({ method: 'POST', headers: { 'sec-fetch-site': 'same-origin' } }))
  assert.equal(sameFetch.allow, true)
  const crossFetch = guard.guard(reqOf({ method: 'POST', headers: { 'sec-fetch-site': 'cross-site' } }))
  assert.equal(crossFetch.allow, false)
  assert.equal(crossFetch.status, 403)
  const sameSite = guard.guard(nonLoop({ method: 'POST', headers: { 'sec-fetch-site': 'same-site' } }))
  assert.equal(sameSite.allow, false)
  assert.equal(sameSite.status, 403)
  const crossOriginMismatch = guard.guard(nonLoop({ method: 'POST', headers: { host: '127.0.0.1:59999', origin: 'http://127.0.0.1:60000' } }))
  assert.equal(crossOriginMismatch.allow, false)
  assert.equal(crossOriginMismatch.status, 403)
})

test('guard 非回环写无 token → 401/403；非回环写带有效 token 允许', () => {
  const guard = createRouteGuard({ token: 'tk-123' })
  const denied = guard.guard(nonLoop({ method: 'POST', url: '/__lysmor-companion/rational' }))
  assert.equal(denied.allow, false)
  assert.ok([401, 403].includes(denied.status))
  assert.equal(guard.guard(nonLoop({ method: 'POST', headers: { authorization: 'Bearer tk-123' } })).allow, true)
  const noTokenConfigured = createRouteGuard({})
  const d2 = noTokenConfigured.guard(nonLoop({ method: 'POST', headers: { authorization: 'Bearer anything' } }))
  assert.equal(d2.allow, false)
  assert.ok([401, 403].includes(d2.status))
})

test('guard 路径穿越：.. / %2e%2e / 双重编码 / 反斜杠 / 空字节 / 绝对路径在 /asset /data /media 均被拒（400/403）', () => {
  const guard = createRouteGuard({})
  const badUrls = [
    '/__lysmor-companion/asset?name=../../package.json',
    '/__lysmor-companion/asset?name=%2e%2e%2fpackage.json',
    '/__lysmor-companion/asset?file=%252e%252e%252fpackage.json',
    '/__lysmor-companion/data?name=..%5c..%5cwindows%5cwin.ini',
    '/__lysmor-companion/data?file=/etc/passwd',
    '/__lysmor-companion/media?path=/etc/passwd',
    '/__lysmor-companion/media?name=%2fetc%2fpasswd',
    '/__lysmor-companion/media?name=C:%5cWindows%5cwin.ini',
    '/__lysmor-companion/data?name=foo%00.png',
    '/__lysmor-companion/media?name=%2e%2e',
    '/__lysmor-companion/config?name=../secret',
    '/__lysmor-companion/config?file=%2e%2e%2fsecret',
    '/__lysmor-companion/../secret',
    '/__lysmor-companion/asset/../data',
  ]
  for (const url of badUrls) {
    const r = guard.guard(reqOf({ method: 'GET', url }))
    assert.equal(r.allow, false, '必须拒绝：' + url)
    assert.ok([400, 403].includes(r.status), url + ' status=' + r.status)
  }
  // 普通省略号文本查询词不误伤
  const ok = guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/studio?view=memory&q=hello...world' }))
  assert.equal(ok.allow, true, '普通文本省略号不应误判穿越')
})

test('guard 自身异常 → fail-closed 403 且调用 onError（不抛出）', () => {
  const errors = []
  const guard1 = createRouteGuard({
    isLoopbackAddr: () => { throw new Error('addr boom') },
    onError: (e) => errors.push(e),
  })
  let r1
  assert.doesNotThrow(() => { r1 = guard1.guard(reqOf({ method: 'GET', remoteAddress: '10.0.0.9' })) })
  assert.equal(r1.allow, false)
  assert.equal(r1.status, 403)
  assert.equal(r1.code, 'GUARD_ERROR')
  assert.equal(errors.length, 1)

  const errors2 = []
  const guard2 = createRouteGuard({ onError: (e) => errors2.push(e) })
  const evilReq = { method: 'POST', url: '/__lysmor-companion/config', socket: { remoteAddress: '127.0.0.1' }, get headers() { throw new Error('headers boom') } }
  let r2
  assert.doesNotThrow(() => { r2 = guard2.guard(evilReq) })
  assert.equal(r2.allow, false)
  assert.equal(r2.status, 403)
  assert.equal(errors2.length, 1)
})

// ── 2. 纯逻辑限流：令牌桶 ────────────────────────────────────────────────────

test('限流 S-39：默认 asr 桶容量 10 —— 连发 22 次必出现 429 RATE_LIMITED + retryAfterMs', () => {
  const guard = createRouteGuard({ now: () => 100000 })
  const results = []
  for (let i = 0; i < 22; i++) results.push(guard.guard(asrReq()))
  const allowed = results.filter((r) => r.allow === true)
  const limited = results.filter((r) => r.allow === false && r.status === 429)
  assert.equal(allowed.length, 10, '默认容量 10 次放行')
  assert.equal(limited.length, 12, '其余 12 次必须 429')
  assert.ok(limited.every((r) => r.code === 'RATE_LIMITED'))
  assert.ok(limited.every((r) => typeof r.retryAfterMs === 'number' && r.retryAfterMs > 0))
})

test('限流隔离：asr 耗尽不影响 tts/say 自身桶，也不影响其它路由/朗读队列/只读路由', () => {
  const guard = createRouteGuard({ now: () => 500000 })
  for (let i = 0; i < 12; i++) guard.guard(asrReq())
  assert.equal(guard.guard(asrReq()).status, 429, 'asr 已触发限流')
  assert.equal(guard.guard(ttsReq()).allow, true, 'tts 独立桶')
  assert.equal(guard.guard(sayReq()).allow, true, 'say 独立桶')
  assert.equal(guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/voice/queue' })).allow, true)
  assert.equal(guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/voice/timings' })).allow, true)
  assert.equal(guard.guard(reqOf({ method: 'POST', url: '/__lysmor-companion/voice/played' })).allow, true, '已播回报不受限')
  assert.equal(guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/sys/health' })).allow, true)
  // tts 与 say 各自容量 30
  for (let i = 1; i < 30; i++) assert.equal(guard.guard(ttsReq()).allow, true, 'tts 第 ' + (i + 1) + ' 次')
  assert.equal(guard.guard(ttsReq()).status, 429, 'tts 第 31 次 429')
  assert.equal(guard.guard(sayReq()).allow, true, 'tts 限流不影响 say')
})

test('限流补桶：注入 now 前进后令牌按 refillPerMin 恢复；retryAfterMs 随时间收敛', () => {
  let t = 1000000
  const guard = createRouteGuard({ now: () => t, limits: { asr: { capacity: 2, refillPerMin: 60 } } })
  assert.equal(guard.guard(asrReq()).allow, true)
  assert.equal(guard.guard(asrReq()).allow, true)
  const denied = guard.guard(asrReq())
  assert.equal(denied.status, 429)
  assert.ok(denied.retryAfterMs > 0 && denied.retryAfterMs <= 1000, '1 令牌/秒，retryAfterMs≈1000：' + denied.retryAfterMs)
  t += 500
  const still = guard.guard(asrReq())
  assert.equal(still.status, 429, '半秒不够回 1 个')
  assert.ok(still.retryAfterMs <= denied.retryAfterMs)
  t += 600
  assert.equal(guard.guard(asrReq()).allow, true, '前进 1.1s 恢复 1 个令牌')
  assert.equal(guard.guard(asrReq()).status, 429, '恢复的 1 个已被消费')
})

test('限流可配置 limits：覆盖单个桶容量/补充速率，不影响其它桶默认值', () => {
  const guard = createRouteGuard({ now: () => 777000, limits: { asr: { capacity: 1, refillPerMin: 1 } } })
  assert.equal(guard.guard(asrReq()).allow, true)
  const d = guard.guard(asrReq())
  assert.equal(d.status, 429)
  assert.ok(d.retryAfterMs >= 59000 && d.retryAfterMs <= 60000, '1/min 回 1 个≈60s：' + d.retryAfterMs)
  assert.equal(guard.guard(ttsReq()).allow, true, '未覆盖的 tts 桶仍用默认容量 30')
})

// ── 3. 路由级：真 apply src/index.js ─────────────────────────────────────────

let loadSeq = 0
function makeRes() {
  const res = {
    status: 0, headers: {}, chunks: [], ended: false,
    writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}); return res },
    setHeader(k, v) { res.headers[String(k).toLowerCase()] = v },
    write(chunk) { res.chunks.push(Buffer.from(chunk)); return true },
    end(chunk) { if (chunk !== undefined) res.chunks.push(Buffer.from(chunk)); res.ended = true; return res },
    get body() { return Buffer.concat(res.chunks).toString('utf8') },
    get json() { try { return JSON.parse(res.body) } catch { return null } },
  }
  return res
}
function makeReq(url, { method = 'GET', body = null, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const req = new EventEmitter()
  req.url = url
  req.method = method
  req.headers = Object.assign({ host: '127.0.0.1' }, headers)
  req.socket = { remoteAddress }
  req.destroy = () => {}
  if (method !== 'GET') {
    const payload = body === null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
    setImmediate(() => {
      if (payload) req.emit('data', Buffer.from(payload, 'utf8'))
      req.emit('end')
    })
  }
  return req
}
async function callRoute(h, url, opts = {}) {
  const pathOnly = String(url).split('?')[0]
  const def = h.rec.routes.find((r) => r.kind === 'exact' && r.path === pathOnly)
  if (!def) throw new Error('route not registered: ' + pathOnly)
  const res = makeRes()
  await def.handler(makeReq(url, opts), res)
  return res
}
const refuseFetch = async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }

async function withPlugin(fn, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-guard-rt-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const cfg = Object.assign({}, opts.config || {})
  cfg.bridge = Object.assign({ port: 1, fishRuntimeDir: fishRuntime }, cfg.bridge || {})
  const cfgText = JSON.stringify(cfg)
  fs.writeFileSync(path.join(dir, 'config.json'), cfgText, 'utf8')
  let prevCfg = null
  try { prevCfg = fs.readFileSync(TEST_CONFIG_PATH, 'utf8') } catch { prevCfg = null }
  try { fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true }); fs.writeFileSync(TEST_CONFIG_PATH, cfgText, 'utf8') } catch {}
  const sid = 'auth-guard-sid'
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ [sid]: { bound: true, rational: false } }), 'utf8')
  const prev = {
    dir: process.env.LYSMOR_COMPANION_DIR,
    hooks: process.env.LYSMOR_TEST_HOOKS,
    port: process.env.FISH_STANDALONE_PORT,
    noDefault: process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES,
    token: process.env.LYSMOR_COMPANION_TOKEN,
    memoryDb: process.env.LYSMOR_MEMORY_DB,
    startupDelay: process.env.LYSMOR_STARTUP_CHECK_DELAY_MS,
    retryBase: process.env.LYSMOR_HEALTH_RETRY_BASE_MS,
    retryMaxDelay: process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS,
    retryMaxAttempts: process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS,
    fetch: globalThis.fetch,
  }
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  process.env.FISH_STANDALONE_PORT = '1'
  process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = '1'
  process.env.LYSMOR_MEMORY_DB = path.join(dir, 'no-such-livingmemory.db')
  process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = '60000'
  process.env.LYSMOR_HEALTH_RETRY_BASE_MS = '60000'
  process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS = '60000'
  process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS = '1'
  if (opts.token !== undefined) process.env.LYSMOR_COMPANION_TOKEN = opts.token
  else delete process.env.LYSMOR_COMPANION_TOKEN
  if (opts.fetchStub) globalThis.fetch = opts.fetchStub
  const h = opts.ctxFactory ? opts.ctxFactory() : makeFakeCtx({})
  let mod = null
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?m44b-guard=' + (++loadSeq) + '-' + encodeURIComponent(dir))
    await mod.apply(h.ctx)
    await fn({ h, dir, sid, mod })
  } finally {
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = prev.fetch
    if (prev.dir === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prev.dir
    if (prev.hooks === undefined) delete process.env.LYSMOR_TEST_HOOKS; else process.env.LYSMOR_TEST_HOOKS = prev.hooks
    if (prev.port === undefined) delete process.env.FISH_STANDALONE_PORT; else process.env.FISH_STANDALONE_PORT = prev.port
    if (prev.noDefault === undefined) delete process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES; else process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = prev.noDefault
    if (prev.token === undefined) delete process.env.LYSMOR_COMPANION_TOKEN; else process.env.LYSMOR_COMPANION_TOKEN = prev.token
    if (prev.memoryDb === undefined) delete process.env.LYSMOR_MEMORY_DB; else process.env.LYSMOR_MEMORY_DB = prev.memoryDb
    if (prev.startupDelay === undefined) delete process.env.LYSMOR_STARTUP_CHECK_DELAY_MS; else process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = prev.startupDelay
    if (prev.retryBase === undefined) delete process.env.LYSMOR_HEALTH_RETRY_BASE_MS; else process.env.LYSMOR_HEALTH_RETRY_BASE_MS = prev.retryBase
    if (prev.retryMaxDelay === undefined) delete process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS; else process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS = prev.retryMaxDelay
    if (prev.retryMaxAttempts === undefined) delete process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS; else process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS = prev.retryMaxAttempts
    try {
      if (prevCfg === null) fs.rmSync(TEST_CONFIG_PATH, { force: true })
      else { fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true }); fs.writeFileSync(TEST_CONFIG_PATH, prevCfg, 'utf8') }
    } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

test('路由级：非回环写请求（fake req socket.remoteAddress=10.1.2.3）→ 401/403；回环同请求 200', async () => {
  await withPlugin(async ({ h, sid }) => {
    const remote = await callRoute(h, '/__lysmor-companion/rational', { method: 'POST', remoteAddress: '10.1.2.3', body: { session: sid, rational: true } })
    assert.ok([401, 403].includes(remote.status), '非回环写必须 401/403，实际 ' + remote.status)
    assert.equal(remote.json.ok, false)
    assert.ok(remote.json.code, '拒绝响应应带 code')
    const loop = await callRoute(h, '/__lysmor-companion/rational', { method: 'POST', remoteAddress: '127.0.0.1', body: { session: sid, rational: true } })
    assert.equal(loop.status, 200, '回环无 Origin 写应兼容通过')
    assert.equal(loop.json.ok, true)
  }, { fetchStub: refuseFetch })
})

test('路由级负控：变异去掉中间件（src 副本 middleware 恒 allow）→ 同一非回环写请求变成 200（证明鉴权测试能红）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-mut-'))
  const copySrc = path.join(dir, 'src')
  fs.cpSync(SRC, copySrc, { recursive: true })
  fs.writeFileSync(path.join(copySrc, 'host', 'middleware.js'), [
    'export function createRouteGuard() { return { guard() { return { allow: true } } } }',
    'export function defaultIsLoopback() { return true }',
    'export const DEFAULT_LIMITS = {}',
    'export const RATE_ROUTES = {}',
    '',
  ].join(String.fromCharCode(10)), 'utf8')
  const cfgText = JSON.stringify({ bridge: { port: 1, fishRuntimeDir: path.join(dir, 'fish_runtime') } })
  fs.mkdirSync(path.join(dir, 'fish_runtime'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), cfgText, 'utf8')
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const prevFetch = globalThis.fetch
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  globalThis.fetch = refuseFetch
  const h = makeFakeCtx({})
  let mod = null
  try {
    mod = await import(pathToFileURL(path.join(copySrc, 'index.js')).href + '?mut=' + Date.now())
    await mod.apply(h.ctx)
    const res = await callRoute(h, '/__lysmor-companion/rational', { method: 'POST', remoteAddress: '10.1.2.3', body: { session: 'mut', rational: true } })
    assert.equal(res.status, 200, '去掉中间件后同一非回环写请求必须成功（负控变红：401/403 断言会失败）')
    assert.equal(res.json.ok, true)
  } finally {
    try { h.dispose() } catch {}
    globalThis.fetch = prevFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS; else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

test('路由级 LLM 代理：保留 Bearer 门禁 + 用途白名单 dialogue/chat/reply → 403；summary 进入服务检查', async () => {
  await withPlugin(async ({ h }) => {
    const url = '/__lysmor-companion/llm/v1/chat/completions'
    const auth = { authorization: 'Bearer dsh-host-local', 'content-type': 'application/json' }
    const call = (body, headers = auth) => callRoute(h, url, { method: 'POST', headers, body })
    for (const purpose of ['dialogue', 'chat', 'reply']) {
      const r = await call({ purpose, messages: [{ role: 'user', content: 'hi' }] })
      assert.equal(r.status, 403, purpose + ' 必须 403')
      const j = r.json
      assert.ok(j && j.error && /purpose|非对话|只允许/i.test(String(j.error.message || '')), '错误应说明用途：' + JSON.stringify(j))
    }
    const noBearer = await call({ purpose: 'summary', messages: [{ role: 'user', content: 'hi' }] }, { 'content-type': 'application/json' })
    assert.equal(noBearer.status, 403, '缺 Bearer 仍 403（既有门禁保留）')
    const summary = await call({ purpose: 'summary', messages: [{ role: 'user', content: 'hi' }] })
    assert.equal(summary.status, 503, 'summary 不在禁单，继续走到 llm 服务检查（测试宿主无 llm → 503）')
    const rejected = h.ctx.__lysmorTest?.cache?.llmProxy?.rejected
    assert.ok(rejected >= 3, 'dialogue/chat/reply 必须计入 rejected')
  }, { fetchStub: refuseFetch })
})

test('路由级 config GET 脱敏：apiKey/token 输出 ***，响应体不含明文；POST 回写 *** 不覆盖真实密钥', async () => {
  const secrets = {
    voiceKey: 'sk-voice-SECRET-abc123',
    bridgeToken: 'bridge-SECRET-token-xyz',
    customKey: 'sk-custom-SECRET-999',
  }
  const cfg = {
    voice: { enabled: true, apiKey: secrets.voiceKey },
    bridge: { token: secrets.bridgeToken },
    model: { custom: { apiKey: secrets.customKey, baseUrl: 'http://127.0.0.1:1/v1', model: 'm' } },
  }
  await withPlugin(async ({ h }) => {
    const g = await callRoute(h, '/__lysmor-companion/config', { method: 'GET' })
    assert.equal(g.status, 200)
    const raw = g.body
    assert.ok(!raw.includes(secrets.voiceKey), 'GET /config 不得泄露 voice.apiKey')
    assert.ok(!raw.includes(secrets.bridgeToken), 'GET /config 不得泄露 bridge.token')
    assert.ok(!raw.includes(secrets.customKey), 'GET /config 不得泄露 model.custom.apiKey')
    const j = g.json
    assert.equal(j.config.voice.apiKey, '***')
    assert.equal(j.config.bridge.token, '***')
    assert.equal(j.config.model.custom.apiKey, '***')
    const items = (j.meta.sections || []).flatMap((s) => s.items || [])
    const voiceItem = items.find((it) => it.key === 'voice.apiKey')
    const tokenItem = items.find((it) => it.key === 'bridge.token')
    assert.equal(voiceItem && voiceItem.value, '***', 'meta 中 voice.apiKey 也要脱敏')
    assert.equal(tokenItem && tokenItem.value, '***', 'meta 中 bridge.token 也要脱敏')
    assert.ok(!JSON.stringify(j.meta).includes(secrets.voiceKey))
    assert.ok(!JSON.stringify(j.meta).includes(secrets.bridgeToken))
    // 写回：客户端拿到 *** 后改其它字段并提交；真实密钥不得被 *** 覆盖
    const p = await callRoute(h, '/__lysmor-companion/config', {
      method: 'POST',
      body: { config: { voice: { apiKey: '***' }, bridge: { token: '***' }, model: { maxTokens: 640, custom: { apiKey: '***' } } } },
    })
    assert.equal(p.status, 200)
    assert.equal(p.json.config.voice.apiKey, '***', 'POST 响应也应脱敏')
    assert.equal(p.json.config.bridge.token, '***')
    const onDisk = JSON.parse(fs.readFileSync(TEST_CONFIG_PATH, 'utf8'))
    assert.equal(onDisk.voice.apiKey, secrets.voiceKey, '写回 *** 时必须保留原 voice.apiKey')
    assert.equal(onDisk.bridge.token, secrets.bridgeToken, '写回 *** 时必须保留原 bridge.token')
    assert.equal(onDisk.model.custom.apiKey, secrets.customKey, '写回 *** 时必须保留原 model.custom.apiKey')
    assert.equal(onDisk.model.maxTokens, 640, '其它配置字段正常写入')
  }, { config: cfg, fetchStub: refuseFetch })
})

test('路由级限流 S-39：连发 22 次 /voice/asr 必有 429，且 /voice/queue 朗读队列仍 200', async () => {
  await withPlugin(async ({ h }) => {
    const statuses = []
    let first429 = null
    for (let i = 0; i < 22; i++) {
      const r = await callRoute(h, '/__lysmor-companion/voice/asr', { method: 'POST', body: 'RIFFfake', headers: { 'content-type': 'audio/wav' } })
      statuses.push(r.status)
      if (r.status === 429 && !first429) first429 = r
    }
    assert.ok(statuses.includes(429), '22 次中必须有 429，实际 ' + JSON.stringify(statuses))
    assert.ok(first429.json && first429.json.ok === false && first429.json.code === 'RATE_LIMITED', '429 响应体：' + first429.body)
    assert.ok(typeof first429.json.retryAfterMs === 'number' && first429.json.retryAfterMs > 0)
    assert.ok(statuses.slice(0, 10).every((s) => s !== 429), '容量 10 内不得 429：' + JSON.stringify(statuses.slice(0, 12)))
    const q = await callRoute(h, '/__lysmor-companion/voice/queue', { method: 'GET' })
    assert.equal(q.status, 200, 'asr 限流不得影响朗读队列/播放/只读路由')
    assert.equal(q.json.ok, true)
  }, { fetchStub: refuseFetch })
})

// ── 4. 返修补齐（M2 全方法 Origin / WS、M4 默认限流口径、M1 未知密钥键脱敏）──────────────

test('guard M2：所有方法校验 Origin —— 回环 GET/HEAD/Upgrade 跨源 → 403；同源 GET 允许；有效 token 不能绕过跨源', () => {
  const guard = createRouteGuard({ token: 'tk-123' })
  const evil = { host: '127.0.0.1:59999', origin: 'http://evil.example' }
  for (const method of ['GET', 'HEAD']) {
    const r = guard.guard(reqOf({ method, url: '/__lysmor-companion/sys/health', headers: evil }))
    assert.equal(r.allow, false, method + ' 跨源必须拒绝')
    assert.equal(r.status, 403)
    assert.equal(r.code, 'CROSS_ORIGIN')
  }
  // WS Upgrade 也是 GET + Origin：同样被插件守卫拒绝
  const ws = guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/ws/video', headers: Object.assign({ upgrade: 'websocket' }, evil) }))
  assert.equal(ws.allow, false)
  assert.equal(ws.status, 403)
  assert.equal(ws.code, 'CROSS_ORIGIN')
  // 非回环 + 有效 token 仍不能绕过跨源 Origin
  const remoteToken = guard.guard(nonLoop({ method: 'GET', headers: Object.assign({ authorization: 'Bearer tk-123' }, evil) }))
  assert.equal(remoteToken.allow, false)
  assert.equal(remoteToken.status, 403)
  // Origin: null（沙箱 iframe / opaque origin）一律拒
  const nullOrigin = guard.guard(reqOf({ method: 'GET', headers: { host: '127.0.0.1:59999', origin: 'null' } }))
  assert.equal(nullOrigin.allow, false)
  assert.equal(nullOrigin.status, 403)
  // 同源 Origin / sec-fetch-site: same-origin 的回环 GET 允许；cross-site GET 拒
  assert.equal(guard.guard(reqOf({ method: 'GET', headers: { host: '127.0.0.1:59999', origin: 'http://127.0.0.1:59999' } })).allow, true)
  assert.equal(guard.guard(reqOf({ method: 'GET', headers: { 'sec-fetch-site': 'same-origin' } })).allow, true)
  const crossSiteGet = guard.guard(reqOf({ method: 'GET', headers: { 'sec-fetch-site': 'cross-site' } }))
  assert.equal(crossSiteGet.allow, false)
  assert.equal(crossSiteGet.status, 403)
  // 无 Origin 的回环 Upgrade 仍允许；非回环 Upgrade 有效 token 允许
  assert.equal(guard.guard(reqOf({ method: 'GET', url: '/__lysmor-companion/ws/video', headers: { upgrade: 'websocket' } })).allow, true)
  assert.equal(guard.guard(nonLoop({ method: 'GET', url: '/__lysmor-companion/ws/video', headers: { upgrade: 'websocket', authorization: 'Bearer tk-123' } })).allow, true)
})

test('限流默认口径 M4：asr 容量 10 补充 10/min；tts/say 容量 30 补充 30/min（retryAfterMs 对应补 1 个令牌）', () => {
  const g1 = createRouteGuard({ now: () => 100000 })
  for (let i = 0; i < 10; i++) assert.equal(g1.guard(asrReq()).allow, true)
  const d1 = g1.guard(asrReq())
  assert.equal(d1.status, 429)
  assert.ok(d1.retryAfterMs >= 5900 && d1.retryAfterMs <= 6000, 'asr 10/min 补 1 个≈6000ms：' + d1.retryAfterMs)
  const g2 = createRouteGuard({ now: () => 200000 })
  for (let i = 0; i < 30; i++) assert.equal(g2.guard(ttsReq()).allow, true)
  const d2 = g2.guard(ttsReq())
  assert.equal(d2.status, 429)
  assert.ok(d2.retryAfterMs >= 1900 && d2.retryAfterMs <= 2000, 'tts 30/min 补 1 个≈2000ms：' + d2.retryAfterMs)
  const g3 = createRouteGuard({ now: () => 300000 })
  for (let i = 0; i < 30; i++) assert.equal(g3.guard(sayReq()).allow, true)
  const d3 = g3.guard(sayReq())
  assert.equal(d3.status, 429)
  assert.ok(d3.retryAfterMs >= 1900 && d3.retryAfterMs <= 2000, 'say 30/min 补 1 个≈2000ms：' + d3.retryAfterMs)
})

test('限流 M5-F4：preview 独立桶 30/min（query preview=1 或 header x-lysmor-asr-kind:preview），不挤占 final 10/min', () => {
  const g = createRouteGuard({ now: () => 500000 })
  const prevQ = () => reqOf({ method: 'POST', url: '/__lysmor-companion/voice/asr?preview=1' })
  const prevH = () => reqOf({ method: 'POST', url: '/__lysmor-companion/voice/asr', headers: { 'x-lysmor-asr-kind': 'preview' } })
  for (let i = 0; i < 15; i++) assert.equal(g.guard(prevQ()).allow, true, 'query preview #' + i)
  for (let i = 0; i < 15; i++) assert.equal(g.guard(prevH()).allow, true, 'header preview #' + i)
  const over = g.guard(prevQ())
  assert.equal(over.status, 429)
  assert.equal(over.code, 'RATE_LIMITED')
  assert.ok(over.retryAfterMs >= 1900 && over.retryAfterMs <= 2000, 'preview 30/min 补 1 个≈2000ms：' + over.retryAfterMs)
  // preview 桶耗尽不得消耗 final 桶：final 仍完整 10 次，第 11 次 429
  for (let i = 0; i < 10; i++) assert.equal(g.guard(asrReq()).allow, true, 'final #' + i)
  const finalOver = g.guard(asrReq())
  assert.equal(finalOver.status, 429)
  assert.ok(finalOver.retryAfterMs >= 5900 && finalOver.retryAfterMs <= 6000, 'final 10/min 补 1 个≈6000ms：' + finalOver.retryAfterMs)
  // preview=0 / kind=final 仍走 final 桶（此时已耗尽）
  assert.equal(g.guard(reqOf({ method: 'POST', url: '/__lysmor-companion/voice/asr?preview=0' })).status, 429)
  assert.equal(g.guard(reqOf({ method: 'POST', url: '/__lysmor-companion/voice/asr', headers: { 'x-lysmor-asr-kind': 'final' } })).status, 429)
  // 独立的 guard 上：20 次 final 仍必 429（S-39 口径不回退）
  const g2 = createRouteGuard({ now: () => 600000 })
  let first429 = -1
  for (let i = 0; i < 20; i++) { const r = g2.guard(asrReq()); if (!r.allow && first429 < 0) first429 = i }
  assert.equal(first429, 10, 'S-39：final 第 11 次（下标 10）起 429')
})

test('路由级 M2：回环 GET /config 带跨源 Origin → 403；同源 GET 200；非回环 GET 带 token+跨源仍 403', async () => {
  await withPlugin(async ({ h }) => {
    const evil = await callRoute(h, '/__lysmor-companion/config', { method: 'GET', remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:59999', origin: 'http://evil.example' } })
    assert.equal(evil.status, 403, '回环 GET 跨源 Origin 必须 403，实际 ' + evil.status)
    assert.equal(evil.json.ok, false)
    assert.equal(evil.json.code, 'CROSS_ORIGIN')
    const same = await callRoute(h, '/__lysmor-companion/config', { method: 'GET', remoteAddress: '127.0.0.1', headers: { host: '127.0.0.1:59999', origin: 'http://127.0.0.1:59999' } })
    assert.equal(same.status, 200, '同源 Origin GET 允许')
    const remote = await callRoute(h, '/__lysmor-companion/config', { method: 'GET', remoteAddress: '10.1.2.3', headers: { host: '127.0.0.1:59999', origin: 'http://evil.example', authorization: 'Bearer tk-123' } })
    assert.equal(remote.status, 403, '有效 token 也不能绕过跨源 GET')
  }, { token: 'tk-123', fetchStub: refuseFetch })
})

function makeUpgradeCtx() {
  const rec = { routes: [], upgrades: [], disposers: [], sections: [], commands: [], tools: [] }
  const effect = (cb, label) => {
    let d
    try { d = cb() } catch (e) { /* ignore */ }
    if (typeof d === 'function') rec.disposers.push(d)
    return () => { if (typeof d === 'function') d() }
  }
  const webCtx = {
    effect,
    webServer: {
      register(def) { rec.routes.push(def); return () => {} },
      registerUpgrade(def) { rec.upgrades.push(def); return () => {} },
    },
  }
  const ctx = {
    __lysmorTestHooks: true,
    console: { info() {}, warn() {}, error() {}, debug() {}, log() {} },
    logger: { info() {}, warn() {}, error() {} },
    systemPrompt: { section(def) { rec.sections.push(def); return () => {} } },
    commands: { register(def) { rec.commands.push(def); return () => {} } },
    tools: { register(def) { rec.tools.push(def); return () => {} } },
    effect,
    inject(names, fn) {
      if (names.includes('webServer')) fn(webCtx)
      if (names.includes('sidebarRight')) fn({ sidebarRight: { openTab() {} } })
    },
    get() { return null },
    connection: undefined,
    llm: null,
  }
  return {
    ctx, rec,
    dispose() { for (const d of rec.disposers.reverse()) { try { d() } catch {} } ; rec.disposers.length = 0 },
  }
}

test('路由级 M2 WS Upgrade：回环带跨源 Origin → 403；非回环无 token → 403；非回环有效 token 放行进入代理', async () => {
  await withPlugin(async ({ h }) => {
    const up = h.rec.upgrades.find((u) => u.path === '/__lysmor-companion/ws/video')
    assert.ok(up && typeof up.handler === 'function', '应注册 ws/video upgrade handler')
    const makeSocket = () => ({ written: [], destroyed: false, write(s) { this.written.push(String(s)) }, destroy() { this.destroyed = true }, on() {}, pipe() {} })
    const callUpgrade = (headers, remoteAddress) => {
      const socket = makeSocket()
      const req = { method: 'GET', url: '/__lysmor-companion/ws/video', headers: Object.assign({ host: '127.0.0.1', upgrade: 'websocket' }, headers), socket: { remoteAddress } }
      up.handler(req, socket, Buffer.alloc(0))
      return socket
    }
    const evil = callUpgrade({ origin: 'http://evil.example' }, '127.0.0.1')
    assert.ok(evil.written.some((x) => /403/.test(x)), '回环跨源 Upgrade 必须被插件守卫 403：' + JSON.stringify(evil.written))
    assert.equal(evil.destroyed, true)
    const remote = callUpgrade({}, '10.1.2.3')
    assert.ok(remote.written.some((x) => /403/.test(x)), '非回环无 token Upgrade 必须 403')
    assert.equal(remote.destroyed, true)
    const allowedSocket = callUpgrade({ 'x-lysmor-token': 'tk-123', origin: 'http://127.0.0.1' }, '10.1.2.3')
    await new Promise((r) => setTimeout(r, 30))
    assert.ok(!allowedSocket.written.some((x) => /403/.test(x)), '有效 token 的同源 Upgrade 不应被守卫 403：' + JSON.stringify(allowedSocket.written))
  }, { token: 'tk-123', fetchStub: refuseFetch, config: { panels: { video: 1 } }, ctxFactory: makeUpgradeCtx })
})

test('路由级 config M1：secretKey/privateKey/嵌套对象/数组脱敏为 ***（保留结构且响应无明文）；POST *** 还原旧值并接受新增键', async () => {
  const secrets = {
    secretKey: 'sk-secretKey-PLAIN-1',
    privateKey: 'PRIVATE-KEY-PLAIN-2',
    password: 'pw-PLAIN-3',
    tokenList: ['tok-PLAIN-4', 'tok-PLAIN-5'],
    apiKey: 'sk-api-PLAIN-6',
    bridgeToken: 'bridge-PLAIN-7',
    nestedSecret: 'nested-PLAIN-8',
  }
  const cfg = {
    voice: { enabled: true, apiKey: secrets.apiKey },
    bridge: { token: secrets.bridgeToken },
    vendor: {
      secretKey: secrets.secretKey,
      privateKey: secrets.privateKey,
      credentials: { user: 'alice', password: secrets.password },
      tokenList: secrets.tokenList.slice(),
      label: 'visible-label',
      nested: { secretKey: secrets.nestedSecret, keepNumber: 42, keepBool: true },
    },
  }
  await withPlugin(async ({ h }) => {
    const g = await callRoute(h, '/__lysmor-companion/config', { method: 'GET' })
    assert.equal(g.status, 200)
    const raw = g.body
    for (const [name, val] of Object.entries(secrets)) {
      const list = Array.isArray(val) ? val : [val]
      for (const s of list) assert.ok(!raw.includes(s), 'GET /config 不得泄露 ' + name + ' 明文')
    }
    const j = g.json
    assert.equal(j.config.voice.apiKey, '***')
    assert.equal(j.config.bridge.token, '***')
    assert.equal(j.config.vendor.secretKey, '***', 'secretKey 必须脱敏')
    assert.equal(j.config.vendor.privateKey, '***', 'privateKey 必须脱敏')
    assert.deepEqual(j.config.vendor.credentials, { user: '***', password: '***' }, '敏感键下嵌套对象保留结构、字符串叶子遮罩')
    assert.deepEqual(j.config.vendor.tokenList, ['***', '***'], '敏感键下数组叶子遮罩且保留数组结构')
    assert.equal(j.config.vendor.nested.secretKey, '***')
    assert.equal(j.config.vendor.nested.keepNumber, 42, '非字符串值不变')
    assert.equal(j.config.vendor.nested.keepBool, true)
    assert.equal(j.config.vendor.label, 'visible-label', '非敏感字段原样返回')
    // POST：回传 *** + 修改兄弟/新增键；旧密钥必须保留，新增键要生效，字面 *** 不得落盘。
    const p = await callRoute(h, '/__lysmor-companion/config', {
      method: 'POST',
      body: { config: { vendor: {
        secretKey: '***', privateKey: '***',
        credentials: { user: '***', password: '***' },
        tokenList: ['***', '***'],
        label: 'changed-label', newField: 'new-value', newSecretKey: '***',
        nested: { secretKey: '***', keepNumber: 43, added: 'added-value' },
      } } },
    })
    assert.equal(p.status, 200)
    for (const [name, val] of Object.entries(secrets)) {
      const list = Array.isArray(val) ? val : [val]
      for (const s of list) assert.ok(!p.body.includes(s), 'POST 响应也不得回显 ' + name + ' 明文')
    }
    assert.equal(p.json.config.vendor.secretKey, '***')
    assert.equal(p.json.config.vendor.privateKey, '***')
    const onDisk = JSON.parse(fs.readFileSync(TEST_CONFIG_PATH, 'utf8'))
    assert.equal(onDisk.vendor.secretKey, secrets.secretKey, 'secretKey *** 必须还原真实值')
    assert.equal(onDisk.vendor.privateKey, secrets.privateKey, 'privateKey *** 必须还原真实值')
    assert.equal(onDisk.vendor.credentials.user, 'alice')
    assert.equal(onDisk.vendor.credentials.password, secrets.password)
    assert.deepEqual(onDisk.vendor.tokenList, secrets.tokenList, '数组 *** 逐项还原')
    assert.equal(onDisk.vendor.label, 'changed-label', '非敏感字段正常写入')
    assert.equal(onDisk.vendor.newField, 'new-value', '同一对象下新增普通键生效')
    assert.ok(!Object.prototype.hasOwnProperty.call(onDisk.vendor, 'newSecretKey'), '无旧值的新敏感键回传 *** 应丢弃，不写坏')
    assert.equal(onDisk.vendor.nested.secretKey, secrets.nestedSecret)
    assert.equal(onDisk.vendor.nested.keepNumber, 43)
    assert.equal(onDisk.vendor.nested.added, 'added-value')
    assert.ok(!JSON.stringify(onDisk.vendor).includes('***'), '磁盘配置不得出现字面 ***')
  }, { config: cfg, fetchStub: refuseFetch })
})
