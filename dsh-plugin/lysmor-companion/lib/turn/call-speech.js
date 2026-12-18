/** 通话语音事件渲染（v5）：把 W 的 canonical 结果变成可直接 TTS 的短口语稿。
 *
 * 纯函数、无 IO。原则：
 *  - 优先使用 W 显式给出的 speakable（JSON 字段或“语音：”前缀）；
 *  - 没有显式字段时，从最终结果中抽取前 1–2 句自然口语，不朗读 Markdown/代码/链接/路径；
 *  - 抽取不到可说内容时用固定短模板兜底，绝不把长文整段送入 TTS。
 */

export const CALL_SPEECH_FALLBACK = '这边做完了，详细结果在屏幕上了。'
export const DEFAULT_SPEECH_MAX_CHARS = 96

function clipChars(text, max) {
  const chars = Array.from(String(text == null ? '' : text))
  return chars.length > max ? chars.slice(0, max).join('') : chars.join('')
}

function normalizeSpokenText(text) {
  return String(text == null ? '' : text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 去掉只适合屏幕看的内容；只做保守清理，不改写事实。 */
export function stripUiOnlyForSpeech(raw) {
  let s = String(raw == null ? '' : raw)
  // 思考块 / 系统标签
  s = s.replace(/<think>[\s\S]*?<\/think>/gi, ' ')
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
  // 围栏代码块整块丢弃（避免朗读代码）
  s = s.replace(/```[\s\S]*?```/g, ' ')
  // 图片 / 链接：保留可读文字，丢掉 URL
  s = s.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  s = s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  s = s.replace(/https?:\/\/[^\s)）\]]+/gi, ' ')
  // 行内代码 / HTML 标签
  s = s.replace(/`([^`]*)`/g, '$1')
  s = s.replace(/<\/?[a-zA-Z][^>]*>/g, ' ')
  // Markdown 标记与表格分隔线
  s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  s = s.replace(/^\s{0,3}>\s?/gm, '')
  s = s.replace(/^\s{0,3}[-*+]\s+/gm, '')
  s = s.replace(/^\s{0,3}\d+[.)、]\s+/gm, '')
  s = s.replace(/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/gm, ' ')
  s = s.replace(/\|/g, ' ')
  s = s.replace(/[*_~]{1,3}/g, '')
  // 文件路径/长串标识尽量不念
  s = s.replace(/(?:[A-Za-z]:\\|\/)[^\s，。；;]{3,}/g, ' ')
  return normalizeSpokenText(s)
}

/** 提取 W 显式给出的 speakable（JSON / fenced JSON / “语音：”行）；没有返回空串。 */
export function extractExplicitSpeakable(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return typeof raw.speakable === 'string' ? normalizeSpokenText(raw.speakable) : ''
  }
  const text = String(raw == null ? '' : raw).trim()
  if (!text) return ''
  const tryObj = (candidate) => {
    try {
      const v = JSON.parse(candidate)
      if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.speakable === 'string') {
        return normalizeSpokenText(v.speakable)
      }
    } catch { /* ignore */ }
    return ''
  }
  if (text.startsWith('{') || text.startsWith('[')) {
    const whole = tryObj(text)
    if (whole) return whole
  }
  const fenceRe = /```(?:json)?\s*([\s\S]*?)```/gi
  let m
  while ((m = fenceRe.exec(text))) {
    const got = tryObj(String(m[1] || '').trim())
    if (got) return got
  }
  const lineRe = /^\s*(?:语音|语音稿|speakable)\s*[:：]\s*(.+)$/im
  const lm = lineRe.exec(text)
  if (lm) return normalizeSpokenText(lm[1])
  return ''
}

function splitSentences(text) {
  const out = []
  const re = /[^。！？!?；;\n]+[。！？!?；;]?/g
  let m
  while ((m = re.exec(text))) {
    const t = String(m[0] || '').trim()
    if (t) out.push(t)
  }
  return out
}

function clipAtNaturalBoundary(text, max) {
  const chars = Array.from(String(text || ''))
  if (chars.length <= max) return chars.join('')
  const slice = chars.slice(0, max).join('')
  const punct = Math.max(...['。', '！', '？', '，', ',', '；', ';', '、'].map((p) => slice.lastIndexOf(p)))
  if (punct >= Math.floor(max * 0.45)) return slice.slice(0, punct + 1)
  return slice
}

function finalizeSpoken(text, max) {
  let s = normalizeSpokenText(text)
  // 去掉 Markdown 残留符号和孤立的列表标点
  s = s.replace(/^[\s:：,，、;；-]+/, '').replace(/[\s]+/g, ' ')
  s = s.replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
  if (!s) return ''
  if (Array.from(s).length > max) s = clipAtNaturalBoundary(s, max)
  return s.trim()
}

/** 把 canonical final 渲染成短口语稿。opts.maxChars 默认 96，夹到 24..400。 */
export function renderCallSpeech(raw, opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const maxChars = Number.isFinite(Number(o.maxChars)) ? Math.max(24, Math.min(400, Math.floor(Number(o.maxChars)))) : DEFAULT_SPEECH_MAX_CHARS
  const canonical = String(raw == null ? '' : raw)
  const explicit = extractExplicitSpeakable(raw)
  if (explicit) {
    const spoken = finalizeSpoken(stripUiOnlyForSpeech(explicit), maxChars)
    if (spoken) return result(spoken, 'explicit', canonical, false)
  }
  const clean = stripUiOnlyForSpeech(canonical)
  if (!clean) return result(CALL_SPEECH_FALLBACK, 'fallback', canonical, true)
  // 纯 JSON 且没有 speakable：不朗读 JSON 结构
  const trimmed = clean.trim()
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return result(CALL_SPEECH_FALLBACK, 'fallback', canonical, true)
  }
  const sentences = splitSentences(clean)
  const picked = []
  let used = 0
  for (const s of sentences) {
    const candidate = finalizeSpoken(s, maxChars)
    if (!candidate) continue
    const len = Array.from(candidate).length
    if (picked.length === 0) {
      picked.push(candidate)
      used = len
      if (used >= maxChars) break
    } else {
      if (used + len > maxChars) break
      picked.push(candidate)
      used += len
      if (picked.length >= 2) break
    }
  }
  let spoken = finalizeSpoken(picked.join(''), maxChars)
  if (!spoken || Array.from(spoken).length < 2) return result(CALL_SPEECH_FALLBACK, 'fallback', canonical, true)
  return result(spoken, 'extractive', canonical, false)
}

function result(speakable, source, canonical, fallback) {
  const canonicalChars = Array.from(canonical).length
  const speakableChars = Array.from(speakable).length
  return {
    speakable,
    source,
    style: 'completed',
    fallback: fallback === true,
    truncated: canonicalChars > speakableChars,
    canonicalChars,
    speakableChars,
  }
}
