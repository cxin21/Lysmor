/** 插件自有配置：单一事实源 + LLM 引用 DSH 模型（OpenAI 兼容代理）。
 *
 *  设计（m05232）：
 *  - 所有配置项集中在 ~/.dsh/lysmor-companion/config.json（插件自有文件，不改仓库 config.json）。
 *  - LLM 不再让用户填 api_key/base_url：鱼脑通过本插件的本地代理调用 DSH 已注册的 provider/model。
 *    代理路由 /__lysmor-companion/llm/v1/chat/completions 把 OpenAI 请求翻译成宿主 llm.stream()。
 *  - 「写入鱼脑」动作把 runtime/fish_runtime/llm_config.json 指向代理（首次写入前留 .lysmor-bak 备份）。
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { HER_VOICE_PROMPT, ASR_MODEL, TTS_MODELS, voiceStatus } from './voice.js'

// 可用 LYSMOR_COMPANION_DIR 重定向（线下用例隔离 state+config 用）；线上不设该 env，仍是 ~/.dsh/lysmor-companion。
export const CONFIG_DIR = String(process.env.LYSMOR_COMPANION_DIR || '').trim() || path.join(os.homedir(), '.dsh', 'lysmor-companion')
export const CONFIG_PATH = path.join(CONFIG_DIR, 'config.json')

export const DEFAULTS = {
  // 2026-12-17 M4-5：配置 schema v4（§3.9）。旧字段保留一版标 deprecated，新字段补默认。
  schemaVersion: 4,
  model: {
    mode: 'dsh',            // dsh = 引用 DSH 模型（默认）；custom = 自带 OpenAI 兼容端点
    provider: '',           // DSH provider id
    model: '',              // DSH model id
    maxTokens: 320,         // 与鱼脑 FISH_LLM_MAX_TOKENS 默认一致
    temperature: 0.9,
    topP: 0.95,
    timeoutMs: 120000,
    custom: { baseUrl: '', apiKey: '', model: '' },
  },
  bridge: {
    port: 8791,             // 鱼脑 standalone_webchat 端口
    token: '',              // 可选：FISH_API_TOKEN
    fishRuntimeDir: 'D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime',
    autoApply: true,        // 保存模型配置时自动写入鱼脑 llm_config.json
  },
  panels: { life: 8005, brain: 8006, house: 8007, gallery: 8002, hub: 8009 },
  proactive: { pollMs: 6000, notify: true },
  // M1-3 §7.1 回滚开关：gate.enabled=false → /voice/say 409（客户端回退旧输入框提交）；
  // interrupt.bargeCancels=true → /interrupt 未显式给 cancel 时仍 cancel W（旧 barge 行为）。
  // M3-4：闸门模型分类层与默认路由（§5.3 / §3.9）。
  gate: { enabled: true, modelEnabled: true, modelBudgetMs: 250, minConfidence: 0.6, defaultRoute: 'work', reorderWindowMs: 300 },
  // 2026-12-18 WP-A §4.3 / §6.2：说话对象判定（addressee）配置块；默认 fail-open（enabled=true, defaultTarget='her'）。
  addressee: {
    enabled: true,
    semanticEnabled: true,
    modelBudgetMs: 600,
    minConfidence: 0.65,
    defaultTarget: 'her',
    wakeWords: ['小满', '小满同学', 'Lysmor'],
    speaker: { enabled: true, matchThreshold: 0.7, rejectThreshold: 0.45, probeTimeoutMs: 600, provider: 'none', serviceUrl: '', serviceToken: '', serviceTimeoutMs: 800, diarizeTimeoutMs: 1200, failCloseOnUnavailable: false },
    // M7 Stage 1：播放态 barge 说话人门（默认开启；无 provider 或关闭时与旧路径完全一致）。
    bargeGate: { enabled: true },
  },
  // M3-4：通话旁路线 T（§5.4 / §3.9）；默认关闭，关时走 O4 单线。
  talk: { enabled: false, carrier: 'probe', maxTokens: 160, firstAudioBudgetMs: 1200 },
  // 2026-12-18 通话可见分支（v4）：DSH 本地子代理 fork 分支做语义判听/语音表达/闲聊；
  // enabled 且宿主 subagents+fork provider 可用时生效，否则透明退回旧路径。旧分支不自动删除。
  callBranches: {
    enabled: true,
    provider: 'fork',
    reasoningEffort: 'off',
    listenerTimeoutMs: 12000,
    speakerTimeoutMs: 15000,
    talkTimeoutMs: 12000,
    meetingTimeoutMs: 10000,
    // 真实模型（deepseek-v4.1-flash 经 anthropic-messages 网关）的 reasoning 内容也计入 maxTokens；
    // 160/320 的旧上限会被 reasoning 吃满（stopReason=max-tokens、正文空/JSON 截断），分支必失败。
    // 512 仍远小于超时与宿主上限，给最终口语/JSON 留足输出空间。
    listenerMaxTokens: 512,
    speakerMaxTokens: 512,
    talkMaxTokens: 512,
    meetingMaxTokens: 512,
    listenerMinConfidence: 0.65,
    meetingMode: false,
    retryStaleOnce: true,
    fallbackSpeech: true,
    // v5：默认主路径本地渲染 speakable 直接入 TTS；branch 仅作可选回退。
    speechMode: 'local',
    speechMaxChars: 96,
    classifierEnabled: true,
    classifierBudgetMs: 800,
    classifierMaxTokens: 96,
  },
  // M3-4：进度静默 nudge（§5.5 / §3.9）；默认关闭，永不触发。
  progress: { nudgeEnabled: false, nudgeAfterMs: 20000, nudgeEveryMs: 30000 },
  // M4-1：W 线上下文装配（§5.6）。assemblerEnabled=false 回滚到旧 800/1500ms + stale 路径；
  // prefetchEnabled 控制 /voice/say|/voice/asr 的文本预取（失败静默，不阻塞说话）。
  context: { assemblerEnabled: true, prefetchEnabled: true },
  // M4-5 §3.9：三档打断等级；bargeCancels 为旧回滚开关（保留）。
  interrupt: { levels: ['L1', 'L2', 'L3'], bargeCancels: false },
  // M4-5 §3.9：记忆召回/写者策略（默认值，开关由调用方读取）。
  memory: { statusFilter: 'active', recallFormula: 'v2', writerStrict: true },
  // M4-5 §3.9：形象动作默认 NORMAL=2 与表情钩子开关。
  presence: { defaultPriority: 'normal', expressionHook: true },
  // M4-5 §3.9：观测打点/事件开关与采样率。
  obs: { timings: true, events: true, sampleRate: 1.0 },
  // M2-6 §7.1 回滚开关：客户端播放并发（1 = 串行 TTS，2 = 默认并发）；/voice/queue 下发。
  playback: { concurrency: 2 },
  // 唯一源暴露策略（docs/design-single-source-exposure-2026-12-19.md）：
  // 唯一源暴露策略默认安全档：registry 编译工具/规则 + strict 按作用域隐藏并拒绝；legacy 仅显式配置时回退。
  exposure: { mode: 'registry', scopeEnforcement: 'strict', audit: { enabled: true } },
  // Live2D 自由动作与主动表演（docs/design-live2d-free-motion-2026-12-19.md）；
  // 各能力默认关闭，按阶段验收后再开启（P7 灰度矩阵），关闭即回退旧行为。
  live2d: {
    clipMixer: { enabled: false },
    freeMotion: { enabled: false },
    director: { enabled: false, mode: 'hybrid', shadow: false, provider: '', model: '', timeoutMs: 800, maxTokens: 256, maxCallsPerTurn: 4 },
    lifeLayer: { enabled: false },
    contract: { enabled: false },
    inlineMarkers: { enabled: false },
    workshop: { enabled: false },
    rational: { l0: true },
  },
  // 出画后端（ComfyUI）。以前这些路径硬编码在 code/art/make_art.py 里的某台机器绝对路径上：
  // 换机/重装就永远画不出，且报的是一行异常栈。现在放这里，Python 侧读同一个文件的 art 段。
  // 语音面（小米 MiMo）：TTS + ASR 全走 API。默认关闭——没有 Key 时不发请求、不假装能说话。
  // 音色用 voicedesign 模型按文本描述生成（她是虚拟的，不该克隆真人音色）。
  voice: {
    enabled: false,
    provider: 'mimo',
    apiKey: '',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    // Key 类型决定接口地址：tp-/ttp-（Token Plan）与 sk-（按量付费）地址不通用。
    // 留空 baseUrl 时不猜——由 voice.js 的 effectiveBaseUrl 按 Key 前缀选择；显式填错会被自动纠正。
    tokenPlanCluster: 'cn',   // cn / sgp / ams
    tokenPlanBaseUrl: '',     // 显式覆盖 Token Plan 地址（留空 = 按集群取）
    timeoutMs: 60000,
    autoSpeak: true,
    // M2-6 §7.1 回滚开关：false = 关闭流式投机朗读（整轮静音，只在轮末朗读 final）。
    streamSpeak: true,
    // M7 Stage 2 H-4：每个 W 线 turn 实际送入 TTS 队列的朗读文本总预算（sanitizeForSpeech 后按 Unicode 码点计）；0 = 不限制；默认 800。
    speakMaxChars: 800,
    graceMs: 200,          // 流式首句投机窗口（毫秒）：窗口内出现工具调用则丢弃不入队
    splitMinFirst: 8,      // 首句最小字数（splitForSpeech.minFirst）
    splitMaxFirst: 60,     // 首句硬上限（splitForSpeech.maxFirst）
    splitRest: 32,         // 后续句目标长度（splitForSpeech.rest）
    tts: {
      mode: 'design',
      format: 'mp3',
      presetVoice: '冰糖',
      cloneRef: '',
      styleTag: '',
      stream: true,        // 语音对话走 mimo-v2.5-tts 流式（边收边播）
      streamVoice: '冰糖', // 流式用的预置音色
      streamStyle: '',     // 流式语气指令（留空 = 内置 HER_STYLE_PROMPT）
      maxChars: 400,
      concurrency: 2,      // 同一 lane 并发合成上限（§3.9）
      cacheSize: 64,       // TTS 缓存条目上限（§3.9）
      fallback: ['mimo', 'text'], // TTS 失败回退顺序（§3.9）
    },
    design: {
      prompt: '',
      lockPrompt: false,
    },
    asr: {
      language: 'zh',
      maxBytes: 10485760,
      // M4-5 §3.9：ASR 默认只出 final；preview 预览首句与重开窗口（毫秒）。
      mode: 'final',
      preview: false,
      previewMinMs: 400,
      reopenMs: 800,
      // 2026-12-18 语音体验：默认静音等待 800ms，降低说话结束到识别的空窗；可配置到 10000ms。
      silenceMs: 800,
      maxSegmentMs: 30000,
    },
  },
  art: {
    apiBase: 'http://127.0.0.1:8188',
    comfyRoot: '',            // ComfyUI 安装根（下面几项不填时从它推导）
    comfyMain: '',            // ComfyUI/main.py 显式路径（可选）
    comfyPy: '',              // ComfyUI 自带 python 路径（可选）
    comfyOut: '',             // --output-directory（可选）
    comfyIn: '',              // --input-directory（可选）
    extraModelPaths: '',      // --extra-model-paths-config 的 yaml（可选）
    checkpoint: '',           // 模型文件绝对路径（可选，填了会先校验）
    model: 'animagine-xl-4.0.safetensors',
  },
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

// M7 Stage 3：本地声纹 HTTP 侧车地址校验（仅 http/https、仅本机回环、拒绝内嵌 username/password 与 query/hash）。
// 本地声纹侧车只应监听本机（127.0.0.1 / localhost / ::1）；不接受远端地址或带查询串的 URL，避免 SSRF 与 token 经 URL 泄漏。
// 供 config 归一、/voice/status probeUrl 判定与 /voice/speaker/probe 代理共用，避免三处口径漂移。
export function isValidSpeakerServiceUrl(raw) {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (!s) return false
  let u
  try { u = new URL(s) } catch { return false }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  if (!u.hostname) return false
  if (u.search || u.hash) return false
  const host = String(u.hostname || '').toLowerCase()
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  return loopback
}

function merge(base, patch) {
  if (!isObj(patch)) return base
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base)
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

/** 按 key 的数值/布尔校验。
 *
 *  为什么需要：配置是「读-合并-写」链路，任何一次写入带进来的脏值（历史实例里 model.topP 曾被写成 384，
 *  值域应为 0..1）都会一直留在文件里，并被 writeFishLlmConfig 原样带进鱼脑 llm_config.json。
 *  合并逻辑本身是按 key 深合并（见 merge），这里补的是「落盘前按字段值域纠正」这一层，
 *  读取时也执行一次，历史上已经写坏的文件在下次读取即自愈。
 */
