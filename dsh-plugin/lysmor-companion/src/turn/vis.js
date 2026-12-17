/** 可见性判定纯函数（M2-1；设计 §5.2 / §3.3 / §3.7）：ESM、零依赖、无 IO、不改入参。
 *
 * 三级判定（§5.2 表）：
 *   final      本轮最后一条「有文本」的 assistant/message；且必须严格晚于最后一个
 *              tool/call 与最后一个 tool/result（两者任一存在即生效）；尾部悬空
 *              tool/call（无 result）也阻断 final（否则 final=null，不朗读）。
 *              另加「已播即算」：options.spoken 里的已播句子进 remembered（写回）。
 *   commentary 同轮其余有文本的 assistant/message：不朗读，只进审计/进度素材。
 *   tool       tool/call、tool/result（只取 name/callId）；reasoning-* 等其余事件整类忽略。
 *
 * 规则 a–g 的落点：
 *   a 轮次归属/筛选      → selectTurn()（readEventTurn + turn/start..turn/end 区间）
 *   b assistant 文本提取 → assistantTextOf() / contentTextOf()
 *   c 工具事件归一       → toolCallIdOf() / toolNameOf() + 主循环
 *   d final 判据         → 主循环末尾（lastToolCallOrder / lastToolResultOrder 比较）
 *   e commentary         → 主循环末尾（assistantItems 去掉 final 后映射）
 *   f 已播即算/写回并集  → normalizeSpoken() + mergeRemembered()
 *   g 防御/不触碰工具体  → 类型守卫 + 顶层 try/catch；工具事件不读 arguments/result/content
 *
 * 事件定序：有 time 时按 time 升序；同一毫秒优先 seq（双方都有时），否则保持传入顺序。
 * M6-4（根据 M6-2 真实会话日志回放的护栏）：
 *   - turn/end reason=max-tokens（兼容 data.reason 字符串/对象）→ 不判 final，
 *     reason='incomplete-max-tokens'，该轮全部 assistant 文本进 commentary；
 *     调用方显式 options.allowIncomplete===true 才放行（默认拒绝）。
 *   - 超长护栏解耦「可朗读」与「可写回」：final 文本超过 options.maxFinalChars
 *     （默认 20000，按 UTF-16 code unit 即 String#length 计；= 阈值仍可朗读）时，
 *     completed 正常轮保留 final（text 完整、messageId/turn、speakable:false、
 *     speechBlockReason:'oversize'），remembered/rememberedText 照常含 final；
 *     index.js 只跳过朗读，写回不丢。max-tokens 失控轮仍不判 final（allowIncomplete
 *     放行的超长输出同样不写回）。普通 final 带 speakable:true。
 *   - DSML 残片（全角/半角竖线紧邻 DSML，如 </｜｜DSML｜｜ invoke>）→ 只剥除 DSML
 *     块/标签/裸标记；占位符只在 DSML 块内随块移除，正文占位符/空白/换行原样保留。
 *     剥除后剩余非空白（不计占位符）< 24 字符判 final=null、reason='dsml-tool-call'；
 *     否则保留剥除后的正文为 final（speakable:true）。Markdown 表格 |DSML| 与
 *     普通文本里的 DSML 单词/短语法说明不误伤。
 *   - orderEvents 忽略无 time/seq 的 session header 等事件参与排序策略判定（保留原槽位）。
 * 刻意不做：不读时钟/环境/文件、不打点、不调用模型；不实现 <think> 剥离
 *（属 speech/splitter 与朗读前处理，§5.2 第 6 条）。
 */

/** 有限数字归一：number 直接判；数字字符串（日志容错）转数字；其余 → null。 */
function finiteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function isValidEvent(e) {
  return isPlainObject(e) && typeof e.type === 'string' && e.type.length > 0
}

function readData(ev) {
  return isPlainObject(ev.data) ? ev.data : {}
}

/** 规则 a：事件轮次优先 data.turn，其次 event.turn。 */
function readEventTurn(ev, data) {
  const viaData = finiteNumber(data.turn)
  if (viaData != null) return viaData
  return finiteNumber(ev.turn)
}

/** 规则 b：content 的 {type:'text'} 片段拼接（与 index.js messageTextOf 一致用换行，
 *  非字符串 text 也按 String(x.text || '') 取值）；非 text 块（reasoning/tool 等）
 *  一律不读 text。非数组 content 只接受字符串/数字/布尔（与 index.js 的字符串化
 *  对齐；对象/垃圾形状保守忽略）。 */
