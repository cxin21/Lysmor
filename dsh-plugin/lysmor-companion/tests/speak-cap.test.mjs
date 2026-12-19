/** M7 Stage 2 H-4：长回复朗读上限（voice.speakMaxChars）。
 * 纯模块 speakcap + 配置归一 + 真加载 src/index.js 的 W 线预算接线（流式/轮末共享、写回不截断、T 线不受限、多 session/多 turn 隔离）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { capSpeechText, remainingSpeechBudget } from '../src/speech/speakcap.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const OWN_CFG_DIR = !process.env.LYSMOR_COMPANION_DIR
if (OWN_CFG_DIR) process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speakcap-cfg-'))
const OWN_CFG_ROOT = OWN_CFG_DIR ? process.env.LYSMOR_COMPANION_DIR : null
let cfgMod = null
async function ensureConfig() {
  if (!cfgMod) cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
  return cfgMod
}
const FISH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speakcap-fish-'))
fs.mkdirSync(path.join(FISH_DIR, 'fish_runtime'), { recursive: true })
const BASE_CONFIG = {
  bridge: { port: 18793, fishRuntimeDir: path.join(FISH_DIR, 'fish_runtime') },
  voice: { enabled: true, apiKey: 'k-speakcap-test', autoSpeak: true, graceMs: 30 },
}
function writeSharedConfig(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8')
}
async function withSharedConfig(patch, fn) {
  const cfg = await ensureConfig()
  const resolved = path.resolve(cfg.CONFIG_PATH)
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
    writeSharedConfig(resolved, base)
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
  if (OWN_CFG_DIR && OWN_CFG_ROOT) { try { fs.rmSync(OWN_CFG_ROOT, { recursive: true, force: true }) } catch { /* ignore */ } }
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-speakcap-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?speakcap=' + (++loadSeq) + '-' + encodeURIComponent(dir))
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
const assistantEvent = (turn, id, text) => ({ type: 'assistant/message', data: { turn, message: { id, role: 'assistant', content: [{ type: 'text', text }] } } })
const userEvent = (turn, text) => ({ type: 'user/message', data: { turn, role: 'user', content: [{ type: 'text', text }] } })

async function setupSpeech(opts) {
  const o = opts || {}
  const sid = o.sid || 's-speakcap'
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
  const end = async (attemptId) => emitStream({ type: 'end', attemptId, outcome: { kind: 'committed' } })
  const emitEvent = async (ev) => { events.push(ev); await h.ctx.emit('session/event', session, ev) }
  const turnStopping = async (turn) => { await h.ctx.emit('agent/turn-stopping', { agent, turn }) }
  const queue = async () => {
    const r = await h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid))
    assert.equal(r.status, 200, r.body)
    return r.json
  }
  const queueTexts = async () => ((await queue()).items || []).filter((x) => x && typeof x.text === 'string')
  const busEvents = () => seam.eventBus.replayFrom('').events
  return { env, h, seam, dir, sid, events, session, agent, emitStream, start, chunk, end, emitEvent, turnStopping, queue, queueTexts, busEvents }
}

const s20 = (i) => '第' + String(i).padStart(3, '0') + '句测试文本用来验证朗读长度上限。'
// 首句 21 码点 + 100 句 ×20 码点 + 末尾标记：>2000 码点，且默认 800 预算会落在句末标点（s38 的 。）。
const LONG_FINAL = '甲'.repeat(20) + '。' + Array.from({ length: 100 }, (_, i) => s20(i + 1)).join('') + '末尾标记必须完整写回不截断。'
const LONG_CHARS = Array.from(LONG_FINAL).length
const CAP_DEFAULT_QUEUED = 781

// ── 1. 纯模块 ────────────────────────────────────────────────────────────────

test('capSpeechText：≤上限原样返回，truncated=false，originalChars/spokenChars 准确', () => {
  assert.deepEqual(capSpeechText('你好呀。', 800), { text: '你好呀。', truncated: false, originalChars: 4, spokenChars: 4 })
  assert.deepEqual(capSpeechText('一二三四五', 5), { text: '一二三四五', truncated: false, originalChars: 5, spokenChars: 5 })
})

