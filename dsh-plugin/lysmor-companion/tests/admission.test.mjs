/** M1-2 admission 回归（设计 §3.4/§5.3/§4.7、interjection §4.3.4/§4.10.1–§4.10.2）。
 *
 * 四件事：① 六路由 → 宿主动作（含 L2 的硬前提 toolRunning===false 与降级、未知路由可观测）；
 * ② 五态 + failed/none（steer→followup、cancel 失败不许伪装成功、绝不调用没声明的方法）；
 * ③ 竞态：X1 expired（轮号只认调用方算好的那份）、H-3 无感重投一次、X2 stop 后补唤醒（per-stop 只一次）、
 *    X3/X9 去重 TTL；
 * ④ 宿主契约形状：cancel 必须 (cause, options) **两参**、keepInbox 在第二参；
 *    steer/followup/inject 必须收到 { id, role:'user', content:[{type:'text',text}], source:{kind} }，
 *    且消息 id 每次唯一、绝不复用 utteranceId（B-1/B-2；B-3：source 是宿主 MessageBase 的必填字段，
 *    agent.ts:447 对每条 decision message 无条件读 message.source.kind，缺了真机必 TypeError）。
 *
 * 假 agent 按宿主真实形状校验（违反就记 violations 并抛错）：它是**契约探针**，
 * 不是「接受任何东西」的万能对象 —— 否则测试只能证明模块自洽，证明不了宿主接受。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const admission = await load('turn/admission.js')
const {
  decideAction, createAdmission, makeUserMessage,
  ROUTES, ACTIONS, STATES, RESULTS, ACTION_RESULT,
  REWAKE_MESSAGE, DEFAULT_TTL_MS, DEFAULT_RETRY_DELAY_MS,
} = admission

/** 假 agent：记录调用（含全部实参），并按宿主 inbox 的元素契约校验。
 *  - steer/followup/inject：必须是对象、id 是非空字符串、role==='user'、content 是 [{type,text}]、
 *    source 是 { kind: <非空字符串> } —— 整条形状就是宿主 MessageBase 的全部必填字段，缺一个就抛；
 *    同 id 二次入队像宿主一样抛 `message "<id>" is already pending`；
 *  - cancel：必须是 (cause, options) 两参，且 options.keepInbox === true —— 少一个就说明调用方
 *    会触发宿主的 inbox.clear()（B-1），这里直接抛错，不许静默通过。
 *  注入的 handler 先于入队执行：抛错表示「这条没进去」，后续用同一 id 改投仍然合法。
 */
function makeAgent(handlers) {
  const h = handlers && typeof handlers === 'object' ? handlers : {}
  const calls = []
  const violations = []
  const pending = new Set()

  function shape(method, arg) {
    const bad = []
    if (typeof arg !== 'object' || arg === null) bad.push('必须是对象而不是 ' + typeof arg)
    else {
      if (typeof arg.id !== 'string' || !arg.id) bad.push('id 必须是非空字符串')
      if (arg.role !== 'user') bad.push("role 必须是 'user'")
      if (!Array.isArray(arg.content) || arg.content.length === 0) bad.push('content 必须是非空数组')
      else if (arg.content.some((c) => !c || c.type !== 'text' || typeof c.text !== 'string')) {
        bad.push('content 元素必须是 { type:' + "'text'" + ', text }')
      }
      if (!arg.source || typeof arg.source !== 'object') bad.push('source 必须是对象（宿主 MessageBase 必填）')
      else if (typeof arg.source.kind !== 'string' || !arg.source.kind) {
        bad.push('source.kind 必须是非空字符串（agent.ts:447 无条件读 message.source.kind）')
      }
    }
    if (bad.length) {
      violations.push(method + ' 实参不合宿主契约：' + bad.join('；'))
      throw new Error('宿主契约(' + method + ')：' + bad.join('；'))
    }
  }

  function queue(method, arg) {
    calls.push({ method, args: [arg] })
    shape(method, arg)
    if (pending.has(arg.id)) {
      violations.push(method + ' 复用了已入队的消息 id ' + arg.id)
      throw new Error('message "' + arg.id + '" is already pending')
    }
    if (h[method]) h[method](arg)
    pending.add(arg.id)
  }

  const agent = {
    calls,
    violations,
    pending,
    steer(arg) { queue('steer', arg) },
    followup(arg) { queue('followup', arg) },
    inject(arg) { queue('inject', arg) },
    cancel(cause, options) {
      calls.push({ method: 'cancel', args: [cause, options] })
      if (arguments.length < 2) {
        violations.push('cancel 只传了 ' + arguments.length + ' 个参数（keepInbox 在第二参）')
        throw new Error('cancel 需要 (cause, options) 两个参数')
      }
      if (!options || options.keepInbox !== true) {
        violations.push('cancel 的第二参缺 keepInbox:true → 宿主会清空收件箱')
        throw new Error('cancel 少了 keepInbox')
      }
      if (h.cancel) h.cancel(cause, options)
    },
  }
  if (typeof h.currentTurn === 'function') agent.currentTurn = h.currentTurn
  return agent
}

const seq = (agent) => agent.calls.map((c) => c.method)
const argOf = (agent, i) => agent.calls[i].args[0]

