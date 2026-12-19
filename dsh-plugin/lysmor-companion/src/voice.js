/** 语音面：小米 MiMo 的 TTS（语音合成）+ ASR（语音识别）。
 *
 * 为什么在插件里：她是 DSH 插件（dsh-lysmor-companion）的居民，会话就是 DSH 会话。
 * 语音是这条会话的输入/输出外壳，因此凭据、模型、音色全部落在插件配置
 * （~/.dsh/lysmor-companion/config.json → voice 段），不读仓库 config.json，也不要求鱼脑在线。
 *
 * 契约：
 *  - 单脑原则不变：语音只做「文本 → 音频」「音频 → 文本」，不生成回复文本、不落库对话。
 *  - 失败必须可读：缺 Key / 超时 / 上游 4xx 一律 {ok:false,error}，调用方不得当成成功。
 *  - MiMo 兼容 OpenAI chat/completions：TTS 走 assistant 消息承载待合成文本，ASR 走 input_audio。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { resolveEmotion, emotionVoiceStyle } from './emotion.js'
import { EXPOSURE_MANIFEST } from './exposure/index.js'
import { compileRule, compileVoicePrompt } from './exposure/compile.js'
import { voiceEmotionSuffix, voiceDirectionText, voiceStylePrefix, voiceStyleFallback } from './exposure/renderers/voice.js'

export const MIMO_BASE = 'https://api.xiaomimimo.com/v1'

/** Token Plan 的专属接口地址（tp-/ttp- 开头的 Key 只在这三个集群有效）。 */
export const TOKEN_PLAN_BASES = {
  cn: 'https://token-plan-cn.xiaomimimo.com/v1',
  sgp: 'https://token-plan-sgp.xiaomimimo.com/v1',
  ams: 'https://token-plan-ams.xiaomimimo.com/v1',
}
/** 按量付费的接口地址（sk- 开头的 Key）。 */
export const PAYG_BASE = MIMO_BASE

/** Key 类型：tp-/ttp- = Token Plan 订阅；sk- = 按量付费。两者接口地址互不通用，混用必然 401。 */
export function keyKindOf(key) {
  const k = String(key || '').trim()
  if (/^(tp|ttp)-/i.test(k)) return 'token-plan'
  if (/^sk-/i.test(k)) return 'payg'
  return 'unknown'
}
export function isTokenPlanHost(url) { return String(url || '').indexOf('token-plan-') >= 0 }
function trimSlash(s) { return String(s || '').replace(new RegExp('/+$'), '') }

/** 有效接口地址：Key 类型与写死的地址冲突时以 Key 类型为准（否则请求必然 401）。
 *  2026-12-16 实测：tp- Key 打到按量付费地址 → 401 invalid_key；换 token-plan-cn 立即 200。 */
export function effectiveBaseUrl(input) {
  const d = input || {}
  const configured = trimSlash(d.baseUrl) || MIMO_BASE
  const kind = keyKindOf(d.apiKey)
  const cluster = String(d.tokenPlanCluster || 'cn').toLowerCase()
  const tp = trimSlash(d.tokenPlanBaseUrl) || TOKEN_PLAN_BASES[cluster] || TOKEN_PLAN_BASES.cn
  if (kind === 'token-plan' && !isTokenPlanHost(configured)) return { baseUrl: tp, source: 'key-kind' }
  if (kind === 'payg' && isTokenPlanHost(configured)) return { baseUrl: PAYG_BASE, source: 'key-kind' }
  return { baseUrl: configured, source: 'config' }
}

/** 401/403 的可执行提示：把「Key 类型 ↔ 接口地址」这条最容易踩的规则直接写进错误。 */
export function authHint(status, kind) {
  if (status !== 401 && status !== 403) return ''
  const k = String(kind || 'unknown')
  if (k === 'token-plan') return '（Key 是 Token Plan（tp-/ttp-），只能走 https://token-plan-cn.xiaomimimo.com/v1 这类地址；仍 401 时到 Token Plan 页核对 Key 与集群）'
  if (k === 'payg') return '（Key 是按量付费（sk-），只能走 https://api.xiaomimimo.com/v1；Token Plan 地址不接受 sk- Key）'
  return '（Key 与接口地址可能不匹配：tp-/ttp- 是 Token Plan，sk- 是按量付费，两者地址不同且不可混用）'
}

/** 三种 TTS 模型（见 MiMo V2.5 文档）：设计音色 / 预置音色 / 音色复刻。 */
export const TTS_MODELS = {
  design: 'mimo-v2.5-tts-voicedesign',
  preset: 'mimo-v2.5-tts',
  clone: 'mimo-v2.5-tts-voiceclone',
}
export const ASR_MODEL = 'mimo-v2.5-asr'

const MIME_BY_FORMAT = { wav: 'audio/wav', mp3: 'audio/mpeg', pcm: 'audio/pcm', pcm16: 'audio/pcm' }

/** 她的音色（voice design prompt）。
 * 取自她的身份与性格：住在电脑小屋里的女孩、温柔但不过分热烈、敏感、说话轻、语速慢。
 * 不带「客服腔/播音腔/夹子音」这类反例，避免模型走大众化音色。
 */
export const HER_VOICE_PROMPT = compileRule(EXPOSURE_MANIFEST, 'rule.tts.design')

