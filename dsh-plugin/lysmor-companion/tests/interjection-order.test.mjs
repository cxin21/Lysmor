/** M6-1 X3/S-15：连续两句 300ms 内的排序与同轮语义去重回归。
 * 1) say.js 假时钟/假 scheduler/假 agent 直调：乱序重排、窗口内等待、窗口外零等待、无 t0 旧行为、
 *    同轮去重（标点/空白/全角变体、纯标点不去重、同 utteranceId 仍走 admission）、跨轮重置、迟到者、
 *    多会话隔离、stop 后 pending 照常到期、dispose 清理、事件/回执 §3.7 无正文；
 * 2) 客户端协议：deliverText 第三参 meta（t0/utteranceId/seq）VM 验证；sendFinal 带 t0 与 u-requestId（m5-wiring VM 断言）；
 * 3) 真 apply + 真 HTTP /voice/say：带 t0 的排序路径与旧客户端不带 t0 的零等待路径。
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
const { createSayService, ackFor } = await loadSrc('turn/say.js')
const { RESULTS, createAdmission } = await loadSrc('turn/admission.js')

// 与 say-wiring 同款：config.js 的 CONFIG_PATH 首次 import 固化；先指向稳定临时目录。
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-order-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH

// ── 假时钟 / 假 scheduler ───────────────────────────────────────────────────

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
  const tick = () => new Promise((r) => setImmediate(r))
  async function advance(to) {
    const target = Number.isFinite(to) ? to : now
    for (;;) {
      const due = timers.filter((t) => !t.cancelled && t.at <= target).sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      due.cancelled = true
      if (due.at > now) now = due.at
      due.fn()
      await tick()
      await tick()
    }
    if (target > now) now = target
    await tick()
  }
  return { schedule, cancelSchedule, set, advance, pendingCount, now: () => now, timers }
}

// ── 假 agent / 假 gate / 服务工厂 ──────────────────────────────────────────

function makeAgent() {
  const calls = []
  const textOf = (msg) => (msg && msg.content && msg.content[0] ? msg.content[0].text : '')
  const agent = {
    calls,
    inbox: { nextStep: 0, nextTurn: 0 },
    steer(msg) { calls.push({ method: 'steer', text: textOf(msg), msg }) },
    followup(msg) { calls.push({ method: 'followup', text: textOf(msg), msg }) },
    inject(msg) { calls.push({ method: 'inject', text: textOf(msg), msg }) },
    cancel(cause, opts) { calls.push({ method: 'cancel', args: [cause, opts] }) },
  }
  return agent
}

function routeGate(routeFor) {
  return {
    classifyByRules(input) {
      const v = routeFor(input.text || '', input) || {}
      const route = v.route || 'work'
      return Object.assign({ route, confidence: 1, source: 'rule', level: route === 'stop' ? 'L3' : 'L1', why: 'test', latencyMs: 0 }, v)
    },
  }
}

function makeSvc(opts) {
  const o = opts || {}
  const clock = o.clock || makeClock(1000)
  const agent = o.agent || makeAgent()
  const published = []
  let idSeq = 0
  const svc = createSayService({
    getAgent: typeof o.getAgent === 'function' ? o.getAgent : () => agent,
    digestFor: () => o.digest || {},
    workStateFor: () => o.workState || { workPhase: 'thinking', toolRunning: false },
    publish: (fields) => { published.push(fields) },
    measure: (stage, fn) => fn(),
    now: clock.now,
    schedule: clock.schedule,
    cancelSchedule: clock.cancelSchedule,
    newId: () => 'id-' + (++idSeq),
    gate: o.gate || routeGate(() => ({ route: 'work', level: 'L1', why: 'test' })),
    reorderWindowMs: o.reorderWindowMs,
  })
  return { svc, agent, published, clock }
}

function steerTexts(agent) {
  return agent.calls.filter((c) => c.method === 'steer').map((c) => c.text)
}

// ── 1. 排序（X3）────────────────────────────────────────────────────────────

test('1 乱序：B(t0=1300)先到、A(t0=1000)于1400到 → steer 顺序 A 后 B，两者 result 均 steered', async () => {
  const clock = makeClock(1300)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 5)
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  assert.equal(agent.calls.length, 0, 'B 在窗口内不得早发')
  assert.equal(clock.pendingCount(), 1, 'B 应排一个 due=1600 的定时器')
  clock.set(1400)
  const pA = svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  const a = await pA
  assert.equal(a.ok, true)
  assert.equal(a.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A'], 'A 的 due 已到，应立即发出')
  assert.equal(agent.calls.length, 1, 'B 此时仍未到期')
  await clock.advance(1599)
  assert.equal(agent.calls.length, 1, 'B 不得在 1600 前发出')
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.ok, true)
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'], '落序必须是 A 后 B')
})

test('2 顺序且窗口内：t0=1000/1300 于 1050/1350 到 → A 于 1300、B 于 1600 发出（B 等约 250ms，不早发）', async () => {
  const clock = makeClock(1050)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  let aDone = false
  const pA = svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 }).then((r) => { aDone = true; return r })
  assert.equal(agent.calls.length, 0, 'A 在窗口内不得早发')
  assert.equal(clock.timers[clock.timers.length - 1].at, 1300, 'A 的 due = t0 + 300 = 1300')
  await clock.advance(1299)
  assert.equal(aDone, false, 'A 不得在 1300 前发出')
  assert.equal(agent.calls.length, 0)
  await clock.advance(1300)
  const a = await pA
  assert.equal(a.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A'])
  clock.set(1350)
  let bDone = false
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 }).then((r) => { bDone = true; return r })
  assert.equal(bDone, false, 'B 在窗口内必须等待')
  assert.equal(clock.timers.filter((t) => !t.cancelled).slice(-1)[0].at, 1600, 'B 的 due = max(1350, 1300+300) = 1600')
  await clock.advance(1599)
  assert.equal(bDone, false, 'B 不得早发（从 1350 到 1600 等待 250ms）')
  assert.equal(agent.calls.length, 1)
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'])
})

test('3 顺序且 ASR 延迟超窗：t0=1000 到于 1800、t0=1300 到于 2100 → 零等待同步（due 落在过去，不排定时器）', async () => {
  const clock = makeClock(1800)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const a = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  assert.equal(a.admission.result, 'steered')
  assert.equal(clock.timers.length, 0, 'A 的 due=max(1800,1300)=1800 已到期，不应再排定时器')
  clock.set(2100)
  const b = await svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'])
  assert.equal(clock.timers.length, 0, 'B 的 due=2100 已到期，不应等待')
})

test('4 不带 t0 的输入零等待、旧行为不变；字符串/NaN/Infinity 的 t0 被忽略', async () => {
  const clock = makeClock(5000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const r1 = await svc.say({ session: 's', text: '旧客户端一', utteranceId: 'u-old-1' })
  const r2 = await svc.say({ session: 's', text: '旧客户端二', utteranceId: 'u-old-2' })
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r2.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['旧客户端一', '旧客户端二'])
  assert.equal(clock.timers.length, 0, '无 t0 不得排任何重排定时器')
  const r3 = await svc.say({ session: 's', text: '字符串 t0 应忽略', utteranceId: 'u-old-3', t0: '1000' })
  const r4 = await svc.say({ session: 's', text: 'NaN t0 应忽略', utteranceId: 'u-old-4', t0: NaN })
  const r5 = await svc.say({ session: 's', text: 'Infinity t0 应忽略', utteranceId: 'u-old-5', t0: Infinity })
  assert.equal(r3.admission.result, 'steered')
  assert.equal(r4.admission.result, 'steered')
  assert.equal(r5.admission.result, 'steered')
  assert.equal(clock.timers.length, 0, '非有限数字 t0 不得进入重排窗口')
})

// ── 2. 同轮语义去重（X3）───────────────────────────────────────────────────

test('5 同轮同文（不同 utteranceId，含标点/空格/全角变体）→ 第二次起 duplicate、steer 仅一次、ack 诚实；纯标点不去重；同 utteranceId 仍走 admission duplicate', async () => {
  const clock = makeClock(2000)
  const { svc, agent, published } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const r1 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-1' })
  const r2 = await svc.say({ session: 's', text: '用 A。', utteranceId: 'u-2' })
  const r3 = await svc.say({ session: 's', text: ' 用 A ', utteranceId: 'u-3' })
  const r4 = await svc.say({ session: 's', text: '用　Ａ！', utteranceId: 'u-4' })
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r1.ack, '好，记下了')
  for (const r of [r2, r3, r4]) {
    assert.equal(r.ok, true)
    assert.equal(r.route.route, 'work')
    assert.equal(r.admission.result, 'duplicate', '归一化完全相同应判 duplicate')
    assert.notEqual(r.ack, null)
    assert.notEqual(r.ack, '好，记下了', '重复句不得冒充「好，记下了」')
    assert.equal(r.ack, '这句刚说过了')
  }
  assert.deepEqual(steerTexts(agent), ['用 A'], '同轮同文不得重复 steer')
  assert.equal(agent.calls.length, 1)
  // routed + admitted 照常成对发布
  assert.equal(published.length, 8)
  for (let i = 0; i < 4; i++) {
    assert.equal(published[i * 2].type, 'utterance/routed')
    assert.equal(published[i * 2 + 1].type, 'utterance/admitted')
    assert.equal(published[i * 2 + 1].payload.id, 'u-' + (i + 1))
  }
  assert.deepEqual([1, 3, 5, 7].map((i) => published[i].payload.result), ['steered', 'duplicate', 'duplicate', 'duplicate'])
  assert.ok(!JSON.stringify(published).includes('用 A'), '事件载荷不得包含用户正文')
  // 归一化后为空（纯标点）不参与去重：两句都投递
  const p1 = await svc.say({ session: 's', text: '……', utteranceId: 'u-p1' })
  const p2 = await svc.say({ session: 's', text: '！！！', utteranceId: 'u-p2' })
  assert.equal(p1.admission.result, 'steered')
  assert.equal(p2.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '……', '！！！'])
  // 同 utteranceId（u-1）的重复仍走 admission 幂等键：result duplicate、agent 不再调用、duplicates 计数增长
  const r5 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-1' })
  assert.equal(r5.admission.result, 'duplicate')
  assert.equal(agent.calls.length, 3, '同 utteranceId 重复不得再调 agent')
  assert.equal(svc.stats().duplicates, 1, '同 utteranceId 仍由 admission 去重并计 duplicates')
})

test('6 同轮不同文（「用 A」与「不对，用 B」）→ 两次 steer 且顺序正确；跨轮同文 → 重新 steer', async () => {
  const clock = makeClock(1200)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const r1 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-1' })
  const r2 = await svc.say({ session: 's', text: '不对，用 B', utteranceId: 'u-2' })
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r2.admission.result, 'steered', '不同内容不得模糊合并')
  assert.deepEqual(steerTexts(agent), ['用 A', '不对，用 B'])
  svc.turnStarted('s', 2)
  const r3 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-3' })
  assert.equal(r3.admission.result, 'steered', '跨轮同一句应重新投递')
  assert.deepEqual(steerTexts(agent), ['用 A', '不对，用 B', '用 A'])
})

test('7 迟到者：B(t0=1300) 已投递后 A(t0=1000) 才到 → 不调 agent、result none、outOfOrder 标记、ack 诚实、事件照发；换轮重置', async () => {
  const clock = makeClock(1300)
  const { svc, agent, published } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 B'])
  assert.equal(published.length, 2)
  clock.set(1700)
  const a = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  assert.equal(a.ok, true)
  assert.equal(a.admission.result, 'none')
  assert.equal(a.admission.action, 'none')
  assert.equal(a.admission.delivery, 'none')
  assert.equal(a.admission.outOfOrder, true)
  assert.equal(a.outOfOrder, true)
  assert.notEqual(a.ack, '好，记下了')
  assert.ok(typeof a.ack === 'string' && a.ack.includes('晚'), '迟到回执应是诚实文案：' + a.ack)
  assert.equal(ackFor('work', { result: 'none', delivery: 'none', outOfOrder: true }), a.ack)
  assert.deepEqual(steerTexts(agent), ['用 B'], '迟到者不得把更早的指令插到更晚的指令后面')
  assert.equal(agent.calls.length, 1, '迟到者不得调用 agent')
  assert.equal(published.length, 4, 'routed + admitted 照常发布')
  const routed = published[2]
  const admitted = published[3]
  assert.equal(routed.type, 'utterance/routed')
  assert.equal(routed.payload.id, 'u-a')
  assert.equal(routed.payload.route, 'work')
  assert.equal(admitted.type, 'utterance/admitted')
  assert.equal(admitted.payload.id, 'u-a')
  assert.equal(admitted.payload.result, 'none')
  assert.equal(admitted.payload.route, 'work')
  assert.equal(admitted.payload.outOfOrder, true)
  assert.ok(!('text' in admitted.payload) && !('content' in admitted.payload), 'admitted 无正文键')
  assert.ok(!JSON.stringify(published).includes('用 A'), '迟到事件不得包含用户正文')
  assert.ok(RESULTS.includes(admitted.payload.result), 'result 必须在 admission 枚举内')
  // turn 变化重置 lastDeliveredT0：新轮里同样 t0 更早的输入可正常投递
  svc.turnStarted('s', 2)
  clock.set(1800)
  const c = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-a2', t0: 1000 })
  assert.equal(c.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 B', '用 A'])
})

// ── 3. 隔离 / stop 后 pending / §3.7 / dispose ─────────────────────────────

test('8a 多会话隔离：pending 定时器与同轮去重表按 session 分开', async () => {
  const clock = makeClock(1300)
  const agent1 = makeAgent()
  const agent2 = makeAgent()
  const { svc } = makeSvc({ clock, getAgent: (sid) => (sid === 's1' ? agent1 : sid === 's2' ? agent2 : null) })
  svc.turnStarted('s1', 1)
  svc.turnStarted('s2', 1)
  const pB = svc.say({ session: 's1', text: '用 B', utteranceId: 'b1', t0: 1300 })
  clock.set(1350)
  const pC = svc.say({ session: 's2', text: '用 C', utteranceId: 'c2', t0: 1300 })
  const pA = svc.say({ session: 's1', text: '用 A', utteranceId: 'a1', t0: 1000 })
  const a = await pA
  assert.equal(a.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent1), ['用 A'])
  assert.deepEqual(steerTexts(agent2), [], 's2 的 pending 不得被 s1 flush 提前发出')
  // s2 说与 s1 相同文本：去重表按会话隔离，不得误判 duplicate
  const same = await svc.say({ session: 's2', text: '用 A', utteranceId: 's2-a' })
  assert.equal(same.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent2), ['用 A'])
  await clock.advance(1600)
  const b = await pB
  const c = await pC
  assert.equal(b.admission.result, 'steered')
  assert.equal(c.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent1), ['用 A', '用 B'])
  assert.deepEqual(steerTexts(agent2), ['用 A', '用 C'])
})

test('8b stop/取消后 pending 不丢弃，照常到期投递', async () => {
  const clock = makeClock(1300)
  const gate = routeGate((text) => (text === '停' ? { route: 'stop', level: 'L3', why: 'stop' } : { route: 'work', level: 'L1', why: 'work' }))
  const { svc, agent } = makeSvc({ clock, gate })
  svc.turnStarted('s', 1)
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  clock.set(1350)
  const stop = await svc.say({ session: 's', text: '停', utteranceId: 'u-stop' })
  assert.equal(stop.admission.result, 'started')
  assert.deepEqual(agent.calls.map((c) => c.method), ['cancel'])
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(agent.calls.map((c) => c.method), ['cancel', 'steer'])
  assert.equal(agent.calls[1].text, '用 B')
})

test('8c 返回值/事件 §3.7：无正文泄漏、result 枚举合法、诊断字段不含正文', async () => {
  const clock = makeClock(1300)
  const { svc, agent, published } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const secret = '机密口令-SECRET-9x'
  const p1 = svc.say({ session: 's', text: '用 A ' + secret, utteranceId: 'u-shape-1', t0: 1300 })
  await clock.advance(1600)
  const r1 = await p1
  const r2 = await svc.say({ session: 's', text: '继续 deploy ' + secret, utteranceId: 'u-shape-2' })
  const r3 = await svc.say({ session: 's', text: '用 A ' + secret + '。', utteranceId: 'u-shape-3' })
  const r4 = await svc.say({ session: 's', text: '用 A ' + secret, utteranceId: 'u-shape-4', t0: 900 })
  for (const r of [r1, r2, r3, r4]) {
    assert.equal(r.ok, true)
    assert.equal(r.session, 's')
    assert.equal(typeof r.utteranceId, 'string')
    assert.ok(RESULTS.includes(r.admission.result), 'admission.result 必须合法：' + r.admission.result)
    assert.ok(!('text' in r), '回执不得带正文')
  }
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r3.admission.result, 'duplicate')
  assert.equal(r4.admission.result, 'none')
  assert.equal(r4.outOfOrder, true)
  const blob = JSON.stringify(published)
  assert.ok(!blob.includes(secret), '事件载荷不得包含用户正文')
  for (const e of published) {
    assert.ok(!('text' in e.payload) && !('content' in e.payload), '事件 payload 不得含 text/content')
    if (e.type === 'utterance/admitted') assert.ok(RESULTS.includes(e.payload.result), '事件 result 必须合法')
  }
  assert.deepEqual(steerTexts(agent), ['用 A ' + secret, '继续 deploy ' + secret], '同轮同文只 steer 一次；不同文各自投递')
})

test('8d dispose：清理定时器并让 pending 回执明确失败，之后不再投递', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const p = svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  assert.equal(clock.pendingCount(), 1)
  assert.equal(typeof svc.dispose, 'function', 'sayService 应提供 dispose 清理定时器')
  svc.dispose()
  const r = await p
  assert.equal(r.ok, false)
  assert.equal(r.error, 'E_DISPOSED')
  assert.equal(clock.pendingCount(), 0, 'dispose 后不应残留活动定时器')
  await clock.advance(2000)
  assert.equal(agent.calls.length, 0)
})

test('8e reorderWindowMs 构造参数可覆盖默认 300ms；0 表示不等待', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock, reorderWindowMs: 100 })
  svc.turnStarted('s', 1)
  const p = svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  assert.equal(agent.calls.length, 0, '窗口 100ms 时不得同步发出')
  assert.equal(clock.timers[0].at, 1100, 'due=t0+100')
  await clock.advance(1100)
  const r = await p
  assert.equal(r.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A'])
  const clock0 = makeClock(2000)
  const s0 = makeSvc({ clock: clock0, reorderWindowMs: 0 })
  s0.svc.turnStarted('s', 1)
  const r0 = await s0.svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 2000 })
  assert.equal(r0.admission.result, 'steered')
  assert.equal(clock0.timers.length, 0)
})

test('11 flush 时多个已到期条目按 t0 升序（不是按到达/到期顺序）：B(t0=1300,due1600) 仍在 pending，时钟跳到 1700 后 A(t0=1000,due1700) 到 → A 先 B 后', async () => {
  const clock = makeClock(1300)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  // 不触发 1600 的定时器（模拟事件循环延迟）；此刻 B 与稍后到达的 A 在同一次 flush 里都已到期。
  clock.set(1700)
  const pA = svc.say({ session: 's', text: '用 A', utteranceId: 'u-a', t0: 1000 })
  const [a, b] = await Promise.all([pA, pB])
  assert.equal(a.admission.result, 'steered')
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'], '同一 flush 必须按 t0 升序：A(1000) 先于 B(1300)')
  svc.dispose()
})

// ── 4. 客户端协议 ───────────────────────────────────────────────────────────

function loadDeliverTextVm() {
  const src = fs.readFileSync(srcClient, 'utf8')
  const i = src.indexOf('function deliverText(text) {')
  const j = src.indexOf('// ---- 录音', i)
  assert.ok(i >= 0 && j > i, '必须找到 deliverText 区段')
  const calls = []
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
    stopDelivery: () => { sandbox.stopped += 1 },
    stopped: 0,
    stepDelivery: () => { sandbox.fallbackCalled += 1 },
    fallbackCalled: 0,
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: (url, opts) => {
      calls.push({ url, opts, body: JSON.parse(opts.body) })
      return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, ack: '好，记下了' }) })
    },
    Date: { now: () => 1700000000000 },
    JSON, Math, Promise,
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(src.slice(i, j) + '\n;globalThis.__deliverText = deliverText', sandbox)
  return { deliverText: sandbox.__deliverText, calls, sandbox }
}

test('客户端 deliverText(text, turnBefore, meta)：prioritize meta.utteranceId；t0/seq 有限数字与 epoch 非空字符串入 body；旧调用兼容且失败只提示', async () => {
  const tick = () => new Promise((r) => setImmediate(r))
  const vm1 = loadDeliverTextVm()
  vm1.deliverText('用 A', 3, { t0: 1700000000123, utteranceId: 'u-e1-asr-4', seq: 2, epoch: 'e1' })
  await tick()
  assert.equal(vm1.calls.length, 1)
  assert.equal(vm1.calls[0].url, '/__lysmor-companion/voice/say')
  assert.deepEqual(vm1.calls[0].body, {
    session: 's-client-vm',
    text: '用 A',
    utteranceId: 'u-e1-asr-4',
    turnBefore: 3,
    t0: 1700000000123,
    seq: 2,
    epoch: 'e1',
  })
  assert.equal(vm1.sandbox.msgs[vm1.sandbox.msgs.length - 1], '好，记下了')
  // 旧调用（只传两参）：兼容，无 t0/seq，utteranceId 仍是 u- 随机键
  vm1.deliverText('旧调用', 4)
  await tick()
  const oldBody = vm1.calls[1].body
  assert.equal(oldBody.text, '旧调用')
  assert.equal(oldBody.turnBefore, 4)
  assert.ok(/^u-\d+-/.test(oldBody.utteranceId), '旧调用仍生成 u- 幂等键：' + oldBody.utteranceId)
  assert.equal('t0' in oldBody, false, '未给 meta.t0 时不得带 t0')
  assert.equal('seq' in oldBody, false)
  assert.equal('epoch' in oldBody, false)
  // 非有限 t0 / 非数字 seq / 空白 epoch 忽略；meta.utteranceId 优先
  vm1.deliverText('字符串 t0', 5, { t0: '1000', seq: '2', epoch: '   ', utteranceId: 'u-fixed' })
  await tick()
  const b3 = vm1.calls[2].body
  assert.equal(b3.utteranceId, 'u-fixed')
  assert.equal('t0' in b3, false, '字符串 t0 不得放入 body')
  assert.equal('seq' in b3, false)
  assert.equal('epoch' in b3, false, '空白 epoch 不得放入 body')
  vm1.deliverText('NaN t0 非法 epoch', 6, { t0: NaN, epoch: 123, utteranceId: '' })
  await tick()
  const b4 = vm1.calls[3].body
  assert.equal('t0' in b4, false)
  assert.equal('epoch' in b4, false, '非字符串 epoch 不得放入 body')
  assert.ok(b4.utteranceId && b4.utteranceId !== 'u-fixed' && /^u-/.test(b4.utteranceId), '空 utteranceId 回退随机 u- key')
  // 失败：/voice/say 非 2xx → 只提示失败并恢复聆听，不得回退写当前会话 composer
  const vm2 = loadDeliverTextVm()
  vm2.sandbox.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
  vm2.deliverText('未送达', 2, { t0: 1700000000200, utteranceId: 'u-fail' })
  await tick()
  await tick()
  assert.equal(vm2.sandbox.fallbackCalled, 0, '失败不得走旧 fallback/stepDelivery')
  assert.equal(vm2.sandbox.pendingRef.current, '', '不得保留待写草稿的 pending 文本')
  assert.equal(vm2.sandbox.msgs.length, 1, '失败只提示一次')
  assert.match(vm2.sandbox.msgs[0], /发送失败/, '失败必须如实提示')
  assert.equal(vm2.sandbox.msgs.includes('好，记下了'), false, '失败不得显示成功 ack')
})

test('客户端源码：sendFinal 记 t0/seq 并以 u-<epoch>-<res.requestId||rid> 交付；MediaRecorder 同样带 t0/seq/epoch', () => {
  const src = fs.readFileSync(srcClient, 'utf8')
  assert.ok(src.includes('var PAGE_EPOCH = '), '页面级 epoch 在加载时生成')
  assert.ok(src.includes('function nextPageFinalSeq()'), '页面级 final seq 自增器')
  const i = src.indexOf('function createWorkletVadEngine(opts) {')
  const j = src.indexOf('function sendFinal() {', i)
  assert.ok(i >= 0 && j > i)
  const engine = src.slice(i, j)
  assert.ok(engine.includes("var epoch = typeof PAGE_EPOCH === 'string' && PAGE_EPOCH"), 'worklet 引擎继承页面 epoch（VM 无页面变量时本地回退）')
  assert.ok(engine.includes('function nextFinalSeq()'), 'worklet 引擎使用页面 seq（VM 本地回退）')
  const send = src.slice(j, src.indexOf('function handleEvent(ev) {', j))
  assert.ok(send.includes('var t0 = Date.now()'), 'sendFinal 必须记录语音终点时刻 t0')
  assert.ok(send.includes('var seq = nextFinalSeq()'), 'sendFinal 每发一次 final 自增 seq')
  assert.ok(send.includes('var acceptedRid = res.requestId != null ? res.requestId : rid'), '优先用 res.requestId，否则用本次 rid')
  assert.ok(send.includes("deliverText(t, turnBefore, { t0: t0, utteranceId: 'u-' + epoch + '-' + acceptedRid, seq: seq, epoch: epoch, addressee: ev })"), 'final 回执必须带 u-<epoch>-<rid>、t0、seq、epoch、addressee（WP-B）')
  const r0 = src.indexOf('function startRecorder(stream, opts) {')
  const r1 = src.indexOf('// ---- 通话（VAD）', r0)
  const rec = src.slice(r0, r1)
  assert.ok(rec.includes('var turnBefore = null'), 'ASR 开始时记轮号')
  assert.ok(rec.includes('var t0 = Date.now()'), 'MediaRecorder 旧路径同样记录 t0')
  assert.ok(rec.includes('var epoch = PAGE_EPOCH'), '旧路径沿用页面 epoch')
  assert.ok(rec.includes('var seq = nextPageFinalSeq()'), '旧路径每发 final 递增页面 seq')
  assert.ok(rec.includes('collectAddresseeEvidence(samples16k, baseEv,'), 'MediaRecorder 旧路径也采集声纹证据')
  assert.ok(rec.includes("deliverText(String(r.text).trim(), turnBefore, { t0: t0, utteranceId: uid, seq: seq, epoch: epoch, addressee: ev })"), 'MediaRecorder 旧路径传 t0/seq/epoch/addressee 与本次唯一 utteranceId（WP-B）')
  assert.ok(rec.includes("var uid = 'u-' + epoch + '-' + (r.requestId != null ? r.requestId : mrRid)"), '旧路径也带 epoch 前缀并优先用响应 requestId')
})

// ── 5. 路由级（真 apply src/index.js + 真 HTTP 路由）───────────────────────

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => { for (const fn of listeners.get(name) || []) { if (name === 'session/event') await fn(a, b); else await fn(a, async () => b || { kind: 'enter', messages: [] }) } }
  return listeners
}

/** 临时改共享（已固化路径的）config.json 的开关；只允许写 tmp 下，结束恢复原内容。 */
async function withSharedConfig(patch, fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'withSharedConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    let base
    try { base = JSON.parse(JSON.stringify(cfgMod.loadConfig())) } catch { base = JSON.parse(JSON.stringify(cfgMod.DEFAULTS)) }
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) base[k] = Object.assign({}, base[k] || {}, v)
      else base[k] = v
    }
    fs.writeFileSync(resolved, JSON.stringify(base, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-order-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { port: 18792, fishRuntimeDir: fishRuntime } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?order=' + (++loadSeq) + '-' + encodeURIComponent(dir))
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
  return { h, dir, mod, cleanup, services: o.services || {} }
}

test('9 路由级 /voice/say：带 t0 走重排窗口（乱序 A/B 落序正确）；旧客户端不带 t0 零窗口同步投递', async () => {
  const sid = 's-order-route'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：deploy config 请修改部署文件' }] } },
  ]
  const agent = makeAgent()
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', sessionObj, events[0])
    // 旧客户端（不带 t0）：立即返回，不走 300ms 窗口
    const legacyStart = Date.now()
    const rLegacy = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 旧客户端', utteranceId: 'u-legacy' } })
    const legacyElapsed = Date.now() - legacyStart
    assert.equal(rLegacy.status, 200, rLegacy.body)
    assert.equal(rLegacy.json.ok, true)
    assert.equal(rLegacy.json.utteranceId, 'u-legacy')
    assert.equal(rLegacy.json.route.route, 'work', '旧客户端文本应命中 work 规则：' + JSON.stringify(rLegacy.json.route))
    assert.equal(rLegacy.json.admission.result, 'steered')
    assert.ok(legacyElapsed < 250, '旧客户端不带 t0 不应等待窗口，实际 ' + legacyElapsed + 'ms')
    assert.deepEqual(steerTexts(agent), ['继续 deploy 旧客户端'])
    // 新客户端（带 t0）：B(t0=T) 先到、A(t0=T-200) 晚 40ms 到；A 的 due 早于 B → A 先 B 后
    const T = Date.now()
    const pB = h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy B', utteranceId: 'u-http-b', t0: T } })
    await new Promise((r) => setTimeout(r, 40))
    const pA = h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy A', utteranceId: 'u-http-a', t0: T - 200 } })
    const [rB, rA] = await Promise.all([pB, pA])
    assert.equal(rA.status, 200, rA.body)
    assert.equal(rB.status, 200, rB.body)
    assert.equal(rA.json.admission.result, 'steered')
    assert.equal(rB.json.admission.result, 'steered')
    assert.deepEqual(steerTexts(agent), ['继续 deploy 旧客户端', '继续 deploy A', '继续 deploy B'], 'HTTP 带 t0 的两句必须按 t0 落序 A 后 B')
    assert.equal(agent.calls.filter((c) => c.method === 'steer').length, 3)
  } finally { env.cleanup() }
})

