/** WP-B 接线测试：addressee 判定接入 say 排序管线、/voice/say 与客户端证据透传（基准方案 §3.2/§4.3/§4.4/§6.1/§6.4）。
 * 1) say.js 直接单测：ignored 返回形状/事件白名单无正文/零 classifier+agent/stats；judge 抛错回退 her；her/无证据/disabled 旧行为；
 *    seq 消耗（ignored 后下一 seq 立即）与 stale/迟到跳过判定；t0 ignored 出队消费且不更新 lastDeliveredT0。
 * 2) 真 apply + 真 HTTP /voice/say：规则 ignored 全链路（零 agent/无 routed+admitted/无 TTS/无 /voice/played/无 outbox）；
 *    seq 连续零等待；her 四路（vocative/owner/无 addressee/disabled）；假 llm 模型 other/her/超时/抛错回退；
 *    WP-C H1 ignored 零 W 上下文预取/召回、her 仍预取；WP-C M1 判定并行耗时；/voice/status 下发 probeTimeoutMs。
 * 3) 客户端静态/VM：__lysmorSpeaker.probe 证据采集与 150ms 超时回退；deliverText meta.addressee 白名单透传；ignored 不触发 fallback；MediaRecorder 路径证据。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const srcClient = path.join(SRC, 'client.js')
const loadSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)
const { createSayService } = await loadSrc('turn/say.js')

// config.js 的 CONFIG_PATH 在首次 import 时固化；先指向稳定临时目录（与 say-wiring/m3-wiring 同款）。
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-addressee-wiring-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH

const tick = () => new Promise((r) => setImmediate(r))
const waitTick = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms) {
  const t0 = Date.now()
  const limit = ms || 500
  while (Date.now() - t0 < limit) {
    if (await fn()) return true
    await waitTick(10)
  }
  return false
}

// ── 公共替身 ────────────────────────────────────────────────────────────────

function makeClock(start = 1000) {
  let now = start
  let seq = 0
  const timers = []
  const schedule = (fn, ms) => {
    const delay = Number.isFinite(Number(ms)) && Number(ms) > 0 ? Number(ms) : 0
    const t = { id: ++seq, at: now + delay, fn, cancelled: false }
    timers.push(t)
    return t
  }
  const cancelSchedule = (handle) => { if (handle) handle.cancelled = true }
  const set = (v) => { now = v }
  const pendingCount = () => timers.filter((t) => !t.cancelled).length
  async function advance(to) {
    const target = Number.isFinite(to) ? to : now
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      due.cancelled = true
      if (due.at > now) now = due.at
      due.fn()
      await tick(); await tick()
    }
    if (target > now) now = target
    await tick()
  }
  return { schedule, cancelSchedule, set, advance, pendingCount, now: () => now, timers }
}

function makeAgent() {
  const calls = []
  const textOf = (msg) => (msg && msg.content && msg.content[0] ? msg.content[0].text : '')
  const agent = {
    calls,
    inbox: { nextStep: [], nextTurn: [] },
    steer(msg) { calls.push({ method: 'steer', text: textOf(msg), msg }) },
    followup(msg) { calls.push({ method: 'followup', text: textOf(msg), msg }) },
    inject(msg) { calls.push({ method: 'inject', text: textOf(msg), msg }) },
    cancel(cause, opts) { calls.push({ method: 'cancel', args: [cause, opts] }) },
  }
  return agent
}

const steerTexts = (agent) => agent.calls.filter((c) => c.method === 'steer').map((c) => c.text)

function makeDirectSvc(opts) {
  const o = opts || {}
  const clock = o.clock || makeClock(1000)
  const agent = o.agent || makeAgent()
  const published = []
  let idSeq = 0
  const svc = createSayService({
    getAgent: typeof o.getAgent === 'function' ? o.getAgent : () => agent,
    digestFor: () => o.digest || {},
    workStateFor: () => ({ workPhase: 'thinking', toolRunning: false }),
    publish: (fields) => { published.push(fields) },
    measure: (stage, fn) => fn(),
    now: clock.now,
    schedule: clock.schedule,
    cancelSchedule: clock.cancelSchedule,
    newId: () => 'id-' + (++idSeq),
    gate: o.gate || { classifyByRules: () => ({ route: 'work', confidence: 1, source: 'rule', level: 'L1', why: 'test', latencyMs: 0 }) },
    classifier: o.classifier,
    addresseeJudge: o.addresseeJudge,
    onAccepted: o.onAccepted,
    reorderWindowMs: o.reorderWindowMs,
  })
  return { svc, agent, published, clock }
}

test('f 真 HTTP WP-C H1：ignored 不触发 W 预取/召回（无 prompt-fragment/recall、参数不含原文）；her 仍预取', async () => {
  const sid = 's-wp-c-h1'
  const textIgnored = 'SENTINEL_IGNORED_731 把输出存到 out.txt'
  const textHer = '小满，把输出存到 out.txt'
  const sess = makeSession(sid, '任务：把输出存到 out.txt')
  const agent = makeAgent()
  agent.session = sess.obj
  const recorder = makeFetchRecorder()
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } }, fetch: recorder.fetch })
  try {
    const h = env.h
    const seam = env.seam
    await seedSession(h, sess)
    const def = h.rec.sections.find((s) => s && s.name === 'lysmor:companion')
    if (def && typeof def.text === 'function') await def.text({ agent: { session: { id: sid } } })
    const prefetchEndpoints = () => recorder.calls.filter((c) => c.url.includes('/api/prompt-fragment') || c.url.includes('/api/recall'))
    const textAppears = (c, text) => {
      let u = c.url
      try { u = decodeURIComponent(u) } catch { /* ignore */ }
      return u.includes(text) || String(c.body || '').includes(text)
    }
    const rIgnored = await sendSay(h, { session: sid, text: textIgnored, utteranceId: 'u-h1-ign', epoch: 'e-h1', seq: 1, t0: Date.now(), addressee: { inCall: true, ownerScore: 0.1 } })
    assert.equal(rIgnored.status, 200, rIgnored.body)
    assert.equal(rIgnored.json.ignored, true)
    await waitTick(40)
    assert.equal(seam.contextStats.prefetches, 0, 'ignored 不得触发 prefetchContext')
    assert.equal(prefetchEndpoints().length, 0, 'ignored 不得请求 /api/prompt-fragment 或 /api/recall；calls=' + JSON.stringify(recorder.calls))
    assert.equal(recorder.calls.some((c) => textAppears(c, textIgnored)), false, 'ignored 原文不得出现在任何请求 URL/体')
    // her 路径（称呼规则直接 her）仍触发预取
    const rHer = await sendSay(h, { session: sid, text: textHer, utteranceId: 'u-h1-her', epoch: 'e-h1', seq: 2, t0: Date.now(), addressee: { inCall: true, ownerScore: 0.1 } })
    assert.equal(rHer.status, 200, rHer.body)
    assert.equal(rHer.json.ignored, undefined)
    assert.equal(rHer.json.admission.result, 'steered')
    const ok = await waitFor(() => prefetchEndpoints().some((c) => c.url.includes('/api/prompt-fragment')) && prefetchEndpoints().some((c) => c.url.includes('/api/recall')), 500)
    assert.equal(seam.contextStats.prefetches, 1, 'her 路径应恰好触发一次 prefetchContext')
    assert.ok(ok, 'her 路径应请求 prompt-fragment 与 recall')
    assert.ok(prefetchEndpoints().some((c) => textAppears(c, textHer)), 'her 预取请求应携带本句文本')
  } finally { env.cleanup() }
})

