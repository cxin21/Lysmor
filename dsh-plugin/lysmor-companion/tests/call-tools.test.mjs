import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCallToolHandlers, CALL_TOOL_DEFS } from '../src/call-tools.js'

function makeCtx(overrides = {}) {
  const calls = { create: [], selectModel: [], modelSelect: [], rename: [], prompt: [], list: [] }
  const ctlDir = overrides.ctlDir || path.join(os.tmpdir(), 'lysmor-tools-' + process.pid, 'workspaces', 'Lysmor-Sessions')
  const wsMain = {
    id: 'ws-main', title: 'Main', path: 'D:/proj/Main', sessionIds: ['s1', 's2'],
    getSessionHeaders() { return [{ id: 's1', agentPreset: 'dev' }, { id: 's2', agentPreset: 'default' }] },
  }
  const wsLys = { id: 'ws-lys', title: 'Lysmor-Sessions', path: ctlDir, sessionIds: ['c1'], getSessionHeaders() { return [{ id: 'c1', agentPreset: 'default' }] } }
  const workspaces = overrides.workspaces || [wsMain, wsLys]
  const summaries = overrides.summaries || [
    { sessionId: 's1', updatedAt: 300, running: true, blank: false, agentAvailable: true, projections: { values: { title: '修复登录' } } },
    { sessionId: 's2', updatedAt: 200, running: false, blank: false, agentAvailable: true, projections: { values: { title: null } } },
    { sessionId: 'c1', updatedAt: 400, running: false, blank: true, agentAvailable: true, projections: { values: { title: '语音通话 · 15:00' } } },
    { sessionId: 'orphan', updatedAt: 100, running: false, blank: false, agentAvailable: false, origin: 'subagent', projections: { values: { title: 'sub' } } },
  ]
  const reg = { list() { return workspaces }, get(id) { return workspaces.find(w => w.id === id) } }
  const sc = overrides.sc || {
    async list() { calls.list.push(1); return { items: summaries } },
    async create(req) { calls.create.push(req); return { sessionId: 's-new', agentPreset: req.agentPreset || 'default' } },
    async resolveAgent(sid) { return { agent: { id: sid, model: { async select(sel) { calls.modelSelect.push(sel) } } } } },
    async selectModel(req) { calls.selectModel.push(req); return { selected: req } },
    async rename(req) { calls.rename.push(req); return { title: req.title, seq: 1 } },
    async prompt(req, signal) {
      if (!signal || typeof signal.throwIfAborted !== 'function') throw new Error('signal required')
      calls.prompt.push(req)
      if (overrides.failPrompt) throw new Error('prompt boom')
      return { accepted: true }
    },
  }
  const providers = overrides.providers || [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'other', displayName: 'Other' }]
  const modelsBy = overrides.modelsBy || {
    deepseek: [{ id: 'chat', name: 'Chat' }, { id: 'reasoner', name: 'Reasoner' }],
    other: [{ id: 'chat', name: 'Chat' }, { id: 'other-model', name: 'Other Model' }],
  }
  const llm = overrides.llm || {
    listProviders() { return providers },
    async listModels(pid) {
      if (modelsBy[pid] instanceof Error) throw modelsBy[pid]
      return modelsBy[pid] || []
    },
    async resolveCallConfig(sel) {
      if (sel.model === 'bad-config') throw new Error('bad model config')
      return sel
    },
  }
  const presets = overrides.presets || [{ id: 'default', name: '默认' }, { id: 'dev', name: '开发' }, { id: 'broken', name: '坏预设', broken: 'missing dependency' }]
  const ctx = {
    get(name) {
      if (overrides.missing && overrides.missing.includes(name)) return null
      if (name === 'workspaceRegistry') return reg
      if (name === 'sessionController') return sc
      if (name === 'llm') return llm
      if (name === 'agentPresets') return { list: async () => presets }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek', model: 'chat', reasoningEffort: 'high' }) }
      return null
    },
  }
  return { ctx, calls, summaries, workspaces, modelsBy, providers }
}

test('lysmor_workspaces_list：列出全部工作区并标记 builtin Lysmor-Sessions', async () => {
  const { ctx } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const r = await h.lysmor_workspaces_list({})
  assert.equal(r.ok, true)
  assert.equal(r.workspaces.length, 2)
  const main = r.workspaces.find(w => w.id === 'ws-main'); const lys = r.workspaces.find(w => w.id === 'ws-lys')
  assert.equal(main.builtin, false); assert.equal(main.sessionCount, 2); assert.deepEqual(main.sessionIds, ['s1', 's2'])
  assert.equal(lys.builtin, true); assert.equal(lys.title, 'Lysmor-Sessions')
  const missing = await createCallToolHandlers({ ctx: { get: () => null } }).lysmor_workspaces_list({})
  assert.equal(missing.ok, false); assert.match(missing.error, /workspaceRegistry/)
})

