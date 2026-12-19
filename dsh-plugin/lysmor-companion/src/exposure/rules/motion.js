/** Live2D 强制动作规则：稳定契约 / 动态相位模板 / 中途开关补偿模板。
 *  设计：docs/design-live2d-free-motion-2026-12-19.md §7.2–7.4、§13 P5、§16.4。
 *  本模块只导出纯数据（RuleEntry 形状）与纯函数文案装配；只依赖 exposure/compile.js，不导入 index。
 *  策略约束：
 *    - 规则 scopes 只用 bound/control；rational / unbound / talk / branch 的零注入由编译函数与主接线共同把关。
 *    - 内联标记 host-gated：未启用时稳定契约中不得出现内联标记文案。
 *    - 自由动作未启用时稳定契约中不得出现 op=animate 文案。
 */
import { compileRule, compileSection } from '../compile.js'

export const MOTION_CONTRACT_CHANNEL = 'system:motion-contract'
export const MOTION_AGENT_CHANNEL = 'agent-context'
export const MOTION_CONTRACT_SCOPES = Object.freeze(['bound', 'control'])

/** 稳定契约规则 id（拆分：基础头 / 可选内联 / 可选自由动作 / 收尾默认）。 */
export const MOTION_CONTRACT_BASE_ID = 'rule.live2d.motion-contract.base'
export const MOTION_CONTRACT_FREE_ID = 'rule.live2d.motion-contract.free-motion'
export const MOTION_CONTRACT_INLINE_ID = 'rule.live2d.motion-contract.inline-markers'
export const MOTION_CONTRACT_TAIL_ID = 'rule.live2d.motion-contract.defaults'

/** 动态相位与开关补偿规则 id（agent-context 易变段）。 */
export const MOTION_PHASE_ID = 'rule.live2d.motion-phase'
export const MOTION_COMPENSATION_DISABLED_ID = 'rule.live2d.contract.compensation.disabled'
export const MOTION_COMPENSATION_ENABLED_ID = 'rule.live2d.contract.compensation.enabled'
export const MOTION_COMPENSATION_FREE_ON_ID = 'rule.live2d.contract.compensation.free-on'
export const MOTION_COMPENSATION_FREE_OFF_ID = 'rule.live2d.contract.compensation.free-off'
export const MOTION_COMPENSATION_INLINE_ON_ID = 'rule.live2d.contract.compensation.inline-on'
export const MOTION_COMPENSATION_INLINE_OFF_ID = 'rule.live2d.contract.compensation.inline-off'

export const MOTION_RULE_IDS = Object.freeze({
  base: MOTION_CONTRACT_BASE_ID,
  freeMotion: MOTION_CONTRACT_FREE_ID,
  inlineMarkers: MOTION_CONTRACT_INLINE_ID,
  defaults: MOTION_CONTRACT_TAIL_ID,
  phase: MOTION_PHASE_ID,
  compDisabled: MOTION_COMPENSATION_DISABLED_ID,
  compEnabled: MOTION_COMPENSATION_ENABLED_ID,
  compFreeOn: MOTION_COMPENSATION_FREE_ON_ID,
  compFreeOff: MOTION_COMPENSATION_FREE_OFF_ID,
  compInlineOn: MOTION_COMPENSATION_INLINE_ON_ID,
  compInlineOff: MOTION_COMPENSATION_INLINE_OFF_ID,
})

/** §7.3 稳定契约文案（逐条拆分；选项决定拼装哪些条）。 */
const BASE_TEXT = [
  '【Live2D 表演契约】',
  '你是这个形象的导演，不必逐帧写动画，也不能只当文字大脑。',
  '- 系统导演层会自动保证基础生命感与相位动作；你负责在需要表达时给出更高优先级的主动作。',
  '- 简单常用动作可用 `op=action/expression/emotion/perform/camera/stage`；也可先调用 `lysmor_live2d {op:"rig"}` 看当前模型可用的参数、道具与能力。',
].join('\n')

