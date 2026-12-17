/** 进度投影（M2-3；设计 §5.5 / §3.2 / §3.5 / §3.7）：纯逻辑 + 内存投影器，无 IO、无外部依赖。
 *
 *  只读事件元数据：type / data.turn / data.step / 工具名（仅用于归类，不保存）/
 *  data.reason.kind / user/message 前 80 字（goalGist，仅 digest/frame 内部使用）/
 *  assistant-stream 的 frameType/chunkType/blockType（仅判断阶段，不读正文）。
 *  绝不读取也不保存：工具 arguments、工具结果正文、assistant 正文。
 *  SSE/HTTP 出口只拿 frame/snapshot/statePayload/tick payload：均不含工具名/参数/结果/正文。
 *
 *  L-1（隐私收紧）：WorkFrame.tool 只保留 {category, startedAt}，不存 name；
 *  设计 §3.2 的 tool.name 字段刻意不在此实现（S-21 要求无工具名），TurnFrame/StepFrame/ToolFrame 亦不在本模块产出。
 *  阶段优先级（B-1/§4.3）：phase==='tool' 期间 assistant/*、assistant-stream、assistant/message、finalizing
 *  一律不得覆盖 phase/tool（只有 tool/result、turn/end、新 turn/start 离开 tool）；tool-call-delta 仅在非 tool 期
 *  把 phase 置为 tool（category 未知时 'other'）。
 */

export const TOOL_CATEGORIES = Object.freeze([
  'fs-read', 'fs-write', 'shell', 'search', 'web', 'subagent', 'schedule', 'other',
])

/** 类别中文文案（label / digest 用，不含任何工具名或路径）。 */
export const CATEGORY_LABELS = Object.freeze({
  'fs-read': '看文件',
  'fs-write': '写文件',
  shell: '跑命令',
  search: '查找',
  web: '查资料',
  subagent: '叫助手',
  schedule: '排计划',
  other: '忙一下',
})

/** 工具名启发式规则表（可导出便于测试）：按 token 命中，首个命中生效。 */
export const TOOL_CATEGORY_RULES = Object.freeze({
  'fs-read': Object.freeze(['read', 'glob', 'grep', 'cat', 'ls', 'rg', 'view', 'open', 'head', 'tail', 'stat', 'tree', 'dir', 'list']),
  'fs-write': Object.freeze(['write', 'edit', 'patch', 'create', 'delete', 'remove', 'rm', 'mkdir', 'mv', 'move', 'cp', 'copy', 'save', 'touch', 'append', 'rename']),
  shell: Object.freeze(['bash', 'shell', 'exec', 'pwsh', 'powershell', 'run', 'cmd', 'terminal', 'sh', 'process', 'command']),
  search: Object.freeze(['search', 'find', 'query', 'locate', 'lookup', 'whereis', 'which']),
  web: Object.freeze(['fetch', 'web', 'browser', 'http', 'https', 'curl', 'browse', 'url', 'chrome', 'crawl', 'scrape', 'request']),
  subagent: Object.freeze(['agent', 'subagent', 'delegate', 'spawn', 'handoff']),
  schedule: Object.freeze(['schedule', 'cron', 'remind', 'reminder', 'timer', 'alarm', 'calendar']),
  other: Object.freeze([]),
})

// token → 类别 的查找表（按规则表顺序首次写入为准，不依赖对象键顺序猜测）。
const TOKEN_CATEGORY = new Map()
for (const cat of TOOL_CATEGORIES) {
  for (const kw of TOOL_CATEGORY_RULES[cat] || []) {
    if (!TOKEN_CATEGORY.has(kw)) TOKEN_CATEGORY.set(kw, cat)
  }
}