const NUM_RANGES = {
  'model.maxTokens': [1, 200000, true],
  'model.temperature': [0, 2, false],
  'model.topP': [0, 1, false],
  'model.timeoutMs': [1000, 600000, true],
  'bridge.port': [1, 65535, true],
  'panels.life': [1, 65535, true],
  'panels.brain': [1, 65535, true],
  'panels.house': [1, 65535, true],
  'panels.gallery': [1, 65535, true],
  'panels.hub': [1, 65535, true],
  'proactive.pollMs': [500, 600000, true],
  'voice.timeoutMs': [3000, 300000, true],
  'voice.tts.maxChars': [20, 2000, true],
  'voice.speakMaxChars': [0, 20000, true],
  'voice.graceMs': [0, 5000, true],
  'voice.splitMinFirst': [2, 30, true],
  'voice.splitMaxFirst': [20, 200, true],
  'voice.splitRest': [8, 120, true],
  'voice.tts.concurrency': [1, 4, true],
  'voice.tts.cacheSize': [1, 4096, true],
  'voice.asr.previewMinMs': [0, 10000, true],
  'voice.asr.reopenMs': [0, 30000, true],
  'voice.asr.silenceMs': [300, 10000, true],
  'voice.asr.maxSegmentMs': [3000, 120000, true],
  'obs.sampleRate': [0, 1, false],
  'playback.concurrency': [1, 4, true],
  'voice.asr.maxBytes': [1024, 10485760, true],
  'gate.modelBudgetMs': [10, 2000, true],
  'gate.minConfidence': [0, 1, false],
  'addressee.modelBudgetMs': [20, 1000, true],
  'addressee.minConfidence': [0, 1, false],
  'addressee.speaker.matchThreshold': [0, 1, false],
  'addressee.speaker.rejectThreshold': [0, 1, false],
  'addressee.speaker.probeTimeoutMs': [10, 1000, true],
  'addressee.speaker.diarizeTimeoutMs': [200, 5000, true],
  'talk.maxTokens': [16, 1000, true],
  'talk.firstAudioBudgetMs': [200, 10000, true],
  'callBranches.listenerTimeoutMs': [200, 30000, true],
  'callBranches.speakerTimeoutMs': [200, 30000, true],
  'callBranches.talkTimeoutMs': [200, 30000, true],
  'callBranches.meetingTimeoutMs': [200, 30000, true],
  'callBranches.listenerMaxTokens': [32, 1000, true],
  'callBranches.speakerMaxTokens': [32, 1000, true],
  'callBranches.talkMaxTokens': [16, 1000, true],
  'callBranches.meetingMaxTokens': [32, 1000, true],
  'callBranches.listenerMinConfidence': [0, 1, false],
  'callBranches.speechMaxChars': [24, 400, true],
  'callBranches.classifierBudgetMs': [120, 3000, true],
  'callBranches.classifierMaxTokens': [32, 400, true],
  'progress.nudgeAfterMs': [1000, 600000, true],
  'progress.nudgeEveryMs': [1000, 600000, true],
}
const BOOL_PATHS = ['bridge.autoApply', 'proactive.notify', 'voice.enabled', 'voice.autoSpeak', 'voice.streamSpeak', 'voice.design.lockPrompt', 'voice.tts.stream', 'voice.asr.preview', 'memory.writerStrict', 'presence.expressionHook', 'obs.timings', 'obs.events', 'gate.enabled', 'gate.modelEnabled', 'talk.enabled', 'progress.nudgeEnabled', 'context.assemblerEnabled', 'context.prefetchEnabled', 'interrupt.bargeCancels', 'addressee.enabled', 'addressee.semanticEnabled', 'addressee.speaker.enabled', 'addressee.speaker.failCloseOnUnavailable', 'addressee.bargeGate.enabled', 'callBranches.enabled', 'callBranches.meetingMode', 'callBranches.retryStaleOnce', 'callBranches.fallbackSpeech', 'callBranches.classifierEnabled']
const DEFAULT_ROUTES = ['work', 'talk', 'note', 'newtask']
const ADDRESSEE_DEFAULT_WAKE_WORDS = ['小满', '小满同学', 'Lysmor']
const ADDRESSEE_DEFAULT_SPEAKER = { enabled: true, matchThreshold: 0.7, rejectThreshold: 0.45, probeTimeoutMs: 600, provider: 'none', serviceUrl: '', serviceToken: '', serviceTimeoutMs: 800, diarizeTimeoutMs: 1200, failCloseOnUnavailable: false }
const ADDRESSEE_DEFAULT_BARGE_GATE = { enabled: true }
const ADDRESSEE_WAKE_MAX_ITEMS = 16
const ADDRESSEE_WAKE_MAX_CHARS = 32

function pickPath(root, dotted) {
  const parts = String(dotted).split('.')
  let cur = root
  for (const k of parts) { if (!isObj(cur)) return undefined; cur = cur[k] }
  return cur
}

function putPath(root, dotted, value) {
  const parts = String(dotted).split('.')
  let cur = root
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isObj(cur[parts[i]])) return
    cur = cur[parts[i]]
  }
  cur[parts[parts.length - 1]] = value
}

function defaultAddressee() {
  return {
    enabled: DEFAULTS.addressee.enabled,
    semanticEnabled: DEFAULTS.addressee.semanticEnabled,
    modelBudgetMs: DEFAULTS.addressee.modelBudgetMs,
    minConfidence: DEFAULTS.addressee.minConfidence,
    defaultTarget: DEFAULTS.addressee.defaultTarget,
    wakeWords: ADDRESSEE_DEFAULT_WAKE_WORDS.slice(),
    speaker: Object.assign({}, ADDRESSEE_DEFAULT_SPEAKER),
    bargeGate: Object.assign({}, ADDRESSEE_DEFAULT_BARGE_GATE),
  }
}

// wakeWords 清洗：仅 trim 后非空字符串；去重；每项 ≤32 字符、最多 16 项；结果为空/非数组 → null（由调用方回落默认）。
function cleanWakeWords(raw) {
  if (!Array.isArray(raw)) return null
  const out = []
  const seen = new Set()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    let s = item.trim()
    if (!s) continue
    const chars = Array.from(s)
    if (chars.length > ADDRESSEE_WAKE_MAX_CHARS) s = chars.slice(0, ADDRESSEE_WAKE_MAX_CHARS).join('')
    if (seen.has(s)) continue
    seen.add(s)
    out.push(s)
    if (out.length >= ADDRESSEE_WAKE_MAX_ITEMS) break
  }
  return out.length > 0 ? out : null
}

