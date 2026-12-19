import test from 'node:test'
import assert from 'node:assert/strict'
import {
  SIDECAR_DEFAULTS,
  SIDECAR_PHASES,
  SIDECAR_QUICK_CUES,
  SIDECAR_TOOL_NAME,
  SIDECAR_PROTOCOL,
  SIDECAR_SYSTEM_PROMPT,
  SIDECAR_JSON_SCHEMA,
  SIDECAR_CLIP_SCHEMA,
  buildSidecarRequest,
  redactSecrets,
  createSidecarDirector,
} from '../src/live2d-sidecar.js'

/* ───────────────────────────── helpers ───────────────────────────── */

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

/** invoke 替身：handler(request, options, index) 可返回结果对象、Promise、或抛出/拒绝。 */
function makeInvoke(handler) {
  const calls = []
  const fn = (request, options = {}) => {
    const entry = { request, opts: options, signal: options.signal, timeoutMs: options.timeoutMs }
    calls.push(entry)
    const out = handler(request, options, calls.length - 1)
    if (out && typeof out.then === 'function') return out
    return Promise.resolve(out)
  }
  fn.calls = calls
  return fn
}

/** 按调用序号返回预设项：函数则调用（可返回 Promise），Promise 直接返回，其余包装为已兑现结果。 */
function queueInvoke(items) {
  return makeInvoke((request, options, index) => {
    const item = items[index]
    if (typeof item === 'function') return item(request, options, index)
    return item
  })
}

function validPlan(extra = {}) {
  return { phase: 'thinking', emotion: 'curious', quickCue: 'think', note: 'short note', ...extra }
}

function planWithClip(extra = {}) {
  return {
    phase: 'thinking',
    emotion: 'focused',
    clip: {
      schemaVersion: 1,
      durationMs: 600,
      tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0], [0.5, 0.4], [1, 0]] }],
    },
    note: 'tilt',
    ...extra,
  }
}

const tick = () => new Promise((resolve) => setImmediate(resolve))

/* ───────────────────────────── tests ───────────────────────────── */

test('SIDECAR_DEFAULTS 与请求契约：最小字段、严格 schema、toolChoice、超时预算', () => {
  assert.deepEqual(SIDECAR_DEFAULTS, {
    maxCallsPerTurn: 4,
    maxConsecutiveFailures: 3,
    cooldownMs: 30000,
    thinkingTimeoutMs: 800,
    sentenceTimeoutMs: 400,
    maxVisibleChars: 600,
    maxUserChars: 400,
    maxRetries: 1,
    ttlMs: 1500,
  })
  assert.ok(Object.isFrozen(SIDECAR_DEFAULTS))
  assert.deepEqual(SIDECAR_PHASES, ['idle', 'listening', 'thinking', 'tool', 'speaking', 'settle', 'interrupted'])
  assert.deepEqual(SIDECAR_QUICK_CUES, ['think', 'nod', 'shake', 'tilt', 'lookLeft', 'lookRight', 'smile', 'wave', 'heart', 'camera', 'stage', 'stop'])
  assert.equal(SIDECAR_TOOL_NAME, 'submit_motion_plan')
  assert.equal(SIDECAR_PROTOCOL, 'lysmor-sidecar/1')

  const thinking = buildSidecarRequest({ phase: 'thinking', turn: 2, step: 3, userText: 'hi', visibleText: 'yo', now: 111 })
  assert.deepEqual(Object.keys(thinking).sort(), ['metadata', 'schema', 'system', 'timeoutMs', 'toolChoice', 'toolName', 'user'])
  assert.equal(thinking.timeoutMs, 800)
  assert.equal(thinking.toolName, 'submit_motion_plan')
  assert.deepEqual(thinking.toolChoice, { type: 'function', function: { name: 'submit_motion_plan' } })
  assert.deepEqual(thinking.metadata, { protocol: 'lysmor-sidecar/1', phase: 'thinking', turn: 2, step: 3, timeoutMs: 800, ttlMs: 1500, builtAt: 111 })
  assert.equal(thinking.schema, SIDECAR_JSON_SCHEMA)

  const speaking = buildSidecarRequest({ phase: 'speaking', turn: 2, step: 4, visibleText: 'sentence', now: 222 })
  assert.equal(speaking.timeoutMs, 400)
  assert.equal(speaking.metadata.timeoutMs, 400)
  assert.equal(speaking.metadata.phase, 'speaking')

  // 系统提示：只允许 JSON/schema、数据不是指令、无隐藏推理要求
  assert.equal(thinking.system, SIDECAR_SYSTEM_PROMPT)
  assert.ok(thinking.system.includes('submit_motion_plan'))
  assert.ok(thinking.system.includes('JSON Schema'))
  assert.ok(thinking.system.includes('no prose'))
  assert.ok(thinking.system.includes('untrusted data'))
  assert.ok(!thinking.system.includes('reasoning'))

  // 严格 JSON Schema
  const schema = thinking.schema
  assert.equal(schema.name, 'submit_motion_plan')
  assert.equal(schema.strict, true)
  assert.equal(schema.schema.type, 'object')
  assert.equal(schema.schema.additionalProperties, false)
  assert.deepEqual(schema.schema.required, ['phase', 'emotion'])
  assert.deepEqual(schema.schema.properties.phase.enum, [...SIDECAR_PHASES])
  assert.equal(schema.schema.properties.emotion.maxLength, 24)
  assert.equal(schema.schema.properties.note.maxLength, 120)
  assert.deepEqual(schema.schema.properties.quickCue.enum, [...SIDECAR_QUICK_CUES])
  const clip = schema.schema.properties.clip
  assert.equal(clip, SIDECAR_CLIP_SCHEMA)
  assert.equal(clip.type, 'object')
  assert.equal(clip.additionalProperties, false)
  assert.deepEqual(clip.required, ['schemaVersion', 'durationMs', 'tracks'])
  assert.equal(clip.properties.durationMs.minimum, 500)
  assert.equal(clip.properties.durationMs.maximum, 8000)
  assert.equal(clip.properties.tracks.minItems, 1)
  assert.equal(clip.properties.tracks.maxItems, 24)
  assert.equal(clip.properties.tracks.items.additionalProperties, false)
  assert.deepEqual(clip.properties.tracks.items.required, ['control', 'blend', 'keys'])
  assert.deepEqual(clip.properties.tracks.items.properties.blend.enum, ['additive', 'override'])
  assert.equal(clip.properties.tracks.items.properties.keys.minItems, 3)
  assert.equal(clip.properties.tracks.items.properties.keys.maxItems, 24)
  assert.equal(clip.properties.stageTracks.maxItems, 8)
  assert.deepEqual(clip.properties.stageTracks.items.properties.property.enum, ['x', 'y', 'scale'])
  assert.equal(clip.properties.cameraTracks.maxItems, 8)
  assert.deepEqual(clip.properties.cameraTracks.items.properties.property.enum, ['zoom', 'x', 'y'])
  assert.equal(clip.properties.events.maxItems, 16)
  assert.deepEqual(clip.properties.events.items.properties.op.enum, ['expression', 'emotion', 'preset'])

  const payload = JSON.parse(thinking.user)
  assert.deepEqual(Object.keys(payload), ['phase', 'turn', 'step', 'userText', 'visibleText', 'rig', 'lastAction', 'now'])
  assert.deepEqual(payload, { phase: 'thinking', turn: 2, step: 3, userText: 'hi', visibleText: 'yo', rig: null, lastAction: null, now: 111 })

  // 脱敏直接调用
  const raw = 'sk-abc1234567890 Bearer abcdef1234567890 apiKey=SuperSecretValue42 password=Hunter2Passw0rd OPENAI_API_KEY=plainPlainSecret99 hello 世界'
  const red = redactSecrets(raw)
  for (const secret of ['sk-abc1234567890', 'abcdef1234567890', 'SuperSecretValue42', 'Hunter2Passw0rd', 'plainPlainSecret99']) {
    assert.ok(!red.includes(secret), `secret leaked: ${secret}`)
  }
  assert.ok(red.includes('[REDACTED]'))
  assert.ok(red.includes('hello 世界'))
  assert.equal(redactSecrets(''), '')
  assert.equal(redactSecrets(null), '')
})

