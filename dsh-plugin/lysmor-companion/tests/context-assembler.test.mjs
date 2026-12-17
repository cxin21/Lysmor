import test from 'node:test'
import assert from 'node:assert/strict'
import { BUDGETS, cutText, fitL1, assembleL2, assembleTalkContext, charLength } from '../src/context/budget.js'
import { createAssembler, isCompactionEvent, hashPartialText, normalizePartialText } from '../src/context/assembler.js'

const baseL2 = { life: '', relation: '', memories: [], callState: '', note: '', interjection: '' }
function makeDeps (overrides = {}) {
  return {
    now: () => 1000,
    fetchL1: async () => ({ persona: '人格卡', contract: '契约' }),
    fetchL2: async () => ({ life: '平静', relation: '亲近', memories: [], callState: '', note: '', interjection: '' }),
    recall: async () => ({ lines: ['相关记忆'] }),
    ...overrides,
  }
}

// ---------- budget.js ----------

test('BUDGETS 常量与冻结', () => {
  assert.equal(BUDGETS.l1, 1400)
  assert.equal(BUDGETS.life, 120)
  assert.equal(BUDGETS.relation, 60)
  assert.equal(BUDGETS.moment, 360)
  assert.equal(BUDGETS.memory, 600)
  assert.equal(BUDGETS.memoryBase, 240)
  assert.equal(BUDGETS.callState, 120)
  assert.equal(BUDGETS.note, 120)
  assert.equal(BUDGETS.interjection, 120)
  assert.equal(BUDGETS.talk.total, 1400)
  assert.equal(BUDGETS.talk.persona, 400)
  assert.equal(BUDGETS.talk.contract, 200)
  assert.equal(BUDGETS.talk.digest, 200)
  assert.equal(BUDGETS.talk.window, 600)
  assert.equal(Object.isFrozen(BUDGETS), true)
})

test('cutText 按码点截断，不拆 emoji 代理对，省略号计入上限', () => {
  const s = '😀😀😀😀'
  assert.equal(cutText(s, 4), s)
  assert.equal(cutText(s, 2), '😀…')
  assert.equal(charLength(cutText(s, 2)), 2)
  assert.equal(cutText(s, 1), '…')
  assert.equal(cutText(s, 0), '')
  assert.equal(cutText(s, -3), '')
  assert.equal(cutText(null, 5), '')
  assert.equal(cutText(12345, 3), '12…')
  for (const cp of cutText('a😀b😀c😀', 5)) {
    assert.notEqual(cp.length > 1 && cp.length % 2 !== 0, true)
  }
})

test('fitL1 总长 ≤1400：contract >600 先收 contract 到 200，再截 persona', () => {
  const small = fitL1({ persona: '她', contract: '契约' })
  assert.equal(small.text, '她\n\n契约')
  assert.equal(small.truncated, false)
  const persona = '人'.repeat(1500)
  const contract = '约'.repeat(800)
  const r = fitL1({ persona, contract })
  assert.ok(r.chars <= 1400)
  assert.equal(r.chars, charLength(r.text))
  assert.equal(r.truncated, true)
  assert.ok(r.text.includes('约'))
  const cpart = r.text.split('\n\n').slice(-1)[0]
  assert.equal(charLength(cpart), 200)
  const ppart = r.text.split('\n\n')[0]
  assert.equal(charLength(ppart), 1400 - 200 - 2)
  assert.equal(fitL1(null).text, '')
  assert.equal(fitL1({ persona: null, contract: 12 }).truncated, false)
})

test('assembleL2 各段预算：默认满载六段正文 1140 全保留，标题/换行不计入正文预算', () => {
  const r = assembleL2({
    life: '生'.repeat(200),
    relation: '关'.repeat(200),
    memories: ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(250)],
    callState: '通'.repeat(200),
    note: '备'.repeat(200),
    interjection: '插'.repeat(200),
  })
  assert.equal(charLength(r.sections.life), 120)
  assert.equal(charLength(r.sections.relation), 60)
  assert.ok(charLength(r.sections.memory) <= 600)
  assert.equal(charLength(r.sections.callState), 120)
  assert.equal(charLength(r.sections.note), 120)
  assert.equal(charLength(r.sections.interjection), 120)
  assert.equal(r.sections.memory, ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(98)].join('\n').slice(0, -1) + '…')
  assert.equal(charLength(r.sections.note), 120)
  assert.equal(r.contentChars, 1140)
  assert.equal(r.chars, charLength(r.text))
  assert.ok(r.chars > r.contentChars)
  assert.ok(r.text.includes('【状态】'))
  assert.ok(r.text.includes('【关系】'))
  assert.ok(r.text.includes('【记忆】'))
  assert.ok(r.text.includes('【通话】'))
  assert.ok(r.text.includes('【备注】'))
  assert.ok(r.text.includes('【刚才说过】'))
  assert.equal(r.truncated, true)
  assert.ok(r.dropped.includes('life:truncated'))
  assert.ok(r.dropped.includes('relation:truncated'))
  assert.ok(r.dropped.includes('memory:truncated'))
  assert.ok(!r.dropped.includes('note'))
})

test('assembleL2 记忆按传入顺序取，支持对象/score/importance，不修改入参', () => {
  const m1 = Object.freeze({ text: '第一条', score: 0.2, importance: 0.1 })
  const m2 = Object.freeze({ text: '第二条', score: 0.9, importance: 0.8 })
  const memories = Object.freeze([m1, m2])
  const input = Object.freeze({ ...baseL2, memories, life: '平静' })
  const r = assembleL2(input)
  assert.ok(r.text.includes('第一条'))
  assert.ok(r.text.includes('第二条'))
  assert.ok(r.text.indexOf('第一条') < r.text.indexOf('第二条'))
  assert.equal(r.sections.life, '平静')
  assert.deepEqual(memories, [m1, m2])
})

test('assembleL2 空段不输出标题；空/坏输入不抛', () => {
  const empty = assembleL2({ life: '', relation: '   ', memories: [], callState: null, note: undefined, interjection: 42 })
  assert.equal(empty.chars, charLength(empty.text))
  assert.ok(empty.chars <= 1140)
  for (const bad of [undefined, null, 7, 'x', [], { memories: null, life: {} }]) {
    assert.doesNotThrow(() => assembleL2(bad))
  }
  const onlyLife = assembleL2({ life: '安静' })
  assert.ok(onlyLife.text.includes('【状态】'))
  assert.ok(onlyLife.text.includes('安静'))
  assert.ok(!onlyLife.text.includes('【关系】'))
  assert.ok(!onlyLife.text.includes('【记忆】'))
})

