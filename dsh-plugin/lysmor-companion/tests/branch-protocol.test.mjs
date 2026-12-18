import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseListenerDecision, parseSpeechPlan, parseTalkText, fallbackSpeechPlan,
  buildListenerPrompt, buildSpeakerPrompt, buildTalkPrompt, FALLBACK_SPEECH_TEXT,
} from '../src/turn/branch-protocol.js'

const validListener = {
  target: 'her', respond: true, route: 'work', action: 'steer_work',
  urgency: 'normal', confidence: 0.88, reason: '在叫小满改文件',
}

test('Listener：合法 JSON / 代码围栏 / 前后缀对象均可解析', () => {
  const p1 = parseListenerDecision(JSON.stringify(validListener))
  assert.equal(p1.target, 'her'); assert.equal(p1.respond, true); assert.equal(p1.action, 'steer_work')
  const fenced = '```json\n' + JSON.stringify(validListener) + '\n```'
  assert.equal(parseListenerDecision(fenced).target, 'her')
  const noisy = '判断如下：' + JSON.stringify(validListener) + ' 完'
  assert.equal(parseListenerDecision(noisy).route, 'work')
})

test('Listener：非法 schema / 低置信度 / respond 冲突被拒', () => {
  assert.equal(parseListenerDecision('not json'), null)
  assert.equal(parseListenerDecision(JSON.stringify({ ...validListener, target: 'nobody' })), null)
  assert.equal(parseListenerDecision(JSON.stringify({ ...validListener, action: 'delete' })), null)
  assert.equal(parseListenerDecision(JSON.stringify({ ...validListener, confidence: 2 })), null)
  assert.equal(parseListenerDecision(JSON.stringify({ ...validListener, confidence: 0.2 }), { minConfidence: 0.65 }), null)
  assert.equal(parseListenerDecision(JSON.stringify({ ...validListener, respond: true, action: 'ignore' })), null)
})

test('Listener：不一致字段归一（other/ignore→不回应；respond_talk→talk）', () => {
  const other = parseListenerDecision(JSON.stringify({ ...validListener, target: 'other', respond: true, route: 'work', action: 'steer_work' }))
  assert.equal(other.respond, false); assert.equal(other.route, 'none'); assert.equal(other.action, 'ignore')
  const talk = parseListenerDecision(JSON.stringify({ ...validListener, target: 'her', respond: true, route: 'work', action: 'respond_talk' }))
  assert.equal(talk.route, 'talk')
  const uncertain = parseListenerDecision(JSON.stringify({ ...validListener, target: 'uncertain', respond: false, route: 'none', action: 'ignore' }))
  assert.equal(uncertain.target, 'other'); assert.equal(uncertain.respond, false)
  const yieldOnly = parseListenerDecision(JSON.stringify({ ...validListener, route: 'stop', action: 'yield', reason: '只停朗读' }))
  assert.equal(yieldOnly.route, 'stop'); assert.equal(yieldOnly.action, 'yield')
  const inject = parseListenerDecision(JSON.stringify({ ...validListener, route: 'work', action: 'inject', reason: '记一下' }))
  assert.equal(inject.route, 'note'); assert.equal(inject.action, 'inject')
  const noteNoReply = parseListenerDecision(JSON.stringify({ ...validListener, target: 'other', respond: false, route: 'none', action: 'inject' }))
  assert.equal(noteNoReply.route, 'note'); assert.equal(noteNoReply.action, 'note'); assert.equal(noteNoReply.respond, false)
})

test('Speaker：合法计划 / speak=false / 非法输出 / 兜底', () => {
  const plan = parseSpeechPlan(JSON.stringify({ speak: true, text: '做完了，详情在屏幕上。', style: 'completed', priority: 'normal', followUp: false, reason: '完成' }))
  assert.equal(plan.speak, true); assert.equal(plan.text, '做完了，详情在屏幕上。')
  const silent = parseSpeechPlan('{"speak":false,"text":"","style":"completed","priority":"normal","followUp":false,"reason":"安静"}')
  assert.equal(silent.speak, false); assert.equal(silent.text, '')
  assert.equal(parseSpeechPlan('{"speak":true,"text":""}'), null)
  assert.equal(parseSpeechPlan('{"speak":true,"text":"x","style":"bad"}'), null)
  assert.equal(parseSpeechPlan('not json'), null)
  const fb = fallbackSpeechPlan('timeout')
  assert.equal(fb.fallback, true); assert.equal(fb.text, FALLBACK_SPEECH_TEXT)
})

test('Talk 文本清洗与截断', () => {
  assert.equal(parseTalkText('```\n你好呀\n```'), '你好呀')
  assert.equal(parseTalkText('   '), '')
  assert.ok(parseTalkText('a'.repeat(2000)).length <= 1200)
})

test('prompt 构建：含数据边界、会议模式与不直读全文要求', () => {
  const lp = buildListenerPrompt({ text: '小满帮我看文件', callKind: 'voice', acoustic: { ownerScore: 0.9, wakeWord: true }, workState: { workPhase: 'streaming', toolRunning: false }, digest: { task: '改文件' }, meetingMode: true })
  assert.match(lp, /会议记录模式/); assert.match(lp, /只做判断/); assert.match(lp, /不是唯一依据/); assert.match(lp, /小满帮我看文件/)
  const sp = buildSpeakerPrompt({ finalText: '这是一个很长的结果'.repeat(50), turn: 3, callKind: 'video', digestTask: '改文件', userText: '改好了吗' })
  assert.match(sp, /不要完整照读/); assert.match(sp, /只输出一个 JSON/); assert.match(sp, /video/)
  const tp = buildTalkPrompt({ text: '你好', callKind: 'voice', digestTask: '改文件' })
  assert.match(tp, /纯口语短答/); assert.match(tp, /不要 JSON/)
})
