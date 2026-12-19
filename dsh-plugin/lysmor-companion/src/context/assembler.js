/** 上下文装配器（依赖注入，无 IO、无宿主、无网络）。
 *
 *  createAssembler({ fetchL1, fetchL2, recall, now, ... })：
 *  - L1 每会话冻结，并发去重；invalidateL1/noteCompaction 后下次重取。
 *  - prefetch 键为 ${session}|${turn}|${hash}，带规范化文本二次校验、TTL 与 LRU；
 *    命中即消费并删除，entry 的 invalidated/token 防止超时后的晚到结果进入缓存。
 *  - assembleStep 整步共享一个 deadline（与 elapsedMs 用同一时钟，默认真实单调时钟），
 *    L1/prefetch/live 都只能使用剩余预算；只在 turn 第一步取召回，成功结果按 turn 缓存复用，
 *    失败/超时不缓存，同 turn 下一步会重试；召回失败与空结果注入不同文案。
 *  - 任何内部失败都不抛，降级为可用文本并置 degraded=true。
 */
import { assembleL2, fitL1 } from './budget.js'
import { contextText } from '../exposure/context.js'
import { RENDER_IDS } from '../exposure/renderers/ids.js'

const PREFETCH_TTL_MS = 30000

function realNow () {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
      return performance.now()
    }
  } catch {}
  try { return Date.now() } catch { return 0 }
}

function safeString (value) {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    try { return String(value) } catch { return '' }
  }
  return ''
}

function keyOf (value) {
  if (typeof value === 'string') return value
  if (value == null) return ''
  try { return String(value) } catch { return '' }
}

function turnKeyOf (value) {
  const s = keyOf(value)
  return s === '' ? 'na' : s
}

/** partialText 规范化：NFKC、去首尾空白、连续空白压一格、小写。 */
export function normalizePartialText (text) {
  const s = safeString(text)
  try {
    return s.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()
  } catch {
    return s.trim().replace(/\s+/g, ' ').toLowerCase()
  }
}

/** FNV-1a 32bit，8 位 hex。仅作快速索引，命中时还会比较规范化全文。 */
export function hashPartialText (text) {
  const s = normalizePartialText(text)
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** 压缩事件识别：type/reason 含 compact（大小写不敏感），兼容 data/payload 的 reason 或字符串。 */
export function isCompactionEvent (event) {
  if (!event || typeof event !== 'object') return false
  try {
    if (typeof event.type === 'string' && /compact/i.test(event.type)) return true
    const candidates = [event.reason]
    if (typeof event.data === 'string') candidates.push(event.data)
    else if (event.data && typeof event.data === 'object') candidates.push(event.data.reason)
    if (event.payload && typeof event.payload === 'object') candidates.push(event.payload.reason)
    for (const reason of candidates) {
      if (typeof reason === 'string' && /compact/i.test(reason)) return true
    }
  } catch {}
  return false
}

function isObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function invoke (fn, args) {
  if (typeof fn !== 'function') return Promise.reject(new Error('callback missing'))
  try {
    return Promise.resolve(fn(...args))
  } catch (error) {
    return Promise.reject(error)
  }
}

/** 并发等待 promises；超时不取消底层任务，也不会留下未处理拒绝。 */
function raceSettled (promises, timeoutMs) {
  return new Promise((resolve) => {
    const results = new Array(promises.length).fill(null)
    let remaining = promises.length
    let done = false
    let timer = null
    const finish = (timedOut) => {
      if (done) return
      done = true
      if (timer !== null) clearTimeout(timer)
      resolve({ timedOut, results: results.slice() })
    }
    if (remaining === 0) {
      finish(false)
      return
    }
    const raw = Number(timeoutMs)
    if (Number.isFinite(raw)) {
      const ms = Math.max(0, raw)
      timer = setTimeout(() => finish(true), ms)
    }
    promises.forEach((p, index) => {
      Promise.resolve(p).then(
        (value) => {
          results[index] = { ok: true, value }
          remaining--
          if (remaining === 0) finish(false)
        },
        (error) => {
          results[index] = { ok: false, error }
          remaining--
          if (remaining === 0) finish(false)
        },
      )
    })
  })
}

function normalizeRecallResult (value) {
  if (value == null) return { ok: false, items: [] }
  if (Array.isArray(value)) return { ok: true, items: value.slice() }
  if (typeof value === 'object') {
    try {
      if (value.ok === false || value.error) return { ok: false, items: [] }
      if (Array.isArray(value.lines)) return { ok: true, items: value.lines.slice() }
      if (typeof value.lines === 'string') {
        return value.lines === '' ? { ok: true, items: [] } : { ok: true, items: [value.lines] }
      }
      if (Array.isArray(value.items)) return { ok: true, items: value.items.slice() }
      if (value.ok === true) return { ok: true, items: [] }
      return { ok: false, items: [] }
    } catch {
      return { ok: false, items: [] }
    }
  }
  return { ok: false, items: [] }
}

function memoryTextOf (item) {
  if (typeof item === 'string') return item
  if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') {
    return safeString(item)
  }
  if (item && typeof item === 'object') {
    const value = item.text !== undefined ? item.text
      : item.content !== undefined ? item.content
        : item.line !== undefined ? item.line : ''
    return safeString(value)
  }
  return ''
}

