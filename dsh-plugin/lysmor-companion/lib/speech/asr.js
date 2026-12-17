/** 语音端点与 ASR 协议纯逻辑（M5 第一阶段；设计 §5.1 第 2/3/4 条、§3.9 voice.asr、§8 S-01/S-02）。
 *
 * 无依赖、无 IO、不直接读时钟：所有时间由调用方通过 now 传入或注入。
 *
 * 1. createRequestTracker({ now, prefix })
 *    - next() 生成单调 requestId：prefix + 递增序号（默认 asr-1、asr-2…）。
 *    - accept(requestId) 接受数字、数字字符串（'5'）或带 prefix 的字符串（'asr-5'）；
 *      序号必须严格大于已接受的最新序号（旧值与同值重放都返回 false 丢弃），否则更新水位并返回 true。
 *    - current() 返回最近一次 next() 生成的 id（尚未 next() 为 null）；reset() 归零。
 *
 * 2. createEndpointMachine(options)
 *    参数默认：minSpeechMs=350, silenceMs=700, previewSilenceMs=400, reopenMs=800,
 *    maxSegmentMs=15000, previewEnabled=false（对应 config voice.asr.preview 默认关）。
 *    feed({ now, voiced }) 以「采样时刻 now 处的语音活动 voiced」推进状态机；相邻两次采样之间的
 *    时长按上一次的 voiced 状态积分（分段常值）。返回事件数组（无事件为 []）。
 *    状态：idle → speaking →（静音到 previewSilenceMs 且 previewEnabled）previewPending → idle。
 *    - 连续发声开始一段；段内任何 < silenceMs 的短停顿都只累计静音，不切段、不产 final（S-02）。
 *    - 静音累计达到 previewSilenceMs 且 previewEnabled：发一次
 *      {type:'preview', isFinal:false}；同一段同一次静音只发一次。
 *    - preview 发出后 reopenMs 内再次有声：发 {type:'reopen'}，作废本次 preview，继续同一段；
 *      之后再次静音达到 previewSilenceMs 可以再 preview 一次。
 *    - previewEnabled=true 时 final 静音阈值 = max(silenceMs, previewSilenceMs + reopenMs)
 *      （默认 400 + 800 = 1200ms，从最后一次 voiced 起算），保证 reopenMs 窗口完整生效；
 *      previewEnabled=false 时 final 阈值就是 silenceMs（默认 700ms）。
 *    - 连续静音达到 final 阈值：若累计发声时长 < minSpeechMs 发 {type:'discard'} 并结束该段；
 *      否则发 {type:'final', isFinal:true} 并结束该段（同一段只会有一个 final）。
 *    - 段总时长（自首次发声起）达到 maxSegmentMs：立即强制收段
 *      {type:'final', isFinal:true, maxSegment:true}，不论当时是否静音。
 *    - previewEnabled=false 时永不产生 preview / reopen，只在 silenceMs 时产 final/discard。
 *    - reset() 清空状态与统计，保留 options。
 *    - active() 返回当前是否有进行中的段（采集层只在段内把 PCM 推入 collector）。
 *    stats() → { segments, previews, reopens, finals, discarded }：segments 为已开始的段数，
 *    其余为对应事件累计次数（finals 含 maxSegment 强制收段；discard 不计入 finals）。
 *
 * 3. mergeTranscript(prev, next, { windowMs, gapMs, maxWindowMs=1500 })
 *    静音后 1.5s 内继续说话时把上一段 final 与下一段合成一个 turn：
 *    - 去首尾空白；若传入有限 gapMs 且超出合并窗口则返回 next（视为新 turn，不拼上一段）。
 *      合并窗口 = min(windowMs ?? maxWindowMs, maxWindowMs)，受 maxWindowMs 封顶。
 *    - 否则去掉 prev 末尾与 next 开头最长的字面重叠（前缀/后缀重叠），直接拼接；
 *      无重叠时仅当两侧均为 ASCII 字母数字才补一个空格，中文直接相连。
 *    - 非字符串输入按空串处理；不修改入参、不抛。
 *    shouldMerge(gapMs, windowMs=1500)：gapMs 为有限非负数且 <= windowMs 时 true。
 *
 * 4. ASR 协议与预算
 *    ASR_BUDGETS = { previewMs:1500, finalMs:4000 }（§5.1 第 4 条；超时由调用方映射
 *    E_TIMEOUT_UPSTREAM，本模块只保留该错误码原样透传，不静默吞错）。
 *    buildAsrPayload({audio,isFinal,requestId}) 校验形状并返回 {audio,isFinal:!!isFinal,requestId}。
 *    parseAsrResponse(json) 接受对象或 JSON 字符串，坏输入不抛，归一为
 *    {ok,text,isFinal,requestId,latencyMs,error,code}，latencyMs 始终为有限非负数字。
 */

