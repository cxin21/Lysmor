/** 记忆上下文（只读）：livingmemory.db documents 表 → systemPrompt 注入摘要。
 *
 *  契约：只读打开（mode=ro），绝不写库；库不存在/损坏一律降级为如实说明，不阻塞会话。
 *  2026-12-19 升级：不再无脑取最新 N 条，而是按「重要度 + 时间新近 + 来源持久性（语义记忆/事实/偏好/置顶）」综合挑选；
 *  支持 FTS5 + 中文内容词匹配检索，缓存 key 随数据库 mtime 失效，避免整合后仍读旧快照。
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

function fileSignature(file) {
  try { const st = fs.statSync(file); return String(st.mtimeMs) + ':' + String(st.size) } catch { return 'none' }
}

function parseMeta(raw) {
  try { const o = JSON.parse(String(raw || '{}')); return o && typeof o === 'object' && !Array.isArray(o) ? o : {} } catch { return {} }
}

function clamp01(v) { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0 }

function parseCreatedMs(createdAt) {
  const s = String(createdAt || '').trim()
  if (!s) return null
  // 严格按本地时间 YYYY-MM-DD HH:MM:SS 解析，避免 ISO 被当本地造成偏差。
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(s)
  if (m) {
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]))
    return Number.isFinite(d.getTime()) ? d.getTime() : null
  }
  const t = Date.parse(s)
  return Number.isFinite(t) ? t : null
}

const DURABLE_SOURCES = new Set(['dsh_memory', 'dsh_fact', 'memory', 'memory_correct', 'profile', 'preference', 'plan', 'event'])
const ACTIVE_SQL = "(json_valid(metadata) = 0 OR COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END, '$.status'), 'active') = 'active')"

/** 单条记忆排序分（0..1）：重要度 0.5 + 新近度 0.3（半衰 30 天）+ 持久来源 0.2。 */
export function scoreMemoryItem(item, now = Date.now()) {
  const importance = clamp01(item && item.importance != null ? item.importance : 0.45)
  const created = parseCreatedMs(item && item.createdAt)
  const ageDays = created == null ? 30 : Math.max(0, (now - created) / 86400000)
  const recency = Math.exp(-ageDays / 30)
  let durability = 0.35
  const md = (item && item.metadata) || {}
  const source = String(md.source || (item && item.source) || '')
  const kind = String(md.kind || (item && item.kind) || '')
  if (md.pinned === true || md.important === true) durability = 1
  else if (DURABLE_SOURCES.has(source) || DURABLE_SOURCES.has(kind)) durability = 1
  else if (kind === 'semantic') durability = 0.9
  const score = 0.5 * importance + 0.3 * recency + 0.2 * durability
  return Math.round(clamp01(score) * 1e6) / 1e6
}

function rowToItem(r) {
  const md = parseMeta(r.metadata)
  const importance = md.importance != null && Number.isFinite(Number(md.importance)) ? Number(md.importance) : null
  const item = {
    id: r.id, docId: r.doc_id, text: String(r.text || ''), createdAt: r.created_at || null,
    importance, source: typeof md.source === 'string' ? md.source : null,
    kind: typeof md.kind === 'string' ? md.kind : null,
    pinned: md.pinned === true, status: typeof md.status === 'string' ? md.status : 'active',
    metadata: md,
  }
  item.score = scoreMemoryItem(item, Date.now())
  return item
}

function isInactive(md) {
  const s = String((md && md.status) || 'active').toLowerCase()
  // 与 memory_writer.active_sql/FTS 对齐：只有空值或 active 才是可召回状态。
  return s !== '' && s !== 'active'
}

/** 只读读取记忆条目；返回 { ok, path, total, items[], error }。 */
export function readMemoryContext(opts = {}) {
  const limit = Math.max(1, Math.min(50, Number(opts.limit) || 8))
  const query = String(opts.query || '').trim()
  const file = opts.dbPath ? String(opts.dbPath) : firstExisting(memoryDbCandidates(opts))
  const key = (file || 'none') + '#' + limit + '#' + query + '#' + (file ? fileSignature(file) : '')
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
      if (query) {
        // 检索必须覆盖全库，而不是先截最新 500 行：早期中等重要度的记忆也要能被问到。
        const sr = searchMemoryDocuments(Object.assign({}, opts, { dbPath: file, limit: 50 }))
        res = sr.ok ? { ok: true, path: file, total: sr.total, items: sr.items.slice(0, limit), error: null }
          : { ok: false, path: file, total: 0, items: [], error: sr.error }
      } else {
        db = new DatabaseSync(file, { readOnly: true })
        const total = Number(db.prepare('SELECT COUNT(*) AS c FROM documents').get()?.c || 0)
        const recent = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE ' + ACTIVE_SQL + ' ORDER BY id DESC LIMIT 500').all()
        // 不能只取最新 500 行再评分：早期 pinned/高重要度事实会被新闲聊挤出候选。额外并入重要条目后按 id 去重。
        let important = []
        try {
          important = db.prepare("SELECT id, doc_id, text, metadata, created_at FROM documents WHERE json_valid(metadata) AND (json_extract(metadata, '$.pinned') = 1 OR json_extract(metadata, '$.importance') >= 0.8) AND " + ACTIVE_SQL + " ORDER BY id DESC LIMIT 300").all()
        } catch { important = [] }
        const seenIds = new Set()
        const rows = important.concat(recent).filter((r) => { if (seenIds.has(r.id)) return false; seenIds.add(r.id); return true })
        let items = rows.map(rowToItem).filter((it) => it.text.trim() && !isInactive(it.metadata))
        items.sort((a, b) => (b.score - a.score) || (b.id - a.id))
        res = { ok: true, path: file, total, items: items.slice(0, limit), error: null }
      }
    } catch (e) {
      res = { ok: false, path: file, total: 0, items: [], error: String((e && e.message) || e).slice(0, 200) }
    } finally {
      try { if (db) db.close() } catch { /* ignore */ }
    }
  }
  cache = { at: now, key, value: res }
  return res
}