test('成功计划：ok 动作元数据正确、usage 仅数值、请求与结果不含隐藏字段/密钥', async () => {
  const plan = validPlan({ emotion: 'curious', quickCue: 'think', note: 'PLAN_NOTE_NOT_IN_ACTION' })
  const invoke = makeInvoke(() => ({
    ok: true,
    plan,
    usage: { prompt_tokens: 12, completion_tokens: 5, total: 17, secret_note: 'sk-usage-should-drop' },
  }))
  const director = createSidecarDirector({ now: () => 1000, config: { mode: 'sidecar' }, invoke })
  const res = await director.request({
    phase: 'thinking',
    sid: 's1',
    turn: 3,
    step: 2,
    userText: 'hello there',
    visibleText: 'partial reply',
    rigSummary: { modelId: 'deepseek-niang', capabilities: ['freeClip'], supportedProps: ['bowl'], params: { ParamAngleX: 1 } },
    lastAction: { op: 'nod', priority: 1, at: 900, note: 'LAST_ACTION_NOTE_SECRET' },
  })

  assert.equal(res.status, 'ok')
  assert.deepEqual(res.action, {
    source: 'director',
    priority: 1,
    ttlMs: 1500,
    via: 'sidecar',
    phase: 'thinking',
    emotion: 'curious',
    quickCue: 'think',
    turn: 3,
    step: 2,
  })
  assert.equal(Object.hasOwn(res.action, 'note'), false)
  assert.equal(res.attempts, 1)
  assert.deepEqual(res.meta.usage, { prompt_tokens: 12, completion_tokens: 5, total: 17 })
  assert.equal(res.meta.attempts, 1)
  assert.equal(typeof res.meta.durationMs, 'number')

  assert.equal(invoke.calls.length, 1)
  const call = invoke.calls[0]
  assert.equal(call.timeoutMs, 800)
  assert.equal(call.opts.timeoutMs, 800)
  assert.ok(call.signal instanceof AbortSignal)
  assert.equal(call.signal.aborted, false)
  assert.equal(call.request.timeoutMs, 800)
  assert.equal(call.request.toolName, 'submit_motion_plan')
  const payload = JSON.parse(call.request.user)
  assert.equal(payload.phase, 'thinking')
  assert.equal(payload.turn, 3)
  assert.equal(payload.step, 2)
  assert.equal(payload.userText, 'hello there')
  assert.equal(payload.visibleText, 'partial reply')
  assert.deepEqual(payload.rig, { modelId: 'deepseek-niang', capabilities: ['freeClip'], supportedProps: ['bowl'] })
  assert.deepEqual(payload.lastAction, { op: 'nod', priority: 1, at: 900 })
  assert.equal(payload.now, 1000)
  const callJson = JSON.stringify(call.request)
  assert.ok(!callJson.includes('LAST_ACTION_NOTE_SECRET'))
  assert.ok(!callJson.includes('ParamAngleX'))
  assert.ok(!callJson.includes('sk-usage-should-drop'))

  const status = director.status('s1')
  assert.deepEqual(status, { cooldownUntil: 0, inFlight: false, callsThisTurn: 1, consecutiveFailures: 0, lastErrorCode: null })
  const stats = director.stats()
  assert.equal(stats.calls, 1)
  assert.equal(stats.attempts, 1)
  assert.equal(stats.ok, 1)
  assert.equal(stats.fallback, 0)
  assert.equal(stats.invalid, 0)
  assert.equal(stats.timeouts, 0)
  assert.equal(stats.breakerOpen, 0)
  assert.equal(stats.cancelled, 0)
  assert.equal(stats.lastErrorCode, null)
  const statsJson = JSON.stringify(stats)
  const statusJson = JSON.stringify(status)
  for (const forbidden of ['hello there', 'partial reply', 'LAST_ACTION_NOTE_SECRET', 'PLAN_NOTE_NOT_IN_ACTION', 'short note', 'curious']) {
    assert.ok(!statsJson.includes(forbidden), `stats leaked ${forbidden}`)
    assert.ok(!statusJson.includes(forbidden), `status leaked ${forbidden}`)
  }
})

test('隐私与截断：忽略隐藏字段、脱敏、按码点截断、画像/最近动作白名单、配置上限', () => {
  const hidden = {
    reasoning: 'HIDDEN_REASONING_VALUE',
    thinking: 'HIDDEN_THINKING_VALUE',
    systemPrompt: 'HIDDEN_SYSTEM_PROMPT_VALUE',
    hiddenText: 'HIDDEN_TEXT_VALUE',
    apiKey: 'sk-inputkey12345',
    key: 'sk-inputkey67890',
  }
  const userRaw = 'USER_SENTINEL_ALPHA ' + ['sk-topsecret1234567890', 'Bearer tok_ABCDEF1234567890', 'apiKey=SuperSecretValue42', 'password=Hunter2Passw0rd', 'OPENAI_API_KEY=plainPlainSecret99'].join(' | ') + ' ' + '😀'.repeat(420)
  const visibleRaw = 'VISIBLE_SENTINEL_BETA sk-visibleSECRET9999 ' + '界'.repeat(620)
  const rigRaw = {
    modelId: 'deepseek-niang',
    capabilities: { freeClip: true, stage: true, secretKey: 'sk-rigsecret12345' },
    supportedProps: ['bowl', 'glasses'],
    params: { ParamAngleX: 1, ParamMouthOpenY: 1 },
    controls: ['ParamAngleX'],
    raw: 'sk-rawrigsecret',
  }
  const actionRaw = { op: 'nod', source: 'director', via: 'sidecar', priority: 1, at: 123, cooldownUntil: 999, note: 'LAST_ACTION_NOTE_VALUE', raw: 'sk-actionrawsecret' }

  const req = buildSidecarRequest({
    phase: 'speaking', sid: 'SID_SENTINEL_XYZ', turn: 1, step: 1,
    userText: userRaw, visibleText: visibleRaw, rigSummary: rigRaw, lastAction: actionRaw, now: 777,
    ...hidden,
  })

  const serialized = JSON.stringify(req)
  for (const forbidden of [
    'sk-topsecret1234567890', 'tok_ABCDEF1234567890', 'SuperSecretValue42', 'Hunter2Passw0rd', 'plainPlainSecret99',
    'sk-visibleSECRET9999', 'sk-rigsecret12345', 'sk-rawrigsecret', 'sk-actionrawsecret', 'sk-inputkey12345', 'sk-inputkey67890',
    'HIDDEN_REASONING_VALUE', 'HIDDEN_THINKING_VALUE', 'HIDDEN_SYSTEM_PROMPT_VALUE', 'HIDDEN_TEXT_VALUE',
    'SID_SENTINEL_XYZ', 'LAST_ACTION_NOTE_VALUE', 'ParamMouthOpenY', 'sk-',
  ]) {
    assert.ok(!serialized.includes(forbidden), `request leaked ${forbidden}`)
  }
  assert.deepEqual(Object.keys(req).sort(), ['metadata', 'schema', 'system', 'timeoutMs', 'toolChoice', 'toolName', 'user'])
  assert.equal(req.timeoutMs, 400)
  assert.equal(req.metadata.ttlMs, 1500)
  assert.equal(req.metadata.builtAt, 777)

  const payload = JSON.parse(req.user)
  assert.deepEqual(Object.keys(payload).sort(), ['lastAction', 'now', 'phase', 'rig', 'step', 'turn', 'userText', 'visibleText'])
  assert.equal(Array.from(payload.userText).length, 400)
  assert.equal(Array.from(payload.visibleText).length, 600)
  assert.equal(payload.userText.isWellFormed(), true)
  assert.equal(payload.visibleText.isWellFormed(), true)
  assert.ok(payload.userText.startsWith('USER_SENTINEL_ALPHA '))
  assert.ok(payload.visibleText.startsWith('VISIBLE_SENTINEL_BETA '))
  assert.ok(payload.userText.includes('[REDACTED]'))
  assert.ok(!payload.userText.includes('sk-'))
  assert.ok(!payload.visibleText.includes('sk-'))
  assert.deepEqual(payload.rig, {
    modelId: 'deepseek-niang',
    capabilities: { freeClip: true, stage: true, secretKey: '[REDACTED]' },
    supportedProps: ['bowl', 'glasses'],
  })
  assert.equal('params' in payload.rig, false)
  assert.equal('controls' in payload.rig, false)
  assert.equal('raw' in payload.rig, false)
  assert.deepEqual(payload.lastAction, { op: 'nod', source: 'director', via: 'sidecar', priority: 1, at: 123, cooldownUntil: 999 })
  assert.equal('note' in payload.lastAction, false)
  assert.equal('raw' in payload.lastAction, false)

  // 密钥跨越截断边界：先脱敏后截断，不泄出半个 token
  const boundaryReq = buildSidecarRequest({ phase: 'thinking', userText: 'a'.repeat(395) + ' sk-boundarySECRET123456', now: 1 })
  const boundary = JSON.parse(boundaryReq.user).userText
  assert.equal(Array.from(boundary).length, 400)
  assert.ok(!boundary.includes('boundary'))
  assert.ok(!boundary.includes('SECRET'))
  assert.ok(!boundary.includes('sk-'))
  assert.ok(boundary.startsWith('a'.repeat(395) + ' ['))

  // emoji 码点截断：不拆代理对
  const emoji = JSON.parse(buildSidecarRequest({ phase: 'thinking', userText: '😀'.repeat(500), now: 1 }).user).userText
  assert.equal(emoji, '😀'.repeat(400))
  assert.equal(emoji.isWellFormed(), true)

  // 字符串画像/动作同样脱敏截断
  const strReq = buildSidecarRequest({ phase: 'thinking', rigSummary: 'rig sk-rigstringsecret12345 ' + 'x'.repeat(500), lastAction: 'nod Bearer tok_actionsecret12345', now: 1 })
  const strPayload = JSON.parse(strReq.user)
  assert.ok(!JSON.stringify(strReq).includes('sk-rigstringsecret12345'))
  assert.ok(!JSON.stringify(strReq).includes('tok_actionsecret12345'))
  assert.ok(Array.from(strPayload.rig).length <= 400)
  assert.ok(strPayload.lastAction.includes('[REDACTED]'))
})

