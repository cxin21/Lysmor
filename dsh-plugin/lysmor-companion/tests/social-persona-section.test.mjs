import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '..', 'src')
const FIX = path.join(here, 'fixtures', 'social')
const load = (name) => import(pathToFileURL(path.join(SRC, name)).href)
const { readPersonaCard, renderPersonaCard, resetPersonaCache, sanitizeSelfPersonaText } = await load('persona.js')
const { buildSectionParts, buildSectionText, buildVolatileParts, buildVolatileText, renderPeoplePart } = await load('section.js')
const readFix = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'))
const tmpRoot = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'lysmor-social-section-'))

const ENV_KEYS = ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']
function clearEnvForTest() {
  const saved = {}
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k] }
  return () => { for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] } }
}

const LIFE = { ok: true, source: 'endpoint', data: { emotion_level: '平静', energy: 0.8, hunger: 0.2 } }
const MEM = { ok: true, total: 1, items: [{ text: '基础记忆摘要', createdAt: '2026-12-17 10:00:00' }] }

test('persona：稳定前缀只保留自我人格，不再输出旧关系锚点；identity.txt 缺失 initialized:false 不抛', () => {
  const restore = clearEnvForTest()
  const root = tmpRoot()
  try {
    const pdir = path.join(root, 'state', 'persona')
    fs.mkdirSync(pdir, { recursive: true })
    fs.writeFileSync(path.join(pdir, 'identity.txt'), '小满是一个住在电脑里的小屋里的女孩，喜欢画画和写日记。\n', 'utf8')
    fs.writeFileSync(path.join(pdir, 'identity_anchor.txt'), '旧断言：阿澈是家人，她叫用户「爸爸」或「老爸」。', 'utf8')
    fs.writeFileSync(path.join(pdir, 'traits.json'), JSON.stringify({ schema_version: 1, signed: {
      trait_warmth: { label: '温柔度', value: 0.78 },
      trait_curiosity: { label: '好奇度', value: 0.81 },
      trait_order: { label: '秩序感', value: 0.55 },
      trait_openness: { label: '开放度', value: 0.73 },
    } }), 'utf8')
    fs.writeFileSync(path.join(pdir, 'beliefs.jsonl'), JSON.stringify({ id: 'b1', proposition: '不知道的事要直说不知道', confidence: 0.9, status: 'active' }) + '\n', 'utf8')
    fs.writeFileSync(path.join(pdir, 'persona_origin_events.jsonl'), JSON.stringify({ kind: 'memory', text: '她记得自己第一次学会画画。', importance: 0.8, status: 'active' }) + '\n', 'utf8')
    resetPersonaCache()
    const card = readPersonaCard({ repoRoot: root })
    assert.equal(card.initialized, true, JSON.stringify(card.sources))
    assert.equal(card.pack.anchor, '', 'identity_anchor.txt 内容不得进入 pack.anchor')
    const joined = card.lines.join('\n')
    assert.match(joined, /^她是：小满/m)
    assert.match(joined, /性格要点：/)
    assert.match(joined, /长期信念：1 条/)
    assert.equal(joined.includes('关系锚点'), false, 'lines 不得含关系锚点：' + joined)
    assert.equal(joined.includes('旧断言'), false, 'anchor 内容不得进入 lines')
    const anchorSrc = card.sources.find((s) => s.kind === 'anchor')
    assert.ok(anchorSrc)
    assert.equal(anchorSrc.ok, false)
    assert.equal(anchorSrc.skipped, true)
    assert.equal(card.sources.filter((s) => s.ok).length, 4, 'identity/traits/beliefs/origins 四个来源可读')
    const rendered = renderPersonaCard(card)
    assert.match(rendered, /## 身份（identity.txt 原文）/)
    assert.match(rendered, /## 性格参数/)
    assert.match(rendered, /## 她相信的事/)
    assert.match(rendered, /## 她的来处/)
    assert.equal(rendered.includes('关系锚点'), false, '人格卡不再输出关系锚点：' + rendered)
    assert.equal(rendered.includes('旧断言'), false, '人格卡不得注入 anchor 旧断言')
    assert.equal(/爸爸|老爸/.test(rendered), false, '人格卡不得出现旧默认称呼')
    const parts = buildSectionParts({ personaCard: card })
    assert.equal(parts.persona.includes('关系锚点'), false)
    assert.equal(parts.persona.includes('旧断言'), false)
    assert.equal(/爸爸|老爸/.test(parts.persona + parts.rules), false)
    const section = buildSectionText('s1', { s1: { bound: true } }, {}, { repoRoot: root, personaCard: card })
    assert.equal(section.includes('关系锚点'), false)
    assert.equal(section.includes('旧断言'), false)

    // identity.txt 缺失：合法未初始化状态，不抛错、不输出关系锚点
    const emptyRoot = tmpRoot('lysmor-persona-missing-')
    try {
      resetPersonaCache()
      const missing = readPersonaCard({ repoRoot: emptyRoot })
      assert.equal(missing.initialized, false)
      assert.equal(missing.dir, null)
      const text = renderPersonaCard(missing)
      assert.match(text, /尚未初始化/)
      assert.equal(/关系锚点|旧断言/.test(text), false)
      assert.doesNotThrow(() => buildSectionParts({ personaCard: missing }))
    } finally { fs.rmSync(emptyRoot, { recursive: true, force: true }) }
  } finally {
    resetPersonaCache()
    restore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('buildVolatileParts：新增 people 段与 raw.social，opts.social 显式注入；缺失/损坏为空且不阻断', () => {
  const snap = readFix('learned-proposals.json')
  const parts = buildVolatileParts({ social: snap, text: '今天遇到小林了', life: LIFE, memory: MEM, cache: {} })
  assert.equal(typeof parts.people, 'string')
  assert.ok(parts.people.includes('【相关人物'), parts.people)
  assert.ok(parts.people.includes('阿澈'), parts.people)
  assert.ok(parts.people.includes('这是阿澈，我的家人'), parts.people)
  assert.ok(parts.people.includes('小林'), parts.people)
  assert.ok(parts.people.includes('她的认识'), parts.people)
  assert.equal(/爸爸|老爸/.test(parts.people), false)
  assert.equal(parts.raw.social.ok, true)
  assert.equal(parts.raw.social.snapshot.schema_version, 1)
  assert.equal(parts.raw.people.ok, true)
  assert.ok(Array.isArray(parts.raw.people.included))
  // 兼容原有返回字段
  for (const k of ['snapshot', 'life', 'memory', 'raw']) assert.ok(k in parts, '缺字段 ' + k)
  assert.equal(typeof parts.raw.life, 'object')
  assert.equal(typeof parts.raw.memory, 'object')

  // opts.social 也接受 readSocialSnapshot 结果形状
  const wrapped = buildVolatileParts({ social: { ok: true, snapshot: snap }, text: '今天遇到小林了', life: LIFE, memory: MEM })
  assert.ok(wrapped.people.includes('这是阿澈，我的家人'))
  assert.equal(wrapped.raw.social.ok, true)

  // 缺失快照：people 为空/中性，不阻断、不退回旧称呼
  const missing = buildVolatileParts({ social: null, life: LIFE, memory: MEM })
  assert.equal(missing.people, '')
  assert.equal(missing.raw.social.ok, false)
  assert.equal(/爸爸|老爸/.test(JSON.stringify(missing.raw.social)), false)
  assert.ok(missing.snapshot.length > 0 || missing.life.length > 0)

  // 磁盘上损坏的 snapshot.json（通过 snapshotPath 显式指向临时文件）
  const root = tmpRoot()
  try {
    const badDir = path.join(root, 'state', 'social')
    fs.mkdirSync(badDir, { recursive: true })
    const badFile = path.join(badDir, 'snapshot.json')
    fs.writeFileSync(badFile, '{not json', 'utf8')
    const corrupt = buildVolatileParts({ snapshotPath: badFile, life: LIFE, memory: MEM })
    assert.equal(corrupt.people, '')
    assert.equal(corrupt.raw.social.ok, false)
    assert.match(String(corrupt.raw.social.reason), /invalid_json/)
    // 读取不写文件
    assert.equal(fs.readFileSync(badFile, 'utf8'), '{not json')
    // 渲染辅助：显式传社交数据时返回人物段，缺失时返回空串
    assert.ok(renderPeoplePart({ social: snap, text: '小林' }).includes('小林'))
    assert.equal(renderPeoplePart({ snapshotPath: badFile }), '')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('buildVolatileText：已绑定会话把 people 段拼进易变注入；理智模式不注入状态；无快照中性降级', () => {
  const snap = readFix('learned-proposals.json')
  const store = { s1: { bound: true, rational: false } }
  const opts = {
    social: snap, text: '今天遇到小林了', life: LIFE, memory: MEM,
    fragment: null, recall: [], prefixMode: { bound: true, rational: false },
  }
  const text = buildVolatileText('s1', store, {}, opts)
  assert.match(text, /【Lysmor 实时状态 · 只读 volatile/)
  assert.ok(text.includes('【相关人物'), text)
  assert.ok(text.includes('这是阿澈，我的家人'), text)
  assert.ok(text.includes('小林'), text)
  assert.equal(/爸爸|老爸/.test(text), false)
  const iMem = text.indexOf('【她记得的事')
  const iPeople = text.indexOf('【相关人物')
  assert.ok(iMem >= 0 && iPeople > iMem, 'people 段应位于记忆段之后')

  const rational = buildVolatileText('s1', { s1: { bound: true, rational: true } }, {}, opts)
  assert.equal(rational.includes('【相关人物'), false, '理智模式不注入易变状态/人物')
  assert.equal(rational.includes('这是阿澈，我的家人'), false)

  const missing = buildVolatileText('s1', store, {}, {
    social: { ok: false, reason: 'missing' }, text: '小林', life: LIFE, memory: MEM,
    fragment: null, recall: [], prefixMode: { bound: true, rational: false },
  })
  assert.equal(missing.includes('【相关人物'), false)
  assert.equal(/爸爸|老爸/.test(missing), false)
  assert.match(missing, /只读 volatile/)

  const unbound = buildVolatileText('s2', { s2: { bound: false } }, {}, opts)
  assert.equal(unbound, '', '未绑定仍零注入')
})

test('H-3：旧未清洗 identity.txt 读时清洗，稳定前缀与 compactPersonaAnchor 均不含旧关系/称呼，保留自我与边界', () => {
  const restore = clearEnvForTest()
  const root = tmpRoot('lysmor-persona-legacy-')
  try {
    const pdir = path.join(root, 'state', 'persona')
    fs.mkdirSync(pdir, { recursive: true })
    const oldText = [
      '小满是一个虚拟女孩。',
      '阿澈是她的家人，也是她的主人。',
      '平时她会叫阿澈爸爸，或者老爸。',
      '她要尊重用户的边界。',
    ].join('\n')
    fs.writeFileSync(path.join(pdir, 'identity.txt'), oldText, 'utf8')
    fs.writeFileSync(path.join(pdir, 'identity_anchor.txt'), '旧断言：阿澈是家人，她叫用户「爸爸」或「老爸」。', 'utf8')
    resetPersonaCache()
    const card = readPersonaCard({ repoRoot: root })
    assert.equal(card.initialized, true, JSON.stringify(card.sources))
    assert.ok(card.pack.identity.includes('小满是一个虚拟女孩'), '自我描述必须保留：' + card.pack.identity)
    assert.ok(card.pack.identity.includes('尊重'), '边界自述必须保留：' + card.pack.identity)
    for (const bad of ['阿澈', '爸爸', '老爸', '家人', '主人', '关系锚点']) {
      assert.equal(card.pack.identity.includes(bad), false, '清洗后的 identity 不得含 ' + bad + '：' + card.pack.identity)
    }
    const rendered = renderPersonaCard(card)
    assert.match(rendered, /## 身份（identity.txt 原文）/)
    assert.ok(rendered.includes('小满是一个虚拟女孩'))
    assert.ok(rendered.includes('尊重'))
    for (const bad of ['阿澈', '爸爸', '老爸', '关系锚点', '主人']) {
      assert.equal(rendered.includes(bad), false, '稳定前缀人格卡不得含 ' + bad + '：' + rendered)
    }
    const parts = buildSectionParts({ personaCard: card })
    assert.equal(parts.persona.includes('阿澈'), false)
    assert.equal(/爸爸|老爸|关系锚点/.test(parts.persona), false)

    // compactPersonaAnchor（前缀未绑定时的补偿身份锚）使用同一份清洗结果。
    const compacted = buildVolatileText('s-old', { 's-old': { bound: true } }, {}, {
      personaCard: card, repoRoot: root, social: null, life: LIFE, memory: MEM, fragment: null, recall: [],
    })
    assert.ok(compacted.includes('小满是一个虚拟女孩'), compacted)
    assert.ok(compacted.includes('尊重'), compacted)
    for (const bad of ['阿澈', '爸爸', '老爸', '家人', '主人']) {
      assert.equal(compacted.includes(bad), false, 'compactPersonaAnchor 不得回退旧关系 ' + bad + '：' + compacted)
    }
  } finally {
    resetPersonaCache()
    restore()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('H-3：sanitizeSelfPersonaText 泛化边界句、保留正常自述、幂等且空/过短有 self-only 兜底', () => {
  const old = '小满喜欢画画。\n她记性很好，会留意阿澈情绪的变化，但不知道的事会直说不知道。\n她不写真实人像，不编造阿澈的隐私。'
  const s = sanitizeSelfPersonaText(old)
  assert.ok(s.includes('小满喜欢画画'), s)
  assert.ok(s.includes('她记性很好'), s)
  assert.ok(s.includes('留意在意的人情绪的变化'), s)
  assert.ok(s.includes('不编造别人的隐私'), s)
  assert.ok(s.includes('不知道的事会直说不知道'), s)
  assert.equal(s.includes('阿澈'), false, s)
  assert.equal(sanitizeSelfPersonaText(s), s, '清洗结果必须幂等')

  const normal = '小满喜欢画画和写日记，不知道的事会直说不知道，也会尊重别人的边界。'
  assert.equal(sanitizeSelfPersonaText(normal), normal, '不得破坏正常自述')
  assert.equal(sanitizeSelfPersonaText(sanitizeSelfPersonaText(old)), s, '二次清洗必须稳定')
  for (const empty of ['', '   ', '嗯。', null, undefined]) {
    const fb = sanitizeSelfPersonaText(empty)
    assert.ok(fb.length >= 10, '兜底需为完整 self-only 自述：' + JSON.stringify(fb))
    assert.ok(fb.includes('小满'), fb)
    assert.equal(/爸爸|老爸|阿澈|主人|家人/.test(fb), false, '兜底不得含旧关系/称呼：' + fb)
    assert.equal(sanitizeSelfPersonaText(fb), fb, '兜底本身也幂等')
  }
})