test('10 config gate.reorderWindowMs 覆盖默认 300ms：设为 0 时带 t0 也零等待', async () => {
  const sid = 's-config-window'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：deploy config 请修改部署文件' }] } },
  ]
  const agent = makeAgent()
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', sessionObj, events[0])
    // config 文件只在 withSharedConfig 回调期间存在；say 时 reorderWindowMs() 活读 loadConfig()，所以把请求放进回调内。
    await withSharedConfig({ gate: { reorderWindowMs: 0 } }, async () => {
      assert.equal(cfgMod.loadConfig().gate.reorderWindowMs, 0, '临时 config 应已写入 gate.reorderWindowMs=0')
      const t0 = Date.now()
      const started = Date.now()
      const r = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 窗口零', utteranceId: 'u-win0', t0 } })
      const elapsed = Date.now() - started
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'work', JSON.stringify(r.json.route))
      assert.equal(r.json.admission.result, 'steered')
      assert.ok(elapsed < 200, 'config gate.reorderWindowMs=0 不应等待默认 300ms，实际 ' + elapsed + 'ms')
    })
  } finally { env.cleanup() }
})

// ── 6. M6-1 复审修复：H-1 seq/epoch 零等待排序 ─────────────────────────────

const tickNow = () => new Promise((r) => setImmediate(r))

