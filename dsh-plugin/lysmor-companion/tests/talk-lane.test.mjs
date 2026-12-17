import test from 'node:test'
import assert from 'node:assert/strict'
import { CARRIERS, TALK_CONTRACT, probeCarriers, decideLane, createTalkLane } from '../src/turn/lane.js'
import { charLength } from '../src/context/budget.js'

function makeAdapter (overrides = {}) {
  const sessions = new Map()
  const calls = { fork: [], create: [], subagent: [], restrict: [], dispose: [], send: [], reinject: [] }
  let seq = 0
  const make = (args, kind) => {
    const id = 't' + (++seq)
    const session = { id, origin: args.origin, meta: args.meta, parentSession: args.parentSession }
    sessions.set(id, session)
    return { id, origin: 'side', meta: args.meta, parentSession: args.parentSession }
  }
  const adapter = {
    calls,
    sessions,
    forkSide (args) { calls.fork.push(args); return make(args, 'fork') },
    createSession (args) { calls.create.push(args); return make(args, 'create') },
    subagentCreate (args) { calls.subagent.push(args); return make(args, 'subagent') },
    restrictTools (id, allow) { calls.restrict.push([id, allow]); return true },
    listSessions () { return [] },
    searchSessions () { return [] },
    exists (id) { return sessions.has(id) },
    dispose (id) { calls.dispose.push(id); sessions.delete(id); return true },
    sendTalk (id, payload) { calls.send.push([id, payload]); return { text: '好的', latencyMs: 12, firstAudioMs: 8 } },
    toolCallCount () { return 0 },
    reinject (id, payload) { calls.reinject.push([id, payload]); return true },
    ...overrides,
  }
  return adapter
}

function readyAdapter (overrides = {}) {
  return makeAdapter({ probe: () => true, ...overrides })
}

function config (overrides = {}) {
  return { talk: { enabled: true, carrier: 'probe', maxTokens: 160, firstAudioBudgetMs: 1200, ...overrides } }
}

function makeLane (adapter, extra = {}) {
  const events = []
  const mapping = new Map()
  let persisted = 0
  const lane = createTalkLane({
    adapter,
    config: config(),
    mappingStore: mapping,
    emit: (name, payload) => events.push({ name, payload }),
    persist: () => { persisted++ },
    now: () => 1000,
    ...extra,
  })
  return { lane, events, mapping, persisted: () => persisted }
}

// ---------- 契约与常量 ----------

test('TALK_CONTRACT ≤200 字且包含通话线四不做', () => {
  assert.ok(charLength(TALK_CONTRACT) <= 200)
  assert.ok(TALK_CONTRACT.includes('通话旁路线'))
  assert.ok(TALK_CONTRACT.includes('简短'))
  assert.ok(TALK_CONTRACT.includes('不调用工具'))
  assert.ok(TALK_CONTRACT.includes('不读写记忆或文件'))
  assert.ok(TALK_CONTRACT.includes('不引用工具参数或结果'))
  assert.ok(TALK_CONTRACT.includes('不声称已完成任何动作'))
  assert.ok(TALK_CONTRACT.includes('不知道就说不知道'))
  assert.deepEqual(CARRIERS, ['O1', 'O2', 'O3', 'O4'])
  assert.equal(Object.isFrozen(CARRIERS), true)
})

// ---------- probeCarriers ----------

test('probeCarriers：O1 全通过且 checks 5 项存在', () => {
  const adapter = makeAdapter()
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O1')
  assert.equal(r.fallback, false)
  assert.equal(r.checks.length, 5)
  assert.deepEqual(r.checks.map((c) => c.id), ['capability', 'isolation', 'restrict', 'lifecycle', 'writebackExempt'])
  assert.ok(r.checks.every((c) => c.ok === true))
  assert.equal(adapter.calls.fork.length, 1)
  assert.deepEqual(adapter.calls.restrict[0][1], [])
  assert.equal(adapter.sessions.size, 0)
})

test('probeCarriers：O1 fork 抛错 → O2 通过', () => {
  const adapter = makeAdapter({ forkSide: () => { throw new Error('fork unavailable') } })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O2')
  assert.equal(r.fallback, false)
  assert.equal(r.checks.length, 5)
  assert.ok(r.checks.every((c) => c.ok === true))
  assert.ok(r.reasons.some((x) => x.includes('O1') && x.includes('fork unavailable')))
})

test('probeCarriers：O1 isolation 失败 → O2 通过', () => {
  const adapter = makeAdapter({
    forkSide (args) {
      adapter.calls.fork.push(args)
      const id = 'leaked-talk'
      adapter.sessions.set(id, { id, origin: 'side', meta: args.meta })
      return { id, origin: 'side', meta: args.meta }
    },
    listSessions () { return [{ id: 'leaked-talk' }] },
  })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O2')
  assert.equal(r.fallback, false)
  assert.ok(r.reasons.some((x) => x.includes('O1.isolation')))
})

test('probeCarriers：O1/O2 失败 → O3（五项全过，含 isolation/lifecycle）', () => {
  const adapter = makeAdapter({
    forkSide: undefined,
    createSession: undefined,
  })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O3')
  assert.equal(r.fallback, false)
  assert.equal(r.checks.length, 5)
  const cap = r.checks.find((c) => c.id === 'capability')
  const restrict = r.checks.find((c) => c.id === 'restrict')
  assert.equal(cap.ok, true)
  assert.equal(restrict.ok, true)
  assert.ok(r.reasons.some((x) => x.includes('O1')))
  assert.ok(r.reasons.some((x) => x.includes('O2')))
})

test('probeCarriers：全失败 → O4 fallback，reasons 含失败原因，5 项仍在', () => {
  const bad = () => { throw new Error('no host ability') }
  const adapter = makeAdapter({
    forkSide: bad,
    createSession: bad,
    subagentCreate: bad,
    restrictTools: bad,
    exists: bad,
    dispose: bad,
  })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O4')
  assert.equal(r.fallback, true)
  assert.equal(r.checks.length, 5)
  assert.ok(r.reasons.length > 0)
  assert.ok(r.reasons.some((x) => x.includes('no host ability')))
})

test('probeCarriers：adapter.probe({kind}) 可直接给出布尔/对象结果，且不抛错', () => {
  const good = probeCarriers({
    probe ({ kind }) {
      if (kind === 'isolation') return { ok: true, detail: 'hidden' }
      return true
    },
  })
  assert.equal(good.carrier, 'O1')
  assert.equal(good.checks.length, 5)
  assert.ok(good.checks.every((c) => c.ok))

  const o2 = probeCarriers({
    probe ({ kind, carrier }) {
      if (carrier === 'O1' && kind === 'capability') return false
      if (carrier === 'O1' && kind === 'isolation') return false
      return { ok: true }
    },
  })
  assert.equal(o2.carrier, 'O2')

  const throwing = probeCarriers({ probe: () => { throw new Error('probe boom') } })
  assert.equal(throwing.carrier, 'O4')
  assert.equal(throwing.fallback, true)
  assert.equal(throwing.checks.length, 5)
  assert.ok(throwing.reasons.some((x) => x.includes('probe boom')))
})

