/** M4-4b 健康自检（四态）+ /sys/health + /sys/timings 别名（设计 §5.11、§6、§8 S-36/S-37）。
 * 纯逻辑单测（可注入探针/now/cache）+ 真 apply src/index.js 的路由级回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const { createHealthService, STATES, createBackoffRetrier } = await import(pathToFileURL(path.join(SRC, 'sys/health.js')).href)
const { record: recordMetric } = await import(pathToFileURL(path.join(SRC, 'sys/metrics.js')).href)

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-health-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const TEST_CONFIG_PATH = cfgMod.CONFIG_PATH

const probe = (face, run, extra) => Object.assign({ face, run }, extra || {})
const okProbe = (face, extra) => probe(face, async () => ({ ok: true, detail: face + '-ok', protocolVersion: 4 }), extra)

// ── 1. 纯逻辑：四态/跳过/失败/未知 ─────────────────────────────────────────

test('health STATES：四态常量齐全（ok|degraded|failed|unknown）', () => {
  assert.deepEqual([...STATES], ['ok', 'degraded', 'failed', 'unknown'])
})

test('health 四态：全部探针 ok → status=ok，字段齐全、cached=false', async () => {
  const svc = createHealthService({
    now: () => 1000,
    probes: [okProbe('bridge'), okProbe('voice'), okProbe('memory'), okProbe('presence')],
  })
  const r = await svc.check()
  assert.equal(r.status, 'ok')
  assert.equal(r.cached, false)
  assert.equal(r.checkedAt, new Date(1000).toISOString())
  assert.equal(r.findings.length, 4)
  assert.deepEqual(r.findings.map((f) => f.face), ['bridge', 'voice', 'memory', 'presence'])
  assert.ok(r.findings.every((f) => f.status === 'ok'))
  assert.deepEqual(r.skippedChecks, [])
  assert.deepEqual(r.failedFaces, [])
  assert.deepEqual(r.warnings, [])
  assert.equal(r.protocolVersion, 4)
})

test('health skipped：voice disabled + presence model not installed → degraded，skippedChecks 列出原因', async () => {
  const svc = createHealthService({
    probes: [
      okProbe('bridge'),
      probe('voice', async () => ({ ok: false, skipped: true, code: 'config-missing', reason: 'disabled' })),
      okProbe('memory'),
      probe('presence', async () => ({ ok: false, skipped: true, code: 'not-installed', reason: 'model not installed' })),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'degraded')
  assert.ok(r.skippedChecks.includes('voice: disabled'), 'skippedChecks=' + JSON.stringify(r.skippedChecks))
  assert.ok(r.skippedChecks.includes('presence: model not installed'), 'skippedChecks=' + JSON.stringify(r.skippedChecks))
  assert.equal(r.findings.find((f) => f.face === 'voice').status, 'skipped')
  assert.equal(r.findings.find((f) => f.face === 'presence').code, 'not-installed')
  assert.deepEqual(r.failedFaces, [], 'skipped 不算 failedFaces')
  assert.ok(r.warnings.some((w) => /degraded/.test(w)), 'degraded 应有说明 warning')
})

test('health skipped：voice 启用但缺 apiKey → skippedChecks 含 voice: api-key-missing', async () => {
  const svc = createHealthService({
    probes: [
      okProbe('bridge'), okProbe('memory'), okProbe('presence'),
      probe('voice', async () => ({ ok: false, skipped: true, code: 'config-missing', reason: 'api-key-missing' })),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'degraded')
  assert.ok(r.skippedChecks.includes('voice: api-key-missing'))
})

test('health 关键面失败：bridge refused → status=failed、failedFaces 含 bridge、code=refused', async () => {
  const svc = createHealthService({
    probes: [
      probe('bridge', async () => ({ ok: false, code: 'refused', detail: 'ECONNREFUSED' })),
      okProbe('voice'), okProbe('memory'), okProbe('presence'),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'failed')
  assert.deepEqual(r.failedFaces, ['bridge'])
  const b = r.findings.find((f) => f.face === 'bridge')
  assert.equal(b.status, 'failed')
  assert.equal(b.code, 'refused')
})

test('health 关键面失败：memory 失败同样 failed；非关键面失败只 degraded', async () => {
  const memFail = createHealthService({
    probes: [okProbe('bridge'), okProbe('voice'), probe('memory', async () => ({ ok: false, code: 'http-5xx', detail: 'db locked' })), okProbe('presence')],
  })
  const r1 = await memFail.check()
  assert.equal(r1.status, 'failed')
  assert.ok(r1.failedFaces.includes('memory'))

  const voiceFail = createHealthService({
    probes: [okProbe('bridge'), probe('voice', async () => ({ ok: false, code: 'http-4xx' })), okProbe('memory'), okProbe('presence')],
  })
  const r2 = await voiceFail.check()
  assert.equal(r2.status, 'degraded')
  assert.deepEqual(r2.failedFaces, ['voice'])
})

test('health 探针抛错：status=unknown（不冒充 ok），finding code=probe-error', async () => {
  const svc = createHealthService({
    probes: [
      okProbe('bridge'),
      probe('voice', async () => { throw new Error('probe exploded') }),
      okProbe('memory'), okProbe('presence'),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'unknown')
  assert.notEqual(r.status, 'ok')
  const v = r.findings.find((f) => f.face === 'voice')
  assert.equal(v.status, 'unknown')
  assert.equal(v.code, 'probe-error')
  assert.match(String(v.detail), /probe exploded/)
  assert.ok(r.warnings.some((w) => /unknown/.test(w)))
})

test('health timeout 与 refused 可区分：timeout→unknown/code=timeout，refused→failed/code=refused', async () => {
  const timeoutSvc = createHealthService({
    probes: [probe('bridge', async () => ({ ok: false, code: 'timeout', detail: 'slow' })), okProbe('voice'), okProbe('memory'), okProbe('presence')],
  })
  const rTimeout = await timeoutSvc.check()
  assert.equal(rTimeout.status, 'unknown')
  assert.equal(rTimeout.findings.find((f) => f.face === 'bridge').code, 'timeout')
  assert.equal(rTimeout.findings.find((f) => f.face === 'bridge').status, 'unknown')

  const refusedSvc = createHealthService({
    probes: [probe('bridge', async () => ({ ok: false, code: 'refused' })), okProbe('voice'), okProbe('memory'), okProbe('presence')],
  })
  const rRefused = await refusedSvc.check()
  assert.equal(rRefused.status, 'failed')
  assert.equal(rRefused.findings.find((f) => f.face === 'bridge').code, 'refused')
  assert.notEqual(rTimeout.status, rRefused.status)
  assert.notEqual(rTimeout.findings.find((f) => f.face === 'bridge').code, rRefused.findings.find((f) => f.face === 'bridge').code)
})

test('health 探针超时上限：挂起探针被服务级超时截断（不无限等待、不冒充 ok），并行执行', async () => {
  const svc = createHealthService({
    timeoutMs: 40,
    probes: [
      okProbe('bridge'), okProbe('voice'), okProbe('memory'),
      probe('presence', () => new Promise(() => {}), { timeoutMs: 30 }),
    ],
  })
  const t0 = Date.now()
  const r = await svc.check()
  const elapsed = Date.now() - t0
  assert.ok(elapsed < 500, '必须被超时上限截断，实际 ' + elapsed + 'ms')
  assert.equal(r.status, 'unknown')
  const p = r.findings.find((f) => f.face === 'presence')
  assert.equal(p.status, 'unknown')
  assert.equal(p.code, 'timeout')
  assert.ok(elapsed >= 20, '等待到超时阈值（不是立刻假超时）')
})

test('health 版本不匹配：bridge code=version → degraded + code version + warning', async () => {
  const svc = createHealthService({
    probes: [
      probe('bridge', async () => ({ ok: false, degraded: true, code: 'version', protocolVersion: 999, detail: 'protocol mismatch' })),
      okProbe('voice'), okProbe('memory'), okProbe('presence'),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'degraded')
  const b = r.findings.find((f) => f.face === 'bridge')
  assert.equal(b.status, 'degraded')
  assert.equal(b.code, 'version')
  assert.equal(r.protocolVersion, 999)
  assert.ok(r.warnings.some((w) => /version/.test(w)))
  assert.deepEqual(r.failedFaces, [])
})

test('health failedFaces/warnings：held 告警（protocol.held.warn）注入 warnings 且不影响四态', async () => {
  const svc = createHealthService({
    probes: [okProbe('bridge'), okProbe('voice'), okProbe('memory'), okProbe('presence')],
    getWarnings: () => ['protocol.held.warn: count=3 reasons=count'],
  })
  const r = await svc.check()
  assert.equal(r.status, 'ok')
  assert.ok(r.warnings.some((w) => /protocol\.held\.warn/.test(w)), 'warnings=' + JSON.stringify(r.warnings))
  assert.ok(r.warnings.some((w) => /held/.test(w)))
})

test('health 缓存：cacheMs 内复用并 cached:true；now 前进过期后重跑；返回副本不污染缓存', async () => {
  let clock = 10000
  let runs = 0
  const svc = createHealthService({
    cacheMs: 2000,
    now: () => clock,
    probes: [probe('bridge', async () => { runs += 1; return { ok: true, detail: 'run-' + runs } }), okProbe('voice'), okProbe('memory'), okProbe('presence')],
  })
  const a = await svc.check()
  assert.equal(a.cached, false)
  assert.equal(runs, 1)
  const b = await svc.check()
  assert.equal(b.cached, true, '缓存窗口内必须标记 cached:true')
  assert.equal(runs, 1, '缓存命中不得重跑探针')
  assert.equal(b.findings.find((f) => f.face === 'bridge').detail, 'run-1')
  b.findings[0].status = 'failed'
  b.warnings.push('tampered')
  const c = await svc.check()
  assert.equal(c.findings.find((f) => f.face === 'bridge').status, 'ok', '调用方修改副本不得污染缓存')
  assert.ok(!c.warnings.includes('tampered'))
  clock += 2500
  const d = await svc.check()
  assert.equal(d.cached, false, '缓存过期后重跑')
  assert.equal(runs, 2)
  assert.equal(d.findings.find((f) => f.face === 'bridge').detail, 'run-2')
})

test('health 不抛给调用方：空探针列表 → unknown（不冒充 ok），非法探针也被收敛', async () => {
  const empty = createHealthService({ probes: [] })
  const r1 = await empty.check()
  assert.equal(r1.status, 'unknown')
  assert.ok(r1.warnings.some((w) => /no probes/.test(w)))

  const bad = createHealthService({ probes: [{ face: 'bridge', run: 'not-a-function' }] })
  const r2 = await bad.check()
  assert.equal(r2.status, 'unknown')
  assert.equal(r2.findings[0].code, 'probe-error')
})

test('health unknown marker：信息不足给 unknown 并进 skippedChecks（memory 无信息场景）', async () => {
  const svc = createHealthService({
    probes: [
      okProbe('bridge'), okProbe('voice'),
      probe('memory', async () => ({ ok: false, unknown: true, code: 'probe-error', reason: 'no memory endpoint readable' })),
      okProbe('presence'),
    ],
  })
  const r = await svc.check()
  assert.equal(r.status, 'unknown')
  assert.ok(r.skippedChecks.includes('memory: no memory endpoint readable'), 'skippedChecks=' + JSON.stringify(r.skippedChecks))
  assert.equal(r.findings.find((f) => f.face === 'memory').status, 'unknown')
})

test('health recordIncident：守卫异常记一条 finding/warning（不抛），下一条 check 可见', async () => {
  let n = 0
  const svc = createHealthService({
    probes: [okProbe('bridge'), okProbe('voice'), okProbe('memory'), okProbe('presence')],
  })
  assert.equal((await svc.check()).status, 'ok')
  assert.doesNotThrow(() => svc.recordIncident(new Error('boom-guard')))
  const r = await svc.check()
  assert.ok(r.findings.some((f) => f.face === 'guard' && f.code === 'guard-error'), 'findings=' + JSON.stringify(r.findings))
  assert.ok(r.warnings.some((w) => /boom-guard/.test(w)), 'warnings=' + JSON.stringify(r.warnings))
  assert.ok(r.failedFaces.includes('guard'))
  assert.equal(r.status, 'degraded')
  assert.equal(n, 0)
})

// ── 2. 路由级：真 apply src/index.js ─────────────────────────────────────────

let loadSeq = 0
function makeRes() {
  const res = {
    status: 0, headers: {}, chunks: [], ended: false,
    writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}); return res },
    setHeader(k, v) { res.headers[String(k).toLowerCase()] = v },
    write(chunk) { res.chunks.push(Buffer.from(chunk)); return true },
    end(chunk) { if (chunk !== undefined) res.chunks.push(Buffer.from(chunk)); res.ended = true; return res },
    get body() { return Buffer.concat(res.chunks).toString('utf8') },
    get json() { try { return JSON.parse(res.body) } catch { return null } },
  }
  return res
}
function makeReq(url, { method = 'GET', body = null, headers = {}, remoteAddress = '127.0.0.1' } = {}) {
  const req = new EventEmitter()
  req.url = url
  req.method = method
  req.headers = Object.assign({ host: '127.0.0.1' }, headers)
  req.socket = { remoteAddress }
  req.destroy = () => {}
  if (method !== 'GET') {
    const payload = body === null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
    setImmediate(() => {
      if (payload) req.emit('data', Buffer.from(payload, 'utf8'))
      req.emit('end')
    })
  }
  return req
}
async function callRoute(h, url, opts = {}) {
  const pathOnly = String(url).split('?')[0]
  const def = h.rec.routes.find((r) => r.kind === 'exact' && r.path === pathOnly)
  if (!def) throw new Error('route not registered: ' + pathOnly)
  const res = makeRes()
  await def.handler(makeReq(url, opts), res)
  return res
}

async function withPlugin(fn, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-health-rt-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const cfg = Object.assign({}, opts.config || {})
  cfg.bridge = Object.assign({ port: 1, fishRuntimeDir: fishRuntime }, cfg.bridge || {})
  const cfgText = JSON.stringify(cfg)
  fs.writeFileSync(path.join(dir, 'config.json'), cfgText, 'utf8')
  let prevCfg = null
  try { prevCfg = fs.readFileSync(TEST_CONFIG_PATH, 'utf8') } catch { prevCfg = null }
  try {
    fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true })
    fs.writeFileSync(TEST_CONFIG_PATH, cfgText, 'utf8')
  } catch { /* ignore */ }
  const sid = 'sys-health-sid'
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: sid, [sid]: { bound: true, rational: false } }), 'utf8')
  const prev = {
    dir: process.env.LYSMOR_COMPANION_DIR,
    hooks: process.env.LYSMOR_TEST_HOOKS,
    port: process.env.FISH_STANDALONE_PORT,
    noDefault: process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES,
    memoryDb: process.env.LYSMOR_MEMORY_DB,
    retryBase: process.env.LYSMOR_HEALTH_RETRY_BASE_MS,
    retryMaxDelay: process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS,
    retryMaxAttempts: process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS,
    startupDelay: process.env.LYSMOR_STARTUP_CHECK_DELAY_MS,
    fetch: globalThis.fetch,
  }
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  process.env.FISH_STANDALONE_PORT = '1'
  process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = '1'
  // H1：默认把记忆库指向不存在路径（确定性）；除非显式传 memoryDb。
  process.env.LYSMOR_MEMORY_DB = opts.memoryDb === undefined ? path.join(dir, 'no-such-livingmemory.db') : String(opts.memoryDb)
  // 除专门的启动自检测试外，把启动自检延后到测试结束之后，避免干扰 cached:false 断言。
  process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = opts.startupCheck ? '0' : String(opts.startupDelayMs || 60000)
  const retry = opts.retry || { baseMs: 60000, maxDelayMs: 60000, maxAttempts: 1 }
  process.env.LYSMOR_HEALTH_RETRY_BASE_MS = String(retry.baseMs)
  process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS = String(retry.maxDelayMs)
  process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS = String(retry.maxAttempts)
  if (opts.fetchStub) globalThis.fetch = opts.fetchStub
  const h = makeFakeCtx({})
  let mod = null
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?m44b-health=' + (++loadSeq) + '-' + encodeURIComponent(dir))
    await mod.apply(h.ctx)
    await fn({ h, dir, sid, mod })
  } finally {
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = prev.fetch
    if (prev.dir === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prev.dir
    if (prev.hooks === undefined) delete process.env.LYSMOR_TEST_HOOKS; else process.env.LYSMOR_TEST_HOOKS = prev.hooks
    if (prev.port === undefined) delete process.env.FISH_STANDALONE_PORT; else process.env.FISH_STANDALONE_PORT = prev.port
    if (prev.noDefault === undefined) delete process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES; else process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = prev.noDefault
    if (prev.memoryDb === undefined) delete process.env.LYSMOR_MEMORY_DB; else process.env.LYSMOR_MEMORY_DB = prev.memoryDb
    if (prev.retryBase === undefined) delete process.env.LYSMOR_HEALTH_RETRY_BASE_MS; else process.env.LYSMOR_HEALTH_RETRY_BASE_MS = prev.retryBase
    if (prev.retryMaxDelay === undefined) delete process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS; else process.env.LYSMOR_HEALTH_RETRY_MAX_DELAY_MS = prev.retryMaxDelay
    if (prev.retryMaxAttempts === undefined) delete process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS; else process.env.LYSMOR_HEALTH_RETRY_MAX_ATTEMPTS = prev.retryMaxAttempts
    if (prev.startupDelay === undefined) delete process.env.LYSMOR_STARTUP_CHECK_DELAY_MS; else process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = prev.startupDelay
    try {
      if (prevCfg === null) fs.rmSync(TEST_CONFIG_PATH, { force: true })
      else { fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true }); fs.writeFileSync(TEST_CONFIG_PATH, prevCfg, 'utf8') }
    } catch { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

const refuseFetch = async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } }) }