// ── 1. say.js 直接单测 ──────────────────────────────────────────────────────

test('say.js：addressee 判 other → ignored 返回/白名单事件（无正文）；并行分类无副作用、零 routed/admitted/agent', async () => {
  let judgeCalls = 0
  let judgeArgs = null
  let gateCalls = 0
  let classifierCalls = 0
  const verdict = { target: 'other', respond: false, source: 'rule', confidence: 0.95, reason: 'voiceprint-other', latencyMs: 4 }
  const acoustic = { inCall: true, ownerScore: 0.1, wakeWord: false, duringPlayback: false, speechMs: 500 }
  const env = makeDirectSvc({
    addresseeJudge: async (q) => { judgeCalls += 1; judgeArgs = q; return verdict },
    gate: { classifyByRules: () => { gateCalls += 1; return { route: 'work', confidence: 1, source: 'rule', level: 'L1', latencyMs: 0 } } },
    classifier: { classify: async () => { classifierCalls += 1; return { route: 'work', confidence: 1, source: 'model' } } },
  })
  env.svc.turnStarted('s', 1)
  const text = '把输出存到 out.txt'
  const out = await env.svc.say({ session: 's', text, utteranceId: 'u-ign', addressee: acoustic })
  assert.equal(judgeCalls, 1, '有 addresseeJudge + 对象证据必须判一次')
  assert.deepEqual(judgeArgs, { text, acoustic, session: 's' })
  assert.deepEqual(out, {
    ok: true, session: 's', utteranceId: 'u-ign', ignored: true, addressed: false,
    addressee: { target: 'other', source: 'rule', confidence: 0.95, reason: 'voiceprint-other', latencyMs: 4 },
    route: null,
    admission: { result: 'none', action: 'none', why: 'not-addressed', delivery: 'none' },
    ack: null,
  })
  assert.equal(env.agent.calls.length, 0, 'ignored 不得触达 agent 任何方法')
  // WP-C M1：addressee 与路由分类并行，gate/规则层可能已执行一次；但不得发布 routed/admitted/admission。
  assert.ok(gateCalls >= 0 && gateCalls <= 1, '并行路由规则层最多执行一次：' + gateCalls)
  assert.equal(classifierCalls, 0, '规则命中时不应调用 classifier 模型')
  assert.equal(env.published.length, 1, '只发布 utterance/ignored，无 routed/admitted')
  const ev = env.published[0]
  assert.equal(ev.type, 'utterance/ignored')
  assert.equal(ev.session, 's')
  assert.equal(ev.lane, 'work')
  assert.deepEqual(ev.payload, { id: 'u-ign', target: 'other', source: 'rule', confidence: 0.95, reason: 'voiceprint-other', latencyMs: 4 })
  assert.deepEqual(Object.keys(ev.payload).sort(), ['confidence', 'id', 'latencyMs', 'reason', 'source', 'target'], 'payload 只能有白名单字段')
  assert.ok(!JSON.stringify(ev).includes('把输出存到') && !JSON.stringify(ev).includes('out.txt'), '事件不得包含正文')
  const st = env.svc.stats()
  assert.equal(st.ignoredAddressee, 1)
  assert.equal(st.addresseeErrors, 0)
  assert.equal(st.admitted, 0)
})

test('say.js WP-C M1：addresseeJudge 180ms 与 classifier 180ms 并行（her <330ms；ignored 约 max 且零 routed/agent/onAccepted）', async (t) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const run = async (verdict) => {
    const accepted = []
    let addresseeCalls = 0
    let classifierCalls = 0
    const env = makeDirectSvc({
      addresseeJudge: async () => { addresseeCalls += 1; await sleep(180); return verdict },
      classifier: { classify: async () => { classifierCalls += 1; await sleep(180); return { route: 'work', confidence: 0.9, source: 'model', level: 'L1', why: 'test' } } },
      gate: { classifyByRules: () => null },
      onAccepted: (sid, text) => accepted.push({ sid, text }),
    })
    env.svc.turnStarted('s', 1)
    const started = Date.now()
    const out = await env.svc.say({ session: 's', text: '晚上吃什么好呢', utteranceId: 'u-m1', addressee: { inCall: true, ownerScore: null } })
    const elapsed = Date.now() - started
    return { out, elapsed, accepted, addresseeCalls, classifierCalls, env }
  }
  const her = await run({ target: 'her', respond: true, source: 'model', confidence: 0.9, reason: 'semantic', latencyMs: 1 })
  t.diagnostic('WP-C M1 parallel her elapsed=' + her.elapsed + 'ms')
  assert.equal(her.out.ok, true)
  assert.equal(her.out.ignored, undefined)
  assert.equal(her.out.route.route, 'work')
  assert.equal(her.out.admission.result, 'steered')
  assert.equal(her.addresseeCalls, 1)
  assert.equal(her.classifierCalls, 1)
  assert.deepEqual(her.accepted, [{ sid: 's', text: '晚上吃什么好呢' }])
  assert.ok(her.elapsed < 330, '并行 her 总耗时须明显低于串行 360ms：实际 ' + her.elapsed + 'ms')
  const ignored = await run({ target: 'other', respond: false, source: 'model', confidence: 0.9, reason: 'semantic', latencyMs: 1 })
  t.diagnostic('WP-C M1 parallel ignored elapsed=' + ignored.elapsed + 'ms')
  assert.equal(ignored.out.ok, true)
  assert.equal(ignored.out.ignored, true)
  assert.equal(ignored.out.ack, null)
  assert.equal(ignored.out.route, null)
  assert.equal(ignored.addresseeCalls, 1)
  assert.equal(ignored.classifierCalls, 1, '并行时路由 classifier 可能已发起（结果被丢弃）')
  assert.deepEqual(ignored.accepted, [], 'ignored 不得调用 onAccepted')
  assert.equal(ignored.env.agent.calls.length, 0)
  assert.deepEqual(ignored.env.published.map((e) => e.type), ['utterance/ignored'])
  assert.ok(ignored.elapsed >= 140 && ignored.elapsed < 330, 'ignored 约 max(180,180) 且不得串行叠加：实际 ' + ignored.elapsed + 'ms')
})

