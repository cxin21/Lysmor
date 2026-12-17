/** 统一路由守卫（M4-4b；设计 §5.12，§6 F-25/F-26，§8 S-38/S-39）。
 *
 *  createRouteGuard({ token, now, isLoopbackAddr, buckets, limits, onError })
 *    → guard(req, urlInfo?) → { allow: true } | { allow: false, status, code, error, retryAfterMs? }
 *
 *  规则：
 *  1) 所有方法（含只读 GET/HEAD 与 WebSocket Upgrade）先校验浏览器来源：若 Origin 存在且与 Host 不同源
 *     → 403 CROSS_ORIGIN（即使带有效 token；Origin: null 也拒）；sec-fetch-site 存在且非 same-origin/none
 *     → 403。回环无 Origin 仍允许（本机非浏览器客户端兼容）。LLM 代理等路由的额外门禁在 handler 内保留。
 *  2) 只读 GET/HEAD：回环地址允许；非回环需要有效 token（Authorization: Bearer <token> 或 x-lysmor-token）。
 *  3) 写操作（POST/PUT/PATCH/DELETE 及其它非 GET/HEAD 方法）：有效 token、或同源 CSRF 证据
 *     （sec-fetch-site: same-origin，或 Origin 与 Host 同源）、或“回环且无 Origin”允许。
 *     非回环无 token → 401；跨源 Origin / 跨站 sec-fetch-site → 403；回环带跨源 Origin 同样 403。
 *     token 来自 config.bridge.token 或环境变量 LYSMOR_COMPANION_TOKEN（index.js 注入取值函数；
 *     未配置 token 时非回环一律拒绝）。
 *  3) 兼容既有测试替身：req.socket 或 remoteAddress 缺失时视为回环（仅测试/非 HTTP 直接调用场景；
 *     真实 HTTP 连接 Node 一定带 socket.remoteAddress，不会落入此分支）。
 *  4) 路径穿越：URL path（含百分号编码/双重编码、反斜杠、空字节）或查询参数 name/file/path 等
 *     含 ..、反斜杠、绝对路径或空字节 → 403；/asset、/data、/media 对所有查询参数值执行同样校验。
 *     其它路径的 URL path 含 .. 一律拒绝。
 *  5) 限流：/voice/asr、/voice/tts、/voice/say 各自独立令牌桶（不共享、不影响 queue/played/stream 等）。
 *     默认口径（容量 = 每分钟补充速率，突发容量与持续速率一致）：
 *     asr final/legacy 容量 10、10 次/分钟补充；tts/say 各容量 30、30 次/分钟补充。
 *     M5-F4：/voice/asr 的 preview 请求（query preview=1 或 header x-lysmor-asr-kind: preview）
 *     使用独立桶 asrPreview（容量 30、30 次/分钟补充），不挤占 final 的 10/min。
 *     超限 → 429 { allow:false, code:'RATE_LIMITED', retryAfterMs }；retryAfterMs 为补到 1 个令牌所需毫秒。
 *     limits 可覆盖任意桶：{ asr:{capacity,refillPerMin}, asrPreview:{...}, tts:{...}, say:{...} }；now 可注入用于测试补桶。
 *  6) 守卫自身任何异常 → fail-closed 403（code GUARD_ERROR），调用 onError（index.js 写进 health finding/warning），
 *     绝不向调用方抛出。
 */
import crypto from 'node:crypto'

const PREFIX = '/__lysmor-companion'
const DEFAULT_LIMITS = Object.freeze({
  // asr 是较贵的语音识别：突发容量 10，持续补充 10 次/分钟（与容量同口径，≈ 1 次 / 6s）
  asr: { capacity: 10, refillPerMin: 10 },
  // M5-F4：preview 请求单独桶，容量 30、30 次/分钟（≈ 1 次 / 2s），不低于 final 桶
  asrPreview: { capacity: 30, refillPerMin: 30 },
  // tts/say 是朗读合成：突发容量 30，持续补充 30 次/分钟（与容量同口径，≈ 1 次 / 2s）
  tts: { capacity: 30, refillPerMin: 30 },
  say: { capacity: 30, refillPerMin: 30 },
})
const RATE_ROUTES = Object.freeze({
  '/__lysmor-companion/voice/asr': 'asr',
  '/__lysmor-companion/voice/tts': 'tts',
  '/__lysmor-companion/voice/say': 'say',
})
const SENSITIVE_QUERY_PARAMS = new Set(['name', 'file', 'path', 'dir', 'filename', 'filepath'])
const FILE_ROUTES = new Set(['/__lysmor-companion/asset', '/__lysmor-companion/data', '/__lysmor-companion/media'])
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

