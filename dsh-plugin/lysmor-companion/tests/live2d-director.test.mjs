import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DIRECTOR_PHASES,
  createLive2dDirector,
  isStaleCue,
} from '../src/live2d-director.js'

function makeClock(start = 0) {
  const c = { t: start }
  return {
    now: () => c.t,
    advance(ms) { c.t += ms },
    set(v) { c.t = v },
  }
}

function makeDirector(config = {}, start = 0) {
  const clock = makeClock(start)
  const emitted = []
  const d = createLive2dDirector({ now: clock.now, config, emit: (e) => emitted.push(e) })
  return { d, clock, emitted }
}

const S = 'sid-1'

function pre(d, sid, turn, step, extra = {}) {
  return d.handleEvent({ type: 'pre-step-enter', sid, turn, step, ...extra })
}

test('DIRECTOR_PHASES 固定枚举；未知/畸形事件安全忽略且不建状态', () => {
  assert.deepEqual([...DIRECTOR_PHASES], ['idle', 'listening', 'thinking', 'tool', 'speaking', 'settle', 'interrupted'])
  const { d, emitted } = makeDirector()
  for (const bad of [null, undefined, {}, { type: 'bogus', sid: 'x' }, { type: 'pre-step-enter' }, { type: 123, sid: 'x' }]) {
    const r = d.handleEvent(bad)
    assert.equal(r.changed, false)
    assert.deepEqual(r.actions, [])
    assert.equal(r.cancelAuto, false)
  }
  assert.equal(d.getState('x'), null)
  assert.deepEqual(d.getAllStates(), {})
  assert.equal(d.snapshot().summary.sessions, 0)
  assert.equal(d.reset('missing'), false)
  assert.equal(d.onEvent, d.handleEvent)
  assert.equal(emitted.length, 0)
})

test('T9 纯思考无文本无工具：进入即 think，>=800ms 心跳轮换 tilt→lookLeft→nod 且不连续重复', () => {
  const { d, clock, emitted } = makeDirector()
  const r0 = pre(d, S, 1, 1)
  assert.equal(r0.sid, S)
  assert.equal(r0.previousPhase, 'idle')
  assert.equal(r0.phase, 'thinking')
  assert.equal(r0.changed, true)
  assert.equal(r0.actions.length, 1)
  const think = r0.actions[0]
  assert.equal(think.semantic, 'think')
  assert.equal(think.source, 'director')
  assert.equal(think.priority, 1)
  assert.equal(think.ttlMs, 1500)
  assert.equal(think.opHint, 'action')
  assert.equal(think.turn, 1)
  assert.equal(think.step, 1)
  assert.equal(think.seq, 1)
  let l = r0.ledger
  assert.equal(l.phase, 'thinking')
  assert.equal(l.sources.director, 1)
  assert.equal(l.auto, true)
  assert.equal(l.lastActionAt, 0)
  assert.equal(l.lastActionKey, 'think')
  assert.equal(l.cooldownUntil, 1500)
  assert.equal(l.history.length, 1)
  assert.deepEqual(Object.keys(l.history[0]).sort(), ['at', 'controlSummary', 'op', 'seq', 'source'])

  // 400ms：不足 800ms，不发心跳
  clock.advance(400)
  let r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.deepEqual(r.actions, [])
  assert.equal(r.phase, 'thinking')
  assert.equal(r.changed, false)

  // 900ms：首次心跳（tilt）
  clock.advance(500) // t=900
  r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.phase, 'thinking')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
  assert.equal(r.actions[0].source, 'director')
  assert.notEqual(r.actions[0].semantic, 'think')

  // t=1000：距上次心跳 100ms < 800ms，不得刷屏
  clock.advance(100)
  r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.deepEqual(r.actions, [])

  // t=1800：第二次心跳 lookLeft
  clock.advance(800)
  r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'lookLeft')

  // t=2600：第三次心跳 nod；整段序列无相邻重复
  clock.advance(800)
  r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'nod')
  l = d.getState(S)
  assert.deepEqual(l.history.map((h) => h.op), ['think', 'tilt', 'lookLeft', 'nod'])
  for (let i = 1; i < l.history.length; i++) assert.notEqual(l.history[i].op, l.history[i - 1].op)
  assert.equal(l.sources.director, 4)
  assert.equal(l.phase, 'thinking')
  // emit 只收到元数据事件（phase/action），无正文
  assert.ok(emitted.length > 0)
  assert.ok(emitted.every((e) => e.type === 'phase' || e.type === 'action'))
  assert.ok(emitted.every((e) => !('visibleText' in e) && !('text' in e) && !('reasoning' in e)))
})

