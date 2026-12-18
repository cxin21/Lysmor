/** 插话路由编排层（M1-3；设计 §5.3 / §3.4 / §4.7、interjection §4.3.4/§4.10.2）：gate 规则层 → admission 动作层。
 *
 * 依赖注入、无全局状态（每个 createSayService 实例独立）：
 *   getAgent(session)      动态取宿主 agent（不缓存旧句柄；热重载后仍指向活对象）
 *   digestFor(session)     最小 digest {task,last}（M1 由 index 从 ownEvents 取，M2 progress.js 替换）
 *   workStateFor(session)  {workPhase:'thinking'|'streaming'|'tool', toolRunning:boolean, idle?:boolean}
 *   publish(eventFields)   事件总线（与 shared/events.js createEventBus().publish 同形；可缺省）
 *   measure(stage, fn)     打点（sys/metrics.js 的 measure 同形；可缺省）
 *   now() / newId()        可注入时钟与 id 生成器（测试确定性）
 *   schedule(fn, ms) / cancelSchedule(handle)  可注入调度器（测试确定性；默认 setTimeout + unref）
 *   reorderWindowMs        重排窗口（默认 300ms；仅接受有限数字 0..2000，数字或返回数字的函数供 config 活读）
 *
 * 接线要点（读 admission.js 真实签名后的结论）：
 *   admission 的 agent 是**构造时**注入（createAdmission({agent})），不是 admit 时传。
 *   因此这里按会话各建一个 admission 实例，给它一个动态转发代理（每次调用重新 getAgent(session)）：
 *   既保留 admission 的统计/去重/per-stop 幂等闩（每会话一份），又不缓存会过期的句柄。
 *   只调用 admission 公开方法 admit / afterStop / stats / dispose；gate.js 语义未改。
 *
 * 分类器（模型层）已接入：注入 classifier 时走 classifyUtterance（规则 → 模型 → 默认）；
 * gate.modelEnabled=false 时跳过模型，规则返回 null → §5.3 fail-safe 默认 work/L1（source:'default'），
 * 宁可污染上下文，不可漏指令。未注入 classifier 时保持旧「规则 + 默认 work」路径（兼容既有桩）。
 * 事件载荷不含用户正文（§3.7）：routed = {id, route, confidence, source, level?, why?, latencyMs}；
 * admitted = {id, result, turnBefore?, route, fallback?, outOfOrder?}（outOfOrder 为诊断增量字段）。
 *
 * X1（§4.7）：say({turnBefore}) —— 调用方在语音起点记下的轮号。expectedTurn 用它；
 * currentTurn 传给 admission 的是**函数**（重试时读活轮号）。不传 turnBefore 时 expectedTurn=当前轮（旧行为）。
 * X9（§4.7）：route=stop 且 workState.idle===true（turn/end 后、新 turn/start 前）→ 不调 admission（零 agent 调用），
 * 返回 result/action/why='idle' 与 ack '好，停了'。未见过任何事件的会话 idle 未知 → 保持原 cancel 行为。
 *
 * M6-1 H-1 / X3（§4.7 / S-11 / S-15）：
 *   seq 路径（客户端每页面携带 epoch + 每 final 递增 seq）：按 (session, epoch) 维护 seqLast 与 seqPending。
 *     - seq == seqLast + 1：**立即**处理（零额外等待，S-11 ack 与旧行为一样快）；处理完 seqLast=seq，
 *       若 pending 中已有 seq=last+1 的条目（缺口补齐）立即连续按 seq 升序 flush。
 *     - seq > seqLast + 1：进入 pending，最多等 reorderWindowMs（从入队起，due=arrival+window）；
 *       前序补齐时不等原 due 立即连续 flush；超时后按 seq 升序 flush 已到条目（跳过缺失）并推进 seqLast。
 *     - seq <= seqLast（同 epoch 旧序列）：utteranceId 已见 → 交 admission 走 duplicate（forceDuplicate 守卫）；
 *       未见 → 不调 agent，result:'none' + delivery:'none' + outOfOrder 诚实 ack。
 *     - 新 epoch：先把旧 epoch 的 pending 按 seq 升序 flush 完（跳过缺口），再切新 epoch（seqLast=0）；
 *       旧 epoch 记入 retired，之后迟到的旧 epoch 消息按过期处理（不复活旧 epoch）。
 *     - 无 seq 或 epoch 非法：忽略 seq，回退 t0-window（若带 t0）或同步旧路径。
 *   t0-only 路径（旧客户端/旧测试，best-effort）：带有限数字 t0、无有效 seq 时进入每会话 pending；
 *     effT0 = min(t0, arrival)（M-1 封顶，防客户端时钟超前/极大 t0 污染排序与 lastDeliveredT0）；
 *     due = max(arrival, effT0 + reorderWindowMs)；flush 只在 due<=now 的条目里按 effT0 升序
 *     （同 effT0 按到达序/入队序）取最小者，完整走 classify→admit→事件→返回，异步串行。
 *     该路径 ack 可能等待至多 reorderWindowMs（默认 300ms）；真实客户端走 seq 零等待路径。
 *   M-4 迟到守卫（统一覆盖所有 route，含 work/stop/note/newtask/talk）：t0-only 同会话同轮已有更晚的
 *     effT0 实际投递（effT0 < lastDeliveredT0）时，更早的 utterance 不再投递 host（不 steer/cancel/followup/inject），
 *     照常发布 routed + admitted（result:'none', delivery:'none', outOfOrder:true），ack「这句来晚了，没插进去」。
 *     晚到的旧指令/旧叫停不得推翻更新的指令。seq 路径按 seq 排序，不参与 t0 迟到比较（seq 优先）。
 *   同轮语义去重：仅 route==='work'；NFKC→小写→只保留汉字/字母/数字；与最近 10 条成功投递的 work 归一化文本
 *     完全相等 → 不调 agent，result:'duplicate'，照常发布事件，ack「这句刚说过了」。纯标点归一化为空不参与。
 *     同 utteranceId 的重复仍走 admission 幂等；只做完全归一化相同，不做模糊相似度合并。
 *   M-2 轮边界：pending 条目记录入队时轮号 turnAtEnqueue；若到期 flush 时 currentTurn 已变化且无 turnBefore，
 *     以入队时轮号作 expectedTurn 走 expired（不直接 steer 进新轮）；这类跨轮 pending 关闭自动重投
 *     （旧轮排队指令不得落入新轮）。即时到达的 turnBefore 旧轮消息保留 X1 一次重投，且经 admission
 *     retryOnlySameTurn 只允许投进首次过期判定看到的那一轮（若重投时轮又变，则 expired、零 agent）。
 *   M6-1b 复审补充：
 *     N-1 客户端 seq 只在真正交付 /voice/say 时消耗（空文本/dropped/失败 final 不占号），由 client.js 保证连续；
 *     N-2 seqLast 只增不减（Math.max）；缺口超时先 flush 高 seq 后，pending 中已过号（seq <= seqLast）的低 seq
 *         条目按 stale-seq 过期处理（none/outOfOrder、零 agent、不再改 seqLast），避免 3→2→4 乱序与后续再等窗口。
 *     N-3 dispose 同时取消 t0/seq 定时器与各会话 admission 的 expired 重投定时器；disposed 后 callAgent/admit/
 *         afterStop 一律不触达宿主 agent；后续 say 返回 E_DISPOSED。
 *     N-4 单活跃 epoch 取舍（不做多标签页并发）：每会话同一时刻只认一个活跃 epoch；多标签页/跨页交替说话时，
 *         非最近活跃页签的后续消息按 stale-seq 丢弃（result none/outOfOrder/ack late，不投递），直到其刷新生成新 epoch。
 *         若需支持多页并发，须按 (session, epoch) 隔离状态并另行规定跨 epoch 投递顺序（本期不做）。
 *     N-5 retiredEpochs 改为 Map LRU，上限 256（原 32）；同一会话超过 256 次 epoch 切换后最早退休 epoch 可能被
 *         淘汰而被误当新 epoch 切回——这是有界内存的极端残留（正常页面/刷新远达不到），在此文档记录取舍。
 */