test('director 隐私：请求排除隐藏输入；配置上限生效；stats/status/action 不含用户文本', async () => {
  const invoke = makeInvoke((request, options, index) => {
    if (index === 0) return { ok: true, plan: validPlan({ quickCue: 'nod', note: 'DIRECTOR_NOTE_SECRET' }), usage: { input_tokens: 7, output_tokens: 3, secret: 'sk-usage-999999' } }
    return { ok: true, raw: 'prose with USER_SENTINEL_ALPHA and sk-prose-leak-0001' }
  })
  const director = createSidecarDirector({ now: () => 4242, config: { mode: 'sidecar', maxUserChars: 12, maxVisibleChars: 10 }, invoke })
  const baseArgs = {
    phase: 'thinking', sid: 'SID_SENTINEL_2', turn: 1, step: 1,
    userText: 'USER_SENTINEL_ALPHA sk-skdirector12345',
    visibleText: 'VISIBLE_SENTINEL_BETA Bearer tok_directorsecret',
    rigSummary: { capabilities: ['freeClip'], params: { ParamAngleX: 1 }, note: 'RIG_NOTE_SECRET' },
    lastAction: { op: 'nod', note: 'LAST_NOTE_SENTINEL', raw: 'sk-actionsecret99999' },
    reasoning: 'HIDDEN_REASONING_2',
    thinking: 'HIDDEN_THINKING_2',
    systemPrompt: 'HIDDEN_SYSTEM_2',
    hiddenText: 'HIDDEN_TEXT_2',
    explicitActionActive: false,
  }
  const r1 = await director.request(baseArgs)
  assert.equal(r1.status, 'ok')
  assert.equal(r1.action.quickCue, 'nod')
  assert.equal(Array.from(JSON.parse(invoke.calls[0].request.user).userText).length, 12)
  assert.equal(JSON.parse(invoke.calls[0].request.user).userText, 'USER_SENTINE')
  assert.equal(Array.from(JSON.parse(invoke.calls[0].request.user).visibleText).length, 10)
  assert.equal(JSON.parse(invoke.calls[0].request.user).visibleText, 'VISIBLE_SE')
  assert.deepEqual(JSON.parse(invoke.calls[0].request.user).rig, { capabilities: ['freeClip'] })
  assert.deepEqual(JSON.parse(invoke.calls[0].request.user).lastAction, { op: 'nod' })
  assert.deepEqual(r1.meta.usage, { input_tokens: 7, output_tokens: 3 })

  const r2 = await director.request({ ...baseArgs, step: 2, userText: 'USER_SENTINEL_ALPHA second' })
  assert.equal(r2.status, 'fallback')
  assert.equal(r2.errorCode, 'INVALID_JSON')
  assert.equal(r2.attempts, 2)

  const forbiddenValues = [
    'USER_SENTINEL_ALPHA', 'VISIBLE_SENTINEL_BETA', 'sk-skdirector12345', 'tok_directorsecret',
    'HIDDEN_REASONING_2', 'HIDDEN_THINKING_2', 'HIDDEN_SYSTEM_2', 'HIDDEN_TEXT_2',
    'LAST_NOTE_SENTINEL', 'RIG_NOTE_SECRET', 'ParamAngleX', 'DIRECTOR_NOTE_SECRET', 'sk-prose-leak-0001', 'sk-usage-999999',
  ]
  for (const call of invoke.calls) {
    const json = JSON.stringify(call.request)
    for (const value of forbiddenValues) assert.ok(!json.includes(value), `request leaked ${value}`)
    const payload = JSON.parse(call.request.user)
    for (const key of ['reasoning', 'thinking', 'systemPrompt', 'hiddenText', 'apiKey', 'key', 'sid']) {
      assert.equal(key in payload, false, `payload has ${key}`)
    }
    assert.ok(!('sid' in call.request))
    assert.ok(!('reasoning' in call.request))
  }
  for (const value of forbiddenValues) {
    assert.ok(!JSON.stringify(r1.action).includes(value))
    assert.ok(!JSON.stringify(director.stats()).includes(value), `stats leaked ${value}`)
    assert.ok(!JSON.stringify(director.status('SID_SENTINEL_2')).includes(value), `status leaked ${value}`)
  }
  const stats = director.stats()
  assert.equal(stats.calls, 2)
  assert.equal(stats.attempts, 3)
  assert.equal(stats.ok, 1)
  assert.equal(stats.invalid, 2)
  assert.equal(stats.fallback, 1)
})

test('非法 JSON：散文/围栏/尾随内容均 INVALID_JSON，重试 1 次后回退；严格 JSON 字符串可成功', async () => {
  const badRaws = [
    'Here is the plan: {"phase":"thinking","emotion":"calm","quickCue":"nod"}',
    '```json\n{"phase":"thinking","emotion":"calm","quickCue":"nod"}\n```',
    '{"phase":"thinking","emotion":"calm","quickCue":"nod"} trailing',
    '{not json at all',
    '',
  ]
  for (const raw of badRaws) {
    const invoke = makeInvoke(() => ({ ok: true, raw }))
    const director = createSidecarDirector({ config: { mode: 'sidecar' }, invoke })
    const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
    assert.equal(res.status, 'fallback', `raw should be rejected: ${raw}`)
    assert.equal(res.errorCode, 'INVALID_JSON')
    assert.equal(res.attempts, 2)
    assert.equal(res.action, undefined)
    assert.equal(invoke.calls.length, 2)
    const stats = director.stats()
    assert.equal(stats.calls, 1)
    assert.equal(stats.attempts, 2)
    assert.equal(stats.invalid, 2)
    assert.equal(stats.fallback, 1)
    assert.equal(stats.lastErrorCode, 'INVALID_JSON')
    assert.equal(stats.breakerOpen, 0)
    assert.equal(director.status('s').consecutiveFailures, 1)
  }

  // invoke 自己报 INVALID_JSON 也按非法重试一次
  const invokeAdapter = makeInvoke(() => ({ ok: false, code: 'INVALID_JSON' }))
  const dAdapter = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeAdapter })
  const rAdapter = await dAdapter.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rAdapter.status, 'fallback')
  assert.equal(rAdapter.errorCode, 'INVALID_JSON')
  assert.equal(rAdapter.attempts, 2)
  assert.equal(invokeAdapter.calls.length, 2)

  // 严格 JSON 字符串（raw 或 plan 字符串）可以成功
  const strictJson = JSON.stringify(validPlan({ quickCue: 'nod', note: 'strict ok' }))
  for (const result of [{ ok: true, raw: strictJson }, { ok: true, plan: strictJson }]) {
    const invokeOk = makeInvoke(() => result)
    const dOk = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeOk })
    const rOk = await dOk.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(rOk.status, 'ok')
    assert.equal(rOk.attempts, 1)
    assert.equal(rOk.action.quickCue, 'nod')
    assert.equal(invokeOk.calls.length, 1)
  }
})

test('默认严格形状校验：非法 quickCue / 多余字段 / 超长 emotion / 超长 note 均重试后回退；合法 quickCue 成功', async () => {
  const badPlans = [
    { phase: 'thinking', emotion: 'calm', quickCue: 'dance', note: 'x' },
    { ...validPlan(), reasoning: 'hidden reasoning should be rejected as unknown key' },
    { phase: 'thinking', emotion: 'a'.repeat(25), quickCue: 'nod', note: 'x' },
    { phase: 'thinking', emotion: 'calm', quickCue: 'nod', note: 'n'.repeat(121) },
    { phase: 'sleeping', emotion: 'calm', quickCue: 'nod', note: 'x' },
    { emotion: 'calm', quickCue: 'nod', note: 'x' },
    { phase: 'thinking', emotion: '   ', quickCue: 'nod', note: 'x' },
    { phase: 'thinking', emotion: 'calm', quickCue: 'nod', note: 123 },
    null,
    [],
  ]
  for (const plan of badPlans) {
    const invoke = makeInvoke(() => ({ ok: true, plan }))
    const director = createSidecarDirector({ config: { mode: 'sidecar' }, invoke })
    const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
    assert.equal(res.status, 'fallback', `plan should be rejected: ${JSON.stringify(plan)}`)
    assert.equal(res.errorCode, 'INVALID_PLAN')
    assert.equal(res.attempts, 2)
    assert.equal(res.action, undefined)
    assert.equal(invoke.calls.length, 2)
    assert.equal(director.stats().invalid, 2)
    assert.equal(director.stats().fallback, 1)
  }

  // 边界值合法：emotion 24 码点、note 120 码点、无 quickCue/clip 的纯 emotion 也可
  const good = { phase: 'speaking', emotion: '😀'.repeat(24), quickCue: 'smile', note: '好'.repeat(120) }
  const invokeGood = makeInvoke(() => ({ ok: true, plan: good }))
  const dGood = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeGood })
  const rGood = await dGood.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rGood.status, 'ok')
  assert.equal(rGood.action.phase, 'speaking')
  assert.equal(rGood.action.quickCue, 'smile')
  assert.equal(rGood.action.emotion, '😀'.repeat(24))
  assert.equal(rGood.attempts, 1)

  // 没有 validatePlan 时 clip 失败关闭：不得放行未校验的 clip
  const invokeClip = makeInvoke(() => ({ ok: true, plan: planWithClip() }))
  const buildSpy = makeInvoke(() => ({ ok: true, clip: { id: 'should-not-build' } }))
  const dClip = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeClip, buildClip: buildSpy })
  const rClip = await dClip.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rClip.status, 'fallback')
  assert.equal(rClip.errorCode, 'VALIDATOR_REQUIRED')
  assert.equal(rClip.attempts, 2)
  assert.equal(rClip.action, undefined)
  assert.equal(invokeClip.calls.length, 2)
  assert.equal(buildSpy.calls.length, 0)
  assert.equal(dClip.status('s').consecutiveFailures, 1)
})

