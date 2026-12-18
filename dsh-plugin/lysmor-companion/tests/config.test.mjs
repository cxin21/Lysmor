/** 配置模块单测：值域归一化（脏值纠正 + fixes 回执）与读写往返（隔离到 LYSMOR_COMPANION_DIR 临时目录）。
 *  覆盖 t4 暴露的真实缺陷：topP 脏值 384 会让宿主 API 400，必须被 normalizeConfig 夹到 [0,1]。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-t5-config-'))
process.env.LYSMOR_COMPANION_DIR = TMP

const cfgMod = await import('../src/config.js')
const { normalizeConfig, loadConfig, saveConfig, DEFAULTS } = cfgMod
const { ADDRESSEE_DEFAULTS } = await import('../src/turn/addressee.js')

test('normalizeConfig：越界数值被夹进值域并逐条留 fixes 回执', () => {
  const dirty = {
    model: { mode: 'dsh', provider: 'p', model: 'm', maxTokens: 0, temperature: 9, topP: 384, timeoutMs: 5, custom: '' },
    bridge: { port: '99999', token: 'tk', fishRuntimeDir: 'D:/x', autoApply: 'yes' },
    panels: { life: 'abc', brain: 70000, house: 8007, gallery: -1, hub: 8009 },
    proactive: { pollMs: 1, notify: 'on' },
  }
  const { config, fixes } = normalizeConfig(dirty)
  assert.equal(config.model.maxTokens, 1, 'maxTokens 下界 1')
  assert.equal(config.model.temperature, 2, 'temperature 上界 2')
  assert.equal(config.model.topP, 1, 'topP 上界 1 —— 384 是真实踩过的脏值，会让宿主 API 400')
  assert.equal(config.model.timeoutMs, 1000, 'timeoutMs 下界 1000')
  assert.equal(config.bridge.port, 65535, '端口上界 65535')
  assert.equal(config.bridge.autoApply, true, '字符串 yes 归一为布尔 true')
  assert.equal(config.panels.life, 8005, '非数字面板端口回落到默认 8005')
  assert.equal(config.panels.brain, 65535, '超界端口夹到 65535')
  assert.equal(config.panels.gallery, 1, '负端口夹到 1')
  assert.equal(config.proactive.pollMs, 500, 'pollMs 下界 500')
  assert.equal(config.proactive.notify, true)
  assert.ok(Array.isArray(fixes) && fixes.length >= 8, 'fixes 应逐条记录被纠正的字段，实际 ' + (fixes || []).length)
  for (const f of fixes) {
    assert.equal(typeof f.key, 'string', 'fixes 条目必须带 key：' + JSON.stringify(f))
    assert.ok('from' in f && 'to' in f, 'fixes 条目必须带 from/to：' + JSON.stringify(f))
  }
  assert.ok(fixes.some((f) => f.key === 'model.topP' && Number(f.from) === 384 && Number(f.to) === 1), 'topP 纠正必须留痕')
  assert.ok(fixes.some((f) => f.key === 'panels.life' && f.from === 'abc' && Number(f.to) === 8005), '非数值端口必须回落到默认 8005 而不是 1')
})

test('normalizeConfig：合法配置零修复（不误伤正常值）', () => {
  const { config, fixes } = normalizeConfig({
    model: { mode: 'dsh', provider: 'deepseek', model: 'x', maxTokens: 320, temperature: 0.9, topP: 0.95, timeoutMs: 120000, custom: '' },
    bridge: { port: 55152, token: 't', fishRuntimeDir: 'D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime', autoApply: true },
    panels: { life: 8005, brain: 8006, house: 8007, gallery: 8002, hub: 8009 },
    proactive: { pollMs: 6000, notify: true },
  })
  assert.deepEqual([...fixes], [], '合法值不得产生 fixes')
  assert.equal(config.model.topP, 0.95)
  assert.equal(config.bridge.port, 55152)
})

test('M6-1 L-2：gate.reorderWindowMs 默认 300 且严格归一（0..2000；负数/布尔/空白/非数字回落 300）', () => {
  assert.equal(DEFAULTS.gate.reorderWindowMs, 300, 'DEFAULTS.gate 必须包含 reorderWindowMs=300')
  const cases = [
    [0, 0], [100, 100], [2000, 2000], [300, 300],
    ['0', 0], ['100', 100], [' 150 ', 150], ['300', 300],
    [-5, 300], ['-5', 300], [2001, 300], ['abc', 300], [true, 300], [false, 300],
    ['   ', 300], ['', 300], [null, 300], [Infinity, 300], [NaN, 300],
  ]
  for (const [raw, want] of cases) {
    const { config, fixes } = normalizeConfig({ gate: { reorderWindowMs: raw } })
    assert.equal(config.gate.reorderWindowMs, want, 'raw=' + String(raw) + ' 应归一为 ' + want)
    if (!Object.is(raw, want)) {
      assert.ok(fixes.some((x) => x.key === 'gate.reorderWindowMs' && Object.is(x.to, want)), 'raw=' + String(raw) + ' 纠正必须留 fixes 回执')
    } else {
      assert.equal(fixes.some((x) => x.key === 'gate.reorderWindowMs'), false, '合法值 ' + String(raw) + ' 不应产生 fixes')
    }
  }
  assert.equal(cfgMod.migrateConfig({}).config.gate.reorderWindowMs, 300, 'migrateConfig 缺省补 300')
  assert.equal(cfgMod.migrateConfig({ gate: { reorderWindowMs: -1 } }).config.gate.reorderWindowMs, 300, 'migrateConfig 负数回落 300')
  assert.equal(cfgMod.migrateConfig({ gate: { reorderWindowMs: '100' } }).config.gate.reorderWindowMs, 100, 'migrateConfig 数字字符串归一为 100')
})

test('saveConfig→loadConfig 往返：写盘在隔离目录、值保持、损坏文件回落默认', () => {
  const saved = saveConfig({ model: { ...DEFAULTS.model, topP: 0.5, maxTokens: 640 }, panels: { ...DEFAULTS.panels, life: 9005 } })
  assert.equal(saved.config.model.topP, 0.5)
  const configPath = path.join(TMP, 'config.json')
  assert.ok(fs.existsSync(configPath), '配置必须落在 LYSMOR_COMPANION_DIR 隔离目录：' + configPath)
  const reloaded = loadConfig()
  assert.equal(reloaded.model.topP, 0.5)
  assert.equal(reloaded.model.maxTokens, 640)
  assert.equal(reloaded.panels.life, 9005)

  fs.writeFileSync(configPath, '{ this is not json', 'utf8')
  const fallback = loadConfig()
  assert.equal(fallback.model.topP, DEFAULTS.model.topP, '损坏文件必须回落默认而不是抛错')
  fs.rmSync(TMP, { recursive: true, force: true })
})

test('B1：llm 代理路由显式声明 anonymous 且 handler 内校验本机回环 + Bearer key（防回退）', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
  const lib = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const t of [src, lib]) {
    assert.ok(/path: '\/__lysmor-companion\/llm\/v1\/chat\/completions'[\s\S]{0,160}?auth: 'anonymous'/.test(t), 'chat/completions 路由必须声明 auth: anonymous（默认 required 会把鱼脑 401 拦掉）')
    assert.ok(/path: '\/__lysmor-companion\/llm\/v1\/health'/.test(t), '必须注册 health 探活路由')
    assert.ok(/llmCallerAllowed\(req\)/.test(t), 'handler 必须做本机回环 + Bearer key 校验')
  }
})

test('B2：ensureFishLlmApplied 在原代理仍存活时不抢占；探活走 /health 且只认本插件', async () => {
  const http = await import('node:http')
  const fishDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-t5-fish-'))
  const cfg = { ...DEFAULTS, model: { ...DEFAULTS.model, model: 'deepseek-v4.1-flash' }, bridge: { ...DEFAULTS.bridge, fishRuntimeDir: fishDir } }
  const out = cfgMod.writeFishLlmConfig(cfg, 'http://127.0.0.1:11111')
  const have = out.value.provider_sources[0].api_base
  assert.ok(have.endsWith('/__lysmor-companion/llm/v1'))
  const busy = cfgMod.ensureFishLlmApplied(cfg, 'http://127.0.0.1:22222', { otherAlive: true })
  assert.equal(busy.changed, false)
  assert.equal(busy.reason, 'other-host-alive')
  assert.equal(cfgMod.readFishLlmConfig(cfg).value.provider_sources[0].api_base, have, 'otherAlive 时 api_base 不得被改写')
  const dead = cfgMod.ensureFishLlmApplied(cfg, 'http://127.0.0.1:22222', { otherAlive: false })
  assert.equal(dead.changed, true, '原代理不存活时必须自愈到当前宿主')
  const srv = http.createServer((req, res) => {
    if (req.url === '/__lysmor-companion/llm/v1/health' && req.headers.authorization === 'Bearer dsh-host-local') {
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, service: 'lysmor-companion', pid: 1 }))
    } else { res.writeHead(403); res.end('{}') }
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  const alive = await cfgMod.probeFishLlmProxy('http://127.0.0.1:' + port + '/__lysmor-companion/llm/v1')
  assert.equal(alive.alive, true)
  assert.equal(alive.ours, true)
  await new Promise((r) => srv.close(r))
  const gone = await cfgMod.probeFishLlmProxy('http://127.0.0.1:' + port + '/__lysmor-companion/llm/v1', 300)
  assert.equal(gone.alive, false)
  fs.rmSync(fishDir, { recursive: true, force: true })
})


test('G4：用户手写的 llm_config.json 不被覆盖；force 才写且留备份', () => {
  const fishDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-g4-fish-'))
  const cfg = { ...DEFAULTS, model: { ...DEFAULTS.model, model: 'deepseek-v4.1-flash' }, bridge: { ...DEFAULTS.bridge, fishRuntimeDir: fishDir } }
  const file = cfgMod.readFishLlmConfig(cfg).path
  const mine = { default_provider: 'my-own-provider', provider: [{ id: 'my-own-provider', model: 'local' }], provider_sources: [{ id: 'mine', api_base: 'http://127.0.0.1:9999/v1' }] }
  fs.writeFileSync(file, JSON.stringify(mine, null, 2), 'utf8')
  const before = fs.readFileSync(file, 'utf8')

  const refused = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345')
  assert.equal(refused.changed, false, '非受管文件默认不得被改写')
  assert.equal(refused.reason, 'unmanaged')
  assert.match(String(refused.hint), /force/, '拒绝时必须告诉用户如何显式覆盖')
  assert.equal(fs.readFileSync(file, 'utf8'), before, '拒绝时文件必须逐字节不变（用户资产）')

  const forced = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345', { force: true })
  assert.equal(forced.changed, true)
  assert.equal(forced.forced, true, '非受管文件被覆盖必须标记 forced')
  const after = JSON.parse(fs.readFileSync(file, 'utf8'))
  assert.equal(after.default_provider, 'dsh-host')
  assert.ok(after._lysmor_managed, '覆盖后必须带受管标记')
  assert.ok(fs.existsSync(file + '.lysmor-bak'), '覆盖用户文件前必须先备份')
  assert.equal(JSON.parse(fs.readFileSync(file + '.lysmor-bak', 'utf8')).default_provider, 'my-own-provider', '备份必须是用户原文件')

  // 受管文件：再次应用无需 force，直接跟随新端口
  const again = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:23456')
  assert.equal(again.changed, true)
  assert.equal(again.forced, undefined)
  assert.match(String(again.to), /23456/)
  fs.rmSync(fishDir, { recursive: true, force: true })
})

test('G4：缺文件时创建；文件损坏时无 force 拒绝、有 force 覆盖', () => {
  const fishDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-g4b-fish-'))
  const cfg = { ...DEFAULTS, model: { ...DEFAULTS.model, model: 'deepseek-v4.1-flash' }, bridge: { ...DEFAULTS.bridge, fishRuntimeDir: fishDir } }
  const file = cfgMod.readFishLlmConfig(cfg).path
  const created = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345')
  assert.equal(created.changed, true)
  assert.equal(created.created, true)

  fs.writeFileSync(file, '{ not json', 'utf8')
  const bad = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345')
  assert.equal(bad.changed, false)
  assert.equal(bad.reason, 'unreadable')
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json', '拒绝时不得动损坏文件')

  const fixed = cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345', { force: true })
  assert.equal(fixed.changed, true)
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8'))._lysmor_managed)
  fs.rmSync(fishDir, { recursive: true, force: true })
})

test('G5：describeFishLlm 只读（GET /config 不再写盘）、restore 无备份时拒绝删用户文件', () => {
  const fishDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-g5-fish-'))
  const cfg = { ...DEFAULTS, model: { ...DEFAULTS.model, model: 'deepseek-v4.1-flash' }, bridge: { ...DEFAULTS.bridge, fishRuntimeDir: fishDir } }
  const file = cfgMod.readFishLlmConfig(cfg).path
  const mine = { default_provider: 'my-own-provider', provider_sources: [{ id: 'mine', api_base: 'http://127.0.0.1:9999/v1' }] }
  fs.writeFileSync(file, JSON.stringify(mine, null, 2), 'utf8')
  const before = fs.readFileSync(file, 'utf8')
  const beforeMtime = fs.statSync(file).mtimeMs

  const d = cfgMod.describeFishLlm(cfg, 'http://127.0.0.1:12345')
  assert.equal(d.exists, true)
  assert.equal(d.managed, false)
  assert.equal(d.inSync, false)
  assert.match(String(d.want), /12345/)
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'describe 不得改内容')
  assert.equal(fs.statSync(file).mtimeMs, beforeMtime, 'describe 不得触发写盘（mtime 不变）')

  const r = cfgMod.restoreFishLlmConfig(cfg)
  assert.equal(r.restored, 'refused', '无备份且非受管时不得删用户文件')
  assert.equal(r.reason, 'no-backup-unmanaged')
  assert.ok(fs.existsSync(file), '用户文件必须还在')

  // 自家受管文件、无备份 → 允许删除（这才是「恢复为不存在」的正确语义）
  cfgMod.applyFishLlmConfig(cfg, 'http://127.0.0.1:12345', { force: true })
  fs.rmSync(file + '.lysmor-bak', { force: true })
  const r2 = cfgMod.restoreFishLlmConfig(cfg)
  assert.equal(r2.restored, 'removed')
  assert.equal(fs.existsSync(file), false)
  fs.rmSync(fishDir, { recursive: true, force: true })
})

test('G5：GET /config 分支静态断言——只读描述，不再调用 syncFishLlm', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
  const lib = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const t of [src, lib]) {
    assert.ok(/describeFishLlm\(cfg, hostBaseOf\(req\)\)/.test(t), 'GET /config 必须走只读 describeFishLlm')
    assert.ok(!/fishSync = await syncFishLlm/.test(t), 'GET /config 不得再调用会写盘的 syncFishLlm')
    assert.ok(/applyFishLlmConfig\(cfg, hostBaseOf\(req\), \{ force: body\.force === true \}\)/.test(t), 'POST /config 必须走受管守卫（force 需显式）')
    assert.ok(/fishSyncError/.test(t), '自愈失败必须有可见错误面')
  }
})


test('G3：push 游标落盘往返、损坏回落 null、跨重启续拉不丢积压', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-g3-'))
  const prev = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = tmp
  try {
    const mod = await import(new URL('../src/index.js', import.meta.url).href + '?g3=' + Date.now())
    // 首次装机：没有游标文件 → null（此时才允许「不回放历史」）
    assert.equal(mod.loadPushCursor(), null)
    // 落盘后能被读回（这是跨重启续拉的前提）
    mod.savePushCursor(42)
    assert.equal(mod.loadPushCursor(), 42)
    const file = path.join(tmp, 'push-cursor.json')
    assert.ok(fs.existsSync(file), '游标必须落在隔离目录：' + file)
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).cursor, 42)
    // 原子写：不得留半截 tmp 文件
    const leftovers = fs.readdirSync(tmp).filter((f) => f.includes('.tmp-'))
    assert.deepEqual(leftovers, [], '不得残留临时文件')
    // 损坏文件不得抛错、不得假装有游标
    fs.writeFileSync(file, '{坏', 'utf8')
    assert.equal(mod.loadPushCursor(), null)
    // 非法值同样回落 null（负数/字符串）
    fs.writeFileSync(file, JSON.stringify({ cursor: -5 }), 'utf8')
    assert.equal(mod.loadPushCursor(), null)
  } finally {
    if (prev === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prev
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})


test('G2：主动消息必须投递进会话（agent/created 登记 + followup + 仅已绑定非理智 + 可见失败面）', () => {
  const src = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8')
  const lib = fs.readFileSync(new URL('../lib/index.js', import.meta.url), 'utf8')
  for (const t of [src, lib]) {
    assert.ok(/agent\/created/.test(t), '必须在 agent/created 里登记 agent 句柄（定时器起活靠它）')
    assert.ok(/agent\/disposed/.test(t), 'agent/disposed 必须清理登记表，防泄漏')
    assert.ok(/agent\.followup\(/.test(t), '投递必须用 agent.followup()（agent.inject 不唤醒）')
    assert.ok(/source: \{ kind: 'plugin:dsh-lysmor-companion' \}/.test(t), '消息 source 必须是 plugin:<name> 形态')
    assert.ok(/store\[sid\]\.bound && !store\[sid\]\.rational/.test(t), '只投已绑定且非理智模式的会话（未绑定零注入隔离）')
    // 2026-12-15：投递失败改走独立通道 cache.deliverError（以前写 pollError 会被
    // 健康检查成功时清空）。契约不变：失败必须可见、不许静默。
    assert.ok(/cache\.deliverError = 'deliver: '/.test(t), '投递失败必须进独立可见错误面（cache.deliverError），不许静默')
    assert.ok(/主动消息投递失败/.test(t), '投递失败必须留日志（不能只写内存字段）')
  }
})

// ── WP-A addressee 配置块（方案 §4.3 / §6.2）────────────────────────────────

test('addressee 配置：DEFAULTS 结构值齐全且与 ADDRESSEE_DEFAULTS 一致', () => {
  assert.deepEqual(DEFAULTS.addressee, {
    enabled: true,
    semanticEnabled: true,
    modelBudgetMs: 600,
    minConfidence: 0.65,
    defaultTarget: 'her',
    wakeWords: ['小满', '小满同学', 'Lysmor'],
    speaker: { enabled: true, matchThreshold: 0.7, rejectThreshold: 0.45, probeTimeoutMs: 600, provider: 'none', serviceUrl: '', serviceToken: '', serviceTimeoutMs: 800, diarizeTimeoutMs: 1200, failCloseOnUnavailable: false },
    bargeGate: { enabled: true },
  })
  assert.deepEqual(DEFAULTS.addressee, ADDRESSEE_DEFAULTS, 'config.js 与 addressee.js 默认值必须一致')
  assert.deepEqual(DEFAULTS.addressee.bargeGate, { enabled: true }, 'bargeGate 默认 enabled=true')
  assert.deepEqual(cfgMod.migrateConfig({}).config.addressee, DEFAULTS.addressee, 'migrateConfig 缺省补齐 addressee')
  assert.deepEqual(normalizeConfig({}).config.addressee, DEFAULTS.addressee, 'normalizeConfig 缺省补齐 addressee')
})

test('normalizeConfig addressee：部分缺省回落默认、合法值零修复、不与 DEFAULTS 共享引用', () => {
  const blank = normalizeConfig({})
  assert.deepEqual(blank.fixes, [], '空配置补默认不应产生 fixes')
  const partial = normalizeConfig({ addressee: { enabled: false, speaker: { matchThreshold: 0.8 } } })
  assert.equal(partial.config.addressee.enabled, false)
  assert.equal(partial.config.addressee.semanticEnabled, true)
  assert.equal(partial.config.addressee.modelBudgetMs, 600)
  assert.equal(partial.config.addressee.minConfidence, 0.65)
  assert.equal(partial.config.addressee.defaultTarget, 'her')
  assert.deepEqual(partial.config.addressee.wakeWords, ['小满', '小满同学', 'Lysmor'])
  assert.equal(partial.config.addressee.speaker.enabled, true)
  assert.equal(partial.config.addressee.speaker.matchThreshold, 0.8)
  assert.equal(partial.config.addressee.speaker.rejectThreshold, 0.45)
  assert.equal(partial.config.addressee.speaker.probeTimeoutMs, 600)
  assert.deepEqual(partial.fixes, [], '合法部分配置补默认不应产生 fixes')
  partial.config.addressee.wakeWords.push('mutated')
  assert.deepEqual(DEFAULTS.addressee.wakeWords, ['小满', '小满同学', 'Lysmor'], '返回值不得与 DEFAULTS 共享数组引用')
  partial.config.addressee.speaker.matchThreshold = 0.1
  assert.equal(DEFAULTS.addressee.speaker.matchThreshold, 0.7, 'speaker 对象不得共享引用')
})

test('normalizeConfig addressee：speaker.enabled=false 被保留（不被默认 true 覆盖）', () => {
  const r = normalizeConfig({ addressee: { speaker: { enabled: false } } })
  assert.equal(r.config.addressee.speaker.enabled, false)
  assert.deepEqual(r.fixes, [], '合法 false 不应产生 fix')
})

test('normalizeConfig addressee.bargeGate：默认 enabled=true、缺省补默认零修复、false 保留', () => {
  const blank = normalizeConfig({})
  assert.deepEqual(blank.config.addressee.bargeGate, { enabled: true })
  assert.deepEqual(blank.fixes, [])
  const partial = normalizeConfig({ addressee: { enabled: false, speaker: { matchThreshold: 0.8 } } })
  assert.deepEqual(partial.config.addressee.bargeGate, { enabled: true }, '缺省 bargeGate 补默认')
  assert.deepEqual(partial.fixes, [], '合法部分配置补默认不应产生 fixes')
  const noEnabled = normalizeConfig({ addressee: { bargeGate: {} } })
  assert.deepEqual(noEnabled.config.addressee.bargeGate, { enabled: true }, 'bargeGate 缺 enabled 补默认')
  assert.deepEqual(noEnabled.fixes, [])
  const off = normalizeConfig({ addressee: { bargeGate: { enabled: false } } })
  assert.equal(off.config.addressee.bargeGate.enabled, false, '合法 false 必须保留')
  assert.deepEqual(off.fixes, [], '合法 false 不应产生 fix')
})

test('normalizeConfig addressee.bargeGate：脏类型回落默认并留 fix、布尔字符串归一、不共享引用', () => {
  for (const raw of ['garbage', null, 42, true, []]) {
    const { config, fixes } = normalizeConfig({ addressee: { bargeGate: raw, enabled: false } })
    assert.deepEqual(config.addressee.bargeGate, { enabled: true }, '脏 bargeGate 应回落默认：' + JSON.stringify(raw))
    assert.equal(config.addressee.enabled, false, '其它合法字段不受影响')
    assert.ok(fixes.some((f) => f.key === 'addressee.bargeGate' && JSON.stringify(f.from) === JSON.stringify(raw)), '脏 bargeGate 必须留 fix：' + JSON.stringify(raw))
  }
  for (const [raw, want] of [['false', false], ['0', false], [0, false], ['', false], ['true', true], ['yes', true], [1, true], [true, true], [false, false]]) {
    const { config, fixes } = normalizeConfig({ addressee: { bargeGate: { enabled: raw } } })
    assert.equal(config.addressee.bargeGate.enabled, want, '布尔归一：' + JSON.stringify(raw))
    if (typeof raw !== 'boolean') {
      assert.ok(fixes.some((f) => f.key === 'addressee.bargeGate.enabled' && f.from === raw && f.to === want), '非布尔 enabled 必须留 fix：' + JSON.stringify(raw))
    } else {
      assert.equal(fixes.some((f) => f.key === 'addressee.bargeGate.enabled'), false, '合法布尔不应留 fix')
    }
  }
  const r = normalizeConfig({})
  r.config.addressee.bargeGate.enabled = false
  assert.equal(DEFAULTS.addressee.bargeGate.enabled, true, 'bargeGate 对象不得与 DEFAULTS 共享引用')
})

test('normalizeConfig addressee：整块/子块类型脏时回落默认并留 fixes', () => {
  for (const raw of ['garbage', null, 42, true, ['小满']]) {
    const { config, fixes } = normalizeConfig({ addressee: raw })
    assert.deepEqual(config.addressee, DEFAULTS.addressee, '脏 addressee 应回落默认：' + JSON.stringify(raw))
    assert.ok(fixes.some((f) => f.key === 'addressee' && JSON.stringify(f.from) === JSON.stringify(raw)), '整块脏值必须留 fix：' + JSON.stringify(raw))
  }
  for (const raw of ['nope', null, 7, []]) {
    const { config, fixes } = normalizeConfig({ addressee: { speaker: raw, enabled: false } })
    assert.deepEqual(config.addressee.speaker, DEFAULTS.addressee.speaker, '脏 speaker 应回落默认：' + JSON.stringify(raw))
    assert.equal(config.addressee.enabled, false, '其它合法字段不受影响')
    assert.ok(fixes.some((f) => f.key === 'addressee.speaker'), 'speaker 脏值必须留 fix')
  }
})

test('normalizeConfig addressee：数值夹取/取整/非数字回落默认，布尔字符串归一', () => {
  const r = normalizeConfig({
    addressee: {
      enabled: 'false',
      semanticEnabled: '0',
      modelBudgetMs: 5,
      minConfidence: 2,
      speaker: { enabled: 'yes', matchThreshold: 2, rejectThreshold: 0.2, probeTimeoutMs: 1 },
    },
  })
  assert.equal(r.config.addressee.enabled, false)
  assert.equal(r.config.addressee.semanticEnabled, false)
  assert.equal(r.config.addressee.modelBudgetMs, 20, 'modelBudgetMs 下界 20')
  assert.equal(r.config.addressee.minConfidence, 1, 'minConfidence 上界 1')
  assert.equal(r.config.addressee.speaker.enabled, true)
  assert.equal(r.config.addressee.speaker.matchThreshold, 1, 'matchThreshold 上界 1')
  assert.equal(r.config.addressee.speaker.rejectThreshold, 0.2)
  assert.equal(r.config.addressee.speaker.probeTimeoutMs, 10, 'probeTimeoutMs 下界 10')
  const keys = r.fixes.map((f) => f.key)
  for (const k of [
    'addressee.enabled', 'addressee.semanticEnabled', 'addressee.modelBudgetMs', 'addressee.minConfidence',
    'addressee.speaker.enabled', 'addressee.speaker.matchThreshold', 'addressee.speaker.probeTimeoutMs',
  ]) {
    assert.ok(keys.includes(k), '缺少修正回执：' + k + '，实际 ' + JSON.stringify(keys))
  }
  assert.ok(r.fixes.some((f) => f.key === 'addressee.modelBudgetMs' && f.from === 5 && f.to === 20))
  assert.ok(r.fixes.some((f) => f.key === 'addressee.enabled' && f.from === 'false' && f.to === false))

  const hi = normalizeConfig({ addressee: { modelBudgetMs: 99999, minConfidence: -3, speaker: { probeTimeoutMs: 5000 } } })
  assert.equal(hi.config.addressee.modelBudgetMs, 1000)
  assert.equal(hi.config.addressee.minConfidence, 0)
  assert.equal(hi.config.addressee.speaker.probeTimeoutMs, 1000)
  assert.ok(hi.fixes.some((f) => f.key === 'addressee.speaker.probeTimeoutMs' && f.to === 1000))

  const nonNum = normalizeConfig({
    addressee: {
      modelBudgetMs: 'abc',
      minConfidence: 'x',
      speaker: { matchThreshold: 'a', rejectThreshold: 'b', probeTimeoutMs: 'c' },
    },
  })
  assert.equal(nonNum.config.addressee.modelBudgetMs, 600)
  assert.equal(nonNum.config.addressee.minConfidence, 0.65)
  assert.equal(nonNum.config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(nonNum.config.addressee.speaker.rejectThreshold, 0.45)
  assert.equal(nonNum.config.addressee.speaker.probeTimeoutMs, 600)
  for (const k of ['addressee.modelBudgetMs', 'addressee.minConfidence', 'addressee.speaker.matchThreshold', 'addressee.speaker.rejectThreshold', 'addressee.speaker.probeTimeoutMs']) {
    assert.ok(nonNum.fixes.some((f) => f.key === k), '非数字回落默认必须留痕：' + k)
  }
})

test('normalizeConfig addressee：defaultTarget 仅 her|other，否则回落 her 并留 fix', () => {
  for (const [raw, want] of [['her', 'her'], ['other', 'other']]) {
    const { config, fixes } = normalizeConfig({ addressee: { defaultTarget: raw } })
    assert.equal(config.addressee.defaultTarget, want)
    assert.equal(fixes.some((f) => f.key === 'addressee.defaultTarget'), false, '合法 defaultTarget 不应留 fix')
  }
  for (const raw of ['both', 'HER', '', null, 0, {}, []]) {
    const { config, fixes } = normalizeConfig({ addressee: { defaultTarget: raw } })
    assert.equal(config.addressee.defaultTarget, 'her', '非法 defaultTarget 回落 her：' + JSON.stringify(raw))
    assert.ok(fixes.some((f) => f.key === 'addressee.defaultTarget' && JSON.stringify(f.from) === JSON.stringify(raw) && f.to === 'her'), '非法 defaultTarget 必须留 fix')
  }
})

test('normalizeConfig addressee：wakeWords 清洗（trim/非空字符串/去重/限长/默认回落）', () => {
  const long = 'x'.repeat(40)
  const raw = [' 小满 ', '小满', '小满同学', '', '   ', 123, null, 'Lysmor', 'Lysmor', long]
  const snap = structuredClone(raw)
  const r = normalizeConfig({ addressee: { wakeWords: raw } })
  assert.deepEqual(r.config.addressee.wakeWords, ['小满', '小满同学', 'Lysmor', 'x'.repeat(32)])
  assert.deepEqual(raw, snap, '不得修改入参')
  const wf = r.fixes.find((f) => f.key === 'addressee.wakeWords')
  assert.ok(wf, 'wakeWords 被清洗必须留 fix')
  assert.deepEqual(wf.to, ['小满', '小满同学', 'Lysmor', 'x'.repeat(32)])

  // 最多 16 项
  const many = Array.from({ length: 20 }, (_, i) => 'w' + i)
  const capped = normalizeConfig({ addressee: { wakeWords: many } })
  assert.equal(capped.config.addressee.wakeWords.length, 16)
  assert.deepEqual(capped.config.addressee.wakeWords, many.slice(0, 16))
  assert.ok(capped.fixes.some((f) => f.key === 'addressee.wakeWords'))

  // 单条超长截到 32 字符
  const single = normalizeConfig({ addressee: { wakeWords: ['a'.repeat(33)] } })
  assert.deepEqual(single.config.addressee.wakeWords, ['a'.repeat(32)])
  assert.ok(single.fixes.some((f) => f.key === 'addressee.wakeWords'))

  // 非数组 / 清洗后为空 → 默认并留 fix
  for (const bad of ['小满', 42, null, [], [1, '', '   '], [null], {}]) {
    const { config, fixes } = normalizeConfig({ addressee: { wakeWords: bad } })
    assert.deepEqual(config.addressee.wakeWords, ['小满', '小满同学', 'Lysmor'], '应回落默认：' + JSON.stringify(bad))
    assert.ok(fixes.some((f) => f.key === 'addressee.wakeWords'), '回落默认必须留 fix：' + JSON.stringify(bad))
  }

  // 合法自定义词表原样保留、零修复
  const valid = normalizeConfig({ addressee: { wakeWords: ['阿澈', '小满'] } })
  assert.deepEqual(valid.config.addressee.wakeWords, ['阿澈', '小满'])
  assert.deepEqual(valid.fixes, [])
})

test('normalizeConfig addressee：matchThreshold > rejectThreshold 不满足时两者恢复默认并留 fix', () => {
  const eq = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.4, rejectThreshold: 0.4 } } })
  assert.equal(eq.config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(eq.config.addressee.speaker.rejectThreshold, 0.45)
  assert.ok(eq.fixes.some((f) => f.key === 'addressee.speaker.matchThreshold' && f.from === 0.4 && f.to === 0.7))
  assert.ok(eq.fixes.some((f) => f.key === 'addressee.speaker.rejectThreshold' && f.from === 0.4 && f.to === 0.45))

  const inverted = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.3, rejectThreshold: 0.8 } } })
  assert.equal(inverted.config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(inverted.config.addressee.speaker.rejectThreshold, 0.45)
  assert.ok(inverted.fixes.some((f) => f.key === 'addressee.speaker.matchThreshold'))
  assert.ok(inverted.fixes.some((f) => f.key === 'addressee.speaker.rejectThreshold'))

  const partial = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.2 } } })
  assert.equal(partial.config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(partial.config.addressee.speaker.rejectThreshold, 0.45)
  assert.ok(partial.fixes.some((f) => f.key === 'addressee.speaker.matchThreshold'))
  assert.ok(partial.fixes.some((f) => f.key === 'addressee.speaker.rejectThreshold'))

  // 夹取后破坏不变量（reject 夹到 1，match 0.5 不再 > 1）→ 两者恢复默认
  const clamped = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.5, rejectThreshold: 2 } } })
  assert.equal(clamped.config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(clamped.config.addressee.speaker.rejectThreshold, 0.45)
  assert.ok(clamped.fixes.some((f) => f.key === 'addressee.speaker.rejectThreshold' && f.to === 1), '先记录夹取修正')
  assert.ok(clamped.fixes.some((f) => f.key === 'addressee.speaker.matchThreshold' && f.to === 0.7))

  // 合法且严格大于：原样保留、零修复
  const ok = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.8, rejectThreshold: 0.2 } } })
  assert.equal(ok.config.addressee.speaker.matchThreshold, 0.8)
  assert.equal(ok.config.addressee.speaker.rejectThreshold, 0.2)
  assert.deepEqual(ok.fixes, [])
  const edge = normalizeConfig({ addressee: { speaker: { matchThreshold: 0.46, rejectThreshold: 0.45 } } })
  assert.equal(edge.config.addressee.speaker.matchThreshold, 0.46)
  assert.equal(edge.config.addressee.speaker.rejectThreshold, 0.45)
  assert.deepEqual(edge.fixes, [])
})

test('normalizeConfig addressee：不干扰既有字段归一（同次脏值各自留痕）', () => {
  const { config, fixes } = normalizeConfig({
    gate: { defaultRoute: 'bogus' },
    addressee: { defaultTarget: 'bogus', speaker: { matchThreshold: 0.9, rejectThreshold: 0.9 } },
  })
  assert.equal(config.gate.defaultRoute, 'work')
  assert.equal(config.addressee.defaultTarget, 'her')
  assert.equal(config.addressee.speaker.matchThreshold, 0.7)
  assert.equal(config.addressee.speaker.rejectThreshold, 0.45)
  assert.ok(fixes.some((f) => f.key === 'gate.defaultRoute'))
  assert.ok(fixes.some((f) => f.key === 'addressee.defaultTarget'))
  // 既有合法配置测试字段保持原行为
  const clean = normalizeConfig({ gate: { defaultRoute: 'talk' }, talk: { enabled: 'true' } })
  assert.equal(clean.config.gate.defaultRoute, 'talk')
  assert.equal(clean.config.talk.enabled, true)
  assert.ok(clean.fixes.some((f) => f.key === 'talk.enabled'))
  assert.equal(clean.fixes.some((f) => f.key.startsWith('addressee')), false)
})

test('M7 Stage 2 voice.speakMaxChars：默认 800 / 0..20000 整数归一 / 0 不限制 / v4 兼容', () => {
  assert.equal(DEFAULTS.voice.speakMaxChars, 800, 'DEFAULTS.voice.speakMaxChars 默认 800')
  assert.equal(DEFAULTS.voice.tts.maxChars, 400, 'voice.tts.maxChars 保持 400 不变')
  assert.equal(cfgMod.migrateConfig({}).config.voice.speakMaxChars, 800, '缺省配置补 800')

  const clean = normalizeConfig({ voice: { speakMaxChars: 800 } })
  assert.equal(clean.config.voice.speakMaxChars, 800)
  assert.deepEqual(clean.fixes, [], '合法值零修复')

  const zero = normalizeConfig({ voice: { speakMaxChars: 0 } })
  assert.equal(zero.config.voice.speakMaxChars, 0, '0 保留（不限制）')
  assert.deepEqual(zero.fixes, [], '0 在值域内不应产生 fix')

  const neg = normalizeConfig({ voice: { speakMaxChars: -10 } })
  assert.equal(neg.config.voice.speakMaxChars, 0, '负值夹到下界 0')
  assert.ok(neg.fixes.some((f) => f.key === 'voice.speakMaxChars' && f.from === -10 && f.to === 0))

  const hi = normalizeConfig({ voice: { speakMaxChars: 99999 } })
  assert.equal(hi.config.voice.speakMaxChars, 20000, '超过 20000 夹到上界')
  assert.ok(hi.fixes.some((f) => f.key === 'voice.speakMaxChars' && f.from === 99999 && f.to === 20000))

  const dec = normalizeConfig({ voice: { speakMaxChars: 800.6 } })
  assert.equal(dec.config.voice.speakMaxChars, 801, '小数按 NUM_RANGES 整数取整')
  assert.ok(dec.fixes.some((f) => f.key === 'voice.speakMaxChars' && f.from === 800.6 && f.to === 801))

  const str = normalizeConfig({ voice: { speakMaxChars: '1200' } })
  assert.equal(str.config.voice.speakMaxChars, 1200, '数字字符串归一为数字')
  const bad = normalizeConfig({ voice: { speakMaxChars: 'abc' } })
  assert.equal(bad.config.voice.speakMaxChars, 800, '非数字回落默认 800')
  assert.ok(bad.fixes.some((f) => f.key === 'voice.speakMaxChars' && f.from === 'abc' && f.to === 800))

  const undef = normalizeConfig({ voice: { speakMaxChars: undefined } })
  assert.equal(undef.fixes.some((f) => f.key === 'voice.speakMaxChars'), false, 'undefined 不产生 fix（由迁移补默认）')
  assert.equal(cfgMod.migrateConfig({ voice: { speakMaxChars: undefined } }).config.voice.speakMaxChars, 800)

  const v4 = cfgMod.migrateConfig({ schemaVersion: 4, voice: { speakMaxChars: 0 } })
  assert.equal(v4.migrated, false, 'schemaVersion=4 不重复迁移')
  assert.equal(v4.config.voice.speakMaxChars, 0, 'v4 显式 0 保留')
  const old = cfgMod.migrateConfig({ schemaVersion: 3, voice: { enabled: false } })
  assert.equal(old.migrated, true)
  assert.equal(old.config.voice.speakMaxChars, 800, '旧 schema 迁移补默认 800')
  assert.equal(old.config.voice.tts.maxChars, 400)
})

test('M7 Stage 2 L1 voice.speakMaxChars：布尔/对象/数组/非数字串回落 800，数字/数字串按既有值域规则', () => {
  for (const raw of [false, true, {}, [], null, '', '   ', 'abc', '0x10', '1e3']) {
    const r = normalizeConfig({ voice: { speakMaxChars: raw } })
    assert.equal(r.config.voice.speakMaxChars, 800, 'dirty=' + JSON.stringify(raw))
    assert.ok(r.fixes.some((f) => f.key === 'voice.speakMaxChars' && f.to === 800), '应留 fix: ' + JSON.stringify(raw))
  }
  const zero = normalizeConfig({ voice: { speakMaxChars: 0 } })
  assert.equal(zero.config.voice.speakMaxChars, 0, '数字 0 仍表示不限制')
  assert.deepEqual(zero.fixes, [])
  const strZero = normalizeConfig({ voice: { speakMaxChars: '0' } })
  assert.equal(strZero.config.voice.speakMaxChars, 0, '纯数字字符串 0 接受')
  const str = normalizeConfig({ voice: { speakMaxChars: '1200' } })
  assert.equal(str.config.voice.speakMaxChars, 1200, '纯数字字符串接受')
  const strDec = normalizeConfig({ voice: { speakMaxChars: ' 800.6 ' } })
  assert.equal(strDec.config.voice.speakMaxChars, 801, '纯数字字符串按取整规则')
  const neg = normalizeConfig({ voice: { speakMaxChars: -10 } })
  assert.equal(neg.config.voice.speakMaxChars, 0, '负数夹 0')
  const hi = normalizeConfig({ voice: { speakMaxChars: 99999 } })
  assert.equal(hi.config.voice.speakMaxChars, 20000, '超范围夹 20000')
  assert.equal(cfgMod.migrateConfig({ schemaVersion: 4, voice: { speakMaxChars: true } }).config.voice.speakMaxChars, 800, 'true 不得变 1')
  assert.equal(cfgMod.migrateConfig({ schemaVersion: 4, voice: { speakMaxChars: false } }).config.voice.speakMaxChars, 800, 'false 不得变 0 关闭上限')
})

test('M7 Stage 3 addressee.speaker：provider/serviceUrl/serviceToken/serviceTimeoutMs 默认值与归一', () => {
  assert.equal(DEFAULTS.addressee.speaker.provider, 'none', 'provider 默认 none')
  assert.equal(DEFAULTS.addressee.speaker.serviceUrl, '', 'serviceUrl 默认空串')
  assert.equal(DEFAULTS.addressee.speaker.serviceToken, '', 'serviceToken 默认空串')
  assert.equal(DEFAULTS.addressee.speaker.serviceTimeoutMs, 800, 'serviceTimeoutMs 默认 800')
  assert.equal(DEFAULTS.addressee.speaker.diarizeTimeoutMs, 1200, 'diarizeTimeoutMs 默认 1200')
  assert.equal(DEFAULTS.addressee.speaker.failCloseOnUnavailable, false, '侧车不可用默认降级放行')
  assert.deepEqual(DEFAULTS.addressee.speaker, ADDRESSEE_DEFAULTS.speaker, 'speaker 默认块与 ADDRESSEE_DEFAULTS 一致')
  assert.deepEqual(normalizeConfig({}).config.addressee.speaker, DEFAULTS.addressee.speaker, '缺省补齐 speaker 新字段且零修复')
  assert.deepEqual(normalizeConfig({}).fixes, [], '空配置补默认不产生 fixes')
  assert.deepEqual(cfgMod.migrateConfig({}).config.addressee.speaker, DEFAULTS.addressee.speaker, 'migrateConfig 补齐新字段')

  // provider 仅 none|http；非法值回落 none 并留 fix
  for (const raw of ['none', 'http']) {
    const r = normalizeConfig({ addressee: { speaker: { provider: raw } } })
    assert.equal(r.config.addressee.speaker.provider, raw)
    assert.equal(r.fixes.some((f) => f.key === 'addressee.speaker.provider'), false, '合法 provider 不应留 fix：' + raw)
  }
  for (const raw of ['local', 'HTTP', ' http ', '', null, 1, true, {}, []]) {
    const r = normalizeConfig({ addressee: { speaker: { provider: raw } } })
    assert.equal(r.config.addressee.speaker.provider, 'none', '非法 provider 回落 none：' + JSON.stringify(raw))
    const safeFrom = typeof raw === 'string' ? raw.slice(0, 32) : (raw === null ? 'null' : (typeof raw === 'object' ? (Array.isArray(raw) ? '[array]' : '[object]') : typeof raw))
    assert.ok(r.fixes.some((f) => f.key === 'addressee.speaker.provider' && f.from === safeFrom && f.to === 'none'), '非法 provider 必须留脱敏 fix：' + JSON.stringify(raw))
  }

  // serviceUrl：字符串 trim 后仅 http/https、仅本机回环、不带 username/password/query/hash 保留，其余回落 '' 并留 fix
  for (const [raw, want] of [
    ['http://127.0.0.1:8765/verify', 'http://127.0.0.1:8765/verify'],
    ['  http://localhost:8765/verify  ', 'http://localhost:8765/verify'],
    ['https://[::1]:8765/verify', 'https://[::1]:8765/verify'],
  ]) {
    const r = normalizeConfig({ addressee: { speaker: { serviceUrl: raw } } })
    assert.equal(r.config.addressee.speaker.serviceUrl, want, '合法 serviceUrl 保留（trim）：' + JSON.stringify(raw))
    assert.equal(r.fixes.some((f) => f.key === 'addressee.speaker.serviceUrl'), raw === want ? false : true, 'trim 才需要 fix')
  }
  for (const raw of ['ftp://127.0.0.1:8765/verify', 'not a url', 'http://user:pass@127.0.0.1:8765/verify', 'https://sidecar.local/verify', 'http://example.com/verify', 'http://127.0.0.1:8765/verify?token=abc', 'http://127.0.0.1:8765/verify#frag', '', '   ', 42, null, {}, [], true]) {
    const r = normalizeConfig({ addressee: { speaker: { serviceUrl: raw } } })
    assert.equal(r.config.addressee.speaker.serviceUrl, '', '非法 serviceUrl 回落空串：' + JSON.stringify(raw))
    if (raw !== '') assert.ok(r.fixes.some((f) => f.key === 'addressee.speaker.serviceUrl' && f.from === '[redacted]' && f.to === ''), '非法 serviceUrl 必须留脱敏 fix：' + JSON.stringify(raw))
    assert.equal(JSON.stringify(r.fixes).includes('user:pass'), false, 'fixes 不得回显 serviceUrl 凭据')
  }
  // 非字符串 serviceUrl 不产生 '' → '' 的假 fix，但同样回落 ''
  assert.deepEqual(normalizeConfig({ addressee: { speaker: { serviceUrl: '' } } }).fixes, [], '空串 serviceUrl 零修复')

  // serviceToken：字符串原样保留；非字符串回落 '' 并留 fix（脱敏在 /config 路由层，key 含 token 命中现有 SENSITIVE_KEY_WORDS）
  const tok = normalizeConfig({ addressee: { speaker: { serviceToken: 'tok-secret' } } })
  assert.equal(tok.config.addressee.speaker.serviceToken, 'tok-secret', '字符串 serviceToken 保留')
  assert.deepEqual(tok.fixes, [], '合法 serviceToken 零修复')
  for (const raw of [null, 42, true, {}, []]) {
    const r = normalizeConfig({ addressee: { speaker: { serviceToken: raw } } })
    assert.equal(r.config.addressee.speaker.serviceToken, '', '非字符串 serviceToken 回落空串：' + JSON.stringify(raw))
    assert.ok(r.fixes.some((f) => f.key === 'addressee.speaker.serviceToken' && f.from === '[redacted]' && f.to === ''), '非字符串 serviceToken 必须留脱敏 fix：' + JSON.stringify(raw))
    assert.equal(JSON.stringify(r.fixes).includes('secret'), false, 'fixes 不得回显 serviceToken 对象内容')
  }
  // fixes 回执对敏感字段统一脱敏（S3-05）
  const leakUrl = normalizeConfig({ addressee: { speaker: { serviceUrl: 'http://user:pass@127.0.0.1:59999/verify?token=abc' } } })
  assert.equal(leakUrl.config.addressee.speaker.serviceUrl, '')
  assert.equal(JSON.stringify(leakUrl.fixes).includes('user:pass'), false)
  assert.equal(JSON.stringify(leakUrl.fixes).includes('token=abc'), false)
  assert.ok(leakUrl.fixes.some((f) => f.key === 'addressee.speaker.serviceUrl' && f.from === '[redacted]' && f.to === ''))
  const leakTok = normalizeConfig({ addressee: { speaker: { serviceToken: { raw: 'tok-secret-xyz' } } } })
  assert.equal(leakTok.config.addressee.speaker.serviceToken, '')
  assert.equal(JSON.stringify(leakTok.fixes).includes('tok-secret-xyz'), false)
  assert.ok(leakTok.fixes.some((f) => f.key === 'addressee.speaker.serviceToken' && f.from === '[redacted]' && f.to === ''))
  assert.deepEqual(normalizeConfig({ addressee: { speaker: { serviceToken: '' } } }).fixes, [], '空串 serviceToken 零修复')

  // serviceTimeoutMs：100..5000 整数；数值/数字串取整夹取，其它非法回落 800 并留 fix
  for (const [raw, want] of [[800, 800], ['150', 150], [' 1200 ', 1200], [99, 100], [5001, 5000], [-5, 100], [150.6, 151], [99999, 5000]]) {
    const r = normalizeConfig({ addressee: { speaker: { serviceTimeoutMs: raw } } })
    assert.equal(r.config.addressee.speaker.serviceTimeoutMs, want, 'serviceTimeoutMs 归一：' + JSON.stringify(raw))
    if (want !== raw) assert.ok(r.fixes.some((f) => f.key === 'addressee.speaker.serviceTimeoutMs' && f.from === raw && f.to === want), '归一必须留 fix：' + JSON.stringify(raw))
    else assert.equal(r.fixes.some((f) => f.key === 'addressee.speaker.serviceTimeoutMs'), false, '合法值不应留 fix：' + JSON.stringify(raw))
  }
  for (const raw of ['abc', '', '   ', true, false, null, {}, [], NaN, Infinity]) {
    const r = normalizeConfig({ addressee: { speaker: { serviceTimeoutMs: raw } } })
    assert.equal(r.config.addressee.speaker.serviceTimeoutMs, 800, '非法 serviceTimeoutMs 回落 800：' + String(raw))
    assert.ok(r.fixes.some((f) => f.key === 'addressee.speaker.serviceTimeoutMs' && f.to === 800), '非法 serviceTimeoutMs 必须留 fix：' + String(raw))
  }
  assert.deepEqual(normalizeConfig({ addressee: { speaker: { serviceTimeoutMs: 800 } } }).fixes, [], '默认值 800 零修复')

  // 不与默认值共享引用（新字段随 speaker 对象克隆）
  const clone = normalizeConfig({})
  clone.config.addressee.speaker.serviceToken = 'mutated'
  assert.equal(DEFAULTS.addressee.speaker.serviceToken, '', 'speaker 新字段不得与 DEFAULTS 共享引用')
})

test('configMeta 暴露 M7 新配置（voice.speakMaxChars / streamSpeak / graceMs 与 addressee 分组），serviceToken 为 password', () => {
  const cfg = loadConfig()
  const meta = cfgMod.configMeta(Object.assign({}, cfg, {
    addressee: Object.assign({}, cfg.addressee, {
      speaker: Object.assign({}, cfg.addressee.speaker, { serviceToken: '***', provider: 'http', serviceUrl: 'http://127.0.0.1:8765/verify', serviceTimeoutMs: 900 }),
    }),
  }))
  const items = (meta.sections || []).flatMap((s) => s.items || [])
  const byKey = new Map(items.map((it) => [it.key, it]))
  for (const key of ['voice.speakMaxChars', 'voice.streamSpeak', 'voice.graceMs', 'playback.concurrency', 'voice.asr.silenceMs', 'voice.asr.maxSegmentMs']) assert.ok(byKey.has(key), '缺少 ' + key)
  assert.equal(byKey.get('voice.asr.silenceMs').value, 800)
  assert.equal(byKey.get('voice.asr.silenceMs').min, 300)
  assert.equal(byKey.get('voice.asr.silenceMs').max, 10000)
  assert.equal(byKey.get('voice.asr.maxSegmentMs').value, 30000)
  assert.equal(byKey.get('voice.asr.maxSegmentMs').min, 3000)
  assert.equal(byKey.get('voice.asr.maxSegmentMs').max, 120000)
  assert.equal(byKey.get('playback.concurrency').value, 2)
  assert.equal(byKey.get('playback.concurrency').min, 1)
  assert.equal(byKey.get('playback.concurrency').max, 4)
  assert.equal(byKey.get('voice.speakMaxChars').value, 800)
  assert.equal(byKey.get('voice.speakMaxChars').type, 'number')
  assert.equal(byKey.get('voice.speakMaxChars').min, 0)
  assert.equal(byKey.get('voice.speakMaxChars').max, 20000)
  const addressee = (meta.sections || []).find((s) => s.id === 'addressee')
  assert.ok(addressee, '缺少 addressee 配置分组')
  for (const key of ['addressee.enabled', 'addressee.semanticEnabled', 'addressee.defaultTarget', 'addressee.modelBudgetMs', 'addressee.minConfidence', 'addressee.bargeGate.enabled', 'addressee.speaker.enabled', 'addressee.speaker.provider', 'addressee.speaker.serviceUrl', 'addressee.speaker.serviceToken', 'addressee.speaker.serviceTimeoutMs', 'addressee.speaker.matchThreshold', 'addressee.speaker.rejectThreshold', 'addressee.speaker.probeTimeoutMs']) assert.ok(byKey.has(key), '缺少 ' + key)
  for (const key of ['addressee.speaker.diarizeTimeoutMs', 'addressee.speaker.failCloseOnUnavailable']) assert.ok(byKey.has(key), '缺少 ' + key)
  assert.equal(byKey.get('addressee.speaker.serviceToken').type, 'password')
  assert.equal(byKey.get('addressee.speaker.serviceToken').value, '***')
  assert.equal(byKey.get('addressee.speaker.serviceUrl').value, 'http://127.0.0.1:8765/verify')
  assert.equal(byKey.get('addressee.speaker.serviceTimeoutMs').value, 900)
  assert.equal(byKey.get('addressee.speaker.provider').value, 'http')
  assert.equal(byKey.get('addressee.bargeGate.enabled').type, 'boolean')
})
