/** 流式切句、思考剥离与朗读前清理纯函数（M2-2；设计 §5.2 第 4/6 条、§3.9、§3.3）。无 IO、无依赖、不接线。
 *
 * splitSpeech(text, options) 读「当前累计文本」，每次从零重算但结果前缀稳定：
 * 对 text 与 text+追加 调用，前者的 pieces 一定是后者 pieces 的前缀（不重切已吐出的句子）。
 * 为了做到这一点，切分决定只用已到达的字符，需要向后看的边界保守等待：
 *   - 终止符连跑（连续终止符 + 紧随的右引号/右括号）等到下一个非连跑字符（或 final）才落刀；
 *   - ASCII '.' 等到后继字符（或 final）才能判断是不是句末；
 *   - 落在缓冲区末尾的待定边界先留在 overhang，下次追加或 final=true 时再定。
 * 流结束时调用方应传 options.final=true：待定边界落刀，剩余 overhang 作为最后一句冲出（仅非空白）。
 *
 * 阈值（options 可覆盖，非法值回落 DEFAULTS）：
 *   - 首句：长度 >= minFirst 且遇终止符 -> 切；
 *           长度到 fallbackPunctAt 仍无终止符 -> 在已扫过的最新一个 ，,、：: 处降级切（degraded=true）；
 *           若到 fallbackPunctAt 一个降级标点都没有 -> 等之后遇到的下一个 ，,、：: 再降级切；
 *           长度到 maxFirst 仍切不了 -> 硬切在 maxFirst（degraded=true）。
 *   - 第 n 句（n>=2）：目标 target = min(rest, minFirst * 2^(n-1))（8->16->32 封顶，rest=32）；
 *           长度 >= target 且遇终止符 -> 切；长度超过 rest 后「遇到」 ，,、：: -> 在该标点处降级切
 *           （不回头找更早的逗号，保证后续句不会因旧逗号缩到 rest 以下）；
 *           长度到 maxRest = Math.round(rest * 1.5)（默认 48）仍无标点 -> 硬切（degraded=true）。
 *   - 终止符/右引号右括号连跑：长度恰等于硬上限时按正常句末切分、不标降级；只有连跑越过硬上限才
 *     立即在硬上限处截断并 degraded=true，超出的连跑字符留给下一句继续扫描（不会被拼成超长 TTS 句）。
 *   - 连续终止符与紧随的右引号/右括号归入前句；换行本身是终止符。
 *   - ASCII '.' 仅当后继为空白/CJK/右引号右括号，或输入结束（final=true，或后继不在本缓冲区）才算句末；
 *     3.5、out.txt、src/a.js 不在点处切。非 final 时缓冲区末尾的 '.' 一律待定。
 *   - 硬切/边界切不落在 UTF-16 高代理与低代理之间：必要时代价是回退 1 个 code unit（极端 hardCap=1
 *     且起点就是代理对时前移 1，优先保证不拆代理对）；长度不超硬上限（极端 hardCap=1 除外）。
 *   - piece 的 start/end 是原串 UTF-16 下标且 text === raw.slice(start, end)，pieces 首尾相接覆盖原文
 *     （除开头/结尾纯空白）：pieces[k].end === pieces[k+1].start，
 *     pieces.map(p=>p.text).join('') === raw.slice(pieces[0].start, pieces[last].end) === raw.trim()
 *     （以实际 start/end 为准）。首句前导空白裁掉；其后每句从上句 end 起（句间空白原样归后一句开头）；
 *     终止符连跑里的换行/空格归前句末尾保留；正文内部换行保留；final=true 冲尾裁掉整段尾空白。
 *   - 长度预算（target/fallbackAt/hardCap）从本句第一个非空白字符起算：后续句开头从上一句 end 继承的
 *     句间前导空白仍计入 piece.text 与 start/end（保证 join 覆盖原文），但不计入句长预算；纯空白永远
 *     不单独成片（整段只有空白 -> pieces=[], overhang='', complete=true）。
 *   - 已吐 pieces 在追加文本或 final=true 后必须逐字段（text/start/end）不变：非 final 时若候选片以空白
 *     结尾且其后缓冲区只剩空白，先不落刀、把该片留在 overhang，等 non-ws 到来或 final 再决定是否裁尾空白。
 *     final=true 的尾空白回裁因此只作用于此前来不及吐出的末片，不会改写任何已吐 piece。
 *     overhang 是最后一句已定边界之后的原始尾巴去掉首尾纯空白，complete === (overhang === '')。
 *     空/非字符串/全空白 -> pieces=[], overhang='', complete=true, degraded=false。
 *   - 不修改入参、不抛。degraded 定义：已吐出的句子里出现过降级/硬切，或 final=true 冲尾段正文长度
 *     大于 rest（超目标尾段也记为降级）；触发条件 = 首句 fallbackPunctAt 逗号降级、后续句超 rest 逗号降级、
 *     非终止符处达 maxFirst/maxRest 被迫硬切、终止符连跑「越过」硬上限被迫截断、final 冲尾段正文长度
 *     （不含前导空白）> rest。自然以终止符恰好结束在 maxFirst/maxRest 处不算降级；final 冲尾段 <= rest
 *     不算降级。
 *
 * stripInlineThink(text)：开头允许纯空白/换行后接字面 `<think>`（只剥首个闭合段，内容可含换行）：
 *   未闭合 -> { text:'', thinking:true, stripped:false }（流式仍在思考，不吐字）；
 *   闭合 -> { text: 闭合标签之后的原文, thinking:false, stripped:true }（不 trim 剩余）；
 *   不是「开头空白 + <think>」 -> { text:原文, thinking:false, stripped:false }；中间出现的 <think> 不剥；
 *   <thinking> / <think attr> 等非字面标签不认；非字符串返回空文本。
 *
 * sanitizeForSpeech(text, options)：朗读前 Markdown 清理（流式、前缀稳定；splitSpeech 本身不做清理）。
 *   - fenced 代码块（```…```，可跨增量半截围栏）整段丢弃；未闭合围栏在流式里一直丢弃到闭合，
 *     到流结束（final=true）也不吐；闭合后其后的正文恢复输出。
 *   - 行内代码成对反引号剥掉并保留内容（与旧 stripForSpeech 口径一致）；未闭合的单个反引号开启的
 *     行内内容也只去掉反引号标记、照常吐字（不吐反引号本身）；缓冲区末尾只有 1-2 个反引号的待定 run
 *     先扣住不吐，等下一字符决定成对行内代码/围栏；final 时落单反引号按旧口径字面保留。
 *   - 图片 ![alt](url) 丢弃、链接 [text](url) 只保留 text、标题/列表标记去掉、强调/引用等噪声符
 *     [*>_~|] 变空格、空白折叠为单空格并去首尾（对齐旧 voice.js stripForSpeech）。
 *   - 未决尾部（半个围栏/末尾 1-2 个反引号 run/只到一半的链接/行首待定列表符/末尾空白）留在未吐区，
 *     追加文本后已确认的前缀不变；options.final=true 时按上面口径收口非围栏未决尾部。
 *   - 非字符串返回 ''；不修改入参、不抛。
 *
 * splitForSpeech(text, options)：先 stripInlineThink，再 sanitizeForSpeech，最后 splitSpeech。
 *   返回 splitSpeech 的四个字段并附加 thinking:boolean —— 开头 <think> 未闭合（仍在想，流式）时为 true，
 *   此时 pieces=[], overhang='', complete=true, degraded=false（complete 只表示 overhang 为空，不代表思考结束）；
 *   其余情况 thinking=false。已闭合时 pieces 的 start/end 相对于清理后的文本（sanitizeForSpeech 输出）的
 *   UTF-16 下标，不是原始入参下标；stripInlineThink 剥掉的标签/空白与 Markdown 清理删掉的字符都不在偏移里。
 *   options.final 同时传给清理与切句。
 *
 * 残留风险（刻意不做）：不识别英文缩写（e.g./Mr./Dr.）；不同终止符连用与尾随引号一律归前句；
 * 左引号不参与边界；Markdown 清理不处理表格/HTML/脚注等复杂语法；未闭合行内代码只去反引号标记
 * 打印内容（旧 stripForSpeech 会把落单反引号当字面字符留下）；不保留 Markdown 换行作为切句边界
 * （空白折叠为空格后按标点切）。
 */

