/** 注入装配（唯一装配点）— v3 分层（对齐 td-agemem head pack/volatile 与 dsh-pua section）。
 *
 *  L1 稳定前缀（systemPrompt.section，order 120，每会话取一次冻结、compaction 后重取）：
 *      人格卡（只读，persona.js）→ 转述契约 USAGE_RULES。不含易变状态，保护 KV cache。
 *  L2 每步易变（agent/pre-step 尾部追加一条 user 消息，仿 td-agemem volatile.ts）：
 *      快照（snapshot.js）→ 生命状态（life.js）→ 记忆摘要（memory.js）→ 相关人物（social.js，按需），带指纹去重。
 *  三条硬约束不变：
 *    1. 未绑定会话零注入（section 与 pre-step 都返回空，不介入非 Lysmor 会话）；
 *    2. 理智模式 section 只注入 RATIONAL_CONTRACT，pre-step volatile 不追加；
 *    3. 任何取数失败都降级为如实说明，绝不虚构她的身份/记忆/数值。
 */
import { readPersonaCard, renderPersonaCard } from './persona.js'
import { stampShort } from './timefmt.js'
import { renderSnapshot } from './snapshot.js'
import { renderLifeDigest, readLifeFile } from './life.js'
import { readMemoryContext, renderMemoryContext } from './memory.js'
import { readSocialSnapshot, renderRelevantPeople } from './social.js'

import { EXPOSURE_MANIFEST } from './exposure/index.js'
import { compileRule, compileSection } from './exposure/compile.js'
import { contextText } from './exposure/context.js'
import { RENDER_IDS } from './exposure/renderers/ids.js'
import { renderPromptFragmentWithIds, renderRecallWithIds } from './exposure/renderers/section.js'
import { compactPersonaAnchor } from './exposure/renderers/persona.js'
export { renderPromptFragment, renderRecall } from './exposure/renderers/section.js'
export const RATIONAL_CONTRACT = compileRule(EXPOSURE_MANIFEST, 'rule.companion.rational-contract')
// M4：兼容别名 RATIONAL_PROMPT 已移除，唯一导出/注入为 RATIONAL_CONTRACT。
export const USAGE_RULES = compileRule(EXPOSURE_MANIFEST, 'rule.companion.usage-rules')

/** 稳定前缀数据段（供测量脚本逐字段断言）。 */
export function buildSectionParts(opts = {}) {
  const persona = opts.personaCard !== undefined ? opts.personaCard : readPersonaCard(opts)
  return {
    persona: renderPersonaCard(persona),
    rules: USAGE_RULES,
    raw: { personaCard: persona },
  }
}

function socialPeopleFor(opts = {}) {
  let read = null
  if (opts.social !== undefined) {
    const s = opts.social
    if (s && typeof s === 'object' && typeof s.ok === 'boolean') {
      if (s.ok) {
        if (s.snapshot && typeof s.snapshot === 'object') read = s
        else read = { ok: false, reason: 'invalid_social_override' }
      } else read = s
    } else if (s && typeof s === 'object' && (s.schema_version !== undefined || s.persons !== undefined || s.resolved !== undefined)) {
      // 测试/调用方可直接传原始 snapshot 对象（只读使用，不写回）。
      read = { ok: true, snapshot: s, path: null, source: 'explicit' }
    } else if (s === null) {
      read = { ok: false, reason: 'missing' }
    } else {
      read = { ok: false, reason: 'invalid_social_override' }
    }
  } else {
    try { read = readSocialSnapshot(opts) } catch { read = { ok: false, reason: 'read_failed' } }
  }
  let rendered = { ok: false, reason: (read && read.reason) || 'missing', text: '', included: [] }
  if (read && read.ok && read.snapshot) {
    try {
      rendered = renderRelevantPeople(read.snapshot, {
        text: opts.text !== undefined ? opts.text : (opts.userText !== undefined ? opts.userText : ''),
        names: opts.names,
        ownerId: opts.ownerId,
        limit: opts.peopleLimit !== undefined ? opts.peopleLimit : opts.limit,
      })
    } catch { rendered = { ok: false, reason: 'render_failed', text: '', included: [] } }
  }
  const text = rendered && rendered.ok ? String(rendered.text || '') : ''
  return { read, rendered, text }
}

/** 只渲染当前步的相关人物段（index.js 的 assembler pre-step 单独拼接用）；失败/无快照返回空串。 */
export function renderPeoplePart(opts = {}) {
  try { return socialPeopleFor(opts).text } catch { return '' }
}