test('路由级：GET /sys/health 200 含四态字段（status/findings/warnings/skippedChecks/failedFaces/protocolVersion/checkedAt）', async () => {
  await withPlugin(async ({ h }) => {
    const r = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'GET' })
    assert.equal(r.status, 200)
    const j = r.json
    assert.equal(j.ok, true)
    assert.ok(STATES.includes(j.status), 'status 必须是四态之一：' + j.status)
    assert.ok(Array.isArray(j.findings))
    assert.ok(Array.isArray(j.warnings))
    assert.ok(Array.isArray(j.skippedChecks))
    assert.ok(Array.isArray(j.failedFaces))
    assert.ok(j.protocolVersion !== undefined)
    assert.equal(typeof j.checkedAt, 'string')
    assert.equal(j.cached, false)
    // 默认配置 voice.enabled=false → skipped 原因可见
    assert.ok(j.skippedChecks.includes('voice: disabled'), 'skippedChecks=' + JSON.stringify(j.skippedChecks))
    assert.ok(j.findings.some((f) => f.face === 'voice' && f.status === 'skipped'))
    // 追加项：内联 protocol 快照（compatible/local/remote/reason/held）。
    assert.ok(j.protocol && typeof j.protocol === 'object', '必须内联 protocol：' + JSON.stringify(j.protocol))
    assert.ok(j.protocol.compatible === null || typeof j.protocol.compatible === 'boolean', 'compatible 初始可为 null（未握手）或 boolean')
    assert.ok(j.protocol.local && j.protocol.local.protocolVersion === 4 && typeof j.protocol.local.schemaVersion === 'number', 'protocol.local 完整：' + JSON.stringify(j.protocol.local))
    assert.ok('remote' in j.protocol && 'reason' in j.protocol)
    assert.ok(j.protocol.held && typeof j.protocol.held === 'object', 'protocol.held 必须存在')
    assert.equal(typeof j.protocol.held.count, 'number')
    assert.equal(typeof j.protocol.held.warn, 'boolean')
    assert.ok(Array.isArray(j.protocol.held.reasons))
  }, { fetchStub: refuseFetch })
})