export const DEFAULTS = Object.freeze({ minFirst: 8, maxFirst: 60, rest: 32, fallbackPunctAt: 20 })

const ENDERS = '。！？!?；;…\n\r'
const RUN_ENDERS = ENDERS + '.'
const CLOSERS = '”’」』）)】]》〉］｝"\''
const FALLBACK_PUNCT = '，,、：:'
const THINK_OPEN = '<think>'
const THINK_CLOSE = '</think>'
const NOISE = '*>_~|'

const WS_RE = /\s/
const CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/

function isWs(ch) {
  return WS_RE.test(ch)
}

function isCloser(ch) {
  return CLOSERS.indexOf(ch) >= 0
}

function isCjk(ch) {
  return CJK_RE.test(ch)
}

function skipWs(text, from) {
  let i = from
  while (i < text.length && isWs(text[i])) i++
  return i
}

function trimWs(text) {
  if (typeof text !== 'string') return ''
  let a = 0
  let b = text.length
  while (a < b && isWs(text[a])) a++
  while (b > a && isWs(text[b - 1])) b--
  return text.slice(a, b)
}

function hasNonWs(text, from) {
  let i = from
  while (i < text.length) {
    if (!isWs(text[i])) return true
    i++
  }
  return false
}

function isHighSurrogate(code) {
  return code >= 0xd800 && code <= 0xdbff
}

