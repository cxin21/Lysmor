/** P1 流式朗读运行时回归：真 apply() 后，agent/assistant-stream 帧进句切分器并逐句入队；
 * 朗读只在「语音对话进行中」（voice/session-mode = voice）发生；工作轮（出现工具调用）不念中间说明，
 * 轮末只念最后一条；assistant/message 只缓存文本不再直接朗读；队列游标按 seq 走（init=1 不回放）。 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 首句压窗口在测试里压到 5ms（生产默认 200ms），避免用真实等待换稳定性。
process.env.LYSMOR_SPEECH_GRACE_MS = '5'
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-vstream-'))
}
const STATE_DIR = process.env.LYSMOR_COMPANION_DIR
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
    origin: 'http://127.0.0.1:59998',
    register: (def) => { routes.set(def.path, def.handler); return () => {} },
    registerUpgrade: () => {},
  }
  return ctx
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

test('P1：流式逐句入队、工作轮不念中间说明、轮末只念最后一条、队列 seq 游标', async (t) => {
  const { loadConfig, saveConfig } = await import(pathToFileURL(cfgEntry).href)
  const before = loadConfig()
  saveConfig({ voice: { enabled: true, apiKey: 'k-stream-test', autoSpeak: true, tts: { mode: 'design' } } })
  fs.mkdirSync(STATE_DIR, { recursive: true })
  fs.writeFileSync(path.join(STATE_DIR, 'session-state.json'), JSON.stringify({ __primary: 's-stream', 's-stream': { bound: true, rational: false } }), 'utf8')
  const prevEnv = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = STATE_DIR
  const oldFetch = globalThis.fetch
  // 轮末兜底里还会跑「轮次写回鱼脑」：这里所有 fetch 立即失败，绝不打真网络。
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map()
  const listeners = new Map()
  const ctx = makeCtx(routes, listeners)
  t.after(() => {
    globalThis.fetch = oldFetch
    ctx.dispose()
    saveConfig(before)
    if (prevEnv === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevEnv
  })
  const mod = await import(pathToFileURL(libEntry).href + '?v=stream-test-' + Date.now())
  await mod.apply(ctx)

  const streamFns = listeners.get('agent/assistant-stream') || []
  assert.ok(streamFns.length > 0, '必须注册 agent/assistant-stream 监听（P1 流式朗读）')
  const sessionFns = listeners.get('session/event') || []
  assert.ok(sessionFns.length > 0, '必须保留 session/event 监听（文本缓存与轮次写回）')
  const turnFns = listeners.get('agent/turn-stopping') || []
  assert.ok(turnFns.length > 0, '必须注册 agent/turn-stopping 监听（轮末朗读最后一条）')
  const emitStream = (sid, frame) => { for (const fn of streamFns) fn({ agent: { session: { id: sid } }, frame }) }
  const emitMsg = (sid, data) => { for (const fn of sessionFns) fn({ header: { id: sid } }, { type: 'assistant/message', data }) }
  const emitTurn = (sid, turn, events) => { for (const fn of turnFns) fn({ agent: { session: { id: sid, ownEvents: () => events } }, turn }) }

  // 未进入语音会话：任何流式文本都不入队（不是所有回复都转语音）
  const init = await call(routes, '/__lysmor-companion/voice/queue?session=s-stream&init=1')
  assert.equal(init.status, 200)
  assert.deepEqual(init.json.items, [], 'init=1 不得回放旧条目')
  let cursor = init.json.cursor
  assert.equal(typeof cursor, 'number')

  const takeSince = async (sid) => {
    const r = await call(routes, '/__lysmor-companion/voice/queue?session=' + (sid || 's-stream') + '&since=' + cursor)
    assert.equal(r.status, 200)
    if (typeof r.json.cursor === 'number' && (!sid || sid === 's-stream')) cursor = Math.max(cursor, r.json.cursor)
    return (r.json.items || [])
  }

  emitStream('s-stream', { type: 'start', attemptId: 'pre1', revision: 1, turn: 99, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'pre1', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '这句话在语音会话之外，不该被念出来。' } })
  emitStream('s-stream', { type: 'end', attemptId: 'pre1', revision: 1, index: 1, outcome: { kind: 'committed' } })
  await wait(30)
  assert.deepEqual(await takeSince(), [], '非语音会话（mode=off）必须零朗读')

  // 进入语音会话
  const on = await call(routes, '/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-stream', mode: 'voice' } })
  assert.equal(on.status, 200)
  assert.equal(on.json.mode, 'voice', 'session-mode 必须记住语音会话已开启')

  // start + 第一段 text-delta：够一句（压过短窗口后）立刻入队，不等整条回复写完。
  // 新 splitForSpeech 为前缀稳定性，非 final 时末尾终止符待定；带上下一句开头让首句定稿吐出。
  emitStream('s-stream', { type: 'start', attemptId: 'a1', revision: 1, turn: 1, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'a1', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '我在小屋的桌边翻日记呢。窗外的光慢慢暗下来了。' } })
  await wait(30)
  const first = await takeSince()
  assert.equal(first.length, 1, '第一句够门槛就入队，不等 end 帧')
  assert.equal(first[0].text, '我在小屋的桌边翻日记呢。')
  assert.equal(first[0].audio, undefined, '队列只放文本，合成仍在浏览器端流式接口')

  // 非 text-delta（reasoning）不得入队
  emitStream('s-stream', { type: 'chunk', attemptId: 'a1', revision: 1, index: 1, time: 2, chunk: { type: 'reasoning-delta', index: 0, text: '想一想' } })
  await wait(10)
  assert.deepEqual(await takeSince(), [], '思考内容不得朗读')

  // 未到 threshold / 无标点：先攒着（上一段末尾的待定终止符也仍挂在 overhang）；end 帧 flush 出剩余句
  emitStream('s-stream', { type: 'chunk', attemptId: 'a1', revision: 1, index: 2, time: 3, chunk: { type: 'text-delta', index: 0, text: '今天想写点东西' } })
  assert.deepEqual(await takeSince(), [], '还没 flush 之前不能吐半句')
  emitStream('s-stream', { type: 'end', attemptId: 'a1', revision: 1, index: 3, outcome: { kind: 'committed', eventType: 'assistant/message', seq: 9 } })
  const tail = await takeSince()
  assert.equal(tail.length, 1)
  assert.equal(tail[0].text, '窗外的光慢慢暗下来了。今天想写点东西', 'end 帧 flush：待定的上句 + 无标点尾句并成一片')

  // assistant/message 只缓存文本，不直接朗读；同一轮已念过 → 轮末也不重念
  const turn1 = [{ type: 'assistant/message', data: { turn: 1, message: { id: 'm-1', content: [{ type: 'text', text: '我在小屋的桌边翻日记呢。窗外的光慢慢暗下来了。今天想写点东西' }] } } }]
  emitMsg('s-stream', { turn: 1, step: 1, message: { id: 'm-1', content: [{ type: 'text', text: '我在小屋的桌边翻日记呢。窗外的光慢慢暗下来了。今天想写点东西' }] } })
  assert.deepEqual(await takeSince(), [], 'assistant/message 不得直接入队（朗读统一在轮末判定）')
  emitTurn('s-stream', 1, turn1)
  assert.deepEqual(await takeSince(), [], '已按句念过的轮次不得整条重念')

  // 工作轮：中间说明已开口 → 工具调用立刻 cut；整轮不念中间文本；轮末只念最后一条
  emitStream('s-stream', { type: 'start', attemptId: 'a2', revision: 1, turn: 2, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'a2', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '我先看看这两处代码，然后再动手改。然后' } })
  await wait(30)
  assert.equal((await takeSince()).length, 1, '压窗口过后先出声（若后面没有工具调用就是正常回复）')
  emitStream('s-stream', { type: 'chunk', attemptId: 'a2', revision: 1, index: 1, time: 2, chunk: { type: 'tool-call-delta', index: 0, id: 't1', name: 'read', argumentsDelta: '{}' } })
  const cut = await takeSince()
  assert.equal(cut.length, 1, '工具调用必须发打断，清掉未播')
  assert.equal(cut[0].cut, true, '打断用 {cut:true} 表达')
  emitStream('s-stream', { type: 'chunk', attemptId: 'a2', revision: 1, index: 2, time: 3, chunk: { type: 'text-delta', index: 0, text: '这是工作过程中的说明，不该朗读。' } })
  emitStream('s-stream', { type: 'end', attemptId: 'a2', revision: 1, index: 3, outcome: { kind: 'committed' } })
  const workTail = await takeSince()
  assert.deepEqual(workTail.filter((x) => x.text), [], '工作轮的中间说明一律不朗读')
  const turn2 = [
    { type: 'user/message', data: { turn: 2, content: [{ type: 'text', text: '改一下' }] } },
    { type: 'assistant/message', data: { turn: 2, message: { id: 'm-2a', content: [{ type: 'text', text: '我先看看这两处代码，然后再动手改。' }] } } },
    { type: 'assistant/message', data: { turn: 2, message: { id: 'm-2b', content: [{ type: 'text', text: '改好了，两处都收口了。' }] } } },
  ]
  emitTurn('s-stream', 2, turn2)
  const final = await takeSince()
  const finalText = final.filter((x) => x.text)
  assert.equal(finalText.length, 1, '轮末只念最后一条')
  assert.equal(finalText[0].text, '改好了，两处都收口了。')

  // 切到视频通话：同一条 DSH 通话链路继续自动朗读（不 cut）
  const vid = await call(routes, '/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-stream', mode: 'video' } })
  assert.equal(vid.json.mode, 'video')
  const vidCut = await takeSince()
  assert.equal(vidCut.length, 0, '切到视频通话不应打断朗读')
  emitStream('s-stream', { type: 'start', attemptId: 'a3', revision: 1, turn: 3, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'a3', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '视频通话期间这句话也要念出来。然后' } })
  await wait(30)
  const vidSpeak = await takeSince()
  assert.equal(vidSpeak.filter((x) => x.text).length, 1, '视频通话期间继续自动朗读')

  // 离开通话（off）：立刻打断并清队列，之后不再朗读
  const off = await call(routes, '/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-stream', mode: 'off' } })
  assert.equal(off.json.mode, 'off')
  const offCut = await takeSince()
  assert.equal(offCut.length, 1)
  assert.equal(offCut[0].cut, true, '离开通话必须打断语音')
  emitStream('s-stream', { type: 'start', attemptId: 'a4', revision: 1, turn: 4, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'a4', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '挂断以后这句话不该被念。' } })
  await wait(30)
  assert.deepEqual((await takeSince()).filter((x) => x.text), [], '离开通话后零朗读')

  // 回到语音会话：恢复朗读
  await call(routes, '/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-stream', mode: 'voice' } })
  emitStream('s-stream', { type: 'start', attemptId: 'a5', revision: 1, turn: 5, step: 1 })
  emitStream('s-stream', { type: 'chunk', attemptId: 'a5', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '回来以后我们继续说话吧，我在听呢。你说吧。' } })
  await wait(30)
  const back = await takeSince()
  assert.equal(back.filter((x) => x.text).length, 1, '回到语音会话后必须恢复朗读')

  // 未绑定会话：零朗读（流式与轮末都不入队）
  emitStream('s-other', { type: 'start', attemptId: 'b1', revision: 1, turn: 1, step: 1 })
  emitStream('s-other', { type: 'chunk', attemptId: 'b1', revision: 1, index: 0, time: 1, chunk: { type: 'text-delta', index: 0, text: '别的会话不该被朗读出来的句子。' } })
  emitStream('s-other', { type: 'end', attemptId: 'b1', revision: 1, index: 1, outcome: { kind: 'abandoned' } })
  emitTurn('s-other', 1, [{ type: 'assistant/message', data: { turn: 1, message: { id: 'mx', content: [{ type: 'text', text: '未绑定会话不朗读。' }] } } }])
  const other = await call(routes, '/__lysmor-companion/voice/queue?session=s-other')
  assert.deepEqual(other.json.items, [], '未绑定会话零朗读')

  // 会话模式可回读；speak-mode 仍只接受 POST
  const got = await call(routes, '/__lysmor-companion/voice/session-mode?session=s-stream')
  assert.equal(got.json.mode, 'voice')
  const mode = await call(routes, '/__lysmor-companion/voice/speak-mode')
  assert.equal(mode.status, 405, 'speak-mode 只接受 POST')
})
