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
const social = await load('social.js')

const readFix = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'))
const clone = (v) => JSON.parse(JSON.stringify(v))
const tmpRoot = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix || 'lysmor-social-'))

function writeSnapshotAt(root, snapshot) {
  const dir = path.join(root, 'state', 'social')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'snapshot.json')
  fs.writeFileSync(file, typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot, null, 2), 'utf8')
  return { dir, file }
}

function listTree(dir) {
  const out = []
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, ent.name)
      if (ent.isDirectory()) walk(p)
      else out.push([path.relative(dir, p), fs.statSync(p).size, fs.statSync(p).mtimeMs])
    }
  }
  walk(dir)
  return out
}

function cleanEnv() {
  const keys = ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']
  const saved = {}
  for (const k of keys) saved[k] = process.env[k]
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

test('readSocialSnapshot：读取临时目录 snapshot.json，带 mtime/size 缓存且只读不写', () => {
  const root = tmpRoot()
  const snap = readFix('preset.json')
  const { dir, file } = writeSnapshotAt(root, snap)
  try {
    const before = listTree(root)
    const r1 = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r1.ok, true, JSON.stringify(r1))
    assert.equal(r1.path, file)
    assert.equal(r1.cached, false)
    assert.equal(r1.snapshot.schema_version, 1)
    assert.equal(r1.revision, 12)
    assert.equal(r1.snapshot.persons.p_owner.display_name, '阿澈')
    const r2 = social.readSocialSnapshot({ snapshotPath: file })
    assert.equal(r2.ok, true)
    assert.equal(r2.cached, true)
    assert.deepEqual(listTree(root), before, '读取快照不得改写/新增任何文件')
    // 也支持直接传 data_root（仓库布局 root/state/social）
    const r3 = social.readSocialSnapshot({ dataRoot: root })
    assert.equal(r3.ok, true)
    assert.equal(r3.path, file)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('readSocialSnapshot：env 根解析 LYSMOR_DATA_DIR 优先，且 opts 覆盖生效', () => {
  const restore = cleanEnv()
  const root = tmpRoot()
  const { dir } = writeSnapshotAt(root, readFix('preset.json'))
  try {
    for (const k of ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']) delete process.env[k]
    process.env.LYSMOR_DATA_DIR = root
    const r = social.readSocialSnapshot({})
    assert.equal(r.ok, true, JSON.stringify(r))
    assert.equal(r.path, path.join(dir, 'snapshot.json'))
    // 显式 snapshotPath 覆盖 env
    const other = tmpRoot('lysmor-social-override-')
    try {
      const alt = writeSnapshotAt(other, { ...readFix('preset.json'), revision: 77 })
      const r2 = social.readSocialSnapshot({ snapshotPath: alt.file })
      assert.equal(r2.ok, true)
      assert.equal(r2.revision, 77)
    } finally { fs.rmSync(other, { recursive: true, force: true }) }
  } finally { restore(); fs.rmSync(root, { recursive: true, force: true }) }
})

test('readSocialSnapshot：缺失/损坏/旧 schema/字段缺失都 ok:false 且不抛异常', () => {
  const root = tmpRoot()
  try {
    const missing = social.readSocialSnapshot({ socialDir: path.join(root, 'nope') })
    assert.equal(missing.ok, false)
    assert.match(String(missing.reason), /missing/)
    assert.doesNotThrow(() => social.readSocialSnapshot(null))

    const badDir = path.join(root, 'bad')
    writeSnapshotAt(badDir, '{ broken json')
    const bad = social.readSocialSnapshot({ socialDir: path.join(badDir, 'state', 'social') })
    assert.equal(bad.ok, false)
    assert.match(String(bad.reason), /invalid_json/)

    const staleDir = path.join(root, 'stale')
    writeSnapshotAt(staleDir, readFix('stale-schema.json'))
    const stale = social.readSocialSnapshot({ socialDir: path.join(staleDir, 'state', 'social') })
    assert.equal(stale.ok, false)
    assert.match(String(stale.reason), /schema/)

    const missingFields = clone(readFix('preset.json'))
    delete missingFields.resolved
    const mfDir = path.join(root, 'missing-fields')
    writeSnapshotAt(mfDir, missingFields)
    const mf = social.readSocialSnapshot({ socialDir: path.join(mfDir, 'state', 'social') })
    assert.equal(mf.ok, false)
    assert.match(String(mf.reason), /resolved/)

    const missingProposals = clone(readFix('preset.json'))
    delete missingProposals.proposals
    const mpDir = path.join(root, 'missing-proposals')
    writeSnapshotAt(mpDir, missingProposals)
    const mp = social.readSocialSnapshot({ socialDir: path.join(mpDir, 'state', 'social') })
    assert.equal(mp.ok, false)
    assert.match(String(mp.reason), /proposals/)

    const notObjDir = path.join(root, 'not-object')
    writeSnapshotAt(notObjDir, '[]')
    const notObj = social.readSocialSnapshot({ socialDir: path.join(notObjDir, 'state', 'social') })
    assert.equal(notObj.ok, false)
    assert.match(String(notObj.reason), /invalid_snapshot/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('readSocialSnapshot：缓存随 mtime/size 更新（同大小改写 + mtime 变更必须重读）', () => {
  const root = tmpRoot()
  const { dir, file } = writeSnapshotAt(root, readFix('preset.json'))
  try {
    const r1 = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r1.ok, true)
    assert.equal(r1.snapshot.persons.p_owner.display_name, '阿澈')
    const r1b = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r1b.cached, true)
    assert.equal(r1b.snapshot.persons.p_owner.display_name, '阿澈')

    // 同长度改写：阿澈 -> 澈澈（字节数相同），再推进 mtime。
    const changed = readFix('preset.json')
    changed.persons.p_owner.display_name = '澈澈'
    changed.resolved['self>p_owner'].direct = '澈澈'
    changed.resolved['self>p_owner'].text = '澈澈'
    changed.resolved['self>p_owner'].intro = '这是澈澈，我的家人'
    const beforeStat = fs.statSync(file)
    fs.writeFileSync(file, JSON.stringify(changed, null, 2), 'utf8')
    const afterWrite = fs.statSync(file)
    assert.equal(afterWrite.size, beforeStat.size, '夹具应保持同大小以验证 mtime 路径')
    const bump = new Date(Date.now() + 4000)
    fs.utimesSync(file, bump, bump)
    const r2 = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r2.ok, true)
    assert.equal(r2.cached, false, 'mtime 变化必须重读')
    assert.equal(r2.snapshot.persons.p_owner.display_name, '澈澈')
    const r3 = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r3.cached, true)
    assert.equal(r3.snapshot.persons.p_owner.display_name, '澈澈')

    // 缓存命中后文件损坏也不能返回旧缓存。
    fs.writeFileSync(file, '{broken', 'utf8')
    const r4 = social.readSocialSnapshot({ socialDir: dir })
    assert.equal(r4.ok, false)
    assert.match(String(r4.reason), /invalid_json/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('resolveAddress / resolveOwner：命中快照返回副本并保留 direct_certainty，缺失/未知中性回退', () => {
  const snap = readFix('preset.json')
  const a = social.resolveAddress(snap, { speaker: 'self', addressee: 'p_owner' })
  assert.equal(a.text, '阿澈')
  assert.equal(a.direct_certainty, 'confirmed')
  assert.equal(a.intro, '这是阿澈，我的家人')
  assert.equal(a.neutral, false)
  a.text = '被调用方改动'
  assert.equal(snap.resolved['self>p_owner'].text, '阿澈', 'resolveAddress 必须返回副本，不改快照')

  const learnedSnap = readFix('learned-proposals.json')
  const l = social.resolveAddress(learnedSnap, { addressee: 'p_friend' })
  assert.equal(l.direct_certainty, 'learned')
  assert.equal(l.text, '小林')

  const unknown = social.resolveAddress(snap, { addressee: 'p_unknown' })
  assert.equal(unknown.text, '对方')
  assert.equal(unknown.direct_certainty, 'none')
  assert.equal(unknown.neutral, true)

  // 未知 addressee 但正是 owner：中性称呼「你」
  const snapNoResolved = clone(snap)
  snapNoResolved.resolved = {}
  const ownerFallback = social.resolveAddress(snapNoResolved, { addressee: 'p_owner' })
  assert.equal(ownerFallback.text, '你')
  assert.equal(ownerFallback.direct_certainty, 'none')
  assert.equal(ownerFallback.neutral, true)
  assert.doesNotThrow(() => social.resolveAddress(null, { addressee: 'p_owner' }))
  assert.equal(social.resolveAddress(null, { addressee: 'p_owner' }).direct_certainty, 'none')
  assert.equal(social.resolveAddress(snap, {}).neutral, true)

  const own = social.resolveOwner(snap)
  assert.equal(own.text, '阿澈')
  assert.equal(own.direct_certainty, 'confirmed')
  assert.equal(own.intro, '这是阿澈，我的家人')
  const none = social.resolveOwner(null)
  assert.equal(none.text, '你')
  assert.equal(none.direct_certainty, 'none')
  assert.equal(none.neutral, true)
  assert.equal(none.intro, null)
  assert.equal(none.relation, null)
  const noOwnerSnap = { schema_version: 1, self: { id: 'self' }, owner_id: null, persons: {}, relations: {}, addresses: {}, resolved: {}, proposals: [] }
  const noOwner = social.resolveOwner(noOwnerSnap)
  assert.equal(noOwner.text, '你')
  assert.equal(noOwner.neutral, true)
  assert.equal(noOwner.direct_certainty, 'none')
})

test('renderRelevantPeople：预置快照渲染阿澈与介绍，无旧称呼字面量，返回 included', () => {
  const snap = readFix('preset.json')
  const r = social.renderRelevantPeople(snap, { text: '你好呀', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('阿澈'), r.text)
  assert.ok(r.text.includes('这是阿澈，我的家人'), r.text)
  assert.ok(r.text.includes('确定'), r.text)
  assert.equal(/爸爸|老爸/.test(r.text), false, '不得渲染旧默认称呼：' + r.text)
  assert.ok(r.included.some((x) => x.id === 'p_owner' && x.role === 'owner'))
  assert.ok(r.included.length <= 4, '默认/指定上限要小')
  // 没有触发词时只带主人，不把其他人塞进来。
  const onlyOwner = social.renderRelevantPeople(snap, {})
  assert.equal(onlyOwner.ok, true)
  assert.deepEqual(onlyOwner.included.map((x) => x.id), ['p_owner'])
  // 缺失/损坏快照：ok:false、空 text、不抛
  const miss = social.renderRelevantPeople(null, { text: '阿澈' })
  assert.equal(miss.ok, false)
  assert.equal(miss.text, '')
  assert.deepEqual(miss.included, [])
  const stale = social.renderRelevantPeople(readFix('stale-schema.json'), {})
  assert.equal(stale.ok, false)
  assert.equal(stale.text, '')
  const failed = social.renderRelevantPeople({ ok: false, reason: 'invalid_json' }, {})
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'invalid_json')
})

test('renderRelevantPeople：learned 标成「她的认识」，proposed 永不写成确定事实，provisional 标未定', () => {
  const snap = readFix('learned-proposals.json')
  const r = social.renderRelevantPeople(snap, { text: '今天遇到小林了，聊了很久', ownerId: 'p_owner' })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('阿澈'))
  assert.ok(r.text.includes('小林'), r.text)
  assert.ok(r.text.includes('她的认识'), 'learned 必须标为她的认识：' + r.text)
  assert.ok(r.text.includes('最近感觉和他更亲近了'), r.text)
  assert.ok(r.text.includes('称呼：小林（她的认识'), r.text)
  for (const proposedValue of ['恋人', '王阿姨']) {
    assert.equal(r.text.includes(proposedValue), false, '待审议提案的值不得进入事实注入：' + proposedValue + '\n' + r.text)
  }
  const friendRow = r.included.find((x) => x.id === 'p_friend')
  assert.ok(friendRow)
  assert.equal(friendRow.role, 'mentioned')

  const p = social.renderRelevantPeople(snap, { text: '小区门口那位阿姨今天也在', ownerId: 'p_owner' })
  assert.equal(p.ok, true)
  assert.ok(p.text.includes('小区门口那位阿姨'), p.text)
  assert.ok(p.text.includes('未定'), 'provisional 人物必须标未定：' + p.text)
  assert.ok(p.text.includes('看起来总是带着小狗（她的认识）'), p.text)
  assert.equal(p.text.includes('王阿姨'), false)
  assert.equal(p.text.includes('这是王阿姨'), false)
  const newRow = p.included.find((x) => x.id === 'p_new')
  assert.ok(newRow)
  assert.equal(newRow.certainty, 'undetermined')
  assert.equal(/爸爸|老爸/.test(r.text + p.text), false)
})

test('renderRelevantPeople：仅按需取人（主人/提到的人/一层关系），不泄露无关人物或二层网络，limit 生效', () => {
  const snap = readFix('learned-proposals.json')
  const r = social.renderRelevantPeople(snap, { text: '今天遇到小林了', ownerId: 'p_owner' })
  assert.equal(r.ok, true)
  const ids = r.included.map((x) => x.id)
  assert.deepEqual(ids.slice(0, 2), ['p_owner', 'p_friend'])
  assert.ok(ids.includes('p_coworker'), '应包含一层关系人：' + JSON.stringify(ids))
  assert.equal(ids.includes('p_deep'), false, '二层关系不得注入：' + JSON.stringify(ids))
  assert.equal(ids.includes('p_unrelated'), false, '无关人物不得注入：' + JSON.stringify(ids))
  assert.ok(ids.length <= 4, '默认上限要小，实际 ' + ids.length)
  for (const leaked of ['老周', '周叔', '阿远']) {
    assert.equal(r.text.includes(leaked), false, '不应泄露无关/二层人物：' + leaked + '\n' + r.text)
  }
  assert.ok(r.text.includes('小周'), '一层关系人应出现：' + r.text)
  assert.ok(/与小林：朋友（她的认识）/.test(r.text), '一层关系需带 certainty：' + r.text)

  // names 选项（别名）也能按需命中
  const byAlias = social.renderRelevantPeople(snap, { names: ['林林'], ownerId: 'p_owner', limit: 2 })
  assert.equal(byAlias.ok, true)
  assert.deepEqual(byAlias.included.map((x) => x.id), ['p_owner', 'p_friend'])
  assert.equal(byAlias.text.includes('小周'), false, 'limit=2 不应塞入第三个人')

  const zero = social.renderRelevantPeople(snap, { text: '小林', limit: 0 })
  assert.equal(zero.ok, true)
  assert.equal(zero.text, '')
  assert.deepEqual(zero.included, [])

  const none = social.renderRelevantPeople({ schema_version: 1, self: { id: 'self' }, owner_id: null, persons: {}, relations: {}, addresses: {}, resolved: {}, proposals: [] }, { text: '小林' })
  assert.equal(none.ok, true)
  assert.equal(none.text, '')
  assert.deepEqual(none.included, [])
})

test('personaSocialContext：self-only 辅助不泄露第三方，缺失时中性', () => {
  const snap = readFix('learned-proposals.json')
  const c = social.personaSocialContext(snap)
  assert.equal(c.ok, true)
  assert.equal(c.self.id, 'self')
  assert.equal(c.self.name, '小满')
  assert.equal(c.owner.text, '阿澈')
  assert.equal(c.owner.direct_certainty, 'confirmed')
  assert.equal(c.owner.neutral, false)
  assert.equal(JSON.stringify(c).includes('小林'), false, 'self-only 上下文不包含第三方')
  const missing = social.personaSocialContext(null)
  assert.equal(missing.ok, false)
  assert.equal(missing.owner.text, '你')
  assert.equal(missing.owner.neutral, true)
  assert.equal(missing.owner.direct_certainty, 'none')
})

test('renderRelevantPeople：跳过 relationship_metrics 原始数值，snapshot 保留且不漏无关人', () => {
  const snap = readFix('learned-proposals.json')
  const raw = clone(snap)
  raw.persons.p_friend.current.relationship_metrics = {
    id: 'clm_friend_metrics', field: 'relationship_metrics', value: { affection: 0.8, trust: 0.93 },
    layer: 'confirmed', status: 'active', recorded_at: '2026-12-17T11:00:00Z',
  }
  raw.persons.p_friend.claims.relationship_metrics = [raw.persons.p_friend.current.relationship_metrics]
  const r = social.renderRelevantPeople(raw, { text: '今天遇到小林了', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('小林'), r.text)
  for (const needle of ['relationship_metrics', '关系数值', 'affection', 'trust', '0.8', '0.93']) {
    assert.equal(r.text.includes(needle), false, 'people 段不得含原始关系数值：' + needle + '\n' + r.text)
  }
  assert.deepEqual(raw.persons.p_friend.current.relationship_metrics.value, { affection: 0.8, trust: 0.93 }, 'snapshot 数据必须原样保留（只读）')
  for (const leaked of ['老周', '周叔', '阿远']) {
    assert.equal(r.text.includes(leaked), false, '不应泄露无关/二层人物：' + leaked + '\n' + r.text)
  }
})

test('H-2：旧 intro 的名字不再匹配任何当前有效名称（direct/display/aliases/正式名）时不展示', () => {
  const snap = readFix('preset.json')
  const stale = clone(snap)
  const owner = stale.persons.p_owner
  owner.display_name = '小澈'
  owner.aliases = []
  owner.current.formal_name = { ...owner.current.formal_name, value: '小澈' }
  owner.claims.formal_name = [{ ...owner.claims.formal_name[0], value: '小澈' }]
  stale.resolved['self>p_owner'] = {
    ...stale.resolved['self>p_owner'],
    direct: '小澈',
    text: '小澈',
    intro: '这是阿澈，我的家人',
  }
  const r = social.renderRelevantPeople(stale, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('称呼：小澈（确定）'), r.text)
  assert.equal(r.text.includes('介绍：'), false, '旧 intro 不得进入提示词：' + r.text)
  assert.equal(r.text.includes('这是阿澈'), false, '旧名字介绍不得展示：' + r.text)
  assert.equal(r.text.includes('我的家人'), false, '旧关系介绍不得展示：' + r.text)
})

test('H-2：intro 命中任一有效名称（正式名/display/别名/direct）且关系一致时保留（对齐 core）', () => {
  const snap = readFix('preset.json')
  const named = clone(snap)
  const p = named.persons.p_owner
  p.display_name = '小明'
  p.aliases = ['明明']
  p.current.formal_name = { ...p.current.formal_name, value: '小明' }
  p.claims.formal_name = [{ ...p.claims.formal_name[0], value: '小明' }]
  named.resolved['self>p_owner'] = {
    ...named.resolved['self>p_owner'],
    direct: '明明', direct_certainty: 'confirmed', text: '明明',
    intro: '这是小明，我的朋友', intro_certainty: 'confirmed',
    relation: '朋友', relation_kind: 'friend', relation_certainty: 'confirmed',
  }
  const r = social.renderRelevantPeople(named, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('称呼：明明（确定）'), r.text)
  assert.ok(r.text.includes('介绍：这是小明，我的朋友（确定）'), '正式名介绍 + 昵称 direct 应保留：' + r.text)

  // 仅 display_name / 别名命中也应保留（不是 direct-only）。
  const byAlias = clone(named)
  byAlias.resolved['self>p_owner'] = { ...byAlias.resolved['self>p_owner'], intro: '这是明明，我的朋友' }
  const ra = social.renderRelevantPeople(byAlias, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.ok(ra.text.includes('介绍：这是明明，我的朋友（确定）'), ra.text)

  // 与 core 对齐：formal_name 仍为旧正式名且 relation=family 时，该 intro 仍属合法（使用正式名）；
  // core resolve.py 的 _intro_names 会包含 confirmed formal_name，resolved.intro 不会置空。
  const formalStill = clone(snap)
  formalStill.resolved['self>p_owner'] = {
    ...formalStill.resolved['self>p_owner'], direct: '小澈', text: '小澈',
    intro: '这是阿澈，我的家人', relation: '家人', relation_kind: 'family',
  }
  const rf = social.renderRelevantPeople(formalStill, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.ok(rf.text.includes('介绍：这是阿澈，我的家人（确定）'), '正式名仍匹配时不应误杀合法 intro：' + rf.text)
})

test('H-2：relation 改为 friend 但 intro 仍写家人时不展示冲突介绍；intro=null 同样不展示', () => {
  const snap = readFix('preset.json')
  const stale = clone(snap)
  stale.resolved['self>p_owner'] = {
    ...stale.resolved['self>p_owner'],
    relation: '朋友',
    relation_kind: 'friend',
    intro: '这是阿澈，我的家人',
  }
  const r = social.renderRelevantPeople(stale, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('关系：朋友（确定）'), r.text)
  assert.equal(r.text.includes('介绍：'), false, '关系与 intro 冲突时不得展示 intro：' + r.text)
  assert.equal(r.text.includes('这是阿澈，我的家人'), false, r.text)
  assert.equal(r.text.includes('我的家人'), false, r.text)

  const noIntro = clone(snap)
  noIntro.resolved['self>p_owner'] = { ...noIntro.resolved['self>p_owner'], intro: null }
  const r2 = social.renderRelevantPeople(noIntro, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.equal(r2.ok, true)
  assert.equal(r2.text.includes('介绍：'), false, 'intro=null 不得展示：' + r2.text)

  // 对照：direct/relation 与 intro 一致时仍展示，说明是防冲突而非一律隐藏。
  const consistent = social.renderRelevantPeople(snap, { text: '你好', ownerId: 'p_owner', limit: 4 })
  assert.ok(consistent.text.includes('介绍：这是阿澈，我的家人（确定）'), consistent.text)
})

test('M-5：closeness 与任何数字型 soft claim 不注入原始数值，仅给定性描述，snapshot 原样保留', () => {
  const raw = clone(readFix('learned-proposals.json'))
  raw.persons.p_friend.current.closeness = {
    id: 'clm_friend_closeness', field: 'closeness', value: 0.87, layer: 'learned', status: 'active',
  }
  raw.persons.p_friend.claims.closeness = [raw.persons.p_friend.current.closeness]
  raw.persons.p_coworker.current.recent = {
    id: 'clm_coworker_recent_numeric', field: 'recent', value: 0.42, layer: 'learned', status: 'active',
  }
  raw.persons.p_coworker.claims.recent = [raw.persons.p_coworker.current.recent]
  const r = social.renderRelevantPeople(raw, { text: '今天遇到小林了', ownerId: 'p_owner', limit: 4 })
  assert.equal(r.ok, true, JSON.stringify(r))
  assert.ok(r.text.includes('小林'), r.text)
  assert.ok(r.text.includes('亲疏：很亲近（她的认识）'), 'closeness 数值应映射为定性中文：' + r.text)
  for (const rawNum of ['0.87', '0.42', '亲疏：0.87']) {
    assert.equal(r.text.includes(rawNum), false, 'people 段不得出现原始数值 ' + rawNum + '：' + r.text)
  }
  assert.equal(raw.persons.p_friend.current.closeness.value, 0.87, 'snapshot 数值必须原样保留（只读）')
  assert.equal(raw.persons.p_coworker.current.recent.value, 0.42, 'snapshot 数值必须原样保留（只读）')
  for (const leaked of ['老周', '周叔', '阿远']) {
    assert.equal(r.text.includes(leaked), false, '不应泄露无关/二层人物：' + leaked + '\n' + r.text)
  }
})