test('say.js：judge 抛错计入 addresseeErrors 并按 her 走原流程；her/disabled/无 addressee 不改变旧输出与不调用 judge', async () => {
  const workGate = { classifyByRules: () => ({ route: 'work', confidence: 1, source: 'rule', level: 'L1', latencyMs: 0 }) }
  // judge 抛错 → 当 her 继续
  const errEnv = makeDirectSvc({ addresseeJudge: async () => { throw new Error('boom') }, gate: workGate })
  errEnv.svc.turnStarted('s', 1)
  let r = await errEnv.svc.say({ session: 's', text: '用 A', utteranceId: 'u-e1', addressee: { inCall: true, ownerScore: 0.9 } })
  assert.equal(r.ok, true)
  assert.equal(r.route.route, 'work')
  assert.equal(r.admission.result, 'steered')
  assert.equal(r.ack, '好，记下了')
  assert.equal('ignored' in r, false)
  assert.equal('addressee' in r, false)
  assert.deepEqual(errEnv.published.map((e) => e.type), ['utterance/routed', 'utterance/admitted'])
  assert.equal(errEnv.svc.stats().addresseeErrors, 1)
  assert.equal(errEnv.svc.stats().ignoredAddressee, 0)
  // her verdict → 旧字段不变
  let herJudgeCalls = 0
  const herEnv = makeDirectSvc({ addresseeJudge: async () => { herJudgeCalls += 1; return { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'wake', latencyMs: 1 } }, gate: workGate })
  herEnv.svc.turnStarted('s', 1)
  r = await herEnv.svc.say({ session: 's', text: '用 A', utteranceId: 'u-h1', addressee: { inCall: true, wakeWord: true } })
  assert.equal(herJudgeCalls, 1)
  assert.equal(r.admission.result, 'steered')
  assert.equal(r.ack, '好，记下了')
  assert.equal('ignored' in r, false)
  assert.equal('addressee' in r, false)
  // disabled verdict → 旧行为
  const disEnv = makeDirectSvc({ addresseeJudge: async () => ({ target: 'her', respond: true, source: 'disabled', reason: 'disabled', confidence: 1, latencyMs: 0 }), gate: workGate })
  disEnv.svc.turnStarted('s', 1)
  r = await disEnv.svc.say({ session: 's', text: '用 A', utteranceId: 'u-d1', addressee: { inCall: true, ownerScore: 0.1 } })
  assert.equal(r.admission.result, 'steered')
  assert.equal('ignored' in r, false)
  assert.equal(disEnv.svc.stats().ignoredAddressee, 0)
  // 无 addressee / 非对象 addressee → 不调用 judge，旧路径
  let noEvCalls = 0
  const noEnv = makeDirectSvc({ addresseeJudge: async () => { noEvCalls += 1; return { target: 'other', respond: false, source: 'rule', confidence: 1, reason: 'x', latencyMs: 0 } }, gate: workGate })
  noEnv.svc.turnStarted('s', 1)
  r = await noEnv.svc.say({ session: 's', text: '用 A', utteranceId: 'u-n1' })
  assert.equal(noEvCalls, 0)
  assert.equal(r.admission.result, 'steered')
  assert.equal('ignored' in r, false)
  r = await noEnv.svc.say({ session: 's', text: '用 B', utteranceId: 'u-n2', addressee: [] })
  assert.equal(noEvCalls, 0)
  assert.equal(r.admission.result, 'steered')
})

test('say.js：ignored 消耗 seq（seqLast 推进）、旧 seq/stale 不判 addressee；t0 ignored 出队消费且不更新 lastDeliveredT0；迟到守卫优先', async () => {
  const clock = makeClock(1000)
  const judgeCalls = []
  const judge = async (q) => {
    judgeCalls.push(q)
    const a = q.acoustic || {}
    if (a.ownerScore !== null && a.ownerScore !== undefined && a.ownerScore <= 0.45) return { target: 'other', respond: false, source: 'rule', confidence: 1, reason: 'voiceprint-other', latencyMs: 0 }
    return { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'voiceprint-owner', latencyMs: 0 }
  }
  const env = makeDirectSvc({ clock, addresseeJudge: judge })
  env.svc.turnStarted('s', 1)
  const r1 = await env.svc.say({ session: 's', text: '把输出存到 out.txt', utteranceId: 'u-1', seq: 1, epoch: 'e1', t0: 1000, addressee: { inCall: true, ownerScore: 0.1 } })
  assert.equal(r1.ignored, true)
  assert.equal(r1.admission.result, 'none')
  assert.equal(env.clock.timers.length, 0)
  assert.equal(env.agent.calls.length, 0)
  assert.equal(env.svc.stats().ignoredAddressee, 1)
  // seq=2 同 epoch：若 seq1 未消耗会进缺口窗等 300ms；此处零等待立即 steered。
  const r2 = await env.svc.say({ session: 's', text: '用 A', utteranceId: 'u-2', seq: 2, epoch: 'e1', t0: 1000, addressee: { inCall: true, ownerScore: 0.9 } })
  assert.equal(r2.ignored, undefined)
  assert.equal(r2.outOfOrder, undefined)
  assert.equal(r2.admission.result, 'steered')
  assert.equal(env.clock.timers.length, 0, 'seq2 不得等待缺口窗')
  assert.equal(env.clock.now(), 1000, 'seq2 零等待：时钟未推进')
  assert.deepEqual(steerTexts(env.agent), ['用 A'])
  // 旧 seq（<= seqLast）仍走原 stale 逻辑，不判 addressee
  const callsBeforeStale = judgeCalls.length
  const r3 = await env.svc.say({ session: 's', text: '把输出存到 out.txt', utteranceId: 'u-stale', seq: 1, epoch: 'e1', t0: 1000, addressee: { inCall: true, ownerScore: 0.1 } })
  assert.equal(judgeCalls.length, callsBeforeStale, 'seqStale 条目不得再判 addressee')
  assert.equal(r3.outOfOrder, true)
  assert.equal(r3.admission.result, 'none')
  assert.equal(r3.ack, '这句来晚了，没插进去')
  assert.equal(env.svc.stats().ignoredAddressee, 1, 'stale 不增加 ignoredAddressee')
  assert.equal(env.agent.calls.length, 1, 'stale 不调 agent')

  // t0-only：ignored 消费 pending 条目；不算已投递（不更新 lastDeliveredT0）
  const clock2 = makeClock(2000)
  const jc2 = []
  const env2 = makeDirectSvc({
    clock: clock2,
    addresseeJudge: async (q) => {
      jc2.push(q)
      if (q.acoustic.ownerScore === 0.1) return { target: 'other', respond: false, source: 'rule', confidence: 1, reason: 'voiceprint-other', latencyMs: 0 }
      return { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'wake', latencyMs: 0 }
    },
  })
  env2.svc.turnStarted('s2', 1)
  const pIgn = env2.svc.say({ session: 's2', text: '把输出存到 out.txt', utteranceId: 'u-t0-ign', t0: 2000, addressee: { inCall: true, ownerScore: 0.1 } })
  assert.equal(jc2.length, 0, 't0 窗口内不得提前判定')
  await clock2.advance(2300)
  const rIgn = await pIgn
  assert.equal(rIgn.ignored, true)
  assert.equal(rIgn.ack, null)
  assert.equal(env2.agent.calls.length, 0)
  assert.equal(env2.svc.stats().ignoredAddressee, 1)
  // 若 ignored 误更新 lastDeliveredT0=2000，t0=1500 的下一句会被 M-4 判迟到；必须仍正常 steered。
  const pHer = env2.svc.say({ session: 's2', text: '用 A', utteranceId: 'u-t0-her', t0: 1500, addressee: { inCall: true, ownerScore: 0.9 } })
  await clock2.advance(2500)
  const rHer = await pHer
  assert.equal(rHer.outOfOrder, undefined, 'ignored 不算已投递，不得触发迟到守卫')
  assert.equal(rHer.admission.result, 'steered')
  assert.deepEqual(steerTexts(env2.agent), ['用 A'])

  // t0 迟到条目：不判 addressee，保持 M-4 迟到 ack
  const clock3 = makeClock(3000)
  const jc3 = []
  const env3 = makeDirectSvc({ clock: clock3, addresseeJudge: async (q) => { jc3.push(q); return { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'wake', latencyMs: 0 } } })
  env3.svc.turnStarted('s3', 1)
  const pA = env3.svc.say({ session: 's3', text: '用 A', utteranceId: 'u-late-a', t0: 3000, addressee: { inCall: true, ownerScore: 0.9 } })
  await clock3.advance(3300)
  const rA = await pA
  assert.equal(rA.admission.result, 'steered')
  const jcBeforeLate = jc3.length
  clock3.set(3400)
  const rLate = await env3.svc.say({ session: 's3', text: '用 B', utteranceId: 'u-late-b', t0: 2900, addressee: { inCall: true, ownerScore: 0.1 } })
  assert.equal(jc3.length, jcBeforeLate, 't0 迟到条目不判 addressee')
  assert.equal(rLate.outOfOrder, true)
  assert.equal(rLate.admission.result, 'none')
  assert.equal(rLate.ack, '这句来晚了，没插进去')
  assert.deepEqual(steerTexts(env3.agent), ['用 A'])
})

