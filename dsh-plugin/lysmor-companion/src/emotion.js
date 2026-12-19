/** 情绪 → 声音与表情：同一份情绪表供 MiMo 语气指令、Live2D 表情预设使用。
 * 声音只影响「怎么说」（不改变人设身份）；Live2D 只影响「怎么表现」。
 */
export const EMOTIONS = [
  { id: 'gentle', label: '温柔', aliases: ['温柔', '平静', '柔和', 'calm', 'soft'], preset: 'smile', expression: null, voiceStyle: '语气温柔松弛，像在耳边轻声说话，语速偏慢，句尾柔和。' },
  { id: 'happy', label: '开心', aliases: ['开心', '高兴', '快乐', '喜悦', 'smile', 'joy'], preset: 'smile', expression: 'heart', voiceStyle: '语气明亮轻快，带着真切的笑意，语调自然上扬。' },
  { id: 'excited', label: '兴奋', aliases: ['兴奋', '激动', '元气', 'excited', 'cheerful'], preset: 'smile', expression: 'star', voiceStyle: '语气兴奋有活力，节奏轻快，语调起伏明显，但不要喊叫。' },
  { id: 'sad', label: '难过', aliases: ['难过', '伤心', '低落', '委屈', 'sad', 'down'], preset: 'sad', expression: 'tears', voiceStyle: '语气低落克制，语速放慢，声音轻一些，带一点鼻音和停顿。' },
  { id: 'angry', label: '生气', aliases: ['生气', '愤怒', '不满', 'angry', 'mad'], preset: 'angry', expression: 'angry', voiceStyle: '语气严肃克制，带着明显的不满和一点压迫感，咬字更清楚。' },
  { id: 'shy', label: '害羞', aliases: ['害羞', '脸红', '不好意思', '羞怯', 'shy', 'blush'], preset: 'shy', expression: 'blush', voiceStyle: '语气羞怯软糯，带一点迟疑和不好意思，声音更轻。' },
  { id: 'surprised', label: '惊讶', aliases: ['惊讶', '吃惊', '震惊', '意外', 'surprised', 'shock'], preset: 'surprise', expression: 'o_mouth', voiceStyle: '语气惊讶，语调上扬，节奏稍快，带一点不可置信。' },
  { id: 'thinking', label: '思考', aliases: ['思考', '沉思', '认真', 'thinking', 'thoughtful'], preset: 'think', expression: 'q_deadpan', voiceStyle: '语气若有所思，语速略慢，句间有思考的停顿，冷静认真。' },
  { id: 'sleepy', label: '困倦', aliases: ['困', '困倦', '慵懒', '睡觉', 'sleepy', 'tired'], preset: 'sleepy', expression: null, voiceStyle: '语气慵懒困倦，轻声慢语，像快睡着了，气息偏轻。' },
  { id: 'love', label: '喜欢', aliases: ['喜欢', '爱意', '心动', '甜蜜', 'love', 'affection'], preset: 'heart', expression: 'heart', voiceStyle: '语气甜蜜黏人，满含爱意，声音软下来，带着笑意。' },
]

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
  let style = String(e.voiceStyle || '')
  const n = Number(intensity)
  if (Number.isFinite(n) && n >= 0) {
    if (n <= 0.3) style += '情绪表达克制一些。'
    else if (n >= 0.8) style += '情绪表达更饱满一些，但保持自然。'
  }
  return style
}

export function describeEmotions() {
  return EMOTIONS.map((e) => e.id + '（' + e.label + '）').join('、')
}

/** 从一句回复里粗略推断情绪（仅在没有显式工具指令时兜底，不冒充精确识别）。 */
export function inferEmotionFromText(text) {
  const s = String(text || '')
  const rules = [
    ['sad', /难过|伤心|委屈|抱歉|对不起|失落|哭|呜呜|遗憾|孤单/],
    ['angry', /生气|愤怒|讨厌|过分|气死|不行|不许|生气啦/],
    ['shy', /害羞|脸红|不好意思|别这样|讨厌啦|人家|唔…|唔\.\.\./],
    ['surprised', /真的吗|居然|竟然|天哪|哇|惊|不会吧|怎么突然/],
    ['love', /喜欢你|爱你|想你|贴贴|抱抱|亲亲|心动/],
    ['excited', /太好了|太棒了|好耶|哈哈|冲冲|激动/],
    ['sleepy', /困了|好困|睡觉|晚安|哈欠|累了/],
    ['thinking', /让我想想|想一想|思考|分析|嗯…|应该/],
    ['happy', /开心|高兴|谢谢|好的|没问题|嘿嘿|微笑/],
  ]
  for (const [id, rx] of rules) if (rx.test(s)) return id
  return 'gentle'
}
