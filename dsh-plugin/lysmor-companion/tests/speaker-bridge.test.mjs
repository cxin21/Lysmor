/** M7 Stage 3：本地声纹 provider 桥（HTTP 侧车契约）测试。
 * 1) 真 apply + 路由 handler：/voice/speaker/probe 代理、校验、超时、配置降级、/voice/status 与 /config 脱敏。
 * 2) 客户端 VM：内置 probeSpeakerViaHttp / collectAddresseeEvidence 回退 / startVad 注入 probeUrl / barge gate HTTP provider。
 * 3) fake sidecar 用 Node http.createServer 监听 127.0.0.1 随机端口，测试结束关闭，避免 hang。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import http from 'node:http'
import zlib from 'node:zlib'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { loadClientBarge } from './helpers/client-inline.mjs'
const { createBargeMachine } = loadClientBarge()

const nodeFetch = globalThis.fetch.bind(globalThis)
const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const srcClient = path.join(SRC, 'client.js')
const loadSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speaker-bridge-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH
const clientSrc = fs.readFileSync(srcClient, 'utf8').replace(/\r\n/g, '\n')
const configSrc = fs.readFileSync(path.join(SRC, 'config.js'), 'utf8').replace(/\r\n/g, '\n')

const tick = () => new Promise((r) => setImmediate(r))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms) {
  const t0 = Date.now()
  const limit = ms || 600
  while (Date.now() - t0 < limit) {
    if (await fn()) return true
    await sleep(10)
  }
  return false
}

// ── fake sidecar ────────────────────────────────────────────────────────────

async function startSidecar(handler) {
  const requests = []
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let json = null
      try { json = JSON.parse(raw) } catch { /* not json */ }
      const rec = { method: req.method, url: req.url, headers: req.headers, raw, json, closed: false, aborted: false }
      requests.push(rec)
      req.on('aborted', () => { rec.aborted = true })
      res.on('close', () => { if (!res.writableEnded) rec.closed = true })
      res.on('error', () => { rec.aborted = true })
      try { handler(req, res, rec, json) } catch {
        try { res.statusCode = 500; res.end('handler-error') } catch { /* ignore */ }
      }
    })
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const origin = 'http://127.0.0.1:' + port
  return {
    origin, port, requests,
    url: origin + '/verify',
    close: () => new Promise((resolve) => {
      let done = false
      const finish = () => { if (done) return; done = true; resolve() }
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* ignore */ }
      for (const s of sockets) { try { s.destroy() } catch { /* ignore */ } }
      try { server.close(finish) } catch { finish() }
      setTimeout(finish, 300)
    }),
  }
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj)
  try {
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) })
    res.end(data)
  } catch { /* ignore */ }
}

function sendRaw(res, status, text, ctype) {
  try {
    res.writeHead(status, { 'content-type': ctype || 'text/plain', 'content-length': Buffer.byteLength(text) })
    res.end(text)
  } catch { /* ignore */ }
}

// 最小合法 16k mono 16-bit WAV
function wavB64(samples = 160) {
  const dataLen = samples * 2
  const buf = Buffer.alloc(44 + dataLen)
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(36 + dataLen, 4)
  buf.write('WAVE', 8, 'latin1')
  buf.write('fmt ', 12, 'latin1')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'latin1')
  buf.writeUInt32LE(dataLen, 40)
  return buf.toString('base64')
}
const VALID_WAV_B64 = wavB64(160)
const NL = String.fromCharCode(10)
const TAB = String.fromCharCode(9)
const CR = String.fromCharCode(13)
const NUL = String.fromCharCode(0)
const DEL = String.fromCharCode(127)
const BS = String.fromCharCode(92)
// S3-01：跨源/协议相对/反斜杠/C0 控制字符/DEL 等 probeUrl 绕过向量
const BAD_PROBE_URLS = [
  'https://evil.example/probe',
  '//evil.example/probe',
  'http://127.0.0.1/probe',
  '',
  '/',
  '/' + BS + 'evil.example',
  '/' + NL + '/evil.example/x',
  '/' + TAB + '/evil.example/x',
  '/' + CR + '/evil.example/x',
  '/' + TAB + BS + 'evil.example/x',
  '/' + CR + BS + 'evil.example/x',
  NL + '/x',
  '/x' + NL,
  '/' + NUL + 'x',
  '/' + DEL + 'x',
  '/x' + BS,
]

// ── plugin loader（真 apply + 真路由 handler；fetch 仅放行本机回环，便于真 HTTP 打 fake sidecar）──

function deepMergeInto(target, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return target
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) {
      deepMergeInto(target[k], v)
    } else {
      target[k] = v
    }
  }
  return target
}