function isLowSurrogate(code) {
  return code >= 0xdc00 && code <= 0xdfff
}

function toPositiveInt(value, fallback) {
  let n
  try { n = Number(value) } catch { return fallback }
  if (!Number.isFinite(n) || n <= 0) return fallback
  return Math.max(1, Math.floor(n))
}

function resolveConfig(options) {
  const o = options && typeof options === 'object' ? options : {}
  const minFirst = toPositiveInt(o.minFirst, DEFAULTS.minFirst)
  const maxFirst = Math.max(minFirst, toPositiveInt(o.maxFirst, DEFAULTS.maxFirst))
  const rest = toPositiveInt(o.rest, DEFAULTS.rest)
  const fallbackPunctAt = toPositiveInt(o.fallbackPunctAt, DEFAULTS.fallbackPunctAt)
  const maxRest = Math.max(rest, Math.round(rest * 1.5))
  return { minFirst, maxFirst, rest, fallbackPunctAt, maxRest, final: !!o.final }
}

/** 句末终止符判定：终止符字符集，或符合后继规则的 ASCII '.'。input 末尾的 '.' 只有 final 才算确定句末。 */
function isTerminatorAt(text, i, final) {
  const ch = text[i]
  if (ch === '.') {
    if (i + 1 >= text.length) return final
    const next = text[i + 1]
    return isWs(next) || isCjk(next) || isCloser(next)
  }
  return ENDERS.indexOf(ch) >= 0
}

/** 终止符连跑：连续终止符 + 紧随的右引号/右括号，全部归入前句。 */
function isRunChar(ch) {
  return RUN_ENDERS.indexOf(ch) >= 0 || isCloser(ch)
}

/** 硬切边界安全化：不落在高代理与低代理之间；非 final 且缓冲区恰在硬上限处止于孤立高代理时
 *  先返回 null 等待下一个 code unit。返回 null 表示本轮待定；否则返回 <= limit（极端 hardCap=1 例外）。 */
function safeHardEnd(text, limit, start, final) {
  const n = text.length
  if (limit >= n) {
    if (limit === n && !final && n > 0 && isHighSurrogate(text.charCodeAt(n - 1))) return null
    return Math.min(limit, n)
  }
  const prev = text.charCodeAt(limit - 1)
  const next = text.charCodeAt(limit)
  if (isHighSurrogate(prev) && isLowSurrogate(next)) {
    if (limit - 1 > start) return limit - 1
    return Math.min(n, limit + 1)
  }
  return limit
}

/** 尝试从 start 切出一句。切不了（长度不够/待定边界）返回 null。
 *  按字符从左到右做决定，绝不引用当前已到达范围之外的信息；落在缓冲区末尾的连跑/'.'/高代理先等。
 */
