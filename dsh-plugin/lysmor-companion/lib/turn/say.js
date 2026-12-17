/** 插话路由编排层（M1-3；设计 §5.3 / §3.4 / §4.7、interjection §4.3.4/§4.10.2）：gate 规则层 → admission 动作层。
 *
 * 依赖注入、无全局状态（每个 createSayService 实例独立）：
 *   getAgent(session)      动态取宿主 agent（不缓存旧句柄；热重载后仍指向活对象）
 *   digestFor(session)     最小 digest {task,last}（M1 由 index 从 ownEvents 取，M2 progress.js 替换）
 *   workStateFor(session)  {workPhase:'thinking'|'streaming'|'tool', toolRunning:boolean, idle?:boolean}
 *   publish(eventFields)   事件总线（与 shared/events.js createEventBus().publish 同形；可缺省）
 *   measure(stage, fn)     打点（sys/metrics.js 的 measure 同形；可缺省）
 *   now() / newId()        可注入时钟与 id 生成器（测试确定性）
 *
 * 接线要点（读 admission.js 真实签名后的结论，不改其公共 API）：
 *   admission 的 agent 是**构造时**注入（createAdmission({agent})），不是 admit 时传。
 *   因此这里按会话各建一个 admission 实例，给它一个动态转发代理（每次调用重新 getAgent(session)）：
 *   既保留 admission 的统计/去重/per-stop 幂等闩（每会话一份），又不缓存会过期的句柄。
 *   只调用 admission 既有公开方法 admit / afterStop / stats；gate.js / admission.js 语义未改。
 *
 * 分类器（模型层）已接入：注入 classifier 时走 classifyUtterance（规则 → 模型 → 默认）；
 * gate.modelEnabled=false 时跳过模型，规则返回 null → §5.3 fail-safe 默认 work/L1（source:'default'），
 * 宁可污染上下文，不可漏指令。未注入 classifier 时保持旧「规则 + 默认 work」路径（兼容既有桩）。
 * 事件载荷不含用户正文（§3.7）：routed = {route,source,level,why,latencyMs}；
 * admitted = {id,result,turnBefore?,route,fallback?}。
 *
 * X1（§4.7）：say({turnBefore}) —— 调用方在语音起点记下的轮号。expectedTurn 用它；
 * currentTurn 传给 admission 的是**函数**（重试时读活轮号）。不传 turnBefore 时 expectedTurn=当前轮（旧行为）。
 * X9（§4.7）：route=stop 且 workState.idle===true（turn/end 后、新 turn/start 前）→ 不调 admission（零 agent 调用），
 * 返回 result/action/why='idle' 与 ack '好，停了'。未见过任何事件的会话 idle 未知 → 保持原 cancel 行为。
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
})

/** 回执文案（§5.3「用户听到」）：按路由 + admission 结果给句；stop 失败绝不谎称已停。
 *  backchannel/talk 不产生 W 动作、无需 ack → null。 */