test('capSpeechText：>上限在最后句末标点处截断（连续标点/换行/右引号括号）', () => {
  let r = capSpeechText('第一句。第二句。第三句。', 9)
  assert.equal(r.text, '第一句。第二句。')
  assert.equal(r.truncated, true)
  assert.equal(r.originalChars, 12)
  assert.equal(r.spokenChars, 8)
  r = capSpeechText('abc! def? ghi', 10)
  assert.equal(r.text, 'abc! def?')
  assert.equal(r.spokenChars, 9)
  assert.equal(r.originalChars, 13)
  r = capSpeechText('好！！！后面还有', 5)
  assert.equal(r.text, '好！！！')
  assert.equal(r.spokenChars, 4)
  r = capSpeechText('第一行\n第二行继续', 4)
  assert.equal(r.text, '第一行\n')
  assert.equal(r.spokenChars, 4)
  r = capSpeechText('他说：“好。”然后继续走。', 8)
  assert.equal(r.text, '他说：“好。”')
  assert.equal(r.spokenChars, 7)
  assert.equal(r.originalChars, 13)
  r = capSpeechText('甲）乙；丙', 4)
  assert.equal(r.text, '甲）乙；')
})

test('capSpeechText：无句末标点硬截断；emoji/多码点不拆 surrogate pair', () => {
  assert.deepEqual(capSpeechText('abcdefghij', 4), { text: 'abcd', truncated: true, originalChars: 10, spokenChars: 4 })
  let r = capSpeechText('你好😀世界🎉', 3)
  assert.equal(r.text, '你好😀')
  assert.equal(r.originalChars, 6)
  assert.equal(r.spokenChars, 3)
  assert.equal(Array.from(r.text).length, 3)
  assert.equal(r.text.includes('\uFFFD'), false)
  r = capSpeechText('甲。😀😀', 3)
  assert.equal(r.text, '甲。')
  assert.equal(r.spokenChars, 2)
  assert.equal(r.originalChars, 4)
  r = capSpeechText('。开头就是句号后面还有字', 4)
  assert.equal(r.text, '。开头就', '句末标点在 0 号位不视为有效句末，硬截断')
  assert.equal(r.spokenChars, 4)
})

test('capSpeechText：maxChars 0/负数/NaN/undefined/Infinity 不限制；floor；任意输入不 throw', () => {
  for (const m of [0, -1, -100, NaN, undefined, Infinity, -Infinity, null]) {
    assert.deepEqual(capSpeechText('一段很长的文字。', m), { text: '一段很长的文字。', truncated: false, originalChars: 8, spokenChars: 8 }, 'maxChars=' + String(m))
  }
  const dec = capSpeechText('abcdef', 2.9)
  assert.equal(dec.text, 'ab')
  assert.equal(dec.spokenChars, 2)
  assert.equal(capSpeechText('abcdef', '3').text, 'abc')
  assert.deepEqual(capSpeechText('', 10), { text: '', truncated: false, originalChars: 0, spokenChars: 0 })
  assert.deepEqual(capSpeechText(null, 10), { text: '', truncated: false, originalChars: 0, spokenChars: 0 })
  assert.deepEqual(capSpeechText(undefined, 10), { text: '', truncated: false, originalChars: 0, spokenChars: 0 })
  const num = capSpeechText(12345, 2)
  assert.equal(num.text, '12')
  assert.equal(num.originalChars, 5)
  const obj = { toString() { return '对象文本内容' } }
  assert.equal(capSpeechText(obj, 2).text, '对象')
  const bad = { toString() { throw new Error('boom') } }
  assert.doesNotThrow(() => capSpeechText(bad, 2))
  assert.deepEqual(capSpeechText(bad, 2), { text: '', truncated: false, originalChars: 0, spokenChars: 0 })
  assert.doesNotThrow(() => capSpeechText('abc', Symbol('x')))
  assert.equal(capSpeechText('abc', Symbol('x')).truncated, false)
  assert.doesNotThrow(() => capSpeechText(Symbol('s'), 2))
})