// ── 2. 真 apply + 真 HTTP /voice/say ────────────────────────────────────────

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => { for (const fn of listeners.get(name) || []) { if (name === 'session/event') await fn(a, b); else await fn(a, async () => b || { kind: 'enter', messages: [] }) } }
  return listeners
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-addressee-wiring-state-'))
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = typeof o.fetch === 'function' ? o.fetch : () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?addrw=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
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
  return { h, dir, mod, cleanup, seam: h.ctx.__lysmorTest, services: o.services || {} }
}

function makeSession(sid, text) {
  const events = [{ type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: text || '任务：把输出存到 out.txt' }] } }]
  return { id: sid, events, obj: { id: sid, ownEvents: () => events } }
}

async function seedSession(h, sess) {
  await h.ctx.emit('session/event', sess.obj, { type: 'turn/start', data: { turn: 1 } })
  await h.ctx.emit('session/event', sess.obj, sess.events[0])
}

function sendSay(h, body) {
  return h.call('/__lysmor-companion/voice/say', { method: 'POST', body })
}

function eventBaseSeq(seam) {
  const evs = seam.eventBus.replayFrom('').events
  return evs.length ? evs[evs.length - 1].seq : 0
}
function eventsSince(seam, baseSeq) {
  return seam.eventBus.replayFrom('').events.filter((e) => e.seq > baseSeq)
}

function readOutbox(dir) {
  const shard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
  try { return fs.readFileSync(shard, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}

function makeFetchRecorder() {
  const calls = []
  const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
  const fetch = async (url, init) => {
    let body = ''
    try { if (init && typeof init.body === 'string') body = init.body } catch { body = '' }
    const u = String(url)
    calls.push({ url: u, method: (init && init.method) || 'GET', body })
    if (u.includes('/services')) return json({ services: [] })
    if (u.includes('/api/health')) return json({ ok: true, mode: 'standalone' })
    if (u.includes('/api/prompt-fragment')) return json({ ok: true, mood: '平静', address: '阿澈', activity: '在桌前', now: { iso: '2026-12-18 20:00', weekday: '五' }, format: '说话简短' })
    if (u.includes('/api/recall')) return json({ ok: true, items: [] })
    return json({ ok: true })
  }
  return { fetch, calls }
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
    for (const [k, v] of Object.entries(patch || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v)) full[k] = Object.assign({}, full[k] || {}, v)
      else full[k] = v
    }
    fs.writeFileSync(resolved, JSON.stringify(full, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

async function withDisabledAddressee(fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'saveConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  const saved = cfgMod.saveConfig({ addressee: { enabled: false } })
  assert.equal(saved.ok, true, '临时 saveConfig 应成功：' + JSON.stringify(saved))
  assert.equal(cfgMod.loadConfig().addressee.enabled, false)
  try {
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

test('a 真 HTTP /voice/say：规则 ignored 全链路（200 ignored/零 agent/仅 ignored 事件无正文/无 TTS/无 played/无 outbox）', async () => {
  const sid = 's-bound'
  const sess = makeSession(sid, '任务：把输出存到 out.txt')
  const agent = makeAgent()
  agent.session = sess.obj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    const seam = env.seam
    await seedSession(h, sess)
    const baseSeq = eventBaseSeq(seam)
    const r = await sendSay(h, {
      session: sid, text: '把输出存到 out.txt', utteranceId: 'u-a1', epoch: 'ep1', seq: 1, t0: Date.now(),
      addressee: { inCall: true, ownerScore: 0.1 },
    })
    assert.equal(r.status, 200, r.body)
    const j = r.json
    assert.equal(j.ok, true)
    assert.equal(j.ignored, true)
    assert.equal(j.addressed, false)
    assert.equal(j.ack, null)
    assert.equal(j.route, null)
    assert.equal(j.utteranceId, 'u-a1')
    assert.equal(j.addressee.target, 'other')
    assert.equal(j.addressee.source, 'rule')
    assert.equal(j.addressee.reason, 'voiceprint-other')
    assert.ok(typeof j.addressee.confidence === 'number' && j.addressee.confidence >= 0.5)
    assert.ok(Number.isFinite(j.addressee.latencyMs))
    assert.deepEqual(j.admission, { result: 'none', action: 'none', why: 'not-addressed', delivery: 'none' })
    assert.equal(agent.calls.filter((c) => ['steer', 'followup', 'cancel', 'inject'].includes(c.method)).length, 0, 'ignored 零 agent 调用')
    assert.equal(seam.sayService.stats().ignoredAddressee, 1)
    await waitTick(20)
    const evs = eventsSince(seam, baseSeq)
    const utt = evs.filter((e) => String(e.type || '').startsWith('utterance/'))
    assert.deepEqual(utt.map((e) => e.type), ['utterance/ignored'], '事件流只应有 utterance/ignored（无 routed/admitted）')
    assert.equal(evs.some((e) => e.type === 'utterance/routed' || e.type === 'utterance/admitted'), false)
    const ev = utt[0]
    assert.equal(ev.session, sid)
    assert.equal(ev.lane, 'work')
    assert.deepEqual(Object.keys(ev.payload).sort(), ['confidence', 'id', 'latencyMs', 'reason', 'source', 'target'], 'ignored payload 仅白名单字段')
    assert.equal(ev.payload.id, 'u-a1')
    assert.equal(ev.payload.target, 'other')
    assert.equal(ev.payload.source, 'rule')
    assert.equal(ev.payload.reason, 'voiceprint-other')
    assert.ok(!JSON.stringify(evs).includes('把输出存到') && !JSON.stringify(evs).includes('out.txt'), '事件 JSON 不得含文本/why')
    // 无 TTS/入队/队列/已播/写回
    const q = await h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid), { method: 'GET' })
    assert.equal(q.status, 200)
    assert.equal(q.json.items.length, 0, 'ignored 不得入 TTS/朗读队列')
    assert.equal(q.json.count, 0)
    assert.equal(seam.queuedBySession.has(sid), false)
    assert.equal(seam.playbackState.has(sid), false, '不得有 /voice/played 快照')
    assert.equal(seam.spokenByTurn.has(sid), false)
    await waitTick(30)
    assert.equal(readOutbox(env.dir).filter((rec) => rec.sid === sid).length, 0, 'ignored 不得写回 outbox')
  } finally { env.cleanup() }
})

test('b 真 HTTP /voice/say seq 消耗：seq1 ignored 后同 epoch seq2 立即 steered（不等待 300ms 缺口窗）', async () => {
  const sid = 's-wp-b-seq'
  const sess = makeSession(sid, '任务：把输出存到 out.txt')
  const agent = makeAgent()
  agent.session = sess.obj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    const seam = env.seam
    await seedSession(h, sess)
    const r1 = await sendSay(h, {
      session: sid, text: '把输出存到 out.txt', utteranceId: 'u-e1-1', epoch: 'ep-b', seq: 1, t0: Date.now(),
      addressee: { inCall: true, ownerScore: 0.1 },
    })
    assert.equal(r1.status, 200, r1.body)
    assert.equal(r1.json.ignored, true)
    assert.equal(seam.sayService.stats().ignoredAddressee, 1)
    const started = Date.now()
    const r2 = await sendSay(h, {
      session: sid, text: '用 A', utteranceId: 'u-e1-2', epoch: 'ep-b', seq: 2, t0: Date.now(),
      addressee: { inCall: true, ownerScore: 0.9 },
    })
    const elapsed = Date.now() - started
    assert.equal(r2.status, 200, r2.body)
    const j2 = r2.json
    assert.equal(j2.ok, true)
    assert.equal(!!j2.ignored, false)
    assert.ok(j2.route && j2.route.route === 'work', '第二句应正常路由：' + JSON.stringify(j2.route))
    assert.notEqual(j2.admission.result, 'none', '第二句不得被误判 gap none')
    assert.notEqual(j2.admission.result, 'outOfOrder')
    assert.equal(j2.admission.result, 'steered')
    assert.notEqual(j2.ack, null)
    assert.ok(elapsed < 280, 'seq2 不得等待 300ms 缺口窗：实际 ' + elapsed + 'ms')
    assert.deepEqual(steerTexts(agent), ['用 A'])
    assert.equal(seam.sayService.stats().ignoredAddressee, 1)
  } finally { env.cleanup() }
})

test('c 真 HTTP /voice/say her 路径：vocative/owner 高分/无 addressee/disabled 均 steered 且 ack 非空', async () => {
  const sids = ['s-c1', 's-c2', 's-c3', 's-c4']
  const store = {}
  const agents = new Map()
  const sessions = new Map()
  for (const sid of sids) {
    // E9：任意时刻最多一个普通 bound active；本用例需四个会话依次可用，用 control 标记保持 active（不参与 primary 选举）。
    store[sid] = { bound: true, rational: false, control: true }
    const sess = makeSession(sid, '任务：改成 out.txt')
    const agent = makeAgent()
    agent.session = sess.obj
    agents.set(sid, agent)
    sessions.set(sid, sess)
  }
  const env = await loadPlugin({
    store,
    services: { agents: { get: (id) => agents.get(id) || null } },
  })
  try {
    const h = env.h
    const seam = env.seam
    for (const sid of sids) await seedSession(h, sessions.get(sid))
    // ① 称呼命中 + ownerScore 0.1 → her
    let r = await sendSay(h, { session: 's-c1', text: '小满，把输出存到 out.txt', utteranceId: 'u-c1', epoch: 'e-c1', seq: 1, t0: Date.now(), addressee: { inCall: true, ownerScore: 0.1 } })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.ignored, undefined)
    assert.equal(r.json.route.route, 'work')
    assert.equal(r.json.admission.result, 'steered')
    assert.ok(typeof r.json.ack === 'string' && r.json.ack.length > 0)
    assert.deepEqual(steerTexts(agents.get('s-c1')), ['小满，把输出存到 out.txt'])
    // ② ownerScore 0.9（无 vocative）→ her
    r = await sendSay(h, { session: 's-c2', text: '改成 out.txt', utteranceId: 'u-c2', epoch: 'e-c2', seq: 1, t0: Date.now(), addressee: { inCall: true, ownerScore: 0.9 } })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.ignored, undefined)
    assert.equal(r.json.admission.result, 'steered')
    assert.ok(typeof r.json.ack === 'string' && r.json.ack.length > 0)
    assert.deepEqual(steerTexts(agents.get('s-c2')), ['改成 out.txt'])
    // ③ 无 addressee 字段 → 旧行为
    r = await sendSay(h, { session: 's-c3', text: '改成 out.txt', utteranceId: 'u-c3', epoch: 'e-c3', seq: 1, t0: Date.now() })
    assert.equal(r.status, 200, r.body)
    assert.equal(r.json.ok, true)
    assert.equal(r.json.ignored, undefined)
    assert.equal('addressee' in r.json, false, '旧客户端响应不得多出 addressee 字段')
    assert.equal(r.json.admission.result, 'steered')
    assert.ok(typeof r.json.ack === 'string' && r.json.ack.length > 0)
    assert.deepEqual(steerTexts(agents.get('s-c3')), ['改成 out.txt'])
    // ④ addressee.enabled=false（saveConfig 临时改，finally 恢复）→ ownerScore 0.1 仍 her
    await withDisabledAddressee(async () => {
      const rd = await sendSay(h, { session: 's-c4', text: '把输出存到 out.txt', utteranceId: 'u-c4', epoch: 'e-c4', seq: 1, t0: Date.now(), addressee: { inCall: true, ownerScore: 0.1 } })
      assert.equal(rd.status, 200, rd.body)
      assert.equal(rd.json.ok, true)
      assert.equal(rd.json.ignored, undefined)
      assert.equal(rd.json.admission.result, 'steered')
      assert.ok(typeof rd.json.ack === 'string' && rd.json.ack.length > 0)
      assert.deepEqual(steerTexts(agents.get('s-c4')), ['把输出存到 out.txt'])
    })
    assert.equal(seam.sayService.stats().ignoredAddressee, 0, 'her 四路不得计 ignoredAddressee')
  } finally { env.cleanup() }
})

