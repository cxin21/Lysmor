/** 通话线/来源摘要的模型可见包装唯一源（E6）。 */
export const TALK_USER_PREFIX = '用户：'
export const TALK_ASSISTANT_PREFIX = 'Lys：'

/** TALK lane 发送给模型的 user 文本包装（system + 用户：text）。 */
export function wrapTalkUserMessage(system, userText) {
  const s = typeof system === 'string' ? system : ''
  const u = typeof userText === 'string' ? userText : String(userText == null ? '' : userText)
  return s + '\n\n' + TALK_USER_PREFIX + u
}

/** 来源会话最近窗口 → origin brief 行（用户：/Lys： + 截断 300）。 */
export function formatOriginBriefWindow(windowItems) {
  const win = Array.isArray(windowItems) ? windowItems : []
  return win.slice(-6).map(function (m) {
    const prefix = m && m.role === 'user' ? TALK_USER_PREFIX : TALK_ASSISTANT_PREFIX
    return prefix + String((m && m.text) || '').slice(0, 300)
  }).join('\n')
}