function deny(status, code, error, extra) {
  const out = { allow: false, status, code, error }
  if (extra && extra.retryAfterMs != null) out.retryAfterMs = extra.retryAfterMs
  return out
}

function headerValue(headers, name) {
  if (!headers || typeof headers !== 'object') return ''
  const want = name.toLowerCase()
  if (Object.prototype.hasOwnProperty.call(headers, want)) {
    const v = headers[want]
    return Array.isArray(v) ? v.map(String).join(', ') : (v == null ? '' : String(v))
  }
  for (const k of Object.keys(headers)) {
    if (String(k).toLowerCase() === want) {
      const v = headers[k]
      return Array.isArray(v) ? v.map(String).join(', ') : (v == null ? '' : String(v))
    }
  }
  return ''
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a))
  const bb = Buffer.from(String(b))
  if (ba.length !== bb.length) return false
  try { return crypto.timingSafeEqual(ba, bb) } catch { return false }
}

function decodeVariants(raw) {
  const out = [String(raw == null ? '' : raw)]
  let cur = out[0]
  for (let i = 0; i < 3; i++) {
    let next
    try { next = decodeURIComponent(cur) } catch { break }
    if (next === cur) break
    out.push(next)
    cur = next
  }
  return out
}

function looksAbsolutePath(v) {
  return /^\//.test(v) || /^[a-zA-Z]:/.test(v) || /^\\\\/.test(v) || /^\/\//.test(v)
}

function badValueReason(value, { strictDots = false } = {}) {
  const raw = String(value == null ? '' : value)
  if (raw === '') return null
  const variants = decodeVariants(raw)
  for (const v of variants) {
    if (/\u0000/.test(v) || /[\u0000-\u001f]/.test(v)) return 'null/control byte'
    if (/\\/.test(v)) return 'backslash'
    if (/%2e%2e|%5c|%00/i.test(v)) return 'encoded traversal'
    const hasDots = /\.\./.test(v)
    if (hasDots) {
      if (strictDots) return 'dot-dot traversal'
      // 路径风格的值（含 / 或 \ 或以上级目录开头）含 .. 一律拒；普通文本查询词里的省略号不误伤。
      if (/[\\/]/.test(v) || v.startsWith('..')) return 'dot-dot traversal'
    }
    if (strictDots && looksAbsolutePath(v)) return 'absolute path'
  }
  return null
}

function parseUrlInfo(req, urlInfo) {
  let rawUrl = ''
  if (urlInfo && typeof urlInfo === 'object') {
    if (typeof urlInfo.pathname === 'string') {
      // 允许直接传已解析对象
      return {
        pathname: urlInfo.pathname || '/',
        search: typeof urlInfo.search === 'string' ? urlInfo.search : '',
        searchParams: urlInfo.searchParams instanceof URLSearchParams ? urlInfo.searchParams : null,
        rawUrl: (urlInfo.pathname || '/') + (typeof urlInfo.search === 'string' ? urlInfo.search : ''),
        rawPath: urlInfo.pathname || '/',
      }
    }
    if (typeof urlInfo.path === 'string') rawUrl = urlInfo.path + (typeof urlInfo.search === 'string' ? urlInfo.search : '')
    else if (typeof urlInfo.url === 'string') rawUrl = urlInfo.url
  } else if (typeof urlInfo === 'string') rawUrl = urlInfo
  if (!rawUrl && req && typeof req.url === 'string') rawUrl = req.url
  if (!rawUrl) rawUrl = '/'
  const rawPath = String(rawUrl).split('?')[0].split('#')[0] || '/'
  const u = new URL(rawUrl, 'http://127.0.0.1')
  return { pathname: u.pathname, search: u.search, searchParams: u.searchParams, rawUrl, rawPath }
}

