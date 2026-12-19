/** TTS/语音 user 消息包装与 fallback 唯一源（E6）：实际文案在 exposure/rules/static.js，经 compileVoicePrompt 编译。 */
import { compileVoicePrompt } from '../compile.js'

function stripStyleDecoration(style) {
  return String(style || '').trim().replace(/^[（(]\s*/, '').replace(/\s*[）)]$/, '').trim()
}

export function voiceEmotionSuffix(manifest, emotionStyle) {
  if (!emotionStyle) return ''
  return compileVoicePrompt(manifest, 'emotion', { vars: { style: String(emotionStyle) } }).text
}

export function voiceDirectionText(manifest, direction) {
  if (!direction) return compileVoicePrompt(manifest, 'fallback', {}).text
  return compileVoicePrompt(manifest, 'direction', { vars: { style: String(direction) } }).text
}

export function voiceStylePrefix(manifest, style) {
  const s = stripStyleDecoration(style)
  if (!s) return ''
  return compileVoicePrompt(manifest, 'style-prefix', { vars: { style: s } }).text
}

export function voiceStyleFallback(manifest) {
  return compileVoicePrompt(manifest, 'fallback', {}).text
}
