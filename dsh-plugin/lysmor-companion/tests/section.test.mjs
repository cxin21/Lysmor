/** 注入装配单测：直接测 src/section.js（线上唯一装配点）与真实数据源（身份文件 / 8005 / livingmemory.db）。
 *  断言口径来自 captain 口径更新：真实生产数据（小满/阿澈），不造假 fixture。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '..', 'src')
const load = (name) => import(pathToFileURL(path.join(SRC, name)).href)
const { buildSectionText, buildSectionParts, RATIONAL_PROMPT, RATIONAL_CONTRACT, USAGE_RULES, renderPromptFragment, renderRecall, buildVolatileText } = await load('section.js')
const { readPersonaCard, renderPersonaCard } = await load('persona.js')
const { fetchLifeState, renderLifeDigest } = await load('life.js')
const { readMemoryContext, renderMemoryContext } = await load('memory.js')

const repoRoot = path.resolve(here, '..', '..', '..')

test('真实身份卡：自我人格字段进卡，关系锚点被跳过，且不含旧称呼「爸爸」', () => {
  const card = readPersonaCard()
  assert.equal(card.initialized, true, '真实环境应已初始化（runtime/fish_runtime/state/persona）')
  const joined = card.lines.join('\n')
  assert.match(joined, /^她是：\S+/m, '缺「她是：」身份首行')
  assert.equal(joined.includes('关系锚点'), false, 'lines 不得再含旧关系锚点：' + joined)
  const anchorSrc = card.sources.find((x) => x.kind === 'anchor')
  assert.ok(anchorSrc, 'sources 应说明 anchor 状态')
  assert.equal(anchorSrc.skipped, true, 'anchor 必须被跳过（self-only 人格卡）')
  assert.equal(anchorSrc.ok, false)
  assert.equal(card.pack.anchor, '', 'identity_anchor.txt 不得进入 pack.anchor')
  assert.match(joined, /性格要点：/, '缺「性格要点：」')
  const traitsLine = joined.split('\n').find((l) => l.startsWith('性格要点：')) || ''
  const traitPairs = traitsLine.replace('性格要点：', '').split('；').filter(Boolean)
  assert.equal(traitPairs.length, 4, '性格要点应为 4 个点位，实际 ' + traitPairs.length)
  for (const pair of traitPairs) assert.match(pair, /：\d+(\.\d+)?$/, '点位应为「名称：数值」：' + pair)
  assert.match(joined, /长期信念：\d+ 条/, '缺「长期信念：N 条」')
  const rendered = renderPersonaCard(card)
  assert.match(rendered, /【她是谁 · 只读人格卡（来自鱼脑身份文件）】/)
  assert.equal(rendered.includes('关系锚点'), false, '人格卡不得输出旧关系锚点段')
  assert.equal(rendered.includes('她叫用户「阿澈」'), false, '人格卡不得注入旧 anchor 关系断言')
  assert.equal(/爸爸|老爸/.test(rendered), false, '人格卡里不得出现旧默认称呼「爸爸/老爸」')
})

test('真实生命状态：8005 /api/state 真数据进摘要，缺字段不虚构', async () => {
  const life = await fetchLifeState({ port: 8005, timeoutMs: 2000 })
  assert.equal(life.ok, true, '生命面板 8005 /api/state 应可达：' + (life.error || ''))
  assert.equal(life.source, 'endpoint')
  const d = life.data
  for (const k of ['hunger', 'energy', 'dopamine', 'oxytocin', 'cortisol', 'serotonin']) {
    assert.equal(typeof d[k], 'number', '缺数值字段 ' + k)
  }
  const text = renderLifeDigest(life)
  assert.match(text, /【她此刻的生理状态 · 只读（生命面板 8005 \/api\/state）】/)
  assert.match(text, new RegExp('饥饿 ' + d.hunger), '摘要应写出真实 hunger 值')
  assert.match(text, new RegExp('精力 ' + d.energy), '摘要应写出真实 energy 值')
  // F-05（2026-12-16）：情绪层级是内核现算值，必须在摘要里能看到（不是只有一堆数字）
  assert.match(text, /情绪层级 /, '摘要应写出现算的情绪层级')
  assert.ok(typeof d.emotion_level === 'string' && d.emotion_level.length > 0, '8005 应给出 emotion_level（现算，不是种子常量）')
})

test('生命状态不可达时给如实说明，不编数值', () => {
  const text = renderLifeDigest({ ok: false, source: 'endpoint', url: 'http://127.0.0.1:1/api/state', error: 'connect ECONNREFUSED' })
  assert.match(text, /生命状态暂不可读/)
  assert.match(text, /ECONNREFUSED/)
  assert.equal(/\d+\.\d+/.test(text.replace(/127\.0\.0\.1:\d+/g, '').replace(/\/api\/state/g, '')), false, '不应出现编造的数值')
})

test('真实记忆库：livingmemory.db documents 真条目进摘要', () => {
  const mem = readMemoryContext({ repoRoot, limit: 8 })
  assert.equal(mem.ok, true, '记忆库应可读：' + (mem.error || ''))
  assert.ok(mem.total >= 15, 'documents 至少 15 条真实聊天，实际 ' + mem.total)
  assert.equal(mem.items.length, Math.min(8, mem.total))
  const text = renderMemoryContext(mem)
  assert.match(text, /【她记得的事 · 只读记忆摘要（livingmemory\.db documents 表）】/)
  assert.match(text, new RegExp('（共 ' + mem.total + ' 条'))
  // 不写死某条历史样本（新记忆写进来会把它挤出最新 8 条，测试就假红）：
  // 直接拿 DB 里真实最新的那条文本做断言——数据驱动，仍是真实聊天原文。
  const newest = mem.items[0] && String(mem.items[0].text || '').split('\n')[0].slice(0, 12)
  assert.ok(newest && newest.length >= 1, '最新记忆条目应有真实文本（短句也算，空行不算）')
  assert.ok(text.includes(newest), '摘要应包含 DB 里最新的真实聊天原文：' + newest)
})

test('记忆库不可读 / 空库都给如实说明', () => {
  const bad = renderMemoryContext({ ok: false, path: 'X:/nope.db', error: 'ENOENT' })
  assert.match(bad, /记忆库当前不可读（ENOENT）/)
  const empty = renderMemoryContext({ ok: true, path: 'X:/empty.db', total: 0, items: [] })
  assert.match(empty, /记忆库存在但还没有条目/)
})

test('section 分流：无会话=空串、未绑定=空串、理智模式=只给 RATIONAL_PROMPT', () => {
  assert.equal(buildSectionText('', {}, {}), '')
  assert.equal(buildSectionText('s1', {}, {}), '', '无状态记录=未绑定=零注入')
  assert.equal(buildSectionText('s1', { s1: { bound: false, rational: true } }, {}), '', '未绑定优先于理智模式，仍是零注入')
  const rational = buildSectionText('s1', { s1: { bound: true, rational: true } }, {})
  assert.ok(rational.includes('【她是谁 · 只读人格卡'), '理智模式必须保留人格卡（叠加而非替换）')
  assert.ok(rational.includes(USAGE_RULES), '理智模式必须保留转述契约')
  assert.ok(rational.includes(RATIONAL_CONTRACT), '理智模式必须追加理智契约段')
  assert.equal(/生理状态|她记得的事/.test(rational), false, '稳定前缀仍不得含状态')
})

test('已绑定会话：section v3 只放稳定前缀（人格卡→契约），每步状态走 volatile', async () => {
  const life = await fetchLifeState({ port: 8005, timeoutMs: 2000 })
  const mem = readMemoryContext({ repoRoot, limit: 8 })
  const cache = { life, memory: mem, health: { mode: 'standalone', triState: 'green' }, today: { ok: true, turns: 3, assistant_messages: 2, last_assistant: '在呢' } }
  const section = buildSectionText('s1', { s1: { bound: true } }, cache)
  const p = section.indexOf('【她是谁 · 只读人格卡')
  assert.equal(p, 0, '稳定前缀必须以人格卡开头')
  assert.ok(section.endsWith(USAGE_RULES), '稳定前缀最后必须是转述契约')
  for (const marker of ['【她此刻的快照', '【她此刻的生理状态', '【她记得的事']) {
    assert.equal(section.includes(marker), false, '稳定前缀不得包含易变状态：' + marker)
  }
  const { buildVolatileText } = await load('section.js')
  const volatile = buildVolatileText('s1', { s1: { bound: true } }, cache)
  const order = ['【她此刻的快照', '【她此刻的生理状态', '【她记得的事']
  let last = -1
  for (const marker of order) {
    const at = volatile.indexOf(marker)
    assert.ok(at > last, 'volatile 段落缺失或顺序错：' + marker)
    last = at
  }
  assert.match(volatile, /不是用户发言，也不是人格指令/)
  assert.equal(buildVolatileText('s1', {}, cache), '', '未绑定会话 volatile 为空')
  // 理智模式 volatile 只带当前模式声明与时间锚（人格与契约已在 section 内）
  const ratV = buildVolatileText('s1', { s1: { bound: true, rational: true } }, cache)
  assert.match(ratV, /当前模式】绝对理智/, '理智模式 volatile 必须声明当前模式')
  assert.match(ratV, /【时间锚】/, '理智模式 volatile 保留时间锚')
  for (const marker of ['【她此刻的快照', '【她此刻的生理状态', '【她记得的事']) {
    assert.equal(ratV.includes(marker), false, '理智模式 volatile 不得带状态：' + marker)
  }
  const parts = buildSectionParts({ cache })
  assert.equal(typeof parts.raw.personaCard.initialized, 'boolean')
  assert.equal(parts.rules, USAGE_RULES)
})

test('真实人格卡 v2：self-only 自我人格进入 pack，anchor 被跳过且渲染不含旧关系锚点', () => {
  const card = readPersonaCard()
  assert.equal(card.initialized, true)
  const p = card.pack
  assert.ok(p.identity && p.identity.trim().length >= 20, '身份原文应非空且为完整自述，实测 ' + String(p.identity || '').length)
  assert.ok(p.identity.includes('小满'), '身份原文应保留自我描述')
  assert.equal(/爸爸|老爸/.test(p.identity), false, '清洗后 identity 不得含旧默认称呼')
  assert.equal(p.anchor, '', 'anchor 不得进入 pack')
  assert.equal(p.traits.length, 4, '性格点位 4 个')
  assert.ok(p.beliefs.length >= 4, '注入信念至少 4 条')
  assert.ok(p.origins.length >= 1, '注入来处至少 1 条')
  assert.equal(card.sources.filter(x => x.ok).length, 4, 'identity/traits/beliefs/origins 四个自我来源可读')
  assert.equal(card.sources.find(x => x.kind === 'anchor').skipped, true)
  const rendered = renderPersonaCard(card)
  for (const h of ['## 身份（identity.txt 原文）', '## 性格参数', '## 她相信的事', '## 她的来处']) {
    assert.ok(rendered.includes(h), '人格卡缺段落：' + h)
  }
  assert.equal(rendered.includes('关系锚点'), false, '人格卡不得输出旧关系锚点')
  assert.equal(rendered.includes('她叫用户「阿澈」'), false, '人格卡不得注入旧 anchor 关系断言')
  assert.equal(/爸爸|老爸/.test(rendered), false)
  assert.match(rendered, /唯一写入方是鱼脑/)
})

test('textFingerprint：确定性、内容敏感', async () => {
  const { textFingerprint } = await load('section.js')
  assert.equal(textFingerprint('abc'), textFingerprint('abc'))
  assert.notEqual(textFingerprint('abc'), textFingerprint('abd'))
  assert.match(textFingerprint('x'), /^[0-9a-f]{8}$/)
})

// ---- R4：原生会话每步注入（此刻情绪/生理 + 按句召回）----

test('R4 此刻片段：情绪/生理/称呼/时间锚/格式全进注入，且带「不许复述」约束', () => {
  const fragment = {
    ok: true,
    mood: '【你现在的神经状态】PAD：愉悦 +0.09 / 唤醒 0.55',
    address: '【称呼以身份为准】她对用户的称呼是「阿澈」',
    activity: '【最近发生的事】爸爸：在吗',
    crisis: '',
    format: '【输出格式】每条不超过三十个字',
    now: { iso: '2026-12-15 19:06', weekday: '二' },
  }
  const text = renderPromptFragment(fragment)
  assert.match(text, /PAD：愉悦 \+0\.09/)
  assert.match(text, /称呼是「阿澈」/)
  assert.match(text, /【时间锚】现在是 2026-12-15 19:06 周二/)
  assert.match(text, /【输出格式】/)
  assert.match(text, /只影响语气/)
  assert.equal(renderPromptFragment(null), '', 'null 片段必须渲染成空串，不虚构')
  assert.equal(renderPromptFragment({ ok: false }), '', '失败片段必须渲染成空串')
})

test('R4 召回渲染：有条目按序成列表，空召回如实说明（不编记忆）', () => {
  const text = renderRecall([{ text: '我：在吗' }, { text: '她：在呢' }, { text: '   ' }])
  assert.match(text, /本轮相关记忆/)
  assert.match(text, /- 我：在吗/)
  assert.match(text, /- 她：在呢/)
  assert.equal(text.includes('   '), false, '空白条目必须被过滤')
  const empty = renderRecall([])
  assert.match(empty, /没有召回到相关记忆/)
  assert.match(empty, /不要编造/)
})

test('R4 volatile 分流：未绑定零注入；理智模式只带规范不带状态；已绑定带此刻与召回', () => {
  const fragment = { ok: true, mood: 'MOOD_MARK', format: 'FORMAT_MARK' }
  const recall = [{ text: 'RECALL_MARK' }]
  assert.equal(buildVolatileText('sid', { sid: {} }, {}, { fragment, recall }), '', '未绑定必须零注入')
  // 理智模式 volatile：模式声明 + 时间锚；状态仍绝不注入
  const rat = buildVolatileText('sid', { sid: { bound: true, rational: true } }, {}, { fragment, recall })
  assert.match(rat, /当前模式】绝对理智/, '理智模式必须声明当前模式')
  assert.doesNotMatch(rat, /MOOD_MARK/, '理智模式不注入此刻状态')
  assert.doesNotMatch(rat, /RECALL_MARK/, '理智模式不注入召回')
  const on = buildVolatileText('sid', { sid: { bound: true, rational: false } }, {}, { fragment, recall })
  assert.match(on, /MOOD_MARK/)
  assert.match(on, /FORMAT_MARK/)
  assert.match(on, /RECALL_MARK/)
  assert.match(on, /只读 volatile/)
})

test('R4 volatile 降级：片段不可读时如实说明，不虚构情绪', () => {
  const text = buildVolatileText('sid', { sid: { bound: true } }, {}, { fragment: null, recall: [] })
  assert.match(text, /此刻状态不可读/)
  assert.match(text, /不要虚构/)
  assert.match(text, /没有召回到相关记忆/)
})


test('E-01 补偿：前缀建立时未绑定（中途绑定/重启）→ volatile 补身份锚', () => {
  const text = buildVolatileText('sid', { sid: { bound: true, rational: false } }, {},
    { prefixMode: { bound: false, rational: false }, fragment: null, recall: [] })
  assert.match(text, /身份锚/, '必须显式说明这是中途绑定的补偿')
  assert.match(text, /【身份锚/, '必须带身份锚段')
})

test('E-01 补偿：前缀是理智模式、本轮已关 → volatile 显式更正，恢复人格表达', () => {
  const text = buildVolatileText('sid', { sid: { bound: true, rational: false } }, {},
    { prefixMode: { bound: true, rational: true }, fragment: null, recall: [] })
  assert.match(text, /模式更正/, '必须显式更正前缀里过期的理智规范')
  assert.match(text, /不再适用/, '必须说明前缀理智规范不再适用')
})

test('E-01 补偿：前缀与本轮一致（已绑定理智关闭、前缀已含人格卡）→ 不补身份锚（每轮省 token）', () => {
  const text = buildVolatileText('sid', { sid: { bound: true, rational: false } }, {},
    { prefixMode: { bound: true, rational: false }, fragment: null, recall: [] })
  assert.doesNotMatch(text, /【身份锚/)
  assert.doesNotMatch(text, /模式更正/)
})
