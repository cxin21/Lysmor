/** Lysmor fish-brain bridge: endpoint discovery, auth injection, four endpoints (T-001..T-004).
 *  Design refs: INT-001 discovery protocol; P6 timeout contract; P7 seq cursor; P5 today-summary.
 */
import { parseHealth, compatible, LOCAL_PROTOCOL_VERSION, LOCAL_SCHEMA_VERSION } from './brain/protocol.js'
import { toLocalSql } from './outbox.js'

const FIRST_FRAME_TIMEOUT_MS = Number(process.env.FISH_BRIDGE_FIRST_FRAME_TIMEOUT || 30_000)
const IDLE_TIMEOUT_MS = Number(process.env.FISH_BRIDGE_IDLE_TIMEOUT || 15_000)
const TOTAL_TIMEOUT_MS = 60_000
const CONNECT_TIMEOUT_MS = 3_000
// 生图服务端预算最长 900s（runtime/fish_runtime/lifekernel/standalone_webchat.py /api/draw），
// 工具侧总超时给 920s 留余量；FISH_BRIDGE_DRAW_TIMEOUT 可覆盖。
const DRAW_TIMEOUT_MS = Number(process.env.FISH_BRIDGE_DRAW_TIMEOUT || 920_000)
// 截图端点实测 ~3.0s（/api/screen 会现场抓屏），用 CONNECT_TIMEOUT_MS=3s 会刚好超时
// → 探针稳定红、用户点「看一眼」永远失败。单给截图放宽到 15s。
const SCREEN_TIMEOUT_MS = 15_000
// 8005 lifeviz 可视化取数超时（只读，快速失败如实报错）。
const VIZ_TIMEOUT_MS = Number(process.env.LYSMOR_VIZ_TIMEOUT || 4000)
// R4：DSH 原生会话每步注入的两个只读片段必须快，超时即降级为如实说明。
const FRAGMENT_TIMEOUT_MS = Number(process.env.LYSMOR_FRAGMENT_TIMEOUT || 2500)

/** INT-001 endpoint discovery: env -> config ports -> supervisor -> probe candidates. */
export async function discoverEndpoint(log = () => {}, opts = {}) {
  // 1) env
  // G7：插件配置里的「鱼脑端口」必须参与发现，且排第一——以前只用于面板取数，改了端口后发现仍打旧端口。
  const envPort = process.env.FISH_STANDALONE_PORT || process.env.LYSMOR_FISH_PORT
  const candidates = []
  // env 是显式覆盖，永远排第一（否则测试/部署指定端口会被配置端口盖掉）
  if (envPort) candidates.push(Number(envPort))
  const pref = Number(opts && opts.preferredPort)
  if (Number.isFinite(pref) && pref > 0 && pref < 65536) candidates.push(pref)
  // 2) config.json ports.chat (Lysmor install root candidates)
  try {
    const fs = await import('node:fs/promises')
    const os = await import('node:os')
    const path = await import('node:path')
    const roots = [
      path.join(process.env.LYSMOR_ROOT || '', 'config.json'),
      path.join(os.homedir(), 'Lysmor', 'config.json'),
      'D:/DSH-PLUGIN/Lysmor/config.json',
    ].filter(p => p && !p.startsWith('config.json'))
    for (const p of roots) {
      try {
        const cfg = JSON.parse(await fs.readFile(p, 'utf8'))
        const port = cfg?.ports?.chat
        if (port && !candidates.includes(Number(port))) candidates.push(Number(port))
      } catch {}
    }
  } catch {}
  // 3) supervisor 8898 /services (best effort; never blocks discovery)
  try {
    const r = await fetch('http://127.0.0.1:8898/services', { signal: AbortSignal.timeout(1500) })
    if (r.ok) {
      const body = await r.json().catch(() => null)
      const list = Array.isArray(body?.services) ? body.services : []
      for (const s of list) {
        const port = Number(s?.port)
        if (port && !candidates.includes(port)) candidates.push(port)
      }
    }
  } catch {}
  // 4) default candidates + probe mode=standalone（FISH_BRIDGE_NO_DEFAULT_CANDIDATES=1 可收紧发现面，供负例测试与显式部署）
  if (process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES !== '1') {
    for (const p of [8001, 8788, 8791, 8899]) if (!candidates.includes(p)) candidates.push(p)
  }
  for (const port of candidates) {
    const base = `http://127.0.0.1:${port}`
    try {
      const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
      if (!r.ok) continue
      const body = await r.json().catch(() => null)
      if (body?.mode === 'standalone') {
        log(`discovered fish brain at ${base}`)
        return base
      }
    } catch {}
  }
  const err = new Error('endpoint discovery failed: no candidate responded with mode=standalone')
  // 冷启动鱼脑未启动/端口不可达属于 refused（§5.8-3：0.5/1/2/4s 退避），不要落成 timeout。
  err.code = 'E_REFUSED'
  err.class = 'refused'
  err.errorClass = 'refused'
  throw err
}

