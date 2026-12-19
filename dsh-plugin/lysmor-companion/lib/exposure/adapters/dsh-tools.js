/** DSH 工具适配器：唯一允许调用 ctx.tools.register / ctx.tools.guard / per-agent tools.restrict 的模块。
 *  设计：docs/design-single-source-exposure-2026-12-19.md §5.6 A / §6 M1–M3。 */
import { EXPOSURE_MANIFEST, } from '../index.js'
import { normalizeExposureConfig, allowedToolNames, isToolAllowed, createExposureToolGuard } from '../policy.js'
import { compileToolSchema } from '../compile.js'

const REGISTRATION_AUDIT = []

export function getToolRegistrationAudit() { return REGISTRATION_AUDIT.slice() }

function toolNameList(scopedTools) {
  try {
    const out = []
    if (scopedTools && typeof scopedTools.getAll === 'function') {
      const all = scopedTools.getAll()
      if (Array.isArray(all)) {
        for (const it of all) {
          if (typeof it === 'string') out.push(it)
          else if (it && (it.name || it.dshName || it.id)) out.push(String(it.name || it.dshName || it.id))
        }
      }
    } else if (scopedTools && typeof scopedTools.list === 'function') {
      const all = scopedTools.list()
      if (Array.isArray(all)) for (const it of all) if (typeof it === 'string') out.push(it); else if (it && it.name) out.push(String(it.name))
    }
    return out
  } catch { return [] }
}

function scopedToolsOf(agent) {
  let st = null
  try {
    if (agent && agent.ctx && typeof agent.ctx.get === 'function') st = agent.ctx.get('tools')
    if (!st && agent && agent.ctx && agent.ctx.tools) st = agent.ctx.tools
  } catch { st = null }
  return st
}

const RESTRICTION_STATES = new WeakMap() // agent -> Map<tracker, { dispose, allow, scope }>
const DEFAULT_TRACKER = Object.freeze({ agents: null })

function trackerFor(options) {
  const t = options && options.tracker
  return t && typeof t === 'object' ? t : DEFAULT_TRACKER
}

function stateOf(agent, tracker) {
  const m = RESTRICTION_STATES.get(agent)
  return m ? m.get(tracker) || null : null
}

function setStateOf(agent, tracker, state) {
  let m = RESTRICTION_STATES.get(agent)
  if (!m) { m = new Map(); RESTRICTION_STATES.set(agent, m) }
  m.set(tracker, state)
}

/** 释放该 agent 在本适配器 tracker 下持有的旧 restriction（真实宿主 tools.restrict 返回 disposer）。 */
export function releaseAgentExposurePolicy(agent, options = {}) {
  const tracker = trackerFor(options)
  if (!agent) return false
  const m = RESTRICTION_STATES.get(agent)
  const cur = m && m.get(tracker)
  if (!cur) return false
  try { if (typeof cur.dispose === 'function') cur.dispose() } catch { /* 宿主已释放/上下文已销毁时忽略 */ }
  m.delete(tracker)
  if (!m.size) RESTRICTION_STATES.delete(agent)
  if (tracker.agents && typeof tracker.agents.delete === 'function') tracker.agents.delete(agent)
  return true
}

/** 当前适配器为 agent 持有的 restriction 诊断快照（不暴露内部 disposer）。 */
export function getAgentExposurePolicyState(agent, options = {}) {
  const cur = agent ? stateOf(agent, trackerFor(options)) : null
  return cur ? { applied: true, scope: cur.scope, allow: cur.allow.slice(), hasDisposer: typeof cur.dispose === 'function' } : null
}

/** 按 agent 隐藏不允许的插件工具：只从当前可见集合中减掉被策略拒绝的 manifest 工具，保留宿主工具。
 *  真实 DSH tools.restrict() 返回精确 disposer 且多条 restriction 取交集；所以每次重算必须先释放旧
 *  restriction 再按当前 scope 重新计算 allow（可扩可收）。无法枚举可见工具时退回 guard-only。 */
