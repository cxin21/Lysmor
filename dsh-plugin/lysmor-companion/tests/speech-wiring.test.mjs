/** M2-4 服务端朗读接线回归（设计 §3.3/§3.7/§3.9/§5.2、§8 S-03/S-04/S-05）：
 * 真加载 src/index.js + 真 apply + 真路由/监听，覆盖：
 * 1) config 默认值、normalizeConfig 值域归一、resolveVoice 透传；
 * 2) 流式 splitForSpeech：grace、sentenceId/chars、speech/queued 无正文、轮末去重；
 * 3) 工具轮：旁白入队后 tool-call-delta 立即 cut + speech/cut，后续 text-delta 忽略，轮末只念 final；
 * 4) 工具→无收尾不写回（completed），中止轮仍 source=stop 写回；
 * 5) 写回 = 已播 ∪ final（不重复、顺序正确），未播 commentary 不进写回；
 * 6) POST /voice/played 405/400/200、playbackState 快照、不发布 speech/cut、partial 写回截断片段+完整 final；
 * 7) frame end 清理 streamSpeech/pending 定时器、spokeTurns 不重念、thinking 不泄漏、env grace 优先。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { splitForSpeech } from '../src/speech/splitter.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
// config.js 的 CONFIG_DIR/CONFIG_PATH 在进程内首次 import 时固化。全量 tests/index.js 下
// config.test.mjs 等可能已先导入 config.js（绑到它们的临时目录），这里直接沿用已固化的
// CONFIG_PATH 作为共享配置路径；每个用例经 withSharedConfig 保存原字节→写测试配置→恢复。
const OWN_CFG_DIR = !process.env.LYSMOR_COMPANION_DIR
if (OWN_CFG_DIR) process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speech-cfg-'))
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const voiceMod = await import(pathToFileURL(path.join(SRC, 'voice.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH
const SHARED_CFG_DIR = cfgMod.CONFIG_DIR
const FISH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speech-fish-'))
fs.mkdirSync(path.join(FISH_DIR, 'fish_runtime'), { recursive: true })
const BASE_CONFIG = {
  bridge: { port: 18792, fishRuntimeDir: path.join(FISH_DIR, 'fish_runtime') },
  voice: { enabled: true, apiKey: 'k-speech-test', autoSpeak: true, graceMs: 30 },
}
function writeSharedConfig(obj) {
  fs.mkdirSync(path.dirname(SHARED_CONFIG_PATH), { recursive: true })
  fs.writeFileSync(SHARED_CONFIG_PATH, JSON.stringify(obj, null, 2), 'utf8')
}
/** 临时改共享（已固化路径的）config.json：只允许写 tmp 下；保存原字节、写 BASE_CONFIG+patch、结束恢复。 */
async function withSharedConfig(patch, fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'withSharedConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    const base = JSON.parse(JSON.stringify(BASE_CONFIG))
    for (const [k, v] of Object.entries(patch || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v)) base[k] = Object.assign({}, base[k] || {}, v)
      else base[k] = v
    }
    writeSharedConfig(base)
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}
function voiceTest(name, fn) { return test(name, () => withSharedConfig({}, fn)) }
test.after(() => {
  try { fs.rmSync(FISH_DIR, { recursive: true, force: true }) } catch { /* ignore */ }
  if (OWN_CFG_DIR) { try { fs.rmSync(SHARED_CFG_DIR, { recursive: true, force: true }) } catch { /* ignore */ } }
})

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => {
    for (const fn of listeners.get(name) || []) {
      if (name === 'session/event') await fn(a, b)
      else await fn(a, async () => b || { kind: 'enter', messages: [] })
    }
  }
  return listeners
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speech-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?speech=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { h, dir, mod, cleanup, seam: h.ctx.__lysmorTest }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

function readOutbox(dir) {
  const shard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
  try {
    return fs.readFileSync(shard, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}

async function setupSpeech(opts) {
  const o = opts || {}
  const sid = o.sid || 's-speech'
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: o.services || {} })
  const { h, seam, dir } = env
  const events = []
  const session = { id: sid, header: { id: sid }, ownEvents: () => events }
  const agent = { session }
  const mode = await h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
  assert.equal(mode.status, 200, mode.body)
  const emitStream = async (frame) => { await h.ctx.emit('agent/assistant-stream', { agent, frame }) }
  const start = async (attemptId, turn) => emitStream({ type: 'start', attemptId, turn })
  const chunk = async (attemptId, text) => emitStream({ type: 'chunk', attemptId, chunk: { type: 'text-delta', text } })
  const toolChunk = async (attemptId, name) => emitStream({ type: 'chunk', attemptId, chunk: { type: 'tool-call-delta', name, argumentsDelta: '{}' } })
  const end = async (attemptId) => emitStream({ type: 'end', attemptId, outcome: { kind: 'committed' } })
  const emitEvent = async (ev) => { events.push(ev); await h.ctx.emit('session/event', session, ev) }
  const turnStopping = async (turn) => { await h.ctx.emit('agent/turn-stopping', { agent, turn }) }
  const queue = async () => {
    const r = await h.call('/__lysmor-companion/voice/queue?session=' + sid)
    assert.equal(r.status, 200, r.body)
    return r.json
  }
  const queueTexts = async () => ((await queue()).items || []).filter((x) => x && typeof x.text === 'string')
  const busEvents = () => seam.eventBus.replayFrom('').events
  return { env, h, seam, dir, sid, events, session, agent, emitStream, start, chunk, toolChunk, end, emitEvent, turnStopping, queue, queueTexts, busEvents }
}

const assistantEvent = (turn, id, text) => ({ type: 'assistant/message', data: { turn, message: { id, role: 'assistant', content: [{ type: 'text', text }] } } })
const userEvent = (turn, text) => ({ type: 'user/message', data: { turn, role: 'user', content: [{ type: 'text', text }] } })

// ── 1. 配置 ──────────────────────────────────────────────────────────────────

voiceTest('config 默认值：voice.graceMs=200 / splitMinFirst=8 / splitMaxFirst=60 / splitRest=32 / tts.concurrency=2', () => {
  assert.equal(cfgMod.DEFAULTS.voice.graceMs, 200)
  assert.equal(cfgMod.DEFAULTS.voice.splitMinFirst, 8)
  assert.equal(cfgMod.DEFAULTS.voice.splitMaxFirst, 60)
  assert.equal(cfgMod.DEFAULTS.voice.splitRest, 32)
  assert.equal(cfgMod.DEFAULTS.voice.tts.concurrency, 2)
  const loaded = cfgMod.loadConfig()
  assert.equal(loaded.voice.splitMinFirst, 8, 'merge 保留缺省的新字段')
  assert.equal(loaded.voice.splitMaxFirst, 60)
  assert.equal(loaded.voice.splitRest, 32)
  assert.equal(loaded.voice.tts.concurrency, 2)
  assert.equal(loaded.voice.graceMs, 30, 'shared 配置显式 graceMs 覆盖默认')
})

test('normalizeConfig：新字段按值域夹紧并取整；合法值原样保留、fixes 留痕', () => {
  const dirty = cfgMod.normalizeConfig({
    voice: {
      graceMs: -9,
      splitMinFirst: 99.7,
      splitMaxFirst: 1,
      splitRest: 999,
      tts: { concurrency: 9.2 },
    },
  })
  assert.equal(dirty.config.voice.graceMs, 0)
  assert.equal(dirty.config.voice.splitMinFirst, 30)
  assert.equal(dirty.config.voice.splitMaxFirst, 20)
  assert.equal(dirty.config.voice.splitRest, 120)
  assert.equal(dirty.config.voice.tts.concurrency, 4)
  const keys = dirty.fixes.map((f) => f.key)
  for (const k of ['voice.graceMs', 'voice.splitMinFirst', 'voice.splitMaxFirst', 'voice.splitRest', 'voice.tts.concurrency']) {
    assert.ok(keys.includes(k), 'fixes 应包含 ' + k + '，实际 ' + JSON.stringify(keys))
  }
  const ok = cfgMod.normalizeConfig({
    voice: { graceMs: 250, splitMinFirst: 10, splitMaxFirst: 80, splitRest: 40, tts: { concurrency: 3 } },
  })
  assert.equal(ok.fixes.length, 0)
  assert.equal(ok.config.voice.graceMs, 250)
  assert.equal(ok.config.voice.splitMinFirst, 10)
  assert.equal(ok.config.voice.splitMaxFirst, 80)
  assert.equal(ok.config.voice.splitRest, 40)
  assert.equal(ok.config.voice.tts.concurrency, 3)
})

