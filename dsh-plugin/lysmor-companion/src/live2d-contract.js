/** Live2D 动作契约 / 相位 / 开关补偿的纯函数门面（无 IO、无定时器、不读时钟）。
 *  设计：docs/design-live2d-free-motion-2026-12-19.md §7.2–7.4、§13 P5、§16.4。
 *  唯一文案源在 src/exposure/rules/motion.js；本模块只做纯装配与重导出，便于宿主接线与审计。
 */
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
  MOTION_PHASE_NAMES,
  MOTION_PHASE_MAX_CHARS,
} from './exposure/rules/motion.js'

export {
  stableContractText,
  buildMotionContract,
  contractEntryIds,
  buildPhaseText,
  phaseEntryIds,
  buildContractCompensation,
  contractCompensationText,
  compensationEntryIds,
  compileMotionSection,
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
  MOTION_PHASE_NAMES,
  MOTION_PHASE_MAX_CHARS,
}

/** 供宿主做 E-01 快照的稳定开关签名（只含有效能力位，不含文本/用户数据）。 */
export function contractFlags(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const rational = o.rational === true || o.scope === 'rational'
  const scope = typeof o.scope === 'string' && o.scope ? o.scope : (rational ? 'rational' : 'bound')
  const active = o.enabled !== false && o.bound !== false && !rational && !['rational', 'unbound', 'talk', 'branch'].includes(scope)
  return {
    active,
    enabled: o.enabled !== false,
    rational,
    scope,
    freeMotion: active && o.freeMotion === true,
    inlineMarkers: active && o.inlineMarkers === true,
  }
}