function contentTextOf(content) {
  if (typeof content === 'string') return content
  if (typeof content === 'number' || typeof content === 'boolean') return String(content || '')
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!isPlainObject(block)) continue
    let type, value
    try {
      type = block.type
      if (type !== 'text') continue
      value = block.text
    } catch { continue }
    try { parts.push(String(value || '')) } catch { /* 不可字符串化的 text 块忽略 */ }
  }
  return parts.join('\n')
}

/** 规则 b：只取 assistant/message 的正文：data.message.content → data.message.text
 *  → data.content 字符串；空/纯空白返回 ''（该消息不计）。 */
function assistantTextOf(data) {
  const message = data.message
  let raw = ''
  if (isPlainObject(message)) {
    raw = contentTextOf(message.content)
    if (!raw.trim() && typeof message.text === 'string') raw = message.text
  }
  if (!raw.trim()) {
    if (typeof data.content === 'string') raw = data.content
    else if (Array.isArray(data.content)) raw = contentTextOf(data.content)
  }
  return raw.trim()
}

function idText(v) {
  if (typeof v === 'string' && v) return v
  if (typeof v === 'number' && Number.isFinite(v)) return String(v)
  return null
}

function messageIdOf(data) {
  if (isPlainObject(data.message)) {
    const id = idText(data.message.id)
    if (id != null) return id
  }
  return idText(data.messageId)
}

/** 规则 c：name 取 data.name || data.toolName || data.call.name；没有则空串。
 *  不读 data.call.arguments / data.arguments / data.result / data.content。 */
function toolNameOf(data) {
  if (typeof data.name === 'string' && data.name) return data.name
  if (typeof data.toolName === 'string' && data.toolName) return data.toolName
  if (isPlainObject(data.call)) {
    if (typeof data.call.name === 'string' && data.call.name) return data.call.name
  }
  return ''
}

/** 规则 c：callId 兼容 data.callId 与 data.message.toolCallId（两处都要，不分事件类型）；
 *  顺带兼容回放日志里实测出现过的 data.message.callId / data.message.source.callId。 */
function toolCallIdOf(data) {
  if (typeof data.callId === 'string' && data.callId) return data.callId
  if (isPlainObject(data.message)) {
    const msg = data.message
    if (typeof msg.toolCallId === 'string' && msg.toolCallId) return msg.toolCallId
    if (typeof msg.callId === 'string' && msg.callId) return msg.callId
    if (isPlainObject(msg.source)) {
      if (typeof msg.source.callId === 'string' && msg.source.callId) return msg.source.callId
    }
  }
  return null
}

/** 定序：全部有 time 时按 (time, 同毫秒 seq?, 传入顺序)；否则全部有 seq 时按 seq；
 *  再否则保持传入顺序（不原地排序，返回新数组）。
 *  M6-4 L-1：真实 decode 输出首行是 {type:'session'} header（无 time/seq）。
 *  这里把「至少带 time 或 seq」的事件视作可比较项来决定排序策略；header 等
 *  无 time/seq 事件不参与 allTime/allSeq 判定，并保留在传入槽位（不原地排序入参）。 */
function orderEvents(raw) {
  const list = []
  for (let i = 0; i < raw.length; i++) {
    let ev
    try { ev = raw[i] } catch { continue }
    if (!isValidEvent(ev)) continue
    list.push({ ev, index: i, time: finiteNumber(ev.time), seq: finiteNumber(ev.seq) })
  }
  const comparable = list.filter((x) => x.time != null || x.seq != null)
  if (comparable.length === 0) return list
  const allComparableHaveTime = comparable.every((x) => x.time != null)
  const allComparableHaveSeq = comparable.every((x) => x.seq != null)
  let cmp = null
  if (allComparableHaveTime) {
    cmp = (a, b) => {
      if (a.time !== b.time) return a.time - b.time
      if (a.seq != null && b.seq != null && a.seq !== b.seq) return a.seq - b.seq
      return a.index - b.index
    }
  } else if (allComparableHaveSeq) {
    cmp = (a, b) => (a.seq - b.seq) || (a.index - b.index)
  }
  if (cmp) {
    const sorted = comparable.slice().sort(cmp)
    let k = 0
    for (let i = 0; i < list.length; i++) {
      const x = list[i]
      if (x.time != null || x.seq != null) list[i] = sorted[k++]
    }
  }
  return list
}

