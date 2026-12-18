import test from 'node:test'
import assert from 'node:assert/strict'
import { createCallBranchManager, branchConversationVersion } from '../src/turn/call-branches.js'

test('版本只看 W 最后一条 turn/end；fork 写的 subagent/catalog 不改变版本', () => {
  const events = [
    { seq: 10, type: 'turn/end' },
    { seq: 11, type: 'subagent/catalog' },
    { seq: 12, type: 'subagent/catalog' },
  ]
  const session = { seq: 13, ownEvents: () => events }
  assert.equal(branchConversationVersion(session), 10)
  events.push({ seq: 13, type: 'turn/end' })
  session.seq = 14
  assert.equal(branchConversationVersion(session), 13)
  assert.equal(branchConversationVersion({ seq: 0, ownEvents: () => [] }), 0)
})

test('创建 fork 时父会话追加 catalog 不会把分支判 stale；真实新轮结束后才冻结并新拉', async () => {
  const requests = []
  const parentEvents = [{ seq: 10, type: 'turn/end' }]
  let endHandler = null
  const parent = { id: 'W', session: { seq: 11, ownEvents: () => parentEvents } }
  const host = {
    available: () => true,
    latestSeq: (agent) => branchConversationVersion(agent.session),
    onChildEnd: (fn) => { endHandler = fn; return () => { endHandler = null } },
    start: async (req) => {
      requests.push({ kind: 'start', ...req })
      // DSH fork 创建子代理时会在父会话 write subagent/catalog，使 parent.session.seq +1
      parentEvents.push({ seq: parent.session.seq, type: 'subagent/catalog' })
      parent.session.seq += 1
      endHandler({ id: req.childId, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '{"target":"her","respond":true,"route":"talk","action":"respond_talk","confidence":0.9,"reason":"ok"}' }] })
      return { childId: req.childId }
    },
    send: async (req) => {
      requests.push({ kind: 'send', ...req })
      endHandler({ id: req.childId, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '{"target":"her","respond":true,"route":"talk","action":"respond_talk","confidence":0.9,"reason":"ok"}' }] })
      return { messageId: 'm' }
    },
    interrupt: () => {},
  }
  const mgr = createCallBranchManager({ host, getConfig: () => ({ enabled: true, provider: 'fork', listenerTimeoutMs: 200, retryStaleOnce: true }) })
  const r1 = await mgr.request({ role: 'talk', scopeKey: 'call', parentAgent: parent, prompt: 'q1' })
  assert.equal(r1.ok, true, JSON.stringify(r1))
  assert.equal(r1.branch.baseSeq, 10)
  assert.equal(requests.length, 1)
  // 第二次请求：父 seq 已因 catalog 变成 12，但版本仍是 10 → 复用同一分支
  const r2 = await mgr.request({ role: 'talk', scopeKey: 'call', parentAgent: parent, prompt: 'q2' })
  assert.equal(r2.ok, true, JSON.stringify(r2))
  assert.equal(r2.reused, true)
  assert.equal(r2.branch.childId, r1.branch.childId)
  assert.equal(requests[1].kind, 'send')
  // 真实新轮结束：追加 turn/end → 版本变化，旧分支冻结，新拉
  parentEvents.push({ seq: parent.session.seq, type: 'turn/end' })
  parent.session.seq += 1
  const r3 = await mgr.request({ role: 'talk', scopeKey: 'call', parentAgent: parent, prompt: 'q3' })
  assert.equal(r3.ok, true, JSON.stringify(r3))
  assert.notEqual(r3.branch.childId, r1.branch.childId)
  assert.equal(r3.branch.baseSeq, 12)
  assert.equal(mgr.branchForChild(r1.branch.childId).state, 'frozen')
})