async function withTempConfig(patch, fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'withTempConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const full = JSON.parse(JSON.stringify(cfgMod.DEFAULTS))
    full.model = Object.assign({}, full.model, { provider: '', model: '' })
    deepMergeInto(full, patch || {})
    fs.writeFileSync(resolved, JSON.stringify(full, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

let loadSeq = 0
async function loadPlugin(opts = {}) {
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speaker-bridge-state-'))
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(opts.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  const realFetch = oldFetch
  const fetchCalls = []
  globalThis.fetch = (url, init) => {
    const u = String(url)
    fetchCalls.push({ url: u, method: (init && init.method) || 'GET' })
    if (typeof opts.fetch === 'function') return opts.fetch(url, init, realFetch)
    if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::|\/|$)/.test(u)) return realFetch(url, init)
    return Promise.reject(new Error('blocked fetch in test: ' + u))
  }
  const h = makeFakeCtx({ services: opts.services || {} })
  const listeners = new Map()
  h.ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  h.ctx.emit = async (name, a, b) => { for (const fn of listeners.get(name) || []) { if (name === 'session/event') await fn(a, b); else await fn(a, async () => b || { kind: 'enter', messages: [] }) } }
  let mod = null
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?spkb=' + (++loadSeq) + '-' + encodeURIComponent(dir))
    await mod.apply(h.ctx)
  } catch (e) { cleanup(); throw e }
  return { h, dir, mod, cleanup, seam: h.ctx.__lysmorTest, fetchCalls }
}

function postProbe(h, body) {
  return h.call('/__lysmor-companion/voice/speaker/probe', { method: 'POST', body })
}
function validProbeBody(sid) { return { session: sid, audio: VALID_WAV_B64 } }

const HTTP_CFG = (sidecar, extra = {}) => ({
  addressee: {
    speaker: Object.assign({ provider: 'http', serviceUrl: sidecar.url, serviceToken: '', serviceTimeoutMs: 800 }, extra),
  },
})

// ── a/b/c：代理成功、上游失败、超时 ──────────────────────────────────────────

test('a provider=http：代理 POST 到 serviceUrl（Bearer token / {audio,sampleRate:16000}），接受 score 与 ownerScore', async () => {
  let n = 0
  const sidecar = await startSidecar((req, res) => {
    n += 1
    if (n === 1) sendJson(res, 200, { ok: true, score: 0.82 })
    else sendJson(res, 200, { ok: true, ownerScore: 0.33 })
  })
  try {
    const sid = 's-spk-a'
    await withTempConfig(HTTP_CFG(sidecar, { serviceToken: 'tok-secret' }), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        const r1 = await postProbe(env.h, validProbeBody(sid))
        assert.equal(r1.status, 200, r1.body)
        assert.deepEqual(r1.json, { ok: true, ownerScore: 0.82 })
        assert.equal(sidecar.requests.length, 1)
        const rec1 = sidecar.requests[0]
        assert.equal(rec1.method, 'POST')
        assert.equal(rec1.url, '/verify')
        assert.equal(rec1.headers.authorization, 'Bearer tok-secret', '必须携带 Bearer token')
        assert.ok(String(rec1.headers['content-type'] || '').includes('application/json'))
        assert.deepEqual(rec1.json, { audio: VALID_WAV_B64, sampleRate: 16000 }, '上游 body 必须为 {audio, sampleRate:16000}')
        assert.equal(r1.body.includes('tok-secret'), false, '响应不得回显 token')
        assert.equal(r1.body.includes(VALID_WAV_B64.slice(0, 32)), false, '响应不得回显 audio')
        const r2 = await postProbe(env.h, validProbeBody(sid))
        assert.equal(r2.status, 200, r2.body)
        assert.deepEqual(r2.json, { ok: true, ownerScore: 0.33 }, '必须接受 ownerScore 字段')
        assert.equal(sidecar.requests.length, 2)
        // 带 token 的第二次请求仍必须带 authorization 头；无 token 断言在下方独立用例。
        assert.equal(sidecar.requests[1].headers.authorization, 'Bearer tok-secret')
      } finally { env.cleanup() }
    })
    await withTempConfig(HTTP_CFG(sidecar, { serviceToken: '' }), async () => {
      const sid = 's-spk-a2'
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        const r = await postProbe(env.h, validProbeBody(sid))
        assert.equal(r.status, 200)
        assert.equal(sidecar.requests.length, 3)
        assert.equal(sidecar.requests[2].headers.authorization, undefined, '空 serviceToken 不得发送 authorization 头')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('b 上游 500/非 JSON/缺 score/越界/非法类型：一律 200 E_SPEAKER_UNAVAILABLE，不抛 500', async () => {
  const cases = [
    { name: '500', status: 500, body: JSON.stringify({ ok: true, score: 0.5 }), ctype: 'application/json' },
    { name: 'non-json', status: 200, body: 'not json at all', ctype: 'text/plain' },
    { name: 'missing score', status: 200, body: JSON.stringify({ ok: true }), ctype: 'application/json' },
    { name: 'score -0.1', status: 200, body: JSON.stringify({ ok: true, score: -0.1 }), ctype: 'application/json' },
    { name: 'score 1.1', status: 200, body: JSON.stringify({ ok: true, score: 1.1 }), ctype: 'application/json' },
    { name: 'score string x', status: 200, body: JSON.stringify({ ok: true, score: 'x' }), ctype: 'application/json' },
    { name: 'score null (NaN JSON)', status: 200, body: JSON.stringify({ ok: true, score: NaN }), ctype: 'application/json' },
    { name: 'score Infinity via 1e999', status: 200, body: '{"ok":true,"score":1e999}', ctype: 'application/json' },
    { name: 'ok false', status: 200, body: JSON.stringify({ ok: false, score: 0.9 }), ctype: 'application/json' },
    { name: 'array json', status: 200, body: '[1,2,3]', ctype: 'application/json' },
    { name: 'ownerScore out of range', status: 200, body: JSON.stringify({ ok: true, ownerScore: 2 }), ctype: 'application/json' },
    { name: 'empty body', status: 200, body: '', ctype: 'application/json' },
  ]
  let current = cases[0]
  const sidecar = await startSidecar((req, res) => sendRaw(res, current.status, current.body, current.ctype))
  try {
    const sid = 's-spk-b'
    await withTempConfig(HTTP_CFG(sidecar), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        for (const c of cases) {
          current = c
          const before = sidecar.requests.length
          const r = await postProbe(env.h, validProbeBody(sid))
          assert.equal(r.status, 200, c.name + '：端点必须 200 降级，实际 ' + r.status + ' ' + r.body)
          assert.deepEqual(r.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }, c.name)
          assert.equal(sidecar.requests.length, before + 1, c.name + '：应真实请求过上游一次')
        }
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('c 上游永不响应 + serviceTimeoutMs=100：约 100ms 返回 ok:false 且上游请求被 abort/关闭', async () => {
  const sidecar = await startSidecar(() => { /* 永不响应 */ })
  try {
    const sid = 's-spk-c'
    await withTempConfig(HTTP_CFG(sidecar, { serviceTimeoutMs: 100 }), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        const t0 = Date.now()
        const r = await postProbe(env.h, validProbeBody(sid))
        const elapsed = Date.now() - t0
        assert.equal(r.status, 200, r.body)
        assert.deepEqual(r.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' })
        assert.ok(elapsed >= 80 && elapsed < 500, '应在 serviceTimeoutMs 附近返回（实际 ' + elapsed + 'ms）')
        const rec = sidecar.requests[0]
        assert.ok(rec, '上游应收到请求')
        const closedOk = await waitFor(() => rec.aborted || rec.closed, 800)
        assert.equal(closedOk, true, '超时后上游连接必须被 abort/关闭')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

// ── d/e/f：配置降级、会话绑定、audio 校验 ─────────────────────────────────────

test('d provider=none / serviceUrl 非法 / enabled=false：200 E_SPEAKER_UNAVAILABLE 且不发起外部请求', async () => {
  const sidecar = await startSidecar((req, res) => sendJson(res, 200, { ok: true, score: 0.9 }))
  try {
    const sid = 's-spk-d'
    const patches = [
      ['provider none + serviceUrl', { addressee: { speaker: { provider: 'none', serviceUrl: sidecar.url } } }],
      ['serviceUrl 空', { addressee: { speaker: { provider: 'http', serviceUrl: '' } } }],
      ['serviceUrl ftp', { addressee: { speaker: { provider: 'http', serviceUrl: 'ftp://127.0.0.1:1/verify' } } }],
      ['serviceUrl 非 URL', { addressee: { speaker: { provider: 'http', serviceUrl: 'not a url' } } }],
      ['serviceUrl 带 user:pass', { addressee: { speaker: { provider: 'http', serviceUrl: 'http://user:pass@127.0.0.1:' + sidecar.port + '/verify' } } }],
      ['speaker.enabled=false', { addressee: { speaker: { provider: 'http', serviceUrl: sidecar.url, enabled: false } } }],
      ['addressee.enabled=false', { addressee: { enabled: false, speaker: { provider: 'http', serviceUrl: sidecar.url } } }],
    ]
    for (const [name, patch] of patches) {
      await withTempConfig(patch, async () => {
        const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
        try {
          const before = sidecar.requests.length
          const r = await postProbe(env.h, validProbeBody(sid))
          assert.equal(r.status, 200, name + '：' + r.body)
          assert.deepEqual(r.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }, name)
          assert.equal(sidecar.requests.length, before, name + '：不得发起外部请求')
          assert.equal(env.fetchCalls.some((c) => c.url.startsWith(sidecar.origin)), false, name + '：fetch 不得打到 sidecar')
        } finally { env.cleanup() }
      })
    }
  } finally { await sidecar.close() }
})

test('e 未绑定/缺失 session：503 E_NO_BIND 或 400，且不发起外部请求', async () => {
  const sidecar = await startSidecar((req, res) => sendJson(res, 200, { ok: true, score: 0.9 }))
  try {
    await withTempConfig(HTTP_CFG(sidecar), async () => {
      const env = await loadPlugin({ store: { 's-other': { bound: true, rational: false } } })
      try {
        const rUnbound = await postProbe(env.h, validProbeBody('s-not-bound'))
        assert.equal(rUnbound.status, 503, rUnbound.body)
        assert.deepEqual(rUnbound.json, { ok: false, error: 'E_NO_BIND' })
        const rMissing = await postProbe(env.h, { audio: VALID_WAV_B64 })
        assert.equal(rMissing.status, 400, rMissing.body)
        assert.equal(rMissing.json.ok, false)
        for (const bad of [{ session: '', audio: VALID_WAV_B64 }, { session: '   ', audio: VALID_WAV_B64 }, { session: 123, audio: VALID_WAV_B64 }, { session: null, audio: VALID_WAV_B64 }]) {
          const r = await postProbe(env.h, bad)
          assert.equal(r.status, 400, JSON.stringify(bad) + ' → ' + r.body)
          assert.equal(r.json.ok, false)
        }
        assert.equal(sidecar.requests.length, 0, '未绑定/缺 session 不得请求 sidecar')
        assert.equal(env.fetchCalls.some((c) => c.url.startsWith(sidecar.origin)), false)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('f audio 校验：缺失/非字符串/非法 base64/超长/超字节/非 WAV 头/超大 body → 400/413，不请求 sidecar', async () => {
  const sidecar = await startSidecar((req, res) => sendJson(res, 200, { ok: true, score: 0.9 }))
  try {
    const sid = 's-spk-f'
    await withTempConfig(HTTP_CFG(sidecar), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        const cases = [
          ['missing audio', { session: sid }, 400, 'E_AUDIO_INVALID'],
          ['audio number', { session: sid, audio: 123 }, 400, 'E_AUDIO_INVALID'],
          ['audio object', { session: sid, audio: { a: 1 } }, 400, 'E_AUDIO_INVALID'],
          ['audio array', { session: sid, audio: [VALID_WAV_B64] }, 400, 'E_AUDIO_INVALID'],
          ['audio empty', { session: sid, audio: '' }, 400, 'E_AUDIO_INVALID'],
          ['bad base64', { session: sid, audio: '!!!!' }, 400, 'E_AUDIO_INVALID'],
          ['bad base64 length', { session: sid, audio: 'AAA' }, 400, 'E_AUDIO_INVALID'],
          ['bad base64 padding', { session: sid, audio: 'A===' }, 400, 'E_AUDIO_INVALID'],
          ['non-wav bytes', { session: sid, audio: Buffer.from('not a wav file at all, plain text').toString('base64') }, 400, 'E_AUDIO_INVALID'],
          ['RIFF but not WAVE', { session: sid, audio: Buffer.from('RIFFxxxxNOPE1234').toString('base64') }, 400, 'E_AUDIO_INVALID'],
          ['audio chars > 3,000,000', { session: sid, audio: 'A'.repeat(3000001) }, 413, 'E_AUDIO_TOO_LARGE'],
          ['decoded bytes > 2,000,000', { session: sid, audio: Buffer.alloc(2000001, 0x41).toString('base64') }, 413, 'E_AUDIO_TOO_LARGE'],
        ]
        for (const [name, body, wantStatus, wantCode] of cases) {
          const r = await postProbe(env.h, body)
          assert.equal(r.status, wantStatus, name + '：期望 ' + wantStatus + '，实际 ' + r.status + ' ' + r.body)
          assert.equal(r.json.ok, false, name)
          assert.equal(r.json.code, wantCode, name)
          if (body.audio && typeof body.audio === 'string' && body.audio.length < 1000) assert.equal(r.body.includes(body.audio), false, name + '：不得回显 audio')
        }
        // 原始 JSON 非法 / 非对象
        const rBadJson = await env.h.call('/__lysmor-companion/voice/speaker/probe', { method: 'POST', body: '{bad json' })
        assert.equal(rBadJson.status, 400, rBadJson.body)
        assert.deepEqual(rBadJson.json, { ok: false, code: 'E_BAD_REQUEST' })
        const rArr = await postProbe(env.h, '[1,2,3]')
        assert.equal(rArr.status, 400, rArr.body)
        assert.equal(rArr.json.ok, false)
        // 超限 body（>4MB）→ 严格 413 E_BODY_TOO_LARGE，不崩
        const rBig = await env.h.call('/__lysmor-companion/voice/speaker/probe', { method: 'POST', body: 'x'.repeat(4 * 1024 * 1024 + 200) })
        assert.equal(rBig.status, 413, '超限 body 应 413，实际 ' + rBig.status + ' ' + rBig.body)
        assert.deepEqual(rBig.json, { ok: false, code: 'E_BODY_TOO_LARGE' })
        // 方法非 POST → 405
        const rGet = await env.h.call('/__lysmor-companion/voice/speaker/probe', { method: 'GET' })
        assert.equal(rGet.status, 405, rGet.body)
        assert.equal(sidecar.requests.length, 0, '所有非法请求都不得打到 sidecar')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

// ── g：/voice/status 与 /config 脱敏 ───────────────────────────────────────────

test('g /voice/status：下发 provider/probeUrl 且不泄漏 serviceUrl/serviceToken；/config 脱敏与写回 *** 保留真实 token', async () => {
  const sidecar = await startSidecar((req, res) => sendJson(res, 200, { ok: true, score: 0.5 }))
  try {
    // 1) http + serviceUrl + token：provider http、probeUrl 同源路径、保留 probeTimeoutMs/rejectThreshold；响应不含地址/token
    await withTempConfig({ addressee: { speaker: { provider: 'http', serviceUrl: sidecar.url, serviceToken: 'tok-secret', probeTimeoutMs: 40, rejectThreshold: 0.8, matchThreshold: 0.9 }, bargeGate: { enabled: false } } }, async () => {
      const env = await loadPlugin({ store: {} })
      try {
        const r = await env.h.call('/__lysmor-companion/voice/status', { method: 'GET' })
        assert.equal(r.status, 200, r.body)
        const sp = r.json.addressee.speaker
        assert.equal(sp.provider, 'http')
        assert.equal(sp.probeUrl, '/__lysmor-companion/voice/speaker/probe')
        assert.equal(sp.probeTimeoutMs, 40)
        assert.equal(sp.rejectThreshold, 0.8)
        assert.deepEqual(r.json.addressee.bargeGate, { enabled: false })
        const raw = JSON.stringify(r.json)
        assert.equal(raw.includes('tok-secret'), false, '不得泄漏 serviceToken')
        assert.equal(raw.includes(sidecar.origin), false, '不得泄漏 serviceUrl')
        assert.equal(/token|serviceUrl/i.test(raw), false, '/voice/status 不得出现 token/serviceUrl 字段')

        // GET /config：serviceToken 脱敏为 ***，真实值不泄漏
        const cfgRes = await env.h.call('/__lysmor-companion/config', { method: 'GET' })
        assert.equal(cfgRes.status, 200, cfgRes.body)
        assert.equal(cfgRes.json.config.addressee.speaker.serviceToken, '***')
        assert.equal(cfgRes.json.config.addressee.speaker.provider, 'http')
        assert.equal(cfgRes.body.includes('tok-secret'), false, 'GET /config 不得泄漏真实 serviceToken')
        assert.equal(JSON.stringify(cfgRes.json.meta || {}).includes('tok-secret'), false, 'meta 也不得泄漏真实 serviceToken')

        // POST /config 回传 ***：保留真实 token，不把 *** 落盘；同时其它字段可正常修改
        const postRes = await env.h.call('/__lysmor-companion/config', {
          method: 'POST',
          body: { applyFish: false, config: { addressee: { speaker: { serviceToken: '***', serviceTimeoutMs: 1200, probeTimeoutMs: 60 } } } },
        })
        assert.equal(postRes.status, 200, postRes.body)
        assert.equal(postRes.json.ok, true)
        assert.equal(postRes.json.config.addressee.speaker.serviceToken, '***', 'POST 响应也应脱敏')
        assert.equal(postRes.body.includes('tok-secret'), false)
        const onDisk = JSON.parse(fs.readFileSync(SHARED_CONFIG_PATH, 'utf8'))
        assert.equal(onDisk.addressee.speaker.serviceToken, 'tok-secret', 'POST 回传 *** 必须保留原 serviceToken')
        assert.equal(onDisk.addressee.speaker.serviceTimeoutMs, 1200, '同次提交的非敏感字段应生效')
        assert.equal(onDisk.addressee.speaker.probeTimeoutMs, 60)
        assert.equal(JSON.stringify(onDisk).includes('***'), false, '磁盘配置不得出现字面 ***')
      } finally { env.cleanup() }
    })

    // 2) provider none / serviceUrl 非法 / enabled=false → probeUrl ''
    const offCases = [
      ['provider none', { addressee: { speaker: { provider: 'none', serviceUrl: sidecar.url } } }, 'none'],
      ['serviceUrl ftp', { addressee: { speaker: { provider: 'http', serviceUrl: 'ftp://127.0.0.1:1/verify' } } }, 'http'],
      ['serviceUrl user:pass', { addressee: { speaker: { provider: 'http', serviceUrl: 'http://u:p@127.0.0.1:' + sidecar.port + '/verify' } } }, 'http'],
      ['speaker disabled', { addressee: { speaker: { provider: 'http', serviceUrl: sidecar.url, enabled: false } } }, 'http'],
      ['addressee disabled', { addressee: { enabled: false, speaker: { provider: 'http', serviceUrl: sidecar.url } } }, 'http'],
    ]
    for (const [name, patch, wantProvider] of offCases) {
      await withTempConfig(patch, async () => {
        const env = await loadPlugin({ store: {} })
        try {
          const r = await env.h.call('/__lysmor-companion/voice/status', { method: 'GET' })
          assert.equal(r.status, 200, name + '：' + r.body)
          assert.equal(r.json.addressee.speaker.provider, wantProvider, name + '：provider 应为 normalize 后的值')
          assert.equal(r.json.addressee.speaker.probeUrl, '', name + '：probeUrl 必须为空')
          const raw = JSON.stringify(r.json)
          assert.equal(raw.includes(sidecar.origin), false, name + '：不得泄漏 serviceUrl')
          assert.equal(/serviceUrl/i.test(raw), false, name + '：不得出现 serviceUrl 字段')
        } finally { env.cleanup() }
      })
    }
  } finally { await sidecar.close() }
})

// ── h：客户端 VM ──────────────────────────────────────────────────────────────

function sliceBetween(src, start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, 'client.js 缺少标记区段：' + start)
  return src.slice(i + start.length, j)
}
const pure = sliceBetween(clientSrc, '// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
const engine = sliceBetween(clientSrc, '// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
const evidenceHelpersStart = clientSrc.indexOf('function normalizeAddresseeEvidence(raw, base) {')
const evidenceHelpersEnd = clientSrc.indexOf('function createWorkletVadEngine(opts) {', evidenceHelpersStart)
assert.ok(evidenceHelpersStart >= 0 && evidenceHelpersEnd > evidenceHelpersStart, 'client.js 必须保留 addressee 证据 helper 区段')
const evidenceHelpers = clientSrc.slice(evidenceHelpersStart, evidenceHelpersEnd)

function makePureSandbox(overrides = {}) {
  const windowObj = overrides.window || {}
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, Uint16Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, isFinite, NaN, Infinity, TypeError, RangeError,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout: overrides.setTimeout || setTimeout,
    clearTimeout: overrides.clearTimeout || clearTimeout,
    fetch: overrides.fetch || (() => Promise.reject(new Error('no fetch'))),
    AbortController: overrides.AbortController !== undefined ? overrides.AbortController : AbortController,
    URL: overrides.URL !== undefined ? overrides.URL : URL,
    window: windowObj,
  }
  if (overrides.session !== undefined) sandbox.session = overrides.session
  if (overrides.location !== undefined) sandbox.location = overrides.location
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + evidenceHelpers + '\n;globalThis.__probeSpeakerViaHttp = probeSpeakerViaHttp;globalThis.__collectAddresseeEvidence = collectAddresseeEvidence;globalThis.__normalizeAddresseeEvidence = normalizeAddresseeEvidence;globalThis.__encodeWav = encodeWav;globalThis.__isValidSameOriginProbePath = isValidSameOriginProbePath;', sandbox)
  return { sandbox, window: windowObj, probe: sandbox.__probeSpeakerViaHttp, collect: sandbox.__collectAddresseeEvidence, norm: sandbox.__normalizeAddresseeEvidence, encodeWav: sandbox.__encodeWav }
}

test('h1 客户端 VM probeSpeakerViaHttp：POST 相对 probeUrl {session,audio base64 WAV}，成功归一 / 失败超时返回 null 不 throw', async () => {
  const calls = []
  const samples = new Float32Array(1600)
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 10) * 0.2
  const vmh = makePureSandbox({
    fetch: (url, init) => {
      calls.push({ url, init })
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.77 }) })
    },
  })
  const res = await vmh.probe('/__lysmor-companion/voice/speaker/probe', samples, 's-client', 150)
  assert.deepEqual(JSON.parse(JSON.stringify(res)), { ownerScore: 0.77, wakeWord: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, '/__lysmor-companion/voice/speaker/probe')
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  const body = JSON.parse(calls[0].init.body)
  assert.deepEqual(Object.keys(body).sort(), ['audio', 'session'])
  assert.equal(body.session, 's-client')
  assert.equal(body.audio, Buffer.from(vmh.encodeWav(samples, 16000)).toString('base64'), 'audio 必须是 encodeWav(samples,16000) 的 base64')
  const wav = Buffer.from(body.audio, 'base64')
  assert.equal(wav.toString('latin1', 0, 4), 'RIFF')
  assert.equal(wav.toString('latin1', 8, 12), 'WAVE')
  assert.equal(wav.readUInt32LE(24), 16000, 'WAV 采样率 16k')
  assert.ok(calls[0].init.signal, '应带 AbortController signal')

  // 边界 0 / 1 接受；非法/越界/失败/超时 → null，绝不 throw/reject
  const failResponses = [
    () => Promise.reject(new Error('net boom')),
    () => { throw new Error('sync boom') },
    () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }),
    () => Promise.resolve({ ok: true, json: () => { throw new Error('bad json sync') } }),
    () => Promise.resolve({ ok: true, json: () => Promise.reject(new Error('bad json async')) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: false, ownerScore: 0.9 }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve(null) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve([]) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: -0.1 }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 1.1 }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: '0.5' }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: null }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: NaN }) }),
    () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: Infinity }) }),
  ]
  for (let idx = 0; idx < failResponses.length; idx += 1) {
    let fetchCalls = 0
    const v = makePureSandbox({ fetch: (u, init) => { fetchCalls += 1; return failResponses[idx]() } })
    const r = await v.probe('/__lysmor-companion/voice/speaker/probe', samples, 's-client', 150)
    assert.equal(r, null, '失败场景 #' + idx + ' 应返回 null')
    assert.equal(fetchCalls, 1, '失败场景 #' + idx + ' 应尝试 fetch 一次')
  }
  // 边界分数接受
  for (const sc of [0, 1]) {
    const v = makePureSandbox({ fetch: () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: sc }) }) })
    const r = await v.probe('/__lysmor-companion/voice/speaker/probe', samples, 's-client', 150)
    assert.deepEqual(JSON.parse(JSON.stringify(r)), { ownerScore: sc, wakeWord: false })
  }
  // 非相对/跨域 probeUrl：不 fetch，直接 null
  for (const badUrl of BAD_PROBE_URLS) {
    let fetchCalls = 0
    const v = makePureSandbox({ fetch: () => { fetchCalls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) } })
    const r = await v.probe(badUrl, samples, 's-client', 150)
    assert.equal(r, null, '非法 probeUrl 必须拒绝：' + badUrl)
    assert.equal(fetchCalls, 0, '非法 probeUrl 不得 fetch：' + badUrl)
  }
  // S3-01：浏览器 location/URL 复核路径（合法同源通过；控制字符/跨源/解析失败拒绝）
  {
    const loc = { origin: 'http://127.0.0.1:1234' }
    const v = makePureSandbox({ location: loc, URL })
    assert.equal(typeof v.sandbox.__isValidSameOriginProbePath, 'function')
    assert.equal(v.sandbox.__isValidSameOriginProbePath('/__lysmor-companion/voice/speaker/probe'), true, '合法同源相对路径必须通过')
    for (const bad of BAD_PROBE_URLS) {
      assert.equal(v.sandbox.__isValidSameOriginProbePath(bad), false, 'location 环境下必须拒绝：' + JSON.stringify(bad))
    }
    let fc = 0
    const vf = makePureSandbox({ location: loc, URL, fetch: () => { fc += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) } })
    for (const bad of ['/' + NL + '/evil.example/x', '/' + TAB + BS + 'evil.example/x', '//evil.example/x', '/' + CR + '/evil.example/x']) {
      const r = await vf.probe(bad, samples, 's-client', 30)
      assert.equal(r, null, 'location 环境 fetch 必须拒绝：' + JSON.stringify(bad))
    }
    assert.equal(fc, 0, 'location 环境控制字符向量不得触发 fetch')
    const crossUrl = function () { return { origin: 'http://evil.example', protocol: 'http:', pathname: '/x' } }
    const vx = makePureSandbox({ location: loc, URL: crossUrl })
    assert.equal(vx.sandbox.__isValidSameOriginProbePath('/x'), false, '解析结果跨源必须拒绝')
    const throwUrl = function () { throw new Error('bad url') }
    const vt = makePureSandbox({ location: loc, URL: throwUrl })
    assert.equal(vt.sandbox.__isValidSameOriginProbePath('/x'), false, 'URL 解析抛错必须拒绝')
  }
  // 超时：永不 resolve 的 fetch → 约 timeoutMs 返回 null 且 abort
  {
    let aborted = false
    class FakeAC { constructor() { this.signal = {} } abort() { aborted = true } }
    const v = makePureSandbox({
      AbortController: FakeAC,
      fetch: () => new Promise(() => {}),
    })
    const t0 = Date.now()
    const r = await v.probe('/__lysmor-companion/voice/speaker/probe', samples, 's-client', 30)
    const elapsed = Date.now() - t0
    assert.equal(r, null)
    assert.ok(elapsed >= 20 && elapsed < 500, '超时预算应生效（实际 ' + elapsed + 'ms）')
    assert.equal(aborted, true, '超时应 abort 请求')
  }
})