test('g /voice/status：下发 addressee.speaker（probeTimeoutMs/rejectThreshold）与 bargeGate.enabled，不泄漏密钥/服务地址', async () => {
  await withTempConfig({}, async () => {
    const env = await loadPlugin({ store: {} })
    try {
      const r = await env.h.call('/__lysmor-companion/voice/status', { method: 'GET' })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.addressee.speaker.probeTimeoutMs, 600)
      assert.equal(r.json.addressee.speaker.rejectThreshold, 0.45)
      assert.equal(r.json.addressee.speaker.matchThreshold, 0.7)
      assert.deepEqual(r.json.addressee.bargeGate, { enabled: true })
      const raw = JSON.stringify(r.json)
      assert.equal(/token|serviceUrl/i.test(raw), false, '/voice/status 不得泄漏 token/serviceUrl')
    } finally { env.cleanup() }
  })
  await withTempConfig({ voice: { apiKey: 'SECRET_SHOULD_NOT_LEAK' }, addressee: { speaker: { probeTimeoutMs: 40, rejectThreshold: 0.8, matchThreshold: 0.9 }, bargeGate: { enabled: false } } }, async () => {
    const env = await loadPlugin({ store: {} })
    try {
      const r = await env.h.call('/__lysmor-companion/voice/status', { method: 'GET' })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.addressee.speaker.probeTimeoutMs, 40)
      assert.equal(r.json.addressee.speaker.rejectThreshold, 0.8)
      assert.equal(r.json.addressee.speaker.matchThreshold, 0.9)
      assert.deepEqual(r.json.addressee.bargeGate, { enabled: false })
      const raw = JSON.stringify(r.json)
      assert.equal(raw.includes('SECRET_SHOULD_NOT_LEAK'), false, '/voice/status 不得回显 API Key 明文')
      assert.equal(/token|serviceUrl/i.test(raw), false, '/voice/status 不得泄漏 token/serviceUrl')
    } finally { env.cleanup() }
  })
})

function makeFakeLlm(opts) {
  const o = opts || {}
  const calls = []
  return {
    calls,
    async *stream(req) {
      calls.push(req)
      const sys = String((req && req.system) || '')
      const isAddressee = sys.includes('说话对象分类器')
      if (o.delayMs > 0) await new Promise((r) => setTimeout(r, o.delayMs))
      if (isAddressee) {
        if (o.mode === 'hang') await new Promise(() => {})
        if (o.mode === 'throw') throw new Error('fake llm boom')
        yield { type: 'text-delta', text: o.addresseeReply || '{"target":"her","confidence":0.9}' }
      } else {
        yield { type: 'text-delta', text: '{"route":"work","confidence":0.9,"why":"任务"}' }
      }
      yield { type: 'finish' }
    },
  }
}