test('lysmor_sessions_list：标题/工作区/状态关联，过滤 workspace，跳过 subagent，limit', async () => {
  const { ctx, calls } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const all = await h.lysmor_sessions_list({})
  assert.equal(all.ok, true); assert.equal(all.total, 3); assert.equal(all.count, 3)
  assert.deepEqual(all.sessions.map(s => s.sessionId), ['c1', 's1', 's2'])
  const s1 = all.sessions.find(s => s.sessionId === 's1')
  assert.equal(s1.title, '修复登录'); assert.equal(s1.workspaceId, 'ws-main'); assert.equal(s1.workspaceTitle, 'Main'); assert.equal(s1.running, true); assert.equal(s1.agentPreset, 'dev')
  const s2 = all.sessions.find(s => s.sessionId === 's2'); assert.equal(s2.title, ''); assert.equal(s2.agentPreset, 'default')
  const lys = await h.lysmor_sessions_list({ workspace: 'Lysmor-Sessions' })
  assert.equal(lys.ok, true); assert.deepEqual(lys.sessions.map(s => s.sessionId), ['c1'])
  const mainLower = await h.lysmor_sessions_list({ workspace: 'main' })
  assert.deepEqual(mainLower.sessions.map(s => s.sessionId), ['s1', 's2'])
  const byId = await h.lysmor_sessions_list({ workspace: 'ws-main', limit: 1 })
  assert.equal(byId.count, 1); assert.equal(byId.total, 2); assert.equal(byId.sessions[0].sessionId, 's1')
  const unknown = await h.lysmor_sessions_list({ workspace: 'Nope' })
  assert.equal(unknown.ok, false); assert.match(unknown.error, /找不到工作区/)
  assert.ok(calls.list.length >= 4)
})

test('lysmor_models_list：提供方/模型/默认选择；单提供方失败记 errors 不整体失败', async () => {
  const { ctx } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const r = await h.lysmor_models_list({})
  assert.equal(r.ok, true); assert.deepEqual(r.providers.map(p => p.id), ['deepseek', 'other'])
  assert.equal(r.models.length, 4); assert.equal(r.models[0].provider, 'deepseek'); assert.equal(r.models[0].name, 'Chat')
  assert.deepEqual(r.default, { provider: 'deepseek', model: 'chat', reasoningEffort: 'high' })
  const { ctx: ctx2 } = makeCtx({ modelsBy: { deepseek: new Error('401'), other: [{ id: 'ok' }] } })
  const r2 = await createCallToolHandlers({ ctx: ctx2 }).lysmor_models_list({})
  assert.equal(r2.ok, true); assert.equal(r2.models.length, 1); assert.equal(r2.errors.length, 1); assert.match(r2.errors[0].error, /401/)
  const r3 = await createCallToolHandlers({ ctx: { get: () => null } }).lysmor_models_list({})
  assert.equal(r3.ok, false)
})

test('lysmor_session_create：解析工作区/预设/模型，强制新 sessionId → agent.model.select → rename → prompt（不改全局默认模型）', async () => {
  const { ctx, calls } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const r = await h.lysmor_session_create({ workspace: 'main', agentPreset: '开发', model: 'reasoner', reasoningEffort: 'high', title: '新任务', prompt: '开始实现' })
  assert.equal(r.ok, true); assert.equal(r.sessionId, 's-new'); assert.equal(r.workspaceId, 'ws-main'); assert.equal(r.workspace, 'Main')
  assert.equal(r.agentPreset, 'dev'); assert.deepEqual(r.model, { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'high' }); assert.equal(r.title, '新任务'); assert.equal(r.promptSent, true); assert.deepEqual(r.warnings, [])
  assert.equal(calls.create.length, 1)
  assert.equal(calls.create[0].workspaceId, 'ws-main'); assert.equal(calls.create[0].agentPreset, 'dev')
  assert.match(calls.create[0].sessionId, /^session-/, '必须传全新 sessionId，避免宿主复用空白会话')
  assert.deepEqual(calls.modelSelect[0], { provider: 'deepseek', model: 'reasoner', reasoningEffort: 'high' })
  assert.equal(calls.selectModel.length, 0, '不得调用会修改全局默认模型的 sessionController.selectModel')
  assert.deepEqual(calls.rename[0], { sessionId: 's-new', title: '新任务' })
  assert.equal(calls.prompt[0].sessionId, 's-new'); assert.equal(calls.prompt[0].mode, 'queue'); assert.deepEqual(calls.prompt[0].content, [{ type: 'text', text: '开始实现' }])
  assert.ok(calls.prompt[0].requestId)
  // 明确 provider 时选择同名模型走对应提供方
  const r2 = await h.lysmor_session_create({ workspace: 'ws-main', provider: 'other', model: 'chat' })
  assert.equal(r2.ok, true); assert.deepEqual(r2.model, { provider: 'other', model: 'chat' })
  // provider/model 形式
  const r3 = await h.lysmor_session_create({ workspace: 'ws-main', model: 'deepseek/chat' })
  assert.equal(r3.ok, true); assert.deepEqual(r3.model, { provider: 'deepseek', model: 'chat' })
})