test('remainingSpeechBudget：0/非法=不限（Infinity）；否则 max(0, floor(max)-floor(spoken))', () => {
  assert.equal(remainingSpeechBudget(800, 0), 800)
  assert.equal(remainingSpeechBudget(800, 795), 5)
  assert.equal(remainingSpeechBudget(800, 800), 0)
  assert.equal(remainingSpeechBudget(800, 1200), 0)
  assert.equal(remainingSpeechBudget(0, 100), Infinity)
  assert.equal(remainingSpeechBudget(-5, 100), Infinity)
  assert.equal(remainingSpeechBudget(undefined, 100), Infinity)
  assert.equal(remainingSpeechBudget(NaN, 100), Infinity)
  assert.equal(remainingSpeechBudget(100.9, 10.9), 90)
  assert.equal(remainingSpeechBudget(100, -5), 100)
  assert.equal(remainingSpeechBudget(100, NaN), 100)
})

// ── 2. W 线接线：默认 800 / 写回完整 / 短文本 / 0 不限 ──────────────────────

voiceTest('H-4 a+b 默认 800：长 completed final 入队总码点 ≤800 且在句末标点截断；写回/outbox 完整', async () => {
  const s = await setupSpeech({ sid: 's-cap-long' })
  try {
    assert.ok(LONG_CHARS > 1800 && LONG_CHARS < 2500, 'fixture 长度应在 1800-2500：' + LONG_CHARS)
    s.events.push(userEvent(1, '写一份长报告'), assistantEvent(1, 'm-long', LONG_FINAL))
    await s.turnStopping(1)
    const items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 1)
    assert.ok(items.length > 0, '应有朗读条目')
    const joined = items.map((x) => x.text).join('')
    const chars = Array.from(joined).length
    assert.equal(chars, CAP_DEFAULT_QUEUED, '默认预算在句末截断到 781（≤800）')
    assert.ok(chars <= 800)
    assert.ok(LONG_FINAL.startsWith(joined), '入队文本是完整 final 的前缀')
    assert.ok(/[。！？!?；;…\n]$/.test(joined), '在句末标点处截断')
    assert.ok(!joined.includes('末尾标记'), '末尾标记未被朗读')
    assert.equal(items.reduce((n, x) => n + Array.from(x.text).length, 0), chars, '按码点累计')
    assert.ok(items.every((x) => x.chars === x.text.length), 'chars 字段仍保持 text.length 兼容语义')
    assert.ok(items.some((x) => x.truncated === true), '截断条目附 truncated:true')
    const queuedEvs = s.busEvents().filter((e) => e.type === 'speech/queued')
    assert.ok(queuedEvs.length > 0)
    for (const e of queuedEvs) {
      assert.deepEqual(Object.keys(e.payload).sort(), ['chars', 'id', 'kind', 'lane', 'seq'], 'speech/queued payload 字段不变')
      assert.ok(!('text' in e.payload))
    }
    const truncEvs = s.busEvents().filter((e) => e.type === 'speech/truncated')
    assert.equal(truncEvs.length, 1, '发生截断发一条 speech/truncated')
    assert.deepEqual(Object.keys(truncEvs[0].payload).sort(), ['maxChars', 'originalChars', 'spokenChars', 'turn'])
    assert.equal(truncEvs[0].payload.maxChars, 800)
    assert.equal(truncEvs[0].payload.turn, 1)
    assert.equal(truncEvs[0].payload.originalChars, 40)
    assert.equal(truncEvs[0].payload.spokenChars, 20)
    assert.ok(!('text' in truncEvs[0].payload) && !JSON.stringify(truncEvs[0]).includes('第038句'), '截断事件不含正文')
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, LONG_FINAL, '写回/rememberedText 使用完整 final，不被朗读截断')
    assert.ok(recs[0].assistant.includes('末尾标记必须完整写回不截断'))
    assert.equal(s.seam.queuedBySession.has(s.sid), false, '写回后清理该轮入队映射（预算状态同步清理）')
  } finally { s.env.cleanup() }
})

