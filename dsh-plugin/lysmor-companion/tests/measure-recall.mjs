// 召回正确率实测（契约档 + captain 档），真实 memory_recall 路径，不 mock。
//   cd dsh-plugin/lysmor-companion && node tests/measure-recall.mjs
// 产出：tests/evidence/recall/{corpus.json,queries-contract.json,queries-captain.json,raw-*.json,recall-results.json}
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { CAPTAIN_GROUPS } from './recall-queries-captain.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(here, '..');
const repoRoot = path.resolve(pluginRoot, '..', '..');
const liveDb = path.join(repoRoot, 'data', 'livingmemory', 'livingmemory.db');
const kdir = path.join(repoRoot, 'runtime', 'fish_runtime', 'lifekernel');
const outDir = path.join(here, 'evidence', 'recall');
fs.mkdirSync(outDir, { recursive: true });

const sha = (s, n) => crypto.createHash('sha1').update(s).digest('hex').slice(0, n || 12);
const norm = (s) => String(s).replace(/\s+/g, ' ').trim();

// ---------- 语料：仓库文档段落 + 线上 15 条真实聊天 ----------
const DOC_FILES = [
  ...fs.readdirSync(path.join(repoRoot, 'docs')).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f),
  'README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'AGENTS.md',
];

function segments(text) {
  return String(text).split(/\n\s*\n/).map((s) => s.trim())
    .filter((s) => s.length >= 60 && s.length <= 1200);
}

const corpus = [];
const seenSeg = new Set();
for (const rel of DOC_FILES) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) continue;
  const text = fs.readFileSync(full, 'utf8');
  segments(text).forEach((seg, i) => {
    const body = norm(seg);
    if (seenSeg.has(body)) return;
    seenSeg.add(body);
    corpus.push({ docId: 'doc:' + sha(body), kind: 'doc', source: rel, segIndex: i, text: body });
  });
}

const liveCon = new DatabaseSync(liveDb, { readOnly: true });
const chatRows = liveCon.prepare('SELECT doc_id, text, metadata, created_at FROM documents ORDER BY id').all();
liveCon.close();
const chatDocs = chatRows.map((r) => ({
  docId: String(r.doc_id), kind: 'chat', source: 'data/livingmemory/livingmemory.db',
  text: String(r.text), metadata: String(r.metadata), createdAt: String(r.created_at),
}));
const allDocs = corpus.concat(chatDocs);

// ---------- scratch 库（绝不写线上库） ----------
const scratchDb = path.join(outDir, 'scratch-livingmemory.db');
fs.rmSync(scratchDb, { force: true });
const db = new DatabaseSync(scratchDb);
db.exec([
  'CREATE TABLE documents(id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT);',
  'CREATE TABLE memory_atoms(id INTEGER PRIMARY KEY AUTOINCREMENT, atom_id TEXT UNIQUE, text TEXT, doc_id TEXT, created_at TEXT);',
  'CREATE TABLE graph_nodes(id INTEGER PRIMARY KEY AUTOINCREMENT, node_type TEXT, node_value TEXT, canonical_value TEXT, metadata TEXT);',
  'CREATE TABLE graph_edges(id INTEGER PRIMARY KEY AUTOINCREMENT, source_node_id INTEGER, target_node_id INTEGER, relation_type TEXT, weight REAL, status TEXT);',
  'CREATE VIRTUAL TABLE livingmemory_memories_fts USING fts5(content, doc_id UNINDEXED);',
  'CREATE VIRTUAL TABLE livingmemory_graph_entries_fts USING fts5(content, entry_id UNINDEXED);',
  'CREATE VIRTUAL TABLE memory_atoms_fts USING fts5(content, atom_id UNINDEXED);',
].join('\n'));
const insDoc = db.prepare('INSERT INTO documents(doc_id, text, metadata, created_at) VALUES(?,?,?,?)');
const insFts = db.prepare('INSERT INTO livingmemory_memories_fts(content, doc_id) VALUES(?,?)');
db.exec('BEGIN');
for (const d of allDocs) {
  const meta = d.metadata || JSON.stringify({ source: 'docs_segment', file: d.source });
  const at = d.createdAt || '2026-12-14 00:00:00';
  insDoc.run(d.docId, d.text, meta, at);
  insFts.run(d.text, d.docId);
}
db.exec('COMMIT');
const scratchCount = db.prepare('SELECT COUNT(*) AS n FROM documents').get().n;
db.close();

const byDocId = new Map(allDocs.map((d) => [d.docId, d]));
const occ = (sub) => allDocs.filter((d) => d.text.includes(sub)).length;

// ---------- 契约档查询集：长句 / 中文短词 / 英文 / 同义改写 ----------
const docOnly = corpus;
const queriesContract = [];
function pushQ(list, q, type, expect, source) {
  list.push({ id: 'q' + (list.length + 1), q, type, expect, source, rule: 'literal' });
}

