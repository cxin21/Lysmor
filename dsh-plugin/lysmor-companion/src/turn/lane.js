/** 双线（W/T）通话旁路线载体探针与运行时（M3-2；设计 §5.4、§4.7 X7、§8 S-17..S-20、§6 F-18/F-19）。
 *
 * 纯模块 + 依赖注入：不接线 index.js/client.js/pre-step/speechGate，无 IO、无网络、无全局状态。
 * - probeCarriers：按 O1 → O2 → O3 → O4 选择 T 载体，输出 5 项检查与失败原因；检查抛错不抛出。
 * - decideLane：回答归属的纯判定（长工具时 W 仍持有指令，answerBy 交给 T）。
 * - createTalkLane：幂等创建/复用 T、限制工具、组装四段上下文、调用 sendTalk、挂断清理、
 *   每步重建契约段并在 compaction 后按需重注入。所有 adapter 调用都允许同步或 Promise。
 */
import { assembleTalkContext, charLength } from '../context/budget.js'
import { EXPOSURE_MANIFEST } from '../exposure/index.js'
import { compileRule } from '../exposure/compile.js'

export const CARRIERS = Object.freeze(['O1', 'O2', 'O3', 'O4'])

/** 通话线固定契约（≤200 字）。 */
export const TALK_CONTRACT = compileRule(EXPOSURE_MANIFEST, 'rule.talk.contract')

const CHECK_IDS = Object.freeze(['capability', 'isolation', 'restrict', 'lifecycle', 'writebackExempt'])
const SELECTABLE = Object.freeze(['O1', 'O2', 'O3'])
const PROBE_PARENT = '__lysmor_talk_probe__'
const DEFAULT_MAX_TOKENS = 160
const DEFAULT_FIRST_AUDIO_BUDGET_MS = 1200
const DEFAULT_LONG_TOOL_MS = 5000
const WRITEBACK_DETAIL = 'T 使用独立 talkId，由 lane 的映射与 isTalk 识别，不按 bound 会话写回'
// 仅用于映射存储没有 claim/release 时为共享同一 store 的 lane 串行化创建（键是注入的 store 对象）。
const STORE_LOCKS = new WeakMap()

function isThenable (value) {
  return value != null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function'
}

function maybe (value, fn) {
  if (isThenable(value)) return Promise.resolve(value).then(fn)
  return fn(value)
}

function safeCall (fn) {
  try {
    const value = fn()
    if (isThenable(value)) {
      return Promise.resolve(value).then(
        (v) => ({ ok: true, value: v }),
        (error) => ({ ok: false, error }),
      )
    }
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error }
  }
}

function errText (error) {
  try {
    if (error && typeof error === 'object' && error.message !== undefined) return String(error.message)
    if (error === undefined) return 'unknown'
    return String(error)
  } catch {
    return 'unknown'
  }
}

function safeText (value) {
  if (typeof value === 'string') return value
  if (value == null) return ''
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    try { return String(value) } catch { return '' }
  }
  return ''
}

function idOf (value) {
  if (typeof value === 'string') return value || null
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (value && typeof value === 'object') {
    const candidates = [value.id, value.sessionId, value.talkSessionId, value.talkId, value.key, value.session && value.session.id]
    for (const candidate of candidates) {
      const id = idOf(candidate)
      if (id) return id
    }
  }
  return null
}

function sessionKey (value) {
  try {
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'bigint') return String(value)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const id = idOf(value)
      return id || ''
    }
  } catch { /* 坏输入按无效处理 */ }
  return ''
}

function cloneChecks (checks) {
  return checks.map((c) => ({ id: c.id, ok: !!c.ok, detail: c.detail }))
}

function failedChecks (detail) {
  return CHECK_IDS.map((id) => ({
    id,
    ok: id === 'writebackExempt',
    detail: id === 'writebackExempt' ? WRITEBACK_DETAIL : detail,
  }))
}

function o4FromError (error) {
  const detail = '探针异常: ' + errText(error)
  return { carrier: 'O4', checks: failedChecks(detail), fallback: true, reasons: [detail], orphans: [] }
}

function withStoreLock (store, session, fn) {
  if (!store || (typeof store !== 'object' && typeof store !== 'function')) return fn()
  let sessions = STORE_LOCKS.get(store)
  if (!sessions) {
    sessions = new Map()
    STORE_LOCKS.set(store, sessions)
  }
  const active = sessions.get(session)
  if (active) {
    return Promise.resolve(active.promise).then(
      () => withStoreLock(store, session, fn),
      () => withStoreLock(store, session, fn),
    )
  }
  const slot = { promise: null }
  const release = () => {
    if (sessions.get(session) === slot) sessions.delete(session)
  }
  let out
  try {
    out = fn()
  } catch (error) {
    release()
    throw error
  }
  if (isThenable(out)) {
    slot.promise = Promise.resolve(out).then(
      (value) => { release(); return value },
      (error) => { release(); throw error },
    )
    sessions.set(session, slot)
    return slot.promise
  }
  release()
  return out
}

function interpretProbeResult (value) {
  if (typeof value === 'boolean') {
    return { given: true, ok: value === true, detail: value ? 'probe 通过' : 'probe 未通过' }
  }
  if (value && typeof value === 'object') {
    // 仅显式 true 或 { ok: true } 才算通过；{}、{error} 等一律按未通过处理。
    const okValue = value.ok === true
    let detail = ''
    if (typeof value.detail === 'string') detail = value.detail
    else if (typeof value.reason === 'string') detail = value.reason
    else if (typeof value.error === 'string') detail = 'probe 返回错误: ' + value.error
    else if (value.error) detail = 'probe 返回错误但缺少显式 ok:true'
    else if (!okValue) detail = 'probe 结果未显式通过（需 true 或 {ok:true}）'
    else detail = 'probe 通过'
    return { given: true, ok: okValue, detail }
  }
  if (value === undefined || value === null) return { given: false }
  return { given: true, ok: false, detail: 'probe 返回非显式结果，按未通过处理' }
}

function methodNameFor (carrier) {
  if (carrier === 'O1') return 'forkSide'
  if (carrier === 'O2') return 'createSession'
  if (carrier === 'O3') return 'subagentCreate'
  return ''
}

function creatorFor (adapter, carrier) {
  const method = methodNameFor(carrier)
  if (!method || adapter == null) return null
  try {
    if (typeof adapter[method] === 'function') return (args) => adapter[method](args)
    const unified = adapter.createTalk
    if (unified && typeof unified === 'object') {
      if (typeof unified[method] === 'function') return (args) => unified[method](args)
      if (unified.carriers && typeof unified.carriers[method] === 'function') return (args) => unified.carriers[method](args)
    } else if (typeof unified === 'function') {
      return (args) => unified({ kind: method, ...args })
    }
  } catch { return null }
  return null
}

function talkCreateArgs (session) {
  return {
    parentSession: session,
    origin: 'side',
    meta: { parentSession: session, probe: true },
  }
}

function collectDirectProbes (adapter, carrier) {
  const direct = {}
  let hasProbe = false
  try { hasProbe = adapter != null && typeof adapter.probe === 'function' } catch { hasProbe = false }
  function step (index) {
    if (index >= CHECK_IDS.length) return direct
    const kind = CHECK_IDS[index]
    if (!hasProbe) return step(index + 1)
    return maybe(safeCall(() => adapter.probe({ kind, carrier })), (res) => {
      if (!res.ok) {
        direct[kind] = { given: true, ok: false, detail: 'probe 抛错: ' + errText(res.error) }
      } else {
        const parsed = interpretProbeResult(res.value)
        direct[kind] = parsed.given ? parsed : { given: false }
      }
      return step(index + 1)
    })
  }
  return maybe(step(0), () => direct)
}

function attemptCreate (creator, args) {
  if (typeof creator !== 'function') {
    return { attempted: false, ok: false, id: null, value: undefined, error: null }
  }
  return maybe(safeCall(() => creator(args)), (res) => {
    if (!res.ok) return { attempted: true, ok: false, id: null, value: undefined, error: res.error }
    const value = res.value
    if (value && typeof value === 'object' && value.ok === false) {
      return { attempted: true, ok: false, id: null, value, error: new Error(typeof value.error === 'string' ? value.error : '创建返回失败') }
    }
    const id = idOf(value)
    if (!id) return { attempted: true, ok: false, id: null, value, error: new Error('创建结果缺少会话 id') }
    return { attempted: true, ok: true, id, value, error: null }
  })
}

function sameId (a, b) {
  if (a === undefined || a === null || a === '' || b === undefined || b === null || b === '') return false
  try { return String(a) === String(b) } catch { return false }
}