test('T9 长思考 2s+ 心跳持续；thinking-heartbeat 别名可用；心跳下限夹紧到 800ms', () => {
  const a = makeDirector()
  const r0 = pre(a.d, S, 1, 1)
  assert.equal(r0.actions[0].semantic, 'think')
  a.clock.advance(900)
  let r = a.d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.actions[0].semantic, 'tilt')
  a.clock.advance(900)
  r = a.d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.actions[0].semantic, 'lookLeft')
  assert.equal(r.phase, 'thinking')
  // 2s 内至少进入姿态 + 两个轮换动作
  const ops = a.d.getState(S).history.map((h) => h.op)
  assert.deepEqual(ops, ['think', 'tilt', 'lookLeft'])

  // 别名 thinking-heartbeat
  const b = makeDirector()
  pre(b.d, 'sid-heartbeat', 1, 1)
  b.clock.advance(900)
  r = b.d.handleEvent({ type: 'thinking-heartbeat', sid: 'sid-heartbeat' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')

  // config 想设 100ms 也会被夹紧到 >=800ms
  const c = makeDirector({ thinkingHeartbeatMs: 100 })
  pre(c.d, 'sid-floor', 1, 1)
  c.clock.advance(500)
  r = c.d.handleEvent({ type: 'thinking-tick', sid: 'sid-floor' })
  assert.deepEqual(r.actions, [])
  c.clock.advance(300) // t=800
  r = c.d.handleEvent({ type: 'thinking-tick', sid: 'sid-floor' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
})

test('T10 纯文本流无工具：thinking→speaking 句界 tilt→settle 按情绪 runtime 兜底一次→idle', () => {
  const { d, clock } = makeDirector()
  assert.equal(pre(d, S, 1, 1).actions[0].semantic, 'think')
  clock.advance(120)
  const text = '今天天气不错，我们一起出去走走，好不好？'
  let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: text })
  assert.equal(r.previousPhase, 'thinking')
  assert.equal(r.phase, 'speaking')
  assert.equal(r.changed, true)
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
  assert.equal(r.actions[0].source, 'director')
  assert.equal(r.actions[0].priority, 1)
  assert.equal(r.actions[0].ttlMs, 1500)
  assert.equal(r.actions[0].opHint, 'action')
  assert.equal(r.ledger.streaming, true)
  assert.equal(r.ledger.sources.director, 2)

  clock.advance(1000)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: text })
  assert.equal(r.previousPhase, 'speaking')
  assert.equal(r.phase, 'settle')
  assert.equal(r.changed, true)
  assert.equal(r.actions.length, 1)
  const fb = r.actions[0]
  assert.equal(fb.semantic, 'curious')
  assert.equal(fb.source, 'runtime')
  assert.equal(fb.priority, 1)
  assert.equal(fb.ttlMs, 1500)
  assert.equal(fb.opHint, 'action')
  assert.equal(fb.turn, 1)
  assert.equal(fb.step, 1)
  let l = r.ledger
  assert.deepEqual(l.sources, { llm: 0, inline: 0, director: 2, runtime: 1 })
  assert.equal(l.auto, true)
  assert.equal(l.used, false)
  assert.equal(l.history.length, 3)
  assert.deepEqual(l.history.map((h) => h.op), ['think', 'tilt', 'curious'])
  assert.equal(l.stats.autoBigThisTurn, 2)

  // settle 兜底只一次：重复 stopping / tts-end 不再产生动作
  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: text })
  assert.equal(r.phase, 'settle')
  assert.equal(r.changed, false)
  assert.deepEqual(r.actions, [])
  assert.equal(d.getState(S).sources.runtime, 1)
  assert.equal(d.getState(S).history.length, 3)

  // settle 超时 → idle
  clock.advance(1800)
  r = d.handleEvent({ type: 'settle-timeout', sid: S, turn: 1, step: 1 })
  assert.equal(r.previousPhase, 'settle')
  assert.equal(r.phase, 'idle')
  assert.equal(r.changed, true)
  assert.deepEqual(r.actions, [])
  assert.equal(d.getState(S).phase, 'idle')
})

test('T10 情绪兜底分类：感叹 happy、问句 curious、陈述 neutral；陈述手势稀疏', () => {
  // happy
  {
    const { d, clock } = makeDirector()
    pre(d, S, 1, 1)
    clock.advance(100)
    let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '太棒了！' })
    assert.equal(r.actions[0].semantic, 'nod') // 感叹句句界小点头
    clock.advance(100)
    r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '太棒了！' })
    assert.equal(r.actions[0].semantic, 'happy')
    assert.equal(r.actions[0].source, 'runtime')
  }
  // curious
  {
    const { d, clock } = makeDirector()
    pre(d, S, 1, 1)
    clock.advance(100)
    let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '你吃了吗？' })
    assert.equal(r.actions[0].semantic, 'tilt')
    clock.advance(100)
    r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '你吃了吗？' })
    assert.equal(r.actions[0].semantic, 'curious')
  }
  // neutral
  {
    const { d, clock } = makeDirector()
    pre(d, S, 1, 1)
    clock.advance(100)
    let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '文件已经保存。' })
    assert.equal(r.actions[0].semantic, 'nod')
    clock.advance(100)
    r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '文件已经保存。' })
    assert.equal(r.actions[0].semantic, 'neutral')
  }
  // 陈述句稀疏：2.5s 内连续陈述句只弹一次
  {
    const { d, clock } = makeDirector()
    pre(d, S, 1, 1)
    clock.advance(100)
    let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '第一句陈述。' })
    assert.equal(r.actions.length, 1)
    clock.advance(100)
    r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '第二句陈述。' })
    assert.deepEqual(r.actions, [])
    assert.ok(d.getState(S).stats.dropped.gestureGap >= 1 || d.getState(S).stats.dropped.sameAction >= 1)
    clock.advance(2500)
    // 2.5s 间隔后换一个语义（问句）可放行；同语义连续 nod 仍受“不连续重复”约束
    r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '第三句是提问？' })
    assert.equal(r.actions.length, 1)
    assert.equal(r.actions[0].semantic, 'tilt')
  }
})

