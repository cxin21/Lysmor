/** M1-3 接线回归（设计 §5.3/§3.4/§4.7、§7.1 M1、§8 S-10..S-16）：
 * 1) say.js 编排层单测（六路由动作映射、规则 null→默认 work/L1、ack 文案、事件载荷无正文、
 *    turnStarted/currentTurn、stop 后 afterStop 只一次、utteranceId 透传、打点、stats）；
 * 2) 真 apply src/index.js + 真路由：/voice/say 405/400/503/200、stop→cancel(cause,{keepInbox:true})、
 *    work→steer(UserMessage 带 source)、「嗯」→零路径调用；
 * 3) 中止轮写回：turn/end(aborted) → outbox source='stop'；同 turn 重复/与 turn-stopping 去重；
 * 4) 滞留补唤醒：inbox 形状可用且非空 → followup(REWAKE_MESSAGE) 仅一次；空/形状不符不猜；
 * 5) 客户端静态断言：deliverText 先走 /voice/say、失败回退 stepDelivery；barge commit 不 cancel W。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const srcClient = path.join(SRC, 'client.js')
const loadSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)

const { createSayService, ackFor } = await loadSrc('turn/say.js')
const { ROUTES, REWAKE_MESSAGE } = await loadSrc('turn/admission.js')

// config.js 的 CONFIG_PATH 在首次 import 时固化（config.js:15-16）。在首次加载 src/index.js 前
// 把 LYSMOR_COMPANION_DIR 指向稳定临时目录；node --test tests/ 下 config.test.mjs 可能已先行设置。
// 配置开关测试经 withSharedConfig 写这份临时 config.json 并保存/恢复原内容。
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-say-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH

/** 假 agent：记录全部调用 + 按 admission.test 同款宿主契约校验（cancel 两参 keepInbox、消息四字段）。 */
function makeAgent(handlers) {
  const h = handlers && typeof handlers === 'object' ? handlers : {}
  const calls = []
  const violations = []
  const pending = new Set()
  function checkMsg(method, arg) {
    const bad = []
    if (!arg || typeof arg !== 'object') bad.push('not-object')
    else {
      if (typeof arg.id !== 'string' || !arg.id) bad.push('id')
      if (arg.role !== 'user') bad.push('role')
      if (!Array.isArray(arg.content) || !arg.content.length || arg.content.some((c) => !c || c.type !== 'text' || typeof c.text !== 'string')) bad.push('content')
      if (!arg.source || typeof arg.source !== 'object' || typeof arg.source.kind !== 'string' || !arg.source.kind) bad.push('source')
    }
    if (bad.length) { violations.push(method + ':' + bad.join(',')); throw new Error('contract ' + method + ' ' + bad.join(',')) }
  }
  function queue(method, arg) {
    calls.push({ method, args: [arg] })
    checkMsg(method, arg)
    if (pending.has(arg.id)) { violations.push(method + ':duplicate-id'); throw new Error('message "' + arg.id + '" is already pending') }
    if (typeof h[method] === 'function') h[method](arg)
    pending.add(arg.id)
  }
  const agent = {
    calls,
    violations,
    pending,
    inbox: Object.prototype.hasOwnProperty.call(h, 'inbox') ? h.inbox : { nextStep: 0, nextTurn: 0 },
    steer(arg) { queue('steer', arg) },
    followup(arg) { queue('followup', arg) },
    inject(arg) { queue('inject', arg) },
    cancel(cause, options) {
      calls.push({ method: 'cancel', args: [cause, options] })
      if (arguments.length < 2) { violations.push('cancel:argc'); throw new Error('cancel needs (cause, options)') }
      if (!options || options.keepInbox !== true) { violations.push('cancel:keepInbox'); throw new Error('cancel missing keepInbox:true') }
      if (typeof h.cancel === 'function') h.cancel(cause, options)
    },
  }
  if (typeof h.currentTurn === 'function') agent.currentTurn = h.currentTurn
  return agent
}

function makeService(opts) {
  const o = opts || {}
  const agent = o.agent || makeAgent()
  const calls = o.agent ? [] : null
  const published = []
  const stages = []
  const scheduled = []
  let idSeq = 0
  const svc = createSayService({
    getAgent: () => agent,
    digestFor: () => o.digest || {},
    workStateFor: () => o.workState || { workPhase: 'thinking', toolRunning: false },
    publish: (fields) => { published.push(fields) },
    measure: (stage, fn) => { stages.push(stage); return fn() },
    now: () => 1000,
    newId: () => 'id-' + (idSeq += 1),
    gate: o.gate,
    schedule: o.schedule || ((fn) => { scheduled.push(fn) }),
  })
  return { svc, agent, published, stages, calls, scheduled }
}

// ── 1. say.js 单测 ──────────────────────────────────────────────────────────