test('h2 客户端 VM collectAddresseeEvidence：window provider 优先；否则 opts.probeUrl/addressee.speaker.probeUrl HTTP 回退；失败/超时回落 null/false', async () => {
  const samples = new Float32Array(1600)
  const base = { inCall: true, duringPlayback: true, speechMs: 100 }
  // 1) 无 window provider + opts.probeUrl → 内置 HTTP probe
  {
    const calls = []
    const v = makePureSandbox({ fetch: (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.66 }) }) } })
    const ev = await v.collect(samples, base, { probeUrl: '/__lysmor-companion/voice/speaker/probe', session: 's-http', probeTimeoutMs: 150 })
    assert.deepEqual(JSON.parse(JSON.stringify(ev)), { inCall: true, ownerScore: 0.66, wakeWord: false, duringPlayback: true, speechMs: 100 })
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/__lysmor-companion/voice/speaker/probe')
    const body = JSON.parse(calls[0].init.body)
    assert.equal(body.session, 's-http')
    assert.ok(body.audio.length > 0)
  }
  // 2) o.addressee.speaker.probeUrl 路径
  {
    const calls = []
    const v = makePureSandbox({ fetch: (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.42 }) }) } })
    const ev = await v.collect(samples, base, { addressee: { speaker: { probeUrl: '/__lysmor-companion/voice/speaker/probe' } }, session: 's-alt' })
    assert.equal(ev.ownerScore, 0.42)
    assert.equal(ev.wakeWord, false)
    assert.equal(JSON.parse(calls[0].init.body).session, 's-alt')
  }
  // 3) 外层 session 变量回退（无 o.session 时）
  {
    const calls = []
    const v = makePureSandbox({ session: 's-outer', fetch: (url, init) => { calls.push({ url, init }); return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.5 }) }) } })
    const ev = await v.collect(samples, base, { probeUrl: '/__lysmor-companion/voice/speaker/probe' })
    assert.equal(ev.ownerScore, 0.5)
    assert.equal(JSON.parse(calls[0].init.body).session, 's-outer')
  }
  // 4) window provider 优先于 HTTP probe：fetch 不被调用
  {
    let fetchCalls = 0
    let winCalls = 0
    const v = makePureSandbox({ fetch: () => { fetchCalls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) } })
    v.window.__lysmorSpeaker = { probe: (s) => { winCalls += 1; assert.equal(s, samples); return Promise.resolve({ ownerScore: 0.2, wakeWord: true }) } }
    const ev = await v.collect(samples, base, { probeUrl: '/__lysmor-companion/voice/speaker/probe', session: 's-win' })
    assert.equal(winCalls, 1)
    assert.equal(fetchCalls, 0, 'window provider 存在时不得调用 HTTP probe')
    assert.equal(ev.ownerScore, 0.2)
    assert.equal(ev.wakeWord, true)
  }
  // 5) HTTP 失败 → null/false，不 throw
  {
    const v = makePureSandbox({ fetch: () => Promise.reject(new Error('down')) })
    const ev = await v.collect(samples, base, { probeUrl: '/__lysmor-companion/voice/speaker/probe', session: 's-fail' })
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
  }
  // 6) HTTP 超时 → null/false，约 probeTimeoutMs 返回
  {
    const v = makePureSandbox({ fetch: () => new Promise(() => {}) })
    const t0 = Date.now()
    const ev = await v.collect(samples, base, { probeUrl: '/__lysmor-companion/voice/speaker/probe', session: 's-timeout', probeTimeoutMs: 30 })
    const elapsed = Date.now() - t0
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
    assert.ok(elapsed >= 20 && elapsed < 500, '超时预算应生效（实际 ' + elapsed + 'ms）')
  }
  // 7) 无 provider 无 probeUrl → 旧默认值
  {
    const v = makePureSandbox({})
    const ev = await v.collect(samples, base, {})
    assert.deepEqual(JSON.parse(JSON.stringify(ev)), { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: true, speechMs: 100 })
  }
  // 8) S3-01：非法 probeUrl（控制字符/跨源/反斜杠）在 collect 入口拒绝，不 fetch
  for (const badUrl of BAD_PROBE_URLS) {
    let fetchCalls = 0
    const v = makePureSandbox({ fetch: () => { fetchCalls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) } })
    const ev = await v.collect(samples, base, { probeUrl: badUrl, session: 's-bad' })
    assert.equal(ev.ownerScore, null, 'collect 必须拒绝非法 probeUrl：' + JSON.stringify(badUrl))
    const ev2 = await v.collect(samples, base, { addressee: { speaker: { probeUrl: badUrl } }, session: 's-bad' })
    assert.equal(ev2.ownerScore, null, 'collect 必须拒绝 addressee 非法 probeUrl：' + JSON.stringify(badUrl))
    assert.equal(fetchCalls, 0, 'collect 非法 probeUrl 不得 fetch：' + JSON.stringify(badUrl))
  }
})