test('assembleL2 超总预算裁剪顺序：note → callState → interjection → memory → relation → life', () => {
  const input = {
    life: '生'.repeat(90),
    relation: '关'.repeat(90),
    memories: ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(250)],
    callState: '通'.repeat(150),
    note: '备'.repeat(150),
    interjection: '插'.repeat(150),
  }
  const mid = assembleL2({ ...input, total: 250 })
  assert.equal(mid.sections.note, '')
  assert.equal(mid.sections.callState, '')
  assert.equal(mid.sections.interjection, '')
  assert.equal(mid.sections.memory, '')
  assert.ok(mid.sections.life.length > 0)
  assert.ok(mid.sections.relation.length > 0)
  assert.ok(mid.contentChars <= 250)
  assert.equal(mid.chars, charLength(mid.text))
  const order = mid.dropped.filter((x) => ['note', 'callState', 'interjection', 'memory'].includes(x))
  assert.deepEqual(order, ['note', 'callState', 'interjection', 'memory'])

  const low = assembleL2({ ...input, total: 40 })
  assert.ok(low.contentChars <= 40)
  assert.equal(low.sections.relation, '')
  assert.ok(low.sections.life.length > 0)
  assert.ok(low.dropped.includes('relation'))
  assert.ok(low.dropped.includes('life:truncated'))
  const iNote = low.dropped.indexOf('note')
  const iCall = low.dropped.indexOf('callState')
  const iInter = low.dropped.indexOf('interjection')
  const iMem = low.dropped.indexOf('memory')
  const iRel = low.dropped.indexOf('relation')
  assert.ok(iNote >= 0 && iNote < iCall && iCall < iInter && iInter < iMem && iMem < iRel)
})

test('assembleL2 life 永不砍到 0（极端预算仍保非空片段且 chars 合规）', () => {
  const r = assembleL2({ life: '生'.repeat(200), relation: '关'.repeat(200), total: 10 })
  assert.ok(r.contentChars <= 10)
  assert.equal(r.chars, charLength(r.text))
  assert.ok(r.sections.life.length > 0)
  assert.equal(r.sections.relation, '')
  assert.ok(r.dropped.includes('life:truncated'))
  const tight = assembleL2({ life: '生'.repeat(100), total: 20 })
  assert.ok(tight.contentChars <= 20)
  assert.equal(tight.chars, charLength(tight.text))
  assert.ok(charLength(tight.sections.life) >= 12)
})

test('assembleL2 部分裁剪记录比例（callState:0.x）', () => {
  const r = assembleL2({
    life: '', relation: '', memories: [], note: '', interjection: '',
    callState: '通'.repeat(120),
    total: 80,
  })
  assert.ok(r.contentChars <= 80)
  assert.equal(r.chars, charLength(r.text))
  assert.ok(r.sections.callState.length > 0)
  assert.ok(r.sections.callState.length < 120)
  assert.ok(r.dropped.some((x) => x.startsWith('callState:')))
  assert.equal(r.truncated, true)
})

test('H-2 assembleL2 moment 段（360）：标题【此刻】、单独截断、默认七段总预算 1500、裁剪顺序 moment 最后', () => {
  const only = assembleL2({ moment: '此'.repeat(400) })
  assert.equal(charLength(only.sections.moment), 360)
  assert.ok(only.text.includes('【此刻】'))
  assert.equal(only.sections.life, '')
  assert.ok(only.dropped.includes('moment:truncated'))
  const full = assembleL2({
    life: '生'.repeat(200), relation: '关'.repeat(200), moment: '此'.repeat(400),
    memories: ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(250)],
    callState: '通'.repeat(200), note: '备'.repeat(200), interjection: '插'.repeat(200),
  })
  assert.equal(charLength(full.sections.moment), 360)
  assert.equal(full.contentChars, 1500)
  assert.ok(full.text.includes('【此刻】'))
  const low = assembleL2({
    life: '生'.repeat(90), relation: '关'.repeat(90), moment: '此'.repeat(200),
    memories: ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(250)],
    callState: '通'.repeat(150), note: '备'.repeat(150), interjection: '插'.repeat(150), total: 100,
  })
  assert.ok(low.contentChars <= 100)
  assert.equal(low.sections.note, '')
  assert.equal(low.sections.callState, '')
  assert.equal(low.sections.interjection, '')
  assert.equal(low.sections.memory, '')
  assert.equal(low.sections.relation, '')
  const iNote = low.dropped.indexOf('note')
  const iCall = low.dropped.indexOf('callState')
  const iInter = low.dropped.indexOf('interjection')
  const iMem = low.dropped.indexOf('memory')
  const iRel = low.dropped.indexOf('relation')
  const iLife = low.dropped.lastIndexOf('life:truncated')
  const iMoment = low.dropped.findIndex((x) => x.startsWith('moment:'))
  assert.ok(iNote >= 0 && iNote < iCall && iCall < iInter && iInter < iMem && iMem < iRel && iRel < iLife && iLife < iMoment, '裁剪顺序：note→callState→interjection→memory→relation→life→moment，实际 ' + JSON.stringify(low.dropped))
  assert.ok(low.dropped.some((x) => x.startsWith('moment:')))
})

test('H-1 fitL1：contract ≤600 全文保留、persona 让位；真实 USAGE_RULES 尾部不被截', () => {
  const contract = '约'.repeat(486)
  const r = fitL1({ persona: '人'.repeat(1200), contract })
  assert.ok(r.chars <= 1400)
  assert.equal(r.truncated, true)
  assert.ok(r.text.endsWith(contract), '486 字契约必须全文保留（含尾部规则）')
  assert.equal(charLength(r.text.split('\n\n')[0]), 1400 - 486 - 2)
})