/** 中文/英文内容词拆解（供检索与排序）：CJK 取整段与 2~4 字窗口，英文数字按词。 */
export function queryTerms(query, maxTerms = 12) {
  const s = String(query || '').trim()
  if (!s) return []
  const out = []
  const seen = new Set()
  const push = (t) => { if (t && !seen.has(t) && out.length < maxTerms) { seen.add(t); out.push(t) } }
  for (const m of s.matchAll(/[\u4e00-\u9fff]+|[A-Za-z0-9_]+/g)) {
    const run = m[0]
    if (/^[A-Za-z0-9_]+$/.test(run)) { if (run.length >= 2) push(run.toLowerCase()); continue }
    push(run)
    for (const k of [4, 3, 2]) {
      // 长中文串不拆 2 字窗口：否则「绝不存在的词」这类无意义查询会用「在的」等常见二连字命中无关记忆，
      // 造成检索假阳性。短串（≤4）才保留 2 字窗口（如「面试」）。
      if (run.length >= 5 && k === 2) continue
      if (run.length < k) continue
      for (let i = 0; i <= run.length - k; i++) push(run.slice(i, i + k))
    }
  }
  return out
}

/** 工具面检索（lysmor_memory 用）：documents 表只读 FTS5/子串/内容词匹配 + 重要度与新近综合排序。
 *  与 readMemoryContext 差异：不缓存、支持关键词、limit 默认 10；只读不写。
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
    if (!query) {
      const rows = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE ' + ACTIVE_SQL + ' ORDER BY id DESC LIMIT ?').all(limit)
      const items = rows.map(rowToItem).filter((it) => it.text.trim() && !isInactive(it.metadata))
      return { ok: true, path: file, query, total, items, error: null }
    }
    const q = query.toLowerCase()
    const terms = queryTerms(query)
    const candidates = new Map()
    // 1) FTS5（表存在时；语法错误/缺少表不失败，退回子串与内容词匹配）。
    try {
      const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='livingmemory_memories_fts' LIMIT 1").get()
      if (hasFts) {
        const phrase = '"' + query.replace(/"/g, '""') + '"'
        const rows = db.prepare('SELECT doc_id, content FROM livingmemory_memories_fts WHERE livingmemory_memories_fts MATCH ? LIMIT 60').all(phrase)
        for (const r of rows) candidates.set(String(r.doc_id), { docId: String(r.doc_id), bonus: 0.9, text: String(r.content || '') })
      }
    } catch { /* FTS 查询失败降级 */ }
    // 2) 子串匹配（精确包含，中文短词/无分词库最稳）。
    const subRows = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE instr(lower(text), ?) > 0 AND ' + ACTIVE_SQL + ' ORDER BY id DESC LIMIT 80').all(q)
    for (const r of subRows) {
      const prev = candidates.get(String(r.doc_id))
      candidates.set(String(r.doc_id), { docId: String(r.doc_id), bonus: Math.max(1, prev ? prev.bonus : 0), row: r })
    }
    // 3) 内容词匹配（问句/多词查询；逐词 LIKE，按命中词数与长度打分）。
    if (candidates.size < limit * 2 && terms.length) {
      const stmt = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE instr(lower(text), ?) > 0 AND ' + ACTIVE_SQL + ' ORDER BY id DESC LIMIT 60')
      for (const t of terms) {
        if (t.length < 2) continue
        let rows = []
        try { rows = stmt.all(t.toLowerCase()) } catch { rows = [] }
        for (const r of rows) {
          const id = String(r.doc_id)
          const prev = candidates.get(id)
          const score = Math.min(0.75, 0.25 + 0.03 * t.length)
          candidates.set(id, { docId: id, bonus: Math.max(score, prev ? prev.bonus : 0), row: r })
        }
      }
    }
    // 补齐完整行（FTS 只返回 doc_id/content）。
    const getRow = db.prepare('SELECT id, doc_id, text, metadata, created_at FROM documents WHERE doc_id = ? LIMIT 1')
    const items = []
    for (const [docId, c] of candidates) {
      let row = c.row
      if (!row) { try { row = getRow.get(docId) } catch { row = null } }
      if (!row) continue
      const item = rowToItem(row)
      if (!item.text.trim() || isInactive(item.metadata)) continue
      item.score = Math.round((clamp01(c.bonus) * 0.7 + item.score * 0.3) * 1e6) / 1e6
      items.push(item)
    }
    items.sort((a, b) => (b.score - a.score) || (b.id - a.id))
    return { ok: true, path: file, query, total, items: items.slice(0, limit), error: null }
  } catch (e) {
    return { ok: false, path: file, query, total: 0, items: [], error: String((e && e.message) || e).slice(0, 200) }
  } finally {
    try { if (db) db.close() } catch { /* ignore */ }
  }
}

/** 渲染注入文本：时间归一 + 三层硬限（条数 ≤5 / 总字符 ≤600），不可读时如实说明（绝不虚构记忆）。 */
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