test('lysmor_session_create：错误路径不创建会话（未知工作区/预设/模型、无 provider 多匹配、坏配置）', async () => {
  const { ctx, calls } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const cases = [
    [{ workspace: 'Nope' }, /找不到工作区/],
    [{ workspace: 'Main', agentPreset: '不存在' }, /找不到 agent 预设/],
    [{ workspace: 'Main', agentPreset: '坏预设' }, /不可用/],
    [{ workspace: 'Main', model: 'chat' }, /匹配多个提供方/],
    [{ workspace: 'Main', model: 'nope' }, /找不到模型/],
    [{ workspace: 'Main', provider: 'deepseek' }, /必须同时给 model/],
    [{ workspace: 'Main', provider: 'nope', model: 'chat' }, /找不到模型提供方/],
    [{ workspace: 'Main', provider: 'deepseek', model: 'nope' }, /没有模型/],
  ]
  for (const [args, re] of cases) {
    const r = await h.lysmor_session_create(args)
    assert.equal(r.ok, false, JSON.stringify(args)); assert.match(r.error, re, JSON.stringify(args))
  }
  assert.equal(calls.create.length, 0)
})

test('lysmor_session_create：创建后模型选择失败仍保留会话并给 warning；初始指令失败也 warning', async () => {
  const { ctx, calls } = makeCtx({ failPrompt: true })
  const sc = ctx.get('sessionController'); sc.resolveAgent = async () => { throw new Error('select boom') }
  const h = createCallToolHandlers({ ctx })
  const r = await h.lysmor_session_create({ workspace: 'Main', model: 'reasoner', prompt: '你好' })
  assert.equal(r.ok, true); assert.equal(r.sessionId, 's-new'); assert.equal(r.model, null); assert.equal(r.promptSent, false)
  assert.ok(r.warnings.some(w => /模型选择失败：select boom/.test(w)))
  assert.ok(r.warnings.some(w => /初始指令发送失败：prompt boom/.test(w)))
  assert.equal(calls.create.length, 1)
})

test('lysmor_session_send：按 sessionId 或唯一标题发送，默认 queue / 可选 steer；同名歧义与未知报错', async () => {
  const { ctx, calls } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  const r1 = await h.lysmor_session_send({ session: 's2', text: '在吗' })
  assert.equal(r1.ok, true); assert.equal(r1.sessionId, 's2'); assert.equal(r1.mode, 'queue'); assert.equal(r1.accepted, true)
  assert.equal(calls.prompt[0].mode, 'queue'); assert.deepEqual(calls.prompt[0].content, [{ type: 'text', text: '在吗' }]); assert.equal(calls.prompt[0].sessionId, 's2')
  const r2 = await h.lysmor_session_send({ session: '修复登录', text: '进度？', mode: 'steer' })
  assert.equal(r2.ok, true); assert.equal(r2.sessionId, 's1'); assert.equal(r2.title, '修复登录'); assert.equal(r2.mode, 'steer'); assert.equal(calls.prompt[1].mode, 'steer')
  const r3 = await h.lysmor_session_send({ session: '不存在', text: 'hi' }); assert.equal(r3.ok, false); assert.match(r3.error, /找不到会话/)
  const r4 = await h.lysmor_session_send({ session: 's1', text: '   ' }); assert.equal(r4.ok, false)
  const r5 = await h.lysmor_session_send({ session: '', text: 'hi' }); assert.equal(r5.ok, false)
  // 同名两个会话 → 歧义错误
  const { ctx: ctxDup } = makeCtx({ summaries: [
    { sessionId: 'a', updatedAt: 2, projections: { values: { title: '同名' } } },
    { sessionId: 'b', updatedAt: 1, projections: { values: { title: '同名' } } },
  ], workspaces: [{ id: 'w', title: 'W', path: 'D:/w', sessionIds: ['a', 'b'], getSessionHeaders() { return [] } }] })
  const dup = await createCallToolHandlers({ ctx: ctxDup }).lysmor_session_send({ session: '同名', text: 'hi' })
  assert.equal(dup.ok, false); assert.match(dup.error, /不唯一/)
})