test('路由级：POST /sys/health → 405；/sys/timings 与 /voice/timings 同结果；POST /sys/timings 405', async () => {
  await withPlugin(async ({ h }) => {
    const post = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'POST', body: {} })
    assert.equal(post.status, 405)
    // 追加项：recent = 最近 10 条原始打点（{stage, ms, ts, meta}）。
    for (let i = 0; i < 12; i++) recordMetric('m44b-recent', i, { ok: true, seq: i })
    const t1 = await callRoute(h, '/__lysmor-companion/sys/timings', { method: 'GET' })
    const t2 = await callRoute(h, '/__lysmor-companion/voice/timings', { method: 'GET' })
    assert.equal(t1.status, 200)
    assert.equal(t2.status, 200)
    assert.deepEqual(t1.json, t2.json, '/sys/timings 与 /voice/timings 必须一致')
    assert.equal(t1.json.ok, true)
    assert.ok(t1.json.context && typeof t1.json.context === 'object')
    assert.ok(Array.isArray(t1.json.recent), 'timings 必须含 recent 数组')
    assert.equal(t1.json.recent.length, 10, 'recent 最多 10 条')
    assert.deepEqual(t1.json.recent.map((x) => x.ms), [2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'recent 为最后 10 条样本')
    for (const smp of t1.json.recent) {
      assert.equal(smp.stage, 'm44b-recent')
      assert.equal(typeof smp.ts, 'number')
      assert.ok(smp.meta && typeof smp.meta === 'object')
      assert.equal(smp.meta.ok, true)
    }
    assert.ok(t1.json.stages && t1.json.stages['m44b-recent'] && typeof t1.json.stages['m44b-recent'].p50 === 'number' && typeof t1.json.stages['m44b-recent'].p95 === 'number', 'stages 含 p50/p95')
    const tp = await callRoute(h, '/__lysmor-companion/sys/timings', { method: 'POST', body: {} })
    assert.equal(tp.status, 405)
  }, { fetchStub: refuseFetch })
})