// 1) 长句：每 3 条文档取一条，切片 24 字，要求全库唯一
let picked = 0;
for (let i = 0; i < docOnly.length; i += 3) {
  const d = docOnly[i];
  const t = d.text;
  if (t.length < 30) continue;
  let win = null;
  for (let off = 0; off + 24 <= t.length; off += 4) {
    const cand = t.slice(off, off + 24).trim();
    if (cand.length >= 20 && occ(cand) === 1) { win = cand; break; }
  }
  if (!win) continue;
  pushQ(queriesContract, win, 'long', [d.docId], d.source);
  picked++;
}

// 2) 中文短词：3 字窗口，全库唯一
const shortStop = new Set('的了是在有和就都也不很个这那要会能还我你他她'.split(''));
for (let i = 0; i < docOnly.length; i += 7) {
  const d = docOnly[i];
  const runs = d.text.match(/[\u4e00-\u9fff]{3,}/g) || [];
  let win = null;
  for (const run of runs) {
    for (let off = 0; off + 3 <= run.length; off++) {
      const cand = run.slice(off, off + 3);
      if ([...cand].some((ch) => shortStop.has(ch))) continue;
      if (occ(cand) === 1) { win = cand; break; }
    }
    if (win) break;
  }
  if (!win) continue;
  pushQ(queriesContract, win, 'short', [d.docId], d.source);
}

// 3) 英文：ASCII 占比高的段落里取 4 词连续短语，全库唯一
for (let i = 0; i < docOnly.length && queriesContract.filter((q) => q.type === 'english').length < 15; i++) {
  const d = docOnly[i];
  const ascii = (d.text.match(/[A-Za-z ]/g) || []).length / d.text.length;
  if (ascii < 0.55) continue;
  const words = d.text.match(/[A-Za-z][A-Za-z-]{2,}/g) || [];
  let win = null;
  for (let len = 6; len >= 3 && !win; len--) {
    for (let k = 0; k + len <= words.length; k++) {
      const cand = words.slice(k, k + len).join(' ');
      if (cand.length >= 12 && occ(cand) === 1) { win = cand; break; }
    }
  }
  if (!win) continue;
  pushQ(queriesContract, win, 'english', [d.docId], d.source);
}

// 4) 同义改写：取 captain 档里指向真实聊天记忆的改写问句（这些聊天也在 scratch 语料里）
const chatDocIds = (docText) => allDocs.filter((d) => norm(d.text) === norm(docText)).map((d) => d.docId);
for (const g of CAPTAIN_GROUPS) {
  const ids = chatDocIds(g.docText);
  for (const [q, type] of g.queries) {
    if (type !== 'paraphrase') continue;
    if (ids.length === 0) continue;
    queriesContract.push({ id: 'q' + (queriesContract.length + 1), q, type: 'paraphrase', expect: ids, source: g.key, rule: 'expect' });
  }
}
if (queriesContract.length < 100) console.log('WARN 契约档查询不足 100:', queriesContract.length);

// ---------- captain 档查询集：线上 15 条真实记忆（12 组唯一文本） ----------
const queriesCaptain = [];
for (const g of CAPTAIN_GROUPS) {
  const ids = chatDocIds(g.docText);
  if (ids.length === 0) { console.log('WARN 记忆未找到:', g.key); continue; }
  for (const [q, type] of g.queries) {
    queriesCaptain.push({
      id: 'c' + (queriesCaptain.length + 1), q, type, expect: ids, source: g.key,
      rule: type === 'paraphrase' ? 'expect' : 'literal',
    });
  }
}

