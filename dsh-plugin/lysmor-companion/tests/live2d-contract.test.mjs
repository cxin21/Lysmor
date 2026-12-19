import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MOTION_RULES,
  MOTION_RULE_TEXTS,
  MOTION_RULE_IDS,
  MOTION_CONTRACT_BASE_ID,
  MOTION_CONTRACT_FREE_ID,
  MOTION_CONTRACT_INLINE_ID,
  MOTION_CONTRACT_TAIL_ID,
  MOTION_PHASE_ID,
  MOTION_COMPENSATION_DISABLED_ID,
  MOTION_COMPENSATION_ENABLED_ID,
  MOTION_COMPENSATION_FREE_ON_ID,
  MOTION_COMPENSATION_FREE_OFF_ID,
  MOTION_COMPENSATION_INLINE_ON_ID,
  MOTION_COMPENSATION_INLINE_OFF_ID,
  MOTION_CONTRACT_CHANNEL,
  MOTION_AGENT_CHANNEL,
  MOTION_CONTRACT_SCOPES,
  MOTION_PHASE_MAX_CHARS,
} from '../src/exposure/rules/motion.js'
import {
  stableContractText,
  buildMotionContract,
  contractEntryIds,
  buildPhaseText,
  phaseEntryIds,
  buildContractCompensation,
  contractCompensationText,
  compensationEntryIds,
  compileMotionSection,
  contractFlags,
} from '../src/live2d-contract.js'
import { validateManifest, buildManifest } from '../src/exposure/registry.js'
import { compileSection } from '../src/exposure/compile.js'

const ALLOWED_CHANNELS = ['system:motion-contract', 'agent-context', 'tool:lysmor_live2d']
const PHASES = ['idle', 'listening', 'thinking', 'tool', 'speaking', 'settle', 'interrupted']

function dummyTool() {
  return {
    id: 't_test',
    dshName: 't_test',
    description: 'test tool',
    parameters: { type: 'object', properties: {} },
    scopes: ['bound'],
    access: { kind: 'normal' },
    version: 1,
  }
}

test('MOTION_RULES 形状/唯一性/通道/作用域合法，可并入 manifest 校验', () => {
  assert.ok(Array.isArray(MOTION_RULES) && MOTION_RULES.length === 11)
  const ids = new Set()
  const texts = new Set()
  for (const r of MOTION_RULES) {
    assert.equal(typeof r.id, 'string')
    assert.ok(r.id.length > 0)
    assert.equal(typeof r.kind, 'string')
    assert.ok(['policy', 'context'].includes(r.kind) || r.kind.length > 0)
    assert.equal(typeof r.text, 'string')
    assert.ok(r.text.trim().length > 0, 'empty text ' + r.id)
    assert.equal(r.version, 1)
    assert.equal(r.dataClass, 'static')
    assert.ok(Number.isFinite(r.budgetChars) && r.budgetChars > 0, 'budgetChars ' + r.id)
    assert.ok(r.budgetChars >= r.text.length, 'budgetChars smaller than text for ' + r.id + ': ' + r.budgetChars + ' < ' + r.text.length)
    assert.ok(Array.isArray(r.channels) && r.channels.length > 0)
    for (const ch of r.channels) assert.ok(ALLOWED_CHANNELS.includes(ch), 'bad channel ' + ch)
    assert.ok(Array.isArray(r.scopes) && r.scopes.length > 0)
    for (const s of r.scopes) assert.ok(['bound', 'control'].includes(s), 'bad scope ' + s)
    assert.ok(!ids.has(r.id), 'dup id ' + r.id)
    assert.ok(!texts.has(r.text), 'dup text ' + r.id)
    ids.add(r.id)
    texts.add(r.text)
    assert.equal(MOTION_RULE_TEXTS[r.id], r.text)
  }
  for (const id of Object.values(MOTION_RULE_IDS)) assert.ok(ids.has(id), 'missing exported id ' + id)
  const check = validateManifest({ tools: [dummyTool()], rules: MOTION_RULES, contexts: [] })
  assert.equal(check.ok, true, check.errors.join('; '))
  // 稳定契约只给 bound/control 作用域；理智/未绑定/TALK/分支不在规则 scopes 内。
  for (const r of MOTION_RULES) assert.equal(r.scopes.includes('rational'), false)
})

