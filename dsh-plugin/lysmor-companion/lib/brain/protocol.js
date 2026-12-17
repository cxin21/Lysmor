/** M4-3 鱼脑协议握手 + held 队列（设计 §3.8/§5.8/§3.10/S-30/S-31）。
 *  - parseHealth / compatible：纯函数，缺字段视为未知（不匹配）。
 *  - createProtocolState：可注入 now 的小状态机；version 不匹配 → shouldHold()=true。
 *  - createHeldStore：独立于 outbox 游标的 <dir>/turns.jsonl；append/scan/drain/replay/clear。
 *    held 记录保留 outbox 的 created_at（ISO UTC），补投时由 bridge.postTurn 转成鱼脑本地时间。
 *    不设过期清理；>100 条 / 最旧 >7 天 / bytes>maxBytes 时 scan().warn=true（面板告警）。
 *    补投遇永久 4xx（非 408/429）按记录持久计数，连续 3 次移入 <dir>/dead.jsonl 后继续后续；
 *    5xx/timeout/refused/408/429 仍保留当前及后续条目。scan() 暴露 dead 计数与最近错误。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { classifyError } from '../outbox.js'

export const LOCAL_PROTOCOL_VERSION = 4
export const LOCAL_SCHEMA_VERSION = 4
export const HELD_DEFAULTS = {
  maxCount: 100,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  maxBytes: 5 * 1024 * 1024,
  max4xxAttempts: 3,
}

/** 把 /api/health 响应归一为 {ok, protocolVersion, schemaVersion}；非对象/坏 JSON/缺字段 → null。 */
export function parseHealth(json) {
  let o = json
  if (typeof o === 'string') {
    try { o = JSON.parse(o) } catch { o = null }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) {
    return { ok: false, protocolVersion: null, schemaVersion: null }
  }
  return {
    ok: o.ok === true,
    protocolVersion: Number.isInteger(o.protocolVersion) ? o.protocolVersion : null,
    schemaVersion: Number.isInteger(o.schemaVersion) ? o.schemaVersion : null,
  }
}

export function normalizeLocal(local) {
  const l = local && typeof local === 'object' ? local : {}
  return {
    protocolVersion: Number.isInteger(l.protocolVersion) ? l.protocolVersion : LOCAL_PROTOCOL_VERSION,
    schemaVersion: Number.isInteger(l.schemaVersion) ? l.schemaVersion : LOCAL_SCHEMA_VERSION,
  }
}

/** 本地与远端协议版本是否同时匹配（缺任一整数字段即不兼容）。 */
export function compatible(local, remote) {
  const l = normalizeLocal(local)
  const r = remote && typeof remote === 'object' ? remote : {}
  return Number.isInteger(r.protocolVersion) && Number.isInteger(r.schemaVersion) &&
    r.protocolVersion === l.protocolVersion && r.schemaVersion === l.schemaVersion
}

/** 小型协议状态机（可注入 now）。update 接受 handshake() 的返回值。 */
export function createProtocolState(local, opts = {}) {
  const loc = normalizeLocal(local)
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  let state = { compatible: null, reason: null, local: loc, remote: null, checkedAt: null, error: null }
  return {
    update(result) {
      const r = result && typeof result === 'object' ? result : {}
      state = {
        compatible: r.compatible === true,
        reason: r.reason || null,
        local: r.local || loc,
        remote: r.remote || null,
        checkedAt: new Date(now()).toISOString(),
        error: r.error ? String(r.error).slice(0, 200) : null,
      }
      return state
    },
    get() { return state },
    shouldHold() { return state.compatible === false && state.reason === 'version' },
    isCompatible() { return state.compatible === true },
  }
}