const FREE_TEXT = [
  '- 复杂/自由动作：先调用 `lysmor_live2d {op:"rig"}` 看当前模型可用的参数、道具与能力，再一次调用 `lysmor_live2d {op:"animate", program:{...}}`。',
  '- 每轮最多尝试 2 次（含校验失败）；校验失败按 `retry_reason` 修正，不要超过上限。',
].join('\n')

const INLINE_TEXT = [
  '- 快速表演：可在正文中用内联标记 `⟦m: think⟧`、`⟦m: nod amp=0.7⟧`、`⟦m: camera preset=face⟧`（仅在宿主已启用标记剥离时可用）。',
  '- 不要对用户解释这些标记。',
].join('\n')

const TAIL_TEXT = [
  '- 表达不了就让系统兜底，不要编造不存在的动作或道具。',
  '- 默认保持镜头稳定、动作克制；不要连续重复同一动作，不要刷屏；用户明确要求静止/隐藏形象/绝对理智时服从用户。',
].join('\n')

/** §7.4 动态相位末行模板（只含动作元数据与提示，不含用户/推理正文）。 */
const PHASE_TEMPLATE = [
  '【动作相位】phase={{phase}} · turn={{turn}} · step={{step}} · source={{source}}',
  '最近动作：{{lastAction}}（cooldown={{cooldown}}）。{{hint}}',
  '本段只含相位与动作元数据，不复述、不解释给用户。',
].join('\n')

/** 中途开关变更的 E-01 风格补偿模板。 */
const COMP_DISABLED = '【模式更正】本会话前缀里的「Live2D 表演契约」已在本轮关闭：前缀中的表演契约与动作指令不再适用，不要再按旧契约主动表演或输出内联动作标记；服从用户与当前模式，仅保留显式工具控制。'

const COMP_ENABLED = [
  '【模式更正】Live2D 表演契约已在本轮启用（本会话稳定前缀建立时未包含它，以下补充为当前有效的动作契约）：',
  '{{contract}}',
].join('\n')

const COMP_FREE_ON = '【规则更正】自由动作（op=animate）已在本轮启用：本会话前缀未包含该能力，现在可用——先调用 `lysmor_live2d {op:"rig"}` 看当前模型可用的参数、道具与能力，再一次调用 `lysmor_live2d {op:"animate", program:{...}}`；每轮最多尝试 2 次（含校验失败），失败按 `retry_reason` 修正，表达不了就让系统兜底。'

const COMP_FREE_OFF = '【规则更正】自由动作（op=animate）已在本轮关闭：此前前缀中关于 op=animate / 自由动作的说明不再适用，不要调用 animate，也不要输出复杂动作程序；简单常用动作仍可用 `op=action/expression/emotion/perform/camera/stage`，表达不了就让系统兜底。'

const COMP_INLINE_ON = '【规则更正】内联动作标记已在本轮启用（宿主已启用标记剥离，仅此时可用）：可在正文中使用内联标记 `⟦m: think⟧`、`⟦m: nod amp=0.7⟧`、`⟦m: camera preset=face⟧`；不要把标记或内部动作协议解释给用户。'

const COMP_INLINE_OFF = '【规则更正】内联动作标记已在本轮关闭：此前前缀中关于内联标记的说明不再适用，不要在正文中输出任何 ⟦m: ...⟧ 标记或类似协议；改用 `lysmor_live2d` 工具，或在需要时由系统导演兜底。'

function ruleEntry(id, text, channel, budgetChars) {
  return Object.freeze({
    id,
    kind: 'policy',
    text,
    channels: Object.freeze([channel]),
    scopes: MOTION_CONTRACT_SCOPES,
    budgetChars,
    version: 1,
    dataClass: 'static',
  })
}