function buildMemories (recallState, l2Data) {
  if (!recallState || recallState.ok !== true) {
    return { items: [contextText('ctx.assembler.degrade.memory-short', {}, { noAudit: true })], entryIds: [RENDER_IDS.memoryDegrade, RENDER_IDS.memoryDegradeFull] }
  }
  const items = Array.isArray(recallState.items) ? recallState.items : []
  const hasRecall = items.some((it) => memoryTextOf(it).trim() !== '')
  const baseRaw = l2Data && l2Data.memories
  const base = Array.isArray(baseRaw) ? baseRaw.slice()
    : typeof baseRaw === 'string' && baseRaw.trim() ? [baseRaw] : []
  if (hasRecall) return { items: items.concat(base), entryIds: [] }
  return { items: base.concat([contextText('ctx.assembler.memory-none', {}, { noAudit: true })]), entryIds: [RENDER_IDS.memoryNone] }
}

/** M4-1c（M-7）：拆出 memory 只承载召回 items；基础记忆摘要单独走 memoryBase 段，互不挤占。
 *  旧调用方没有 memoryBase 字段时仍走 buildMemories，保持旧行为（召回+基础同段）。 */
function buildRecallOnly (recallState) {
  if (!recallState || recallState.ok !== true) {
    return { items: [contextText('ctx.assembler.degrade.memory-short', {}, { noAudit: true })], entryIds: [RENDER_IDS.memoryDegrade, RENDER_IDS.memoryDegradeFull] }
  }
  const items = Array.isArray(recallState.items) ? recallState.items : []
  const hasRecall = items.some((it) => memoryTextOf(it).trim() !== '')
  return hasRecall ? { items: items.slice(), entryIds: [] } : { items: [contextText('ctx.assembler.memory-none', {}, { noAudit: true })], entryIds: [RENDER_IDS.memoryNone] }
}

