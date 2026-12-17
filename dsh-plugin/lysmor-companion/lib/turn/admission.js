/** 插话 admission：把闸门判定变成宿主动作（M1-2；设计 §3.4/§5.3/§4.7、interjection §4.3.4/§4.10.1–§4.10.2）。
 *
 * 分工：gate.js 只回答「这句话是什么路由」，本模块只回答「这条路由对宿主做什么、做失败了算什么」。
 * 纯逻辑 + 依赖注入：不读时钟（now 注入）、不碰会话（agent 注入）、不写日志、**不接线**（§7.2 第 2 步）。
 *
 * 宿主契约（按 app.asar 内 Agent/inbox 的**真值**，不是设计文档里那个简写版本）：
 *   cancel(cause, options = {}) —— keepInbox 在**第二参**；只传一个参数会被当成 options={}，
 *       宿主随即 inbox.clear()：『先 steer 后 stop』的那条指令被物理删除、afterStop 永远读到空收件箱，
 *       X2 的补唤醒变成死代码（审查 B-1）。所以本模块一律两参：CANCEL_CAUSE + CANCEL_OPTIONS。
 *   steer/followup/inject 都是 send(message, target, wakeup) 的糖；inbox 元素必须是
 *       { id: string, role: 'user', content: [{ type: 'text', text }], source: { kind: string } }，
 *       同一 id 二次入队会抛 `message "<id>" is already pending`（审查 B-2）。所以本模块每次投递都用
 *       newId() 生成**新 id**，**绝不复用 utteranceId** —— 那是 ASR 的幂等键，不是消息 id。
 *   source 是宿主 MessageBase 的**必填**字段（dsh-llm/src/message.ts:164-189）：agent.ts:447 对每条
 *       decision message 无条件读 message.source.kind，model-selection.ts:167 还会 `'form' in message.source`。
 *       入队阶段全绿（inbox 只校验 id）、下一轮消费时才 TypeError —— 所以每条消息都带
 *       MESSAGE_SOURCE_KIND，且**每次新建对象**（共享可变对象会被一个消费方写脏全部消息）（审查 B-3）。
 *
 * 动作映射（§5.3 六路由表 + §4.3.5 三档打断）：
 *   backchannel → none（不路由、不朗读）
 *   stop        → cancel（L3；清播与写回由调用方做）
 *   work + L1   → steer（step 边界插入，不打断正在跑的工具）
 *   work + L2   → cancelThenFollowup（**仅当 toolRunning === false**；有工具/未知一律降 L1）
 *   note        → inject（不唤醒；记忆持久化由调用方在通话结束写 outbox）
 *   talk        → talk（交 T，或 W 空闲时直接答——由调用方决定）
 *   newtask     → followup（排队；T 的确认句是这条路由的一部分）
 *
 * 结果取值（§3.4 已扩为 7 值，见 RESULTS）：五态 steered/queued/started/duplicate/expired +
 *   failed（动作抛错：cancel 失败只停播、如实说「没停下来」，绝不写成 steered）
 *   none  （backchannel/talk 不产生 W 动作，调用方负责 T 的回应）
 * 后两者是「投递没发生」而不是五态之一：只有它们带 `delivery`（'failed' / 'none'），
 * 保持五态封闭的消费方可以只读 delivery，按五态渲染的消费方只读 result。
 * 两者都不计进 stats.admitted —— 谎报「已插入」比报错更糟（§4.3.4 同源）。
 *
 * 竞态（§4.7）：
 *   X1 ASR 期间轮已结束 → expired **只由调用方算好的轮号判定**：params.currentTurn（数字或返回数字的函数）
 *      或建实例时注入的 readCurrentTurn。宿主 Agent **没有** currentTurn（H-1），所以 agent.currentTurn
 *      若存在只会被 try/catch 地读一次、写进回执的 agentTurn 供观测，**永不参与判定**。
 *      拿不到当前轮就不判过期（保守投递：空闲时 steer 等价开新轮），并记 stats.expiredUnavailable，
 *      让「X1 失效」可观测，而不是静默退化成恒保守投递。
 *   H-3 expired 的「自动重投一次、用户无感」（§4.10.1）在模块内完成：retryDelayMs 后重读当前轮 ——
 *      轮号已翻过去 → 当成一条新指令投一次（回执 retried:true/retries:1）；
 *      轮号没动 → 再报一次 expired 且**不再排期**（绝不无限重试）。异步 scheduler 下重投的回执只体现在
 *      stats 与宿主调用上（模块没有回调通道）；需要拿到回执就用同步 scheduler。
 *   X2 先 steer 后 stop 指令滞留 → afterStop()：inbox.nextStep/nextTurn 非空补**一次** followup 唤醒；
 *      同一个 turn 只唤醒一次（per-stop 幂等闩，M-2），turn 缺省时退化为「进程内只一次」。
 *   X3/X9 连续两句、连说两次停 → utteranceId（ASR requestId）去重，TTL 内只投一次。
 *   cancel 清理窗口由宿主降级并 latch（agent.ts:168-175/239-241），本模块**不重复实现队列**（§4.10.2），
 *      只如实呈现结果。
 *   「已入队但唤醒抛错」：宿主 send 是**先 splice 入队、再 wakeDriver**（agent.ts:168-175/232-256），
 *      wakeDriver 同步抛错时消息其实已在队列里，回退 followup 会撞 `message "<id>" is already pending`。
 *      这种错误一律按 queued 报（st.alreadyPending++、照常记幂等键并计入 admitted），**绝不报 failed** ——
 *      报 failed 会让用户重说一遍，造成同一句话双投。
 */