test('say.js：六路由 → 宿主动作/结果/ack 映射（真 admission + 假 agent，六路由注入规则层覆盖 talk/newtask）', async () => {
  const TABLE = [
    ['backchannel', { action: 'none', result: 'none', delivery: 'none', calls: [], ack: null }],
    ['work', { action: 'steer', result: 'steered', calls: ['steer'], ack: '好，记下了' }],
    ['stop', { action: 'cancel', result: 'started', calls: ['cancel'], ack: '好，停了' }],
    ['note', { action: 'inject', result: 'steered', calls: ['inject'], ack: '这轮记着，通话完写进记忆' }],
    ['talk', { action: 'talk', result: 'none', delivery: 'none', calls: [], ack: null }],
    ['newtask', { action: 'followup', result: 'queued', calls: ['followup'], ack: '好，手头这个做完就做' }],
  ]
  assert.deepEqual(TABLE.map((r) => r[0]), ROUTES, '六路由必须全覆盖')
  for (const [route, want] of TABLE) {
    const verdict = { route, confidence: 1, source: 'rule', why: 'why-' + route }
    if (route === 'work') verdict.level = 'L1'
    if (route === 'stop') verdict.level = 'L3'
    const { svc, agent } = makeService({ gate: { classifyByRules: () => Object.assign({}, verdict, { latencyMs: 0 }) } })
    svc.turnStarted('s1', 9)
    const out = await svc.say({ session: 's1', text: '句子-' + route, utteranceId: 'u-' + route })
    assert.equal(out.ok, true, route)
    assert.equal(out.utteranceId, 'u-' + route, route + ' utteranceId 透传')
    assert.equal(out.route.route, route, route)
    assert.equal(out.admission.action, want.action, route + ' action')
    assert.equal(out.admission.result, want.result, route + ' result')
    if (want.delivery) assert.equal(out.admission.delivery, want.delivery, route + ' delivery')
    assert.equal(out.ack, want.ack, route + ' ack')
    assert.deepEqual(agent.calls.map((c) => c.method), want.calls, route + ' agent calls')
    assert.deepEqual(agent.violations, [], route + ' 宿主契约零违规')
    if (route === 'stop') assert.deepEqual(agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }], 'cancel 两参 keepInbox:true')
    if (route === 'work') {
      const m = agent.calls[0].args[0]
      assert.deepEqual(m.source, { kind: 'plugin:dsh-lysmor-companion' }, '消息必须带 source')
      assert.notEqual(m.id, 'u-work', '消息 id 不得复用 utteranceId')
      assert.equal(out.admission.expectedTurn, 9, 'expectedTurn 来自 turnStarted 记账')
    }
  }
})

test('say.js：规则 null → 默认 work/L1（source:default）、真 gate 命中 backchannel/stop/work/note、L2 降级与默认 work 不升 L2', async () => {
  // 规则未命中：无任务实体、无自述谓词 → fail-safe work/L1
  {
    const { svc, agent, stages } = makeService({ digest: { task: 'deploy config' } })
    const out = await svc.say({ session: 's', text: '顺便问一下今天星期几', utteranceId: 'u-null' })
    assert.equal(out.ok, true)
    assert.equal(out.route.route, 'work')
    assert.equal(out.route.source, 'default')
    assert.equal(out.route.level, 'L1')
    assert.equal(out.route.why, '规则未命中')
    assert.equal(typeof out.route.latencyMs, 'number')
    assert.equal(out.admission.action, 'steer')
    assert.equal(out.admission.result, 'steered')
    assert.equal(out.ack, '好，记下了')
    assert.deepEqual(agent.calls.map((c) => c.method), ['steer'])
    assert.ok(stages.includes('route_ms') && stages.includes('admit_ms'), 'measure 包了 classify/admit：' + JSON.stringify(stages))
  }
  // 真 gate：backchannel 「嗯」→ 零路径调用
  {
    const { svc, agent } = makeService({ digest: { task: 'deploy config' } })
    const out = await svc.say({ session: 's', text: '嗯', utteranceId: 'u-oh' })
    assert.equal(out.route.route, 'backchannel')
    assert.equal(out.route.source, 'rule')
    assert.equal(out.admission.action, 'none')
    assert.equal(out.admission.result, 'none')
    assert.equal(out.ack, null)
    assert.equal(agent.calls.length, 0, 'backchannel 不得碰 agent')
  }
  // 真 gate：stop 「停」→ cancel L3
  {
    const { svc, agent } = makeService()
    const out = await svc.say({ session: 's', text: '停', utteranceId: 'u-stop' })
    assert.equal(out.route.route, 'stop')
    assert.equal(out.route.level, 'L3')
    assert.equal(out.admission.action, 'cancel')
    assert.deepEqual(agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }])
  }
  // 真 gate：work（streaming 且 toolRunning:false → L2 → cancelThenFollowup）
  {
    const { svc, agent } = makeService({ digest: { task: 'deploy config' }, workState: { workPhase: 'streaming', toolRunning: false } })
    const out = await svc.say({ session: 's', text: '继续 deploy', utteranceId: 'u-l2' })
    assert.equal(out.route.route, 'work')
    assert.equal(out.route.source, 'rule')
    assert.equal(out.route.level, 'L2')
    assert.equal(out.admission.action, 'cancelThenFollowup')
    assert.equal(out.admission.result, 'started')
    assert.deepEqual(agent.calls.map((c) => c.method), ['cancel', 'followup'])
    assert.deepEqual(agent.violations, [])
  }
  // 真 gate：work L1（thinking）
  {
    const { svc, agent } = makeService({ digest: { task: 'deploy config' } })
    const out = await svc.say({ session: 's', text: '继续 deploy', utteranceId: 'u-l1' })
    assert.equal(out.route.level, 'L1')
    assert.equal(out.admission.action, 'steer')
    const m = agent.calls[0].args[0]
    assert.equal(m.content[0].text, '继续 deploy')
    assert.deepEqual(m.source, { kind: 'plugin:dsh-lysmor-companion' })
    assert.notEqual(m.id, 'u-l1')
    assert.equal(out.ack, '好，记下了')
  }
  // 真 gate：note
  {
    const { svc, agent } = makeService()
    const out = await svc.say({ session: 's', text: '我记住我喜欢喝拿铁', utteranceId: 'u-note' })
    assert.equal(out.route.route, 'note')
    assert.equal(out.admission.action, 'inject')
    assert.equal(out.admission.result, 'steered')
    assert.equal(out.ack, '这轮记着，通话完写进记忆')
    assert.deepEqual(agent.calls.map((c) => c.method), ['inject'])
  }
})