voiceTest('config 往返：saveConfig→loadConfig 保留新字段（graceMs/split*/tts.concurrency）', () => {
  const old = fs.existsSync(cfgMod.CONFIG_PATH) ? fs.readFileSync(cfgMod.CONFIG_PATH, 'utf8') : null
  try {
    const saved = cfgMod.saveConfig({ voice: { graceMs: 150, splitMinFirst: 9, splitMaxFirst: 72, splitRest: 36, tts: { concurrency: 3 } } })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    const loaded = cfgMod.loadConfig()
    assert.equal(loaded.voice.graceMs, 150)
    assert.equal(loaded.voice.splitMinFirst, 9)
    assert.equal(loaded.voice.splitMaxFirst, 72)
    assert.equal(loaded.voice.splitRest, 36)
    assert.equal(loaded.voice.tts.concurrency, 3)
  } finally {
    if (old === null) fs.rmSync(cfgMod.CONFIG_PATH, { force: true })
    else fs.writeFileSync(cfgMod.CONFIG_PATH, old, 'utf8')
  }
})

test('resolveVoice：新字段透传/默认回落，不改既有语义', () => {
  const dflt = voiceMod.resolveVoice({})
  assert.equal(dflt.graceMs, 200)
  assert.equal(dflt.splitMinFirst, 8)
  assert.equal(dflt.splitMaxFirst, 60)
  assert.equal(dflt.splitRest, 32)
  assert.equal(dflt.tts.concurrency, 2)
  const custom = voiceMod.resolveVoice({ voice: { graceMs: 120, splitMinFirst: 10, splitMaxFirst: 70, splitRest: 40, tts: { concurrency: 3 } } })
  assert.equal(custom.graceMs, 120)
  assert.equal(custom.splitMinFirst, 10)
  assert.equal(custom.splitMaxFirst, 70)
  assert.equal(custom.splitRest, 40)
  assert.equal(custom.tts.concurrency, 3)
  assert.equal(custom.enabled, false)
  assert.equal(custom.autoSpeak, true)
})

// ── 2. 流式纯文本 ─────────────────────────────────────────────────────────────

voiceTest('纯文本流：<8/待定不切 → 超 graceMs 后入队首句（sentenceId/chars/lane/kind/seq），事件无正文；frame end 冲尾', async () => {
  const s = await setupSpeech({ sid: 's-pure' })
  try {
    await s.start('a1', 7)
    await s.chunk('a1', '你好呀。')
    await wait(45)
    assert.deepEqual(await s.queueTexts(), [], '短句未达 minFirst 不切')
    await s.chunk('a1', '今天也过得很好。')
    await wait(45)
    assert.deepEqual(await s.queueTexts(), [], '终止符在缓冲区末尾（待定）不吐片')
    await s.chunk('a1', '\n  明天也会更好。')
    await wait(60)
    let texts = await s.queueTexts()
    assert.equal(texts.length, 1, '超过 graceMs 后首句入队：' + JSON.stringify(texts))
    const first = texts[0]
    assert.match(first.id, /^sp-\d+$/)
    assert.equal(typeof first.seq, 'number')
    assert.equal(first.lane, 'work')
    assert.equal(first.kind, 'final')
    assert.equal(first.turn, 7)
    assert.equal(first.sentenceId, 's-7-1')
    assert.equal(first.text, '你好呀。今天也过得很好。')
    assert.equal(first.chars, first.text.length)
    assert.equal(first.chars, 12)
    await s.end('a1')
    texts = await s.queueTexts()
    assert.equal(texts.length, 2, 'frame end final=true 冲尾剩余句：' + JSON.stringify(texts))
    const second = texts[1]
    assert.equal(second.sentenceId, 's-7-2')
    assert.equal(second.text, '明天也会更好。', '入队文本去掉前导空白')
    assert.equal(second.chars, 7, 'chars 按去前导空白后的 content 长度')
    assert.equal(second.lane, 'work')
    assert.equal(second.kind, 'final')
    assert.equal(s.seam.streamSpeech.has(s.sid), false, 'frame end 后 streamSpeech 清理')
    const queuedEvs = s.busEvents().filter((e) => e.type === 'speech/queued')
    assert.equal(queuedEvs.length, 2)
    for (const e of queuedEvs) {
      assert.equal(e.session, 's-pure')
      assert.equal(e.lane, 'work')
      assert.ok(!('text' in e.payload) && !('content' in e.payload), 'speech/queued 不得含正文')
      assert.deepEqual(Object.keys(e.payload).sort(), ['chars', 'id', 'kind', 'lane', 'seq'])
      assert.ok(!JSON.stringify(e).includes('明天也会更好') && !JSON.stringify(e).includes('今天也过得很好'), '事件载荷不得泄漏正文')
    }
    assert.equal(queuedEvs[0].payload.chars, 12)
    assert.equal(queuedEvs[1].payload.chars, 7)
  } finally { s.env.cleanup() }
})

voiceTest('纯文本轮末：final 已由流式句子覆盖 → 不重念；发 work/final {turn,chars} 无正文', async () => {
  const s = await setupSpeech({ sid: 's-pure-end' })
  try {
    const rawFinal = '你好呀。今天也过得很好。\n  明天也会更好。'
    await s.start('a1', 7)
    await s.chunk('a1', rawFinal)
    await s.end('a1')
    let texts = await s.queueTexts()
    assert.equal(texts.length, 2, JSON.stringify(texts))
    await s.emitEvent(assistantEvent(7, 'm-7', rawFinal))
    await s.turnStopping(7)
    texts = await s.queueTexts()
    assert.equal(texts.length, 2, '轮末不得重念流式已覆盖的 final：' + JSON.stringify(texts))
    const finals = s.busEvents().filter((e) => e.type === 'work/final')
    assert.equal(finals.length, 1)
    assert.deepEqual(finals[0].payload, { turn: 7, chars: rawFinal.length })
    assert.ok(!('text' in finals[0].payload))
    assert.ok(!JSON.stringify(finals[0]).includes('明天也会更好'), 'work/final 不得泄漏正文')
  } finally { s.env.cleanup() }
})

// ── 3. 工具轮 ────────────────────────────────────────────────────────────────

voiceTest('工具轮：旁白入队后 tool-call-delta 立即 cutSpeech + speech/cut，后续 text-delta/end 不再入队', async () => {
  const s = await setupSpeech({ sid: 's-tool' })
  try {
    await s.start('a2', 3)
    await s.chunk('a2', '我先看看这段代码。然后')
    await wait(60)
    let texts = await s.queueTexts()
    assert.equal(texts.length, 1)
    assert.equal(texts[0].sentenceId, 's-3-1')
    assert.equal(texts[0].text, '我先看看这段代码。')
    await s.toolChunk('a2', 'read')
    const raw = await s.queue()
    assert.equal((raw.items || []).filter((x) => x && x.cut === true).length, 1, 'tool-call-delta 必须给队列投递 cut')
    const cuts = s.busEvents().filter((e) => e.type === 'speech/cut')
    assert.equal(cuts.length, 1)
    assert.deepEqual(cuts[0].payload, { lane: 'work', sentenceId: 's-3-1', offsetChars: 0 })
    assert.ok(!('text' in cuts[0].payload) && !JSON.stringify(cuts[0]).includes('代码'))
    await s.chunk('a2', '工具过程中的旁白不该念。')
    await wait(45)
    await s.end('a2')
    assert.deepEqual(await s.queueTexts(), [], '工具期 text-delta / end 不得再入队')
    assert.equal(s.seam.streamSpeech.has(s.sid), false)
    const queued = s.busEvents().filter((e) => e.type === 'speech/queued')
    assert.equal(queued.length, 1, '只应有工具前那一条 speech/queued')
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '被 cut 且无 played 回报 → 无已播条目')
  } finally { s.env.cleanup() }
})

