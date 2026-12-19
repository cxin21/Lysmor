/** 统一事件信封（M0-2；设计 §3.1 / §3.7 / §2.2）：纯函数 + 进程内事件总线，无外部依赖。
 *
 *  出口只有一个只读 SSE 路由 GET /__lysmor-companion/voice/events（见 index.js）。
 *  刻意不做：不落盘、不上报、不调用业务函数、不存正文/工具参数/结果/reasoning。
 *  payload 清洗在发布时做一次：键名黑名单 + 值白名单（布尔/有限数字/≤64 字符串）+ 序列化 ≤2KB；
 *  超标整体丢弃（返回 null，计入 dropped）。
 *  ts 只用 Date.now() 做展示，不参与排序与续传判定（续传只认 id）。
 */

const DEFAULT_CAPACITY = 50
const MAX_PAYLOAD_BYTES = 2048
const MAX_STRING = 64
// SSE 资源上限：连接数 + 单连接写缓冲（慢客户端不拖垮对话，见审查 M-3）。
const MAX_CLIENTS = 8
const MAX_BUFFER_BYTES = 256 * 1024
// 这些键承载正文或工具细节（§3.7 约束：不传正文、不传工具参数/结果、不传 reasoning）。
const BLOCKED_PAYLOAD_KEYS = ['text', 'content', 'arguments', 'args', 'reasoning', 'thinking', 'result', 'output', 'diff', 'patch']
const UNSAFE_KEYS = ['__proto__', 'constructor', 'prototype']
// §3.4/§3.7：admission 结果是固定枚举，不是工具结果正文。result 键只放行这些值。
const ADMISSION_RESULT_VALUES = ['steered', 'queued', 'started', 'duplicate', 'expired', 'failed', 'none']

function byteLength(text) {
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') return Buffer.byteLength(text, 'utf8')
  return new TextEncoder().encode(text).length
}

/** 单调毫秒（§3.1：ts 不依赖墙钟，避免 NTP 回拨导致事件时间倒流）。 */
function monoMs() {
  const hrtime = typeof process !== 'undefined' && process.hrtime
  if (hrtime && typeof hrtime.bigint === 'function') return Number(hrtime.bigint()) / 1e6
  return performance.now()
}

/** 结构化值清洗（仅 allowStructuredPayloads 的专用总线，如 avatar/cue 的纯动作数据使用）。
 *  禁止敏感键、原型污染键、非有限数字、超长字符串；深度/元素数量有界。绝不用于正文/工具结果。 */
