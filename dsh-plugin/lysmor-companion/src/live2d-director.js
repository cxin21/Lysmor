/** Live2D L1 导演状态机 + 动作账本（宿主确定性，纯内存，无定时器/IO/网络）。
 *  设计：docs/design-live2d-free-motion-2026-12-19.md §11.2（相位）、§11.3（账本/优先级/冷却）、
 *        §13 P4、§14 T9–T12/T15/T16/T19、§10.2（TTL/打断/旧 turn 丢弃）。
 *
 *  事件（handleEvent / onEvent；未知事件安全忽略）：
 *    - pre-step-enter {sid, turn?, step?, visibleText?}    新 model step：进入 thinking 并发 think 姿态
 *    - assistant-start {sid, turn?, step?}                 流开始：保持/进入 thinking
 *    - text-delta {sid, visibleText, turn?, step?}         只消费可见文本（visibleText）；reasoning/text 等字段一律忽略
 *    - tool-call {sid, turn?, step?}                       进入 tool；按轮换发 look…/nod 小动作（同 turn 不重复）
 *    - tool-result {sid, turn?, step?}                     退出 tool 回 thinking
 *    - turn-stopping {sid, turn?, step?, visibleText?, final?}  进入 settle；final!==false 时按可见文本情绪兜底一次（source=runtime）
 *    - tts-start / tts-end {sid, turn?, step?}             说话相位 / TTS 结束进 settle
 *    - barge / interrupt {sid}                             立刻 interrupted，cancelAuto:true，发 surprise 并进入短冷却
 *    - idle-timeout {sid}                                  listening/settle/interrupted → idle
 *    - settle-timeout {sid}                                settle → idle（宿主定时器触发；也支持到期后任意事件懒触发）
 *    - thinking-tick（别名 thinking-heartbeat）{sid, turn?, step?}  长思考心跳：>=800ms 轮换 tilt→lookLeft→nod
 *    - listening / user-speaking {sid}（可选）             进入 listening
 *
 *  返回：{ sid, phase, previousPhase, changed, actions, cancelAuto, ledger }
 *    changed 仅表示相位是否发生变化；actions 是本次事件应推入队列的 L1 语义动作数组。
 *    动作形状：{ semantic, source, priority:1, ttlMs, opHint:'action', turn, step, seq, at }。
 *
 *  recordAction(sid, {source, op, seq, controlSummary, ack})：记录显式动作（source='llm'|'inline'，优先级 2）
 *    → ledger.used=true、explicitEmotion（emotion/expression 等）并抑制同 step 的导演自动动作/settle 兜底；
 *      若传入已存在的 seq 则只更新 ack/controlSummary（不重复计数）；source='director'|'runtime' 视为账本补记。
 *
 *  冷却/限频默认（可通过 config 覆盖）：
 *    shadow=false 时正常输出 actions；shadow=true 时仍更新账本/history/冷却，但 actions 恒为 []、不发动作事件。
 *    cooldownSameMs=1500（同语义冷却）gestureMinGapMs=2500（句界手势最小间隔）
 *    maxAutoPerTurn=2（每轮“大动作”：句界手势 + settle 兜底）globalMaxPer10s=6（全部自动动作）
 *    thinkingHeartbeatMs=800（不低于 800）settleToIdleMs=1800 ttlMs=1500
 *  隐私：账本/history/snapshot/emit 只含元数据（相位、turn/step、语义、来源、seq、时间、ack），
 *    绝不保存用户正文或 reasoning 正文；可见文本只用于句界/情绪判定的瞬时缓冲，不进入账本。
 *  隔离：所有状态按 sid 分桶；旧 turn/step 的迟到事件丢弃并计入 stats.dropped.stale。
 */

export const DIRECTOR_PHASES = Object.freeze([
  'idle', 'listening', 'thinking', 'tool', 'speaking', 'settle', 'interrupted',
])

const HISTORY_MAX = 20
const GLOBAL_WINDOW_MS = 10000
const MIN_HEARTBEAT_MS = 800
const HEARTBEAT_ROTATION = Object.freeze(['tilt', 'lookLeft', 'nod'])
const TOOL_ROTATION = Object.freeze(['lookRight', 'lookLeft', 'nod'])
const KNOWN_EVENTS = Object.freeze(new Set([
  'pre-step-enter', 'assistant-start', 'text-delta', 'tool-call', 'tool-result',
  'turn-stopping', 'tts-start', 'tts-end', 'barge', 'interrupt',
  'idle-timeout', 'settle-timeout', 'thinking-tick', 'thinking-heartbeat',
  'listening', 'user-speaking',
]))

