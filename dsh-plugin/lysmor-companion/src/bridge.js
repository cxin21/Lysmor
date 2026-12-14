/** Lysmor fish-brain bridge: endpoint discovery, auth injection, four endpoints (T-001..T-004).
 *  Design refs: INT-001 discovery protocol; P6 timeout contract; P7 seq cursor; P5 today-summary.
 */
const FIRST_FRAME_TIMEOUT_MS = Number(process.env.FISH_BRIDGE_FIRST_FRAME_TIMEOUT || 30_000)
const IDLE_TIMEOUT_MS = Number(process.env.FISH_BRIDGE_IDLE_TIMEOUT || 15_000)
const TOTAL_TIMEOUT_MS = 60_000
const CONNECT_TIMEOUT_MS = 3_000

/** INT-001 endpoint discovery: env -> config ports -> supervisor -> probe candidates. */
export async function discoverEndpoint(log = () => {}) {
  // 1) env
  const envPort = process.env.FISH_STANDALONE_PORT || process.env.LYSMOR_FISH_PORT
  const candidates = []
  if (envPort) candidates.push(Number(envPort))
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
  throw new Error('endpoint discovery failed: no candidate responded with mode=standalone')
}

/** Auth per INT-001/BR-130: Authorization Bearer -> X-Fish-Token -> ?token=. */
function authHeaders(token) {
  return token ? { Authorization: 'Bearer ' + token } : {}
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
  return { bridge: 'up', mode: hb.mode, proactive, triState: state }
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
        const chunkPromise = reader.read()
        const t = new Promise(res => setTimeout(() => res('tick'), Math.min(500, budgetMs - (now - lastActivity))))
        const chunk = await Promise.race([chunkPromise, t])
        if (process.env.FISH_BRIDGE_DEBUG) console.error('[bridge-debug] iter=' + iterN + ' race won by ' + (chunk === 'tick' ? 'tick' : 'chunk done=' + chunk?.done))
        if (chunk === 'tick') continue
        lastActivity = Date.now()
        firstFrame = false
        const { done, value } = chunk
        if (done) break
        buf += decoder.decode(value, { stream: true })
        let idx
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          try { yield JSON.parse(line) } catch { yield { frame: 'raw', line } }
        }
      }
      if (buf.trim()) {
        try { yield JSON.parse(buf) } catch { yield { frame: 'raw', line: buf } }
      }
    } finally {
      clearTimeout(timer)
      try { await reader.cancel() } catch {}
    }
  }
  return frames()
}

// —— 诊断导出：供探针与宿主侧排障读取实际生效的超时常量（毫秒）——
export const _probe = {
  CONNECT_TIMEOUT_MS: CONNECT_TIMEOUT_MS,
  FIRST_FRAME_TIMEOUT_MS: FIRST_FRAME_TIMEOUT_MS,
  IDLE_TIMEOUT_MS: IDLE_TIMEOUT_MS,
  TOTAL_TIMEOUT_MS: TOTAL_TIMEOUT_MS,
}
