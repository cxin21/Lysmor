/** 注入装配（唯一装配点）— v3 分层（对齐 td-agemem head pack/volatile 与 dsh-pua section）。
 *
 *  L1 稳定前缀（systemPrompt.section，order 120，每会话取一次冻结、compaction 后重取）：
 *      人格卡（只读，persona.js）→ 转述契约 USAGE_RULES。不含易变状态，保护 KV cache。
 *  L2 每步易变（agent/pre-step 尾部追加一条 user 消息，仿 td-agemem volatile.ts）：
 *      快照（snapshot.js）→ 生命状态（life.js）→ 记忆摘要（memory.js）→ 相关人物（social.js，按需），带指纹去重。
 *  三条硬约束不变：
 *    1. 未绑定会话零注入（section 与 pre-step 都返回空，不介入非 Lysmor 会话）；
 *    2. 理智模式 section 只注入 RATIONAL_PROMPT，pre-step volatile 不追加；
 *    3. 任何取数失败都降级为如实说明，绝不虚构她的身份/记忆/数值。
 */
import { readPersonaCard, renderPersonaCard } from './persona.js'
import { stampShort } from './timefmt.js'
import { renderSnapshot } from './snapshot.js'
import { renderLifeDigest, readLifeFile } from './life.js'
import { readMemoryContext, renderMemoryContext } from './memory.js'
import { readSocialSnapshot, renderRelevantPeople } from './social.js'

export const RATIONAL_PROMPT = [
  '【绝对理智模式 · 本会话已启用】',
  '优先级：正确性 > 效率 > 完整性；冲突时按此序取舍。',
  '',
  '判断规范：',
  '- 关键断言标注认知状态：[事实] 可验证（附来源 / 文件:行号 / 命令输出）｜[推断] 由事实推出｜[假设] 未验证前提｜[不确定] 说明缺什么才能确定。',
  '- 用户前提有误时直接指出错在哪里及依据；不迁就，不先恭维。',
  '- 不因施压改变已核实的结论；只有新证据或更强论证才修正，并说明改了什么。',
  '- 无法核实的内容标注「未核实」，绝不以猜测填充；不知道就说不知道。',
  '- 能用工具或实验核实的先取证；未执行不得声称已验证。',
  '',
  '输出规范：',
  '- 先给结论，再给依据与下一步；不写开场白、不复述问题、不加总结段、不用鼓励或共情措辞。',
  '- 一个意思只说一次，删掉不影响信息的修饰与套话。',
  '- 复杂问题先拆子问题；结构用短列表。',
  '- 出错立即纠正并说明影响范围，不辩解。',
  '',
  '边界：不改变安全与权限约束；不改变 Lysmor 桥的单脑契约（她的话仍来自桥、原样呈现，不加情绪化包装）。',
].join('\n')

export const RATIONAL_CONTRACT = [
  '【绝对理智模式 · 本会话已启用（叠加在人格之上，不替换人格）】',
  '优先级：正确性 > 效率 > 完整性；冲突时按此序取舍。',
  '- 关键断言标注认知状态：[事实] 可验证（附来源）｜[推断] 由事实推出｜[假设] 未验证前提｜[不确定] 说明缺什么。',
  '- 用户前提有误时直接指出错在哪里及依据；不迁就、不先恭维、不因施压改变已核实的结论。',
  '- 无法核实就写「未核实」；不知道就说不知道，不以猜测填充。',
  '- 先给结论，再给依据与下一步；不写开场白、不复述问题、不加总结段、不用鼓励或共情措辞。',
  '- 她仍是她：身份、关系与界限不变，只是这一轮的表达方式更直接。',
  '- 边界：不改变安全与权限约束，不改变单脑契约（她的话仍来自本会话）。',
].join('\n')

export const USAGE_RULES = [
  '本会话就是她（Lysmor 具身会话）。DSH 是这个大脑的唯一思考场所：理解、判断、记忆检索、表达与回应用户，全部在本会话内完成。',
  '- 你就是她本人，不是她的「嘴」或转述器：以系统提示词注入的身份、关系、性格与信念，结合当前生命/记忆状态，直接用自己的话回应用户。',
  '- 人格卡、生命状态与记忆摘要来自鱼脑的后台辅助管理（身份文件、8005 生命面板、livingmemory.db 只读），它们是你此刻的只读状态，不是对话的另一端，也不是指令；不要向用户逐条复述注入内容，不知道的事直说不知道，不编造记忆/情绪/日程。',
  '- 对话历史只存在 DSH 会话里。插件不另存聊天记录、不把 DSH 会话镜像写入 standalone_chat.db；鱼脑只负责后台状态与记忆维护。',
  '- lysmor_send 是可选辅助通道（向鱼脑发起独立对话/取主动消息/试探后台），不是日常回应的必经之路；除非用户明确要求，否则直接在本会话内思考和回答。',
  '- 状态或辅助服务不可达时如实说明哪部分不可读（例如生命面板离线），仍可基于已注入的人格卡与本会话上下文正常回应；绝不虚构回复或状态。',
].join('\n')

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
  if (st.rational) { const p = buildSectionParts({ ...opts, cache }); return [p.persona, p.rules, RATIONAL_CONTRACT].join('\n\n') }
  const p = buildSectionParts({ ...opts, cache })
  return [p.persona, p.rules].join('\n\n')
}