test('say.js：ack 文案——stop 失败绝不谎称已停（failed → 没停下来，只停了播）；routes→ack 表', async () => {
  assert.equal(ackFor('work', {}), '好，记下了')
  assert.equal(ackFor('stop', { result: 'started' }), '好，停了')
  assert.equal(ackFor('stop', { result: 'failed', delivery: 'failed' }), '没停下来，只停了播')
  assert.equal(ackFor('note', {}), '这轮记着，通话完写进记忆')
  assert.equal(ackFor('newtask', {}), '好，手头这个做完就做')
  assert.equal(ackFor('backchannel', {}), null)
  assert.equal(ackFor('talk', {}), null)
  const agent = makeAgent({ cancel: () => { throw new Error('cancel boom') } })
  const { svc } = makeService({ agent })
  const out = await svc.say({ session: 's', text: '停', utteranceId: 'u-stop-failed' })
  assert.equal(out.admission.result, 'failed')
  assert.equal(out.admission.delivery, 'failed')
  assert.equal(out.ack, '没停下来，只停了播')
})

test('say.js：事件载荷不含用户正文（utterance/routed + utterance/admitted）', async () => {
  const { svc, published } = makeService({ digest: { task: 'deploy config' } })
  const secret = '机密口令 alpha-9x'
  svc.turnStarted('s-secret', 2)
  const out = await svc.say({ session: 's-secret', text: '继续 deploy ' + secret, utteranceId: 'u-pub' })
  assert.equal(out.ok, true)
  const types = published.map((e) => e.type)
  assert.deepEqual(types, ['utterance/routed', 'utterance/admitted'])
  const routed = published[0], admitted = published[1]
  assert.equal(routed.session, 's-secret')
  assert.equal(routed.lane, 'work')
  assert.deepEqual(Object.keys(routed.payload).sort(), ['confidence', 'id', 'latencyMs', 'level', 'route', 'source', 'why'])
  assert.equal(routed.payload.id, 'u-pub', '§3.7 routed 必须带 id')
  assert.equal(routed.payload.confidence, 1)
  assert.equal(routed.payload.route, 'work')
  assert.equal(admitted.payload.id, 'u-pub', '§3.7 admitted 必须带 id')
  assert.equal(admitted.payload.route, 'work')
  assert.equal(admitted.payload.result, 'steered')
  assert.equal(admitted.payload.turnBefore, 2, '§3.7 admitted 带 turnBefore（当前轮号）')
  const blob = JSON.stringify(published)
  assert.ok(!blob.includes(secret), '事件载荷不得包含用户正文')
  assert.ok(!('text' in routed.payload) && !('content' in routed.payload), 'routed 无 text/content 键')
  assert.ok(!('text' in admitted.payload) && !('content' in admitted.payload), 'admitted 无 text/content 键')
})