test('H1-1 seq 顺序到达：seq1/seq2 依次立即处理，零定时器零等待，ack 当场返回', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const r1 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-e1-1', seq: 1, epoch: 'e1', t0: 1000 })
  assert.equal(r1.ok, true)
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r1.ack, '好，记下了')
  assert.equal(clock.timers.length, 0, '顺序 seq1 不得排任何定时器')
  assert.equal(clock.now(), 1000, '零等待：处理期间时钟未推进')
  clock.set(1200)
  const r2 = await svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1200 })
  assert.equal(r2.admission.result, 'steered')
  assert.equal(clock.timers.length, 0, '顺序 seq2 也不得排定时器')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'])
})

test('H1-2 seq2 先到（<窗口）、seq1 后到补齐：seq1 立即处理，seq2 紧接着按序处理（B 在 A 后），不等到原 due', async () => {
  const clock = makeClock(1300)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  let bDone = false
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1300 }).then((r) => { bDone = true; return r })
  await tickNow()
  assert.equal(bDone, false, 'seq2 缺口在窗口内不得提前处理')
  assert.equal(agent.calls.length, 0)
  assert.equal(clock.pendingCount(), 1, '缺口等待应有 1 个窗口定时器')
  assert.equal(clock.timers.filter((t) => !t.cancelled)[0].at, 1600, '缺口等待从入队起 300ms')
  clock.set(1400)
  const a = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-e1-1', seq: 1, epoch: 'e1', t0: 1000 })
  assert.equal(a.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A'], 'seq1 补齐立即处理')
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.equal(clock.now(), 1400, 'seq2 补齐后立即处理，不推进时钟到 1600')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B'], '落序 A 后 B')
  assert.equal(clock.pendingCount(), 0, '补齐后缺口定时器应清理')
})