test('d 真 HTTP /voice/say 模型路径：假 llm 返回 other→ignored；her→steered；超时/抛错→回退 her steered', async () => {
  const text = '晚上吃什么好呢'
  const evidence = { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: false, speechMs: 800 }
  // ① 模型 other → ignored
  await withTempConfig({ model: { provider: 'fake', model: 'm' } }, async () => {
    const sid = 's-d1'
    const sess = makeSession(sid, '任务：聊天')
    const agent = makeAgent(); agent.session = sess.obj
    const llm = makeFakeLlm({ addresseeReply: '{"target":"other","confidence":0.9}' })
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) }, llm } })
    try {
      const h = env.h; const seam = env.seam
      await seedSession(h, sess)
      const baseSeq = eventBaseSeq(seam)
      const r = await sendSay(h, { session: sid, text, utteranceId: 'u-d1', epoch: 'e-d1', seq: 1, t0: Date.now(), addressee: evidence })
      assert.equal(r.status, 200, r.body)
      const j = r.json
      assert.equal(j.ok, true)
      assert.equal(j.ignored, true)
      assert.equal(j.addressed, false)
      assert.equal(j.ack, null)
      assert.equal(j.addressee.target, 'other')
      assert.equal(j.addressee.source, 'model')
      assert.equal(j.addressee.reason, 'semantic')
      assert.equal(j.addressee.confidence, 0.9)
      assert.equal(agent.calls.length, 0)
      const addrCalls = llm.calls.filter((c) => String(c.system).includes('说话对象分类器'))
      const routeCalls = llm.calls.filter((c) => !String(c.system).includes('说话对象分类器'))
      assert.equal(addrCalls.length, 1, 'ignored 路径 addressee 模型只调用一次')
      assert.equal(routeCalls.length, 1, 'WP-C M1：并行路由分类已发起一次（ignored 后结果丢弃，无副作用）')
      assert.equal(addrCalls[0].purpose, 'addressee', 'L2：addressee 调用必须带 purpose=addressee')
      assert.equal(routeCalls[0].purpose, 'route', '既有 classifier 仍 purpose=route')
      const req = addrCalls[0]
      assert.ok(String(req.system).includes('说话对象分类器'))
      assert.equal(req.maxTokens, 32)
      assert.ok(String(req.messages[0].content[0].text).includes(text))
      const evs = eventsSince(seam, baseSeq)
      const utt = evs.filter((e) => String(e.type || '').startsWith('utterance/'))
      assert.deepEqual(utt.map((e) => e.type), ['utterance/ignored'])
      assert.ok(!JSON.stringify(evs).includes(text), '模型路径 ignored 事件也不得泄漏正文')
    } finally { env.cleanup() }
  })
  // ② 模型 her → 继续路由 → steered
  await withTempConfig({ model: { provider: 'fake', model: 'm' } }, async () => {
    const sid = 's-d2'
    const sess = makeSession(sid, '任务：聊天')
    const agent = makeAgent(); agent.session = sess.obj
    const llm = makeFakeLlm({ addresseeReply: '{"target":"her","confidence":0.9}' })
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) }, llm } })
    try {
      const h = env.h; const seam = env.seam
      await seedSession(h, sess)
      const baseSeq = eventBaseSeq(seam)
      const r = await sendSay(h, { session: sid, text, utteranceId: 'u-d2', epoch: 'e-d2', seq: 1, t0: Date.now(), addressee: evidence })
      assert.equal(r.status, 200, r.body)
      const j = r.json
      assert.equal(j.ok, true)
      assert.equal(j.ignored, undefined)
      assert.equal(j.route.route, 'work')
      assert.equal(j.admission.result, 'steered')
      assert.equal(j.ack, '好，记下了')
      assert.deepEqual(steerTexts(agent), [text])
      assert.equal(llm.calls.length, 2, 'her 路径并行调用 addressee 与路由分类')
      const addrCalls2 = llm.calls.filter((c) => String(c.system).includes('说话对象分类器'))
      const routeCalls2 = llm.calls.filter((c) => !String(c.system).includes('说话对象分类器'))
      assert.equal(addrCalls2.length, 1)
      assert.equal(routeCalls2.length, 1)
      assert.equal(addrCalls2[0].purpose, 'addressee')
      assert.equal(routeCalls2[0].purpose, 'route')
      const evs = eventsSince(seam, baseSeq)
      const utt = evs.filter((e) => String(e.type || '').startsWith('utterance/'))
      assert.deepEqual(utt.map((e) => e.type), ['utterance/routed', 'utterance/admitted'])
      assert.equal(seam.sayService.stats().ignoredAddressee, 0)
    } finally { env.cleanup() }
  })
  // ③ 模型永不 resolve（modelBudgetMs=30）→ 超时回退 her → 路由 → steered
  await withTempConfig({ model: { provider: 'fake', model: 'm' }, addressee: { modelBudgetMs: 30 } }, async () => {
    const sid = 's-d3'
    const sess = makeSession(sid, '任务：聊天')
    const agent = makeAgent(); agent.session = sess.obj
    const llm = makeFakeLlm({ mode: 'hang' })
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) }, llm } })
    try {
      const h = env.h
      await seedSession(h, sess)
      const started = Date.now()
      const r = await sendSay(h, { session: sid, text, utteranceId: 'u-d3', epoch: 'e-d3', seq: 1, t0: Date.now(), addressee: evidence })
      const elapsed = Date.now() - started
      assert.equal(r.status, 200, r.body)
      const j = r.json
      assert.equal(j.ok, true)
      assert.equal(j.ignored, undefined, '超时必须回退 her，不得 ignored')
      assert.equal(j.route.route, 'work')
      assert.equal(j.admission.result, 'steered')
      assert.equal(j.ack, '好，记下了')
      assert.deepEqual(steerTexts(agent), [text])
      assert.ok(llm.calls.length >= 2, 'addressee 超时后仍应调用路由分类')
      const addrCalls3 = llm.calls.filter((c) => String(c.system).includes('说话对象分类器'))
      const routeCalls3 = llm.calls.filter((c) => !String(c.system).includes('说话对象分类器'))
      assert.equal(addrCalls3.length, 1)
      assert.ok(routeCalls3.length >= 1)
      assert.equal(addrCalls3[0].purpose, 'addressee')
      assert.equal(routeCalls3[0].purpose, 'route')
      assert.ok(elapsed >= 15, '应等待 modelBudgetMs 后再回退：实际 ' + elapsed + 'ms')
    } finally { env.cleanup() }
  })
  // ④ 模型抛错 → 回退 her → 路由 → steered
  await withTempConfig({ model: { provider: 'fake', model: 'm' } }, async () => {
    const sid = 's-d4'
    const sess = makeSession(sid, '任务：聊天')
    const agent = makeAgent(); agent.session = sess.obj
    const llm = makeFakeLlm({ mode: 'throw' })
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) }, llm } })
    try {
      const h = env.h
      await seedSession(h, sess)
      const r = await sendSay(h, { session: sid, text, utteranceId: 'u-d4', epoch: 'e-d4', seq: 1, t0: Date.now(), addressee: evidence })
      assert.equal(r.status, 200, r.body)
      const j = r.json
      assert.equal(j.ok, true)
      assert.equal(j.ignored, undefined)
      assert.equal(j.route.route, 'work')
      assert.equal(j.admission.result, 'steered')
      assert.deepEqual(steerTexts(agent), [text])
      assert.ok(llm.calls.length >= 2)
    } finally { env.cleanup() }
  })
})