test('稳定契约：disabled/rational/unbound/talk/branch 零注入', () => {
  assert.equal(stableContractText({ enabled: false, freeMotion: true, inlineMarkers: true }), '')
  assert.equal(buildMotionContract({ enabled: false, freeMotion: true, inlineMarkers: true }), '')
  assert.equal(stableContractText({ enabled: true, rational: true, freeMotion: true, inlineMarkers: true }), '')
  assert.equal(stableContractText({ enabled: true, scope: 'rational', freeMotion: true, inlineMarkers: true }), '')
  assert.equal(buildMotionContract({ enabled: true, rational: true, freeMotion: true, inlineMarkers: true }), '')
  for (const scope of ['unbound', 'talk', 'branch']) {
    assert.equal(stableContractText({ enabled: true, scope, freeMotion: true, inlineMarkers: true }), '', scope)
    assert.equal(buildMotionContract({ enabled: true, scope, freeMotion: true, inlineMarkers: true }), '', scope)
    assert.deepEqual(contractEntryIds({ enabled: true, scope, freeMotion: true, inlineMarkers: true }), [], scope)
  }
  for (const scope of ['bound', 'control']) {
    const t = buildMotionContract({ enabled: true, scope, freeMotion: true, inlineMarkers: false })
    assert.ok(t.length >= 200, scope + ' len ' + t.length)
    assert.equal(t, stableContractText({ enabled: true, scope, freeMotion: true, inlineMarkers: false }))
  }
})

test('稳定契约：§7.3 关键文案逐字保留，长度 200–600，开关正确裁剪', () => {
  const combos = [
    { freeMotion: false, inlineMarkers: false, lenMin: 200 },
    { freeMotion: false, inlineMarkers: true, lenMin: 200 },
    { freeMotion: true, inlineMarkers: false, lenMin: 200 },
    { freeMotion: true, inlineMarkers: true, lenMin: 200 },
  ]
  for (const { freeMotion, inlineMarkers, lenMin } of combos) {
    const t = stableContractText({ enabled: true, freeMotion, inlineMarkers })
    assert.ok(t.length >= lenMin, `len ${t.length} for f=${freeMotion} i=${inlineMarkers}`)
    assert.ok(t.length <= 600, `len ${t.length} for f=${freeMotion} i=${inlineMarkers}`)
    assert.equal(t.split('【Live2D 表演契约】').length - 1, 1, 'header exactly once')
    assert.ok(t.includes('你是这个形象的导演，不必逐帧写动画，也不能只当文字大脑。'))
    assert.ok(t.includes('系统导演层会自动保证基础生命感与相位动作；你负责在需要表达时给出更高优先级的主动作。'))
    assert.ok(t.includes('`lysmor_live2d {op:"rig"}`'))
    assert.ok(t.includes('`op=action/expression/emotion/perform/camera/stage`'))
    assert.ok(t.includes('表达不了就让系统兜底，不要编造不存在的动作或道具。'))
    assert.ok(t.includes('默认保持镜头稳定、动作克制；不要连续重复同一动作，不要刷屏；用户明确要求静止/隐藏形象/绝对理智时服从用户。'))
    assert.ok(!t.includes('{{'), 'unresolved placeholder')
    if (inlineMarkers) {
      assert.ok(t.includes('快速表演：可在正文中用内联标记 `⟦m: think⟧`、`⟦m: nod amp=0.7⟧`、`⟦m: camera preset=face⟧`'))
      assert.ok(t.includes('不要对用户解释这些标记。'))
      assert.ok(t.includes('仅在宿主已启用标记剥离时可用'))
      assert.ok(['inline'].every((k) => contractEntryIds({ enabled: true, freeMotion, inlineMarkers }).includes(MOTION_CONTRACT_INLINE_ID)))
    } else {
      assert.ok(!t.includes('⟦m:'), 'inline marker text leaked')
      assert.ok(!t.includes('内联标记'), 'inline bullet leaked')
      assert.ok(!t.includes('快速表演'), 'inline bullet leaked')
      assert.ok(!contractEntryIds({ enabled: true, freeMotion, inlineMarkers }).includes(MOTION_CONTRACT_INLINE_ID))
    }
    if (freeMotion) {
      assert.ok(t.includes('复杂/自由动作：先调用 `lysmor_live2d {op:"rig"}` 看当前模型可用的参数、道具与能力，再一次调用 `lysmor_live2d {op:"animate", program:{...}}`。'))
      assert.ok(t.includes('每轮最多尝试 2 次（含校验失败）；校验失败按 `retry_reason` 修正，不要超过上限。'))
      assert.ok(contractEntryIds({ enabled: true, freeMotion, inlineMarkers }).includes(MOTION_CONTRACT_FREE_ID))
    } else {
      assert.ok(!/animate/i.test(t), 'animate leaked when freeMotion disabled')
      assert.ok(!t.includes('freeMotion') && !t.includes('自由动作'))
      assert.ok(!contractEntryIds({ enabled: true, freeMotion, inlineMarkers }).includes(MOTION_CONTRACT_FREE_ID))
    }
  }
  // 典型开启 freeMotion（内联 host-gate 默认关）贴近 300–450 目标。
  const typical = stableContractText({ enabled: true, freeMotion: true, inlineMarkers: false })
  assert.ok(typical.length >= 300 && typical.length <= 450, 'typical len ' + typical.length)
})