test('T10 显式 recordAction(llm/inline) suppress 同 step 手势与 settle 兜底，used=true', () => {
  const { d, clock } = makeDirector()
  pre(d, S, 1, 1)
  clock.advance(100)
  let l = d.recordAction(S, { source: 'llm', op: 'emotion', controlSummary: 'smile' })
  assert.equal(l.used, true)
  assert.equal(l.explicitEmotion, true)
  assert.equal(l.sources.llm, 1)
  assert.equal(l.history.length, 2)
  assert.equal(l.history[1].source, 'llm')
  assert.equal(l.history[1].op, 'emotion')
  assert.equal(l.history[1].controlSummary, 'smile')

  clock.advance(100)
  let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '真的吗？' })
  assert.equal(r.phase, 'speaking')
  assert.deepEqual(r.actions, [], '显式动作同 step 抑制导演手势')
  assert.ok(r.ledger.stats.dropped.explicit >= 1)

  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '真的吗？' })
  assert.equal(r.phase, 'settle')
  assert.deepEqual(r.actions, [], '显式动作抑制 settle 兜底')
  assert.equal(r.ledger.used, true)
  assert.equal(r.ledger.sources.runtime, 0)
  assert.equal(r.ledger.sources.llm, 1)
  assert.equal(r.ledger.sources.director, 1)
  assert.equal(r.ledger.history.length, 2)
  assert.ok(r.ledger.stats.dropped.explicit >= 2)

  // inline 来源同样显式：新 sid
  const b = makeDirector()
  pre(b.d, 'sid-inline', 1, 1)
  b.clock.advance(100)
  l = b.d.recordAction('sid-inline', { source: 'inline', op: 'nod', controlSummary: 'inline nod' })
  assert.equal(l.used, true)
  assert.equal(l.explicitEmotion, false)
  assert.equal(l.sources.inline, 1)
  b.clock.advance(100)
  r = b.d.handleEvent({ type: 'turn-stopping', sid: 'sid-inline', turn: 1, step: 1, visibleText: '太棒了！' })
  assert.deepEqual(r.actions, [])
  assert.equal(r.ledger.sources.runtime, 0)
  assert.equal(r.ledger.used, true)
})

test('T11 工具循环 thinking→tool→thinking→speaking→settle 相位正确，工具动作轮换不重复', () => {
  const { d, clock } = makeDirector()
  let r = pre(d, S, 1, 1)
  assert.equal(r.actions[0].semantic, 'think')
  clock.advance(200)
  r = d.handleEvent({ type: 'tool-call', sid: S, turn: 1, step: 1 })
  assert.equal(r.previousPhase, 'thinking')
  assert.equal(r.phase, 'tool')
  assert.equal(r.changed, true)
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'lookRight')
  assert.equal(r.actions[0].source, 'director')
  assert.equal(r.ledger.toolRunning, true)
  assert.equal(r.ledger.streaming, false)

  clock.advance(200)
  r = d.handleEvent({ type: 'tool-result', sid: S, turn: 1, step: 1 })
  assert.equal(r.previousPhase, 'tool')
  assert.equal(r.phase, 'thinking')
  assert.equal(r.changed, true)
  assert.equal(r.ledger.toolRunning, false)

  // 新 model step：同 turn step2
  clock.set(2400)
  r = pre(d, S, 1, 2)
  assert.equal(r.phase, 'thinking')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'think')
  assert.equal(r.ledger.turn, 1)
  assert.equal(r.ledger.step, 2)

  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 2, visibleText: '我查到了，结果在这里！' })
  assert.equal(r.previousPhase, 'thinking')
  assert.equal(r.phase, 'speaking')
  assert.equal(r.changed, true)
  assert.equal(r.actions[0].semantic, 'nod')
  assert.equal(r.actions[0].source, 'director')

  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 2, visibleText: '我查到了，结果在这里！' })
  assert.equal(r.previousPhase, 'speaking')
  assert.equal(r.phase, 'settle')
  assert.equal(r.actions[0].semantic, 'happy')
  assert.equal(r.actions[0].source, 'runtime')
  const l = d.getState(S)
  assert.equal(l.sources.director, 4) // think, lookRight, think, nod
  assert.equal(l.sources.runtime, 1)
  assert.deepEqual(l.history.map((h) => h.op), ['think', 'lookRight', 'think', 'nod', 'happy'])

  // 同一 turn 多次工具调用：动作轮换且不重复（独立 sid，放宽冷却）
  const b = makeDirector({ cooldownSameMs: 0, globalMaxPer10s: 50 })
  pre(b.d, 'sid-tools', 1, 1)
  const seen = []
  for (let i = 0; i < 4; i++) {
    b.clock.advance(1100)
    const rr = b.d.handleEvent({ type: 'tool-call', sid: 'sid-tools', turn: 1, step: 1 })
    if (rr.actions.length) seen.push(rr.actions[0].semantic)
  }
  assert.deepEqual(seen, ['lookRight', 'lookLeft', 'nod'])
  assert.equal(new Set(seen).size, seen.length, '同 turn 工具动作不重复')
})