function classifySessionMeta (value, expected) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'none' }
  const layers = [value]
  const nested = value.session && typeof value.session === 'object' && !Array.isArray(value.session) ? value.session : null
  if (nested) layers.push(nested)
  const metas = []
  for (const layer of layers) {
    if (layer.meta && typeof layer.meta === 'object' && !Array.isArray(layer.meta)) metas.push(layer.meta)
  }
  const origins = []
  for (const layer of layers) if (layer.origin !== undefined) origins.push(layer.origin)
  for (const meta of metas) if (meta.origin !== undefined) origins.push(meta.origin)
  const parents = []
  for (const layer of layers) {
    if (layer.parentSession !== undefined) parents.push(layer.parentSession)
    if (layer.boundSession !== undefined) parents.push(layer.boundSession)
  }
  for (const meta of metas) if (meta.parentSession !== undefined) parents.push(meta.parentSession)

  const sideOrigin = origins.some((o) => o === 'side')
  const wrongOrigin = origins.find((o) => o !== 'side')
  if (sideOrigin) {
    if (wrongOrigin !== undefined) {
      return { status: 'fail', hard: true, detail: '创建结果 origin 冲突（' + safeText(wrongOrigin) + '）' }
    }
    return { status: 'pass', detail: '创建结果明确带 origin:side' }
  }
  if (wrongOrigin !== undefined) {
    return { status: 'fail', hard: true, detail: '创建结果不是侧会话（origin=' + safeText(wrongOrigin) + '）' }
  }
  const parentPresent = parents.find((p) => p !== undefined && p !== null && p !== '')
  if (parents.some((p) => sameId(p, expected))) {
    return { status: 'pass', detail: '创建结果明确带匹配的 parentSession' }
  }
  if (parentPresent !== undefined) {
    return { status: 'fail', hard: true, detail: '创建结果 parentSession 与当前会话不匹配' }
  }
  return { status: 'none' }
}

function inspectMeta (adapter, id, value, expected) {
  const direct = classifySessionMeta(value, expected)
  if (direct.status === 'pass') return { ok: true, detail: direct.detail }
  if (direct.status === 'fail' && direct.hard) return { ok: false, detail: direct.detail }
  let getter = null
  if (adapter && (typeof adapter === 'object' || typeof adapter === 'function')) {
    for (const name of ['getSession', 'inspectSession', 'describeSession', 'sessionInfo', 'get']) {
      try {
        if (typeof adapter[name] === 'function') { getter = adapter[name]; break }
      } catch { /* 忽略抛错的属性读取 */ }
    }
  }
  const baseDetail = value && typeof value === 'object' && !Array.isArray(value)
    ? '创建结果缺少明确证据（需 origin:side 或匹配的 meta.parentSession）'
    : '创建结果仅返回会话 id，缺少对象元信息（需 getter 查回 origin:side 或匹配的 meta.parentSession）'
  if (!getter) return { ok: false, detail: baseDetail }
  return maybe(safeCall(() => getter.call(adapter, id)), (res) => {
    if (!res.ok) return { ok: false, detail: baseDetail + '；getter 抛错: ' + errText(res.error) }
    const fromGetter = classifySessionMeta(res.value, expected)
    if (fromGetter.status === 'pass') return { ok: true, detail: 'getter 查回明确元信息：' + fromGetter.detail }
    if (fromGetter.status === 'fail') return { ok: false, detail: 'getter: ' + fromGetter.detail }
    return { ok: false, detail: baseDetail + '；getter 未返回明确元信息' }
  })
}

function resultContainsSession (raw, id) {
  let list = null
  if (Array.isArray(raw)) {
    list = raw
  } else if (raw && typeof raw === 'object') {
    for (const key of ['sessions', 'items', 'list']) {
      if (Array.isArray(raw[key])) { list = raw[key]; break }
    }
  }
  if (!list) {
    let reason = '非列表对象'
    if (raw === null) reason = 'null'
    else if (raw === undefined) reason = 'undefined'
    else if (typeof raw === 'string') reason = '字符串'
    else if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'bigint') reason = '标量'
    else if (raw instanceof Map) reason = 'Map（应为可解析列表）'
    return { valid: false, found: false, reason }
  }
  for (const item of list) {
    if (item == null) continue
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'bigint') {
      if (String(item) === id) return { valid: true, found: true }
    } else if (typeof item === 'object') {
      if (idOf(item) === id) return { valid: true, found: true }
      if (item.session && typeof item.session === 'object' && idOf(item.session) === id) return { valid: true, found: true }
      if (typeof item.session === 'string' && item.session === id) return { valid: true, found: true }
    }
  }
  return { valid: true, found: false }
}

function checkSessionList (adapter, id, method, label) {
  let fn = null
  try { fn = adapter && typeof adapter[method] === 'function' ? adapter[method] : null } catch { fn = null }
  if (!fn) return { ok: false, detail: label + ' 不可用，无法确认隔离' }
  const arg = method === 'searchSessions' ? id : undefined
  return maybe(safeCall(() => (method === 'searchSessions' ? fn.call(adapter, arg) : fn.call(adapter))), (res) => {
    if (!res.ok) return { ok: false, detail: label + ' 抛错: ' + errText(res.error) }
    const contained = resultContainsSession(res.value, id)
    if (!contained.valid) return { ok: false, detail: label + ' 返回不可解析列表（' + contained.reason + '），无法确认隔离' }
    if (contained.found) return { ok: false, detail: label + ' 结果包含 T 会话' }
    return { ok: true, detail: label + ' 结果不含 T 会话' }
  })
}

function restrictOutcomeBad (value) {
  // 宿主 restrictTools 是 void API 时返回 undefined/null，按成功处理；显式失败结果/reject 由调用方另行判断。
  if (value === undefined || value === null) return false
  if (value === false) return true
  if (Array.isArray(value)) return value.length > 0
  if (value && typeof value === 'object') {
    if (value.ok === false || value.effective === false || value.restricted === false) return true
    if (value.allowed && Array.isArray(value.allowed) && value.allowed.length > 0) return true
  }
  return false
}

function disposeOutcomeBad (value) {
  if (value === false) return true
  if (value && typeof value === 'object') {
    if (value.ok === false || value.disposed === false) return true
  }
  return false
}

function cleanupProbeSession (adapter, id) {
  let disposeFn = null
  try { disposeFn = adapter && typeof adapter.dispose === 'function' ? adapter.dispose : null } catch { disposeFn = null }
  if (!disposeFn || !id) return false
  const attempt = () => maybe(safeCall(() => disposeFn.call(adapter, id)), (res) => res.ok && !disposeOutcomeBad(res.value))
  return maybe(attempt(), (ok) => {
    if (ok) return true
    // 清理失败最多重试一次。
    return maybe(attempt(), (retried) => retried)
  })
}

function probeFallbackCheck (adapter, carrier, kind, creation) {
  if (kind === 'capability') {
    const creator = creatorFor(adapter, carrier)
    if (creation && creation.attempted) {
      if (creation.ok) return { id: kind, ok: true, detail: carrier + ' 创建接口可调用' }
      return { id: kind, ok: false, detail: '创建失败: ' + errText(creation.error) }
    }
    if (creator) return { id: kind, ok: true, detail: carrier + ' 创建接口存在' }
    return { id: kind, ok: false, detail: methodNameFor(carrier) + ' 不可用' }
  }

  if (kind === 'isolation') {
    if (!creation || !creation.ok || !creation.id) {
      const why = creation && creation.attempted && creation.error ? errText(creation.error) : '未创建探针会话'
      return { id: kind, ok: false, detail: '无法验证隔离: ' + why }
    }
    const id = creation.id
    return maybe(inspectMeta(adapter, id, creation.value, PROBE_PARENT), (metaRes) => {
      return maybe(checkSessionList(adapter, id, 'listSessions', 'listSessions'), (listRes) => {
        return maybe(checkSessionList(adapter, id, 'searchSessions', 'searchSessions'), (searchRes) => {
          const problems = []
          if (!metaRes.ok) problems.push(metaRes.detail)
          if (!listRes.ok) problems.push(listRes.detail)
          if (!searchRes.ok) problems.push(searchRes.detail)
          if (problems.length > 0) return { id: kind, ok: false, detail: problems.join('；') }
          return { id: kind, ok: true, detail: 'origin:side/meta.parentSession 成立，且不在侧栏列表与搜索结果' }
        })
      })
    })
  }

  if (kind === 'restrict') {
    if (!creation || !creation.ok || !creation.id) return { id: kind, ok: false, detail: '未创建探针会话，无法验证 restrictTools' }
    let fn = null
    try { fn = adapter && typeof adapter.restrictTools === 'function' ? adapter.restrictTools : null } catch { fn = null }
    if (!fn) return { id: kind, ok: false, detail: 'restrictTools 不可用' }
    return maybe(safeCall(() => fn.call(adapter, creation.id, [])), (res) => {
      if (!res.ok) return { id: kind, ok: false, detail: 'restrictTools 抛错: ' + errText(res.error) }
      if (restrictOutcomeBad(res.value)) return { id: kind, ok: false, detail: 'restrictTools(id, []) 未生效' }
      return { id: kind, ok: true, detail: 'restrictTools(id, []) 可调用并生效' }
    })
  }

  if (kind === 'lifecycle') {
    if (!creation || !creation.ok || !creation.id) return { id: kind, ok: false, detail: '未创建探针会话，无法验证生命周期' }
    let existsFn = null
    let disposeFn = null
    try { existsFn = adapter && typeof adapter.exists === 'function' ? adapter.exists : null } catch { existsFn = null }
    try { disposeFn = adapter && typeof adapter.dispose === 'function' ? adapter.dispose : null } catch { disposeFn = null }
    if (!existsFn) return { id: kind, ok: false, detail: 'exists 不可用' }
    if (!disposeFn) return { id: kind, ok: false, detail: 'dispose 不可用' }
    return maybe(safeCall(() => existsFn.call(adapter, creation.id)), (existsRes) => {
      const existsOk = existsRes.ok && !(existsRes.value === false || (existsRes.value && typeof existsRes.value === 'object' && existsRes.value.ok === false))
      if (!existsOk) return { id: kind, ok: false, detail: 'exists 调用失败或返回 false' }
      // 实际 dispose 在全部检查结束后统一执行并按需重试一次，清理失败会把 lifecycle 覆写为 false。
      return { id: kind, ok: true, detail: 'exists/dispose 可调用，待探针结束确认清理' }
    })
  }

  if (kind === 'writebackExempt') {
    if (creation && creation.ok && creation.id && creation.id === PROBE_PARENT) {
      return { id: kind, ok: false, detail: 'talkId 与 bound 会话重合，无法保证写回隔离' }
    }
    return { id: kind, ok: true, detail: WRITEBACK_DETAIL }
  }

  return { id: kind, ok: false, detail: '未知检查项' }
}