/** 注入假时钟 + 假 id 生成器；schedule 默认「只记录，不执行」（要重投的用例自己给同步/延时实现）。 */
function setup(handlers, options) {
  const agent = makeAgent(handlers)
  const clock = { t: 1000 }
  const counter = { n: 0 }
  const runs = []
  const base = {
    agent,
    now: () => clock.t,
    newId: () => 'm-' + (counter.n += 1),
    schedule: (fn, ms) => { runs.push({ fn, ms }) },
  }
  const adm = createAdmission(Object.assign(base, options || {}))
  return { agent, clock, runs, counter, adm }
}

// ── ① 路由 → 动作（§5.3 表） ────────────────────────────────────────────────

test('decideAction：六路由 → 动作映射（backchannel none / stop cancel L3 / work steer L1 / note inject / talk talk / newtask followup）', () => {
  const TABLE = [
    ['backchannel', undefined, { action: 'none', why: '确认词' }],
    ['work', 'L1', { action: 'steer', level: 'L1', why: '约束当前任务' }],
    ['stop', undefined, { action: 'cancel', level: 'L3', why: '明确叫停' }],
    ['note', undefined, { action: 'inject', why: '偏好自述' }],
    ['talk', undefined, { action: 'talk', why: '与工作无关' }],
    ['newtask', undefined, { action: 'followup', why: '新任务排队' }],
  ]
  assert.deepEqual(TABLE.map((row) => row[0]), ROUTES, '六路由必须全覆盖、顺序同 §5.3')
  for (const [route, level, want] of TABLE) {
    const got = decideAction({ route, level, turnBefore: 2, expectedTurn: 3 })
    assert.deepEqual(got, want, route)
    assert.ok(ACTIONS.includes(got.action), route + ' 的动作必须是声明过的: ' + got.action)
  }
})

test('decideAction：work L2 只在 toolRunning === false 时升档，true/undefined/null/0 一律降 L1', () => {
  assert.deepEqual(decideAction({ route: 'work', level: 'L2', toolRunning: false }),
    { action: 'cancelThenFollowup', level: 'L2', why: '流式且无工具' })
  for (const toolRunning of [true, undefined, null, 0, 'false']) {
    assert.deepEqual(decideAction({ route: 'work', level: 'L2', toolRunning }),
      { action: 'steer', level: 'L1', why: '有工具在跑', downgrade: 'L2→L1' }, String(toolRunning))
  }
})

test('decideAction：stop 强制 L3（不信入参 level）；work 的缺省/L3/脏 level 一律 L1', () => {
  assert.equal(decideAction({ route: 'stop', level: 'L1' }).level, 'L3')
  assert.equal(decideAction({ route: 'stop', level: 'L2', toolRunning: false }).action, 'cancel')
  assert.equal(decideAction({ route: 'work' }).level, 'L1')
  assert.equal(decideAction({ route: 'work', level: 'L3' }).level, 'L1')
  assert.equal(decideAction({ route: 'work', level: 'L2', toolRunning: true }).level, 'L1')
})

test('decideAction：未知/缺失路由按 work 兜底并**可观测**（why 未知路由 + unknownRoute），纯函数不改入参', () => {
  const frozen = Object.freeze({ route: 'nonsense', level: 'L2' })
  assert.deepEqual(decideAction(frozen), { action: 'steer', level: 'L1', why: '未知路由', unknownRoute: true })
  assert.deepEqual(frozen, { route: 'nonsense', level: 'L2' }, '不许改入参')
  assert.deepEqual(decideAction({}), { action: 'steer', level: 'L1', why: '未知路由', unknownRoute: true })
  assert.equal(decideAction(null).action, 'steer', '缺参不许抛')
  assert.equal(decideAction({ route: 'work', level: 'L1' }).unknownRoute, undefined, '已知路由不许带兜底标记')
})

// ── ② 宿主契约形状（B-1 / B-2） ────────────────────────────────────────────

test('宿主契约 B-1：cancel 是 (cause, options) 两参，keepInbox:true 在**第二参**（单参会清空收件箱）', () => {
  const stop = setup()
  const r = stop.adm.admit({ utteranceId: 'u-c1', route: 'stop', text: '停' })
  assert.equal(r.result, 'started')
  assert.deepEqual(stop.agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }])
  assert.equal(stop.agent.calls[0].args.length, 2, '必须是两个实参')
  assert.deepEqual(stop.agent.violations, [], '宿主契约零违规')

  const l2 = setup()
  const r2 = l2.adm.admit({ utteranceId: 'u-c2', route: 'work', level: 'L2', text: '改成 B', toolRunning: false })
  assert.equal(r2.result, 'started')
  assert.deepEqual(seq(l2.agent), ['cancel', 'followup'])
  assert.deepEqual(l2.agent.calls[0].args, [{ kind: 'user' }, { keepInbox: true }], 'L2 的 cancel 同样两参')
  assert.deepEqual(l2.agent.violations, [])
})