/** 流式朗读/预置音色用的语气指令（preset 模型的 user 消息）。
 * MiMo V2.5 的三个 TTS 模型（voicedesign / voiceclone / preset）都支持流式输出；
 * 设计音色用 HER_VOICE_PROMPT 保持她的自定义音色，预置/复刻用这段把语气拉回她那边。
 */
export const HER_STYLE_PROMPT = compileRule(EXPOSURE_MANIFEST, 'rule.tts.style')

/** 流式输出的音频格式：MiMo 文档要求流式调用的输出格式指定 pcm16（24kHz 单声道 PCM16LE）。 */
export const STREAM_FORMAT = 'pcm16'
export const STREAM_SAMPLE_RATE = 24000

export const VOICE_DEFAULTS = {
  enabled: false,               // 默认关闭：没有 API Key 时不偷偷发请求
  provider: 'mimo',
  apiKey: '',                   // 也可用 env MIMO_API_KEY / LYSMOR_VOICE_API_KEY
  baseUrl: MIMO_BASE,
  tokenPlanCluster: 'cn',       // Key 为 tp-/ttp-（Token Plan）时用的集群：cn / sgp / ams
  tokenPlanBaseUrl: '',         // 显式覆盖 Token Plan 地址（留空 = 按集群取 TOKEN_PLAN_BASES）
  timeoutMs: 60000,
  autoSpeak: true,              // 绑定会话里，她的回复自动读出来（可在工作台关闭）
  graceMs: 200,                 // 流式首句投机窗口（毫秒，§3.9）
  splitMinFirst: 8,             // 首句最小字数
  splitMaxFirst: 60,            // 首句硬上限
  splitRest: 32,                // 后续句目标长度
  tts: {
    mode: 'design',             // design = 用文本描述她的音色；preset = 预置音色；clone = 音频复刻
    format: 'mp3',              // mp3 / wav
    presetVoice: '冰糖',        // mode=preset 时使用（预置：冰糖/茉莉/苏打/白桦/Mia/Chloe/Milo/Dean）
    cloneRef: '',               // mode=clone 时的参考音频（base64 或本地文件路径）
    styleTag: '',               // 每次合成前置的风格标签，例如「温柔」
    stream: true,               // 语音对话走流式（边收边播）；false 时退回一次性合成
    streamVoice: '冰糖',        // mode=preset 时的流式预置音色（自定义音色走 design/clone 模型）
    streamStyle: '',            // 流式语气指令；留空时用 HER_STYLE_PROMPT
    maxChars: 400,              // 单次合成上限，超长截断（长文朗读不在本轮范围）
    concurrency: 2,             // 同一 lane 并发合成上限（§3.9）
  },
  design: {
    prompt: HER_VOICE_PROMPT,
    lockPrompt: false,          // true = 用户改过的音色描述不再被默认值覆盖
  },
  asr: {
    language: 'zh',             // auto / zh / en
    maxBytes: 10 * 1024 * 1024, // MiMo 文档：base64 后 ≤ 10MB
    silenceMs: 800,             // 静音等待：说话停顿超过该时长才判说完
    maxSegmentMs: 30000,        // 单段最长语音（毫秒）
  },
}

function envKey(env) {
  const e = env || {}
  return String(e.LYSMOR_VOICE_API_KEY || e.MIMO_API_KEY || '').trim()
}

/** 配置 + 环境变量合成一份运行期语音配置。配置里的 key 优先，env 兜底。 */
export function resolveVoice(cfg, env = process.env) {
  const dep = (cfg && cfg.voice) || {}
  const d = VOICE_DEFAULTS
  const source = String(dep.apiKey || '').trim() ? 'config' : (envKey(env) ? 'env' : 'none')
  const apiKey = String(dep.apiKey || '').trim() || envKey(env)
  const tts = Object.assign({}, d.tts, dep.tts || {})
  const design = Object.assign({}, d.design, dep.design || {})
  if (!String(design.prompt || '').trim()) design.prompt = HER_VOICE_PROMPT
  if (!String(tts.streamStyle || '').trim()) tts.streamStyle = HER_STYLE_PROMPT
  if (!String(tts.streamVoice || '').trim()) tts.streamVoice = String(tts.presetVoice || '冰糖')
  const asr = Object.assign({}, d.asr, dep.asr || {})
  const num = (v, fallback) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : fallback }
  const endpoint = effectiveBaseUrl({
    apiKey,
    baseUrl: dep.baseUrl || d.baseUrl,
    tokenPlanBaseUrl: dep.tokenPlanBaseUrl,
    tokenPlanCluster: dep.tokenPlanCluster || d.tokenPlanCluster,
  })
  return {
    enabled: dep.enabled === true,
    provider: String(dep.provider || d.provider),
    apiKey,
    keySource: source,
    keyKind: keyKindOf(apiKey),
    baseUrl: endpoint.baseUrl,
    baseUrlSource: endpoint.source,
    timeoutMs: Math.max(3000, Math.min(300000, Number(dep.timeoutMs || d.timeoutMs) || d.timeoutMs)),
    autoSpeak: dep.autoSpeak !== false,
    graceMs: num(dep.graceMs, d.graceMs),
    splitMinFirst: num(dep.splitMinFirst, d.splitMinFirst),
    splitMaxFirst: num(dep.splitMaxFirst, d.splitMaxFirst),
    splitRest: num(dep.splitRest, d.splitRest),
    tts,
    design,
    asr,
  }
}