/** 六路由（§3.4 Route）。顺序与 §5.3 表一致，测试直接引用。 */
export const ROUTES = Object.freeze(['backchannel', 'work', 'stop', 'note', 'talk', 'newtask'])

/** 七种动作：none/talk 不碰宿主，其余五种各对应一个 agent 方法（cancelThenFollowup 对应两个）。 */
export const ACTIONS = Object.freeze(['none', 'talk', 'steer', 'cancelThenFollowup', 'cancel', 'inject', 'followup'])

/** 五态（§3.4）：用户可感知的**投递**结果。 */
export const STATES = Object.freeze(['steered', 'queued', 'started', 'duplicate', 'expired'])

/** 模块可达的全部 result 取值（§3.4 已扩）：五态 + failed（投递失败）+ none（没有投递这回事）。
 *  五态封闭的消费方请只读 `delivery`（只有 failed/none 会给），见文件头。 */
export const RESULTS = Object.freeze([...STATES, 'failed', 'none'])

/** 动作 → 结果（§3.4）。admit() 用它取默认值，避免「表改了行为没改」的两处真相。
 *  - cancel 把当前轮清掉、指令落在新的轮边界上，记 started（五态里没有 stopped，UI 用 route=stop 渲染「好，停了」）
 *  - inject 不唤醒但下一步可见，记 steered 而不是 queued（它不是「本轮结束后处理」）
 *  - none/talk 记 none：不是五态之一，也不伪装成 steered。 */
export const ACTION_RESULT = Object.freeze({
  steer: 'steered',
  inject: 'steered',
  followup: 'queued',
  cancel: 'started',
  cancelThenFollowup: 'started',
  none: 'none',
  talk: 'none',
})

/** 补唤醒时发给 W 的固定短语（§5.3「stop 之后补一次 followup」）：不带用户原文，避免上下文/日志泄漏。 */
export const REWAKE_MESSAGE = '继续：刚才的插话还在队列里，按它说的做。'

/** 去重窗口默认 30s：ASR 断句(700ms) 到投递只差几百毫秒，30s 足够吸收双轮询/重试，又不至于吞掉用户真的再说一遍。 */
export const DEFAULT_TTL_MS = 30000

/** expired 后第一次重判的延迟（§4.10.1「自动重投一次」）：只够等那一轮真正收尾，不引入长定时器。 */
export const DEFAULT_RETRY_DELAY_MS = 200

/** cancel 的两个实参（B-1）：cause 用宿主认的 { kind }，keepInbox 必须在**第二参**。 */
export const CANCEL_CAUSE = Object.freeze({ kind: 'user' })
export const CANCEL_OPTIONS = Object.freeze({ keepInbox: true })

/** 每条投递消息的 source.kind（B-3）：宿主 MessageBase 必填，取值与同仓 src/index.js:2835 一致。
 *  消费方按它区分「插件发出的用户消息」，见 plugin:dsh-lysmor-companion/volatile（index.js:450）。 */
