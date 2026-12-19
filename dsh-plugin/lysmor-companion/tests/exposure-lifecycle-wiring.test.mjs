/** E1/E2/E14/E3 真 apply 接线回归：默认 strict 策略、per-agent restriction 生命周期（绑定/解绑/主会话/理智/control）、
 *  pre-step 首见同步、/live2d/status director.stateCount、以及 llm/stream 出站钩子的端到端过滤。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { EXPOSURE_MANIFEST } from '../src/exposure/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')

// config.js 的 CONFIG_PATH 在模块首次加载时固定；本文件所有 case 共用该配置文件并在 cleanup 还原。
const SHARED_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-lifecycle-config-'))
const prevEnvDir = process.env.LYSMOR_COMPANION_DIR
process.env.LYSMOR_COMPANION_DIR = SHARED_DIR
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH
process.on('exit', () => { try { fs.rmSync(SHARED_DIR, { recursive: true, force: true }) } catch { /* ignore */ } })

const MANIFEST_NAMES = EXPOSURE_MANIFEST.tools.map((t) => t.dshName)

/** 模拟真实 DSH scoped tools：restrict() 返回精确 disposer，多条 restriction 取交集。 */
function makeScopedHost(names) {
  const baseNames = names.slice()
  const active = []
  const calls = []
  const tools = {
    calls,
    getRestrictionCount() { return active.length },
    getAll() {
      let visible = baseNames.slice()
      for (const layer of active) visible = visible.filter((n) => layer.allow.includes(n))
      return visible.map((name) => ({ name }))
    },
    restrict(filter) {
      const allow = Array.isArray(filter && filter.allow) ? filter.allow.slice() : null
      if (!allow) throw new Error('test host requires allow')
      calls.push({ allow })
      const layer = { allow }
      active.push(layer)
      return () => { const i = active.indexOf(layer); if (i >= 0) active.splice(i, 1) }
    },
    visibleNames() { return tools.getAll().map((x) => x.name) },
    lyNames() { return tools.visibleNames().filter((n) => n.startsWith('lysmor_')) },
  }
  return tools
}

function makeAgent(sid, hostTools) {
  const calls = []
  const agent = {
    id: sid,
    calls,
    session: { id: sid, header: { id: sid }, ownEvents: () => [] },
    followup(msg) { calls.push({ method: 'followup', msg }) },
    steer(msg) { calls.push({ method: 'steer', msg }) },
    inject(msg) { calls.push({ method: 'inject', msg }) },
  }
  if (hostTools) {
    agent.ctx = {
      tools: hostTools,
      get(name) { return name === 'tools' ? hostTools : null },
      on() { return () => {} },
    }
  }
  return agent
}

