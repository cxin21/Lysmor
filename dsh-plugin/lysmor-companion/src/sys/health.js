/** 健康自检（M4-4b；设计 §5.11、§6 F-24/F-25、§8 S-36/S-37）。纯逻辑 + 可注入探针。
 *
 *  四态规则（status 汇总）：
 *  - ok：所有探针都 ok（没有失败、没有 skipped、没有无法判定）。空探针列表视为 unknown（不能冒充 ok）。
 *  - degraded：非关键面失败（voice/presence），或存在 skipped 探针（voice 未启用/缺 Key、
 *    presence 模型未安装等），或协议版本不匹配（bridge 探针返回 code=version）。
 *  - failed：关键面（bridge 或 memory）探针返回失败（ok:false 且不是 timeout/skipped/version）。
 *  - unknown：探针自身抛错/超时/返回无法解析的结果，无法判定；不得冒充 ok。
 *    优先级：failed(关键面) > unknown > degraded > ok（已知关键失败比未知更需要人工处理）。
 *
 *  探针结果契约（run() 可同步或异步返回）：
 *    { ok: true, detail?, code?, protocolVersion? }
 *    { ok: false, code?, detail? }             // 失败：code 如 refused/http-4xx/http-5xx/config-missing/probe-error
 *    { ok: false/true, code: 'version', degraded?: true, detail? } // 协议不匹配 → degraded + code version
 *    { skipped: true, reason?, code?, detail? } // 不适用（未启用/未安装）→ skippedChecks 记录原因
 *    { ok: false, code: 'timeout', detail? }     // 超时：无法判定 → unknown（与 refused 区分）
 *    { ok: false, unknown: true, reason?, detail? } // 信息不足 → unknown，并把 reason 记进 skippedChecks
 *  服务自身对每个探针加独立 try/catch 与超时上限（探针可用 timeoutMs 覆盖服务默认值）。
 *  探针永不把异常抛给调用方；check() 内部异常也收敛为 unknown。
 *
 *  缓存：cacheMs 内复用上次结果并标记 cached:true（默认 2000ms，可用 0 关闭）。
 *  warnings：协议 held 告警（protocol.held.warn）等由 getWarnings 注入；另自动附 degraded/skipped/unknown 说明。
 *  failedFaces：finding.status === 'failed' 的面名列表（按探针顺序去重）。
 *  守卫自身异常可通过 recordIncident() 写入：下一条 health finding（face=guard, code=guard-error）与 warning。
 */
import { LOCAL_PROTOCOL_VERSION } from '../brain/protocol.js'

export const STATES = Object.freeze(['ok', 'degraded', 'failed', 'unknown'])

const CRITICAL_FACES = new Set(['bridge', 'memory'])
const DEFAULT_CACHE_MS = 2000
const DEFAULT_TIMEOUT_MS = 1500

const nowMs = (now) => {
  const t = typeof now === 'function' ? Number(now()) : Date.now()
  return Number.isFinite(t) ? t : Date.now()
}

function formatSkipped(face, reason) {
  const r = String(reason == null ? '' : reason).trim()
  if (!r) return face
  return r.toLowerCase().startsWith(String(face).toLowerCase() + ':') ? r : (face + ': ' + r)
}

function cleanFinding(face, status, code, detail) {
  const f = { face: String(face || 'unknown'), status }
  if (code !== undefined && code !== null && code !== '') f.code = String(code)
  if (detail !== undefined && detail !== null && detail !== '') f.detail = String(detail).slice(0, 300)
  return f
}

function runWithTimeout(probe, ms) {
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    const finish = (v) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(v)
    }
    try {
      const budget = Math.max(1, Number(ms) || DEFAULT_TIMEOUT_MS)
      const p = Promise.resolve().then(() => probe.run())
      // 超时定时器不能 unref：探针挂起且事件循环无其它句柄时（测试/启动自检）必须仍能触发超时上限。
      timer = setTimeout(() => finish({ timedOut: true }), budget)
      p.then((value) => finish({ value }), (error) => finish({ error }))
    } catch (error) { finish({ error }) }
  })
}