/** 只读状态：不发网络请求，UI 与工具用它如实说明「为什么不能说话」。 */
export function voiceStatus(cfg, env) {
  const v = resolveVoice(cfg, env)
  const modeRaw = String(v.tts.mode || 'design')
  const mode = normalizeTtsMode(modeRaw) || 'design'
  const model = TTS_MODELS[mode] || TTS_MODELS.design
  // M5：客户端从 /voice/status 读 ASR 端点/两级配置（默认 preview=false、400/800ms）。
  const depAsr = (cfg && cfg.voice && cfg.voice.asr) || {}
  const asrNum = (val, fallback) => { const n = Number(val); return Number.isFinite(n) && n >= 0 ? n : fallback }
  const asrPreview = !!(depAsr.preview)
  const asrPreviewMinMs = asrNum(depAsr.previewMinMs, 400)
  const asrReopenMs = asrNum(depAsr.reopenMs, 800)
  const asrSilenceMs = asrNum(depAsr.silenceMs, 800)
  const asrMaxSegmentMs = asrNum(depAsr.maxSegmentMs, 30000)
  const asrMode = String(depAsr.mode || 'final')
  const blockers = []
  if (!v.enabled) blockers.push('voice.enabled = false（配置里未开启语音）')
  if (!v.apiKey) blockers.push('缺少 API Key：在「配置 · 语音」填 voice.apiKey，或设 env MIMO_API_KEY')
  if (v.provider !== 'mimo') blockers.push('provider=' + v.provider + ' 暂不支持（当前只接了小米 MiMo）')
  return {
    ok: blockers.length === 0,
    mode: asrMode,
    provider: v.provider,
    enabled: v.enabled,
    keyConfigured: Boolean(v.apiKey),
    keySource: v.keySource,
    keyKind: v.keyKind,
    baseUrl: v.baseUrl,
    baseUrlSource: v.baseUrlSource,
    tts: { mode, model, format: v.tts.format, presetVoice: v.tts.presetVoice, styleTag: v.tts.styleTag },
    stream: {
      enabled: v.tts.stream !== false,
      // 流式也遵循用户选择的音色模式：design=她的自定义音色，preset=预置女声，clone=参考音频。
      model: TTS_MODELS[mode] || TTS_MODELS.design,
      mode,
      format: STREAM_FORMAT,
      sampleRate: STREAM_SAMPLE_RATE,
      voice: mode === 'preset' ? v.tts.streamVoice : (mode === 'clone' ? 'clone' : 'design'),
      lowLatency: mode === 'preset' && v.tts.stream !== false,
      streaming: mode === 'preset' ? 'low-latency' : 'compat',
      note: v.tts.stream === false
        ? 'tts.stream=false：浏览器播放器仍走流式端点；低延迟仅 preset 模式具备'
        : (mode === 'design' ? '流式使用 voicedesign：按 design.prompt 的自定义音色合成；仅兼容流式，非低延迟；失败时可按上游错误回退预置女声' : (mode === 'clone' ? '流式使用 voiceclone：按 cloneRef 的参考音频合成；仅兼容流式，非低延迟' : '流式使用预置女声 ' + v.tts.streamVoice)),
    },
    asr: { model: ASR_MODEL, language: v.asr.language, preview: asrPreview, previewMinMs: asrPreviewMinMs, reopenMs: asrReopenMs, mode: asrMode, silenceMs: asrSilenceMs, maxSegmentMs: asrMaxSegmentMs },
    autoSpeak: v.autoSpeak,
    voicePromptChars: String(v.design.prompt || '').length,
    emotion: String(v.tts.emotion || '').trim() || null,
    blockers,
  }
}

function authHeaders(v) {
  return { 'content-type': 'application/json', 'api-key': v.apiKey, authorization: 'Bearer ' + v.apiKey }
}

export function normalizeTtsMode(raw) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase()
  return s === 'design' || s === 'preset' || s === 'clone' ? s : null
}

/** TTS 请求体。mode=design 时 user 消息是音色描述；assistant 消息是要读出来的正文。 */
export function buildTtsRequest(v, opts) {
  const o = opts || {}
  const modeRaw = String(o.mode || v.tts.mode || 'design').trim().toLowerCase()
  const mode = normalizeTtsMode(modeRaw)
  if (!mode) throw new Error('未知音色模式：' + modeRaw + '（只支持 design / preset / clone）')
  const model = TTS_MODELS[mode]
  const format = String(o.format || v.tts.format || 'mp3')
  const style = String(o.style == null ? (v.tts.styleTag || '') : o.style).trim()
  const emotion = o.emotion == null ? (v.tts.emotion || '') : o.emotion
  const emotionStyle = emotionVoiceStyle(emotion, o.intensity)
  const text = String(o.text || '').trim()
  if (!text) throw new Error('待合成文本为空')
  let speech = text
  if (style) speech = voiceStylePrefix(EXPOSURE_MANIFEST, style) + speech
  const audio = { format }
  if (mode === 'preset') audio.voice = String(o.voice || v.tts.presetVoice || 'mimo_default')
  if (mode === 'clone') {
    audio.voice = cloneAudioRef(o.cloneRef || v.tts.cloneRef || '')
    if (!audio.voice) throw new Error('clone 模式需要有效的 mp3/wav 参考音频（data URL 或状态目录内文件）')
  }
  const direction = [style, emotionStyle].filter(Boolean).join('；')
  let userContent
  if (mode === 'design') {
    userContent = compileVoicePrompt(EXPOSURE_MANIFEST, 'design', { design: { prompt: o.prompt || (v.design && v.design.prompt) } }).text
    if (emotionStyle) userContent += voiceEmotionSuffix(EXPOSURE_MANIFEST, emotionStyle)
  } else {
    userContent = voiceDirectionText(EXPOSURE_MANIFEST, direction)
  }
  return {
    model,
    messages: [
      { role: 'user', content: userContent },
      { role: 'assistant', content: speech },
    ],
    audio,
  }
}