test('probeCarriers：坏输入不抛', () => {
  for (const input of [null, undefined, {}, 1, 'x']) {
    const r = probeCarriers(input)
    assert.equal(r.carrier, 'O4')
    assert.equal(r.fallback, true)
    assert.equal(r.checks.length, 5)
  }
})

// ---------- decideLane ----------

test('decideLane 矩阵：talk/talk-disabled/O4/长工具/短工具/无工具/其它路由', () => {
  assert.deepEqual(decideLane({ route: 'talk', talkEnabled: true, carrier: 'O1' }), { lane: 'T', answerBy: 'T', reason: 'talk' })
  assert.deepEqual(decideLane({ route: 'talk', talkEnabled: true, carrier: 'O2' }), { lane: 'T', answerBy: 'T', reason: 'talk' })
  assert.equal(decideLane({ route: 'talk', talkEnabled: false, carrier: 'O1' }).lane, 'W')
  assert.equal(decideLane({ route: 'talk', talkEnabled: false, carrier: 'O1' }).answerBy, 'W')
  assert.equal(decideLane({ route: 'talk', talkEnabled: true, carrier: 'O4' }).lane, 'W')
  assert.equal(decideLane({ route: 'talk', talkEnabled: true, carrier: 'O4' }).answerBy, 'W')

  assert.deepEqual(
    decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 5000, talkEnabled: true, carrier: 'O1' }),
    { lane: 'W', answerBy: 'T', reason: 'long-tool' },
  )
  assert.deepEqual(
    decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 5001, talkEnabled: true, carrier: 'O3' }),
    { lane: 'W', answerBy: 'T', reason: 'long-tool' },
  )
  assert.equal(decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 5000, talkEnabled: true, carrier: 'O1', longToolMs: 6000 }).answerBy, 'W')
  assert.equal(decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 100, talkEnabled: true, carrier: 'O1' }).answerBy, 'W')
  assert.equal(decideLane({ route: 'work', toolRunning: false, toolElapsedMs: 99999, talkEnabled: true, carrier: 'O1' }).answerBy, 'W')
  assert.equal(decideLane({ route: 'work', talkEnabled: true, carrier: 'O1' }).answerBy, 'W')
  assert.equal(decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: false, carrier: 'O1' }).answerBy, 'W')
  assert.equal(decideLane({ route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: true, carrier: 'O4' }).answerBy, 'W')

  for (const route of ['stop', 'note', 'newtask', 'backchannel', 'weird']) {
    const r = decideLane({ route, talkEnabled: true, carrier: 'O1', toolRunning: true, toolElapsedMs: 99999 })
    assert.equal(r.lane, 'W')
    assert.equal(r.answerBy, 'W')
  }
  assert.equal(decideLane(null).lane, 'W')
})

// ---------- createTalkLane ----------

test('enabled 非严格 true 不创建任何会话，也不探针', () => {
  const adapter = makeAdapter()
  const { lane, events, mapping, persisted } = makeLane(adapter, { config: { talk: { enabled: 1 } } })
  const r = lane.ensure({ session: 'w1' })
  assert.deepEqual(r, { ok: false, enabled: false, carrier: 'O4', reason: 'disabled' })
  assert.equal(adapter.calls.fork.length, 0)
  assert.equal(mapping.size, 0)
  assert.equal(events.length, 0)
  assert.equal(persisted(), 0)
  assert.equal(lane.stats().probes, 0)
  assert.equal(lane.stats().created, 0)
})

test('ensure 创建 T：restrictTools(id, [])、保存映射、persist、事件与 stats', () => {
  const adapter = readyAdapter()
  const { lane, events, mapping, persisted } = makeLane(adapter)
  const r = lane.ensure({ session: 'w1' })
  assert.equal(r.ok, true)
  assert.equal(r.carrier, 'O1')
  assert.equal(r.reused, false)
  const talkId = r.talkSessionId
  assert.ok(talkId)
  assert.equal(mapping.get('w1'), talkId)
  assert.equal(persisted(), 1)
  assert.equal(adapter.calls.restrict.length, 1)
  assert.equal(adapter.calls.restrict[0][0], talkId)
  assert.deepEqual(adapter.calls.restrict[0][1], [])
  assert.equal(adapter.calls.fork.length, 1)
  const args = adapter.calls.fork[0]
  assert.equal(args.parentSession, 'w1')
  assert.equal(args.origin, 'side')
  assert.deepEqual(args.meta, { parentSession: 'w1', probe: true })
  assert.equal(lane.isTalk(talkId), true)
  assert.equal(lane.isTalk('w1'), false)
  assert.equal(lane.talkSessionFor('w1'), talkId)
  assert.ok(events.some((e) => e.name === 'talk/created' && e.payload.talkSessionId === talkId && e.payload.session === 'w1' && e.payload.carrier === 'O1'))
  const s = lane.stats()
  assert.equal(s.probes, 1)
  assert.equal(s.created, 1)
  assert.equal(s.reused, 0)
  assert.equal(s.probesFailed, 0)
})

test('第二次 ensure 幂等复用：created 1 / reused 1 / 不再创建', () => {
  const adapter = readyAdapter()
  const { lane, persisted } = makeLane(adapter)
  const a = lane.ensure({ session: 'w1' })
  const b = lane.ensure({ session: 'w1' })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(b.reused, true)
  assert.equal(b.talkSessionId, a.talkSessionId)
  assert.equal(adapter.calls.fork.length, 1)
  assert.equal(persisted(), 1)
  assert.equal(lane.stats().created, 1)
  assert.equal(lane.stats().reused, 1)
  assert.equal(lane.stats().probes, 1)
})

test('热重载：新 lane 实例 + 同一 mappingStore + exists 为真 → 复用旧 T 不创建', () => {
  const adapter = readyAdapter()
  const mapping = new Map()
  const events1 = []
  const lane1 = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (n, p) => events1.push({ n, p }) })
  const first = lane1.ensure({ session: 'w1' })
  assert.equal(first.ok, true)
  const events2 = []
  const lane2 = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (n, p) => events2.push({ n, p }) })
  const second = lane2.ensure({ session: 'w1' })
  assert.equal(second.ok, true)
  assert.equal(second.reused, true)
  assert.equal(second.talkSessionId, first.talkSessionId)
  assert.equal(adapter.calls.fork.length, 1)
  assert.equal(lane2.stats().created, 0)
  assert.equal(lane2.stats().reused, 1)
  assert.equal(lane2.talkSessionFor('w1'), first.talkSessionId)
  assert.equal(lane2.isTalk(first.talkSessionId), true)
  assert.equal(events2.filter((e) => e.n === 'talk/created').length, 0)
})

test('反查：adapter.listAllTalkIds 有旧 T 且存在 → 不新建第二个 T', () => {
  const adapter = readyAdapter({
    listAllTalkIds () { return [{ id: 'old-talk', parentSession: 'w1' }] },
    exists (id) { return id === 'old-talk' || this.sessions.has(id) },
  })
  const mapping = new Map()
  const lane = createTalkLane({ adapter, config: config(), mappingStore: mapping })
  const r = lane.ensure({ session: 'w1' })
  assert.equal(r.ok, true)
  assert.equal(r.reused, true)
  assert.equal(r.talkSessionId, 'old-talk')
  assert.equal(adapter.calls.fork.length, 0)
  assert.equal(mapping.get('w1'), 'old-talk')
  assert.equal(lane.stats().created, 0)
  assert.equal(lane.stats().reused, 1)
})