function cloneResult(result, cached) {
  return {
    status: result.status,
    checkedAt: result.checkedAt,
    findings: (result.findings || []).map((f) => Object.assign({}, f)),
    warnings: (result.warnings || []).slice(),
    skippedChecks: (result.skippedChecks || []).slice(),
    failedFaces: (result.failedFaces || []).slice(),
    protocolVersion: result.protocolVersion == null ? null : result.protocolVersion,
    cached: Boolean(cached),
  }
}

export function createHealthService(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const probes = Array.isArray(opts.probes) ? opts.probes.filter((p) => p && typeof p === 'object').slice() : []
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const cacheMs = opts.cacheMs == null ? DEFAULT_CACHE_MS : Math.max(0, Number(opts.cacheMs) || 0)
  const defaultTimeoutMs = Number(opts.timeoutMs || opts.probeTimeoutMs || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS
  const fallbackProtocolVersion = opts.protocolVersion !== undefined ? opts.protocolVersion : LOCAL_PROTOCOL_VERSION
  const incidents = []
  let last = null // { at, result }
  let inflight = null // 并发 check() 共享同一次探测，避免启动自检与首读重复打探针

  function getInjectedWarnings() {
    try {
      const src = opts.getWarnings !== undefined ? opts.getWarnings : opts.warnings
      const raw = typeof src === 'function' ? src() : src
      if (!Array.isArray(raw)) return []
      return raw.map((w) => String(w == null ? '' : w)).filter(Boolean)
    } catch { return [] }
  }

  async function runProbe(probe) {
    const face = String(probe.face || 'unknown')
    const critical = typeof probe.critical === 'boolean' ? probe.critical : CRITICAL_FACES.has(face)
    const timeoutMs = Number(probe.timeoutMs) > 0 ? Number(probe.timeoutMs) : defaultTimeoutMs
    const raw = await runWithTimeout(probe, timeoutMs)
    if (raw && raw.timedOut) {
      return { finding: cleanFinding(face, 'unknown', 'timeout', 'probe timed out after ' + timeoutMs + 'ms'), critical, warning: 'unknown: ' + face + ' (timeout) - probe timed out after ' + timeoutMs + 'ms' }
    }
    if (!raw || raw.error) {
      const msg = raw && raw.error ? String((raw.error && raw.error.message) || raw.error) : 'probe error'
      return { finding: cleanFinding(face, 'unknown', 'probe-error', msg), critical, warning: 'unknown: ' + face + ' (probe-error) - ' + msg.slice(0, 160) }
    }
    const v = raw.value
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
      return { finding: cleanFinding(face, 'unknown', 'probe-error', 'invalid probe result'), critical, warning: 'unknown: ' + face + ' (probe-error) - invalid probe result' }
    }
    const code = v.code != null ? String(v.code) : undefined
    const detail = v.detail != null ? String(v.detail) : (v.reason != null ? String(v.reason) : undefined)
    const protocolVersion = (v.protocolVersion !== undefined && v.protocolVersion !== null)
      ? v.protocolVersion
      : ((v.remoteProtocolVersion !== undefined && v.remoteProtocolVersion !== null) ? v.remoteProtocolVersion : undefined)

    if (v.skipped === true || v.status === 'skipped') {
      const reasonText = v.reason || v.detail || code || 'skipped'
      const reason = formatSkipped(face, reasonText)
      return {
        finding: cleanFinding(face, 'skipped', code || 'skipped', detail),
        critical,
        skipped: reason,
        warning: 'degraded: ' + reason,
        protocolVersion,
      }
    }
    if (v.unknown === true || v.status === 'unknown') {
      const why = v.reason || v.detail || 'unavailable'
      return {
        finding: cleanFinding(face, 'unknown', code || 'probe-error', detail || v.reason),
        critical,
        skipped: formatSkipped(face, why),
        warning: 'unknown: ' + face + (code ? ' (' + code + ')' : '') + ' - ' + String(why).slice(0, 160),
        protocolVersion,
      }
    }
    if (code === 'timeout') {
      return {
        finding: cleanFinding(face, 'unknown', 'timeout', detail),
        critical,
        warning: 'unknown: ' + face + ' (timeout)' + (detail ? ' - ' + detail.slice(0, 160) : ''),
        protocolVersion,
      }
    }
    if (code === 'version' || v.compatible === false || v.versionMismatch === true) {
      const d = detail || 'protocol version mismatch'
      return {
        finding: cleanFinding(face, 'degraded', 'version', d),
        critical,
        warning: 'degraded: ' + face + ' (version) - ' + d.slice(0, 160),
        protocolVersion,
      }
    }
    if (v.ok === false || v.degraded === true) {
      if (v.degraded === true) {
        return {
          finding: cleanFinding(face, 'degraded', code || 'degraded', detail),
          critical,
          warning: 'degraded: ' + face + (code ? ' (' + code + ')' : '') + (detail ? ' - ' + detail.slice(0, 160) : ''),
          protocolVersion,
        }
      }
      return {
        finding: cleanFinding(face, 'failed', code || 'probe-error', detail),
        critical,
        protocolVersion,
      }
    }
    if (v.ok === true) {
      return { finding: cleanFinding(face, 'ok', code, detail), critical, protocolVersion }
    }
    return { finding: cleanFinding(face, 'unknown', 'probe-error', 'missing ok flag'), critical, warning: 'unknown: ' + face + ' (probe-error) - missing ok flag' }
  }

  function pushUnique(arr, value) {
    if (value && arr.indexOf(value) < 0) arr.push(value)
  }

  function computeStatus(findings, skippedChecks, criticalByFace) {
    let criticalFailed = false
    let anyFailed = false
    let anyUnknown = false
    let anyDegraded = false
    for (const f of findings) {
      if (f.status === 'failed') {
        anyFailed = true
        if (f.face === 'guard') continue
        if (CRITICAL_FACES.has(f.face) || criticalByFace.get(f.face) === true) criticalFailed = true
      } else if (f.status === 'unknown') {
        anyUnknown = true
      } else if (f.status === 'degraded') {
        anyDegraded = true
      }
    }
    if (criticalFailed) return 'failed'
    if (anyUnknown) return 'unknown'
    if (anyFailed || anyDegraded || skippedChecks.length > 0) return 'degraded'
    if (!findings.length) return 'unknown'
    return 'ok'
  }

  async function compute() {
    const settled = await Promise.all(probes.map((probe) => runProbe(probe)))
    const findings = []
    const warnings = []
    const skippedChecks = []
    const failedFaces = []
    const criticalByFace = new Map()
    let protocolVersion = null
    let sawProtocol = false

    for (let i = 0; i < settled.length; i++) {
      const r = settled[i]
      const face = r.finding.face
      findings.push(r.finding)
      criticalByFace.set(face, r.critical === true)
      if (r.warning) pushUnique(warnings, r.warning)
      if (r.skipped) pushUnique(skippedChecks, r.skipped)
      if (r.finding.status === 'failed' && failedFaces.indexOf(face) < 0) failedFaces.push(face)
      if (!sawProtocol && r.protocolVersion !== undefined && r.protocolVersion !== null) {
        protocolVersion = r.protocolVersion
        sawProtocol = true
      }
    }

    // 守卫自身异常（recordIncident）：作为额外 finding/warning 暴露，但不让进程抛出。
    for (const inc of incidents.slice()) {
      findings.push(Object.assign({}, inc))
      if (failedFaces.indexOf('guard') < 0) failedFaces.push('guard')
      pushUnique(warnings, 'guard: middleware error (fail-closed): ' + String(inc.detail || ''))
    }
    for (const w of getInjectedWarnings()) pushUnique(warnings, w)

    if (!probes.length) pushUnique(warnings, 'unknown: no probes configured')

    const status = computeStatus(findings, skippedChecks, criticalByFace)
    return {
      status,
      checkedAt: new Date(nowMs(now)).toISOString(),
      findings,
      warnings,
      skippedChecks,
      failedFaces,
      protocolVersion: sawProtocol ? protocolVersion : (fallbackProtocolVersion == null ? null : fallbackProtocolVersion),
      cached: false,
    }
  }

  async function check() {
    try {
      const t = nowMs(now)
      if (last && cacheMs > 0 && (t - last.at) < cacheMs) {
        return cloneResult(last.result, true)
      }
      if (inflight) {
        // 已有探测在途（例如启动自检）：等待同一结果并标记 cached:true（复用了这次探测）。
        const result = await inflight
        return cloneResult(result, true)
      }
      const run = (async () => {
        const result = await compute()
        last = { at: nowMs(now), result }
        return result
      })()
      inflight = run
      try {
        const result = await run
        return cloneResult(result, false)
      } finally {
        if (inflight === run) inflight = null
      }
    } catch (e) {
      // 自检自身异常也绝不抛给调用方：如实返回 unknown。
      const detail = String((e && e.message) || e).slice(0, 200)
      return {
        status: 'unknown',
        checkedAt: new Date(nowMs(now)).toISOString(),
        findings: [cleanFinding('health', 'unknown', 'probe-error', detail)],
        warnings: ['unknown: health service error - ' + detail],
        skippedChecks: [],
        failedFaces: [],
        protocolVersion: fallbackProtocolVersion == null ? null : fallbackProtocolVersion,
        cached: false,
      }
    }
  }

  function recordIncident(err) {
    try {
      const msg = err instanceof Error ? String(err.message || err) : (err && typeof err === 'object' ? String(err.message || JSON.stringify(err)) : String(err == null ? 'guard error' : err))
      const detail = msg.slice(0, 300)
      incidents.push(cleanFinding('guard', 'failed', 'guard-error', detail))
      if (incidents.length > 20) incidents.shift()
      last = null // 下一条 health 必须看到新事件，不复用旧缓存
    } catch { /* 记录失败不得反向影响请求处理（请求已经 fail-closed） */ }
  }

  function invalidate() { last = null }

  return { check, recordIncident, recordWarning: recordIncident, invalidate }
}

