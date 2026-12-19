/** M3-4 接线回归（设计 §5.3/§5.4/§5.5/§5.6/§3.9/§7.1/§8 S-10/S-17..S-20、§6 F-18/F-19）：
 * 1) config：gate/talk/progress 默认值、数值夹取、字符串布尔、defaultRoute 归一；
 * 2) 分类器：假 llm 服务 → talk/work 路由、modelEnabled=false 不调 llm、规则句不调 llm；
 * 3) T 线：默认关闭 O4 ack、O2 假宿主 ensure/talk/state/talk/probe、复用、T 回复入队、父会话零调用、
 *    pre-step 上下文（TALK_CONTRACT/≤1400/同 decision 去重）、写回豁免、挂断 dispose、热重载复用映射、
 *    T 无响应失败 ack；
 * 4) nudge：开启+短阈值出现 filler、默认关闭永不出现。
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
const loadSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m3-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH
const { TALK_CONTRACT } = await loadSrc('turn/lane.js')

const O4_ACK = '稍等，我手头还在忙，做完再答你'
const TALK_FAIL_ACK = '通话线暂时没有响应，再说一遍好吗'
const NUDGE_TEXT = '还在跑，稍等我一下'

function clone(v) { return JSON.parse(JSON.stringify(v)) }
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function deepMerge(base, patch) {
  const out = clone(base)
  if (!isObj(patch)) return out
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

/** 临时整份配置（基于 DEFAULTS + patch）；只允许写临时目录，结束逐字节恢复。 */
async function withTempConfig(patch, fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'withTempConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const full = deepMerge(deepMerge(cfgMod.DEFAULTS, { model: { provider: '', model: '' } }), patch || {})
    fs.writeFileSync(resolved, JSON.stringify(full, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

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
  const dir = o.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m3-state-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?m3=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  let cleaned = false
  const cleanup = (cleanOpts) => {
    if (cleaned) return
    cleaned = true
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    if (!(cleanOpts && cleanOpts.keepDir)) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } }
  }
  return { h, dir, mod, cleanup, seam: h.ctx.__lysmorTest, services: o.services || {} }
}

function makeParentAgent(sid, events) {
  const evs = Array.isArray(events) ? events : []
  const calls = []
  const agent = {
    id: sid,
    calls,
    session: { id: sid, header: { id: sid }, ownEvents: () => evs },
    inbox: { nextStep: 0, nextTurn: 0 },
    steer(msg) { calls.push({ method: 'steer', msg }) },
    followup(msg) { calls.push({ method: 'followup', msg }) },
    inject(msg) { calls.push({ method: 'inject', msg }) },
    cancel(cause, options) { calls.push({ method: 'cancel', cause, options }) },
  }
  return agent
}

/** 假宿主 agents 服务：按真实宿主契约 agents.create({sessionId, meta, agentOptions}) → {agent, dispose}；
 * get/list 返回真实 Agent（session.header 带 origin/parentSession），restrict 走 agent.ctx tools.restrict({allow})。
 * list 默认像侧栏可见列表那样过滤 side 会话（O2 isolation 可通过）；listIncludesSide:true 模拟真实 registry 全量 list → 诚实退 O4。 */
function makeHost(opts) {
  const o = opts || {}
  const sessions = new Map() // id -> agent
  const callLog = { create: [], restrict: [], dispose: [], followup: [], inject: [], steer: [], cancel: [] }
  const reply = o.reply !== undefined ? o.reply : '我在呢，怎么啦'
  let talkSeq = 0
  let probeSeq = 0
  function makeTalkAgent(id, parentSession) {
    const events = []
    const toolsScoped = {
      restrict(filter) {
        const allow = filter && Array.isArray(filter.allow) ? filter.allow.slice() : filter
        callLog.restrict.push([id, allow])
        return () => {}
      },
    }
    const agent = {
      id,
      session: { id, header: { id, origin: 'side', parentSession }, ownEvents: () => events },
      ctx: {
        get(name) { return name === 'tools' ? toolsScoped : undefined },
        tools: toolsScoped,
      },
      inbox: { nextStep: 0, nextTurn: 0 },
      followup(msg) {
        callLog.followup.push({ id, msg })
        if (typeof o.onFollowup === 'function') o.onFollowup(events, msg, id)
        const text = typeof reply === 'function' ? reply(msg, id) : reply
        if (text !== null && text !== undefined) {
          events.push({ type: 'assistant/message', data: { turn: 1, message: { id: 'am-' + id + '-' + events.length, role: 'assistant', content: [{ type: 'text', text: String(text) }] } } })
        }
      },
      inject(msg) { callLog.inject.push({ id, msg }); return true },
      steer(msg) { callLog.steer.push({ id, msg }) },
      cancel(cause, options) { callLog.cancel.push({ id, cause, options }) },
    }
    sessions.set(id, agent)
    return agent
  }
  const svc = {
    async create(options) {
      const a = options && typeof options === 'object' ? options : {}
      const meta = a.meta && typeof a.meta === 'object' ? { ...a.meta } : {}
      callLog.create.push({ sessionId: a.sessionId, meta, agentOptions: a.agentOptions, raw: a })
      const parent = meta.parentSession
      let id
      if (parent === '__lysmor_talk_probe__') id = 'probe-' + (++probeSeq)
      else id = o.fixedTalkId || ('talk-' + (++talkSeq))
      const agent = makeTalkAgent(id, parent)
      return {
        agent,
        dispose: async () => { callLog.dispose.push(id); sessions.delete(id) },
      }
    },
    get(id) { return sessions.get(id) || null },
    list() {
      const all = [...sessions.values()]
      if (o.listIncludesSide) return all
      return all.filter((a) => !(a.session && a.session.header && a.session.header.origin === 'side'))
    },
    searchSessions() { return [] },
  }
  return { svc, sessions, callLog }
}