test('H1-3 seq2 到达后 seq1 缺失超窗：超时按 seq 升序 flush seq2；之后旧 seq<=last 判过期/重复', async () => {
  const clock = makeClock(1300)
  const { svc, agent, published } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  let done = false
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1300 }).then((r) => { done = true; return r })
  await tickNow()
  assert.equal(clock.pendingCount(), 1)
  await clock.advance(1599)
  assert.equal(done, false, '未到窗口不得 flush')
  assert.equal(agent.calls.length, 0)
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 B'])
  assert.equal(clock.pendingCount(), 0)
  const before = published.length
  clock.set(1700)
  const staleNew = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-e1-1-late', seq: 1, epoch: 'e1', t0: 1000 })
  assert.equal(staleNew.ok, true)
  assert.equal(staleNew.admission.result, 'none')
  assert.equal(staleNew.outOfOrder, true)
  assert.equal(staleNew.admission.delivery, 'none')
  assert.equal(staleNew.ack, '这句来晚了，没插进去')
  assert.equal(agent.calls.length, 1, '旧 seq 新 utteranceId 不得调 agent')
  assert.equal(published.length, before + 2, 'routed+admitted 照发')
  assert.equal(published[published.length - 1].payload.outOfOrder, true)
  const staleSeen = await svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1300 })
  assert.equal(staleSeen.admission.result, 'duplicate')
  assert.equal(staleSeen.ack, '这句刚说过了')
  assert.equal(agent.calls.length, 1, '同 utteranceId 旧 seq 不得再调 agent')
  assert.equal(svc.stats().duplicates, 1, '旧 seq 同 utteranceId 交 admission duplicate 计数')
  const r3 = await svc.say({ session: 's', text: '用 C', utteranceId: 'u-e1-3', seq: 3, epoch: 'e1', t0: 1700 })
  assert.equal(r3.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 B', '用 C'])
})