test('宿主契约 B-2：steer/followup/inject 收到 UserMessage 对象（不是字符串），id 唯一且不复用 utteranceId', () => {
  const cases = [
    { route: 'work', level: 'L1', text: '把 A 换成 B', method: 'steer' },
    { route: 'newtask', text: '帮我把 README 翻译一下', method: 'followup' },
    { route: 'note', text: '我对花生过敏', method: 'inject' },
  ]
  // 一个实例连投三条：形状逐条检查，id 在同一实例内必须互不相同（宿主对重复 id 抛 already pending）
  const s = setup()
  const seen = new Set()
  for (const c of cases) {
    const r = s.adm.admit({ utteranceId: 'u-' + c.method, route: c.route, level: c.level, text: c.text })
    assert.equal(r.result, c.method === 'followup' ? 'queued' : 'steered', c.route)
    const msg = s.agent.calls[s.agent.calls.length - 1].args[0]
    assert.equal(typeof msg, 'object', c.method + ' 不许收到裸字符串')
    assert.equal(msg.role, 'user')
    assert.deepEqual(msg.content, [{ type: 'text', text: c.text }])
    assert.equal(msg.source && msg.source.kind, 'plugin:dsh-lysmor-companion',
      'B-3：宿主 MessageBase 必填 source，agent.ts:447 / model-selection.ts:167 都无保护读它')
    assert.equal(typeof msg.id, 'string')
    assert.ok(msg.id.length > 0)
    assert.notEqual(msg.id, 'u-' + c.method, '消息 id 不许复用 utteranceId（它是幂等键）')
    assert.ok(!seen.has(msg.id), '不同投递必须是不同 id')
    seen.add(msg.id)
    assert.deepEqual(s.agent.violations, [], c.method)
  }
  assert.equal(s.adm.stats().admitted, 3)
  // 同一次 admit 只造一条消息：steer 抛错改投 followup 时复用同一个 id
  const fb = setup({ steer: () => { throw new Error('会话已销毁') } })
  fb.adm.admit({ utteranceId: 'u-one-id', route: 'work', text: '改成 B' })
  assert.deepEqual(seq(fb.agent), ['steer', 'followup'])
  assert.equal(argOf(fb.agent, 0).id, argOf(fb.agent, 1).id, '同一次 admit 只用一个 id')
  assert.deepEqual(fb.agent.violations, [])
  // makeUserMessage 是导出的构造函数，形状与模块内一致
  assert.deepEqual(makeUserMessage('你好', 'fixed-id'), {
    id: 'fixed-id', role: 'user', content: [{ type: 'text', text: '你好' }],
    source: { kind: 'plugin:dsh-lysmor-companion' },
  })
  // 每次调用都是新的 source 对象（共享一个可变对象会让一个消费方的写入污染全部消息）
  const m1 = makeUserMessage('a', 'id-1')
  const m2 = makeUserMessage('b', 'id-2')
  assert.notEqual(m1.source, m2.source)
})

// ── ③ 五态 + 失败回退 ─────────────────────────────────────────────────────

test('五态·steered：work L1 → 只调一次 steer，回执带 utterance/turnBefore/level/why/at', () => {
  const { agent, adm } = setup()
  const r = adm.admit({ utteranceId: 'u-1', route: 'work', level: 'L1', text: '把 A 换成 B', turnBefore: 3, expectedTurn: 3, currentTurn: 3 })
  assert.equal(r.result, 'steered')
  assert.equal(r.utterance, 'u-1')
  assert.equal(r.turnBefore, 3)
  assert.equal(r.level, 'L1')
  assert.equal(r.why, '约束当前任务')
  assert.equal(r.at, 1000)
  assert.deepEqual(seq(agent), ['steer'])
  assert.equal(adm.stats().admitted, 1)
})

test('五态·queued：newtask → followup 排队，回执 queued（不是 steered）', () => {
  const { agent, adm } = setup()
  const r = adm.admit({ utteranceId: 'u-2', route: 'newtask', text: '帮我把 README 翻译一下' })
  assert.equal(r.result, 'queued')
  assert.deepEqual(seq(agent), ['followup'])
  assert.equal(adm.stats().admitted, 1)
})

test('五态·started：note → inject（不唤醒），记 steered（下一步可见，不是排队）', () => {
  // 这个假 agent 只有 inject：note 路径若碰了 steer/followup/cancel，会走「不可用」分支变成 failed。
  const calls = []
  const agent = { inject(m) { calls.push(m) } }
  const adm = createAdmission({ agent, now: () => 0, newId: () => 'note-1' })
  const r = adm.admit({ utteranceId: 'u-n', route: 'note', text: '我对花生过敏' })
  assert.equal(r.result, 'steered')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].content[0].text, '我对花生过敏')
})

test('work L2：无工具 → cancel + followup（started）；有工具 → 只 steer（降 L1，绝不 cancel）', () => {
  const noTool = setup()
  const r1 = noTool.adm.admit({ utteranceId: 'u-l2a', route: 'work', level: 'L2', text: '改成 B', toolRunning: false })
  assert.equal(r1.result, 'started')
  assert.equal(r1.level, 'L2')
  assert.deepEqual(seq(noTool.agent), ['cancel', 'followup'])
  assert.equal(argOf(noTool.agent, 1).content[0].text, '改成 B')
  assert.deepEqual(noTool.agent.violations, [])

  const withTool = setup()
  const r2 = withTool.adm.admit({ utteranceId: 'u-l2b', route: 'work', level: 'L2', text: '改成 B', toolRunning: true })
  assert.equal(r2.result, 'steered')
  assert.equal(r2.level, 'L1', '降级后回执必须如实写 L1')
  assert.equal(r2.downgrade, 'L2→L1')
  assert.deepEqual(seq(withTool.agent), ['steer'], '有工具在跑时 cancel 会误杀工具（§4.3.5）')
})