export function ackFor(route, admission) {
  const r = route && typeof route === 'object' ? route.route : route
  if (r === 'work') return ACK.work
  if (r === 'stop') {
    const failed = !!(admission && (admission.result === 'failed' || admission.delivery === 'failed'))
    return failed ? ACK.stopFailed : ACK.stop
  }
  if (r === 'note') return ACK.note
  if (r === 'newtask') return ACK.newtask
  return null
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

/** 建插话服务（依赖注入，无全局状态）。返回 { say, turnStarted, currentTurn, afterStop, stats }。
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
  const schedule = typeof o.schedule === 'function' ? o.schedule : undefined
  const gate = o.gate && typeof o.gate.classifyByRules === 'function' ? o.gate : { classifyByRules: gateClassify }
  const classifier = o.classifier && typeof o.classifier.classify === 'function' ? o.classifier : null
  const modelEnabledFn = typeof o.modelEnabled === 'function' ? o.modelEnabled : null
  const modelEnabledConst = o.modelEnabled !== false
  function readModelEnabled() {
    if (modelEnabledFn) { try { return modelEnabledFn() !== false } catch { return true } }
    return modelEnabledConst
  }

  const admissions = new Map()   // session -> admission 实例（agent 代理绑定该 session）
  const turns = new Map()        // session -> 当前轮号（turn/start 记账，供 expectedTurn）

  function callAgent(sid, method, args) {
    const agent = getAgent(sid)
    if (!agent || typeof agent[method] !== 'function') throw new Error('admission: agent.' + method + ' 不可用')
    const out = agent[method].apply(agent, args)
    // 宿主 cancel 可能是异步方法；admission 的 admit 是同步 API，事后的拒绝不能变成未捕获异常。
    // （失败仍如实由 admission 的 try/catch 捕获——这里只兜 Promise 拒绝，不改同步返回值。）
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
      schedule,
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

  function turnStarted(session, turn) {
    const sid = typeof session === 'string' ? session : ''
    if (!sid) return
    const n = Number(turn)
    if (Number.isFinite(n)) turns.set(sid, n)
  }

  /** stop 之后的滞留补唤醒（X2）：委托该会话 admission.afterStop（per-stop 幂等闩在 admission 内）。 */
  function afterStop(params) {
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

  async function say(input) {
    const p = input && typeof input === 'object' ? input : {}
    const session = typeof p.session === 'string' ? p.session : ''
    const text = typeof p.text === 'string' ? p.text : ''
    if (!session) return { ok: false, error: 'E_NO_BIND' }
    if (!text.trim()) return { ok: false, error: 'E_ASR_EMPTY' }
    let utteranceId = typeof p.utteranceId === 'string' && p.utteranceId ? p.utteranceId : ''
    if (!utteranceId) {
      try { utteranceId = String(newId() || '') } catch { utteranceId = '' }
      if (!utteranceId) utteranceId = defaultId()
    }
    try {
      let state = {}
      try { state = workStateFor(session) || {} } catch { state = {} }
      const workPhase = typeof state.workPhase === 'string' ? state.workPhase : 'thinking'
      const toolRunning = typeof state.toolRunning === 'boolean' ? state.toolRunning : undefined
      const idle = state.idle === true
      let digest = {}
      try { digest = digestFor(session) || {} } catch { digest = {} }

      const t0 = Number(now())
      let verdict
      if (classifier) {
        verdict = await measured('route_ms', () => classifyUtterance({
          text, digest, workPhase, toolRunning, rules: gate.classifyByRules, classifier, modelEnabled: readModelEnabled(),
        }))
      } else {
        verdict = await measured('route_ms', () => gate.classifyByRules({ text, digest, workPhase, toolRunning }))
      }
      const t1 = Number(now())
      const elapsed = Number.isFinite(t1 - t0) ? Math.max(0, t1 - t0) : 0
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
      } else if (verdict && typeof verdict.route === 'string') {
        routeInfo = { route: verdict.route, confidence: Number.isFinite(Number(verdict.confidence)) ? Number(verdict.confidence) : 1, source: verdict.source || 'rule', latencyMs }
        put(routeInfo, 'level', verdict.level)
        put(routeInfo, 'why', verdict.why)
      } else {
        // §5.3 fail-safe：规则未命中且未注入 classifier → 默认 work/L1。
        routeInfo = { route: 'work', confidence: 0.5, source: 'default', level: 'L1', why: '规则未命中', latencyMs }
      }

      publishEvent({
        session,
        lane: 'work',
        type: 'utterance/routed',
        // §3.7：{id, route, confidence, source, level?, latencyMs}（why 为诊断附加字段，不含正文）
        payload: put(put(put(put(put(put(put({}, 'id', utteranceId), 'route', routeInfo.route), 'confidence', routeInfo.confidence), 'source', routeInfo.source), 'level', routeInfo.level), 'why', routeInfo.why), 'latencyMs', routeInfo.latencyMs),
      })

      const turn = currentTurn(session)
      // X9：空闲轮（turn/end 后、新 turn/start 前）的「停」不再 cancel（零 agent 调用），照常发布事件。
      if (routeInfo.route === 'stop' && idle) {
        const idleAdm = { result: 'none', action: 'none', why: 'idle' }
        publishEvent({
          session,
          lane: 'work',
          type: 'utterance/admitted',
          payload: put(put(put(put({}, 'id', utteranceId), 'result', idleAdm.result), 'turnBefore', Number.isFinite(turn) ? turn : undefined), 'route', routeInfo.route),
        })
        return { ok: true, session, utteranceId, route: routeInfo, admission: idleAdm, ack: ackFor(routeInfo, idleAdm) }
      }
      // X1：turnBefore 是语音起点记下的轮号；缺省回落到当前轮（旧行为）。currentTurn 传函数让 admission 重试读活值。
      const tbRaw = p.turnBefore
      const hasTurnBefore = tbRaw !== undefined && tbRaw !== null && tbRaw !== '' && Number.isFinite(Number(tbRaw))
      const expectedTurn = hasTurnBefore ? Number(tbRaw) : turn
      const adm = measured('admit_ms', () => admissionFor(session).admit({
        utteranceId,
        route: routeInfo.route,
        level: routeInfo.level,
        text,
        session,
        expectedTurn,
        currentTurn: () => currentTurn(session),
        toolRunning,
      }))
      const admissionOut = Object.assign({}, adm)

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
        payload: put(put(put(put(put({}, 'id', utteranceId), 'result', adm && adm.result), 'turnBefore', Number.isFinite(turn) ? turn : undefined), 'route', routeInfo.route), 'fallback', adm && adm.fallback),
      })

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

  return { say, turnStarted, currentTurn, afterStop, stats }
}