function probeCandidate (adapter, carrier) {
  const creator = creatorFor(adapter, carrier)
  return maybe(collectDirectProbes(adapter, carrier), (direct) => {
    const allDirect = CHECK_IDS.every((kind) => direct[kind] && direct[kind].given)
    if (allDirect) {
      return {
        checks: CHECK_IDS.map((kind) => ({ id: kind, ok: direct[kind].ok, detail: direct[kind].detail })),
        orphans: [],
      }
    }
    const capDirect = direct.capability
    const needsCreate = Boolean(creator) &&
      !(capDirect && capDirect.given && capDirect.ok === false) &&
      ['capability', 'isolation', 'restrict', 'lifecycle'].some((kind) => !(direct[kind] && direct[kind].given))
    const creationMaybe = needsCreate
      ? attemptCreate(creator, talkCreateArgs(PROBE_PARENT))
      : { attempted: false, ok: false, id: null, value: undefined, error: null }
    return maybe(creationMaybe, (creation) => {
      let chainResult = []
      for (const kind of CHECK_IDS) {
        chainResult = maybe(chainResult, (checks) => {
          const d = direct[kind]
          if (d && d.given) {
            let ok = d.ok
            let detail = d.detail
            if (kind === 'capability' && creation.attempted && !creation.ok) {
              ok = false
              detail = '创建失败: ' + errText(creation.error)
            }
            checks.push({ id: kind, ok, detail })
            return checks
          }
          return maybe(probeFallbackCheck(adapter, carrier, kind, creation), (check) => {
            checks.push(check)
            return checks
          })
        })
      }
      return maybe(chainResult, (checks) => {
        if (!(creation.attempted && creation.ok && creation.id)) return { checks, orphans: [] }
        const probeId = creation.id
        return maybe(cleanupProbeSession(adapter, probeId), (cleaned) => {
          if (cleaned) return { checks, orphans: [] }
          const detail = '探针会话清理失败，残留临时会话: ' + probeId
          const lifecycle = checks.find((c) => c.id === 'lifecycle')
          if (lifecycle) {
            if (lifecycle.ok) lifecycle.detail = detail
            else lifecycle.detail = lifecycle.detail + '；' + detail
            lifecycle.ok = false
          } else {
            checks.push({ id: 'lifecycle', ok: false, detail })
          }
          return { checks, orphans: [probeId] }
        })
      })
    })
  })
}

function carrierPasses (carrier, checks) {
  if (SELECTABLE.indexOf(carrier) < 0) return false
  const map = {}
  for (const c of checks) map[c.id] = c.ok
  return CHECK_IDS.every((id) => map[id] === true)
}

/** 载体探针：O1 → O2 → O3 → O4。永不抛错；任一候选的检查失败都会汇总进 reasons。 */
export function probeCarriers (adapter) {
  const state = { reasons: [], chosen: null, lastChecks: null, orphans: [] }

  function finalize () {
    if (state.chosen) {
      return {
        carrier: state.chosen.carrier,
        checks: cloneChecks(state.chosen.checks),
        fallback: false,
        reasons: state.reasons.slice(),
        orphans: state.orphans.slice(),
      }
    }
    const checks = state.lastChecks ? cloneChecks(state.lastChecks) : failedChecks('没有可用通话载体')
    return {
      carrier: 'O4',
      checks,
      fallback: true,
      reasons: state.reasons.length > 0 ? state.reasons.slice() : ['没有可用通话载体'],
      orphans: state.orphans.slice(),
    }
  }

  function run (index) {
    if (state.chosen || index >= SELECTABLE.length) return finalize()
    const carrier = SELECTABLE[index]
    return maybe(probeCandidate(adapter, carrier), (rawResult) => {
      const candidate = Array.isArray(rawResult)
        ? { checks: rawResult, orphans: [] }
        : (rawResult && typeof rawResult === 'object' ? rawResult : null)
      const rawChecks = candidate ? candidate.checks : null
      const checks = Array.isArray(rawChecks) && rawChecks.length === CHECK_IDS.length
        ? rawChecks
        : failedChecks('探针未返回完整检查结果')
      if (candidate && Array.isArray(candidate.orphans)) {
        for (const id of candidate.orphans) {
          if (id && state.orphans.indexOf(id) < 0) state.orphans.push(id)
        }
      }
      state.lastChecks = checks
      for (const c of checks) {
        if (!c.ok) state.reasons.push(carrier + '.' + c.id + ': ' + c.detail)
      }
      if (carrierPasses(carrier, checks)) state.chosen = { carrier, checks }
      return run(index + 1)
    })
  }

  try {
    const out = run(0)
    if (isThenable(out)) return Promise.resolve(out).catch(o4FromError)
    return out
  } catch (error) {
    return o4FromError(error)
  }
}

/** 回答归属判定（纯函数）。work 的长工具只改 answerBy，不改变 lane=W（指令仍由 W steer）。 */
export function decideLane (input) {
  const p = input && typeof input === 'object' ? input : {}
  const route = typeof p.route === 'string' ? p.route : ''
  const enabled = p.talkEnabled === true
  const carrierOk = SELECTABLE.indexOf(p.carrier) >= 0
  const talkOk = enabled && carrierOk

  if (route === 'talk') {
    if (!talkOk) {
      return { lane: 'W', answerBy: 'W', reason: !enabled ? 'disabled' : 'fallback' }
    }
    return { lane: 'T', answerBy: 'T', reason: 'talk' }
  }

  if (route === 'work') {
    const rawLong = p.longToolMs
    let longToolMs = DEFAULT_LONG_TOOL_MS
    if (typeof rawLong === 'number' && Number.isFinite(rawLong) && rawLong >= 0) longToolMs = rawLong
    else if (rawLong != null) {
      const n = Number(rawLong)
      if (Number.isFinite(n) && n >= 0) longToolMs = n
    }
    const elapsed = Number(p.toolElapsedMs)
    const longTool = p.toolRunning === true && Number.isFinite(elapsed) && elapsed >= longToolMs
    if (longTool && talkOk) return { lane: 'W', answerBy: 'T', reason: 'long-tool' }
    if (longTool && !talkOk) {
      return { lane: 'W', answerBy: 'W', reason: !enabled ? 'disabled' : 'fallback' }
    }
    return { lane: 'W', answerBy: 'W', reason: 'work' }
  }

  return { lane: 'W', answerBy: 'W', reason: route || 'default' }
}

function normalizeTalkId (value) {
  return idOf(value)
}

function extractRecordTalkId (value) {
  if (typeof value === 'string') return value || null
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
  if (value && typeof value === 'object') {
    return normalizeTalkId(
      value.talkSessionId !== undefined ? value.talkSessionId
        : value.talkId !== undefined ? value.talkId
          : value.id !== undefined ? value.id
            : value.value,
    )
  }
  return null
}