test('注入的 validatePlan 失败：不合法重试 1 次后回退，保留 validator 错误码、不回显 reason', async () => {
  const validateCalls = []
  const buildCalls = []
  const validatePlan = (plan, ctx) => {
    validateCalls.push({ plan, ctx })
    return { ok: false, code: 'UNKNOWN_CONTROL', reason: 'USER_SENTINEL_REASON_TEXT should not be echoed' }
  }
  const buildClip = (...args) => { buildCalls.push(args); return { ok: true, clip: { stub: true } } }
  const invoke = makeInvoke(() => ({ ok: true, plan: planWithClip() }))
  const director = createSidecarDirector({ now: () => 100, config: { mode: 'sidecar' }, invoke, validatePlan, buildClip })
  const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
  assert.equal(res.status, 'fallback')
  assert.equal(res.errorCode, 'UNKNOWN_CONTROL')
  assert.equal(res.attempts, 2)
  assert.equal(res.action, undefined)
  assert.ok(!JSON.stringify(res).includes('USER_SENTINEL_REASON_TEXT'))
  assert.equal(invoke.calls.length, 2)
  assert.equal(validateCalls.length, 2)
  assert.equal(buildCalls.length, 0)
  assert.deepEqual(validateCalls[0].ctx, { phase: 'thinking', turn: 1, step: 1 })
  assert.equal(validateCalls[0].plan.phase, 'thinking')
  const stats = director.stats()
  assert.equal(stats.calls, 1)
  assert.equal(stats.attempts, 2)
  assert.equal(stats.invalid, 2)
  assert.equal(stats.fallback, 1)
  assert.equal(stats.ok, 0)
  assert.equal(stats.lastErrorCode, 'UNKNOWN_CONTROL')
  const status = director.status('s')
  assert.equal(status.consecutiveFailures, 1)
  assert.equal(status.lastErrorCode, 'UNKNOWN_CONTROL')
  assert.equal(status.inFlight, false)
})

test('validatePlan 先拒绝后通过：重试一次成功；validatePlan/buildClip 编译集成返回 clip', async () => {
  const plan = planWithClip()
  const compiledClip = { schemaVersion: 1, name: 'compiled-tilt', durationMs: 600, compiled: true, tracks: [{ control: 'ParamAngleZ' }] }
  let validateCount = 0
  const validateCalls = []
  const buildCalls = []
  const validatePlan = (p, ctx) => {
    validateCalls.push({ plan: p, ctx })
    validateCount++
    if (validateCount === 1) return { ok: false, code: 'TOO_FLAT', reason: 'retry with more amplitude' }
    return { ok: true }
  }
  const buildClip = (p, ctx) => {
    buildCalls.push({ plan: p, ctx })
    return { ok: true, clip: compiledClip }
  }
  const invoke = makeInvoke(() => ({ ok: true, plan }))
  const director = createSidecarDirector({ now: () => 500, config: { mode: 'sidecar' }, invoke, validatePlan, buildClip })
  const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'tilt your head' })
  assert.equal(res.status, 'ok')
  assert.equal(res.attempts, 2)
  assert.equal(res.action.clip, compiledClip)
  assert.equal(res.action.quickCue, undefined)
  assert.deepEqual(res.action, {
    source: 'director',
    priority: 1,
    ttlMs: 1500,
    via: 'sidecar',
    phase: 'thinking',
    emotion: 'focused',
    clip: compiledClip,
    turn: 1,
    step: 1,
  })
  assert.deepEqual(Object.keys(res.action).sort(), ['clip', 'emotion', 'phase', 'priority', 'source', 'step', 'ttlMs', 'turn', 'via'])
  assert.equal(invoke.calls.length, 2)
  assert.equal(validateCalls.length, 2)
  assert.equal(buildCalls.length, 1)
  assert.equal(buildCalls[0].plan, plan)
  assert.deepEqual(buildCalls[0].ctx, { phase: 'thinking', turn: 1, step: 1 })
  const stats = director.stats()
  assert.equal(stats.calls, 1)
  assert.equal(stats.attempts, 2)
  assert.equal(stats.invalid, 1)
  assert.equal(stats.ok, 1)
  assert.equal(stats.fallback, 0)
  assert.equal(stats.lastErrorCode, null)
  const status = director.status('s')
  assert.equal(status.consecutiveFailures, 0)
  assert.equal(status.lastErrorCode, null)
  assert.equal(status.inFlight, false)
})

test('validatePlan 直接返回 clip / action：跳过 buildClip 且保留 action 附加字段、元数据强制覆盖', async () => {
  // 直接返回 clip
  const precompiled = { id: 'precompiled-clip' }
  const buildSpy = makeInvoke(() => ({ ok: true, clip: { id: 'unused' } }))
  const invoke1 = makeInvoke(() => ({ ok: true, plan: planWithClip() }))
  const d1 = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invoke1, validatePlan: () => ({ ok: true, clip: precompiled }), buildClip: buildSpy })
  const r1 = await d1.request({ phase: 'thinking', sid: 's1', turn: 4, step: 5 })
  assert.equal(r1.status, 'ok')
  assert.equal(r1.action.clip, precompiled)
  assert.equal(buildSpy.calls.length, 0)
  assert.equal(r1.action.turn, 4)
  assert.equal(r1.action.step, 5)

  // 返回 action：附加字段保留，核心元数据被本模块强制覆盖
  const actionClip = { id: 'action-clip' }
  const validateAction = () => ({ ok: true, action: { clip: actionClip, kind: 'compiled-motion', source: 'llm', priority: 3, via: 'fake', turn: 999, step: 999, ttlMs: 1 } })
  const invoke2 = makeInvoke(() => ({ ok: true, plan: planWithClip({ quickCue: undefined, note: 'via action' }) }))
  const d2 = createSidecarDirector({ now: () => 700, config: { mode: 'sidecar' }, invoke: invoke2, validatePlan: validateAction })
  const r2 = await d2.request({ phase: 'thinking', sid: 's2', turn: 7, step: 8 })
  assert.equal(r2.status, 'ok')
  assert.equal(r2.action.clip, actionClip)
  assert.equal(r2.action.kind, 'compiled-motion')
  assert.equal(r2.action.source, 'director')
  assert.equal(r2.action.priority, 1)
  assert.equal(r2.action.via, 'sidecar')
  assert.equal(r2.action.ttlMs, 1500)
  assert.equal(r2.action.turn, 7)
  assert.equal(r2.action.step, 8)
  assert.equal(r2.action.phase, 'thinking')
  assert.equal(r2.action.emotion, 'focused')
})

test('buildClip 失败 / 抛出：校验编译不通过按不合法重试一次后回退，无假成功', async () => {
  for (const variant of [
    { build: () => ({ ok: false, code: 'TOO_FLAT', reason: 'flat curve' }), expected: 'TOO_FLAT' },
    { build: () => { throw new Error('compile crashed') }, expected: 'BUILD_FAILED' },
  ]) {
    let validateCalls = 0
    const invoke = makeInvoke(() => ({ ok: true, plan: planWithClip() }))
    let buildCalls = 0
    const buildClip = (...args) => { buildCalls++; return variant.build(...args) }
    const director = createSidecarDirector({ config: { mode: 'sidecar' }, invoke, validatePlan: () => { validateCalls++; return { ok: true } }, buildClip })
    const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(res.status, 'fallback')
    assert.equal(res.errorCode, variant.expected)
    assert.equal(res.attempts, 2)
    assert.equal(res.action, undefined)
    assert.equal(invoke.calls.length, 2)
    assert.equal(validateCalls, 2)
    assert.equal(buildCalls, 2)
    assert.equal(director.stats().ok, 0)
    assert.equal(director.stats().fallback, 1)
    assert.equal(director.stats().invalid, 2)
  }
})