test('O4：ensure ok:false、emit talk/probe-failed 带 reasons 不含正文', () => {
  const bad = () => { throw new Error('没有宿主能力') }
  const adapter = makeAdapter({ forkSide: bad, createSession: bad, subagentCreate: bad, restrictTools: bad })
  const { lane, events } = makeLane(adapter)
  const r = lane.ensure({ session: 'w1' })
  assert.equal(r.ok, false)
  assert.equal(r.carrier, 'O4')
  assert.equal(r.fallback, true)
  assert.ok(Array.isArray(r.reasons) && r.reasons.length > 0)
  const failed = events.filter((e) => e.name === 'talk/probe-failed')
  assert.equal(failed.length, 1)
  assert.ok(Array.isArray(failed[0].payload.reasons))
  assert.ok(failed[0].payload.reasons.some((x) => x.includes('没有宿主能力')))
  assert.equal(lane.stats().probes, 1)
  assert.equal(lane.stats().probesFailed, 1)
  assert.equal(lane.stats().created, 0)
  const ask = lane.ask({ session: 'w1', text: '在吗' })
  assert.equal(typeof ask.then, 'function')
  return ask.then((res) => {
    assert.equal(res.ok, false)
    assert.equal(res.degraded, undefined)
  })
})

test('ask：组装四段上下文 ≤1400、窗口只留最近 6 条、契约在、sendTalk 参数正确', async () => {
  const adapter = readyAdapter()
  const { lane, events } = makeLane(adapter, {
    config: config({ maxTokens: 99, firstAudioBudgetMs: 777 }),
  })
  const ensured = lane.ensure({ session: 'w1' })
  const digest = { task: '整理周报', step: '检索资料', elapsed: '3s', last: '刚读完一半' }
  const digestCopy = { ...digest }
  const window = []
  for (let i = 1; i <= 8; i++) window.push({ role: i % 2 ? '用户' : '助手', text: '窗口消息' + i })
  const windowCopy = window.map((x) => ({ ...x }))
  const res = await lane.ask({
    session: 'w1',
    text: '你还好吗',
    digest,
    window,
    persona: '她叫小森，说话温柔。',
  })
  assert.deepEqual(digest, digestCopy)
  assert.deepEqual(window, windowCopy)
  assert.equal(res.ok, true)
  assert.equal(res.text, '好的')
  assert.equal(res.latencyMs, 12)
  assert.equal(res.firstAudioMs, 8)
  assert.equal(adapter.calls.send.length, 1)
  const [talkId, payload] = adapter.calls.send[0]
  assert.equal(talkId, ensured.talkSessionId)
  assert.equal(payload.text, '你还好吗')
  assert.equal(payload.maxTokens, 99)
  assert.equal(payload.budgetMs, 777)
  assert.ok(payload.system.includes('她叫小森'))
  assert.ok(payload.system.includes(TALK_CONTRACT))
  assert.ok(payload.system.includes('整理周报'))
  assert.ok(payload.system.includes('检索资料'))
  assert.ok(payload.system.includes('刚读完一半'))
  assert.ok(payload.system.includes('【人格】'))
  assert.ok(payload.system.includes('【通话契约】'))
  assert.ok(payload.system.includes('【工作摘要】'))
  assert.ok(payload.system.includes('【对话窗】'))
  assert.ok(payload.system.includes('窗口消息3'))
  assert.ok(payload.system.includes('窗口消息8'))
  assert.ok(!payload.system.includes('窗口消息1'))
  assert.ok(!payload.system.includes('窗口消息2'))
  assert.ok(charLength(payload.system) <= 1400)
  const replyEvent = events.find((e) => e.name === 'talk/reply')
  assert.deepEqual(replyEvent.payload, { session: 'w1', ok: true, chars: 2 })
  assert.ok(!JSON.stringify(events).includes('你还好吗'))
  assert.ok(!JSON.stringify(events).includes('好的'))
  const stats = lane.stats()
  assert.equal(stats.asks, 1)
  assert.deepEqual(stats.firstAudioSamples, [8])
  assert.equal(stats.lastLatencyMs, 12)
})

test('ask：超长四段被预算裁剪到 ≤1400；window 字符串与 digest 字符串也支持', async () => {
  const adapter = readyAdapter()
  const { lane } = makeLane(adapter)
  const r = await lane.ask({
    session: 'w1',
    text: '嗨',
    persona: '人'.repeat(4000),
    digest: '摘'.repeat(2000),
    window: Array.from({ length: 6 }, () => ({ role: '用户', text: '窗'.repeat(500) })),
  })
  assert.equal(r.ok, true)
  const payload = adapter.calls.send[0][1]
  assert.ok(charLength(payload.system) <= 1400)

  await lane.ask({ session: 'w1', text: '再问', persona: '她', digest: '字符串摘要', window: '字符串窗口' })
  const p2 = adapter.calls.send[1][1]
  assert.ok(p2.system.includes('字符串摘要'))
  assert.ok(p2.system.includes('字符串窗口'))
  assert.ok(charLength(p2.system) <= 1400)
})

test('ask：空文本 → empty / degraded，stats.emptyReplies 计数', async () => {
  const adapter = readyAdapter({ sendTalk: () => ({ text: '   ', latencyMs: 3 }) })
  const { lane, events } = makeLane(adapter)
  await lane.ensure({ session: 'w1' })
  const r = await lane.ask({ session: 'w1', text: '喂' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'empty')
  assert.equal(r.degraded, true)
  assert.equal(lane.stats().emptyReplies, 1)
  assert.equal(events.filter((e) => e.name === 'talk/reply').length, 1)
  assert.equal(events.find((e) => e.name === 'talk/reply').payload.ok, false)
})

test('ask：超时（永不 resolve 的 Promise 被 budget 截断）→ timeout / degraded', async () => {
  const adapter = readyAdapter({ sendTalk: () => new Promise(() => {}) })
  const { lane } = makeLane(adapter, { config: config({ firstAudioBudgetMs: 25 }) })
  await lane.ensure({ session: 'w1' })
  const started = Date.now()
  const r = await lane.ask({ session: 'w1', text: '喂' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'timeout')
  assert.equal(r.degraded, true)
  assert.ok(Date.now() - started < 1000)
})

test('ask：发送抛错/Promise reject → error / degraded，不抛', async () => {
  const adapter = readyAdapter({ sendTalk: () => { throw new Error('boom') } })
  const { lane } = makeLane(adapter)
  await lane.ensure({ session: 'w1' })
  const r = await lane.ask({ session: 'w1', text: '喂' })
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'error')
  assert.equal(r.degraded, true)

  const adapter2 = readyAdapter({ sendTalk: async () => { throw new Error('later boom') } })
  const lane2 = createTalkLane({ adapter: adapter2, config: config(), mappingStore: new Map() })
  await lane2.ensure({ session: 'w2' })
  const r2 = await lane2.ask({ session: 'w2', text: '喂' })
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'error')
  assert.equal(r2.degraded, true)
})