/** M6-4：默认 final 朗读最大字符数（UTF-16 code unit，String#length）。
 *  阈值理由：真实非失控 final p50=1578、p90=6775，正常长报告多在 1 万以内；
 *  20000 留出约 2x p90 余量，同时能挡住 max-tokens 失控的 31.7 万–51.0 万字符退化输出。
 *  超过阈值只是不可朗读（completed 仍保留写回）；需要朗读时可显式调高
 *  options.maxFinalChars。 */
const DEFAULT_MAX_FINAL_CHARS = 20000
/** M6-4：DSML 残片剥除后至少保留这么多非空白字符才继续当 final；否则保守判 null。 */
const DSML_MIN_RESIDUAL_CHARS = 24
/** DSML 标记（全角 ｜ / 半角 |）：
 *  - 尖括号标签内：单/双竖线 + DSML + 竖线，如 <｜｜DSML｜｜ invoke>、</｜DSML｜ calls>；
 *  - 裸标记：双竖线在 DSML 一侧（｜｜DSML/||DSML 或 DSML｜｜/DSML||），或单竖线
 *    但带已知 invoke/calls/parameter/tool_calls/function_calls 结构关键字。
 *  这样不会把 Markdown 表格单竖线单元格「|DSML|工具|」或带空格的「| DSML |」当标记。 */
const DSML_TAG_SRC = '<[^<>]*?[｜|]+DSML[｜|]+[^<>]*?>'
const DSML_OPEN_TAG_SRC = '<(?!/)[^<>]*?[｜|]+DSML[｜|]+[^<>]*?>'
const DSML_CLOSE_TAG_SRC = '</[^<>]*?[｜|]+DSML[｜|]+[^<>]*?>'
const DSML_KEYWORD_SRC = '(?:invoke|calls?|parameter|tool[_-]?calls?|function[_-]?calls?)'
const DSML_BARE_SRC = '(?:[｜|]{2}DSML[｜|]{0,2}|DSML[｜|]{2}|[｜|]DSML[｜|]\\s*' + DSML_KEYWORD_SRC + ')'
const DSML_MARKER_RE = new RegExp('(?:' + DSML_TAG_SRC + '|' + DSML_BARE_SRC + ')', 'i')
const DSML_TAG_TEST_RE = new RegExp(DSML_TAG_SRC, 'i')
const DSML_STRUCT_BARE_RE = new RegExp('(?:[｜|]{2}DSML[｜|]{0,2}|DSML[｜|]{2}|[｜|]DSML[｜|])\\s*' + DSML_KEYWORD_SRC, 'i')
const DSML_BLOCK_RE = new RegExp(DSML_OPEN_TAG_SRC + '[\\s\\S]*?' + DSML_CLOSE_TAG_SRC, 'gi')
const DSML_TAG_RE = new RegExp(DSML_TAG_SRC, 'gi')
const DSML_BARE_RE = new RegExp(DSML_BARE_SRC + '(?:\\s*' + DSML_KEYWORD_SRC + ')?', 'gi')
const DSML_PLACEHOLDER_RE = /\[(?:empty or unavailable content|compressed)\]/gi

/** M6-4：文本是否含 DSML 工具调用标记（供测试/复用；非字符串返回 false）。 */
export function looksLikeToolCallMarkup(text) {
  if (typeof text !== 'string' || !DSML_MARKER_RE.test(text)) return false
  if (hasStructuralDsmlMarkup(text)) return true
  // 只有弱裸标记（如 DSML｜｜）：纯残片才算工具标记；夹在自然语言说明里的不算。
  const stripped = stripDsmlMarkup(text)
  return countNonWhitespace(stripped.replace(DSML_PLACEHOLDER_RE, '')) === 0
}

/** 是否含已知结构的 DSML（标签，或带 invoke/calls/parameter 等关键字的裸标记）；
 *  单纯双竖线裸标记只在「整段几乎只有标记」时按残片处理，避免误拒语法说明短文本。 */
function hasStructuralDsmlMarkup(text) {
  return typeof text === 'string' && (DSML_TAG_TEST_RE.test(text) || DSML_STRUCT_BARE_RE.test(text))
}

/** M6-4 M-2：只剥除 DSML 块/标签/裸标记；不删正文占位符、不折叠换行、不清理行尾空白。
 *  外层 trim 仅消去与被删 DSML 片段相邻的首尾空白（assistantTextOf 本就已 trim 原文）。 */
function stripDsmlMarkup(text) {
  let s = String(text)
  s = s.replace(DSML_BLOCK_RE, '')
  s = s.replace(DSML_TAG_RE, '')
  s = s.replace(DSML_BARE_RE, '')
  return s.trim()
}