voiceTest('工具轮轮末：只念 tool/result 之后的 final，sentenceId 继续递增，旁白不重念', async () => {
  const s = await setupSpeech({ sid: 's-tool-final' })
  try {
    await s.start('a2', 3)
    await s.chunk('a2', '我先看看这段代码。然后')
    await wait(60)
    await s.toolChunk('a2', 'read')
    await s.chunk('a2', '工具期旁白不念。')
    await s.end('a2')
    s.events.push(
      assistantEvent(3, 'm-3a', '我先看看这段代码。'),
      { type: 'tool/call', data: { turn: 3, callId: 'c-3', name: 'read' } },
      { type: 'tool/result', data: { turn: 3, callId: 'c-3' } },
      assistantEvent(3, 'm-3b', '改好了，两个地方都处理完了。'),
    )
    await s.turnStopping(3)
    const texts = await s.queueTexts()
    assert.equal(texts.length, 1, 'cut 后只应有 final 新句：' + JSON.stringify(texts))
    assert.equal(texts[0].sentenceId, 's-3-2', 'sentenceId 继续递增')
    assert.equal(texts[0].text, '改好了，两个地方都处理完了。')
    assert.equal(texts[0].chars, 14)
    const finals = s.busEvents().filter((e) => e.type === 'work/final')
    assert.equal(finals.length, 1)
    assert.deepEqual(finals[0].payload, { turn: 3, chars: 14 })
  } finally { s.env.cleanup() }
})

voiceTest('工具→无收尾（completed）：final=null → 不朗读、不写回（S-05）', async () => {
  const s = await setupSpeech({ sid: 's-nofinal' })
  try {
    s.events.push(
      userEvent(1, '帮我跑一下这个工具'),
      { type: 'tool/call', data: { turn: 1, callId: 'c-1', name: 'bash' } },
      { type: 'tool/result', data: { turn: 1, callId: 'c-1' } },
    )
    await s.turnStopping(1)
    assert.deepEqual(await s.queueTexts(), [], '工具→无收尾不得入队 TTS')
    assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 0, 'final=null 不发 work/final')
    assert.deepEqual(readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1), [], 'S-05 写回跳过')
  } finally { s.env.cleanup() }
})

voiceTest('中止轮（aborted）：始终写回 source=stop（即使 final=null、assistant 为空），保持 S-12', async () => {
  const s = await setupSpeech({ sid: 's-abort-speech' })
  try {
    s.events.push(
      userEvent(2, '中止轮用户'),
      { type: 'tool/call', data: { turn: 2, callId: 'c-2', name: 'bash' } },
      { type: 'tool/result', data: { turn: 2, callId: 'c-2' } },
    )
    await s.emitEvent({ type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } })
    await wait(40)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 2)
    assert.equal(recs.length, 1, '中止轮必须写回：' + JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].source, 'stop')
    assert.equal(recs[0].user, '中止轮用户')
    assert.equal(recs[0].assistant, '', 'final=null 且无已播时 assistant 可为空')
  } finally { s.env.cleanup() }
})

// ── 4. 写回 = 已播 ∪ final ────────────────────────────────────────────────────

voiceTest('写回：assistant = 已播句 ∪ final（不重复、顺序正确），未播 commentary 不进写回', async () => {
  const s = await setupSpeech({ sid: 's-writeback' })
  try {
    await s.start('a4', 4)
    await s.chunk('a4', '已播的开场白呀。然后')
    await wait(60)
    assert.equal((await s.queueTexts()).length, 1)
    await s.toolChunk('a4', 'read')
    await s.chunk('a4', '没来得及播的旁白。')
    await s.end('a4')
    // 入队 ≠ 已播：只有客户端 /voice/played 回报整句已播，才进入写回账本。
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '未回报前没有已播条目')
    const played = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-4-1', offsetChars: 8 } })
    assert.equal(played.status, 200, played.body)
    s.events.push(
      userEvent(4, '做件事'),
      assistantEvent(4, 'm-4a', '已播的开场白呀。'),
      assistantEvent(4, 'm-4b', '没来得及播的旁白。'),
      { type: 'tool/call', data: { turn: 4, callId: 'c-4', name: 'read' } },
      { type: 'tool/result', data: { turn: 4, callId: 'c-4' } },
      assistantEvent(4, 'm-4c', '最终答复第一句。最终答复第二句。'),
    )
    await s.turnStopping(4)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 4)
    assert.equal(recs.length, 1, '应写回一条：' + JSON.stringify(readOutbox(s.dir)))
    const rec = recs[0]
    assert.equal(rec.source, 'text')
    assert.equal(rec.user, '做件事')
    assert.equal(rec.assistant, '已播的开场白呀。\n最终答复第一句。最终答复第二句。')
    assert.ok(!rec.assistant.includes('没来得及播的旁白'), '未播的 commentary 不得进写回')
    assert.equal((rec.assistant.match(/最终答复第一句。/g) || []).length, 1, 'final 句不得重复')
    assert.equal((rec.assistant.match(/最终答复第二句。/g) || []).length, 1)
    assert.ok(rec.assistant.indexOf('已播的开场白呀。') < rec.assistant.indexOf('最终答复第一句。'), '已播句在 final 之前')
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '写回后清理 spokenByTurn')
    assert.equal(s.seam.queuedBySession.has(s.sid), false, '写回后清理该轮已入队映射')
  } finally { s.env.cleanup() }
})

// ── 5. /voice/played ──────────────────────────────────────────────────────────

test('POST /voice/played：405/400/200；存 playbackState 快照、不发布 speech/cut、offset clamp 1e6、lane 归一', async () => {
  const env = await loadPlugin({ store: { 's-played-route': { bound: true, rational: false } } })
  const { h, seam } = env
  try {
    const r405 = await h.call('/__lysmor-companion/voice/played', { method: 'GET' })
    assert.equal(r405.status, 405)
    const r400 = await h.call('/__lysmor-companion/voice/played', { method: 'POST', body: {} })
    assert.equal(r400.status, 400)
    const r1 = await h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: 's-played-route', lane: 'talk', sentenceId: 's-t-1', offsetChars: -5 } })
    assert.equal(r1.status, 200, r1.body)
    assert.equal(r1.json.ok, true)
    assert.equal(r1.json.session, 's-played-route')
    assert.equal(r1.json.played.lane, 'talk')
    assert.equal(r1.json.played.sentenceId, 's-t-1')
    assert.equal(r1.json.played.offsetChars, 0, '负数归 0')
    assert.equal(r1.json.played.ducked, false)
    assert.equal(typeof r1.json.played.updatedAt, 'number')
    const r2 = await h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: 's-played-route', lane: 'weird', sentenceId: 's-w-1', offsetChars: 2e9, itemId: 'sp-9' } })
    assert.equal(r2.status, 200, r2.body)
    assert.equal(r2.json.played.lane, 'work', '非 talk 归一为 work')
    assert.equal(r2.json.played.offsetChars, 1e6, '上限 clamp 到 1e6')
    assert.equal(r2.json.played.itemId, 'sp-9')
    const snap = seam.playbackState.get('s-played-route')
    assert.deepEqual(snap, r2.json.played, '__lysmorTest.playbackState 暴露同一快照')
    // 已播回报不是「被切断」：客户端收到 speech/cut 会停播，故这里绝不发布 speech/cut。
    const evs = seam.eventBus.replayFrom('').events
    assert.equal(evs.filter((e) => e.type === 'speech/cut').length, 0, '/voice/played 不得发布 speech/cut')
    assert.equal(evs.length, 0, '/voice/played 不发布任何事件')
    // 找不到对应入队句的 sentenceId 不猜文本、不登记已播。
    assert.equal(seam.spokenByTurn.has('s-played-route'), false)
  } finally { env.cleanup() }
})

voiceTest('/voice/played 更新 spoken 条目：partial 写回 = 截断片段 + 完整 final，不重复', async () => {
  const s = await setupSpeech({ sid: 's-partial' })
  try {
    const full = '今天下午三点开会，别忘了带材料。'
    await s.start('a6', 6)
    await s.chunk('a6', full)
    await s.end('a6')
    assert.equal((await s.queueTexts()).length, 1)
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '入队不登记已播')
    const qm = s.seam.queuedBySession.get(s.sid)
    assert.ok(qm && qm.get('s-6-1'), '入队映射按 sentenceId 登记')
    assert.equal(qm.get('s-6-1').turn, 6)
    assert.equal(qm.get('s-6-1').chars, full.length)
    const r0 = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-unknown', offsetChars: 9 } })
    assert.equal(r0.status, 200, r0.body)
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '未知 sentenceId 不登记')
    const rz = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-6-1', offsetChars: 0 } })
    assert.equal(rz.status, 200, rz.body)
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, 'offset=0 视为未开播不登记')
    const r = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-6-1', offsetChars: 4 } })
    assert.equal(r.status, 200, r.body)
    const entry = s.seam.spokenByTurn.get(s.sid).get('6').items[0]
    assert.equal(entry.sentenceId, 's-6-1')
    assert.equal(entry.text, full)
    assert.equal(entry.offsetChars, 4, '按 sentenceId 登记已播条目')
    // 重复回报同一句只更新同一条，不新增条目。
    const r2 = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-6-1', offsetChars: 4 } })
    assert.equal(r2.status, 200, r2.body)
    assert.equal(s.seam.spokenByTurn.get(s.sid).get('6').items.length, 1, '同一 sentenceId 只保留一条')
    assert.equal(s.seam.playbackState.get(s.sid).offsetChars, 4)
    s.events.push(userEvent(6, '提醒我开会'), assistantEvent(6, 'm-6', full))
    await s.turnStopping(6)
    const recs = readOutbox(s.dir).filter((x) => x.sid === s.sid && x.turn === 6)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, '今天下午\n今天下午三点开会，别忘了带材料。', 'partial 截断片段 + 完整 final 都在')
    assert.equal((recs[0].assistant.match(/今天下午三点开会，别忘了带材料。/g) || []).length, 1)
  } finally { s.env.cleanup() }
})