// startVad 切片 VM（与 barge-gate.test.mjs 同法，但 status 带 provider/probeUrl）
// S3-01：resolveBargeGateStatus 复用 isValidSameOriginProbePath，切片必须同时包含两者。
const gateStatusFnStart = clientSrc.indexOf('function isValidSameOriginProbePath(u) {')
const gateStatusFnEnd = clientSrc.indexOf('function createWorkletVadEngine(opts) {', gateStatusFnStart)
assert.ok(gateStatusFnStart >= 0 && gateStatusFnEnd > gateStatusFnStart, 'client.js 必须保留 isValidSameOriginProbePath + resolveBargeGateStatus 纯 helper')
const gateStatusHelperSrc = clientSrc.slice(gateStatusFnStart, gateStatusFnEnd)

function makeStartVadHarness(statusProvider) {
  const i = clientSrc.indexOf('function startVad(callKind) {')
  const j = clientSrc.indexOf('function endCall() {', i)
  assert.ok(i >= 0 && j > i, 'client.js 必须保留 startVad..endCall 区段')
  const fn = clientSrc.slice(i, j)
  const state = { getUserMediaCalls: 0, engineCalls: 0, fetchCalls: [], captured: [], messages: [] }
  const sandbox = {
    console, Buffer, Promise, Date, Math, Number, String, Array, Object, JSON, RegExp, isFinite, NaN, Infinity, TypeError, RangeError,
    setTimeout, clearTimeout, setInterval, clearInterval,
    navigator: { mediaDevices: { getUserMedia: () => { state.getUserMediaCalls += 1; return Promise.resolve({ getTracks: () => [] }) } } },
    API: { voiceStatus: '/__lysmor-companion/voice/status', config: '/__lysmor-companion/config' },
    fetchJson: (u) => { state.fetchCalls.push(u); return statusProvider() },
    isNum: (v) => typeof v === 'number' && Number.isFinite(v),
    markMsg: (m) => { state.messages.push(String(m)) }, stopDelivery: () => {}, herGateBlocked: () => false, herGateTitle: () => '', finishTracks: () => {}, herVoiceMode: () => Promise.resolve(true), herEmit: () => {},
    HER_WORK: { open() {}, close() {}, currentTurn() { return 1 } },
    SPEECH: { stop() {}, isAudible() { return true }, duck() {}, suspend() {}, resume() {}, playedMs() { return 0 } },
    herCallOn: () => false, herSet: () => {}, herSetHandsfreeLocal: () => {}, markRec: () => {}, deliverText: () => {},
    handsRef: { current: false }, mediaRef: { current: null }, vadRef: { current: null }, recRef: { current: false },
    createBargeLocal: () => createBargeMachine(),
    chooseCaptureMode: () => 'worklet',
    createWorkletVadEngine: (opts) => { state.engineCalls += 1; state.captured.push(opts); return Promise.resolve({ close() {} }) },
    VAD: { threshold: 0.045, duringSpeech: 0.09, minSpeechMs: 350, silenceMs: 700, maxSegmentMs: 15000, intervalMs: 80 },
    reportInterrupt: () => {}, sid: 's-startvad',
    st: { vad: null, hands: false, rec: false, local: false, chunks: [], callId: 'call-vm', controlSid: 's-startvad' },
    currentCallSid: () => 's-startvad',
    endCall: () => {},
    window: { AudioContext: class { constructor() { this.sampleRate = 48000; this.destination = {}; this.audioWorklet = { addModule: async () => {} } } }, __lysmorSpeaker: null },
    AudioWorkletNode: class {},
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(gateStatusHelperSrc + '\n' + fn + '\n;globalThis.__startVad = startVad;', sandbox, { timeout: 1000 })
  return { state, sandbox, startVad: sandbox.__startVad }
}

test('h3 startVad 从 /voice/status 读取 provider/probeUrl 并注入引擎；失败/非法 probeUrl 回落空', async () => {
  const iStart = clientSrc.indexOf('function startVad(callKind) {')
  const iEnd = clientSrc.indexOf('function endCall() {', iStart)
  const vadSrc = clientSrc.slice(iStart, iEnd)
  assert.ok(vadSrc.includes('provider: gateCfg.provider') && vadSrc.includes('probeUrl: gateCfg.probeUrl'), 'startVad 必须注入 provider/probeUrl')
  // 成功：带 http + 相对 probeUrl
  {
    const sv = makeStartVadHarness(() => Promise.resolve({
      ok: true,
      addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.5, probeTimeoutMs: 120, provider: 'http', probeUrl: '/__lysmor-companion/voice/speaker/probe' } },
    }))
    sv.startVad('voice')
    for (let i = 0; i < 10; i += 1) await tick()
    assert.equal(sv.state.engineCalls, 1)
    const cap = sv.state.captured[0]
    assert.equal(cap.session, 's-startvad', '必须把 session 传给引擎')
    assert.equal(cap.speakerProbeTimeoutMs, 120)
    assert.deepEqual(JSON.parse(JSON.stringify(cap.addressee.speaker)), { rejectThreshold: 0.5, matchThreshold: 0.7, probeTimeoutMs: 120, provider: 'http', probeUrl: '/__lysmor-companion/voice/speaker/probe' })
    assert.equal(cap.addressee.bargeGate.enabled, true)
  }
  // S3-01：跨域/协议相对/控制字符/反斜杠 probeUrl 必须拒绝
  for (const badUrl of BAD_PROBE_URLS) {
    const sv = makeStartVadHarness(() => Promise.resolve({
      ok: true,
      addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150, provider: 'http', probeUrl: badUrl } },
    }))
    sv.startVad('voice')
    for (let i = 0; i < 10; i += 1) await tick()
    const cap = sv.state.captured[0]
    assert.equal(cap.addressee.speaker.probeUrl, '', '非法 probeUrl 必须拒绝：' + badUrl)
  }
  // S3-09：status 声明 provider none 时，即使 probeUrl 合法也必须清空（纵深防御）
  {
    const sv = makeStartVadHarness(() => Promise.resolve({
      ok: true,
      addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150, provider: 'none', probeUrl: '/__lysmor-companion/voice/speaker/probe' } },
    }))
    sv.startVad('voice')
    for (let i = 0; i < 10; i += 1) await tick()
    const cap = sv.state.captured[0]
    assert.equal(cap.addressee.speaker.provider, 'none')
    assert.equal(cap.addressee.speaker.probeUrl, '', 'provider none 时 probeUrl 必须清空')
  }
  // status 失败 → fail-closed：enabled=false、provider none、probeUrl ''
  {
    const sv = makeStartVadHarness(() => Promise.reject(new Error('status down')))
    sv.startVad('voice')
    for (let i = 0; i < 10; i += 1) await tick()
    const cap = sv.state.captured[0]
    assert.equal(cap.addressee.bargeGate.enabled, false)
    assert.equal(cap.addressee.speaker.provider, 'none')
    assert.equal(cap.addressee.speaker.probeUrl, '')
  }
})