async function setupTalkEnv(patch, hostOpts) {
  const sid = 's-m3'
  const parentEvents = [
    { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '帮我把日志整理一下' }] } },
    { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的，我先看看' }] } } },
  ]
  const parent = makeParentAgent(sid, parentEvents)
  const host = makeHost(hostOpts || {})
  host.sessions.set(sid, parent)
  const env = await loadPlugin({
    store: { [sid]: { bound: true, rational: false } },
    services: { agents: host.svc },
  })
  const mode = (m) => env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: m } })
  const state = () => env.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
  const say = (text) => env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text } })
  const queue = () => env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid), { method: 'GET' })
  return { sid, parent, host, env, mode, state, say, queue }
}

function readOutbox(dir) {
  const shard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
  try { return fs.readFileSync(shard, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] }
}
function wait(ms) { return new Promise((r) => setTimeout(r, ms)) }

// ── 1. config ───────────────────────────────────────────────────────────────

test('config：M3 gate/talk/progress 默认值齐全（开关默认口径）', () => {
  const d = cfgMod.DEFAULTS
  assert.deepEqual(d.gate, { enabled: true, modelEnabled: true, modelBudgetMs: 250, minConfidence: 0.6, defaultRoute: 'work', reorderWindowMs: 300 })
  assert.deepEqual(d.talk, { enabled: false, carrier: 'probe', maxTokens: 160, firstAudioBudgetMs: 1200 })
  assert.deepEqual(d.progress, { nudgeEnabled: false, nudgeAfterMs: 20000, nudgeEveryMs: 30000 })
})

test('config：M3 数值夹取、字符串布尔归一、defaultRoute 非法归一 work 并留 fixes', () => {
  const r = cfgMod.normalizeConfig({
    gate: { modelEnabled: 'false', modelBudgetMs: 5, minConfidence: 2, defaultRoute: 'bogus' },
    talk: { enabled: 'true', maxTokens: 1, firstAudioBudgetMs: 99999 },
    progress: { nudgeEnabled: '0', nudgeAfterMs: 1, nudgeEveryMs: 999999 },
  })
  assert.equal(r.config.gate.modelEnabled, false)
  assert.equal(r.config.gate.modelBudgetMs, 10)
  assert.equal(r.config.gate.minConfidence, 1)
  assert.equal(r.config.gate.defaultRoute, 'work')
  assert.equal(r.config.talk.enabled, true)
  assert.equal(r.config.talk.maxTokens, 16)
  assert.equal(r.config.talk.firstAudioBudgetMs, 10000)
  assert.equal(r.config.progress.nudgeEnabled, false)
  assert.equal(r.config.progress.nudgeAfterMs, 1000)
  assert.equal(r.config.progress.nudgeEveryMs, 600000)
  assert.ok(r.fixes.some((f) => f.key === 'gate.defaultRoute' && f.from === 'bogus' && f.to === 'work'))
  assert.ok(r.fixes.some((f) => f.key === 'gate.modelEnabled' && f.to === false))
  const hi = cfgMod.normalizeConfig({ gate: { modelBudgetMs: 9999, minConfidence: -1 }, talk: { maxTokens: 5000, firstAudioBudgetMs: 1000 }, progress: { nudgeAfterMs: 0, nudgeEveryMs: 0 } })
  assert.equal(hi.config.gate.modelBudgetMs, 2000)
  assert.equal(hi.config.gate.minConfidence, 0)
  assert.equal(hi.config.talk.maxTokens, 1000)
  assert.equal(hi.config.talk.firstAudioBudgetMs, 1000)
  assert.equal(hi.config.progress.nudgeAfterMs, 1000)
  assert.equal(hi.config.progress.nudgeEveryMs, 1000)
  const okRoute = cfgMod.normalizeConfig({ gate: { defaultRoute: 'talk' } })
  assert.equal(okRoute.config.gate.defaultRoute, 'talk')
  assert.deepEqual(okRoute.fixes, [])
})

// ── 2. 分类器接入 ───────────────────────────────────────────────────────────