test('lysmor_session_update：按会话管理绑定与绝对理智；控制会话不可解绑；不改全局默认模型', async () => {
  const store = { s1: { bound: false, rational: false }, s2: { bound: true, rational: true } }
  let saves = 0
  const { ctx, calls } = makeCtx()
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => store, saveStore: () => { saves += 1 } } })
  const r = await h.lysmor_session_update({ session: 's1', bound: true, rational: true })
  assert.equal(r.ok, true); assert.equal(r.bound, true); assert.equal(r.rational, true)
  assert.equal(store.s1.bound, true); assert.equal(store.s1.rational, true); assert.ok(saves >= 1)
  const r2 = await h.lysmor_session_update({ session: '修复登录', bound: false })
  assert.equal(r2.ok, true); assert.equal(r2.sessionId, 's1'); assert.equal(store.s1.bound, false)
  store.c1 = { bound: true, control: true, rational: false }
  const r3 = await h.lysmor_session_update({ session: 'c1', bound: false })
  assert.equal(r3.ok, false); assert.match(r3.error, /控制会话.*不能解绑/); assert.equal(store.c1.bound, true)
  const r4 = await h.lysmor_session_update({ session: 'c1', rational: true })
  assert.equal(r4.ok, true); assert.equal(r4.control, true); assert.equal(r4.bound, true); assert.equal(store.c1.rational, true)
  const bad = await h.lysmor_session_update({ session: 's1' }); assert.equal(bad.ok, false)
  const bad2 = await h.lysmor_session_update({ session: 's1', bound: 'yes' }); assert.equal(bad2.ok, false)
  assert.equal(calls.selectModel.length, 0, '管理会话设置不得触碰全局默认模型')
})

test('lysmor_session_update：绑定首个会话自动成为 primary；已有主会话不抢占，显式 takeover 才接管；解绑 primary 确定性选举下一个 bound 或清空', async () => {
  const store = {}
  const { ctx } = makeCtx()
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => store, saveStore: () => {} } })
  let r = await h.lysmor_session_update({ session: 's1', bound: true })
  assert.equal(r.ok, true); assert.equal(r.bound, true); assert.equal(r.active, true); assert.equal(r.primary, 's1'); assert.equal(store.__primary, 's1')
  // 模拟插件既有 /lysmor 主会话已存在：s1 为主会话；s2 绑定不得抢占主会话
  store.__primary = 's1'
  r = await h.lysmor_session_update({ session: 's2', bound: true, rational: true })
  assert.equal(r.ok, true); assert.equal(r.bound, true); assert.equal(r.active, false); assert.equal(r.primary, 's1'); assert.equal(r.tookOver, false); assert.equal(store.__primary, 's1')
  let listed = await h.lysmor_sessions_list({})
  assert.equal(listed.sessions.find(x => x.sessionId === 's2').active, false)
  assert.equal(listed.sessions.find(x => x.sessionId === 's1').primary, true)
  assert.equal(listed.sessions.find(x => x.sessionId === 's1').active, true)
  r = await h.lysmor_session_update({ session: 's2', bound: true, takeover: true })
  assert.equal(r.ok, true); assert.equal(r.active, true); assert.equal(r.primary, 's2'); assert.equal(r.tookOver, true); assert.equal(store.__primary, 's2')
  listed = await h.lysmor_sessions_list({})
  assert.equal(listed.sessions.find(x => x.sessionId === 's2').active, true)
  assert.equal(listed.sessions.find(x => x.sessionId === 's2').primary, true)
  assert.equal(listed.sessions.find(x => x.sessionId === 's1').active, false)
  r = await h.lysmor_session_update({ session: 's2', rational: false })
  assert.equal(r.ok, true); assert.equal(store.s2.rational, false); assert.equal(store.__primary, 's2')
  const badTakeover = await h.lysmor_session_update({ session: 's2', rational: true, takeover: true })
  assert.equal(badTakeover.ok, false)
  // 解绑 primary：确定性选举下一个 bound（s1）而不是让所有 bound 一起 active
  r = await h.lysmor_session_update({ session: 's2', bound: false })
  assert.equal(r.ok, true); assert.equal(r.bound, false); assert.equal(r.active, false); assert.equal(r.primary, 's1'); assert.equal(store.__primary, 's1')
  listed = await h.lysmor_sessions_list({})
  assert.equal(listed.sessions.find(x => x.sessionId === 's1').active, true)
  assert.equal(listed.sessions.find(x => x.sessionId === 's1').primary, true)
  assert.equal(listed.sessions.find(x => x.sessionId === 's2').active, false)
  // 最后一个 bound 解绑：清空为 ''（saveStore 合并语义下可覆盖旧磁盘值）
  r = await h.lysmor_session_update({ session: 's1', bound: false })
  assert.equal(r.ok, true); assert.equal(r.active, false); assert.equal(r.primary, null); assert.equal(store.__primary, '')
  listed = await h.lysmor_sessions_list({})
  assert.equal(listed.sessions.some(x => x.active), false)
})