test('路由级：/api/lysmor/health 兼容旧字段并并入四态 health', async () => {
  // conn.fetch.register 路由由 apply 的 connection 能力提供；用假 connection 捕获 handler。
  const fetchRoutes = new Map()
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-m44b-legacy-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const cfgText = JSON.stringify({ bridge: { port: 1, fishRuntimeDir: fishRuntime } })
  fs.writeFileSync(path.join(dir, 'config.json'), cfgText)
  let prevCfg = null
  try { prevCfg = fs.readFileSync(TEST_CONFIG_PATH, 'utf8') } catch { prevCfg = null }
  try { fs.mkdirSync(path.dirname(TEST_CONFIG_PATH), { recursive: true }); fs.writeFileSync(TEST_CONFIG_PATH, cfgText, 'utf8') } catch {}
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const prevFetch = globalThis.fetch
  const prevMemoryDb = process.env.LYSMOR_MEMORY_DB
  const prevStartupDelay = process.env.LYSMOR_STARTUP_CHECK_DELAY_MS
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = '60000'
  // H1：本地 livingmemory.db 显式指向不存在路径 —— 鱼脑 /api/health 兼容 4/4 也不能把 memory 判成 ok。
  process.env.LYSMOR_MEMORY_DB = path.join(dir, 'no-such-livingmemory.db')
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ ok: true, mode: 'standalone', protocolVersion: 4, schemaVersion: 4 }) }
    if (u.endsWith('/api/proactive-status')) return { ok: true, status: 200, json: async () => ({ live: true, proactive_disabled: false }) }
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  }
  const h = makeFakeCtx({ connection: { fetch: { register: (def) => { fetchRoutes.set(def.path, def.fetch); return () => {} } } } })
  let mod = null
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?m44b-legacy=' + Date.now())
    await mod.apply(h.ctx)
    assert.ok(fetchRoutes.has('/api/lysmor/health'), '必须注册 /api/lysmor/health')
    const resp = await fetchRoutes.get('/api/lysmor/health')({ method: 'GET' })
    assert.equal(resp.status, 200)
    const j = await resp.json()
    assert.equal(j.mode, 'standalone', '旧字段 mode 保留')
    assert.equal(j.bridge, 'up', '旧字段 bridge 保留')
    assert.equal(j.protocolVersion, 4)
    assert.ok(j.protocol && typeof j.protocol === 'object', '旧字段 protocol 保留')
    assert.ok(STATES.includes(j.status), '并入四态 status')
    assert.ok(Array.isArray(j.findings) && j.health && j.health.status === j.status)
    assert.ok(j.skippedChecks.includes('voice: disabled'))
    // H1：本地记忆库不可读 → memory 面 unknown（code=memory-unreadable），整体不得是 ok。
    assert.equal(j.status, 'unknown', '鱼脑 health ok 不能冒充 memory ok：' + JSON.stringify(j.findings))
    assert.notEqual(j.status, 'ok')
    const memFinding = j.findings.find((x) => x.face === 'memory')
    assert.ok(memFinding && memFinding.status !== 'ok', 'memory finding 不得 ok：' + JSON.stringify(memFinding))
    assert.equal(memFinding.code, 'memory-unreadable')
    assert.ok(j.skippedChecks.includes('memory: memory-unreadable'), 'skippedChecks=' + JSON.stringify(j.skippedChecks))
  } finally {
    try { h.dispose() } catch {}
    globalThis.fetch = prevFetch
    if (prevMemoryDb === undefined) delete process.env.LYSMOR_MEMORY_DB; else process.env.LYSMOR_MEMORY_DB = prevMemoryDb
    if (prevStartupDelay === undefined) delete process.env.LYSMOR_STARTUP_CHECK_DELAY_MS; else process.env.LYSMOR_STARTUP_CHECK_DELAY_MS = prevStartupDelay
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS; else process.env.LYSMOR_TEST_HOOKS = prevHooks
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR; else process.env.LYSMOR_COMPANION_DIR = prevDir
    try {
      if (prevCfg === null) fs.rmSync(TEST_CONFIG_PATH, { force: true })
      else fs.writeFileSync(TEST_CONFIG_PATH, prevCfg, 'utf8')
    } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  }
})