test('say.js：utteranceId 缺省用 newId()；turnStarted/currentTurn；stop 后 afterStop 只补一次；stats 暴露 admission 计数', async () => {
  // 缺省 utteranceId 与消息 id 都来自注入的 newId（不同次生成）
  const ids = ['u-gen-1', 'u-gen-2']
  let i = 0
  const agent = makeAgent()
  const svc = createSayService({
    getAgent: () => agent,
    digestFor: () => ({ task: 'deploy config' }),
    workStateFor: () => ({ workPhase: 'thinking', toolRunning: false }),
    newId: () => ids[Math.min(i++, ids.length - 1)],
    now: () => 1000,
  })
  assert.equal(svc.currentTurn('s'), undefined)
  svc.turnStarted('s', 3)
  assert.equal(svc.currentTurn('s'), 3)
  const work = await svc.say({ session: 's', text: '继续 deploy' })
  assert.equal(work.ok, true)
  assert.equal(work.utteranceId, 'u-gen-1')
  assert.equal(agent.calls[0].args[0].id, 'u-gen-2', '消息 id 由 newId 独立生成')
  assert.equal(work.admission.expectedTurn, 3)
  const st = svc.stats()
  for (const k of ['admitted', 'duplicates', 'expired', 'fallbacks', 'rewokes', 'expiredRetries', 'expiredUnavailable', 'unknownRoutes', 'alreadyPending']) {
    assert.equal(typeof st[k], 'number', 'stats 缺字段 ' + k)
  }
  assert.equal(st.admitted, 1)

  // stop 之后滞留补唤醒：同一 turn 的 afterStop 幂等（只 followup 一次）
  const wakeAgent = makeAgent({ inbox: { nextStep: 1, nextTurn: 0 } })
  const wakeSvc = createSayService({
    getAgent: () => wakeAgent,
    digestFor: () => ({}),
    workStateFor: () => ({ workPhase: 'thinking', toolRunning: false }),
    newId: (() => { let n = 0; return () => 'w-' + (++n) })(),
    now: () => 1000,
  })
  wakeSvc.turnStarted('s-wake', 5)
  const stop1 = await wakeSvc.say({ session: 's-wake', text: '停', utteranceId: 'u-w1' })
  assert.equal(stop1.admission.result, 'started')
  assert.equal(stop1.admission.rewoke && stop1.admission.rewoke.rewoke, true, 'stop started 后 afterStop 补唤醒')
  assert.deepEqual(wakeAgent.calls.map((c) => c.method), ['cancel', 'followup'])
  const rwMsg = wakeAgent.calls[1].args[0]
  assert.equal(rwMsg.content[0].text, REWAKE_MESSAGE)
  assert.deepEqual(rwMsg.source, { kind: 'plugin:dsh-lysmor-companion' })
  // 再调 afterStop 同 turn → skipped duplicate-stop，不再 followup
  const again = wakeSvc.afterStop({ session: 's-wake', turn: 5, inbox: { nextStep: 1, nextTurn: 0 } })
  assert.equal(again.rewoke, false)
  assert.equal(again.skipped, 'duplicate-stop')
  await wakeSvc.say({ session: 's-wake', text: '停', utteranceId: 'u-w2' })
  assert.equal(wakeAgent.calls.filter((c) => c.method === 'followup').length, 1, '同 turn 的 stop 补唤醒只一次')
  assert.equal(wakeSvc.stats().rewokes, 1)
  assert.deepEqual(wakeAgent.violations, [])
})

+test('M-1 X1：turnBefore≠活轮号 → expired 零 agent 调用；不传 turnBefore 保持 steered；重试读取活轮号', async () => {
  // 不传 turnBefore：expectedTurn=当前轮，行为不变 → steered
  const plain = makeService({ digest: { task: 'deploy config' } })
  plain.svc.turnStarted('s', 4)
  const normal = await plain.svc.say({ session: 's', text: '继续 deploy', utteranceId: 'u-x1-normal' })
  assert.equal(normal.ok, true)
  assert.equal(normal.admission.result, 'steered')
  assert.equal(normal.admission.expectedTurn, 4)
  assert.deepEqual(plain.agent.calls.map((c) => c.method), ['steer'])

  // turnBefore=3，而 admit 时活轮号是 4 → X1 expired，且零 agent 调用
  const x = makeService({ digest: { task: 'deploy config' } })
  x.svc.turnStarted('s', 4)
  const exp = await x.svc.say({ session: 's', text: '继续 deploy', utteranceId: 'u-x1-exp', turnBefore: 3 })
  assert.equal(exp.ok, true)
  assert.equal(exp.admission.result, 'expired')
  assert.equal(exp.admission.retries, 0)
  assert.equal(exp.admission.expectedTurn, 3)
  assert.equal(x.agent.calls.length, 0, 'expired 不得调用 agent')
  assert.equal(x.scheduled.length, 1, 'admission 应排一次延迟重投')

  // M6-1 M-2 新口径：重投只允许投进「首次过期判定看到的那一轮」（这里是 turn 4）。
  // 轮号没动（仍 4）→ 仍投进 turn4 一次（不是投进更新的轮）。
  const y = makeService({ digest: { task: 'deploy config' } })
  y.svc.turnStarted('s', 4)
  const expY = await y.svc.say({ session: 's', text: '继续 deploy', utteranceId: 'u-x1-exp-y', turnBefore: 3 })
  assert.equal(expY.admission.result, 'expired')
  y.scheduled[0]()
  assert.deepEqual(y.agent.calls.map((c) => c.method), ['steer'], '重投时仍停在首次过期看到的 turn4 → 投递一次进 turn4')
  assert.equal(y.agent.calls[0].args[0].content[0].text, '继续 deploy')
  assert.equal(y.svc.stats().expiredRetries, 1)
  assert.equal(y.svc.stats().admitted, 1)

  // 轮号翻过去（4→5）：首次过期看到 turn4，重投时已是 turn5 → 不再投递、result expired、零 agent。
  x.svc.turnStarted('s', 5)
  x.scheduled[0]()
  assert.equal(x.agent.calls.length, 0, '重投时轮已变（4→5），不得把旧轮指令 steer 进 turn5')
  assert.equal(x.svc.stats().expiredRetries, 1)
  assert.equal(x.svc.stats().expired, 2, '首次与重投各报一次 expired')
  assert.equal(x.svc.stats().admitted, 0)
  assert.deepEqual(x.agent.violations, [])
})

