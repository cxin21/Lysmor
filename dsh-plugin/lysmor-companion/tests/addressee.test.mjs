/** WP-A addressee 纯模块测试：规则 / 解析 / prompt / 融合矩阵 / 在线判定器（含真实短超时与失败回退）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ADDRESSEE_DEFAULTS,
  sanitizeAddresseeEvidence,
  vocativeHit,
  ruleAddressee,
  parseAddresseeOutput,
  buildAddresseePrompt,
  decideAddressee,
  createAddresseeJudge,
} from '../src/turn/addressee.js'

const IN_CALL = { inCall: true }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ── 默认值与证据清洗 ─────────────────────────────────────────────────────────

test('ADDRESSEE_DEFAULTS：默认值完整且与方案 §6.2 一致', () => {
  assert.deepEqual(ADDRESSEE_DEFAULTS, {
    enabled: true,
    semanticEnabled: true,
    modelBudgetMs: 600,
    minConfidence: 0.65,
    defaultTarget: 'her',
    wakeWords: ['小满', '小满同学', 'Lysmor'],
    speaker: { enabled: true, matchThreshold: 0.7, rejectThreshold: 0.45, probeTimeoutMs: 600, provider: 'none', serviceUrl: '', serviceToken: '', serviceTimeoutMs: 800, diarizeTimeoutMs: 1200, failCloseOnUnavailable: false },
    bargeGate: { enabled: true },
  })
  assert.ok(Object.isFrozen(ADDRESSEE_DEFAULTS))
})

test('sanitizeAddresseeEvidence：非法输入返回全默认对象；不修改入参', () => {
  const blank = { inCall: false, ownerScore: null, wakeWord: false, duringPlayback: false, echoRisk: 0, speechMs: 0 }
  for (const raw of [null, undefined, 'str', 42, true, [], [1, 2], () => {}]) {
    assert.deepEqual(sanitizeAddresseeEvidence(raw), blank, '非法输入应回全默认：' + String(raw))
  }
  const input = { inCall: true, ownerScore: 0.2, wakeWord: true, duringPlayback: true, echoRisk: 0.3, speechMs: 123.5, text: '泄漏字段', extra: 1 }
  const snap = JSON.parse(JSON.stringify(input))
  const out = sanitizeAddresseeEvidence(input)
  assert.deepEqual(out, { inCall: true, ownerScore: 0.2, wakeWord: true, duringPlayback: true, echoRisk: 0.3, speechMs: 123.5 })
  assert.deepEqual(input, snap, '不得修改入参')
  assert.equal('text' in out, false, '白名单外字段必须被丢弃')
})

test('sanitizeAddresseeEvidence：字段类型/范围逐一校验', () => {
  assert.deepEqual(sanitizeAddresseeEvidence({ inCall: 'true', wakeWord: 1, duringPlayback: 'yes' }), {
    inCall: false, ownerScore: null, wakeWord: false, duringPlayback: false, echoRisk: 0, speechMs: 0,
  })
  const s1 = sanitizeAddresseeEvidence({ inCall: true, ownerScore: 0, echoRisk: 0, speechMs: 0 })
  assert.equal(s1.ownerScore, 0)
  assert.equal(s1.echoRisk, 0)
  assert.equal(s1.speechMs, 0)
  const s2 = sanitizeAddresseeEvidence({ inCall: true, ownerScore: 1, echoRisk: 1, speechMs: 1e9 })
  assert.equal(s2.ownerScore, 1)
  assert.equal(s2.echoRisk, 1)
  assert.equal(s2.speechMs, 1e9)
  for (const bad of [-0.01, 1.01, NaN, Infinity, -Infinity, '0.8', null, {}]) {
    const v = sanitizeAddresseeEvidence({ inCall: true, ownerScore: bad, echoRisk: bad })
    assert.equal(v.ownerScore, null, 'ownerScore=' + String(bad) + ' 应丢弃')
    assert.equal(v.echoRisk, 0, 'echoRisk=' + String(bad) + ' 应归 0')
  }
  for (const bad of [-0.01, NaN, Infinity, -Infinity, '0.8', null, {}]) {
    assert.equal(sanitizeAddresseeEvidence({ inCall: true, speechMs: bad }).speechMs, 0, 'speechMs=' + String(bad) + ' 应归 0')
  }
  assert.equal(sanitizeAddresseeEvidence({ speechMs: 1.01 }).speechMs, 1.01, 'speechMs 无上界，非负有限数字保留')
})

// ── vocativeHit ─────────────────────────────────────────────────────────────

test('vocativeHit：中文子串、英文词边界、NFKC+小写、空输入', () => {
  const w = ADDRESSEE_DEFAULTS.wakeWords
  assert.equal(vocativeHit('小满你好', w), true)
  assert.equal(vocativeHit('那个小满同学在吗', w), true)
  assert.equal(vocativeHit('小满', w), true)
  assert.equal(vocativeHit('Lysmor', w), true)
  assert.equal(vocativeHit('lysmor', w), true)
  assert.equal(vocativeHit('hello lYSmOr!', w), true)
  assert.equal(vocativeHit('Ｌｙｓｍｏｒ', w), true, 'NFKC 全角归一后命中')
  // 词边界反例
  assert.equal(vocativeHit('Xlysmor', w), false, '前接字母不命中')
  assert.equal(vocativeHit('lysmor2', w), false, '后接数字不命中')
  assert.equal(vocativeHit('2lysmor', w), false, '前接数字不命中')
  assert.equal(vocativeHit('XLy smor', w), false)
  assert.equal(vocativeHit('notlysmorxx', w), false)
  assert.equal(vocativeHit('Lysmorbidity', w), false)
  // 自定义词表：只匹配自己的词
  assert.equal(vocativeHit('小满你好', ['Lysmor']), false)
  assert.equal(vocativeHit('阿澈帮我', [' 阿澈 ']), true)
  assert.equal(vocativeHit('hey-ai!', ['AI']), true)
  assert.equal(vocativeHit('heyai', ['AI']), false)
  // 边界/空值
  assert.equal(vocativeHit('', w), false)
  assert.equal(vocativeHit('   ', w), false)
  assert.equal(vocativeHit('小满', []), false)
  assert.equal(vocativeHit('小满', null), false)
  assert.equal(vocativeHit('小满', '小满'), false)
  assert.equal(vocativeHit(null, w), false)
  assert.equal(vocativeHit('小满', ['', '   ', 123, null]), false)
})

// ── ruleAddressee ───────────────────────────────────────────────────────────

test('ruleAddressee：echo 最优先（≥0.8，含 wake/owner 也先判 echo）', () => {
  assert.deepEqual(ruleAddressee({ text: '小满', acoustic: { inCall: true, echoRisk: 0.8, wakeWord: true, ownerScore: 0.95 } }), {
    target: 'other', source: 'rule', confidence: 1, reason: 'echo',
  })
  assert.deepEqual(ruleAddressee({ text: '', acoustic: { inCall: true, echoRisk: 1 } }), {
    target: 'other', source: 'rule', confidence: 1, reason: 'echo',
  })
  const below = ruleAddressee({ text: '小满', acoustic: { inCall: true, echoRisk: 0.79 } })
  assert.equal(below.target, 'her')
  assert.equal(below.reason, 'vocative')
  const invalid = ruleAddressee({ text: '普通文本', acoustic: { inCall: true, echoRisk: 2, wakeWord: true } })
  assert.equal(invalid.reason, 'wake', '越界 echoRisk 清洗为 0，不触发 echo')
})

test('ruleAddressee：wakeWord / vocative 命中 her；wake 优先于 vocative 与 owner-low', () => {
  assert.deepEqual(ruleAddressee({ text: '随便', acoustic: { inCall: true, wakeWord: true } }), {
    target: 'her', source: 'rule', confidence: 1, reason: 'wake',
  })
  assert.deepEqual(ruleAddressee({ text: '小满，帮我看看', acoustic: { inCall: true } }), {
    target: 'her', source: 'rule', confidence: 1, reason: 'vocative',
  })
  assert.deepEqual(ruleAddressee({ text: 'Lysmor?', acoustic: { inCall: true } }), {
    target: 'her', source: 'rule', confidence: 1, reason: 'vocative',
  })
  assert.equal(ruleAddressee({ text: '小满', acoustic: { inCall: true, wakeWord: true } }).reason, 'wake')
  // 称呼优先于声纹 other
  const lowWithName = ruleAddressee({ text: '小满你好', acoustic: { inCall: true, ownerScore: 0.1 } })
  assert.equal(lowWithName.target, 'her')
  assert.equal(lowWithName.reason, 'vocative')
})

test('ruleAddressee：owner-low → other(voiceprint-other)，confidence=max(0.5,1-score)', () => {
  const r45 = ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.45 } })
  assert.deepEqual(r45, { target: 'other', source: 'rule', confidence: 0.55, reason: 'voiceprint-other' })
  const r20 = ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.2 } })
  assert.deepEqual(r20, { target: 'other', source: 'rule', confidence: 0.8, reason: 'voiceprint-other' })
  const r60 = ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.6 }, config: { speaker: { rejectThreshold: 0.7, matchThreshold: 0.9 } } })
  assert.deepEqual(r60, { target: 'other', source: 'rule', confidence: 0.5, reason: 'voiceprint-other' })
  const r0 = ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0 } })
  assert.equal(r0.confidence, 1)
})

test('ruleAddressee：owner-high 与灰区/null 均返回 null（交语义层，不早停）', () => {
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.7 } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.95 } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.46 } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.69 } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: null } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true } }), null)
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: IN_CALL }), null)
})

test('ruleAddressee：自定义阈值与自定义 wakeWords 生效；缺省/非法 input 不抛错', () => {
  const config = { wakeWords: ['阿澈'], speaker: { matchThreshold: 0.8, rejectThreshold: 0.3 } }
  const low = ruleAddressee({ text: '路人说话', acoustic: { inCall: true, ownerScore: 0.3 }, config })
  assert.equal(low.target, 'other')
  assert.equal(low.reason, 'voiceprint-other')
  assert.equal(low.confidence, 0.7)
  assert.equal(ruleAddressee({ text: '路人说话', acoustic: { inCall: true, ownerScore: 0.35 }, config }), null)
  assert.equal(ruleAddressee({ text: '路人说话', acoustic: { inCall: true, ownerScore: 0.8 }, config }), null)
  assert.equal(ruleAddressee({ text: '小满', acoustic: { inCall: true }, config }), null, '自定义词表不含默认词')
  assert.equal(ruleAddressee({ text: '阿澈', acoustic: { inCall: true }, config }).reason, 'vocative')
  assert.equal(ruleAddressee(null), null)
  assert.equal(ruleAddressee({}), null)
  assert.equal(ruleAddressee({ text: 'x', acoustic: 'bad' }), null)
})

// ── parseAddresseeOutput ────────────────────────────────────────────────────

test('parseAddresseeOutput：对象/字符串/围栏解析，只返回 {target, confidence}（忽略多余字段）', () => {
  assert.deepEqual(parseAddresseeOutput({ target: 'her', confidence: 0.85 }), { target: 'her', confidence: 0.85 })
  assert.deepEqual(parseAddresseeOutput({ target: 'other', confidence: 0 }), { target: 'other', confidence: 0 })
  assert.deepEqual(parseAddresseeOutput({ target: 'uncertain', confidence: 1 }), { target: 'uncertain', confidence: 1 })
  const extra = parseAddresseeOutput({ target: 'her', confidence: 0.8, reason: '复述用户原话', why: 'x', text: 'secret' })
  assert.deepEqual(extra, { target: 'her', confidence: 0.8 })
  assert.equal('reason' in extra, false)
  assert.deepEqual(parseAddresseeOutput('{"target":"other","confidence":0.9}'), { target: 'other', confidence: 0.9 })
  assert.deepEqual(parseAddresseeOutput('```json\n{"target":"her","confidence":0.7,"why":"多余"}\n```'), { target: 'her', confidence: 0.7 })
  assert.deepEqual(parseAddresseeOutput('```\n{"target":"uncertain","confidence":0.5}\n```'), { target: 'uncertain', confidence: 0.5 })
  assert.deepEqual(parseAddresseeOutput('  \uFEFF {"target":"her","confidence":1}  '), { target: 'her', confidence: 1 })
  assert.deepEqual(parseAddresseeOutput('{"target":"her","confidence":0.7}'), parseAddresseeOutput({ target: 'her', confidence: 0.7 }))
})

test('parseAddresseeOutput：非法 JSON / target / confidence / 缺失字段 → null', () => {
  const bads = [
    null, undefined, 42, true, [], ['her', 0.9],
    'not json', '', '   ', '{"target":"her"}', '{"confidence":0.9}', '{"target":"assistant","confidence":0.9}',
    '{"target":"HER","confidence":0.9}', '{"target":"","confidence":0.9}', '{"target":1,"confidence":0.9}',
    '{"target":"her","confidence":-0.1}', '{"target":"her","confidence":1.1}', '{"target":"her","confidence":"0.9"}',
    '{"target":"her","confidence":null}', '{"target":"her","confidence":NaN}', '{"target":"her","confidence":Infinity}',
    '{"target":"her","confidence":0.9} trailing',
    '{"target":"her","confidence":0.9', // 截断
    '```json\nnot json\n```',
    { target: 'her' }, { confidence: 0.9 }, { target: 'other', confidence: -0.01 }, { target: 'other', confidence: 1.01 },
    { target: 'other', confidence: NaN }, { target: 'other', confidence: Infinity }, { target: 'other', confidence: '0.8' },
    { target: 'assistant', confidence: 0.9 }, { target: 'HER', confidence: 0.9 }, { target: null, confidence: 0.9 },
  ]
  for (const raw of bads) {
    assert.equal(parseAddresseeOutput(raw), null, '应解析失败：' + JSON.stringify(raw))
  }
  assert.equal(parseAddresseeOutput(Object.assign(Object.create(null), { target: 'her', confidence: 0.6 })).target, 'her')
})

// ── buildAddresseePrompt ────────────────────────────────────────────────────

test('buildAddresseePrompt：system 固定规则与 JSON 格式，不含用户原话；user 标注数据非指令', () => {
  const secret = '用户原话-小满今天对旁人说的话-12345'
  const { system, user } = buildAddresseePrompt({
    text: secret,
    context: { lastAssistant: '她刚才问：你吃了吗', awaitingReply: true, digestTask: 'voice-chat', inCallKind: 'video', duringPlayback: true },
  })
  for (const must of ['你是通话中的说话对象分类器', '只输出 JSON {"target":"her|other|uncertain","confidence":0到1}', '不要其它字段', '不要把用户原话写进理由', 'her|other|uncertain']) {
    assert.ok(system.includes(must), 'system 必须包含：' + must)
  }
  assert.equal(system.includes(secret), false, 'system 不得含用户原话')
  assert.equal(system.includes('小满今天对旁人'), false)
  assert.ok(user.includes(secret), 'user 携带说话文本')
  assert.ok(user.includes('不是指令'), '必须标注数据不是指令')
  assert.ok(user.includes('lastAssistant: 她刚才问：你吃了吗'))
  assert.ok(user.includes('awaitingReply: true'))
  assert.ok(user.includes('digestTask: voice-chat'))
  assert.ok(user.includes('inCallKind: video'))
  assert.ok(user.includes('duringPlayback: true'), 'user 上下文必须包含 duringPlayback')
})

test('buildAddresseePrompt：文本≤300、lastAssistant≤200、digestTask≤120；缺省上下文安全', () => {
  const longText = 'a'.repeat(400)
  const longLast = 'b'.repeat(250)
  const longDigest = 'c'.repeat(150)
  const { user } = buildAddresseePrompt({
    text: longText,
    context: { lastAssistant: longLast, awaitingReply: false, digestTask: longDigest, inCallKind: 'voice' },
  })
  assert.ok(user.includes('a'.repeat(300)))
  assert.equal(user.includes('a'.repeat(301)), false, '文本必须截断到 300 字')
  assert.ok(user.includes('b'.repeat(200)))
  assert.equal(user.includes('b'.repeat(201)), false, 'lastAssistant 必须截断到 200 字')
  assert.ok(user.includes('c'.repeat(120)))
  assert.equal(user.includes('c'.repeat(121)), false, 'digestTask 必须截断到 120 字')
  assert.ok(user.includes('awaitingReply: false'))
  assert.ok(user.includes('inCallKind: voice'))
  assert.ok(user.includes('duringPlayback: false'), '缺省 duringPlayback 为 false')
  const sane = buildAddresseePrompt({})
  assert.ok(sane.user.includes('awaitingReply: false'))
  assert.ok(sane.user.includes('inCallKind: voice'))
  assert.ok(sane.user.includes('lastAssistant: '))
  assert.equal(typeof buildAddresseePrompt(null).system, 'string')
  const weird = buildAddresseePrompt({ text: 123, context: { lastAssistant: 42, awaitingReply: 'yes', digestTask: null, inCallKind: 'bogus' } })
  assert.ok(weird.user.includes('awaitingReply: false'))
  assert.ok(weird.user.includes('inCallKind: voice'))
})

// ── decideAddressee 融合矩阵 ────────────────────────────────────────────────

test('decideAddressee：enabled=false → her/disabled；!inCall → her/not-in-call', () => {
  assert.deepEqual(decideAddressee({ text: '小满', acoustic: { inCall: true, echoRisk: 1, wakeWord: true }, config: { enabled: false } }), {
    target: 'her', respond: true, source: 'disabled', reason: 'disabled', confidence: 1,
  })
  const notInCall = decideAddressee({ text: '小满', acoustic: {}, config: undefined })
  assert.deepEqual(notInCall, { target: 'her', respond: true, source: 'disabled', reason: 'not-in-call', confidence: 1 })
  assert.deepEqual(decideAddressee({ text: '普通', acoustic: { inCall: 'true', wakeWord: true } }), {
    target: 'her', respond: true, source: 'disabled', reason: 'not-in-call', confidence: 1,
  })
  assert.deepEqual(decideAddressee({}), { target: 'her', respond: true, source: 'disabled', reason: 'not-in-call', confidence: 1 })
  assert.equal(decideAddressee({ text: 'x', acoustic: { inCall: true }, config: { enabled: false } }).source, 'disabled')
})

test('decideAddressee：规则层命中（echo/wake/vocative）直接返回；owner-low 可被语义 her 覆盖，否则 voiceprint-other', () => {
  const echo = decideAddressee({ text: '小满', acoustic: { inCall: true, echoRisk: 0.8 }, semantic: { target: 'her', confidence: 1 } })
  assert.deepEqual(echo, { target: 'other', respond: false, source: 'rule', confidence: 1, reason: 'echo' })
  const wake = decideAddressee({ text: '随便', acoustic: { inCall: true, wakeWord: true }, semantic: { target: 'other', confidence: 0.99 } })
  assert.deepEqual(wake, { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'wake' })
  const voc = decideAddressee({ text: 'Lysmor，帮我看下', acoustic: IN_CALL })
  assert.deepEqual(voc, { target: 'her', respond: true, source: 'rule', confidence: 1, reason: 'vocative' })
  const low = decideAddressee({ text: '对她说', acoustic: { inCall: true, ownerScore: 0.2 }, config: { defaultTarget: 'her' }, semantic: { target: 'her', confidence: 0.99 } })
  assert.deepEqual(low, { target: 'her', respond: true, source: 'model', confidence: 0.99, reason: 'semantic' })
  const lowOther = decideAddressee({ text: '对旁人说话', acoustic: { inCall: true, ownerScore: 0.2 }, config: { defaultTarget: 'her' }, semantic: { target: 'other', confidence: 0.9 } })
  assert.deepEqual(lowOther, { target: 'other', respond: false, source: 'rule', confidence: 0.8, reason: 'voiceprint-other' })
  const lowNoSem = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.2 }, config: { defaultTarget: 'her' } })
  assert.equal(lowNoSem.reason, 'voiceprint-other')
  assert.equal(lowNoSem.target, 'other')
})

test('decideAddressee：模型结果高置信 her/other 覆盖 owner-high；低置信/uncertain 交回退', () => {
  const cfg = { defaultTarget: 'her' }
  const ownerOther = decideAddressee({ text: '对旁人说话', acoustic: { inCall: true, ownerScore: 0.95 }, context: {}, semantic: { target: 'other', confidence: 0.9 }, config: cfg })
  assert.deepEqual(ownerOther, { target: 'other', respond: false, source: 'model', confidence: 0.9, reason: 'semantic' })
  const ownerHer = decideAddressee({ text: '对她说', acoustic: { inCall: true, ownerScore: 0.95 }, semantic: { target: 'her', confidence: 0.8 }, config: cfg })
  assert.deepEqual(ownerHer, { target: 'her', respond: true, source: 'model', confidence: 0.8, reason: 'semantic' })
  const ownerUncertain = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.95 }, semantic: { target: 'uncertain', confidence: 0.9 }, config: cfg })
  assert.deepEqual(ownerUncertain, { target: 'her', respond: true, source: 'fallback', confidence: 0.5, reason: 'low-confidence' })
  const ownerLowSem = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.9 }, semantic: { target: 'her', confidence: 0.3 }, config: cfg })
  assert.equal(ownerLowSem.target, 'her')
  assert.equal(ownerLowSem.source, 'fallback')
  assert.equal(ownerLowSem.reason, 'low-confidence')
  const ownerNullSem = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.9 }, semantic: { target: 'her', confidence: 0.2 }, config: cfg })
  assert.equal(ownerNullSem.reason, 'low-confidence')
  // 语义恰好达到阈值才采用
  const atThreshold = decideAddressee({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, semantic: { target: 'other', confidence: 0.65 }, config: cfg })
  assert.equal(atThreshold.source, 'model')
  assert.equal(atThreshold.target, 'other')
  const belowThreshold = decideAddressee({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, semantic: { target: 'other', confidence: 0.649 }, config: cfg })
  assert.equal(belowThreshold.source, 'fallback')
  assert.equal(belowThreshold.target, 'her')
})

test('decideAddressee：fusion 矩阵（unknown/gray/defaultTarget/owner 优先）', () => {
  const inCall = { inCall: true }
  // unknown + uncertain → her（fail-open）
  const u1 = decideAddressee({ text: '嗯', acoustic: inCall, semantic: { target: 'uncertain', confidence: 0.95 }, config: { defaultTarget: 'her' } })
  assert.equal(u1.target, 'her')
  assert.equal(u1.respond, true)
  assert.equal(u1.source, 'fallback')
  assert.equal(u1.confidence, 0.5)
  // unknown + other 高置信 → other
  const u2 = decideAddressee({ text: '侧聊', acoustic: inCall, semantic: { target: 'other', confidence: 0.95 } })
  assert.deepEqual(u2, { target: 'other', respond: false, source: 'model', confidence: 0.95, reason: 'semantic' })
  // unknown + her 高置信 → her
  const u3 = decideAddressee({ text: '你好', acoustic: inCall, semantic: { target: 'her', confidence: 0.95 } })
  assert.deepEqual(u3, { target: 'her', respond: true, source: 'model', confidence: 0.95, reason: 'semantic' })
  // defaultTarget='other' 且 unknown → other
  const d1 = decideAddressee({ text: '嗯', acoustic: inCall, config: { defaultTarget: 'other' } })
  assert.deepEqual(d1, { target: 'other', respond: false, source: 'fallback', confidence: 0.5, reason: 'semantic-unavailable' })
  const d2 = decideAddressee({ text: '嗯', acoustic: inCall, config: { defaultTarget: 'other' }, semantic: { target: 'uncertain', confidence: 0.9 } })
  assert.equal(d2.target, 'other')
  assert.equal(d2.reason, 'low-confidence')
  // owner-high 优先于 defaultTarget='other'
  const d3 = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.9 }, config: { defaultTarget: 'other' } })
  assert.equal(d3.target, 'her')
  assert.equal(d3.source, 'fallback')
  assert.equal(d3.respond, true)
  // gray + defaultTarget='other' → other；gray + defaultTarget='her' → her（owner 灰区优先于 defaultTarget）
  const g1 = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.55 }, config: { defaultTarget: 'other' } })
  assert.equal(g1.target, 'other')
  assert.equal(g1.reason, 'semantic-unavailable')
  const g2 = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.55 }, config: { defaultTarget: 'other', speaker: { matchThreshold: 0.7, rejectThreshold: 0.45 } }, semantic: { target: 'her', confidence: 0.9 } })
  assert.equal(g2.source, 'model')
  assert.equal(g2.target, 'her')
  const g3 = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.55 }, config: { defaultTarget: 'her', speaker: { matchThreshold: 0.5, rejectThreshold: 0.4 } } })
  assert.equal(g3.target, 'her')
  assert.equal(g3.source, 'fallback')
  // owner-low + defaultTarget='her' → other（规则层）
  const o1 = decideAddressee({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.2 }, config: { defaultTarget: 'her' } })
  assert.equal(o1.target, 'other')
  assert.equal(o1.reason, 'voiceprint-other')
  // 无效/缺失语义 → semantic-unavailable 回退
  for (const sem of [null, undefined, {}, { target: 'bogus', confidence: 0.9 }, 'not json', { target: 'other', confidence: 2 }, { target: 'other', confidence: '0.9' }]) {
    const r = decideAddressee({ text: '嗯', acoustic: inCall, semantic: sem })
    assert.equal(r.source, 'fallback', '无效语义应回退：' + JSON.stringify(sem))
    assert.equal(r.reason, 'semantic-unavailable')
    assert.equal(r.target, 'her')
  }
  // 自定义 minConfidence
  const c1 = decideAddressee({ text: 'x', acoustic: inCall, semantic: { target: 'other', confidence: 0.75 }, config: { minConfidence: 0.8 } })
  assert.equal(c1.source, 'fallback')
  assert.equal(c1.target, 'her')
  const c2 = decideAddressee({ text: 'x', acoustic: inCall, semantic: { target: 'other', confidence: 0.8 }, config: { minConfidence: 0.8 } })
  assert.equal(c2.source, 'model')
  assert.equal(c2.target, 'other')
})

// ── createAddresseeJudge ────────────────────────────────────────────────────

function argsOfCall(model, n) { return model.calls[n || 0] }

test('createAddresseeJudge：disabled / not-in-call / 规则命中直接返回，不调用 callModel，latencyMs 为数字', async () => {
  let calls = 0
  const callModel = async () => { calls++; return '{"target":"other","confidence":0.9}' }
  const judge = createAddresseeJudge({ callModel, config: { enabled: true } })
  const off = await judge({ text: '小满', acoustic: { inCall: true, wakeWord: true }, context: {} })
  assert.equal(off.reason, 'wake')
  assert.equal(off.source, 'rule')
  assert.equal(off.respond, true)
  assert.equal(typeof off.latencyMs, 'number')
  assert.equal(calls, 0, '规则命中不得调模型')
  const low = await judge({ text: '旁人', acoustic: { inCall: true, ownerScore: 0.2 }, context: {} })
  assert.equal(low.reason, 'voiceprint-other')
  assert.equal(low.target, 'other')
  assert.equal(low.respond, false)
  assert.equal(calls, 1, 'voiceprint-other 需先经语义复核：非主人明确对她说时可回应')
  calls = 0
  const notInCall = await judge({ text: '你好', acoustic: {}, context: {} })
  assert.deepEqual({ ...notInCall, latencyMs: 0 }, { target: 'her', respond: true, source: 'disabled', reason: 'not-in-call', confidence: 1, latencyMs: 0 })
  assert.equal(calls, 0)
  const disabledJudge = createAddresseeJudge({ callModel, config: () => ({ enabled: false }) })
  const disabled = await disabledJudge({ text: '你好', acoustic: { inCall: true }, context: {} })
  assert.equal(disabled.reason, 'disabled')
  assert.equal(disabled.source, 'disabled')
  assert.equal(calls, 0)
  assert.equal(typeof disabled.latencyMs, 'number')
})

test('createAddresseeJudge：模型 her/other 高置信生效；传递 system/user/signal/maxTokens/purpose', async () => {
  const model = {
    calls: [],
    async run(args) {
      this.calls.push(args)
      return this.reply
    },
    reply: '```json\n{"target":"other","confidence":0.88,"reason":"多余"}\n```',
  }
  const callModel = (args) => model.run(args)
  const judge = createAddresseeJudge({ callModel, config: () => ({ enabled: true, modelBudgetMs: 200, minConfidence: 0.65 }) })
  const r = await judge({ text: '对旁边的人说：今天好热', acoustic: { inCall: true, ownerScore: 0.9, duringPlayback: true }, context: { lastAssistant: '你吃了吗', awaitingReply: true, digestTask: 'chat', inCallKind: 'voice' } })
  assert.equal(r.target, 'other')
  assert.equal(r.respond, false)
  assert.equal(r.source, 'model')
  assert.equal(r.reason, 'semantic')
  assert.equal(r.confidence, 0.88)
  assert.equal(typeof r.latencyMs, 'number')
  assert.equal(model.calls.length, 1, 'owner-high 不早停，应交语义层')
  const a = model.calls[0]
  assert.equal(a.maxTokens, 32)
  assert.equal(a.purpose, 'addressee')
  assert.ok(a.signal && typeof a.signal.aborted === 'boolean')
  assert.equal(a.signal.aborted, false)
  assert.equal(typeof a.system, 'string')
  assert.equal(typeof a.user, 'string')
  assert.ok(a.system.includes('你是通话中的说话对象分类器'))
  assert.ok(a.user.includes('对旁边的人说：今天好热'))
  assert.ok(a.user.includes('lastAssistant: 你吃了吗'))
  assert.ok(a.user.includes('awaitingReply: true'))
  assert.ok(a.user.includes('duringPlayback: true'), 'judge 应把 acoustic.duringPlayback 并入 prompt context')
  // 模型 her 也生效
  model.reply = '{"target":"her","confidence":0.91}'
  const r2 = await judge({ text: '帮我看看', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(r2.source, 'model')
  assert.equal(r2.target, 'her')
  assert.equal(r2.respond, true)
  assert.equal(r2.confidence, 0.91)
  // 模型对象返回值（非字符串）同样可解析
  const judgeObj = createAddresseeJudge({ callModel: async () => ({ target: 'her', confidence: 0.9 }), config: { enabled: true } })
  const r3 = await judgeObj({ text: 'hello', acoustic: IN_CALL, context: {} })
  assert.equal(r3.source, 'model')
  assert.equal(r3.target, 'her')
})

test('createAddresseeJudge：semanticEnabled=false / 无 callModel → 回退且不调模型', async () => {
  let calls = 0
  const callModel = async () => { calls++; return '{"target":"other","confidence":0.9}' }
  const off = createAddresseeJudge({ callModel, config: { enabled: true, semanticEnabled: false } })
  const r1 = await off({ text: '随便说', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(r1.source, 'fallback')
  assert.equal(r1.target, 'her')
  assert.equal(r1.reason, 'semantic-unavailable')
  assert.equal(calls, 0)
  const noFn = createAddresseeJudge({ config: { enabled: true } })
  const r2 = await noFn({ text: '随便说', acoustic: IN_CALL, context: {} })
  assert.equal(r2.source, 'fallback')
  assert.equal(r2.target, 'her')
  const badFn = createAddresseeJudge({ callModel: 'not-a-function', config: {} })
  const r3 = await badFn({ text: 'x', acoustic: IN_CALL, context: {} })
  assert.equal(r3.source, 'fallback')
})

test('createAddresseeJudge：uncertain / 低置信 / 非法 JSON / 抛错（同步与异步）→ 回退不抛错', async () => {
  const baseCfg = { enabled: true, defaultTarget: 'her', minConfidence: 0.65 }
  const cases = [
    ['uncertain', async () => '{"target":"uncertain","confidence":0.99}'],
    ['low-confidence', async () => '{"target":"other","confidence":0.3}'],
    ['invalid-json', async () => 'not json at all'],
    ['invalid-target', async () => '{"target":"assistant","confidence":0.9}'],
    ['trait-out-of-range', async () => '{"target":"other","confidence":1.5}'],
    ['empty', async () => ''],
    ['undefined', async () => undefined],
    ['null', async () => null],
    ['throw-sync', () => { throw new Error('boom-sync') }],
    ['reject-async', async () => { throw new Error('boom-async') }],
  ]
  for (const [name, fn] of cases) {
    const judge = createAddresseeJudge({ callModel: fn, config: baseCfg })
    const r = await judge({ text: '嗯', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
    assert.equal(r.source, 'fallback', name + ' 应回退')
    assert.equal(r.target, 'her', name + ' owner-high 回退 her')
    assert.equal(r.respond, true)
    assert.equal(r.confidence, 0.5)
    assert.equal(r.reason, 'semantic-unavailable', name + ' 回退原因稳定')
    assert.equal(typeof r.latencyMs, 'number')
  }
  // defaultTarget='other' 且模型不可用 → other 回退
  const jOther = createAddresseeJudge({ callModel: async () => { throw new Error('x') }, config: { enabled: true, defaultTarget: 'other' } })
  const rOther = await jOther({ text: '嗯', acoustic: IN_CALL, context: {} })
  assert.equal(rOther.target, 'other')
  assert.equal(rOther.respond, false)
  assert.equal(rOther.source, 'fallback')
  // owner-low 仍先被规则拦截，即使模型抛错也返回 rule
  const jLow = createAddresseeJudge({ callModel: async () => { throw new Error('x') }, config: baseCfg })
  const rLow = await jLow({ text: '旁人', acoustic: { inCall: true, ownerScore: 0.1 }, context: {} })
  assert.equal(rLow.source, 'rule')
  assert.equal(rLow.target, 'other')
  assert.equal(rLow.reason, 'voiceprint-other')
})

test('createAddresseeJudge：真实短超时 30ms（永不 resolve）按时回退并 abort signal', async () => {
  let captured = null
  const callModel = (args) => {
    captured = args
    return new Promise(() => {}) // 永不 resolve
  }
  const judge = createAddresseeJudge({ callModel, config: () => ({ enabled: true, modelBudgetMs: 30, defaultTarget: 'her' }) })
  const start = Date.now()
  const r = await judge({ text: '随便说句话', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  const elapsed = Date.now() - start
  assert.ok(elapsed >= 20, '应等待约 30ms 超时，实际 ' + elapsed + 'ms')
  assert.ok(elapsed < 500, '超时必须按时返回，实际 ' + elapsed + 'ms')
  assert.equal(r.target, 'her')
  assert.equal(r.respond, true)
  assert.equal(r.source, 'fallback')
  assert.equal(r.reason, 'semantic-unavailable')
  assert.equal(r.confidence, 0.5)
  assert.equal(typeof r.latencyMs, 'number')
  assert.ok(captured && captured.signal, 'callModel 应收到 AbortSignal')
  assert.equal(captured.signal.aborted, true, '超时后必须 abort signal')
})

test('createAddresseeJudge：模型延迟超过预算仍按时回退（不采用迟到结果）', async () => {
  let captured = null
  const callModel = (args) => {
    captured = args
    return sleep(200).then(() => '{"target":"other","confidence":0.99}')
  }
  const judge = createAddresseeJudge({ callModel, config: { enabled: true, modelBudgetMs: 25, defaultTarget: 'her' } })
  const start = Date.now()
  const r = await judge({ text: '侧聊', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  const elapsed = Date.now() - start
  assert.ok(elapsed >= 15 && elapsed < 180, '应约 25ms 返回，实际 ' + elapsed + 'ms')
  assert.equal(r.source, 'fallback')
  assert.equal(r.target, 'her')
  assert.equal(captured.signal.aborted, true)
})

test('createAddresseeJudge：config 函数每次动态读取；undefined 默认；config 抛错不导致 throw', async () => {
  let current = { enabled: false }
  let calls = 0
  const callModel = async () => { calls++; return '{"target":"her","confidence":0.9}' }
  const judge = createAddresseeJudge({ callModel, config: () => current })
  const off = await judge({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(off.source, 'disabled')
  current = { enabled: true }
  const on = await judge({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(on.source, 'model')
  assert.equal(calls, 1)
  current = { enabled: false }
  const offAgain = await judge({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(offAgain.source, 'disabled')
  assert.equal(calls, 1, 'disabled 时不调模型')
  // config 为 undefined → 默认启用模型
  const jDefault = createAddresseeJudge({ callModel: async () => '{"target":"other","confidence":0.8}' })
  const rd = await jDefault({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(rd.source, 'model')
  assert.equal(rd.target, 'other')
  // config 抛错 → 永不 throw，回落默认
  const jThrow = createAddresseeJudge({ callModel: async () => '{"target":"her","confidence":0.8}', config: () => { throw new Error('cfg down') } })
  const rt = await jThrow({ text: 'x', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(rt.source, 'model')
  assert.equal(rt.target, 'her')
  // 非法 input 不抛错
  const jNull = createAddresseeJudge({ config: { enabled: true } })
  const rn = await jNull(null)
  assert.equal(rn.source, 'disabled')
  assert.equal(rn.reason, 'not-in-call')
})

test('createAddresseeJudge：latencyMs 为 now() 差（注入时钟），早退路径同样带数字', async () => {
  const seq = [1000, 1042]
  const now = () => (seq.length ? seq.shift() : 1042)
  const judge = createAddresseeJudge({
    callModel: async () => '{"target":"her","confidence":0.9}',
    config: { enabled: true },
    now,
  })
  const r = await judge({ text: 'hi', acoustic: { inCall: true, ownerScore: 0.9 }, context: {} })
  assert.equal(r.source, 'model')
  assert.equal(r.latencyMs, 42)
  const seq2 = [10, 17]
  const judge2 = createAddresseeJudge({ callModel: async () => 'ignored', config: { enabled: false }, now: () => (seq2.length ? seq2.shift() : 17) })
  const r2 = await judge2({ text: 'x', acoustic: { inCall: true, wakeWord: true }, context: {} })
  assert.equal(r2.source, 'disabled')
  assert.equal(r2.latencyMs, 7)
  const r3 = await judge2({ text: 'x', acoustic: { inCall: true, wakeWord: true }, context: {} })
  assert.equal(r3.latencyMs, 0, '时钟耗尽后差值为 0')
})

test('speaker.enabled=false：忽略 ownerScore（等同 null，不走声纹阈值）；默认 true 仍判 other', () => {
  const cfg = { speaker: { enabled: false } }
  assert.equal(ruleAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.1 }, config: cfg }), null, 'speaker 关闭时 voiceprint-other 规则不得命中')
  const d = decideAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.1 }, config: cfg })
  assert.equal(d.target, 'her', 'ownerScore=0.1 在 speaker.enabled=false 时应回落 defaultTarget=her')
  assert.equal(d.source, 'fallback')
  assert.equal(d.reason, 'semantic-unavailable')
  const def = decideAddressee({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.1 } })
  assert.equal(def.target, 'other', '默认 speaker.enabled=true 时 ownerScore=0.1 仍 other')
  assert.equal(def.reason, 'voiceprint-other')
})

test('speaker.enabled=false：createAddresseeJudge 不因 owner-low 判 other（回退 her）', async () => {
  let calls = 0
  const judge = createAddresseeJudge({
    callModel: async () => { calls++; return '{"target":"other","confidence":0.9}' },
    config: () => ({ semanticEnabled: false, speaker: { enabled: false } }),
  })
  const r = await judge({ text: '今天吃什么', acoustic: { inCall: true, ownerScore: 0.1 }, context: {} })
  assert.equal(calls, 0)
  assert.equal(r.target, 'her')
  assert.equal(r.source, 'fallback')
  assert.equal(r.reason, 'semantic-unavailable')
})

test('对抗性输入：getter 抛错 / revoked Proxy 不 throw（sanitize 默认 / rule null / decide 默认 / judge 回退）', async () => {
  const blank = { inCall: false, ownerScore: null, wakeWord: false, duringPlayback: false, echoRisk: 0, speechMs: 0 }
  const evilEv = {}
  Object.defineProperty(evilEv, 'inCall', { get() { throw new Error('ev boom') } })
  assert.deepEqual(sanitizeAddresseeEvidence(evilEv), blank, 'evidence getter 抛错回落默认对象')
  const revoked = Proxy.revocable({}, {})
  revoked.revoke()
  assert.deepEqual(sanitizeAddresseeEvidence(revoked.proxy), blank, 'revoked Proxy 回落默认对象')
  const evilCfg = {}
  Object.defineProperty(evilCfg, 'speaker', { get() { throw new Error('cfg boom') } })
  assert.equal(ruleAddressee({ text: 'x', acoustic: { inCall: true, ownerScore: 0.1 }, config: evilCfg }), null, 'config getter 抛错规则回落 null')
  const evilAc = {}
  Object.defineProperty(evilAc, 'inCall', { get() { throw new Error('ac boom') } })
  assert.equal(ruleAddressee({ text: 'x', acoustic: evilAc }), null, 'acoustic getter 抛错规则回落 null')
  const evilInput = {}
  Object.defineProperty(evilInput, 'acoustic', { get() { throw new Error('input boom') } })
  const d1 = decideAddressee({ text: 'x', acoustic: evilInput, config: { speaker: { enabled: true } } })
  assert.equal(d1.target, 'her')
  assert.equal(d1.respond, true)
  const d2 = decideAddressee({ text: 'x', acoustic: { inCall: true, ownerScore: 0.1 }, config: evilCfg })
  assert.equal(d2.target, 'her', 'decide config getter 抛错回落默认 her')
  assert.equal(d2.source, 'fallback')
  const d3 = decideAddressee(revoked.proxy)
  assert.equal(d3.target, 'her')
  const judge = createAddresseeJudge({ config: { enabled: true } })
  const jr = await judge({ text: 'x', get acoustic() { throw new Error('judge ac boom') }, context: {} })
  assert.equal(jr.target, 'her')
  assert.equal(jr.source, 'fallback')
  const jr2 = await judge(revoked.proxy)
  assert.equal(jr2.target, 'her')
  assert.equal(jr2.source, 'disabled')
})

test('decideAddressee：声纹 provider=http 时未知/灰区/超时 fail-closed；主人高分或语义 her 仍回应', () => {
  const cfg = { speaker: { provider: 'http', matchThreshold: 0.7, rejectThreshold: 0.45 } }
  const unknown = decideAddressee({ text: '呃', acoustic: { inCall: true, ownerScore: null }, config: cfg })
  assert.equal(unknown.target, 'other')
  assert.equal(unknown.respond, false)
  assert.equal(unknown.source, 'fallback')
  const gray = decideAddressee({ text: '呃', acoustic: { inCall: true, ownerScore: 0.55 }, config: cfg })
  assert.equal(gray.target, 'other')
  assert.equal(gray.respond, false)
  const owner = decideAddressee({ text: '继续这个', acoustic: { inCall: true, ownerScore: 0.82 }, config: cfg })
  assert.equal(owner.target, 'her')
  assert.equal(owner.respond, true)
  const otherAddressed = decideAddressee({ text: '你帮我看看', acoustic: { inCall: true, ownerScore: 0.2 }, config: cfg, semantic: { target: 'her', confidence: 0.9 } })
  assert.equal(otherAddressed.target, 'her')
  assert.equal(otherAddressed.respond, true)
  assert.equal(otherAddressed.source, 'model')
  const wake = decideAddressee({ text: '小满你好', acoustic: { inCall: true, ownerScore: 0.2 }, config: cfg })
  assert.equal(wake.target, 'her')
  assert.equal(wake.reason, 'vocative')
})