test('talk / backchannel：不碰宿主 → result none、delivery none、零调用、不计 admitted', () => {
  for (const route of ['talk', 'backchannel']) {
    const { agent, adm } = setup()
    const r = adm.admit({ utteranceId: 'u-' + route, route, text: '今天几号' })
    assert.equal(r.result, 'none', route)
    assert.equal(r.delivery, 'none')
    assert.equal(seq(agent).length, 0, route + ' 不许调 agent')
    assert.equal(adm.stats().admitted, 0, route)
  }
})

test('duplicate：同一 utteranceId 在 TTL 内第二次 → duplicate，且第二次不调 agent', () => {
  const { agent, clock, adm } = setup()
  assert.equal(adm.admit({ utteranceId: 'u-dup', route: 'work', text: '继续' }).result, 'steered')
  clock.t += 10
  const second = adm.admit({ utteranceId: 'u-dup', route: 'work', text: '继续' })
  assert.equal(second.result, 'duplicate')
  assert.deepEqual(seq(agent), ['steer'], '重复投递不许再执行动作')
  assert.equal(adm.stats().duplicates, 1)
  assert.equal(adm.admit({ utteranceId: 'u-dup-2', route: 'work', text: '继续' }).result, 'steered')
  assert.equal(adm.stats().admitted, 2)
})

test('去重 TTL：边界内 duplicate，过期后同 id 可再次投递（注入 now 控制）', () => {
  const { agent, clock, adm } = setup()
  adm.admit({ utteranceId: 'u-ttl', route: 'work', text: '继续' })
  clock.t = 1000 + DEFAULT_TTL_MS
  assert.equal(adm.admit({ utteranceId: 'u-ttl', route: 'work', text: '继续' }).result, 'duplicate', '恰好 TTL 仍算重复')
  clock.t += 1
  assert.equal(adm.admit({ utteranceId: 'u-ttl', route: 'work', text: '继续' }).result, 'steered', '过期后可以重投')
  assert.deepEqual(seq(agent), ['steer', 'steer'])
  assert.equal(adm.stats().duplicates, 1)
})

test('steer 抛错 → followup 兜底 queued + fallback 计数（§4.3.4）', () => {
  const { agent, adm } = setup({ steer: () => { throw new Error('会话已销毁') } })
  const r = adm.admit({ utteranceId: 'u-fb', route: 'work', text: '改成 B' })
  assert.equal(r.result, 'queued')
  assert.equal(r.fallback, 'steer→followup')
  assert.deepEqual(seq(agent), ['steer', 'followup'])
  assert.equal(adm.stats().fallbacks, 1)
  assert.equal(adm.stats().admitted, 1)
})

test('steer 与 followup 都抛错 → failed（绝不写成 steered），admitted 不增', () => {
  const { agent, adm } = setup({
    steer: () => { throw new Error('steer 挂了') },
    followup: () => { throw new Error('followup 也挂了') },
  })
  const r = adm.admit({ utteranceId: 'u-both', route: 'work', text: '改成 B' })
  assert.equal(r.result, 'failed')
  assert.equal(r.delivery, 'failed')
  assert.equal(r.stage, 'followup')
  assert.equal(r.error.message, 'followup 也挂了')
  assert.equal(r.steerError.message, 'steer 挂了')
  assert.deepEqual(seq(agent), ['steer', 'followup'])
  assert.equal(adm.stats().admitted, 0)
  assert.equal(adm.stats().fallbacks, 1)
})

test('已入队但唤醒抛错：followup 撞 already pending → 改报 queued（不是 failed），且不重复入队', () => {
  // 复刻宿主语义（agent.ts:168-175 / 232-256）：send 先 splice 入队再同步 wakeDriver，
  // wakeDriver 抛错时消息其实已经在 next-step 队列里。此时再投同一 msg 会撞
  // `message "<id>" is already pending`；若照旧报 failed，UI 会让用户重说一遍 → 双投。
  const calls = []
  const pending = new Set()
  const agent = {
    calls,
    steer(msg) {
      calls.push({ method: 'steer', msg })
      pending.add(msg.id) // 先入队
      throw new Error('wakeDriver 同步抛错') // 后唤醒失败
    },
    followup(msg) {
      calls.push({ method: 'followup', msg })
      if (pending.has(msg.id)) throw new Error('message "' + msg.id + '" is already pending')
      pending.add(msg.id)
    },
  }
  const adm = createAdmission({ agent, now: () => 0, newId: () => 'q-1' })
  const r = adm.admit({ utteranceId: 'u-qp', route: 'work', text: '改成 B' })
  assert.equal(r.result, 'queued', '消息已在队列里，必须如实报 queued（不许报 failed）')
  assert.equal(r.delivery, undefined, 'queued 是五态之一，不带 delivery')
  assert.equal(r.fallback, 'steer→followup')
  assert.equal(r.queued, true)
  assert.equal(r.error, undefined, '这不是失败，不带 error')
  assert.equal(r.steerError.message, 'wakeDriver 同步抛错', '原始错误保留供观测')
  assert.deepEqual(seq(agent), ['steer', 'followup'])
  assert.equal(calls[0].msg.id, calls[1].msg.id, '回退复用同一个 msg，不新造 id（否则会把同一句入队两次）')
  assert.equal(pending.size, 1, '宿主队列里只有 1 条')
  const st = adm.stats()
  assert.equal(st.alreadyPending, 1)
  assert.equal(st.admitted, 1, '已入队算投递成功')
  assert.equal(st.fallbacks, 1)
  assert.equal(st.duplicates, 0)
  // 用户重说同一句（同 utteranceId）：幂等键已记，不许再投
  assert.equal(adm.admit({ utteranceId: 'u-qp', route: 'work', text: '改成 B' }).result, 'duplicate')
  assert.equal(pending.size, 1, '绝不双投')
})