export function createAssembler (deps = {}) {
  const options = deps && typeof deps === 'object' ? deps : {}
  const fetchL1 = options.fetchL1
  const fetchL2 = options.fetchL2
  const recall = options.recall
  const clock = typeof options.now === 'function' ? options.now : realNow
  const stepBudgetMs = Number.isFinite(Number(options.stepBudgetMs)) ? Math.max(0, Number(options.stepBudgetMs)) : 300
  const prefetchBudgetMs = Number.isFinite(Number(options.prefetchBudgetMs)) ? Math.max(0, Number(options.prefetchBudgetMs)) : 800
  const maxPrefetch = Math.max(1, Math.floor(Number.isFinite(Number(options.maxPrefetch)) ? Number(options.maxPrefetch) : 16))
  const prefetchTtlMs = Number.isFinite(Number(options.prefetchTtlMs)) && Number(options.prefetchTtlMs) >= 0
    ? Number(options.prefetchTtlMs)
    : PREFETCH_TTL_MS

  const readClock = () => {
    try {
      const n = Number(clock())
      return Number.isFinite(n) ? n : 0
    } catch { return 0 }
  }

  const statsState = {
    prefetchHits: 0,
    prefetchMisses: 0,
    liveFetches: 0,
    recallCached: 0,
    recallFailed: 0,
    l1Refetches: 0,
  }
  const l1Cache = new Map()
  const l1Inflight = new Map()
  const l1FetchCounts = new Map()
  const prefetchCache = new Map()
  const turnCache = new Map()

  function snapshotOf (record, cached) {
    return {
      persona: record.persona,
      contract: record.contract,
      text: record.text,
      chars: record.chars,
      cached,
      fetchedAt: record.fetchedAt,
      entryIds: Array.isArray(record.entryIds) ? record.entryIds.slice() : [],
    }
  }

  function emptyL1 (cached) {
    return { persona: '', contract: '', text: '', chars: 0, cached: !!cached, fetchedAt: readClock(), entryIds: [] }
  }

  function getL1Internal (session) {
    const sid = keyOf(session)
    const cached = l1Cache.get(sid)
    if (cached) return Promise.resolve({ snapshot: snapshotOf(cached, true), failed: false })
    const inflight = l1Inflight.get(sid)
    if (inflight) {
      return inflight.promise.then((record) => {
        if (!record) return { snapshot: emptyL1(false), failed: true }
        return { snapshot: snapshotOf(record, true), failed: false }
      })
    }
    if (typeof fetchL1 !== 'function') {
      return Promise.resolve({ snapshot: emptyL1(false), failed: true })
    }
    const prevCount = l1FetchCounts.get(sid) || 0
    l1FetchCounts.set(sid, prevCount + 1)
    if (prevCount > 0) statsState.l1Refetches++
    const token = { sid }
    const entry = { token }
    entry.promise = invoke(fetchL1, [session]).then((raw) => {
      try {
        if (!isObject(raw)) {
          if (l1Inflight.get(sid) === entry) l1Inflight.delete(sid)
          return null
        }
        const persona = safeString(raw.persona)
        const contract = safeString(raw.contract)
        let fit = { text: '', chars: 0, truncated: false }
        try { fit = fitL1({ persona, contract }) } catch {}
        let entryIds = Array.isArray(raw.entryIds) ? raw.entryIds.filter((x) => typeof x === 'string' && x) : []
        if (!entryIds.length) {
          if (persona) entryIds.push(RENDER_IDS.personaCard)
          if (contract) entryIds.push(RENDER_IDS.usageRules)
        }
        const record = {
          persona,
          contract,
          text: fit.text,
          chars: fit.chars,
          fetchedAt: readClock(),
          entryIds,
        }
        if (l1Inflight.get(sid) === entry) {
          l1Cache.set(sid, record)
          l1Inflight.delete(sid)
        }
        return record
      } catch {
        if (l1Inflight.get(sid) === entry) l1Inflight.delete(sid)
        return null
      }
    }, () => {
      if (l1Inflight.get(sid) === entry) l1Inflight.delete(sid)
      return null
    })
    l1Inflight.set(sid, entry)
    return entry.promise.then((record) => {
      if (!record) return { snapshot: emptyL1(false), failed: true }
      return { snapshot: snapshotOf(record, false), failed: false }
    })
  }

  function getL1 (session) {
    return getL1Internal(session).then((r) => r.snapshot, () => emptyL1(false))
  }

  function invalidateL1 (session) {
    const sid = keyOf(session)
    l1Cache.delete(sid)
    l1Inflight.delete(sid)
  }

  function noteCompaction (session) {
    invalidateL1(session)
  }

  function invalidatePrefetchEntry (entry) {
    if (!entry) return
    entry.invalidated = true
    const current = prefetchCache.get(entry.key)
    if (current === entry) prefetchCache.delete(entry.key)
  }

  function purgeExpiredPrefetch (nowValue) {
    const now = nowValue === undefined ? readClock() : nowValue
    for (const [key, entry] of Array.from(prefetchCache.entries())) {
      if (!entry || entry.invalidated || entry.expiresAt <= now) {
        if (entry) entry.invalidated = true
        prefetchCache.delete(key)
      }
    }
  }

  /** 新 turn 到来时作废同会话的旧 turn 预取：不再可供命中，晚到结果也不得落入可用缓存。 */
  function invalidateOtherTurnPrefetches (sid, turn) {
    for (const [key, entry] of Array.from(prefetchCache.entries())) {
      if (entry && entry.sid === sid && entry.turn !== turn) {
        entry.invalidated = true
        prefetchCache.delete(key)
      }
    }
  }

  function finalizePrefetch (entry, result) {
    try {
      const now = readClock()
      const current = prefetchCache.get(entry.key)
      if (entry.invalidated || now >= entry.expiresAt) {
        entry.invalidated = true
        entry.settled = true
        if (current === entry) prefetchCache.delete(entry.key)
        return null
      }
      if (result == null) {
        entry.settled = true
        entry.result = null
        if (current === entry) prefetchCache.delete(entry.key)
        return null
      }
      // 未被消费的条目必须仍在缓存中且是同一个 token；被消费的条目只把结果交给等待者，不再回写缓存。
      if (!entry.consumed && current !== entry) {
        entry.invalidated = true
        entry.settled = true
        return null
      }
      entry.settled = true
      entry.result = result
      return result
    } catch {
      return null
    }
  }

  function runPrefetch (entry, session, text, hash) {
    const ctx = { phase: 'prefetch', partialText: text, hash, turn: entry.turn }
    const pL2 = invoke(fetchL2, [session, ctx])
    const pRecall = invoke(recall, [session, text])
    return raceSettled([pL2, pRecall], prefetchBudgetMs).then((race) => {
      if (race.timedOut) return null
      const l2Res = race.results[0]
      const recallRes = race.results[1]
      if (!l2Res || !l2Res.ok || !isObject(l2Res.value)) return null
      if (!recallRes || !recallRes.ok || recallRes.value == null) return null
      const norm = normalizeRecallResult(recallRes.value)
      if (!norm.ok) return null
      return {
        l2: l2Res.value,
        recall: { ok: true, items: norm.items.slice() },
        recallFailed: false,
        normalizedText: entry.normalizedText,
      }
    }).catch(() => null).then((result) => finalizePrefetch(entry, result))
  }

  function prefetch (args) {
    try {
      const opts = args && typeof args === 'object' ? args : {}
      const session = opts.session
      const sid = keyOf(session)
      const turn = turnKeyOf(opts.turn)
      const text = safeString(opts.partialText)
      const normalizedText = normalizePartialText(text)
      const hash = hashPartialText(text)
      const key = sid + '|' + turn + '|' + hash
      const now = readClock()
      purgeExpiredPrefetch(now)
      const existing = prefetchCache.get(key)
      if (existing && !existing.invalidated && existing.expiresAt > now) {
        if (existing.normalizedText === normalizedText) {
          prefetchCache.delete(key)
          prefetchCache.set(key, existing)
          return { hash, promise: existing.promise }
        }
        invalidatePrefetchEntry(existing)
      }
      const entry = {
        key,
        sid,
        turn,
        hash,
        normalizedText,
        token: {},
        createdAt: now,
        expiresAt: now + prefetchTtlMs,
        consumed: false,
        invalidated: false,
        settled: false,
        result: null,
        promise: null,
      }
      const promise = runPrefetch(entry, session, text, hash)
      entry.promise = promise
      prefetchCache.set(key, entry)
      while (prefetchCache.size > maxPrefetch) {
        const oldestKey = prefetchCache.keys().next().value
        if (oldestKey === undefined) break
        const oldest = prefetchCache.get(oldestKey)
        prefetchCache.delete(oldestKey)
        if (oldest) oldest.invalidated = true
      }
      return { hash, promise }
    } catch {
      return { hash: '00000000', promise: Promise.resolve(null) }
    }
  }

  function clearOtherTurns (sid, keepKey) {
    for (const [key, entry] of Array.from(turnCache.entries())) {
      if (key !== keepKey && entry && entry.sid === sid) turnCache.delete(key)
    }
  }

  function rememberTurn (key, entry) {
    const sid = entry.sid
    for (const k of Array.from(turnCache.keys())) {
      const old = turnCache.get(k)
      if (k !== key && old && old.sid === sid) turnCache.delete(k)
    }
    turnCache.set(key, entry)
  }

  async function assembleStep (args) {
    const startedAt = readClock()
    const deadline = startedAt + stepBudgetMs
    const remainingMs = () => deadline - readClock()
    let degraded = false
    let recallSource = 'none'
    let recallFailed = false
    let l1Text = ''
    let l2Data = {}
    let l1EntryIds = []
    let recallContextIds = []
    let recallState = { ok: false, items: [] }
    let failureRecorded = false
    const recordRecallFailure = () => {
      statsState.recallFailed++
      failureRecorded = true
    }
    try {
      const opts = args && typeof args === 'object' ? args : {}
      const session = opts.session
      const sid = keyOf(session)
      const turn = turnKeyOf(opts.turn)
      const rawStep = Number(opts.step)
      const stepNo = Number.isFinite(rawStep) && rawStep >= 1 ? Math.floor(rawStep) : 1
      const partialText = safeString(opts.partialText)
      const liveText = safeString(opts.liveText)
      const hash = hashPartialText(partialText)
      const normalizedText = normalizePartialText(partialText)
      const turnKey = sid + '|' + turn
      clearOtherTurns(sid, turnKey)
      invalidateOtherTurnPrefetches(sid, turn)

      if (opts.compaction) noteCompaction(session)

      // 先取 L1，同样受整步 deadline 约束。
      let l1Got = { snapshot: emptyL1(false), failed: true }
      const l1Remaining = remainingMs()
      if (l1Remaining > 0) {
        const l1Race = await raceSettled([getL1Internal(session)], l1Remaining)
        const l1Res = l1Race.results[0]
        if (!l1Race.timedOut && l1Res && l1Res.ok && l1Res.value) {
          l1Got = l1Res.value
        } else {
          degraded = true
        }
      } else {
        degraded = true
      }
      if (l1Got.failed) degraded = true
      l1Text = l1Got.snapshot && typeof l1Got.snapshot.text === 'string' ? l1Got.snapshot.text : ''
      l1EntryIds = Array.isArray(l1Got.snapshot && l1Got.snapshot.entryIds) ? l1Got.snapshot.entryIds.slice() : []

      const cachedTurn = stepNo > 1 ? turnCache.get(turnKey) : null
      if (cachedTurn && cachedTurn.recall && cachedTurn.recall.ok === true) {
        // 第 2..N 步：只复用成功的召回结果；L2 其余状态每步在剩余预算内重建。
        statsState.recallCached++
        recallSource = 'step-cache'
        recallState = {
          ok: true,
          items: Array.isArray(cachedTurn.recall.items) ? cachedTurn.recall.items.slice() : [],
        }
        recallFailed = false
        const rem = remainingMs()
        if (rem > 0) {
          const fresh = await raceSettled(
            [invoke(fetchL2, [session, { phase: 'live', partialText, liveText, hash, turn, step: stepNo, reuseRecall: true }])],
            rem,
          )
          const l2Res = fresh.results[0]
          if (!fresh.timedOut && l2Res && l2Res.ok && isObject(l2Res.value)) {
            l2Data = l2Res.value
            cachedTurn.l2 = l2Data
          } else {
            degraded = true
            l2Data = isObject(cachedTurn.l2) ? cachedTurn.l2 : {}
          }
        } else {
          degraded = true
          l2Data = isObject(cachedTurn.l2) ? cachedTurn.l2 : {}
        }
      } else {
        let resolved = false
        if (stepNo === 1) {
          purgeExpiredPrefetch()
          const pfKey = sid + '|' + turn + '|' + hash
          let pfEntry = prefetchCache.get(pfKey)
          if (pfEntry && (pfEntry.invalidated || pfEntry.expiresAt <= readClock() || pfEntry.normalizedText !== normalizedText)) {
            pfEntry = null
          }
          if (pfEntry) {
            // 命中即消费：先从缓存移除并标记 consumed，再等待它的 promise（一次性）。
            prefetchCache.delete(pfKey)
            pfEntry.consumed = true
            const rem = remainingMs()
            if (rem <= 0) {
              invalidatePrefetchEntry(pfEntry)
              statsState.prefetchMisses++
              recordRecallFailure()
              recallSource = 'failed'
              recallFailed = true
              recallState = { ok: false, items: [] }
              degraded = true
              resolved = true
            } else {
              const race = await raceSettled([pfEntry.promise], rem)
              const res = race.results[0]
              if (!race.timedOut && res && res.ok && res.value != null) {
                statsState.prefetchHits++
                recallSource = 'prefetch'
                l2Data = isObject(res.value.l2) ? res.value.l2 : {}
                recallState = res.value.recall && res.value.recall.ok === true
                  ? { ok: true, items: Array.isArray(res.value.recall.items) ? res.value.recall.items.slice() : [] }
                  : { ok: false, items: [] }
                recallFailed = recallState.ok !== true
                if (recallFailed) {
                  degraded = true
                } else {
                  rememberTurn(turnKey, { sid, recall: recallState, l2: l2Data })
                }
                resolved = true
              } else {
                statsState.prefetchMisses++
                if (race.timedOut) {
                  // 整步预算耗尽：作废该 entry，晚到的预取完成时 finalize 会返回 null 且不进缓存。
                  invalidatePrefetchEntry(pfEntry)
                  recordRecallFailure()
                  recallSource = 'failed'
                  recallFailed = true
                  recallState = { ok: false, items: [] }
                  degraded = true
                  resolved = true
                }
                // 非超时且返回 null：预算未耗尽则回退 live（只用剩余预算）。
              }
            }
          } else {
            statsState.prefetchMisses++
          }
        }

        if (!resolved) {
          const rem = remainingMs()
          if (rem <= 0) {
            recordRecallFailure()
            recallSource = 'failed'
            recallFailed = true
            recallState = { ok: false, items: [] }
            degraded = true
          } else {
            statsState.liveFetches++
            const recallText = liveText !== '' ? liveText : partialText
            const liveCtx = { phase: 'live', partialText, liveText, hash, turn, step: stepNo }
            const race = await raceSettled(
              [
                invoke(fetchL2, [session, liveCtx]),
                invoke(recall, [session, recallText]),
              ],
              rem,
            )
            const l2Res = race.results[0]
            const recallRes = race.results[1]
            if (race.timedOut) {
              recordRecallFailure()
              recallSource = 'failed'
              recallFailed = true
              recallState = { ok: false, items: [] }
              degraded = true
              l2Data = l2Res && l2Res.ok && isObject(l2Res.value) ? l2Res.value : {}
            } else {
              if (l2Res && l2Res.ok && isObject(l2Res.value)) {
                l2Data = l2Res.value
              } else {
                l2Data = {}
                degraded = true
              }
              let norm = { ok: false, items: [] }
              if (recallRes && recallRes.ok) norm = normalizeRecallResult(recallRes.value)
              if (norm.ok) {
                recallState = { ok: true, items: norm.items }
                recallFailed = false
                recallSource = 'live'
                rememberTurn(turnKey, { sid, recall: recallState, l2: l2Data })
              } else {
                recordRecallFailure()
                recallState = { ok: false, items: [] }
                recallFailed = true
                recallSource = 'failed'
                degraded = true
              }
            }
          }
        }
      }
    } catch {
      degraded = true
      if (!failureRecorded) recordRecallFailure()
      recallFailed = true
      if (recallSource === 'none') recallSource = 'failed'
      recallState = { ok: false, items: [] }
    }

    let l2Assembled
    const l2Source = l2Data && typeof l2Data === 'object' ? l2Data : {}
    const hasMemoryBase = Object.prototype.hasOwnProperty.call(l2Source, 'memoryBase')
    try {
      const recallBuilt = hasMemoryBase ? buildRecallOnly(recallState) : buildMemories(recallState, l2Source)
      recallContextIds = Array.isArray(recallBuilt.entryIds) ? recallBuilt.entryIds.slice() : []
      l2Assembled = assembleL2({
        life: l2Source.life ?? '',
        relation: l2Source.relation ?? '',
        moment: l2Source.moment ?? '',
        memories: recallBuilt.items,
        memoryBase: hasMemoryBase ? (l2Source.memoryBase ?? '') : '',
        callState: l2Source.callState ?? '',
        note: l2Source.note ?? '',
        interjection: l2Source.interjection ?? '',
      })
    } catch {
      degraded = true
      recallContextIds = [RENDER_IDS.memoryDegradeFull, RENDER_IDS.memoryDegrade]
      l2Assembled = {
        text: contextText('ctx.assembler.degrade.memory', {}, { noAudit: true }),
        chars: 0,
        contentChars: 0,
        sections: { life: '', relation: '', moment: '', memory: contextText('ctx.assembler.degrade.memory-short', {}, { noAudit: true }), memoryBase: '', callState: '', note: '', interjection: '' },
        dropped: [],
        truncated: false,
        entryIds: [RENDER_IDS.memoryDegradeFull, RENDER_IDS.memoryDegrade],
      }
      l2Assembled.chars = Array.from(l2Assembled.text).length
      l2Assembled.contentChars = Array.from(l2Assembled.sections.memory).length
    }

    const l1Ids = l1EntryIds.slice()
    const l2Ids = []
    const addL2 = (id) => { if (typeof id === 'string' && id && !l2Ids.includes(id)) l2Ids.push(id) }
    for (const id of (Array.isArray(l2Assembled.entryIds) ? l2Assembled.entryIds : [])) addL2(id)
    for (const id of recallContextIds) addL2(id)
    for (const id of (Array.isArray(l2Source.entryIds) ? l2Source.entryIds : [])) addL2(id)
    const l1Out = { text: l1Text, chars: Array.from(l1Text).length, entryIds: l1Ids }
    const l2Out = {
      text: l2Assembled.text,
      chars: Array.from(l2Assembled.text).length,
      contentChars: typeof l2Assembled.contentChars === 'number'
        ? l2Assembled.contentChars
        : Array.from(l2Assembled.text).length,
      sections: l2Assembled.sections,
      dropped: l2Assembled.dropped,
      entryIds: l2Ids,
    }
    let text = ''
    if (l1Out.text && l2Out.text) text = l1Out.text + '\n\n' + l2Out.text
    else text = l1Out.text || l2Out.text || ''
    let elapsedMs = 0
    try {
      const delta = readClock() - startedAt
      elapsedMs = Number.isFinite(delta) && delta > 0 ? delta : 0
    } catch { elapsedMs = 0 }
    const combinedIds = []
    for (const id of l1Out.entryIds) if (!combinedIds.includes(id)) combinedIds.push(id)
    for (const id of l2Out.entryIds) if (!combinedIds.includes(id)) combinedIds.push(id)
    return {
      text,
      l1: l1Out,
      l2: l2Out,
      entryIds: combinedIds,
      recallSource,
      recallFailed,
      elapsedMs,
      degraded,
    }
  }

  function stats () {
    return { ...statsState }
  }

  function evict (session) {
    try {
      const sid = keyOf(session)
      l1Cache.delete(sid)
      l1Inflight.delete(sid)
      l1FetchCounts.delete(sid)
      for (const [key, entry] of Array.from(prefetchCache.entries())) {
        if (entry && entry.sid === sid) {
          entry.invalidated = true
          prefetchCache.delete(key)
        }
      }
      for (const [key, entry] of Array.from(turnCache.entries())) {
        if (key.startsWith(sid + '|') || (entry && entry.sid === sid)) turnCache.delete(key)
      }
    } catch {}
  }

  return {
    getL1,
    invalidateL1,
    noteCompaction,
    isCompactionEvent,
    prefetch,
    assembleStep,
    stats,
    evict,
  }
}