test('ask：负控 toolCalls>0 或 toolCallCount>0 → tool-violation，不返回正文', async () => {
  const adapter = readyAdapter({ sendTalk: () => ({ text: '我用了工具', toolCalls: 1, latencyMs: 5 }) })
  const { lane, events } = makeLane(adapter)
  await lane.ensure({ session: 'w1' })
  const r = await lane.ask({ session: 'w1', text: '帮我查' })
  assert.deepEqual(r, { ok: false, reason: 'tool-violation' })
  assert.equal(lane.stats().toolViolations, 1)
  assert.ok(!JSON.stringify(events).includes('我用了工具'))

  const adapter2 = readyAdapter({ toolCallCount: () => 2 })
  const lane2 = createTalkLane({ adapter: adapter2, config: config(), mappingStore: new Map() })
  await lane2.ensure({ session: 'w2' })
  const r2 = await lane2.ask({ session: 'w2', text: '帮我查' })
  assert.deepEqual(r2, { ok: false, reason: 'tool-violation' })
  assert.equal(lane2.stats().toolViolations, 1)
})

test('hangup：dispose 调用、映射清除、之后 ask 拒绝 hungup、isTalk false', async () => {
  const adapter = readyAdapter()
  const { lane, events, mapping, persisted } = makeLane(adapter)
  const ensured = lane.ensure({ session: 'w1' })
  const talkId = ensured.talkSessionId
  const r = lane.hangup('w1')
  assert.equal(r.ok, true)
  assert.equal(r.disposed, true)
  assert.deepEqual(adapter.calls.dispose, [talkId])
  assert.equal(mapping.has('w1'), false)
  assert.equal(mapping.get('w1'), undefined)
  assert.equal(persisted(), 2)
  assert.equal(lane.isTalk(talkId), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  assert.ok(events.some((e) => e.name === 'talk/hangup' && e.payload.session === 'w1'))
  const beforeSend = adapter.calls.send.length
  const after = await lane.ask({ session: 'w1', text: '还在吗' })
  assert.equal(after.ok, false)
  assert.equal(after.reason, 'hungup')
  assert.equal(adapter.calls.send.length, beforeSend)
  assert.equal(lane.stats().hangup, 1)
})

test('hangup：dispose 抛错仍继续清理并返回 disposed:false', async () => {
  const adapter = readyAdapter({ dispose: () => { throw new Error('dispose boom') } })
  const { lane, mapping } = makeLane(adapter)
  const ensured = lane.ensure({ session: 'w1' })
  const r = lane.hangup('w1')
  assert.equal(r.ok, true)
  assert.equal(r.disposed, false)
  assert.equal(mapping.has('w1'), false)
  assert.equal(lane.isTalk(ensured.talkSessionId), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  const after = await lane.ask({ session: 'w1', text: '还在吗' })
  assert.equal(after.reason, 'hungup')
})

test('onStep：每步重建契约；compacted 调 reinject 并计数；无 reinject 不抛', () => {
  const adapter = readyAdapter()
  const { lane } = makeLane(adapter)
  const ensured = lane.ensure({ session: 'w1' })
  const step1 = lane.onStep({ session: 'w1', compacted: false })
  assert.equal(step1.contract, TALK_CONTRACT)
  assert.equal(step1.chars, charLength(TALK_CONTRACT))
  assert.equal(step1.reinjected, false)
  assert.equal(adapter.calls.reinject.length, 0)
  const step2 = lane.onStep({ session: 'w1', compacted: true })
  assert.equal(step2.contract, TALK_CONTRACT)
  assert.equal(step2.reinjected, true)
  assert.equal(adapter.calls.reinject.length, 1)
  assert.deepEqual(adapter.calls.reinject[0], [ensured.talkSessionId, { contract: TALK_CONTRACT }])
  assert.equal(lane.stats().compactionReinjections, 1)

  const adapter2 = makeAdapter()
  adapter2.probe = () => true
  adapter2.reinject = undefined
  const lane2 = createTalkLane({ adapter: adapter2, config: config(), mappingStore: new Map() })
  lane2.ensure({ session: 'w2' })
  const s = lane2.onStep({ session: 'w2', compacted: true })
  assert.equal(s.reinjected, false)
  assert.equal(lane2.stats().compactionReinjections, 0)

  const adapter3 = readyAdapter({ reinject: () => { throw new Error('reinject boom') } })
  const lane3 = createTalkLane({ adapter: adapter3, config: config(), mappingStore: new Map() })
  lane3.ensure({ session: 'w3' })
  assert.doesNotThrow(() => lane3.onStep({ session: 'w3', compacted: true }))
  assert.equal(lane3.stats().compactionReinjections, 0)
})

test('stats 返回副本；坏输入与抛错的 emit/persist 均不抛；不修改入参', async () => {
  const adapter = readyAdapter()
  const cfg = config()
  const talkCfg = Object.freeze({ ...cfg.talk })
  const frozenConfig = Object.freeze({ talk: talkCfg })
  const mapping = new Map()
  const lane = createTalkLane({
    adapter,
    config: frozenConfig,
    mappingStore: mapping,
    emit: () => { throw new Error('emit boom') },
    persist: () => { throw new Error('persist boom') },
  })
  assert.doesNotThrow(() => lane.ensure(null))
  assert.doesNotThrow(() => lane.ensure({}))
  assert.doesNotThrow(() => lane.hangup(null))
  assert.equal(lane.isTalk(null), false)
  assert.equal(lane.talkSessionFor(null), null)
  assert.equal(lane.onStep(null).contract, TALK_CONTRACT)
  assert.doesNotThrow(() => lane.ensure({ session: 'w1' }))
  const r = await lane.ask({ session: 'w1', text: '你好', digest: null, window: null, persona: null })
  assert.equal(r.ok, true)
  const s1 = lane.stats()
  assert.deepEqual(Object.keys(s1).sort(), [
    'asks', 'compactionReinjections', 'created', 'emptyReplies', 'firstAudioSamples', 'hangup', 'orphans', 'probes', 'probesFailed', 'reused', 'toolViolations',
  ].sort())
  s1.firstAudioSamples.push(999)
  s1.created = 123
  assert.equal(lane.stats().created, 1)
  assert.deepEqual(lane.stats().firstAudioSamples, [8])
  assert.equal(cfg.talk.enabled, true)
})

test('ask：未 ensure 时自动 ensure；disabled/O4 下 ask 返回失败原因', async () => {
  const adapter = readyAdapter()
  const { lane } = makeLane(adapter)
  const r = await lane.ask({ session: 'w-auto', text: '你好' })
  assert.equal(r.ok, true)
  assert.equal(lane.stats().created, 1)

  const adapterDisabled = makeAdapter()
  const laneDisabled = createTalkLane({ adapter: adapterDisabled, config: { talk: { enabled: false } }, mappingStore: new Map() })
  const r2 = await laneDisabled.ask({ session: 'w1', text: '你好' })
  assert.equal(r2.ok, false)
  assert.equal(r2.reason, 'disabled')
  assert.equal(adapterDisabled.calls.fork.length, 0)

  const bad = () => { throw new Error('nope') }
  const adapterO4 = makeAdapter({ forkSide: bad, createSession: bad, subagentCreate: bad })
  const laneO4 = createTalkLane({ adapter: adapterO4, config: config(), mappingStore: new Map() })
  const r3 = await laneO4.ask({ session: 'w1', text: '你好' })
  assert.equal(r3.ok, false)
  assert.ok(r3.reason)
  assert.equal(adapterO4.calls.send.length, 0)
})

// ---------- 审查回归（B-1 / H-1..H-3 / M-1..M-5） ----------

test('审查回归 M-3：O3 也必须五项全过；isolation 失败不得选 O3', () => {
  const adapter = makeAdapter({
    forkSide: undefined,
    createSession: undefined,
    listSessions () { return [{ id: 't1' }] },
  })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O4')
  assert.equal(r.fallback, true)
  assert.ok(r.reasons.some((x) => x.includes('O3.isolation')))
})

test('审查回归 B-1：仅字符串 id / 裸 {id} 无明确元信息 → isolation 失败；getter 明确证据才可过', () => {
  const adapter = makeAdapter({
    forkSide (args) {
      adapter.calls.fork.push(args)
      const id = 'string-talk'
      adapter.sessions.set(id, { id })
      return id
    },
    createSession (args) {
      adapter.calls.create.push(args)
      const id = 'bare-talk'
      adapter.sessions.set(id, { id })
      return { id }
    },
    subagentCreate: undefined,
    getSession (id) { return adapter.sessions.get(id) },
  })
  const r = probeCarriers(adapter)
  assert.equal(r.carrier, 'O4')
  assert.ok(r.reasons.some((x) => x.includes('O1.isolation')))
  assert.ok(r.reasons.some((x) => x.includes('O2.isolation')))

  const viaGetter = makeAdapter({
    forkSide (args) {
      viaGetter.calls.fork.push(args)
      const id = 'getter-side'
      viaGetter.sessions.set(id, { id })
      return id
    },
    createSession: undefined,
    subagentCreate: undefined,
    getSession (id) { return id === 'getter-side' ? { id, origin: 'side' } : null },
  })
  const good = probeCarriers(viaGetter)
  assert.equal(good.carrier, 'O1')
  assert.equal(good.fallback, false)
})

test('审查回归 H-1：listSessions/searchSessions 返回 null/undefined/非列表 → isolation 失败；空数组/包装数组合法', () => {
  for (const method of ['listSessions', 'searchSessions']) {
    for (const bad of [undefined, null, 'not-a-list', 42, {}]) {
      const overrides = { createSession: undefined, subagentCreate: undefined }
      overrides[method] = () => bad
      const r = probeCarriers(makeAdapter(overrides))
      assert.equal(r.carrier, 'O4', method + '=' + String(bad))
      assert.ok(r.reasons.some((x) => x.includes('O1.isolation')), method + '=' + String(bad))
    }
  }
  for (const shape of [[], { sessions: [] }, { items: [] }, { list: [] }]) {
    const r = probeCarriers(makeAdapter({ createSession: undefined, subagentCreate: undefined, listSessions: () => shape, searchSessions: () => shape }))
    assert.equal(r.carrier, 'O1')
    assert.equal(r.checks.find((c) => c.id === 'isolation').ok, true)
  }
})

test('审查回归 M-5：探针 dispose 首次 false 重试成功 → 无 orphans 且候选可过；始终失败 → lifecycle 失败并暴露 orphans', () => {
  let disposeCalls = 0
  const retryAdapter = makeAdapter({
    createSession: undefined,
    subagentCreate: undefined,
    dispose (id) {
      disposeCalls++
      retryAdapter.calls.dispose.push(id)
      if (disposeCalls === 1) return false
      retryAdapter.sessions.delete(id)
      return true
    },
  })
  const retried = probeCarriers(retryAdapter)
  assert.equal(retried.carrier, 'O1')
  assert.deepEqual(retried.orphans, [])
  assert.equal(disposeCalls, 2)

  const leakAdapter = makeAdapter({
    createSession: undefined,
    subagentCreate: undefined,
    dispose (id) { leakAdapter.calls.dispose.push(id); return false },
  })
  const leaked = probeCarriers(leakAdapter)
  assert.equal(leaked.carrier, 'O4')
  assert.equal(leaked.fallback, true)
  assert.equal(leaked.orphans.length, 1)
  assert.equal(leakAdapter.sessions.has(leaked.orphans[0]), true)
  assert.equal(leakAdapter.calls.dispose.length, 2)
  assert.ok(leaked.reasons.some((x) => x.includes('O1.lifecycle')))
})

test('审查回归 H-2（探针侧）：restrictTools 返回失败结果/抛错/reject → 候选不通过', async () => {
  const cases = [
    () => false,
    () => ({ ok: false }),
    () => ({ effective: false }),
    () => { throw new Error('restrict probe throw') },
    async () => { throw new Error('restrict probe reject') },
  ]
  for (const restrictTools of cases) {
    const r = await probeCarriers(makeAdapter({ restrictTools }))
    assert.equal(r.carrier, 'O4')
    assert.ok(r.reasons.some((x) => x.includes('.restrict')))
  }
})

test('审查回归 M-2：缺/未知 carrier 与 truthy enabled 严格退回 W', () => {
  for (const bad of [
    { route: 'talk', talkEnabled: true },
    { route: 'talk', talkEnabled: true, carrier: 'UNKNOWN' },
    { route: 'talk', talkEnabled: true, carrier: 'O4' },
    { route: 'talk', talkEnabled: true, carrier: 'true' },
    { route: 'talk', talkEnabled: 'true', carrier: 'O1' },
    { route: 'talk', talkEnabled: 1, carrier: 'O1' },
  ]) {
    const r = decideLane(bad)
    assert.equal(r.lane, 'W')
    assert.equal(r.answerBy, 'W')
  }
  const longBad = [
    { route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: true },
    { route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: true, carrier: 'UNKNOWN' },
    { route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: true, carrier: 'O4' },
    { route: 'work', toolRunning: true, toolElapsedMs: 9000, talkEnabled: 'true', carrier: 'O1' },
  ]
  for (const bad of longBad) assert.equal(decideLane(bad).answerBy, 'W')
})

test('审查回归 H-3：同 lane 并发 ensure 复用同一 in-flight Promise，只建一个 T', async () => {
  let made = 0
  const adapter = readyAdapter({
    forkSide (args) {
      adapter.calls.fork.push(args)
      return new Promise((resolve) => setTimeout(() => {
        const id = 'async-talk-' + (++made)
        adapter.sessions.set(id, { id })
        resolve({ id, origin: 'side', meta: args.meta, parentSession: args.parentSession })
      }, 15))
    },
  })
  const { lane, mapping } = makeLane(adapter)
  const p1 = lane.ensure({ session: 'w1' })
  const p2 = lane.ensure({ session: 'w1' })
  assert.equal(p1, p2)
  const [a, b] = await Promise.all([p1, p2])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.talkSessionId, b.talkSessionId)
  assert.equal(adapter.calls.fork.length, 1)
  assert.equal(mapping.size, 1)
  assert.equal(mapping.get('w1'), a.talkSessionId)
  assert.equal(lane.stats().created, 1)
  assert.equal(lane.stats().reused, 0)
  assert.equal([...adapter.sessions.keys()].filter((id) => lane.isTalk(id)).length, 1)
})

test('审查回归 H-3：跨 lane 并发 ensure 同 session 不产生第二个 T（store 复核与原子 claim）', async () => {
  const makeAsync = () => {
    let made = 0
    const adapter = readyAdapter({
      forkSide (args) {
        adapter.calls.fork.push(args)
        return new Promise((resolve) => setTimeout(() => {
          const id = 'cross-talk-' + (++made)
          adapter.sessions.set(id, { id })
          resolve({ id, origin: 'side', meta: args.meta, parentSession: args.parentSession })
        }, 15))
      },
    })
    return adapter
  }

  const shared = new Map()
  const adapter1 = makeAsync()
  const laneA = createTalkLane({ adapter: adapter1, config: config(), mappingStore: shared })
  const laneB = createTalkLane({ adapter: adapter1, config: config(), mappingStore: shared })
  const [ra, rb] = await Promise.all([laneA.ensure({ session: 'w1' }), laneB.ensure({ session: 'w1' })])
  assert.equal(ra.ok, true)
  assert.equal(rb.ok, true)
  assert.equal(ra.talkSessionId, rb.talkSessionId)
  assert.equal(adapter1.calls.fork.length, 1)
  assert.equal(shared.size, 1)
  assert.equal(adapter1.sessions.size, 1)
  assert.equal(laneA.stats().created + laneB.stats().created, 1)

  const claimed = new Map()
  let claims = 0
  claimed.claim = (session, talkId) => {
    claims++
    if (claimed.has(session)) return false
    claimed.set(session, talkId)
    return true
  }
  claimed.release = (session, talkId) => {
    if (claimed.get(session) === talkId) claimed.delete(session)
  }
  const adapter2 = makeAsync()
  const laneC = createTalkLane({ adapter: adapter2, config: config(), mappingStore: claimed })
  const laneD = createTalkLane({ adapter: adapter2, config: config(), mappingStore: claimed })
  const [rc, rd] = await Promise.all([laneC.ensure({ session: 'w1' }), laneD.ensure({ session: 'w1' })])
  assert.equal(rc.ok, true)
  assert.equal(rd.ok, true)
  assert.equal(rc.talkSessionId, rd.talkSessionId)
  assert.ok(claims >= 2)
  assert.equal(claimed.size, 1)
  assert.equal(adapter2.sessions.size, 1)
  assert.equal(laneC.stats().created + laneD.stats().created, 1)
})

test('审查回归 H-3：并发 ensure + 热重载 store 已有映射时不新建', async () => {
  const adapter = readyAdapter()
  adapter.sessions.set('old-talk', { id: 'old-talk' })
  const shared = new Map([['w1', 'old-talk']])
  const lane1 = createTalkLane({ adapter, config: config(), mappingStore: shared })
  const lane2 = createTalkLane({ adapter, config: config(), mappingStore: shared })
  const [a, b] = await Promise.all([lane1.ensure({ session: 'w1' }), lane2.ensure({ session: 'w1' })])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(a.reused, true)
  assert.equal(b.reused, true)
  assert.equal(a.talkSessionId, 'old-talk')
  assert.equal(b.talkSessionId, 'old-talk')
  assert.equal(adapter.calls.fork.length, 0)
  assert.equal(lane1.stats().created + lane2.stats().created, 0)
})

test('审查回归 H-2（运行时）：restrictTools 失败/抛错/异步 reject → restrict-failed、清理临时 T、不写映射不发事件', async () => {
  const cases = [
    ['false', () => false],
    ['ok:false', () => ({ ok: false })],
    ['effective:false', () => ({ effective: false })],
    ['throw', () => { throw new Error('restrict throw') }],
    ['reject', async () => { throw new Error('restrict reject') }],
  ]
  for (const [label, restrictTools] of cases) {
    const adapter = readyAdapter({ restrictTools })
    const { lane, events, mapping, persisted } = makeLane(adapter)
    const r = await lane.ensure({ session: 'w1' })
    assert.equal(r.ok, false, label)
    assert.equal(r.reason, 'restrict-failed', label)
    assert.equal(mapping.size, 0, label)
    assert.equal(persisted(), 0, label)
    assert.equal(events.filter((e) => e.name === 'talk/created').length, 0, label)
    assert.equal(lane.talkSessionFor('w1'), null, label)
    assert.equal(lane.isTalk('t1'), false, label)
    assert.equal(lane.stats().created, 0, label)
    assert.deepEqual(adapter.calls.dispose, ['t1'], label)
  }

  const voidAdapter = readyAdapter({ restrictTools () {} })
  const { lane } = makeLane(voidAdapter)
  assert.equal(lane.ensure({ session: 'w1' }).ok, true)
})

test('审查回归 M-1：onStep 对异步 reinject 的 reject/false/{ok:false}/{effective:false} 不报成功不累计', async () => {
  const badCases = [
    async () => { throw new Error('async reinject boom') },
    async () => false,
    async () => ({ ok: false }),
    async () => ({ effective: false }),
  ]
  for (const reinject of badCases) {
    const adapter = readyAdapter({ reinject })
    const { lane } = makeLane(adapter)
    lane.ensure({ session: 'w1' })
    const res = lane.onStep({ session: 'w1', compacted: true })
    assert.equal(typeof res.then, 'function')
    const out = await res
    assert.equal(out.contract, TALK_CONTRACT)
    assert.equal(out.reinjected, false)
    assert.equal(lane.stats().compactionReinjections, 0)
  }

  const okAdapter = readyAdapter({ reinject: async () => true })
  const good = makeLane(okAdapter)
  good.lane.ensure({ session: 'w1' })
  const pending = good.lane.onStep({ session: 'w1', compacted: true })
  assert.equal(typeof pending.then, 'function')
  const done = await pending
  assert.equal(done.reinjected, true)
  assert.equal(good.lane.stats().compactionReinjections, 1)

  const sync = makeLane(readyAdapter())
  sync.lane.ensure({ session: 'w1' })
  const direct = sync.lane.onStep({ session: 'w1', compacted: true })
  assert.equal(typeof direct, 'object')
  assert.equal(direct.reinjected, true)
  assert.equal(sync.lane.stats().compactionReinjections, 1)
})

test('审查回归 M-4：反查不收养无 parent/owner 的孤儿 T，也不收养属于别的绑定的 T', () => {
  const adapter = readyAdapter({
    listAllTalkIds () {
      return [
        { id: 'ownerless-orphan' },
        { id: 'other-owned', parentSession: 'w-other' },
      ]
    },
    exists (id) { return id === 'ownerless-orphan' || id === 'other-owned' || this.sessions.has(id) },
  })
  const { lane, mapping } = makeLane(adapter)
  const r = lane.ensure({ session: 'who-am-i' })
  assert.equal(r.ok, true)
  assert.equal(r.reused, false)
  assert.notEqual(r.talkSessionId, 'ownerless-orphan')
  assert.notEqual(r.talkSessionId, 'other-owned')
  assert.equal(adapter.calls.fork.length, 1)
  assert.equal(mapping.get('who-am-i'), r.talkSessionId)

  const owned = readyAdapter({
    listAllTalkIds () { return [{ id: 'explicit-owner', owner: 'w-owned' }] },
    exists (id) { return id === 'explicit-owner' || this.sessions.has(id) },
  })
  const { lane: lane2 } = makeLane(owned)
  const r2 = lane2.ensure({ session: 'w-owned' })
  assert.equal(r2.ok, true)
  assert.equal(r2.reused, true)
  assert.equal(r2.talkSessionId, 'explicit-owner')
  assert.equal(owned.calls.fork.length, 0)
})

test('审查回归 H-3：无 claim 时 persist 后复核到其他 talkId → dispose 自己并复用已存 T', () => {
  const adapter = readyAdapter({
    exists (id) { return id === 'winner-talk' || this.sessions.has(id) },
  })
  adapter.sessions.set('winner-talk', { id: 'winner-talk' })
  const mapping = new Map()
  const events = []
  const lane = createTalkLane({
    adapter,
    config: config(),
    mappingStore: mapping,
    emit: (name, payload) => events.push({ name, payload }),
    persist () {
      if (mapping.get('w1') === 't1') mapping.set('w1', 'winner-talk')
    },
  })
  const r = lane.ensure({ session: 'w1' })
  assert.equal(r.ok, true)
  assert.equal(r.reused, true)
  assert.equal(r.talkSessionId, 'winner-talk')
  assert.equal(mapping.get('w1'), 'winner-talk')
  assert.deepEqual(adapter.calls.dispose, ['t1'])
  assert.equal(lane.isTalk('t1'), false)
  assert.equal(lane.isTalk('winner-talk'), true)
  assert.equal(lane.stats().created, 0)
  assert.equal(lane.stats().reused, 1)
  assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
})

// ---------- 复审回归（N-1..N-5） ----------

test('复审回归 N-3：无 claim 路径异步 persist 期间 hangup → ensure 拒绝 hungup、不登记、不发 talk/created、映射清空', async () => {
  const adapter = readyAdapter()
  let releasePersist = null
  let persistCalls = 0
  const mapping = new Map()
  const events = []
  const lane = createTalkLane({
    adapter,
    config: config(),
    mappingStore: mapping,
    emit: (name, payload) => events.push({ name, payload }),
    persist () {
      persistCalls++
      if (persistCalls === 1) return new Promise((resolve) => { releasePersist = resolve })
      return Promise.resolve()
    },
  })
  const pending = lane.ensure({ session: 'w1' })
  assert.equal(typeof pending.then, 'function')
  assert.equal(mapping.get('w1'), 't1')
  assert.equal(typeof releasePersist, 'function')
  const hung = lane.hangup('w1')
  assert.equal(hung.ok, true)
  releasePersist()
  const r = await pending
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'hungup')
  assert.equal(lane.isTalk('t1'), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  assert.equal(mapping.has('w1'), false)
  assert.equal(lane.stats().created, 0)
  assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
})

test('复审回归 N-2：反查识别 session/key 归属字段并复用；属于其他会话的不复用', () => {
  for (const field of ['session', 'key']) {
    const adapter = readyAdapter({
      listAllTalkIds () { return [{ id: 't-old', [field]: 'w1' }] },
      exists (id) { return id === 't-old' || this.sessions.has(id) },
    })
    const { lane, mapping } = makeLane(adapter)
    const r = lane.ensure({ session: 'w1' })
    assert.equal(r.ok, true, field)
    assert.equal(r.reused, true, field)
    assert.equal(r.talkSessionId, 't-old', field)
    assert.equal(adapter.calls.fork.length, 0, field)
    assert.equal(mapping.get('w1'), 't-old', field)
    assert.equal(lane.stats().created, 0, field)
    assert.equal(lane.stats().reused, 1, field)
  }
  for (const field of ['session', 'key']) {
    const adapter = readyAdapter({
      listAllTalkIds () { return [{ id: 't-other', [field]: 'w2' }] },
      exists (id) { return id === 't-other' || this.sessions.has(id) },
    })
    const { lane } = makeLane(adapter)
    const r = lane.ensure({ session: 'w1' })
    assert.equal(r.ok, true, field)
    assert.equal(r.reused, false, field)
    assert.notEqual(r.talkSessionId, 't-other', field)
    assert.equal(adapter.calls.fork.length, 1, field)
  }
})

test('复审回归 N-1：adapter.probe 只有显式 true 或 {ok:true} 算通过；{}/错误对象算未通过', () => {
  for (const value of [{}, { error: 'unavailable' }, { ok: 1 }, 'yes', 1]) {
    const r = probeCarriers({ probe: () => value })
    assert.equal(r.carrier, 'O4')
    assert.equal(r.fallback, true)
    assert.equal(r.checks.length, 5)
    assert.ok(r.checks.every((c) => c.ok === false))
    assert.ok(r.checks.every((c) => typeof c.detail === 'string' && c.detail.length > 0))
    assert.ok(r.reasons.length > 0)
  }
  assert.equal(probeCarriers({ probe: () => ({ ok: true }) }).carrier, 'O1')
  assert.equal(probeCarriers({ probe: () => true }).carrier, 'O1')
})

test('复审回归 N-4：运行时缺 restrictTools 函数时不创建 T，ensure 返回 restrict-unavailable', () => {
  for (const missing of [undefined, null, true]) {
    const adapter = makeAdapter({ restrictTools: missing, probe: () => true })
    const { lane, events, mapping } = makeLane(adapter)
    const r = lane.ensure({ session: 'w1' })
    assert.equal(r.ok, false, String(missing))
    assert.equal(r.reason, 'restrict-unavailable', String(missing))
    assert.equal(adapter.calls.fork.length, 0, String(missing))
    assert.equal(adapter.sessions.size, 0, String(missing))
    assert.equal(mapping.size, 0, String(missing))
    assert.equal(events.filter((e) => e.name === 'talk/created').length, 0, String(missing))
    assert.equal(lane.stats().created, 0, String(missing))
    assert.equal(lane.talkSessionFor('w1'), null, String(missing))
  }
})

test('复审回归 N-5：并发落败者 dispose 失败记入 stats.orphans，stats 仍返回副本', () => {
  const adapter = readyAdapter({
    exists (id) { return id === 'winner-talk' || this.sessions.has(id) },
    dispose (id) {
      adapter.calls.dispose.push(id)
      if (id === 't1') return false
      adapter.sessions.delete(id)
      return true
    },
  })
  adapter.sessions.set('winner-talk', { id: 'winner-talk' })
  const mapping = new Map()
  const events = []
  const lane = createTalkLane({
    adapter,
    config: config(),
    mappingStore: mapping,
    emit: (name, payload) => events.push({ name, payload }),
    persist () {
      if (mapping.get('w1') === 't1') mapping.set('w1', 'winner-talk')
    },
  })
  const r = lane.ensure({ session: 'w1' })
  assert.equal(r.ok, true)
  assert.equal(r.reused, true)
  assert.equal(r.talkSessionId, 'winner-talk')
  const s = lane.stats()
  assert.ok(Array.isArray(s.orphans))
  assert.deepEqual(s.orphans, ['t1'])
  s.orphans.push('mutated')
  assert.deepEqual(lane.stats().orphans, ['t1'])
})


// ---------- 复审回归（R-1 / R-2） ----------

test('复审回归 R-2a：映射命中后异步 exists 期间 hangup → ensure 拒绝 hungup、不登记已退休 T', async () => {
  const adapter = readyAdapter()
  adapter.sessions.set('t1', { id: 't1' })
  let releaseExists = null
  const baseExists = adapter.exists.bind(adapter)
  adapter.exists = (id) => {
    if (id === 't1') return new Promise((resolve) => { releaseExists = () => resolve(true) })
    return baseExists(id)
  }
  const mapping = new Map([['w1', 't1']])
  const events = []
  const disposed = []
  adapter.dispose = (id) => { disposed.push(id); adapter.sessions.delete(id); return true }
  const lane = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (name, payload) => events.push({ name, payload }) })
  const pending = lane.ensure({ session: 'w1' })
  assert.equal(typeof pending.then, 'function')
  assert.equal(typeof releaseExists, 'function')
  const hung = lane.hangup('w1')
  assert.equal(hung.ok, true)
  assert.equal(hung.disposed, true)
  releaseExists()
  const r = await pending
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'hungup')
  assert.equal(lane.isTalk('t1'), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  assert.equal(mapping.has('w1'), false)
  assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
  assert.equal(lane.stats().reused, 0)
  assert.equal(lane.stats().created, 0)
  assert.deepEqual(disposed, ['t1'])
})