/** Auth per INT-001/BR-130: Authorization Bearer -> X-Fish-Token -> ?token=. */
function authHeaders(token) {
  return token ? { Authorization: 'Bearer ' + token } : {}
}

/** 帧归一化：鱼脑的 error/图片/文本帧不一定带 frame 字段（实测 /api/send 出错时只返回 {"error":"..."}），
 *  若不归一会被上层当成「无文本帧」静默吞成「(空回复)」——把错误变成空回复是欺骗性呈现，必须显式转成 error 帧。 */
function normalizeFrame(o) {
  if (!o || typeof o !== 'object') return o
  if (o.frame) return o
  if (o.error || o.err) return Object.assign({}, o, { frame: 'error' })
  // 鱼脑实际协议：文本增量是 {"t": "..."}，结束帧是 {"done": true, "text": "..."}，
  // 贴图 {"img": ...}，语音 {"voice": ...}。也兼容显式 frame / text 字段的桥。
  if (typeof o.t === 'string') return Object.assign({}, o, { frame: 't', text: o.t })
  if (o.done === true) return Object.assign({}, o, { frame: 'done' })
  if (typeof o.text === 'string') return Object.assign({}, o, { frame: 't' })
  if (o.image_b64 || o.img || o.image) return Object.assign({}, o, { frame: 'img' })
  if (o.audio_b64 || o.voice) return Object.assign({}, o, { frame: 'voice' })
  return o
}
/** T-002 health + proactive-status -> tri-state light. */
export async function healthCheck(base, token) {
  const h = await fetch(base + '/api/health', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!h.ok) throw new Error('health http ' + h.status)
  const hb = await h.json()
  if (hb?.mode !== 'standalone') throw new Error('mode mismatch: ' + hb?.mode)
  let proactive = null
  try {
    const p = await fetch(base + '/api/proactive-status', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
    if (p.ok) proactive = await p.json()
  } catch {}
  const live = proactive?.live === true
  const disabled = proactive?.proactive_disabled === true
  // T-002/QA-015 三态契约：绿=栈活且主动性活；黄=栈活但主动性死（disabled / 状态不可读 / 心跳超时）；红由调用方在探测异常时渲染
  const state = live && !disabled ? 'green' : 'yellow'
  const health = parseHealth(hb)
  return { bridge: 'up', mode: hb.mode, proactive, triState: state,
    protocolVersion: health.protocolVersion, schemaVersion: health.schemaVersion }
}

/** M4-3 §5.8 协议握手：读 /api/health 的 {protocolVersion, schemaVersion} 与本地比对。
 *  不匹配 → {compatible:false, reason:'version', remote}（对话继续，写路径进 held）。
 *  可注入 fetch（opts.fetch）与 local 版本，便于测试。 */
export async function handshake(base, token, opts = {}) {
  const local = opts.local || { protocolVersion: LOCAL_PROTOCOL_VERSION, schemaVersion: LOCAL_SCHEMA_VERSION }
  const fetchImpl = typeof opts.fetch === 'function' ? opts.fetch : fetch
  const timeoutMs = opts.timeoutMs == null ? CONNECT_TIMEOUT_MS : Number(opts.timeoutMs)
  let r
  try {
    r = await fetchImpl(base + '/api/health', { headers: authHeaders(token), signal: AbortSignal.timeout(timeoutMs) })
  } catch (e) {
    const timedOut = e && (e.name === 'TimeoutError' || e.name === 'AbortError' || /timeout|timed out/i.test(String(e.message || '')))
    return { compatible: false, reason: timedOut ? 'timeout' : 'unreachable', remote: null, local, error: String((e && e.message) || e) }
  }
  if (!r || !r.ok) return { compatible: false, reason: 'http', status: r && r.status, remote: null, local }
  let hb = null
  try { hb = await r.json() } catch { return { compatible: false, reason: 'bad-json', remote: null, local } }
  const remote = parseHealth(hb)
  if (!remote.ok) return { compatible: false, reason: 'health', remote, local }
  if (!compatible(local, remote)) return { compatible: false, reason: 'version', remote, local }
  return { compatible: true, reason: null, remote, local }
}

/** T-003 push since cursor. */
export async function pushSince(base, token, since) {
  const qs = (since === undefined || since === null) ? '' : '?since=' + encodeURIComponent(since)
  const r = await fetch(base + '/api/push' + qs, { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('push http ' + r.status)
  return r.json()
}

/** T-004 doodles. */
export async function latestDoodle(base, token) {
  const r = await fetch(base + '/api/doodles', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('doodles http ' + r.status)
  return r.json()
}

/** T-005 today summary (S-001 snapshot data channel, P5 verdict). */
export async function todaySummary(base, token) {
  const r = await fetch(base + '/api/today-summary', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('today-summary http ' + r.status)
  return r.json()
}

/** T-006 screen note（她「看一眼」屏幕写下的笔记，GET /api/screen；非实时截屏）。 */
export async function screenNote(base, token) {
  const r = await fetch(base + '/api/screen', { headers: authHeaders(token), signal: AbortSignal.timeout(SCREEN_TIMEOUT_MS) })
  if (!r.ok) throw new Error('screen http ' + r.status)
  return r.json()
}

/** T-007 proactive status（主动性循环状态，GET /api/proactive-status）。 */
export async function proactiveStatus(base, token) {
  const r = await fetch(base + '/api/proactive-status', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('proactive-status http ' + r.status)
  return r.json()
}

/** T-008 system alert（生命健康警报，GET /api/system-alert；无警报时 {active:false,status:"ok"}）。 */
export async function systemAlert(base, token) {
  const r = await fetch(base + '/api/system-alert', { headers: authHeaders(token), signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('system-alert http ' + r.status)
  return r.json()
}

/** T-009 draw（生图，POST /api/draw，body {idea,title}；服务端预算最长 900s，生图后端未装时如实报错）。 */
export async function drawArt(base, token, idea, title) {
  const r = await fetch(base + '/api/draw', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify({ idea: String(idea || ''), title: String(title || '') }),
    signal: AbortSignal.timeout(DRAW_TIMEOUT_MS),
  })
  if (!r.ok) {
    let detail = ''
    try { detail = String((await r.text()) || '').slice(0, 300) } catch {}
    throw new Error('draw http ' + r.status + (detail ? ': ' + detail : ''))
  }
  return r.json()
}


/** R4: 渲染她此刻的提示词片段（只读，不调 LLM）。text 用于危机词接住。 */
export async function promptFragment(base, token, text) {
  const qs = text ? '?text=' + encodeURIComponent(String(text).slice(0, 500)) : ''
  const r = await fetch(base + '/api/prompt-fragment' + qs, { headers: authHeaders(token), signal: AbortSignal.timeout(FRAGMENT_TIMEOUT_MS) })
  if (!r.ok) throw new Error('prompt-fragment http ' + r.status)
  return r.json()
}

/** R4: 按当前这句话召回相关记忆（只读；expand=false 走确定性召回，不调 LLM）。 */
export async function recallMemories(base, token, text, limit, expand) {
  const r = await fetch(base + '/api/recall', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...authHeaders(token) },
    body: JSON.stringify({ text: String(text || '').slice(0, 500), limit: Number(limit) || 3, expand: !!expand }),
    signal: AbortSignal.timeout(FRAGMENT_TIMEOUT_MS),
  })
  if (!r.ok) throw new Error('recall http ' + r.status)
  return r.json()
}

/** R4: 写回一轮 DSH 原生会话（鱼脑落独立 NDJSON + kernel 事件队列，不写 standalone_chat.db）。 */
export async function postTurn(base, token, rec) {
  const key = rec.idempotencyKey || rec.turn_id || undefined
  // S-31：outbox/held 里的 created_at 是 ISO UTC；发给鱼脑的 /api/turn 必须转成
  // 本地 YYYY-MM-DD HH:MM:SS（鱼脑 documents.created_at 口径，memory_writer 再算
  // metadata.create_time epoch 秒），禁止把 ISO 原样写入。
  const createdAt = rec.created_at ? toLocalSql(rec.created_at) : undefined
  const body = JSON.stringify({
    user: String(rec.user || '').slice(0, 2000),
    assistant: String(rec.assistant || '').slice(0, 4000),
    turn_id: rec.turn_id || key || undefined,
    idempotencyKey: key,
    session: rec.sid || undefined,
    turn: Number.isFinite(rec.turn) ? rec.turn : undefined,
    mode: rec.mode || 'normal',
    source: rec.source || 'text',
    created_at: createdAt === null ? undefined : createdAt,
    assistant_played_ms: rec.assistant_played_ms == null ? null : rec.assistant_played_ms,
  })
  const headers = { 'content-type': 'application/json', ...authHeaders(token) }
  if (key) headers['idempotency-key'] = String(key)
  const r = await fetch(base + '/api/turn', {
    method: 'POST',
    headers,
    body,
    signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS),
  })
  return { ok: r.ok, status: r.status }
}

export async function recordTurn(base, token, user, assistant) {
  const res = await postTurn(base, token, { user, assistant })
  if (!res.ok) throw new Error('turn http ' + res.status)
  return { ok: true, status: res.status }
}

/** T-001 send: stream NDJSON with 3-stage timeout (P6 contract), returns an async iterable of decoded frames. */
export async function sendStreaming(base, token, payload) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('total_timeout')), TOTAL_TIMEOUT_MS)
  let response
  try {
    response = await fetch(base + '/api/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeaders(token) },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
  } catch (e) {
    clearTimeout(timer)
    throw new Error('connect_timeout: ' + (e?.message || e))
  }
  if (!response.ok || !response.body) {
    clearTimeout(timer)
    throw new Error('send http ' + response.status)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let firstFrame = true
  let lastActivity = Date.now()
  async function* frames() {
    // 丢帧修复（2026-12-15，已知缺陷 #1）：pending read 必须是跨迭代持久的同一个 Promise。
    // 旧实现每轮新建 reader.read() 与 500ms tick race，tick 赢后 continue 把仍在途的旧 read
    // 抛弃——下一轮重新 read() 会向流排队第二个读请求，先到的 chunk 填进已无人消费的旧
    // Promise 里被静默丢弃（症状：经桥只剩尾部文本，如只剩「叫啥吗」）。
    // 现契约：任何时刻在途 read 至多一个；tick 后复用同一 pendingRead；消费到 chunk 才发起下一次 read。
    let pendingRead = reader.read()
    try {
      let iterN = 0
      while (true) {
        const now = Date.now()
        const budgetMs = firstFrame ? FIRST_FRAME_TIMEOUT_MS : IDLE_TIMEOUT_MS
        iterN++
        if (process.env.FISH_BRIDGE_DEBUG) console.error('[bridge-debug] iter=' + iterN + ' elapsed=' + (now - lastActivity) + ' budget=' + budgetMs + ' firstFrame=' + firstFrame)
        if (now - lastActivity > budgetMs) {
          if (process.env.FISH_BRIDGE_DEBUG) console.error('[bridge-debug] TIMEOUT THROW at iter=' + iterN)
          throw new Error(firstFrame ? 'first_frame_timeout' : 'ndjson_idle_timeout')
        }
        const tick = new Promise(res => setTimeout(() => res('tick'), Math.min(500, budgetMs - (now - lastActivity))))
        const raced = await Promise.race([pendingRead.then(v => ({ read: v })), tick])
        if (process.env.FISH_BRIDGE_DEBUG) console.error('[bridge-debug] iter=' + iterN + ' race won by ' + (raced === 'tick' ? 'tick' : 'chunk done=' + raced?.read?.done))
        if (raced === 'tick') continue // 复用同一个 pendingRead，绝不抛弃（丢帧根因即在此）
        lastActivity = Date.now()
        firstFrame = false
        const { done, value } = raced.read
        if (done) break
        pendingRead = reader.read() // 消费完本次 chunk 才允许下一次 read
        buf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          try { yield normalizeFrame(JSON.parse(line)) } catch { yield { frame: 'raw', line } }
        }
      }
      if (buf.trim()) {
        try { yield normalizeFrame(JSON.parse(buf)) } catch { yield { frame: 'raw', line: buf } }
      }
    } finally {
      clearTimeout(timer)
      try { await reader.cancel() } catch {}
    }
  }
  return frames()
}