test('assembleTalkContext 四段上限与总预算：默认满载正文 1400，window 保留 600', () => {
  const full = {
    persona: '人'.repeat(500),
    contract: '约'.repeat(300),
    digest: '摘'.repeat(300),
    window: '窗'.repeat(800),
  }
  const r = assembleTalkContext(full)
  assert.equal(r.contentChars, 1400)
  assert.ok(r.chars > r.contentChars)
  assert.equal(r.chars, charLength(r.text))
  assert.equal(charLength(r.sections.persona), 400)
  assert.equal(charLength(r.sections.contract), 200)
  assert.equal(charLength(r.sections.digest), 200)
  assert.equal(charLength(r.sections.window), 600)
  assert.equal(r.truncated, true)
})

test('assembleTalkContext 超总预算顺序：window → digest → contract → persona 尽量保', () => {
  const r = assembleTalkContext({
    persona: '人'.repeat(500),
    contract: '约'.repeat(300),
    digest: '摘'.repeat(300),
    window: '窗'.repeat(800),
    total: 100,
  })
  assert.ok(r.contentChars <= 100)
  assert.equal(r.chars, charLength(r.text))
  assert.equal(r.sections.window, '')
  assert.equal(r.sections.digest, '')
  assert.equal(r.sections.contract, '')
  assert.ok(charLength(r.sections.persona) > 0)
  assert.equal(charLength(r.sections.persona), 100)
})

test('assembleTalkContext window 数组只取最近 6 条且总长 ≤600；坏输入不抛', () => {
  const items = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w7']
  const r = assembleTalkContext({ persona: '她', contract: '契约', digest: '摘要', window: items })
  assert.ok(charLength(r.sections.window) <= 600)
  assert.ok(!r.sections.window.includes('w0'))
  assert.ok(!r.sections.window.includes('w1'))
  assert.ok(r.sections.window.includes('w2'))
  assert.ok(r.sections.window.includes('w7'))
  assert.equal(r.truncated, true)
  const big = assembleTalkContext({ window: ['长'.repeat(700)] })
  assert.equal(charLength(big.sections.window), 600)
  const obj = assembleTalkContext({ window: [{ role: 'user', text: '你好' }] })
  assert.ok(obj.sections.window.includes('你好'))
  for (const bad of [undefined, null, 'x', 3, []]) {
    assert.doesNotThrow(() => assembleTalkContext(bad))
  }
})

// ---------- assembler.js ----------

test('getL1 首次取后冻结；第二次不再调 fetchL1', async () => {
  let calls = 0
  const a = createAssembler(makeDeps({
    fetchL1: async () => { calls++; return { persona: '人格卡', contract: '契约' } },
  }))
  const r1 = await a.getL1('s1')
  const r2 = await a.getL1('s1')
  assert.equal(calls, 1)
  assert.equal(r1.cached, false)
  assert.equal(r2.cached, true)
  assert.equal(r1.text, r2.text)
  assert.equal(r1.fetchedAt, 1000)
  assert.equal(r1.chars, charLength(r1.text))
  assert.equal(a.stats().l1Refetches, 0)
})

test('并发 getL1 共享同一 promise，只调一次 fetchL1', async () => {
  let calls = 0
  let resolveFetch
  const a = createAssembler(makeDeps({
    fetchL1: () => {
      calls++
      return new Promise((resolve) => { resolveFetch = resolve })
    },
  }))
  const p1 = a.getL1('s')
  const p2 = a.getL1('s')
  assert.equal(calls, 1)
  resolveFetch({ persona: 'P', contract: 'C' })
  const [r1, r2] = await Promise.all([p1, p2])
  assert.equal(calls, 1)
  assert.equal(r1.text, r2.text)
  assert.equal(r1.cached, false)
  assert.equal(r2.cached, true)
})

test('noteCompaction/invalidateL1 清除 L1 缓存，下次重取并更新内容与计数', async () => {
  let calls = 0
  const a = createAssembler(makeDeps({
    fetchL1: async () => { calls++; return { persona: '人格v' + calls, contract: '契约' } },
  }))
  const r1 = await a.getL1('s')
  assert.ok(r1.text.includes('人格v1'))
  await a.getL1('s')
  assert.equal(calls, 1)
  a.noteCompaction('s')
  const r2 = await a.getL1('s')
  assert.equal(calls, 2)
  assert.ok(r2.text.includes('人格v2'))
  assert.equal(r2.cached, false)
  assert.equal(a.stats().l1Refetches, 1)
  a.invalidateL1('s')
  const r3 = await a.getL1('s')
  assert.equal(calls, 3)
  assert.ok(r3.text.includes('人格v3'))
  assert.equal(a.stats().l1Refetches, 2)
})

test('compaction 事件识别与 assembleStep compaction 重取 L1', async () => {
  assert.equal(isCompactionEvent({ type: 'session/compacted' }), true)
  assert.equal(isCompactionEvent({ data: { reason: 'compaction' } }), true)
  assert.equal(isCompactionEvent({ data: { reason: 'manual compact' } }), true)
  assert.equal(isCompactionEvent({ type: 'turn/start', data: { reason: 'normal' } }), false)
  assert.equal(isCompactionEvent(null), false)
  assert.equal(isCompactionEvent('compact'), false)
  let calls = 0
  const a = createAssembler(makeDeps({
    fetchL1: async () => { calls++; return { persona: '人格v' + calls, contract: '契约' } },
  }))
  const s1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.ok(s1.text.includes('人格v1'))
  const s2 = await a.assembleStep({ session: 's', turn: 1, step: 2, partialText: 'hi', compaction: true })
  assert.equal(calls, 2)
  assert.ok(s2.text.includes('人格v2'))
  assert.equal(a.stats().l1Refetches, 1)
})

test('hashPartialText 规范化空白/大小写，返回 8 位 hex；同键 prefetch 去重', async () => {
  const h1 = hashPartialText('  Hello\n  World ')
  const h2 = hashPartialText('hello world')
  assert.equal(h1, h2)
  assert.match(h1, /^[0-9a-f]{8}$/)
  assert.equal(normalizePartialText('  A   B '), 'a b')
  let recallCalls = 0
  const a = createAssembler(makeDeps({ recall: async () => { recallCalls++; return { lines: ['记忆'] } } }))
  const p1 = a.prefetch({ session: 's', partialText: '  Hello ' })
  const p2 = a.prefetch({ session: 's', partialText: 'hello' })
  assert.equal(p1.hash, p2.hash)
  assert.equal(p1.promise, p2.promise)
  await p1.promise
  assert.equal(recallCalls, 1)
})

