/** 浏览器端音频采集纯逻辑（M5 第一阶段；设计 §5.1 第 1 条、§8 S-01 的纯逻辑部分）。
 *
 * 无依赖、无 IO：只提供 worklet 源码字符串、PCM/RMS/WAV 纯函数与能力探测；
 * 不创建 AudioContext、不调用 getUserMedia、不加载 Blob —— 接线由第二阶段负责。
 *
 * WORKLET_SOURCE：可被 new Function 解析的 AudioWorkletProcessor 源码字符串，
 *   注册名 WORKLET_PROCESSOR_NAME。取 inputs[0][0] 单声道 Float32Array，累计平方和，
 *   每 6144 帧（≈128ms@48k / ≈139ms@44.1k，落在 100–200ms）通过 port.postMessage
 *   （无 port 时回退全局 postMessage）推 { rms, frames, samples }，其中 samples 是本批
 *   6144 帧的 Float32Array 副本（主线程直接拼 PCM，不调 decodeAudioData）；process 返回 true。
 *   客户端 src/client.js 的经典 bundle 内联 WORKLET_SOURCE 必须与本模块逐字符一致（测试守卫）。
 *
 * rmsOf(samples)：均方根；空/非数组 → 0；非有限值按 0 计，不修改入参。
 * floatTo16BitPCM(samples)：clamp -1..1 后转 Int16（负半轴 *0x8000、正半轴 *0x7FFF）。
 * encodeWav(samples, sampleRate)：44 字节 RIFF/WAVE/fmt(PCM 16-bit mono)/data 头 +
 *   little-endian PCM；总长 44 + 2*n；sampleRate 非法（非有限/<=0）抛 RangeError。
 * downsampleTo16k(samples, fromRate)：线性插值到 16000；fromRate===16000 原样拷贝（新数组）；
 *   fromRate 非法抛 RangeError；空输入 → 空 Float32Array。
 * createPcmCollector({ sampleRate=48000, targetRate=16000 })：
 *   push(Float32Array) 缓存拷贝；finish() → { samples, durationMs, frames }，其中 samples 为
 *   targetRate 重采样结果，frames = samples.length，durationMs = 原始帧数 / sampleRate * 1000；
 *   reset() 清空。finish 可重复调用且不破坏缓存。
 * canUseWorklet(env)：env.AudioWorkletNode 为真且 env.audioContext.audioWorklet 为对象
 *   （或 env.AudioContext.prototype.audioWorklet 为对象）→ true；否则 false。
 * chooseCaptureMode(env)：'worklet' | 'mediarecorder'（旧浏览器回退，见 §5.1 失败回退）。
 */

export const WORKLET_PROCESSOR_NAME = 'lysmor-rms-processor'

const RMS_BATCH_FRAMES = 6144

export const WORKLET_SOURCE = [
  'class LysmorRmsProcessor extends AudioWorkletProcessor {',
  '  constructor() {',
  '    super();',
  '    this._sum = 0;',
  '    this._count = 0;',
  '    this._buf = new Float32Array(6144);',
  '    this._pos = 0;',
  '  }',
  '  process(inputs) {',
  '    const input = inputs && inputs[0];',
  '    const channel = input && input[0];',
  '    if (channel && channel.length) {',
  '      let sum = this._sum;',
  '      for (let i = 0; i < channel.length; i += 1) {',
  '        const v = channel[i];',
  '        if (Number.isFinite(v)) sum += v * v;',
  '        if (this._pos < this._buf.length) this._buf[this._pos] = Number.isFinite(v) ? v : 0;',
  '        this._pos += 1;',
  '      }',
  '      this._sum = sum;',
  '      this._count += channel.length;',
  '    }',
  '    if (this._count >= ' + RMS_BATCH_FRAMES + ') {',
  '      const frames = this._count;',
  '      const rms = frames > 0 ? Math.sqrt(this._sum / frames) : 0;',
  '      const samples = this._buf.slice(0, Math.min(this._buf.length, frames));',
  '      this._sum = 0;',
  '      this._count = 0;',
  '      this._buf = new Float32Array(6144);',
  '      this._pos = 0;',
  '      const message = { rms: rms, frames: frames, samples: samples };',
  '      if (this.port && typeof this.port.postMessage === \'function\') this.port.postMessage(message);',
  '      else if (typeof postMessage === \'function\') postMessage(message);',
  '    }',
  '    return true;',
  '  }',
  '}',
  "registerProcessor('lysmor-rms-processor', LysmorRmsProcessor);",
].join('\n')

function isArrayLike(value) {
  return (
    value !== null &&
    value !== undefined &&
    (typeof value === 'object' || typeof value === 'string') &&
    typeof value.length === 'number' &&
    value.length >= 0
  )
}

export function rmsOf(samples) {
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

export function floatTo16BitPCM(samples) {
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

export function encodeWav(samples, sampleRate = 16000) {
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

export function downsampleTo16k(samples, fromRate) {
  if (typeof fromRate !== 'number' || !Number.isFinite(fromRate) || fromRate <= 0) {
    throw new RangeError('downsampleTo16k: fromRate must be a positive finite number')
  }
  return resampleLinear(samples, fromRate, 16000)
}

export function createPcmCollector(options = {}) {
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

export function canUseWorklet(env) {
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

export function chooseCaptureMode(env) {
  return canUseWorklet(env) ? 'worklet' : 'mediarecorder'
}