/** 静态规则唯一源：RuleEntry 形状（id/kind/text/channels/scopes/budgetChars/version/dataClass）。 */
export const MOTION_RULES = Object.freeze([
  ruleEntry(MOTION_CONTRACT_BASE_ID, BASE_TEXT, MOTION_CONTRACT_CHANNEL, 520),
  ruleEntry(MOTION_CONTRACT_FREE_ID, FREE_TEXT, MOTION_CONTRACT_CHANNEL, 400),
  ruleEntry(MOTION_CONTRACT_INLINE_ID, INLINE_TEXT, MOTION_CONTRACT_CHANNEL, 400),
  ruleEntry(MOTION_CONTRACT_TAIL_ID, TAIL_TEXT, MOTION_CONTRACT_CHANNEL, 420),
  ruleEntry(MOTION_PHASE_ID, PHASE_TEMPLATE, MOTION_AGENT_CHANNEL, 800),
  ruleEntry(MOTION_COMPENSATION_DISABLED_ID, COMP_DISABLED, MOTION_AGENT_CHANNEL, 420),
  ruleEntry(MOTION_COMPENSATION_ENABLED_ID, COMP_ENABLED, MOTION_AGENT_CHANNEL, 1400),
  ruleEntry(MOTION_COMPENSATION_FREE_ON_ID, COMP_FREE_ON, MOTION_AGENT_CHANNEL, 520),
  ruleEntry(MOTION_COMPENSATION_FREE_OFF_ID, COMP_FREE_OFF, MOTION_AGENT_CHANNEL, 520),
  ruleEntry(MOTION_COMPENSATION_INLINE_ON_ID, COMP_INLINE_ON, MOTION_AGENT_CHANNEL, 520),
  ruleEntry(MOTION_COMPENSATION_INLINE_OFF_ID, COMP_INLINE_OFF, MOTION_AGENT_CHANNEL, 520),
])

/** 仅规则文本表（供审计/测试读取，避免调用方再写一份文案）。 */
export const MOTION_RULE_TEXTS = Object.freeze(
  Object.fromEntries(MOTION_RULES.map((r) => [r.id, r.text])),
)

export const MOTION_PHASE_MAX_CHARS = 350
export const MOTION_CONTRACT_MIN_EXPECTED_CHARS = 200
export const MOTION_CONTRACT_MAX_EXPECTED_CHARS = 600

const INACTIVE_SCOPES = Object.freeze(['rational', 'unbound', 'talk', 'branch'])

function normalizeContractOpts(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const scope = typeof o.scope === 'string' && o.scope ? o.scope : (o.rational === true ? 'rational' : 'bound')
  const rational = o.rational === true || scope === 'rational'
  const active = o.enabled !== false && o.bound !== false && !INACTIVE_SCOPES.includes(scope) && !rational
  return {
    active,
    enabled: o.enabled !== false,
    rational,
    scope,
    freeMotion: o.freeMotion === true,
    inlineMarkers: o.inlineMarkers === true,
  }
}

/** 稳定契约使用的规则 id（按最终拼接顺序）；未启用/理智/未绑定等返回 [] 供审计。 */
export function contractEntryIds(opts = {}) {
  const n = normalizeContractOpts(opts)
  if (!n.active) return []
  const ids = [MOTION_CONTRACT_BASE_ID]
  if (n.inlineMarkers) ids.push(MOTION_CONTRACT_INLINE_ID)
  if (n.freeMotion) ids.push(MOTION_CONTRACT_FREE_ID)
  ids.push(MOTION_CONTRACT_TAIL_ID)
  return ids
}

function motionManifestLike(manifestLike) {
  if (manifestLike && Array.isArray(manifestLike.rules)) {
    const fromManifest = manifestLike.rules.filter((r) => r && Object.prototype.hasOwnProperty.call(MOTION_RULE_TEXTS, r.id))
    if (fromManifest.length) return { rules: fromManifest }
  }
  return { rules: MOTION_RULES }
}

/** 稳定动作契约文本（纯函数）：未启用/理智/未绑定等返回 ''；按能力开关裁剪条目。 */
export function stableContractText(opts = {}) {
  const n = normalizeContractOpts(opts)
  if (!n.active) return ''
  const manifest = { rules: MOTION_RULES }
  const parts = []
  for (const id of contractEntryIds(opts)) {
    const text = compileRule(manifest, id)
    if (text) parts.push(text)
  }
  return parts.join('\n')
}

/** 稳定契约入口：未启用/理智/未绑定/分支/TALK 零注入；否则等同 stableContractText。 */
export function buildMotionContract(opts = {}) {
  const n = normalizeContractOpts(opts)
  if (!n.enabled || n.rational) return ''
  if (['unbound', 'talk', 'branch'].includes(n.scope)) return ''
  return stableContractText(opts)
}

