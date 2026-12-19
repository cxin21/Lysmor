import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildManifest, validateManifest, manifestSummary } from '../src/exposure/registry.js'
import { EXPOSURE_MANIFEST } from '../src/exposure/index.js'
import { EXPOSURE_SCOPES, exposureScopeFor } from '../src/exposure/scopes.js'
import { normalizeExposureConfig, allowedToolNames, isToolAllowed, createExposureToolGuard, denyReasonFor } from '../src/exposure/policy.js'
import { compileToolSchema, compileSection, compileVoicePrompt, compileAuxPrompt } from '../src/exposure/compile.js'
import { mountExposureTools, applyAgentExposurePolicy, syncAgentExposurePolicy, getAgentExposurePolicyState, getToolRegistrationAudit } from '../src/exposure/adapters/dsh-tools.js'
import { SECTION_DEFS } from '../src/exposure/adapters/dsh-prompt.js'
import { RATIONAL_CONTRACT, USAGE_RULES, buildSectionText } from '../src/section.js'
import { CALL_CONTROL_PROMPT } from '../src/call-hub.js'
import { TALK_CONTRACT } from '../src/turn/lane.js'
import { CONTEXT_ENTRIES } from '../src/exposure/context.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const fixtures = path.join(here, 'fixtures', 'exposure')