// ── 3. 返修补齐（M3 退避重试 / 启动自检 / H1 默认 memory 探针 / 协议与 recent）──────────────

test('health backoff retrier：注入 timer，延迟 1s/2s/4s/8s/16s/30s 封顶，有界次数，stop 清理', () => {
  const timers = new Map()
  let nextId = 1
  const setTimer = (fn, ms) => {
    const id = nextId++
    const timer = { id, ms, unrefCalled: false, unref() { this.unrefCalled = true } }
    timers.set(id, { fn, ms, timer })
    return timer
  }
  const clearTimer = (t) => { if (t && t.id != null) timers.delete(t.id) }
  const retrier = createBackoffRetrier({ baseMs: 1000, maxDelayMs: 30000, maxAttempts: 6, setTimer, clearTimer })
  const calls = []
  assert.equal(retrier.schedule((attempt, delay) => { calls.push({ attempt, delay }) }), true)
  const fireNext = () => {
    const first = timers.entries().next().value
    assert.ok(first, '应当有待触发定时器')
    timers.delete(first[0])
    first[1].fn()
    return first[1].ms
  }
  const delays = []
  for (let i = 0; i < 6; i++) {
    delays.push(fireNext())
    if (i < 5) assert.equal(retrier.schedule((attempt, delay) => { calls.push({ attempt, delay }) }), true)
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 30000], '指数退避封顶 30s')
  assert.deepEqual(calls.map((c) => c.delay), delays)
  assert.deepEqual(calls.map((c) => c.attempt), [1, 2, 3, 4, 5, 6])
  assert.equal(retrier.schedule(() => {}), false, '达到 maxAttempts 后不再调度')
  assert.equal(retrier.state().exhausted, true)
  assert.equal(retrier.state().pending, false)
  // reset 后恢复；timer.unref 被调用；stop 取消在途定时器且不再调度
  retrier.reset()
  assert.equal(retrier.schedule(() => {}), true)
  const pending = timers.values().next().value
  assert.ok(pending)
  assert.equal(pending.timer.unrefCalled, true, '定时器必须 unref（不阻塞进程退出）')
  retrier.stop()
  assert.equal(timers.size, 0, 'stop 必须清理在途定时器')
  assert.equal(retrier.schedule(() => {}), false, 'stop 后禁止再调度')
})