test('T11 barge/interrupt：cancelAuto:true、emits surprise、进入冷却，之后旧事件不产生 stale 自动动作', () => {
  for (const kind of ['barge', 'interrupt']) {
    const { d, clock, emitted } = makeDirector()
    pre(d, S, 1, 1)
    clock.advance(100)
    let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '真的吗？' })
    assert.equal(r.actions[0].semantic, 'tilt')
    clock.advance(100) // t=200
    r = d.handleEvent({ type: kind, sid: S, turn: 1, step: 1 })
    assert.equal(r.previousPhase, 'speaking')
    assert.equal(r.phase, 'interrupted')
    assert.equal(r.changed, true)
    assert.equal(r.cancelAuto, true)
    assert.equal(r.actions.length, 1)
    assert.equal(r.actions[0].semantic, 'surprise')
    assert.equal(r.actions[0].source, 'director')
    assert.equal(r.actions[0].priority, 1)
    let l = r.ledger
    assert.equal(l.phase, 'interrupted')
    assert.equal(l.streaming, false)
    assert.equal(l.toolRunning, false)
    assert.equal(l.cooldownUntil, 1700)
    assert.equal(l.lastActionKey, 'surprise')
    assert.equal(l.sources.director, 3)
    assert.equal(l.history.length, 3)
    const histLen = l.history.length

    clock.advance(100) // t=300
    for (const ev of [
      { type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '后面还有一句！' },
      { type: 'tool-call', sid: S, turn: 1, step: 1 },
      { type: 'tool-result', sid: S, turn: 1, step: 1 },
      { type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '后面还有一句！' },
      { type: 'tts-start', sid: S, turn: 1, step: 1 },
      { type: 'tts-end', sid: S, turn: 1, step: 1 },
      { type: 'thinking-tick', sid: S, turn: 1, step: 1 },
      { type: kind, sid: S, turn: 1, step: 1 },
    ]) {
      const rr = d.handleEvent(ev)
      assert.equal(rr.phase, 'interrupted', ev.type)
      assert.deepEqual(rr.actions, [], 'stale auto action after ' + kind + ': ' + ev.type)
    }
    l = d.getState(S)
    assert.equal(l.history.length, histLen)
    assert.equal(l.sources.director, 3)
    assert.equal(l.sources.runtime, 0)

    // 冷却结束后 lazy 回 idle；迟到文本仍按旧 turn 丢弃
    clock.advance(1500) // t=1800 >= 1700
    r = d.handleEvent({ type: 'settle-timeout', sid: S, turn: 1, step: 1 })
    assert.equal(r.phase, 'idle')
    assert.equal(r.previousPhase, 'interrupted')
    assert.equal(r.changed, true)
    assert.deepEqual(r.actions, [])
    clock.advance(50)
    r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '迟到的回复！' })
    assert.equal(r.phase, 'idle')
    assert.deepEqual(r.actions, [])

    // 新 turn 立即恢复 thinking + think（不补播旧动作）
    clock.advance(150) // t=2000
    r = pre(d, S, 2, 1)
    assert.equal(r.previousPhase, 'idle')
    assert.equal(r.phase, 'thinking')
    assert.equal(r.changed, true)
    assert.equal(r.actions.length, 1)
    assert.equal(r.actions[0].semantic, 'think')
    assert.equal(r.actions[0].turn, 2)
    // 旧 turn 的迟到文本被 stale 丢弃，不影响新 turn 相位
    clock.advance(50)
    r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '旧回复！' })
    assert.equal(r.phase, 'thinking')
    assert.deepEqual(r.actions, [])
    assert.ok(d.getState(S).stats.dropped.stale >= 1)
    assert.ok(emitted.some((e) => e.type === 'phase' && e.phase === 'interrupted'))
  }
})

test('T15 同语义冷却 cooldownSameMs：冷却内同语义被丢弃，过期后可再发', () => {
  const { d, clock } = makeDirector({ cooldownSameMs: 1500, gestureMinGapMs: 0, maxAutoPerTurn: 10, globalMaxPer10s: 100, settleToIdleMs: 100000 })
  pre(d, S, 1, 1) // t=0 think
  clock.advance(100)
  let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
  clock.advance(50) // t=150
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '太棒了！' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'nod')
  clock.advance(50) // t=200，距 tilt=100 仅 100ms
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '又来？' })
  assert.deepEqual(r.actions, [])
  assert.ok(d.getState(S).stats.dropped.cooldown >= 1)
  assert.equal(d.getState(S).lastActionKey, 'nod')
  clock.set(1700) // 距 tilt=100 已 1600ms >= 1500
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '最后？' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
})