voiceTest('入队≠已播：工具轮旁白被 cut 且无 /voice/played → 写回不含旁白，只含 final', async () => {
  const s = await setupSpeech({ sid: 's-cut-noplay' })
  try {
    const commentary = '我先看看这段代码。'
    await s.start('a5', 5)
    await s.chunk('a5', commentary + '然后')
    await wait(60)
    assert.equal((await s.queueTexts()).length, 1, '旁白已入队')
    await s.toolChunk('a5', 'read')
    await s.chunk('a5', '工具期旁白。')
    await s.end('a5')
    s.events.push(
      userEvent(5, '帮我看看'),
      assistantEvent(5, 'm-5a', commentary),
      { type: 'tool/call', data: { turn: 5, callId: 'c-5', name: 'read' } },
      { type: 'tool/result', data: { turn: 5, callId: 'c-5' } },
      assistantEvent(5, 'm-5b', '改好了，两处都处理完了。'),
    )
    await s.turnStopping(5)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 5)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, '改好了，两处都处理完了。')
    assert.ok(!recs[0].assistant.includes(commentary), '未获 played 回报的旁白不进写回')
    assert.equal((await s.queueTexts()).length, 1, '被 cut 的旁白已出队，只剩 final 一条')
  } finally { s.env.cleanup() }
})

voiceTest('已播即算：工具轮旁白先被 cut，但客户端回报整句已播（offset>=chars）→ 写回含该句且顺序在 final 前', async () => {
  const s = await setupSpeech({ sid: 's-cut-played' })
  try {
    const commentary = '我先看看这段代码。'
    await s.start('a5', 5)
    await s.chunk('a5', commentary + '然后')
    await wait(60)
    assert.equal((await s.queueTexts()).length, 1)
    await s.toolChunk('a5', 'read')
    await s.end('a5')
    const rp = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-5-1', offsetChars: commentary.length } })
    assert.equal(rp.status, 200, rp.body)
    s.events.push(
      userEvent(5, '帮我看看'),
      assistantEvent(5, 'm-5a', commentary),
      { type: 'tool/call', data: { turn: 5, callId: 'c-5', name: 'read' } },
      { type: 'tool/result', data: { turn: 5, callId: 'c-5' } },
      assistantEvent(5, 'm-5b', '改好了，两处都处理完了。'),
    )
    await s.turnStopping(5)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 5)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, commentary + '\n改好了，两处都处理完了。')
  } finally { s.env.cleanup() }
})

voiceTest('纯文本轮流式入队但无任何 /voice/played → 写回仍含完整 final，且不重念', async () => {
  const s = await setupSpeech({ sid: 's-pure-noplay' })
  try {
    const raw = '第一句话够长了吧。\n  第二句也够长了吧。'
    await s.start('a8', 8)
    await s.chunk('a8', raw)
    await s.end('a8')
    assert.equal((await s.queueTexts()).length, 2)
    assert.equal(s.seam.spokenByTurn.has(s.sid), false, '无 played 回报不产生已播账本')
    s.events.push(userEvent(8, '说点什么'), assistantEvent(8, 'm-8', raw))
    await s.turnStopping(8)
    assert.equal((await s.queueTexts()).length, 2, '已流式覆盖 final 不重念')
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 8)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, raw, '无 played 报告时写回仍以 final 为准')
    assert.equal(s.seam.spokenByTurn.has(s.sid), false)
    assert.equal(s.seam.queuedBySession.has(s.sid), false, '写回后清理已入队映射')
  } finally { s.env.cleanup() }
})

// ── 6. 定时器/清理/spokeTurns ──────────────────────────────────────────────────

voiceTest('frame end 前结束：pending 定时器清掉、句子只入队一次、streamSpeech 清理', async () => {
  const s = await setupSpeech({ sid: 's-clean' })
  try {
    const raw = '第一句话够长了吧。\n  第二句也够长了吧。'
    await s.start('a8', 8)
    await s.chunk('a8', raw)
    assert.equal(s.seam.streamSpeech.has(s.sid), true, '流式中应有 cur')
    await s.end('a8')
    assert.equal(s.seam.streamSpeech.has(s.sid), false, 'frame end 后 streamSpeech 清理')
    let texts = await s.queueTexts()
    assert.equal(texts.length, 2, 'end 冲尾只入队一次：' + JSON.stringify(texts))
    assert.deepEqual(texts.map((x) => x.sentenceId), ['s-8-1', 's-8-2'])
    assert.deepEqual(texts.map((x) => x.text), ['第一句话够长了吧。', '第二句也够长了吧。'])
    await wait(70)
    texts = await s.queueTexts()
    assert.equal(texts.length, 2, 'grace 定时器已清理，不再重复入队')
    const done = s.seam.spokeTurns.get(s.sid)
    assert.equal(done.turn, 8)
    assert.equal(done.text, '第一句话够长了吧。第二句也够长了吧。')
  } finally { s.env.cleanup() }
})

voiceTest('spokeTurns 不重念：同一轮 turn-stopping 重复触发也不追加 speech/queued', async () => {
  const s = await setupSpeech({ sid: 's-spoke' })
  try {
    const rawFinal = '第一句话够长了吧。\n  第二句也够长了吧。'
    await s.start('a8', 8)
    await s.chunk('a8', rawFinal)
    await s.end('a8')
    await s.emitEvent(assistantEvent(8, 'm-8', rawFinal))
    await s.turnStopping(8)
    await s.turnStopping(8)
    const texts = await s.queueTexts()
    assert.equal(texts.length, 2, '已念过的轮次不得重念：' + JSON.stringify(texts))
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 2)
  } finally { s.env.cleanup() }
})

voiceTest('thinking 流（未闭合 <think>）：不切句、不入队、事件不含思考正文，end 也不泄漏', async () => {
  const s = await setupSpeech({ sid: 's-think' })
  try {
    await s.start('a9', 9)
    await s.chunk('a9', '<think>秘密还在想')
    await wait(50)
    assert.deepEqual(await s.queueTexts(), [], '未闭合 think 不吐字')
    await s.end('a9')
    await s.emitEvent(assistantEvent(9, 'm-9', '<think>秘密还在想'))
    await s.turnStopping(9)
    assert.deepEqual(await s.queueTexts(), [], '轮末 final 仍是未闭合 think 也不念')
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0)
    assert.ok(!JSON.stringify(s.busEvents()).includes('秘密还在想'), '事件流不得泄漏思考正文')
  } finally { s.env.cleanup() }
})