test('already pending 点名的是别的 id → 不算已排队，照旧 failed；报文没 id 时按语义放行', () => {
  const other = {
    steer() { throw new Error('会话已销毁') },
    followup() { throw new Error('message "someone-else" is already pending') },
  }
  const a = createAdmission({ agent: other, now: () => 0, newId: () => 'mine-1' })
  const r = a.admit({ utteranceId: 'u-other', route: 'work', text: '改成 B' })
  assert.equal(r.result, 'failed', '排队的是别的消息，我们这条并没有进队')
  assert.equal(r.delivery, 'failed')
  assert.equal(r.error.message, 'message "someone-else" is already pending')
  assert.equal(a.stats().alreadyPending, 0)
  assert.equal(a.stats().admitted, 0)

  const bare = {
    steer() { throw new Error('会话已销毁') },
    followup() { throw new Error('message is already pending') },
  }
  const b = createAdmission({ agent: bare, now: () => 0, newId: () => 'mine-2' })
  assert.equal(b.admit({ utteranceId: 'u-bare', route: 'work', text: '改成 B' }).result, 'queued',
    '报文不带 id 时按 already pending 语义放行')
  assert.equal(b.stats().alreadyPending, 1)
})

test('cancel 抛错 → failed 且没有把结果写成 steered/started（stop 与 L2 两条路径）', () => {
  const stop = setup({ cancel: () => { throw new Error('没停下来') } })
  const r1 = stop.adm.admit({ utteranceId: 'u-c1', route: 'stop', text: '停' })
  assert.equal(r1.result, 'failed')
  assert.equal(r1.error.message, '没停下来')
  assert.deepEqual(seq(stop.agent), ['cancel'])
  assert.equal(stop.adm.stats().admitted, 0)
  // 参数形状正确但操作失败：不算契约违规
  assert.deepEqual(stop.agent.violations, [])

  const l2 = setup({ cancel: () => { throw new Error('没停下来') } })
  const r2 = l2.adm.admit({ utteranceId: 'u-c2', route: 'work', level: 'L2', text: '改成 B', toolRunning: false })
  assert.equal(r2.result, 'failed')
  assert.equal(r2.stage, 'cancel')
  assert.deepEqual(seq(l2.agent), ['cancel'], 'cancel 失败就不要再 followup（本轮还在）')
})

test('L2 的 cancel 成功但 followup 失败 → failed 且标 canceled:true（本轮已停，续跑没排上）', () => {
  const { adm } = setup({ followup: () => { throw new Error('排队失败') } })
  const r = adm.admit({ utteranceId: 'u-c3', route: 'work', level: 'L2', text: '改成 B', toolRunning: false })
  assert.equal(r.result, 'failed')
  assert.equal(r.canceled, true)
  assert.equal(r.stage, 'followup')
})

test('绝不调用没声明的 agent 方法：talk/backchannel 零调用；note 只碰 inject；降级的 work 不碰 cancel', () => {
  const empty = {}
  const adm0 = createAdmission({ agent: empty, now: () => 0, newId: () => 'x-1' })
  assert.equal(adm0.admit({ utteranceId: 'u-n1', route: 'talk', text: '你好呀' }).result, 'none')
  assert.equal(adm0.admit({ utteranceId: 'u-n2', route: 'backchannel', text: '嗯' }).result, 'none')

  const onlyInject = { calls: [], inject(m) { this.calls.push(m) } }
  const adm1 = createAdmission({ agent: onlyInject, now: () => 0, newId: () => 'x-2' })
  assert.equal(adm1.admit({ utteranceId: 'u-n3', route: 'note', text: '记住我喜欢短的' }).result, 'steered')
  assert.equal(onlyInject.calls.length, 1)

  const tracker = makeAgent()
  const adm2 = createAdmission({ agent: tracker, now: () => 0, newId: () => 'x-3' })
  adm2.admit({ utteranceId: 'u-n4', route: 'work', level: 'L2', text: '改成 B', toolRunning: true })
  assert.deepEqual(seq(tracker), ['steer'], '降级后的 L2 不许碰 cancel')
  assert.deepEqual(tracker.violations, [])
})

// ── ④ 竞态：expired / 重投 / 补唤醒 ────────────────────────────────────────

test('X1 expired：expectedTurn ≠ 当前轮 → expired、不调 agent、不消耗幂等键（重投能成功）', () => {
  const { agent, adm } = setup()
  const r = adm.admit({ utteranceId: 'u-x1', route: 'work', text: '改成 B', turnBefore: 6, expectedTurn: 6, currentTurn: 7 })
  assert.equal(r.result, 'expired')
  assert.equal(r.expectedTurn, 6)
  assert.equal(r.turn, 7)
  assert.equal(seq(agent).length, 0, '过期不许投递')
  assert.equal(adm.stats().expired, 1)
  const retry = adm.admit({ utteranceId: 'u-x1', route: 'work', text: '改成 B', expectedTurn: 7, currentTurn: 7 })
  assert.equal(retry.result, 'steered', 'expired 不消费幂等键，同 id 必须还能投进去')
  assert.deepEqual(seq(agent), ['steer'])
})

