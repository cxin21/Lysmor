/** 进度投影 M2-3 回归（设计 §5.5 / §3.2 / §3.5 / §3.7 / §8 S-21..S-23）：
 * 1) progress.js 纯投影：8 类工具启发式、三阶段/中止转换、注入时钟精确断言、tick 节流、
 *    statePayload 变更去重、文案表、digest、不泄漏（arguments/result/assistant 正文/工具名/路径）、坏输入；
 * 2) 真 apply src/index.js：session/event 投影 → eventBus/SSE work/state（变更即推）与 work/end、
 *    work/progress 1s tick、GET /turn/state 轮询兜底（405/无状态默认 idle/有状态 snapshot/全部会话）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const loadSrc = (rel) => import(pathToFileURL(path.join(SRC, rel)).href)

const {
  TOOL_CATEGORIES, CATEGORY_LABELS, TOOL_CATEGORY_RULES, LABELS,
  categorizeTool, labelFor, createProgressProjector,
} = await loadSrc('turn/progress.js')

const { createEventBus, encodeSse } = await loadSrc('shared/events.js')

// 与 say-wiring 一致：在首次加载 src/index.js 前把状态目录指向临时目录，避免污染真实 ~/.dsh。
if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-progress-config-'))
}

function makeClock(start) {
  let t = Number.isFinite(start) ? start : 0
  const p = createProgressProjector({ now: () => t })
  return {
    p,
    get now() { return t },
    set(next) { t = next },
    advance(ms) { t += ms },
  }
}

// ── 1. 纯投影器单测 ────────────────────────────────────────────────────────

test('TOOL_CATEGORIES：8 类齐全；categorizeTool 覆盖 8 类并归一大小写/分隔符/驼峰/坏输入', () => {
  assert.deepEqual(Array.from(TOOL_CATEGORIES), ['fs-read', 'fs-write', 'shell', 'search', 'web', 'subagent', 'schedule', 'other'])
  assert.ok(Object.isFrozen(TOOL_CATEGORIES))
  for (const cat of TOOL_CATEGORIES) assert.ok(Array.isArray(TOOL_CATEGORY_RULES[cat]), '规则表缺类别 ' + cat)
  const cases = [
    ['read', 'fs-read'], ['Read', 'fs-read'], ['READ_FILE', 'fs-read'], ['readFile', 'fs-read'],
    ['glob', 'fs-read'], ['grep', 'fs-read'], ['cat', 'fs-read'], ['ls', 'fs-read'], ['ListDirectory', 'fs-read'],
    ['write', 'fs-write'], ['edit', 'fs-write'], ['patch', 'fs-write'], ['write-file', 'fs-write'], ['DeleteFile', 'fs-write'],
    ['bash', 'shell'], ['shell', 'shell'], ['shell_exec', 'shell'], ['exec', 'shell'], ['pwsh', 'shell'], ['run', 'shell'], ['run_command', 'shell'],
    ['search', 'search'], ['github.find', 'search'], ['query', 'search'], ['mcp__github__search_issues', 'search'],
    ['fetch', 'web'], ['web', 'web'], ['browser', 'web'], ['http', 'web'], ['web_fetch', 'web'], ['web_search', 'web'],
    ['agent', 'subagent'], ['subagent', 'subagent'], ['delegate', 'subagent'], ['spawn_agent', 'subagent'],
    ['schedule', 'schedule'], ['cron', 'schedule'], ['remind', 'schedule'], ['schedule_create', 'schedule'],
    ['unknown_tool', 'other'], ['foo', 'other'], ['', 'other'], ['   ', 'other'], ['专有工具', 'other'],
  ]
  for (const [name, want] of cases) assert.equal(categorizeTool(name), want, name + ' → ' + want)
  assert.equal(categorizeTool(null), 'other')
  assert.equal(categorizeTool(undefined), 'other')
  assert.equal(categorizeTool(123), 'other')
  assert.equal(categorizeTool({}), 'other')
  assert.equal(CATEGORY_LABELS.shell, '跑命令')
})

test('labelFor：七种阶段文案逐条 + 8 类中文 + 不含工具名/路径/参数；LABELS 可读', () => {
  assert.equal(labelFor({ phase: 'thinking', elapsedMs: 8000 }), '她在想… · 8s')
  assert.equal(labelFor({ phase: 'thinking', elapsedMs: 0 }), '她在想… · 0s')
  assert.equal(labelFor({ phase: 'thinking', elapsedMs: 1999 }), '她在想… · 1s')
  assert.equal(labelFor({ phase: 'tool', step: 2, elapsedMs: 8000, tool: { category: 'fs-read' } }), '看文件… · 第 2 步 · 8s')
  const EXPECT = {
    'fs-read': '看文件', 'fs-write': '写文件', shell: '跑命令', search: '查找',
    web: '查资料', subagent: '叫助手', schedule: '排计划', other: '忙一下',
  }
  for (const [cat, cn] of Object.entries(EXPECT)) {
    const label = labelFor({ phase: 'tool', step: 3, elapsedMs: 41000, tool: { category: cat } })
    assert.equal(label, cn + '… · 第 3 步 · 41s')
  }
  assert.equal(labelFor({ phase: 'streaming', elapsedMs: 5000 }), '她在说')
  assert.equal(labelFor({ phase: 'finalizing', elapsedMs: 5000 }), '她在整理…')
  assert.equal(labelFor({ phase: 'aborted', elapsedMs: 5000 }), '已停止')
  assert.equal(labelFor({ phase: 'idle', elapsedMs: 5000 }), '空闲')
  assert.equal(labelFor(null), '空闲')
  assert.equal(labelFor({ phase: 'weird' }), '空闲')
  assert.equal(labelFor({ phase: 'tool', step: 1, elapsedMs: 0 }), '忙一下… · 第 1 步 · 0s')
  const withName = labelFor({ phase: 'tool', step: 1, elapsedMs: 0, tool: { category: 'fs-read', name: 'read_file', path: '/secret/a.txt' } })
  assert.ok(!withName.includes('read_file') && !withName.includes('/secret'))
  assert.equal(LABELS.idle, '空闲')
  assert.equal(LABELS.streaming, '她在说')
  assert.equal(LABELS.finalizing, '她在整理…')
  assert.equal(LABELS.aborted, '已停止')
})

test('阶段转换：thinking → tool → thinking → streaming → idle（turn/start→step/start→tool/call→tool/result→assistant/message→turn/end）', () => {
  const c = makeClock(0)
  const { p } = c
  let r = p.onEvent('s1', { type: 'turn/start', data: { turn: 3 } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(p.statePayload('s1'), { phase: 'thinking', turn: 3, elapsedMs: 0 })
  let f = p.frame('s1')
  assert.equal(f.phase, 'thinking')
  assert.equal(f.turn, 3)
  assert.equal(f.step, undefined)
  assert.equal(f.lane, 'work')
  assert.equal(f.session, 's1')
  assert.equal(f.tool, undefined)

  p.onEvent('s1', { type: 'step/start', data: { turn: 3, step: 2 } })
  assert.deepEqual(p.statePayload('s1'), { phase: 'thinking', turn: 3, step: 2, elapsedMs: 0 })
  p.onEvent('s1', { type: 'tool/call', data: { turn: 3, step: 2, name: 'read_file', callId: 'c1' } })
  f = p.frame('s1')
  assert.equal(f.phase, 'tool')
  assert.equal(f.tool.category, 'fs-read')
  assert.equal(f.tool.startedAt, 0)
  assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'], 'tool 对象只能有 category/startedAt，不含 name')
  assert.equal(f.tool.name, undefined)
  assert.deepEqual(p.statePayload('s1'), { phase: 'tool', turn: 3, step: 2, category: 'fs-read', elapsedMs: 0 })

  c.set(2500)
  p.onEvent('s1', { type: 'tool/result', data: { turn: 3, step: 2, callId: 'c1' } })
  f = p.frame('s1')
  assert.equal(f.phase, 'thinking')
  assert.equal(f.tool, undefined)
  assert.equal(f.elapsedMs, 2500)
  assert.deepEqual(p.statePayload('s1'), { phase: 'thinking', turn: 3, step: 2, elapsedMs: 2500 })

  p.onEvent('s1', { type: 'assistant/message', data: { turn: 3, message: { content: [{ type: 'text', text: '正文不应被读取或投影' }] } } })
  assert.equal(p.frame('s1').phase, 'streaming')
  assert.deepEqual(p.statePayload('s1'), { phase: 'streaming', turn: 3, step: 2, elapsedMs: 2500 })
  assert.equal(p.snapshot('s1').label, '她在说')

  c.set(3000)
  p.onEvent('s1', { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  f = p.frame('s1')
  assert.equal(f.phase, 'idle')
  assert.equal(f.elapsedMs, 3000)
  assert.equal(p.snapshot('s1').label, '空闲')
  assert.deepEqual(p.statePayload('s1'), { phase: 'idle', turn: 3, step: 2, elapsedMs: 3000 })
})

test('aborted/interrupted → phase aborted；其他 reason → idle；endedAt 冻结 elapsedMs', () => {
  for (const [kind, want] of [['aborted', 'aborted'], ['interrupted', 'aborted'], ['completed', 'idle'], ['error', 'idle'], ['max-tokens', 'idle'], ['', 'idle']]) {
    const c = makeClock(1000)
    c.p.onEvent('s', { type: 'turn/start', data: { turn: 4 } })
    c.set(7000)
    c.p.onEvent('s', { type: 'tool/call', data: { turn: 4, name: 'bash' } })
    c.set(9000)
    c.p.onEvent('s', { type: 'turn/end', data: { turn: 4, reason: { kind } } })
    const f = c.p.frame('s')
    assert.equal(f.phase, want, 'reason=' + kind)
    assert.equal(f.tool, undefined)
    assert.equal(f.elapsedMs, 8000, '结束后 elapsedMs = endedAt - startedAt')
    c.set(30000)
    assert.equal(c.p.frame('s').elapsedMs, 8000, '结束后 elapsedMs 冻结')
    const snap = c.p.snapshot('s')
    assert.equal(snap.phase, want)
    assert.equal(snap.label, want === 'aborted' ? '已停止' : '空闲')
    assert.equal(snap.elapsedMs, 8000)
    assert.equal(snap.silentMs, 21000, 'silentMs = now - lastProgressAt（§3.5 公式）')
  }
  // reason 可以是字符串与缺失
  const c2 = makeClock(0)
  c2.p.onEvent('s2', { type: 'turn/start', data: { turn: 1 } })
  c2.p.onEvent('s2', { type: 'turn/end', data: { turn: 1, reason: 'aborted' } })
  assert.equal(c2.p.frame('s2').phase, 'aborted')
  c2.p.onEvent('s2', { type: 'turn/start', data: { turn: 2 } })
  c2.p.onEvent('s2', { type: 'turn/end', data: { turn: 2 } })
  assert.equal(c2.p.frame('s2').phase, 'idle')
})

test('elapsedMs/silentMs 精确（注入 now）：活跃=now-startedAt；工具运行中 silentMs 增长；tick 不改感知反馈时刻', () => {
  const c = makeClock(1000)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  c.set(4000)
  let f = p.frame('s')
  assert.equal(f.elapsedMs, 3000)
  assert.equal(f.lastProgressAt, 1000)
  let snap = p.snapshot('s')
  assert.equal(snap.elapsedMs, 3000)
  assert.equal(snap.silentMs, 3000)
  assert.equal(snap.label, '她在想… · 3s')

  c.set(5000)
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 1 } })
  assert.equal(p.snapshot('s').silentMs, 0, 'step/start 刷新感知反馈')
  assert.equal(p.frame('s').elapsedMs, 4000)

  c.set(6000)
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: 'bash' } })
  f = p.frame('s')
  assert.equal(f.elapsedMs, 5000)
  assert.deepEqual(f.tool, { category: 'shell', startedAt: 6000 })
  snap = p.snapshot('s')
  assert.equal(snap.silentMs, 0)
  assert.equal(snap.category, 'shell')
  // M-4：tool 期 label 秒数 = 当前工具已运行时长（tool/call 在 6000 发起，此刻 6000 → 0s）
  assert.equal(snap.label, '跑命令… · 第 1 步 · 0s')

  c.set(9000)
  assert.equal(p.frame('s').elapsedMs, 8000)
  assert.equal(p.snapshot('s').silentMs, 3000, '工具运行中 silentMs 持续增长')
  const t1 = p.tick('s')
  assert.equal(t1.type, 'work/progress')
  assert.equal(t1.payload.turn, 1)
  assert.equal(t1.payload.step, 1)
  assert.equal(t1.payload.elapsedMs, 8000)
  assert.equal(t1.payload.silentMs, 3000)

  c.set(12000)
  assert.equal(p.snapshot('s').silentMs, 6000, 'tick 只更新 lastTickAt，不改 lastFeedbackAt/lastProgressAt')
  assert.equal(p.frame('s').lastProgressAt, 6000)
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 1 } })
  assert.equal(p.snapshot('s').silentMs, 0, 'tool/result 刷新感知反馈')

  c.set(15000)
  p.onEvent('s', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(p.frame('s').elapsedMs, 14000)
  c.set(50000)
  assert.equal(p.frame('s').elapsedMs, 14000, '结束后 elapsedMs 冻结')
  assert.equal(p.snapshot('s').silentMs, 35000, '结束后 silentMs 仍按 now - lastProgressAt')
})

test('tick 节流：首 tick 发布；+999 null；+1000 发布；连续 tick null；结束后不发布；payload 形状固定', () => {
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 2 } })
  p.onEvent('s', { type: 'step/start', data: { turn: 2, step: 1 } })
  p.onEvent('s', { type: 'tool/call', data: { turn: 2, step: 1, name: 'search' } })
  const first = p.tick('s')
  assert.ok(first)
  assert.equal(first.type, 'work/progress')
  assert.deepEqual(Object.keys(first.payload).sort(), ['elapsedMs', 'silentMs', 'step', 'turn'])
  assert.deepEqual(first.payload, { turn: 2, step: 1, elapsedMs: 0, silentMs: 0 })
  assert.equal(p.tick('s', 999), null, '距上次发布 999ms → null')
  assert.equal(p.tick('s', 500), null)
  const second = p.tick('s', 1000)
  assert.ok(second, '整整 1000ms 可以发布')
  assert.deepEqual(second.payload, { turn: 2, step: 1, elapsedMs: 1000, silentMs: 1000 })
  assert.equal(p.tick('s', 1000), null, '连续 tick 同一时刻 → null')
  assert.equal(p.tick('s', 1999), null)
  const at2000 = p.tick('s', 2000)
  assert.ok(at2000, '下一次 2000ms 再发布')
  assert.equal(at2000.payload.silentMs, 2000)
  const third = p.tick('s', 3000)
  assert.equal(third.payload.silentMs, 3000, 'tick 发布不重置 silentMs 的感知反馈时刻')
  p.onEvent('s', { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.equal(p.tick('s', 10000), null, 'idle 会话不发布 progress')
  p.onEvent('s2', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s2', { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  assert.equal(p.tick('s2', 10000), null, 'aborted 会话不发布 progress')
  assert.equal(p.tick('missing'), null)
  // 没有 step 时 payload 仍保留完整四键（null 占位，形状稳定）
  p.onEvent('s3', { type: 'turn/start', data: { turn: 5 } })
  const noStep = p.tick('s3', 0)
  assert.deepEqual(noStep.payload, { turn: 5, step: null, elapsedMs: 0, silentMs: 0 })
  assert.deepEqual(Object.keys(noStep.payload), ['turn', 'step', 'elapsedMs', 'silentMs'])
})

test('statePayload 只在 phase/turn/step/category 变化时非空；onEvent.stateChanged 与消费一致；无状态 null', () => {
  const c = makeClock(0)
  const { p } = c
  assert.equal(p.statePayload('none'), null)
  let r = p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(r.state, { phase: 'thinking', turn: 1, elapsedMs: 0 })
  assert.deepEqual(p.statePayload('s'), { phase: 'thinking', turn: 1, elapsedMs: 0 })
  assert.equal(p.statePayload('s'), null, '无变化 → null')
  r = p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  assert.equal(r.stateChanged, false, '同 phase/turn/step/category 不重复推')
  assert.equal(p.statePayload('s'), null)

  c.set(1000)
  r = p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 1 } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(p.statePayload('s'), { phase: 'thinking', turn: 1, step: 1, elapsedMs: 1000 })
  assert.equal(p.statePayload('s'), null)
  assert.equal(p.onEvent('s', { type: 'unknown/event', data: {} }).stateChanged, false)
  assert.equal(p.statePayload('s'), null)

  c.set(2000)
  r = p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: 'grep', callId: 'c1' } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(p.statePayload('s'), { phase: 'tool', turn: 1, step: 1, category: 'fs-read', elapsedMs: 2000 })
  assert.equal(p.statePayload('s'), null)
  // M-2：第二个并行 call（c2）加入 pending；同类工具重入无可见状态变化
  assert.equal(p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: 'grep', callId: 'c2' } }).stateChanged, false, '同类工具重入无可见状态变化')
  assert.equal(p.statePayload('s'), null)

  c.set(3000)
  // M-2：c1 result 后 c2 未完成仍保持 tool；c2 result 后才回 thinking
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c1' } })
  assert.equal(p.frame('s').phase, 'tool')
  assert.equal(p.statePayload('s'), null)
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c2' } })
  assert.deepEqual(p.statePayload('s'), { phase: 'thinking', turn: 1, step: 1, elapsedMs: 3000 })
  assert.equal(p.statePayload('s'), null)
  c.set(4000)
  p.onEvent('s', { type: 'assistant/message', data: { turn: 1 } })
  assert.deepEqual(p.statePayload('s'), { phase: 'streaming', turn: 1, step: 1, elapsedMs: 4000 })
  assert.equal(p.statePayload('s'), null)
  assert.equal(p.onEvent('s', { type: 'assistant/stream' }).stateChanged, false)
  p.onEvent('s', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.deepEqual(p.statePayload('s'), { phase: 'idle', turn: 1, step: 1, elapsedMs: 4000 })
  assert.equal(p.statePayload('s'), null)
  p.reset('s')
  assert.equal(p.statePayload('s'), null)
  // 重复同一事件：即使还没调 statePayload，onEvent.stateChanged 也为 false（消费由 statePayload 负责）
  const c2 = makeClock(0)
  assert.equal(c2.p.onEvent('x', { type: 'turn/start', data: { turn: 1 } }).stateChanged, true)
  assert.equal(c2.p.onEvent('x', { type: 'turn/start', data: { turn: 1 } }).stateChanged, false)
  assert.deepEqual(c2.p.statePayload('x'), { phase: 'thinking', turn: 1, elapsedMs: 0 })
  assert.equal(c2.p.statePayload('x'), null)
})

test('goalGist：user 消息前 80 字只进 digest/frame；digest 字段/≤200 字/不含工具名参数；snapshot/state/tick 不带目标文本', () => {
  const c = makeClock(1000)
  const { p } = c
  const longGoal = '把部署脚本里的密钥轮换逻辑整理成文档并更新所有环境变量说明'.repeat(4)
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: longGoal }] } })
  const gist = p.frame('s').goalGist
  assert.equal(gist.length, 80, 'goalGist 截前 80 字')
  assert.equal(gist, longGoal.slice(0, 80))
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 2 } })
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 2, name: 'read_file', arguments: { path: '/secret/project/keys.txt' } } })
  c.set(9000)
  let f = p.frame('s')
  assert.equal(f.goalGist, gist)
  let snap = p.snapshot('s')
  assert.equal('goalGist' in snap, false)
  assert.equal(JSON.stringify(snap).includes(gist.slice(0, 20)), false)
  const d = p.digest('s')
  assert.deepEqual(Object.keys(d).sort(), ['elapsed', 'last', 'step', 'task'])
  assert.equal(d.task, gist)
  assert.equal(d.step, '第 2 步 · 看文件')
  assert.equal(d.elapsed, '8s')
  assert.equal(d.last, '正在看文件')
  assert.ok(!JSON.stringify(d).includes('read_file') && !JSON.stringify(d).includes('/secret'))
  const totalChars = Object.values(d).reduce((n, s) => n + String(s).length, 0)
  assert.ok(totalChars <= 200, 'digest 总计 ≤200 字：' + totalChars)
  // 用户消息里的 system-reminder 不进 goalGist；plugin 注入的用户消息忽略
  p.reset('s')
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '<system-reminder>secret sys</system-reminder>真正的任务' }] } })
  assert.equal(p.frame('s').goalGist, '真正的任务')
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind: 'plugin:dsh-lysmor-companion' }, content: [{ type: 'text', text: '插件注入不应覆盖' }] } })
  assert.equal(p.frame('s').goalGist, '真正的任务')
  // thinking / streaming digest last
  p.reset('s')
  const c2 = makeClock(0)
  c2.p.onEvent('s', { type: 'turn/start', data: { turn: 2 } })
  c2.p.onEvent('s', { type: 'step/start', data: { turn: 2, step: 1 } })
  assert.deepEqual(c2.p.digest('s'), { task: '', step: '第 1 步', elapsed: '0s', last: '她在想' })
  c2.p.onEvent('s', { type: 'assistant/message', data: { turn: 2 } })
  assert.equal(c2.p.digest('s').last, '她在说')
})

test('不泄漏：arguments/tool result/assistant 正文机密串、工具名与路径不出现在任何投影输出', () => {
  const c = makeClock(0)
  const { p } = c
  const SECRET_ARGS = 'SECRET-ARGS'
  const SECRET_RESULT = 'SECRET-RESULT'
  const SECRET_TEXT = 'SECRET-TEXT'
  const TOOL_NAME = 'read_file'
  const SECRET_PATH = '/secret/project/keys.txt'
  const collected = []
  const collect = (label) => {
    const out = {
      frame: p.frame('s'),
      snapshot: p.snapshot('s'),
      digest: p.digest('s'),
      state: p.statePayload('s'),
      tick: p.tick('s', label === 'tick' ? 2000 : undefined),
    }
    collected.push(out)
  }
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  collect('start')
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 1 } })
  collect('step')
  const r1 = p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: TOOL_NAME, name2: TOOL_NAME, callId: 'c1', message: { toolCallId: 'c1' }, arguments: { path: SECRET_PATH, token: SECRET_ARGS }, content: SECRET_RESULT } })
  collect('tool')
  const f = p.frame('s')
  assert.equal(f.phase, 'tool')
  assert.equal(f.tool.category, 'fs-read')
  assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'])
  collected.push({ onEvent: r1 })
  const r2 = p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c1', name: TOOL_NAME, content: SECRET_RESULT, output: SECRET_RESULT, arguments: { token: SECRET_ARGS, path: SECRET_PATH } } })
  collect('result')
  collected.push({ onEvent: r2 })
  const stream = { type: 'assistant/stream' }
  const r3 = p.onEvent('s', stream)
  collect('stream')
  collected.push({ onEvent: r3 })
  const r4 = p.onEvent('s', { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: SECRET_TEXT }] } } })
  collect('assistant')
  collected.push({ onEvent: r4 })
  const r5 = p.onEvent('s', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  collect('end')
  collected.push({ onEvent: r5 })
  const blob = JSON.stringify(collected)
  for (const forbidden of [SECRET_ARGS, SECRET_RESULT, SECRET_TEXT, TOOL_NAME, SECRET_PATH, 'token']) {
    assert.equal(blob.includes(forbidden), false, '投影输出不得包含 ' + forbidden)
  }
  assert.ok(!blob.includes('"name"'), '输出不含工具名键')
  assert.ok(blob.includes('fs-read'), '类别可出现，仅元数据')
  // statePayload 每次变化后只返回一次；上面的 collect 交替调用 tick，tick 不影响 state 消费。
  assert.ok(p.reset('s'))
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, name: 'bash', arguments: { command: 'echo ' + SECRET_ARGS } } })
  const payload = p.statePayload('s')
  assert.deepEqual(payload, { phase: 'tool', turn: 1, category: 'shell', elapsedMs: 0 })
  assert.ok(!JSON.stringify(payload).includes('bash') && !JSON.stringify(payload).includes(SECRET_ARGS))
})

test('坏输入不抛；默认 idle 帧/snapshot/digest；未知事件忽略；reset/sessions；多会话隔离', () => {
  const c = makeClock(0)
  const { p } = c
  assert.deepEqual(p.frame('ghost'), { session: 'ghost', lane: 'work', phase: 'idle', elapsedMs: 0, lastProgressAt: 0 })
  assert.deepEqual(p.snapshot('ghost'), { session: 'ghost', phase: 'idle', label: '空闲', elapsedMs: 0, silentMs: 0 })
  assert.deepEqual(p.digest('ghost'), { task: '', step: '', elapsed: '0s', last: '空闲' })
  assert.equal(p.statePayload('ghost'), null)
  assert.equal(p.tick('ghost'), null)
  assert.equal(p.reset('ghost'), false)
  assert.deepEqual(p.sessions(), [])

  const bads = [
    [null, null], [undefined, undefined], ['', { type: 'turn/start' }], ['s', null], ['s', {}], ['s', { type: 123 }],
    ['s', { type: 'tool/call', data: null }], ['s', { type: 'tool/result', data: null }], ['s', { type: 'turn/end', data: { reason: { kind: 99 } } }],
    ['s', { type: 'user/message', data: { content: 123 } }], ['s', { type: 'assistant/message', data: { message: null } }],
    ['s', { type: 'unknown', data: { turn: 1 } }], [123, { type: 'turn/start', data: { turn: 1 } }],
  ]
  for (const [sid, ev] of bads) assert.doesNotThrow(() => p.onEvent(sid, ev))
  assert.ok(p.sessions().includes('123'))
  assert.ok(p.sessions().includes('s'))
  assert.equal(p.frame(null).phase, 'idle')
  assert.equal(p.snapshot(undefined).phase, 'idle')
  assert.equal(p.digest(null).last, '空闲')
  assert.equal(p.tick(null), null)

  // 多会话隔离
  p.reset('s')
  p.reset('123')
  assert.deepEqual(p.sessions(), [])
  p.onEvent('s1', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s2', { type: 'turn/start', data: { turn: 9 } })
  p.onEvent('s1', { type: 'tool/call', data: { turn: 1, name: 'read_file' } })
  p.onEvent('s2', { type: 'tool/call', data: { turn: 9, name: 'bash' } })
  assert.deepEqual(p.sessions(), ['s1', 's2'])
  assert.equal(p.frame('s1').turn, 1)
  assert.equal(p.frame('s2').turn, 9)
  assert.equal(p.snapshot('s1').category, 'fs-read')
  assert.equal(p.snapshot('s2').category, 'shell')
  p.onEvent('s1', { type: 'tool/result', data: { turn: 1 } })
  assert.equal(p.frame('s1').phase, 'thinking')
  assert.equal(p.frame('s2').phase, 'tool', 's1 的结果不影响 s2')
  p.reset('s1')
  assert.deepEqual(p.sessions(), ['s2'])
  assert.equal(p.frame('s1').phase, 'idle')
  assert.equal(p.frame('s2').phase, 'tool')
})

test('工具名兼容 data.name / data.toolName / data.call.name；finalizing 与 assistant/stream 别名；状态内部不存 name', () => {
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s1', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s1', { type: 'tool/call', data: { turn: 1, toolName: 'pwsh' } })
  assert.equal(p.frame('s1').tool.category, 'shell')
  p.onEvent('s2', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s2', { type: 'tool/call', data: { turn: 1, call: { name: 'fetch_url' } } })
  assert.equal(p.frame('s2').tool.category, 'web')
  p.onEvent('s3', { type: 'tool/call', data: { turn: 2, step: 3, name: 'schedule_create' } })
  assert.equal(p.frame('s3').tool.category, 'schedule')
  assert.equal(p.frame('s3').turn, 2)
  assert.equal(p.frame('s3').step, 3)

  // B-1：tool 期 assistant/stream、assistant-stream、finalizing 均不得覆盖 tool；只有 tool/result 离开 tool。
  p.onEvent('s1', { type: 'assistant/stream' })
  assert.equal(p.frame('s1').phase, 'tool')
  assert.equal(p.snapshot('s1').label, '跑命令… · 0s')
  p.onEvent('s1', { type: 'assistant-stream' })
  assert.equal(p.frame('s1').phase, 'tool')
  p.onEvent('s1', { type: 'turn/finalizing', data: { turn: 1 } })
  assert.equal(p.frame('s1').phase, 'tool')
  p.onEvent('s1', { type: 'tool/result', data: { turn: 1 } })
  assert.equal(p.frame('s1').phase, 'thinking')
  p.onEvent('s1', { type: 'assistant/stream' })
  assert.equal(p.frame('s1').phase, 'streaming')
  p.onEvent('s1', { type: 'assistant-stream' })
  assert.equal(p.frame('s1').phase, 'streaming')
  p.onEvent('s1', { type: 'turn/finalizing', data: { turn: 1 } })
  assert.equal(p.frame('s1').phase, 'finalizing')
  assert.equal(p.snapshot('s1').label, '她在整理…')
  p.onEvent('s1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'interrupted' } } })
  assert.equal(p.frame('s1').phase, 'aborted')
  assert.equal(p.snapshot('s1').label, '已停止')
})

// ── 1b. B-1 / M-1 / M-2 / L-3 / L-4 回归 ────────────────────────────────────

test('B-1：tool 运行期 assistant/stream 任意帧不得覆盖 phase/tool；tool/result 后新帧才转 streaming', () => {
  const c = makeClock(1000)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  c.set(1500)
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 2 } })
  c.set(2000)
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 2, name: 'read_file', arguments: { path: '/secret/a.txt', token: 'SECRET-ARGS' } } })
  assert.deepEqual(p.statePayload('s'), { phase: 'tool', turn: 1, step: 2, category: 'fs-read', elapsedMs: 1000 })
  const toolBefore = { category: 'fs-read', startedAt: 2000 }
  c.set(3000)
  const ignored = [
    { type: 'assistant/stream', frameType: 'start', data: { turn: 1 } },
    { type: 'assistant/stream', frameType: 'chunk', chunkType: 'text-delta', data: { turn: 1, text: 'SECRET-TEXT' } },
    { type: 'assistant/stream', frameType: 'chunk', chunkType: 'tool-call-delta', data: { turn: 1, name: 'write_file', argumentsDelta: 'SECRET-ARGS' } },
    { type: 'assistant/stream', frameType: 'chunk', chunkType: 'tool-call-delta', argumentsDelta: 'SECRET-ARGS' },
    { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET-TEXT' }] } } },
    { type: 'assistant/stream', data: { turn: 1 } },
    { type: 'assistant-stream' },
    { type: 'assistant/stream/start' },
    { type: 'assistant/stream/chunk', chunkType: 'tool-call-delta' },
    { type: 'assistant/stream/end' },
    { type: 'assistant-stream', frameType: 'end' },
    { type: 'turn/finalizing', data: { turn: 1 } },
  ]
  for (const ev of ignored) {
    const r = p.onEvent('s', ev)
    assert.equal(r.stateChanged, false, '工具期不应推 work/state: ' + JSON.stringify(ev.type))
    assert.equal(p.statePayload('s'), null)
    const f = p.frame('s')
    assert.equal(f.phase, 'tool', JSON.stringify(ev.type))
    assert.deepEqual(f.tool, toolBefore, 'tool 对象不得被改')
    assert.equal(f.tool.name, undefined)
    const snap = p.snapshot('s')
    assert.equal(snap.phase, 'tool')
    assert.equal(snap.category, 'fs-read')
    // M-4：tool 在 2000 发起、此刻 3000 → 工具已运行 1s（不再是 turn elapsed 2s）
    assert.equal(snap.label, '看文件… · 第 2 步 · 1s')
    assert.equal(snap.silentMs, 1000, '工具期 assistant 帧不得刷新静默计时/反馈时刻')
  }
  // tool 期 step/start：只更新 step，phase 仍 tool（不离开工具）
  const rs = p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 3 } })
  assert.equal(rs.stateChanged, true)
  assert.equal(rs.state.phase, 'tool')
  assert.equal(p.frame('s').phase, 'tool')
  assert.equal(p.frame('s').step, 3)
  assert.equal(p.statePayload('s').phase, 'tool')
  assert.equal(p.statePayload('s'), null)
  // tool/result 才离开 tool → thinking；之后新帧才 streaming
  c.set(3500)
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 3, callId: 'c1', content: 'SECRET-RESULT' } })
  assert.equal(p.frame('s').phase, 'thinking')
  assert.equal(p.frame('s').tool, undefined)
  assert.equal(p.snapshot('s').label, '她在想… · 2s')
  p.onEvent('s', { type: 'assistant/stream', frameType: 'start', data: { turn: 1 } })
  assert.equal(p.frame('s').phase, 'streaming')
  assert.equal(p.snapshot('s').label, '她在说')
  p.onEvent('s', { type: 'assistant/stream', frameType: 'chunk', chunkType: 'text-delta', data: { turn: 1, text: 'SECRET-TEXT' } })
  assert.equal(p.frame('s').phase, 'streaming')
  const blob = JSON.stringify([p.frame('s'), p.snapshot('s'), p.digest('s'), p.statePayload('s'), p.tick('s', 4000)])
  for (const bad of ['SECRET-TEXT', 'SECRET-ARGS', 'SECRET-RESULT', 'read_file', 'write_file', '/secret/a.txt']) {
    assert.equal(blob.includes(bad), false, '投影输出不得包含 ' + bad)
  }
})

test('B-1 正向：非 tool 期收到 tool-call-delta / tool block → phase tool（category other），不读 name/参数', () => {
  const c = makeClock(100)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 2 } })
  p.onEvent('s', { type: 'step/start', data: { turn: 2, step: 1 } })
  let r = p.onEvent('s', { type: 'assistant/stream', frameType: 'chunk', chunkType: 'tool-call-delta', data: { turn: 2, name: 'bash', argumentsDelta: 'SECRET-ARGS' } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(r.state, { phase: 'tool', turn: 2, step: 1, category: 'other', elapsedMs: 0 })
  let f = p.frame('s')
  assert.equal(f.phase, 'tool')
  assert.deepEqual(f.tool, { category: 'other', startedAt: 100 })
  assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'])
  assert.equal(p.snapshot('s').label, '忙一下… · 第 1 步 · 0s')
  assert.equal(JSON.stringify({ f, s: p.snapshot('s'), d: p.digest('s') }).includes('SECRET-ARGS'), false)
  c.set(300)
  p.onEvent('s', { type: 'tool/call', data: { turn: 2, step: 1, name: 'bash' } })
  f = p.frame('s')
  assert.equal(f.phase, 'tool')
  assert.equal(f.tool.category, 'shell')
  assert.equal(f.tool.startedAt, 300)
  // streaming 期（无工具运行）收到 tool-call-delta 同样转 tool；无 step → 文案不出现第 0 步
  p.onEvent('s2', { type: 'turn/start', data: { turn: 3 } })
  p.onEvent('s2', { type: 'assistant/stream', frameType: 'start' })
  assert.equal(p.frame('s2').phase, 'streaming')
  c.set(400)
  r = p.onEvent('s2', { type: 'assistant/stream', frameType: 'chunk', chunkType: 'tool-call-delta', data: { argumentsDelta: 'SECRET' } })
  assert.equal(r.stateChanged, true)
  assert.equal(p.frame('s2').phase, 'tool')
  assert.equal(p.frame('s2').tool.category, 'other')
  assert.equal(p.snapshot('s2').label, '忙一下… · 0s')
  // block-start + blockType 含 tool → tool；text-delta 仍 streaming；end 不改相
  p.onEvent('s3', { type: 'assistant/stream', frameType: 'chunk', chunkType: 'block-start', blockType: 'tool-call', data: { turn: 4 } })
  assert.equal(p.frame('s3').phase, 'tool')
  assert.equal(p.frame('s3').tool.category, 'other')
  p.onEvent('s4', { type: 'assistant/stream', frameType: 'chunk', chunkType: 'text-delta', data: { turn: 4, text: 'hi' } })
  assert.equal(p.frame('s4').phase, 'streaming')
  p.onEvent('s2', { type: 'assistant/stream', frameType: 'end' })
  assert.equal(p.frame('s2').phase, 'tool')
})

test('M-1：已结束会话超过 idleTtlMs 在 sessions()/tick()/查询时淘汰；活跃会话不淘汰', () => {
  let t = 0
  const p = createProgressProjector({ now: () => t, idleTtlMs: 1000, maxSessions: 200 })
  p.onEvent('old', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('old', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  p.onEvent('live', { type: 'turn/start', data: { turn: 2 } })
  t = 1000
  assert.ok(p.sessions().includes('old'), '恰好 TTL 仍保留')
  assert.equal(p.tick('old'), null)
  t = 1001
  assert.equal(p.sessions().includes('old'), false, '超过 TTL 应淘汰')
  assert.ok(p.sessions().includes('live'), '活跃会话保留')
  assert.equal(p.frame('old').phase, 'idle')
  assert.deepEqual(p.snapshot('old'), { session: 'old', phase: 'idle', label: '空闲', elapsedMs: 0, silentMs: 0 })
  assert.equal(p.digest('old').last, '空闲')
  // 活跃会话即使经过很久也不淘汰，仍可 tick/progress
  t = 1000000
  assert.ok(p.sessions().includes('live'))
  const msg = p.tick('live', t)
  assert.ok(msg)
  // aborted 同样按 endedAt + TTL 淘汰
  p.onEvent('ab', { type: 'turn/start', data: { turn: 3 } })
  p.onEvent('ab', { type: 'turn/end', data: { turn: 3, reason: { kind: 'aborted' } } })
  assert.ok(p.sessions().includes('ab'))
  t = 1000000 + 1001
  assert.equal(p.sessions().includes('ab'), false)
  assert.equal(p.tick('ab', t), null)
  assert.ok(p.sessions().includes('live'), '活跃会话永不被淘汰')
})

test('M-1：超过 maxSessions 淘汰最老的已结束会话，活跃会话永不淘汰', () => {
  let t = 0
  const p = createProgressProjector({ now: () => t, idleTtlMs: 300000, maxSessions: 2 })
  p.onEvent('a1', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('a2', { type: 'turn/start', data: { turn: 2 } })
  p.onEvent('a3', { type: 'turn/start', data: { turn: 3 } })
  assert.deepEqual(p.sessions(), ['a1', 'a2', 'a3'], '全活跃时可暂时超过上限，一个都不淘汰')
  t = 10
  p.onEvent('a1', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.deepEqual(p.sessions(), ['a2', 'a3'], '淘汰最老已结束 a1，保留活跃 a2/a3')
  t = 20
  p.onEvent('a2', { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.deepEqual(p.sessions(), ['a2', 'a3'])
  t = 30
  p.onEvent('a4', { type: 'turn/start', data: { turn: 4 } })
  assert.deepEqual(p.sessions(), ['a3', 'a4'], 'a4 加入时淘汰最老已结束 a2')
  t = 40
  p.onEvent('a5', { type: 'turn/start', data: { turn: 5 } })
  assert.deepEqual(p.sessions(), ['a3', 'a4', 'a5'], '三个活跃会话全部保留')
  t = 50
  p.onEvent('a3', { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  assert.deepEqual(p.sessions(), ['a4', 'a5'], '只淘汰已结束会话，活跃 a4/a5 保留')
})

test('M-2：userTextOf 过滤嵌套 data.message.source.kind=plugin:* 与 role 非 user；保留真实用户目标', () => {
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '真正用户任务' }] } } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  assert.equal(p.digest('s').task, '真正用户任务')
  // 嵌套 data.message.source.kind = plugin:... → 忽略，不覆盖 goalGist
  p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'user', source: { kind: 'plugin:dsh-lysmor-companion/volatile' }, content: [{ type: 'text', text: 'VOLATILE-INJECTED-STATE-SHOULD-NOT-BE-GOAL' }] } } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  assert.equal(p.digest('s').task, '真正用户任务')
  assert.equal(JSON.stringify(p.digest('s')).includes('VOLATILE'), false)
  // 顶层 source plugin 也忽略
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind: 'plugin:other' }, content: [{ type: 'text', text: 'TOP-LEVEL-PLUGIN' }] } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  // role 非 user（顶层或嵌套）忽略
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'assistant', content: [{ type: 'text', text: 'ROLE-ASSISTANT' }] } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'system', content: [{ type: 'text', text: 'ROLE-SYSTEM' }] } } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  // 嵌套 message.role='user' 但顶层 role 非 user → 忽略
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'assistant', message: { role: 'user', content: [{ type: 'text', text: 'TOP-ROLE-ASSISTANT' }] } } })
  assert.equal(p.frame('s').goalGist, '真正用户任务')
  // 真实嵌套 shape（data.message.role=user、无 source）可以更新目标
  p.onEvent('s', { type: 'user/message', data: { turn: 2, message: { role: 'user', content: [{ type: 'text', text: '第二个任务' }] } } })
  assert.equal(p.frame('s').goalGist, '第二个任务')
})

test('L-3/L-4：无 step 的 tool 文案省略步数段；注入时钟严格 999→null / 1000→发布，真实时钟 990ms 抖动容差', () => {
  assert.equal(labelFor({ phase: 'tool', elapsedMs: 8000, tool: { category: 'shell' } }), '跑命令… · 8s')
  assert.equal(labelFor({ phase: 'tool', elapsedMs: 8000, category: 'fs-read', step: 0 }), '看文件… · 8s')
  assert.equal(labelFor({ phase: 'tool', elapsedMs: 8000, category: 'fs-read', step: null }), '看文件… · 8s')
  assert.equal(labelFor({ phase: 'tool', elapsedMs: 8000, category: 'fs-read', step: 2 }), '看文件… · 第 2 步 · 8s')
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, name: 'bash' } })
  assert.equal(p.snapshot('s').label, '跑命令… · 0s')
  const first = p.tick('s', 0)
  assert.ok(first, '首 tick 发布')
  assert.deepEqual(first.payload, { turn: 1, step: null, elapsedMs: 0, silentMs: 0 })
  assert.equal(p.tick('s', 999), null, '显式 now 999 → null')
  const at1000 = p.tick('s', 1000)
  assert.ok(at1000, '显式 now 1000 → 发布')
  assert.deepEqual(at1000.payload, { turn: 1, step: null, elapsedMs: 1000, silentMs: 1000 })
  // 注入时钟（构造 options.now）即使省略 nowArg 也必须严格 1000ms 口径
  c.set(1999)
  assert.equal(p.tick('s'), null, '注入时钟省略 nowArg 仍严格：距上次发布 999ms → null')
  c.set(2000)
  const strict = p.tick('s')
  assert.ok(strict, '注入时钟 1000ms → 发布')
  assert.equal(strict.payload.elapsedMs, 2000)
  assert.equal(p.frame('s').lastProgressAt, 0, 'tick 不改感知反馈时刻')
  // 真实系统时钟（不注入 options.now）：990ms 容差避免 1000ms setInterval 提前 1ms 触发漏拍
  const origNow = Date.now
  let fake = 0
  Date.now = () => fake
  try {
    const rp = createProgressProjector()
    rp.onEvent('r', { type: 'turn/start', data: { turn: 1 } })
    rp.onEvent('r', { type: 'tool/call', data: { turn: 1, name: 'bash' } })
    assert.ok(rp.tick('r'), '真实时钟首 tick 发布')
    fake = 989
    assert.equal(rp.tick('r'), null, '真实时钟距上次发布 989ms（<990 容差）→ null')
    fake = 990
    const tolerated = rp.tick('r')
    assert.ok(tolerated, '真实时钟 990ms 容差内 → 发布')
    assert.equal(tolerated.payload.elapsedMs, 990)
    assert.equal(tolerated.payload.silentMs, 990)
    assert.equal(rp.frame('r').lastProgressAt, 0, 'tick 不改感知反馈时刻')
  } finally { Date.now = origNow }
})

// ── 2. 接线级（真 apply src/index.js + 真路由 / SSE）──────────────────────

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => {
    for (const fn of listeners.get(name) || []) {
      if (name === 'session/event') await fn(a, b)
      else await fn(a, async () => b || { kind: 'enter', messages: [] })
    }
  }
  return listeners
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-progress-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { port: 18792, fishRuntimeDir: fishRuntime } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?progress=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { h, dir, mod, cleanup, services: o.services || {} }
}

function openSse(h) {
  const def = h.rec.routes.find((r) => r.kind === 'exact' && r.path === '/__lysmor-companion/voice/events')
  assert.ok(def, '必须注册 SSE /voice/events 路由')
  const req = new EventEmitter()
  req.method = 'GET'
  req.headers = {}
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.chunks = []
  res.destroyed = false
  res.writableLength = 0
  res.writeHead = (code, headers) => { res.status = code; Object.assign(res.headers, headers || {}); return res }
  res.write = (chunk) => { res.chunks.push(String(chunk)); return true }
  res.end = (chunk) => { if (chunk !== undefined) res.chunks.push(String(chunk)); return res }
  Object.defineProperty(res, 'body', { get: () => res.chunks.join('') })
  def.handler(req, res)
  return {
    req,
    res,
    body() { return res.chunks.join('') },
    close() { try { res.emit('close') } catch { /* ignore */ } try { req.emit('close') } catch { /* ignore */ } },
  }
}