test('lysmor_session_create：新会话默认绑定 Lysmor（bound=true, rational=false），无显式 primary 时成为 primary，并记录派发任务', async () => {
  const store = {}
  const summaries = [
    { sessionId: 's-new', updatedAt: 500, running: true, blank: false, agentAvailable: true, projections: { values: { title: '修登录' } } },
  ]
  const { ctx } = makeCtx({ summaries })
  ctx.get('sessionController').state = async () => ({ active: true, running: true, queue: [], pendingInput: [] })
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => store, saveStore: () => {} } })
  const exec = { agent: { id: 'control-1' } }
  const r = await h.lysmor_session_create({ workspace: 'Main', prompt: '帮我修登录', title: '修登录' }, exec)
  assert.equal(r.ok, true); assert.equal(r.bound, true); assert.equal(r.rational, false)
  assert.equal(r.primary, 's-new'); assert.equal(r.active, true); assert.equal(store.__primary, 's-new')
  assert.equal(store['s-new'].bound, true); assert.equal(store['s-new'].rational, false)
  const d = await h.lysmor_delegations_list({}, exec)
  assert.equal(d.ok, true); assert.equal(d.tasks.length, 1)
  assert.equal(d.tasks[0].sessionId, 's-new'); assert.equal(d.tasks[0].kind, 'created'); assert.equal(d.tasks[0].status, 'running')
})

test('lysmor_session_create：已有别的主会话时只默认绑定为附着会话（active=false），不改 __primary', async () => {
  const store = { __primary: 'existing-primary' }
  const summaries = [
    { sessionId: 's-new', updatedAt: 500, running: false, blank: true, agentAvailable: true, projections: { values: { title: '新会话' } } },
  ]
  const { ctx } = makeCtx({ summaries })
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => store, saveStore: () => {} } })
  const r = await h.lysmor_session_create({ workspace: 'Main', title: '新会话' }, { agent: { id: 'control-1' } })
  assert.equal(r.ok, true); assert.equal(r.bound, true); assert.equal(r.active, false); assert.equal(r.primary, 'existing-primary')
  assert.equal(store['s-new'].bound, true); assert.equal(store.__primary, 'existing-primary')
  const listed = await h.lysmor_sessions_list({})
  assert.equal(listed.sessions.find(x => x.sessionId === 's-new').active, false)
})

test('lysmor_delegations_list：监控本会话派发的会话任务与子代理（running → completed），不混入其他会话', async () => {
  const summaries = [
    { sessionId: 's-new', updatedAt: 500, running: true, blank: false, agentAvailable: true, projections: { values: { title: '修登录' } } },
    { sessionId: 's-test', updatedAt: 400, running: false, blank: false, agentAvailable: true, projections: { values: { title: '测试' } } },
    { sessionId: 'sub-1', updatedAt: 450, running: true, blank: false, agentAvailable: true, origin: 'subagent', parentSessionId: 'control-1', projections: { values: { title: '子代理任务' } } },
    { sessionId: 'sub-other', updatedAt: 300, running: true, blank: false, agentAvailable: true, origin: 'subagent', parentSessionId: 'control-2', projections: { values: { title: '别的任务' } } },
  ]
  const states = {
    's-new': { active: true, running: true, queue: [], pendingInput: [] },
    's-test': { active: true, running: false, queue: [], pendingInput: [] },
    'sub-1': { active: true, running: true, queue: [], pendingInput: [] },
    'sub-other': { active: true, running: true, queue: [], pendingInput: [] },
  }
  const { ctx } = makeCtx({ summaries })
  ctx.get('sessionController').state = async ({ sessionId }) => states[sessionId] || null
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} } })
  const exec = { agent: { id: 'control-1' } }
  // s-test 初始未运行 → dispatched；随后运行 → running；再停止 → completed
  const s1 = await h.lysmor_session_send({ session: 's-test', text: '跑一下测试' }, exec)
  assert.equal(s1.ok, true)
  let d = await h.lysmor_delegations_list({}, exec)
  let t = d.tasks.find(x => x.sessionId === 's-test')
  assert.ok(t); assert.equal(t.status, 'dispatched'); assert.equal(t.kind, 'sent'); assert.equal(t.task, '跑一下测试')
  const sub = d.subagents.find(x => x.sessionId === 'sub-1')
  assert.ok(sub); assert.equal(sub.status, 'running')
  assert.equal(d.subagents.some(x => x.sessionId === 'sub-other'), false, '不得混入别的会话派出的子代理')
  states['s-test'].running = true
  d = await h.lysmor_delegations_list({}, exec)
  t = d.tasks.find(x => x.sessionId === 's-test'); assert.equal(t.status, 'running')
  states['s-test'].running = false
  d = await h.lysmor_delegations_list({}, exec)
  t = d.tasks.find(x => x.sessionId === 's-test'); assert.equal(t.status, 'completed'); assert.equal(t.changed, true)
  // 没有调用者身份时拒绝（不伪造监控数据）
  const noCaller = await h.lysmor_delegations_list({})
  assert.equal(noCaller.ok, false)
})