test('X1 expired 不误报：轮号一致 → 正常投递；只给 expectedTurn 不给轮号 → 保守投递并计 expiredUnavailable', () => {
  const same = setup()
  assert.equal(same.adm.admit({ utteranceId: 'u-e1', route: 'work', text: '继续', expectedTurn: 7, currentTurn: 7 }).result, 'steered')
  assert.equal(same.adm.stats().expiredUnavailable, 0)

  const blind = setup()
  assert.equal(blind.adm.admit({ utteranceId: 'u-e2', route: 'work', text: '继续', expectedTurn: 6 }).result, 'steered',
    '读不到当前轮不许猜过期（保守投递）')
  assert.equal(blind.adm.stats().expiredUnavailable, 1, 'X1 失效必须可观测')

  const fn = setup()
  let turn = 2
  assert.equal(fn.adm.admit({ utteranceId: 'u-e3', route: 'work', text: '继续', expectedTurn: 2, currentTurn: () => turn }).result, 'steered')
  turn = 3
  assert.equal(fn.adm.admit({ utteranceId: 'u-e4', route: 'work', text: '继续', expectedTurn: 2, currentTurn: () => turn }).result, 'expired')
})

test('H-1：宿主 agent.currentTurn 只做观测、不参与判定；它抛错也不许把 admit 带崩（M-1）', () => {
  // agent.currentTurn 恒为 9，但判定只认 params.currentTurn=7 → 必须正常投递，不误判 expired
  const probeOnly = setup({ currentTurn: () => 9 })
  const a = probeOnly.adm.admit({ utteranceId: 'u-h1a', route: 'work', text: '继续', expectedTurn: 7, currentTurn: 7 })
  assert.equal(a.result, 'steered', '宿主当前轮不是判定依据')

  // agent.currentTurn 抛错：expired 分支里读它做观测，必须被 catch 成「读不到」
  const boom = setup({ currentTurn: () => { throw new Error('句柄失效') } })
  const b = boom.adm.admit({ utteranceId: 'u-h1b', route: 'work', text: '继续', expectedTurn: 3, currentTurn: 4 })
  assert.equal(b.result, 'expired')
  assert.equal(b.agentTurn, undefined, '读不到就不写这个字段')
  assert.equal(b.turn, 4)

  // 完全没有 currentTurn 方法时更不能崩
  const plain = setup()
  assert.doesNotThrow(() => plain.adm.admit({ utteranceId: 'u-h1c', route: 'work', text: '继续', expectedTurn: 1 }))
})

test('H-3 无感重投（成功）：expired 后 retryDelayMs 再判一次，轮已翻过去 → 投一次并记 retried', () => {
  let turn = 4
  const runs = []
  const s = setup({}, { schedule: (fn, ms) => { turn = 5; runs.push(ms); fn() } })
  const r = s.adm.admit({ utteranceId: 'u-r1', route: 'work', text: '改成 B', expectedTurn: 3, currentTurn: () => turn })
  assert.equal(r.result, 'steered', '重投成功，用户无感')
  assert.equal(r.retried, true)
  assert.equal(r.retries, 1)
  assert.equal(runs.length, 1, '只排期一次')
  assert.equal(runs[0], DEFAULT_RETRY_DELAY_MS)
  assert.deepEqual(seq(s.agent), ['steer'], '只投一次')
  assert.deepEqual(s.agent.violations, [])
  assert.deepEqual(s.agent.calls.length, 1)
  const st = s.adm.stats()
  assert.equal(st.expired, 1)
  assert.equal(st.expiredRetries, 1)
  assert.equal(st.admitted, 1)
})

test('H-3 无感重投（失败）：到点轮号仍没动 → 再报一次 expired 且不再排期（绝不无限重试）', () => {
  const runs = []
  const s = setup({}, { schedule: (fn) => { runs.push(fn); fn() } })
  const r = s.adm.admit({ utteranceId: 'u-r2', route: 'work', text: '改成 B', expectedTurn: 3, currentTurn: 4 })
  assert.equal(r.result, 'expired', '轮号没动就不要再假装投进去了')
  assert.equal(r.retries, 1)
  assert.equal(r.retried, true)
  assert.equal(r.turn, 4)
  assert.equal(runs.length, 1, '第二次 expired 后不许再排期')
  assert.deepEqual(seq(s.agent), [])
  assert.equal(s.adm.stats().expired, 2, '两次 expired 回执')
  assert.equal(s.adm.stats().expiredRetries, 1)
  assert.equal(s.adm.stats().admitted, 0)
})