test('复审回归 R-2b：反查 listAllTalkIds/exists 挂起期间 hangup → ensure 拒绝 hungup、不写映射', async () => {
  {
    let releaseList = null
    const adapter = readyAdapter({
      listAllTalkIds () {
        return new Promise((resolve) => { releaseList = () => resolve([{ id: 't-old', session: 'w1' }]) })
      },
      exists (id) { return id === 't-old' || this.sessions.has(id) },
    })
    const mapping = new Map()
    const events = []
    const lane = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (name, payload) => events.push({ name, payload }) })
    const pending = lane.ensure({ session: 'w1' })
    assert.equal(typeof pending.then, 'function')
    assert.equal(typeof releaseList, 'function')
    const hung = lane.hangup('w1')
    assert.equal(hung.ok, true)
    releaseList()
    const r = await pending
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'hungup')
    assert.equal(lane.isTalk('t-old'), false)
    assert.equal(lane.talkSessionFor('w1'), null)
    assert.equal(mapping.has('w1'), false)
    assert.equal(adapter.calls.fork.length, 0)
    assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
    assert.equal(lane.stats().reused, 0)
    assert.equal(lane.stats().created, 0)
  }
  {
    let releaseExists = null
    const adapter = readyAdapter({
      listAllTalkIds () { return [{ id: 't-old', owner: 'w1' }] },
      exists (id) {
        if (id === 't-old') return new Promise((resolve) => { releaseExists = () => resolve(true) })
        return this.sessions.has(id)
      },
    })
    const mapping = new Map()
    const events = []
    const lane = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (name, payload) => events.push({ name, payload }) })
    const pending = lane.ensure({ session: 'w1' })
    assert.equal(typeof pending.then, 'function')
    assert.equal(typeof releaseExists, 'function')
    const hung = lane.hangup('w1')
    assert.equal(hung.ok, true)
    releaseExists()
    const r = await pending
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'hungup')
    assert.equal(lane.isTalk('t-old'), false)
    assert.equal(lane.talkSessionFor('w1'), null)
    assert.equal(mapping.has('w1'), false)
    assert.equal(adapter.calls.fork.length, 0)
    assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
    assert.equal(lane.stats().reused, 0)
  }
})