function parseSse(text) {
  const out = []
  for (const block of String(text).split('\n\n')) {
    if (!block || block.startsWith(':')) continue
    let type = ''
    let data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('event: ')) type = line.slice(7)
      else if (line.startsWith('data: ')) data = line.slice(6)
    }
    if (!type) continue
    let payload = null
    try { payload = JSON.parse(data) } catch { payload = null }
    // SSE data 是完整 LyEvent 信封（M2-5）：{type, session, payload, ...}；解包成 {type, payload, session}
    if (payload && typeof payload === 'object' && payload.payload && typeof payload.payload === 'object') {
      out.push({ type: payload.type || type, payload: payload.payload, session: payload.session, envelope: payload })
    } else {
      out.push({ type, payload, session: payload && payload.session })
    }
  }
  return out
}

const sidOf = (s) => String(s.header?.id ?? s.id ?? '')

test('接线：GET /__lysmor-companion/turn/state —— 非 GET 405、无 sid→全部 states、有 sid→snapshot、无状态默认 idle、不含工具名/参数', async () => {
  const env = await loadPlugin()
  try {
    const { h } = env
    const r405 = await h.call('/__lysmor-companion/turn/state', { method: 'POST' })
    assert.equal(r405.status, 405)
    assert.equal(r405.json.ok, false)
    const r405b = await h.call('/__lysmor-companion/turn/state', { method: 'PUT' })
    assert.equal(r405b.status, 405)

    const emptyAll = await h.call('/__lysmor-companion/turn/state')
    assert.equal(emptyAll.status, 200)
    assert.equal(emptyAll.json.ok, true)
    assert.equal(typeof emptyAll.json.at, 'number')
    assert.ok(Array.isArray(emptyAll.json.states))
    assert.deepEqual(emptyAll.json.states, [])

    const unknown = await h.call('/__lysmor-companion/turn/state?session=' + encodeURIComponent('no-such-sid'))
    assert.equal(unknown.status, 200)
    assert.equal(unknown.json.ok, true)
    assert.deepEqual(unknown.json.state, { session: 'no-such-sid', phase: 'idle', label: '空闲', elapsedMs: 0, silentMs: 0 })

    const sid = 's-route-state'
    const session = { id: sid }
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 3 } })
    await h.ctx.emit('session/event', session, { type: 'step/start', data: { turn: 3, step: 2 } })
    await h.ctx.emit('session/event', session, {
      type: 'tool/call',
      data: { turn: 3, step: 2, name: 'read_file', callId: 'c1', arguments: { path: '/secret/path.txt', token: 'SECRET-ARGS' } },
    })
    const one = await h.call('/__lysmor-companion/turn/state?foo=1&session=' + encodeURIComponent(sid))
    assert.equal(one.status, 200)
    assert.equal(one.json.ok, true)
    assert.equal(typeof one.json.at, 'number')
    const st = one.json.state
    assert.equal(st.session, sid)
    assert.equal(st.turn, 3)
    assert.equal(st.step, 2)
    assert.equal(st.phase, 'tool')
    assert.equal(st.category, 'fs-read')
    assert.equal(typeof st.elapsedMs, 'number')
    assert.ok(st.elapsedMs >= 0)
    assert.equal(typeof st.silentMs, 'number')
    assert.ok(st.silentMs >= 0)
    assert.match(st.label, /^看文件… · 第 2 步 · \d+s$/)
    assert.deepEqual(Object.keys(st).sort(), ['category', 'elapsedMs', 'label', 'phase', 'session', 'silentMs', 'step', 'turn'])
    const bodyText = JSON.stringify(one.json)
    for (const bad of ['read_file', '/secret/path.txt', 'SECRET-ARGS', 'name', 'arguments']) {
      assert.equal(bodyText.includes(bad), false, '/turn/state 不得含 ' + bad)
    }

    // 第二个会话 + 全部 states 数组
    const sid2 = 's-route-state-2'
    await h.ctx.emit('session/event', { header: { id: sid2 } }, { type: 'turn/start', data: { turn: 7 } })
    await h.ctx.emit('session/event', { header: { id: sid2 } }, { type: 'tool/call', data: { turn: 7, name: 'bash' } })
    const all = await h.call('/__lysmor-companion/turn/state')
    assert.equal(all.status, 200)
    assert.equal(all.json.ok, true)
    assert.equal(all.json.states.length, 2)
    const bySid = Object.fromEntries(all.json.states.map((s) => [s.session, s]))
    assert.equal(bySid[sid].phase, 'tool')
    assert.equal(bySid[sid2].phase, 'tool')
    assert.equal(bySid[sid2].category, 'shell')
    assert.match(bySid[sid2].label, /^跑命令… · \d+s$/, '无 step 时省略第 N 步（L-3），不出现第 0 步')
    assert.equal(bySid[sid2].label.includes('第 0 步'), false)
    assert.equal(JSON.stringify(all.json).includes('bash'), false)
  } finally { env.cleanup() }
})

