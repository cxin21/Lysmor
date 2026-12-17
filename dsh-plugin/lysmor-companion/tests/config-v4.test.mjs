/** M4-5 配置 schema v4（§3.9 / §7.3）：默认值、纯迁移函数、备份/写回/损坏回退与归一化。
 *  说明：config.js 在 import 时固化 CONFIG_DIR/CONFIG_PATH，涉及磁盘的用例统一在子进程里用
 *  LYSMOR_COMPANION_DIR 临时目录隔离，避免与同进程其他测试共享模块缓存。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const configFile = path.join(pluginRoot, 'src', 'config.js')
const configUrl = pathToFileURL(configFile).href
const cfgMod = await import(configUrl)
const { DEFAULTS, normalizeConfig, migrateConfig } = cfgMod

function runInDir(dir, body) {
  const script = [
    "import fs from 'node:fs'",
    "import path from 'node:path'",
    'const mod = await import(' + JSON.stringify(configUrl) + ')',
    'const result = await (async () => {',
    body,
    '})()',
    "console.log('__RESULT__' + JSON.stringify(result))",
  ].join('\n')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, LYSMOR_COMPANION_DIR: dir },
    timeout: 30000,
  })
  if (r.status !== 0) throw new Error('child failed status=' + r.status + '\nstdout:' + r.stdout + '\nstderr:' + r.stderr)
  const lines = String(r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('__RESULT__'))
  assert.ok(lines.length > 0, 'child must print __RESULT__: ' + r.stdout)
  return JSON.parse(lines[lines.length - 1].slice('__RESULT__'.length))
}

async function withTmp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-v4-'))
  try { return await fn(dir) } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}

test('DEFAULTS v4：schemaVersion=4 且 §3.9 新字段默认齐全（现有字段保留）', () => {
  assert.equal(DEFAULTS.schemaVersion, 4)
  assert.equal(DEFAULTS.voice.asr.mode, 'final')
  assert.equal(DEFAULTS.voice.asr.preview, false)
  assert.equal(DEFAULTS.voice.asr.previewMinMs, 400)
  assert.equal(DEFAULTS.voice.asr.reopenMs, 800)
  assert.equal(DEFAULTS.voice.asr.language, 'zh')
  assert.equal(DEFAULTS.voice.asr.maxBytes, 10485760)
  assert.equal(DEFAULTS.voice.tts.concurrency, 2)
  assert.equal(DEFAULTS.voice.tts.cacheSize, 64)
  assert.deepEqual(DEFAULTS.voice.tts.fallback, ['mimo', 'text'])
  assert.equal(DEFAULTS.voice.tts.stream, true)
  assert.equal(DEFAULTS.voice.graceMs, 200)
  assert.equal(DEFAULTS.voice.splitMinFirst, 8)
  assert.equal(DEFAULTS.voice.splitMaxFirst, 60)
  assert.equal(DEFAULTS.voice.splitRest, 32)
  assert.deepEqual(DEFAULTS.interrupt.levels, ['L1', 'L2', 'L3'])
  assert.equal(DEFAULTS.interrupt.bargeCancels, false)
  assert.deepEqual(DEFAULTS.memory, { statusFilter: 'active', recallFormula: 'v2', writerStrict: true })
  assert.deepEqual(DEFAULTS.presence, { defaultPriority: 'normal', expressionHook: true })
  assert.deepEqual(DEFAULTS.obs, { timings: true, events: true, sampleRate: 1.0 })
  assert.equal(DEFAULTS.gate.modelEnabled, true)
  assert.equal(DEFAULTS.gate.modelBudgetMs, 250)
  assert.equal(DEFAULTS.gate.minConfidence, 0.6)
  assert.equal(DEFAULTS.gate.defaultRoute, 'work')
  assert.equal(DEFAULTS.talk.enabled, false)
  assert.equal(DEFAULTS.progress.nudgeEnabled, false)
  assert.equal(DEFAULTS.context.assemblerEnabled, true)
  assert.equal(DEFAULTS.playback.concurrency, 2)
})

test('migrateConfig 纯函数：无 schemaVersion → migrated/fromVersion=0，补默认且保留旧字段/未知键', () => {
  const raw = {
    model: { topP: 0.5 },
    voice: { asr: { language: 'en' }, tts: { concurrency: 3 } },
    legacyFlag: true,
    custom: { keep: [1, 2] },
  }
  const snap = JSON.parse(JSON.stringify(raw))
  const r = migrateConfig(raw)
  assert.equal(r.migrated, true)
  assert.equal(r.fromVersion, 0)
  assert.equal(r.config.schemaVersion, 4)
  assert.equal(r.config.model.topP, 0.5)
  assert.equal(r.config.model.temperature, DEFAULTS.model.temperature, '缺失旧字段由 DEFAULTS 补齐')
  assert.equal(r.config.voice.asr.language, 'en')
  assert.equal(r.config.voice.asr.mode, 'final')
  assert.equal(r.config.voice.asr.preview, false)
  assert.equal(r.config.voice.asr.previewMinMs, 400)
  assert.equal(r.config.voice.asr.reopenMs, 800)
  assert.equal(r.config.voice.tts.concurrency, 3)
  assert.equal(r.config.voice.tts.cacheSize, 64)
  assert.deepEqual(r.config.voice.tts.fallback, ['mimo', 'text'])
  assert.deepEqual(r.config.interrupt.levels, ['L1', 'L2', 'L3'])
  assert.equal(r.config.interrupt.bargeCancels, false)
  assert.deepEqual(r.config.memory, DEFAULTS.memory)
  assert.deepEqual(r.config.presence, DEFAULTS.presence)
  assert.deepEqual(r.config.obs, DEFAULTS.obs)
  assert.equal(r.config.legacyFlag, true, '旧字段保留一版')
  assert.deepEqual(r.config.custom, { keep: [1, 2] }, '未知键原样保留')
  assert.deepEqual(raw, snap, '不修改入参')
  r.config.voice.tts.fallback.push('mutated')
  assert.deepEqual(DEFAULTS.voice.tts.fallback, ['mimo', 'text'], '返回值与 DEFAULTS 不共享数组引用')
})

test('migrateConfig：schemaVersion=3 → 迁移到 4，旧值/旧字段/未知键保留', () => {
  const raw = {
    schemaVersion: 3,
    model: { provider: 'p', model: 'm', maxTokens: 512 },
    voice: { tts: { fallback: ['text'], cacheSize: 12 }, asr: { previewMinMs: 250 } },
    interrupt: { bargeCancels: true, levels: ['L1'] },
    oldOnly: 'keep-me',
  }
  const r = migrateConfig(raw)
  assert.equal(r.migrated, true)
  assert.equal(r.fromVersion, 3)
  assert.equal(r.config.schemaVersion, 4)
  assert.equal(r.config.model.provider, 'p')
  assert.equal(r.config.model.maxTokens, 512)
  assert.deepEqual(r.config.voice.tts.fallback, ['text'])
  assert.equal(r.config.voice.tts.cacheSize, 12)
  assert.equal(r.config.voice.asr.previewMinMs, 250)
  assert.equal(r.config.voice.asr.reopenMs, 800)
  assert.equal(r.config.interrupt.bargeCancels, true)
  assert.deepEqual(r.config.interrupt.levels, ['L1'], '已显式写的值不被默认覆盖')
  assert.equal(r.config.oldOnly, 'keep-me')
  assert.equal(raw.schemaVersion, 3, '纯函数不修改入参')
})

test('migrateConfig：schemaVersion=4 不迁移，原样归一且补齐缺失字段', () => {
  const raw = { schemaVersion: 4, model: { topP: 9 }, legacy: { a: 1 }, voice: { asr: { preview: 'false' } } }
  const r = migrateConfig(raw)
  assert.equal(r.migrated, false)
  assert.equal(r.fromVersion, 4)
  assert.equal(r.config.schemaVersion, 4)
  assert.equal(r.config.model.topP, 1, '归一化仍生效')
  assert.deepEqual(r.config.model.custom, DEFAULTS.model.custom)
  assert.equal(r.config.voice.asr.preview, false)
  assert.equal(r.config.voice.asr.mode, 'final')
  assert.deepEqual(r.config.legacy, { a: 1 })
})

test('migrateConfig：schemaVersion 为数字字符串按数值判断；非法版本号按无版本处理', () => {
  const s3 = migrateConfig({ schemaVersion: '3', foo: 1 })
  assert.equal(s3.migrated, true)
  assert.equal(s3.fromVersion, 3)
  assert.equal(s3.config.schemaVersion, 4)
  assert.equal(s3.config.foo, 1)
  const bad = migrateConfig({ schemaVersion: 'v3', foo: 2 })
  assert.equal(bad.migrated, true)
  assert.equal(bad.fromVersion, 0)
  assert.equal(bad.config.schemaVersion, 4)
  assert.equal(bad.config.foo, 2)
  const nonObj = migrateConfig(null)
  assert.equal(nonObj.migrated, true)
  assert.equal(nonObj.config.schemaVersion, 4)
  assert.equal(nonObj.config.model.topP, DEFAULTS.model.topP)
})

test('normalizeConfig：新布尔字段按旧规则归一，未知键原样保留', () => {
  const { config, fixes } = normalizeConfig({
    voice: { asr: { preview: 'false' } },
    presence: { expressionHook: 0 },
    memory: { writerStrict: 'yes' },
    obs: { timings: '', events: '0' },
    unknownKeep: { nested: [1, 2, 3] },
  })
  assert.equal(config.voice.asr.preview, false)
  assert.equal(config.presence.expressionHook, false)
  assert.equal(config.memory.writerStrict, true)
  assert.equal(config.obs.timings, false)
  assert.equal(config.obs.events, false)
  assert.deepEqual(config.unknownKeep, { nested: [1, 2, 3] })
  const keys = fixes.map((f) => f.key)
  for (const k of ['voice.asr.preview', 'presence.expressionHook', 'memory.writerStrict', 'obs.timings', 'obs.events']) {
    assert.ok(keys.includes(k), '缺少修正回执：' + k)
  }
  for (const f of fixes) assert.ok('from' in f && 'to' in f)
  const clean = normalizeConfig({ voice: { asr: { preview: true } }, presence: { expressionHook: true }, memory: { writerStrict: false }, obs: { timings: true, events: false } })
  assert.deepEqual(clean.fixes, [], '合法布尔不产生 fixes')
})

test('normalizeConfig：新数值字段夹紧/取整/非数字回落默认', () => {
  const { config, fixes } = normalizeConfig({
    voice: { tts: { concurrency: 99, cacheSize: 0 }, asr: { previewMinMs: 'abc', reopenMs: 999999 } },
    obs: { sampleRate: 2 },
  })
  assert.equal(config.voice.tts.concurrency, 4)
  assert.equal(config.voice.tts.cacheSize, 1)
  assert.equal(config.voice.asr.previewMinMs, 400, '非数字回落到 DEFAULTS 的 400')
  assert.equal(config.voice.asr.reopenMs, 30000)
  assert.equal(config.obs.sampleRate, 1)
  const keys = fixes.map((f) => f.key)
  for (const k of ['voice.tts.concurrency', 'voice.tts.cacheSize', 'voice.asr.previewMinMs', 'voice.asr.reopenMs', 'obs.sampleRate']) {
    assert.ok(keys.includes(k), '缺少修正回执：' + k)
  }
  const low = normalizeConfig({ voice: { tts: { cacheSize: 12.7 }, asr: { previewMinMs: -5, reopenMs: -100 } }, obs: { sampleRate: -0.2 } })
  assert.equal(low.config.voice.tts.cacheSize, 13, '整数取整')
  assert.equal(low.config.voice.asr.previewMinMs, 0)
  assert.equal(low.config.voice.asr.reopenMs, 0)
  assert.equal(low.config.obs.sampleRate, 0)
  const valid = normalizeConfig({ voice: { tts: { concurrency: 2, cacheSize: 64 }, asr: { previewMinMs: 400, reopenMs: 800 } }, obs: { sampleRate: 1.0 } })
  assert.deepEqual(valid.fixes, [])
})

test('saveConfig：写入盘的文件强制 schemaVersion=4，保留未知键（子进程隔离）', async () => {
  await withTmp(async (dir) => {
    const out = runInDir(dir, [
      "const r = mod.saveConfig({ schemaVersion: 3, model: { topP: 0.5 }, unknownKeep: { ok: 1 } })",
      "const disk = JSON.parse(fs.readFileSync(path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json'), 'utf8'))",
      'return { ok: r.ok, configVersion: r.config.schemaVersion, disk }',
    ].join('\n'))
    assert.equal(out.ok, true)
    assert.equal(out.configVersion, 4)
    assert.equal(out.disk.schemaVersion, 4)
    assert.equal(out.disk.model.topP, 0.5)
    assert.deepEqual(out.disk.unknownKeep, { ok: 1 })
    assert.equal(out.disk.voice.asr.mode, 'final')
    assert.deepEqual(out.disk.obs, DEFAULTS.obs)
  })
})

test('loadConfig：旧文件（无 schemaVersion）迁移写回 v4 + 生成 config.json.bak（内容=原文件）', async () => {
  await withTmp(async (dir) => {
    const raw = JSON.stringify({ model: { topP: 0.5 }, voice: { asr: { language: 'en' } }, legacyField: { keep: true }, interrupt: { bargeCancels: true } }, null, 2) + '\n'
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      'const raw = ' + JSON.stringify(raw),
      "fs.writeFileSync(p, raw, 'utf8')",
      'const cfg = mod.loadConfig()',
      'const fault = mod.configFault()',
      "const disk = JSON.parse(fs.readFileSync(p, 'utf8'))",
      "const bak = fs.readFileSync(p + '.bak', 'utf8')",
      'return { cfg, fault: fault ? { ok: fault.ok, stage: fault.stage } : null, disk, bak, raw }',
    ].join('\n'))
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.model.topP, 0.5)
    assert.equal(out.cfg.voice.asr.language, 'en')
    assert.equal(out.cfg.voice.asr.mode, 'final')
    assert.deepEqual(out.cfg.legacyField, { keep: true })
    assert.equal(out.cfg.interrupt.bargeCancels, true)
    assert.deepEqual(out.cfg.interrupt.levels, ['L1', 'L2', 'L3'])
    assert.equal(out.disk.schemaVersion, 4, '磁盘写回 schemaVersion:4')
    assert.deepEqual(out.disk.legacyField, { keep: true })
    assert.equal(out.bak, out.raw, '备份必须逐字节等于原文件')
    assert.equal(out.fault, null)
  })
})

test('loadConfig：schemaVersion=3 同样迁移并备份原名原字节', async () => {
  await withTmp(async (dir) => {
    const raw = '{\n  "schemaVersion": 3,\n  "model": {"temperature": 0.7},\n  "old": "yes"\n}'
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      'const raw = ' + JSON.stringify(raw),
      "fs.writeFileSync(p, raw, 'utf8')",
      'const cfg = mod.loadConfig()',
      "const disk = JSON.parse(fs.readFileSync(p, 'utf8'))",
      "const bak = fs.readFileSync(p + '.bak', 'utf8')",
      'return { cfg, disk, bak }',
    ].join('\n'))
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.model.temperature, 0.7)
    assert.equal(out.cfg.old, 'yes')
    assert.equal(out.cfg.voice.tts.cacheSize, 64)
    assert.deepEqual(out.disk.memory, DEFAULTS.memory)
    assert.equal(out.bak, raw)
  })
})

test('loadConfig：损坏 JSON → DEFAULTS + fault 不崩，并尽量备份损坏文件', async () => {
  await withTmp(async (dir) => {
    const bad = '{ this is not json'
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      'const bad = ' + JSON.stringify(bad),
      "fs.writeFileSync(p, bad, 'utf8')",
      'const cfg = mod.loadConfig()',
      'const fault = mod.configFault()',
      "const corruptPath = p + '.corrupt.bak'",
      "const corrupt = fs.existsSync(corruptPath) ? fs.readFileSync(corruptPath, 'utf8') : null",
      'return { cfg, fault: { ok: fault && fault.ok, stage: fault && fault.stage, corruptBackup: fault && fault.corruptBackup }, corrupt }',
    ].join('\n'))
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.model.topP, DEFAULTS.model.topP)
    assert.equal(out.cfg.voice.asr.mode, 'final')
    assert.equal(out.fault.ok, false)
    assert.equal(out.fault.stage, 'parse')
    assert.equal(out.corrupt, bad, '损坏文件备份内容=原文件')
  })
})

test('loadConfig：备份失败（config.json.bak 不可写）→ 不覆盖原文件，返回内存迁移结果 + fault', async () => {
  await withTmp(async (dir) => {
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      "const raw = '{ \"model\": {\"topP\": 0.4} }'",
      "fs.writeFileSync(p, raw, 'utf8')",
      "fs.mkdirSync(p + '.bak')",
      'const cfg = mod.loadConfig()',
      'const fault = mod.configFault()',
      "const after = fs.readFileSync(p, 'utf8')",
      'return { cfg, fault: fault && { ok: fault.ok, stage: fault.stage, warning: fault.warning, error: fault.error }, after, raw }',
    ].join('\n'))
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.model.topP, 0.4)
    assert.equal(out.cfg.voice.asr.mode, 'final')
    assert.equal(out.fault.ok, false)
    assert.equal(out.fault.stage, 'migrate-backup')
    assert.match(String(out.fault.warning), /未覆盖原文件|备份失败/)
    assert.equal(out.after, out.raw, '备份失败时原文件必须逐字节不变')
  })
})

test('loadConfig：写回失败（临时路径不可写）→ 返回迁移后内存配置 + fault，不崩', async () => {
  await withTmp(async (dir) => {
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      "const raw = '{ \"schemaVersion\": 3, \"model\": {\"topP\": 0.3} }'",
      "fs.writeFileSync(p, raw, 'utf8')",
      "fs.mkdirSync(p + '.tmp-' + process.pid)",
      'let threw = false',
      'let cfg = null',
      'try { cfg = mod.loadConfig() } catch (e) { threw = true }',
      'const fault = mod.configFault()',
      "const after = fs.readFileSync(p, 'utf8')",
      "const bak = fs.readFileSync(p + '.bak', 'utf8')",
      'return { threw, cfg, fault: fault && { ok: fault.ok, stage: fault.stage, warning: fault.warning }, after, raw, bak }',
    ].join('\n'))
    assert.equal(out.threw, false, '写回失败不得抛错')
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.model.topP, 0.3)
    assert.equal(out.cfg.voice.tts.cacheSize, 64)
    assert.equal(out.fault.ok, false)
    assert.equal(out.fault.stage, 'migrate-write')
    assert.equal(out.after, out.raw, '写回失败保留原文件')
    assert.equal(out.bak, out.raw, '备份已生成')
  })
})

test('loadConfig：缺文件返回 DEFAULTS v4 且不创建文件；fault=null', async () => {
  await withTmp(async (dir) => {
    const out = runInDir(dir, [
      'const cfg = mod.loadConfig()',
      'const fault = mod.configFault()',
      "return { cfg, fault, exists: fs.existsSync(path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')) }",
    ].join('\n'))
    assert.equal(out.cfg.schemaVersion, 4)
    assert.equal(out.cfg.voice.tts.cacheSize, 64)
    assert.equal(out.fault, null)
    assert.equal(out.exists, false)
  })
})

test('loadConfig：迁移幂等——第二次加载不重写文件/不覆盖备份', async () => {
  await withTmp(async (dir) => {
    const out = runInDir(dir, [
      "const p = path.join(process.env.LYSMOR_COMPANION_DIR, 'config.json')",
      "fs.writeFileSync(p, JSON.stringify({ model: { topP: 0.25 } }), 'utf8')",
      'const first = mod.loadConfig()',
      "const bakPath = p + '.bak'",
      "const bak1 = fs.readFileSync(bakPath, 'utf8')",
      "const disk1 = fs.readFileSync(p, 'utf8')",
      "fs.writeFileSync(bakPath, 'SENTINEL', 'utf8')",
      'const second = mod.loadConfig()',
      'const fault = mod.configFault()',
      "const bak2 = fs.readFileSync(bakPath, 'utf8')",
      "const disk2 = fs.readFileSync(p, 'utf8')",
      'return { v1: first.schemaVersion, v2: second.schemaVersion, bak1, bak2, sameDisk: disk1 === disk2, fault }',
    ].join('\n'))
    assert.equal(out.v1, 4)
    assert.equal(out.v2, 4)
    assert.equal(out.bak2, 'SENTINEL', '已迁移文件不应再次覆盖备份')
    assert.equal(out.sameDisk, true)
    assert.equal(out.fault, null)
  })
})