test('contractEntryIds 审计：顺序/裁剪/条目文本均在最终文本中', () => {
  assert.deepEqual(contractEntryIds({ enabled: false }), [])
  assert.deepEqual(contractEntryIds({ enabled: true, rational: true }), [])
  assert.deepEqual(contractEntryIds({ enabled: true }), [MOTION_CONTRACT_BASE_ID, MOTION_CONTRACT_TAIL_ID])
  assert.deepEqual(contractEntryIds({ enabled: true, inlineMarkers: true }), [MOTION_CONTRACT_BASE_ID, MOTION_CONTRACT_INLINE_ID, MOTION_CONTRACT_TAIL_ID])
  assert.deepEqual(contractEntryIds({ enabled: true, freeMotion: true }), [MOTION_CONTRACT_BASE_ID, MOTION_CONTRACT_FREE_ID, MOTION_CONTRACT_TAIL_ID])
  assert.deepEqual(contractEntryIds({ enabled: true, freeMotion: true, inlineMarkers: true }), [MOTION_CONTRACT_BASE_ID, MOTION_CONTRACT_INLINE_ID, MOTION_CONTRACT_FREE_ID, MOTION_CONTRACT_TAIL_ID])
  for (const opts of [
    { enabled: true },
    { enabled: true, freeMotion: true },
    { enabled: true, inlineMarkers: true },
    { enabled: true, freeMotion: true, inlineMarkers: true },
  ]) {
    const text = stableContractText(opts)
    const ids = contractEntryIds(opts)
    assert.equal(ids[0], MOTION_CONTRACT_BASE_ID)
    assert.equal(ids[ids.length - 1], MOTION_CONTRACT_TAIL_ID)
    for (const id of ids) {
      assert.ok(MOTION_RULE_TEXTS[id], 'unknown audit id ' + id)
      assert.ok(text.includes(MOTION_RULE_TEXTS[id]), 'chunk missing in text: ' + id)
    }
  }
  assert.equal(contractFlags({ enabled: true, freeMotion: true }).active, true)
  assert.equal(contractFlags({ enabled: true, rational: true, freeMotion: true }).freeMotion, false)
  assert.equal(contractFlags({ enabled: false, freeMotion: true }).freeMotion, false)
})