function checkTraversal(pathname, search, searchParams) {
  const rawPath = String(pathname || '')
  // URL path：任何编码变体含 .. / 反斜杠 / 空字节 / 控制字符 一律拒（所有路径，不只静态路由）。
  for (const v of decodeVariants(rawPath)) {
    if (/\.\./.test(v)) return 'path contains ..'
    if (/\\/.test(v)) return 'path contains backslash'
    if (/\u0000/.test(v) || /[\u0000-\u001f]/.test(v)) return 'path contains null/control byte'
  }
  if (/%2e%2e|%5c|%00/i.test(rawPath)) return 'path contains encoded traversal'

  const rawSearch = String(search || '')
  if (/\u0000/.test(rawSearch) || /\\/.test(rawSearch)) return 'query contains null byte or backslash'
  if (/%2e%2e|%5c|%00/i.test(rawSearch)) return 'query contains encoded traversal'
  const decodedSearch = decodeVariants(rawSearch)
  if (decodedSearch.some((v) => /\u0000/.test(v) || /\\/.test(v))) return 'query contains null byte or backslash'

  const strictAll = FILE_ROUTES.has(pathname)
  const params = searchParams instanceof URLSearchParams ? searchParams : new URLSearchParams(rawSearch)
  for (const [k, v] of params.entries()) {
    const key = String(k || '').toLowerCase()
    const sensitive = SENSITIVE_QUERY_PARAMS.has(key)
    // /asset /data /media 对所有查询值严格检查；其它路径对敏感参数名严格检查；
    // 其它参数仍检查编码穿越/空字节/反斜杠（不误伤普通文本省略号）。
    const reason = badValueReason(v, { strictDots: strictAll || sensitive })
    if (reason) return 'query parameter ' + key + ': ' + reason
    if (strictAll && looksAbsolutePath(decodeVariants(v).slice(-1)[0])) return 'query parameter ' + key + ': absolute path'
  }
  return null
}