/** 模拟真实 DSH scoped tools：restrict() 返回精确 disposer，多条 restriction 取交集。 */
function makeScopedHost(names) {
  const base = names.slice()
  const active = []
  const calls = []
  const tools = {
    calls,
    getRestrictionCount() { return active.length },
    getAll() {
      let visible = base.slice()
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
  }
  return tools
}

test('M0/M1：manifest 校验通过（26 工具 / 48 规则），摘要稳定', () => {
  const check = validateManifest(EXPOSURE_MANIFEST)
  assert.equal(check.ok, true, check.errors.join('; '))
  const sum = manifestSummary(EXPOSURE_MANIFEST)
  assert.equal(sum.toolCount, 26)
  assert.equal(sum.ruleCount, 63)
  assert.equal(sum.contextCount, CONTEXT_ENTRIES.length)
  assert.match(sum.manifestHash, /^[0-9a-f]{64}$/)
  assert.equal(EXPOSURE_MANIFEST.manifestHash, manifestSummary(EXPOSURE_MANIFEST).manifestHash)
})

test('M0：validateManifest 拒绝重复 ID / 空规则 / 非法 scope / 重复文本', () => {
  const mk = (over = {}) => ({ tools: [{ id: 'lysmor_a', dshName: 'lysmor_a', description: 'd', parameters: { type: 'object', properties: {} }, scopes: ['bound'], access: { kind: 'normal' }, version: 1, descriptionParts: [], resultHints: {} }], rules: [], contexts: [], ...over })
  assert.equal(validateManifest(mk()).ok, true)
  assert.equal(validateManifest(mk({ tools: [mk().tools[0], mk().tools[0]] })).ok, false)
  assert.equal(validateManifest(mk({ tools: [{ ...mk().tools[0], scopes: ['nope'] }] })).ok, false)
  assert.equal(validateManifest(mk({ rules: [{ id: 'r1', text: ' ', channels: ['x'], scopes: ['bound'], version: 1 }] })).ok, false)
  assert.equal(validateManifest(mk({ rules: [{ id: 'r1', text: 'same', channels: ['x'], scopes: ['bound'], version: 1 }, { id: 'r2', text: 'same', channels: ['y'], scopes: ['bound'], version: 1 }] })).ok, false)
  assert.throws(() => buildManifest({ rules: [{ id: 'r1', text: ' ', channels: ['x'], scopes: ['bound'] }] }), /invalid/)
})

test('M1：26 工具 schema/description 与迁移前黄金快照逐字一致', () => {
  const snap = JSON.parse(fs.readFileSync(path.join(fixtures, 'tools-snapshot.json'), 'utf8'))
  assert.equal(snap.tools.length, 26)
  assert.deepEqual(EXPOSURE_MANIFEST.tools.map(t => t.dshName).sort(), snap.tools.map(t => t.name).sort())
  for (const old of snap.tools) {
    const cur = EXPOSURE_MANIFEST.tools.find(t => t.dshName === old.name)
    assert.ok(cur, 'missing ' + old.name)
    const compiled = compileToolSchema(cur)
    assert.equal(compiled.name, old.name)
    assert.equal(compiled.description, old.description, 'description drift: ' + old.name)
    assert.deepEqual(compiled.parameters, old.parameters, 'parameters drift: ' + old.name)
    assert.deepEqual(cur.scopes, old.scopes, 'scopes drift: ' + old.name)
    assert.equal(cur.access.kind, old.access.kind, 'access drift: ' + old.name)
  }
})

test('M3 策略矩阵：strict 下 unbound/talk/branch 零工具；bound/rational 无管理工具；control 全量', () => {
  const list = (scope, enforcement = 'strict') => allowedToolNames(EXPOSURE_MANIFEST, scope, { enforcement })
  for (const unreachable of ['unbound', 'talk', 'branch']) assert.deepEqual(list(unreachable), [], unreachable)
  const bound = list('bound')
  assert.ok(bound.includes('lysmor_live2d') && bound.includes('lysmor_health'))
  assert.ok(bound.includes('lysmor_workspaces_list'), '只读 call 工具 bound 可见')
  for (const n of ['lysmor_workspace_create', 'lysmor_workspace_update', 'lysmor_session_create', 'lysmor_session_send', 'lysmor_session_update']) {
    assert.equal(bound.includes(n), false, 'control-only 不得出现在 bound: ' + n)
    assert.equal(list('rational').includes(n), false, 'control-only 不得出现在 rational: ' + n)
    assert.equal(list('control').includes(n), true, 'control 必须可见: ' + n)
  }
  assert.equal(list('bound').length, 21, '17 直接工具 + 4 只读 call 工具；5 个管理工具仅 control')
  assert.equal(allowedToolNames(EXPOSURE_MANIFEST, 'unbound', { enforcement: 'legacy' }).length, 26)
  assert.equal(isToolAllowed(EXPOSURE_MANIFEST, 'lysmor_live2d', 'rational', { enforcement: 'strict' }), true)
  assert.equal(isToolAllowed(EXPOSURE_MANIFEST, 'lysmor_live2d', 'unbound', { enforcement: 'strict' }), false)
  // E1：helper 缺省即 strict（无需显式 enforcement）；未绑定/talk/branch 默认零工具。
  for (const unreachable of ['unbound', 'talk', 'branch']) assert.deepEqual(allowedToolNames(EXPOSURE_MANIFEST, unreachable), [], 'helper default strict: ' + unreachable)
  assert.equal(isToolAllowed(EXPOSURE_MANIFEST, 'lysmor_live2d', 'unbound'), false)
  assert.equal(denyReasonFor(EXPOSURE_MANIFEST, 'lysmor_live2d', 'unbound').code, 'E_SCOPE_DENIED')
  const defaultGuard = createExposureToolGuard({ manifest: EXPOSURE_MANIFEST, resolveScope: () => 'unbound' })
  assert.equal(defaultGuard({ name: 'lysmor_health', agent: {} }).code, 'E_SCOPE_DENIED')
  assert.equal(defaultGuard({ name: 'bash', agent: {} }), undefined)
})

test('M3：guard 只拦截 manifest 工具，宿主工具放行；列表与调用拒绝一致', () => {
  const scope = { a: 'unbound', b: 'bound', c: 'control', t: 'talk' }
  const guard = createExposureToolGuard({ manifest: EXPOSURE_MANIFEST, resolveScope: (agent) => scope[agent && agent.id] || 'unbound', enforcement: 'strict' })
  assert.equal(guard({ name: 'bash', agent: { id: 'a' } }), undefined, '宿主工具不归插件 guard 管')
  assert.equal(guard({ name: 'lysmor_health', agent: { id: 'a' } }).code, 'E_SCOPE_DENIED')
  assert.equal(guard({ name: 'lysmor_health', agent: { id: 't' } }).code, 'E_SCOPE_DENIED')
  assert.equal(guard({ name: 'lysmor_health', agent: { id: 'b' } }), undefined)
  assert.equal(guard({ name: 'lysmor_session_update', agent: { id: 'b' } }).code, 'E_CALL_CONTROL_ONLY')
  assert.equal(guard({ name: 'lysmor_session_update', agent: { id: 'c' } }), undefined)
  assert.equal(denyReasonFor(EXPOSURE_MANIFEST, 'lysmor_live2d', 'unbound', { enforcement: 'strict' }).code, 'E_SCOPE_DENIED')
  assert.equal(denyReasonFor(EXPOSURE_MANIFEST, 'lysmor_live2d', 'bound', { enforcement: 'strict' }), null)
})

test('M3：adapter 注册 26 工具，execute 二次校验（unbound 拒绝 / bound 管理工具 E_CALL_CONTROL_ONLY / control 放行）', async () => {
  const registered = new Map(); const guards = []; const listeners = new Map()
  const ctx = {
    effect(fn) { fn() },
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) },
    tools: { register(d) { registered.set(d.name, d) }, guard(fn) { guards.push(fn); return () => {} } },
  }
  const handlers = {}
  for (const t of EXPOSURE_MANIFEST.tools) handlers[t.dshName] = async (args) => t.serialize === 'json' ? { ok: true, tool: t.dshName } : 'ok:' + t.dshName
  const hub = { active: { id: 'call1' }, isControlSession: (sid) => sid === 'ctl' }
  const res = mountExposureTools(ctx, { handlers, toolOutput: { schema: { type: 'string' }, render: () => [] }, getCallHub: () => hub, config: { exposure: { mode: 'registry', scopeEnforcement: 'strict' } }, resolveScope: (agent) => ({ a: 'unbound', b: 'bound', ctl: 'control' }[agent && agent.id] || 'unbound') })
  assert.equal(res.registered, 26)
  assert.equal(registered.size, 26)
  assert.equal(guards.length, 1, '必须安装一个 policy 编译的守卫')
  assert.equal(getToolRegistrationAudit().length >= 26, true)
  const call = (name, agent) => registered.get(name).execute({}, { agent: { id: agent, session: { id: agent } } })
  const unbound = JSON.parse(await call('lysmor_health', 'a'))
  assert.equal(unbound.ok, false); assert.equal(unbound.code, 'E_SCOPE_DENIED')
  const boundOk = await call('lysmor_health', 'b')
  assert.equal(boundOk, 'ok:lysmor_health')
  const boundAdmin = JSON.parse(await call('lysmor_session_update', 'b'))
  assert.equal(boundAdmin.code, 'E_CALL_CONTROL_ONLY')
  const ctlAdmin = JSON.parse(await call('lysmor_session_update', 'ctl'))
  assert.equal(ctlAdmin.ok, true); assert.equal(ctlAdmin.tool, 'lysmor_session_update')
  // 列表与调用同源：guard 对 unbound 拒绝同一工具
  assert.equal(guards[0]({ name: 'lysmor_health', agent: { id: 'a' } }).code, 'E_SCOPE_DENIED')
  assert.equal(guards[0]({ name: 'lysmor_health', agent: { id: 'b' } }), undefined)
})