test('graceMs 优先级：LYSMOR_SPEECH_GRACE_MS 压过 cfg.voice.graceMs；去掉 env 回到配置值', async () => {
  const oldEnv = process.env.LYSMOR_SPEECH_GRACE_MS
  let env = null
  let env2 = null
  try {
    await withSharedConfig({ voice: { graceMs: 5000 } }, async () => {
      process.env.LYSMOR_SPEECH_GRACE_MS = '5'
      env = await loadPlugin({ store: { 's-envgrace': { bound: true, rational: false } } })
      const h = env.h
      await h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-envgrace', mode: 'voice' } })
      const agent = { session: { id: 's-envgrace' } }
      await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'g1', turn: 1 } })
      await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'g1', chunk: { type: 'text-delta', text: '第一句话够长了吧。然后' } } })
      await wait(45)
      const q = await h.call('/__lysmor-companion/voice/queue?session=s-envgrace')
      assert.equal((q.json.items || []).filter((x) => x.text).length, 1, 'env=5ms 应很快入队，不受 cfg 5000ms 拖住')
      env.cleanup(); env = null
      delete process.env.LYSMOR_SPEECH_GRACE_MS
      env2 = await loadPlugin({ store: { 's-cfggrace': { bound: true, rational: false } } })
      const h2 = env2.h
      await h2.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: 's-cfggrace', mode: 'voice' } })
      const agent2 = { session: { id: 's-cfggrace' } }
      await h2.ctx.emit('agent/assistant-stream', { agent: agent2, frame: { type: 'start', attemptId: 'g2', turn: 1 } })
      await h2.ctx.emit('agent/assistant-stream', { agent: agent2, frame: { type: 'chunk', attemptId: 'g2', chunk: { type: 'text-delta', text: '第一句话够长了吧。然后' } } })
      await wait(60)
      const q2 = await h2.call('/__lysmor-companion/voice/queue?session=s-cfggrace')
      assert.equal((q2.json.items || []).filter((x) => x.text).length, 0, '无 env 时按 cfg.graceMs=5000 仍等待')
    })
  } finally {
    if (env) env.cleanup()
    if (env2) env2.cleanup()
    if (oldEnv === undefined) delete process.env.LYSMOR_SPEECH_GRACE_MS
    else process.env.LYSMOR_SPEECH_GRACE_MS = oldEnv
  }
})

// ── 7. 审查回归：H-1 / H-2 / H-3 / M-1 / L-2 ──────────────────────────────────

voiceTest('H-1 工具轮两 attempt：commentary→cut 后 final 的 sentenceId 唯一递增；partial commentary + 整句 final 写回不污染', async () => {
  const s = await setupSpeech({ sid: 's-h1-reattempt' })
  try {
    const commentary = '我先看看这段代码。'
    const finalText = '最终版本已经写完了。'
    await s.start('a1', 5)
    await s.chunk('a1', commentary + '然后')
    await wait(60)
    assert.deepEqual((await s.queueTexts()).map((x) => x.sentenceId), ['s-5-1'])
    await s.toolChunk('a1', 'read')
    await s.end('a1')
    await s.start('a2', 5)
    await s.chunk('a2', finalText)
    await s.end('a2')
    const texts = await s.queueTexts()
    assert.deepEqual(texts.map((x) => x.sentenceId), ['s-5-2'], '同一轮新 attempt 的 sentenceId 必须接着已用序号递增：' + JSON.stringify(texts))
    assert.equal(texts[0].text, finalText)
    assert.equal(texts[0].turn, 5)
    const qm = s.seam.queuedBySession.get(s.sid)
    assert.deepEqual([...qm.keys()], ['s-5-1', 's-5-2'], '同轮两 attempt 的 sentenceId 唯一递增')
    assert.equal(qm.get('s-5-1').text, commentary, 'commentary 条目不被 final 覆盖')
    assert.equal(qm.get('s-5-2').text, finalText)
    let r = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-5-1', offsetChars: 4 } })
    assert.equal(r.status, 200, r.body)
    r = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-5-2', offsetChars: finalText.length } })
    assert.equal(r.status, 200, r.body)
    const ledger = s.seam.spokenByTurn.get(s.sid).get('5')
    assert.equal(ledger.items.length, 2)
    assert.equal(ledger.items[0].text, commentary)
    assert.equal(ledger.items[0].offsetChars, 4)
    assert.equal(ledger.items[1].text, finalText)
    s.events.push(
      userEvent(5, '帮我改进一下'),
      assistantEvent(5, 'm-5a', commentary),
      { type: 'tool/call', data: { turn: 5, callId: 'c-5', name: 'read' } },
      { type: 'tool/result', data: { turn: 5, callId: 'c-5' } },
      assistantEvent(5, 'm-5b', finalText),
    )
    await s.turnStopping(5)
    const recs = readOutbox(s.dir).filter((x) => x.sid === s.sid && x.turn === 5)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, '我先看看\n' + finalText)
    assert.ok(!recs[0].assistant.includes(commentary), 'partial commentary 不得以整句进入写回')
  } finally { s.env.cleanup() }
})

voiceTest('H-2 Markdown 加粗 final：流式 sanitize 后已入队，轮末不重复入队/朗读', async () => {
  const s = await setupSpeech({ sid: 's-h2-md' })
  try {
    const raw = '**记得带伞**，外面下雨了。'
    await s.start('m1', 10)
    await s.chunk('m1', raw)
    await s.end('m1')
    let texts = await s.queueTexts()
    assert.equal(texts.length, 1, JSON.stringify(texts))
    assert.equal(texts[0].text, '记得带伞 ，外面下雨了。')
    s.events.push(userEvent(10, '出门吗'), assistantEvent(10, 'm-10', raw))
    await s.turnStopping(10)
    texts = await s.queueTexts()
    assert.equal(texts.length, 1, '轮末不得把已流式入队的 Markdown 清理文本再入队一次：' + JSON.stringify(texts))
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 1)
    assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 1)
  } finally { s.env.cleanup() }
})

voiceTest('H-2 think 前缀 final：流式剥离后已入队，轮末不重复入队/朗读且不泄漏思考正文', async () => {
  const s = await setupSpeech({ sid: 's-h2-think' })
  try {
    const raw = '<think>秘密推理过程</think>正式回答在这里，记得喝水。'
    await s.start('m1', 11)
    await s.chunk('m1', raw)
    await s.end('m1')
    let texts = await s.queueTexts()
    assert.equal(texts.length, 1, JSON.stringify(texts))
    assert.equal(texts[0].text, '正式回答在这里，记得喝水。')
    s.events.push(userEvent(11, '说结论'), assistantEvent(11, 'm-11', raw))
    await s.turnStopping(11)
    texts = await s.queueTexts()
    assert.equal(texts.length, 1, '轮末不得把剥离 think 后的 final 再入队一次：' + JSON.stringify(texts))
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 1)
    assert.ok(!JSON.stringify(s.busEvents()).includes('秘密推理过程'), '事件流不得泄漏思考正文')
  } finally { s.env.cleanup() }
})

test('H-3 G2：grace 窗口内切 off → 清旧 graceTimer + cut，cut 后不再出现 text 入队', () => withSharedConfig({ voice: { graceMs: 80 } }, async () => {
  const s = await setupSpeech({ sid: 's-h3-g2' })
  try {
    await s.start('g2', 20)
    await s.chunk('g2', '第一句话足够长了吧。然后')
    const sw = await s.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: s.sid, mode: 'off' } })
    assert.equal(sw.status, 200, sw.body)
    assert.equal((await s.queue()).items.filter((x) => x && x.cut === true).length, 1, '切 off 立即 cut')
    assert.equal(s.seam.streamSpeech.has(s.sid), false, '旧 cur 已从 streamSpeech 移除')
    await wait(160)
    assert.deepEqual(await s.queueTexts(), [], 'cut 后旧 grace 定时器不得再把旁白追加进队列')
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0)
  } finally { s.env.cleanup() }
}))

test('video 通话自动朗读：session-mode video 不 cut，语音闸门放行并正常入队；切 off 才 cut', () => withSharedConfig({ voice: { graceMs: 30 } }, async () => {
  const s = await setupSpeech({ sid: 's-video-speak' })
  try {
    const sr = await s.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: s.sid, mode: 'video' } })
    assert.equal(sr.status, 200, sr.body)
    const q0 = await s.queue()
    assert.equal((q0.items || []).filter((x) => x && x.cut === true).length, 0, '切到 video 不应 cut 朗读')
    await s.start('vs1', 22)
    await s.chunk('vs1', '视频通话里也要念出来才行。然后')
    await wait(160)
    const texts = await s.queueTexts()
    assert.ok(texts.length >= 1, 'video 通话下她的回复应进入朗读队列')
    assert.ok(texts[0].text.includes('视频通话'), '队列文本应是本轮回复')
    const off = await s.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: s.sid, mode: 'off' } })
    assert.equal(off.status, 200, off.body)
    const q1 = await s.queue()
    assert.equal((q1.items || []).filter((x) => x && x.cut === true).length, 1, '切 off 必须 cut')
  } finally { s.env.cleanup() }
}))