test('分类器：假 llm 返回 talk → /voice/say route.source=model/route=talk；talk 默认关闭则 O4 work ack', async () => {
  await withTempConfig({ model: { provider: 'fake', model: 'm' }, talk: { enabled: false } }, async () => {
    const sid = 's-cls-talk'
    const parent = makeParentAgent(sid)
    const llm = { calls: 0, args: [], async *stream(req) { this.calls += 1; this.args.push(req); yield { type: 'text-delta', text: '{"route":"talk","confidence":0.9,"why":"闲聊"}' }; yield { type: 'finish' } } }
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) }, llm } })
    try {
      const r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '你喜欢猫吗' } })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'talk')
      assert.equal(r.json.route.source, 'model')
      assert.equal(r.json.route.confidence, 0.9)
      assert.equal(llm.calls, 1, '模型分类应调用一次 llm.stream')
      assert.equal(llm.args[0].purpose, 'route')
      assert.equal(llm.args[0].maxTokens, 20, 'H-1：分类请求必须带 maxTokens:20')
      assert.equal(llm.args[0].provider, 'fake')
      assert.equal(llm.args[0].model, 'm')
      assert.equal(r.json.lane, 'work')
      assert.equal(r.json.talk.ok, false)
      assert.equal(r.json.talk.reason, 'no-talk-lane')
      assert.equal(r.json.ack, O4_ACK)
      assert.equal(parent.calls.length, 0, 'talk 路由零 W agent 调用')
    } finally { env.cleanup() }
  })
})

test('分类器：假 llm 返回 work → /voice/say route.source=model、work→steer 被调', async () => {
  await withTempConfig({ model: { provider: 'fake', model: 'm' } }, async () => {
    const sid = 's-cls-work'
    const parent = makeParentAgent(sid)
    const llm = { calls: 0, async *stream() { this.calls += 1; yield { type: 'text-delta', text: '{"route":"work","confidence":0.88,"why":"任务"}' }; yield { type: 'finish' } } }
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) }, llm } })
    try {
      const r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '你喜欢猫吗', utteranceId: 'u-m' } })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'work')
      assert.equal(r.json.route.source, 'model')
      assert.equal(r.json.route.level, 'L1')
      assert.equal(llm.calls, 1)
      assert.equal(r.json.admission.action, 'steer')
      assert.equal(parent.calls.length, 1)
      assert.equal(parent.calls[0].method, 'steer')
    } finally { env.cleanup() }
  })
})

test('分类器：gate.modelEnabled=false → 不调 llm、规则 null 回默认 work/L1；规则句「停」不调 llm', async () => {
  await withTempConfig({ model: { provider: 'fake', model: 'm' }, gate: { enabled: true, modelEnabled: false } }, async () => {
    const sid = 's-cls-off'
    const parent = makeParentAgent(sid)
    const llm = { calls: 0, async *stream() { this.calls += 1; yield { type: 'text-delta', text: '{"route":"talk","confidence":0.9,"why":"闲聊"}' } } }
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) }, llm } })
    try {
      const r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '你喜欢猫吗' } })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'work')
      assert.equal(r.json.route.source, 'default')
      assert.equal(r.json.route.level, 'L1')
      assert.equal(llm.calls, 0, 'modelEnabled=false 时不得调用 llm')
      assert.equal(parent.calls.filter((c) => c.method === 'steer').length, 1)
      const stop = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '停' } })
      assert.equal(stop.status, 200, stop.body)
      assert.equal(stop.json.route.route, 'stop')
      assert.equal(stop.json.route.source, 'rule')
      assert.equal(llm.calls, 0, '规则命中不调用 llm')
      assert.equal(parent.calls.filter((c) => c.method === 'cancel').length, 1)
    } finally { env.cleanup() }
  })
})

// ── 3. T 线（O4 / O2）───────────────────────────────────────────────────────

test('T 默认关闭（O4）：talk 路由 → lane=work、固定 O4 ack、父 agent 零调用；/talk/state enabled:false、非 GET 405', async () => {
  await withTempConfig({ talk: { enabled: false } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'talk', '寒暄应判 talk：' + r.body)
      assert.equal(r.json.lane, 'work')
      assert.deepEqual(r.json.talk, { ok: false, reason: 'no-talk-lane' })
      assert.equal(r.json.ack, O4_ACK)
      assert.equal(t.parent.calls.length, 0, '零 W agent 调用')
      assert.equal(t.host.callLog.create.length, 0, 'talk 关闭不得建 T 会话')
      const st = await t.state()
      assert.equal(st.status, 200)
      assert.equal(st.json.ok, true)
      assert.equal(st.json.enabled, false)
      assert.equal(st.json.carrier, 'O4')
      assert.equal(st.json.fallback, true)
      assert.equal(st.json.talkSessionId, null)
      assert.ok(Array.isArray(st.json.probes && st.json.probes.checks), '/talk/state 应暴露 5 项探针 checks')
      assert.deepEqual(st.json.probes.checks.map((c) => c.id), ['capability', 'isolation', 'restrict', 'lifecycle', 'writebackExempt'])
      assert.ok(st.json.probes.checks.every((c) => typeof c.ok === 'boolean'))
      const bad = await t.env.h.call('/__lysmor-companion/talk/state', { method: 'POST' })
      assert.equal(bad.status, 405)
    } finally { t.env.cleanup() }
  })
})