voiceTest('H-4 c 短 completed final（<800）：全文入队、无截断标记/事件、写回不变', async () => {
  const s = await setupSpeech({ sid: 's-cap-short' })
  try {
    const short = '今天天气不错。我们出去走走吧。'
    s.events.push(userEvent(1, '说点什么'), assistantEvent(1, 'm-short', short))
    await s.turnStopping(1)
    const items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 1)
    assert.equal(items.map((x) => x.text).join(''), short, '短 final 全文入队')
    assert.ok(items.every((x) => x.truncated === undefined), '未截断不带 truncated 标记')
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/truncated').length, 0)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].assistant, short)
  } finally { s.env.cleanup() }
})

test('H-4 d voice.speakMaxChars=0：长 final 全文入队（旧行为，无截断）', () => withSharedConfig({ voice: { speakMaxChars: 0 } }, async () => {
  const s = await setupSpeech({ sid: 's-cap-zero' })
  try {
    s.events.push(userEvent(1, '写一份长报告'), assistantEvent(1, 'm-zero', LONG_FINAL))
    await s.turnStopping(1)
    const items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 1)
    const joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, LONG_CHARS, '0=不限制，全文入队')
    assert.equal(joined, LONG_FINAL)
    assert.ok(items.every((x) => x.truncated === undefined))
    assert.equal(s.busEvents().filter((e) => e.type === 'speech/truncated').length, 0)
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 1)
    assert.equal(recs.length, 1)
    assert.equal(recs[0].assistant, LONG_FINAL)
  } finally { s.env.cleanup() }
}))

// ── 3. 流式 + 轮末共享预算 ────────────────────────────────────────────────────

voiceTest('H-4 e1 流式先入队 500 字，轮末 final ~1000 字：final 只再入 300 字，总预算 800，不重念全文', async () => {
  const s = await setupSpeech({ sid: 's-cap-stream-final' })
  try {
    const streamText = Array.from({ length: 25 }, (_, i) => s20(i + 1)).join('')
    assert.equal(Array.from(streamText).length, 500)
    const finalSentences = Array.from({ length: 49 }, (_, i) => s20(i + 101))
    const finalText = finalSentences.join('') + '末尾标记必须完整写回不截断。'
    assert.ok(Array.from(finalText).length > 950 && Array.from(finalText).length < 1000)
    await s.start('sf1', 5)
    await s.chunk('sf1', streamText)
    await s.end('sf1')
    let items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 5)
    assert.equal(items.map((x) => x.text).join(''), streamText, '流式 500 字已入队')
    s.events.push(userEvent(5, '说点长的'), assistantEvent(5, 'm-sf', finalText))
    await s.turnStopping(5)
    items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 5)
    const joined = items.map((x) => x.text).join('')
    const total = Array.from(joined).length
    assert.equal(total, 800, '流式 500 + final 300 = 800')
    assert.ok(total <= 800)
    assert.equal(joined.slice(0, streamText.length), streamText, '保留流式已入队前缀')
    const finalPart = joined.slice(streamText.length)
    assert.equal(Array.from(finalPart).length, 300, 'final 只入队剩余 300 码点')
    assert.ok(finalText.startsWith(finalPart), 'final 入队部分仍是完整 final 的前缀')
    assert.ok(!joined.includes('末尾标记'), '未重念 final 全文/末尾')
    assert.ok(items.some((x) => x.truncated === true), '跨预算的 final 句被截断')
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 5)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, finalText, '写回仍完整 final（含末尾标记）')
    assert.ok(recs[0].assistant.includes('末尾标记必须完整写回不截断'))
  } finally { s.env.cleanup() }
})