test('接线：session/event turn→step→tool/call→tool/result→assistant/message→turn/end(aborted) → work/state 同步推、work/end 保留、不泄漏', async () => {
  const env = await loadPlugin()
  try {
    const { h } = env
    const seam = h.ctx.__lysmorTest
    assert.ok(seam && seam.progressProjector && typeof seam.progressProjector.frame === 'function', '测试缝应暴露 progressProjector')
    const sse = openSse(h)
    const sid = 's-wire-seq'
    const session = { id: sid }
    const SECRET_ARGS = 'SECRET-ARGS'
    const SECRET_RESULT = 'SECRET-RESULT'
    const SECRET_TEXT = 'SECRET-TEXT'
    const TOOL_NAME = 'read_file'
    const SECRET_PATH = '/secret/project/keys.txt'
    const events = () => parseSse(sse.body())
    const lastOf = (type) => events().filter((e) => e.type === type).slice(-1)[0]

    // turn/start：同步出现 work/state thinking（不 sleep）
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    let ev = lastOf('work/state')
    assert.ok(ev && ev.payload.phase === 'thinking' && ev.payload.turn === 1, 'turn/start 立即推 thinking')
    await h.ctx.emit('session/event', session, { type: 'step/start', data: { turn: 1, step: 2 } })
    ev = lastOf('work/state')
    assert.equal(ev.payload.phase, 'thinking')
    assert.equal(ev.payload.step, 2)

    // tool/call：立即（≤100ms 语义 = 同步）出现 phase tool + category，且不含 name/arguments/path
    await h.ctx.emit('session/event', session, {
      type: 'tool/call',
      data: { turn: 1, step: 2, name: TOOL_NAME, callId: 'c1', message: { toolCallId: 'c1' }, arguments: { path: SECRET_PATH, token: SECRET_ARGS } },
    })
    ev = lastOf('work/state')
    assert.ok(ev, 'tool/call 后应有 work/state')
    assert.equal(ev.payload.phase, 'tool')
    assert.equal(ev.payload.category, 'fs-read')
    assert.equal(ev.payload.turn, 1)
    assert.equal(ev.payload.step, 2)
    assert.deepEqual(Object.keys(ev.payload).sort(), ['category', 'elapsedMs', 'phase', 'step', 'turn'])
    assert.equal(typeof ev.payload.elapsedMs, 'number')
    const frame = seam.progressProjector.frame(sid)
    assert.equal(frame.phase, 'tool')
    assert.deepEqual(Object.keys(frame.tool).sort(), ['category', 'startedAt'])
    assert.equal(frame.tool.name, undefined)
    const snapViaSeam = seam.progressProjector.snapshot(sid)
    assert.equal(snapViaSeam.phase, 'tool')
    assert.equal(snapViaSeam.category, 'fs-read')
    assert.match(snapViaSeam.label, /^看文件… · 第 2 步 · \d+s$/)

    // tool/result：回到 thinking，仍不泄漏 result content
    await h.ctx.emit('session/event', session, {
      type: 'tool/result',
      data: { turn: 1, step: 2, callId: 'c1', name: TOOL_NAME, content: SECRET_RESULT, output: SECRET_RESULT, arguments: { path: SECRET_PATH, token: SECRET_ARGS } },
    })
    ev = lastOf('work/state')
    assert.equal(ev.payload.phase, 'thinking')
    assert.equal('category' in ev.payload, false)

    // assistant/message：projector → streaming（不读正文）
    await h.ctx.emit('session/event', session, {
      type: 'assistant/message',
      data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: SECRET_TEXT }] } },
    })
    ev = lastOf('work/state')
    assert.equal(ev.payload.phase, 'streaming')

    // turn/end(aborted)：work/end 保留 + work/state phase aborted（同步）
    await h.ctx.emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
    const end = lastOf('work/end')
    assert.ok(end, 'turn/end 必须继续发 work/end')
    assert.deepEqual(end.payload, { turn: 1, reason: 'aborted' })
    ev = lastOf('work/state')
    assert.equal(ev.payload.phase, 'aborted')
    assert.equal(ev.payload.turn, 1)
    assert.equal(seam.progressProjector.frame(sid).phase, 'aborted')

    // 正常结束：work/end(completed) + work/state idle
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 2 } })
    await h.ctx.emit('session/event', session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
    const ends = events().filter((e) => e.type === 'work/end')
    assert.equal(ends.length, 2)
    assert.deepEqual(ends[1].payload, { turn: 2, reason: 'completed' })
    assert.equal(lastOf('work/state').payload.phase, 'idle')

    // 真 SSE 文本 + /turn/state 响应都不含机密串/工具名/路径
    const stateRes = await h.call('/__lysmor-companion/turn/state?session=' + encodeURIComponent(sid))
    assert.equal(stateRes.status, 200)
    assert.equal(stateRes.json.state.phase, 'idle')
    const wireBlob = sse.body() + '\n' + stateRes.body
    for (const bad of [SECRET_ARGS, SECRET_RESULT, SECRET_TEXT, TOOL_NAME, SECRET_PATH]) {
      assert.equal(wireBlob.includes(bad), false, 'SSE//turn/state 不得泄漏 ' + bad)
    }
    // work/state 事件只携带 §3.7 字段（无 name/arguments/content/result）
    for (const e of events().filter((x) => x.type === 'work/state')) {
      for (const k of Object.keys(e.payload)) {
        assert.ok(['phase', 'turn', 'step', 'category', 'elapsedMs'].includes(k), 'work/state 非法字段 ' + k)
      }
    }
    sse.close()
  } finally { env.cleanup() }
})

