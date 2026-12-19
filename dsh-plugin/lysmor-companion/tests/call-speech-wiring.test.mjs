/** v5 通话语音端到端接线回归（假宿主、真 apply/路由）：
 *  - 通话分支模式下 W 完成轮必须入 TTS 队列（短 speakable，不读全文）；
 *  - 即使 turn-stopping 缺失，turn/end completed 也兜底入队且幂等；
 *  - “停/别说了”只停朗读不 cancel 任务；“取消”才调用 agent.cancel；
 *  - 已接受工作指令立即入队模板 ack，不等 W 完成。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
// config.js 的 CONFIG_PATH 在首次 import 时固化：全部用例共享一个临时配置目录，避免用旧路径。
const SHARED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-call-v5-'))
fs.mkdirSync(path.join(SHARED_DIR, 'fish_runtime'), { recursive: true })
test.after(() => { try { fs.rmSync(SHARED_DIR, { recursive: true, force: true }) } catch { /* ignore */ } })

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => {
    for (const fn of listeners.get(name) || []) {
      if (name === 'session/event') await fn(a, b)
      else await fn(a)
    }
  }
  return listeners
}

let loadSeq = 0
async function loadPlugin(opts = {}) {
  const dir = SHARED_DIR
  const sid = 's-call-v5'
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: sid, [sid]: { bound: true, rational: false } }), 'utf8')
  const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
  const cfgPath = cfgMod.CONFIG_PATH
  let oldCfg = null
  try { oldCfg = fs.readFileSync(cfgPath, 'utf8') } catch { oldCfg = null }
  try {
    fs.mkdirSync(path.dirname(cfgPath), { recursive: true })
    fs.writeFileSync(cfgPath, JSON.stringify({
      schemaVersion: 4,
      bridge: { port: 18792, fishRuntimeDir: path.join(dir, 'fish_runtime') },
      model: { provider: 'test', model: 'test-model' },
      voice: { enabled: true, apiKey: 'k-test', autoSpeak: true },
      callBranches: { enabled: true, provider: 'fork', speechMode: 'local' },
    }), 'utf8')
  } catch { /* ignore */ }
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const steerCalls = []
  const cancelCalls = []
  const followupCalls = []
  const injectCalls = []
  const llmCalls = []
  const activationCalls = []
  const events = []
  const session = { id: sid, header: { id: sid }, seq: 1, ownEvents: () => events }
  const agent = {
    id: sid, session,
    steer(msg) { steerCalls.push(msg); return true },
    followup(msg) { followupCalls.push(msg); return true },
    inject(msg) { injectCalls.push(msg); return true },
    cancel(cause, opts) { cancelCalls.push({ cause, opts }); return Promise.resolve(true) },
  }
  const subagents = {
    getProvider(name) { return name === 'fork' ? { continuable: true, inheritsParentContext: true } : null },
    async startActivation(req) { activationCalls.push(req); throw new Error('not expected in fast-path test') },
    async sendMessage() { throw new Error('not expected in fast-path test') },
    interrupt() {},
  }
  const llm = opts.llmDecision ? {
    async stream(req) {
      llmCalls.push(req)
      return (async function* () { yield { type: 'text-delta', text: JSON.stringify(opts.llmDecision) } })()
    },
  } : null
  const h = makeFakeCtx({ services: { agents: { get: (id) => (id === sid ? agent : null) }, subagents, llm } })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?callv5=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try {
      if (oldCfg === null) fs.rmSync(cfgPath, { force: true })
      else { fs.mkdirSync(path.dirname(cfgPath), { recursive: true }); fs.writeFileSync(cfgPath, oldCfg, 'utf8') }
    } catch { /* ignore */ }
  }
  const mode = await h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
  assert.equal(mode.status, 200, mode.body)
  const queue = async () => {
    const r = await h.call('/__lysmor-companion/voice/queue?session=' + sid)
    assert.equal(r.status, 200, r.body)
    return r.json.items || []
  }
  return { h, sid, agent, session, events, steerCalls, cancelCalls, followupCalls, injectCalls, llmCalls, activationCalls, queue, cleanup }
}

const assistantEvent = (turn, id, text) => ({ type: 'assistant/message', data: { turn, message: { id, role: 'assistant', content: [{ type: 'text', text }] } } })
const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms))

