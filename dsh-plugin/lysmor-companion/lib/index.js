/** dsh-lysmor-companion — host half (cordis plugin).
 *  Single-brain principle (A-001/E11): everything flows through the fish brain bridge.
 *  Surfaces: T-001..T-004 agent tools, /api/lysmor/* fetch routes,
 *  scoped systemPrompt section (session isolation + absolute-rational mode),
 *  per-session commands (/lysmor bind, /rational), push polling loop (v1, P7 cursor).
 *
 *  Session isolation (m03954): unbound sessions get ZERO prompt injection.
 *  The S-001 skill-catalog registration was REMOVED for this reason — the global
 *  available_skills catalog would leak into every session; a scoped section
 *  (gated per-session) replaces it. Deviation from S-001 design recorded in README.
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import os from 'node:os'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  discoverEndpoint, healthCheck, pushSince, latestDoodle, todaySummary, sendStreaming,
  screenNote, proactiveStatus, systemAlert, drawArt, handshake,
  promptFragment, recallMemories, recordTurn, postTurn,
} from './bridge.js'
import { resolveToken } from './credentials.js'
import { createOutbox, prepareTurnRecord } from './outbox.js'
import { LOCAL_PROTOCOL_VERSION, LOCAL_SCHEMA_VERSION, createHeldStore, createProtocolState, parseHealth, compatible } from './brain/protocol.js'
import { createCueGate, normalizeCue, cuePrompt, isCueItem } from './cue.js'
import { SPEAK_SITES, classifyLlmPurpose } from './single-brain.js'
import { withBudget, createBreaker, readStale, writeStale } from './resilience.js'
import { snapshot as metricsSnapshot, measure as metricsMeasure, samples as metricsSamples, record as metricsRecord } from './sys/metrics.js'
import { createHealthService, createBackoffRetrier } from './sys/health.js'
import { createRouteGuard } from './host/middleware.js'
import { createEventBus, createSseHandler } from './shared/events.js'
import { readPersonaCard, renderPersonaCard } from './persona.js'
import { readSocialSnapshot, resolveOwner } from './social.js'
import { buildSectionText, buildVolatileText, buildVolatileInjection, buildSectionParts, buildVolatileParts, renderPeoplePart, textFingerprint } from './section.js'
import { renderMomentSummary, DEGRADED_STATE_NOTICE, TRUNCATED_SUMMARY_SUFFIX, staleStateNotice } from './exposure/renderers/section.js'
import { RENDER_IDS } from './exposure/renderers/ids.js'
import { renderTalkPersona } from './exposure/renderers/persona.js'
import { wrapTalkUserMessage, formatOriginBriefWindow } from './exposure/renderers/talk.js'
import { fetchLifeState, readLifeFile, renderLifeDigest, compactLifeSummary } from './life.js'
import { contentToBlocks } from './media.js'
import { readMemoryContext, searchMemoryDocuments, memoryDbCandidates } from './memory.js'
import { resolveVoice, synthesize, transcribe, voiceStatus, stripForSpeech, createSpeechSplitter } from './voice.js'
import { streamSynthesize, STREAM_SAMPLE_RATE } from './voice.js'
import { splitForSpeech } from './speech/splitter.js'
import { capSpeechText, remainingSpeechBudget } from './speech/speakcap.js'
import { createRequestTracker, ASR_BUDGETS } from './speech/asr.js'
import { classifyTurnSpeech } from './turn/vis.js'
import { createSayService } from './turn/say.js'
import { createAddresseeJudge, sanitizeAddresseeEvidence, vocativeHit } from './turn/addressee.js'
import { createProgressProjector } from './turn/progress.js'
import { createClassifier } from './turn/classifier.js'
import { createCallBranchManager, branchConversationVersion } from './turn/call-branches.js'
import { buildListenerPrompt, parseListenerDecision, buildSpeakerPrompt, parseSpeechPlan, FALLBACK_SPEECH_TEXT, buildTalkPrompt, parseTalkText, buildMeetingPrompt, parseMeetingRecord } from './turn/branch-protocol.js'
import { renderCallSpeech, CALL_SPEECH_FALLBACK } from './turn/call-speech.js'
import { fastCallDecision, buildCallControlPrompt } from './turn/call-control.js'
import { createTalkLane, decideLane, TALK_CONTRACT } from './turn/lane.js'
import { classifyByRules as classifyGateRules } from './turn/gate.js'
import { assembleTalkContext, BUDGETS } from './context/budget.js'
import { createAssembler, isCompactionEvent } from './context/assembler.js'
import { createActionQueue, normalizeCommand, modelMetaFromModel3, allowedActions, MOTIONS, PRESETS, describeOps, EASINGS, OPS, CAMERA_PRESETS, DEFAULT_CAMERA, CAMERA_RANGES, DEFAULT_STAGE, STAGE_RANGES } from './live2d.js'
import { compileMotionProgram, compileRealtimeCues } from './live2d-motion.js'
import { loadRigCatalog, summarizeRig } from './live2d-rig.js'
import { createLive2dDirector } from './live2d-director.js'
import { buildMotionContract, contractEntryIds, buildPhaseText, phaseEntryIds, buildContractCompensation, compensationEntryIds } from './live2d-contract.js'
import { transformInlineOutboundStream } from './live2d-inline-outbound.js'
import { createWorkshop } from './live2d-workshop.js'
import { createSidecarDirector, SIDECAR_DEFAULTS } from './live2d-sidecar.js'
import { resolveEmotion, inferEmotionFromText, emotionVoiceStyle, EMOTIONS } from './emotion.js'
import { createVisionService } from './vision.js'
import {
  loadConfig, saveConfig, configMeta, restoreFishLlmConfig,
  readFishLlmConfig, CONFIG_PATH, ensureFishLlmApplied, probeFishLlmProxy,
  applyFishLlmConfig, describeFishLlm, configFault, isValidSpeakerServiceUrl } from './config.js'
import { createCallHub, CALL_CONTROL_PROMPT, controlVoiceprintDecision, sidecarVoiceprintEvidence } from './call-hub.js'
import { createCallToolHandlers } from './call-tools.js'
import { PRIMARY_KEY, effectivePrimary as statePrimarySid, isActiveSession as stateIsActiveSession, claimPrimary as stateClaimPrimary, setBound as stateSetBound, sessionView as stateSessionView, migrateLegacyPrimary as stateMigrateLegacyPrimary } from './session-state.js'
import { mountExposureTools } from './exposure/adapters/dsh-tools.js'
import { registerExposureSection } from './exposure/adapters/dsh-prompt.js'
import { exposureScopeFor } from './exposure/scopes.js'
import { manifestSummary } from './exposure/registry.js'
import { normalizeExposureConfig } from './exposure/policy.js'
import { EXPOSURE_MANIFEST } from './exposure/index.js'
import { recordExposure, setAuditSink, getAuditSink } from './exposure/audit.js'
import { contextText } from './exposure/context.js'
import { buildLive2dObservability } from './live2d-observability.js'
import { injectAgentMessage, upsertDecisionMessage, hasDecisionMessage } from './exposure/adapters/dsh-runtime.js'
import { composeMotionText } from './live2d-motion-compose.js'

// M0-2：统一事件信封单例（设计 §3.1/§3.7）。容量 50；只读投影，不产生业务副作用。
const eventBus = createEventBus({ capacity: 50 })
// SSE 处理抽在 shared/events.js（可测 + 有连接上限/背压）；路由只做挂载。
const voiceEventsHandler = createSseHandler({ bus: eventBus })
// Live2D avatar 事件专用 SSE 总线（§11.4）：允许有界的纯动作 JSON（clip/command），仍禁止正文/键名黑名单。
// 与 /voice/events 分离，避免改变既有语音事件清洗语义；旧轮询 /live2d/actions 保留为兜底。
const live2dEventBus = createEventBus({ capacity: 100, allowStructuredPayloads: true, maxPayloadBytes: 8192 })
const live2dEventsHandler = createSseHandler({ bus: live2dEventBus })

export const name = 'lysmor-companion'

// E-17：顶层 inject 是「apply 前必须先就绪的静态依赖」；与 apply 内 ctx.inject([...], cb) 的
// 动态/可选注入是两套机制，不要互相替代。
//  - 补上 attachments（多模态入库）与 credentials（鱼脑令牌）：cordis 对未声明的属性访问会抛
//    「cannot get property "credentials" without inject」，credentials.js 的 catch 把它吞掉后
//    令牌永远静默回落 env（401 看起来像没配令牌）。
//  - webServer 继续走动态注入：浏览器路由是增强面，宿主不提供时仍要能加载工具与注入逻辑。
export const inject = ['tools', 'connection', 'systemPrompt', 'commands']

export const Config = undefined // all configuration comes from env + credentials for now

// ---- per-session state store (bound / rational), persisted, best-effort ----
// 目录可用 env 重定向：线下用例（tests/）必须在临时目录跑，绝不污染真实会话状态；
// 线上不设该 env，仍是 ~/.dsh/lysmor-companion。
const STATE_DIR = String(process.env.LYSMOR_COMPANION_DIR || '').trim() || path.join(os.homedir(), '.dsh', 'lysmor-companion')
const STATE_FILE = path.join(STATE_DIR, 'session-state.json')
// G3：push 游标必须落盘。只存内存时，宿主重启/插件重载期间她发的消息会被静默吞掉
// （README 承诺 at-least-once，实际跨重启不是）。首次装机仍不回放历史，避免通知洪水。
const PUSH_CURSOR_FILE = path.join(STATE_DIR, 'push-cursor.json')
const TALK_MAPPINGS_FILE = path.join(STATE_DIR, 'talk-lane.json')
// T 线人格（≤400 字；context/budget.js 的 talk.persona 预算 400）：稳定部分只描述小满自己，
// 当前用户的称呼与关系在运行时从只读社交快照解析；无快照/中性时不写名字与关系、不猜称呼。
function ownerFromInput(input) {
  const o = input && typeof input === 'object' ? input : {}
  let read = null
  try {
    if (o.snapshot && typeof o.snapshot === 'object' && !Array.isArray(o.snapshot)) {
      read = typeof o.snapshot.ok === 'boolean'
        ? o.snapshot
        : (o.snapshot.schema_version === 1 ? { ok: true, snapshot: o.snapshot } : { ok: false, reason: 'unsupported_schema_version' })
    } else if (o.social && typeof o.social === 'object' && !Array.isArray(o.social)) {
      const s = o.social
      read = typeof s.ok === 'boolean'
        ? s
        : (s.schema_version === 1 ? { ok: true, snapshot: s } : { ok: false, reason: 'unsupported_schema_version' })
    } else {
      read = readSocialSnapshot(o)
    }
  } catch { read = null }
  if (!read || !read.ok || !read.snapshot) return null
  if (read.snapshot.schema_version !== 1) return null
  try { return resolveOwner(read.snapshot) } catch { return null }
}
export function talkPersona(opts = {}) {
  let owner = null
  try { owner = ownerFromInput(opts) } catch { owner = null }
  return renderTalkPersona(owner)
}
// O4 单线/无 T 载体时的固定预录回执（§5.4 失败回退）。
const O4_ACK = '稍等，我手头还在忙，做完再答你'
const TALK_UNAVAILABLE_ACK = '通话线暂时没有响应，再说一遍好吗'
export function readPushCursor() {
  // E-08：损坏的游标文件以前跟「首次装机」一样返回 null → 轮询直接跳到末尾 r.last，
  // 把待投递消息永久丢掉。这里把三种情况分开：ok / missing（真首次）/ corrupt（要告警）。
  let raw
  try {
    raw = fs.readFileSync(PUSH_CURSOR_FILE, 'utf8')
  } catch (e) {
    return { cursor: null, status: (e && e.code === 'ENOENT') ? 'missing' : 'corrupt', error: String((e && e.message) || e) }
  }
  try {
    const v = JSON.parse(raw)
    const n = Number(v && v.cursor)
    if (Number.isFinite(n) && n >= 0) return { cursor: n, status: 'ok' }
    return { cursor: null, status: 'corrupt', error: 'cursor 非法值: ' + raw.slice(0, 80) }
  } catch (e) { return { cursor: null, status: 'corrupt', error: String((e && e.message) || e) } }
}
// E-06：从消息列表里取「用户真正说的话」。必须跳过 Lysmor 自己注入的 volatile 状态
// 与主动投递（她的主动话不是用户发言，拿去召回会串上下文）。
export function messageTextOf(msg) {
  if (!msg) return ''
  const c = msg.content
  if (Array.isArray(c)) return c.filter(x => x && x.type === 'text').map(x => String(x.text || '')).join('\n').trim()
  return String(c || '').trim()
}
export function lastUserTextOf(messages) {
  const arr = Array.isArray(messages) ? messages : []
  for (let i = arr.length - 1; i >= 0; i--) {
    const m = arr[i]
    if (!m || m.role !== 'user') continue
    const src = (m.source && m.source.kind) || ''
    if (src === 'plugin:dsh-lysmor-companion/volatile' || src === 'plugin:dsh-lysmor-companion') continue
    const t = messageTextOf(m)
    if (t) return t.slice(0, 500)
  }
  return ''
}
export function loadPushCursor() {
  try {
    const v = JSON.parse(fs.readFileSync(PUSH_CURSOR_FILE, 'utf8'))
    const n = Number(v && v.cursor)
    return Number.isFinite(n) && n >= 0 ? n : null
  } catch { return null }
}
export function savePushCursor(n) {
  try {
    const seq = Number(n)
    if (!Number.isFinite(seq) || seq < 0) return
    fs.mkdirSync(STATE_DIR, { recursive: true })
    const tmp = PUSH_CURSOR_FILE + '.tmp-' + process.pid
    fs.writeFileSync(tmp, JSON.stringify({ cursor: seq, at: new Date().toISOString() }, null, 2), 'utf8')
    fs.renameSync(tmp, PUSH_CURSOR_FILE)
  } catch (e) { safeLogRef && safeLogRef('warn', '[lysmor] push 游标落盘失败：' + String((e && e.message) || e)) }
}
let safeLogRef = null
function fileMtime() { try { return fs.statSync(STATE_FILE).mtimeMs } catch { return 0 } }
function writeStoreAtomic(store) {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const tmp = STATE_FILE + '.tmp-' + process.pid + '-' + Date.now()
  try {
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2))
    fs.renameSync(tmp, STATE_FILE) // 原子替换：绝不留半截 JSON
  } catch (e) {
    try { fs.unlinkSync(tmp) } catch {}
    throw e
  }
}
function loadStore() {
  try {
    const v = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    // E9 迁移：旧版本只有 bound、没有 __primary 字段时，按确定性选举补写一次。
    // 显式空串 __primary:'' 表示已明确无主，不再迁移；纯读取路径仍不自动选举。
    const mig = stateMigrateLegacyPrimary(v)
    if (mig.changed) {
      try { writeStoreAtomic(v) } catch (e) { try { safeLogRef && safeLogRef('warn', '[lysmor] 旧会话主会话迁移落盘失败：' + String((e && e.message) || e)) } catch {} }
    }
    return v
  } catch { return {} }
}
let STORE = loadStore()
let STORE_MTIME = fileMtime()
// 单一事实源：一张 sessionId -> { bound, rational } 映射表（文件即事实源）。
// 多宿主（多个 dsh web 进程）共享同一文件，故写盘用「读-合并-原子替换」，
// 避免整体覆盖掉另一个进程刚写的其它会话；读侧按 mtime 刷新，跨进程切换即时可见。
function getStore() {
  const m = fileMtime()
  if (m && m !== STORE_MTIME) { STORE = loadStore(); STORE_MTIME = fileMtime() }
  return STORE
}
function saveStore() {
  try {
    const merged = Object.assign({}, loadStore(), STORE)
    writeStoreAtomic(merged)
    STORE = merged
    STORE_MTIME = fileMtime()
    return true
  } catch (e) {
    // E-19：绑定/理智开关写盘失败以前完全静默（用户以为已切换，重启后全丢）。
    try { safeLogRef && safeLogRef('warn', '[lysmor] 会话状态写盘失败：' + String((e && e.message) || e)) } catch { /* 日志通道本身不可用 */ }
    return false
  }
}
// E9：active/primary 判定与确定性选举的唯一实现在 src/session-state.js；这里只保留落盘适配。
function primarySid(store) {
  return statePrimarySid(store || getStore())
}
function isActiveSession(sid, store) {
  return stateIsActiveSession(sid, store || getStore())
}
function claimPrimary(sid, takeover) {
  const all = getStore()
  const r = stateClaimPrimary(all, sid, takeover)
  if (!r.ok) return r
  saveStore()
  return r
}
function sessionKey(agent) {
  return String(agent?.session?.id ?? agent?.session?.header?.id ?? '')
}

// RATIONAL_CONTRACT / USAGE_RULES 的唯一事实源在 src/exposure/rules/static.js，经 compiler 编译；此处 import 仅为兼容导出与预览。

// ---- 她的 Live2D 形象静态资源（插件自带，同源提供，不依赖视频服务）----
// 模型：assets/live2d/model/**（临时 DeepSeek 娘 Live2D v4z7 + 回退 c_0120，来源与许可见 assets/live2d/NOTICE.md）；
// 运行时：assets/live2d/lib/**（Live2D Cubism Core + PIXI + pixi-live2d-display）。
const LIVE2D_ASSET_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'live2d')
// LLM 下发的 Live2D 动作队列（进程内；形象弹窗轮询 /live2d/actions 取走）。
const LIVE2D_ACTIONS = createActionQueue({})
// 前端形象最后一次轮询的时间：工具据此如实回报「形象是否在线」，不假装已执行。
const LIVE2D_CLIENT = { at: 0 }
// P1 能力握手：客户端打开模型后 POST /live2d/meta 上报协议版本与能力；animate 只下发给支持 clipMixer 的客户端。
const LIVE2D_CLIENT_CAPABILITIES = { at: 0, protocolVersion: 0, supports: [], modelId: '', modelHash: '' }
// P3/E7：同一会话同一 turn 最多 2 次 animate 工具尝试（含校验失败），防止在重试循环里烧 token。
// 非 dryRun 提交在校验入口即计数（失败也消耗）；Map 仅保留 sid 当前 turn 的计数，旧 turn/轮末即清理。
const LIVE2D_ANIMATE_MAX_ATTEMPTS = 2
const LIVE2D_ANIMATE_ATTEMPTS = new Map()
function exposureAnimateAttemptKey(sid, turn) { return JSON.stringify([String(sid || ''), turn == null ? null : String(turn)]) }
function pruneExposureAnimateAttemptsForSid(sid, keepKey) {
  const sidKey = String(sid || '')
  for (const key of LIVE2D_ANIMATE_ATTEMPTS.keys()) {
    if (key === keepKey) continue
    let parsed = null
    try { parsed = JSON.parse(key) } catch { continue }
    if (Array.isArray(parsed) && parsed[0] === sidKey) LIVE2D_ANIMATE_ATTEMPTS.delete(key)
  }
}
function clearExposureAnimateAttemptsForSid(sid) { pruneExposureAnimateAttemptsForSid(sid, null) }
function exposureAnimateRetryHint(remaining) {
  if (remaining > 0) return '请按 retry_reason 修正后再试（本轮 animate 最多尝试 ' + LIVE2D_ANIMATE_MAX_ATTEMPTS + ' 次，含校验失败；已用 ' + (LIVE2D_ANIMATE_MAX_ATTEMPTS - remaining) + ' 次，剩余 ' + remaining + ' 次）；也可改用 op=action/perform/emotion'
  return '本轮 animate 尝试次数已用尽（最多 ' + LIVE2D_ANIMATE_MAX_ATTEMPTS + ' 次，含校验失败）；请改用 op=action/perform/emotion，或交给运行时/导演兜底'
}
// P1：客户端 ack 账本（只存元数据：seq/status/耗时/来源，不存曲线或正文）。
const LIVE2D_ACKS = new Map()
// P7 本地观测：只存元数据/计数，不存正文、reasoning 或完整曲线参数（§11.5）。
const LIVE2D_METRICS = {
  startedAt: Date.now(),
  phaseTransitions: 0,
  phases: {},
  actionsBySource: { llm: 0, inline: 0, director: 0, runtime: 0, auto: 0 },
  validationReject: {},
  ackLatency: { count: 0, sumMs: 0, maxMs: 0 },
  ssePublished: 0,
  sseDropped: 0,
  queueDropped: { noClient: 0, stale: 0 },
  sidecar: { calls: 0, timeouts: 0, invalid: 0, breaker: 0, fallback: 0 },
  inline: { accepted: 0, rejected: 0 },
  ackStatus: {},
}
function live2dMetricBump(bucket, key) {
  try {
    if (!bucket || !key) return
    const obj = LIVE2D_METRICS[bucket]
    if (obj && typeof obj === 'object') obj[key] = (Number(obj[key]) || 0) + 1
  } catch { /* 指标失败绝不影响主流程 */ }
}
function publishAvatarEvent(type, data) {
  try {
    const d = data && typeof data === 'object' ? data : {}
    const payload = Object.assign({}, d.payload || {}, { sessionId: String(d.sessionId == null ? '' : d.sessionId).slice(0, 64) })
    const ev = live2dEventBus.publish({ session: String(d.sessionId == null ? '' : d.sessionId), lane: 'avatar', type, payload, turn: d.turn, step: d.step })
    if (ev) LIVE2D_METRICS.ssePublished += 1
    else LIVE2D_METRICS.sseDropped += 1
    return ev
  } catch { LIVE2D_METRICS.sseDropped += 1; return null }
}
let inlineOutboundHookReady = false
function live2dFeatureFlags() {
  let c = {}
  try { c = loadConfig().live2d || {} } catch { c = {} }
  const clipMixer = !!(c.clipMixer && c.clipMixer.enabled === true)
  const inlineRequested = !!(c.inlineMarkers && c.inlineMarkers.enabled === true)
  // E3：只有正式 llm/stream 出站钩子安装成功才如实声明 inlineMarkers 可用（不再有"假过滤"开关）。
  const inlineConfirmed = inlineRequested && inlineOutboundHookReady === true
  return {
    clipMixer,
    freeMotion: !!(c.freeMotion && c.freeMotion.enabled === true),
    director: !!(c.director && c.director.enabled === true),
    directorMode: String((c.director && c.director.mode) || 'hybrid'),
    directorShadow: !!(c.director && c.director.shadow === true),
    lifeLayer: !!(c.lifeLayer && c.lifeLayer.enabled === true),
    contract: !!(c.contract && c.contract.enabled === true),
    inlineMarkers: inlineConfirmed,
    inlineMarkersRequested: inlineRequested,
    inlineHostFilterConfirmed: inlineConfirmed,
    workshop: !!(c.workshop && c.workshop.enabled === true),
    rationalL0: !(c.rational && c.rational.l0 === false),
  }
}
// 每轮是否已经动作（control 会话）：用于兜底强制动作，不把「工具被调用」当成「已执行」。
const LIVE2D_TURN = new Map()
// 参数目录（cdi3 静态）：给 LLM「可写哪些参数」的唯一事实源；范围由形象加载后上报，不猜。
let LIVE2D_CATALOG = null
let LIVE2D_RUNTIME_PARAMS = { at: 0, params: [] }
const LIVE2D_MODEL_ID = 'deepseek-niang'
const LIVE2D_MODEL_DIR = path.join(LIVE2D_ASSET_DIR, 'model', LIVE2D_MODEL_ID)
function live2dCatalog() {
  if (LIVE2D_CATALOG) return LIVE2D_CATALOG
  const out = { model: LIVE2D_MODEL_ID, groups: [], params: [], expressions: [] }
  // 优先临时测试形象 DeepSeek娘 Live2D v4z7；若本地未下载（该目录按作者须知 gitignore），回退仓库自带的 c_0120 并如实标 model。
  let modelBase = LIVE2D_MODEL_DIR
  let mf = 'model.model3.json'
  let cf = 'model.cdi3.json'
  let modelId = LIVE2D_MODEL_ID
  let mj = null
  try {
    mj = JSON.parse(fs.readFileSync(path.join(modelBase, mf), 'utf8'))
  } catch {
    modelBase = path.join(LIVE2D_ASSET_DIR, 'model')
    mf = 'c_0120.model3.json'; cf = 'c_0120.cdi3.json'; modelId = 'c_0120'
    try { mj = JSON.parse(fs.readFileSync(path.join(modelBase, mf), 'utf8')) } catch { mj = null }
  }
  if (mj) {
    out.model = modelId
    const meta = modelMetaFromModel3(mj)
    out.groups = meta.groups
    out.expressions = meta.expressions || []
  }
  try {
    let cdi = null
    try { cdi = JSON.parse(fs.readFileSync(path.join(modelBase, cf), 'utf8')) } catch { cdi = null }
    if (!cdi && modelId !== 'c_0120') { try { cdi = JSON.parse(fs.readFileSync(path.join(LIVE2D_ASSET_DIR, 'model', 'c_0120.cdi3.json'), 'utf8')) } catch { cdi = null } }
    if (!cdi) throw new Error('no cdi')
    const gm = new Map((cdi.ParameterGroups || []).map((g) => [g.Id, g.Name]))
    out.params = (cdi.Parameters || []).map((p) => ({ id: p.Id, name: p.Name || '', group: gm.get(p.GroupId) || p.GroupId || '' }))
  } catch { /* 参数清单缺失：params 留空 */ }
  LIVE2D_CATALOG = out
  return out
}
function live2dActionContext() {
  const cat = live2dCatalog()
  return {
    motionGroups: (cat.groups || []).map((g) => String((g && g.group) || g || '')).filter(Boolean),
    expressions: (cat.expressions || []).map((e) => (e && typeof e === 'object') ? { name: e.name, label: e.label || '', file: e.file || '' } : String(e || '')).filter(Boolean),
  }
}
// 目录 + 运行时上报范围合并：范围只认形象真的报上来的值；没报就只给名字。
function live2dParamsWithRange() {
  const rt = new Map((LIVE2D_RUNTIME_PARAMS.params || []).map((p) => [p.id, p]))
  const cat = live2dCatalog().params
  const seen = new Set()
  const out = cat.map((p) => {
    seen.add(p.id)
    const r = rt.get(p.id)
    return r ? { id: p.id, name: p.name, group: p.group, min: r.min, max: r.max, def: r.def } : p
  })
  for (const p of LIVE2D_RUNTIME_PARAMS.params || []) {
    if (!seen.has(p.id)) out.push({ id: p.id, name: '', group: '', min: p.min, max: p.max, def: p.def })
  }
  return out
}
function live2dListPayload() {
  const cat = live2dCatalog()
  const params = live2dParamsWithRange()
  const actx = live2dActionContext()
  const lower = new Set(actx.motionGroups.map((g) => String(g || '').toLowerCase()))
  const availMotions = MOTIONS.filter((m) => lower.has(m.id.toLowerCase()))
  const seen = new Set(availMotions.map((m) => m.id.toLowerCase()))
  const extraMotions = actx.motionGroups.filter((g) => !seen.has(String(g).toLowerCase())).map((g) => ({ id: g, label: g, note: '模型自带 motion 组' }))
  const unavailableMotions = MOTIONS.filter((m) => !lower.has(m.id.toLowerCase())).map((m) => m.id)
  return {
    ok: true,
    protocolVersion: 2,
    clientConnected: (Date.now() - LIVE2D_CLIENT.at) < 5000,
    clientCapabilities: {
      connected: (Date.now() - LIVE2D_CLIENT_CAPABILITIES.at) < 5000,
      protocolVersion: Number(LIVE2D_CLIENT_CAPABILITIES.protocolVersion) || 0,
      supports: (LIVE2D_CLIENT_CAPABILITIES.supports || []).slice(),
      modelId: LIVE2D_CLIENT_CAPABILITIES.modelId || '',
      modelHash: LIVE2D_CLIENT_CAPABILITIES.modelHash || '',
    },
    freeMotion: (() => { const f = live2dFeatureFlags(); return { enabled: f.freeMotion, clipMixerEnabled: f.clipMixer, directorEnabled: f.director, contractEnabled: f.contract, workshopEnabled: f.workshop, inlineMarkersEnabled: f.inlineMarkers, lifeLayerEnabled: f.lifeLayer, rationalL0: f.rationalL0 } })(),
    ops: OPS,
    easings: EASINGS,
    motions: availMotions.concat(extraMotions),
    motionsUnavailable: unavailableMotions,
    presets: PRESETS,
    emotions: EMOTIONS,
    model: cat.model,
    expressions: cat.expressions || [],
    motionGroups: cat.groups,
    actions: allowedActions(actx),
    camera: { presets: CAMERA_PRESETS, defaults: DEFAULT_CAMERA, ranges: CAMERA_RANGES },
    stage: { defaults: DEFAULT_STAGE, ranges: STAGE_RANGES },
    params,
    paramsHaveRange: params.every((p) => Number.isFinite(p.min) && Number.isFinite(p.max)),
    hint: '小窗是相机取景框：默认 camera=bust 上半身近景；用 op=camera（preset=face/bust/half/full、zoom、x/y）换焦段或平移镜头，用 op=stage（x/y/scale）让角色在框内走近、退后、探出角落；两者可放进 perform 与动作/表情编排。表演多通道：内联标记（仅宿主已确认过滤时）、工具 action/expression/emotion/perform、复杂自由动作 op=animate（需开启）、或系统导演兜底；控制会话不再要求每轮必须调用工具。op=rig 查当前模型真实能力；op=animate 校验失败按 retry_reason 修正（每步最多 2 次）。params 可直写任意参数；hold=true 常驻覆盖，reset 清掉表演覆盖并把镜头/站位复位默认 bust。参数范围来自形象加载后的上报（未打开弹窗时只有名字与中文名）。',
  }
}
const LIVE2D_MIME = {
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.moc3': 'application/octet-stream',
}
function serveLive2dAsset(req, res) {
  try {
    const u = new URL(req.url || '/', 'http://127.0.0.1')
    let rel = decodeURIComponent(u.pathname || '')
    if (rel.indexOf('/__lysmor-companion/live2d') === 0) rel = rel.slice('/__lysmor-companion/live2d'.length)
    rel = rel.replace(/^\/+/, '')
    if (!rel) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'missing asset path' })); return }
    const file = path.resolve(LIVE2D_ASSET_DIR, rel)
    const root = path.resolve(LIVE2D_ASSET_DIR)
    if (file !== root && file.indexOf(root + path.sep) !== 0) { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'forbidden' })); return }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'not found: ' + rel })); return }
    const ext = path.extname(file).toLowerCase()
    const buf = fs.readFileSync(file)
    res.writeHead(200, { 'content-type': LIVE2D_MIME[ext] || 'application/octet-stream', 'content-length': String(buf.length), 'cache-control': 'private, max-age=300' })
    res.end(buf)
  } catch (e) {
    res.writeHead(500, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, error: String((e && e.message) || e) }))
  }
}

export function apply(ctx) {
  // ---- endpoint discovery (cached; re-run on failure) ----
  let base = null
  let baseInflight = null
  async function withBase() {
    if (base) return base
    // M-5：冷启动/热重载后 fetchL2 与 recall 并发调用时共享同一次 discovery（single-flight）。
    if (baseInflight) return baseInflight
    baseInflight = (async () => {
      let pref = 0
      try { pref = Number((loadConfig().bridge || {}).port) || 0 } catch { pref = 0 }
      const got = await discoverEndpoint((m) => safeLog('info', m), { preferredPort: pref })
      if (!base) base = got
      return got
    })()
    try {
      return await baseInflight
    } finally {
      baseInflight = null
    }
  }
  // G6：「桥接令牌」配置项以前完全是摆设（bridge.token 零读取）——鱼脑一开 token，桥全部 401 且被吞成黄灯。
  const tokenOf = async () => {
    let t = ''
    try { t = await resolveToken(ctx) } catch { t = '' }
    if (t) return t
    try { return String((loadConfig().bridge || {}).token || '') } catch { return '' }
  }
  const OUTBOX_DIR = path.join(STATE_DIR, 'outbox')
  const HELD_DIR = path.join(STATE_DIR, 'held')
  const LOCAL_PROTO = { protocolVersion: LOCAL_PROTOCOL_VERSION, schemaVersion: LOCAL_SCHEMA_VERSION }
  // M4-3 §5.8：协议状态机 + 独立 held 队列（与 outbox 同根 STATE_DIR/held；不占 outbox 游标、不过期）。
  const proto = createProtocolState(LOCAL_PROTO, { now: Date.now })
  let held = null
  try {
    held = createHeldStore({
      dir: HELD_DIR,
      log: (lvl, msg) => { try { if (safeLogRef) safeLogRef(lvl, msg) } catch {} },
    })
  } catch (e) { try { if (safeLogRef) safeLogRef('warn', '[lysmor] held 初始化失败：' + String((e && e.message) || e)) } catch {} }
  const heldSnapshot = () => {
    if (!held) return { count: 0, bytes: 0, oldestAt: null, newestAt: null, warn: false, reasons: [], dead: 0, lastError: null, disabled: true }
    try { return held.scan() }
    catch (e) { return { count: 0, bytes: 0, oldestAt: null, newestAt: null, warn: true, reasons: ['error'], dead: 0, lastError: String((e && e.message) || e), error: String((e && e.message) || e) } }
  }
  function protocolSnapshot() {
    const st = proto.get()
    const hs = heldSnapshot()
    return {
      compatible: st.compatible,
      reason: st.reason,
      local: st.local,
      remote: st.remote,
      checkedAt: st.checkedAt,
      error: st.error || null,
      held: {
        count: hs.count, bytes: hs.bytes, oldestAt: hs.oldestAt || null, newestAt: hs.newestAt || null,
        warn: !!hs.warn, reasons: hs.reasons || [],
        dead: hs.dead || 0, lastError: hs.lastError || null,
        lastErrorClass: hs.lastErrorClass || null, lastErrorStatus: hs.lastErrorStatus == null ? null : hs.lastErrorStatus,
        lastErrorAt: hs.lastErrorAt || null,
      },
    }
  }
  let handshakeInflight = null
  async function runHandshake(opts) {
    // M4-3 M-4：自动握手跳过只认线下替身显式挂在 ctx 上的内部标志（harness 设置），
    // 不认进程 env；真实宿主即使误设 LYSMOR_TEST_HOOKS=1 也照常自动握手，无法绕过 held 路由。
    if (opts && opts.auto && ctx.__lysmorTestHooks === true) return proto.get()
    if (handshakeInflight) return handshakeInflight
    handshakeInflight = (async () => {
      try {
        const b = await withBase()
        const t = await tokenOf()
        const res = await handshake(b, t)
        const st = proto.update(res)
        if (st.compatible && held) {
          try {
            if (held.scan().count > 0) {
              const rep = await held.replay({ send: (rec) => postTurn(b, t, rec) })
              if (rep && rep.sent) { try { safeLogRef && safeLogRef('info', '[lysmor] held 补投 ' + rep.sent + ' 条') } catch {} }
              if (rep && rep.failed) { try { safeLogRef && safeLogRef('warn', '[lysmor] held 补投停在失败条目：' + String(rep.error || '').slice(0, 160)) } catch {} }
            }
          } catch (e) { try { safeLogRef && safeLogRef('warn', '[lysmor] held 补投失败：' + String((e && e.message) || e).slice(0, 160)) } catch {} }
        }
      } catch (e) {
        proto.update({ compatible: false, reason: 'unreachable', remote: null, local: LOCAL_PROTO, error: String((e && e.message) || e) })
      }
      return proto.get()
    })()
    try { return await handshakeInflight } finally { handshakeInflight = null }
  }
  let outbox = null
  try {
    outbox = createOutbox({
      dir: OUTBOX_DIR,
      held,
      log: (lvl, msg) => { try { if (safeLogRef) safeLogRef(lvl, msg) } catch {} },
      send: async (rec) => {
        // 启动后首次发送前若握手尚未完成，先补一次握手，避免旧版本鱼脑在握手竞态窗口里收到写请求。
        if (proto.get().checkedAt == null) { try { await runHandshake({ auto: true }) } catch { /* 离线按四类错误重试 */ } }
        // 协议不匹配（version）时抛特殊错误：outbox 分类为 version → 转 held，不占队头。
        if (proto.shouldHold()) {
          const err = new Error('E_VERSION_MISMATCH')
          err.class = 'version'
          err.code = 'E_VERSION_MISMATCH'
          throw err
        }
        const b = await withBase()
        const t = await tokenOf()
        return await postTurn(b, t, rec)
      },
    })
  } catch (e) { try { if (safeLogRef) safeLogRef('warn', '[lysmor] outbox 初始化失败（降级为直接写回）：' + String((e && e.message) || e)) } catch {} }
  const breaker = createBreaker({})
  let coldStartDone = false
  const staleFile = (name) => path.join(STATE_DIR, 'cache', name)
  const hhmm = (at) => {
    const d = new Date(Number(at) || Date.now())
    const pad = (n) => String(n).padStart(2, '0')
    return pad(d.getHours()) + ':' + pad(d.getMinutes())
  }
  if (outbox) outbox.kick()
  // 启动握手（延后到 apply 同步段结束，确保 safeLogRef 已挂载）；定时/健康检查也会再次握手。
  try { const t0 = setTimeout(() => { void runHandshake({ auto: true }) }, 0); if (t0 && typeof t0.unref === 'function') t0.unref() } catch { /* ignore */ }

  async function bridgeCall(fn, label) {
    try {
      const b = await withBase()
      const token = await tokenOf()
      return await fn(b, token)
    } catch (e) {
      base = null // force re-discovery next call (INT-001 recovery)
      const err = new Error(label + ' failed: ' + (e?.message || e))
      err.kind = 'bridge_error'
      throw err
    }
  }

  // ---- per-session store + scoped prompt section (isolation + rational mode) ----
  // deliverError 单独一条通道：以前投递失败写进 pollError，而健康检查成功时会把
  // pollError 清空（if (cache.health) cache.pollError = null）——「她发了但没人收到」
  // 的痕迹就这么被抹掉了。投递失败必须独立可见。
  const cache = { health: null, today: null, push: [], pollError: null, deliverError: null, pollOkAt: null, life: null, memory: null, injections: [], fishSyncError: null }
  // P0-3 cue：鱼脑只发「为什么说」（结构化），正文一律由 DSH 会话生成。冷却/让位状态落盘，重启不清零。
  const CUE_STATE_FILE = path.join(STATE_DIR, 'cue-state.json')
  const readCueState = () => { try { return JSON.parse(fs.readFileSync(CUE_STATE_FILE, 'utf8')) } catch { return null } }
  const cueGate = createCueGate({
    init: readCueState(),
    persist: (st) => { try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(CUE_STATE_FILE, JSON.stringify(Object.assign({ savedAt: Date.now() }, st)), 'utf8') } catch { /* 冷却状态写失败只影响重启后的冷却精度，不影响本次投递 */ } },
  })
  cache.cue = { received: 0, fired: 0, deferred: { yield: 0, ttl: 0, cooldown: 0 }, legacy: 0, invalid: 0, duplicate: 0, pending: 0, lastAt: null, lastReason: null, lastKind: null, lastSid: null }
  // P0-9：代理路由的用途计数（design §3.7.2：只允许非对话用途；dialogue 直接拒绝）。
  cache.llmProxy = { calls: 0, byPurpose: {}, rejected: 0, lastAt: null }
  // 轮次进行中（让位判定）。宿主取消/异常路径可能不触发 turn-stopping，故带 120s 兜底窗口。
  const turnStarted = new Map()
  const TURN_ACTIVE_MS = 120 * 1000
  // ---- M1-3 插话接线状态（进程内，不落盘）----
  // 最小工作状态：turn/start 重置、tool/call→toolRunning、tool/result→false、assistant-stream→streaming、turn/end 重置。
  const workStates = new Map()
  // M1-3 X9：已收到 turn/end 的会话（空闲轮）；turn/start 清除。未见过事件的会话不在集合（idle 未知→保持旧 cancel 行为）。
  const idleSessions = new Set()
  // 旧最小 digest 兜底（兼容/诊断保留）：M2-3 起 digestFor 由 progressProjector.digest 提供，不再读此表；不落盘。
  const sayDigests = new Map()
  const sayDiag = { abortEvents: 0, afterStopCalled: 0, afterStopSkipped: 0 }
  let sayService = null
  // v4 通话可见分支（懒初始化在此声明，避免早期事件回调触碰 TDZ；apply 内分支块赋值）。
  let branchHost = null
  let branchManager = null
  // 全局通话控制面（createCallHub 在 apply 内赋值；函数声明/工具/路由按运行时取用）。
  let callHub = null
  let cleanupCallDelegations = null
  // 唯一源暴露策略适配器（mountExposureTools 在 apply 内赋值；状态写入后经 syncExposure* 立即重算）。
  let exposurePolicy = null
  // ---- M3-4 通话旁路线 T 接线状态（进程内；映射落盘 STATE_DIR/talk-lane.json）----
  const talkParentOf = new Map()   // talkSessionId -> bound parent sid
  let talkLane = null
  let talkLaneStale = false       // hangup 后旧 lane 的 closedSessions 不可再复用：下次 ensure 重建
  let talkEnsurePending = null
  cache.talk = { enabled: false, carrier: 'O4', fallback: true, ok: false, reasons: [], talkSessionId: null }
  // M2-3：唯一进度投影器（设计 §5.5 / §3.2 / §3.5 / §3.7）；纯内存、只读事件元数据、不读 arguments/content。
  const progressProjector = createProgressProjector()
  // 投影事件并「变更即推」work/state；失败只吞掉投影，不影响既有 session/event 处理。
  function projectProgress(sid, event) {
    try {
      if (isTalkActive(sid)) return null
      const r = progressProjector.onEvent(sid, event)
      if (r && r.stateChanged) {
        const payload = progressProjector.statePayload(sid)
        if (payload) eventBus.publish({ session: sid, lane: 'work', type: 'work/state', payload })
      }
      return r
    } catch { return null }
  }
  // 轮次写回去重表：sid|turn -> 最近一次写盘时间（TTL 5 分钟）；turn-stopping 与 turn/end(aborted) 共用。
  const writebackDone = new Map()
  const abortHandled = new Map()
  const WRITEBACK_TTL_MS = 5 * 60 * 1000
  const isTurnActive = (sid) => { const at = turnStarted.get(sid); return Number.isFinite(at) && (Date.now() - at) < TURN_ACTIVE_MS }
  // 主动投递后紧接着那一轮 turn-stopping 的记账标 source=proactive（consolidate 防自激的输入）。
  const proactivePending = new Map()
  // P0-8 与 OpenAI Realtime 对齐：它用 conversation.item.truncate 把没播出去的部分从历史里删掉；
  // 本设计不改写历史（DSH session 是事实源），改为下一轮一次性告知她只念到哪，避免她以为全说完了。
  const lastInterrupt = new Map()
  function interruptNote(sid) {
    const it = lastInterrupt.get(sid)
    if (!it) return ''
    lastInterrupt.delete(sid)
    if (Date.now() - it.at > 10 * 60 * 1000) return ''
    const sec = (Math.max(0, Number(it.ms) || 0) / 1000).toFixed(1)
    return contextText('ctx.volatile.interrupt-note', { sec }, { scope: 'bound' })
  }
  const isCallActive = (sid) => { try { return leaseLive() && callLease.sid === sid } catch { return false } }
  // 注入审计：记录最近 40 次实际渲染（section 稳定前缀 / pre-step volatile），供「人格」页签与测试取证。
  const recordInjection = (kind, sid, text, extra) => {
    const chars = String(text || '').length
    const ex = extra && typeof extra === 'object' ? extra : {}
    const entryIds = Array.isArray(ex.entryIds) ? Array.from(new Set(ex.entryIds.filter((x) => typeof x === 'string' && x))) : []
    // §5.7 审计只记元数据（entryIds/chars/hash/turn/session/source），不保存注入正文；正文只存在于当次请求。
    const row = { at: Date.now(), kind, session: sid || '', chars, hash: textFingerprint(text), manifestVersion: EXPOSURE_MANIFEST.manifestVersion, manifestHash: EXPOSURE_MANIFEST.manifestHash, entryIds }
    if (ex.turn !== undefined) row.turn = ex.turn
    if (ex.scope) row.scope = ex.scope
    if (ex.source) row.source = ex.source
    cache.injections.push(row)
    if (cache.injections.length > 40) cache.injections.splice(0, cache.injections.length - 40)
    try {
      const meta = { manifestVersion: row.manifestVersion, entryIds: entryIds.slice(), channel: 'injected:' + kind, scope: String(row.scope || 'bound'), chars, hash: row.hash, at: row.at, turn: row.turn, session: row.session }
      if (row.source) meta.source = row.source
      recordExposure(meta)
    } catch {}
  }
  // M2 全表面审计：aux/TTS/context 的 recordExposure 统一汇入主注入账本（仅元数据，无正文）；主注入仍由 recordInjection 直接记录，避免重复。
  const auditSink = (meta) => {
    try {
      if (!meta || typeof meta !== 'object') return meta
      const channel = String(meta.channel || '')
      if (channel.startsWith('injected:')) return meta
      const row = Object.assign({}, meta)
      if (!Array.isArray(row.entryIds)) row.entryIds = []
      if (!row.kind) row.kind = channel.startsWith('tts:') ? 'tts' : (channel === 'agent-context' ? 'context' : 'aux')
      if (!row.session) row.session = ''
      cache.injections.push(row)
      if (cache.injections.length > 40) cache.injections.splice(0, cache.injections.length - 40)
      return row
    } catch { return meta }
  }
  try { setAuditSink(auditSink) } catch {}
  try { if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { if (getAuditSink() === auditSink) setAuditSink(null) } catch {} }, 'lysmor-companion: exposure audit sink') } catch {}
  // 诊断日志绝不允许反向影响主流程：宿主 ctx.console.warn 非可调用值时会抛 TypeError，
  // setInterval 回调内未捕获异常会直接打死宿主进程（本轮 dsh web 实测踩到），故逐级兜底。
  const safeLog = (level, msg) => {
    try { const fn = ctx.console?.[level]; if (typeof fn === 'function') fn.call(ctx.console, msg) } catch {}
    try { if (level !== 'info' && typeof ctx.console?.info === 'function') ctx.console.info(msg) } catch {}
  } // refreshed by poller; section renders sync; push=recent proactive messages (v0.3 panel)
  // ---- 社交声纹侧车接线：只转发脱敏的一次性 token / 文本与会话生命周期，失败绝不阻塞通话 ----
  // 侧车 base 从既有 speaker.serviceUrl 推导（仅合法 loopback http(s)）：剥掉 /verify /diarize 等端点后缀，保留协议/端口/前缀。
  function speakerSidecarBase(rawUrl) {
    try {
      if (!isValidSpeakerServiceUrl(rawUrl)) return ''
      const u = new URL(String(rawUrl).trim())
      let p = String(u.pathname || '').replace(/\/+$/, '')
      p = p.replace(/\/(?:verify|diarize|embed|call\/(?:open|end|utterance|status|confirm|reject))$/i, '')
      p = p.replace(/\/+$/, '')
      u.pathname = p || '/'
      u.search = ''
      u.hash = ''
      return u.toString().replace(/\/+$/, '')
    } catch { return '' }
  }
  function speakerSidecarConfig() {
    try {
      const cfg = loadConfig()
      const ad = cfg && cfg.addressee && typeof cfg.addressee === 'object' ? cfg.addressee : null
      const sp = ad && ad.speaker && typeof ad.speaker === 'object' ? ad.speaker : null
      if (!sp) return null
      const base = speakerSidecarBase(sp.serviceUrl)
      if (!base) return null
      return { base, token: typeof sp.serviceToken === 'string' ? sp.serviceToken : '' }
    } catch { return null }
  }
  async function speakerSidecarRequest(pathname, payload, timeoutMs) {
    const sc = speakerSidecarConfig()
    if (!sc) return { ok: false, unavailable: true, code: 'not_configured' }
    const ac = new AbortController()
    let timer = null
    let logged = false
    try {
      const budget = Number.isFinite(timeoutMs) ? Math.min(10000, Math.max(50, Math.round(timeoutMs))) : 1200
      timer = setTimeout(() => { try { ac.abort() } catch {} }, budget)
      try { if (timer && typeof timer.unref === 'function') timer.unref() } catch {}
      const headers = { 'content-type': 'application/json' }
      if (sc.token) headers.authorization = 'Bearer ' + sc.token
      const r = await fetch(sc.base + pathname, { method: 'POST', headers, body: JSON.stringify(payload || {}), redirect: 'error', signal: ac.signal })
      if (!r || !r.ok) throw new Error('http_' + (r && r.status ? r.status : 'error'))
      const ab = await r.arrayBuffer()
      if (!ab || ab.byteLength > 262144) throw new Error('response_too_large')
      let data = null
      try { data = JSON.parse(Buffer.from(ab).toString('utf8')) } catch { throw new Error('bad_json') }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('bad_payload')
      if (data.ok !== true) {
        const code = data && typeof data.code === 'string' ? data.code.slice(0, 64) : 'not_ok'
        try { safeLog('warn', '[lysmor-social] 侧车 ' + pathname + ' 调用失败：' + code) } catch {}
        logged = true
        return { ok: false, unavailable: false, code, data }
      }
      return { ok: true, data }
    } catch (e) {
      if (!logged) { try { safeLog('warn', '[lysmor-social] 侧车 ' + pathname + ' 调用失败：' + String((e && e.message) || e || 'error').slice(0, 120)) } catch {} }
      return { ok: false, unavailable: true, code: String((e && e.message) || 'error').slice(0, 64) }
    } finally {
      if (timer) { try { clearTimeout(timer) } catch {} }
      try { ac.abort() } catch {}
    }
  }
  async function speakerSidecarPost(pathname, payload, timeoutMs) {
    const r = await speakerSidecarRequest(pathname, payload, timeoutMs)
    return r.ok ? r.data : null
  }
  const sidecarOpenState = new Map()
  const sidecarEndState = new Map()
  function sidecarOpenCall(callId, sessionId) {
    try {
      const cid = typeof callId === 'string' ? callId.trim().slice(0, 200) : ''
      if (!cid) return
      const cur = sidecarOpenState.get(cid)
      if (cur && (cur.status === 'opening' || cur.status === 'opened')) return
      if (cur && cur.status === 'failed' && cur.attempts >= 2) return
      const entry = { status: 'opening', attempts: (cur && cur.attempts ? cur.attempts : 0) + 1 }
      sidecarOpenState.set(cid, entry)
      while (sidecarOpenState.size > 256) { try { sidecarOpenState.delete(sidecarOpenState.keys().next().value) } catch { break } }
      const sid = typeof sessionId === 'string' ? sessionId.slice(0, 200) : ''
      // fire-and-forget：不 await，不阻塞 callHub 队列/请求处理。
      Promise.resolve().then(async () => {
        let res = null
        try { res = await speakerSidecarPost('/call/open', { call_id: cid, session_id: sid }, 1200) } catch { res = null }
        if (sidecarOpenState.get(cid) !== entry) return
        entry.status = res && res.ok === true ? 'opened' : 'failed'
      }).catch(() => { if (sidecarOpenState.get(cid) === entry) entry.status = 'failed' })
    } catch {}
  }
  function sidecarEndCall(callId) {
    try {
      const cid = typeof callId === 'string' ? callId.trim().slice(0, 200) : ''
      if (!cid) return
      if (sidecarEndState.has(cid)) return
      sidecarEndState.set(cid, 'sending')
      while (sidecarEndState.size > 256) { try { sidecarEndState.delete(sidecarEndState.keys().next().value) } catch { break } }
      Promise.resolve().then(async () => {
        try { await speakerSidecarPost('/call/end', { call_id: cid }, 1200) } catch {}
        try { sidecarOpenState.delete(cid) } catch {}
        if (sidecarEndState.get(cid) === 'sending') sidecarEndState.set(cid, 'sent')
      }).catch(() => { try { sidecarOpenState.delete(cid) } catch {}; if (sidecarEndState.get(cid) === 'sending') sidecarEndState.set(cid, 'sent') })
    } catch {}
  }
  function sidecarCallIdOf(raw) {
    try {
      if (typeof raw !== 'string') return ''
      const s = raw.trim()
      return s && s.length <= 120 ? s : ''
    } catch { return '' }
  }
  function buildSocialSummary(result) {
    try {
      const r = result && typeof result === 'object' ? result : {}
      const l = r.label && typeof r.label === 'object' && !Array.isArray(r.label) ? r.label : {}
      const pickStr = (vals, max) => {
        for (const v of vals) { if (typeof v === 'string' && v) return v.slice(0, max) }
        return null
      }
      const rawCertainty = l.certainty != null ? l.certainty : r.certainty
      const certainty = typeof rawCertainty === 'number' && Number.isFinite(rawCertainty)
        ? rawCertainty
        : (typeof rawCertainty === 'string' && rawCertainty ? rawCertainty.slice(0, 40) : null)
      return {
        kind: pickStr([l.kind, r.kind], 40),
        text: pickStr([l.text, typeof l.label === 'string' ? l.label : '', r.text], 200),
        person_id: pickStr([l.person_id, r.person_id], 120),
        template_id: pickStr([l.template_id, r.template_id], 120),
        certainty,
        decision: pickStr([l.decision, r.decision], 40),
        reason: pickStr([l.reason, r.reason], 80),
      }
    } catch { return null }
  }
  safeLogRef = safeLog // 让模块级 savePushCursor 也能留痕（游标落盘失败不许静默）
  // 注入用的本机数据根：配置（含 bridge.fishRuntimeDir）可能被「配置」页签改写，故渲染与轮询都重算。
  const dataRoots = () => {
    try {
      const c = loadConfig()
      const fishRuntimeDir = String((c.bridge && c.bridge.fishRuntimeDir) || '')
      return { repoRoot: path.resolve(fishRuntimeDir, '..', '..'), fishRuntimeDir }
  } catch { return {} }
  }
  // E10：服务端已知的 owner id（只读社交快照）；用于核对侧车确认匹配的人是不是主人。
  function socialOwnerId() {
    try {
      const read = readSocialSnapshot(dataRoots())
      if (!read || !read.ok || !read.snapshot) return ''
      const snap = read.snapshot
      if (typeof snap.owner_id === 'string' && snap.owner_id.trim()) return snap.owner_id.trim()
      const owner = resolveOwner(snap)
      return owner && typeof owner.addressee === 'string' ? owner.addressee : ''
    } catch { return '' }
  }
  // ---- M4-4b：健康自检四态服务（§5.11） + 统一路由守卫（§5.12）----
  // 默认探针在这里注入真实依赖；纯逻辑在 src/sys/health.js（可单测）。
  let fishHealthInflight = null
  let fishHealthLast = { at: 0, value: null }
  const fetchFishHealthForProbe = async (force = false) => {
    if (!force && fishHealthLast.value && (Date.now() - fishHealthLast.at) < 500) return fishHealthLast.value
    if (fishHealthInflight) return fishHealthInflight
    fishHealthInflight = (async () => {
      let cfg = {}
      try { cfg = loadConfig() } catch { cfg = {} }
      const envPort = process.env.FISH_STANDALONE_PORT || process.env.LYSMOR_FISH_PORT
      const port = Number(envPort || (cfg.bridge && cfg.bridge.port) || 8791)
      const baseUrl = base || ('http://127.0.0.1:' + port)
      let token = ''
      try { token = await tokenOf() } catch { token = '' }
      const ac = new AbortController()
      const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, 1200)
      let out = null
      try {
        const headers = token ? { authorization: 'Bearer ' + token } : {}
        const r = await fetch(baseUrl + '/api/health', { headers, signal: ac.signal })
        if (!r || !r.ok) {
          const st = Number(r && r.status) || 0
          const code = st >= 500 ? 'http-5xx' : (st >= 400 ? 'http-4xx' : 'probe-error')
          out = { ok: false, code, detail: 'fish health HTTP ' + st }
        } else {
          let hb = null
          try { hb = await r.json() } catch { hb = null }
          if (!hb || typeof hb !== 'object') out = { ok: false, code: 'probe-error', detail: 'fish health bad JSON' }
          else {
            const remote = parseHealth(hb)
            if (!remote.ok) out = { ok: false, code: 'probe-error', detail: 'fish health not ok' }
            else if (hb.mode && hb.mode !== 'standalone') out = { ok: false, code: 'probe-error', detail: 'fish mode mismatch: ' + String(hb.mode) }
            else if (!compatible(LOCAL_PROTO, remote)) {
              out = { ok: false, degraded: true, code: 'version', protocolVersion: remote.protocolVersion, detail: 'protocol/schema mismatch (local ' + LOCAL_PROTOCOL_VERSION + '/' + LOCAL_SCHEMA_VERSION + ', remote ' + String(remote.protocolVersion) + '/' + String(remote.schemaVersion) + ')' }
            } else out = { ok: true, protocolVersion: remote.protocolVersion, detail: 'mode=standalone' }
          }
        }
      } catch (e) {
        const name = String((e && e.name) || '')
        const code = String((e && e.code) || '')
        const causeCode = String((e && e.cause && e.cause.code) || '')
        const msg = String((e && e.message) || e || '')
        if (name === 'AbortError' || name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || causeCode === 'ETIMEDOUT' || /abort|timeout|timed out/i.test(msg)) {
          out = { ok: false, code: 'timeout', detail: 'fish health timed out' }
        } else {
          out = { ok: false, code: 'refused', detail: 'fish health unreachable: ' + (msg || 'fetch failed').slice(0, 120) }
        }
      } finally { clearTimeout(timer) }
      fishHealthLast = { at: Date.now(), value: out }
      // M3：任何一次 bridge 探测得到 refused 都触发/续上退避重试（启动自检、重试回调、按需 /sys/health 同一路径）；
      // 成功则重置退避计数。scheduleBridgeRetry/bridgeRetry 在本作用域稍后定义，运行期调用时已初始化。
      try {
        if (out && out.code === 'refused') scheduleBridgeRetry()
        else if (out && out.ok) bridgeRetry.reset()
      } catch { /* ignore */ }
      return out
    })()
    try { return await fishHealthInflight } finally { fishHealthInflight = null }
  }
  const memoryHealthProbe = {
    face: 'memory',
    run: async () => {
      let cfg = {}
      try { cfg = loadConfig() } catch { cfg = {} }
      const fishRoot = String((cfg.bridge && cfg.bridge.fishRuntimeDir) || '')
      const repoRoot = fishRoot ? path.resolve(fishRoot, '..', '..') : ''
      // H1：记忆面只看本地 livingmemory.db 是否真的可读；LYSMOR_MEMORY_DB 可显式指定库路径（测试可注入不存在路径，
      // 此时不再回落其它候选）。鱼脑 /api/health 正常不能替代本地记忆可读性。
      const envDb = String(process.env.LYSMOR_MEMORY_DB || '').trim()
      let mem = null
      try {
        mem = envDb
          ? readMemoryContext({ limit: 1, dbPath: path.resolve(envDb) })
          : readMemoryContext({ limit: 1, repoRoot, fishRuntimeDir: fishRoot })
      } catch (e) { mem = { ok: false, error: String((e && e.message) || e) } }
      if (mem && mem.ok) return { ok: true, detail: 'livingmemory.db readable' }
      const memErr = String((mem && mem.error) || 'livingmemory.db unavailable').slice(0, 200)
      // 本地库不可读 → unknown（无法判定记忆面），进 skippedChecks（'memory: memory-unreadable'）与 findings；
      // 绝不 fallback 成鱼脑 health ok 冒充 memory ok。
      return { ok: false, unknown: true, code: 'memory-unreadable', reason: 'memory-unreadable', detail: memErr }
    },
  }
  const healthService = createHealthService({
    now: Date.now,
    cacheMs: 2000,
    timeoutMs: 1500,
    protocolVersion: LOCAL_PROTOCOL_VERSION,
    getWarnings: () => {
      const out = []
      try {
        const ps = protocolSnapshot()
        if (ps && ps.held && ps.held.warn) out.push('protocol.held.warn: count=' + ps.held.count + ' reasons=' + ((ps.held.reasons || []).join(',') || 'warn'))
        if (ps && ps.compatible === false && ps.reason === 'version') out.push('protocol: version mismatch (version)')
      } catch { /* ignore */ }
      try { const f = configFault(); if (f) out.push('config: ' + String(f.stage || 'fault')) } catch { /* ignore */ }
      return out
    },
    probes: [
      { face: 'bridge', run: () => fetchFishHealthForProbe() },
      {
        face: 'voice',
        run: async () => {
          let cfg = {}
          try { cfg = loadConfig() } catch { return { ok: false, skipped: true, code: 'config-missing', reason: 'config-missing' } }
          const v = cfg.voice || {}
          if (v.enabled !== true) return { ok: false, skipped: true, code: 'config-missing', reason: 'disabled' }
          if (!String(v.apiKey || '').trim()) return { ok: false, skipped: true, code: 'config-missing', reason: 'api-key-missing' }
          return { ok: true, detail: 'configured (no tts request made)' }
        },
      },
      memoryHealthProbe,
      {
        face: 'presence',
        run: async () => {
          const modelFile = path.join(LIVE2D_MODEL_DIR, 'c_0120.model3.json')
          const mocFile = path.join(LIVE2D_MODEL_DIR, 'c_0120.moc3')
          const primaryModel = path.join(LIVE2D_MODEL_DIR, 'model.model3.json')
          const primaryMoc = path.join(LIVE2D_MODEL_DIR, 'model.moc3')
          const fallbackModel = path.join(LIVE2D_ASSET_DIR, 'model', 'c_0120.model3.json')
          const fallbackMoc = path.join(LIVE2D_ASSET_DIR, 'model', 'c_0120.moc3')
          if (fs.existsSync(primaryModel) && fs.existsSync(primaryMoc)) return { ok: true, detail: 'live2d temporary model present (deepseek-niang)' }
          if (fs.existsSync(fallbackModel) && fs.existsSync(fallbackMoc)) return { ok: true, detail: 'live2d fallback model present (c_0120)' }
          return { ok: false, skipped: true, code: 'not-installed', reason: 'model not installed' }
        },
      },
    ],
  })
  const routeGuard = createRouteGuard({
    token: () => {
      const out = []
      const envT = String(process.env.LYSMOR_COMPANION_TOKEN || '').trim()
      if (envT) out.push(envT)
      try { const cfg = loadConfig(); const cfgT = String((cfg.bridge && cfg.bridge.token) || '').trim(); if (cfgT) out.push(cfgT) } catch { /* ignore */ }
      return out
    },
    now: Date.now,
    onError: (e) => {
      try { healthService.recordIncident(e) } catch { /* ignore */ }
      try { safeLog('warn', '[lysmor] route guard fail-closed: ' + String((e && e.message) || e).slice(0, 160)) } catch { /* ignore */ }
    },
  })
  // ---- M4-4b M3：启动自检 + bridge refused 有界退避重试（默认 1s/2s/4s/8s/16s/30s 封顶，最多 6 次）----
  // 纯逻辑在 health.js 的 createBackoffRetrier（可注入 timer 单测）；这里用真实定时器并 unref，ctx.effect 的
  // dispose 清理在途定时器。env 仅用于线下/测试调参：LYSMOR_HEALTH_RETRY_BASE_MS / _MAX_DELAY_MS /
  // _MAX_ATTEMPTS 与 LYSMOR_STARTUP_CHECK_DELAY_MS；线上不设即默认值。
  const envPositive = (name, fallback) => { const n = Number(process.env[name]); return Number.isFinite(n) && n > 0 ? n : fallback }
  const bridgeRetry = createBackoffRetrier({
    baseMs: envPositive('LYSMOR_HEALTH_RETRY_BASE_MS', 1000),
    maxDelayMs: envPositive('LYSMOR_HEALTH_RETRY_MAX_DELAY_MS', 30000),
    maxAttempts: envPositive('LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS', 6),
  })
  let healthDisposed = false
  let startupHealthTimer = null
  const scheduleBridgeRetry = () => {
    if (healthDisposed) return
    bridgeRetry.schedule(async () => {
      if (healthDisposed) return
      let probe = null
      try { probe = await fetchFishHealthForProbe(true) } catch { probe = null }
      if (healthDisposed) return
      if (probe && probe.ok) {
        bridgeRetry.reset()
        healthService.invalidate()
        try { await healthService.check() } catch { /* ignore */ }
        return
      }
      if (probe && probe.code === 'refused') scheduleBridgeRetry()
    })
  }
  const runStartupHealthCheck = () => {
    if (healthDisposed) return
    Promise.resolve().then(() => healthService.check()).then((result) => {
      if (healthDisposed || !result) return
      const bf = Array.isArray(result.findings) ? result.findings.find((f) => f.face === 'bridge') : null
      if (bf && bf.status === 'failed' && bf.code === 'refused') scheduleBridgeRetry()
    }).catch(() => { /* 启动自检失败不影响宿主 */ })
  }
  try {
    ctx.effect(() => () => {
      healthDisposed = true
      if (startupHealthTimer) { try { clearTimeout(startupHealthTimer) } catch { /* ignore */ } startupHealthTimer = null }
      bridgeRetry.stop()
      healthService.invalidate()
    }, 'lysmor-companion: health self-check retry')
  } catch { /* 老宿主无 effect：unref 定时器随进程退出 */ }
  // ---- M4-1：W 线上下文装配器（§5.6 / M3-5 H-1）----
  // 整个 apply 生命周期只建一个实例，使用 assembler 默认的真实单调时钟（绝不注入冻结/慢时钟，L-3 新-01）。
  // fetchL1/fetchL2/recall 都是薄适配器：失败一律抛错/返回非对象，让 assembler 记 degraded 并诚实降级；
  // stale 回退只由旧路径（context.assemblerEnabled=false）使用，新路径不在这里吞错。
  const compactionPending = new Set()
  // 仅外补 L1 的会话集合（M-1）：前缀未 prime / 未绑定时每个会话只补一次 L1；compaction 后清除。
  const l1Injected = new Set()
  const l1InjectedVersion = new Map()
  // L-3：统一 camelCase 一套计数键（/voice/timings 的 context 直接暴露这组；不再维护重复别名）。
  const contextStats = { prestepCalls: 0, prestepDegraded: 0, recallFail: 0, prefetches: 0 }
  const assembler = createAssembler({
    // L-1：内部 deadline 280ms，给定时器/调度过冲留余量，使整步墙钟 ≤300ms。
    stepBudgetMs: 280,
    // H-1：拆开 L1 人格与契约（contract = USAGE_RULES），让 fitL1 的契约保护生效。
    fetchL1: (session) => {
      const p = buildSectionParts({ ...dataRoots(), cache })
      const entryIds = []
      if (p.persona) entryIds.push(RENDER_IDS.personaCard)
      if (p.rules) entryIds.push(RENDER_IDS.usageRules)
      return { persona: p.persona, contract: p.rules, entryIds }
    },
    fetchL2: async (session, l2ctx) => {
      const ctxInfo = l2ctx && typeof l2ctx === 'object' ? l2ctx : {}
      const text = String(ctxInfo.liveText || ctxInfo.partialText || '')
      const b = await withBase()
      if (!breaker.allow(b)) throw new Error('breaker open')
      const token = await tokenOf()
      const fragment = await promptFragment(b, token, text)
      if (!fragment || typeof fragment !== 'object' || fragment.ok === false) throw new Error('prompt-fragment unavailable')
      const parts = buildVolatileParts({ ...dataRoots(), cache })
      writeStale(staleFile('fragment.json'), fragment)
      // H-2/M-6/M-7（对 §5.6-1 的预算细化）：八段按语义拆分，互不挤占。
      // life=紧凑生命/情绪摘要；relation=fragment.address；moment=危机/情绪/活动/时间锚/表现约束 + 快照剩余预算；
      // memory=召回 items（assembler 只放召回）；memoryBase=基础记忆摘要（renderMemoryContext 单独一段）。
      const relation = typeof fragment.address === 'string' ? fragment.address.trim() : ''
      const snapshot = String(parts.snapshot || '').trim()
      const momentInfo = renderMomentSummary(fragment, snapshot, BUDGETS.moment)
      const lifeText = compactLifeSummary(parts.raw && parts.raw.life)
      const memoryBase = parts.memory || ''
      const entryIds = []
      if (lifeText) entryIds.push(RENDER_IDS.lifeCompact)
      for (const id of momentInfo.entryIds) if (!entryIds.includes(id)) entryIds.push(id)
      if (memoryBase) entryIds.push(RENDER_IDS.memoryDigest)
      // callState/note/interjection 目前无生产源，留空。
      return {
        life: lifeText,
        relation,
        moment: momentInfo.text,
        memoryBase,
        callState: '',
        note: '',
        interjection: '',
        entryIds,
      }
    },
    recall: async (session, text) => {
      const b = await withBase()
      if (!breaker.allow(b)) throw new Error('breaker open')
      const token = await tokenOf()
      const r = await recallMemories(b, token, String(text || ''), 3, false)
      if (!r || typeof r !== 'object') return { ok: false }
      if (r.ok === false) return { ok: false }
      const items = Array.isArray(r.items) ? r.items : (Array.isArray(r.lines) ? r.lines : [])
      return { ok: true, items }
    },
  })
  const markCompaction = (sid) => {
    const s = String(sid || '')
    if (!s) return
    compactionPending.add(s)
    l1Injected.delete(s)
    try { assembler.noteCompaction(s) } catch { /* ignore */ }
  }
  // WP-C H1：只在 addressee 判定接受后由 sayService.onAccepted 触发（/voice/asr 与 /voice/say 入口不再预取）。
  // 只预取一个候选轮号（M-3）；currentTurn 已知：活跃轮用它；空闲/已结束则预测 n+1；未知 → 1。
  // 明显 backchannel 跳过（不产生 W pre-step）；失败静默，绝不阻塞说。
  function prefetchContext(sid, text) {
    try {
      const s = String(sid || '')
      const t = String(text || '')
      if (!s || !t.trim()) return null
      try {
        if (isTalkActive(s)) return null
        const st = (getStore() || {})[s]
        if (!st || !st.bound || st.rational) return null
      } catch { /* 状态不可读时仍可预取，失败静默 */ }
      let c = {}
      try { c = (loadConfig() || {}).context || {} } catch { c = {} }
      if (c.assemblerEnabled === false || c.prefetchEnabled === false) return null
      // M-3：明显 backchannel（嗯/好/对…）不产生 W pre-step，跳过预取避免无谓请求。
      try {
        const verdict = classifyGateRules({ text: t })
        if (verdict && verdict.route === 'backchannel') return null
      } catch { /* 规则判定失败不阻断预取 */ }
      let turn = 1
      let cur
      try { cur = sayService && typeof sayService.currentTurn === 'function' ? sayService.currentTurn(s) : undefined } catch { cur = undefined }
      const n = Number(cur)
      if (cur !== undefined && cur !== null && cur !== '' && Number.isFinite(n)) {
        let idle = false
        try { idle = idleSessions.has(s) } catch { idle = false }
        turn = idle ? n + 1 : n
      }
      contextStats.prefetches += 1
      try {
        const res = assembler.prefetch({ session: s, turn, partialText: t })
        if (res && res.promise && typeof res.promise.catch === 'function') res.promise.catch(() => {})
        return res
      } catch { return null }
    } catch { return null }
  }
  // ---- M3-4 通话旁路线 T：映射持久化 / 宿主 adapter / ensure-hangup / 上下文辅助 ----
  function mapHostSessionList(raw) {
    let arr = []
    if (Array.isArray(raw)) arr = raw
    else if (raw instanceof Map) arr = [...raw.values()]
    else if (raw && typeof raw === 'object') {
      if (Array.isArray(raw.sessions)) arr = raw.sessions
      else if (Array.isArray(raw.items)) arr = raw.items
      else if (Array.isArray(raw.list)) arr = raw.list
      else if (Array.isArray(raw.results)) arr = raw.results
      else arr = Object.values(raw)
    }
    const out = []
    for (const item of arr) {
      if (item == null) continue
      if (typeof item === 'string' || typeof item === 'number') {
        out.push({ id: String(item), origin: undefined, meta: undefined, parentSession: undefined })
        continue
      }
      if (typeof item !== 'object') continue
      const sess = item.session && typeof item.session === 'object' ? item.session : item
      const header = sess.header && typeof sess.header === 'object' ? sess.header : {}
      let meta = undefined
      if (item.meta && typeof item.meta === 'object') meta = item.meta
      else if (sess.meta && typeof sess.meta === 'object') meta = sess.meta
      else if (header.meta && typeof header.meta === 'object') meta = header.meta
      const idRaw = item.id !== undefined ? item.id : (item.sessionId !== undefined ? item.sessionId : (sess.id !== undefined ? sess.id : (header.id !== undefined ? header.id : '')))
      const id = String(idRaw == null ? '' : idRaw)
      if (!id) continue
      const origin = item.origin !== undefined ? item.origin : (sess.origin !== undefined ? sess.origin : (header.origin !== undefined ? header.origin : (meta ? meta.origin : undefined)))
      const parentRaw = item.parentSession !== undefined ? item.parentSession : (sess.parentSession !== undefined ? sess.parentSession : (header.parentSession !== undefined ? header.parentSession : (meta ? meta.parentSession : undefined)))
      out.push({ id, origin, meta, parentSession: parentRaw })
    }
    return out
  }

  function createHostTalkAdapter() {
    const getSvc = () => { try { return typeof ctx.get === 'function' ? ctx.get('agents') : null } catch { return null } }
    const adapter = {}
    const svc0 = getSvc()
    // 真实 agents.create 返回的 {agent, dispose} 句柄：挂断/探针清理都靠它，不能只依赖服务上的 dispose(id)。
    const handles = new Map()
    const makeMsgId = () => {
      try { if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return 'talk-' + globalThis.crypto.randomUUID() } catch { /* fallback */ }
      return 'talk-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    }
    const normalizeDispose = (v) => !(v === false || (v && typeof v === 'object' && (v.ok === false || v.disposed === false)))
    const assistantTextFromEvent = (ev) => {
      if (!ev || ev.type !== 'assistant/message') return ''
      const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
      const msg = data.message && typeof data.message === 'object' ? data.message : data
      return messageTextOf(msg).trim()
    }
    // S-18：工具调用出现即违规。真实宿主 tool/call 事件 data 是 {callId,name,arguments}；
    // 测试/旧宿主还可能出现 assistant message.toolCalls 或 content 里的 tool-call 块，都按次数统计。
    const toolCallsInMessage = (msg) => {
      if (!msg || typeof msg !== 'object') return 0
      let n = 0
      try {
        const arr = msg.toolCalls !== undefined ? msg.toolCalls : msg.tool_calls
        if (Array.isArray(arr)) n += arr.length
        else if (arr && typeof arr === 'object') n += Object.keys(arr).length
        const content = msg.content
        if (Array.isArray(content)) {
          for (const block of content) {
            if (!block || typeof block !== 'object') continue
            const type = String(block.type || '')
            if (type === 'tool-call' || type === 'tool_call' || type === 'tool_use' || type === 'function_call') n += 1
          }
        }
      } catch { /* 坏消息形状按未计数处理 */ }
      return n
    }
    const toolCallsInEvent = (ev) => {
      if (!ev || typeof ev !== 'object') return 0
      const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
      if (ev.type === 'tool/call') return 1
      let n = 0
      if (ev.type === 'assistant/message') {
        const msg = data.message && typeof data.message === 'object' ? data.message : data
        n += toolCallsInMessage(msg)
      } else {
        if (data.message && typeof data.message === 'object') n += toolCallsInMessage(data.message)
        if (data.toolCalls) n += Array.isArray(data.toolCalls) ? data.toolCalls.length : 1
        if (data.call) n += 1
      }
      return n
    }
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const agentFor = (id) => {
      try {
        const key = String(id == null ? '' : id)
        const entry = handles.get(key)
        if (entry && entry.agent) return entry.agent
        const s = getSvc() || svc0
        return s && typeof s.get === 'function' ? s.get(id) : null
      } catch { return null }
    }
    const readEventsOf = (agent) => {
      try {
        const session = agent && agent.session
        if (!session || typeof session.ownEvents !== 'function') return []
        const evs = session.ownEvents()
        return evs && typeof evs[Symbol.iterator] === 'function' ? [...evs] : []
      } catch { return [] }
    }
    const normalizeHandle = (result) => {
      if (!result || typeof result !== 'object') return result
      const agent = result.agent && typeof result.agent === 'object' ? result.agent : result
      const idRaw = (result.id !== undefined ? result.id : ((agent.session && agent.session.id !== undefined) ? agent.session.id : agent.id))
      const id = typeof idRaw === 'string' || typeof idRaw === 'number' ? String(idRaw) : ''
      if (id && (result.agent || typeof result.dispose === 'function')) handles.set(id, { handle: result, agent })
      return result
    }
    if (svc0) {
      // O1：真实宿主当前无 forkSide/fork；存在才暴露，签名保持透传（原样返回 agent/handle）。
      const fork = typeof svc0.forkSide === 'function' ? svc0.forkSide : (typeof svc0.fork === 'function' ? svc0.fork : null)
      if (fork) adapter.forkSide = (args) => {
        const out = fork.call(getSvc() || svc0, args)
        if (out && typeof out.then === 'function') return out.then((v) => { normalizeHandle(v); return v })
        normalizeHandle(out)
        return out
      }
      // O2：按真实 @deepseek-ai/dsh-agent AgentRegistry 契约：agents.create({sessionId, meta, agentOptions}) → Promise<{agent, dispose}>。
      if (typeof svc0.create === 'function') {
        adapter.createSession = async (args) => {
          const a = args && typeof args === 'object' ? args : {}
          const parent = a.parentSession
          const baseMeta = a.meta && typeof a.meta === 'object' ? a.meta : {}
          const meta = Object.assign({}, baseMeta, { parentSession: parent, origin: 'side' })
          if (meta.probe === undefined) meta.probe = true
          // 真实 session header 需要 cwd / agentPreset 才能像父会话一样工作；能从父会话继承就继承（不猜字段）。
          try {
            const p = parent && parent !== '__lysmor_talk_probe__' && typeof svc0.get === 'function' ? svc0.get(parent) : null
            const hdr = p && p.session && p.session.header && typeof p.session.header === 'object' ? p.session.header : null
            if (hdr) {
              if (meta.cwd === undefined && hdr.cwd !== undefined) meta.cwd = hdr.cwd
              if (meta.agentPreset === undefined && hdr.agentPreset !== undefined) meta.agentPreset = hdr.agentPreset
            }
          } catch { /* 父会话不可见：不继承 */ }
          const agentOptions = {}
          try {
            const p = parent && parent !== '__lysmor_talk_probe__' && typeof svc0.get === 'function' ? svc0.get(parent) : null
            const po = p && (p.options || p.agentOptions)
            if (po && typeof po === 'object') {
              for (const k of ['provider', 'model', 'reasoningEffort', 'maxTokens']) {
                if (po[k] !== undefined) agentOptions[k] = po[k]
              }
            }
          } catch { /* ignore */ }
          try {
            const mcfg = loadConfig().model || {}
            if (agentOptions.provider === undefined && typeof mcfg.provider === 'string' && mcfg.provider.trim()) agentOptions.provider = mcfg.provider.trim()
            if (agentOptions.model === undefined && typeof mcfg.model === 'string' && mcfg.model.trim()) agentOptions.model = mcfg.model.trim()
            const tcfg = loadConfig().talk || {}
            const mt = Number(tcfg.maxTokens)
            if (agentOptions.maxTokens === undefined && Number.isInteger(mt) && mt > 0) agentOptions.maxTokens = mt
          } catch { /* ignore */ }
          const sessionId = makeMsgId()
          const s = getSvc() || svc0
          const handle = await s.create({ sessionId, meta, agentOptions })
          const agent = handle && typeof handle === 'object' ? (handle.agent && typeof handle.agent === 'object' ? handle.agent : handle) : null
          if (!agent) throw new Error('agents.create 未返回 agent')
          const id = String((agent.session && agent.session.id) || agent.sessionId || agent.id || sessionId)
          handles.set(id, { handle, agent })
          return { id, origin: 'side', parentSession: parent, meta, session: agent.session, agent }
        }
      } else if (typeof svc0.createSession === 'function') {
        // 兼容旧宿主/旧桩：createSession({parentSession, origin, meta})。
        const createLegacy = svc0.createSession
        adapter.createSession = (args) => {
          const a = args && typeof args === 'object' ? args : {}
          const parent = a.parentSession
          const baseMeta = a.meta && typeof a.meta === 'object' ? a.meta : {}
          const meta = Object.assign({}, baseMeta, { parentSession: parent, origin: 'side' })
          if (meta.probe === undefined) meta.probe = true
          const out = createLegacy.call(getSvc() || svc0, { parentSession: parent, origin: 'side', meta })
          if (out && typeof out.then === 'function') return out.then(normalizeHandle)
          return normalizeHandle(out)
        }
      }
      const sub = typeof svc0.subagentCreate === 'function' ? svc0.subagentCreate : (typeof svc0.createSubagent === 'function' ? svc0.createSubagent : null)
      if (sub) adapter.subagentCreate = (args) => {
        const out = sub.call(getSvc() || svc0, args)
        if (out && typeof out.then === 'function') return out.then((v) => { normalizeHandle(v); return v })
        normalizeHandle(out)
        return out
      }
      const listFnName = typeof svc0.list === 'function' ? 'list' : (typeof svc0.listSessions === 'function' ? 'listSessions' : null)
      if (listFnName) {
        adapter.listSessions = async () => {
          const s = getSvc() || svc0
          const fn = s && typeof s[listFnName] === 'function' ? s[listFnName] : null
          if (!fn) return []
          return mapHostSessionList(await fn.call(s))
        }
      }
      const searchFnName = typeof svc0.search === 'function' ? 'search' : (typeof svc0.searchSessions === 'function' ? 'searchSessions' : null)
      if (searchFnName) {
        adapter.searchSessions = async (q) => {
          const s = getSvc() || svc0
          const fn = s && typeof s[searchFnName] === 'function' ? s[searchFnName] : null
          if (!fn) return []
          return mapHostSessionList(await fn.call(s, q))
        }
      }
    }
    // 真实 Agent.session.header 是 {id, origin?, parentSession?, cwd?, agentPreset?}（无 header.meta）；
    // 供 lane 的 inspectMeta 读取：归一化出顶层 origin / parentSession / meta。
    adapter.get = (id) => {
      try {
        const agent = agentFor(id)
        if (!agent || typeof agent !== 'object') return null
        const sess = agent.session && typeof agent.session === 'object' ? agent.session : null
        const header = sess && sess.header && typeof sess.header === 'object' ? sess.header : {}
        const rawMeta = agent.meta && typeof agent.meta === 'object' ? agent.meta : {}
        const origin = agent.origin !== undefined ? agent.origin : (header.origin !== undefined ? header.origin : (rawMeta.origin !== undefined ? rawMeta.origin : undefined))
        const parent = agent.parentSession !== undefined ? agent.parentSession : (header.parentSession !== undefined ? header.parentSession : (rawMeta.parentSession !== undefined ? rawMeta.parentSession : undefined))
        const meta = Object.assign({}, rawMeta)
        if (origin !== undefined) meta.origin = origin
        if (parent !== undefined) meta.parentSession = parent
        return {
          id: String(agent.id !== undefined ? agent.id : (header.id !== undefined ? header.id : id)),
          origin,
          parentSession: parent,
          meta,
          session: sess || undefined,
        }
      } catch { return null }
    }
    adapter.exists = (id) => {
      try {
        const key = String(id == null ? '' : id)
        if (!key) return false
        if (handles.has(key) && handles.get(key) && handles.get(key).agent) return true
        const s = getSvc() || svc0
        if (!s) return false
        if (typeof s.get === 'function') return s.get(id) != null
        if (typeof s.exists === 'function') return !!s.exists(id)
        if (typeof s.list === 'function') {
          const raw = s.list()
          if (Array.isArray(raw)) return mapHostSessionList(raw).some((x) => x.id === key)
        }
        return false
      } catch { return false }
    }
    // 真实 tools API：agent.ctx.tools.restrict({allow: []})（scoped；context-global 会抛错，绝不可退到全局）。
    adapter.restrictTools = (id, allow) => {
      const list = Array.isArray(allow) ? allow.slice() : []
      const agent = agentFor(id)
      if (!agent) return false
      if (typeof agent.restrictTools === 'function') {
        const fn = agent.restrictTools
        return fn.length >= 2 ? fn.call(agent, id, list) : fn.call(agent, list)
      }
      let scopedTools = null
      try {
        if (agent.ctx && typeof agent.ctx.get === 'function') scopedTools = agent.ctx.get('tools')
        if (!scopedTools && agent.ctx && agent.ctx.tools) scopedTools = agent.ctx.tools
      } catch { scopedTools = null }
      if (!scopedTools && agent.tools && typeof agent.tools.restrict === 'function') scopedTools = agent.tools
      if (scopedTools && typeof scopedTools.restrict === 'function') return scopedTools.restrict({ allow: list })
      return false
    }
    adapter.dispose = (id) => {
      const key = String(id == null ? '' : id)
      try {
        const entry = handles.get(key)
        if (entry) {
          handles.delete(key)
          if (entry.handle && typeof entry.handle.dispose === 'function') {
            const r = entry.handle.dispose.call(entry.handle)
            if (r && typeof r.then === 'function') return Promise.resolve(r).then(normalizeDispose, () => false)
            return normalizeDispose(r)
          }
          if (entry.agent && typeof entry.agent.dispose === 'function') {
            const r = entry.agent.dispose.call(entry.agent)
            if (r && typeof r.then === 'function') return Promise.resolve(r).then(normalizeDispose, () => false)
            return normalizeDispose(r)
          }
        }
        const s = getSvc() || svc0
        if (!s) return false
        let agent = null
        try { agent = typeof s.get === 'function' ? s.get(key) : null } catch { agent = null }
        if (agent && typeof agent.dispose === 'function') {
          const r = agent.dispose.call(agent)
          if (r && typeof r.then === 'function') return Promise.resolve(r).then(normalizeDispose, () => false)
          return normalizeDispose(r)
        }
        if (typeof s.dispose === 'function') {
          const r = s.dispose(key)
          if (r && typeof r.then === 'function') return Promise.resolve(r).then(normalizeDispose, () => false)
          return normalizeDispose(r)
        }
        return false
      } catch { return false }
    }
    // 反向查找同父的既有 side 会话：映射文件损坏时避免新建第二个 T 让旧 T 成孤儿（真实 list 含 side 时可找回）。
    adapter.listAllTalkIds = async () => {
      try {
        const s = getSvc() || svc0
        if (!s) return []
        let raw = null
        if (typeof s.list === 'function') raw = await s.list()
        else if (typeof s.listSessions === 'function') raw = await s.listSessions()
        else return []
        return mapHostSessionList(raw)
          .filter((x) => x && x.id && x.origin === 'side' && x.parentSession)
          .map((x) => ({ id: x.id, parentSession: String(x.parentSession) }))
      } catch { return [] }
    }
    adapter.toolCallCount = (talkId) => {
      try {
        const agent = agentFor(talkId)
        let n = 0
        for (const ev of readEventsOf(agent)) n += toolCallsInEvent(ev)
        return n
      } catch { return 0 }
    }
    adapter.sendTalk = async (talkId, payload) => {
      const s = getSvc()
      const agent = agentFor(talkId) || (s && typeof s.get === 'function' ? s.get(talkId) : null)
      if (!agent) return { ok: false, error: 'no-agent' }
      const send = typeof agent.followup === 'function' ? agent.followup : (typeof agent.inject === 'function' ? agent.inject : null)
      if (!send) return { ok: false, error: 'no-send' }
      const p = payload && typeof payload === 'object' ? payload : {}
      const system = typeof p.system === 'string' ? p.system : ''
      const userText = typeof p.text === 'string' ? p.text : String(p.text == null ? '' : p.text)
      const msg = {
        id: makeMsgId(),
        role: 'user',
        content: [{ type: 'text', text: wrapTalkUserMessage(system, userText) }],
        source: { kind: 'plugin:dsh-lysmor-companion/talk' },
      }
      const baseline = readEventsOf(agent).length
      const t0 = Date.now()
      await send.call(agent, msg)
      const budgetRaw = Number(p.budgetMs)
      const budgetMs = Number.isFinite(budgetRaw) && budgetRaw > 0 ? budgetRaw : 1200
      const deadline = t0 + budgetMs
      const scan = () => {
        const evs = readEventsOf(agent)
        let latest = ''
        let tools = 0
        for (let i = baseline; i < evs.length; i++) {
          const ev = evs[i]
          const t = assistantTextFromEvent(ev)
          if (t) latest = t
          tools += toolCallsInEvent(ev)
        }
        return { latest, tools }
      }
      let hit = scan()
      if (hit.latest || hit.tools > 0) return { ok: true, text: hit.latest, toolCalls: hit.tools, latencyMs: Math.max(0, Date.now() - t0) }
      while (Date.now() < deadline) {
        await sleep(30)
        hit = scan()
        if (hit.latest || hit.tools > 0) return { ok: true, text: hit.latest, toolCalls: hit.tools, latencyMs: Math.max(0, Date.now() - t0) }
      }
      return { text: '', timeout: true, toolCalls: hit.tools }
    }
    adapter.reinject = (id, payload) => {
      try {
        const agent = agentFor(id)
        if (!agent) return undefined
        if (typeof agent.reinject === 'function') return agent.reinject(payload)
        if (typeof agent.inject === 'function') {
          const p = payload && typeof payload === 'object' ? payload : {}
          const text = typeof p.contract === 'string' ? p.contract : (typeof p.text === 'string' ? p.text : '')
          if (!text) return undefined
          return injectAgentMessage(agent, { id: makeMsgId(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'plugin:dsh-lysmor-companion/talk-context' } })
        }
        return undefined
      } catch { return undefined }
    }
    return adapter
  }

  const talkMappingStore = (() => {
    let mappings = {}
    let persistWarning = null
    let persistError = null
    // 损坏的映射文件：先备份 .bad + 留痕，绝不静默 {} 重建第二个 T（S-20 双 T / 孤儿风险）。
    try {
      if (fs.existsSync(TALK_MAPPINGS_FILE)) {
        let raw = null
        let parsed = true
        try {
          raw = JSON.parse(fs.readFileSync(TALK_MAPPINGS_FILE, 'utf8'))
        } catch (e) {
          parsed = false
          persistWarning = 'talk 映射文件损坏，已备份并重建：' + String((e && e.message) || e).slice(0, 160)
        }
        if (parsed) {
          const isObj = raw && typeof raw === 'object' && !Array.isArray(raw)
          const src = isObj ? (raw.mappings !== undefined ? raw.mappings : raw) : null
          if (!isObj || !src || typeof src !== 'object' || Array.isArray(src)) {
            parsed = false
            persistWarning = 'talk 映射文件结构非法，已备份并重建'
          } else {
            for (const [k, v] of Object.entries(src)) {
              if (k === 'version') continue
              if (typeof v === 'string' && v && k) mappings[k] = v
            }
          }
        }
        if (!parsed) {
          try {
            fs.copyFileSync(TALK_MAPPINGS_FILE, TALK_MAPPINGS_FILE + '.bad')
          } catch (e2) {
            persistWarning = persistWarning + '；备份失败：' + String((e2 && e2.message) || e2).slice(0, 120)
          }
          try { safeLog('warn', '[lysmor] ' + persistWarning) } catch { /* ignore */ }
        }
      }
    } catch (e) {
      mappings = {}
      persistWarning = 'talk 映射文件读取失败：' + String((e && e.message) || e).slice(0, 160)
      try { safeLog('warn', '[lysmor] ' + persistWarning) } catch { /* ignore */ }
    }
    function persist() {
      try {
        fs.mkdirSync(STATE_DIR, { recursive: true })
        const tmp = TALK_MAPPINGS_FILE + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)
        fs.writeFileSync(tmp, JSON.stringify({ version: 1, mappings }, null, 2), 'utf8')
        fs.renameSync(tmp, TALK_MAPPINGS_FILE)
        persistError = null
        return true
      } catch (e) {
        persistError = 'talk 映射落盘失败：' + String((e && e.message) || e).slice(0, 200)
        try { safeLog('warn', '[lysmor] ' + persistError) } catch { /* ignore */ }
        return false
      }
    }
    function get(session) {
      const s = typeof session === 'string' ? session : ''
      return s && Object.prototype.hasOwnProperty.call(mappings, s) ? mappings[s] : null
    }
    function set(session, talkId) {
      const s = typeof session === 'string' ? session : String(session == null ? '' : session)
      const t = typeof talkId === 'string' ? talkId : String(talkId == null ? '' : talkId)
      if (!s || !t) return false
      mappings[s] = t
      return persist()
    }
    function clear(session) {
      const s = typeof session === 'string' ? session : String(session == null ? '' : session)
      if (!s || !Object.prototype.hasOwnProperty.call(mappings, s)) return false
      delete mappings[s]
      return persist()
    }
    return {
      get, set, clear,
      delete: clear,
      remove: clear,
      list() { return Object.entries(mappings).map(([session, talkSessionId]) => ({ session, talkSessionId })) },
      entries() { return Object.entries(mappings) },
      load() { return Object.assign({}, mappings) },
      persist,
      warning() { return persistWarning },
      persistError() { return persistError },
      status() { return { warning: persistWarning, persistError } },
    }
  })()
  for (const rec of talkMappingStore.list()) talkParentOf.set(String(rec.talkSessionId), String(rec.session))

  function isTalkActive(sid) {
    try { if (talkLane && typeof talkLane.isTalk === 'function') return talkLane.isTalk(sid) } catch { /* fallthrough */ }
    const id = String(sid || '')
    if (!id) return false
    try {
      for (const rec of talkMappingStore.list()) if (String(rec.talkSessionId) === id) return true
    } catch { /* ignore */ }
    return false
  }
  function parentForTalk(talkSid) {
    const id = String(talkSid || '')
    if (!id) return ''
    if (talkParentOf.has(id)) return talkParentOf.get(id)
    try {
      for (const rec of talkMappingStore.list()) {
        if (String(rec.talkSessionId) === id) { talkParentOf.set(id, String(rec.session)); return String(rec.session) }
      }
    } catch { /* ignore */ }
    return ''
  }

  function ensureTalkLane() {
    if (talkLane && talkLaneStale) { talkLane = null; talkLaneStale = false }
    if (talkLane) return talkLane
    let tcfg = {}
    try { tcfg = loadConfig().talk || {} } catch { tcfg = {} }
    const maxTokens = Number.isInteger(tcfg.maxTokens) && tcfg.maxTokens > 0 ? tcfg.maxTokens : 160
    const firstAudioRaw = Number(tcfg.firstAudioBudgetMs)
    const firstAudioBudgetMs = Number.isFinite(firstAudioRaw) && firstAudioRaw > 0 ? firstAudioRaw : 1200
    talkLane = createTalkLane({
      adapter: createHostTalkAdapter(),
      config: { talk: { enabled: true, maxTokens, firstAudioBudgetMs } },
      mappingStore: talkMappingStore,
      emit: (event, payload) => {
        try {
          if (event !== 'talk/created' && event !== 'talk/hangup' && event !== 'talk/reply') return
          const p = payload && typeof payload === 'object' ? payload : {}
          const safe = {}
          if (typeof p.session === 'string') safe.session = p.session
          if (typeof p.talkSessionId === 'string') safe.talkSessionId = p.talkSessionId
          if (typeof p.carrier === 'string') safe.carrier = p.carrier
          if (typeof p.ok === 'boolean') safe.ok = p.ok
          if (typeof p.chars === 'number' && Number.isFinite(p.chars)) safe.chars = p.chars
          eventBus.publish({ session: typeof p.session === 'string' ? p.session : '', lane: 'talk', type: event, payload: safe })
        } catch { /* 事件失败不影响通话 */ }
      },
    })
    return talkLane
  }

  const TALK_CHECK_IDS = ['capability', 'isolation', 'restrict', 'lifecycle', 'writebackExempt']
  const TALK_WRITEBACK_DETAIL = 'T 使用独立 talkId，由 lane 的映射与 isTalk 识别，不按 bound 会话写回'
  function defaultTalkChecks(detail, writebackOk) {
    const d = typeof detail === 'string' && detail ? detail : '未探测'
    return TALK_CHECK_IDS.map((id) => id === 'writebackExempt'
      ? { id, ok: writebackOk !== false, detail: TALK_WRITEBACK_DETAIL }
      : { id, ok: false, detail: d })
  }
  // M-1（S-17）：ensure 结果记录 5 项探针结论；lane.ensure 只带 reasons 时按最后失败候选还原 checks。
  function normalizeTalkChecks(r, reasons, ok, errorDetail) {
    const rawChecks = r && Array.isArray(r.checks) ? r.checks : null
    if (rawChecks && rawChecks.length === 5) {
      const byId = {}
      for (const c of rawChecks) if (c && typeof c === 'object' && TALK_CHECK_IDS.indexOf(c.id) >= 0) byId[c.id] = c
      if (TALK_CHECK_IDS.every((id) => byId[id])) {
        return TALK_CHECK_IDS.map((id) => ({ id, ok: byId[id].ok === true, detail: typeof byId[id].detail === 'string' ? byId[id].detail : '' }))
      }
    }
    const rs = Array.isArray(reasons) ? reasons.filter((x) => typeof x === 'string') : []
    let lastCarrier = ''
    for (const s of rs) {
      const m = /^(O[1-4])\.(capability|isolation|restrict|lifecycle|writebackExempt):/.exec(s)
      if (m) lastCarrier = m[1]
    }
    if (lastCarrier) {
      return TALK_CHECK_IDS.map((id) => {
        const prefix = lastCarrier + '.' + id + ':'
        const hit = rs.find((s) => s.indexOf(prefix) === 0)
        if (hit) return { id, ok: false, detail: hit.slice(prefix.length).trim() }
        return { id, ok: true, detail: id === 'writebackExempt' ? TALK_WRITEBACK_DETAIL : (lastCarrier + ' 检查未报失败') }
      })
    }
    if (ok === true) {
      return TALK_CHECK_IDS.map((id) => ({ id, ok: true, detail: id === 'writebackExempt' ? TALK_WRITEBACK_DETAIL : '探针通过' }))
    }
    return defaultTalkChecks(errorDetail || rs[0] || '未探测', true)
  }
  function talkStoreStatus() {
    try { return talkMappingStore && typeof talkMappingStore.status === 'function' ? (talkMappingStore.status() || {}) : {} } catch { return {} }
  }
  function recordTalkFailure(sid, error) {
    const msg = String((error && error.message) || error || 'error').slice(0, 200)
    try { safeLog('warn', '[lysmor] talk ensure 失败：' + msg) } catch { /* ignore */ }
    let enabled = false
    try { enabled = (loadConfig().talk || {}).enabled === true } catch { enabled = false }
    const st = talkStoreStatus()
    cache.talk = {
      enabled, carrier: 'O4', fallback: true, ok: false, reasons: ['error: ' + msg], talkSessionId: null,
      checks: defaultTalkChecks('ensure 异常: ' + msg, true),
      persistWarning: st.warning || null,
      persistError: st.persistError || null,
    }
    try { eventBus.publish({ session: String(sid || ''), lane: 'talk', type: 'talk/probe', payload: { carrier: 'O4', fallback: true, ok: false, enabled } }) } catch { /* ignore */ }
  }
  function recordTalkResult(sid, raw) {
    const r = raw && typeof raw === 'object' ? raw : {}
    let enabled = true
    try { enabled = (loadConfig().talk || {}).enabled === true } catch { enabled = true }
    if (r.enabled === false) enabled = false
    const ok = r.ok === true
    const carrier = typeof r.carrier === 'string' && r.carrier ? r.carrier : 'O4'
    const fallback = r.fallback === true ? true : (!ok || carrier === 'O4')
    const reasons = []
    if (Array.isArray(r.reasons)) { for (const x of r.reasons) if (typeof x === 'string') reasons.push(x) }
    if (typeof r.reason === 'string' && r.reason) reasons.push(r.reason)
    if (typeof r.error === 'string' && r.error) reasons.push(r.error)
    const talkSessionId = ok && typeof r.talkSessionId === 'string' && r.talkSessionId ? r.talkSessionId : null
    const checks = normalizeTalkChecks(r, reasons, ok, r.error || r.reason)
    const st = talkStoreStatus()
    cache.talk = {
      enabled, carrier, fallback, ok, reasons, talkSessionId, checks,
      persistWarning: st.warning || (typeof r.persistWarning === 'string' ? r.persistWarning : null),
      persistError: st.persistError || (typeof r.persistError === 'string' ? r.persistError : null),
    }
    if (talkSessionId) talkParentOf.set(talkSessionId, String(sid || ''))
    try { if (talkSessionId) syncExposureForSid(talkSessionId) } catch { /* ignore */ }
    try { eventBus.publish({ session: String(sid || ''), lane: 'talk', type: 'talk/probe', payload: { carrier, fallback, ok, enabled } }) } catch { /* ignore */ }
    return cache.talk
  }
  function startTalkEnsure(sid) {
    try {
      const lane = ensureTalkLane()
      const ret = lane.ensure({ session: sid })
      if (ret && typeof ret.then === 'function') {
        const p = ret.then(
          (r) => { try { recordTalkResult(sid, r) } catch { /* ignore */ } return r },
          (e) => { recordTalkFailure(sid, e); return null },
        )
        talkEnsurePending = p
        p.then(() => { if (talkEnsurePending === p) talkEnsurePending = null }, () => { if (talkEnsurePending === p) talkEnsurePending = null })
        return p
      }
      recordTalkResult(sid, ret)
      return ret
    } catch (e) { recordTalkFailure(sid, e); return null }
  }
  function hangupTalkFor(sid) {
    try {
      const parent = String(sid || '')
      if (!parent) return
      let lane = talkLane
      if (!lane) {
        try { if (talkMappingStore.get(parent)) lane = ensureTalkLane() } catch { lane = null }
      }
      let tid = null
      try { tid = lane && typeof lane.talkSessionFor === 'function' ? lane.talkSessionFor(parent) : null } catch { tid = null }
      if (tid) talkParentOf.delete(String(tid))
      for (const [t, p] of Array.from(talkParentOf.entries())) if (p === parent) talkParentOf.delete(t)
      if (lane && typeof lane.hangup === 'function') {
        try {
          const ret = lane.hangup(parent)
          if (ret && typeof ret.then === 'function') {
            ret.then(() => { try { syncExposureForSid(tid); syncExposureForSid(parent) } catch { /* ignore */ } }, (e) => { try { safeLog('warn', '[lysmor] talk 挂断失败：' + String((e && e.message) || e).slice(0, 160)) } catch { /* ignore */ } })
          } else { try { syncExposureForSid(tid); syncExposureForSid(parent) } catch { /* ignore */ } }
        } catch (e) { try { safeLog('warn', '[lysmor] talk 挂断失败：' + String((e && e.message) || e).slice(0, 160)) } catch { /* ignore */ } }
        talkLaneStale = true
      } else {
        try { talkMappingStore.clear(parent) } catch { /* ignore */ }
        try { syncExposureForSid(tid); syncExposureForSid(parent) } catch { /* ignore */ }
      }
      cache.talk = { enabled: false, carrier: 'O4', fallback: true, ok: false, reasons: [], talkSessionId: null }
    } catch (e) {
      try { safeLog('warn', '[lysmor] talk 挂断异常：' + String((e && e.message) || e).slice(0, 160)) } catch { /* ignore */ }
      cache.talk = { enabled: false, carrier: 'O4', fallback: true, ok: false, reasons: [], talkSessionId: null }
    }
  }

  function readSessionEvents(sid) {
    try {
      const key = String(sid || '')
      let agent = liveAgents.get(key) || null
      if (!agent) {
        const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
        agent = svc && typeof svc.get === 'function' ? svc.get(key) : null
      }
      const session = agent && agent.session
      if (!session || typeof session.ownEvents !== 'function') return []
      const evs = session.ownEvents()
      return evs && typeof evs[Symbol.iterator] === 'function' ? [...evs] : []
    } catch { return [] }
  }
  function talkWindowFromEvents(input, opts) {
    const o = opts && typeof opts === 'object' ? opts : {}
    let list = []
    try {
      if (Array.isArray(input)) list = input
      else if (input && typeof input !== 'string' && typeof input[Symbol.iterator] === 'function') list = [...input]
    } catch { list = [] }
    const items = []
    for (const ev of list) {
      if (!ev || typeof ev !== 'object') continue
      if (ev.type !== 'user/message' && ev.type !== 'assistant/message') continue
      const data = ev.data && typeof ev.data === 'object' ? ev.data : {}
      if (ev.type === 'user/message') {
        const srcKind = String((data.source && data.source.kind) || '')
        if (o.excludePlugin) { if (srcKind.indexOf('plugin:') === 0) continue }
        else if (srcKind === 'plugin:dsh-lysmor-companion/talk-context' || srcKind === 'plugin:dsh-lysmor-companion/volatile' || srcKind === 'plugin:dsh-lysmor-companion') continue
        const text = messageTextOf(data)
        if (text) items.push({ role: 'user', text })
      } else {
        const msg = data.message && typeof data.message === 'object' ? data.message : data
        const text = messageTextOf(msg)
        if (text) items.push({ role: 'assistant', text })
      }
    }
    return items.length > 6 ? items.slice(items.length - 6) : items
  }
  function recentTalkWindowFor(sid, opts) {
    return talkWindowFromEvents(readSessionEvents(sid), opts)
  }
  function digestTextFor(sid) {
    try {
      const d = digestFor(sid)
      if (typeof d === 'string') return d
      if (!d || typeof d !== 'object') return ''
      const parts = []
      for (const key of ['task', 'step', 'elapsed', 'last']) {
        const v = d[key]
        if (v !== undefined && v !== null && String(v).trim()) parts.push(key + ': ' + String(v).trim())
      }
      return parts.join('\n')
    } catch { return '' }
  }
  function buildTalkPreStep(decision, payload, agent, sid) {
    const parent = parentForTalk(sid)
    if (!parent) return decision
    let window = []
    try {
      const session = agent && agent.session
      if (session && typeof session.ownEvents === 'function') window = talkWindowFromEvents(session.ownEvents(), { excludePlugin: false })
    } catch { window = [] }
    let assembled = null
    try {
      assembled = assembleTalkContext({
        persona: talkPersona(dataRoots()),
        contract: TALK_CONTRACT,
        digest: digestTextFor(parent),
        window,
      })
    } catch { assembled = null }
    const text = assembled && typeof assembled.text === 'string' ? assembled.text : ''
    const turnRaw = payload && payload.turn
    const turnNum = Number(turnRaw)
    const turnLabel = Number.isFinite(turnNum) ? turnNum : 'na'
    if (text) {
      if (!Array.isArray(decision.messages)) decision.messages = []
      const hash = textFingerprint(text)
      const prev = volatileState.get(sid)
      const id = 'lysmor-talk-ctx-' + turnLabel
      const msg = { id, role: 'user', source: { kind: 'plugin:dsh-lysmor-companion/talk-context' }, content: [{ type: 'text', text }] }
      const idx = decision.messages.findIndex((m) => m && m.id === id)
      if (!(prev && prev.hash === hash) || idx < 0) {
        upsertDecisionMessage(decision, msg)
        volatileState.set(sid, { turn: Number.isFinite(turnNum) ? turnNum : 0, hash })
        try {
          const talkIds = Array.isArray(assembled && assembled.entryIds) ? assembled.entryIds.slice() : []
          const sec = (assembled && assembled.sections) || {}
          if (sec.contract) talkIds.push(RENDER_IDS.talkContract)
          if (sec.persona) talkIds.push(RENDER_IDS.talkPersona)
          if (sec.digest) talkIds.push(RENDER_IDS.talkDigest)
          if (sec.window) talkIds.push(RENDER_IDS.talkWindow)
          recordInjection('talk-context', sid, text, { turn: Number.isFinite(turnNum) ? turnNum : null, entryIds: talkIds })
        } catch { /* ignore */ }
      }
    }
    try {
      if (!talkLane && isTalkActive(sid)) ensureTalkLane()
      if (talkLane && typeof talkLane.onStep === 'function') talkLane.onStep({ session: parent, compacted: false })
    } catch { /* ignore */ }
    return decision
  }


  // 注入分层（对齐 dsh-pua 的 section 叠加，order 120）：人格卡（只读）→ 状态快照 → 转述契约。
  // 不替换系统提示词：她的话只能来自鱼脑（E4 单脑原则），DSH 侧只承担呈现。
  registerExposureSection(ctx, {
    name: 'lysmor:companion',
    order: 120,
    // 装配唯一实现见 src/section.js（v3：稳定前缀=人格卡+契约；易变状态改走 agent/pre-step volatile）。
    // 这里只做分流：未绑定=空串、理智模式=人格卡+USAGE_RULES+RATIONAL_CONTRACT（唯一规范）、已绑定=人格卡+契约。
    text: ({ agent }) => {
      const sid = sessionKey(agent)
      const store = getStore()
      const st = (store[sid] || {})
      const text = isActiveSession(sid, store) ? buildSectionText(sid, store, cache, dataRoots()) : ''
      const entryIds = []
      if (text) {
        if (st.bound) entryIds.push(RENDER_IDS.personaCard)
        entryIds.push(RENDER_IDS.usageRules)
        if (st.rational) entryIds.push(RENDER_IDS.rationalContract)
        recordInjection('section', sid, text, { entryIds, source: 'persona' })
      }
      // E-01/E12：记住宿主实际取走的前缀状态（emitted/hash/version）——空串不是已建立前缀。
      if (sid) {
        sectionMode.set(sid, {
          bound: !!st.bound,
          rational: !!st.rational,
          emitted: Boolean(text),
          hash: text ? textFingerprint(text) : '',
          version: EXPOSURE_MANIFEST.manifestVersion,
          at: Date.now(),
        })
      }
      return text
    },
  })
  // 全局通话控制会话的操作性契约（仅 control:true 会话）；不受理智模式影响（不是情绪化人格内容）。
  try {
    registerExposureSection(ctx, {
      name: 'lysmor:call-control',
      order: 121,
      text: ({ agent }) => {
        const sid = sessionKey(agent)
        const text = sid && callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid) ? CALL_CONTROL_PROMPT : ''
        if (text) recordInjection('section', sid, text, { entryIds: ['rule.call-control.system'] })
        return text
      },
    })
  } catch {}

  // P5 §7.2：稳定动作契约 section（order 122）。仅已绑定、非理智、contract.enabled 时返回；
  // 文案唯一源在 exposure/rules/motion.js（已并入 manifest）；按 freeMotion/inlineMarkers 能力裁剪。
  const motionSectionFlags = new Map()
  try {
    registerExposureSection(ctx, {
      name: 'lysmor:motion-contract',
      order: 122,
      text: ({ agent }) => {
        try {
          const sid = sessionKey(agent)
          if (!sid) return ''
          const store = getStore()
          const st = store[sid] || {}
          if (!isActiveSession(sid, store) || st.rational) return ''
          const f = live2dFeatureFlags()
          const cur = { enabled: f.contract, bound: true, scope: 'bound', freeMotion: f.freeMotion, inlineMarkers: f.inlineMarkers }
          motionSectionFlags.set(sid, cur)
          if (!f.contract) return ''
          const opts = { enabled: true, bound: true, scope: 'bound', freeMotion: f.freeMotion, inlineMarkers: f.inlineMarkers }
          const text = buildMotionContract(opts)
          if (text) recordInjection('section', sid, text, { entryIds: contractEntryIds(opts) })
          return text
        } catch { return '' }
      },
    })
  } catch {}

  // L2 每步易变注入（R4）：此刻（情绪/身体/表现，鱼脑渲染）+ 按当前这句话召回的记忆
  // + 快照/生命/记忆摘要。仅已绑定且非理智会话生效；同 turn 同指纹不重复追加。
  const volatileState = new Map()
  // E-01：每会话「宿主取走 section 时的模式」，用于中途切换开关的补偿。
  const sectionMode = new Map()
  // 会话 -> agent 句柄。G2 主动投递要用（agent.followup 才会唤醒代理）。
  // 必须声明在 try 外面：pre-step 钩子（里面）和下面的投递代码（外面）共用；
  // 蓝军实测：声明放进 try 内会让投递处 ReferenceError（liveAgents is not defined）。
  const liveAgents = new Map()
  // E-04：会话最近活跃时刻（内存态，不落盘）。主动消息只投给「最近活跃的那一个」，
  // 不广播给所有已绑定会话——一句主动话同时出现在 8 个会话里既吵又会串台。
  const lastActive = new Map()
  // 审计高-2：让位只看「用户真的说了话」的时刻。以前复用 lastActive，而它在每一次 pre-step 都刷新
  // （含她自己生成的那一步），于是她刚说完的 10s 内 cue 被延后——design §3.6.2 明确排除最后活动时间。
  const lastUserAt = new Map()
  // 审计高-3：让位（turn 进行中 / 通话中 / 用户刚发言）不再等价于丢弃，进待发队列，
  // turn-stopping 与轮询 tick 各重试一次；超过 ttl 或排队超过 10 分钟才真的丢。
  const pendingCues = []
  const PENDING_MAX = 20
  const PENDING_MAX_AGE_MS = 10 * 60 * 1000
  try {
    ctx.on?.('agent/pre-step', async (payload, next) => {
      // E2：pre-step 是热重载后/既有 agent 的首次可见点：先按当前 scope 同步 restriction。
      try { if (payload && payload.agent) syncExposureAgent(payload.agent) } catch { /* guard 仍兜底 */ }
      const decision = await next()
      try {
        if (!decision || decision.kind !== 'enter') return decision
        const agent = payload && payload.agent
        const sid = sessionKey(agent)
        if (!sid) return decision
        // M3-4：T 会话不走 bound/人格/记忆注入；每步重建通话上下文（persona+契约+digest+窗口）。
        if (isTalkActive(sid)) return buildTalkPreStep(decision, payload, agent, sid)
        // 插件热重载后 agent/created 不会重放给新实例；pre-step 每次对话都会经过，
        // 顺手把句柄补登记，主投递链路就能自愈，不依赖会话重建。
        if (agent && typeof agent.followup === 'function') liveAgents.set(sid, agent)
        lastActive.set(sid, Date.now())
        const store = getStore()
        const st = store[sid] || {}
        if (!isActiveSession(sid, store)) return decision
        try {
          const _lt = Number(payload && payload.turn); const _ls = Number(payload && payload.step)
          driveLive2dDirector('pre-step-enter', sid, { turn: Number.isFinite(_lt) ? _lt : undefined, step: Number.isFinite(_ls) ? _ls : undefined })
        } catch { /* 导演失败不影响 pre-step */ }
        turnStarted.set(sid, Date.now())
        const lastUser = lastUserTextOf(decision.messages)
        if (lastUser) lastUserAt.set(sid, Date.now())
        // E-01：把「追加一条 volatile」抽成函数，理智模式与普通模式共用同一套去重/审计。
        const appendVolatile = (text, limit, entryIds) => {
          // E-03：旧路径单条上限 1500 字；M4-1 装配器路径单独用 2400（可能含 L1 契约）。
          // 超限截断并注明，不静默丢信息；最终总长（含注明）不超过上限。
          const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 1500
          const ids = Array.isArray(entryIds) ? entryIds.filter((x) => typeof x === 'string' && x) : []
          if (text.length > cap) {
            const cut = TRUNCATED_SUMMARY_SUFFIX
            text = text.slice(0, Math.max(0, cap - cut.length)) + cut
            ids.push(RENDER_IDS.volatileTruncated)
          }
          const hash = textFingerprint(text)
          const turn = Number(payload && payload.turn)
          const prev = volatileState.get(sid)
          // E-03：跨轮同文本也不再重复追加（旧实现只在同一 turn 去重）。
          if (prev && prev.hash === hash) return decision
          const id = 'lysmor-volatile-' + (Number.isFinite(turn) ? turn : Date.now())
          const exists = hasDecisionMessage(decision, id)
          if (!exists) {
            upsertDecisionMessage(decision, {
              id,
              role: 'user',
              source: { kind: 'plugin:dsh-lysmor-companion/volatile' },
              content: [{ type: 'text', text }],
            })
          }
          volatileState.set(sid, { turn: Number.isFinite(turn) ? turn : 0, hash })
          const _meta = { turn: Number.isFinite(turn) ? turn : null }
          if (ids.length) _meta.entryIds = Array.from(new Set(ids))
          recordInjection('volatile', sid, text, _meta)
          return decision
        }
        if (st.rational) {
          // E-01：理智模式也要补偿——宿主把 section 冻结在「绑定时」，中途开理智时前缀里没有
          // 理智模式：时间锚 + 只读人格 + 唯一理智契约 RATIONAL_CONTRACT。这里不取 fragment/recall（理智模式不注入状态），只补规范。
          const inj = buildVolatileInjection(sid, store, cache, { prefixMode: sectionMode.get(sid) || null })
          const note = interruptNote(sid)
          const ids = []
          if (note) ids.push(RENDER_IDS.volatileInterruptNote)
          for (const id of inj.entryIds) ids.push(id)
          const rt = note + inj.text
          return rt ? appendVolatile(rt, undefined, ids) : decision
        }
        let appCfg = {}
        try { appCfg = loadConfig() } catch { appCfg = {} }
        const ctxCfg = (appCfg && appCfg.context) || {}
        if (ctxCfg.assemblerEnabled !== false) {
          // M4-1：W 线走 assembler.assembleStep（真实单调时钟 + 整步 300ms deadline）。
          // 压缩判定：session/event 或 session/compacted 已标记，或本步 payload 自带压缩标记。
          const payloadCompacted = !!(payload && typeof payload === 'object' && (
            payload.compaction === true || payload.compacted === true ||
            isCompactionEvent(payload) || isCompactionEvent(payload.event) ||
            (payload.data && isCompactionEvent(payload.data))
          ))
          const compactionNow = compactionPending.has(sid) || payloadCompacted
          if (compactionNow) {
            compactionPending.delete(sid)
            l1Injected.delete(sid)
            l1InjectedVersion.delete(sid)
            try { assembler.noteCompaction(sid) } catch { /* ignore */ }
          }
          const stepRaw = Number(payload && payload.step)
          const stepNo = Number.isFinite(stepRaw) && stepRaw >= 1 ? Math.floor(stepRaw) : 1
          const assembled = await metricsMeasure('prestep_wait_ms', () => assembler.assembleStep({
            session: sid,
            turn: payload && payload.turn,
            step: stepNo,
            partialText: lastUser || '',
            liveText: lastUser || '',
            compaction: compactionNow,
          }))
          contextStats.prestepCalls += 1
          if (assembled && assembled.degraded) contextStats.prestepDegraded += 1
          if (assembled && assembled.recallFailed) contextStats.recallFail += 1
          // breaker 语义保留：装配器返回后按结果更新成功/失败（失败含召回失败/L2 失败/L1 失败）。
          // 只用已发现的 base，绝不在这里 await withBase 的慢 discovery（否则冷启动墙钟会被拖出整步预算，M-5）。
          try {
            const b = base
            if (b) {
              if (assembled && (assembled.degraded || assembled.recallFailed)) breaker.failure(b)
              else breaker.success(b)
            }
          } catch { /* 桥不可达时 breaker 无 key 可记，不影响本轮 */ }
          const prefixMode = sectionMode.get(sid) || null
          // E12：includeL1 以「宿主实际拿到前缀」为准（emitted + 当前 manifest 版本），
          // 非 primary→primary 时此前空前缀 emitted=false 会补 L1；compaction 后也重注。
          const prefixOk = !!(prefixMode && prefixMode.bound && prefixMode.emitted === true && prefixMode.version === EXPOSURE_MANIFEST.manifestVersion)
          const l1VersionOk = l1Injected.has(sid) && l1InjectedVersion.get(sid) === EXPOSURE_MANIFEST.manifestVersion
          const includeL1 = compactionNow || (!prefixOk && !l1VersionOk)
          const l1Text = (assembled && assembled.l1 && assembled.l1.text) || ''
          const l2Text = (assembled && assembled.l2 && assembled.l2.text) || ''
          let text = includeL1 && l1Text ? [l1Text, l2Text].filter(Boolean).join('\n\n') : l2Text
          if (includeL1 && l1Text) { l1Injected.add(sid); l1InjectedVersion.set(sid, EXPOSURE_MANIFEST.manifestVersion) }
          const ids = []
          const addId = (id) => { if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id) }
          if (includeL1 && l1Text) for (const id of ((assembled && assembled.l1 && assembled.l1.entryIds) || [])) addId(id)
          for (const id of ((assembled && assembled.l2 && assembled.l2.entryIds) || [])) addId(id)
          for (const id of ((assembled && assembled.entryIds) || [])) addId(id)
          // 社交快照：相关人物（当前主人/本句提到/一层关系）按需并入每步易变注入；缺失/损坏返回空串不阻断。
          try {
            const peopleText = renderPeoplePart({ ...dataRoots(), cache, text: lastUser || '' })
            if (peopleText) { text = text ? text + '\n\n' + peopleText : peopleText; addId(RENDER_IDS.socialPeople) }
          } catch { /* 社交快照只作增强，绝不阻断 pre-step */ }
          // 诚实降级：recallFailed 时装配器记忆段已写「记忆暂时读不到」，不再套旧「没有记忆」文案；
          // 仅非召回类降级（如 prompt-fragment 不可读）补一句不重复的说明。
          if (assembled && assembled.degraded && !assembled.recallFailed) {
            text += DEGRADED_STATE_NOTICE
            addId(RENDER_IDS.volatileDegradedNotice)
          }
          const note = interruptNote(sid)
          if (note) { text = note + text; addId(RENDER_IDS.volatileInterruptNote) }
          const _motion = live2dComposeMotion(text, sid, payload, st, 2400)
          if (!_motion.text) return decision
          for (const id of (_motion.entryIds || [])) addId(id)
          return appendVolatile(_motion.text, 2400, ids)
        }
        let fragment
        let recall
        let degraded = ''
        try {
          const base2 = await withBase()
          const token = await tokenOf()
          if (breaker.allow(base2)) {
            const budgetMs = coldStartDone ? 800 : 1500
            const job = Promise.allSettled([
              promptFragment(base2, token, lastUser),
              recallMemories(base2, token, lastUser, 3, false),
            ])
            const out = await withBudget(job, budgetMs)
            if (out.ok) {
              breaker.success(base2)
              coldStartDone = true
              const fr = out.value[0]
              const rc = out.value[1]
              fragment = fr.status === 'fulfilled' ? fr.value : null
              if (rc.status === 'fulfilled' && rc.value && Array.isArray(rc.value.items)) recall = rc.value.items
              writeStale(staleFile('fragment.json'), fragment)
              writeStale(staleFile('recall.json'), recall || [])
            } else { breaker.failure(base2); degraded = 'timeout' }
          } else degraded = 'breaker'
        } catch { degraded = 'error' }
        if (degraded) {
          const f = readStale(staleFile('fragment.json'))
          const r = readStale(staleFile('recall.json'))
          fragment = f && f.payload ? f.payload : null
          recall = r && Array.isArray(r.payload) ? r.payload : undefined
          if (f) degraded += '@' + hhmm(f.at)
        }
        const inj = buildVolatileInjection(sid, store, cache, { ...dataRoots(), fragment, recall, text: lastUser || '', prefixMode: sectionMode.get(sid) || null })
        let text = inj.text
        const ids = inj.entryIds.slice()
        const addId = (id) => { if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id) }
        const note = interruptNote(sid)
        if (note) { text = note + text; addId(RENDER_IDS.volatileInterruptNote) }
        if (text && degraded) { text += staleStateNotice(degraded); addId(RENDER_IDS.volatileStaleNotice) }
        const _motionLegacy = live2dComposeMotion(text, sid, payload, st)
        if (!_motionLegacy.text) return decision
        for (const id of (_motionLegacy.entryIds || [])) addId(id)
        return appendVolatile(_motionLegacy.text, 1500, ids)
      } catch { /* boost 失败绝不影响主流程 */ }
      return decision
    })
  } catch { /* 旧宿主无 pre-step 钩子：退化为仅稳定前缀注入 */ }
  // M4-1：兼容宿主显式 compaction 钩子（若宿主提供）：只对非 T 会话标记 W 线重注入。
  try {
    ctx.on?.('session/compacted', (session, payload) => {
      try {
        const evSid = typeof session === 'string'
          ? session
          : String(session?.header?.id ?? session?.id ?? payload?.session?.id ?? payload?.session ?? payload?.agent?.session?.id ?? '')
        if (evSid && !isTalkActive(evSid)) markCompaction(evSid)
      } catch { /* ignore */ }
    })
  } catch { /* 旧宿主无 session/compacted 钩子：仅靠 session/event 与 pre-step payload 判定 */ }

  // ---- 语音面：她的回复 → MiMo TTS → 浏览器播放队列 ----
  // 队列只在内存里，不落盘、不写会话：语音是外壳，会话事实仍只在 DSH session log。
  // 只处理「已绑定会话」的 assistant/message，子代理会话不朗读。
  const speakQueue = new Map()
  // 当前会话的情绪语气（由 lysmor_live2d op=emotion 显式设置；缺省为空，不猜）。
  const VOICE_EMOTION = new Map()
  const VOICE_INTENSITY = new Map()
  function currentVoiceEmotion(sid) { try { return String(VOICE_EMOTION.get(String(sid || '')) || '') } catch { return '' } }
  function currentVoiceIntensity(sid) { try { const v = VOICE_INTENSITY.get(String(sid || '')); return Number.isFinite(v) ? v : undefined } catch { return undefined } }
  function setVoiceEmotion(sid, id, intensity) {
    const k = String(sid || '')
    if (!k) return
    if (!id) { VOICE_EMOTION.delete(k); VOICE_INTENSITY.delete(k); return }
    VOICE_EMOTION.set(k, String(id))
    const n = intensity == null || intensity === '' ? NaN : Number(intensity)
    if (Number.isFinite(n)) VOICE_INTENSITY.set(k, Math.max(0, Math.min(1, n)))
    else VOICE_INTENSITY.delete(k)
  }
  function clearVoiceEmotion(sid) { try { VOICE_EMOTION.delete(String(sid || '')); VOICE_INTENSITY.delete(String(sid || '')) } catch {} }
  // 每条已落定的回复文本按 (session, messageId) 缓存，供 speak-message 合成（按 messageId 补读）。
  // 只在内存里、每会话上限 60 条：语音是外壳，会话事实仍只在 DSH session log。
  const msgText = new Map()
  let speakSeq = 0
  function rememberMessage(sid, id, text) {
    if (!sid || !id || !text) return
    var m = msgText.get(sid)
    if (!m) { m = new Map(); msgText.set(sid, m) }
    m.set(String(id), text)
    while (m.size > 60) m.delete(m.keys().next().value)
  }
  function queueSpeak(sid, item) {
    const list = speakQueue.get(sid) || []
    const now = Date.now()
    if (item && item.emotion == null) {
      const emo = currentVoiceEmotion(sid)
      if (emo) {
        item.emotion = emo
        const inten = currentVoiceIntensity(sid)
        if (inten != null) item.intensity = inten
      }
    }
    // 句级入队后条数会变多：只保留最近 64 条 / 120 秒内的，防止浏览器慢一拍就丢掉刚说的句子。
    const kept = list.filter(x => x && (now - (x.at || 0)) < 120000)
    kept.push(item)
    while (kept.length > 64) kept.shift()
    speakQueue.set(sid, kept)
  }
  function assistantTextOf(message) {
    const blocks = (message && message.content) || []
    return blocks.map(b => (b && b.type === 'text' ? String(b.text || '') : '')).join(' ').trim()
  }
  // 语音会话模式（每会话内存态，不落盘）：'voice' 语音对话进行中；'video' 视频通话；'off' 都没有。
  // 朗读只在 'voice'/'video' 通话下发生——普通打字对话不自动朗读（不是所有回复都转语音）。
  const voiceMode = new Map()
  // 2026-12-18 通话可见分支（v4）：每次通话实例的 scope 与 W 完成轮次待口语化缓存。
  const callSessionIds = new Map()
  const pendingSpeakerFinals = new Map()
  // v5：热控制层只保留有界状态（最近已说/最近指令/任务版本），不保留越长越大的 LLM 记录。
  const callHotState = new Map()
  const callAckSent = new Map()
  const callFinalDispatched = new Map()
  // 打断/清队列：浏览器下一次轮询拿到 {cut:true} 就立刻停播并丢掉未播分块。
  function cutSpeech(sid) {
    speakSeq += 1
    const item = { id: 'cut-' + speakSeq, seq: speakSeq, cut: true, at: Date.now() }
    speakQueue.set(sid, [item])
    try { driveLive2dDirector('barge', sid, {}) } catch { /* 导演打断失败不影响朗读队列 */ }
    return item
  }
  function setVoiceMode(sid, mode) {
    const m = (mode === 'voice' || mode === 'video') ? mode : 'off'
    const prev = voiceMode.get(sid) || 'off'
    voiceMode.set(sid, m)
    // 通话控制会话（Lysmor-Sessions 全局通话）：走普通非分支朗读，不启 Talk/branch 支线；挂断只清它的队列/流。
    const controlCall = !!(callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid))
    if (controlCall) {
      if (m === 'off') {
        callSessionIds.delete(sid)
        for (const k of [...pendingSpeakerFinals.keys()]) if (String(k).startsWith(String(sid) + '|')) pendingSpeakerFinals.delete(k)
        callHotState.delete(sid)
        for (const k of [...callAckSent.keys()]) if (String(k).startsWith(String(sid) + '|')) callAckSent.delete(k)
        for (const k of [...callFinalDispatched.keys()]) if (String(k).startsWith(String(sid) + '|')) callFinalDispatched.delete(k)
        cancelSpeechStream(sid)
        cutSpeech(sid)
      } else if (!callSessionIds.get(sid)) {
        callSessionIds.set(sid, 'call-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8))
      }
      return m
    }
    try {
      if (m === 'off') {
        callSessionIds.delete(sid)
        for (const k of [...pendingSpeakerFinals.keys()]) if (String(k).startsWith(String(sid) + '|')) pendingSpeakerFinals.delete(k)
        callHotState.delete(sid)
        for (const k of [...callAckSent.keys()]) if (String(k).startsWith(String(sid) + '|')) callAckSent.delete(k)
        for (const k of [...callFinalDispatched.keys()]) if (String(k).startsWith(String(sid) + '|')) callFinalDispatched.delete(k)
      } else if (prev !== m || !callSessionIds.get(sid)) {
        callSessionIds.set(sid, 'call-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8))
      }
    } catch { /* 通话 scope 生成失败不阻塞切换 */ }
    if (m === 'off') { cancelSpeechStream(sid); cutSpeech(sid) }
    if (m === 'voice') {
      let branchOn = false
      try { branchOn = branchModeConfigured() } catch { branchOn = false }
      if (branchOn) {
        // 通话分支模式：Talk/Listener 走可见子代理分支，旧隐藏 T lane 不再启动。
        if (prev !== 'voice') { try { hangupTalkFor(sid) } catch { /* ignore */ } }
      } else {
        try { if ((loadConfig().talk || {}).enabled === true) startTalkEnsure(sid) } catch { /* talk 启动失败不影响语音对话 */ }
      }
    } else if (prev === 'voice') {
      // M3-4：从 voice 切到 off/video → 挂断 T（fire-and-forget，失败留痕在 hangupTalkFor）。
      hangupTalkFor(sid)
    }
    return m
  }
  // 全局通话租约：同一时刻全进程只允许一个会话持有语音/视频通话，跨页签、跨会话都算。
  // 持有方每 8s 续租（hb=1）；浏览器关掉/切走后不再续租，租约 TTL 到期自动释放，别的会话才能开。
  const CALL_LEASE_TTL_MS = (() => { const n = Number(process.env.LYSMOR_CALL_LEASE_TTL_MS); return Number.isFinite(n) && n >= 50 ? Math.floor(n) : 60000 })()
  const callLease = { sid: '', mode: 'off', at: 0 }
  function leaseLive() { return callLease.mode !== 'off' && (Date.now() - callLease.at) < CALL_LEASE_TTL_MS }
  function releaseLease(sid) {
    if (sid && callLease.sid && callLease.sid !== sid) return false
    const old = callLease.sid
    callLease.sid = ''
    callLease.mode = 'off'
    callLease.at = 0
    if (old) hangupTalkFor(old)
    return true
  }
  // 租约过期：持有方的会话模式一并关掉，否则它还会按 voice 模式继续自动朗读。
  function expireLease() {
    if (callLease.mode === 'off') return
    if ((Date.now() - callLease.at) < CALL_LEASE_TTL_MS) return
    const old = callLease.sid
    releaseLease(old)
    if (old && (voiceMode.get(old) === 'voice' || voiceMode.get(old) === 'video')) setVoiceMode(old, 'off')
  }
  // canStart=false 表示「别的会话正在通话」，客户端据此禁用语音/视频按钮。
  function callGate(sid) {
    expireLease()
    const live = leaseLive()
    const holder = live ? { session: callLease.sid, mode: callLease.mode, ageMs: Math.max(0, Date.now() - callLease.at) } : null
    const mine = !!live && callLease.sid === sid
    return { alive: live, holder: holder, mine: mine, canStart: !live || mine, ttlMs: CALL_LEASE_TTL_MS }
  }
  // 申请/续租/释放。返回 {ok, mode, gate, error}：被别的会话占着就 409 语义，绝不静默改成本会话。
  function tryVoiceMode(sid, rawMode) {
    const m = (rawMode === 'voice' || rawMode === 'video') ? rawMode : 'off'
    if (!m) {
      releaseLease(sid)
      setVoiceMode(sid, 'off')
      return { ok: true, mode: 'off', gate: callGate(sid) }
    }
    expireLease()
    if (leaseLive() && callLease.sid !== sid) {
      return { ok: false, mode: voiceMode.get(sid) || 'off', gate: callGate(sid), error: '另一个会话正在进行语音/视频通话，先结束它' }
    }
    callLease.sid = sid
    callLease.mode = m
    callLease.at = Date.now()
    setVoiceMode(sid, m)
    return { ok: true, mode: m, gate: callGate(sid) }
  }
  // 返回已解析的语音配置；未绑定会话 / 关了朗读时返回 null。
  function speechGate(sid) {
    // M3-4：T 会话用 parent 的绑定/通话模式/朗读开关判定，不要求 T 自己 bound。
    const talking = isTalkActive(sid)
    let key = sid
    if (talking) {
      const parent = parentForTalk(sid)
      if (!parent) return null
      key = parent
    }
    const st = getStore()[key] || {}
    if (!talking && !st.bound) return null
    const callMode = voiceMode.get(key) || 'off'
    if (callMode !== 'voice' && callMode !== 'video') return null
    const cfg = loadConfig()
    const v = resolveVoice(cfg)
    if (!v.enabled || !v.autoSpeak) return null
    if (st.voiceSpeak === false) return null
    return v
  }
  // M2-4 流式朗读：跟随 DSH 的 agent/assistant-stream（start/chunk/end 帧），
  // 累计全文交给 splitForSpeech（前缀稳定），用 emitted 去重已入队的片；
  // 首句仍压 graceMs 投机窗口，窗口内出现工具调用则丢弃（S-04），之后整轮 work 不再念 commentary。
  const streamSpeech = new Map()   // sid → { attemptId, turn, work, spoke, buf, emitted, sentenceSeq, queued, pending, graceTimer, maxChars, speechOpts, graceMs }
  const spokeTurns = new Map()     // sid → { turn, at, text }：这一轮流式已念过（轮末需确认覆盖 final 才不重念）
  const queuedBySession = new Map() // sid → Map(sentenceId → { turn, text, chars })：已入队句子映射（入队 ≠ 已播）
  const spokenByTurn = new Map()   // sid → Map(turnKey → { turn, items: [{ sentenceId, text, offsetChars }] })：仅由客户端 /voice/played 权威登记的已播账本
  const sentenceSeqByTurn = new Map() // sid|turnKey → 该轮已分配过的最大 sentenceSeq（跨 attempt 唯一，直到该轮收口清理）
  const playbackState = new Map()  // sid → { lane, itemId?, sentenceId?, offsetChars, ducked, updatedAt }
  function speechTurnKey(turn) {
    if (turn == null || turn === '') return 'na'
    const n = Number(turn)
    return Number.isFinite(n) ? String(n) : 'na'
  }
  function sentenceSeqCounterKey(sid, turn) {
    return String(sid) + '|' + speechTurnKey(turn)
  }
  function sameSpeechTurn(a, b) {
    if (a == null || b == null) return a == null && b == null
    return Number(a) === Number(b)
  }
  function resolvedGraceMs(v) {
    const raw = process.env.LYSMOR_SPEECH_GRACE_MS
    if (raw !== undefined && raw !== '') {
      const n = Number(raw)
      if (Number.isFinite(n) && n >= 0) return n
    }
    const n = Number(v && v.graceMs)
    return Number.isFinite(n) && n >= 0 ? n : 200
  }
  function newTurnSpeech(v, key, turn, startSeq) {
    const t = turn == null ? null : turn
    const seq = Number(startSeq)
    return {
      attemptId: key,
      turn: t,
      work: false,
      spoke: false,
      buf: '',
      emitted: 0,
      sentenceSeq: Number.isFinite(seq) && seq >= 0 ? seq : 0,
      queued: [],
      pending: [],
      graceTimer: null,
      maxChars: v && v.tts ? v.tts.maxChars : 400,
      speechOpts: {
        minFirst: v && v.splitMinFirst != null ? v.splitMinFirst : 8,
        maxFirst: v && v.splitMaxFirst != null ? v.splitMaxFirst : 60,
        rest: v && v.splitRest != null ? v.splitRest : 32,
      },
      graceMs: resolvedGraceMs(v),
    }
  }
  function spokenRecordFor(sid, turn) {
    let byTurn = spokenByTurn.get(sid)
    if (!byTurn) { byTurn = new Map(); spokenByTurn.set(sid, byTurn) }
    const tk = speechTurnKey(turn)
    let rec = byTurn.get(tk)
    if (!rec || !Array.isArray(rec.items)) {
      rec = { turn: turn == null ? null : turn, items: [] }
      byTurn.set(tk, rec)
    }
    return rec
  }
  function spokenForTurn(sid, turn) {
    const byTurn = spokenByTurn.get(sid)
    if (!byTurn || !(byTurn instanceof Map)) return []
    const rec = byTurn.get(speechTurnKey(turn))
    if (!rec || !Array.isArray(rec.items)) return []
    return rec.items
  }
  function nextSentenceSeq(sid, turn) {
    let max = Number(sentenceSeqByTurn.get(sentenceSeqCounterKey(sid, turn))) || 0
    const prefix = 's-' + (turn == null ? 'x' : turn) + '-'
    const take = (id) => {
      if (typeof id !== 'string' || id.indexOf(prefix) !== 0) return
      const n = Number(id.slice(prefix.length))
      if (Number.isInteger(n) && n > max) max = n
    }
    const qm = queuedBySession.get(sid)
    if (qm) { for (const [qid] of qm) take(qid) }
    const byTurn = spokenByTurn.get(sid)
    if (byTurn && byTurn instanceof Map) {
      for (const rec of byTurn.values()) {
        if (rec && Array.isArray(rec.items)) for (const it of rec.items) { if (it) take(it.sentenceId) }
      }
    }
    return max
  }
  function enqueueSentences(sid, cur, sentences) {
    // H-2：T 会话的回复只由 /voice/say 的 talk 分支入 parent 的 lane talk 队列；T 自身流式/轮末不排 work 朗读。
    if (isTalkActive(sid)) return
    const turn = cur.turn == null ? null : cur.turn
    // M7 Stage 2 H-4：每个 W 线 turn 实际送入 TTS 队列的朗读文本总预算（实时读配置；0/非法缺省 → 默认 800，0 = 不限制）。
    const cap = currentSpeakMaxChars()
    const limited = cap > 0
    let spent = limited ? speechCharsSpent(sid, turn, cap) : 0
    for (const raw of sentences || []) {
      let text = String(raw == null ? '' : raw).replace(/^\s+/, '')
      if (!text) continue
      let truncated = false
      let truncInfo = null
      if (limited) {
        const remaining = remainingSpeechBudget(cap, spent)
        if (!(remaining > 0)) break
        const len = Array.from(text).length
        if (len > remaining) {
          const capped = capSpeechText(text, remaining)
          if (!capped.text) break
          text = capped.text
          truncated = true
          truncInfo = { originalChars: capped.originalChars, spokenChars: capped.spokenChars }
        }
      }
      cur.sentenceSeq = (Number(cur.sentenceSeq) || 0) + 1
      const sentenceId = 's-' + (turn == null ? 'x' : turn) + '-' + cur.sentenceSeq
      const seqKey = sentenceSeqCounterKey(sid, turn)
      if (!(Number(sentenceSeqByTurn.get(seqKey)) >= cur.sentenceSeq)) sentenceSeqByTurn.set(seqKey, cur.sentenceSeq)
      speakSeq += 1
      const item = {
        id: 'sp-' + speakSeq,
        seq: speakSeq,
        lane: 'work',
        kind: 'final',
        turn,
        sentenceId,
        text,
        chars: text.length,
        at: Date.now(),
      }
      const emo = currentVoiceEmotion(sid)
      if (emo) item.emotion = emo
      if (truncated) item.truncated = true
      queueSpeak(sid, item)
      cur.spoke = true
      if (!Array.isArray(cur.queued)) cur.queued = []
      cur.queued.push({ sentenceId, text, chars: item.chars })
      let qm = queuedBySession.get(sid)
      if (!qm) { qm = new Map(); queuedBySession.set(sid, qm) }
      qm.set(sentenceId, truncated ? { turn, text, chars: item.chars, truncated: true } : { turn, text, chars: item.chars })
      try {
        eventBus.publish({
          session: sid,
          lane: 'work',
          type: 'speech/queued',
          payload: { id: item.id, lane: 'work', kind: 'final', seq: item.seq, chars: item.chars },
        })
      } catch { /* 事件发布失败不影响入队 */ }
      if (limited) {
        spent += Array.from(text).length
        if (truncated) {
          try {
            eventBus.publish({
              session: sid,
              lane: 'work',
              type: 'speech/truncated',
              payload: { turn, originalChars: truncInfo.originalChars, spokenChars: truncInfo.spokenChars, maxChars: cap },
            })
          } catch { /* 诊断事件失败不影响入队 */ }
          break
        }
      }
    }
  }
  /** 实时读取 voice.speakMaxChars：有限数字 → floor 并夹到 [0, 20000]；缺省/非法 → 800；0 = 不限制。 */
  function currentSpeakMaxChars() {
    let raw
    try { raw = loadConfig().voice.speakMaxChars } catch { raw = undefined }
    // L1：仅接受有限数字（布尔/字符串/对象等脏值一律回落 800，避免 false→0 意外关闭上限）。
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return 800
    let n = Math.floor(raw)
    if (n < 0) n = 0
    if (n > 20000) n = 20000
    return n
  }
  /** 该 sid 该 turn 已入队朗读文本的码点数（queuedBySession 为唯一事实源；clearSpeechTurn/失败轮清理会同步移除）。
   *  M1：当前 turn 为数字 turn 时，同 sid 的 na（turn=null 孤儿流）已入队条目也计入本轮预算；截断同样封口。 */
  function speechCharsSpent(sid, turn, cap) {
    const qm = queuedBySession.get(sid)
    if (!qm) return 0
    const tk = speechTurnKey(turn)
    const includeOrphanNa = tk !== 'na'
    let spent = 0
    for (const [, info] of qm) {
      if (!info) continue
      const key = speechTurnKey(info.turn)
      if (key !== tk && !(includeOrphanNa && key === 'na')) continue
      // 截断发生后本轮朗读预算即封口：句末截断可能留下少量未用余量，但不得再被后续 chunk/final 使用。
      if (info.truncated) return cap
      spent += Array.from(String(info.text == null ? '' : info.text)).length
    }
    return spent
  }
  function drainPending(sid, cur) {
    if (cur.graceTimer) { clearTimeout(cur.graceTimer); cur.graceTimer = null }
    const list = cur.pending.splice(0)
    if (list.length) enqueueSentences(sid, cur, list)
  }
  function pushSentences(sid, cur, sentences) {
    if (!sentences || !sentences.length || cur.work) return
    if (cur.spoke) { enqueueSentences(sid, cur, sentences); return }
    for (const text of sentences) cur.pending.push(text)
    if (cur.graceTimer) return
    const grace = Number.isFinite(cur.graceMs) && cur.graceMs >= 0 ? cur.graceMs : 200
    cur.graceTimer = setTimeout(() => {
      cur.graceTimer = null
      let gateOk = false
      try { gateOk = !!speechGate(sid) } catch { gateOk = false }
      const current = streamSpeech.get(sid) === cur
      if (!current || cur.work || !gateOk) {
        cur.pending.length = 0
        if (current) streamSpeech.delete(sid)
        return
      }
      drainPending(sid, cur)
    }, grace)
  }
  /** 取消一段在途朗读流：清 pending/grace 定时器并移除当前 cur（防止撤销/替换后被旧定时器补入队）。 */
  function cancelSpeechStream(sid, curArg) {
    const cur = curArg || streamSpeech.get(sid)
    if (!cur) return null
    if (cur.graceTimer) { clearTimeout(cur.graceTimer); cur.graceTimer = null }
    if (Array.isArray(cur.pending)) cur.pending.length = 0
    if (streamSpeech.get(sid) === cur) streamSpeech.delete(sid)
    return cur
  }
  /** M6-4 M-1：失败/中止轮（max-tokens/error/aborted/interrupted）清掉在途流与未播队列；
   *  spokenByTurn（已播账本）保留不动，保证「已播即算」仍可写回。只有确实有在途/已入队
   *  句子时才插 cut，避免空 cut 项干扰轮询游标。 */
  function abortSpeechForFailedTurn(sid, turn) {
    const cur = cancelSpeechStream(sid)
    const tk = speechTurnKey(turn)
    const qm = queuedBySession.get(sid)
    if (qm) {
      for (const [qid, info] of [...qm]) {
        if (!info) continue
        const key = speechTurnKey(info.turn)
        // M1：失败/中止轮与 clearSpeechTurn 同规则——清本轮条目与 na 孤儿条目，保留其它数字 turn。
        if (key === tk || key === 'na') qm.delete(qid)
      }
      if (!qm.size) queuedBySession.delete(sid)
    }
    const done = spokeTurns.get(sid)
    if (done && (done.turn == null || turn == null || sameSpeechTurn(done.turn, turn))) spokeTurns.delete(sid)
    const list = speakQueue.get(sid) || []
    const hadQueued = list.some((x) => x && !x.cut && x.text)
    const hadCur = !!(cur && (cur.spoke || (Array.isArray(cur.queued) && cur.queued.length > 0)))
    if (hadQueued || hadCur) {
      cutSpeech(sid)
      try { eventBus.publish({ session: sid, lane: 'work', type: 'speech/cut', payload: { lane: 'work', offsetChars: 0 } }) } catch { /* 事件发布失败不影响打断 */ }
    }
  }
  function markWorkTurn(sid, cur) {
    cur.work = true
    cur.pending.length = 0
    if (cur.graceTimer) { clearTimeout(cur.graceTimer); cur.graceTimer = null }
    const hadQueued = !!(cur.spoke || (Array.isArray(cur.queued) && cur.queued.length > 0))
    // 已经开口念了中间说明：立刻停播并清空未播（工作过程不朗读）。
    if (hadQueued) {
      cutSpeech(sid)
      const last = cur.queued && cur.queued.length ? cur.queued[cur.queued.length - 1].sentenceId : null
      try {
        eventBus.publish({ session: sid, lane: 'work', type: 'speech/cut', payload: { lane: 'work', sentenceId: last, offsetChars: 0 } })
      } catch { /* 事件发布失败不影响打断 */ }
    }
    cur.emitted = 0
    cur.buf = ''
    cur.overhang = ''
  }
  // 通话控制会话每轮必须至少有一次可见动作/表情：LLM 没调用工具时按回复文本情绪自动兜底。
  function resetLive2dTurnFor(sid, turn) {
    if (!sid) return
    const nextTurn = turn == null ? null : turn
    LIVE2D_TURN.set(String(sid), { used: false, explicitEmotion: false, turn: nextTurn, at: Date.now() })
    try { pruneExposureAnimateAttemptsForSid(sid, exposureAnimateAttemptKey(sid, nextTurn)) } catch {}
  }
  function live2dTurnOf(sid, turn) {
    const cur = LIVE2D_TURN.get(String(sid || ''))
    if (!cur) return null
    if (turn != null && cur.turn != null && Number(cur.turn) !== Number(turn)) return null
    return cur
  }
  function currentTurnOf(sid) {
    try { const w = workStates.get(String(sid || '')); return w && w.turn != null ? w.turn : null } catch { return null }
  }
  function markLive2dUsed(sid, explicitEmotion) {
    if (!sid) return
    const k = String(sid)
    const cur = LIVE2D_TURN.get(k) || { used: false, explicitEmotion: false, turn: currentTurnOf(k), at: Date.now() }
    if (cur.turn == null) cur.turn = currentTurnOf(k)
    cur.used = true
    if (explicitEmotion) cur.explicitEmotion = true
    cur.at = Date.now()
    LIVE2D_TURN.set(k, cur)
  }
  function autoLive2dForControl(sid, text, turn) {
    try {
      if (!callHub || typeof callHub.isControlSession !== 'function' || !callHub.isControlSession(sid)) return
      const emo = inferEmotionFromText(text)
      const used = live2dTurnOf(sid, turn)
      if (!live2dDirectorOwning(sid) && (!used || !used.used)) {
        const n = normalizeCommand({ op: 'emotion', emotion: emo }, live2dActionContext())
        if (n.ok) {
          LIVE2D_ACTIONS.push(n.item, { source: 'auto', sid })
          LIVE2D_METRICS.actionsBySource.auto = (Number(LIVE2D_METRICS.actionsBySource.auto) || 0) + 1
          LIVE2D_TURN.set(String(sid), { used: true, explicitEmotion: false, turn: turn == null ? null : turn, at: Date.now(), auto: true })
        }
      }
      if (!used || !used.explicitEmotion) setVoiceEmotion(sid, emo, undefined)
    } catch { /* 兜底失败不影响说话 */ }
  }
  function streamChunkIsTool(ch) {
    if (!ch) return false
    if (ch.type === 'tool-call-delta') return true
    if (ch.type === 'block-start' && String(ch.blockType || '').indexOf('tool') >= 0) return true
    if (ch.type === 'block-end' && ch.block && String(ch.block.type || '').indexOf('tool') >= 0) return true
    return false
  }
  // P1 流式朗读：跟随 agent/assistant-stream（start/chunk/end 帧），text-delta 增量进句切分器，
  // 够一句就入队；遇到工具调用则整轮不念（交给轮末只念最后一条）。
  function speakStreamFrame(payload) {
    const frame = payload && payload.frame
    const agent = payload && payload.agent
    if (!frame || !agent) return
    const sid = sessionKey(agent)
    if (!sid) return
    const isControlCall = !!(callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid))
    if (isControlCall && frame.type === 'start') resetLive2dTurnFor(sid, frame.turn)
    // H-2：T 会话的流式朗读一律跳过（单一朗读出口在 /voice/say）。
    if (isTalkActive(sid)) return
    // v4 通话分支模式：W 原文流式朗读整体停用；Speaker 分支在 W turn/end 后产口语稿。
    if (isBranchSession(sid)) return
    try { if (branchSpeechActive(sid)) { cancelSpeechStream(sid); return } } catch { /* ignore */ }
    // M2-6 §7.1 回滚开关：voice.streamSpeak=false → 整轮静音（text-delta 不入队、不排 grace 定时器），
    // 仅对在途帧做清理；轮末仍由 turn-stopping 的 final 朗读路径整段切句入队。
    let streamSpeak = true
    try { streamSpeak = loadConfig().voice.streamSpeak !== false } catch { streamSpeak = true }
    if (!streamSpeak) { cancelSpeechStream(sid); return }
    let v = speechGate(sid)
    const key = String(frame.attemptId == null ? '' : frame.attemptId)
    if (frame.type === 'start') {
      if (!v) { cancelSpeechStream(sid); return }
      const old = streamSpeech.get(sid)
      if (old) cancelSpeechStream(sid, old)
      streamSpeech.set(sid, newTurnSpeech(v, key, frame.turn, nextSentenceSeq(sid, frame.turn)))
      return
    }
    // 朗读撤销/门禁失效后，在途流的 chunk/end 一律丢弃（不再入队，也不留下旧定时器）。
    if (!v) { cancelSpeechStream(sid); return }
    let cur = streamSpeech.get(sid)
    if (!cur || String(cur.attemptId) !== key) {
      if (cur) cancelSpeechStream(sid, cur)
      cur = newTurnSpeech(v, key, null, nextSentenceSeq(sid, null))
      streamSpeech.set(sid, cur)
    }
    if (frame.type === 'chunk') {
      const ch = frame.chunk
      if (!ch) return
      if (streamChunkIsTool(ch)) {
        // 通话控制会话要边做边说：工具调用不切掉已排朗读，只清空本次工具前未完成的文本缓冲，
        // 工具返回后的自然语言继续按句流式朗读。其它会话保持原工作轮策略。
        if (isControlCall) {
          // 控制会话：工具调用前把缓冲里完整的句子先切出来入队（final 冲尾），不丢已经想好的进展；
          // 残余半句丢弃，工具返回后的正文继续流式朗读。
          if (cur.buf) {
            let rr = null
            try { rr = splitForSpeech(cur.buf, Object.assign({}, cur.speechOpts, { final: true })) } catch { rr = null }
            if (rr && !rr.thinking && Array.isArray(rr.pieces)) {
              const fresh = rr.pieces.slice(cur.emitted)
              cur.emitted = rr.pieces.length
              // 只补念已经完整收尾的句子；缓冲里的半句残片丢弃，避免把「我」这类碎片念出来。
              const complete = fresh.map(p => String((p && typeof p === 'object' ? p.text : p) || '').trim()).filter(t => t && /[。！？!?；;…]$/.test(t))
              if (complete.length) pushSentences(sid, cur, complete)
            }
          }
          cur.buf = ''; cur.overhang = ''; cur.emitted = 0
          return
        }
        if (!cur.work) markWorkTurn(sid, cur)
        return
      }
      if (ch.type !== 'text-delta' || !ch.text || cur.work) return
      cur.buf += ch.text
      if (isControlCall && String(cur.buf).length >= 4) {
        const tState = LIVE2D_TURN.get(String(sid))
        if (tState && !tState.explicitEmotion) {
          const earlyEmo = inferEmotionFromText(cur.buf)
          if (earlyEmo) setVoiceEmotion(sid, earlyEmo, undefined)
        }
      }
      let r = null
      try { r = splitForSpeech(cur.buf, Object.assign({}, cur.speechOpts, { final: false })) } catch { return }
      if (!r || r.thinking) { cur.overhang = ''; return }
      cur.overhang = r.overhang || ''
      if (!Array.isArray(r.pieces) || !r.pieces.length) return
      const fresh = r.pieces.slice(cur.emitted)
      cur.emitted = r.pieces.length
      if (fresh.length) pushSentences(sid, cur, fresh.map(p => (p && typeof p === 'object' ? p.text : p)))
      return
    }
    if (frame.type === 'end') {
      if (String(cur.attemptId) !== key) return
      if (cur.work) {
        cancelSpeechStream(sid, cur)
      } else {
        let r = null
        try { r = splitForSpeech(cur.buf, Object.assign({}, cur.speechOpts, { final: true })) } catch { r = null }
        if (r && !r.thinking && Array.isArray(r.pieces)) {
          const fresh = r.pieces.slice(cur.emitted)
          cur.emitted = r.pieces.length
          if (fresh.length) pushSentences(sid, cur, fresh.map(p => (p && typeof p === 'object' ? p.text : p)))
        }
        drainPending(sid, cur)
        cancelSpeechStream(sid, cur)
      }
      // 只有拿到 start 帧的正式 attempt 才登记「已念过」；turn 不明的孤儿 attempt 不登记，免得把后面 120 秒的轮末朗读全压掉。
      // 工作轮（出现过工具调用）的 commentary 不算整轮已念，轮末仍须念 tool 之后的 final。
      if (!cur.work && cur.spoke && cur.turn != null) {
        spokeTurns.set(sid, { turn: cur.turn, at: Date.now(), text: (cur.queued || []).map(x => x.text).join('') })
      }
    }
  }
  try {
    ctx.on?.('agent/assistant-stream', (payload) => {
      // v4：分支子会话不进入 W 的进度/流式状态/朗读管线。
      try {
        const _ba = payload && payload.agent
        const _bs = _ba ? sessionKey(_ba) : ''
        if (_bs && isBranchSession(_bs)) return
      } catch { /* ignore */ }
      let _lxStreamPayload = payload
      try { _lxStreamPayload = live2dOnAssistantFrame(payload) } catch { /* 导演/内联失败不影响朗读 */ }
      try { speakStreamFrame(_lxStreamPayload) } catch (e) { safeLog('warn', '[lysmor] 流式朗读失败：' + String((e && e.message) || e).slice(0, 160)) }
      // M1-3：流式生成期间记 streaming=true（插话 L2 判据：streaming 且无工具）；独立 try/catch，不影响朗读。
      try {
          const stAgent = _lxStreamPayload && _lxStreamPayload.agent
          const stSid = stAgent ? sessionKey(stAgent) : ''
          if (stSid && isTalkActive(stSid)) return
          if (stSid) {
          const frame = _lxStreamPayload && _lxStreamPayload.frame
          const frameType = frame && typeof frame.type === 'string' ? frame.type : ''
          const cur = workStates.get(stSid) || { turn: null, toolRunning: false, streaming: false }
          // B-1：工具运行期不接受流式帧改写 streaming；tool-call 类 chunk 不算文本流式（与投影器优先级一致）。
          const ch = frame && frameType === 'chunk' && frame.chunk && typeof frame.chunk === 'object' ? frame.chunk : null
          if (frameType === 'end') cur.streaming = false
          else if (!cur.toolRunning) cur.streaming = !(ch && streamChunkIsTool(ch))
          workStates.set(stSid, cur)
          // M2-3：把 frameType/chunkType/blockType 元数据透传给 projector（绝不传 text/name/argumentsDelta 等正文参数）；
          // 投影器在 tool 期忽略 assistant 帧，tool-call-delta 仅在非 tool 期映射为 phase tool（§4.3）。
          if (frame && (frameType === 'start' || frameType === 'chunk' || frameType === 'end')) {
            let chunkType = ''
            let blockType = ''
            try {
              if (ch) {
                if (typeof ch.type === 'string') chunkType = ch.type
                if (typeof ch.blockType === 'string') blockType = ch.blockType
                else if (ch.block && typeof ch.block === 'object' && typeof ch.block.type === 'string') blockType = ch.block.type
              }
              if (!blockType && frame && typeof frame.blockType === 'string') blockType = frame.blockType
            } catch { /* 元数据读取失败按无类型处理 */ }
            projectProgress(stSid, { type: 'assistant/stream', frameType, chunkType, blockType })
          }
        }
      } catch { /* 工作状态记录失败不影响朗读 */ }
    })
  } catch { /* 旧宿主没有 agent/assistant-stream 钩子：退回 assistant/message 整条朗读 */ }
  // assistant/message 只缓存文本（供 speak-message 按 messageId 补读），不在这里朗读：
  // 朗读时机统一在轮末——只念这一轮的**最后一条**回复，工作过程的中间说明不念。
  try {
    ctx.on?.('session/event', (session, event) => {
      // v4：分支子会话事件不进入 W 的进度/工作态/朗读/写回管线。
      try {
        const _bsid = String(session?.header?.id ?? session?.id ?? '')
        if (_bsid && isBranchSession(_bsid)) return
      } catch { /* ignore */ }
      // M2-3：用 progressProjector 取代 M0-2 手写投影（设计 §3.1/§3.7/§5.5）。
      // work/state 变更即推（phase/turn/step/category）+ 轮末 work/end 原样保留；投影失败用独立 try/catch 隔离。
      try {
        if (event && typeof event === 'object') {
          const evSid = String(session?.header?.id ?? session?.id ?? '')
          if (evSid && !isTalkActive(evSid)) {
            projectProgress(evSid, event)
            try {
              const _lxData = event.data && typeof event.data === 'object' ? event.data : {}
              const _lxTurn = Number(_lxData.turn)
              if (event.type === 'tool/call') driveLive2dDirector('tool-call', evSid, { turn: Number.isFinite(_lxTurn) ? _lxTurn : undefined })
              else if (event.type === 'tool/result') driveLive2dDirector('tool-result', evSid, { turn: Number.isFinite(_lxTurn) ? _lxTurn : undefined })
              else if (event.type === 'user/message') {
                const _sk = String((_lxData.source && _lxData.source.kind) || '')
                if (!_sk.startsWith('plugin:')) driveLive2dDirector('listening', evSid, {})
              }
            } catch { /* 导演事件失败不影响主流程 */ }
            if (event.type === 'turn/end') {
              try {
                const data = event.data && typeof event.data === 'object' ? event.data : {}
                const turn = Number(data.turn)
                const kind = data.reason && typeof data.reason.kind === 'string' ? data.reason.kind : ''
                eventBus.publish({ session: evSid, lane: 'work', type: 'work/end', payload: { turn, reason: kind } })
              } catch { /* work/end 失败不影响下面的 assistant/message 处理 */ }
            }
          }
        }
      } catch { /* 只读投影失败不影响 assistant/message 既有处理 */ }
      // M3-4：T 被 compaction → onStep 按需重注入契约，并清掉本会话 talk-ctx 的 hash（下一步重建）。
      // M4-1：W 线 compaction → 标记下一轮重注入 L1，并让 assembler 丢弃冻结的 L1 缓存（下次 assembleStep 重取）。
      try {
        if (event && typeof event === 'object' && isCompactionEvent(event)) {
          const evSid = String(session?.header?.id ?? session?.id ?? '')
          if (evSid && !isTalkActive(evSid)) markCompaction(evSid)
          if (evSid && talkLane) {
            if (talkLane.isTalk(evSid)) {
              volatileState.delete(evSid)
              const parent = parentForTalk(evSid)
              if (parent && typeof talkLane.onStep === 'function') talkLane.onStep({ session: parent, compacted: true })
            } else {
              let tid = null
              try { tid = talkLane.talkSessionFor(evSid) } catch { tid = null }
              if (tid) {
                volatileState.delete(String(tid))
                if (typeof talkLane.onStep === 'function') talkLane.onStep({ session: evSid, compacted: true })
              }
            }
          }
        }
      } catch { /* compaction 失败不影响上下文重建 */ }
      // M1-3：插话接线 —— 工作状态账本 + 最小 digest 兜底 + 中止轮写回/滞留补唤醒。
      // 独立 try/catch：这里任何失败都不影响 M0-2 投影与下面 assistant/message 的缓存/朗读。
      try {
        if (event && typeof event === 'object') {
          const evSid = String(session?.header?.id ?? session?.id ?? '')
          const data = event.data && typeof event.data === 'object' ? event.data : {}
          const turn = Number(data.turn)
          if (evSid && !isTalkActive(evSid)) {
            if (event.type === 'turn/start') {
              const nextTurn = Number.isFinite(turn) ? turn : null
              pruneExposureAnimateAttemptsForSid(evSid, exposureAnimateAttemptKey(evSid, nextTurn))
              workStates.set(evSid, { turn: nextTurn, toolRunning: false, streaming: false })
              idleSessions.delete(evSid)
              if (sayService && Number.isFinite(turn)) sayService.turnStarted(evSid, turn)
            } else if (event.type === 'tool/call') {
              const cur = workStates.get(evSid) || { turn: Number.isFinite(turn) ? turn : null, toolRunning: false, streaming: false }
              cur.toolRunning = true
              workStates.set(evSid, cur)
              // 兼容/诊断保留（M2-3 起 digestFor 不再读 sayDigests）：最近一次工具名。
              const nm = data.name || data.toolName || (data.call && data.call.name) || ''
              if (nm) { const d = sayDigests.get(evSid) || {}; d.last = String(nm).slice(0, 200); sayDigests.set(evSid, d) }
            } else if (event.type === 'tool/result') {
              const cur = workStates.get(evSid) || { turn: Number.isFinite(turn) ? turn : null, toolRunning: false, streaming: false }
              cur.toolRunning = false
              workStates.set(evSid, cur)
            } else if (event.type === 'turn/end') {
              workStates.delete(evSid)
              clearExposureAnimateAttemptsForSid(evSid)
              idleSessions.add(evSid)
              const rawReason = data.reason
              const kind = typeof rawReason === 'string' ? rawReason : (rawReason && typeof rawReason.kind === 'string' ? rawReason.kind : '')
              if (kind === 'max-tokens' || kind === 'error' || kind === 'aborted' || kind === 'interrupted') {
                try { abortSpeechForFailedTurn(evSid, Number.isFinite(turn) ? turn : null) } catch (e) { safeLog('warn', '[lysmor] 轮末清理朗读失败：' + String((e && e.message) || e).slice(0, 160)) }
              }
              if (kind === 'aborted' || kind === 'interrupted') {
                try { handleAbortedTurn(evSid, Number.isFinite(turn) ? turn : null, session) } catch (e) { safeLog('warn', '[lysmor] 中止轮处理失败：' + String((e && e.message) || e).slice(0, 160)) }
              }
              // v5：W 轮末本地渲染短 speakable 直接入 TTS 队列；turn/end 只做幂等兜底，
              // 不再等第二个冷 fork 的 Speaker 分支（它曾导致通话只有文字、没有声音）。
              try {
                if (branchSpeechActive(evSid) && !isTalkActive(evSid) && (!kind || kind === 'completed')) {
                  ensureCallFinalSpeech(evSid, Number.isFinite(turn) ? turn : null, session, kind || 'completed')
                }
              } catch { /* 分支语音调度失败不影响对话 */ }
            } else if (event.type === 'user/message') {
              const srcKind = String((data.source && data.source.kind) || '')
              if (srcKind.indexOf('plugin:') !== 0) {
                const raw = messageTextOf(data).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
                if (raw) { const d = sayDigests.get(evSid) || {}; d.task = raw.slice(0, 80); sayDigests.set(evSid, d) }
              }
            } else if (event.type === 'assistant/message') {
              const t = messageTextOf(data.message || data)
              if (t) { const d = sayDigests.get(evSid) || {}; d.last = t.slice(0, 200); sayDigests.set(evSid, d) }
            }
          }
        }
      } catch (e) { safeLog('warn', '[lysmor] M1-3 工作状态/中止写回失败：' + String((e && e.message) || e).slice(0, 160)) }
      if (!event || event.type !== 'assistant/message') return
      const sid = String(session?.header?.id ?? session?.id ?? '')
      if (!sid) return
      if (isTalkActive(sid)) return
      const raw = assistantTextOf(event.data && event.data.message)
      const mid = event.data && event.data.message && event.data.message.id
      if (mid && raw) rememberMessage(sid, mid, raw)
    })
  } catch { /* 旧宿主无 session/event 钩子：语音退化为手动试听与语音输入 */ }
  function speechSplitOpts(v, final) {
    const o = { final: !!final }
    if (v) {
      if (v.splitMinFirst != null) o.minFirst = v.splitMinFirst
      if (v.splitMaxFirst != null) o.maxFirst = v.splitMaxFirst
      if (v.splitRest != null) o.rest = v.splitRest
    }
    return o
  }
  /** 轮末把 final 切句入队：跳过本轮已流式入队/已播的同文句（多重集，保留重复句本身），
   *  sentenceId 接着该轮已用的序号递增；splitter 异常时退回旧的 stripForSpeech 整段入队。 */
  function enqueueTurnFinalText(sid, v, turn, text) {
    // H-2：T 会话轮末不朗读；T 回复由 /voice/say 的 talk 分支入父会话队列。
    if (isTalkActive(sid)) return false
    let r = null
    let failed = false
    try { r = splitForSpeech(String(text == null ? '' : text), speechSplitOpts(v, true)) } catch { failed = true }
    if (failed) {
      const fallback = stripForSpeech(String(text == null ? '' : text), v && v.tts ? v.tts.maxChars : 400)
      if (!fallback) return false
      const cur = newTurnSpeech(v, '', turn)
      cur.sentenceSeq = nextSentenceSeq(sid, turn)
      enqueueSentences(sid, cur, [fallback])
      if (cur.spoke && turn != null) spokeTurns.set(sid, { turn, at: Date.now(), text: (cur.queued || []).map(x => x.text).join('') })
      return cur.spoke
    }
    if (!r || r.thinking) return false
    const pieces = Array.isArray(r.pieces) ? r.pieces : []
    if (!pieces.length) return false
    const cleanPieces = []
    for (const piece of pieces) {
      const t = String(piece && typeof piece === 'object' ? piece.text : piece).replace(/^\s+/, '')
      if (t) cleanPieces.push(t)
    }
    if (!cleanPieces.length) return false
    // M7 Stage 2 H-4：流式已入队文本（可能因预算被截成前缀）若是本轮 final 清理文本的前缀，
    // 只把 final 尚未入队的后缀交给 enqueueSentences（仍受同一剩余预算约束），避免分组差异/截断导致重念或重复。
    {
      const qmPrefix = queuedBySession.get(sid)
      if (qmPrefix && qmPrefix.size) {
        const tkPrefix = speechTurnKey(turn)
        const includeOrphanNa = tkPrefix !== 'na'
        let queuedJoined = ''
        let hasQueued = false
        for (const [, info] of qmPrefix) {
          if (!info) continue
          const key = speechTurnKey(info.turn)
          // M1：数字 turn 的前缀匹配同时包含同 sid 的 na 孤儿条目（按入队顺序），其它数字 turn 不混入。
          if (key !== tkPrefix && !(includeOrphanNa && key === 'na')) continue
          queuedJoined += String(info.text == null ? '' : info.text)
          hasQueued = true
        }
        if (hasQueued && queuedJoined) {
          const piecesJoined = cleanPieces.join('')
          if (piecesJoined.startsWith(queuedJoined)) {
            if (piecesJoined.length === queuedJoined.length) return false
            let offset = queuedJoined.length
            let idx = 0
            while (idx < cleanPieces.length && offset >= cleanPieces[idx].length) {
              offset -= cleanPieces[idx].length
              idx += 1
            }
            const remainingPieces = []
            if (idx < cleanPieces.length) {
              const tail = cleanPieces[idx].slice(offset)
              if (tail) remainingPieces.push(tail)
              for (let j = idx + 1; j < cleanPieces.length; j++) remainingPieces.push(cleanPieces[j])
            }
            if (!remainingPieces.length) return false
            const curPrefix = newTurnSpeech(v, '', turn)
            curPrefix.sentenceSeq = nextSentenceSeq(sid, turn)
            enqueueSentences(sid, curPrefix, remainingPieces)
            if (curPrefix.spoke && turn != null) spokeTurns.set(sid, { turn, at: Date.now(), text: (curPrefix.queued || []).map(x => x.text).join('') })
            return curPrefix.spoke
          }
        }
      }
    }
    // 已入队（流式已切出的 sanitize 后句子，含被 cut 的旁白）与整句已播一起构成抵扣多重集：
    // final 再经 splitForSpeech(final=true) 切句后逐片抵扣，避免 Markdown/think 原文与清理文本失配导致重复入队。
    const normForDedupe = (s) => String(s == null ? '' : s).replace(/\s+/g, '')
    const counts = new Map()
    const addCount = (raw) => {
      const k = normForDedupe(raw)
      if (k) counts.set(k, (counts.get(k) || 0) + 1)
    }
    const queuedIds = new Set()
    const qm = queuedBySession.get(sid)
    if (qm) {
      for (const [qid, info] of qm) {
        if (!info || speechTurnKey(info.turn) !== speechTurnKey(turn)) continue
        queuedIds.add(qid)
        addCount(info.text)
      }
    }
    const spoken = spokenForTurn(sid, turn)
    for (const s of spoken) {
      if (!s) continue
      if (s.sentenceId && queuedIds.has(s.sentenceId)) continue
      const off = s.offsetChars
      const full = off == null || (typeof off === 'number' && Number.isFinite(off) && off >= String(s.text == null ? '' : s.text).length)
      if (!full) continue
      addCount(s.text)
    }
    const remaining = []
    for (const piece of pieces) {
      const t = String(piece && typeof piece === 'object' ? piece.text : piece).replace(/^\s+/, '')
      if (!t) continue
      const k = normForDedupe(t)
      const n = counts.get(k) || 0
      if (n > 0) { counts.set(k, n - 1); continue }
      remaining.push(t)
    }
    if (!remaining.length) return false
    const cur = newTurnSpeech(v, '', turn)
    cur.sentenceSeq = nextSentenceSeq(sid, turn)
    enqueueSentences(sid, cur, remaining)
    if (cur.spoke && turn != null) spokeTurns.set(sid, { turn, at: Date.now(), text: (cur.queued || []).map(x => x.text).join('') })
    return cur.spoke
  }
  /** 全局通话控制会话的轮末语音：复用短口语稿上限，避免把 W 长回复整篇念出；原文字仍在会话记录里。 */
  function enqueueControlCallFinalText(sid, v, turn, text) {
    // 主通话会话默认已边生成边逐句朗读；这里仅在流式未覆盖（例如关闭 streamSpeak）时补念剩余全文，
    // 不再把长回复压成 96 字短稿，避免「主会话只念一句摘要」。
    return enqueueTurnFinalText(sid, v, turn, String(text == null ? '' : text))
  }
  /** 轮次收口：清理该 sid 的已播账本与该轮已入队映射（写回成功/跳过都调用）。 */
  function clearSpeechTurn(sid, turn) {
    const tk = speechTurnKey(turn)
    const byTurn = spokenByTurn.get(sid)
    if (byTurn && byTurn instanceof Map) {
      byTurn.delete(tk)
      if (tk !== 'na') byTurn.delete('na')
      if (!byTurn.size) spokenByTurn.delete(sid)
    }
    sentenceSeqByTurn.delete(sentenceSeqCounterKey(sid, turn))
    if (tk !== 'na') sentenceSeqByTurn.delete(sentenceSeqCounterKey(sid, null))
    const qm = queuedBySession.get(sid)
    if (!qm) return
    for (const [qid, info] of [...qm]) {
      if (!info) continue
      const key = speechTurnKey(info.turn)
      // M1：除本轮 key 外同时清理该 sid 的 na 孤儿条目（turn=null 调用时 tk='na' 即清理 na）；不误删其它数字 turn。
      if (key === tk || key === 'na') qm.delete(qid)
    }
    if (!qm.size) queuedBySession.delete(sid)
  }
  // 轮末朗读（M2-4 §5.2）：先 classifyTurnSpeech（三级判定 + 已播即算）；final=null 不朗读（S-05）；
  // final 只补念流式还没念过的剩余句；work/final 只报长度不报正文。
  try {
    ctx.on?.('agent/turn-stopping', (payload) => {
      try {
        const agent = payload && payload.agent
        const session = agent && agent.session
        if (!session) return
        const sid = sessionKey(agent)
        if (!sid) return
        const isControlCall = !!(callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid))
        // H-2：T 会话的轮末朗读入口整体跳过（不发 work/final、不入 talk 自身队列）。
        if (isTalkActive(sid)) return
        if (isBranchSession(sid)) return
        const v = speechGate(sid)
        const turnNum = Number(payload.turn)
        const turn = Number.isFinite(turnNum) ? turnNum : null
        const events = typeof session.ownEvents === 'function' ? [...session.ownEvents()] : []
        const spoken = spokenForTurn(sid, turn)
        let lastAssistant = ''
        for (const ev of events) {
          if (!ev || ev.type !== 'assistant/message' || !ev.data) continue
          if (turn != null && Number.isFinite(ev.data.turn) && ev.data.turn !== turn) continue
          const t = messageTextOf(ev.data.message || ev.data)
          if (t && String(t).trim()) lastAssistant = String(t)
        }
        let vis = null
        try {
          const opts = { spoken }
          if (turn != null) opts.turn = turn
          vis = classifyTurnSpeech(events, opts)
        } catch { vis = null }
        let finalText = ''
        let finalTurn = turn
        const _lxTurnStop = (txt) => {
          try {
            const tNum = finalTurn != null ? Number(finalTurn) : NaN
            driveLive2dDirector('turn-stopping', sid, { turn: Number.isFinite(tNum) ? tNum : undefined, visibleText: String(txt || ''), final: true })
            let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
            const d = c.director || {}
            if (d.enabled === true && String(d.mode || 'hybrid') === 'sidecar') {
              const led = live2dDirector ? live2dDirector.getState(sid) : null
              const explicit = !!(led && led.used)
              live2dRequestSidecar(sid, 'settle', String(txt || '').slice(-600), explicit, Number.isFinite(tNum) ? tNum : undefined, undefined).catch(() => {})
            }
          } catch {}
        }
        if (vis) {
          if (!vis.final || !vis.final.text) {
            // 截断/工具无收尾/DSML 残片：final 为空时绝不拿最后一条 assistant 文本补念；控制通话只做形象兜底。
            _lxTurnStop(lastAssistant)
            if (isControlCall && lastAssistant) autoLive2dForControl(sid, lastAssistant, finalTurn)
            return
          } else {
            finalText = String(vis.final.text)
            if (finalTurn == null) finalTurn = vis.final.turn != null ? vis.final.turn : (vis.turn != null ? vis.turn : null)
            const out = { chars: finalText.length }
            if (finalTurn != null && Number.isFinite(Number(finalTurn))) out.turn = Number(finalTurn)
            try { eventBus.publish({ session: sid, lane: 'work', type: 'work/final', payload: out }) } catch { /* 事件失败不影响朗读 */ }
            // M6-4 B-1：超长 completed final 仍算完成（work/final 照发长度观测），但不可朗读、不入队。
            if (vis.final.speakable === false) {
              _lxTurnStop(finalText)
              if (isControlCall) autoLive2dForControl(sid, finalText, finalTurn)
              return
            }
          }
        } else {
          if (!lastAssistant) { _lxTurnStop(''); return }
          finalText = lastAssistant
        }
        _lxTurnStop(finalText || lastAssistant)
        if (isControlCall) autoLive2dForControl(sid, finalText, finalTurn)
        if (!v) return
        // v5：通话分支模式关闭 W 原文最终朗读；默认在主路径本地渲染 speakable 并立即入队。
        if (branchSpeechActive(sid)) {
          let speechMode = 'local'
          try { speechMode = String(branchConfig().speechMode || 'local') } catch { speechMode = 'local' }
          if (speechMode === 'branch') {
            try {
              const key = String(sid) + '|' + String(finalTurn == null ? 'na' : finalTurn)
              pendingSpeakerFinals.set(key, { sid, turn: finalTurn, finalText, v, at: Date.now() })
              const nowTs = Date.now()
              for (const [k, val] of pendingSpeakerFinals) if (!val || (nowTs - (val.at || 0)) > 60000) pendingSpeakerFinals.delete(k)
            } catch { /* ignore */ }
          } else {
            try { dispatchCallFinalSpeech(sid, finalTurn, finalText, v, 'turn-stopping') } catch { /* 本地语音失败不影响对话 */ }
          }
          return
        }
        // spokeTurns 记录 + 已吐句子覆盖 final 文本才不重念（不能只看 turn，否则工具轮 final 会被 commentary 压掉）。
        const done = spokeTurns.get(sid)
        const doneMatches = !!(done && (done.turn == null || turn == null || Number(done.turn) === turn) && Date.now() - done.at < 120000)
        const normText = (s) => String(s == null ? '' : s).replace(/\s+/g, '')
        if (doneMatches && done.text) {
          const joined = spoken.map(x => x && x.text != null ? x.text : '').join('')
          const nf = normText(finalText); const nd = normText(done.text); const nj = normText(joined)
          if (nd === nf || nj === nf) return
          // 通话控制会话是边做边说：中间进展与最终回复都会流式念出；只要最终稿已包含在已念内容里就不重念。
          if (isControlCall && nf && (nd.endsWith(nf) || nj.endsWith(nf) || nd.includes(nf) || nj.includes(nf))) return
        }
        if (callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) enqueueControlCallFinalText(sid, v, finalTurn, finalText)
        else enqueueTurnFinalText(sid, v, finalTurn, finalText)
      } catch { /* 朗读失败不影响对话 */ }
    })
  } catch { /* 旧宿主无 turn-stopping 钩子：只剩流式朗读 */ }
  // M1-3：共享写回函数（从原 turn-stopping 内联逻辑原样抽出；中止轮 turn/end 复用同一实现）。
  function writebackKey(sid, turn) {
    const n = Number(turn)
    return String(sid || '') + '|' + (Number.isFinite(n) ? String(n) : 'na')
  }
  function pruneTurnMap(map) {
    const nowTs = Date.now()
    for (const [k, at] of map) if (nowTs - at > WRITEBACK_TTL_MS) map.delete(k)
  }
  function writebackSeen(key) {
    const at = writebackDone.get(key)
    if (at === undefined) return false
    if (Date.now() - at > WRITEBACK_TTL_MS) { writebackDone.delete(key); return false }
    return true
  }
  /** 把一轮写回鱼脑（outbox 或直接 recordTurn）。source：'stop'（中止补写强制 source=stop）/
   *  缺省或 'text'（沿用原 proactive/text 判定）。同 sid|turn 只成功写一次（幂等，TTL 5 分钟）；
   *  失败或空内容会释放占位，允许另一条路径（如 aborted）重试。 */
  async function writebackTurn(opts) {
    const p = opts && typeof opts === 'object' ? opts : {}
    const session = p.session || (p.agent && p.agent.session)
    const sid = String(p.sid || sessionKey(p.agent) || '')
    const turn = Number(p.turn)
    const stopMode = p.source === 'stop'
    if (!session || !sid) return { written: false, skipped: true, reason: 'no-session' }
    // M3-4：T 通话线不写回鱼脑/outbox，也不动 turnStarted/写回账本（避免污染 parent）。
    if (isTalkActive(sid)) return { written: false, skipped: true, reason: 'talk' }
    if (isBranchSession(sid)) return { written: false, skipped: true, reason: 'branch-child' }
    let store = {}
    try { store = getStore() } catch { store = {} }
    const st = store[sid] || {}
    if (!isActiveSession(sid, store)) return { written: false, skipped: true, reason: 'inactive' }
    const key = writebackKey(sid, turn)
    pruneTurnMap(writebackDone)
    if (writebackSeen(key)) return { written: false, skipped: true, reason: 'duplicate', key }
    // 先占位（防并发双写）；失败/空内容时删除，允许另一路径重试。
    writebackDone.set(key, Date.now())
    try {
      turnStarted.delete(sid)
      try { flushPendingCues() } catch { /* 待发队列重试失败不影响轮次写回 */ }
      const events = typeof session.ownEvents === 'function' ? [...session.ownEvents()] : []
      let user = ''
      let assistant = ''
      for (const ev of events) {
        if (!ev || !ev.data) continue
        if (ev.type === 'user/message') {
          const srcKind = String((ev.data.source && ev.data.source.kind) || '')
          if (srcKind.indexOf('plugin:') === 0) continue
          if (Number.isFinite(turn) && Number.isFinite(ev.data.turn) && ev.data.turn !== turn) continue
          const raw = messageTextOf(ev.data)
          // 跳过 harness 注入的时间锚/系统提醒，只取用户真正说的话（多段时取最长的一段）
          const cleaned = raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
          if (!cleaned) continue
          if (!user || cleaned.length > user.length) user = cleaned
        } else if (ev.type === 'assistant/message') {
          if (Number.isFinite(turn) && ev.data.turn !== turn) continue
          const t = messageTextOf(ev.data.message || ev.data)
          if (t) assistant = t
        }
      }
      // M2-4 §5.2：写回文本 = 已播句子 ∪ 轮末 final（classifyTurnSpeech.rememberedText）；
      // 分类器异常则沿用旧提取的 assistant，保证仍可写回。
      // v4：分支模式已播口语稿是派生展示，不并入 W canonical 写回记忆；只写 W final/已播账本之外的 canonical 文本。
      const spoken = branchSpeechActive(sid) ? [] : spokenForTurn(sid, turn)
      let vis = null
      try {
        const vopts = { spoken }
        if (Number.isFinite(turn)) vopts.turn = turn
        vis = classifyTurnSpeech(events, vopts)
      } catch { vis = null }
      if (vis) {
        assistant = String(vis.rememberedText || '')
        // 流式已完整念过的句子若本身包含在 final 文本里，合并时不要重复记两遍（部分播放片段仍保留，
        // 由 classifyTurnSpeech 的「partial 片段 + 完整 final」口径处理）。
        try {
          const hasFinalEntry = Array.isArray(vis.remembered) && vis.remembered.some(x => x && x.source === 'final')
          if (vis.final && vis.final.text && hasFinalEntry) {
            const fullTexts = new Set()
            for (const it of spoken) {
              if (!it || typeof it.text !== 'string' || !it.text.trim()) continue
              const off = it.offsetChars
              const full = off == null || (typeof off === 'number' && Number.isFinite(off) && off >= it.text.length)
              if (full) fullTexts.add(it.text)
            }
            const rawFinal = String(vis.final.text)
            const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '')
            const variants = [rawFinal, norm(rawFinal)]
            try {
              const fr = splitForSpeech(rawFinal, { final: true })
              if (fr && !fr.thinking && Array.isArray(fr.pieces)) {
                const clean = fr.pieces.map(x => String(x && x.text != null ? x.text : '')).join('')
                variants.push(clean, norm(clean))
              }
            } catch { /* 清理失败只用 raw final 判断 */ }
            const kept = vis.remembered.filter((item) => {
              if (!item || item.source !== 'spoken') return true
              const t = String(item.text || '')
              if (!fullTexts.has(t)) return true
              const covered = variants.some(v => v.includes(t) || norm(v).includes(norm(t)))
              return !covered
            })
            assistant = kept.map(x => String(x && x.text != null ? x.text : '')).join('\n')
          }
        } catch { /* 去重辅助失败时保留 classifyTurnSpeech 原 rememberedText */ }
        // S-05：工具→无收尾（非中止轮）不写回；中止轮（source=stop）始终写回（S-12）。
        if (!stopMode && !vis.final && !assistant) {
          writebackDone.delete(key)
          clearSpeechTurn(sid, turn)
          return { written: false, skipped: true, reason: 'no-final' }
        }
      }
      if (!user && !assistant) { writebackDone.delete(key); clearSpeechTurn(sid, turn); return { written: false, skipped: true, reason: 'empty' } }
      const pa = proactivePending.get(sid)
      const isProactiveTurn = !!pa && (Date.now() - pa.at < 5 * 60 * 1000)
      if (isProactiveTurn) proactivePending.delete(sid)
      const rec = {
        sid,
        turn: Number.isFinite(turn) ? turn : null,
        mode: st.rational ? 'rational' : 'normal',
        source: stopMode ? 'stop' : (isProactiveTurn ? 'proactive' : 'text'),
        user: String(user || '').slice(0, 2000),
        assistant: String(assistant || '').slice(0, 32000),
        assistant_played_ms: (cache.played && Number.isFinite(cache.played[sid])) ? cache.played[sid] : null,
      }
      let heldRec = null
      if (proto.shouldHold()) {
        // M4-3 §5.8 / S-30：protocolVersion/schemaVersion 不匹配 → 写路径直接进独立 held，
        // 不 append 到 outbox（不占队头、不动 outbox 游标）；对话继续。
        if (!held) throw new Error('held unavailable: protocol version mismatch')
        heldRec = prepareTurnRecord(rec)
        held.append(heldRec)
      } else if (outbox) {
        outbox.append(rec)
        outbox.kick()
      } else {
        const b2 = await withBase()
        const t2 = await tokenOf()
        await recordTurn(b2, t2, rec.user, rec.assistant)
      }
      if (cache.played) delete cache.played[sid]
      cache.fishSyncError = null
      clearSpeechTurn(sid, turn)
      writebackDone.set(key, Date.now())
      return heldRec ? { written: true, held: true, rec: heldRec } : { written: true, rec }
    } catch (e) {
      writebackDone.delete(key)
      // E-19：写回失败不影响对话，但**必须留痕**——否则「DSH 里聊过的轮次没进鱼脑」
      // 会表现为「她完全不记得刚才说过什么」，且没有任何可查的线索。
      cache.fishSyncError = 'recordTurn: ' + String((e && e.message) || e).slice(0, 200)
      safeLog('warn', '[lysmor] 轮次写回鱼脑失败：' + cache.fishSyncError)
      return { written: false, error: cache.fishSyncError }
    }
  }
  // M1-3：同一 turn/end(aborted/interrupted) 只处理一次（写回 + 滞留补唤醒）；与写回去重表分开，
  // 保证 turn-stopping 已写回过的轮次仍会检查 inbox 滞留。
  function handleAbortedTurn(sid, turn, sessionArg) {
    if (!sid || isTalkActive(sid) || isBranchSession(sid)) return
    sayDiag.abortEvents += 1
    const key = writebackKey(sid, turn)
    pruneTurnMap(abortHandled)
    const at = abortHandled.get(key)
    if (at !== undefined && Date.now() - at <= WRITEBACK_TTL_MS) return
    abortHandled.set(key, Date.now())
    const agent = resolveAgent(sid) || liveAgents.get(sid) || null
    const session = sessionArg || (agent && agent.session) || null
    // 写回异步补一次（同一 writebackTurn 实现；source='stop'；失败留痕在函数内）。
    try {
      const p = writebackTurn({ agent, session, sid, turn, source: 'stop' })
      if (p && typeof p.catch === 'function') p.catch((e) => { safeLog('warn', '[lysmor] 中止轮写回失败：' + String((e && e.message) || e).slice(0, 160)) })
    } catch (e) { safeLog('warn', '[lysmor] 中止轮写回失败：' + String((e && e.message) || e).slice(0, 160)) }
    // X2 滞留补唤醒：inbox 形状可用（nextStep/nextTurn 都是数字）才调；不猜字段。
    // 无论空不空都调（admission 自己判断 + per-stop 幂等闩）；形状不符/无 agent 跳过并计数。
    try {
      let inbox = null
      if (agent) { try { inbox = agent.inbox } catch { inbox = null } }
      // 宿主真值：nextStep/nextTurn 是 readonly UserMessage[]（inbox.ts:149/154）；数字形态兼容旧桩。
      const numOrArr = (v) => Array.isArray(v) || (typeof v === 'number' && Number.isFinite(v))
      const okShape = inbox && typeof inbox === 'object' && numOrArr(inbox.nextStep) && numOrArr(inbox.nextTurn)
      if (okShape) {
        sayDiag.afterStopCalled += 1
        if (sayService && typeof sayService.afterStop === 'function') {
          const rw = sayService.afterStop({ session: sid, turn: Number.isFinite(Number(turn)) ? Number(turn) : undefined, inbox })
          if (rw && rw.error) safeLog('warn', '[lysmor] 滞留补唤醒失败：' + String((rw.error && rw.error.message) || rw.error))
        }
      } else {
        sayDiag.afterStopSkipped += 1
      }
    } catch (e) {
      sayDiag.afterStopSkipped += 1
      safeLog('warn', '[lysmor] 滞留补唤醒失败：' + String((e && e.message) || e).slice(0, 160))
    }
  }
  // L3 轮次写回：把 DSH 原生会话的一轮交回鱼脑（独立 NDJSON + kernel 队列），
  // 让 today-summary / 主动性决策看得见对话发生过；不写 standalone_chat.db、不改记忆写入方。
  try {
    ctx.on?.('agent/turn-stopping', async (payload) => {
      try {
        const agent = payload && payload.agent
        const session = agent && agent.session
        if (!session) return
        const sid = sessionKey(agent)
        if (!sid) return
        if (isTalkActive(sid)) return
        if (isBranchSession(sid)) return
        await writebackTurn({ agent, session, sid, turn: payload && payload.turn })
      } catch (e) {
        cache.fishSyncError = 'recordTurn: ' + String((e && e.message) || e).slice(0, 200)
        safeLog('warn', '[lysmor] 轮次写回鱼脑失败：' + cache.fishSyncError)
      }
    })
  } catch { /* 旧宿主无 turn-stopping 钩子 */ }

  ctx.commands?.register?.({
    name: 'lysmor',
    description: '把当前会话绑定为「她的会话」（Lysmor 具身会话）。参数：status 查看状态、on 绑定、off 解绑、preview 预览注入；无参数切换绑定。',
    input: { hint: '[status|on|off|preview]' },
    handler: invocation => {
      const sid = sessionKey(invocation?.agent)
      if (!sid) return { kind: 'error', text: '无法识别当前会话，绑定失败。' }
      const all = getStore(); const st = all[sid] || (all[sid] = {})
      const arg = String(invocation?.rawInput || '').trim().toLowerCase()
      if (arg === 'status') {
        return { kind: 'success', text: '本会话绑定状态：' + (st.bound ? '已绑定' : '未绑定') + '；主会话：' + ((primarySid() || '未指定') === sid ? '本会话' : (primarySid() || '未指定')) + '；绝对理智模式：' + (st.rational ? '开启' : '关闭') + '。' }
      }
      if (arg === 'preview') {
        const roots = dataRoots()
        const section = buildSectionText(sid, { [sid]: { bound: true, rational: false } }, cache, roots)
        const volatile = buildVolatileText(sid, { [sid]: { bound: true, rational: false } }, cache, roots)
        return { kind: 'success', text: '稳定前缀（systemPrompt.section）' + section.length + ' 字；每步易变（agent/pre-step）' + volatile.length + ' 字。\n预览只读：打开工作台「人格」页签看全文。' }
      }
      if (arg === 'on' || arg.indexOf('on ') === 0) {
        const takeover = arg.indexOf('takeover') >= 0 || String(invocation && invocation.rawInput || '').indexOf('--takeover') >= 0
        const claimed = claimPrimary(sid, takeover)
        if (!claimed.ok) return { kind: 'error', text: '已有主会话 ' + claimed.existing + '；要抢占请用 /lysmor on --takeover（旧主会话降级为只读附着：不再注入、不写记忆、不收主动消息）。' }
        st.bound = true
      } else if (arg === 'off') {
        // E9：解绑 primary 时确定性选举下一个 bound 或清空为 ''（saveStore 合并语义要求用 '' 覆盖）。
        stateSetBound(getStore(), sid, false)
      } else {
        stateSetBound(getStore(), sid, !st.bound)
      }
      saveStore()
      try { syncExposureAgent(invocation && invocation.agent); syncExposureAll() } catch { /* ignore */ }
      return { kind: 'success', text: st.bound
        ? '已绑定：本会话现在是「她的会话」——DSH 是大脑，你直接在本会话内思考与回应；人格卡进系统提示词稳定前缀，生命/记忆/快照每步作为尾部状态追加。鱼脑只做后台状态与记忆辅助（lysmor_send 为可选辅助通道，不是每句必经）。再次 /lysmor 解绑。'
        : '已解绑：本会话恢复普通会话，Lysmor 零注入（不介入）。' }
    },
  })

  ctx.commands?.register?.({
    name: 'rational',
    description: '绝对理智模式：本会话切换纯理性任务执行（无情感表达、无陪伴语气、直接给结论）。再次执行关闭。',
    input: { hint: '无参数' },
    handler: invocation => {
      const sid = sessionKey(invocation?.agent)
      if (!sid) return { kind: 'error', text: '无法识别当前会话，切换失败。' }
      const all = getStore(); const st = all[sid] || (all[sid] = {})
      st.rational = !st.rational
      saveStore()
      try { syncExposureAgent(invocation && invocation.agent) } catch { /* ignore */ }
      return { kind: 'success', text: st.rational
        ? '绝对理智模式已开启（仅本会话）：纯理性任务执行，无情感化表达。再次 /rational 关闭。'
        : '绝对理智模式已关闭（本会话）。' }
    },
  })

  // ---- agent tools T-001..T-004 (global tool face; passive, never auto-invoked) ----
  // 工具输出契约（活样板 @michengai/dsh-pua/lib/runtime.js:177-180）：register() 要求 output { schema, render }；
  // schema 用标准 JSON Schema（register 不经过 defineTool 的 DSL 转换），execute 直接返回 schema 声明的值。
  const toolOutput = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
  }
  // 视觉服务在 webCtx 注入块内初始化（依赖宿主 llm/attachments）；工具在调用时读取，未就绪如实说明。
  let visionService = null

  // ---- 全局通话控制面 + DSH 管理工具（内置工作区 Lysmor-Sessions）----
  callHub = createCallHub({
    ctx, stateDir: STATE_DIR,
    log: (level, msg) => { try { safeLog(level, '[lysmor-call] ' + msg) } catch {} },
    onControlCreated: (sid) => {
      try { const all = getStore(); const st = all[sid] || (all[sid] = {}); st.bound = true; st.control = true; saveStore() } catch (e) { try { safeLog('warn', '[lysmor-call] 控制会话状态落盘失败：' + String((e && e.message) || e)) } catch {} }
      try { syncExposureForSid(sid) } catch { /* ignore */ }
    },
    onCallActive: (sid, mode) => {
      try { setVoiceMode(sid, mode) } catch (e) { try { safeLog('warn', '[lysmor-call] setVoiceMode 失败：' + String((e && e.message) || e)) } catch {} }
      // 侧车通话会话登记：fire-and-forget，失败不影响通话；callId 去重（start 路由同一 callId 再触发也不会重复 open）。
      try { const a = callHub && callHub.active; if (a && a.callId) sidecarOpenCall(a.callId, a.controlSid || sid) } catch {}
      try { syncExposureForSid(sid) } catch { /* ignore */ }
    },
    onCallEnded: (sid) => {
      try { setVoiceMode(sid, 'off') } catch {}
      // call-hub 在此回调时 active 仍指向旧通话：读到 callId 通知侧车收尾（once/in-flight 防重，不 await 阻塞队列）。
      try { const a = callHub && callHub.active; if (a && a.callId) { sidecarEndCall(a.callId); if (visionService) visionService.clear(String(a.callId)) } } catch {}
      try { clearVoiceEmotion(sid); LIVE2D_TURN.delete(String(sid || '')); clearExposureAnimateAttemptsForSid(sid) } catch {}
      try { if (typeof cleanupCallDelegations === 'function') cleanupCallDelegations(sid) } catch { /* ignore */ }
      // 结束通话即退出控制态：旧会话不再被当作当前通话主会话，也不再注入 CALL_CONTROL_PROMPT。
      try {
        const all = getStore(); const st = all[sid] || null
        if (st && st.control === true) {
          st.control = false; st.wasControl = true
          // E9：退出控制态后回到普通 bound 会话；若当前无显式 primary，则显式认领该会话，保证收紧回 bound 工具面而非 unbound。
          if (!statePrimarySid(all)) stateSetBound(all, sid, true)
          saveStore()
        }
      } catch (e) { try { safeLog('warn', '[lysmor-call] 清除控制态失败：' + String((e && e.message) || e)) } catch {} }
      // call-hub 在本回调返回后才把 active 置空；microtask 等 isControlSession(sid) 变 false 后再重算作用域。
      try { queueMicrotask(() => { try { syncExposureForSid(sid) } catch { /* ignore */ } }) } catch { /* ignore */ }
    },
    isControlBusy: (sid) => { try { return workStates.has(sid) || isTurnActive(sid) } catch { return false } },
    cancelControl: async (sid) => {
      const sc = typeof ctx.get === 'function' ? ctx.get('sessionController') : null
      if (!sc || typeof sc.cancel !== 'function') throw new Error('宿主缺少 sessionController.cancel，无法取消控制轮')
      await sc.cancel({ sessionId: sid })
    },
    isControlState: (sid) => { try { const st = getStore()[sid]; return !!(st && st.control === true) } catch { return false } },
  })
  try { const p = callHub.init(); if (p && typeof p.catch === 'function') p.catch((e) => { try { safeLog('warn', '[lysmor-call] 初始化 Lysmor-Sessions 工作区失败：' + String((e && e.message) || e)) } catch {} }) } catch (e) { try { safeLog('warn', '[lysmor-call] 初始化失败：' + String((e && e.message) || e)) } catch {} }
  // ---- P1–P3：自由动作 Rig Catalog / 校验编译器 / 能力门控下发（flag 默认关闭；旧 op 不变） ----
  // ---- P4–P7：宿主侧导演/契约/内联/工坊/旁路 状态与辅助（全部只存元数据，不写正文） ----
  let live2dDirector = null
  let live2dDirectorSig = ''
  let live2dWorkshop = null
let live2dWorkshopSig = ''
  let live2dSidecar = null
  let live2dSidecarSig = ''
  const live2dActionOrigin = new Map()
  const live2dThinkingTimers = new Map()
  const live2dSettleTimers = new Map()
  const live2dVisibleBuf = new Map()
  function live2dClientOnline() { return (Date.now() - Number(LIVE2D_CLIENT.at || 0)) < 5000 }
  function live2dSemanticToCommand(sem) {
    const raw = String(sem || '')
    const map = { curious: 'tilt', happy: 'smile', neutral: 'nod', calm: 'nod', excited: 'smile', surprise: 'surprise' }
    const cmd = map[raw] || raw
    const allowed = ['nod', 'shake', 'tilt', 'smile', 'lookLeft', 'lookRight', 'think', 'wink', 'sleepy', 'heart', 'pout', 'shy', 'surprise', 'angry']
    if (!allowed.includes(cmd)) return null
    return { op: 'action', action: cmd, priority: 1, kind: 'auto' }
  }
  function live2dTrimOrigin() {
    while (live2dActionOrigin.size > 240) { const k = live2dActionOrigin.keys().next().value; live2dActionOrigin.delete(k) }
  }
  function clearLive2dThinking(sid) {
    const t = live2dThinkingTimers.get(String(sid || ''))
    if (t) { try { clearTimeout(t) } catch {} live2dThinkingTimers.delete(String(sid || '')) }
  }
  function scheduleLive2dThinking(sid) {
    const key = String(sid || ''); if (!key) return
    clearLive2dThinking(key)
    const timer = setTimeout(() => {
      live2dThinkingTimers.delete(key)
      try {
        const d = live2dDirector
        if (!d) return
        const cur = d.getState(key)
        if (!cur || cur.phase !== 'thinking') return
        driveLive2dDirector('thinking-tick', key, { turn: cur.turn, step: cur.step })
        const after = d.getState(key)
        if (after && after.phase === 'thinking') scheduleLive2dThinking(key)
      } catch { /* 心跳失败不影响主流程 */ }
    }, 850)
    try { if (typeof timer.unref === 'function') timer.unref() } catch {}
    live2dThinkingTimers.set(key, timer)
  }
  function live2dDirectorEmit(ev) {
    if (!ev || !ev.sid) return
    if (ev.type === 'phase') {
      LIVE2D_METRICS.phaseTransitions += 1
      LIVE2D_METRICS.phases[ev.phase] = (Number(LIVE2D_METRICS.phases[ev.phase]) || 0) + 1
      publishAvatarEvent('avatar/phase', { sessionId: ev.sid, turn: ev.turn, step: ev.step, payload: { phase: ev.phase, turn: ev.turn, step: ev.step, ttlMs: 1500 } })
      if (ev.phase === 'thinking') scheduleLive2dThinking(ev.sid)
      else clearLive2dThinking(ev.sid)
      if (ev.phase === 'settle') scheduleLive2dSettle(ev.sid)
      else clearLive2dSettle(ev.sid)
      return
    }
    if (ev.type === 'action' && ev.action && ev.action.semantic) {
      const act = ev.action
      const cmd = live2dSemanticToCommand(act.semantic)
      if (!cmd) return
      const source = act.source === 'runtime' ? 'runtime' : 'director'
      const ttlMs = Number(act.ttlMs) > 0 ? Number(act.ttlMs) : 1500
      const it = LIVE2D_ACTIONS.push(cmd, { source, sid: ev.sid, turn: ev.turn == null ? null : ev.turn, step: ev.step == null ? null : ev.step, priority: 1, ttlMs, protocolVersion: 2 })
      LIVE2D_METRICS.actionsBySource[source] = (Number(LIVE2D_METRICS.actionsBySource[source]) || 0) + 1
      if (ev.seq != null) { live2dActionOrigin.set(it.seq, { sid: String(ev.sid), directorSeq: ev.seq, source }); live2dTrimOrigin() }
      publishAvatarEvent('avatar/cue', { sessionId: ev.sid, turn: ev.turn, step: ev.step, payload: Object.assign({}, it, { sessionId: String(ev.sid).slice(0, 64), turn: ev.turn == null ? null : ev.turn, step: ev.step == null ? null : ev.step }) })
    }
  }
  function ensureLive2dDirector() {
    let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
    const d = c.director || {}
    const sig = JSON.stringify([!!d.enabled, String(d.mode || 'hybrid'), d.shadow === true, d.cooldownSameMs, d.gestureMinGapMs, d.maxAutoPerTurn, d.globalMaxPer10s, d.thinkingHeartbeatMs, d.settleToIdleMs, d.ttlMs])
    if (live2dDirector && live2dDirectorSig === sig) return live2dDirector
    if (live2dDirector) clearLive2dDirectorTimers()
    live2dDirector = createLive2dDirector({
      config: {
        shadow: d.shadow === true, clientConnected: live2dClientOnline(),
        cooldownSameMs: d.cooldownSameMs, gestureMinGapMs: d.gestureMinGapMs,
        maxAutoPerTurn: d.maxAutoPerTurn, globalMaxPer10s: d.globalMaxPer10s,
        thinkingHeartbeatMs: d.thinkingHeartbeatMs, settleToIdleMs: d.settleToIdleMs, ttlMs: d.ttlMs,
      },
      emit: (ev) => { try { live2dDirectorEmit(ev) } catch { /* 导演事件失败不影响主流程 */ } },
    })
    live2dDirectorSig = sig
    return live2dDirector
  }
  function live2dDirectorEnabled() {
    try { const d = (loadConfig().live2d || {}).director || {}; return d.enabled === true } catch { return false }
  }
  function live2dDirectorOwning(sid) {
    try {
      if (!sid || !live2dDirectorEnabled()) return false
      const d = (loadConfig().live2d || {}).director || {}
      if (d.shadow === true) return false
      if (!live2dDirector) return false
      const led = live2dDirector.getState(sid)
      return !!(led && led.phase && led.phase !== 'idle')
    } catch { return false }
  }
  function clearLive2dSettle(sid) {
    const t = live2dSettleTimers.get(String(sid || ''))
    if (t) { try { clearTimeout(t) } catch {} live2dSettleTimers.delete(String(sid || '')) }
  }
  function clearLive2dDirectorTimers() {
    for (const t of live2dThinkingTimers.values()) { try { clearTimeout(t) } catch {} }
    live2dThinkingTimers.clear()
    for (const t of live2dSettleTimers.values()) { try { clearTimeout(t) } catch {} }
    live2dSettleTimers.clear()
  }
  function scheduleLive2dSettle(sid) {
    const key = String(sid || ''); if (!key) return
    clearLive2dSettle(key)
    let d = {}; try { d = (loadConfig().live2d || {}).director || {} } catch { d = {} }
    const ms = Math.max(50, Number.isFinite(Number(d.settleToIdleMs)) ? Number(d.settleToIdleMs) : 1800)
    const timer = setTimeout(() => {
      live2dSettleTimers.delete(key)
      try {
        if (!live2dDirector) return
        const cur = live2dDirector.getState(key)
        if (!cur || cur.phase !== 'settle') return
        driveLive2dDirector('settle-timeout', key, {})
      } catch {}
    }, ms + 20)
    try { if (typeof timer.unref === 'function') timer.unref() } catch {}
    live2dSettleTimers.set(key, timer)
  }
  function driveLive2dDirector(type, sid, payload) {
    try {
      if (!sid || !live2dDirectorEnabled()) return null
      const store = getStore()
      const st = store[sid] || {}
      if (!isActiveSession(sid, store) || st.rational) return null
      if (isTalkActive(sid) || isBranchSession(sid)) return null
      const d = ensureLive2dDirector()
      const ev = Object.assign({ type, sid: String(sid), clientConnected: live2dClientOnline() }, payload && typeof payload === 'object' ? payload : {})
      const res = d.handleEvent(ev)
      if (res && res.cancelAuto) {
        publishAvatarEvent('avatar/cancel', { sessionId: sid, turn: res.ledger ? res.ledger.turn : undefined, step: res.ledger ? res.ledger.step : undefined, payload: { reason: 'interrupted', seqs: [] } })
      }
      return res
    } catch { return null }
  }
  function live2dContractCompensation(sid, st) {
    try {
      if (!sid || !st || !st.bound || st.rational) return { text: '', entryIds: [] }
      if (isTalkActive(sid) || isBranchSession(sid)) return { text: '', entryIds: [] }
      const f = live2dFeatureFlags()
      const cur = { enabled: f.contract, bound: true, scope: 'bound', rational: false, freeMotion: f.freeMotion, inlineMarkers: f.inlineMarkers }
      const prev = motionSectionFlags.get(sid)
      let text = ''
      let entryIds = []
      if (prev) {
        text = buildContractCompensation(prev, cur)
        entryIds = compensationEntryIds(prev, cur)
      } else if (cur.enabled) {
        const prior = { enabled: false, bound: true, scope: 'bound', freeMotion: false, inlineMarkers: false }
        text = buildContractCompensation(prior, cur)
        entryIds = compensationEntryIds(prior, cur)
      }
      motionSectionFlags.set(sid, cur)
      return { text: text || '', entryIds: Array.isArray(entryIds) ? entryIds : [] }
    } catch { return { text: '', entryIds: [] } }
  }
  function live2dMotionTail(sid, payload, st) {
    try {
      if (!sid || !st || !st.bound || st.rational) return { text: '', entryIds: [] }
      const f = live2dFeatureFlags()
      if (!f.contract) return { text: '', entryIds: [] }
      const d = live2dDirectorEnabled() ? ensureLive2dDirector() : null
      const led = d ? d.getState(sid) : null
      const phase = led && led.phase ? led.phase : 'thinking'
      const turn = Number.isFinite(Number(payload && payload.turn)) ? Number(payload.turn) : (led ? led.turn : 0)
      const step = Number.isFinite(Number(payload && payload.step)) ? Number(payload.step) : (led ? led.step : 1)
      const lastAction = led && led.lastActionKey ? { op: led.lastActionKey, ageMs: led.lastActionAt ? Math.max(0, Date.now() - led.lastActionAt) : undefined } : null
      const cooldownMs = led && led.cooldownUntil ? Math.max(0, led.cooldownUntil - Date.now()) : 0
      const opts = { enabled: true, bound: true, scope: 'bound', phase, turn, step, source: 'pre-step', lastAction, cooldownMs, freeMotion: f.freeMotion, inlineMarkers: f.inlineMarkers, clientConnected: live2dClientOnline() }
      const text = buildPhaseText(opts)
      if (!text) return { text: '', entryIds: [] }
      return { text, entryIds: phaseEntryIds(opts) }
    } catch { return { text: '', entryIds: [] } }
  }
  function live2dComposeMotion(text, sid, payload, st, limit) {
    try {
      if (!sid || !st || !st.bound || st.rational) return { text: String(text || ''), entryIds: [] }
      const comp = live2dContractCompensation(sid, st)
      const tail = live2dMotionTail(sid, payload, st)
      return composeMotionText(text, { compText: comp.text, compIds: comp.entryIds || [], tailText: tail.text, tailIds: tail.entryIds || [] }, limit)
    } catch { return { text: String(text || ''), entryIds: [] } }
  }
  function live2dGetWorkshop() {
    let cat = null
    try { cat = exposureRigCatalog() } catch { cat = null }
    const usable = !!(cat && cat.ok !== false)
    const sig = usable ? [String(cat.modelId || ''), String(cat.modelHash || ''), String(Number(LIVE2D_RUNTIME_PARAMS.at) || 0)].join('|') : 'unavailable'
    if (live2dWorkshop && live2dWorkshopSig === sig) return live2dWorkshop
    live2dWorkshop = createWorkshop({ stateDir: STATE_DIR, catalog: usable ? cat : null })
    live2dWorkshopSig = sig
    return live2dWorkshop
  }
  async function live2dSidecarInvoke(req, opts) {
    try {
      let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
      const d = c.director || {}
      const provider = String(d.provider || '').trim()
      const model = String(d.model || '').trim()
      if (!provider || !model) return { ok: false, code: 'UNSUPPORTED_STRUCTURED' }
      let svc = null
      try { svc = typeof ctx.get === 'function' ? ctx.get('llm') : null } catch { svc = null }
      if (!svc && ctx && ctx.llm) svc = ctx.llm
      if (!svc || typeof svc.stream !== 'function') return { ok: false, code: 'UNSUPPORTED_STRUCTURED' }
      const signal = opts && opts.signal
      let raw = ''
      let finished = null
      const tools = [{ name: req.toolName, description: req.system, parameters: req.schema }]
      const it = svc.stream({ provider, model, system: '', messages: [{ role: 'user', content: [{ type: 'text', text: req.user }] }], tools, toolChoice: req.toolChoice, maxTokens: Number(d.maxTokens) || 256, signal, purpose: 'live2d-motion-sidecar' })
      for await (const chunk of it) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') raw += chunk.text
        else if (chunk.type === 'tool-call-delta' && typeof chunk.argumentsDelta === 'string') raw += chunk.argumentsDelta
        else if (chunk.type === 'tool-call' && chunk.arguments != null) raw += typeof chunk.arguments === 'string' ? chunk.arguments : JSON.stringify(chunk.arguments)
        else if (chunk.type === 'finish') { finished = chunk; break }
      }
      if (finished && finished.reason && finished.reason.kind === 'aborted') return { ok: false, code: 'TIMEOUT' }
      if (!raw) return { ok: false, code: 'ERROR' }
      return { ok: true, raw }
    } catch (e) {
      if (e && (e.name === 'AbortError' || String(e.message || '').toLowerCase().includes('abort'))) return { ok: false, code: 'TIMEOUT' }
      return { ok: false, code: 'ERROR' }
    }
  }
  function live2dGetSidecar() {
    let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
    const d = c.director || {}
    const mode = String(d.mode || 'hybrid')
    const enabled = d.enabled === true && mode === 'sidecar'
    const sig = JSON.stringify([enabled, mode, d.provider || '', d.model || '', d.maxCallsPerTurn, d.maxTokens, d.timeoutMs, d.supportsStructured === true])
    if (live2dSidecar && live2dSidecarSig === sig) return live2dSidecar
    const cfg = Object.assign({}, SIDECAR_DEFAULTS, { enabled, mode, maxCallsPerTurn: Number(d.maxCallsPerTurn) || SIDECAR_DEFAULTS.maxCallsPerTurn, thinkingTimeoutMs: Number(d.timeoutMs) || SIDECAR_DEFAULTS.thinkingTimeoutMs, maxTokens: Number(d.maxTokens) || 256, supportsStructured: d.supportsStructured === true })
    live2dSidecar = createSidecarDirector({
      config: cfg,
      invoke: live2dSidecarInvoke,
      validatePlan: (plan) => {
        try {
          if (!plan || typeof plan !== 'object' || Array.isArray(plan)) return { ok: false, code: 'INVALID_PLAN' }
          if (plan.clip && typeof plan.clip === 'object') {
            const cat = exposureRigCatalog()
            if (!cat || cat.ok === false) return { ok: false, code: 'RIG_UNAVAILABLE' }
            const r = compileMotionProgram(plan.clip, cat)
            if (!r || !r.ok) return { ok: false, code: (r && r.code) || 'INVALID_PLAN' }
            return { ok: true, clip: r.clip }
          }
          if (typeof plan.quickCue === 'string') {
            const cmd = live2dSemanticToCommand(plan.quickCue)
            if (!cmd) return { ok: false, code: 'UNSUPPORTED_SEMANTIC' }
            return { ok: true, action: { op: cmd.op, action: cmd.action } }
          }
          return { ok: false, code: 'INVALID_PLAN' }
        } catch { return { ok: false, code: 'INVALID_PLAN' } }
      },
    })
    live2dSidecarSig = sig
    return live2dSidecar
  }
  function live2dQueueSidecarAction(sid, res, turn, step) {
    try {
      if (!res || res.status !== 'ok' || !res.action) return
      const act = res.action
      const source = 'director'
      const ttlMs = Number(act.ttlMs) > 0 ? Number(act.ttlMs) : 1500
      let item = null
      if (act.clip && Array.isArray(act.clip.tracks)) item = { op: 'animate', clip: act.clip, priority: 1, kind: 'clip' }
      else if (act.op === 'action' && act.action) item = { op: 'action', action: String(act.action), priority: 1, kind: 'auto' }
      if (!item) return
      const it = LIVE2D_ACTIONS.push(item, { source, sid, turn: turn == null ? null : turn, step: step == null ? null : step, priority: 1, ttlMs, protocolVersion: 2, via: 'sidecar' })
      LIVE2D_METRICS.actionsBySource.director = (Number(LIVE2D_METRICS.actionsBySource.director) || 0) + 1
      publishAvatarEvent('avatar/cue', { sessionId: sid, turn, step, payload: Object.assign({}, it, { sessionId: String(sid).slice(0, 64), turn: turn == null ? null : turn, step: step == null ? null : step }) })
    } catch {}
  }
  function live2dRequestSidecar(sid, phase, visibleText, explicitActionActive, turn, step) {
    try {
      let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
      const d = c.director || {}
      if (!(d.enabled === true && String(d.mode || 'hybrid') === 'sidecar')) return Promise.resolve(null)
      const sc = live2dGetSidecar()
      LIVE2D_METRICS.sidecar.calls += 1
      return sc.request({ phase, sid, turn, step, visibleText: visibleText || '', explicitActionActive: explicitActionActive === true }).then((res) => {
        try {
          const st = String((res && res.status) || '')
          const ec = String((res && res.errorCode) || '')
          const sm = LIVE2D_METRICS.sidecar
          if (st === 'ok') sm.ok = (Number(sm.ok) || 0) + 1
          if (st === 'fallback') sm.fallback = (Number(sm.fallback) || 0) + 1
          if (st === 'skipped') sm.skipped = (Number(sm.skipped) || 0) + 1
          if (st === 'unavailable') sm.unavailable = (Number(sm.unavailable) || 0) + 1
          if (st === 'explicit') sm.explicit = (Number(sm.explicit) || 0) + 1
          if (st === 'busy') sm.busy = (Number(sm.busy) || 0) + 1
          if (st === 'cooldown') { sm.cooldown = (Number(sm.cooldown) || 0) + 1; sm.breaker = (Number(sm.breaker) || 0) + 1 }
          if (ec === 'TIMEOUT') sm.timeouts = (Number(sm.timeouts) || 0) + 1
          if (ec === 'INVALID_JSON' || ec === 'INVALID_PLAN') sm.invalid = (Number(sm.invalid) || 0) + 1
          if (ec === 'CANCELLED') sm.cancelled = (Number(sm.cancelled) || 0) + 1
          if (ec === 'STALE' || (res && res.meta && res.meta.stale === true)) sm.stale = (Number(sm.stale) || 0) + 1
          if (ec === 'UNSUPPORTED_STRUCTURED') sm.unsupported = (Number(sm.unsupported) || 0) + 1
          if (ec === 'ERROR') sm.errors = (Number(sm.errors) || 0) + 1
        } catch { /* 指标失败不影响动作下发 */ }
        if (res && res.status === 'ok') live2dQueueSidecarAction(sid, res, turn, step)
        return res
      }).catch(() => { try { LIVE2D_METRICS.sidecar.errors = (Number(LIVE2D_METRICS.sidecar.errors) || 0) + 1 } catch {}; return null })
    } catch { return Promise.resolve(null) }
  }
  function live2dDispatchInline(sid, action, turn, step) {
    try {
      if (!sid || !action || typeof action.command !== 'string') return
      const command = action.command
      const p = action.params && typeof action.params === 'object' ? action.params : {}
      let cmd = null
      if (command === 'stop') cmd = { op: 'reset', priority: 3 }
      else if (command === 'camera') {
        cmd = { op: 'camera', priority: 2 }
        if (typeof p.preset === 'string') cmd.preset = p.preset
        if (Number.isFinite(Number(p.zoom))) cmd.zoom = Number(p.zoom)
        if (Number.isFinite(Number(p.x))) cmd.x = Number(p.x)
        if (Number.isFinite(Number(p.y))) cmd.y = Number(p.y)
        if (Number.isFinite(Number(p.durationMs))) cmd.durationMs = Number(p.durationMs)
      } else if (command === 'stage') {
        cmd = { op: 'stage', priority: 2 }
        if (Number.isFinite(Number(p.x))) cmd.x = Number(p.x)
        if (Number.isFinite(Number(p.y))) cmd.y = Number(p.y)
        if (Number.isFinite(Number(p.scale))) cmd.scale = Number(p.scale)
        if (Number.isFinite(Number(p.durationMs))) cmd.durationMs = Number(p.durationMs)
      } else {
        cmd = { op: 'action', action: command, priority: 2 }
        if (Number.isFinite(Number(p.amp))) cmd.amp = Math.max(0, Math.min(1, Number(p.amp)))
        if (Number.isFinite(Number(p.durationMs))) cmd.durationMs = Math.max(0, Math.min(8000, Number(p.durationMs)))
      }
      const ttlMs = command === 'stop' ? 15000 : 1500
      const it = LIVE2D_ACTIONS.push(cmd, { source: 'inline', sid, turn: turn == null ? null : turn, step: step == null ? null : step, priority: cmd.priority || 2, ttlMs, protocolVersion: 2 })
      LIVE2D_METRICS.actionsBySource.inline = (Number(LIVE2D_METRICS.actionsBySource.inline) || 0) + 1
      LIVE2D_METRICS.inline.accepted = (Number(LIVE2D_METRICS.inline.accepted) || 0) + 1
      if (live2dDirector) { try { live2dDirector.recordAction(sid, { source: 'inline', op: command, seq: it.seq, controlSummary: command }) } catch {} }
      try { markLive2dUsed(sid, command === 'smile' || command === 'heart' || command === 'wave') } catch {}
      publishAvatarEvent('avatar/cue', { sessionId: sid, turn: turn == null ? null : turn, step: step == null ? null : step, payload: Object.assign({}, it, { sessionId: String(sid).slice(0, 64), turn: turn == null ? null : turn, step: step == null ? null : step }) })
    } catch {}
  }
  function live2dInlineOutboundActive(sid) {
    try {
      if (!sid) return false
      const f = live2dFeatureFlags()
      if (!f.inlineMarkers) return false
      const store = getStore()
      const st = store[sid] || {}
      if (!isActiveSession(sid, store) || st.rational) return false
      if (isTalkActive(sid) || isBranchSession(sid)) return false
      return true
    } catch { return false }
  }
  // E3：经宿主正式出站钩子 llm/stream（@mode waterfall）在文本进入 agent-loop 之前过滤标记。
  // 仅处理主对话请求（带 sessionId 且 purpose 为空）；旁路辅助模型调用原样透传。
  function installLive2dInlineOutboundHook() {
    try {
      if (typeof ctx.on !== 'function') return false
      ctx.on('llm/stream', (options, next) => {
        let active = false
        let sid = ''
        try {
          sid = options && options.sessionId != null ? String(options.sessionId) : ''
          active = !!(sid && options && options.purpose === undefined && live2dInlineOutboundActive(sid))
        } catch { active = false }
        const source = next()
        if (!active) return source
        const ws = workStates.get(sid) || {}
        const turn = ws && ws.turn != null && Number.isFinite(Number(ws.turn)) ? Number(ws.turn) : null
        return transformInlineOutboundStream(source, {
          onAction: (action) => { try { live2dDispatchInline(sid, action, turn, null) } catch { /* 动作失败不影响文本 */ } },
          onRejected: () => { try { LIVE2D_METRICS.inline.rejected = (Number(LIVE2D_METRICS.inline.rejected) || 0) + 1 } catch { /* ignore */ } },
        })
      }, { global: true, prepend: true })
      return true
    } catch { return false }
  }
  function live2dOnAssistantFrame(payload) {
    try {
      const frame = payload && payload.frame
      const agent = payload && payload.agent
      const sid = agent ? sessionKey(agent) : ''
      if (!frame || !sid) return payload
      if (isTalkActive(sid) || isBranchSession(sid)) return payload
      const _store = getStore(); const _st = _store[sid] || {}
      if (!isActiveSession(sid, _store) || _st.rational) return payload
      const ft = String(frame.type || '')
      const turnNum = Number(frame.turn)
      const turn = Number.isFinite(turnNum) ? turnNum : undefined
      if (ft === 'start') {
        live2dVisibleBuf.set(sid, '')
        driveLive2dDirector('assistant-start', sid, { turn })
        return payload
      }
      if (ft === 'chunk' && frame.chunk && typeof frame.chunk === 'object') {
        const ch = frame.chunk
        if (ch.type === 'text-delta' && typeof ch.text === 'string' && ch.text) {
          // 文本已由 llm/stream 正式钩子过滤；这里只做可见缓冲/导演相位，不再假装改写宿主帧。
          const visible = ch.text
          const prev = live2dVisibleBuf.get(sid) || ''
          const next = (prev + visible).slice(-8000)
          live2dVisibleBuf.set(sid, next)
          driveLive2dDirector('text-delta', sid, { turn, visibleText: visible })
          if (/[。！？!?；;\n]/.test(visible.slice(-2))) {
            try {
              let c = {}; try { c = loadConfig().live2d || {} } catch { c = {} }
              const d = c.director || {}
              if (d.enabled === true && String(d.mode || 'hybrid') === 'sidecar') {
                const led = live2dDirector ? live2dDirector.getState(sid) : null
                const explicit = !!(led && led.used && led.history && led.history.slice(-1).some((h) => h && (h.source === 'llm' || h.source === 'inline')))
                live2dRequestSidecar(sid, 'speaking', next.slice(-600), explicit, turn, frame.step).catch(() => {})
              }
            } catch {}
          }
          return payload
        }
        if (streamChunkIsTool(ch)) driveLive2dDirector('tool-call', sid, { turn })
        return payload
      }
      if (ft === 'end') {
        driveLive2dDirector('tts-end', sid, { turn })
        return payload
      }
    } catch {}
    return payload
  }
  // 必须在本函数定义之后执行（函数声明会提升，但这里紧跟定义保持阅读顺序）。
  inlineOutboundHookReady = installLive2dInlineOutboundHook()
  let exposureRigCache = null
  function exposureRigCatalog() {
    try {
      const rtAt = Number(LIVE2D_RUNTIME_PARAMS.at) || 0
      if (exposureRigCache && exposureRigCache.rtAt === rtAt) return exposureRigCache.catalog
      const cat = loadRigCatalog({ assetsDir: LIVE2D_ASSET_DIR, runtimeParams: LIVE2D_RUNTIME_PARAMS.params || [] })
      exposureRigCache = { rtAt, catalog: cat }
      return cat
    } catch (e) { return { ok: false, error: String((e && e.message) || e) } }
  }
  function runExposureLive2dRig(args) {
    const cat = exposureRigCatalog()
    if (!cat || cat.ok === false) return { ok: false, code: 'RIG_UNAVAILABLE', error: '模型画像不可读：' + String((cat && cat.error) || 'model files missing'), hint: '旧 op（list/action/expression/emotion/perform/camera/stage/params/reset）仍可用' }
    const a = args && typeof args === 'object' ? args : {}
    const detail = ['summary', 'full', 'references'].includes(String(a.detail || '')) ? String(a.detail) : 'summary'
    const opts = { detail, group: a.group || a.rigGroup || undefined, limit: Number.isFinite(Number(a.limit)) ? Number(a.limit) : undefined, offset: Number.isFinite(Number(a.offset)) ? Number(a.offset) : undefined }
    return summarizeRig(cat, opts)
  }
  async function runExposureLive2dAnimate(args, exec) {
    const a = args && typeof args === 'object' ? args : {}
    const sid = sessionKey(exec && exec.agent)
    const dryRun = a.dryRun === true
    const turn = currentTurnOf(sid)
    const attemptKey = exposureAnimateAttemptKey(sid, turn)
    let attemptsUsed = 0
    if (!dryRun) {
      // E7：入口先按 sid 清掉旧 turn，再检查上限并计数；校验失败/未入队也消耗当次尝试。
      pruneExposureAnimateAttemptsForSid(sid, attemptKey)
      const attempts = Number(LIVE2D_ANIMATE_ATTEMPTS.get(attemptKey) || 0)
      if (attempts >= LIVE2D_ANIMATE_MAX_ATTEMPTS) {
        return { ok: false, code: 'E_ANIMATE_LIMIT', validation: { status: 'rejected', code: 'E_ANIMATE_LIMIT', retry_reason: '本轮 animate 已尝试 ' + LIVE2D_ANIMATE_MAX_ATTEMPTS + ' 次（含校验失败），已达上限；请改用 op=action/perform/emotion，或交给运行时/导演兜底', path: '' }, attemptsRemaining: 0, hint: '未入队；本轮 animate 尝试次数已用尽' }
      }
      attemptsUsed = attempts + 1
      LIVE2D_ANIMATE_ATTEMPTS.set(attemptKey, attemptsUsed)
      try { if (LIVE2D_TURN.has(String(sid))) LIVE2D_TURN.get(String(sid)).animateAttempts = attemptsUsed } catch {}
    }
    const attemptsRemaining = Math.max(0, LIVE2D_ANIMATE_MAX_ATTEMPTS - attemptsUsed)
    const finish = (r, retryHint) => {
      if (dryRun) return r
      r.attemptsRemaining = attemptsRemaining
      if (retryHint) r.hint = exposureAnimateRetryHint(attemptsRemaining)
      return r
    }
    let cfg = {}; try { cfg = loadConfig() } catch { cfg = {} }
    const free = (cfg.live2d && cfg.live2d.freeMotion) || {}
    const enabled = free.enabled === true
    const mixerEnabled = !!(cfg.live2d && cfg.live2d.clipMixer && cfg.live2d.clipMixer.enabled === true)
    if (!dryRun && !enabled) return finish({ ok: false, code: 'FEATURE_DISABLED', validation: { status: 'rejected', code: 'FEATURE_DISABLED', retry_reason: 'op=animate 未开启（live2d.freeMotion.enabled=false）；可继续用 op=action/perform/emotion/camera/stage，或让负责人启用后再试。' }, hint: '未入队' }, false)
    if (!dryRun && !mixerEnabled) return finish({ ok: false, code: 'FEATURE_DISABLED', validation: { status: 'rejected', code: 'FEATURE_DISABLED', retry_reason: '客户端 clipMixer 回退开关关闭（live2d.clipMixer.enabled=false）；请启用新混合器或改用 op=action/perform/camera/stage。' }, hint: '未入队' }, false)
    const cat = exposureRigCatalog()
    if (!cat || cat.ok === false) return finish({ ok: false, code: 'RIG_UNAVAILABLE', validation: { status: 'rejected', code: 'RIG_UNAVAILABLE', retry_reason: '模型画像不可读：' + String((cat && cat.error) || 'model files missing') }, hint: '未入队；旧 op 仍可用' }, false)
    let result = null
    try {
      if (Array.isArray(a.cues)) result = compileRealtimeCues({ cues: a.cues }, cat)
      else if (a.program && typeof a.program === 'object') result = compileMotionProgram(a.program, cat)
      else return finish({ ok: false, code: 'SCHEMA_INVALID', validation: { status: 'rejected', code: 'SCHEMA_INVALID', retry_reason: 'animate 需要 program（MotionProgram 对象）或 cues（1..3 条实时 cue）', path: 'program' }, hint: '未入队' }, true)
    } catch (e) {
      return finish({ ok: false, code: 'SCHEMA_INVALID', validation: { status: 'rejected', code: 'SCHEMA_INVALID', retry_reason: '程序无法解析：' + String((e && e.message) || e).slice(0, 160), path: '' }, hint: '未入队' }, true)
    }
    if (!result || !result.ok) {
      const v = { status: 'rejected', code: (result && result.code) || 'SCHEMA_INVALID', retry_reason: (result && (result.retry_reason || result.hint)) || 'MotionProgram 校验失败', path: (result && result.path) != null ? result.path : '' }
      live2dMetricBump('validationReject', v.code)
      for (const k of ['availableControls', 'supportedProps', 'cueIndex', 'code', 'detail']) if (result && result[k] !== undefined && k !== 'code') v[k] = result[k]
      return finish({ ok: false, code: v.code, validation: v, hint: '未入队' }, true)
    }
    const clips = Array.isArray(result.clips) ? result.clips : [result.clip]
    if (!clips.length || clips.some(c => !c || !Array.isArray(c.tracks))) return finish({ ok: false, code: 'SCHEMA_INVALID', validation: { status: 'rejected', code: 'SCHEMA_INVALID', retry_reason: '编译器未返回可执行 clip', path: 'program' }, hint: '未入队' }, true)
    if (dryRun) {
      return { ok: true, dryRun: true, validation: { status: 'ok' }, summary: clips.map(c => ({ name: c.name || '', durationMs: c.durationMs, priority: c.priority, tracks: (c.tracks || []).length, stageTracks: (c.stageTracks || []).length, cameraTracks: (c.cameraTracks || []).length, events: (c.events || []).length })), clientConnected: !!(Date.now() - LIVE2D_CLIENT.at < 5000), freeMotionEnabled: enabled, hint: 'dryRun 只校验与编译预演：不入队、不触发客户端动作、不写任何文件' }
    }
    const cap = LIVE2D_CLIENT_CAPABILITIES
    const supports = Array.isArray(cap.supports) ? cap.supports : []
    const connected = (Date.now() - LIVE2D_CLIENT.at) < 5000 && (Date.now() - cap.at) < 5000 && Number(cap.protocolVersion || 0) >= 2 && supports.includes('clipMixer')
    if (!connected) return finish({ ok: false, code: 'E_CLIENT_UNSUPPORTED', validation: { status: 'rejected', code: 'E_CLIENT_UNSUPPORTED', retry_reason: '当前客户端未连接或未上报 clipMixer / protocolVersion>=2；请刷新 DSH 页面加载新客户端，或改用 op=action/perform/params' }, clientConnected: (Date.now() - LIVE2D_CLIENT.at) < 5000, hint: '未入队；旧 op 仍可用' }, false)
    const seqs = []; let delay = 0; let total = 0
    for (const clip of clips) {
      const dur = Number(clip.durationMs) || 0
      const ttlMs = 15000
      const it = LIVE2D_ACTIONS.push({ op: 'animate', clip: clip, kind: 'clip', priority: Number.isFinite(Number(clip.priority)) ? Number(clip.priority) : 2, protocolVersion: 2, ttlMs: ttlMs, delayMs: delay }, { source: 'tool', turn: turn == null ? null : turn, step: 1, ttlMs: ttlMs, protocolVersion: 2, delayMs: delay })
      seqs.push(it.seq); total += dur; delay += dur
    }
    live2dMetricBump('actionsBySource', 'llm')
    if (sid) {
      markLive2dUsed(sid, clips.some(c => (c.events || []).some(e => e && e.op === 'emotion')))
      try { if (LIVE2D_TURN.has(String(sid))) LIVE2D_TURN.get(String(sid)).animateAttempts = attemptsUsed } catch {}
      try { if (live2dDirectorEnabled()) ensureLive2dDirector().recordAction(sid, { source: 'llm', op: 'animate', seq: seqs[0], controlSummary: clips[0].name || 'animate' }) } catch {}
    }
    return {
      ok: true,
      queued: { seq: seqs[0], seqs: seqs, op: 'animate', name: clips[0].name || (a.program && a.program.name) || 'animate', durationMs: total, priority: clips[0].priority == null ? 2 : clips[0].priority },
      validation: { status: 'ok' },
      clientConnected: true,
      clientCapabilities: { protocolVersion: cap.protocolVersion, supports: supports.slice() },
      attemptsRemaining: attemptsRemaining,
      hint: '已入队；客户端经推送/800ms 轮询取走执行；实际渲染完成以客户端 ack 为准（入队回执不等于已渲染）',
    }
  }

  function runExposureLive2dWorkshop(args, exec) {
    try {
      const a = args && typeof args === 'object' ? args : {}
      let cfg = {}; try { cfg = loadConfig() } catch { cfg = {} }
      const enabled = !!(cfg.live2d && cfg.live2d.workshop && cfg.live2d.workshop.enabled === true)
      if (!enabled) return { ok: false, code: 'FEATURE_DISABLED', retry_reason: 'op=workshop 未开启（live2d.workshop.enabled=false）', hint: '未读写本机工坊存储' }
      const w = a.workshop && typeof a.workshop === 'object' ? a.workshop : a
      const action = String(w.action || 'list').toLowerCase()
      const cat = exposureRigCatalog()
      if (!cat || cat.ok === false) return { ok: false, code: 'RIG_UNAVAILABLE', error: '模型画像不可读：' + String((cat && cat.error) || 'model files missing') }
      const ws = live2dGetWorkshop()
      const modelId = String(cat.modelId || LIVE2D_MODEL_ID)
      const modelHash = String(cat.modelHash || '')
      if (action === 'list') return ws.list({ includeDisabled: w.includeDisabled === true, modelId, modelHash: modelHash || undefined, catalog: cat })
      if (action === 'stats') return ws.stats()
      if (action === 'save') return ws.save({ name: w.name, program: w.program || a.program, modelId, modelHash: modelHash || undefined, catalog: cat })
      if (action === 'repair') return ws.repair()
      const id = String(w.id || '')
      if (action === 'preview' || action === 'load') {
        const r = action === 'preview' ? ws.preview({ id, modelId, modelHash: modelHash || undefined, catalog: cat }) : ws.load({ id, modelId, modelHash: modelHash || undefined, catalog: cat })
        if (r && r.ok && action === 'preview' && w.play !== false) {
          try {
            const mixer = !!(cfg.live2d && cfg.live2d.clipMixer && cfg.live2d.clipMixer.enabled === true)
            const cap = LIVE2D_CLIENT_CAPABILITIES
            const connected = live2dClientOnline() && Number(cap.protocolVersion || 0) >= 2 && Array.isArray(cap.supports) && cap.supports.includes('clipMixer')
            if (mixer && connected && r.clip) {
              const sid = sessionKey(exec && exec.agent)
              const it = LIVE2D_ACTIONS.push({ op: 'animate', clip: r.clip, priority: Number.isFinite(Number(r.clip.priority)) ? Number(r.clip.priority) : 2, kind: 'clip' }, { source: 'tool', turn: currentTurnOf(sid), ttlMs: 15000, protocolVersion: 2 })
              r.queued = { seq: it.seq, op: 'animate' }
              LIVE2D_METRICS.actionsBySource.llm = (Number(LIVE2D_METRICS.actionsBySource.llm) || 0) + 1
            } else r.hint = '预览未入队：需要开启 clipMixer 且新客户端握手在线'
          } catch {}
        }
        return r
      }
      if (action === 'delete') return ws.delete({ id, modelId })
      if (action === 'disable') return ws.disable({ id, modelId })
      if (action === 'enable') return ws.enable({ id, modelId, modelHash: modelHash || undefined, catalog: cat })
      if (action === 'export') return ws.exportMotion3({ id, modelId, modelHash: modelHash || undefined, catalog: cat, outDir: String(w.outDir || '') })
      return { ok: false, code: 'SCHEMA_INVALID', error: '未知 workshop action：' + action }
    } catch (e) { return { ok: false, code: 'WORKSHOP_ERROR', error: String((e && e.message) || e).slice(0, 200) } }
  }

  const EXPOSURE_HANDLERS = Object.create(null)
  try {
    const callHandlers = createCallToolHandlers({ ctx, stateDir: STATE_DIR, sessionState: { getStore, saveStore }, registerCleanup: (fn) => { if (typeof fn === 'function') cleanupCallDelegations = fn } })
    for (const [n, h] of Object.entries(callHandlers)) EXPOSURE_HANDLERS[n] = h
  } catch (e) { try { safeLog('warn', '[lysmor-call] 初始化管理工具处理器失败：' + String((e && e.message) || e)) } catch {} }

  EXPOSURE_HANDLERS.lysmor_capabilities = async function () {
      const has = (n) => { try { return Boolean(typeof ctx.get === 'function' ? ctx.get(n) : null) } catch { return false } }
      const cf = configFault()
      const caps = {
        version: 2,
        systemPrompt: Boolean(ctx.systemPrompt && typeof ctx.systemPrompt.section === 'function'),
        tools: Boolean(ctx.tools && typeof ctx.tools.register === 'function'),
        llm: has('llm'),
        attachments: has('attachments'),
        credentials: has('credentials'),
        webServer: has('webServer'),
        agents: has('agents'),
        config: cf ? { ok: false, stage: cf.stage || null, path: cf.path || null } : { ok: true },
        primary: primarySid() || null,
        outbox: outbox ? outbox.scan() : { disabled: true },
        protocol: protocolSnapshot(),
        cue: cache.cue,
        llmProxy: cache.llmProxy,
        exposure: (() => { let c = {}; try { c = loadConfig() } catch { c = {} } return Object.assign({}, manifestSummary(EXPOSURE_MANIFEST), { scopeMode: normalizeExposureConfig(c).scopeEnforcement }) })(),
      }
      return JSON.stringify(caps, null, 2)
    }
    EXPOSURE_HANDLERS.lysmor_send = async function (args) {
      const frames = []
      const b = await withBase()
      const token = await tokenOf()
      const payload = { text: String(args.text) }
      if (args.image_b64) payload.image_b64 = String(args.image_b64)
      const iter = await sendStreaming(b, token, payload)
      for await (const fr of iter) frames.push(fr)
      const errs = frames.filter(fr => fr.frame === 'error').map(fr => String(fr.error || fr.err || fr.message || '未知错误'))
      if (errs.length) return '桥返回错误（她的回复未生成）：' + errs[0]
      let text = frames.filter(fr => fr.frame === 't').map(fr => fr.text ?? fr.t ?? fr.content ?? '').join('')
      if (!text) {
        const doneFr = frames.filter(fr => fr.frame === 'done' && typeof fr.text === 'string' && fr.text)
        if (doneFr.length) text = doneFr[doneFr.length - 1].text
      }
      // 富事件如实上报（2026-12-15）：img/voice/art 帧载荷是 base64/引用，整段塞进模型上下文
      // 有害无益，但静默丢弃就是假绿——只报存在与数量，完整帧可经 /api/lysmor/send（NDJSON）获取。
      const imgN = frames.filter(fr => fr.frame === 'img').length
      const voiceN = frames.filter(fr => fr.frame === 'voice').length
      const artN = frames.filter(fr => fr.frame === 'art').length
      let extras = ''
      if (imgN || voiceN || artN) {
        const parts = []
        if (imgN) parts.push('贴纸/图片×' + imgN)
        if (voiceN) parts.push('语音×' + voiceN)
        if (artN) parts.push('画作×' + artN)
        extras = contextText('ctx.volatile.attached-events', { parts: parts.join('、') }, { scope: 'bound' })
      }
      if (text) return text + extras
      const raw = frames.filter(fr => fr.frame === 'raw').map(fr => String(fr.line || '')).join('\n').slice(0, 400)
      if (raw) return '桥返回非 NDJSON 内容：' + raw
      if (extras) return '（本次无文本帧）' + extras
      return '(桥返回空回复：无文本帧也无错误帧，请用 lysmor_health 确认桥状态)'
    }
    EXPOSURE_HANDLERS.lysmor_health = async function () {
      // E-14：描述承诺「三态灯（绿/黄/红）」，但桥不可达/模式不符时 bridgeCall 直接抛，
      // 调用方永远拿不到「红」——只能看到异常。这里把失败渲染成红灯 + 原因（如实，不静默）。
      let r
      try {
        r = await bridgeCall((b, t) => healthCheck(b, t), 'health')
      } catch (e) {
        return '红：桥不可达或模式不符（' + String((e && e.message) || e).slice(0, 160) + '）'
      }
      try { await runHandshake() } catch { /* 握手失败不改变健康三态灯 */ }
      const p = r.proactive || {}
      const ps = proto.get()
      const detail = '（mode=' + String(r.mode || '?') + ' · proactive live=' + String(p.live) + ' · disabled=' + String(p.proactive_disabled) + ' · last_at=' + String(p.last_at) + ' · threshold_secs=' + String(p.threshold_secs) + ' · protocol=' + String(ps.compatible) + (ps.reason ? '/' + ps.reason : '') + ' · held=' + String(heldSnapshot().count) + '）'
      return r.triState === 'green' && p.live === true
        ? '绿：栈活且主动性活' + detail
        : r.triState === 'yellow' ? '黄：栈活但主动性死' + detail : '红：桥不可达或模式不符' + detail
    }
   EXPOSURE_HANDLERS.lysmor_push = async function (args) {
      // E-13：描述里的「0/缺省=从当前最大 seq 初始化（不回放历史）」以前没实现，
      // 实际会返回全部历史。现在按描述实现：缺省只给游标，不回放。
      const raw = args.since
      const since = Number.isFinite(Number(raw)) ? Number(raw) : 0
      if (!Number.isFinite(Number(raw)) || since <= 0) {
        const r0 = await bridgeCall((b, t) => pushSince(b, t, 0), 'push')
        const last = Number(r0 && r0.last) || 0
        return '（已初始化：当前最大 seq=' + last + '，未回放历史。后续用 since=' + last + ' 增量拉取）'
      }
      const r = await bridgeCall((b, t) => pushSince(b, t, since), 'push')
      const items = Array.isArray(r.items) ? r.items : []
      return items.length ? items.map(i => '[' + i.seq + '] ' + i.text).join('\n') : '(无新推送)'
   }
    EXPOSURE_HANDLERS.lysmor_doodles = async function () {
      const r = await bridgeCall((b, t) => latestDoodle(b, t), 'doodles')
      return JSON.stringify(r).slice(0, 2000)
    }
    EXPOSURE_HANDLERS.lysmor_rational_mode = async function (args, exec) {
      const sid = sessionKey(exec?.agent)
      if (!sid) throw new Error('无法识别当前会话，无法切换绝对理智模式。')
      const action = String(args.action || 'status').toLowerCase()
      const all = getStore(); const st = all[sid] || (all[sid] = {})
      if (action === 'on' || action === 'off') {
        st.rational = action === 'on'
        saveStore()
        try { syncExposureAgent(exec && exec.agent) } catch { /* ignore */ }
      }
      const now = !!st.rational
      return action === 'status'
        ? (now ? '绝对理智模式：当前会话已开启。' : '绝对理智模式：当前会话未开启。')
        : (now ? '绝对理智模式已开启（仅本会话）：直接给结论、禁情感化表达。' : '绝对理智模式已关闭（本会话），恢复正常表达。')
    }

  // ---- T-005..T-011: bridge 全量工具面（Q3「桥上有什么就注册什么」，2026-12-15）----
    EXPOSURE_HANDLERS.lysmor_today = async function () {
      const r = await bridgeCall((b, t) => todaySummary(b, t), 'today-summary')
      return JSON.stringify(r).slice(0, 2000)
    }
    EXPOSURE_HANDLERS.lysmor_proactive = async function () {
      const r = await bridgeCall((b, t) => proactiveStatus(b, t), 'proactive-status')
      return JSON.stringify(r).slice(0, 1500)
    }
    EXPOSURE_HANDLERS.lysmor_alert = async function () {
      const r = await bridgeCall((b, t) => systemAlert(b, t), 'system-alert')
      if (r && r.active) return contextText('ctx.tool.health-alert', { text: String(r.text || r.status || '未知警报') })
      return '当前无系统警报（status=' + String((r && r.status) || 'ok') + '）'
    }
    EXPOSURE_HANDLERS.lysmor_screen = async function () {
      const r = await bridgeCall((b, t) => screenNote(b, t), 'screen')
      const text = String((r && r.text) || '').trim()
      return text || '（屏幕笔记为空：她最近没有写下屏幕观察。来源：鱼脑 /api/screen，ok=' + String(r && r.ok) + '）'
    }
    EXPOSURE_HANDLERS.lysmor_see = async function (args, exec) {
      const sid = sessionKey(exec?.agent)
      if (!callHub) return '通话控制面未初始化，无法看摄像头画面。'
      try { await callHub.state() } catch {}
      const active = callHub.active
      if (!active || !active.callId) return '当前没有进行中的通话，无法看摄像头画面：需要用户先开启视频通话并授权摄像头。'
      if (!sid || typeof callHub.isControlSession !== 'function' || !callHub.isControlSession(sid)) return '只有当前通话控制会话可以调用 lysmor_see 查看对方画面。'
      if (active.mode !== 'video') return '当前是语音通话，没有最近一次可用画面（请先切换到视频通话并授权摄像头/屏幕）。'
      if (!visionService) return '视觉服务尚未就绪：宿主 Web 服务或 llm/attachments 服务不可用，暂时无法看图（如实说明，不假装看见）。'
      const callId = String(active.callId)
      const fresh = !(args && args.fresh === false)
      const question = String((args && args.question) || '').trim().slice(0, 400)
      if (!fresh) {
        const last = visionService.latest(callId)
        if (last && last.ok) return '最近一次观察（' + Math.round((Date.now() - Number(last.at || 0)) / 1000) + ' 秒前，' + (last.source === 'screen' ? '屏幕' : '摄像头') + '）：' + last.text + '\n（只根据这条观察回应，没看到的别编。）'
        const err = last && last.error ? String(last.error).slice(0, 160) : '还没有观察到画面'
        return '没有最近一次可用画面（' + err + '）：如需新画面请用 fresh:true 请求一帧；先如实告诉对方你现在没看到。'
      }
      const req = visionService.request(callId, question)
      // 等待预算必须覆盖：客户端轮询间隔（2.5s）+ 视觉模型超时（10s）+ 网络/调度余量。
      const got = await visionService.waitFor(callId, req.seq, 15000)
      if (got && got.ok && Number(got.seq || 0) >= req.seq) {
        return '你此刻看见了（' + new Date(Number(got.at) || Date.now()).toLocaleTimeString('zh-CN', { hour12: false }) + '，' + (got.source === 'screen' ? '屏幕' : '摄像头') + '）：' + got.text + '\n（这是你此刻真实的画面观察，用第一人称自然回应；只有这些内容，没看到的别编。）'
      }
      const last = visionService.latest(callId)
      if (last && last.ok && (Date.now() - Number(last.at || 0)) < 60000) {
        return '没有及时收到新画面；最近一次观察（' + Math.round((Date.now() - Number(last.at || 0)) / 1000) + ' 秒前）：' + last.text + '\n（只能基于这条旧观察，必要时如实告诉对方刚才没看清。）'
      }
      const why = String((got && got.error) || (last && last.error) || '等待画面超时').slice(0, 160)
      return '没有收到可用画面（' + why + '）：可能对方未开启视频画面、摄像头权限被拒，或宿主视觉模型调用失败。如实告诉对方你现在看不到，不要假装看见。'
    }
    EXPOSURE_HANDLERS.lysmor_draw = async function (args) {
      // 预检（2026-12-16）：出画路径改由插件配置的 art 段驱动。后端压根没配也没在跑时，
      // 直接把「怎么配」说清楚，而不是让用户等一次完整的失败往返。
      const cfg = loadConfig()
      const art = (cfg && cfg.art) || {}
      const api = String(art.apiBase || 'http://127.0.0.1:8188').replace(new RegExp('/+$'), '')
      let alive = false
      try {
        const r = await fetch(api + '/system_stats', { signal: AbortSignal.timeout(1200) })
        alive = r.ok
      } catch { alive = false }
      if (!alive && !String(art.comfyRoot || '').trim() && !String(art.comfyMain || '').trim()) {
        return '画不出来：生图后端（ComfyUI）没在运行，插件配置里也没填安装路径。这是环境阻塞，不是她拒绝。\n'
          + '配置：设置 → 插件配置 → Lysmor 出画后端 → 「ComfyUI 安装根」（填 ComfyUI 目录），或先自己启动 ComfyUI 监听 ' + api + ' 后重试。'
      }
      try {
        const r = await bridgeCall((b, t) => drawArt(b, t, args.idea, args.title), 'draw')
        return JSON.stringify(r).slice(0, 2000)
      } catch (e) {
        return '出画失败（如实报错，不是她拒绝）：' + String((e && e.message) || e).slice(0, 400)
      }
    }
    EXPOSURE_HANDLERS.lysmor_state = async function () {
      const roots = dataRoots()
      let life = await fetchLifeState({ port: Number(process.env.LYSMOR_LIFEVIZ_PORT) || 8005 })
      if (!life.ok) {
        const fileRes = readLifeFile({ repoRoot: roots.repoRoot, fishRuntimeDir: roots.fishRuntimeDir })
        if (fileRes.ok) life = fileRes
      }
      return renderLifeDigest(life)
    }
  function runMemoryCli(script, cliArgs, timeoutMs = 30000) {
    return new Promise((resolve) => {
      const bins = process.platform === 'win32' ? [['py', ['-3']], ['python', []]] : [['python3', []], ['python', []]]
      let idx = 0
      const next = (lastErr) => {
        if (idx >= bins.length) { resolve({ ok: false, error: String((lastErr && lastErr.message) || lastErr || '找不到可用的 Python') }); return }
        const [bin, prefix] = bins[idx++]
        try {
          execFile(bin, [...prefix, script, ...cliArgs], { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
            const textOut = String(stdout || '').trim()
            let parsed = null
            try { parsed = JSON.parse(textOut.split('\n').pop() || '') } catch { parsed = null }
            if (parsed && typeof parsed === 'object') { resolve(parsed); return }
            if (err && (err.code === 'ENOENT' || err.code === 'EACCES')) { next(err); return }
            resolve({ ok: false, error: String(stderr || textOut || (err && err.message) || '记忆工具没有返回 JSON').slice(0, 300) })
          })
        } catch (e) { next(e) }
      }
      next(null)
    })
  }
    EXPOSURE_HANDLERS.lysmor_memory = async function (args) {
      const roots = dataRoots()
      const action = String((args && args.action) || 'search').toLowerCase()
      if (action === 'correct' || action === 'forget') {
        const rid = Number(args && args.id)
        if (!Number.isInteger(rid) || rid <= 0) return '需要有效的记忆数字 id（来自检索结果行首 [id]）。'
        if (action === 'correct' && !String((args && args.text) || '').trim()) return 'correct 需要 text（修正后的新内容）。'
        const repo = String(roots.repoRoot || process.env.LYSMOR_REPO_ROOT || process.cwd())
        const script = path.join(repo, 'runtime', 'fish_runtime', 'tools', 'memory_correct.py')
        if (!fs.existsSync(script)) return '记忆纠错脚本不存在：' + script + '（记忆未被修改）'
        const db = memoryDbCandidates({ repoRoot: roots.repoRoot, fishRuntimeDir: roots.fishRuntimeDir }).find((p) => { try { return fs.statSync(p).isFile() } catch { return false } })
        if (!db) return '未找到 livingmemory.db，记忆未被修改。'
        const cli = ['--db', db, '--json']
        if (action === 'correct') cli.push('--apply', '--id', String(rid), '--text', String(args.text).trim().slice(0, 4000), '--why', String(args.why || '用户通过对话要求纠正').slice(0, 200))
        else cli.push('--forget', '--id', String(rid), '--why', String(args.why || '用户要求遗忘').slice(0, 200))
        const res = await runMemoryCli(script, cli)
        return JSON.stringify(res, null, 2)
      }
      const r = searchMemoryDocuments({ query: args.q, limit: args.limit, repoRoot: roots.repoRoot, fishRuntimeDir: roots.fishRuntimeDir })
      if (!r.ok) return '记忆库不可读（如实说明，不伪造）：' + r.error
      if (!r.items.length) return r.query
        ? '（记忆库 ' + r.path + ' 共 ' + r.total + ' 条，没有匹配「' + r.query + '」的条目）'
        : '（记忆库 ' + r.path + ' 当前还没有条目）'
      const head = (r.query ? '检索「' + r.query + '」命中 ' + r.items.length + ' 条' : '最近记忆 ' + r.items.length + ' 条') + '（库 ' + r.path + '，总 ' + r.total + ' 条）：'
      return head + '\n' + r.items.map(it => {
        const tags = []
        if (it.pinned) tags.push('★重要')
        if (it.kind) tags.push(String(it.kind))
        else if (it.source) tags.push(String(it.source))
        const tail = tags.length ? ' — ' + tags.join(' / ') : ''
        return '[' + it.id + '] ' + String(it.text).replace(/\s+/g, ' ').slice(0, 200) + tail
      }).join('\n')
    }
    EXPOSURE_HANDLERS.lysmor_persona = async function (_args, exec) {
      const sid = sessionKey(exec?.agent)
      const st = (getStore()[sid]) || {}
      const roots = dataRoots()
      const card = readPersonaCard(roots)
      const section = buildSectionText(sid, getStore(), cache, roots)
      const volatile = buildVolatileText(sid, getStore(), cache, roots)
      const head = '会话 ' + (sid || '(未知)') + ' · ' + (st.bound ? '已绑定' : '未绑定') + ' · 理智模式 ' + (st.rational ? '开' : '关')
        + '；稳定前缀 ' + section.length + ' 字 / 每步易变 ' + volatile.length + ' 字'
      if (!card.initialized) return head + '\n' + renderPersonaCard(card)
      const p = card.pack
      return head + '\n' + '人格目录：' + card.dir + '\n'
        + '身份：' + String(p.identity || '').slice(0, 400) + '\n'
        + '锚点：' + String(p.anchor || '') + '\n'
        + '性格：' + p.traits.map(t => t.label + ' ' + t.value).join(' / ') + '\n'
        + '信念：' + p.beliefs.map(b => b.proposition).join(' / ') + '\n'
        + '来处：' + p.origins.map(o => '[' + o.kind + '] ' + o.text).join(' / ')
    }

    EXPOSURE_HANDLERS.lysmor_voice = async function (args, exec) {
      const cfg = loadConfig()
      const action = String(args.action || 'status')
      const sid = sessionKey(exec?.agent)
      if (action === 'status') return JSON.stringify(Object.assign({}, voiceStatus(cfg), { emotion: currentVoiceEmotion(sid) || null, intensity: currentVoiceIntensity(sid) ?? null }), null, 2)
      if (action === 'emotion') {
        const raw = args.emotion == null ? '' : String(args.emotion).trim()
        if (!raw) { clearVoiceEmotion(sid); return JSON.stringify({ ok: true, sid: sid || null, emotion: null, intensity: null, note: '已清除本会话的情绪语气覆盖' }, null, 2) }
        const e = resolveEmotion(raw)
        if (!e) return '未知情绪：' + raw + '。可用：' + EMOTIONS.map(x => x.id + '（' + x.label + '）').join('、')
        if (sid) setVoiceEmotion(sid, e.id, args.intensity)
        let queued = null
        try {
          const n = normalizeCommand({ op: 'emotion', emotion: e.id, intensity: args.intensity }, live2dActionContext())
          if (n.ok) {
            const it = LIVE2D_ACTIONS.push(n.item, { source: 'voice-tool' })
            queued = { seq: it.seq, op: it.op, preset: it.preset, expression: it.expression }
            if (sid) markLive2dUsed(sid, true)
          }
        } catch { /* 表情队列失败不影响语气设置 */ }
        return JSON.stringify({ ok: true, sid: sid || null, emotion: e.id, intensity: currentVoiceIntensity(sid) ?? null, label: e.label, preset: e.preset, voiceStyle: e.voiceStyle, live2dQueued: queued }, null, 2)
      }
      if (action === 'speak' || action === 'preview') {
        const text = String(args.text || '').trim() || '你好，我是小满。'
        const prompt = action === 'preview' ? String(args.prompt || '').trim() : undefined
        let emotion = args.emotion != null ? args.emotion : currentVoiceEmotion(sid)
        if (emotion) {
          const e = resolveEmotion(emotion)
          if (!e) return '未知情绪：' + String(emotion) + '。可用：' + EMOTIONS.map(x => x.id + '（' + x.label + '）').join('、')
          emotion = e.id
        }
        const intensity = args.intensity != null ? args.intensity : (args.emotion == null ? currentVoiceIntensity(sid) : undefined)
        const mode = args.mode || (action === 'preview' && prompt ? 'design' : undefined)
        const r = await synthesize(cfg, { text, style: args.style, prompt, emotion, intensity, mode, voice: args.voice, cloneRef: args.cloneRef })
        if (!r.ok) return '语音合成失败（如实说明）：' + r.error
        const dir = path.join(STATE_DIR, 'voice-out')
        fs.mkdirSync(dir, { recursive: true })
        const ext = r.mime === 'audio/wav' ? 'wav' : 'mp3'
        const file = path.join(dir, 'voice-' + Date.now() + '.' + ext)
        fs.writeFileSync(file, Buffer.from(r.audio, 'base64'))
        return JSON.stringify({ ok: true, file, bytes: fs.statSync(file).size, model: r.model, ms: r.ms, cached: r.cached, text: r.text, emotion: emotion || null, intensity: intensity ?? null, mode: mode || null }, null, 2)
      }
      if (action === 'transcribe') {
        const file = String(args.file || '').trim()
        if (!file) return 'transcribe 需要 file（插件状态目录内的 wav/mp3 绝对路径）'
        // 安全：只允许读取插件状态目录内的音频文件，限制扩展名与 10MB 上限，避免任意本地路径被读走外传。
        let real = ''
        try {
          const root = fs.realpathSync(path.resolve(STATE_DIR))
          real = fs.realpathSync(file)
          const st = fs.statSync(real)
          if (!st.isFile() || st.size <= 0) return '音频文件不可读（不是有效文件）'
          if (st.size > 10 * 1024 * 1024) return '音频文件过大（上限 10MB）'
          if (!(real === root || real.startsWith(root + path.sep))) return 'transcribe 只允许读取插件状态目录内的音频文件（为避免任意本地文件外传，已拒绝该路径）。'
          const ext = path.extname(real).toLowerCase()
          if (ext !== '.wav' && ext !== '.mp3') return 'transcribe 只支持 wav/mp3 音频文件'
        } catch (e) { return '音频文件不可读：' + String((e && e.message) || e) }
        let buf
        try { buf = fs.readFileSync(real) } catch (e) { return '音频文件不可读：' + String((e && e.message) || e) }
        const mime = real.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : 'audio/wav'
        const r = await transcribe(cfg, { audio: buf, mime })
        return r.ok ? r.text : ('语音识别失败（如实说明）：' + r.error)
      }
      return '未知 action：' + action + '（可用 status/emotion/speak/transcribe/preview）'
    }
    EXPOSURE_HANDLERS.lysmor_live2d = async function (args, exec) {
      const sid = sessionKey(exec?.agent)
      const op = String((args && args.op) || '').trim().toLowerCase()
      if (op === 'list') return JSON.stringify(live2dListPayload(), null, 2)
      if (op === 'rig') return JSON.stringify(runExposureLive2dRig(args), null, 2)
      if (op === 'animate') return JSON.stringify(await runExposureLive2dAnimate(args, exec), null, 2)
      if (op === 'workshop') return JSON.stringify(runExposureLive2dWorkshop(args, exec), null, 2)
      const n = normalizeCommand(args, live2dActionContext())
      if (!n.ok) return '命令不可用：' + n.error + '。' + describeOps()
      const it = LIVE2D_ACTIONS.push(n.item, { source: 'tool' })
      LIVE2D_METRICS.actionsBySource.llm = (Number(LIVE2D_METRICS.actionsBySource.llm) || 0) + 1
      if (it.op === 'reset') { try { clearExposureAnimateAttemptsForSid(sid) } catch {} }
      if (sid) {
        const explicitEmotion = it.op === 'emotion' || (it.op === 'perform' && Array.isArray(it.steps) && it.steps.some((s) => s && s.op === 'emotion' && s.emotion))
        markLive2dUsed(sid, explicitEmotion)
        try { if (live2dDirectorEnabled()) ensureLive2dDirector().recordAction(sid, { source: 'llm', op: it.op, seq: it.seq, controlSummary: it.action || it.preset || it.emotion || it.name || it.op }) } catch {}
        if (it.op === 'emotion' && it.emotion) setVoiceEmotion(sid, String(it.emotion), it.intensity)
        if (it.op === 'perform' && Array.isArray(it.steps)) {
          const emoStep = it.steps.find((s) => s && s.op === 'emotion' && s.emotion)
          if (emoStep) setVoiceEmotion(sid, String(emoStep.emotion), emoStep.intensity)
        }
      }
      const echoed = { seq: it.seq, op: it.op }
      if (it.action) echoed.action = it.action
      if (it.emotion) { echoed.emotion = it.emotion; echoed.preset = it.preset; echoed.expression = it.expression || null }
      if (it.name) echoed.name = it.name
      if (it.steps) echoed.steps = it.steps.length
      if (it.group) { echoed.group = it.group; echoed.index = it.index }
      if (it.params) echoed.params = Object.keys(it.params)
      if (it.op === 'camera') { for (const k of ['preset', 'zoom', 'x', 'y']) if (it[k] != null) echoed[k] = it[k] }
      if (it.op === 'stage') { for (const k of ['x', 'y', 'scale']) if (it[k] != null) echoed[k] = it[k] }
      const connected = (Date.now() - LIVE2D_CLIENT.at) < 5000
      return JSON.stringify({ ok: true, queued: echoed, clientConnected: connected, voiceEmotion: currentVoiceEmotion(sid) || null, voiceIntensity: currentVoiceIntensity(sid) ?? null, hint: connected
        ? '形象在线：经推送/800ms 轮询取走执行，弹窗若收起会自动打开让你看见'
        : '形象不在线：简单命令保留 120s，DSH 页面刷新/弹窗挂载后经推送/800ms 轮询取走执行；自动导演动作不积压' }, null, 2)
    }
  // ---- E2：作用域状态每次写入后同步 per-agent restriction（先释放旧 restriction 再按当前 scope 重算） ----
  function syncExposureAgent(agent) {
    try { if (exposurePolicy && agent && typeof exposurePolicy.syncAgent === 'function') return exposurePolicy.syncAgent(agent) } catch { /* guard 仍兜底 */ }
    return null
  }
  function syncExposureForSid(sid) {
    try {
      const key = String(sid || '')
      if (!key || !exposurePolicy || typeof exposurePolicy.syncAgent !== 'function') return null
      let agent = liveAgents.get(key) || null
      if (!agent) {
        try {
          const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
          const a = svc && typeof svc.get === 'function' ? svc.get(key) : null
          if (a) agent = a
        } catch { /* ignore */ }
      }
      return agent ? exposurePolicy.syncAgent(agent) : null
    } catch { return null }
  }
  function syncExposureAll() {
    try { if (exposurePolicy && typeof exposurePolicy.syncAll === 'function') return exposurePolicy.syncAll() } catch { /* ignore */ }
    return []
  }
  // ---- 模型暴露唯一源（M1）：26 个工具定义只在 src/exposure/**；统一由适配器注册/守卫/按 agent 收紧 ----
  try {
    const cfgForExposure = (() => { try { return loadConfig() } catch { return {} } })()
    exposurePolicy = mountExposureTools(ctx, {
      handlers: EXPOSURE_HANDLERS,
      toolOutput,
      config: cfgForExposure,
      getCallHub: () => callHub,
      resolveScope: (agent) => {
        const sid = sessionKey(agent)
        let store = {}
        try { store = getStore() } catch { store = {} }
        const st = (sid && store[sid]) || {}
        let control = false
        try { control = !!(sid && callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) } catch { control = false }
        let talk = false; let branch = false
        try { talk = !!(sid && isTalkActive(sid)) } catch { talk = false }
        try { branch = !!(sid && isBranchSession(sid)) } catch { branch = false }
        // E2：只有「当前生效」的 bound 会话才拿 bound 工具面（非 primary 的 bound 会话不注入/不暴露）；
        // control 会话由 isActiveSession 直接放行，且 exposureScopeFor 仍优先返回 control。
        let activeBound = false
        try { activeBound = !!(sid && isActiveSession(sid, store)) } catch { activeBound = false }
        return exposureScopeFor({ sid, bound: activeBound, rational: !!st.rational, control, talk, branch })
      },
    })
  } catch (e) { try { safeLog('warn', '[lysmor-exposure] 挂载失败：' + String((e && e.message) || e)) } catch {} }

  // ---- authenticated fetch routes (owner-only, BR-129: no bare webserver routes) ----
  const conn = Reflect.get(ctx, 'connection')
  if (conn?.fetch?.register) {
    const route = (path2, handler) => conn.fetch.register({
      path: path2, methods: ['GET', 'POST'], requestBody: 'streaming',
      fetch: async (request) => {
        try { return await handler(request) }
        catch (e) {
          return new Response(JSON.stringify({ error: String(e?.message || e) }), {
            status: 502, headers: { 'content-type': 'application/json' },
          })
        }
      },
    })
    route('/api/lysmor/health', async () => {
      try { await runHandshake() } catch { /* 握手失败不阻塞健康读取 */ }
      let legacy = {}
      try {
        const r = await bridgeCall((b, t) => healthCheck(b, t), 'health')
        legacy = Object.assign({}, r, { protocol: protocolSnapshot() })
      } catch (e) {
        // 鱼脑离线也返回四态自检（不丢旧字段语义：ok:false + error + protocol）。
        legacy = { ok: false, error: String((e && e.message) || e), protocol: protocolSnapshot() }
      }
      let sys = null
      try { sys = await healthService.check() } catch { sys = null }
      const merged = sys ? Object.assign({}, legacy, {
        health: sys, status: sys.status, findings: sys.findings, warnings: sys.warnings,
        skippedChecks: sys.skippedChecks, failedFaces: sys.failedFaces,
        protocolVersion: sys.protocolVersion, checkedAt: sys.checkedAt,
      }) : legacy
      return new Response(JSON.stringify(merged), { headers: { 'content-type': 'application/json' } })
    })
    route('/api/lysmor/today-summary', async () => {
      const r = await bridgeCall((b, t) => todaySummary(b, t), 'today-summary')
      return new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } })
    })
    route('/api/lysmor/send', async (request) => {
      const body = await request.json()
      const b = await withBase()
      const token = await tokenOf()
      const iter = await sendStreaming(b, token, body)
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const f of iter) controller.enqueue(new TextEncoder().encode(JSON.stringify(f) + '\n'))
            controller.close()
          } catch (e) { controller.error(e) }
        },
      })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    })
  }

  // ---- UI bridge routes (webServer, same-origin page-reachable, notify-me pattern) ----
  // 浏览器端与桌面端共用：shell 把非 static 路径原样转发到宿主 webServer（带 host cookie），
  // 页面同源 fetch 即可达。只承载提示词开关状态（无密钥、无记忆写入），风险面最小。
  // handler 契约（活样板 dsh-notify-me/lib/index.js:800 createBridgeHandler）= Node 风格 (req, res)，
  // 必须自己 writeHead/end —— 返回 web Response 不会有人写回，请求会挂死（本轮实测 20s 超时）。
  const sendJson = (res, status, data) => {
    const body = JSON.stringify(data)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(body)),
      'cache-control': 'no-store',
    })
    res.end(body)
  }
  // M4-4b §5.12-2：配置读取脱敏（密码/密钥/token 一律 ***）；只改响应副本，写盘仍走 saveConfig。
  // M1：键名按词边界识别（大小写不敏感，兼容 camelCase/snake_case/kebab-case），覆盖 secretKey/privateKey/
  // accessKey/authorization/credential/bearer 等；敏感键下的对象/数组递归遮蔽字符串叶子为 '***'（保留结构，
  // 数字/布尔不变），POST 回传 '***' 时按同一敏感上下文还原真实值；新增密钥键回传 '***' 且无旧值时丢弃，
  // 绝不把字面 *** 落盘。maxTokens 等含 tokens 的普通键不误判。
  const SENSITIVE_KEY_WORDS = new Set(['key', 'token', 'secret', 'secrets', 'password', 'passwd', 'credential', 'credentials', 'authorization', 'bearer', 'privatekey', 'secretkey', 'apikey', 'accesskey'])
  const isSensitiveKey = (k) => {
    const raw = String(k || '')
    const compact = raw.replace(/[^A-Za-z0-9]/g, '').toLowerCase()
    if (/(?:api|access|secret|private|signing|encryption|auth)key$/.test(compact)) return true
    const words = raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^A-Za-z0-9]+/).map((w) => w.toLowerCase()).filter(Boolean)
    return words.some((w) => SENSITIVE_KEY_WORDS.has(w))
  }
  const redactSecrets = (v, sensitiveContext = false) => {
    if (typeof v === 'string') return (sensitiveContext && v !== '') ? '***' : v
    if (Array.isArray(v)) return v.map((x) => redactSecrets(x, sensitiveContext))
    if (!v || typeof v !== 'object') return v
    const out = {}
    for (const [k, val] of Object.entries(v)) {
      const childSensitive = sensitiveContext || isSensitiveKey(k)
      out[k] = redactSecrets(val, childSensitive)
    }
    return out
  }
  const OMIT_SECRET = Symbol('omit-secret')
  const restoreMaskedSecrets = (patch, current, sensitiveContext = false) => {
    if (typeof patch === 'string') {
      if (sensitiveContext && patch === '***') return (typeof current === 'string') ? current : OMIT_SECRET
      return patch
    }
    if (Array.isArray(patch)) {
      const curArr = Array.isArray(current) ? current : []
      const outArr = []
      for (let i = 0; i < patch.length; i++) {
        const rv = restoreMaskedSecrets(patch[i], curArr[i], sensitiveContext)
        if (rv !== OMIT_SECRET) outArr.push(rv)
      }
      return outArr
    }
    if (!patch || typeof patch !== 'object') return patch
    const out = {}
    for (const [k, val] of Object.entries(patch)) {
      const childSensitive = sensitiveContext || isSensitiveKey(k)
      const curVal = current && typeof current === 'object' ? current[k] : undefined
      if (typeof val === 'string' && childSensitive && val === '***') {
        if (curVal !== undefined) out[k] = curVal
        // 没有当前真实值（新增敏感键回传 ***）：丢弃，绝不把字面 *** 落盘
        continue
      }
      if (val && typeof val === 'object') {
        const rv = restoreMaskedSecrets(val, curVal, childSensitive)
        if (rv !== OMIT_SECRET) out[k] = rv
      } else {
        out[k] = val
      }
    }
    return out
  }
  const readJsonBody = (req) => new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 1_000_000) { req.destroy(); resolve({}) }
    })
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')) } catch { resolve({}) } })
    req.on('error', () => resolve({}))
  })
  const readRawBody = (req, limit) => new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    const max = Number(limit) || 12 * 1024 * 1024
    req.on('data', (c) => {
      size += c.length
      if (size > max) { try { req.destroy() } catch {} ; reject(new Error('body too large')); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
  // M7 Stage 3 S3-02：声纹 probe 专用 body 读取器。超 maxBytes 后只标记 tooLarge 并继续把剩余数据读丢弃到
  // 'end'（硬上限 hardCapBytes 防无限流），不提前 destroy socket，确保 413 JSON 能完整送达客户端。
  const readProbeBody = (req, maxBytes, hardCapBytes) => new Promise((resolve) => {
    const chunks = []
    let size = 0
    let tooLarge = false
    let settled = false
    const max = (typeof maxBytes === 'number' && Number.isFinite(maxBytes) && maxBytes >= 0) ? maxBytes : 4 * 1024 * 1024
    const hard = (typeof hardCapBytes === 'number' && Number.isFinite(hardCapBytes) && hardCapBytes > 0) ? hardCapBytes : 16 * 1024 * 1024
    const finish = (result) => { if (settled) return; settled = true; resolve(result) }
    req.on('data', (c) => {
      if (settled) return
      const buf = Buffer.isBuffer(c) ? c : Buffer.from(c)
      size += buf.length
      if (size > hard) {
        tooLarge = true
        chunks.length = 0
        finish({ tooLarge: true, aborted: true })
        return
      }
      if (tooLarge) return
      if (size > max) { tooLarge = true; chunks.length = 0; return }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (tooLarge || size > max) finish({ tooLarge: true, aborted: false })
      else finish({ tooLarge: false, raw: Buffer.concat(chunks) })
    })
    req.on('error', () => {
      if (tooLarge || size > max) finish({ tooLarge: true, aborted: false })
      else finish({ tooLarge: false, raw: Buffer.alloc(0) })
    })
  })
  ctx.inject?.(['webServer'], (webCtx) => {
    // M4-4b §5.12：所有 /__lysmor-companion/* 路由统一先过 routeGuard（纯逻辑在 host/middleware.js）。
    // 失败关闭（fail-closed）：守卫异常/拒绝直接写 JSON 响应，不进入业务 handler；429 带 retryAfterMs。
    const guardRoute = (spec) => {
      if (!spec || typeof spec !== 'object' || typeof spec.handler !== 'function') return spec
      return Object.assign({}, spec, {
        handler: async (req, res) => {
          let verdict
          try { verdict = routeGuard.guard(req) } catch (e) {
            try { healthService.recordIncident(e) } catch { /* ignore */ }
            verdict = { allow: false, status: 403, code: 'GUARD_ERROR', error: 'guard failure (fail-closed)' }
          }
          if (!verdict || verdict.allow !== true) {
            const status = verdict && Number.isInteger(verdict.status) ? verdict.status : 403
            const payload = { ok: false, code: (verdict && verdict.code) || 'FORBIDDEN', error: (verdict && verdict.error) || 'forbidden' }
            if (verdict && verdict.retryAfterMs != null) payload.retryAfterMs = verdict.retryAfterMs
            try {
              if (verdict && verdict.retryAfterMs != null && typeof res.setHeader === 'function') res.setHeader('retry-after', String(Math.max(1, Math.ceil(Number(verdict.retryAfterMs) / 1000))))
            } catch { /* ignore */ }
            try { sendJson(res, status, payload) } catch { try { if (res && typeof res.end === 'function') res.end() } catch { /* ignore */ } }
            return
          }
          return spec.handler(req, res)
        },
      })
    }
    webCtx.effect(
      () => webCtx.webServer.register(guardRoute({
        kind: 'exact', path: '/__lysmor-companion/rational',
        handler: async (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://127.0.0.1')
            if (req.method === 'GET') {
              const sid = u.searchParams.get('session') || ''
              const all = getStore(); const view = sid ? stateSessionView(all, sid) : { rational: false, bound: false, control: false, primary: statePrimarySid(all) || null, active: false }
              sendJson(res, 200, { ok: true, session: sid, rational: view.rational, bound: view.bound, control: view.control, primary: view.primary, active: view.active })
              return
            }
            if (req.method === 'POST') {
              const body = await readJsonBody(req)
              const sid = String(body.session || u.searchParams.get('session') || '')
              if (!sid) { sendJson(res, 400, { ok: false, error: 'session id required' }); return }
              const all = getStore(); const st = all[sid] || (all[sid] = {})
              if (st.control === true && (body.bound === false || body.action === 'toggle-bound')) { sendJson(res, 409, { ok: false, error: 'Lysmor-Sessions 通话控制会话由插件托管，不能解绑', control: true }); return }
              if (typeof body.rational === 'boolean') st.rational = body.rational
              // G1：字段之间绝不互相副作用。早前「未给 rational 布尔就取反」会把
              // 只提交 {session,bound} 的绑定开关顺手翻成理智模式（人格/生命/记忆全零注入），
              // 用户点「她·开」反而得到「没有人格的她」。toggle 语义只留给显式 action。
              if (typeof body.bound === 'boolean' && st.control !== true) stateSetBound(all, sid, body.bound)
              if (body.action === 'toggle-rational') st.rational = !st.rational
              else if (body.action === 'toggle-bound' && st.control !== true) stateSetBound(all, sid, !st.bound)
              if (st.control === true) st.bound = true
              saveStore()
              try { syncExposureAll() } catch { /* ignore */ }
              const view = stateSessionView(all, sid)
              sendJson(res, 200, { ok: true, session: sid, rational: view.rational, bound: view.bound, control: view.control, primary: view.primary, active: view.active })
              return
            }
            sendJson(res, 405, { ok: false, error: 'method not allowed' })
          } catch (e) {
            sendJson(res, 500, { ok: false, error: String(e?.message || e) })
          }
        },
      })),
      'lysmor-companion: rational state bridge route',
    )
    webCtx.effect(
      () => webCtx.webServer.register(guardRoute({
        kind: 'exact', path: '/__lysmor-companion/panel',
        // E-12：前端 client.js 不 fetch 本路由（界面走 /studio?view=now|system + /rational + /config）。
        // 保留原因（不是遗留桩）：一次请求返回运维排障需要的全部聚合状态——健康三态、今日摘要、
        // 推送缓存、轮询游标、投递/自愈错误——curl 一条命令即可看全；tests/workbench.test.mjs
        // 也直接断言它。pushCursor 字段让下面那个 cache.pushCursor 闭包有真实读者（此前是死赋值）。
        handler: async (req, res) => {
          try {
            const u = new URL(req.url || '/', 'http://127.0.0.1')
            const sid = u.searchParams.get('session') || ''
            const all = getStore(); const st = sid ? (all[sid] || {}) : {}
            const h = cache.health
            sendJson(res, 200, {
              ok: true,
              session: sid,
              bound: !!st.bound,
              rational: !!st.rational,
              bridge: h ? {
                reachable: h.mode === 'standalone',
                mode: h.mode || null,
                triState: (h.proactive && h.proactive.live === true && !h.proactive?.disabled) ? 'green'
                  : (h.mode === 'standalone') ? 'yellow' : 'red',
                proactive: h.proactive || null,
                fetchedAt: h.fetchedAt || null,
              } : { reachable: false, triState: 'red', proactive: null, fetchedAt: null },
              today: cache.today || null,
              push: cache.push || [],
              panels: await probePanels(),
              pollError: cache.pollError || null, deliverError: cache.deliverError || null, fishSyncError: cache.fishSyncError || null,
              pollOkAt: cache.pollOkAt || null,
              pushCursor: (typeof cache.pushCursor === 'function' ? cache.pushCursor() : null),
              outbox: outbox ? outbox.scan() : { disabled: true }, protocol: protocolSnapshot(), configFault: configFault(), cue: cache.cue, llmProxy: cache.llmProxy, speakSites: SPEAK_SITES,
            })
          } catch (e) {
            sendJson(res, 500, { ok: false, error: String(e?.message || e) })
          }
        },
      })),
      'lysmor-companion: panel state bridge route',
    )

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/outbox',
      handler: (req, res) => {
        try { sendJson(res, 200, Object.assign({ ok: true, dir: OUTBOX_DIR, protocol: protocolSnapshot() }, outbox ? outbox.scan() : { disabled: true })) }
        catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: outbox status')

    // ---- 配置页签：配置元数据 / 读写 / DSH 模型列表面 ----
    const hostBaseOf = (req) => 'http://' + String(req.headers.host || ('127.0.0.1:' + ((req.socket && req.socket.localPort) || '')))
    // B2：把「鱼脑 llm_config 指向谁」收敛成一个入口——原指向的代理仍存活就不抢占，已死才接管。
    const syncFishLlm = async (base0) => {
      const cfg = loadConfig()
      const curFish = readFishLlmConfig(cfg)
      const haveBase = String((curFish.value && curFish.value.provider_sources && curFish.value.provider_sources[0] && curFish.value.provider_sources[0].api_base) || '')
      const base = String(base0 || '').trim().replace(/\/+$/, '')
      let otherAlive = false
      if (haveBase && haveBase !== base + '/__lysmor-companion/llm/v1') {
        try { otherAlive = Boolean((await probeFishLlmProxy(haveBase)).alive) } catch { otherAlive = false }
      }
      return ensureFishLlmApplied(cfg, base, { otherAlive })
    }
    const llmSvc = () => { try { const s = ctx.get && ctx.get('llm'); return s || (ctx && ctx.llm) || null } catch { return null } }
    // 启动自愈（B2）：宿主重启后端口可能变，等监听器拿到端口就静默对齐一次，不依赖用户先打开「配置」页。
    // 蓝军教训（2026-12-16）：这条自愈会用**当前宿主 origin** 覆写鱼脑 llm_config.json。
    // 测试宿主 origin 是假的（59999），一跑 apply 就把真实鱼脑指到死端口、聊天直接断。
    // LYSMOR_TEST_HOOKS=1 时（仅测试）跳过自愈，绝不让测试改真实配置。
    if (process.env.LYSMOR_TEST_HOOKS !== '1') void (async () => {
      for (let i = 0; i < 40; i++) {
        let origin = ''
        try { origin = String(webCtx.webServer.origin || '') } catch { origin = '' }
        if (!origin) { try { const p = webCtx.webServer.port; if (p) origin = 'http://127.0.0.1:' + p } catch { origin = '' } }
        if (origin) {
          try {
            const r = await syncFishLlm(origin)
            cache.fishSyncError = null
            if (r && r.changed) safeLog('info', '[lysmor] 启动自愈：鱼脑 llm_config 已指向 ' + String(r.to || ''))
            else if (r && (r.reason === 'unmanaged' || r.reason === 'unreadable')) safeLog('warn', '[lysmor] 启动自愈跳过：' + r.reason + '（' + (r.hint || r.reason) + '）')
          } catch (e) {
            // G5：自愈失败不再静默——写进 cache 供 /panel 与 /config 读取，并留一行日志
            cache.fishSyncError = String((e && e.message) || e).slice(0, 200)
            safeLog('warn', '[lysmor] 启动自愈失败：' + cache.fishSyncError)
          }
          return
        }
        await new Promise((r) => setTimeout(r, 250))
      }
    })()
    const listHostModels = async () => {
      const llm = llmSvc()
      if (!llm || typeof llm.listProviders !== 'function') return { ok: false, error: '宿主 llm 服务不可用', providers: [] }
      const providers = llm.listProviders() || []
      const out = []
      for (const prov of providers) {
        let models = []
        try { models = await llm.listModels(prov.id) } catch { models = [] }
        out.push({ id: prov.id, name: prov.name || prov.id, models: (models || []).map((m) => ({ id: m.id, name: m.name || m.id, description: m.description || '' })) })
      }
      return { ok: true, providers: out }
    }
    const textOfContent = (c) => Array.isArray(c) ? c.map((b) => (b && b.type === 'text' ? String(b.text || '') : '')).join('') : String(c == null ? '' : c)
    // 多模态：OpenAI 的 image_url（data: 内联）也要能进来（视觉网关/看图走这条路）。
    // 宿主不允许自造图片块——必须经 attachments 服务把字节入库换成 ImageAttachmentRef，
    // 否则 llm.stream 收到的 image 块没有可解析的 attachment，请求会被判无效。
    // 多模态内容映射（image_url -> attachments 入库 -> 宿主 image 块）抽到 media.js，便于单测。
    const attachmentsSvc = () => { try { return (ctx.get && ctx.get('attachments')) || null } catch { return null } }
    const blocksOfContent = (c) => contentToBlocks(c, {
      saveImages: (parts) => {
        const att = attachmentsSvc()
        if (!att || typeof att.saveImages !== 'function') throw new Error('宿主 attachments 服务不可用，无法把图片送入模型')
        return att.saveImages(parts)
      },
    })
    // 实时视觉：复用宿主 llm（配置的视觉能力模型）+ attachments 入库；不另造供应商，不落原始画面。
    try {
      visionService = createVisionService({
        invokeModel: (a) => {
          const s = llmSvc()
          if (!s || typeof s.stream !== 'function') throw new Error('宿主 llm 服务不可用')
          return s.stream(a)
        },
        attachments: {
          saveImages: (parts) => {
            const att = attachmentsSvc()
            if (!att || typeof att.saveImages !== 'function') throw new Error('宿主 attachments 服务不可用')
            return att.saveImages(parts)
          },
        },
        getModel: () => { const c = loadConfig(); return { provider: (c && c.model && c.model.provider) || '', model: (c && c.model && c.model.model) || '' } },
        timeoutMs: 10000,
      })
    } catch { visionService = null }

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/config',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const cfg = loadConfig()
            // G5：GET 是只读语义，绝不写盘（曾经打开「系统」页就把鱼脑配置改掉）
            let fishSync = null
            try { fishSync = describeFishLlm(cfg, hostBaseOf(req)) } catch (e) { fishSync = { readable: false, error: String((e && e.message) || e).slice(0, 120) } }
            const safeCfg = redactSecrets(cfg)
            sendJson(res, 200, { ok: true, config: safeCfg, meta: configMeta(safeCfg), fishSync, fishSyncError: cache.fishSyncError, hostModels: await listHostModels(), configPath: CONFIG_PATH })
            return
          }
          if (req.method === 'POST') {
            const body = await readJsonBody(req)
            const rawPatch = body && typeof body.config === 'object' && body.config ? body.config : body
            // GET 返回 *** 占位：写回时还原为当前真实密钥，避免「改别的字段把密钥覆盖成 ***」。
            const patch = restoreMaskedSecrets(rawPatch, loadConfig())
            const saved = saveConfig(patch || {})
            if (saved.ok === false) {
              sendJson(res, 409, { ok: false, code: saved.code || 'save-failed', stage: saved.stage || null, error: saved.error || null, path: saved.path || CONFIG_PATH, config: redactSecrets(saved.config || loadConfig()), fixes: saved.fixes || [], configFault: configFault() })
              return
            }

            const cfg = saved.config
            const fixes = saved.fixes || []
            let applied = null
            const wantApply = body && (body.applyFish === true || (body.applyFish !== false && cfg.bridge.autoApply))
            if (wantApply) {
              // G4：POST 也走受管守卫（只改 _lysmor_managed 文件；用户手写的要显式 force 才覆盖）
              try { applied = applyFishLlmConfig(cfg, hostBaseOf(req), { force: body.force === true }) } catch (e) { applied = { changed: false, error: String((e && e.message) || e) } }
            }
            const safeCfg = redactSecrets(cfg)
            sendJson(res, 200, { ok: true, config: safeCfg, meta: configMeta(safeCfg), fixes, applied, fishSyncError: cache.fishSyncError, hostModels: await listHostModels() })
            return
          }
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: config route')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/config/restore-fish',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const cfg = loadConfig()
          const r = restoreFishLlmConfig(cfg)
          sendJson(res, 200, { ok: true, result: r, meta: configMeta(redactSecrets(cfg)) })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: config restore route')

    // ---- 工作台数据：原生读取 Lysmor 本机数据（不经 iframe、不依赖面板服务进程）----
    const repoRootOf = (cfg) => path.resolve(String((cfg.bridge && cfg.bridge.fishRuntimeDir) || ''), '..', '..')
    const readJsonIf = (file) => { try { return { exists: true, path: file, data: JSON.parse(fs.readFileSync(file, 'utf8')) } } catch (e) { return { exists: false, path: file, data: null, error: String((e && e.message) || e).slice(0, 120) } } }
    const statIf = (file) => { try { const s = fs.statSync(file); return { exists: true, path: file, size: s.size, mtime: s.mtimeMs } } catch (e) { return { exists: false, path: file } } }
    const firstExisting = (files) => { for (const f of files) { try { return { file: f, stat: statIf(f) } } catch { /* next */ } if (statIf(f).exists) return { file: f, stat: statIf(f) } } return { file: files[0], stat: statIf(files[0]) } }

    // 短超时 JSON 拉取：端点优先取数用（失败不抛，回 {ok:false,error}）
    const fetchJsonShort = async (url, ms) => {
      const ac = new AbortController()
      const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, ms)
      try {
        const r = await fetch(url, { signal: ac.signal })
        if (!r.ok) return { ok: false, error: 'HTTP ' + r.status }
        const data = await r.json()
        return { ok: true, data }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e).slice(0, 160) }
      } finally { clearTimeout(timer) }
    }

    // 画廊目录解析顺序（captain 定）：LYSMOR_GALLERY → data/art/gallery → runtime/fish_runtime/art/gallery → code/art/gallery
    const galleryCandidates = (cfg) => {
      const repo = repoRootOf(cfg)
      const fishRoot = String((cfg.bridge && cfg.bridge.fishRuntimeDir) || '')
      const out = []
      const envGal = String(process.env.LYSMOR_GALLERY || '').trim()
      if (envGal) out.push({ origin: 'LYSMOR_GALLERY', dir: path.resolve(envGal) })
      out.push({ origin: 'data/art/gallery', dir: path.join(repo, 'data', 'art', 'gallery') })
      out.push({ origin: 'runtime/fish_runtime/art/gallery', dir: path.join(fishRoot, 'art', 'gallery') })
      out.push({ origin: 'code/art/gallery', dir: path.join(repo, 'code', 'art', 'gallery') })
      return out
    }
    const firstGalleryDir = (cfg) => {
      for (const c of galleryCandidates(cfg)) {
        try { if (fs.statSync(c.dir).isDirectory()) return c } catch { /* next */ }
      }
      return null
    }

    const buildWorkbench = async () => {
      const cfg = loadConfig()
      const repo = repoRootOf(cfg)
      const fishRoot = String((cfg.bridge && cfg.bridge.fishRuntimeDir) || '')
      const dataRoot = path.join(repo, 'data')
      // 生命状态：面板服务读 data/state/*；鱼脑 standalone 读 <fishRoot>/lifekernel/state/*
      const lifeCands = [
        path.join(dataRoot, 'lifekernel', 'state', 'life_state.json'),
        path.join(dataRoot, 'state', 'life_state.json'),
        path.join(dataRoot, 'state', 'mood_state.json'),
        path.join(fishRoot, 'lifekernel', 'state', 'life_state.json'),
      ]
      // 端点优先：生命面板服务（默认 127.0.0.1:8005/api/state）是活数据源；文件只在端点失败时回落。
      const lifeUrl = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.life) || 8005) + '/api/state'
      const lifeEp = await fetchJsonShort(lifeUrl, 1500)
      let life
      if (lifeEp.ok && lifeEp.data && typeof lifeEp.data === 'object') {
        // 端点取数：data 保留端点原始字段；同时把关键值提到顶层，便于调用方（curl/评审）直接读到
        const d0 = lifeEp.data
        life = {
          exists: true, kind: 'endpoint', source: lifeUrl, path: null,
          fetchedAt: new Date().toISOString(),
          hunger: d0.hunger, hunger_text: d0.hunger_text, energy: d0.energy,
          dopamine: d0.dopamine, oxytocin: d0.oxytocin, cortisol: d0.cortisol,
          serotonin: d0.serotonin, noradrenaline: d0.noradrenaline,
          valence: d0.valence, axes: d0.axes,
          fields: Object.keys(d0).length,
          data: d0, candidates: lifeCands,
        }
      } else {
        let picked = null
        for (const f of lifeCands) {
          const r = readJsonIf(f)
          if (r.exists) { picked = r; break }
        }
        life = picked
          ? { exists: true, kind: 'file', source: picked.path, path: picked.path, data: picked.data, candidates: lifeCands, endpoint: { url: lifeUrl, error: lifeEp.error || 'unavailable' } }
          : { exists: false, kind: 'none', source: null, path: lifeCands[0], data: null, candidates: lifeCands, endpoint: { url: lifeUrl, error: lifeEp.error || 'unavailable' } }
      }
      const memCands = [
        path.join(dataRoot, 'livingmemory', 'livingmemory.db'),
        path.join(fishRoot, 'livingmemory', 'livingmemory.db'),
      ]
      let memoryDb = { exists: false, path: memCands[0] }
      for (const f of memCands) { const s = statIf(f); if (s.exists) { memoryDb = s; break } }
      let chatDb = { exists: false, path: path.join(dataRoot, 'lifekernel', 'state', 'standalone_chat.db') }
      for (const f of [path.join(dataRoot, 'lifekernel', 'state', 'standalone_chat.db'), path.join(fishRoot, 'lifekernel', 'state', 'standalone_chat.db')]) {
        const s = statIf(f); if (s.exists) { chatDb = s; break }
      }
      const brainPort = String((cfg.panels && cfg.panels.brain) || 8006)
      const brainBase = 'http://127.0.0.1:' + brainPort
      const planPath = path.join(repo, 'code', 'houseviz', 'plan.json')
      const plan = readJsonIf(planPath)
      const planSample = Boolean(plan.exists && plan.data && plan.data._说明)
      let houseState = readJsonIf(path.join(dataRoot, 'state', 'house-state.json'))
      if (!houseState.exists) houseState = readJsonIf(path.join(fishRoot, 'state', 'house-state.json'))
      if (!houseState.exists) houseState = readJsonIf(path.join(repo, 'code', 'houseviz', 'house-state.json'))
      // 画廊：四级路径按序解析，全部缺失时把四条绝对路径原样回给前端做空态
      const galCands = galleryCandidates(cfg)
      let gallery = {
        dir: null, origin: null, exists: false, items: [], total: 0,
        candidates: galCands.map((c) => ({ origin: c.origin, dir: c.dir, exists: (() => { try { return fs.statSync(c.dir).isDirectory() } catch { return false } })() })),
      }
      for (const cand of galCands) {
        let names
        try { names = fs.readdirSync(cand.dir) } catch { continue }
        const items = []
        for (const n of names) {
          if (!/\.(png|jpe?g|webp|gif)$/i.test(n)) continue
          const s = statIf(path.join(cand.dir, n))
          items.push({ name: n, kind: /^sketch_/.test(n) ? 'sketch' : (/^doodle_/.test(n) ? 'doodle' : 'art'), size: s.size, mtime: s.mtime, url: '/__lysmor-companion/asset?name=' + encodeURIComponent(n) })
        }
        items.sort((a, b) => (b.mtime || 0) - (a.mtime || 0))
        gallery = { ...gallery, dir: cand.dir, origin: cand.origin, exists: true, items: items.slice(0, 60), total: items.length }
        break
      }
      // 端点实取：记忆星图（8006）与大平层（8007）都是运行时服务，文件只作回落
      // 记忆条目：优先只读打开 livingmemory.db 的 documents 表（真数据、全量），端点只作补充与回落
      let memRows = []
      let memDbError = null
      if (memoryDb.exists) {
        try {
          const { DatabaseSync } = await import('node:sqlite')
          const db = new DatabaseSync(memoryDb.path, { readOnly: true })
          try {
            const rows = db.prepare('SELECT id, text, created_at, metadata FROM documents ORDER BY id DESC LIMIT 50').all()
            memRows = rows.map((r) => {
              let importance = null
              try { importance = JSON.parse(String(r.metadata || '{}')).importance } catch { importance = null }
              return { id: r.id, text: r.text, createdAt: r.created_at, importance }
            })
          } finally { try { db.close() } catch { /* ignore */ } }
        } catch (e) { memDbError = String((e && e.message) || e).slice(0, 160) }
      }
      const brainStats = await fetchJsonShort(brainBase + '/api/stats', 1200)
      const brainRecent = await fetchJsonShort(brainBase + '/api/recent?n=20', 1500)
      const brainGraph = await fetchJsonShort(brainBase + '/api/graph', 1500)
      const houseUrl = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.house) || 8007) + '/api/house'
      const houseEp = await fetchJsonShort(houseUrl, 1500)
      return {
        ok: true,
        at: new Date().toISOString(),
        roots: { repo, fishRoot, dataRoot },
        bridge: cache.health ? {
          reachable: cache.health.mode === 'standalone',
          mode: cache.health.mode || null,
          triState: (cache.health.proactive && cache.health.proactive.live === true && !cache.health.proactive.disabled) ? 'green'
            : (cache.health.mode === 'standalone') ? 'yellow' : 'red',
          proactive: cache.health.proactive || null,
          fetchedAt: cache.health.fetchedAt || null,
        } : { reachable: false, triState: 'red', proactive: null, fetchedAt: null },
        today: cache.today || null,
        push: cache.push || [],
        pollError: cache.pollError || null, deliverError: cache.deliverError || null, fishSyncError: cache.fishSyncError || null,
        pollOkAt: cache.pollOkAt || null,
        life,
        memory: (() => {
          // 记忆真实数据源：8006 记忆星图服务读 livingmemory.db（/api/stats 计数、/api/recent 条目、/api/graph 图谱）
          const statsUrl = brainBase + '/api/stats'
          const recentUrl = brainBase + '/api/recent?n=20'
          const graphUrl = brainBase + '/api/graph'
          const epItems = (brainRecent.ok && brainRecent.data && Array.isArray(brainRecent.data.items)) ? brainRecent.data.items : []
          const dbItems = memRows
          const items = dbItems.length ? dbItems : epItems.map((it) => ({ id: it.id, text: it.text, createdAt: it.created_at, importance: it.importance }))
          return {
            kind: dbItems.length ? 'db' : (epItems.length ? 'endpoint' : (memoryDb.exists ? 'file' : 'none')),
            source: dbItems.length ? memoryDb.path : (epItems.length ? recentUrl : null),
            db: memoryDb,
            chatDb,
            brainBase,
            brainApi: graphUrl,
            stats: brainStats.ok ? brainStats.data : null,
            graph: brainGraph.ok ? brainGraph.data : null,
            dbError: memDbError,
            endpointItems: epItems.length,
            items,
            endpoints: {
              stats: { url: statsUrl, ok: brainStats.ok, error: brainStats.ok ? null : (brainStats.error || 'unavailable') },
              recent: { url: recentUrl, ok: brainRecent.ok, error: brainRecent.ok ? null : (brainRecent.error || 'unavailable') },
              graph: { url: graphUrl, ok: brainGraph.ok, error: brainGraph.ok ? null : (brainGraph.error || 'unavailable') },
            },
            hint: '记忆条目与计数来自 ' + brainBase + '（读 livingmemory.db），端点未启动时回落显示库文件体量。启动：cd ' + path.join(repo, 'code', 'brainviz') + ' && python server.py',
          }
        })(),
        house: (() => {
          // 大平层真实状态：8007 /api/house 是运行时活状态（时钟/她所在房间/活动/位置/心情）
          const live = houseEp.ok && houseEp.data && typeof houseEp.data === 'object' ? houseEp.data : null
          return {
            kind: live ? 'endpoint' : (houseState.exists ? 'file' : 'none'),
            source: live ? houseUrl : (houseState.exists ? houseState.path : null),
            endpoint: { url: houseUrl, ok: houseEp.ok, error: houseEp.ok ? null : (houseEp.error || 'unavailable') },
            live,
            plan: { ...plan, isSample: planSample, note: planSample ? '仓库自带「通用示例布局」（plan.json 的 _说明），不是本机真实户型' : null },
            state: houseState,
          }
        })(),
        gallery: {
          ...gallery,
          note: gallery.exists
            ? (gallery.total ? null : '目录存在，当前 0 张画作（画作由鱼脑生图写入；本页是真实目录扫描计数）')
            : '四级候选目录均不存在，画作尚未产出',
        },
        panels: panelDefs().map((d) => ({ ...d, url: d.port ? 'http://127.0.0.1:' + d.port + d.path : null })),
      }
    }

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/workbench',
      handler: async (req, res) => {
        try { sendJson(res, 200, await buildWorkbench()) }
        catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: workbench data route')

    // ---- 原生页签数据网关：六个原生页签一次往返取齐真数据 ----
    // 全 loopback 直连：8003 门禁对 127.0.0.1/::1 放行（code/video/server.py:1741-1744），无需令牌；
    // 8791 简笔画走既有 bridge（带令牌）。写操作一律经原服务（8003）落盘，插件不另立写入副本。
    const fetchJsonMsg = async (url, ms) => {
      const ac = new AbortController()
      const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, ms)
      try {
        const r = await fetch(url, { signal: ac.signal })
        const data = await r.json().catch(() => null)
        if (!r.ok) return { ok: false, http: r.status, error: String((data && (data.error || data.message)) || ('HTTP ' + r.status)).slice(0, 160), data }
        return { ok: true, data }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e).slice(0, 160) }
      } finally { clearTimeout(timer) }
    }
    const postJsonMsg = async (url, payload, ms) => {
      const ac = new AbortController()
      const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, ms)
      try {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload || {}), signal: ac.signal })
        const data = await r.json().catch(() => null)
        if (!r.ok) return { ok: false, http: r.status, error: String((data && (data.error || data.message)) || ('HTTP ' + r.status)).slice(0, 160), data }
        return { ok: true, data }
      } catch (e) {
        return { ok: false, error: String((e && e.message) || e).slice(0, 160) }
      } finally { clearTimeout(timer) }
    }
    const videoBaseOf = (cfg) => 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.video) || 8003)
    const herNotesCandidates = (repo) => [
      path.join(repo, 'code', 'state', 'her_notes.jsonl'),
      path.join(repo, 'data', 'state', 'her_notes.jsonl'),
    ]
    const readHerNotes = (repo, limit) => {
      const cands = herNotesCandidates(repo)
      for (const f of cands) {
        let raw = ''
        try { raw = fs.readFileSync(f, 'utf8') } catch { continue }
        const rows = []
        for (const line of raw.split('\n')) {
          const s = line.trim()
          if (!s) continue
          try { rows.push(JSON.parse(s)) } catch { rows.push({ badLine: s.slice(0, 80) }) }
        }
        return { exists: true, path: f, total: rows.length, items: rows.slice(-limit).reverse(), candidates: cands }
      }
      return { exists: false, path: cands[0], total: 0, items: [], candidates: cands }
    }
    // ---- DSH 原生工作台：全量数据聚合（不内嵌任何原页面） ----
    const fetchStatus = async (url, ms) => {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), Math.max(200, Number(ms) || 1500))
      try {
        const r = await fetch(url, { signal: ac.signal })
        try { await r.body?.cancel() } catch {}
        return { ok: !!r.ok, status: r.status, url }
      } catch (e) {
        return { ok: false, status: 0, url, error: String((e && e.message) || e).slice(0, 120) }
      } finally { clearTimeout(timer) }
    }
    const probeLive2d = async (cfg) => {
      const base = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.life) || 8005)
      const modelUrl = base + '/live2d/companion/model3.json'
      const libUrl = base + '/live2d/lib/'
      const [model, lib] = await Promise.all([fetchStatus(modelUrl, 1500), fetchStatus(libUrl, 1500)])
      return {
        ok: model.ok,
        base,
        modelUrl,
        modelStatus: model.status,
        modelError: model.ok ? null : (model.error || ('HTTP ' + model.status)),
        libUrl,
        libStatus: lib.status,
        libOk: lib.ok,
        blocked: !model.ok,
        note: model.ok ? '模型清单可访问' : '角色模型素材（model3.json / *.moc3）缺失，仅页面壳可加载，不伪造模型',
      }
    }
    const serviceDefs = (cfg) => [
      // G10：端口必须读配置。以前这里全是字面量，把面板改到 9005 后「此刻 · 服务体温」那盏灯永远红，
      { id: 'gallery', name: '画廊', port: Number(cfg.panels && cfg.panels.gallery) || 8002, path: '/api/doodles' },
      // 视频通话 / 她的手 没有对应的配置项，保持真实默认端口（不假装可配）
      { id: 'video', name: '视频通话', port: 8003, path: '/api/companion/status' },
      { id: 'life', name: '生命面板', port: Number(cfg.panels && cfg.panels.life) || 8005, path: '/api/state' },
      { id: 'brain', name: '记忆星图', port: Number(cfg.panels && cfg.panels.brain) || 8006, path: '/api/stats' },
      { id: 'house', name: '大平层', port: Number(cfg.panels && cfg.panels.house) || 8007, path: '/api/house' },
      { id: 'hub', name: 'Hub', port: Number(cfg.panels && cfg.panels.hub) || 8009, path: '/api/status' },
      { id: 'hands', name: '她的手', port: 8010, path: '/health' },
      { id: 'fish', name: '鱼脑', port: Number(cfg.bridge && cfg.bridge.port) || 8791, path: '/api/health' },
    ]
    const probeServices = async (cfg) => Promise.all(serviceDefs(cfg).map(async (d) => {
      const r = await fetchJsonMsg('http://127.0.0.1:' + d.port + d.path, 6000)
      return { ...d, up: r.ok, http: r.http || (r.ok ? 200 : null), error: r.ok ? null : (r.error || 'unavailable') }
    }))
    const chatDbCandidates = (cfg) => {
      const repo = repoRootOf(cfg)
      const fishRoot = String((cfg.bridge && cfg.bridge.fishRuntimeDir) || '')
      return [
        path.join(fishRoot, 'lifekernel', 'state', 'standalone_chat.db'),
        path.join(repo, 'data', 'lifekernel', 'state', 'standalone_chat.db'),
        path.join(repo, 'data', 'state', 'standalone_chat.db'),
      ]
    }
    const readChat = async (cfg, limit, sessionId) => {
      const cands = chatDbCandidates(cfg)
      let file = null
      for (const f of cands) { if (fs.existsSync(f)) { file = f; break } }
      if (!file) return { ok: true, exists: false, path: cands[0], candidates: cands, total: 0, sessionId: null, sessions: [], items: [], error: null }
      const n = Math.max(1, Math.min(Number(limit) || 80, 500))
      try {
        const { DatabaseSync } = await import('node:sqlite')
        const db = new DatabaseSync(file, { readOnly: true })
        try {
          const totalRow = db.prepare('SELECT COUNT(*) AS n FROM messages').get() || {}
          const sess = db.prepare('SELECT session_id AS sid, COUNT(*) AS n, MAX(id) AS last_id FROM messages GROUP BY session_id ORDER BY last_id DESC').all()
          let rows
          const sid = sessionId ? String(sessionId) : null
          if (sid) rows = db.prepare('SELECT id, session_id, role, content, ts FROM messages WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sid, n)
          else rows = db.prepare('SELECT id, session_id, role, content, ts FROM messages ORDER BY id DESC LIMIT ?').all(n)
          const items = (rows || []).map((r) => ({
            id: Number(r.id),
            sessionId: String(r.session_id || ''),
            role: String(r.role || ''),
            text: String(r.content == null ? '' : r.content),
            ts: Number(r.ts || 0),
            at: Number(r.ts) ? new Date(Number(r.ts) * 1000).toISOString() : null,
          })).reverse()
          return {
            ok: true, exists: true, path: file, candidates: cands,
            total: Number(totalRow.n || 0),
            sessionId: sid || (items.length ? items[items.length - 1].sessionId : (sess[0] && sess[0].sid) || null),
            sessions: (sess || []).map((s) => ({ id: String(s.sid || ''), count: Number(s.n || 0), lastId: Number(s.last_id || 0) })),
            items, error: null,
          }
        } finally { try { db.close() } catch {} }
      } catch (e) {
        return { ok: false, exists: true, path: file, candidates: cands, total: 0, sessionId: null, sessions: [], items: [], error: String((e && e.message) || e) }
      }
    }
    const proxyBinary = async (res, url, fallbackType) => {
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(4000) })
        if (!r.ok) { sendJson(res, 404, { ok: false, error: 'upstream HTTP ' + r.status }); return }
        const buf = Buffer.from(await r.arrayBuffer())
        res.writeHead(200, { 'content-type': r.headers.get('content-type') || fallbackType || 'application/octet-stream', 'content-length': String(buf.length), 'cache-control': 'private, max-age=30' })
        res.end(buf)
      } catch (e) { sendJson(res, 502, { ok: false, error: String((e && e.message) || e) }) }
    }
    const gatewayGet = async (u) => {
      const cfg = loadConfig()
      const repo = repoRootOf(cfg)
      const src = String(u.searchParams.get('src') || '')
      if (src === 'doodles') {
        try {
          const r = await bridgeCall((b, t) => latestDoodle(b, t), 'doodles')
          const raw = Array.isArray(r) ? r : ((r && Array.isArray(r.items)) ? r.items : [])
          const items = raw.slice(0, 30).map((it) => ({
            time: String((it && it.time) || ''),
            doodle: it && it.doodle ? path.basename(String(it.doodle)) : null,
            sketch: it && it.sketch ? path.basename(String(it.sketch)) : null,
          }))
          return { ok: true, src, items }
        } catch (e) { return { ok: false, src, error: String((e && e.message) || e), items: [] } }
      }
      if (src === 'live2d') {
        const base = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.life) || 8005)
        const probe = await fetchJsonMsg(base + '/live2d/companion/model3.json', 2000)
        return { ok: true, src, model: { url: base + '/live2d/companion/model3.json', ok: probe.ok, http: probe.http || null, error: probe.ok ? null : (probe.error || 'unavailable') } }
      }
      if (src === 'she') {
        // hands 真实端点（code/lab/hands/hands_server.py:1254-1289）：/hand 与 /actions；不存在 /api/state。
        // /hand 内部 companion_on(force=True) 会级联探活 8003，实测 >2s，给 6s 预算。
        const [sheState, hand, actions] = await Promise.all([
          fetchJsonMsg(videoBaseOf(cfg) + '/api/she-state', 2000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hands) || 8010) + '/hand', 6000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hands) || 8010) + '/actions', 2000),
        ])
        return { ok: true, src, sheState, hand, actions }
      }
      if (src === 'video') {
        const base = videoBaseOf(cfg)
        const [mood, history, companion, camera] = await Promise.all([
          fetchJsonMsg(base + '/api/mood', 2500),
          fetchJsonMsg(base + '/api/history', 2000),
          fetchJsonMsg(base + '/api/companion/status', 2000),
          fetchJsonMsg(base + '/api/camera_source', 2000),
        ])
        return { ok: true, src, mood, history, companion, camera, page: base + '/' }
      }
      if (src === 'playalong') {
        const base = videoBaseOf(cfg)
        const kind = ['wake', 'idle', 'poke'].includes(String(u.searchParams.get('kind'))) ? String(u.searchParams.get('kind')) : 'idle'
        const [line, mood, history, companion] = await Promise.all([
          fetchJsonMsg(base + '/api/pet-line?kind=' + kind, 6000),
          fetchJsonMsg(base + '/api/mood', 2500),
          fetchJsonMsg(base + '/api/history', 2000),
          fetchJsonMsg(base + '/api/companion/status', 2000),
        ])
        return { ok: true, src, kind, line, mood, history, companion }
      }
      if (src === 'notes') {
        const n = Math.max(1, Math.min(Number(u.searchParams.get('n')) || 100, 500))
        return { ok: true, src, ...readHerNotes(repo, n) }
      }
      return { ok: false, error: 'unknown src: ' + src }
    }
    const gatewayPost = async (u, body) => {
      const cfg = loadConfig()
      const repo = repoRootOf(cfg)
      const src = String(u.searchParams.get('src') || '')
      if (src === 'notes') {
        const text = String(body.text || '').trim()
        if (!text) return { ok: false, src, error: 'text 不能为空' }
        const tag = ['diary', 'playalong', 'manual'].includes(String(body.tag)) ? String(body.tag) : 'manual'
        const r = await postJsonMsg(videoBaseOf(cfg) + '/api/her-notes', { text, tag }, 5000)
        if (!r.ok) return { ok: false, src, error: r.error, http: r.http || null }
        return { ok: true, src, entry: r.data && r.data.entry, notes: readHerNotes(repo, 100) }
      }
      if (src === 'pettouch') {
        const r = await postJsonMsg(videoBaseOf(cfg) + '/api/pet-touch', { kind: String(body.kind || 'poke').slice(0, 12), dry: !!body.dry }, 8000)
        return r.ok ? { ok: true, src, ...r.data } : { ok: false, src, error: r.error, http: r.http || null }
      }
      if (src === 'petsay') {
        const r = await postJsonMsg(videoBaseOf(cfg) + '/api/pet-say', { text: String(body.text || '').slice(0, 120) }, 4000)
        return r.ok ? { ok: true, src, ...r.data } : { ok: false, src, error: r.error, http: r.http || null }
      }
      if (src === 'companionflush') {
        const r = await postJsonMsg(videoBaseOf(cfg) + '/api/companion/flush', { clear: !!body.clear }, 4000)
        return r.ok ? { ok: true, src, ...r.data } : { ok: false, src, error: r.error, http: r.http || null }
      }
      if (src === 'draw') {
        // E-10：以前漏传 idea/title，一旦生图后端存在就会拿空描述去画（静默产出无关图）。
        // 现在从 POST body 取，空则明确报错——不猜她想画什么。
        const idea = String(body.idea || '').trim()
        if (!idea) return { ok: false, src, error: 'idea 不能为空' }
        try {
          const r = await bridgeCall((b, t) => drawArt(b, t, idea, String(body.title || '').trim()), 'draw')
          return { ok: true, src, result: r }
        } catch (e) { return { ok: false, src, error: String((e && e.message) || e) } }
      }
      return { ok: false, error: 'unknown src: ' + src }
    }
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/data',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          if (req.method === 'GET') { sendJson(res, 200, await gatewayGet(u)); return }
          if (req.method === 'POST') {
            const body = await readJsonBody(req)
            sendJson(res, 200, await gatewayPost(u, body))
            return
          }
          sendJson(res, 405, { ok: false, error: 'method not allowed' })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: native pane data gateway')

    // 画廊缩略图：只允许画廊候选目录内的图片名（禁路径穿越），简笔画文件可能在鱼脑侧目录，
    // 故遍历 galleryCandidates 各目录逐一命中（与 /workbench 的 gallery 同源）
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/asset',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const name = path.basename(String(u.searchParams.get('name') || ''))
          const cfg = loadConfig()
          const dirs = galleryCandidates(cfg)
          let file = null
          for (const d of dirs) {
            const f = path.join(d.dir, name)
            if (name && f.startsWith(path.normalize(d.dir) + path.sep) && fs.existsSync(f)) { file = f; break }
          }
          if (!file) { sendJson(res, 404, { ok: false, error: 'not found' }); return }
          const ext = path.extname(name).toLowerCase()
          const ctype = ext === '.png' ? 'image/png' : (ext === '.webp' ? 'image/webp' : (ext === '.gif' ? 'image/gif' : 'image/jpeg'))
          const buf = fs.readFileSync(file)
          res.writeHead(200, { 'content-type': ctype, 'content-length': String(buf.length), 'cache-control': 'private, max-age=30' })
          res.end(buf)
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: gallery asset route')

    // ---- 全新原生工作台聚合数据：按视图返回真实来源，UI 全部由插件自己绘制 ----
    const studioPayload = async (u) => {
      const cfg = loadConfig()
      const repo = repoRootOf(cfg)
      const view = String(u.searchParams.get('view') || 'now')
      const videoApi = (p, ms) => fetchJsonMsg(videoBaseOf(cfg) + p, ms || 8000)
      const fishApi = (p, ms) => fetchJsonMsg('http://127.0.0.1:' + String((cfg.bridge && cfg.bridge.port) || 8791) + p, ms || 5000)
      if (view === 'persona') {
        const sid = String(u.searchParams.get('session') || '')
        const store = getStore()
        const st = (sid && store[sid]) || {}
        const roots = dataRoots()
        const card = readPersonaCard(roots)
        const section = buildSectionText(sid, store, cache, roots)
        const volatile = buildVolatileText(sid, store, cache, dataRoots())
        return {
          ok: true, view, at: new Date().toISOString(),
          session: sid || null, bound: Boolean(st.bound), rational: Boolean(st.rational),
          card, sources: card.sources,
          // E-02：以前这里只给「现算」的 section，界面看起来像「已注入」，但宿主其实冻结的是
          // 它当初取走的那一份（compaction 才重取）。把实际取走的那份也带出来，并标出是否漂移，
          // 避免排障时被观测面误导。
          section: (() => {
            const hash = textFingerprint(section)
            const taken = (cache.injections || []).filter((x) => x.kind === 'section' && (!sid || x.session === sid)).slice(-1)[0] || null
            return {
              text: section, chars: section.length, hash,
              taken: taken ? { at: taken.at, chars: taken.chars, hash: taken.hash, preview: taken.preview } : null,
              drift: Boolean(taken && taken.hash !== hash),
            }
          })(),
          volatile: { text: volatile, chars: volatile.length, hash: textFingerprint(volatile) },
          parts: { section: buildSectionParts({ personaCard: card }), volatile: buildVolatileParts({ cache }) },
          injections: cache.injections.slice(-20).reverse(),
          commands: [
            { command: '/lysmor', desc: '绑定/解绑本会话；/lysmor status | on | off | preview' },
            { command: '/rational', desc: '绝对理智模式（仅本会话）' },
          ],
          note: '稳定前缀随 systemPrompt 注入（每会话冻结、compaction 后重取）；生命/记忆/快照每步作为可丢弃的尾部状态追加，不写历史人格。',
        }
      }
      if (view === 'now') {
        const [wb, hubStatus, hubOps, vstate, vsets, hand, services, live2d, notes, alert, chat] = await Promise.all([
          buildWorkbench(),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hub) || 8009) + '/api/status', 7000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hub) || 8009) + '/api/ops', 7000),
          videoApi('/api/companion/state'),
          videoApi('/api/settings'),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hands) || 8010) + '/hand', 7000),
          probeServices(cfg),
          probeLive2d(cfg),
          Promise.resolve(readHerNotes(repo, 8)),
          fishApi('/api/system-alert'),
          readChat(cfg, 12, null),
        ])
        return { ok: true, view, at: new Date().toISOString(), workbench: wb, hub: { status: hubStatus, ops: hubOps }, video: { state: vstate, settings: vsets }, hands: hand, services, live2d, notes, alert, chat }
      }
      if (view === 'life') {
        const [wb, live2d] = await Promise.all([buildWorkbench(), probeLive2d(cfg)])
        return { ok: true, view, at: new Date().toISOString(), life: wb.life, live2d }
      }
      if (view === 'memory') {
        const q = String(u.searchParams.get('q') || '').trim()
        const roots = dataRoots()
        const [wb, decay, recent, graph, search] = await Promise.all([
          buildWorkbench(),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.brain) || 8006) + '/api/decay', 2000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.brain) || 8006) + '/api/recent?n=50', 2000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.brain) || 8006) + '/api/graph', 2000),
          // E-09：心迹检索改搜 documents（记忆真值表），不再搜 8006 图谱节点（graph_nodes=0 恒空）。
          // 与 lysmor_memory 工具、注入摘要是同一张表——不另造第二份事实源。
          q ? Promise.resolve(searchMemoryDocuments({ query: q, limit: 20, repoRoot: roots.repoRoot, fishRuntimeDir: roots.fishRuntimeDir })) : Promise.resolve(null),
        ])
        return { ok: true, view, at: new Date().toISOString(), memory: wb.memory, decay, recent, graph, search, query: q }
      }
      if (view === 'home') {
        const wb = await buildWorkbench()
        return { ok: true, view, at: new Date().toISOString(), house: wb.house }
      }
      if (view === 'gallery') {
        const [wb, notes, doodles] = await Promise.all([
          buildWorkbench(),
          Promise.resolve(readHerNotes(repo, 100)),
          (async () => { try { const r = await bridgeCall((b, t) => latestDoodle(b, t), 'doodles'); return { ok: true, data: r } } catch (e) { return { ok: false, error: String((e && e.message) || e) } } })(),
        ])
        const fishRoot = String((cfg.bridge && cfg.bridge.fishRuntimeDir) || '')
        const artScript = path.join(fishRoot, 'art', 'make_art.py')
        return { ok: true, view, at: new Date().toISOString(), gallery: wb.gallery, notes, doodles, draw: { available: fs.existsSync(artScript), scriptPath: artScript, reason: fs.existsSync(artScript) ? null : '出画脚本缺失（ComfyUI / make_art.py 未安装），出画能力为阻塞状态' } }
      }
      if (view === 'companion') {
        const [vstate, vsett, vstatus, vhist, vcam, hand, live2d, notes] = await Promise.all([
          videoApi('/api/companion/state'), videoApi('/api/settings'), videoApi('/api/companion/status'),
          videoApi('/api/history'), videoApi('/api/camera_source'),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hands) || 8010) + '/hand', 7000),
          probeLive2d(cfg), Promise.resolve(readHerNotes(repo, 30)),
        ])
        return { ok: true, view, at: new Date().toISOString(), video: { state: vstate, settings: vsett, status: vstatus, history: vhist, camera: vcam }, hands: hand, live2d, notes }
      }
      if (view === 'node') {
        const id = String(u.searchParams.get('id') || '')
        if (!id) return { ok: false, view, error: 'id required' }
        const node = await fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.brain) || 8006) + '/api/node?id=' + encodeURIComponent(id), 2500)
        return { ok: true, view, node }
      }
      if (view === 'system') {
        const hub = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.hub) || 8009)
        const [services, hubStatus, perms, ops, runtime, hand, health, alert, proactive, today, live2d, configMetaInfo] = await Promise.all([
          probeServices(cfg), fetchJsonMsg(hub + '/api/status', 7000), fetchJsonMsg(hub + '/api/permissions', 5000),
          fetchJsonMsg(hub + '/api/ops', 7000), fetchJsonMsg(hub + '/api/runtime', 5000),
          fetchJsonMsg('http://127.0.0.1:' + String((cfg.panels && cfg.panels.hands) || 8010) + '/hand', 7000),
          fishApi('/api/health'), fishApi('/api/system-alert'), fishApi('/api/proactive-status'), fishApi('/api/today-summary'),
          probeLive2d(cfg), Promise.resolve(configMeta(redactSecrets(cfg))),
        ])
        return { ok: true, view, at: new Date().toISOString(), services, hub: { status: hubStatus, permissions: perms, ops, runtime }, hands: hand, fish: { health, alert, proactive, today }, live2d, configMeta: configMetaInfo, paths: { repo, fishRoot: String((cfg.bridge && cfg.bridge.fishRuntimeDir) || ''), configPath: CONFIG_PATH } }
      }
      return { ok: false, error: 'unknown view: ' + view }
    }
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/studio',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          sendJson(res, 200, await studioPayload(u))
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: studio view data')

    // E-12：/__lysmor-companion/persona 已删除。它是 /studio?view=persona 的逐字别名
    // （旧实现只是给 url 塞 view=persona 再调同一个 studioPayload），
    // 而 client.js 全量走 /studio?view=persona（client.js:544/605）。仓内唯一引用的
    // .tmp-verify/audit.js 是一次性手工探针，README/其它路由都不指向它 → 判为遗留桩而非
    // 「有外部调用方的路由」，删除以收敛面（保留只会让两个入口各自漂移）。

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/chat/history',
      // E-12：前端不直接 fetch 本路由——「此刻」页的聊天摘要来自 /studio?view=now 的 chat 字段。
      // 保留原因（有真实用途，不是遗留桩）：唯一的只读全量历史入口，支持 limit（夹到 ≤500）
      // 与按 session 过滤，排障/外部只读消费方需要；工作台有意不再放第二个对话入口，
      // 所以「页面零消费者」是设计结果而非缺陷。写入口见 /chat/send（410 墓碑）。
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const cfg = loadConfig()
          const limit = Number(u.searchParams.get('limit')) || 100
          const sid = u.searchParams.get('session') || null
          sendJson(res, 200, { ok: true, ...(await readChat(cfg, limit, sid)) })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: chat history route')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/chat/send',
      // R4：对话唯一入口是 DSH 原生会话。工作台不再提供第二个聊天框，
      // 这里保留路由但明确拒绝，避免旧书签/脚本误以为还能从这里聊天。
      handler: async (req, res) => {
        if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
        sendJson(res, 410, {
          ok: false,
          error: '对话已迁到 DSH 原生会话：请直接在中央会话区对她说。工作台只做观测与运维。',
          movedTo: 'dsh-native-session',
        })
      },
    })), 'lysmor-companion: chat send stream route')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/media',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const cfg = loadConfig()
          const src = String(u.searchParams.get('src') || '')
          const name = String(u.searchParams.get('name') || '')
          const safe = path.basename(name)
          const house = 'http://127.0.0.1:' + String((cfg.panels && cfg.panels.house) || 8007)
          const fish = 'http://127.0.0.1:' + String((cfg.bridge && cfg.bridge.port) || 8791)
          if (src === 'house-avatar') { await proxyBinary(res, house + '/static/' + safe, 'image/png'); return }
          if (src === 'house-bg') { await proxyBinary(res, house + '/bg/' + safe, 'image/jpeg'); return }
          if (src === 'fish-art') { await proxyBinary(res, fish + '/art/' + safe, 'image/jpeg'); return }
          if (src === 'doodle') {
            const r = await fetch('http://127.0.0.1:' + String((cfg.panels && cfg.panels.gallery) || 8002) + '/art/' + safe, { signal: AbortSignal.timeout(3000) })
            if (r.ok) {
              const buf = Buffer.from(await r.arrayBuffer())
              res.writeHead(200, { 'content-type': r.headers.get('content-type') || 'image/jpeg', 'content-length': String(buf.length), 'cache-control': 'private, max-age=30' })
              res.end(buf)
              return
            }
            await proxyBinary(res, fish + '/art/' + safe, 'image/jpeg'); return
          }
          sendJson(res, 400, { ok: false, error: 'unknown media src' })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: media proxy route')

    // ---- 全局通话控制面路由（同一宿主进程内全局单例；控制会话固定在内置工作区 Lysmor-Sessions）----
    function sendCallError(res, e, fallback) {
      const msg = String((e && e.message) || e || '通话服务失败')
      const errCode = String((e && e.code) || '')
      const code = errCode === 'E_CALL_BUSY' ? 409 : (/缺少 workspaceRegistry|缺少 sessionController/.test(msg) ? 503 : (/mode 只能是/.test(msg) ? 400 : (fallback || 500)))
      sendJson(res, code, { ok: false, code: errCode || undefined, error: msg })
    }
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/call/state',
      handler: async (req, res) => {
        try {
          if (req.method && req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (!callHub) { sendJson(res, 503, { ok: false, error: '通话控制面未初始化' }); return }
          const st = await callHub.state()
          let visionRequest = 0; let visionAt = 0
          try {
            if (visionService) {
              const a = callHub.active
              const cid = a && a.callId ? String(a.callId) : ''
              visionRequest = cid ? visionService.currentRequest(cid) : 0
              const last = cid ? visionService.latest(cid) : null
              if (last && last.ok) visionAt = Number(last.at || 0)
            }
          } catch { /* 视觉状态失败不影响通话状态 */ }
          sendJson(res, 200, Object.assign({}, st, { visionRequest, visionAt, visionAvailable: !!visionService }))
        } catch (e) { sendCallError(res, e, 500) }
      },
    })), 'lysmor-companion: call state route')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/call/start',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (!callHub) { sendJson(res, 503, { ok: false, error: '通话控制面未初始化' }); return }
          const body = await readJsonBody(req)
          const started = await callHub.start({ mode: body && body.mode, callId: body && body.callId, callToken: body && body.callToken, originSid: body && body.originSid })
          try { if (started && started.ok && started.active && started.callId) sidecarOpenCall(started.callId, started.controlSid || '') } catch {}
          sendJson(res, 200, started)
        } catch (e) { sendCallError(res, e, 500) }
      },
    })), 'lysmor-companion: call start route')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/call/heartbeat',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (!callHub) { sendJson(res, 503, { ok: false, error: '通话控制面未初始化' }); return }
          const body = await readJsonBody(req)
          const hb = await callHub.heartbeat({ callId: body && body.callId, callToken: body && body.callToken })
          // 若此前 /call/open 失败，后续心跳可按需再试一次（同一 callId 最多两次尝试，已打开/进行中不重复）。
          try { if (hb && hb.ok && hb.active && hb.callId) sidecarOpenCall(hb.callId, hb.controlSid || '') } catch {}
          sendJson(res, 200, hb)
        } catch (e) { sendCallError(res, e, 500) }
      },
    })), 'lysmor-companion: call heartbeat route')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/call/end',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (!callHub) { sendJson(res, 503, { ok: false, error: '通话控制面未初始化' }); return }
          const body = await readJsonBody(req)
          let beforeCallId = ''
          try { beforeCallId = callHub.active && callHub.active.callId ? String(callHub.active.callId) : '' } catch { beforeCallId = '' }
          const ended = await callHub.end({ callId: body && body.callId, callToken: body && body.callToken })
          // 仅在确实离开 active 时通知侧车 /call/end；与 onCallEnded 共用去重表，保证幂等只发一次且不阻塞响应。
          try { if (beforeCallId && !(callHub.active && callHub.active.callId === beforeCallId)) sidecarEndCall(beforeCallId) } catch {}
          sendJson(res, 200, ended)
        } catch (e) { sendCallError(res, e, 500) }
      },
    })), 'lysmor-companion: call end route')

    // ---- 实时视觉帧上行（仅当前通话发起页，校验 callId + callToken；原图不落盘）----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/vision/frame',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (!callHub || !visionService) { sendJson(res, 503, { ok: false, error: '视觉或通话服务尚未就绪' }); return }
          try { await callHub.state() } catch {}
          const active = callHub.active
          if (!active || !active.callId) { sendJson(res, 409, { ok: false, error: '当前没有进行中的通话' }); return }
          const body = await readJsonBody(req)
          const cid = String((body && body.callId) || '')
          const tok = String((body && body.callToken) || '')
          if (cid !== String(active.callId) || !callHub.verifyCallOwner(active.controlSid, tok)) { sendJson(res, 403, { ok: false, error: '通话归属校验失败' }); return }
          const out = await visionService.observe(String(active.callId), body)
          sendJson(res, 200, out)
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: vision frame')

    // ---- 语音面路由（MiMo TTS / ASR；同源，浏览器端用来听她说话 + 说话给她听）----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/status',
      handler: async (req, res) => {
        try {
          const cfg = loadConfig()
          let statusSid = ''
          try { statusSid = String(new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('session') || '') } catch { statusSid = '' }
          // WP-C L1 / M7 Stage 1：下发 speaker 与 bargeGate 配置，客户端 startVad 同步注入引擎（不再额外拉 /config）。
          const spCfg = cfg && cfg.addressee && cfg.addressee.speaker ? cfg.addressee.speaker : {}
          const bgCfg = cfg && cfg.addressee && cfg.addressee.bargeGate ? cfg.addressee.bargeGate : {}
          const rawProbeTimeout = Number(spCfg.probeTimeoutMs)
          const probeTimeoutMs = Number.isFinite(rawProbeTimeout) ? Math.min(1000, Math.max(10, Math.round(rawProbeTimeout))) : 600
          const rawReject = Number(spCfg.rejectThreshold)
          const rejectThreshold = Number.isFinite(rawReject) ? Math.min(1, Math.max(0, rawReject)) : 0.45
          const rawMatch = Number(spCfg.matchThreshold)
          const matchThreshold = Number.isFinite(rawMatch) ? Math.min(1, Math.max(0, rawMatch)) : 0.7
          const bargeGate = { enabled: bgCfg.enabled !== false }
          // M7 Stage 3：只下发 provider 与同源相对 probeUrl；serviceUrl/serviceToken 绝不出现在状态响应里。
          const provider = spCfg.provider === 'http' ? 'http' : 'none'
          const addresseeEnabled = !(cfg && cfg.addressee && cfg.addressee.enabled === false)
          const speakerEnabled = !(spCfg && spCfg.enabled === false)
          const probeUrl = addresseeEnabled && speakerEnabled && provider === 'http' && isValidSpeakerServiceUrl(spCfg.serviceUrl)
            ? '/__lysmor-companion/voice/speaker/probe'
            : ''
          const rawDiarizeTimeout = Number(spCfg.diarizeTimeoutMs)
          const diarizeTimeoutMs = Number.isFinite(rawDiarizeTimeout) ? Math.min(5000, Math.max(200, Math.round(rawDiarizeTimeout))) : 1200
          const diarizeUrl = probeUrl ? '/__lysmor-companion/voice/speaker/diarize' : ''
          const vs = voiceStatus(cfg)
          sendJson(res, 200, Object.assign({ ok: true }, vs, { ready: vs.ok === true, blockers: vs.blockers || [], addressee: { speaker: { probeTimeoutMs, rejectThreshold, matchThreshold, provider, probeUrl, diarizeUrl, diarizeTimeoutMs, failCloseOnUnavailable: spCfg.failCloseOnUnavailable === true }, bargeGate }, callBranches: callBranchesStatus(statusSid) }))
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice status')

    // v4 会议记录：读取可见 Meeting 分支写下的本地会议笔记（只读；不写 W 记忆/outbox）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/meeting/notes',
      handler: async (req, res) => {
        try {
          if (req.method && req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          let u = null
          try { u = new URL(req.url || '/', 'http://127.0.0.1') } catch { u = null }
          const sid = u ? String(u.searchParams.get('session') || '') : ''
          const rawLimit = u ? Number(u.searchParams.get('limit')) : NaN
          const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.round(rawLimit))) : 50
          sendJson(res, 200, { ok: true, meetingMode: branchConfig().meetingMode === true, notes: await readMeetingNotes(sid, limit) })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice meeting notes')

    // M7 Stage 3：本地声纹 provider 桥（HTTP 侧车契约）。客户端只打同源插件端点，由插件按配置代理到 serviceUrl；
    // 未配置/配置非法/侧车失败一律 200 {ok:false, code:'E_SPEAKER_UNAVAILABLE'}（客户端回退 null，不阻塞 ASR/交付）。
    // 请求体可能 >1MB（base64 WAV），不能用 readJsonBody（1,000,000 字符上限会 destroy 并回落 {}）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/speaker/probe',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const MAX_PROBE_BODY = 4 * 1024 * 1024
          const MAX_PROBE_HARD = 16 * 1024 * 1024
          const MAX_AUDIO_CHARS = 3000000
          const MAX_AUDIO_BYTES = 2000000
          const cl = Number(req.headers && req.headers['content-length'])
          if (Number.isFinite(cl) && cl > MAX_PROBE_BODY) {
            try { if (typeof res.setHeader === 'function') res.setHeader('connection', 'close') } catch { /* ignore */ }
            if (cl <= MAX_PROBE_HARD) {
              // 先排空入站请求体再回 413，避免 Windows 下未读数据触发 RST 吞掉响应。
              try { await readProbeBody(req, 0, MAX_PROBE_HARD) } catch { /* ignore */ }
            } else {
              try { if (typeof req.resume === 'function') req.resume() } catch { /* ignore */ }
            }
            sendJson(res, 413, { ok: false, code: 'E_BODY_TOO_LARGE' }); return
          }
          let bodyRead
          try { bodyRead = await readProbeBody(req, MAX_PROBE_BODY, MAX_PROBE_HARD) }
          catch { bodyRead = { tooLarge: true, aborted: false } }
          if (!bodyRead || bodyRead.tooLarge) {
            try { if (typeof res.setHeader === 'function') res.setHeader('connection', 'close') } catch { /* ignore */ }
            try { if (bodyRead && bodyRead.aborted && typeof req.resume === 'function') req.resume() } catch { /* ignore */ }
            sendJson(res, 413, { ok: false, code: 'E_BODY_TOO_LARGE' }); return
          }
          const raw = bodyRead.raw
          let body
          try { body = JSON.parse(raw.toString('utf8')) } catch { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST' }); return }
          if (!body || typeof body !== 'object' || Array.isArray(body)) { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST' }); return }
          const sid = typeof body.session === 'string' && body.session.trim() ? body.session : ''
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          let store = {}
          try { store = getStore() } catch { store = {} }
          if (!isActiveSession(sid, store)) { sendJson(res, 503, { ok: false, error: 'E_NO_BIND' }); return }
          const audio = body.audio
          if (typeof audio !== 'string' || audio.length === 0) { sendJson(res, 400, { ok: false, code: 'E_AUDIO_INVALID' }); return }
          if (audio.length > MAX_AUDIO_CHARS) { sendJson(res, 413, { ok: false, code: 'E_AUDIO_TOO_LARGE' }); return }
          if (audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(audio)) { sendJson(res, 400, { ok: false, code: 'E_AUDIO_INVALID' }); return }
          const decoded = Buffer.from(audio, 'base64')
          if (decoded.length > MAX_AUDIO_BYTES) { sendJson(res, 413, { ok: false, code: 'E_AUDIO_TOO_LARGE' }); return }
          if (decoded.length < 12 || decoded.toString('latin1', 0, 4) !== 'RIFF' || decoded.toString('latin1', 8, 12) !== 'WAVE') {
            sendJson(res, 400, { ok: false, code: 'E_AUDIO_INVALID' }); return
          }
          let cfg = null
          try { cfg = loadConfig() } catch { cfg = null }
          const ad = cfg && cfg.addressee && typeof cfg.addressee === 'object' ? cfg.addressee : {}
          const sp = ad.speaker && typeof ad.speaker === 'object' ? ad.speaker : {}
          const usable = ad.enabled !== false && sp.enabled !== false && sp.provider === 'http' && isValidSpeakerServiceUrl(sp.serviceUrl)
          if (!usable) { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }); return }
          const serviceUrl = sp.serviceUrl.trim()
          const token = typeof sp.serviceToken === 'string' && sp.serviceToken ? sp.serviceToken : ''
          const rawTimeout = Number(sp.serviceTimeoutMs)
          const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(5000, Math.max(100, Math.round(rawTimeout))) : 800
          const ac = new AbortController()
          const timer = setTimeout(() => { try { ac.abort() } catch { /* ignore */ } }, timeoutMs)
          try {
            const headers = { 'content-type': 'application/json' }
            if (token) headers.authorization = 'Bearer ' + token
            const upstream = await fetch(serviceUrl, {
              method: 'POST',
              headers,
              body: JSON.stringify({ audio, sampleRate: 16000 }),
              redirect: 'error',
              signal: ac.signal,
            })
            if (!upstream || !upstream.ok) throw new Error('upstream_not_ok')
            // S3-04：拒绝压缩编码（防解压膨胀），并以流式方式按字节硬上限读取响应体（超 65536 立即 cancel/abort）。
            let contentEncoding = ''
            try { contentEncoding = upstream.headers && typeof upstream.headers.get === 'function' ? String(upstream.headers.get('content-encoding') || '').trim().toLowerCase() : '' } catch { contentEncoding = '' }
            if (contentEncoding && contentEncoding !== 'identity') throw new Error('upstream_encoding')
            let declared = 0
            try { declared = Number(upstream.headers && typeof upstream.headers.get === 'function' ? upstream.headers.get('content-length') : 0) } catch { declared = 0 }
            if (Number.isFinite(declared) && declared > 65536) throw new Error('upstream_too_large')
            let text = ''
            if (upstream.body && typeof upstream.body.getReader === 'function') {
              const reader = upstream.body.getReader()
              const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : null
              let total = 0
              let doneReading = false
              try {
                for (;;) {
                  const rr = await reader.read()
                  if (rr.done) { doneReading = true; break }
                  const val = rr.value
                  const chunk = val instanceof Uint8Array ? val : new Uint8Array(val || [])
                  total += chunk.byteLength
                  if (total > 65536) {
                    try { await reader.cancel() } catch { /* ignore */ }
                    try { ac.abort() } catch { /* ignore */ }
                    throw new Error('upstream_too_large')
                  }
                  if (decoder) text += decoder.decode(chunk, { stream: true })
                  else text += Buffer.from(chunk).toString('utf8')
                }
                if (decoder) text += decoder.decode()
              } finally {
                if (!doneReading) { try { await reader.cancel() } catch { /* ignore */ } }
              }
            } else if (typeof upstream.arrayBuffer === 'function') {
              const ab = await upstream.arrayBuffer()
              if (!ab || ab.byteLength > 65536) throw new Error('upstream_too_large')
              text = typeof TextDecoder === 'function' ? new TextDecoder().decode(new Uint8Array(ab)) : Buffer.from(ab).toString('utf8')
            } else {
              const t = await upstream.text()
              if (typeof t !== 'string' || t.length > 65536) throw new Error('upstream_too_large')
              text = t
            }
            let data
            try { data = JSON.parse(text) } catch { throw new Error('upstream_bad_json') }
            if (!data || typeof data !== 'object' || Array.isArray(data) || data.ok !== true) throw new Error('upstream_bad_payload')
            let score
            if (Object.prototype.hasOwnProperty.call(data, 'score')) score = data.score
            else if (Object.prototype.hasOwnProperty.call(data, 'ownerScore')) score = data.ownerScore
            else throw new Error('upstream_missing_score')
            if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) throw new Error('upstream_bad_score')
            sendJson(res, 200, { ok: true, ownerScore: score })
          } catch {
            sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' })
          } finally {
            clearTimeout(timer)
            try { ac.abort() } catch { /* ignore */ }
          }
        } catch { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }) }
      },
    })), 'lysmor-companion: voice speaker probe')
    // 本地声纹拆分代理：客户端 final 音频 → 侧车 /diarize（按人物档案拆分说话人 + 环境音/噪音片段）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/speaker/diarize',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const MAX_BODY = 4 * 1024 * 1024
          const HARD = 16 * 1024 * 1024
          const MAX_AUDIO_CHARS = 3000000
          const MAX_AUDIO_BYTES = 2000000
          const cl = Number(req.headers && req.headers['content-length'])
          if (Number.isFinite(cl) && cl > MAX_BODY) {
            try { if (typeof res.setHeader === 'function') res.setHeader('connection', 'close') } catch {}
            if (cl <= HARD) { try { await readProbeBody(req, 0, HARD) } catch {} } else { try { if (typeof req.resume === 'function') req.resume() } catch {} }
            sendJson(res, 413, { ok: false, code: 'E_BODY_TOO_LARGE' }); return
          }
          let bodyRead
          try { bodyRead = await readProbeBody(req, MAX_BODY, HARD) } catch { bodyRead = { tooLarge: true } }
          if (!bodyRead || bodyRead.tooLarge) { sendJson(res, 413, { ok: false, code: 'E_BODY_TOO_LARGE' }); return }
          let body
          try { body = JSON.parse(bodyRead.raw.toString('utf8')) } catch { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST' }); return }
          if (!body || typeof body !== 'object' || Array.isArray(body)) { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST' }); return }
          const sid = typeof body.session === 'string' && body.session.trim() ? body.session : ''
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          let store = {}
          try { store = getStore() } catch { store = {} }
          if (!isActiveSession(sid, store)) { sendJson(res, 503, { ok: false, error: 'E_NO_BIND' }); return }
          const audio = body.audio
          if (typeof audio !== 'string' || !audio || audio.length > MAX_AUDIO_CHARS || audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(audio)) {
            sendJson(res, audio && typeof audio === 'string' && audio.length > MAX_AUDIO_CHARS ? 413 : 400, { ok: false, code: audio && typeof audio === 'string' && audio.length > MAX_AUDIO_CHARS ? 'E_AUDIO_TOO_LARGE' : 'E_AUDIO_INVALID' }); return
          }
          const decoded = Buffer.from(audio, 'base64')
          if (decoded.length > MAX_AUDIO_BYTES) { sendJson(res, 413, { ok: false, code: 'E_AUDIO_TOO_LARGE' }); return }
          if (decoded.length < 12 || decoded.toString('latin1', 0, 4) !== 'RIFF' || decoded.toString('latin1', 8, 12) !== 'WAVE') { sendJson(res, 400, { ok: false, code: 'E_AUDIO_INVALID' }); return }
          let cfg = null
          try { cfg = loadConfig() } catch { cfg = null }
          const ad = cfg && cfg.addressee && typeof cfg.addressee === 'object' ? cfg.addressee : {}
          const sp = ad.speaker && typeof ad.speaker === 'object' ? ad.speaker : {}
          const usable = ad.enabled !== false && sp.enabled !== false && sp.provider === 'http' && isValidSpeakerServiceUrl(sp.serviceUrl)
          if (!usable) { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }); return }
          let upstreamUrl = ''
          try {
            const u = new URL(String(sp.serviceUrl).trim())
            u.pathname = '/diarize'; u.search = ''
            upstreamUrl = u.toString()
          } catch { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }); return }
          const token = typeof sp.serviceToken === 'string' && sp.serviceToken ? sp.serviceToken : ''
          const rawTimeout = Number(sp.diarizeTimeoutMs)
const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(20000, Math.max(200, Math.round(rawTimeout))) : 8000
          const ac = new AbortController()
          const timer = setTimeout(() => { try { ac.abort() } catch {} }, timeoutMs)
          try {
            const headers = { 'content-type': 'application/json' }
            if (token) headers.authorization = 'Bearer ' + token
            const matchThr = Number.isFinite(Number(sp.matchThreshold)) ? Number(sp.matchThreshold) : 0.7
            const rejThr = Number.isFinite(Number(sp.rejectThreshold)) ? Number(sp.rejectThreshold) : 0.45
            const reqCallId = sidecarCallIdOf(body.callId) || sidecarCallIdOf(body.call_id)
            const diarizePayload = { audio, sampleRate: 16000, ownerThreshold: matchThr, guestThreshold: Math.min(0.95, Math.max(rejThr + 0.1, 0.55)), clusterThreshold: 0.58 }
            if (reqCallId) diarizePayload.call_id = reqCallId
            const upstream = await fetch(upstreamUrl, {
              method: 'POST', headers, redirect: 'error', signal: ac.signal,
              body: JSON.stringify(diarizePayload),
            })
            if (!upstream || !upstream.ok) throw new Error('upstream_not_ok')
            let contentEncoding = ''
            try { contentEncoding = upstream.headers && typeof upstream.headers.get === 'function' ? String(upstream.headers.get('content-encoding') || '').trim().toLowerCase() : '' } catch {}
            if (contentEncoding && contentEncoding !== 'identity') throw new Error('upstream_encoding')
            const ab = await upstream.arrayBuffer()
            if (!ab || ab.byteLength > 262144) throw new Error('upstream_too_large')
            let data
            try { data = JSON.parse(Buffer.from(ab).toString('utf8')) } catch { throw new Error('upstream_bad_json') }
            if (!data || typeof data !== 'object' || data.ok !== true || !Array.isArray(data.segments)) throw new Error('upstream_bad_payload')
            const segs = []
            for (const s of data.segments) {
              if (!s || typeof s !== 'object') continue
              const startMs = Number(s.startMs), endMs = Number(s.endMs)
              if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue
              const kind = s.kind === 'noise' ? 'noise' : 'speech'
              const oscore = Number(s.ownerScore)
              const seg = {
                startMs: Math.max(0, Math.round(startMs)), endMs: Math.round(endMs), kind,
                owner: s.owner === true, ownerScore: Number.isFinite(oscore) ? Math.max(0, Math.min(1, oscore)) : 0,
                profileMatched: s.profileMatched === true,
                score: Number.isFinite(Number(s.score)) ? Math.max(0, Math.min(1, Number(s.score))) : 0,
                speakerKey: typeof s.speakerKey === 'string' ? s.speakerKey.slice(0, 120) : null,
                speakerLabel: typeof s.speakerLabel === 'string' ? s.speakerLabel.slice(0, 80) : (kind === 'noise' ? '环境音/噪音' : '未知说话人'),
                personId: typeof s.personId === 'string' ? s.personId.slice(0, 120) : null,
              }
              // 一次性内存凭据透传给客户端（供 /voice/say 转发 /call/utterance）；不存在时不写该字段，保持旧响应形状。
              if (typeof s.voiceToken === 'string' && s.voiceToken) seg.voiceToken = s.voiceToken.slice(0, 120)
              segs.push(seg)
            }
            if (!segs.length) throw new Error('no_segments')
            sendJson(res, 200, {
              ok: true, durationMs: Number(data.durationMs) || 0, speechMs: Number(data.speechMs) || 0, noiseMs: Number(data.noiseMs) || 0,
              segments: segs,
            })
          } catch { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }) } finally {
            clearTimeout(timer)
            try { ac.abort() } catch {}
          }
        } catch { sendJson(res, 200, { ok: false, code: 'E_SPEAKER_UNAVAILABLE' }) }
      },
    })), 'lysmor-companion: voice speaker diarize')


    // ---- M4-4b 健康四态（§5.11）：GET /sys/health；非 GET → 405。返回 check() 的完整 JSON ----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/sys/health',
      handler: async (req, res) => {
        try {
          if (!req || req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const result = await healthService.check()
          // 追加项：内联 protocol 快照（compatible/local/remote/reason/held），客户端优先直接用它。
          let protocol = null
          try {
            const ps = protocolSnapshot()
            protocol = {
              compatible: ps.compatible,
              reason: ps.reason,
              local: ps.local || null,
              remote: ps.remote || null,
              checkedAt: ps.checkedAt || null,
              error: ps.error || null,
              held: ps.held || null,
            }
          } catch { protocol = null }
          sendJson(res, 200, Object.assign({ ok: true }, result, { protocol }))
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: sys health')

    // ---- 打点只读出口（M0-1 / P0-1；设计 §0.5 尺子 2、§5.11）：环形 50 条，只存时长与长度，不存文本 ----
    // M4-4b：统一到 /sys/timings，保留 /voice/timings 原路由（同一 handler，两者结果一致）。
    const timingsHandler = (req, res) => {
      try {
        if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
        let assemblerStats = {}
        try { assemblerStats = assembler.stats() } catch { assemblerStats = {} }
        let recent = []
        try { recent = metricsSamples().slice(-10) } catch { recent = [] }
        // L-3：context 只暴露一套 camelCase 计数（prestepCalls/prestepDegraded/recallFail/prefetches），
        // 无重复别名键；assembler 为装配器 stats()（计数，不含正文）。
        // 追加项：recent = 最近 10 条原始打点（{stage,ms,ts,meta}），供面板显示最近 5 条与 p50/p95。
        sendJson(res, 200, Object.assign({ ok: true }, metricsSnapshot(), {
          context: Object.assign({}, contextStats, { assembler: assemblerStats }),
          recent,
        }))
      } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
    }
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/timings',
      handler: timingsHandler,
    })), 'lysmor-companion: sys timings')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/sys/timings',
      handler: timingsHandler,
    })), 'lysmor-companion: sys timings alias')

    // ---- 统一事件流（M0-2；设计 §3.7 / §2.4）：只读 SSE 转发，不调用任何业务函数、不产生副作用 ----
    // Last-Event-ID 续传：命中则补发其后事件；未命中（或已被环形淘汰）先发 `: resync` 注释再补环形全部。
    // 每 15s 一条心跳注释；req/res close 时取消订阅并清定时器（防长连接泄漏订阅）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/events',
      handler: voiceEventsHandler,
    })), 'lysmor-companion: voice events')

    // ---- 进度快照 / 轮询兜底（M2-3；设计 §3.7 / §5.5 S-23）：GET /turn/state?session=<sid> 或全部 ----
    // 只返回 snapshot（phase/turn/step/category/label/elapsedMs/silentMs），绝不含工具名/参数/结果/正文。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/turn/state',
      handler: (req, res) => {
        try {
          if (!req || req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const at = Date.now()
          let sid = ''
          const rawUrl = String((req && req.url) || '')
          try {
            const u = new URL(rawUrl, 'http://127.0.0.1')
            sid = String(u.searchParams.get('session') || '')
          } catch {
            const m = /[?&]session=([^&#]*)/.exec(rawUrl)
            if (m) { try { sid = decodeURIComponent(m[1].replace(/\+/g, ' ')) } catch { sid = m[1] } }
          }
          if (sid) {
            sendJson(res, 200, { ok: true, at, state: progressProjector.snapshot(sid) })
          } else {
            const states = progressProjector.sessions().map((s) => progressProjector.snapshot(s))
            sendJson(res, 200, { ok: true, at, states })
          }
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: turn state')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/tts',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const cfg = loadConfig()
          const body = await readJsonBody(req)
          const r = await synthesize(cfg, { text: String(body.text || ''), style: body.style, mode: body.mode, prompt: body.prompt, voice: body.voice, emotion: body.emotion, intensity: body.intensity, cloneRef: body.cloneRef })
          if (!r.ok) { sendJson(res, 400, { ok: false, error: r.error }); return }
          sendJson(res, 200, r)
        } catch (e) { sendJson(res, 502, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice tts')

    // M5 第二阶段：/voice/asr 兼容旧 raw audio body 与新 JSON 协议（{audio,isFinal,requestId,session}）。
    // - requestId 按 session 维护 createRequestTracker 水位，旧 requestId 直接 dropped（不调 transcribe）；
    // - preview/final 两级预算默认 ASR_BUDGETS（1500/4000ms），可用 env LYSMOR_ASR_PREVIEW_MS / LYSMOR_ASR_FINAL_MS 注入；
    // - 超时 504 E_TIMEOUT_UPSTREAM（不静默）；只返回文本，不做意图判断；打点 asr.preview / asr.final。
    const asrTrackers = new Map()
    const ASR_TRACKER_MAX = 1024
    const asrTrackerFor = (sid) => {
      let tracker = asrTrackers.get(sid)
      if (tracker) {
        // LRU：命中刷新顺序，避免活跃 session 被新 session 挤掉后水位重置（F7）。
        asrTrackers.delete(sid)
        asrTrackers.set(sid, tracker)
        return tracker
      }
      tracker = createRequestTracker({ prefix: 'asr-' })
      asrTrackers.set(sid, tracker)
      while (asrTrackers.size > ASR_TRACKER_MAX) {
        const oldest = asrTrackers.keys().next().value
        if (oldest === sid) break
        asrTrackers.delete(oldest)
      }
      return tracker
    }
    const asrEnvBudget = (name, fallback) => {
      const n = Number(process.env[name])
      return Number.isFinite(n) && n > 0 ? n : fallback
    }
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/asr',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const cfg = loadConfig()
          const headers = (req && req.headers) || {}
          const ctype = String(headers['content-type'] || '').toLowerCase()
          let querySid = ''
          try { querySid = String(new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('session') || '') } catch { querySid = '' }
          const headerSid = String(headers['x-lysmor-session'] || headers['x-session'] || '')
          let raw = null
          let mime = 'audio/wav'
          let isFinal = true
          let requestId = null
          let sid = ''
          let clientMode = ''
          if (ctype.indexOf('application/json') >= 0) {
            let bodyBuf
            try { bodyBuf = await readRawBody(req, 16 * 1024 * 1024) } catch (e) {
              sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: '请求体读取失败：' + String((e && e.message) || e) }); return
            }
            let body = null
            try { body = JSON.parse(bodyBuf.toString('utf8') || '') } catch { body = null }
            if (!body || typeof body !== 'object' || Array.isArray(body)) {
              sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: '请求体不是合法 JSON 对象' }); return
            }
            const audio = body.audio
            if (typeof audio !== 'string' || !audio.trim()) {
              sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: '缺少 audio（base64 或 data URL）' }); return
            }
            let b64 = audio.trim()
            let dataMime = ''
            const m = /^data:([^;,]*)(?:;[^,]*)?;base64,/i.exec(b64)
            if (m) { dataMime = m[1] || ''; b64 = b64.slice(m[0].length) }
            b64 = b64.replace(/\s+/g, '')
            if (!b64) { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: '缺少 audio（base64 为空）' }); return }
            if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
              sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: 'audio 不是合法 base64' }); return
            }
            raw = Buffer.from(b64, 'base64')
            if (!raw.length) { sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: 'audio 解码为空' }); return }
            mime = String(dataMime || body.mime || 'audio/wav')
            isFinal = body.isFinal !== false
            if (typeof body.requestId === 'string' || typeof body.requestId === 'number') requestId = body.requestId
            sid = String(body.session || querySid || headerSid || '')
            clientMode = typeof body.clientMode === 'string' ? body.clientMode : ''
          } else {
            try {
              raw = await readRawBody(req, 12 * 1024 * 1024)
            } catch (e) {
              const msg = String((e && e.message) || e)
              if (/too large/i.test(msg)) {
                sendJson(res, 413, { ok: false, code: 'E_TOO_LARGE', error: '音频过大' })
              } else {
                sendJson(res, 400, { ok: false, code: 'E_BAD_REQUEST', error: '请求体读取失败：' + msg })
              }
              return
            }
            mime = String(headers['content-type'] || 'audio/wav')
            isFinal = true
            requestId = null
            sid = String(querySid || headerSid || '')
          }
          const stage = isFinal ? 'asr.final' : 'asr.preview'
          // 通话控制会话的识别请求必须由当前通话拥有者发起，避免同源其他标签页冒用控制会话。
          if (callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) {
            const presentedToken = String(headers['x-lysmor-call-token'] || '')
            if (typeof callHub.verifyCallOwner === 'function' && !callHub.verifyCallOwner(sid, presentedToken)) {
              sendJson(res, 409, { ok: false, code: 'E_CALL_OWNER', error: '通话归属已失效，请在发起通话的页面继续' })
              return
            }
          }
          if (requestId !== null && requestId !== undefined) {
            const tracker = asrTrackerFor(sid || '__default__')
            if (!tracker.accept(requestId)) {
              try { metricsRecord(stage, 0, { ok: true, dropped: true }) } catch { /* 打点失败不影响响应 */ }
              sendJson(res, 200, { ok: true, dropped: true, text: '', isFinal, requestId, latencyMs: 0 })
              return
            }
          }
          // S-01：worklet 路径不调 decodeAudioData，decode_ms 恒为 0；按请求记录 mode 供 /voice/timings 查询。
          if (clientMode === 'worklet') {
            try { metricsRecord('asr.decode', 0, { mode: 'worklet' }) } catch { /* 打点失败不影响响应 */ }
          }
          const budgetMs = isFinal
            ? asrEnvBudget('LYSMOR_ASR_FINAL_MS', ASR_BUDGETS.finalMs)
            : asrEnvBudget('LYSMOR_ASR_PREVIEW_MS', ASR_BUDGETS.previewMs)
          const ac = new AbortController()
          let timedOut = false
          let timer = null
          const started = Date.now()
          const timeoutPromise = new Promise((resolve) => {
            timer = setTimeout(() => {
              timedOut = true
              try { ac.abort() } catch { /* ignore */ }
              resolve(null)
            }, budgetMs)
          })
          const transcribePromise = Promise.resolve()
            .then(() => transcribe(cfg, { audio: raw, mime, signal: ac.signal }))
            .catch((e) => ({ ok: false, error: String((e && e.message) || e) }))
          let r
          try {
            r = await Promise.race([transcribePromise, timeoutPromise])
          } finally {
            if (timer) clearTimeout(timer)
          }
          const latencyMs = Math.max(0, Date.now() - started)
          if (timedOut) {
            try { metricsRecord(stage, latencyMs, { ok: false }) } catch { /* ignore */ }
            sendJson(res, 504, { ok: false, code: 'E_TIMEOUT_UPSTREAM', error: '听不清，再说一次', isFinal, requestId, latencyMs: 0 })
            return
          }
          if (!r || !r.ok) {
            try { metricsRecord(stage, latencyMs, { ok: false }) } catch { /* ignore */ }
            sendJson(res, 400, { ok: false, error: (r && r.error) || '语音识别失败' })
            return
          }
          try { metricsRecord(stage, latencyMs, { ok: true }) } catch { /* ignore */ }
          // WP-C H1：/voice/asr 不再提前预取（被 addressee ignored 的旁聊不得触发 W 上下文/召回）。
          // 接受后的预取统一由 sayService.onAccepted 在 addressee 判定后触发。
          sendJson(res, 200, Object.assign({}, r, { isFinal, requestId, latencyMs }))
        } catch (e) { sendJson(res, 502, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice asr')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/speak-message',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String(body.session || '')
          const mid = String(body.messageId || '')
          if (!sid || !mid) { sendJson(res, 400, { ok: false, error: '缺少 session / messageId' }); return }
          const m = msgText.get(sid)
          const cached = m && m.get(mid)
          if (!cached) { sendJson(res, 404, { ok: false, error: '这一条在插件加载前就已生成，没有文本缓存；重新生成一次即可朗读' }); return }
          const cfg = loadConfig()
          const r = await synthesize(cfg, { text: cached, emotion: currentVoiceEmotion(sid) || undefined, intensity: currentVoiceIntensity(sid) })
          if (!r.ok) { sendJson(res, 400, { ok: false, error: r.error }); return }
          sendJson(res, 200, r)
        } catch (e) { sendJson(res, 502, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice speak-message')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/queue',
      handler: async (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const sid = String(u.searchParams.get('session') || '')
          const all = speakQueue.get(sid) || []
          const cursor = speakSeq
          // M2-6 §7.1 回滚配置下发：播放并发（非法回落 2）与是否开启流式投机朗读。
          let qcfg = null
          try { qcfg = loadConfig() } catch { qcfg = null }
          const rawConc = Number(qcfg && qcfg.playback ? qcfg.playback.concurrency : NaN)
          const concurrency = Number.isInteger(rawConc) && rawConc >= 1 && rawConc <= 4 ? rawConc : 2
          const streamSpeak = !(qcfg && qcfg.voice && qcfg.voice.streamSpeak === false)
          // init=1：只取游标不回放（浏览器首次轮询用，避免把之前说过的话再念一遍）。
          if (u.searchParams.get('init') === '1') { sendJson(res, 200, { ok: true, items: [], count: all.length, cursor, concurrency, streamSpeak }); return }
          const sinceRaw = u.searchParams.get('since')
          const since = Number(sinceRaw || 0)
          const items = sinceRaw == null || sinceRaw === '' ? all : all.filter(x => Number(x.seq || 0) > since)
          sendJson(res, 200, { ok: true, items, count: all.length, cursor, concurrency, streamSpeak })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice queue')

    // M2-4 §3.3/§3.7：已播边界回报。服务端只保存快照（不自行推断），并更新同 sentenceId 的已播账本。
    // 已播回报只更新快照/账本，不发布 speech/cut（该事件表示被切断；客户端收到会停播，不能用来表示已播进度）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/played',
      handler: async (req, res) => {
        try {
          if (!req || req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String((body && body.session) || '')
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          const lane = body && body.lane === 'talk' ? 'talk' : 'work'
          const sentenceId = body && body.sentenceId != null ? String(body.sentenceId) : ''
          let offset = Number(body && body.offsetChars)
          if (!Number.isFinite(offset) || offset < 0) offset = 0
          offset = Math.min(1000000, Math.floor(offset))
          const snapshot = {
            lane,
            sentenceId: sentenceId || null,
            offsetChars: offset,
            ducked: false,
            updatedAt: Date.now(),
          }
          if (body && body.itemId != null && String(body.itemId)) snapshot.itemId = String(body.itemId)
          playbackState.set(sid, snapshot)
          // 入队 ≠ 已播：只有客户端权威回报才登记已播账本。按 sentenceId 找已入队句；找不到/未开播/非 work 均不登记。
          if (lane === 'work' && sentenceId) {
            const qm = queuedBySession.get(sid)
            const q = qm ? qm.get(sentenceId) : null
            if (q) {
              const tk = speechTurnKey(q.turn)
              const clamped = Math.min(offset, q.chars)
              if (clamped > 0) {
                const rec = spokenRecordFor(sid, q.turn)
                const idx = rec.items.findIndex((it) => it && it.sentenceId === sentenceId)
                if (idx >= 0) rec.items[idx].offsetChars = clamped
                else rec.items.push({ sentenceId, text: q.text, offsetChars: clamped, turn: q.turn })
              } else {
                const byTurn = spokenByTurn.get(sid)
                const rec = byTurn && byTurn instanceof Map ? byTurn.get(tk) : null
                if (rec && Array.isArray(rec.items)) {
                  const idx = rec.items.findIndex((it) => it && it.sentenceId === sentenceId)
                  if (idx >= 0) rec.items.splice(idx, 1)
                  if (!rec.items.length) byTurn.delete(tk)
                  if (byTurn && !byTurn.size) spokenByTurn.delete(sid)
                }
              }
            }
          }
          sendJson(res, 200, { ok: true, session: sid, played: snapshot })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice played')

    // M1-3 语音入口：gate 规则 → admission 动作（六路由/三档）；响应即 say() 回执。
    // 错误码（§3.10）：缺 session/text → 400（空文本 E_ASR_EMPTY）；未绑定会话 → 503 E_NO_BIND。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/say',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String((body && body.session) || '')
          const text = body && typeof body.text === 'string' ? body.text : (body && body.text != null ? String(body.text) : '')
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          if (!text.trim()) { sendJson(res, 400, { ok: false, error: 'E_ASR_EMPTY' }); return }
          // 全局通话控制会话：独立直接投递（sessionController.prompt），不经过旧 gate/branch/Talk；不受 gate.enabled 回滚开关影响。
          if (callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) {
            if (typeof callHub.verifyCallOwner === 'function' && !callHub.verifyCallOwner(sid, body && body.callToken)) {
              sendJson(res, 409, { ok: false, code: 'E_CALL_OWNER', error: '通话归属已失效，请在发起通话的页面继续' })
              return
            }
            // E10：控制会话声纹门只信服务端向侧车核验的结果。客户端 addressee 只作为证据引用（voiceToken），
            // owner/ownerScore/profileMatched/diarized/wakeWord 等自证字段一律忽略；称呼由服务端按文本判定。
            const ctrlRawAd = body && body.addressee && typeof body.addressee === 'object' && !Array.isArray(body.addressee) ? body.addressee : null
            const voiceToken = ctrlRawAd && typeof ctrlRawAd.voiceToken === 'string' ? ctrlRawAd.voiceToken.trim().slice(0, 120) : ''
            const activeCall = callHub.active
            const activeCallId = activeCall && typeof activeCall.callId === 'string' ? activeCall.callId : ''
            let ctrlSocial = null
            // 无可信证据时按“无任何声学证据”处理：沿用既有侧车不可用降级策略（failCloseOnUnavailable 仍生效）。
            let ctrlEvidence = { inCall: true, wakeWord: false }
            if (voiceToken && activeCallId) {
              const uttPayload = { call_id: activeCallId, token: voiceToken, text: text }
              const uttId = body && typeof body.utteranceId === 'string' ? body.utteranceId.trim() : ''
              if (uttId) uttPayload.utterance_id = uttId.slice(0, 200)
              let side = null
              try { side = await speakerSidecarRequest('/call/utterance', uttPayload, 2500) } catch { side = { ok: false, unavailable: true } }
              if (side && side.ok === true && side.data) {
                const socialRes = side.data
                const summary = buildSocialSummary(socialRes)
                if (summary) ctrlSocial = summary
                const ev = sidecarVoiceprintEvidence(socialRes, socialOwnerId())
                ctrlEvidence = ev || { inCall: true, wakeWord: false, diarized: true, profileMatched: false, ownerScore: null }
              } else if (side && side.unavailable === false) {
                // 侧车明确拒绝该一次性凭据（E_UNKNOWN_TOKEN 等）：视为未确认说话人，不按“侧车不可用”降级放行。
                ctrlEvidence = { inCall: true, wakeWord: false, diarized: true, profileMatched: false, ownerScore: null }
              }
            }
            let ctrlCfg = {}
            try { ctrlCfg = loadConfig().addressee || {} } catch { ctrlCfg = {} }
            const ctrlGate = controlVoiceprintDecision(text, ctrlEvidence, ctrlCfg)
            if (!ctrlGate.allow) {
              const ignoredOut = {
                ok: true, control: true, ignored: true, session: sid, ack: '',
                route: { route: 'none', reason: ctrlGate.reason, speakerLabel: ctrlGate.speakerLabel || null, speakerKey: ctrlGate.speakerKey || null, ownerScore: ctrlGate.ownerScore == null ? null : ctrlGate.ownerScore },
              }
              if (ctrlSocial) ignoredOut.social = ctrlSocial
              sendJson(res, 200, ignoredOut)
              return
            }
            let originBrief = ''
            try {
              const activeCall = callHub.active
              if (activeCall && activeCall.originSid && !activeCall.originBriefSent) {
                const win = recentTalkWindowFor(activeCall.originSid, { excludePlugin: true }) || []
                originBrief = formatOriginBriefWindow(win)
              }
            } catch { originBrief = '' }
            const out = await callHub.handleSay({ session: sid, text, utteranceId: body && typeof body.utteranceId === 'string' ? body.utteranceId : undefined, callToken: body && body.callToken, originBrief })
            if (!out || out.ok === false) {
              const outCode = out && out.code === 'E_PROMPT_FAILED' ? 502 : (out && out.code === 'E_CALL_ENDED' ? 409 : 400)
              sendJson(res, outCode, out || { ok: false, error: '通话消息投递失败' })
              return
            }
            // 停止指令先切掉本地待播队列，再按真实取消结果回执；不把“说了停”当成“已经停”。
            try { if (out && out.route && out.route.route === 'stop') cutSpeech(sid) } catch {}
            // 立即短 ack（不等待模型首字），并按 utteranceId 去重；最终回复仍由控制面短口语稿入队。
            try {
              const routeName = out && out.route && typeof out.route === 'object' ? String(out.route.route || '') : ''
              if (out && out.ok && out.ignored !== true && routeName !== 'backchannel' && routeName !== 'none') {
                const ackKey = 'control:' + sid + '|' + String((body && body.utteranceId) || out.requestId || (Date.now() + ':' + text.slice(0, 24)))
                if (!callAckSent.has(ackKey)) {
                  callAckSent.set(ackKey, Date.now())
                  while (callAckSent.size > 256) callAckSent.delete(callAckSent.keys().next().value)
                  const ackText = String(out.ack || '').trim() || (routeName === 'stop' ? '好，停了。' : '好，我听听。')
                  speakSeq += 1
                  queueSpeak(sid, { id: 'sp-' + speakSeq, seq: speakSeq, text: ackText, kind: 'ack', lane: 'work', phase: 'ack', utteranceId: String((body && body.utteranceId) || ''), at: Date.now() })
                  rememberCallSpoken(sid, ackText, 'ack')
                  out.ack = ackText
                }
              }
            } catch { /* ack 失败不影响已接受的消息 */ }
            if (ctrlSocial) { try { out.social = ctrlSocial } catch {} }
            sendJson(res, 200, out)
            return
          }
          // M1-3 §7.1 回滚开关：gate.enabled=false → 409 GATE_DISABLED（不调 say/gate/admission；客户端回退旧输入框提交）。
          let gateCfg = null
          try { gateCfg = loadConfig() } catch { gateCfg = null }
          if (gateCfg && gateCfg.gate && gateCfg.gate.enabled === false) {
            sendJson(res, 409, { ok: false, code: 'GATE_DISABLED', error: 'gate disabled' })
            return
          }
          let store = {}
          try { store = getStore() } catch { store = {} }
          if (!isActiveSession(sid, store)) { sendJson(res, 503, { ok: false, error: 'E_NO_BIND' }); return }
          if (!sayService) { sendJson(res, 500, { ok: false, error: '插话服务未就绪' }); return }
          // WP-C H1：/voice/say 入口不再提前预取；由 sayService 在 addressee 接受后经 onAccepted 回调。
          // WP-B（§4.4/§6.3）：可选 addressee 证据仅接受对象并经白名单清洗；缺失/非法 → undefined，旧链路零变化。
          const addresseeIn = body && body.addressee && typeof body.addressee === 'object' && !Array.isArray(body.addressee) ? sanitizeAddresseeEvidence(body.addressee) : undefined
          const sayStartedAt = Date.now()
          const out = await sayService.say({
            session: sid,
            text,
            utteranceId: body && typeof body.utteranceId === 'string' ? body.utteranceId : undefined,
            turnBefore: body && typeof body.turnBefore === 'number' && Number.isFinite(body.turnBefore) ? body.turnBefore : undefined,
            // M6-1 X3/H-1：t0/seq 仅有限数字透传，字符串一律忽略（与 turnBefore 同口径）；
            // epoch 仅非空字符串（trim 后）透传，非法值由 say 层回退 t0/同步旧路径。
            t0: body && typeof body.t0 === 'number' && Number.isFinite(body.t0) ? body.t0 : undefined,
            seq: body && typeof body.seq === 'number' && Number.isFinite(body.seq) ? body.seq : undefined,
            epoch: body && typeof body.epoch === 'string' && body.epoch.trim() ? body.epoch.trim() : undefined,
            addressee: addresseeIn,
          })
          if (!out || out.ok === false) {
            const err = (out && out.error) || '插话失败'
            const code = err === 'E_ASR_EMPTY' || err === 'E_NO_BIND' ? 400 : 500
            sendJson(res, code, { ok: false, error: String(err) })
            return
          }
          // M3-4：talk 路由按 decideLane 交给 T（成功入队/失败预录 ack）；不可用则 O4 单线 ack，零 W 调用。
          let finalOut = out
          try {
            if (out && out.route && out.route.route === 'talk') {
              let branchHandled = false
              try {
                if (branchModeFor(sid) && branchAvailable()) {
                  branchHandled = true
                  const rep = await talkBranchReply(sid, text)
                  if (rep && rep.ok === true && typeof rep.text === 'string' && rep.text.trim()) {
                    speakSeq += 1
                    const seq = speakSeq
                    queueSpeak(sid, { id: 'sp-' + seq, seq, text: rep.text, kind: 'chat', lane: 'talk', at: Date.now() })
                    rememberCallSpoken(sid, rep.text, 'talk')
                    finalOut = Object.assign({}, out, { lane: 'talk', talk: { ok: true, text: rep.text, latencyMs: 0, branchId: rep.branchId || null }, ack: null })
                  } else {
                    finalOut = Object.assign({}, out, { lane: 'work', talk: { ok: false, reason: (rep && rep.reason) || 'branch-failed' }, ack: O4_ACK })
                  }
                }
              } catch { branchHandled = false }
              if (!branchHandled) {
                if (talkEnsurePending) { try { await talkEnsurePending } catch { /* ignore */ } }
                let laneCfg = {}
                try { laneCfg = loadConfig().talk || {} } catch { laneCfg = {} }
                const carrier = cache.talk && typeof cache.talk.carrier === 'string' ? cache.talk.carrier : 'O4'
                const dec = decideLane({ route: 'talk', talkEnabled: laneCfg.enabled === true, carrier })
                if (dec.answerBy === 'T') {
                  let rep = null
                  try {
                    const lane = ensureTalkLane()
                    rep = await lane.ask({
                      session: sid,
                      text,
                      digest: digestFor(sid),
                      persona: talkPersona(dataRoots()),
                      window: recentTalkWindowFor(sid, { excludePlugin: true }),
                    })
                    try {
                      const tid = lane.talkSessionFor(sid)
                      if (tid) talkParentOf.set(String(tid), sid)
                    } catch { /* ignore */ }
                  } catch (e) { rep = { ok: false, reason: 'error' } }
                  if (rep && rep.ok === true && typeof rep.text === 'string' && rep.text.trim()) {
                    speakSeq += 1
                    const seq = speakSeq
                    queueSpeak(sid, { id: 'sp-' + seq, seq, text: rep.text, kind: 'chat', lane: 'talk', at: Date.now() })
                    rememberCallSpoken(sid, rep.text, 'talk')
                    finalOut = Object.assign({}, out, { lane: 'talk', talk: { ok: true, text: rep.text, latencyMs: rep.latencyMs }, ack: null })
                  } else {
                    const reason = rep && typeof rep.reason === 'string' && rep.reason ? rep.reason : 'empty'
                    finalOut = Object.assign({}, out, { lane: 'talk', talk: { ok: false, reason }, ack: TALK_UNAVAILABLE_ACK })
                  }
                } else {
                  finalOut = Object.assign({}, out, { lane: 'work', talk: { ok: false, reason: 'no-talk-lane' }, ack: O4_ACK })
                }
              }
            }
          } catch { finalOut = out }
          // v5：已接受的任务/指令先播短 ack（模板），与 W 执行并行；最终结果随后以 speakable 入队。
          try { queueCallAck(sid, finalOut, body, sayStartedAt) } catch { /* ack 失败不影响插话回执 */ }
          sendJson(res, 200, finalOut)
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice say')

    // P0-8 打断 L2/L3：客户端提交打断时上报 played_ms、清未播队、尽力取消当前 turn。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/interrupt',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String(body.session || '')
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          const ms = Math.max(0, Math.min(6 * 3600 * 1000, Math.round(Number(body.played_ms) || 0)))
          if (!cache.played) cache.played = {}
          cache.played[sid] = ms
          lastInterrupt.set(sid, { ms, at: Date.now() })
          // L2：清掉该会话已排队未播的句子（浏览器下一次轮询拿到 {cut:true} 立即停播）。
          const cut = cutSpeech(sid)
          // L3：尽力取消当前 turn；没有 agents 能力时退化为 L1/L2，如实返回 cancelled:false。
          let cancelled = false
          let why = ''
          // M1-3 §7.1：默认 interrupt.bargeCancels=false → 不带 cancel 字段的旧调用也不再 cancel W；
          // 显式 body.cancel（true/false）优先；配置 bargeCancels:true 才恢复旧默认 cancel。
          const icfg = loadConfig()
          const bargeCancels = !!(icfg.interrupt && icfg.interrupt.bargeCancels === true)
          const wantCancel = typeof body.cancel === 'boolean' ? body.cancel : bargeCancels
          const controlCall = !!(callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid))
          // 控制通话里声学 barge 只负责停播；真正取消必须等 /voice/say 完成说话人/文本分类（主人明确说停）。
          const effectiveCancel = controlCall ? false : wantCancel
          if (!effectiveCancel) {
            why = controlCall ? 'control call: cancel deferred to /voice/say classification' : (typeof body.cancel === 'boolean' ? 'client requested no cancel' : 'interrupt.bargeCancels=false')
          } else {
            try {
              const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
              const agent = svc && typeof svc.get === 'function' ? svc.get(sid) : null
              if (agent && typeof agent.cancel === 'function') { await agent.cancel({ kind: 'user' }, { keepInbox: true }); cancelled = true }
              else why = 'agents 不可用'
            } catch (e) { why = String((e && e.message) || e) }
          }
          sendJson(res, 200, { ok: true, session: sid, played_ms: ms, cut: !!cut, cancelled, why })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: interruption report')

    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/speak-mode',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String(body.session || '')
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          const all = getStore()
          const st = all[sid] || (all[sid] = {})
          st.voiceSpeak = body.on !== false
          if (!st.voiceSpeak) {
            const cur = cancelSpeechStream(sid)
            const hadCur = !!(cur && (cur.spoke || (Array.isArray(cur.queued) && cur.queued.length > 0)))
            const list = speakQueue.get(sid) || []
            const hadQueued = list.some((x) => x && !x.cut && x.text)
            // 只有确实有在途/已入队朗读时才插 cut 标记（无朗读可切时保持队列原样，避免空 cut 项干扰轮询游标）。
            if (hadCur || hadQueued) cutSpeech(sid)
          }
          saveStore()
          sendJson(res, 200, { ok: true, session: sid, voiceSpeak: st.voiceSpeak })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice speak-mode')

    // ---- 语音 / 视频会话互斥与朗读门禁：同一时刻只允许一个会话运行 ----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/session-mode',
      handler: async (req, res) => {
        try {
          if (req.method === 'GET') {
            const u = new URL(req.url || '/', 'http://127.0.0.1')
            const sid = String(u.searchParams.get('session') || '')
            sendJson(res, 200, { ok: true, session: sid, mode: voiceMode.get(sid) || 'off', gate: callGate(sid) })
            return
          }
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          const body = await readJsonBody(req)
          const sid = String(body.session || '')
          if (!sid) { sendJson(res, 400, { ok: false, error: '缺少 session' }); return }
          const r = tryVoiceMode(sid, String(body.mode || 'off'))
          if (!r.ok) {
            sendJson(res, 409, { ok: false, session: sid, mode: r.mode, gate: r.gate, error: r.error })
            return
          }
          sendJson(res, 200, { ok: true, session: sid, mode: r.mode, gate: r.gate })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: voice session-mode')

    // M3-4：通话旁路线 T 状态（只读观测；无正文）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/talk/state',
      handler: async (req, res) => {
        try {
          if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
          if (talkEnsurePending) { try { await talkEnsurePending } catch { /* ignore */ } }
          const t = cache.talk || {}
          let stats = {}
          try { if (talkLane && typeof talkLane.stats === 'function') stats = talkLane.stats() || {} } catch { stats = {} }
          const carrier = typeof t.carrier === 'string' && t.carrier ? t.carrier : 'O4'
          const fallback = t.fallback === undefined ? true : t.fallback === true
          const reasons = Array.isArray(t.reasons) ? t.reasons.slice() : []
          const storeSt = talkStoreStatus()
          const persistWarning = t.persistWarning || storeSt.warning || null
          const persistError = t.persistError || storeSt.persistError || null
          const checks = Array.isArray(t.checks) && t.checks.length === 5
            ? t.checks.map((c) => ({ id: c.id, ok: c.ok === true, detail: typeof c.detail === 'string' ? c.detail : '' }))
            : defaultTalkChecks(reasons[0] || (carrier === 'O4' ? '尚未探测：无可用通话载体' : ''), true)
          const probes = Object.assign({}, stats, { checks, carrier, fallback, reasons })
          if (persistWarning) probes.persistWarning = persistWarning
          if (persistError) probes.persistError = persistError
          const out = {
            ok: true,
            enabled: t.enabled === true,
            carrier,
            fallback,
            reasons,
            talkSessionId: typeof t.talkSessionId === 'string' && t.talkSessionId ? t.talkSessionId : null,
            persistWarning: persistWarning || null,
            persistError: persistError || null,
            degraded: !!(persistWarning || persistError),
            probes,
          }
          sendJson(res, 200, out)
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: talk state')

    // ---- 流式朗读（SSE）：边收边播的语音对话出口 ----
    // 契约：POST {text} 或 {session, messageId} → text/event-stream，每块
    // `data: {"i":n,"pcm":"<base64 PCM16 24kHz mono>"}`，收尾 `data: {"done":true}`。
    // 浏览器关连接（打断）时 AbortController 立刻中止上游，未播的分块不会再产生。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/voice/stream',
      handler: async (req, res) => {
        if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
        const cfg = loadConfig()
        let body = {}
        try { body = await readJsonBody(req) } catch { body = {} }
        const sid = String(body.session || '')
        const mid = String(body.messageId || '')
        let text = String(body.text || '')
        let missing = ''
        if (!text && sid && mid) {
          const m = msgText.get(sid)
          text = (m && m.get(mid)) || ''
          if (!text) missing = '这一条没有文本缓存（插件加载前就生成了）；换一句或重新生成一次'
        }
        if (!text) { sendJson(res, 400, { ok: false, error: missing || '缺少可朗读文本（text 或 session+messageId）' }); return }
        const ac = new AbortController()
        let closed = false
        const onClose = () => { if (closed) return; closed = true; try { ac.abort() } catch { /* ignore */ } }
        if (typeof res.on === 'function') res.on('close', onClose)
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        if (typeof res.flushHeaders === 'function') { try { res.flushHeaders() } catch { /* ignore */ } }
        const send = (obj) => {
          if (closed || res.writableEnded) return
          try { res.write('data: ' + JSON.stringify(obj) + '\n\n') } catch { /* 客户端已断开 */ }
        }
        send({ ready: true, sampleRate: STREAM_SAMPLE_RATE })
        let n = 0
        try {
          const r = await streamSynthesize(cfg, {
            text,
            signal: ac.signal,
            maxChars: Number((cfg.voice && cfg.voice.tts && cfg.voice.tts.maxChars)) || 400,
            emotion: body.emotion || currentVoiceEmotion(sid) || undefined,
            intensity: body.intensity != null ? body.intensity : currentVoiceIntensity(sid),
            style: body.style,
            mode: body.mode,
            voice: body.voice,
            cloneRef: body.cloneRef,
            prompt: body.prompt,
            onChunk: (pcm) => { n += 1; send({ i: n - 1, pcm }) },
          })
          if (!r.ok) send({ error: r.error || '流式合成失败', aborted: !!r.aborted })
          else send({ done: true, chunks: r.chunks || n, ms: r.ms, model: r.model, mode: r.mode, fallbackFrom: r.fallbackFrom || null })
        } catch (e) {
          send({ error: String((e && e.message) || e) })
        }
        if (typeof res.end === 'function' && !res.writableEnded) { try { res.end() } catch { /* ignore */ } }
      },
    })), 'lysmor-companion: voice stream')

    // P1/P4：avatar SSE 推送（优先通道；断线/旧客户端仍轮询 /live2d/actions 兜底）。
    // guardRoute 沿用 owner/同源防护；事件只含动作元数据与纯动作数据，不含正文。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/events',
      handler: live2dEventsHandler,
    })), 'lysmor-companion: live2d events')
    // ---- LLM 控制的 Live2D 动作：排进队列 / 轮询取走（exact 必须注册在 prefix 之前）----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/actions',
      handler: (req, res) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1')
          const since = u.searchParams.get('since')
          const _qsid = String(u.searchParams.get('session') || '')
          let _rational = false
          try { if (_qsid) _rational = !!((getStore()[_qsid]) || {}).rational } catch { _rational = false }
          const r = since == null ? { latest: LIVE2D_ACTIONS.latest(), items: [] } : LIVE2D_ACTIONS.list(since)
          if (since != null) LIVE2D_CLIENT.at = Date.now()
          sendJson(res, 200, { ok: true, latest: r.latest, items: r.items, features: live2dFeatureFlags(), rational: _rational })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: live2d actions')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/action',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return }
          const body = await readJsonBody(req)
          const n = normalizeCommand(body, live2dActionContext())
          if (!n.ok) { sendJson(res, 400, { ok: false, error: n.error }); return }
          const it = LIVE2D_ACTIONS.push(n.item, { source: 'route' })
          sendJson(res, 200, { ok: true, seq: it.seq, op: it.op })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: live2d action')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/meta',
      handler: async (req, res) => {
        try {
          if (req.method === 'POST') {
            const body = await readJsonBody(req)
            const raw = Array.isArray(body && body.params) ? body.params : []
            const clean = raw
              .filter((p) => p && typeof p.id === 'string' && p.id)
              .slice(0, 400)
              .map((p) => ({ id: p.id, min: Number(p.min), max: Number(p.max), def: Number(p.def) }))
            LIVE2D_RUNTIME_PARAMS = { at: Date.now(), params: clean }
            // P1 能力握手：新客户端在同一 POST 上报 protocolVersion / supports；旧客户端不带则视为协议 0（只能收旧 op）。
            if (body && (body.protocolVersion != null || Array.isArray(body.supports))) {
              LIVE2D_CLIENT_CAPABILITIES.at = Date.now()
              LIVE2D_CLIENT_CAPABILITIES.protocolVersion = Number.isFinite(Number(body.protocolVersion)) ? Math.max(0, Math.floor(Number(body.protocolVersion))) : 0
              LIVE2D_CLIENT_CAPABILITIES.supports = Array.isArray(body.supports) ? body.supports.filter((s) => typeof s === 'string' && s.length <= 40).slice(0, 24) : []
              const bodyModelId = String(body.modelId || '').slice(0, 120)
              LIVE2D_CLIENT_CAPABILITIES.modelId = bodyModelId
              let clientModelHash = String(body.modelHash || '').slice(0, 128)
              if (!clientModelHash && bodyModelId) {
                try {
                  const cat = exposureRigCatalog()
                  if (cat && cat.ok !== false && String(cat.modelId || '') === bodyModelId) clientModelHash = String(cat.modelHash || '').slice(0, 128)
                } catch {}
              }
              LIVE2D_CLIENT_CAPABILITIES.modelHash = clientModelHash
              LIVE2D_CLIENT.at = Date.now()
            }
            sendJson(res, 200, { ok: true, count: clean.length, protocolVersion: LIVE2D_CLIENT_CAPABILITIES.protocolVersion })
            return
          }
          const cat = live2dCatalog()
          sendJson(res, 200, { ok: true, catalog: cat.params.length, groups: cat.groups, runtime: LIVE2D_RUNTIME_PARAMS, clientCapabilities: { protocolVersion: LIVE2D_CLIENT_CAPABILITIES.protocolVersion, supports: LIVE2D_CLIENT_CAPABILITIES.supports, modelId: LIVE2D_CLIENT_CAPABILITIES.modelId, modelHash: LIVE2D_CLIENT_CAPABILITIES.modelHash, at: LIVE2D_CLIENT_CAPABILITIES.at } })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: live2d meta')
    // P1：客户端执行回执（只记录元数据，不记录曲线/正文）；重复 seq 幂等覆盖。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/ack',
      handler: async (req, res) => {
        try {
          if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'POST only' }); return }
          const body = await readJsonBody(req)
          const seq = Number(body && body.seq)
          if (!Number.isInteger(seq) || seq <= 0) { sendJson(res, 400, { ok: false, error: 'valid seq required' }); return }
          const status = ['running', 'completed', 'cancelled', 'expired', 'failed', 'acked'].includes(String(body.status || '')) ? String(body.status) : 'acked'
          const rec = { seq, status, turn: Number.isFinite(Number(body.turn)) ? Number(body.turn) : null, step: Number.isFinite(Number(body.step)) ? Number(body.step) : null, latencyMs: Number.isFinite(Number(body.latencyMs)) ? Math.max(0, Number(body.latencyMs)) : null, source: String(body.source || '').slice(0, 24), at: Date.now() }
          LIVE2D_ACKS.set(seq, rec)
          live2dMetricBump('ackStatus', String(rec.status || 'unknown').toLowerCase())
          try {
            const origin = live2dActionOrigin.get(seq)
            if (origin && origin.directorSeq != null && live2dDirector) live2dDirector.recordAction(origin.sid, { seq: origin.directorSeq, ack: rec.status })
            if (origin && ['completed', 'cancelled', 'expired', 'failed'].includes(status)) live2dActionOrigin.delete(seq)
          } catch { /* ack 元数据更新失败不影响回执 */ }
          if (rec.latencyMs != null) {
            const lat = LIVE2D_METRICS.ackLatency
            lat.count += 1; lat.sumMs += rec.latencyMs; if (rec.latencyMs > lat.maxMs) lat.maxMs = rec.latencyMs
          }
          while (LIVE2D_ACKS.size > 100) { const first = LIVE2D_ACKS.keys().next().value; LIVE2D_ACKS.delete(first) }
          sendJson(res, 200, { ok: true, seq, recorded: true, status })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: live2d ack')
    // P4 观测出口（owner-only）：只暴露连接/能力/队列/ack 元数据与功能开关，不含推理正文或曲线。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/live2d/status',
      handler: (req, res) => {
        try {
          const f = live2dFeatureFlags()
          const sseView = { subscribers: live2dEventBus.counts().subscribers, published: LIVE2D_METRICS.ssePublished, dropped: LIVE2D_METRICS.sseDropped }
          let obs = null
          let directorStates = 0
          try { if (live2dDirector && typeof live2dDirector.getAllStates === 'function') { const all = live2dDirector.getAllStates(); directorStates = all && typeof all === 'object' ? Object.keys(all).length : 0 } } catch { directorStates = 0 }
          let sidecarEnabled = false
          try { const d = (loadConfig().live2d || {}).director || {}; sidecarEnabled = d.enabled === true && String(d.mode || 'hybrid') === 'sidecar' } catch {}
          const scKeys = ['calls', 'attempts', 'timeouts', 'invalid', 'errors', 'unsupported', 'fallback', 'cancelled', 'stale', 'breakerOpen', 'ok', 'skipped', 'busy', 'cooldown', 'explicit', 'unavailable']
          let sidecarStats = null
          try {
            if (live2dSidecar && live2dSidecar.stats && typeof live2dSidecar.stats === 'object') {
              sidecarStats = {}
              for (const k of scKeys) if (Number.isFinite(Number(live2dSidecar.stats[k]))) sidecarStats[k] = Number(live2dSidecar.stats[k])
              if (live2dSidecar.stats.lastErrorCode != null) sidecarStats.lastErrorCode = String(live2dSidecar.stats.lastErrorCode).slice(0, 32)
            }
          } catch { sidecarStats = null }
          obs = buildLive2dObservability({ features: f, metrics: Object.assign({}, LIVE2D_METRICS, { sidecar: sidecarStats || LIVE2D_METRICS.sidecar }), sse: sseView })
          sendJson(res, 200, { ok: true, clientConnected: (Date.now() - LIVE2D_CLIENT.at) < 5000, clientCapabilities: LIVE2D_CLIENT_CAPABILITIES, queue: { latest: LIVE2D_ACTIONS.latest(), size: LIVE2D_ACTIONS.size() }, acks: Array.from(LIVE2D_ACKS.values()).slice(-20), features: f, metrics: LIVE2D_METRICS, sse: sseView, observability: obs, director: { enabled: f.director, shadow: f.directorShadow, mode: f.directorMode, stateCount: directorStates }, sidecar: { enabled: sidecarEnabled, stats: sidecarStats } })
        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
      },
    })), 'lysmor-companion: live2d status')
    // ---- 她的 Live2D 形象资源（同源静态；弹窗里按需加载 pixi + live2d 运行时）----
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'prefix', path: '/__lysmor-companion/live2d',
      handler: (req, res) => serveLive2dAsset(req, res),
    })), 'lysmor-companion: live2d assets')
        // ---- OpenAI 兼容代理：鱼脑 -> 本插件 -> 宿主 llm.stream() ----
    // B1 根因：鱼脑是服务端到服务端调用，手里没有浏览器 cookie；宿主 webServer 路由默认
    // auth:'required'，请求在到达插件前就被 401 拦掉（与 token 无关，桌面端也没有 token 可给）。
    // 修法：显式声明 auth:'anonymous' 放行宿主闸门，再在 handler 内做两道自证——
    //   ① 来源必须是本机回环；② 必须带 Bearer <LLM_PROXY_KEY>（与写入 llm_config.json 的 key 同源）。
    // 宿主源码不动，策略是插件自己的路由属性（WebRoute.auth）。
    const LLM_PROXY_KEY = 'dsh-host-local'
    const isLoopbackAddr = (addr) => {
      const a = String(addr || '')
      return a === '::1' || a === '::ffff:127.0.0.1' || a.startsWith('127.')
    }
    const llmCallerAllowed = (req) => {
      if (!isLoopbackAddr(req.socket && req.socket.remoteAddress)) return false
      const got = String((req.headers && req.headers.authorization) || '')
      return got === 'Bearer ' + LLM_PROXY_KEY
    }
    // 探活端点：给 ensureFishLlmApplied 判断「另一台宿主上的代理是不是还活着」，避免多宿主互改。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/llm/v1/health',
      auth: 'anonymous',
      handler: (req, res) => {
        if (!llmCallerAllowed(req)) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return }
        const llm = llmSvc()
        // multimodal 能力由本版本声明：调用方（视觉网关）据此判断「图能不能真的送到模型」。
        // 宿主重启前加载的旧版本没有这个字段，视觉网关会因此如实报错而不是收到一句「看不到图」。
        sendJson(res, 200, { ok: true, service: 'lysmor-companion', pid: process.pid, port: (req.socket && req.socket.localPort) || null, llm: Boolean(llm && typeof llm.stream === 'function'), multimodal: true })
      },
    })), 'lysmor-companion: llm proxy health')
    // P0-3：cue 投递入口（设计 §3.6.3：本机回环 + Bearer）。插件也直接读鱼脑 push_queue（兼容）。
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/cue',
      auth: 'anonymous',
      handler: async (req, res) => {
        if (!llmCallerAllowed(req)) { sendJson(res, 403, { ok: false, error: 'forbidden' }); return }
        if (req.method === 'GET') { sendJson(res, 200, { ok: true, cue: cache.cue, gate: cueGate.snapshot(), primary: primarySid() }); return }
        if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: 'method-not-allowed' }); return }
        // readJsonBody 已经返回**解析后的对象**（它内部吞掉 JSON 错误并回落 {}）：
        // 这里再 JSON.parse(String(obj)) 会得到 '[object Object]' → 永远 bad-json（活网实测踩到）。
        const body = await readJsonBody(req)
        if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length === 0) {
          sendJson(res, 400, { ok: false, error: 'bad-json' }); return
        }
        const dr = applyCueItem(body)
        sendJson(res, dr && dr.delivered ? 202 : 200, Object.assign({ ok: true, result: dr, cue: cache.cue }, dr || {}))
      },
    })), 'lysmor-companion: cue')
    webCtx.effect(() => webCtx.webServer.register(guardRoute({
      kind: 'exact', path: '/__lysmor-companion/llm/v1/chat/completions',
      auth: 'anonymous',
      handler: async (req, res) => {
        const fail = (status, msg) => {
          const body = JSON.stringify({ error: { message: String(msg), type: 'lysmor_proxy_error' } })
          res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(body)) })
          res.end(body)
        }
        if (req.method !== 'POST') { fail(405, 'method not allowed'); return }
        if (!llmCallerAllowed(req)) { fail(403, '仅允许本机回环且带 Bearer ' + LLM_PROXY_KEY + ' 的调用'); return }
        let body = null
        try { body = await readJsonBody(req) } catch (e) { fail(400, '请求体不是合法 JSON'); return }
        // P0-9 单脑边界：代理只服务非对话用途（摘要/标题/屏幕笔记/向量/其它），
        // 她的发言必须由 DSH 会话生成。dialogue 一律 403，并计入可查计数。
        const pc = classifyLlmPurpose(body && body.purpose)
        cache.llmProxy.calls += 1
        cache.llmProxy.lastAt = new Date().toISOString()
        if (!pc.ok) {
          cache.llmProxy.rejected += 1
          fail(403, '代理路由只允许非对话用途（收到 purpose=' + String(pc.purpose) + '）')
          return
        }
        cache.llmProxy.byPurpose[pc.purpose] = (cache.llmProxy.byPurpose[pc.purpose] || 0) + 1
        const llm = llmSvc()
        if (!llm || typeof llm.stream !== 'function') { fail(503, '宿主 llm 服务不可用'); return }
        const cfg = loadConfig()
        const provider = String(cfg.model.provider || '')
        const model = String(cfg.model.model || (body && body.model) || '')
        if (!provider || !model) { fail(400, '尚未在插件「配置 · 模型」中选择 DSH provider / model'); return }
        const msgs = Array.isArray(body && body.messages) ? body.messages : []
        const system = msgs.filter((m) => m && m.role === 'system').map((m) => textOfContent(m.content)).filter(Boolean).join('\n\n')
        // 宿主 Message 契约：assistant 轮必须带 id 与 source（ModelMessageSource），
        // 只给 {role,content} 会被丢弃/判无效，导致多轮历史丢失、模型无话可说返回空。
        let histSeq = 0
        let conv = []
        try {
          conv = (await Promise.all(msgs.filter((m) => m && m.role !== 'system').map(async (m) => {
            let content = await blocksOfContent(m.content)
            if (m.role !== 'assistant') return { role: 'user', content }
            // 宿主契约：生产适配器只声明文本输出，assistant 轮不得携带图片块。
            content = content.filter((b) => b.type === 'text')
            histSeq += 1
            return {
              id: String(m.id || ('lysmor-hist-' + histSeq)),
              role: 'assistant',
              content,
              source: { kind: 'model', provider, model },
            }
          }))).filter((m) => m.content.length > 0)
        } catch (e) { fail(400, '图片无法送入模型：' + String((e && e.message) || e)); return }
        if (!conv.length) { fail(400, 'messages 缺少 user 内容'); return }
        // OpenAI 规范：stream 缺省 = false，只有显式 stream:true 才回 SSE。
        // 鱼脑两处调用都显式传 True/False（standalone_webchat.py:359/403），不受影响。
        const wantStream = !!(body && body.stream === true)
        const controller = new AbortController()
        const timer = setTimeout(() => { try { controller.abort() } catch {} }, Math.max(5000, Number(cfg.model.timeoutMs || 120000)))
        // Node v22 里 IncomingMessage 的 'close' 在请求体读完即触发（实测 req.close@1ms、
        // 响应 934ms 后才完成），把它当"客户端断开"会让每个请求在 llm.stream 开始前后自 abort：
        // 适配器被中止后要么 yield finish{kind:'aborted'} 要么干净结束——代理端看起来都像
        // "正常短回复"，鱼脑因此把'满'这类 1-chunk 残句当完整回复落库。
        // 改用 ServerResponse 的 'close'：仅在响应真正提前断开（!writableEnded）时中止。
        res.on('close', () => { if (!res.writableEnded) { try { controller.abort() } catch {} } })
        const chunkLine = (text) => 'data: ' + JSON.stringify({ id: 'chatcmpl-lysmor', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) + '\n\n'
        try {
          const it = llm.stream({ provider, model, system, messages: conv, signal: controller.signal, purpose: pc.purpose })
          if (wantStream) {
            res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
            let terminal = null
            for await (const chunk of it) {
              if (controller.signal.aborted) break
              if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string' && chunk.text) res.write(chunkLine(chunk.text))
              else if (chunk && chunk.type === 'finish') { terminal = chunk; break }
            }
            if (terminal && terminal.reason && terminal.reason.kind === 'aborted') {
              // 上游流被中止（真断开/超时）：如实报错，不伪造 [DONE] 让调用方把残句当完整回复
              const msg = 'DSH 模型流被中止（aborted），未完整返回'
              try { res.write('data: ' + JSON.stringify({ error: { message: msg, type: 'lysmor_proxy_error' } }) + '\n\n'); res.end() } catch {}
            } else {
              res.write('data: [DONE]\n\n')
              res.end()
            }
          } else {
            let text = ''
            let finished = null
            for await (const chunk of it) {
              if (chunk && chunk.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
              else if (chunk && chunk.type === 'finish') { finished = chunk; break }
            }
            if (!text.trim()) {
              const why = finished && finished.reason ? (' (' + JSON.stringify(finished.reason) + ')') : ''
              fail(502, 'DSH 模型返回空内容' + why)
              return
            }
            sendJson(res, 200, { id: 'chatcmpl-lysmor', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }] })
          }
        } catch (e) {
          const msg = 'DSH 模型调用失败：' + String((e && e.message) || e)
          if (res.headersSent) { try { res.write('data: ' + JSON.stringify({ error: { message: msg } }) + '\n\n'); res.end() } catch {} }
          else fail(502, msg)
        } finally { clearTimeout(timer) }
      },
    })), 'lysmor-companion: llm proxy route')
  })

  // NOTE: S-001 skill provider registration REMOVED (session isolation, m03954) —
  // snapshot now injected via the scoped systemPrompt.section above; see README.

  // 观察面板清单（除对话页外的 Lysmor 页面）：端口来自插件配置，用户可在「配置」页签改。
  const PANEL_LABELS = [
    ['life', '生命面板'],
    ['brain', '记忆星图'],
    ['house', '大平层'],
    ['gallery', '画廊'],
    ['hub', 'Hub 聚合'],
  ]
  function panelDefs() {
    const cfg = loadConfig()
    return PANEL_LABELS.map(([id, name]) => ({ id, name, port: Number(cfg.panels && cfg.panels[id]) || 0, path: '/' }))
  }
  async function probePanels() {
    return Promise.all(panelDefs().map(async (d) => {
      if (!d.port) return { id: d.id, name: d.name, port: 0, path: d.path, up: false, error: '未配置端口' }
      try {
        const r = await fetch('http://127.0.0.1:' + d.port + d.path, { signal: AbortSignal.timeout(800) })
        return { id: d.id, name: d.name, port: d.port, path: d.path, up: true, status: r.status }
      } catch (e) {
        return { id: d.id, name: d.name, port: d.port, path: d.path, up: false, error: String(e && e.message || e).slice(0, 80) }
      }
    }))
  }

  // ---- v1 notification bridge: poll /api/push every 6s (BR-132, >=5s) + cache refresh ----
  const cursorInit = readPushCursor()
  let cursor = cursorInit.cursor
  if (cursorInit.status === 'corrupt') {
    // E-08：损坏 ≠ 首次装机。从 0 拉（待投递通常只有个位数条），并留痕，
    // 绝不像以前那样静默跳到末尾把消息丢掉。
    safeLog('warn', '[lysmor] push 游标损坏，从 0 重新拉取（at-least-once）：' + String(cursorInit.error || ''))
    cursor = 0
  }
  cache.pushCursor = () => cursor // panel 路由读取当前游标（闭包）
  let stopped = false
  let tick = 0
  let polling = false
  const refreshPollError = (stage, e) => {
    const msg = stage + ': ' + String(e?.message || e).slice(0, 200)
    const first = cache.pollError === null
    cache.pollError = msg
    if (first) safeLog('warn', 'lysmor-companion: bridge refresh failed — ' + msg)
  }
  // ---- G2：把她的主动消息真正投递进 DSH 会话 ----
  // 机制来自宿主文档（references/practices.md）：定时器起活必须 agent.followup()，它才会唤醒 agent；
  // agent 注入方法只入收件箱、不唤醒。agent 句柄在 agent/created 里收集，disposed 时清掉；
  // liveAgents 声明在上面 pre-step 钩子之前（那边还会懒注册，热重载后自愈）。
  try {
    ctx.on?.('agent/created', ({ agent }) => {
      const sid = sessionKey(agent)
      if (sid && agent && !isBranchSession(sid)) liveAgents.set(sid, agent)
    })
    ctx.on?.('agent/disposed', ({ agent }) => {
      const sid = sessionKey(agent)
      if (sid) liveAgents.delete(sid)
    })
  } catch { /* 旧宿主无这些钩子：退回「只进面板缓存」 */ }
  // E-05：插件热重载后，agent/created 不会为「已存在但未再说话」的已绑定会话重放，
  // liveAgents 里可能没有它的句柄 → 主动消息投不出去（旧实现只查 liveAgents 直接 no_live_agent）。
  // 宿主 @deepseek-ai/dsh-agent 确实提供 ctx.agents 服务（读 app.asar 内该包 lib/types/index.js：
  // super(ctx, 'agents')；get(sessionId) 以 sessionId 为键返回裸 Agent，Agent.followup 是投递入口），
  // 因此优先用 ctx.get('agents').get(sid) 补回句柄并缓存，取不到再回落事件注册表。
  // 注意：用 ctx.get（不需要 inject 声明，也不会在未注入时抛 cannot get property）。
  const resolveAgent = (sid) => {
    if (!sid) return null
    const cached = liveAgents.get(sid)
    if (cached && typeof cached.followup === 'function') return cached
    try {
      const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
      if (svc && typeof svc.get === 'function') {
        const a = svc.get(sid)
        if (a && typeof a.followup === 'function') { liveAgents.set(sid, a); return a }
      }
    } catch { /* agents 服务不可用 / 旧宿主：回落事件注册表 */ }
    return null
  }
  // ---- M1-3 插话接线：workStateFor / digestFor / sayService ----
  // 工作状态由 session/event 与 agent/assistant-stream 钩子记账；这里只读。
  function workStateFor(sid) {
    const key = String(sid || '')
    const idle = idleSessions.has(key)
    const st = workStates.get(key)
    if (st && st.toolRunning) return { workPhase: 'tool', toolRunning: true, idle }
    if (st && st.streaming && !st.toolRunning) return { workPhase: 'streaming', toolRunning: false, idle }
    return { workPhase: 'thinking', toolRunning: false, idle }
  }
  // M2-3 M-3（§3.5/§5.5-5）：T 与闸门共用 progressProjector.digest（task=goalGist；last=类别/状态，不含工具名与模型正文）。
  // 不再从 ownEvents 读 assistant 正文，也不再读 sayDigests（digest 不允许模型自述）。
  function digestFor(sid) {
    try {
      const id = String(sid || '')
      if (!id) return {}
      return progressProjector.digest(id) || {}
    } catch { return {} }
  }
  // M3-4：闸门模型分类层接线（每会话按当前配置新建 classifier，配置改后即生效；规则命中不调模型）。
  async function routeCallModel(request) {
    const r = request && typeof request === 'object' ? request : {}
    let svc = null
    try { svc = (typeof ctx.get === 'function' ? ctx.get('llm') : null) || (ctx && ctx.llm) || null } catch { svc = null }
    if (!svc || typeof svc.stream !== 'function') throw new Error('llm unavailable')
    let mcfg = {}
    try { mcfg = loadConfig().model || {} } catch { mcfg = {} }
    const provider = typeof mcfg.provider === 'string' ? mcfg.provider.trim() : ''
    const model = typeof mcfg.model === 'string' ? mcfg.model.trim() : ''
    if (!provider || !model) throw new Error('model provider/model 未配置')
    const stream = await svc.stream({
      provider,
      model,
      system: r.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: typeof r.user === 'string' ? r.user : String(r.user == null ? '' : r.user) }] }],
      signal: r.signal,
      purpose: typeof r.purpose === 'string' && r.purpose ? r.purpose : 'route',
      maxTokens: Number.isInteger(r.maxTokens) && r.maxTokens > 0 ? r.maxTokens : 20,
    })
    if (!stream) return ''
    let out = ''
    for await (const chunk of stream) {
      if (!chunk || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta') {
        const delta = chunk.text !== undefined ? chunk.text : (chunk.delta !== undefined ? chunk.delta : '')
        if (typeof delta === 'string') out += delta
      } else if (chunk.type === 'finish' || chunk.type === 'done') {
        break
      }
    }
    return out
  }
  // WP-B（§4.4/§6.1）：addressee 上下文（最近 assistant 文本 ≤200、是否在等她回答、digest.task ≤120）与 judge 构造。
  function buildAddresseeContext(sid) {
    try {
      const win = recentTalkWindowFor(sid, { excludePlugin: true }) || []
      let lastAssistant = ''
      for (let i = win.length - 1; i >= 0; i--) {
        if (win[i].role === 'assistant' && win[i].text) { lastAssistant = String(win[i].text).slice(0, 200); break }
      }
      const last = win.length ? win[win.length - 1] : null
      const awaitingReply = !!(last && last.role === 'assistant')
      let digestTask = ''
      try {
        const d = digestFor(sid)
        if (d && typeof d === 'object' && d.task) digestTask = String(d.task).slice(0, 120)
      } catch { /* ignore */ }
      return { lastAssistant, awaitingReply, digestTask }
    } catch {
      return { lastAssistant: '', awaitingReply: false, digestTask: '' }
    }
  }
  // ---- 2026-12-18 通话可见分支（v4）：DSH 本地子代理 fork 分支 ----
  // W 是唯一事实源；分支只读建议/口语稿；W seq 更新后旧分支冻结保留，下一次从 W 新拉。
  const branchStats = {
    listenerCalls: 0, listenerErrors: 0, speakerCalls: 0, speakerFallbacks: 0, talkCalls: 0,
    meetingCalls: 0, meetingErrors: 0, meetingNotes: 0,
    fastRuleCalls: 0, classifierCalls: 0, classifierErrors: 0,
    finalSpeechCalls: 0, finalSpeechFallbacks: 0, ackQueued: 0,
    lastFinalSpeechSource: null, lastFinalSpeechChars: 0, lastError: null,
  }
  const listenerBranchCache = new Map()
  const branchRegistryFilePath = path.join(STATE_DIR, 'call-branches.json')
  const meetingNotesFilePath = path.join(STATE_DIR, 'meeting-notes.jsonl')

  function branchConfig() {
    try {
      const cfg = loadConfig()
      return cfg && cfg.callBranches && typeof cfg.callBranches === 'object' ? cfg.callBranches : {}
    } catch { return {} }
  }
  function branchEnabled() { return branchConfig().enabled !== false }
  function branchModeConfigured() {
    try { return branchEnabled() && !!(branchHost && typeof branchHost.available === 'function' && branchHost.available()) } catch { return false }
  }
  function branchAvailable() {
    try { return branchModeConfigured() && !!(branchManager && branchManager.status().available) } catch { return false }
  }
  function branchModeFor(sid) {
    try {
      if (callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) return false
      const m = voiceMode.get(sid) || 'off'
      return (m === 'voice' || m === 'video') && branchAvailable()
    } catch { return false }
  }
  function branchVersionOf(agent) {
    try {
      if (branchManager && typeof branchManager.latestSeq === 'function') return branchManager.latestSeq(agent)
      const s = agent && agent.session
      if (!s) return null
      const evs = typeof s.ownEvents === 'function' ? s.ownEvents() : null
      if (evs) {
        let last = 0
        for (let i = evs.length - 1; i >= 0; i--) {
          if (evs[i] && evs[i].type === 'turn/end') { const q = Number(evs[i].seq); if (Number.isFinite(q) && q >= 0) { last = q; break } }
        }
        return last
      }
      const n = Number(s.seq)
      return Number.isFinite(n) && n >= 0 ? n : null
    } catch { return null }
  }
  function branchSpeechActive(sid) {
    try {
      if (callHub && typeof callHub.isControlSession === 'function' && callHub.isControlSession(sid)) return false
      const m = voiceMode.get(sid) || 'off'
      return (m === 'voice' || m === 'video') && branchAvailable()
    } catch { return false }
  }
  function isBranchSession(sid) {
    try { return !!(sid && branchManager && branchManager.isBranchChild(String(sid))) } catch { return false }
  }
  function callKindFor(sid) { return (voiceMode.get(sid) || 'off') === 'video' ? 'video' : 'voice' }
  function callScopeFor(sid) { return String(callSessionIds.get(sid) || ('call-' + String(sid || ''))) }
  function branchLabel(prefix) {
    try { return prefix + ' · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) } catch { return String(prefix || 'branch') }
  }

  function appendBranchRegistry(rec) {
    if (!rec || !rec.childId) return
    try {
      let data = { children: [] }
      try { const raw = JSON.parse(fs.readFileSync(branchRegistryFilePath, 'utf8')); if (raw && typeof raw === 'object') data = raw } catch { /* 新文件 */ }
      if (!Array.isArray(data.children)) data.children = []
      if (!data.children.some((x) => x && x.childId === rec.childId)) {
        data.children.push({ childId: rec.childId, role: rec.role || 'listener', parentSessionId: rec.parentSessionId || '', createdAt: rec.createdAt || Date.now() })
      }
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000
      data.children = data.children.filter((x) => x && x.childId && !(Number(x.createdAt) > 0 && Number(x.createdAt) < cutoff))
      if (data.children.length > 1000) data.children = data.children.slice(-1000)
      try { fs.mkdirSync(STATE_DIR, { recursive: true }) } catch { /* ignore */ }
      fs.writeFileSync(branchRegistryFilePath, JSON.stringify(data), 'utf8')
    } catch { /* registry 写失败不影响分支 */ }
  }
  function loadBranchRegistry() {
    if (!branchManager) return
    try {
      const raw = JSON.parse(fs.readFileSync(branchRegistryFilePath, 'utf8'))
      const list = raw && Array.isArray(raw.children) ? raw.children : []
      const cutoff = Date.now() - 7 * 24 * 3600 * 1000
      for (const item of list.slice(-1000)) {
        if (!item || typeof item.childId !== 'string' || !item.childId) continue
        if (Number(item.createdAt) > 0 && Number(item.createdAt) < cutoff) continue
        branchManager.rememberChild(item.childId, {
          role: String(item.role || 'listener'),
          parentSessionId: String(item.parentSessionId || ''),
          createdAt: Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now(),
        })
      }
    } catch { /* 无历史 registry 或损坏：当作空 */ }
  }

  function meetingSpeakerLabel(acoustic) {
    try {
      const ac = acoustic && typeof acoustic === 'object' ? acoustic : {}
      const score = typeof ac.ownerScore === 'number' && Number.isFinite(ac.ownerScore) ? ac.ownerScore : null
      const cfg = loadConfig()
      const sp = cfg && cfg.addressee && cfg.addressee.speaker ? cfg.addressee.speaker : {}
      const match = Number.isFinite(Number(sp.matchThreshold)) ? Number(sp.matchThreshold) : 0.7
      const reject = Number.isFinite(Number(sp.rejectThreshold)) ? Number(sp.rejectThreshold) : 0.45
      if (ac.wakeWord === true) return '唤醒词触发（声纹未定）'
      if (score === null) return '未知说话人（无声纹证据）'
      if (score >= match) {
        let who = ''
        try {
          const read = readSocialSnapshot(dataRoots())
          if (read && read.ok && read.snapshot) {
            const owner = resolveOwner(read.snapshot)
            const c = owner.direct_certainty
            const t = owner.text ? String(owner.text).trim() : ''
            if ((c === 'confirmed' || c === 'learned') && t && t !== '你' && t !== '对方') who = t
          }
        } catch { /* 快照不可读时用中性标签 */ }
        return (who || '当前用户') + '（声纹匹配）'
      }
      if (score <= reject) return '其他说话人（声纹不匹配）'
      return '未知说话人（声纹灰区）'
    } catch { return '未知说话人' }
  }
  let meetingNoteChain = Promise.resolve()
  const MEETING_NOTES_MAX_BYTES = 2 * 1024 * 1024
  function appendMeetingNote(entry) {
    const line = JSON.stringify(entry) + '\n'
    meetingNoteChain = meetingNoteChain.then(async () => {
      try { await fs.promises.mkdir(STATE_DIR, { recursive: true }) } catch { /* ignore */ }
      try {
        const st = await fs.promises.stat(meetingNotesFilePath)
        if (st.size + Buffer.byteLength(line, 'utf8') > MEETING_NOTES_MAX_BYTES) {
          await fs.promises.rename(meetingNotesFilePath, meetingNotesFilePath + '.1').catch(function () {})
        }
      } catch { /* 还没有日志文件 */ }
      await fs.promises.appendFile(meetingNotesFilePath, line, 'utf8')
      branchStats.meetingNotes += 1
    }).catch(function () { /* 笔记落盘失败不回滚既有记录且不阻断后续写入 */ })
  }
  async function readMeetingNotes(sid, limit) {
    const out = []
    const files = [meetingNotesFilePath + '.1', meetingNotesFilePath]
    for (const file of files) {
      let raw = ''
      try { raw = await fs.promises.readFile(file, 'utf8') } catch { continue }
      for (const line of raw.split(/\r?\n/)) {
        if (!line.trim()) continue
        try {
          const e = JSON.parse(line)
          if (!e || typeof e !== 'object') continue
          if (sid && String(e.sid) !== String(sid)) continue
          out.push({ at: e.at, sid: e.sid, speaker: e.speaker, text: e.text, note: e.note, important: e.important === true })
        } catch { /* 跳过单行损坏 */ }
      }
    }
    const n = Number.isFinite(Number(limit)) ? Math.min(200, Math.max(1, Math.round(Number(limit)))) : 50
    return out.slice(-n)
  }
  async function recordMeetingBranch(sid, text, acoustic, decision) {
    try {
      if (!branchModeFor(sid)) return
      const cfg = branchConfig()
      if (cfg.meetingMode !== true) return
      const agent = resolveAgent(sid)
      if (!agent || !branchManager) return
      const speaker = meetingSpeakerLabel(acoustic)
      const prompt = buildMeetingPrompt({
        text,
        acoustic,
        speakerLabel: speaker,
        at: new Date().toISOString(),
        callKind: callKindFor(sid),
        decisionSummary: decision ? ('target=' + decision.target + ' route=' + decision.route + ' action=' + decision.action) : '',
      })
      const r = await branchManager.request({
        role: 'meeting',
        scopeKey: callScopeFor(sid),
        parentAgent: agent,
        prompt,
        label: branchLabel('会议记录'),
        maxTokens: Number(cfg.meetingMaxTokens) || 512,
        timeoutMs: Number(cfg.meetingTimeoutMs) || 10000,
      })
      branchStats.meetingCalls += 1
      if (!r || !r.ok) {
        branchStats.meetingErrors += 1
        branchStats.lastError = String((r && r.error) || 'meeting-failed')
        return
      }
      const rec = parseMeetingRecord(r.text)
      if (!rec) {
        branchStats.meetingErrors += 1
        branchStats.lastError = 'meeting-invalid'
        return
      }
      if (!rec.record || !rec.note) return
      appendMeetingNote({ at: Date.now(), sid, speaker, text: String(text || '').slice(0, 400), note: rec.note, important: rec.important === true })
    } catch (e) {
      branchStats.meetingErrors += 1
      branchStats.lastError = String((e && e.message) || e)
    }
  }

  function applyBranchToolRestriction(agent) {
    if (!agent) return false
    try {
      if (typeof agent.restrictTools === 'function') {
        const fn = agent.restrictTools
        const id = String(agent.id || '')
        const out = fn.length >= 2 ? fn.call(agent, id, []) : fn.call(agent, [])
        return out !== false
      }
      let scopedTools = null
      try {
        if (agent.ctx && typeof agent.ctx.get === 'function') scopedTools = agent.ctx.get('tools')
        if (!scopedTools && agent.ctx && agent.ctx.tools) scopedTools = agent.ctx.tools
      } catch { scopedTools = null }
      if (!scopedTools && agent.tools && typeof agent.tools.restrict === 'function') scopedTools = agent.tools
      let restricted = false
      if (scopedTools && typeof scopedTools.restrict === 'function') {
        try { const out = scopedTools.restrict({ allow: [] }); restricted = out !== false } catch { restricted = false }
      }
      // CUA/MCP 等插件会把 per-agent 工具直接 register/include 到 agent 自身 scope 层；
      // tools.restrict 只遮蔽继承工具，遮不住同层自有注册（实测 cua_run_code 会残留，而它是能执行
      // Node 代码与控制桌面的持久 PTC 入口）。分支子会话用公开的 tools.setRoot 在该 agent scope 换一个
      // 空根：该 scope 下的工具声明与执行解析不到任何条目；父 W 仍走原根，不受影响。
      let emptyRoot = false
      if (scopedTools && typeof scopedTools.setRoot === 'function') {
        try {
          const emptyRegistry = {
            get() { return undefined },
            getAll() { return [] },
            include() { return () => {} },
          }
          const out = scopedTools.setRoot(emptyRegistry)
          emptyRoot = out !== false
        } catch { emptyRoot = false }
      }
      // 纵深防御：即使宿主/插件绕过根解析，执行管线也会在 guard 处拒绝任何工具调用。
      if (scopedTools && typeof scopedTools.guard === 'function') {
        try { scopedTools.guard(() => ({ reason: 'branch-readonly: 通话分支子会话无工具执行权限' })) } catch { /* ignore */ }
      }
      return restricted || emptyRoot || !!(scopedTools && typeof scopedTools.guard === 'function')
    } catch { return false }
  }

  function createSubagentBranchHost(ctxArg) {
    const getSub = () => { try { return typeof ctxArg.get === 'function' ? ctxArg.get('subagents') : null } catch { return null } }
    const getProvider = (name) => {
      const s = getSub()
      if (!s || typeof s.getProvider !== 'function') return null
      try { return s.getProvider(name) || null } catch { return null }
    }
    const isForkReady = (name) => {
      const prov = getProvider(name)
      return !!(prov && prov.continuable === true && prov.inheritsParentContext === true)
    }
    return {
      available() {
        const s = getSub()
        if (!s || typeof s.startActivation !== 'function' || typeof s.sendMessage !== 'function') return false
        const cfg = branchConfig()
        const name = String(cfg.provider || 'fork')
        return name === 'fork' && isForkReady(name)
      },
      latestSeq(parent) {
        try {
          const s = parent && parent.session
          return branchConversationVersion(s)
        } catch { return null }
      },
      onChildEnd(handler) {
        if (typeof ctxArg.on !== 'function') return () => {}
        let off = null
        try { off = ctxArg.on('subagent/end', (info) => { try { handler(info) } catch { /* ignore */ } }) } catch { off = null }
        return () => { try { if (typeof off === 'function') off(); else if (typeof ctxArg.off === 'function') ctxArg.off('subagent/end', handler) } catch { /* ignore */ } }
      },
      async start(req) {
        const s = getSub()
        if (!s) throw new Error('subagents-unavailable')
        const cfg = branchConfig()
        const provider = String(req.provider || cfg.provider || 'fork')
        if (provider !== 'fork' || !isForkReady(provider)) throw new Error('fork-provider-unavailable')
        const parent = req.parentAgent
        if (!parent) throw new Error('parent-agent-required')
        const prompt = [{ type: 'text', text: String(req.prompt == null ? '' : req.prompt) }]
        const agentOptions = {}
        if (Number.isFinite(req.maxTokens) && req.maxTokens > 0) agentOptions.maxTokens = req.maxTokens
        const effort = String(cfg.reasoningEffort == null ? 'off' : cfg.reasoningEffort)
        if (effort && effort !== 'inherit') agentOptions.reasoningEffort = effort
        const signal = req.signal && typeof req.signal.aborted === 'boolean' ? req.signal : new AbortController().signal
        const activation = await s.startActivation({
          provider,
          label: req.label,
          name: req.name,
          childId: req.childId,
          prompt,
          parent,
          signal,
          delivery: 'caller',
          agentOptions,
        })
        try { if (activation && activation.result && typeof activation.result.catch === 'function') activation.result.catch(() => {}) } catch { /* ignore */ }
        if (!activation || !activation.childId) throw new Error('activation-no-child')
        return { childId: activation.childId, name: activation.name, messageId: activation.messageId }
      },
      async send(req) {
        const s = getSub()
        if (!s || typeof s.sendMessage !== 'function') throw new Error('subagents-unavailable')
        if (!req.parentAgent || !req.childId) throw new Error('send-args-missing')
        const signal = req.signal && typeof req.signal.aborted === 'boolean' ? req.signal : new AbortController().signal
        return await s.sendMessage(req.parentAgent, req.childId, [{ type: 'text', text: String(req.prompt == null ? '' : req.prompt) }], { signal })
      },
      interrupt(childId) {
        try {
          const s = getSub()
          if (s && typeof s.interrupt === 'function') {
            const p = s.interrupt(childId, { kind: 'user' })
            if (p && typeof p.catch === 'function') p.catch(() => {})
          }
        } catch { /* ignore */ }
      },
    }
  }

  branchHost = createSubagentBranchHost(ctx)
  branchManager = createCallBranchManager({
    host: branchHost,
    getConfig: branchConfig,
    onRecord: (rec) => { try { appendBranchRegistry(rec) } catch { /* ignore */ } },
  })
  try { loadBranchRegistry() } catch { /* ignore */ }
  try {
    ctx.on?.('agent/created', ({ agent }) => {
      try {
        const ids = [agent && agent.id, agent && agent.session && agent.session.id, agent && agent.session && agent.session.header && agent.session.header.id].filter(Boolean).map(String)
        if (!ids.some((id) => branchManager && branchManager.isBranchChild(id))) return
        applyBranchToolRestriction(agent)
      } catch { /* ignore */ }
    })
  } catch { /* 旧宿主无 agent/created 钩子：仍由子代理 prompt/校验兜底 */ }

  function listenerCacheKey(sid, utteranceId, text) {
    return String(sid || '') + '|' + (utteranceId ? String(utteranceId) : String(text || ''))
  }
  function callHotFor(sid) {
    const key = String(sid || '')
    let s = callHotState.get(key)
    if (!s) { s = { recentSpoken: [], recentCommands: [], updatedAt: Date.now() }; callHotState.set(key, s) }
    return s
  }
  function rememberCallSpoken(sid, text, kind) {
    const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
    if (!sid || !clean) return
    const h = callHotFor(sid)
    h.recentSpoken.push({ text: clean.slice(0, 160), kind: String(kind || 'speech'), at: Date.now() })
    while (h.recentSpoken.length > 4) h.recentSpoken.shift()
    h.updatedAt = Date.now()
  }
  function rememberCallCommand(sid, text, decision) {
    const clean = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
    if (!sid || !clean) return
    const h = callHotFor(sid)
    h.recentCommands.push({ text: clean.slice(0, 120), route: decision && decision.route || '', action: decision && decision.action || '', at: Date.now() })
    while (h.recentCommands.length > 4) h.recentCommands.shift()
    h.updatedAt = Date.now()
  }
  function scheduleMeetingRecord(sid, it, decision, cfg) {
    if (!cfg || cfg.meetingMode !== true) return
    // 确认音/回声不是有效会议发言：不记录（design 要求记录覆盖非 backchannel 有效发言）。
    if (decision && (decision.route === 'backchannel' || decision.action === 'ignore')) return
    try {
      const copy = { text: it && it.text || '', acoustic: it && it.acoustic }
      setTimeout(() => { try { recordMeetingBranch(sid, copy.text, copy.acoustic, decision) } catch { /* ignore */ } }, 0)
    } catch { /* ignore */ }
  }
  async function classifyCallControl(it, ws, dg, cfg) {
    if (!cfg || cfg.classifierEnabled === false) return null
    const budget = Number.isFinite(Number(cfg.classifierBudgetMs)) ? Math.max(120, Math.min(3000, Math.floor(Number(cfg.classifierBudgetMs)))) : 800
    const ctrl = new AbortController()
    let timer = null
    try {
      const hot = callHotFor(String(it.session || ''))
      const rawP = routeCallModel({
        system: '你是通话热控制层的语义分类器，只输出一个 JSON 对象，不调用工具。',
        user: buildCallControlPrompt({
          text: it.text || '', acoustic: it.acoustic, meetingMode: cfg.meetingMode === true,
          workState: ws, digest: dg, recentSpoken: hot.recentSpoken.map((x) => x.text),
        }),
        signal: ctrl.signal,
        maxTokens: Number(cfg.classifierMaxTokens) || 96,
        purpose: 'call-control',
      })
      const timeoutP = new Promise((_, reject) => {
        timer = setTimeout(() => { try { ctrl.abort() } catch { /* ignore */ } reject(new Error('classifier-timeout')) }, budget)
      })
      try { if (timer && typeof timer.unref === 'function') timer.unref() } catch { /* ignore */ }
      const raw = await Promise.race([Promise.resolve(rawP), timeoutP])
      branchStats.classifierCalls += 1
      const minConf = Number(cfg.listenerMinConfidence)
      const decision = parseListenerDecision(raw, { minConfidence: Number.isFinite(minConf) ? minConf : 0.65 })
      if (!decision) { branchStats.classifierErrors += 1; return null }
      return decision
    } catch {
      branchStats.classifierErrors += 1
      return null
    } finally {
      if (timer !== null) { try { clearTimeout(timer) } catch { /* ignore */ } }
    }
  }
  function listenerBranchDecision(input) {
    const it = input && typeof input === 'object' ? input : {}
    const sid = String(it.session || '')
    if (!sid || !branchModeFor(sid)) return Promise.resolve(null)
    const earlyAgent = resolveAgent(sid)
    if (!earlyAgent) return Promise.resolve({ ok: false, reason: 'no-agent' })
    let seqKey = ''
    try { const sq = branchVersionOf(earlyAgent); if (typeof sq === 'number' && Number.isFinite(sq)) seqKey = String(sq) } catch { /* ignore */ }
    // addressee 判定与路由分类共用一次热控制判定；以同会话同句+同 W 版本为键。
    const key = String(sid) + '|' + String(it.text || '') + '|' + seqKey
    const now = Date.now()
    const cached = listenerBranchCache.get(key)
    if (cached && (now - cached.at) < 8000) return cached.promise
    const promise = (async () => {
      try {
        const agent = earlyAgent
        const cfg = branchConfig()
        const ws = workStateFor(sid) || {}
        const dg = digestFor(sid) || {}
        const hot = callHotFor(sid)
        let acfg = {}
        try { acfg = loadConfig().addressee || {} } catch { acfg = {} }
        const fast = fastCallDecision({
          text: it.text || '', acoustic: it.acoustic, wakeWords: acfg.wakeWords,
          meetingMode: cfg.meetingMode === true, workState: ws, digest: dg,
          rejectThreshold: acfg.speaker && acfg.speaker.rejectThreshold,
        })
        if (fast) {
          branchStats.fastRuleCalls += 1
          scheduleMeetingRecord(sid, it, fast, cfg)
          rememberCallCommand(sid, it.text || '', fast)
          return { ok: true, decision: fast, branch: null, reused: false, fast: true, source: 'rule' }
        }
        const modelDecision = await classifyCallControl(Object.assign({}, it, { session: sid }), ws, dg, cfg)
        if (modelDecision) {
          scheduleMeetingRecord(sid, it, modelDecision, cfg)
          rememberCallCommand(sid, it.text || '', modelDecision)
          return { ok: true, decision: modelDecision, branch: null, reused: false, fast: false, source: 'classifier' }
        }
        const prompt = buildListenerPrompt({
          text: it.text || '',
          acoustic: it.acoustic,
          workState: ws,
          digest: dg,
          callKind: callKindFor(sid),
          meetingMode: cfg.meetingMode === true,
          recentSpoken: hot.recentSpoken.map((x) => x.text),
        })
        const r = await branchManager.request({
          role: 'listener',
          scopeKey: callScopeFor(sid),
          parentAgent: agent,
          prompt,
          label: branchLabel('通话导演'),
          maxTokens: Number(cfg.listenerMaxTokens) || 512,
          timeoutMs: Number(cfg.listenerTimeoutMs) || 12000,
        })
        branchStats.listenerCalls += 1
        if (!r || !r.ok) {
          branchStats.listenerErrors += 1
          branchStats.lastError = String((r && r.error) || 'listener-failed')
          return { ok: false, reason: (r && r.error) || 'listener-failed' }
        }
        const minConf = Number(cfg.listenerMinConfidence)
        const decision = parseListenerDecision(r.text, { minConfidence: Number.isFinite(minConf) ? minConf : 0.65 })
        if (!decision) {
          branchStats.listenerErrors += 1
          branchStats.lastError = 'listener-invalid'
          return { ok: false, reason: 'listener-invalid' }
        }
        scheduleMeetingRecord(sid, it, decision, cfg)
        rememberCallCommand(sid, it.text || '', decision)
        return { ok: true, decision, branch: r.branch, reused: r.reused === true, fast: false, source: 'branch' }
      } catch (e) {
        branchStats.listenerErrors += 1
        branchStats.lastError = String((e && e.message) || e)
        return { ok: false, reason: 'listener-error' }
      }
    })()
    listenerBranchCache.set(key, { promise, at: now })
    const forget = () => { try { const c = listenerBranchCache.get(key); if (c && c.promise === promise) listenerBranchCache.delete(key) } catch { /* ignore */ } }
    const cleanup = () => {
      try {
        const t = setTimeout(forget, 10000)
        if (t && typeof t.unref === 'function') t.unref()
      } catch { /* ignore */ }
    }
    promise.then((res) => { if (res && res.ok === true) cleanup(); else forget() }, forget)
    return promise
  }

  const addresseeJudgeBranch = createAddresseeJudge({
    config: () => { try { return loadConfig().addressee } catch { return undefined } },
    semanticJudge: async (q) => {
      try {
        const sid = String((q && q.session) || '')
        const res = await listenerBranchDecision({
          session: sid,
          text: q && q.text,
          acoustic: q && q.acoustic,
          utteranceId: q && q.utteranceId,
          context: q && q.context,
        })
        if (!res || !res.ok || !res.decision) return { target: 'other', confidence: 1 }
        const d = res.decision
        if (!d.respond || d.action === 'ignore') return { target: 'other', confidence: d.confidence }
        return { target: 'her', confidence: d.confidence }
      } catch { return { target: 'other', confidence: 1 } }
    },
  })

  function callSpeechKey(sid, turn, text) {
    const t = turn == null ? ('na:' + String(text == null ? '' : text).slice(0, 48)) : String(turn)
    return String(sid || '') + '|' + t
  }
  function callFinalWasDispatched(sid, turn) {
    const now = Date.now()
    const prefix = String(sid || '') + '|' + (turn == null ? 'na:' : (String(turn) + ''))
    for (const [k, at] of [...callFinalDispatched]) {
      if (now - (at || 0) > 120000) { callFinalDispatched.delete(k); continue }
      if (turn != null && k === prefix) return true
      if (turn == null && k.startsWith(prefix)) return true
    }
    return false
  }
  function dispatchCallFinalSpeech(sid, turn, finalText, vArg, source) {
    if (!sid || !branchSpeechActive(sid)) return false
    let v = vArg || null
    if (!v) { try { v = speechGate(sid) } catch { v = null } }
    if (!v) return false
    const text = String(finalText == null ? '' : finalText)
    if (!text.trim()) return false
    const key = callSpeechKey(sid, turn, text)
    if (callFinalDispatched.has(key) && Date.now() - (callFinalDispatched.get(key) || 0) < 120000) return false
    let cfg = {}
    try { cfg = branchConfig() } catch { cfg = {} }
    const maxChars = Number.isFinite(Number(cfg.speechMaxChars)) ? Math.max(24, Math.min(400, Math.floor(Number(cfg.speechMaxChars)))) : 96
    const t0 = Date.now()
    let rendered
    try { rendered = renderCallSpeech(text, { maxChars }) } catch { rendered = { speakable: CALL_SPEECH_FALLBACK, source: 'fallback', fallback: true, speakableChars: CALL_SPEECH_FALLBACK.length } }
    const spoke = enqueueTurnFinalText(sid, v, turn, rendered.speakable)
    if (!spoke) return false
    callFinalDispatched.set(key, Date.now())
    while (callFinalDispatched.size > 256) callFinalDispatched.delete(callFinalDispatched.keys().next().value)
    branchStats.finalSpeechCalls += 1
    if (rendered.fallback) branchStats.finalSpeechFallbacks += 1
    branchStats.lastFinalSpeechSource = String(rendered.source || 'extractive')
    branchStats.lastFinalSpeechChars = Number(rendered.speakableChars) || Array.from(rendered.speakable).length
    rememberCallSpoken(sid, rendered.speakable, 'final')
    try {
      metricsRecord('call.final.render', Math.max(0, Date.now() - t0), {
        source: String(rendered.source || 'extractive'), fallback: rendered.fallback === true,
        chars: branchStats.lastFinalSpeechChars, stage: String(source || 'turn-stopping').slice(0, 40),
      })
    } catch { /* ignore */ }
    return true
  }
  function ensureCallFinalSpeech(sid, turn, session, kind) {
    if (!sid || !branchSpeechActive(sid)) return
    let speechMode = 'local'
    try { speechMode = String(branchConfig().speechMode || 'local') } catch { speechMode = 'local' }
    if (speechMode === 'branch') { try { scheduleSpeakerBranch(sid, turn, session) } catch { /* ignore */ } ; return }
    if (callFinalWasDispatched(sid, turn)) return
    let last = ''
    try {
      const events = session && typeof session.ownEvents === 'function' ? [...session.ownEvents()] : []
      for (const ev of events) {
        if (!ev || ev.type !== 'assistant/message' || !ev.data) continue
        if (turn != null && Number.isFinite(Number(ev.data.turn)) && Number(ev.data.turn) !== Number(turn)) continue
        const t = messageTextOf(ev.data.message || ev.data)
        if (t && String(t).trim()) last = String(t)
      }
    } catch { last = '' }
    if (!last.trim()) return
    let v = null
    try { v = speechGate(sid) } catch { v = null }
    if (!v) return
    try { dispatchCallFinalSpeech(sid, turn, last, v, 'turn-end') } catch { /* ignore */ }
  }
  function queueCallAck(sid, out, body, startedAt) {
    if (!sid || !out || out.ignored === true || !branchSpeechActive(sid)) return false
    const routeInfo = out.route && typeof out.route === 'object' ? out.route : {}
    const route = String(routeInfo.route || '')
    if (route !== 'work' && route !== 'newtask' && route !== 'note' && route !== 'stop') return false
    const adm = out.admission && typeof out.admission === 'object' ? out.admission : {}
    if (adm.result === 'duplicate' || adm.result === 'expired' || adm.result === 'failed') return false
    const delivered = adm.result === 'steered' || adm.result === 'queued' || adm.result === 'started'
    const speechOnly = route === 'stop' && adm.why === 'stop-speaking-only'
    if (!delivered && !speechOnly) return false
    const uid = String((body && body.utteranceId) || out.utteranceId || '')
    if (!uid) return false
    const key = String(sid) + '|' + uid
    if (callAckSent.has(key)) return false
    callAckSent.set(key, Date.now())
    while (callAckSent.size > 256) callAckSent.delete(callAckSent.keys().next().value)
    let text = '好，我看一下。'
    if (route === 'stop') text = speechOnly ? '好，停了。' : '好，我先让它停下。'
    else if (route === 'note') text = '好，我记下了。'
    else if (route === 'newtask') text = '好，我这就去办。'
    speakSeq += 1
    const seq = speakSeq
    queueSpeak(sid, { id: 'sp-' + seq, seq, text, kind: 'ack', lane: 'work', phase: 'ack', utteranceId: uid, at: Date.now() })
    branchStats.ackQueued += 1
    rememberCallSpoken(sid, text, 'ack')
    try { metricsRecord('call.ack.queue', Math.max(0, Date.now() - (Number(startedAt) || Date.now())), { route }) } catch { /* ignore */ }
    return true
  }

  function speakerFallbackEnabled() { try { return branchConfig().fallbackSpeech !== false } catch { return true } }
  async function speakViaSpeakerBranch(sid, turn, pending) {
    let v = null
    try { v = speechGate(sid) || (pending && pending.v) } catch { v = pending && pending.v }
    if (!v || !branchSpeechActive(sid)) return
    const agent = resolveAgent(sid)
    if (!agent || !branchManager) {
      branchStats.speakerFallbacks += 1
      if (speakerFallbackEnabled()) { try { enqueueTurnFinalText(sid, v, turn, FALLBACK_SPEECH_TEXT) } catch { /* ignore */ } }
      return
    }
    try {
      const cfg = branchConfig()
      const startSeq = branchVersionOf(agent)
      const digest = digestFor(sid) || {}
      const prompt = buildSpeakerPrompt({
        finalText: pending && pending.finalText || '',
        turn,
        callKind: callKindFor(sid),
        digestTask: digest.task || '',
        userText: pending && pending.userText || '',
        recentSpoken: [],
      })
      const r = await branchManager.request({
        role: 'speaker',
        scopeKey: 'speaker:' + String(turn == null ? 'na' : turn),
        parentAgent: agent,
        prompt,
        label: branchLabel('语音表达'),
        maxTokens: Number(cfg.speakerMaxTokens) || 512,
        timeoutMs: Number(cfg.speakerTimeoutMs) || 15000,
      })
      branchStats.speakerCalls += 1
      if (!r || !r.ok) {
        branchStats.lastError = String((r && r.error) || 'speaker-failed')
        branchStats.speakerFallbacks += 1
        if (speakerFallbackEnabled() && branchSpeechActive(sid)) { try { enqueueTurnFinalText(sid, v, turn, FALLBACK_SPEECH_TEXT) } catch { /* ignore */ } }
        return
      }
      const plan = parseSpeechPlan(r.text)
      if (!plan) {
        branchStats.lastError = 'speaker-invalid'
        branchStats.speakerFallbacks += 1
        if (speakerFallbackEnabled() && branchSpeechActive(sid)) { try { enqueueTurnFinalText(sid, v, turn, FALLBACK_SPEECH_TEXT) } catch { /* ignore */ } }
        return
      }
      if (!plan.speak || !String(plan.text || '').trim()) return
      if (!branchSpeechActive(sid)) return
      const nowSeq = branchVersionOf(agent)
      if (Number.isFinite(startSeq) && Number.isFinite(nowSeq) && nowSeq !== startSeq) return
      if (r.branch && Number.isFinite(startSeq) && r.branch.baseSeq !== startSeq) return
      enqueueTurnFinalText(sid, v, turn, plan.text)
    } catch (e) {
      branchStats.lastError = String((e && e.message) || e)
      branchStats.speakerFallbacks += 1
      if (speakerFallbackEnabled() && branchSpeechActive(sid)) { try { enqueueTurnFinalText(sid, v, turn, FALLBACK_SPEECH_TEXT) } catch { /* ignore */ } }
    }
  }
  function scheduleSpeakerBranch(sid, turn, sessionArg) {
    try {
      const key = String(sid) + '|' + String(turn == null ? 'na' : turn)
      let pending = pendingSpeakerFinals.get(key)
      if (pending) pendingSpeakerFinals.delete(key)
      else {
        for (const [k, val] of pendingSpeakerFinals) {
          if (!val || val.sid !== sid) continue
          if (turn == null || val.turn == null || String(val.turn) === String(turn)) { pending = val; pendingSpeakerFinals.delete(k); break }
        }
      }
      if (!pending) return
      setTimeout(() => { try { speakViaSpeakerBranch(sid, turn, pending) } catch { /* ignore */ } }, 0)
    } catch { /* ignore */ }
  }

  async function talkBranchReply(sid, text) {
    try {
      if (!branchModeFor(sid)) return { ok: false, reason: 'branch-unavailable' }
      const agent = resolveAgent(sid)
      if (!agent || !branchManager) return { ok: false, reason: 'no-agent' }
      const cfg = branchConfig()
      let recent = []
      try {
        const win = recentTalkWindowFor(sid, { excludePlugin: true }) || []
        recent = win.slice(-4).map((x) => String((x && x.text) || '')).filter(Boolean)
      } catch { recent = [] }
      const prompt = buildTalkPrompt({
        text,
        callKind: callKindFor(sid),
        digestTask: (digestFor(sid) || {}).task || '',
        recentTalk: recent,
      })
      const r = await branchManager.request({
        role: 'talk',
        scopeKey: callScopeFor(sid),
        parentAgent: agent,
        prompt,
        label: branchLabel('通话闲聊'),
        maxTokens: Number(cfg.talkMaxTokens) || 512,
        timeoutMs: Number(cfg.talkTimeoutMs) || 12000,
      })
      branchStats.talkCalls += 1
      if (!r || !r.ok) {
        branchStats.lastError = String((r && r.error) || 'talk-failed')
        return { ok: false, reason: (r && r.error) || 'talk-failed' }
      }
      const txt = parseTalkText(r.text)
      if (!txt) return { ok: false, reason: 'empty' }
      return { ok: true, text: txt, latencyMs: 0, branchId: r.branch && r.branch.childId }
    } catch { return { ok: false, reason: 'talk-error' } }
  }

  function callBranchesStatus(sid) {
    try {
      const cfg = branchConfig()
      const st = branchManager ? branchManager.status() : { available: false, active: 0, frozen: 0, pending: 0, total: 0 }
      const list = branchManager ? branchManager.list() : []
      const mine = sid ? list.filter((x) => x.parentSessionId === sid) : []
      return {
        enabled: cfg.enabled !== false,
        available: !!st.available,
        provider: String(cfg.provider || 'fork'),
        speechMode: String(cfg.speechMode || 'local'),
        classifierEnabled: cfg.classifierEnabled !== false,
        mode: sid && branchSpeechActive(sid) ? 'active' : 'inactive',
        active: st.active,
        frozen: st.frozen,
        pending: st.pending,
        total: st.total,
        mine: mine.slice(-20).map((x) => ({ role: x.role, childId: x.childId, label: x.label, baseSeq: x.baseSeq, state: x.state, requests: x.requests })),
        stats: Object.assign({}, branchStats),
        meetingMode: cfg.meetingMode === true,
        meetingNotes: branchStats.meetingNotes,
        reasoningEffort: String(cfg.reasoningEffort || 'off'),
      }
    } catch { return { enabled: false, available: false } }
  }

  const addresseeJudgeRaw = createAddresseeJudge({
    callModel: (req) => routeCallModel(Object.assign({}, req, { purpose: 'addressee' })),
    config: () => { try { return loadConfig().addressee } catch { return undefined } },
  })
  const addresseeJudge = async (q) => {
    const text = q && typeof q.text === 'string' ? q.text : ''
    const acoustic = q && q.acoustic
    const sid = String((q && q.session) || '')
    const context = buildAddresseeContext(sid)
    try {
      if (sid && branchModeFor(sid) && branchAvailable()) {
        return await addresseeJudgeBranch({ text, acoustic, session: sid, utteranceId: q && q.utteranceId, context })
      }
    } catch { /* 分支判定异常退回旧路径（非分支模式） */ }
    return await addresseeJudgeRaw({ text, acoustic, context })
  }
  const routeClassifier = {
    async classify(input) {
      const inp = input && typeof input === 'object' ? input : {}
      const sid = String(inp.session || '')
      if (sid && branchModeFor(sid) && branchAvailable()) {
        const res = await listenerBranchDecision({
          session: sid,
          text: inp.text,
          acoustic: inp.acoustic,
          utteranceId: inp.utteranceId,
          digest: inp.digest,
          workState: { workPhase: inp.workPhase, toolRunning: inp.toolRunning },
        })
        if (res && res.ok && res.decision) {
          const d = res.decision
          let route = 'backchannel'
          let noCancel = false
          if (!d.respond || d.action === 'ignore' || d.route === 'backchannel') route = 'backchannel'
          else if (d.action === 'yield') { route = 'stop'; noCancel = true }
          else if (d.action === 'cancel') route = 'stop'
          else if (d.action === 'note' || d.action === 'inject') route = 'note'
          else if (d.action === 'respond_talk' || d.route === 'talk') route = 'talk'
          else if (d.action === 'steer_work') route = d.route === 'newtask' ? 'newtask' : 'work'
          else if (d.route === 'note') route = 'note'
          else if (d.route === 'newtask') route = 'newtask'
          else if (d.route === 'work') route = 'work'
          let level
          if (route === 'work') level = (inp.workPhase === 'streaming' && inp.toolRunning === false) ? 'L2' : 'L1'
          else if (route === 'stop') level = 'L3'
          const out = { route, confidence: d.confidence, source: res.source === 'rule' ? 'rule' : 'model', why: res.fast === true ? '热控制规则' : (res.source === 'classifier' ? '热控制分类器' : '通话分支'), latencyMs: 0, level, extendedRoutes: true }
          if (noCancel) out.noCancel = true
          return out
        }
        // 分支不可用/超时/非法：不把语义灰区默认成 work/steer，也不注入 W；保持静默。
        return { route: 'backchannel', confidence: 0, source: 'default', why: '分支不可用', latencyMs: 0, extendedRoutes: true }
      }
      let g = {}
      try { g = loadConfig().gate || {} } catch { g = {} }
      const rawBudget = Number(g.modelBudgetMs)
      const budgetMs = Number.isFinite(rawBudget) ? Math.min(2000, Math.max(10, Math.round(rawBudget))) : 250
      const rawMin = Number(g.minConfidence)
      const minConfidence = Number.isFinite(rawMin) && rawMin >= 0 && rawMin <= 1 ? rawMin : 0.6
      const defaultRoute = ['work', 'talk', 'note', 'newtask'].indexOf(g.defaultRoute) >= 0 ? g.defaultRoute : 'work'
      const classifier = createClassifier({ callModel: routeCallModel, budgetMs, minConfidence, defaultRoute })
      return await classifier.classify(input)
    },
  }
  sayService = createSayService({
    getAgent: (sid) => resolveAgent(sid),
    digestFor,
    workStateFor,
    publish: (fields) => eventBus.publish(fields),
    measure: metricsMeasure,
    classifier: routeClassifier,
    addresseeJudge,
    branchMode: (sid) => { try { return branchModeFor(sid) } catch { return false } },
    // WP-C H1：只有 addressee 判定未忽略且非 stale/迟到才预取 W 上下文（ignored 零预取/零召回）。
    onAccepted: (sid, text) => { try { prefetchContext(sid, text) } catch { /* 静默 */ } },
    modelEnabled: () => { try { return (loadConfig().gate || {}).modelEnabled !== false } catch { return true } },
    // M6-1 X3：每会话重排窗口，config gate.reorderWindowMs 可覆盖（默认 300ms；非法值回落默认）。
    reorderWindowMs: () => {
      try {
        const g = (loadConfig() || {}).gate || {}
        return g.reorderWindowMs
      } catch { return undefined }
    },
  })
  // M6-1 L-3：插件卸载/热重载路径清理 sayService 的 pending 定时器并让未决回执收口 E_DISPOSED。
  const ownSayService = sayService
  try {
    ctx.effect(() => () => {
      try { if (ownSayService && typeof ownSayService.dispose === 'function') ownSayService.dispose() } catch { /* ignore */ }
      try { if (branchManager && typeof branchManager.dispose === 'function') branchManager.dispose() } catch { /* ignore */ }
    }, 'lysmor-companion: say service')
  } catch { /* 老宿主无 effect：默认定时器已 unref，随进程退出 */ }
  // storeOverride 仅供测试注入（默认走真实 store 文件，行为不变）。
  const deliverToSessions = (item, storeOverride) => {
    const text = String((item && item.text) || '').trim()
    if (!text) return { delivered: 0, reason: 'empty' }
    let store = {}
    try { store = storeOverride || getStore() } catch { store = storeOverride || {} }
    // 只考虑「已绑定 + 非理智 + 有活句柄」的会话；再从中挑最近活跃的一个。
    const targets = Object.keys(store).filter((sid) => sid !== PRIMARY_KEY && store[sid] && store[sid].bound && !store[sid].rational && isActiveSession(sid, store)).filter((sid) => store[sid].control !== true)
    const candidates = targets.filter((sid) => {
      const a = resolveAgent(sid)
      return a && typeof a.followup === 'function'
    })
    if (!candidates.length) {
      // 有绑定但没有活句柄：这不是「静默成功」，要留痕（否则「她发了没人收到」查不出来）
      safeLog('warn', '[她的主动消息] 无可用会话句柄（bound=' + targets.length + '），本条只进面板缓存')
      return { delivered: 0, targets: targets.length, reason: 'no_live_agent' }
    }
    candidates.sort((x, y) => (lastActive.get(y) || 0) - (lastActive.get(x) || 0))
    const sid = candidates[0]
    const rid = (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function')
      ? globalThis.crypto.randomUUID()
      : ('lysmor-push-' + Date.now())
    try {
      resolveAgent(sid).followup({
        id: rid,
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'plugin:dsh-lysmor-companion' },
      })
      safeLog('info', '[她的主动消息→会话] ' + sid + ' :: ' + text.slice(0, 40) + '（候选 ' + candidates.length + '/' + targets.length + '）')
      return { delivered: 1, session: sid, targets: targets.length, candidates: candidates.length }
    } catch (e) {
      // G15：投递失败必须可见
      cache.deliverError = 'deliver: ' + String((e && e.message) || e).slice(0, 200)
      safeLog('warn', 'lysmor-companion: 主动消息投递失败 — ' + cache.deliverError)
      return { delivered: 0, targets: targets.length, reason: 'followup_failed' }
    }
  }
  // P0-3：一条推送要么是 cue（结构化，正文由 DSH 生成），要么是 legacy 文本（兼容期直投并计数）。
  function applyCueItem(item, opts = {}) {
    if (!item || typeof item !== 'object') return { delivered: 0, reason: 'bad-item' }
    const now = Number.isFinite(opts.now) ? opts.now : Date.now()
    if (!isCueItem(item)) {
      // legacy：旧鱼脑只用自有 prompt 写 text。兼容期照投，但计数；迁移完成后移除。
      cache.cue.legacy += 1
      const text = String(item.text || '').trim()
      if (!text) return { delivered: 0, reason: 'empty' }
      cache.push.unshift({ seq: item.seq, ts: item.ts, text, legacy: true })
      if (cache.push.length > 20) cache.push.length = 20
      return deliverToSessions({ text })
    }
    cache.cue.received += 1
    const norm = normalizeCue(item, now)
    if (!norm.ok) {
      cache.cue.invalid += 1
      cache.cue.lastReason = norm.code
      safeLog('warn', '[cue] 非法 cue 丢弃：' + norm.code)
      return { delivered: 0, reason: norm.code }
    }
    const cue = norm.cue
    if (cueGate.hasFired(cue.id)) {
      cache.cue.duplicate += 1
      cache.cue.lastReason = 'duplicate-id'
      safeLog('info', '[cue] 同 id 已触发过，不再重复：' + cue.id)
      return { delivered: 0, reason: 'duplicate-id' }
    }
    const psid = primarySid()
    // 审计中-2：没认领 primary 时不存在「该由谁收」的答案。以前会按 lastActive 挑一个 bound 会话，
    // 于是 gate 用 cue.sid 判让位、投递却落到另一个会话。design §3.6 只允许 primary 收 → 直接拒绝并留 reason。
    if (!psid && !cue.sid) {
      cache.cue.invalid += 1
      cache.cue.lastReason = 'no-primary'
      safeLog('info', '[cue] 未认领 primary，拒绝投递：' + cue.id)
      return { delivered: 0, reason: 'no-primary' }
    }
    if (cue.sid && psid && cue.sid !== psid) {
      cache.cue.invalid += 1
      cache.cue.lastReason = 'not-primary'
      safeLog('info', '[cue] 目标会话不是 primary，丢弃：' + cue.sid)
      return { delivered: 0, reason: 'not-primary' }
    }
    const sid = cue.sid || psid || ''
    const gate = cueGate.check(cue, {
      now,
      turnActive: sid ? isTurnActive(sid) : false,
      lastUserAt: sid ? (lastUserAt.get(sid) || 0) : 0,
      callActive: sid ? isCallActive(sid) : false,
    })
    if (!gate.ok) {
      const d = String(gate.defer)
      if (cache.cue.deferred[d] !== undefined) cache.cue.deferred[d] += 1
      cache.cue.lastReason = gate.reason
      if (d === 'yield') queuePendingCue(cue)
      safeLog('info', '[cue] 延后（' + gate.reason + '，' + cue.kind + '）')
      return { delivered: 0, reason: gate.reason }
    }
    const prompt = cuePrompt(cue)
    const dr = deliverToSessions({ text: prompt })
    if (dr && dr.delivered) {
      cueGate.markFired(cue, now)
      proactivePending.set(dr.session, { at: now, cueId: cue.id, kind: cue.kind })
      cache.cue.fired += 1
      cache.cue.lastAt = new Date(now).toISOString()
      cache.cue.lastReason = null
      cache.cue.lastKind = cue.kind
      cache.cue.lastSid = dr.session
      cache.push.unshift({ seq: item.seq, ts: item.ts, text: prompt, cue: { id: cue.id, kind: cue.kind, facts: cue.facts } })
      if (cache.push.length > 20) cache.push.length = 20
    } else {
      cache.cue.lastReason = (dr && dr.reason) || 'deliver-failed'
    }
    return dr
  }

  // 待发队列：同 id 只留一条（幂等），超过 PENDING_MAX 丢最旧的。可见性靠 GET /cue 的 cue.pending。
  function queuePendingCue(cue) {
    if (!cue || !cue.id) return
    if (pendingCues.some((p) => p.cue.id === cue.id)) return
    pendingCues.push({ cue, queuedAt: Date.now() })
    while (pendingCues.length > PENDING_MAX) pendingCues.shift()
    cache.cue.pending = pendingCues.length
  }

  function flushPendingCues() {
    if (!pendingCues.length) { cache.cue.pending = 0; return 0 }
    const now = Date.now()
    const keep = []
    let delivered = 0
    for (const p of pendingCues) {
      if (now - p.queuedAt > PENDING_MAX_AGE_MS) continue
      if (now - p.cue.atMs > p.cue.ttl * 1000) { cache.cue.deferred.ttl += 1; continue }
      const psid = primarySid()
      const sid = p.cue.sid || psid || ''
      const gate = cueGate.check(p.cue, {
        now,
        turnActive: sid ? isTurnActive(sid) : false,
        lastUserAt: sid ? (lastUserAt.get(sid) || 0) : 0,
        callActive: sid ? isCallActive(sid) : false,
      })
      if (!gate.ok) {
        if (gate.defer === 'yield') keep.push(p)
        else if (cache.cue.deferred[String(gate.defer)] !== undefined) cache.cue.deferred[String(gate.defer)] += 1
        continue
      }
      const prompt = cuePrompt(p.cue)
      const dr = deliverToSessions({ text: prompt })
      if (dr && dr.delivered) {
        cueGate.markFired(p.cue, now)
        proactivePending.set(dr.session, { at: now, cueId: p.cue.id, kind: p.cue.kind })
        cache.cue.fired += 1
        cache.cue.lastAt = new Date(now).toISOString()
        cache.cue.lastReason = null
        cache.cue.lastKind = p.cue.kind
        cache.cue.lastSid = dr.session
        cache.push.unshift({ ts: new Date(now).toISOString(), text: prompt, cue: { id: p.cue.id, kind: p.cue.kind, facts: p.cue.facts }, deferred: true })
        if (cache.push.length > 20) cache.push.length = 20
        delivered += 1
      } else {
        keep.push(p)
      }
    }
    pendingCues.length = 0
    for (const p of keep) pendingCues.push(p)
    cache.cue.pending = pendingCues.length
    return delivered
  }

  const timer = setInterval(async () => {
    if (stopped || polling) return
    polling = true
    try {
      const b = await withBase()
      const token = await tokenOf()
      if (cursor === null) {
        // P7: 初始化不回放历史（防装机后通知洪水）
        const r = await pushSince(b, token, 0)
        cursor = Number(r.last) || 0
        savePushCursor(cursor)
      } else {
        const r = await pushSince(b, token, cursor)
        let advanced = false
        for (const item of Array.isArray(r.items) ? r.items : []) {
          if (Number(item.seq) > cursor) { cursor = Number(item.seq); advanced = true }
          const dr = applyCueItem(item)
          if (dr && dr.delivered) {
            cache.deliverError = null
          } else if (dr) {
            // 未投递不是「成功」：留一条可查的痕迹（无句柄/空文本/失败各有 reason）
            safeLog('info', '[她的主动消息] 未进会话：' + String(dr.reason || 'unknown') +
              '（bound=' + String(dr.targets ?? 0) + '）')
          }
        }
        // 只在真的消费了新消息时推进并落盘：失败或空批次不推进（at-least-once）
        if (advanced) savePushCursor(cursor)
        // 通话结束 / 用户停止发言之后不必等下一轮：每个 tick 都试一次待发队列。
        if (pendingCues.length) flushPendingCues()
      }
    } catch (e) {
      // 轮询失败不推进游标（at-least-once），下轮重拉。
      // 静默吞掉会让面板只能显示「红」而说不出原因（本轮 dsh web 实测踩到），故留痕给 panel 路由。
      refreshPollError('push', e)
    } finally {
      polling = false
    }
    // 缓存刷新（每 2 个 tick ≈ 12s）：供 scoped section 同步渲染（≤12s 新鲜度）
    if (tick % 2 === 1) {
      try {
        const b = await withBase()
        const token = await tokenOf()
        cache.health = await healthCheck(b, token).catch((e) => { refreshPollError('health', e); return cache.health })
        try { await runHandshake({ auto: true }) } catch { /* 握手失败保留上次协议状态，下次轮询重试 */ }
        cache.today = await todaySummary(b, token).catch((e) => { refreshPollError('today', e); return cache.today })
        cache.pollOkAt = new Date().toISOString()
        if (cache.health) cache.pollError = null
      } catch (e) { refreshPollError('refresh', e) /* keep last known */ }
      // 生命（8005 真实端点）/ 记忆（livingmemory.db）与桥无关，单独兜底：
      // 同步渲染路径只能读文件或上次缓存，这里把端点值预热进 cache，失败则保留旧值（注入侧再降级为如实说明）。
      try {
        const cfg = loadConfig()
        const roots = dataRoots()
        cache.life = await fetchLifeState({ port: (cfg.panels && cfg.panels.life) || 8005, timeoutMs: 1500 })
        cache.memory = readMemoryContext({ limit: 5, ...roots })
      } catch (e) { refreshPollError('localread', e) }
    }
    tick++
  // E-15：轮询间隔改为读配置（以前硬编码 6000，用户调 proactive.pollMs 完全无效）。
  // 夹 2000..60000：太小会刷本机请求，太大推送不及时。
  }, Math.min(60000, Math.max(2000, Number((() => { try { return loadConfig().proactive.pollMs } catch { return 6000 } })()) || 6000)))
  ctx.effect(() => () => { stopped = true; clearInterval(timer) }, 'lysmor-companion: push polling loop')

  // M2-3：每 1s 对活跃会话发 work/progress（≥1s 节流在 projector.tick 内）。单个共享定时器 + unref；
  // dispose 时清理，进程退出不阻塞；绝不按会话建定时器。
  // M3-4：静默 nudge（§5.5；默认关闭 → 永不触发；只入朗读队列，不进对话/记忆）。
  const lastNudge = new Map()
  let nudgeTimeout = null
  function scheduleNudgeCheck(delayMs) {
    if (nudgeTimeout) return
    const ms = Math.max(20, Math.min(60000, Math.round(Number(delayMs) || 0)))
    try {
      nudgeTimeout = setTimeout(() => {
        nudgeTimeout = null
        try { checkProgressNudges() } catch { /* ignore */ }
      }, ms)
      if (nudgeTimeout && typeof nudgeTimeout.unref === 'function') nudgeTimeout.unref()
    } catch { nudgeTimeout = null }
  }
  function checkProgressNudges(nowArg) {
    try {
      let pcfg = {}
      try { pcfg = loadConfig().progress || {} } catch { pcfg = {} }
      if (pcfg.nudgeEnabled !== true) return
      const afterRaw = Number(pcfg.nudgeAfterMs)
      const everyRaw = Number(pcfg.nudgeEveryMs)
      const afterMs = Number.isFinite(afterRaw) && afterRaw >= 0 ? afterRaw : 20000
      const everyMs = Number.isFinite(everyRaw) && everyRaw >= 0 ? everyRaw : 30000
      const now = Number.isFinite(nowArg) ? nowArg : Date.now()
      let sessions = []
      try { sessions = progressProjector.sessions() } catch { sessions = [] }
      let nextDelay = null
      for (const sid of sessions) {
        try {
          if (isTalkActive(sid)) continue
          // L-2 门禁：只对正在语音通话且允许自动朗读的已绑定会话 nudge（未通话会话不排 filler）。
          if (!speechGate(sid)) continue
          const snap = progressProjector.snapshot(sid)
          if (!snap || !snap.phase || snap.phase === 'idle' || snap.phase === 'aborted') continue
          const silent = Number(snap.silentMs)
          const prev = lastNudge.get(sid)
          const recent = prev !== undefined && now - prev < everyMs
          if (!(silent > afterMs)) {
            // 阈值在 1s tick 之间：安排一次性 setTimeout 到点补查（不新增 setInterval）。
            if (!recent) {
              const wait = afterMs - (Number.isFinite(silent) ? silent : 0) + 20
              if (wait > 0 && (nextDelay === null || wait < nextDelay)) nextDelay = wait
            }
            continue
          }
          if (recent) continue
          speakSeq += 1
          const seq = speakSeq
          queueSpeak(sid, { id: 'nudge-' + seq, seq, text: '还在跑，稍等我一下', kind: 'filler', at: now })
          lastNudge.set(sid, now)
        } catch { /* 单会话 nudge 失败不影响其他会话 */ }
      }
      if (nextDelay !== null) scheduleNudgeCheck(nextDelay)
    } catch { /* nudge 检查失败不影响宿主 */ }
  }
  const progressTimer = setInterval(() => {
    try {
      for (const sid of progressProjector.sessions()) {
        try {
          const msg = progressProjector.tick(sid)
          if (msg) eventBus.publish({ session: sid, lane: 'work', type: msg.type, payload: msg.payload })
        } catch { /* 单会话投影失败不影响其他会话 */ }
      }
    } catch { /* 进度 tick 失败不影响宿主 */ }
    try { checkProgressNudges() } catch { /* ignore */ }
  }, 1000)
  if (progressTimer && typeof progressTimer.unref === 'function') progressTimer.unref()
  try { ctx.effect(() => () => { clearInterval(progressTimer); if (nudgeTimeout) { try { clearTimeout(nudgeTimeout) } catch { /* ignore */ } nudgeTimeout = null } }, 'lysmor-companion: progress tick') } catch { /* 老宿主无 effect：unref 定时器随进程退出 */ }

  // M4-4b M3：apply 完成后异步跑一次启动自检（不阻塞注册；结果写入 health 缓存，
  // /sys/health 首读可命中 cached:true）。默认立即在微任务里启动（不 await，注册同步完成）；
  // LYSMOR_STARTUP_CHECK_DELAY_MS 仅测试用：>0 时延后到定时器（unref，dispose 清理）。
  try {
    if (!healthDisposed) {
      const startupDelay = envPositive('LYSMOR_STARTUP_CHECK_DELAY_MS', 0)
      if (startupDelay > 0) {
        startupHealthTimer = setTimeout(() => { startupHealthTimer = null; runStartupHealthCheck() }, startupDelay)
        if (startupHealthTimer && typeof startupHealthTimer.unref === 'function') startupHealthTimer.unref()
      } else {
        runStartupHealthCheck()
      }
    }
  } catch { /* ignore */ }

  // 测试缝（仅 LYSMOR_TEST_HOOKS=1 时挂上）：让回归测试能真调投递路径。
  // 蓝军实测教训：这两处作用域缺陷（liveAgents / roots）旧测试是源码正则，完全隐形；
  // 只有真执行闭包才会抛 ReferenceError。
  if (process.env.LYSMOR_TEST_HOOKS === '1') {
      ctx.__lysmorTest = { deliverToSessions, liveAgents, lastActive, lastUserAt, pendingCues, flushPendingCues, turnStarted, applyCueItem, cueGate, cache, lastInterrupt, interruptNote, sayService, sayDiag, workStates, idleSessions, writebackDone, abortHandled, progressProjector, playbackState, spokenByTurn, queuedBySession, streamSpeech, spokeTurns, eventBus, talkMappingStore, talkParentOf, sectionMode, contextAssembler: assembler, assembler, contextStats, prefetchContext, compactionPending, l1Injected, breaker, proto, protocolSnapshot, runHandshake, held, heldSnapshot, get protoState() { return proto.get() }, get talkLane() { return talkLane }, get callHub() { return callHub }, get exposurePolicy() { return exposurePolicy }, animateAttempts: LIVE2D_ANIMATE_ATTEMPTS }
  }
}