test('H-3：retryExpiredOnce:false 时不排期；异步 schedule 下首个回执就是 expired（重投只体现在 stats）', () => {
  const off = setup({}, { retryExpiredOnce: false })
  const r = off.adm.admit({ utteranceId: 'u-r3', route: 'work', text: '改成 B', expectedTurn: 3, currentTurn: 4 })
  assert.equal(r.result, 'expired')
  assert.equal(r.retries, 0)
  assert.equal(off.runs.length, 0, '关掉重投就不许排期')
  assert.equal(off.adm.stats().expiredRetries, 0)

  const deferred = setup()
  const r2 = deferred.adm.admit({ utteranceId: 'u-r4', route: 'work', text: '改成 B', expectedTurn: 3, currentTurn: 4 })
  assert.equal(r2.result, 'expired')
  assert.equal(deferred.runs.length, 1, '默认排期一次')
  assert.equal(deferred.runs[0].ms, DEFAULT_RETRY_DELAY_MS)
  deferred.runs[0].fn()
  assert.equal(deferred.adm.stats().expired, 2)
  assert.equal(deferred.adm.stats().expiredRetries, 1)
  assert.deepEqual(seq(deferred.agent), [])
})

// ── ⑤ stop 后补唤醒（X2 / M-2） ────────────────────────────────────────────

test('afterStop：inbox.nextStep/nextTurn 非空 → 补一次 followup（UserMessage + 独立 id），返回 pending 明细', () => {
  const step = setup()
  const r1 = step.adm.afterStop({ session: 's', turn: 1, inbox: { nextStep: 1, nextTurn: 0 } })
  assert.deepEqual(r1, { rewoke: true, pending: { nextStep: 1, nextTurn: 0 } })
  assert.deepEqual(seq(step.agent), ['followup'], '只补一次，不许连发')
  assert.equal(argOf(step.agent, 0).content[0].text, REWAKE_MESSAGE)
  assert.equal(typeof argOf(step.agent, 0).id, 'string')
  assert.deepEqual(step.agent.violations, [])
  assert.equal(step.adm.stats().rewokes, 1)

  const turn = setup()
  const r2 = turn.adm.afterStop({ turn: 2, inbox: { nextTurn: 2 } })
  assert.deepEqual(r2, { rewoke: true, pending: { nextStep: 0, nextTurn: 2 } })
  assert.deepEqual(seq(turn.agent), ['followup'])
})

test('afterStop：宿主真实 inbox 形状（nextStep/nextTurn 是 readonly UserMessage[]）→ 也必须补一次 followup', () => {
  const a = setup()
  const r1 = a.adm.afterStop({ session: 's', turn: 1, inbox: { nextStep: [{ id: 'm1', role: 'user' }], nextTurn: [] } })
  assert.deepEqual(r1, { rewoke: true, pending: { nextStep: 1, nextTurn: 0 } })
  assert.deepEqual(seq(a.agent), ['followup'], '数组形状的滞留指令必须触发补唤醒')
  assert.deepEqual(a.agent.violations, [])
  const b = setup()
  const r2 = b.adm.afterStop({ session: 's', turn: 1, inbox: { nextStep: [], nextTurn: [] } })
  assert.deepEqual(r2, { rewoke: false }, '空数组等于空收件箱，不得调用 followup')
  assert.deepEqual(seq(b.agent), [])
})

test('afterStop：收件箱空 → 不调用 followup，返回 {rewoke:false}（也不落闩）', () => {
  const empty = setup()
  for (const inbox of [{ nextStep: 0, nextTurn: 0 }, {}, undefined, { nextStep: -1 }]) {
    assert.deepEqual(empty.adm.afterStop({ inbox }), { rewoke: false }, JSON.stringify(inbox))
  }
  assert.deepEqual(seq(empty.agent), [], '空收件箱不许唤醒')
  assert.equal(empty.adm.stats().rewokes, 0)
})

test('M-2 per-stop 幂等：同一 turn 只唤醒一次；不同 turn 各唤醒一次且消息 id 不同', () => {
  const { agent, adm } = setup()
  assert.equal(adm.afterStop({ session: 's1', turn: 7, inbox: { nextStep: 1 } }).rewoke, true)
  const again = adm.afterStop({ session: 's1', turn: 7, inbox: { nextStep: 1 } })
  assert.equal(again.rewoke, false)
  assert.equal(again.skipped, 'duplicate-stop')
  assert.deepEqual(again.pending, { nextStep: 1, nextTurn: 0 }, '滞留量仍如实返回')
  assert.deepEqual(seq(agent), ['followup'], '同一个 stop 不许唤醒两次（M-2）')

  assert.equal(adm.afterStop({ session: 's1', turn: 8, inbox: { nextTurn: 2 } }).rewoke, true)
  assert.deepEqual(seq(agent), ['followup', 'followup'])
  assert.notEqual(argOf(agent, 0).id, argOf(agent, 1).id, '两次唤醒必须是不同 id（同 id 会 already pending）')
  assert.equal(adm.stats().rewokes, 2)
})

test('M-2：turn 缺省时退化为进程内只一次（重复 afterStop 不再唤醒）', () => {
  const { agent, adm } = setup()
  assert.equal(adm.afterStop({ inbox: { nextStep: 1 } }).rewoke, true)
  const again = adm.afterStop({ inbox: { nextStep: 1 } })
  assert.equal(again.rewoke, false)
  assert.equal(again.skipped, 'duplicate-stop')
  assert.deepEqual(seq(agent), ['followup'])
})