// barge gate HTTP provider 引擎 VM
function makeEngineHarness(fetchImpl) {
  const created = { nodes: [] }
  class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type } }
  class FakeNode {
    constructor(ctx, name) { this.ctx = ctx; this.name = name; this.port = { postMessage() {}, onmessage: null }; created.nodes.push(this) }
    connect() {}
    disconnect() {}
  }
  const FakeURL = { createObjectURL() { return 'blob:fake-spk' }, revokeObjectURL() {} }
  const windowObj = {}
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, Uint16Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, isFinite, NaN, Infinity, TypeError, RangeError,
    Blob: FakeBlob, URL: FakeURL, AudioWorkletNode: FakeNode,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: fetchImpl, AbortController,
    window: windowObj,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + engine + '\n;globalThis.__createWorkletVadEngine = createWorkletVadEngine;', sandbox)
  return { createWorkletVadEngine: sandbox.__createWorkletVadEngine, created, window: windowObj, sandbox }
}

function makeEngineForHttp(h, extra) {
  const events = []
  const barge = createBargeMachine()
  barge.begin(0)
  let playback = true
  let clock = 3000
  const opts = Object.assign({
    actx: { sampleRate: 48000, destination: {}, audioWorklet: { addModule: async () => {} }, createMediaStreamSource: () => ({ connect() {}, disconnect() {} }) },
    stream: {},
    session: 's-http-gate',
    previewEnabled: false,
    previewMinMs: 400,
    reopenMs: 800,
    speakerProbeTimeoutMs: 150,
    addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150, provider: 'http', probeUrl: '/__lysmor-companion/voice/speaker/probe' } },
    threshold: 0.045,
    duringSpeech: 0.09,
    minSpeechMs: 350,
    silenceMs: 700,
    maxSegmentMs: 15000,
    barge,
    isPlayback: () => playback,
    now: () => clock,
    markMsg: () => {},
    deliverText: () => {},
    currentTurn: () => 1,
    onPhase: () => {},
    postAsr: () => Promise.resolve({ ok: false }),
    onBargeDuck: () => events.push({ type: 'duck', at: clock }),
    onBargeSuspend: () => events.push({ type: 'suspend', at: clock }),
    onBargeResume: () => events.push({ type: 'resume', at: clock }),
    onBargeCommit: () => { events.push({ type: 'commit', at: clock }); barge.reset() },
  }, extra || {})
  return { opts, events, barge, setPlayback: (v) => { playback = v }, setClock: (v) => { clock = v } }
}