test('M3：per-agent restrict 生命周期：真实 disposer 语义下可扩可收，不叠加 allow 交集', () => {
  const manifestNames = EXPOSURE_MANIFEST.tools.map(t => t.dshName)
  const hostTools = makeScopedHost(['bash', 'read', ...manifestNames])
  const agent = { ctx: { tools: hostTools, get: (n) => n === 'tools' ? hostTools : null } }
  const strictCfg = { exposure: { mode: 'registry', scopeEnforcement: 'strict' } }
  let scope = 'unbound'
  const opts = { manifest: EXPOSURE_MANIFEST, resolveScope: () => scope, config: strictCfg }
  const r = applyAgentExposurePolicy(agent, opts)
  assert.equal(r.applied, true); assert.equal(r.scope, 'unbound')
  assert.equal(hostTools.getRestrictionCount(), 1)
  assert.deepEqual(hostTools.visibleNames().sort(), ['bash', 'read'])
  assert.equal(getAgentExposurePolicyState(agent).scope, 'unbound')
  // 绑定后先释放旧 restriction 再重算：从「只剩宿主机工具」扩回 bound 的 21 个插件工具
  scope = 'bound'
  const r2 = applyAgentExposurePolicy(agent, opts)
  assert.equal(r2.applied, true); assert.equal(r2.scope, 'bound')
  assert.equal(hostTools.getRestrictionCount(), 1, '旧 restriction 必须被释放，不能叠加')
  const vis2 = hostTools.visibleNames()
  assert.ok(vis2.includes('bash') && vis2.includes('read'))
  assert.ok(vis2.includes('lysmor_live2d'))
  assert.equal(vis2.includes('lysmor_session_update'), false, 'control-only 不在 bound 可见')
  assert.equal(vis2.filter(n => n.startsWith('lysmor_')).length, 21)
  // rational：作用域切换并刷新（工具面同 bound；restriction 重建，不叠加）
  scope = 'rational'
  const r2b = syncAgentExposurePolicy(agent, opts)
  assert.equal(r2b.applied, true); assert.equal(r2b.scope, 'rational'); assert.equal(hostTools.getRestrictionCount(), 1)
  assert.equal(hostTools.visibleNames().filter(n => n.startsWith('lysmor_')).length, 21)
  // talk：立即收紧到零插件工具
  scope = 'talk'
  const r3 = applyAgentExposurePolicy(agent, opts)
  assert.equal(r3.scope, 'talk'); assert.deepEqual(hostTools.visibleNames().sort(), ['bash', 'read'])
  // control：放宽到全部 26 个插件工具（含 5 个管理工具）
  scope = 'control'
  const r4 = applyAgentExposurePolicy(agent, opts)
  assert.equal(r4.scope, 'control'); assert.equal(hostTools.visibleNames().filter(n => n.startsWith('lysmor_')).length, 26)
  // branch：由分支自己的 restriction 接管；必须释放本适配器旧 restriction，不得叠加
  scope = 'branch'
  const r5 = applyAgentExposurePolicy(agent, opts)
  assert.equal(r5.applied, false); assert.equal(r5.reason, 'branch-owned-by-branch-restriction')
  assert.equal(hostTools.getRestrictionCount(), 0, '切到 branch 时必须释放旧 restriction')
  assert.equal(hostTools.visibleNames().filter(n => n.startsWith('lysmor_')).length, 26, '释放后由分支既有约束接管，本适配器不再额外限制')
  // 回到 bound 后重新收紧
  scope = 'bound'
  const r6 = applyAgentExposurePolicy(agent, opts)
  assert.equal(r6.applied, true); assert.equal(hostTools.getRestrictionCount(), 1); assert.equal(hostTools.visibleNames().filter(n => n.startsWith('lysmor_')).length, 21)
  // 显式 legacy：释放旧 restriction 并恢复旧全局可见
  const legacy = applyAgentExposurePolicy(agent, { manifest: EXPOSURE_MANIFEST, resolveScope: () => 'unbound', config: { exposure: { scopeEnforcement: 'legacy' } } })
  assert.equal(legacy.applied, false); assert.equal(legacy.reason, 'legacy-enforcement')
  assert.equal(hostTools.getRestrictionCount(), 0)
  // 无法枚举时退回 guard-only
  const noEnum = applyAgentExposurePolicy({ ctx: { tools: { restrict() { throw new Error('should not call') } } } }, opts)
  assert.equal(noEnum.applied, false); assert.equal(noEnum.reason, 'host-cannot-enumerate-visible-tools')
})

