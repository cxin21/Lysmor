/** M5 第一阶段：语音端点状态机、ASR 协议、采集纯逻辑（设计 §5.1 第 1-4 条、§8 S-01/S-02）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ASR_BUDGETS,
  createRequestTracker,
  createEndpointMachine,
  mergeTranscript,
  shouldMerge,
  buildAsrPayload,
  parseAsrResponse,
} from '../src/speech/asr.js'
import { loadClientAudio } from './helpers/client-inline.mjs'

const {
  WORKLET_PROCESSOR_NAME,
  WORKLET_SOURCE,
  rmsOf,
  floatTo16BitPCM,
  encodeWav,
  downsampleTo16k,
  createPcmCollector,
  canUseWorklet,
  chooseCaptureMode,
} = loadClientAudio()

const flat = (lists) => lists.flat()
const feedAll = (m, samples) => samples.map(([now, voiced]) => m.feed({ now, voiced }))

// ---------- request tracker ----------

test('tracker: next 单调递增，默认与自定义 prefix，current 跟随最近一次 next', () => {
  const t = createRequestTracker()
  assert.equal(t.current(), null)
  assert.equal(t.next(), 'asr-1')
  assert.equal(t.next(), 'asr-2')
  assert.equal(t.next(), 'asr-3')
  assert.equal(t.current(), 'asr-3')
  const p = createRequestTracker({ prefix: 'req:' })
  assert.equal(p.next(), 'req:1')
  assert.equal(p.next(), 'req:2')
  assert.equal(p.current(), 'req:2')
})

test('tracker: accept 数字/数字字符串/带前缀字符串，旧值与重复值被丢弃', () => {
  const t = createRequestTracker()
  const a = t.next()
  const b = t.next()
  const c = t.next()
  assert.equal(t.accept(c), true)
  assert.equal(t.accept(c), false, '同值 requestId 不得重放')
  assert.equal(t.accept(b), false)
  assert.equal(t.accept(a), false)
  assert.equal(t.accept(2), false)
  assert.equal(t.accept('2'), false)
  assert.equal(t.accept('asr-3'), false)
  const n = createRequestTracker({ prefix: '' })
  n.next()
  n.next()
  assert.equal(n.accept(2), true)
  assert.equal(n.accept(1), false)
  assert.equal(n.accept('2'), false, '数字 2 与字符串 "2" 同一水位，不得重放')
  assert.equal(n.accept(3), true)
  assert.equal(n.accept('2'), false)
  assert.equal(n.accept('bogus'), false)
  assert.equal(n.accept(null), false)
  assert.equal(n.accept(NaN), false)
  // 0 可作为首个 requestId 被接受（用 hasAccepted 哨兵而不是 acceptedSeq>0）
  const z = createRequestTracker({ prefix: '' })
  assert.equal(z.accept(0), true)
  assert.equal(z.accept(0), false)
})

test('tracker: reset 归零序号与水位，可重新开始；now 注入被调用', () => {
  let ticks = 0
  const t = createRequestTracker({ now: () => ++ticks })
  t.next()
  t.next()
  assert.equal(t.accept('asr-2'), true)
  assert.equal(t.accept('asr-1'), false)
  t.reset()
  assert.equal(t.current(), null)
  assert.equal(t.next(), 'asr-1')
  assert.equal(t.accept('asr-1'), true)
  assert.ok(t.lastActivityAt() > 0)
  assert.ok(ticks >= 4)
})

// ---------- endpoint machine ----------

test('endpoint S-02: 停 300ms 再续不切段、无 final、无 preview', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  const ev = feedAll(m, [
    [0, true],
    [350, true],
    [650, false], // 650ms 发声后停下
    [950, true], // 静音 300ms 后继续，< previewSilenceMs(400) 且 < silenceMs(700)
    [1300, true],
    [1600, false],
  ])
  assert.deepEqual(flat(ev), [])
  assert.equal(m.stats().segments, 1)
  assert.equal(m.stats().finals, 0)
  assert.equal(m.stats().previews, 0)
  // 续说后仍算同一段：从 1600 起静音 400ms -> 1 次 preview；到 1200ms（preview+reopen）-> 1 次 final
  assert.deepEqual(m.feed({ now: 2000, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 2300, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2799, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2800, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(m.stats(), { segments: 1, previews: 1, reopens: 0, finals: 1, discarded: 0 })
})

test('endpoint: previewEnabled=true 静音 400ms 产 preview，同一次静音只发一次', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(feedAll(m, [[0, true], [400, false]]), [[], []])
  assert.deepEqual(m.feed({ now: 700, voiced: false }), []) // 静音 300
  assert.deepEqual(m.feed({ now: 800, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 850, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1000, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1100, voiced: false }), []) // 旧 700ms 阈值不再 final
  assert.deepEqual(m.feed({ now: 1500, voiced: false }), [])
  assert.equal(m.stats().previews, 1)
  assert.equal(m.stats().finals, 0)
  // preview 后 final 阈值 = previewSilenceMs + reopenMs = 400 + 800 = 1200ms（自最后一次 voiced 起）
  assert.deepEqual(m.feed({ now: 1600, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.equal(m.stats().previews, 1)
  assert.equal(m.stats().finals, 1)
})

test('endpoint: reopenMs 内发声产 reopen 并继续同一段，之后可再 preview，最终仅一个 final', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(feedAll(m, [[0, true], [400, false], [800, false], [900, false]]), [
    [],
    [],
    [{ type: 'preview', isFinal: false }],
    [],
  ])
  // preview 在 800 发出；1000 再次发声（距 preview 200ms <= reopenMs 800）
  assert.deepEqual(m.feed({ now: 1000, voiced: true }), [{ type: 'reopen' }])
  assert.equal(m.stats().reopens, 1)
  assert.equal(m.stats().segments, 1)
  assert.equal(m.stats().finals, 0)
  // 继续同一段到 1300 停下，静音 400ms（1700）再次 preview，静音 700ms（2000）final
  assert.deepEqual(m.feed({ now: 1300, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1700, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 2000, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2400, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2500, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(m.feed({ now: 3000, voiced: false }), [])
  assert.deepEqual(m.stats(), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })
})

test('endpoint 默认参数 S-02：preview@400 后 600ms/750ms 再发声 → reopen 同一段，之后静音 1200ms 才 final', () => {
  // 600ms 停顿（preview 后 600ms 再发声，仍在 reopenMs=800 窗口内）
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 400, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 800, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 1400, voiced: true }), [{ type: 'reopen' }])
  assert.deepEqual(m.stats(), { segments: 1, previews: 1, reopens: 1, finals: 0, discarded: 0 })
  assert.deepEqual(m.feed({ now: 1700, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 2100, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2500, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 2900, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 3300, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(m.feed({ now: 5000, voiced: false }), [])
  assert.deepEqual(m.stats(), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })

  // 750ms 停顿（窗口边界内最后一段）
  const w = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(w.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(w.feed({ now: 400, voiced: false }), [])
  assert.deepEqual(w.feed({ now: 800, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(w.feed({ now: 1550, voiced: true }), [{ type: 'reopen' }])
  assert.deepEqual(w.stats(), { segments: 1, previews: 1, reopens: 1, finals: 0, discarded: 0 })
  // 继续发声后静音：1200ms 才 final（最后一次 voiced 在 1800）
  assert.deepEqual(w.feed({ now: 1800, voiced: true }), [])
  assert.deepEqual(w.feed({ now: 2200, voiced: false }), [])
  assert.deepEqual(w.feed({ now: 2600, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(w.feed({ now: 3000, voiced: false }), [])
  assert.deepEqual(w.feed({ now: 3399, voiced: false }), [])
  assert.deepEqual(w.feed({ now: 3400, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(w.stats(), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })
})

test('endpoint 默认参数：600ms 停顿不切段（preview 后 reopen 继续，只出一个 final）', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 500, voiced: false }), [])
  // 静音 400ms -> preview @900；静音到 1100（600ms 停顿）< 1200 不 final
  assert.deepEqual(m.feed({ now: 900, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 1100, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1100, voiced: true }), [{ type: 'reopen' }])
  assert.equal(m.stats().segments, 1)
  assert.equal(m.stats().reopens, 1)
  assert.equal(m.stats().finals, 0)
  // 停在 1400；静音 1200ms -> 2600 才 final
  assert.deepEqual(m.feed({ now: 1400, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1800, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 2500, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 2600, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(m.stats(), { segments: 1, previews: 2, reopens: 1, finals: 1, discarded: 0 })
})

test('endpoint: 超过 reopenMs 再发声不产 reopen，仍不重复 final', () => {
  const m = createEndpointMachine({ previewEnabled: true, silenceMs: 2000 })
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 400, voiced: false }), [])
  // 静音 400ms（800）preview；再静音到 1300（距 preview 500），继续到 1700（距 preview 900 > 800）
  assert.deepEqual(m.feed({ now: 800, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 1700, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1750, voiced: true }), [])
  assert.equal(m.stats().reopens, 0)
  assert.equal(m.stats().segments, 1)
  assert.equal(m.stats().previews, 1)
  // 再次静音到 2000ms -> final
  m.feed({ now: 1800, voiced: false })
  // 超窗后仍继续同一段；新的一次静音可再次 preview，到 2000ms 静音阈值只产一个 final
  assert.deepEqual(m.feed({ now: 3800, voiced: false }), [
    { type: 'preview', isFinal: false },
    { type: 'final', isFinal: true },
  ])
  assert.deepEqual(m.feed({ now: 5000, voiced: false }), [])
  assert.deepEqual(m.stats(), { segments: 1, previews: 2, reopens: 0, finals: 1, discarded: 0 })
})

test('endpoint: previewEnabled=false（默认）400ms 无 preview，700ms 产 final', () => {
  const m = createEndpointMachine()
  assert.deepEqual(feedAll(m, [[0, true], [400, false], [800, false]]), [[], [], []])
  assert.equal(m.stats().previews, 0)
  assert.deepEqual(m.feed({ now: 1100, voiced: false }), [{ type: 'final', isFinal: true }])
  assert.deepEqual(m.stats(), { segments: 1, previews: 0, reopens: 0, finals: 1, discarded: 0 })
  // 默认不产 preview/reopen
  const m2 = createEndpointMachine()
  assert.deepEqual(m2.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m2.feed({ now: 300, voiced: false }), [])
  assert.deepEqual(m2.feed({ now: 700, voiced: false }), [])
  assert.deepEqual(m2.feed({ now: 750, voiced: true }), [])
  assert.equal(m2.stats().previews, 0)
  assert.equal(m2.stats().reopens, 0)
})

test('endpoint: 短音 <minSpeechMs 丢弃为 discard，边界 350ms 保留 final', () => {
  const short = createEndpointMachine()
  assert.deepEqual(feedAll(short, [[0, true], [349, false], [1049, false]]), [[], [], [{ type: 'discard' }]])
  assert.deepEqual(short.stats(), { segments: 1, previews: 0, reopens: 0, finals: 0, discarded: 1 })
  assert.deepEqual(short.feed({ now: 2000, voiced: false }), [])

  const exact = createEndpointMachine()
  assert.deepEqual(feedAll(exact, [[0, true], [350, false], [1050, false]]), [
    [],
    [],
    [{ type: 'final', isFinal: true }],
  ])
  assert.deepEqual(exact.stats(), { segments: 1, previews: 0, reopens: 0, finals: 1, discarded: 0 })
})

test('endpoint: previewEnabled 时短音仍走 discard，不发 preview', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 100, voiced: false }), [])
  // preview 只由静音阈值触发，不预判 minSpeech；最终在 previewSilenceMs+reopenMs=1200ms 时按总发声判 discard。
  assert.deepEqual(m.feed({ now: 500, voiced: false }), [{ type: 'preview', isFinal: false }])
  assert.deepEqual(m.feed({ now: 800, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1299, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 1300, voiced: false }), [{ type: 'discard' }])
  assert.deepEqual(m.stats(), { segments: 1, previews: 1, reopens: 0, finals: 0, discarded: 1 })
})

test('endpoint: 总时长达到 maxSegmentMs 强制 final(maxSegment=true)', () => {
  const m = createEndpointMachine()
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 8000, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 15000, voiced: true }), [
    { type: 'final', isFinal: true, maxSegment: true },
  ])
  assert.deepEqual(m.stats(), { segments: 1, previews: 0, reopens: 0, finals: 1, discarded: 0 })
  assert.deepEqual(m.feed({ now: 15100, voiced: false }), [])

  const silentMax = createEndpointMachine({ previewEnabled: false })
  assert.deepEqual(silentMax.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(silentMax.feed({ now: 14800, voiced: false }), [])
  assert.deepEqual(silentMax.feed({ now: 15000, voiced: false }), [
    { type: 'final', isFinal: true, maxSegment: true },
  ])
})

test('endpoint: 一次大步进静音按阈值时刻依次结算 preview 再 final', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(feedAll(m, [[0, true], [500, false]]), [[], []])
  assert.deepEqual(m.feed({ now: 2000, voiced: false }), [
    { type: 'preview', isFinal: false },
    { type: 'final', isFinal: true },
  ])
  assert.deepEqual(m.feed({ now: 3000, voiced: false }), [])
  assert.deepEqual(m.stats(), { segments: 1, previews: 1, reopens: 0, finals: 1, discarded: 0 })
})

test('endpoint: reset 清状态与统计；idle 时长静音不产事件；非法 now 忽略', () => {
  const m = createEndpointMachine({ previewEnabled: true })
  assert.deepEqual(m.feed({ now: 0, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 5000, voiced: false }), [])
  assert.deepEqual(m.feed({ now: 'x', voiced: true }), [])
  assert.deepEqual(m.stats(), { segments: 0, previews: 0, reopens: 0, finals: 0, discarded: 0 })
  assert.deepEqual(m.feed({ now: 5010, voiced: true }), [])
  m.feed({ now: 5410, voiced: false })
  assert.deepEqual(m.feed({ now: 5810, voiced: false }), [{ type: 'preview', isFinal: false }])
  m.reset()
  assert.deepEqual(m.stats(), { segments: 0, previews: 0, reopens: 0, finals: 0, discarded: 0 })
  assert.deepEqual(m.feed({ now: 0, voiced: true }), [])
  assert.deepEqual(m.feed({ now: 1000, voiced: false }), [])
})

// ---------- merge / shouldMerge ----------

test('shouldMerge: 1.5s 内 true，超时/负数/非法 false', () => {
  assert.equal(shouldMerge(0), true)
  assert.equal(shouldMerge(1500), true)
  assert.equal(shouldMerge(1501), false)
  assert.equal(shouldMerge(300, 500), true)
  assert.equal(shouldMerge(501, 500), false)
  assert.equal(shouldMerge(-1), false)
  assert.equal(shouldMerge(NaN), false)
  assert.equal(shouldMerge(Infinity), false)
  assert.equal(shouldMerge('100'), false)
})

test('mergeTranscript: 去重叠前缀/空白，中英文拼接，纯函数不改入参且可重复', () => {
  assert.equal(mergeTranscript('今天天气', '天气怎么样'), '今天天气怎么样')
  assert.equal(mergeTranscript('hello world', 'world peace'), 'hello world peace')
  assert.equal(mergeTranscript('hello', 'world'), 'hello world')
  assert.equal(mergeTranscript('你好', '世界'), '你好世界')
  assert.equal(mergeTranscript('  abc  ', '  abc def  '), 'abc def')
  assert.equal(mergeTranscript('abc', ''), 'abc')
  assert.equal(mergeTranscript('', 'xyz'), 'xyz')
  assert.equal(mergeTranscript(null, 'x'), 'x')
  const block = ['今天天气', '天气怎么样']
  const snap = block.slice()
  const a = mergeTranscript(block[0], block[1])
  const b = mergeTranscript(block[0], block[1])
  assert.deepEqual(a, b)
  assert.deepEqual(block, snap)
})

test('mergeTranscript: gapMs 在窗口内合并、超时返回下一段；maxWindowMs 封顶', () => {
  assert.equal(mergeTranscript('前半句', '后半句', { gapMs: 1500 }), '前半句后半句')
  assert.equal(mergeTranscript('前一句', '新一句', { gapMs: 1501 }), '新一句')
  assert.equal(mergeTranscript('前一句', '新一句', { gapMs: 600, windowMs: 500 }), '新一句')
  assert.equal(mergeTranscript('前一句', '新一句', { gapMs: 400, windowMs: 500 }), '前一句新一句')
  // windowMs 超过 maxWindowMs 时受 1500 封顶
  assert.equal(mergeTranscript('前一句', '新一句', { gapMs: 1200, windowMs: 5000 }), '前一句新一句')
  assert.equal(mergeTranscript('前一句', '新一句', { gapMs: 1600, windowMs: 5000 }), '新一句')
  assert.equal(
    mergeTranscript('前一句', '新一句', { gapMs: 1600, windowMs: 5000, maxWindowMs: 2000 }),
    '前一句新一句'
  )
})

// ---------- budgets / protocol ----------

test('ASR_BUDGETS: preview 1500ms / final 4000ms 且冻结', () => {
  assert.deepEqual({ ...ASR_BUDGETS }, { previewMs: 1500, finalMs: 4000 })
  assert.equal(Object.isFrozen(ASR_BUDGETS), true)
  assert.throws(() => {
    ASR_BUDGETS.previewMs = 1
  }, TypeError)
  assert.equal(ASR_BUDGETS.previewMs, 1500)
})

test('buildAsrPayload: 输出 {audio,isFinal,requestId}，强制布尔且不改入参', () => {
  const input = { audio: 'UklGRg==', isFinal: 1, requestId: 'asr-7', extra: 'ignored' }
  const snap = { ...input }
  const p1 = buildAsrPayload(input)
  const p2 = buildAsrPayload(input)
  assert.deepEqual(p1, { audio: 'UklGRg==', isFinal: true, requestId: 'asr-7' })
  assert.deepEqual(p1, p2)
  assert.deepEqual(Object.keys(p1), ['audio', 'isFinal', 'requestId'])
  assert.deepEqual(input, snap)
  assert.equal(buildAsrPayload({ audio: 'x', requestId: 3 }).isFinal, false)
  const bytes = new Uint8Array([1, 2, 3])
  const p3 = buildAsrPayload({ audio: bytes, isFinal: false, requestId: 'asr-8' })
  assert.equal(p3.audio, bytes)
  assert.equal(p3.isFinal, false)
  const ab = new ArrayBuffer(4)
  assert.equal(buildAsrPayload({ audio: ab, isFinal: true, requestId: 'asr-9' }).isFinal, true)
})

test('buildAsrPayload: 坏形状抛 TypeError', () => {
  const bads = [
    null,
    undefined,
    42,
    [],
    {},
    { audio: '', isFinal: true, requestId: 'asr-1' },
    { audio: new Uint8Array(0), requestId: 'asr-1' },
    { audio: new ArrayBuffer(0), requestId: 'asr-1' },
    { audio: 123, requestId: 'asr-1' },
    { audio: 'x', isFinal: true },
    { audio: 'x', isFinal: true, requestId: '' },
    { audio: 'x', isFinal: true, requestId: null },
    { audio: 'x', isFinal: true, requestId: NaN },
  ]
  for (const bad of bads) assert.throws(() => buildAsrPayload(bad), TypeError)
})

test('parseAsrResponse: 成功响应归一（对象/JSON 字符串/ok 显式或省略）', () => {
  const expected = {
    ok: true,
    text: '你好',
    isFinal: true,
    requestId: 'asr-1',
    latencyMs: 123.4,
    error: null,
    code: null,
  }
  const a = parseAsrResponse({ text: '你好', isFinal: true, requestId: 'asr-1', latencyMs: 123.4 })
  const b = parseAsrResponse(JSON.stringify({ ok: true, text: '你好', isFinal: true, requestId: 'asr-1', latencyMs: 123.4 }))
  assert.deepEqual(a, expected)
  assert.deepEqual(a, b)
  assert.deepEqual(Object.keys(a), ['ok', 'text', 'isFinal', 'requestId', 'latencyMs', 'error', 'code'])
  const partial = parseAsrResponse({ text: 'partial', requestId: 5, latencyMs: '42.5' })
  assert.equal(partial.ok, true)
  assert.equal(partial.isFinal, false)
  assert.equal(partial.latencyMs, 42.5)
  assert.equal(partial.requestId, 5)
})

test('parseAsrResponse: 错误码/坏输入不抛，字段齐全且 latencyMs 有限', () => {
  const timeout = parseAsrResponse({
    ok: false,
    error: '上游超时',
    code: 'E_TIMEOUT_UPSTREAM',
    requestId: 'asr-2',
    latencyMs: Infinity,
  })
  assert.deepEqual(timeout, {
    ok: false,
    text: '',
    isFinal: false,
    requestId: 'asr-2',
    latencyMs: 0,
    error: '上游超时',
    code: 'E_TIMEOUT_UPSTREAM',
  })
  const cases = [null, undefined, 'not json', 7, [], {}, { ok: false }, { ok: true, error: 'boom' }]
  for (const c of cases) {
    const r = parseAsrResponse(c)
    assert.equal(r.ok, false)
    assert.equal(typeof r.text, 'string')
    assert.equal(typeof r.isFinal, 'boolean')
    assert.equal(typeof r.latencyMs, 'number')
    assert.equal(Number.isFinite(r.latencyMs), true)
    assert.equal(typeof r.error, 'string')
    assert.equal(r.code === null || typeof r.code === 'string', true)
  }
  const badJson = parseAsrResponse('{bad')
  assert.equal(badJson.ok, false)
  assert.equal(badJson.code, 'E_BAD_RESPONSE')
  assert.equal(typeof badJson.error, 'string')
  const negative = parseAsrResponse({ text: 'x', latencyMs: -5 })
  assert.equal(negative.latencyMs, 0)
  assert.equal(Object.isFrozen(negative), false)
})

// ---------- capture ----------

test('rmsOf: 已知数组、空输入、忽略非有限值、纯函数', () => {
  assert.ok(Math.abs(rmsOf([0.5, -0.5]) - 0.5) < 1e-12)
  assert.ok(Math.abs(rmsOf(new Float32Array([3, 4])) - Math.sqrt(12.5)) < 1e-12)
  assert.ok(Math.abs(rmsOf([1, -1, 1, -1]) - 1) < 1e-12)
  assert.equal(rmsOf([]), 0)
  assert.equal(rmsOf(new Float32Array(0)), 0)
  assert.equal(rmsOf(null), 0)
  assert.equal(rmsOf(undefined), 0)
  assert.ok(Math.abs(rmsOf([NaN, 0.5]) - Math.sqrt(0.125)) < 1e-12)
  const input = [0.25, -0.75]
  const snap = input.slice()
  assert.deepEqual(rmsOf(input), rmsOf(input))
  assert.deepEqual(input, snap)
})

test('floatTo16BitPCM: clamp -1..1，边界与中点，空与不改入参', () => {
  const out = floatTo16BitPCM([-2, -1, -0.5, 0, 0.5, 1, 2])
  assert.ok(out instanceof Int16Array)
  assert.deepEqual(Array.from(out), [-32768, -32768, -16384, 0, 16383, 32767, 32767])
  assert.equal(floatTo16BitPCM([]).length, 0)
  assert.equal(floatTo16BitPCM(null).length, 0)
  assert.deepEqual(Array.from(floatTo16BitPCM([NaN, 1])), [0, 32767])
  const input = new Float32Array([-1, 0, 1])
  const snap = Array.from(input)
  const a = Array.from(floatTo16BitPCM(input))
  const b = Array.from(floatTo16BitPCM(input))
  assert.deepEqual(a, b)
  assert.deepEqual(Array.from(input), snap)
})

test('encodeWav: RIFF/WAVE/fmt/data 头、16000 采样率、长度 44+2n 与 PCM 小端', () => {
  const samples = new Float32Array([-1, 0, 1])
  const snap = Array.from(samples)
  const wav = encodeWav(samples, 16000)
  const wav2 = encodeWav(samples, 16000)
  assert.ok(wav instanceof Uint8Array)
  assert.equal(wav.length, 44 + 2 * 3)
  assert.deepEqual(Array.from(wav), Array.from(wav2))
  assert.deepEqual(Array.from(samples), snap)
  const dec = new TextDecoder()
  assert.equal(dec.decode(wav.slice(0, 4)), 'RIFF')
  assert.equal(dec.decode(wav.slice(8, 12)), 'WAVE')
  assert.equal(dec.decode(wav.slice(12, 16)), 'fmt ')
  assert.equal(dec.decode(wav.slice(36, 40)), 'data')
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  assert.equal(view.getUint32(4, true), 36 + 6)
  assert.equal(view.getUint32(16, true), 16)
  assert.equal(view.getUint16(20, true), 1)
  assert.equal(view.getUint16(22, true), 1)
  assert.equal(view.getUint32(24, true), 16000)
  assert.equal(view.getUint32(28, true), 32000)
  assert.equal(view.getUint16(32, true), 2)
  assert.equal(view.getUint16(34, true), 16)
  assert.equal(view.getUint32(40, true), 6)
  assert.equal(view.getInt16(44, true), -32768)
  assert.equal(view.getInt16(46, true), 0)
  assert.equal(view.getInt16(48, true), 32767)
  const empty = encodeWav([], 44100)
  assert.equal(empty.length, 44)
  const ev = new DataView(empty.buffer, empty.byteOffset, empty.byteLength)
  assert.equal(ev.getUint32(24, true), 44100)
  assert.equal(ev.getUint32(40, true), 0)
  assert.throws(() => encodeWav([0], 0), RangeError)
  assert.throws(() => encodeWav([0], -16000), RangeError)
  assert.throws(() => encodeWav([0], NaN), RangeError)
})

test('downsampleTo16k: 48k/44.1k 长度、常数与线性插值波形、16k 拷贝', () => {
  const c48 = new Float32Array(4800).fill(0.5)
  const out48 = downsampleTo16k(c48, 48000)
  assert.equal(out48.length, 1600)
  assert.equal(out48.every((v) => Math.abs(v - 0.5) < 1e-6), true)
  const c441 = new Float32Array(4410).fill(-0.25)
  const out441 = downsampleTo16k(c441, 44100)
  assert.equal(out441.length, 1600)
  assert.equal(out441.every((v) => Math.abs(v + 0.25) < 1e-6), true)
  // fromRate=24000：步长 1.5，线性插值得到 0,3,6
  const interp = downsampleTo16k([0, 2, 4, 6], 24000)
  assert.equal(interp.length, 3)
  assert.deepEqual(Array.from(interp), [0, 3, 6])
  const ramp = new Float32Array(480)
  for (let i = 0; i < ramp.length; i += 1) ramp[i] = i / 480
  const outRamp = downsampleTo16k(ramp, 48000)
  assert.equal(outRamp.length, 160)
  assert.ok(Math.abs(outRamp[0] - 0) < 1e-6)
  assert.ok(Math.abs(outRamp[159] - (477 / 480)) < 0.01)
  assert.equal(outRamp[1] > outRamp[0] && outRamp[10] > outRamp[9], true)
  const at16 = new Float32Array([0.1, 0.2, 0.3])
  const copy = downsampleTo16k(at16, 16000)
  assert.notEqual(copy, at16)
  assert.deepEqual(Array.from(copy), Array.from(at16))
  copy[0] = 9
  assert.ok(Math.abs(at16[0] - 0.1) < 1e-6)
  const snap = Array.from(ramp)
  const a = downsampleTo16k(ramp, 48000)
  const b = downsampleTo16k(ramp, 48000)
  assert.deepEqual(Array.from(a), Array.from(b))
  assert.deepEqual(Array.from(ramp), snap)
  assert.equal(downsampleTo16k([], 48000).length, 0)
  assert.throws(() => downsampleTo16k([1], 0), RangeError)
  assert.throws(() => downsampleTo16k([1], NaN), RangeError)
})

test('createPcmCollector: 多块 push / finish 16k 采样、frames、durationMs、reset', () => {
  const c = createPcmCollector({ sampleRate: 48000, targetRate: 16000 })
  assert.equal(c.push(new Float32Array(2400).fill(0.5)), 2400)
  const chunk = new Float32Array(2400).fill(-0.5)
  const snap = Array.from(chunk)
  assert.equal(c.push(chunk), 4800)
  const r1 = c.finish()
  const r2 = c.finish()
  assert.equal(r1.samples.length, 1600)
  assert.equal(r1.frames, 1600)
  assert.equal(r1.durationMs, 100)
  assert.ok(Math.abs(r1.samples[0] - 0.5) < 0.01)
  assert.ok(Math.abs(r1.samples[799] + 0.5) < 0.01 || Math.abs(r1.samples[800] + 0.5) < 0.01)
  assert.deepEqual(Array.from(r1.samples), Array.from(r2.samples))
  assert.equal(r1.frames, r2.frames)
  assert.equal(r1.durationMs, r2.durationMs)
  assert.deepEqual(Array.from(chunk), snap)
  c.reset()
  const empty = c.finish()
  assert.equal(empty.samples.length, 0)
  assert.equal(empty.frames, 0)
  assert.equal(empty.durationMs, 0)
  const def = createPcmCollector()
  def.push(new Float32Array(4800).fill(0.25))
  const out = def.finish()
  assert.equal(out.samples.length, 1600)
  assert.equal(out.durationMs, 100)
  assert.equal(out.frames, 1600)
  const c441 = createPcmCollector({ sampleRate: 44100 })
  c441.push(new Float32Array(4410))
  const o441 = c441.finish()
  assert.equal(o441.samples.length, 1600)
  assert.ok(Math.abs(o441.durationMs - 100) < 1e-9)
})

test('WORKLET_SOURCE: 含注册名/registerProcessor/rms/postMessage 且可被 new Function 解析', () => {
  assert.equal(WORKLET_PROCESSOR_NAME, 'lysmor-rms-processor')
  assert.equal(typeof WORKLET_SOURCE, 'string')
  assert.ok(WORKLET_SOURCE.includes('registerProcessor'))
  assert.ok(WORKLET_SOURCE.includes(WORKLET_PROCESSOR_NAME))
  assert.ok(WORKLET_SOURCE.includes('rms'))
  assert.ok(WORKLET_SOURCE.includes('postMessage'))
  assert.ok(WORKLET_SOURCE.includes('AudioWorkletProcessor'))
  assert.ok(WORKLET_SOURCE.includes('process'))
  assert.ok(WORKLET_SOURCE.includes('samples'), '生产 worklet 必须随消息回传本批 Float32 采样')
  assert.doesNotThrow(() => new Function(WORKLET_SOURCE))
  // 实际执行：模拟 48 个 128 帧块，累计 6144 帧后推一次 {rms, frames, samples} 并 return true
  const posted = []
  let registeredName = null
  let registeredClass = null
  class FakeAWP {
    constructor() {
      this.port = { postMessage: (m) => posted.push(m) }
    }
  }
  const factory = new Function(
    'AudioWorkletProcessor',
    'registerProcessor',
    WORKLET_SOURCE + '\nreturn LysmorRmsProcessor;'
  )
  const Processor = factory(FakeAWP, (name, cls) => {
    registeredName = name
    registeredClass = cls
  })
  assert.equal(registeredName, WORKLET_PROCESSOR_NAME)
  assert.equal(registeredClass, Processor)
  const inst = new Processor()
  const block = new Float32Array(128).fill(0.5)
  for (let i = 0; i < 47; i += 1) assert.equal(inst.process([[block]]), true)
  assert.equal(posted.length, 0)
  assert.equal(inst.process([[block]]), true)
  assert.equal(posted.length, 1)
  assert.equal(posted[0].frames, 6144)
  assert.ok(Math.abs(posted[0].rms - 0.5) < 1e-5)
  assert.ok(posted[0].samples instanceof Float32Array, 'samples 必须是 Float32Array 副本')
  assert.equal(posted[0].samples.length, 6144)
  assert.equal(posted[0].samples[0], 0.5)
  assert.equal(posted[0].samples[6143], 0.5)
  // 空输入不抛且继续返回 true
  assert.equal(inst.process([]), true)
  assert.equal(inst.process([[]]), true)
  // 第二批是独立缓冲（不能复用上一批的 samples 引用）
  const block2 = new Float32Array(128).fill(0.25)
  for (let i = 0; i < 48; i += 1) assert.equal(inst.process([[block2]]), true)
  assert.equal(posted.length, 2)
  assert.equal(posted[1].frames, 6144)
  assert.ok(Math.abs(posted[1].rms - 0.25) < 1e-5)
  assert.ok(Math.abs(posted[1].samples[0] - 0.25) < 1e-5)
  assert.notEqual(posted[1].samples, posted[0].samples)
})

test('canUseWorklet / chooseCaptureMode: 真能力与回退判定', () => {
  assert.equal(canUseWorklet({ AudioWorkletNode: function () {}, audioContext: { audioWorklet: {} } }), true)
  assert.equal(chooseCaptureMode({ AudioWorkletNode: function () {}, audioContext: { audioWorklet: {} } }), 'worklet')
  function FakeAC() {}
  FakeAC.prototype.audioWorklet = {}
  assert.equal(canUseWorklet({ AudioWorkletNode: function () {}, AudioContext: FakeAC }), true)
  assert.equal(chooseCaptureMode({ AudioWorkletNode: function () {}, AudioContext: FakeAC }), 'worklet')
  const falses = [
    null,
    undefined,
    {},
    { audioContext: { audioWorklet: {} } },
    { AudioWorkletNode: function () {}, audioContext: {} },
    { AudioWorkletNode: function () {}, audioContext: { audioWorklet: null } },
    { AudioWorkletNode: function () {}, audioContext: { audioWorklet: 'nope' } },
    { AudioWorkletNode: function () {}, AudioContext: function () {} },
  ]
  for (const env of falses) {
    assert.equal(canUseWorklet(env), false)
    assert.equal(chooseCaptureMode(env), 'mediarecorder')
  }
})

test('纯函数两次调用 deepEqual 且不修改入参（汇总）', () => {
  const state = () => createEndpointMachine({ previewEnabled: true })
  const run = (m) => {
    const out = feedAll(m, [[0, true], [400, false], [800, false], [900, true], [1300, false], [2000, false]])
    return { events: out, stats: m.stats() }
  }
  assert.deepEqual(run(state()), run(state()))
  const payloadInput = { audio: 'abc', isFinal: true, requestId: 'asr-1' }
  assert.deepEqual(buildAsrPayload(payloadInput), buildAsrPayload(payloadInput))
  assert.deepEqual(payloadInput, { audio: 'abc', isFinal: true, requestId: 'asr-1' })
  const raw = { ok: true, text: 'x', isFinal: false, requestId: 'asr-2', latencyMs: 5 }
  assert.deepEqual(parseAsrResponse(raw), parseAsrResponse(raw))
  assert.deepEqual(raw, { ok: true, text: 'x', isFinal: false, requestId: 'asr-2', latencyMs: 5 })
  const audio = [0.1, -0.1, 0.2]
  assert.deepEqual(Array.from(floatTo16BitPCM(audio)), Array.from(floatTo16BitPCM(audio)))
  assert.deepEqual(Array.from(encodeWav(audio, 16000)), Array.from(encodeWav(audio, 16000)))
  assert.deepEqual(audio, [0.1, -0.1, 0.2])
})
