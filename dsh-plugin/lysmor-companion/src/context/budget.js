/** 上下文分层预算（纯函数，无 IO、无宿主依赖）。
 *
 *  L1：人格 + 契约 ≤ 1400（fitL1：契约 ≤ 600 时契约全文保留、截人格让位；更大的契约回落 200 字最小保护）。
 *  L2：生命/情绪 120、关系 60、此刻（moment：fragment 的危机/情绪/活动/时间锚/表现约束 + 快照）360、
 *      记忆（召回 items）600、基础记忆摘要（memoryBase）240、通话状态 120、note 120、插话摘要 120；
 *      正文合计默认 1740（不含段标题与换行，固定开销不计入预算），可用入参 total/l2Total 覆盖；
 *      超限按固定顺序裁剪：note → callState → interjection → memoryBase → memory 条数 → relation → life → moment
 *      （moment 最后裁：时间锚/表现约束是每步都要的硬语义；life 仍保留永不砍到 0 的下限）。
 *  T（通话线）：人格 400、契约 200、摘要 200、对话窗 600，正文合计默认 1400；
 *      超限顺序：window → digest → contract → persona。
 *  字符一律按 Unicode 码点计数，不拆代理对；cutText 的省略号计入上限。
 */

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

const L2_ORDER = ['life', 'relation', 'moment', 'memory', 'memoryBase', 'callState', 'note', 'interjection']
const L2_TITLES = {
  life: '状态',
  relation: '关系',
  moment: '此刻',
  memory: '记忆',
  memoryBase: '记忆摘要',
  callState: '通话',
  note: '备注',
  interjection: '刚才说过',
}

const TALK_ORDER = ['persona', 'contract', 'digest', 'window']
const TALK_TITLES = {
  persona: '人格',
  contract: '通话契约',
  digest: '工作摘要',
  window: '对话窗',
}

function safeText (value) {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    try { return String(value) } catch { return '' }
  }
  return ''
}

export function charLength (text) {
  return Array.from(safeText(text)).length
}

/** 按码点截断：保留首部，超长时末尾加 '…'（计入 maxChars）；≤ max 原样返回。 */
export function cutText (text, maxChars) {
  const s = safeText(text)
  const max = Math.floor(Number(maxChars))
  if (!Number.isFinite(max) || max <= 0) return ''
  const chars = Array.from(s)
  if (chars.length <= max) return s
  if (max === 1) return '…'
  return chars.slice(0, max - 1).join('') + '…'
}

/** L1 稳定前缀：总长 ≤ 1400。contract ≤600 时全文保留、persona 让位；
 *  更大的 contract 先收到最小保留（200），再截 persona（保留旧行为）。 */
export function fitL1 (input) {
  const opts = input && typeof input === 'object' ? input : {}
  let persona = safeText(opts.persona)
  let contract = safeText(opts.contract)
  const limit = BUDGETS.l1
  const join = (p, c) => {
    if (p && c) return p + '\n\n' + c
    return p || c || ''
  }
  let text = join(persona, contract)
  if (charLength(text) <= limit) {
    return { text, chars: charLength(text), truncated: false }
  }
  let truncated = false
  const minContract = 200
  // 主控预算细化：只要契约 ≤600 就全文保留（不再用 limit/2 当阈值）。
  const fullContractCap = 600
  if (contract && charLength(contract) <= fullContractCap) {
    const sep = persona ? 2 : 0
    const room = limit - charLength(contract) - sep
    if (room <= 0) {
      persona = ''
      truncated = true
    } else if (charLength(persona) > room) {
      persona = cutText(persona, room)
      truncated = true
    }
    text = join(persona, contract)
    if (charLength(text) > limit) text = cutText(text, limit)
    return { text, chars: charLength(text), truncated }
  }
  if (contract && charLength(contract) > minContract) {
    const next = cutText(contract, minContract)
    if (next !== contract) {
      contract = next
      truncated = true
    }
  }
  text = join(persona, contract)
  if (charLength(text) > limit) {
    const sep = persona && contract ? 2 : 0
    const room = limit - charLength(contract) - sep
    if (room <= 0) {
      persona = ''
      truncated = true
    } else if (charLength(persona) > room) {
      persona = cutText(persona, room)
      truncated = true
    }
  }
  text = join(persona, contract)
  if (charLength(text) > limit) {
    text = cutText(text, limit)
    truncated = true
  }
  return { text, chars: charLength(text), truncated }
}

