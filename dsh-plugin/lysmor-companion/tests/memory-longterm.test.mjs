/** 长期记忆只读层：综合排序、FTS/子串/内容词检索、归档过滤与 mtime 缓存失效。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { readMemoryContext, searchMemoryDocuments, renderMemoryContext, scoreMemoryItem } from '../src/memory.js'

const require = createRequire(import.meta.url)
let DatabaseSync = null
try { ({ DatabaseSync } = require('node:sqlite')) } catch { DatabaseSync = null }

function makeDb(dir) {
  const file = path.join(dir, 'livingmemory.db')
  const db = new DatabaseSync(file)
  db.exec('CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)')
  db.exec("CREATE VIRTUAL TABLE livingmemory_memories_fts USING fts5(doc_id UNINDEXED, content)")
  const ins = db.prepare('INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)')
  const fts = db.prepare('INSERT INTO livingmemory_memories_fts (doc_id, content) VALUES (?,?)')
  const add = (docId, text, md, created) => {
    ins.run(docId, text, JSON.stringify(md), created)
    if (md.status !== 'archived' && md.status !== 'deleted') fts.run(docId, text)
  }
  add('fact-profile', '我：我叫小明，我最喜欢吃苹果。', { source: 'dsh_memory', kind: 'profile', importance: 0.9, pinned: true, status: 'active' }, '2026-11-01 10:00:00')
  add('fact-pref', '我：我最喜欢喝热可可。', { source: 'dsh_memory', kind: 'preference', importance: 0.82, status: 'active' }, '2026-12-17 20:00:00')
  add('raw-recent', '我：今天有点累\n她：那早点歇着', { source: 'dsh_turn', importance: 0.45, status: 'active' }, '2026-12-18 22:00:00')
  add('raw-old', '我：普通的一天', { source: 'dsh_turn', importance: 0.45, status: 'active' }, '2026-06-01 09:00:00')
  add('archived-secret', '我：这是一条已经归档的秘密', { source: 'dsh_memory', importance: 1.0, status: 'archived', pinned: true }, '2026-12-18 23:00:00')
  add('forgotten-secret', '我：这是一条已经删除的秘密', { source: 'dsh_memory', importance: 1.0, status: 'deleted', pinned: true }, '2026-12-18 23:01:00')
  for (let i = 0; i < 5; i++) add('misc-' + i, '我：闲聊第' + i + '条', { source: 'dsh_turn', importance: 0.4, status: 'active' }, '2026-12-' + String(10 + i) + ' 12:00:00')
  return { file, db, add }
}

test('readMemoryContext：重要/持久事实优先于普通最近闲聊，归档/删除条目不注入', () => {
  if (!DatabaseSync) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mem-'))
  const { file, db, add } = makeDb(dir)
  try {
    const r = readMemoryContext({ dbPath: file, limit: 8 })
    assert.equal(r.ok, true, r.error)
    assert.equal(r.total, 11)
    assert.equal(r.items.length, 8)
    const top = r.items.slice(0, 3).map((it) => it.text).join('\n')
    assert.match(r.items[0].text, /热可可/, '新近的高价值偏好应排最前')
    assert.match(top, /小明/, '旧但重要的个人资料事实仍应进入头部，不被最近闲聊挤掉')
    assert.equal(r.items.some((it) => /归档的秘密|删除的秘密/.test(it.text)), false, '归档/删除/遗忘条目不得注入')
    assert.ok(r.items.every((it) => it.score > 0))
    const rendered = renderMemoryContext(r)
    assert.match(rendered, /她记得的事/)
    assert.match(rendered, /共 11 条/)
    assert.equal(rendered.includes('归档的秘密'), false)
    // 缓存失效：新增更高分事实后 bump mtime，再读应看到新条目
    add('fact-new', '我：我的生日是十月一日。', { source: 'dsh_memory', kind: 'profile', importance: 0.95, pinned: true, status: 'active' }, '2026-12-19 08:00:00')
    const st = fs.statSync(file); const t = new Date(st.mtimeMs + 2000); fs.utimesSync(file, t, t)
    const r2 = readMemoryContext({ dbPath: file, limit: 8 })
    assert.ok(r2.items.some((it) => /生日/.test(it.text)), 'mtime 变化必须让缓存失效')
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('searchMemoryDocuments：精确子串与 FTS 均命中；无意义长串不因常见 2 字窗口产生假阳性', () => {
  if (!DatabaseSync) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mem-'))
  const { file, db } = makeDb(dir)
  try {
    const hit = searchMemoryDocuments({ dbPath: file, query: '苹果' })
    assert.equal(hit.ok, true, hit.error)
    assert.ok(hit.items.length >= 1 && /苹果/.test(hit.items[0].text))
    const hit2 = searchMemoryDocuments({ dbPath: file, query: '小明' })
    assert.ok(hit2.items.some((it) => /我叫小明/.test(it.text)))
    const miss = searchMemoryDocuments({ dbPath: file, query: '绝不存在的词xyzzy' })
    assert.equal(miss.ok, true); assert.equal(miss.items.length, 0, '不得假阳性命中：' + JSON.stringify(miss.items.map((x) => x.text)))
    const noq = searchMemoryDocuments({ dbPath: file, limit: 3 })
    assert.equal(noq.items.length, 3)
    assert.ok(noq.items.every((it) => it.status === 'active'))
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('scoreMemoryItem：重要度、持久来源、pinned 高于普通最近条目；缺时间按中性衰减', () => {
  const now = new Date(2026, 11, 19, 9, 0, 0).getTime()
  const durable = scoreMemoryItem({ text: 'x', createdAt: '2026-11-01 10:00:00', importance: 0.9, metadata: { pinned: true, source: 'dsh_memory' } }, now)
  const rawRecent = scoreMemoryItem({ text: 'y', createdAt: '2026-12-18 22:00:00', importance: 0.45, metadata: { source: 'dsh_turn' } }, now)
  assert.ok(durable > rawRecent, durable + ' <= ' + rawRecent)
  assert.ok(Number.isFinite(scoreMemoryItem({ text: 'z' }, now)))
})

test('readMemoryContext 超过 500 行：早期 pinned/高重要事实仍进入候选，不被新闲聊挤出', () => {
  if (!DatabaseSync) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mem-'))
  const file = path.join(dir, 'livingmemory.db')
  const db = new DatabaseSync(file)
  try {
    db.exec('CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)')
    const ins = db.prepare('INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)')
    ins.run('pinned-old', '我：我的核心资料是早期写入且被置顶的。', JSON.stringify({ source: 'dsh_memory', kind: 'profile', importance: 0.95, pinned: true, status: 'active' }), '2020-01-01 00:00:00')
    db.exec('BEGIN')
    for (let i = 0; i < 520; i++) ins.run('recent-' + i, '我：最近普通闲聊第' + i + '条', JSON.stringify({ source: 'dsh_turn', importance: 0.45, status: 'active' }), '2026-12-18 22:00:00')
    db.exec('COMMIT')
    const r = readMemoryContext({ dbPath: file, limit: 8 })
    assert.equal(r.ok, true, r.error)
    assert.equal(r.total, 521)
    assert.ok(r.items.some((it) => /核心资料/.test(it.text)), '早期 pinned 事实不能被 LIMIT 500 截掉：' + JSON.stringify(r.items.map((x) => x.text)))
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})

test('readMemoryContext(query) 覆盖全库；非 active 行不占限额也不被召回', () => {
  if (!DatabaseSync) return
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mem-'))
  const file = path.join(dir, 'livingmemory.db')
  const db = new DatabaseSync(file)
  try {
    db.exec('CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)')
    const ins = db.prepare('INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)')
    ins.run('old-mid', '我：我记得那只独角兽玩偶。', JSON.stringify({ source: 'dsh_turn', importance: 0.7, status: 'active' }), '2026-01-01 09:00:00')
    db.exec('BEGIN')
    for (let i = 0; i < 520; i++) ins.run('recent-' + i, '我：最近普通闲聊第' + i + '条', JSON.stringify({ source: 'dsh_turn', importance: 0.45, status: 'active' }), '2026-12-18 22:00:00')
    ins.run('newest-archived', '我：已归档的新条目', JSON.stringify({ status: 'archived', source: 'dsh_memory', importance: 0.9 }), '2026-12-19 08:00:00')
    db.exec('COMMIT')
    ins.run('newest-duplicate', '我：重复条目不召回', JSON.stringify({ status: 'duplicate', source: 'dsh_turn' }), '2026-12-19 09:00:00')
    const found = readMemoryContext({ dbPath: file, query: '独角兽', limit: 5 })
    assert.equal(found.ok, true, found.error)
    assert.ok(found.items.some((it) => /独角兽/.test(it.text)), '旧的中等重要度记忆必须能通过查询被召回')
    const hit = searchMemoryDocuments({ dbPath: file, query: '重复条目' })
    assert.equal(hit.items.length, 0, 'duplicate 状态不得被召回')
    const noq = searchMemoryDocuments({ dbPath: file, limit: 1 })
    assert.equal(noq.items.length, 1)
    assert.equal(noq.items[0].docId, 'recent-519', '非 active 的新行不得占用 LIMIT')
  } finally { db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
})