test('T 启用 + 假宿主 O2：通话开始 ensure 建 talk-1、restrictTools 收到 []、talk/state O2、talk/probe 事件无正文', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      const events = []
      t.env.seam.eventBus.subscribe((e) => events.push(e))
      const on = await t.mode('voice')
      assert.equal(on.status, 200, on.body)
      const st = await t.state()
      assert.equal(st.json.enabled, true)
      assert.equal(st.json.carrier, 'O2')
      assert.equal(st.json.fallback, false)
      assert.equal(st.json.talkSessionId, 'talk-1')
      assert.ok(st.json.probes && typeof st.json.probes === 'object')
      assert.ok(Array.isArray(st.json.probes.checks), '/talk/state 应暴露 5 项探针 checks')
      assert.deepEqual(st.json.probes.checks.map((c) => c.id), ['capability', 'isolation', 'restrict', 'lifecycle', 'writebackExempt'])
      assert.ok(st.json.probes.checks.every((c) => typeof c.ok === 'boolean' && c.ok === true), 'O2 全部检查通过：' + JSON.stringify(st.json.probes.checks))
      assert.equal(st.json.probes.carrier, 'O2')
      assert.equal(st.json.probes.fallback, false)
      const forParent = t.host.callLog.create.filter((a) => a && a.meta && a.meta.parentSession === t.sid)
      assert.equal(forParent.length, 1, '只为 parent 建一次 T')
      assert.equal(forParent[0].meta.origin, 'side')
      assert.equal(forParent[0].meta.parentSession, t.sid)
      assert.equal(forParent[0].meta.origin, 'side')
      assert.equal(typeof forParent[0].sessionId, 'string')
      assert.ok(forParent[0].sessionId.length > 0, '真实 agents.create 必须传 sessionId')
      assert.ok(t.host.callLog.restrict.some((c) => c[0] === 'talk-1' && Array.isArray(c[1]) && c[1].length === 0), 'restrictTools(talk-1, []) 必须被调：' + JSON.stringify(t.host.callLog.restrict))
      const probeEv = events.find((e) => e.type === 'talk/probe')
      assert.ok(probeEv, '必须发布 talk/probe 事件')
      assert.equal(probeEv.payload.carrier, 'O2')
      assert.equal(probeEv.payload.ok, true)
      assert.equal(probeEv.payload.enabled, true)
      assert.equal(probeEv.payload.fallback, false)
      assert.ok(!('text' in probeEv.payload) && !('content' in probeEv.payload), '事件不含正文')
      assert.ok(!JSON.stringify(probeEv).includes(TALK_CONTRACT))
    } finally { t.env.cleanup() }
  })
})

test('T 复用：再次通话/ensure 复用 talk-1、不新建第二个 T', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const on2 = await t.mode('voice')
      assert.equal(on2.status, 200)
      const st2 = await t.state()
      assert.equal(st2.json.talkSessionId, 'talk-1')
      const forParent = t.host.callLog.create.filter((a) => a && a.meta && a.meta.parentSession === t.sid)
      assert.equal(forParent.length, 1, '复用不新建')
      assert.ok(st2.json.probes.reused >= 1)
    } finally { t.env.cleanup() }
  })
})

test('T /voice/say：闲聊由 T 回复并入 /voice/queue（lane talk）；父会话零 steer/followup/inject/cancel', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, { reply: '我在呢，怎么啦' })
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'talk')
      assert.equal(r.json.lane, 'talk')
      assert.equal(r.json.talk.ok, true)
      assert.equal(r.json.talk.text, '我在呢，怎么啦')
      assert.equal(typeof r.json.talk.latencyMs, 'number')
      assert.equal(r.json.ack, null)
      assert.equal(t.parent.calls.length, 0, '父会话零 W 调用')
      assert.equal(t.host.callLog.followup.length, 1, 'T 会话 followup 一次')
      const sent = t.host.callLog.followup[0].msg
      assert.equal(sent.role, 'user')
      assert.equal(sent.source.kind, 'plugin:dsh-lysmor-companion/talk')
      assert.ok(sent.content[0].text.includes(TALK_CONTRACT), '发给 T 的 system 含契约')
      assert.ok(sent.content[0].text.includes('用户：你好呀'))
      const q = await t.queue()
      const item = q.json.items.find((x) => x && x.lane === 'talk')
      assert.ok(item, '/voice/queue 应出现 T 回复：' + q.body)
      assert.equal(item.text, '我在呢，怎么啦')
      assert.equal(item.kind, 'chat')
      assert.match(String(item.id), /^sp-\d+$/)
    } finally { t.env.cleanup() }
  })
})

