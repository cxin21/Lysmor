/** 注入段渲染包装唯一源（E6）：fragment/recall/moment/降级提示；数据读取由 section.js / index.js 负责。 */
import { contextText } from '../context.js'
import { RENDER_IDS } from './ids.js'
import { SNAPSHOT_HEAD_PREFIX, SNAPSHOT_FOOTER_PREFIX } from './snapshot.js'
import { compactPersonaAnchor } from './persona.js'
import { stampShort } from '../../timefmt.js'

function charLength(text) {
  return Array.from(String(text == null ? '' : text)).length
}

function cutText(text, maxChars) {
  const s = String(text == null ? '' : text)
  const max = Math.floor(Number(maxChars))
  if (!Number.isFinite(max) || max <= 0) return ''
  const chars = Array.from(s)
  if (chars.length <= max) return s
  if (max === 1) return '…'
  return chars.slice(0, max - 1).join('') + '…'
}

/** R4：把鱼脑 /api/prompt-fragment 渲染成「此刻」注入段；返回 {text, entryIds}。 */
export function renderPromptFragmentWithIds(fragment) {
  if (!fragment || !fragment.ok) return { text: '', entryIds: [] }
  const parts = []
  const ids = []
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id) }
  if (fragment.crisis) { parts.push(String(fragment.crisis)); add(RENDER_IDS.fragment) }
  if (fragment.address) { parts.push(String(fragment.address)); add(RENDER_IDS.fragment) }
  if (fragment.mood) { parts.push('【此刻（只影响语气，绝不复述数值、激素或情绪名）】\n' + String(fragment.mood)); add(RENDER_IDS.fragment) }
  if (fragment.activity) { parts.push(String(fragment.activity)); add(RENDER_IDS.fragment) }
  if (fragment.now && fragment.now.iso) {
    parts.push(contextText('ctx.volatile.fragment-time-anchor', { iso: fragment.now.iso, weekday: String(fragment.now.weekday || '') }, { noAudit: true }))
    add(RENDER_IDS.fragmentTimeAnchor)
  }
  if (fragment.format) { parts.push(String(fragment.format)); add(RENDER_IDS.fragment) }
  return { text: parts.join('\n\n'), entryIds: ids }
}

export function renderPromptFragment(fragment) {
  return renderPromptFragmentWithIds(fragment).text
}

/** R4：把按当前这句话召回的 memory_refs 渲染成注入段；返回 {text, entryIds}。 */
export function renderRecallWithIds(items) {
  const list = Array.isArray(items) ? items.filter(x => x && String(x.text || '').trim()) : []
  const ids = [RENDER_IDS.recall]
  if (!list.length) return { text: '【本轮相关记忆】没有召回到相关记忆（不要编造过去的事）。', entryIds: ids }
  const text = '【本轮相关记忆（按她这句话召回，只作参考，别逐条复述）】\n' +
    list.map(x => {
      const stamp = stampShort(x.createdAt != null ? x.createdAt : x.at)
      return '- ' + (stamp ? '[' + stamp + '] ' : '') + String(x.text).trim()
    }).join('\n')
  return { text, entryIds: ids }
}

export function renderRecall(items) {
  return renderRecallWithIds(items).text
}

function fitSnapshotPoints(snapshot, room) {
  if (!(room > 0)) return ''
  const lines = String(snapshot || '').split('\n').map((l) => l.trim()).filter((l) => l &&
    !l.startsWith(SNAPSHOT_HEAD_PREFIX) && !l.startsWith(SNAPSHOT_FOOTER_PREFIX))
  const out = []
  let used = 0
  for (const line of lines) {
    const sep = out.length > 0 ? 1 : 0
    const remain = room - used - sep
    if (remain <= 0) break
    if (charLength(line) <= remain) {
      out.push(line)
      used += sep + charLength(line)
    } else {
      if (remain > 1) out.push(cutText(line, remain))
      break
    }
  }
  return out.join('\n')
}

/** moment 360 段（fragment 危机/情绪/活动/时间锚/表现约束 + 快照剩余预算）；返回 {text, entryIds}。 */
export function renderMomentSummary(fragment, snapshot, limit) {
  const max = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Number(limit) : 360
  const pick = (v) => (typeof v === 'string' ? v.trim() : '')
  const ids = []
  const add = (id) => { if (id && !ids.includes(id)) ids.push(id) }
  const fr = fragment && fragment.now && fragment.now.iso
    ? renderPromptFragmentWithIds({ ok: true, now: fragment.now })
    : { text: '', entryIds: [] }
  const anchor = fr.text.trim()
  for (const id of fr.entryIds) add(id)
  const pieces = [
    { text: pick(fragment && fragment.crisis), cap: Infinity },
    { text: pick(fragment && fragment.mood), cap: 100 },
    { text: pick(fragment && fragment.activity), cap: 80 },
    { text: anchor, cap: Infinity },
    { text: pick(fragment && fragment.format), cap: 120 },
  ].map((p) => ({ text: p.text, cap: p.cap }))
  if (pieces.some((p) => p.text && p.text !== anchor)) add(RENDER_IDS.fragment)
  for (const p of pieces) {
    if (p.cap !== Infinity && charLength(p.text) > p.cap) p.text = cutText(p.text, p.cap)
  }
  const joinedLen = () => {
    const live = pieces.filter((p) => p.text)
    return live.reduce((n, p) => n + charLength(p.text), 0) + Math.max(0, live.length - 1) * 2
  }
  for (let i = pieces.length - 1; i >= 1 && joinedLen() > max; i--) {
    const p = pieces[i]
    if (!p.text) continue
    const excess = joinedLen() - max
    const keep = charLength(p.text) - excess
    p.text = keep <= 0 ? '' : cutText(p.text, keep)
  }
  const parts = pieces.map((p) => p.text).filter(Boolean)
  let head = parts.join('\n\n')
  if (charLength(head) > max) head = cutText(head, max)
  const remaining = max - charLength(head) - (head ? 2 : 0)
  const snap = fitSnapshotPoints(snapshot, remaining)
  if (snap) {
    head = head ? head + '\n\n' + snap : snap
    add(RENDER_IDS.snapshot)
  }
  if (head) add(RENDER_IDS.moment)
  return { text: head, entryIds: ids }
}

/** 状态摘要超长截断提示（appendVolatile 汇总时使用）。 */
export const TRUNCATED_SUMMARY_SUFFIX = '\n（状态摘要过长已截断）'

/** 非召回类降级提示（此刻状态部分读不到）。 */
export const DEGRADED_STATE_NOTICE = '\n（此刻状态部分读不到：只读状态源未响应；不要虚构缺失的情绪或状态。）'

/** 旧路径 stale 回退提示。 */
export function staleStateNotice(degraded) {
  const raw = String(degraded || '')
  const atIdx = raw.indexOf('@')
  const at = atIdx > 0 ? raw.slice(atIdx + 1) : ''
  const reason = raw.split('@')[0]
  return '\n（此刻状态取自缓存' + (at ? '于 ' + at : '') + '；实时取数不可用：' + reason + '）'
}
