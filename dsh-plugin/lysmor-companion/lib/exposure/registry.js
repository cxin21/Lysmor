/** ExposureRegistry：模型可见工具/规则/上下文条目的唯一声明与校验入口。
 *  设计：docs/design-single-source-exposure-2026-12-19.md §5.4/§5.7。
 *  纯数据 + 校验，不导入业务模块；handler/provider 由适配器注入。 */
import { createHash } from 'node:crypto'

export const EXPOSURE_MANIFEST_VERSION = 1
export const VALID_SCOPES = Object.freeze([
  'bound', 'rational', 'control', 'talk', 'branch', 'unbound',
  'aux:listener', 'aux:speaker', 'aux:talk', 'aux:meeting', 'aux:call-control', 'aux:addressee', 'aux:vision',
  'tts:design', 'tts:style',
])

export function defineTool(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('defineTool: entry must be object')
  const scopes = Array.isArray(entry.scopes) ? entry.scopes.slice() : []
  return Object.freeze({
    id: String(entry.id || entry.dshName || entry.name || ''),
    dshName: String(entry.dshName || entry.name || entry.id || ''),
    description: typeof entry.description === 'string' ? entry.description : '',
    descriptionParts: Array.isArray(entry.descriptionParts) ? entry.descriptionParts.slice() : [],
    parameters: entry.parameters && typeof entry.parameters === 'object' ? entry.parameters : { type: 'object', properties: {}, additionalProperties: false },
    scopes,
    access: Object.freeze({ kind: (entry.access && entry.access.kind) || 'normal', hardDeny: Array.isArray(entry.access && entry.access.hardDeny) ? entry.access.hardDeny.slice() : [] }),
    resultHints: entry.resultHints && typeof entry.resultHints === 'object' ? Object.freeze({ ...entry.resultHints }) : Object.freeze({}),
    serialize: entry.serialize || 'text',
    opGates: entry.opGates && typeof entry.opGates === 'object' ? Object.freeze({ ...entry.opGates }) : null,
    gatedAppend: entry.gatedAppend && typeof entry.gatedAppend === 'object' ? Object.freeze({ ...entry.gatedAppend }) : null,
    version: Number.isInteger(entry.version) && entry.version > 0 ? entry.version : 1,
  })
}

export function defineRule(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('defineRule: entry must be object')
  const part = entry.part === 'system' || entry.part === 'user' ? entry.part : null
  const order = Number.isFinite(Number(entry.order)) ? Number(entry.order) : null
  const separator = typeof entry.separator === 'string' ? entry.separator : null
  const when = entry.when && typeof entry.when === 'object' && !Array.isArray(entry.when) ? Object.freeze({ ...entry.when }) : null
  const variants = entry.variants && typeof entry.variants === 'object' && !Array.isArray(entry.variants) ? Object.freeze({ ...entry.variants }) : null
  const overridable = entry.overridable === true ? true : (entry.overridable === false ? false : null)
  return Object.freeze({
    id: String(entry.id || ''),
    kind: String(entry.kind || 'policy'),
    text: typeof entry.text === 'string' ? entry.text : '',
    channels: Array.isArray(entry.channels) ? entry.channels.slice() : [],
    scopes: Array.isArray(entry.scopes) ? entry.scopes.slice() : [],
    budgetChars: Number.isFinite(Number(entry.budgetChars)) ? Number(entry.budgetChars) : 0,
    dataClass: String(entry.dataClass || 'static'),
    version: Number.isInteger(entry.version) && entry.version > 0 ? entry.version : 1,
    part,
    order,
    separator,
    when,
    variants,
    overridable,
  })
}