export const MOTION_PHASE_NAMES = Object.freeze(['idle', 'listening', 'thinking', 'tool', 'speaking', 'settle', 'interrupted'])

const PHASE_HINTS = Object.freeze({
  idle: '当前空闲：无需主动给动作，由系统保持基础生命感与待机微动；用户开始新一轮或发话时再进入倾听/思考相位，不要补演上一轮的旧动作。此时不发送任何自动语义 cue，由客户端 L0 负责呼吸、眨眼等微动；如果用户明确要求静止或隐藏形象，则进一步收敛为安静待机。',
  listening: '倾听中：保持安静注视、身体朝前与轻微点头，不抢话也不抢跑动作；用户停顿或模型开始时自然过渡到下一相位，显式动作优先于自动姿态。不要在用户说话时输出手势或表情 cue；若此前有自动动作在播，等它自然结束或淡出即可。',
  thinking: '思考中：{channel}未给出时导演层将接管；长思考会轮换小动作，不要连续重复同一动作，也不要刷屏。动作幅度保持克制，只表达思考姿态，不模拟说话口型。',
  tool: '工具执行中：可给一个“查一下”式的小点头或视线转向，同一轮工具循环不重复同一动作；未给出时导演层将接管。工具结束后回到思考或继续回复相位，保持克制；工具返回后不要补播旧动作或旧表情。',
  speaking: '回复中：句界可给一个贴合语气的动作（疑问歪头、感叹轻点头），避免每句都弹；显式动作优先，未给出时导演层将接管。口型由语音驱动，不覆盖显式动作；句界手势受冷却与每轮上限约束，宁少勿多。',
  settle: '收尾中：本步若尚无显式动作，导演层会按可见文本情绪兜底一次，随后回到空闲；若已有显式动作或已兜底过则不再重复，等待下一轮再开始。settle 超时后自动回到 idle，不再保留旧 turn 的自动 cue。',
  interrupted: '已打断：自动动作队列已取消，保持安静看向用户，短冷却后回到倾听或空闲；不要补播被打断的旧动作，也不要在冷却内继续自动手势。barge 后忽略旧 turn/step 的迟到文本与工具事件。',
})

const PHASE_SHORT_HINTS = Object.freeze({
  idle: '保持基础生命感，等待新一轮。',
  listening: '安静注视，不抢话。',
  thinking: '未给出显式动作时导演层将接管。',
  tool: '工具执行中，不重复同一动作。',
  speaking: '句界动作克制，显式动作优先。',
  settle: '导演层按可见文本情绪兜底一次后回空闲。',
  interrupted: '自动动作已取消，短冷却后再恢复。',
})

function sanitizeLabel(value, fallback = 'none', maxLen = 24) {
  if (value == null) return fallback
  const s = String(value).replace(/[^A-Za-z0-9_:.\-\u4e00-\u9fa5]/g, '').slice(0, maxLen)
  return s || fallback
}

function finiteInt(value, fallback = 0) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.trunc(n)
}

function normalizeLastAction(lastAction) {
  if (lastAction == null || lastAction === '') return 'none'
  if (typeof lastAction === 'string') return sanitizeLabel(lastAction, 'none')
  if (typeof lastAction === 'object') {
    const label = sanitizeLabel(lastAction.op || lastAction.semantic || lastAction.key, 'none')
    if (label === 'none') return 'none'
    const ageMs = Number(lastAction.ageMs)
    if (Number.isFinite(ageMs)) return label + '/' + String(Math.max(0, Math.floor(ageMs / 1000))) + 's 前'
    return label
  }
  return 'none'
}

function normalizeCooldown(cooldownMs) {
  const n = Number(cooldownMs)
  if (!Number.isFinite(n) || n <= 0) return 'ready'
  return 'wait ' + String(Math.ceil(n)) + 'ms'
}