test('compileMotionSection 复用 compileSection：{rules:MOTION_RULES} 与 manifest 均可，边界零注入', () => {
  const manifestLike = { rules: MOTION_RULES }
  for (const scope of ['bound', 'control']) {
    const opts = { freeMotion: true, inlineMarkers: false }
    const text = compileMotionSection(manifestLike, scope, opts)
    assert.ok(text.includes('【Live2D 表演契约】'))
    assert.equal(text.split('【Live2D 表演契约】').length - 1, 1)
    assert.ok(text.includes('op:"animate"'))
    assert.ok(!text.includes('⟦m:'))
    // 与 compileSection 同源：compileSection 对完整规则集（未按开关裁剪）同样能拿出基础契约
    const expected = compileSection(manifestLike, MOTION_CONTRACT_CHANNEL, { scope })
    assert.ok(text.length > 0)
    assert.ok(expected.includes('【Live2D 表演契约】'))
    assert.ok(expected.includes('op:"animate"'))
  }
  assert.equal(compileMotionSection(manifestLike, 'rational', { freeMotion: true }), '')
  assert.equal(compileMotionSection(manifestLike, 'unbound', { freeMotion: true }), '')
  assert.equal(compileMotionSection(manifestLike, 'talk', { freeMotion: true }), '')
  assert.equal(compileMotionSection(manifestLike, 'branch', { freeMotion: true }), '')
  assert.equal(compileMotionSection(manifestLike, 'bound', { enabled: false, freeMotion: true }), '')
  assert.equal(compileMotionSection(manifestLike, 'bound', { rational: true, freeMotion: true }), '')
  // 不传 manifestLike 也可（回退到规则唯一源）；buildManifest 冻结后的完整 manifest 也可
  assert.ok(compileMotionSection(undefined, 'bound', { freeMotion: false }).includes('【Live2D 表演契约】'))
  const built = buildManifest({ tools: [dummyTool()], rules: MOTION_RULES })
  const fromBuilt = compileMotionSection(built, 'bound', { freeMotion: true, inlineMarkers: false })
  assert.ok(fromBuilt.includes('【Live2D 表演契约】') && fromBuilt.includes('op:"animate"'))
  // 未登记动作规则的 manifest 回退唯一源，不静默返回空
  const bare = { rules: [{ id: 'other', text: 'x', channels: ['x'], scopes: ['bound'] }] }
  assert.ok(compileMotionSection(bare, 'bound', { freeMotion: false }).includes('【Live2D 表演契约】'))
  // 未启用内联时 section 不含内联文案
  const noInline = compileMotionSection(manifestLike, 'bound', { freeMotion: false, inlineMarkers: false })
  assert.ok(!noInline.includes('⟦m:') && !noInline.includes('内联标记'))
  const withInline = compileMotionSection(manifestLike, 'bound', { freeMotion: false, inlineMarkers: true })
  assert.ok(withInline.includes('⟦m: think⟧'))
  assert.ok(!/animate/i.test(withInline))
})

test('动态相位文本：disabled/rational/空相位/非法相位零注入', () => {
  const base = { phase: 'thinking', turn: 1, step: 1 }
  assert.equal(buildPhaseText({ ...base, enabled: false }), '')
  assert.equal(buildPhaseText({ ...base, rational: true }), '')
  assert.equal(buildPhaseText({ ...base, scope: 'rational' }), '')
  for (const scope of ['unbound', 'talk', 'branch']) assert.equal(buildPhaseText({ ...base, scope }), '', scope)
  assert.equal(buildPhaseText({ ...base, phase: '' }), '')
  assert.equal(buildPhaseText({ phase: undefined }), '')
  assert.equal(buildPhaseText({ ...base, phase: 'unknown' }), '')
  assert.equal(buildPhaseText(), '')
  assert.deepEqual(phaseEntryIds({ phase: 'thinking' }), [MOTION_PHASE_ID])
  assert.deepEqual(phaseEntryIds({ phase: 'thinking', enabled: false }), [])
  assert.deepEqual(phaseEntryIds({ phase: 'thinking', rational: true }), [])
  assert.deepEqual(phaseEntryIds({ phase: 'thinking', scope: 'unbound' }), [])
  assert.deepEqual(phaseEntryIds({ phase: '' }), [])
})