test('H1-4 seq3 早到、seq2/seq1 后到补齐：按 1,2,3 顺序立即连续处理', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const p3 = svc.say({ session: 's', text: '用 C', utteranceId: 'u-e1-3', seq: 3, epoch: 'e1', t0: 1000 })
  await tickNow()
  assert.equal(agent.calls.length, 0)
  clock.set(1100)
  const p2 = svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1100 })
  await tickNow()
  assert.equal(agent.calls.length, 0, '缺 seq1 时 seq2/seq3 都不得处理')
  clock.set(1200)
  const r1 = await svc.say({ session: 's', text: '用 A', utteranceId: 'u-e1-1', seq: 1, epoch: 'e1', t0: 1200 })
  assert.equal(r1.admission.result, 'steered')
  const [r2, r3] = await Promise.all([p2, p3])
  assert.equal(r2.admission.result, 'steered')
  assert.equal(r3.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 A', '用 B', '用 C'])
  assert.equal(clock.now(), 1200, '补齐后立即连续处理，不等待原 due')
  assert.equal(clock.pendingCount(), 0)
})

test('H1-5 新 epoch：旧 pending 先按序 flush 再切新 epoch；刷新 seq 从 1 重来不被旧 lastSeq 误杀；旧 epoch 迟到判过期', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const pOld2 = svc.say({ session: 's', text: '旧 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1000 })
  await tickNow()
  assert.equal(agent.calls.length, 0)
  const rNew1 = await svc.say({ session: 's', text: '新 A', utteranceId: 'u-e2-1', seq: 1, epoch: 'e2', t0: 1100 })
  const rOld2 = await pOld2
  assert.equal(rOld2.admission.result, 'steered')
  assert.equal(rNew1.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['旧 B', '新 A'], '旧 epoch pending 先 flush 完再切新 epoch')
  assert.equal(clock.pendingCount(), 0, '旧 epoch 定时器清理')
  const rNew2 = await svc.say({ session: 's', text: '新 B', utteranceId: 'u-e2-2', seq: 2, epoch: 'e2', t0: 1200 })
  assert.equal(rNew2.admission.result, 'steered')
  const rE3 = await svc.say({ session: 's', text: '刷新后 A', utteranceId: 'u-e3-1', seq: 1, epoch: 'e3', t0: 1300 })
  assert.equal(rE3.admission.result, 'steered', '刷新后 seq 从 1 重来不得被旧 lastSeq 误杀')
  const beforeCalls = agent.calls.length
  const lateOld = await svc.say({ session: 's', text: '旧 A', utteranceId: 'u-e1-1', seq: 1, epoch: 'e1', t0: 900 })
  assert.equal(lateOld.admission.result, 'none')
  assert.equal(lateOld.outOfOrder, true)
  assert.equal(lateOld.ack, '这句来晚了，没插进去')
  assert.equal(agent.calls.length, beforeCalls)
  assert.deepEqual(steerTexts(agent), ['旧 B', '新 A', '新 B', '刷新后 A'])
})

test('H1-6 seq/epoch 非法值被忽略：回退 t0 窗口或同步旧路径', async () => {
  const clock = makeClock(1300)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  let p = svc.say({ session: 's', text: '字符串 seq 回退 t0', utteranceId: 'u-bad-seq', seq: '2', epoch: 'e1', t0: 1300 })
  await tickNow()
  assert.equal(agent.calls.length, 0, '非法 seq 不得走零等待立即处理')
  assert.equal(clock.pendingCount(), 1, '应回退 t0-only 窗口')
  assert.equal(clock.timers.filter((t) => !t.cancelled)[0].at, 1600)
  await clock.advance(1600)
  let r = await p
  assert.equal(r.admission.result, 'steered')
  clock.set(2000)
  p = svc.say({ session: 's', text: '空白 epoch 回退 t0', utteranceId: 'u-bad-epoch', seq: 1, epoch: '   ', t0: 2000 })
  await tickNow()
  assert.equal(agent.calls.length, 1, '非法 epoch 不得立即处理')
  assert.equal(clock.pendingCount(), 1)
  await clock.advance(2300)
  r = await p
  assert.equal(r.admission.result, 'steered')
  clock.set(3000)
  const beforeTimers = clock.timers.length
  const rs = await svc.say({ session: 's', text: '无 t0 同步', utteranceId: 'u-bad-sync', seq: 0, epoch: 'e1' })
  assert.equal(rs.admission.result, 'steered')
  assert.equal(clock.timers.length, beforeTimers, '非法 seq 无 t0 不得排定时器')
  assert.deepEqual(steerTexts(agent), ['字符串 seq 回退 t0', '空白 epoch 回退 t0', '无 t0 同步'])
  const rseq = await svc.say({ session: 's', text: '合法 seq 无 t0', utteranceId: 'u-seq-no-t0', seq: 1, epoch: 'e9' })
  assert.equal(rseq.admission.result, 'steered')
  assert.equal(clock.timers.length, beforeTimers, '合法 seq 无 t0 不应排定时器')
})

// ── 7. M-1 有效 t0 封顶 ────────────────────────────────────────────────────

test('M1-1 极大/未来 t0 封顶有效值：t0=1e15 不污染 lastDeliveredT0，后续正常指令仍 steered；负/0 正常', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const pHuge = svc.say({ session: 's', text: '极大 t0', utteranceId: 'u-huge', t0: 1e15 })
  await tickNow()
  assert.equal(clock.pendingCount(), 1)
  assert.equal(clock.timers.filter((t) => !t.cancelled)[0].at, 1300, '未来 t0 等待封顶到窗口')
  await clock.advance(1300)
  const rHuge = await pHuge
  assert.equal(rHuge.admission.result, 'steered')
  clock.set(1350)
  const pNormal = svc.say({ session: 's', text: '后续正常', utteranceId: 'u-normal', t0: 1100 })
  await tickNow()
  assert.equal(clock.timers.filter((t) => !t.cancelled)[0].at, 1400, '正常 t0 due=1100+300=1400')
  await clock.advance(1400)
  const rNormal = await pNormal
  assert.equal(rNormal.admission.result, 'steered', '极大 t0 后正常指令不得被判迟到')
  assert.equal(rNormal.outOfOrder, undefined)
  assert.deepEqual(steerTexts(agent), ['极大 t0', '后续正常'])
  const clock2 = makeClock(1000)
  const s2 = makeSvc({ clock: clock2 })
  s2.svc.turnStarted('t', 1)
  const rNeg = await s2.svc.say({ session: 't', text: '负 t0', utteranceId: 'u-neg', t0: -500 })
  const rZero = await s2.svc.say({ session: 't', text: '零 t0', utteranceId: 'u-zero', t0: 0 })
  assert.equal(rNeg.admission.result, 'steered')
  assert.equal(rZero.admission.result, 'steered')
  assert.equal(clock2.timers.length, 0, '负/0 t0 不应等待')
  assert.deepEqual(steerTexts(s2.agent), ['负 t0', '零 t0'])
})