/** 工具名 → 8 类之一。大小写/分隔符（_ - . / : 空格）与驼峰归一；坏输入回落 other。 */
export function categorizeTool(name) {
  try {
    if (typeof name !== 'string') return 'other'
    const raw = name.trim()
    if (!raw) return 'other'
    // 驼峰拆词：readFile → read File；再统一小写、分隔符变空格。
    const spaced = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()
    const tokens = spaced.split(/[^a-z0-9]+/).filter(Boolean)
    if (!tokens.length) return 'other'
    for (const tk of tokens) {
      const cat = TOKEN_CATEGORY.get(tk)
      if (cat) return cat
    }
    // 无分隔符的拼写（readfile / websearch / spawnagent）：仅按前缀/后缀匹配，避免 thread 之类误命中。
    const compact = tokens.join('')
    for (const cat of TOOL_CATEGORIES) {
      for (const kw of TOOL_CATEGORY_RULES[cat] || []) {
        if (compact.startsWith(kw) || compact.endsWith(kw)) return cat
      }
    }
    return 'other'
  } catch { return 'other' }
}

/** 文案表（§5.5）：labelFor 负责拼数字/步数/类别中文。 */
export const LABELS = Object.freeze({
  thinking: '她在想…',
  tool: '{category}… · 第 {step} 步 · {seconds}s',
  streaming: '她在说',
  finalizing: '她在整理…',
  aborted: '已停止',
  idle: '空闲',
})

function secondsOf(elapsedMs) {
  const n = Number(elapsedMs)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.floor(n / 1000)
}

function categoryLabelOf(category) {
  return CATEGORY_LABELS[category] || CATEGORY_LABELS.other
}

/** WorkFrame/Snapshot 的形状 → 展示文案。文案不含工具名、参数、路径、结果。 */
export function labelFor(frame) {
  try {
    const f = frame && typeof frame === 'object' ? frame : {}
    const phase = typeof f.phase === 'string' ? f.phase : 'idle'
    const sec = secondsOf(f.elapsedMs)
    if (phase === 'thinking') return LABELS.thinking + ' · ' + sec + 's'
    if (phase === 'tool') {
      const cat = f.tool && typeof f.tool.category === 'string'
        ? f.tool.category
        : (typeof f.category === 'string' ? f.category : 'other')
      const stepNum = Number(f.step)
      // L-3：无 step（或 step<=0）时省略「第 N 步」段，避免出现「第 0 步」。
      if (f.step != null && Number.isFinite(stepNum) && stepNum > 0) {
        return categoryLabelOf(cat) + '… · 第 ' + stepNum + ' 步 · ' + sec + 's'
      }
      return categoryLabelOf(cat) + '… · ' + sec + 's'
    }
    if (phase === 'streaming') return LABELS.streaming
    if (phase === 'finalizing') return LABELS.finalizing
    if (phase === 'aborted') return LABELS.aborted
    return LABELS.idle
  } catch { return LABELS.idle }
}

function finiteNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function normalizeSession(session) {
  if (typeof session === 'string') return session
  if (session && typeof session === 'object') {
    const id = session.id != null ? session.id : (session.header && session.header.id)
    return id == null ? '' : String(id)
  }
  return session == null ? '' : String(session)
}

function eventDataOf(event) {
  return event && event.data && typeof event.data === 'object' && !Array.isArray(event.data) ? event.data : {}
}

/** 工具名只用于归类，绝不写入任何状态/投影输出。兼容 data.name / data.toolName / data.call.name。 */
function toolNameOf(data) {
  try {
    if (typeof data.name === 'string' && data.name) return data.name
    if (typeof data.toolName === 'string' && data.toolName) return data.toolName
    if (data.call && typeof data.call === 'object' && typeof data.call.name === 'string') return data.call.name
    if (data.tool && typeof data.tool === 'object' && typeof data.tool.name === 'string') return data.tool.name
    return ''
  } catch { return '' }
}

function reasonKindOf(data) {
  try {
    if (data && data.reason && typeof data.reason === 'object' && typeof data.reason.kind === 'string') return data.reason.kind
    if (data && typeof data.reason === 'string') return data.reason
    if (data && typeof data.reasonKind === 'string') return data.reasonKind
    return ''
  } catch { return '' }
}