function recordMatchesSession (record, session) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false
  const keys = ['session', 'boundSession', 'bound', 'parentSession', 'key']
  for (const k of keys) if (record[k] !== undefined && String(record[k]) === session) return true
  return false
}

function findTalkIdInLoaded (loaded, session) {
  if (loaded == null) return null
  if (loaded instanceof Map) {
    if (loaded.has(session)) return normalizeTalkId(loaded.get(session))
    for (const [k, v] of loaded) {
      if (String(k) === session) return extractRecordTalkId(v)
      if (recordMatchesSession(v, session)) return extractRecordTalkId(v)
    }
    return null
  }
  if (Array.isArray(loaded)) {
    for (const item of loaded) {
      if (recordMatchesSession(item, session)) return extractRecordTalkId(item)
      if (item && typeof item === 'object' && item.key !== undefined && String(item.key) === session) {
        return extractRecordTalkId(item)
      }
    }
    return null
  }
  if (typeof loaded === 'object') {
    if (Object.prototype.hasOwnProperty.call(loaded, session)) return extractRecordTalkId(loaded[session])
    if (recordMatchesSession(loaded, session)) return extractRecordTalkId(loaded)
    for (const k of ['mapping', 'mappings', 'sessions', 'records', 'data']) {
      if (loaded[k] != null) {
        const found = findTalkIdInLoaded(loaded[k], session)
        if (found) return found
      }
    }
  }
  return null
}

function normalizeTalkEntries (raw) {
  const entries = []
  const ownerOf = (item) => {
    const candidates = [
      item.parentSession,
      item.boundSession,
      item.bound,
      item.owner,
      item.session !== null && typeof item.session !== 'object' ? item.session : undefined,
      item.key,
      item.meta && typeof item.meta === 'object' ? item.meta.parentSession : undefined,
      item.meta && typeof item.meta === 'object' ? item.meta.owner : undefined,
      item.session && typeof item.session === 'object' ? item.session.parentSession : undefined,
      item.session && typeof item.session === 'object' && item.session.meta ? item.session.meta.parentSession : undefined,
    ]
    for (const candidate of candidates) {
      if (candidate === undefined || candidate === null || candidate === '') continue
      if (typeof candidate === 'object') {
        const id = idOf(candidate)
        if (id) return id
        continue
      }
      return String(candidate)
    }
    return undefined
  }
  const pushItem = (item) => {
    if (item == null) return
    if (typeof item === 'string' || typeof item === 'number' || typeof item === 'bigint') {
      const id = String(item)
      if (id) entries.push({ id })
      return
    }
    if (typeof item !== 'object') return
    const id = idOf(item)
    if (!id) return
    const parent = ownerOf(item)
    entries.push({ id, parentSession: parent })
  }
  if (raw == null) return entries
  if (Array.isArray(raw)) {
    for (const item of raw) pushItem(item)
    return entries
  }
  if (raw instanceof Map) {
    for (const [k, v] of raw) {
      if (v && typeof v === 'object') pushItem({ ...v, id: idOf(v) || String(k) })
      else if (typeof v === 'string') pushItem(v)
      else pushItem(String(k))
    }
    return entries
  }
  if (typeof raw === 'object') {
    for (const key of ['talkIds', 'sessions', 'items', 'list', 'results', 'talks', 'data']) {
      if (Array.isArray(raw[key])) {
        for (const item of raw[key]) pushItem(item)
        return entries
      }
    }
    for (const k of Object.keys(raw)) pushItem(raw[k] && typeof raw[k] === 'object' ? { id: k, ...raw[k] } : k)
    return entries
  }
  return entries
}

function collectStoreTalkOwners (mappingStore) {
  const owners = new Map()
  const addRecord = (talkId, owner) => {
    if (!talkId) return
    if (owner) owners.set(talkId, owner)
    else if (!owners.has(talkId)) owners.set(talkId, null)
  }
  const scanLoaded = (loaded) => {
    if (loaded == null) return
    if (loaded instanceof Map) {
      for (const [k, v] of loaded) {
        const id = extractRecordTalkId(v)
        if (id) addRecord(id, recordMatchesSession(v, String(k)) || String(k) !== id ? String(k) : (recordMatchesSession(v, String(k)) ? String(k) : null))
        else if (recordMatchesSession(v, String(k))) addRecord(extractRecordTalkId(v), String(k))
      }
      return
    }
    if (Array.isArray(loaded)) {
      for (const item of loaded) {
        if (!item || typeof item !== 'object') continue
        const id = extractRecordTalkId(item)
        let owner = null
        for (const k of ['session', 'boundSession', 'bound', 'parentSession', 'key']) {
          if (item[k] !== undefined) { owner = String(item[k]); break }
        }
        if (id) addRecord(id, owner)
      }
      return
    }
    if (typeof loaded === 'object') {
      for (const k of Object.keys(loaded)) {
        const v = loaded[k]
        const id = extractRecordTalkId(v)
        if (id) addRecord(id, String(k))
      }
      for (const key of ['mapping', 'mappings', 'sessions', 'records', 'data']) {
        if (loaded[key] != null) scanLoaded(loaded[key])
      }
    }
  }
  if (mappingStore && typeof mappingStore === 'object') {
    try {
      if (typeof mappingStore.entries === 'function') {
        for (const [k, v] of mappingStore.entries()) {
          const id = extractRecordTalkId(v)
          if (id) addRecord(id, String(k))
        }
      }
    } catch {}
    try {
      if (typeof mappingStore.load === 'function') scanLoaded(mappingStore.load())
    } catch {}
    try {
      if (typeof mappingStore.get !== 'function' && typeof mappingStore.load !== 'function') scanLoaded(mappingStore)
    } catch {}
  }
  return owners
}