export const MESSAGE_SOURCE_KIND = 'plugin:dsh-lysmor-companion'

/** 去重表上限：防止长时间通话里 Map 无界增长（超出后按插入序丢最旧）。 */
const MAX_SEEN = 256

/** per-stop 幂等闩的上限：同款有界 Map，别让长通话把内存攒住。 */
const MAX_REWOKE = 256

// why 只进日志/SSE，不参与判定：固定短语、绝不拼接用户原文（≤12 字，与 gate.js 同口径）。
const WHY = Object.freeze({
  backchannel: '确认词',
  stop: '明确叫停',
  steer: '约束当前任务',
  l2: '流式且无工具',
  l2Blocked: '有工具在跑',
  note: '偏好自述',
  talk: '与工作无关',
  followup: '新任务排队',
  workFallback: '未知路由',
})

/** 默认 id 生成器：宿主同款 crypto.randomUUID（无 import，用全局）；没有随机源时退化为时间戳+随机后缀。
 *  只在调用方不注入 newId 时才会读到随机源 —— 测试里一律注入，模块保持可测。 */
function defaultId() {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === 'function') return c.randomUUID()
  return 'msg-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

/** 造宿主要的 UserMessage（B-2/B-3）：MessageBase 的必填字段一个不少 —— id / role / content / source。
 *  id 缺省时现生成：**不要**把 utteranceId 传进来当 id（会撞宿主的 already-pending，也会让「重投」
 *  变成 duplicate）。source 每次新建对象：共享同一个可变对象，一个消费方写脏就污染所有消息。 */
export function makeUserMessage(text, id) {
  const body = typeof text === 'string' ? text : (text === undefined || text === null ? '' : String(text))
  const key = id === undefined || id === null ? defaultId() : String(id)
  return {
    id: key || defaultId(),
    role: 'user',
    content: [{ type: 'text', text: body }],
    source: { kind: MESSAGE_SOURCE_KIND },
  }
}

/** 纯函数：路由 + 档位 → 宿主动作。
 *  params = { route, level, lane, turnBefore, expectedTurn, toolRunning }。
 *  - lane 是 §4.3.6 矩阵的输入，本模块不读它（谁说第一句由调用方/T 决定，M1-2 不接线）
 *  - turnBefore/expectedTurn 不参与动作选择：过期判定在 admit() 里做（decideAction 保持无状态）
 *  - 未知/缺失路由按 work 兜底（§4.3.4「宁可污染上下文，不可漏指令」）并带 unknownRoute 标记，
 *    让兜底在回执/计数里可观测（M-3），而不是与一条正常 work/L1 完全无法区分
 *  返回 { action, why }，stop 另带 level 'L3'，work 带实际生效的 level，L2 降级另带 downgrade 标记。 */
export function decideAction(params) {
  const it = params && typeof params === 'object' ? params : {}
  if (it.route === 'backchannel') return { action: 'none', why: WHY.backchannel }
  if (it.route === 'stop') return { action: 'cancel', level: 'L3', why: WHY.stop }
  if (it.route === 'note') return { action: 'inject', why: WHY.note }
  if (it.route === 'talk') return { action: 'talk', why: WHY.talk }
  if (it.route === 'newtask') return { action: 'followup', why: WHY.followup }
  // work：只有 level === 'L2' 且 toolRunning 显式为 false（有「无工具」的硬证据）才升档；
  // L3/缺省/脏值/未知一律 L1 —— 工具跑着时 cancel 会误杀工具（§4.3.5 的 L2 前提）。
  if (it.route === 'work' && it.level === 'L2') {
    if (it.toolRunning === false) return { action: 'cancelThenFollowup', level: 'L2', why: WHY.l2 }
    return { action: 'steer', level: 'L1', why: WHY.l2Blocked, downgrade: 'L2→L1' }
  }
  if (it.route === 'work') return { action: 'steer', level: 'L1', why: WHY.steer }
  return { action: 'steer', level: 'L1', why: WHY.workFallback, unknownRoute: true }
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}