function memoryText (item) {
  if (typeof item === 'string') return item
  if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') {
    try { return String(item) } catch { return '' }
  }
  if (item && typeof item === 'object') {
    const value = item.text !== undefined ? item.text
      : item.content !== undefined ? item.content
        : item.line !== undefined ? item.line
          : item.memory !== undefined ? item.memory : ''
    return safeText(value)
  }
  return ''
}

function normalizeMemories (input) {
  if (Array.isArray(input)) return input.slice()
  if (typeof input === 'string') return input.trim() ? [input] : []
  if (input && typeof input === 'object') {
    const t = memoryText(input)
    return t.trim() ? [input] : []
  }
  return []
}

function renderSections (bodies, order, titles) {
  const parts = []
  for (const name of order) {
    const body = bodies[name]
    if (body === '') continue
    parts.push('【' + titles[name] + '】\n' + body)
  }
  return parts.join('\n')
}

/** 仅统计各段正文码点数；标题、段间换行是固定开销，不占正文预算。 */
function contentTotal (bodies, order) {
  let total = 0
  for (const name of order) total += charLength(bodies[name])
  return total
}

function makeRecorder (dropped) {
  return (entry) => {
    if (entry) dropped.push(entry)
  }
}

function parseLimit (value) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.floor(n)
}

function resolveLimit (values, fallback) {
  for (const value of values) {
    const parsed = parseLimit(value)
    if (parsed !== null) return parsed
  }
  return fallback
}

/** 把某段正文按总正文预算削减；excess 用码点数算。 */
function shrinkSection (name, bodies, order, limit, record) {
  if (!bodies[name]) return { changed: false, removed: false }
  const total = contentTotal(bodies, order)
  if (total <= limit) return { changed: false, removed: false }
  const oldLen = charLength(bodies[name])
  const excess = total - limit
  const keep = oldLen - excess
  if (keep <= 0) {
    bodies[name] = ''
    if (record) record(name)
    return { changed: true, removed: true }
  }
  const next = cutText(bodies[name], keep)
  bodies[name] = next
  const ratio = Number((keep / oldLen).toFixed(2))
  if (record) record(name + ':' + ratio)
  return { changed: true, removed: false }
}