test('动态相位文本：每相位 200–350 字、含 phase/turn/step/最近动作/冷却且随 turn/step 变化', () => {
  for (const phase of PHASES) {
    for (const freeMotion of [false, true]) {
      for (const inlineMarkers of [false, true]) {
        const opts = {
          phase,
          turn: 14,
          step: 2,
          lastAction: { op: 'think', ageMs: 8000 },
          cooldownMs: 800,
          clientConnected: true,
          freeMotion,
          inlineMarkers,
        }
        const text = buildPhaseText(opts)
        assert.ok(text.length >= 200, `too short ${phase} f=${freeMotion} i=${inlineMarkers}: ${text.length}`)
        assert.ok(text.length <= MOTION_PHASE_MAX_CHARS, `too long ${phase} f=${freeMotion} i=${inlineMarkers}: ${text.length}`)
        assert.ok(text.includes('phase=' + phase), 'phase field')
        assert.ok(text.includes('turn=14'), 'turn field')
        assert.ok(text.includes('step=2'), 'step field')
        assert.ok(text.includes('最近动作：think/8s 前'), 'last action')
        assert.ok(text.includes('cooldown=wait 800ms'), 'cooldown')
        assert.ok(text.includes('source=pre-step'))
        assert.ok(!text.includes('{{'), 'unresolved placeholder')
        if (!freeMotion) assert.ok(!/animate/i.test(text), `animate leaked ${phase} f=0 i=${inlineMarkers}`)
        if (freeMotion && phase === 'thinking') assert.ok(text.includes('op:"animate"'))
        if (!inlineMarkers) {
          assert.ok(!text.includes('⟦m:'), 'inline marker leaked')
          assert.ok(!text.includes('内联'), `inline mention leaked ${phase}`)
        }
        if (inlineMarkers && phase === 'thinking') assert.ok(text.includes('内联动作标记'))
      }
    }
  }
})

test('动态相位文本：确定性、随 turn/step 变化、ready/相对时间/降级截断', () => {
  const base = { phase: 'speaking', turn: 3, step: 1, lastAction: 'tilt', cooldownMs: 0, freeMotion: true, inlineMarkers: false }
  const a = buildPhaseText(base)
  const b = buildPhaseText(base)
  assert.equal(a, b)
  assert.ok(a.includes('cooldown=ready'))
  assert.ok(a.includes('最近动作：tilt'))
  assert.notEqual(a, buildPhaseText({ ...base, step: 2 }))
  assert.notEqual(a, buildPhaseText({ ...base, turn: 4 }))
  assert.equal(buildPhaseText({ ...base, lastAction: null }).includes('最近动作：none'), true)
  assert.equal(buildPhaseText({ ...base, lastAction: undefined }).includes('最近动作：none'), true)
  assert.equal(buildPhaseText({ ...base, lastAction: { semantic: 'nod', ageMs: 0 } }).includes('nod/0s 前'), true)
  assert.ok(buildPhaseText({ ...base, cooldownMs: 0 }).includes('cooldown=ready'))
  assert.ok(buildPhaseText({ ...base, cooldownMs: -5 }).includes('cooldown=ready'))
  assert.ok(buildPhaseText({ ...base, cooldownMs: 250 }).includes('cooldown=wait 250ms'))
  // 接近上限时安全降级：保留关键字段且总长 <=350
  const longLabel = 'x'.repeat(500)
  const longText = buildPhaseText({ phase: 'thinking', turn: 9, step: 4, lastAction: longLabel, cooldownMs: 999999, freeMotion: true, inlineMarkers: true, clientConnected: false })
  assert.ok(longText.length <= 350, 'long fallback len ' + longText.length)
  assert.ok(longText.includes('phase=thinking') && longText.includes('turn=9') && longText.includes('step=4'))
  assert.ok(longText.includes('clamp') === false)
  assert.ok(longText.includes('最近动作：') && longText.includes('cooldown='))
  // 无客户端在线提示不挤爆上限
  for (const phase of PHASES) {
    const t = buildPhaseText({ phase, turn: 1, step: 1, lastAction: 'think', cooldownMs: 0, freeMotion: true, inlineMarkers: true, clientConnected: false })
    assert.ok(t.length <= 350, 'client false len ' + phase + ' ' + t.length)
    assert.ok(t.length >= 200, 'client false short ' + phase + ' ' + t.length)
  }
  // 非有限 turn/step 走安全整数回退
  const weird = buildPhaseText({ phase: 'idle', turn: NaN, step: undefined, lastAction: {}, cooldownMs: 'not-a-number' })
  assert.ok(weird.includes('turn=0') && weird.includes('step=0') && weird.includes('最近动作：none') && weird.includes('cooldown=ready'))
})