test('h 真 HTTP WP-C M1：假 llm addressee 180ms + 路由 180ms 并行（her ack <330ms；purpose 正确）', async (t) => {
  await withTempConfig({ model: { provider: 'fake', model: 'm' } }, async () => {
    const sid = 's-m1-http'
    const sess = makeSession(sid, '任务：聊天')
    const agent = makeAgent(); agent.session = sess.obj
    const llm = makeFakeLlm({ addresseeReply: '{"target":"her","confidence":0.9}', delayMs: 180 })
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) }, llm } })
    try {
      const h = env.h
      await seedSession(h, sess)
      const evidence = { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: false, speechMs: 800 }
      const started = Date.now()
      const r = await sendSay(h, { session: sid, text: '晚上吃什么好呢', utteranceId: 'u-m1-http', epoch: 'e-m1', seq: 1, t0: Date.now(), addressee: evidence })
      const elapsed = Date.now() - started
      t.diagnostic('WP-C M1 HTTP her elapsed=' + elapsed + 'ms')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.ignored, undefined)
      assert.equal(r.json.route.route, 'work')
      assert.equal(r.json.admission.result, 'steered')
      assert.equal(llm.calls.length, 2)
      const addr = llm.calls.find((c) => String(c.system).includes('说话对象分类器'))
      const route = llm.calls.find((c) => !String(c.system).includes('说话对象分类器'))
      assert.ok(addr && route)
      assert.equal(addr.purpose, 'addressee')
      assert.equal(route.purpose, 'route')
      assert.ok(elapsed < 330, 'HTTP her ack 并行耗时应 <330ms（串行约 360ms+）：实际 ' + elapsed + 'ms')
    } finally { env.cleanup() }
  })
})

// ── 3. 客户端静态 / VM ──────────────────────────────────────────────────────

function sliceClient(start, end) {
  const src = fs.readFileSync(srcClient, 'utf8').replace(/\r\n/g, '\n')
  const i = src.indexOf(start)
  const j = src.indexOf(end, i)
  assert.ok(i >= 0 && j > i, 'client.js 缺少区段：' + start + ' .. ' + end)
  return src.slice(i, j)
}

function loadDeliverTextVm(fetchImpl) {
  const src = fs.readFileSync(srcClient, 'utf8')
  const i = src.indexOf('function deliverText(text) {')
  const j = src.indexOf('// ---- 录音', i)
  assert.ok(i >= 0 && j > i, '必须找到 deliverText 区段')
  const calls = []
  const counters = { stopped: 0, fallback: 0 }
  const sandbox = {
    isNum: (v) => typeof v === 'number' && Number.isFinite(v),
    API: { say: '/__lysmor-companion/voice/say', voiceAsr: '/__lysmor-companion/voice/asr' },
    sid: 's-client-vm',
    currentCallSid: () => 's-client-vm',
    HER_WORK: { currentTurn: () => 5 },
    pendingRef: { current: '' },
    deliveryTimer: { current: null },
    deliverRef: { current: null },
    markMsg: (m) => { sandbox.msgs.push(m) },
    msgs: [],
    stopDelivery: () => { counters.stopped += 1 },
    stepDelivery: () => { counters.fallback += 1 },
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: fetchImpl || ((url, opts) => {
      calls.push({ url, opts, body: JSON.parse(opts.body) })
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ack: '好，记下了' }) })
    }),
    Date: { now: () => 1700000000000 },
    JSON, Math, Promise,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(src.slice(i, j) + '\n;globalThis.__deliverText = deliverText', sandbox)
  return { deliverText: sandbox.__deliverText, calls, sandbox, counters }
}

function loadEvidenceHelpersVm() {
  const src = fs.readFileSync(srcClient, 'utf8').replace(/\r\n/g, '\n')
  const i = src.indexOf('function normalizeAddresseeEvidence(raw, base) {')
  const j = src.indexOf('function createWorkletVadEngine(opts) {', i)
  assert.ok(i >= 0 && j > i, '必须找到 addressee 证据 helper 区段')
  const sandbox = { window: {}, setTimeout, clearTimeout, Promise, Number, Math, Object, Array, Date, Error }
  sandbox.globalThis = sandbox
  vm.runInNewContext(src.slice(i, j) + '\n;globalThis.__normalizeAddresseeEvidence = normalizeAddresseeEvidence;globalThis.__collectAddresseeEvidence = collectAddresseeEvidence;', sandbox)
  return { norm: sandbox.__normalizeAddresseeEvidence, collect: sandbox.__collectAddresseeEvidence, sandbox }
}

test('e 客户端静态：sendFinal/probe 证据采集、deliverText sayBody.addressee 白名单、MediaRecorder 路径 addressee', () => {
  const src = fs.readFileSync(srcClient, 'utf8').replace(/\r\n/g, '\n')
  assert.ok(src.includes('__lysmorSpeaker'))
  assert.ok(src.includes('.probe(samples)'))
  assert.ok(src.includes('inCall'))
  assert.ok(src.includes('sayBody.addressee = ev'))
  const send = sliceClient('function sendFinal() {', 'function handleEvent(ev) {')
  assert.ok(send.includes('collectAddresseeEvidence(samples, addresseeBase, o)'), 'sendFinal 必须采集声学证据')
  assert.ok(send.includes('Math.round((samples.length / 16000) * 1000)'), 'speechMs 按 16k 样本时长计算')
  assert.ok(send.includes('inCall: (typeof herCallOn === \'function\' ? herCallOn() === true : false)'))
  assert.ok(send.includes('duringPlayback: (typeof o.isPlayback === \'function\' ? o.isPlayback() === true : false)'))
  assert.ok(send.includes('Promise.resolve(addresseeP)'), '交付前等待证据 promise（150ms 上限）')
  assert.ok(send.includes('addressee: ev'), 'deliverText meta 必须透传 addressee')
  assert.ok(send.includes('if (closed) return'), 'closed 后不交付')
  assert.ok(send.indexOf('if (closed) return') < send.indexOf('var seq = nextFinalSeq()'), 'seq 只在真正交付时取号')
  const rec = sliceClient('function startRecorder(stream, opts) {', '// ---- 通话（VAD）')
  assert.ok(rec.includes('wav16Samples(wav)'), 'MediaRecorder 旧路径必须从 WAV 还原采样')
  assert.ok(rec.includes('collectAddresseeEvidence(samples16k, baseEv,'), 'MediaRecorder 旧路径必须采集声纹证据')
  assert.ok(rec.includes('addressee: ev'), 'MediaRecorder 旧路径交付必须携带证据')
  assert.ok(src.includes('function wav16Samples(wav)'), '必须保留 wav16Samples 解析器')
  const helpers = sliceClient('function normalizeAddresseeEvidence(raw, base) {', 'function createWorkletVadEngine(opts) {')
  assert.ok(helpers.includes('600'), 'provider 探测超时默认 600ms')
  assert.ok(helpers.includes('__lysmorSpeaker') && helpers.includes('probe'), 'provider 入口')
  assert.ok(helpers.includes('speakerProbeTimeoutMs'), 'provider 探测超时可配置')
  const vadStart = sliceClient('function startVad(callKind) {', 'createWorkletVadEngine({')
  assert.ok(vadStart.includes('addressee') && vadStart.includes('probeTimeoutMs'), 'startVad 读取 st.addressee.speaker.probeTimeoutMs')
  assert.ok(vadStart.includes('bargeGate') && vadStart.includes('rejectThreshold'), 'startVad 读取 st.addressee.bargeGate/speaker.rejectThreshold')
  assert.ok(vadStart.includes('speakerProbeTimeoutMs'), 'acfg 保存 speakerProbeTimeoutMs')
  assert.ok(src.includes('speakerProbeTimeoutMs: acfg.speakerProbeTimeoutMs'), 'createWorkletVadEngine 必须传入 speakerProbeTimeoutMs')
  assert.ok(src.includes('addressee: acfg.addressee'), 'createWorkletVadEngine 必须同步传入 addressee 配置')
})