// addressee 块补齐与专属归一（数值/布尔已由 NUM_RANGES/BOOL_PATHS 处理；这里处理缺省、defaultTarget、wakeWords 与阈值不变量）。
function normalizeAddressee(out, fixes) {
  const raw = out.addressee
  if (raw === undefined) { out.addressee = defaultAddressee(); return }
  if (!isObj(raw)) {
    const next = defaultAddressee()
    out.addressee = next
    fixes.push({ key: 'addressee', from: raw, to: JSON.parse(JSON.stringify(next)) })
    return
  }
  const a = raw
  if (a.enabled === undefined) a.enabled = DEFAULTS.addressee.enabled
  if (a.semanticEnabled === undefined) a.semanticEnabled = DEFAULTS.addressee.semanticEnabled
  if (a.modelBudgetMs === undefined) a.modelBudgetMs = DEFAULTS.addressee.modelBudgetMs
  if (a.minConfidence === undefined) a.minConfidence = DEFAULTS.addressee.minConfidence
  if (a.defaultTarget === undefined) {
    a.defaultTarget = 'her'
  } else if (a.defaultTarget !== 'her' && a.defaultTarget !== 'other') {
    const from = a.defaultTarget
    a.defaultTarget = 'her'
    fixes.push({ key: 'addressee.defaultTarget', from, to: 'her' })
  }
  if (a.wakeWords === undefined) {
    a.wakeWords = ADDRESSEE_DEFAULT_WAKE_WORDS.slice()
  } else {
    const from = a.wakeWords
    const cleaned = cleanWakeWords(from)
    const next = cleaned || ADDRESSEE_DEFAULT_WAKE_WORDS.slice()
    if (JSON.stringify(next) !== JSON.stringify(from)) {
      a.wakeWords = next
      fixes.push({ key: 'addressee.wakeWords', from, to: next.slice() })
    }
  }
  if (a.speaker === undefined) {
    a.speaker = Object.assign({}, ADDRESSEE_DEFAULT_SPEAKER)
  } else if (!isObj(a.speaker)) {
    const from = a.speaker
    a.speaker = Object.assign({}, ADDRESSEE_DEFAULT_SPEAKER)
    fixes.push({ key: 'addressee.speaker', from, to: Object.assign({}, a.speaker) })
  } else {
    const sp = a.speaker
    if (sp.enabled === undefined) sp.enabled = ADDRESSEE_DEFAULT_SPEAKER.enabled
    if (sp.matchThreshold === undefined) sp.matchThreshold = ADDRESSEE_DEFAULT_SPEAKER.matchThreshold
    if (sp.rejectThreshold === undefined) sp.rejectThreshold = ADDRESSEE_DEFAULT_SPEAKER.rejectThreshold
    if (sp.probeTimeoutMs === undefined) sp.probeTimeoutMs = ADDRESSEE_DEFAULT_SPEAKER.probeTimeoutMs
    // M7 Stage 3：本地声纹 provider 配置归一（provider 仅 none|http；serviceUrl 仅合法 http(s) 无凭据 URL；serviceTimeoutMs 100..5000 整数，非法回落 800）。
    if (sp.provider === undefined) {
      sp.provider = ADDRESSEE_DEFAULT_SPEAKER.provider
    } else if (sp.provider !== 'none' && sp.provider !== 'http') {
      const from = sp.provider
      sp.provider = 'none'
      // fixes 回执可能进入 HTTP 响应/日志：不得原样回显对象/敏感内容（S3-05）。
      const safeFrom = typeof from === 'string' ? from.slice(0, 32) : (from === null ? 'null' : (typeof from === 'object' ? (Array.isArray(from) ? '[array]' : '[object]') : typeof from))
      fixes.push({ key: 'addressee.speaker.provider', from: safeFrom, to: 'none' })
    }
    if (sp.serviceUrl === undefined) {
      sp.serviceUrl = ADDRESSEE_DEFAULT_SPEAKER.serviceUrl
    } else {
      const from = sp.serviceUrl
      let next = ''
      if (typeof from === 'string') {
        const t = from.trim()
        if (isValidSpeakerServiceUrl(t)) next = t
      }
      if (next !== from) {
        sp.serviceUrl = next
        // 被拒绝的 URL 可能内嵌 user:pass 或敏感查询串：fixes 只给脱敏占位，不回显原文（S3-05）。
        fixes.push({ key: 'addressee.speaker.serviceUrl', from: '[redacted]', to: next })
      }
    }
    if (sp.serviceToken === undefined) {
      sp.serviceToken = ADDRESSEE_DEFAULT_SPEAKER.serviceToken
    } else if (typeof sp.serviceToken !== 'string') {
      const from = sp.serviceToken
      sp.serviceToken = ''
      fixes.push({ key: 'addressee.speaker.serviceToken', from: '[redacted]', to: '' })
    }
    if (sp.serviceTimeoutMs === undefined) {
      sp.serviceTimeoutMs = ADDRESSEE_DEFAULT_SPEAKER.serviceTimeoutMs
    } else {
      const from = sp.serviceTimeoutMs
      let n = NaN
      if (typeof from === 'number') n = from
      else if (typeof from === 'string' && from.trim() !== '' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(from.trim())) n = Number(from.trim())
      if (!Number.isFinite(n)) n = ADDRESSEE_DEFAULT_SPEAKER.serviceTimeoutMs
      else {
        n = Math.round(n)
        n = Math.min(5000, Math.max(100, n))
      }
      if (n !== from) {
        sp.serviceTimeoutMs = n
        const safeFrom = typeof from === 'number' ? from : (typeof from === 'string' ? from.slice(0, 16) : (from === null ? 'null' : (typeof from === 'object' ? (Array.isArray(from) ? '[array]' : '[object]') : typeof from)))
        fixes.push({ key: 'addressee.speaker.serviceTimeoutMs', from: safeFrom, to: n })
      }
    }
    if (!(sp.matchThreshold > sp.rejectThreshold)) {
      const fromMatch = sp.matchThreshold
      const fromReject = sp.rejectThreshold
      sp.matchThreshold = ADDRESSEE_DEFAULT_SPEAKER.matchThreshold
      sp.rejectThreshold = ADDRESSEE_DEFAULT_SPEAKER.rejectThreshold
      fixes.push({ key: 'addressee.speaker.matchThreshold', from: fromMatch, to: sp.matchThreshold })
      fixes.push({ key: 'addressee.speaker.rejectThreshold', from: fromReject, to: sp.rejectThreshold })
    }
  }
  if (a.bargeGate === undefined) {
    a.bargeGate = Object.assign({}, ADDRESSEE_DEFAULT_BARGE_GATE)
  } else if (!isObj(a.bargeGate)) {
    const from = a.bargeGate
    a.bargeGate = Object.assign({}, ADDRESSEE_DEFAULT_BARGE_GATE)
    fixes.push({ key: 'addressee.bargeGate', from, to: Object.assign({}, a.bargeGate) })
  } else {
    const bg = a.bargeGate
    if (bg.enabled === undefined) bg.enabled = ADDRESSEE_DEFAULT_BARGE_GATE.enabled
  }
}

/** 返回 { config, fixes }：fixes 记录被纠正的字段（key/from/to），用于向 UI 说明「你的输入被值域纠正」。 */
export function normalizeConfig(cfg) {
  const out = JSON.parse(JSON.stringify(isObj(cfg) ? cfg : {}))
  const fixes = []
  for (const [dotted, spec] of Object.entries(NUM_RANGES)) {
    // L1：voice.speakMaxChars 单独严格归一，禁止 Number(false)=0 / Number(true)=1 把布尔脏值变成关闭/打开上限。
    if (dotted === 'voice.speakMaxChars') continue
    const [min, max, int] = spec
    const raw = pickPath(out, dotted)
    if (raw === undefined) continue
    let n = Number(raw)
    if (!Number.isFinite(n)) {
      // 非数值（如面板端口写成 'abc'）回落到该字段的默认值，而不是夹到 min：
      // 夹到 min 会把面板端口变成 1（特权端口）这种「看起来合法但完全错」的值。
      const dflt = pickPath(DEFAULTS, dotted)
      n = typeof dflt === 'number' ? dflt : (int ? Math.round(min) : min)
    }
    if (int) n = Math.round(n)
    n = Math.min(max, Math.max(min, n))
    if (n !== raw) { putPath(out, dotted, n); fixes.push({ key: dotted, from: raw, to: n }) }
  }
  // M7 Stage 2 L1：voice.speakMaxChars 仅接受有限数字或纯数字字符串（trim 后），布尔/对象/数组/空白/非数字字符串一律回落默认 800；
  // 数字仍沿用值域夹取/取整规则（负数夹 0、>20000 夹 20000、小数四舍五入），0 = 不限制。
  {
    const raw = pickPath(out, 'voice.speakMaxChars')
    if (raw !== undefined) {
      let n = NaN
      if (typeof raw === 'number') n = raw
      else if (typeof raw === 'string' && raw.trim() !== '' && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw.trim())) n = Number(raw.trim())
      if (!Number.isFinite(n)) n = 800
      else {
        n = Math.round(n)
        n = Math.min(20000, Math.max(0, n))
      }
      if (n !== raw) { putPath(out, 'voice.speakMaxChars', n); fixes.push({ key: 'voice.speakMaxChars', from: raw, to: n }) }
    }
  }
  // M6-1 L-2：gate.reorderWindowMs 严格归一：仅有限数字/非空数字字符串且在 [0,2000] 内才接受（取整毫秒）；
  // 负数/布尔/空白串/非数字/超界一律回落默认 300（不做夹取、不让 Number('   ')=0 意外关窗）。
  {
    const raw = pickPath(out, 'gate.reorderWindowMs')
    if (raw !== undefined) {
      let n = NaN
      if (typeof raw === 'number') n = raw
      else if (typeof raw === 'string' && raw.trim() !== '') n = Number(raw.trim())
      const ok = Number.isFinite(n) && n >= 0 && n <= 2000
      const next = ok ? Math.round(n) : 300
      if (next !== raw) { putPath(out, 'gate.reorderWindowMs', next); fixes.push({ key: 'gate.reorderWindowMs', from: raw, to: next }) }
    }
  }
  for (const dotted of BOOL_PATHS) {
    const raw = pickPath(out, dotted)
    if (raw === undefined || typeof raw === 'boolean') continue
    const b = !(raw === 'false' || raw === '0' || raw === 0 || raw === '')
    putPath(out, dotted, b)
    fixes.push({ key: dotted, from: raw, to: b })
  }
  // gate.defaultRoute 非法值归一 'work'（模型输出 stop/backchannel 或配置脏值都不得漏进路由）。
  const rawRoute = pickPath(out, 'gate.defaultRoute')
  if (rawRoute !== undefined && DEFAULT_ROUTES.indexOf(rawRoute) < 0) {
    putPath(out, 'gate.defaultRoute', 'work')
    fixes.push({ key: 'gate.defaultRoute', from: rawRoute, to: 'work' })
  }
  normalizeAddressee(out, fixes)
  normalizeCallBranches(out, fixes)
  return { config: out, fixes }
}