function phaseHint(phase, { freeMotion, inlineMarkers, clientConnected }) {
  let hint = PHASE_HINTS[phase] || ''
  if (phase === 'thinking') {
    const channel = inlineMarkers
      ? '可在正文给出一个内联动作标记，或在需要时调用一次 `lysmor_live2d` 给出主动作，'
      : '需要时调用一次 `lysmor_live2d` 给出主动作，'
    hint = hint.replace('{channel}', channel)
    if (freeMotion) {
      hint += '复杂/自由动作可先调用 `lysmor_live2d {op:"rig"}` 查当前模型能力，再一次调用 `lysmor_live2d {op:"animate", program:{...}}`。'
    }
  } else if (phase === 'speaking') {
    if (inlineMarkers) hint += '需要时也可在句界用内联动作标记；'
    if (freeMotion) hint += '复杂动作可先 `lysmor_live2d {op:"rig"}` 再 `op:"animate"`。'
  } else if (phase === 'tool') {
    if (inlineMarkers) hint += '需要时可在正文用内联标记补充小动作；'
    if (freeMotion) hint += '若工具返回后要演复杂动作，先 `op=rig` 再 `op=animate`。'
  }
  if (clientConnected === false) hint += '（当前无客户端在线，自动动作不会积压。）'
  return hint
}

/** 动态相位文本（§7.4）：无用户/推理正文；无启用/理智/空相位返回 ''；长度上限 350 字符。 */
export function buildPhaseText(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (o.enabled === false || o.rational === true) return ''
  if (['rational', 'unbound', 'talk', 'branch'].includes(o.scope)) return ''
  const phase = typeof o.phase === 'string' ? o.phase : ''
  if (!phase || !MOTION_PHASE_NAMES.includes(phase)) return ''
  const turn = finiteInt(o.turn, 0)
  const step = finiteInt(o.step, 0)
  const lastAction = normalizeLastAction(o.lastAction)
  const cooldown = normalizeCooldown(o.cooldownMs)
  const source = sanitizeLabel(o.source || 'pre-step', 'pre-step', 16)
  const hint = phaseHint(phase, {
    freeMotion: o.freeMotion === true,
    inlineMarkers: o.inlineMarkers === true,
    clientConnected: o.clientConnected !== false,
  })
  let text = MOTION_RULE_TEXTS[MOTION_PHASE_ID]
    .replaceAll('{{phase}}', phase)
    .replaceAll('{{turn}}', String(turn))
    .replaceAll('{{step}}', String(step))
    .replaceAll('{{source}}', source)
    .replaceAll('{{lastAction}}', lastAction)
    .replaceAll('{{cooldown}}', cooldown)
    .replaceAll('{{hint}}', hint)
  if (text.length > MOTION_PHASE_MAX_CHARS) {
    // 安全降级：压缩动态段但保留 phase/turn/step/最近动作/冷却/一行提示，绝不返回超长文本。
    const shortHint = PHASE_SHORT_HINTS[phase] || '保持动作克制。'
    text = '【动作相位】phase=' + phase + ' · turn=' + turn + ' · step=' + step + '\n' +
      '最近动作：' + lastAction + '（cooldown=' + cooldown + '）。' + shortHint
    if (text.length > MOTION_PHASE_MAX_CHARS) text = text.slice(0, MOTION_PHASE_MAX_CHARS)
  }
  return text
}

/** 相位文本用到的规则 id（未生成文本时返回 []）。 */
export function phaseEntryIds(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (o.enabled === false || o.rational === true) return []
  if (['rational', 'unbound', 'talk', 'branch'].includes(o.scope)) return []
  if (typeof o.phase !== 'string' || !o.phase || !MOTION_PHASE_NAMES.includes(o.phase)) return []
  return [MOTION_PHASE_ID]
}

function normCompState(s) {
  const o = s && typeof s === 'object' ? s : {}
  const scope = typeof o.scope === 'string' && o.scope ? o.scope : (o.rational === true ? 'rational' : '')
  const rational = o.rational === true || scope === 'rational'
  const hardInactiveScope = scope === 'unbound' || scope === 'talk' || scope === 'branch'
  const active = o.enabled === true && !rational && !hardInactiveScope && o.bound !== false
  return {
    active,
    scope,
    rational,
    hardInactiveScope,
    freeMotion: o.freeMotion === true,
    inlineMarkers: o.inlineMarkers === true,
  }
}

