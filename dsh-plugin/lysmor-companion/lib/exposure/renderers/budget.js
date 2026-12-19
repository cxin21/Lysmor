/** 预算渲染包装/标题唯一源（E6/E13）：业务 budget.js 只做预算计算与裁剪。
 * 标题来自 context.js 的 ContextEntry；renderBudgetSections 同时收集实际渲染的条目 id。 */
import { contextText } from '../context.js'

export const BUDGETS = Object.freeze({
  l1: 1400,
  life: 120,
  relation: 60,
  moment: 360,
  memory: 600,
  memoryBase: 240,
  callState: 120,
  note: 120,
  interjection: 120,
  talk: Object.freeze({ total: 1400, persona: 400, contract: 200, digest: 200, window: 600 }),
})

export const L2_TITLE_IDS = Object.freeze({
  life: 'ctx.assembler.l2-title.life',
  relation: 'ctx.assembler.l2-title.relation',
  moment: 'ctx.assembler.l2-title.moment',
  memory: 'ctx.assembler.l2-title.memory',
  memoryBase: 'ctx.assembler.l2-title.memoryBase',
  callState: 'ctx.assembler.l2-title.callState',
  note: 'ctx.assembler.l2-title.note',
  interjection: 'ctx.assembler.l2-title.interjection',
})

export const TALK_TITLE_IDS = Object.freeze({
  persona: 'ctx.assembler.talk-title.persona',
  contract: 'ctx.assembler.talk-title.contract',
  digest: 'ctx.assembler.talk-title.digest',
  window: 'ctx.assembler.talk-title.window',
})

export function l2Titles() {
  return {
    life: contextText('ctx.assembler.l2-title.life', {}, { noAudit: true }),
    relation: contextText('ctx.assembler.l2-title.relation', {}, { noAudit: true }),
    moment: contextText('ctx.assembler.l2-title.moment', {}, { noAudit: true }),
    memory: contextText('ctx.assembler.l2-title.memory', {}, { noAudit: true }),
    memoryBase: contextText('ctx.assembler.l2-title.memoryBase', {}, { noAudit: true }),
    callState: contextText('ctx.assembler.l2-title.callState', {}, { noAudit: true }),
    note: contextText('ctx.assembler.l2-title.note', {}, { noAudit: true }),
    interjection: contextText('ctx.assembler.l2-title.interjection', {}, { noAudit: true }),
  }
}

export function talkTitles() {
  return {
    persona: contextText('ctx.assembler.talk-title.persona', {}, { noAudit: true }),
    contract: contextText('ctx.assembler.talk-title.contract', {}, { noAudit: true }),
    digest: contextText('ctx.assembler.talk-title.digest', {}, { noAudit: true }),
    window: contextText('ctx.assembler.talk-title.window', {}, { noAudit: true }),
  }
}

/** 渲染 L2/TALK 段：空正文不输出标题；返回实际渲染的标题条目 id（供注入审计汇总）。 */
export function renderBudgetSections(bodies, order, titles, titleIds) {
  const parts = []
  const entryIds = []
  for (const name of order) {
    const body = bodies[name]
    if (body === '') continue
    parts.push('【' + titles[name] + '】\n' + body)
    if (titleIds && titleIds[name]) entryIds.push(titleIds[name])
  }
  return { text: parts.join('\n'), entryIds }
}

/** 通话窗口行包装：对象条目带 role 时渲染为 role：body。 */
export function formatTalkWindowItem(item) {
  if (typeof item === 'string') return item
  if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') {
    try { return String(item) } catch { return '' }
  }
  if (item && typeof item === 'object') {
    const text = item.text !== undefined ? item.text
      : item.content !== undefined ? item.content
        : item.line !== undefined ? item.line
          : item.message !== undefined ? item.message : ''
    const body = typeof text === 'string' ? text : (text == null ? '' : (typeof text === 'number' || typeof text === 'boolean' || typeof text === 'bigint' ? String(text) : ''))
    const role = typeof item.role === 'string' ? item.role : (typeof item.speaker === 'string' ? item.speaker : '')
    return role && body ? role + '：' + body : body
  }
  return ''
}
