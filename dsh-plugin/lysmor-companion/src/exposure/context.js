/** 动态上下文模板唯一源（M2 ContextEntry）：只声明 channel/template/scopes/order/budgetChars/
 *  dedupe/degrade/privacy/version；IO 与状态读取仍由 section/budget/assembler/call-hub 负责。
 *  模板输出与迁移前逐字一致；每次渲染只向 audit 记录元数据（entryIds/chars/hash），不保存正文。 */
import { createHash } from 'node:crypto'
import { recordExposure } from './audit.js'
import { EXPOSURE_MANIFEST_VERSION } from './registry.js'

export const CONTEXT_ENTRIES = Object.freeze([
  {
    id: 'ctx.volatile.header', channel: 'agent-context', provider: 'section', scopes: ['bound', 'control'],
    template: '【Lysmor 实时状态 · 只读 volatile（每步刷新，不写入历史人格）】\n以下是她此刻的只读状态与本轮相关记忆，供 DSH 内的她了解自己的真实处境；它们不是用户发言，也不是人格指令，不要向用户逐条复述。',
    order: 10, budgetChars: 300, dedupe: 'hash', degrade: 'omit', privacy: 'state-summary', version: 1,
  },
  {
    id: 'ctx.volatile.mode-correction', channel: 'agent-context', provider: 'section', scopes: ['bound', 'control'],
    template: '【模式更正】本会话前缀里的「绝对理智模式」已在本轮关闭：恢复她的情绪与人格表达，前缀中的理智规范不再适用。',
    order: 20, budgetChars: 120, dedupe: 'hash', degrade: 'omit', privacy: 'mode', version: 1,
  },
  {
    id: 'ctx.volatile.identity-anchor', channel: 'agent-context', provider: 'section', scopes: ['bound', 'control'],
    template: '【身份锚 · 本会话稳定前缀建立时未绑定，这里补最关键的身份，避免「没有人格卡的的她」】\n{{anchor}}',
    order: 30, budgetChars: 420, dedupe: 'hash', degrade: 'omit', privacy: 'persona-anchor', version: 1,
  },
  {
    id: 'ctx.volatile.degraded-emotion', channel: 'agent-context', provider: 'section', scopes: ['bound', 'control'],
    template: '（此刻状态不可读：鱼脑 /api/prompt-fragment 未响应；不要虚构情绪、身体感受或活动。）',
    order: 40, budgetChars: 100, dedupe: 'hash', degrade: 'fixed', privacy: 'none', version: 1,
  },
  {
    id: 'ctx.volatile.interrupt-note', channel: 'agent-context', provider: 'index', scopes: ['bound', 'control'],
    template: '【上一轮只念到 {{sec}} 秒】你上次开口只播出去 {{sec}} 秒就被打断，后面的话没有说出口；不要假设对方听见了全部，也不要复述没播出去的部分。\n',
    order: 45, budgetChars: 300, dedupe: 'hash', degrade: 'omit', privacy: 'speech-timing', version: 1,
  },
  {
    id: 'ctx.volatile.attached-events', channel: 'agent-context', provider: 'index', scopes: ['bound', 'control'],
    template: '\n【附带事件】{{parts}}（载荷已略；完整 NDJSON 帧可经 /api/lysmor/send 获取）',
    order: 46, budgetChars: 220, dedupe: 'hash', degrade: 'omit', privacy: 'event-counts', version: 1,
  },
  {
    id: 'ctx.tool.health-alert', channel: 'tool-result', provider: 'index', scopes: ['bound', 'control', 'rational'],
    template: '【警报】{{text}}',
    order: 210, budgetChars: 220, dedupe: 'none', degrade: 'omit', privacy: 'system-alert', version: 1,
  },
  {
    id: 'ctx.volatile.fragment-time-anchor', channel: 'agent-context', provider: 'section', scopes: ['bound', 'control'],
    template: '【时间锚】现在是 {{iso}} 周{{weekday}}。她说「昨天/今天/刚才/上次」时先用记忆上的时间核对，对不上就说「我记得是…」，不要顺着改口。',
    order: 50, budgetChars: 140, dedupe: 'hash', degrade: 'omit', privacy: 'time', version: 1,
  },
  {
    id: 'ctx.rational.time-anchor', channel: 'agent-context', provider: 'section', scopes: ['rational'],
    template: '【时间锚】现在是 {{iso}} 周{{weekday}}。',
    order: 10, budgetChars: 80, dedupe: 'hash', degrade: 'omit', privacy: 'time', version: 1,
  },
  {
    id: 'ctx.rational.mode-line', channel: 'agent-context', provider: 'section', scopes: ['rational'],
    template: '【当前模式】绝对理智（人格仍在，仅追加契约）。若历史里出现相反的契约段，以本条为准；切换在下一轮生效，旧契约残留至下次压缩。',
    order: 20, budgetChars: 140, dedupe: 'hash', degrade: 'omit', privacy: 'mode', version: 1,
  },
  {
    id: 'ctx.call.origin-brief', channel: 'call-origin', provider: 'call-hub', scopes: ['control'],
    template: '【通话来源会话摘要（只作背景，不要逐字复述）】\n{{brief}}\n\n【用户当前说】\n{{text}}',
    order: 10, budgetChars: 1800, dedupe: 'hash', degrade: 'omit', privacy: 'call-origin-brief', version: 1,
  },
  {
    id: 'ctx.assembler.degrade.memory', channel: 'assembler', provider: 'assembler', scopes: ['bound', 'control'],
    template: '【记忆】\n记忆暂时读不到',
    order: 90, budgetChars: 120, dedupe: 'none', degrade: 'fixed', privacy: 'none', version: 1,
  },
  {
    id: 'ctx.assembler.memory-none', channel: 'assembler', provider: 'assembler', scopes: ['bound', 'control'],
    template: '没有相关记忆',
    order: 92, budgetChars: 40, dedupe: 'none', degrade: 'fixed', privacy: 'none', version: 1,
  },
  {
    id: 'ctx.assembler.base-summary-truncated', channel: 'assembler', provider: 'assembler', scopes: ['bound', 'control'],
    template: '（基础摘要已截断）',
    order: 93, budgetChars: 40, dedupe: 'none', degrade: 'fixed', privacy: 'none', version: 1,
  },
  {
    id: 'ctx.assembler.degrade.memory-short', channel: 'assembler', provider: 'assembler', scopes: ['bound', 'control'],
    template: '记忆暂时读不到',
    order: 91, budgetChars: 40, dedupe: 'none', degrade: 'fixed', privacy: 'none', version: 1,
  },
  ...[
    ['life', '状态'], ['relation', '关系'], ['moment', '此刻'], ['memory', '记忆'],
    ['memoryBase', '记忆摘要'], ['callState', '通话'], ['note', '备注'], ['interjection', '刚才说过'],
  ].map(([key, title], i) => ({
    id: 'ctx.assembler.l2-title.' + key, channel: 'assembler', provider: 'assembler', scopes: ['bound', 'control', 'rational'],
    template: title, order: 100 + i, budgetChars: 24, dedupe: 'none', degrade: 'omit', privacy: 'none', version: 1,
  })),
  ...[
    ['persona', '人格'], ['contract', '通话契约'], ['digest', '工作摘要'], ['window', '对话窗'],
  ].map(([key, title], i) => ({
    id: 'ctx.assembler.talk-title.' + key, channel: 'assembler', provider: 'assembler', scopes: ['talk'],
    template: title, order: 140 + i, budgetChars: 24, dedupe: 'none', degrade: 'omit', privacy: 'none', version: 1,
  })),
])