test('M1-2 seq 优先于 t0：时钟回拨（seq2 t0 远小于 seq1 t0）仍按 seq 顺序投递，不误判迟到', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const r1 = await svc.say({ session: 's', text: '先 A', utteranceId: 'u-rb-1', seq: 1, epoch: 'erb', t0: 100000 })
  const r2 = await svc.say({ session: 's', text: '后 B', utteranceId: 'u-rb-2', seq: 2, epoch: 'erb', t0: 100 })
  assert.equal(r1.admission.result, 'steered')
  assert.equal(r2.admission.result, 'steered', 'seq 顺序不受 t0 回拨影响')
  assert.deepEqual(steerTexts(agent), ['先 A', '后 B'])
})

// ── 8. M-2 轮边界与 expired 自动重投 ──────────────────────────────────────

test('M2-1 带 turnBefore=1 的旧 A 在 turn2 到达：首次 expired；200ms 后仍在 turn2 → steer 一次进 turn2', async () => {
  const clock = makeClock(2000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 2)
  const r = await svc.say({ session: 's', text: '旧轮 A', utteranceId: 'u-old-a', turnBefore: 1 })
  assert.equal(r.admission.result, 'expired')
  assert.equal(agent.calls.length, 0, '首次过期不得立即投递')
  assert.equal(clock.pendingCount(), 1, '应排一次 200ms 重投')
  await clock.advance(2199)
  assert.equal(agent.calls.length, 0)
  await clock.advance(2200)
  assert.deepEqual(steerTexts(agent), ['旧轮 A'], '200ms 后仍在 turn2 应投递一次进 turn2')
  const st = svc.stats()
  assert.equal(st.expiredRetries, 1)
  assert.equal(st.admitted, 1)
})

test('M2-2 旧 A 在 turn2 expired，200ms 内 turnStarted(3) → 重投不再投递、result expired、零 agent', async () => {
  const clock = makeClock(2000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 2)
  const r = await svc.say({ session: 's', text: '旧轮 A', utteranceId: 'u-old-b', turnBefore: 1 })
  assert.equal(r.admission.result, 'expired')
  svc.turnStarted('s', 3)
  await clock.advance(2200)
  assert.equal(agent.calls.length, 0, '重投时轮已变 3，不得把旧轮指令投进 turn3')
  const st = svc.stats()
  assert.equal(st.expired, 2, '首次与重投各报一次 expired')
  assert.equal(st.expiredRetries, 1)
  assert.equal(st.admitted, 0)
})

test('M2-3 旧轮 pending 在 turnStarted 后到期：按 expired 处理且不自动重投进新轮（无/有 turnBefore、seq 缺口 pending）', async () => {
  let clock = makeClock(1000)
  let env = makeSvc({ clock })
  env.svc.turnStarted('s', 1)
  let p = env.svc.say({ session: 's', text: '旧轮 t0 无 tb', utteranceId: 'u-p-old-a', t0: 1000 })
  assert.equal(clock.pendingCount(), 1)
  clock.set(1100)
  env.svc.turnStarted('s', 2)
  await clock.advance(1300)
  let r = await p
  assert.equal(r.admission.result, 'expired')
  assert.equal(env.agent.calls.length, 0)
  await clock.advance(1800)
  assert.equal(env.agent.calls.length, 0, '旧轮 pending 不得重投进 turn2')

  clock = makeClock(1000)
  env = makeSvc({ clock })
  env.svc.turnStarted('s', 1)
  p = env.svc.say({ session: 's', text: '旧轮 t0 带 tb', utteranceId: 'u-p-old-b', turnBefore: 1, t0: 1000 })
  clock.set(1100)
  env.svc.turnStarted('s', 2)
  await clock.advance(1300)
  r = await p
  assert.equal(r.admission.result, 'expired')
  await clock.advance(1800)
  assert.equal(env.agent.calls.length, 0, '带 turnBefore 的旧轮 pending 也不得重投进 turn2')

  clock = makeClock(1000)
  env = makeSvc({ clock })
  env.svc.turnStarted('s', 1)
  const pSeq = env.svc.say({ session: 's', text: '旧轮 seq 缺口', utteranceId: 'u-p-old-c', seq: 2, epoch: 'ep', t0: 1000 })
  await tickNow()
  clock.set(1100)
  env.svc.turnStarted('s', 2)
  await clock.advance(1300)
  const rSeq = await pSeq
  assert.equal(rSeq.admission.result, 'expired')
  await clock.advance(1800)
  assert.equal(env.agent.calls.length, 0, '旧轮 seq pending 不得重投进 turn2')
})

// ── 9. M-4 迟到守卫统一覆盖所有 route ──────────────────────────────────────

test('M4 迟到守卫统一覆盖所有 route：B work 已投递后旧 t0 的 stop/note/newtask/talk/同文均不投递 host、none/outOfOrder、ack 迟到、事件照发', async () => {
  const clock = makeClock(1300)
  const gate = routeGate((text) => {
    if (text === '停') return { route: 'stop', level: 'L3' }
    if (text === '记一下') return { route: 'note' }
    if (text === '新任务') return { route: 'newtask' }
    if (text === '聊聊天') return { route: 'talk' }
    return { route: 'work', level: 'L1' }
  })
  const { svc, agent, published } = makeSvc({ clock, gate })
  svc.turnStarted('s', 1)
  const pB = svc.say({ session: 's', text: '用 B', utteranceId: 'u-b', t0: 1300 })
  await clock.advance(1600)
  const b = await pB
  assert.equal(b.admission.result, 'steered')
  assert.deepEqual(agent.calls.map((c) => c.method), ['steer'])
  const cases = [
    { text: '停', id: 'u-late-stop' },
    { text: '记一下', id: 'u-late-note' },
    { text: '新任务', id: 'u-late-newtask' },
    { text: '聊聊天', id: 'u-late-talk' },
    { text: '用 B', id: 'u-late-same-text' },
  ]
  for (const c of cases) {
    clock.set(1700)
    const before = published.length
    const r = await svc.say({ session: 's', text: c.text, utteranceId: c.id, t0: 1000 })
    assert.equal(r.ok, true)
    assert.equal(r.admission.result, 'none', c.text + ' 迟到必须 none')
    assert.equal(r.admission.delivery, 'none')
    assert.equal(r.admission.outOfOrder, true)
    assert.equal(r.outOfOrder, true)
    assert.equal(r.ack, '这句来晚了，没插进去', c.text + ' 迟到回执')
    assert.equal(agent.calls.length, 1, '迟到 ' + c.text + ' 不得调 host（无 cancel/followup/inject）')
    assert.equal(published.length, before + 2, '迟到事件照发')
    const admitted = published[published.length - 1]
    assert.equal(admitted.type, 'utterance/admitted')
    assert.equal(admitted.payload.result, 'none')
    assert.equal(admitted.payload.outOfOrder, true)
    assert.ok(!('text' in admitted.payload) && !('content' in admitted.payload))
  }
  assert.deepEqual(agent.calls.map((c) => c.method), ['steer'])
  const blob = JSON.stringify(published)
  assert.ok(!blob.includes('记一下') && !blob.includes('新任务') && !blob.includes('聊聊天'), '迟到事件不得包含用户正文')
})