test('T pre-step：talk 会话注入 talk-context volatile（含 TALK_CONTRACT、≤1400 字、不要求 talk 自己 bound、同 decision 不重复）', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const talkAgent = t.host.sessions.get('talk-1')
      assert.ok(talkAgent)
      const evs = talkAgent.session.ownEvents()
      evs.push({ type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '今天过得怎么样' }] } })
      evs.push({ type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '挺好的呀' }] } } })
      const decision = { kind: 'enter', messages: [{ id: 'orig', role: 'user', content: [{ type: 'text', text: '你好' }] }] }
      await t.env.h.ctx.emit('agent/pre-step', { agent: talkAgent, turn: 5 }, decision)
      const ctxMsgs = decision.messages.filter((m) => m && m.source && m.source.kind === 'plugin:dsh-lysmor-companion/talk-context')
      assert.equal(ctxMsgs.length, 1, '应注入一条 talk-context')
      const msg = ctxMsgs[0]
      assert.equal(msg.id, 'lysmor-talk-ctx-5')
      assert.equal(msg.role, 'user')
      const text = msg.content[0].text
      assert.ok(text.includes(TALK_CONTRACT), '必须含 TALK_CONTRACT')
      assert.ok(text.includes('小满'), '必须含固定 persona')
      assert.ok(text.length <= 1400, '上下文总预算 ≤1400，实际 ' + text.length)
      assert.ok(text.includes('今天过得怎么样') || text.includes('挺好的呀'), '窗口含最近对话')
      assert.equal(typeof t.env.seam.cache.injections.find((x) => x.kind === 'talk-context')?.hash, 'string')
      // 同一 decision 再次经过 pre-step：同 hash 同 id 不重复追加
      await t.env.h.ctx.emit('agent/pre-step', { agent: talkAgent, turn: 5 }, decision)
      assert.equal(decision.messages.filter((m) => m && m.source && m.source.kind === 'plugin:dsh-lysmor-companion/talk-context').length, 1)
    } finally { t.env.cleanup() }
  })
})

test('T 写回豁免：talk 会话 turn-stopping 与 turn/end(aborted) 都不写 outbox/鱼脑', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const talkAgent = t.host.sessions.get('talk-1')
      await t.env.h.ctx.emit('agent/turn-stopping', { agent: talkAgent, turn: 1 })
      await t.env.h.ctx.emit('session/event', talkAgent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
      await wait(30)
      assert.deepEqual(readOutbox(t.env.dir), [], 'T 轮次不得写 outbox')
      assert.equal(t.env.seam.sayDiag.abortEvents, 0, 'T 的 aborted 不进入 W 写回入口')
      const keys = [...t.env.seam.writebackDone.keys()]
      assert.ok(!keys.some((k) => String(k).startsWith('talk-1|')), '不得为 T 记写回账本')
      assert.equal(t.parent.calls.length, 0)
    } finally { t.env.cleanup() }
  })
})

test('T 挂断：voice→off 释放 lease 并 adapter.dispose(talk-1)；talk/state 清空、映射清除', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {})
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const off = await t.mode('off')
      assert.equal(off.status, 200, off.body)
      assert.ok(t.host.callLog.dispose.includes('talk-1'), '挂断必须 dispose talk-1：' + JSON.stringify(t.host.callLog.dispose))
      const st = await t.state()
      assert.equal(st.json.talkSessionId, null)
      assert.equal(st.json.carrier, 'O4')
      assert.equal(st.json.enabled, false)
      assert.equal(st.json.fallback, true)
      const mapFile = path.join(t.env.dir, 'talk-lane.json')
      assert.ok(fs.existsSync(mapFile), '映射文件存在')
      const saved = JSON.parse(fs.readFileSync(mapFile, 'utf8'))
      assert.equal(saved.version, 1)
      assert.equal(saved.mappings[t.sid], undefined, '挂断清除映射')
    } finally { t.env.cleanup() }
  })
})

test('T 无响应（空回复/超时）：响应 ack 固定失败短语、talk.ok=false、不调 W', async () => {
  await withTempConfig({ talk: { enabled: true, firstAudioBudgetMs: 200 } }, async () => {
    const t = await setupTalkEnv({}, { reply: null })
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.route.route, 'talk')
      assert.equal(r.json.lane, 'talk')
      assert.equal(r.json.talk.ok, false)
      assert.ok(['timeout', 'empty', 'error'].includes(r.json.talk.reason), '失败原因：' + JSON.stringify(r.json.talk))
      assert.equal(r.json.ack, TALK_FAIL_ACK)
      assert.equal(t.parent.calls.length, 0, 'T 失败也不得调用 W')
      const q = await t.queue()
      assert.equal(q.json.items.filter((x) => x && x.lane === 'talk').length, 0, '无回复不入队')
    } finally { t.env.cleanup() }
  })
})