export function assembleL2 (input, outerOptions) {
  const opts = input && typeof input === 'object' ? input : {}
  const extra = outerOptions && typeof outerOptions === 'object' ? outerOptions : {}
  const dropped = []
  const record = makeRecorder(dropped)
  let truncated = false
  const baseRaw = Array.isArray(opts.memoryBase)
    ? normalizeMemories(opts.memoryBase).map(memoryText).filter((x) => x.trim()).join('\n')
    : safeText(opts.memoryBase)
  const bodies = {
    life: safeText(opts.life).trim(),
    relation: safeText(opts.relation).trim(),
    moment: safeText(opts.moment).trim(),
    memory: '',
    memoryBase: baseRaw.trim(),
    callState: safeText(opts.callState).trim(),
    note: safeText(opts.note).trim(),
    interjection: safeText(opts.interjection).trim(),
  }
  const scalarLimits = {
    life: BUDGETS.life,
    relation: BUDGETS.relation,
    moment: BUDGETS.moment,
    memoryBase: BUDGETS.memoryBase,
    callState: BUDGETS.callState,
    note: BUDGETS.note,
    interjection: BUDGETS.interjection,
  }
  for (const name of Object.keys(scalarLimits)) {
    if (charLength(bodies[name]) > scalarLimits[name]) {
      if (name === 'memoryBase') {
        const notice = '（基础摘要已截断）'
        const limitBase = scalarLimits[name]
        const noticeLen = charLength(notice)
        bodies[name] = limitBase > noticeLen
          ? cutText(bodies[name], limitBase - noticeLen) + notice
          : cutText(bodies[name], limitBase)
      } else {
        bodies[name] = cutText(bodies[name], scalarLimits[name])
      }
      truncated = true
      record(name + ':truncated')
    }
  }

  // 记忆：按传入顺序逐条取，逐条截断/计数，正文总长（含行间换行）≤ 600。
  const items = normalizeMemories(opts.memories)
  const memLines = []
  let used = 0
  let memTruncated = false
  for (const item of items) {
    const raw = memoryText(item)
    if (!raw.trim()) continue
    const room = BUDGETS.memory - used - (memLines.length > 0 ? 1 : 0)
    if (room <= 0) {
      memTruncated = true
      break
    }
    const rawLen = charLength(raw)
    const line = rawLen > room ? cutText(raw, room) : raw
    if (!line) {
      memTruncated = true
      break
    }
    memLines.push(line)
    used += charLength(line) + (memLines.length > 1 ? 1 : 0)
    if (rawLen > room) {
      memTruncated = true
      break
    }
  }
  bodies.memory = memLines.join('\n')
  if (memTruncated) {
    truncated = true
    record('memory:truncated')
  }

  const limit = resolveLimit(
    [opts.total, opts.l2Total, extra.total],
    BUDGETS.life + BUDGETS.relation + BUDGETS.moment + BUDGETS.memory + BUDGETS.memoryBase + BUDGETS.callState + BUDGETS.note + BUDGETS.interjection,
  )
  const totalNow = () => contentTotal(bodies, L2_ORDER)

  // 裁剪顺序：① note 整体先砍 → ② callState → ③ interjection → ④ memoryBase（基础摘要）
  // → ⑤ memory 逐条减 → ⑥ relation → ⑦ life → ⑧ moment（最后）。
  if (totalNow() > limit && bodies.note) {
    bodies.note = ''
    truncated = true
    record('note')
  }
  if (totalNow() > limit && bodies.callState) {
    const r = shrinkSection('callState', bodies, L2_ORDER, limit, record)
    if (r.changed) truncated = true
  }
  if (totalNow() > limit && bodies.interjection) {
    const r = shrinkSection('interjection', bodies, L2_ORDER, limit, record)
    if (r.changed) truncated = true
  }
  if (totalNow() > limit && bodies.memoryBase) {
    const r = shrinkSection('memoryBase', bodies, L2_ORDER, limit, record)
    if (r.changed) truncated = true
  }
  if (totalNow() > limit && memLines.length > 0) {
    const initial = memLines.length
    let removed = 0
    while (totalNow() > limit && memLines.length > 0) {
      memLines.pop()
      removed++
      bodies.memory = memLines.join('\n')
    }
    if (removed > 0) {
      truncated = true
      if (memLines.length === 0) record('memory')
      else record('memory:' + Number((memLines.length / initial).toFixed(2)))
    }
  }
  if (totalNow() > limit && bodies.relation) {
    const r = shrinkSection('relation', bodies, L2_ORDER, limit, record)
    if (r.changed) truncated = true
  }
  if (totalNow() > limit && bodies.life) {
    if (limit <= 0) {
      bodies.life = ''
      truncated = true
      record('life')
    } else {
      // 生命最后砍；预算足够时至少保 12 字，预算 <12 时保到 limit，永不主动砍到 0。
      const total = totalNow()
      const excess = total - limit
      const oldLen = charLength(bodies.life)
      let keep = oldLen - excess
      const floor = Math.min(oldLen, Math.min(12, limit))
      if (keep < floor) keep = floor
      if (keep > oldLen) keep = oldLen
      if (keep >= 1) {
        bodies.life = keep === 1 ? (Array.from(bodies.life)[0] || '') : cutText(bodies.life, keep)
        truncated = true
        record('life:truncated')
      }
    }
  }
  if (totalNow() > limit && bodies.moment) {
    const r = shrinkSection('moment', bodies, L2_ORDER, limit, record)
    if (r.changed) truncated = true
  }

  // 防御：极端/异常路径仍保证正文合计不超总预算；total=0 时 text 与 sections 同步清空。
  if (totalNow() > limit) {
    for (const name of L2_ORDER) bodies[name] = ''
    memLines.length = 0
    truncated = true
  }

  const text = renderSections(bodies, L2_ORDER, L2_TITLES)
  return {
    text,
    sections: {
      life: bodies.life,
      relation: bodies.relation,
      moment: bodies.moment,
      memory: bodies.memory,
      memoryBase: bodies.memoryBase,
      callState: bodies.callState,
      note: bodies.note,
      interjection: bodies.interjection,
    },
    chars: charLength(text),
    contentChars: totalNow(),
    dropped,
    truncated,
  }
}