test('prefetch 命中 → assembleStep recallSource prefetch，recall 只调一次，elapsedMs 小', async () => {
  let t = 100
  let l2Calls = 0
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    now: () => t,
    fetchL1: async () => { t += 10; return { persona: '人格卡', contract: '契约' } },
    fetchL2: async () => { l2Calls++; return { life: '平静', relation: '亲近', memories: [], callState: '通话中', note: '', interjection: '' } },
    recall: async () => { recallCalls++; return { lines: ['一起去过海边'] } },
  }))
  const pf = a.prefetch({ session: 's', turn: 1, partialText: ' 一起去海边 ' })
  await pf.promise
  assert.equal(l2Calls, 1)
  assert.equal(recallCalls, 1)
  t = 200
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '一起去海边' })
  assert.equal(res.recallSource, 'prefetch')
  assert.equal(res.recallFailed, false)
  assert.equal(res.degraded, false)
  assert.equal(l2Calls, 1)
  assert.equal(recallCalls, 1)
  assert.ok(res.elapsedMs < 50)
  assert.equal(res.elapsedMs, 10)
  assert.ok(res.text.includes('一起去过海边'))
  assert.ok(res.text.includes('【状态】'))
  assert.ok(res.text.includes('人格卡'))
  assert.equal(res.l1.chars, charLength(res.l1.text))
  assert.equal(res.l2.chars, charLength(res.l2.text))
  const st = a.stats()
  assert.equal(st.prefetchHits, 1)
  assert.equal(st.prefetchMisses, 0)
  assert.equal(st.liveFetches, 0)
  assert.equal(st.recallCached, 0)
})

test('prefetch 未命中 → live 取数并实测 elapsedMs（注入 now）', async () => {
  let t = 500
  let recallText = ''
  let l2Calls = 0
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    now: () => t,
    fetchL2: async () => { l2Calls++; t += 25; return { life: '开心', memories: [] } },
    recall: async (sid, text) => { recallCalls++; recallText = text; return { lines: [{ text: '记忆一', score: 1 }] } },
  }))
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '部分', liveText: '完整问题' })
  assert.equal(res.recallSource, 'live')
  assert.equal(res.recallFailed, false)
  assert.equal(res.degraded, false)
  assert.equal(recallText, '完整问题')
  assert.equal(l2Calls, 1)
  assert.equal(recallCalls, 1)
  assert.equal(res.elapsedMs, 25)
  assert.ok(res.text.includes('记忆一'))
  assert.ok(res.text.includes('开心'))
  const st = a.stats()
  assert.equal(st.prefetchMisses, 1)
  assert.equal(st.liveFetches, 1)
  assert.equal(st.prefetchHits, 0)
})

test('现场 fetch 超时：stepBudgetMs 到点返回、degraded/recallFailed 且注入诚实文案', async () => {
  let lateReject
  const hanging = new Promise((_, reject) => { lateReject = reject })
  const a = createAssembler(makeDeps({
    now: () => Date.now(),
    stepBudgetMs: 30,
    fetchL2: async () => ({ life: '还在', memories: [] }),
    recall: () => hanging,
  }))
  const t0 = Date.now()
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '慢查询' })
  const wall = Date.now() - t0
  assert.ok(wall < 250, 'should return near stepBudgetMs, wall=' + wall)
  assert.equal(res.recallFailed, true)
  assert.equal(res.degraded, true)
  assert.equal(res.recallSource, 'failed')
  assert.ok(res.text.includes('记忆暂时读不到'))
  assert.ok(!res.text.includes('没有相关记忆'))
  assert.equal(a.stats().recallFailed, 1)
  lateReject(new Error('late failure after timeout'))
  await new Promise((resolve) => setTimeout(resolve, 10))
})

test('第 2..N 步复用第一步召回（step-cache），L2 每步重建；不同 turn 重新召回', async () => {
  let recallCalls = 0
  let l2Calls = 0
  let life = '平静'
  const a = createAssembler(makeDeps({
    fetchL2: async () => { l2Calls++; return { life, memories: [] } },
    recall: async () => { recallCalls++; return { lines: ['回忆A'] } },
  }))
  const s1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '问' })
  assert.equal(s1.recallSource, 'live')
  assert.equal(recallCalls, 1)
  assert.equal(l2Calls, 1)
  life = '开心'
  const s2 = await a.assembleStep({ session: 's', turn: 1, step: 2, partialText: '问' })
  assert.equal(s2.recallSource, 'step-cache')
  assert.equal(recallCalls, 1)
  assert.equal(l2Calls, 2)
  assert.ok(s2.text.includes('回忆A'))
  assert.ok(s2.text.includes('开心'))
  assert.equal(s2.degraded, false)
  const s3 = await a.assembleStep({ session: 's', turn: 1, step: 3, partialText: '问' })
  assert.equal(s3.recallSource, 'step-cache')
  assert.equal(recallCalls, 1)
  assert.equal(l2Calls, 3)
  const st = a.stats()
  assert.equal(st.liveFetches, 1)
  assert.equal(st.recallCached, 2)

  const t2 = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: '新问题' })
  assert.equal(t2.recallSource, 'live')
  assert.equal(recallCalls, 2)
  assert.equal(l2Calls, 4)
})

test('recall 抛错 → 记忆段含「记忆暂时读不到」，与空结果区分', async () => {
  const a = createAssembler(makeDeps({
    recall: async () => { throw new Error('db locked') },
  }))
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(res.recallFailed, true)
  assert.equal(res.degraded, true)
  assert.equal(res.recallSource, 'failed')
  assert.ok(res.text.includes('记忆暂时读不到'))
  assert.ok(!res.text.includes('没有相关记忆'))
  assert.equal(res.l2.sections.memory, '记忆暂时读不到')
  assert.equal(a.stats().recallFailed, 1)
})

test('recall 返回 null/undefined → 同样降级为「记忆暂时读不到」', async () => {
  for (const value of [null, undefined]) {
    const a = createAssembler(makeDeps({ recall: async () => value }))
    const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
    assert.equal(res.recallFailed, true)
    assert.equal(res.degraded, true)
    assert.ok(res.text.includes('记忆暂时读不到'))
  }
})