test('M-3 X9：workState.idle=true 时 stop 不调 admission/agent（result none/why idle/ack 好，停了），照常发布事件', async () => {
  const { svc, agent, published, scheduled } = makeService({ workState: { workPhase: 'thinking', toolRunning: false, idle: true } })
  svc.turnStarted('s', 1)
  const out = await svc.say({ session: 's', text: '停', utteranceId: 'u-idle-1' })
  assert.equal(out.ok, true)
  assert.deepEqual(out.admission, { result: 'none', action: 'none', why: 'idle' })
  assert.equal(out.ack, '好，停了')
  assert.equal(agent.calls.length, 0, 'idle stop 零 agent 调用')
  assert.deepEqual(published.map((e) => e.type), ['utterance/routed', 'utterance/admitted'])
  assert.equal(published[1].payload.result, 'none')
  assert.equal(published[1].payload.route, 'stop')
  assert.equal(scheduled.length, 0)
  // 不同 utteranceId 的第二个空闲「停」：仍零 agent 调用、同样 none
  const out2 = await svc.say({ session: 's', text: '停', utteranceId: 'u-idle-2' })
  assert.equal(out2.admission.result, 'none')
  assert.equal(out2.admission.why, 'idle')
  assert.equal(agent.calls.length, 0)
  // idle 未设/未知（没收到过 turn 事件）→ 保持旧行为 cancel
  const active = makeService({ workState: { workPhase: 'thinking', toolRunning: false } })
  const r = await active.svc.say({ session: 's', text: '停', utteranceId: 'u-active-unknown' })
  assert.equal(r.admission.result, 'started')
  assert.deepEqual(active.agent.calls.map((c) => c.method), ['cancel'])
})

test('M-2 config：gate.enabled 默认 true、interrupt.bargeCancels 默认 false；字符串布尔归一', () => {
  assert.equal(cfgMod.DEFAULTS.gate.enabled, true)
  assert.equal(cfgMod.DEFAULTS.interrupt.bargeCancels, false)
  const n = cfgMod.normalizeConfig({ gate: { enabled: 'false' }, interrupt: { bargeCancels: 'true' } })
  assert.equal(n.config.gate.enabled, false)
  assert.equal(n.config.interrupt.bargeCancels, true)
})


// ── 2. 路由级（真 apply src/index.js + makeFakeCtx）────────────────────────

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-say-'))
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
  const mod = await import(pathToFileURL(srcIndex).href + '?say=' + (++loadSeq) + '-' + encodeURIComponent(dir))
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

/** 临时改共享（已固化路径的）config.json 的 gate/interrupt 开关；只允许写 tmp 下，结束恢复原内容。 */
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

