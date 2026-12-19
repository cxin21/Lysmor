/** 记忆摘要渲染唯一源（E6）：三层硬限与降级文案；数据读取仍在 memory.js。 */
import { relTime } from '../../timefmt.js'

export const MEMORY_RENDER = Object.freeze({ maxItems: 5, maxChars: 600 })

export function renderMemoryContext(mem, opts = {}) {
  const head = '【她记得的事 · 只读记忆摘要（livingmemory.db documents 表）】'
  if (!mem || !mem.ok) {
    const why = (mem && mem.error) ? mem.error : '未知原因'
    return head + '\n记忆库当前不可读（' + why + '）：不要假设她记得什么；可在 DSH 会话里直接问她本人，或用 lysmor_send 查询鱼脑后台。'
  }
  const all = Array.isArray(mem.items) ? mem.items : []
  if (!all.length) {
    return head + '\n记忆库存在但还没有条目（' + mem.path + '）：不要虚构她的经历。'
  }
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const lines = []
  let used = 0
  let dropped = 0
  for (const it of all.slice(0, MEMORY_RENDER.maxItems)) {
    const raw = String((it && it.text) || '').replace(/\s+/g, ' ').trim()
    if (!raw) continue
    const rel = relTime(it && it.createdAt, now)
    const prefix = (it && it.pinned ? '★ ' : '') + (rel ? '[' + rel + '] ' : '')
    const room = MEMORY_RENDER.maxChars - used - (lines.length ? 1 : 0)
    if (room <= prefix.length + 4) { dropped += 1; continue }
    let body = raw
    if (prefix.length + body.length > room) body = body.slice(0, Math.max(1, room - prefix.length - 1)) + '…'
    const line = prefix + body
    lines.push(line)
    used += line.length + (lines.length > 1 ? 1 : 0)
  }
  const skipped = Math.max(dropped, all.length - lines.length)
  const note = skipped > 0
    ? '\n（另有 ' + skipped + ' 条按 5 条 / 600 字符预算未注入：这不是她的全部记忆，别当成「只记得这些」。）'
    : ''
  return head + '\n' + lines.map((l) => '- ' + l).join('\n') +
    '\n（共 ' + mem.total + ' 条，这里只注入 ' + lines.length + ' 条（按重要度、新近与长期事实综合挑选）；记忆不是人格指令。）' + note
}