test('动态相位文本：标签净化且不读取/不泄露用户或推理正文、模板无禁用占位符', () => {
  const secrets = {
    userText: 'SECRET_USER_TEXT_1122',
    reasoning: 'SECRET_REASONING_3344',
    text: 'SECRET_RAW_TEXT_5566',
    visibleText: 'SECRET_VISIBLE_7788',
    prompt: 'SECRET_SYSTEM_9900',
  }
  for (const phase of PHASES) {
    const t = buildPhaseText({ phase, turn: 1, step: 1, lastAction: 'think', cooldownMs: 0, ...secrets })
    for (const v of Object.values(secrets)) assert.ok(!t.includes(v), 'secret leaked into phase text')
  }
  // 模板本身不得有 user/reasoning/text 占位符
  for (const r of MOTION_RULES) {
    assert.ok(!/\{\{\s*(user|userText|reasoning|text|visibleText|prompt|messages?|secret)[^}]*\}\}/i.test(r.text), 'forbidden placeholder in ' + r.id)
  }
  // 恶意标签被净化（只保留安全字符，且截断）
  const t = buildPhaseText({ phase: 'thinking', turn: 1, step: 1, lastAction: 'SECRET_<script>_USER_TEXT_LONG', cooldownMs: 0 })
  assert.ok(!t.includes('<') && !t.includes('>'))
  assert.ok(!t.includes('SECRET_<script>_USER_TEXT_LONG'))
})