test('T15 同动作不连续重复（即使冷却为 0）', () => {
  const { d, clock } = makeDirector({ cooldownSameMs: 0, gestureMinGapMs: 0, maxAutoPerTurn: 10, globalMaxPer10s: 100, settleToIdleMs: 100000 })
  pre(d, S, 1, 1) // think
  clock.advance(100)
  let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.actions[0].semantic, 'tilt')
  clock.advance(50)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '再来？' })
  assert.deepEqual(r.actions, [])
  assert.ok(d.getState(S).stats.dropped.sameAction >= 1)
  assert.equal(d.getState(S).lastActionKey, 'tilt')
  clock.advance(50)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '真棒！' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'nod')
})

test('T15 每轮自动大动作上限 maxAutoPerTurn=2，新 turn 重置预算', () => {
  const { d, clock } = makeDirector({ cooldownSameMs: 0, gestureMinGapMs: 0, maxAutoPerTurn: 2, globalMaxPer10s: 100, settleToIdleMs: 100000 })
  pre(d, S, 1, 1)
  clock.advance(100)
  let r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.actions[0].semantic, 'tilt')
  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '太棒了！' })
  assert.equal(r.actions[0].semantic, 'nod')
  assert.equal(d.getState(S).stats.autoBigThisTurn, 2)
  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '再见？' })
  assert.deepEqual(r.actions, [])
  assert.ok(d.getState(S).stats.dropped.turnBudget >= 1)
  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.phase, 'settle')
  assert.deepEqual(r.actions, [])
  assert.equal(d.getState(S).sources.runtime, 0)
  assert.ok(d.getState(S).stats.dropped.turnBudget >= 2)

  // 新 turn 预算重置
  clock.advance(100)
  r = pre(d, S, 2, 1)
  assert.equal(r.phase, 'thinking')
  assert.equal(r.actions[0].semantic, 'think')
  assert.equal(d.getState(S).stats.autoBigThisTurn, 0)
  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 2, step: 1, visibleText: '新问题？' })
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')
  assert.equal(d.getState(S).stats.autoBigThisTurn, 1)
})

test('T15 全局限频 globalMaxPer10s=6，窗口滑出后恢复', () => {
  const { d, clock } = makeDirector({ cooldownSameMs: 0, gestureMinGapMs: 0, maxAutoPerTurn: 100, globalMaxPer10s: 6, thinkingHeartbeatMs: 800 })
  pre(d, S, 1, 1) // t=0 -> think (1)
  const got = []
  let blocked = 0
  for (let t = 900; t <= 5400; t += 900) {
    clock.set(t)
    const r = d.handleEvent({ type: 'thinking-tick', sid: S })
    if (r.actions.length) got.push(r.actions[0])
    else blocked++
  }
  assert.equal(got.length, 5) // t=900,1800,2700,3600,4500
  assert.equal(blocked, 1) // t=5400 第 7 个被全局限频拦截
  const l = d.getState(S)
  assert.equal(l.sources.director, 6)
  assert.equal(l.stats.autoTotal, 6)
  assert.ok(l.stats.dropped.globalRate >= 1)
  assert.equal(l.lastActionKey, got[got.length - 1].semantic)
  clock.set(11000) // 窗口内的旧记录滑出
  const r = d.handleEvent({ type: 'thinking-tick', sid: S })
  assert.equal(r.actions.length, 1)
  assert.equal(d.getState(S).sources.director, 7)
})

test('T15 shadow 模式：actions 恒为 [] 但账本/history/冷却照常更新，且不发动作事件', () => {
  const { d, clock, emitted } = makeDirector({ shadow: true, cooldownSameMs: 0, gestureMinGapMs: 0, maxAutoPerTurn: 10, globalMaxPer10s: 100, settleToIdleMs: 100000 })
  let r = pre(d, S, 1, 1)
  assert.equal(r.phase, 'thinking')
  assert.equal(r.changed, true)
  assert.deepEqual(r.actions, [])
  let l = r.ledger
  assert.equal(l.sources.director, 1)
  assert.equal(l.history.length, 1)
  assert.equal(l.history[0].op, 'think')
  assert.equal(l.lastActionKey, 'think')
  assert.equal(l.stats.actions, 1)
  assert.equal(l.stats.shadowed, 1)

  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.phase, 'speaking')
  assert.deepEqual(r.actions, [])
  l = r.ledger
  assert.equal(l.sources.director, 2)
  assert.equal(l.lastActionKey, 'tilt')
  assert.equal(l.stats.autoBigThisTurn, 1)
  assert.equal(l.stats.shadowed, 2)

  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: S, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.phase, 'settle')
  assert.deepEqual(r.actions, [])
  l = r.ledger
  assert.equal(l.sources.runtime, 1)
  assert.equal(l.sources.director, 2)
  assert.equal(l.auto, true)
  assert.equal(l.history.length, 3)
  assert.equal(l.stats.autoBigThisTurn, 2)
  assert.equal(l.stats.shadowed, 3)

  d.recordAction(S, { source: 'llm', op: 'emotion', controlSummary: 'smile' })
  assert.equal(d.getState(S).used, true)
  assert.equal(d.getState(S).sources.llm, 1)
  assert.ok(emitted.length > 0)
  assert.ok(emitted.every((e) => e.type === 'phase'), 'shadow 下只发相位元数据，不发动作事件')
})