test('复审回归 R-2c：异步 claim 落败期间 hangup → ensure 拒绝 hungup、不登记 winner', async () => {
  let releaseClaim = null
  const mapping = new Map()
  mapping.claim = () => new Promise((resolve) => { releaseClaim = () => resolve({ ok: false, claimed: false, winner: 'winner-talk' }) })
  mapping.release = () => {}
  const adapter = readyAdapter()
  const disposed = []
  adapter.dispose = (id) => { disposed.push(id); adapter.sessions.delete(id); return true }
  const events = []
  const lane = createTalkLane({ adapter, config: config(), mappingStore: mapping, emit: (name, payload) => events.push({ name, payload }) })
  const pending = lane.ensure({ session: 'w1' })
  assert.equal(typeof pending.then, 'function')
  assert.equal(typeof releaseClaim, 'function')
  const hung = lane.hangup('w1')
  assert.equal(hung.ok, true)
  releaseClaim()
  const r = await pending
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'hungup')
  assert.equal(lane.isTalk('winner-talk'), false)
  assert.equal(lane.isTalk('t1'), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  assert.equal(mapping.has('w1'), false)
  assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
  assert.equal(lane.stats().reused, 0)
  assert.equal(lane.stats().created, 0)
  assert.deepEqual(disposed, ['t1'])
})