const okFishFetch = async (url) => {
  const u = String(url)
  if (u.endsWith('/api/health')) return { ok: true, status: 200, json: async () => ({ ok: true, mode: 'standalone', protocolVersion: 4, schemaVersion: 4 }) }
  throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
}

test('路由级 H1：本地 livingmemory.db 不可读但鱼脑 /api/health=ok 且 voice 配置完整 → 整体不得 ok，memory=unknown/memory-unreadable', async () => {
  await withPlugin(async ({ h }) => {
    const r = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'GET' })
    assert.equal(r.status, 200)
    const j = r.json
    assert.notEqual(j.status, 'ok', '本地记忆库不可读时整体绝不能是 ok：' + JSON.stringify(j.findings))
    assert.equal(j.status, 'unknown', 'memory unknown 应把整体拉到 unknown')
    const bridge = j.findings.find((x) => x.face === 'bridge')
    assert.equal(bridge.status, 'ok', '鱼脑 health 本身正常')
    const memory = j.findings.find((x) => x.face === 'memory')
    assert.ok(memory, '应有 memory finding')
    assert.notEqual(memory.status, 'ok', '鱼脑 ok 不能冒充 memory ok：' + JSON.stringify(memory))
    assert.equal(memory.status, 'unknown')
    assert.equal(memory.code, 'memory-unreadable')
    assert.ok(j.skippedChecks.includes('memory: memory-unreadable'), 'skippedChecks=' + JSON.stringify(j.skippedChecks))
    const voice = j.findings.find((x) => x.face === 'voice')
    assert.equal(voice.status, 'ok', 'voice 配置完整时 voice 面 ok（不实际发 TTS）')
  }, { fetchStub: okFishFetch, config: { voice: { enabled: true, apiKey: 'sk-test-voice-key' } } })
})