test('T 热重载：同 STATE_DIR 再次 apply → 复用持久化映射 talk-1，不新建第二个 T', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const sid = 's-hot'
    const parent = makeParentAgent(sid)
    const host = makeHost({})
    host.sessions.set(sid, parent)
    const store = { [sid]: { bound: true, rational: false } }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m3-hot-'))
    const env1 = await loadPlugin({ dir, store, services: { agents: host.svc } })
    let env2 = null
    try {
      await env1.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      const st1 = await env1.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
      assert.equal(st1.json.talkSessionId, 'talk-1')
      assert.equal(host.callLog.create.filter((a) => a && a.meta && a.meta.parentSession === sid).length, 1)
      const mapFile = path.join(dir, 'talk-lane.json')
      assert.equal(JSON.parse(fs.readFileSync(mapFile, 'utf8')).mappings[sid], 'talk-1')
      env1.cleanup({ keepDir: true })
      env2 = await loadPlugin({ dir, store, services: { agents: host.svc } })
      await env2.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      const st2 = await env2.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
      assert.equal(st2.json.talkSessionId, 'talk-1', '热重载后复用旧 T')
      assert.equal(host.callLog.create.filter((a) => a && a.meta && a.meta.parentSession === sid).length, 1, '不新建第二个 T')
      assert.ok(host.sessions.get('talk-1') != null, '旧 T 仍存在')
    } finally {
      try { env1.cleanup({ keepDir: true }) } catch { /* ignore */ }
      try { if (env2) env2.cleanup() } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })
})

// ── 4. nudge ────────────────────────────────────────────────────────────────

test('nudge 开启 + 短阈值：工具静默 ~1.3s 后 /voice/queue 出现 filler「还在跑，稍等我一下」，不碰 agent/写回', async () => {
  await withTempConfig({ progress: { nudgeEnabled: true, nudgeAfterMs: 1000, nudgeEveryMs: 1000 }, voice: { enabled: true, autoSpeak: true } }, async () => {
    const sid = 's-nudge-on'
    const parent = makeParentAgent(sid)
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) } } })
    try {
      const on = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      assert.equal(on.status, 200, on.body)
      const session = { header: { id: sid } }
      await env.h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
      await env.h.ctx.emit('session/event', session, { type: 'tool/call', data: { turn: 1, step: 1, name: 'bash' } })
      await wait(1300)
      const q = await env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid), { method: 'GET' })
      const fillers = q.json.items.filter((x) => x && x.kind === 'filler')
      assert.ok(fillers.length >= 1, '应出现 filler：' + q.body)
      assert.equal(fillers[0].text, NUDGE_TEXT)
      assert.match(String(fillers[0].id), /^nudge-\d+$/)
      assert.equal(typeof fillers[0].seq, 'number')
      assert.equal(parent.calls.length, 0, 'nudge 不进对话/不碰 agent')
      assert.deepEqual(readOutbox(env.dir), [], 'nudge 不写记忆/outbox')
    } finally { env.cleanup() }
  })
})

test('nudge 默认关闭：同样等待 1.3s 不出现 filler', async () => {
  await withTempConfig({ progress: { nudgeEnabled: false, nudgeAfterMs: 1000, nudgeEveryMs: 1000 }, voice: { enabled: true, autoSpeak: true } }, async () => {
    const sid = 's-nudge-off'
    const parent = makeParentAgent(sid)
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) } } })
    try {
      const on = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      assert.equal(on.status, 200, on.body)
      const session = { header: { id: sid } }
      await env.h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
      await env.h.ctx.emit('session/event', session, { type: 'tool/call', data: { turn: 1, step: 1, name: 'bash' } })
      await wait(1300)
      const q = await env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid), { method: 'GET' })
      assert.equal(q.json.items.filter((x) => x && x.kind === 'filler').length, 0, '默认关闭永不触发：' + q.body)
    } finally { env.cleanup() }
  })
})

test('H-3 真实契约：list 含 side 会话时 O2 isolation 失败 → 诚实退 O4；失败 checks 5 项仍暴露', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, { listIncludesSide: true })
    try {
      await t.mode('voice')
      const st = await t.state()
      assert.equal(st.status, 200, st.body)
      assert.equal(st.json.carrier, 'O4')
      assert.equal(st.json.fallback, true)
      assert.equal(st.json.talkSessionId, null)
      assert.ok(st.json.reasons.some((r) => String(r).includes('O2.isolation')), '应记录 O2 isolation 失败原因：' + JSON.stringify(st.json.reasons))
      assert.ok(Array.isArray(st.json.probes && st.json.probes.checks), '失败时也要有 5 项 checks')
      assert.equal(st.json.probes.checks.length, 5)
      assert.ok(st.json.probes.checks.every((c) => typeof c.ok === 'boolean'))
      assert.ok(st.json.probes.checks.some((c) => c.ok === false), '失败候选至少一项 false')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.lane, 'work')
      assert.equal(r.json.ack, O4_ACK)
      assert.equal(t.parent.calls.length, 0)
    } finally { t.env.cleanup() }
  })
})