test('接线：agent/assistant-stream start/chunk → work/state streaming（独立于正文）；投影失败不影响既有 assistant/message 缓存', async () => {
  const env = await loadPlugin({ store: { 's-stream': { bound: true, rational: false } } })
  try {
    const { h } = env
    const sid = 's-stream'
    const agent = { session: { id: sid } }
    const sse = openSse(h)
    await h.ctx.emit('session/event', { id: sid }, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'a1', turn: 1 } })
    let ev = parseSse(sse.body()).filter((e) => e.type === 'work/state').slice(-1)[0]
    assert.equal(ev.payload.phase, 'streaming')
    const countBefore = parseSse(sse.body()).filter((e) => e.type === 'work/state').length
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'SECRET-STREAM-TEXT' } } })
    const countAfter = parseSse(sse.body()).filter((e) => e.type === 'work/state').length
    assert.equal(countAfter, countBefore, '同 phase streaming 不重复推 work/state')
    assert.equal(sse.body().includes('SECRET-STREAM-TEXT'), false, 'SSE 不含流式正文')
    // 投影器损坏（抛错）时：session/event 既有 assistant/message 缓存路径仍处理，不抛出
    const seam = h.ctx.__lysmorTest
    const orig = seam.progressProjector.onEvent.bind(seam.progressProjector)
    seam.progressProjector.onEvent = () => { throw new Error('boom') }
    await assert.doesNotReject(() => h.ctx.emit('session/event', { id: sid }, { type: 'assistant/message', data: { turn: 1, message: { id: 'm1', content: [{ type: 'text', text: '仍应缓存' }] } } }))
    seam.progressProjector.onEvent = orig
    // 恢复后仍可投影
    await h.ctx.emit('session/event', { id: sid }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    ev = parseSse(sse.body()).filter((e) => e.type === 'work/state').slice(-1)[0]
    assert.equal(ev.payload.phase, 'idle')
    sse.close()
  } finally { env.cleanup() }
})

