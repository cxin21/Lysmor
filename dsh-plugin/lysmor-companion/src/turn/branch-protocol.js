/** 通话分支协议（纯函数）：Listener / Speaker / Talk 提示构建、解析校验与 fallback。 */
import { EXPOSURE_MANIFEST } from '../exposure/index.js'
import { compileAuxPrompt } from '../exposure/compile.js'

export const LISTENER_TARGETS = Object.freeze(['her', 'other', 'uncertain'])
export const LISTENER_ROUTES = Object.freeze(['work', 'talk', 'note', 'newtask', 'stop', 'backchannel', 'none'])
export const LISTENER_ACTIONS = Object.freeze(['ignore', 'note', 'respond_talk', 'steer_work', 'yield', 'cancel', 'inject'])
export const SPEAKER_STYLES = Object.freeze(['progress', 'completed', 'question', 'confirm'])

export const FALLBACK_SPEECH_TEXT = '这边做完了，详细结果在屏幕上了。'

export function fallbackSpeechPlan(reason) {
  return {
    speak: true,
    text: FALLBACK_SPEECH_TEXT,
    style: 'completed',
    priority: 'normal',
    followUp: false,
    reason: String(reason || 'speaker-fallback').slice(0, 80),
    fallback: true,
  }
}

function clip(value, max) {
  const s = typeof value === 'string' ? value : (value == null ? '' : String(value))
  const chars = Array.from(s)
  return chars.length > max ? chars.slice(0, max).join('') : s
}

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 从模型输出提取第一个 JSON 对象（允许 json 围栏或少量前后缀文字）。 */
export function extractJsonObject(raw) {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string') return null
  let text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return null
  const fence = text.match(/^```[A-Za-z0-9_-]*\s*\n?([\s\S]*?)\n?```$/)
  if (fence) text = fence[1].trim()
  else if (text.startsWith('```')) text = text.replace(/^```[A-Za-z0-9_-]*\s*/, '').replace(/```$/, '').trim()
  try {
    const parsed = JSON.parse(text)
    if (isPlainObject(parsed)) return parsed
  } catch { /* 尝试截取对象 */ }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      if (isPlainObject(parsed)) return parsed
    } catch { /* invalid */ }
  }
  return null
}

/** 解析并校验 ListenerDecision；非法返回 null。options.minConfidence 可选。 */
export function parseListenerDecision(raw, options) {
  try {
    const v = extractJsonObject(raw)
    if (!v) return null
    const opts = isPlainObject(options) ? options : {}
    const target = v.target
    const respond = v.respond
    const route = v.route
    const action = v.action
    const urgency = v.urgency === undefined ? 'normal' : v.urgency
    const confidence = v.confidence
    const reason = v.reason
    if (typeof target !== 'string' || !LISTENER_TARGETS.includes(target)) return null
    if (typeof respond !== 'boolean') return null
    if (typeof route !== 'string' || !LISTENER_ROUTES.includes(route)) return null
    if (typeof action !== 'string' || !LISTENER_ACTIONS.includes(action)) return null
    if (typeof urgency !== 'string' || !['low', 'normal', 'high'].includes(urgency)) return null
    if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return null
    if (typeof reason !== 'string') return null
    if (Number.isFinite(opts.minConfidence) && confidence < opts.minConfidence) return null
    if (respond === true && action === 'ignore') return null
    let t = target
    let r = respond
    let act = action
    let rt = route
    if (t === 'other' || t === 'uncertain') r = false
    if (act === 'ignore') r = false
    if (r) {
      // 显式动作优先于模型给的不一致 route：停播(yield)只停朗读，cancel 才取消任务；
      // inject/note 走注记路线（不唤醒 W），不再被错映射成 task steer。
      if (act === 'respond_talk') rt = 'talk'
      else if (act === 'note' || act === 'inject') rt = 'note'
      else if (act === 'steer_work') {
        if (rt !== 'work' && rt !== 'newtask') rt = 'work'
      } else if (act === 'cancel' || act === 'yield') rt = 'stop'
    } else {
      if (act === 'note' || act === 'inject') { act = 'note'; rt = 'note' }
      else { act = 'ignore'; rt = 'none' }
      if (t === 'uncertain') t = 'other'
    }
    return {
      target: t,
      respond: r,
      route: rt,
      action: act,
      urgency,
      confidence,
      reason: clip(reason, 120),
    }
  } catch {
    return null
  }
}

/** 解析 Speaker SpeechPlan；非法返回 null。 */
export function parseSpeechPlan(raw) {
  try {
    const v = extractJsonObject(raw)
    if (!v) return null
    if (typeof v.speak !== 'boolean') return null
    const text = typeof v.text === 'string' ? v.text.trim() : ''
    const style = v.style === undefined ? 'completed' : v.style
    const priority = v.priority === undefined ? 'normal' : v.priority
    const followUp = v.followUp === undefined ? false : v.followUp
    const reason = v.reason === undefined ? '' : v.reason
    if (typeof style !== 'string' || !SPEAKER_STYLES.includes(style)) return null
    if (priority !== 'normal' && priority !== 'high') return null
    if (typeof followUp !== 'boolean') return null
    if (typeof reason !== 'string') return null
    if (v.speak === true && !text) return null
    return {
      speak: v.speak,
      text: clip(text, 2000),
      style,
      priority,
      followUp,
      reason: clip(reason, 120),
    }
  } catch {
    return null
  }
}

/** Talk 分支输出清洗：去掉围栏与首尾空白，限制长度。 */
export function parseTalkText(raw) {
  if (typeof raw !== 'string') return ''
  let text = raw.trim()
  const fence = text.match(/^```[A-Za-z0-9_-]*\s*\n?([\s\S]*?)\n?```$/)
  if (fence) text = fence[1].trim()
  return clip(text, 1200)
}

export function buildListenerPrompt(input) {
  return compileAuxPrompt(EXPOSURE_MANIFEST, 'aux:listener', input).user
}

export function buildSpeakerPrompt(input) {
  return compileAuxPrompt(EXPOSURE_MANIFEST, 'aux:speaker', input).user
}

export function buildTalkPrompt(input) {
  return compileAuxPrompt(EXPOSURE_MANIFEST, 'aux:talk', input).user
}

export function buildMeetingPrompt(input) {
  return compileAuxPrompt(EXPOSURE_MANIFEST, 'aux:meeting', input).user
}

export function parseMeetingRecord(raw) {
  try {
    const v = extractJsonObject(raw)
    if (!v) return null
    if (typeof v.record !== 'boolean') return null
    const note = typeof v.note === 'string' ? v.note.trim() : ''
    const important = v.important === undefined ? false : v.important
    if (typeof important !== 'boolean') return null
    if (v.record === true && !note) return null
    return { record: v.record, note: clip(note, 300), important }
  } catch {
    return null
  }
}
