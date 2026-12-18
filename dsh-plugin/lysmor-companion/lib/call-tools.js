/** DSH 工作区/会话/模型管理工具：给通话控制会话（以及任何 agent）使用，全部走宿主公开服务，不直接写数据库。
 *  通话控制会话是「执行者 + 调度员」：这些工具用于派发与监听，不限制她亲自执行任务。
 *  handler 返回普通 JSON 对象；registerCallTools 负责包成 ctx.tools.register 的字符串输出。
 */
import path from 'node:path'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import { BUILTIN_WORKSPACE_NAME } from './call-hub.js'

function errMsg(e) { return String((e && e.message) || e || '未知错误') }
function svcOf(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') return ctx.get(name) || null
    return (ctx && ctx[name]) || null
  } catch { return null }
}
function norm(s) { return String(s == null ? '' : s).trim().toLowerCase() }
function withSignal(ms) {
  const ac = new AbortController()
  const t = setTimeout(function () { try { ac.abort(new Error('timeout')) } catch {} }, ms || 15000)
  try { if (t && typeof t.unref === 'function') t.unref() } catch {}
  return ac.signal
}
function summaryTitle(summary) {
  const v = summary && summary.projections && summary.projections.values
  return v && typeof v.title === 'string' ? v.title : ''
}
function isBuiltinWorkspace(ws) {
  if (!ws) return false
  try { return String(ws.title) === BUILTIN_WORKSPACE_NAME && path.basename(String(ws.path)) === BUILTIN_WORKSPACE_NAME } catch { return false }
}
function workspaceRows(ctx) {
  const reg = svcOf(ctx, 'workspaceRegistry')
  if (!reg || typeof reg.list !== 'function') return { error: '宿主缺少 workspaceRegistry，无法读取工作区' }
  let list = []
  try { list = reg.list() || [] } catch (e) { return { error: '读取工作区列表失败：' + errMsg(e) } }
  return { reg, workspaces: list }
}
function resolveWorkspace(reg, list, query) {
  const q = String(query == null ? '' : query).trim()
  if (!q) return { error: '缺少 workspace（工作区 id 或标题）' }
  const byId = list.find(function (w) { return String(w.id) === q })
  if (byId) return { ws: byId }
  const qn = norm(q)
  const byTitle = list.filter(function (w) { return norm(w.title) === qn || norm(path.basename(String(w.path || ''))) === qn })
  if (byTitle.length === 1) return { ws: byTitle[0] }
  if (byTitle.length > 1) return { error: '工作区名称不唯一：' + byTitle.map(function (w) { return w.title + '(' + w.id + ')' }).join('、') + '，请改用工作区 id' }
  const names = list.map(function (w) { return w.title + '(' + w.id + ')' }).join('、')
  return { error: '找不到工作区「' + q + '」' + (names ? '；可用工作区：' + names : '；当前没有工作区') }
}
function headerMap(ws) {
  const map = new Map()
  try {
    if (ws && typeof ws.getSessionHeaders === 'function') {
      for (const h of ws.getSessionHeaders() || []) if (h && h.id != null) map.set(String(h.id), h)
    }
  } catch {}
  return map
}
async function loadSessionRows(ctx, opts) {
  const reg = svcOf(ctx, 'workspaceRegistry')
  const workspaces = reg && typeof reg.list === 'function' ? (reg.list() || []) : []
  const sc = svcOf(ctx, 'sessionController')
  if (!sc || typeof sc.list !== 'function') throw new Error('宿主缺少 sessionController，无法读取会话')
  const result = await sc.list({}, withSignal(15000))
  const summaries = Array.isArray(result && result.items) ? result.items : []
  const members = new Map()
  for (const ws of workspaces) {
    const hmap = headerMap(ws)
    for (const sid of (Array.isArray(ws.sessionIds) ? ws.sessionIds : [])) {
      const id = String(sid)
      if (!members.has(id)) members.set(id, [])
      members.get(id).push({ ws, header: hmap.get(id) || null })
    }
  }
  const rows = []
  const includeHidden = !!(opts && opts.includeHidden)
  for (const s of summaries) {
    const id = String((s && s.sessionId) || '')
    if (!id) continue
    const origin = s.origin ? String(s.origin) : ''
    if (!includeHidden && (origin === 'subagent' || origin === 'side')) continue
    const ms = members.get(id) || []
    const ws = ms.length ? ms[0].ws : null
    const header = ms.length ? ms[0].header : null
    rows.push({
      sessionId: id,
      title: summaryTitle(s) || (header && header.title ? String(header.title) : '') || '',
      workspaceId: ws ? String(ws.id) : null,
      workspaceTitle: ws ? String(ws.title) : null,
      path: ws ? String(ws.path) : (s.cwd ? String(s.cwd) : null),
      running: s.running === true,
      blank: s.blank === true,
      agentAvailable: s.agentAvailable === true,
      updatedAt: Number(s.updatedAt || 0),
      agentPreset: (header && header.agentPreset) ? String(header.agentPreset) : (s.agentPreset ? String(s.agentPreset) : null),
      origin: origin || null,
      parentSessionId: s.parentSessionId ? String(s.parentSessionId) : null,
    })
  }
  rows.sort(function (a, b) { return Number(b.updatedAt || 0) - Number(a.updatedAt || 0) })
  return { rows, workspaces, reg }
}