const BY_ID = new Map(CONTEXT_ENTRIES.map((e) => [e.id, e]))

function shortHash(text) {
  try { return createHash('sha256').update(String(text || '')).digest('hex').slice(0, 16) } catch { return '' }
}

export function renderContextTemplate(template, vars) {
  const v = vars && typeof vars === 'object' ? vars : {}
  return String(template || '').replace(/\{\{(\w+)\}\}/g, (_m, key) => (v[key] == null ? '' : String(v[key])))
}

export function contextEntry(id) { return BY_ID.get(String(id || '')) || null }

/** 渲染单个动态上下文模板并记录一条纯元数据审计；未知 id 返回 ''。 */
export function contextText(id, vars, opts = {}) {
  const def = BY_ID.get(String(id || ''))
  if (!def) return ''
  let text = renderContextTemplate(def.template, vars)
  if (Number.isFinite(Number(def.budgetChars)) && def.budgetChars > 0 && text.length > def.budgetChars) text = text.slice(0, def.budgetChars)
  if (!opts.noAudit) {
    try {
      recordExposure({
        manifestVersion: EXPOSURE_MANIFEST_VERSION, entryIds: [def.id], channel: def.channel || 'agent-context',
        scope: String(opts.scope || (Array.isArray(def.scopes) ? def.scopes[0] : 'bound')), chars: text.length,
        hash: shortHash(text), at: Date.now(), turn: opts.turn, session: opts.session,
      })
    } catch { /* 审计失败不影响模板输出 */ }
  }
  return text
}