let seq = 0
async function loadPlugin(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-lifecycle-state-'))
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(opts.store || {}, null, 2), 'utf8')
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const oldFetch = globalThis.fetch
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  let prevCfg = null
  try { prevCfg = fs.readFileSync(SHARED_CONFIG_PATH, 'utf8') } catch { prevCfg = null }
  if (opts.config !== undefined) fs.writeFileSync(SHARED_CONFIG_PATH, JSON.stringify(opts.config, null, 2), 'utf8')
  else { try { fs.rmSync(SHARED_CONFIG_PATH, { force: true }) } catch { /* ignore */ } }
  const h = makeFakeCtx({ services: opts.services || {} })
  const listeners = new Map()
  h.ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn); return () => {} }
  const mod = await import(pathToFileURL(srcIndex).href + '?lifecycle=' + (++seq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { h.dispose() } catch { /* ignore */ }
    try { for (const fn of listeners.get('llm/stream') || []) void fn } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try {
      if (prevCfg === null) fs.rmSync(SHARED_CONFIG_PATH, { force: true })
      else fs.writeFileSync(SHARED_CONFIG_PATH, prevCfg, 'utf8')
    } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  const emit = async (name, payload, nextResult) => {
    let last
    for (const fn of listeners.get(name) || []) {
      if (name === 'agent/pre-step') last = await fn(payload, async () => (nextResult || { kind: 'enter', messages: [] }))
      else last = await fn(payload)
    }
    return last
  }
  return { h, dir, mod, cleanup, listeners, emit, seam: h.ctx.__lysmorTest }
}

async function hasString(s, needle) { return s.includes(needle) }

function makeCallServices() {
  const workspaces = []
  const sessions = []
  let counter = 0
  const reg = {
    list() { return workspaces },
    get(id) { return workspaces.find((w) => w.id === id) },
    async create(dir, title) {
      const real = fs.realpathSync(dir)
      let ws = workspaces.find((w) => w.path === real)
      if (!ws) {
        ws = {
          id: 'ws-' + (++counter), path: real, title: title || path.basename(real), sessionIds: [],
          async setTitle(t) { this.title = t },
          getSessionHeaders() { return this.sessionIds.map((id) => ({ id, agentPreset: 'default' })) },
        }
        workspaces.push(ws)
      }
      return ws
    },
  }
  const sc = {
    async create(req) {
      const sid = 'ctl-' + (++counter)
      const ws = workspaces.find((w) => w.id === req.workspaceId)
      if (ws) ws.sessionIds.unshift(sid)
      sessions.push({ sessionId: sid, updatedAt: Date.now(), running: false, blank: true, agentAvailable: true })
      return { sessionId: sid, agentPreset: req.agentPreset || 'default' }
    },
    async list() { return { items: sessions.map((s) => ({ ...s })) } },
    async rename(req) { return { title: req.title, seq: 1 } },
  }
  return { services: { workspaceRegistry: reg, sessionController: sc }, workspaces, sessions }
}

test('E1/E2 接线：默认 strict 下先建后绑可见、解绑立即隐藏；/rational 与 route 切换立即重算不叠加 restriction', async () => {
  const p = await loadPlugin({ store: { s1: { bound: false, rational: false } } })
  try {
    const host = makeScopedHost(['bash', 'read', ...MANIFEST_NAMES])
    const agent = makeAgent('s1', host)
    await p.emit('agent/created', { agent })
    assert.equal(host.getRestrictionCount(), 1)
    assert.deepEqual(host.lyNames(), [], '默认 strict：未绑定 agent 零插件工具')
    assert.ok(host.visibleNames().includes('bash') && host.visibleNames().includes('read'))

    const lcmd = p.h.rec.commands.find((c) => c.name === 'lysmor')
    const rcmd = p.h.rec.commands.find((c) => c.name === 'rational')
    // 先建后绑：/lysmor on → 立即扩到 bound 的 21 个工具
    const on = lcmd.handler({ agent, rawInput: 'on' })
    assert.equal(on.kind, 'success')
    assert.equal(host.getRestrictionCount(), 1, '重算必须先释放旧 restriction，不能叠加交集')
    assert.equal(host.lyNames().length, 21)
    assert.ok(host.lyNames().includes('lysmor_live2d'))
    assert.equal(host.lyNames().includes('lysmor_session_update'), false)
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'bound')

    // /rational 立即重算（工具面同 bound；scope 变 rational，restriction 被重建且仍只有一层）
    const callsBefore = host.calls.length
    const rr = rcmd.handler({ agent })
    assert.equal(rr.kind, 'success')
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'rational')
    assert.equal(host.calls.length, callsBefore + 1)
    assert.equal(host.getRestrictionCount(), 1)
    assert.equal(host.lyNames().length, 21)
    rcmd.handler({ agent })
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'bound')

    // 先绑后解：/lysmor off → 立即收紧为零插件工具
    const off = lcmd.handler({ agent, rawInput: 'off' })
    assert.equal(off.kind, 'success')
    assert.equal(host.getRestrictionCount(), 1)
    assert.deepEqual(host.lyNames(), [])
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'unbound')

    // 再绑 + 路由 POST 切线：/rational 路由改 rational/bound 后也同步
    lcmd.handler({ agent, rawInput: 'on' })
    assert.equal(host.lyNames().length, 21)
    const r1 = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 's1', rational: true } })
    assert.equal(r1.status, 200)
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'rational')
    assert.equal(host.getRestrictionCount(), 1)
    const r2 = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 's1', bound: false, rational: false } })
    assert.equal(r2.status, 200)
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'unbound')
    assert.deepEqual(host.lyNames(), [])
  } finally { p.cleanup() }
})