// ---------- 跑真实 Python 召回 ----------
function runEval(label, dbPath, queries, docCount) {
  const jobPath = path.join(outDir, 'job-' + label + '.json');
  const rawPath = path.join(outDir, 'raw-' + label + '.json');
  fs.writeFileSync(jobPath, JSON.stringify({ lifekernel_dir: kdir, db: dbPath, docCount, modes: ['hybrid', 'fts', 'chain'], queries }, null, 1), 'utf8');
  execFileSync('py', ['-3', path.join(here, 'recall_eval.py'), jobPath, rawPath], {
    cwd: pluginRoot, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  return JSON.parse(fs.readFileSync(rawPath, 'utf8'));
}

// chain 模式返回的是文本（无 doc_id），按文本比对 ground truth 文档
function gradeChain(queries, rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const perType = {};
  const failures = [];
  let hits = 0;
  for (const q of queries) {
    const row = byId.get(q.id) || { gotTexts: [] };
    const gotNorm = (row.gotTexts || []).map(norm);
    const expectDocs = q.expect.map((id) => byDocId.get(id)).filter(Boolean).map((d) => norm(d.text));
    const ok = gotNorm.some((g) => expectDocs.some((d) => g === d || (d.length >= 60 && g.startsWith(d.slice(0, 60))) || d.startsWith(g.slice(0, 60)))
      || (q.rule === 'literal' && g.includes(norm(q.q))));
    if (ok) hits++;
    else failures.push({ id: q.id, q: q.q, type: q.type, source: q.source, expect: q.expect, got: (row.gotTexts || []).map((t) => t.slice(0, 80)), error: row.error || null });
    const t = perType[q.type] || (perType[q.type] = { total: 0, hits: 0 });
    t.total++; if (ok) t.hits++;
  }
  return { total: queries.length, hits, rate: queries.length ? hits / queries.length : 0, perType, failures };
}

function grade(queries, rows) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const perType = {};
  const failures = [];
  let hits = 0;
  for (const q of queries) {
    const row = byId.get(q.id) || { got: [] };
    // hybrid 模式的 id 带 memory:/graph:/atom: 前缀；fts 模式直接是 doc_id。两种都要认。
    const gotIds = (row.got || []).map((g) => String(g.id).replace(/^(memory|graph|atom):/, ''));
    const ok = gotIds.some((id) => {
      if (q.expect.includes(id)) return true;
      if (q.rule !== 'literal') return false;
      const doc = byDocId.get(id);
      return doc ? norm(doc.text).includes(norm(q.q)) : false;
    });
    if (ok) hits++;
    else failures.push({ id: q.id, q: q.q, type: q.type, source: q.source, expect: q.expect, got: gotIds, error: row.error || null });
    const t = perType[q.type] || (perType[q.type] = { total: 0, hits: 0 });
    t.total++; if (ok) t.hits++;
  }
  return { total: queries.length, hits, rate: queries.length ? hits / queries.length : 0, perType, failures };
}

function summarize(label, docCount, ev) {
  const out = { label, docCount, randomBaselineTop5: 5 / docCount, modes: {} };
  for (const mode of Object.keys(ev.providers)) {
    const rows = ev.providers[mode];
    if (!Array.isArray(rows)) { out.modes[mode] = rows; continue; }
    const qs = label === 'captain' ? queriesCaptain : queriesContract;
    out.modes[mode] = mode === 'chain' ? gradeChain(qs, rows) : grade(qs, rows);
  }
  return out;
}

const results = { generatedAt: new Date().toISOString(), liveDb, scratchDb, corpusSize: allDocs.length, scratchCount, tiers: {} };

const evContract = runEval('contract', scratchDb, queriesContract, scratchCount);
results.tiers.contract = summarize('contract', scratchCount, evContract);

const evCaptain = runEval('captain', liveDb, queriesCaptain, chatDocs.length);
results.tiers.captain = summarize('captain', chatDocs.length, evCaptain);

fs.writeFileSync(path.join(outDir, 'corpus.json'), JSON.stringify({ count: allDocs.length, docs: allDocs.map((d) => ({ docId: d.docId, kind: d.kind, source: d.source, length: d.text.length })) }, null, 1), 'utf8');
fs.writeFileSync(path.join(outDir, 'queries-contract.json'), JSON.stringify({ count: queriesContract.length, queries: queriesContract }, null, 1), 'utf8');
fs.writeFileSync(path.join(outDir, 'queries-captain.json'), JSON.stringify({ count: queriesCaptain.length, queries: queriesCaptain }, null, 1), 'utf8');
fs.writeFileSync(path.join(outDir, 'recall-results.json'), JSON.stringify(results, null, 1), 'utf8');

for (const tier of ['contract', 'captain']) {
  const t = results.tiers[tier];
  console.log('');
  console.log('== ' + tier + ' (docCount=' + t.docCount + ', randomTop5Baseline=' + t.randomBaselineTop5.toFixed(4) + ') ==');
  for (const mode of Object.keys(t.modes)) {
    const g = t.modes[mode];
    if (!g || !g.total) { console.log('  ' + mode + ': ' + JSON.stringify(g)); continue; }
    console.log('  ' + mode + ': top5 命中 ' + g.hits + '/' + g.total + ' = ' + (g.rate * 100).toFixed(2) + '%, 未命中 ' + g.failures.length);
    for (const type of Object.keys(g.perType)) {
      const p = g.perType[type];
      console.log('    - ' + type + ': ' + p.hits + '/' + p.total + ' = ' + (p.total ? (p.hits / p.total * 100).toFixed(2) : '0') + '%');
    }
    const head = g.failures.slice(0, 12);
    for (const f of head) console.log('      FAIL ' + f.id + ' [' + f.type + '] ' + JSON.stringify(f.q) + ' expect=' + JSON.stringify(f.expect) + ' got=' + JSON.stringify(f.got));
  }
}
console.log('');
console.log('语料/查询集/结果已落盘: ' + outDir);