test('recall 返回空 lines=[] → 注入「没有相关记忆」，保留 L2 基础记忆且不判失败', async () => {
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({ life: '平静', memories: ['基础记忆'] }),
    recall: async () => ({ lines: [] }),
  }))
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(res.recallFailed, false)
  assert.equal(res.degraded, false)
  assert.equal(res.recallSource, 'live')
  assert.ok(res.text.includes('没有相关记忆'))
  assert.ok(!res.text.includes('记忆暂时读不到'))
  assert.ok(res.l2.sections.memory.includes('没有相关记忆'))
  assert.ok(res.l2.sections.memory.includes('基础记忆'))
  assert.equal(a.stats().recallFailed, 0)
})

test('LRU 淘汰：maxPrefetch=2 时第 3 个挤掉第 1 个；命中/未命中计数正确', async () => {
  const recallCalls = []
  const a = createAssembler(makeDeps({
    maxPrefetch: 2,
    fetchL2: async (sid, ctx) => ({ life: '状态:' + ctx.partialText, memories: [] }),
    recall: async (sid, text) => { recallCalls.push(text); return { lines: ['r:' + text] } },
  }))
  const pA = a.prefetch({ session: 's', turn: 1, partialText: 'aa' })
  const pB = a.prefetch({ session: 's', turn: 1, partialText: 'bb' })
  const pC = a.prefetch({ session: 's', turn: 1, partialText: 'cc' })
  await Promise.all([pA.promise, pB.promise, pC.promise])
  assert.deepEqual(recallCalls, ['aa', 'bb', 'cc'])
  const rA = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'aa' })
  assert.equal(rA.recallSource, 'live')
  assert.deepEqual(recallCalls, ['aa', 'bb', 'cc', 'aa'])
  const rB = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'bb' })
  assert.equal(rB.recallSource, 'prefetch')
  const rC = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'cc' })
  assert.equal(rC.recallSource, 'prefetch')
  assert.ok(rC.text.includes('r:cc'))
  const st = a.stats()
  assert.equal(st.prefetchHits, 2)
  assert.equal(st.prefetchMisses, 1)
  assert.equal(st.liveFetches, 1)
})

test('prefetch 失败静默存 null，assembleStep 回退现场取', async () => {
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    recall: async () => {
      recallCalls++
      if (recallCalls === 1) throw new Error('prefetch failed')
      return { lines: ['现场召回'] }
    },
  }))
  const pf = a.prefetch({ session: 's', partialText: '你好' })
  const val = await pf.promise
  assert.equal(val, null)
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '你好' })
  assert.equal(res.recallSource, 'live')
  assert.equal(res.degraded, false)
  assert.ok(res.text.includes('现场召回'))
  assert.equal(recallCalls, 2)
  assert.equal(a.stats().liveFetches, 1)
  assert.equal(a.stats().prefetchMisses, 1)
})

test('stats 返回字段完整且是副本；evict 清理该会话 L1/预取/turn 缓存', async () => {
  let l1Calls = 0
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    fetchL1: async () => { l1Calls++; return { persona: 'P', contract: 'C' } },
    recall: async () => { recallCalls++; return { lines: ['回忆'] } },
  }))
  const st0 = a.stats()
  assert.deepEqual(Object.keys(st0).sort(), ['l1Refetches', 'liveFetches', 'prefetchHits', 'prefetchMisses', 'recallCached', 'recallFailed'])
  st0.liveFetches = 999
  assert.equal(a.stats().liveFetches, 0)
  await a.getL1('s')
  const pf = a.prefetch({ session: 's', turn: 1, partialText: 'hi' })
  await pf.promise
  await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  await a.assembleStep({ session: 's', turn: 1, step: 2, partialText: 'hi' })
  const before = { l1: l1Calls, recall: recallCalls, st: a.stats() }
  assert.equal(before.st.prefetchHits, 1)
  assert.equal(before.st.recallCached, 1)
  a.evict('s')
  await a.getL1('s')
  assert.equal(l1Calls, 2)
  await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(recallCalls, before.recall + 1)
  assert.equal(a.stats().liveFetches, before.st.liveFetches + 1)
})

test('不修改入参（冻结的 L2/召回结果/选项可正常装配）', async () => {
  const recallValue = Object.freeze({ lines: Object.freeze([Object.freeze({ text: '记忆A', score: 0.5 })]) })
  const l2Value = Object.freeze({
    life: '平静',
    relation: '亲近',
    memories: Object.freeze([Object.freeze({ text: '基础记忆' })]),
    callState: '通话中',
    note: '备注',
    interjection: '刚才',
  })
  const a = createAssembler(makeDeps({
    fetchL2: async () => l2Value,
    recall: async () => recallValue,
  }))
  const opts = { session: 's', turn: 1, step: 1, partialText: 'hi' }
  const snapshot = JSON.stringify(opts)
  const res = await a.assembleStep(opts)
  assert.equal(JSON.stringify(opts), snapshot)
  assert.ok(res.text.includes('记忆A'))
  assert.ok(res.text.includes('基础记忆'))
  assert.deepEqual(recallValue.lines.map((x) => x.text), ['记忆A'])
  assert.deepEqual(l2Value.memories.map((x) => x.text), ['基础记忆'])
})

test('坏输入与内部 callback 缺失/抛错不抛，返回可用形状并 degraded', async () => {
  const bare = createAssembler()
  const r0 = await bare.assembleStep()
  assert.equal(typeof r0.text, 'string')
  assert.equal(typeof r0.l1.text, 'string')
  assert.equal(typeof r0.l2.text, 'string')
  assert.equal(typeof r0.recallSource, 'string')
  assert.equal(r0.recallFailed, true)
  assert.equal(r0.degraded, true)
  assert.equal(typeof r0.elapsedMs, 'number')
  assert.equal(await bare.getL1(null) !== null, true)
  const p = bare.prefetch()
  assert.equal(typeof p.hash, 'string')
  assert.equal(await p.promise, null)
  assert.doesNotThrow(() => bare.evict())
  assert.doesNotThrow(() => bare.stats())

  const a = createAssembler({
    now: () => { throw new Error('clock') },
    fetchL1: async () => { throw new Error('l1') },
    fetchL2: async () => { throw new Error('l2') },
    recall: async () => { throw new Error('recall') },
  })
  const r1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'x' })
  assert.equal(r1.degraded, true)
  assert.equal(r1.recallFailed, true)
  assert.ok(r1.text.includes('记忆暂时读不到'))
  assert.equal(r1.elapsedMs, 0)
})

// ---------- 返修回归（H-01 / M-01..M-04 / Low） ----------