test('lysmor_delegations_list：优先使用 DSH subagents.listDescendants 目录监控子代理（含诊断行）', async () => {
  const { ctx } = makeCtx({ summaries: [], workspaces: [] })
  const origGet = ctx.get.bind(ctx)
  const subs = {
    async listDescendants(root, signal) {
      assert.equal(root, 'control-1'); assert.ok(signal && typeof signal.aborted === 'boolean')
      return [
        { kind: 'child', id: 'sub-1', activity: 'running', mode: 'continuable', label: '调研', name: 'researcher', parentId: 'control-1', depth: 1, path: 'researcher' },
        { kind: 'child', id: 'sub-2', activity: 'inactive', mode: 'one-shot', label: '测试', parentId: 'control-1', depth: 1 },
        { kind: 'diagnostic', id: 'bad-1', reason: 'unavailable' },
      ]
    },
  }
  ctx.get = (name) => name === 'subagents' ? subs : origGet(name)
  ctx.get('sessionController').state = async ({ sessionId }) => sessionId === 'sub-1'
    ? { active: true, running: true, queue: [], pendingInput: [] }
    : { active: false, running: false, queue: null, pendingInput: [] }
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} } })
  const d = await h.lysmor_delegations_list({}, { agent: { id: 'control-1' } })
  assert.equal(d.ok, true); assert.equal(d.subagentSource, 'subagents.listDescendants')
  assert.equal(d.subagents.length, 2)
  const s1 = d.subagents.find(x => x.sessionId === 'sub-1')
  assert.equal(s1.status, 'running'); assert.equal(s1.mode, 'continuable'); assert.equal(s1.name, 'researcher'); assert.equal(s1.path, 'researcher'); assert.equal(s1.depth, 1)
  const s2 = d.subagents.find(x => x.sessionId === 'sub-2')
  assert.equal(s2.status, 'inactive'); assert.equal(s2.mode, 'one-shot'); assert.equal(s2.title, '测试')
  assert.deepEqual(d.subagentDiagnostics, [{ sessionId: 'bad-1', reason: 'unavailable' }])
})

test('lysmor_workspace_create/update：目录必须已存在；create/setTitle 走宿主 registry', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ws-tool-'))
  try {
    let created = null; let titled = ''
    const ws = { id: 'ws-new', title: 'Old', path: dir, setTitle(t) { titled = t; this.title = t; return Promise.resolve() } }
    const reg = { list() { return [ws] }, create(p, t) { created = { p, t }; return ws } }
    const ctx = { get: (n) => n === 'workspaceRegistry' ? reg : null }
    const h = createCallToolHandlers({ ctx })
    const r = await h.lysmor_workspace_create({ path: dir, title: '新标题' })
    assert.equal(r.ok, true); assert.equal(r.workspace.id, 'ws-new'); assert.deepEqual(created, { p: dir, t: '新标题' }); assert.equal(titled, '新标题')
    const missing = await h.lysmor_workspace_create({ path: path.join(dir, 'nope') })
    assert.equal(missing.ok, false); assert.match(missing.error, /目录不存在/)
    const upd = await h.lysmor_workspace_update({ workspace: 'ws-new', title: '改名' })
    assert.equal(upd.ok, true); assert.equal(upd.workspace.title, '改名')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('lysmor_session_update：落盘失败返回 E_STATE_PERSIST 并恢复原状态', async () => {
  const store = { s1: { bound: true, rational: false } }
  let fail = true
  const { ctx } = makeCtx()
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => store, saveStore: () => !fail } })
  const bad = await h.lysmor_session_update({ session: 's1', rational: true })
  assert.equal(bad.ok, false); assert.equal(bad.code, 'E_STATE_PERSIST'); assert.equal(store.s1.rational, false)
  fail = false
  const ok = await h.lysmor_session_update({ session: 's1', rational: true })
  assert.equal(ok.ok, true); assert.equal(store.s1.rational, true)
})