test('接线：1s 定时器对 projector.sessions() 多个活跃会话发 work/progress（单调、unref、dispose 清理）', async () => {
  const env = await loadPlugin()
  try {
    const { h } = env
    const sse = openSse(h)
    const s1 = { id: 's-tick-1' }
    const s2 = { id: 's-tick-2' }
    for (const [s, turn, name] of [[s1, 1, 'bash'], [s2, 2, 'read_file']]) {
      await h.ctx.emit('session/event', s, { type: 'turn/start', data: { turn } })
      await h.ctx.emit('session/event', s, { type: 'step/start', data: { turn, step: 1 } })
      await h.ctx.emit('session/event', s, { type: 'tool/call', data: { turn, step: 1, name } })
    }
    assert.equal(parseSse(sse.body()).filter((e) => e.type === 'work/progress').length, 0, '未到 tick 前不多发')
    await new Promise((r) => setTimeout(r, 1250))
    const progress = parseSse(sse.body()).filter((e) => e.type === 'work/progress')
    assert.ok(progress.length >= 2, '一个共享定时器应覆盖两个活跃会话：收到 ' + progress.length)
    const turns = new Set(progress.map((e) => e.payload.turn))
    assert.ok(turns.has(1) && turns.has(2), '两个会话都应有 progress：' + JSON.stringify([...turns]))
    for (const e of progress) {
      assert.deepEqual(Object.keys(e.payload).sort(), ['elapsedMs', 'silentMs', 'step', 'turn'])
      assert.equal(typeof e.payload.elapsedMs, 'number')
      assert.equal(typeof e.payload.silentMs, 'number')
      assert.ok(e.payload.elapsedMs >= 0 && e.payload.silentMs >= 0)
    }
    assert.equal(sse.body().includes('bash') || sse.body().includes('read_file'), false, 'progress 不含工具名')
    // 源码级：定时器 unref + dispose 清理 + 单一定时器；测试缝暴露 progressProjector
    const src = fs.readFileSync(srcIndex, 'utf8')
    assert.ok(/const progressTimer = setInterval\(/.test(src), '必须只有一个 progressTimer setInterval')
    assert.ok(src.includes('progressTimer.unref'), '定时器必须 unref')
    assert.ok(src.includes('clearInterval(progressTimer)'), 'dispose 必须清理定时器')
    assert.ok(src.includes("'/__lysmor-companion/turn/state'"), '必须注册 /turn/state 路由')
    assert.ok(src.includes('progressProjector.sessions()'), 'tick 必须遍历 projector.sessions()')
    assert.equal((src.match(/setInterval\(/g) || []).length, 2, '仅保留 polling 与 progress 两个 setInterval')
    // 活跃会话已结束的 turn 后，progress 不再增加；dispose 清理后长度冻结
    await h.ctx.emit('session/event', s1, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    await h.ctx.emit('session/event', s2, { type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } })
    const countAtEnd = parseSse(sse.body()).filter((e) => e.type === 'work/progress').length
    await new Promise((r) => setTimeout(r, 1100))
    assert.equal(parseSse(sse.body()).filter((e) => e.type === 'work/progress').length, countAtEnd, '结束后不再发 progress')
    sse.close()
  } finally { env.cleanup() }
})

test('接线：SSE 断线后 /turn/state 仍返回最新 snapshot（S-23 轮询兜底）；/voice/events 续传负载含 work/state', async () => {
  const env = await loadPlugin()
  try {
    const { h } = env
    const sid = 's-sse-drop'
    const session = { id: sid }
    const sse = openSse(h)
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', session, { type: 'tool/call', data: { turn: 1, name: 'bash' } })
    sse.close() // 模拟 SSE 断线：退订后不再接收 work/state
    const before = sse.body()
    await h.ctx.emit('session/event', session, { type: 'tool/result', data: { turn: 1 } })
    assert.equal(sse.body(), before, '断线后 SSE 不再写入')
    const poll = await h.call('/__lysmor-companion/turn/state?session=' + encodeURIComponent(sid))
    assert.equal(poll.status, 200)
    assert.equal(poll.json.state.phase, 'thinking', '轮询兜底拿到最新 phase')
    assert.equal(poll.json.state.turn, 1)
    assert.match(poll.json.state.label, /^她在想… · \d+s$/)
    // 事件总线纯模块：work/progress 载荷形状满足 §3.7（不含正文/工具名）
    const bus = createEventBus()
    const ev = bus.publish({ session: sid, lane: 'work', type: 'work/progress', payload: { turn: 1, step: 1, elapsedMs: 41000, silentMs: 41000 } })
    assert.ok(ev)
    assert.ok(encodeSse(ev).includes('event: work/progress'))
  } finally { env.cleanup() }
})

test('接线 B-1：工具运行期 assistant-stream 各帧/session assistant/message/assistant/stream 不推 streaming、保持 tool；tool/result 后新帧才 streaming', async () => {
  const env = await loadPlugin()
  try {
    const { h } = env
    const sse = openSse(h)
    const sid = 's-stream-tool'
    const session = { id: sid }
    const agent = { session: { id: sid } }
    const events = () => parseSse(sse.body())
    const states = () => events().filter((e) => e.type === 'work/state')
    const lastState = () => states().slice(-1)[0]
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 5 } })
    await h.ctx.emit('session/event', session, { type: 'step/start', data: { turn: 5, step: 1 } })
    await h.ctx.emit('session/event', session, { type: 'tool/call', data: { turn: 5, step: 1, name: 'read_file', callId: 'c1', arguments: { path: '/secret/keys.txt', token: 'SECRET-ARGS' } } })
    let st = lastState()
    assert.equal(st.payload.phase, 'tool')
    assert.equal(st.payload.category, 'fs-read')
    const countAtTool = states().length
    // ① start
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'a1', turn: 5 } })
    // ② chunk text-delta（含机密正文）
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: 'SECRET-STREAM-TEXT' } } })
    // ③ chunk tool-call-delta（含机密参数与工具名）
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'tool-call-delta', name: 'write_file', argumentsDelta: 'SECRET-ARGS' } } })
    // ④ session/event assistant/message（含机密正文）
    await h.ctx.emit('session/event', session, { type: 'assistant/message', data: { turn: 5, message: { role: 'assistant', content: [{ type: 'text', text: 'SECRET-TEXT' }] } } })
    await h.ctx.emit('session/event', session, { type: 'assistant/stream', data: { turn: 5 } })
    await h.ctx.emit('session/event', session, { type: 'assistant-stream', data: { turn: 5 } })
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'end', attemptId: 'a1', turn: 5 } })
    assert.equal(states().length, countAtTool, '工具期 assistant 帧不得推 work/state（尤其不得 streaming）')
    st = lastState()
    assert.equal(st.payload.phase, 'tool')
    assert.equal(st.payload.category, 'fs-read')
    assert.equal(st.payload.turn, 5)
    assert.equal(st.payload.step, 1)
    const seam = h.ctx.__lysmorTest
    const f = seam.progressProjector.frame(sid)
    assert.equal(f.phase, 'tool')
    assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'])
    const snap = seam.progressProjector.snapshot(sid)
    assert.equal(snap.phase, 'tool')
    assert.equal(snap.category, 'fs-read')
    assert.match(snap.label, /^看文件… · 第 1 步 · \d+s$/)
    for (const bad of ['SECRET-STREAM-TEXT', 'SECRET-ARGS', 'SECRET-TEXT', 'read_file', 'write_file', '/secret/keys.txt']) {
      assert.equal(sse.body().includes(bad), false, 'SSE 不得含 ' + bad)
    }
    // tool/result → thinking；之后新 attempt 的 start / text-delta 才 streaming
    await h.ctx.emit('session/event', session, { type: 'tool/result', data: { turn: 5, step: 1, callId: 'c1', content: 'SECRET-RESULT' } })
    assert.equal(lastState().payload.phase, 'thinking')
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'start', attemptId: 'a2', turn: 5 } })
    st = lastState()
    assert.equal(st.payload.phase, 'streaming')
    assert.equal(st.payload.turn, 5)
    assert.equal(seam.progressProjector.snapshot(sid).label, '她在说')
    // 非 tool 期（streaming）tool-call-delta → phase tool（category other），不读 name/参数
    await h.ctx.emit('agent/assistant-stream', { agent, frame: { type: 'chunk', attemptId: 'a2', chunk: { type: 'tool-call-delta', name: 'bash', argumentsDelta: 'SECRET-ARGS' } } })
    st = lastState()
    assert.equal(st.payload.phase, 'tool')
    assert.equal(st.payload.category, 'other')
    assert.equal(st.payload.step, 1)
    assert.equal(seam.progressProjector.snapshot(sid).phase, 'tool')
    assert.match(seam.progressProjector.snapshot(sid).label, /^忙一下… · 第 1 步 · \d+s$/)
    assert.equal(sse.body().includes('SECRET-ARGS'), false)
    assert.equal(sse.body().includes('bash'), false)
    sse.close()
  } finally { env.cleanup() }
})