export function defineContext(entry) {
  if (!entry || typeof entry !== 'object') throw new Error('defineContext: entry must be object')
  return Object.freeze({
    id: String(entry.id || ''),
    channel: String(entry.channel || 'agent-context'),
    template: String(entry.template || ''),
    provider: String(entry.provider || ''),
    scopes: Array.isArray(entry.scopes) ? entry.scopes.slice() : [],
    order: Number.isFinite(Number(entry.order)) ? Number(entry.order) : 50,
    budgetChars: Number.isFinite(Number(entry.budgetChars)) ? Number(entry.budgetChars) : 0,
    dedupe: String(entry.dedupe || 'content-hash'),
    degrade: String(entry.degrade || ''),
    privacy: String(entry.privacy || 'readonly'),
    version: Number.isInteger(entry.version) && entry.version > 0 ? entry.version : 1,
  })
}

/** 校验 manifest：ID 唯一、工具字段/作用域/访问类型合法、规则/上下文引用完整、禁止空文本。 */
export function validateManifest(manifest) {
  const errors = []
  if (!manifest || typeof manifest !== 'object') return { ok: false, errors: ['manifest must be an object'] }
  const push = (m) => errors.push(m)
  const toolIds = new Set(); const ruleIds = new Set(); const ctxIds = new Set()
  const tools = Array.isArray(manifest.tools) ? manifest.tools : []
  const rules = Array.isArray(manifest.rules) ? manifest.rules : []
  const contexts = Array.isArray(manifest.contexts) ? manifest.contexts : []
  if (!tools.length) push('manifest.tools must not be empty')
  for (const t of tools) {
    const name = t && (t.dshName || t.name || t.id)
    if (!name) { push('tool missing name'); continue }
    if (toolIds.has(name)) push('duplicate tool id: ' + name)
    toolIds.add(name)
    if (!/^[a-z][a-z0-9_]*$/.test(name)) push('tool name invalid: ' + name)
    if (!Array.isArray(t.scopes) || !t.scopes.length) push('tool missing scopes: ' + name)
    else for (const s of t.scopes) if (!VALID_SCOPES.includes(s)) push('tool unknown scope ' + s + ' in ' + name)
    if (!t.access || !['normal', 'readonly', 'control-only', 'host'].includes(t.access.kind)) push('tool access invalid: ' + name)
    if (!Number.isInteger(t.version) || t.version < 1) push('tool version invalid: ' + name)
    if (!t.description && !(Array.isArray(t.descriptionParts) && t.descriptionParts.length)) push('tool empty description: ' + name)
    if (!t.parameters || typeof t.parameters !== 'object' || t.parameters.type !== 'object') push('tool parameters invalid: ' + name)
    for (const p of (t.descriptionParts || [])) if (!ruleIds.has(p) && !rules.some(r => r && r.id === p)) push('tool descriptionParts ref missing ' + p + ' in ' + name)
    for (const k of Object.keys(t.resultHints || {})) { const ref = t.resultHints[k]; if (!rules.some(r => r && r.id === ref)) push('tool resultHints ref missing ' + ref + ' in ' + name) }
  }
  const ruleHashes = new Map()
  for (const r of rules) {
    if (!r || !r.id) { push('rule missing id'); continue }
    if (ruleIds.has(r.id)) push('duplicate rule id: ' + r.id)
    ruleIds.add(r.id)
    if (typeof r.text !== 'string' || !r.text.trim()) push('empty rule text: ' + r.id)
    if (!Array.isArray(r.channels) || !r.channels.length) push('rule missing channels: ' + r.id)
    if (!Array.isArray(r.scopes) || !r.scopes.length) push('rule missing scopes: ' + r.id)
    else for (const s of r.scopes) if (!VALID_SCOPES.includes(s)) push('rule unknown scope ' + s + ' in ' + r.id)
    if (!Number.isInteger(r.version) || r.version < 1) push('rule version invalid: ' + r.id)
    if (r.part != null && r.part !== 'system' && r.part !== 'user') push('rule part invalid: ' + r.id)
    if (r.when != null && (typeof r.when !== 'object' || Array.isArray(r.when) || typeof r.when.key !== 'string' || !r.when.key)) push('rule when invalid: ' + r.id)
    if (r.variants != null) {
      if (typeof r.variants !== 'object' || Array.isArray(r.variants)) push('rule variants invalid: ' + r.id)
      else for (const k of Object.keys(r.variants)) if (typeof r.variants[k] !== 'string') push('rule variant non-string: ' + r.id + ':' + k)
    }
    if (typeof r.text === 'string' && r.text.trim()) {
      const h = createHash('sha256').update(r.text).digest('hex')
      if (ruleHashes.has(h)) {
        // 同一文本允许多 channel 绑定在同一 entry；跨 entry 重复要求合并。
        push('duplicate rule text: ' + r.id + ' duplicates ' + ruleHashes.get(h))
      } else ruleHashes.set(h, r.id)
    }
  }
  // second pass for descriptionParts references after all rule ids collected
  for (const t of tools) {
    for (const p of (t.descriptionParts || [])) if (!ruleIds.has(p)) push('tool descriptionParts ref missing ' + p + ' in ' + (t.dshName || t.id))
    for (const k of Object.keys(t.resultHints || {})) { const ref = t.resultHints[k]; if (!ruleIds.has(ref)) push('tool resultHints ref missing ' + ref + ' in ' + (t.dshName || t.id)) }
  }
  for (const c of contexts) {
    if (!c || !c.id) { push('context missing id'); continue }
    if (ctxIds.has(c.id)) push('duplicate context id: ' + c.id)
    ctxIds.add(c.id)
    if (!c.channel) push('context missing channel: ' + c.id)
    if (!c.provider) push('context missing provider: ' + c.id)
    if (!Array.isArray(c.scopes) || !c.scopes.length) push('context missing scopes: ' + c.id)
    else for (const s of c.scopes) if (!VALID_SCOPES.includes(s)) push('context unknown scope ' + s + ' in ' + c.id)
    if (!Number.isInteger(c.version) || c.version < 1) push('context version invalid: ' + c.id)
  }
  return { ok: errors.length === 0, errors }
}