export const ASR_BUDGETS = Object.freeze({ previewMs: 1500, finalMs: 4000 })

function isFiniteNumber(n) {
  return typeof n === 'number' && Number.isFinite(n)
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function createRequestTracker(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const prefix = typeof opts.prefix === 'string' ? opts.prefix : 'asr-'
  const clock = typeof opts.now === 'function' ? opts.now : Date.now
  let counter = 0
  let acceptedSeq = 0
  let hasAccepted = false
  let currentId = null
  let lastActivityAt = null

  const prefixRe = prefix ? new RegExp('^' + escapeRegExp(prefix) + '(\\d+)$') : null

  function parseSeq(requestId) {
    if (typeof requestId === 'number') {
      return Number.isInteger(requestId) && requestId >= 0 ? requestId : null
    }
    if (typeof requestId !== 'string') return null
    const s = requestId.trim()
    if (s === '') return null
    if (/^\d+$/.test(s)) return Number(s)
    if (prefixRe) {
      const m = prefixRe.exec(s)
      if (m) return Number(m[1])
    }
    return null
  }

  return {
    next() {
      counter += 1
      currentId = prefix + counter
      lastActivityAt = clock()
      return currentId
    },
    accept(requestId) {
      const seq = parseSeq(requestId)
      if (seq === null || !Number.isFinite(seq)) return false
      if (hasAccepted && seq <= acceptedSeq) return false
      acceptedSeq = seq
      hasAccepted = true
      lastActivityAt = clock()
      return true
    },
    current() {
      return currentId
    },
    reset() {
      counter = 0
      acceptedSeq = 0
      hasAccepted = false
      currentId = null
      lastActivityAt = null
    },
    lastActivityAt() {
      return lastActivityAt
    },
  }
}

const ENDPOINT_DEFAULTS = Object.freeze({
  minSpeechMs: 350,
  silenceMs: 700,
  previewSilenceMs: 400,
  reopenMs: 800,
  maxSegmentMs: 15000,
  previewEnabled: false,
})

function positiveNumber(value, fallback) {
  return isFiniteNumber(value) && value > 0 ? value : fallback
}

export function createEndpointMachine(options = {}) {
  const raw = options && typeof options === 'object' ? options : {}
  const cfg = {
    minSpeechMs: positiveNumber(raw.minSpeechMs, ENDPOINT_DEFAULTS.minSpeechMs),
    silenceMs: positiveNumber(raw.silenceMs, ENDPOINT_DEFAULTS.silenceMs),
    previewSilenceMs: positiveNumber(raw.previewSilenceMs, ENDPOINT_DEFAULTS.previewSilenceMs),
    reopenMs: isFiniteNumber(raw.reopenMs) && raw.reopenMs >= 0 ? raw.reopenMs : ENDPOINT_DEFAULTS.reopenMs,
    maxSegmentMs: positiveNumber(raw.maxSegmentMs, ENDPOINT_DEFAULTS.maxSegmentMs),
    previewEnabled: raw.previewEnabled === true,
  }

  const EPS = 1e-9
  let segActive = false
  let segStart = 0
  let voicedMs = 0
  let silentMs = 0
  let previewOutstanding = false
  let previewSentThisSilence = false
  let previewAt = 0
  let lastNow = null
  let lastVoiced = false
  let counters = { segments: 0, previews: 0, reopens: 0, finals: 0, discarded: 0 }

  function startSegment(t) {
    segActive = true
    segStart = t
    voicedMs = 0
    silentMs = 0
    previewOutstanding = false
    previewSentThisSilence = false
    previewAt = 0
    counters.segments += 1
  }

  function endSegment() {
    segActive = false
    segStart = 0
    voicedMs = 0
    silentMs = 0
    previewOutstanding = false
    previewSentThisSilence = false
    previewAt = 0
  }

  function emitFinal(events, maxSegment) {
    if (maxSegment) events.push({ type: 'final', isFinal: true, maxSegment: true })
    else events.push({ type: 'final', isFinal: true })
    counters.finals += 1
    endSegment()
  }

  function emitDiscard(events) {
    events.push({ type: 'discard' })
    counters.discarded += 1
    endSegment()
  }

  // 把 [lastNow, now) 按 lastVoiced 积分；事件按阈值真正到达的时刻结算。
  function advance(now, events) {
    let remaining = now - lastNow
    if (!(remaining > 0)) return
    let t = lastNow
    const activity = lastVoiced
    // 防止异常 options 导致死循环：只做有限次事件结算（每次都会结束段或置 preview 标记）。
    let guard = 0
    while (remaining > EPS && guard < 64) {
      guard += 1
      if (!segActive) {
        if (!activity) break
        startSegment(t)
        continue
      }
      if (activity) {
        previewOutstanding = false
        previewSentThisSilence = false
        silentMs = 0
        const toMax = Math.max(0, cfg.maxSegmentMs - (t - segStart))
        const step = Math.min(remaining, toMax)
        voicedMs += step
        t += step
        remaining -= step
        if (toMax <= step + EPS) {
          emitFinal(events, true)
          if (segActive) continue
          if (!(remaining > EPS)) break
          continue
        }
        // 没到 max，remaining 已耗尽
        break
      }
      // 静音区间。previewEnabled 时 final 阈值要覆盖 previewSilenceMs + reopenMs，
      // 否则默认 400/700/800 会让 reopen 窗口只剩 700-400=300ms（F1）。
      const toMax = Math.max(0, cfg.maxSegmentMs - (t - segStart))
      const finalThreshold = cfg.previewEnabled
        ? Math.max(cfg.silenceMs, cfg.previewSilenceMs + cfg.reopenMs)
        : cfg.silenceMs
      const toFinal = Math.max(0, finalThreshold - silentMs)
      const canPreview = cfg.previewEnabled && !previewSentThisSilence
      const toPreview = canPreview ? Math.max(0, cfg.previewSilenceMs - silentMs) : Infinity
      const minThreshold = Math.min(toMax, toFinal, toPreview)
      if (minThreshold > remaining + EPS) {
        silentMs += remaining
        t += remaining
        remaining = 0
        break
      }
      const step = Math.max(0, Math.min(remaining, minThreshold))
      silentMs += step
      t += step
      remaining -= step
      if (toMax <= minThreshold + EPS) {
        emitFinal(events, true)
        continue
      }
      if (toFinal <= minThreshold + EPS) {
        if (voicedMs + EPS < cfg.minSpeechMs) emitDiscard(events)
        else emitFinal(events, false)
        // 段已结束；若 remaining 仍有静音，保持 idle 即可
        continue
      }
      // preview 阈值
      events.push({ type: 'preview', isFinal: false })
      counters.previews += 1
      previewOutstanding = true
      previewSentThisSilence = true
      previewAt = t
    }
    // 若 guard 达到上限仍有剩余时间，直接丢弃时间以免挂死（正常参数远不会触发）。
  }

  return {
    feed(sample) {
      const events = []
      const input = sample && typeof sample === 'object' ? sample : {}
      let now = input.now
      if (!isFiniteNumber(now)) return events
      const voiced = input.voiced === true
      if (lastNow !== null && now < lastNow) now = lastNow

      if (lastNow === null) {
        lastNow = now
        lastVoiced = voiced
        if (voiced) startSegment(now)
        return events
      }

      advance(now, events)
      lastNow = now

      if (voiced !== lastVoiced) {
        if (voiced) {
          if (!segActive) {
            startSegment(now)
          } else {
            silentMs = 0
            if (previewOutstanding) {
              if (now - previewAt <= cfg.reopenMs + EPS) {
                events.push({ type: 'reopen' })
                counters.reopens += 1
              }
              previewOutstanding = false
            }
            previewSentThisSilence = false
          }
        } else {
          // 开始静音：从 now 起算
          if (segActive) {
            silentMs = 0
            previewSentThisSilence = false
          }
        }
        lastVoiced = voiced
      } else if (voiced && segActive) {
        silentMs = 0
        previewOutstanding = false
        previewSentThisSilence = false
      }
      lastVoiced = voiced
      return events
    },
    reset() {
      segActive = false
      segStart = 0
      voicedMs = 0
      silentMs = 0
      previewOutstanding = false
      previewSentThisSilence = false
      previewAt = 0
      lastNow = null
      lastVoiced = false
      counters = { segments: 0, previews: 0, reopens: 0, finals: 0, discarded: 0 }
    },
    stats() {
      return { ...counters }
    },
    active() {
      return segActive
    },
  }
}

export function shouldMerge(gapMs, windowMs = 1500) {
  if (typeof gapMs !== 'number' || !Number.isFinite(gapMs) || gapMs < 0) return false
  const w = typeof windowMs === 'number' && Number.isFinite(windowMs) ? windowMs : 1500
  return gapMs <= w
}

export function mergeTranscript(prevText, nextText, options = {}) {
  const prev = typeof prevText === 'string' ? prevText.trim() : ''
  const next = typeof nextText === 'string' ? nextText.trim() : ''
  const opts = options && typeof options === 'object' ? options : {}
  const maxWindowMs =
    isFiniteNumber(opts.maxWindowMs) && opts.maxWindowMs >= 0 ? opts.maxWindowMs : 1500
  if (opts.gapMs !== undefined) {
    const windowMs = isFiniteNumber(opts.windowMs) && opts.windowMs >= 0 ? opts.windowMs : maxWindowMs
    const effective = Math.min(windowMs, maxWindowMs)
    if (!shouldMerge(opts.gapMs, effective)) return next
  }
  if (!prev) return next
  if (!next) return prev
  const maxOverlap = Math.min(prev.length, next.length)
  let overlap = 0
  for (let k = maxOverlap; k >= 1; k -= 1) {
    if (prev.slice(prev.length - k) === next.slice(0, k)) {
      overlap = k
      break
    }
  }
  if (overlap > 0) {
    return prev + next.slice(overlap)
  }
  const needsSpace = /[A-Za-z0-9]$/.test(prev) && /^[A-Za-z0-9]/.test(next)
  return prev + (needsSpace ? ' ' : '') + next
}

function isNonEmptyAudio(audio) {
  if (typeof audio === 'string') return audio.length > 0
  if (typeof ArrayBuffer !== 'undefined' && audio instanceof ArrayBuffer) return audio.byteLength > 0
  if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(audio)) return audio.byteLength > 0
  return false
}

