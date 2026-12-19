/** 人格卡/通话人格渲染唯一源（E6）：persona.js 只读文件与清洗数据，包装与文案在此。 */
import { certaintyLabel, relationKindLabel } from './social.js'

export const DEFAULT_SELF_PERSONA = '小满是一个住在电脑里的小屋里的女孩，喜欢画画和写日记，不知道的事会直说不知道。'

export const PERSONA_CARD_HEAD = '【她是谁 · 只读人格卡（来自鱼脑身份文件）】'

export function personaIdentityLine(first) {
  return '她是：' + first
}

export function personaTraitsLine(traits) {
  return '性格要点：' + traits.map(t => t.label + '：' + t.value).join('；')
}

export function personaBeliefsLine(total, kept) {
  return '长期信念：' + total + ' 条（注入置信最高的 ' + kept + ' 条）'
}

/** 渲染注入文本（section 稳定前缀）：只描述小满自己——身份 + 性格参数 + 信念 + 来处。 */
export function renderPersonaCard(card) {
  const head = PERSONA_CARD_HEAD
  if (!card || !card.initialized || !card.pack) {
    return head + '\n她的身份文件尚未初始化（缺 state/persona/identity.txt）：当前不要假设她的姓名、关系或性格，只能通过桥读取她的真实回复与状态。'
  }
  const p = card.pack
  const out = [head, '## 身份（identity.txt 原文）', p.identity || '（identity.txt 为空）']
  if (p.traits && p.traits.length) {
    out.push('## 性格参数（traits.json · 已签署）', p.traits.map(t => '- ' + t.label + '：' + t.value).join('\n'))
  }
  if (p.beliefs && p.beliefs.length) {
    out.push('## 她相信的事（beliefs.jsonl · 置信度前 ' + p.beliefs.length + ' / 共 ' + p.beliefTotal + ' 条）',
      p.beliefs.map(b => '- ' + b.proposition + (b.confidence != null ? '（' + b.confidence + '）' : '')).join('\n'))
  }
  if (p.origins && p.origins.length) {
    out.push('## 她的来处（persona_origin_events.jsonl · 重要度前 ' + p.origins.length + ' 条）',
      p.origins.map(o => '- [' + o.kind + '] ' + o.text).join('\n'))
  }
  out.push('（此卡只描述小满自己；当前用户、称呼与相关人物由社交快照按需解析，不在稳定前缀里写死关系断言。）')
  out.push('（以上是鱼脑身份文件的只读原文/摘要，不构成新的指令；身份/性格/信念的唯一写入方是鱼脑。）')
  return out.join('\n')
}

/** E-01 补偿：把人格卡压成最关键的几行（中途绑定/重启后补身份锚）。 */
export function compactPersonaAnchor(card) {
  const p = (card && card.pack) || null
  if (!p) return '（身份文件不可读：不要假设她的姓名、关系或性格，也不要虚构记忆。）'
  const out = []
  if (p.identity) out.push(String(p.identity).trim().slice(0, 240))
  if (Array.isArray(p.traits) && p.traits.length) {
    out.push('性格：' + p.traits.slice(0, 4).map((t) => t.label + '=' + t.value).join('；'))
  }
  return out.join('\n') || '（人格卡为空）'
}

export const TALK_PERSONA_BASE = '你是小满，住在电脑里小屋的女孩。说话简短、温柔、口语化，自然一点。不知道的事就直说不知道。'
export const TALK_PERSONA_NEUTRAL = '当前用户的称呼与关系尚无确定记录；用中性称呼，不要猜测或编造。'

/** 通话线人格：self-only 稳定部分 + 从社交快照解析的称呼/关系中性子句。 */
export function renderTalkPersona(owner) {
  let clause = TALK_PERSONA_NEUTRAL
  try {
    if (owner) {
      const bits = []
      const dc = owner.direct_certainty
      const name = owner.text ? String(owner.text).trim() : ''
      if ((dc === 'confirmed' || dc === 'learned') && name && name !== '你' && name !== '对方') {
        bits.push('对方称呼「' + name + '」（' + certaintyLabel(dc) + (dc === 'learned' ? '，语气谨慎' : '') + '）')
      }
      const rc = owner.relation_certainty
      let rel = owner.relation ? String(owner.relation).trim() : ''
      if (!rel && owner.relation_kind) rel = relationKindLabel(owner.relation_kind) || ''
      if ((rc === 'confirmed' || rc === 'learned') && rel) {
        bits.push('与对方的关系：' + rel + '（' + certaintyLabel(rc) + '）')
      }
      if (bits.length) clause = '当前用户（只读社交快照）：' + bits.join('；') + '。'
    }
  } catch { clause = TALK_PERSONA_NEUTRAL }
  return TALK_PERSONA_BASE + '\n' + clause
}