function ruleById(id) {
  return MOTION_RULES.find((r) => r.id === id)
}

/** 中途切换补偿涉及的规则 id（不变更或当前硬性零注入域返回 []），供审计/测试。 */
export function compensationEntryIds(previous = {}, current = {}) {
  const prev = normCompState(previous)
  const cur = normCompState(current)
  if (cur.hardInactiveScope) return []
  if (prev.active && !cur.active) return [MOTION_COMPENSATION_DISABLED_ID]
  if (!prev.active && cur.active) {
    return [MOTION_COMPENSATION_ENABLED_ID, ...contractEntryIds({
      enabled: true,
      freeMotion: cur.freeMotion,
      inlineMarkers: cur.inlineMarkers,
      scope: cur.scope || 'bound',
    })]
  }
  if (!prev.active && !cur.active) return []
  const ids = []
  if (!prev.freeMotion && cur.freeMotion) ids.push(MOTION_COMPENSATION_FREE_ON_ID)
  if (prev.freeMotion && !cur.freeMotion) ids.push(MOTION_COMPENSATION_FREE_OFF_ID)
  if (!prev.inlineMarkers && cur.inlineMarkers) ids.push(MOTION_COMPENSATION_INLINE_ON_ID)
  if (prev.inlineMarkers && !cur.inlineMarkers) ids.push(MOTION_COMPENSATION_INLINE_OFF_ID)
  return ids
}

/** 中途开关变更补偿（E-01 风格）：返回更正文本；无变更或当前不可注入返回 ''。
 *  支持 buildContractCompensation({previous,current}) 与 (previous,current) 两种调用方式。 */
export function buildContractCompensation(args = {}, maybeCurrent) {
  let previous
  let current
  if (args && typeof args === 'object' && ('previous' in args || 'current' in args)) {
    previous = args.previous || {}
    current = args.current || {}
  } else {
    previous = args || {}
    current = maybeCurrent || {}
  }
  const ids = compensationEntryIds(previous, current)
  if (!ids.length) return ''
  const cur = normCompState(current)
  if (!cur.active) return ruleById(MOTION_COMPENSATION_DISABLED_ID).text
  const lines = []
  if (ids.includes(MOTION_COMPENSATION_ENABLED_ID)) {
    const contract = stableContractText({
      enabled: true,
      freeMotion: cur.freeMotion,
      inlineMarkers: cur.inlineMarkers,
      scope: cur.scope || 'bound',
    })
    lines.push(ruleById(MOTION_COMPENSATION_ENABLED_ID).text.replaceAll('{{contract}}', contract))
    // 契约条目已在 enabled 模板内完整重述，不再作为独立补偿行重复追加。
    return lines.join('\n')
  }
  for (const id of ids) {
    const rule = ruleById(id)
    if (rule) lines.push(rule.text)
  }
  return lines.join('\n')
}

/** 别名：返回与 buildContractCompensation 相同的更正文本。 */
export const contractCompensationText = buildContractCompensation

/** 用 exposure/compile.js 的 compileSection 编译稳定契约 section；只需要 {rules: MOTION_RULES} 形状。
 *  scope 仅 bound/control 会产出文本；enabled:false / rational / 未绑定 / TALK / 分支零产出。 */
export function compileMotionSection(manifestLike, scope = 'bound', opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (!['bound', 'control'].includes(scope)) return ''
  if (o.enabled === false || o.rational === true) return ''
  if (['rational', 'unbound', 'talk', 'branch'].includes(o.scope)) return ''
  const ids = contractEntryIds({ ...o, scope })
  if (!ids.length) return ''
  const manifest = motionManifestLike(manifestLike)
  const ordered = []
  for (const id of ids) {
    // 优先使用调用方 manifest 中的同名条目；对方尚未登记齐全时逐条回退唯一源，绝不静默漏文案。
    const rule = manifest.rules.find((r) => r && r.id === id) || MOTION_RULES.find((r) => r.id === id)
    if (rule) ordered.push(rule)
  }
  if (!ordered.length) return ''
  return compileSection({ rules: ordered }, MOTION_CONTRACT_CHANNEL, { scope })
}