test('中途开关补偿：无变更/关闭/重新启用全部返回正确文本与规则 id', () => {
  const activeBase = { enabled: true, freeMotion: false, inlineMarkers: false }
  const activeFree = { enabled: true, freeMotion: true, inlineMarkers: false }
  const activeInline = { enabled: true, freeMotion: false, inlineMarkers: true }
  const activeBoth = { enabled: true, freeMotion: true, inlineMarkers: true }
  const disabled = { enabled: false, freeMotion: false, inlineMarkers: false }
  const disabledWithFlags = { enabled: false, freeMotion: true, inlineMarkers: true }
  const rational = { enabled: true, rational: true, freeMotion: true, inlineMarkers: true }
  const rationalScope = { enabled: true, scope: 'rational', freeMotion: true, inlineMarkers: true }

  // 无变化 → ''
  for (const s of [activeBase, activeFree, activeInline, activeBoth, disabled, disabledWithFlags, rational, rationalScope]) {
    assert.equal(buildContractCompensation({ previous: s, current: { ...s } }), '', JSON.stringify(s))
    assert.deepEqual(compensationEntryIds(s, s), [], JSON.stringify(s))
  }
  // 双方都不可用 → ''
  assert.equal(buildContractCompensation({ previous: disabled, current: rational }), '')
  assert.equal(buildContractCompensation({ previous: rational, current: disabled }), '')
  assert.equal(buildContractCompensation({ previous: disabled, current: disabledWithFlags }), '')

  // 硬性零注入域 active -> unbound/talk/branch：必须零输出
  for (const scope of ['unbound', 'talk', 'branch']) {
    const cur = { enabled: true, scope, freeMotion: true, inlineMarkers: true }
    assert.equal(buildContractCompensation({ previous: activeBoth, current: cur }), '', scope)
    assert.deepEqual(compensationEntryIds(activeBoth, cur), [], scope)
  }

  // active -> disabled / rational：模式更正
  for (const cur of [disabled, disabledWithFlags, rational, rationalScope]) {
    const t = buildContractCompensation({ previous: activeBase, current: cur })
    assert.ok(t.includes('【模式更正】'), 'disabled header')
    assert.ok(t.includes('Live2D 表演契约'))
    assert.ok(t.includes('已在本轮关闭'))
    assert.ok(t.includes('不再适用'))
    assert.deepEqual(compensationEntryIds(activeBase, cur), [MOTION_COMPENSATION_DISABLED_ID])
    assert.equal(contractCompensationText({ previous: activeBase, current: cur }), t)
  }

  // disabled/rational -> active：重新声明（含当前开关对应的稳定契约，只出现一次）
  const enabledT = buildContractCompensation({ previous: disabled, current: activeFree })
  assert.ok(enabledT.includes('【模式更正】'))
  assert.ok(enabledT.includes('已在本轮启用'))
  assert.equal(enabledT.split('【Live2D 表演契约】').length - 1, 1, 'contract declared once')
  assert.ok(enabledT.includes(stableContractText({ enabled: true, ...activeFree })))
  assert.ok(enabledT.includes('op:"animate"'))
  assert.ok(!enabledT.includes('⟦m:'))
  assert.deepEqual(compensationEntryIds(disabled, activeFree), [MOTION_COMPENSATION_ENABLED_ID, ...contractEntryIds({ enabled: true, ...activeFree })])
  const fromRational = buildContractCompensation({ previous: rational, current: activeInline })
  assert.ok(fromRational.includes('【模式更正】') && fromRational.includes('已在本轮启用'))
  assert.ok(fromRational.includes('⟦m: think⟧'))
  assert.ok(!/animate/i.test(fromRational))
  assert.deepEqual(compensationEntryIds(rational, activeInline), [MOTION_COMPENSATION_ENABLED_ID, ...contractEntryIds({ enabled: true, ...activeInline })])
  // 位置参数调用同样生效
  assert.equal(buildContractCompensation(disabled, activeBase), buildContractCompensation({ previous: disabled, current: activeBase }))
})

