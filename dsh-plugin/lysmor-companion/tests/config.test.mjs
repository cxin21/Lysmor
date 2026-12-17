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