test('接线 M-3：sayService 的 digest 由 progressProjector.digest 提供（goalGist 命中规则；模型正文不再进入 digest）', async () => {
  const sid = 's-digest-wire'
  const calls = []
  const agent = {
    inbox: { nextStep: 0, nextTurn: 0 },
    session: { id: sid, ownEvents: () => [] },
    steer: (m) => { calls.push({ method: 'steer', m }) },
    followup: (m) => { calls.push({ method: 'followup', m }) },
    inject: (m) => { calls.push({ method: 'inject', m }) },
    cancel: () => { calls.push({ method: 'cancel' }) },
  }
  const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
  try {
    const { h } = env
    const seam = h.ctx.__lysmorTest
    const session = { id: sid }
    await h.ctx.emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    await h.ctx.emit('session/event', session, { type: 'step/start', data: { turn: 1, step: 2 } })
    // 真实嵌套 shape 的用户消息 → projector goalGist
    await h.ctx.emit('session/event', session, { type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '任务：把输出存到 out.txt' }] } } })
    // 模型正文不应进入 digest（旧 digestFor 会从 ownEvents/sayDigests 取 last 模型正文）
    await h.ctx.emit('session/event', session, { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'ZEBRA-UNIQUE-TOKEN-9z' }] } } })
    const d = seam.progressProjector.digest(sid)
    assert.equal(d.task, '任务：把输出存到 out.txt')
    assert.equal(d.step, '第 2 步')
    assert.equal(d.last, '她在说')
    assert.equal(JSON.stringify(d).includes('ZEBRA'), false, 'digest 不含模型正文')
    // /voice/say：文本含模型独有词 ZEBRA → 不命中 digest → 默认 work/L1（旧正文版 digest 会判 rule）
    const rModel = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '继续 ZEBRA-UNIQUE-TOKEN-9z', utteranceId: 'u-digest-model' } })
    assert.equal(rModel.status, 200, rModel.body)
    assert.equal(rModel.json.ok, true)
    assert.equal(rModel.json.route.route, 'work')
    assert.equal(rModel.json.route.source, 'default', '模型正文不在 digest：规则不命中 → 默认 work/L1')
    assert.equal(rModel.json.admission.action, 'steer')
    // 文本含 goalGist 里的 out.txt → 命中 digest → rule work/L1
    const rGoal = await h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '改成 out.txt', utteranceId: 'u-digest-goal' } })
    assert.equal(rGoal.status, 200, rGoal.body)
    assert.equal(rGoal.json.route.route, 'work')
    assert.equal(rGoal.json.route.source, 'rule', 'digest.task 来自 projector.goalGist（out.txt 命中）')
    assert.equal(rGoal.json.route.why, '实体+digest')
    assert.equal(calls.filter((c) => c.method === 'steer').length, 2)
  } finally { env.cleanup() }
})

// ── 3. M6-3 真实日志回放回归（B-1 / H-2 / H-3 / M-1 / M-2 / M-4）─────────────

test('M-1：真实工具名映射补齐（shell/fs-read/fs-write/web/subagent/other），收窄 sh 后缀误判', () => {
  const cases = [
    ['ops_bash', 'shell'], ['pwsh', 'shell'], ['run_code', 'shell'], ['bash', 'shell'], ['run_command', 'shell'], ['powershell', 'shell'],
    ['read', 'fs-read'], ['glob', 'fs-read'], ['grep', 'fs-read'], ['ops_glob', 'fs-read'], ['ops_grep', 'fs-read'],
    ['ops_inspect_local_file', 'fs-read'], ['ops_read_files', 'fs-read'], ['ops_stat', 'fs-read'], ['read_image', 'fs-read'], ['design_git_read', 'fs-read'],
    ['write', 'fs-write'], ['edit', 'fs-write'], ['apply_patch', 'fs-write'], ['ops_remove', 'fs-write'],
    ['web_fetch', 'web'], ['web_search', 'web'], ['read_url', 'web'],
    ['list_agents', 'subagent'], ['wait_agent', 'subagent'], ['agent_teams_status', 'subagent'], ['subagent', 'subagent'],
    ['todo_write', 'other'], ['create_goal', 'other'], ['update_goal', 'other'], ['job_list', 'other'], ['job_output', 'other'],
    ['run_design_skill', 'other'], ['unlag_refresh', 'other'], ['lysmor_push', 'other'], ['lysmor_memory', 'other'],
    ['compress', 'other'], ['decompress', 'other'], ['send_message', 'other'], ['plugin_manager', 'other'], ['progress_update', 'other'],
    ['get_goal', 'other'], ['ask_user_question', 'other'], ['research', 'search'], ['advanced_search', 'search'], ['schedule_list', 'schedule'],
    ['mcp__srv-e3b0c44298fc1c14__get_chrome_connect_cli', 'web'],
  ]
  for (const [name, want] of cases) assert.equal(categorizeTool(name), want, name + ' → ' + want)
  // 后缀 sh 不再泛命中
  assert.notEqual(categorizeTool('unlag_refresh'), 'shell')
  assert.notEqual(categorizeTool('lysmor_push'), 'shell')
})