/** callBranches 补齐与专属归一：缺省字段补默认，provider 只允许 fork/spawn 且默认为 fork。 */
function normalizeCallBranches(out, fixes) {
  const defaults = DEFAULTS.callBranches
  const raw = out.callBranches
  if (raw === undefined) return
  if (!isObj(raw)) {
    out.callBranches = JSON.parse(JSON.stringify(defaults))
    fixes.push({ key: 'callBranches', from: raw, to: JSON.parse(JSON.stringify(defaults)) })
    return
  }
  const cb = raw
  for (const key of Object.keys(defaults)) {
    if (cb[key] === undefined) cb[key] = JSON.parse(JSON.stringify(defaults[key]))
  }
  if (cb.provider !== 'fork') {
    const from = cb.provider
    cb.provider = 'fork'
    fixes.push({ key: 'callBranches.provider', from, to: 'fork' })
  }
  const efforts = ['off', 'low', 'medium', 'high', 'inherit']
  if (typeof cb.reasoningEffort !== 'string' || efforts.indexOf(cb.reasoningEffort) < 0) {
    const from = cb.reasoningEffort
    cb.reasoningEffort = defaults.reasoningEffort
    fixes.push({ key: 'callBranches.reasoningEffort', from, to: cb.reasoningEffort })
  }
  if (cb.speechMode !== 'local' && cb.speechMode !== 'branch') {
    const from = cb.speechMode
    cb.speechMode = defaults.speechMode
    fixes.push({ key: 'callBranches.speechMode', from, to: cb.speechMode })
  }
}

/** 纯函数配置迁移（M4-5 §3.9 / §7.3）：
 *  - 无 schemaVersion 或 <4：合并 DEFAULTS + raw，保留旧字段与未知键一版，新字段补默认，schemaVersion=4；
 *  - 已有 schemaVersion>=4：视为已迁移（不再改写版本号），仍按 DEFAULTS 补齐缺失段并归一值域；
 *  - 不读写磁盘、不修改入参，返回 { config, migrated, fromVersion }。
 */
export function migrateConfig(raw) {
  const src = isObj(raw) ? raw : {}
  const rawVersion = src.schemaVersion
  let fromVersion = 0
  if (typeof rawVersion === 'number' && Number.isFinite(rawVersion)) fromVersion = rawVersion
  else if (rawVersion != null && String(rawVersion).trim() !== '' && Number.isFinite(Number(rawVersion))) fromVersion = Number(rawVersion)
  const migrated = !(fromVersion >= 4)
  // JSON 克隆 DEFAULTS，避免归一化/调用方修改污染默认值（尤其数组字段）。
  const base = JSON.parse(JSON.stringify(DEFAULTS))
  const merged = merge(base, src)
  if (migrated) merged.schemaVersion = DEFAULTS.schemaVersion
  const { config } = normalizeConfig(merged)
  return { config, migrated, fromVersion }
}

/** Strict read: never falls back to DEFAULTS. Used by save (fail-closed) and diagnostics. */
export function readConfigStrict() {
  let raw
  try { raw = fs.readFileSync(CONFIG_PATH, 'utf8') }
  catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, missing: true, value: null, path: CONFIG_PATH }
    return { ok: false, stage: 'read', path: CONFIG_PATH, error: String((e && e.message) || e) }
  }
  try {
    const v = raw.replace(/^\uFEFF/, '')
    const parsed = JSON.parse(v)
    if (!isObj(parsed)) return { ok: false, stage: 'parse', path: CONFIG_PATH, error: 'config root is not an object', raw }
    return { ok: true, missing: false, value: parsed, raw, path: CONFIG_PATH }
  } catch (e) {
    return { ok: false, stage: 'parse', path: CONFIG_PATH, error: String((e && e.message) || e), bytes: raw.length, raw }
  }
}

let CONFIG_FAULT = null

/** 解析失败时尽量保留损坏文件副本（不覆盖可用配置、不因备份失败抛错）。 */
function backupCorruptConfig(strict) {
  const bak = CONFIG_PATH + '.corrupt.bak'
  try {
    const raw = typeof strict.raw === 'string' ? strict.raw : fs.readFileSync(CONFIG_PATH, 'utf8')
    fs.writeFileSync(bak, raw, { mode: 0o600 })
    return { ok: true, path: bak }
  } catch (e) {
    return { ok: false, path: bak, error: String((e && e.message) || e) }
  }
}

/** Runtime read: degraded config is usable (DEFAULTS) but the fault stays visible until repaired. */
export function loadConfig() {
  const strict = readConfigStrict()
  if (!strict.ok) {
    if (strict.stage === 'parse') {
      const backup = backupCorruptConfig(strict)
      CONFIG_FAULT = Object.assign({}, strict, { corruptBackup: backup.ok ? backup.path : null, corruptBackupError: backup.ok ? undefined : backup.error })
    } else {
      CONFIG_FAULT = strict
    }
    return normalizeConfig(JSON.parse(JSON.stringify(DEFAULTS))).config
  }
  if (strict.missing) {
    CONFIG_FAULT = null
    return normalizeConfig(JSON.parse(JSON.stringify(DEFAULTS))).config
  }
  const mig = migrateConfig(strict.value)
  if (!mig.migrated) {
    CONFIG_FAULT = null
    return mig.config
  }
  // 旧版本：先备份原文件（逐字节），备份失败绝不覆盖原文件；只返回内存迁移结果并留 fault。
  const bakPath = CONFIG_PATH + '.bak'
  let rawText = typeof strict.raw === 'string' ? strict.raw : null
  if (rawText === null) { try { rawText = fs.readFileSync(CONFIG_PATH, 'utf8') } catch { rawText = null } }
  if (rawText === null) {
    CONFIG_FAULT = { ok: false, stage: 'migrate-backup', path: CONFIG_PATH, backupPath: bakPath, fromVersion: mig.fromVersion, error: 'original config unreadable for backup', warning: '配置迁移备份失败；未覆盖原文件，使用内存迁移结果' }
    return mig.config
  }
  try {
    fs.writeFileSync(bakPath, rawText, { mode: 0o600 })
  } catch (e) {
    CONFIG_FAULT = { ok: false, stage: 'migrate-backup', path: CONFIG_PATH, backupPath: bakPath, fromVersion: mig.fromVersion, error: String((e && e.message) || e), warning: '配置迁移备份失败；未覆盖原文件，使用内存迁移结果' }
    return mig.config
  }
  // 写回：tmp + fsync + rename（重试短暂锁冲突）；失败只留 fault，不抛错。
  const text = JSON.stringify(mig.config, null, 2)
  const tmp = CONFIG_PATH + '.tmp-' + process.pid
  let renamed = false
  let lastErr = null
  for (let i = 0; i < 3; i++) {
    try {
      fs.writeFileSync(tmp, text, { mode: 0o600 })
      try { const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch {}
      fs.renameSync(tmp, CONFIG_PATH)
      renamed = true
      break
    } catch (e) {
      lastErr = e
      const code = e && e.code
      if (code !== 'EACCES' && code !== 'EBUSY' && code !== 'EPERM') break
      sleepSync(50)
    }
  }
  if (!renamed) {
    try { if (fs.existsSync(tmp) && fs.statSync(tmp).isFile()) fs.rmSync(tmp, { force: true }) } catch {}
    CONFIG_FAULT = { ok: false, stage: 'migrate-write', path: CONFIG_PATH, backupPath: bakPath, fromVersion: mig.fromVersion, error: String((lastErr && lastErr.message) || 'write-back failed'), warning: '配置迁移写回失败；使用内存迁移结果，原配置未覆盖' }
    return mig.config
  }
  let readback = null
  try { readback = fs.readFileSync(CONFIG_PATH, 'utf8') } catch { readback = null }
  if (readback !== text) {
    try { fs.writeFileSync(CONFIG_PATH, rawText, { mode: 0o600 }) } catch {}
    CONFIG_FAULT = { ok: false, stage: 'migrate-readback', path: CONFIG_PATH, backupPath: bakPath, fromVersion: mig.fromVersion, error: 'readback mismatch', warning: '配置迁移回读不一致；已尝试恢复原文件，使用内存迁移结果' }
    return mig.config
  }
  CONFIG_FAULT = null
  return mig.config
}

export function configFault() { return CONFIG_FAULT }

function sleepSync(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(20, ms)) } catch { break }
  }
}

function withConfigLock(fn) {
  const lock = CONFIG_PATH + '.lock'
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  let fd = null
  for (let i = 0; i < 60; i++) {
    try { fd = fs.openSync(lock, 'wx'); break }
    catch (e) {
      if (!e || e.code !== 'EEXIST') throw e
      try { const st = fs.statSync(lock); if (Date.now() - st.mtimeMs > 10000) { fs.rmSync(lock, { force: true }); continue } } catch {}
      sleepSync(25)
    }
  }
  if (fd === null) return { ok: false, code: 'lock-timeout', path: lock, config: loadConfig(), fixes: [] }
  try { return fn() } finally { try { fs.closeSync(fd) } catch {} try { fs.rmSync(lock, { force: true }) } catch {} }
}

