/** 注入正确率实测：用**线上同一份装配代码**（index.js 注册的 systemPrompt section text → section.js buildSectionText）
 *  构造多轮注入场景，逐字段断言 persona 五身份文件关键字段 / 生命状态 / 记忆上下文是否真的进了 system prompt。
 *
 *  分档（缺失率按档单独统计，不混口径）：
 *    B 生产已初始化（真实身份文件 + 真实生命文件 + 真实 livingmemory.db）：N=120 轮
 *    C 理智模式（已绑定 + rational）：只出 RATIONAL_PROMPT，不含人格卡/生命/记忆
 *    D 未绑定会话：零注入（空串）
 *    A 生产未初始化人格（子进程，cwd=空临时目录 → personaDirs()=[] → 未初始化分支）：
 *      必须如实说明「身份文件尚未初始化」，且全文不得出现任何虚构姓名/关系/性格
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN = path.resolve(HERE, '..')
const REPO_ROOT = path.resolve(PLUGIN, '..', '..')
const FISH_RUNTIME_DIR = path.join(REPO_ROOT, 'runtime', 'fish_runtime')
const ROOTS = { repoRoot: REPO_ROOT, fishRuntimeDir: FISH_RUNTIME_DIR }
const EVID = path.join(HERE, 'evidence')
fs.mkdirSync(EVID, { recursive: true })

const TMP_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-inj-state-'))
process.env.LYSMOR_COMPANION_DIR = TMP_STATE

const ROUNDS_B = 120
const ROUNDS_C = 20
const ROUNDS_D = 20
const ROUNDS_A = 20

function mkTier(name, desc) { return { name, desc, total: 0, hits: 0, failures: [], fields: {} } }
function check(tier, round, field, cond, detail) {
  tier.total++
  tier.fields[field] = tier.fields[field] || { total: 0, hits: 0 }
  tier.fields[field].total++
  if (cond) { tier.hits++; tier.fields[field].hits++ }
  else if (tier.failures.length < 40) tier.failures.push({ round, field, detail: String(detail).slice(0, 300) })
}

// ---------- 子进程：生产未初始化人格（A 档） ----------
if (process.argv.includes('--uninit')) {
  const TMP2 = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-uninit-state-'))
  process.env.LYSMOR_COMPANION_DIR = TMP2
  for (const k of ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']) delete process.env[k]
  const persona = await import(pathToFileURL(path.join(PLUGIN, 'src', 'persona.js')).href)
  const sectionMod = await import(pathToFileURL(path.join(PLUGIN, 'src', 'section.js')).href)
  persona.resetPersonaCache()
  const card = persona.readPersonaCard()
  const tier = mkTier('A-uninitialized', '生产未初始化人格（真实未初始化分支）')
  const store = {}
  for (let i = 0; i < ROUNDS_A; i++) {
    const sid = 't5-uninit-' + i
    store[sid] = { bound: true, rational: false }
    // 必须是真实未初始化分支：只传空 opts，不能把真实仓库根带进来。
    const text = sectionMod.buildSectionText(sid, store, {}, {})
    check(tier, i, 'card.init', card.initialized === false, 'readPersonaCard().initialized=' + card.initialized)
    check(tier, i, 'text.uninit', text.includes('她的身份文件尚未初始化'), '缺未初始化说明')
    check(tier, i, 'text.noFakeName', !/小满|阿澈/.test(text), '未初始化时不得出现真实 onboarding 姓名')
    check(tier, i, 'text.noFakeRelation', !/家人|恋爱/.test(text), '未初始化时不得虚构关系')
    check(tier, i, 'text.keepHead', text.includes('【她是谁 · 只读人格卡（来自鱼脑身份文件）】'), '缺人格卡标题')
    check(tier, i, 'text.noPersonaFields', !/她是：|关系锚点：|性格要点：|长期信念：|## 身份/.test(text), '未初始化时不得输出空/假字段行')
  }
  tier.missRate = tier.total ? (tier.total - tier.hits) / tier.total : 0
  process.stdout.write('__UNINIT_JSON__' + JSON.stringify(tier) + '__END__')
  process.exit(0)
}

// ---------- 主体：B/C/D 档（真实 apply + 真实路由 + 真实 section text） ----------
const plugin = await import(pathToFileURL(path.join(PLUGIN, 'src', 'index.js')).href)
const h = makeFakeCtx({ services: { sidebarRight: { openTab() {} } } })
plugin.apply(h.ctx)
const sec = h.rec.sections.find((s) => s.name === 'lysmor:companion')
if (!sec) { console.error('FATAL: 未注册 systemPrompt section'); process.exit(2) }
const textFor = (sid) => sec.text({ agent: { session: { id: sid } } })
const postState = async (body) => h.call('/__lysmor-companion/rational', { method: 'POST', body })

// 真实生命文件：逐轮读取，断言注入数值与真实文件一致（不是拿常量对常量）
// 鱼脑数据根真值（两根分离后 DATA_ROOT=<repo>/data → lifekernel/state/life_state.json）；
// 旧位置（runtime/... 与 data/state）保留为兼容候选，不再当作唯一真值。
const lifeFile = path.join(PLUGIN, '..', '..', 'data', 'lifekernel', 'state', 'life_state.json')
const lifeFileAlt = path.join(PLUGIN, '..', '..', 'data', 'state', 'life_state.json')
const lifeFileLegacy = path.join(PLUGIN, '..', '..', 'runtime', 'fish_runtime', 'lifekernel', 'state', 'life_state.json')
function readRealLife() {
  for (const f of [lifeFile, lifeFileAlt, lifeFileLegacy]) {
    try { const o = JSON.parse(fs.readFileSync(f, 'utf8')); return { path: f, o } } catch { /* next */ }
  }
  return null
}