function readOutbox(dir) {
  const shard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
  try {
    return fs.readFileSync(shard, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch { return [] }
}
function waitTick(ms) { return new Promise((r) => setTimeout(r, ms)) }

test('路由 /voice/say：405/400/503/200；stop→cancel(两参 keepInbox)、work→steer(UserMessage 带 source)、「嗯」→零调用；/interrupt cancel:false 不 cancel', async () => {
  const sid = 's-route'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务：把输出存到 out.txt' }] } },
  ]
  const agent = makeAgent()
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    // 非 POST → 405
    const r405 = await h.call('/__lysmor-companion/voice/say', { method: 'GET' })
    assert.equal(r405.status, 405)
    assert.equal(r405.json.ok, false)
    // 缺 session → 400
    const rNoSid = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { text: '停' } })
    assert.equal(rNoSid.status, 400)
    // 空文本 → 400 E_ASR_EMPTY
    const rEmpty = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '   ' } })
    assert.equal(rEmpty.status, 400)
    assert.equal(rEmpty.json.error, 'E_ASR_EMPTY')
    // 未绑定 → 503 E_NO_BIND
    const rNoBind = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: 's-not-bound', text: '停' } })
    assert.equal(rNoBind.status, 503)
    assert.equal(rNoBind.json.error, 'E_NO_BIND')
    // turn/start 给工作状态记账（也供 currentTurn 过滤 digest）
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    // M2-3 M-3：digest 改由 progressProjector 提供；真实宿主会发 user/message，补发该事件使 goalGist 进入 digest。
    await h.ctx.emit('session/event', sessionObj, events[0])
    // 200：stop → cancel(cause, {keepInbox:true})
    const rStop = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停', utteranceId: 'u-route-stop' } })
    assert.equal(rStop.status, 200, rStop.body)
    assert.equal(rStop.json.ok, true)
    assert.equal(rStop.json.utteranceId, 'u-route-stop')
    assert.equal(rStop.json.route.route, 'stop')
    assert.equal(rStop.json.route.level, 'L3')
    assert.equal(rStop.json.admission.action, 'cancel')
    assert.equal(rStop.json.admission.result, 'started')
    assert.equal(rStop.json.ack, '好，停了')
    assert.deepEqual(agent.calls.map((c) => c.method), ['cancel'])
    assert.deepEqual(agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }], 'cancel 必须两参 keepInbox:true')
    // 200：work → steer 收到带 source 的 UserMessage
    const rWork = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '改成 out.txt', utteranceId: 'u-route-work' } })
    assert.equal(rWork.status, 200, rWork.body)
    assert.equal(rWork.json.ok, true)
    assert.equal(rWork.json.route.route, 'work')
    assert.equal(rWork.json.route.source, 'rule')
    assert.equal(rWork.json.route.level, 'L1')
    assert.equal(rWork.json.admission.action, 'steer')
    assert.equal(rWork.json.admission.result, 'steered')
    assert.equal(rWork.json.ack, '好，记下了')
    assert.deepEqual(agent.calls.map((c) => c.method), ['cancel', 'steer'])
    const msg = agent.calls[1].args[0]
    assert.equal(msg.role, 'user')
    assert.equal(msg.content[0].text, '改成 out.txt')
    assert.deepEqual(msg.source, { kind: 'plugin:dsh-lysmor-companion' })
    assert.notEqual(msg.id, 'u-route-work')
    assert.deepEqual(agent.violations, [])
    // 200：「嗯」→ backchannel 零调用
    const before = agent.calls.length
    const rOh = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '嗯' } })
    assert.equal(rOh.status, 200)
    assert.equal(rOh.json.route.route, 'backchannel')
    assert.equal(rOh.json.admission.action, 'none')
    assert.equal(rOh.json.ack, null)
    assert.equal(agent.calls.length, before, 'backchannel 必须零 agent 调用')
    // /interrupt cancel:false：只记 played_ms/清未播，不 cancel
    const i1 = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: sid, played_ms: 500, cancel: false } })
    assert.equal(i1.status, 200)
    assert.equal(i1.json.played_ms, 500)
    assert.equal(i1.json.cancelled, false)
    assert.equal(agent.calls.filter((c) => c.method === 'cancel').length, 1, 'cancel:false 不得调 agent.cancel')
    // /interrupt 默认新语义（interrupt.bargeCancels 默认 false）：无 cancel 字段也不再 cancel W
    const i2 = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: sid, played_ms: 600 } })
    assert.equal(i2.status, 200)
    assert.equal(i2.json.cancelled, false, '默认 bargeCancels=false：不显式 cancel 就不调 agent.cancel')
    assert.equal(agent.calls.filter((c) => c.method === 'cancel').length, 1, '默认路径零新增 cancel')
    // 显式 cancel:true 仍能 cancel（两参 keepInbox）
    const i3 = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: sid, played_ms: 700, cancel: true } })
    assert.equal(i3.status, 200)
    assert.equal(i3.json.cancelled, true)
    assert.equal(agent.calls.filter((c) => c.method === 'cancel').length, 2, '显式 cancel:true 必须 cancel')
    assert.equal(agent.calls[agent.calls.length - 1].args.length, 2, 'cancel 两参')
    assert.deepEqual(agent.calls[agent.calls.length - 1].args, [{ kind: 'user' }, { keepInbox: true }])
    assert.deepEqual(agent.violations, [])
  } finally { env.cleanup() }
})

test('中止轮写回：turn/end(aborted) 补写 outbox source=stop；重复 turn/end 与 turn-stopping 已写过的 turn 均不双写', async () => {
  const sid = 's-abort'
  const events = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '中止轮用户' }] } },
    { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '中止轮助手' }] } } },
  ]
  const sessionObj = { id: sid, ownEvents: () => events }
  const agent = makeAgent({ inbox: { nextStep: 0, nextTurn: 0 } })
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h, dir } = env
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', sessionObj, events[0])
    await h.ctx.emit('session/event', sessionObj, events[1])
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    await waitTick(30)
    let recs = readOutbox(dir).filter((r) => r.sid === sid && r.turn === 1)
    assert.equal(recs.length, 1, '中止轮必须补写一条：' + JSON.stringify(readOutbox(dir)))
    assert.equal(recs[0].source, 'stop', '中止写回 source=stop')
    assert.equal(recs[0].user, '中止轮用户')
    assert.equal(recs[0].assistant, '中止轮助手')
    // 同一个 turn/end 再发一次 → 不双写
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    await waitTick(40)
    recs = readOutbox(dir).filter((r) => r.sid === sid && r.turn === 1)
    assert.equal(recs.length, 1, '重复 turn/end 不得双写')
    // turn-stopping 已写过的 turn → 再 aborted 不双写
    events.push(
      { type: 'user/message', data: { turn: 2, role: 'user', content: [{ type: 'text', text: '正常轮用户' }] } },
      { type: 'assistant/message', data: { turn: 2, message: { role: 'assistant', content: [{ type: 'text', text: '正常轮助手' }] } } },
    )
    await h.ctx.emit('agent/turn-stopping', { agent, turn: 2 })
    await waitTick(20)
    let recs2 = readOutbox(dir).filter((r) => r.sid === sid && r.turn === 2)
    assert.equal(recs2.length, 1, 'turn-stopping 正常写回一条')
    assert.equal(recs2[0].source, 'text')
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } })
    await waitTick(40)
    recs2 = readOutbox(dir).filter((r) => r.sid === sid && r.turn === 2)
    assert.equal(recs2.length, 1, 'turn-stopping 已写过的 turn 不得被 aborted 双写')
    assert.equal(recs2[0].source, 'text')
  } finally { env.cleanup() }
})