const DROP_KEYS = Object.freeze([
  'cooldown', 'sameAction', 'gestureGap', 'sentence', 'turnBudget', 'globalRate',
  'heartbeat', 'explicit', 'stale', 'noClient', 'toolRepeat',
])

function numCfg(value, fallback, min = 0) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  if (n < min) return fallback
  return n
}

function normalizeConfig(config = {}) {
  const c = config && typeof config === 'object' ? config : {}
  const hbRaw = Number(c.thinkingHeartbeatMs)
  const hb = Number.isFinite(hbRaw) ? Math.max(MIN_HEARTBEAT_MS, hbRaw) : MIN_HEARTBEAT_MS
  return {
    shadow: c.shadow === true,
    cooldownSameMs: numCfg(c.cooldownSameMs, 1500, 0),
    gestureMinGapMs: numCfg(c.gestureMinGapMs, 2500, 0),
    maxAutoPerTurn: Math.trunc(numCfg(c.maxAutoPerTurn, 2, 0)),
    globalMaxPer10s: Math.trunc(numCfg(c.globalMaxPer10s, 6, 0)),
    thinkingHeartbeatMs: hb,
    settleToIdleMs: numCfg(c.settleToIdleMs, 1800, 0),
    ttlMs: numCfg(c.ttlMs, 1500, 0),
    clientConnected: c.clientConnected !== false,
  }
}

function makeDropped() {
  const d = {}
  for (const k of DROP_KEYS) d[k] = 0
  return d
}

function makeState(sid, cfg) {
  const state = {
    sid,
    ledger: {
      turn: 0,
      step: 0,
      phase: 'idle',
      streaming: false,
      toolRunning: false,
      used: false,
      explicitEmotion: false,
      auto: false,
      sources: { llm: 0, inline: 0, director: 0, runtime: 0 },
      lastActionAt: 0,
      lastActionKey: '',
      cooldownUntil: 0,
      history: [],
      stats: {
        events: 0,
        actions: 0,
        autoTotal: 0,
        autoBigThisTurn: 0,
        shadowed: 0,
        dropped: makeDropped(),
      },
      at: 0,
    },
    // 以下为内部运行态（绝不进入 snapshot/getState 之外的账本字段）
    seq: 0,
    visibleBuf: '',
    phaseSince: 0,
    settleEnteredAt: 0,
    thinkingEnteredAt: 0,
    lastHeartbeatAt: 0,
    lastHeartbeatSemantic: '',
    toolUsedThisTurn: new Set(),
    sentenceIndex: 0,
    lastGestureAt: -Infinity,
    gestureSentenceDone: new Set(),
    semanticLastAt: new Map(),
    autoTimes: [],
    blockAutoUntil: 0,
    turnBigCount: 0,
    explicitThisStep: false,
    settleFallbackDone: false,
    settleFallbackAttempted: false,
    turnActive: false,
    turnClosed: false,
    clientConnected: cfg.clientConnected,
    lastEventAt: 0,
  }
  return state
}

function cloneLedger(ledger) {
  // 账本只含元数据纯对象/数组；深拷贝防止外部改写内部状态，也确保远程序列化无环。
  return JSON.parse(JSON.stringify(ledger))
}

function truncateMeta(value, maxLen = 160) {
  const s = String(value == null ? '' : value)
  return s.length > maxLen ? s.slice(0, maxLen) : s
}

function safeToken(value, fallback = '', maxLen = 64) {
  if (value == null) return fallback
  const s = String(value).replace(/[^A-Za-z0-9_:.\-\u4e00-\u9fa5]/g, '').slice(0, maxLen)
  return s || fallback
}

function finiteInt(value, fallback = null) {
  if (value == null) return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.trunc(n)
}

function pushHistory(state, entry) {
  const h = state.ledger.history
  h.push(entry)
  while (h.length > HISTORY_MAX) h.shift()
}

function drop(state, reason) {
  const d = state.ledger.stats.dropped
  if (Object.prototype.hasOwnProperty.call(d, reason)) d[reason]++
}

function classifyFallback(text) {
  const s = String(text || '')
  if (/[?？]|吗|呢|怎么|为什么|为何|是否|哪|谁|什么|几[个只次天年]|能不能|可不可以|好不好/.test(s)) return 'curious'
  if (/[!！]|哈|嘿|开心|高兴|太好|棒|喜欢|爱你|嘻嘻|笑|😊|😄|❤/.test(s)) return 'happy'
  return 'neutral'
}

