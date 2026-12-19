/** 测试辅助：从真实浏览器 bundle 源 src/client.js 中切出内联纯逻辑（不再保留无人引用的 src/audio/capture.js、src/barge.js 副本）。 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', '..', 'src', 'client.js')

function sliceBetween(src, start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  if (!(i >= 0 && j > i)) throw new Error('client.js 缺少标记区段：' + start + ' .. ' + end)
  return src.slice(i + start.length, j)
}

export function loadClientAudio() {
  const src = fs.readFileSync(clientPath, 'utf8').replace(/\r\n/g, '\n')
  const code = sliceBetween(src, '// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, Uint16Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, setTimeout, clearTimeout, isFinite, NaN, Infinity, TypeError, RangeError,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(code + '\n;globalThis.__audio = { WORKLET_PROCESSOR_NAME, WORKLET_SOURCE, rmsOf, floatTo16BitPCM, encodeWav, downsampleTo16k, createPcmCollector, canUseWorklet, chooseCaptureMode, createEndpointMachine, createRequestTracker, mergeTranscript, shouldMerge };', sandbox, { timeout: 2000 })
  return sandbox.__audio
}

export function loadClientBarge() {
  const src = fs.readFileSync(clientPath, 'utf8').replace(/\r\n/g, '\n')
  const barLine = src.split('\n').find((l) => l.trim().startsWith('var BARGE = {'))
  if (!barLine) throw new Error('client.js 缺少 BARGE 常量')
  const start = src.indexOf('function createBargeLocal() {')
  const end = src.indexOf('// 打断上报：played_ms', start)
  if (!(start >= 0 && end > start)) throw new Error('client.js 缺少 createBargeLocal 区段')
  const fn = src.slice(start, end)
  const sandbox = { Number, Math, Date, isFinite, NaN, Infinity }
  sandbox.globalThis = sandbox
  vm.runInNewContext(barLine + '\n' + fn + '\n;globalThis.__b = { createBargeLocal, BARGE };', sandbox, { timeout: 2000 })
  const BARGE = sandbox.__b.BARGE
  const createBargeMachine = function (opts) {
    const o = Object.assign({}, BARGE, opts || {})
    // 保持与旧 src/barge.js 等价：opts 覆盖默认门限时，用独立 BARGE 副本创建实例。
    const s2 = { Number, Math, Date, isFinite, NaN, Infinity }
    s2.globalThis = s2
    vm.runInNewContext('var BARGE = ' + JSON.stringify(o) + ';\n' + fn + '\n;globalThis.__m = createBargeLocal();', s2, { timeout: 1000 })
    const m = s2.__m
    return {
      begin: (now) => m.begin(now),
      reset: () => m.reset(),
      warmingUp: (now) => m.warmingUp(now),
      frame: (input) => {
        const r = m.frame(input)
        return r ? JSON.parse(JSON.stringify(r)) : r
      },
      state: () => m.state(),
      opts: o,
    }
  }
  return { createBargeMachine, BARGE_DEFAULTS: Object.assign({}, BARGE) }
}