function numericStatus(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

function statusFromError(err) {
  const direct = numericStatus(err && typeof err === 'object' ? err.status : null)
  if (direct !== null) return direct
  const msg = String((err && err.message) || err || '')
  const m = /http\s+(\d{3})/i.exec(msg)
  return m ? Number(m[1]) : null
}

/** 补投结果的单一归类：ok / 永久 4xx（非 408/429）/ 可重试（5xx/timeout/refused/未知/version）。 */
function classifySendResult(res, err) {
  if (err) {
    const status = statusFromError(err)
    const cls = classifyError(err) || 'unknown'
    const msg = String((err && err.message) || err || cls).slice(0, 300)
    return { ok: false, cls, status, error: msg || cls }
  }
  if (res === true || res == null) return { ok: true }
  if (res === false) return { ok: false, cls: 'unknown', status: null, error: 'send failed' }
  if (typeof res === 'object') {
    const okFlag = res.ok
    const status = numericStatus(res.status)
    const badStatus = status !== null && (status < 200 || status >= 300)
    if (okFlag === false || badStatus) {
      let cls = null
      if (res.errorClass || res.class || res.code) {
        cls = classifyError({ errorClass: res.errorClass, class: res.class, code: res.code, status: status === null ? undefined : status })
      } else {
        cls = status !== null ? classifyError(null, status) : classifyError(res)
      }
      const msg = res.error || res.reason || (status !== null ? 'http ' + status : 'send failed')
      return { ok: false, cls: cls || 'unknown', status, error: String(msg).slice(0, 300) }
    }
    if (okFlag === true || status !== null) return { ok: true }
    return { ok: Boolean(res) }
  }
  return { ok: Boolean(res) }
}

function recordKey(rec) {
  const r = rec && typeof rec === 'object' ? rec : {}
  if (r.turn_id != null && String(r.turn_id)) return 'turn:' + String(r.turn_id)
  if (r.idempotencyKey != null && String(r.idempotencyKey)) return 'idem:' + String(r.idempotencyKey)
  return 'sha1:' + crypto.createHash('sha1').update(JSON.stringify(r)).digest('hex')
}

/** 独立 held 队列：<dir>/turns.jsonl（与 outbox 同根，不占 outbox 游标、不过期）。 */
export function createHeldStore(opts = {}) {
  const dir = String(opts.dir || '')
  if (!dir) throw new Error('held: dir required')
  const now = typeof opts.now === 'function' ? opts.now : Date.now
  const log = typeof opts.log === 'function' ? opts.log : (() => {})
  const maxCount = Number.isFinite(Number(opts.maxCount)) ? Number(opts.maxCount) : HELD_DEFAULTS.maxCount
  const maxAgeMs = Number.isFinite(Number(opts.maxAgeMs)) ? Number(opts.maxAgeMs) : HELD_DEFAULTS.maxAgeMs
  const maxBytes = opts.maxBytes === undefined ? HELD_DEFAULTS.maxBytes : Number(opts.maxBytes)
  const max4xxAttemptsRaw = Number(opts.max4xxAttempts)
  const max4xxAttempts = Number.isFinite(max4xxAttemptsRaw) && max4xxAttemptsRaw > 0 ? Math.floor(max4xxAttemptsRaw) : HELD_DEFAULTS.max4xxAttempts
  const file = path.join(dir, 'turns.jsonl')
  const deadFile = path.join(dir, 'dead.jsonl')
  const stateFile = path.join(dir, 'state.json')
  fs.mkdirSync(dir, { recursive: true })
  let draining = false

  function appendLine(target, line) {
    const fd = fs.openSync(target, 'a')
    try { fs.writeSync(fd, line); try { fs.fsyncSync(fd) } catch { /* best-effort */ } } finally { fs.closeSync(fd) }
  }
  function fsyncAppend(line) { appendLine(file, line) }
  function readRecords() {
    let buf = ''
    try { buf = fs.readFileSync(file, 'utf8') } catch { return [] }
    const out = []
    for (const line of buf.split('\n')) {
      const s = line.trim()
      if (!s) continue
      try { const r = JSON.parse(s); if (r && typeof r === 'object' && !Array.isArray(r)) out.push(r) } catch { /* skip corrupt line */ }
    }
    return out
  }
  function readState() {
    try {
      const o = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      return {
        failures: o && o.failures && typeof o.failures === 'object' && !Array.isArray(o.failures) ? o.failures : {},
        lastError: o && o.lastError && typeof o.lastError === 'object' ? o.lastError : null,
      }
    } catch { return { failures: {}, lastError: null } }
  }
  function writeState(st) {
    try {
      const tmp = stateFile + '.tmp-' + process.pid + '-' + now()
      fs.writeFileSync(tmp, JSON.stringify(st), 'utf8')
      try { const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* best-effort */ }
      fs.renameSync(tmp, stateFile)
      return true
    } catch (e) {
      log('warn', 'held state write failed: ' + String((e && e.message) || e))
      return false
    }
  }
  function readDeadLines() {
    try { return fs.readFileSync(deadFile, 'utf8').split('\n').filter((s) => s.trim()) } catch { return [] }
  }
  function appendDead(rec, reason, errorClass, status, attempts) {
    try {
      const entry = { at: new Date(now()).toISOString(), reason: String(reason || 'http 4xx'), errorClass: errorClass || 'http-4xx', record: rec, attempts }
      if (status !== undefined && status !== null && Number.isFinite(Number(status))) entry.status = Number(status)
      appendLine(deadFile, JSON.stringify(entry) + '\n')
      return true
    } catch (e) {
      log('warn', 'held dead write failed: ' + String((e && e.message) || e))
      return false
    }
  }
  function rewrite(records) {
    const tmp = file + '.tmp-' + process.pid + '-' + now()
    if (!records.length) {
      try { fs.writeFileSync(tmp, '', 'utf8'); fs.renameSync(tmp, file) } catch (e) {
        try { fs.rmSync(file, { force: true }) } catch { /* ignore */ }
        log('warn', 'held clear rewrite failed: ' + String((e && e.message) || e))
      }
      return
    }
    fs.writeFileSync(tmp, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
    try { const fd = fs.openSync(tmp, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* best-effort */ }
    fs.renameSync(tmp, file)
  }

  function append(rec) {
    const row = Object.assign({}, rec)
    if (!row.created_at) row.created_at = new Date(now()).toISOString()
    fsyncAppend(JSON.stringify(row) + '\n')
    return row
  }

  function scan() {
    let bytes = 0
    try { bytes = fs.statSync(file).size } catch { bytes = 0 }
    const recs = readRecords()
    let oldest = null
    let newest = null
    for (const r of recs) {
      const t = Date.parse(r.created_at || '')
      if (Number.isFinite(t)) {
        if (oldest === null || t < oldest) oldest = t
        if (newest === null || t > newest) newest = t
      }
    }
    const reasons = []
    if (recs.length > maxCount) reasons.push('count')
    if (oldest !== null && now() - oldest > maxAgeMs) reasons.push('age')
    if (Number.isFinite(maxBytes) && maxBytes > 0 && bytes > maxBytes) reasons.push('bytes')
    const deadLines = readDeadLines()
    const state = readState()
    let lastError = state.lastError
    if (!lastError && deadLines.length) {
      try {
        const d = JSON.parse(deadLines[deadLines.length - 1])
        if (d && typeof d === 'object') lastError = { at: d.at || null, error: d.reason || d.error || null, errorClass: d.errorClass || null, status: d.status != null ? d.status : null }
      } catch { /* ignore corrupt dead line */ }
    }
    return {
      count: recs.length,
      bytes,
      oldestAt: oldest === null ? null : new Date(oldest).toISOString(),
      newestAt: newest === null ? null : new Date(newest).toISOString(),
      warn: reasons.length > 0,
      reasons,
      dead: deadLines.length,
      lastError: lastError ? (lastError.error || lastError.message || null) : null,
      lastErrorClass: lastError ? (lastError.errorClass || null) : null,
      lastErrorStatus: lastError && lastError.status != null ? lastError.status : null,
      lastErrorAt: lastError ? (lastError.at || null) : null,
    }
  }

  /** 按序补投；成功一条才从文件移除一条。永久 4xx（非 408/429）按记录持久计数，
   *  达到 max4xxAttempts 后移入 dead.jsonl 并继续后续；暂时错误保留当前及之后所有条目。 */
  async function drain(sendFn) {
    if (typeof sendFn !== 'function') throw new Error('held: send function required')
    if (draining) return { sent: 0, remaining: readRecords().length, busy: true }
    draining = true
    let sent = 0
    let dead = 0
    try {
      let recs = readRecords()
      const state = readState()
      while (recs.length) {
        const rec = recs[0]
        const key = recordKey(rec)
        let res = null
        let err = null
        try { res = await sendFn(rec) } catch (e) { err = e }
        const out = classifySendResult(res, err)
        if (out.ok) {
          recs = recs.slice(1)
          try { rewrite(recs) } catch (e) {
            log('warn', 'held persist failed: ' + String((e && e.message) || e))
            return { sent: sent + 1, remaining: recs.length, failed: true, error: String((e && e.message) || e), dead, lastError: state.lastError ? state.lastError.error : null }
          }
          if (state.failures[key]) delete state.failures[key]
          writeState(state)
          sent += 1
          continue
        }
        const at = new Date(now()).toISOString()
        const failure = {
          at,
          error: out.error || (out.status !== null ? 'http ' + out.status : out.cls || 'send failed'),
          errorClass: out.cls || 'unknown',
          status: out.status === undefined ? null : out.status,
        }
        state.lastError = failure
        if (out.cls === 'http-4xx') {
          const prev = state.failures[key] && typeof state.failures[key] === 'object' ? state.failures[key] : {}
          const count = Math.max(0, Number(prev.count) || 0) + 1
          if (count >= max4xxAttempts) {
            appendDead(rec, failure.error, out.cls, out.status, count)
            delete state.failures[key]
            writeState(state)
            recs = recs.slice(1)
            try { rewrite(recs) } catch (e) {
              log('warn', 'held persist failed: ' + String((e && e.message) || e))
              return { sent, remaining: recs.length, failed: true, error: String((e && e.message) || e), dead: dead + 1, lastError: failure.error }
            }
            dead += 1
            continue
          }
          state.failures[key] = Object.assign({}, failure, { count })
          writeState(state)
          return { sent, remaining: recs.length, failed: true, error: failure.error, dead, errorClass: failure.errorClass, status: failure.status, attempts: count, lastError: failure.error }
        }
        // 暂时错误（5xx/timeout/refused/408/429/version/未知）：不改当前及后续条目，仅记录最近错误并重置该条连续 4xx 计数。
        if (state.failures[key]) delete state.failures[key]
        writeState(state)
        return { sent, remaining: recs.length, failed: true, error: failure.error, dead, errorClass: failure.errorClass, status: failure.status, lastError: failure.error }
      }
      return { sent, remaining: 0, failed: false, error: null, dead, lastError: state.lastError ? state.lastError.error : null }
    } finally { draining = false }
  }

  /** replay({send}) 别名；也接受直接传函数。 */
  async function replay(optsArg) {
    const send = typeof optsArg === 'function' ? optsArg : (optsArg && optsArg.send)
    return drain(send)
  }

  function clear() {
    try { fs.rmSync(file, { force: true }) } catch (e) { log('warn', 'held clear failed: ' + String((e && e.message) || e)) }
    try { fs.rmSync(stateFile, { force: true }) } catch { /* ignore */ }
    return { count: 0 }
  }

  return { dir, file, deadFile, stateFile, append, scan, drain, replay, clear }
}