test('分支只产出 reasoning 无最终 text（branch-empty）时按同 W 版本重拉新分支一次', async () => {
  let endHandler = null
  let starts = 0
  const parent = { id: 'W', session: { seq: 6, ownEvents: () => [{ seq: 5, type: 'turn/end' }] } }
  const host = {
    available: () => true,
    latestSeq: (agent) => branchConversationVersion(agent.session),
    onChildEnd: (fn) => { endHandler = fn; return () => { endHandler = null } },
    start: async (req) => {
      starts += 1
      endHandler({ id: req.childId, stopReason: 'completed', lastAssistantMessage: starts === 1 ? [{ type: 'reasoning', text: 'think only' }] : [{ type: 'text', text: '蓝鲸七号' }] })
      return { childId: req.childId }
    },
    send: async () => ({}),
    interrupt: () => {},
  }
  const mgr = createCallBranchManager({ host, getConfig: () => ({ enabled: true, provider: 'fork', talkTimeoutMs: 200, retryStaleOnce: true }) })
  const r = await mgr.request({ role: 'talk', scopeKey: 'call', parentAgent: parent, prompt: 'q' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.equal(r.text, '蓝鲸七号')
  assert.equal(starts, 2)
})

function makeFakeHost(opts = {}) {
  const requests = []
  const events = []
  let endHandler = null
  let available = opts.available !== false
  const host = {
    available: () => available,
    setAvailable: (v) => { available = v },
    latestSeq: (parent) => Number(parent && parent.session && parent.session.seq),
    onChildEnd: (fn) => { endHandler = fn; return () => { endHandler = null } },
    start: async (req) => { requests.push({ kind: 'start', ...req }); events.push('start:' + req.childId); return { childId: req.childId } },
    send: async (req) => { requests.push({ kind: 'send', ...req }); events.push('send:' + req.childId); return { messageId: 'm' } },
    interrupt: (id) => { events.push('interrupt:' + id) },
    finish: (childId, text, stopReason = 'completed') => { endHandler && endHandler({ id: childId, stopReason, lastAssistantMessage: text === undefined ? [] : [{ type: 'text', text }] }) },
    requests, events,
  }
  return host
}

async function waitFor(fn, ms = 500) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (fn()) return true
    await new Promise(r => setTimeout(r, 1))
  }
  return false
}

function makeManager(host, cfg = {}) {
  let calls = 0
  return createCallBranchManager({
    host,
    getConfig: () => Object.assign({ enabled: true, provider: 'fork', listenerTimeoutMs: 200, speakerTimeoutMs: 200, retryStaleOnce: true }, cfg),
    randomId: () => '00000000-0000-4000-8000-' + String(++calls).padStart(12, '0'),
  })
}

test('首次 startActivation；同 W 版本复用 sendMessage；W 更新后新拉且旧分支保留', async () => {
  const host = makeFakeHost()
  const mgr = makeManager(host)
  const parent = { id: 'W', session: { seq: 5 } }
  const p1 = mgr.request({ role: 'listener', scopeKey: 'call-1', parentAgent: parent, prompt: 'judge 1' })
  await waitFor(() => host.requests.length === 1)
  const r1req = host.requests[0]
  assert.equal(r1req.kind, 'start'); assert.equal(r1req.provider, 'fork'); assert.equal(r1req.label.length > 0, true)
  host.finish(r1req.childId, '{"target":"her","respond":true,"route":"work","action":"steer_work","urgency":"normal","confidence":0.9,"reason":"ok"}')
  const r1 = await p1
  assert.equal(r1.ok, true); assert.equal(r1.reused, false); assert.equal(r1.branch.baseSeq, 5)
  const child1 = r1.branch.childId

  const p2 = mgr.request({ role: 'listener', scopeKey: 'call-1', parentAgent: parent, prompt: 'judge 2' })
  await waitFor(() => host.requests.length === 2)
  assert.equal(host.requests[1].kind, 'send'); assert.equal(host.requests[1].childId, child1)
  host.finish(child1, '{"target":"other","respond":false,"route":"none","action":"ignore","urgency":"low","confidence":0.8,"reason":"other"}')
  const r2 = await p2
  assert.equal(r2.ok, true); assert.equal(r2.reused, true); assert.equal(r2.branch.childId, child1); assert.equal(r2.branch.requests, 2)

  // W 更新：下一请求必须新拉，旧分支冻结但仍被记录/可定位，绝不向旧分支发 send
  parent.session.seq = 6
  const p3 = mgr.request({ role: 'listener', scopeKey: 'call-1', parentAgent: parent, prompt: 'judge 3' })
  await waitFor(() => host.requests.length === 3)
  assert.equal(host.requests[2].kind, 'start'); assert.notEqual(host.requests[2].childId, child1)
  const child2 = host.requests[2].childId
  host.finish(child2, '{"target":"her","respond":true,"route":"work","action":"steer_work","urgency":"normal","confidence":0.9,"reason":"ok"}')
  const r3 = await p3
  assert.equal(r3.ok, true); assert.equal(r3.branch.baseSeq, 6); assert.equal(r3.branch.childId, child2)
  const old = mgr.branchForChild(child1)
  assert.equal(old.state, 'frozen'); assert.equal(old.frozenReason, 'stale')
  assert.equal(mgr.isBranchChild(child1), true); assert.equal(mgr.isBranchChild(child2), true)
  assert.equal(mgr.list().length, 2)
  assert.equal(host.requests.some(x => x.kind === 'send' && x.childId === child1 && x === host.requests[2]), false)
  const st = mgr.status(); assert.equal(st.active, 1); assert.equal(st.frozen, 1); assert.equal(st.total, 2)
})