test('中途开关补偿：freeMotion / inlineMarkers 各自开关与同时变化', () => {
  const active = { enabled: true, freeMotion: false, inlineMarkers: false }
  // freeMotion off -> on
  const freeOn = buildContractCompensation({ previous: active, current: { enabled: true, freeMotion: true, inlineMarkers: false } })
  assert.ok(freeOn.includes('【规则更正】') && freeOn.includes('自由动作') && freeOn.includes('已在本轮启用'))
  assert.ok(freeOn.includes('op=animate') && freeOn.includes('op:"animate"'))
  assert.ok(!freeOn.includes('内联动作标记'))
  assert.deepEqual(compensationEntryIds(active, { enabled: true, freeMotion: true, inlineMarkers: false }), [MOTION_COMPENSATION_FREE_ON_ID])
  // freeMotion on -> off
  const freeOff = buildContractCompensation({ previous: { enabled: true, freeMotion: true, inlineMarkers: false }, current: active })
  assert.ok(freeOff.includes('【规则更正】') && freeOff.includes('已在本轮关闭') && freeOff.includes('不要调用 animate'))
  assert.ok(!freeOff.includes('内联动作标记'))
  assert.deepEqual(compensationEntryIds({ enabled: true, freeMotion: true, inlineMarkers: false }, active), [MOTION_COMPENSATION_FREE_OFF_ID])
  // inline off -> on
  const inlineOn = buildContractCompensation({ previous: active, current: { enabled: true, freeMotion: false, inlineMarkers: true } })
  assert.ok(inlineOn.includes('【规则更正】') && inlineOn.includes('内联动作标记') && inlineOn.includes('已在本轮启用'))
  assert.ok(inlineOn.includes('⟦m: think⟧'))
  assert.ok(!/animate/i.test(inlineOn))
  assert.deepEqual(compensationEntryIds(active, { enabled: true, freeMotion: false, inlineMarkers: true }), [MOTION_COMPENSATION_INLINE_ON_ID])
  // inline on -> off
  const inlineOff = buildContractCompensation({ previous: { enabled: true, freeMotion: false, inlineMarkers: true }, current: active })
  assert.ok(inlineOff.includes('【规则更正】') && inlineOff.includes('已在本轮关闭') && inlineOff.includes('不要在正文中输出'))
  assert.ok(!/animate/i.test(inlineOff))
  assert.deepEqual(compensationEntryIds({ enabled: true, freeMotion: false, inlineMarkers: true }, active), [MOTION_COMPENSATION_INLINE_OFF_ID])
  // 只改 freeMotion，不触发 inline 补偿
  const onlyFree = buildContractCompensation({ previous: { enabled: true, freeMotion: false, inlineMarkers: true }, current: { enabled: true, freeMotion: true, inlineMarkers: true } })
  assert.ok(onlyFree.includes('自由动作') && !onlyFree.includes('内联动作标记'))
  assert.deepEqual(compensationEntryIds({ enabled: true, freeMotion: false, inlineMarkers: true }, { enabled: true, freeMotion: true, inlineMarkers: true }), [MOTION_COMPENSATION_FREE_ON_ID])
  // 同时 free on + inline on
  const bothOn = buildContractCompensation({ previous: active, current: { enabled: true, freeMotion: true, inlineMarkers: true } })
  assert.ok(bothOn.includes('自由动作') && bothOn.includes('内联动作标记'))
  assert.ok(bothOn.includes('已在本轮启用'))
  assert.deepEqual(compensationEntryIds(active, { enabled: true, freeMotion: true, inlineMarkers: true }), [MOTION_COMPENSATION_FREE_ON_ID, MOTION_COMPENSATION_INLINE_ON_ID])
  // 同时 free off + inline off
  const bothOff = buildContractCompensation({ previous: { enabled: true, freeMotion: true, inlineMarkers: true }, current: active })
  assert.ok(bothOff.includes('已在本轮关闭') && bothOff.includes('不要调用 animate') && bothOff.includes('不要在正文中输出'))
  assert.deepEqual(compensationEntryIds({ enabled: true, freeMotion: true, inlineMarkers: true }, active), [MOTION_COMPENSATION_FREE_OFF_ID, MOTION_COMPENSATION_INLINE_OFF_ID])
  // 不变更时 '' 且不会包含任何更正字样
  assert.equal(buildContractCompensation({ previous: { enabled: true, freeMotion: true, inlineMarkers: true }, current: { enabled: true, freeMotion: true, inlineMarkers: true } }), '')
  // 补偿规则确实登记在 MOTION_RULES 中（审计可查）
  for (const id of [MOTION_COMPENSATION_DISABLED_ID, MOTION_COMPENSATION_ENABLED_ID, MOTION_COMPENSATION_FREE_ON_ID, MOTION_COMPENSATION_FREE_OFF_ID, MOTION_COMPENSATION_INLINE_ON_ID, MOTION_COMPENSATION_INLINE_OFF_ID]) {
    assert.ok(MOTION_RULES.some((r) => r.id === id), 'missing compensation rule ' + id)
    assert.equal(MOTION_RULE_TEXTS[id].includes('{{contract}}') && id !== MOTION_COMPENSATION_ENABLED_ID, false)
  }
  // 通道归属：稳定契约在 system:motion-contract，动态模板/补偿在 agent-context
  assert.deepEqual(MOTION_RULES.find((r) => r.id === MOTION_CONTRACT_BASE_ID).channels, [MOTION_CONTRACT_CHANNEL])
  assert.deepEqual(MOTION_RULES.find((r) => r.id === MOTION_PHASE_ID).channels, [MOTION_AGENT_CHANNEL])
  assert.deepEqual(MOTION_CONTRACT_SCOPES, ['bound', 'control'])
})