import { classifyByRules as gateClassify } from './gate.js'
import { createAdmission } from './admission.js'
import { classifyUtterance } from './classifier.js'

const ACK = Object.freeze({
  work: '好，记下了',
  stop: '好，停了',
  stopFailed: '没停下来，只停了播',
  note: '这轮记着，通话完写进记忆',
  newtask: '好，手头这个做完就做',
  duplicate: '这句刚说过了',
  late: '这句来晚了，没插进去',
})

/** 回执文案（§5.3「用户听到」）：按路由 + admission 结果给句；stop 失败绝不谎称已停。
 *  outOfOrder（M-4 统一迟到）永远是诚实文案，不冒充成功/已停。正常 backchannel/talk 无需 ack → null。 */
export function ackFor(route, admission) {
  const r = route && typeof route === 'object' ? route.route : route
  if (admission && admission.outOfOrder) return ACK.late
  if (r === 'work') {
    if (admission && admission.result === 'duplicate') return ACK.duplicate
    return ACK.work
  }
  if (r === 'stop') {
    const failed = !!(admission && (admission.result === 'failed' || admission.delivery === 'failed'))
    return failed ? ACK.stopFailed : ACK.stop
  }
  if (r === 'note') return ACK.note
  if (r === 'newtask') return ACK.newtask
  return null
}

const DEFAULT_REORDER_WINDOW_MS = 300
const MAX_REORDER_WINDOW_MS = 2000
const MAX_SEMANTIC_REMEMBER = 10
const MAX_ADMITTED_IDS = 256
const MAX_RETIRED_EPOCHS = 256