function mismatches(state, event) {
  const l = state.ledger
  const t = finiteInt(event.turn, null)
  if (t != null && t !== l.turn) return true
  const s = finiteInt(event.step, null)
  if (s != null && s !== l.step) return true
  return false
}

/** 纯函数：判断给定 turn/step 是否已落后于账本当前值（旧 cue 应丢弃）。 */
export function isStaleCue(ledger, turn, step) {
  if (!ledger) return true
  const t = finiteInt(turn, null)
  const s = finiteInt(step, null)
  if (t != null && t !== ledger.turn) return true
  if (s != null && s !== ledger.step) return true
  return false
}

export function createLive2dDirector({ now = () => Date.now(), config = {}, emit = () => {} } = {}) {
  const cfg = normalizeConfig(config)
  const clock = typeof now === 'function' ? now : () => Date.now()
  const sink = typeof emit === 'function' ? emit : () => {}
  const states = new Map()

  function safeEmit(payload) {
    try { sink(payload) } catch { /* sink 故障不影响导演状态机 */ }
  }

  function emitPhase(state, previousPhase, ts) {
    const l = state.ledger
    safeEmit({ type: 'phase', sid: state.sid, turn: l.turn, step: l.step, phase: l.phase, previousPhase, at: ts })
  }

  function setPhase(state, phase, ts) {
    const l = state.ledger
    const prev = l.phase
    if (prev === phase) return false
    l.phase = phase
    state.phaseSince = ts
    if (phase === 'settle') state.settleEnteredAt = ts
    if (phase === 'thinking') {
      state.thinkingEnteredAt = ts
      state.lastHeartbeatAt = ts
      state.lastHeartbeatSemantic = ''
    }
    emitPhase(state, prev, ts)
    return true
  }

  function resetStep(state) {
    const l = state.ledger
    l.used = false
    state.explicitThisStep = false
    state.settleFallbackDone = false
    state.settleFallbackAttempted = false
    state.visibleBuf = ''
    state.sentenceIndex = 0
    state.gestureSentenceDone.clear()
  }

  function resetTurn(state) {
    const l = state.ledger
    l.explicitEmotion = false
    l.auto = false
    l.stats.autoBigThisTurn = 0
    state.turnBigCount = 0
    state.toolUsedThisTurn.clear()
  }

  function getOrCreate(sid, ts) {
    let state = states.get(sid)
    if (!state) {
      state = makeState(sid, cfg)
      states.set(sid, state)
    }
    if (ts != null) state.lastEventAt = ts
    return state
  }

  function tryEmitAuto(state, ts, spec) {
    const l = state.ledger
    const kind = spec.kind
    const sem = spec.semantic
    const source = spec.source || 'director'
    if (kind !== 'barge') {
      if (!state.clientConnected) { drop(state, 'noClient'); return null }
      if (l.used && state.explicitThisStep) { drop(state, 'explicit'); return null }
      if (ts < state.blockAutoUntil) { drop(state, 'cooldown'); return null }
      if (l.lastActionKey === sem) { drop(state, 'sameAction'); return null }
      const lastSame = state.semanticLastAt.get(sem)
      if (lastSame != null && (ts - lastSame) < cfg.cooldownSameMs) { drop(state, 'cooldown'); return null }
    }
    // 全局滚动窗口：最近 10s 全部自动动作数
    state.autoTimes = state.autoTimes.filter((t) => ts - t < GLOBAL_WINDOW_MS)
    if (state.autoTimes.length >= cfg.globalMaxPer10s) { drop(state, 'globalRate'); return null }
    if (kind === 'heartbeat') {
      if ((ts - state.thinkingEnteredAt) < cfg.thinkingHeartbeatMs || (ts - state.lastHeartbeatAt) < cfg.thinkingHeartbeatMs) {
        drop(state, 'heartbeat')
        return null
      }
    }
    if (kind === 'tool' && state.toolUsedThisTurn.has(sem)) { drop(state, 'toolRepeat'); return null }
    if (kind === 'gesture') {
      if (state.lastGestureAt !== -Infinity && (ts - state.lastGestureAt) < cfg.gestureMinGapMs) {
        drop(state, 'gestureGap')
        return null
      }
      if (spec.sentenceIndex != null && state.gestureSentenceDone.has(spec.sentenceIndex)) {
        drop(state, 'sentence')
        return null
      }
    }
    if ((kind === 'gesture' || kind === 'settle') && state.turnBigCount >= cfg.maxAutoPerTurn) {
      drop(state, 'turnBudget')
      return null
    }

    const action = {
      semantic: sem,
      source,
      priority: 1,
      ttlMs: cfg.ttlMs,
      opHint: 'action',
      turn: l.turn,
      step: l.step,
      seq: ++state.seq,
      at: ts,
    }
    if (Object.prototype.hasOwnProperty.call(l.sources, source)) l.sources[source]++
    l.auto = true
    l.lastActionAt = ts
    l.lastActionKey = sem
    l.cooldownUntil = ts + cfg.cooldownSameMs
    l.at = ts
    l.stats.actions++
    l.stats.autoTotal++
    state.semanticLastAt.set(sem, ts)
    state.autoTimes.push(ts)
    if (kind === 'gesture' || kind === 'settle') {
      state.turnBigCount++
      l.stats.autoBigThisTurn = state.turnBigCount
    }
    if (kind === 'gesture') {
      state.lastGestureAt = ts
      if (spec.sentenceIndex != null) state.gestureSentenceDone.add(spec.sentenceIndex)
    }
    if (kind === 'tool') state.toolUsedThisTurn.add(sem)
    if (kind === 'heartbeat') {
      state.lastHeartbeatAt = ts
      state.lastHeartbeatSemantic = sem
    }
    if (kind === 'settle') state.settleFallbackDone = true
    pushHistory(state, { seq: action.seq, source, op: sem, controlSummary: sem, at: ts })
    if (cfg.shadow) {
      l.stats.shadowed++
      return { action, suppressed: true }
    }
    safeEmit({ type: 'action', sid: state.sid, turn: l.turn, step: l.step, seq: action.seq, action, at: ts })
    return { action, suppressed: false }
  }

  function forceBargeAction(state, ts) {
    const l = state.ledger
    if (!state.clientConnected) { drop(state, 'noClient'); return null }
    if (l.lastActionKey === 'surprise') return null
    const action = {
      semantic: 'surprise',
      source: 'director',
      priority: 1,
      ttlMs: cfg.ttlMs,
      opHint: 'action',
      turn: l.turn,
      step: l.step,
      seq: ++state.seq,
      at: ts,
    }
    l.sources.director++
    l.auto = true
    l.lastActionAt = ts
    l.lastActionKey = 'surprise'
    l.cooldownUntil = Math.max(l.cooldownUntil, ts + cfg.cooldownSameMs)
    l.at = ts
    l.stats.actions++
    l.stats.autoTotal++
    state.semanticLastAt.set('surprise', ts)
    state.autoTimes.push(ts)
    pushHistory(state, { seq: action.seq, source: 'director', op: 'surprise', controlSummary: 'surprise', at: ts })
    if (cfg.shadow) {
      l.stats.shadowed++
      return { action, suppressed: true }
    }
    safeEmit({ type: 'action', sid: state.sid, turn: l.turn, step: l.step, seq: action.seq, action, at: ts })
    return { action, suppressed: false }
  }

  function pickToolSemantic(state, ts) {
    const l = state.ledger
    for (const c of TOOL_ROTATION) {
      if (c === l.lastActionKey) continue
      if (state.toolUsedThisTurn.has(c)) continue
      const lastSame = state.semanticLastAt.get(c)
      if (lastSame != null && (ts - lastSame) < cfg.cooldownSameMs) continue
      return c
    }
    return null
  }

  function scanSentenceBoundaries(state, text, ts, actions) {
    const re = /[。！？!?；;…\n]+/g
    let m
    while ((m = re.exec(text))) {
      state.sentenceIndex++
      const idx = state.sentenceIndex
      const run = m[0]
      let semantic
      if (/[?？]/.test(run)) semantic = 'tilt'
      else if (/[!！]/.test(run)) semantic = 'nod'
      else semantic = 'nod'
      // 每句最多 1 次导演手势：idx 唯一，emit 后标记；被限频则本句不再重试。
      const res = tryEmitAuto(state, ts, { kind: 'gesture', semantic, source: 'director', sentenceIndex: idx })
      if (res && !res.suppressed) actions.push(res.action)
    }
  }

  function doSettleFallback(state, ts, actions) {
    const l = state.ledger
    if (state.settleFallbackDone || state.settleFallbackAttempted) return
    if (l.used && state.explicitThisStep) { drop(state, 'explicit'); return }
    state.settleFallbackAttempted = true
    const semantic = classifyFallback(state.visibleBuf)
    const res = tryEmitAuto(state, ts, { kind: 'settle', semantic, source: 'runtime' })
    if (res && !res.suppressed) actions.push(res.action)
  }

  function handlePreStepEnter(state, ts, event, actions) {
    const l = state.ledger
    const rawT = finiteInt(event.turn, null)
    const rawS = finiteInt(event.step, null)
    let turnChanged = false
    if (rawT != null) {
      if (rawT !== l.turn || l.turn === 0) {
        l.turn = rawT
        turnChanged = true
      }
    } else {
      const startsNew = l.turn === 0 || !state.turnActive || state.turnClosed || ['idle', 'settle', 'interrupted'].includes(l.phase)
      if (startsNew) {
        l.turn += 1
        turnChanged = true
      }
    }
    if (turnChanged) resetTurn(state)
    if (rawS != null) l.step = rawS
    else if (turnChanged || l.step === 0) l.step = 1
    else l.step += 1
    resetStep(state)
    state.turnActive = true
    state.turnClosed = false
    l.streaming = false
    l.toolRunning = false
    setPhase(state, 'thinking', ts)
    // 每个 step enter 都重置思考心跳时钟（即使相位已是 thinking）
    state.thinkingEnteredAt = ts
    state.lastHeartbeatAt = ts
    state.lastHeartbeatSemantic = ''
    const res = tryEmitAuto(state, ts, { kind: 'think', semantic: 'think', source: 'director' })
    if (res && !res.suppressed) actions.push(res.action)
  }

  function handleAssistantStart(state, ts, event, actions) {
    const l = state.ledger
    const rawT = finiteInt(event.turn, null)
    const rawS = finiteInt(event.step, null)
    if (rawT != null) {
      if (l.turn !== 0 && rawT < l.turn) { drop(state, 'stale'); return }
      if (l.turn === 0 || rawT > l.turn) {
        l.turn = rawT
        resetTurn(state)
        l.step = rawS != null ? rawS : 1
        resetStep(state)
        state.turnActive = true
        state.turnClosed = false
      } else if (state.turnClosed) {
        // 同 turn 的续 stream：重新打开当前 turn 的新 step
        state.turnClosed = false
        l.step = rawS != null ? rawS : (l.step + 1)
        resetStep(state)
      } else if (rawS != null && rawS !== l.step) {
        if (rawS < l.step) { drop(state, 'stale'); return }
        l.step = rawS
        resetStep(state)
      }
    } else if (l.turn === 0 || !state.turnActive || state.turnClosed || ['idle', 'settle', 'interrupted', 'listening'].includes(l.phase)) {
      l.turn += 1
      resetTurn(state)
      l.step = rawS != null ? rawS : 1
      resetStep(state)
      state.turnActive = true
      state.turnClosed = false
    } else if (rawS != null && rawS !== l.step) {
      if (rawS < l.step) { drop(state, 'stale'); return }
      l.step = rawS
      resetStep(state)
    }
    state.turnActive = true
    state.turnClosed = false
    if (l.phase !== 'thinking') {
      setPhase(state, 'thinking', ts)
      state.thinkingEnteredAt = ts
      state.lastHeartbeatAt = ts
      state.lastHeartbeatSemantic = ''
      const res = tryEmitAuto(state, ts, { kind: 'think', semantic: 'think', source: 'director' })
      if (res && !res.suppressed) actions.push(res.action)
    }
  }

  function handleTextDelta(state, ts, event, actions) {
    const l = state.ledger
    if (typeof event.visibleText !== 'string' || event.visibleText.length === 0) return // 只消费可见文本；reasoning 等字段忽略
    // 首个事件没有 turn：建立隐式 turn/step
    if (l.turn === 0) {
      const rawT = finiteInt(event.turn, 1)
      const rawS = finiteInt(event.step, 1)
      l.turn = rawT
      l.step = rawS
      resetTurn(state)
      resetStep(state)
      state.turnActive = true
      state.turnClosed = false
    } else if (state.turnClosed || l.phase === 'interrupted') {
      drop(state, 'stale'); return
    }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    const incoming = event.visibleText
    let newPart
    if (state.visibleBuf && incoming.startsWith(state.visibleBuf)) {
      newPart = incoming.slice(state.visibleBuf.length)
      state.visibleBuf = incoming
    } else {
      newPart = incoming
      state.visibleBuf = state.visibleBuf ? (state.visibleBuf + incoming) : incoming
    }
    if (state.visibleBuf.length > 16000) state.visibleBuf = state.visibleBuf.slice(-8000)
    l.streaming = true
    if (l.phase !== 'speaking') setPhase(state, 'speaking', ts)
    if (newPart) scanSentenceBoundaries(state, newPart, ts, actions)
  }

  function handleToolCall(state, ts, event, actions) {
    const l = state.ledger
    if (l.turn === 0) {
      l.turn = finiteInt(event.turn, 1)
      l.step = finiteInt(event.step, 1)
      resetTurn(state)
      resetStep(state)
      state.turnActive = true
      state.turnClosed = false
    } else if (l.phase === 'interrupted' || state.turnClosed) { drop(state, 'stale'); return }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    l.streaming = false
    l.toolRunning = true
    setPhase(state, 'tool', ts)
    const sem = pickToolSemantic(state, ts)
    if (!sem) return
    const res = tryEmitAuto(state, ts, { kind: 'tool', semantic: sem, source: 'director' })
    if (res && !res.suppressed) actions.push(res.action)
  }

  function handleToolResult(state, ts, event, actions) {
    const l = state.ledger
    if (l.turn === 0) return
    if (l.phase === 'interrupted' || state.turnClosed) { drop(state, 'stale'); return }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    l.toolRunning = false
    if (l.phase === 'tool') {
      setPhase(state, 'thinking', ts)
      state.thinkingEnteredAt = ts
      state.lastHeartbeatAt = ts
      state.lastHeartbeatSemantic = ''
      const res = tryEmitAuto(state, ts, { kind: 'think', semantic: 'think', source: 'director' })
      if (res && !res.suppressed) actions.push(res.action)
    }
  }

  function syncStopping(state, event) {
    const l = state.ledger
    const rawT = finiteInt(event.turn, null)
    const rawS = finiteInt(event.step, null)
    let newTurn = false
    if (rawT != null) {
      if (l.turn !== 0 && rawT < l.turn) return { stale: true, newTurn: false }
      if (l.turn === 0 || rawT > l.turn) {
        l.turn = rawT
        resetTurn(state)
        l.step = rawS != null ? rawS : 1
        resetStep(state)
        state.turnActive = true
        state.turnClosed = false
        newTurn = true
      } else {
        if (state.turnClosed) return { stale: true, newTurn: false }
        if (rawS != null) {
          if (rawS < l.step) return { stale: true, newTurn: false }
          if (rawS > l.step) { l.step = rawS; resetStep(state) }
        }
      }
    } else {
      if (l.turn === 0) {
        l.turn = 1
        l.step = rawS != null ? rawS : 1
        resetTurn(state)
        resetStep(state)
        state.turnActive = true
        state.turnClosed = false
        newTurn = true
      } else if (state.turnClosed) {
        return { stale: true, newTurn: false }
      } else if (rawS != null && rawS !== l.step) {
        if (rawS < l.step) return { stale: true, newTurn: false }
        l.step = rawS
        resetStep(state)
      }
    }
    return { stale: false, newTurn }
  }

  function handleTurnStopping(state, ts, event, actions) {
    const l = state.ledger
    if (l.phase === 'interrupted' && !state.turnClosed) {
      // barge 后的旧 stopping：即使没带 turn 也丢弃
      drop(state, 'stale'); return
    }
    const sync = syncStopping(state, event)
    if (sync.stale) { drop(state, 'stale'); return }
    if (l.phase === 'interrupted' && !sync.newTurn) { drop(state, 'stale'); return }
    if (typeof event.visibleText === 'string' && event.visibleText.length > 0) {
      state.visibleBuf = event.visibleText.slice(-4000)
    }
    l.streaming = false
    l.toolRunning = false
    setPhase(state, 'settle', ts)
    const final = event.final !== false
    if (final) doSettleFallback(state, ts, actions)
    if (final) state.turnClosed = true
  }

  function handleTtsStart(state, ts, event) {
    const l = state.ledger
    if (l.turn === 0) {
      l.turn = finiteInt(event.turn, 1)
      l.step = finiteInt(event.step, 1)
      resetTurn(state)
      resetStep(state)
      state.turnActive = true
      state.turnClosed = false
    } else if (l.phase === 'interrupted' || state.turnClosed) { drop(state, 'stale'); return }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    setPhase(state, 'speaking', ts)
  }

  function handleTtsEnd(state, ts, event, actions) {
    const l = state.ledger
    if (l.turn === 0) return
    if (l.phase === 'interrupted' || state.turnClosed) { drop(state, 'stale'); return }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    l.streaming = false
    if (l.phase === 'speaking' || l.phase === 'thinking' || l.phase === 'tool') {
      setPhase(state, 'settle', ts)
      doSettleFallback(state, ts, actions)
    }
  }

  function handleTtsBarge(state, ts, event, actions) {
    const l = state.ledger
    state.turnClosed = true
    l.streaming = false
    l.toolRunning = false
    setPhase(state, 'interrupted', ts)
    state.blockAutoUntil = ts + cfg.cooldownSameMs
    l.cooldownUntil = Math.max(l.cooldownUntil, state.blockAutoUntil)
    const res = forceBargeAction(state, ts)
    if (res && !res.suppressed) actions.push(res.action)
    return true
  }

  function handleIdleTimeout(state, ts) {
    const l = state.ledger
    if (l.phase === 'listening' || l.phase === 'settle' || l.phase === 'interrupted') {
      if (l.phase === 'settle' || l.phase === 'interrupted') state.turnClosed = true
      setPhase(state, 'idle', ts)
    }
  }

  function handleSettleTimeout(state, ts) {
    const l = state.ledger
    if (l.phase === 'settle') {
      state.turnClosed = true
      setPhase(state, 'idle', ts)
    } else if (l.phase === 'interrupted' && ts >= state.blockAutoUntil) {
      setPhase(state, 'idle', ts)
    }
  }

  function handleThinkingTick(state, ts, event, actions) {
    const l = state.ledger
    if (l.turn === 0) return
    if (l.phase === 'interrupted' || state.turnClosed) { drop(state, 'stale'); return }
    if (mismatches(state, event)) { drop(state, 'stale'); return }
    if (l.phase !== 'thinking') return
    if (l.used && state.explicitThisStep) { drop(state, 'explicit'); return }
    let start = 0
    if (state.lastHeartbeatSemantic) {
      const idx = HEARTBEAT_ROTATION.indexOf(state.lastHeartbeatSemantic)
      if (idx >= 0) start = (idx + 1) % HEARTBEAT_ROTATION.length
    }
    let cand = null
    for (let k = 0; k < HEARTBEAT_ROTATION.length; k++) {
      const c = HEARTBEAT_ROTATION[(start + k) % HEARTBEAT_ROTATION.length]
      if (c === l.lastActionKey) continue
      const lastSame = state.semanticLastAt.get(c)
      if (lastSame != null && (ts - lastSame) < cfg.cooldownSameMs) continue
      cand = c
      break
    }
    if (!cand) { drop(state, 'heartbeat'); return }
    const res = tryEmitAuto(state, ts, { kind: 'heartbeat', semantic: cand, source: 'director' })
    if (res && !res.suppressed) actions.push(res.action)
  }

  function handleListening(state, ts, event) {
    const l = state.ledger
    if (l.turn === 0 || !state.turnActive || state.turnClosed || ['idle', 'settle', 'interrupted'].includes(l.phase)) {
      l.turn += 1
      resetTurn(state)
      l.step = 0
      resetStep(state)
      state.turnActive = true
      state.turnClosed = false
    }
    l.streaming = false
    l.toolRunning = false
    setPhase(state, 'listening', ts)
  }

  function handleEvent(event) {
    const e = event && typeof event === 'object' ? event : {}
    const type = typeof e.type === 'string' ? e.type : ''
    const sidRaw = e.sid
    if (!type || !KNOWN_EVENTS.has(type) || sidRaw == null || sidRaw === '') {
      const key = sidRaw == null || sidRaw === '' ? null : String(sidRaw)
      const existing = key ? states.get(key) : null
      return {
        sid: key,
        phase: existing ? existing.ledger.phase : 'idle',
        previousPhase: existing ? existing.ledger.phase : 'idle',
        changed: false,
        actions: [],
        cancelAuto: false,
        ledger: existing ? existing.ledger : null,
      }
    }
    const sid = String(sidRaw)
    const ts = clock()
    const state = getOrCreate(sid, ts)
    const l = state.ledger
    const entryPhase = l.phase
    const actions = []
    let cancelAuto = false
    l.stats.events++
    l.at = ts
    if (typeof e.clientConnected === 'boolean') state.clientConnected = e.clientConnected

    // 到期的 settle / interrupted 懒转换（无定时器：事件驱动；显式 timeout 事件亦可用）
    if (l.phase === 'settle' && (ts - state.settleEnteredAt) >= cfg.settleToIdleMs) {
      state.turnClosed = true
      setPhase(state, 'idle', ts)
    } else if (l.phase === 'interrupted' && ts >= state.blockAutoUntil) {
      setPhase(state, 'idle', ts)
    }

    switch (type) {
      case 'pre-step-enter':
        handlePreStepEnter(state, ts, e, actions)
        break
      case 'assistant-start':
        handleAssistantStart(state, ts, e, actions)
        break
      case 'text-delta':
        handleTextDelta(state, ts, e, actions)
        break
      case 'tool-call':
        handleToolCall(state, ts, e, actions)
        break
      case 'tool-result':
        handleToolResult(state, ts, e, actions)
        break
      case 'turn-stopping':
        handleTurnStopping(state, ts, e, actions)
        break
      case 'tts-start':
        handleTtsStart(state, ts, e)
        break
      case 'tts-end':
        handleTtsEnd(state, ts, e, actions)
        break
      case 'barge':
      case 'interrupt':
        cancelAuto = handleTtsBarge(state, ts, e, actions)
        break
      case 'idle-timeout':
        handleIdleTimeout(state, ts)
        break
      case 'settle-timeout':
        handleSettleTimeout(state, ts)
        break
      case 'thinking-tick':
      case 'thinking-heartbeat':
        handleThinkingTick(state, ts, e, actions)
        break
      case 'listening':
      case 'user-speaking':
        handleListening(state, ts, e)
        break
      default:
        break
    }

    const outActions = cfg.shadow ? [] : actions
    return {
      sid,
      phase: l.phase,
      previousPhase: entryPhase,
      changed: l.phase !== entryPhase,
      actions: outActions,
      cancelAuto,
      ledger: l,
    }
  }

  function getState(sid) {
    if (sid == null) return null
    const state = states.get(String(sid))
    return state ? state.ledger : null
  }

  function getAllStates() {
    const out = {}
    for (const [sid, state] of states) out[sid] = state.ledger
    return out
  }

  function reset(sid) {
    if (sid == null || sid === '') return false
    return states.delete(String(sid))
  }

  function isStale(sid, turn, step) {
    if (sid == null) return true
    const state = states.get(String(sid))
    if (!state) return true
    if (state.turnClosed) return true
    return isStaleCue(state.ledger, turn, step)
  }

  function recordAction(sid, entry = {}) {
    if (sid == null || sid === '') return null
    const key = String(sid)
    const ts = clock()
    const state = getOrCreate(key, ts)
    const l = state.ledger
    const e = entry && typeof entry === 'object' ? entry : {}
    const rawSeq = e.seq
    if (rawSeq != null) {
      const existing = l.history.find((h) => h.seq === rawSeq)
      if (existing) {
        if (e.ack !== undefined) existing.ack = e.ack
        if (typeof e.controlSummary === 'string' && e.controlSummary) existing.controlSummary = truncateMeta(e.controlSummary)
        l.at = ts
        return l
      }
    }
    const seq = rawSeq != null ? rawSeq : ++state.seq
    if (rawSeq != null && Number(rawSeq) > state.seq) state.seq = Number(rawSeq)
    const source = safeToken(e.source, 'llm', 16)
    const op = safeToken(e.op != null ? e.op : (e.semantic != null ? e.semantic : 'action'), 'action', 64)
    const controlSummary = e.controlSummary != null ? truncateMeta(e.controlSummary) : ''
    const hist = { seq, source, op, controlSummary, at: ts }
    if (e.ack !== undefined) hist.ack = e.ack
    pushHistory(state, hist)
    l.stats.actions++
    l.at = ts
    const explicit = source === 'llm' || source === 'inline'
    if (Object.prototype.hasOwnProperty.call(l.sources, source)) l.sources[source]++
    const isEmotion = e.explicitEmotion === true || op === 'emotion' || op === 'expression' || /emotion|expression|emojis?/i.test(String(e.controlSummary || ''))
    if (explicit) {
      l.used = true
      state.explicitThisStep = true
      if (isEmotion) l.explicitEmotion = true
      l.lastActionAt = ts
      l.lastActionKey = op
      l.cooldownUntil = Math.max(l.cooldownUntil, ts + cfg.cooldownSameMs)
      state.semanticLastAt.set(op, ts)
    } else {
      // 外部补记的自动来源（director/runtime）：只更新账本元数据，不重复消耗限频预算。
      l.auto = true
      l.lastActionAt = ts
      l.lastActionKey = op
      l.cooldownUntil = Math.max(l.cooldownUntil, ts + cfg.cooldownSameMs)
      state.semanticLastAt.set(op, ts)
    }
    return l
  }

  function snapshot() {
    const out = { at: clock(), config: { ...cfg }, states: {}, summary: { sessions: states.size } }
    for (const [sid, state] of states) out.states[sid] = cloneLedger(state.ledger)
    return out
  }

  return {
    handleEvent,
    onEvent: handleEvent,
    getState,
    getAllStates,
    reset,
    recordAction,
    isStale,
    snapshot,
  }
}