export function parseTtsResponse(json) {
  const msg = json && json.choices && json.choices[0] && json.choices[0].message
  const data = msg && msg.audio && msg.audio.data
  if (!data) throw new Error('上游没有返回音频数据（choices[0].message.audio.data 为空）')
  return { audio: String(data) }
}

/** clone 参考音频：文档要求 data URL；本地文件自动编码，带 data:/http 的原样透传，
 *  裸字符串（旧配置/测试 stub）保持原样，不伪造格式。 */
export function cloneAudioRef(ref) {
  const s = String(ref || '').trim()
  if (!s) return ''
  const CLONE_MAX_BASE64 = 10 * 1024 * 1024
  if (/^data:audio\//i.test(s)) {
    const m = /^data:(audio\/(?:mpeg|mp3|wav));base64,([A-Za-z0-9+/=\s]+)$/i.exec(s)
    if (!m) return ''
    const b64 = m[2].replace(/\s+/g, '')
    if (!b64 || b64.length > CLONE_MAX_BASE64) return ''
    return 'data:' + m[1].toLowerCase() + ';base64,' + b64
  }
  if (/^https?:\/\//i.test(s)) return ''
  // 本地参考音频只允许读插件状态目录（LYSMOR_COMPANION_DIR 或 ~/.dsh/lysmor-companion）内的音频文件，并有大小上限；
  // 绝不把任意本地路径变成可被工具/提示注入利用的读文件外传原语。裸字符串（旧配置/测试 stub）保持原样透传，不读文件。
  const AUDIO_MIME = { '.mp3': 'audio/mpeg', '.wav': 'audio/wav' }
  try {
    const ext = path.extname(s).toLowerCase()
    if (AUDIO_MIME[ext]) {
      const real = fs.realpathSync(s)
      const st = fs.statSync(real)
      if (st.isFile() && st.size > 0 && Math.ceil(st.size / 3) * 4 <= CLONE_MAX_BASE64) {
        const roots = [process.env.LYSMOR_COMPANION_DIR, path.join(os.homedir(), '.dsh', 'lysmor-companion')]
          .filter(Boolean)
          .map((r) => { try { return fs.realpathSync(r) } catch { return path.resolve(String(r)) } })
        if (roots.some((root) => real === root || real.startsWith(root + path.sep))) {
          return 'data:' + AUDIO_MIME[ext] + ';base64,' + fs.readFileSync(real).toString('base64')
        }
      }
    }
  } catch { /* 读取失败/越界/超限：退回原字符串，由上游报错可知，不泄露文件内容 */ }
  // 任何像路径/文件名的输入都不再原样上送（避免把状态目录外路径或 ogg/m4a 等不支持格式交给上游）。
  if (/[\\/]|^[A-Za-z]:/.test(s) || /\.[A-Za-z0-9]{2,5}$/.test(s)) return ''
  return s
}

/** 流式 TTS 请求体：遵循音色模式（design/clone/preset）+ pcm16 + stream:true。
 *  - design：user=自定义音色描述（可叠加情绪演绎），assistant=正文；
 *  - clone：audio.voice=data URL 参考音频；preset：audio.voice=预置女声；
 *  - 情绪：通过自然语言导演指令进入 user 消息，不伪造未验证的模型参数。
 */
export function buildStreamTtsRequest(v, opts) {
  const o = opts || {}
  const modeRaw = String(o.mode || v.tts.mode || 'design').trim().toLowerCase()
  const mode = normalizeTtsMode(modeRaw)
  if (!mode) throw new Error('未知音色模式：' + modeRaw + '（只支持 design / preset / clone）')
  const model = TTS_MODELS[mode]
  const text = String(o.text || '').trim()
  if (!text) throw new Error('待合成文本为空')
  const explicitStyle = o.style != null ? String(o.style).trim() : ''
  let defaultStyle = String(v.tts.styleTag || '')
  if (mode === 'preset' && !explicitStyle) {
    defaultStyle = String(compileVoicePrompt(EXPOSURE_MANIFEST, 'style', { tts: { streamStyle: v.tts && v.tts.streamStyle } }).text)
  }
  const style = String(explicitStyle || defaultStyle || '').trim()
  const emotion = o.emotion == null ? (v.tts.emotion || '') : o.emotion
  const emotionStyle = emotionVoiceStyle(emotion, o.intensity)
  const direction = [style, emotionStyle].filter(Boolean).join('；')
  let speech = text
  if (mode !== 'preset' && style) speech = voiceStylePrefix(EXPOSURE_MANIFEST, style) + speech
  const audio = { format: STREAM_FORMAT }
  let userContent
  if (mode === 'design') {
    userContent = compileVoicePrompt(EXPOSURE_MANIFEST, 'design', { design: { prompt: o.prompt || (v.design && v.design.prompt) } }).text
    if (emotionStyle) userContent += voiceEmotionSuffix(EXPOSURE_MANIFEST, emotionStyle)
  } else {
    if (mode === 'clone') {
      audio.voice = cloneAudioRef(o.cloneRef || v.tts.cloneRef || '')
      if (!audio.voice) throw new Error('clone 模式需要有效的 mp3/wav 参考音频（data URL 或状态目录内文件）')
    }
    else audio.voice = String(o.voice || v.tts.streamVoice || v.tts.presetVoice || '冰糖')
    userContent = direction || compileVoicePrompt(EXPOSURE_MANIFEST, 'style', {}).text || voiceStyleFallback(EXPOSURE_MANIFEST)
  }
  return {
    model,
    messages: [
      { role: 'user', content: userContent },
      { role: 'assistant', content: speech },
    ],
    audio,
    stream: true,
  }
}

/** 从一条 SSE `data:` 载荷里取出音频分块；没有音频时返回 null。
 *  MiMo 流式响应的音频在 choices[0].delta.audio.data（base64 PCM16）。
 */
export function parseStreamDelta(payload) {
  if (!payload || payload === '[DONE]') return null
  let json = null
  try { json = JSON.parse(payload) } catch { return null }
  if (json && json.error) throw new Error('MiMo 流式错误：' + String((json.error && json.error.message) || json.error).slice(0, 300))
  const choice = json && json.choices && json.choices[0]
  const audio = choice && choice.delta && choice.delta.audio
  if (!audio || !audio.data) return null
  return String(audio.data)
}

/** ASR 请求体：音频按 data URL 传入（文档支持 wav / mp3）。 */
export function buildAsrRequest(v, opts) {
  const o = opts || {}
  const b64 = String(o.base64 || '')
  if (!b64) throw new Error('音频为空')
  const mime = String(o.mime || 'audio/wav')
  return {
    model: o.model || ASR_MODEL,
    messages: [{
      role: 'user',
      content: [{ type: 'input_audio', input_audio: { data: 'data:' + mime + ';base64,' + b64 } }],
    }],
    asr_options: { language: String(o.language || v.asr.language || 'zh') },
  }
}

export function parseAsrResponse(json) {
  const msg = json && json.choices && json.choices[0] && json.choices[0].message
  let content = msg && msg.content
  if (Array.isArray(content)) content = content.map((x) => (x && (x.text || x.content)) || '').join('')
  const text = String(content || '').trim()
  if (!text) throw new Error('上游没有返回识别文本')
  return { text }
}

/** 读出来的文本要清掉 Markdown 噪声：代码块、链接、强调符、列表符。 */
export function stripForSpeech(input, maxChars) {
  let s = String(input || '')
  s = s.replace(new RegExp('```[\\s\\S]*?```', 'g'), ' ')
  s = s.replace(new RegExp('`([^`]*)`', 'g'), '$1')
  s = s.replace(new RegExp('!\\[[^\\]]*\\]\\([^)]*\\)', 'g'), ' ')
  s = s.replace(new RegExp('\\[([^\\]]*)\\]\\([^)]*\\)', 'g'), '$1')
  s = s.replace(new RegExp('^\\s{0,3}#{1,6}\\s*', 'gm'), '')
  s = s.replace(new RegExp('^\\s*[-*+]\\s+', 'gm'), '')
  s = s.replace(new RegExp('[*>_~|]', 'g'), ' ')
  s = s.replace(new RegExp('\\s+', 'g'), ' ').trim()
  const cap = Number(maxChars) > 0 ? Number(maxChars) : 400
  if (s.length > cap) s = s.slice(0, cap)
  return s
}

/** 增量句切分（流式朗读用）：把 LLM 的 text-delta 增量切成可直接送 TTS 的短句。
 *  - 在 。！？!?；;… 与换行处断句，英文句点后跟空白也断；引号/括号跟着前一句走。
 *  - 首句攒够 minFirst 字就放行（先出声优先），之后每句攒够 minRest 字。
 *  - 单句超过 maxFirst/maxRest 还没有标点 → 在最近的空白或逗号处强制切，没有就硬切。
 *  - ``` 代码块内的内容整段丢弃（不朗读）；行内代码与 Markdown 标记交给 stripForSpeech。
 *  - flush() 把剩余文本作为最后一句吐出，不吞字；maxChars 给总量上限（0 = 不限）。
 */
export function createSpeechSplitter(opts) {
  const o = opts || {}
  const num = (v, d) => (Number(v) > 0 ? Number(v) : d)
  const minFirst = num(o.minFirst, 12)
  const maxFirst = Math.max(minFirst, num(o.maxFirst, 60))
  const minRest = num(o.minRest, 16)
  const maxRest = Math.max(minRest, num(o.maxRest, 100))
  const hardCap = Number(o.maxChars) > 0 ? Number(o.maxChars) : 0
  const ENDERS = '。！？!?；;…\n'
  const CLOSERS = '”’」』）)】]'
  let tail = ''          // 跨增量可能被拆开的 ``` 前缀
  let inFence = false    // 代码块内：丢弃
  let clean = ''         // 已去掉代码块、待切句的文本
  let emittedCount = 0
  let emittedChars = 0

  // 把一段原始增量喂进 clean（处理 ``` 代码块，含跨增量的 ```）。
  function feed(delta) {
    const raw = tail + String(delta || '')
    tail = ''
    let i = 0
    while (i < raw.length) {
      const k = raw.indexOf('```', i)
      if (inFence) {
        if (k < 0) {
          const keep = raw.endsWith('``') ? 2 : (raw.endsWith('`') ? 1 : 0)
          tail = raw.slice(raw.length - Math.min(keep, raw.length - i))
          i = raw.length
        } else {
          inFence = false
          i = k + 3
        }
      } else if (k < 0) {
        const keep = raw.endsWith('``') ? 2 : (raw.endsWith('`') ? 1 : 0)
        const cut = raw.length - Math.min(keep, raw.length - i)
        clean += raw.slice(i, cut)
        tail = raw.slice(cut)
        i = raw.length
      } else {
        clean += raw.slice(i, k)
        inFence = true
        i = k + 3
      }
    }
  }

  function boundaryAt(s, i) {
    const ch = s[i]
    if (ch === '.') {
      if (i + 1 >= s.length) return -1
      if (!/\s/.test(s[i + 1])) return -1
    } else if (ENDERS.indexOf(ch) < 0) return -1
    let j = i + 1
    while (j < s.length && (ENDERS.indexOf(s[j]) >= 0 || CLOSERS.indexOf(s[j]) >= 0)) j += 1
    while (j < s.length && (s[j] === ' ' || s[j] === '\t')) j += 1
    return j
  }

  function boundaries(s) {
    const out = []
    for (let i = 0; i < s.length; i += 1) {
      const end = boundaryAt(s, i)
      if (end > 0) { out.push(end); i = end - 1 }
    }
    return out
  }

  function emitPiece(piece) {
    if (!piece) return ''
    let s = stripForSpeech(piece, 0)
    if (!s) return ''
    if (hardCap > 0) {
      const left = hardCap - emittedChars
      if (left <= 0) return ''
      if (s.length > left) s = s.slice(0, left)
    }
    emittedCount += 1
    emittedChars += s.length
    return s
  }

  // 从 clean 头部取一块：满足字数门槛的句子，或超长时强制切。
  function take() {
    const first = emittedCount === 0
    const min = first ? minFirst : minRest
    const max = first ? maxFirst : maxRest
    let cut = -1
    for (const b of boundaries(clean)) {
      if (b < min) continue
      if (b <= max) { cut = b; break }
      break
    }
    if (cut < 0 && clean.length >= max) {
      const win = clean.slice(0, max)
      let h = -1
      for (let i = win.length - 1; i >= Math.max(1, min); i -= 1) {
        const ch = win[i]
        if (ch === ' ' || ch === '\n' || ch === ',' || ch === '，' || ch === '、' || ch === '：' || ch === ':') { h = i + 1; break }
      }
      cut = h > 0 ? h : max
    }
    if (cut <= 0) return null
    const piece = clean.slice(0, cut)
    clean = clean.slice(cut)
    return piece
  }

  return {
    /** 喂一段增量，返回这一批已可合成的句子（可能为空）。 */
    push(delta) {
      feed(delta)
      const out = []
      for (;;) {
        const piece = take()
        if (piece == null) break
        const s = emitPiece(piece)
        if (s) out.push(s)
      }
      return out
    },
    /** 生成结束：把剩余文本作为最后一句吐出（无标点也吐）。 */
    flush() {
      const rest = clean
      clean = ''
      const piece = rest || tail
      tail = ''
      inFence = false
      const s = emitPiece(piece)
      return s ? [s] : []
    },
    stats() { return { chunks: emittedCount, chars: emittedChars } },
  }
}

/** 一次性把整段文本切成句子（补测/非流式路径用；等价于 push 全部 + flush）。 */
export function splitSpeechChunks(text, opts) {
  const sp = createSpeechSplitter(opts)
  return sp.push(String(text || '')).concat(sp.flush())
}

const cache = new Map()
function cacheKey(model, prompt, style, text, format) {
  return [model, format, style, text.length, text.slice(0, 40), prompt.slice(0, 40)].join('|')
}

async function postJson(url, headers, body, timeoutMs, signal, keyKind) {
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  if (signal) {
    if (signal.aborted) ac.abort()
    else signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal })
    const text = await r.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch { json = null }
    if (!r.ok) {
      const detail = (json && (json.error?.message || json.message || json.error)) || text.slice(0, 300)
      throw new Error('MiMo HTTP ' + r.status + '：' + String(detail).slice(0, 300) + authHint(r.status, keyKind))
    }
    if (!json) throw new Error('MiMo 返回的不是 JSON：' + text.slice(0, 200))
    return json
  } catch (e) {
    if (e && e.name === 'AbortError') {
      throw new Error('MiMo 请求超时或被取消（' + Math.round(timeoutMs / 1000) + 's）')
    }
    throw e
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener('abort', onAbort)
  }
}