test('T16 多会话隔离：账本/预算/历史/emit 分桶，reset 只清目标 sid', () => {
  const { d, clock, emitted } = makeDirector()
  let a = pre(d, 'sA', 1, 1)
  let b = pre(d, 'sB', 1, 1)
  assert.equal(a.phase, 'thinking')
  assert.equal(b.phase, 'thinking')
  clock.advance(100)
  a = d.handleEvent({ type: 'text-delta', sid: 'sA', turn: 1, step: 1, visibleText: 'A的问题？' })
  assert.equal(a.phase, 'speaking')
  assert.equal(a.actions[0].semantic, 'tilt')
  assert.equal(d.getState('sB').phase, 'thinking')
  assert.equal(d.getState('sB').sources.director, 1)
  assert.equal(d.getState('sB').history.length, 1)
  assert.equal(d.getState('sA').sources.director, 2)
  clock.advance(100)
  b = d.handleEvent({ type: 'text-delta', sid: 'sB', turn: 1, step: 1, visibleText: 'B的感叹！' })
  assert.equal(b.phase, 'speaking')
  assert.equal(b.actions[0].semantic, 'nod')
  assert.equal(d.getState('sA').phase, 'speaking')
  assert.equal(d.getState('sA').sources.director, 2)
  assert.equal(d.getState('sB').sources.director, 2)
  assert.deepEqual(d.getState('sA').history.map((h) => h.op), ['think', 'tilt'])
  assert.deepEqual(d.getState('sB').history.map((h) => h.op), ['think', 'nod'])
  assert.deepEqual(Object.keys(d.getAllStates()).sort(), ['sA', 'sB'])
  const snap = d.snapshot()
  assert.equal(snap.summary.sessions, 2)
  assert.ok(snap.states.sA && snap.states.sB)
  assert.ok(emitted.some((e) => e.sid === 'sA') && emitted.some((e) => e.sid === 'sB'))
  assert.equal(d.reset('sA'), true)
  assert.equal(d.getState('sA'), null)
  assert.equal(d.reset('sA'), false)
  assert.equal(d.getState('sB').phase, 'speaking')
  assert.equal(d.getState('sB').sources.director, 2)
  assert.equal(d.snapshot().summary.sessions, 1)
  assert.equal(d.reset('sB'), true)
  assert.equal(d.snapshot().summary.sessions, 0)
})

test('旧 turn/step stale：迟到事件丢弃，isStale 辅助判断', () => {
  const { d, clock } = makeDirector({ settleToIdleMs: 100000 })
  const main = 's-stale'
  pre(d, main, 1, 1)
  assert.equal(d.isStale(main, 1, 1), false)
  assert.equal(d.isStale(main, 1, 2), true)
  assert.equal(d.isStale(main, 2, 1), true)
  assert.equal(d.isStale('unknown', 1, 1), true)
  assert.equal(isStaleCue(d.getState(main), 1, 1), false)
  assert.equal(isStaleCue(d.getState(main), 1, 2), true)
  assert.equal(isStaleCue(null, 1, 1), true)
  clock.advance(2000)
  let r = d.handleEvent({ type: 'turn-stopping', sid: main, turn: 1, step: 1, visibleText: '你好？' })
  assert.equal(r.phase, 'settle')
  assert.equal(r.actions.length, 1)
  clock.advance(200)
  r = pre(d, main, 2, 1)
  assert.equal(r.phase, 'thinking')
  assert.equal(r.ledger.turn, 2)
  assert.equal(r.ledger.step, 1)
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'think')
  assert.equal(d.isStale(main, 1, 1), true)
  assert.equal(d.isStale(main, 2, 1), false)

  // 旧 turn 的迟到事件全部丢弃
  clock.advance(100)
  for (const ev of [
    { type: 'text-delta', sid: main, turn: 1, step: 1, visibleText: '旧问题？' },
    { type: 'tool-call', sid: main, turn: 1, step: 1 },
    { type: 'tool-result', sid: main, turn: 1, step: 1 },
    { type: 'tts-start', sid: main, turn: 1, step: 1 },
    { type: 'tts-end', sid: main, turn: 1, step: 1 },
    { type: 'turn-stopping', sid: main, turn: 1, step: 1, visibleText: '旧回复' },
  ]) {
    r = d.handleEvent(ev)
    assert.equal(r.phase, 'thinking', ev.type)
    assert.deepEqual(r.actions, [], ev.type)
  }
  assert.ok(d.getState(main).stats.dropped.stale >= 1)
  // 当前 turn 但错误 step 也丢弃
  r = d.handleEvent({ type: 'tool-call', sid: main, turn: 2, step: 9 })
  assert.equal(r.phase, 'thinking')
  assert.deepEqual(r.actions, [])

  // 有效的当前 turn/step 正常进入 speaking
  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: main, turn: 2, step: 1, visibleText: '新问题？' })
  assert.equal(r.phase, 'speaking')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'tilt')

  // step 前进后旧 step 丢弃
  clock.advance(2000)
  r = pre(d, main, 2, 2)
  assert.equal(r.ledger.step, 2)
  assert.equal(d.isStale(main, 2, 1), true)
  assert.equal(d.isStale(main, 2, 2), false)
  clock.advance(100)
  r = d.handleEvent({ type: 'text-delta', sid: main, turn: 2, step: 1, visibleText: '旧 step？' })
  assert.equal(r.phase, 'thinking')
  assert.deepEqual(r.actions, [])

  // turn-stopping 收尾后该 turn 关闭，isStale=true
  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid: main, turn: 2, step: 2, visibleText: '完成了。' })
  assert.equal(r.phase, 'settle')
  assert.equal(d.isStale(main, 2, 2), true)
})