const FRAME_MS = 80
const SAMPLES_PER_FRAME = 3840
function feedFrame(node, eng, t, voiced) {
  eng.setClock(t)
  const samples = new Float32Array(SAMPLES_PER_FRAME)
  if (voiced) samples.fill(0.2)
  node.port.onmessage({ data: { rms: voiced ? 0.2 : 0.01, frames: SAMPLES_PER_FRAME, samples } })
}
async function feedFrames(node, eng, startT, stopFn, maxFrames) {
  let t = startT
  for (let i = 0; i < (maxFrames || 80); i += 1) {
    feedFrame(node, eng, t, true)
    await tick()
    t += FRAME_MS
    if (stopFn && stopFn()) break
  }
  return t
}
const countEv = (events, type) => events.filter((e) => e.type === type).length

test('h4 barge gate HTTP provider：无 window provider 但注入 probeUrl，other 不打断 / owner 正常打断；window provider 仍优先', async () => {
  // 1) HTTP 返回 other(0.1) → 只 duck，不 suspend/commit；base suspend 帧 resume
  {
    const calls = []
    const h = makeEngineHarness((url, init) => {
      calls.push({ url, init })
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.1 }) })
    })
    const eng = makeEngineForHttp(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 38; i += 1) {
      feedFrame(node, eng, t, true); await tick(); t += FRAME_MS
      if (i === 3) {
        assert.equal(calls.length, 1, '320ms 触发一次 HTTP probe')
        assert.equal(calls[0].url, '/__lysmor-companion/voice/speaker/probe')
        assert.equal(calls[0].init.method, 'POST')
        assert.equal(calls[0].init.headers['content-type'], 'application/json')
        const body = JSON.parse(calls[0].init.body)
        assert.equal(body.session, 's-http-gate')
        assert.equal(Buffer.from(body.audio, 'base64').toString('latin1', 0, 4), 'RIFF')
        assert.equal(countEv(eng.events, 'resume'), 0, 'other 在 320ms 解析后不得提前 resume')
      }
      if (i < 7) assert.equal(countEv(eng.events, 'resume'), 0, 'base suspend 到达前不得 resume')
      if (i === 7) {
        assert.equal(countEv(eng.events, 'resume'), 1, 'base suspend 帧才取消并 resume')
        assert.equal(eng.events.find((e) => e.type === 'resume').at, 3560)
      }
    }
    assert.equal(countEv(eng.events, 'duck'), 1)
    assert.equal(countEv(eng.events, 'suspend'), 0, '旁人 HTTP other 不得 suspend')
    assert.equal(countEv(eng.events, 'commit'), 0, '旁人 HTTP other 不得 commit')
    assert.equal(calls.length, 1, '每段只探测一次')
    ctrl.close()
  }
  // 2) HTTP 返回 owner(0.9) → 正常 suspend + 2s commit
  {
    let calls = 0
    const h = makeEngineHarness(() => { calls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) })
    const eng = makeEngineForHttp(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedFrames(node, eng, 3000, () => countEv(eng.events, 'commit') >= 1, 60)
    assert.equal(calls, 1)
    assert.equal(countEv(eng.events, 'duck'), 1)
    assert.equal(countEv(eng.events, 'suspend'), 1)
    assert.equal(countEv(eng.events, 'commit'), 1)
    assert.equal(countEv(eng.events, 'resume'), 0)
    const suspend = eng.events.find((e) => e.type === 'suspend')
    const commit = eng.events.find((e) => e.type === 'commit')
    assert.ok(suspend.at - 3000 >= 500 && suspend.at - 3000 <= 720, 'suspend 约 500ms')
    assert.ok(commit.at - suspend.at >= 2000 && commit.at - suspend.at <= 2200, 'commit 约 2s')
    ctrl.close()
  }
  // 3) window provider 存在时优先于 HTTP probe：fetch 不被调用
  {
    let fetchCalls = 0
    let winCalls = 0
    const h = makeEngineHarness(() => { fetchCalls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) })
    h.window.__lysmorSpeaker = { probe: () => { winCalls += 1; return Promise.resolve({ ownerScore: 0.1, wakeWord: false }) } }
    const eng = makeEngineForHttp(h)
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 12; i += 1) { feedFrame(node, eng, t, true); await tick(); t += FRAME_MS }
    assert.equal(winCalls, 1, 'window provider 必须被调用')
    assert.equal(fetchCalls, 0, 'window provider 存在时不得调用 HTTP probe')
    assert.equal(countEv(eng.events, 'suspend'), 0)
    assert.equal(countEv(eng.events, 'commit'), 0)
    ctrl.close()
  }
  // 4) S3-09：provider none 时即使注入合法/恶意 probeUrl 也不启用 HTTP probe（不 fetch）
  for (const probeUrl of ['/__lysmor-companion/voice/speaker/probe', '/' + NL + '/evil.example/x', '//evil.example/x']) {
    let fetchCalls = 0
    const h = makeEngineHarness(() => { fetchCalls += 1; return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }) })
    const eng = makeEngineForHttp(h, { addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 150, provider: 'none', probeUrl } } })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedFrames(node, eng, 3000, () => countEv(eng.events, 'commit') >= 1, 60)
    assert.equal(fetchCalls, 0, 'provider none 不得触发 fetch：' + JSON.stringify(probeUrl))
    assert.equal(countEv(eng.events, 'duck'), 1, 'provider none 走旧路径：仍 duck')
    assert.equal(countEv(eng.events, 'suspend'), 1, 'provider none 走旧路径：仍 suspend')
    assert.equal(countEv(eng.events, 'commit'), 1, 'provider none 走旧路径：仍 commit')
    ctrl.close()
  }
})