function talkWindowItem (item) {
  if (typeof item === 'string') return item
  if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') {
    try { return String(item) } catch { return '' }
  }
  if (item && typeof item === 'object') {
    const text = item.text !== undefined ? item.text
      : item.content !== undefined ? item.content
        : item.line !== undefined ? item.line
          : item.message !== undefined ? item.message : ''
    const body = safeText(text)
    const role = safeText(item.role || item.speaker || '')
    return role && body ? role + '：' + body : body
  }
  return ''
}

export function assembleTalkContext (input, outerOptions) {
  const opts = input && typeof input === 'object' ? input : {}
  const extra = outerOptions && typeof outerOptions === 'object' ? outerOptions : {}
  const limits = BUDGETS.talk
  let truncated = false
  const bodies = {
    persona: cutText(safeText(opts.persona).trim(), limits.persona),
    contract: cutText(safeText(opts.contract).trim(), limits.contract),
    digest: cutText(safeText(opts.digest).trim(), limits.digest),
    window: '',
  }
  if (charLength(safeText(opts.persona).trim()) > limits.persona) truncated = true
  if (charLength(safeText(opts.contract).trim()) > limits.contract) truncated = true
  if (charLength(safeText(opts.digest).trim()) > limits.digest) truncated = true

  const windowLines = []
  if (Array.isArray(opts.window)) {
    if (opts.window.length > 6) truncated = true
    const recent = opts.window.length > 6 ? opts.window.slice(-6) : opts.window.slice()
    let used = 0
    for (const item of recent) {
      const raw = talkWindowItem(item)
      if (!raw.trim()) continue
      const room = limits.window - used - (windowLines.length > 0 ? 1 : 0)
      if (room <= 0) { truncated = true; break }
      const rawLen = charLength(raw)
      const line = rawLen > room ? cutText(raw, room) : raw
      if (!line) { truncated = true; break }
      windowLines.push(line)
      used += charLength(line) + (windowLines.length > 1 ? 1 : 0)
      if (rawLen > room) { truncated = true; break }
    }
    bodies.window = windowLines.join('\n')
  } else if (typeof opts.window === 'string') {
    const raw = opts.window.trim()
    if (charLength(raw) > limits.window) truncated = true
    bodies.window = cutText(raw, limits.window)
  } else if (opts.window != null) {
    const raw = safeText(talkWindowItem(opts.window)).trim()
    if (charLength(raw) > limits.window) truncated = true
    bodies.window = cutText(raw, limits.window)
  }

  const limit = resolveLimit([opts.total, opts.talkTotal, extra.total], limits.total)
  const totalNow = () => contentTotal(bodies, TALK_ORDER)
  const noop = () => {}

  // 超总预算：先 window → digest → contract → persona（persona 最后尽量保）。
  for (const name of ['window', 'digest', 'contract']) {
    if (totalNow() > limit && bodies[name]) {
      const r = shrinkSection(name, bodies, TALK_ORDER, limit, noop)
      if (r.changed) truncated = true
    }
  }
  if (totalNow() > limit && bodies.persona) {
    if (limit <= 0) {
      bodies.persona = ''
      truncated = true
    } else {
      const total = totalNow()
      const excess = total - limit
      const oldLen = charLength(bodies.persona)
      let keep = oldLen - excess
      if (keep < Math.min(oldLen, limit)) keep = Math.min(oldLen, limit)
      if (keep > oldLen) keep = oldLen
      if (keep >= 1) {
        bodies.persona = keep === 1 ? (Array.from(bodies.persona)[0] || '') : cutText(bodies.persona, keep)
        truncated = true
      }
    }
  }
  if (totalNow() > limit) {
    for (const name of TALK_ORDER) bodies[name] = ''
    truncated = true
  }

  const text = renderSections(bodies, TALK_ORDER, TALK_TITLES)
  return {
    text,
    sections: {
      persona: bodies.persona,
      contract: bodies.contract,
      digest: bodies.digest,
      window: bodies.window,
    },
    chars: charLength(text),
    contentChars: totalNow(),
    truncated,
  }
}