/** 非空白字符数（UTF-16 code unit）；用于判断 DSML 剥除后的残渣是否足够。 */
function countNonWhitespace(text) {
  return text.replace(/\s+/g, '').length
}

/** M6-4：turn/end 的结束原因（真实 shape: data.reason={kind}；兼容字符串与嵌套）。 */
function endReasonKindOf(rec) {
  if (!rec || rec.type !== 'turn/end') return ''
  const data = rec.data
  const reason = data.reason
  if (typeof reason === 'string') return reason
  if (isPlainObject(reason)) {
    if (typeof reason.kind === 'string') return reason.kind
    if (typeof reason.type === 'string') return reason.type
    if (typeof reason.reason === 'string') return reason.reason
    if (isPlainObject(reason.reason) && typeof reason.reason.kind === 'string') return reason.reason.kind
  }
  if (typeof data.kind === 'string') return data.kind
  return ''
}

function maxFinalCharsOf(opts) {
  const n = finiteNumber(opts.maxFinalChars)
  if (n != null && n >= 1) return Math.floor(n)
  return DEFAULT_MAX_FINAL_CHARS
}

/** 规则 a：给每个事件分配轮次（显式 turn 优先；缺失时用 turn/start..turn/end 区间，
 *  区间轮次可在区间内首个显式 turn 或 turn/end.turn 上补齐）。返回 { records, groups }。 */
function assignTurns(ordered) {
  const records = []
  let open = null
  let intervalSeq = 0
  for (const it of ordered) {
    const ev = it.ev
    const type = ev.type
    const data = readData(ev)
    const explicit = readEventTurn(ev, data)
    let interval = null
    if (type === 'turn/start') {
      open = { id: ++intervalSeq, turn: explicit }
      interval = open
    } else if (type === 'turn/end') {
      if (open) {
        if (open.turn == null && explicit != null) open.turn = explicit
        interval = open
        open = null
      }
    } else if (explicit != null) {
      if (open && open.turn == null) open.turn = explicit
    } else if (open) {
      interval = open
    }
    records.push({ ev, type, data, order: records.length, explicit, interval, turn: null, key: '' })
  }
  const groups = new Map()
  for (const rec of records) {
    let turn = null
    let key = 'loose'
    if (rec.explicit != null) {
      turn = rec.explicit
      key = 'num:' + turn
    } else if (rec.interval) {
      turn = rec.interval.turn
      key = turn != null ? 'num:' + turn : 'iv:' + rec.interval.id
    }
    rec.turn = turn
    rec.key = key
    let g = groups.get(key)
    if (!g) { g = { key, turn, records: [] }; groups.set(key, g) }
    g.records.push(rec)
  }
  return { records, groups }
}

/** 规则 a：选轮。options.turn 有限数字时按该轮筛；否则取最后一个出现过的轮
 *  （没有轮次信息的 loose 组仅在不存在任何有轮次信息的组时才算一轮）。
 *  所有事件都没有任何轮次信息且只有一个隐式组时，options.turn 视为指定该隐式轮。 */
function selectTurn(records, groups, requested) {
  let selected = []
  let selectedTurn = requested
  if (requested != null) {
    for (const rec of records) if (rec.turn === requested) selected.push(rec)
    if (selected.length === 0 && records.length > 0 && groups.size === 1) {
      const only = groups.values().next().value
      if (only.key === 'loose' || only.key.startsWith('iv:')) selected = only.records
    }
    return { selectedTurn, selected }
  }
  let candidates = []
  for (const g of groups.values()) if (g.key !== 'loose') candidates.push(g)
  if (candidates.length === 0) candidates = Array.from(groups.values())
  let best = null
  for (const g of candidates) {
    const lastOrder = g.records[g.records.length - 1].order
    if (!best || lastOrder > best.lastOrder) best = { g, lastOrder }
  }
  if (best) {
    selected = best.g.records
    selectedTurn = best.g.turn
  }
  return { selectedTurn, selected }
}