voiceTest('H-4 e2 长文本流式已念前缀后轮末 final：不重念/不重复，总朗读仍是完整 final 的纯前缀', async () => {
  const s = await setupSpeech({ sid: 's-cap-stream-long' })
  try {
    await s.start('sl1', 6)
    await s.chunk('sl1', LONG_FINAL)
    await s.end('sl1')
    let items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 6)
    let joined = items.map((x) => x.text).join('')
    const streamChars = Array.from(joined).length
    assert.ok(streamChars > 0 && streamChars <= 800, '流式阶段已受 800 预算约束：' + streamChars)
    assert.ok(LONG_FINAL.startsWith(joined), '流式阶段是前缀')
    assert.ok(/[。！？!?；;…\n]$/.test(joined), '流式阶段在句末标点处停')
    s.events.push(userEvent(6, '写一份长报告'), assistantEvent(6, 'm-sl', LONG_FINAL))
    await s.turnStopping(6)
    items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn === 6)
    joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, CAP_DEFAULT_QUEUED, '流式已截断即封口，轮末不再追加，总朗读 781≤800')
    assert.equal(joined, Array.from(LONG_FINAL).slice(0, CAP_DEFAULT_QUEUED).join(''), '总朗读是完整 final 的 781 码点纯前缀，无重复')
    assert.ok(!joined.includes('末尾标记'))
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid && r.turn === 6)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, LONG_FINAL, '写回完整 final')
  } finally { s.env.cleanup() }
})

voiceTest('H-4 边界：turn=null 的流式 chunk 也按统一预算键限流，后续 chunk 不再超预算', async () => {
  const s = await setupSpeech({ sid: 's-cap-nullturn' })
  try {
    await s.emitStream({ type: 'chunk', attemptId: 'orphan1', chunk: { type: 'text-delta', text: LONG_FINAL } })
    await wait(70)
    let items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn == null)
    let joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, CAP_DEFAULT_QUEUED, 'null turn 同样受 800 预算（句末截断到 781）')
    assert.ok(LONG_FINAL.startsWith(joined))
    await s.emitStream({ type: 'chunk', attemptId: 'orphan1', chunk: { type: 'text-delta', text: '后续追加的句子不应该再入队。' } })
    await wait(70)
    items = (await s.queueTexts()).filter((x) => x.lane === 'work' && x.turn == null)
    joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, CAP_DEFAULT_QUEUED, '预算耗尽后后续 chunk 不再入队')
    assert.ok(!joined.includes('后续追加'))
    await s.end('orphan1')
  } finally { s.env.cleanup() }
})

voiceTest('H-4 M1 孤儿流(turn=null) + 数字 turn final 同文：共享预算 ≤800、无重复、写回完整', async () => {
  const sid = 's-cap-orphan-budget'
  const s = await setupSpeech({ sid })
  try {
    await s.emitStream({ type: 'chunk', attemptId: 'orphan-m1', chunk: { type: 'text-delta', text: LONG_FINAL } })
    await wait(70)
    let items = (await s.queueTexts()).filter((x) => x.lane === 'work')
    let joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, CAP_DEFAULT_QUEUED, '孤儿 chunk 先入队 781')
    assert.ok(items.every((x) => x.turn == null), '孤儿条目 turn=null')
    await s.end('orphan-m1')
    items = (await s.queueTexts()).filter((x) => x.lane === 'work')
    assert.equal(Array.from(items.map((x) => x.text).join('')).length, CAP_DEFAULT_QUEUED, '孤儿 end 不再追加')
    s.events.push(userEvent(301, '孤儿后的正式轮'), assistantEvent(301, 'm-301', LONG_FINAL))
    await s.turnStopping(301)
    items = (await s.queueTexts()).filter((x) => x.lane === 'work')
    joined = items.map((x) => x.text).join('')
    assert.equal(Array.from(joined).length, CAP_DEFAULT_QUEUED, '数字 final 同文共享 800 预算，不出现 1562/重复')
    assert.ok(Array.from(joined).length <= 800)
    assert.equal(joined, Array.from(LONG_FINAL).slice(0, CAP_DEFAULT_QUEUED).join(''), '总朗读是完整 final 的 781 码点纯前缀')
    assert.equal(items.filter((x) => x.turn === 301).length, 0, '数字 final 同文不再重复入队')
    const recs = readOutbox(s.dir).filter((r) => r.sid === sid && r.turn === 301)
    assert.equal(recs.length, 1, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, LONG_FINAL, '写回/outbox 仍完整 final')
  } finally { s.env.cleanup() }
})