function count(v) {
  // 宿主 ReactLoopInbox 的真值：nextStep/nextTurn 是 readonly UserMessage[]（inbox.ts:149/154），不是数字。
  // 旧实现 Number([msg]) → NaN → 0，afterStop 在真宿主上永不触发（M1-3 审查 H-x）。数字形态保留给旧测试/桩。
  if (Array.isArray(v)) return v.length
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

function errorOf(err) {
  return {
    name: err && err.name ? String(err.name) : 'Error',
    message: err && err.message ? String(err.message) : String(err),
  }
}

/** 只在有值时写键：回执里不出现 undefined 键（deepEqual 友好、渲染少一个空值分支）。 */
function put(target, key, value) {
  if (value !== undefined) target[key] = value
  return target
}

/** 建一个 admission 实例（依赖注入，无全局状态）。
 *  options = { agent, now, ttlMs, newId, schedule, retryDelayMs, retryExpiredOnce, readCurrentTurn }：
 *    agent    需提供 steer(msg)/followup(msg)/inject(msg)/cancel(cause, options) 中被用到的那些；
 *             currentTurn 可选，只做回执观测（宿主真值里没有这个方法）。
 *    now      () => number，默认 Date.now；测试注入假时钟控制 TTL。
 *    ttlMs    去重窗口，默认 DEFAULT_TTL_MS；0 表示关闭去重。
 *    newId    () => string，每次投递的消息 id，默认 crypto.randomUUID；测试注入计数器。
 *    schedule (fn, ms) => handle，默认 setTimeout；测试注入同步/假时钟实现。
 *    cancelSchedule (handle) => void，可选；与 schedule 配套，dispose() 时取消未触发的 expired 重投定时器。
 *    retryDelayMs      默认 DEFAULT_RETRY_DELAY_MS。
 *    retryExpiredOnce  默认 true；false 表示 expired 不自动重投（交调用方）。
 *    readCurrentTurn   (session) => number，接线层从 turn/start 记账的活轮号，供 expired 判定与重投重判。
 *  返回 { admit, afterStop, stats, dispose }。 */
export function createAdmission(options) {
  const o = options && typeof options === 'object' ? options : {}
  const agent = o.agent && typeof o.agent === 'object' ? o.agent : {}
  const clock = typeof o.now === 'function' ? o.now : () => Date.now()
  const ttlMs = Number.isFinite(Number(o.ttlMs)) && Number(o.ttlMs) >= 0 ? Number(o.ttlMs) : DEFAULT_TTL_MS
  const newId = typeof o.newId === 'function' ? o.newId : defaultId
  const usingDefaultSchedule = typeof o.schedule !== 'function'
  const scheduler = usingDefaultSchedule ? (fn, ms) => setTimeout(fn, ms) : o.schedule
  const cancelSchedule = typeof o.cancelSchedule === 'function'
    ? o.cancelSchedule
    : (typeof o.clearSchedule === 'function'
        ? o.clearSchedule
        : (usingDefaultSchedule && typeof clearTimeout === 'function' ? (h) => clearTimeout(h) : null))
  const retryDelayMs = Number.isFinite(Number(o.retryDelayMs)) && Number(o.retryDelayMs) >= 0
    ? Number(o.retryDelayMs)
    : DEFAULT_RETRY_DELAY_MS
  const retryExpiredOnce = o.retryExpiredOnce !== false
  const liveTurn = typeof o.readCurrentTurn === 'function' ? o.readCurrentTurn : null

  const seen = new Map()
  const rewoken = new Map()
  // M6-1b N-3：追踪这个 admission 实例的 expired 重投定时器，dispose() 时全部取消；
  // disposed 后 admit/afterStop/call 一律不再触达宿主 agent（防卸载后迟到重投 steer 旧 agent）。
  let disposed = false
  const retryTimers = new Map()
  const st = {
    admitted: 0,
    duplicates: 0,
    expired: 0,
    fallbacks: 0,
    rewokes: 0,
    expiredRetries: 0,
    expiredUnavailable: 0,
    unknownRoutes: 0,
    alreadyPending: 0,
  }

  function nowAt() {
    const t = Number(clock())
    return Number.isFinite(t) ? t : Date.now()
  }

  function prune(at) {
    if (!(ttlMs > 0)) return
    for (const pair of seen) if (at - pair[1] > ttlMs) seen.delete(pair[0])
  }

  function remember(at, id) {
    if (!(ttlMs > 0)) return
    seen.set(id, at)
    while (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value)
  }

  /** 只允许调用注入进来的方法；缺失时给明确错误，而不是 TypeError: not a function。
   *  透传**全部**实参：cancel 的 keepInbox 在第二参（B-1），少传一个就是清空收件箱。 */
  function call(name) {
    if (disposed) throw new Error('admission: disposed')
    const fn = agent[name]
    if (typeof fn !== 'function') throw new Error('admission: agent.' + name + ' 不可用')
    const args = Array.prototype.slice.call(arguments, 1)
    return fn.apply(agent, args)
  }

  /** 每次投递一个新的消息 id（B-2）：拿到的不是非空字符串就现生成，绝不复用 utteranceId。
   *  注入的 newId 抛错也不许把定时器里的重投变成未捕获异常 —— 退回默认生成器。 */
  function nextId() {
    let v
    try {
      v = newId()
    } catch (err) {
      v = ''
    }
    const s = v === undefined || v === null ? '' : String(v)
    return s || defaultId()
  }

  function messageFrom(p) {
    const text = typeof p.message === 'string' && p.message
      ? p.message
      : (typeof p.text === 'string' ? p.text : '')
    return makeUserMessage(text, nextId())
  }

  /** 当前轮号：**只认调用方算好的那份**（H-1）。
   *  params.currentTurn 可以是数字，也可以是返回数字的函数（重投时读活值）；
   *  其次用注入的 readCurrentTurn。读不到返回 null —— 不猜、不假设宿主有 expectedTurnId。 */
  function resolveTurn(p) {
    const v = p.currentTurn
    if (typeof v === 'function') {
      try {
        const n = Number(v())
        if (Number.isFinite(n)) return n
      } catch (err) { /* 读不到：按不可判定处理，绝不穿透 admit */ }
    }
    if (v !== undefined && v !== null && Number.isFinite(Number(v))) return Number(v)
    if (liveTurn) {
      try {
        const n = Number(liveTurn(p.session))
        if (Number.isFinite(n)) return n
      } catch (err) { /* 同上 */ }
    }
    return null
  }

  /** 宿主若**碰巧**有 currentTurn，就读一次写进回执供观测；绝不参与判定（H-1），抛错也算读不到（M-1）。 */
  function agentTurnOf(p) {
    if (typeof agent.currentTurn !== 'function') return undefined
    try {
      const n = Number(agent.currentTurn(p.session))
      return Number.isFinite(n) ? n : undefined
    } catch (err) {
      return undefined
    }
  }

  function failed(base, tag, details) {
    return Object.assign({}, base, tag, details, { result: 'failed', delivery: 'failed' })
  }

  /** 宿主「先入队、后唤醒」的窗口（agent.ts:168-175/232-256）：wakeDriver 同步抛错时消息其实已经在
   *  next-step 队列里，回退 followup 会撞 `message "<id>" is already pending`。按报文识别，不看错误类型。
   *  **必须报文里点名的就是我们这条 id** —— 撞的是别的消息说明我们这条并没进队，照旧算 failed，
   *  不许拿「别人在排队」替自己开脱（那是对用户说假话）。提取不到 id 时按报文语义放行。 */
  function wasAlreadyPending(err, id) {
    const m = err && err.message !== undefined ? String(err.message) : ''
    if (!/is already pending/i.test(m)) return false
    const quoted = /message\s+"([^"]+)"\s+is already pending/i.exec(m)
    return quoted === null || quoted[1] === id
  }

  /** 已经排队 → 如实报 queued（五态之一，不带 delivery）。记幂等键并计入 admitted：用户重说同一句会被
   *  duplicate 挡住，绝不会因为「以为没送出去」而双投。 */
  function queuedAlready(base, tag, at, id) {
    st.alreadyPending++
    remember(at, id)
    st.admitted++
    return Object.assign({}, base, tag, { result: 'queued', queued: true })
  }

  /** 真正投递一次：动作 → 宿主方法 → 五态回执。msg 在本次投递内只造一条（含 fallback 复用）。 */
  function deliver(p, base, at, extra) {
    const tag = extra && typeof extra === 'object' ? extra : {}
    const id = base.utterance
    const action = base.action
    const msg = action === 'cancel' ? null : messageFrom(p)

    if (action === 'steer') {
      try {
        call('steer', msg)
      } catch (err) {
        // 消息其实已经入队（wake 抛错）→ 已经在队列里，不必也不许再投一次同一个 id。
        if (wasAlreadyPending(err, msg.id)) return queuedAlready(base, tag, at, id)
        // §4.3.4：steer 失败（会话已销毁/API 不可用，不会因为忙闲失败）→ followup，并标明改成了排队。
        st.fallbacks++
        try {
          call('followup', msg)
        } catch (err2) {
          if (wasAlreadyPending(err2, msg.id)) {
            return queuedAlready(base, Object.assign({}, tag, {
              fallback: 'steer→followup', steerError: errorOf(err),
            }), at, id)
          }
          return failed(base, tag, {
            stage: 'followup', fallback: 'steer→followup',
            error: errorOf(err2), steerError: errorOf(err),
          })
        }
        remember(at, id)
        st.admitted++
        return Object.assign({}, base, tag, { result: ACTION_RESULT.followup, fallback: 'steer→followup' })
      }
      remember(at, id)
      st.admitted++
      return Object.assign({}, base, tag, { result: ACTION_RESULT.steer })
    }

    if (action === 'cancel') {
      try {
        call('cancel', CANCEL_CAUSE, CANCEL_OPTIONS)
      } catch (err) {
        // §4.3.4：cancel 失败只停播、如实说「没停下来」，不谎称已停（也不写 steered/started）。
        return failed(base, tag, { error: errorOf(err) })
      }
      remember(at, id)
      st.admitted++
      return Object.assign({}, base, tag, { result: ACTION_RESULT.cancel })
    }

    if (action === 'cancelThenFollowup') {
      try {
        call('cancel', CANCEL_CAUSE, CANCEL_OPTIONS)
      } catch (err) {
        return failed(base, tag, { stage: 'cancel', error: errorOf(err) })
      }
      try {
        call('followup', msg)
      } catch (err) {
        // 本轮已停、指令其实已入队：报 queued（带上 canceled 让 UI 仍能说「停了，改成排队」）。
        if (wasAlreadyPending(err, msg.id)) {
          return queuedAlready(base, Object.assign({}, tag, { canceled: true }), at, id)
        }
        // cancel 已经把本轮停了但续跑没排上：如实报失败并标出已停，不让调用方以为没事。
        return failed(base, tag, { stage: 'followup', canceled: true, error: errorOf(err) })
      }
      remember(at, id)
      st.admitted++
      return Object.assign({}, base, tag, { result: ACTION_RESULT.cancelThenFollowup })
    }

    if (action === 'inject') {
      try {
        call('inject', msg)
      } catch (err) {
        if (wasAlreadyPending(err, msg.id)) return queuedAlready(base, tag, at, id)
        return failed(base, tag, { error: errorOf(err) })
      }
      remember(at, id)
      st.admitted++
      return Object.assign({}, base, tag, { result: ACTION_RESULT.inject })
    }

    if (action === 'followup') {
      try {
        call('followup', msg)
      } catch (err) {
        if (wasAlreadyPending(err, msg.id)) return queuedAlready(base, tag, at, id)
        return failed(base, tag, { error: errorOf(err) })
      }
      remember(at, id)
      st.admitted++
      return Object.assign({}, base, tag, { result: ACTION_RESULT.followup })
    }

    // 动作表已穷举；走到这里说明 decideAction 被改坏，抛错好过静默丢指令。
    throw new Error('admission.admit: 未知动作 ' + String(action))
  }

  /** expired：先如实报，再（默认）排一次重投。返回首份回执；scheduler 同步执行时返回重投后的回执。 */
  function handleExpired(p, base, expectedTurn, turn, at) {
    st.expired++
    const first = Object.assign({}, base, { result: 'expired', turn, retries: 0 })
    put(first, 'agentTurn', agentTurnOf(p))
    // M6-1 M-2：允许调用方按条目关闭自动重投（如旧轮 pending 不得重投进新轮）；默认保持既有 H-3 行为。
    const allowRetry = retryExpiredOnce && p.retryExpiredOnce !== false
    if (!allowRetry) return first
    let settled = null
    const token = Symbol('expired-retry')
    const rec = { handle: undefined, fired: false }
    retryTimers.set(token, rec)
    const cb = () => {
      rec.fired = true
      if (retryTimers.get(token) === rec) retryTimers.delete(token)
      if (disposed) return
      settled = retryExpired(p, base, turn, at)
    }
    try {
      const handle = scheduler(cb, retryDelayMs)
      rec.handle = handle
      if (rec.fired && retryTimers.get(token) === rec) retryTimers.delete(token)
      if (disposed) {
        if (cancelSchedule) { try { cancelSchedule(handle) } catch { /* ignore */ } }
        if (retryTimers.get(token) === rec) retryTimers.delete(token)
      }
    } catch (err) {
      if (retryTimers.get(token) === rec) retryTimers.delete(token)
      // 调度本身失败不许崩：把原因挂上，仍然如实返回 expired（指令没投出去）。
      put(first, 'retryError', errorOf(err))
      return first
    }
    return settled === null ? first : settled
  }

  /** 重投只做一次（§4.10.1）：重读当前轮 —— 轮已翻过去就当真投一次，轮号没动就再报一次 expired 且不再排期。 */
  function retryExpired(p, base, turn, at) {
    st.expiredRetries++
    if (disposed) {
      st.expired++
      return Object.assign({}, base, { result: 'expired', turn, retries: 1, retried: true })
    }
    const next = resolveTurn(p)
    // M6-1 M-2：调用方传 retryOnlySameTurn=true 时，只允许重投进「首次过期判定看到的那一轮」（turn）；
    // 重投时轮又变了（如 2→3）就不再投递、如实再报 expired。缺省 false 保留既有 H-3 行为（轮翻过去即可投）。
    const blocked = next === null || (p.retryOnlySameTurn === true ? next !== turn : next === turn)
    if (blocked) {
      st.expired++
      return Object.assign({}, base, {
        result: 'expired',
        turn: next === null ? turn : next,
        retries: 1,
        retried: true,
      })
    }
    return deliver(p, base, at, { retried: true, retries: 1 })
  }

  function innerAdmit(params) {
    const p = params && typeof params === 'object' ? params : {}
    const id = typeof p.utteranceId === 'string' ? p.utteranceId : ''
    if (!id) throw new TypeError('admission.admit: utteranceId 必填（ASR requestId 是幂等键）')
    const at = nowAt()
    // M6-1b N-3：dispose 后不再投递/触达宿主；直接按 none/disposed 收口（零 agent 调用）。
    if (disposed) {
      return put({ utterance: id, route: p.route, result: 'none', delivery: 'none', why: 'disposed', at }, 'turnBefore', num(p.turnBefore))
    }
    prune(at)
    const turnBefore = num(p.turnBefore)

    // M6-1 L-1/旧 seq：调用方已判定该 utteranceId 为重复（如旧 seq 重试）时直接按 duplicate 收口，
    // 不消耗新投递机会、绝不调 agent；计数与其他 duplicate 同口径。
    if (p.forceDuplicate === true) {
      st.duplicates++
      return put({ utterance: id, route: p.route, result: 'duplicate', at }, 'turnBefore', turnBefore)
    }

    // 去重先于一切（X3/X9）：同一 utteranceId 在 TTL 内只投一次，双轮询/重试不重复说。
    if (ttlMs > 0 && seen.has(id)) {
      st.duplicates++
      return put({ utterance: id, route: p.route, result: 'duplicate', at }, 'turnBefore', turnBefore)
    }

    const decision = decideAction(p)
    if (decision.unknownRoute) st.unknownRoutes++
    const action = decision.action

    const base = { utterance: id, route: p.route, action, at }
    put(base, 'level', decision.level)
    put(base, 'why', decision.why)
    put(base, 'downgrade', decision.downgrade)
    put(base, 'turnBefore', turnBefore)
    if (decision.unknownRoute) base.routeFallback = 'unknown-route'

    // backchannel/talk 不碰宿主：如实返回 none，不冒充五态（T 的回应由调用方负责）。
    if (action === 'none' || action === 'talk') {
      return Object.assign(base, { result: ACTION_RESULT[action], delivery: 'none' })
    }

    // expired（X1）：只在调用方给了 expectedTurn、且当前轮可读、且两者不一致时给出。
    const expectedTurn = Number.isFinite(Number(p.expectedTurn)) ? Number(p.expectedTurn) : undefined
    put(base, 'expectedTurn', expectedTurn)
    const turn = resolveTurn(p)
    if (expectedTurn !== undefined && turn === null) st.expiredUnavailable++
    if (expectedTurn !== undefined && turn !== null && turn !== expectedTurn) {
      return handleExpired(p, base, expectedTurn, turn, at)
    }
    return deliver(p, base, at)
  }

  /** 投递一条插话：去重 → 判定 → 执行 → 五态回执。
   *  params = { utteranceId, route, level, text, message?, session, turnBefore, expectedTurn, toolRunning, currentTurn? }。
   *  message 是已经拼好的投递文本（可带进度上下文），缺省用 text。
   *  未知路由的兜底标记在这里合并成 `fallback:'unknown-route'`（M-3），除非已经有一条投递回退占了 fallback。 */
  function admit(params) {
    const r = innerAdmit(params)
    if (r && r.routeFallback && r.fallback === undefined) r.fallback = r.routeFallback
    return r
  }

  /** per-stop 幂等闩的键：有 turn 就按 session|turn，没有 turn 就退化为进程内只一次（M-2）。 */
  function stopKey(p) {
    const turn = Number.isFinite(Number(p.turn)) ? String(Math.floor(Number(p.turn))) : null
    if (turn === null) return 'singleton'
    const session = typeof p.session === 'string' && p.session ? p.session : ''
    return (session ? session + '|' : '') + turn
  }

  function markRewoken(key) {
    rewoken.set(key, true)
    while (rewoken.size > MAX_REWOKE) rewoken.delete(rewoken.keys().next().value)
  }

  /** stop 之后的补唤醒（X2/§5.3）：inbox.nextStep/nextTurn 非空说明有指令滞留，补**一次** followup。
   *  params = { session, turn, inbox, message? }。
   *  返回 { rewoke:true, pending:{nextStep,nextTurn} } / { rewoke:false }（空收件箱）
   *      / { rewoke:false, skipped:'duplicate-stop', pending }（同一个 stop 已经补过，M-2）
   *      / { rewoke:false, pending, error }（唤醒本身失败，不谎称已唤醒）。
   *  刻意不做自建队列：cancel 清理窗口由宿主 latch（§4.10.2），这里只负责把那一下唤醒补上。 */
  function afterStop(params) {
    if (disposed) return { rewoke: false }
    const p = params && typeof params === 'object' ? params : {}
    const inbox = p.inbox && typeof p.inbox === 'object' ? p.inbox : {}
    const nextStep = count(inbox.nextStep)
    const nextTurn = count(inbox.nextTurn)
    const pending = { nextStep, nextTurn }
    const key = stopKey(p)

    // 同一个 stop 只补一次：接线侧很可能在 turn/end 与 /interrupt 两处都调（M-2）。
    if (rewoken.has(key)) return { rewoke: false, skipped: 'duplicate-stop', pending }
    if (!(nextStep > 0 || nextTurn > 0)) return { rewoke: false }

    const text = typeof p.message === 'string' && p.message ? p.message : REWAKE_MESSAGE
    const msg = makeUserMessage(text, nextId())
    try {
      call('followup', msg)
    } catch (err) {
      // 唤醒失败不许报 rewoke:true：滞留指令还在，调用方要如实告知（§4.3.4 的诚实原则）。
      // 也**不落闩** —— 下次还有机会补上。
      return { rewoke: false, pending, error: errorOf(err) }
    }
    markRewoken(key)
    st.rewokes++
    return { rewoke: true, pending }
  }

  /** M6-1b N-3：卸载/热重载清理：取消尚未触发的 expired 重投定时器并标记 disposed；之后永不调用 agent。 */
  function dispose() {
    if (disposed) return
    disposed = true
    for (const rec of retryTimers.values()) {
      try {
        if (cancelSchedule) cancelSchedule(rec.handle)
        else if (rec.handle && typeof rec.handle.cancel === 'function') rec.handle.cancel()
      } catch { /* ignore */ }
    }
    retryTimers.clear()
  }

  /** 计数快照（副本，调用方改不到内部状态）。admitted 只数真正投给宿主成功的那些。 */
  function stats() {
    return Object.assign({}, st)
  }

  return { admit, afterStop, stats, dispose }
}