test('路由级 M3：apply 完成后异步执行启动自检（无需请求就探测鱼脑 /api/health），结果缓存、首读命中 cached:true', async () => {
  let healthFetches = 0
  const fetchStub = async (url) => {
    if (String(url).endsWith('/api/health')) { healthFetches += 1; return { ok: true, status: 200, json: async () => ({ ok: true, mode: 'standalone', protocolVersion: 4, schemaVersion: 4 }) } }
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  }
  await withPlugin(async ({ h }) => {
    const deadline = Date.now() + 1000
    while (healthFetches < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    assert.ok(healthFetches >= 1, '启动自检应在 apply 后主动调用鱼脑 /api/health')
    // 等启动自检的 compute 落缓存（通常几毫秒内；并发首读也能共享 inflight 并标 cached:true）。
    await new Promise((r) => setTimeout(r, 20))
    const first = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'GET' })
    assert.equal(first.status, 200)
    assert.equal(first.json.cached, true, '启动自检结果应缓存，/sys/health 首读命中 cached:true')
    const fetchesBefore = healthFetches
    const second = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'GET' })
    assert.equal(second.json.cached, true)
    assert.equal(healthFetches, fetchesBefore, '缓存窗口内不应重复探测鱼脑')
  }, { fetchStub, startupCheck: true })
})