test('分支通话 W turn-stopping 立即产出短 final 语音（不是只有文字）', async () => {
  const e = await loadPlugin()
  try {
    const long = '已经查到了，周三下午三点有两个空位。第一家是林医生，第二家是陈医生。\n\n' + '详细解释在屏幕上。'.repeat(40)
    e.events.push(assistantEvent(7, 'm7', long))
    await e.h.ctx.emit('agent/turn-stopping', { agent: e.agent, turn: 7 })
    await wait()
    const items = await e.queue()
    const texts = items.filter(x => x && typeof x.text === 'string' && !x.cut).map(x => x.text)
    assert.ok(texts.length >= 1 && texts.length <= 2, JSON.stringify(items))
    const joined = texts.join('')
    assert.ok(joined.includes('周三下午三点'))
    assert.ok(joined.length < long.length, '不能照读全文')
    // 同轮 turn/end 不重复入队
    await e.h.ctx.emit('session/event', e.session, { type: 'turn/end', data: { turn: 7, reason: { kind: 'completed' } } })
    await wait()
    const after = (await e.queue()).filter(x => x && typeof x.text === 'string' && !x.cut)
    assert.equal(after.length, texts.length)
  } finally { e.cleanup() }
})

test('turn-stopping 缺失时 turn/end completed 兜底入队，同样幂等', async () => {
  const e = await loadPlugin()
  try {
    e.events.push(assistantEvent(8, 'm8', '改好了，周三下午三点，林医生。'))
    await e.h.ctx.emit('session/event', e.session, { type: 'turn/end', data: { turn: 8, reason: { kind: 'completed' } } })
    await wait()
    const items = (await e.queue()).filter(x => x && typeof x.text === 'string' && !x.cut)
    assert.equal(items.length, 1, JSON.stringify(items))
    assert.ok(items[0].text.includes('周三下午三点'))
    await e.h.ctx.emit('agent/turn-stopping', { agent: e.agent, turn: 8 })
    await wait()
    assert.equal((await e.queue()).filter(x => x && typeof x.text === 'string' && !x.cut).length, 1)
  } finally { e.cleanup() }
})

test('已接受工作指令立即入队模板 ack，与 W 结果分离', async () => {
  const e = await loadPlugin()
  try {
    const r = await e.h.call('/__lysmor-companion/voice/say', {
      method: 'POST',
      body: {
        session: e.sid, text: '小满，帮我查一下今天的日程', utteranceId: 'u-ack-1',
        addressee: { inCall: true, wakeWord: true, ownerScore: 0.92, duringPlayback: false, echoRisk: 0, speechMs: 1200 },
      },
    })
    assert.equal(r.status, 200, r.body)
    const j = r.json
    assert.ok(j.route, JSON.stringify(j))
    assert.equal(j.route.route, 'work', JSON.stringify(j))
    assert.equal(j.admission.result, 'steered', JSON.stringify(j))
    assert.equal(e.steerCalls.length, 1)
    await wait()
    const ackItems = (await e.queue()).filter(x => x && x.kind === 'ack')
    assert.equal(ackItems.length, 1, JSON.stringify(await e.queue()))
    assert.equal(ackItems[0].text, '好，我看一下。')
  } finally { e.cleanup() }
})

test('“别说了”仅停播不 cancel 任务；“取消”才 cancel', async () => {
  const e = await loadPlugin()
  try {
    const base = { session: e.sid, addressee: { inCall: true, wakeWord: false, ownerScore: 0.9, duringPlayback: true, echoRisk: 0, speechMs: 900 } }
    const r1 = await e.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { ...base, text: '别说了', utteranceId: 'u-yield-1' } })
    assert.equal(r1.status, 200, r1.body)
    const j1 = r1.json
    assert.equal(j1.route.route, 'stop', JSON.stringify(j1))
    assert.equal(j1.admission.why, 'stop-speaking-only')
    assert.equal(e.cancelCalls.length, 0, '停朗读不得取消任务')
    const ack1 = (await e.queue()).filter(x => x && x.kind === 'ack')
    assert.ok(ack1.some(x => x.text === '好，停了。'))

    const r2 = await e.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { ...base, text: '取消', utteranceId: 'u-cancel-1' } })
    assert.equal(r2.status, 200, r2.body)
    const j2 = r2.json
    assert.equal(j2.route.route, 'stop', JSON.stringify(j2))
    assert.notEqual(j2.admission.why, 'stop-speaking-only')
    assert.equal(e.cancelCalls.length, 1, '取消任务必须走 cancel')
    assert.equal(e.cancelCalls[0].opts.keepInbox, true)
    await wait()
    const ack2 = (await e.queue()).filter(x => x && x.kind === 'ack')
    assert.ok(ack2.some(x => x.text === '好，我先让它停下。'), JSON.stringify(ack2))
  } finally { e.cleanup() }
})