test('M3：mount 适配器导出 syncAgent/syncAll；agent/created 首建、scope 变更重算、disposed 释放', () => {
  const registered = new Map(); const guards = []; const listeners = new Map()
  const ctx = {
    effect(fn) { fn() },
    on(name, fn) { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) },
    tools: { register(d) { registered.set(d.name, d) }, guard(fn) { guards.push(fn); return () => {} } },
  }
  const handlers = {}
  for (const t of EXPOSURE_MANIFEST.tools) handlers[t.dshName] = async () => 'ok'
  let scope = 'unbound'
  const res = mountExposureTools(ctx, {
    handlers, toolOutput: { schema: { type: 'string' }, render: () => [] },
    config: { exposure: { mode: 'registry', scopeEnforcement: 'strict' } },
    resolveScope: () => scope,
  })
  assert.equal(typeof res.syncAgent, 'function'); assert.equal(typeof res.syncAll, 'function')
  const names = ['bash', ...EXPOSURE_MANIFEST.tools.map(t => t.dshName)]
  const hostTools = makeScopedHost(names)
  const agent = { id: 'a1', ctx: { tools: hostTools, get: (n) => n === 'tools' ? hostTools : null } }
  for (const fn of listeners.get('agent/created') || []) fn({ agent })
  assert.equal(hostTools.getRestrictionCount(), 1); assert.deepEqual(hostTools.visibleNames().sort(), ['bash'])
  assert.equal(res.getAgentState(agent).scope, 'unbound'); assert.equal(res.trackedCount(), 1)
  scope = 'bound'
  const synced = res.syncAll(); assert.equal(synced.length, 1); assert.equal(synced[0].applied, true)
  assert.equal(hostTools.getRestrictionCount(), 1); assert.equal(hostTools.visibleNames().filter(n => n.startsWith('lysmor_')).length, 21)
  scope = 'talk'
  const r = res.syncAgent(agent); assert.equal(r.scope, 'talk'); assert.deepEqual(hostTools.visibleNames().sort(), ['bash'])
  for (const fn of listeners.get('agent/disposed') || []) fn({ agent })
  assert.equal(hostTools.getRestrictionCount(), 0); assert.equal(res.trackedCount(), 0); assert.equal(res.getAgentState(agent), null)
})

