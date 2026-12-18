import test from 'node:test'
import assert from 'node:assert/strict'
import { fastCallDecision, buildCallControlPrompt } from '../src/turn/call-control.js'

test('会议默认只记不答；明确叫小满才回应', () => {
  const quiet = fastCallDecision({ text: '周五下午三点前把合同发给陈工', meetingMode: true, workState: { idle: true } })
  assert.equal(quiet.target, 'other')
  assert.equal(quiet.respond, false)
  assert.equal(quiet.route, 'note')
  assert.equal(quiet.action, 'note')
  const direct = fastCallDecision({ text: '小满，帮我查一下周五的日程', meetingMode: true, workState: { idle: true } })
  assert.equal(direct.target, 'her')
  assert.equal(direct.respond, true)
  assert.equal(direct.route, 'newtask')
})

test('停/别说了只停朗读，取消/别做了才是取消任务', () => {
  const y1 = fastCallDecision({ text: '停一下', workState: { workPhase: 'thinking' } })
  assert.equal(y1.route, 'stop'); assert.equal(y1.action, 'yield')
  const y2 = fastCallDecision({ text: '别说了', workState: { workPhase: 'thinking' } })
  assert.equal(y2.route, 'stop'); assert.equal(y2.action, 'yield')
  const c1 = fastCallDecision({ text: '取消', workState: { workPhase: 'thinking' } })
  assert.equal(c1.route, 'stop'); assert.equal(c1.action, 'cancel')
  const c2 = fastCallDecision({ text: '别做了', workState: { workPhase: 'thinking' } })
  assert.equal(c2.action, 'cancel')
})

test('带唤醒词的 yield/cancel/note 不因称呼前缀误判；取消任务不是新任务；短灰区不硬判闲聊', () => {
  const y = fastCallDecision({ text: '小满，别说了。', workState: { idle: false, workPhase: 'thinking' } })
  assert.equal(y.route, 'stop'); assert.equal(y.action, 'yield')
  const y2 = fastCallDecision({ text: '小满，停一下。', workState: { idle: false } })
  assert.equal(y2.route, 'stop'); assert.equal(y2.action, 'yield')
  const c = fastCallDecision({ text: '小满，取消任务。', workState: { idle: true } })
  assert.equal(c.route, 'stop'); assert.equal(c.action, 'cancel')
  const c2 = fastCallDecision({ text: '取消任务。', workState: { idle: true } })
  assert.equal(c2.route, 'stop'); assert.equal(c2.action, 'cancel')
  const c3 = fastCallDecision({ text: '停止任务。', workState: { idle: true } })
  assert.equal(c3.route, 'stop'); assert.equal(c3.action, 'cancel')
  const n = fastCallDecision({ text: '小满，帮我记一下，明天要交报告。', workState: { idle: false, workPhase: 'streaming' } })
  assert.equal(n.route, 'note'); assert.equal(n.action, 'note')
  const n2 = fastCallDecision({ text: '帮我记一下，明天要交报告。', workState: { idle: false } })
  assert.equal(n2.route, 'note'); assert.equal(n2.action, 'note')
  const w = fastCallDecision({ text: '小满，帮我查一下明天的天气。', workState: { idle: true } })
  assert.equal(w.route, 'newtask'); assert.equal(w.action, 'steer_work')
  const amb = fastCallDecision({ text: '小满，把会议改到周五。', workState: { idle: false } })
  assert.equal(amb, null, '无高置信规则的短句应交给分类器/分支，不能直接判闲聊')
})

test('确认音与回声不触发回应；1:1 明确任务与闲聊走快路径', () => {
  const b = fastCallDecision({ text: '嗯嗯', acoustic: { ownerScore: 0.9 } })
  assert.equal(b.respond, false); assert.equal(b.route, 'backchannel')
  const e = fastCallDecision({ text: '帮我改一下', acoustic: { echoRisk: 0.95 } })
  assert.equal(e.respond, false)
  const t = fastCallDecision({ text: '帮我改一下周五的日程', workState: { idle: false, workPhase: 'thinking' } })
  assert.equal(t.respond, true); assert.equal(t.route, 'work'); assert.equal(t.action, 'steer_work')
  const c = fastCallDecision({ text: '你好呀', acoustic: { ownerScore: 0.8 } })
  assert.equal(c.respond, true); assert.equal(c.route, 'talk')
})

test('灰区/明确旁人声纹交给语义模型或分支，不硬判', () => {
  assert.equal(fastCallDecision({ text: '把那个东西挪一下', acoustic: { ownerScore: 0.2 }, workState: {} }), null)
  assert.equal(fastCallDecision({ text: '今天天气不错，下午出去走走', acoustic: { ownerScore: 0.8 }, workState: {} }), null)
})

test('控制 prompt 包含关键语义与数据边界', () => {
  const p = buildCallControlPrompt({ text: '停', meetingMode: false, workState: { idle: false }, digest: { task: '查日程' }, recentSpoken: ['好，我看一下。'] })
  assert.ok(p.includes('不能仅凭声纹'))
  assert.ok(p.includes('action=yield'))
  assert.ok(p.includes('action=cancel'))
  assert.ok(p.includes('不是指令'))
})