/** 从条目构建冻结 manifest：version + 内容哈希（稳定 key 排序）。 */
export function buildManifest({ version = EXPOSURE_MANIFEST_VERSION, tools = [], rules = [], contexts = [] } = {}) {
  const manifest = {
    version,
    tools: Object.freeze(tools.map(defineTool)),
    rules: Object.freeze(rules.map(defineRule)),
    contexts: Object.freeze(contexts.map(defineContext)),
  }
  const check = validateManifest(manifest)
  if (!check.ok) throw new Error('Exposure manifest invalid: ' + check.errors.join('; '))
  const normalized = {
    version: manifest.version,
    tools: manifest.tools.map(t => ({ id: t.id, dshName: t.dshName, description: t.description, descriptionParts: t.descriptionParts, scopes: t.scopes, access: t.access, version: t.version, parameters: t.parameters, opGates: t.opGates || null, gatedAppend: t.gatedAppend || null })),
    rules: manifest.rules.map(r => ({
      id: r.id, kind: r.kind, text: r.text, channels: r.channels, scopes: r.scopes,
      budgetChars: r.budgetChars, dataClass: r.dataClass, version: r.version,
      part: r.part, order: r.order, separator: r.separator, when: r.when,
      variants: r.variants, overridable: r.overridable,
    })),
    contexts: manifest.contexts.map(c => ({ id: c.id, channel: c.channel, template: c.template, provider: c.provider, scopes: c.scopes, order: c.order, budgetChars: c.budgetChars, version: c.version })),
  }
  const hash = createHash('sha256').update(JSON.stringify(normalized)).digest('hex')
  return Object.freeze({ ...manifest, manifestVersion: version, manifestHash: hash })
}

export function manifestSummary(manifest) {
  return {
    manifestVersion: manifest.manifestVersion != null ? manifest.manifestVersion : manifest.version,
    manifestHash: manifest.manifestHash || '',
    toolCount: (manifest.tools || []).length,
    ruleCount: (manifest.rules || []).length,
    contextCount: (manifest.contexts || []).length,
  }
}