test('分支运行期间 W 更新：stale 丢弃并用最新 W 重试一次；旧分支保留', async () => {
  const host = makeFakeHost()
  const mgr = makeManager(host)
  const parent = { id: 'W', session: { seq: 10 } }
  const p = mgr.request({ role: 'speaker', scopeKey: 'task-1', parentAgent: parent, prompt: 'say it' })
  await waitFor(() => host.requests.length === 1)
  const firstId = host.requests[0].childId
  parent.session.seq = 11 // W updated while branch running
  host.finish(firstId, '{"speak":true,"text":"old"}')
  // manager will detect stale and immediately start a fresh branch from seq 11
  await waitFor(() => host.requests.length === 2)
  const secondId = host.requests[1].childId
  assert.equal(host.requests[1].kind, 'start'); assert.notEqual(secondId, firstId)
  host.finish(secondId, '{"speak":true,"text":"new"}')
  const r = await p
  assert.equal(r.ok, true); assert.equal(r.branch.baseSeq, 11); assert.equal(r.text, '{"speak":true,"text":"new"}')
  assert.equal(mgr.branchForChild(firstId).state, 'frozen')
  assert.equal(mgr.branchForChild(firstId).frozenReason, 'stale')
})

test('超时：interrupt 在途、冻结旧分支、不删除记录；后续请求新拉', async () => {
  const host = makeFakeHost()
  const mgr = makeManager(host, { listenerTimeoutMs: 25, retryStaleOnce: false })
  const parent = { id: 'W', session: { seq: 1 } }
  const r = await mgr.request({ role: 'listener', scopeKey: 'c', parentAgent: parent, prompt: 'x', timeoutMs: 25 })
  assert.equal(r.ok, false); assert.equal(r.error, 'branch-timeout')
  assert.equal(mgr.isBranchChild(r.branch.childId), true)
  assert.equal(host.events.some(e => e.startsWith('interrupt:')), true)
  assert.equal(host.events.some(e => e.startsWith('delete')), false)
  assert.equal(mgr.branchForChild(r.branch.childId).state, 'frozen')
  const p2 = mgr.request({ role: 'listener', scopeKey: 'c', parentAgent: parent, prompt: 'y' })
  await waitFor(() => host.requests.length === 2)
  assert.equal(host.requests[1].kind, 'start')
  host.finish(host.requests[1].childId, 'ok')
  const r2 = await p2
  assert.equal(r2.ok, true); assert.notEqual(r2.branch.childId, r.branch.childId)
})

test('host 不可用 / stopReason 非 completed / 空输出安全失败；并发同 key 串行', async () => {
  const host = makeFakeHost({ available: false })
  const mgr = makeManager(host)
  const parent = { id: 'W', session: { seq: 1 } }
  const un = await mgr.request({ role: 'listener', parentAgent: parent, prompt: 'x' })
  assert.equal(un.unavailable, true); assert.equal(un.ok, false)
  host.setAvailable(true)
  const p = mgr.request({ role: 'listener', scopeKey: 'c', parentAgent: parent, prompt: 'x' })
  await waitFor(() => host.requests.length === 1)
  host.finish(host.requests[0].childId, 'x', 'error')
  const r = await p
  assert.equal(r.ok, false); assert.equal(r.error, 'branch-failed'); assert.equal(mgr.branchForChild(r.branch.childId).state, 'frozen')
  const p2 = mgr.request({ role: 'listener', scopeKey: 'c2', parentAgent: parent, prompt: 'x' })
  await waitFor(() => host.requests.length === 2)
  host.finish(host.requests[1].childId, undefined)
  const r2 = await p2
  assert.equal(r2.ok, false)
})

test('不同角色/scope 不共用分支；rememberChild 供旧分支保护', async () => {
  const host = makeFakeHost()
  const mgr = makeManager(host)
  const parent = { id: 'W', session: { seq: 1 } }
  const pl = mgr.request({ role: 'listener', scopeKey: 'call', parentAgent: parent, prompt: 'l' })
  await waitFor(() => host.requests.length === 1)
  host.finish(host.requests[0].childId, 'l')
  await pl
  const ps = mgr.request({ role: 'speaker', scopeKey: 'call', parentAgent: parent, prompt: 's' })
  await waitFor(() => host.requests.length === 2)
  assert.equal(host.requests[1].kind, 'start'); assert.notEqual(host.requests[1].childId, host.requests[0].childId)
  host.finish(host.requests[1].childId, 's')
  const rs = await ps
  assert.equal(rs.ok, true)
  mgr.rememberChild('legacy-child', { role: 'listener' })
  assert.equal(mgr.isBranchChild('legacy-child'), true); assert.equal(mgr.branchForChild('legacy-child').state, 'frozen')
})
