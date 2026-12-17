/** Outbox: local append-only turn queue with cursor, idempotency keys and bounded retry.
 *  Design: docs/design-final-architecture-2026-12-16.md P0-1 / §3.2.1.
 *  Rules: append -> fsync -> advance cursor only after 2xx; permanent 4xx (except 408/429)
 *  goes to dead.jsonl and the cursor advances; 408/429 are retried as transient timeout
 *  errors; transient errors retry the queue head.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export function normalizeText(t) { return String(t == null ? '' : t).replace(/\r\n/g, '\n').trim() }

export function turnId(sid, turn, assistant) {
  const h = crypto.createHash('sha1').update(String(sid) + '|' + String(turn) + '|' + normalizeText(assistant)).digest('hex')
  return 'trn_' + h.slice(0, 16)
}

export const OUTBOX_DEFAULTS = {
  shardBytes: 5 * 1024 * 1024,
  keepShards: 5,
  maxRecords: 2000,
  windowMs: 60 * 60 * 1000,
  backoffMs: [1000, 4000, 15000, 60000],
}

// ---- M4-3 §3.10 错误分类 + §5.8 退避策略兜底 ----
export const ERROR_CLASSES = ['timeout', 'refused', 'http-4xx', 'http-5xx', 'version']
export const REFUSED_CAP_MS = 30000

/** HTTP 状态归类：408/429 是临时超时/限流，走可重试退避而不是永久死信。 */
function classifyStatus(status) {
  const s = Number(status)
  if (!Number.isFinite(s) || s <= 0) return null
  if (s >= 500) return 'http-5xx'
  if (s === 408 || s === 429) return 'timeout'
  if (s >= 400) return 'http-4xx'
  return null
}

/** 把 send 抛出的异常或返回的 HTTP 状态归一到五类（timeout/refused/http-4xx/http-5xx/version）。 */
export function classifyError(err, statusHint) {
  const s = statusHint === undefined || statusHint === null ? NaN : Number(statusHint)
  if (Number.isFinite(s) && s > 0) return classifyStatus(s)
  if (!err) return s === 0 ? 'timeout' : null
  if (typeof err === 'string') {
    const m = /http\s+(\d{3})/i.exec(err)
    if (m) return classifyError(null, Number(m[1]))
    if (/E_VERSION|version/i.test(err)) return 'version'
    if (/E_REFUSED|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNRESET|connection refused|refused|endpoint discovery failed|no candidate responded|fetch failed|network/i.test(err)) return 'refused'
    if (/timeout|timed out|abort/i.test(err)) return 'timeout'
    return null
  }
  if (typeof err !== 'object') return null
  const cls = err.errorClass || err.class || err.kind
  const rawStatus = Number(err.status)
  if (ERROR_CLASSES.includes(cls)) {
    // 调用方可能把 4xx 一律标成 http-4xx；408/429 仍必须按可重试处理。
    if (cls === 'http-4xx' && (rawStatus === 408 || rawStatus === 429)) return 'timeout'
    return cls
  }
  if (err.code === 'E_VERSION_MISMATCH' || cls === 'version') return 'version'
  if (Number.isFinite(rawStatus) && rawStatus > 0) {
    const byStatus = classifyStatus(rawStatus)
    if (byStatus) return byStatus
  }
  const code = err.code || (err.cause && err.cause.code)
  if (code === 'E_TIMEOUT_UPSTREAM' || code === 'E_TIMEOUT_LOCAL' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ABORT_ERR' || code === 'ECONNABORTED') return 'timeout'
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'timeout'
  if (code === 'E_REFUSED' || code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENETUNREACH' || code === 'ECONNRESET') return 'refused'
  if (code === 'E_HTTP_4XX') return 'http-4xx'
  if (code === 'E_HTTP_5XX') return 'http-5xx'
  const msg = String(err.message || '').slice(0, 400)
  const m = /http\s+(\d{3})/i.exec(msg)
  if (m) return classifyError(null, Number(m[1]))
  if (err.name === 'TypeError' && /fetch failed/i.test(msg)) return 'refused'
  if (/E_VERSION|protocolVersion|schemaVersion|version mismatch/i.test(msg)) return 'version'
  if (/E_REFUSED|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ENETUNREACH|ECONNRESET|connection refused|refused|endpoint discovery failed|no candidate responded|fetch failed|network/i.test(msg)) return 'refused'
  if (/timeout|timed out|aborted/i.test(msg)) return 'timeout'
  return null
}

/** 退避表：refused = 0.5/1/2/4…s 上限 30s；timeout/5xx 沿用 backoffMs（默认 1/4/15/60s）。 */
export function backoffDelay(cls, attemptIdx, opts = {}) {
  const n = Math.max(0, Number(attemptIdx) || 0)
  if (cls === 'refused') {
    const arr = Array.isArray(opts.refusedBackoffMs) && opts.refusedBackoffMs.length ? opts.refusedBackoffMs : null
    if (arr) return Number(arr[Math.min(n, arr.length - 1)])
    return Math.min(REFUSED_CAP_MS, 500 * Math.pow(2, n))
  }
  if (cls === 'timeout' || cls === 'http-5xx') {
    const arr = Array.isArray(opts.backoffMs) && opts.backoffMs.length ? opts.backoffMs : OUTBOX_DEFAULTS.backoffMs
    return Number(arr[Math.min(n, arr.length - 1)])
  }
  return 0
}

// ---- M4-3 §5.8 三处时间表示：outbox ISO UTC → 鱼脑 documents.created_at 本地 SQL → metadata.create_time epoch 秒 ----
const _pad2 = (n) => String(n).padStart(2, '0')

/** ISO UTC（或任意可 Date.parse 的时刻）→ 宿主本地 `YYYY-MM-DD HH:MM:SS`；无法解析返回 null。 */
export function toLocalSql(iso) {
  if (iso == null || iso === '') return null
  const t = typeof iso === 'number' ? iso : Date.parse(String(iso))
  if (!Number.isFinite(t)) return null
  const d = new Date(t)
  return d.getFullYear() + '-' + _pad2(d.getMonth() + 1) + '-' + _pad2(d.getDate()) + ' ' +
    _pad2(d.getHours()) + ':' + _pad2(d.getMinutes()) + ':' + _pad2(d.getSeconds())
}

/** 严格解析本地 SQL 时间（ISO 带 T/Z 一律拒绝 → null，S-31 负控用）；返回 epoch 毫秒。 */
export function parseLocalSql(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(s == null ? '' : s))
  if (!m) return null
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  const h = Number(m[4]); const mi = Number(m[5]); const se = Number(m[6])
  const dt = new Date(y, mo - 1, d, h, mi, se)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d ||
      dt.getHours() !== h || dt.getMinutes() !== mi || dt.getSeconds() !== se) return null
  return dt.getTime()
}

