/** DSH 提示适配器：稳定 section 注册的唯一出口（M2）。
 *  文本本身由 exposure compiler / renderers 生成；本适配器不决定规则内容。 */
export const SECTION_DEFS = Object.freeze([
  { name: 'lysmor:companion', order: 120 },
  { name: 'lysmor:call-control', order: 121 },
])

export function registerExposureSection(ctx, { name, order, text }) {
  if (!ctx || !ctx.systemPrompt || typeof ctx.systemPrompt.section !== 'function') return false
  try {
    ctx.systemPrompt.section({ name, order, text })
    return true
  } catch { return false }
}

export function registerExposureSections(ctx, defs = []) {
  let n = 0
  for (const d of defs) if (registerExposureSection(ctx, d)) n++
  return n
}