function scanSentence(text, start, target, fallbackAt, hardCap, final, lookback) {
  const n = text.length
  // N-2：新句开头从上一句 end 继承的句间空白保留在 piece 文本/偏移里，但句长预算从首个非空白起算。
  const base = skipWs(text, start)
  if (base >= n) return null
  const limit = base + hardCap
  let lastFallback = -1
  let armed = false
  let i = base
  while (i < n) {
    const len = i - base + 1
    if (isTerminatorAt(text, i, final)) {
      let e = i + 1
      while (e < n && isRunChar(text[e])) e++
      const runLen = e - base
      // B-2：终止符/关闭引号连跑「越过」硬上限立即在硬上限处截断并降级，剩余连跑进入下一句。
      // N-3：runLen 恰等于硬上限属于自然到达上限，不标降级；但若非 final 且连跑到缓冲区末尾，先等下一字符
      // 确认连跑是否继续（下一字符也是连跑时就会越过上限转为被迫截断）。
      if (runLen > hardCap) {
        return { end: Math.min(limit, n), degraded: true }
      }
      if (e === n && !final) return null
      if (runLen >= target) return { end: e, degraded: false }
      // 终止符太早（长度不足 target），留在当前句内继续攒，跳过整段连跑。
      i = e
      const skippedLen = i - base
      if (lookback && skippedLen >= fallbackAt) {
        if (!armed) {
          armed = true
          if (lastFallback >= base) return { end: lastFallback + 1, degraded: true }
        }
      }
      continue
    }
    const ch = text[i]
    // 缓冲区末尾的 '.' 非 final 时句末资格未定（后续可能是字母、空白或 CJK），
    // 不能在这里或之前用降级/硬切抢先落刀，整句留进 overhang 等下一字符或 final。
    if (ch === '.' && i === n - 1 && !final) return null
    const isFallbackPunct = FALLBACK_PUNCT.indexOf(ch) >= 0
    if (lookback) {
      if (isFallbackPunct) lastFallback = i
      if (len >= fallbackAt) {
        if (!armed) {
          armed = true
          if (lastFallback >= base) return { end: lastFallback + 1, degraded: true }
        } else if (isFallbackPunct) {
          return { end: i + 1, degraded: true }
        }
      }
    } else if (isFallbackPunct && len > fallbackAt) {
      return { end: i + 1, degraded: true }
    }
    if (len >= hardCap) {
      const end = safeHardEnd(text, limit, base, final)
      if (end === null) return null
      if (end > base) return { end, degraded: true }
      // 极端兜底（理论不可达：base 处高代理且 limit=base+1 时 safeHardEnd 已前移）。
      i++
      continue
    }
    i++
  }
  return null
}

/** 流式切句纯函数。返回 { pieces:[{text,start,end}], overhang, complete, degraded }。 */
export function splitSpeech(text, options) {
  const raw = typeof text === 'string' ? text : ''
  const cfg = resolveConfig(options)
  if (!trimWs(raw)) return { pieces: [], overhang: '', complete: true, degraded: false }
  const n = raw.length
  const pieces = []
  let degraded = false
  let cursor = 0
  while (cursor < n) {
    // 尾部只剩空白：留给 final 冲尾裁剪或 overhang 纯空白判断，不产出空白句。
    if (!hasNonWs(raw, cursor)) break
    // 首句裁掉开头纯空白；其后每句从上一句 end 原样开始，句间空白归后一句，保证 pieces 首尾相接。
    const start = pieces.length === 0 ? skipWs(raw, 0) : cursor
    if (start >= n) break
    const isFirst = pieces.length === 0
    const target = isFirst ? cfg.minFirst : Math.min(cfg.rest, cfg.minFirst * 2 ** pieces.length)
    const fallbackAt = isFirst ? cfg.fallbackPunctAt : cfg.rest
    const hardCap = isFirst ? cfg.maxFirst : cfg.maxRest
    const cut = scanSentence(raw, start, target, fallbackAt, hardCap, cfg.final, isFirst)
    if (!cut) break
    const end = Math.min(cut.end, n)
    if (end <= start) break
    // N-1：非 final 时若这一刀会吐出以空白结尾的片且其后缓冲区只剩空白，final 会裁掉这段尾空白；
    // 已吐 pieces 在追加/final 后必须逐字段不变，所以先不落刀，把该片留在 overhang 等 non-ws 或 final。
    if (!cfg.final && isWs(raw[end - 1]) && !hasNonWs(raw, end)) break
    pieces.push({ text: raw.slice(start, end), start, end })
    if (cut.degraded) degraded = true
    cursor = end
  }
  if (cfg.final) {
    // 冲尾：有前置 piece 时从 cursor 原样接上（含前导空白，保证首尾相接），只裁尾空白；
    // 无前置 piece 时裁掉开头空白。尾段长度 > rest 也计入 degraded（L-2 口径）。
    const start = pieces.length > 0 ? cursor : skipWs(raw, 0)
    if (start < n) {
      let end = n
      while (end > start && isWs(raw[end - 1])) end--
      if (end > start) {
        pieces.push({ text: raw.slice(start, end), start, end })
        // N-2：前导空白不计入长度预算；L-2：尾段正文长度 > rest 才计入 degraded。
        const contentStart = skipWs(raw, start)
        if (end - contentStart > cfg.rest) degraded = true
      }
    }
    // 末尾纯空白即使属于终止符连跑也不进入任何 piece（首尾空白不入覆盖范围）。
    if (pieces.length > 0) {
      const last = pieces[pieces.length - 1]
      let end = last.end
      while (end > last.start && isWs(raw[end - 1])) end--
      if (end <= last.start) {
        pieces.pop()
      } else if (end < last.end) {
        last.end = end
        last.text = raw.slice(last.start, end)
      }
    }
    return { pieces, overhang: '', complete: true, degraded }
  }
  const overhang = trimWs(raw.slice(cursor))
  return { pieces, overhang, complete: overhang.length === 0, degraded }
}