test('带唤醒词的别说了/取消任务/帮我记一下走正确动作；裸停一下与停词不 cancel 任务', async () => {
  const e = await loadPlugin()
  try {
    const base = { session: e.sid, addressee: { inCall: true, wakeWord: false, ownerScore: 0.9, duringPlayback: true, echoRisk: 0, speechMs: 900 } }
    const say = (text, utteranceId) => e.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { ...base, text, utteranceId } })
    const r1 = await say('小满，别说了。', 'u-v-yield-1')
    assert.equal(r1.status, 200, r1.body)
    assert.equal(r1.json.route.route, 'stop', JSON.stringify(r1.json))
    assert.equal(r1.json.admission.why, 'stop-speaking-only', JSON.stringify(r1.json))
    assert.equal(e.cancelCalls.length, 0)
    const r2 = await say('停一下。', 'u-v-yield-2')
    assert.equal(r2.status, 200, r2.body)
    assert.equal(r2.json.route.route, 'stop', JSON.stringify(r2.json))
    assert.equal(r2.json.admission.why, 'stop-speaking-only', 'gate 快路径不得把停一下当 cancel')
    assert.equal(e.cancelCalls.length, 0)
    const r3 = await say('小满，取消任务。', 'u-v-cancel-1')
    assert.equal(r3.status, 200, r3.body)
    assert.equal(r3.json.route.route, 'stop', JSON.stringify(r3.json))
    assert.notEqual(r3.json.admission.why, 'stop-speaking-only')
    assert.equal(e.cancelCalls.length, 1)
    const r4 = await say('取消任务。', 'u-v-cancel-2')
    assert.equal(r4.status, 200, r4.body)
    assert.equal(r4.json.route.route, 'stop', JSON.stringify(r4.json))
    assert.equal(e.cancelCalls.length, 2)
    const steerBefore = e.steerCalls.length
    const followBefore = e.followupCalls.length
    const r5 = await say('小满，帮我记一下，明天要交报告。', 'u-v-note-1')
    assert.equal(r5.status, 200, r5.body)
    assert.equal(r5.json.route.route, 'note', JSON.stringify(r5.json))
    assert.equal(r5.json.admission.action, 'inject', JSON.stringify(r5.json))
    assert.equal(e.injectCalls.length, 1)
    assert.equal(e.steerCalls.length, steerBefore, 'note 不得 steer W')
    assert.equal(e.followupCalls.length, followBefore, 'note 不得作为新任务排队')
    assert.equal(e.cancelCalls.length, 2, 'note 不得取消 W 当前轮')
    await wait()
    const ack = (await e.queue()).filter(x => x && x.kind === 'ack')
    assert.ok(ack.some(x => x.text === '好，我记下了。'), JSON.stringify(ack))
  } finally { e.cleanup() }
})

test('灰区走轻量热控制分类器（短 prompt、无冷 fork），不回落成默认 work', async () => {
  const e = await loadPlugin({ llmDecision: { target: 'her', respond: true, route: 'work', action: 'steer_work', confidence: 0.9, reason: '修改当前任务' } })
  try {
    const r = await e.h.call('/__lysmor-companion/voice/say', {
      method: 'POST',
      body: {
        session: e.sid, text: '把那个东西挪一下', utteranceId: 'u-grey-1',
        addressee: { inCall: true, wakeWord: false, ownerScore: 0.2, duringPlayback: false, echoRisk: 0, speechMs: 900 },
      },
    })
    assert.equal(r.status, 200, r.body)
    const j = r.json
    assert.ok(j.route, JSON.stringify(j))
    assert.equal(j.route.route, 'work', JSON.stringify(j))
    assert.equal(j.route.source, 'model', JSON.stringify(j))
    assert.equal(e.steerCalls.length, 1)
    assert.equal(e.llmCalls.length, 1, '灰区先走轻量分类器')
    assert.equal(e.llmCalls[0].purpose, 'call-control')
    assert.equal(e.activationCalls.length, 0, '轻量分类器成功时不得冷 fork 子代理分支')
    await wait()
    const ack = (await e.queue()).filter(x => x && x.kind === 'ack')
    assert.equal(ack.length, 1)
    assert.equal(ack[0].text, '好，我看一下。')
  } finally { e.cleanup() }
})