function createTalkLane (options) {
  const o = options && typeof options === 'object' ? options : {}
  const adapter = o.adapter && (typeof o.adapter === 'object' || typeof o.adapter === 'function') ? o.adapter : null
  const config = o.config && typeof o.config === 'object' ? o.config : {}
  const talkConfig = config.talk && typeof config.talk === 'object' ? config.talk : {}
  const enabled = talkConfig.enabled === true
  const maxTokens = Number.isInteger(talkConfig.maxTokens) && talkConfig.maxTokens > 0
    ? talkConfig.maxTokens
    : DEFAULT_MAX_TOKENS
  const firstAudioBudgetMs = Number.isFinite(Number(talkConfig.firstAudioBudgetMs)) && Number(talkConfig.firstAudioBudgetMs) > 0
    ? Number(talkConfig.firstAudioBudgetMs)
    : DEFAULT_FIRST_AUDIO_BUDGET_MS
  const now = typeof o.now === 'function' ? o.now : () => Date.now()
  const emit = typeof o.emit === 'function' ? o.emit : null
  const persist = typeof o.persist === 'function' ? o.persist : null
  const mappingStore = o.mappingStore && (typeof o.mappingStore === 'object' || typeof o.mappingStore === 'function')
    ? o.mappingStore
    : new Map()

  const localMap = new Map()
  const talkIds = new Set()
  const retiredTalkIds = new Set()
  const closedSessions = new Set()
  // 由 hangup 已经调用过 dispose（或已发起异步 dispose）的 talkId；closed 分支不得二次销毁/误报 orphan。
  const hangupHandledTalkIds = new Set()
  const inFlight = new Map()

  const statsState = {
    probes: 0,
    probesFailed: 0,
    created: 0,
    reused: 0,
    hangup: 0,
    compactionReinjections: 0,
    toolViolations: 0,
    asks: 0,
    emptyReplies: 0,
    firstAudioSamples: [],
    latencySamples: [],
    orphans: [],
  }

  let probeCache = null
  let probeInFlight = null
  let probeFailedEmitted = false

  function readNow () {
    try {
      const t = Number(now())
      return Number.isFinite(t) ? t : 0
    } catch { return 0 }
  }

  function emitSafe (event, payload) {
    if (!emit) return
    try {
      const out = emit(event, payload)
      if (isThenable(out)) Promise.resolve(out).catch(() => {})
    } catch { /* 观测事件失败不影响运行时 */ }
  }

  function persistSafe () {
    if (!persist) return undefined
    try {
      const out = persist()
      if (isThenable(out)) return Promise.resolve(out).then(() => true, () => false)
      return true
    } catch { /* 落盘失败不抛给调用方 */ return false }
  }

  function readStoredMapping (session) {
    const s = sessionKey(session)
    if (!s) return null
    try {
      if (mappingStore && typeof mappingStore.get === 'function') {
        const v = mappingStore.get(s)
        const id = normalizeTalkId(v)
        if (id) return id
      }
    } catch {}
    try {
      if (mappingStore && typeof mappingStore.load === 'function') {
        const id = findTalkIdInLoaded(mappingStore.load(), s)
        if (id) return id
      }
    } catch {}
    try {
      if (mappingStore && typeof mappingStore === 'object' && !(mappingStore instanceof Map) &&
        typeof mappingStore.get !== 'function' && typeof mappingStore.load !== 'function' &&
        Object.prototype.hasOwnProperty.call(mappingStore, s)) {
        const id = extractRecordTalkId(mappingStore[s])
        if (id) return id
      }
    } catch {}
    return null
  }

  function getMapping (session) {
    const s = sessionKey(session)
    if (!s) return null
    if (closedSessions.has(s)) return null
    const stored = readStoredMapping(s)
    if (stored) return stored
    const local = localMap.get(s)
    return local || null
  }

  function releaseStore (session, talkId) {
    if (!mappingStore || !talkId) return
    try {
      if (typeof mappingStore.release === 'function') {
        const out = mappingStore.release(session, talkId)
        if (isThenable(out)) Promise.resolve(out).catch(() => {})
      }
    } catch {}
  }

  function claimStore (session, talkId) {
    let fn = null
    try { fn = mappingStore && typeof mappingStore.claim === 'function' ? mappingStore.claim : null } catch { fn = null }
    if (!fn) return { available: false, claimed: true }
    return maybe(safeCall(() => fn.call(mappingStore, session, talkId)), (res) => {
      if (!res.ok) return { available: true, claimed: false, error: res.error }
      const v = res.value
      if (v === false || v === null) return { available: true, claimed: false }
      if (v && typeof v === 'object') {
        if (v.ok === false || v.claimed === false || v.won === false || v.acquired === false) {
          const winner = normalizeTalkId(v.talkSessionId !== undefined ? v.talkSessionId : v.talkId !== undefined ? v.talkId : v.winner !== undefined ? v.winner : v.existing)
          return { available: true, claimed: false, winner: winner && winner !== talkId ? winner : null }
        }
        const claimedId = normalizeTalkId(v.talkSessionId !== undefined ? v.talkSessionId : v.talkId)
        if (claimedId && claimedId !== talkId) return { available: true, claimed: false, winner: claimedId }
      }
      return { available: true, claimed: true }
    })
  }

  function setMapping (session, talkId) {
    localMap.set(session, talkId)
    if (!mappingStore) return
    try {
      if (typeof mappingStore.set === 'function') {
        const out = mappingStore.set(session, talkId)
        if (isThenable(out)) Promise.resolve(out).catch(() => {})
        return
      }
      if (typeof mappingStore.save === 'function') {
        if (mappingStore.save.length >= 2) {
          const out = mappingStore.save(session, talkId)
          if (isThenable(out)) Promise.resolve(out).catch(() => {})
        } else {
          let loaded = null
          try { loaded = typeof mappingStore.load === 'function' ? mappingStore.load() : null } catch { loaded = null }
          let next
          if (Array.isArray(loaded)) {
            next = loaded.concat([{ session, talkSessionId: talkId }])
          } else if (loaded && typeof loaded === 'object') {
            next = { ...loaded, [session]: talkId }
          } else {
            next = { [session]: talkId }
          }
          const out = mappingStore.save(next)
          if (isThenable(out)) Promise.resolve(out).catch(() => {})
        }
        return
      }
      if (typeof mappingStore === 'object') mappingStore[session] = talkId
    } catch {}
  }

  function deleteMapping (session, talkId) {
    localMap.delete(session)
    if (!mappingStore) return
    try {
      if (typeof mappingStore.delete === 'function') {
        const out = mappingStore.delete(session)
        if (isThenable(out)) Promise.resolve(out).catch(() => {})
      } else if (typeof mappingStore.remove === 'function') {
        const out = mappingStore.remove(session)
        if (isThenable(out)) Promise.resolve(out).catch(() => {})
      } else if (typeof mappingStore.save === 'function') {
        let loaded = null
        try { loaded = typeof mappingStore.load === 'function' ? mappingStore.load() : null } catch { loaded = null }
        if (Array.isArray(loaded)) {
          const next = loaded.filter((item) => !(recordMatchesSession(item, session)))
          mappingStore.save(next)
        } else if (loaded && typeof loaded === 'object') {
          const next = { ...loaded }
          delete next[session]
          mappingStore.save(next)
        }
      } else if (typeof mappingStore === 'object') {
        delete mappingStore[session]
      }
    } catch {}
    if (talkId) releaseStore(session, talkId)
    if (talkId) retiredTalkIds.add(talkId)
  }

  function registerTalk (talkId) {
    if (!talkId) return false
    // 已退休（hangup / 冲突落败 / 失效）的 talkId 不得复活。
    if (retiredTalkIds.has(talkId)) return false
    talkIds.add(talkId)
    return true
  }

  function noteOrphan (talkId) {
    if (!talkId) return
    if (statsState.orphans.indexOf(talkId) < 0) statsState.orphans.push(talkId)
  }

  function forgetMapping (session, oldTalkId) {
    localMap.delete(session)
    if (oldTalkId) {
      talkIds.delete(oldTalkId)
      retiredTalkIds.add(oldTalkId)
    }
    if (!mappingStore) return
    try {
      if (typeof mappingStore.delete === 'function') {
        const out = mappingStore.delete(session)
        if (isThenable(out)) Promise.resolve(out).catch(() => {})
      } else if (typeof mappingStore.remove === 'function') mappingStore.remove(session)
      else if (typeof mappingStore.save === 'function' && typeof mappingStore.set !== 'function') {
        let loaded = null
        try { loaded = typeof mappingStore.load === 'function' ? mappingStore.load() : null } catch { loaded = null }
        if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
          const next = { ...loaded }
          delete next[session]
          mappingStore.save(next)
        }
      }
    } catch {}
    if (oldTalkId) releaseStore(session, oldTalkId)
  }

  function normalizeProbeResult (result) {
    if (!result || typeof result !== 'object') return o4FromError('探针返回无效')
    const carrier = CARRIERS.indexOf(result.carrier) >= 0 ? result.carrier : 'O4'
    let checks = Array.isArray(result.checks) && result.checks.length === CHECK_IDS.length
      ? result.checks.map((c, index) => ({
        id: c && CHECK_IDS.indexOf(c.id) >= 0 ? c.id : CHECK_IDS[index],
        ok: !!(c && c.ok),
        detail: c && typeof c.detail === 'string' ? c.detail : '',
      }))
      : failedChecks('探针未返回完整检查结果')
    if (checks.length !== CHECK_IDS.length) checks = failedChecks('探针检查项不完整')
    const reasons = Array.isArray(result.reasons) ? result.reasons.map((r) => safeText(r)) : []
    const orphans = Array.isArray(result.orphans) ? result.orphans.map((x) => safeText(x)).filter(Boolean) : []
    const fallback = carrier === 'O4' || result.fallback === true
    return { carrier, checks, fallback, reasons, orphans }
  }

  function getProbe () {
    if (probeCache) return probeCache
    if (probeInFlight) return probeInFlight
    statsState.probes++
    let out
    try {
      out = probeCarriers(adapter)
    } catch (error) {
      out = o4FromError(error)
    }
    if (isThenable(out)) {
      let p
      p = Promise.resolve(out).then(
        (value) => {
          probeCache = normalizeProbeResult(value)
          if (probeCache.carrier === 'O4') statsState.probesFailed++
          probeInFlight = null
          return probeCache
        },
        (error) => {
          probeCache = normalizeProbeResult(o4FromError(error))
          statsState.probesFailed++
          probeInFlight = null
          return probeCache
        },
      )
      probeInFlight = p
      return p
    }
    probeCache = normalizeProbeResult(out)
    if (probeCache.carrier === 'O4') statsState.probesFailed++
    return probeCache
  }

  function checkExists (id) {
    if (!id) return false
    let fn = null
    try { fn = adapter && typeof adapter.exists === 'function' ? adapter.exists : null } catch { fn = null }
    if (!fn) return true
    return maybe(safeCall(() => fn.call(adapter, id)), (res) => {
      if (!res.ok) return true
      const v = res.value
      if (v === false || v === null || v === undefined) return false
      if (v && typeof v === 'object' && v.ok === false) return false
      return true
    })
  }

  function reverseLookup (session) {
    const storeOwners = collectStoreTalkOwners(mappingStore)
    const entries = []
    let listMaybe = null
    try {
      if (adapter && typeof adapter.listAllTalkIds === 'function') {
        listMaybe = maybe(safeCall(() => adapter.listAllTalkIds.call(adapter)), (res) => {
          if (!res.ok) return []
          return normalizeTalkEntries(res.value)
        })
      } else {
        listMaybe = []
      }
    } catch { listMaybe = [] }

    for (const [id, owner] of storeOwners) {
      if (owner === session) entries.push({ id, parentSession: session })
    }

    return maybe(listMaybe, (listed) => {
      const all = entries.concat(Array.isArray(listed) ? listed : [])
      const seen = new Set()
      const ordered = []
      for (const e of all) {
        if (!e || !e.id || seen.has(e.id)) continue
        seen.add(e.id)
        ordered.push(e)
      }
      ordered.sort((a, b) => {
        const am = a.parentSession === session ? 0 : a.parentSession ? 2 : 1
        const bm = b.parentSession === session ? 0 : b.parentSession ? 2 : 1
        return am - bm
      })

      function tryAt (index) {
        if (index >= ordered.length) return null
        const e = ordered[index]
        const id = e.id
        if (!id || id === session || retiredTalkIds.has(id) || talkIds.has(id)) return tryAt(index + 1)
        // 只收养有明确归属证据的条目：无 parent/owner 的孤儿与属于其他绑定的条目都不碰。
        if (!e.parentSession || e.parentSession !== session) return tryAt(index + 1)
        const owner = storeOwners.get(id)
        if (owner && owner !== session) return tryAt(index + 1)
        return maybe(checkExists(id), (existsRes) => {
          if (existsRes === false) return tryAt(index + 1)
          return id
        })
      }
      return tryAt(0)
    })
  }

  function disposeTalkBestEffort (talkId) {
    let fn = null
    try { fn = adapter && typeof adapter.dispose === 'function' ? adapter.dispose : null } catch { fn = null }
    if (!fn || !talkId) return false
    return maybe(safeCall(() => fn.call(adapter, talkId)), (res) => {
      if (!res.ok) return false
      return !disposeOutcomeBad(res.value)
    })
  }

  function hasStoreClaim () {
    try { return Boolean(mappingStore && typeof mappingStore.claim === 'function') } catch { return false }
  }

  // claim 等 await 返回后若 session 已挂断：释放 claim、退休该 id，仅对尚未被 hangup 处置的 T 尽力 dispose。
  function hungupCreatedResult (session, probe, talkId, claim) {
    if (claim && claim.available) releaseStore(session, talkId)
    retiredTalkIds.add(talkId)
    if (hangupHandledTalkIds.has(talkId)) {
      return { ok: false, reason: 'hungup', carrier: probe.carrier }
    }
    return maybe(disposeTalkBestEffort(talkId), (disposed) => {
      if (!disposed) noteOrphan(talkId)
      return { ok: false, reason: 'hungup', carrier: probe.carrier }
    })
  }

  function commitCreated (session, probe, talkId) {
    return maybe(claimStore(session, talkId), (claim) => {
      // claimStore 可能异步；resolve 后先复查是否已挂断，已挂断不得登记或返回 ok:true。
      if (closedSessions.has(session)) return hungupCreatedResult(session, probe, talkId, claim)
      if (!claim.available) {
        // 无原子 claim：set + persist 后再次读取映射，若已有其他 talkId 则废弃自己刚建的并复用它。
        setMapping(session, talkId)
        return maybe(persistSafe(), () => {
          // persist 可能异步；期间若已 hangup，不得把刚建的 T 重新登记回映射与 talkIds。
          if (closedSessions.has(session)) {
            retiredTalkIds.add(talkId)
            deleteMapping(session, talkId)
            // hangup 若已对该 talkId 发起 dispose，则不再二次销毁，也不误报 orphan（R-1）。
            if (hangupHandledTalkIds.has(talkId)) {
              return { ok: false, reason: 'hungup', carrier: probe.carrier }
            }
            return maybe(disposeTalkBestEffort(talkId), (disposed) => {
              if (!disposed) noteOrphan(talkId)
              return { ok: false, reason: 'hungup', carrier: probe.carrier }
            })
          }
          let winner = null
          try { winner = readStoredMapping(session) } catch { winner = null }
          if (winner && winner !== talkId) {
            retiredTalkIds.add(talkId)
            return maybe(disposeTalkBestEffort(talkId), (disposed) => {
              if (!disposed) noteOrphan(talkId)
              if (closedSessions.has(session)) {
                return { ok: false, reason: 'hungup', carrier: probe.carrier }
              }
              localMap.set(session, winner)
              registerTalk(winner)
              statsState.reused++
              return { ok: true, carrier: probe.carrier, talkSessionId: winner, session, reused: true }
            })
          }
          registerTalk(talkId)
          statsState.created++
          emitSafe('talk/created', { session, talkSessionId: talkId, carrier: probe.carrier })
          return { ok: true, carrier: probe.carrier, talkSessionId: talkId, session, reused: false }
        })
      }

      if (claim.claimed) {
        if (closedSessions.has(session)) {
          return hungupCreatedResult(session, probe, talkId, claim)
        }
        setMapping(session, talkId)
        statsState.created++
        persistSafe()
        registerTalk(talkId)
        emitSafe('talk/created', { session, talkSessionId: talkId, carrier: probe.carrier })
        return { ok: true, carrier: probe.carrier, talkSessionId: talkId, session, reused: false }
      }

      let winner = claim.winner || null
      if (!winner) {
        try { winner = readStoredMapping(session) } catch { winner = null }
      }
      retiredTalkIds.add(talkId)
      return maybe(disposeTalkBestEffort(talkId), (disposed) => {
        if (!disposed) noteOrphan(talkId)
        // dispose 也可能异步；期间已 hangup 则不得把 winner 重新登记为在用 T。
        if (closedSessions.has(session)) {
          return { ok: false, reason: 'hungup', carrier: probe.carrier }
        }
        if (winner && winner !== talkId && winner !== session) {
          localMap.set(session, winner)
          registerTalk(winner)
          statsState.reused++
          return { ok: true, carrier: probe.carrier, talkSessionId: winner, session, reused: true }
        }
        releaseStore(session, talkId)
        return { ok: false, reason: 'conflict', carrier: probe.carrier }
      })
    })
  }

  function createNew (session, probe) {
    let restrictFn = null
    try { restrictFn = adapter && typeof adapter.restrictTools === 'function' ? adapter.restrictTools : null } catch { restrictFn = null }
    // 运行时创建前强制要求 restrictTools 可调用；缺失时不得先建出无工具约束的 T。
    if (!restrictFn) return { ok: false, carrier: probe.carrier, reason: 'restrict-unavailable' }
    const creator = creatorFor(adapter, probe.carrier)
    if (!creator) {
      return { ok: false, carrier: probe.carrier, reason: 'capability', fallback: probe.carrier === 'O4' }
    }
    const createdMaybe = attemptCreate(creator, talkCreateArgs(session))
    return maybe(createdMaybe, (creation) => {
      if (!creation.ok) {
        return { ok: false, carrier: probe.carrier, reason: 'create-failed', error: errText(creation.error) }
      }
      const talkId = creation.id
      const failCreated = (reason) => {
        retiredTalkIds.add(talkId)
        return maybe(disposeTalkBestEffort(talkId), () => {
          if (reason === 'restrict-failed') return { ok: false, reason: 'restrict-failed' }
          return { ok: false, carrier: probe.carrier, reason }
        })
      }
      if (talkId === session) {
        return failCreated('invalid-id')
      }
      if (closedSessions.has(session)) return failCreated('hungup')
      const proceed = () => {
        if (closedSessions.has(session)) return failCreated('hungup')
        return commitCreated(session, probe, talkId)
      }
      const r = safeCall(() => restrictFn.call(adapter, talkId, []))
      return maybe(r, (res) => {
        if (!res.ok || restrictOutcomeBad(res.value)) return failCreated('restrict-failed')
        return proceed()
      })
    })
  }

  function ensurePending (session, probe) {
    return maybe(reverseLookup(session), (found) => {
      // 反查可能异步（listAllTalkIds/exists）；resolve 后先复查 closed，挂断后不写映射、不登记。
      if (closedSessions.has(session)) return { ok: false, reason: 'hungup', carrier: probe.carrier }
      if (found) {
        return maybe(checkExists(found), (existsRes) => {
          if (closedSessions.has(session)) return { ok: false, reason: 'hungup', carrier: probe.carrier }
          if (existsRes === false) return createNew(session, probe)
          registerTalk(found)
          setMapping(session, found)
          statsState.reused++
          persistSafe()
          return { ok: true, carrier: probe.carrier, talkSessionId: found, session, reused: true }
        })
      }
      return createNew(session, probe)
    })
  }

  function ensureCreatedOrReused (session, probe) {
    if (hasStoreClaim()) return ensurePending(session, probe)
    return withStoreLock(mappingStore, session, () => {
      const mappedAgain = getMapping(session)
      if (mappedAgain) {
        return maybe(checkExists(mappedAgain), (existsRes) => {
          if (closedSessions.has(session)) return { ok: false, reason: 'hungup', carrier: probe.carrier }
          if (existsRes !== false) {
            registerTalk(mappedAgain)
            statsState.reused++
            return { ok: true, carrier: probe.carrier, talkSessionId: mappedAgain, session, reused: true }
          }
          forgetMapping(session, mappedAgain)
          return ensurePending(session, probe)
        })
      }
      return ensurePending(session, probe)
    })
  }

  function trackInFlight (session, result) {
    if (!isThenable(result)) return result
    let tracked = null
    tracked = Promise.resolve(result).then(
      (value) => {
        if (inFlight.get(session) === tracked) inFlight.delete(session)
        return value
      },
      (error) => {
        if (inFlight.get(session) === tracked) inFlight.delete(session)
        return { ok: false, carrier: 'O4', reason: 'error', error: errText(error) }
      },
    )
    inFlight.set(session, tracked)
    return tracked
  }

  function ensure (input) {
    try {
      const rawSession = input && typeof input === 'object' ? input.session : undefined
      const session = sessionKey(rawSession)
      if (!session) return { ok: false, reason: 'invalid', carrier: 'O4' }
      if (!enabled) return { ok: false, enabled: false, carrier: 'O4', reason: 'disabled' }
      if (closedSessions.has(session)) {
        return { ok: false, reason: 'hungup', carrier: probeCache ? probeCache.carrier : 'O4' }
      }
      if (inFlight.has(session)) return inFlight.get(session)
      const work = maybe(getProbe(), (probe) => {
        if (!probe || probe.carrier === 'O4' || probe.fallback) {
          if (!probeFailedEmitted) {
            probeFailedEmitted = true
            emitSafe('talk/probe-failed', {
              reasons: probe && Array.isArray(probe.reasons) ? probe.reasons.slice() : ['probe failed'],
            })
          }
          return {
            ok: false,
            carrier: 'O4',
            fallback: true,
            reasons: probe && Array.isArray(probe.reasons) ? probe.reasons.slice() : [],
            orphans: probe && Array.isArray(probe.orphans) ? probe.orphans.slice() : [],
          }
        }
        if (closedSessions.has(session)) {
          return { ok: false, reason: 'hungup', carrier: probe.carrier }
        }
        const mapped = getMapping(session)
        if (mapped) {
          return maybe(checkExists(mapped), (existsRes) => {
            // 异步 exists resolve 后若已 hangup：不得把已退休/已销毁的 T 重新登记或返回 ok:true。
            if (closedSessions.has(session)) return { ok: false, reason: 'hungup', carrier: probe.carrier }
            if (existsRes === false) {
              forgetMapping(session, mapped)
              return ensureCreatedOrReused(session, probe)
            }
            registerTalk(mapped)
            statsState.reused++
            return { ok: true, carrier: probe.carrier, talkSessionId: mapped, session, reused: true }
          })
        }
        return ensureCreatedOrReused(session, probe)
      })
      return trackInFlight(session, work)
    } catch (error) {
      return { ok: false, carrier: 'O4', reason: 'error', error: errText(error) }
    }
  }

  function formatDigest (digest) {
    if (typeof digest === 'string') return digest
    if (digest == null) return ''
    if (typeof digest === 'number' || typeof digest === 'boolean' || typeof digest === 'bigint') return safeText(digest)
    if (Array.isArray(digest)) {
      const lines = []
      for (const item of digest.slice(0, 20)) {
        const s = safeText(item).trim()
        if (s) lines.push(s)
      }
      return lines.join('\n')
    }
    if (typeof digest === 'object') {
      const parts = []
      for (const key of ['task', 'step', 'elapsed', 'last']) {
        const raw = digest[key]
        if (raw === undefined || raw === null) continue
        const s = safeText(raw).trim()
        if (s) parts.push(key + ': ' + s)
      }
      if (parts.length > 0) return parts.join('\n')
      for (const key of ['text', 'summary', 'content', 'message']) {
        const s = safeText(digest[key]).trim()
        if (s) return s
      }
    }
    return ''
  }

  function formatWindow (win) {
    if (typeof win === 'string') return win
    if (win == null) return ''
    if (typeof win === 'number' || typeof win === 'boolean' || typeof win === 'bigint') return safeText(win)
    if (Array.isArray(win)) {
      const recent = win.length > 6 ? win.slice(-6) : win.slice()
      const lines = []
      for (const item of recent) {
        if (item == null) continue
        if (typeof item === 'string') {
          if (item.trim()) lines.push(item)
        } else if (typeof item === 'number' || typeof item === 'boolean' || typeof item === 'bigint') {
          const s = safeText(item)
          if (s.trim()) lines.push(s)
        } else if (typeof item === 'object') {
          const role = safeText(item.role !== undefined ? item.role : item.speaker).trim()
          const rawText = item.text !== undefined ? item.text
            : item.content !== undefined ? item.content
              : item.message !== undefined ? item.message : ''
          const body = safeText(rawText).trim()
          if (role && body) lines.push(role + '：' + body)
          else if (body) lines.push(body)
        }
      }
      return lines.join('\n')
    }
    if (typeof win === 'object') {
      const rawText = win.text !== undefined ? win.text : win.content !== undefined ? win.content : ''
      return safeText(rawText)
    }
    return ''
  }

  function buildTalkSystem (p) {
    try {
      const persona = p.persona
      const digest = formatDigest(p.digest)
      const win = formatWindow(p.window)
      const assembled = assembleTalkContext({
        persona,
        contract: TALK_CONTRACT,
        digest,
        window: win,
      })
      return assembled && typeof assembled.text === 'string' ? assembled.text : ''
    } catch {
      return ''
    }
  }

  function classifyError (error) {
    let text = ''
    try {
      if (error && typeof error === 'object') {
        text = [error.name, error.code, error.message].filter((x) => x != null).map(String).join(' ')
      } else if (error != null) {
        text = String(error)
      }
    } catch {}
    return /timeout|timed[\s_-]?out|超时/i.test(text) ? 'timeout' : 'error'
  }

  async function callSend (talkId, payload, budgetMs) {
    let sendFn = null
    try { sendFn = adapter && typeof adapter.sendTalk === 'function' ? adapter.sendTalk : null } catch { sendFn = null }
    if (!sendFn) return { status: 'error', error: new Error('sendTalk 不可用') }
    let sent
    try {
      sent = sendFn.call(adapter, talkId, payload)
    } catch (error) {
      return { status: classifyError(error) === 'timeout' ? 'timeout' : 'error', error }
    }
    let timer = null
    try {
      return await Promise.race([
        Promise.resolve(sent).then(
          (value) => ({ status: 'ok', value }),
          (error) => ({ status: classifyError(error) === 'timeout' ? 'timeout' : 'error', error }),
        ),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ status: 'timeout' }), budgetMs)
        }),
      ])
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  async function readToolCount (talkId) {
    let fn = null
    try { fn = adapter && typeof adapter.toolCallCount === 'function' ? adapter.toolCallCount : null } catch { fn = null }
    if (!fn) return 0
    try {
      const value = await fn.call(adapter, talkId)
      const n = Number(value)
      return Number.isFinite(n) && n > 0 ? n : 0
    } catch {
      return 0
    }
  }

  function toolCallsFromResult (value) {
    if (!value || typeof value !== 'object') return 0
    const raw = value.toolCalls
    if (typeof raw === 'number') return Number.isFinite(raw) && raw > 0 ? raw : 0
    if (Array.isArray(raw)) return raw.length
    if (raw && typeof raw === 'object') return Object.keys(raw).length
    return 0
  }

  async function ask (input) {
    try {
      const p = input && typeof input === 'object' ? input : {}
      const session = sessionKey(p.session)
      if (!session) return { ok: false, reason: 'invalid' }
      if (closedSessions.has(session)) return { ok: false, reason: 'hungup' }
      let talkId = getMapping(session)
      if (!talkId || !talkIds.has(talkId)) {
        const ensured = await ensure({ session })
        if (!ensured || !ensured.ok) {
          let reason = ensured && typeof ensured.reason === 'string' && ensured.reason ? ensured.reason : ''
          if (!reason) reason = ensured && ensured.fallback ? 'fallback' : 'not-ready'
          return { ok: false, reason }
        }
        if (closedSessions.has(session)) return { ok: false, reason: 'hungup' }
        talkId = ensured.talkSessionId
      }
      if (!talkId) return { ok: false, reason: 'not-ready' }
      statsState.asks++
      const t0 = readNow()
      const system = buildTalkSystem(p)
      const text = typeof p.text === 'string' ? p.text : safeText(p.text)
      const payload = {
        system,
        text,
        maxTokens,
        budgetMs: firstAudioBudgetMs,
      }
      const outcome = await callSend(talkId, payload, firstAudioBudgetMs)

      if (outcome.status === 'timeout') {
        emitSafe('talk/reply', { session, ok: false, chars: 0 })
        return { ok: false, reason: 'timeout', degraded: true }
      }
      if (outcome.status === 'error') {
        emitSafe('talk/reply', { session, ok: false, chars: 0 })
        return { ok: false, reason: 'error', degraded: true }
      }

      let res = outcome.value
      if (typeof res === 'string') res = { text: res }
      if (res && typeof res === 'object') {
        const errFlag = res.error
        const reasonText = typeof res.reason === 'string' ? res.reason : ''
        const codeText = typeof res.code === 'string' ? res.code : ''
        const timeoutFlag = res.timeout === true || res.timedOut === true ||
          reasonText === 'timeout' || codeText === 'timeout' ||
          (typeof errFlag === 'string' && /timeout|超时/i.test(errFlag))
        if (timeoutFlag) {
          emitSafe('talk/reply', { session, ok: false, chars: 0 })
          return { ok: false, reason: 'timeout', degraded: true }
        }
        if (res.ok === false || (errFlag !== undefined && errFlag !== null && errFlag !== false && errFlag !== '')) {
          emitSafe('talk/reply', { session, ok: false, chars: 0 })
          return { ok: false, reason: 'error', degraded: true }
        }
      } else if (res == null) {
        res = {}
      } else {
        res = {}
      }

      const directTools = toolCallsFromResult(res)
      const countedTools = await readToolCount(talkId)
      if (directTools > 0 || countedTools > 0) {
        statsState.toolViolations++
        emitSafe('talk/reply', { session, ok: false, chars: 0 })
        return { ok: false, reason: 'tool-violation' }
      }

      const replyText = typeof res.text === 'string' ? res.text : ''
      if (!replyText.trim()) {
        statsState.emptyReplies++
        emitSafe('talk/reply', { session, ok: false, chars: 0 })
        return { ok: false, reason: 'empty', degraded: true }
      }

      let measured = readNow() - t0
      if (!Number.isFinite(measured) || measured < 0) measured = 0
      const latencyRaw = Number(res.latencyMs)
      const latencyMs = res.latencyMs !== undefined && res.latencyMs !== null && Number.isFinite(latencyRaw) && latencyRaw >= 0
        ? latencyRaw
        : measured
      const hasFirstAudio = res.firstAudioMs !== undefined && res.firstAudioMs !== null && Number.isFinite(Number(res.firstAudioMs)) && Number(res.firstAudioMs) >= 0
      const firstAudioMs = hasFirstAudio ? Number(res.firstAudioMs) : undefined
      statsState.latencySamples.push(latencyMs)
      if (hasFirstAudio) statsState.firstAudioSamples.push(firstAudioMs)
      emitSafe('talk/reply', { session, ok: true, chars: replyText.length })
      const out = { ok: true, text: replyText, latencyMs }
      if (hasFirstAudio) out.firstAudioMs = firstAudioMs
      return out
    } catch (error) {
      return { ok: false, reason: classifyError(error), degraded: true }
    }
  }

  function hangup (arg) {
    try {
      let raw = arg
      if (arg && typeof arg === 'object' && !Array.isArray(arg) && Object.prototype.hasOwnProperty.call(arg, 'session')) raw = arg.session
      const session = sessionKey(raw)
      if (!session) return { ok: false, reason: 'invalid' }
      const talkId = getMapping(session)
      const hadMapping = Boolean(talkId)
      if (!hadMapping) {
        closedSessions.add(session)
        return { ok: true, disposed: false }
      }
      let disposeFn = null
      try { disposeFn = adapter && typeof adapter.dispose === 'function' ? adapter.dispose : null } catch { disposeFn = null }
      let disposed = false
      let pending = null
      if (disposeFn) {
        // 记录 hangup 已经处置该 id：即使异步 persist 稍后 resolve 进入 closed 分支，也不再二次 dispose。
        hangupHandledTalkIds.add(talkId)
        try {
          const out = disposeFn.call(adapter, talkId)
          if (isThenable(out)) {
            pending = Promise.resolve(out).then(
              (v) => !(v === false || (v && typeof v === 'object' && v.ok === false)),
              () => false,
            )
          } else {
            disposed = !(out === false || (out && typeof out === 'object' && out.ok === false))
          }
        } catch {
          disposed = false
        }
      }
      deleteMapping(session, talkId)
      if (talkId) {
        talkIds.delete(talkId)
        retiredTalkIds.add(talkId)
      }
      closedSessions.add(session)
      statsState.hangup++
      persistSafe()
      emitSafe('talk/hangup', { session })
      if (pending) return pending.then((ok) => ({ ok: true, disposed: ok }))
      return { ok: true, disposed }
    } catch (error) {
      return { ok: false, reason: 'error', disposed: false }
    }
  }

  function talkSessionFor (session) {
    try {
      const key = sessionKey(session)
      if (!key) return null
      if (closedSessions.has(key)) return null
      return getMapping(key) || null
    } catch {
      return null
    }
  }

  function isTalk (sid) {
    try {
      const id = sessionKey(sid)
      if (!id) return false
      if (retiredTalkIds.has(id)) return false
      if (talkIds.has(id)) return true
      try {
        if (mappingStore && typeof mappingStore.entries === 'function') {
          for (const [, v] of mappingStore.entries()) {
            if (normalizeTalkId(v) === id) return true
          }
        }
      } catch {}
      try {
        if (mappingStore && typeof mappingStore.load === 'function') {
          const loaded = mappingStore.load()
          if (loaded instanceof Map) {
            for (const [, v] of loaded) if (normalizeTalkId(v) === id) return true
          } else if (Array.isArray(loaded)) {
            for (const item of loaded) if (extractRecordTalkId(item) === id) return true
          } else if (loaded && typeof loaded === 'object') {
            for (const k of Object.keys(loaded)) if (normalizeTalkId(loaded[k]) === id) return true
          }
        }
      } catch {}
      for (const [, tid] of localMap) if (tid === id) return true
      return false
    } catch {
      return false
    }
  }

  function reinjectOutcomeBad (value) {
    if (value === false) return true
    if (value && typeof value === 'object') {
      if (value.ok === false || value.effective === false || value.reinjected === false) return true
    }
    return false
  }

  function onStep (input) {
    try {
      const p = input && typeof input === 'object' ? input : {}
      const session = sessionKey(p.session)
      const result = { contract: TALK_CONTRACT, chars: charLength(TALK_CONTRACT), reinjected: false }
      if (!p.compacted || !session || closedSessions.has(session)) return result
      let fn = null
      try { fn = adapter && typeof adapter.reinject === 'function' ? adapter.reinject : null } catch { fn = null }
      if (!fn) return result
      const talkId = getMapping(session)
      if (!talkId) return result
      let out
      try {
        out = fn.call(adapter, talkId, { contract: TALK_CONTRACT })
      } catch {
        return result
      }
      const succeed = () => {
        statsState.compactionReinjections++
        return { contract: TALK_CONTRACT, chars: charLength(TALK_CONTRACT), reinjected: true }
      }
      if (isThenable(out)) {
        return Promise.resolve(out).then(
          (value) => (reinjectOutcomeBad(value) ? result : succeed()),
          () => result,
        )
      }
      if (reinjectOutcomeBad(out)) return result
      result.reinjected = true
      statsState.compactionReinjections++
      return result
    } catch {
      return { contract: TALK_CONTRACT, chars: charLength(TALK_CONTRACT), reinjected: false }
    }
  }

  function stats () {
    const snapshot = {
      probes: statsState.probes,
      probesFailed: statsState.probesFailed,
      created: statsState.created,
      reused: statsState.reused,
      hangup: statsState.hangup,
      compactionReinjections: statsState.compactionReinjections,
      toolViolations: statsState.toolViolations,
      asks: statsState.asks,
      emptyReplies: statsState.emptyReplies,
      firstAudioSamples: statsState.firstAudioSamples.slice(),
      orphans: statsState.orphans.slice(),
    }
    try {
      Object.defineProperty(snapshot, 'latencySamples', {
        value: statsState.latencySamples.slice(),
        enumerable: false,
        configurable: true,
      })
      Object.defineProperty(snapshot, 'latencyMs', {
        value: statsState.latencySamples.length > 0 ? statsState.latencySamples[statsState.latencySamples.length - 1] : null,
        enumerable: false,
        configurable: true,
      })
      Object.defineProperty(snapshot, 'lastLatencyMs', {
        value: statsState.latencySamples.length > 0 ? statsState.latencySamples[statsState.latencySamples.length - 1] : null,
        enumerable: false,
        configurable: true,
      })
      Object.defineProperty(snapshot, 'lastFirstAudioMs', {
        value: statsState.firstAudioSamples.length > 0 ? statsState.firstAudioSamples[statsState.firstAudioSamples.length - 1] : null,
        enumerable: false,
        configurable: true,
      })
    } catch {}
    return snapshot
  }

  return { ensure, ask, hangup, isTalk, talkSessionFor, onStep, stats }
}

export { createTalkLane }