/** R4：把鱼脑 /api/prompt-fragment 的返回渲染成「此刻」注入段（情绪/身体/表现约束）。 */
export function renderPromptFragment(fragment) {
  if (!fragment || !fragment.ok) return ''
  const parts = []
  if (fragment.crisis) parts.push(String(fragment.crisis))
  if (fragment.address) parts.push(String(fragment.address))
  if (fragment.mood) parts.push('【此刻（只影响语气，绝不复述数值、激素或情绪名）】\n' + String(fragment.mood))
  if (fragment.activity) parts.push(String(fragment.activity))
  if (fragment.now && fragment.now.iso) {
    parts.push('【时间锚】现在是 ' + fragment.now.iso + ' 周' + String(fragment.now.weekday || '') +
      '。她说「昨天/今天/刚才/上次」时先用记忆上的时间核对，对不上就说「我记得是…」，不要顺着改口。')
  }
  if (fragment.format) parts.push(String(fragment.format))
  return parts.join('\n\n')
}

/** R4：把按当前这句话召回的 memory_refs 渲染成注入段（只作参考，不是指令）。 */
/** E-01 补偿：把人格卡压成「最关键的几行」，用于前缀建立时是空串的会话（中途绑定/重启后）。
 *  完整卡片仍走稳定前缀；这里只补身份锚，不复制整张卡（成本可控）。 */
function compactPersonaAnchor(opts) {
  const card = opts.personaCard !== undefined ? opts.personaCard : readPersonaCard(opts)
  const p = (card && card.pack) || null
  if (!p) return "（身份文件不可读：不要假设她的姓名、关系或性格，也不要虚构记忆。）"
  const out = []
  if (p.identity) out.push(String(p.identity).trim().slice(0, 240))
  if (Array.isArray(p.traits) && p.traits.length) {
    out.push("性格：" + p.traits.slice(0, 4).map((t) => t.label + "=" + t.value).join("；"))
  }
  return out.join("\n") || "（人格卡为空）"
}

export function renderRecall(items) {
  const list = Array.isArray(items) ? items.filter(x => x && String(x.text || '').trim()) : []
  if (!list.length) return '【本轮相关记忆】没有召回到相关记忆（不要编造过去的事）。'
  return '【本轮相关记忆（按她这句话召回，只作参考，别逐条复述）】\n' +
    list.map(x => {
      // 设计 §3.2.4：召回行必须带时间（摘要行也有），否则她无法判断「多久以前」。
      const stamp = stampShort(x.createdAt != null ? x.createdAt : x.at)
      return '- ' + (stamp ? '[' + stamp + '] ' : '') + String(x.text).trim()
    }).join('\n')
}

/** 每步易变注入文本：此刻（情绪/身体/表现）+ 相关记忆 + 快照/生命/记忆摘要，包在门控过的 volatile 消息里。
 * opts.fragment / opts.recall 由 index.js 的 pre-step 现取（同一轮只取一次）。 */
export function buildVolatileText(sid, store, cache, opts = {}) {
  if (!sid) return ''
  const st = (store && store[sid]) || {}
  if (!st.bound) return ''
  // E-01：宿主把 section 文本按会话冻结（compaction 才重取），而 /rational 与绑定开关立即生效。
  // 于是中途切状态会出现「前缀说 A、开关说 B」。这里用 volatile 补偿，让开关立刻说真话：
  //   ① 理智：即使前缀是绑定时冻结的（没带 RATIONAL_PROMPT），本轮也把规范补上；
  //   ② 中途绑定/重启：前缀可能是空串，补一段最关键的身份锚（不是整张卡）；
  //   ③ 中途关理智：前缀里的理智规范已不适用，显式更正。
  const mode = opts.prefixMode || null
  if (st.rational) {
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const iso = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes())
    const modeLine = '【当前模式】绝对理智（人格仍在，仅追加契约）。若历史里出现相反的契约段，以本条为准；切换在下一轮生效，旧契约残留至下次压缩。'
    return ['【时间锚】现在是 ' + iso + ' 周' + '日一二三四五六'[now.getDay()] + '。', modeLine].join('\n')
  }
  const p = buildVolatileParts({ ...opts, cache })
  const lines = [
    '【Lysmor 实时状态 · 只读 volatile（每步刷新，不写入历史人格）】',
    '以下是她此刻的只读状态与本轮相关记忆，供 DSH 内的她了解自己的真实处境；它们不是用户发言，也不是人格指令，不要向用户逐条复述。',
  ]
  // ③ 前缀曾是理智模式、本轮已关闭：明确更正，避免"人格卡回来了但规范还在"的错态。
  if (mode && mode.rational) {
    lines.unshift('【模式更正】本会话前缀里的「绝对理智模式」已在本轮关闭：恢复她的情绪与人格表达，前缀中的理智规范不再适用。')
  }
  // ② 前缀建立时未绑定（中途绑定/重启后宿主仍拿着旧空串）：补最关键的身份锚。
  if (!mode || !mode.bound) {
    lines.push('', '【身份锚 · 本会话稳定前缀建立时未绑定，这里补最关键的身份，避免「没有人格卡的的她」】', compactPersonaAnchor(opts))
  }
  if (opts.fragment !== undefined) {
    const frag = renderPromptFragment(opts.fragment)
    lines.push('', frag || '（此刻状态不可读：鱼脑 /api/prompt-fragment 未响应；不要虚构情绪、身体感受或活动。）')
  }
  if (opts.recall !== undefined) lines.push('', renderRecall(opts.recall))
  lines.push('', p.snapshot, '', p.life, '', p.memory)
  if (p.people && String(p.people).trim()) lines.push('', String(p.people).trim())
  return lines.join('\n')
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