voiceTest('H-3 G4：speak-mode off 清理在途流并 cut，后续 chunk/end 不再入队', async () => {
  const s = await setupSpeech({ sid: 's-h3-g4' })
  try {
    await s.start('g4', 21)
    await s.chunk('g4', '第一句话够长了吧。然后')
    await wait(60)
    assert.equal((await s.queueTexts()).length, 1)
    const r = await s.h.call('/__lysmor-companion/voice/speak-mode', { method: 'POST', body: { session: s.sid, on: false } })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.voiceSpeak, false)
    assert.equal(s.seam.streamSpeech.has(s.sid), false, '关闭朗读后旧 cur 已清理')
    assert.equal((await s.queue()).items.filter((x) => x && x.cut === true).length, 1, '关闭朗读立即 cut')
    await s.chunk('g4', '关闭朗读之后也不该再念。然后')
    await wait(60)
    await s.end('g4')
    assert.deepEqual(await s.queueTexts(), [], '关闭朗读后 chunk/end 不得继续入队')
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 1)
  } finally { s.env.cleanup() }
})

voiceTest('H-3 G5：旧 attempt 在 grace 窗口被新 attempt start 覆盖 → 旧定时器清理、旧轮句子不入队', async () => {
  const s = await setupSpeech({ sid: 's-h3-g5' })
  try {
    await s.start('r3a', 33)
    await s.chunk('r3a', '旧尝试的第一句话足够长。然后')
    await s.start('r3b', 34)
    await wait(70)
    assert.deepEqual(await s.queueTexts(), [], '被覆盖的旧 attempt 不得再入队')
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0)
    assert.equal(s.seam.streamSpeech.get(s.sid).attemptId, 'r3b')
    await s.chunk('r3b', '新尝试的第一句话足够长。然后')
    await wait(60)
    const texts = await s.queueTexts()
    assert.equal(texts.length, 1, JSON.stringify(texts))
    assert.equal(texts[0].turn, 34)
    assert.equal(texts[0].sentenceId, 's-34-1')
    await s.end('r3b')
  } finally { s.env.cleanup() }
})

voiceTest('M-1 多轮交错：turn22 的 played 不覆盖 turn21 账本；写回/清理只清对应轮', async () => {
  const s = await setupSpeech({ sid: 's-m1-turns' })
  try {
    const c21 = '第一轮旁白说完了。'
    const f21 = '第一轮最终答复。'
    const c22 = '第二轮旁白说完了。'
    const f22 = '第二轮最终答复。'
    await s.start('t21a', 21)
    await s.chunk('t21a', c21 + '然后')
    await wait(60)
    await s.toolChunk('t21a', 'read')
    await s.end('t21a')
    let r = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-21-1', offsetChars: c21.length } })
    assert.equal(r.status, 200, r.body)
    await s.start('t22a', 22)
    await s.chunk('t22a', c22 + '然后')
    await wait(60)
    await s.toolChunk('t22a', 'read')
    await s.end('t22a')
    r = await s.h.call('/__lysmor-companion/voice/played', { method: 'POST', body: { session: s.sid, lane: 'work', sentenceId: 's-22-1', offsetChars: c22.length } })
    assert.equal(r.status, 200, r.body)
    const byTurn = s.seam.spokenByTurn.get(s.sid)
    assert.equal(byTurn.get('21').items[0].text, c21)
    assert.equal(byTurn.get('22').items[0].text, c22)
    s.events.push(
      userEvent(21, '第一轮'),
      assistantEvent(21, 'm21a', c21),
      { type: 'tool/call', data: { turn: 21, callId: 'c21', name: 'read' } },
      { type: 'tool/result', data: { turn: 21, callId: 'c21' } },
      assistantEvent(21, 'm21b', f21),
    )
    await s.turnStopping(21)
    const recs21 = readOutbox(s.dir).filter((x) => x.sid === s.sid && x.turn === 21)
    assert.equal(recs21.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs21[0].assistant, c21 + '\n' + f21, 'turn21 写回仍含自己的已播旁白')
    const byTurnAfter = s.seam.spokenByTurn.get(s.sid)
    assert.ok(byTurnAfter && byTurnAfter.has('22'), '清 turn21 不得删 turn22 已播账本')
    assert.equal(byTurnAfter.has('21'), false)
    const qm = s.seam.queuedBySession.get(s.sid)
    assert.ok(qm && qm.has('s-22-1'), '清 turn21 不得删 turn22 已入队映射')
    assert.equal([...qm.values()].some((v) => Number(v.turn) === 21), false)
    s.events.push(
      userEvent(22, '第二轮'),
      assistantEvent(22, 'm22a', c22),
      { type: 'tool/call', data: { turn: 22, callId: 'c22', name: 'read' } },
      { type: 'tool/result', data: { turn: 22, callId: 'c22' } },
      assistantEvent(22, 'm22b', f22),
    )
    await s.turnStopping(22)
    const recs22 = readOutbox(s.dir).filter((x) => x.sid === s.sid && x.turn === 22)
    assert.equal(recs22.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs22[0].assistant, c22 + '\n' + f22)
    assert.equal(s.seam.spokenByTurn.has(s.sid), false)
    assert.equal(s.seam.queuedBySession.has(s.sid), false)
  } finally { s.env.cleanup() }
})

test('L-2 work/final 不依赖语音门禁：非语音会话轮末只要有 final 也发 {turn,chars}，不自动入队', async () => {
  await withSharedConfig({}, async () => {
    const env = await loadPlugin({ store: { 's-l2-novoice': { bound: true, rational: false } } })
    try {
      const sid = 's-l2-novoice'
      const events = [userEvent(30, '普通打字'), assistantEvent(30, 'm-30', '普通回复也要有收口事件。')]
      const agent = { session: { id: sid, header: { id: sid }, ownEvents: () => events } }
      await env.h.ctx.emit('agent/turn-stopping', { agent, turn: 30 })
      const finals = env.seam.eventBus.replayFrom('').events.filter((e) => e.type === 'work/final')
      assert.equal(finals.length, 1, '非语音（off）轮末也发 work/final')
      assert.deepEqual(finals[0].payload, { turn: 30, chars: '普通回复也要有收口事件。'.length })
      const q = await env.h.call('/__lysmor-companion/voice/queue?session=' + sid)
      assert.deepEqual((q.json.items || []).filter((x) => x && typeof x.text === 'string'), [], '非语音会话不自动入队朗读')
    } finally { env.cleanup() }
  })
})

// ── 7b. M6-4 返工回归：B-1 超长写回/朗读解耦、M-1 失败轮清流式队列 ───────────

voiceTest('M6-4 B-1 completed 20001 字：保留写回但不可朗读；work/final 照发；20000/8000 字仍可朗读', async () => {
  const s = await setupSpeech({ sid: 's-m64-b1' })
  try {
    const textOver = '正'.repeat(20001)
    s.events.push(userEvent(1, '写一份长报告'), assistantEvent(1, 'm-over', textOver))
    await s.turnStopping(1)
    assert.deepEqual(await s.queueTexts(), [], '超长 final 不入队朗读')
    const finals = s.busEvents().filter((e) => e.type === 'work/final')
    assert.equal(finals.length, 1, '超长 final 仍发完成观测 work/final')
    assert.deepEqual(finals[0].payload, { turn: 1, chars: 20001 })
    let recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].source, 'text')
    assert.equal(recs[0].user, '写一份长报告')
    assert.equal(recs[0].assistant, textOver, '超长 completed 正文必须完整写回（现有 32000 上限内）')

    const textAt = '临'.repeat(20000)
    s.events.push(userEvent(2, '再写一份'), assistantEvent(2, 'm-at', textAt))
    await s.turnStopping(2)
    const qAt = await s.queueTexts()
    assert.ok(qAt.length > 0, '=阈值仍可朗读入队')
    assert.ok(qAt.some((x) => x.turn === 2), '入队项属于本轮')
    recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 2)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].assistant, textAt)

    const text8k = '八千'.repeat(4000)
    assert.equal(text8k.length, 8000)
    s.events.push(userEvent(3, '写短报告'), assistantEvent(3, 'm-8k', text8k))
    await s.turnStopping(3)
    const q8k = await s.queueTexts()
    assert.ok(q8k.length > 0, '8000 字正常长文仍入队朗读')
    assert.ok(q8k.some((x) => x.turn === 3), '入队项属于本轮')
    recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 3)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].assistant, text8k)
  } finally { s.env.cleanup() }
})