test('B-1 负控：T ownEvents 出现 tool/call → talk.ok=false reason tool-violation、正文不入队、toolViolations=1', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {
      reply: '这是带工具调用的回答',
      onFollowup(events) { events.push({ type: 'tool/call', data: { turn: 1, step: 1, name: 'secret_tool', arguments: '{}' } }) },
    })
    try {
      await t.mode('voice')
      assert.equal((await t.state()).json.talkSessionId, 'talk-1')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.lane, 'talk')
      assert.equal(r.json.talk.ok, false)
      assert.equal(r.json.talk.reason, 'tool-violation')
      const q = await t.queue()
      assert.equal(q.json.items.filter((x) => x && x.lane === 'talk').length, 0, '工具违规正文不得入队：' + q.body)
      assert.ok(!JSON.stringify(q.json).includes('这是带工具调用的回答'))
      const st = await t.state()
      assert.equal(st.json.probes.toolViolations, 1)
      assert.equal(t.parent.calls.length, 0, '父会话零 W 调用')
    } finally { t.env.cleanup() }
  })
})

test('B-1 负控：assistant message 带 toolCalls 数组 → tool-violation、不入队', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const t = await setupTalkEnv({}, {
      reply: null,
      onFollowup(events) {
        events.push({ type: 'assistant/message', data: { turn: 1, message: { id: 'am-tool', role: 'assistant', content: [{ type: 'text', text: '工具调用正文' }], toolCalls: [{ id: 'tc1', name: 'bash' }] } } })
      },
    })
    try {
      await t.mode('voice')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.lane, 'talk')
      assert.equal(r.json.talk.ok, false)
      assert.equal(r.json.talk.reason, 'tool-violation')
      const q = await t.queue()
      assert.equal(q.json.items.filter((x) => x && x.lane === 'talk').length, 0)
      assert.ok(!JSON.stringify(q.json).includes('工具调用正文'))
      assert.equal((await t.state()).json.probes.toolViolations, 1)
      assert.equal(t.parent.calls.length, 0)
    } finally { t.env.cleanup() }
  })
})

test('H-2 单一朗读出口：T 回复只入父会话 lane talk 队列；T 自身流式/轮末/挂断无残留', async () => {
  await withTempConfig({ talk: { enabled: true }, voice: { enabled: true, autoSpeak: true } }, async () => {
    const t = await setupTalkEnv({}, { reply: '我在呢，怎么啦' })
    try {
      const seen = []
      t.env.seam.eventBus.subscribe((e) => seen.push(e))
      await t.mode('voice')
      const r = await t.say('你好呀')
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.talk.ok, true)
      const talkAgent = t.host.sessions.get('talk-1')
      assert.ok(talkAgent)
      // T 自己的流式帧与轮末：都不能入 talk-1 队列（否则客户端轮询父会话永远看不到）
      await t.env.h.ctx.emit('agent/assistant-stream', { agent: talkAgent, frame: { type: 'start', attemptId: 'ta-1', turn: 2 } })
      await t.env.h.ctx.emit('agent/assistant-stream', { agent: talkAgent, frame: { type: 'chunk', attemptId: 'ta-1', chunk: { type: 'text-delta', text: 'T流式自言自语。' } } })
      await t.env.h.ctx.emit('agent/assistant-stream', { agent: talkAgent, frame: { type: 'end', attemptId: 'ta-1', turn: 2 } })
      await t.env.h.ctx.emit('agent/turn-stopping', { agent: talkAgent, turn: 1 })
      await wait(80)
      const tq = await t.env.h.call('/__lysmor-companion/voice/queue?session=talk-1', { method: 'GET' })
      assert.equal((tq.json.items || []).filter((x) => x && !x.cut && x.text).length, 0, 'talk-1 队列不得有朗读项：' + tq.body)
      assert.equal(seen.filter((e) => e && e.session === 'talk-1' && e.type === 'speech/queued').length, 0, 'talk-1 不得有 speech/queued 事件')
      assert.equal(seen.filter((e) => e && e.session === 'talk-1' && e.type === 'work/final').length, 0, 'talk-1 不得发布 work/final')
      const pq = await t.queue()
      const talkItems = pq.json.items.filter((x) => x && x.lane === 'talk')
      assert.equal(talkItems.length, 1, '父队列恰有一条 T 回复：' + pq.body)
      assert.equal(talkItems[0].kind, 'chat')
      assert.equal(talkItems[0].text, '我在呢，怎么啦')
      assert.equal(pq.json.items.filter((x) => x && x.lane === 'work').length, 0, '不得出现 work lane 入队')
      const off = await t.mode('off')
      assert.equal(off.status, 200, off.body)
      await wait(40)
      const tq2 = await t.env.h.call('/__lysmor-companion/voice/queue?session=talk-1', { method: 'GET' })
      assert.equal((tq2.json.items || []).filter((x) => x && x.text).length, 0, '挂断后 talk-1 仍无残留')
    } finally { t.env.cleanup() }
  })
})