export function applyAgentExposurePolicy(agent, options = {}) {
  const { manifest, resolveScope, config } = options
  const tracker = trackerFor(options)
  const pol = normalizeExposureConfig(config)
  if (!agent) return { applied: false, reason: 'no-agent' }
  // 先释放旧 restriction（即使接下来切到 legacy/branch 也不能遗留上次的 allow 交集）。
  releaseAgentExposurePolicy(agent, { tracker })
  if (pol.scopeEnforcement !== 'strict') return { applied: false, reason: 'legacy-enforcement' }
  const scope = typeof resolveScope === 'function' ? resolveScope(agent) : 'unbound'
  // 先登记为已跟踪，再按 scope 决定是否加 restriction：branch 期间虽然由分支 restriction 接管，
  // 但后续若离开 branch（或 syncAll 重算）仍必须能找回这个 agent。
  if (tracker.agents && typeof tracker.agents.add === 'function') tracker.agents.add(agent)
  if (scope === 'branch') return { applied: false, reason: 'branch-owned-by-branch-restriction', scope }
  const st = scopedToolsOf(agent)
  if (!st || typeof st.restrict !== 'function') return { applied: false, reason: 'host-no-restrict', scope }
  const visible = toolNameList(st)
  if (!visible.length) return { applied: false, reason: 'host-cannot-enumerate-visible-tools', scope }
  const allowed = new Set(allowedToolNames(manifest, scope, { enforcement: 'strict' }))
  const manifestNames = new Set((manifest.tools || []).map(t => t.dshName || t.id))
  const nextAllow = []
  for (const n of visible) {
    // 真实 DSH tools.restrict() 明确禁止在 allow 中点名保留入口 run_code（会抛错使整次收紧失效）；
    // 它是 PTC 程序入口而非继承工具，不在 allow 中也不会被本策略误放行插件工具。
    if (n === 'run_code') continue
    if (!manifestNames.has(n)) nextAllow.push(n)
    else if (allowed.has(n)) nextAllow.push(n)
  }
  // 允许清单里仍没出现在 visible 的插件工具不强行加入（由宿主/配置决定是否注册）。
  try {
    const out = st.restrict({ allow: nextAllow })
    if (out === false) return { applied: false, reason: 'restrict-rejected', scope }
    setStateOf(agent, tracker, { dispose: typeof out === 'function' ? out : null, allow: nextAllow.slice(), scope })
    return { applied: true, scope, allow: nextAllow }
  } catch (e) {
    return { applied: false, reason: 'restrict-failed: ' + String((e && e.message) || e), scope }
  }
}

/** 导出同步函数：按 agent 当前状态立即重算（释放旧 restriction → 重新计算 → 应用）。 */
export function syncAgentExposurePolicy(agent, options = {}) {
  return applyAgentExposurePolicy(agent, options)
}

