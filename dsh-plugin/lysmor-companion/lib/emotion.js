/** 情绪 → 声音与表情：数据解析与 API 委托；模型可见文案/风格/兜底规则的唯一源在 exposure/renderers/emotion.js（E6）。 */
import { EMOTION_DEFS, EMOTION_INFER_RULES, voiceStyleForEmotion, composeEmotionVoiceStyle } from './exposure/renderers/emotion.js'

export const EMOTIONS = EMOTION_DEFS.map((e) => Object.assign({}, e, { voiceStyle: voiceStyleForEmotion(e.id) }))

const BY_KEY = new Map()
for (const e of EMOTIONS) {
  BY_KEY.set(e.id.toLowerCase(), e)
  for (const a of e.aliases || []) BY_KEY.set(String(a).toLowerCase(), e)
  if (e.label) BY_KEY.set(e.label, e)
}

/** 解析情绪：接受 id / 中文标签 / 常见同义词；未知返回 null（调用方如实拒绝，不假装）。 */
export function resolveEmotion(input) {
  const raw = input == null ? '' : String(input).trim()
  if (!raw) return null
  return BY_KEY.get(raw) || BY_KEY.get(raw.toLowerCase()) || null
}

export function emotionVoiceStyle(input, intensity) {
  const e = resolveEmotion(input)
  if (!e) return ''
  return composeEmotionVoiceStyle(e.id, intensity)
}

export function describeEmotions() {
  return EMOTIONS.map((e) => e.id + '（' + e.label + '）').join('、')
}

/** 从一句回复里粗略推断情绪（仅在没有显式工具指令时兜底，不冒充精确识别）。 */
export function inferEmotionFromText(text) {
  const s = String(text || '')
  for (const [id, rx] of EMOTION_INFER_RULES) if (rx.test(s)) return id
  return 'gentle'
}