/** 只剥离开头的首个字面 <think>...</think>（允许 <think> 前有纯空白/换行）；
 *  未闭合按流式思考处理（不吐字）。 */
export function stripInlineThink(text) {
  if (typeof text !== 'string') return { text: '', thinking: false, stripped: false }
  const m = /^\s*<think>/.exec(text)
  if (!m) return { text, thinking: false, stripped: false }
  const close = text.indexOf(THINK_CLOSE, m[0].length)
  if (close < 0) return { text: '', thinking: true, stripped: false }
  return { text: text.slice(close + THINK_CLOSE.length), thinking: false, stripped: true }
}

/** 阶段一：去掉 fenced 代码块（未闭合一起丢弃）与成对行内代码反引号，未决尾部不出现在返回值里。 */
function stripFencesAndInline(raw, final) {
  let out = ''
  let inInline = false
  let i = 0
  const n = raw.length
  while (i < n) {
    if (raw[i] !== '`') {
      out += raw[i]
      i++
      continue
    }
    let r = 0
    while (i + r < n && raw[i + r] === '`') r++
    const reachesEnd = i + r >= n
    if (r >= 3) {
      const close = raw.indexOf('```', i + 3)
      if (close < 0) return out
      i = close + 3
      continue
    }
    if (!inInline) {
      if (reachesEnd && !final) return out
      if (r === 1 && reachesEnd) {
        // final 时落单反引号按旧口径作为字面字符保留
        out += '`'
        i++
        continue
      }
      inInline = true
      i++
      if (r === 2) {
        // 连续两个反引号：先开后立即闭（空行内代码），与旧 regex 成对剥离一致
        inInline = false
        i++
      }
      continue
    }
    // 行内代码中遇到反引号：先闭合一个；同 run 剩余的反引号下轮按新开/围栏开头处理
    inInline = false
    i++
  }
  return out
}