test('e 客户端 VM：deliverText 只把证据引用（voiceToken+片段上下文）放入 sayBody，不自证 owner/score；ignored 响应 ok:true 不触发 fallback', async () => {
  const vm1 = loadDeliverTextVm()
  vm1.deliverText('把输出存到 out.txt', 3, {
    t0: 1700000000123, utteranceId: 'u-e1-asr-4', seq: 2, epoch: 'e1',
    addressee: { inCall: true, ownerScore: 0.83, wakeWord: true, owner: true, profileMatched: true, diarized: true, speakerLabel: 'LEAK', personId: 'LEAK', duringPlayback: true, speechMs: 1234.5, echoRisk: 0.25, voiceToken: 'vtok_ref_1', segmentStartMs: 0, segmentEndMs: 1234, text: 'LEAK', why: 'LEAK', extra: 1 },
  })
  await tick()
  assert.equal(vm1.calls.length, 1)
  const body1 = vm1.calls[0].body
  assert.deepEqual(body1.addressee, { inCall: true, duringPlayback: true, speechMs: 1234.5, voiceToken: 'vtok_ref_1', segmentStartMs: 0, segmentEndMs: 1234 })
  for (const k of ['ownerScore', 'wakeWord', 'owner', 'profileMatched', 'diarized', 'speakerLabel', 'personId', 'echoRisk', 'text', 'why', 'extra']) assert.equal(k in body1.addressee, false, '控制通话不得自证/透传字段：' + k)
  assert.ok(!JSON.stringify(body1.addressee).includes('LEAK'), 'addressee 白名单不得透传泄漏字段')
  // 非法类型/越界字段回落默认；没有 voiceToken 时只剩上下文
  vm1.deliverText('坏证据', 3, { utteranceId: 'u-e1-bad', addressee: { inCall: 'true', ownerScore: 2, wakeWord: 1, duringPlayback: 'yes', speechMs: -5, echoRisk: 2, voiceToken: 123, text: 'LEAK' } })
  await tick()
  assert.deepEqual(vm1.calls[1].body.addressee, { inCall: false, duringPlayback: false, speechMs: 0 })
  // 无 meta.addressee → body 不带 addressee 字段（旧客户端兼容）
  vm1.deliverText('无证据', 3, { utteranceId: 'u-e1-none' })
  await tick()
  assert.equal('addressee' in vm1.calls[2].body, false)
  vm1.deliverText('数组证据', 3, { utteranceId: 'u-e1-arr', addressee: [1, 2] })
  await tick()
  assert.equal('addressee' in vm1.calls[3].body, false)
  // ignored 响应 ok:true/ack:null → 成功分支：markMsg('')，不触发旧回退
  const vm2 = loadDeliverTextVm(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ignored: true, addressed: false, ack: null, route: null }) }))
  vm2.deliverText('把输出存到 out.txt', 3, { utteranceId: 'u-ign', seq: 1, epoch: 'e1', addressee: { inCall: true, ownerScore: 0.1 } })
  await tick(); await tick()
  assert.equal(vm2.counters.fallback, 0, 'ignored ok:true 不得触发旧回退')
  assert.equal(vm2.counters.stopped, 0, 'ignored ok:true 不再调用已删除的 stopDelivery')
  assert.equal(vm2.sandbox.pendingRef.current, '')
  assert.equal(vm2.sandbox.msgs[vm2.sandbox.msgs.length - 1], '')
})

test('e 客户端 VM：collectAddresseeEvidence 无 provider 默认值 / provider 透传 / 非法与异常回退 / 150ms 超时不 reject', async () => {
  const plain = (v) => JSON.parse(JSON.stringify(v))
  const base = { inCall: true, duringPlayback: true, speechMs: 320, ownerScore: null, wakeWord: false }
  const samples = new Float32Array(16000)
  // 无 provider
  {
    const vmh = loadEvidenceHelpersVm()
    const ev = await vmh.collect(samples, base, {})
    assert.deepEqual(plain(ev), { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: true, speechMs: 320 })
    // normalize 非法输入
    assert.deepEqual(plain(vmh.norm(null, base)), { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: true, speechMs: 320 })
    assert.deepEqual(plain(vmh.norm({ ownerScore: 1.2, wakeWord: 'yes', echoRisk: 2 }, base)), { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: true, speechMs: 320 })
  }
  // provider 成功且收到 16k samples
  {
    const vmh = loadEvidenceHelpersVm()
    let seen = null
    vmh.sandbox.window.__lysmorSpeaker = { probe: (s) => { seen = s; return Promise.resolve({ ownerScore: 0.77, wakeWord: true, echoRisk: 0.3 }) } }
    const ev = await vmh.collect(samples, base, {})
    assert.equal(seen, samples, 'probe 必须收到 16k Float32Array samples')
    assert.deepEqual(plain(ev), { inCall: true, ownerScore: 0.77, wakeWord: true, duringPlayback: true, speechMs: 320, echoRisk: 0.3 })
  }
  // provider 返回非法值 → 保持 null/false
  {
    const vmh = loadEvidenceHelpersVm()
    vmh.sandbox.window.__lysmorSpeaker = { probe: () => ({ ownerScore: 1.5, wakeWord: 'yes' }) }
    const ev = await vmh.collect(samples, base, {})
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
  }
  // provider reject / 同步抛错 → 不 reject、默认值
  {
    const vmh = loadEvidenceHelpersVm()
    vmh.sandbox.window.__lysmorSpeaker = { probe: () => Promise.reject(new Error('probe boom')) }
    const ev = await vmh.collect(samples, base, {})
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
    vmh.sandbox.window.__lysmorSpeaker = { probe: () => { throw new Error('sync boom') } }
    const ev2 = await vmh.collect(samples, base, {})
    assert.equal(ev2.ownerScore, null)
    assert.equal(ev2.wakeWord, false)
  }
  // provider 永不 resolve → 150ms 超时后 resolve 默认值，不 reject 不阻塞
  {
    const vmh = loadEvidenceHelpersVm()
    vmh.sandbox.window.__lysmorSpeaker = { probe: () => new Promise(() => {}) }
    const started = Date.now()
    const ev = await vmh.collect(samples, base, {})
    const elapsed = Date.now() - started
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
    assert.ok(elapsed >= 100, '应等待约 150ms 预算：实际 ' + elapsed + 'ms')
    assert.ok(elapsed < 1000, '超时后必须很快返回：实际 ' + elapsed + 'ms')
  }
  // WP-C L1：自定义超时（对象 .speakerProbeTimeoutMs / number；clamp 10..1000）
  for (const [opt, lo, hi, label] of [
    [{ speakerProbeTimeoutMs: 40 }, 20, 120, '对象 40ms'],
    [30, 15, 100, 'number 30ms'],
    [{ speakerProbeTimeoutMs: 1 }, 5, 80, '下界 clamp 10ms'],
  ]) {
    const vmh = loadEvidenceHelpersVm()
    vmh.sandbox.window.__lysmorSpeaker = { probe: () => new Promise(() => {}) }
    const started = Date.now()
    const ev = await vmh.collect(samples, base, opt)
    const elapsed = Date.now() - started
    assert.equal(ev.ownerScore, null)
    assert.equal(ev.wakeWord, false)
    assert.ok(elapsed >= lo && elapsed < hi, label + ' 超时预算应生效：实际 ' + elapsed + 'ms')
  }
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
