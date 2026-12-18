/**
 * dsh-lysmor-companion — browser half (v1 全原生工作台).
 *
 * 设计约束（本轮用户要求）：
 *  - 工作台 UI 全部重写：不内嵌任何 Lysmor 原页面、不使用 iframe、不复用旧页面组件。
 *  - 数据只来自插件服务端聚合路由（同源），服务端再读 8002/8003/8005/8006/8007/8009/8010/8791 与 SQLite。
 *  - 单脑原则：页面只读/转发，不写人格、记忆或状态副本；DSH 是大脑，对话在 DSH 会话内完成，鱼脑仅作后台状态/记忆辅助。
 *  - 空态必须如实显示来源路径；外部依赖缺失（Live2D 素材、ComfyUI、TLS）明确标阻塞。
 */
window.__ModuleLoader__.load({ id: 'dsh-lysmor-companion', factory: require => {
  var module = { exports: {} }
  var exports = module.exports
  Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })
  var react = require('react')
  var jsx = react.createElement

  var API = {
    studio: '/__lysmor-companion/studio',
    chatHistory: '/__lysmor-companion/chat/history',
    chatSend: '/__lysmor-companion/chat/send',
    data: '/__lysmor-companion/data',
    config: '/__lysmor-companion/config',
    restore: '/__lysmor-companion/config/restore-fish',
    rational: '/__lysmor-companion/rational',
    media: '/__lysmor-companion/media',
    videoJson: '/__lysmor-companion/video/json',
    videoAudio: '/__lysmor-companion/video/audio',
    videoLook: '/__lysmor-companion/video/look',
    wsVideo: '/__lysmor-companion/ws/video',
    voiceStatus: '/__lysmor-companion/voice/status',
    voiceTts: '/__lysmor-companion/voice/tts',
    voiceAsr: '/__lysmor-companion/voice/asr',
    voiceSpeakMessage: '/__lysmor-companion/voice/speak-message',
    voiceQueue: '/__lysmor-companion/voice/queue',
    voiceSpeakMode: '/__lysmor-companion/voice/speak-mode',
    voiceStream: '/__lysmor-companion/voice/stream',
    voiceMode: '/__lysmor-companion/voice/session-mode',
    voiceTimings: '/__lysmor-companion/voice/timings',
    say: '/__lysmor-companion/voice/say',
    played: '/__lysmor-companion/voice/played',
    events: '/__lysmor-companion/voice/events',
    turnState: '/__lysmor-companion/turn/state',
    talkState: '/__lysmor-companion/talk/state',
    sysHealth: '/__lysmor-companion/sys/health',
    sysTimings: '/__lysmor-companion/sys/timings',
    outbox: '/__lysmor-companion/outbox',
    interrupt: '/__lysmor-companion/interrupt',
    live2d: '/__lysmor-companion/live2d',
    live2dAction: '/__lysmor-companion/live2d/action',
    live2dActions: '/__lysmor-companion/live2d/actions',
    live2dMeta: '/__lysmor-companion/live2d/meta',
  }

  // ---------------- 基础工具 ----------------
  function cls() { return Array.prototype.slice.call(arguments).filter(Boolean).join(' ') }
  function isNum(v) { return typeof v === 'number' && Number.isFinite(v) }
  // M6-1 H-1：页面会话级 epoch 与 final 序号（页面加载生成一次；刷新/新标签页不同；同页跨多次 final/多次通话递增）。
  var PAGE_EPOCH = 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  var PAGE_FINAL_SEQ = 0
  function nextPageFinalSeq() { PAGE_FINAL_SEQ += 1; return PAGE_FINAL_SEQ }
  function nfmt(v, digits) {
    if (!isNum(v)) return String(v == null ? '—' : v)
    var d = digits == null ? 2 : digits
    if (Math.abs(v) >= 1000) return String(Math.round(v))
    return String(Number(v.toFixed(d)))
  }
  function pct(v) { return isNum(v) ? Math.max(0, Math.min(100, Math.round(v * 100))) : 0 }
  function text(v) { return v == null ? '' : String(v) }
  function fmtTime(v) {
    if (!v) return ''
    var t = typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : Date.parse(v)
    if (!isFinite(t)) return String(v)
    var d = new Date(t)
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
  }
  function fmtDate(v) {
    if (!v) return ''
    var t = typeof v === 'number' ? (v > 1e12 ? v : v * 1000) : Date.parse(v)
    if (!isFinite(t)) return String(v)
    var d = new Date(t)
    return (d.getMonth() + 1) + '-' + ('0' + d.getDate()).slice(-2) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2)
  }
  function fmtBytes(n) {
    if (!isNum(n)) return '—'
    if (n < 1024) return n + ' B'
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'
    return (n / 1048576).toFixed(1) + ' MB'
  }
  function fetchJson(url, opts) {
    return fetch(url, opts || {}).then(function (r) { return r.json().catch(function () { return { ok: false, error: '响应不是 JSON（HTTP ' + r.status + '）' } }) })
  }
  function postJson(url, body) {
    return fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
  }
  // ==== M5 inline pure logic start ====
  // 经典 bundle 不能 ESM import：以下与 src/audio/capture.js、src/speech/asr.js 同语义内联（M5 第二阶段接线）。
  const WORKLET_PROCESSOR_NAME = 'lysmor-rms-processor'
  // 与 src/audio/capture.js 的 WORKLET_SOURCE 逐字符一致（随 {rms, frames} 回传本批 Float32 采样 samples；主线程直接拼 PCM，不调 decodeAudioData）。
  const WORKLET_SOURCE = "class LysmorRmsProcessor extends AudioWorkletProcessor {\n  constructor() {\n    super();\n    this._sum = 0;\n    this._count = 0;\n    this._buf = new Float32Array(6144);\n    this._pos = 0;\n  }\n  process(inputs) {\n    const input = inputs && inputs[0];\n    const channel = input && input[0];\n    if (channel && channel.length) {\n      let sum = this._sum;\n      for (let i = 0; i < channel.length; i += 1) {\n        const v = channel[i];\n        if (Number.isFinite(v)) sum += v * v;\n        if (this._pos < this._buf.length) this._buf[this._pos] = Number.isFinite(v) ? v : 0;\n        this._pos += 1;\n      }\n      this._sum = sum;\n      this._count += channel.length;\n    }\n    if (this._count >= 6144) {\n      const frames = this._count;\n      const rms = frames > 0 ? Math.sqrt(this._sum / frames) : 0;\n      const samples = this._buf.slice(0, Math.min(this._buf.length, frames));\n      this._sum = 0;\n      this._count = 0;\n      this._buf = new Float32Array(6144);\n      this._pos = 0;\n      const message = { rms: rms, frames: frames, samples: samples };\n      if (this.port && typeof this.port.postMessage === 'function') this.port.postMessage(message);\n      else if (typeof postMessage === 'function') postMessage(message);\n    }\n    return true;\n  }\n}\nregisterProcessor('lysmor-rms-processor', LysmorRmsProcessor);"
  function bytesToBase64(bytes) {
    var bin = ''
    var chunk = 0x8000
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
    }
    if (typeof btoa === 'function') return btoa(bin)
    if (typeof Buffer !== 'undefined') return Buffer.from(bin, 'binary').toString('base64')
    return ''
  }
  function isArrayLike(value) {
    return (
      value !== null &&
      value !== undefined &&
      (typeof value === 'object' || typeof value === 'string') &&
      typeof value.length === 'number' &&
      value.length >= 0
    )
  }

  function rmsOf(samples) {
    if (!isArrayLike(samples) || samples.length === 0) return 0
    const n = samples.length >>> 0
    if (n === 0) return 0
    let sum = 0
    for (let i = 0; i < n; i += 1) {
      const v = samples[i]
      const num = typeof v === 'number' && Number.isFinite(v) ? v : 0
      sum += num * num
    }
    return Math.sqrt(sum / n)
  }

  function floatTo16BitPCM(samples) {
    if (!isArrayLike(samples) || samples.length === 0) return new Int16Array(0)
    const n = samples.length >>> 0
    const out = new Int16Array(n)
    for (let i = 0; i < n; i += 1) {
      let s = samples[i]
      s = typeof s === 'number' && Number.isFinite(s) ? s : 0
      if (s > 1) s = 1
      else if (s < -1) s = -1
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff
    }
    return out
  }

  function writeAscii(bytes, offset, text) {
    for (let i = 0; i < text.length; i += 1) bytes[offset + i] = text.charCodeAt(i) & 0xff
  }

  function encodeWav(samples, sampleRate = 16000) {
    if (typeof sampleRate !== 'number' || !Number.isFinite(sampleRate) || sampleRate <= 0) {
      throw new RangeError('encodeWav: sampleRate must be a positive finite number')
    }
    const pcm = floatTo16BitPCM(samples)
    const dataSize = pcm.length * 2
    const totalSize = 44 + dataSize
    const out = new Uint8Array(totalSize)
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
    writeAscii(out, 0, 'RIFF')
    view.setUint32(4, 36 + dataSize, true)
    writeAscii(out, 8, 'WAVE')
    writeAscii(out, 12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true) // PCM
    view.setUint16(22, 1, true) // mono
    view.setUint32(24, Math.round(sampleRate), true)
    view.setUint32(28, Math.round(sampleRate) * 2, true) // byteRate
    view.setUint16(32, 2, true) // blockAlign
    view.setUint16(34, 16, true) // bitsPerSample
    writeAscii(out, 36, 'data')
    view.setUint32(40, dataSize, true)
    for (let i = 0; i < pcm.length; i += 1) {
      view.setInt16(44 + i * 2, pcm[i], true)
    }
    return out
  }

  function resampleLinear(samples, fromRate, targetRate) {
    if (!isArrayLike(samples) || samples.length === 0) return new Float32Array(0)
    const n = samples.length >>> 0
    const valueAt = (idx) => {
      const v = samples[idx]
      return typeof v === 'number' && Number.isFinite(v) ? v : 0
    }
    if (fromRate === targetRate) {
      const copy = new Float32Array(n)
      for (let i = 0; i < n; i += 1) copy[i] = valueAt(i)
      return copy
    }
    const outLen = Math.max(1, Math.round((n * targetRate) / fromRate))
    const out = new Float32Array(outLen)
    const step = fromRate / targetRate
    for (let i = 0; i < outLen; i += 1) {
      const pos = i * step
      const i0 = Math.floor(pos)
      if (i0 >= n - 1) {
        out[i] = valueAt(n - 1)
        continue
      }
      const frac = pos - i0
      const s0 = valueAt(i0)
      const s1 = valueAt(i0 + 1)
      out[i] = s0 + (s1 - s0) * frac
    }
    return out
  }

  function downsampleTo16k(samples, fromRate) {
    if (typeof fromRate !== 'number' || !Number.isFinite(fromRate) || fromRate <= 0) {
      throw new RangeError('downsampleTo16k: fromRate must be a positive finite number')
    }
    return resampleLinear(samples, fromRate, 16000)
  }

  function createPcmCollector(options = {}) {
    const opts = options && typeof options === 'object' ? options : {}
    const sampleRate =
      typeof opts.sampleRate === 'number' && Number.isFinite(opts.sampleRate) && opts.sampleRate > 0
        ? opts.sampleRate
        : 48000
    const targetRate =
      typeof opts.targetRate === 'number' && Number.isFinite(opts.targetRate) && opts.targetRate > 0
        ? opts.targetRate
        : 16000
    let chunks = []
    let totalRaw = 0

    return {
      push(chunk) {
        if (!isArrayLike(chunk) || chunk.length === 0) return totalRaw
        const copy = new Float32Array(chunk.length >>> 0)
        for (let i = 0; i < copy.length; i += 1) {
          const v = chunk[i]
          copy[i] = typeof v === 'number' && Number.isFinite(v) ? v : 0
        }
        chunks.push(copy)
        totalRaw += copy.length
        return totalRaw
      },
      finish() {
        if (totalRaw === 0) {
          return { samples: new Float32Array(0), durationMs: 0, frames: 0 }
        }
        const merged = new Float32Array(totalRaw)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.length
        }
        const samples = resampleLinear(merged, sampleRate, targetRate)
        const durationMs = (totalRaw * 1000) / sampleRate
        return { samples, durationMs, frames: samples.length }
      },
      reset() {
        chunks = []
        totalRaw = 0
      },
    }
  }

  function canUseWorklet(env) {
    if (!env || typeof env !== 'object') return false
    if (!env.AudioWorkletNode) return false
    try {
      const ctx = env.audioContext
      if (ctx && ctx.audioWorklet !== null && typeof ctx.audioWorklet === 'object') return true
    } catch {
      // ignore hostile getters and try constructor prototype below
    }
    try {
      const Ctor = env.AudioContext
      if (
        typeof Ctor === 'function' &&
        Ctor.prototype &&
        Ctor.prototype.audioWorklet !== null &&
        typeof Ctor.prototype.audioWorklet === 'object'
      ) {
        return true
      }
    } catch {
      return false
    }
    return false
  }

  function chooseCaptureMode(env) {
    return canUseWorklet(env) ? 'worklet' : 'mediarecorder'
  }
  const ASR_BUDGETS = Object.freeze({ previewMs: 1500, finalMs: 4000 })

  function isFiniteNumber(n) {
    return typeof n === 'number' && Number.isFinite(n)
  }

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  function createRequestTracker(options = {}) {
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

  function createEndpointMachine(options = {}) {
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
        // 静音区间。previewEnabled 时 final 阈值覆盖 previewSilenceMs + reopenMs（默认 1200ms），
        // 否则默认 400/700/800 会让 reopen 窗口只剩 300ms（与 src/speech/asr.js 同语义）。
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

  function shouldMerge(gapMs, windowMs = 1500) {
    if (typeof gapMs !== 'number' || !Number.isFinite(gapMs) || gapMs < 0) return false
    const w = typeof windowMs === 'number' && Number.isFinite(windowMs) ? windowMs : 1500
    return gapMs <= w
  }

  function mergeTranscript(prevText, nextText, options = {}) {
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
  // ==== M5 inline pure logic end ====

  // ==== M5 worklet engine start ====
  // AudioWorklet 采集引擎（M5 第二阶段接线）：加载 worklet、拼 PCM、跑内联 endpoint machine 与 request tracker，
  // 处理 preview/reopen/final/discard/maxSegment；失败 reject 供上层回退 MediaRecorder。
  // 与 src/audio/capture.js、src/speech/asr.js 同语义（经典 bundle 不能 ESM import）。
  // 429/504/400 统一映射成中文可读提示（不把 too many requests 等英文原文直接显示给用户）。
  function asrErrorText(res) {
    var r = res || {}
    var code = String(r.code || '')
    var status = Number(r.status)
    var raw = String(r.error || '')
    if (code === 'RATE_LIMITED' || code === 'E_HTTP_429' || status === 429 || /too many requests/i.test(raw)) return '太快了，慢一点'
    if (code === 'E_TIMEOUT_UPSTREAM' || code === 'E_HTTP_504' || status === 504) return '听不清，再说一次'
    if (code === 'E_BAD_REQUEST' || status === 400) return '没听清，再说一次'
    if (raw && !/^[A-Za-z0-9 _.:-]+$/.test(raw)) return raw
    return '听不清，再说一次'
  }
  // WP-B（§4.4）：addressee 证据归一/采集（经典脚本 ES5 风格）。
  // 无 provider / 探测异常 / 超时（默认 150ms，可经 opts.speakerProbeTimeoutMs 配置）一律保持 ownerScore:null、wakeWord:false，绝不 reject 或阻塞交付。
  function normalizeAddresseeEvidence(raw, base) {
    var b = base && typeof base === 'object' ? base : {}
    var out = {
      inCall: b.inCall === true,
      ownerScore: null,
      wakeWord: false,
      duringPlayback: b.duringPlayback === true,
      speechMs: typeof b.speechMs === 'number' && Number.isFinite(b.speechMs) && b.speechMs >= 0 ? b.speechMs : 0,
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (typeof raw.ownerScore === 'number' && Number.isFinite(raw.ownerScore) && raw.ownerScore >= 0 && raw.ownerScore <= 1) out.ownerScore = raw.ownerScore
      if (raw.wakeWord === true) out.wakeWord = true
      if (typeof raw.echoRisk === 'number' && Number.isFinite(raw.echoRisk) && raw.echoRisk >= 0 && raw.echoRisk <= 1) out.echoRisk = raw.echoRisk
    }
    return out
  }
  // M7 Stage 3：内置 HTTP 声纹探测（同源相对路径 probeUrl -> 插件代理端点）。
  // 任何失败/超时/非法返回 null，绝不 throw 或 reject 到调用方。
  function isValidSameOriginProbePath(u) {
    // S3-01：拒绝 C0 控制字符/DEL/反斜杠（WHATWG URL 会剥离 tab/LF/CR，可把 '/\n/evil' 解析成跨源），
    // 并要求单 '/' 开头；浏览器环境再用 location.origin + URL 解析复核同源/协议/路径。
    if (typeof u !== 'string' || u.length <= 1) return false
    if (/[\u0000-\u001f\u007f]/.test(u)) return false
    if (u.indexOf('\\') >= 0) return false
    if (u.charAt(0) !== '/' || u.charAt(1) === '/') return false
    try {
      if (typeof location !== 'undefined' && location) {
        if (typeof URL !== 'function') return false
        var baseOrigin = location.origin
        if (typeof baseOrigin !== 'string' || !baseOrigin) return false
        var parsed = new URL(u, baseOrigin)
        if (parsed.origin !== baseOrigin) return false
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
        var pn = parsed.pathname || ''
        if (pn.charAt(0) !== '/' || pn.indexOf('//') === 0) return false
      }
    } catch (e) { return false }
    return true
  }
  function probeSpeakerViaHttp(probeUrl, samples16k, session, timeoutMs) {
    return new Promise(function (resolve) {
      var done = false
      var timer = null
      var controller = null
      function finish(v) {
        if (done) return
        done = true
        if (timer !== null) { try { clearTimeout(timer) } catch (e) {} ; timer = null }
        try { if (controller && typeof controller.abort === 'function') controller.abort() } catch (e) {}
        resolve(v)
      }
      try {
        if (!isValidSameOriginProbePath(probeUrl)) { finish(null); return }
        var raw = Number(timeoutMs)
        var budget = (typeof timeoutMs === 'number' && Number.isFinite(raw)) ? Math.min(1000, Math.max(10, Math.round(raw))) : 150
        timer = setTimeout(function () { finish(null) }, budget)
        var wav = encodeWav(samples16k, 16000)
        var audio = bytesToBase64(wav)
        var payload = JSON.stringify({ session: typeof session === 'string' ? session : '', audio: audio })
        var init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload }
        if (typeof AbortController === 'function') {
          controller = new AbortController()
          if (controller && controller.signal) init.signal = controller.signal
        }
        var p
        try { p = fetch(probeUrl, init) } catch (e) { finish(null); return }
        Promise.resolve(p).then(function (res) {
          if (done) return
          if (!res || !res.ok) { finish(null); return }
          var jp
          try { jp = res.json() } catch (e) { finish(null); return }
          Promise.resolve(jp).then(function (data) {
            if (done) return
            if (!data || typeof data !== 'object' || Array.isArray(data) || data.ok !== true) { finish(null); return }
            var sc = data.ownerScore
            if (typeof sc !== 'number' || !Number.isFinite(sc) || sc < 0 || sc > 1) { finish(null); return }
            finish({ ownerScore: sc, wakeWord: false })
          }, function () { finish(null) })
        }, function () { finish(null) })
      } catch (e) { finish(null) }
    })
  }
  function collectAddresseeEvidence(samples, base, o) {
    var provider = null
    try {
      if (typeof window !== 'undefined' && window && window.__lysmorSpeaker && typeof window.__lysmorSpeaker.probe === 'function') provider = window.__lysmorSpeaker
    } catch (e) { provider = null }
    // WP-C L1：超时支持 number 或 { speakerProbeTimeoutMs } / { probeTimeoutMs }，clamp 10..1000，默认 150。
    var timeoutMs = 150
    try {
      var rawTimeout = null
      if (typeof o === 'number') rawTimeout = o
      else if (o && typeof o === 'object') {
        if (typeof o.speakerProbeTimeoutMs === 'number') rawTimeout = o.speakerProbeTimeoutMs
        else if (typeof o.probeTimeoutMs === 'number') rawTimeout = o.probeTimeoutMs
      }
      if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout)) timeoutMs = Math.min(1000, Math.max(10, Math.round(rawTimeout)))
    } catch (e) { timeoutMs = 150 }
    // M7 Stage 3：window.__lysmorSpeaker.probe 优先；否则 opts.probeUrl / addressee.speaker.probeUrl → 内置 HTTP probe；否则无 provider。
    var httpProbeUrl = ''
    var sessionId = ''
    try {
      if (o && typeof o === 'object') {
        var cand1 = (typeof o.probeUrl === 'string' && o.probeUrl) ? o.probeUrl : ''
        var cand2 = ''
        if (o.addressee && typeof o.addressee === 'object' && o.addressee.speaker && typeof o.addressee.speaker === 'object' && typeof o.addressee.speaker.probeUrl === 'string') cand2 = o.addressee.speaker.probeUrl
        if (cand1 && isValidSameOriginProbePath(cand1)) httpProbeUrl = cand1
        else if (cand2 && isValidSameOriginProbePath(cand2)) httpProbeUrl = cand2
        if (typeof o.session === 'string') sessionId = o.session
      }
      if (!sessionId && typeof session === 'string') sessionId = session
    } catch (e) { httpProbeUrl = '' }
    var probeP
    if (provider) {
      try { probeP = Promise.resolve(provider.probe(samples)) } catch (e) { return Promise.resolve(normalizeAddresseeEvidence(null, base)) }
    } else if (httpProbeUrl) {
      probeP = probeSpeakerViaHttp(httpProbeUrl, samples, sessionId, timeoutMs)
    } else {
      return Promise.resolve(normalizeAddresseeEvidence(null, base))
    }
    var timer = null
    var timeoutP = new Promise(function (resolve) { timer = setTimeout(function () { resolve(null) }, timeoutMs) })
    var guarded = probeP.then(function (r) { return r }, function () { return null })
    return Promise.race([guarded, timeoutP]).then(function (r) {
      if (timer !== null) { try { clearTimeout(timer) } catch (e) {} }
      return normalizeAddresseeEvidence(r, base)
    })
  }
  // M7 Stage 1 H2：/voice/status -> barge 门配置（fail-closed：只有请求成功且明确 enabled===true 才启用；失败/错误/缺字段走旧路径不探测）。
  function resolveBargeGateStatus(st) {
    var ok = !!(st && typeof st === 'object' && st.ok !== false)
    var ac = ok && st.addressee && typeof st.addressee === 'object' ? st.addressee : null
    var bg = ac && ac.bargeGate && typeof ac.bargeGate === 'object' ? ac.bargeGate : null
    var sp = ac && ac.speaker && typeof ac.speaker === 'object' ? ac.speaker : null
    var enabled = !!(bg && bg.enabled === true)
    var rejectThreshold = sp && typeof sp.rejectThreshold === 'number' && Number.isFinite(sp.rejectThreshold) && sp.rejectThreshold >= 0 && sp.rejectThreshold <= 1 ? sp.rejectThreshold : 0.45
    var probeTimeoutMs = sp && typeof sp.probeTimeoutMs === 'number' && Number.isFinite(sp.probeTimeoutMs) ? Math.min(1000, Math.max(10, Math.round(sp.probeTimeoutMs))) : 150
    var provider = sp && sp.provider === 'http' ? 'http' : 'none'
    var probeUrl = ''
    if (provider === 'http' && sp && isValidSameOriginProbePath(sp.probeUrl)) probeUrl = sp.probeUrl
    return { enabled: enabled, rejectThreshold: rejectThreshold, probeTimeoutMs: probeTimeoutMs, provider: provider, probeUrl: probeUrl }
  }
  function createWorkletVadEngine(opts) {
    var o = opts || {}
    var actx = o.actx
    var stream = o.stream
    var nowFn = typeof o.now === 'function' ? o.now : function () { return Date.now() }
    var markMsg = typeof o.markMsg === 'function' ? o.markMsg : function () {}
    var deliverText = typeof o.deliverText === 'function' ? o.deliverText : function () {}
    var postAsr = typeof o.postAsr === 'function' ? o.postAsr : function () { return Promise.resolve({ ok: false, error: 'no postAsr' }) }
    var session = o.session || ''
    var collector = createPcmCollector({ sampleRate: actx.sampleRate || 48000, targetRate: 16000 })
    var machine = createEndpointMachine({
      minSpeechMs: o.minSpeechMs,
      silenceMs: o.silenceMs,
      previewSilenceMs: o.previewMinMs,
      reopenMs: o.reopenMs,
      maxSegmentMs: o.maxSegmentMs,
      previewEnabled: o.previewEnabled === true,
    })
    var tracker = createRequestTracker({ prefix: 'asr-' })
    // M6-1 H-1：真实运行走页面级 PAGE_EPOCH/nextPageFinalSeq（同页跨引擎/跨通话 seq 连续递增）；
    // M5 客户端 VM 只切出引擎片段，没有页面变量时本地回退为独立 epoch 与本地序号。
    var epoch = typeof PAGE_EPOCH === 'string' && PAGE_EPOCH
      ? PAGE_EPOCH
      : ('e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
    var localFinalSeq = 0
    function nextFinalSeq() {
      if (typeof nextPageFinalSeq === 'function') return nextPageFinalSeq()
      localFinalSeq += 1
      return localFinalSeq
    }
    var closed = false
    var node = null
    var srcNode = null
    var url = null
    var previewId = null
    var interim = ''
    // ==== M7 Stage 1：播放态 barge 说话人门 ====
    // 仅当播放中、有可选声纹 provider 且 addressee.bargeGate.enabled !== false 时探测：
    // 旁人（ownerScore <= rejectThreshold 且 wakeWord !== true）只 duck 后恢复，不 suspend/commit；
    // 无 provider / 关闭 / 超时 / 异常 / 非法返回 → unknown → 保持旧 barge 行为（绝不阻止阿澈打断）。
    var GATE_MIN_VOICED_MS = 300
    var GATE_MAX_SECONDS = 4
    var GATE_DEFAULT_TIMEOUT_MS = 150
    var GATE_DEFAULT_REJECT = 0.45
    var gateSampleRate = (actx && typeof actx.sampleRate === 'number' && Number.isFinite(actx.sampleRate) && actx.sampleRate > 0) ? actx.sampleRate : 48000
    var gateMaxSamples = Math.round(gateSampleRate * GATE_MAX_SECONDS)
    var gateChunks = []
    var gateSamples = 0
    var gate = null
    var probed = false
    var gateToken = 0
    var gateTimer = null
    var pendingEvents = []
    var suppressOther = false
    var ducked = false
    var suspended = false
    var bargeGateEnabled = true
    var bargeGateRejectThreshold = GATE_DEFAULT_REJECT
    var bargeGateProbeTimeoutMs = GATE_DEFAULT_TIMEOUT_MS
    var bargeGateProbeUrl = ''
    var bargeGateProbeProvider = 'none'
    function applyGateAddresseeConfig(addressee) {
      if (!addressee || typeof addressee !== 'object') return
      if (addressee.bargeGate && typeof addressee.bargeGate === 'object') {
        if (addressee.bargeGate.enabled === false) bargeGateEnabled = false
        else if (addressee.bargeGate.enabled === true) bargeGateEnabled = true
      }
      var sp = addressee.speaker
      if (sp && typeof sp === 'object') {
        if (typeof sp.rejectThreshold === 'number' && Number.isFinite(sp.rejectThreshold) && sp.rejectThreshold >= 0 && sp.rejectThreshold <= 1) bargeGateRejectThreshold = sp.rejectThreshold
        if (typeof sp.probeTimeoutMs === 'number' && Number.isFinite(sp.probeTimeoutMs)) bargeGateProbeTimeoutMs = Math.min(1000, Math.max(10, Math.round(sp.probeTimeoutMs)))
        // S3-01/S3-09：只有 provider === 'http' 且 probeUrl 通过统一同源校验才启用内置 HTTP probe。
        bargeGateProbeProvider = sp.provider === 'http' ? 'http' : 'none'
        bargeGateProbeUrl = (bargeGateProbeProvider === 'http' && isValidSameOriginProbePath(sp.probeUrl)) ? sp.probeUrl : ''
      }
    }
    if (o.config && typeof o.config === 'object' && o.config.addressee && typeof o.config.addressee === 'object') {
      applyGateAddresseeConfig(o.config.addressee)
    } else if (o.cfg && typeof o.cfg === 'object' && o.cfg.addressee && typeof o.cfg.addressee === 'object') {
      applyGateAddresseeConfig(o.cfg.addressee)
    } else if (o.addressee && typeof o.addressee === 'object') {
      applyGateAddresseeConfig(o.addressee)
    }
    if (o.bargeGate && typeof o.bargeGate === 'object') {
      if (o.bargeGate.enabled === false) bargeGateEnabled = false
      else if (o.bargeGate.enabled === true) bargeGateEnabled = true
    }
    if (typeof o.bargeGateEnabled === 'boolean') {
      bargeGateEnabled = o.bargeGateEnabled
    }
    if (typeof o.rejectThreshold === 'number' && Number.isFinite(o.rejectThreshold) && o.rejectThreshold >= 0 && o.rejectThreshold <= 1) bargeGateRejectThreshold = o.rejectThreshold
    if (typeof o.speakerProbeTimeoutMs === 'number' && Number.isFinite(o.speakerProbeTimeoutMs)) bargeGateProbeTimeoutMs = Math.min(1000, Math.max(10, Math.round(o.speakerProbeTimeoutMs)))
    else if (typeof o.probeTimeoutMs === 'number' && Number.isFinite(o.probeTimeoutMs)) bargeGateProbeTimeoutMs = Math.min(1000, Math.max(10, Math.round(o.probeTimeoutMs)))
    function getSpeakerProvider() {
      try {
        if (typeof window !== 'undefined' && window && window.__lysmorSpeaker && typeof window.__lysmorSpeaker.probe === 'function') return window.__lysmorSpeaker
      } catch (e) {}
      // M7 Stage 3：window provider 不存在时回退内置 HTTP probe（同一探测入口，同样返回 {ownerScore,wakeWord} 或 null）。
      if (bargeGateProbeProvider === 'http' && bargeGateProbeUrl) {
        return { probe: function (samples16k) { return probeSpeakerViaHttp(bargeGateProbeUrl, samples16k, session, bargeGateProbeTimeoutMs) } }
      }
      return null
    }
    function gateDurationMs() { return (gateSamples * 1000) / gateSampleRate }
    function clearGateBuffer() { gateChunks = []; gateSamples = 0 }
    function appendGateSamples(samples) {
      if (suppressOther) return
      if (!samples || typeof samples.length !== 'number' || samples.length <= 0) return
      var len = samples.length >>> 0
      if (!len) return
      var copy = new Float32Array(len)
      for (var i = 0; i < len; i += 1) {
        var v = samples[i]
        copy[i] = typeof v === 'number' && Number.isFinite(v) ? v : 0
      }
      gateChunks.push(copy)
      gateSamples += len
      while (gateSamples > gateMaxSamples && gateChunks.length > 0) {
        var first = gateChunks[0]
        var excess = gateSamples - gateMaxSamples
        if (first.length <= excess) { gateChunks.shift(); gateSamples -= first.length }
        else { gateChunks[0] = first.slice(excess); gateSamples -= excess }
      }
    }
    function mergeGateSamples() {
      var merged = new Float32Array(gateSamples)
      var offset = 0
      for (var i = 0; i < gateChunks.length; i += 1) {
        merged.set(gateChunks[i], offset)
        offset += gateChunks[i].length
      }
      return merged
    }
    function clearGateTimer() {
      if (gateTimer !== null) {
        try { clearTimeout(gateTimer) } catch (e) {}
        gateTimer = null
      }
    }
    function resetGateSegment() {
      gateToken += 1
      clearGateTimer()
      gate = null
      probed = false
      pendingEvents = []
      suppressOther = false
      ducked = false
      suspended = false
      clearGateBuffer()
    }
    function resetBarge() {
      if (o.barge && typeof o.barge.reset === 'function') o.barge.reset()
    }
    function classifyGateResult(res, threshold) {
      if (!res || res.kind !== 'value') return 'unknown'
      var v = res.value
      if (!v || typeof v !== 'object' || Array.isArray(v)) return 'unknown'
      if (v.wakeWord === true) return 'owner'
      var raw = v.ownerScore
      if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || raw > 1) return 'unknown'
      var th = (typeof threshold === 'number' && Number.isFinite(threshold) && threshold >= 0 && threshold <= 1) ? threshold : GATE_DEFAULT_REJECT
      if (raw <= th) return 'other'
      return 'owner'
    }
    function cancelOther() {
      var wasDucked = ducked
      var wasSuspended = suspended
      suppressOther = true
      pendingEvents = []
      if (wasDucked || wasSuspended) { if (o.onBargeResume) o.onBargeResume() }
      resetBarge()
      ducked = false
      suspended = false
      clearGateBuffer()
      clearGateTimer()
      gateToken += 1
      gate = 'other'
      probed = true
    }
    function resolveGate(verdict, token) {
      if (closed || token !== gateToken || gate !== 'pending') return
      gate = verdict
      if (verdict === 'other') {
        // 设计口径：suspend/commit 到达时若 gate='other' 才取消。若 base 事件在探测
        // pending 期间已到达并被暂存，此刻已算“到达”，立即取消；否则等后续 base 事件
        // 在 handleBargeEvent 里触发 cancelOther（避免提前于 suspend 时刻恢复音量）。
        var hadBaseEvent = pendingEvents.length > 0
        pendingEvents = []
        if (hadBaseEvent) cancelOther()
        return
      }
      var events = pendingEvents.slice()
      pendingEvents = []
      for (var i = 0; i < events.length; i += 1) {
        var type = events[i]
        if (type === 'suspend') {
          if (!suspended) { suspended = true; if (o.onBargeSuspend) o.onBargeSuspend() }
        } else if (type === 'commit') {
          if (!suspended) { suspended = true; if (o.onBargeSuspend) o.onBargeSuspend() }
          if (o.onBargeCommit) o.onBargeCommit()
          resetGateSegment()
          break
        }
      }
    }
    function maybeStartGateProbe() {
      if (closed || suppressOther || probed || gate === 'pending') return
      if (!bargeGateEnabled) return
      if (gateSamples <= 0 || gateDurationMs() < GATE_MIN_VOICED_MS) return
      var provider = getSpeakerProvider()
      if (!provider) return
      probed = true
      var merged = mergeGateSamples()
      var samples16k
      try { samples16k = downsampleTo16k(merged, gateSampleRate) } catch (e) { gate = 'unknown'; return }
      gate = 'pending'
      var token = gateToken
      var timeoutMs = Math.min(1000, Math.max(10, Math.round(Number(bargeGateProbeTimeoutMs) || GATE_DEFAULT_TIMEOUT_MS)))
      var probeP
      try { probeP = Promise.resolve(provider.probe(samples16k)) } catch (e) { probeP = Promise.reject(e) }
      var timer = null
      var timeoutP = new Promise(function (resolve) {
        timer = setTimeout(function () { resolve({ kind: 'timeout' }) }, timeoutMs)
        gateTimer = timer
      })
      var guarded = probeP.then(function (r) { return { kind: 'value', value: r } }, function () { return { kind: 'error' } })
      Promise.race([guarded, timeoutP]).then(function (res) {
        if (timer !== null) {
          try { clearTimeout(timer) } catch (e) {}
          if (gateTimer === timer) gateTimer = null
        }
        if (closed || token !== gateToken || gate !== 'pending') return
        resolveGate(classifyGateResult(res, bargeGateRejectThreshold), token)
      })
    }
    function handleBargeEvent(bev) {
      if (!bev || !bev.type) return
      var type = bev.type
      if (type === 'duck') {
        if (!ducked) { ducked = true; if (o.onBargeDuck) o.onBargeDuck() }
        return
      }
      if (type === 'resume') {
        if (o.onBargeResume) o.onBargeResume()
        resetBarge()
        resetGateSegment()
        return
      }
      if (type === 'suspend' || type === 'commit') {
        if (gate === 'pending') {
          if (pendingEvents.indexOf(type) < 0) pendingEvents.push(type)
          return
        }
        if (gate === 'other') { cancelOther(); return }
        if (type === 'suspend') {
          if (!suspended) { suspended = true; if (o.onBargeSuspend) o.onBargeSuspend() }
          return
        }
        if (o.onBargeCommit) o.onBargeCommit()
        resetGateSegment()
      }
    }
    function buildAudio() {
      var fin = collector.finish()
      var samples = downsampleTo16k(fin.samples, 16000)
      var wav = encodeWav(samples, 16000)
      return { audio: bytesToBase64(wav), frames: fin.frames }
    }
    function invalidatePreview() {
      previewId = null
      interim = ''
      // 生成并接受一个新水位：任何在途旧 preview requestId 都会被 tracker 拒绝。
      tracker.accept(tracker.next())
    }
    function sendPreview() {
      var built = buildAudio()
      if (!built.frames) return
      var rid = tracker.next()
      previewId = rid
      var payload = { audio: built.audio, isFinal: false, requestId: rid, session: session, clientMode: 'worklet' }
      var reqP
      try { reqP = postAsr(payload) } catch (err) { reqP = Promise.reject(err) }
      Promise.resolve(reqP).then(function (res) {
        if (closed) return
        if (!res || !res.ok || res.dropped) return
        if (!tracker.accept(res.requestId != null ? res.requestId : rid)) return
        if (previewId !== rid) return
        var t = String(res.text || '').trim()
        if (t) { interim = t; markMsg(t) }
      }).catch(function () { /* preview 失败静默，final 负责提示「听不清」 */ })
    }
    // 误切恢复（§5.1 第 2 条）：mergeTranscript/shouldMerge 已按 src/speech/asr.js 同语义内联并提供 VM 测试；
    // pending-turn 1.5s 合并尚未接线（避免已 deliverText 的首段被二次提交造成重复 turn），见交付说明 deferred。
    function sendFinal() {
      var fin = collector.finish()
      collector.reset()
      var samples = downsampleTo16k(fin.samples, 16000)
      var wav = encodeWav(samples, 16000)
      var audio = bytesToBase64(wav)
      var rid = tracker.next()
      // M6-1b N-1：seq 不在发起 ASR 时消耗（空文本/dropped/失败 final 不占号）；
      // 在响应有效且即将 deliverText 时按交付顺序取号，保证同页面发出的 /voice/say 序号连续无缺口。
      previewId = null
      interim = ''
      var turnBefore = typeof o.currentTurn === 'function' ? o.currentTurn() : undefined
      // M6-1 X3：VAD 判停/发送 final ASR 请求时记下语音终点时刻 t0（回执后随交付一起传给 /voice/say）。
      var t0 = Date.now()
      // WP-B（§4.4）：构造说话对象声学证据；可选 provider 探测与 ASR 并发，最多等 150ms，失败/超时保持 null/false。
      var addresseeBase = {
        inCall: (typeof herCallOn === 'function' ? herCallOn() === true : false),
        duringPlayback: (typeof o.isPlayback === 'function' ? o.isPlayback() === true : false),
        speechMs: Math.round((samples.length / 16000) * 1000),
        ownerScore: null,
        wakeWord: false,
      }
      var addresseeP
      try { addresseeP = collectAddresseeEvidence(samples, addresseeBase, o) } catch (e) { addresseeP = Promise.resolve(normalizeAddresseeEvidence(null, addresseeBase)) }
      if (typeof o.onPhase === 'function') o.onPhase('thinking')
      markMsg('识别中…')
      var payload = { audio: audio, isFinal: true, requestId: rid, session: session, clientMode: 'worklet' }
      var reqP
      try { reqP = postAsr(payload) } catch (err) { reqP = Promise.reject(err) }
      Promise.resolve(reqP).then(function (res) {
        if (closed) return
        if (!res || !res.ok) {
          markMsg(asrErrorText(res))
          return
        }
        if (res.dropped) return
        var acceptedRid = res.requestId != null ? res.requestId : rid
        if (!tracker.accept(acceptedRid)) return
        var t = String(res.text || '').trim()
        if (t) {
          // WP-B：等证据 promise（无 provider 同步 resolve；最多 150ms）；closed 后不交付。
          // M6-1b N-1：只在真正交付 /voice/say 时消耗 seq（交付顺序自增，空/dropped/error/tracker 拒绝/closed 都不占号）。
          Promise.resolve(addresseeP).catch(function () { return normalizeAddresseeEvidence(null, addresseeBase) }).then(function (ev) {
            if (closed) return
            var seq = nextFinalSeq()
            deliverText(t, turnBefore, { t0: t0, utteranceId: 'u-' + epoch + '-' + acceptedRid, seq: seq, epoch: epoch, addressee: ev })
          })
        } else if (res.code === 'E_TIMEOUT_UPSTREAM') markMsg(asrErrorText(res))
      }).catch(function (e) {
        if (closed) return
        markMsg('语音失败：' + String((e && e.message) || e))
      })
    }
    function handleEvent(ev) {
      if (!ev || !ev.type) return
      if (ev.type === 'preview') {
        sendPreview()
      } else if (ev.type === 'reopen') {
        if (previewId !== null) invalidatePreview()
        previewId = null
        interim = ''
        markMsg('')
      } else if (ev.type === 'final') {
        sendFinal()
      } else if (ev.type === 'discard') {
        collector.reset()
        interim = ''
        if (previewId !== null) invalidatePreview()
        previewId = null
        markMsg('')
      }
    }
    function onMessage(ev) {
      if (closed) return
      var data = ev && ev.data
      if (!data) return
      var now = nowFn()
      var playback = typeof o.isPlayback === 'function' ? o.isPlayback() === true : false
      if (o.barge) {
        if (playback) {
          if (typeof o.barge.warmingUp === 'function' && o.barge.warmingUp(now)) return
          var bargeVoiced = (Number(data.rms) || 0) >= (o.duringSpeech || 0.09)
          if (suppressOther) {
            // 旁人段已取消：不再驱动 base 状态机/探测，直到静音帧（或退出播放）复位。
            if (!bargeVoiced) resetGateSegment()
          } else {
            var bev = o.barge.frame({ now: now, voiced: bargeVoiced, speaking: true })
            if (bargeVoiced) {
              appendGateSamples(data.samples)
              maybeStartGateProbe()
            }
            handleBargeEvent(bev)
            if (!bargeVoiced) resetGateSegment()
          }
        } else {
          resetGateSegment()
          if (typeof o.barge.reset === 'function') o.barge.reset()
        }
      }
      var samples = data.samples
      var rms = Number(data.rms)
      if (!Number.isFinite(rms)) rms = 0
      var voiced = rms >= (playback ? (o.duringSpeech || 0.09) : (o.threshold || 0.045))
      var prevSegments = machine.stats().segments
      var wasActive = machine.active()
      var events = machine.feed({ now: now, voiced: voiced })
      var started = machine.stats().segments > prevSegments
      // F2：collector 只保留当前段的 PCM。空闲帧不推；段起点（idle→speaking 第一帧）清空重来。
      if (started) {
        if (wasActive) {
          // 同一帧里旧段结束（final/discard）并开始新段：旧段先消费本帧尾部样本，再为新段清空重来。
          if (samples && samples.length) collector.push(samples)
          for (var j = 0; j < events.length; j += 1) handleEvent(events[j])
          collector.reset()
          if (samples && samples.length) collector.push(samples)
        } else {
          collector.reset()
          if (samples && samples.length) collector.push(samples)
          for (var k = 0; k < events.length; k += 1) handleEvent(events[k])
        }
      } else {
        if (wasActive && samples && samples.length) collector.push(samples)
        for (var i = 0; i < events.length; i += 1) handleEvent(events[i])
      }
    }
    var blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
    url = URL.createObjectURL(blob)
    return actx.audioWorklet.addModule(url).then(function () {
      if (closed) { try { URL.revokeObjectURL(url) } catch (e) {} throw new Error('closed') }
      srcNode = actx.createMediaStreamSource(stream)
      node = new AudioWorkletNode(actx, WORKLET_PROCESSOR_NAME)
      node.port.onmessage = onMessage
      srcNode.connect(node)
      try { node.connect(actx.destination) } catch (e) {}
      if (typeof window !== 'undefined') {
        window.__lysmorAsrMode = 'worklet'
        window.__lysmorAsrDecodeMs = 0
      }
      return {
        mode: 'worklet',
        node: node,
        collector: collector,
        machine: machine,
        tracker: tracker,
        close: function () {
          if (closed) return
          closed = true
          resetGateSegment()
          previewId = null
          try { if (node && node.port) node.port.onmessage = null } catch (e) {}
          try { if (node && node.disconnect) node.disconnect() } catch (e) {}
          try { if (srcNode && srcNode.disconnect) srcNode.disconnect() } catch (e) {}
          try { if (url) URL.revokeObjectURL(url) } catch (e) {}
          collector.reset()
        },
      }
    }, function (err) {
      closed = true
      try { if (url) URL.revokeObjectURL(url) } catch (e) {}
      throw err
    })
  }
  // ==== M5 worklet engine end ====


  function useFetch(url, intervalMs) {
    var s0 = react.useState({ data: null, error: null, loading: true, at: 0 })
    var st = s0[0]; var setSt = s0[1]
    var tick = react.useState(0)
    react.useEffect(function () {
      var stop = false
      function go() {
        setSt(function (old) { return { data: old.data, error: old.error, loading: old.data == null, at: old.at } })
        fetchJson(url).then(function (d) {
          if (stop) return
          if (d && d.ok) setSt({ data: d, error: null, loading: false, at: Date.now() })
          else setSt({ data: d || null, error: (d && d.error) || '数据路由返回异常', loading: false, at: Date.now() })
        }).catch(function (e) {
          if (!stop) setSt(function (old) { return { data: old.data, error: String((e && e.message) || e), loading: false, at: Date.now() } })
        })
      }
      go()
      var t = intervalMs ? setInterval(go, intervalMs) : null
      return function () { stop = true; if (t) clearInterval(t) }
    }, [url, intervalMs, tick[0]])
    return { data: st.data, error: st.error, loading: st.loading, at: st.at, reload: function () { tick[1](function (n) { return n + 1 }) } }
  }
  function useJsonPost() {
    var s = react.useState({ busy: false, out: null })
    return {
      busy: s[0].busy,
      out: s[0].out,
      run: function (url, body, label) {
        s[1]({ busy: true, out: (label || '') + '…' })
        return postJson(url, body).then(function (r) {
          s[1]({ busy: false, out: (label || '') + (r && r.ok ? ' 成功' : ' 失败：' + ((r && r.error) || '未知')) })
          return r
        }).catch(function (e) {
          s[1]({ busy: false, out: (label || '') + ' 失败：' + String((e && e.message) || e) })
          return { ok: false, error: String((e && e.message) || e) }
        })
      },
    }
  }

  // ---------------- M4-5：系统健康 / 打点 / 通话线 的容错读法（§5.11 / S-17 / S-35） ----------------
  function healthStatusOf(d) {
    if (!d || typeof d !== 'object') return null
    var st = typeof d.status === 'string' ? d.status : ''
    return (st === 'ok' || st === 'degraded' || st === 'failed' || st === 'unknown') ? st : null
  }
  function asList(v) { return Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]) }
  function listItemText(x) {
    if (x == null) return ''
    if (typeof x === 'string') return x
    if (typeof x === 'object') return text(x.face || x.name || x.code || x.reason || x.detail || x.message || JSON.stringify(x))
    return String(x)
  }
  function listText(v) { return asList(v).map(listItemText).filter(Boolean) }
  // 打点（M4-5 I-3）：/sys/timings 与 /voice/timings 是同一 handler、同形状：
  //   { recent:[{stage,ms,ts}] 最近 10 条, stages:{stage:{n,p50,p95,p99,min,max,last}}, context }。
  // recent 优先取最近 5 条；无 recent（旧服务/空样本）时回退 stages.last 作「阶段打点」，不冒充最近样本。
  function timingsRecentList(d) {
    if (!d) return []
    if (Array.isArray(d)) return d
    return Array.isArray(d.recent) ? d.recent : []
  }
  function hasRecentTimings(d) { return timingsRecentList(d).length > 0 }
  function extractTimings(d) {
    var arr = timingsRecentList(d)
    if (arr.length) {
      return arr.slice(-5).map(function (e) {
        if (!e || typeof e !== 'object') return { name: '—', ms: '—', at: '' }
        var name = e.stage != null ? e.stage : (e.name != null ? e.name : '—')
        var ms = e.ms != null ? e.ms : (e.durationMs != null ? e.durationMs : null)
        var at = e.ts != null ? e.ts : (e.at != null ? e.at : '')
        return { name: text(name), ms: isNum(ms) ? ms : (ms == null ? '—' : text(ms)), at: at }
      })
    }
    if (d && d.stages && typeof d.stages === 'object') {
      return Object.keys(d.stages).slice(0, 5).map(function (k) {
        var s = d.stages[k] || {}
        var ms = s.last != null ? s.last : (s.p50 != null ? s.p50 : null)
        return { name: k, ms: isNum(ms) ? ms : '—', at: '' }
      })
    }
    return []
  }
  function extractTimingStages(d) {
    if (!d || !d.stages || typeof d.stages !== 'object') return []
    return Object.keys(d.stages).slice(0, 5).map(function (k) {
      var s = d.stages[k] || {}
      return { name: k, n: isNum(s.n) ? s.n : null, p50: isNum(s.p50) ? s.p50 : null, p95: isNum(s.p95) ? s.p95 : null }
    })
  }
  function fmtClock(v) {
    if (v == null || v === '') return '—'
    var t = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v)
    if (!isFinite(t)) return String(v)
    var d = new Date(t)
    return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2)
  }
  // 通话线 T 不可用判定：请求失败/非 ok/显式降级；或已启用但探针失败退回 O4。talk 未启用不算故障。
  function talkStateUnavailable(d) {
    if (!d || typeof d !== 'object') return true
    if (d.ok === false) return true
    if (d.available === false || d.unavailable === true) return true
    if (d.status === 'failed' || d.status === 'error' || d.status === 'unavailable') return true
    if (d.degraded === true) return true
    var checks = (d.probes && Array.isArray(d.probes.checks)) ? d.probes.checks : (Array.isArray(d.checks) ? d.checks : [])
    var checkFailed = checks.some(function (c) { return c && c.ok === false })
    if (d.enabled === true && (d.fallback === true || d.carrier === 'O4' || checkFailed)) return true
    if (d.enabled !== false && checkFailed) return true
    return false
  }
  var HEALTH_LABEL = { ok: '正常', degraded: '降级', failed: '失败', unknown: '未知' }
  var HEALTH_TONE = { ok: 'ok', degraded: 'warn', failed: 'bad', unknown: 'mute' }

  // ---------------- 视觉系统（只用宿主 token，不写死浅/深色） ----------------
  var CSS = [
    '.lx{position:absolute;inset:0;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-base,rgba(0,0,0,0));color:var(--dsw-alias-label-primary,#202124);font-size:13px;line-height:1.55}',
    '.lx *{box-sizing:border-box}',
    '.lx-head{flex:none;display:flex;align-items:center;gap:10px;padding:10px 14px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.10));min-height:52px}',
    '.lx-mark{width:28px;height:28px;border-radius:9px;display:flex;align-items:center;justify-content:center;flex:none;background:linear-gradient(145deg,color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 24%,transparent),color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 8%,transparent));color:var(--dsw-alias-brand-primary,#1c6f66)}',
    '.lx-title{display:flex;flex-direction:column;min-width:0;gap:1px}',
    '.lx-title b{font-size:13px;font-weight:650;letter-spacing:.01em;white-space:nowrap}',
    '.lx-title span{font-size:11px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.45));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.lx-head-right{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none}',
    '.lx-nav{flex:none;display:flex;flex-wrap:wrap;gap:2px;padding:6px 12px 8px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));overflow-x:auto}',
    '.lx-nav button{appearance:none;border:0;background:none;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.45));font:inherit;font-size:12px;padding:4px 9px;border-radius:7px;cursor:pointer;white-space:nowrap}',
    '.lx-nav button:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06));color:var(--dsw-alias-label-primary,#202124)}',
    '.lx-nav button.on{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 12%,transparent);color:var(--dsw-alias-brand-primary,#1c6f66);font-weight:600}',
    '.lx-body{flex:1;min-height:0;overflow-y:auto;padding:14px 14px 40px;display:flex;flex-direction:column;gap:12px}',
    '.lx-body::-webkit-scrollbar{width:8px}.lx-body::-webkit-scrollbar-thumb{background:var(--dsw-alias-scrollbar-bg-l2,rgba(0,0,0,.18));border-radius:4px}',
    '.lx-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:12px}',
    '.lx-grid.two{grid-template-columns:repeat(auto-fit,minmax(260px,1fr))}',
    '.lx-card{background:var(--dsw-alias-card-fill,var(--dsw-alias-fill-l1,rgba(0,0,0,.025)));border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.09));border-radius:12px;padding:12px 14px;min-width:0;display:flex;flex-direction:column;gap:10px}',
    '.lx-card>h4{margin:0;font-size:11px;font-weight:600;letter-spacing:.09em;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.42));display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
    '.lx-card h5{margin:0;font-size:12px;font-weight:600}',
    '.lx-hero{display:flex;align-items:center;gap:13px;min-width:0}',
    '.lx-orb{width:44px;height:44px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:17px;color:#fff;background:radial-gradient(circle at 35% 30%,#8ee7d7,#2b7a6e 60%,#173b36);box-shadow:0 0 0 1px rgba(255,255,255,.28) inset,0 8px 22px rgba(32,120,108,.18)}',
    '.lx-hero .hx{display:flex;flex-direction:column;gap:2px;min-width:0}',
    '.lx-hero b{font-size:15px;font-weight:650}.lx-hero span{font-size:11.5px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.45));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lx-pill{display:inline-flex;align-items:center;gap:5px;height:21px;padding:0 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.14));font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.62));white-space:nowrap}',
    '.lx-pill.ok{color:#1a7f37;border-color:rgba(26,127,55,.32);background:rgba(26,127,55,.08)}',
    '.lx-pill.warn{color:#9a6700;border-color:rgba(154,103,0,.32);background:rgba(154,103,0,.08)}',
    '.lx-pill.bad{color:#b42318;border-color:rgba(180,35,24,.30);background:rgba(180,35,24,.07)}',
    '.lx-pill.mute{color:#57606a;border-color:rgba(87,96,106,.30);background:rgba(87,96,106,.08)}',
    '.lx-dot{width:7px;height:7px;border-radius:50%;background:#8a8f98;display:inline-block;flex:none}',
    '.lx-dot.ok{background:#2da44e}.lx-dot.warn{background:#d29922}.lx-dot.bad{background:#d1242f}',
    '.lx-metric{display:flex;flex-direction:column;gap:2px;min-width:0}',
    '.lx-metric .n{font-size:21px;font-weight:650;line-height:1.2;font-variant-numeric:tabular-nums;letter-spacing:-.01em}',
    '.lx-metric .n.sm{font-size:14px;letter-spacing:0;font-weight:600}',
    '.lx-metric .k{font-size:11px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
    '.lx-metric .s{font-size:10.5px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.4));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.lx-bars{display:flex;flex-direction:column;gap:7px}',
    '.lx-bar{display:grid;grid-template-columns:92px 1fr 42px;align-items:center;gap:8px;font-size:11px}',
    '.lx-bar .lb{color:var(--dsw-alias-label-secondary,rgba(0,0,0,.62));white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.lx-bar .tr{height:5px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(0,0,0,.08));overflow:hidden}',
    '.lx-bar .fl{height:100%;border-radius:999px;background:linear-gradient(90deg,color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 70%,#8fdcca),var(--dsw-alias-brand-primary,#2f8f83))}',
    '.lx-bar .v{text-align:right;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.62))}',
    '.lx-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column}',
    '.lx-list li{display:flex;gap:8px;align-items:flex-start;padding:7px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.07));font-size:12px;line-height:1.55;min-width:0}',
    '.lx-list li:last-child{border-bottom:0;padding-bottom:0}',
    '.lx-list .tm{margin-left:auto;flex:none;font-size:10.5px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.38))}',
    '.lx-list .grow{min-width:0;overflow-wrap:anywhere}',
    '.lx-empty{display:flex;flex-direction:column;gap:4px;align-items:flex-start;padding:12px 14px;border:1px dashed var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:10px}',
    '.lx-empty b{font-size:12px;font-weight:600}.lx-empty span{font-size:11px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.44));line-height:1.6;word-break:break-all}',
    '.lx-note{font-size:11px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.44));line-height:1.65}',
    '.lx-note code,.lx-code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.62));word-break:break-all}',
    '.lx-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}',
    '.lx-btn{appearance:none;height:26px;padding:0 10px;border-radius:7px;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16));background:var(--dsw-alias-fill-l1,rgba(0,0,0,.03));color:var(--dsw-alias-label-primary,#202124);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}',
    '.lx-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}.lx-btn:disabled{opacity:.45;cursor:default}',
    '.lx-btn.primary{background:var(--dsw-alias-button-primary-fill,#2f6f65);color:var(--dsw-alias-label-on-color,#fff);border-color:transparent;font-weight:600}',
    '.lx-btn.ghost{border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
    '.lx-btn.danger{color:#b42318;border-color:rgba(180,35,24,.36);background:rgba(180,35,24,.06)}',
    '.lx-input,.lx-select,.lx-area{width:100%;border:1px solid var(--dsw-alias-border-l2,rgba(0,0,0,.16));border-radius:8px;background:var(--dsw-alias-bg-base,rgba(255,255,255,.7));color:var(--dsw-alias-label-primary,#202124);font:inherit;font-size:12px;padding:6px 9px;outline:none}',
    '.lx-area{resize:vertical;min-height:74px;line-height:1.55}.lx-input:focus,.lx-area:focus,.lx-select:focus{border-color:var(--dsw-alias-brand-primary,#2f8f83)}',
    '.lx-field{display:flex;flex-direction:column;gap:4px;margin:9px 0}',
    '.lx-field .lb{font-size:11.5px;font-weight:600}.lx-field .ds{font-size:10.5px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.44));line-height:1.55}',
    '.lx-table{width:100%;border-collapse:collapse;font-size:11.5px}',
    '.lx-table th{text-align:left;font-weight:600;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.42));font-size:10.5px;padding:0 8px 6px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.1))}',
    '.lx-table td{padding:6px 8px 6px 0;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.06));vertical-align:top;overflow-wrap:anywhere}',
    '.lx-table tr:last-child td{border-bottom:0;padding-bottom:0}',
    '.lx-tabs{display:flex;gap:4px;flex-wrap:wrap}',
    '.lx-tabs button{appearance:none;border:1px solid transparent;background:transparent;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.46));font:inherit;font-size:11.5px;padding:3px 8px;border-radius:999px;cursor:pointer}',
    '.lx-tabs button.on{border-color:var(--dsw-alias-brand-primary,#2f8f83);color:var(--dsw-alias-brand-primary,#1c6f66);background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 9%,transparent);font-weight:600}',
    '.lx-canvas{width:100%;height:auto;display:block;border-radius:10px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:#0d141b}',
    '.lx-stage{position:relative;width:100%;min-height:190px;border-radius:12px;overflow:hidden;background:radial-gradient(circle at 50% 20%,#163a44,#0a1016 70%);display:flex;align-items:center;justify-content:center;flex-direction:column;gap:7px;color:#cfe9e4;text-align:center;padding:16px}',
    '.lx-stage .st-title{font-size:13px;font-weight:650;color:#eaf7f4}.lx-stage .st-sub{font-size:11px;color:#8fb9b1;line-height:1.6;max-width:440px;word-break:break-all}',
    '.lx-stage .st-orb{width:68px;height:68px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#9be9d8,#2f7d70 60%,#12332f);box-shadow:0 0 38px rgba(80,220,190,.25)}',
    '.lx-gal{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:10px}',
    '.lx-gal figure{margin:0;display:flex;flex-direction:column;gap:5px;min-width:0}',
    '.lx-gal img{width:100%;aspect-ratio:1/1;object-fit:cover;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:rgba(0,0,0,.04)}',
    '.lx-gal figcaption{font-size:10.5px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.44));overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lx-codebox{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;line-height:1.65;background:rgba(0,0,0,.04);border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));border-radius:8px;padding:8px 10px;white-space:pre-wrap;word-break:break-all;max-height:220px;overflow:auto}',
    '.lx-chat{display:flex;flex-direction:column;gap:8px;max-height:46vh;overflow:auto;padding-right:2px}',
    '.lx-msg{display:flex;flex-direction:column;gap:2px;max-width:92%}',
    '.lx-msg .who{font-size:10px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.4))}',
    '.lx-msg .bub{padding:7px 10px;border-radius:10px;background:var(--dsw-alias-fill-l1,rgba(0,0,0,.04));border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));font-size:12.5px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.lx-msg.assistant .bub{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 8%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-brand-primary,#2f8f83) 20%,transparent)}',
    '.lx-msg.stream .bub{opacity:.82}',
    '.lx-msg .meta{font-size:10px;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.35))}',
    '.lx-compose{display:flex;gap:7px;align-items:flex-end}.lx-compose .lx-area{min-height:42px;max-height:120px}',
    '.lx-ring{width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:650;font-variant-numeric:tabular-nums;background:conic-gradient(var(--dsw-alias-brand-primary,#2f8f83) calc(var(--p,0)*1%),var(--dsw-alias-fill-l2,rgba(0,0,0,.08)) 0);position:relative;color:var(--dsw-alias-label-primary,#202124)}',
    '.lx-ring:before{content:"";position:absolute;inset:6px;border-radius:50%;background:var(--dsw-alias-bg-base,#fff)}',
    '.lx-ring>span{position:relative;z-index:1}',
    '.lx-tags{display:flex;flex-wrap:wrap;gap:4px}',
    '.lx-tag{display:inline-block;padding:1px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.12));background:rgba(0,0,0,.02);font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
    '.lx-split{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:620px){.lx-split{grid-template-columns:1fr}}',
    '.lx-svc{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:6px}',
    '.lx-svc .sv{display:flex;align-items:center;gap:6px;padding:5px 7px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.09));font-size:10.5px;min-width:0}',
    '.lx-svc .sv b{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.lx-svc .sv span{margin-left:auto;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.4));flex:none}',
    '.lx-pet-wrap{display:flex;align-items:center;justify-content:center;min-height:170px;border-radius:12px;background:var(--dsw-alias-fill-l1,rgba(0,0,0,.035));border:1px solid var(--dsw-alias-border-l1,rgba(0,0,0,.08));padding:8px}',
    '.lx-pet-svg{width:150px;height:170px;display:block}',
    '.lysmor-trigger{color:var(--dsw-alias-label-secondary);font-weight:500;appearance:none;border:0;background:none;font:inherit;cursor:pointer;display:inline-flex;align-items:center;gap:5px;padding:2px 6px;border-radius:6px}',
    '.lysmor-trigger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.06))}',
    '.lysmor-trigger[data-on=true]{color:var(--dsw-alias-state-business-primary,#2f6f65);background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#2f6f65) 12%,transparent)}',
    '.lysmor-entry-icon{display:inline-flex;width:15px;height:15px;align-items:center;justify-content:center}',
    '.lh-pop{z-index:60;width:244px;flex-direction:column;padding:0;overflow:hidden;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.10));background:var(--dsw-alias-bg-base,#fff);box-shadow:0 1px 2px rgba(16,20,24,.04),0 2px 8px rgba(16,20,24,.05),0 18px 40px -18px rgba(16,20,24,.30);color:var(--dsw-alias-label-primary,#1b1f23);font-size:11px;pointer-events:auto}',
    '.lh-scene{position:relative;height:210px;overflow:hidden;background-color:var(--dsw-alias-bg-base,#fff);background-image:radial-gradient(120% 92% at 50% -6%,color-mix(in srgb,var(--dsw-alias-label-primary,#1b1f23) 6%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-label-primary,#1b1f23) 2%,transparent) 46%,transparent 70%)}',
    '.lh-stagewrap{position:relative;width:100%;height:100%;overflow:hidden;user-select:none;touch-action:none;cursor:grab}',
    '.lh-scene .lh-stagewrap{position:absolute;left:0;top:0;border:0;border-radius:0;background:none}',
    '.lh-fig{width:100%;height:100%}',
    '.lh-stage{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center}',
    '.lh-stage-off{width:100%;height:100%}',
    '.lh-canvas{width:100%;height:100%;display:block}',
    '.lh-fallback{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;padding:0 10px 18px}',
    '.lh-fallback .lx-pet-svg{width:88px;height:100px}',
    '.lh-note{font-size:9.5px;color:var(--dsw-alias-label-tertiary,rgba(18,20,23,.46));line-height:1.5;text-align:center;word-break:break-all}',
    '.lh-top{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:6px;padding:9px 11px 20px;background:linear-gradient(180deg,color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 96%,transparent) 0%,color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 66%,transparent) 58%,transparent 100%);pointer-events:none}',
    '.lh-dot{width:5px;height:5px;border-radius:50%;background:#2da44e;box-shadow:0 0 0 2px rgba(45,164,78,.16);flex:none}',
    '.lh-dot.off{background:var(--dsw-alias-label-tertiary,rgba(18,20,23,.36))}',
    '.lh-name{font-size:12px;font-weight:600;letter-spacing:.01em;color:var(--dsw-alias-label-primary,#1b1f23)}',
    '.lh-sub{font-size:9.5px;color:var(--dsw-alias-label-secondary,rgba(18,20,23,.58));flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lh-x{appearance:none;border:0;background:none;color:var(--dsw-alias-label-tertiary,rgba(18,20,23,.42));cursor:pointer;font-size:11px;line-height:1;padding:3px 4px;border-radius:6px;pointer-events:auto;opacity:0;transition:opacity .16s ease,background .16s ease,color .16s ease}',
    '.lh-pop:hover .lh-x,.lh-call:hover .lh-x{opacity:1}',
    '.lh-x:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(18,20,23,.07));color:var(--dsw-alias-label-primary,#1b1f23)}',
    '.lh-bubble{position:absolute;left:50%;bottom:84px;transform:translateX(-50%);max-width:88%;padding:5px 9px;border-radius:9px;background:var(--dsw-alias-bg-base,#fff);border:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.10));box-shadow:0 6px 16px -8px rgba(16,20,24,.28);color:var(--dsw-alias-label-primary,#1b1f23);font-size:10.5px;line-height:1.45;pointer-events:none}',
    '.lh-caption{position:absolute;left:0;right:0;bottom:0;padding:28px 12px 11px;background:linear-gradient(0deg,var(--dsw-alias-bg-base,#fff) 8%,color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 86%,transparent) 54%,transparent 100%)}',
    '.lh-act{font-size:10.5px;color:var(--dsw-alias-label-secondary,rgba(18,20,23,.66));line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}',
    '.lh-stats{display:flex;gap:12px;margin-top:8px}',
    '.lh-stat{flex:1;min-width:0;display:flex;flex-direction:column;gap:4px}',
    '.lh-stat .k{font-size:8.5px;color:var(--dsw-alias-label-tertiary,rgba(18,20,23,.48));white-space:nowrap;overflow:hidden;text-overflow:ellipsis;letter-spacing:.02em}',
    '.lh-stat .t{height:2px;border-radius:999px;background:var(--dsw-alias-fill-l2,rgba(18,20,23,.10));overflow:hidden}',
    '.lh-stat .f{display:block;height:100%;border-radius:999px;background:color-mix(in srgb,var(--dsw-alias-label-primary,#1b1f23) 82%,transparent);transition:width .3s ease}',
    '.lh-dock{display:flex;align-items:center;justify-content:center;gap:6px;padding:8px 10px 10px;border-top:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.08))}',
    '.lh-ico{appearance:none;width:30px;height:30px;border-radius:9px;border:0;background:transparent;color:var(--dsw-alias-label-secondary,rgba(18,20,23,.62));display:flex;align-items:center;justify-content:center;cursor:pointer;padding:0;font:inherit;transition:background .16s ease,color .16s ease}',
    '.lh-ico:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(18,20,23,.07));color:var(--dsw-alias-label-primary,#1b1f23)}',
    '.lh-ico[data-on=true]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 12%,transparent);color:var(--dsw-alias-state-business-primary,#4176e6)}',
    '.lh-ico:disabled{opacity:.38;cursor:default}',
    '.lh-ico svg{width:15px;height:15px;display:block}',
    '.lh-toast{padding:7px 12px 8px;font-size:9.5px;color:var(--dsw-alias-label-secondary,rgba(18,20,23,.60));line-height:1.45;border-top:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.06));word-break:break-all}',
    '.lh-call{position:fixed;z-index:70;pointer-events:auto;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.10));background:var(--dsw-alias-bg-base,#fff);box-shadow:0 2px 8px rgba(16,20,24,.05),0 24px 52px -20px rgba(16,20,24,.32);color:var(--dsw-alias-label-primary,#1b1f23);overflow:hidden;font-size:11px}',
    '.lh-call-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.08))}',
    '.lh-call-title{font-size:12px;font-weight:600;letter-spacing:.01em;color:var(--dsw-alias-label-primary,#1b1f23)}',
    '.lh-callbar{display:flex;align-items:center;gap:8px;margin:0 10px 8px;padding:6px 8px 6px 10px;border-radius:12px;background:var(--dsw-alias-fill-l2,rgba(0,0,0,.04));font-size:12px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
    '.lh-callbar .lh-call-txt{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lh-callbar .lh-call-warn{flex:none;font-size:10px;padding:1px 6px;border-radius:6px;color:#b42318;border:1px solid rgba(180,35,24,.30);background:rgba(180,35,24,.07);white-space:nowrap}',
    '.lh-call-time{font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary,rgba(0,0,0,.45))}',
    '.lh-call-end{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:50%;border:0;cursor:pointer;color:#fff;background:#e5484d;flex:none}',
    '.lh-call-end:hover{background:#d93d42}',
    '.lh-call-end svg{width:15px;height:15px}',
    '.lh-call-dot{width:7px;height:7px;border-radius:50%;background:#34c759;flex:none;animation:lh-call-pulse 1.4s ease-in-out infinite}',
    '.lh-call-dot[data-phase="thinking"]{background:#f5a524}',
    '.lh-call-dot[data-phase="speaking"]{background:#3b82f6}',
    '@keyframes lh-call-pulse{0%,100%{opacity:1}50%{opacity:.35}}',
    '.lh-call-stage{position:relative;width:100%;aspect-ratio:4/5;min-height:280px;overflow:hidden;background:radial-gradient(120% 90% at 50% 20%,rgba(122,170,255,.16),transparent 70%),var(--dsw-alias-bg-base,#fff)}',
    '.lh-call-stage canvas{width:100%!important;height:100%!important}',
    '.lh-call-me{position:absolute;right:10px;bottom:10px;width:88px;height:66px;object-fit:cover;border-radius:10px;border:1px solid rgba(255,255,255,.24);background:#000;z-index:2}',
    '.lh-call-state{font-size:9.5px;color:var(--dsw-alias-label-secondary,rgba(18,20,23,.58));flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.lh-call-stage{position:relative;height:296px;overflow:hidden;background-color:var(--dsw-alias-fill-l1,rgba(18,20,23,.03));background-image:radial-gradient(120% 92% at 50% -6%,color-mix(in srgb,var(--dsw-alias-label-primary,#1b1f23) 5%,transparent) 0%,transparent 66%)}',
    '.lh-call-stage .lh-stagewrap{position:absolute;left:0;top:0;border:0;border-radius:0;background:none}',
    '.lh-call-pip{position:absolute;right:10px;bottom:10px;width:116px;height:87px;border-radius:10px;object-fit:cover;border:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.12));box-shadow:0 8px 20px -8px rgba(16,20,24,.35);background:var(--dsw-alias-fill-l1,rgba(18,20,23,.06));z-index:2}',
    '.lh-call-status{position:absolute;left:10px;bottom:10px;right:136px;display:flex;flex-direction:column;gap:5px;pointer-events:none;z-index:2}',
    '.lh-call-line{font-size:10px;line-height:1.45;color:var(--dsw-alias-label-primary,#1b1f23);padding:6px 9px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 92%,transparent);border:1px solid var(--dsw-alias-border-l1,rgba(18,20,23,.08));align-self:flex-start;max-width:100%;word-break:break-all}',
    '.lh-call-ctl{display:flex;align-items:center;gap:8px;padding:10px 12px 12px}',
    '.lh-call-btn{appearance:none;flex:1;min-width:0;height:30px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,rgba(18,20,23,.14));background:var(--dsw-alias-fill-l1,rgba(18,20,23,.03));color:var(--dsw-alias-label-primary,#1b1f23);font:inherit;font-size:10.5px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background .16s ease,border-color .16s ease,color .16s ease}',
    '.lh-call-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(18,20,23,.07))}',
    '.lh-call-btn[data-on=true]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 12%,transparent);border-color:color-mix(in srgb,var(--dsw-alias-state-business-primary,#4176e6) 38%,transparent);color:var(--dsw-alias-state-business-primary,#4176e6)}',
    '.lh-call-btn.danger{background:rgba(200,60,55,.08);border-color:rgba(200,60,55,.28);color:#b23a34}',
    '.lh-call-btn.danger:hover:not(:disabled){background:rgba(200,60,55,.14)}',
    '.lh-call-btn:disabled{opacity:.38;cursor:default}',
    '.lx-live{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-secondary,rgba(0,0,0,.6))}',
    '.lx-live .dot{width:7px;height:7px;border-radius:50%;background:#8a8f98}.lx-live .dot.on{background:#2da44e;box-shadow:0 0 0 3px rgba(45,164,78,.14)}',
    '.lx-video{width:100%;aspect-ratio:4/3;border-radius:10px;background:#0b1015;object-fit:cover;display:block}',
    '.lx-hidden{display:none!important}',
  ].join('')
  var CSS_TAG = 'dsh-lysmor-companion/client/workbench.v1.css'
  if (typeof document !== 'undefined') {
    var old = document.querySelector('style[data-plugin-css=' + JSON.stringify(CSS_TAG) + ']')
    if (!old) { var st = document.createElement('style'); st.dataset.pluginCss = CSS_TAG; st.textContent = CSS; document.head.appendChild(st) }
  }

  function LysmorIcon(props) {
    var size = (props && props.size) || 16
    return jsx('svg', { viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor', strokeWidth: '1.5', strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, [
      jsx('path', { key: 'a', d: 'M2.2 9.2c1.5-3.6 4.3-5.6 6.6-5.6 2.3 0 4.3 1.7 5.2 3.6' }),
      jsx('path', { key: 'b', d: 'M13.8 9.2c-1.5 3.6-4.3 5.6-6.6 5.6-2.3 0-4.3-1.7-5.2-3.6' }),
      jsx('circle', { key: 'c', cx: '11.2', cy: '5.5', r: '0.9', fill: 'currentColor', stroke: 'none' }),
    ])
  }

  // ---------------- 通用展示组件 ----------------
  function Card(props) {
    var kids = []
    if (props.title) kids.push(jsx('h4', { key: 'h' }, [jsx('span', { key: 't' }, props.title), props.badge || null, props.right || null]))
    else if (props.right) kids.push(jsx('div', { key: 'h', className: 'lx-row' }, props.right))
    var ch = props.children
    if (Array.isArray(ch)) { ch.forEach(function (c, i) { if (c != null && c !== false) kids.push(c) }) }
    else if (ch != null && ch !== false) { kids.push(ch) }
    return jsx('section', { className: cls('lx-card', props.className), 'data-card': props.title || undefined }, kids)
  }
  function Pill(props) {
    var attrs = { className: cls('lx-pill', props.tone) }
    Object.keys(props || {}).forEach(function (k) { if (k.indexOf('data-') === 0) attrs[k] = props[k] })
    return jsx('span', attrs, [props.dot ? jsx('i', { key: 'd', className: cls('lx-dot', props.tone) }) : null, jsx('span', { key: 't' }, props.children)])
  }
  function Empty(props) { return jsx('div', { className: 'lx-empty' }, [jsx('b', { key: 'b' }, props.title), props.hint ? jsx('span', { key: 'h' }, props.hint) : null, props.path ? jsx('span', { key: 'p', className: 'lx-code' }, '来源：' + props.path) : null]) }
  function Bar(props) {
    var v = isNum(props.value) ? props.value : 0
    return jsx('div', { className: 'lx-bar', title: props.title || (props.label + ' = ' + v) }, [
      jsx('div', { key: 'l', className: 'lb' }, props.label),
      jsx('div', { key: 't', className: 'tr' }, jsx('div', { className: 'fl', style: { width: pct(v / (props.max || 1)) + '%' } })),
      jsx('div', { key: 'v', className: 'v' }, props.fmt ? props.fmt(v) : nfmt(v)),
    ])
  }
  function Ring(props) { return jsx('div', { className: 'lx-ring', style: { '--p': pct(props.value) }, title: props.title || '' }, jsx('span', {}, props.label || (pct(props.value) + '%'))) }
  function Metric(props) {
    return jsx('div', { className: 'lx-metric' }, [
      jsx('div', { key: 'n', className: cls('n', props.small && 'sm') }, props.value),
      jsx('div', { key: 'k', className: 'k' }, props.label),
      props.sub ? jsx('div', { key: 's', className: 's', title: props.sub }, props.sub) : null,
    ])
  }
  function Table(props) {
    var cols = props.cols || []
    return jsx('table', { className: 'lx-table' }, [
      cols.length ? jsx('thead', { key: 'h' }, jsx('tr', {}, cols.map(function (c) { return jsx('th', { key: c }, c) }))) : null,
      jsx('tbody', { key: 'b' }, props.rows.map(function (r, i) { return jsx('tr', { key: i }, r.map(function (c, j) { return jsx('td', { key: j }, c) })) })),
    ])
  }
  function Tabs(props) {
    return jsx('div', { className: 'lx-tabs' }, props.items.map(function (it) {
      return jsx('button', { key: it.id, type: 'button', className: props.value === it.id ? 'on' : '', onClick: function () { props.onChange(it.id) } }, it.label)
    }))
  }
  function Field(props) {
    return jsx('label', { className: 'lx-field' }, [
      jsx('span', { key: 'l', className: 'lb' }, props.label),
      props.children,
      props.desc ? jsx('span', { key: 'd', className: 'ds' }, props.desc) : null,
    ])
  }
  function SourceLine(props) { return jsx('div', { className: 'lx-note' }, [props.children]) }

  // ---------------- 左侧导航数据（8 模块，覆盖旧 19 页签） ----------------
  var PANES = [
    { id: 'now', label: '此刻', desc: '三态、今日、主动消息、最近对话、服务总览', guide: 'Lysmor 此刻 · 状态与服务总览' },
    { id: 'session', label: '会话', desc: 'DSH 会话控制台：列出/新建/打开会话，绑定与理智状态（对话发生在 DSH 中央会话区）', guide: 'Lysmor 会话 · 回到 DSH' },
    { id: 'persona', label: '人格', desc: '鱼脑身份文件、稳定前缀与每步易变注入、注入审计' },
    { id: 'life', label: '生命', desc: '8005 全量生命体征、神经轴、内稳态、消化、周期、病态' },
    { id: 'memory', label: '心迹', desc: '8006 星图 / 遗忘曲线 / 记忆库 / 脑区' },
    { id: 'home', label: '居所', desc: '大平层 2D/3D 原生绘制、房间、环境与事件' },
    { id: 'gallery', label: '创作', desc: '画作、简笔画、她的笔记、出画（阻塞如实标注）' },
    { id: 'companion', label: '相伴', desc: '视频通话与 Live2D 形象（即点即开）' },
    { id: 'system', label: '系统', desc: '配置/模型、服务、权限、运行时、鱼脑与阻塞清单' },
  ]
  function paneDef(id) { for (var i = 0; i < PANES.length; i++) if (PANES[i].id === id) return PANES[i]; return PANES[0] }
  function paneKind(id) { return 'lysmor.v1.' + id }
  function paneId(id) { return 'dsh-lysmor-companion/v1/' + id }

  var NAV = { nav: null }
  function openPane(pane, tabActions) {
    var kind = paneKind(pane)
    if (tabActions && typeof tabActions.openTab === 'function') { try { tabActions.openTab(kind); return true } catch (e) {} }
    if (NAV.nav && typeof NAV.nav.openTab === 'function') { try { NAV.nav.openTab(kind); return true } catch (e) {} }
    return false
  }
  function applyNav(ctx) {
    try { var now = ctx.get ? ctx.get('sidebarRight') : null; if (now) NAV.nav = now } catch (e) {}
    try { ctx.inject(['sidebarRight'], function (scope) { NAV.nav = scope.sidebarRight || null }) } catch (e) {}
  }

  // ---------------- 此刻 ----------------
  function NowView(props) {
    var f = useFetch(API.studio + '?view=now', 8000)
    var d = f.data || {}
    var wb = d.workbench || {}
    var services = Array.isArray(d.services) ? d.services : []
    var up = services.filter(function (s) { return s.up }).length
    var hub = (d.hub && d.hub.status && d.hub.status.data) || {}
    var her = hub.her || {}
    var life = wb.life || {}
    var lifeData = life.data || {}
    var lifeHer = {
      emotion: her.emotion_level || lifeData.emotion_level,
      energy: her.energy != null ? her.energy : lifeData.energy,
      hunger: her.hunger != null ? her.hunger : lifeData.hunger,
      thirst: her.thirst != null ? her.thirst : lifeData.thirst,
      valence: her.valence != null ? her.valence : lifeData.valence,
      activity: her.activity || lifeData.activity || '',
      asleep: her.asleep != null ? her.asleep : lifeData.asleep,
    }
    var today = wb.today || {}
    var push = Array.isArray(wb.push) ? wb.push : []
    var chat = (d.chat && d.chat.ok) ? d.chat : {}
    var alert = (d.alert && d.alert.ok && d.alert.data) ? d.alert.data : null
    var video = (d.video && d.video.state && d.video.state.data) || {}
    var notes = (d.notes && d.notes.items) || []
    var live2d = d.live2d || {}
    var bridge = wb.bridge || {}
    var tri = bridge.triState || 'red'
    if (!f.data && f.loading) return jsx('div', { className: 'lx-note' }, '读取真实数据中…')
    if (f.error && !f.data) return jsx(Empty, { title: '此刻数据读取失败', hint: f.error, path: API.studio + '?view=now' })
    return [
      jsx('div', { className: 'lx-grid', key: 'top' }, [
        jsx(Card, { key: 'state', title: '她的此刻', badge: jsx(Pill, { key: 'p', tone: tri === 'green' ? 'ok' : tri === 'yellow' ? 'warn' : 'bad', dot: true }, tri === 'green' ? '运行正常' : tri === 'yellow' ? '主动性停止' : '桥未连接') }, [
          jsx('div', { key: 'hero', className: 'lx-hero' }, [
            jsx('div', { key: 'o', className: 'lx-orb' }, her.emotion_level ? text(her.emotion_level).slice(0, 1) : '她'),
            jsx('div', { key: 'x', className: 'hx' }, [
              jsx('b', { key: 'b' }, (lifeHer.emotion ? String(lifeHer.emotion) : '状态未取到') + (lifeHer.asleep ? ' · 睡着' : '')),
              jsx('span', { key: 'a', title: lifeHer.activity }, lifeHer.activity || '当前活动未上报'),
              jsx('span', { key: 'u' }, '更新：' + (lifeData.updated ? fmtDate(lifeData.updated) : (hub.last_update ? fmtDate(hub.last_update) : '—'))),
            ]),
          ]),
          jsx('div', { key: 'b', className: 'lx-bars' }, [
            jsx(Bar, { key: 'e', label: '精力', value: lifeHer.energy }),
            jsx(Bar, { key: 'h', label: '饥饿', value: lifeHer.hunger }),
            jsx(Bar, { key: 't', label: '口渴', value: lifeHer.thirst }),
            jsx(Bar, { key: 'v', label: '情绪效价', value: lifeHer.valence }),
          ]),
          jsx('div', { key: 's', className: 'lx-row' }, [
            jsx(Pill, { key: 'l', tone: life.kind === 'endpoint' ? 'ok' : 'warn' }, '生命源：' + (life.kind === 'endpoint' ? '8005 实时' : (life.kind || '无'))),
            jsx(Pill, { key: 'm', tone: bridge.reachable ? 'ok' : 'bad' }, '鱼脑：' + (bridge.reachable ? '可达' : '不可达')),
          ]),
        ]),
        jsx(Card, { key: 'today', title: '今日与她' }, [
          jsx('div', { key: 'g', className: 'lx-row', style: { gap: 18 } }, [
            jsx(Metric, { key: 't', value: today.turns == null ? '—' : String(today.turns), label: '对话轮次', sub: today.date || '今日暂无记录' }),
            jsx(Metric, { key: 'u', value: today.user_messages == null ? '—' : String(today.user_messages), label: '你说' }),
            jsx(Metric, { key: 'a', value: today.assistant_messages == null ? '—' : String(today.assistant_messages), label: '她答' }),
          ]),
          today.last_assistant ? jsx('div', { key: 'last', className: 'lx-note' }, '她最近说：' + text(today.last_assistant)) : null,
          today.first_user ? jsx('div', { key: 'first', className: 'lx-note' }, '你今天最早说：' + text(today.first_user)) : null,
        ]),
        jsx(Card, { key: 'svc', title: '服务体温 ' + up + '/' + services.length }, [
          jsx('div', { key: 'g', className: 'lx-svc' }, services.map(function (s) {
            return jsx('div', { key: s.id, className: 'sv', title: (s.error || '') + ' ' + (s.path || '') }, [
              jsx('i', { key: 'd', className: cls('lx-dot', s.up ? 'ok' : 'bad') }),
              jsx('b', { key: 'n' }, s.name),
              jsx('span', { key: 'p' }, String(s.port)),
            ])
          })),
          jsx('div', { key: 'n', className: 'lx-note' }, '来源：插件 probeServices（TCP/HTTP 实测），不是静态清单。'),
        ]),
      ]),
      alert && alert.active ? jsx('div', { key: 'alert', className: 'lx-card', style: { borderColor: 'rgba(180,35,24,.4)' } }, [jsx('h4', { key: 'h' }, '系统告警'), jsx('div', { key: 't' }, text(alert.text || alert.status))]) : null,
      jsx('div', { key: 'row2', className: 'lx-grid two' }, [
        jsx(Card, { key: 'chat', title: '最近对话（只读 · standalone_chat.db）', right: jsx('button', { key: 'o', type: 'button', className: 'lx-btn ghost', onClick: function () { openPane('session', props.tabActions) } }, '会话控制台') }, [
          chat.exists === false ? jsx(Empty, { key: 'e', title: '聊天记录库尚未生成', path: (chat.candidates || []).join(' → ') })
            : (Array.isArray(chat.items) && chat.items.length ? jsx('ul', { key: 'l', className: 'lx-list' }, chat.items.slice(-8).map(function (m) {
              return jsx('li', { key: m.id }, [jsx('span', { key: 'w', className: 'lx-code' }, m.role === 'user' ? '你' : '她'), jsx('span', { key: 't', className: 'grow' }, text(m.text).slice(0, 220)), jsx('span', { key: 'm', className: 'tm' }, fmtTime(m.ts))])
            })) : jsx(Empty, { key: 'e', title: '数据库可读，但暂无消息', hint: '来源：' + (chat.path || '—') })),
        ]),
        jsx(Card, { key: 'push', title: '主动消息' }, [
          push.length ? jsx('ul', { key: 'l', className: 'lx-list' }, push.map(function (p, i) { return jsx('li', { key: i }, [jsx('span', { key: 's', className: 'lx-code' }, '#' + p.seq), jsx('span', { key: 't', className: 'grow' }, text(p.text)), jsx('span', { key: 'm', className: 'tm' }, fmtTime(p.ts))]) }))
            : jsx('div', { key: 'n', className: 'lx-note' }, '暂无主动消息。鱼脑 proactive-status 当前 live=' + String((bridge.proactive && bridge.proactive.live) || false) + '；通知桥每 6 秒轮询 /api/push。'),
          wb.pollError ? jsx('div', { key: 'e', className: 'lx-note', style: { color: '#b42318' } }, '最近错误：' + wb.pollError) : null,
          wb.deliverError ? jsx('div', { key: 'de', className: 'lx-note', style: { color: '#b42318' } }, '主动消息未送达：' + wb.deliverError) : null,
        ]),
        jsx(Card, { key: 'pv', title: '相伴与媒体' }, [
          jsx('div', { key: 'v', className: 'lx-row' }, [jsx(Pill, { key: 'a', tone: video.on ? 'ok' : '' }, '陪玩：' + (video.on ? '开' : '关')), jsx(Pill, { key: 'b' }, '视频客户端 ' + String(video.video_clients == null ? '—' : video.video_clients))]),
          jsx('div', { key: 'l', className: 'lx-note' }, 'Live2D：' + (live2d.blocked ? '素材缺失（' + live2d.modelStatus + '），不伪造模型' : '模型清单可访问')),
          jsx('button', { key: 'o', type: 'button', className: 'lx-btn ghost', onClick: function () { openPane('companion', props.tabActions) } }, '进入相伴'),
        ]),
        jsx(Card, { key: 'notes', title: '她的笔记（最近）' }, [
          notes.length ? jsx('ul', { key: 'l', className: 'lx-list' }, notes.slice(0, 4).map(function (n, i) { return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, text(n.text).slice(0, 180)), jsx('span', { key: 'm', className: 'tm' }, fmtDate(n.at || n.ts))]) }))
            : jsx(Empty, { key: 'e', title: '还没有笔记', hint: '来源：her_notes.jsonl（8003 /api/her-notes 落盘）' }),
        ]),
      ]),
      jsx('div', { key: 'foot', className: 'lx-note' }, '数据聚合：' + API.studio + '?view=now · 刷新于 ' + (f.at ? fmtTime(f.at) : '—') + (f.error ? ' · 最近错误：' + f.error : '')),
    ]
  }

  // ---------------- DSH 会话桥 ----------------
  // 对话发生在 DSH 中央会话区：插件不建第二个聊天输入框，不写聊天库，不转发外部。
  // sessions/uiWorkspace/uiSession 均由 DSH 宿主注入（见 @deepseek-ai/dsh-client-ui-schedule/client 同款用法）。
  var DSH = { sessions: null, uiWorkspace: null, uiSession: null, subs: [] }
  function dshNotify() { DSH.subs.slice().forEach(function (f) { try { f() } catch (e) {} }) }
  function dshSubscribe(f) { DSH.subs.push(f); return function () { var i = DSH.subs.indexOf(f); if (i >= 0) DSH.subs.splice(i, 1) } }
  function dshSessionList() {
    try {
      return DSH.sessions && DSH.sessions.list ? DSH.sessions.list.getSnapshot() : null
    } catch (e) { return null }
  }
  function dshCurrentId() {
    try {
      var cur = DSH.uiSession && DSH.uiSession.adapter && DSH.uiSession.adapter.current
      if (cur && typeof cur.getSnapshot === 'function') {
        var snap = cur.getSnapshot()
        if (snap && snap.props && snap.props.sessionId) return String(snap.props.sessionId)
        if (snap && snap.sessionId) return String(snap.sessionId)
      }
    } catch (e) {}
    return null
  }
  function useDsh() {
    var s0 = react.useState({ list: null, current: null, ready: false })
    var st = s0[0]; var setSt = s0[1]
    react.useEffect(function () {
      var alive = true
      function tick() {
        if (!alive) return
        setSt({ list: dshSessionList(), current: dshCurrentId(), ready: !!(DSH.sessions && DSH.uiWorkspace) })
      }
      tick()
      var offs = [dshSubscribe(tick)]
      try {
        if (DSH.sessions && DSH.sessions.list && typeof DSH.sessions.list.subscribe === 'function') offs.push(DSH.sessions.list.subscribe(tick))
      } catch (e) {}
      try {
        var cur = DSH.uiSession && DSH.uiSession.adapter && DSH.uiSession.adapter.current
        if (cur && typeof cur.subscribe === 'function') offs.push(cur.subscribe(tick))
      } catch (e) {}
      var t = setInterval(tick, 1500)
      return function () { alive = false; clearInterval(t); offs.forEach(function (off) { try { if (typeof off === 'function') off() } catch (e) {} }) }
    }, [])
    return st
  }

  // ---------------- 会话（DSH 会话控制台） ----------------
  function SessionView(props) {
    var dsh = useDsh()
    var s0 = react.useState('')
    var note = s0[0]; var setNote = s0[1]
    var list = dsh.list || {}
    var ids = Array.isArray(list.ids) ? list.ids.slice() : []
    var byId = list.byId || {}
    var rows = ids.map(function (id) { var x = byId[id] || {}; return Object.assign({ id: id }, x) })
    rows.sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0) })
    var cur = dsh.current || (props.session && props.session.sessionId) || null
    var bind = useFetch(cur ? (API.rational + '?session=' + encodeURIComponent(cur)) : API.rational, 3000)
    var bd = bind.data || {}
    function start() {
      try {
        if (!DSH.uiWorkspace || typeof DSH.uiWorkspace.startSession !== 'function') { setNote('DSH uiWorkspace 服务不可用，无法新建会话'); return }
        DSH.uiWorkspace.startSession(undefined, { whenDraftExists: 'append' })
        setNote('已请求在 DSH 新建空白会话（当草稿会话存在时复用并追加）。请在中央会话区继续对话。')
      } catch (e) { setNote('新建会话失败：' + String((e && e.message) || e)) }
    }
    function refresh() {
      try {
        if (DSH.sessions && typeof DSH.sessions.refresh === 'function') { Promise.resolve(DSH.sessions.refresh()).then(function () { setNote('已刷新 DSH 会话列表') }).catch(function (e) { setNote('刷新失败：' + String((e && e.message) || e)) }) }
        else { setNote('DSH sessions.refresh 不可用') }
      } catch (e) { setNote('刷新失败：' + String((e && e.message) || e)) }
    }
    function open(id) {
      try {
        if (!DSH.uiWorkspace || typeof DSH.uiWorkspace.openSession !== 'function') { setNote('DSH uiWorkspace 服务不可用，无法打开会话'); return }
        DSH.uiWorkspace.openSession(id)
        setNote('已请求打开会话 ' + id + '（在 DSH 中央会话区显示）')
      } catch (e) { setNote('打开会话失败：' + String((e && e.message) || e)) }
    }
    var byIdMap = {}
    rows.forEach(function (r) { byIdMap[r.id] = r })
    return [
      jsx(Card, { key: 'rule', title: '对话发生在 DSH 会话区', badge: jsx(Pill, { key: 'p', tone: dsh.ready ? 'ok' : 'warn' }, dsh.ready ? 'DSH 服务已连接' : 'DSH 服务未就绪') }, [
        jsx('div', { key: 'n', className: 'lx-note' }, 'DSH 是大脑，也是唯一对话载体：会话内直接完成思考与表达（人格卡 + 每步状态注入）。插件不自建聊天输入框、不保存消息、不把对话镜像进鱼脑聊天库、不转发外部页面。鱼脑只做后台状态/记忆/身份文件辅助；lysmor_send 仅保留为可选辅助通道。'),
        jsx('div', { key: 'c', className: 'lx-row' }, [
          jsx(Pill, { key: 'a' }, '会话生命周期：' + (list.phase || '—')),
          jsx(Pill, { key: 'b' }, '会话总数：' + ids.length),
          jsx('button', { key: 'new', type: 'button', className: 'lx-btn primary', onClick: start }, '在 DSH 新建会话'),
          jsx('button', { key: 'r', type: 'button', className: 'lx-btn ghost', onClick: refresh }, '刷新会话列表'),
        ]),
        jsx('div', { key: 'cmd', className: 'lx-note' }, '本会话内输入 /lysmor 绑定（/lysmor status | on | off | preview），/rational 切换绝对理智模式；绑定后人格卡进 systemPrompt 稳定前缀，生命/记忆/快照每步作尾部 volatile 追加。'),
        note ? jsx('div', { key: 'nt', className: 'lx-note' }, note) : null,
      ]),
      jsx(Card, { key: 'cur', title: '当前会话 · 绑定与注入', right: jsx(Pill, { key: 'b', tone: bd.bound ? 'ok' : '' }, bd.bound ? '已绑定' : '未绑定') }, [
        !cur ? jsx(Empty, { key: 'e', title: '当前没有打开的 DSH 会话', hint: '在中央会话区新建或选择一个会话后，这里显示其绑定/理智状态。' })
        : jsx('div', { key: 'g' }, [
          jsx('div', { key: 'row', className: 'lx-row' }, [
            jsx(Pill, { key: 'id', tone: 'ok' }, '会话 ' + cur),
            jsx(Pill, { key: 'r', tone: bd.rational ? 'warn' : '' }, '理智模式：' + (bd.rational ? '开' : '关')),
          ]),
          jsx('div', { key: 'h', className: 'lx-note' }, '状态来源：' + API.rational + '?session=' + cur + '（与 /lysmor 命令共用 ~/.dsh/lysmor-companion/session-state.json）'),
        ]),
      ]),
      jsx(Card, { key: 'list', title: 'DSH 会话 · ' + rows.length + ' 条' }, [
        !dsh.ready ? jsx(Empty, { key: 'e', title: 'DSH sessions / uiWorkspace 服务尚未注入', hint: '插件加载时会通过 ctx.inject 绑定这两个宿主服务；若持续不可用说明宿主版本缺少对应客户端服务。' })
          : (!rows.length ? jsx(Empty, { key: 'e', title: 'DSH 会话列表为空', hint: '点击「在 DSH 新建会话」在中央会话区创建。' })
            : jsx('ul', { key: 'l', className: 'lx-list' }, rows.map(function (r) {
              var title = r.displayTitle || r.title || '(未命名会话)'
              var tags = []
              if (r.id === cur) tags.push('当前')
              if (r.blank) tags.push('空白草稿')
              if (r.running) tags.push('运行中')
              if (r.origin === 'subagent') tags.push('子代理')
              return jsx('li', { key: r.id }, [
                jsx('span', { key: 't', className: 'grow' }, [jsx('b', { key: 'b' }, title), jsx('span', { key: 's', className: 'lx-code', style: { display: 'block', opacity: .7 } }, (r.cwd || '—') + (tags.length ? ' · ' + tags.join(' / ') : ''))]),
                jsx('span', { key: 'm', className: 'tm' }, fmtDate(r.updatedAt ? r.updatedAt : '')),
                jsx('button', { key: 'o', type: 'button', className: 'lx-btn ghost', onClick: function () { open(r.id) } }, r.id === cur ? '当前会话' : '打开'),
              ])
            }))),
        jsx('div', { key: 'n', className: 'lx-note' }, '列表来源：DSH sessions.list.getSnapshot()（实时订阅 + 1.5s 兜底刷新）；标题/cwd/状态均为宿主真实字段。'),
      ]),
    ]
  }

  // ---------------- 人格（注入观测） ----------------
  function PersonaView(props) {
    var dsh = useDsh()
    var cur = dsh.current || (props.session && props.session.sessionId) || null
    var url = API.studio + '?view=persona' + (cur ? '&session=' + encodeURIComponent(cur) : '')
    var f = useFetch(url, 8000)
    var d = f.data || {}
    var card = d.card || {}
    var pack = card.pack || {}
    var sources = Array.isArray(d.sources) ? d.sources : []
    var section = d.section || {}
    var volatile = d.volatile || {}
    var srcName = { identity: 'identity.txt', anchor: 'identity_anchor.txt', traits: 'traits.json', beliefs: 'beliefs.jsonl', origins: 'persona_origin_events.jsonl' }
    return [
      jsx(Card, { key: 'state', title: '注入状态', badge: jsx(Pill, { key: 'p', tone: d.bound ? 'ok' : '' }, d.bound ? '已绑定' : '未绑定') }, [
        jsx('div', { key: 'r', className: 'lx-row' }, [
          jsx(Pill, { key: 'a', tone: d.bound ? 'ok' : '' }, '会话：' + (cur || '无')),
          jsx(Pill, { key: 'b', tone: d.rational ? 'warn' : '' }, '理智模式：' + (d.rational ? '开' : '关')),
          jsx(Pill, { key: 'c' }, '人格文件：' + (card.initialized ? '已初始化' : '未初始化')),
        ]),
        jsx('div', { key: 'n', className: 'lx-note' }, text(d.note) || 'DSH 是大脑：稳定前缀随 systemPrompt 注入人格卡；每步易变状态经 agent/pre-step 追加在消息尾部（不写入人格）。鱼脑只提供后台状态与记忆文件（只读）。'),
        d.bound === false && cur ? jsx('div', { key: 'w', className: 'lx-note', style: { color: '#b54708' } }, '本会话未绑定：当前 section 与 volatile 均为空（0 字）。在 DSH 会话里输入 /lysmor 绑定后才注入。') : null,
        jsx('div', { key: 'len', className: 'lx-grid three' }, [
          jsx(Metric, { key: 's', label: '稳定前缀', value: (section.chars || 0) + ' 字', small: true }),
          jsx(Metric, { key: 'v', label: '每步易变', value: (volatile.chars || 0) + ' 字', small: true }),
          jsx(Metric, { key: 'i', label: '人格目录', value: card.dir ? '已找到' : '缺失', small: true }),
        ]),
        jsx('div', { key: 'cmds', className: 'lx-note' }, '命令：' + (Array.isArray(d.commands) ? d.commands.map(function (c) { return c.command + ' — ' + c.desc }).join('；') : '/lysmor · /rational')),
      ]),
      jsx(Card, { key: 'files', title: '身份文件（只读 · 唯一写入方是鱼脑）' }, [
        card.dir ? jsx('div', { key: 'd', className: 'lx-code', style: { wordBreak: 'break-all' } }, card.dir) : jsx(Empty, { key: 'e', title: '身份文件尚未初始化', hint: '候选目录：' + ((card.dirs || []).join(' → ') || '—') }),
        sources.length ? jsx('ul', { key: 'l', className: 'lx-list' }, sources.map(function (s) {
          return jsx('li', { key: s.kind }, [
            jsx('span', { key: 'k', className: 'lx-code' }, srcName[s.kind] || s.kind),
            jsx('span', { key: 'v', className: 'grow' }, s.ok ? ('已读取' + (s.count != null ? ' · ' + s.count + ' 条' : '') + (s.total != null ? ' / 共 ' + s.total + ' 条' : '')) : '缺失/不可读'),
            jsx(Pill, { key: 'p', tone: s.ok ? 'ok' : 'warn' }, s.ok ? 'OK' : '缺失'),
            jsx('span', { key: 'path', className: 'tm', style: { wordBreak: 'break-all' } }, s.path || ''),
          ])
        })) : null,
        card.initialized ? jsx('div', { key: 'm', className: 'lx-row' }, [
          jsx(Pill, { key: 't' }, '性格点位 ' + ((pack.traits || []).length)),
          jsx(Pill, { key: 'b' }, '注入信念 ' + ((pack.beliefs || []).length) + ' / 共 ' + (pack.beliefTotal || 0)),
          jsx(Pill, { key: 'o' }, '注入来处 ' + ((pack.origins || []).length)),
        ]) : null,
      ]),
      card.initialized ? jsx(Card, { key: 'identity', title: '身份（identity.txt 原文）' }, [
        jsx('div', { key: 't', className: 'lx-pre' }, text(pack.identity) || '（空）'),
        pack.anchor ? jsx('div', { key: 'a', className: 'lx-note' }, '关系锚点：' + text(pack.anchor)) : null,
      ]) : null,
      card.initialized ? jsx(Card, { key: 'traits', title: '性格参数（traits.json · 已签署）' }, [
        (pack.traits || []).length ? jsx('div', { key: 'l' }, (pack.traits || []).map(function (t) {
          return jsx(Bar, { key: t.key, label: t.label, value: t.value, max: 1, fmt: function (v) { return nfmt(v, 2) } })
        })) : jsx(Empty, { key: 'e', title: 'traits.json 没有可读点位', hint: '来源：' + (card.dir || '—') + '/traits.json' }),
      ]) : null,
      card.initialized ? jsx(Card, { key: 'beliefs', title: '她相信的事（beliefs.jsonl · 置信度前 ' + ((pack.beliefs || []).length) + '）' }, [
        (pack.beliefs || []).length ? jsx('ul', { key: 'l', className: 'lx-list' }, (pack.beliefs || []).map(function (b, i) {
          return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, text(b.proposition)), jsx('span', { key: 'c', className: 'tm' }, b.confidence == null ? '—' : nfmt(b.confidence, 2))])
        })) : jsx(Empty, { key: 'e', title: '还没有信念条目', hint: '来源：' + (card.dir || '—') + '/beliefs.jsonl' }),
      ]) : null,
      card.initialized ? jsx(Card, { key: 'origins', title: '她的来处（persona_origin_events.jsonl · 重要度前 ' + ((pack.origins || []).length) + '）' }, [
        (pack.origins || []).length ? jsx('ul', { key: 'l', className: 'lx-list' }, (pack.origins || []).map(function (o, i) {
          return jsx('li', { key: i }, [jsx('span', { key: 'k', className: 'lx-code' }, '[' + o.kind + ']'), jsx('span', { key: 't', className: 'grow' }, text(o.text)), jsx('span', { key: 'c', className: 'tm' }, o.importance == null ? '—' : nfmt(o.importance, 2))])
        })) : jsx(Empty, { key: 'e', title: '还没有来处事件', hint: '来源：' + (card.dir || '—') + '/persona_origin_events.jsonl' }),
      ]) : null,
      jsx(Card, { key: 'sec', title: '稳定前缀预览 · systemPrompt.section', badge: jsx(Pill, { key: 's' }, (section.chars || 0) + ' 字') }, [
        jsx('div', { key: 'n', className: 'lx-note' }, '渲染自 ' + API.studio + '?view=persona' + (cur ? '&session=' + cur : '') + ' · 本次计算指纹 ' + text(section.hash || '—') + '。未绑定会话为空串=零注入。'),
        section.taken ? jsx('div', { key: 'taken', className: 'lx-note', style: { color: section.drift ? '#b54708' : '#166534' } }, section.drift ? ('⚠️ 宿主实际冻结的前缀与当前计算不一致（drift）：冻住的是 ' + (section.taken.chars || 0) + ' 字 / 指纹 ' + text(section.taken.hash || '—') + '；compaction 前以宿主的为准，volatile 已做补偿。') : ('宿主实际取走过同一份前缀（' + (section.taken.chars || 0) + ' 字 / 指纹 ' + text(section.taken.hash || '—') + '），未被冻结成旧版本。')) : jsx('div', { key: 'taken', className: 'lx-note' }, '宿主尚未在这一会话里取走前缀（或刚重启）：此时界面显示的是「打开后将要注入的版本」，不是历史冻结版。'),
        section.text ? jsx('pre', { key: 't', className: 'lx-pre' }, text(section.text)) : jsx(Empty, { key: 'e', title: '当前没有稳定前缀注入', hint: d.bound ? '会话已绑定但 section 为空；检查人格文件状态。' : '未绑定会话：零注入。' }),
      ]),
      jsx(Card, { key: 'vol', title: '每步易变预览 · agent/pre-step volatile', badge: jsx(Pill, { key: 's' }, (volatile.chars || 0) + ' 字') }, [
        jsx('div', { key: 'n', className: 'lx-note' }, '每步渲染一次（快照+生命+记忆），以 plugin:dsh-lysmor-companion/volatile 来源追加在消息尾部；不写历史人格、不改写系统提示词。未绑定或理智模式为空。'),
        volatile.text ? jsx('pre', { key: 't', className: 'lx-pre' }, text(volatile.text)) : jsx(Empty, { key: 'e', title: '当前没有每步易变注入', hint: d.rational ? '理智模式不注入状态。' : (d.bound ? '无状态可注入。' : '未绑定会话：零注入。') }),
      ]),
      jsx(Card, { key: 'audit', title: '注入审计 · 最近 ' + ((d.injections || []).length) + ' 次' }, [
        (d.injections || []).length ? jsx('ul', { key: 'l', className: 'lx-list' }, (d.injections || []).map(function (x, i) {
          return jsx('li', { key: i }, [
            jsx(Pill, { key: 'k', tone: x.kind === 'section' ? 'ok' : '' }, x.kind === 'section' ? '稳定前缀' : '每步易变'),
            jsx('span', { key: 't', className: 'grow lx-code' }, (x.chars || 0) + ' 字 · 指纹 ' + text(x.hash) + (x.turn != null ? ' · turn ' + x.turn : '')),
            jsx('span', { key: 's', className: 'tm' }, fmtTime(x.at)),
          ])
        })) : jsx(Empty, { key: 'e', title: '本进程尚未记录注入', hint: '只有真实绑定会话触发 section / pre-step 后才会出现在这里。' }),
      ]),
    ]
  }

  // ---------------- 生命 ----------------
  var LIFE_LABELS = {
    hunger: '饥饿', hunger_text: '饥饿状态', energy: '精力', dopamine: '多巴胺', oxytocin: '催产素', cortisol: '皮质醇', serotonin: '血清素', noradrenaline: '去甲肾上腺素', adrenaline: '肾上腺素', acetylcholine: '乙酰胆碱', endorphin: '内啡肽', vasopressin: '抗利尿激素', melatonin: '褪黑素', ghrelin: '饥饿素', leptin: '瘦素', glucose: '血糖', insulin: '胰岛素', glucagon: '胰高血糖素', crh: 'CRH', acth: 'ACTH', anger: '愤怒', resentment: '怨气', valence: '情绪效价', thirst: '口渴', osmolality: '渗透压', blood_volume: '血容量', angiotensin: '血管紧张素', fear: '恐惧', worry: '担忧', dread: '畏惧', irritability: '易怒', clinginess: '黏人', loneliness: '孤独', dominance: '掌控感', adenosine: '腺苷（困意）', core_temp: '体温', fever: '发烧', cytokines: '炎症因子', pain: '疼痛', sick: '生病', sick_state: '病态', sick_severity: '病情严重度', sick_recovery: '康复进度', sick_treatment_label: '治疗', sick_cause_label: '病因', sleep_kind: '睡眠类型', grogginess: '迷糊程度', stomach: '胃', gut: '肠道', bowel_need: '便意', bladder_need: '尿意', metabolic_rate: '代谢率', fluid_queue: '液体队列', toilet_count_today: '今日如厕次数', cycle_day: '周期日', cycle_len: '周期长度', cramps: '痛经', period_pain: '经痛', estrogen: '雌激素', progesterone: '孕酮', mortality: '生存威胁', homeostasis: '内稳态', token_low: '余额不足', happiness: '快乐', sadness: '悲伤', obsessions: '执念', flashback: '闪回', dad_model: '对用户的可靠感', trait_warmth: '温柔度', trait_sensitivity: '敏感度', trait_resilience: '韧性', expression: '表情', emotion_level: '情绪等级', emotion_type: '情绪类型', activity: '活动', activity_note: '活动说明', token_balance: '余额', last_meal_name: '最近进食', last_drink_name: '最近饮水', last_taste_at: '最近味觉', toilet_state: '如厕状态', sick_since: '发病时间', sick_peak: '症状高峰', sick_plan: '治疗计划', dream: '梦境', dream_valence: '梦境情绪', dream_place: '梦境地点'
  }
  function labelOf(k) { return LIFE_LABELS[k] || k }
  function collectNums(obj, prefix, out, depth) {
    if (!obj || typeof obj !== 'object' || depth > 2) return out
    Object.keys(obj).forEach(function (k) {
      var v = obj[k]
      if (isNum(v)) out.push({ key: (prefix ? prefix + '.' : '') + k, label: labelOf((prefix ? prefix + ' · ' : '') + k), value: v })
      else if (v && typeof v === 'object' && !Array.isArray(v)) collectNums(v, prefix ? prefix + ' · ' + k : k, out, depth + 1)
    })
    return out
  }
  function EndoCanvas(props) {
    var ref = react.useRef(null)
    react.useEffect(function () {
      var c = ref.current; if (!c) return
      var ctx = c.getContext('2d'); if (!ctx) return
      var W = c.width, H = c.height, t = 0, raf = 0
      function node(x, y, r, color, lab, val) {
        var g = ctx.createRadialGradient(x, y, 1, x, y, r * 2.2)
        g.addColorStop(0, color); g.addColorStop(1, 'rgba(0,0,0,0)')
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r * 2.2, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#eaf7f4'; ctx.beginPath(); ctx.arc(x, y, r * 0.42, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#a9cec8'; ctx.font = '11px ui-monospace,monospace'; ctx.fillText(lab, x + r * 0.7, y - 2)
        ctx.fillStyle = '#6fa9a1'; ctx.font = '10px ui-monospace,monospace'; ctx.fillText(isNum(val) ? nfmt(val) : '—', x + r * 0.7, y + 11)
      }
      function frame() {
        t += 0.012
        ctx.clearRect(0, 0, W, H)
        var bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0b1c22'); bg.addColorStop(1, '#071015'); ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H)
        var d = props.data || {}
        var xs = [W * 0.2, W * 0.5, W * 0.8]
        var ys = [H * 0.35, H * 0.55, H * 0.7]
        ctx.strokeStyle = 'rgba(80,200,180,.22)'; ctx.lineWidth = 1
        for (var i = 0; i < 2; i++) { ctx.beginPath(); ctx.moveTo(xs[i], ys[i]); ctx.bezierCurveTo(xs[i] + 40, ys[i] - 24, xs[i + 1] - 40, ys[i + 1] + 24, xs[i + 1], ys[i + 1]); ctx.stroke() }
        var lv = [d.crh, d.acth, d.cortisol]
        node(xs[0], ys[0], 15, 'rgba(126,231,211,.85)', '下丘脑 CRH', lv[0])
        node(xs[1], ys[1], 13, 'rgba(120,180,255,.85)', '垂体 ACTH', lv[1])
        node(xs[2], ys[2], 16, 'rgba(255,170,120,.9)', '肾上腺 皮质醇', lv[2])
        for (var p = 0; p < 26; p++) {
          var seg = p % 2, u = ((t + p * 0.08) % 1)
          var x0 = xs[seg], y0 = ys[seg], x1 = xs[seg + 1], y1 = ys[seg + 1]
          var x = x0 + (x1 - x0) * u, y = y0 + (y1 - y0) * u - Math.sin(u * Math.PI) * 18
          ctx.fillStyle = 'rgba(150,240,220,' + (0.12 + 0.3 * Math.sin(u * Math.PI)) + ')'
          ctx.beginPath(); ctx.arc(x, y, 1.3, 0, Math.PI * 2); ctx.fill()
        }
        ctx.fillStyle = '#5f8f89'; ctx.font = '10px ui-monospace,monospace'; ctx.fillText('HPA 轴 · 数据来自 /api/state（crh / acth / cortisol）', 12, H - 10)
        raf = requestAnimationFrame(frame)
      }
      frame()
      return function () { cancelAnimationFrame(raf) }
    }, [props.data])
    return jsx('canvas', { ref: ref, className: 'lx-canvas', width: 720, height: 280, 'aria-label': 'HPA 轴原生 3D 展示' })
  }
  function LifeView() {
    var f = useFetch(API.studio + '?view=life', 4000)
    var d = f.data || {}
    var life = d.life || {}
    var data = life.data || {}
    var lv = d.live2d || {}
    var s = react.useState([])
    var hist = s[0]; var setHist = s[1]
    react.useEffect(function () {
      if (!data || !data.updated) return
      setHist(function (old) {
        var next = old.concat([{ at: Date.now(), dopamine: data.dopamine, cortisol: data.cortisol, serotonin: data.serotonin, oxytocin: data.oxytocin, energy: data.energy }])
        return next.slice(-40)
      })
    }, [data.updated])
    if (!f.data && f.loading) return jsx('div', { className: 'lx-note' }, '读取生命状态中…')
    if (!life.exists) return jsx(Empty, { title: '生命体征没有数据', hint: '端点优先 GET 8005/api/state，失败后才回落文件；当前端点与候选文件都没有响应。', path: (life.candidates || []).join(' → ') })
    var axes = data.axes || {}
    var nums = collectNums(data, '', [], 0).filter(function (x) { return x.key.indexOf('axes.') !== 0 })
    var pulse = [{ key: 'dopamine', label: '多巴胺', color: '#78e7d3' }, { key: 'cortisol', label: '皮质醇', color: '#ffb26b' }, { key: 'serotonin', label: '血清素', color: '#a7c8ff' }]
    function Spark() {
      if (!hist.length) return jsx('div', { className: 'lx-note' }, '曲线采样中…（页面打开后每 4 秒从 /api/state 取一次真实值）')
      var W = 320, H = 74, n = hist.length
      function pts(key) { return hist.map(function (h, i) { return [n === 1 ? 0 : (i / (n - 1)) * W, H - 6 - (isNum(h[key]) ? h[key] : 0) * (H - 12)] }) }
      return jsx('svg', { viewBox: '0 0 ' + W + ' ' + H, style: { width: '100%', height: 74, display: 'block' }, 'aria-label': '最近生命体征曲线' }, [
        jsx('rect', { key: 'bg', x: 0, y: 0, width: W, height: H, rx: 6, fill: 'rgba(20,80,74,.18)' }),
        pulse.map(function (p, i) {
          var ps = pts(p.key)
          return jsx('polyline', { key: p.key, points: ps.map(function (q) { return q[0].toFixed(1) + ',' + q[1].toFixed(1) }).join(' '), fill: 'none', stroke: p.color, strokeWidth: 1.5, opacity: .9 })
        }),
      ])
    }
    return [
      jsx(Card, { key: 'src', title: '生命源', badge: jsx(Pill, { key: 'b', tone: life.kind === 'endpoint' ? 'ok' : 'warn' }, life.kind === 'endpoint' ? '实时端点' : (life.kind === 'file' ? '文件回落' : '无')) }, [
        jsx('div', { key: 's', className: 'lx-code' }, text(life.source || life.path || '—')),
        jsx('div', { key: 'm', className: 'lx-row' }, [
          jsx(Pill, { key: 'e', tone: 'ok' }, '情绪：' + text(data.emotion_level || '—')),
          jsx(Pill, { key: 'a' }, '活动：' + text(data.activity || '—')),
          jsx(Pill, { key: 'u' }, '更新：' + fmtDate(data.updated)),
          jsx(Pill, { key: 'k', tone: lv.blocked ? 'warn' : 'ok' }, 'Live2D 素材：' + (lv.blocked ? '缺失' : '可访问')),
        ]),
      ]),
      jsx('div', { key: 'grid', className: 'lx-grid' }, [
        jsx(Card, { key: 'stage', title: 'Live2D 形象（页面壳）' }, [
          jsx('div', { key: 's', className: 'lx-stage' }, [
            jsx('div', { key: 'o', className: 'st-orb' }),
            jsx('div', { key: 't', className: 'st-title' }, lv.blocked ? '模型素材缺失，不伪造角色' : '模型清单可访问'),
            jsx('div', { key: 'd', className: 'st-sub' }, 'API：' + text(lv.modelUrl) + ' · HTTP ' + String(lv.modelStatus || '—')),
            lv.blocked ? jsx('div', { key: 'b', className: 'st-sub' }, '阻塞：model3.json / *.moc3 版权素材不在仓库。页面壳与探针保留；加载真实模型需要你提供素材。') : null,
          ]),
        ]),
        jsx(Card, { key: 'pulse', title: '近 3 分钟曲线' }, [jsx(Spark, { key: 's' }), jsx('div', { key: 'n', className: 'lx-note' }, '采样 ' + hist.length + ' 点 · 数据来自 8005 /api/state')]),
        jsx(Card, { key: 'hunger', title: '饥饿 / 口渴 / 水循环' }, [
          jsx('div', { key: 'r', className: 'lx-row', style: { gap: 18 } }, [jsx(Ring, { key: 'h', value: data.hunger, label: pct(data.hunger) + '%' }), jsx('div', { key: 'x' }, [jsx('div', { key: 'a', className: 'lx-metric' }, [jsx('div', { key: 'n', className: 'n sm' }, text(data.hunger_text || '—')), jsx('div', { key: 'k', className: 'k' }, '饥饿状态')]), jsx('div', { key: 'b', className: 'lx-note' }, '最近吃：' + text(data.last_meal_name || '—') + ' · 最近喝：' + text(data.last_drink_name || '—'))])]),
          jsx('div', { key: 'b', className: 'lx-bars' }, [
            jsx(Bar, { key: 't', label: '口渴', value: data.thirst }),
            jsx(Bar, { key: 'o', label: '渗透压', value: data.osmolality }),
            jsx(Bar, { key: 'bl', label: '血容量', value: data.blood_volume }),
            jsx(Bar, { key: 'f', label: '液体队列', value: data.fluid_queue }),
          ]),
        ]),
        jsx(Card, { key: 'anger', title: '愤怒 / 记仇' }, [
          jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: '愤怒', value: data.anger }), jsx(Bar, { key: 'r', label: '怨气', value: data.resentment })]),
          jsx('div', { key: 'n', className: 'lx-note' }, '高愤怒会带动皮质醇/去甲肾上腺素；这里只展示 8005 真值。'),
        ]),
        jsx(Card, { key: 'homeo', title: '内稳态' }, [
          jsx('div', { key: 'm', className: 'lx-row' }, [jsx(Ring, { key: 'r', value: data.homeostasis, label: pct(data.homeostasis) + '%' }), jsx(Metric, { key: 'x', value: text(data.homeostasis), label: 'homeostasis（数值）', sub: '8005 当前返回数字，非对象轨道' })]),
        ]),
        jsx(Card, { key: 'cycle', title: '30 天生理周期' }, [
          jsx('div', { key: 'r', className: 'lx-row' }, [jsx(Metric, { key: 'd', value: text(data.cycle_day == null ? '—' : data.cycle_day) + ' / ' + text(data.cycle_len == null ? '—' : data.cycle_len), label: '周期日 / 长度', small: true }), jsx(Pill, { key: 'p', tone: data.cycle_phase ? 'ok' : 'warn' }, '阶段：' + text(data.cycle_phase || '未上报'))]),
          jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 'e', label: '雌激素', value: data.estrogen }), jsx(Bar, { key: 'p', label: '孕酮', value: data.progesterone }), jsx(Bar, { key: 'c', label: '痛经', value: data.cramps }), jsx(Bar, { key: 'pp', label: '经痛', value: data.period_pain })]),
        ]),
        jsx(Card, { key: 'token', title: 'token 余额 / 生存危机' }, data.token_balance == null ? jsx(Empty, { key: 'e', title: 'token_balance 为 null', hint: '8005 当前未接入计费余额；token_low=' + String(data.token_low) + '。这是数据缺口的真实状态。', path: '8005 /api/state → token_balance' }) : jsx('div', { key: 'm', className: 'lx-row' }, [jsx(Metric, { key: 'v', value: String(data.token_balance), label: '余额' }), jsx(Pill, { key: 'l', tone: data.token_low ? 'bad' : 'ok' }, data.token_low ? '余额不足' : '余额正常')])),
        jsx(Card, { key: 'digest', title: '消化 / 代谢' }, [
          jsx('div', { key: 't', className: 'lx-tags' }, [jsx('span', { key: 'g', className: 'lx-tag' }, '胃 ' + text(data.stomach)), jsx('span', { key: 'i', className: 'lx-tag' }, '小肠 ' + text(data.gut)), jsx('span', { key: 'b', className: 'lx-tag' }, '如厕 ' + text(data.toilet_state || '—')), jsx('span', { key: 'c', className: 'lx-tag' }, '今日 ' + text(data.toilet_count_today == null ? '—' : data.toilet_count_today) + ' 次')]),
          jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 'b', label: '便意', value: data.bowel_need }), jsx(Bar, { key: 'u', label: '尿意', value: data.bladder_need }), jsx(Bar, { key: 'm', label: '代谢率', value: data.metabolic_rate, max: 2 })]),
        ]),
        jsx(Card, { key: 'milieu', title: '睡眠 / 体温 / 免疫' }, [
          jsx('div', { key: 't', className: 'lx-tags' }, [jsx('span', { key: 's', className: 'lx-tag' }, '睡眠：' + text(data.sleep_kind || '—')), jsx('span', { key: 'f', className: 'lx-tag' }, '发烧：' + text(data.fever)), jsx('span', { key: 'c', className: 'lx-tag' }, '炎症：' + text(data.cytokines))]),
          jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: '困意', value: data.adenosine }), jsx(Bar, { key: 'g', label: '迷糊', value: data.grogginess }), jsx(Bar, { key: 'p', label: '疼痛', value: data.pain }), jsx(Bar, { key: 't', label: '体温', value: isNum(data.core_temp) ? Math.min(1, Math.max(0, (data.core_temp - 35) / 5)) : 0, fmt: function () { return nfmt(data.core_temp, 1) + '°C' } })]),
        ]),
        jsx(Card, { key: 'sick', title: '病态' }, data.sick_state && data.sick_state !== '健康' ? jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 's', label: '严重度', value: data.sick_severity }), jsx(Bar, { key: 'r', label: '康复', value: data.sick_recovery }), jsx('div', { key: 'n', className: 'lx-note' }, '病因：' + text(data.sick_cause_label || data.sick_cause || '—') + ' · 治疗：' + text(data.sick_treatment_label || '—'))]) : jsx('div', { key: 'h', className: 'lx-note' }, '当前 sick_state=' + text(data.sick_state || '—') + '；不伪造病情。')),
        jsx(Card, { key: 'taste', title: '味觉' }, data.last_taste && Object.keys(data.last_taste || {}).length ? jsx('div', { key: 't' }, [jsx('div', { key: 'a' }, text(data.last_taste.name || '—')), jsx('div', { key: 'b', className: 'lx-note' }, text(data.last_taste.desc || '') + ' · ' + text(data.last_taste.feel || '') + ' · ' + fmtDate(data.last_taste_at))]) : jsx(Empty, { key: 'e', title: 'last_taste 为空对象', hint: '8005 尚未记录味觉事件。', path: '8005 /api/state → last_taste' })),
      ]),
      jsx(Card, { key: 'axes', title: '神经-体液轴', badge: jsx(Pill, { key: 'b', tone: axes.dominant ? 'ok' : 'warn' }, text(axes.dominant || '未上报')) }, [
        jsx('div', { key: 'g', className: 'lx-grid' }, [
          jsx('div', { key: 'hpa' }, [jsx('h5', {}, 'HPA 轴'), jsx('div', { className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: 'CRH', value: data.crh }), jsx(Bar, { key: 'b', label: 'ACTH', value: data.acth }), jsx(Bar, { key: 'c', label: '皮质醇', value: data.cortisol })])]),
          jsx('div', { key: 'autonomic' }, [jsx('h5', {}, '自主神经'), jsx('div', { className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: '交感', value: axes.sympathetic }), jsx(Bar, { key: 'b', label: '副交感', value: axes.parasympathetic }), jsx(Bar, { key: 'c', label: '压力负荷', value: axes.stress_load })])]),
          jsx('div', { key: 'reward' }, [jsx('h5', {}, '奖赏 / 依恋'), jsx('div', { className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: '奖赏期待', value: axes.reward_want }), jsx(Bar, { key: 'b', label: '奖赏满足', value: axes.reward_like }), jsx(Bar, { key: 'c', label: '亲密依恋', value: axes.attach_close }), jsx(Bar, { key: 'd', label: '自主掌控', value: axes.attach_own })])]),
          jsx('div', { key: 'meta' }, [jsx('h5', {}, '代谢'), jsx('div', { className: 'lx-bars' }, [jsx(Bar, { key: 'a', label: '褪黑素', value: data.melatonin }), jsx(Bar, { key: 'b', label: '饥饿素', value: data.ghrelin }), jsx(Bar, { key: 'c', label: '瘦素', value: data.leptin }), jsx(Bar, { key: 'd', label: '血糖', value: data.glucose, max: 2 }), jsx(Bar, { key: 'e', label: '胰岛素', value: data.insulin })])]),
        ]),
        axes.low_glucose ? jsx('div', { key: 'lg', className: 'lx-note', style: { color: '#b42318' } }, '低血糖标记为 true') : null,
      ]),
      jsx(Card, { key: 'endo', title: 'HPA 3D 场景（原生 canvas）' }, [jsx(EndoCanvas, { key: 'c', data: data })]),
      jsx(Card, { key: 'all', title: '全部数值字段（防遗漏）' }, [
        jsx('div', { key: 'n', className: 'lx-note' }, '共 ' + nums.length + ' 个数值字段，按 8005 原字段列出；中文名优先映射，未映射保留原键。'),
        jsx('div', { key: 't', style: { maxHeight: 320, overflow: 'auto' } }, jsx(Table, { key: 'tb', cols: ['字段', '值'], rows: nums.map(function (x) { return [x.key, nfmt(x.value, 3)] }) })),
      ]),
      jsx('div', { key: 'raw', className: 'lx-note' }, '原始端点：' + text(life.source || life.path) + ' · 刷新于 ' + (f.at ? fmtTime(f.at) : '—')),
    ]
  }

  // ---------------- 心迹 ----------------
  var REGIONS = [
    { id: 'brainstem', name: '脑干', note: '世界之魂', color: '#8ab4ff' },
    { id: 'amygdala', name: '杏仁核', note: '情绪核心', color: '#fb7185' },
    { id: 'hippocampus', name: '海马体', note: '编码索引', color: '#67e8f9' },
    { id: 'prefrontal', name: '前额叶', note: '检索决策', color: '#a78bfa' },
    { id: 'scn', name: '视交叉上核', note: '静默节律', color: '#fbbf24' },
    { id: 'temporal', name: '颞叶', note: '社会关系', color: '#34d399' },
    { id: 'parietal', name: '顶叶', note: '因果线索', color: '#f472b6' },
    { id: 'association', name: '联合皮层', note: '扩展联想', color: '#94a3b8' },
  ]
  function StarCanvas(props) {
    var nodes = props.nodes || []
    var links = props.links || []
    var ref = react.useRef(null)
    var s = react.useState(null)
    var selected = s[0]; var setSelected = s[1]
    react.useEffect(function () {
      var c = ref.current; if (!c) return
      var ctx = c.getContext('2d'); if (!ctx) return
      var W = c.width, H = c.height, rot = 0, raf = 0
      var proj = {}
      nodes.forEach(function (n, i) {
        var a = (i * 2.399963) % (Math.PI * 2)
        var r = 40 + ((i * 37) % 100)
        var z = ((i * 13) % 100) / 100
        proj[String(n.id)] = { a: a, r: r, z: z, node: n }
      })
      function frame() {
        rot += 0.0035
        ctx.clearRect(0, 0, W, H)
        var bg = ctx.createRadialGradient(W / 2, H / 2, 10, W / 2, H / 2, Math.max(W, H) * 0.7)
        bg.addColorStop(0, '#0d1c24'); bg.addColorStop(1, '#060c11'); ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H)
        var cx = W / 2, cy = H / 2
        var pts = {}
        nodes.forEach(function (n, i) {
          var p = proj[String(n.id)]
          var ang = p.a + rot
          var x = cx + Math.cos(ang) * p.r * 1.6 + Math.sin(ang * 2) * 12
          var y = cy + Math.sin(ang) * p.r * 0.7 + (p.z - .5) * 90
          pts[String(n.id)] = { x: x, y: y, z: p.z, node: n }
        })
        links.forEach(function (l) {
          var a = pts[String(l.source || l.from || l.source_node_id)]
          var b = pts[String(l.target || l.to || l.target_node_id)]
          if (!a || !b) return
          ctx.strokeStyle = 'rgba(120,220,205,' + (0.08 + Math.min(a.z, b.z) * 0.18) + ')'
          ctx.lineWidth = 0.8; ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke()
        })
        Object.keys(pts).forEach(function (k) {
          var p = pts[k]
          var rad = 2 + p.z * 3.4
          ctx.fillStyle = 'rgba(120,235,215,' + (0.35 + p.z * 0.55) + ')'
          ctx.beginPath(); ctx.arc(p.x, p.y, rad, 0, Math.PI * 2); ctx.fill()
          if (selected && String(selected) === k) { ctx.strokeStyle = '#ffd479'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(p.x, p.y, rad + 4, 0, Math.PI * 2); ctx.stroke() }
        })
        ctx.fillStyle = '#5d8f89'; ctx.font = '10px ui-monospace,monospace'; ctx.fillText('8006 /api/graph · 节点 ' + nodes.length + ' / 边 ' + links.length, 12, H - 10)
        raf = requestAnimationFrame(frame)
      }
      frame()
      return function () { cancelAnimationFrame(raf) }
    }, [nodes, links, selected])
    function onClick(e) {
      var c = ref.current; if (!c) return
      var rect = c.getBoundingClientRect()
      var x = (e.clientX - rect.left) * (c.width / rect.width)
      var y = (e.clientY - rect.top) * (c.height / rect.height)
      var best = null, bd = 1e9
      nodes.forEach(function (n, i) {
        var ang = ((i * 2.399963) % (Math.PI * 2)) + (performance.now() / 1000) * 0.0
        var px = c.width / 2 + Math.cos(ang) * (40 + ((i * 37) % 100)) * 1.6
        var py = c.height / 2 + Math.sin(ang) * (40 + ((i * 37) % 100)) * 0.7 + (((i * 13) % 100) / 100 - .5) * 90
        var dd = (px - x) * (px - x) + (py - y) * (py - y)
        if (dd < bd) { bd = dd; best = n }
      })
      if (best && bd < 900) setSelected(best.id)
    }
    return jsx('div', {}, [
      jsx('canvas', { key: 'c', ref: ref, className: 'lx-canvas', width: 720, height: 380, onClick: onClick, 'aria-label': '记忆星图' }),
      jsx('div', { key: 'n', className: 'lx-note' }, '双击/点击节点可读取 8006 /api/node?id；星图布局是按节点 id 的确定性投影，节点与边是端点真值。'),
      selected ? jsx('div', { key: 's', className: 'lx-code' }, '已选节点：' + selected) : null,
    ])
  }
  function MemoryView() {
    var q0 = react.useState('')
    var q = q0[0]; var setQ = q0[1]
    var submitted = react.useState('')
    var sq = submitted[0]; var setSq = submitted[1]
    var f = useFetch(API.studio + '?view=memory' + (sq ? '&q=' + encodeURIComponent(sq) : ''), 10000)
    var d = f.data || {}
    var mem = d.memory || {}
    var stats = mem.stats || {}
    var graph = (d.graph && d.graph.data) || mem.graph || {}
    var nodes = Array.isArray(graph.nodes) ? graph.nodes : []
    var links = Array.isArray(graph.links) ? graph.links : Array.isArray(graph.edges) ? graph.edges : []
    var decay = (d.decay && d.decay.data) || {}
    var items = Array.isArray(decay.items) ? decay.items : []
    var recent = (d.recent && d.recent.data && Array.isArray(d.recent.data.items)) ? d.recent.data.items : (Array.isArray(mem.items) ? mem.items : [])
    var search = (d.search && d.search.data) || null
    var phaseCount = {}
    items.forEach(function (it) { phaseCount[it.phase || '未分阶段'] = (phaseCount[it.phase || '未分阶段'] || 0) + 1 })
    var regionCount = {}
    nodes.forEach(function (n) { (Array.isArray(n.regions) ? n.regions : [n.region]).forEach(function (r) { if (r) regionCount[r] = (regionCount[r] || 0) + 1 }) })
    if (!f.data && f.loading) return jsx('div', { className: 'lx-note' }, '读取记忆图谱中…')
    return [
      jsx('div', { key: 'stats', className: 'lx-grid' }, [
        jsx(Card, { key: 'a' }, jsx(Metric, { value: String(stats.nodes == null ? nodes.length : stats.nodes), label: '图谱节点', sub: '8006 /api/stats' })),
        jsx(Card, { key: 'b' }, jsx(Metric, { value: String(stats.edges == null ? links.length : stats.edges), label: '图谱边' })),
        jsx(Card, { key: 'c' }, jsx(Metric, { value: String(stats.atoms == null ? '—' : stats.atoms), label: '记忆原子' })),
        jsx(Card, { key: 'd' }, jsx(Metric, { value: String(stats.memories == null ? recent.length : stats.memories), label: '长期记忆条目', sub: mem.db && mem.db.exists ? ('库 ' + fmtBytes(mem.db.size)) : '库未生成' })),
      ]),
      jsx(Card, { key: 'graph', title: '记忆星图（原生 canvas）', badge: jsx(Pill, { key: 'b', tone: nodes.length ? 'ok' : 'warn' }, nodes.length ? (nodes.length + ' 节点') : '图谱为空') }, [
        nodes.length ? jsx(StarCanvas, { key: 'c', nodes: nodes, links: links }) : jsx(Empty, { key: 'e', title: '图谱节点 0 / 边 ' + links.length, hint: '不画假星图。8006 /api/graph 当前返回空数组；长期记忆 documents 仍有 ' + String(stats.memories || recent.length) + ' 条，可在下方“记忆库”查看。', path: '8006 /api/graph' }),
        jsx('div', { key: 's', className: 'lx-row' }, [
          jsx('input', { key: 'q', className: 'lx-input', placeholder: '在记忆库（livingmemory documents）里检索…', value: q, onChange: function (e) { setQ(e.target.value) }, onKeyDown: function (e) { if (e.key === 'Enter') setSq(q.trim()) } }),
          jsx('button', { key: 'b', type: 'button', className: 'lx-btn', onClick: function () { setSq(q.trim()) } }, '检索'),
          jsx('button', { key: 'r', type: 'button', className: 'lx-btn ghost', onClick: function () { setQ(''); setSq('') } }, '清除'),
        ]),
        search ? jsx('div', { key: 'sr', className: 'lx-note' }, '检索“' + sq + '”：' + (Array.isArray(search.items) ? (search.items.length + ' 条') : (search.error || '无结果')) + (Array.isArray(search.items) && search.items.length ? '：' + search.items.slice(0, 3).map(function (x) { return text(x.summary || x.text || x).slice(0, 40) }).join(' / ') : '')) : null,
      ]),
      jsx('div', { key: 'mid', className: 'lx-grid two' }, [
        jsx(Card, { key: 'regions', title: '脑区' }, [
          jsx('div', { key: 't', className: 'lx-tags' }, REGIONS.map(function (r) { return jsx('span', { key: r.id, className: 'lx-tag' }, r.name + ' ' + String(regionCount[r.id] || 0)) })),
          jsx('div', { key: 'n', className: 'lx-note' }, '来自 8006 的 8 个脑区定义；当前图谱节点为 0，所以计数为真实 0。'),
        ]),
        jsx(Card, { key: 'phases', title: '记忆体温 / 阶段' }, [
          jsx('div', { key: 't', className: 'lx-tags' }, Object.keys(phaseCount).sort().map(function (k) { return jsx('span', { key: k, className: 'lx-tag' }, k + ' ' + phaseCount[k]) })),
          jsx('div', { key: 'n', className: 'lx-note' }, '遗忘模型：base_rate=' + text((decay.model || {}).base_rate) + ' · protected=' + text((decay.model || {}).protected) + ' · floor=' + text((decay.model || {}).floor) + ' · cleanup_days=' + text((decay.model || {}).cleanup_days) + ' · max_daily_drop=' + text((decay.model || {}).max_daily_drop)),
        ]),
      ]),
      jsx(Card, { key: 'decay', title: '遗忘曲线明细（' + items.length + ' 条）' }, items.length ? jsx('div', { key: 't', style: { maxHeight: 300, overflow: 'auto' } }, jsx(Table, { cols: ['记忆', '清晰度', '年龄', '想起', '阶段', '今日淡忘'], rows: items.map(function (it) { return [text(it.summary).slice(0, 80), (isNum(it.clarity) ? Math.round(it.clarity * 100) + '%' : '—'), text(it.age_days) + ' 天', text(it.accesses), text(it.phase), text(it.drop_today)] }) })) : jsx(Empty, { key: 'e', title: '8006 /api/decay 没有条目', path: '8006 /api/decay' })),
      jsx('div', { key: 'low', className: 'lx-grid two' }, [
        jsx(Card, { key: 'recent', title: '最近记忆（8006 /api/recent?n=50）' }, recent.length ? jsx('ul', { key: 'l', className: 'lx-list' }, recent.slice(0, 20).map(function (it, i) { return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, text(it.text || it.summary || it)), jsx('span', { key: 'm', className: 'tm' }, fmtDate(it.createdAt || it.created_at || it.ts))]) })) : jsx(Empty, { key: 'e', title: '最近记忆端点无条目', path: '8006 /api/recent' })),
        jsx(Card, { key: 'db', title: '记忆库 documents' }, [
          jsx('div', { key: 'p', className: 'lx-note' }, '只读打开：' + text(mem.source || (mem.db && mem.db.path) || '—') + ' · ' + (mem.db && mem.db.exists ? fmtBytes(mem.db.size) : '不存在') + ' · ' + (mem.items ? mem.items.length : 0) + ' 条已读'),
          mem.items && mem.items.length ? jsx('ul', { key: 'l', className: 'lx-list' }, mem.items.slice(0, 12).map(function (it, i) { return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, text(it.text)), jsx('span', { key: 'm', className: 'tm' }, fmtDate(it.createdAt))]) })) : jsx(Empty, { key: 'e', title: '记忆库为空或未生成', path: mem.source }),
        ]),
      ]),
    ]
  }

  // ---------------- 居所 ----------------
  function drawHouse(canvas, house, mode, selected) {
    var ctx = canvas.getContext('2d'); if (!ctx) return
    var planWrap = (house && house.plan) || {}
    var plan = planWrap.data || {}
    var live = (house && house.live) || {}
    var her = live.her || {}
    var W = canvas.width, H = canvas.height
    ctx.clearRect(0, 0, W, H)
    var bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#f4f8f5'); bg.addColorStop(1, '#e6efea'); ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H)
    if (!plan.rooms || !plan.rooms.length) { ctx.fillStyle = '#7ba8a1'; ctx.font = '13px sans-serif'; ctx.fillText('布局未加载', 24, 36); return }
    var size = plan.size || [12, 8]
    if (mode === '2d') {
      var pad = 34, sc = Math.min((W - pad * 2) / size[0], (H - pad * 2) / size[1])
      function X(x) { return pad + x * sc }
      function Y(y) { return pad + y * sc }
      plan.rooms.forEach(function (r) {
        var rect = r.rect || [0, 0, 1, 1]
        var w = (rect[2] - rect[0]) * sc, h = (rect[3] - rect[1]) * sc
        var fill = r.floor === 'tile' ? '#dbe6e0' : r.floor === 'wood' ? '#ecd4b4' : '#cfdfd6'
        ctx.fillStyle = fill
        ctx.fillRect(X(rect[0]), Y(rect[1]), w, h)
        ctx.strokeStyle = selected === r.id ? '#d99a1a' : 'rgba(24,58,49,.45)'
        ctx.lineWidth = selected === r.id ? 3 : 1.2
        ctx.strokeRect(X(rect[0]), Y(rect[1]), w, h)
        ctx.fillStyle = '#1f3a33'; ctx.font = 'bold 12px sans-serif'; ctx.fillText(r.name || r.id, X(rect[0]) + 6, Y(rect[1]) + 16)
        ctx.fillStyle = 'rgba(31,58,51,.62)'; ctx.font = '9px ui-monospace,monospace'; ctx.fillText(r.floor || '', X(rect[0]) + 6, Y(rect[1]) + h - 6)
      })
      ;(plan.doors || []).forEach(function (d) {
        ctx.strokeStyle = '#5b3a1e'; ctx.lineWidth = 4
        ctx.beginPath()
        if (d.dir === 'v') { ctx.moveTo(X(d.x), Y(d.y)); ctx.lineTo(X(d.x), Y(d.y + (d.w || .8))) }
        else { ctx.moveTo(X(d.x), Y(d.y)); ctx.lineTo(X(d.x + (d.w || .8)), Y(d.y)) }
        ctx.stroke()
      })
      ;(plan.windows || []).forEach(function (w) {
        ctx.strokeStyle = '#8fd8ff'; ctx.lineWidth = 3
        ctx.beginPath(); ctx.moveTo(X(w.a[0]), Y(w.a[1])); ctx.lineTo(X(w.b[0]), Y(w.b[1])); ctx.stroke()
      })
      ;(plan.furniture || []).forEach(function (fu) {
        // 8007 plan 的家具 rect 是 [x, y, w, h]（房间 rect 才是 [x1,y1,x2,y2]），不能当两点用。
        var r = fu.r || [0, 0, 1, 1], fx = Number(r[0]) || 0, fy = Number(r[1]) || 0, fw = Number(r[2]) || 0, fh = Number(r[3]) || 0
        ctx.fillStyle = 'rgba(126,154,146,.42)'; ctx.fillRect(X(fx), Y(fy), fw * sc, fh * sc)
        ctx.strokeStyle = 'rgba(45,72,64,.55)'; ctx.lineWidth = 1; ctx.strokeRect(X(fx), Y(fy), fw * sc, fh * sc)
      })
      if (Array.isArray(her.route) && her.route.length > 1) {
        ctx.strokeStyle = 'rgba(255,190,90,.5)'; ctx.setLineDash([5, 4]); ctx.lineWidth = 1.5
        ctx.beginPath(); her.route.forEach(function (p, i) { if (i === 0) ctx.moveTo(X(p[0]), Y(p[1])); else ctx.lineTo(X(p[0]), Y(p[1])) }); ctx.stroke(); ctx.setLineDash([])
      }
      if (Array.isArray(her.pos)) {
        var hx = X(her.pos[0]), hy = Y(her.pos[1])
        ctx.fillStyle = '#ffcf7a'; ctx.beginPath(); ctx.arc(hx, hy, 6, 0, Math.PI * 2); ctx.fill()
        ctx.fillStyle = '#2b1c06'; ctx.font = '10px sans-serif'; ctx.fillText(text(her.name || '她'), hx + 9, hy + 3)
      }
    } else {
      var tw = 38, th = 19, ox = W / 2, oy = 78
      function P(x, y, z) { return [ox + (x - y) * tw, oy + (x + y) * th - (z || 0) * 44] }
      var rooms = plan.rooms.slice().sort(function (a, b) { return (a.rect[0] + a.rect[1]) - (b.rect[0] + b.rect[1]) })
      rooms.forEach(function (r) {
        var rect = r.rect || [0, 0, 1, 1], x1 = rect[0], y1 = rect[1], x2 = rect[2], y2 = rect[3]
        var pts = [P(x1, y1, 0), P(x2, y1, 0), P(x2, y2, 0), P(x1, y2, 0)]
        ctx.beginPath(); pts.forEach(function (p, i) { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]) }); ctx.closePath()
        ctx.fillStyle = r.floor === 'tile' ? '#d3e1da' : r.floor === 'wood' ? '#e7c9a2' : '#c6d9cf'; ctx.fill()
        ctx.strokeStyle = selected === r.id ? '#d99a1a' : 'rgba(24,58,49,.45)'; ctx.lineWidth = selected === r.id ? 2.5 : 1; ctx.stroke()
        var c = P((x1 + x2) / 2, (y1 + y2) / 2, 0)
        ctx.fillStyle = '#1f3a33'; ctx.font = 'bold 11px sans-serif'; ctx.fillText(r.name || r.id, c[0] - 14, c[1] + 3)
      })
      ;(plan.furniture || []).forEach(function (fu) {
        // 同样是 [x, y, w, h]；先换算成右上角再投影。
        var r = fu.r || [0, 0, 1, 1], fx = Number(r[0]) || 0, fy = Number(r[1]) || 0, fw = Number(r[2]) || 0, fh = Number(r[3]) || 0, x2 = fx + fw, y2 = fy + fh
        var h = fu.t === 'bed' || fu.t === 'fridge' || fu.t === 'shelf' ? .45 : .28
        var p0 = P(fx, fy, 0), p1 = P(x2, fy, 0), p2 = P(x2, y2, 0), p3 = P(fx, y2, 0)
        var top = [P(fx, fy, h), P(x2, fy, h), P(x2, y2, h), P(fx, y2, h)]
        ctx.fillStyle = 'rgba(246,239,227,.96)'; ctx.beginPath(); top.forEach(function (p, i) { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]) }); ctx.closePath(); ctx.fill()
        ctx.strokeStyle = 'rgba(45,72,64,.55)'; ctx.lineWidth = .9
        ;[[p0, top[0]], [p1, top[1]], [p2, top[2]], [p3, top[3]]].forEach(function (seg) { ctx.beginPath(); ctx.moveTo(seg[0][0], seg[0][1]); ctx.lineTo(seg[1][0], seg[1][1]); ctx.stroke() })
      })
      if (Array.isArray(her.pos)) { var hp = P(her.pos[0], her.pos[1], .55); ctx.fillStyle = '#d97a1a'; ctx.beginPath(); ctx.arc(hp[0], hp[1], 5, 0, Math.PI * 2); ctx.fill() }
      ctx.fillStyle = '#476d64'; ctx.font = '10px ui-monospace,monospace'; ctx.fillText('等距投影 · ' + size[0] + '×' + size[1] + ' · 原生 canvas', 12, H - 10)
    }
  }
  function HouseCanvas(props) {
    var plan0 = ((props.house || {}).plan || {}).data || {}
    var ref = react.useRef(null)
    var s = react.useState(props.mode || '2d')
    var mode = s[0]; var setMode = s[1]
    var sel = react.useState(null)
    var selected = sel[0]; var setSelected = sel[1]
    react.useEffect(function () { if (ref.current) drawHouse(ref.current, props.house, mode, selected) }, [props.house, mode, selected])
    function click(e) {
      var c = ref.current; if (!c || mode !== '2d') return
      var plan = ((props.house || {}).plan || {}).data || {}
      if (!plan.rooms || !plan.size) return
      var r = c.getBoundingClientRect()
      var x = (e.clientX - r.left) * (c.width / r.width), y = (e.clientY - r.top) * (c.height / r.height)
      var pad = 34, sc = Math.min((c.width - pad * 2) / plan.size[0], (c.height - pad * 2) / plan.size[1])
      var px = (x - pad) / sc, py = (y - pad) / sc
      for (var i = 0; i < plan.rooms.length; i++) {
        var rect = plan.rooms[i].rect || []
        if (px >= rect[0] && px <= rect[2] && py >= rect[1] && py <= rect[3]) { setSelected(plan.rooms[i].id); return }
      }
    }
    return jsx('div', {}, [
      jsx('div', { key: 't', className: 'lx-row', style: { marginBottom: 8 } }, [
        jsx(Tabs, { key: 'tabs', value: mode, onChange: setMode, items: [{ id: '2d', label: '2D 户型' }, { id: '3d', label: '3D 等距' }] }),
        jsx('span', { key: 'n', className: 'lx-note' }, '全部由插件原生 canvas 绘制，不加载 three.js / 不内嵌 8007 页面'),
      ]),
      jsx('canvas', { key: 'c', ref: ref, className: 'lx-canvas', width: 760, height: 440, onClick: click, 'aria-label': '大平层原生户型' }),
      selected ? jsx('div', { key: 's', className: 'lx-note' }, '选中房间：' + (((plan0.rooms || []).filter(function (x) { return x.id === selected })[0] || {}).name || selected) + '（点击平面图选择）') : null,
    ])
  }
  function HomeView() {
    var f = useFetch(API.studio + '?view=home', 5000)
    var d = f.data || {}
    var house = d.house || {}
    var plan = (house.plan && house.plan.data) || {}
    var live = house.live || {}
    var her = live.her || {}
    var mood = live.mood || {}
    var env = live.env || {}
    var state = house.state || {}
    if (!f.data && f.loading) return jsx('div', { className: 'lx-note' }, '读取大平层中…')
    var roomIds = (plan.rooms || []).map(function (r) { return r.id })
    var unknownRoom = her.room && roomIds.indexOf(her.room) < 0
    var roomName = function (id) { var hit = (plan.rooms || []).filter(function (x) { return x.id === id })[0]; return (hit && hit.name) || ({ her_room: '她的房间', living: '客厅', kitchen: '厨房', bedroom: '卧室', study: '书房', toilet: '卫生间', balcony: '阳台', hall: '玄关' }[id]) || id || '—' }
    var floorLabel = function (f) { return ({ wood: '木地板', tile: '瓷砖', carpet: '地毯' }[f] || f || '—') }
    var fmtClock = function (ts) { var n = Number(ts); if (!isFinite(n) || n <= 0) return text(ts); var d = new Date(n > 1e12 ? n : n * 1000); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') }
    var prettyEvent = function (s) { return text(s).replace(/^([a-z][a-z_]*)\s*·\s*/, function (m, id) { return roomName(id) + ' · ' }) }
    var sampleNote = String(plan._说明 || (house.plan && house.plan.note) || '通用示例布局').replace(/[。．.!！]+$/, '')
    return [
      plan._说明 || house.plan && house.plan.isSample ? jsx('div', { key: 'sample', className: 'lx-card', style: { borderColor: 'rgba(154,103,0,.35)' } }, [
        jsx('h4', { key: 'h' }, '布局样本提示'),
        jsx('div', { key: 't', className: 'lx-note' }, '8007 当前 /plan.json：' + sampleNote + '。这是真实读到的布局文件，不是插件画假图。'),
        unknownRoom ? jsx('div', { key: 'u', className: 'lx-note', style: { color: '#9a6700' } }, '她的 room=' + text(her.room) + ' 不在示例布局的房间列表（' + roomIds.join(', ') + '）；服务端状态与示例布局真实不一致，插件如实显示。') : null,
      ]) : null,
      jsx('div', { key: 'grid', className: 'lx-grid two' }, [
        jsx(Card, { key: 'map', title: '大平层 · ' + (house.kind === 'endpoint' ? '8007 实时' : '文件数据'), right: jsx(Pill, { key: 'p', tone: house.live ? 'ok' : 'warn' }, house.live ? 'live' : '离线') }, [
          jsx(HouseCanvas, { key: 'c', house: house }),
        ]),
        jsx('div', { key: 'side', style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
          jsx(Card, { key: 'her', title: '她在做什么' }, [
            jsx('div', { key: 'h', className: 'lx-hero' }, [
              jsx('span', { key: 'i', className: 'lx-avatar', title: '8007 声明的 /static/avatar.png 当前 404，头像素材缺失；不伪造', style: { width: 42, height: 42, borderRadius: '50%', display: 'grid', placeItems: 'center', background: 'rgba(0,0,0,.08)', fontWeight: 700 } }, '她'),
              jsx('div', { key: 'x', className: 'hx' }, [jsx('b', { key: 'b' }, text(her.activity || '活动未上报')), jsx('span', { key: 's' }, '房间：' + roomName(her.room || her.room_name || '—') + (her.asleep ? ' · 睡着' : '') + (her.nap ? ' · 小睡' : '') + (her.manual ? ' · 手动' : ''))]),
            ]),
            jsx('div', { key: 'b', className: 'lx-bars' }, [jsx(Bar, { key: 'e', label: '精力', value: mood.energy }), jsx(Bar, { key: 'h', label: '饥饿', value: mood.hunger }), jsx(Bar, { key: 't', label: '口渴', value: mood.thirst }), jsx(Bar, { key: 'b', label: '便意', value: mood.bowel }), jsx(Bar, { key: 'u', label: '尿意', value: mood.bladder })]),
            jsx('div', { key: 'n', className: 'lx-note' }, '情绪：' + text(mood.emotion || '—') + ' · 愉悦 ' + nfmt(mood.valence) + ' · 孤独 ' + nfmt(mood.lonely) + ' · 悲伤 ' + nfmt(mood.sad) + ' · 愤怒 ' + nfmt(mood.anger)),
          ]),
          jsx(Card, { key: 'env', title: '房间环境' }, [
            jsx('div', { key: 't', className: 'lx-tags' }, [jsx('span', { key: 'l', className: 'lx-tag' }, '灯 ' + (env.lamp ? '开' : '关')), jsx('span', { key: 'v', className: 'lx-tag' }, '电视 ' + (env.tv ? '开' : '关')), jsx('span', { key: 'd', className: 'lx-tag' }, '视频 ' + (env.video ? '开' : '关')), jsx('span', { key: 's', className: 'lx-tag' }, '沉默 ' + (isNum(env.silence_min) ? Math.round(env.silence_min * 10) / 10 : text(env.silence_min)) + ' 分'), jsx('span', { key: 'u', className: 'lx-tag' }, '未回 ' + text(env.unanswered)), jsx('span', { key: 'p', className: 'lx-tag' }, '爸爸在说话 ' + (env.dad_talking ? '是' : '否'))]),
            jsx('div', { key: 'w', className: 'lx-note' }, '窗外：' + text(live.window || '—') + ' · 时钟 ' + text(live.clock || '—') + ' · 光源 lamp=' + String(env.lamp)),
            jsx('div', { key: 'bg', className: 'lx-note' }, '8007 /bg/ 当前无窗外图片素材（/bg/' + text(live.window || 'afternoon') + '.jpg 实测 404）；不伪造窗外图。'),
          ]),
          jsx(Card, { key: 'state', title: '状态文件' }, [
            jsx('div', { key: 'n', className: 'lx-note' }, 'live=' + String(!!house.live) + ' · state=' + String(!!state.exists) + ' · 来源：' + text(house.source || house.endpoint || '—')),
            jsx('div', { key: 'r', className: 'lx-note' }, '插件默认只读：服务端存在 /api/house/action、/tvframe、/move 写端点，但本轮不伪造写操作；观看者不驱动角色。'),
          ]),
        ]),
      ]),
      jsx('div', { key: 'rooms', className: 'lx-grid' }, (plan.rooms || []).map(function (r) {
        return jsx(Card, { key: r.id, title: r.name || r.id }, [
          jsx('div', { key: 'm', className: 'lx-row' }, [jsx(Pill, { key: 'f', tone: 'ok' }, '地板 ' + floorLabel(r.floor)), her.room === r.id ? jsx(Pill, { key: 'h', tone: 'warn' }, '她在这里') : null]),
          jsx('div', { key: 's', className: 'lx-note' }, '平面范围：x ' + text((r.rect || [])[0]) + '–' + text((r.rect || [])[2]) + ' · y ' + text((r.rect || [])[1]) + '–' + text((r.rect || [])[3])),
        ])
      })),
      jsx('div', { key: 'furn', className: 'lx-grid two' }, [
        jsx(Card, { key: 'f', title: '家具（' + ((plan.furniture || []).length) + ' 件）' }, [
          jsx('div', { key: 't', className: 'lx-tags' }, (plan.furniture || []).map(function (fu, i) { return jsx('span', { key: i, className: 'lx-tag' }, ({ sofa: '沙发', tv: '电视', table: '茶几', bed: '床', desk: '书桌', chair: '椅子', fridge: '冰箱', stove: '灶台', toilet: '马桶', wash: '洗手池', plant: '绿植', shelf: '书架' }[fu.t] || fu.t) + (fu.note ? '（' + fu.note + '）' : '')) })),
        ]),
        jsx(Card, { key: 'e', title: '刚刚发生（' + ((live.events || []).length) + '）' }, (live.events || []).length ? jsx('ul', { key: 'l', className: 'lx-list' }, live.events.slice(0, 12).map(function (ev, i) { return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, prettyEvent(ev.text)), jsx('span', { key: 'm', className: 'tm' }, fmtClock(ev.at))]) })) : jsx(Empty, { key: 'z', title: '暂无事件', path: '8007 /api/house → events' })),
      ]),
    ]
  }

  // ---------------- 创作 ----------------
  function GalleryView() {
    var f = useFetch(API.studio + '?view=gallery', 15000)
    var d = f.data || {}
    var gal = d.gallery || {}
    var notesWrap = d.notes || {}
    var doodleWrap = d.doodles || {}
    var doodlesRaw = doodleWrap.data || []
    var doodles = Array.isArray(doodlesRaw) ? doodlesRaw : (Array.isArray(doodlesRaw.items) ? doodlesRaw.items : [])
    var draw = d.draw || {}
    var s0 = react.useState('')
    var note = s0[0]; var setNote = s0[1]
    var post = useJsonPost()
    var light = react.useState(null)
    var photo = light[0]; var setPhoto = light[1]
    function saveNote() {
      if (!note.trim()) return
      post.run(API.data + '?src=notes', { text: note.trim(), tag: 'manual' }, '写入她的笔记').then(function (r) {
        if (r && r.ok) { setNote(''); f.reload() }
      })
    }
    function makeArt() {
      post.run(API.data + '?src=draw', {}, '出画（鱼脑 /api/draw）').then(function (r) { if (r && r.ok) setTimeout(f.reload, 800) })
    }
    return [
      jsx('div', { key: 'top', className: 'lx-grid two' }, [
        jsx(Card, { key: 'g', title: '画作 · ' + ((gal.items || []).length) + ' 张', badge: jsx(Pill, { key: 'b', tone: gal.exists ? 'ok' : 'warn' }, gal.exists ? '已扫描目录' : '目录未生成') }, [
          (gal.items || []).length ? jsx('div', { key: 'gal', className: 'lx-gal' }, gal.items.map(function (it, i) {
            return jsx('figure', { key: i }, [
              jsx('img', { key: 'i', src: it.url || (API.media + '?src=doodle&name=' + encodeURIComponent(it.name)), alt: it.name, onClick: function () { setPhoto(it) }, style: { cursor: 'zoom-in' } }),
              jsx('figcaption', { key: 'c', title: it.name }, it.name),
            ])
          })) : jsx(Empty, { key: 'e', title: '画廊 0 张', hint: '真实扫描目录：' + ((gal.candidates || []).map(function (c) { return typeof c === 'string' ? c : (c.dir || c.path || '') }).filter(Boolean).join(' → ') || gal.dir || '—') + '。服务 8002 /api/doodles 与磁盘都为空，不是假数据。', path: gal.origin || gal.dir }),
          jsx('div', { key: 'n', className: 'lx-note' }, '来源：' + text(gal.dir || gal.origin || '—') + ' · 8002 /api/doodles'),
        ]),
        jsx(Card, { key: 'd', title: '简笔画（草稿 / 上色）', badge: jsx(Pill, { key: 'b', tone: doodles.length ? 'ok' : 'warn' }, doodles.length + ' 组') }, [
          doodles.length ? jsx('div', { key: 'l', className: 'lx-grid' }, doodles.slice(0, 12).map(function (it, i) {
            return jsx('figure', { key: i, className: 'lx-gal' }, [
              jsx('img', { key: 'd', src: API.media + '?src=doodle&name=' + encodeURIComponent(it.doodle || ''), alt: it.doodle || 'doodle' }),
              it.sketch ? jsx('img', { key: 's', src: API.media + '?src=doodle&name=' + encodeURIComponent(it.sketch), alt: it.sketch }) : null,
              jsx('figcaption', { key: 'c' }, text(it.time)),
            ])
          })) : jsx(Empty, { key: 'e', title: '还没有简笔画', hint: '来源：8791 /api/doodles + 8002 /art。', path: '8791 /api/doodles' }),
          jsx('div', { key: 'draw', className: 'lx-row', style: { marginTop: 6 } }, [
            jsx('button', { key: 'b', type: 'button', className: 'lx-btn primary', disabled: !draw.available || post.busy, onClick: makeArt }, post.busy ? '处理中…' : '让她画一张'),
            draw.available ? jsx('span', { key: 'n', className: 'lx-note' }, '脚本：' + text(draw.scriptPath)) : jsx('span', { key: 'n', className: 'lx-note', style: { color: '#9a6700' } }, '阻塞：' + text(draw.reason)),
          ]),
          post.out ? jsx('div', { key: 'o', className: 'lx-note' }, post.out) : null,
        ]),
      ]),
      jsx('div', { key: 'notes', className: 'lx-grid two' }, [
        jsx(Card, { key: 'list', title: '她的笔记（' + (notesWrap.total || 0) + ' 条）', badge: jsx(Pill, { key: 'b', tone: notesWrap.exists ? 'ok' : 'warn' }, notesWrap.exists ? '已落盘' : '文件未生成') }, [
          (notesWrap.items || []).length ? jsx('ul', { key: 'l', className: 'lx-list' }, notesWrap.items.slice(0, 30).map(function (n, i) { return jsx('li', { key: i }, [jsx('span', { key: 't', className: 'grow' }, text(n.text)), jsx('span', { key: 'm', className: 'tm' }, ({ diary: '日记', playalong: '陪玩时写的', manual: '代笔' }[n.tag] || n.tag || '') + ' · ' + fmtDate(n.at || n.ts))]) })) : jsx(Empty, { key: 'e', title: '还没有写', hint: '等她第一条；文件：' + text(notesWrap.path), path: notesWrap.path }),
          jsx('div', { key: 'p', className: 'lx-note' }, '落盘：' + text(notesWrap.path || '—') + ' · 经 8003 /api/her-notes'),
        ]),
        jsx(Card, { key: 'write', title: '代她写一条' }, [
          jsx('textarea', { key: 't', className: 'lx-area', value: note, placeholder: '以「你」的口吻代她写一条笔记…', onChange: function (e) { setNote(e.target.value) } }),
          jsx('div', { key: 'r', className: 'lx-row' }, [jsx('button', { key: 'b', type: 'button', className: 'lx-btn primary', disabled: post.busy || !note.trim(), onClick: saveNote }, '保存'), jsx('span', { key: 'n', className: 'lx-note' }, '真实写 her_notes.jsonl（tag=manual）')]),
          post.out ? jsx('div', { key: 'o', className: 'lx-note' }, post.out) : null,
        ]),
      ]),
      photo ? jsx('div', { key: 'light', className: 'lx-card', style: { position: 'fixed', inset: 24, zIndex: 50, overflow: 'auto' } }, [
        jsx('div', { key: 'r', className: 'lx-row' }, [jsx('b', { key: 'n' }, photo.name), jsx('button', { key: 'x', type: 'button', className: 'lx-btn ghost', onClick: function () { setPhoto(null) } }, '关闭')]),
        jsx('img', { key: 'i', src: photo.url || (API.media + '?src=doodle&name=' + encodeURIComponent(photo.name)), alt: photo.name, style: { maxWidth: '100%', maxHeight: '80vh', display: 'block', margin: '8px auto' } }),
      ]) : null,
    ]
  }

  // ---------------- Coo 占位形象（Live2D 不可用时的兜底） ----------------
  var PALETTES = {
    mint: { label: '薄荷绿', l: ['#1B1626', '#00A870'], d: ['#FFFFFF', '#2FD59B'] },
    mono: { label: '单色', l: ['#1B1626', '#5B5B5B'], d: ['#FFFFFF', '#B9B9B9'] },
    navigator: { label: '领航员', l: ['#14213A', '#1F6FE0'], d: ['#FFFFFF', '#5EA3FF'] },
    claude: { label: '克劳德', l: ['#2A1C16', '#C9623F'], d: ['#FFFFFF', '#E58B69'] },
    fox: { label: '红狐狸', l: ['#26140F', '#DD3526'], d: ['#FFFFFF', '#FF6655'] },
    purple: { label: '虚式茈', l: ['#1D1430', '#8B3DF0'], d: ['#FFFFFF', '#B98AFF'] },
    lemon: { label: '柠檬黄', l: ['#252010', '#D9B300'], d: ['#FFFFFF', '#FFE14F'] },
    lantern: { label: '灯笼', l: ['#241017', '#C43D5A'], d: ['#FFFFFF', '#FF7D95'] },
    grail: { label: '圣杯', l: ['#1B1626', '#8E6A1F'], d: ['#FFFFFF', '#E0B458'] },
    forge: { label: '锻造', l: ['#201310', '#A34A22'], d: ['#FFFFFF', '#FF8C55'] },
    heart: { label: '心', l: ['#261018', '#D13B62'], d: ['#FFFFFF', '#FF7A9C'] },
    winter: { label: '冬', l: ['#141C24', '#4D8FBF'], d: ['#FFFFFF', '#8CCCF2'] },
    naicoo: { label: 'NaiCoo', l: ['#1B1626', '#FCE44E'], d: ['#FCE44E', '#07060B'] },
  }
  var HEADS = ['none', 'cat', 'bear', 'bunny', 'antenna', 'halo', 'tophat', 'party', 'sailor']
  var SIDES = ['none', 'headphones', 'feather', 'earring', 'clip', 'bow']
  var GLASSES = ['none', 'round', 'square', 'monocle']
  var NECKS = ['none', 'bowtie', 'bell', 'scarf']
  var HEAD_LABEL = { none: '无', cat: '猫耳', bear: '熊耳', bunny: '兔耳', antenna: '天线', halo: '光环', tophat: '礼帽', party: '派对帽', sailor: '水手帽' }
  var SIDE_LABEL = { none: '无', headphones: '耳机', feather: '羽毛', earring: '耳坠', clip: '发夹', bow: '蝴蝶结' }
  var GLASSES_LABEL = { none: '无', round: '圆框', square: '方框', monocle: '单片' }
  var NECK_LABEL = { none: '无', bowtie: '领结', bell: '铃铛', scarf: '围巾' }
  function CooFigure(props) {
    var skin = props.skin || {}
    var p = PALETTES[skin.palette] || { label: '未知配色', l: ['#1B1626', '#4D6BFE'], d: ['#FFFFFF', '#7C93FF'] }
    var colors = skin.colors || {}
    var body = colors.body || p.l[0]
    var main = colors.main || p.l[1]
    var light = colors.light || p.d[1]
    var eye = colors.eye || p.l[1]
    var theme = props.theme || 'dark'
    var bg = theme === 'light' ? '#f4f2ea' : 'transparent'
    var head = skin.head || 'none'
    var side = skin.side || 'none'
    var glasses = skin.glasses || 'none'
    var neck = skin.neck || 'none'
    var kids = [
      jsx('ellipse', { key: 'shadow', cx: 75, cy: 154, rx: 38, ry: 7, fill: 'rgba(0,0,0,.22)' }),
      jsx('path', { key: 'body', d: 'M44 126 Q44 96 75 96 Q106 96 106 126 L106 143 Q106 154 95 154 L55 154 Q44 154 44 143 Z', fill: body }),
      jsx('path', { key: 'belly', d: 'M58 128 Q75 118 92 128 L92 146 Q75 152 58 146 Z', fill: light, opacity: .9 }),
      jsx('circle', { key: 'head', cx: 75, cy: 72, r: 40, fill: body }),
      jsx('circle', { key: 'face', cx: 75, cy: 78, r: 31, fill: light, opacity: .96 }),
      jsx('circle', { key: 'eye1', cx: 63, cy: 78, r: 4.2, fill: eye }),
      jsx('circle', { key: 'eye2', cx: 87, cy: 78, r: 4.2, fill: eye }),
      jsx('circle', { key: 'hl1', cx: 64.5, cy: 76.5, r: 1.2, fill: '#fff' }),
      jsx('circle', { key: 'hl2', cx: 88.5, cy: 76.5, r: 1.2, fill: '#fff' }),
      jsx('path', { key: 'mouth', d: 'M69 89 Q75 94 81 89', fill: 'none', stroke: '#3b3442', strokeWidth: 1.6, strokeLinecap: 'round' }),
      jsx('ellipse', { key: 'b1', cx: 56, cy: 87, rx: 5, ry: 2.6, fill: main, opacity: .35 }),
      jsx('ellipse', { key: 'b2', cx: 94, cy: 87, rx: 5, ry: 2.6, fill: main, opacity: .35 }),
    ]
    if (head === 'cat' || head === 'bear') kids.push(jsx('path', { key: 'ear1', d: head === 'cat' ? 'M45 48 L38 24 L63 38 Z' : 'M46 43 Q42 25 58 30 Q60 42 58 47 Z', fill: body }), jsx('path', { key: 'ear2', d: head === 'cat' ? 'M105 48 L112 24 L87 38 Z' : 'M104 43 Q108 25 92 30 Q90 42 92 47 Z', fill: body }))
    if (head === 'bunny') kids.push(jsx('ellipse', { key: 'e1', cx: 57, cy: 24, rx: 9, ry: 23, fill: body }), jsx('ellipse', { key: 'e2', cx: 93, cy: 24, rx: 9, ry: 23, fill: body }), jsx('ellipse', { key: 'e3', cx: 57, cy: 25, rx: 4, ry: 15, fill: light }), jsx('ellipse', { key: 'e4', cx: 93, cy: 25, rx: 4, ry: 15, fill: light }))
    if (head === 'antenna') kids.push(jsx('path', { key: 'ant', d: 'M75 33 Q75 18 84 14', fill: 'none', stroke: body, strokeWidth: 3 }), jsx('circle', { key: 'bulb', cx: 85, cy: 13, r: 4, fill: main }))
    if (head === 'halo') kids.push(jsx('ellipse', { key: 'halo', cx: 75, cy: 27, rx: 22, ry: 5, fill: 'none', stroke: light, strokeWidth: 3 }))
    if (head === 'tophat' || head === 'party') kids.push(jsx('path', { key: 'hat', d: head === 'tophat' ? 'M49 36 L58 8 L92 8 L101 36 Z' : 'M75 6 L98 36 L52 36 Z', fill: body }), jsx('rect', { key: 'band', x: 49, y: 31, width: 52, height: 6, rx: 2, fill: main }))
    if (head === 'sailor') kids.push(jsx('path', { key: 'cap', d: 'M39 46 Q75 18 111 46 Q75 38 39 46 Z', fill: body }), jsx('rect', { key: 'capband', x: 45, y: 43, width: 60, height: 5, rx: 2, fill: main }))
    if (side === 'headphones') kids.push(jsx('path', { key: 'hp', d: 'M34 62 Q34 22 75 22 Q116 22 116 62', fill: 'none', stroke: main, strokeWidth: 5 }), jsx('rect', { key: 'cup1', x: 28, y: 56, width: 12, height: 22, rx: 6, fill: main }), jsx('rect', { key: 'cup2', x: 110, y: 56, width: 12, height: 22, rx: 6, fill: main }))
    if (side === 'feather') kids.push(jsx('path', { key: 'ft', d: 'M112 50 Q128 32 122 18 Q108 28 106 46 Z', fill: light }))
    if (side === 'earring') kids.push(jsx('circle', { key: 'er', cx: 112, cy: 84, r: 3.6, fill: main }))
    if (side === 'clip') kids.push(jsx('rect', { key: 'clip', x: 100, y: 42, width: 12, height: 5, rx: 2, fill: main, transform: 'rotate(-18 106 44)' }))
    if (side === 'bow') kids.push(jsx('path', { key: 'bow', d: 'M104 44 L94 36 L94 52 Z M104 44 L114 36 L114 52 Z', fill: main }))
    if (glasses === 'round') kids.push(jsx('circle', { key: 'g1', cx: 63, cy: 78, r: 9, fill: 'none', stroke: '#3b3442', strokeWidth: 1.8 }), jsx('circle', { key: 'g2', cx: 87, cy: 78, r: 9, fill: 'none', stroke: '#3b3442', strokeWidth: 1.8 }), jsx('path', { key: 'gb', d: 'M72 78 L78 78', stroke: '#3b3442', strokeWidth: 1.8 }))
    if (glasses === 'square') kids.push(jsx('rect', { key: 'g1', x: 53, y: 69, width: 19, height: 17, rx: 3, fill: 'none', stroke: '#3b3442', strokeWidth: 1.8 }), jsx('rect', { key: 'g2', x: 78, y: 69, width: 19, height: 17, rx: 3, fill: 'none', stroke: '#3b3442', strokeWidth: 1.8 }), jsx('path', { key: 'gb', d: 'M72 77 L78 77', stroke: '#3b3442', strokeWidth: 1.8 }))
    if (glasses === 'monocle') kids.push(jsx('circle', { key: 'm1', cx: 87, cy: 78, r: 10, fill: 'none', stroke: main, strokeWidth: 2 }), jsx('path', { key: 'chain', d: 'M97 83 Q106 96 100 110', fill: 'none', stroke: main, strokeWidth: 1 }))
    if (neck === 'bowtie') kids.push(jsx('path', { key: 'nt', d: 'M66 101 L56 94 L56 108 Z M66 101 L76 94 L76 108 Z', fill: main }), jsx('circle', { key: 'kn', cx: 66, cy: 101, r: 3, fill: light }))
    if (neck === 'bell') kids.push(jsx('circle', { key: 'bell', cx: 75, cy: 103, r: 5, fill: main }), jsx('circle', { key: 'bell2', cx: 75, cy: 105, r: 1.8, fill: '#3b3442' }))
    if (neck === 'scarf') kids.push(jsx('path', { key: 'sc', d: 'M54 96 Q75 108 96 96 L96 105 Q75 116 54 105 Z', fill: main }))
    return jsx('svg', { viewBox: '0 0 150 170', className: 'lx-pet-svg', role: 'img', 'aria-label': 'Coo 占位形象预览' }, [jsx('rect', { key: 'bg', x: 0, y: 0, width: 150, height: 170, rx: 18, fill: bg }), ...kids])
  }

  // ---------------- 相伴 ----------------
  function CompanionView() {
    var f = useFetch(API.studio + '?view=companion', 10000)
    var d = f.data || {}
    var video = d.video || {}
    var state = (video.state && video.state.data) || {}
    var settings = (video.settings && video.settings.data) || {}
    var hist = (video.history && video.history.data) || {}
    return jsx(VideoPanel, { key: 'v', state: state, settings: settings, hist: hist, reload: f.reload })
  }
  function VideoPanel(props) {
    var st = props.state || {}
    var hist = props.hist || {}
    var settings = props.settings || {}
    var s2 = react.useState('')
    var status = s2[0]; var setStatus = s2[1]
    var s3 = react.useState(false)
    var connected = s3[0]; var setConnected = s3[1]
    var wsRef = react.useRef(null)
    var audioRef = react.useRef(null)
    var s4 = react.useState('')
    var caption = s4[0]; var setCaption = s4[1]
    var camRef = react.useRef(null)
    var streamRef = react.useRef(null)
    var s5 = react.useState(false)
    var camOn = s5[0]; var setCamOn = s5[1]
    var s6 = react.useState(false)
    var rec = s6[0]; var setRec = s6[1]
    var mediaRef = react.useRef(null)
    var chunksRef = react.useRef([])
    var post = useJsonPost()
    react.useEffect(function () {
      var proto = location.protocol === 'https:' ? 'wss:' : 'ws:'
      var sid = 'dsh-ui-' + Date.now()
      var ws = new WebSocket(proto + '//' + location.host + API.wsVideo + '?sid=' + encodeURIComponent(sid) + '&panel=1')
      wsRef.current = ws
      ws.onopen = function () { setConnected(true); setStatus('已连接 8003 /ws（经插件同源代理，panel=1 静音观察）') }
      ws.onerror = function () { setStatus('WebSocket 连接失败：8003 或插件 upgrade 路由不可用') }
      ws.onclose = function () { setConnected(false) }
      ws.onmessage = function (ev) {
        var m = null; try { m = JSON.parse(ev.data) } catch (e) { return }
        if (m.type === 'status') setStatus('状态：' + text(m.status || m.value))
        else if (m.type === 'audio' && m.audio) { if (audioRef.current) { audioRef.current.src = 'data:audio/mp3;base64,' + m.audio; audioRef.current.play().catch(function () {}) } }
        else if (m.type === 'error') setStatus('鱼脑错误：' + text(m.error || m.message))
        else if (m.type === 'hello' || m.type === 'ready') setStatus('8003 已就绪')
      }
      return function () {
        try { ws.close() } catch (e) {}
        try { if (audioRef.current) { audioRef.current.pause(); audioRef.current.src = '' } } catch (e) {}
        try { if (streamRef.current) streamRef.current.getTracks().forEach(function (t) { t.stop() }) } catch (e) {}
        try { if (mediaRef.current && mediaRef.current.state && mediaRef.current.state !== 'inactive') mediaRef.current.stop() } catch (e) {}
        try { if (mediaRef.current && mediaRef.current.stream) mediaRef.current.stream.getTracks().forEach(function (t) { t.stop() }) } catch (e) {}
        streamRef.current = null
        mediaRef.current = null
      }
    }, [])
    function startCam() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setCaption('浏览器不支持 getUserMedia'); return }
      navigator.mediaDevices.getUserMedia({ video: true, audio: false }).then(function (stream) {
        streamRef.current = stream
        if (camRef.current) { camRef.current.srcObject = stream; camRef.current.play().catch(function () {}) }
        setCamOn(true)
      }).catch(function (e) { setCaption('摄像头不可用：' + String((e && e.message) || e)) })
    }
    function shoot() {
      var v = camRef.current; if (!v || !v.videoWidth) { setCaption('请先打开摄像头'); return }
      var c = document.createElement('canvas'); c.width = 640; c.height = Math.round(640 * v.videoHeight / v.videoWidth)
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height)
      c.toBlob(function (blob) {
        if (!blob) { setCaption('抓帧失败'); return }
        fetch(API.videoLook, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob }).then(function (r) { return r.json() }).then(function (r) {
          setCaption(r && r.ok ? ('她看到：' + text((r.data && r.data.caption) || '')) : ('抓帧失败：' + text((r && r.error) || '未知')))
        }).catch(function (e) { setCaption('抓帧失败：' + String((e && e.message) || e)) })
      }, 'image/jpeg', 0.78)
    }
    function toggleRec() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setStatus('浏览器不支持录音'); return }
      if (rec) { if (mediaRef.current) mediaRef.current.stop(); setRec(false); return }
      navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
        var mr = new MediaRecorder(stream, { mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '' })
        chunksRef.current = []
        mr.ondataavailable = function (e) { if (e.data && e.data.size) chunksRef.current.push(e.data) }
        mr.onstop = function () {
          stream.getTracks().forEach(function (t) { t.stop() })
          var blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' })
          if (blob.size < 1000) { setStatus('录音太短（<1000B），8003 会拒绝'); return }
          setStatus('上传语音到 8003 /api/voice…')
          fetch(API.videoAudio, { method: 'POST', headers: { 'content-type': blob.type || 'audio/webm' }, body: blob }).then(function (r) { return r.json() }).then(function (r) {
            if (r && r.ok && r.data) {
              setStatus('转写：' + text(r.data.transcript || '—') + ' · 回复：' + text(r.data.text || '—'))
              if (r.data.audio && audioRef.current) { audioRef.current.src = 'data:audio/mp3;base64,' + r.data.audio; audioRef.current.play().catch(function () {}) }
            } else setStatus('语音失败：' + text((r && r.error) || '未知'))
          }).catch(function (e) { setStatus('语音失败：' + String((e && e.message) || e)) })
        }
        mediaRef.current = mr
        mr.start()
        setRec(true)
      }).catch(function (e) { setStatus('麦克风不可用：' + String((e && e.message) || e)) })
    }
    function act(action, body, label) {
      post.run(API.videoJson + '?path=' + encodeURIComponent(action), body || {}, label).then(function (r) { if (r) { setStatus(label + '：' + JSON.stringify(r.data || r)); props.reload && props.reload() } })
    }
    if (props.compact) {
      return jsx('div', { className: 'lh-call-body' }, [
        jsx('div', { key: 'stage', className: 'lh-call-stage' }, [
          jsx(HerStage, { key: 'st' }),
          jsx('video', { key: 'v', ref: camRef, className: camOn ? 'lh-call-pip' : 'lx-hidden', muted: true, playsInline: true }),
          jsx('div', { key: 's', className: 'lh-call-status' }, [
            jsx('div', { key: 'a', className: 'lh-call-line' }, status || '正在连接 8003…'),
            caption ? jsx('div', { key: 'b', className: 'lh-call-line' }, caption) : null,
          ]),
          jsx('audio', { key: 'au', ref: audioRef, className: 'lx-hidden' }),
        ]),
        jsx('div', { key: 'ctl', className: 'lh-call-ctl' }, [
          jsx('button', { key: 'm', type: 'button', className: 'lh-call-btn', 'data-on': rec, onClick: toggleRec }, rec ? '停止说话' : '说一句'),
          jsx('button', { key: 'c', type: 'button', className: 'lh-call-btn', 'data-on': camOn, onClick: startCam }, camOn ? '摄像头已开' : '打开摄像头'),
          jsx('button', { key: 'l', type: 'button', className: 'lh-call-btn', disabled: !camOn, onClick: shoot }, '看看她'),
          jsx('button', { key: 'x', type: 'button', className: 'lh-call-btn danger', onClick: function () { if (props.onClose) props.onClose() } }, '挂断'),
        ]),
      ])
    }
    return jsx('div', { className: 'lx-grid two' }, [
      jsx(Card, { key: 'stage', title: '视频通话 · 原生舞台', badge: jsx(Pill, { key: 'b', tone: connected ? 'ok' : 'bad', dot: true }, connected ? 'WS 已连接' : 'WS 未连接') }, [
        jsx('div', { key: 's', className: 'lx-stage' }, [
          jsx('div', { key: 'o', className: 'st-orb' }),
          jsx('div', { key: 't', className: 'st-title' }, '她的视频舞台'),
          jsx('div', { key: 'd', className: 'st-sub' }, 'Live2D 素材缺失：不显示假模型。视频通话的语音、字幕与陪玩控制仍走真实 8003。'),
          jsx('div', { key: 'st', className: 'st-sub' }, status || '等待连接…'),
          caption ? jsx('div', { key: 'c', className: 'st-sub' }, caption) : null,
          jsx('audio', { key: 'a', ref: audioRef, controls: true, className: 'lx-hidden' }),
        ]),
        jsx('div', { key: 'cam', className: 'lx-row' }, [
          jsx('button', { key: 'b', type: 'button', className: 'lx-btn', onClick: startCam }, camOn ? '摄像头已开' : '打开摄像头'),
          jsx('button', { key: 's', type: 'button', className: 'lx-btn', onClick: shoot, disabled: !camOn }, '抓一帧给她看'),
          jsx('button', { key: 'r', type: 'button', className: rec ? 'lx-btn danger' : 'lx-btn', onClick: toggleRec }, rec ? '停止录音' : '按住说话（点击开始）'),
        ]),
        jsx('video', { key: 'v', ref: camRef, className: camOn ? 'lx-video' : 'lx-hidden', muted: true, playsInline: true }),
        jsx('div', { key: 'meta', className: 'lx-note' }, '设置：视觉间隔 ' + text(settings.vision_interval_ms) + 'ms · 最大 token ' + text(settings.vision_max_tokens) + ' · 摄像头模式 ' + text(settings.camera_mode) + ' · 采集间隔 ' + text(settings.camera_interval_ms) + 'ms'),
      ]),
      jsx(Card, { key: 'text', title: '对话入口 · 已迁到 DSH 原生会话' }, [
        jsx('div', { key: 'l', className: 'lx-note' }, '对话只在中央 DSH 会话区进行：插件把身份、此刻情绪生理与相关记忆注入那里，并把这一轮写回鱼脑。这里不再提供第二个聊天输入框。'),
        jsx('div', { key: 'act', className: 'lx-row' }, [
          jsx('button', { key: 'f', type: 'button', className: 'lx-btn', onClick: function () { act('/api/companion/flush', { clear: true }, '转写冲刷') } }, '清空转写'),
        ]),
        jsx('div', { key: 'st', className: 'lx-note' }, '当前：on=' + String(st.on) + ' · play=' + String(st.play) + ' · video_clients=' + text(st.video_clients) + ' · pet_clients=' + text(st.pet_clients) + ' · overlay_pids=' + JSON.stringify(st.overlay_pids || [])),
        hist && hist.items ? jsx('div', { key: 'h', className: 'lx-note' }, '历史：' + JSON.stringify(hist).slice(0, 240)) : null,
      ]),
    ])
  }
  function SystemView() {
    var f = useFetch(API.studio + '?view=system', 8000)
    var d = f.data || {}
    var cfgF = useFetch(API.config, 0)
    var cfgSnap = cfgF.data || {}
    var services = Array.isArray(d.services) ? d.services : []
    var hub = d.hub || {}
    var hs = (hub.status && hub.status.data) || {}
    var perms = (hub.permissions && hub.permissions.data && hub.permissions.data.items) || []
    var ops = (hub.ops && hub.ops.data) || {}
    var runtime = (hub.runtime && hub.runtime.data) || {}
    var hands = (d.hands && d.hands.data) || {}
    var fish = d.fish || {}
    var live2d = d.live2d || {}
    var meta = cfgSnap.meta || {}
    var cfg = cfgSnap.config || {}
    // 首次 GET /config 完成前 form 为 null；渲染直接回落到已取到的 cfg，避免输入框先渲染成空值后再也回填不上。
    var s = react.useState(null)
    var form0 = s[0]; var setForm = s[1]
    var form = form0 && Object.keys(form0).length ? form0 : cfg
    var s2 = react.useState('')
    var msg = s2[0]; var setMsg = s2[1]
    var post = useJsonPost()
    react.useEffect(function () {
      if (!cfgSnap || !cfgSnap.ok || !cfgSnap.config) return
      var next = JSON.parse(JSON.stringify(cfgSnap.config))
      if (next && Object.keys(next).length) setForm(next)
    }, [cfgSnap.at])
    // M4-5 §5.11-4：进入设置页即拉一次，之后每 10s 刷新 /sys/health；失败只显示「健康状态不可用」，绝不冒充绿。
    var sHealth = react.useState({ data: null, error: null, loading: true, at: 0 })
    var health = sHealth[0]; var setHealth = sHealth[1]
    var sTim = react.useState({ data: null, source: '', error: null, at: 0 })
    var timings = sTim[0]; var setTimings = sTim[1]
    react.useEffect(function () {
      var alive = true
      function loadHealth() {
        fetchJson(API.sysHealth).then(function (hd) {
          if (!alive) return
          if (!healthStatusOf(hd)) { setHealth({ data: null, error: (hd && hd.error) || '健康状态不可用', loading: false, at: Date.now() }); return }
          // /sys/health 契约只带四态/findings；protocol.held（count/warn/reasons）若未内联则从 /outbox 的 protocol 读取，失败不冒充可见。
          if (hd.protocol && hd.protocol.held) { setHealth({ data: hd, error: null, loading: false, at: Date.now() }); return }
          return fetchJson(API.outbox).then(function (od) {
            if (!alive) return
            var merged = hd
            if (od && od.protocol) merged = Object.assign({}, hd, { protocol: od.protocol })
            setHealth({ data: merged, error: null, loading: false, at: Date.now() })
          }).catch(function () {
            if (alive) setHealth({ data: hd, error: null, loading: false, at: Date.now() })
          })
        }).catch(function (e) {
          if (alive) setHealth({ data: null, error: String((e && e.message) || e || '健康状态不可用'), loading: false, at: Date.now() })
        })
      }
      function loadTimings() {
        function fallbackTimings(err) {
          return fetchJson(API.voiceTimings).then(function (d2) {
            if (!alive) return
            if (d2 && d2.ok) setTimings({ data: d2, source: 'voice', error: null, at: Date.now() })
            else setTimings({ data: null, source: 'voice', error: (d2 && d2.error) || err || '未采集', at: Date.now() })
          }).catch(function (e2) {
            if (alive) setTimings({ data: null, source: '', error: String((e2 && e2.message) || e2 || err || '未采集'), at: Date.now() })
          })
        }
        fetchJson(API.sysTimings).then(function (td) {
          if (!alive) return
          if (td && td.ok) setTimings({ data: td, source: 'sys', error: null, at: Date.now() })
          else return fallbackTimings((td && td.error) || 'sys/timings 不可用')
        }).catch(function () {
          if (alive) return fallbackTimings('sys/timings 不可用')
        })
      }
      function loadAll() { loadHealth(); loadTimings() }
      loadAll()
      var timer = setInterval(loadAll, 10000)
      return function () { alive = false; clearInterval(timer) }
    }, [])
    function getPath(obj, key) { var parts = key.split('.'); var x = obj; for (var i = 0; i < parts.length; i++) { if (x == null) return undefined; x = x[parts[i]] } return x }
    function setPath(key, val) { setForm(function (old) { var cp = JSON.parse(JSON.stringify(old || cfg || {})); var parts = key.split('.'); var x = cp; for (var i = 0; i < parts.length - 1; i++) { if (!x[parts[i]] || typeof x[parts[i]] !== 'object') x[parts[i]] = {}; x = x[parts[i]] } x[parts[parts.length - 1]] = val; return cp }) }
    function save() {
      post.run(API.config, { config: form || cfg }, '保存配置并写入鱼脑').then(function (r) { if (r && r.ok) { setMsg('已保存；鱼脑同步：' + JSON.stringify(r.applied || r.fishSync || null)); cfgF.reload(); f.reload() } else setMsg('保存失败：' + text((r && r.error) || '未知')) })
    }
    function sections() {
      var out = []
      ;((meta && meta.sections) || []).forEach(function (sec) {
        var items = (sec.items || []).map(function (it) {
          var v = getPath(form, it.key)
          var control
          if (it.type === 'boolean') control = jsx('input', { type: 'checkbox', checked: !!v, onChange: function (e) { setPath(it.key, e.target.checked) } })
          else if (it.type === 'number') control = jsx('input', { className: 'lx-input', type: 'number', value: v == null ? '' : v, min: it.min, max: it.max, step: it.step || 1, onChange: function (e) { setPath(it.key, Number(e.target.value)) } })
          else control = jsx('input', { className: 'lx-input', type: it.type === 'password' ? 'password' : 'text', value: v == null ? '' : String(v), onChange: function (e) { setPath(it.key, e.target.value) } })
          return jsx(Field, { key: it.key, label: (it.label === 'DSH Provider' ? 'DSH 模型供应商' : it.label === 'top_p' ? '核采样阈值（top_p）' : it.label), desc: it.desc }, control)
        })
        out.push(jsx(Card, { key: sec.id, title: sec.title }, [sec.note ? jsx('div', { key: 'n', className: 'lx-note' }, sec.note) : null, jsx('div', { key: 'f' }, items), sec.fish ? jsx('div', { key: 'fish', className: 'lx-codebox' }, '鱼脑 llm_config：' + text(sec.fish.path) + '\n存在=' + String(sec.fish.exists) + ' · managed=' + String(sec.fish.managed) + '\napi_base=' + text(sec.fish.apiBase) + '\nmodel=' + text(sec.fish.model)) : null]))
      })
      return out
    }
    var hst = healthStatusOf(health.data)
    var hd = health.data || {}
    var prot = (hd.protocol && typeof hd.protocol === 'object') ? hd.protocol : {}
    var held = (prot.held && typeof prot.held === 'object') ? prot.held : ((hd.held && typeof hd.held === 'object') ? hd.held : {})
    var failedFaces = listText(hd.failedFaces)
    var skippedChecks = listText(hd.skippedChecks)
    var healthWarnings = listText(hd.warnings)
    var heldCount = isNum(held.count) ? held.count : (isNum(hd.heldCount) ? hd.heldCount : null)
    var heldWarnText = healthWarnings.filter(function (w) { return /protocol\.held\.warn/.test(w) })[0] || ''
    if (!isNum(heldCount) && heldWarnText) { var mh = /count=(\d+)/.exec(heldWarnText); if (mh) heldCount = Number(mh[1]) }
    var heldWarn = held.warn === true || !!heldWarnText
    var heldReasons = listText(held.reasons && held.reasons.length ? held.reasons : (hd.heldReasons || []))
    if (!heldReasons.length && heldWarnText) { var mr = /reasons=([^)]*)/.exec(heldWarnText); if (mr && mr[1] && mr[1] !== 'warn') heldReasons = mr[1].split(',').filter(Boolean) }
    var heldKnown = isNum(heldCount)
    var timingRows = extractTimings(timings.data)
    var timingStages = extractTimingStages(timings.data)
    var timingRecent = hasRecentTimings(timings.data)
    var healthPending = !hst && health.loading
    var healthBadge = jsx(Pill, { key: 'hb', tone: hst ? HEALTH_TONE[hst] : 'mute', dot: true, 'data-health-status': hst || (healthPending ? 'checking' : 'unavailable') }, hst ? (hst + ' · ' + HEALTH_LABEL[hst]) : (healthPending ? '检查中…' : '不可用'))
    var healthCard = jsx(Card, { key: 'health', title: '系统健康', badge: healthBadge }, [
      healthPending ? jsx('div', { key: 'ld', className: 'lx-note', 'data-lysmor-health': 'loading' }, '检查中…') : null,
      (!hst && !healthPending) ? jsx('div', { key: 'na', className: 'lx-note', 'data-lysmor-health': 'unavailable' }, '健康状态不可用' + (health.error ? '：' + text(health.error) : '')) : null,
      hst ? jsx('div', { key: 'sum', className: 'lx-row' }, [
        jsx(Pill, { key: 's', tone: HEALTH_TONE[hst], dot: true }, hst + ' · ' + HEALTH_LABEL[hst]),
        jsx(Pill, { key: 'v', tone: 'mute' }, 'protocolVersion ' + text(hd.protocolVersion == null ? '—' : hd.protocolVersion)),
        jsx(Pill, { key: 'h', tone: heldWarn || (heldKnown && heldCount > 100) ? 'bad' : ((heldKnown && heldCount > 0) ? 'warn' : (heldKnown ? 'ok' : 'mute')) }, 'held ' + (heldKnown ? String(heldCount) : '—')),
      ]) : null,
      hst ? jsx('div', { key: 'held', className: 'lx-note', 'data-lysmor-held': heldWarn ? 'warn' : ((heldKnown && heldCount > 0) ? 'info' : (heldKnown ? 'ok' : 'unknown')) }, 'held：' + (heldKnown ? String(heldCount) + ' 条' : '未取到') + ' · warn=' + String(heldWarn) + ' · 原因：' + (heldReasons.length ? heldReasons.join('；') : '—')) : null,
      hst ? jsx('div', { key: 'faces', className: 'lx-note', 'data-lysmor-failed-faces': '1' }, 'failedFaces：' + (failedFaces.length ? failedFaces.join('、') : '无')) : null,
      hst ? jsx('div', { key: 'skipped', className: 'lx-note', 'data-lysmor-skipped-checks': '1' }, 'skippedChecks：' + (skippedChecks.length ? skippedChecks.join('、') : '无')) : null,
      hst && healthWarnings.length ? jsx('div', { key: 'warn', className: 'lx-note' }, 'warnings：' + healthWarnings.join('；')) : null,
      jsx('div', { key: 'timh', className: 'lx-note' }, (timingRecent ? '最近打点（' : '阶段打点（') + (timings.source === 'voice' ? '/voice/timings 回落' : '/sys/timings') + (timingRecent ? '，最近 5 条）' : '）')),
      timingRows.length
        ? jsx(Table, { key: 'tim', cols: ['name', 'ms', 'at'], rows: timingRows.map(function (r) {
          return [text(r.name), isNum(r.ms) ? nfmt(r.ms) : text(r.ms), fmtClock(r.at)]
        }) })
        : jsx('div', { key: 'tim0', className: 'lx-note' }, '未采集'),
      timingStages.length
        ? jsx('div', { key: 'tims', className: 'lx-note' }, '阶段延迟 p50 / p95（ms，前 ' + timingStages.length + ' 个 stage）')
        : null,
      timingStages.length
        ? jsx(Table, { key: 'tims-t', cols: ['stage', 'p50', 'p95'], rows: timingStages.map(function (r) {
          return [text(r.name), r.p50 == null ? '—' : nfmt(r.p50), r.p95 == null ? '—' : nfmt(r.p95)]
        }) })
        : null,
    ])
    return [
      jsx('div', { key: 'svc', className: 'lx-card' }, [
        jsx('h4', { key: 'h' }, f.loading && !services.length ? '服务矩阵（读取中…）' : '服务矩阵（' + services.filter(function (x) { return x.up }).length + '/' + services.length + ' UP）'),
        jsx('div', { key: 'g', className: 'lx-svc' }, services.map(function (x) { return jsx('div', { key: x.id, className: 'sv', title: x.error || x.path }, [jsx('i', { key: 'd', className: cls('lx-dot', x.up ? 'ok' : 'bad') }), jsx('b', { key: 'n' }, x.name), jsx('span', { key: 'p' }, String(x.port) + (x.http ? ' / ' + x.http : ''))]) })),
        jsx('div', { key: 'n', className: 'lx-note' }, '服务端 probeServices 实测（/api/state、/api/stats、/api/house…），失败保留 error。'),
      ]),
      jsx('div', { key: 'cfg', className: 'lx-grid two' }, [
        jsx('div', { key: 'form', style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
          jsx('div', { key: 'p', className: 'lx-note' }, '配置文件：' + text(cfgSnap.configPath || (d.paths && d.paths.configPath) || '') + ' · 宿主模型：' + (cfgSnap.hostModels && cfgSnap.hostModels.ok ? (cfgSnap.hostModels.providers || []).length + ' 个 provider' : text((cfgSnap.hostModels && cfgSnap.hostModels.error) || '未取到'))),
        ].concat(sections())),
        jsx('div', { key: 'right', style: { display: 'flex', flexDirection: 'column', gap: 12 } }, [
          healthCard,
          jsx(Card, { key: 'act', title: '配置动作' }, [
            jsx('div', { key: 'r', className: 'lx-row' }, [
              jsx('button', { key: 's', type: 'button', className: 'lx-btn primary', disabled: post.busy, onClick: save }, '保存并写入鱼脑'),
              jsx('button', { key: 'l', type: 'button', className: 'lx-btn', onClick: function () { cfgF.reload(); f.reload() } }, '重新读取'),
              jsx('button', { key: 'r', type: 'button', className: 'lx-btn', disabled: post.busy, onClick: function () { post.run(API.restore, {}, '恢复鱼脑原配置').then(function () { cfgF.reload() }) } }, '恢复鱼脑原配置'),
            ]),
            msg ? jsx('div', { key: 'm', className: 'lx-note' }, msg) : null,
            post.out ? jsx('div', { key: 'o', className: 'lx-note' }, post.out) : null,
            jsx('div', { key: 'n', className: 'lx-note' }, '保存会把 llm_config.api_base 指向当前宿主。多宿主并行时不再互相抢占：原指向的代理仍存活就保持不动，已不可用才自愈接管（宿主启动时也会自动对齐一次）。'),
          ]),
          jsx(Card, { key: 'hub', title: 'Hub 状态与 ops' }, [
            jsx('div', { key: 's', className: 'lx-row' }, [jsx(Pill, { key: 'a', tone: hs.ok ? 'ok' : 'bad' }, 'Hub ' + (hs.ok ? 'OK' : '异常')), jsx(Pill, { key: 'b', tone: runtime.ok ? 'ok' : 'warn' }, 'runtime ' + (runtime.ok ? 'OK' : '异常'))]),
            hs.her ? jsx('div', { key: 'h', className: 'lx-note' }, 'her：情绪 ' + text(hs.her.emotion_level) + ' · 精力 ' + nfmt(hs.her.energy) + ' · 饥饿 ' + nfmt(hs.her.hunger) + ' · 活动 ' + text(hs.her.activity)) : null,
            jsx('div', { key: 'o', className: 'lx-note' }, 'ops：turns=' + text(ops.turns) + ' · avg_latency=' + text(ops.avg_latency_ms) + 'ms · avg_selected=' + text(ops.avg_selected) + ' · by_src=' + JSON.stringify(ops.by_src || {})),
            jsx('div', { key: 'r', className: 'lx-note' }, 'runtime：' + JSON.stringify(runtime).slice(0, 240)),
            jsx('div', { key: 'n', className: 'lx-note' }, 'she_state：' + text((hs && hs.she) || '8009 /api/she 当前未生成')),
          ]),
          jsx(Card, { key: 'perm', title: '权限（' + perms.length + '）' }, perms.length ? jsx(Table, { cols: ['能力', '级别', '状态', '范围'], rows: perms.map(function (p) { return [text(p.name), text(p.level), text(p.status), text(p.scope)] }) }) : jsx(Empty, { key: 'e', title: '8009 /api/permissions 无数据', path: '8009 /api/permissions' })),
          jsx(Card, { key: 'hands', title: '她的手（只读）' }, [
            jsx('div', { key: 'r', className: 'lx-row' }, [jsx(Pill, { key: 'a', tone: hands.ok ? 'ok' : 'warn' }, '8010 ' + (hands.ok ? '在线' : '离线')), jsx(Pill, { key: 'b' }, 'companion_on=' + String(hands.companion_on))]),
            jsx('div', { key: 'p', className: 'lx-note' }, 'physical_actions：' + ((hands.physical_actions || []).join('、') || '—')),
            jsx('div', { key: 'a', className: 'lx-note' }, 'actions：' + ((hands.actions || []).join('、') || '—') + ' · apps：' + ((hands.apps || []).join('、') || '—')),
            jsx('div', { key: 'n', className: 'lx-note' }, '写操作不注册为 DSH 工具：需要桌面会话与用户在场，机制上不满足 agent 工具的确定性。'),
          ]),
          jsx(Card, { key: 'fish', title: '鱼脑 / 主动性 / Live2D' }, [
            jsx('div', { key: 'r', className: 'lx-row' }, [
              jsx(Pill, { key: 'a', tone: (fish.health && fish.health.data && fish.health.data.ok) ? 'ok' : 'bad' }, 'health'),
              jsx(Pill, { key: 'b', tone: (fish.proactive && fish.proactive.data && fish.proactive.data.live) ? 'ok' : 'warn' }, 'proactive live=' + text(fish.proactive && fish.proactive.data && fish.proactive.data.live)),
              jsx(Pill, { key: 'c', tone: (fish.alert && fish.alert.data && fish.alert.data.active) ? 'bad' : 'ok' }, 'alert=' + text(fish.alert && fish.alert.data && fish.alert.data.active)),
              jsx(Pill, { key: 'd', tone: live2d.blocked ? 'warn' : 'ok' }, 'Live2D ' + (live2d.blocked ? '素材缺失' : '可访问')),
            ]),
            jsx('div', { key: 'p', className: 'lx-note' }, 'proactive：' + JSON.stringify(fish.proactive && fish.proactive.data || {}).slice(0, 260)),
            jsx('div', { key: 't', className: 'lx-note' }, 'today：' + JSON.stringify(fish.today && fish.today.data || {}).slice(0, 260)),
            jsx('div', { key: 'l', className: 'lx-note' }, 'Live2D model：' + text(live2d.modelUrl) + ' · HTTP ' + text(live2d.modelStatus)),
          ]),
          jsx(Card, { key: 'paths', title: '路径与配置' }, [
            jsx('div', { key: 'r', className: 'lx-codebox' }, 'repo=' + text(d.paths && d.paths.repo) + '\nfishRoot=' + text(d.paths && d.paths.fishRoot) + '\nconfig=' + text(d.paths && d.paths.configPath)),
          ]),
        ]),
      ]),
    ]
  }

  // ---------------- 页签外壳 ----------------
  function PaneBody(props) {
    var info = null
    try { if (props && typeof props.useTabInfo === 'function') info = props.useTabInfo() } catch (e) { info = null }
    var tab = (info && info.tab) || null
    var tabActions = (tab && tab.actions) || null
    var pane = props.pane
    var def = paneDef(pane)
    var body = null
    if (pane === 'now') body = jsx(NowView, { tabActions: tabActions })
    else if (pane === 'session') body = jsx(SessionView, { tabActions: tabActions, session: (info && info.session) || null })
    else if (pane === 'persona') body = jsx(PersonaView, { tabActions: tabActions, session: (info && info.session) || null })
    else if (pane === 'life') body = jsx(LifeView, {})
    else if (pane === 'memory') body = jsx(MemoryView, {})
    else if (pane === 'home') body = jsx(HomeView, {})
    else if (pane === 'gallery') body = jsx(GalleryView, {})
    else if (pane === 'companion') body = jsx(CompanionView, {})
    else if (pane === 'system') body = jsx(SystemView, {})
    return jsx('div', { className: 'lx', 'data-lysmor-view': pane }, [
      jsx('header', { className: 'lx-head', key: 'h' }, [
        jsx('div', { className: 'lx-mark', key: 'm' }, jsx(LysmorIcon, { size: 17 })),
        jsx('div', { className: 'lx-title', key: 't' }, [jsx('b', { key: 'b' }, 'Lysmor · ' + def.label), jsx('span', { key: 's' }, def.desc)]),
        jsx('div', { className: 'lx-head-right', key: 'r' }, [
          jsx('span', { key: 'pill', className: 'lx-pill' }, '原生 UI · 0 iframe'),
          jsx('button', { key: 'open', type: 'button', className: 'lx-btn ghost', onClick: function () { openPane('now', tabActions) } }, '此刻'),
        ]),
      ]),
      jsx('nav', { className: 'lx-nav', key: 'n' }, PANES.map(function (p) {
        return jsx('button', { key: p.id, type: 'button', className: pane === p.id ? 'on' : '', title: p.desc, onClick: function () { if (pane !== p.id) openPane(p.id, tabActions) } }, p.label)
      })),
      jsx('div', { className: 'lx-body', key: 'b' }, body),
    ])
  }
  var BODY_CACHE = {}
  function makePaneBody(pane) {
    if (!BODY_CACHE[pane]) {
      BODY_CACHE[pane] = function LysmorV1Pane(props) { return jsx(PaneBody, Object.assign({}, props, { pane: pane })) }
    }
    return BODY_CACHE[pane]
  }

  // ---------------- 「她」按钮 + 悬浮弹窗（输入坞只留一个按钮） ----------------
  // 契约：输入坞（conversation.input.left）只注册「她」一个按钮；绝对理智 / Lysmor 面板 /
  // 语音 / 形象入口全部收进悬停弹窗（shell.overlay）：
  // 拖拽、单击戳一戳、双击打开视频对话、状态展示、换装入口。
  function RationalButton(props) {
    var sid = sessionIdOf(props)
    var s = react.useState(null)
    var rational = s[0]; var setRational = s[1]
    react.useEffect(function () {
      if (!sid) return undefined
      var alive = true
      function read() { fetch(API.rational + '?session=' + encodeURIComponent(sid)).then(function (r) { return r.ok ? r.json() : null }).then(function (d) { if (alive && d && d.ok) setRational(!!d.rational) }).catch(function () {}) }
      read(); var t = setInterval(read, 3000)
      return function () { alive = false; clearInterval(t) }
    }, [sid])
    if (!sid) return null
    function toggle() { var next = !rational; setRational(next); postJson(API.rational, { session: sid, rational: next }).then(function (d) { if (d && d.ok) setRational(!!d.rational) }).catch(function () { setRational(!next) }) }
    return jsx('button', { type: 'button', className: 'lysmor-trigger', 'data-on': rational === true, 'data-lysmor-rational-toggle': 'popup', title: '绝对理智模式（仅本会话）：直接给结论、禁情感化表达', onClick: toggle, disabled: rational == null }, rational == null ? '理智…' : (rational ? '理智·开' : '理智'))
  }
  // 按钮与弹窗共享的悬停状态（按钮在输入坞，弹窗在 overlay，两处用同一份状态）。
  // drag = 用户拖拽弹窗相对初始锚点的位移（null 表示初始位置）；弹窗关闭即清空。
  var HER_UI = { open: false, hidden: false, rect: null, drag: null, dragging: false, call: false, callKind: '', callPhase: 'idle', callSince: 0, work: null, speechQueued: null, subs: [], gate: { alive: false, holder: null, mine: false, canStart: true }, talkUnavailable: false }
  // 工作进度类别中文表：与 src/turn/progress.js 的 CATEGORY_LABELS 逐字一致（tests/playback-client.test.mjs 比对，防双实现漂移）。
  // 只含类别中文，不含工具名/参数/结果；服务端清洗后只下发 category。
  var CATEGORY_LABELS = { 'fs-read': '看文件', 'fs-write': '写文件', shell: '跑命令', search: '查找', web: '查资料', subagent: '叫助手', schedule: '排计划', other: '忙一下' }
  function herEmit() { HER_UI.subs.slice().forEach(function (f) { try { f() } catch (e) {} }) }
  function herSub(f) { HER_UI.subs.push(f); return function () { var i = HER_UI.subs.indexOf(f); if (i >= 0) HER_UI.subs.splice(i, 1) } }
  function herSet(patch) { Object.assign(HER_UI, patch); herEmit() }
  function herSetTalkUnavailable(v) { v = !!v; if (HER_UI.talkUnavailable === v) return; HER_UI.talkUnavailable = v; herEmit() }
  // 会话互斥：语音 / 视频通话全进程同一时刻只允许一个会话持有（宿主全局租约是唯一事实源）。
  // 别的会话持有时 gate.canStart=false → 弹窗禁用语音/视频按钮；本地缓存被绕过时宿主 409 兜底。
  function herGateBlocked() {
    var g = HER_UI.gate
    return !!(g && g.alive === true && g.canStart === false)
  }
  function herGateTitle() {
    var g = HER_UI.gate
    if (!herGateBlocked() || !g || !g.holder) return ''
    return (g.holder.mode === 'video' ? '另一个会话正在进行视频通话' : '另一个会话正在进行语音通话')
  }
  var herModeChain = Promise.resolve(true)
  function herVoiceMode(mode) {
    var sid = HER_UI.sid || dshCurrentId()
    if (mode !== 'off' && herGateBlocked()) {
      if (HER_CTL && typeof HER_CTL.notice === 'function') HER_CTL.notice(herGateTitle() + '，先结束它')
      herEmit()
      return Promise.resolve(false)
    }
    HER_CTL.mode = mode
    if (mode !== 'off') HER_CTL.sid = sid; else if (HER_CTL.sid === sid) HER_CTL.sid = ''
    herEmit()
    if (!sid) return Promise.resolve(false)
    // 串行发送：stopVoice→off 紧跟 video 时，保证宿主最终状态是后一次意图，而不是被先到的 off 释放掉租约。
    herModeChain = herModeChain.then(function () {
      return postJson(API.voiceMode, { session: sid, mode: mode, hb: 1 }).then(function (d) {
        if (d && d.gate) HER_UI.gate = d.gate
        if (d && d.ok) return true
        if (mode !== 'off') {
          // 宿主判定被别的会话占用：本地退回，别让两个会话同时显示在通话
          if (HER_CTL.mode === mode) HER_CTL.mode = 'off'
          if (mode === 'video' && HER_UI.call) herSet({ call: false, callSid: null })
          if (HER_CTL && typeof HER_CTL.notice === 'function') HER_CTL.notice(herGateTitle() + '，先结束它')
        }
        herEmit()
        return false
      }).catch(function () { return true })
    })
    return herModeChain
  }
  function herSetHandsfreeLocal(v) { HER_UI.handsfree = !!v; herEmit() }
  function herCallHere(sid) { return HER_UI.call === true && (!HER_UI.callSid || HER_UI.callSid === (sid || HER_UI.sid || dshCurrentId())) }
  function herCallOn() { return HER_UI.callKind === 'voice' || HER_UI.callKind === 'video' }
  function herCallIs(kind) { return HER_UI.callKind === kind }
  function herWorkSec(w) {
    var base = (w && isNum(w.elapsedMs)) ? w.elapsedMs : 0
    var at = (w && isNum(w.at)) ? w.at : Date.now()
    var ms = base + Math.max(0, Date.now() - at)
    return Math.max(0, Math.floor(ms / 1000))
  }
  // 呼叫条文案合并（§5.5-3）：speaking 优先（callPhase==='speaking' 或 SPEECH 正在播）；
  // 否则按 HER_UI.work.phase 映射；idle/未知回落既有 听/想 逻辑。不覆盖 callPhase。
  function herCallLabel() {
    if (!herCallOn()) return ''
    var speaking = HER_UI.callPhase === 'speaking' || (typeof SPEECH !== 'undefined' && SPEECH && typeof SPEECH.isActive === 'function' && SPEECH.isActive())
    if (speaking) return '她在说'
    var w = HER_UI.work
    if (w && typeof w === 'object') {
      var phase = w.phase
      if (phase === 'thinking') return '她在想… · ' + herWorkSec(w) + 's'
      if (phase === 'tool') {
        var cat = CATEGORY_LABELS[w.category] || CATEGORY_LABELS.other
        var stepN = Number(w.step)
        if (w.step != null && isFinite(stepN) && stepN > 0) return cat + '… · 第 ' + stepN + ' 步 · ' + herWorkSec(w) + 's'
        return cat + '… · ' + herWorkSec(w) + 's'
      }
      if (phase === 'streaming') return '她在说'
      if (phase === 'finalizing') return '她在整理…'
      if (phase === 'aborted') return '已停止'
    }
    return HER_UI.callPhase === 'thinking' ? '她在想…' : '在听你说'
  }
  function herCallClock(since) { var s = since ? Math.max(0, Math.floor((Date.now() - since) / 1000)) : 0; return ('0' + Math.floor(s / 60)).slice(-2) + ':' + ('0' + (s % 60)).slice(-2) }
  function herLocked() { return herCallHere() || herCallOn() || HER_CTL.rec === true }
  function herClose() {
    if (herLocked()) return
    if (herCloseTimer) { clearTimeout(herCloseTimer); herCloseTimer = null }
    HER_UI.open = false
    HER_UI.drag = null
    HER_UI.dragging = false
    herEmit()
  }
  var HER_HIDDEN_KEY = 'lysmor.herHidden.v1'
  try { HER_UI.hidden = window.localStorage.getItem(HER_HIDDEN_KEY) === '1' } catch (e) {}
  function herSetHidden(v) { HER_UI.hidden = !!v; if (v) { HER_UI.open = false; HER_UI.drag = null } try { window.localStorage.setItem(HER_HIDDEN_KEY, v ? '1' : '0') } catch (e) {} herEmit() }
  var herCloseTimer = null
  function herHoverOpen(el) {
    if (herCloseTimer) { clearTimeout(herCloseTimer); herCloseTimer = null }
    if (HER_UI.hidden) return
    try { var r = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null; if (r) HER_UI.rect = { left: r.left, top: r.top, bottom: r.bottom, width: r.width, height: r.height } } catch (e) {}
    HER_UI.open = true
    herEmit()
  }
  function herHoverCloseSoon() {
    if (herLocked() || HER_UI.dragging) return
    if (herCloseTimer) clearTimeout(herCloseTimer)
    herCloseTimer = setTimeout(function () {
      herCloseTimer = null
      if (herLocked() || HER_UI.dragging) return
      HER_UI.open = false
      HER_UI.drag = null
      herEmit()
    }, 180)
  }
  function herKeepOpen() { if (herCloseTimer) { clearTimeout(herCloseTimer); herCloseTimer = null } if (HER_UI.open) return; HER_UI.open = true; herEmit() }
  // 语音对话控制：由输入坞里的「她」按钮组件持有 inputActions，弹窗按钮只是调用它。
  var HER_CTL = { call: null, hangup: null, rec: false, msg: '', mode: 'off' }
  // TTS 失败文本回退：SPEECH 在模块作用域不能直接引用 HerDock 的局部 markMsg，这里经 HER_CTL.notice 转发。
  // 保留同名 markMsg，让失败回退统一为 markMsg('我说不出来，你看字')；上下文里的文本气泡仍由既有消息渲染保留。
  function markMsg(m) { try { if (HER_CTL && typeof HER_CTL.notice === 'function') HER_CTL.notice(m) } catch (e) {} }
  // ---------------- 流式朗读播放器（可打断） ----------------
  // P0-8：打断三层之 L1（客户端）。门限与 src/barge.js 的 BARGE_DEFAULTS 一致（tests/barge.test.mjs 比对）。
  // MiMo 流式 TTS 回来的是 base64 PCM16 24kHz mono（/voice/stream SSE）。
  // M2-5：最多 TTS_CONCURRENCY=2 个在途 /voice/stream 请求（预取）；按 seq 排队，只有在前一句收完且全部分块
  // 已排进 WebAudio 后才排下一句（后一句音频绝不先于前一句排入）；stop 前 40ms 线性淡出防爆音。
  // duck = 音量 0 + ctx.suspend（时钟冻结、不清队列）；resume = 从冻结位置续播并 200ms 线性恢复音量。
  var BARGE = { minVoiceMs: 500, resumeMs: 2000, warmupMs: 3000, backchannelMs: 400 }
  var SPEECH = (function () {
    var TTS_CONCURRENCY = 2
    var PLAYED_THROTTLE_MS = 200
    var st = { ctx: null, gain: null, sources: [], nextAt: 0, active: false, subs: [], gen: 0, ac: null, acs: [], seen: {},
      ducking: false, runStart: 0, played: 0, total: 0,
      items: [], metas: {}, orderSeq: 0, inflight: 0, fades: [], playedTimer: null, limit: TTS_CONCURRENCY }
    function emit() { st.subs.slice().forEach(function (f) { try { f(st.active) } catch (e) {} }) }
    function ctxOf() {
      var C = window.AudioContext || window.webkitAudioContext
      if (!st.ctx) st.ctx = new C()
      if (!st.ducking && st.ctx.state === 'suspended') { try { st.ctx.resume() } catch (e) {} }
      if (!st.gain) { st.gain = st.ctx.createGain(); st.gain.gain.value = 1; st.gain.connect(st.ctx.destination) }
      return st.ctx
    }
    function b64bytes(b64) { var s = window.atob(b64); var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u }
    function b64len(b64) { var s = String(b64 || ''); var pad = 0; if (s.charAt(s.length - 1) === '=') pad += 1; if (s.charAt(s.length - 2) === '=') pad += 1; return Math.max(0, Math.floor(s.length * 3 / 4) - pad) }
    // 累计「实际播出去的秒数」：suspend 时 currentTime 冻结，所以每次冻结/取消前结算一次。
    function accrue() {
      if (st.ctx && st.runStart) { st.played += Math.max(0, st.ctx.currentTime - st.runStart); st.runStart = 0 }
    }
    function resetGain(val) {
      try { if (st.gain && st.ctx) { var t = st.ctx.currentTime; st.gain.gain.cancelScheduledValues(t); st.gain.gain.setValueAtTime(val, t) } }
      catch (e) { try { if (st.gain) st.gain.gain.value = val } catch (e2) {} }
    }
    function rememberMeta(m) {
      if (!m || typeof m !== 'object') return
      var id = m._id != null ? m._id : m.id
      if (id == null || id === '') return
      st.metas[String(id)] = m
      var ks = Object.keys(st.metas)
      if (ks.length > 300) delete st.metas[ks[0]]
    }
    function resolveItem(item) {
      if (!item || item.resolved) return
      item.resolved = true
      try { if (typeof item.resolveDone === 'function') item.resolveDone(null) } catch (e) {}
    }
    function removeItem(item) { var k = st.items.indexOf(item); if (k >= 0) st.items.splice(k, 1) }
    function orderKey(it) { return isNum(it.seq) ? it.seq : 1e12 }
    function compareItems(a, b) { var ka = orderKey(a), kb = orderKey(b); return ka !== kb ? ka - kb : a.order - b.order }
    function stopSources(list) { (list || []).forEach(function (s) { try { s.onended = null; s.stop(0) } catch (e) {} }) }
    function flushFades() {
      if (!st.fades.length) return
      var old = st.fades.splice(0)
      old.forEach(function (f) { try { clearTimeout(f.timer) } catch (e) {} stopSources(f.list) })
    }
    // 已播字符：按 AudioContext 时钟换算（已播秒 / 本句总秒 × 本句字符数），四舍五入并 clamp 0..chars。
    function offsetCharsFor(item, now) {
      if (!item) return 0
      var chars = Math.max(0, Math.floor(Number(item.chars) || 0))
      if (!chars) return 0
      var total = (item.received && item.fetchDur > 0) ? item.fetchDur : item.duration
      if (!(total > 0) || !item.audioStart) return 0
      var sec = Math.max(0, Math.min(now - item.audioStart, total))
      var off = Math.round((sec / total) * chars)
      if (!isFinite(off) || off < 0) off = 0
      if (off > chars) off = chars
      return off
    }
    // 已播边界回报 POST /voice/played：没有 sid / sentenceId 不报；失败静默（不打断播放）。
    function postPlayed(item, offsetChars, force) {
      if (!item) return false
      var sentenceId = item.sentenceId ? String(item.sentenceId) : ''
      var sid = item.session || (typeof HER_UI !== 'undefined' && HER_UI.sid) || (typeof dshCurrentId === 'function' ? dshCurrentId() : '')
      if (!sid || !sentenceId) return false
      var chars = Math.max(0, Math.floor(Number(item.chars) || 0))
      var off = Math.max(0, Math.min(chars, Math.round(Number(offsetChars) || 0)))
      var now = Date.now()
      if (!force && item.lastReportAt && (now - item.lastReportAt) < PLAYED_THROTTLE_MS) return false
      item.lastReportAt = now
      var body = { session: String(sid), lane: 'work', sentenceId: sentenceId, offsetChars: off, at: now }
      try { postJson(API.played, body).catch(function () {}) } catch (e) {}
      return true
    }
    function currentItemAt(now) {
      var best = null
      for (var i = 0; i < st.items.length; i++) {
        var it = st.items[i]
        if (!it || it.failed || !it.audioStart) continue
        if (now >= it.audioStart - 0.02 && (it.audioEnd <= 0 || now <= it.audioEnd + 0.05)) {
          if (!best || it.audioStart >= best.audioStart) best = it
        }
      }
      if (best) return best
      for (var j = 0; j < st.items.length; j++) {
        var i2 = st.items[j]
        if (!i2 || i2.failed || !i2.audioStart) continue
        if (i2.audioStart <= now && (!best || i2.audioStart > best.audioStart)) best = i2
      }
      return best
    }
    function tickPlayed() {
      if (!st.ctx) return
      var now = st.ctx.currentTime
      var item = currentItemAt(now)
      if (!item || item.failed || item.finalReported) return
      postPlayed(item, offsetCharsFor(item, now), false)
    }
    function ensurePlayedTicker() {
      if (st.playedTimer || typeof setInterval !== 'function') return
      st.playedTimer = setInterval(tickPlayed, 100)
    }
    function stopPlayedTicker() { if (st.playedTimer) { clearInterval(st.playedTimer); st.playedTimer = null } }
    function reportCurrentPlayed(force) {
      if (!st.ctx) return
      var now = st.ctx.currentTime
      var item = currentItemAt(now)
      if (!item || item.failed || item.finalReported) return
      postPlayed(item, offsetCharsFor(item, now), force)
      if (force) item.finalReported = true
    }
    function finalizeItem(item) {
      if (!item || item.failed || item.finalReported) return
      postPlayed(item, item.chars, true) // 句末必报一次（force 忽略 200ms 节流）
      item.finalReported = true
      removeItem(item)
      pumpSchedule()
    }
    function failItem(item) {
      if (!item || item.failed) return
      item.failed = true
      item.received = true
      item.chunks = []
      removeItem(item)
      if (item.gen !== st.gen) return
      try { markMsg('我说不出来，你看字') } catch (e) {}
      pumpFetch()
      pumpSchedule()
    }
    function pushPcm(item, pcm) {
      if (!pcm || !item || item.failed || item.gen !== st.gen) return false
      var bytes = b64bytes(pcm)
      var n = Math.floor(bytes.length / 2)
      if (!n) return false
      var view = new DataView(bytes.buffer, bytes.byteOffset, n * 2)
      var f = new Float32Array(n)
      for (var i = 0; i < n; i++) f[i] = Math.max(-1, Math.min(1, view.getInt16(i * 2, true) / 32768))
      var c = ctxOf()
      if (st.fades.length) { flushFades(); resetGain(1) }
      var buf = c.createBuffer(1, n, 24000)
      buf.copyToChannel(f, 0)
      var src = c.createBufferSource()
      src.buffer = buf
      src.connect(st.gain)
      var at = Math.max(c.currentTime + 0.01, st.nextAt)
      if (!item.audioStart) item.audioStart = at
      item.audioEnd = at + buf.duration
      item.duration += buf.duration
      item.pendingSrc = (item.pendingSrc || 0) + 1
      item.lastPushedSrc = src
      st.nextAt = at + buf.duration
      st.total += buf.duration
      if (!st.runStart) st.runStart = c.currentTime
      st.active = true
      st.sources.push(src)
      ensurePlayedTicker()
      src.onended = function () {
        var k = st.sources.indexOf(src); if (k >= 0) st.sources.splice(k, 1)
        if (item.gen === st.gen && !item.failed) {
          item.pendingSrc = Math.max(0, (item.pendingSrc || 0) - 1)
          if (item.scheduledAll && item.pendingSrc === 0) finalizeItem(item)
        }
        if (!st.sources.length && st.nextAt <= c.currentTime + 0.06) { st.active = false; st.ducking = false; stopPlayedTicker(); emit() }
      }
      src.start(at)
      emit()
      return true
    }
    // 按 seq 排程：只有队头（最小 seq、尚未 scheduledAll）的分块可以进 WebAudio；队头未收完时后句只留在 pending 缓冲。
    function pumpSchedule() {
      if (!st.items.length) return
      var guard = 0
      while (guard++ < 500) {
        var sorted = st.items.slice().sort(compareItems)
        var head = null
        for (var i = 0; i < sorted.length; i++) {
          if (sorted[i] && !sorted[i].failed && !sorted[i].scheduledAll) { head = sorted[i]; break }
        }
        if (!head) return
        while (head.chunks.length && !head.failed) pushPcm(head, head.chunks.shift())
        if (!head.received) return
        if (head.chunks.length) continue
        head.scheduledAll = true
        if (!head.lastPushedSrc) {
          head.finalReported = true
          removeItem(head)
          continue
        }
        if ((head.pendingSrc || 0) === 0) { finalizeItem(head); continue }
      }
    }
    function pumpFetch() {
      if (!st.items.length) return
      var sorted = st.items.slice().sort(compareItems)
      for (var i = 0; i < sorted.length && st.inflight < st.limit; i++) {
        var it = sorted[i]
        if (!it || it.started || it.failed) continue
        startFetch(it)
      }
    }
    // 播放并发可配置（playback.concurrency 下发，默认 TTS_CONCURRENCY=2，clamp 1..4；1 = 串行 TTS）。
    function setConcurrency(n) {
      if (isNum(n)) {
        st.limit = Math.max(1, Math.min(4, Math.floor(n)))
        pumpFetch()
      }
      return st.limit
    }
    function readStream(reader, item, gen) {
      var dec = new TextDecoder(); var carry = ''; var sawData = false; var rawTail = ''
      function handleLine(line) {
        var trimmed = String(line || '').trim()
        if (!trimmed) return
        if (trimmed.indexOf('data:') === 0) {
          sawData = true
          var payload = trimmed.slice(5).trim()
          if (!payload || payload === '[DONE]') return
          var msg = null
          try { msg = JSON.parse(payload) } catch (e) { throw new Error('语音流 JSON 解析失败') }
          if (!msg || typeof msg !== 'object') return
          if (msg.error || msg.ok === false) throw new Error(String(msg.error || '语音合成失败'))
          if (msg.pcm && !item.failed && gen === st.gen) {
            item.chunks.push(msg.pcm)
            item.fetchDur += Math.floor(b64len(msg.pcm) / 2) / 24000
            pumpSchedule()
          }
          return
        }
        if (trimmed.indexOf('event:') !== 0 && trimmed.indexOf(':') !== 0) rawTail += trimmed + '\n'
      }
      function finishRaw() {
        if (sawData) return
        var t = rawTail.trim()
        if (!t) return
        var j = null
        try { j = JSON.parse(t) } catch (e) { throw new Error('语音流 JSON 解析失败') }
        if (j && (j.ok === false || j.error)) throw new Error(String(j.error || '语音合成失败'))
      }
      function pump() {
        return reader.read().then(function (step) {
          if (gen !== st.gen) { try { reader.cancel() } catch (e) {} return null }
          if (step.done) {
            if (carry) { var last = carry; carry = ''; try { handleLine(last) } catch (e) { return Promise.reject(e) } }
            try { finishRaw() } catch (e) { return Promise.reject(e) }
            return null
          }
          carry += dec.decode(step.value, { stream: true })
          var lines = carry.split('\n'); carry = lines.pop()
          for (var i = 0; i < lines.length; i++) {
            try { handleLine(lines[i]) } catch (e) { try { reader.cancel() } catch (e2) {} return Promise.reject(e) }
          }
          return pump()
        })
      }
      return pump()
    }
    function startFetch(item) {
      item.started = true
      st.inflight += 1
      var gen = item.gen
      var ctl = new AbortController()
      st.ac = ctl
      st.acs.push(ctl)
      var settled = false
      function done() {
        if (settled) return
        settled = true
        var k = st.acs.indexOf(ctl)
        if (k >= 0) { st.acs.splice(k, 1); st.inflight = Math.max(0, st.inflight - 1) }
        if (st.ac === ctl) st.ac = null
        if (gen === st.gen) pumpFetch()
        resolveItem(item)
      }
      function fail(err) {
        if (settled) return
        if (gen !== st.gen) { done(); return }
        failItem(item, err)
        done()
      }
      var req
      try {
        req = fetch(API.voiceStream, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(item.requestBody || {}), signal: ctl.signal })
      } catch (e) { fail(e); return }
      req.then(function (r) {
        if (gen !== st.gen) { try { ctl.abort() } catch (e) {} done(); return null }
        if (!r) throw new Error('语音流无响应')
        if (!r.ok) {
          if (typeof r.text === 'function') return r.text().then(function (t) { var j = null; try { j = JSON.parse(t) } catch (e) {} throw new Error((j && j.error) || ('语音流 HTTP ' + r.status)) })
          throw new Error('语音流 HTTP ' + r.status)
        }
        var ct = ''
        try { ct = String((r.headers && r.headers.get && r.headers.get('content-type')) || '') } catch (e) {}
        function checkText(t) {
          if (!t || !/\S/.test(t)) return null
          var j = null
          try { j = JSON.parse(t) } catch (e) { throw new Error('语音流响应不是 JSON') }
          if (j && (j.ok === false || j.error)) throw new Error(String(j.error || '语音合成失败'))
          return null
        }
        if (!r.body || !r.body.getReader || ct.indexOf('json') >= 0) {
          if (typeof r.text === 'function') return r.text().then(checkText)
          if (typeof r.json === 'function') return r.json().then(function (j) { if (j && (j.ok === false || j.error)) throw new Error(String(j.error || '语音合成失败')); return null })
          return null
        }
        return readStream(r.body.getReader(), item, gen)
      }).then(function () {
        if (gen !== st.gen) { done(); return }
        if (!item.failed) {
          item.received = true
          pumpSchedule()
          if (!item.lastPushedSrc && item.chunks.length === 0) { item.finalReported = true; removeItem(item); pumpSchedule() }
        }
        done()
      }, function (err) {
        if (err && (err.name === 'AbortError' || String(err).indexOf('Abort') >= 0)) {
          if (gen === st.gen && !item.failed && st.items.indexOf(item) >= 0) {
            fail(err)
          } else done()
          return
        }
        fail(err)
      })
    }
    // duck：首个有声帧立即静音并冻结播放位置（≤1 个分块），队列保留。
    function duck() {
      if (!st.active) return false
      var c = ctxOf()
      accrue()
      st.ducking = true
      try { st.gain.gain.cancelScheduledValues(c.currentTime); st.gain.gain.setValueAtTime(0, c.currentTime) } catch (e) { try { st.gain.gain.value = 0 } catch (e2) {} }
      try { if (c.state === 'running' && c.suspend) c.suspend() } catch (e) {}
      return true
    }
    // suspend：连续有声 ≥500ms 后的「挂起」——停播、不清队列，等 2s 判真打断还是恢复。
    function suspend() { if (!st.active) return false; if (!st.ducking) duck(); return st.ducking }
    // resume：2s 内静音 → 从冻结位置续播，音量 200ms 线性恢复。
    function resume() {
      if (!st.active || !st.ducking) return false
      var c = st.ctx
      st.ducking = false
      try { if (c && c.state === 'suspended' && c.resume) c.resume() } catch (e) {}
      try {
        var t = c ? c.currentTime : 0
        st.gain.gain.cancelScheduledValues(t)
        st.gain.gain.setValueAtTime(0, t)
        st.gain.gain.linearRampToValueAtTime(1, t + 0.2)
      } catch (e) { try { st.gain.gain.value = 1 } catch (e2) {} }
      if (st.ctx && !st.runStart) st.runStart = st.ctx.currentTime
      return true
    }
    function playedMs() {
      var sec = st.played + ((st.runStart && st.ctx) ? Math.max(0, st.ctx.currentTime - st.runStart) : 0)
      if (st.total > 0) sec = Math.min(sec, st.total)
      return Math.max(0, Math.round(sec * 1000))
    }
    function stop() {
      st.gen += 1
      accrue()
      // 打断/停播：先上报当前句已播边界（force，否则 200ms 节流会吞掉最后一次），再淡出并取消。
      reportCurrentPlayed(true)
      var acs = st.acs.splice(0)
      acs.forEach(function (c) { try { c.abort() } catch (e) {} })
      if (st.ac) { try { st.ac.abort() } catch (e) {} st.ac = null }
      st.inflight = 0
      var list = st.sources.splice(0)
      var oldItems = st.items.splice(0)
      oldItems.forEach(function (it) { resolveItem(it) })
      st.nextAt = 0
      st.ducking = false
      stopPlayedTicker()
      var c = st.ctx
      // 20–60ms 线性淡出：40ms 内从当前音量降到 0，之后硬取消 sources，避免爆音。
      if (st.gain && c) {
        try {
          var t = c.currentTime
          st.gain.gain.cancelScheduledValues(t)
          st.gain.gain.setValueAtTime(st.gain.gain.value, t)
          st.gain.gain.linearRampToValueAtTime(0, t + 0.04)
        } catch (e) { try { st.gain.gain.value = 0 } catch (e2) {} }
      }
      if (list.length) {
        var entry = { list: list, timer: null }
        entry.timer = setTimeout(function () {
          var fi = st.fades.indexOf(entry); if (fi >= 0) st.fades.splice(fi, 1)
          stopSources(list)
          if (!st.sources.length) resetGain(1)
        }, 40)
        st.fades.push(entry)
      } else if (!st.fades.length) {
        resetGain(1)
      }
      try { if (st.ctx && st.ctx.state === 'suspended' && st.ctx.resume) st.ctx.resume() } catch (e) {}
      st.runStart = 0; st.played = 0; st.total = 0
      if (st.active) { st.active = false; emit() }
    }
    // enqueue：只追加，不打断已经在播的音频；请求可并发预取，播放仍按 seq 严格顺序调度。
    function enqueue(body) {
      var gen = st.gen
      // 同一 jobId 只播一次：防两个轮询器/两次投递把同一句念两遍（SSE 重连不重复播的根）。
      if (body && body._id) {
        if (st.seen[body._id]) return Promise.resolve()
        st.seen[body._id] = Date.now()
        var ks = Object.keys(st.seen)
        if (ks.length > 300) { delete st.seen[ks[0]] }
      }
      var meta = (body && body._id != null && st.metas[String(body._id)]) || {}
      if (body && body._id != null) delete st.metas[String(body._id)]
      var txt = body && body.text != null ? String(body.text) : ''
      var sentenceId = ''
      if (body && body.sentenceId != null) sentenceId = String(body.sentenceId)
      else if (body && body.sentence_id != null) sentenceId = String(body.sentence_id)
      else if (meta.sentenceId != null) sentenceId = String(meta.sentenceId)
      else if (meta.sentence_id != null) sentenceId = String(meta.sentence_id)
      var lane = (body && body.lane) ? String(body.lane) : (meta.lane ? String(meta.lane) : 'work')
      var turn = isNum(body && body.turn) ? body.turn : (isNum(meta.turn) ? meta.turn : null)
      var session = (body && body.session) ? String(body.session) : (meta.session ? String(meta.session) : '')
      if (!session) session = (typeof HER_UI !== 'undefined' && HER_UI.sid) || (typeof dshCurrentId === 'function' ? dshCurrentId() : '') || ''
      var seq = null
      if (isNum(body && body.seq)) seq = body.seq
      else if (isNum(meta.seq)) seq = meta.seq
      var chars = (body && isNum(body.chars)) ? Math.max(0, Math.round(body.chars)) : txt.length
      var item = { key: body && body._id != null ? String(body._id) : '', seq: seq, order: ++st.orderSeq,
        sentenceId: sentenceId, lane: lane, turn: turn, session: session, chars: chars, gen: gen,
        requestBody: body || {}, started: false, received: false, failed: false, scheduledAll: false,
        chunks: [], fetchDur: 0, duration: 0, audioStart: 0, audioEnd: 0, pendingSrc: 0, lastPushedSrc: null,
        lastReportAt: 0, finalReported: false, resolveDone: null, resolved: false }
      var p = new Promise(function (resolve) { item.resolveDone = resolve })
      st.items.push(item)
      st.items.sort(compareItems)
      pumpFetch()
      pumpSchedule()
      return p
    }
    function speak(body) { stop(); return enqueue(body) }
    return { speak: speak, enqueue: enqueue, meta: rememberMeta, stop: stop, duck: duck, suspend: suspend, resume: resume, playedMs: playedMs,
      offsetCharsFor: offsetCharsFor,
      setConcurrency: setConcurrency,
      isActive: function () { return st.active }, isDucked: function () { return st.ducking },
      isAudible: function () { return st.active || st.ducking }, gen: function () { return st.gen },
      subscribe: function (f) { st.subs.push(f); return function () { var i = st.subs.indexOf(f); if (i >= 0) st.subs.splice(i, 1) } } }
  })()
  // ---------------- 呼叫条进度合并（M2-5；设计 §5.5-3 / §3.7） ----------------
  // /voice/events SSE 推 work/state、work/progress、work/end、speech/queued、speech/cut，只按当前关联会话过滤消费。
  // HER_UI.work 只承载进度（phase/category/step/turn/elapsedMs/silentMs/at），绝不覆盖 callPhase；herCallLabel() 合并时 speaking 优先。
  // SSE 断线：关事件源 + 每 3s 轮询 /turn/state 兜底；每 5s 尝试重连 EventSource，成功后停轮询。
  // speech/queued 只更新状态，绝不触发播放（播放仍由 HerSpeakWatcher 的 /voice/queue 轮询 + SPEECH.enqueue 驱动，seen/_id 去重）。
  var HER_WORK = (function () {
    var st = { sid: '', es: null, pollTimer: null, retryTimer: null, pollBusy: false, lastTurn: null, lastSeq: 0, queued: null }
    var EVENTS = ['work/state', 'work/progress', 'work/end', 'speech/queued', 'speech/cut']
    function defaultWork() { return { phase: 'idle', category: '', step: null, turn: null, elapsedMs: 0, silentMs: 0, at: Date.now() } }
    function patchWork(patch, emitIt) {
      var cur = (HER_UI.work && typeof HER_UI.work === 'object') ? HER_UI.work : defaultWork()
      var out = { phase: cur.phase, category: cur.category, step: cur.step, turn: cur.turn, elapsedMs: cur.elapsedMs, silentMs: cur.silentMs, at: cur.at }
      if (patch && typeof patch === 'object') {
        for (var k in patch) { if (Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined) out[k] = patch[k] }
      }
      out.phase = typeof out.phase === 'string' ? out.phase : 'idle'
      out.category = typeof out.category === 'string' ? out.category : ''
      out.step = isNum(out.step) ? out.step : null
      out.turn = isNum(out.turn) ? out.turn : null
      out.elapsedMs = isNum(out.elapsedMs) ? Math.max(0, out.elapsedMs) : 0
      out.silentMs = isNum(out.silentMs) ? Math.max(0, out.silentMs) : 0
      out.at = isNum(out.at) ? out.at : Date.now()
      HER_UI.work = out
      if (isNum(out.turn)) st.lastTurn = out.turn
      if (emitIt !== false) herEmit()
    }
    function applyStatePayload(p, at) {
      var cur = HER_UI.work || defaultWork()
      var phase = p && typeof p.phase === 'string' ? p.phase : 'idle'
      patchWork({
        phase: phase,
        category: p && typeof p.category === 'string' ? p.category : (phase === 'tool' ? 'other' : ''),
        step: p && isNum(p.step) ? p.step : null,
        turn: p && isNum(p.turn) ? p.turn : null,
        elapsedMs: p && isNum(p.elapsedMs) ? p.elapsedMs : 0,
        silentMs: cur.silentMs,
        at: at
      })
    }
    function applyProgress(p, at) {
      var cur = HER_UI.work || defaultWork()
      patchWork({
        step: p && isNum(p.step) ? p.step : cur.step,
        turn: p && isNum(p.turn) ? p.turn : cur.turn,
        elapsedMs: p && isNum(p.elapsedMs) ? p.elapsedMs : cur.elapsedMs,
        silentMs: p && isNum(p.silentMs) ? p.silentMs : cur.silentMs,
        at: at
      })
    }
    function applyEnd(p, at) {
      var cur = HER_UI.work || defaultWork()
      var reason = p && typeof p.reason === 'string' ? p.reason : ''
      patchWork({
        phase: (reason === 'aborted' || reason === 'interrupted') ? 'aborted' : 'idle',
        category: '',
        step: null,
        turn: p && isNum(p.turn) ? p.turn : cur.turn,
        elapsedMs: cur.elapsedMs,
        silentMs: 0,
        at: at
      })
    }
    function handleMessage(type, msg) {
      if (!msg || typeof msg !== 'object') return
      if (!st.sid) return
      if (msg.session != null && String(msg.session) !== String(st.sid)) return
      var t = msg.type || type
      var p = msg.payload && typeof msg.payload === 'object' ? msg.payload : {}
      var at = Date.now()
      if (typeof msg.seq === 'number') st.lastSeq = msg.seq
      if (t === 'work/state') applyStatePayload(p, at)
      else if (t === 'work/progress') applyProgress(p, at)
      else if (t === 'work/end') applyEnd(p, at)
      else if (t === 'speech/queued') {
        // 只更新状态；播放仍由 /voice/queue watcher 驱动（重连/补发绝不在这里触发播放）。
        st.queued = { id: p.id, lane: p.lane, kind: p.kind, seq: p.seq, chars: p.chars, at: at }
        HER_UI.speechQueued = st.queued
      } else if (t === 'speech/cut') {
        try { if (typeof SPEECH !== 'undefined' && SPEECH && typeof SPEECH.stop === 'function') SPEECH.stop() } catch (e) {}
      }
    }
    function handleSse(type, ev) {
      var msg = null
      try { msg = JSON.parse(ev && ev.data) } catch (e) { return }
      if (!msg || typeof msg !== 'object') return
      if (!msg.type) msg.type = type
      handleMessage(type, msg)
    }
    function closeEs() {
      var es = st.es
      st.es = null
      if (!es) return
      try { es.onopen = null; es.onerror = null; es.onmessage = null; es.onclose = null } catch (e) {}
      try { es.close() } catch (e) {}
    }
    function stopPolling() { if (st.pollTimer) { clearInterval(st.pollTimer); st.pollTimer = null } }
    function stopRetry() { if (st.retryTimer) { clearInterval(st.retryTimer); st.retryTimer = null } }
    function applyPollState(d, sid, at) {
      if (!d || !d.ok || st.sid !== sid) return
      var state = d.state
      if (!state && Array.isArray(d.states)) {
        for (var i = 0; i < d.states.length; i++) {
          if (d.states[i] && String(d.states[i].session) === String(sid)) { state = d.states[i]; break }
        }
      }
      if (!state || typeof state !== 'object') return
      var phase = typeof state.phase === 'string' ? state.phase : 'idle'
      patchWork({
        phase: phase,
        category: typeof state.category === 'string' ? state.category : (phase === 'tool' ? 'other' : ''),
        step: isNum(state.step) ? state.step : null,
        turn: isNum(state.turn) ? state.turn : null,
        elapsedMs: isNum(state.elapsedMs) ? state.elapsedMs : 0,
        silentMs: isNum(state.silentMs) ? state.silentMs : 0,
        at: at
      })
    }
    function pollOnce() {
      if (!st.sid || st.pollBusy) return
      var sid = st.sid
      st.pollBusy = true
      try {
        fetchJson(API.turnState + '?session=' + encodeURIComponent(sid)).then(function (d) {
          st.pollBusy = false
          if (st.sid !== sid) return
          applyPollState(d, sid, Date.now())
        }).catch(function () { st.pollBusy = false })
      } catch (e) { st.pollBusy = false }
    }
    function startPolling() {
      if (st.pollTimer || typeof setInterval !== 'function') return
      pollOnce()
      st.pollTimer = setInterval(pollOnce, 3000)
    }
    function startRetry() {
      if (st.retryTimer || typeof setInterval !== 'function') return
      st.retryTimer = setInterval(function () {
        if (!st.sid) return
        if (!st.es) connect()
      }, 5000)
    }
    function onSseDown() {
      closeEs()
      startPolling()
      startRetry()
    }
    function openEs(url) {
      if (typeof window !== 'undefined' && typeof window.EventSource === 'function') return new window.EventSource(url)
      if (typeof EventSource === 'function') return new EventSource(url)
      return null
    }
    function connect() {
      if (!st.sid) return
      var ES = (typeof window !== 'undefined' && window.EventSource) || (typeof EventSource !== 'undefined' ? EventSource : null)
      if (!ES) { startPolling(); return }
      closeEs()
      var es = null
      try { es = openEs(API.events + '?session=' + encodeURIComponent(st.sid)) } catch (e) { es = null }
      if (!es) { startPolling(); return }
      st.es = es
      es.onopen = function () {
        if (st.es !== es) return
        stopPolling()
        stopRetry()
      }
      es.onerror = function () { if (st.es !== es) return; onSseDown() }
      es.onclose = function () { if (st.es !== es) return; onSseDown() }
      EVENTS.forEach(function (t) {
        try {
          if (es.addEventListener) es.addEventListener(t, function (ev) { handleSse(t, ev) })
        } catch (e) {}
      })
    }
    function teardown(clear) {
      closeEs()
      stopPolling()
      stopRetry()
      st.pollBusy = false
      st.queued = null
      HER_UI.speechQueued = null
      if (clear) {
        st.sid = ''
        st.lastTurn = null
        st.lastSeq = 0
        HER_UI.work = null
        herEmit()
      }
    }
    function open(sid) {
      var s = sid == null ? '' : String(sid)
      if (!s) return
      if (st.sid === s && (st.es || st.pollTimer || st.retryTimer)) return
      teardown(true)
      st.sid = s
      st.lastTurn = null
      st.lastSeq = 0
      connect()
    }
    function close() { teardown(true) }
    function currentTurn() {
      if (HER_UI.work && isNum(HER_UI.work.turn)) return HER_UI.work.turn
      return isNum(st.lastTurn) ? st.lastTurn : null
    }
    return { open: open, close: close, connect: connect, pollOnce: pollOnce, handleSse: handleSse, applyEvent: handleMessage,
      currentTurn: currentTurn, work: function () { return HER_UI.work }, _state: function () { return st } }
  })()
  // L1 状态机：与 src/barge.js 等价（浏览器端不能 import ESM；tests/barge.test.mjs 比对门限常量）。
  function createBargeLocal() {
    var state = 'idle', voicedSince = 0, suspendedAt = 0, armAt = 0
    function reset() { state = 'idle'; voicedSince = 0; suspendedAt = 0 }
    function begin(now) { reset(); armAt = (Number.isFinite(Number(now)) ? Number(now) : Date.now()) + BARGE.warmupMs }
    function warmingUp(now) { return (Number.isFinite(Number(now)) ? Number(now) : Date.now()) < armAt }
    function frame(input) {
      var now = Number.isFinite(Number(input && input.now)) ? Number(input.now) : Date.now()
      var voiced = !!(input && input.voiced)
      if (!(input && input.speaking)) { reset(); return null }
      if (state === 'committed') return null
      if (warmingUp(now)) return null
      if (state === 'idle') {
        if (!voiced) return null
        voicedSince = now; state = 'duck'; return { type: 'duck' }
      }
      if (state === 'duck') {
        if (!voiced) { var held = now - voicedSince; reset(); return { type: 'resume', reason: held < BARGE.backchannelMs ? 'backchannel' : 'short' } }
        if (now - voicedSince >= BARGE.minVoiceMs) { state = 'suspended'; suspendedAt = now; return { type: 'suspend' } }
        return null
      }
      if (state === 'suspended') {
        if (!voiced) { reset(); return { type: 'resume', reason: 'short' } }
        if (now - suspendedAt >= BARGE.resumeMs) { state = 'committed'; return { type: 'commit' } }
        return null
      }
      return null
    }
    return { begin: begin, frame: frame, reset: reset, warmingUp: warmingUp, state: function () { return state } }
  }
  // 打断上报：played_ms 写进下一轮账本的 assistant_played_ms；宿主顺手清掉该会话未播的句子（L2）。
  function reportInterrupt(sid, ms, opts) {
    try {
      var body = { session: sid, played_ms: Math.max(0, Math.round(Number(ms) || 0)) }
      // M1-3：barge commit 只停播 + 记 played 边界，不 cancel W；旧调用缺省仍 cancel（兼容旧宿主）。
      if (opts && opts.cancel === false) body.cancel = false
      postJson(API.interrupt, body).then(function (r) {
        if (r && r.ok && r.cut) return
      }).catch(function () {})
    } catch (e) {}
  }
  // 打断：播放中用户点击或按键 → 立刻停止并清空未播队列（延迟不超过一个分块）。
  function installBargeIn() {
    if (installBargeIn.done) return
    installBargeIn.done = true
    function onBarge() { if (SPEECH.isAudible()) SPEECH.stop() }
    try { document.addEventListener('pointerdown', onBarge, true) } catch (e) {}
    try { document.addEventListener('keydown', onBarge, true) } catch (e) {}
  }
  // ---------------- Live2D（插件自带运行时与模型，同源按需加载） ----------------
  var LIVE2D = { loading: null }
  var LIVE2D_LIBS = ['live2dcubismcore.min.js', 'pixi.min.js', 'index.min.js', 'cubism4.min.js']
  // 参数预设：与 src/live2d.js 的 PRESETS 保持同一份动作表（tests/live2d.test.mjs 比对 id 集合，防漂移）。
  // 模型没有对应 motion 文件时，在 beforeModelUpdate 里按关键帧写 Cubism 参数。
  var LIVE2D_PRESETS = {
    nod: { ms: 900, tracks: [{ id: 'ParamAngleY', keys: [[0, 0], [0.25, -14], [0.5, 0], [0.75, -14], [1, 0]] }] },
    shake: { ms: 900, tracks: [{ id: 'ParamAngleX', keys: [[0, 0], [0.25, 16], [0.5, -16], [0.75, 16], [1, 0]] }] },
    tilt: { ms: 1000, tracks: [{ id: 'ParamAngleZ', keys: [[0, 0], [0.3, 14], [0.7, 12], [1, 0]] }] },
    smile: { ms: 1600, tracks: [
      { id: 'ParamMouthForm', keys: [[0, 0], [0.25, 0.9], [0.8, 0.9], [1, 0]] },
      { id: 'ParamEyeLOpen', keys: [[0, 1], [0.25, 0.72], [0.8, 0.72], [1, 1]] },
      { id: 'ParamEyeROpen', keys: [[0, 1], [0.25, 0.72], [0.8, 0.72], [1, 1]] },
    ] },
    sad: { ms: 1800, tracks: [
      { id: 'ParamMouthForm', keys: [[0, 0], [0.3, -0.85], [0.8, -0.85], [1, 0]] },
      { id: 'ParamAngleY', keys: [[0, 0], [0.3, 9], [0.8, 9], [1, 0]] },
      { id: 'ParamBrowLY', keys: [[0, 0], [0.3, -0.5], [0.8, -0.5], [1, 0]] },
      { id: 'ParamBrowRY', keys: [[0, 0], [0.3, -0.5], [0.8, -0.5], [1, 0]] },
    ] },
    surprise: { ms: 1300, tracks: [
      { id: 'ParamMouthOpenY', keys: [[0, 0], [0.2, 0.72], [0.7, 0.6], [1, 0]] },
      { id: 'ParamBrowLY', keys: [[0, 0], [0.2, 0.62], [0.7, 0.62], [1, 0]] },
      { id: 'ParamBrowRY', keys: [[0, 0], [0.2, 0.62], [0.7, 0.62], [1, 0]] },
    ] },
    shy: { ms: 1700, tracks: [
      { id: 'ParamAngleX', keys: [[0, 0], [0.3, -12], [0.75, -10], [1, 0]] },
      { id: 'ParamAngleZ', keys: [[0, 0], [0.3, -8], [0.75, -7], [1, 0]] },
      { id: 'ParamMouthForm', keys: [[0, 0], [0.3, 0.42], [0.75, 0.42], [1, 0]] },
    ] },
    lookLeft: { ms: 1100, tracks: [
      { id: 'ParamEyeBallX', keys: [[0, 0], [0.3, -0.85], [0.75, -0.85], [1, 0]] },
      { id: 'ParamAngleX', keys: [[0, 0], [0.3, -10], [0.75, -10], [1, 0]] },
    ] },
    lookRight: { ms: 1100, tracks: [
      { id: 'ParamEyeBallX', keys: [[0, 0], [0.3, 0.85], [0.75, 0.85], [1, 0]] },
      { id: 'ParamAngleX', keys: [[0, 0], [0.3, 10], [0.75, 10], [1, 0]] },
    ] },
  }
  function live2dSample(keys, t) {
    if (!keys || !keys.length) return 0
    if (t <= keys[0][0]) return keys[0][1]
    for (var i = 1; i < keys.length; i++) {
      if (t <= keys[i][0]) {
        var a = keys[i - 1]; var b = keys[i]
        var span = (b[0] - a[0]) || 1
        var k = (t - a[0]) / span
        return a[1] + (b[1] - a[1]) * k
      }
    }
    return keys[keys.length - 1][1]
  }
  // 统一参数引擎：一个 beforeModelUpdate 钩子内按顺序写值（preset → hold → anim → look）。
  // 顺序即优先级：后写的覆盖先写的；look 放在最后，能压住待机动作对手/头的微动。
  var LIVE2D_CTL = { hold: Object.create(null), anims: [], look: null, follow: false, mouse: null }
  function live2dEase(name, t) {
    if (name === 'linear') return t
    if (name === 'easeIn') return t * t
    if (name === 'easeInOut') return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
    if (name === 'step') return t >= 1 ? 1 : 0
    return 1 - Math.pow(1 - t, 2)
  }
  function live2dCoreModel(model) {
    try {
      var cm = model && model.internalModel && model.internalModel.coreModel
      return cm && typeof cm.setParameterValueById === 'function' ? cm : null
    } catch (e) { return null }
  }
  function live2dAttachHook(model) {
    var im = model && model.internalModel
    if (!im || typeof im.on !== 'function' || model.__lxHook) return
    im.on('beforeModelUpdate', function () {
      var cm = live2dCoreModel(model)
      if (!cm) return
      var now = Date.now()
      var cur = model.__lxPreset
      if (cur) {
        var pt = (now - cur.start) / cur.ms
        if (pt >= 1) model.__lxPreset = null
        else {
          for (var i = 0; i < cur.preset.tracks.length; i++) {
            var tr = cur.preset.tracks[i]
            try { cm.setParameterValueById(tr.id, live2dSample(tr.keys, pt)) } catch (e) {}
          }
        }
      }
      for (var k in LIVE2D_CTL.hold) { try { cm.setParameterValueById(k, LIVE2D_CTL.hold[k]) } catch (e) {} }
      for (var a = LIVE2D_CTL.anims.length - 1; a >= 0; a--) {
        var an = LIVE2D_CTL.anims[a]
        var t = an.durationMs > 0 ? Math.min(1, (now - an.at) / an.durationMs) : 1
        var e = live2dEase(an.easing, t)
        for (var p in an.params) {
          var to = Number(an.params[p])
          var from = Number(an.from && an.from[p] != null ? an.from[p] : to)
          try { cm.setParameterValueById(p, from + (to - from) * e) } catch (err) {}
        }
        if (t >= 1) {
          if (an.hold) { for (var p2 in an.params) LIVE2D_CTL.hold[p2] = Number(an.params[p2]) }
          LIVE2D_CTL.anims.splice(a, 1)
        }
      }
      var lk = LIVE2D_CTL.follow ? LIVE2D_CTL.mouse : LIVE2D_CTL.look
      if (lk) {
        try {
          cm.setParameterValueById('ParamAngleX', (Number(lk.x) || 0) * 30)
          cm.setParameterValueById('ParamAngleY', -(Number(lk.y) || 0) * 30)
          cm.setParameterValueById('ParamEyeBallX', Number(lk.x) || 0)
          cm.setParameterValueById('ParamEyeBallY', -(Number(lk.y) || 0))
        } catch (e) {}
      }
    })
    model.__lxHook = true
  }
  function live2dApplyPreset(model, name) {
    var p = LIVE2D_PRESETS[name]
    if (!p) return false
    if (!live2dCoreModel(model)) return false
    live2dAttachHook(model)
    model.__lxPreset = { start: Date.now(), ms: p.ms, preset: p }
    return true
  }
  function live2dPushParams(model, item) {
    if (!live2dCoreModel(model)) return false
    live2dAttachHook(model)
    var p = item.params || {}
    var from = {}
    for (var id in p) {
      try { from[id] = Number(live2dCoreModel(model).getParameterValueById(id)) } catch (e) { from[id] = Number(p[id]) }
    }
    LIVE2D_CTL.anims.push({ at: Date.now(), durationMs: Number(item.durationMs) || 0, easing: String(item.easing || 'easeOut'), params: p, from: from, hold: !!item.hold })
    return true
  }
  // M4-5 §5.9 第 1 条 / S-32：优先 2（NORMAL），显式 0 不得被 || 吞掉；库拒绝要有可见记录。
  var live2dMotionRejected = (typeof window !== 'undefined' && Array.isArray(window.__lysmorMotionRejected)) ? window.__lysmorMotionRejected : []
  if (typeof window !== 'undefined') window.__lysmorMotionRejected = live2dMotionRejected
  // 与 src/presence/motion.js 的 recordMotionResult 同语义（client 是经典 bundle，不直接 ESM import）：
  // Promise resolve false / reject / 同步 throw 都转成可见 rejected 记录（最多 20 条）并留日志/提示。
  function live2dRecordMotionRejected(group, index, priority, reason) {
    var entry = { group: group, index: index, priority: priority, reason: String(reason == null ? '' : reason), at: Date.now() }
    try {
      if (window.__lysmorMotionRejected !== live2dMotionRejected) live2dMotionRejected = window.__lysmorMotionRejected
      if (!Array.isArray(live2dMotionRejected)) { live2dMotionRejected = []; window.__lysmorMotionRejected = live2dMotionRejected }
      live2dMotionRejected.push(entry)
      if (live2dMotionRejected.length > 20) live2dMotionRejected.splice(0, live2dMotionRejected.length - 20)
    } catch (e) {}
    try { if (typeof console !== 'undefined' && console.warn) console.warn('[presence/motion] motion rejected:', entry) } catch (e) {}
    try { markMsg('动作被模型拒绝：' + String(group) + '[' + String(index) + ']') } catch (e) {}
    return entry
  }
  function live2dInvokeMotion(model, group, index, priority) {
    try {
      var ret = model.motion(group, index, priority)
      if (ret && typeof ret.then === 'function') {
        try {
          var p = ret.then(function (ok) {
            if (ok === false) live2dRecordMotionRejected(group, index, priority, 'motion-rejected')
          }, function (err) {
            live2dRecordMotionRejected(group, index, priority, String((err && err.message) || err || 'motion-rejected'))
          })
          if (p && typeof p.catch === 'function') p.catch(function () {})
        } catch (e) {
          live2dRecordMotionRejected(group, index, priority, String((e && e.message) || e))
        }
      }
      return 'motion'
    } catch (e) {
      live2dRecordMotionRejected(group, index, priority, String((e && e.message) || e || 'motion-threw'))
      return 'unknown'
    }
  }
  function live2dCommand(model, item) {
    if (!model || !item) return 'unknown'
    var op = String(item.op || '')
    if (op === 'reset') { LIVE2D_CTL.hold = Object.create(null); LIVE2D_CTL.anims.length = 0; LIVE2D_CTL.look = null; LIVE2D_CTL.follow = false; model.__lxPreset = null; return 'reset' }
    if (op === 'look') {
      if (item.follow === true) LIVE2D_CTL.follow = true
      else { LIVE2D_CTL.follow = false; LIVE2D_CTL.look = { x: Number(item.x) || 0, y: Number(item.y) || 0 } }
      live2dAttachHook(model)
      return 'look'
    }
    if (op === 'params') return live2dPushParams(model, item) ? 'params' : 'unknown'
    if (op === 'motion') {
      var group = String(item.group || 'idle')
      var index = Number(item.index) || 0
      var priority = Number.isFinite(Number(item.priority)) ? Number(item.priority) : 2
      return live2dInvokeMotion(model, group, index, priority)
    }
    if (op === 'action') return live2dDispatch(model, String(item.action || ''), item.priority)
    return 'unknown'
  }
  function live2dDispatch(model, action, priority) {
    if (!model || !action) return 'unknown'
    var defs = (model.internalModel && model.internalModel.motionManager && model.internalModel.motionManager.definitions) || null
    if (defs && defs[action] && typeof model.motion === 'function') {
      var pr = Number.isFinite(Number(priority)) ? Number(priority) : 2
      return live2dInvokeMotion(model, action, 0, pr)
    }
    if (LIVE2D_PRESETS[action] && live2dApplyPreset(model, action)) return 'preset'
    return 'unknown'
  }  function loadScriptOnce(src) {
    return new Promise(function (resolve, reject) {
      if (document.querySelector('script[data-lysmor-src="' + src + '"]')) { resolve(); return }
      var s = document.createElement('script')
      s.src = src; s.async = false; s.setAttribute('data-lysmor-src', src)
      s.onload = function () { resolve() }
      s.onerror = function () { reject(new Error('加载失败：' + src)) }
      document.head.appendChild(s)
    })
  }
  function ensureLive2d() {
    if (LIVE2D.loading) return LIVE2D.loading
    LIVE2D.loading = LIVE2D_LIBS.reduce(function (p, f) { return p.then(function () { return loadScriptOnce(API.live2d + '/lib/' + f) }) }, Promise.resolve())
      .then(function () {
        if (!window.PIXI || !window.PIXI.live2d) throw new Error('Live2D 运行时未就绪（PIXI.live2d 缺失）')
        return window.PIXI.live2d
      })
    LIVE2D.loading.catch(function () { LIVE2D.loading = null })
    return LIVE2D.loading
  }
  function Live2DView(props) {
    var s = react.useState('loading'); var st = s[0]; var setSt = s[1]
    var s2 = react.useState(''); var err = s2[0]; var setErr = s2[1]
    var hostRef = react.useRef(null)
    react.useEffect(function () {
      var alive = true
      var app = null
      var model = null
      var pollTimer = null
      var ro = null
      var W = 0
      var H = 0
      function fit() {
        if (!model || !W || !H) return
        var im = model.internalModel || {}
        var iw = Number(im.width) || 1
        var ih = Number(im.height) || 1
        // 用模型恒定的画布尺寸算缩放（不用随动作变化的 bounds），四周留 14% 余量避免动作抬高时裁掉头顶。
        var sc = Math.min(W / iw, H / ih) * 0.86
        try { model.anchor.set(0.5, 0.5) } catch (e) {}
        try { model.scale.set(sc) } catch (e) {}
        try { model.position.set(W / 2, H * 0.47) } catch (e) {}
      }
      function onPointerMove(e) {
        var host = hostRef.current
        if (!host) return
        var r = host.getBoundingClientRect()
        if (!r.width || !r.height) return
        var x = ((e.clientX - r.left) / r.width) * 2 - 1
        var y = ((e.clientY - r.top) / r.height) * 2 - 1
        LIVE2D_CTL.mouse = { x: Math.max(-1, Math.min(1, x)), y: Math.max(-1, Math.min(1, y)) }
      }
      function resize() {
        var host = hostRef.current
        if (!host || !app) return
        var w = Math.round(host.clientWidth || 0)
        var h = Math.round(host.clientHeight || 0)
        if (!w || !h || (w === W && h === H)) return
        W = w; H = h
        try { app.renderer.resize(W, H) } catch (e) {}
        fit()
      }
      function reportParams() {
        try {
          var cm = live2dCoreModel(model)
          var raw = cm && typeof cm.getModel === 'function' ? cm.getModel() : null
          var p = raw && raw.parameters
          if (!p || !p.ids || !p.minimumValues || !p.maximumValues) return
          var out = []
          for (var i = 0; i < p.ids.length; i++) out.push({ id: String(p.ids[i]), min: p.minimumValues[i], max: p.maximumValues[i], def: (p.defaultValues || [])[i] })
          postJson(API.live2dMeta, { params: out }).catch(function () {})
        } catch (e) { /* 上报失败不影响渲染 */ }
      }
      ensureLive2d().then(function (l2d) {
        if (!alive) return null
        var host = hostRef.current
        if (!host) return null
        var w = Math.round(host.clientWidth || 0)
        var h = Math.round(host.clientHeight || 0)
        if (!w || !h) return null
        W = w; H = h
        var canvas = host.querySelector('canvas')
        if (!canvas) return null
        app = new window.PIXI.Application({ view: canvas, width: W, height: H, backgroundAlpha: 0, antialias: true, autoDensity: true, resolution: Math.min(window.devicePixelRatio || 1, 2) })
        window.addEventListener('pointermove', onPointerMove, { passive: true })
        if (typeof window.ResizeObserver === 'function') {
          ro = new window.ResizeObserver(function () { resize() })
          ro.observe(host)
        }
        return l2d.Live2DModel.from(API.live2d + '/model/c_0120.model3.json').then(function (m) {
          if (!alive) { try { m.destroy() } catch (e) {} return }
          model = m
          app.stage.addChild(m)
          live2dAttachHook(m)
          fit()
          try { if (m.motion) m.motion('idle') } catch (e) {}
          reportParams()
          // LLM（lysmor_live2d 工具）下发命令：弹窗关闭时形象仍挂着轮询（弹窗只是隐藏），
          // 取到新命令立刻执行；5s 内到达的新命令还会把弹窗打开，让用户看见她在动。
          var seen = 0
          function pollActions() {
            if (!alive || !model) return
            fetchJson(API.live2dActions + '?since=' + seen).then(function (r) {
              if (!alive || !model || !r || !r.ok) return
              var items = Array.isArray(r.items) ? r.items.slice() : []
              items.sort(function (a, b) { return Number(a.seq) - Number(b.seq) })
              var applied = 0
              for (var i = 0; i < items.length; i++) {
                if (Number(items[i].seq) > seen) { seen = Number(items[i].seq); live2dCommand(model, items[i]); applied++ }
              }
              if (!items.length && Number(r.latest) > seen) seen = Number(r.latest)
              if (applied && !HER_UI.hidden && !HER_UI.open && !herCallHere()) {
                var now = Date.now()
                var fresh = items.some(function (it) { return it && it.at && (now - Number(it.at)) < 5000 })
                if (fresh) herSet({ open: true })
              }
            }).catch(function () {})
          }
          pollActions()
          if (pollTimer) clearInterval(pollTimer)
          pollTimer = setInterval(pollActions, 800)
          if (alive) setSt('ready')
        })
      }).catch(function (e) {
        if (!alive) return
        setSt('fallback')
        setErr(String((e && e.message) || e))
      })
      return function () {
        alive = false
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
        try { window.removeEventListener('pointermove', onPointerMove) } catch (e) {}
        if (ro) { try { ro.disconnect() } catch (e) {} ro = null }
        try { if (model) model.destroy() } catch (e) {}
        try { if (app) app.destroy(true, { children: true }) } catch (e) {}
      }
    }, [])
    return jsx('div', { ref: hostRef, className: 'lh-stage' }, [
      jsx('canvas', { key: 'c', className: 'lh-canvas' }),
      st === 'ready' ? null : jsx('div', { key: 'f', className: 'lh-fallback' }, [
        jsx(CooFigure, { key: 'coo', skin: props.skin || {}, theme: 'dark' }),
        jsx('div', { key: 'n', className: 'lh-note' }, st === 'fallback' ? ('Live2D 不可用，占位形象：' + text(err).slice(0, 70)) : 'Live2D 形象加载中…'),
      ]),
    ])
  }
  // 舞台：拖拽整个弹窗（模型相对弹窗固定，不被拖动）、单击戳一戳、双击打开视频对话。
  function HerStage(props) {
    var s2 = react.useState(''); var say = s2[0]; var setSay = s2[1]
    var s3 = react.useState(''); var note = s3[0]; var setNote = s3[1]
    var dragRef = react.useRef(null)
    var clickTimer = react.useRef(null)
    var sayTimer = react.useRef(null)
    function sayLine(t) {
      setSay(t)
      if (sayTimer.current) clearTimeout(sayTimer.current)
      sayTimer.current = setTimeout(function () { setSay('') }, 3600)
    }
    function poke() {
      fetchJson(API.data + '?src=pettouch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'poke', dry: false }) }).then(function (r) {
        var line = r && (r.line || r.data || r)
        var t = line && (line.text || line.line_text) || ''
        if (typeof t === 'string' && t) sayLine(t)
        else sayLine(r && r.ok ? '嗯？' : ('她说不上来：' + text((r && r.error) || 'pet-touch 不可用')))
        setNote('')
      }).catch(function (e) { sayLine('连不上她：' + String((e && e.message) || e).slice(0, 40)) })
    }
    function onDown(e) {
      if (e.button != null && e.button !== 0) return
      var base = HER_UI.drag || { x: 0, y: 0 }
      dragRef.current = { x: e.clientX, y: e.clientY, ox: base.x, oy: base.y, moved: false }
    }
    function onMove(e) {
      var d = dragRef.current; if (!d) return
      var dx = e.clientX - d.x; var dy = e.clientY - d.y
      if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        d.moved = true
        HER_UI.dragging = true
        try { if (e.currentTarget && e.currentTarget.setPointerCapture && e.pointerId != null) e.currentTarget.setPointerCapture(e.pointerId) } catch (err) {}
        if (herCloseTimer) { clearTimeout(herCloseTimer); herCloseTimer = null }
      }
      if (d.moved) herSet({ drag: { x: d.ox + dx, y: d.oy + dy } })
    }
    function onUp() {
      var d = dragRef.current; dragRef.current = null
      HER_UI.dragging = false
      if (!d || d.moved) return
      if (clickTimer.current) { clearTimeout(clickTimer.current); clickTimer.current = null; if (props.onDouble) props.onDouble(); return }
      clickTimer.current = setTimeout(function () { clickTimer.current = null; poke() }, 300)
    }
    react.useEffect(function () { return function () { if (sayTimer.current) clearTimeout(sayTimer.current); if (clickTimer.current) clearTimeout(clickTimer.current) } }, [])
    return jsx('div', { className: 'lh-stagewrap', onPointerDown: onDown, onPointerMove: onMove, onPointerUp: onUp, onPointerCancel: onUp, onContextMenu: function (e) { e.preventDefault() }, title: '拖动弹窗 / 单击戳一戳 / 双击视频对话' }, [
      jsx('div', { key: 'f', className: 'lh-fig' }, jsx(Live2DView, { key: 'v', skin: props.skin })),
      say ? jsx('div', { key: 'b', className: 'lh-bubble' }, say) : null,
      note ? jsx('div', { key: 'n', className: 'lh-note' }, note) : null,
    ])
  }
  // JavaScript 的键名与 DSH 输入坞一致：只注册「她」一个按钮。
  // 通话：麦克风常开（本地 RMS VAD，静音 0.7s 自动断句）→ ASR → 写进 DSH 输入框并提交；
  // 她的回复按句流式朗读，播放中检测到用户说话立即打断并回到聆听。挂断才算结束。
  var VAD = { threshold: 0.045, duringSpeech: 0.09, silenceMs: 700, minSpeechMs: 350, maxSegmentMs: 15000, intervalMs: 80 }
  function HerDock(props) {
    var sid = sessionIdOf(props)
    var sBound = react.useState(null); var bound = sBound[0]; var setBound = sBound[1]
    var sTick = react.useState(0); var setTick = sTick[1]
    var sRec = react.useState(false); var rec = sRec[0]; var setRec = sRec[1]
    var sMsg = react.useState(''); var msg = sMsg[0]; var setMsg = sMsg[1]
    var mediaRef = react.useRef(null)
    var chunksRef = react.useRef([])
    var recRef = react.useRef(false)
    var pendingRef = react.useRef('')
    var deliveryTimer = react.useRef(null)
    var deliverRef = react.useRef({ state: 'writing', at: 0, tries: 0 })
    var handsRef = react.useRef(false)
    var vadRef = react.useRef(null)
    var toastTimer = react.useRef(null)
    // 输入状态（phase / draft）通过宿主给的 useInput 选择器拿：只取一个字符串签名，避免每次按键都整树重渲染。
    var useInputFn = (props && typeof props.useInput === 'function') ? props.useInput : null
    var inputSig = useInputFn ? useInputFn(function (s) { return s ? (String(s.phase || 'plain') + '\u0001' + String(s.draft == null ? '' : s.draft)) : '' }) : ''
    var phaseRef = react.useRef('plain')
    var draftRef = react.useRef('')
    if (inputSig) {
      var ip = String(inputSig).split('\u0001')
      phaseRef.current = ip[0] || 'plain'
      draftRef.current = ip.length > 1 ? ip.slice(1).join('\u0001') : ''
    }
    recRef.current = rec
    function markRec(v) { recRef.current = v; HER_CTL.rec = v; setRec(v); herEmit() }
    function markMsg(m) {
      if (toastTimer.current) { clearTimeout(toastTimer.current); toastTimer.current = null }
      HER_CTL.msg = m || ''
      setMsg(HER_CTL.msg); herEmit()
      // 识别文本与瞬时状态只显示 1.5s；错误类（失败/不可用/忙）留着不自动消失。
      if (m && !/失败|不可用|不支持|忙|已有别的字/.test(String(m))) {
        toastTimer.current = setTimeout(function () { toastTimer.current = null; HER_CTL.msg = ''; setMsg(''); herEmit() }, 1500)
      }
    }
    react.useEffect(function () { return herSub(function () { setTick(function (x) { return x + 1 }) }) }, [])
    // 会话互斥门禁：轮询宿主全局租约（别的会话是否正在语音/视频通话），弹窗据此禁用语音/视频按钮。
    react.useEffect(function () {
      if (!sid) return undefined
      var alive = true
      function sameGate(a, b) {
        return a && b && a.alive === b.alive && a.mine === b.mine && a.canStart === b.canStart && JSON.stringify(a.holder) === JSON.stringify(b.holder)
      }
      function readGate() {
        fetchJson(API.voiceMode + '?session=' + encodeURIComponent(sid)).then(function (d) {
          if (!alive || !d || !d.ok || !d.gate) return
          var g = d.gate
          // 本会话不是持有者却还留着 voice/video 本地模式（被别的会话抢走/切会话）：退回 off
          if (g.alive && !g.mine && HER_CTL.mode !== 'off') HER_CTL.mode = 'off'
          if (sameGate(HER_UI.gate, g)) return
          HER_UI.gate = g
          herEmit()
        }).catch(function () {})
      }
      readGate()
      var t = setInterval(readGate, 2500)
      return function () { alive = false; clearInterval(t) }
    }, [sid])
    // 播放状态（说话中）广播给弹窗与输入坞按钮；卸载时收掉 VAD / 录音 / 重试定时器。
    react.useEffect(function () {
      var unSp = SPEECH.subscribe(function (on) {
        if (HER_UI.speaking !== on) { HER_UI.speaking = on; herEmit() }
        if (herCallOn()) { var ph = on ? 'speaking' : 'listening'; if (HER_UI.callPhase !== ph) herSet({ callPhase: ph }); return }
        if (!on && !recRef.current && !handsRef.current && HER_CTL.mode === 'voice') herVoiceMode('off')
      })
      return function () {
        unSp()
        stopVad()
        // 离开本会话（切会话/卸载）：它持有的语音通话一并释放，别的会话才能开。
        if ((HER_CTL.mode === 'voice' || HER_CTL.mode === 'video') && HER_CTL.sid === sid) { HER_UI.handsfree = false; herSet({ call: false, callSid: null, callKind: '', callPhase: 'idle', callSince: 0 }); herVoiceMode('off') }
        stopDelivery()
        if (toastTimer.current) clearTimeout(toastTimer.current)
        if (mediaRef.current && mediaRef.current.stream) finishTracks(mediaRef.current.stream)
      }
    }, [])
    // 弹窗在 overlay 里拿不到会话作用域 props：由按钮把 sid/bound 发布出去（同源，不猜）。
    react.useEffect(function () {
      if (HER_UI.sid === sid && HER_UI.bound === bound) return
      HER_UI.sid = sid; HER_UI.bound = bound
      herEmit()
    }, [sid, bound])
    react.useEffect(function () {
      if (!sid) { setBound(false); return undefined }
      var alive = true
      function read() { fetch(API.rational + '?session=' + encodeURIComponent(sid)).then(function (r) { return r.ok ? r.json() : null }).then(function (d) { if (alive) setBound(!!(d && d.ok && d.bound)) }).catch(function () {}) }
      read(); var t = setInterval(read, 3000)
      return function () { alive = false; clearInterval(t) }
    }, [sid])
    // M2-5：绑定会话/通话期间订阅进度 SSE（无 EventSource 或断线时 3s 轮询 /turn/state）；切会话/卸载清理。
    react.useEffect(function () {
      if (sid && bound) HER_WORK.open(sid)
      else if (!herCallOn()) HER_WORK.close()
      return function () { HER_WORK.close() }
    }, [sid, bound])
    if (!sid) return null
    function toggleBind() {
      var next = !bound
      setBound(next)
      postJson(API.rational, { session: sid, bound: next }).then(function (d) { if (d && d.ok) setBound(!!d.bound) }).catch(function () { setBound(!next) })
    }
    function finishTracks(stream) {
      if (!stream) return
      try { stream.getTracks().forEach(function (t) { t.stop() }) } catch (e) {}
    }
    // ---- 提交：ASR 文本 → 输入框草稿 → submit()；输入框忙就排队重试，绝不丢话 ----
    function stopDelivery() { if (deliveryTimer.current) { clearInterval(deliveryTimer.current); deliveryTimer.current = null } }
    function stepDelivery() {
      var text = pendingRef.current
      if (!text) { stopDelivery(); return }
      var actions = (props && props.inputActions) || null
      if (!actions) { pendingRef.current = ''; stopDelivery(); markMsg('宿主没有提供输入框接口'); return }
      var d = deliverRef.current
      var phase = phaseRef.current || 'plain'
      var draft = draftRef.current || ''
      if (phase !== 'plain') {
        // 输入框在忙：只有「这句已经在草稿里/已提交」才算进了发送管线；
        // 若是用户在忙别的消息，等它回到 plain 再写，绝不把识别结果丢掉。
        if (d.state === 'submitted' || draft === text) { pendingRef.current = ''; stopDelivery(); markMsg(''); return }
        if (!d.waitAt) d.waitAt = Date.now()
        if (Date.now() - d.waitAt > 30000) { pendingRef.current = ''; stopDelivery(); markMsg('发送失败：输入框一直忙，话没有发出去') }
        return
      }
      d.waitAt = 0
      if (!useInputFn) {
        // 老宿主不暴露 useInput：写一次草稿就直接提交，不反复写。
        var ok = false
        try { if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') ok = actions.insertText(text, actions.captureInsertion()) } catch (e) {}
        if (!ok && typeof actions.setDraft === 'function') { try { actions.setDraft(text) } catch (e2) {} }
        try { actions.submit() } catch (e3) { markMsg('发送失败：' + String((e3 && e3.message) || e3)) }
        pendingRef.current = ''
        stopDelivery()
        return
      }
      if (d.state === 'submitted') {
        if (draft !== text) { pendingRef.current = ''; stopDelivery(); markMsg(''); return }
        if (Date.now() - d.at > 1800) {
          d.tries += 1
          if (d.tries > 6) { pendingRef.current = ''; stopDelivery(); markMsg('发送失败：未提交成功，话留在草稿里'); return }
          try { actions.submit() } catch (e) {}
          d.at = Date.now()
        }
        return
      }
      if (draft === text) {
        try { actions.submit() } catch (e) { markMsg('发送失败：' + String((e && e.message) || e)) }
        d.state = 'submitted'; d.at = Date.now(); d.tries = 0
        return
      }
      if (draft !== '') { pendingRef.current = ''; stopDelivery(); markMsg('输入框里已有别的字，语音没有覆盖它'); return }
      // 草稿快照有延迟：刚写过要等一拍确认，别在同一次写没回流前重复写（会拼出重复文本）
      if (d.wrote && Date.now() - d.wrote < 400) return
      var inserted = false
      try { if (typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') inserted = actions.insertText(text, actions.captureInsertion()) } catch (e) {}
      if (!inserted && typeof actions.setDraft === 'function') { try { actions.setDraft(text) } catch (e) {} }
      d.wrote = Date.now()
    }
    function deliverText(text) {
      var turnBefore = arguments.length > 1 ? arguments[1] : undefined
      var meta = arguments.length > 2 && arguments[2] && typeof arguments[2] === 'object' ? arguments[2] : {}
      var txt = String(text || '')
      pendingRef.current = txt
      // M1-3：优先走 /voice/say（gate 规则 → admission 动作）；成功后不再写草稿/提交输入框。
      // 旧宿主（404/网络错/非 2xx/!ok）回退现有输入框提交路径，pending 不清空，绝不丢话。
      var sayUrl = API.say || '/__lysmor-companion/voice/say'
      var fallback = function () {
        pendingRef.current = txt
        deliverRef.current = { state: 'writing', at: Date.now(), tries: 0, waitAt: 0, wrote: 0 }
        if (!deliveryTimer.current) deliveryTimer.current = setInterval(stepDelivery, 200)
        stepDelivery()
      }
      // M6-1 H-1/X3：幂等键优先用 meta.utteranceId（final 用 u-<epoch>-<ASR requestId>）；旧调用无 meta 时保持原随机键。
      var utteranceId = typeof meta.utteranceId === 'string' && meta.utteranceId
        ? meta.utteranceId
        : ('u-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10))
      // M2-5：语音起点轮号（最近一次 work/state 的 turn 或 /turn/state 的 state.turn）；仅有限数字才放进 body。
      var tb = isNum(turnBefore) ? turnBefore : (HER_WORK && HER_WORK.currentTurn ? HER_WORK.currentTurn() : null)
      var sayBody = { session: sid, text: txt, utteranceId: utteranceId }
      if (isNum(tb)) sayBody.turnBefore = tb
      // M6-1 X3/H-1：语音终点时刻 t0、final 序号 seq（仅有限数字才放进 body）；页面 epoch（非空字符串才放）。
      if (isNum(meta.t0)) sayBody.t0 = meta.t0
      if (isNum(meta.seq)) sayBody.seq = meta.seq
      if (typeof meta.epoch === 'string' && meta.epoch.trim() !== '') sayBody.epoch = meta.epoch.trim()
      // WP-B（§4.4）：addressee 证据白名单透传；仅 meta.addressee 为对象时才带。
      if (meta.addressee && typeof meta.addressee === 'object' && !Array.isArray(meta.addressee)) {
        var ma = meta.addressee
        var ev = {
          inCall: ma.inCall === true,
          ownerScore: isNum(ma.ownerScore) && ma.ownerScore >= 0 && ma.ownerScore <= 1 ? ma.ownerScore : null,
          wakeWord: ma.wakeWord === true,
          duringPlayback: ma.duringPlayback === true,
          speechMs: isNum(ma.speechMs) && ma.speechMs >= 0 ? ma.speechMs : 0,
        }
        if (isNum(ma.echoRisk) && ma.echoRisk >= 0 && ma.echoRisk <= 1) ev.echoRisk = ma.echoRisk
        sayBody.addressee = ev
      }
      try {
        fetch(sayUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(sayBody),
        }).then(function (r) {
          if (!r || !r.ok) return null
          return r.json().catch(function () { return null })
        }).then(function (d) {
          if (d && d.ok) {
            // WP-B：ignored 响应 ok:true/ack:null 同样走成功分支（markMsg('')，不触发草稿回退）。
            stopDelivery()
            pendingRef.current = ''
            markMsg(d.ack || '')
            return
          }
          fallback()
        }).catch(function () { fallback() })
      } catch (e) { fallback() }
    }
    // ---- 录音：一段音频 → ASR → 提交 ----
    function startRecorder(stream, opts) {
      var o = opts || {}
      // 旧路径（无 AudioWorklet / addModule 失败回退）：仍走 MediaRecorder 整段 + decodeAudioData + raw audio body。
      window.__lysmorAsrMode = 'mediarecorder'
      var mr = new MediaRecorder(stream, MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? { mimeType: 'audio/webm;codecs=opus' } : undefined)
      mr.stream = stream
      chunksRef.current = []
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunksRef.current.push(e.data) }
      mr.onstop = function () {
        if (!o.keepStream) finishTracks(stream)
        var blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' })
        chunksRef.current = []
        if (blob.size < 600) { if (!o.silent) markMsg('录音太短'); return }
        markMsg('识别中…')
        // 语音起点（ASR 开始提交时）记下当前轮号，随 /voice/say 的 turnBefore 传给服务端判 expired。
        var turnBefore = HER_WORK.currentTurn()
        // M6-1 X3/H-1：语音终点时刻 t0（本段录音判停/提交 ASR 时）、页面 epoch、final 序号；
        // 旧路径没有协议 requestId，用本次生成的 mrRid 做幂等键的一部分。
        var t0 = Date.now()
        var mrRid = 'mr-' + t0.toString(36) + '-' + Math.random().toString(36).slice(2, 10)
        var epoch = PAGE_EPOCH
        // M6-1b N-1：seq 不在发起 ASR 时消耗；有效文本即将 deliverText 时按交付顺序取号。
        if (herCallOn()) herSet({ callPhase: 'thinking' })
        blobToWav16k(blob).then(function (wav) {
          return fetch(API.voiceAsr + '?session=' + encodeURIComponent(sid), { method: 'POST', headers: { 'content-type': 'audio/wav' }, body: wav }).then(function (r) { return r.json() })
        }).then(function (r) {
          if (!(r && r.ok && r.text)) { markMsg(asrErrorText(r)); return }
          var uid = 'u-' + epoch + '-' + (r.requestId != null ? r.requestId : mrRid)
          var seq = nextPageFinalSeq()
          deliverText(String(r.text).trim(), turnBefore, { t0: t0, utteranceId: uid, seq: seq, epoch: epoch, addressee: { inCall: herCallOn(), duringPlayback: SPEECH.isAudible(), speechMs: 0, ownerScore: null, wakeWord: false } })
        }).catch(function (e) { markMsg('语音失败：' + String((e && e.message) || e)) })
      }
      mr.start()
      return mr
    }
    // ---- 通话（VAD）：麦克风常开，静音 0.7s 自动断句；她说话时提高门限并支持语音打断 ----
    function stopVad() {
      var v = vadRef.current
      vadRef.current = null
      handsRef.current = false
      if (!v) return
      v.closed = true
      if (v.timer) clearInterval(v.timer)
      if (v.rec) { try { if (v.rec.state !== 'inactive') v.rec.stop() } catch (e) {} }
      // M5：释放 AudioWorklet 采集（断开 node / 撤 Blob URL / 关闭 AudioContext 由下面统一 close）。
      if (v.engine) { try { if (typeof v.engine.close === 'function') v.engine.close() } catch (e) {} ; v.engine = null }
      if (v.workletNode) {
        try { if (v.workletNode.port) v.workletNode.port.onmessage = null } catch (e) {}
        try { v.workletNode.disconnect() } catch (e) {}
        v.workletNode = null
      }
      if (v.workletUrl) { try { if (typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(v.workletUrl) } catch (e) {} ; v.workletUrl = null }
      if (v.srcNode) { try { v.srcNode.disconnect() } catch (e) {} ; v.srcNode = null }
      finishTracks(v.stream)
      try { if (v.actx && v.actx.close) v.actx.close() } catch (e) {}
      if (HER_CTL.rec) { recRef.current = false; HER_CTL.rec = false; setRec(false) }
      herEmit()
    }
    function startVad(callKind) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { markMsg('浏览器不支持录音'); return }
      if (handsRef.current) return
      if (herGateBlocked()) { markMsg(herGateTitle() + '，先结束它'); return }
      var ck = callKind === 'video' ? 'video' : 'voice'
      stopDelivery()
      if (mediaRef.current && mediaRef.current.stream) { try { if (mediaRef.current.state !== 'inactive') mediaRef.current.stop() } catch (e) {} finishTracks(mediaRef.current.stream); mediaRef.current = null }
      // M-1：在 /voice/mode、/voice/status、getUserMedia 任何 await 之前同步占位（单飞）。
      // 重复点击在入口被 handsRef 挡住；stopVad/endCall 通过 v.closed + vadRef 取消 pending，
      // 晚到的 stream/engine 会被释放，避免双麦克风与 AudioStream/AudioContext 泄漏。
      var v = { stream: null, actx: null, analyser: null, buf: null, rec: null, recording: false, startedAt: 0, lastVoiceAt: 0, timer: null, barge: null, engine: null, closed: false, asrCfg: null }
      vadRef.current = v
      handsRef.current = true
      function abortPending() {
        v.closed = true
        if (vadRef.current === v) { vadRef.current = null; handsRef.current = false }
        herEmit()
      }
      var modeP
      try { modeP = Promise.resolve(herVoiceMode(ck)) } catch (e) { modeP = Promise.resolve(true) }
      HER_WORK.open(sid)
      SPEECH.stop()
      // M5：先从 /voice/status 读 asr 端点/两级配置（preview 仅配置为 true 时启用；默认 400/800ms）。
      return modeP.then(function (modeOk) {
        if (v.closed || vadRef.current !== v) return
        if (modeOk === false) { abortPending(); return }
        return fetchJson(API.voiceStatus).catch(function () { return null }).then(function (st) {
        if (v.closed || vadRef.current !== v) return
        // M7 Stage 1：/voice/status 同步注入；引擎不再异步拉 /config。H2 fail-closed：status 失败/错误/缺字段一律 enabled=false（旧路径不探测）。
        var gateCfg = resolveBargeGateStatus(st)
        var asrCfg = (st && st.asr) || {}
        var speakerProbeTimeoutMs = gateCfg.probeTimeoutMs
        var rejectThreshold = gateCfg.rejectThreshold
        var bargeGateEnabled = gateCfg.enabled
        var acfg = {
          preview: asrCfg.preview === true,
          previewMinMs: isNum(asrCfg.previewMinMs) && asrCfg.previewMinMs >= 0 ? asrCfg.previewMinMs : 400,
          reopenMs: isNum(asrCfg.reopenMs) && asrCfg.reopenMs >= 0 ? asrCfg.reopenMs : 800,
          speakerProbeTimeoutMs: speakerProbeTimeoutMs,
          // M7 Stage 1：/voice/status 同步注入；引擎不再异步拉 /config。
          addressee: {
            bargeGate: { enabled: bargeGateEnabled },
            // M7 Stage 3：/voice/status 下发 provider 与同源相对 probeUrl，随 addressee 一并注入引擎。
            speaker: { rejectThreshold: rejectThreshold, probeTimeoutMs: speakerProbeTimeoutMs, provider: gateCfg.provider, probeUrl: gateCfg.probeUrl },
          },
        }
        return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }).then(function (stream) {
          if (v.closed || vadRef.current !== v) { finishTracks(stream); return }
          var AC = window.AudioContext || window.webkitAudioContext
          var actx = new AC()
          v.stream = stream; v.actx = actx; v.barge = createBargeLocal(); v.asrCfg = acfg
          v.barge.begin(Date.now())
          herSetHandsfreeLocal(true)
          recRef.current = true; markRec(true)
          herSet({ callKind: ck, callPhase: 'listening', callSince: Date.now(), callSid: sid, call: ck === 'video' })
          markMsg('')
          // 旧路径（无 AudioWorklet / addModule 失败）：保持 MediaRecorder 整段 + analyser VAD 行为不变。
          // M7 Stage 1 非目标：barge 说话人门只覆盖下方 AudioWorklet 引擎，此 legacy 路径不门控。
          function startLegacy() {
            if (v.closed || vadRef.current !== v) return
            window.__lysmorAsrMode = 'mediarecorder'
            var srcNode = actx.createMediaStreamSource(stream)
            var an = actx.createAnalyser()
            an.fftSize = 1024
            an.smoothingTimeConstant = 0.2
            srcNode.connect(an)
            v.analyser = an
            v.srcNode = srcNode
            v.timer = setInterval(function () {
              if (vadRef.current !== v) return
              var n = an.fftSize
              if (!v.buf || v.buf.length !== n) v.buf = new Uint8Array(n)
              an.getByteTimeDomainData(v.buf)
              var sum = 0
              for (var i = 0; i < n; i++) { var dv = (v.buf[i] - 128) / 128; sum += dv * dv }
              var rms = Math.sqrt(sum / n)
              var now = Date.now()
              var playback = SPEECH.isAudible()
              var voiced = rms >= (playback ? VAD.duringSpeech : VAD.threshold)
              // P0-8 L1：播放中按 §3.4.5 三段式判打断；AEC 热身 3s 内一律不判（防被自己回声打断）。
              if (playback) {
                if (v.barge.warmingUp(now)) return
                var ev = v.barge.frame({ now: now, voiced: voiced, speaking: true })
                if (ev && ev.type === 'duck') SPEECH.duck()
                else if (ev && ev.type === 'suspend') SPEECH.suspend()
                else if (ev && ev.type === 'resume') { SPEECH.resume(); v.barge.reset() }
                else if (ev && ev.type === 'commit') {
                  var ms = SPEECH.playedMs()
                  SPEECH.stop()
                  v.barge.reset()
                  // 截断语义：只记「实际听到多少」，不删消息、不改上下文。
                  // M1-3：不再 cancel W（旧调用 reportInterrupt(sid, ms) 会取消整轮、工作作废）；
                  // 只停播 + 上报 played 边界（cancel:false，宿主只记 played_ms/清未播）。
                  reportInterrupt(sid, ms, { cancel: false })
                  markMsg('已打断（只念到 ' + (ms / 1000).toFixed(1) + 's）')
                  if (herCallOn()) herSet({ callPhase: 'listening' })
                }
              } else v.barge.reset()
              if (!v.recording) {
                if (!voiced) return
                v.recording = true; v.startedAt = now; v.lastVoiceAt = now
                v.rec = startRecorder(stream, { keepStream: true, silent: true })
                if (herCallOn()) herSet({ callPhase: 'listening' })
                return
              }
              if (voiced) v.lastVoiceAt = now
              var longEnough = now - v.startedAt >= VAD.minSpeechMs
              var silenceDone = longEnough && (now - v.lastVoiceAt) >= VAD.silenceMs
              var tooLong = now - v.startedAt >= VAD.maxSegmentMs
              if ((silenceDone || tooLong) && v.rec) {
                var r2 = v.rec
                v.rec = null
                v.recording = false
                try { if (r2.state !== 'inactive') r2.stop() } catch (e) {}
              }
            }, VAD.intervalMs)
          }
          // M5：getUserMedia 后能力探测（AudioWorkletNode + audioContext.audioWorklet）→ worklet；否则旧 MediaRecorder 路径。
          var workletNodeCtor = (typeof AudioWorkletNode !== 'undefined') ? AudioWorkletNode : null
          var captureMode = chooseCaptureMode({ AudioWorkletNode: workletNodeCtor, audioContext: actx, AudioContext: AC })
          if (captureMode === 'worklet') {
            createWorkletVadEngine({
              actx: actx,
              stream: stream,
              session: sid,
              previewEnabled: acfg.preview === true,
              previewMinMs: acfg.previewMinMs,
              reopenMs: acfg.reopenMs,
              speakerProbeTimeoutMs: acfg.speakerProbeTimeoutMs,
              addressee: acfg.addressee,
              threshold: VAD.threshold,
              duringSpeech: VAD.duringSpeech,
              minSpeechMs: VAD.minSpeechMs,
              silenceMs: VAD.silenceMs,
              maxSegmentMs: VAD.maxSegmentMs,
              barge: v.barge,
              isPlayback: function () { return SPEECH.isAudible() },
              markMsg: markMsg,
              deliverText: deliverText,
              currentTurn: function () { return HER_WORK.currentTurn() },
              onPhase: function (ph) { if (herCallOn()) herSet({ callPhase: ph }) },
              onBargeDuck: function () { SPEECH.duck() },
              onBargeSuspend: function () { SPEECH.suspend() },
              onBargeResume: function () { SPEECH.resume() },
              onBargeCommit: function () {
                var ms = SPEECH.playedMs()
                SPEECH.stop()
                v.barge.reset()
                reportInterrupt(sid, ms, { cancel: false })
                markMsg('已打断（只念到 ' + (ms / 1000).toFixed(1) + 's）')
                if (herCallOn()) herSet({ callPhase: 'listening' })
              },
              postAsr: function (payload) {
                // 新 JSON 协议：只发 base64 WAV + isFinal + requestId + session；不做意图判断。
                // preview 带 ?preview=1 与 x-lysmor-asr-kind:preview，走独立限流桶（30/min，不挤占 final 10/min）。
                var isPrev = payload && payload.isFinal === false
                return fetch(API.voiceAsr + '?session=' + encodeURIComponent(sid) + (isPrev ? '&preview=1' : ''), {
                  method: 'POST',
                  headers: { 'content-type': 'application/json', 'x-lysmor-asr-kind': isPrev ? 'preview' : 'final' },
                  body: JSON.stringify(payload),
                }).then(function (r) {
                  return r.json().catch(function () {
                    return { ok: false, status: r.status, code: r.status === 429 ? 'RATE_LIMITED' : (r.status === 504 ? 'E_TIMEOUT_UPSTREAM' : 'E_HTTP_' + r.status), error: '' }
                  }).then(function (d) {
                    if (d && typeof d === 'object' && d.status == null) d.status = r.status
                    return d
                  })
                })
              },
            }).then(function (ctrl) {
              if (v.closed || vadRef.current !== v) { try { if (ctrl && ctrl.close) ctrl.close() } catch (e) {} ; return }
              v.engine = ctrl
            }).catch(function () {
              // addModule / 初始化失败：回退旧 MediaRecorder 路径（不静默；错误由旧路径提示）。
              if (v.closed || vadRef.current !== v) return
              startLegacy()
            })
          } else {
            startLegacy()
          }
        })
        })
      }).catch(function (e) {
        if (v.closed || vadRef.current !== v) return
        stopVad()
        markMsg('麦克风不可用：' + String((e && e.message) || e))
      })
    }
    function endCall() {
      stopVad()
      if (mediaRef.current) {
        try { if (mediaRef.current.state && mediaRef.current.state !== 'inactive') mediaRef.current.stop() } catch (e) {}
        finishTracks(mediaRef.current.stream)
        mediaRef.current = null
      }
      SPEECH.stop()
      // M2-5：通话结束清理 EventSource、轮询定时器与 work 状态。
      HER_WORK.close()
      if (recRef.current) { recRef.current = false; HER_CTL.rec = false; setRec(false) }
      herSetHandsfreeLocal(false); markMsg('')
      if (herCallOn()) herSet({ call: false, callSid: null, callKind: '', callPhase: 'idle', callSince: 0 })
      if (HER_CTL.mode !== 'off') herVoiceMode('off')
    }
    function startCall(kind) {
      var k = kind === 'video' ? 'video' : 'voice'
      if (herGateBlocked()) { markMsg(herGateTitle() + '，先结束它'); return }
      if (herCallOn()) { if (herCallIs(k)) { endCall(); return } endCall() }
      if (herCallHere(sid)) herSet({ call: false, callSid: null })
      startVad(k)
    }
    HER_CTL.call = startCall
    HER_CTL.hangup = endCall
    HER_CTL.notice = markMsg
    HER_CTL.stopVoice = function () { if (herCallOn() || handsRef.current || HER_CTL.rec) endCall() }
    var speaking = HER_UI.speaking === true
    var stateName = !bound ? 'off' : (rec ? 'listening' : (speaking ? 'speaking' : 'idle'))
    var label = HER_UI.hidden ? '她·藏' : (bound ? '她' : '她·开')
    var dockTitle = bound
      ? (rec ? '正在听你说话（再点一下停止）' : (speaking ? '她正在说话（点麦克风可打断）' : '悬停打开「她」的弹窗；点击解绑本会话'))
      : '把她接到本会话：身份+此刻+记忆注入，并把这一轮写回鱼脑'
    return jsx('button', { type: 'button', className: 'lysmor-trigger', 'data-on': bound === true, 'data-lysmor-bind': bound === true ? 'on' : 'off', 'data-lysmor-her': 'dock', 'data-state': stateName, title: dockTitle,
      onClick: function () { if (HER_UI.hidden) { herSetHidden(false); return } toggleBind() },
      onMouseEnter: function (e) { if (bound) herHoverOpen(e.currentTarget) },
      onMouseLeave: function () { herHoverCloseSoon() },
    }, label)
  }
  // 精简图标（弹窗底部圆形按钮用）：mic / video / bolt / dots，统一 24 网格描边。
  function HerIcon(props) {
    var n = text(props && props.name)
    var base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }
    if (n === 'mic') return jsx('svg', base, [jsx('path', { key: 'a', d: 'M12 3.4a2.8 2.8 0 0 1 2.8 2.8v5.2a2.8 2.8 0 0 1-5.6 0V6.2A2.8 2.8 0 0 1 12 3.4z' }), jsx('path', { key: 'b', d: 'M5.7 11.2a6.3 6.3 0 0 0 12.6 0' }), jsx('path', { key: 'c', d: 'M12 17.5V21' })])
    if (n === 'video') return jsx('svg', base, [jsx('rect', { key: 'a', x: 2.6, y: 6.6, width: 12.2, height: 10.8, rx: 2.4 }), jsx('path', { key: 'b', d: 'M15.2 11.1l5.6-3.1v8l-5.6-3.1z' })])
    if (n === 'bolt') return jsx('svg', base, jsx('path', { key: 'a', d: 'M13.2 2.6 5.2 13.4h5.4l-1 8 8.2-11h-5.4z' }))
    if (n === 'phone') return jsx('svg', base, jsx('path', { key: 'a', d: 'M7.2 4.2 9.6 6.6l-1.8 2.2a11.6 11.6 0 0 0 7.4 7.4L17.4 14.4l2.4 2.4c.4.4.4 1 0 1.4l-1 1c-1.1 1.1-2.7 1.6-4.3 1.3C8.1 19.5 4.5 15.9 3.5 9.5c-.3-1.6.2-3.2 1.3-4.3l1-1c.4-.4 1-.4 1.4 0z' }))
    if (n === 'hangup') return jsx('svg', base, [jsx('path', { key: 'a', d: 'M3.8 14.8c5-4.5 11.4-4.5 16.4 0' }), jsx('path', { key: 'b', d: 'M6.2 15.2l1.9-2.4' }), jsx('path', { key: 'c', d: 'M17.8 15.2l-1.9-2.4' })])
    if (n === 'wave') return jsx('svg', base, [
      jsx('path', { key: 'a', d: 'M4 10v4' }),
      jsx('path', { key: 'b', d: 'M8 7v10' }),
      jsx('path', { key: 'c', d: 'M12 4v16' }),
      jsx('path', { key: 'd', d: 'M16 7v10' }),
      jsx('path', { key: 'e', d: 'M20 10v4' }),
    ])
    return jsx('svg', { viewBox: '0 0 24 24', fill: 'currentColor' }, [jsx('circle', { key: 'a', cx: 5.4, cy: 12, r: 1.7 }), jsx('circle', { key: 'b', cx: 12, cy: 12, r: 1.7 }), jsx('circle', { key: 'c', cx: 18.6, cy: 12, r: 1.7 })])
  }
  // 极简微型指标：只有小标签 + 3px 细线，不做卡片分栏。v 传入 0~1。
  function HerStat(props) {
    var v = props.value
    var w = isNum(v) ? Math.round(Math.max(0, Math.min(1, v)) * 100) : 0
    return jsx('div', { className: 'lh-stat', title: text(props.label) + ' ' + (isNum(v) ? nfmt(v, 2) : '未上报') }, [
      jsx('span', { key: 'k', className: 'k' }, text(props.label)),
      jsx('span', { key: 't', className: 't' }, jsx('i', { key: 'f', className: 'f', style: { width: w + '%' } })),
    ])
  }
  // 绝对理智模式的图标形态（弹窗底部一行只放圆形按钮）。
  function RationalIcon(props) {
    var sid = sessionIdOf(props)
    var s = react.useState(null); var rational = s[0]; var setRational = s[1]
    react.useEffect(function () {
      if (!sid) return undefined
      var alive = true
      function read() { fetch(API.rational + '?session=' + encodeURIComponent(sid)).then(function (r) { return r.ok ? r.json() : null }).then(function (d) { if (alive && d && d.ok) setRational(!!d.rational) }).catch(function () {}) }
      read(); var t = setInterval(read, 3000)
      return function () { alive = false; clearInterval(t) }
    }, [sid])
    if (!sid) return null
    function toggle() { var next = !rational; setRational(next); postJson(API.rational, { session: sid, rational: next }).then(function (d) { if (d && d.ok) setRational(!!d.rational) }).catch(function () { setRational(!next) }) }
    var title = rational == null ? '绝对理智模式：状态未知' : (rational ? '绝对理智模式：开（点击关闭）' : '绝对理智模式：关（点击开启）')
    return jsx('button', { type: 'button', className: 'lh-ico', title: title + ' · 仅本会话', 'data-on': rational === true, 'data-lysmor-rational-toggle': 'popup', disabled: rational == null, onClick: toggle }, jsx(HerIcon, { key: 'i', name: 'bolt' }))
  }
  function HerPopup() {
    var sTick = react.useState(0); var setTick = sTick[1]
    var bound = HER_UI.bound === true
    var rec = HER_CTL.rec === true
    var calling = herCallHere()
    var msgOfTalk = HER_CTL.msg || ''
    react.useEffect(function () { return herSub(function () { setTick(function (x) { return x + 1 }) }) }, [])
    // M4-5 S-17 / F-10 最小 UI 明示：轮询 /talk/state；请求失败或 Talk 探针不可用时通话条显示「通话线不可用」。
    react.useEffect(function () {
      if (!bound) { herSetTalkUnavailable(false); return undefined }
      var alive = true
      function readTalk() {
        fetchJson(API.talkState).then(function (td) {
          if (alive) herSetTalkUnavailable(talkStateUnavailable(td))
        }).catch(function () {
          if (alive) herSetTalkUnavailable(true)
        })
      }
      readTalk()
      var talkTimer = setInterval(readTalk, 10000)
      return function () { alive = false; clearInterval(talkTimer) }
    }, [bound])
    // 持有通话时续租：宿主租约 60s 过期，每 8s 续一次；只有持有通话的会话才续，绝不抢别人的。
    // 续租被宿主 409 拒绝（租约已被别的会话拿走）时，本地退回并关闭本会话的通话窗。
    react.useEffect(function () {
      var t = setInterval(function () {
        var sid = HER_UI.sid || dshCurrentId()
        if (!sid) return
        var m = HER_CTL.mode !== 'off' ? HER_CTL.mode : (herCallHere(sid) ? 'video' : 'off')
        if (m === 'off') return
        if (HER_CTL.sid !== sid && HER_UI.callSid !== sid) return
        postJson(API.voiceMode, { session: sid, mode: m, hb: 1 }).then(function (d) {
          if (!d) return
          if (d.gate) { HER_UI.gate = d.gate; herEmit() }
          if (!d.ok && m !== 'off') {
            if (HER_CTL.mode === m) HER_CTL.mode = 'off'
            if (m === 'video' && HER_UI.call) herSet({ call: false, callSid: null })
            if (typeof HER_CTL.notice === 'function') HER_CTL.notice(herGateTitle() + '，先结束它')
          }
        }).catch(function () {})
      }, 8000)
      return function () { clearInterval(t) }
    }, [])
    // 语音 / 视频通话期间弹窗固定打开；其余时候由悬停与拖拽状态决定。
    var open = bound && !HER_UI.hidden && (HER_UI.open === true || calling || rec || herCallOn())
    var f = useFetch(API.studio + '?view=now', open ? 10000 : 0)
    react.useEffect(function () {
      if (!herCallOn()) return undefined
      var t = setInterval(function () { herEmit() }, 1000)
      return function () { clearInterval(t) }
    }, [HER_UI.callKind])
    if (!bound) return null
    var d = f.data || {}
    var wb = d.workbench || {}
    var hub = (d.hub && d.hub.status && d.hub.status.data) || {}
    var her = hub.her || {}
    var life = wb.life || {}
    var ld = life.data || {}
    var video = (d.video && d.video.state && d.video.state.data) || {}
    var lifeHer = {
      emotion: her.emotion_level || ld.emotion_level,
      energy: her.energy != null ? her.energy : ld.energy,
      thirst: her.thirst != null ? her.thirst : ld.thirst,
      valence: her.valence != null ? her.valence : ld.valence,
      activity: her.activity || ld.activity || '',
      asleep: her.asleep != null ? her.asleep : ld.asleep,
    }
    var rect = HER_UI.rect || { left: 80, top: 620, bottom: 650, width: 40 }
    var W = 244
    var winW = (typeof window !== 'undefined' && window.innerWidth) || 1200
    var winH = (typeof window !== 'undefined' && window.innerHeight) || 800
    // 拖拽只改弹窗相对初始锚点的位移；模型始终固定在弹窗里，不跟着拖。
    var drag = HER_UI.drag || { x: 0, y: 0 }
    var left = Math.max(8, Math.min(winW - W - 8, rect.left + (rect.width || 40) / 2 - W / 2 + drag.x))
    var bottom = Math.max(8, Math.min(winH - 80, winH - rect.top + 10 - drag.y))
    var style = { position: 'fixed', left: left + 'px', bottom: bottom + 'px', width: W + 'px', display: 'flex', visibility: open ? 'visible' : 'hidden', pointerEvents: open ? 'auto' : 'none' }
    function openCall() {
      if (herGateBlocked() && !herCallOn()) { if (typeof HER_CTL.notice === 'function') HER_CTL.notice(herGateTitle() + '，先结束它'); return }
      herSet({ open: true })
      if (HER_CTL.call) HER_CTL.call('video')
    }
    var subParts = []
    if (lifeHer.emotion) subParts.push(String(lifeHer.emotion))
    if (lifeHer.asleep) subParts.push('睡着')
    var subText = subParts.length ? subParts.join(' · ') : '状态未取到'
    var valV = isNum(lifeHer.valence) ? (lifeHer.valence + 1) / 2 : null
    var liveOn = life.kind === 'endpoint'
    var toast = msgOfTalk
    // 会话互斥：别的会话正在语音/视频通话时，本会话的语音与视频按钮禁用（只读提示，不给点）。
    var gateBlocked = herGateBlocked()
    var gateTitle = gateBlocked ? (herGateTitle() + '，本会话暂不可用') : ''
    return jsx('div', { className: 'lh-pop', style: style, 'data-lysmor-her-popup': open ? 'open' : 'closed', onMouseEnter: herKeepOpen, onMouseLeave: herHoverCloseSoon }, [
      jsx('div', { key: 'scene', className: 'lh-scene' }, [
        jsx(HerStage, { key: 'st', onDouble: openCall }),
        jsx('div', { key: 'top', className: 'lh-top' }, [
          jsx('i', { key: 'd', className: liveOn ? 'lh-dot' : 'lh-dot off', title: liveOn ? '生命面板在线' : '生命面板不可达' }),
          jsx('b', { key: 'n', className: 'lh-name' }, '小满'),
          jsx('span', { key: 's', className: 'lh-sub' }, subText),
          (rec || calling || herCallOn()) ? null : jsx('button', { key: 'x', type: 'button', className: 'lh-x', title: '收起', onClick: herClose }, '✕'),
        ]),
        jsx('div', { key: 'cap', className: 'lh-caption' }, [
          jsx('div', { key: 'a', className: 'lh-act', title: lifeHer.activity || '当前活动未上报' }, lifeHer.activity || '当前活动未上报'),
          jsx('div', { key: 's', className: 'lh-stats' }, [
            jsx(HerStat, { key: 'e', label: '精力', value: lifeHer.energy }),
            jsx(HerStat, { key: 't', label: '口渴', value: lifeHer.thirst }),
            jsx(HerStat, { key: 'v', label: '情绪', value: valV }),
          ]),
        ]),
      ]),
      herCallOn() ? jsx('div', { key: 'callbar', className: 'lh-callbar', 'data-lysmor-callbar': HER_UI.callPhase }, [
        jsx('i', { key: 'd', className: 'lh-call-dot', 'data-phase': HER_UI.callPhase }),
        jsx('span', { key: 't', className: 'lh-call-txt' }, herCallLabel()),
        HER_UI.talkUnavailable ? jsx('span', { key: 'talk', className: 'lh-call-warn', 'data-lysmor-talk': 'unavailable', title: '通话线 T 不可用，已退回 O4 单线' }, '通话线不可用') : null,
        jsx('span', { key: 'k', className: 'lh-call-time' }, herCallClock(HER_UI.callSince)),
        jsx('button', { key: 'h', type: 'button', className: 'lh-call-end', title: '挂断', onClick: function () { if (HER_CTL.hangup) HER_CTL.hangup() } }, jsx(HerIcon, { key: 'i', name: 'hangup' })),
      ]) : null,
      jsx('div', { key: 'dock', className: 'lh-dock' }, [
        jsx('button', { key: 'vcall', type: 'button', className: 'lh-ico', 'data-on': herCallIs('voice'), 'data-lysmor-call': 'voice', disabled: gateBlocked && !herCallOn(), title: (gateBlocked && !herCallOn()) ? gateTitle : (herCallIs('voice') ? '挂断语音通话（Esc）' : '语音通话：麦克风常开，静音自动断句，她说话时可直接打断'), onClick: function () { if (gateBlocked && !herCallOn()) return; if (HER_CTL.call) HER_CTL.call('voice') } }, jsx(HerIcon, { key: 'i', name: herCallIs('voice') ? 'hangup' : 'phone' })),
        jsx('button', { key: 'vvid', type: 'button', className: 'lh-ico', 'data-on': herCallIs('video'), 'data-lysmor-call': 'video', disabled: gateBlocked && !herCallOn(), title: (gateBlocked && !herCallOn()) ? gateTitle : (herCallIs('video') ? '挂断视频通话（Esc）' : '视频通话：她的形象 + 你的摄像头，连续通话，即点即开'), onClick: function () { if (gateBlocked && !herCallOn()) return; if (HER_CTL.call) HER_CTL.call('video') } }, jsx(HerIcon, { key: 'i', name: 'video' })),
        jsx(RationalIcon, { key: 'rat', sessionId: sidOfNow() }),
      ]),
      gateBlocked ? jsx('div', { key: 'gate', className: 'lh-toast', 'data-lysmor-gate': 'blocked' }, gateTitle) : null,
      toast ? jsx('div', { key: 'toast', className: 'lh-toast' }, toast) : null,
    ])
  }
  // 视频通话窗：插件内实现（不再依赖旧 8003 服务）。
  // 她的 Live2D 大画面 + 你的摄像头画中画；声音走同一条通话链路（麦克风常开 + VAD 断句 + 按句流式朗读）。
  function HerVideoCall() {
    var sTick = react.useState(0); var setTick = sTick[1]
    var open = herCallIs('video') && HER_UI.bound === true && herCallHere()
    var vidRef = react.useRef(null)
    var streamRef = react.useRef(null)
    react.useEffect(function () { return herSub(function () { setTick(function (x) { return x + 1 }) }) }, [])
    react.useEffect(function () {
      if (!open) return undefined
      var alive = true
      if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
        navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: false }).then(function (st) {
          if (!alive) { try { st.getTracks().forEach(function (t) { t.stop() }) } catch (e) {} return }
          streamRef.current = st
          if (vidRef.current) { try { vidRef.current.srcObject = st; vidRef.current.play() } catch (e) {} }
        }).catch(function () {})
      }
      return function () {
        alive = false
        var st = streamRef.current; streamRef.current = null
        if (st) { try { st.getTracks().forEach(function (t) { t.stop() }) } catch (e) {} }
        if (vidRef.current) { try { vidRef.current.srcObject = null } catch (e) {} }
      }
    }, [open])
    react.useEffect(function () {
      if (!open) return undefined
      var t = setInterval(function () { setTick(function (x) { return x + 1 }) }, 1000)
      return function () { clearInterval(t) }
    }, [open])
    if (!open) return null
    var winW = (typeof window !== 'undefined' && window.innerWidth) || 1200
    var winH = (typeof window !== 'undefined' && window.innerHeight) || 800
    var W = Math.max(320, Math.min(420, winW - 32))
    var left = Math.max(16, Math.round((winW - W) / 2))
    var top = Math.max(16, Math.round(winH * 0.12))
    var style = { left: left + 'px', top: top + 'px', width: W + 'px' }
    function end() { if (HER_CTL.hangup) HER_CTL.hangup() }
    return jsx('div', { className: 'lh-call', style: style, 'data-lysmor-her-call': 'open' }, [
      jsx('div', { key: 'stage', className: 'lh-call-stage' }, jsx(Live2DView, { key: 'l2d' })),
      jsx('video', { key: 'me', ref: vidRef, className: 'lh-call-me', autoPlay: true, muted: true, playsInline: true }),
      jsx('div', { key: 'h', className: 'lh-call-head' }, [
        jsx('i', { key: 'd', className: 'lh-call-dot', 'data-phase': HER_UI.callPhase }),
        jsx('b', { key: 't', className: 'lh-call-title' }, '视频通话'),
        jsx('span', { key: 's', className: 'lh-call-state' }, herCallLabel() + ' · ' + herCallClock(HER_UI.callSince)),
        jsx('button', { key: 'x', type: 'button', className: 'lh-x', title: '挂断', onClick: end }, '✕'),
      ]),
      jsx('div', { key: 'bar', className: 'lh-callbar', 'data-lysmor-callbar': HER_UI.callPhase }, [
        jsx('span', { key: 't', className: 'lh-call-txt' }, herCallLabel()),
        HER_UI.talkUnavailable ? jsx('span', { key: 'talk', className: 'lh-call-warn', 'data-lysmor-talk': 'unavailable', title: '通话线 T 不可用，已退回 O4 单线' }, '通话线不可用') : null,
        jsx('button', { key: 'h', type: 'button', className: 'lh-call-end', title: '挂断', onClick: end }, jsx(HerIcon, { key: 'i', name: 'hangup' })),
      ]),
    ])
  }
  // 当前会话：优先用「她」按钮发布的 sid（会话作用域插槽的真实值），退回落宿主 adapter。
  function sidOfNow() { return HER_UI.sid || dshCurrentId() }
  // ---------------- 注册 ----------------
  // ---------------- 语音输入 + 朗读（DSH composer dock） ----------------
  // 声音是她在这条 DSH 会话里的出入口：说话 → MiMo ASR → 写进输入框草稿；
  // 她回复 → 插件服务端合成 → 这里轮询播放队列。不建第二个聊天框，也不把文本存库。
  function floatToWav(samples, sampleRate) {
    var len = samples.length
    var view = new DataView(new ArrayBuffer(44 + len * 2))
    function wstr(off, s) { for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)) }
    wstr(0, 'RIFF'); view.setUint32(4, 36 + len * 2, true); wstr(8, 'WAVE'); wstr(12, 'fmt ')
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true)
    view.setUint16(32, 2, true); view.setUint16(34, 16, true); wstr(36, 'data')
    view.setUint32(40, len * 2, true)
    for (var j = 0; j < len; j++) {
      var s = Math.max(-1, Math.min(1, samples[j]))
      view.setInt16(44 + j * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true)
    }
    return view.buffer
  }
  function blobToWav16k(blob) {
    return blob.arrayBuffer().then(function (ab) {
      var AC = window.AudioContext || window.webkitAudioContext
      var ac = new AC()
      return ac.decodeAudioData(ab).then(function (audioBuf) {
        var frames = Math.max(1, Math.ceil(audioBuf.duration * 16000))
        var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext
        var off = new OAC(1, frames, 16000)
        var src = off.createBufferSource()
        src.buffer = audioBuf
        src.connect(off.destination)
        src.start(0)
        return off.startRendering().then(function (rendered) {
          var data = rendered.getChannelData(0)
          try { ac.close() } catch (e) {}
          return floatToWav(data, 16000)
        })
      })
    })
  }
  // 会话 id：会话作用域插槽的 props 形态有多套（session.sessionId / sessionId），两个都试。
  function sessionIdOf(props) {
    return (props && (props.sessionId || (props.session && props.session.sessionId))) || null
  }
  // 「她」是否已接到本会话。朗读 / 语音输入 / 理智 / 侧边栏 / 面板入口全部以它为准（同源：/rational 的 bound）。
  function useBound(sid) {
    var s = react.useState(null); var bound = s[0]; var setBound = s[1]
    react.useEffect(function () {
      if (!sid) { setBound(false); return undefined }
      var alive = true
      function read() {
        fetch(API.rational + '?session=' + encodeURIComponent(sid)).then(function (r) { return r.ok ? r.json() : null }).then(function (d) {
          if (alive) setBound(!!(d && d.ok && d.bound))
        }).catch(function () { if (alive) setBound(false) })
      }
      read()
      var t = setInterval(read, 2500)
      return function () { alive = false; clearInterval(t) }
    }, [sid])
    return bound === true
  }
  // 语音输入：说话 → MiMo ASR → 写进输入框草稿（不替换已有文字）。
  // 自动朗读：无渲染的观察者。只在她已接入本会话、且会话没关朗读时轮询播放队列。
  function HerSpeakWatcher() {
    var sid = dshCurrentId()
    var bound = useBound(sid)
    var sOn = react.useState(null); var autoOn = sOn[0]; var setAutoOn = sOn[1]
    var cursorRef = react.useRef(-1)
    var chainRef = react.useRef(Promise.resolve())
    // 单例租约：同页只允许一个轮询器/播放所有者。组件重挂或 HMR 多实例时，后来的接管，旧的自动退场。
    var lease = 'w' + Date.now() + '-' + Math.random()
    if (typeof window !== 'undefined') { window.__lysmorVoiceHub = window.__lysmorVoiceHub || { owner: null }; window.__lysmorVoiceHub.owner = lease }
    function stillOwner() { return typeof window === 'undefined' || !window.__lysmorVoiceHub || window.__lysmorVoiceHub.owner === lease }
    react.useEffect(function () {
      fetchJson(API.voiceStatus).then(function (r) { setAutoOn(!!(r && r.ok && r.autoSpeak)) }).catch(function () { setAutoOn(false) })
    }, [])
    react.useEffect(function () {
      if (!bound || !sid || !autoOn) return undefined
      cursorRef.current = -1
      var alive = true
      // 游标是服务端队列的 seq（单调）；首次 init=1 只取游标不回放，避免刚打开页面就重念旧话。
      function poll() {
        if (!stillOwner()) return
        var url = API.voiceQueue + '?session=' + encodeURIComponent(sid) + (cursorRef.current < 0 ? '&init=1' : '&since=' + cursorRef.current)
        fetchJson(url).then(function (r) {
          if (!alive || !r || !r.ok || !stillOwner()) return
          // H-1：服务端下发播放并发（playback.concurrency），有限数字时交给 SPEECH 统一 clamp 并重排预取。
          if (isNum(r.concurrency)) SPEECH.setConcurrency(r.concurrency)
          if (cursorRef.current < 0) { cursorRef.current = Number(r.cursor || 0); return }
          if (typeof r.cursor === 'number' && r.cursor >= 0) cursorRef.current = Math.max(cursorRef.current, r.cursor)
          var items = Array.isArray(r.items) ? r.items : []
          items.forEach(function (it) {
            if (!it) return
            // cut：宿主判定这一段不该念（工作轮中间说明 / 会话已切到视频），立刻停播并丢掉未播。
            if (it.cut) { SPEECH.stop(); chainRef.current = Promise.resolve(); return }
            if (!it.text) return
            // M2-5：并发预取（SPEECH 内部 TTS_CONCURRENCY=2 上限 + 按 seq 排队调度），不再串行等前一句收完再发下一句请求。
            // 不在这里触发任何播放顺序变化：strict seq 由 SPEECH.pumpSchedule 保证；stop 代的迟到分块由 gen 挡掉。
            SPEECH.meta({ _id: it.id, sentenceId: it.sentenceId || it.sentence_id, lane: it.lane || 'work', turn: it.turn, seq: it.seq, session: sid, chars: isNum(it.chars) ? it.chars : String(it.text).length })
            SPEECH.enqueue({ text: it.text, _id: it.id })
          })
        }).catch(function () {})
      }
      poll()
      var timer = setInterval(function () { if (!stillOwner()) { clearInterval(timer); return } poll() }, 400)
      return function () { alive = false; clearInterval(timer) }
    }, [bound, sid, autoOn])
    return null
  }
  function applyVoice(ctx) {
    installBargeIn()
    try {
      ctx.inject(['slots'], function (scope) {
        if (!scope || !scope.slots || typeof scope.slots.inject !== 'function') return
        scope.effect(function () {
          return scope.slots.inject('shell.overlay', function () {
            try {
              return scope.slots.register({ name: 'shell.overlay', id: 'lysmor-voice-watch', order: 91 }, HerSpeakWatcher)
            } catch (e) { console.warn('[dsh-lysmor-companion] voice watcher register failed', e); return undefined }
          })
        }, 'lysmor-voice: overlay watcher')
      })
    } catch (e) { console.warn('[dsh-lysmor-companion] voice slots failed', e) }
  }  function applyDock(ctx) {
    // 契约：输入坞只出现「她」一个按钮（member/voice/rational 全部收进悬停弹窗）。
    ctx.inject(['slots'], function (scope) {
      scope.slots.inject('conversation.input.left', function () { return scope.slots.register({ name: 'conversation.input.left', id: 'lysmor-her', order: 9 }, HerDock) })
    })
  }  function applyOverlay(ctx) {
    ctx.inject(['slots'], function (scope) {
      scope.slots.inject('shell.overlay', function () { return scope.slots.register({ name: 'shell.overlay', id: 'lysmor-her-popup', order: 90 }, HerPopup) })
      scope.slots.inject('shell.overlay', function () { return scope.slots.register({ name: 'shell.overlay', id: 'lysmor-her-video', order: 92 }, HerVideoCall) })
    })
  }  function applyTabs(ctx) {
    // 契约：sidebarRightTabs.register(def) + slots.register({ name: 'sidebar.right.pane.tab', key: def.id })
    // 侧边栏（Lysmor 面板页签）只在「她」已接入当前会话时存在；解绑后撤下注册。
    ctx.inject(['slots', 'sidebarRightTabs'], function (scope) {
      var tabs = scope.sidebarRightTabs
      if (!tabs || typeof tabs.register !== 'function') { console.warn('[dsh-lysmor-companion] sidebarRightTabs 不可用'); return }
      var active = []
      var registered = false
      var closed = false
      function registerAll() {
        if (registered || closed) return
        PANES.forEach(function (p) {
          var def = { id: paneId(p.id), kind: paneKind(p.id), title: function () { return p.label } }
          if (p.id === 'now') {
            def.guide = [
              { id: 'lysmor-v1-workbench', order: 20, title: function () { return 'Lysmor 原生工作台' }, description: function () { return '此刻 / 会话 / 人格 / 生命 / 心迹 / 居所 / 创作 / 相伴 / 系统 · 0 iframe' } },
              { id: 'lysmor-v1-session', order: 21, title: function () { return 'Lysmor 会话与人格' }, description: function () { return '在 DSH 会话区对话；人格注入与每步状态可观测' } },
            ]
          }
          var d1 = scope.effect(function () { try { return tabs.register(def) } catch (e) { console.warn('[dsh-lysmor-companion] tab type failed', e); return undefined } }, 'lysmor-v1: tab ' + def.kind)
          var d2 = scope.effect(function () {
            return scope.slots.inject('sidebar.right.pane.tab', function () { return scope.slots.register({ name: 'sidebar.right.pane.tab', key: def.id }, makePaneBody(p.id)) })
          }, 'lysmor-v1: body ' + def.kind)
          if (typeof d1 === 'function') active.push(d1)
          if (typeof d2 === 'function') active.push(d2)
        })
        registered = true
      }
      function disposeAll() {
        if (!registered) return
        var list = active.splice(0)
        list.forEach(function (d) { try { d() } catch (e) {} })
        registered = false
      }
      function sync() {
        if (closed) return
        var sid = dshCurrentId()
        if (!sid) { disposeAll(); return }
        fetch(API.rational + '?session=' + encodeURIComponent(sid)).then(function (r) { return r.ok ? r.json() : null }).then(function (d) {
          if (closed) return
          if (d && d.ok && d.bound) registerAll()
          else disposeAll()
        }).catch(function () {})
      }
      sync()
      var timer = setInterval(sync, 2500)
      scope.effect(function () { return function () { closed = true; clearInterval(timer); disposeAll() } }, 'lysmor-v1: tab lifecycle')
    })
  }
  function apply(ctx) {
    // 宿主服务：DSH 会话控制台（对话发生在中央会话区）与人格注入观测。
    try { ctx.inject(['sessions'], function (scope) { DSH.sessions = scope.sessions || scope; dshNotify() }) } catch (e) {}
    try { ctx.inject(['uiWorkspace'], function (scope) { DSH.uiWorkspace = scope.uiWorkspace || scope; dshNotify() }) } catch (e) {}
    try { ctx.inject(['uiSession'], function (scope) { DSH.uiSession = scope.uiSession || scope; dshNotify() }) } catch (e) {}
    applyNav(ctx)
    try { applyDock(ctx) } catch (e) { console.warn('[dsh-lysmor-companion] dock failed', e) }
    try { applyTabs(ctx) } catch (e) { console.warn('[dsh-lysmor-companion] tabs failed', e) }
    try { applyVoice(ctx) } catch (e) { console.warn('[dsh-lysmor-companion] voice failed', e) }
    try { applyOverlay(ctx) } catch (e) { console.warn('[dsh-lysmor-companion] overlay failed', e) }
  }
  exports.apply = apply
  return module.exports
}});