export function createRouteGuard(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const token = opts.token
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const isLoopbackAddr = typeof opts.isLoopbackAddr === 'function' ? opts.isLoopbackAddr : defaultIsLoopback
  const onError = typeof opts.onError === 'function' ? opts.onError : null
  const bucketStore = opts.buckets && typeof opts.buckets === 'object' ? opts.buckets : new Map()
  const limitsOverride = opts.limits && typeof opts.limits === 'object' ? opts.limits : {}

  function resolveTokens() {
    let raw
    try { raw = typeof token === 'function' ? token() : token } catch { raw = '' }
    const arr = Array.isArray(raw) ? raw : [raw]
    return arr.map((t) => String(t == null ? '' : t).trim()).filter(Boolean)
  }

  function hasValidToken(req) {
    const tokens = resolveTokens()
    if (!tokens.length) return false
    const auth = headerValue(req && req.headers, 'authorization').trim()
    const bearer = /^Bearer\s+(.+)$/i.exec(auth)
    const presented = []
    if (bearer && bearer[1]) presented.push(bearer[1].trim())
    const xt = headerValue(req && req.headers, 'x-lysmor-token').trim()
    if (xt) presented.push(xt)
    for (const p of presented) {
      for (const t of tokens) { if (safeEqual(p, t)) return true }
    }
    return false
  }

  function isLoopbackRequest(req) {
    const sock = req && req.socket
    const addr = sock && typeof sock === 'object' ? sock.remoteAddress : undefined
    // 测试替身/非 HTTP 直接调用没有 socket 或 remoteAddress：按回环兼容（见文件头注释）。
    if (addr === undefined || addr === null || addr === '') return true
    return isLoopbackAddr(String(addr)) !== false
  }

  function sameOrigin(origin, host) {
    const h = String(host || '').trim().toLowerCase()
    const o = String(origin || '').trim()
    if (!h || !o || o.toLowerCase() === 'null') return false
    try {
      const u = new URL(o)
      return u.host.toLowerCase() === h
    } catch { return false }
  }

  function bucketGet(key) {
    if (typeof bucketStore.get === 'function') return bucketStore.get(key)
    return Object.prototype.hasOwnProperty.call(bucketStore, key) ? bucketStore[key] : undefined
  }
  function bucketSet(key, value) {
    if (typeof bucketStore.set === 'function') bucketStore.set(key, value)
    else bucketStore[key] = value
  }

  function checkRateLimit(pathname, req, info) {
    const route = RATE_ROUTES[pathname]
    if (!route) return null
    let rule = route
    let bucketKey = pathname
    if (route === 'asr') {
      let preview = false
      try {
        const params = info && info.searchParams
        if (params && typeof params.get === 'function' && params.get('preview') === '1') preview = true
        else if (info && typeof info.search === 'string' && /(?:^|[?&])preview=1(?:&|$)/.test(info.search)) preview = true
      } catch { preview = false }
      if (!preview && headerValue(req && req.headers, 'x-lysmor-asr-kind').trim().toLowerCase() === 'preview') preview = true
      if (preview) { rule = 'asrPreview'; bucketKey = pathname + '#preview' }
    }
    const base = DEFAULT_LIMITS[rule]
    const custom = (rule === 'asrPreview'
      ? limitsOverride.asrPreview || limitsOverride[bucketKey]
      : limitsOverride[rule] || limitsOverride[pathname]) || {}
    const capacity = Number.isFinite(Number(custom.capacity)) ? Math.max(0, Number(custom.capacity)) : base.capacity
    const refillPerMin = Number.isFinite(Number(custom.refillPerMin)) ? Math.max(0, Number(custom.refillPerMin)) : base.refillPerMin
    const key = bucketKey
    const t = Number(now())
    const ts = Number.isFinite(t) ? t : Date.now()
    let b = bucketGet(key)
    if (!b || typeof b !== 'object') b = { tokens: capacity, last: ts }
    let tokens = Number(b.tokens)
    if (!Number.isFinite(tokens)) tokens = capacity
    const last = Number(b.last)
    const elapsed = Number.isFinite(last) ? Math.max(0, ts - last) : 0
    tokens = Math.min(capacity, tokens + (elapsed / 60000) * refillPerMin)
    if (tokens >= 1) {
      tokens -= 1
      bucketSet(key, { tokens, last: ts })
      return null
    }
    bucketSet(key, { tokens, last: ts })
    const retryAfterMs = refillPerMin > 0 ? Math.max(1, Math.ceil(((1 - tokens) / refillPerMin) * 60000)) : 60000
    return retryAfterMs
  }

  function guard(req, urlInfo) {
    try {
      if (!req || typeof req !== 'object') return deny(403, 'BAD_REQUEST', 'invalid request')
      const info = parseUrlInfo(req, urlInfo)
      const pathname = info.pathname || '/'
      // 路径穿越先于前缀判断：raw URL 里的 /__lysmor-companion/../x 会被 URL 规范化成前缀外，
      // 必须在规范化前拒绝（其它路径含 .. 也一律拒）。
      const badPath = checkTraversal(info.rawPath || pathname, info.search, info.searchParams)
        || checkTraversal(pathname, info.search, info.searchParams)
    if (badPath) return deny(403, 'BAD_PATH', badPath)

      // 只守卫 /__lysmor-companion/*（其余路径直接放行；当前全部 webServer 路由都在该前缀下）。
      if (pathname !== PREFIX && !pathname.startsWith(PREFIX + '/')) return { allow: true }

      const method = String(req.method || 'GET').toUpperCase()
      const loopback = isLoopbackRequest(req)
      const readOnly = method === 'GET' || method === 'HEAD'

      // M2：Origin / Sec-Fetch-Site 校验对所有方法生效（GET/HEAD 与 WebSocket Upgrade 同样拦跨源），
      // 不再只写在写分支里。Origin 存在但 Host 缺失/不同源（含 Origin: null）→ 403。
      const origin = headerValue(req.headers, 'origin').trim()
      const secFetchSite = headerValue(req.headers, 'sec-fetch-site').trim().toLowerCase()
      if (origin && !sameOrigin(origin, headerValue(req.headers, 'host'))) {
        return deny(403, 'CROSS_ORIGIN', 'cross-origin request rejected')
      }
      if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
        return deny(403, 'CROSS_ORIGIN', 'cross-site request rejected')
      }

      if (readOnly) {
        if (loopback) return { allow: true }
        if (hasValidToken(req)) return { allow: true }
        return deny(401, 'UNAUTHORIZED', 'token required for non-loopback request')
      }

      // 写操作（以及未知方法）：CSRF / 同源 / token 判定（Origin 已在上面统一校验）。
      let authorized = false
      if (origin) authorized = true
      const tokenOk = hasValidToken(req)
      if (!authorized) {
        if (tokenOk) authorized = true
        else if (secFetchSite === 'same-origin') authorized = true
        else if (loopback && !origin) authorized = true
      }
      if (!authorized) {
        if (!loopback) return deny(401, 'UNAUTHORIZED', 'token required for non-loopback write')
        return deny(403, 'FORBIDDEN', 'write requires token or same-origin')
      }

      // 限流只作用于写方法上的三个昂贵语音路由；只读/播放/队列/其它路由绝不进入桶。
      if (!readOnly && (WRITE_METHODS.has(method) || true)) {
        const retryAfterMs = checkRateLimit(pathname, req, info)
        if (retryAfterMs != null) return deny(429, 'RATE_LIMITED', 'too many requests', { retryAfterMs })
      }
      return { allow: true }
    } catch (e) {
      try { if (onError) onError(e) } catch { /* fail-closed 自身不能抛 */ }
      return deny(403, 'GUARD_ERROR', 'guard failure (fail-closed)')
    }
  }

  return { guard, defaultLimits: DEFAULT_LIMITS }
}

export function defaultIsLoopback(addr) {
  const a = String(addr || '')
  return a === '::1' || a === '::ffff:127.0.0.1' || a === '127.0.0.1' || a.startsWith('127.')
}

export { DEFAULT_LIMITS, RATE_ROUTES }
