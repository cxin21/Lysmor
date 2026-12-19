/** 编译纯函数：manifest 条目 → DSH 工具定义 / 描述 / 结果提示 / 稳定与辅助规则 / TTS。 */
import { createHash } from 'node:crypto'
import { prepareAuxInput } from './adapters/aux-models.js'
import { recordExposure } from './audit.js'
import { VOICE_OVERRIDES } from './rules/aux-rules.js'

/** 读取点路径配置值（如 live2d.freeMotion.enabled）；缺省 undefined。 */
export function configValueAt(config, dottedPath) {
  let cur = config
  for (const part of String(dottedPath || '').split('.')) {
    if (!cur || typeof cur !== 'object') return undefined
    cur = cur[part]
  }
  return cur
}

/** 编译工具 schema：启动期按配置过滤受门控的 op（不能动态改 schema 的宿主靠 execute 同步拒），
 *  描述里只在门控开启时追加对应能力说明。 */
export function compileToolSchema(tool, config = {}) {
  const gates = tool.opGates || {}
  const enabled = {}
  let description = tool.description
  let parameters = tool.parameters
  const gateOps = Object.keys(gates)
  if (gateOps.length) {
    for (const op of gateOps) enabled[op] = configValueAt(config, gates[op]) === true
    if (parameters && parameters.properties && parameters.properties.op && Array.isArray(parameters.properties.op.enum)) {
      parameters = JSON.parse(JSON.stringify(parameters))
      parameters.properties.op.enum = parameters.properties.op.enum.filter(op => enabled[op] !== false)
    }
    for (const op of Object.keys(tool.gatedAppend || {})) {
      if (enabled[op] === true) description += ' ' + tool.gatedAppend[op]
    }
  }
  return { name: tool.dshName, description, parameters }
}

export function compileRule(manifest, id, vars = {}) {
  const rule = ((manifest && manifest.rules) || []).find(r => r.id === id)
  if (!rule) return ''
  let text = rule.text
  for (const k of Object.keys(vars || {})) text = text.replaceAll('{{' + k + '}}', String(vars[k]))
  return text
}

/** 稳定 section 编译：按 channel + scope 依 manifest 声明顺序拼接；未命中返回空串（零注入）。 */
export function compileSection(manifest, channel, { scope = 'unbound', persona = '', vars = {} } = {}) {
  const rules = ((manifest && manifest.rules) || []).filter(r => (r.channels || []).includes(channel) && (r.scopes || []).includes(scope))
  const parts = []
  if (persona) parts.push(String(persona))
  for (const r of rules) {
    let text = compileRule(manifest, r.id, vars)
    if (!text) continue
    if (r.budgetChars > 0 && text.length > r.budgetChars) text = text.slice(0, r.budgetChars)
    parts.push(text)
  }
  return parts.join('\n\n')
}

function sha256Hex(text) {
  return createHash('sha256').update(String(text)).digest('hex')
}

function ruleTextFor(rule, scope, part) {
  const variants = rule && rule.variants && typeof rule.variants === 'object' ? rule.variants : null
  if (variants) {
    // 同一规则可按 scope:part（如 addressee system/user）或 scope 指定精确变体。
    for (const k of [scope + ':' + part, scope]) {
      if (Object.prototype.hasOwnProperty.call(variants, k) && typeof variants[k] === 'string') return variants[k]
    }
  }
  return typeof (rule && rule.text) === 'string' ? rule.text : ''
}

function whenPasses(when, conds) {
  if (!when || typeof when !== 'object') return true
  const key = when.key
  if (!key) return true
  const val = conds && Object.prototype.hasOwnProperty.call(conds, key) ? conds[key] : undefined
  if (Object.prototype.hasOwnProperty.call(when, 'equals')) return val === when.equals
  if (Object.prototype.hasOwnProperty.call(when, 'notEquals')) return val !== when.notEquals
  if (when.truthy === true) return !!val
  if (when.truthy === false) return !val
  return val !== undefined && val !== false && val !== null
}

/** 辅助模型 prompt 统一编译入口（M2）：按 registry 模板/共享 guard 渲染，返回
 *  { entryIds, system, user, chars, hash }；未登记 scope 返回空串（不静默编造规则）。
 *  动态输入只通过受控占位符 {{var}} 单遍插值（不 eval、不二次展开）；{{>rule.id}} 内联共享规则。
 *  每次编译记录一条纯元数据审计（entryIds/channel/scope/chars/hash，无正文）。 */