test('B-1：turn/end 后注入 user/message 不复活（idle/aborted），elapsed 冻结、不刷 feedback、tick null、TTL 可淘汰；仅 turn/start 重开', () => {
  let t = 0
  const p = createProgressProjector({ now: () => t, idleTtlMs: 300000 })
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  t = 500
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 1 } })
  t = 1000
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: 'read', callId: 'c1' } })
  t = 1500
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c1' } })
  t = 2000
  p.onEvent('s', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(p.frame('s').phase, 'idle')
  assert.equal(p.frame('s').elapsedMs, 2000)
  assert.equal(p.snapshot('s').silentMs, 0)
  assert.equal(p.digest('s').task, '')
  assert.deepEqual(p.statePayload('s'), { phase: 'idle', turn: 1, step: 1, elapsedMs: 2000 }, '消费 turn/end 的 work/state')
  // 结束态只有 turn/start 能重新打开：其它事件（含迟到 tool/result、assistant/message）不复活
  for (const ev of [
    { type: 'step/start', data: { turn: 1, step: 2 } },
    { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'X' }] } } },
    { type: 'tool/call', data: { turn: 1, name: 'bash', callId: 'late' } },
    { type: 'tool/result', data: { turn: 1, callId: 'late' } },
    { type: 'turn/finalizing', data: { turn: 1 } },
  ]) {
    const rr = p.onEvent('s', ev)
    assert.equal(rr.stateChanged, false, 'ended ignores ' + ev.type)
    assert.equal(p.frame('s').phase, 'idle', ev.type)
    assert.equal(p.frame('s').elapsedMs, 2000, ev.type)
    assert.equal(p.snapshot('s').silentMs, 0, 'ended ignores 不刷新 feedback ' + ev.type)
    assert.equal(p.statePayload('s'), null, ev.type)
  }
  const kinds = [
    'dsh-context-compression', 'dsh-rewind', 'time-context', 'runtime-context', 'agent-instructions',
    'skill-catalog', 'agent-message', 'subagent-settled', 'agent-teams', 'ptc-mode', 'compact-checkpoint',
    'plugin:dsh-lysmor-companion/volatile',
  ]
  let now = 2000
  for (const kind of kinds) {
    now += 10
    t = now
    let r = p.onEvent('s', { type: 'user/message', data: { role: 'user', source: { kind }, content: [{ type: 'text', text: 'INJECTED-' + kind }] } })
    assert.equal(r.stateChanged, false, kind)
    r = p.onEvent('s', { type: 'user/message', data: { message: { role: 'user', source: { kind }, content: [{ type: 'text', text: 'INJECTED-NESTED-' + kind }] } } })
    assert.equal(r.stateChanged, false, 'nested ' + kind)
    const f = p.frame('s')
    assert.equal(f.phase, 'idle', kind)
    assert.equal(f.elapsedMs, 2000, 'elapsed 冻结 ' + kind)
    const snap = p.snapshot('s')
    assert.equal(snap.label, '空闲', kind)
    assert.equal(snap.silentMs, now - 2000, '不刷新 feedback（lastFeedbackAt 仍为 turn/end 的 2000） ' + kind)
    assert.equal(p.digest('s').task, '', '不写 goalGist ' + kind)
    assert.equal(p.tick('s'), null, 'tick null ' + kind)
    assert.equal(p.statePayload('s'), null)
  }
  // 结束后的真实用户消息同样不复活、不写 gist、不刷 feedback
  t = 5000
  const rLate = p.onEvent('s', { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'LATE-USER' }] } })
  assert.equal(rLate.stateChanged, false)
  assert.equal(p.frame('s').phase, 'idle')
  assert.equal(p.frame('s').elapsedMs, 2000)
  assert.equal(p.snapshot('s').silentMs, 3000)
  assert.equal(p.digest('s').task, '')
  assert.equal(p.tick('s'), null)
  // 仅 turn/start 能重新打开
  t = 6000
  p.onEvent('s', { type: 'turn/start', data: { turn: 2 } })
  assert.equal(p.frame('s').phase, 'thinking')
  assert.equal(p.frame('s').turn, 2)
  assert.equal(p.frame('s').elapsedMs, 0)
  t = 7000
  const reopened = p.tick('s')
  assert.ok(reopened)
  assert.equal(reopened.payload.elapsedMs, 1000)
  // TTL：endedAt 保留 → 到期可淘汰
  let tt = 0
  const pt = createProgressProjector({ now: () => tt, idleTtlMs: 1000 })
  pt.onEvent('ttl', { type: 'turn/start', data: { turn: 1 } })
  tt = 100
  pt.onEvent('ttl', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  tt = 200
  pt.onEvent('ttl', { type: 'user/message', data: { role: 'user', source: { kind: 'dsh-context-compression' }, content: [{ type: 'text', text: 'INJECTED' }] } })
  tt = 1100
  assert.ok(pt.sessions().includes('ttl'), '恰好 TTL 仍保留')
  assert.equal(pt.tick('ttl'), null)
  tt = 1101
  assert.equal(pt.sessions().includes('ttl'), false, 'TTL 到期可淘汰')
  assert.equal(pt.frame('ttl').phase, 'idle')
  // aborted 结束态同样不被注入复活
  let ta = 0
  const pa = createProgressProjector({ now: () => ta, idleTtlMs: 300000 })
  pa.onEvent('a', { type: 'turn/start', data: { turn: 1 } })
  ta = 100
  pa.onEvent('a', { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })
  ta = 200
  assert.equal(pa.onEvent('a', { type: 'user/message', data: { role: 'user', source: { kind: 'dsh-rewind' }, content: [{ type: 'text', text: 'X' }] } }).stateChanged, false)
  assert.equal(pa.frame('a').phase, 'aborted')
  assert.equal(pa.frame('a').elapsedMs, 100)
  assert.equal(pa.tick('a', 2000), null)
  // 无状态 user/message 不创建状态
  const p3 = createProgressProjector({ now: () => 0 })
  assert.equal(p3.onEvent('fresh', { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: 'HELLO' }] } }).stateChanged, false)
  assert.deepEqual(p3.sessions(), [])
})

test('H-3：user/message 只接受真实用户（role=user 且 source.kind=user 或缺失）；注入 kind 不覆盖 goalGist/不刷 feedback', () => {
  const c = makeClock(1000)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  let r = p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '顶层真实用户目标' }] } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.frame('s').goalGist, '顶层真实用户目标')
  assert.equal(p.digest('s').task, '顶层真实用户目标')
  // 嵌套 msg.source.kind='user'
  c.set(2000)
  p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '嵌套真实用户目标' }] } } })
  assert.equal(p.frame('s').goalGist, '嵌套真实用户目标')
  assert.equal(p.digest('s').task, '嵌套真实用户目标')
  assert.equal(p.snapshot('s').silentMs, 0, '真实用户刷新 feedback')
  // 各类注入：不覆盖 goalGist、不刷新 feedback
  const injected = [
    'time-context', 'runtime-context', 'agent-instructions', 'skill-catalog', 'agent-message', 'subagent-settled',
    'agent-teams', 'ptc-mode', 'dsh-context-compression', 'dsh-rewind', 'compact-checkpoint',
    'plugin:dsh-lysmor-companion/volatile', 'yugoo-design', 'tool-jobs', 'goal', 'model-selection',
  ]
  c.set(3000)
  for (const kind of injected) {
    r = p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind }, content: [{ type: 'text', text: 'INJ-TOP-' + kind }] } })
    assert.equal(r.stateChanged, false)
    r = p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'user', source: { kind }, content: [{ type: 'text', text: 'INJ-MSG-' + kind }] } } })
    assert.equal(r.stateChanged, false)
    assert.equal(p.frame('s').goalGist, '嵌套真实用户目标', kind)
    assert.equal(p.digest('s').task, '嵌套真实用户目标', kind)
    assert.equal(JSON.stringify(p.digest('s')).includes('INJ-'), false)
  }
  assert.equal(p.snapshot('s').silentMs, 1000, '注入不刷新 feedback（now=3000，lastFeedbackAt=2000）')
  // kind='agent-message' 即使 role=user 也被拒
  c.set(4000)
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'LEAD-MSG' }] } })
  assert.equal(p.frame('s').goalGist, '嵌套真实用户目标')
  // 无 source 的旧 fixture 仍接受（顶层 / 嵌套）
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '旧 fixture 无 source' }] } })
  assert.equal(p.frame('s').goalGist, '旧 fixture 无 source')
  p.onEvent('s', { type: 'user/message', data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '嵌套旧 fixture' }] } } })
  assert.equal(p.frame('s').goalGist, '嵌套旧 fixture')
  // 缺 role 的消息拒绝
  p.onEvent('s', { type: 'user/message', data: { turn: 1, content: [{ type: 'text', text: 'NO-ROLE' }] } })
  assert.equal(p.frame('s').goalGist, '嵌套旧 fixture')
  // 活跃轮内真实 user 消息只更新 goalGist/feedback，不改变 phase
  p.onEvent('s', { type: 'assistant/message', data: { turn: 1 } })
  assert.equal(p.frame('s').phase, 'streaming')
  p.onEvent('s', { type: 'user/message', data: { turn: 1, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'steer 目标' }] } })
  assert.equal(p.frame('s').phase, 'streaming')
  assert.equal(p.frame('s').goalGist, 'steer 目标')
  // 无状态 user/message 不创建状态
  const p2 = createProgressProjector({ now: () => 0 })
  p2.onEvent('x', { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'X' }] } })
  assert.deepEqual(p2.sessions(), [])
})

test('H-2：PTC 内层派发细化当前工具类别（不离开 tool、不改 startedAt、不存 name/arguments）；job/registered 仅读 kind；外层 tool/result 才回 thinking', () => {
  const c = makeClock(1000)
  const { p } = c
  const SECRET_ARGS = 'SECRET-PTC-ARGS'
  const SECRET_RESULT = 'SECRET-PTC-RESULT'
  const SECRET_CMD = 'SECRET-COMMAND-TEXT'
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  c.set(1500)
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 46 } })
  c.set(2000)
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 46, name: 'run_code', callId: 'call_root' } })
  assert.equal(p.frame('s').phase, 'tool')
  assert.equal(p.frame('s').tool.category, 'shell')
  assert.equal(p.snapshot('s').label, '跑命令… · 第 46 步 · 0s')
  // 内层 read → fs-read（state changed、仍在 tool）
  c.set(5000)
  let r = p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'call_root', parentCallId: 'call_root', subCallId: 'call_root:ptc:1', name: 'read', arguments: { file_path: '/secret/' + SECRET_ARGS } } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(r.state, { phase: 'tool', turn: 1, step: 46, category: 'fs-read', elapsedMs: 4000 })
  assert.deepEqual(p.statePayload('s'), { phase: 'tool', turn: 1, step: 46, category: 'fs-read', elapsedMs: 4000 })
  let f = p.frame('s')
  assert.equal(f.phase, 'tool')
  assert.equal(f.tool.category, 'fs-read')
  assert.equal(f.tool.startedAt, 2000, 'PTC 不改 startedAt（仍从外层 tool/call 计时）')
  assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'])
  assert.equal(p.snapshot('s').category, 'fs-read')
  assert.equal(p.snapshot('s').label, '看文件… · 第 46 步 · 3s')
  // 内层 dispatch 结束：不离开 tool、不改变 category、不刷新 feedback
  c.set(8000)
  r = p.onEvent('s', { type: 'tool/ptc-dispatch', data: { rootCallId: 'call_root', parentCallId: 'call_root', subCallId: 'call_root:ptc:1', name: 'read', arguments: { file_path: '/secret' }, isError: false, content: [{ type: 'text', text: SECRET_RESULT }] } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.frame('s').phase, 'tool')
  assert.equal(p.frame('s').tool.category, 'fs-read')
  assert.equal(p.snapshot('s').silentMs, 6000, 'PTC 事件不刷新 feedback')
  // 内层 pwsh → shell
  c.set(9000)
  r = p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'call_root', subCallId: 'call_root:ptc:2', name: 'pwsh', arguments: { command: 'echo ' + SECRET_ARGS } } })
  assert.equal(r.stateChanged, true)
  assert.equal(r.state.category, 'shell')
  assert.equal(p.snapshot('s').label, '跑命令… · 第 46 步 · 7s')
  // 内层 read 再回来 → fs-read
  c.set(10000)
  r = p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'call_root', subCallId: 'call_root:ptc:3', name: 'read', arguments: {} } })
  assert.equal(r.stateChanged, true)
  assert.equal(p.snapshot('s').category, 'fs-read')
  // job/registered：只读 kind，不读 label；类别 fs-read 时保持
  r = p.onEvent('s', { type: 'job/registered', data: { jobId: 'j1', kind: 'pwsh', label: 'echo ' + SECRET_CMD, toolCall: { callId: 'call_root:ptc:3', rootCallId: 'call_root' } } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.snapshot('s').category, 'fs-read')
  // 外层 tool/result（callId 在 data.message.toolCallId）才回 thinking
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 46, message: { role: 'tool', toolCallId: 'call_root', source: { kind: 'tool', callId: 'call_root' } } } })
  assert.equal(p.frame('s').phase, 'thinking')
  assert.equal(p.frame('s').tool, undefined)
  // job/registered 在类别 other 时作 shell 信号
  c.set(11000)
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 47, name: 'run_code', callId: 'call_root2' } })
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 47, callId: 'call_root2' } })
  c.set(12000)
  p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 48, name: 'unknown_thing', callId: 'call_u' } })
  assert.equal(p.snapshot('s').category, 'other')
  r = p.onEvent('s', { type: 'job/registered', data: { jobId: 'j2', kind: 'bash', label: SECRET_CMD, toolCall: { callId: 'call_u' } } })
  assert.equal(r.stateChanged, true)
  assert.equal(p.snapshot('s').category, 'shell')
  assert.equal(p.snapshot('s').label.includes(SECRET_CMD), false)
  c.set(13000)
  p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 48, callId: 'call_u' } })
  assert.equal(p.frame('s').phase, 'thinking')
  // tool 期外 PTC / job 事件忽略（thinking 时、turn/end 后）
  r = p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'x', name: 'read', arguments: {} } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.frame('s').phase, 'thinking')
  assert.equal(p.frame('s').tool, undefined)
  p.onEvent('s', { type: 'tool/ptc-dispatch', data: { name: 'read' } })
  assert.equal(p.frame('s').phase, 'thinking')
  c.set(14000)
  p.onEvent('s', { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  r = p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { name: 'read', arguments: {} } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.frame('s').phase, 'idle')
  r = p.onEvent('s', { type: 'job/registered', data: { kind: 'bash', label: SECRET_CMD } })
  assert.equal(r.stateChanged, false)
  assert.equal(p.frame('s').phase, 'idle')
  // 泄漏：内层 name/arguments/结果/命令 label 不出现在任何投影输出
  const p2 = makeClock(0)
  p2.p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p2.p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 1 } })
  p2.p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 1, name: 'run_code', callId: 'r1' } })
  const outs = []
  const snap = () => outs.push({ f: p2.p.frame('s'), sn: p2.p.snapshot('s'), d: p2.p.digest('s'), st: p2.p.statePayload('s'), t: p2.p.tick('s', 2000) })
  snap()
  p2.p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { rootCallId: 'r1', subCallId: 'r1:ptc:1', name: 'read', arguments: { file_path: '/secret/PTC-ARG-TOKEN' } } })
  snap()
  p2.p.onEvent('s', { type: 'tool/ptc-dispatch', data: { rootCallId: 'r1', subCallId: 'r1:ptc:1', name: 'read', arguments: { file_path: '/secret/PTC-ARG-TOKEN' }, content: [{ type: 'text', text: 'PTC-RESULT-TOKEN' }] } })
  snap()
  p2.p.onEvent('s', { type: 'job/registered', data: { kind: 'pwsh', label: 'PTC-COMMAND-TOKEN' } })
  snap()
  const blob = JSON.stringify(outs)
  for (const bad of ['PTC-ARG-TOKEN', 'PTC-RESULT-TOKEN', 'PTC-COMMAND-TOKEN', 'ptc-dispatch', 'call_root', 'subCallId', 'arguments', '"name"']) {
    assert.equal(blob.includes(bad), false, '投影输出不得含 ' + bad)
  }
  // 无外层 tool 的纯 PTC / job 事件不创建/改变状态
  const p3 = createProgressProjector({ now: () => 0 })
  p3.onEvent('q', { type: 'tool/ptc-dispatch-start', data: { name: 'read', arguments: {} } })
  p3.onEvent('q', { type: 'tool/ptc-dispatch', data: { name: 'read', content: 'x' } })
  p3.onEvent('q', { type: 'job/registered', data: { kind: 'bash', label: 'x' } })
  assert.deepEqual(p3.sessions(), [])
  // 事件缺失保持原行为：只有 run_code 时仍为 shell
  const p4 = makeClock(0)
  p4.p.onEvent('r', { type: 'turn/start', data: { turn: 1 } })
  p4.p.onEvent('r', { type: 'tool/call', data: { turn: 1, name: 'run_code', callId: 'c1' } })
  assert.equal(p4.p.snapshot('r').category, 'shell')
  assert.equal(p4.p.snapshot('r').label.startsWith('跑命令…'), true)
  // session header 与未知事件忽略
  const p5 = makeClock(0)
  assert.equal(p5.p.onEvent('h', { type: 'session', version: 4, id: 'h', createdAt: 0 }).stateChanged, false)
  assert.deepEqual(p5.p.sessions(), [])
})