test('h5 barge gate HTTP probe 失败/非法/超时 → unknown → fail-closed 不打断', async () => {
  // 失败/非法/非 2xx：unknown 不当主人，不 suspend/commit
  for (const [name, fetchImpl, timeout] of [
    ['fetch reject', () => Promise.reject(new Error('down')), 150],
    ['invalid ownerScore', () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ownerScore: 2 }) }), 150],
    ['non-ok response', () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: true, ownerScore: 0.9 }) }), 150],
  ]) {
    let calls = 0
    const h = makeEngineHarness((url, init) => { calls += 1; return fetchImpl(url, init) })
    const eng = makeEngineForHttp(h, { speakerProbeTimeoutMs: timeout, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: timeout, provider: 'http', probeUrl: '/__lysmor-companion/voice/speaker/probe' } } })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    await feedFrames(node, eng, 3000, () => countEv(eng.events, 'resume') >= 1, 80)
    assert.equal(calls, 1, name + '：应探测一次')
    assert.equal(countEv(eng.events, 'duck'), 1, name)
    assert.equal(countEv(eng.events, 'suspend'), 0, name + '：unknown 不得 suspend')
    assert.equal(countEv(eng.events, 'commit'), 0, name + '：unknown 不得 commit')
    assert.equal(countEv(eng.events, 'resume'), 1, name + '：恢复音量')
    ctrl.close()
  }
  // 超时：fetch 永不 resolve；短超时 → unknown → fail-closed
  {
    let calls = 0
    const h = makeEngineHarness(() => { calls += 1; return new Promise(() => {}) })
    const eng = makeEngineForHttp(h, { speakerProbeTimeoutMs: 30, addressee: { bargeGate: { enabled: true }, speaker: { rejectThreshold: 0.45, probeTimeoutMs: 30, provider: 'http', probeUrl: '/__lysmor-companion/voice/speaker/probe' } } })
    const ctrl = await h.createWorkletVadEngine(eng.opts)
    const node = h.created.nodes[0]
    let t = 3000
    for (let i = 0; i < 8; i += 1) { feedFrame(node, eng, t, true); await tick(); t += FRAME_MS }
    assert.equal(calls, 1)
    assert.equal(countEv(eng.events, 'suspend'), 0, '探测 pending 期间 suspend 暂存')
    await sleep(80)
    await tick()
    assert.equal(countEv(eng.events, 'suspend'), 0, 'HTTP 超时 unknown 不得 suspend')
    await feedFrames(node, eng, t, () => countEv(eng.events, 'resume') >= 1, 80)
    assert.equal(countEv(eng.events, 'duck'), 1)
    assert.equal(countEv(eng.events, 'commit'), 0, 'HTTP 超时后不得 commit')
    assert.equal(countEv(eng.events, 'resume'), 1)
    ctrl.close()
  }
})

test('h7 S3-05 POST /config fixes 脱敏：被拒绝的 serviceUrl userinfo 与非字符串 serviceToken 不回显', async () => {
  await withTempConfig({}, async () => {
    const env = await loadPlugin({ store: {} })
    try {
      const r = await env.h.call('/__lysmor-companion/config', {
        method: 'POST',
        body: { applyFish: false, config: { addressee: { speaker: {
          provider: 'http',
          serviceUrl: 'http://user:pass@127.0.0.1:59999/verify?token=abc',
          serviceToken: { raw: 'tok-obj-secret' },
        } } } },
      })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.ok, true, r.body)
      assert.equal(r.body.includes('user:pass'), false, '响应不得回显 serviceUrl 凭据')
      assert.equal(r.body.includes('token=abc'), false, '响应不得回显 serviceUrl 查询串')
      assert.equal(r.body.includes('tok-obj-secret'), false, '响应不得回显非字符串 serviceToken 内容')
      assert.equal(r.json.config.addressee.speaker.serviceUrl, '')
      assert.equal(r.json.config.addressee.speaker.serviceToken, '')
      const fixes = r.json.fixes || []
      assert.ok(Array.isArray(fixes), '响应应含 fixes')
      const urlFix = fixes.find((f) => f.key === 'addressee.speaker.serviceUrl')
      assert.ok(urlFix, '应有 serviceUrl fix')
      assert.equal(urlFix.from, '[redacted]')
      assert.equal(urlFix.to, '')
      const tokFix = fixes.find((f) => f.key === 'addressee.speaker.serviceToken')
      assert.ok(tokFix, '应有 serviceToken fix')
      assert.equal(tokFix.from, '[redacted]')
      assert.equal(tokFix.to, '')
      assert.equal(JSON.stringify(fixes).includes('user:pass'), false)
      assert.equal(JSON.stringify(fixes).includes('tok-obj-secret'), false)
      const onDisk = JSON.parse(fs.readFileSync(SHARED_CONFIG_PATH, 'utf8'))
      assert.equal(onDisk.addressee.speaker.serviceUrl, '', '磁盘 serviceUrl 应为空')
      assert.equal(onDisk.addressee.speaker.serviceToken, '', '磁盘 serviceToken 应为空')
      assert.equal(JSON.stringify(onDisk).includes('user:pass'), false)
      assert.equal(JSON.stringify(onDisk).includes('tok-obj-secret'), false)
    } finally { env.cleanup() }
  })
})