test('M-2 映射文件损坏：备份 .bad、safeLog 告警、/talk/state 暴露 persistWarning/degraded，重建后映射有效', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const sid = 's-corrupt'
    const parent = makeParentAgent(sid)
    const host = makeHost({})
    host.sessions.set(sid, parent)
    const store = { [sid]: { bound: true, rational: false } }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m3-corrupt-'))
    fs.writeFileSync(path.join(dir, 'talk-lane.json'), '{broken json', 'utf8')
    const env = await loadPlugin({ dir, store, services: { agents: host.svc } })
    try {
      await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      const st = await env.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
      assert.equal(st.status, 200, st.body)
      assert.equal(st.json.talkSessionId, 'talk-1')
      assert.ok(st.json.persistWarning && String(st.json.persistWarning).length > 0, '/talk/state 应暴露 persistWarning：' + st.body)
      assert.equal(st.json.degraded, true, '损坏降级应标 degraded')
      assert.ok(fs.existsSync(path.join(dir, 'talk-lane.json.bad')), '坏文件应备份为 talk-lane.json.bad')
      const saved = JSON.parse(fs.readFileSync(path.join(dir, 'talk-lane.json'), 'utf8'))
      assert.equal(saved.mappings[sid], 'talk-1', '重建后的映射应有效')
    } finally {
      try { env.cleanup() } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })
})

test('M-2 映射落盘失败：/talk/state 暴露 persistError 且 degraded:true', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const sid = 's-persist-fail'
    const parent = makeParentAgent(sid)
    const host = makeHost({})
    host.sessions.set(sid, parent)
    const store = { [sid]: { bound: true, rational: false } }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m3-pfail-'))
    fs.mkdirSync(path.join(dir, 'talk-lane.json'), { recursive: true })
    const env = await loadPlugin({ dir, store, services: { agents: host.svc } })
    try {
      const on = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      assert.equal(on.status, 200, on.body)
      const st = await env.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
      assert.equal(st.status, 200, st.body)
      assert.equal(st.json.talkSessionId, 'talk-1')
      assert.ok(st.json.persistError && String(st.json.persistError).length > 0, '/talk/state 应暴露 persistError：' + st.body)
      assert.equal(st.json.degraded, true)
    } finally {
      try { env.cleanup() } catch { /* ignore */ }
      try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
  })
})

test('M-3 写回豁免判别力：talk-1 同时登记为 bound/active 时 turn-stopping 与 aborted 仍不写 outbox；父会话正常写回', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const sid = 's-m3-bound'
    const parentEvents = [
      { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '帮我把日志整理一下' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的，我先看看' }] } } },
    ]
    const parent = makeParentAgent(sid, parentEvents)
    const host = makeHost({ fixedTalkId: 'talk-1' })
    host.sessions.set(sid, parent)
    const store = { [sid]: { bound: true, rational: false }, 'talk-1': { bound: true, rational: false } }
    const env = await loadPlugin({ store, services: { agents: host.svc } })
    try {
      const on = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      assert.equal(on.status, 200, on.body)
      assert.equal((await env.h.call('/__lysmor-companion/talk/state', { method: 'GET' })).json.talkSessionId, 'talk-1')
      const talkAgent = host.sessions.get('talk-1')
      const evs = talkAgent.session.ownEvents()
      evs.push({ type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: 'T里说的话' }] } })
      evs.push({ type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'T里答的话' }] } } })
      await env.h.ctx.emit('agent/turn-stopping', { agent: talkAgent, turn: 1 })
      await env.h.ctx.emit('session/event', talkAgent.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
      await wait(50)
      assert.deepEqual(readOutbox(env.dir), [], '即使 talk-1 bound/active 也不得写 outbox（显式 isTalk 守卫承载豁免）')
      assert.equal(env.seam.sayDiag.abortEvents, 0, 'talk-1 不得进入 W 的 aborted 写回入口')
      assert.ok(![...env.seam.writebackDone.keys()].some((k) => String(k).startsWith('talk-1|')))
      // 父会话（同样 active）正常写回，证明不是写回整体失效
      await env.h.ctx.emit('agent/turn-stopping', { agent: parent, turn: 1 })
      await wait(80)
      const outbox = readOutbox(env.dir)
      assert.equal(outbox.length, 1, '父会话应正常写回一条：' + JSON.stringify(outbox))
      assert.equal(outbox[0].sid, sid)
      assert.equal(outbox[0].source, 'text')
      assert.ok(String(outbox[0].assistant).includes('好的，我先看看'))
    } finally { env.cleanup() }
  })
})

test('L-2 nudge 门禁：未处于 voice 通话模式的活跃会话不排 filler', async () => {
  await withTempConfig({ progress: { nudgeEnabled: true, nudgeAfterMs: 1000, nudgeEveryMs: 1000 }, voice: { enabled: true, autoSpeak: true } }, async () => {
    const sid = 's-nudge-novoice'
    const parent = makeParentAgent(sid)
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? parent : null) } } })
    try {
      const session = { header: { id: sid } }
      await env.h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
      await env.h.ctx.emit('session/event', session, { type: 'tool/call', data: { turn: 1, step: 1, name: 'bash' } })
      await wait(1200)
      const q = await env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid), { method: 'GET' })
      assert.equal(q.json.items.filter((x) => x && x.kind === 'filler').length, 0, '未通话会话不排 filler：' + q.body)
    } finally { env.cleanup() }
  })
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