/** 同轮语义去重归一化：全角→半角（NFKC）、小写、只保留汉字/字母/数字（去掉所有标点与空白）。 */
function normalizeUtterance(text) {
  const raw = typeof text === 'string' ? text : String(text === undefined || text === null ? '' : text)
  let s = raw
  try { s = raw.normalize('NFKC') } catch { s = raw }
  return s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

/** 默认 id 生成器：优先宿主同款 crypto.randomUUID（无 import）；缺随机源时退化为时间戳+随机后缀。 */
function defaultId() {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return 'u-' + c.randomUUID()
  return 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function put(obj, key, value) {
  if (value !== undefined) obj[key] = value
  return obj
}

/** 建插话服务（依赖注入，无全局状态）。返回 { say, turnStarted, currentTurn, afterStop, stats, dispose }。
 *  options（见文件头）：getAgent/digestFor/workStateFor/publish/measure/now/newId；schedule 可注入（测试替代 setTimeout）。
 *  gate 可注入（默认真 gate.js），只为测试六路由映射时模拟规则层不判的 talk/newtask；生产不传。 */
export function createSayService(options) {
  const o = options && typeof options === 'object' ? options : {}
  const getAgent = typeof o.getAgent === 'function' ? o.getAgent : () => null
  const digestFor = typeof o.digestFor === 'function' ? o.digestFor : () => ({})
  const workStateFor = typeof o.workStateFor === 'function' ? o.workStateFor : () => ({ workPhase: 'thinking', toolRunning: false })
  const publish = typeof o.publish === 'function' ? o.publish : null
  const measure = typeof o.measure === 'function' ? o.measure : null
  const now = typeof o.now === 'function' ? o.now : () => Date.now()
  const newId = typeof o.newId === 'function' ? o.newId : defaultId
  const usingDefaultSchedule = typeof o.schedule !== 'function'
  const scheduler = usingDefaultSchedule ? (fn, ms) => setTimeout(fn, ms) : o.schedule
  const cancelSchedule = usingDefaultSchedule
    ? (typeof clearTimeout === 'function' ? (h) => clearTimeout(h) : null)
    : (typeof o.cancelSchedule === 'function' ? o.cancelSchedule : (typeof o.clearSchedule === 'function' ? o.clearSchedule : null))
  const gate = o.gate && typeof o.gate.classifyByRules === 'function' ? o.gate : { classifyByRules: gateClassify }
  const classifier = o.classifier && typeof o.classifier.classify === 'function' ? o.classifier : null
  // WP-B（§4.3/§4.4）：可选说话对象判定器；无注入/无证据时旧路径零变化。
  const addresseeJudge = typeof o.addresseeJudge === 'function' ? o.addresseeJudge : null
  // WP-C H1：判定接受后才回调（供宿主触发上下文预取）；try/catch 隔离，绝不阻塞插话。
  const onAccepted = typeof o.onAccepted === 'function' ? o.onAccepted : null
  const modelEnabledFn = typeof o.modelEnabled === 'function' ? o.modelEnabled : null
  const modelEnabledConst = o.modelEnabled !== false
  const branchModeFn = typeof o.branchMode === 'function' ? o.branchMode : null
  function branchRulesActive(session) {
    if (!branchModeFn) return false
    try { return branchModeFn(session) === true } catch { return false }
  }
  function readModelEnabled() {
    if (modelEnabledFn) { try { return modelEnabledFn() !== false } catch { return true } }
    return modelEnabledConst
  }

  const admissions = new Map()   // session -> admission 实例（agent 代理绑定该 session）
  const turns = new Map()        // session -> 当前轮号（turn/start 记账，供 expectedTurn）
  const states = new Map()       // session -> { pending, timers, flushing, order, turnKey, lastDeliveredT0, semantic, admittedIds, seq... }
  let disposed = false
  let semanticDuplicates = 0
  let outOfOrderDrops = 0
  let ignoredAddressee = 0
  let addresseeErrors = 0

  function nowMs() {
    const t = Number(now())
    return Number.isFinite(t) ? t : Date.now()
  }

  /** 窗口只接受有限数字 0..2000（config 归一后是数字；非法/字符串/负数/超界回落默认 300）。 */
  function readReorderWindowMs() {
    let raw
    try { raw = typeof o.reorderWindowMs === 'function' ? o.reorderWindowMs() : o.reorderWindowMs } catch { raw = undefined }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_REORDER_WINDOW_MS
    if (raw < 0 || raw > MAX_REORDER_WINDOW_MS) return DEFAULT_REORDER_WINDOW_MS
    return raw
  }

  function callAgent(sid, method, args) {
    // M6-1b N-3：dispose 后任何迟到路径（含 admission 重投）都不得再触达宿主 agent。
    if (disposed) throw new Error('say: disposed')
    const agent = getAgent(sid)
    if (!agent || typeof agent[method] !== 'function') throw new Error('admission: agent.' + method + ' 不可用')
    const out = agent[method].apply(agent, args)
    // 宿主 cancel 可能是异步方法；admission 的 admit 是同步 API，事后的拒绝不能变成未捕获异常。
    if (out && typeof out.then === 'function') { try { out.catch(() => {}) } catch { /* ignore */ } }
    return out
  }

  function admissionFor(sid) {
    let a = admissions.get(sid)
    if (a) return a
    const proxy = {
      steer(msg) { return callAgent(sid, 'steer', [msg]) },
      followup(msg) { return callAgent(sid, 'followup', [msg]) },
      inject(msg) { return callAgent(sid, 'inject', [msg]) },
      cancel(cause, opts) { return callAgent(sid, 'cancel', [cause, opts]) },
    }
    a = createAdmission({
      agent: proxy,
      now,
      newId,
      schedule: scheduler,
      cancelSchedule,
      readCurrentTurn: (session) => currentTurn(session),
    })
    admissions.set(sid, a)
    return a
  }

  function currentTurn(session) {
    const sid = typeof session === 'string' ? session : ''
    if (!sid) return undefined
    return turns.has(sid) ? turns.get(sid) : undefined
  }

  function stateFor(sid) {
    let st = states.get(sid)
    if (st) return st
    st = {
      pending: [],
      timers: new Map(),
      flushing: false,
      order: 0,
      turnKey: currentTurn(sid),
      lastDeliveredT0: undefined,
      semantic: [],
      admittedIds: new Set(),
      // M6-1 H-1：按会话的 seq/epoch 状态（独立于旧 t0-only pending）
      seqEpoch: null,
      seqLast: 0,
      seqPending: new Map(), // seq -> entry {seq, epoch, arrival, due, pending, turnAtEnqueue, input, session, text, utteranceId, resolvers}
      seqTimers: new Map(),  // token -> {due, handle}
      seqLock: Promise.resolve(),
      seqDrainScheduled: false,
      // M6-1b N-5：retired epoch 用 Map LRU（上限 256），不再用易淘汰失效的 32 上限 Set。
      retiredEpochs: new Map(),
    }
    states.set(sid, st)
    return st
  }

  function clearTurnWindow(st, key) {
    st.turnKey = key
    st.lastDeliveredT0 = undefined
    st.semantic = []
  }

  function resetTurnState(sid, key) {
    const st = states.get(sid)
    if (!st) return
    if (st.turnKey === key) return
    clearTurnWindow(st, key)
  }

  function syncTurnState(sid, st) {
    const key = currentTurn(sid)
    if (st.turnKey !== key) clearTurnWindow(st, key)
  }

  function turnStarted(session, turn) {
    const sid = typeof session === 'string' ? session : ''
    if (!sid) return
    const n = Number(turn)
    if (!Number.isFinite(n)) return
    const prev = turns.has(sid) ? turns.get(sid) : undefined
    turns.set(sid, n)
    if (prev !== n) resetTurnState(sid, n)
  }

  /** stop 之后的滞留补唤醒（X2）：委托该会话 admission.afterStop（per-stop 幂等闩在 admission 内）。 */
  function afterStop(params) {
    if (disposed) return { rewoke: false }
    const p = params && typeof params === 'object' ? params : {}
    const sid = typeof p.session === 'string' ? p.session : ''
    if (!sid) return { rewoke: false }
    return admissionFor(sid).afterStop(p)
  }

  /** 聚合各会话 admission 的统计（副本）；含 expiredUnavailable/expiredRetries/duplicates/fallbacks/unknownRoutes 等。 */
  function stats() {
    const agg = {}
    for (const a of admissions.values()) {
      const s = a.stats() || {}
      for (const k of Object.keys(s)) { if (typeof s[k] === 'number' && Number.isFinite(s[k])) agg[k] = (agg[k] || 0) + s[k] }
    }
    for (const k of ['admitted', 'duplicates', 'expired', 'fallbacks', 'rewokes', 'expiredRetries', 'expiredUnavailable', 'unknownRoutes', 'alreadyPending']) {
      if (typeof agg[k] !== 'number') agg[k] = 0
    }
    agg.semanticDuplicates = semanticDuplicates
    agg.outOfOrder = outOfOrderDrops
    agg.ignoredAddressee = ignoredAddressee
    agg.addresseeErrors = addresseeErrors
    return agg
  }

  function publishEvent(fields) {
    if (!publish) return
    try { publish(fields) } catch { /* 事件发布失败不影响插话投递 */ }
  }

  /** 打点包装：measure 必须是 (stage, fn) 同形；无论注入实现返回什么，都尽量拿到 fn 的真实返回值。 */
  function measured(stage, fn) {
    if (!measure) return fn()
    let called = false
    let result
    const wrapped = () => { called = true; result = fn(); return result }
    const ret = measure(stage, wrapped)
    return called && ret === undefined ? result : ret
  }

  function unrefHandle(handle) {
    if (handle && typeof handle.unref === 'function') { try { handle.unref() } catch { /* ignore */ } }
  }

  function cancelOne(handle) {
    try {
      if (cancelSchedule) cancelSchedule(handle)
      else if (handle && typeof handle.cancel === 'function') handle.cancel()
    } catch { /* ignore */ }
  }

  // ── 旧 t0-only 路径：每会话 pending 窗口（best-effort；真实客户端走 seq 路径）─────────────

  /** 为最近到期条目排定时器；已有更早/同刻定时器时不重复排。可取消时顺手清掉更晚的旧定时器。 */
  function scheduleFlush(sid) {
    const st = stateFor(sid)
    if (st.flushing || !st.pending.length) return
    let earliest = Infinity
    for (const e of st.pending) if (e.due < earliest) earliest = e.due
    const cur = nowMs()
    if (earliest <= cur) { void flushSession(sid); return }
    for (const t of st.timers.values()) if (t.due <= earliest) return
    if (cancelSchedule) {
      for (const [tok, t] of Array.from(st.timers.entries())) {
        if (t.due > earliest) {
          try { cancelSchedule(t.handle) } catch { /* ignore */ }
          st.timers.delete(tok)
        }
      }
    }
    const delay = Math.max(0, earliest - cur)
    const token = Symbol('reorder-timer')
    const rec = { due: earliest, handle: undefined }
    st.timers.set(token, rec)
    let fired = false
    const cb = () => {
      fired = true
      if (st.timers.get(token) === rec) st.timers.delete(token)
      flushSession(sid).catch(() => {})
    }
    let handle
    try {
      handle = scheduler(cb, delay)
    } catch {
      if (st.timers.get(token) === rec) st.timers.delete(token)
      let fallbackOk = false
      try {
        if (typeof setTimeout === 'function') {
          const token2 = Symbol('reorder-timer-fallback')
          const rec2 = { due: earliest, handle: undefined }
          st.timers.set(token2, rec2)
          const cb2 = () => {
            if (st.timers.get(token2) === rec2) st.timers.delete(token2)
            flushSession(sid).catch(() => {})
          }
          const h2 = setTimeout(cb2, delay)
          rec2.handle = h2
          unrefHandle(h2)
          fallbackOk = true
        }
      } catch { fallbackOk = false }
      if (!fallbackOk) void flushSession(sid)
      return
    }
    if (!fired && st.timers.get(token) === rec) {
      rec.handle = handle
      unrefHandle(handle)
    }
  }

  /** 按 due<=now 的 effT0 升序（同 effT0 按到达序/入队序）串行投递，直到没有到期条目；最后为剩余条目排下一个定时器。 */
  async function flushSession(sid) {
    const st = stateFor(sid)
    if (st.flushing) return
    st.flushing = true
    try {
      for (;;) {
        const cur = nowMs()
        let best = null
        let bestIdx = -1
        for (let i = 0; i < st.pending.length; i++) {
          const e = st.pending[i]
          if (e.due > cur) continue
          if (!best || e.effT0 < best.effT0 || (e.effT0 === best.effT0 && (e.arrival < best.arrival || (e.arrival === best.arrival && e.order < best.order)))) {
            best = e
            bestIdx = i
          }
        }
        if (!best) break
        st.pending.splice(bestIdx, 1)
        let out
        try {
          out = await processSay(best.input, best.session, best.text, best.utteranceId, {
            mode: 't0',
            pending: true,
            effT0: best.effT0,
            turnAtEnqueue: best.turnAtEnqueue,
          })
        } catch (e) {
          out = { ok: false, error: String((e && e.message) || e) }
        }
        try { best.resolve(out) } catch { /* ignore */ }
      }
    } finally {
      st.flushing = false
      scheduleFlush(sid)
    }
  }

  function enqueueSay(session, p, text, utteranceId, rawT0) {
    const st = stateFor(session)
    const arrival = nowMs()
    // M-1：有效 t0 封顶到 arrival（未来/极大/客户端时钟超前不会污染排序键与 lastDeliveredT0）。
    const effT0 = Math.min(rawT0, arrival)
    const windowMs = readReorderWindowMs()
    const due = Math.max(arrival, effT0 + windowMs)
    const turnAtEnqueue = currentTurn(session)
    return new Promise((resolve) => {
      st.order += 1
      st.pending.push({ rawT0, effT0, arrival, due, order: st.order, turnAtEnqueue, input: p, session, text, utteranceId, resolve })
      if (due <= nowMs()) void flushSession(session)
      else scheduleFlush(session)
    })
  }

  // ── H-1 seq/epoch 路径：正常顺序零等待；缺口窗口等待补齐/超时；新 epoch 切换 ─────────────

  function withSeqLock(sid, fn) {
    const st = stateFor(sid)
    const run = st.seqLock.then(fn, fn)
    st.seqLock = run.then(() => undefined, () => undefined)
    return run
  }

  function cancelSeqTimers(st) {
    for (const t of st.seqTimers.values()) cancelOne(t.handle)
    st.seqTimers.clear()
  }

  function scheduleSeqDrain(sid) {
    const st = stateFor(sid)
    if (disposed || st.seqDrainScheduled) return
    st.seqDrainScheduled = true
    withSeqLock(sid, async () => {
      st.seqDrainScheduled = false
      await drainSeqLocked(sid, st)
    }).catch(() => { st.seqDrainScheduled = false })
  }

  function scheduleSeqTimer(sid, st) {
    if (disposed) return
    if (!st.seqPending.size) { cancelSeqTimers(st); return }
    let earliest = Infinity
    for (const e of st.seqPending.values()) if (e.due < earliest) earliest = e.due
    const cur = nowMs()
    if (earliest <= cur) { scheduleSeqDrain(sid); return }
    for (const t of st.seqTimers.values()) if (t.due <= earliest) return
    if (cancelSchedule) {
      for (const [tok, t] of Array.from(st.seqTimers.entries())) {
        if (t.due > earliest) {
          try { cancelSchedule(t.handle) } catch { /* ignore */ }
          st.seqTimers.delete(tok)
        }
      }
    }
    const delay = Math.max(0, earliest - cur)
    const token = Symbol('seq-timer')
    const rec = { due: earliest, handle: undefined }
    st.seqTimers.set(token, rec)
    let fired = false
    const cb = () => {
      fired = true
      if (st.seqTimers.get(token) === rec) st.seqTimers.delete(token)
      withSeqLock(sid, async () => { await drainSeqLocked(sid, st) }).catch(() => {})
    }
    let handle
    try {
      handle = scheduler(cb, delay)
    } catch {
      if (st.seqTimers.get(token) === rec) st.seqTimers.delete(token)
      let fallbackOk = false
      try {
        if (typeof setTimeout === 'function') {
          const token2 = Symbol('seq-timer-fallback')
          const rec2 = { due: earliest, handle: undefined }
          st.seqTimers.set(token2, rec2)
          const cb2 = () => {
            if (st.seqTimers.get(token2) === rec2) st.seqTimers.delete(token2)
            withSeqLock(sid, async () => { await drainSeqLocked(sid, st) }).catch(() => {})
          }
          const h2 = setTimeout(cb2, delay)
          rec2.handle = h2
          unrefHandle(h2)
          fallbackOk = true
        }
      } catch { fallbackOk = false }
      if (!fallbackOk) scheduleSeqDrain(sid)
      return
    }
    if (!fired && st.seqTimers.get(token) === rec) {
      rec.handle = handle
      unrefHandle(handle)
    }
  }

  async function processSeqEntryLocked(session, st, entry) {
    // M6-1b N-2：已过号（seq <= seqLast）的条目绝不投递、绝不改 seqLast，按 stale-seq 过期/重复收口。
    if (entry.seq <= st.seqLast) {
      let stale
      try {
        stale = await processSay(entry.input, entry.session, entry.text, entry.utteranceId, { mode: 'seq', pending: false, seqStale: true })
      } catch (e) {
        stale = { ok: false, error: String((e && e.message) || e) }
      }
      return stale
    }
    let out
    try {
      out = await processSay(entry.input, entry.session, entry.text, entry.utteranceId, {
        mode: 'seq',
        pending: entry.pending === true,
        turnAtEnqueue: entry.turnAtEnqueue,
        seq: entry.seq,
        epoch: entry.epoch,
      })
    } catch (e) {
      out = { ok: false, error: String((e && e.message) || e) }
    }
    // M6-1b N-2：seqLast 只增不减（超时乱序 flush 高 seq 后，低 seq 不能再把它拉回去）。
    if (entry.seq > st.seqLast) st.seqLast = entry.seq
    return out
  }

  async function drainSeqLocked(session, st) {
    for (;;) {
      if (!st.seqPending.size) break
      // M6-1b N-2：seqLast 已推进后，pending 里 seq<=seqLast 的迟到低 seq 立刻按过期收口（不等自己的 due、不投递）。
      const staleSeqs = []
      for (const s of st.seqPending.keys()) if (s <= st.seqLast) staleSeqs.push(s)
      if (staleSeqs.length) {
        staleSeqs.sort((a, b) => a - b)
        for (const s of staleSeqs) {
          const e = st.seqPending.get(s)
          st.seqPending.delete(s)
          const out = await processSeqEntryLocked(session, st, e)
          for (const r of e.resolvers) { try { r(out) } catch { /* ignore */ } }
        }
        continue
      }
      const nextExpected = st.seqLast + 1
      let chosen = null
      if (st.seqPending.has(nextExpected)) {
        chosen = st.seqPending.get(nextExpected)
      } else {
        const cur = nowMs()
        let minTimed = Infinity
        for (const [s, e] of st.seqPending) {
          if (e.due <= cur && s < minTimed) minTimed = s
        }
        if (minTimed !== Infinity) chosen = st.seqPending.get(minTimed)
      }
      if (!chosen) break
      st.seqPending.delete(chosen.seq)
      const out = await processSeqEntryLocked(session, st, chosen)
      for (const r of chosen.resolvers) { try { r(out) } catch { /* ignore */ } }
    }
    scheduleSeqTimer(session, st)
  }

  async function flushOldSeqPendingLocked(session, st) {
    cancelSeqTimers(st)
    const entries = Array.from(st.seqPending.values()).sort((a, b) => a.seq - b.seq)
    st.seqPending.clear()
    for (const e of entries) {
      const out = await processSeqEntryLocked(session, st, e)
      for (const r of e.resolvers) { try { r(out) } catch { /* ignore */ } }
    }
  }

  async function switchSeqEpochLocked(session, st, newEpoch) {
    await flushOldSeqPendingLocked(session, st)
    const old = st.seqEpoch
    if (typeof old === 'string' && old) {
      // M6-1b N-5：Map LRU 保留最近退休的 epoch（上限 256）；极旧 epoch 被淘汰是记录在案的极端残留。
      st.retiredEpochs.delete(old)
      st.retiredEpochs.set(old, true)
      while (st.retiredEpochs.size > MAX_RETIRED_EPOCHS) st.retiredEpochs.delete(st.retiredEpochs.keys().next().value)
    }
    st.seqEpoch = newEpoch
    st.seqLast = 0
    st.seqPending.clear()
    cancelSeqTimers(st)
  }

  function handleSeqSay(session, p, text, utteranceId, seq, epoch) {
    const st = stateFor(session)
    let resolveOut
    const promise = new Promise((resolve) => { resolveOut = resolve })
    withSeqLock(session, async () => {
      if (disposed) { resolveOut({ ok: false, error: 'E_DISPOSED' }); return }
      if (st.seqEpoch === null) {
        st.seqEpoch = epoch
        st.seqLast = 0
      } else if (st.seqEpoch !== epoch) {
        if (st.retiredEpochs.has(epoch)) {
          const out = await processSay(p, session, text, utteranceId, { mode: 'seq', pending: false, seqStale: true })
          resolveOut(out)
          return
        }
        await switchSeqEpochLocked(session, st, epoch)
      }
      if (seq <= st.seqLast) {
        const out = await processSay(p, session, text, utteranceId, { mode: 'seq', pending: false, seqStale: true })
        resolveOut(out)
        return
      }
      if (seq === st.seqLast + 1) {
        // 正常顺序：零等待立即处理；处理完若有缺口等待者已可衔接，立即连续 flush（不拖慢本条 ack）。
        const entry = {
          seq,
          epoch,
          arrival: nowMs(),
          due: nowMs(),
          pending: false,
          turnAtEnqueue: currentTurn(session),
          input: p,
          session,
          text,
          utteranceId,
          resolvers: [resolveOut],
        }
        const out = await processSeqEntryLocked(session, st, entry)
        resolveOut(out)
        // 缺口等待者已经可衔接：排到当前锁任务之后立即 drain（让本条 ack 先回调用方，再连续处理后续 seq）。
        if (st.seqPending.size) scheduleSeqDrain(session)
        return
      }
      // 缺口：等待最多 window（从入队起）；补齐或超时后按 seq 升序 flush。
      if (st.seqPending.has(seq)) {
        const existing = st.seqPending.get(seq)
        if (existing.utteranceId === utteranceId) existing.resolvers.push(resolveOut)
        else {
          const out = await processSay(p, session, text, utteranceId, { mode: 'seq', pending: false, seqStale: true })
          resolveOut(out)
        }
        return
      }
      const arrival = nowMs()
      const entry = {
        seq,
        epoch,
        arrival,
        due: arrival + readReorderWindowMs(),
        pending: true,
        turnAtEnqueue: currentTurn(session),
        input: p,
        session,
        text,
        utteranceId,
        resolvers: [resolveOut],
      }
      st.seqPending.set(seq, entry)
      await drainSeqLocked(session, st)
    }).catch((e) => {
      resolveOut({ ok: false, error: String((e && e.message) || e) })
    })
    return promise
  }

  // ── 统一处理流程 ───────────────────────────────────────────────────────────

  function deliveryHappened(adm) {
    if (!adm) return false
    return adm.result === 'steered' || adm.result === 'queued' || adm.result === 'started'
  }

  function outOfOrderResult(session, utteranceId, routeInfo, tbPayload, why) {
    outOfOrderDrops += 1
    const adm = { utterance: utteranceId, route: routeInfo.route, action: 'none', result: 'none', delivery: 'none', why, outOfOrder: true, at: nowMs() }
    put(adm, 'turnBefore', tbPayload)
    publishEvent({
      session,
      lane: 'work',
      type: 'utterance/admitted',
      payload: put(put(put(put(put({}, 'id', utteranceId), 'result', 'none'), 'turnBefore', tbPayload), 'route', routeInfo.route), 'outOfOrder', true),
    })
    return { ok: true, session, utteranceId, route: routeInfo, admission: adm, ack: ackFor(routeInfo, adm), outOfOrder: true }
  }

  async function processSay(p, session, text, utteranceId, meta) {
    const m = meta && typeof meta === 'object' ? meta : {}
    const mode = m.mode === 't0' || m.mode === 'seq' ? m.mode : 'sync'
    const hasT0 = mode === 't0' && typeof m.effT0 === 'number' && Number.isFinite(m.effT0)
    const effT0 = hasT0 ? m.effT0 : undefined
    const isPending = m.pending === true
    const seqStale = m.seqStale === true
    try {
      let state = {}
      try { state = workStateFor(session) || {} } catch { state = {} }
      const workPhase = typeof state.workPhase === 'string' ? state.workPhase : 'thinking'
      const toolRunning = typeof state.toolRunning === 'boolean' ? state.toolRunning : undefined
      const idle = state.idle === true
      let digest = {}
      try { digest = digestFor(session) || {} } catch { digest = {} }

      // WP-B（§4.4）：排序/迟到/stale 判定之后、gate/classifier 之前做说话对象判定。
      // 被忽略句不调 classifier/admission/agent、不发 routed/admitted、不推进 lastDeliveredT0；
      // seq 由 processSeqEntryLocked 照常推进；t0 pending 已出队即视为消费。
      const st = stateFor(session)
      syncTurnState(session, st)
      const lateT0Now = () => hasT0 && Number.isFinite(st.lastDeliveredT0) && effT0 < st.lastDeliveredT0
      const accepted = () => {
        if (!onAccepted || seqStale || lateT0Now()) return
        try { onAccepted(session, text) } catch { /* 回调失败隔离，不影响插话 */ }
      }
      let addresseePromise = null
      if (addresseeJudge && p.addressee && typeof p.addressee === 'object' && !Array.isArray(p.addressee) && !seqStale && !lateT0Now()) {
        // WP-C M1/H1：先启动语义判定（微任务同步启动，不 await），与下方路由分类并行；
        // 只有判定未忽略且非 stale/迟到才调用 onAccepted（宿主据此触发 W 上下文预取）。
        const addresseeInput = { text, acoustic: p.addressee, session }
        addresseePromise = Promise.resolve().then(async () => {
          try {
            return await addresseeJudge(addresseeInput)
          } catch {
            addresseeErrors += 1
            return null
          }
        })
      }
      if (!addresseePromise) accepted()

      const tStart = Number(now())
      let verdict
      if (classifier) {
        // v5 通话分支模式：路由交给 Listener 分支/热控制统一判断；只保留确定性 backchannel 规则快路径。
        // stop 不能在这里直接短路：gate 的 STOP_WORDS 同时含 yield（停/停一下）与 cancel（取消/别做了），
        // 直接返回会漏掉 action 与 noCancel 标记，导致「停一下」被当成 cancel 任务；统一走 routeClassifier。
        const routeRules = branchRulesActive(session)
          ? (input) => {
              try {
                const r = gate.classifyByRules(input)
                if (r && typeof r === 'object' && r.route === 'backchannel') return r
                return null
              } catch { return null }
            }
          : gate.classifyByRules
        verdict = await measured('route_ms', () => classifyUtterance({
          text, digest, workPhase, toolRunning, rules: routeRules, classifier, modelEnabled: readModelEnabled(), session, utteranceId, acoustic: p.addressee,
        }))
      } else {
        verdict = await measured('route_ms', () => gate.classifyByRules({ text, digest, workPhase, toolRunning }))
      }
      const t1 = Number(now())
      const elapsed = Number.isFinite(t1 - tStart) ? Math.max(0, t1 - tStart) : 0
      const ruleLatency = verdict && Number.isFinite(Number(verdict.latencyMs)) ? Number(verdict.latencyMs) : 0
      const latencyMs = Math.max(elapsed, ruleLatency, 0)

      let routeInfo
      if (classifier) {
        const v = verdict && typeof verdict === 'object' ? verdict : {}
        const route = typeof v.route === 'string' && v.route ? v.route : 'work'
        const source = typeof v.source === 'string' && v.source ? v.source : 'default'
        const rawConf = Number(v.confidence)
        const confidence = Number.isFinite(rawConf) ? rawConf : (source === 'rule' ? 1 : 0)
        routeInfo = { route, confidence, source, latencyMs }
        put(routeInfo, 'level', v.level)
        put(routeInfo, 'why', v.why)
        if (v.noCancel === true) routeInfo.noCancel = true
      } else if (verdict && typeof verdict.route === 'string') {
        routeInfo = { route: verdict.route, confidence: Number.isFinite(Number(verdict.confidence)) ? Number(verdict.confidence) : 1, source: verdict.source || 'rule', latencyMs }
        put(routeInfo, 'level', verdict.level)
        put(routeInfo, 'why', verdict.why)
      } else {
        // §5.3 fail-safe：规则未命中且未注入 classifier → 默认 work/L1。
        routeInfo = { route: 'work', confidence: 0.5, source: 'default', level: 'L1', why: '规则未命中', latencyMs }
      }

      if (addresseePromise) {
        const addressee = await addresseePromise
        if (addressee && typeof addressee === 'object' && (addressee.target === 'other' || addressee.respond === false)) {
          ignoredAddressee += 1
          // §3.7：只发白名单诊断字段，绝不带正文/why。
          const ignoredPayload = { id: utteranceId }
          put(ignoredPayload, 'target', addressee.target)
          put(ignoredPayload, 'source', addressee.source)
          put(ignoredPayload, 'confidence', addressee.confidence)
          put(ignoredPayload, 'reason', addressee.reason)
          put(ignoredPayload, 'latencyMs', addressee.latencyMs)
          publishEvent({ session, lane: 'work', type: 'utterance/ignored', payload: ignoredPayload })
          const addresseeOut = {}
          put(addresseeOut, 'target', addressee.target)
          put(addresseeOut, 'source', addressee.source)
          put(addresseeOut, 'confidence', addressee.confidence)
          put(addresseeOut, 'reason', addressee.reason)
          if (typeof addressee.latencyMs === 'number' && Number.isFinite(addressee.latencyMs)) addresseeOut.latencyMs = addressee.latencyMs
          return {
            ok: true, session, utteranceId, ignored: true, addressed: false, addressee: addresseeOut, route: null,
            admission: { result: 'none', action: 'none', why: 'not-addressed', delivery: 'none' }, ack: null,
          }
        }
      }
      if (addresseePromise) accepted()
      publishEvent({
        session,
        lane: 'work',
        type: 'utterance/routed',
        // §3.7：{id, route, confidence, source, level?, latencyMs}（why 为诊断附加字段，不含正文）
        payload: put(put(put(put(put(put(put({}, 'id', utteranceId), 'route', routeInfo.route), 'confidence', routeInfo.confidence), 'source', routeInfo.source), 'level', routeInfo.level), 'why', routeInfo.why), 'latencyMs', routeInfo.latencyMs),
      })

      const turn = currentTurn(session)
      const tbPayload = Number.isFinite(turn) ? turn : undefined
      const tbRaw = p.turnBefore
      const hasTurnBefore = tbRaw !== undefined && tbRaw !== null && tbRaw !== '' && Number.isFinite(Number(tbRaw))
      const turnAtEnqueue = m.turnAtEnqueue
      // M-2：pending 条目记录入队轮号；到期时若轮已变且无 turnBefore，按入队时旧轮判定 expired（不直接 steer 进新轮）。
      const turnChangedSinceEnqueue = isPending && Number.isFinite(turnAtEnqueue) && Number.isFinite(turn) && turnAtEnqueue !== turn
      const expectedTurn = hasTurnBefore ? Number(tbRaw) : (turnChangedSinceEnqueue ? turnAtEnqueue : turn)
      syncTurnState(session, st)

      // M-4：同轮任何 route 的迟到者（有效 t0 早于已投递最近 effT0）都不再投递 host，事件照发、诚实 ack。
      if (hasT0 && Number.isFinite(st.lastDeliveredT0) && effT0 < st.lastDeliveredT0) {
        return outOfOrderResult(session, utteranceId, routeInfo, tbPayload, 'out-of-order')
      }

      // 旧 seq/retired epoch：utteranceId 已见 → 交 admission duplicate；未见 → 不调 agent，none + outOfOrder。
      if (seqStale) {
        if (!st.admittedIds.has(utteranceId)) {
          return outOfOrderResult(session, utteranceId, routeInfo, tbPayload, 'stale-seq')
        }
        // 已见 utteranceId：继续走 admission（forceDuplicate 守卫），跳过 idle/语义去重。
      }

      // X9：空闲轮（turn/end 后、新 turn/start 前）的「停」不再 cancel（零 agent 调用），照常发布事件。
      if (routeInfo.route === 'stop' && idle && !seqStale) {
        const idleAdm = { result: 'none', action: 'none', why: 'idle' }
        publishEvent({
          session,
          lane: 'work',
          type: 'utterance/admitted',
          payload: put(put(put(put({}, 'id', utteranceId), 'result', idleAdm.result), 'turnBefore', tbPayload), 'route', routeInfo.route),
        })
        return { ok: true, session, utteranceId, route: routeInfo, admission: idleAdm, ack: ackFor(routeInfo, idleAdm) }
      }

      // v5：显式“停/别说了”只让语音层让出（客户端已本地 duck，accepted 后提交停播），
      // 不进入任务总线、不取消 W 正在执行的任务；只有 cancel 动作才走下面的 admission.cancel。
      if (routeInfo.route === 'stop' && routeInfo.noCancel === true) {
        const yieldAdm = { result: 'none', action: 'none', why: 'stop-speaking-only', delivery: 'none' }
        publishEvent({
          session,
          lane: 'work',
          type: 'utterance/admitted',
          payload: put(put(put(put({}, 'id', utteranceId), 'result', yieldAdm.result), 'turnBefore', tbPayload), 'route', 'stop'),
        })
        return { ok: true, session, utteranceId, route: routeInfo, admission: yieldAdm, ack: '好，停了' }
      }

      // X3 同轮语义去重：仅 work 的 steer 类；完全归一化相同才合并（不做模糊相似度）。
      const norm = normalizeUtterance(text)
      const seenUtteranceId = st.admittedIds.has(utteranceId)
      if (routeInfo.route === 'work' && norm && !seenUtteranceId && !seqStale && st.semantic.indexOf(norm) >= 0) {
        semanticDuplicates += 1
        const dupAdm = { utterance: utteranceId, route: routeInfo.route, result: 'duplicate', why: 'same-turn-duplicate', at: nowMs() }
        put(dupAdm, 'turnBefore', tbPayload)
        publishEvent({
          session,
          lane: 'work',
          type: 'utterance/admitted',
          payload: put(put(put(put({}, 'id', utteranceId), 'result', 'duplicate'), 'turnBefore', tbPayload), 'route', routeInfo.route),
        })
        return { ok: true, session, utteranceId, route: routeInfo, admission: dupAdm, ack: ackFor(routeInfo, dupAdm) }
      }

      // X1：turnBefore 是语音起点记下的轮号；缺省回落到当前轮（旧行为）。currentTurn 传函数让 admission 重试读活值。
      // M-2：跨轮 pending 关闭自动重投；其余 say 路径要求重投只投进首次过期判定看到的那一轮（admission 缺省仍保留旧 H-3 行为）。
      const adm = measured('admit_ms', () => admissionFor(session).admit({
        utteranceId,
        route: routeInfo.route,
        level: routeInfo.level,
        text,
        session,
        expectedTurn,
        currentTurn: () => currentTurn(session),
        toolRunning,
        retryOnlySameTurn: true,
        retryExpiredOnce: turnChangedSinceEnqueue ? false : undefined,
        forceDuplicate: seqStale && seenUtteranceId ? true : undefined,
      }))
      const admissionOut = Object.assign({}, adm)
      if (!st.admittedIds.has(utteranceId)) {
        st.admittedIds.add(utteranceId)
        while (st.admittedIds.size > MAX_ADMITTED_IDS) st.admittedIds.delete(st.admittedIds.values().next().value)
      }

      // X2：stop 成功（cancel 已发出）后立刻检查收件箱滞留并补一次 followup；
      // turn/end(aborted) 的接线路径也会调用同会话 admission.afterStop（per-stop 幂等闩保证只一次）。
      if (routeInfo.route === 'stop' && adm && adm.result === 'started') {
        let inbox = {}
        try {
          const agent = getAgent(session)
          if (agent && agent.inbox && typeof agent.inbox === 'object') inbox = agent.inbox
        } catch { inbox = {} }
        try {
          const rw = admissionFor(session).afterStop({ session, turn: Number.isFinite(Number(turn)) ? Number(turn) : undefined, inbox })
          if (rw) admissionOut.rewoke = rw
        } catch { /* 补唤醒失败不影响 stop 回执 */ }
      }

      publishEvent({
        session,
        lane: 'work',
        type: 'utterance/admitted',
        // §3.7：{id, result, turnBefore?}
        payload: put(put(put(put(put({}, 'id', utteranceId), 'result', adm && adm.result), 'turnBefore', tbPayload), 'route', routeInfo.route), 'fallback', adm && adm.fallback),
      })

      // 仅 t0-only 路径的实际投递（steered/queued/started）才推进 lastDeliveredT0（用封顶后的 effT0）；
      // seq 路径按 seq 排序（seq 优先），不参与 t0 迟到基线。
      if (hasT0 && deliveryHappened(admissionOut)) {
        if (!Number.isFinite(st.lastDeliveredT0) || effT0 > st.lastDeliveredT0) st.lastDeliveredT0 = effT0
      }
      if (routeInfo.route === 'work' && deliveryHappened(admissionOut) && norm && st.semantic.indexOf(norm) < 0) {
        st.semantic.push(norm)
        while (st.semantic.length > MAX_SEMANTIC_REMEMBER) st.semantic.shift()
      }

      return {
        ok: true,
        session,
        utteranceId,
        route: routeInfo,
        admission: admissionOut,
        ack: ackFor(routeInfo, admissionOut),
      }
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) }
    }
  }

  async function say(input) {
    // WP-B：p 即 input，保留 addressee 原始证据对象；seq/t0 pending 存 input 引用，到期 flush 仍可判定。
    const p = input && typeof input === 'object' ? input : {}
    const session = typeof p.session === 'string' ? p.session : ''
    const text = typeof p.text === 'string' ? p.text : ''
    if (!session) return { ok: false, error: 'E_NO_BIND' }
    if (!text.trim()) return { ok: false, error: 'E_ASR_EMPTY' }
    if (disposed) return { ok: false, error: 'E_DISPOSED' }
    let utteranceId = typeof p.utteranceId === 'string' && p.utteranceId ? p.utteranceId : ''
    if (!utteranceId) {
      try { utteranceId = String(newId() || '') } catch { utteranceId = '' }
      if (!utteranceId) utteranceId = defaultId()
    }
    const rawT0 = p.t0
    const hasT0 = typeof rawT0 === 'number' && Number.isFinite(rawT0)
    const rawSeq = p.seq
    const hasSeq = typeof rawSeq === 'number' && Number.isInteger(rawSeq) && rawSeq >= 1
    const epoch = typeof p.epoch === 'string' && p.epoch.trim() ? p.epoch.trim() : ''
    if (hasSeq && epoch) return await handleSeqSay(session, p, text, utteranceId, rawSeq, epoch)
    if (hasT0) return await enqueueSay(session, p, text, utteranceId, rawT0)
    return await processSay(p, session, text, utteranceId, { mode: 'sync' })
  }

  /** 清理重排/缺口定时器、各会话 admission 的 expired 重投定时器，并让仍在 pending 的 say 回执明确失败（不静默挂起）；
   *  M6-1b N-3：disposed 后 callAgent/admit/afterStop 一律不再触达宿主 agent；供测试/宿主卸载使用。 */
  function dispose() {
    disposed = true
    for (const st of states.values()) {
      for (const t of st.timers.values()) cancelOne(t.handle)
      st.timers.clear()
      const pend = st.pending.splice(0)
      for (const e of pend) {
        try { e.resolve({ ok: false, error: 'E_DISPOSED' }) } catch { /* ignore */ }
      }
      for (const t of st.seqTimers.values()) cancelOne(t.handle)
      st.seqTimers.clear()
      const sp = Array.from(st.seqPending.values())
      st.seqPending.clear()
      for (const e of sp) {
        for (const r of e.resolvers) {
          try { r({ ok: false, error: 'E_DISPOSED' }) } catch { /* ignore */ }
        }
      }
    }
    // M6-1b N-3：取消各会话 admission 尚未触发的 expired 200ms 重投定时器（否则卸载后仍会 steer 旧 agent）。
    for (const a of admissions.values()) {
      try { if (a && typeof a.dispose === 'function') a.dispose() } catch { /* ignore */ }
    }
  }

  return { say, turnStarted, currentTurn, afterStop, stats, dispose }
}