test('M-01/L-05 total:null 与 "" 视作未指定；total:0 时 text 与 sections 同步清空', () => {
  const l2Input = {
    life: '平静', relation: '亲近', memories: ['记住这件事'],
    callState: '通话中', note: '备注', interjection: '刚才',
  }
  const defaultL2 = assembleL2(l2Input)
  for (const total of [null, '']) {
    const r = assembleL2({ ...l2Input, total })
    assert.deepEqual(r.sections, defaultL2.sections)
    assert.equal(r.contentChars, defaultL2.contentChars)
  }
  const zeroL2 = assembleL2({ ...l2Input, total: 0 })
  assert.equal(zeroL2.text, '')
  assert.equal(zeroL2.chars, 0)
  assert.equal(zeroL2.contentChars, 0)
  for (const value of Object.values(zeroL2.sections)) assert.equal(value, '')
  assert.ok(!zeroL2.text.includes('【'))

  const talkInput = { persona: '人格', contract: '契约', digest: '摘要', window: '窗口' }
  const defaultTalk = assembleTalkContext(talkInput)
  for (const total of [null, '']) {
    const r = assembleTalkContext({ ...talkInput, total })
    assert.deepEqual(r.sections, defaultTalk.sections)
    assert.equal(r.contentChars, defaultTalk.contentChars)
  }
  const zeroTalk = assembleTalkContext({ ...talkInput, total: 0 })
  assert.equal(zeroTalk.text, '')
  assert.equal(zeroTalk.chars, 0)
  assert.equal(zeroTalk.contentChars, 0)
  for (const value of Object.values(zeroTalk.sections)) assert.equal(value, '')

  const tinyLife = assembleL2({ life: '生'.repeat(100), total: 6 })
  assert.ok(tinyLife.contentChars <= 6)
  assert.equal(tinyLife.chars, charLength(tinyLife.text))
  assert.equal(tinyLife.sections.life, '生'.repeat(5) + '…')
  const oneLife = assembleL2({ life: '生'.repeat(100), total: 1 })
  assert.equal(oneLife.contentChars, 1)
  assert.equal(oneLife.sections.life, '生')
})

test('H-01 整步单 deadline：prefetch 慢失败后 live 仅用剩余预算，真实墙钟 ≤ stepBudgetMs+容差', async () => {
  let recallCalls = 0
  const a = createAssembler({
    stepBudgetMs: 100,
    prefetchBudgetMs: 500,
    fetchL1: async () => ({ persona: '人格卡', contract: '契约' }),
    fetchL2: async () => ({ life: '平静', memories: [] }),
    recall: async () => {
      recallCalls++
      if (recallCalls === 1) {
        return await new Promise((resolve, reject) => {
          setTimeout(() => reject(new Error('prefetch failed after 60ms')), 60)
        })
      }
      return await new Promise((resolve) => {
        setTimeout(() => resolve({ lines: ['live 迟到的记忆'] }), 200)
      })
    },
  })
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '慢预取' })
  const wallStart = performance.now()
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '慢预取' })
  const wall = performance.now() - wallStart
  assert.ok(wall <= 130, '整步墙钟应接近 100ms 上限，实测 wall=' + wall)
  assert.equal(res.recallSource, 'failed')
  assert.equal(res.recallFailed, true)
  assert.equal(res.degraded, true)
  assert.ok(res.text.includes('记忆暂时读不到'))
  assert.ok(!res.text.includes('live 迟到的记忆'))
  assert.equal(a.stats().liveFetches, 1)
  assert.equal(await pf.promise, null)
})

test('M-02 预取 key 绑定 turn：turn1 未消费的预取在 turn2 不命中，走 live', async () => {
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async (sid, text) => ({ lines: ['R:' + text] }),
  }))
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '同一句' })
  const prefetched = await pf.promise
  assert.ok(prefetched != null)
  const res = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: '同一句' })
  assert.equal(res.recallSource, 'live')
  assert.equal(a.stats().prefetchHits, 0)
  assert.equal(a.stats().prefetchMisses, 1)
  assert.equal(a.stats().liveFetches, 1)
  const back = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '同一句' })
  assert.equal(back.recallSource, 'live')
  assert.equal(a.stats().prefetchHits, 0)
})

test('M-02 预取命中即消费并删除，一次性使用；同一 turn 再次 step1 不再命中', async () => {
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async () => { recallCalls++; return { lines: ['R' + recallCalls] } },
  }))
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '一句' })
  await pf.promise
  const first = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '一句' })
  assert.equal(first.recallSource, 'prefetch')
  assert.equal(recallCalls, 1)
  const second = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '一句' })
  assert.equal(second.recallSource, 'live')
  assert.equal(recallCalls, 2)
  const st = a.stats()
  assert.equal(st.prefetchHits, 1)
  assert.equal(st.prefetchMisses, 1)
  assert.equal(st.liveFetches, 1)
})

test('M-02 step 等预取超时后，晚完成的预取返回 null 且不留在缓存供下一 turn 命中', async () => {
  let recallCalls = 0
  const a = createAssembler({
    stepBudgetMs: 40,
    prefetchBudgetMs: 500,
    fetchL1: async () => ({ persona: 'P', contract: 'C' }),
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async () => {
      recallCalls++
      if (recallCalls === 1) {
        return await new Promise((resolve) => {
          setTimeout(() => resolve({ lines: ['晚到的预取'] }), 80)
        })
      }
      return { lines: ['现场新召回'] }
    },
  })
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '慢慢说' })
  const first = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '慢慢说' })
  assert.equal(first.recallSource, 'failed')
  assert.equal(first.recallFailed, true)
  assert.equal(first.degraded, true)
  assert.equal(await pf.promise, null)
  const second = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: '慢慢说' })
  assert.equal(second.recallSource, 'live')
  assert.ok(second.text.includes('现场新召回'))
  assert.ok(!second.text.includes('晚到的预取'))
  assert.equal(a.stats().prefetchHits, 0)
  assert.equal(recallCalls, 2)
})

test('M-02 预取 TTL 30s（按注入 now 判定）过期后不命中，回退 live', async () => {
  let t = 1000
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    now: () => t,
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async () => { recallCalls++; return { lines: ['R' + recallCalls] } },
  }))
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '会过期' })
  await pf.promise
  t = 1000 + 30001
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '会过期' })
  assert.equal(res.recallSource, 'live')
  assert.equal(recallCalls, 2)
  assert.equal(a.stats().prefetchHits, 0)
})