test('复审回归 R-1：异步 persist 期间 hangup 已成功 dispose → closed 分支不二次 dispose、不误报 orphan', async () => {
  const adapter = readyAdapter()
  const disposeLog = []
  adapter.dispose = (id) => {
    disposeLog.push(id)
    adapter.calls.dispose.push(id)
    if (disposeLog.length === 1) {
      adapter.sessions.delete(id)
      return true
    }
    // 非幂等：对已销毁的 id 第二次调用返回 false。
    return false
  }
  let releasePersist = null
  let persistCalls = 0
  const mapping = new Map()
  const events = []
  const lane = createTalkLane({
    adapter,
    config: config(),
    mappingStore: mapping,
    emit: (name, payload) => events.push({ name, payload }),
    persist () {
      persistCalls++
      if (persistCalls === 1) return new Promise((resolve) => { releasePersist = resolve })
      return Promise.resolve()
    },
  })
  const pending = lane.ensure({ session: 'w1' })
  assert.equal(typeof pending.then, 'function')
  assert.equal(typeof releasePersist, 'function')
  const hung = lane.hangup('w1')
  assert.equal(hung.ok, true)
  assert.equal(hung.disposed, true)
  releasePersist()
  const r = await pending
  assert.equal(r.ok, false)
  assert.equal(r.reason, 'hungup')
  assert.deepEqual(disposeLog, ['t1'])
  assert.deepEqual(adapter.calls.dispose, ['t1'])
  assert.deepEqual(lane.stats().orphans, [])
  assert.equal(lane.isTalk('t1'), false)
  assert.equal(lane.talkSessionFor('w1'), null)
  assert.equal(mapping.has('w1'), false)
  assert.equal(events.filter((e) => e.name === 'talk/created').length, 0)
  assert.equal(lane.stats().created, 0)
})