export function buildAsrPayload(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('buildAsrPayload: expected object {audio, isFinal, requestId}')
  }
  const { audio, isFinal, requestId } = input
  if (!isNonEmptyAudio(audio)) {
    throw new TypeError('buildAsrPayload: audio must be a non-empty string, ArrayBuffer or ArrayBufferView')
  }
  const validRequestId =
    (typeof requestId === 'string' && requestId.length > 0) ||
    (typeof requestId === 'number' && Number.isFinite(requestId))
  if (!validRequestId) {
    throw new TypeError('buildAsrPayload: requestId must be a non-empty string or finite number')
  }
  return { audio, isFinal: !!isFinal, requestId }
}

export function parseAsrResponse(json) {
  const bad = (error) => ({
    ok: false,
    text: '',
    isFinal: false,
    requestId: null,
    latencyMs: 0,
    error,
    code: 'E_BAD_RESPONSE',
  })

  let raw = json
  if (typeof json === 'string') {
    try {
      raw = JSON.parse(json)
    } catch {
      return bad('invalid asr response json')
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return bad('invalid asr response')
  }

  const code =
    typeof raw.code === 'string' && raw.code.trim() !== '' ? raw.code.trim() : null
  let error =
    raw.error === undefined || raw.error === null || raw.error === ''
      ? null
      : typeof raw.error === 'string'
        ? raw.error
        : String(raw.error)

  let ok
  if (raw.ok === true) ok = error === null && code === null
  else if (raw.ok === undefined) ok = error === null && code === null && typeof raw.text === 'string'
  else ok = false

  if (!ok && error === null) error = code || 'asr failed'

  const text = typeof raw.text === 'string' ? raw.text : ''
  const isFinal = raw.isFinal === true
  let requestId = null
  if (typeof raw.requestId === 'string' && raw.requestId !== '') requestId = raw.requestId
  else if (typeof raw.requestId === 'number' && Number.isFinite(raw.requestId)) requestId = raw.requestId

  let latencyMs = 0
  if (typeof raw.latencyMs === 'number') {
    latencyMs = Number.isFinite(raw.latencyMs) && raw.latencyMs >= 0 ? raw.latencyMs : 0
  } else if (typeof raw.latencyMs === 'string' && raw.latencyMs.trim() !== '') {
    const n = Number(raw.latencyMs)
    latencyMs = Number.isFinite(n) && n >= 0 ? n : 0
  }

  return { ok, text, isFinal, requestId, latencyMs, error, code }
}