/** 合成一段语音，返回 { ok, audio(base64), mime, model, ms, cached }。 */
export async function synthesize(cfg, opts) {
  const v = resolveVoice(cfg)
  if (!v.enabled) return { ok: false, error: '语音未开启（配置 · 语音 → 启用）' }
  if (!v.apiKey) return { ok: false, error: '缺少 MiMo API Key（voice.apiKey 或 env MIMO_API_KEY）' }
  const o = opts || {}
  const text = stripForSpeech(o.text, o.maxChars || v.tts.maxChars)
  if (!text) return { ok: false, error: '没有可朗读的文本' }
  let body
  try { body = buildTtsRequest(v, Object.assign({}, o, { text })) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
  const format = String(body.audio.format || 'mp3')
  // 缓存按完整请求体哈希隔离：mode、voice、cloneRef、styleTag、情绪/强度、prompt、音色描述任一不同都不会误命中旧音频。
  const bodyKey = createHash('sha256').update(JSON.stringify(body)).digest('hex')
  const key = cacheKey(body.model, bodyKey, String(o.style == null ? v.tts.styleTag : o.style) + '|' + String(o.emotion || ''), text, format)
  const hit = cache.get(key)
  if (hit) { cache.delete(key); cache.set(key, hit); return Object.assign({}, hit, { cached: true }) }
  const started = Date.now()
  const json = await postJson(v.baseUrl + '/chat/completions', authHeaders(v), body, v.timeoutMs, o.signal, v.keyKind)
  const parsed = parseTtsResponse(json)
  const out = { ok: true, audio: parsed.audio, mime: MIME_BY_FORMAT[format] || 'audio/mpeg', model: body.model, ms: Date.now() - started, cached: false, text }
  cache.set(key, out)
  const cacheMax = Math.max(1, Math.min(1024, Number(v.tts.cacheSize) || 64))
  while (cache.size > cacheMax) cache.delete(cache.keys().next().value)
  return out
}

/** 流式合成：向上游请求 SSE，每收到一个音频分块就回调 onChunk(base64Pcm16)。
 *  - 不缓存（流式本来就是为了低延迟，缓存反而阻止边收边播）。
 *  - signal 中止时立刻停止读取上游（浏览器端打断时由路由转进来）。
 *  - 上游若忽略 stream 直接回整段 JSON，兼容解析成单块，不假装流式。
 * @returns {Promise<{ok:boolean,chunks?:number,ms?:number,model?:string,error?:string}>}
 */
export async function streamSynthesize(cfg, opts) {
  const v = resolveVoice(cfg)
  if (!v.enabled) return { ok: false, error: '语音未开启（配置 · 语音 → 启用）' }
  if (!v.apiKey) return { ok: false, error: '缺少 MiMo API Key（voice.apiKey 或 env MIMO_API_KEY）' }
  const o = opts || {}
  const onChunk = typeof o.onChunk === 'function' ? o.onChunk : () => {}
  const text = stripForSpeech(o.text, o.maxChars || v.tts.maxChars)
  if (!text) return { ok: false, error: '没有可朗读的文本' }
  let body
  try { body = buildStreamTtsRequest(v, Object.assign({}, o, { text })) } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
  const requestedMode = String(o.mode || v.tts.mode || 'design')
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  if (o.signal) {
    if (o.signal.aborted) ac.abort()
    else o.signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => ac.abort(), v.timeoutMs)
  const started = Date.now()
  let chunks = 0
  try {
    const r = await fetch(v.baseUrl + '/chat/completions', {
      method: 'POST', headers: authHeaders(v), body: JSON.stringify(body), signal: ac.signal,
    })
    if (!r.ok) {
      const t = await r.text().catch(() => '')
      const err = new Error('MiMo HTTP ' + r.status + '：' + String(t).slice(0, 300) + authHint(r.status, v.keyKind))
      err.httpStatus = r.status
      err.httpBody = String(t).slice(0, 500)
      throw err
    }
    const ctype = String((r.headers && r.headers.get && r.headers.get('content-type')) || '')
    const reader = r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null
    if (!reader) {
      // 无流式读取能力（旧环境/stub）：退回整段 JSON
      const json = await r.json()
      const parsed = parseTtsResponse(json)
      onChunk(parsed.audio); chunks = 1
      return { ok: true, chunks, ms: Date.now() - started, model: body.model }
    }
    const dec = new TextDecoder()
    let carry = ''
    let rawAll = ''
    let sawSse = false
    let finished = false
    const isJsonOnly = () => ctype.indexOf('json') >= 0 && ctype.indexOf('event-stream') < 0
    const consumeLine = (rawLine) => {
      const line = String(rawLine).trim()
      if (!line || line.indexOf('data:') !== 0) return
      sawSse = true
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') { finished = true; return }
      const data = parseStreamDelta(payload)
      if (data) { chunks += 1; onChunk(data) }
    }
    while (!finished) {
      const step = await reader.read()
      if (step.done) break
      const piece = dec.decode(step.value, { stream: true })
      if (isJsonOnly()) {
        rawAll += piece
        continue
      }
      carry += piece
      const lines = carry.split('\n')
      carry = lines.pop()
      for (const rawLine of lines) { if (finished) break; consumeLine(rawLine) }
    }
    const tail = dec.decode()
    if (isJsonOnly()) rawAll += tail
    else carry += tail
    if (!finished && carry.trim()) {
      for (const rawLine of carry.split(/\r?\n/)) { if (finished) break; consumeLine(rawLine) }
    }
    if (!sawSse && rawAll.trim()) {
      const json = JSON.parse(rawAll)
      const parsed = parseTtsResponse(json)
      chunks += 1
      onChunk(parsed.audio)
    }
    if (!chunks) throw new Error('上游流式响应没有返回任何音频分块')
    return { ok: true, chunks, ms: Date.now() - started, model: body.model, mode: requestedMode }
  } catch (e) {
    if ((e && e.name === 'AbortError') || (o.signal && o.signal.aborted)) {
      return { ok: false, aborted: true, error: 'MiMo 流式请求被取消或超时（' + Math.round(v.timeoutMs / 1000) + 's）' }
    }
    // 兼容降级：若上游明确拒绝自定义音色的流式请求（模型/格式/stream 不支持），
    // 不静默伪装成功——改用预置女声重试一次，并在结果里如实标注 fallbackFrom/fallbackReason。
    const msg = String((e && e.message) || e)
    const looksUnsupported = e && (e.httpStatus === 400 || e.httpStatus === 422) && /stream|voicedesign|voiceclone|model|format|unsupported|not support/i.test(msg + ' ' + String(e.httpBody || ''))
    if (looksUnsupported && requestedMode !== 'preset' && !(o.signal && o.signal.aborted)) {
      try {
        const presetBody = buildStreamTtsRequest(v, Object.assign({}, o, { text, mode: 'preset', emotion: o.emotion, intensity: o.intensity }))
        const r2 = await fetch(v.baseUrl + '/chat/completions', { method: 'POST', headers: authHeaders(v), body: JSON.stringify(presetBody), signal: ac.signal })
        if (r2.ok) {
          const ctype2 = String((r2.headers && r2.headers.get && r2.headers.get('content-type')) || '')
          const reader2 = r2.body && typeof r2.body.getReader === 'function' ? r2.body.getReader() : null
          if (!reader2) {
            const json2 = await r2.json(); const parsed2 = parseTtsResponse(json2); onChunk(parsed2.audio); chunks = 1
          } else {
            const dec2 = new TextDecoder(); let carry2 = ''; let rawAll2 = ''; let sawSse2 = false; let finished2 = false
            const consumeLine2 = (rawLine2) => {
              const line2 = String(rawLine2).trim()
              if (!line2 || line2.indexOf('data:') !== 0) return
              sawSse2 = true
              const payload2 = line2.slice(5).trim()
              if (payload2 === '[DONE]') { finished2 = true; return }
              const data2 = parseStreamDelta(payload2)
              if (data2) { chunks += 1; onChunk(data2) }
            }
            while (!finished2) {
              const step2 = await reader2.read(); if (step2.done) break
              const piece2 = dec2.decode(step2.value, { stream: true })
              if (ctype2.indexOf('json') >= 0 && ctype2.indexOf('event-stream') < 0) { rawAll2 += piece2; continue }
              carry2 += piece2; const lines2 = carry2.split('\n'); carry2 = lines2.pop()
              for (const rawLine2 of lines2) { if (finished2) break; consumeLine2(rawLine2) }
            }
            const tail2 = dec2.decode()
            if (ctype2.indexOf('json') >= 0 && ctype2.indexOf('event-stream') < 0) rawAll2 += tail2
            else carry2 += tail2
            if (!finished2 && carry2.trim()) { for (const rawLine2 of carry2.split(/\r?\n/)) { if (finished2) break; consumeLine2(rawLine2) } }
            if (!sawSse2 && rawAll2.trim()) { const json2 = JSON.parse(rawAll2); const parsed2 = parseTtsResponse(json2); chunks += 1; onChunk(parsed2.audio) }
          }
          if (chunks) return { ok: true, chunks, ms: Date.now() - started, model: presetBody.model, mode: 'preset', fallbackFrom: requestedMode, fallbackReason: msg.slice(0, 200) }
        }
      } catch (e2) {
        if ((e2 && e2.name === 'AbortError') || (o.signal && o.signal.aborted)) {
          return { ok: false, aborted: true, error: 'MiMo 流式请求被取消或超时（' + Math.round(v.timeoutMs / 1000) + 's）' }
        }
        /* 回退也失败时返回原始错误 */
      }
    }
    return { ok: false, error: msg }
  } finally {
    clearTimeout(timer)
    if (o.signal) o.signal.removeEventListener('abort', onAbort)
  }
}

/** 识别一段音频：audioBuf 是 wav/mp3 字节。 */
export async function transcribe(cfg, opts) {
  const v = resolveVoice(cfg)
  if (!v.enabled) return { ok: false, error: '语音未开启（配置 · 语音 → 启用）' }
  if (!v.apiKey) return { ok: false, error: '缺少 MiMo API Key（voice.apiKey 或 env MIMO_API_KEY）' }
  const o = opts || {}
  const buf = o.audio
  if (!buf || !buf.length) return { ok: false, error: '音频为空' }
  if (buf.length > v.asr.maxBytes) return { ok: false, error: '音频过大（' + buf.length + ' 字节，上限 ' + v.asr.maxBytes + '）' }
  const body = buildAsrRequest(v, { base64: Buffer.from(buf).toString('base64'), mime: o.mime, language: o.language })
  const started = Date.now()
  const json = await postJson(v.baseUrl + '/chat/completions', authHeaders(v), body, v.timeoutMs, o.signal, v.keyKind)
  const parsed = parseAsrResponse(json)
  return { ok: true, text: parsed.text, model: body.model, ms: Date.now() - started }
}