/** 易变状态段（pre-step 用）：快照→生命→记忆→相关人物。与 section 同一批只读数据源。 */
export function buildVolatileParts(opts = {}) {
  const cache = opts.cache || {}
  const life = opts.life !== undefined ? opts.life : (cache.life && cache.life.ok ? cache.life : readLifeFile(opts))
  // 记忆：显式入参 > 轮询预热缓存 > 现场只读（三档都走同一份 readMemoryContext，失败如实降级）
  const mem = opts.memory !== undefined ? opts.memory
    : (cache.memory && typeof cache.memory.total === 'number' ? cache.memory : readMemoryContext(opts))
  const social = socialPeopleFor(opts)
  return {
    snapshot: renderSnapshot(cache.health || null, cache.today || null),
    life: renderLifeDigest(life),
    memory: renderMemoryContext(mem),
    people: social.text,
    raw: { life, memory: mem, health: cache.health || null, today: cache.today || null, social: social.read, people: social.rendered },
  }
}

/** 线上唯一稳定前缀入口：按会话状态返回该会话应得的 systemPrompt section 文本。 */
export function buildSectionText(sid, store, cache, opts = {}) {
  if (!sid) return '' // 无会话标识：零注入
  const st = (store && store[sid]) || {}
  // 顺序有讲究：先判「是否绑定」。未绑定会话一律零注入（连理智规范也不注入），
  // 这样 /rational 不会把 Lysmor 的规范漏进「没跟她绑定」的普通会话（拦截面最小化）。
  if (!st.bound) return '' // 未绑定：零注入（不介入 Lysmor）
  const scope = st.rational ? 'rational' : 'bound'
  return compileSection(EXPOSURE_MANIFEST, 'system:companion', { scope, persona: buildSectionParts({ ...opts, cache }).persona })
}

/** R4：把按当前这句话召回的 memory_refs 渲染成注入段（只作参考，不是指令）。 */
/** 每步易变注入（含审计 entryIds）：buildVolatileText 的字符串 API 保持不变。 */
export function buildVolatileInjection(sid, store, cache, opts = {}) {
  if (!sid) return { text: '', entryIds: [] }
  const st = (store && store[sid]) || {}
  if (!st.bound) return { text: '', entryIds: [] }
  const ids = []
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id) }
  const mode = opts.prefixMode || null
  if (st.rational) {
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const iso = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes())
    const weekday = '日一二三四五六'[now.getDay()]
    const timeAnchor = contextText('ctx.rational.time-anchor', { iso, weekday }, { scope: 'rational', noAudit: true })
    const modeLine = contextText('ctx.rational.mode-line', {}, { scope: 'rational', noAudit: true })
    add(RENDER_IDS.rationalTimeAnchor)
    add(RENDER_IDS.rationalModeLine)
    return { text: [timeAnchor, modeLine].join('\n'), entryIds: ids }
  }
  const p = buildVolatileParts({ ...opts, cache })
  const lines = [contextText('ctx.volatile.header', {}, { noAudit: true })]
  add(RENDER_IDS.volatileHeader)
  if (mode && mode.rational) {
    lines.unshift(contextText('ctx.volatile.mode-correction', {}, { noAudit: true }))
    add(RENDER_IDS.volatileModeCorrection)
  }
  if (!mode || !mode.bound || mode.emitted === false) {
    const card = opts.personaCard !== undefined ? opts.personaCard : readPersonaCard(opts)
    lines.push('', contextText('ctx.volatile.identity-anchor', { anchor: compactPersonaAnchor(card) }, { noAudit: true }))
    add(RENDER_IDS.volatileIdentityAnchor)
  }
  if (opts.fragment !== undefined) {
    const frag = renderPromptFragmentWithIds(opts.fragment)
    if (frag.text) {
      for (const id of frag.entryIds) add(id)
      lines.push('', frag.text)
    } else {
      lines.push('', contextText('ctx.volatile.degraded-emotion', {}, { noAudit: true }))
      add(RENDER_IDS.volatileDegradedEmotion)
    }
  }
  if (opts.recall !== undefined) {
    const rc = renderRecallWithIds(opts.recall)
    for (const id of rc.entryIds) add(id)
    lines.push('', rc.text)
  }
  if (p.snapshot) { lines.push('', p.snapshot); add(RENDER_IDS.snapshot) }
  if (p.life) { lines.push('', p.life); add(RENDER_IDS.lifeDigest) }
  if (p.memory) { lines.push('', p.memory); add(RENDER_IDS.memoryDigest) }
  if (p.people && String(p.people).trim()) { lines.push('', String(p.people).trim()); add(RENDER_IDS.socialPeople) }
  return { text: lines.join('\n'), entryIds: ids }
}

/** 每步易变注入文本（字符串兼容 API）。 */
export function buildVolatileText(sid, store, cache, opts = {}) {
  return buildVolatileInjection(sid, store, cache, opts).text
}

/** FNV-1a 32 位指纹：用于 volatile 同文本抑制（最近 1 轮同指纹不重复追加）。 */
export function textFingerprint(text) {
  let h = 0x811c9dc5
  const s = String(text || '')
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}