test('M2：稳定规则只在 registry 声明，模块经 compiler 读取；section 输出保持原文', () => {
  assert.equal(typeof RATIONAL_CONTRACT, 'string', '理智规范只剩一份唯一导出 RATIONAL_CONTRACT')
  assert.equal(USAGE_RULES, compileSection(EXPOSURE_MANIFEST, 'system:companion', { scope: 'bound' }), 'bound section = USAGE_RULES')
  assert.ok(USAGE_RULES.includes('单脑') || USAGE_RULES.includes('唯一思考场所'))
  assert.ok(CALL_CONTROL_PROMPT.includes('Lysmor-Sessions') && CALL_CONTROL_PROMPT.length > 1500)
  assert.equal(TALK_CONTRACT.includes('不调用工具'), true)
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'design', {}).source, 'registry-default')
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'design', { design: { prompt: '自定义音色' } }).text, '自定义音色')
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'design', { design: { prompt: '自定义音色' } }).source, 'config-override')
  // 稳定 section 只出现一次各规则
  const text = buildSectionText('s1', { s1: { bound: true, rational: true } }, {}, { personaCard: { initialized: true, pack: { identity: '测试', traits: [], beliefs: [], origins: [] } } })
  assert.equal(text.split('【绝对理智模式').length - 1, 1)
  assert.equal(text.includes(USAGE_RULES), true)
  assert.equal(text.includes(RATIONAL_CONTRACT), true)
  assert.equal(buildSectionText('s1', { s1: { bound: false } }, {}, {}), '')
  // M4：不再维护第二份 CALL_CONTROL_ALLOWED_TOOLS；control 名单唯一源是 manifest/策略编译
  const ctlAllowed = allowedToolNames(EXPOSURE_MANIFEST, 'control')
  for (const n of ['lysmor_workspace_create', 'lysmor_delegations_list', 'lysmor_live2d']) assert.ok(ctlAllowed.includes(n), n)
  assert.equal(new Set(ctlAllowed).size, ctlAllowed.length, '无重复名单项')
  assert.equal(ctlAllowed.length, 26)
})