test('隐私：reasoning/text 只忽略不消费；snapshot/history/emit/getAllStates 不含用户或推理正文', () => {
  const { d, clock, emitted } = makeDirector()
  const secrets = ['SECRET_USER_112233', 'SECRET_REASONING_445566', 'SECRET_RAW_TEXT_778899', 'SECRET_VISIBLE_TURNSTOP_999000', 'TRUE_USER_VISIBLE_0001']
  const sid = 's-priv'
  pre(d, sid, 1, 1)
  clock.advance(100)
  // text-delta 只认 visibleText；同时夹带 reasoning/text/userText 字段也不得被读取/保存
  let r = d.handleEvent({
    type: 'text-delta', sid, turn: 1, step: 1,
    visibleText: 'TRUE_USER_VISIBLE_0001 怎么办？',
    reasoning: 'SECRET_REASONING_445566',
    text: 'SECRET_RAW_TEXT_778899',
    userText: 'SECRET_USER_112233',
  })
  assert.equal(r.phase, 'speaking')
  assert.equal(r.actions[0].semantic, 'tilt')
  clock.advance(100)
  // 只有 reasoning/text 字段、无 visibleText 的 text-delta 完全忽略（不切 speaking、不产动作）
  r = d.handleEvent({ type: 'text-delta', sid, turn: 1, step: 1, reasoning: 'SECRET_REASONING_445566' })
  assert.equal(r.phase, 'speaking')
  assert.deepEqual(r.actions, [])
  r = d.handleEvent({ type: 'text-delta', sid, turn: 1, step: 1, text: 'SECRET_RAW_TEXT_778899', visibleText: '' })
  assert.deepEqual(r.actions, [])
  // 仅有 reasoning 的文本在 thinking 阶段也不产生 speaking/心跳
  const other = makeDirector()
  pre(other.d, 's-reason-only', 1, 1)
  other.clock.advance(100)
  r = other.d.handleEvent({ type: 'text-delta', sid: 's-reason-only', turn: 1, step: 1, reasoning: 'SECRET_REASONING_445566' })
  assert.equal(r.phase, 'thinking')
  assert.deepEqual(r.actions, [])
  other.clock.advance(900)
  r = other.d.handleEvent({ type: 'thinking-tick', sid: 's-reason-only' })
  assert.equal(r.actions[0].semantic, 'tilt')

  clock.advance(100)
  r = d.handleEvent({ type: 'turn-stopping', sid, turn: 1, step: 1, visibleText: 'SECRET_VISIBLE_TURNSTOP_999000', reasoning: 'SECRET_REASONING_445566' })
  assert.equal(r.phase, 'settle')
  assert.equal(r.actions[0].source, 'runtime')
  clock.advance(100)
  d.recordAction(sid, { source: 'llm', op: 'emotion', controlSummary: 'smile' })
  clock.advance(100)
  d.handleEvent({ type: 'barge', sid })

  const blobs = {
    snapshot: JSON.stringify(d.snapshot()),
    allStates: JSON.stringify(d.getAllStates()),
    state: JSON.stringify(d.getState(sid)),
    history: JSON.stringify(d.getState(sid).history),
    emitted: JSON.stringify(emitted),
  }
  for (const [name, blob] of Object.entries(blobs)) {
    for (const secret of secrets) {
      assert.ok(!blob.includes(secret), `${name} leaked ${secret}`)
    }
  }
  // 账本字段白名单：不得出现 reasoning/text/visibleText 等正文字段
  const ledger = JSON.parse(blobs.state)
  for (const banned of ['reasoning', 'text', 'visibleText', 'userText', 'prompt', 'messages']) {
    assert.equal(Object.prototype.hasOwnProperty.call(ledger, banned), false, 'ledger key ' + banned)
  }
  // history 条目白名单
  const allowedHist = ['seq', 'source', 'op', 'controlSummary', 'at', 'ack']
  for (const h of ledger.history) {
    for (const k of Object.keys(h)) assert.ok(allowedHist.includes(k), 'unexpected history key ' + k)
  }
  // 深度扫描所有对象：禁止正文键；所有字符串值不得包含正文
  const bannedKeys = new Set(['reasoning', 'text', 'visibleText', 'userText', 'prompt', 'messages', 'thinking'])
  function scan(value, path) {
    if (value == null) return
    if (typeof value === 'string') {
      for (const secret of secrets) assert.ok(!value.includes(secret), `deep scan leaked at ${path}`)
      return
    }
    if (Array.isArray(value)) { value.forEach((v, i) => scan(v, `${path}[${i}]`)); return }
    if (typeof value === 'object') {
      for (const [k, v] of Object.entries(value)) {
        assert.ok(!bannedKeys.has(k), `banned key ${k} at ${path}`)
        scan(v, `${path}.${k}`)
      }
    }
  }
  scan(d.snapshot(), 'snapshot')
  scan(d.getAllStates(), 'allStates')
  scan(d.getState(sid), 'state')
  scan(emitted, 'emitted')
  // emit 仅元数据事件
  assert.ok(emitted.length > 0)
  for (const ev of emitted) {
    assert.ok(['phase', 'action'].includes(ev.type))
    const allowed = ev.type === 'phase'
      ? ['type', 'sid', 'turn', 'step', 'phase', 'previousPhase', 'at']
      : ['type', 'sid', 'turn', 'step', 'seq', 'action', 'at']
    for (const k of Object.keys(ev)) assert.ok(allowed.includes(k), 'emit key ' + k)
  }
})