test('h8 S3-04 上游响应体流式上限：正常 chunked 成功；chunked 超限快速 unavailable 并关闭上游；gzip/重定向/声明过大均 unavailable', async () => {
  let mode = 'chunk-small'
  let streamTimer = null
  let target = null
  const sidecar = await startSidecar((req, res, rec) => {
    if (mode === 'chunk-small') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.write('{"ok":true,')
      res.write('"ownerScore":0.55')
      res.end('}')
      return
    }
    if (mode === 'chunk-big') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.on('close', () => { if (streamTimer) { clearInterval(streamTimer); streamTimer = null } })
      try { res.write('{"ok":true,"pad":"' + 'A'.repeat(70000)) } catch { /* ignore */ }
      streamTimer = setInterval(() => { try { if (!res.destroyed && !res.writableEnded) res.write('B'.repeat(4096)) } catch { /* ignore */ } }, 15)
      return
    }
    if (mode === 'gzip') {
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true, ownerScore: 0.8 })))
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': String(gz.length) })
      res.end(gz)
      return
    }
    if (mode === 'redirect') {
      res.writeHead(302, { location: target.origin + '/verify' })
      res.end()
      return
    }
    if (mode === 'declared-big') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '70000' })
      res.end('{"ok":true,"pad":"' + 'C'.repeat(70000) + '"}')
      return
    }
  })
  try {
    target = await startSidecar((req, res) => sendJson(res, 200, { ok: true, ownerScore: 0.99 }))
    const sid = 's-spk-h8'
    await withTempConfig(HTTP_CFG(sidecar, { serviceTimeoutMs: 2000 }), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        mode = 'chunk-small'
        const rOk = await postProbe(env.h, validProbeBody(sid))
        assert.equal(rOk.status, 200, rOk.body)
        assert.deepEqual(rOk.json, { ok: true, ownerScore: 0.55 }, '正常 chunked JSON 应成功')
        mode = 'declared-big'
        const rDecl = await postProbe(env.h, validProbeBody(sid))
        assert.equal(rDecl.status, 200)
        assert.deepEqual(rDecl.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }, '声明 content-length >65536 必须拒绝')
        mode = 'gzip'
        const rGz = await postProbe(env.h, validProbeBody(sid))
        assert.equal(rGz.status, 200)
        assert.deepEqual(rGz.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }, 'content-encoding gzip 必须拒绝')
        mode = 'redirect'
        const rRed = await postProbe(env.h, validProbeBody(sid))
        assert.equal(rRed.status, 200)
        assert.deepEqual(rRed.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }, '重定向不得跟随')
        assert.equal(target.requests.length, 0, 'redirect target 不得收到请求')
        mode = 'chunk-big'
        const before = sidecar.requests.length
        const t0 = Date.now()
        const rBig = await postProbe(env.h, validProbeBody(sid))
        const elapsed = Date.now() - t0
        assert.equal(rBig.status, 200)
        assert.deepEqual(rBig.json, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' })
        assert.ok(elapsed < 1000, 'chunked 超限应快速返回（实际 ' + elapsed + 'ms）')
        assert.equal(sidecar.requests.length, before + 1)
        const rec = sidecar.requests[before]
        const closedOk = await waitFor(() => rec.aborted || rec.closed, 800)
        assert.equal(closedOk, true, '上游超限响应连接应被 cancel/abort')
      } finally {
        if (streamTimer) { clearInterval(streamTimer); streamTimer = null }
        env.cleanup()
      }
    })
  } finally {
    if (streamTimer) clearInterval(streamTimer)
    try { if (target) await target.close() } catch { /* ignore */ }
    await sidecar.close()
  }
})

async function startPluginHttp(env) {
  const server = http.createServer((req, res) => {
    const pathOnly = String(req.url || '/').split('?')[0]
    const def = env.h.rec.routes.find((r) => r.kind === 'exact' && r.path === pathOnly)
    if (!def) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, code: 'E_NOT_FOUND' })); return }
    Promise.resolve(def.handler(req, res)).catch(() => { try { if (!res.headersSent) res.writeHead(500); res.end('err') } catch { /* ignore */ } })
  })
  const sockets = new Set()
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  return {
    origin: 'http://127.0.0.1:' + port, port,
    close: () => new Promise((resolve) => {
      let done = false
      const fin = () => { if (done) return; done = true; resolve() }
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* ignore */ }
      for (const s of sockets) { try { s.destroy() } catch { /* ignore */ } }
      try { server.close(fin) } catch { fin() }
      setTimeout(fin, 300)
    }),
  }
}

test('h9 S3-02 真实 socket：chunked >4MB ×10 与 Content-Length >4MB 均 413 JSON，无 ECONNRESET，随后正常请求成功', async () => {
  const sidecar = await startSidecar((req, res) => sendJson(res, 200, { ok: true, ownerScore: 0.88 }))
  try {
    const sid = 's-spk-real'
    await withTempConfig(HTTP_CFG(sidecar), async () => {
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      let originSrv = null
      try {
        originSrv = await startPluginHttp(env)
        const url = originSrv.origin + '/__lysmor-companion/voice/speaker/probe'
        const chunkSize = 64 * 1024
        const chunkCount = 70 // 4.375MB > 4MB
        for (let i = 0; i < 10; i += 1) {
          const stream = new ReadableStream({
            start(controller) {
              const chunk = new Uint8Array(chunkSize).fill(0x78)
              for (let k = 0; k < chunkCount; k += 1) controller.enqueue(chunk)
              controller.close()
            },
          })
          const res = await nodeFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: stream, duplex: 'half' })
          const text = await res.text()
          assert.equal(res.status, 413, 'chunked 超限#' + i + '：status ' + res.status + ' body=' + text)
          assert.deepEqual(JSON.parse(text), { ok: false, code: 'E_BODY_TOO_LARGE' }, 'chunked 超限#' + i)
        }
        for (let i = 0; i < 3; i += 1) {
          const res = await nodeFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(4 * 1024 * 1024 + 10) })
          const text = await res.text()
          assert.equal(res.status, 413, 'content-length 超限#' + i + '：status ' + res.status + ' body=' + text)
          assert.deepEqual(JSON.parse(text), { ok: false, code: 'E_BODY_TOO_LARGE' })
        }
        const good = await nodeFetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validProbeBody(sid)) })
        const goodText = await good.text()
        assert.equal(good.status, 200, good.status + ' ' + goodText)
        assert.deepEqual(JSON.parse(goodText), { ok: true, ownerScore: 0.88 })
        assert.equal(sidecar.requests.length, 1, '超限请求不得触达 sidecar，仅正常请求 1 次')
      } finally {
        if (originSrv) await originSrv.close()
        env.cleanup()
      }
    })
  } finally { await sidecar.close() }
})

test('h6 源码静态：config 新字段/端点/客户端 helper/引擎 HTTP 分支标记齐全', () => {
  assert.ok(configSrc.includes("provider: 'none'") && configSrc.includes('serviceTimeoutMs: 800'), 'config DEFAULTS 含新字段')
  const indexSrc = fs.readFileSync(srcIndex, 'utf8')
  assert.ok(indexSrc.includes("path: '/__lysmor-companion/voice/speaker/probe'"), '必须注册 probe 路由')
  assert.ok(indexSrc.includes('isValidSpeakerServiceUrl'), '必须校验 serviceUrl')
  assert.ok(clientSrc.includes('function probeSpeakerViaHttp('), 'client 必须提供内置 HTTP probe helper')
  assert.ok(clientSrc.includes('probeSpeakerViaHttp(httpProbeUrl, samples, sessionId, timeoutMs)'), 'collectAddresseeEvidence 必须回退 HTTP probe')
  assert.ok(engine.includes('bargeGateProbeUrl') && engine.includes('probeSpeakerViaHttp(bargeGateProbeUrl'), 'barge gate 必须统一支持 HTTP probe')
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