// ── 10. 路由级 H-1 ack 时限 / dispose 接线 ─────────────────────────────────

test('H1-7 真 HTTP /voice/say 带 seq 顺序到达：响应到达即返回（<150ms，S-11），不等待 300ms 窗口', async () => {
  const sid = 's-seq-http'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：deploy config 请修改部署文件' }] } },
  ]
  const agent = makeAgent()
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', sessionObj, events[0])
    const epoch = 'e-http-' + Date.now().toString(36)
    const started1 = Date.now()
    const r1 = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 第一句', utteranceId: 'u-' + epoch + '-asr-1', seq: 1, epoch, t0: Date.now() } })
    const el1 = Date.now() - started1
    assert.equal(r1.status, 200, r1.body)
    assert.equal(r1.json.route.route, 'work', JSON.stringify(r1.json.route))
    assert.equal(r1.json.admission.result, 'steered')
    assert.ok(el1 < 150, 'seq 顺序到达 ack 必须 ≤150ms（S-11），实际 ' + el1 + 'ms')
    const started2 = Date.now()
    const r2 = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 第二句', utteranceId: 'u-' + epoch + '-asr-2', seq: 2, epoch, t0: Date.now() } })
    const el2 = Date.now() - started2
    assert.equal(r2.status, 200, r2.body)
    assert.equal(r2.json.admission.result, 'steered')
    assert.ok(el2 < 150, 'seq2 ack 必须 ≤150ms，实际 ' + el2 + 'ms')
    assert.deepEqual(steerTexts(agent), ['继续 deploy 第一句', '继续 deploy 第二句'])
  } finally { env.cleanup() }
})

test('dispose 接线：index 卸载路径调用 sayService.dispose，pending 回执 E_DISPOSED 且不调 agent', async () => {
  const sid = 's-dispose-wire'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：deploy config' }] } },
  ]
  const agent = makeAgent()
  agent.session = { id: sid, ownEvents: () => events }
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const h = env.h
    await h.ctx.emit('session/event', agent.session, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', agent.session, events[0])
    const svc = h.ctx.__lysmorTest && h.ctx.__lysmorTest.sayService
    assert.ok(svc && typeof svc.dispose === 'function', '测试钩子应暴露 sayService')
    const pending = svc.say({ session: sid, text: '用 A', utteranceId: 'u-dispose-wire', t0: Date.now() })
    h.dispose()
    const r = await pending
    assert.equal(r.ok, false)
    assert.equal(r.error, 'E_DISPOSED')
    assert.equal(agent.calls.length, 0)
  } finally { env.cleanup() }
})

// ── 11. M6-1b 复审修复：N-1 / N-2 / N-3 / N-4 / N-5 ─────────────────────────

function sliceClientBetween(startMark, endMark) {
  const src = fs.readFileSync(srcClient, 'utf8')
  const i = src.indexOf(startMark)
  const j = src.indexOf(endMark, i)
  assert.ok(i >= 0 && j > i, 'client.js 缺少切片标记: ' + startMark)
  return src.slice(i, j)
}

/** N-1 用：加载 client.js 的 M5 纯逻辑 + worklet 引擎切片到 VM（与 m5-wiring 同款假 AudioWorklet）。 */
function makeEngineHarnessN1() {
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
  const pure = sliceClientBetween('// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
  const engine = sliceClientBetween('// ==== M5 worklet engine start ====', '// ==== M5 worklet engine end ====')
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, Uint16Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, setTimeout, clearTimeout, isFinite, NaN, Infinity, TypeError, RangeError,
    Blob: FakeBlob, URL: FakeURL, AudioWorkletNode: FakeNode,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + engine + '\n;globalThis.__createWorkletVadEngine = createWorkletVadEngine;', sandbox)
  return { createWorkletVadEngine: sandbox.__createWorkletVadEngine, created, makeActx, FakeNode }
}

