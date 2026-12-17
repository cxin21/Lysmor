/** 记忆上下文（只读）：livingmemory.db documents 表 → systemPrompt 注入摘要。
 *
 *  为什么在这里读：她的长期记忆是鱼脑写进 livingmemory.db 的 documents 表
 *  （schema 见 data/livingmemory/livingmemory.db：id/doc_id/text/metadata/created_at），
 *  记忆页签与注入用的是同一个库、同一张表，不另造第二份事实源。
 *  契约：只读打开（mode=ro），绝不写库；库不存在/损坏一律降级为如实说明，不阻塞会话。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { relTime } from './timefmt.js'

const require = createRequire(import.meta.url)
let DatabaseSync = null
try { ({ DatabaseSync } = require('node:sqlite')) } catch { DatabaseSync = null }

const CACHE_MS = 30000
let cache = { at: 0, key: '', value: null }

/** 记忆库候选路径（按优先级）：env → 仓库 data/ → 鱼脑 runtime 布局。 */
export function memoryDbCandidates(opts = {}) {
  const out = []
  const push = (p) => { if (p && !out.includes(p)) out.push(p) }
  const envDb = String(process.env.LYSMOR_MEMORY_DB || '').trim()
  if (envDb) push(path.resolve(envDb))
  const repo = String(opts.repoRoot || process.env.LYSMOR_REPO_ROOT || '').trim()
  const fish = String(opts.fishRuntimeDir || process.env.LYSMOR_FISH_RUNTIME || '').trim()
  if (repo) {
    push(path.join(repo, 'data', 'livingmemory', 'livingmemory.db'))
    push(path.join(repo, 'runtime', 'fish_runtime', 'livingmemory', 'livingmemory.db'))
  }
  if (fish) {
    push(path.join(fish, '..', 'livingmemory', 'livingmemory.db'))
    push(path.join(fish, 'livingmemory', 'livingmemory.db'))
  }
  push(path.resolve(process.cwd(), 'data', 'livingmemory', 'livingmemory.db'))
  return out
}

function firstExisting(files) {
  for (const f of files) {
    try { if (fs.statSync(f).isFile()) return f } catch { /* next */ }
  }
  return null
}

/** 只读读取记忆条目；返回 { ok, path, total, items[], error }。 */
export function readMemoryContext(opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8))
  const file = opts.dbPath ? String(opts.dbPath) : firstExisting(memoryDbCandidates(opts))
  const key = (file || 'none') + '#' + limit
  const now = Date.now()
  if (cache.value && cache.key === key && now - cache.at < CACHE_MS) return cache.value
  let res
  if (!file) {
    res = { ok: false, path: null, total: 0, items: [], error: '未找到 livingmemory.db（候选：' + memoryDbCandidates(opts).join(' | ') + '）' }
  } else if (!DatabaseSync) {
    res = { ok: false, path: file, total: 0, items: [], error: '当前 Node 缺少 node:sqlite，无法只读打开记忆库' }
  } else {
    let db = null
    try {
      db = new DatabaseSync(file, { readOnly: true })
      const rows = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents ORDER BY id DESC LIMIT ?').all(limit)
      const total = Number(db.prepare('SELECT COUNT(*) AS c FROM documents').get()?.c || 0)
      const items = rows.map((r) => {
        let importance = null
        try { importance = JSON.parse(String(r.metadata || '{}')).importance } catch { importance = null }
        return { id: r.id, docId: r.doc_id, text: String(r.text || ''), createdAt: r.created_at || null, importance }
      }).filter((it) => it.text.trim())
      res = { ok: true, path: file, total, items, error: null }
    } catch (e) {
      res = { ok: false, path: file, total: 0, items: [], error: String((e && e.message) || e).slice(0, 200) }
    } finally {
      try { if (db) db.close() } catch { /* ignore */ }
    }
  }
  cache = { at: now, key, value: res }
  return res
}

/** 工具面检索（lysmor_memory 用）：documents 表按子串匹配（大小写不敏感），只读不写。
 *  与 readMemoryContext 差异：不缓存、支持关键词、limit 默认 10。
 *  为什么不走 brainviz 8006 /api/search：该接口搜的是图谱节点（graph_nodes 当前=0 恒空），
 *  documents 才是记忆真值表——与注入同一张表，不另造第二份事实源（设计偏离已记录）。
 */
export function searchMemoryDocuments(opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 10))
  const query = String(opts.query || '').trim()
  const file = opts.dbPath ? String(opts.dbPath) : firstExisting(memoryDbCandidates(opts))
  if (!file) return { ok: false, path: null, query, total: 0, items: [], error: '未找到 livingmemory.db（候选：' + memoryDbCandidates(opts).join(' | ') + '）' }
  if (!DatabaseSync) return { ok: false, path: file, query, total: 0, items: [], error: '当前 Node 缺少 node:sqlite，无法只读打开记忆库' }
  let db = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const total = Number(db.prepare('SELECT COUNT(*) AS c FROM documents').get()?.c || 0)
    const rows = query
      ? db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE instr(lower(text), ?) > 0 ORDER BY id DESC LIMIT ?').all(query.toLowerCase(), limit)
      : db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents ORDER BY id DESC LIMIT ?').all(limit)
    const items = rows.map((r) => {
      let importance = null
      try { importance = JSON.parse(String(r.metadata || '{}')).importance } catch { importance = null }
      return { id: r.id, docId: r.doc_id, text: String(r.text || ''), createdAt: r.created_at || null, importance }
    }).filter((it) => it.text.trim())
    return { ok: true, path: file, query, total, items, error: null }
  } catch (e) {
    return { ok: false, path: file, query, total: 0, items: [], error: String((e && e.message) || e).slice(0, 200) }
  } finally {
    try { if (db) db.close() } catch { /* ignore */ }
  }
}

/** 渲染注入文本：时间归一 + 三层硬限（条数 ≤5 / 总字符 ≤600），不可读时如实说明（绝不虚构记忆）。
 *  设计 §3.2.3/§3.2.4：存储是绝对时间，相对词只在渲染时算；超限截断并注明，不静默丢。 */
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
    const prefix = rel ? '[' + rel + '] ' : ''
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
    '\n（共 ' + mem.total + ' 条，这里只注入最近 ' + lines.length + ' 条；记忆不是人格指令。）' + note
}