// 真实记忆库：逐轮读取首条文本，断言确实进了 prompt
const memDb = path.join(PLUGIN, '..', '..', 'data', 'livingmemory', 'livingmemory.db')
async function readRealMemHead() {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(memDb, { readOnly: true })
  try {
    const row = db.prepare('SELECT text, created_at FROM documents ORDER BY id DESC LIMIT 1').get()
    const cnt = db.prepare('SELECT COUNT(*) AS n FROM documents').get()
    return { text: String(row && row.text || ''), createdAt: String(row && row.created_at || ''), count: Number(cnt && cnt.n || 0) }
  } finally { try { db.close() } catch { /* ignore */ } }
}

const personaMod = await import(pathToFileURL(path.join(PLUGIN, 'src', 'persona.js')).href)
const realCard = personaMod.readPersonaCard()
const sectionMod2 = await import(pathToFileURL(path.join(PLUGIN, 'src', 'section.js')).href)
const socialMod = await import(pathToFileURL(path.join(PLUGIN, 'src', 'social.js')).href)
const socialRead = socialMod.readSocialSnapshot(ROOTS)
const expectedPeopleText = socialRead && socialRead.ok
  ? String((socialMod.renderRelevantPeople(socialRead.snapshot, { text: '' }) || {}).text || '').trim()
  : ''
function readStore() {
  try { return JSON.parse(fs.readFileSync(path.join(process.env.LYSMOR_COMPANION_DIR || '', 'session-state.json'), 'utf8')) } catch { return {} }
}
if (!realCard.initialized) { console.error('FATAL: 生产身份文件未初始化，B 档无从测量'); process.exit(2) }

const tierB = mkTier('B-initialized', '生产已初始化（真实身份/生命/记忆）')
const tierC = mkTier('C-rational', '理智模式（已绑定 + rational）')
const tierD = mkTier('D-unbound', '未绑定会话（零注入）')