function sanitizeStructuredValue(value, depth) {
  if (value === null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string') return value.length <= MAX_STRING ? value : undefined
  if (depth >= 6) return undefined
  if (Array.isArray(value)) {
    if (value.length > 512) return undefined
    const out = []
    for (const item of value) {
      const v = sanitizeStructuredValue(item, depth + 1)
      if (v === undefined) return undefined
      out.push(v)
    }
    return out
  }
  if (typeof value === 'object') {
    let keys
    try { keys = Object.keys(value) } catch { return undefined }
    if (keys.length > 80) return undefined
    const out = {}
    for (const key of keys) {
      const lower = String(key).toLowerCase()
      if (BLOCKED_PAYLOAD_KEYS.indexOf(lower) >= 0 || UNSAFE_KEYS.indexOf(lower) >= 0) return undefined
      const v = sanitizeStructuredValue(value[key], depth + 1)
      if (v === undefined) return undefined
      out[key] = v
    }
    return out
  }
  return undefined
}

/** payload 白名单清洗：返回清洗后的对象；非对象 / 序列化超过上限（默认 2KB）→ null（整体拒绝）。
 *  默认仍只接受扁平原始值；只有特殊总线显式传 allowStructured 才允许有界 JSON 动作数据。 */
export function sanitizePayload(payload, options) {
  const o = options || {}
  const allowStructured = o.allowStructured === true
  const maxBytes = Number.isFinite(Number(o.maxBytes)) && Number(o.maxBytes) > 0 ? Number(o.maxBytes) : MAX_PAYLOAD_BYTES
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null
  const out = {}
  for (const key of Object.keys(payload)) {
    const lower = key.toLowerCase()
    const v = payload[key]
    if (BLOCKED_PAYLOAD_KEYS.indexOf(lower) >= 0) {
      if (lower === 'result' && typeof v === 'string' && ADMISSION_RESULT_VALUES.indexOf(v) >= 0) out[key] = v
      continue
    }
    if (UNSAFE_KEYS.indexOf(lower) >= 0) continue
    if (typeof v === 'boolean') out[key] = v
    else if (typeof v === 'number') { if (Number.isFinite(v)) out[key] = v }
    else if (typeof v === 'string') { if (v.length <= MAX_STRING) out[key] = v }
    else if (allowStructured && v !== null && typeof v === 'object') {
      const sv = sanitizeStructuredValue(v, 0)
      if (sv !== undefined) out[key] = sv
    }
  }
  let json
  try { json = JSON.stringify(out) } catch { return null }
  if (byteLength(json) > maxBytes) return null
  return out
}

export function createEventBus(options) {
  const o = options || {}
  const capacity = Math.max(1, Math.floor(Number(o.capacity) || DEFAULT_CAPACITY))
  const allowStructured = o.allowStructuredPayloads === true
  const maxBytes = Number.isFinite(Number(o.maxPayloadBytes)) && Number(o.maxPayloadBytes) > 0 ? Number(o.maxPayloadBytes) : MAX_PAYLOAD_BYTES
  let seq = 0
  let ring = []
  let published = 0
  let dropped = 0
  const subscribers = new Set()

  /** 发布一条 LyEvent：补 v/seq/id/ts；payload 被拒或超限则整条丢弃并计数。返回入环事件或 null。 */
  function publish(fields) {
    const f = fields || {}
    const payload = sanitizePayload(f.payload, { allowStructured, maxBytes })
    if (!payload) { dropped += 1; return null }
    const lane = String(f.lane == null ? 'work' : f.lane)
    seq += 1
    const event = {
      v: 1,
      seq,
      id: lane + ':' + seq,
      ts: Math.round(monoMs()),
      session: String(f.session == null ? '' : f.session),
      lane,
      type: String(f.type == null ? '' : f.type),
      payload,
    }
    if (typeof f.turn === 'number' && Number.isFinite(f.turn)) event.turn = f.turn
    if (typeof f.step === 'number' && Number.isFinite(f.step)) event.step = f.step
    ring.push(event)
    if (ring.length > capacity) ring = ring.slice(ring.length - capacity)
    published += 1
    // 订阅者异常不能顶掉发布者与其他订阅者（SSE 断了不影响对话）。
    for (const fn of [...subscribers]) {
      try { fn(event) } catch { /* 丢给该订阅者自己的 close 收尾 */ }
    }
    return event
  }

  /** 订阅实时事件 → 返回取消函数（可重复调用）。 */
  function subscribe(fn) {
    if (typeof fn !== 'function') throw new TypeError('events.subscribe: fn 必须是函数')
    subscribers.add(fn)
    let active = true
    return function unsubscribe() {
      if (!active) return
      active = false
      subscribers.delete(fn)
    }
  }

  /** 续传：返回 { events, resync }；找不到 lastId（含空值/已被环形淘汰/从未存在）→ 环形全部并带 resync:true。 */
  function replayFrom(lastId) {
    const id = String(lastId == null ? '' : lastId)
    const idx = id ? ring.findIndex((e) => e.id === id) : -1
    if (idx < 0) return { events: ring.slice(), resync: true }
    return { events: ring.slice(idx + 1), resync: false }
  }

  /** 只用于健康与测试：发布/丢弃/当前订阅数。 */
  function counts() {
    return { published, dropped, subscribers: subscribers.size }
  }

  return { publish, subscribe, replayFrom, counts, capacity }
}

/** SSE 线格式：id/event/data 三段 + 空行；data 是完整 LyEvent 信封（含 session/lane/type/payload，单行 JSON）。
 *  M2-5：客户端按信封解析并据此做会话过滤；只发 payload 会丢失 session（M0-2 审查 L-4）。 */
export function encodeSse(event) {
  const e = event || {}
  const json = JSON.stringify(e)
  const data = String(json).replace(/\r?\n/g, '\\n')
  // 无 id 的事件（如 sys/resync）不写 id 行：否则 EventSource 会把合成 id 当游标，重连时再次全量重同步。
  const head = e.id == null || e.id === '' ? '' : 'id: ' + String(e.id) + '\n'
  return head + 'event: ' + String(e.type == null ? '' : e.type) + '\ndata: ' + data + '\n\n'
}

/** SSE 注释行（心跳/重同步提示）：` : <text>\n\n`；去掉文本里的换行防注入额外字段。 */
export function sseComment(text) {
  const safe = String(text == null ? '' : text).replace(/[\r\n]+/g, ' ')
  return ': ' + safe + '\n\n'
}

/**
 * SSE 连接工厂（M0-2 审查 M-2/M-3 修）：把路由逻辑从 index.js 抽出来，可被测试直接驱动。
 * 资源边界：连接数上限（超限 503）、单连接写缓冲上限（慢客户端丢帧并计数，不阻塞 publish）。
 * 清理：req/res 任一 close → 退订 + 清心跳 + 从 active 移除（幂等）。
 */
export function createSseHandler(options) {
  const o = options || {}
  const bus = o.bus
  if (!bus || typeof bus.subscribe !== 'function' || typeof bus.replayFrom !== 'function') {
    throw new TypeError('createSseHandler: 需要 { bus }')
  }
  const heartbeatMs = Math.max(1, Number(o.heartbeatMs) || 15000)
  const maxClients = Math.max(1, Number(o.maxClients) || MAX_CLIENTS)
  const maxBufferBytes = Math.max(1024, Number(o.maxBufferBytes) || MAX_BUFFER_BYTES)
  const active = new Set()
  let droppedWrites = 0

  function writeJson(res, code, obj) {
    const body = JSON.stringify(obj)
    if (typeof res.writeHead === 'function') res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
    res.end(body)
  }

  function handler(req, res) {
    if (!req || req.method !== 'GET') { writeJson(res, 405, { ok: false, error: 'method not allowed' }); return }
    if (active.size >= maxClients) { writeJson(res, 503, { ok: false, error: 'too many event streams' }); return }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    active.add(res)

    function write(chunk) {
      if (res.destroyed) return false
      const pending = typeof res.writableLength === 'number' ? res.writableLength : 0
      if (pending > maxBufferBytes) { droppedWrites += 1; return false }
      try { res.write(chunk); return true } catch { return false }
    }

    const lastId = String((req.headers && req.headers['last-event-id']) || '')
    if (lastId) {
      const backfill = bus.replayFrom(lastId)
      if (backfill.resync) {
        write(sseComment('resync'))
        // 显式重同步事件（注释行 EventSource 会丢弃，客户端拿不到）——不带 id，避免污染游标。
        write(encodeSse({ id: '', type: 'sys/resync', payload: { count: backfill.events.length } }))
      }
      for (const e of backfill.events) write(encodeSse(e))
    } else {
      write(sseComment('connected'))
    }

    const unsubscribe = bus.subscribe((e) => { write(encodeSse(e)) })
    const heartbeat = setInterval(() => { write(sseComment('heartbeat')) }, heartbeatMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
    let closed = false
    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
      active.delete(res)
    }
    if (typeof req.on === 'function') req.on('close', cleanup)
    if (typeof res.on === 'function') res.on('close', cleanup)
  }

  handler.stats = () => ({ active: active.size, droppedWrites })
  return handler
}

export { DEFAULT_CAPACITY, MAX_PAYLOAD_BYTES, MAX_STRING, BLOCKED_PAYLOAD_KEYS, MAX_CLIENTS, MAX_BUFFER_BYTES }