test('M-02 新 turn 开始后 pending 的旧 turn 预取被作废：晚到返回 null，后续旧 turn 也不再命中', async () => {
  let recallCalls = 0
  const a = createAssembler({
    stepBudgetMs: 300,
    fetchL1: async () => ({ persona: 'P', contract: 'C' }),
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async (sid, text) => {
      recallCalls++
      if (recallCalls === 1) {
        return await new Promise((resolve) => {
          setTimeout(() => resolve({ lines: ['旧turn预取'] }), 80)
        })
      }
      return { lines: ['现场:' + text] }
    },
  })
  const pf = a.prefetch({ session: 's', turn: 1, partialText: '同句' })
  const t2 = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: '同句' })
  assert.equal(t2.recallSource, 'live')
  assert.ok(t2.text.includes('现场:同句'))
  assert.equal(await pf.promise, null)
  const t1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '同句' })
  assert.equal(t1.recallSource, 'live')
  assert.ok(t1.text.includes('现场:同句'))
  assert.ok(!t1.text.includes('旧turn预取'))
  assert.equal(a.stats().prefetchHits, 0)
})

test('M-03 召回失败不入 turn 缓存：同 turn 下一步重试成功并采用新结果，recallCached 只计成功复用', async () => {
  let recallCalls = 0
  let l2Calls = 0
  const a = createAssembler(makeDeps({
    fetchL2: async () => { l2Calls++; return { life: '平静', memories: [] } },
    recall: async () => {
      recallCalls++
      if (recallCalls === 1) throw new Error('db locked')
      return { lines: ['重试成功记忆'] }
    },
  }))
  const s1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: '问' })
  assert.equal(s1.recallSource, 'failed')
  assert.equal(s1.recallFailed, true)
  assert.ok(s1.text.includes('记忆暂时读不到'))
  assert.equal(a.stats().recallFailed, 1)
  assert.equal(a.stats().recallCached, 0)

  const s2 = await a.assembleStep({ session: 's', turn: 1, step: 2, partialText: '问' })
  assert.equal(s2.recallSource, 'live')
  assert.equal(s2.recallFailed, false)
  assert.equal(s2.degraded, false)
  assert.ok(s2.text.includes('重试成功记忆'))
  assert.ok(!s2.text.includes('记忆暂时读不到'))
  assert.equal(recallCalls, 2)
  assert.equal(l2Calls, 2)
  assert.equal(a.stats().recallFailed, 1)
  assert.equal(a.stats().recallCached, 0)
  assert.equal(a.stats().liveFetches, 2)

  const s3 = await a.assembleStep({ session: 's', turn: 1, step: 3, partialText: '问' })
  assert.equal(s3.recallSource, 'step-cache')
  assert.ok(s3.text.includes('重试成功记忆'))
  assert.equal(recallCalls, 2)
  const st = a.stats()
  assert.equal(st.recallCached, 1)
  assert.equal(st.recallFailed, 1)
})

test('M-03 连续失败不缓存，同 turn 每步重试且 stats.recallFailed 每次累计', async () => {
  let recallCalls = 0
  const a = createAssembler(makeDeps({
    recall: async () => { recallCalls++; throw new Error('still down') },
  }))
  const s1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'x' })
  const s2 = await a.assembleStep({ session: 's', turn: 1, step: 2, partialText: 'x' })
  const s3 = await a.assembleStep({ session: 's', turn: 1, step: 3, partialText: 'x' })
  for (const s of [s1, s2, s3]) {
    assert.equal(s.recallSource, 'failed')
    assert.equal(s.recallFailed, true)
    assert.equal(s.degraded, true)
    assert.ok(s.text.includes('记忆暂时读不到'))
  }
  assert.equal(recallCalls, 3)
  const st = a.stats()
  assert.equal(st.recallFailed, 3)
  assert.equal(st.recallCached, 0)
  assert.equal(st.liveFetches, 3)
})

test('M-04 默认使用真实单调时钟：elapsedMs 为正且与实测墙钟同量级', async () => {
  const a = createAssembler({
    fetchL1: async () => ({ persona: 'P', contract: 'C' }),
    fetchL2: async () => ({ life: '平静', memories: [] }),
    recall: async () => {
      await new Promise((resolve) => setTimeout(resolve, 25))
      return { lines: ['慢召回'] }
    },
  })
  const wallStart = performance.now()
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  const wall = performance.now() - wallStart
  assert.ok(wall >= 15, 'wall=' + wall)
  assert.ok(res.elapsedMs > 0)
  assert.ok(res.elapsedMs >= 15, 'elapsedMs=' + res.elapsedMs)
  assert.ok(Math.abs(res.elapsedMs - wall) <= 20, 'elapsedMs=' + res.elapsedMs + ' wall=' + wall)
})

test('fetchL1 返回 null/非对象不当作有效空缓存：本次 degraded，下次重试成功', async () => {
  let calls = 0
  const a = createAssembler(makeDeps({
    fetchL1: async () => {
      calls++
      if (calls === 1) return null
      if (calls === 2) return ['bad']
      return { persona: '新人格', contract: '新契约' }
    },
  }))
  const r1 = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(r1.degraded, true)
  assert.equal(r1.l1.text, '')
  assert.equal(calls, 1)
  const r2 = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: 'hi' })
  assert.equal(r2.degraded, true)
  assert.equal(r2.l1.text, '')
  assert.equal(calls, 2)
  const r3 = await a.assembleStep({ session: 's', turn: 3, step: 1, partialText: 'hi' })
  assert.equal(r3.degraded, false)
  assert.ok(r3.l1.text.includes('新人格'))
  assert.equal(calls, 3)
  assert.equal(a.stats().l1Refetches, 2)
  const cached = await a.getL1('s')
  assert.equal(cached.cached, true)
  assert.equal(calls, 3)
})

test('recall 显式返回 {ok:false, lines:[...]} 视为失败，不采用其中的 lines', async () => {
  const a = createAssembler(makeDeps({
    recall: async () => ({ ok: false, error: 'boom', lines: ['仍被采用'] }),
  }))
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(res.recallFailed, true)
  assert.equal(res.degraded, true)
  assert.equal(res.recallSource, 'failed')
  assert.ok(res.text.includes('记忆暂时读不到'))
  assert.ok(!res.text.includes('仍被采用'))
  assert.equal(a.stats().recallFailed, 1)
})