function resolveSessionRow(loaded, target) {
  const t = String(target == null ? '' : target).trim()
  if (!t) return { error: '缺少 session（sessionId 或会话标题）' }
  const exact = loaded.rows.find(function (r) { return r.sessionId === t })
  if (exact) return { row: exact }
  const tn = norm(t)
  const matches = loaded.rows.filter(function (r) { return r.title && norm(r.title) === tn })
  if (matches.length > 1) return { error: '会话标题「' + t + '」不唯一：' + matches.map(function (r) { return r.sessionId + '（' + (r.workspaceTitle || '未分组') + '）' }).join('、') + '；请改用 sessionId' }
  if (matches.length === 1) return { row: matches[0] }
  const names = loaded.rows.slice(0, 20).map(function (r) { return (r.title || '(无标题)') + '[' + r.sessionId + ']' }).join('、')
  return { error: '找不到会话「' + t + '」' + (names ? '；可用会话：' + names : '') }
}

function callerSidOf(exec) {
  try {
    const a = exec && exec.agent
    if (!a) return ''
    return String(a.id || (a.session && a.session.header && a.session.header.id) || (a.session && a.session.id) || '')
  } catch { return '' }
}

async function resolvePreset(ctx, raw) {
  if (raw == null || String(raw).trim() === '') return { preset: null }
  const wanted = String(raw).trim()
  const reg = svcOf(ctx, 'agentPresets')
  if (!reg || typeof reg.list !== 'function') return { preset: wanted }
  let rows = []
  try { rows = await reg.list() } catch (e) { return { error: '读取 agent 预设失败：' + errMsg(e) } }
  const wn = norm(wanted)
  const found = (rows || []).find(function (r) { return r && (String(r.id) === wanted || norm(r.id) === wn || (r.name && norm(r.name) === wn)) })
  if (!found) return { error: '找不到 agent 预设「' + wanted + '」；可用预设：' + (rows || []).map(function (r) { return r.id + (r.name ? '(' + r.name + ')' : '') }).join('、') }
  if (found.broken) return { error: 'agent 预设「' + found.id + '」不可用：' + found.broken }
  return { preset: String(found.id) }
}

async function resolveModel(ctx, args) {
  const llm = svcOf(ctx, 'llm')
  const modelRaw = args && args.model != null ? String(args.model).trim() : ''
  const providerRaw = args && args.provider != null ? String(args.provider).trim() : ''
  if (!modelRaw && !providerRaw) return { selection: null }
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return { error: '宿主缺少 llm 模型服务，无法选择模型' }
  let providerInfos = []
  try { providerInfos = llm.listProviders() || [] } catch (e) { return { error: '读取模型提供方失败：' + errMsg(e) } }
  const providerIds = providerInfos.map(function (p) { return String((p && (p.id || p.provider)) || '') }).filter(Boolean)
  function findProvider(raw) {
    const w = norm(raw)
    return providerIds.find(function (id) { return norm(id) === w }) || null
  }
  let provider = null
  let model = modelRaw
  if (!modelRaw) return { error: '指定 provider 时必须同时给 model' }
  if (providerRaw) {
    provider = findProvider(providerRaw)
    if (!provider) return { error: '找不到模型提供方「' + providerRaw + '」；可用提供方：' + providerIds.join('、') }
    let models = []
    try { models = await llm.listModels(provider) } catch (e) { return { error: '读取提供方 ' + provider + ' 的模型失败：' + errMsg(e) } }
    models = Array.isArray(models) ? models : []
    const exact = models.find(function (m) { return m && String(m.id) === modelRaw }) || models.find(function (m) { return m && norm(m.id) === norm(modelRaw) })
    if (!exact) return { error: '提供方 ' + provider + ' 没有模型「' + modelRaw + '」；可用模型：' + models.map(function (m) { return m.id }).join('、') }
    model = String(exact.id)
  } else {
    const slash = modelRaw.indexOf('/')
    if (slash > 0) {
      const p = findProvider(modelRaw.slice(0, slash))
      if (p) {
        let models = []
        try { models = await llm.listModels(p) } catch (e) { return { error: '读取提供方 ' + p + ' 的模型失败：' + errMsg(e) } }
        models = Array.isArray(models) ? models : []
        const rest = modelRaw.slice(slash + 1)
        const hit = models.find(function (m) { return m && String(m.id) === rest }) || models.find(function (m) { return m && norm(m.id) === norm(rest) })
        if (hit) { provider = p; model = String(hit.id) }
      }
    }
    if (!provider) {
      const candidates = []
      const errors = []
      for (const pid of providerIds) {
        try {
          for (const m of ((await llm.listModels(pid)) || [])) {
            if (!m) continue
            const id = String(m.id || m.model || '')
            if (!id) continue
            if (id === modelRaw || norm(id) === norm(modelRaw) || (m.name && norm(m.name) === norm(modelRaw)) || norm(pid + '/' + id) === norm(modelRaw)) {
              candidates.push({ provider: pid, model: id })
            }
          }
        } catch (e) { errors.push(pid + ': ' + errMsg(e)) }
      }
      if (candidates.length === 1) { provider = candidates[0].provider; model = candidates[0].model }
      else if (candidates.length > 1) return { error: '模型「' + modelRaw + '」匹配多个提供方：' + candidates.map(function (c) { return c.provider + '/' + c.model }).join('、') + '，请同时指定 provider' }
      else return { error: '找不到模型「' + modelRaw + '」' + (errors.length ? '（部分提供方读取失败：' + errors.join('；') + '）' : '') }
    }
  }
  const selection = { provider, model }
  const eff = args && args.reasoningEffort != null ? String(args.reasoningEffort).trim() : ''
  if (eff) selection.reasoningEffort = eff
  if (typeof llm.resolveCallConfig === 'function') {
    try { await llm.resolveCallConfig(selection) } catch (e) { return { error: '模型配置不可用：' + errMsg(e) } }
  }
  return { selection }
}

