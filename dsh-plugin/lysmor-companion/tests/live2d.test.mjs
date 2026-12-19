/** Live2D 动作表与队列：纯函数 + 客户端动作表同步（防两处漂移）。 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { MOTIONS, PRESETS, normalizeAction, allowedActions, describeActions, createActionQueue, normalizeCommand, DEFAULT_DURATION_MS } from '../src/live2d.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')

test('动作表：motion 与 preset 各自 id 唯一，且模型 model3.json 里真的有这些 motion 组', () => {
  const ids = [...MOTIONS.map((m) => m.id), ...PRESETS.map((p) => p.id)]
  assert.equal(new Set(ids).size, ids.length, '动作 id 必须唯一')
  const model = JSON.parse(fs.readFileSync(path.join(here, '..', 'assets', 'live2d', 'model', 'c_0120.model3.json'), 'utf8'))
  const groups = Object.keys((model.FileReferences && model.FileReferences.Motions) || {})
  for (const m of MOTIONS) assert.ok(groups.includes(m.id), 'model3.json 缺 motion 组：' + m.id)
  for (const p of PRESETS) {
    assert.ok(p.ms >= 300 && p.ms <= 5000, p.id + ' 时长必须在 0.3~5s')
    assert.ok(p.tracks.length >= 1, p.id + ' 至少一条轨道')
    for (const tr of p.tracks) {
      assert.match(tr.id, /^Param[A-Za-z0-9_]+$/, p.id + ' 参数名不合规：' + tr.id)
      assert.ok(tr.keys.length >= 2, p.id + '/' + tr.id + ' 关键帧至少两帧')
      assert.equal(tr.keys[0][0], 0, p.id + '/' + tr.id + ' 首帧 t 必须为 0')
      assert.equal(tr.keys[tr.keys.length - 1][0], 1, p.id + '/' + tr.id + ' 末帧 t 必须为 1')
      for (let i = 1; i < tr.keys.length; i++) assert.ok(tr.keys[i][0] > tr.keys[i - 1][0], p.id + '/' + tr.id + ' 关键帧时间必须递增')
    }
  }
})

test('normalizeAction：id / 大小写 / 中文标签 / 未知动作', () => {
  assert.deepEqual(normalizeAction('bubble'), { ok: true, action: 'bubble', kind: 'motion' })
  assert.deepEqual(normalizeAction('SelfieQuick'), { ok: true, action: 'selfieQuick', kind: 'motion' })
  assert.deepEqual(normalizeAction('点头'), { ok: true, action: 'nod', kind: 'preset' })
  assert.deepEqual(normalizeAction(' 笑 '), { ok: true, action: 'smile', kind: 'preset' })
  assert.deepEqual(normalizeAction('害羞'), { ok: true, action: 'shy', kind: 'preset' })
  const bad = normalizeAction('跳舞')
  assert.equal(bad.ok, false)
  assert.match(bad.error, /未知动作：跳舞/)
  assert.deepEqual(bad.allowed, allowedActions())
  assert.equal(normalizeAction('').ok, false)
  assert.equal(normalizeAction(null).ok, false)
})

test('createActionQueue：seq 单调、since 只回新命令、无 since 不回放历史、TTL 与容量有界', () => {
  let t = 1000
  const q = createActionQueue({ now: () => t, ttlMs: 5000, max: 3 })
  assert.deepEqual(q.list(undefined), { latest: 0, items: [] })
  const a = q.push({ op: 'action', action: 'nod', kind: 'preset' })
  assert.equal(a.seq, 1)
  const b = q.push({ op: 'action', action: 'bubble', kind: 'motion' })
  assert.equal(b.seq, 2)
  assert.equal(q.latest(), 2)
  assert.deepEqual(q.list(0).items.map((x) => x.action), ['nod', 'bubble'])
  assert.deepEqual(q.list(1).items.map((x) => x.action), ['bubble'])
  assert.deepEqual(q.list(2).items, [])
  assert.deepEqual(q.list(undefined).items, [], '新打开的形象不补播历史命令')
  q.push({ op: 'action', action: 'smile', kind: 'preset' })
  q.push({ op: 'action', action: 'nod', kind: 'preset' })
  q.push({ op: 'action', action: 'shake', kind: 'preset' })
  assert.equal(q.size(), 3, '容量上限 3')
  assert.deepEqual(q.list(0).items.map((x) => x.action), ['smile', 'nod', 'shake'], '超容量时保留最新的 3 条')
  t += 6000
  assert.deepEqual(q.list(0).items, [], '超过 TTL 的命令不再补播')
  const c = q.push({ op: 'action', action: 'nod', kind: 'preset' })
  assert.equal(c.seq, 6, 'seq 单调递增（不因裁剪回退）')
  q.reset()
  assert.equal(q.latest(), 0)
})

test('normalizeCommand：params 直写 / motion / look / reset 的校验与边界', () => {
  const p = normalizeCommand({ op: 'params', params: { ParamAngleX: 20, ParamEyeLOpen: 0.4 }, durationMs: 300, easing: 'easeIn', hold: true })
  assert.equal(p.ok, true)
  assert.equal(p.item.op, 'params')
  assert.deepEqual(p.item.params, { ParamAngleX: 20, ParamEyeLOpen: 0.4 })
  assert.equal(p.item.durationMs, 300)
  assert.equal(p.item.easing, 'easeIn')
  assert.equal(p.item.hold, true)
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: 20 }, hold: true }).item.durationMs, 0)
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: 20 } }).item.durationMs, DEFAULT_DURATION_MS)
  assert.equal(normalizeCommand({ op: 'params', params: {} }).ok, false)
  assert.equal(normalizeCommand({ op: 'params', params: { 'bad name': 1 } }).ok, false)
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: 'x' } }).ok, false)
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: 1 }, easing: 'bounce' }).ok, false)
  const m = normalizeCommand({ op: 'motion', group: 'idle', index: 2, priority: 2 })
  assert.equal(m.ok, true)
  assert.equal(m.item.group, 'idle')
  assert.equal(m.item.index, 2)
  assert.equal(m.item.priority, 2)
  const l = normalizeCommand({ op: 'look', x: 2, y: -0.5 })
  assert.equal(l.item.x, 1)
  assert.equal(l.item.y, -0.5)
  assert.equal(normalizeCommand({ op: 'look', follow: true }).item.follow, true)
  assert.equal(normalizeCommand({ op: 'reset' }).item.op, 'reset')
  assert.equal(normalizeCommand({ op: 'nope' }).ok, false)
  assert.equal(normalizeCommand({}).ok, false)
  const legacy = normalizeCommand({ action: '点头' })
  assert.equal(legacy.ok, true)
  assert.equal(legacy.item.op, 'action')
  assert.equal(legacy.item.action, 'nod')
})

test('客户端动作表与 src/live2d.js 同步：preset id 一致，命令执行链路与参数引擎都在', () => {
  const block = clientSrc.slice(clientSrc.indexOf('var LIVE2D_PRESETS = {'), clientSrc.indexOf('function live2dSample'))
  assert.ok(block.length > 100, 'client 必须带 LIVE2D_PRESETS 表')
  for (const p of PRESETS) assert.ok(block.includes('    ' + p.id + ': {'), 'client 缺预设：' + p.id)
  assert.equal((block.match(/^    [a-zA-Z]+: \{/gm) || []).length, PRESETS.length, '客户端预设数量必须与宿主一致')
  assert.ok(clientSrc.includes("live2dActions: '/__lysmor-companion/live2d/actions'"), 'client 必须轮询动作队列')
  assert.ok(clientSrc.includes("live2dMeta: '/__lysmor-companion/live2d/meta'"), 'client 必须能上报参数范围')
  assert.ok(/live2dCommand\(model,\s*(items\[i\]|it|item)\)/.test(clientSrc), 'client 必须把队列/SSE 命令派发给形象')
  assert.ok(clientSrc.includes("typeof im.update === 'function'") && clientSrc.includes("im.on('beforeModelUpdate', live2dFrame)"), '参数必须在内部模型 update 后写入（保留 beforeModelUpdate 回退）')
  assert.ok(clientSrc.includes('setParameterValueById'), '参数必须写 Cubism 参数')
  assert.ok(clientSrc.includes('ResizeObserver'), '舞台尺寸必须跟随容器')
  assert.ok(clientSrc.includes("model.anchor.set(0.5, 0.5)"), 'fit 必须按模型画布尺寸 + anchor')
})

test('describeActions 覆盖两端动作，给 LLM 的提示不空', () => {
  const text = describeActions()
  assert.match(text, /模型动作：/)
  assert.match(text, /参数动作：/)
  for (const id of [...MOTIONS.map((m) => m.id), ...PRESETS.map((p) => p.id)]) assert.ok(text.includes(id), '说明缺动作：' + id)
})

test('弹窗位置与 LLM 控制：拖拽移动弹窗而不是模型，关闭复位，通话中固定打开，命令常驻执行', () => {
  // 拖拽：改的是弹窗锚点位移（HER_UI.drag），不再是模型自身的 transform。
  assert.ok(clientSrc.includes('herSet({ drag: { x: d.ox + dx, y: d.oy + dy } })'), '拖拽必须改弹窗位移')
  assert.equal(clientSrc.includes("translate(' + pos.x + 'px,' + pos.y + 'px')"), false, '模型不得再被拖拽平移')
  assert.ok(clientSrc.includes('HER_UI.dragging = true'), '拖拽期间必须抑制悬停自动收起')
  assert.ok(clientSrc.includes('if (herLocked() || HER_UI.dragging) return'), '悬停收起必须尊重通话与拖拽状态')
  // 关闭复位：herClose 与悬停收起都清空位移。
  const closeBlock = clientSrc.slice(clientSrc.indexOf('function herClose()'), clientSrc.indexOf('var HER_HIDDEN_KEY'))
  assert.ok(closeBlock.includes('HER_UI.drag = null'), '关闭必须回到初始位置')
  // 通话/录音期间固定打开。
  assert.ok(clientSrc.includes('function herLocked() { return herCallOn() || HER_CTL.rec === true }'), '通话/录音必须锁定弹窗')
  assert.ok(clientSrc.includes("(rec || herCallOn()) ? null : jsx('button', { key: 'x'"), '通话中不出收起按钮')
  assert.ok(clientSrc.includes('var open = bound && !HER_UI.hidden && HER_UI.open === true'), '按会话弹窗只在悬停打开（通话的全局可见性由 HUD/视频窗负责）')
  // 形象常驻（隐藏而不是卸载），LLM 命令在弹窗关闭时也能执行；新命令到达会打开弹窗。
  assert.ok(clientSrc.includes("jsx(HerStage, { key: 'st', onDouble: openCall, active: !herCallOn() })"), '形象必须常驻挂载（通话中由全局弹窗按优先级接管同一舞台）')
  assert.equal(clientSrc.includes("open ? jsx(HerStage"), false, '不得在关闭时卸载形象')
  assert.ok(clientSrc.includes('var seen = null'), '首次轮询必须省略 since，不补播历史命令')
  assert.ok(clientSrc.includes("seen == null ? '' : '?since=' + seen"), '首次轮询用无 since 的目录快照初始化 seen')
  assert.ok(clientSrc.includes('herSet({ open: true })'), '新命令到达时必须打开弹窗让她演出来')
})

test('模型感知校验：当前模型没有的 motion/expression 被拒绝，preset 仍可用', () => {
  const ctx = { motionGroups: [{ group: 'idle', count: 1 }], expressions: [{ name: 'blush' }] }
  assert.equal(normalizeAction('selfie', ctx).ok, false)
  assert.equal(normalizeAction('nod', ctx).ok, true, '参数预设不依赖模型 motion 组')
  assert.equal(normalizeAction('selfie').ok, true, '未传 ctx 的旧调用保持兼容')
  assert.equal(normalizeCommand({ op: 'motion', group: 'selfie' }, ctx).ok, false)
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle' }, ctx).ok, true)
  assert.equal(normalizeCommand({ op: 'expression', name: 'heart' }, ctx).ok, false)
  assert.equal(normalizeCommand({ op: 'expression', name: 'blush' }, ctx).ok, true)
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: null } }).ok, false, 'null 不得被 Number() 变成 0')
  assert.equal(normalizeCommand({ op: 'params', params: { ParamAngleX: true } }).ok, false, '布尔不得被 Number() 变成 1')
  assert.equal(normalizeCommand({ op: 'motion', group: 'idle', priority: 0 }).ok, false, 'priority 0=NONE 不可播放')
})

test('客户端 Live2D 修正：视线先于预设、口型仅在发声时覆盖、reset 清表情与 perform 定时器', () => {
  const hook = clientSrc.slice(clientSrc.indexOf('function live2dAttachHook(model)'), clientSrc.indexOf('function live2dApplyExpression'))
  assert.ok(hook.indexOf("'ParamAngleX'") < hook.indexOf('var cur = model.__lxPreset'), 'look/follow 必须先于预设写入')
  assert.ok(hook.includes('if (lv > 0.001 || audible || model.__lxMouthActive)'), '静音时不得覆盖表情嘴型')
  const cmd = clientSrc.slice(clientSrc.indexOf('function live2dCommand(model, item)'), clientSrc.indexOf('function live2dDispatch'))
  assert.ok(cmd.includes('live2dCancelPerform()'), 'reset/新 perform 必须取消旧定时器')
  assert.ok(cmd.includes('live2dClearExpression(model)'), 'reset 与无表情情绪必须清掉残留 expression')
})
