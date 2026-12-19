/** ExposurePolicy：按 scope + 配置计算可见工具；默认 strict（默认拒绝），legacy 仅在显式配置时回退迁移前全局可见。 */
export function normalizeExposureConfig(config) {
  const e = (config && typeof config === 'object' && config.exposure) || {}
  // 只有显式 legacy 才回退；缺省/未知值都落到安全默认 registry/strict。
  const mode = e.mode === 'legacy' ? 'legacy' : 'registry'
  const scopeEnforcement = e.scopeEnforcement === 'legacy' ? 'legacy' : 'strict'
  const auditEnabled = !(e.audit && e.audit.enabled === false)
  return { mode, scopeEnforcement, auditEnabled }
}

export function toolVisibleInScope(tool, scope) {
  if (!tool) return false
  const scopes = Array.isArray(tool.scopes) ? tool.scopes : []
  if (scopes.includes(scope)) return true
  // rational 与 bound 的工具面一致（设计 §5.5：同上，显式工具控制可用）。
  if (scope === 'rational' && scopes.includes('bound')) return true
  return false
}

export function allowedToolNames(manifest, scope, opts = {}) {
  const enforcement = opts.enforcement || 'strict'
  const tools = (manifest && Array.isArray(manifest.tools)) ? manifest.tools : []
  if (enforcement === 'legacy') return tools.map(t => t.dshName || t.id)
  if (scope === 'unbound' || scope === 'talk' || scope === 'branch') return []
  return tools.filter(t => toolVisibleInScope(t, scope)).map(t => t.dshName || t.id)
}

export function isToolAllowed(manifest, name, scope, opts = {}) {
  return allowedToolNames(manifest, scope, opts).includes(String(name || ''))
}

export function denyReasonFor(manifest, name, scope, opts = {}) {
  const tool = (manifest.tools || []).find(t => t.dshName === name || t.id === name)
  const enforcement = opts.enforcement || 'strict'
  if (enforcement === 'legacy') return null
  if (tool && tool.access && tool.access.kind === 'control-only' && scope !== 'control') {
    return { allow: false, code: 'E_CALL_CONTROL_ONLY', reason: '只有当前通话控制会话可以调用该管理工具' }
  }
  if (tool && !isToolAllowed(manifest, tool.dshName, scope, { enforcement })) {
    return { allow: false, code: 'E_SCOPE_DENIED', reason: '当前会话作用域（' + scope + '）不暴露工具 ' + tool.dshName }
  }
  return null
}

/** ctx.tools.guard 的同步拒绝：只作用于本 manifest 的工具；宿主自带工具一律放行。 */
export function createExposureToolGuard({ manifest, resolveScope, enforcement = 'strict' }) {
  return function exposureToolGuard(exec) {
    try {
      const name = String((exec && exec.name) || '')
      if (!name) return undefined
      const tool = (manifest.tools || []).find(t => t.dshName === name || t.id === name)
      if (!tool) return undefined
      if (enforcement === 'legacy') {
        if (tool.access && tool.access.kind === 'control-only') {
          const scope = resolveScope(exec.agent)
          if (scope !== 'control') return { allow: false, code: 'E_CALL_CONTROL_ONLY', reason: '只有当前通话控制会话可以调用该管理工具' }
        }
        return undefined
      }
      const scope = resolveScope(exec.agent)
      const denied = denyReasonFor(manifest, name, scope, { enforcement })
      return denied || undefined
    } catch {
      return { allow: false, code: 'E_SCOPE_ERROR', reason: '暴露策略解析失败，默认拒绝' }
    }
  }
}
