/** live2d-workshop.js：动作工坊持久化、严格校验、兼容性、LRU、损坏恢复、Motion3 导出（§12.4, T17/T18）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWorkshop, WORKSHOP_LIMITS, WORKSHOP_EXPORT_PREFIX } from '../src/live2d-workshop.js'
import { loadRigCatalog } from '../src/live2d-rig.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')

const CONTROLS = [
  { id: 'ParamAngleZ', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
  { id: 'ParamAngleX', min: -30, max: 30, neutral: 0, drive: 'normal', owner: 'clip' },
  { id: 'ParamArmRA', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
  { id: 'ParamMouthForm', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' },
  { id: 'ParamMouthOpenY', min: 0, max: 1, neutral: 0, drive: 'normal', owner: 'tts' },
  { id: 'ParamEyeLOpen', min: 0, max: 1, neutral: 1, drive: 'normal', owner: 'runtime' },
  { id: 'ParamPhysicsOut', min: -1, max: 1, neutral: 0, drive: 'excluded', owner: 'physics-only' },
]
const EXTRA_CONTROL = { id: 'ParamExtraClip', min: -1, max: 1, neutral: 0, drive: 'normal', owner: 'clip' }

function makeCatalog({ modelId = 'test-model', modelHash = 'hash-a', controls = CONTROLS } = {}) {
  const cat = {
    controls: controls.map((c) => ({ ...c })),
    excluded: [{ id: 'ParamPhysicsOutput', reason: 'physics-output' }],
    gestureGroups: [],
    capabilities: { freeClip: true, cameraTracks: true, stageTracks: true },
    supportedProps: [],
  }
  if (modelId) cat.modelId = modelId
  if (modelHash) cat.modelHash = modelHash
  return cat
}
const CAT = makeCatalog()
const CAT_B = makeCatalog({ modelHash: 'hash-b' })
const CAT_NEUTRAL = makeCatalog({ modelId: '', modelHash: '' })
const CAT_EXTRA = makeCatalog({ controls: CONTROLS.concat([EXTRA_CONTROL]) })
const CAT_MISSING = makeCatalog()

function keys3(peak = 0.8) {
  return [[0, 0, 'linear'], [0.5, peak, 'linear'], [1, 0, 'linear']]
}

function makeKeys(count, peak = 0.5) {
  assert.ok(count >= 3)
  const keys = [[0, 0]]
  const mid = count - 2
  for (let i = 1; i <= mid; i++) {
    const t = i / (count - 1)
    const v = i === Math.ceil(mid / 2) ? peak : (i % 2 ? peak * 0.5 : -peak * 0.5)
    keys.push([t, v])
  }
  keys.push([1, 0])
  return keys
}

function baseProgram(patch = {}) {
  return {
    schemaVersion: 1,
    name: '探头招手',
    durationMs: 1200,
    loop: false,
    fadeInMs: 200,
    fadeOutMs: 300,
    priority: 2,
    tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: keys3(0.8) }],
    ...patch,
  }
}

function tmpDir(t, prefix = 'lysmor-workshop-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) walk(full, base, out)
    else out.push({ abs: full, rel: path.relative(base, full).split(path.sep).join('/'), size: fs.statSync(full).size })
  }
  return out
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function entryPath(stateDir, modelId, id) {
  return path.join(stateDir, 'live2d-motions', modelId, id + '.json')
}

function snapshotDir(dir) {
  if (!fs.existsSync(dir)) return []
  return walk(dir).map((f) => ({ rel: f.rel, size: f.size })).sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
}

test('save → 重建实例 reload → preview/load/list/stats → delete 闭环，usedAt 持久化', (t) => {
  const stateDir = tmpDir(t)
  let clock = 1000
  const now = () => clock
  const ws = createWorkshop({ stateDir, now, catalog: CAT })
  const saved = ws.save({ name: ' 探头招手 ', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.match(saved.id, /^[a-f0-9]{64}$/)
  assert.equal(saved.entry.id, saved.id)
  assert.equal(saved.entry.name, '探头招手')
  assert.equal(saved.entry.modelId, 'test-model')
  assert.equal(saved.entry.modelHash, 'hash-a')
  assert.equal(saved.entry.source, 'workshop')
  assert.equal(saved.entry.status, 'ok')
  assert.equal(saved.entry.hash, saved.id)
  assert.equal(saved.entry.createdAt, 1000)
  assert.equal(saved.entry.usedAt, 1000)
  assert.equal(saved.entry.disabled, false)
  assert.equal(saved.entry.incompatible, false)
  assert.match(saved.entry.programHash, /^[a-f0-9]{64}$/)
  assert.ok(saved.entry.bytes > 0)
  const file = entryPath(stateDir, 'test-model', saved.id)
  assert.equal(fs.existsSync(file), true)
  assert.equal(fs.statSync(file).size, saved.entry.bytes)
  assert.equal(fs.existsSync(path.join(stateDir, 'live2d-motions', 'index.json')), true)
  const raw = readJson(file)
  assert.equal(raw.format, 'lysmor-live2d-workshop-entry')
  assert.equal(raw.meta.id, saved.id)
  assert.equal(raw.program.name, '探头招手')
  assert.equal(raw.clip.tracks[0].control, 'ParamAngleZ')

  // 模拟进程重启：新实例读取同一 stateDir
  const ws2 = createWorkshop({ stateDir, now, catalog: CAT })
  const listed = ws2.list({ modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(listed.ok, true)
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.entries[0].id, saved.id)
  assert.equal(listed.entries[0].bytes, saved.entry.bytes)
  assert.deepEqual(listed.corrupt, [])
  assert.ok(listed.totalBytes >= saved.entry.bytes)

  const previewed = ws2.preview({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(previewed.ok, true)
  assert.equal(previewed.clip.durationMs, 1200)
  assert.equal(previewed.clip.loop, false)
  assert.equal(previewed.clip.fadeInMs, 200)
  assert.equal(previewed.clip.fadeOutMs, 300)
  assert.equal(previewed.clip.tracks.length, 1)
  assert.equal(previewed.clip.tracks[0].control, 'ParamAngleZ')
  assert.equal(previewed.clip.tracks[0].keys.length, 3)
  assert.equal(previewed.entry.usedAt, 1000, 'preview 不更新 usedAt')

  clock = 3000
  const loaded = ws2.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(loaded.ok, true)
  assert.equal(loaded.entry.usedAt, 3000)
  assert.equal(loaded.clip.durationMs, 1200)
  assert.equal(loaded.clip.tracks[0].rawControl, 'ParamAngleZ')
  assert.equal(readJson(file).meta.usedAt, 3000)

  const ws3 = createWorkshop({ stateDir, now: () => 9999, catalog: CAT })
  assert.equal(ws3.list({ modelId: 'test-model', modelHash: 'hash-a' }).entries[0].usedAt, 3000)
  const stats = ws3.stats()
  assert.equal(stats.ok, true)
  assert.equal(stats.entries, 1)
  assert.equal(stats.enabled, 1)
  assert.equal(stats.disabled, 0)
  assert.equal(stats.corrupt, 0)
  assert.equal(stats.maxEntries, 200)
  assert.equal(stats.maxBytes, 50 * 1024 * 1024)
  assert.ok(stats.totalBytes >= saved.entry.bytes)

  assert.deepEqual(ws3.delete({ id: saved.id, modelId: 'test-model' }), { ok: true, id: saved.id })
  assert.equal(fs.existsSync(file), false)
  assert.equal(ws3.load({ id: saved.id, modelId: 'test-model' }).code, 'NOT_FOUND')
  assert.equal(ws3.list({ modelId: 'test-model' }).entries.length, 0)
  assert.equal(ws3.stats().entries, 0)
  assert.equal(ws3.delete({ id: saved.id, modelId: 'test-model' }).code, 'NOT_FOUND')
})

test('工坊更严格规格：name/schemaVersion/status/duration/fade/tracks/keys/总 keys 限制', (t) => {
  const stateDir = tmpDir(t)
  const ws = createWorkshop({ stateDir, catalog: CAT })
  const save = (overrides = {}, program = baseProgram(), name = 'spec') => ws.save({
    name, program, modelId: 'test-model', modelHash: 'hash-a', ...overrides,
  })
  const reject = (res, code, label) => {
    assert.equal(res.ok, false, `${label}: ${JSON.stringify(res)}`)
    if (code) assert.equal(res.code, code, label)
  }

  reject(save({}, baseProgram(), ''), 'INVALID_NAME', 'empty name')
  reject(save({}, baseProgram(), '   '), 'INVALID_NAME', 'blank name')
  reject(save({}, baseProgram(), 'a'.repeat(65)), 'INVALID_NAME', 'name 65')
  reject(save({}, baseProgram(), 'bad\nname'), 'INVALID_NAME', 'control char name')
  reject(save({}, null), 'INVALID_PROGRAM', 'program null')
  reject(save({}, [], 'arr'), 'INVALID_PROGRAM', 'program array')

  reject(save({ name: 'status-u' }, baseProgram({ status: 'unsupported' })), 'UNSUPPORTED', 'status unsupported')
  reject(save({ name: 'status-x' }, baseProgram({ status: 'weird' })), 'INVALID_STATUS', 'status invalid')
  reject(save({ name: 'sv' }, baseProgram({ schemaVersion: 2 })), 'SCHEMA_INVALID', 'schemaVersion 2')
  const noSv = baseProgram()
  delete noSv.schemaVersion
  reject(save({ name: 'sv0' }, noSv), 'SCHEMA_INVALID', 'schemaVersion missing')

  for (const d of [499, 8001]) reject(save({ name: 'd' + d }, baseProgram({ durationMs: d })), 'LIMIT_EXCEEDED', 'duration ' + d)
  reject(save({ name: 'd-str' }, baseProgram({ durationMs: '1200' })), 'SCHEMA_INVALID', 'duration string')
  for (const f of [199, 0, 501]) {
    reject(save({ name: 'fin' + f }, baseProgram({ fadeInMs: f })), 'LIMIT_EXCEEDED', 'fadeIn ' + f)
    reject(save({ name: 'fout' + f }, baseProgram({ fadeOutMs: f })), 'LIMIT_EXCEEDED', 'fadeOut ' + f)
  }
  const noFadeIn = baseProgram()
  delete noFadeIn.fadeInMs
  reject(save({ name: 'nofin' }, noFadeIn), 'SCHEMA_INVALID', 'fadeIn missing')
  const noFadeOut = baseProgram()
  delete noFadeOut.fadeOutMs
  reject(save({ name: 'nofout' }, noFadeOut), 'SCHEMA_INVALID', 'fadeOut missing')
  reject(save({ name: 'fstr' }, baseProgram({ fadeInMs: '200' })), 'SCHEMA_INVALID', 'fadeIn string')

  reject(save({ name: 't0' }, baseProgram({ tracks: [] })), 'LIMIT_EXCEEDED', 'tracks 0')
  const manyTracks = Array.from({ length: 25 }, () => ({ control: 'ParamAngleZ', blend: 'additive', keys: keys3(0.5) }))
  reject(save({ name: 't25' }, baseProgram({ tracks: manyTracks })), 'LIMIT_EXCEEDED', 'tracks 25')

  reject(save({ name: 'k2' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0], [1, 0]] }] })), 'LIMIT_EXCEEDED', 'keys 2')
  reject(save({ name: 'k25' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: makeKeys(25) }] })), 'LIMIT_EXCEEDED', 'keys 25')
  const t11k24 = Array.from({ length: 11 }, () => ({ control: 'ParamAngleZ', blend: 'additive', keys: makeKeys(24, 0.5) }))
  reject(save({ name: 'total264' }, baseProgram({ tracks: t11k24 })), 'LIMIT_EXCEEDED', 'total keys 264')

  // 端点归零 / 中间非零（显著性）
  const badFirst = [[0, 0.2, 'linear'], [0.5, 0.8, 'linear'], [1, 0, 'linear']]
  const badLast = [[0, 0, 'linear'], [0.5, 0.8, 'linear'], [1, 0.1, 'linear']]
  reject(save({ name: 'ep-first' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: badFirst }] })), 'ENDPOINTS_NONZERO', 'first nonzero')
  reject(save({ name: 'ep-last' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: badLast }] })), 'ENDPOINTS_NONZERO', 'last nonzero')
  reject(save({ name: 'flat0' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0, 'linear'], [1, 0, 'linear']] }] })), 'TOO_FLAT', 'middle zero')
  reject(save({ name: 'flat001' }, baseProgram({ tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0.01, 'linear'], [1, 0, 'linear']] }] })), 'TOO_FLAT', 'middle below significance')

  // 目录/控制归属校验（来自共享校验器）
  reject(save({ name: 'unknown-ctrl' }, baseProgram({ tracks: [{ control: 'ParamNoSuch', blend: 'additive', keys: keys3() }] })), 'UNKNOWN_CONTROL', 'unknown control')
  reject(save({ name: 'tts-ctrl' }, baseProgram({ tracks: [{ control: 'ParamMouthOpenY', blend: 'additive', keys: [[0, 0], [0.5, 0.8], [1, 0]] }] })), 'UNOWNED_OR_LOCKED', 'tts owned')

  // 目录缺失 / 目录身份不一致
  const wsNoCat = createWorkshop({ stateDir: tmpDir(t) })
  reject(wsNoCat.save({ name: 'nocat', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' }), 'CATALOG_REQUIRED', 'no catalog')
  reject(save({ name: 'mismatch-hash', modelHash: 'hash-b' }), 'MODEL_MISMATCH', 'catalog hash mismatch')
  reject(save({ name: 'mismatch-id', modelId: 'other-model' }), 'MODEL_MISMATCH', 'catalog id mismatch')

  // 拒绝的保存不落盘
  assert.equal(ws.list({ includeDisabled: true }).entries.length, 0)

  // 合法边界值与 status=ok
  const ok500 = ws.save({ name: 'ok500', program: baseProgram({ name: 'ok500', durationMs: 500, fadeInMs: 200, fadeOutMs: 200 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(ok500.ok, true, JSON.stringify(ok500))
  const ok8000 = ws.save({ name: 'ok8000', program: baseProgram({ name: 'ok8000', durationMs: 8000, fadeInMs: 500, fadeOutMs: 500 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(ok8000.ok, true, JSON.stringify(ok8000))
  const t24 = Array.from({ length: 24 }, () => ({ control: 'ParamAngleZ', blend: 'additive', keys: keys3(0.5) }))
  const ok24 = ws.save({ name: 'ok24tracks', program: baseProgram({ name: 'ok24tracks', tracks: t24 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(ok24.ok, true, JSON.stringify(ok24))
  const okKeys24 = ws.save({ name: 'ok24keys', program: baseProgram({ name: 'ok24keys', tracks: [{ control: 'ParamAngleZ', blend: 'additive', keys: makeKeys(24, 0.5) }] }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(okKeys24.ok, true, JSON.stringify(okKeys24))
  const t10k24 = Array.from({ length: 10 }, () => ({ control: 'ParamAngleZ', blend: 'additive', keys: makeKeys(24, 0.5) }))
  const ok240 = ws.save({ name: 'ok240keys', program: baseProgram({ name: 'ok240keys', tracks: t10k24 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(ok240.ok, true, JSON.stringify(ok240))

  const withStatusOk = baseProgram({ name: 'status-ok', status: 'ok' })
  const okStatus = ws.save({ name: 'status-ok', program: withStatusOk, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(okStatus.ok, true, JSON.stringify(okStatus))
  const stored = readJson(entryPath(stateDir, 'test-model', okStatus.id))
  assert.equal(Object.prototype.hasOwnProperty.call(stored.program, 'status'), false)
  assert.equal(okStatus.entry.status, 'ok')
  const loadedStatus = ws.load({ id: okStatus.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(loadedStatus.ok, true)
  assert.equal(loadedStatus.clip.durationMs, 1200)
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 6)
})

test('id 确定性/规范化与重名规则：同 id 幂等 upsert，重名（不同程序）DUPLICATE_NAME', (t) => {
  const stateDir = tmpDir(t)
  let clock = 100
  const ws = createWorkshop({ stateDir, now: () => clock, catalog: CAT })
  const p = baseProgram()
  const a = ws.save({ name: '动作A', program: p, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(a.ok, true)
  clock = 200
  const b = ws.save({ name: '动作A-改名', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(b.ok, true)
  assert.equal(b.id, a.id, '同一 program+modelId 同 id')
  assert.equal(b.entry.createdAt, 100)
  assert.equal(b.entry.usedAt, 200)
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 1)
  assert.equal(ws.list({ modelId: 'test-model' }).entries[0].name, '动作A-改名')

  // 对象 key 顺序不同但语义相同 → 同 id（canonicalize）
  const reordered = {
    tracks: [{ keys: [[0, 0, 'linear'], [0.5, 0.8, 'linear'], [1, 0, 'linear']], blend: 'additive', control: 'ParamAngleZ' }],
    priority: 2, fadeOutMs: 300, fadeInMs: 200, loop: false, durationMs: 1200, name: '探头招手', schemaVersion: 1,
  }
  const c = ws.save({ name: '动作A-canon', program: reordered, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(c.ok, true, JSON.stringify(c))
  assert.equal(c.id, a.id)
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 1)

  // 同名不同程序 → DUPLICATE_NAME
  const dup = ws.save({ name: '动作A-canon', program: baseProgram({ durationMs: 1500 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(dup.ok, false)
  assert.equal(dup.code, 'DUPLICATE_NAME')
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 1)
  // 不修改调用方传入对象
  const input = baseProgram({ name: undefined })
  delete input.name
  const neutralDir = tmpDir(t)
  const wsNeutral = createWorkshop({ stateDir: neutralDir, catalog: CAT_NEUTRAL })
  const assigned = wsNeutral.save({ name: '未命名动作', program: input, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(assigned.ok, true, JSON.stringify(assigned))
  assert.equal(Object.prototype.hasOwnProperty.call(input, 'name'), false)
  const stored = readJson(entryPath(neutralDir, 'test-model', assigned.id))
  assert.equal(stored.meta.id, assigned.id)
  assert.equal(stored.program.name, '未命名动作')

  // 不同 modelId：同名允许、id 不同
  const ws2 = createWorkshop({ stateDir: tmpDir(t), catalog: CAT_NEUTRAL })
  const modelA = ws2.save({ name: '同名', program: baseProgram(), modelId: 'model-a', modelHash: 'h1' })
  const modelB = ws2.save({ name: '同名', program: baseProgram(), modelId: 'model-b', modelHash: 'h2' })
  assert.equal(modelA.ok, true)
  assert.equal(modelB.ok, true)
  assert.notEqual(modelA.id, modelB.id)
  assert.equal(ws2.list({ modelId: 'model-a' }).entries.length, 1)
  assert.equal(ws2.list({ modelId: 'model-b' }).entries.length, 1)
  // 不同 stateDir 但同 program+modelId → 相同 id（确定性、无状态盐）
  const dirA = tmpDir(t)
  const dirB = tmpDir(t)
  const s1 = createWorkshop({ stateDir: dirA, catalog: CAT }).save({ name: 'x', program: baseProgram({ name: '固定' }), modelId: 'test-model', modelHash: 'hash-a' })
  const s2 = createWorkshop({ stateDir: dirB, catalog: CAT }).save({ name: 'y', program: baseProgram({ name: '固定' }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(s1.ok, true)
  assert.equal(s2.ok, true)
  assert.equal(s1.id, s2.id)
})

test('modelHash 不匹配：load 返回 INCOMPATIBLE 并持久化 disabled；list 默认隐藏、includeDisabled 可见；enable 受兼容性门控', (t) => {
  const stateDir = tmpDir(t)
  let clock = 500
  const ws = createWorkshop({ stateDir, now: () => clock, catalog: CAT })
  const saved = ws.save({ name: '招手', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true)
  const file = entryPath(stateDir, 'test-model', saved.id)
  const before = walk(stateDir).length

  const badLoad = ws.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-b' })
  assert.equal(badLoad.ok, false)
  assert.equal(badLoad.code, 'INCOMPATIBLE')
  const persisted = readJson(file).meta
  assert.equal(persisted.disabled, true)
  assert.equal(persisted.disabledReason, 'incompatible')
  assert.match(persisted.incompatibleReason, /modelHash/)
  assert.equal(walk(stateDir).length, before, '只更新既有条目，不新增外部文件')

  // 已持久化禁用：默认 list 隐藏，includeDisabled 显示 disabled+incompatible
  assert.equal(ws.list({ modelId: 'test-model', modelHash: 'hash-a' }).entries.length, 0)
  const inc = ws.list({ modelId: 'test-model', modelHash: 'hash-a', includeDisabled: true })
  assert.equal(inc.entries.length, 1)
  assert.equal(inc.entries[0].disabled, true)
  assert.equal(inc.entries[0].disabledReason, 'incompatible')
  assert.equal(inc.entries[0].incompatible, true)
  assert.equal(ws.stats().disabled, 1)
  assert.equal(ws.stats().incompatible, 1)

  // 当前参数匹配但条目已被不兼容标记禁用 → DISABLED，直到显式 enable
  const stillDisabled = ws.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(stillDisabled.ok, false)
  assert.equal(stillDisabled.code, 'DISABLED')
  assert.equal(ws.enable({ id: saved.id, modelId: 'test-model', modelHash: 'hash-b' }).code, 'INCOMPATIBLE')
  assert.equal(ws.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' }).code, 'DISABLED')
  const enabled = ws.enable({ id: saved.id, modelId: 'test-model' })
  assert.equal(enabled.ok, true, JSON.stringify(enabled))
  assert.equal(enabled.entry.disabled, false)
  assert.equal(enabled.entry.incompatible, false)
  const good = ws.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(good.ok, true)
  assert.equal(good.clip.durationMs, 1200)

  // 当前默认 catalog 切到 hash-b：list 自动标记不兼容并禁用（无需显式 load）
  const wsNewModel = createWorkshop({ stateDir, now: () => 700, catalog: CAT_B })
  const listExcluded = wsNewModel.list({ modelId: 'test-model' })
  assert.equal(listExcluded.ok, true)
  assert.equal(listExcluded.entries.length, 0)
  assert.equal(readJson(file).meta.disabled, true)
  assert.equal(readJson(file).meta.disabledReason, 'incompatible')
  const listShown = wsNewModel.list({ modelId: 'test-model', includeDisabled: true })
  assert.equal(listShown.entries.length, 1)
  assert.equal(listShown.entries[0].disabled, true)
  assert.equal(listShown.entries[0].incompatible, true)
  assert.match(listShown.entries[0].incompatibleReason, /catalog modelHash/)
  const loadNew = wsNewModel.load({ id: saved.id, modelId: 'test-model' })
  assert.equal(loadNew.code, 'INCOMPATIBLE')
})

test('控制范围不兼容：同 modelHash 但 catalog 缺少控制 → INCOMPATIBLE/禁用；使用原 catalog enable 恢复', (t) => {
  const stateDir = tmpDir(t)
  const wsGood = createWorkshop({ stateDir, catalog: CAT_EXTRA })
  const program = baseProgram({ tracks: [{ control: 'ParamExtraClip', blend: 'additive', keys: keys3(0.6) }] })
  const saved = wsGood.save({ name: '额外控制动作', program, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const wsBad = createWorkshop({ stateDir, catalog: CAT_MISSING })
  const loadBad = wsBad.load({ id: saved.id, modelId: 'test-model' })
  assert.equal(loadBad.ok, false)
  assert.equal(loadBad.code, 'INCOMPATIBLE')
  const shown = wsBad.list({ modelId: 'test-model', includeDisabled: true })
  assert.equal(shown.entries.length, 1)
  assert.equal(shown.entries[0].incompatible, true)
  assert.match(shown.entries[0].incompatibleReason, /control validation failed: UNKNOWN_CONTROL/)
  assert.equal(wsBad.list({ modelId: 'test-model' }).entries.length, 0)
  assert.equal(wsBad.enable({ id: saved.id, modelId: 'test-model' }).code, 'INCOMPATIBLE')
  assert.equal(wsGood.enable({ id: saved.id, modelId: 'test-model' }).ok, true)
  assert.equal(wsGood.load({ id: saved.id, modelId: 'test-model' }).ok, true)
})

test('手动 disable/enable 与 DISABLED 状态、缺失条目 NOT_FOUND', (t) => {
  const stateDir = tmpDir(t)
  const ws = createWorkshop({ stateDir, catalog: CAT })
  const saved = ws.save({ name: '手动禁用', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true)
  const dis = ws.disable({ id: saved.id, modelId: 'test-model' })
  assert.equal(dis.ok, true)
  assert.equal(dis.entry.disabled, true)
  assert.equal(dis.entry.disabledReason, 'manual')
  assert.equal(dis.entry.incompatible, false)
  assert.equal(ws.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' }).code, 'DISABLED')
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 0)
  const incl = ws.list({ modelId: 'test-model', includeDisabled: true })
  assert.equal(incl.entries.length, 1)
  assert.equal(incl.entries[0].disabled, true)
  assert.equal(incl.entries[0].disabledReason, 'manual')
  assert.equal(incl.entries[0].incompatible, false)
  const en = ws.enable({ id: saved.id, modelId: 'test-model' })
  assert.equal(en.ok, true)
  assert.equal(en.entry.disabled, false)
  assert.equal(ws.load({ id: saved.id, modelId: 'test-model' }).ok, true)
  assert.equal(ws.disable({ id: saved.id, modelId: 'other-model' }).code, 'NOT_FOUND')
  assert.equal(ws.enable({ id: saved.id, modelId: 'other-model' }).code, 'NOT_FOUND')
  assert.equal(ws.disable({ id: 'f'.repeat(64), modelId: 'test-model' }).code, 'NOT_FOUND')
  assert.equal(ws.enable({ id: 'f'.repeat(64), modelId: 'test-model' }).code, 'NOT_FOUND')
})

test('LRU：maxEntries 淘汰最旧未使用条目；load 更新 usedAt 保护条目', (t) => {
  const stateDir = tmpDir(t)
  let clock = 1000
  const ws = createWorkshop({ stateDir, now: () => clock, catalog: CAT, maxEntries: 2 })
  const a = ws.save({ name: 'A', program: baseProgram({ name: 'A', durationMs: 1000 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(a.ok, true)
  clock = 2000
  const b = ws.save({ name: 'B', program: baseProgram({ name: 'B', durationMs: 1100 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(b.ok, true)
  clock = 3000
  const usedA = ws.load({ id: a.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(usedA.ok, true)
  assert.equal(usedA.entry.usedAt, 3000)
  clock = 4000
  const c = ws.save({ name: 'C', program: baseProgram({ name: 'C', durationMs: 1200 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(c.ok, true, JSON.stringify(c))
  assert.deepEqual(c.evicted, [b.id])
  assert.equal(fs.existsSync(entryPath(stateDir, 'test-model', b.id)), false)
  assert.equal(fs.existsSync(entryPath(stateDir, 'test-model', a.id)), true)
  assert.equal(fs.existsSync(entryPath(stateDir, 'test-model', c.id)), true)
  const ids = ws.list({ modelId: 'test-model' }).entries.map((e) => e.id).sort()
  assert.deepEqual(ids, [a.id, c.id].sort())
  assert.equal(ws.load({ id: b.id, modelId: 'test-model' }).code, 'NOT_FOUND')
  assert.equal(ws.load({ id: a.id, modelId: 'test-model' }).ok, true)
  const stats = ws.stats()
  assert.equal(stats.entries, 2)
  assert.equal(stats.maxEntries, 2)
  const index = readJson(path.join(stateDir, 'live2d-motions', 'index.json'))
  assert.equal(index.entries.length, 2)
  assert.equal(index.entries.some((e) => e.id === b.id), false)
})

test('LRU：maxBytes 淘汰最旧；单条超过 maxBytes 返回 LIMIT_EXCEEDED 且不落盘', (t) => {
  // 先测量两条目各自大小
  const probeDirA = tmpDir(t)
  const probeDirB = tmpDir(t)
  const probeA = createWorkshop({ stateDir: probeDirA, catalog: CAT }).save({ name: '测大小A', program: baseProgram({ name: '测大小A', durationMs: 1000 }), modelId: 'test-model', modelHash: 'hash-a' })
  const probeB = createWorkshop({ stateDir: probeDirB, catalog: CAT }).save({ name: '测大小B', program: baseProgram({ name: '测大小B', durationMs: 1100 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(probeA.ok, true)
  assert.equal(probeB.ok, true)
  const maxBytes = Math.max(probeA.entry.bytes, probeB.entry.bytes) + 30
  assert.ok(maxBytes < probeA.entry.bytes + probeB.entry.bytes)

  const stateDir = tmpDir(t)
  let clock = 100
  const ws = createWorkshop({ stateDir, now: () => clock, catalog: CAT, maxBytes })
  const a = ws.save({ name: '测大小A', program: baseProgram({ name: '测大小A', durationMs: 1000 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(a.ok, true, JSON.stringify(a))
  assert.ok(a.entry.bytes <= maxBytes)
  clock = 200
  const b = ws.save({ name: '测大小B', program: baseProgram({ name: '测大小B', durationMs: 1100 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(b.ok, true, JSON.stringify(b))
  assert.deepEqual(b.evicted, [a.id])
  const listed = ws.list({ modelId: 'test-model' })
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.entries[0].id, b.id)
  assert.ok(listed.totalBytes <= maxBytes)
  assert.equal(ws.stats().totalBytes <= maxBytes, true)
  assert.equal(fs.existsSync(entryPath(stateDir, 'test-model', a.id)), false)

  const tinyDir = tmpDir(t)
  const tiny = createWorkshop({ stateDir: tinyDir, catalog: CAT, maxBytes: 100 })
  const tooBig = tiny.save({ name: '太大', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(tooBig.ok, false)
  assert.equal(tooBig.code, 'LIMIT_EXCEEDED')
  assert.equal(tiny.list({ includeDisabled: true }).entries.length, 0)
  assert.equal(walk(tinyDir).filter((f) => f.rel.endsWith('.json') && !f.rel.endsWith('index.json')).length, 0)
})

test('损坏条目/索引：load 返回 CORRUPT，list 跳过并报告，repair 重建索引且不删除损坏数据', (t) => {
  const stateDir = tmpDir(t)
  const ws = createWorkshop({ stateDir, catalog: CAT })
  const a = ws.save({ name: '健康A', program: baseProgram({ name: '健康A', durationMs: 1000 }), modelId: 'test-model', modelHash: 'hash-a' })
  const b = ws.save({ name: '将损坏B', program: baseProgram({ name: '将损坏B', durationMs: 1300 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  const fileA = entryPath(stateDir, 'test-model', a.id)
  const fileB = entryPath(stateDir, 'test-model', b.id)
  fs.writeFileSync(fileA, '{not valid json', 'utf8')
  assert.equal(ws.load({ id: a.id, modelId: 'test-model' }).code, 'CORRUPT')
  let listed = ws.list({ modelId: 'test-model' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.entries.map((e) => e.id), [b.id])
  assert.equal(listed.corrupt.length, 1)
  assert.equal(listed.corrupt[0].code, 'CORRUPT')
  assert.equal(listed.corrupt[0].id, a.id)
  assert.equal(ws.stats().entries, 1)
  assert.equal(ws.stats().corrupt, 1)

  let repaired = ws.repair()
  assert.equal(repaired.ok, true)
  assert.equal(repaired.indexRebuilt, true)
  assert.deepEqual(repaired.entries.map((e) => e.id), [b.id])
  assert.equal(repaired.corrupt.length, 1)
  assert.equal(repaired.corrupt[0].id, a.id)
  const indexFile = path.join(stateDir, 'live2d-motions', 'index.json')
  const idx = readJson(indexFile)
  assert.equal(idx.entries.length, 1)
  assert.equal(idx.entries[0].id, b.id)
  assert.equal(fs.existsSync(fileA), true, 'repair 不擅自删除损坏文件')

  // 损坏 index.json 时 list/load 仍从条目文件恢复；repair 重建
  fs.writeFileSync(indexFile, 'garbage{{{', 'utf8')
  assert.equal(ws.list({ modelId: 'test-model' }).entries.length, 1)
  assert.equal(ws.load({ id: b.id, modelId: 'test-model' }).ok, true)
  repaired = ws.repair()
  assert.equal(repaired.ok, true)
  assert.equal(repaired.corrupt.length, 1)
  assert.equal(readJson(indexFile).entries.length, 1)

  // JSON 合法但形状被篡改也算 CORRUPT
  fs.writeFileSync(fileB, JSON.stringify({ format: 'wrong', meta: {}, program: {}, clip: {} }), 'utf8')
  assert.equal(ws.load({ id: b.id, modelId: 'test-model' }).code, 'CORRUPT')
  listed = ws.list({ modelId: 'test-model' })
  assert.equal(listed.entries.length, 0)
  assert.equal(listed.corrupt.length, 2)
  fs.writeFileSync(fileB, JSON.stringify({ format: 'lysmor-live2d-workshop-entry', formatVersion: 1, meta: JSON.parse(fs.readFileSync(fileB, 'utf8')).meta, program: { schemaVersion: 1 }, clip: {} }), 'utf8')
  assert.equal(ws.load({ id: b.id, modelId: 'test-model' }).code, 'CORRUPT')
  // 删除损坏条目仍可清理
  assert.equal(ws.delete({ id: a.id, modelId: 'test-model' }).ok, true)
  assert.equal(fs.existsSync(fileA), false)
  assert.equal(ws.load({ id: a.id, modelId: 'test-model' }).code, 'NOT_FOUND')
})

test('exportMotion3：生成合法 Motion3 JSON（Meta/Curves/Segments），写独立目录，绝不覆盖', (t) => {
  const workspace = tmpDir(t)
  const stateDir = path.join(workspace, 'state')
  const outDir = path.join(workspace, 'exports', 'nested')
  const ws = createWorkshop({ stateDir, now: () => 500, catalog: CAT })
  const rich = baseProgram({
    name: '导出动作',
    durationMs: 1200,
    loop: true,
    tracks: [
      { control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0.8, 'linear'], [1, 0, 'linear']] },
      { control: 'ParamArmRA', blend: 'override', keys: [[0, 0, 'linear'], [0.3, 0.6, 'linear'], [1, 0, 'linear']] },
    ],
    stageTracks: [{ property: 'x', from: -0.5, to: 0.5, start: 0, end: 1, easing: 'easeOutCubic' }],
    cameraTracks: [{ property: 'zoom', from: 1, to: 1.2, start: 0, end: 1, easing: 'easeInOutCubic' }],
  })
  const saved = ws.save({ name: '导出动作', program: rich, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  const res = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir })
  assert.equal(res.ok, true, JSON.stringify(res))
  const expectedGroup = WORKSHOP_EXPORT_PREFIX + saved.entry.hash
  assert.equal(res.group, expectedGroup)
  assert.equal(path.basename(res.path), expectedGroup + '.motion3.json')
  assert.equal(res.path, path.join(outDir, expectedGroup + '.motion3.json'))
  assert.equal(fs.existsSync(res.path), true)
  const doc = readJson(res.path)
  assert.equal(doc.Meta.Version, 3)
  assert.equal(doc.Meta.Fps, 30)
  assert.equal(doc.Meta.Duration, 1.2)
  assert.equal(doc.Meta.Loop, true)
  assert.equal(doc.Meta.CurveCount, 2)
  assert.equal(doc.Meta.TotalSegmentCount, 4)
  assert.equal(doc.Meta.TotalPointCount, 6)
  assert.equal(doc.Meta.UserDataCount, 0)
  assert.equal(doc.Curves.length, 2)
  assert.equal(res.curves, 2)
  assert.deepEqual(doc.Curves[0], {
    Target: 'Parameter', Id: 'ParamAngleZ',
    Segments: [0, 0, 0, 0.6, 24, 0, 1.2, 0],
  })
  assert.deepEqual(doc.Curves[1], {
    Target: 'Parameter', Id: 'ParamArmRA',
    Segments: [0, 0, 0, 0.36, 0.6, 0, 1.2, 0],
  })
  // 导出是显式、独立的：工作区中新增文件只允许在 stateDir 或 outDir 下
  for (const f of walk(workspace)) {
    assert.ok(
      f.abs.startsWith(stateDir + path.sep) || f.abs.startsWith(path.join(workspace, 'exports') + path.sep),
      'unexpected file outside stateDir/outDir: ' + f.rel,
    )
  }
  assert.equal(walk(outDir).length, 1)

  // 第二次导出同目标：E_EXISTS，不覆盖既有内容
  const contentBefore = fs.readFileSync(res.path, 'utf8')
  const again = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir })
  assert.equal(again.ok, false)
  assert.equal(again.code, 'E_EXISTS')
  assert.equal(fs.readFileSync(res.path, 'utf8'), contentBefore)

  // 预置同名上游文件：绝不覆盖
  const saved2 = ws.save({ name: '导出动作2', program: baseProgram({ name: '导出动作2' }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved2.ok, true)
  const target2 = path.join(outDir, WORKSHOP_EXPORT_PREFIX + saved2.entry.hash + '.motion3.json')
  fs.writeFileSync(target2, 'UPSTREAM_KEEP_ME', 'utf8')
  const collide = ws.exportMotion3({ id: saved2.id, modelId: 'test-model', modelHash: 'hash-a', outDir })
  assert.equal(collide.ok, false)
  assert.equal(collide.code, 'E_EXISTS')
  assert.equal(fs.readFileSync(target2, 'utf8'), 'UPSTREAM_KEEP_ME')

  // 导出不更新 usedAt（只读操作）
  assert.equal(readJson(entryPath(stateDir, 'test-model', saved.id)).meta.usedAt, 500)
})

test('exportMotion3：outDir 位于 assets/live2d/model 一律 E_MODEL_DIR；非法/文件 outDir 拒绝；未知/禁用/不兼容条目拒绝', (t) => {
  const tmp = tmpDir(t)
  const ws = createWorkshop({ stateDir: path.join(tmp, 'state'), catalog: CAT })
  const saved = ws.save({ name: '导出安全', program: baseProgram({ name: '导出安全', loop: false, durationMs: 800 }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true)
  const group = WORKSHOP_EXPORT_PREFIX + saved.entry.hash
  const forbidden = [
    path.join(tmp, 'assets', 'live2d', 'model'),
    path.join(tmp, 'assets', 'live2d', 'model', 'deepseek-niang'),
    path.join(tmp, 'assets', 'live2d', 'model', 'deepseek-niang', 'motions'),
    path.join(tmp, 'ASSETS', 'LIVE2D', 'MODEL', 'X'),
    path.join(PLUGIN_ROOT, 'assets', 'live2d', 'model', 'deepseek-niang'),
  ]
  for (const outDir of forbidden) {
    const res = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir })
    assert.equal(res.ok, false, outDir)
    assert.equal(res.code, 'E_MODEL_DIR', outDir)
    assert.equal(fs.existsSync(path.join(outDir, group + '.motion3.json')), false)
  }
  for (const outDir of [path.join(tmp, 'assets', 'live2d', 'model', 'newdir')]) {
    assert.equal(fs.existsSync(outDir), false, '越界目录不应被创建')
  }
  const packageModelDir = path.join(PLUGIN_ROOT, 'assets', 'live2d', 'model', 'deepseek-niang')
  if (fs.existsSync(packageModelDir)) {
    assert.equal(fs.readdirSync(packageModelDir).some((n) => n.startsWith(WORKSHOP_EXPORT_PREFIX)), false)
  }
  for (const outDir of ['', '   ', null, undefined]) {
    const res = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir })
    assert.equal(res.ok, false)
    assert.equal(res.code, 'E_INVALID_OUTDIR')
  }
  const fileOut = path.join(tmp, 'not-a-dir.txt')
  fs.writeFileSync(fileOut, 'x', 'utf8')
  assert.equal(ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir: fileOut }).code, 'E_INVALID_OUTDIR')
  // outDir 位于状态动作目录内也不允许（避免污染状态扫描）
  assert.equal(ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir: path.join(tmp, 'state', 'live2d-motions', 'test-model') }).code, 'E_INVALID_OUTDIR')

  // 未知条目 / 不兼容 / 禁用
  assert.equal(ws.exportMotion3({ id: 'a'.repeat(64), modelId: 'test-model', outDir: path.join(tmp, 'out') }).code, 'NOT_FOUND')
  const mismatch = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-wrong', outDir: path.join(tmp, 'out') })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'INCOMPATIBLE')
  assert.equal(ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir: path.join(tmp, 'out') }).code, 'DISABLED')
  assert.equal(fs.existsSync(path.join(tmp, 'out')), false)

  // 全新的独立目录 + loop=false 正常导出
  const out2 = path.join(tmp, 'independent-export')
  const ok = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir: out2 })
  // 上一步条目已被不兼容标记禁用，需先 enable
  assert.equal(ok.ok, false)
  assert.equal(ok.code, 'DISABLED')
  assert.equal(ws.enable({ id: saved.id, modelId: 'test-model' }).ok, true)
  const ok2 = ws.exportMotion3({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a', outDir: out2 })
  assert.equal(ok2.ok, true, JSON.stringify(ok2))
  assert.equal(readJson(ok2.path).Meta.Loop, false)
  assert.equal(readJson(ok2.path).Meta.Duration, 0.8)
})

test('路径穿越/modelId/modelHash 安全：拒绝非法段，显示名不参与路径，id 非法即 NOT_FOUND', (t) => {
  const tmp = tmpDir(t)
  const workspace = path.join(tmp, 'work')
  const stateDir = path.join(workspace, 'state')
  fs.mkdirSync(workspace, { recursive: true })
  const ws = createWorkshop({ stateDir, catalog: CAT })
  for (const bad of ['../escape', 'a/b', 'a\\b', '..', '.', '', 'a b', 'a\u0000b', 'C:evil', 'x'.repeat(65), '-leading', '.hidden']) {
    const res = ws.save({ name: 'bad-model', program: baseProgram(), modelId: bad, modelHash: 'hash-a' })
    assert.equal(res.ok, false, bad)
    assert.equal(res.code, 'INVALID_MODEL_ID', bad)
  }
  for (const bad of ['../bad', 'a/b', 'a\\b', '', '..', '.', 'a b', 'x'.repeat(201)]) {
    const res = ws.save({ name: 'bad-hash', program: baseProgram(), modelId: 'test-model', modelHash: bad })
    assert.equal(res.ok, false, bad)
    assert.equal(res.code, 'INVALID_MODEL_HASH', bad)
  }
  assert.equal(fs.existsSync(stateDir), false, '全部拒绝时不创建状态目录')
  assert.equal(fs.existsSync(path.join(tmp, 'escape')), false)
  assert.equal(fs.existsSync(path.join(workspace, 'escape')), false)

  // 显示名可含斜杠/点点，但只作元数据，绝不用于路径；文件仍在 stateDir 内
  const saved = ws.save({ name: '../../escape-name', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  assert.equal(saved.entry.name, '../../escape-name')
  const files = walk(workspace)
  assert.ok(files.length >= 2)
  for (const f of files) assert.ok(f.abs.startsWith(stateDir + path.sep), f.rel)
  assert.equal(fs.existsSync(entryPath(stateDir, 'test-model', saved.id)), true)
  assert.equal(fs.existsSync(path.join(workspace, 'escape-name')), false)

  // load/delete/preview/enable/disable 非法 id 或穿越 modelId 不越界
  for (const id of ['../outside', '..\\outside', '', 'A'.repeat(64), 'g'.repeat(64), saved.id.slice(0, 63)]) {
    assert.equal(ws.load({ id, modelId: 'test-model' }).code, 'NOT_FOUND', id)
    assert.equal(ws.delete({ id, modelId: 'test-model' }).code, 'NOT_FOUND', id)
    assert.equal(ws.preview({ id, modelId: 'test-model' }).code, 'NOT_FOUND', id)
  }
  for (const bad of ['../escape', 'a/b', '..']) {
    assert.equal(ws.load({ id: saved.id, modelId: bad }).code, 'INVALID_MODEL_ID')
    assert.equal(ws.delete({ id: saved.id, modelId: bad }).code, 'INVALID_MODEL_ID')
    assert.equal(ws.list({ modelId: bad }).code, 'INVALID_MODEL_ID')
  }
  const outside = path.join(workspace, 'outside.json')
  fs.writeFileSync(outside, 'IMPORTANT', 'utf8')
  assert.equal(ws.load({ id: '../outside', modelId: 'test-model' }).code, 'NOT_FOUND')
  assert.equal(fs.readFileSync(outside, 'utf8'), 'IMPORTANT')
})

test('状态独立于模型目录：模型目录删除重建后动作仍在；安装的模型目录未被写入', (t) => {
  const tmp = tmpDir(t)
  const workspace = path.join(tmp, 'work')
  const stateDir = path.join(workspace, 'state')
  const fakeModelDir = path.join(workspace, 'assets', 'live2d', 'model', 'deepseek-niang')
  fs.mkdirSync(fakeModelDir, { recursive: true })
  fs.writeFileSync(path.join(fakeModelDir, 'model.model3.json'), '{"Version":3}', 'utf8')
  const ws = createWorkshop({ stateDir, catalog: CAT })
  const saved = ws.save({ name: '永久动作', program: baseProgram({ name: '永久动作' }), modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(saved.ok, true)
  const before = snapshotDir(fakeModelDir)
  assert.deepEqual(before, [{ rel: 'model.model3.json', size: 13 }])

  // 模拟 fetch-test-avatar --force：整个模型目录删除并重建
  fs.rmSync(fakeModelDir, { recursive: true, force: true })
  fs.mkdirSync(fakeModelDir, { recursive: true })
  fs.writeFileSync(path.join(fakeModelDir, 'model.model3.json'), '{"Version":3,"rebuilt":true}', 'utf8')
  const afterModel = snapshotDir(fakeModelDir)
  assert.equal(afterModel.length, 1)
  assert.ok(afterModel[0].size > 13)

  const wsRestarted = createWorkshop({ stateDir, catalog: CAT })
  const list = wsRestarted.list({ modelId: 'test-model' })
  assert.equal(list.entries.length, 1)
  assert.equal(list.entries[0].id, saved.id)
  const loaded = wsRestarted.load({ id: saved.id, modelId: 'test-model', modelHash: 'hash-a' })
  assert.equal(loaded.ok, true)
  assert.equal(loaded.clip.durationMs, 1200)
  // 状态目录与模型目录互不嵌套：写入只发生在 stateDir
  for (const f of walk(workspace)) {
    const inState = f.abs.startsWith(stateDir + path.sep)
    const inModel = f.abs.startsWith(fakeModelDir + path.sep)
    assert.ok(inState || inModel, 'unexpected file: ' + f.rel)
    if (inModel) assert.equal(f.abs, path.join(fakeModelDir, 'model.model3.json'))
  }

  // 真实安装的模型目录（若存在）在工坊操作前后逐项不变
  const realModelDir = path.join(PLUGIN_ROOT, 'assets', 'live2d', 'model', 'deepseek-niang')
  if (fs.existsSync(realModelDir)) {
    const snapBefore = snapshotDir(realModelDir)
    const wsRealDir = createWorkshop({ stateDir: path.join(tmp, 'state-real-check'), catalog: CAT })
    const s = wsRealDir.save({ name: '只读模型检查', program: baseProgram(), modelId: 'test-model', modelHash: 'hash-a' })
    assert.equal(s.ok, true)
    assert.equal(wsRealDir.load({ id: s.id, modelId: 'test-model' }).ok, true)
    wsRealDir.exportMotion3({ id: s.id, modelId: 'test-model', outDir: path.join(tmp, 'real-check-export') })
    assert.deepEqual(snapshotDir(realModelDir), snapBefore)
  }
})

test('真实 Rig Catalog：保持 modelId/modelHash 一致时保存 ParamAngleZ 工坊动作并可重载/导出', (t) => {
  const realCat = loadRigCatalog({ assetsDir: path.join(PLUGIN_ROOT, 'assets', 'live2d') })
  if (!realCat || realCat.ok === false) {
    console.error('[workshop test] real live2d assets unavailable, skipping real-catalog case:', realCat && realCat.error)
    return
  }
  assert.equal(typeof realCat.modelHash, 'string')
  assert.ok(realCat.modelHash.length > 0)
  assert.ok(realCat.controls.some((c) => c.id === 'ParamAngleZ'))
  const stateDir = tmpDir(t)
  let clock = 5000
  const ws = createWorkshop({ stateDir, now: () => clock, catalog: realCat })
  const program = baseProgram({
    name: '真实目录歪头',
    durationMs: 1500,
    fadeInMs: 200,
    fadeOutMs: 300,
    tracks: [
      { control: 'ParamAngleZ', blend: 'additive', keys: [[0, 0, 'linear'], [0.25, 0.7, 'linear'], [0.6, 0.4, 'linear'], [1, 0, 'linear']] },
      { control: 'ParamAngleX', blend: 'additive', keys: [[0, 0, 'linear'], [0.5, 0.35, 'linear'], [1, 0, 'linear']] },
    ],
  })
  const saved = ws.save({ name: '真实目录歪头', program, modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(saved.ok, true, JSON.stringify(saved))
  clock = 6000
  const ws2 = createWorkshop({ stateDir, now: () => clock, catalog: realCat })
  const listed = ws2.list({ modelId: realCat.modelId })
  assert.equal(listed.ok, true)
  assert.equal(listed.entries.length, 1)
  assert.equal(listed.entries[0].id, saved.id)
  assert.equal(listed.entries[0].disabled, false)
  const loaded = ws2.load({ id: saved.id, modelId: realCat.modelId, modelHash: realCat.modelHash })
  assert.equal(loaded.ok, true, JSON.stringify(loaded))
  assert.equal(loaded.entry.usedAt, 6000)
  const clipTrack = loaded.clip.tracks.find((tr) => tr.control === 'ParamAngleZ')
  assert.ok(clipTrack)
  assert.equal(clipTrack.rawControl, 'ParamAngleZ')
  assert.equal(clipTrack.min, -30)
  assert.equal(clipTrack.max, 30)
  assert.equal(clipTrack.keys.length, 4)
  const outDir = path.join(tmpDir(t), 'real-export')
  const exported = ws2.exportMotion3({ id: saved.id, modelId: realCat.modelId, modelHash: realCat.modelHash, outDir })
  assert.equal(exported.ok, true, JSON.stringify(exported))
  const doc = readJson(exported.path)
  const curve = doc.Curves.find((c) => c.Id === 'ParamAngleZ')
  assert.ok(curve)
  assert.equal(curve.Target, 'Parameter')
  // 0.7 * 30 = 21；0.4 * 30 = 12；时间缩放 1.5s
  assert.deepEqual(curve.Segments, [0, 0, 0, 0.375, 21, 0, 0.9, 12, 0, 1.5, 0])

  // 同一真实目录换一个 modelHash 视角 → 不兼容并禁用
  const otherHash = realCat.modelHash.slice(0, -1) + (realCat.modelHash.endsWith('0') ? '1' : '0')
  const wsOther = createWorkshop({ stateDir, catalog: { ...realCat, modelHash: otherHash } })
  const bad = wsOther.load({ id: saved.id, modelId: realCat.modelId })
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 'INCOMPATIBLE')
  const hidden = wsOther.list({ modelId: realCat.modelId })
  assert.equal(hidden.entries.length, 0)
  const shown = wsOther.list({ modelId: realCat.modelId, includeDisabled: true })
  assert.equal(shown.entries.length, 1)
  assert.equal(shown.entries[0].incompatible, true)
})

test('默认上限常量与无目录时只读操作不落盘', (t) => {
  assert.deepEqual(WORKSHOP_LIMITS.nameLength, { min: 1, max: 64 })
  assert.deepEqual(WORKSHOP_LIMITS.durationMs, { min: 500, max: 8000 })
  assert.deepEqual(WORKSHOP_LIMITS.fadeMs, { min: 200, max: 500 })
  assert.deepEqual(WORKSHOP_LIMITS.tracks, { min: 1, max: 24 })
  assert.deepEqual(WORKSHOP_LIMITS.keysPerTrack, { min: 3, max: 24 })
  assert.equal(WORKSHOP_LIMITS.totalKeys, 256)
  assert.equal(WORKSHOP_LIMITS.maxEntries, 200)
  assert.equal(WORKSHOP_LIMITS.maxBytes, 50 * 1024 * 1024)
  const stateDir = path.join(tmpDir(t), 'never-created')
  const ws = createWorkshop({ stateDir, catalog: CAT })
  assert.deepEqual(ws.list().entries, [])
  assert.equal(ws.stats().entries, 0)
  assert.equal(ws.load({ id: 'a'.repeat(64), modelId: 'test-model' }).code, 'NOT_FOUND')
  assert.equal(fs.existsSync(stateDir), false, '只读操作不应创建状态目录')
  assert.throws(() => createWorkshop({}), TypeError)
  assert.throws(() => createWorkshop({ stateDir: '' }), TypeError)
})