/** 有界退避重试器（M4-4b M3：bridge refused 退避重试；纯逻辑，可注入 timer 单测）。
 *  - 延迟序列：baseMs * 2^attemptIndex，封顶 maxDelayMs（默认 1000/2000/4000/.../30000ms）。
 *  - maxAttempts 次后 exhausted，不再调度；stop() 取消在途定时器并禁止后续调度；reset() 恢复。
 *  - 默认 unref 定时器（不阻止进程退出）；setTimer/clearTimer 可注入（测试假时钟）。
 */
export function createBackoffRetrier(options = {}) {
  const opts = options && typeof options === 'object' ? options : {}
  const baseMs = Number(opts.baseMs) > 0 ? Number(opts.baseMs) : 1000
  const maxDelayMs = Math.max(baseMs, Number(opts.maxDelayMs) > 0 ? Number(opts.maxDelayMs) : 30000)
  const maxAttempts = Number.isFinite(Number(opts.maxAttempts)) ? Math.max(0, Math.floor(Number(opts.maxAttempts))) : 6
  const setTimer = typeof opts.setTimer === 'function' ? opts.setTimer : setTimeout
  const clearTimer = typeof opts.clearTimer === 'function' ? opts.clearTimer : clearTimeout
  const shouldUnref = opts.unref !== false
  let timer = null
  let attempts = 0
  let stopped = false

  const delayFor = (attemptIndex) => Math.min(maxDelayMs, baseMs * Math.pow(2, Math.max(0, Number(attemptIndex) || 0)))

  function cancel() {
    if (timer !== null) {
      try { clearTimer(timer) } catch { /* ignore */ }
      timer = null
    }
  }

  function schedule(attemptFn) {
    if (stopped || timer !== null || attempts >= maxAttempts || typeof attemptFn !== 'function') return false
    const delayMs = delayFor(attempts)
    attempts += 1
    timer = setTimer(() => {
      timer = null
      if (stopped) return
      let p
      try { p = attemptFn(attempts, delayMs) } catch { p = undefined }
      if (p && typeof p.then === 'function') { try { p.catch(() => {}) } catch { /* ignore */ } }
    }, delayMs)
    if (shouldUnref && timer && typeof timer.unref === 'function') { try { timer.unref() } catch { /* ignore */ } }
    return true
  }

  function reset() { cancel(); attempts = 0; stopped = false }
  function stop() { stopped = true; cancel() }

  return {
    schedule, cancel, reset, stop, delayFor,
    state: () => ({ attempts, pending: timer !== null, exhausted: attempts >= maxAttempts, stopped }),
  }
}