test('滞留补唤醒：inbox={nextStep:1} 的 turn/end aborted → followup(REWAKE_MESSAGE) 一次；inbox 空不调；形状不符跳过并计数', async () => {
  const sid = 's-wake-rt'
  const sessionObj = { id: sid, ownEvents: () => [] }
  // 宿主真值：ReactLoopInbox.nextStep/nextTurn 是数组（inbox.ts:149/154），不是数字
  const agent = makeAgent({ inbox: { nextStep: [{ id: 'queued-1', role: 'user' }], nextTurn: [] } })
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    const seam = h.ctx.__lysmorTest
    assert.ok(seam && seam.sayService && seam.sayDiag, '测试缝应暴露 sayService / sayDiag')
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 5, reason: { kind: 'aborted' } } })
    await waitTick(20)
    const follows = agent.calls.filter((c) => c.method === 'followup')
    assert.equal(follows.length, 1, '滞留指令必须补一次 followup 唤醒')
    const msg = follows[0].args[0]
    assert.equal(msg.content[0].text, REWAKE_MESSAGE)
    assert.deepEqual(msg.source, { kind: 'plugin:dsh-lysmor-companion' })
    assert.equal(msg.role, 'user')
    assert.ok(typeof msg.id === 'string' && msg.id.length > 0)
    assert.equal(seam.sayDiag.afterStopCalled, 1)
    // 同 turn/end 再发一次 → 不重复补唤醒
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 5, reason: { kind: 'aborted' } } })
    await waitTick(20)
    assert.equal(agent.calls.filter((c) => c.method === 'followup').length, 1, '同一 turn/end 只补一次')
    // inbox 空（形状可用）→ 调 afterStop 但不 followup
    agent.inbox = { nextStep: 0, nextTurn: 0 }
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 6, reason: { kind: 'aborted' } } })
    await waitTick(20)
    assert.equal(agent.calls.filter((c) => c.method === 'followup').length, 1, '空 inbox 不得补唤醒')
    assert.equal(seam.sayDiag.afterStopCalled, 2)
    // inbox 形状不符 → 跳过并计数，不猜
    agent.inbox = {}
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 7, reason: { kind: 'aborted' } } })
    await waitTick(20)
    assert.equal(agent.calls.filter((c) => c.method === 'followup').length, 1, '形状不符不得猜字段')
    assert.equal(seam.sayDiag.afterStopCalled, 2)
    assert.ok(seam.sayDiag.afterStopSkipped >= 1, '形状不符必须计数')
    assert.deepEqual(agent.violations, [])
  } finally { env.cleanup() }
})

+test('M-1 路由：body.turnBefore 有限数字透传 → expired；非数字忽略；不传 turnBefore 保持 steered', async () => {
  const sid = 's-x1-route'
  const events = [{ type: 'user/message', data: { turn: 4, role: 'user', content: [{ type: 'text', text: 'deploy config 任务' }] } }]
  const agent = makeAgent({ inbox: { nextStep: [], nextTurn: [] } })
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 4 } })
    const exp = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy', utteranceId: 'u-x1-route-exp', turnBefore: 3 } })
    assert.equal(exp.status, 200, exp.body)
    assert.equal(exp.json.ok, true)
    assert.equal(exp.json.admission.result, 'expired')
    assert.equal(exp.json.admission.expectedTurn, 3)
    assert.equal(agent.calls.length, 0, 'expired 路由不得调用 agent')
    // 非数字 turnBefore（字符串）不应被透传：expectedTurn 回落当前轮 4 → steered
    const str = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 deploy', utteranceId: 'u-x1-route-str', turnBefore: '3' } })
    assert.equal(str.status, 200, str.body)
    assert.equal(str.json.admission.result, 'steered')
    assert.equal(str.json.admission.expectedTurn, 4)
    assert.deepEqual(agent.calls.map((c) => c.method), ['steer'])
  } finally { env.cleanup() }
})

test('M-2 gate.enabled=false：/voice/say → 409 GATE_DISABLED，不调 say/gate/admission/agent', async () => {
  const sid = 's-gate-off'
  const agent = makeAgent({ inbox: { nextStep: [], nextTurn: [] } })
  agent.session = { id: sid, ownEvents: () => [] }
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    const seam = h.ctx.__lysmorTest
    let sayCalls = 0
    const orig = seam.sayService.say
    seam.sayService.say = async function (...args) { sayCalls += 1; return orig.apply(this, args) }
    const res = await withSharedConfig({ gate: { enabled: false } }, () => h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停', utteranceId: 'u-gate-off' } }))
    assert.equal(res.status, 409, res.body)
    assert.deepEqual(res.json, { ok: false, code: 'GATE_DISABLED', error: 'gate disabled' })
    assert.equal(sayCalls, 0, 'gate 关闭不得调用 say/gate/admission')
    assert.equal(agent.calls.length, 0)
  } finally { env.cleanup() }
})