test('M1/M2 静态门禁：adapter 之外禁止直接工具注册/守卫/稳定 section 注册', () => {
  const srcRoot = path.join(here, '..', 'src')
  const violations = []
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      const p = path.join(dir, f)
      const st = fs.statSync(p)
      if (st.isDirectory()) { walk(p); continue }
      if (!p.endsWith('.js')) continue
      const rel = path.relative(srcRoot, p).replace(/\\/g, '/')
      if (rel.startsWith('exposure/adapters/')) continue
      const text = fs.readFileSync(p, 'utf8')
      const lines = text.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        if (/ctx\.tools\.(register|guard)\s*\(/.test(line)) violations.push(rel + ':' + (i + 1) + ' tools.register/guard')
        if (/ctx\.systemPrompt\??\.section\??\.?\s*\(/.test(line)) violations.push(rel + ':' + (i + 1) + ' systemPrompt.section')
        if (/agent\.inject\s*\(/.test(line)) violations.push(rel + ':' + (i + 1) + ' agent.inject')
        if (/\.messages\.push\s*\(/.test(line)) violations.push(rel + ':' + (i + 1) + ' messages.push')
      }
    }
  }
  walk(srcRoot)
  assert.deepEqual(violations, [], '仍存在旁路：\n' + violations.join('\n'))
  assert.equal(SECTION_DEFS.length, 2)
})

test('scopes：状态到作用域的优先级与边界', () => {
  assert.equal(exposureScopeFor({}), 'unbound')
  assert.equal(exposureScopeFor({ sid: 'x', bound: false }), 'unbound')
  assert.equal(exposureScopeFor({ sid: 'x', bound: true }), 'bound')
  assert.equal(exposureScopeFor({ sid: 'x', bound: true, rational: true }), 'rational')
  assert.equal(exposureScopeFor({ sid: 'x', bound: true, rational: true, control: true }), 'control')
  assert.equal(exposureScopeFor({ sid: 'x', bound: true, control: true, talk: true }), 'talk')
  assert.equal(exposureScopeFor({ sid: 'x', bound: true, talk: true, branch: true }), 'branch')
  assert.equal(EXPOSURE_SCOPES.length, 6)
  assert.equal(normalizeExposureConfig({}).scopeEnforcement, 'strict')
  assert.equal(normalizeExposureConfig({}).mode, 'registry')
  assert.equal(normalizeExposureConfig({ exposure: { mode: 'registry', scopeEnforcement: 'strict' } }).scopeEnforcement, 'strict')
  assert.equal(normalizeExposureConfig({ exposure: { scopeEnforcement: 'legacy' } }).scopeEnforcement, 'legacy')
  assert.equal(normalizeExposureConfig({ exposure: { scopeEnforcement: 'legacy' } }).mode, 'registry', '只给 legacy enforcement 不会顺带把 mode 降级')
  assert.equal(normalizeExposureConfig({ exposure: { mode: 'legacy', scopeEnforcement: 'legacy' } }).mode, 'legacy')
  assert.equal(normalizeExposureConfig({ exposure: { scopeEnforcement: 'bogus' } }).scopeEnforcement, 'strict', '未知值回落安全默认 strict')
  assert.equal(normalizeExposureConfig({ exposure: { mode: 'bogus' } }).mode, 'registry', '未知值回落安全默认 registry')
})