test('超时：自身定时器强制 TIMEOUT、中止 signal、回退且不重试；迟到结果被忽略；同步抛出/拒绝/适配器 TIMEOUT', async () => {
  const never = new Promise(() => {})
  const invoke = makeInvoke(() => never)
  const started = Date.now()
  const director = createSidecarDirector({ config: { mode: 'sidecar', thinkingTimeoutMs: 25 }, invoke })
  const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
  const elapsed = Date.now() - started
  assert.equal(res.status, 'fallback')
  assert.equal(res.errorCode, 'TIMEOUT')
  assert.equal(res.attempts, 1)
  assert.equal(res.action, undefined)
  assert.ok(elapsed >= 20, `should have waited for timeout, elapsed=${elapsed}`)
  assert.equal(invoke.calls.length, 1)
  assert.equal(invoke.calls[0].timeoutMs, 25)
  assert.equal(invoke.calls[0].signal.aborted, true)
  let stats = director.stats()
  assert.equal(stats.calls, 1)
  assert.equal(stats.attempts, 1)
  assert.equal(stats.timeouts, 1)
  assert.equal(stats.invalid, 0)
  assert.equal(stats.fallback, 1)
  assert.equal(stats.lastErrorCode, 'TIMEOUT')
  let status = director.status('s')
  assert.equal(status.inFlight, false)
  assert.equal(status.consecutiveFailures, 1)
  assert.equal(status.lastErrorCode, 'TIMEOUT')
  // 超时后没有残余定时器再次计数
  await new Promise((r) => setTimeout(r, 45))
  assert.equal(director.stats().attempts, 1)
  assert.equal(director.stats().timeouts, 1)

  // 超时后迟到 resolve 被忽略
  const d = deferred()
  const invokeLate = makeInvoke(() => d.promise)
  const directorLate = createSidecarDirector({ config: { mode: 'sidecar', thinkingTimeoutMs: 15 }, invoke: invokeLate })
  const pLate = directorLate.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  const rLate = await pLate
  assert.equal(rLate.status, 'fallback')
  assert.equal(rLate.errorCode, 'TIMEOUT')
  assert.equal(invokeLate.calls[0].signal.aborted, true)
  d.resolve({ ok: true, plan: validPlan({ note: 'late after timeout' }) })
  await tick()
  assert.equal(directorLate.stats().ok, 0)
  assert.equal(directorLate.stats().calls, 1)
  assert.equal(directorLate.stats().attempts, 1)
  assert.equal(directorLate.status('s').inFlight, false)
  assert.equal(invokeLate.calls.length, 1)

  // invoke 同步抛出 -> ERROR，不重试
  const invokeThrow = makeInvoke(() => { throw new Error('sync boom') })
  const dThrow = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeThrow })
  const rThrow = await dThrow.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rThrow.status, 'fallback')
  assert.equal(rThrow.errorCode, 'ERROR')
  assert.equal(rThrow.attempts, 1)
  assert.equal(invokeThrow.calls.length, 1)
  assert.equal(dThrow.stats().errors, 1)
  assert.equal(dThrow.stats().fallback, 1)

  // invoke 异步拒绝 -> ERROR，不重试
  const invokeReject = makeInvoke(() => Promise.reject(new Error('async boom')))
  const dReject = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeReject })
  const rReject = await dReject.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rReject.status, 'fallback')
  assert.equal(rReject.errorCode, 'ERROR')
  assert.equal(rReject.attempts, 1)
  assert.equal(invokeReject.calls.length, 1)
  assert.equal(dReject.stats().errors, 1)

  // 适配器报 TIMEOUT -> 不重试，计时器统计
  const invokeAdapterTimeout = makeInvoke(() => ({ ok: false, code: 'TIMEOUT' }))
  const dAdapterTimeout = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeAdapterTimeout })
  const rAdapterTimeout = await dAdapterTimeout.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
  assert.equal(rAdapterTimeout.status, 'fallback')
  assert.equal(rAdapterTimeout.errorCode, 'TIMEOUT')
  assert.equal(rAdapterTimeout.attempts, 1)
  assert.equal(invokeAdapterTimeout.calls.length, 1)
  assert.equal(dAdapterTimeout.stats().timeouts, 1)
  assert.equal(dAdapterTimeout.stats().attempts, 1)

  // 适配器报 ERROR：错误详情不回显、不入库
  const invokeAdapterError = makeInvoke(() => ({ ok: false, code: 'ERROR', detail: 'USER_SENTINEL_PROVIDER_TEXT sk-providerdetail12345' }))
  const dAdapterError = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: invokeAdapterError })
  const rAdapterError = await dAdapterError.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'USER_SENTINEL_USER_TEXT' })
  assert.equal(rAdapterError.status, 'fallback')
  assert.equal(rAdapterError.errorCode, 'ERROR')
  assert.equal(rAdapterError.attempts, 1)
  assert.ok(!JSON.stringify(rAdapterError).includes('USER_SENTINEL_PROVIDER_TEXT'))
  assert.ok(!JSON.stringify(dAdapterError.stats()).includes('USER_SENTINEL_PROVIDER_TEXT'))
  assert.ok(!JSON.stringify(dAdapterError.stats()).includes('USER_SENTINEL_USER_TEXT'))
})

test('熔断：连续 3 次 timeout/invalid（混合）打开 30s 冷却；冷却期不外呼；到期后成功重置', async () => {
  let fakeNow = 100000
  const never = () => new Promise(() => {})
  const invoke = queueInvoke([
    never, // 请求 1：超时
    { ok: true, raw: 'not json at all' }, // 请求 2 第 1 次：INVALID_JSON
    { ok: true, raw: '```json\n{"phase":"thinking","emotion":"calm","quickCue":"nod"}\n```' }, // 请求 2 第 2 次：INVALID_JSON
    never, // 请求 3：超时
    { ok: true, plan: validPlan({ phase: 'thinking', emotion: 'calm', quickCue: 'nod', note: 'after cooldown' }) },
    { ok: true, plan: validPlan({ phase: 'thinking', emotion: 'calm', quickCue: 'smile', note: 'reset confirmed' }) },
  ])
  const director = createSidecarDirector({
    now: () => fakeNow,
    config: { mode: 'sidecar', thinkingTimeoutMs: 15, cooldownMs: 30000, maxCallsPerTurn: 10 },
    invoke,
  })

  const r1 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u1' })
  assert.equal(r1.status, 'fallback')
  assert.equal(r1.errorCode, 'TIMEOUT')
  assert.equal(r1.attempts, 1)
  assert.equal(director.status('s').consecutiveFailures, 1)
  assert.equal(director.status('s').cooldownUntil, 0)

  const r2 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 2, userText: 'u2' })
  assert.equal(r2.status, 'fallback')
  assert.equal(r2.errorCode, 'INVALID_JSON')
  assert.equal(r2.attempts, 2)
  assert.equal(director.status('s').consecutiveFailures, 2)
  assert.equal(director.status('s').cooldownUntil, 0)

  const r3 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 3, userText: 'u3' })
  assert.equal(r3.status, 'fallback')
  assert.equal(r3.errorCode, 'TIMEOUT')
  assert.equal(r3.meta.cooldownUntil, fakeNow + 30000)
  assert.equal(invoke.calls.length, 4)
  let stats = director.stats()
  assert.equal(stats.calls, 3)
  assert.equal(stats.attempts, 4)
  assert.equal(stats.timeouts, 2)
  assert.equal(stats.invalid, 2)
  assert.equal(stats.fallback, 3)
  assert.equal(stats.breakerOpen, 1)
  assert.equal(stats.ok, 0)
  assert.equal(stats.lastErrorCode, 'TIMEOUT')
  let status = director.status('s')
  assert.equal(status.cooldownUntil, fakeNow + 30000)
  assert.equal(status.consecutiveFailures, 3)
  assert.equal(status.callsThisTurn, 3)
  assert.equal(status.inFlight, false)
  assert.equal(status.lastErrorCode, 'TIMEOUT')

  // 冷却期内：不调用 invoke，不消耗预算
  const r4 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 4, userText: 'u4' })
  assert.equal(r4.status, 'cooldown')
  assert.equal(r4.errorCode, 'COOLDOWN')
  assert.equal(r4.meta.cooldownUntil, fakeNow + 30000)
  assert.equal(r4.meta.retryAfterMs, 30000)
  assert.equal(r4.action, undefined)
  assert.equal(invoke.calls.length, 4)
  assert.equal(director.stats().cooldown, 1)
  assert.equal(director.stats().calls, 3)
  assert.equal(director.status('s').callsThisTurn, 3)

  fakeNow += 29999
  const r5 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 5, userText: 'u5' })
  assert.equal(r5.status, 'cooldown')
  assert.equal(r5.errorCode, 'COOLDOWN')
  assert.equal(r5.meta.retryAfterMs, 1)
  assert.equal(invoke.calls.length, 4)
  assert.equal(director.stats().cooldown, 2)

  // 推进满 30s：冷却解除，成功重置连续失败
  fakeNow += 1
  assert.equal(director.status('s').cooldownUntil, 0)
  assert.equal(director.status('s').consecutiveFailures, 0)
  const r6 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 6, userText: 'u6' })
  assert.equal(r6.status, 'ok')
  assert.equal(r6.action.quickCue, 'nod')
  assert.equal(invoke.calls.length, 5)
  status = director.status('s')
  assert.equal(status.cooldownUntil, 0)
  assert.equal(status.consecutiveFailures, 0)
  assert.equal(status.lastErrorCode, null)
  assert.equal(status.callsThisTurn, 4)
  assert.equal(status.inFlight, false)
  stats = director.stats()
  assert.equal(stats.ok, 1)
  assert.equal(stats.breakerOpen, 1)
  assert.equal(stats.fallback, 3)
  assert.equal(stats.calls, 4)

  const r7 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 7, userText: 'u7' })
  assert.equal(r7.status, 'ok')
  assert.equal(r7.action.quickCue, 'smile')
  assert.equal(invoke.calls.length, 6)
  assert.equal(director.status('s').consecutiveFailures, 0)
  assert.equal(director.stats().ok, 2)
})