export function compileAuxPrompt(manifest, scope, input = {}) {
  const rules = manifest && Array.isArray(manifest.rules) ? manifest.rules : []
  const top = rules.filter(r => r && Array.isArray(r.scopes) && r.scopes.includes(scope) && (r.part === 'system' || r.part === 'user'))
  if (!top.length) return { entryIds: [], system: '', user: '' }
  const prepared = prepareAuxInput(scope, input)
  const vars = prepared && prepared.vars && typeof prepared.vars === 'object' ? prepared.vars : {}
  const conds = prepared && prepared.conds && typeof prepared.conds === 'object' ? prepared.conds : {}
  const byId = new Map()
  for (const r of rules) if (r && r.id && !byId.has(r.id)) byId.set(r.id, r)
  const usedIds = []
  const mark = (id) => { if (id && !usedIds.includes(id)) usedIds.push(id) }

  const renderRule = (rule, part, stack) => {
    const tpl = ruleTextFor(rule, scope, part)
    let out = String(tpl || '').replace(/\{\{(?:>\s*([A-Za-z0-9_.:-]+)\s*|([A-Za-z0-9_.:-]+))\s*\}\}/g, (m, refId, varName) => {
      if (refId) {
        const inc = byId.get(refId)
        if (!inc) return ''
        mark(inc.id)
        if (stack.includes(refId) || stack.length > 12) return ''
        return renderRule(inc, part, stack.concat(refId))
      }
      return Object.prototype.hasOwnProperty.call(vars, varName) ? String(vars[varName] == null ? '' : vars[varName]) : ''
    })
    const budget = Number(rule && rule.budgetChars)
    if (Number.isFinite(budget) && budget > 0 && out.length > budget) out = out.slice(0, budget)
    return out
  }

  const renderPart = (part) => {
    const entries = top.map((r, i) => ({ r, i })).filter(x => x.r.part === part)
    entries.sort((a, b) => {
      const ao = a.r.order == null ? 0 : Number(a.r.order)
      const bo = b.r.order == null ? 0 : Number(b.r.order)
      if (Number.isFinite(ao) && Number.isFinite(bo) && ao !== bo) return ao - bo
      return a.i - b.i
    })
    let out = ''
    let count = 0
    for (const { r } of entries) {
      if (!whenPasses(r.when, conds)) continue
      mark(r.id)
      const text = renderRule(r, part, [r.id])
      if (!text) continue
      if (count > 0) {
        const sep = typeof r.separator === 'string' ? r.separator : (part === 'system' ? '' : '\n')
        out += sep
      }
      out += text
      count += 1
    }
    return out
  }

  const system = renderPart('system')
  const user = renderPart('user')
  const combined = system && user ? system + '\n' + user : (system || user)
  const hash = sha256Hex(combined)
  const manifestVersion = manifest && manifest.manifestVersion != null ? manifest.manifestVersion : (manifest && manifest.version != null ? manifest.version : null)
  recordExposure({
    manifestVersion,
    entryIds: usedIds.slice(),
    channel: scope,
    scope,
    chars: combined.length,
    hash,
    kind: 'aux',
  })
  return { entryIds: usedIds.slice(), system, user }
}

/** TTS prompt 编译：registry 默认文本 + 声明式 overrides（默认唯一源 + 覆盖胜出）；
 *  返回来源/长度以便审计（不记录敏感全文）。安全/守卫类规则不可覆盖。
 *  支持 config.voice.design.prompt / config.design.prompt 与
 *  config.voice.tts.streamStyle / config.tts.streamStyle（正常化配置或原始配置均可）。 */
export function compileVoicePrompt(manifest, mode, config = {}) {
  const wrapperIds = { emotion: 'rule.voice.emotion-suffix', direction: 'rule.voice.direction-prefix', fallback: 'rule.voice.fallback', 'style-prefix': 'rule.voice.style-prefix' }
  if (Object.prototype.hasOwnProperty.call(wrapperIds, mode)) {
    const wid = wrapperIds[mode]
    const wrule = ((manifest && manifest.rules) || []).find(r => r && r.id === wid) || null
    const wcfg = config && typeof config === 'object' ? config : {}
    const wvars = wcfg.vars && typeof wcfg.vars === 'object' ? wcfg.vars : { style: wcfg.style == null ? '' : String(wcfg.style) }
    const wtext = wrule ? compileRule(manifest, wid, wvars) : ''
    const wentryIds = wrule ? [wid] : []
    const wmanifestVersion = manifest && manifest.manifestVersion != null ? manifest.manifestVersion : (manifest && manifest.version != null ? manifest.version : null)
    recordExposure({
      manifestVersion: wmanifestVersion,
      entryIds: wentryIds.slice(),
      channel: 'tts:render',
      scope: 'tts:render',
      chars: wtext.length,
      hash: sha256Hex(wtext),
      kind: 'tts',
      source: 'registry-default',
    })
    return { entryIds: wentryIds, text: wtext, source: 'registry-default', chars: wtext.length }
  }
  const id = mode === 'style' ? 'rule.tts.style' : 'rule.tts.design'
  const rule = ((manifest && manifest.rules) || []).find(r => r && r.id === id) || null
  const defaultText = rule ? compileRule(manifest, id) : ''
  const over = VOICE_OVERRIDES[id]
  const cfg = config && typeof config === 'object' ? config : {}
  let raw = ''
  // 只有白名单声明、kind=aux-system 且未显式禁止的规则才可被配置覆盖；guard/policy 永不可覆盖。
  const canOverride = !!(rule && over && rule.kind === 'aux-system' && rule.overridable !== false)
  if (canOverride) {
    let val = configValueAt(cfg, over.voicePath.join('.'))
    if (val === undefined) val = configValueAt(cfg, over.path.join('.'))
    if (val !== undefined && val !== null) raw = String(val)
  }
  const hasOverride = raw.trim() !== '' && raw !== defaultText
  const text = hasOverride ? raw : defaultText
  const source = hasOverride ? 'config-override' : 'registry-default'
  const entryIds = rule ? [id] : []
  const scopeName = id === 'rule.tts.style' ? 'tts:style' : 'tts:design'
  const manifestVersion = manifest && manifest.manifestVersion != null ? manifest.manifestVersion : (manifest && manifest.version != null ? manifest.version : null)
  recordExposure({
    manifestVersion,
    entryIds: entryIds.slice(),
    channel: scopeName,
    scope: scopeName,
    chars: text.length,
    hash: sha256Hex(text),
    kind: 'tts',
    source,
  })
  return { entryIds, text, source, chars: text.length }
}