test('FNV32 碰撞由规范化文本二次校验拦截，回退 live 不串用旧预取', async () => {
  const textA = 'etbq7o67p'
  const textB = 'krfq7o61j'
  assert.equal(hashPartialText(textA), hashPartialText(textB))
  assert.notEqual(normalizePartialText(textA), normalizePartialText(textB))
  let recallCalls = 0
  let liveRecallText = ''
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({ life: '状态', memories: [] }),
    recall: async (sid, text) => {
      recallCalls++
      liveRecallText = text
      return { lines: ['RECALL:' + text] }
    },
  }))
  const pf = a.prefetch({ session: 's', turn: 1, partialText: textA })
  await pf.promise
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: textB })
  assert.equal(res.recallSource, 'live')
  assert.equal(liveRecallText, textB)
  assert.equal(recallCalls, 2)
  assert.ok(res.text.includes('RECALL:' + textB))
  assert.ok(!res.text.includes('RECALL:' + textA))
})

test('H-2 assembler 透传 L2 moment 字段（「此刻」段）到 assembleStep 输出', async () => {
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({
      life: '平静', relation: '亲近', moment: '【时间锚】现在是 2026-12-17 20:00。\n说话简短',
      memories: ['基础记忆'], callState: '', note: '', interjection: '',
    }),
    recall: async () => ({ lines: ['召回项在前'] }),
  }))
  const res = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.ok(res.text.includes('【此刻】'))
  assert.ok(res.text.includes('【时间锚】现在是 2026-12-17 20:00。'))
  assert.ok(res.text.includes('说话简短'))
  assert.equal(res.l2.sections.moment, '【时间锚】现在是 2026-12-17 20:00。\n说话简短')
  assert.ok(res.l2.sections.memory.indexOf('召回项在前') < res.l2.sections.memory.indexOf('基础记忆'), '召回项在基础记忆摘要之前')
})

test('主控预算细化 L2 八段：默认满载 1740；memoryBase 独立【记忆摘要】≤240 且显式注明截断', () => {
  const r = assembleL2({
    life: '生'.repeat(200), relation: '关'.repeat(200), moment: '此'.repeat(400),
    memories: ['记'.repeat(250), '忆'.repeat(250), '事'.repeat(250)],
    memoryBase: '基'.repeat(300), callState: '通'.repeat(200), note: '备'.repeat(200), interjection: '插'.repeat(200),
  })
  assert.equal(r.sections.life.length, 120)
  assert.equal(r.sections.relation.length, 60)
  assert.equal(r.sections.moment.length, 360)
  assert.equal(r.sections.memory.length, 600)
  assert.equal(r.sections.memoryBase.length, 240)
  assert.equal(r.sections.callState.length, 120)
  assert.equal(r.sections.note.length, 120)
  assert.equal(r.sections.interjection.length, 120)
  assert.equal(r.contentChars, 1740)
  assert.equal(r.chars, charLength(r.text))
  assert.ok(r.text.includes('【记忆】'))
  assert.ok(r.text.includes('【记忆摘要】'))
  assert.ok(r.sections.memoryBase.endsWith('…（基础摘要已截断）'), '基础摘要截断须显式注明：' + r.sections.memoryBase.slice(-30))
  assert.ok(r.dropped.includes('memoryBase:truncated'))
})

test('主控预算细化 裁剪顺序：note→callState→interjection→memoryBase→memory 条数→relation→life→moment', () => {
  const low = assembleL2({
    life: '生'.repeat(120), relation: '关'.repeat(60), moment: '此'.repeat(360),
    memories: ['记'.repeat(190), '忆'.repeat(190), '事'.repeat(190)], memoryBase: '基'.repeat(240),
    callState: '通'.repeat(120), note: '备'.repeat(120), interjection: '插'.repeat(120), total: 100,
  })
  assert.ok(low.contentChars <= 100)
  assert.equal(low.sections.note, '')
  assert.equal(low.sections.callState, '')
  assert.equal(low.sections.interjection, '')
  assert.equal(low.sections.memoryBase, '')
  assert.equal(low.sections.memory, '')
  assert.equal(low.sections.relation, '')
  assert.ok(low.sections.life.length > 0)
  const idx = (prefix) => low.dropped.findIndex((x) => x === prefix || x.startsWith(prefix + ':'))
  assert.ok(idx('note') >= 0 && idx('note') < idx('callState') && idx('callState') < idx('interjection') &&
    idx('interjection') < idx('memoryBase') && idx('memoryBase') < idx('memory') && idx('memory') < idx('relation') &&
    idx('relation') < idx('life') && idx('life') < idx('moment'), '实际 dropped=' + JSON.stringify(low.dropped))
})

test('M-7 assembler：memoryBase 独立段互不挤占 memory 召回；召回失败仍保留基础摘要并写明记忆暂时读不到', async () => {
  let fail = false
  const a = createAssembler(makeDeps({
    fetchL2: async () => ({
      life: '平静', relation: '亲近', moment: '',
      memoryBase: '基础摘要标记', callState: '', note: '', interjection: '',
    }),
    recall: async () => {
      if (fail) throw new Error('db locked')
      return { lines: ['召回项一', '召回项二'] }
    },
  }))
  const ok = await a.assembleStep({ session: 's', turn: 1, step: 1, partialText: 'hi' })
  assert.equal(ok.l2.sections.memory, '召回项一\n召回项二')
  assert.equal(ok.l2.sections.memoryBase, '基础摘要标记')
  assert.ok(ok.text.includes('【记忆摘要】'))
  assert.ok(ok.text.includes('基础摘要标记'))
  assert.ok(ok.text.indexOf('召回项一') < ok.text.indexOf('基础摘要标记'), '召回仍在基础摘要前')
  fail = true
  const bad = await a.assembleStep({ session: 's', turn: 2, step: 1, partialText: 'hi' })
  assert.equal(bad.recallFailed, true)
  assert.equal(bad.l2.sections.memory, '记忆暂时读不到')
  assert.equal(bad.l2.sections.memoryBase, '基础摘要标记')
  assert.ok(bad.text.includes('记忆暂时读不到'))
  assert.ok(!bad.text.includes('没有相关记忆'))
})
