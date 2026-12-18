/** M5 第二阶段接线回归：/voice/asr JSON 协议/预算/requestId 丢弃 + /voice/status asr 配置 + 客户端 AudioWorklet 采集接线。
 * 路由级用真 apply(index.js) + stub 上游；客户端用静态切片 + node:vm 跑内联纯逻辑与假 AudioWorklet 采集流程。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m5-wire-'))
}
const STATE_DIR = process.env.LYSMOR_COMPANION_DIR
const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')
const cfgEntry = path.join(here, '..', 'src', 'config.js')
const voiceEntry = path.join(here, '..', 'src', 'voice.js')
const { ASR_MODEL } = await import(pathToFileURL(voiceEntry).href)
const captureEntry = path.join(here, '..', 'src', 'audio', 'capture.js')
const { WORKLET_SOURCE, WORKLET_PROCESSOR_NAME } = await import(pathToFileURL(captureEntry).href)
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8').replace(/\r\n/g, '\n')

const WAV_B64 = Buffer.from('RIFFfake-wav-bytes-for-m5-wiring').toString('base64')

function sliceBetween(start, end) {
  const i = clientSrc.indexOf(start)
  const j = clientSrc.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, 'client.js 缺少标记区段：' + start + ' .. ' + end)
  return clientSrc.slice(i + start.length, j)
}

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
    origin: 'http://127.0.0.1:59998',
    register: (def) => { routes.set(def.path, def.handler); return () => {} },
    registerUpgrade: () => {},
  }
  return ctx
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code, h) { this.statusCode = code; if (h) Object.assign(this.headers, h) },
    write() {},
    end(body) { this.body = body },
  }
}

function makeReq(method, url, body, headers) {
  const req = { method, url, headers: Object.assign({}, headers || {}), socket: { remoteAddress: '127.0.0.1', localPort: 59998 } }
  const handlers = {}
  req.on = (ev, fn) => { (handlers[ev] = handlers[ev] || []).push(fn) }
  if (body !== undefined) {
    const raw = typeof body === 'string' ? body : JSON.stringify(body)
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
  await def(makeReq(opts.method || 'GET', pathname, opts.body, opts.headers), res)
  return { status: res.statusCode, json: (() => { try { return JSON.parse(String(res.body || '{}')) } catch { return null } })() }
}

function asrStub(opts = {}) {
  return (calls) => async (url, init) => {
    const u = String(url)
    if (!u.includes('/chat/completions')) return Promise.reject(new Error('ECONNREFUSED (test stub)'))
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    calls.push({ url: u, headers: init && init.headers, body })
    if (typeof opts.onCall === 'function') return opts.onCall({ url: u, init, body, calls })
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: opts.text || '你好呀' } }] }) }
  }
}

async function makeEnv(t, fetchStub) {
  const cfgMod = await import(pathToFileURL(cfgEntry).href)
  const before = cfgMod.loadConfig()
  cfgMod.saveConfig({ voice: { enabled: true, apiKey: 'k-m5-wire', autoSpeak: false, tts: { mode: 'design' } } })
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = fetchStub ? fetchStub(calls) : asrStub({ text: '你好呀' })(calls)
  const prevEnv = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = STATE_DIR
  const routes = new Map()
  const listeners = new Map()
  const ctx = makeCtx(routes, listeners)
  t.after(() => {
    globalThis.fetch = realFetch
    ctx.dispose()
    cfgMod.saveConfig(before)
    if (prevEnv === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevEnv
  })
  const mod = await import(pathToFileURL(libEntry).href + '?v=m5-wire-' + Date.now() + '-' + Math.random())
  await mod.apply(ctx)
  return { routes, calls, cfgMod, listeners }
}

const jsonHeaders = { 'content-type': 'application/json' }

function postAsr(routes, body, opts = {}) {
  return call(routes, '/__lysmor-companion/voice/asr' + (opts.query || ''), {
    method: 'POST',
    headers: Object.assign({}, opts.headers || jsonHeaders),
    body,
  })
}

// ---------------- 服务端路由 ----------------

test('M5 路由：legacy raw audio body 仍 200，带 isFinal/requestId/latencyMs 且上游收到 data URL', async (t) => {
  const { routes, calls } = await makeEnv(t)
  const r = await postAsr(routes, 'RIFFfake', { query: '?session=s-legacy', headers: { 'content-type': 'audio/wav' } })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.equal(r.json.text, '你好呀')
  assert.equal(r.json.isFinal, true)
  assert.equal(r.json.requestId == null, true)
  assert.equal(typeof r.json.latencyMs, 'number')
  assert.ok(r.json.latencyMs >= 0)
  const upstream = calls.find((x) => x.body && x.body.model === ASR_MODEL)
  assert.ok(upstream, '必须真的调用 transcribe 上游')
  assert.ok(String(upstream.body.messages[0].content[0].input_audio.data).startsWith('data:audio/wav;base64,'))
})

test('M5 路由：JSON dataURL preview 返回 200 且字段齐全，上游收到解码后的音频', async (t) => {
  const { routes, calls } = await makeEnv(t)
  const r = await postAsr(routes, {
    audio: 'data:audio/wav;base64,' + WAV_B64,
    isFinal: false,
    requestId: 'asr-1',
    session: 's-json',
  })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.equal(r.json.text, '你好呀')
  assert.equal(r.json.isFinal, false)
  assert.equal(r.json.requestId, 'asr-1')
  assert.equal(typeof r.json.latencyMs, 'number')
  assert.ok(r.json.latencyMs >= 0)
  const upstream = calls.find((x) => x.body && x.body.model === ASR_MODEL)
  assert.ok(upstream)
  const data = String(upstream.body.messages[0].content[0].input_audio.data)
  assert.ok(data.startsWith('data:audio/wav;base64,' + WAV_B64), 'dataURL 前缀应剥离并解成 Buffer 再按 audio/wav 发上游')
})

test('M5 路由：JSON 纯 base64 final 返回 200，isFinal/requestId 原样回显', async (t) => {
  const { routes, calls } = await makeEnv(t)
  const r = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 7, session: 's-b64' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  assert.equal(r.json.ok, true)
  assert.equal(r.json.isFinal, true)
  assert.equal(r.json.requestId, 7)
  assert.equal(typeof r.json.latencyMs, 'number')
  const upstream = calls.find((x) => x.body && x.body.model === ASR_MODEL)
  assert.ok(upstream)
  assert.ok(String(upstream.body.messages[0].content[0].input_audio.data).endsWith(WAV_B64))
})

test('M5 路由：坏 JSON → 400 E_BAD_REQUEST，不调用上游', async (t) => {
  const { routes, calls } = await makeEnv(t)
  const r = await postAsr(routes, '{"audio":')
  assert.equal(r.status, 400)
  assert.equal(r.json.ok, false)
  assert.equal(r.json.code, 'E_BAD_REQUEST')
  assert.equal(typeof r.json.error, 'string')
  assert.ok(r.json.error.length > 0)
  assert.equal(calls.length, 0)
})

test('M5 路由：缺 audio / audio 为空 → 400 E_BAD_REQUEST，不调用上游', async (t) => {
  const { routes, calls } = await makeEnv(t)
  for (const body of [{ isFinal: true, requestId: 'asr-1' }, { audio: '', isFinal: true, requestId: 'asr-2' }, { audio: 123, isFinal: false }]) {
    const r = await postAsr(routes, body)
    assert.equal(r.status, 400, JSON.stringify(r.json))
    assert.equal(r.json.ok, false)
    assert.equal(r.json.code, 'E_BAD_REQUEST')
    assert.equal(typeof r.json.error, 'string')
  }
  assert.equal(calls.length, 0)
})

test('M5 路由：requestId 旧值 dropped（latencyMs 0 且不调 transcribe），新值接受，按 session 分桶', async (t) => {
  const { routes, calls } = await makeEnv(t, asrStub({ text: '好的' }))
  const req = (requestId, session) => postAsr(routes, { audio: WAV_B64, isFinal: true, requestId, session }, { query: '?session=' + session })
  const a = await req('asr-2', 's-a')
  assert.equal(a.status, 200)
  assert.equal(a.json.ok, true)
  assert.equal(a.json.dropped, undefined)
  assert.equal(a.json.text, '好的')
  assert.equal(a.json.requestId, 'asr-2')
  assert.equal(calls.length, 1)

  const old = await req('asr-1', 's-a')
  assert.equal(old.status, 200, JSON.stringify(old.json))
  assert.equal(old.json.ok, true)
  assert.equal(old.json.dropped, true)
  assert.equal(old.json.text, '')
  assert.equal(old.json.isFinal, true)
  assert.equal(old.json.requestId, 'asr-1')
  assert.equal(old.json.latencyMs, 0)
  assert.equal(calls.length, 1, '旧 requestId 不得调用 transcribe')

  const fresh = await req('asr-3', 's-a')
  assert.equal(fresh.status, 200)
  assert.equal(fresh.json.text, '好的')
  assert.equal(fresh.json.dropped, undefined)
  assert.equal(calls.length, 2, '新 requestId 必须被接受并调用 transcribe')

  const other = await req('asr-1', 's-b')
  assert.equal(other.json.dropped, undefined, '不同 session 的 requestId 水位互不影响')
  assert.equal(other.json.text, '好的')
  assert.equal(calls.length, 3)

  const numOk = await req(5, 's-num')
  assert.equal(numOk.json.dropped, undefined)
  const numOld = await req(4, 's-num')
  assert.equal(numOld.json.dropped, true)
  assert.equal(numOld.json.latencyMs, 0)
  assert.equal(calls.length, 4)

  // F6：同值 requestId 重放也必须 dropped（幂等，不重复调上游）
  const dup = await req('asr-3', 's-a')
  assert.equal(dup.status, 200, JSON.stringify(dup.json))
  assert.equal(dup.json.ok, true)
  assert.equal(dup.json.dropped, true)
  assert.equal(dup.json.text, '')
  assert.equal(dup.json.requestId, 'asr-3')
  assert.equal(dup.json.latencyMs, 0)
  assert.equal(calls.length, 4, '同值 requestId 重放不得再调 transcribe')
  const dupNum = await req(5, 's-num')
  assert.equal(dupNum.json.dropped, true)
  assert.equal(calls.length, 4)
})

test('M5 路由：asrTrackers LRU 不因 201 个 session 淘汰重置水位（s0 旧 asr-1 仍 dropped）', async (t) => {
  const realNow = Date.now
  let fakeNow = 1_000_000
  Date.now = () => fakeNow
  t.after(() => { Date.now = realNow })
  const { routes, calls } = await makeEnv(t, asrStub({ text: '好的' }))
  for (let i = 0; i <= 200; i += 1) {
    fakeNow += 6000 // 每个请求补 1 个 final 令牌（10/min），避免 429 干扰本用例
    const r = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-1', session: 's' + i })
    assert.equal(r.status, 200, 's' + i + ': ' + JSON.stringify(r.json))
    assert.equal(r.json.dropped, undefined)
  }
  assert.equal(calls.length, 201)
  fakeNow += 6000
  const old = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-1', session: 's0' })
  assert.equal(old.status, 200, JSON.stringify(old.json))
  assert.equal(old.json.dropped, true, 's0 被访问后应保留/刷新水位，旧 asr-1 不得重放')
  assert.equal(old.json.text, '')
  assert.equal(old.json.latencyMs, 0)
  assert.equal(calls.length, 201, '被淘汰 session 的旧 requestId 不得调 transcribe')
})

test('M5 路由：raw body 超 12MB → 413 E_TOO_LARGE（不是 502），不调上游', async (t) => {
  const { routes, calls } = await makeEnv(t)
  const huge = 'R'.repeat(12 * 1024 * 1024 + 16)
  const r = await postAsr(routes, huge, { query: '?session=s-huge', headers: { 'content-type': 'audio/wav' } })
  assert.equal(r.status, 413, JSON.stringify(r.json))
  assert.equal(r.json.ok, false)
  assert.equal(r.json.code, 'E_TOO_LARGE')
  assert.equal(typeof r.json.error, 'string')
  assert.equal(calls.length, 0)
})

test('M5 路由：preview 超时（env 短预算 + 慢上游）→ 504 E_TIMEOUT_UPSTREAM，不静默', async (t) => {
  process.env.LYSMOR_ASR_PREVIEW_MS = '40'
  t.after(() => { delete process.env.LYSMOR_ASR_PREVIEW_MS })
  const { routes, calls } = await makeEnv(t, (seen) => async (url, init) => {
    if (!String(url).includes('/chat/completions')) return Promise.reject(new Error('ECONNREFUSED (test stub)'))
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    seen.push({ url: String(url), body })
    return new Promise((resolve, reject) => {
      const sig = init && init.signal
      const fail = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) }
      if (sig) { if (sig.aborted) fail(); else sig.addEventListener('abort', fail, { once: true }) }
    })
  })
  const t0 = Date.now()
  const r = await postAsr(routes, { audio: WAV_B64, isFinal: false, requestId: 'asr-1', session: 's-timeout-p' })
  assert.equal(r.status, 504, JSON.stringify(r.json))
  assert.equal(r.json.ok, false)
  assert.equal(r.json.code, 'E_TIMEOUT_UPSTREAM')
  assert.equal(r.json.error, '听不清，再说一次')
  assert.equal(r.json.isFinal, false, '504 也要带协议字段 isFinal')
  assert.equal(r.json.requestId, 'asr-1')
  assert.equal(r.json.latencyMs, 0)
  assert.ok(Date.now() - t0 < 2000, '必须按注入的短预算尽快返回')
  assert.ok(calls.length >= 1, '确实发起了 transcribe 上游请求')
  const tim = await call(routes, '/__lysmor-companion/voice/timings')
  const last = (tim.json.recent || []).filter((e) => e.stage === 'asr.preview').slice(-1)[0]
  assert.ok(last, '超时也要打 asr.preview 点')
  assert.equal(last.meta.ok, false)
})

test('M5 路由：final 超时（env LYSMOR_ASR_FINAL_MS 短预算）→ 504 E_TIMEOUT_UPSTREAM', async (t) => {
  process.env.LYSMOR_ASR_FINAL_MS = '40'
  t.after(() => { delete process.env.LYSMOR_ASR_FINAL_MS })
  const { routes, calls } = await makeEnv(t, (seen) => async (url, init) => {
    if (!String(url).includes('/chat/completions')) return Promise.reject(new Error('ECONNREFUSED (test stub)'))
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    seen.push({ url: String(url), body })
    return new Promise((resolve, reject) => {
      const sig = init && init.signal
      const fail = () => { const e = new Error('aborted'); e.name = 'AbortError'; reject(e) }
      if (sig) { if (sig.aborted) fail(); else sig.addEventListener('abort', fail, { once: true }) }
    })
  })
  const r = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-1', session: 's-timeout-f' })
  assert.equal(r.status, 504, JSON.stringify(r.json))
  assert.equal(r.json.ok, false)
  assert.equal(r.json.code, 'E_TIMEOUT_UPSTREAM')
  assert.equal(r.json.error, '听不清，再说一次')
  assert.equal(r.json.isFinal, true, '504 也要带协议字段 isFinal')
  assert.equal(r.json.requestId, 'asr-1')
  assert.equal(r.json.latencyMs, 0)
  assert.ok(calls.length >= 1)
})

test('M5 路由：preview 独立限流桶（30/min 不挤占 final 10/min）；final 桶仍 10 次后 429', async (t) => {
  const { routes } = await makeEnv(t, asrStub({ text: '好' }))
  for (let i = 1; i <= 30; i += 1) {
    const r = await postAsr(routes, { audio: WAV_B64, isFinal: false, requestId: 'asr-' + i, session: 's-rl-p' }, { query: '?preview=1' })
    assert.equal(r.status, 200, 'preview #' + i + ': ' + JSON.stringify(r.json))
    assert.equal(r.json.isFinal, false)
  }
  const over = await postAsr(routes, { audio: WAV_B64, isFinal: false, requestId: 'asr-31', session: 's-rl-p' }, { query: '?preview=1' })
  assert.equal(over.status, 429, 'preview 桶 30 次后必须 429：' + JSON.stringify(over.json))
  assert.equal(over.json.code, 'RATE_LIMITED')
  // preview 用尽不影响 final 桶：final 仍有完整 10 次
  for (let i = 1; i <= 10; i += 1) {
    const r = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-' + i, session: 's-rl-f' })
    assert.equal(r.status, 200, 'final #' + i + ': ' + JSON.stringify(r.json))
    assert.equal(r.json.isFinal, true)
  }
  const overFinal = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-11', session: 's-rl-f' })
  assert.equal(overFinal.status, 429, 'final 桶 10 次后必须 429：' + JSON.stringify(overFinal.json))
  assert.equal(overFinal.json.code, 'RATE_LIMITED')
})

test('M5 路由：/voice/status 暴露 asr.preview/previewMinMs/reopenMs 与 mode', async (t) => {
  const { routes, cfgMod } = await makeEnv(t)
  cfgMod.saveConfig({ voice: { asr: { preview: true, previewMinMs: 333, reopenMs: 555, mode: 'final' } } })
  const st = await call(routes, '/__lysmor-companion/voice/status')
  assert.equal(st.status, 200)
  assert.equal(st.json.ok, true)
  assert.equal(st.json.asr.preview, true)
  assert.equal(st.json.asr.previewMinMs, 333)
  assert.equal(st.json.asr.reopenMs, 555)
  assert.equal(st.json.asr.mode, 'final')
  assert.equal(st.json.mode, 'final')
  // 默认 preview=false 时如实下发 false
  cfgMod.saveConfig({ voice: { asr: { preview: false, previewMinMs: 400, reopenMs: 800 } } })
  const st2 = await call(routes, '/__lysmor-companion/voice/status')
  assert.equal(st2.json.asr.preview, false)
  assert.equal(st2.json.asr.previewMinMs, 400)
  assert.equal(st2.json.asr.reopenMs, 800)
})

test('M5 路由：成功打点 asr.preview / asr.final（latencyMs + ok），打点不泄漏识别文本', async (t) => {
  const { routes } = await makeEnv(t, asrStub({ text: '你好呀' }))
  const p = await postAsr(routes, { audio: WAV_B64, isFinal: false, requestId: 'asr-1', session: 's-metric' })
  assert.equal(p.status, 200, JSON.stringify(p.json))
  const f = await postAsr(routes, { audio: WAV_B64, isFinal: true, requestId: 'asr-2', session: 's-metric' })
  assert.equal(f.status, 200, JSON.stringify(f.json))
  const tim = await call(routes, '/__lysmor-companion/voice/timings')
  assert.equal(tim.status, 200)
  assert.ok(tim.json.stages['asr.preview'], '必须有 asr.preview 打点')
  assert.ok(tim.json.stages['asr.final'], '必须有 asr.final 打点')
  assert.ok(tim.json.stages['asr.preview'].n >= 1)
  assert.equal(typeof tim.json.stages['asr.final'].last, 'number')
  const recent = tim.json.recent || []
  assert.ok(recent.some((e) => e.stage === 'asr.preview' && e.meta && e.meta.ok === true))
  assert.ok(recent.some((e) => e.stage === 'asr.final' && e.meta && e.meta.ok === true))
  assert.equal(JSON.stringify(tim.json).includes('你好呀'), false, '打点绝不存文本')
})

test('M5 路由：clientMode=worklet 时记录 asr.decode=0ms（mode:worklet）', async (t) => {
  const { routes } = await makeEnv(t, asrStub({ text: '好' }))
  const r = await postAsr(routes, { audio: WAV_B64, isFinal: false, requestId: 'asr-1', session: 's-decode', clientMode: 'worklet' })
  assert.equal(r.status, 200, JSON.stringify(r.json))
  const tim = await call(routes, '/__lysmor-companion/voice/timings')
  assert.ok(tim.json.stages['asr.decode'], '必须记录 asr.decode stage')
  assert.equal(tim.json.stages['asr.decode'].last, 0)
  const rec = (tim.json.recent || []).filter((e) => e.stage === 'asr.decode').slice(-1)[0]
  assert.ok(rec, 'recent 中应有 asr.decode 打点')
  assert.equal(rec.ms, 0)
  assert.equal(rec.meta.mode, 'worklet')
})

// ---------------- 客户端静态 ----------------

test('M5 客户端静态：含 AudioWorkletNode/audioWorklet/WORKLET_SOURCE/chooseCaptureMode 与引擎标记', () => {
  const engine = sliceBetween('// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
  assert.ok(clientSrc.includes('AudioWorkletNode'), '必须探测 AudioWorkletNode')
  assert.ok(clientSrc.includes('audioWorklet'), '必须探测 audioWorklet')
  assert.ok(clientSrc.includes('chooseCaptureMode'), '必须有 chooseCaptureMode 等价逻辑')
  assert.ok(clientSrc.includes('WORKLET_SOURCE'), '必须内联 worklet 源码字符串')
  assert.ok(engine.includes('AudioWorkletNode'), '引擎要创建 AudioWorkletNode')
  assert.ok(engine.includes('audioWorklet'), '引擎要调用 audioWorklet.addModule')
  assert.ok(engine.includes('addModule'), '必须 addModule 加载 worklet')
  assert.ok(engine.includes('WORKLET_SOURCE'), '从 WORKLET_SOURCE 生成 Blob')
  assert.ok(engine.includes('encodeWav('), '必须内联 encodeWav')
  assert.ok(engine.includes('downsampleTo16k('), '必须内联 downsampleTo16k')
  assert.ok(engine.includes('isFinal: false'), 'preview 必须发 isFinal:false')
  assert.ok(engine.includes('isFinal: true'), 'final 必须发 isFinal:true')
  assert.ok(engine.includes('revokeObjectURL'), '释放时必须 revokeObjectURL')
  assert.ok(engine.includes('disconnect'), '释放时必须 disconnect 节点')
  assert.ok(engine.includes('__lysmorAsrMode'), 'worklet 路径必须记录 __lysmorAsrMode')
  assert.ok(engine.includes("'worklet'"), '__lysmorAsrMode 必须标 worklet')
  assert.equal(engine.includes('decodeAudioData'), false, 'worklet 路径不得调用 decodeAudioData（decode_ms=0）')
  assert.ok(engine.includes("clientMode: 'worklet'"), 'worklet 请求必须带 clientMode:worklet 供服务端记 asr.decode=0')
  assert.ok(clientSrc.includes('asrErrorText'), '客户端必须把 429/504/400 映射成中文提示')
  assert.ok(clientSrc.includes('太快了，慢一点'), '429 必须提示「太快了，慢一点」')
  assert.ok(clientSrc.includes('没听清，再说一次'), '400 必须提示「没听清，再说一次」')
  assert.ok(clientSrc.includes('听不清，再说一次'), '504 必须提示「听不清，再说一次」')
})

test('M5 客户端静态：addModule 失败回退 MediaRecorder；旧 raw body 路径保留；VAD 常量不变', () => {
  const engine = sliceBetween('// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
  assert.ok(engine.includes('addModule') && engine.includes('throw'), 'addModule 失败要抛出给上层回退')
  const vad = (() => {
    const i = clientSrc.indexOf('function startVad(callKind) {')
    const j = clientSrc.indexOf('function endCall() {', i)
    assert.ok(i >= 0 && j > i)
    return clientSrc.slice(i, j)
  })()
  assert.ok(vad.includes('createWorkletVadEngine'), 'startVad 要接 worklet 引擎')
  assert.ok(vad.includes('chooseCaptureMode'), 'startVad 要做能力探测/模式选择')
  assert.ok(vad.includes('startLegacy'), 'startVad 要保留 MediaRecorder 回退分支')
  assert.ok(vad.includes('__lysmorAsrMode'), '回退要标 mediarecorder')
  assert.ok(vad.includes('preview=1'), 'preview 请求必须带 ?preview=1（独立限流桶）')
  assert.ok(vad.includes('x-lysmor-asr-kind'), 'preview 请求必须带 x-lysmor-asr-kind:preview 头')
  assert.ok(vad.includes('echoCancellation: true'), '免提仍请求回声消除')
  assert.ok(vad.includes('VAD.silenceMs'), '静音断句仍用统一常量')
  assert.ok(vad.includes('VAD.maxSegmentMs'), '单段封顶仍用统一常量')
  assert.ok(clientSrc.includes("var VAD = { threshold: 0.045, duringSpeech: 0.09, silenceMs: 800, minSpeechMs: 350, maxSegmentMs: 30000, intervalMs: 80 }"), 'VAD 默认门限/时长（800ms 静音 / 30s 单段）必须保留')
  const rec = (() => {
    const i = clientSrc.indexOf('function startRecorder(stream, opts) {')
    const j = clientSrc.indexOf('// ---- 通话（VAD）', i)
    assert.ok(i >= 0 && j > i)
    return clientSrc.slice(i, j)
  })()
  assert.ok(rec.includes("'content-type': 'audio/wav'"), '旧路径仍发 raw audio body')
  assert.ok(rec.includes('body: wav'), '旧路径仍直接 POST wav 字节')
  assert.ok(rec.includes("API.voiceAsr + '?session=' + encodeURIComponent(sid)"), '旧路径仍带 session 查询参数')
  assert.ok(rec.includes("__lysmorAsrMode = 'mediarecorder'"), '旧路径标记 mediarecorder')
  assert.ok(rec.includes('blobToWav16k(blob)'), '旧路径保留 decodeAudioData 整段转换')
})

// ---------------- 客户端 VM：内联纯逻辑 ----------------

function loadInlinePure() {
  const code = sliceBetween('// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
  const sandbox = {
    console,
    Buffer,
    Float32Array,
    Int16Array,
    Uint8Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Promise,
    Date,
    setTimeout,
    clearTimeout,
    isFinite,
    NaN,
    Infinity,
    TypeError,
    RangeError,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(
    code + '\n;globalThis.__m5 = { createEndpointMachine, createRequestTracker, mergeTranscript, shouldMerge, encodeWav, downsampleTo16k, createPcmCollector, chooseCaptureMode, canUseWorklet, WORKLET_SOURCE, WORKLET_PROCESSOR_NAME, floatTo16BitPCM, bytesToBase64 };',
    sandbox
  )
  return sandbox.__m5
}

const flat = (lists) => lists.flat()
const plain = (v) => JSON.parse(JSON.stringify(v))

test('M5 客户端 VM：内联 endpoint machine 同语义（停 300ms 不切段；preview 400 / reopen 800 / final 700）', () => {
  const m5 = loadInlinePure()
  const m = m5.createEndpointMachine({ previewEnabled: true })
  const feed = (now, voiced) => m.feed({ now, voiced })
  assert.deepEqual([feed(0, true), feed(350, true), feed(650, false), feed(950, true), feed(1300, true), feed(1600, false)].flat(), [])
  assert.equal(m.stats().segments, 1)
  assert.equal(m.stats().finals, 0)
  assert.equal(m.stats().previews, 0)
  assert.deepEqual(plain(feed(2000, false)), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(plain(feed(2300, false)), [])
  assert.deepEqual(plain(feed(2799, false)), [])
  assert.deepEqual(plain(feed(2800, false)), [{ type: 'final', isFinal: true }])

  const r = m5.createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(plain([r.feed({ now: 0, voiced: true }), r.feed({ now: 400, voiced: false }), r.feed({ now: 800, voiced: false })]), [[], [], [{ type: 'preview', isFinal: false }]])
  assert.deepEqual(plain(r.feed({ now: 900, voiced: true })), [{ type: 'reopen' }])
  assert.deepEqual(plain([r.feed({ now: 1300, voiced: false }), r.feed({ now: 1700, voiced: false })]), [[], [{ type: 'preview', isFinal: false }]])
  assert.deepEqual(plain(r.feed({ now: 2000, voiced: false })), [])
  assert.deepEqual(plain(r.feed({ now: 2499, voiced: false })), [])
  assert.deepEqual(plain(r.feed({ now: 2500, voiced: false })), [{ type: 'final', isFinal: true }])
  assert.deepEqual(plain(r.stats()), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })

  const off = m5.createEndpointMachine()
  assert.deepEqual(plain([off.feed({ now: 0, voiced: true }), off.feed({ now: 400, voiced: false }), off.feed({ now: 800, voiced: false }), off.feed({ now: 1100, voiced: false })]), [[], [], [], [{ type: 'final', isFinal: true }]])
  assert.equal(off.stats().previews, 0)
})

test('M5 客户端 VM：默认参数 reopen 600ms/750ms 不切段（preview@400 后仍在 800ms 窗口内，静音 1200ms 才 final）', () => {
  const m5 = loadInlinePure()
  // 600ms 停顿
  const a = m5.createEndpointMachine({ previewEnabled: true })
  const fa = (now, voiced) => plain(a.feed({ now, voiced }))
  assert.deepEqual(fa(0, true), [])
  assert.deepEqual(fa(400, false), [])
  assert.deepEqual(fa(800, false), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(fa(1400, false), [], '静音 1000ms < 1200ms，不得 final')
  assert.deepEqual(fa(1400, true), [{ type: 'reopen' }])
  assert.deepEqual(plain(a.stats()), { segments: 1, previews: 1, reopens: 1, finals: 0, discarded: 0 })
  assert.deepEqual(fa(1700, true), [])
  assert.deepEqual(fa(2100, false), [])
  assert.deepEqual(fa(2500, false), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(fa(2900, false), [])
  assert.deepEqual(fa(3300, false), [{ type: 'final', isFinal: true }])
  assert.deepEqual(plain(a.stats()), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })
  // 750ms 停顿（窗口边界内）
  const b = m5.createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(plain(b.feed({ now: 0, voiced: true })), [])
  assert.deepEqual(plain(b.feed({ now: 400, voiced: false })), [])
  assert.deepEqual(plain(b.feed({ now: 800, voiced: false })), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(plain(b.feed({ now: 1550, voiced: false })), [])
  assert.deepEqual(plain(b.feed({ now: 1550, voiced: true })), [{ type: 'reopen' }])
  assert.equal(b.stats().segments, 1)
  assert.equal(b.stats().reopens, 1)
  assert.equal(b.stats().finals, 0)
})

test('M5 客户端 VM：内联 request tracker 单调递增且旧 requestId 被拒绝', () => {
  const m5 = loadInlinePure()
  const t = m5.createRequestTracker({ prefix: 'asr-' })
  assert.equal(t.next(), 'asr-1')
  assert.equal(t.next(), 'asr-2')
  assert.equal(t.next(), 'asr-3')
  assert.equal(t.accept('asr-3'), true)
  assert.equal(t.accept('asr-2'), false)
  assert.equal(t.accept('asr-1'), false)
  assert.equal(t.accept(2), false)
  assert.equal(t.accept('asr-4'), true)
  assert.equal(t.accept('asr-3'), false)
  assert.equal(t.accept('asr-4'), false, '同值 requestId 不得重放')
  assert.equal(t.accept(4), false, '数字 4 与 asr-4 同一水位，不得重放')
  const n = m5.createRequestTracker({ prefix: '' })
  assert.equal(n.next(), '1')
  assert.equal(n.next(), '2')
  assert.equal(n.accept(2), true)
  assert.equal(n.accept(1), false)
  assert.equal(n.accept('2'), false)
})

test('M5 客户端 VM：内联 encodeWav / downsampleTo16k / chooseCaptureMode / mergeTranscript 与纯模块同语义', () => {
  const m5 = loadInlinePure()
  const wav = m5.encodeWav(new Float32Array([-1, 0, 1]), 16000)
  assert.equal(wav.length, 44 + 6)
  assert.equal(String.fromCharCode.apply(null, Array.from(wav.slice(0, 4))), 'RIFF')
  assert.equal(String.fromCharCode.apply(null, Array.from(wav.slice(8, 12))), 'WAVE')
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(40, true), 6)
  assert.equal(view.getInt16(44, true), -32768)
  assert.equal(view.getInt16(48, true), 32767)
  assert.equal(m5.downsampleTo16k(new Float32Array(4800).fill(0.5), 48000).length, 1600)
  const c = m5.createPcmCollector({ sampleRate: 48000, targetRate: 16000 })
  c.push(new Float32Array(4800).fill(0.5))
  assert.equal(c.finish().frames, 1600)
  c.reset()
  assert.equal(c.finish().frames, 0)
  assert.equal(m5.chooseCaptureMode({ AudioWorkletNode: function () {}, audioContext: { audioWorklet: {} } }), 'worklet')
  assert.equal(m5.chooseCaptureMode({ AudioWorkletNode: function () {}, audioContext: {} }), 'mediarecorder')
  assert.equal(m5.chooseCaptureMode({}), 'mediarecorder')
  assert.equal(m5.mergeTranscript('今天天气', '天气怎么样'), '今天天气怎么样')
  assert.equal(m5.shouldMerge(1500), true)
  assert.equal(m5.shouldMerge(1501), false)
  assert.ok(m5.WORKLET_SOURCE.includes('registerProcessor'))
  assert.ok(m5.WORKLET_SOURCE.includes(m5.WORKLET_PROCESSOR_NAME))
  assert.doesNotThrow(() => new Function(m5.WORKLET_SOURCE))
})

// ---------------- 客户端 VM：假 AudioWorklet 采集流程 ----------------

function makeEngineHarness() {
  const created = { modules: [], blobs: [], revoked: [], nodes: [], srcDisconnected: 0, closed: false }
  class FakeBlob {
    constructor(parts, opts) { this.parts = parts; this.type = opts && opts.type; created.blobs.push(this) }
  }
  class FakeNode {
    constructor(ctx, name) {
      this.ctx = ctx
      this.name = name
      this.port = { postMessage() {}, onmessage: null }
      this.disconnected = false
      created.nodes.push(this)
    }
    connect() {}
    disconnect() { this.disconnected = true }
  }
  const FakeURL = {
    createObjectURL(blob) { created.blobs.push(blob); return 'blob:fake-worklet-1' },
    revokeObjectURL(u) { created.revoked.push(u) },
  }
  function makeActx(overrides) {
    const actx = {
      sampleRate: 48000,
      destination: {},
      audioWorklet: { addModule: async (url) => { created.modules.push(url) } },
      createMediaStreamSource: () => ({ connect() {}, disconnect() { created.srcDisconnected += 1 } }),
      close: async () => { created.closed = true },
    }
    return Object.assign(actx, overrides || {})
  }
  const pure = sliceBetween('// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
  const engine = sliceBetween('// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
  const sandbox = {
    console,
    Buffer,
    Float32Array,
    Int16Array,
    Uint8Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    DataView,
    ArrayBuffer,
    Math,
    Number,
    String,
    Array,
    Object,
    JSON,
    RegExp,
    Promise,
    Date,
    setTimeout,
    clearTimeout,
    isFinite,
    NaN,
    Infinity,
    TypeError,
    RangeError,
    Blob: FakeBlob,
    URL: FakeURL,
    AudioWorkletNode: FakeNode,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + engine + '\n;globalThis.__createWorkletVadEngine = createWorkletVadEngine;', sandbox)
  return { createWorkletVadEngine: sandbox.__createWorkletVadEngine, created, makeActx, FakeNode }
}

function engineOpts(harness, extra) {
  const reqs = []
  const msgs = []
  const delivered = []
  let clock = 0
  const postAsr = (payload) => new Promise((resolve, reject) => { reqs.push({ payload, resolve, reject }) })
  const opts = Object.assign({
    actx: harness.makeActx(),
    stream: { id: 'fake-stream' },
    session: 's-test',
    previewEnabled: true,
    previewMinMs: 400,
    reopenMs: 800,
    threshold: 0.045,
    duringSpeech: 0.09,
    minSpeechMs: 350,
    silenceMs: 700,
    maxSegmentMs: 15000,
    barge: { warmingUp: () => false, frame: () => null, reset() {} },
    isPlayback: () => false,
    now: () => clock,
    markMsg: (m) => msgs.push(m),
    deliverText: (text, turnBefore, meta) => delivered.push({ text, turnBefore, meta }),
    currentTurn: () => 7,
    onPhase: () => {},
    postAsr,
  }, extra || {})
  return { opts, reqs, msgs, delivered, setClock: (v) => { clock = v } }
}

const tick = () => new Promise((r) => setImmediate(r))

test('M5 客户端 VM：假 AudioWorklet 采集流程 voiced→preview→reopen（旧响应丢弃）→preview→final→deliverText', async () => {
  const harness = makeEngineHarness()
  const h = engineOpts(harness)
  const ctrl = await harness.createWorkletVadEngine(h.opts)
  assert.equal(harness.created.modules.length, 1, 'addModule 必须被调用')
  assert.equal(harness.created.modules[0], 'blob:fake-worklet-1')
  assert.equal(harness.created.blobs.length >= 1, true)
  assert.equal(harness.created.blobs[0].type, 'application/javascript')
  assert.equal(harness.created.nodes.length, 1)
  const node = harness.created.nodes[0]
  assert.equal(node.name, 'lysmor-rms-processor')
  assert.equal(typeof node.port.onmessage, 'function')
  const feed = (t, rms) => {
    h.setClock(t)
    const samples = new Float32Array(6144)
    samples.fill(rms >= 0.045 ? 0.2 : 0)
    node.port.onmessage({ data: { rms, frames: samples.length, samples } })
  }
  feed(0, 0.2)
  assert.equal(h.reqs.length, 0)
  feed(400, 0.01)
  assert.equal(h.reqs.length, 0)
  feed(800, 0.01)
  assert.equal(h.reqs.length, 1, '静音 400ms 必须发 preview')
  assert.equal(h.reqs[0].payload.isFinal, false)
  assert.equal(h.reqs[0].payload.requestId, 'asr-1')
  assert.equal(h.reqs[0].payload.session, 's-test')
  const prevWav = Buffer.from(h.reqs[0].payload.audio, 'base64')
  assert.equal(prevWav.slice(0, 4).toString('ascii'), 'RIFF')
  assert.equal(prevWav.slice(8, 12).toString('ascii'), 'WAVE')

  feed(900, 0.2)
  await tick()
  assert.ok(h.msgs.includes(''), 'reopen 必须清 interim')
  h.reqs[0].resolve({ ok: true, text: '旧预览', isFinal: false, requestId: 'asr-1', latencyMs: 1 })
  await tick(); await tick()
  assert.equal(h.msgs.includes('旧预览'), false, 'reopen 后旧 preview 响应必须被 tracker 丢弃')

  feed(1300, 0.01)
  feed(1700, 0.01)
  assert.equal(h.reqs.length, 2, '再次静音 400ms 应再 preview')
  assert.equal(h.reqs[1].payload.isFinal, false)
  assert.equal(h.reqs[1].payload.requestId, 'asr-3', 'requestId 必须单调递增')
  h.reqs[1].resolve({ ok: true, text: '你好', isFinal: false, requestId: 'asr-3', latencyMs: 1 })
  await tick(); await tick()
  assert.ok(h.msgs.includes('你好'), 'preview 文本必须显示为 interim')
  assert.equal(h.delivered.length, 0, 'preview 不得提交')

  feed(2000, 0.01)
  assert.equal(h.reqs.length, 2, '静音 700ms 不再 final（preview 后 final 阈值 1200ms）')
  feed(2500, 0.01)
  assert.equal(h.reqs.length, 3, '静音 700ms 必须发 final')
  assert.equal(h.reqs[2].payload.isFinal, true)
  assert.equal(h.reqs[2].payload.requestId, 'asr-4')
  assert.equal(h.reqs[2].payload.clientMode, 'worklet')
  assert.equal(h.reqs[0].payload.clientMode, 'worklet')
  const finWav = Buffer.from(h.reqs[2].payload.audio, 'base64')
  assert.equal(finWav.slice(0, 4).toString('ascii'), 'RIFF')
  assert.ok(finWav.length > prevWav.length, 'final 必须用同一段累计的整段 PCM')
  h.reqs[2].resolve({ ok: true, text: '你好世界', isFinal: true, requestId: 'asr-4', latencyMs: 3 })
  await tick(); await tick()
  assert.equal(h.delivered.length, 1)
  assert.equal(h.delivered[0].text, '你好世界')
  assert.equal(h.delivered[0].turnBefore, 7)
  const fm = h.delivered[0].meta
  assert.ok(fm && typeof fm.epoch === 'string' && fm.epoch.length > 0, 'final 交付必须带非空页面 epoch')
  assert.equal(fm.utteranceId, 'u-' + fm.epoch + '-asr-4', 'final 幂等键应为 u-<epoch>-<res.requestId>')
  assert.equal(fm.seq, 1, '页面首个 final 的 seq 从 1 起')
  assert.ok(typeof fm.t0 === 'number' && Number.isFinite(fm.t0), 'final 交付必须携带有限数字 t0')

  ctrl.close()
  assert.ok(harness.created.revoked.includes('blob:fake-worklet-1'), 'close 必须 revokeObjectURL')
  assert.equal(node.disconnected, true, 'close 必须断开 worklet node')
  assert.ok(harness.created.srcDisconnected >= 1, 'close 必须断开 source node')
})

test('M5 客户端 VM：maxSegment 到点强制 final（maxSegment 事件也走 final 请求）', async () => {
  const harness = makeEngineHarness()
  const h = engineOpts(harness)
  const ctrl = await harness.createWorkletVadEngine(h.opts)
  const node = harness.created.nodes[0]
  const feed = (t, rms) => {
    h.setClock(t)
    const samples = new Float32Array(6144)
    samples.fill(0.2)
    node.port.onmessage({ data: { rms, frames: samples.length, samples } })
  }
  feed(0, 0.2)
  feed(15000, 0.2)
  assert.equal(h.reqs.length, 1, '达到 maxSegmentMs 必须立即 final')
  assert.equal(h.reqs[0].payload.isFinal, true)
  assert.equal(h.reqs[0].payload.requestId, 'asr-1')
  ctrl.close()
})

test('M5 客户端 VM：addModule 失败拒绝并 revokeObjectURL，供上层回退 MediaRecorder', async () => {
  const harness = makeEngineHarness()
  const h = engineOpts(harness, {
    actx: harness.makeActx({ audioWorklet: { addModule: async () => { throw new Error('addModule failed') } } }),
  })
  await assert.rejects(harness.createWorkletVadEngine(h.opts), /addModule failed/)
  assert.ok(harness.created.revoked.includes('blob:fake-worklet-1'), '失败也必须 revokeObjectURL')
  assert.equal(harness.created.nodes.length, 0, 'addModule 失败不得留下 worklet 节点')
})

test('M5 客户端 VM：默认参数 600ms 停顿在引擎里产 reopen（同段继续，不提前 final）', async () => {
  const harness = makeEngineHarness()
  const h = engineOpts(harness)
  const ctrl = await harness.createWorkletVadEngine(h.opts)
  const node = harness.created.nodes[0]
  const feed = (t, rms) => {
    h.setClock(t)
    const samples = new Float32Array(6144)
    samples.fill(rms >= 0.045 ? 0.2 : 0)
    node.port.onmessage({ data: { rms, frames: samples.length, samples } })
  }
  feed(0, 0.2)
  feed(400, 0.01)
  feed(800, 0.01)
  assert.equal(h.reqs.length, 1, '静音 400ms 发 preview')
  assert.equal(h.reqs[0].payload.isFinal, false)
  feed(1400, 0.01)
  assert.equal(h.reqs.length, 1, '静音 1000ms（< 1200ms）不得 final/discard')
  feed(1400, 0.2)
  assert.equal(ctrl.machine.stats().reopens, 1, '600ms 后再次发声必须 reopen 同一段')
  assert.equal(ctrl.machine.stats().segments, 1)
  assert.equal(ctrl.machine.stats().finals, 0)
  assert.equal(h.reqs.length, 1, 'reopen 不得发 final 请求')
  feed(1700, 0.2)
  feed(1700, 0.01)
  feed(2100, 0.01)
  assert.equal(h.reqs.length, 2, '再次静音 400ms 可再 preview')
  assert.equal(h.reqs[1].payload.isFinal, false)
  feed(2899, 0.01)
  assert.equal(h.reqs.length, 2, '静音 1199ms 仍不得 final')
  feed(2900, 0.01)
  assert.equal(h.reqs.length, 3, '静音 1200ms 才 final')
  assert.equal(h.reqs[2].payload.isFinal, true)
  assert.equal(ctrl.machine.stats().segments, 1)
  assert.equal(ctrl.machine.stats().reopens, 1)
  assert.equal(ctrl.machine.stats().finals, 1)
  ctrl.close()
})

test('M5 客户端 VM：空闲 10.24s 静音不进入 PCM；首段 preview/final WAV 只含本段；连续两段各自时长正确', async () => {
  const harness = makeEngineHarness()
  const h = engineOpts(harness)
  const ctrl = await harness.createWorkletVadEngine(h.opts)
  const node = harness.created.nodes[0]
  const STEP = 128
  const feedAt = (t, rms) => {
    h.setClock(t)
    const samples = new Float32Array(6144)
    samples.fill(rms >= 0.045 ? 0.2 : 0)
    node.port.onmessage({ data: { rms, frames: samples.length, samples } })
  }
  const wavDuration = (b64) => {
    const b = Buffer.from(b64, 'base64')
    return (b.length - 44) / 2 / 16000
  }
  // 80 帧空闲静音 = 10.24s，无段、无请求
  let t = 0
  for (let i = 0; i < 80; i += 1) { feedAt(t, 0.01); t += STEP }
  assert.equal(h.reqs.length, 0)
  // 8 帧语音 = 1.024s
  for (let i = 0; i < 8; i += 1) { feedAt(t, 0.2); t += STEP }
  // 继续静音帧直到 final（preview@+400ms，final@+1200ms）
  for (let i = 0; i < 14; i += 1) { feedAt(t, 0.01); t += STEP }
  assert.ok(h.reqs.length >= 2, '必须产生 preview 与 final，实际 ' + h.reqs.length)
  const prevReq = h.reqs.find((x) => x.payload.isFinal === false)
  const finReq = h.reqs.find((x) => x.payload.isFinal === true)
  assert.ok(prevReq && finReq)
  const prevDur = wavDuration(prevReq.payload.audio)
  const finDur = wavDuration(finReq.payload.audio)
  assert.ok(prevDur > 1.0 && prevDur < 2.2, 'preview WAV 只含本段（≈1.0~2.0s，不是 12s），实际 ' + prevDur.toFixed(3) + 's')
  assert.ok(finDur > 1.0 && finDur < 2.6, 'final WAV 只含本段（≈1.0~2.4s，不是 12s），实际 ' + finDur.toFixed(3) + 's')
  finReq.resolve({ ok: true, text: '第一段', isFinal: true, requestId: finReq.payload.requestId, latencyMs: 1 })
  await tick(); await tick()
  assert.equal(h.delivered.length, 1)
  assert.equal(h.delivered[0].text, '第一段')
  const m1 = h.delivered[0].meta
  assert.ok(m1 && typeof m1.epoch === 'string' && m1.epoch.length > 0, '第一段 final 带非空 epoch')
  assert.equal(m1.utteranceId, 'u-' + m1.epoch + '-' + finReq.payload.requestId, '第一段 final 幂等键用 u-<epoch>-<requestId>')
  assert.equal(m1.seq, 1, '第一段 final seq=1')
  // 第二段：再空闲 2.56s（20 帧），然后 4 帧语音（0.512s）+ 静音到 final
  const reqBefore = h.reqs.length
  for (let i = 0; i < 20; i += 1) { feedAt(t, 0.01); t += STEP }
  for (let i = 0; i < 4; i += 1) { feedAt(t, 0.2); t += STEP }
  for (let i = 0; i < 14; i += 1) { feedAt(t, 0.01); t += STEP }
  const seg2 = h.reqs.slice(reqBefore).find((x) => x.payload.isFinal === true)
  assert.ok(seg2, '第二段必须产生 final')
  const seg2Dur = wavDuration(seg2.payload.audio)
  assert.ok(seg2Dur > 0.45 && seg2Dur < 2.0, '第二段 final WAV 只含第二段（≈0.5~1.9s），实际 ' + seg2Dur.toFixed(3) + 's')
  assert.ok(seg2Dur < finDur + 0.3, '第二段不得累积第一段样本')
  seg2.resolve({ ok: true, text: '第二段', isFinal: true, requestId: seg2.payload.requestId, latencyMs: 1 })
  await tick(); await tick()
  assert.equal(h.delivered.length, 2)
  assert.equal(h.delivered[1].text, '第二段')
  const m2 = h.delivered[1].meta
  assert.ok(m2 && typeof m2.epoch === 'string' && m2.epoch.length > 0, '第二段 final 带非空 epoch')
  assert.equal(m2.epoch, m1.epoch, '同一页面/引擎 epoch 稳定')
  assert.equal(m2.utteranceId, 'u-' + m2.epoch + '-' + seg2.payload.requestId, '第二段 final 幂等键用 u-<epoch>-<requestId>')
  assert.equal(m2.seq, 2, '同一页面第二个 final seq 递增为 2')
  assert.notEqual(m1.utteranceId, m2.utteranceId, '不同 final 的幂等键必须不同')
  assert.ok(typeof m2.t0 === 'number' && Number.isFinite(m2.t0), '第二段 final 也带 t0')
  ctrl.close()
})

test('M5 客户端 VM：429/504/400 映射为中文可读提示，不显示英文 too many requests', async () => {
  const cases = [
    { res: { ok: false, status: 429, code: 'RATE_LIMITED', error: 'too many requests' }, want: '太快了，慢一点' },
    { res: { ok: false, status: 504, code: 'E_TIMEOUT_UPSTREAM', error: '听不清，再说一次' }, want: '听不清，再说一次' },
    { res: { ok: false, status: 400, code: 'E_BAD_REQUEST', error: 'bad request' }, want: '没听清，再说一次' },
    { res: { ok: false, status: 429, error: 'too many requests' }, want: '太快了，慢一点' },
  ]
  for (const c of cases) {
    const harness = makeEngineHarness()
    const h = engineOpts(harness, { previewEnabled: false })
    const ctrl = await harness.createWorkletVadEngine(h.opts)
    const node = harness.created.nodes[0]
    const feed = (t, rms) => {
      h.setClock(t)
      const samples = new Float32Array(6144)
      samples.fill(rms >= 0.045 ? 0.2 : 0)
      node.port.onmessage({ data: { rms, frames: samples.length, samples } })
    }
    feed(0, 0.2)
    feed(400, 0.01)
    feed(1100, 0.01)
    assert.equal(h.reqs.length, 1)
    assert.equal(h.reqs[0].payload.isFinal, true)
    h.reqs[0].resolve(c.res)
    await tick(); await tick()
    assert.ok(h.msgs.includes(c.want), '应提示 ' + c.want + '，实际 ' + JSON.stringify(h.msgs))
    assert.equal(h.msgs.some((m) => /too many requests|bad request/i.test(String(m))), false, '不得直接显示英文原始错误')
    assert.equal(h.delivered.length, 0, '失败不得 deliverText')
    ctrl.close()
  }
})

test('M5 客户端：内联 WORKLET_SOURCE 与 src/audio/capture.js 逐字符一致，且在无 window/document 的全局 VM 中可执行并回传 samples', () => {
  const m5 = loadInlinePure()
  assert.equal(m5.WORKLET_SOURCE, WORKLET_SOURCE, 'client.js 内联 WORKLET_SOURCE 必须与 src/audio/capture.js 逐字符一致')
  assert.equal(m5.WORKLET_PROCESSOR_NAME, WORKLET_PROCESSOR_NAME)
  const posted = []
  let registered = null
  class FakeAWP {
    constructor() { this.port = { postMessage: (m) => posted.push(m) } }
  }
  const ctx = {
    AudioWorkletProcessor: FakeAWP,
    registerProcessor: (name, cls) => { registered = { name, cls } },
    sampleRate: 48000,
    Float32Array,
    Number,
    Math,
  }
  vm.runInNewContext(WORKLET_SOURCE, ctx)
  assert.equal(registered.name, 'lysmor-rms-processor')
  const inst = new registered.cls()
  const block = new Float32Array(128).fill(0.25)
  for (let i = 0; i < 48; i += 1) assert.equal(inst.process([[block]]), true)
  assert.equal(posted.length, 1)
  assert.deepEqual(Object.keys(posted[0]).sort(), ['frames', 'rms', 'samples'])
  assert.equal(posted[0].frames, 6144)
  assert.ok(Math.abs(posted[0].rms - 0.25) < 1e-5)
  assert.equal(posted[0].samples.length, 6144)
  assert.ok(Math.abs(posted[0].samples[0] - 0.25) < 1e-5)
  assert.equal(WORKLET_SOURCE.includes('window.'), false)
  assert.equal(WORKLET_SOURCE.includes('document.'), false)
})