voiceTest('H-4 M1 写回清理 na 孤儿条目，后续数字 turn 与新孤儿 chunk 预算不被永久封口', async () => {
  const sid = 's-cap-orphan-clean'
  const s = await setupSpeech({ sid })
  try {
    await s.emitStream({ type: 'chunk', attemptId: 'orphan-c1', chunk: { type: 'text-delta', text: LONG_FINAL } })
    await wait(70)
    let items = (await s.queueTexts()).filter((x) => x.lane === 'work')
    assert.equal(Array.from(items.map((x) => x.text).join('')).length, CAP_DEFAULT_QUEUED)
    const qm0 = s.seam.queuedBySession.get(sid)
    assert.ok(qm0 && [...qm0.values()].some((i) => i && i.turn == null && i.truncated === true), 'na 孤儿条目存在且已截断封口')
    await s.end('orphan-c1')
    s.events.push(userEvent(301, '清理验证'), assistantEvent(301, 'm-c1', LONG_FINAL))
    await s.turnStopping(301)
    assert.equal(s.seam.queuedBySession.has(sid), false, '写回/轮末清理后该 sid 不再含 na 孤儿残留')
    s.events.push(userEvent(302, '第二轮'), assistantEvent(302, 'm-c2', LONG_FINAL))
    await s.turnStopping(302)
    let all = await s.queueTexts()
    const t302 = all.filter((x) => x.lane === 'work' && x.turn === 302)
    assert.equal(Array.from(t302.map((x) => x.text).join('')).length, CAP_DEFAULT_QUEUED, '清理后新数字 turn 重新获得完整 800 预算')
    assert.equal(t302.map((x) => x.text).join(''), Array.from(LONG_FINAL).slice(0, CAP_DEFAULT_QUEUED).join(''))
    assert.equal(s.seam.queuedBySession.has(sid), false, 'turn302 写回后再次清空')
    const prevIds = new Set(all.map((x) => x.id))
    await s.emitStream({ type: 'chunk', attemptId: 'orphan-c2', chunk: { type: 'text-delta', text: '新的孤儿chunk也能正常入队。' } })
    await wait(70)
    await s.end('orphan-c2')
    all = await s.queueTexts()
    const fresh = all.filter((x) => !prevIds.has(x.id))
    assert.ok(fresh.length > 0, '新 null-turn 孤儿 chunk 预算恢复，不被永久封口')
    assert.ok(fresh.every((x) => x.turn == null && x.lane === 'work'))
    assert.ok(fresh.map((x) => x.text).join('').includes('新的孤儿chunk也能正常入队'))
  } finally { s.env.cleanup() }
})

// ── 4. 多 turn / 多 session 预算独立 ─────────────────────────────────────────

voiceTest('H-4 g1 多 turn：同一 session turn1 用满预算后，turn2 重新获得 800 预算', async () => {
  const s = await setupSpeech({ sid: 's-cap-turns' })
  try {
    s.events.push(userEvent(1, '第一轮'), assistantEvent(1, 'm-t1', LONG_FINAL))
    await s.turnStopping(1)
    s.events.push(userEvent(2, '第二轮'), assistantEvent(2, 'm-t2', LONG_FINAL))
    await s.turnStopping(2)
    const items = await s.queueTexts()
    const t1 = items.filter((x) => x.lane === 'work' && x.turn === 1)
    const t2 = items.filter((x) => x.lane === 'work' && x.turn === 2)
    const j1 = t1.map((x) => x.text).join('')
    const j2 = t2.map((x) => x.text).join('')
    assert.equal(Array.from(j1).length, CAP_DEFAULT_QUEUED)
    assert.equal(Array.from(j2).length, CAP_DEFAULT_QUEUED, '新 turn 重置预算，不是剩余 19')
    assert.equal(j2, j1, 'turn2 从完整 final 开头重新入队')
    const recs = readOutbox(s.dir).filter((r) => r.sid === s.sid)
    assert.equal(recs.length, 2, JSON.stringify(readOutbox(s.dir)))
    assert.equal(recs[0].assistant, LONG_FINAL)
    assert.equal(recs[1].assistant, LONG_FINAL)
  } finally { s.env.cleanup() }
})

