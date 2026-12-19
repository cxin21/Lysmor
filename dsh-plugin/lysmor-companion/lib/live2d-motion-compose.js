/** P5 运动上下文拼装纯函数：只处理文本/预算，不读 IO。
 *  优先级：时间敏感的相位/契约尾提示（完整保留，除非自身超过 cap）→ 基础摘要保底份额 → 契约补偿压缩。
 *  任何截断段带省略号，总长 ≤ cap。 */
export function composeMotionText(baseText, parts = {}, limit) {
  const compText = String(parts.compText || '')
  const tailText = String(parts.tailText || '')
  const compIds = Array.isArray(parts.compIds) ? parts.compIds : []
  const tailIds = Array.isArray(parts.tailIds) ? parts.tailIds : []
  if (!compText && !tailText) return { text: String(baseText || ''), entryIds: [] }
  const cap = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.floor(Number(limit)) : 1500
  const tailPart = tailText.slice(0, Math.max(0, cap))
  const tailTruncated = tailPart.length < tailText.length
  const availForBaseComp = Math.max(0, cap - tailPart.length - (tailPart ? 2 : 0))
  const origBase = String(baseText || '')
  const reserveBase = compText ? Math.min(origBase.length, Math.floor(availForBaseComp * 0.4)) : origBase.length
  const baseCap = Math.min(origBase.length, reserveBase, availForBaseComp)
  let basePart = origBase
  let baseTruncated = false
  if (origBase.length > baseCap) {
    baseTruncated = true
    basePart = baseCap >= 2 ? origBase.slice(0, baseCap - 1) + '…' : (baseCap === 1 ? origBase.slice(0, 1) : '')
  }
  let compPart = ''
  if (compText) {
    const availForComp = Math.max(0, availForBaseComp - basePart.length - (basePart ? 2 : 0))
    if (availForComp >= compText.length) compPart = compText
    else if (availForComp >= 2) compPart = compText.slice(0, availForComp - 1) + '…'
    else if (availForComp === 1) compPart = compText.slice(0, 1)
  }
  const compTruncated = compPart !== compText
  const add = [compPart, tailPart].filter(Boolean).join('\n\n')
  const text = basePart ? (add ? basePart + '\n\n' + add : basePart) : add
  return {
    text,
    entryIds: [...compIds, ...tailIds],
    truncated: { comp: compTruncated, tail: tailTruncated, base: baseTruncated },
  }
}