test('createCallToolHandlers：9 个工具、普通对象返回、exec 上下文与错误分支', async () => {
  const { ctx } = makeCtx()
  const h = createCallToolHandlers({ ctx })
  assert.equal(Object.keys(h).length, 9)
  assert.deepEqual(Object.keys(h).sort(), CALL_TOOL_DEFS.map(d => d.name).sort())
  assert.ok(Object.keys(h).every(n => n.startsWith('lysmor_')))
  assert.ok(h.lysmor_session_update && h.lysmor_delegations_list)
  const r = await h.lysmor_workspaces_list({}, { agent: { id: 'control-x' } })
  assert.equal(r.ok, true)
  const dl = await h.lysmor_delegations_list({}, { agent: { id: 'control-x' } })
  assert.equal(dl.ok, true)
  const dlNoCtx = await h.lysmor_delegations_list({})
  assert.equal(dlNoCtx.ok, false)
  const bad = await h.lysmor_session_create({ workspace: 'Nope' })
  assert.equal(bad.ok, false)
})

test('E11 delegations_list：50 个慢任务有界并发 + 整轮总超时预算，结果条目齐全', async () => {
  const summaries = []
  for (let i = 1; i <= 50; i += 1) summaries.push({ sessionId: 's' + i, updatedAt: 1000 - i, running: false, blank: false, agentAvailable: true, projections: { values: { title: '任务' + i } } })
  const { ctx } = makeCtx({ summaries, workspaces: [{ id: 'w', title: 'W', path: 'D:/w', sessionIds: summaries.map(x => x.sessionId), getSessionHeaders() { return [] } }] })
  const sc = ctx.get('sessionController')
  sc.state = async ({ sessionId }, signal) => {
    active += 1; started += 1; maxActive = Math.max(maxActive, active)
    try {
      await new Promise((resolve) => {
        const t = setTimeout(resolve, 500)
        if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve() })
      })
      return { active: true, running: false, queue: [], pendingInput: [] }
    } finally { active -= 1 }
  }
  let active = 0, started = 0, maxActive = 0
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} }, delegations: { concurrency: 5, totalTimeoutMs: 150, probeTimeoutMs: 1000 } })
  const exec = { agent: { id: 'control-11' } }
  for (let i = 1; i <= 50; i += 1) {
    const r = await h.lysmor_session_send({ session: 's' + i, text: '慢任务 ' + i }, exec)
    assert.equal(r.ok, true)
  }
  const t0 = Date.now()
  const d = await h.lysmor_delegations_list({}, exec)
  const elapsed = Date.now() - t0
  assert.equal(d.ok, true)
  assert.equal(d.tasks.length, 50, '所有派发记录都必须返回（超时条目不丢）')
  assert.equal(d.tasks.every(t => t.sessionId && typeof t.status === 'string'), true)
  assert.equal(d.tasks.every(t => t.status === 'dispatched'), true, '探测超时保持未观测运行语义')
  assert.ok(elapsed >= 120, '应等待总预算而非立即返回：' + elapsed)
  assert.ok(elapsed < 900, '50 个慢任务总耗时必须受总预算约束：' + elapsed)
  assert.ok(maxActive <= 5, '并发不得超过上限：maxActive=' + maxActive)
  assert.ok(started <= 5, '预算内只启动有界并发批次：started=' + started)
})