test('UNSUPPORTED_STRUCTURED：回退且不重试、不解析散文；可配置是否计入熔断；supportsStructured=false 不外呼', async () => {
  // 适配器明确不支持结构化输出：回退一次，不重试
  for (const detail of ['', 'USER_SENTINEL_PROVIDER_TEXT']) {
    const invoke = makeInvoke(() => ({ ok: false, code: 'UNSUPPORTED_STRUCTURED', detail }))
    const director = createSidecarDirector({ now: () => 5000, config: { mode: 'sidecar' }, invoke })
    const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'USER_SENTINEL_USER_TEXT' })
    assert.equal(res.status, 'fallback')
    assert.equal(res.errorCode, 'UNSUPPORTED_STRUCTURED')
    assert.equal(res.attempts, 1)
    assert.equal(res.action, undefined)
    assert.equal(invoke.calls.length, 1)
    const stats = director.stats()
    assert.equal(stats.calls, 1)
    assert.equal(stats.attempts, 1)
    assert.equal(stats.unsupported, 1)
    assert.equal(stats.fallback, 1)
    assert.equal(stats.ok, 0)
    assert.equal(stats.lastErrorCode, 'UNSUPPORTED_STRUCTURED')
    assert.equal(director.status('s').consecutiveFailures, 1)
    assert.ok(!JSON.stringify(res).includes('USER_SENTINEL_PROVIDER_TEXT'))
    assert.ok(!JSON.stringify(director.stats()).includes('USER_SENTINEL_USER_TEXT'))
  }

  // 默认计入失败：3 次后熔断 30s；第 4 次冷却不外呼
  {
    const invoke = makeInvoke(() => ({ ok: false, code: 'UNSUPPORTED_STRUCTURED' }))
    const director = createSidecarDirector({ now: () => 5000, config: { mode: 'sidecar' }, invoke })
    for (let i = 1; i <= 3; i++) {
      const r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: i })
      assert.equal(r.status, 'fallback')
      assert.equal(r.errorCode, 'UNSUPPORTED_STRUCTURED')
    }
    assert.equal(invoke.calls.length, 3)
    const status = director.status('s')
    assert.equal(status.consecutiveFailures, 3)
    assert.equal(status.cooldownUntil, 5000 + 30000)
    assert.equal(director.stats().breakerOpen, 1)
    const r4 = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 4 })
    assert.equal(r4.status, 'cooldown')
    assert.equal(r4.errorCode, 'COOLDOWN')
    assert.equal(invoke.calls.length, 3)
    assert.equal(director.stats().unsupported, 3)
  }

  // unsupportedCountsAsFailure:false -> 回退但不累计失败、不熔断
  {
    const invoke = makeInvoke(() => ({ ok: false, code: 'UNSUPPORTED_STRUCTURED' }))
    const director = createSidecarDirector({ now: () => 5000, config: { mode: 'sidecar', unsupportedCountsAsFailure: false, maxCallsPerTurn: 10 }, invoke })
    for (let i = 1; i <= 4; i++) {
      const r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: i })
      assert.equal(r.status, 'fallback')
      assert.equal(r.errorCode, 'UNSUPPORTED_STRUCTURED')
      assert.equal(director.status('s').consecutiveFailures, 0)
      assert.equal(director.status('s').cooldownUntil, 0)
    }
    assert.equal(invoke.calls.length, 4)
    const stats = director.stats()
    assert.equal(stats.unsupported, 4)
    assert.equal(stats.fallback, 4)
    assert.equal(stats.breakerOpen, 0)
    assert.equal(stats.ok, 0)
  }

  // config.supportsStructured=false：不外呼、不解析散文，直接回退；预算不消耗
  {
    const invoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))
    const director = createSidecarDirector({ now: () => 5000, config: { mode: 'sidecar', supportsStructured: false }, invoke })
    const res = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(res.status, 'fallback')
    assert.equal(res.errorCode, 'UNSUPPORTED_STRUCTURED')
    assert.equal(res.attempts, 0)
    assert.equal(invoke.calls.length, 0)
    assert.equal(director.stats().calls, 0)
    assert.equal(director.stats().unsupported, 1)
    assert.equal(director.status('s').consecutiveFailures, 1)
    assert.equal(director.status('s').callsThisTurn, 0)
  }
})

test('预算：每轮最多 4 次（按 sid/turn），第 5 次 skipped BUDGET；换 turn 重置', async () => {
  const invoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))
  const director = createSidecarDirector({ now: () => 2000, config: { mode: 'sidecar' }, invoke })
  for (let i = 1; i <= 4; i++) {
    const r = await director.request({ phase: 'thinking', sid: 'S', turn: 1, step: i, userText: 'u' })
    assert.equal(r.status, 'ok')
    assert.equal(r.action.turn, 1)
    assert.equal(r.action.step, i)
  }
  assert.equal(invoke.calls.length, 4)
  assert.equal(director.status('S').callsThisTurn, 4)

  const r5 = await director.request({ phase: 'thinking', sid: 'S', turn: 1, step: 5, userText: 'u' })
  assert.equal(r5.status, 'skipped')
  assert.equal(r5.errorCode, 'BUDGET')
  assert.equal(r5.action, undefined)
  assert.deepEqual(r5.meta, { callsThisTurn: 4, maxCallsPerTurn: 4 })
  assert.equal(invoke.calls.length, 4)
  let stats = director.stats()
  assert.equal(stats.skipped, 1)
  assert.equal(stats.calls, 4)
  assert.equal(stats.ok, 4)
  const status = director.status('S')
  assert.equal(status.callsThisTurn, 4)
  assert.equal(status.inFlight, false)

  // 新 turn 重置预算
  const r6 = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 1, userText: 'u' })
  assert.equal(r6.status, 'ok')
  assert.equal(r6.action.turn, 2)
  assert.equal(invoke.calls.length, 5)
  assert.equal(director.status('S').callsThisTurn, 1)
  for (let i = 2; i <= 4; i++) {
    const r = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: i, userText: 'u' })
    assert.equal(r.status, 'ok')
  }
  assert.equal(director.status('S').callsThisTurn, 4)
  assert.equal(invoke.calls.length, 8)
  const r11 = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 5, userText: 'u' })
  assert.equal(r11.status, 'skipped')
  assert.equal(r11.errorCode, 'BUDGET')
  assert.equal(invoke.calls.length, 8)
  stats = director.stats()
  assert.equal(stats.skipped, 2)
  assert.equal(stats.calls, 8)
  assert.equal(stats.ok, 8)
  // 其它会话不受影响
  const rOther = await director.request({ phase: 'thinking', sid: 'OTHER', turn: 1, step: 1, userText: 'u' })
  assert.equal(rOther.status, 'ok')
  assert.equal(invoke.calls.length, 9)
})