/** Save: fail-closed. Parse error => refuse (never overwrite); else lock -> reread -> merge -> tmp+fsync -> rename -> readback -> .bak. */
export function saveConfig(patch) {
  return withConfigLock(() => {
    const strict = readConfigStrict()
    if (!strict.ok) {
      CONFIG_FAULT = strict
      return { ok: false, code: 'config-corrupt', stage: strict.stage, path: strict.path, error: strict.error, config: loadConfig(), fixes: [] }
    }
    const base = strict.missing ? JSON.parse(JSON.stringify(DEFAULTS)) : merge(DEFAULTS, strict.value)
    const merged = merge(base, patch)
    const { config: next, fixes } = normalizeConfig(merged)
    next.schemaVersion = DEFAULTS.schemaVersion
    const text = JSON.stringify(next, null, 2)
    let old = null
    if (!strict.missing) { try { old = fs.readFileSync(CONFIG_PATH, 'utf8') } catch { old = null } }
    if (old !== null) {
      try { fs.writeFileSync(CONFIG_PATH + '.bak', old, { mode: 0o600 }) } catch {}
    }
    const tmp = CONFIG_PATH + '.tmp-' + process.pid
    let renamed = false
    for (let i = 0; i < 3; i++) {
      try {
        fs.writeFileSync(tmp, text, { mode: 0o600 })
        try { const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch {}
        fs.renameSync(tmp, CONFIG_PATH)
        renamed = true
        break
      } catch (e) {
        const code = e && e.code
        if (code !== 'EACCES' && code !== 'EBUSY' && code !== 'EPERM') break
        sleepSync(50)
      }
    }
    if (!renamed) {
      CONFIG_FAULT = { ok: false, stage: 'write', path: CONFIG_PATH, error: 'rename failed' }
      return { ok: false, code: 'write-failed', path: CONFIG_PATH, config: next, fixes }
    }
    let readback = null
    try { readback = fs.readFileSync(CONFIG_PATH, 'utf8') } catch {}
    if (readback !== text) {
      if (old !== null) { try { fs.writeFileSync(CONFIG_PATH, old, { mode: 0o600 }) } catch {} }
      CONFIG_FAULT = { ok: false, stage: 'readback', path: CONFIG_PATH, error: 'readback mismatch' }
      return { ok: false, code: 'readback-mismatch', path: CONFIG_PATH, config: next, fixes }
    }
    CONFIG_FAULT = null
    return { ok: true, config: next, fixes }
  })
}

export function fishLlmConfigPath(cfg) {
  // 事故教训（2026-12-16）：CONFIG_DIR 在首次 import 时固化，测试里换 LYSMOR_COMPANION_DIR 不生效，
  // 于是「写鱼脑配置」会回落真实仓库路径——一次测试就能把线上 llm_config 指到死端口。
  // 测试模式下把目标钉死在当前 CONFIG_DIR 下，绝不允许触碰真实鱼脑目录。
  if (process.env.LYSMOR_TEST_HOOKS === '1') {
    const root = String(process.env.LYSMOR_COMPANION_DIR || '').trim() || CONFIG_DIR
    return path.join(root, 'fish_runtime', 'llm_config.json')
  }
  return path.join(String(cfg.bridge.fishRuntimeDir || DEFAULTS.bridge.fishRuntimeDir), 'llm_config.json')
}

export function readFishLlmConfig(cfg) {
  const p = fishLlmConfigPath(cfg)
  try {
    // 鱼脑的 llm_config.json 可能带 UTF-8 BOM，JSON.parse 会直接抛错，读前剥掉
    const raw = fs.readFileSync(p, 'utf8').replace(new RegExp('^\\uFEFF'), '')
    return { path: p, exists: true, value: JSON.parse(raw) }
  }
  catch (e) { return { path: p, exists: false, value: null, error: String(e?.message || e).slice(0, 120) } }
}

/** 把鱼脑 llm_config.json 指向本插件代理。dshBase 形如 http://127.0.0.1:50060 */
export function writeFishLlmConfig(cfg, dshBase) {
  // 硬保险（2026-12-16 事故）：测试进程绝不写鱼脑 llm_config.json。
  // 之前靠 index.js 的启动自愈守卫，但任何绕过 apply 的路径（别处调 config API）仍可能写真实文件，
  // 一次就把线上聊天指向死端口。这里从最底层写入口直接拒绝。
  if (process.env.LYSMOR_TEST_HOOKS === '1') {
    return { changed: false, skipped: 'test-mode', file: fishLlmConfigPath(cfg), value: null }
  }
  const file = fishLlmConfigPath(cfg)
  const dir = path.dirname(file)
  if (!fs.existsSync(dir)) throw new Error('鱼脑目录不存在：' + dir)
  if (fs.existsSync(file) && !fs.existsSync(file + '.lysmor-bak')) {
    try { fs.copyFileSync(file, file + '.lysmor-bak') } catch { /* 备份失败不阻断，下面写入仍可回滚 */ }
  }
  const base = String(dshBase || '').trim().replace(new RegExp('/+$'), '')
  const model = String(cfg.model.model || '').trim()
  if (!model) throw new Error('尚未选择 DSH 模型（model.model 为空）')
  const payload = {
    default_provider: 'dsh-host',
    provider: [{
      id: 'dsh-host',
      provider_source_id: 'dsh-host-proxy',
      model,
      timeout: Math.max(5, Math.round(Number(cfg.model.timeoutMs || 120000) / 1000)),
    }],
    provider_sources: [{
      id: 'dsh-host-proxy',
      api_base: base + '/__lysmor-companion/llm/v1',
      key: ['dsh-host-local'],
      enable: true,
    }],
    _lysmor_managed: {
      by: 'dsh-lysmor-companion',
      at: new Date().toISOString(),
      note: '由插件「配置 · 模型」写入；原文件备份见 llm_config.json.lysmor-bak',
    },
  }
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8')
  fs.renameSync(tmp, file)
  return { path: file, value: payload }
}

/** 自愈：宿主端口变了（dsh web 重启到新端口）后，把受管的鱼脑 llm_config.json 重新指到当前宿主。
 *  只处理 _lysmor_managed 的文件——用户自己的 llm_config.json 永不改写。
 *  opts.otherAlive=true 表示原 api_base 指向的另一个宿主代理仍然存活：此时不抢占（B2 多宿主互改）。 */
export function ensureFishLlmApplied(cfg, dshBase, opts) {
  const file = fishLlmConfigPath(cfg)
  if (!fs.existsSync(file)) return { changed: false, reason: 'missing' }
  let cur = null
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { return { changed: false, reason: 'unreadable' } }
  if (!cur || !cur._lysmor_managed) return { changed: false, reason: 'unmanaged' }
  let base = String(dshBase || '').trim()
  while (base.endsWith('/')) base = base.slice(0, -1)
  const want = base + '/__lysmor-companion/llm/v1'
  const have = String((cur.provider_sources && cur.provider_sources[0] && cur.provider_sources[0].api_base) || '')
  if (have === want) return { changed: false, reason: 'in-sync', apiBase: have }
  if (opts && opts.otherAlive) return { changed: false, reason: 'other-host-alive', apiBase: have }
  const out = writeFishLlmConfig(cfg, dshBase)
  return { changed: true, from: have, to: out.value.provider_sources[0].api_base }
}

/** G4：配置页「应用」的唯一写入口。只有受管文件（_lysmor_managed）或缺文件时才写；
 *  用户手写/别的工具写的 llm_config.json 一律不动，除非显式 force。 */
export function applyFishLlmConfig(cfg, dshBase, opts) {
  const file = fishLlmConfigPath(cfg)
  const force = Boolean(opts && opts.force)
  if (!fs.existsSync(file)) {
    const out = writeFishLlmConfig(cfg, dshBase)
    return { changed: true, from: null, to: out.value.provider_sources[0].api_base, created: true }
  }
  let cur = null
  try { cur = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { cur = null }
  if (!cur) {
    if (!force) return { changed: false, reason: 'unreadable', hint: '鱼脑 llm_config.json 无法解析；确需覆盖请传 force:true（会先备份为 .lysmor-bak）' }
    const out0 = writeFishLlmConfig(cfg, dshBase)
    return { changed: true, from: null, to: out0.value.provider_sources[0].api_base, forced: true }
  }
  if (!cur._lysmor_managed && !force) {
    return {
      changed: false, reason: 'unmanaged', apiBase: String((cur.provider_sources && cur.provider_sources[0] && cur.provider_sources[0].api_base) || ''),
      hint: '这份 llm_config.json 不是你让插件写的（没有 _lysmor_managed 标记），插件不覆盖；确需覆盖请传 force:true（会先备份为 .lysmor-bak）',
    }
  }
  const have = String((cur.provider_sources && cur.provider_sources[0] && cur.provider_sources[0].api_base) || '')
  const out = writeFishLlmConfig(cfg, dshBase)
  const forced = Boolean(force && !cur._lysmor_managed)
  const res = { changed: true, from: have, to: out.value.provider_sources[0].api_base }
  if (forced) res.forced = true // 只有真的覆盖了「别人写的文件」才带这个标记
  return res
}

/** G5：只读描述鱼脑 llm_config 现状，绝不写盘（给 GET /config 用）。 */
export function describeFishLlm(cfg, dshBase) {
  const file = fishLlmConfigPath(cfg)
  const base = String(dshBase || '').trim().replace(new RegExp('/+$'), '')
  const want = base + '/__lysmor-companion/llm/v1'
  if (!fs.existsSync(file)) return { path: file, exists: false, managed: false, inSync: false, want }
  const r = readFishLlmConfig(cfg)
  const v = r.value || {}
  const apiBase = String((v.provider_sources && v.provider_sources[0] && v.provider_sources[0].api_base) || '')
  return { path: file, exists: true, managed: Boolean(v._lysmor_managed), apiBase, want, inSync: apiBase === want, readable: Boolean(r.value) }
}

/** 探活：这个 api_base 上的插件代理是不是还活着（B2 多宿主互改的保护，探 /health）。 */
export async function probeFishLlmProxy(apiBase, timeoutMs = 800) {
  const base = String(apiBase || '').trim().replace(new RegExp('/+$'), '')
  if (!/\/__lysmor-companion\/llm\/v1$/.test(base)) return { ours: false, alive: false }
  try {
    const r = await fetch(base + '/health', { headers: { authorization: 'Bearer dsh-host-local' }, signal: AbortSignal.timeout(timeoutMs) })
    const j = await r.json().catch(() => null)
    return { ours: Boolean(j && j.service === 'lysmor-companion'), alive: Boolean(r.ok && j && j.ok), pid: j && j.pid }
  } catch (e) { return { ours: false, alive: false, reason: String((e && e.name) || e) } }
}

/** 恢复首次写入前的鱼脑 llm_config.json 备份（若无备份则删除代理配置）。 */
export function restoreFishLlmConfig(cfg) {
  const file = fishLlmConfigPath(cfg)
  if (fs.existsSync(file + '.lysmor-bak')) {
    fs.copyFileSync(file + '.lysmor-bak', file)
    return { path: file, restored: 'backup' }
  }
  if (fs.existsSync(file)) {
    // G5：没有备份时只能删「自己写的」文件（_lysmor_managed）；用户手写的文件绝不能因为点了一次「恢复」被删掉。
    let cur = null
    try { cur = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { cur = null }
    if (cur && cur._lysmor_managed) { fs.unlinkSync(file); return { path: file, restored: 'removed' } }
    return { path: file, restored: 'refused', reason: 'no-backup-unmanaged', hint: '没有可恢复的备份，且这份 llm_config.json 不是插件写的；已拒绝删除' }
  }
  return { path: file, restored: 'noop' }
}

/** 配置项说明（UI 直接渲染）：每项 = 名称 + 解释 + 来源 + 类型。 */
export function configMeta(cfg) {
  const fish = readFishLlmConfig(cfg)
  const ad = (cfg && cfg.addressee && typeof cfg.addressee === 'object') ? cfg.addressee : {}
  const sp = (ad.speaker && typeof ad.speaker === 'object') ? ad.speaker : {}
  const bg = (ad.bargeGate && typeof ad.bargeGate === 'object') ? ad.bargeGate : {}
  const cb = (cfg && cfg.callBranches && typeof cfg.callBranches === 'object') ? cfg.callBranches : {}
  return {
    sections: [
      {
        id: 'model',
        title: '模型（引用 DSH）',
        note: '她的回复由 DSH 里已注册的模型生成：插件在本机开一个 OpenAI 兼容代理，鱼脑把请求发给代理，代理转给 DSH 的 llm 服务。因此不需要再填 DeepSeek api_key，也不会另产生一份凭据。',
        items: [
          { key: 'model.provider', label: 'DSH Provider', type: 'provider', value: cfg.model.provider, source: 'config.json → model.provider', desc: '取自 DSH 已登录/已安装的模型供应商。改动后需保存并写入鱼脑。' },
          { key: 'model.model', label: 'DSH 模型', type: 'model', value: cfg.model.model, source: 'config.json → model.model', desc: '她在对话里实际使用的模型 id。' },
          { key: 'model.maxTokens', label: '单轮最大 token', type: 'number', min: 32, max: 4096, value: cfg.model.maxTokens, source: '对应鱼脑 FISH_LLM_MAX_TOKENS（默认 320）', desc: '⚠️ 未接入：宿主 llm.stream 的采样由 DSH 决定，本项当前不生效（保留字段做兼容）。' },
          { key: 'model.temperature', label: '温度', type: 'number', min: 0, max: 2, step: 0.05, value: cfg.model.temperature, source: 'config.json → model.temperature', desc: '⚠️ 未接入：采样参数由 DSH 宿主决定，本项当前不生效（保留字段做兼容）。' },
          { key: 'model.topP', label: 'top_p', type: 'number', min: 0.1, max: 1, step: 0.05, value: cfg.model.topP, source: 'config.json → model.topP', desc: '⚠️ 未接入：采样参数由 DSH 宿主决定，本项当前不生效（保留字段做兼容）。' },
          { key: 'model.timeoutMs', label: '单轮超时（毫秒）', type: 'number', min: 5000, max: 600000, step: 1000, value: cfg.model.timeoutMs, source: 'config.json → model.timeoutMs；写入鱼脑时换算为秒', desc: '超过即中止本轮，避免界面一直转圈。' },
        ],
        fish: {
          path: fish.path,
          exists: fish.exists,
          managed: !!(fish.value && fish.value._lysmor_managed),
          apiBase: fish.value?.provider_sources?.[0]?.api_base || null,
          model: fish.value?.provider?.[0]?.model || null,
          error: fish.error || null,
        },
      },
      {
        id: 'bridge',
        title: '鱼脑桥接',
        note: '插件通过 HTTP 找她的「鱼脑」（唯一事实源）。端口要和实际运行的 standalone_webchat 一致。',
        items: [
          { key: 'bridge.port', label: '鱼脑端口', type: 'number', min: 1, max: 65535, value: cfg.bridge.port, source: 'config.json → bridge.port；对应 FISH_STANDALONE_PORT（默认 8791）', desc: '端点发现的第一步；发现失败时会继续探测 8001/8788/8899。' },
          { key: 'bridge.token', label: '桥接令牌（可选）', type: 'password', value: cfg.bridge.token, source: 'config.json → bridge.token', desc: '仅当鱼脑启用了 FISH_API_TOKEN 时填写；本机自用通常留空。' },
          { key: 'bridge.fishRuntimeDir', label: '鱼脑运行目录', type: 'text', value: cfg.bridge.fishRuntimeDir, source: 'config.json → bridge.fishRuntimeDir', desc: '写入 llm_config.json 的位置：该目录下的 llm_config.json。' },
          { key: 'bridge.autoApply', label: '保存时自动写入鱼脑', type: 'boolean', value: cfg.bridge.autoApply, source: 'config.json → bridge.autoApply', desc: '打开后，保存模型配置即同步 llm_config.json，鱼脑下一轮对话生效。' },
        ],
      },
      {
        id: 'panels',
        title: '本机服务端口（原生面板读取）',
        note: '原生工作台直接调用这些本机服务的 HTTP API 渲染自己的 React 界面（不内嵌任何原页面、不使用 iframe）。端口需与服务一致；离线时界面显示实测错误而不是伪造数据。',
        items: [
          { key: 'panels.life', label: '生命面板', type: 'number', value: cfg.panels.life, source: 'config.json → panels.life（code/lifeviz，默认 8005）' },
          { key: 'panels.brain', label: '记忆星图', type: 'number', value: cfg.panels.brain, source: 'config.json → panels.brain（code/brainviz，默认 8006）' },
          { key: 'panels.house', label: '大平层', type: 'number', value: cfg.panels.house, source: 'config.json → panels.house（code/houseviz，默认 8007）' },
          { key: 'panels.gallery', label: '画廊', type: 'number', value: cfg.panels.gallery, source: 'config.json → panels.gallery（code/art，默认 8002）' },
          { key: 'panels.hub', label: 'Hub 聚合', type: 'number', value: cfg.panels.hub, source: 'config.json → panels.hub（code/hub，默认 8009）' },
        ],
      },
      {
        id: 'proactive',
        title: '主动性与通知',
        note: '她的主动消息由鱼脑产生，插件只负责轮询推送并落到通知面。',
        items: [
          { key: 'proactive.pollMs', label: '推送轮询间隔（毫秒）', type: 'number', min: 5000, max: 120000, step: 1000, value: cfg.proactive.pollMs, source: 'config.json → proactive.pollMs（下限 5000，契约 BR-132）', desc: '越小越及时，但会增加本机请求；默认 6 秒。' },
          { key: 'proactive.notify', label: '新主动消息提示', type: 'boolean', value: cfg.proactive.notify, source: 'config.json → proactive.notify', desc: '⚠️ 未实现：当前没有系统通知通道；关闭与否都只缓存到面板（保留字段做兼容）。' },
        ],
      },
      {
        id: 'voice',
        title: '语音（小米 MiMo · TTS + ASR）',
        note: '她的声音走 API：TTS 用 voicedesign 模型按文本描述生成音色（她是虚拟的，不克隆真人），ASR 走 mimo-v2.5-asr。语音只是这条 DSH 会话的外壳，不生成回复、不存对话；缺 Key 时整段语音面如实报阻塞，不假装能说话。',
        items: [
          { key: 'voice.enabled', label: '启用语音', type: 'boolean', value: cfg.voice.enabled, source: 'config.json → voice.enabled', desc: '关闭时所有语音请求直接拒绝，不会偷偷发到上游。' },
          { key: 'voice.apiKey', label: 'MiMo API Key', type: 'password', value: cfg.voice.apiKey, source: 'config.json → voice.apiKey；env MIMO_API_KEY / LYSMOR_VOICE_API_KEY 兜底', desc: '在小米 MiMo 控制台申请。留空时状态显示「缺 Key」而不是伪造可用。' },
          { key: 'voice.tokenPlanCluster', label: 'Token Plan 集群', type: 'text', value: cfg.voice.tokenPlanCluster || 'cn', source: 'config.json → voice.tokenPlanCluster：cn / sgp / ams', desc: 'Key 以 tp-/ttp- 开头（Token Plan）时使用：接口地址自动切到 https://token-plan-<集群>.xiaomimimo.com/v1；按量付费的 sk- Key 不受影响。' }, { key: 'voice.baseUrl', label: '接口地址', type: 'text', value: cfg.voice.baseUrl, source: 'config.json → voice.baseUrl（默认 https://api.xiaomimimo.com/v1）', desc: 'OpenAI 兼容 /chat/completions；TTS 与 ASR 共用同一个入口。' },
          { key: 'voice.tts.mode', label: 'TTS 模式', type: 'text', value: cfg.voice.tts.mode, source: 'config.json → voice.tts.mode：design / preset / clone', desc: 'design = 按「音色描述」生成她的声音（默认）；preset = 预置音色；clone = 参考音频复刻。' },
          { key: 'voice.tts.format', label: '音频格式', type: 'text', value: cfg.voice.tts.format, source: 'config.json → voice.tts.format：mp3 / wav', desc: '浏览器播放用 mp3；需要无损时用 wav。' },
          { key: 'voice.tts.presetVoice', label: '预置音色（mode=preset）', type: 'text', value: cfg.voice.tts.presetVoice, source: 'config.json → voice.tts.presetVoice', desc: '可选：冰糖 / 茉莉 / 苏打 / 白桦 / Mia / Chloe / Milo / Dean。' },
          { key: 'voice.tts.styleTag', label: '风格标签（可选）', type: 'text', value: cfg.voice.tts.styleTag, source: 'config.json → voice.tts.styleTag', desc: '合成前插到正文开头的标签，例如「温柔」「(慵懒)」；留空=不加。' },
          { key: 'voice.tts.stream', label: '流式朗读（语音对话）', type: 'boolean', value: cfg.voice.tts.stream !== false, source: 'config.json → voice.tts.stream', desc: '开启后语音对话走 mimo-v2.5-tts 流式：边收边播，点击/按键/再次说话可立刻打断。' },
          { key: 'voice.tts.streamVoice', label: '流式音色（预置）', type: 'text', value: cfg.voice.tts.streamVoice, source: 'config.json → voice.tts.streamVoice', desc: '流式只能用预置音色（冰糖 / 茉莉 / 苏打 / 白桦 / Mia / Chloe / Milo / Dean）；她的语气由下面的流式语气指令拉回来。' },
          { key: 'voice.tts.streamStyle', label: '流式语气指令', type: 'text', value: cfg.voice.tts.streamStyle, source: 'config.json → voice.tts.streamStyle（留空 = 内置 HER_STYLE_PROMPT）', desc: 'preset 模型的 user 消息：用自然语言描述语速、气息、情绪。' },
          { key: 'voice.tts.maxChars', label: '单次朗读字数上限', type: 'number', min: 20, max: 2000, value: cfg.voice.tts.maxChars, source: 'config.json → voice.tts.maxChars', desc: '超出部分截断：长文朗读不在本轮范围。' },
          { key: 'voice.design.prompt', label: '她的音色描述', type: 'text', value: String(cfg.voice.design.prompt || HER_VOICE_PROMPT), source: 'config.json → voice.design.prompt（留空时用内置 HER_VOICE_PROMPT）', desc: 'voicedesign 模型的 user 消息：写得越具体越像她。保存后点「试听」即可听到。' },
          { key: 'voice.asr.language', label: '识别语种', type: 'text', value: cfg.voice.asr.language, source: 'config.json → voice.asr.language：auto / zh / en', desc: '明确语种识别更准；auto 交给模型判断。' },
          { key: 'voice.autoSpeak', label: '自动朗读她的回复', type: 'boolean', value: cfg.voice.autoSpeak, source: 'config.json → voice.autoSpeak', desc: '开启后，绑定会话里她的回复会合成语音；输入框旁的扬声器按钮可按会话临时关闭。' },
          { key: 'voice.timeoutMs', label: '请求超时（毫秒）', type: 'number', min: 3000, max: 300000, step: 1000, value: cfg.voice.timeoutMs, source: 'config.json → voice.timeoutMs', desc: '超时即中止，界面显示上游/超时原因。' },
          { key: 'voice.speakMaxChars', label: '每轮朗读总字数上限（0=不限）', type: 'number', min: 0, max: 20000, step: 100, value: cfg.voice.speakMaxChars, source: 'config.json → voice.speakMaxChars', desc: 'H-4：每个 W 线 turn 实际送入 TTS 的朗读文本上限（按码点计、句末优先截断；写回与记忆仍保留完整文本）。默认 800，长报告只念前缀，其余在屏幕上。0 = 不限制。' },
          { key: 'voice.streamSpeak', label: '流式投机朗读', type: 'boolean', value: cfg.voice.streamSpeak !== false, source: 'config.json → voice.streamSpeak', desc: '开启时边生成边念（检测到工作轮/工具调用会撤回未播旁白）；关闭则整轮静音、只在轮末朗读最终回复。' },
          { key: 'voice.graceMs', label: '首句投机窗口（毫秒）', type: 'number', min: 0, max: 5000, step: 50, value: cfg.voice.graceMs, source: 'config.json → voice.graceMs', desc: '流式首句入队前等待的窗口；窗口内出现工具调用则丢弃该旁白。' },
          { key: 'voice.asr.silenceMs', label: '静音断句等待（毫秒）', type: 'number', min: 300, max: 10000, step: 100, value: cfg.voice.asr.silenceMs, source: 'config.json → voice.asr.silenceMs', desc: '说话停顿达到该时长才判说完并提交；默认 800ms，降低反馈延迟；可调高到 1800ms 以上减少自然停顿截断。' },
          { key: 'voice.asr.maxSegmentMs', label: '单段最长语音（毫秒）', type: 'number', min: 3000, max: 120000, step: 1000, value: cfg.voice.asr.maxSegmentMs, source: 'config.json → voice.asr.maxSegmentMs', desc: '连续说话超过该时长强制切段；默认 30000ms。' },
          { key: 'playback.concurrency', label: '播放并发数', type: 'number', min: 1, max: 4, step: 1, value: (cfg.playback && cfg.playback.concurrency != null) ? cfg.playback.concurrency : 2, source: 'config.json → playback.concurrency', desc: 'TTS 预取/播放并发上限（1..4，默认 2）；实际播放队列按该值并行。' },
        ],
        voice: (() => { try { return voiceStatus(cfg) } catch (e) { return { ok: false, error: String(e && e.message || e) } } })(),
        models: { tts: TTS_MODELS, asr: ASR_MODEL },
      },
      {
        id: 'addressee',
        title: '说话对象感知（旁聊过滤 / 打断门 / 本地声纹）',
        note: '全双工插话的说话人判定。默认 fail-open（1:1 通话中当前用户说话默认算对她）；本地声纹 provider 需另外启动 code/lab/voice/speaker_service.py 并登记 owner 声纹（people/voices.npz + people.json，见脚本文件头）；provider=none 时不启动侧车、不加载模型。barge 门只在朗读中声纹判为旁人（且非唤醒词）时抑制暂停/打断；无 provider/超时/异常时保持旧打断行为。',
        items: [
          { key: 'addressee.enabled', label: '启用说话对象判定', type: 'boolean', value: ad.enabled !== false, source: 'config.json → addressee.enabled', desc: '关闭后所有语音输入走旧的插话链路（不判定说话对象）。' },
          { key: 'addressee.semanticEnabled', label: '启用语义兜底判定', type: 'boolean', value: ad.semanticEnabled !== false, source: 'config.json → addressee.semanticEnabled', desc: '规则证据不足时调用一次分类模型判断是否在对她说话；超时/失败回退默认目标，不阻塞交付。' },
          { key: 'addressee.defaultTarget', label: '无法判定时的默认目标（her / other）', type: 'text', value: ad.defaultTarget || 'her', source: 'config.json → addressee.defaultTarget', desc: '默认 her（1:1 通话中漏回应代价更高）；改为 other 可做 precision-first（只回应明确叫到她或高置信声纹/语义）。' },
          { key: 'addressee.modelBudgetMs', label: '语义判定超时（毫秒）', type: 'number', min: 20, max: 1000, step: 10, value: ad.modelBudgetMs, source: 'config.json → addressee.modelBudgetMs', desc: '语义分类与路由并行时的等待预算；超时回退规则结果。' },
          { key: 'addressee.minConfidence', label: '语义最低置信度', type: 'number', min: 0, max: 1, step: 0.01, value: ad.minConfidence, source: 'config.json → addressee.minConfidence', desc: '低于该置信度视为不可用/不作判定。' },
          { key: 'addressee.bargeGate.enabled', label: '朗读中旁人说话不打断', type: 'boolean', value: bg.enabled !== false, source: 'config.json → addressee.bargeGate.enabled', desc: '播放 TTS 时检测到旁人（声纹 ownerScore ≤ rejectThreshold 且非唤醒词）只短暂 duck，不暂停播放/不执行打断。无 provider 时自动走旧行为。' },
          { key: 'addressee.speaker.enabled', label: '启用声纹说话人分辨', type: 'boolean', value: sp.enabled !== false, source: 'config.json → addressee.speaker.enabled', desc: '关闭后忽略 ownerScore 证据（文本称呼与语义判定仍可用）。' },
          { key: 'addressee.speaker.provider', label: '声纹 provider（none / http）', type: 'text', value: sp.provider || 'none', source: 'config.json → addressee.speaker.provider', desc: 'none = 不探测（默认，0 额外内存）；http = 客户端把 WAV 发到插件代理端点，由插件转发到 serviceUrl 本地侧车。' },
          { key: 'addressee.speaker.serviceUrl', label: '本地声纹侧车地址（http/https）', type: 'text', value: sp.serviceUrl || '', source: 'config.json → addressee.speaker.serviceUrl', desc: '例如 http://127.0.0.1:8765/verify；仅本机回环（127.0.0.1 / localhost / ::1），必须 http/https，不带账号密码、查询串或 hash；不接受重定向。' },
          { key: 'addressee.speaker.serviceToken', label: '侧车 Bearer Token（可选）', type: 'password', value: sp.serviceToken || '', source: 'config.json → addressee.speaker.serviceToken', desc: '有值时插件调用侧车会带 Authorization: Bearer；保存后回显为 ***，不会泄漏或写成 ***。' },
          { key: 'addressee.speaker.serviceTimeoutMs', label: '侧车代理超时（毫秒）', type: 'number', min: 100, max: 5000, step: 50, value: sp.serviceTimeoutMs, source: 'config.json → addressee.speaker.serviceTimeoutMs', desc: '插件等待本地声纹侧车上游响应的超时；失败/超时客户端回退无证据（旧行为）。' },
          { key: 'addressee.speaker.matchThreshold', label: '本人匹配阈值', type: 'number', min: 0, max: 1, step: 0.01, value: sp.matchThreshold, source: 'config.json → addressee.speaker.matchThreshold', desc: 'cosine ≥ 该值判为当前用户本人（默认 0.70）。' },
          { key: 'addressee.speaker.rejectThreshold', label: '旁人拒绝阈值', type: 'number', min: 0, max: 1, step: 0.01, value: sp.rejectThreshold, source: 'config.json → addressee.speaker.rejectThreshold', desc: 'cosine ≤ 该值判为旁人（默认 0.45）；中间区间交语义判定。也用于 barge 门。' },
          { key: 'addressee.speaker.probeTimeoutMs', label: '客户端声纹探测等待（毫秒）', type: 'number', min: 10, max: 1000, step: 10, value: sp.probeTimeoutMs, source: 'config.json → addressee.speaker.probeTimeoutMs', desc: '客户端等待声纹结果（与 ASR 并发）的预算；超时保持 ownerScore=null（旧行为）。' },
          { key: 'addressee.speaker.diarizeTimeoutMs', label: '声纹拆分等待预算（毫秒）', type: 'number', min: 200, max: 5000, step: 100, value: sp.diarizeTimeoutMs != null ? sp.diarizeTimeoutMs : 1200, source: 'config.json → addressee.speaker.diarizeTimeoutMs', desc: '说完后同步等待本地声纹拆分的上限；超时直接回退单段 ASR，避免长时间静默。默认 1200ms。' },
          { key: 'addressee.speaker.failCloseOnUnavailable', label: '声纹不可用时拒绝投递', type: 'boolean', value: sp.failCloseOnUnavailable === true, source: 'config.json → addressee.speaker.failCloseOnUnavailable', desc: '默认关闭：声纹侧车故障/超时导致没有任何声学证据时放行并标记降级，避免整通电话失声；开启后失败一律忽略。明确识别出的旁人、灰区仍拒绝。' },
        ],
      },
      {
        id: 'callBranches',
        title: '通话可见分支（DSH 子代理会话）',
        note: '音/视频通话热控制：规则快路径 → 轻量语义分类器 → 可见 Listener 分支兜底；W 结果默认本地渲染短 speakable 直接 TTS（不再等第二个 Speaker 冷 fork）；Talk 闲聊仍走可见分支。W 任一 seq 更新后旧分支冻结保留、不自动删除；分支无工具/不写回。需要宿主提供 subagents 与 fork provider，否则自动回落旧路径。',
        items: [
          { key: 'callBranches.enabled', label: '启用通话可见分支', type: 'boolean', value: cb.enabled !== false, source: 'config.json → callBranches.enabled', desc: '打开且宿主 subagents + fork provider 可用时生效；关闭恢复旧直连语义与 W 原文朗读路径。' },
          { key: 'callBranches.provider', label: '子代理 provider', type: 'text', value: cb.provider || 'fork', source: 'config.json → callBranches.provider', desc: '只允许 fork（继承 W 已完成轮次上下文）；非法值归一为 fork。' },
          { key: 'callBranches.listenerTimeoutMs', label: 'Listener 超时（毫秒）', type: 'number', min: 200, max: 30000, step: 100, value: cb.listenerTimeoutMs, source: 'config.json → callBranches.listenerTimeoutMs', desc: '语义判听分支等待上限；超时只冻结/中断该活分支，不回应不插入；旧分支保留不删。' },
          { key: 'callBranches.reasoningEffort', label: '分支模型思考强度', type: 'string', value: cb.reasoningEffort, source: 'config.json → callBranches.reasoningEffort', desc: 'off/low/medium/high/inherit；默认 off：分支只做判听/短口语稿，关闭思考降低延迟；inherit 则沿用父会话设置。需当前模型支持所选档位。' },
          { key: 'callBranches.speakerTimeoutMs', label: 'Speaker 超时（毫秒）', type: 'number', min: 200, max: 30000, step: 100, value: cb.speakerTimeoutMs, source: 'config.json → callBranches.speakerTimeoutMs', desc: '任务完成口语稿等待上限；超时走短模板/静音，绝不读 W 全文。' },
          { key: 'callBranches.talkTimeoutMs', label: 'Talk 超时（毫秒）', type: 'number', min: 200, max: 30000, step: 100, value: cb.talkTimeoutMs, source: 'config.json → callBranches.talkTimeoutMs', desc: '闲聊分支等待上限；失败回 O4 ack，不假装成功。' },
          { key: 'callBranches.listenerMinConfidence', label: 'Listener 最低置信度', type: 'number', min: 0, max: 1, step: 0.01, value: cb.listenerMinConfidence, source: 'config.json → callBranches.listenerMinConfidence', desc: '低于该值的 Listener 建议视为非法，不回应不插入。' },
          { key: 'callBranches.meetingMode', label: '会议记录策略（默认只记不答）', type: 'boolean', value: cb.meetingMode === true, source: 'config.json → callBranches.meetingMode', desc: '开启后 Listener prompt 按会议策略默认不回应，只有明确叫小满/称呼/直接提问才回应；进入 Listener 的语音由可见 Meeting 分支压缩为本地会议笔记（不写 W 记忆），可用 /__lysmor-companion/voice/meeting/notes 查看。' },
          { key: 'callBranches.meetingTimeoutMs', label: 'Meeting 超时（毫秒）', type: 'number', min: 200, max: 30000, step: 100, value: cb.meetingTimeoutMs, source: 'config.json → callBranches.meetingTimeoutMs', desc: '会议记录分支等待上限；超时/非法则本条不记录，不影响 Listener 回应与 W。' },
          { key: 'callBranches.meetingMaxTokens', label: 'Meeting 输出 token 上限', type: 'number', min: 32, max: 1000, step: 16, value: cb.meetingMaxTokens, source: 'config.json → callBranches.meetingMaxTokens', desc: '单条会议笔记生成的最大 token。' },
          { key: 'callBranches.retryStaleOnce', label: 'W 更新时最多重拉一次', type: 'boolean', value: cb.retryStaleOnce !== false, source: 'config.json → callBranches.retryStaleOnce', desc: '分支运行中 W 更新导致 stale 时，最多用最新 W 新拉重试一次；关闭则直接安全失败。旧分支始终保留。' },
          { key: 'callBranches.fallbackSpeech', label: 'Speaker 失败短模板兜底', type: 'boolean', value: cb.fallbackSpeech !== false, source: 'config.json → callBranches.fallbackSpeech', desc: 'Speaker 分支失败/非法时念固定短模板（如「这边做完了，详细结果在屏幕上了」）；关闭则静音。绝不回退读 W 全文。' },
          { key: 'callBranches.speechMode', label: '终稿语音模式（local / branch）', type: 'text', value: cb.speechMode || 'local', source: 'config.json → callBranches.speechMode', desc: 'local（默认）：W canonical final 本地抽取短 speakable 立即 TTS；branch：兼容旧 Speaker 分支整轮改写（延迟更高）。' },
          { key: 'callBranches.speechMaxChars', label: '终稿语音短稿上限（字）', type: 'number', min: 24, max: 400, step: 8, value: cb.speechMaxChars || 96, source: 'config.json → callBranches.speechMaxChars', desc: '本地渲染最多朗读的字数；超出只取结论句，其余留在屏幕。' },
          { key: 'callBranches.classifierEnabled', label: '启用轻量热控制分类器', type: 'boolean', value: cb.classifierEnabled !== false, source: 'config.json → callBranches.classifierEnabled', desc: '规则无法高置信判断时，先调一次短上下文分类模型；失败/超时再回退可见 Listener 分支。' },
          { key: 'callBranches.classifierBudgetMs', label: '热控制分类器预算（毫秒）', type: 'number', min: 120, max: 3000, step: 20, value: cb.classifierBudgetMs || 800, source: 'config.json → callBranches.classifierBudgetMs', desc: '轻量语义分类等待上限；超时交可见分支，避免长时间沉默。' },
        ],
      },
      {
        id: 'art',
        title: '出画后端（ComfyUI）',
        note: '她的画由 ComfyUI 出图。这里填的是**Python 侧同一个配置文件里的 art 段**——插件与生图脚本读同一份，不再有第二套路径。全部留空＝不自动启动，只在已有人工启动的 ComfyUI 上出图。',
        items: [
          { key: 'art.apiBase', label: 'ComfyUI 地址', type: 'text', value: cfg.art.apiBase, source: 'config.json → art.apiBase（env LYSMOR_COMFY_API 优先）', desc: '默认 http://127.0.0.1:8188；端口也用于自动启动。' },
          { key: 'art.comfyRoot', label: 'ComfyUI 安装根', type: 'text', value: cfg.art.comfyRoot, source: 'config.json → art.comfyRoot', desc: '填了它，main.py 与 .venv 的 python 会自动从它推导。' },
          { key: 'art.comfyMain', label: 'main.py 路径', type: 'text', value: cfg.art.comfyMain, source: 'config.json → art.comfyMain', desc: '安装根推导不出时显式指定。' },
          { key: 'art.comfyPy', label: 'ComfyUI python 路径', type: 'text', value: cfg.art.comfyPy, source: 'config.json → art.comfyPy', desc: '跑 ComfyUI 的解释器（通常 <安装根>/ComfyUI/.venv/Scripts/python.exe）。' },
          { key: 'art.comfyOut', label: '输出目录', type: 'text', value: cfg.art.comfyOut, source: 'config.json → art.comfyOut', desc: '对应 --output-directory；留空用 ComfyUI 默认。' },
          { key: 'art.comfyIn', label: '输入目录', type: 'text', value: cfg.art.comfyIn, source: 'config.json → art.comfyIn', desc: '对应 --input-directory；留空用 ComfyUI 默认。' },
          { key: 'art.model', label: '模型文件名', type: 'text', value: cfg.art.model, source: 'config.json → art.model', desc: '从 checkpoints 里按名字加载。' },
          { key: 'art.checkpoint', label: '模型绝对路径（可选）', type: 'text', value: cfg.art.checkpoint, source: 'config.json → art.checkpoint', desc: '填了会先校验文件是否存在，不存在直接给可读错误。' },
        ],
      },
    ],
    file: CONFIG_PATH,
  }
}