test('afterStop：followup 抛错 → rewoke:false（不谎称已唤醒），且不落闩（下次还能补）', () => {
  let fail = true
  const { adm } = setup({ followup: () => { if (fail) throw new Error('宿主不可用') } })
  const bad = adm.afterStop({ session: 's', turn: 3, inbox: { nextStep: 2 } })
  assert.equal(bad.rewoke, false)
  assert.deepEqual(bad.pending, { nextStep: 2, nextTurn: 0 })
  assert.equal(bad.error.message, '宿主不可用')
  assert.equal(adm.stats().rewokes, 0)
  fail = false
  assert.equal(adm.afterStop({ session: 's', turn: 3, inbox: { nextStep: 2 } }).rewoke, true, '上次没成功，这次必须还能补')
  assert.equal(adm.stats().rewokes, 1)
})

// ── ⑥ 结果取值 / 计数 / 纯度 ───────────────────────────────────────────────

test('结果取值：五态 + failed + none 共 7 个（RESULTS）；delivery 只在 failed/none 出现（H-2）', () => {
  assert.deepEqual(STATES, ['steered', 'queued', 'started', 'duplicate', 'expired'])
  assert.deepEqual(RESULTS, ['steered', 'queued', 'started', 'duplicate', 'expired', 'failed', 'none'])
  const a = setup()
  const none = a.adm.admit({ utteranceId: 'u-rn', route: 'talk', text: '你好呀' })
  assert.equal(none.result, 'none')
  assert.equal(none.delivery, 'none')
  const ok = a.adm.admit({ utteranceId: 'u-rs', route: 'work', text: '继续' })
  assert.equal(ok.delivery, undefined)
  const bad = setup({ followup: () => { throw new Error('x') } })
  const failed = bad.adm.admit({ utteranceId: 'u-rf', route: 'newtask', text: '翻译' })
  assert.equal(failed.result, 'failed')
  assert.equal(failed.delivery, 'failed')
  for (const r of [ok, none, failed]) assert.ok(RESULTS.includes(r.result), r.result)
})

test('stats：9 个计数、返回副本、admitted 只数成功投递；未知路由可观测（M-3）', () => {
  const { adm } = setup()
  adm.admit({ utteranceId: 'u-st1', route: 'work', text: '继续' })
  adm.admit({ utteranceId: 'u-st1', route: 'work', text: '继续' })
  const s = adm.stats()
  assert.deepEqual(s, {
    admitted: 1, duplicates: 1, expired: 0, fallbacks: 0, rewokes: 0,
    expiredRetries: 0, expiredUnavailable: 0, unknownRoutes: 0, alreadyPending: 0,
  })
  s.admitted = 999
  assert.equal(adm.stats().admitted, 1, 'stats 必须是副本')

  const u = adm.admit({ utteranceId: 'u-st2', route: 'mystery', text: '继续' })
  assert.equal(u.result, 'steered', '未知路由仍要投递（宁可污染上下文，不可漏指令）')
  assert.equal(u.why, '未知路由')
  assert.equal(u.fallback, 'unknown-route')
  assert.equal(adm.stats().unknownRoutes, 1)
})

test('utteranceId 必填（缺失/非字符串抛 TypeError）、不改入参、at 来自注入 now', () => {
  const { adm } = setup()
  for (const bad of [{}, { utteranceId: '' }, { utteranceId: 42 }, null]) {
    assert.throws(() => adm.admit(bad), TypeError)
  }
  const params = Object.freeze({ utteranceId: 'u-pure', route: 'work', level: 'L1', text: '继续' })
  assert.equal(adm.admit(params).at, 1000)
  assert.deepEqual(params, { utteranceId: 'u-pure', route: 'work', level: 'L1', text: '继续' })
})

test('ACTION_RESULT：每个动作都映射到 RESULTS 内的值（none/talk 显式 none，不冒充 steered）', () => {
  for (const action of ACTIONS) {
    assert.ok(action in ACTION_RESULT, action + ' 缺映射')
    assert.ok(RESULTS.includes(ACTION_RESULT[action]), action + ' → ' + ACTION_RESULT[action])
  }
  assert.equal(ACTION_RESULT.cancel, 'started', '五态里没有 stopped；由 route=stop 决定 UI 文案')
  assert.equal(ACTION_RESULT.inject, 'steered')
  assert.equal(ACTION_RESULT.followup, 'queued')
  assert.equal(ACTION_RESULT.cancelThenFollowup, 'started')
})

test('五态全部可达：steered/queued/started/duplicate/expired（回执形状符合 §3.4）', () => {
  const reached = new Set()
  const a = setup()
  reached.add(a.adm.admit({ utteranceId: 'u-s', route: 'work', text: '继续' }).result)
  reached.add(a.adm.admit({ utteranceId: 'u-q', route: 'newtask', text: '翻译 README' }).result)
  reached.add(a.adm.admit({ utteranceId: 'u-st', route: 'stop', text: '停' }).result)
  reached.add(a.adm.admit({ utteranceId: 'u-s', route: 'work', text: '继续' }).result)
  reached.add(a.adm.admit({ utteranceId: 'u-x', route: 'work', text: '继续', expectedTurn: 1, currentTurn: 2 }).result)
  assert.deepEqual(Array.from(reached).sort(), ['duplicate', 'expired', 'queued', 'started', 'steered'])
  const r = a.adm.admit({ utteranceId: 'u-shape', route: 'work', text: '继续', turnBefore: 4, expectedTurn: 4, currentTurn: 4 })
  assert.equal(r.utterance, 'u-shape')
  assert.equal(r.route, 'work')
  assert.equal(typeof r.at, 'number')
})