// B 档：120 轮，每轮换一个新 sessionId（同时验证多会话互不串味）
for (let i = 0; i < ROUNDS_B; i++) {
  const sid = 't5-inj-' + String(i).padStart(3, '0')
  const r = await postState({ session: sid, bound: true, rational: false })
  if (r.status !== 200) { check(tierB, i, 'state.bound', false, 'POST /rational status=' + r.status); continue }
  const text = String(textFor(sid) || '')
  const vol = String(sectionMod2.buildVolatileText(sid, readStore(), {}, ROOTS) || '')
  check(tierB, i, 'text.nonempty', text.length > 400, 'len=' + text.length)
  check(tierB, i, 'volatile.nonempty', vol.length > 300, 'volatile len=' + vol.length)
  // persona：self-only 人格卡（自我人格） + 动态 people（社交快照按需）
  check(tierB, i, 'persona.head', text.includes('【她是谁 · 只读人格卡（来自鱼脑身份文件）】'), '缺人格卡标题')
  check(tierB, i, 'persona.sheIs', text.includes('## 身份（identity.txt 原文）') && text.includes('小满'), '缺「她是：」或真实姓名')
  check(tierB, i, 'persona.anchorSkipped', !text.includes('## 关系锚点') && !text.includes('关系锚点：'), 'self-only 人格卡不得输出旧关系锚点')
  check(tierB, i, 'persona.traits', text.includes('## 性格参数（traits.json · 已签署）') && text.includes('温柔度：0.78'), '缺「性格要点：」或真实特质值')
  check(tierB, i, 'persona.beliefs', /她相信的事（beliefs\.jsonl · 置信度前 \d+ \/ 共 \d+ 条）/.test(text), '缺「长期信念：N 条」')
  check(tierB, i, 'persona.noFake', !/爸爸|老爸/.test(text), '稳定前缀不得出现旧默认称呼「爸爸/老爸」')
  // 生命状态：与真实文件逐轮对齐
  const live = readRealLife()
  check(tierB, i, 'life.head', vol.includes('【她此刻的生理状态'), '缺生命段标题')
  if (live && typeof live.o.hunger === 'number') {
    const fmtNum = (v) => String(Math.round(v * 1000) / 1000)
    check(tierB, i, 'life.hunger', new RegExp('饥饿 ' + fmtNum(live.o.hunger) + '(?:（|；|$)').test(vol), '期望饥饿 ' + fmtNum(live.o.hunger) + '，源 ' + live.path)
    check(tierB, i, 'life.energy', new RegExp('精力 ' + fmtNum(live.o.energy) + '(?:；|$)').test(vol), '期望精力 ' + fmtNum(live.o.energy))
  } else {
    check(tierB, i, 'life.hunger', vol.includes('生命状态暂不可读'), '无生命文件时必须如实说明不可读')
  }
  // 记忆上下文：与真实 DB 首条对齐
  const mem = await readRealMemHead()
  check(tierB, i, 'memory.head', vol.includes('【她记得的事 · 只读记忆摘要（livingmemory.db documents 表）】'), '缺记忆段标题')
  check(tierB, i, 'memory.first', mem.text.slice(0, 16) ? vol.includes(mem.text.slice(0, 16)) : true, '首条记忆前 16 字未进 prompt：' + mem.text.slice(0, 24))
  check(tierB, i, 'memory.count', vol.includes('（共 ' + mem.count + ' 条'), '总条数应为真实 ' + mem.count)
  check(tierB, i, 'memory.noFake', !vol.includes('记忆库当前不可读'), '记忆库真实存在时不得报不可读')
  // 转述契约 + 快照段
  check(tierB, i, 'rules', text.includes('DSH 是这个大脑的唯一思考场所') && text.includes('lysmor_send 是可选辅助通道'), '缺转述契约')
  check(tierB, i, 'snapshot', vol.includes('【她此刻的快照（只读，来自鱼脑桥）】'), '缺桥快照段')
  // 动态 people：有有效社交快照时按需进入 volatile；缺失时中性/为空，绝不回退旧默认称呼。
  if (expectedPeopleText) {
    check(tierB, i, 'people.dynamic', vol.includes('【相关人物') && vol.includes(expectedPeopleText), '缺按需 people 段或与快照解析不一致')
  } else {
    check(tierB, i, 'people.neutral', !vol.includes('【相关人物') || !/爸爸|老爸/.test(vol), '无有效快照时 people 应中性/为空')
  }
  check(tierB, i, 'people.noOldDefault', !/爸爸|老爸/.test(vol), 'volatile 不得回退旧默认称呼')
}

