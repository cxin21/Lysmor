/** DSH 运行时写入适配器（M4 唯一出口）：agent 收件箱与 decision.messages 的直接写入集中在此，
 *  index/section/budget 等业务模块只调用语义函数；静态门禁禁止在 adapters/ 之外手写这些旁路。 */

export function injectAgentMessage(agent, message) {
  if (!agent || typeof agent.inject !== 'function' || !message) return undefined
  try { return agent.inject(message) } catch { return undefined }
}

export function hasDecisionMessage(decision, id) {
  if (!decision || !Array.isArray(decision.messages) || !id) return false
  return decision.messages.some((m) => m && m.id === id)
}

export function upsertDecisionMessage(decision, message) {
  if (!decision || !message) return false
  if (!Array.isArray(decision.messages)) decision.messages = []
  const id = message.id
  const idx = id ? decision.messages.findIndex((m) => m && m.id === id) : -1
  if (idx >= 0) decision.messages[idx] = message
  else decision.messages.push(message)
  return true
}