voiceTest('H-4 g2 多 session 隔离：session A 占用预算不影响 session B 获得完整 800 预算', async () => {
  const sidA = 's-cap-a'
  const sidB = 's-cap-b'
  // E9：普通 bound 同时最多一个 active；本用例需 A/B 两个会话都参与朗读预算隔离，用 control 标记保持 active。
  const env = await loadPlugin({ store: { [sidA]: { bound: true, rational: false, control: true }, [sidB]: { bound: true, rational: false, control: true } } })
  try {
    const eventsA = []
    const eventsB = []
    const agentA = { session: { id: sidA, header: { id: sidA }, ownEvents: () => eventsA } }
    const agentB = { session: { id: sidB, header: { id: sidB }, ownEvents: () => eventsB } }
    let r = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sidA, mode: 'voice' } })
    assert.equal(r.status, 200, r.body)
    await env.h.ctx.emit('agent/assistant-stream', { agent: agentA, frame: { type: 'start', attemptId: 'a1', turn: 1 } })
    await env.h.ctx.emit('agent/assistant-stream', { agent: agentA, frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: LONG_FINAL } } })
    await env.h.ctx.emit('agent/assistant-stream', { agent: agentA, frame: { type: 'end', attemptId: 'a1', outcome: { kind: 'committed' } } })
    const qA = await env.h.call('/__lysmor-companion/voice/queue?session=' + sidA)
    const itemsA = (qA.json.items || []).filter((x) => x && typeof x.text === 'string' && x.lane === 'work')
    assert.equal(Array.from(itemsA.map((x) => x.text).join('')).length, CAP_DEFAULT_QUEUED)
    assert.ok(env.seam.queuedBySession.get(sidA) && env.seam.queuedBySession.get(sidA).size > 0, 'A 的已入队映射保留（未写回/未清理）')
    r = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sidA, mode: 'off' } })
    assert.equal(r.status, 200, r.body)
    r = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sidB, mode: 'voice' } })
    assert.equal(r.status, 200, r.body)
    eventsB.push(userEvent(1, 'B 的长回复'), assistantEvent(1, 'm-b', LONG_FINAL))
    await env.h.ctx.emit('agent/turn-stopping', { agent: agentB, turn: 1 })
    const qB = await env.h.call('/__lysmor-companion/voice/queue?session=' + sidB)
    const itemsB = (qB.json.items || []).filter((x) => x && typeof x.text === 'string' && x.lane === 'work' && x.turn === 1)
    const joinedB = itemsB.map((x) => x.text).join('')
    assert.equal(Array.from(joinedB).length, CAP_DEFAULT_QUEUED, 'B 拥有独立 800 预算，不被 A 的占用影响')
    assert.equal(joinedB, itemsA.map((x) => x.text).join(''))
    const recsB = readOutbox(env.dir).filter((rec) => rec.sid === sidB && rec.turn === 1)
    assert.equal(recsB.length, 1)
    assert.equal(recsB[0].assistant, LONG_FINAL)
  } finally { env.cleanup() }
})

// ── 5. T 线 lane='talk' 不受朗读上限约束 ─────────────────────────────────────