/** UTF-16 截断但不拆代理对：落点若在高代理与低代理之间，回退到高代理之前。 */
function sliceNotSplittingSurrogate(text, offset) {
  let end = Math.floor(offset)
  if (end > text.length) end = text.length
  if (end > 0 && end < text.length) {
    const prev = text.charCodeAt(end - 1)
    const next = text.charCodeAt(end)
    if (prev >= 0xD800 && prev <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end -= 1
  }
  return text.slice(0, end)
}

/** 规则 f：已播项归一。offsetChars 缺省/为 null 视为整句已播；
 *  有限数字 <=0 丢弃；>= text.length 整句；否则只取前 offsetChars 个字符的片段
 *  （UTF-16 code unit 计数，落点拆代理对时向前回退一个 code unit）。
 *  空/坏项忽略（不抛错）；返回 { entry, sentenceId, full }，full 表示整句已播。 */
function normalizeSpoken(raw) {
  const out = []
  if (!Array.isArray(raw)) return out
  for (let i = 0; i < raw.length; i++) {
    let item
    try { item = raw[i] } catch { continue }
    if (!isPlainObject(item)) continue
    let text, offset, sentenceId
    try {
      text = item.text
      offset = item.offsetChars
      sentenceId = item.sentenceId
    } catch { continue }
    if (typeof text !== 'string' || !text.trim()) continue
    let played = text
    if (offset !== undefined && offset !== null) {
      if (typeof offset !== 'number' || !Number.isFinite(offset)) continue
      if (offset <= 0) continue
      if (offset < text.length) played = sliceNotSplittingSurrogate(text, offset)
    }
    if (!played || !played.trim()) continue
    const entry = {}
    if (typeof sentenceId === 'string' && sentenceId) entry.sentenceId = sentenceId
    entry.text = played
    entry.source = 'spoken'
    out.push({
      entry,
      sentenceId: typeof sentenceId === 'string' && sentenceId ? sentenceId : null,
      full: played === text,
    })
  }
  return out
}

/** 规则 f：写回并集 = spoken 项（保持传入顺序）+ final（未被已播完整覆盖/去重时）。
 *  final 已出现判据：仅当某项「整句已播」（offsetChars 缺省/null 或 >= text.length，
 *  即 full===true）且已播文本覆盖 final.text（全等或包含）时才算覆盖；
 *  部分播放（截断片段）或整句文本不同/不包含 final 时保留 final。
 *  同 sentenceId 但文本不一致/只是子串时同样不丢 final（M-1）。 */
function mergeRemembered(spokenInfo, final) {
  const remembered = spokenInfo.map((x) => x.entry)
  if (final) {
    let covered = false
    for (const s of spokenInfo) {
      if (!s.full) continue
      const played = s.entry.text
      if (played === final.text || played.includes(final.text)) { covered = true; break }
    }
    if (!covered) remembered.push({ text: final.text, source: 'final' })
  }
  return { remembered, rememberedText: remembered.map((x) => x.text).join('\n') }
}

/** 规则 g：异常时也返回安全默认（仍尽量保留已播）。 */
function safeDefault(options) {
  let requested = null
  let remembered = []
  try {
    const opts = isPlainObject(options) ? options : {}
    const t = opts.turn
    requested = typeof t === 'number' && Number.isFinite(t) ? t : null
    remembered = normalizeSpoken(opts.spoken).map((x) => x.entry)
  } catch { requested = null; remembered = [] }
  let rememberedText = ''
  try { rememberedText = remembered.map((x) => x.text).join('\n') } catch { rememberedText = '' }
  return { turn: requested, final: null, commentary: [], tools: [], replies: 0, reason: 'no-reply', rememberedText, remembered }
}

/** 可见性判定入口（纯函数）。
 *  events: 原始 session 事件数组（{ type, time?, seq?, turn?, data }），可含多个 turn；
 *  options: { turn?: number, spoken?: [{ sentenceId?, text, offsetChars? }],
 *             maxFinalChars?: number, allowIncomplete?: boolean }。
 *  返回 { turn, final, commentary, tools, replies, reason, rememberedText, remembered }。
 */
export function classifyTurnSpeech(events, options) {
  try {
    const opts = isPlainObject(options) ? options : {}
    const t = opts.turn
    const requested = typeof t === 'number' && Number.isFinite(t) ? t : null
    const rawEvents = Array.isArray(events) ? events : []
    const ordered = orderEvents(rawEvents)
    const { records, groups } = assignTurns(ordered)
    const { selectedTurn, selected } = selectTurn(records, groups, requested)
    const maxFinalChars = maxFinalCharsOf(opts)
    const incompleteMaxTokens = selected.some((rec) => endReasonKindOf(rec) === 'max-tokens')

    const assistantItems = []
    const tools = []
    let hadAssistantEvent = false
    let lastToolCallOrder = -1
    let lastToolResultOrder = -1
    for (const rec of selected) {
      if (rec.type === 'assistant/message') {
        hadAssistantEvent = true
        const text = assistantTextOf(rec.data)
        if (!text) continue
        const turn = rec.turn != null ? rec.turn : selectedTurn
        assistantItems.push({ order: rec.order, item: { text, messageId: messageIdOf(rec.data), turn } })
      } else if (rec.type === 'tool/call' || rec.type === 'tool/result') {
        tools.push({ name: toolNameOf(rec.data), callId: toolCallIdOf(rec.data) })
        if (rec.type === 'tool/call') lastToolCallOrder = rec.order
        else lastToolResultOrder = rec.order
      }
      // reasoning-*、user/message 等其余事件不参与朗读/判 final，也不读取其正文。
    }

    let final = null
    let commentary = []
    let reason = 'no-reply'
    if (assistantItems.length === 0) {
      reason = hadAssistantEvent ? 'no-text' : 'no-reply'
    } else if (incompleteMaxTokens && opts.allowIncomplete !== true) {
      // M6-4 H-1：max-tokens 截断轮不判 final（真实日志里 7 轮失控到 31.7 万–51.0 万字符）；
      // 全部 assistant 文本进 commentary，remembered 只含已播。
      reason = 'incomplete-max-tokens'
      commentary = assistantItems.map((x) => x.item)
    } else {
      const last = assistantItems[assistantItems.length - 1]
      const toolBarrier = Math.max(lastToolCallOrder, lastToolResultOrder)
      if (toolBarrier >= 0 && last.order <= toolBarrier) {
        // H-1：该消息之后必须没有新的 tool/call，且若本轮有 tool/result 还须晚于最后一个。
        // 原因取更晚的那个屏障（同轮只会有一个事件占据该 order）。
        reason = lastToolCallOrder > lastToolResultOrder ? 'before-tool-call' : 'before-tool-result'
        commentary = assistantItems.map((x) => x.item)
      } else {
        let textForFinal = last.item.text
        let dsmlBlocked = false
        if (looksLikeToolCallMarkup(textForFinal)) {
          const structural = hasStructuralDsmlMarkup(textForFinal)
          const stripped = stripDsmlMarkup(textForFinal)
          // 阈值不计占位符：纯占位符+DSML 标签仍是纯残片；正文占位符保留在 final 文本里。
          const residualCount = countNonWhitespace(stripped.replace(DSML_PLACEHOLDER_RE, ''))
          if (structural) {
            if (residualCount < DSML_MIN_RESIDUAL_CHARS) dsmlBlocked = true
            else textForFinal = stripped
          } else if (residualCount === 0) {
            // 只有裸 DSML 标记（如 DSML｜｜ / ｜｜DSML｜｜）：纯残片，拒判。
            dsmlBlocked = true
          } else if (residualCount >= DSML_MIN_RESIDUAL_CHARS) {
            // 裸标记嵌在长正文里：只删标记，保留正文。
            textForFinal = stripped
          }
          // 其余情况（裸标记 + 很短的自然语言说明，如「DSML｜｜ 是工具调用标记」）：
          // 不像真实工具调用残片，保留原文为普通 final，避免短语法说明被误拒。
        }
        if (dsmlBlocked) {
          reason = 'dsml-tool-call'
          commentary = assistantItems.map((x) => x.item)
        } else if (textForFinal.length > maxFinalChars) {
          if (incompleteMaxTokens) {
            // 显式 allowIncomplete===true 放行了 max-tokens，但失控超长输出仍不写回。
            reason = 'oversize'
            commentary = assistantItems.map((x) => x.item)
          } else {
            // M6-4 B-1：完成轮的正常长报告保留 final 供写回，仅标记不可朗读。
            final = {
              text: textForFinal,
              messageId: last.item.messageId,
              turn: last.item.turn,
              speakable: false,
              speechBlockReason: 'oversize',
            }
            reason = 'oversize'
            commentary = assistantItems.slice(0, -1).map((x) => x.item)
          }
        } else {
          final = {
            text: textForFinal,
            messageId: last.item.messageId,
            turn: last.item.turn,
            speakable: true,
          }
          reason = 'final'
          commentary = assistantItems.slice(0, -1).map((x) => x.item)
        }
      }
    }

    const spokenInfo = normalizeSpoken(opts.spoken)
    const { remembered, rememberedText } = mergeRemembered(spokenInfo, final)
    return {
      turn: selectedTurn,
      final,
      commentary,
      tools,
      replies: assistantItems.length,
      reason,
      rememberedText,
      remembered,
    }
  } catch {
    return safeDefault(options)
  }
}