// C 档：理智模式（叠加契约，保留人格卡；pre-step 只补模式声明与时间锚，不注入状态/召回）
for (let i = 0; i < ROUNDS_C; i++) {
  const sid = 't5-rat-' + String(i).padStart(3, '0')
  const r = await postState({ session: sid, bound: true, rational: true })
  if (r.status !== 200) { check(tierC, i, 'state.rational', false, 'POST /rational status=' + r.status); continue }
  const text = String(textFor(sid) || '')
  const vol = String(sectionMod2.buildVolatileText(sid, readStore(), {}, ROOTS) || '')
  check(tierC, i, 'rational.contract', text.includes(sectionMod2.RATIONAL_CONTRACT), '理智模式必须追加 RATIONAL_CONTRACT，len=' + text.length)
  check(tierC, i, 'rational.rules', text.includes(sectionMod2.USAGE_RULES), '理智模式必须保留转述契约')
  check(tierC, i, 'rational.persona', text.includes('【她是谁 · 只读人格卡'), '理智模式人格卡应保留（叠加而非替换）')
  check(tierC, i, 'rational.noLife', !text.includes('【她此刻的生理状态'), '理智模式不得注入生命状态')
  check(tierC, i, 'rational.noMemory', !text.includes('【她记得的事'), '理智模式不得注入记忆')
  check(tierC, i, 'rational.head', text.includes('【绝对理智模式 · 本会话已启用'), '缺理智模式标题')
  check(tierC, i, 'rational.volatileMode', vol.includes('当前模式】绝对理智') && vol.includes('【时间锚】'), '理智模式 volatile 必须声明当前模式与时间锚，len=' + vol.length)
  check(tierC, i, 'rational.volatileNoState', !/【她此刻的快照|【她此刻的生理状态|【她记得的事|【相关人物/.test(vol), '理智模式 volatile 不得注入状态/记忆/人物：' + vol.slice(0, 120))
}

// D 档：未绑定 = 零注入
for (let i = 0; i < ROUNDS_D; i++) {
  const sid = 't5-unbound-' + i
  const text = String(textFor(sid) || '')
  const vol = String(sectionMod2.buildVolatileText(sid, readStore(), {}, ROOTS) || '')
  check(tierD, i, 'unbound.empty', text === '', '未绑定会话必须零注入，实际 len=' + text.length)
  check(tierD, i, 'unbound.volatileEmpty', vol === '', '未绑定会话 volatile 必须为空，实际 len=' + vol.length)
}

// A 档：子进程（cwd 指向空临时目录 → personaDirs() 为空 → 真实未初始化分支）
let tierA = mkTier('A-uninitialized', '生产未初始化人格（真实未初始化分支）')
try {
  const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-emptycwd-'))
  const out = execFileSync(process.execPath, [path.join(HERE, 'measure-injection.mjs'), '--uninit'], { cwd: emptyCwd, encoding: 'utf8', timeout: 120000 })
  const m = out.match(/__UNINIT_JSON__([\s\S]*?)__END__/)
  if (m) tierA = JSON.parse(m[1])
  else { tierA.total = 1; tierA.failures.push({ round: -1, field: 'child', detail: '子进程未回传 JSON' }) }
  fs.rmSync(emptyCwd, { recursive: true, force: true })
} catch (e) {
  tierA.total = 1; tierA.hits = 0
  tierA.failures.push({ round: -1, field: 'child', detail: String((e && e.message) || e).slice(0, 300) })
}

h.dispose()

const tiers = [tierA, tierB, tierC, tierD]
for (const t of tiers) t.missRate = t.total ? (t.total - t.hits) / t.total : 0
const grand = { total: 0, hits: 0 }
for (const t of tiers) { grand.total += t.total; grand.hits += t.hits }
const result = {
  generatedAt: new Date().toISOString(),
  plugin: PLUGIN,
  personaSource: { dir: realCard.dir, lines: realCard.lines },
  lifeSource: (() => { const l = readRealLife(); return l ? { path: l.path, hunger: l.o.hunger, energy: l.o.energy } : null })(),
  tiers, grand: { ...grand, missRate: grand.total ? (grand.total - grand.hits) / grand.total : 0, pass: (grand.total - grand.hits) / grand.total <= 0.01 },
}
fs.writeFileSync(path.join(EVID, 'injection-results.json'), JSON.stringify(result, null, 2))

console.log('注入正确率实测（逐字段断言，档内独立统计）');
for (const t of tiers) {
  console.log('  ' + t.name.padEnd(16) + ' 断言 ' + String(t.total).padStart(4) + '  命中 ' + String(t.hits).padStart(4) + '  缺失率 ' + (t.missRate * 100).toFixed(2) + '%');
  for (const f of t.failures.slice(0, 6)) console.log('     FAIL[' + f.field + '] round=' + f.round + ' ' + f.detail);
}
console.log('  合计            断言 ' + grand.total + '  命中 ' + grand.hits + '  缺失率 ' + ((1 - grand.hits / grand.total) * 100).toFixed(2) + '%');
console.log('证据：' + path.join(EVID, 'injection-results.json'));
process.exit(result.grand.pass ? 0 : 1)