/** 阶段二：按旧 stripForSpeech 口径清 Markdown 噪声、折叠空白；未决构造留在未吐区。 */
function cleanMarkdown(u, final) {
  const n = u.length
  let out = ''
  let pendingSpace = false
  let atLineStart = true
  let lineLead = 0
  let i = 0

  function addSpace() {
    if (out.length > 0) pendingSpace = true
  }

  function emit(ch) {
    if (pendingSpace) {
      out += ' '
      pendingSpace = false
    }
    out += ch
  }

  function emitPlainSegment(s) {
    for (let k = 0; k < s.length; k++) {
      const c = s[k]
      if (isWs(c) || NOISE.indexOf(c) >= 0) {
        addSpace()
        continue
      }
      emit(c)
    }
  }

  while (i < n) {
    const ch = u[i]
    if (ch === '\n') {
      atLineStart = true
      lineLead = 0
      addSpace()
      i++
      continue
    }
    if (isWs(ch)) {
      if (atLineStart) lineLead++
      addSpace()
      i++
      continue
    }
    if (ch === '#' && atLineStart && lineLead <= 3) {
      let r = 0
      while (i + r < n && u[i + r] === '#') r++
      i += Math.min(r, 6)
      atLineStart = false
      lineLead = 0
      let consumedNewline = false
      while (i < n && isWs(u[i])) {
        if (u[i] === '\n') consumedNewline = true
        i++
      }
      if (consumedNewline) atLineStart = true
      continue
    }
    if (atLineStart && (ch === '-' || ch === '+' || ch === '*')) {
      if (i + 1 >= n && !final) return out
      const next = u[i + 1]
      if (next !== undefined && isWs(next)) {
        i++
        let consumedNewline = false
        while (i < n && isWs(u[i])) {
          if (u[i] === '\n') consumedNewline = true
          i++
        }
        atLineStart = consumedNewline
        lineLead = 0
        continue
      }
      if (ch === '*') {
        addSpace()
        atLineStart = false
        lineLead = 0
        i++
        continue
      }
      emit(ch)
      atLineStart = false
      lineLead = 0
      i++
      continue
    }
    if (NOISE.indexOf(ch) >= 0) {
      addSpace()
      atLineStart = false
      lineLead = 0
      i++
      continue
    }
    if (ch === '!') {
      if (i + 1 >= n && !final) return out
      if (i + 1 < n && u[i + 1] === '[') {
        const j = u.indexOf(']', i + 2)
        if (j < 0) {
          if (!final) return out
          emit('!')
          atLineStart = false
          lineLead = 0
          i++
          continue
        }
        if (j + 1 >= n && !final) return out
        if (j + 1 < n && u[j + 1] === '(') {
          const k = u.indexOf(')', j + 2)
          if (k < 0) {
            if (!final) return out
            emit('!')
            atLineStart = false
            lineLead = 0
            i++
            continue
          }
          addSpace()
          i = k + 1
          continue
        }
      }
      emit('!')
      atLineStart = false
      lineLead = 0
      i++
      continue
    }
    if (ch === '[') {
      const j = u.indexOf(']', i + 1)
      if (j < 0) {
        if (!final) return out
        emit('[')
        atLineStart = false
        lineLead = 0
        i++
        continue
      }
      if (j + 1 >= n && !final) return out
      if (j + 1 < n && u[j + 1] === '(') {
        const k = u.indexOf(')', j + 2)
        if (k < 0) {
          if (!final) return out
          emit('[')
          atLineStart = false
          lineLead = 0
          i++
          continue
        }
        emitPlainSegment(u.slice(i + 1, j))
        atLineStart = false
        lineLead = 0
        i = k + 1
        continue
      }
      emit('[')
      atLineStart = false
      lineLead = 0
      i++
      continue
    }
    emit(ch)
    atLineStart = false
    lineLead = 0
    i++
  }
  return out
}

/** 朗读前 Markdown 清理（流式、前缀稳定）。不含 IO、不修改入参。 */
export function sanitizeForSpeech(text, options) {
  if (typeof text !== 'string' || !text) return ''
  const o = options && typeof options === 'object' ? options : {}
  const final = !!o.final
  const unfenced = stripFencesAndInline(text, final)
  return cleanMarkdown(unfenced, final)
}

/** 便利组合：先剥开头 <think>，再清理 Markdown（代码块/噪声），再切句。
 *  pieces 的 start/end 相对于清理后的文本（sanitizeForSpeech 输出），不是原始入参下标。 */
export function splitForSpeech(text, options) {
  const peeled = stripInlineThink(text)
  // N-6：未闭合 <think> 与「空输入/已全部成句」区分开：附加 thinking:true，不破坏原有四字段。
  if (peeled.thinking) return { pieces: [], overhang: '', complete: true, degraded: false, thinking: true }
  const cleaned = sanitizeForSpeech(peeled.text, options)
  return { ...splitSpeech(cleaned, options), thinking: false }
}