test('E2/E9 接线：primary 抢占/释放使其它 bound 会话立即重算；解绑 primary 只选举一个下一个 bound；pre-step 首见补同步', async () => {
  const p = await loadPlugin({ store: { __primary: 'a', a: { bound: true }, b: { bound: true }, c: { bound: true } } })
  try {
    const hosts = { a: makeScopedHost(['bash', ...MANIFEST_NAMES]), b: makeScopedHost(['bash', ...MANIFEST_NAMES]), c: makeScopedHost(['bash', ...MANIFEST_NAMES]) }
    const agents = { a: makeAgent('a', hosts.a), b: makeAgent('b', hosts.b), c: makeAgent('c', hosts.c) }
    // a/b 通过 agent/created 已跟踪；c 模拟热重载既有 agent（未经过 created），需靠 pre-step 首见补同步
    await p.emit('agent/created', { agent: agents.a })
    await p.emit('agent/created', { agent: agents.b })
    // E9：只有 primary=a 是 active bound；b 虽 bound 但非 primary → 零工具
    assert.equal(hosts.a.lyNames().length, 21)
    assert.deepEqual(hosts.b.lyNames(), [])
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.b).scope, 'unbound')
    // c 未同步前还可见全部（无 restriction）；pre-step 首见后收紧为 unbound 零工具
    assert.equal(hosts.c.visibleNames().filter((n) => n.startsWith('lysmor_')).length, 26)
    await p.emit('agent/pre-step', { agent: agents.c, turn: 1, step: 1 }, { kind: 'enter', messages: [] })
    assert.deepEqual(hosts.c.lyNames(), [])
    assert.equal(hosts.c.getRestrictionCount(), 1)
    // a 通过 /lysmor on 保持 primary；b/c 仍 unbound 零工具
    const lcmd = p.h.rec.commands.find((c) => c.name === 'lysmor')
    const res = lcmd.handler({ agent: agents.a, rawInput: 'on' })
    assert.equal(res.kind, 'success')
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.a).scope, 'bound')
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.b).scope, 'unbound')
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.c).scope, 'unbound')
    assert.equal(hosts.a.lyNames().length, 21)
    assert.deepEqual(hosts.b.lyNames(), [])
    assert.deepEqual(hosts.c.lyNames(), [])
    // a 解绑并释放 primary 后，确定性选举下一个 bound（b，按 sid 字典序）；只有 b active，c 仍零工具
    lcmd.handler({ agent: agents.a, rawInput: 'off' })
    assert.deepEqual(hosts.a.lyNames(), [])
    assert.equal(hosts.b.lyNames().length, 21)
    assert.deepEqual(hosts.c.lyNames(), [])
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.b).scope, 'bound')
    assert.equal(p.seam.exposurePolicy.getAgentState(agents.c).scope, 'unbound')
    assert.equal(hosts.b.getRestrictionCount(), 1)
    assert.equal(hosts.c.getRestrictionCount(), 1)
  } finally { p.cleanup() }
})

test('E2 接线：control 通话开始→agent 可见全部 26 工具（含管理工具），通话结束异步退出控制态后立即收紧回 bound 21', async () => {
  const svc = makeCallServices()
  const p = await loadPlugin({ store: {}, services: svc.services })
  try {
    const hub = p.seam.callHub
    assert.ok(hub, 'callHub 应已初始化并暴露于测试缝')
    const started = await hub.start({ mode: 'voice' })
    assert.equal(started.ok, true)
    const ctlSid = started.controlSid
    assert.ok(ctlSid)
    const host = makeScopedHost(['bash', 'read', ...MANIFEST_NAMES])
    const agent = makeAgent(ctlSid, host)
    await p.emit('agent/created', { agent })
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'control')
    assert.equal(host.getRestrictionCount(), 1)
    assert.equal(host.lyNames().length, 26, 'control 可见全部 26 工具')
    assert.ok(host.lyNames().includes('lysmor_session_update'))
    // 结束通话：onCallEnded 返回后才清 active；微任务重算后控制会话回到 bound（21 个，管理工具隐藏）
    const ended = await hub.end({ callId: started.callId, callToken: started.callToken })
    assert.equal(ended.active, false)
    await new Promise((r) => setImmediate(r))
    assert.equal(p.seam.exposurePolicy.getAgentState(agent).scope, 'bound')
    assert.equal(host.getRestrictionCount(), 1, '结束后必须释放 control 的 allow 交集')
    assert.equal(host.lyNames().length, 21)
    assert.equal(host.lyNames().includes('lysmor_session_update'), false)
  } finally { p.cleanup() }
})