export const CALL_TOOL_DEFS = [
  {
    name: 'lysmor_workspaces_list',
    description: '只读列出 DSH 的全部工作区（id、标题、路径、会话数、会话 id 列表；builtin=true 表示插件内置的 Lysmor-Sessions 通话工作区）。管理会话前先用它确认工作区。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lysmor_sessions_list',
    description: '只读列出 DSH 的工作区会话（可按工作区过滤）。返回 sessionId、标题、所属工作区、运行/空白/agentAvailable 状态、更新时间、agentPreset，以及该会话是否已绑定 Lysmor（bound）、是否启用绝对理智模式（rational）、是否为通话控制会话（control）、是否为主会话（primary）、当前是否实际获得 Lysmor 注入（active）。给已有会话发消息或改设置前用它确认目标。',
    parameters: { type: 'object', properties: { workspace: { type: 'string', description: '可选：工作区 id 或标题（如 Lysmor-Sessions、项目名）；省略列出全部工作区的会话。' }, limit: { type: 'integer', description: '可选：最多返回多少条，默认 50，上限 100。' } }, additionalProperties: false },
  },
  {
    name: 'lysmor_workspace_create',
    description: '在已有目录上注册（或取回）一个 DSH 工作区。path 必须是本机已存在的目录；本工具不创建目录。title 可选（重复注册同路径时若标题不同会尝试改标题）。',
    parameters: { type: 'object', properties: { path: { type: 'string', description: '已存在的目录绝对路径。' }, title: { type: 'string', description: '可选：工作区标题。' } }, required: ['path'], additionalProperties: false },
  },
  {
    name: 'lysmor_workspace_update',
    description: '重命名一个已有 DSH 工作区。workspace 传工作区 id 或唯一标题，title 传新标题。',
    parameters: { type: 'object', properties: { workspace: { type: 'string', description: '工作区 id 或唯一标题。' }, title: { type: 'string', description: '新标题（必填）。' } }, required: ['workspace', 'title'], additionalProperties: false },
  },
  {
    name: 'lysmor_models_list',
    description: '只读列出当前 DSH 可用模型（按提供方分组），并给出默认模型选择。创建会话要指定模型前先查；返回项的 provider + id 即 selectModel 可用的路由。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'lysmor_session_create',
    description: '在指定工作区创建一个新的 DSH 会话（强制新 sessionId，不复用空白会话），新会话默认绑定 Lysmor（bound=true，rational=false；不自动设置/抢占 __primary：无主会话时 bound 本就 active，已有别的主会话时仅绑定为附着会话 active=false，不改已有主会话）。可选设置标题、agent 预设、模型（provider/model/reasoningEffort）和初始用户指令。工作区用 id 或标题；模型用 provider+model 或直接给 model（唯一匹配时）；任何一步失败都会在返回里如实说明，返回 active/primary 表示实际状态。',
    parameters: { type: 'object', properties: { workspace: { type: 'string', description: '目标工作区 id 或标题（必填）。' }, prompt: { type: 'string', description: '可选：创建后立即以 queue 模式发给新会话的第一条用户指令。' }, title: { type: 'string', description: '可选：新会话的标题。' }, agentPreset: { type: 'string', description: '可选：agent 预设 id 或显示名。' }, provider: { type: 'string', description: '可选：模型提供方 id；省略时按 model 在所有提供方中唯一匹配。' }, model: { type: 'string', description: '可选：模型 id（或 provider/model）。' }, reasoningEffort: { type: 'string', description: '可选：推理强度（模型支持时）。' } }, required: ['workspace'], additionalProperties: false },
  },
  {
    name: 'lysmor_session_send',
    description: '给一个已有 DSH 会话发用户消息。session 可以是精确 sessionId，或会话标题（必须唯一）。mode=queue（默认，排队/空闲即开始）或 steer（插话当前轮）。不修改模型/预设/理智模式。',
    parameters: { type: 'object', properties: { session: { type: 'string', description: '目标会话的 sessionId 或唯一标题。' }, text: { type: 'string', description: '要发送给该会话的用户消息正文。' }, mode: { type: 'string', enum: ['queue', 'steer'], description: '可选：queue（默认）或 steer。' } }, required: ['session', 'text'], additionalProperties: false },
  },
  {
    name: 'lysmor_session_update',
    description: '针对一个已有 DSH 会话管理 Lysmor 接入设置：bound（是否绑定 Lysmor）与 rational（是否启用绝对理智模式）。session 可以是精确 sessionId 或唯一标题；至少给 bound 或 rational 布尔字段。新建会话默认 bound=true。不自动设置/抢占 __primary：无主会话（__primary 为空）时 bound=true 本就 active；已有别的主会话时默认只绑定为附着会话（active=false），只有明确传 takeover:true 且 bound:true 才接管 __primary；bound=false 会清除本会话的主会话资格（若它正是主会话）。通话控制会话由插件托管，不能解绑或接管主会话，但可以切自己的 rational；不修改全局默认模型。',
    parameters: { type: 'object', properties: { session: { type: 'string', description: '目标会话的 sessionId 或唯一标题。' }, bound: { type: 'boolean', description: '可选：是否绑定 Lysmor（true=绑定；不写 __primary，无主会话时 bound 即 active；false=解绑并清除本会话主会话资格（若它正是主会话）；控制会话不可解绑）。' }, rational: { type: 'boolean', description: '可选：是否启用该会话的绝对理智模式。' }, takeover: { type: 'boolean', description: '可选（默认 false）：仅在 bound:true 且用户明确要求把 Lysmor 主会话切到该会话时传 true 接管 __primary，旧主会话降级。' } }, required: ['session'], additionalProperties: false },
  },
  {
    name: 'lysmor_delegations_list',
    description: '只读监控自己派发的任务：返回当前调用会话通过 lysmor_session_create/lysmor_session_send 派发过的会话任务实时状态（running / queued / waiting_input / completed / dispatched / missing），以及本会话派出的 DSH 子代理（优先读 DSH subagents.listDescendants 目录，给出 activity/mode/path；服务不可用时回退 sessionController.list 的 origin=subagent、parentSessionId=当前会话）。通话控制会话既可自己执行任务，也可在派发后周期性调用本工具监听进度、汇报完成或阻塞。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
]

export function createCallToolHandlers(options) {
  const ctx = options && options.ctx
  const sessionStateOpt = options && options.sessionState
  const fallbackStore = {}
  function readStore() {
    try {
      if (sessionStateOpt && typeof sessionStateOpt.getStore === 'function') {
        const s = sessionStateOpt.getStore()
        if (s && typeof s === 'object') return s
      }
    } catch {}
    return fallbackStore
  }
  function saveStoreSafe() {
    try {
      if (sessionStateOpt && typeof sessionStateOpt.saveStore === 'function') {
        const r = sessionStateOpt.saveStore()
        return r !== false
      }
      return true
    } catch { return false }
  }
  const delegationsByOwner = new Map()
  function recordDelegation(exec, rec) {
    const owner = callerSidOf(exec)
    if (!owner) return null
    const list = delegationsByOwner.get(owner) || []
    const item = Object.assign({}, rec, { id: 'dg-' + randomUUID(), ownerSid: owner, at: Date.now(), seenRunning: false, lastStatus: '' })
    if (item.task != null) item.task = String(item.task).slice(0, 600)
    list.push(item)
    while (list.length > 50) list.shift()
    delegationsByOwner.set(owner, list)
    return item
  }

  async function workspacesList() {
    const wr = workspaceRows(ctx)
    if (wr.error) return { ok: false, error: wr.error }
    const list = wr.workspaces.map(function (ws) {
      const ids = (Array.isArray(ws.sessionIds) ? ws.sessionIds : []).map(String)
      return { id: String(ws.id), title: String(ws.title), path: String(ws.path), builtin: isBuiltinWorkspace(ws), sessionCount: ids.length, sessionIds: ids }
    })
    return { ok: true, workspaces: list }
  }

  async function workspaceCreate(args) {
    const a = args || {}
    const p = String(a.path == null ? '' : a.path).trim()
    if (!p) return { ok: false, error: '缺少 path（必须是已存在的目录）' }
    const wr = workspaceRows(ctx)
    if (wr.error) return { ok: false, error: wr.error }
    try {
      const st = fs.statSync(p)
      if (!st.isDirectory()) return { ok: false, error: 'path 不是目录：' + p }
    } catch (e) { return { ok: false, error: '目录不存在或不可访问：' + p + '（本工具不创建目录，请先创建）' } }
    const title = a.title != null ? String(a.title).trim() : ''
    try {
      if (typeof wr.reg.create !== 'function') return { ok: false, error: '宿主 workspaceRegistry 不支持 create' }
      const ws = await Promise.resolve(wr.reg.create(p, title || undefined))
      if (!ws) return { ok: false, error: '宿主未返回工作区' }
      if (title && String(ws.title) !== title && typeof ws.setTitle === 'function') { try { await Promise.resolve(ws.setTitle(title)) } catch {} }
      return { ok: true, workspace: { id: String(ws.id), title: String(ws.title), path: String(ws.path), builtin: isBuiltinWorkspace(ws) } }
    } catch (e) { return { ok: false, error: '创建工作区失败：' + errMsg(e) } }
  }

  async function workspaceUpdate(args) {
    const a = args || {}
    const title = String(a.title == null ? '' : a.title).trim()
    if (!title) return { ok: false, error: '缺少 title（新标题）' }
    const wr = workspaceRows(ctx)
    if (wr.error) return { ok: false, error: wr.error }
    const hit = resolveWorkspace(wr.reg, wr.workspaces, a.workspace)
    if (hit.error) return { ok: false, error: hit.error }
    const ws = hit.ws
    try {
      if (typeof ws.setTitle !== 'function') return { ok: false, error: '宿主工作区不支持 setTitle' }
      await Promise.resolve(ws.setTitle(title))
      return { ok: true, workspace: { id: String(ws.id), title: String(ws.title || title), path: String(ws.path) } }
    } catch (e) { return { ok: false, error: '重命名工作区失败：' + errMsg(e) } }
  }

  async function sessionsList(args) {
    const a = args || {}
    let loaded
    try { loaded = await loadSessionRows(ctx) } catch (e) { return { ok: false, error: errMsg(e) } }
    let rows = loaded.rows
    if (a.workspace != null && String(a.workspace).trim() !== '') {
      const r = resolveWorkspace(loaded.reg, loaded.workspaces, a.workspace)
      if (r.error) return { ok: false, error: r.error }
      rows = rows.filter(function (row) { return row.workspaceId === String(r.ws.id) })
    }
    let limit = Number(a.limit)
    if (!Number.isFinite(limit) || limit <= 0) limit = 50
    limit = Math.min(100, Math.floor(limit))
    const allStore = readStore()
    const primaryNow = typeof allStore.__primary === 'string' ? allStore.__primary : ''
    rows = rows.map(function (r) {
      const st = (allStore && allStore[r.sessionId]) || {}
      const bound = st.bound === true
      return Object.assign({}, r, {
        bound: bound,
        rational: st.rational === true,
        control: st.control === true,
        primary: primaryNow === r.sessionId,
        active: st.control === true || (bound && (!primaryNow || primaryNow === r.sessionId)),
      })
    })
    const total = rows.length
    return { ok: true, total, count: Math.min(total, limit), sessions: rows.slice(0, limit) }
  }

  async function modelsList() {
    const llm = svcOf(ctx, 'llm')
    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return { ok: false, error: '宿主缺少 llm 模型服务，无法列出模型' }
    let rawProviders = []
    try { rawProviders = llm.listProviders() || [] } catch (e) { return { ok: false, error: '读取模型提供方失败：' + errMsg(e) } }
    const providers = rawProviders.map(function (p) {
      const id = String((p && (p.id || p.provider)) || '')
      const name = p && (p.name || p.displayName) ? String(p.name || p.displayName) : id
      return id ? { id, name } : null
    }).filter(Boolean)
    const models = []
    const errors = []
    for (const p of providers) {
      try {
        for (const m of ((await llm.listModels(p.id)) || [])) {
          if (!m) continue
          const id = String(m.id || m.model || '')
          if (id) models.push({ provider: String(m.provider || p.id), id, name: String(m.name || id) })
        }
      } catch (e) { errors.push({ provider: p.id, error: errMsg(e) }) }
    }
    let def = null
    const adm = svcOf(ctx, 'agentDefaultModel')
    try {
      if (adm && typeof adm.currentSelection === 'function') {
        const s = await adm.currentSelection()
        if (s) def = { provider: String(s.provider), model: String(s.model), ...(s.reasoningEffort ? { reasoningEffort: String(s.reasoningEffort) } : {}) }
      }
    } catch {}
    return { ok: true, default: def, providers, models, ...(errors.length ? { errors } : {}) }
  }

  async function sessionCreate(args, exec) {
    const a = args || {}
    const wr = workspaceRows(ctx)
    if (wr.error) return { ok: false, error: wr.error }
    const wq = a.workspace != null ? String(a.workspace) : ''
    const r = resolveWorkspace(wr.reg, wr.workspaces, wq)
    if (r.error) return { ok: false, error: r.error }
    const ws = r.ws
    const pr = await resolvePreset(ctx, a.agentPreset)
    if (pr.error) return { ok: false, error: pr.error }
    const mr = await resolveModel(ctx, a)
    if (mr.error) return { ok: false, error: mr.error }
    const sc = svcOf(ctx, 'sessionController')
    if (!sc || typeof sc.create !== 'function') return { ok: false, error: '宿主缺少 sessionController，无法创建会话' }
    // 传全新的 sessionId 强制新建会话；不传时宿主会复用该工作区里的空白会话，不符合『新增会话』语义。
    const freshSessionId = 'session-' + randomUUID()
    let created
    try { created = await sc.create({ workspaceId: ws.id, sessionId: freshSessionId, ...(pr.preset ? { agentPreset: pr.preset } : {}) }) } catch (e) { return { ok: false, error: '创建会话失败：' + errMsg(e), stage: 'create' } }
    const sid = String((created && created.sessionId) || '')
    if (!sid) return { ok: false, error: 'sessionController.create 未返回 sessionId', stage: 'create' }
    const out = { ok: true, sessionId: sid, workspaceId: String(ws.id), workspace: String(ws.title), title: null, agentPreset: (created && created.agentPreset) || pr.preset || null, model: null, promptSent: false, bound: false, rational: false, primary: null, active: false, warnings: [] }
    try {
      const all = readStore()
      const had = Object.prototype.hasOwnProperty.call(all, sid)
      const prevSt = had && all[sid] && typeof all[sid] === 'object' ? Object.assign({}, all[sid]) : null
      const prevPrimary = Object.prototype.hasOwnProperty.call(all, '__primary') ? all.__primary : undefined
      const st = all[sid] || (all[sid] = {})
      if (st.control !== true) st.bound = true
      if (typeof st.rational !== 'boolean') st.rational = false
      out.bound = st.bound !== false
      out.rational = st.rational === true
      out.primary = typeof all.__primary === 'string' ? all.__primary : null
      out.active = st.control === true || (st.bound === true && (!all.__primary || all.__primary === sid))
      const saved = saveStoreSafe()
      out.persisted = saved
      if (!saved) {
        if (had) all[sid] = prevSt; else delete all[sid]
        if (prevPrimary === undefined) delete all.__primary; else all.__primary = prevPrimary
        out.bound = false; out.rational = false; out.active = false
        out.warnings.push('默认绑定未能落盘，重启后不会保留')
      }
    } catch (e) { out.warnings.push('设置默认绑定失败：' + errMsg(e)) }
    const title = a.title != null ? String(a.title).trim() : ''
    if (title) {
      try { if (typeof sc.rename === 'function') await sc.rename({ sessionId: sid, title }); out.title = title } catch (e) { out.warnings.push('设置标题失败：' + errMsg(e)) }
    }
    if (mr.selection) {
      try {
        // 只把模型装到新会话自己的 agent 上；不调用 sessionController.selectModel（它会 saveSelection 改全局默认模型）。
        if (typeof sc.resolveAgent !== 'function') throw new Error('宿主不支持 resolveAgent')
        const resolvedAgent = await sc.resolveAgent(sid)
        if (resolvedAgent && resolvedAgent.error) throw new Error(resolvedAgent.error.message || String(resolvedAgent.error))
        const agent = resolvedAgent && resolvedAgent.agent
        if (!agent || !agent.model || typeof agent.model.select !== 'function') throw new Error('宿主不支持会话级模型选择')
        await agent.model.select(mr.selection)
        out.model = mr.selection
      } catch (e) { out.warnings.push('模型选择失败：' + errMsg(e)) }
    }
    const prompt = a.prompt != null ? String(a.prompt) : ''
    if (prompt.trim()) {
      if (typeof sc.prompt !== 'function') out.warnings.push('宿主不支持 prompt，初始指令未发送')
      else {
        try {
          await sc.prompt({ sessionId: sid, requestId: randomUUID(), mode: 'queue', content: [{ type: 'text', text: prompt }] }, withSignal(15000))
          out.promptSent = true
        } catch (e) { out.warnings.push('初始指令发送失败：' + errMsg(e)) }
      }
    }
    if (out.promptSent) {
      try { recordDelegation(exec, { kind: 'created', sessionId: out.sessionId, title: out.title, workspaceId: out.workspaceId, workspaceTitle: out.workspace, task: prompt, mode: 'queue' }) } catch {}
    }
    return out
  }

  async function sessionSend(args, exec) {
    const a = args || {}
    const target = a.session != null ? String(a.session).trim() : ''
    const text = a.text != null ? String(a.text) : ''
    if (!target) return { ok: false, error: '缺少 session（sessionId 或会话标题）' }
    if (!text.trim()) return { ok: false, error: '缺少非空 text' }
    const sc = svcOf(ctx, 'sessionController')
    if (!sc || typeof sc.prompt !== 'function') return { ok: false, error: '宿主缺少 sessionController，无法发送消息' }
    let loaded
    try { loaded = await loadSessionRows(ctx) } catch (e) { return { ok: false, error: errMsg(e) } }
    const hit = resolveSessionRow(loaded, target)
    if (hit.error) return { ok: false, error: hit.error }
    const row = hit.row
    const mode = a.mode === 'steer' ? 'steer' : 'queue'
    try { await sc.prompt({ sessionId: row.sessionId, requestId: randomUUID(), mode, content: [{ type: 'text', text }] }, withSignal(15000)) } catch (e) { return { ok: false, error: '发送消息失败：' + errMsg(e) } }
    try { recordDelegation(exec, { kind: 'sent', sessionId: row.sessionId, title: row.title, workspaceId: row.workspaceId, workspaceTitle: row.workspaceTitle, task: text, mode: mode }) } catch {}
    return { ok: true, sessionId: row.sessionId, title: row.title, workspaceTitle: row.workspaceTitle, mode, accepted: true }
  }

  async function sessionUpdate(args, exec) {
    const a = args || {}
    const target = a.session != null ? String(a.session).trim() : ''
    if (!target) return { ok: false, error: '缺少 session（sessionId 或会话标题）' }
    if (a.bound != null && typeof a.bound !== 'boolean') return { ok: false, error: 'bound 必须是布尔值' }
    if (a.rational != null && typeof a.rational !== 'boolean') return { ok: false, error: 'rational 必须是布尔值' }
    if (a.takeover != null && typeof a.takeover !== 'boolean') return { ok: false, error: 'takeover 必须是布尔值' }
    const hasBound = typeof a.bound === 'boolean'
    const hasRational = typeof a.rational === 'boolean'
    const takeover = a.takeover === true
    if (!hasBound && !hasRational) return { ok: false, error: '至少提供 bound 或 rational 布尔值' }
    if (takeover && !(hasBound && a.bound === true)) return { ok: false, error: 'takeover 只能与 bound:true 一起用' }
    let loaded
    try { loaded = await loadSessionRows(ctx) } catch (e) { return { ok: false, error: errMsg(e) } }
    const hit = resolveSessionRow(loaded, target)
    if (hit.error) return { ok: false, error: hit.error }
    const row = hit.row
    const all = readStore()
    const had = Object.prototype.hasOwnProperty.call(all, row.sessionId)
    const prevSt = had && all[row.sessionId] && typeof all[row.sessionId] === 'object' ? Object.assign({}, all[row.sessionId]) : null
    const prevPrimary = Object.prototype.hasOwnProperty.call(all, '__primary') ? all.__primary : undefined
    const st = all[row.sessionId] || (all[row.sessionId] = {})
    if (st.control === true && hasBound && a.bound === false) return { ok: false, error: 'Lysmor-Sessions 通话控制会话由插件托管，不能解绑', control: true, sessionId: row.sessionId }
    if (st.control === true && takeover) return { ok: false, error: '通话控制会话不能接管为主会话', control: true, sessionId: row.sessionId }
    if (hasBound && st.control !== true) {
      st.bound = a.bound
      if (a.bound === false) {
        if (all.__primary === row.sessionId) delete all.__primary
      } else if (takeover) all.__primary = row.sessionId
    }
    if (hasRational) st.rational = a.rational
    if (st.control === true) st.bound = true
    if (!saveStoreSafe()) {
      if (had) all[row.sessionId] = prevSt; else delete all[row.sessionId]
      if (prevPrimary === undefined) delete all.__primary; else all.__primary = prevPrimary
      return { ok: false, code: 'E_STATE_PERSIST', error: '会话设置未能落盘，未生效（已恢复原状态）', sessionId: row.sessionId }
    }
    const primaryNow = typeof all.__primary === 'string' ? all.__primary : ''
    const active = st.control === true || (st.bound === true && (!primaryNow || primaryNow === row.sessionId))
    return {
      ok: true, sessionId: row.sessionId, title: row.title, workspaceId: row.workspaceId, workspaceTitle: row.workspaceTitle,
      bound: st.bound === true, rational: st.rational === true, control: st.control === true,
      primary: primaryNow || null, active: active, tookOver: takeover && primaryNow === row.sessionId,
    }
  }

  async function delegationsList(args, exec) {
    const owner = callerSidOf(exec)
    if (!owner) return { ok: false, error: '无法确定调用会话：请从通话控制会话（或任意 DSH 会话）内调用此工具' }
    const sc = svcOf(ctx, 'sessionController')
    let loaded
    try { loaded = await loadSessionRows(ctx, { includeHidden: true }) } catch (e) { return { ok: false, error: errMsg(e) } }
    const byId = new Map(loaded.rows.map(function (r) { return [r.sessionId, r] }))
    async function probe(sid) {
      if (!sc || typeof sc.state !== 'function') return null
      try { return await sc.state({ sessionId: sid }, withSignal(2500)) } catch { return null }
    }
    const tracked = (delegationsByOwner.get(owner) || []).slice()
    const tasks = []
    for (const rec of tracked) {
      const row = byId.get(rec.sessionId) || null
      const st = await probe(rec.sessionId)
      const running = !!(st && st.running) || !!(row && row.running)
      const pendingInput = (st && Array.isArray(st.pendingInput)) ? st.pendingInput.map(String) : []
      const queueLen = st && Array.isArray(st.queue) ? st.queue.length : null
      if (running) rec.seenRunning = true
      let status = 'missing'
      if (!row && !st) status = 'missing'
      else if (pendingInput.length) status = 'waiting_input'
      else if (running) status = 'running'
      else if (queueLen != null && queueLen > 0) status = 'queued'
      else if (row && row.blank) status = 'queued'
      else if (rec.seenRunning) status = 'completed'
      else status = 'dispatched'
      const changed = !!rec.lastStatus && rec.lastStatus !== status
      rec.lastStatus = status
      tasks.push({
        kind: rec.kind, id: rec.id, sessionId: rec.sessionId,
        title: row ? (row.title || rec.title || '') : (rec.title || ''),
        workspaceId: row ? row.workspaceId : (rec.workspaceId || null),
        workspaceTitle: row ? row.workspaceTitle : (rec.workspaceTitle || null),
        task: rec.task || '', mode: rec.mode || null, dispatchedAt: rec.at,
        updatedAt: row ? row.updatedAt : null, running: running, status: status, changed: changed,
        pendingInput: pendingInput, queueLength: queueLen, active: !!(st && st.active), origin: 'tracked',
      })
    }
    let subagents = []
    let subagentSource = 'sessionController.list'
    const subagentDiagnostics = []
    const subSvc = svcOf(ctx, 'subagents')
    if (subSvc && typeof subSvc.listDescendants === 'function') {
      try {
        const catalog = await subSvc.listDescendants(owner, withSignal(4000)) || []
        subagentSource = 'subagents.listDescendants'
        for (const entry of catalog) {
          if (!entry || entry.id == null) continue
          if (entry.kind === 'diagnostic') {
            subagentDiagnostics.push({ sessionId: String(entry.id), reason: entry.reason || 'unknown' })
            continue
          }
          const sid = String(entry.id)
          const row = byId.get(sid) || null
          const st = await probe(sid)
          const stateKnown = !!(st && typeof st.running === 'boolean')
          const running = stateKnown ? st.running === true : (entry.activity === 'running' || !!(row && row.running))
          const pendingInput = (st && Array.isArray(st.pendingInput)) ? st.pendingInput.map(String) : []
          const queueLen = st && Array.isArray(st.queue) ? st.queue.length : null
          let status = 'queued'
          if (pendingInput.length) status = 'waiting_input'
          else if (running) status = 'running'
          else if (queueLen != null && queueLen > 0) status = 'queued'
          else if (entry.activity === 'inactive') status = 'inactive'
          else if (stateKnown) status = 'completed'
          subagents.push({
            kind: 'subagent', source: 'subagents.listDescendants', sessionId: sid,
            title: entry.name || entry.label || (row && row.title) || '',
            name: entry.name || null, label: entry.label || null, mode: entry.mode || null,
            parentSessionId: entry.parentId ? String(entry.parentId) : owner,
            depth: entry.depth != null ? Number(entry.depth) : null, path: entry.path || null,
            activity: entry.activity || null, updatedAt: row ? row.updatedAt : null,
            running: running, status: status, pendingInput: pendingInput,
            queueLength: queueLen, active: !!(st && st.active),
          })
        }
      } catch (e) {
        subagents = []
        subagentSource = 'sessionController.list'
        subagentDiagnostics.length = 0
      }
    }
    if (subagentSource === 'sessionController.list') {
      for (const row of loaded.rows) {
        if (row.origin !== 'subagent' || row.parentSessionId !== owner) continue
        const st = await probe(row.sessionId)
        const running = !!(st && st.running) || row.running === true
        const pendingInput = (st && Array.isArray(st.pendingInput)) ? st.pendingInput.map(String) : []
        const queueLen = st && Array.isArray(st.queue) ? st.queue.length : null
        let status = 'queued'
        if (pendingInput.length) status = 'waiting_input'
        else if (running) status = 'running'
        else if (queueLen != null && queueLen > 0) status = 'queued'
        else if (row.blank) status = 'queued'
        else status = 'completed'
        subagents.push({
          kind: 'subagent', source: 'sessionController.list', sessionId: row.sessionId, title: row.title || '',
          parentSessionId: row.parentSessionId, updatedAt: row.updatedAt,
          running: running, status: status, pendingInput: pendingInput,
          queueLength: queueLen, active: !!(st && st.active),
        })
      }
    }
    tasks.sort(function (a, b) { return (Number(b.running) - Number(a.running)) || (Number(b.updatedAt || 0) - Number(a.updatedAt || 0)) })
    subagents.sort(function (a, b) { return (Number(b.running) - Number(a.running)) || (Number(b.updatedAt || 0) - Number(a.updatedAt || 0)) })
    const all = tasks.concat(subagents)
    const activeCount = all.filter(function (x) { return x.status === 'running' || x.status === 'waiting_input' }).length
    return {
      ok: true, ownerSid: owner, count: all.length, activeCount: activeCount,
      tasks: tasks, subagents: subagents, subagentSource: subagentSource,
      ...(subagentDiagnostics.length ? { subagentDiagnostics: subagentDiagnostics } : {}),
      at: Date.now(),
      note: 'tasks 是本会话通过 lysmor_session_create / lysmor_session_send 派发的会话任务；subagents 是本会话通过 DSH subagent 派出的子代理（优先用 DSH subagents.listDescendants 目录，失败回退 sessionController.list）。running / queued / waiting_input 需继续轮询；completed 表示已观测到运行结束。执行者也可以是自己：简单任务直接做，派发任务用本工具监听。',
    }
  }

  return {
    lysmor_workspaces_list: workspacesList,
    lysmor_workspace_create: workspaceCreate,
    lysmor_workspace_update: workspaceUpdate,
    lysmor_sessions_list: sessionsList,
    lysmor_models_list: modelsList,
    lysmor_session_create: sessionCreate,
    lysmor_session_send: sessionSend,
    lysmor_session_update: sessionUpdate,
    lysmor_delegations_list: delegationsList,
  }
}

export function registerCallTools(ctx, options = {}) {
  const handlers = createCallToolHandlers({ ctx, sessionState: options && options.sessionState })
  const output = (options && options.toolOutput) || { schema: { type: 'string' }, render: function (_args, value) { return [{ type: 'text', text: String(value == null ? '' : value) }] } }
  const getCallHub = typeof options.getCallHub === 'function' ? options.getCallHub : () => null
  // 会话管理类工具只允许当前通话控制会话调用：防止普通会话/子代理/提示注入跨会话发消息或抢占主会话。
  // 未注入 getCallHub 的单元测试/旧场景保持原行为；index.js 生产接线总会提供 getCallHub。
  const CALL_SCOPE_TOOLS = new Set(['lysmor_workspace_create', 'lysmor_workspace_update', 'lysmor_session_create', 'lysmor_session_send', 'lysmor_session_update'])
  let registered = 0
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') return { registered: 0, handlers }
  for (const def of CALL_TOOL_DEFS) {
    const handler = handlers[def.name]
    ctx.tools.register({
      name: def.name,
      description: def.description,
      parameters: def.parameters,
      output,
      async execute(args, exec) {
        try {
          if (CALL_SCOPE_TOOLS.has(def.name)) {
            const hub = getCallHub()
            if (hub) {
              const sid = callerSidOf(exec)
              const active = hub.active
              const allowed = !!(active && sid && typeof hub.isControlSession === 'function' && hub.isControlSession(sid))
              if (!allowed) return JSON.stringify({ ok: false, code: 'E_CALL_CONTROL_ONLY', error: '只有当前通话控制会话可以调用会话管理工具（调度/管理仅限通话中的她）' })
            }
          }
          return JSON.stringify(await handler(args || {}, exec))
        } catch (e) { return JSON.stringify({ ok: false, error: errMsg(e) }) }
      },
    })
    registered++
  }
  return { registered, handlers }
}