/** epoch 秒（metadata.create_time 口径）。 */
export function epochSecondsOf(iso) {
  const t = typeof iso === 'number' ? iso : Date.parse(String(iso == null ? '' : iso))
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

/** 由 documents.created_at 计算年龄（小时）：严格本地格式；ISO 原样写入时返回 null（负控变红）。 */
export function ageHoursFromCreatedAt(createdAt, nowMs = Date.now()) {
  const t = parseLocalSql(createdAt)
  if (t === null) return null
  return (Number(nowMs) - t) / 3600000
}

/** 构造 outbox/held 共用记录：created_at 固定 ISO UTC，turn_id 为幂等键。 */
export function prepareTurnRecord(rec, now = Date.now) {
  const r = rec && typeof rec === 'object' ? rec : {}
  const at = new Date(typeof now === 'function' ? now() : now).toISOString()
  const createdAt = r.created_at || at
  return Object.assign({}, r, {
    turn_id: r.turn_id || r.idempotencyKey || turnId(r.sid, r.turn, r.assistant),
    created_at: createdAt,
    reference_time: r.reference_time || createdAt,
    status: 'pending',
    attempts: 0,
  })
}

const pad = (n) => String(n).padStart(4, '0')

export function createOutbox(opts) {
  const dir = String(opts.dir || '')
  const send = opts.send
  const now = opts.now || Date.now
  const log = opts.log || (() => {})
  if (!dir) throw new Error('outbox: dir required')
  if (typeof send !== 'function') throw new Error('outbox: send required')
  const o = Object.assign({}, OUTBOX_DEFAULTS, opts)
  const cursorFile = path.join(dir, 'cursor.json')
  const deadFile = path.join(dir, 'dead.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  let running = false
  let attempt = 0
  let timer = null
  let stopped = false

  const shardName = (i) => 'outbox-' + pad(i) + '.jsonl'
  const shardIndex = (name) => { const m = /outbox-(\d+)\.jsonl$/.exec(name); return m ? Number(m[1]) : -1 }
  function shards() {
    try {
      return fs.readdirSync(dir).filter((n) => /^outbox-\d+\.jsonl$/.test(n)).map((n) => ({ name: n, i: shardIndex(n) })).sort((a, b) => a.i - b.i)
    } catch { return [] }
  }
  function readCursor() {
    try { const v = JSON.parse(fs.readFileSync(cursorFile, 'utf8')); return { shard: Number(v.shard) || 0, offset: Number(v.offset) || 0 } }
    catch { return { shard: 0, offset: 0 } }
  }
  function writeCursor(c) {
    try {
      const tmp = cursorFile + '.tmp-' + process.pid
      fs.writeFileSync(tmp, JSON.stringify({ shard: c.shard, offset: c.offset, at: new Date(now()).toISOString() }, null, 2))
      fs.renameSync(tmp, cursorFile)
    } catch (e) { log('warn', 'outbox cursor write failed: ' + String((e && e.message) || e)) }
  }
  function fsyncAppend(file, line) {
    const fd = fs.openSync(file, 'a')
    try { fs.writeSync(fd, line); try { fs.fsyncSync(fd) } catch {} } finally { fs.closeSync(fd) }
  }
  function appendDead(rec, reason, errorClass, status) {
    try {
      const entry = { at: new Date(now()).toISOString(), reason: String(reason), record: rec }
      if (errorClass) entry.errorClass = errorClass
      if (status !== undefined && status !== null && Number.isFinite(Number(status))) entry.status = Number(status)
      fsyncAppend(deadFile, JSON.stringify(entry) + '\n')
    }
    catch (e) { log('warn', 'outbox dead write failed: ' + String((e && e.message) || e)) }
  }

  function append(rec) {
    const list = shards()
    let last = list.length ? list[list.length - 1] : null
    let file
    if (!last) { file = path.join(dir, shardName(0)) }
    else {
      file = path.join(dir, last.name)
      let size = 0
      try { size = fs.statSync(file).size } catch {}
      if (size >= o.shardBytes) file = path.join(dir, shardName(last.i + 1))
    }
    const row = prepareTurnRecord(rec, now)
    fsyncAppend(file, JSON.stringify(row) + '\n')
    return row
  }

  function scan() {
    const c = readCursor()
    const list = shards()
    let pending = 0
    let oldest = null
    let newest = null
    for (const sh of list) {
      if (sh.i < c.shard) continue
      let buf
      try { buf = fs.readFileSync(path.join(dir, sh.name)) } catch { continue }
      let pos = sh.i === c.shard ? Math.min(c.offset, buf.length) : 0
      while (pos < buf.length) {
        const nl = buf.indexOf(10, pos)
        if (nl < 0) break
        const line = buf.subarray(pos, nl).toString('utf8').trim()
        pos = nl + 1
        if (!line) continue
        try {
          const rec = JSON.parse(line)
          pending += 1
          const at = Date.parse(rec.created_at || '')
          if (Number.isFinite(at)) { if (oldest === null || at < oldest) oldest = at; if (newest === null || at > newest) newest = at }
        } catch {}
      }
    }
    let poison = 0
    const byClass = { timeout: 0, refused: 0, 'http-4xx': 0, 'http-5xx': 0, version: 0 }
    try {
      const deadLines = fs.readFileSync(deadFile, 'utf8').split('\n').filter((s) => s.trim())
      poison = deadLines.length
      for (const dl of deadLines) {
        let cls = null
        try {
          const d = JSON.parse(dl)
          cls = d && d.errorClass ? d.errorClass : inferDeadClass(d && d.reason)
        } catch { cls = null }
        if (cls && byClass[cls] !== undefined) byClass[cls] += 1
        else byClass.other = (byClass.other || 0) + 1
      }
    } catch { poison = 0 }
    let heldCount = 0
    try { heldCount = o.held && typeof o.held.scan === 'function' ? Number(o.held.scan().count) || 0 : 0 } catch { heldCount = 0 }
    let lastOk = null
    try { lastOk = JSON.parse(fs.readFileSync(cursorFile, 'utf8')).at || null } catch { lastOk = null }
    return { pending, poison, byClass, held: heldCount, oldestAt: oldest ? new Date(oldest).toISOString() : null, newestAt: newest ? new Date(newest).toISOString() : null, cursor: c, lastAckAt: lastOk }
  }

  function inferDeadClass(reason) {
    const s = String(reason || '')
    if (/^http 4\d\d/.test(s)) return 'http-4xx'
    if (/^http 5\d\d/.test(s)) return 'http-5xx'
    if (/version/i.test(s)) return 'version'
    if (/timeout/i.test(s)) return 'timeout'
    if (/refused/i.test(s)) return 'refused'
    return null
  }

  function schedule(delay) {
    if (stopped) return
    if (timer) return
    const raw = Number(delay)
    const ms = Math.max(1, Number.isFinite(raw) ? raw : 1000)
    timer = setTimeout(() => { timer = null; void drain() }, ms)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  /** version 不匹配：写独立 held（不占 outbox 队头），随后调用方推进 outbox 游标释放队头。 */
  async function routeToHeld(rec, reason) {
    if (o.held && typeof o.held.append === 'function') {
      try { o.held.append(rec); return true }
      catch (e) { log('warn', 'outbox held append failed: ' + String((e && e.message) || e)) }
    }
    if (typeof o.onHeld === 'function') {
      try { await o.onHeld(rec, reason); return true }
      catch (e) { log('warn', 'outbox onHeld failed: ' + String((e && e.message) || e)) }
    }
    appendDead(rec, 'version mismatch (held unavailable): ' + String(reason || ''), 'version')
    return false
  }

  async function drain() {
    if (running || stopped) return
    running = true
    try {
      let c = readCursor()
      for (;;) {
        const list = shards()
        if (!list.length) break
        let cur = list.find((s) => s.i === c.shard)
        if (!cur) {
          const nextShard = list.find((s) => s.i > c.shard)
          if (!nextShard) break
          c = { shard: nextShard.i, offset: 0 }
          writeCursor(c)
          cur = nextShard
        }
        let buf
        try { buf = fs.readFileSync(path.join(dir, cur.name)) } catch { break }
        if (c.offset > buf.length) c = { shard: c.shard, offset: 0 }
        const nl = buf.indexOf(10, c.offset)
        if (nl < 0) {
          const last = list[list.length - 1]
          const nextShard = list.find((s) => s.i > cur.i)
          if (nextShard) { c = { shard: nextShard.i, offset: 0 }; writeCursor(c); continue }
          if (last && last.i === cur.i) break
          break
        }
        const line = buf.subarray(c.offset, nl).toString('utf8').trim()
        const bytes = nl + 1 - c.offset
        if (!line) { c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); continue }
        let rec = null
        try { rec = JSON.parse(line) } catch { rec = null }
        if (!rec) { c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); continue }
        const age = now() - Date.parse(rec.created_at || '')
        let res = null
        let err = null
        try {
          if (typeof o.onBeforeSend === 'function') {
            const hook = await o.onBeforeSend(rec)
            if (hook && hook.held) {
              await routeToHeld(rec, hook.reason || 'E_VERSION_MISMATCH')
              c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
            }
          }
          res = await send(rec)
        } catch (e) { err = e }
        let status = res && res.status !== undefined ? Number(res.status) : NaN
        let cls = null
        if (!err) {
          if (Number.isFinite(status) && status >= 200 && status < 300) {
            c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
          }
          if (res && res.held === true) {
            await routeToHeld(rec, (res && res.reason) || 'E_VERSION_MISMATCH')
            c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
          }
          if (res && res.errorClass) cls = classifyError({ errorClass: res.errorClass }, status)
          else if (Number.isFinite(status) && status > 0) cls = classifyError(null, status)
          else cls = classifyError(res) || (status === 0 ? 'timeout' : 'timeout')
        } else {
          cls = classifyError(err) || 'timeout'
        }
        // version 不匹配：写 held（不占队头），释放 outbox 游标继续处理后续记录。
        if (cls === 'version') {
          await routeToHeld(rec, (err && (err.message || err.code)) || (res && (res.error || res.reason)) || 'E_VERSION_MISMATCH')
          c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
        }
        // 4xx：408/429 已在 classifyError 归为 timeout 走重试；其余永久 4xx 直接 dead，前进游标不重试。
        if (cls === 'http-4xx') {
          appendDead(rec, 'http ' + (Number.isFinite(status) && status > 0 ? status : 400), 'http-4xx', Number.isFinite(status) && status > 0 ? status : undefined)
          c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
        }
        // timeout / refused / 5xx：退避重试（不推进游标）。
        const n = Number(rec.attempts || 0) + 1
        if (Number.isFinite(age) && age > o.windowMs) {
          appendDead(rec, 'window-expired after ' + n + ' attempts (' + cls + ')', cls, Number.isFinite(status) && status > 0 ? status : undefined)
          c = { shard: c.shard, offset: c.offset + bytes }; writeCursor(c); attempt = 0; continue
        }
        const delay = backoffDelay(cls, attempt, o)
        attempt += 1
        log('warn', 'outbox retry in ' + delay + 'ms [' + cls + ']: ' + String((err && err.message) || (res && res.error) || cls))
        schedule(delay)
        return
      }
      reclaim(c)
    } finally { running = false }
  }

  function reclaim(c) {
    try {
      const list = shards()
      if (list.length <= 1) return
      const keep = new Set(list.slice(-Math.max(1, o.keepShards)).map((s) => s.i))
      keep.add(c.shard)
      for (const sh of list) {
        if (sh.i >= c.shard) continue
        if (keep.has(sh.i)) continue
        fs.rmSync(path.join(dir, sh.name), { force: true })
      }
    } catch (e) { log('warn', 'outbox reclaim failed: ' + String((e && e.message) || e)) }
  }

  function kick(delay) { schedule(delay == null ? 0 : delay) }
  function stop() { stopped = true; if (timer) { clearTimeout(timer); timer = null } }
  return { dir, append, kick, drain, scan, stop, readCursor, shards }
}