test('E9 接线：/rational 路由 GET/POST 的 primary/active 与统一 sessionView 一致；无主不选举，显式绑定成为 primary，解绑后确定性选举下一个 bound', async () => {
  const p = await loadPlugin({ store: { __primary: '', a: { bound: true, rational: false }, b: { bound: true, rational: false } } })
  try {
    // 无显式 primary：读取路径不自动选举，a/b 虽 bound 但都不 active
    let r = await p.h.call('/__lysmor-companion/rational?session=a', { method: 'GET' })
    assert.equal(r.status, 200)
    assert.equal(r.json.primary, null); assert.equal(r.json.active, false); assert.equal(r.json.bound, true)
    r = await p.h.call('/__lysmor-companion/rational?session=b', { method: 'GET' })
    assert.equal(r.json.primary, null); assert.equal(r.json.active, false); assert.equal(r.json.bound, true)
    // 显式绑定 a（无主时 setBound 写自身为 primary）→ a active，b 仍为附着会话
    r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 'a', bound: true } })
    assert.equal(r.status, 200)
    assert.equal(r.json.primary, 'a'); assert.equal(r.json.active, true); assert.equal(r.json.bound, true)
    r = await p.h.call('/__lysmor-companion/rational?session=b', { method: 'GET' })
    assert.equal(r.json.primary, 'a'); assert.equal(r.json.active, false); assert.equal(r.json.bound, true)
    // 解绑 primary a → 确定性选举 b；a 不再 active
    r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 'a', bound: false } })
    assert.equal(r.status, 200)
    assert.equal(r.json.bound, false); assert.equal(r.json.active, false); assert.equal(r.json.primary, 'b')
    r = await p.h.call('/__lysmor-companion/rational?session=b', { method: 'GET' })
    assert.equal(r.json.primary, 'b'); assert.equal(r.json.active, true); assert.equal(r.json.bound, true)
    // 重新绑定 a（无 takeover）→ 不抢 b；toggle-bound 解绑 a 不影响 primary b
    r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 'a', bound: true } })
    assert.equal(r.json.primary, 'b'); assert.equal(r.json.active, false); assert.equal(r.json.bound, true)
    r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 'a', action: 'toggle-bound' } })
    assert.equal(r.json.primary, 'b'); assert.equal(r.json.active, false); assert.equal(r.json.bound, false)
    // 解绑最后一个 bound b → primary 清空，不再有任何 active
    r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 'b', bound: false } })
    assert.equal(r.json.primary, null); assert.equal(r.json.active, false); assert.equal(r.json.bound, false)
    // 面板状态 /panel 与统一状态同口径
    const panel = await p.h.call('/__lysmor-companion/panel?session=b', { method: 'GET' })
    assert.equal(panel.status, 200)
    assert.equal(panel.json.bound, false)
  } finally { p.cleanup() }
})

test('E9 旧状态迁移：磁盘旧格式缺 __primary 时首次加载确定性补写并落盘，之后才按显式主会话工作', async () => {
  const p = await loadPlugin({ store: { b: { bound: true, rational: false }, a: { bound: true, rational: false } } })
  try {
    const r = await p.h.call('/__lysmor-companion/rational?session=a', { method: 'GET' })
    assert.equal(r.status, 200)
    assert.equal(r.json.primary, 'a', '旧状态无 __primary 时首次加载按 sid 字典序补选')
    assert.equal(r.json.active, true)
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.LYSMOR_COMPANION_DIR, 'session-state.json'), 'utf8'))
    assert.equal(saved.__primary, 'a', '迁移结果必须写回状态文件，避免每次启动重新选举')
    const rb = await p.h.call('/__lysmor-companion/rational?session=b', { method: 'GET' })
    assert.equal(rb.json.primary, 'a'); assert.equal(rb.json.active, false)
  } finally { p.cleanup() }
})