function makeTalkHost(opts) {
  const o = opts || {}
  const sessions = new Map()
  const reply = o.reply !== undefined ? o.reply : '我在呢，怎么啦'
  let talkSeq = 0
  let probeSeq = 0
  function makeTalkAgent(id, parentSession) {
    const events = []
    const toolsScoped = { restrict() { return () => {} } }
    const agent = {
      id,
      session: { id, header: { id, origin: 'side', parentSession }, ownEvents: () => events },
      ctx: { get(name) { return name === 'tools' ? toolsScoped : undefined }, tools: toolsScoped },
      inbox: { nextStep: 0, nextTurn: 0 },
      followup(msg) {
        const text = typeof reply === 'function' ? reply(msg, id, parentSession) : reply
        if (text !== null && text !== undefined) {
          events.push({ type: 'assistant/message', data: { turn: 1, message: { id: 'am-' + id + '-' + events.length, role: 'assistant', content: [{ type: 'text', text: String(text) }] } } })
        }
      },
      inject() { return true },
      steer() {},
      cancel() {},
    }
    sessions.set(id, agent)
    return agent
  }
  const svc = {
    async create(options) {
      const a = options || {}
      const meta = a.meta && typeof a.meta === 'object' ? a.meta : {}
      const parent = meta.parentSession
      const id = parent === '__lysmor_talk_probe__' ? 'probe-' + (++probeSeq) : 'talk-' + (++talkSeq)
      const agent = makeTalkAgent(id, parent)
      return { agent, dispose: async () => { sessions.delete(id) } }
    },
    get(id) { return sessions.get(id) || null },
    list() { return [...sessions.values()].filter((a) => !(a.session && a.session.header && a.session.header.origin === 'side')) },
    searchSessions() { return [] },
  }
  return { svc, sessions }
}

test('H-4 f T 线 lane=talk：长回答全文入队，不受 800 上限约束', () => withSharedConfig({ talk: { enabled: true } }, async () => {
  const talkReply = '通话线的回答不受朗读上限约束，'.repeat(70) + '通话末尾标记'
  assert.ok(Array.from(talkReply).length > 800)
  const sid = 's-cap-talk'
  const events = [
    userEvent(1, '你好'),
    assistantEvent(1, 'm-parent', '好的'),
  ]
  const parent = {
    id: sid,
    session: { id: sid, header: { id: sid }, ownEvents: () => events },
    inbox: { nextStep: 0, nextTurn: 0 },
    steer() {}, followup() {}, inject() {}, cancel() {},
  }
  const host = makeTalkHost({ reply: (msg, id, parentSession) => (parentSession === '__lysmor_talk_probe__' ? '我在' : talkReply) })
  host.sessions.set(sid, parent)
  const metricsMod = await import(pathToFileURL(path.join(SRC, 'sys/metrics.js')).href)
  const metricsBefore = metricsMod.samples()
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: host.svc } })
  try {
    let r = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
    assert.equal(r.status, 200, r.body)
    r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '你好呀' } })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.route.route, 'talk')
    assert.equal(r.json.lane, 'talk')
    assert.equal(r.json.talk.ok, true, JSON.stringify(r.json))
    assert.equal(r.json.talk.text, talkReply)
    const q = await env.h.call('/__lysmor-companion/voice/queue?session=' + sid)
    assert.equal(q.status, 200, q.body)
    const items = (q.json.items || []).filter((x) => x && typeof x.text === 'string')
    const talkItems = items.filter((x) => x.lane === 'talk')
    assert.equal(talkItems.length, 1, JSON.stringify(items))
    assert.equal(talkItems[0].kind, 'chat')
    assert.equal(talkItems[0].text, talkReply, 'T 线回答全文入队，不截断')
    assert.ok(Array.from(talkItems[0].text).length > 800)
    assert.equal(talkItems[0].truncated, undefined)
    assert.equal(items.filter((x) => x.lane === 'work').length, 0, 'talk 回答不进入 W 线 work 队列')
    assert.equal(env.seam.eventBus.replayFrom('').events.filter((e) => e.type === 'speech/truncated').length, 0)
  } finally {
    env.cleanup()
    // L2：/voice/say 会将 route_ms/admit_ms 写入全局 metrics 单例。metrics.js 只有 reset/record 无定向删除/恢复 API，
    // 因此调用前快照 samples()，finally 中 reset 后按原顺序 record 回既有样本（count/stages/ms/meta 还原；ts 由 record 重打）。
    try {
      const metrics = await import(pathToFileURL(path.join(SRC, 'sys/metrics.js')).href)
      metrics.resetMetrics()
      for (const sample of metricsBefore) metrics.record(sample.stage, sample.ms, sample.meta)
    } catch { /* ignore */ }
  }
}))

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