voiceTest('M6-4 护栏：max-tokens 与 DSML 纯残片不朗读、不发 work/final、不写回', async () => {
  const s = await setupSpeech({ sid: 's-m64-guards' })
  try {
    s.events.push(
      userEvent(1, '被截断的一轮'),
      assistantEvent(1, 'm-trunc', '说到一半就被截断了。'),
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } },
    )
    await s.turnStopping(1)
    assert.deepEqual(await s.queueTexts(), [], 'max-tokens 不朗读')
    assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 0, 'final=null 不发 work/final')
    assert.deepEqual(readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1), [], 'max-tokens 不写回')

    s.events.push(
      userEvent(2, 'DSML 轮'),
      assistantEvent(2, 'm-dsml', '</｜｜DSML｜｜ invoke> </｜｜DSML｜｜ calls>'),
      { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
    )
    await s.turnStopping(2)
    assert.deepEqual(await s.queueTexts(), [], 'DSML 纯残片不朗读')
    assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 0, 'DSML 纯残片不发 work/final')
    assert.deepEqual(readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 2), [], 'DSML 纯残片不写回')
  } finally { s.env.cleanup() }
})

voiceTest('M6-4 M-1 流式已入队 + turn/end(max-tokens)：清未播队列/streamSpeech，已播仍写回', async () => {
  const s = await setupSpeech({ sid: 's-m64-m1-max' })
  try {
    await s.start('a7', 7)
    await s.chunk('a7', '这一句已经在流式阶段入队但还没播。然后')
    await wait(60)
    const queued = await s.queueTexts()
    assert.equal(queued.length, 1, JSON.stringify(queued))
    const sentenceId = queued[0].sentenceId
    assert.ok(sentenceId, '入队项带 sentenceId')
    const rp = await s.h.call('/__lysmor-companion/voice/played', {
      method: 'POST',
      body: { session: s.sid, lane: 'work', sentenceId, offsetChars: queued[0].text.length },
    })
    assert.equal(rp.status, 200, rp.body)
    assert.ok(s.seam.spokenByTurn.has(s.sid), '已播账本已登记')
    s.events.push(
      userEvent(7, '长任务'),
      assistantEvent(7, 'm-7', 'Emit. Stop. End. '.repeat(100)),
    )
    await s.emitEvent({ type: 'turn/end', data: { turn: 7, reason: { kind: 'max-tokens' } } })
    assert.equal(s.seam.streamSpeech.has(s.sid), false, 'streamSpeech 在途态已清')
    assert.deepEqual(await s.queueTexts(), [], '已入队未播句已 cut 清空')
    const q = await s.queue()
    assert.ok((q.items || []).some((x) => x && x.cut === true), '队列含 cut 标记')
    assert.ok(s.busEvents().some((e) => e.type === 'speech/cut'), 'cut 事件已发布')
    assert.ok(s.seam.spokenByTurn.has(s.sid), '已播账本保留（已播即算）')
    await s.turnStopping(7)
    assert.deepEqual(await s.queueTexts(), [], '轮末不再补入 max-tokens 文本')
    assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 0, 'max-tokens 不发 work/final')
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 7)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].user, '长任务')
    assert.equal(recs[0].assistant, queued[0].text, '已播句子仍写回')
  } finally { s.env.cleanup() }
})

voiceTest('M6-4 M-1 turn/end(error) 同样清流式队列；completed 轮不误 cut', async () => {
  const sErr = await setupSpeech({ sid: 's-m64-m1-error' })
  const sDone = await setupSpeech({ sid: 's-m64-m1-done' })
  try {
    await sErr.start('e5', 5)
    await sErr.chunk('e5', '错误前的流式句子已经入队。然后')
    await wait(60)
    assert.equal((await sErr.queueTexts()).length, 1)
    await sErr.emitEvent({ type: 'turn/end', data: { turn: 5, reason: { kind: 'error' } } })
    assert.equal(sErr.seam.streamSpeech.has(sErr.sid), false, 'error 轮 streamSpeech 已清')
    assert.deepEqual(await sErr.queueTexts(), [], 'error 轮未播队列已清空')
    assert.ok(((await sErr.queue()).items || []).some((x) => x && x.cut === true), 'error 轮队列含 cut')
    assert.ok(sErr.busEvents().some((e) => e.type === 'speech/cut'), 'error 轮发布 cut 事件')

    await sDone.start('c6', 6)
    await sDone.chunk('c6', '正常轮次的流式句子先入队。然后')
    await wait(60)
    assert.equal((await sDone.queueTexts()).length, 1)
    await sDone.end('c6')
    const beforeTurnEnd = (await sDone.queueTexts()).length
    assert.ok(beforeTurnEnd >= 1, 'frame end 后队列有文本')
    await sDone.emitEvent({ type: 'turn/end', data: { turn: 6, reason: { kind: 'completed' } } })
    const kept = await sDone.queueTexts()
    assert.equal(kept.length, beforeTurnEnd, 'completed 轮已入队句子不被误清')
    assert.ok(!((await sDone.queue()).items || []).some((x) => x && x.cut === true), 'completed 轮不插 cut')
  } finally {
    // LIFO：sDone 后加载，先 cleanup 才能把 sErr 留下的旧 fetch 恢复成真实 fetch（否则会回写成 stub）
    sDone.env.cleanup()
    sErr.env.cleanup()
  }
})

// ── 8. M2-6 H-1 回滚开关：voice.streamSpeak / playback.concurrency ───────────

voiceTest('M2-6 回滚配置默认：playback.concurrency=2、voice.streamSpeak=true；merge/loadConfig/saveConfig 保留', () => {
  assert.equal(cfgMod.DEFAULTS.playback.concurrency, 2)
  assert.equal(cfgMod.DEFAULTS.voice.streamSpeak, true)
  const loaded = cfgMod.loadConfig()
  assert.equal(loaded.playback.concurrency, 2, 'merge 保留缺省的 playback.concurrency')
  assert.equal(loaded.voice.streamSpeak, true, 'merge 保留缺省的 voice.streamSpeak')
  const kept = cfgMod.normalizeConfig({ playback: { concurrency: 1 }, voice: { streamSpeak: false, graceMs: 30 } })
  assert.equal(kept.fixes.length, 0)
  assert.equal(kept.config.playback.concurrency, 1)
  assert.equal(kept.config.voice.streamSpeak, false)
  assert.equal(kept.config.voice.graceMs, 30)
  const saved = cfgMod.saveConfig({ playback: { concurrency: 1 }, voice: { streamSpeak: false } })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const reloaded = cfgMod.loadConfig()
  assert.equal(reloaded.playback.concurrency, 1)
  assert.equal(reloaded.voice.streamSpeak, false)
})

test('M2-6 normalizeConfig：playback.concurrency 夹取/取整；voice.streamSpeak 字符串布尔归一', () => {
  const lo = cfgMod.normalizeConfig({ playback: { concurrency: 0 } })
  assert.equal(lo.config.playback.concurrency, 1)
  assert.ok(lo.fixes.some((f) => f.key === 'playback.concurrency' && f.from === 0 && f.to === 1))
  const hi = cfgMod.normalizeConfig({ playback: { concurrency: 9 } })
  assert.equal(hi.config.playback.concurrency, 4)
  assert.ok(hi.fixes.some((f) => f.key === 'playback.concurrency' && f.from === 9 && f.to === 4))
  const round = cfgMod.normalizeConfig({ playback: { concurrency: 2.6 } })
  assert.equal(round.config.playback.concurrency, 3)
  const neg = cfgMod.normalizeConfig({ playback: { concurrency: -3 } })
  assert.equal(neg.config.playback.concurrency, 1)
  const bad = cfgMod.normalizeConfig({ playback: { concurrency: 'abc' } })
  assert.equal(bad.config.playback.concurrency, 2, '非数值回落默认 2')
  const strFalse = cfgMod.normalizeConfig({ voice: { streamSpeak: 'false' } })
  assert.equal(strFalse.config.voice.streamSpeak, false)
  assert.ok(strFalse.fixes.some((f) => f.key === 'voice.streamSpeak' && f.from === 'false' && f.to === false))
  const strZero = cfgMod.normalizeConfig({ voice: { streamSpeak: '0' } })
  assert.equal(strZero.config.voice.streamSpeak, false)
  const strTrue = cfgMod.normalizeConfig({ voice: { streamSpeak: 'true' } })
  assert.equal(strTrue.config.voice.streamSpeak, true)
  const boolKept = cfgMod.normalizeConfig({ voice: { streamSpeak: false } })
  assert.equal(boolKept.config.voice.streamSpeak, false)
  assert.equal(boolKept.fixes.length, 0)
})