test('E14 /live2d/status：director.stateCount 反映真实状态数（0→N），不再从对象 .length 得 undefined', async () => {
  const p = await loadPlugin({
    store: { __primary: 's1', s1: { bound: true }, s2: { bound: true } },
    config: { live2d: { director: { enabled: true } } },
  })
  try {
    const r0 = await p.h.call('/__lysmor-companion/live2d/status')
    assert.equal(r0.status, 200)
    assert.equal(r0.json.director.stateCount, 0, '尚无状态时 stateCount 为 0 而非 undefined')
    const a1 = makeAgent('s1', null)
    const a2 = makeAgent('s2', null)
    await p.emit('agent/pre-step', { agent: a1, turn: 1, step: 1 }, { kind: 'enter', messages: [] })
    const r1 = await p.h.call('/__lysmor-companion/live2d/status')
    assert.equal(r1.json.director.enabled, true)
    assert.equal(r1.json.director.stateCount, 1)
    // E9：只有 active bound 才进入注入/导演；让 s2 显式接管 primary 后再 pre-step 才产生第二个状态
    const lcmd = p.h.rec.commands.find((c) => c.name === 'lysmor')
    assert.equal(lcmd.handler({ agent: a2, rawInput: 'on --takeover' }).kind, 'success')
    await p.emit('agent/pre-step', { agent: a2, turn: 1, step: 1 }, { kind: 'enter', messages: [] })
    const r2 = await p.h.call('/__lysmor-companion/live2d/status')
    assert.equal(r2.json.director.stateCount, 2)
  } finally { p.cleanup() }
})

test('E3 接线：llm/stream 出站钩子在插件 apply 后生效：文本/权威 block-end 过滤、动作派发；未启用/非 bound/辅助 purpose 原样透传', async () => {
  const p = await loadPlugin({
    store: { __primary: 's1', s1: { bound: true, rational: false }, s2: { bound: true, rational: false }, s3: { bound: true, rational: false } },
    config: { live2d: { inlineMarkers: { enabled: true } } },
  })
  try {
    const agent = makeAgent('s1', makeScopedHost(['bash', ...MANIFEST_NAMES]))
    await p.emit('agent/created', { agent })
    const handlers = p.listeners.get('llm/stream') || []
    assert.equal(handlers.length, 1, '必须注册一个正式 llm/stream waterfall 监听器')
    const handler = handlers[0]
    let tokenFlushed = false
    const rawChunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '你好⟦m: nod amp=0.7' },
      { type: 'text-delta', index: 0, text: '⟧世界' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '你好⟦m: nod amp=0.7⟧世界' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const source = () => (async function* () { for (const c of rawChunks) yield c })()

    const out = []
    for await (const c of handler({ sessionId: 's1', messages: [] }, source)) out.push(c)
    const visible = out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')
    assert.equal(visible, '你好世界')
    assert.equal(out.some((c) => JSON.stringify(c).includes('⟦m:')), false, '所有出站 chunks 不含标记')
    assert.equal(out.find((c) => c.type === 'block-end').block.text, '你好世界')
    const act = await p.h.call('/__lysmor-companion/live2d/actions?since=0&session=s1')
    assert.equal(act.status, 200)
    assert.equal(act.json.features.inlineMarkers, true, '正式钩子安装后 inlineMarkers 如实为 true（非假过滤）')
    assert.equal(act.json.features.inlineHostFilterConfirmed, true)
    const items = Array.isArray(act.json.items) ? act.json.items : []
    assert.ok(items.some((it) => it && it.source === 'inline' && it.op === 'action' && it.action === 'nod'), 'inline 动作经正式钩子派发入队: ' + JSON.stringify(items))

    // 辅助模型调用（带 purpose）不经过滤
    const aux = []
    for await (const c of handler({ sessionId: 's1', purpose: 'live2d-motion-sidecar' }, source)) aux.push(c)
    assert.equal(aux.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好⟦m: nod amp=0.7⟧世界')

    // 未绑定会话不经过滤（未激活）
    const unbound = []
    for await (const c of handler({ sessionId: 's-unbound' }, source)) unbound.push(c)
    assert.equal(unbound.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好⟦m: nod amp=0.7⟧世界')

    // 绑定会话切 rational 后立即不经过滤（scope 门控与 E2 同步一致）
    const r = await p.h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: 's1', rational: true } })
    assert.equal(r.status, 200)
    const rational = []
    for await (const c of handler({ sessionId: 's1' }, source)) rational.push(c)
    assert.equal(rational.filter((c) => c.type === 'text-delta').map((c) => c.text).join(''), '你好⟦m: nod amp=0.7⟧世界')
  } finally { p.cleanup() }
})

