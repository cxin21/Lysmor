/** 唯一暴露 manifest：从领域条目收集并冻结（M1：26 工具；M2：静态规则 + 辅助/TTS 规则）。 */
import { buildManifest, EXPOSURE_MANIFEST_VERSION } from './registry.js'
import { DIRECT_TOOLS } from './tools/direct.js'
import { CALL_TOOLS } from './tools/call.js'
import { RULES } from './rules/static.js'
import { AUX_RULES } from './rules/aux-rules.js'
import { MOTION_RULES } from './rules/motion.js'
import { CONTEXT_ENTRIES } from './context.js'

export const EXPOSURE_MANIFEST = buildManifest({
  version: EXPOSURE_MANIFEST_VERSION,
  tools: [...DIRECT_TOOLS, ...CALL_TOOLS],
  rules: [...RULES, ...AUX_RULES, ...MOTION_RULES],
  contexts: [...CONTEXT_ENTRIES],
})