function makeEngineOptsN1(harness, extra) {
  const reqs = []
  const msgs = []
  const delivered = []
  let clock = 0
  const postAsr = (payload) => new Promise((resolve, reject) => { reqs.push({ payload, resolve, reject }) })
  const opts = Object.assign({
    actx: harness.makeActx(),
    stream: { id: 'fake-stream' },
    session: 's-test',
    previewEnabled: false,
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

test('N1 客户端 seq 只在交付时消耗：空文本/dropped/error final 不占号，后续正常 final seq 连续，真 HTTP ack ≤150ms', async () => {
  const harness = makeEngineHarnessN1()
  const h = makeEngineOptsN1(harness)
  const ctrl = await harness.createWorkletVadEngine(h.opts)
  const node = harness.created.nodes[0]
  const feedAt = (t, rms) => {
    h.setClock(t)
    const samples = new Float32Array(6144)
    samples.fill(rms >= 0.045 ? 0.2 : 0)
    node.port.onmessage({ data: { rms, frames: samples.length, samples } })
  }
  let t = 0
  async function runFinal(responseFor) {
    const before = h.reqs.length
    feedAt(t, 0.2)
    feedAt(t + 400, 0.01)
    feedAt(t + 1100, 0.01)
    t += 3000
    await tickNow()
    assert.equal(h.reqs.length, before + 1, '应产生一条 final ASR 请求')
    const req = h.reqs[h.reqs.length - 1]
    assert.equal(req.payload.isFinal, true)
    req.resolve(responseFor(req))
    await tickNow()
    await tickNow()
    return req
  }
  // 3 种不交付的 final：空文本 / dropped / 失败（error）；都不应消耗 seq。
  await runFinal((req) => ({ ok: true, text: '', isFinal: true, requestId: req.payload.requestId, latencyMs: 1 }))
  await runFinal((req) => ({ ok: true, dropped: true, isFinal: true, requestId: req.payload.requestId, latencyMs: 1 }))
  await runFinal((req) => ({ ok: false, status: 504, code: 'E_TIMEOUT_UPSTREAM', isFinal: true, requestId: req.payload.requestId }))
  assert.equal(h.delivered.length, 0, '空/dropped/error final 不得交付 /voice/say')
  const r1 = await runFinal((req) => ({ ok: true, text: '继续 deploy 第一句', isFinal: true, requestId: req.payload.requestId, latencyMs: 1 }))
  const r2 = await runFinal((req) => ({ ok: true, text: '继续 deploy 第二句', isFinal: true, requestId: req.payload.requestId, latencyMs: 1 }))
  assert.equal(h.delivered.length, 2)
  const m1 = h.delivered[0].meta
  const m2 = h.delivered[1].meta
  assert.equal(m1.seq, 1, '空/dropped/error final 不消耗 seq，首个正常 final seq=1')
  assert.equal(m2.seq, 2, '下一句正常 final seq 连续=2（不是 5）')
  assert.ok(typeof m1.epoch === 'string' && m1.epoch.length > 0)
  assert.equal(m2.epoch, m1.epoch, '同页面/引擎 epoch 稳定')
  assert.equal(m1.utteranceId, 'u-' + m1.epoch + '-' + r1.payload.requestId)
  assert.equal(m2.utteranceId, 'u-' + m2.epoch + '-' + r2.payload.requestId)
  assert.notEqual(m1.utteranceId, m2.utteranceId, '两句正常 final 的 utteranceId 必须不同')
  ctrl.close()

  // 用客户端真实产出的 epoch/seq/utteranceId 打真 HTTP：无缺口 → 两句都 ≤150ms 立即返回。
  const sid = 's-n1-http'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：deploy config 请修改部署文件' }] } },
  ]
  const agent = makeAgent()
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const hh = env.h
    await hh.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await hh.ctx.emit('session/event', sessionObj, events[0])
    const s1 = Date.now()
    const h1 = await hh.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 第一句', utteranceId: m1.utteranceId, seq: m1.seq, epoch: m1.epoch, t0: Date.now() } })
    const e1 = Date.now() - s1
    assert.equal(h1.status, 200, h1.body)
    assert.equal(h1.json.admission.result, 'steered')
    assert.ok(e1 < 150, '空/dropped/error 后首句 ack 必须 ≤150ms，实际 ' + e1 + 'ms')
    const s2 = Date.now()
    const h2 = await hh.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy 第二句', utteranceId: m2.utteranceId, seq: m2.seq, epoch: m2.epoch, t0: Date.now() } })
    const e2 = Date.now() - s2
    assert.equal(h2.status, 200, h2.body)
    assert.equal(h2.json.admission.result, 'steered')
    assert.ok(e2 < 150, '下一句 seq 连续 ack 必须 ≤150ms，实际 ' + e2 + 'ms')
    assert.deepEqual(steerTexts(agent), ['继续 deploy 第一句', '继续 deploy 第二句'])
  } finally { env.cleanup() }
})

test('N-2 缺口超时乱序：seq3 先超时 flush 后 seqLast 单调不回退，迟到低 seq pending 判过期不投递；seq4 立即不等窗口', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const p3 = svc.say({ session: 's', text: '用 C', utteranceId: 'u-e1-3', seq: 3, epoch: 'e1', t0: 1000 })
  await tickNow()
  clock.set(1200)
  const p2 = svc.say({ session: 's', text: '用 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1200 })
  await tickNow()
  assert.equal(agent.calls.length, 0)
  await clock.advance(1300)
  const r3 = await p3
  assert.equal(r3.admission.result, 'steered')
  assert.deepEqual(steerTexts(agent), ['用 C'], 'seq3 超时先 flush')
  await clock.advance(1500)
  const r2 = await p2
  assert.equal(r2.admission.result, 'none', '已过号(seq<=seqLast=3)的低 seq pending 不得在 seq3 之后投递')
  assert.equal(r2.outOfOrder, true)
  assert.equal(r2.ack, '这句来晚了，没插进去')
  assert.deepEqual(steerTexts(agent), ['用 C'], '最终不出现 3→2 乱序投递')
  assert.equal(clock.pendingCount(), 0, 'seq2 判过期后不得再留定时器')
  clock.set(1600)
  const r4 = await svc.say({ session: 's', text: '用 D', utteranceId: 'u-e1-4', seq: 4, epoch: 'e1', t0: 1600 })
  assert.equal(r4.admission.result, 'steered')
  assert.equal(clock.now(), 1600, 'seq4 必须立即处理，不再被缺口等 300ms')
  assert.equal(clock.pendingCount(), 0)
  assert.deepEqual(steerTexts(agent), ['用 C', '用 D'], 'seqLast 单调递增，投递顺序 3 后 4')
})

test('N-3 dispose 取消 admission expired 重投定时器：推进时钟零 agent、无活动定时器；dispose 后 say E_DISPOSED，正常重投不受影响', async () => {
  // 1) admission 直接 API：dispose 清定时器 + 永不调 agent
  let clock = makeClock(2000)
  const calls = []
  const fakeAgent = { steer(msg) { calls.push(msg) }, followup() { calls.push('followup') }, inject() { calls.push('inject') }, cancel() { calls.push('cancel') } }
  const adm = createAdmission({ agent: fakeAgent, now: clock.now, schedule: clock.schedule, cancelSchedule: clock.cancelSchedule })
  assert.equal(typeof adm.dispose, 'function', 'admission 必须暴露 dispose()')
  const exp = adm.admit({ utteranceId: 'u-n3-direct', route: 'work', text: '旧轮 A', expectedTurn: 1, currentTurn: 2 })
  assert.equal(exp.result, 'expired')
  assert.equal(clock.pendingCount(), 1, 'expired 应排 1 个 200ms 重投定时器')
  adm.dispose()
  assert.equal(clock.pendingCount(), 0, 'admission.dispose 必须取消重投定时器')
  await clock.advance(2200)
  assert.equal(calls.length, 0, 'dispose 后推进时钟不得调用 agent')
  assert.equal(adm.stats().admitted, 0)
  const afterAdm = adm.admit({ utteranceId: 'u-n3-after-adm', route: 'work', text: '继续', currentTurn: 2 })
  assert.equal(afterAdm.result, 'none')
  assert.equal(afterAdm.delivery, 'none')
  assert.equal(calls.length, 0, 'dispose 后 admit 不得调用 agent')
  const rw = adm.afterStop({ session: 's', turn: 2, inbox: { nextStep: 1 } })
  assert.equal(rw.rewoke, false)
  assert.equal(calls.length, 0, 'dispose 后 afterStop 不得调用 agent')

  // 2) sayService 集成：dispose 清 admission 定时器；后续 say 返回 E_DISPOSED
  clock = makeClock(2000)
  const env = makeSvc({ clock })
  env.svc.turnStarted('s', 2)
  const expSvc = await env.svc.say({ session: 's', text: '旧轮 A', utteranceId: 'u-n3-svc', turnBefore: 1 })
  assert.equal(expSvc.admission.result, 'expired')
  assert.equal(clock.pendingCount(), 1)
  env.svc.dispose()
  assert.equal(clock.pendingCount(), 0, 'sayService.dispose 必须清掉 admission 重投定时器')
  await clock.advance(2200)
  assert.equal(env.agent.calls.length, 0, 'dispose 后推进时钟零 agent')
  assert.equal(env.svc.stats().admitted, 0)
  const afterSay = await env.svc.say({ session: 's', text: '继续', utteranceId: 'u-n3-after-say' })
  assert.equal(afterSay.ok, false)
  assert.equal(afterSay.error, 'E_DISPOSED')

  // 3) 正常路径不受影响：未 dispose 时 200ms 重投照常投一次进首次过期轮
  clock = makeClock(2000)
  const env2 = makeSvc({ clock })
  env2.svc.turnStarted('s', 2)
  const exp2 = await env2.svc.say({ session: 's', text: '旧轮 A', utteranceId: 'u-n3-normal', turnBefore: 1 })
  assert.equal(exp2.admission.result, 'expired')
  await clock.advance(2200)
  assert.deepEqual(steerTexts(env2.agent), ['旧轮 A'], '未 dispose 时正常重投仍工作')
})

test('N-4 取舍文档化行为：单会话单活跃 epoch，旧标签页后续消息判 stale-seq 不投递', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  const a = await svc.say({ session: 's', text: 'tab1 A', utteranceId: 'u-e1-1', seq: 1, epoch: 'e1', t0: 1000 })
  const b = await svc.say({ session: 's', text: 'tab2 A', utteranceId: 'u-e2-1', seq: 1, epoch: 'e2', t0: 1100 })
  const late = await svc.say({ session: 's', text: 'tab1 B', utteranceId: 'u-e1-2', seq: 2, epoch: 'e1', t0: 1200 })
  assert.equal(a.admission.result, 'steered')
  assert.equal(b.admission.result, 'steered')
  assert.equal(late.admission.result, 'none')
  assert.equal(late.outOfOrder, true)
  assert.equal(late.admission.why, 'stale-seq')
  assert.equal(late.ack, '这句来晚了，没插进去')
  assert.deepEqual(steerTexts(agent), ['tab1 A', 'tab2 A'])
})

test('N-5 retiredEpochs 提高上限并保留 LRU：40 次 epoch 切换后旧 e1 迟到仍按过期处理，不切回投递', async () => {
  const clock = makeClock(1000)
  const { svc, agent } = makeSvc({ clock })
  svc.turnStarted('s', 1)
  for (let i = 1; i <= 40; i += 1) {
    const r = await svc.say({ session: 's', text: '第' + i + '句', utteranceId: 'u-n5-' + i, seq: 1, epoch: 'e' + i, t0: 1000 })
    assert.equal(r.admission.result, 'steered', 'epoch e' + i + ' 首句应投递')
  }
  assert.equal(steerTexts(agent).length, 40)
  const before = agent.calls.length
  const late = await svc.say({ session: 's', text: '旧 e1 迟到', utteranceId: 'u-n5-old', seq: 1, epoch: 'e1', t0: 1000 })
  assert.equal(late.admission.result, 'none', '旧 e1 已退休，不得被当新 epoch 切回投递')
  assert.equal(late.outOfOrder, true)
  assert.equal(late.admission.why, 'stale-seq')
  assert.equal(agent.calls.length, before)
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