test('E3 默认关闭：inlineMarkers 配置默认 false 时钩子原样透传且 features 为 false', async () => {
  const p = await loadPlugin({ store: { s1: { bound: true } } })
  try {
    const agent = makeAgent('s1', makeScopedHost(['bash', ...MANIFEST_NAMES]))
    await p.emit('agent/created', { agent })
    const handler = (p.listeners.get('llm/stream') || [])[0]
    assert.ok(handler)
    const raw = 'raw ⟦m: nod⟧ text'
    const out = []
    for await (const c of handler({ sessionId: 's1' }, () => (async function* () { yield { type: 'text-delta', index: 0, text: raw } })())) out.push(c)
    assert.equal(out[0].text, raw)
    const act = await p.h.call('/__lysmor-companion/live2d/actions?since=0&session=s1')
    assert.equal(act.json.features.inlineMarkers, false)
    assert.equal(act.json.features.inlineMarkersRequested, false)
  } finally { p.cleanup() }
})

test('E3 接线：正式 llm/stream 钩子处理多 text block（交错 delta）与尾部 flush，宿主拿到的块文本/动作均无标记', async () => {
  const p = await loadPlugin({
    store: { __primary: 's1', s1: { bound: true, rational: false } },
    config: { live2d: { inlineMarkers: { enabled: true } } },
  })
  try {
    const agent = makeAgent('s1', makeScopedHost(['bash', ...MANIFEST_NAMES]))
    await p.emit('agent/created', { agent })
    const handler = (p.listeners.get('llm/stream') || [])[0]
    assert.ok(handler)
    const rawChunks = [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'block-start', index: 1, blockType: 'text' },
      { type: 'text-delta', index: 0, text: '甲⟦m: no' },
      { type: 'text-delta', index: 1, text: '乙⟦m: wave⟧丙' },
      { type: 'text-delta', index: 0, text: 'd⟧丁' },
      { type: 'block-end', index: 0, block: { type: 'text', text: '甲⟦m: nod⟧丁' } },
      { type: 'block-end', index: 1, block: { type: 'text', text: '乙⟦m: wave⟧丙' } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]
    const out = []
    for await (const c of handler({ sessionId: 's1', messages: [] }, () => (async function* () { for (const c of rawChunks) yield c })())) out.push(c)
    const visibleOf = (idx) => out.filter((c) => c.type === 'text-delta' && c.index === idx).map((c) => c.text).join('')
    assert.equal(visibleOf(0), '甲丁')
    assert.equal(visibleOf(1), '乙丙')
    assert.deepEqual(out.filter((c) => c.type === 'block-end').map((c) => c.block.text), ['甲丁', '乙丙'])
    assert.equal(JSON.stringify(out).includes('⟦m:'), false)
    const act = await p.h.call('/__lysmor-companion/live2d/actions?since=0&session=s1')
    const items = Array.isArray(act.json.items) ? act.json.items : []
    const ops = items.filter((it) => it && it.source === 'inline' && it.op === 'action').map((it) => it.action)
    assert.ok(ops.includes('nod') && ops.includes('wave'), '两个交错 block 的动作都应入队: ' + JSON.stringify(ops))
  } finally { p.cleanup() }
})