test('M-2：并行/连续 tool/call 按 callId 维护 pending；逐个 result 才离开 tool；反序也能正确；无 callId 移除最早', () => {
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 1 } })
  p.onEvent('s', { type: 'step/start', data: { turn: 1, step: 2 } })
  c.set(1000)
  let r = p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 2, name: 'read', callId: 'c1' } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(p.statePayload('s'), { phase: 'tool', turn: 1, step: 2, category: 'fs-read', elapsedMs: 1000 })
  c.set(2000)
  r = p.onEvent('s', { type: 'tool/call', data: { turn: 1, step: 2, name: 'bash', callId: 'c2' } })
  assert.equal(r.stateChanged, true)
  assert.deepEqual(r.state, { phase: 'tool', turn: 1, step: 2, category: 'shell', elapsedMs: 2000 })
  assert.deepEqual(p.statePayload('s'), { phase: 'tool', turn: 1, step: 2, category: 'shell', elapsedMs: 2000 })
  let f = p.frame('s')
  assert.deepEqual(f.tool, { category: 'shell', startedAt: 2000 }, '当前 tool 取最新 call')
  assert.deepEqual(Object.keys(f.tool).sort(), ['category', 'startedAt'])
  // c1 result：c2 未完成 → 仍 tool，类别仍是 c2 shell
  c.set(3000)
  r = p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 2, message: { role: 'tool', toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' } } } })
  assert.equal(r.stateChanged, false, '移除 c1 后仍是 tool|1|2|shell，无可见变化')
  assert.equal(p.frame('s').phase, 'tool')
  assert.deepEqual(p.frame('s').tool, { category: 'shell', startedAt: 2000 })
  assert.equal(p.snapshot('s').category, 'shell')
  // c2 result（data.callId 兼容）→ pending 清空回 thinking
  c.set(4000)
  r = p.onEvent('s', { type: 'tool/result', data: { turn: 1, step: 2, callId: 'c2' } })
  assert.equal(r.stateChanged, true)
  assert.equal(p.frame('s').phase, 'thinking')
  assert.equal(p.frame('s').tool, undefined)
  assert.deepEqual(p.statePayload('s'), { phase: 'thinking', turn: 1, step: 2, elapsedMs: 4000 })
  // 反序：c1 fs-read @1000、c2 shell @2000；c2 先 result → 回到 c1 fs-read（startedAt 1000）；c1 result 才 thinking
  const c2 = makeClock(0)
  const q = c2.p
  q.onEvent('t', { type: 'turn/start', data: { turn: 1 } })
  q.onEvent('t', { type: 'step/start', data: { turn: 1, step: 1 } })
  c2.set(1000)
  q.onEvent('t', { type: 'tool/call', data: { turn: 1, step: 1, name: 'read', callId: 'c1' } })
  q.statePayload('t')
  c2.set(2000)
  q.onEvent('t', { type: 'tool/call', data: { turn: 1, step: 1, name: 'shell', callId: 'c2' } })
  q.statePayload('t')
  c2.set(3000)
  r = q.onEvent('t', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c2' } })
  assert.equal(r.stateChanged, true)
  assert.equal(q.frame('t').phase, 'tool')
  assert.deepEqual(q.frame('t').tool, { category: 'fs-read', startedAt: 1000 }, 'c2 完成后当前 tool 回到 c1')
  assert.equal(q.snapshot('t').category, 'fs-read')
  assert.equal(q.snapshot('t').label, '看文件… · 第 1 步 · 2s')
  assert.deepEqual(q.statePayload('t'), { phase: 'tool', turn: 1, step: 1, category: 'fs-read', elapsedMs: 3000 })
  c2.set(4000)
  r = q.onEvent('t', { type: 'tool/result', data: { turn: 1, step: 1, callId: 'c1' } })
  assert.equal(r.stateChanged, true)
  assert.equal(q.frame('t').phase, 'thinking')
  assert.equal(q.frame('t').tool, undefined)
  // 单 call 原行为不变
  const c3 = makeClock(0)
  const s = c3.p
  s.onEvent('u', { type: 'turn/start', data: { turn: 1 } })
  c3.set(100)
  s.onEvent('u', { type: 'tool/call', data: { turn: 1, name: 'read', callId: 'x1' } })
  assert.equal(s.snapshot('u').label, '看文件… · 0s')
  c3.set(600)
  s.onEvent('u', { type: 'tool/result', data: { turn: 1, callId: 'x1' } })
  assert.equal(s.frame('u').phase, 'thinking')
  // 无 callId 的旧 fixture：两次 call + 两次 result 依次移除最早
  const c4 = makeClock(0)
  const w = c4.p
  w.onEvent('v', { type: 'turn/start', data: { turn: 1 } })
  w.onEvent('v', { type: 'tool/call', data: { turn: 1, name: 'read' } })
  w.onEvent('v', { type: 'tool/call', data: { turn: 1, name: 'bash' } })
  w.onEvent('v', { type: 'tool/result', data: { turn: 1 } })
  assert.equal(w.frame('v').phase, 'tool', '无 callId 时只移除最早一项')
  assert.equal(w.snapshot('v').category, 'shell')
  w.onEvent('v', { type: 'tool/result', data: { turn: 1 } })
  assert.equal(w.frame('v').phase, 'thinking')
  // call 无 callId、result 带 callId（旧 fixture）：唯一项可配对移除
  const c5 = makeClock(0)
  const z = c5.p
  z.onEvent('z', { type: 'turn/start', data: { turn: 1 } })
  z.onEvent('z', { type: 'tool/call', data: { turn: 1, name: 'read' } })
  z.onEvent('z', { type: 'tool/result', data: { turn: 1, message: { toolCallId: 'legacy' } } })
  assert.equal(z.frame('z').phase, 'thinking')
})

test('M-4：tool 期 label Ns = 当前工具已运行时长（now - tool.startedAt）；thinking 用 turn elapsed；elapsedMs/silentMs 语义不变', () => {
  const c = makeClock(0)
  const { p } = c
  p.onEvent('s', { type: 'turn/start', data: { turn: 3 } })
  c.set(100000)
  p.onEvent('s', { type: 'step/start', data: { turn: 3, step: 46 } })
  p.onEvent('s', { type: 'tool/call', data: { turn: 3, step: 46, name: 'run_code', callId: 'r1' } })
  assert.equal(p.snapshot('s').label, '跑命令… · 第 46 步 · 0s')
  c.set(145000)
  const f = p.frame('s')
  assert.equal(f.elapsedMs, 145000, 'elapsedMs 仍是 turn elapsed')
  assert.equal(f.toolElapsedMs, 45000)
  const snap = p.snapshot('s')
  assert.equal(snap.label, '跑命令… · 第 46 步 · 45s', '工具 45s 显示 45s 而非 turn elapsed')
  assert.equal(snap.elapsedMs, 145000, 'elapsedMs 语义不变（turn elapsed）')
  assert.equal(snap.silentMs, 45000, 'silentMs = now - lastFeedbackAt（工具期持续增长）')
  const tk = p.tick('s', 145000)
  assert.ok(tk)
  assert.deepEqual(tk.payload, { turn: 3, step: 46, elapsedMs: 145000, silentMs: 45000 })
  assert.deepEqual(Object.keys(tk.payload).sort(), ['elapsedMs', 'silentMs', 'step', 'turn'])
  // PTC 改类别后仍从外层 tool.startedAt 计时
  p.onEvent('s', { type: 'tool/ptc-dispatch-start', data: { name: 'read', arguments: {} } })
  assert.equal(p.snapshot('s').label, '看文件… · 第 46 步 · 45s')
  c.set(146000)
  assert.equal(p.snapshot('s').label, '看文件… · 第 46 步 · 46s')
  // tool/result 后回 thinking：label 秒数回 turn elapsed
  p.onEvent('s', { type: 'tool/result', data: { turn: 3, step: 46, callId: 'r1' } })
  assert.equal(p.snapshot('s').label, '她在想… · 146s')
  assert.equal(p.frame('s').elapsedMs, 146000)
  assert.equal(p.snapshot('s').elapsedMs, 146000)
  assert.equal(p.snapshot('s').silentMs, 0)
  // thinking 用 turn elapsed
  c.set(149000)
  assert.equal(p.snapshot('s').label, '她在想… · 149s')
  // 直接 labelFor 的新旧契约
  assert.equal(labelFor({ phase: 'tool', step: 46, elapsedMs: 379887, toolElapsedMs: 41000, tool: { category: 'shell' } }), '跑命令… · 第 46 步 · 41s')
  assert.equal(labelFor({ phase: 'tool', step: 2, elapsedMs: 8000, tool: { category: 'fs-read' } }), '看文件… · 第 2 步 · 8s', '旧帧无 toolElapsedMs 回落 elapsedMs')
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