test('M-2 interrupt.bargeCancels=true：无 cancel 字段恢复 cancel(cause,{keepInbox:true})；显式 cancel:false 仍优先', async () => {
  const sid = 's-barge-cfg'
  const agent = makeAgent({ inbox: { nextStep: [], nextTurn: [] } })
  agent.session = { id: sid, ownEvents: () => [] }
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    const out = await withSharedConfig({ interrupt: { bargeCancels: true } }, async () => {
      const r1 = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: sid, played_ms: 400 } })
      const r2 = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: sid, played_ms: 450, cancel: false } })
      return { r1, r2 }
    })
    assert.equal(out.r1.status, 200)
    assert.equal(out.r1.json.cancelled, true, '配置 bargeCancels:true 时无 cancel 字段的旧调用恢复 cancel')
    assert.deepEqual(agent.calls.map((c) => c.method), ['cancel'])
    assert.equal(agent.calls[0].args.length, 2, 'cancel 两参')
    assert.deepEqual(agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }])
    assert.equal(out.r2.status, 200)
    assert.equal(out.r2.json.cancelled, false, '显式 cancel:false 优先于配置')
    assert.equal(agent.calls.filter((c) => c.method === 'cancel').length, 1, '显式 cancel:false 不得 cancel')
    assert.deepEqual(agent.violations, [])
  } finally { env.cleanup() }
})

test('M-3 X9 路由：turn/end(completed) 后 idle 的「停」零 cancel（none/好，停了）；再发仍零；turn/start 后恢复 cancel 一次', async () => {
  const sid = 's-idle-rt'
  const events = [{ type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '任务 out.txt' }] } }]
  const agent = makeAgent({ inbox: { nextStep: [], nextTurn: [] } })
  const sessionObj = { id: sid, ownEvents: () => events }
  agent.session = sessionObj
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    // 未见过事件时 idle 未知 → 保持旧行为（但这里先完成一轮）
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    const r1 = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停', utteranceId: 'u-idle-1' } })
    assert.equal(r1.status, 200, r1.body)
    assert.equal(r1.json.ok, true)
    assert.equal(r1.json.admission.result, 'none')
    assert.equal(r1.json.admission.action, 'none')
    assert.equal(r1.json.admission.why, 'idle')
    assert.equal(r1.json.ack, '好，停了')
    assert.equal(agent.calls.length, 0, 'idle 停零 agent 调用')
    const r2 = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停', utteranceId: 'u-idle-2' } })
    assert.equal(r2.status, 200, r2.body)
    assert.equal(r2.json.admission.result, 'none')
    assert.equal(agent.calls.length, 0, '不同 utteranceId 的第二次空闲停仍零调用')
    // 新 turn/start 后不再是 idle → 正常 cancel 一次
    await h.ctx.emit('session/event', sessionObj, { type: 'turn/start', data: { turn: 2 } })
    const r3 = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停', utteranceId: 'u-active-1' } })
    assert.equal(r3.status, 200, r3.body)
    assert.equal(r3.json.admission.result, 'started')
    assert.equal(r3.json.admission.action, 'cancel')
    assert.deepEqual(agent.calls.map((c) => c.method), ['cancel'])
    assert.deepEqual(agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }])
    assert.deepEqual(agent.violations, [])
  } finally { env.cleanup() }
})


// ── 3. 客户端静态断言 ───────────────────────────────────────────────────────

test('客户端：deliverText 只走 /voice/say（成功 markMsg ack）、失败只提示不回退 composer；barge commit 带 cancel:false', () => {
  const src = fs.readFileSync(srcClient, 'utf8')
  assert.ok(src.includes("say: '/__lysmor-companion/voice/say'"), 'API 表必须有 say 路由')
  const i0 = src.indexOf('function deliverText(text) {')
  const i1 = src.indexOf('// ---- 录音', i0)
  assert.ok(i0 >= 0 && i1 > i0, '必须找到 deliverText 区段')
  const deliver = src.slice(i0, i1)
  assert.ok(deliver.includes('/voice/say'), 'deliverText 必须先走 /voice/say')
  assert.equal(deliver.includes('stepDelivery'), false, '按会话语音发消息的 stepDelivery 回退必须清除')
  assert.equal(deliver.includes('inputActions'), false, '不得触碰当前会话输入框')
  assert.ok(deliver.includes('d.ack'), '成功应使用回执 ack 更新提示')
  assert.ok(!deliver.includes('setDraft'), '任何路径都不得写当前会话草稿')
  // barge commit：切片 startVad..endCall；非注释代码行里不得出现无 cancel:false 的 reportInterrupt(sid, ms)
  const v0 = src.indexOf('function startVad(callKind) {')
  const v1 = src.indexOf('function endCall() {', v0)
  const vad = src.slice(v0, v1)
  assert.ok(vad.includes('reportInterrupt(sid, ms, { cancel: true })'), '全局通话 barge commit 必须带 cancel:true 真正取消服务端 turn')
  const codeCalls = vad.split('\n').map((l) => l.trim()).filter((l) => /^reportInterrupt\(sid, ms\)/.test(l))
  assert.deepEqual(codeCalls, [], 'code 中不得残留无 cancel 参数的 reportInterrupt(sid, ms) 调用')
  // reportInterrupt 实现必须把 cancel:true 放进请求体（真实取消服务端 turn）
  const rf0 = src.indexOf('function reportInterrupt(sid, ms, opts) {')
  const rf1 = src.indexOf('// 打断：播放中用户点击或按键', rf0)
  const rf = src.slice(rf0, rf1)
  assert.ok(rf.includes('opts.cancel === true') && rf.includes('body.cancel = true'), 'reportInterrupt 必须透传 cancel:true')
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