test('E11 delegations_list：listDescendants 挂起也受整轮总预算约束（回退路径）', async () => {
  const summaries = [{ sessionId: 'sub-hang', updatedAt: 9, running: false, blank: false, origin: 'subagent', parentSessionId: 'control-hang', projections: { values: { title: '挂起子代理' } } }]
  const { ctx } = makeCtx({ summaries, workspaces: [] })
  const sc = ctx.get('sessionController')
  sc.state = async ({ sessionId }, signal) => {
    await new Promise((resolve) => { const t = setTimeout(resolve, 1000); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve() }) })
    return { active: true, running: false, queue: [], pendingInput: [] }
  }
  const origGet = ctx.get.bind(ctx)
  ctx.get = (name) => name === 'subagents' ? { listDescendants: () => new Promise(() => {}) } : origGet(name)
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} }, delegations: { concurrency: 4, totalTimeoutMs: 120, probeTimeoutMs: 80 } })
  const t0 = Date.now()
  const d = await h.lysmor_delegations_list({}, { agent: { id: 'control-hang' } })
  const elapsed = Date.now() - t0
  assert.equal(d.ok, true)
  assert.ok(elapsed < 800, '挂起的 listDescendants 不得拖垮整轮：' + elapsed)
  assert.equal(Array.isArray(d.subagents), true)
})

test('E11 delegations 记录清理：通话结束 registerCleanup 清理该 owner；TTL 过期记录被剔除', async () => {
  const summaries = [{ sessionId: 's-ttl', updatedAt: 5, running: false, blank: false, agentAvailable: true, projections: { values: { title: 'TTL' } } }]
  const { ctx } = makeCtx({ summaries, workspaces: [] })
  let cleanup = null
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} }, registerCleanup: (fn) => { cleanup = fn }, delegations: { ttlMs: 30 } })
  const exec = { agent: { id: 'control-ttl' } }
  assert.equal(typeof cleanup, 'function', '必须注册清理回调')
  await h.lysmor_session_send({ session: 's-ttl', text: '任务一' }, exec)
  let d = await h.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 1)
  cleanup('control-ttl')
  d = await h.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 0, '通话结束清理该 owner 的记录')
  await h.lysmor_session_send({ session: 's-ttl', text: '任务二' }, exec)
  d = await h.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 1)
  await new Promise((r) => setTimeout(r, 45))
  d = await h.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 0, '超过 TTL 的旧记录被清理')
})

test('E11 delegations 持久化：记录写入 stateDir，重启/新实例可恢复；清理后落盘移除', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-deleg-'))
  const summaries = [{ sessionId: 's-persist', updatedAt: 7, running: false, blank: false, agentAvailable: true, projections: { values: { title: '持久任务' } } }]
  const { ctx } = makeCtx({ summaries, workspaces: [] })
  const exec = { agent: { id: 'control-persist' } }
  let cleanup = null
  const h1 = createCallToolHandlers({ ctx, stateDir: dir, sessionState: { getStore: () => ({}), saveStore: () => {} }, registerCleanup: (fn) => { cleanup = fn }, delegations: { ttlMs: 60000 } })
  await h1.lysmor_session_send({ session: 's-persist', text: '重启前的任务' }, exec)
  const file = path.join(dir, 'call-delegations.json')
  assert.equal(fs.existsSync(file), true, '派发后必须落盘 call-delegations.json')
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(saved.version, 1); assert.equal(saved.owners['control-persist'].length, 1)
  // 新实例（模拟宿主重启）：从同一 stateDir 恢复 tracked
  const h2 = createCallToolHandlers({ ctx, stateDir: dir, sessionState: { getStore: () => ({}), saveStore: () => {} }, delegations: { ttlMs: 60000 } })
  let d = await h2.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 1, '新实例应恢复上次派发记录')
  assert.equal(d.tasks[0].sessionId, 's-persist')
  assert.equal(d.tasks[0].task, '重启前的任务')
  // 通话结束清理：新实例读取时记录已从文件移除
  cleanup('control-persist')
  const h3 = createCallToolHandlers({ ctx, stateDir: dir, sessionState: { getStore: () => ({}), saveStore: () => {} }, delegations: { ttlMs: 60000 } })
  d = await h3.lysmor_delegations_list({}, exec)
  assert.equal(d.tasks.length, 0, '清理后落盘，重启不得复活已清理记录')
})

test('E11 delegations_list：宿主 sessionController.list 挂起也被整轮总预算截断', async () => {
  const { ctx } = makeCtx({ summaries: [], workspaces: [] })
  ctx.get('sessionController').list = () => new Promise(() => {})
  const h = createCallToolHandlers({ ctx, sessionState: { getStore: () => ({}), saveStore: () => {} }, delegations: { concurrency: 4, totalTimeoutMs: 100, probeTimeoutMs: 50 } })
  const t0 = Date.now()
  const d = await h.lysmor_delegations_list({}, { agent: { id: 'control-list-hang' } })
  const elapsed = Date.now() - t0
  assert.equal(d.ok, true)
  assert.ok(elapsed < 700, 'list 挂起不得拖垮 delegations_list：' + elapsed)
  assert.deepEqual(d.tasks, [])
})