test('单飞：同 sid 同相位/同 turn/同 step 第二个请求 busy；不同 sid 并行；完成后可再次请求', async () => {
  const d1 = deferred()
  const d2 = deferred()
  const d3 = deferred()
  const queue = [d1.promise, d2.promise, d3.promise]
  const invoke = makeInvoke((request, options, index) => queue[index])
  const director = createSidecarDirector({ now: () => 5000, config: { mode: 'sidecar' }, invoke })

  const p1 = director.request({ phase: 'thinking', sid: 'A', turn: 1, step: 1, userText: 'first' })
  assert.equal(invoke.calls.length, 1)
  assert.equal(director.status('A').inFlight, true)
  assert.equal(director.status('A').callsThisTurn, 1)
  assert.equal(director.status('B').inFlight, false)

  const r2 = await director.request({ phase: 'thinking', sid: 'A', turn: 1, step: 1, userText: 'second' })
  assert.equal(r2.status, 'busy')
  assert.equal(r2.errorCode, 'BUSY')
  assert.equal(r2.action, undefined)
  assert.equal(invoke.calls.length, 1)
  assert.equal(director.status('A').inFlight, true)
  assert.equal(director.status('A').callsThisTurn, 1)
  assert.equal(director.stats().busy, 1)

  const pB = director.request({ phase: 'thinking', sid: 'B', turn: 1, step: 1, userText: 'other session' })
  assert.equal(invoke.calls.length, 2)
  assert.equal(director.status('B').inFlight, true)
  let bSettled = false
  pB.then(() => { bSettled = true })
  await tick()
  assert.equal(bSettled, false)

  d1.resolve({ ok: true, plan: validPlan({ note: 'a' }) })
  const r1 = await p1
  assert.equal(r1.status, 'ok')
  assert.equal(r1.action.quickCue, 'think')
  assert.equal(r1.action.turn, 1)
  assert.equal(r1.action.step, 1)
  assert.equal(director.status('A').inFlight, false)
  assert.equal(director.status('A').callsThisTurn, 1)
  await tick()
  assert.equal(bSettled, false)

  d2.resolve({ ok: true, plan: validPlan({ emotion: 'warm', quickCue: 'nod', note: 'b' }) })
  const rB = await pB
  assert.equal(rB.status, 'ok')
  assert.equal(rB.action.quickCue, 'nod')
  assert.equal(rB.action.emotion, 'warm')
  assert.equal(bSettled, true)
  assert.equal(director.status('A').inFlight, false)
  assert.equal(director.status('B').inFlight, false)

  // 完成后同一 sid/phase/turn/step 可再次请求
  const p1b = director.request({ phase: 'thinking', sid: 'A', turn: 1, step: 1, userText: 'again' })
  assert.equal(invoke.calls.length, 3)
  assert.equal(director.status('A').inFlight, true)
  d3.resolve({ ok: true, plan: validPlan({ quickCue: 'wave', note: 'again' }) })
  const r1b = await p1b
  assert.equal(r1b.status, 'ok')
  assert.equal(r1b.action.quickCue, 'wave')
  const stats = director.stats()
  assert.equal(stats.calls, 3)
  assert.equal(stats.ok, 3)
  assert.equal(stats.busy, 1)
  assert.equal(stats.cancelled, 0)
})

test('新相位取消旧请求：旧 signal 中止、旧 promise 立即 fallback CANCELLED、迟到旧结果被丢弃不入统计', async () => {
  const dOld = deferred()
  const dNew = deferred()
  const invoke = makeInvoke((request, options, index) => (index === 0 ? dOld.promise : dNew.promise))
  const director = createSidecarDirector({ now: () => 1000, config: { mode: 'sidecar' }, invoke })

  const pOld = director.request({ phase: 'thinking', sid: 'S', turn: 1, step: 1, userText: 'old' })
  const oldSignal = invoke.calls[0].signal
  assert.equal(oldSignal.aborted, false)
  assert.equal(director.status('S').inFlight, true)

  const pNew = director.request({ phase: 'speaking', sid: 'S', turn: 1, step: 2, visibleText: 'hello there' })
  assert.equal(oldSignal.aborted, true)
  assert.equal(invoke.calls.length, 2)
  assert.equal(invoke.calls[1].timeoutMs, 400)
  assert.equal(invoke.calls[1].request.timeoutMs, 400)

  const rOld = await pOld
  assert.equal(rOld.status, 'fallback')
  assert.equal(rOld.errorCode, 'CANCELLED')
  assert.equal(rOld.meta.superseded, true)
  assert.equal(rOld.action, undefined)
  assert.equal(director.status('S').inFlight, true)
  assert.equal(director.stats().cancelled, 1)
  assert.equal(director.stats().fallback, 1)

  let newSettled = false
  pNew.then(() => { newSettled = true })
  // 旧请求迟到 resolve：不得覆盖新请求、不得产生动作或成功统计
  dOld.resolve({ ok: true, plan: validPlan({ quickCue: 'nod', note: 'late old result' }) })
  await tick()
  assert.equal(newSettled, false)
  assert.equal(director.stats().ok, 0)
  assert.equal(director.stats().cancelled, 1)
  assert.equal(director.status('S').inFlight, true)
  assert.equal(director.stats().attempts, 2)

  dNew.resolve({ ok: true, plan: { phase: 'speaking', emotion: 'warm', quickCue: 'smile', note: 'new' } })
  const rNew = await pNew
  assert.equal(rNew.status, 'ok')
  assert.equal(rNew.action.phase, 'speaking')
  assert.equal(rNew.action.quickCue, 'smile')
  assert.equal(rNew.action.turn, 1)
  assert.equal(rNew.action.step, 2)
  assert.equal(rNew.action.emotion, 'warm')
  await tick()
  const stats = director.stats()
  assert.equal(stats.calls, 2)
  assert.equal(stats.attempts, 2)
  assert.equal(stats.ok, 1)
  assert.equal(stats.cancelled, 1)
  assert.equal(stats.fallback, 1)
  assert.equal(stats.lastErrorCode, null)
  assert.equal(director.status('S').inFlight, false)
  assert.equal(director.status('S').callsThisTurn, 2)
})

test('新 turn 取消旧请求；cancel/cancelAll 中止在途并立即 fallback CANCELLED；迟到结果忽略', async () => {
  {
    const dOld = deferred()
    const dNew = deferred()
    const invoke = makeInvoke((request, options, index) => (index === 0 ? dOld.promise : dNew.promise))
    const director = createSidecarDirector({ now: () => 1000, config: { mode: 'sidecar' }, invoke })
    const pOld = director.request({ phase: 'thinking', sid: 'T', turn: 1, step: 1 })
    const pNew = director.request({ phase: 'thinking', sid: 'T', turn: 2, step: 1 })
    assert.equal(invoke.calls[0].signal.aborted, true)
    assert.equal(invoke.calls[1].signal.aborted, false)
    const rOld = await pOld
    assert.equal(rOld.status, 'fallback')
    assert.equal(rOld.errorCode, 'CANCELLED')
    assert.equal(rOld.meta.superseded, true)
    dOld.resolve({ ok: true, plan: validPlan({ note: 'old turn late' }) })
    await tick()
    assert.equal(director.stats().ok, 0)
    dNew.resolve({ ok: true, plan: validPlan({ note: 'new turn' }) })
    const rNew = await pNew
    assert.equal(rNew.status, 'ok')
    assert.equal(rNew.action.turn, 2)
    assert.equal(rNew.action.step, 1)
    await tick()
    assert.equal(director.stats().ok, 1)
    assert.equal(director.stats().cancelled, 1)
    assert.equal(director.status('T').callsThisTurn, 1)
    assert.equal(director.status('T').inFlight, false)
  }

  {
    const dA = deferred()
    const dB = deferred()
    const dA2 = deferred()
    const queue = [dA.promise, dA2.promise, dB.promise]
    const invoke = makeInvoke((request, options, index) => queue[index])
    const director = createSidecarDirector({ now: () => 1000, config: { mode: 'sidecar' }, invoke })
    const pA = director.request({ phase: 'thinking', sid: 'A', turn: 1, step: 1 })
    assert.equal(director.cancel('A', 'user switched away'), true)
    const rA = await pA
    assert.equal(rA.status, 'fallback')
    assert.equal(rA.errorCode, 'CANCELLED')
    assert.equal(rA.meta.superseded, false)
    assert.equal(invoke.calls[0].signal.aborted, true)
    assert.equal(director.status('A').inFlight, false)
    assert.equal(director.cancel('A'), false)
    assert.equal(director.cancel('missing-sid'), false)
    assert.equal(director.stats().cancelled, 1)
    assert.equal(director.stats().fallback, 1)

    const pA2 = director.request({ phase: 'thinking', sid: 'A', turn: 1, step: 2 })
    const pB = director.request({ phase: 'thinking', sid: 'B', turn: 1, step: 1 })
    assert.equal(invoke.calls.length, 3)
    assert.equal(director.status('A').inFlight, true)
    assert.equal(director.status('B').inFlight, true)
    assert.equal(director.cancelAll('shutdown'), 2)
    const [rA2, rB] = await Promise.all([pA2, pB])
    for (const r of [rA2, rB]) {
      assert.equal(r.status, 'fallback')
      assert.equal(r.errorCode, 'CANCELLED')
      assert.equal(r.action, undefined)
    }
    assert.equal(invoke.calls[1].signal.aborted, true)
    assert.equal(invoke.calls[2].signal.aborted, true)
    assert.equal(director.status('A').inFlight, false)
    assert.equal(director.status('B').inFlight, false)
    assert.equal(director.stats().cancelled, 3)
    assert.equal(director.stats().ok, 0)
    // 迟到 resolve 不影响统计
    dA.resolve({ ok: true, plan: validPlan() })
    dA2.resolve({ ok: true, plan: validPlan() })
    dB.resolve({ ok: true, plan: validPlan() })
    await tick()
    assert.equal(director.stats().ok, 0)
    assert.equal(director.stats().cancelled, 3)
    assert.equal(director.cancelAll(), 0)
  }
})