voiceTest('M2-6 streamSpeak=false：流式多段+超 grace 不入队/无事件；轮末只念 splitForSpeech final（顺序、无旁白、无重复）；写回含 final', async () => {
  await withSharedConfig({ voice: { streamSpeak: false, graceMs: 30 } }, async () => {
    const s = await setupSpeech({ sid: 's-rollback-off' })
    try {
      const rawFinal = '第一句话已经足够长了吧。第二句话也足够长了吧。第三句话同样足够长了吧。第四句话收尾也足够长了吧。'
      const expected = splitForSpeech(rawFinal, { final: true, minFirst: 8, maxFirst: 60, rest: 32 }).pieces.map((p) => String(p.text).replace(/^\s+/, ''))
      assert.equal(expected.length, 3, '样本 final 应切出 3 句以验证顺序与切句')
      await s.start('r1', 7)
      assert.equal(s.seam.streamSpeech.has(s.sid), false, 'streamSpeak=false 不建立流式状态/不排 grace 定时器')
      for (const seg of ['我先想想怎么说。', '第一句话已经足够长了吧。', '第二句话也足够长了吧。', '第三句话同样足够长了吧。']) {
        await s.chunk('r1', seg)
        await wait(60)
      }
      assert.equal(s.seam.streamSpeech.has(s.sid), false)
      assert.deepEqual(await s.queueTexts(), [], '超 grace 后仍不得有 text 入队')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0, '不得产生 speech/queued')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/cut').length, 0, '从未入队不得产生 speech/cut')
      await s.end('r1')
      assert.equal(s.seam.streamSpeech.has(s.sid), false, 'frame end 清理 streamSpeech')
      assert.deepEqual(await s.queueTexts(), [], 'frame end 后仍无 text 条目')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0)
      s.events.push(
        userEvent(7, '说点什么'),
        assistantEvent(7, 'm-7a', '我先想想怎么说。'),
        assistantEvent(7, 'm-7b', rawFinal),
      )
      await s.turnStopping(7)
      const texts = await s.queueTexts()
      assert.deepEqual(texts.map((x) => x.text), expected, '轮末只入队 final 经 splitForSpeech(final) 切出的句子，顺序正确')
      assert.deepEqual(texts.map((x) => x.sentenceId), ['s-7-1', 's-7-2', 's-7-3'])
      assert.ok(texts.every((x) => x.turn === 7 && x.lane === 'work' && x.kind === 'final'))
      assert.equal(texts.map((x) => x.text).join(''), rawFinal, '无遗漏无重复')
      assert.equal(texts.filter((x) => x.text.includes('我先想想怎么说')).length, 0, '旁白零入队')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, expected.length)
      const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 7)
      assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
      assert.equal(recs[0].assistant, rawFinal, '无 played 报告时写回仍含完整 final')
      assert.ok(!recs[0].assistant.includes('我先想想怎么说'))
    } finally { s.env.cleanup() }
  })
})

voiceTest('M2-6 streamSpeak=false + 工具轮：旁白零入队/无 cut；轮末只念 tool 后 final；写回只含 final', async () => {
  await withSharedConfig({ voice: { streamSpeak: false, graceMs: 30 } }, async () => {
    const s = await setupSpeech({ sid: 's-rollback-tool' })
    try {
      const commentary = '我先看看这段代码。'
      const finalText = '改好了，两个地方都处理完了。第二句也补充一下，省得你担心。'
      const expected = splitForSpeech(finalText, { final: true, minFirst: 8, maxFirst: 60, rest: 32 }).pieces.map((p) => String(p.text).replace(/^\s+/, ''))
      await s.start('r2', 3)
      await s.chunk('r2', commentary + '然后')
      await wait(60)
      assert.deepEqual(await s.queueTexts(), [], '超 grace 后旁白也不得入队')
      await s.toolChunk('r2', 'read')
      assert.equal((await s.queue()).items.filter((x) => x && x.cut === true).length, 0, '从未入队，工具轮无需 cut')
      await s.chunk('r2', '工具过程中的旁白不该念。')
      await wait(45)
      await s.end('r2')
      assert.deepEqual(await s.queueTexts(), [])
      assert.equal(s.seam.streamSpeech.has(s.sid), false)
      const evsBefore = s.busEvents()
      assert.equal(evsBefore.filter((e) => e.type === 'speech/queued').length, 0)
      assert.equal(evsBefore.filter((e) => e.type === 'speech/cut').length, 0, '不产生 speech/cut')
      s.events.push(
        userEvent(3, '帮我改一下'),
        assistantEvent(3, 'm-3a', commentary),
        { type: 'tool/call', data: { turn: 3, callId: 'c-3', name: 'read' } },
        { type: 'tool/result', data: { turn: 3, callId: 'c-3' } },
        assistantEvent(3, 'm-3b', finalText),
      )
      await s.turnStopping(3)
      const texts = await s.queueTexts()
      assert.deepEqual(texts.map((x) => x.text), expected)
      assert.deepEqual(texts.map((x) => x.sentenceId), expected.map((_, i) => 's-3-' + (i + 1)))
      assert.equal(texts.some((x) => x.text.includes(commentary) || x.text.includes('工具过程中的旁白')), false, '旁白零入队')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, expected.length)
      const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 3)
      assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
      assert.equal(recs[0].assistant, finalText)
      assert.ok(!recs[0].assistant.includes(commentary))
    } finally { s.env.cleanup() }
  })
})

voiceTest('M2-6 streamSpeak=false + 工具→无收尾：旁白零入队，轮末不念、不写回', async () => {
  await withSharedConfig({ voice: { streamSpeak: false, graceMs: 30 } }, async () => {
    const s = await setupSpeech({ sid: 's-rollback-nofinal' })
    try {
      await s.start('r3', 1)
      await s.chunk('r3', '我先查一下再说。然后')
      await wait(60)
      await s.toolChunk('r3', 'bash')
      await s.chunk('r3', '工具里再说一句。')
      await s.end('r3')
      s.events.push(
        userEvent(1, '帮我跑一下'),
        assistantEvent(1, 'm-1a', '我先查一下再说。'),
        { type: 'tool/call', data: { turn: 1, callId: 'c-1', name: 'bash' } },
        { type: 'tool/result', data: { turn: 1, callId: 'c-1' } },
      )
      await s.turnStopping(1)
      assert.deepEqual(await s.queueTexts(), [], '工具→无收尾不念 final')
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/queued').length, 0)
      assert.equal(s.busEvents().filter((e) => e.type === 'speech/cut').length, 0)
      assert.equal(s.busEvents().filter((e) => e.type === 'work/final').length, 0)
      assert.deepEqual(readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1), [])
    } finally { s.env.cleanup() }
  })
})

voiceTest('M2-6 /voice/queue 下发 concurrency 与 streamSpeak：默认 2/true，配置 1/false 时生效且保留既有字段', async () => {
  const env = await loadPlugin({ store: { 's-queue-cfg': { bound: true, rational: false } } })
  try {
    const r = await env.h.call('/__lysmor-companion/voice/queue?session=s-queue-cfg')
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.concurrency, 2)
    assert.equal(r.json.streamSpeak, true)
    assert.equal(typeof r.json.cursor, 'number')
    assert.equal(r.json.count, 0)
    assert.deepEqual(r.json.items, [])
    assert.equal(r.json.ok, true)
    const init = await env.h.call('/__lysmor-companion/voice/queue?session=s-queue-cfg&init=1')
    assert.equal(init.status, 200, init.body)
    assert.equal(init.json.concurrency, 2)
    assert.equal(init.json.streamSpeak, true)
    assert.deepEqual(init.json.items, [])
  } finally { env.cleanup() }
  await withSharedConfig({ playback: { concurrency: 1 }, voice: { streamSpeak: false } }, async () => {
    const env2 = await loadPlugin({ store: { 's-queue-cfg1': { bound: true, rational: false } } })
    try {
      const r = await env2.h.call('/__lysmor-companion/voice/queue?session=s-queue-cfg1')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.concurrency, 1)
      assert.equal(r.json.streamSpeak, false)
      assert.equal(typeof r.json.cursor, 'number')
      assert.deepEqual(r.json.items, [])
      const init = await env2.h.call('/__lysmor-companion/voice/queue?session=s-queue-cfg1&init=1')
      assert.equal(init.status, 200, init.body)
      assert.equal(init.json.concurrency, 1)
      assert.equal(init.json.streamSpeak, false)
    } finally { env2.cleanup() }
  })
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