/** 注册 manifest 中全部工具（仅调用一次）。handlers 为业务处理器映射；metadata 不在业务模块重复声明。 */
export function mountExposureTools(ctx, options = {}) {
  const manifest = options.manifest || EXPOSURE_MANIFEST
  const handlers = options.handlers || {}
  const toolOutput = options.toolOutput
  const config = options.config || {}
  const resolveScope = typeof options.resolveScope === 'function' ? options.resolveScope : () => 'unbound'
  const getCallHub = typeof options.getCallHub === 'function' ? options.getCallHub : () => null
  const pol = normalizeExposureConfig(config)
  const enforcement = pol.scopeEnforcement
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    return { registered: 0, syncAgent() { return { applied: false, reason: 'host-no-tools' } }, syncAll() { return [] }, releaseAgent() { return false }, getAgentState() { return null }, trackedCount() { return 0 } }
  }
  let registered = 0
  for (const entry of manifest.tools) {
    const name = entry.dshName
    const handler = handlers[name]
    if (typeof handler !== 'function') continue
    const schema = compileToolSchema(entry, config)
    const isJson = entry.serialize === 'json'
    ctx.tools.register({
      name: schema.name,
      description: schema.description,
      parameters: schema.parameters,
      ...(toolOutput ? { output: toolOutput } : {}),
      async execute(args, exec) {
        try {
          const agent = exec && exec.agent
          // 宿主真实调用一定带 exec；测试/内部直接调 handler 且完全省略 exec 时保持旧的可调用性（不绕过 guard）。
          const scope = exec == null ? 'control' : resolveScope(agent)
          const denied = createExposureDeny(manifest, entry, scope, enforcement)
          if (denied) return JSON.stringify({ ok: false, code: denied.code, error: denied.reason })
          if (entry.access && entry.access.kind === 'control-only') {
            const hub = getCallHub()
            if (hub) {
              let sid = ''
              try { sid = String((agent && agent.session && (agent.session.id || (agent.session.header && agent.session.header.id))) || (agent && agent.id) || '') } catch { sid = '' }
              const active = hub.active
              const ok = !!(active && sid && typeof hub.isControlSession === 'function' && hub.isControlSession(sid))
              if (!ok) return JSON.stringify({ ok: false, code: 'E_CALL_CONTROL_ONLY', error: '只有当前通话控制会话可以调用会话管理工具（调度/管理仅限通话中的她）' })
            }
          }
          const result = await handler(args || {}, exec)
          if (isJson && typeof result !== 'string') return JSON.stringify(result)
          return result
        } catch (e) {
          if (isJson) return JSON.stringify({ ok: false, error: String((e && e.message) || e || '未知错误') })
          throw e
        }
      },
    })
    registered++
    REGISTRATION_AUDIT.push({ tool: name, scopes: entry.scopes, access: entry.access.kind, version: entry.version, manifestVersion: manifest.manifestVersion, at: Date.now() })
  }
  // 同步硬拒绝守卫：取代旧 no-op 守卫；仅拦截 manifest 内工具，宿主工具放行。
  try {
    const guard = createExposureToolGuard({ manifest, resolveScope, enforcement })
    const install = () => {
      let dispose = null
      try { dispose = ctx.tools.guard(guard) } catch { return () => {} }
      return () => { try { if (typeof dispose === 'function') dispose() } catch {} }
    }
    if (typeof ctx.effect === 'function') ctx.effect(install, 'lysmor-companion: exposure tool guard')
    else install()
  } catch { /* 旧宿主无 guard */ }
  // 每 agent 可释放 restriction：适配器持有 tracker，状态变化后由 syncAgent/syncAll 重算。
  const tracker = { agents: new Set() }
  const applyFor = (agent) => applyAgentExposurePolicy(agent, { manifest, resolveScope, config, tracker })
  const releaseFor = (agent) => releaseAgentExposurePolicy(agent, { tracker })
  try {
    ctx.on?.('agent/created', ({ agent }) => {
      try { applyFor(agent) } catch { /* guard 仍兜底 */ }
    })
    ctx.on?.('agent/disposed', ({ agent }) => {
      try { releaseFor(agent) } catch { /* ignore */ }
    })
  } catch { /* 旧宿主无 agent/created */ }
  const controller = {
    registered,
    manifestVersion: manifest.manifestVersion,
    manifestHash: manifest.manifestHash,
    scopeEnforcement: enforcement,
    syncAgent(agent) { return applyFor(agent) },
    syncAll() {
      const results = []
      for (const agent of Array.from(tracker.agents)) {
        try { results.push(applyFor(agent)) } catch (e) { results.push({ applied: false, reason: 'sync-failed: ' + String((e && e.message) || e) }) }
      }
      return results
    },
    releaseAgent(agent) { return releaseFor(agent) },
    getAgentState(agent) { return getAgentExposurePolicyState(agent, { tracker }) },
    trackedCount() { return tracker.agents.size },
  }
  return controller
}

function createExposureDeny(manifest, entry, scope, enforcement) {
  if (enforcement === 'legacy') {
    if (entry.access && entry.access.kind === 'control-only' && scope !== 'control') {
      return { code: 'E_CALL_CONTROL_ONLY', reason: '只有当前通话控制会话可以调用该管理工具' }
    }
    return null
  }
  if (entry.access && entry.access.kind === 'control-only' && scope !== 'control') {
    return { code: 'E_CALL_CONTROL_ONLY', reason: '只有当前通话控制会话可以调用该管理工具' }
  }
  if (!isToolAllowed(manifest, entry.dshName, scope, { enforcement })) {
    return { code: 'E_SCOPE_DENIED', reason: '当前会话作用域（' + scope + '）不暴露工具 ' + entry.dshName }
  }
  return null
}

/** 兼容旧 registerCallTools：只注册一组工具条目（仍受同一适配器与策略约束）。 */
export function registerEntries(ctx, entries, handlers, options = {}) {
  const manifest = { tools: entries, rules: [], contexts: [], manifestVersion: options.manifestVersion || 0, manifestHash: '' }
  return mountExposureTools(ctx, { ...options, manifest, handlers })
}