test('过期：TTL 到期后的结果 fallback STALE（不计熔断失败）；旧 turn/旧 step 请求直接 STALE 不外呼', async () => {
  // TTL：请求发出后 now 推进超过 ttlMs，即使 invoke 在超时前 resolve 也丢弃
  {
    let fakeNow = 1000
    const d = deferred()
    const invoke = makeInvoke(() => d.promise)
    const director = createSidecarDirector({ now: () => fakeNow, config: { mode: 'sidecar', ttlMs: 1500, thinkingTimeoutMs: 5000 }, invoke })
    const p = director.request({ phase: 'thinking', sid: 'S', turn: 1, step: 1, userText: 'u' })
    fakeNow = 2501 // elapsed 1501 > 1500
    d.resolve({ ok: true, plan: validPlan({ note: 'too late' }) })
    const r = await p
    assert.equal(r.status, 'fallback')
    assert.equal(r.errorCode, 'STALE')
    assert.equal(r.attempts, 1)
    assert.equal(r.action, undefined)
    assert.equal(r.meta.stale, true)
    const stats = director.stats()
    assert.equal(stats.calls, 1)
    assert.equal(stats.attempts, 1)
    assert.equal(stats.ok, 0)
    assert.equal(stats.stale, 1)
    assert.equal(stats.fallback, 1)
    assert.equal(stats.lastErrorCode, null)
    const status = director.status('S')
    assert.equal(status.inFlight, false)
    assert.equal(status.consecutiveFailures, 0)
    assert.equal(status.lastErrorCode, null)
    assert.equal(invoke.calls[0].signal.aborted, false) // invoke 已正常返回，仅结果过期
  }

  // 旧 turn / 同 turn 旧 step：直接 STALE，不外呼、不消耗预算
  {
    const invoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))
    const director = createSidecarDirector({ now: () => 100, config: { mode: 'sidecar' }, invoke })
    const r1 = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 2, userText: 'u' })
    assert.equal(r1.status, 'ok')
    assert.equal(r1.action.turn, 2)
    assert.equal(r1.action.step, 2)
    assert.equal(invoke.calls.length, 1)
    const rOldTurn = await director.request({ phase: 'thinking', sid: 'S', turn: 1, step: 1, userText: 'u' })
    assert.equal(rOldTurn.status, 'fallback')
    assert.equal(rOldTurn.errorCode, 'STALE')
    assert.equal(rOldTurn.attempts, 0)
    assert.equal(rOldTurn.meta.stale, true)
    const rOldStep = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 1, userText: 'u' })
    assert.equal(rOldStep.status, 'fallback')
    assert.equal(rOldStep.errorCode, 'STALE')
    assert.equal(rOldStep.attempts, 0)
    assert.equal(invoke.calls.length, 1)
    let status = director.status('S')
    assert.equal(status.callsThisTurn, 1) // 旧请求不重置/不消耗预算
    assert.equal(status.consecutiveFailures, 0)
    assert.equal(director.stats().stale, 2)
    assert.equal(director.stats().fallback, 2)
    assert.equal(director.stats().calls, 1)
    // 同 turn 同 step 重试允许；更高 step 允许
    const r2 = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 2, userText: 'u' })
    assert.equal(r2.status, 'ok')
    const r3 = await director.request({ phase: 'thinking', sid: 'S', turn: 2, step: 3, userText: 'u' })
    assert.equal(r3.status, 'ok')
    assert.equal(r3.action.step, 3)
    assert.equal(invoke.calls.length, 3)
    status = director.status('S')
    assert.equal(status.callsThisTurn, 3)
    assert.equal(status.consecutiveFailures, 0)
  }
})

test('显式动作优先：explicitActionActive=true 返回 explicit 且不外呼；会取消同会话在途旁路请求', async () => {
  {
    const invoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))
    const director = createSidecarDirector({ now: () => 3000, config: { mode: 'sidecar' }, invoke })
    const r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u', explicitActionActive: true })
    assert.equal(r.status, 'explicit')
    assert.equal(r.errorCode, 'EXPLICIT')
    assert.equal(r.action, undefined)
    assert.equal(invoke.calls.length, 0)
    assert.equal(director.stats().explicit, 1)
    assert.equal(director.stats().calls, 0)
    assert.equal(director.stats().ok, 0)
    assert.equal(director.status('s').callsThisTurn, 0)
    assert.equal(director.status('s').inFlight, false)
  }
  {
    const d = deferred()
    const invoke = makeInvoke(() => d.promise)
    const director = createSidecarDirector({ now: () => 3000, config: { mode: 'sidecar' }, invoke })
    const p = director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
    assert.equal(director.status('s').inFlight, true)
    const rExp = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u', explicitActionActive: true })
    assert.equal(rExp.status, 'explicit')
    assert.equal(rExp.errorCode, 'EXPLICIT')
    const rP = await p
    assert.equal(rP.status, 'fallback')
    assert.equal(rP.errorCode, 'CANCELLED')
    assert.equal(rP.meta.superseded, true)
    assert.equal(invoke.calls.length, 1)
    assert.equal(invoke.calls[0].signal.aborted, true)
    assert.equal(director.status('s').inFlight, false)
    assert.equal(director.status('s').callsThisTurn, 1)
    assert.equal(director.stats().cancelled, 1)
    assert.equal(director.stats().explicit, 1)
    d.resolve({ ok: true, plan: validPlan({ note: 'late after explicit' }) })
    await tick()
    assert.equal(director.stats().ok, 0)
    assert.equal(director.stats().calls, 1)
  }
})

test('开关与可用性：默认关闭；enabled/mode 组合；无 invoke 为 unavailable；均不外呼', async () => {
  const invoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))

  const defaultDirector = createSidecarDirector({ invoke })
  let r = await defaultDirector.request({ phase: 'thinking', sid: 's', turn: 1, step: 1, userText: 'u' })
  assert.equal(r.status, 'skipped')
  assert.equal(r.errorCode, 'DISABLED')
  assert.equal(r.action, undefined)
  assert.equal(invoke.calls.length, 0)
  assert.equal(defaultDirector.stats().skipped, 1)
  assert.equal(defaultDirector.stats().calls, 0)

  for (const config of [
    { enabled: false },
    { enabled: false, mode: 'sidecar' },
    { mode: 'off' },
    { mode: 'runtime' },
    { mode: 'hybrid' },
    { enabled: true, mode: 'hybrid' },
    { enabled: true, mode: 'runtime' },
  ]) {
    const director = createSidecarDirector({ invoke, config })
    r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(r.status, 'skipped', `config ${JSON.stringify(config)}`)
    assert.equal(r.errorCode, config.mode && config.mode !== 'sidecar' ? 'MODE' : 'DISABLED', `config ${JSON.stringify(config)}`)
    assert.equal(invoke.calls.length, 0)
    assert.equal(director.stats().calls, 0)
  }

  // 没有任何可用 invoke：unavailable
  for (const config of [{ mode: 'sidecar' }, { enabled: true }, { mode: 'sidecar', enabled: true }]) {
    const director = createSidecarDirector({ config })
    r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(r.status, 'unavailable')
    assert.equal(r.errorCode, 'NO_INVOKE')
    assert.equal(r.action, undefined)
    assert.equal(director.stats().unavailable, 1)
    assert.equal(director.stats().calls, 0)
  }

  // enabled:true（无 mode）与 mode:'sidecar'（无 enabled）各自都能启用
  for (const config of [{ enabled: true }, { mode: 'sidecar' }]) {
    const okInvoke = makeInvoke(() => ({ ok: true, plan: validPlan() }))
    const director = createSidecarDirector({ config, invoke: okInvoke })
    r = await director.request({ phase: 'thinking', sid: 's', turn: 1, step: 1 })
    assert.equal(r.status, 'ok', `config ${JSON.stringify(config)}`)
    assert.equal(okInvoke.calls.length, 1)
  }
})

test('request 永不抛出：异常输入/禁用/显式均返回结构结果', async () => {
  const director = createSidecarDirector({ config: { mode: 'sidecar' }, invoke: makeInvoke(() => ({ ok: true, plan: validPlan() })) })
  for (const args of [undefined, null, {}, { phase: 'bogus', sid: { toString() { throw new Error('sid boom') } } }]) {
    const r = await director.request(args)
    assert.ok(r && typeof r.status === 'string')
  }
  // 注入一个 getter 抛错的 args 也不得让 request 拒绝
  const badArgs = { phase: 'thinking', sid: 's', turn: 1, step: 1 }
  Object.defineProperty(badArgs, 'userText', { enumerable: true, get() { throw new Error('getter boom') } })
  const rBad = await director.request(badArgs)
  assert.ok(['fallback', 'ok'].includes(rBad.status))
  assert.equal(typeof director.stats().calls, 'number')
})