test('recordAction：seq 已存在时只更新 ack/controlSummary 不重复计数；history 最多 20 条', () => {
  const { d, clock } = makeDirector()
  pre(d, S, 1, 1)
  let l = d.recordAction(S, { source: 'llm', op: 'emotion', seq: 77, controlSummary: 'happy', ack: false })
  assert.equal(l.sources.llm, 1)
  assert.equal(l.history.length, 2)
  const entry = l.history[1]
  assert.deepEqual(entry, { seq: 77, source: 'llm', op: 'emotion', controlSummary: 'happy', at: 0, ack: false })
  clock.advance(50)
  l = d.recordAction(S, { source: 'llm', op: 'emotion', seq: 77, ack: true })
  assert.equal(l.sources.llm, 1, 'ack 更新不重复计数')
  assert.equal(l.history.length, 2)
  assert.equal(l.history[1].ack, true)
  assert.equal(l.history[1].controlSummary, 'happy')

  // 连续 25 次记录只保留最近 20 条
  const b = makeDirector()
  for (let i = 1; i <= 25; i++) b.d.recordAction('s-hist', { source: 'llm', op: 'nod', seq: i, controlSummary: 'c' + i })
  l = b.d.getState('s-hist')
  assert.equal(l.history.length, 20)
  assert.equal(l.history[0].seq, 6)
  assert.equal(l.history[19].seq, 25)
  assert.equal(l.sources.llm, 25)
})

test('listening / idle-timeout / tts-start→tts-end 流程覆盖全部相位', () => {
  const { d, clock } = makeDirector({ settleToIdleMs: 100000 })
  let r = d.handleEvent({ type: 'listening', sid: 'l1' })
  assert.equal(r.previousPhase, 'idle')
  assert.equal(r.phase, 'listening')
  assert.equal(r.changed, true)
  assert.deepEqual(r.actions, [])
  assert.equal(r.ledger.turn, 1)
  r = pre(d, 'l1') // 同一 turn 进入 thinking（step 1）
  assert.equal(r.previousPhase, 'listening')
  assert.equal(r.phase, 'thinking')
  assert.equal(r.ledger.turn, 1)
  assert.equal(r.ledger.step, 1)
  assert.equal(r.actions[0].semantic, 'think')
  r = d.handleEvent({ type: 'idle-timeout', sid: 'l1' })
  assert.equal(r.phase, 'thinking', '活动 turn 不被 idle-timeout 打断')

  const b = makeDirector()
  r = b.d.handleEvent({ type: 'listening', sid: 'l2' })
  assert.equal(r.phase, 'listening')
  r = b.d.handleEvent({ type: 'idle-timeout', sid: 'l2' })
  assert.equal(r.previousPhase, 'listening')
  assert.equal(r.phase, 'idle')
  assert.equal(r.changed, true)

  // TTS 流程：thinking → tts-start(speaking) → tts-end(settle, runtime 兜底 neutral) → turn-stopping 不重复 → idle
  const c = makeDirector()
  pre(c.d, 'tts', 1, 1)
  c.clock.advance(100)
  r = c.d.handleEvent({ type: 'tts-start', sid: 'tts', turn: 1, step: 1 })
  assert.equal(r.previousPhase, 'thinking')
  assert.equal(r.phase, 'speaking')
  assert.equal(r.changed, true)
  assert.deepEqual(r.actions, [])
  c.clock.advance(100)
  r = c.d.handleEvent({ type: 'tts-end', sid: 'tts', turn: 1, step: 1 })
  assert.equal(r.previousPhase, 'speaking')
  assert.equal(r.phase, 'settle')
  assert.equal(r.actions.length, 1)
  assert.equal(r.actions[0].semantic, 'neutral')
  assert.equal(r.actions[0].source, 'runtime')
  c.clock.advance(100)
  r = c.d.handleEvent({ type: 'turn-stopping', sid: 'tts', turn: 1, step: 1, visibleText: '太棒了！' })
  assert.equal(r.phase, 'settle')
  assert.deepEqual(r.actions, [], 'tts-end 已兜底后 turn-stopping 不再重复')
  assert.equal(c.d.getState('tts').sources.runtime, 1)
  c.clock.advance(100)
  r = c.d.handleEvent({ type: 'settle-timeout', sid: 'tts', turn: 1, step: 1 })
  assert.equal(r.phase, 'idle')
  assert.equal(c.d.getState('tts').phase, 'idle')
  assert.equal(c.d.getState('tts').turn, 1)
})
