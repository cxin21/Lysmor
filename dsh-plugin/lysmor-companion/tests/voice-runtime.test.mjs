/** 语音面运行时回归：真加载 lib/index.js、真调 apply() 注册出来的**真实路由**与 session/event 监听。
 * 上游用 stub fetch 替身（不打真网络），断言发出去的 URL/鉴权/请求体与回来的音频/文本都按契约走。
 * 覆盖：/voice/status、/voice/tts、/voice/asr、/voice/speak-mode、/voice/queue + 自动朗读监听。
 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-voice-rt-'))
}
const STATE_DIR = process.env.LYSMOR_COMPANION_DIR
const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')
const cfgEntry = path.join(here, '..', 'src', 'config.js')
const voiceEntry = path.join(here, '..', 'src', 'voice.js')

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
    writeHead(code) { this.statusCode = code },
    write() {},
    end(body) { this.body = body },
  }
}

function jsonReq(method, url, body) {
  const req = { method, url, headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59998 } }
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
  await def(jsonReq(opts.method || 'GET', pathname, opts.body), res)
  return { status: res.statusCode, json: (() => { try { return JSON.parse(String(res.body || '{}')) } catch { return null } })() }
}

test('语音路由与自动朗读：真 apply 后按契约打到 MiMo（stub）并回填可播放音频', async (t) => {
  const { loadConfig, saveConfig } = await import(pathToFileURL(cfgEntry).href)
  const { TTS_MODELS, ASR_MODEL } = await import(pathToFileURL(voiceEntry).href)
  const before = loadConfig()
  saveConfig({ voice: { enabled: true, apiKey: 'k-test', autoSpeak: true, tts: { mode: 'design' } } })
  // 绑定会话：自动朗读只处理绑定会话（状态文件由 index.js 的 STATE_DIR 读取）
  fs.mkdirSync(STATE_DIR, { recursive: true })
  fs.writeFileSync(path.join(STATE_DIR, 'session-state.json'), JSON.stringify({ __primary: 's-voice', 's-voice': { bound: true, rational: false } }), 'utf8')

  const seen = []
  const realFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (!u.includes('/chat/completions')) return Promise.reject(new Error('ECONNREFUSED (test stub)'))
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    seen.push({ url: u, headers: init && init.headers, body })
    if (body && body.model === ASR_MODEL) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '你好呀' } }] }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { audio: { data: 'QUJD' } } }] }) }
  }

  // 别的测试文件可能改过/清过 LYSMOR_COMPANION_DIR；这里在 import 前钉死成 STATE_DIR，
  // 否则新实例的 STATE_FILE 会回落到真实 ~/.dsh（本文件同时在隔离单跑与聚合跑下都要成立）。
  const prevEnv = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = STATE_DIR
  const routes = new Map()
  const listeners = new Map()
  const ctx = makeCtx(routes, listeners)
  t.after(() => {
    globalThis.fetch = realFetch; ctx.dispose(); saveConfig(before)
    if (prevEnv === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevEnv
  })
  const mod = await import(pathToFileURL(libEntry).href + '?v=' + Date.now())
  await mod.apply(ctx)

  const st = await call(routes, '/__lysmor-companion/voice/status')
  assert.equal(st.status, 200)
  assert.equal(st.json.ok, true)
  assert.equal(st.json.keyConfigured, true)
  assert.equal(st.json.tts.model, TTS_MODELS.design)

  const tts = await call(routes, '/__lysmor-companion/voice/tts', { method: 'POST', body: { text: '你回来啦' } })
  assert.equal(tts.status, 200, JSON.stringify(tts.json))
  assert.equal(tts.json.ok, true)
  assert.equal(tts.json.audio, 'QUJD')
  assert.equal(tts.json.mime, 'audio/mpeg')
  const ttsCall = seen.find((x) => x.body && x.body.model === TTS_MODELS.design)
  assert.ok(ttsCall, '必须真的向上游发 TTS 请求')
  assert.equal(ttsCall.url, 'https://api.xiaomimimo.com/v1/chat/completions')
  assert.equal(ttsCall.headers['api-key'], 'k-test')
  assert.equal(ttsCall.body.messages[1].content, '你回来啦')
  assert.equal(ttsCall.body.audio.format, 'mp3')

  const asr = await call(routes, '/__lysmor-companion/voice/asr', { method: 'POST', body: 'RIFFfake' })
  assert.equal(asr.status, 200, JSON.stringify(asr.json))
  assert.equal(asr.json.text, '你好呀')
  const asrCall = seen.find((x) => x.body && x.body.model === ASR_MODEL)
  assert.ok(asrCall, '必须真的向上游发 ASR 请求')
  assert.ok(String(asrCall.body.messages[0].content[0].input_audio.data).startsWith('data:audio/wav;base64,'))

  const mode = await call(routes, '/__lysmor-companion/voice/speak-mode', { method: 'POST', body: { session: 's-voice', on: false } })
  assert.equal(mode.json.voiceSpeak, false, '按会话关掉朗读必须落盘')
  await call(routes, '/__lysmor-companion/voice/speak-mode', { method: 'POST', body: { session: 's-voice', on: true } })

  const fn = (listeners.get('session/event') || [])[0]
  assert.ok(fn, '必须注册 session/event 监听（文本缓存）')
  const onMode = await call(routes, '/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-voice', mode: 'voice' } })
  assert.equal(onMode.json.mode, 'voice', '必须能开启语音会话模式（朗读门禁）')
  fn({ header: { id: 's-voice' } }, { type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'm-1', content: [{ type: 'text', text: '我在呀' }] } } })
  const turnFns = listeners.get('agent/turn-stopping') || []
  assert.ok(turnFns.length > 0, '必须注册 agent/turn-stopping 监听（轮末朗读）')
  for (const tf of turnFns) tf({ agent: { session: { id: 's-voice', ownEvents: () => [{ type: 'assistant/message', data: { turn: 1, message: { id: 'm-1', content: [{ type: 'text', text: '我在呀' }] } } }] } }, turn: 1 })
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 25))
    const q = await call(routes, '/__lysmor-companion/voice/queue?session=s-voice')
    if (q.json && Array.isArray(q.json.items) && q.json.items.length) {
      assert.equal(q.json.items[0].audio, undefined, '队列只放文本：合成交给浏览器端流式接口，避免服务端先跑一遍完整合成')
      assert.equal(q.json.items[0].text, '我在呀')
      // 每条回复下面的「读这一条」：宿主用 (session, messageId) 缓存合成，不需要客户端给文本
      const one = await call(routes, '/__lysmor-companion/voice/speak-message', { method: 'POST', body: { session: 's-voice', messageId: 'm-1' } })
      assert.equal(one.status, 200, JSON.stringify(one.json))
      assert.equal(one.json.audio, 'QUJD')
      const none = await call(routes, '/__lysmor-companion/voice/speak-message', { method: 'POST', body: { session: 's-voice', messageId: 'm-missing' } })
      assert.equal(none.status, 404, '没有文本缓存时必须如实 404，不得假装成功')
      assert.ok(String(none.json.error).length > 4)
      return
    }
  }
  assert.fail('自动朗读没有把音频放进播放队列')
})

test('流式朗读路由：POST /voice/stream 走 mimo-v2.5-tts SSE，按块回 pcm 并收尾 done', async (t) => {
  const { loadConfig, saveConfig } = await import(pathToFileURL(cfgEntry).href)
  const { TTS_MODELS, HER_VOICE_PROMPT } = await import(pathToFileURL(voiceEntry).href)
  const before = loadConfig()
  saveConfig({ voice: { enabled: true, apiKey: 'k-stream', autoSpeak: false } })
  const seen = []
  const realFetch = globalThis.fetch
  // 两段 PCM16 样例：0x0100,0x0200 / 0x0300,0x0400（little-endian 小端）
  const pcm1 = Buffer.from([0x00, 0x01, 0x00, 0x02]).toString('base64')
  const pcm2 = Buffer.from([0x00, 0x03, 0x00, 0x04]).toString('base64')
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (!u.includes('/chat/completions')) return realFetch(url, init)
    const body = init && init.body ? JSON.parse(String(init.body)) : null
    seen.push({ url: u, headers: init && init.headers, body })
    const lines = [
      'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm1 } } }] }),
      'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcm2 } } }] }),
      'data: [DONE]',
    ].join('\n\n') + '\n\n'
    const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(lines)); c.close() } })
    return { ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) }, body: stream }
  }
  const prevEnv = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = STATE_DIR
  const routes = new Map()
  const listeners = new Map()
  const ctx = makeCtx(routes, listeners)
  t.after(() => { globalThis.fetch = realFetch; ctx.dispose(); saveConfig(before); if (prevEnv === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prevEnv })
  const mod = await import(pathToFileURL(libEntry).href + '?v=stream-' + Date.now())
  await mod.apply(ctx)
  const handler = routes.get('/__lysmor-companion/voice/stream')
  assert.ok(handler, '必须注册 /voice/stream 路由')
  const writes = []
  const res = {
    statusCode: 0, headers: {}, writableEnded: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code, h) { this.statusCode = code; Object.assign(this.headers, h || {}) },
    write(s) { writes.push(String(s)) },
    end() { this.writableEnded = true },
    on() {},
  }
  const req = jsonReq('POST', '/__lysmor-companion/voice/stream', { text: '你回来啦' })
  await handler(req, res)
  assert.equal(res.statusCode, 200)
  assert.match(String(res.headers['content-type']), /text\/event-stream/)
  const events = writes.join('').split('\n\n').map((s) => s.trim()).filter(Boolean).map((s) => { try { return JSON.parse(s.replace(/^data:\s*/, '')) } catch { return null } }).filter(Boolean)
  assert.ok(events.some((e) => e.ready === true), '必须先发 ready 帧')
  assert.deepEqual(events.filter((e) => e.pcm).map((e) => e.pcm), [pcm1, pcm2], '每个音频分块都要原样转发')
  assert.ok(events.some((e) => e.done === true && e.chunks === 2), '收尾要带 done 与分块数')
  const call0 = seen.find((x) => x.body && x.body.stream === true)
  assert.ok(call0, '必须真的向上游发流式请求')
  assert.equal(call0.body.model, TTS_MODELS.design, '默认按自定义音色 voicedesign 走流式，不再硬编码预置音色')
  assert.ok(String(call0.body.messages[0].content).includes(HER_VOICE_PROMPT), '流式 user 消息带她的自定义音色描述')
  assert.equal(call0.body.audio.format, 'pcm16')
  assert.equal(call0.headers['api-key'], 'k-stream')
  // 缺文本必须 400，不假装成功
  const badRes = { statusCode: 0, headers: {}, setHeader() {}, writeHead(c) { this.statusCode = c }, write() {}, end(b) { this.body = b } }
  await handler(jsonReq('POST', '/__lysmor-companion/voice/stream', {}), badRes)
  assert.equal(badRes.statusCode, 400)
})