/** 从 user/message 只取文本前 80 字（去 plugin 注入与 system-reminder）；不触碰 assistant 正文。
 *  M-2：同时检查顶层 data.source 与嵌套 data.message.source 的 kind（plugin: 开头跳过），role 非 user 也跳过。 */
function userTextOf(data) {
  try {
    if (!data || typeof data !== 'object') return ''
    const msg = data.message && typeof data.message === 'object' ? data.message : data
    if (data.role != null && String(data.role) !== 'user') return ''
    if (msg !== data && msg.role != null && String(msg.role) !== 'user') return ''
    const kindOf = (obj) => (obj && typeof obj === 'object' && typeof obj.kind === 'string' ? obj.kind : '')
    const kinds = [
      kindOf(data.source),
      msg !== data ? kindOf(msg.source) : '',
      data.message && typeof data.message === 'object' ? kindOf(data.message.source) : '',
    ]
    for (const kind of kinds) {
      if (kind.indexOf('plugin:') === 0) return ''
    }
    let text = ''
    const content = msg.content
    if (typeof content === 'string') text = content
    else if (Array.isArray(content)) {
      const parts = []
      for (const block of content) {
        if (block && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
      }
      text = parts.join('\n')
    } else if (typeof msg.text === 'string') text = msg.text
    if (!text) return ''
    const cleaned = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
    return cleaned.slice(0, 80)
  } catch { return '' }
}

function truncate(s, max) {
  const str = typeof s === 'string' ? s : String(s == null ? '' : s)
  return str.length > max ? str.slice(0, max) : str
}

function isAssistantStreamType(type) {
  return type === 'assistant/stream' || type === 'assistant-stream'
    || type === 'assistant/stream/start' || type === 'assistant/stream/chunk' || type === 'assistant/stream/end'
}

/** 只取流式帧的类型元数据（frameType/chunkType/blockType），绝不读取 text/name/argumentsDelta 等正文或参数。 */
function streamMetaOf(event, data, type) {
  try {
    const evChunk = event && event.chunk && typeof event.chunk === 'object' ? event.chunk : null
    const dChunk = data && data.chunk && typeof data.chunk === 'object' ? data.chunk : null
    const ch = evChunk || dChunk
    let chunkType = event && event.chunkType != null ? event.chunkType
      : (data && data.chunkType != null ? data.chunkType : (ch && typeof ch.type === 'string' ? ch.type : ''))
    let blockType = event && event.blockType != null ? event.blockType
      : (data && data.blockType != null ? data.blockType
        : (ch && typeof ch.blockType === 'string' ? ch.blockType
          : (ch && ch.block && typeof ch.block.type === 'string' ? ch.block.type : '')))
    let frameType = event && event.frameType != null ? event.frameType
      : (data && data.frameType != null ? data.frameType : '')
    if (!frameType && type === 'assistant/stream/start') frameType = 'start'
    if (!frameType && type === 'assistant/stream/chunk') frameType = 'chunk'
    if (!frameType && type === 'assistant/stream/end') frameType = 'end'
    return {
      chunkType: typeof chunkType === 'string' ? chunkType.toLowerCase() : '',
      blockType: typeof blockType === 'string' ? blockType.toLowerCase() : '',
      frameType: typeof frameType === 'string' ? frameType.toLowerCase() : '',
    }
  } catch {
    return { chunkType: '', blockType: '', frameType: '' }
  }
}

/** tool-call-delta / tool block → 视为工具开始（§4.3）；tool result 类不在此触发。 */
function isToolStreamSignal(chunkType, blockType) {
  const c = String(chunkType || '')
  const b = String(blockType || '')
  if (c && c.indexOf('tool') >= 0 && c.indexOf('result') < 0) return true
  if (b && b.indexOf('tool') >= 0 && c !== 'block-end') return true
  return false
}

/** 建投影器。options.now 可注入时钟（返回毫秒数字），默认 Date.now。 */
export function createProgressProjector(options) {
  const o = options && typeof options === 'object' ? options : {}
  const clock = typeof o.now === 'function' ? o.now : () => Date.now()
  const realClock = typeof o.now !== 'function'
  const ttlRaw = finiteNumber(o.idleTtlMs)
  const idleTtlMs = ttlRaw != null && ttlRaw >= 0 ? ttlRaw : 300000
  const maxRaw = finiteNumber(o.maxSessions)
  const maxSessions = maxRaw != null && maxRaw >= 0 ? Math.floor(maxRaw) : 200
  const states = new Map()

  /** M-1：淘汰过期已结束会话（endedAt 起超过 idleTtlMs），再按 endedAt 最老淘汰至 maxSessions；活跃会话永不淘汰。 */
  function evict(t) {
    try {
      for (const [id, s] of Array.from(states.entries())) {
        if (s && s.endedAt != null && (t - s.endedAt) > idleTtlMs) states.delete(id)
      }
      if (states.size <= maxSessions) return
      const ended = []
      let order = 0
      for (const [id, s] of states.entries()) {
        if (s && s.endedAt != null) ended.push({ id, endedAt: Number.isFinite(s.endedAt) ? s.endedAt : 0, order: order++ })
      }
      ended.sort((a, b) => (a.endedAt - b.endedAt) || (a.order - b.order))
      for (const e of ended) {
        if (states.size <= maxSessions) break
        states.delete(e.id)
      }
    } catch { /* 淘汰失败不影响投影 */ }
  }

  function nowMs() {
    try {
      const n = Number(clock())
      return Number.isFinite(n) ? n : Date.now()
    } catch { return Date.now() }
  }

  function newState(data, t) {
    const turn = finiteNumber(data && data.turn)
    const step = finiteNumber(data && data.step)
    return {
      turn,
      step,
      phase: 'thinking',
      startedAt: t,
      stepStartedAt: t,
      tool: null,
      lastProgressAt: t,
      lastFeedbackAt: t,
      lastTickAt: null,
      lastStateAt: t,
      endedAt: null,
      elapsedMs: 0,
      reason: '',
      goalGist: '',
      goalTurn: turn,
      lastStateKey: null,
      lastStatePayload: null,
      lastSeenKey: null,
    }
  }

  function stateKeyOf(st) {
    const cat = st.tool && st.tool.category ? st.tool.category : ''
    return [st.phase, st.turn == null ? '' : st.turn, st.step == null ? '' : st.step, cat].join('|')
  }

  function elapsedOf(st, t) {
    const end = st.endedAt != null ? st.endedAt : t
    return Math.max(0, end - st.startedAt)
  }

  function payloadOfState(st, t) {
    const payload = { phase: st.phase }
    if (st.turn != null) payload.turn = st.turn
    if (st.step != null) payload.step = st.step
    if (st.tool && st.tool.category) payload.category = st.tool.category
    payload.elapsedMs = elapsedOf(st, t)
    return payload
  }

  function resultOf(st, t) {
    const key = stateKeyOf(st)
    const changed = key !== st.lastSeenKey
    st.lastSeenKey = key
    return { stateChanged: changed, state: changed ? payloadOfState(st, t) : null }
  }

  function activeState(sid, data, t) {
    let st = states.get(sid)
    if (!st) {
      st = newState(data, t)
      states.set(sid, st)
      evict(t)
    }
    return st
  }

  /** 只读事件元数据，更新投影。返回 {stateChanged, state}（是否应推 work/state；statePayload 负责消费）。 */
  function onEvent(session, event) {
    try {
      const sid = normalizeSession(session)
      if (!sid) return { stateChanged: false, state: null }
      if (!event || typeof event !== 'object' || typeof event.type !== 'string') return { stateChanged: false, state: null }
      const type = event.type
      const data = eventDataOf(event)
      const t = nowMs()
      evict(t)
      let st = states.get(sid)
      const inTool = !!(st && st.phase === 'tool' && st.endedAt == null)

      if (type === 'turn/start') {
        const turn = finiteNumber(data.turn)
        const prevKey = st ? st.lastStateKey : null
        const prevPayload = st ? st.lastStatePayload : null
        const prevSeenKey = st ? st.lastSeenKey : null
        const prevStateAt = st ? st.lastStateAt : t
        const keepGist = st && (turn == null || st.turn === turn || st.goalTurn === turn) ? st.goalGist : ''
        st = {
          turn,
          step: null,
          phase: 'thinking',
          startedAt: t,
          stepStartedAt: t,
          tool: null,
          lastProgressAt: t,
          lastFeedbackAt: t,
          lastTickAt: null,
          lastStateAt: prevStateAt,
          endedAt: null,
          elapsedMs: 0,
          reason: '',
          goalGist: keepGist,
          goalTurn: turn,
          lastStateKey: prevKey,
          lastStatePayload: prevPayload,
          lastSeenKey: prevSeenKey,
        }
        states.set(sid, st)
        evict(t)
        return resultOf(st, t)
      }

      // B-1：工具运行期（phase==='tool'）assistant/*、流式帧、finalizing 一律忽略，不得覆盖 phase/tool 或刷新静默计时；
      // 只有 tool/result、turn/end、新 turn/start 能离开 tool（step/start 仅更新 turn/step，保持 tool）。
      if (inTool && (type === 'assistant/message' || isAssistantStreamType(type)
        || type === 'turn/finalizing' || type === 'assistant/finalizing' || type === 'finalizing')) {
        return { stateChanged: false, state: null }
      }
      if (type === 'step/start' && inTool) {
        const turn = finiteNumber(data.turn)
        const step = finiteNumber(data.step)
        if (turn != null) st.turn = turn
        if (step != null) st.step = step
        return resultOf(st, t)
      }
      if (type === 'user/message' && inTool) {
        const turn = finiteNumber(data.turn)
        if (turn != null) st.turn = turn
        const gist = userTextOf(data)
        if (gist) { st.goalGist = gist; st.goalTurn = turn != null ? turn : st.turn }
        return resultOf(st, t)
      }

      if (type === 'step/start') {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        const step = finiteNumber(data.step)
        if (turn != null && st.turn == null) st.turn = turn
        if (turn != null) st.turn = turn
        if (step != null) st.step = step
        st.phase = 'thinking'
        st.tool = null
        st.endedAt = null
        st.reason = ''
        st.stepStartedAt = t
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'tool/call') {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        const step = finiteNumber(data.step)
        if (turn != null) st.turn = turn
        if (step != null) st.step = step
        const name = toolNameOf(data)
        const category = categorizeTool(name)
        st.phase = 'tool'
        st.tool = { category, startedAt: t }
        st.endedAt = null
        st.reason = ''
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'tool/result') {
        if (!st) return { stateChanged: false, state: null }
        const turn = finiteNumber(data.turn)
        const step = finiteNumber(data.step)
        if (turn != null) st.turn = turn
        if (step != null) st.step = step
        st.tool = null
        st.phase = 'thinking'
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'user/message') {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        if (turn != null) st.turn = turn
        if (st.phase === 'idle' || st.phase === 'aborted' || st.endedAt != null) {
          st.phase = 'thinking'
          st.startedAt = t
          st.stepStartedAt = t
          st.endedAt = null
          st.reason = ''
          st.tool = null
        }
        const gist = userTextOf(data)
        if (gist) {
          st.goalGist = gist
          st.goalTurn = turn != null ? turn : st.turn
        }
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'assistant/message' || isAssistantStreamType(type)) {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        if (turn != null) st.turn = turn
        if (type !== 'assistant/message') {
          const meta = streamMetaOf(event, data, type)
          // end 帧不改相；tool-call-delta / tool block 在非 tool 期把 phase 置为 tool（category 未知时 other）。
          if (meta.frameType === 'end') return { stateChanged: false, state: null }
          if (isToolStreamSignal(meta.chunkType, meta.blockType)) {
            st.phase = 'tool'
            st.tool = { category: 'other', startedAt: t }
            st.endedAt = null
            st.reason = ''
            st.lastFeedbackAt = t
            st.lastProgressAt = t
            return resultOf(st, t)
          }
        }
        st.phase = 'streaming'
        st.tool = null
        st.endedAt = null
        st.reason = ''
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'turn/finalizing' || type === 'assistant/finalizing' || type === 'finalizing') {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        if (turn != null) st.turn = turn
        st.phase = 'finalizing'
        st.tool = null
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        return resultOf(st, t)
      }

      if (type === 'turn/end') {
        st = activeState(sid, data, t)
        const turn = finiteNumber(data.turn)
        if (turn != null) st.turn = turn
        const kind = reasonKindOf(data)
        st.reason = kind
        st.tool = null
        st.endedAt = t
        st.phase = (kind === 'aborted' || kind === 'interrupted') ? 'aborted' : 'idle'
        st.elapsedMs = elapsedOf(st, t)
        st.lastFeedbackAt = t
        st.lastProgressAt = t
        evict(t)
        return resultOf(st, t)
      }

      // 未知事件忽略（不改变状态，不给前端制造假进度）。
      return { stateChanged: false, state: null }
    } catch {
      return { stateChanged: false, state: null }
    }
  }

  /** WorkFrame（§3.2）：无状态 → idle 默认帧；tool 对象只有 category/startedAt，没有 name。 */
  function frame(session) {
    try {
      const sid = normalizeSession(session)
      evict(nowMs())
      const st = states.get(sid)
      if (!st) return { session: sid, lane: 'work', phase: 'idle', elapsedMs: 0, lastProgressAt: 0 }
      const t = nowMs()
      const out = { session: sid, lane: 'work' }
      if (st.turn != null) out.turn = st.turn
      if (st.step != null) out.step = st.step
      out.phase = st.phase
      if (st.tool) out.tool = { category: st.tool.category, startedAt: st.tool.startedAt }
      out.elapsedMs = elapsedOf(st, t)
      out.lastProgressAt = st.lastFeedbackAt
      if (st.goalGist) out.goalGist = st.goalGist
      return out
    } catch {
      const sid = typeof session === 'string' ? session : ''
      return { session: sid, lane: 'work', phase: 'idle', elapsedMs: 0, lastProgressAt: 0 }
    }
  }

  /** ProgressSnapshot（§3.5）：给 /turn/state 与轮询兜底；不含工具名/参数/正文/goalGist。 */
  function snapshot(session) {
    try {
      const sid = normalizeSession(session)
      const t = nowMs()
      evict(t)
      const st = states.get(sid)
      if (!st) {
        const idleFrame = { session: sid, lane: 'work', phase: 'idle', elapsedMs: 0, lastProgressAt: 0 }
        return { session: sid, phase: 'idle', label: labelFor(idleFrame), elapsedMs: 0, silentMs: 0 }
      }
      const f = frame(sid)
      const out = { session: sid }
      if (st.turn != null) out.turn = st.turn
      if (st.step != null) out.step = st.step
      out.phase = st.phase
      out.label = labelFor(f)
      if (st.tool) out.category = st.tool.category
      out.elapsedMs = f.elapsedMs
      out.silentMs = Math.max(0, t - st.lastFeedbackAt)
      return out
    } catch {
      const sid = typeof session === 'string' ? session : ''
      return { session: sid, phase: 'idle', label: LABELS.idle, elapsedMs: 0, silentMs: 0 }
    }
  }

  /** GateDigest（§3.5）：总计 ≤200 字；task=goalGist，step/elapsed/last 都不含工具名或参数。 */
  function digest(session) {
    try {
      const sid = normalizeSession(session)
      evict(nowMs())
      const st = states.get(sid)
      if (!st) return { task: '', step: '', elapsed: '0s', last: LABELS.idle }
      const f = frame(sid)
      const sec = secondsOf(f.elapsedMs)
      const task = truncate(st.goalGist || '', 80)
      let stepStr = ''
      if (st.step != null) {
        stepStr = '第 ' + st.step + ' 步'
        if (st.tool && st.tool.category) stepStr += ' · ' + categoryLabelOf(st.tool.category)
      }
      let last = LABELS.idle
      if (st.phase === 'tool' && st.tool) last = '正在' + categoryLabelOf(st.tool.category)
      else if (st.phase === 'streaming') last = '她在说'
      else if (st.phase === 'thinking') last = '她在想'
      else if (st.phase === 'finalizing') last = '她在整理'
      else if (st.phase === 'aborted') last = LABELS.aborted
      return {
        task,
        step: truncate(stepStr, 40),
        elapsed: truncate(sec + 's', 16),
        last: truncate(last, 32),
      }
    } catch { return { task: '', step: '', elapsed: '0s', last: LABELS.idle } }
  }

  /** ≥1s（1000ms）节流发布 work/progress。只更新 lastTickAt；不改 lastFeedbackAt（silentMs 的感知反馈时刻）。
   *  L-4：注入时钟（options.now）与显式 nowArg 严格 1000ms 口径（999→null / 1000→发布）；
   *  真实系统时钟 + 省略 nowArg 时给 10ms 定时器边界抖动容差（≥990ms 即发布），避免 1000ms setInterval 提前 1ms 触发漏拍。 */
  function tick(session, nowArg) {
    try {
      const sid = normalizeSession(session)
      if (!sid) return null
      const explicit = finiteNumber(nowArg)
      const t = explicit != null ? explicit : nowMs()
      evict(t)
      const st = states.get(sid)
      if (!st) return null
      if (st.endedAt != null || st.phase === 'idle' || st.phase === 'aborted') return null
      const minGap = (explicit == null && realClock) ? 990 : 1000
      if (st.lastTickAt != null && (t - st.lastTickAt) < minGap) return null
      const elapsedMs = Math.max(0, t - st.startedAt)
      const silentMs = Math.max(0, t - st.lastFeedbackAt)
      const payload = {
        turn: st.turn == null ? null : st.turn,
        step: st.step == null ? null : st.step,
        elapsedMs,
        silentMs,
      }
      st.elapsedMs = elapsedMs
      st.lastTickAt = t
      return { type: 'work/progress', payload }
    } catch { return null }
  }

  /** 状态载荷（§3.7 work/state）：仅在 phase/turn/step/category 变化时非空；调用即消费变化。 */
  function statePayload(session) {
    try {
      const sid = normalizeSession(session)
      const t = nowMs()
      evict(t)
      const st = states.get(sid)
      if (!st) return null
      const key = stateKeyOf(st)
      if (key === st.lastStateKey) return null
      const payload = payloadOfState(st, t)
      st.lastStateKey = key
      st.lastStateAt = t
      st.lastStatePayload = payload
      return payload
    } catch { return null }
  }

  function reset(session) {
    try {
      const sid = normalizeSession(session)
      if (!sid) return false
      return states.delete(sid)
    } catch { return false }
  }

  /** 已知会话 id 列表（M-1：先淘汰过期已结束与超限最老已结束；tick 自行跳过非活跃）。 */
  function sessions() {
    try { evict(nowMs()); return Array.from(states.keys()) } catch { return [] }
  }

  return { onEvent, frame, snapshot, digest, tick, reset, sessions, statePayload }
}