test('路由级 M3：bridge refused 退避重试有界（注入短 env timer）—— 初始 1 次 + 3 次重试后停止', async () => {
  let healthFetches = 0
  const fetchStub = async (url) => {
    if (String(url).endsWith('/api/health')) { healthFetches += 1 }
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  }
  await withPlugin(async ({ h }) => {
    const deadline = Date.now() + 1500
    while (healthFetches < 4 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10))
    assert.equal(healthFetches, 4, '初始探测 1 次 + maxAttempts=3 次退避重试')
    await new Promise((r) => setTimeout(r, 150))
    assert.equal(healthFetches, 4, '达到重试上限后必须停止，不再打鱼脑')
    const r = await callRoute(h, '/__lysmor-companion/sys/health', { method: 'GET' })
    // 缓存可能已过期（2s 不至于），此处只为确认路由可用，不增加 bridge 失败面语义断言。
    assert.equal(r.status, 200)
  }, { fetchStub, startupCheck: true, retry: { baseMs: 15, maxDelayMs: 30, maxAttempts: 3 } })
})

test('路由级 M3：dispose 清理退避重试与启动自检定时器 —— 不再有后续探测', async () => {
  let healthFetches = 0
  const fetchStub = async (url) => {
    if (String(url).endsWith('/api/health')) { healthFetches += 1 }
    throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })
  }
  await withPlugin(async ({ h }) => {
    const deadline = Date.now() + 1000
    while (healthFetches < 1 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    assert.equal(healthFetches, 1, '初始启动自检已探测一次')
    h.dispose()
    await new Promise((r) => setTimeout(r, 220))
    assert.equal(healthFetches, 1, 'dispose 后重试定时器被清除，不得再探测')
  }, { fetchStub, startupCheck: true, retry: { baseMs: 80, maxDelayMs: 160, maxAttempts: 5 } })
})
