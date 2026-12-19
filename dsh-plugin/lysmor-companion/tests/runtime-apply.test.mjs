import test from 'node:test'
import assert from 'node:assert'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'

// 蓝军教训（2026-12-15 夜）：本轮两处作用域缺陷（liveAgents / roots）旧测试完全没抓到，
// 因为它们只做源码正则。这里改成**真加载 lib/index.js、真调 apply()、真调路由与投递闭包**，
// 让 ReferenceError 现形（不 mock 被测逻辑）。

const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')

function makeCtx(routes) {
  const listeners = new Map()
  const disposers = []
  const logs = []
  const ctx = {
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch { /* ignore */ } } },
    get: () => null,
    _logs: logs,
    // E-19：捕获 safeLog 输出（ctx.console.warn/info），用来断言「失败必须留痕」
    console: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: () => {}, debug: () => {} },
    on: (name, fn) => {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
    },
    emit: async (name, payload, nextDecision) => {
      for (const fn of listeners.get(name) || []) {
        await fn(payload, async () => nextDecision || { kind: 'enter', messages: [] })
      }
    },
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch { /* 旧宿主无此能力 */ } },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    // 捕获注册的工具（E-14 之类要直接调 handler）
    tools: { register: (def) => { if (!ctx._tools) ctx._tools = new Map(); ctx._tools.set(def.name, def) } },
    commands: { register: () => {} },
    connection: {},
    logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  }
  ctx.webServer = {
    origin: 'http://127.0.0.1:59999',
    register: (def) => { routes.set(def.path, def.handler) },
    registerUpgrade: () => {},
  }
  return ctx
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    writeHead(code) { this.statusCode = code },
    write() {},
    end(body) { this.body = body },
  }
}

test('apply() 后 /studio?view=memory&q=... 不抛 ReferenceError 且 ok:true', async (t) => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const routes = new Map()
  const ctx = makeCtx(routes)
  t?.after?.(() => ctx.dispose())
  const mod = await import(pathToFileURL(libEntry).href + '?t=' + Date.now())
  await mod.apply(ctx)
  const handler = routes.get('/__lysmor-companion/studio')
  assert.ok(handler, '必须注册 /studio 路由')
  const res = makeRes()
  const req = {
    method: 'GET',
    url: '/__lysmor-companion/studio?view=memory&q=' + encodeURIComponent('她'),
    headers: {},
    socket: { remoteAddress: '127.0.0.1', localPort: 59999 },
  }
  await handler(req, res)
  const body = JSON.parse(String(res.body || '{}'))
  assert.strictEqual(res.statusCode, 200, 'HTTP 200')
  assert.strictEqual(body.ok, true, 'view=memory 必须 ok:true（曾经的 bug：roots is not defined → 500）')
  assert.ok(Object.prototype.hasOwnProperty.call(body, 'search'), '必须返回 search 字段')
})

test('投递闭包可执行且只投最近活跃的一个会话（liveAgents 作用域）', async (t) => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const routes = new Map()
  const ctx = makeCtx(routes)
  t?.after?.(() => ctx.dispose())
  const mod = await import(pathToFileURL(libEntry).href + '?t=' + Date.now())
  await mod.apply(ctx)
  const seam = ctx.__lysmorTest
  assert.ok(seam && typeof seam.deliverToSessions === 'function', '应挂上测试缝（LYSMOR_TEST_HOOKS=1）')
  let a = 0, b = 0
  seam.liveAgents.set('s-old', { followup: () => { a += 1 } })
  seam.liveAgents.set('s-new', { followup: () => { b += 1 } })
  seam.lastActive.set('s-old', 1000)
  seam.lastActive.set('s-new', 2000)
  const store = {
    __primary: 's-new',
    's-old': { bound: true, rational: false },
    's-new': { bound: true, rational: false },
    's-unbound': { bound: false, rational: false },
    's-rational': { bound: true, rational: true },
  }
  const r = seam.deliverToSessions({ text: '在吗' }, store)
  assert.strictEqual(r.delivered, 1, '只投一个会话（不广播）')
  assert.strictEqual(r.session, 's-new', '投给最近活跃的那个')
  assert.strictEqual(a, 0, '旧会话不应收到')
  assert.strictEqual(b, 1, '新会话应收到一次')
})

test('无可用句柄时投递返回原因且不静默成功', async (t) => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const routes = new Map()
  const ctx = makeCtx(routes)
  t?.after?.(() => ctx.dispose())
  const mod = await import(pathToFileURL(libEntry).href + '?t=' + Date.now())
  await mod.apply(ctx)
  const seam = ctx.__lysmorTest
  const r = seam.deliverToSessions({ text: '在吗' }, { __primary: 's-1', 's-1': { bound: true, rational: false } })
  assert.strictEqual(r.delivered, 0)
  assert.strictEqual(r.reason, 'no_live_agent')
})

// ---- E-01 / E-03 运行时承重测试（蓝军指出旧测试是假绿：理 branches 不可达也能全绿）----
function tempStateDir(store) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e01-'))
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(store), null, 2), 'utf8')
  // 第二道保险：把鱼脑运行时目录也指到临时目录，任何「写鱼脑配置」的路径都碰不到真实仓库。
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { fishRuntimeDir: fishRuntime } }, null, 2), 'utf8')
  return dir
}

async function loadWithStore(store) {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = tempStateDir(store)
  process.env.LYSMOR_COMPANION_DIR = dir
  const routes = new Map()
  const ctx = makeCtx(routes)
  const mod = await import(pathToFileURL(libEntry).href + '?s=' + encodeURIComponent(dir))
  await mod.apply(ctx)
  return { ctx, routes, dir }
}

function decision() { return { kind: 'enter', messages: [] } }

test('E-01：理智模式的 pre-step 真的注入 RATIONAL_PROMPT（不是死分支）', async () => {
  const sid = 's-rational'
  const { ctx, dir } = await loadWithStore({ [sid]: { bound: true, rational: true } })
  try {
    const agent = { session: { id: sid } }
    const dec = decision()
    await ctx.emit('agent/pre-step', { agent, turn: 1 }, dec)
    const texts = (dec.messages || []).filter((m) => (m.source && m.source.kind || '').endsWith('/volatile')).map((m) => m.content[0].text)
    assert.equal(texts.length, 1, '理智模式必须注入一条 volatile（此前 pre-step 直接早退 → 0 注入）')
    assert.match(texts[0], /当前模式】绝对理智/, '注入内容必须声明当前模式')
    assert.match(texts[0], /【时间锚】/, '理智模式 volatile 保留时间锚')
    assert.doesNotMatch(texts[0], /她此刻的快照|她记得的事/, '理智模式不得注入状态')
  } finally {
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-03：跨轮同文本不再重复追加 volatile（去重承重）', async () => {
  // 真实状态下普通模式的 volatile 每轮都在变（生命值/记忆会更新），hash 去重主要对
  // **恒定文本**（理智规范）生效：第一轮注入后，第二轮同文本不得再追加。
  const sid = 's-rational-dedupe'
  const { ctx, dir } = await loadWithStore({ [sid]: { bound: true, rational: true } })
  try {
    const agent = { session: { id: sid } }
    const d1 = decision()
    await ctx.emit('agent/pre-step', { agent, turn: 1 }, d1)
    const d2 = decision()
    await ctx.emit('agent/pre-step', { agent, turn: 2 }, d2)
    const count = (d) => (d.messages || []).filter((m) => (m.source && m.source.kind || '').endsWith('/volatile')).length
    assert.equal(count(d1), 1, '第一轮应注入一条')
    assert.equal(count(d2), 0, '同文本跨轮不得重复追加（旧实现只同 turn 去重，跨轮会重复）')
  } finally {
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


// ---- E-06 / E-08 / E-14 回归（蓝军指出：这三条此前只有源码，没有测试）----
test('E-06：lastUserTextOf 跳过 volatile 与主动投递，只取用户真话', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e06-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e06=' + encodeURIComponent(dir))
    const msgs = [
      { role: 'user', content: [{ type: 'text', text: '今天好累' }] },
      { role: 'assistant', content: [{ type: 'text', text: '抱抱' }] },
      { role: 'user', source: { kind: 'plugin:dsh-lysmor-companion/volatile' }, content: [{ type: 'text', text: '【此刻状态】xx' }] },
      { role: 'user', source: { kind: 'plugin:dsh-lysmor-companion' }, content: [{ type: 'text', text: '在吗，想你了' }] },
    ]
    assert.equal(mod.lastUserTextOf(msgs), '今天好累', '必须跳过她自己的两条注入')
    assert.equal(mod.lastUserTextOf([]), '')
    assert.equal(mod.messageTextOf({ content: 'plain' }), 'plain')
  } finally {
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-08：游标 missing / corrupt / ok 三态可区分（corrupt 不再被当首次装机）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e08-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e08=' + encodeURIComponent(dir))
    // 缺失
    let r = mod.readPushCursor()
    assert.equal(r.status, 'missing', JSON.stringify(r))
    assert.equal(r.cursor, null)
    // 损坏
    fs.writeFileSync(path.join(dir, 'push-cursor.json'), '{oops', 'utf8')
    r = mod.readPushCursor()
    assert.equal(r.status, 'corrupt', JSON.stringify(r))
    assert.equal(r.cursor, null)
    // 合法
    fs.writeFileSync(path.join(dir, 'push-cursor.json'), JSON.stringify({ cursor: 7 }), 'utf8')
    r = mod.readPushCursor()
    assert.deepEqual({ status: r.status, cursor: r.cursor }, { status: 'ok', cursor: 7 })
  } finally {
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-14：桥不可达时 lymor_health 返回「红」而不是抛异常', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1' // 跳过启动自愈，绝不改真实 llm_config
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e14-'))
  // 隔离鱼脑目录：不带这份 config.json 时 loadConfig() 会回落真实仓库路径
  const fr14 = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fr14, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { fishRuntimeDir: fr14 } }), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  // 确定性：不碰网络（也不去探 8791），让所有 fetch 立即失败
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  try {
    const ctx = makeCtx(new Map())
    const mod = await import(pathToFileURL(libEntry).href + '?e14=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    const tool = ctx._tools && ctx._tools.get('lysmor_health')
    assert.ok(tool, '必须注册 lymor_health')
    const out = await tool.execute({})
    assert.match(String(out), /^红：/, '不可达必须渲染成红灯，实际：' + String(out).slice(0, 80))
    assert.match(String(out), /ECONNREFUSED|桥不可达/, '必须带原因')
    ctx.dispose() // 必须释放 apply 注册的轮询定时器，否则 node --test 跑完不退出
  } finally {
    globalThis.fetch = oldFetch
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


// ---- 事故回归（2026-12-16 08:43 真实故障）----
// 插件的「启动自愈」会用当前宿主 origin 覆写鱼脑 llm_config.json。我在 E-14 测试里 apply(ctx)
// 时宿主 origin 是假的 59999，结果把**真实**的 llm_config 指到死端口，她的聊天直接断。
// 这条测试锁死：LYSMOR_TEST_HOOKS=1 时绝不允许改写鱼脑配置。
test('事故回归：测试模式下 apply 不得改写鱼脑 llm_config.json', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-heal-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const cfgPath = path.join(fishRuntime, 'llm_config.json')
  const original = {
    default_provider: 'dsh-host',
    provider: [{ id: 'dsh-host', provider_source_id: 'x', model: 'm', timeout: 120 }],
    // 关键：原 api_base 指向**死端口**——与真实事故一致（当时指向已停的 59999）。
    // 若守卫失效，自愈会判定「原宿主已死」并接管，把真实配置改到测试宿主端口。
    provider_sources: [{ id: 'x', api_base: 'http://127.0.0.1:1/__lysmor-companion/llm/v1', key: ['k'], enable: true }],
    _lysmor_managed: { by: 'dsh-lysmor-companion', at: '2026-12-16T00:00:00.000Z' },
  }
  fs.writeFileSync(cfgPath, JSON.stringify(original, null, 2), 'utf8')
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { fishRuntimeDir: fishRuntime } }, null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  try {
    const ctx = makeCtx(new Map())
    const mod = await import(pathToFileURL(libEntry).href + '?heal=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    await new Promise((r) => setTimeout(r, 400)) // 自愈是后台循环，给它机会犯错
    const now = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    assert.equal(now.provider_sources[0].api_base, original.provider_sources[0].api_base,
      '测试模式必须跳过自愈，绝不能把鱼脑指向测试宿主端口')
    ctx.dispose()
  } finally {
    delete process.env.LYSMOR_TEST_HOOKS
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})


// ---- E-05 / E-17 / E-19 回归（2026-12-16 插件收口）----
// E-13 的 push since 语义与「轮询游标只读 last」放在 tests/e13-push.test.mjs：
// config.js 的 CONFIG_PATH 按进程首次 import 固化，放在本文件里会读到别的用例留下的配置。
test('E-05：热重载后 liveAgents 无句柄时，回落 ctx.get("agents").get(sessionId) 仍能投递', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e05-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { fishRuntimeDir: fishRuntime } }), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const routes = new Map()
  const ctx = makeCtx(routes)
  let delivered = null
  const hot = { followup: (msg) => { delivered = msg } }
  // 模拟热重载：agent/created 不会为本进程补发，s-hot 在 liveAgents 里没有句柄
  ctx.get = (name) => (name === 'agents' ? { get: (sid) => (sid === 's-hot' ? hot : null) } : null)
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e05=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    const seam = ctx.__lysmorTest
    assert.ok(seam, '应挂上测试缝')
    assert.equal(seam.liveAgents.has('s-hot'), false, '前提：这个会话没有事件注册的句柄')
    const r = seam.deliverToSessions({ text: '在吗' }, { __primary: 's-hot', 's-hot': { bound: true, rational: false } })
    assert.equal(r.delivered, 1, '必须经 ctx.get("agents").get() 补回句柄后投递成功')
    assert.equal(r.session, 's-hot')
    assert.ok(delivered && delivered.content[0].text === '在吗', 'followup 必须收到真实文本')
    assert.equal(seam.liveAgents.has('s-hot'), true, '取到的句柄要缓存进 liveAgents')
  } finally {
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-17：inject 补齐 attachments 与 credentials，webServer 保持动态注入', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e17-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e17=' + encodeURIComponent(dir))
    for (const dep of ['tools', 'connection', 'systemPrompt', 'commands']) {
      assert.ok(mod.inject.includes(dep), 'inject 缺少核心依赖：' + dep)
    }
    for (const dep of ['llm', 'attachments', 'credentials', 'webServer']) {
      assert.equal(mod.inject.includes(dep), false, '可选面不得写死成静态 inject：' + dep)
    }
    const src = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8')
    assert.match(src, /ctx\.inject\?\.\(\['webServer'\]/, '动态注入 webServer 的调用必须还在')
    // credentials 服务的真实读取路径（未声明 inject 时该属性访问会抛、令牌静默回落 env）
    const { resolveToken } = await import(pathToFileURL(path.join(here, '..', 'src', 'credentials.js')).href)
    assert.equal(await resolveToken({ credentials: { readRecord: async () => ({ key: 'K-E17' }) } }), 'K-E17')
  } finally {
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-19：绑定/理智写盘失败必须留痕（不再静默）', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e19a-'))
  const blocker = path.join(dir, 'not-a-dir')
  fs.writeFileSync(blocker, 'x', 'utf8')
  process.env.LYSMOR_COMPANION_DIR = blocker // 目录位置是个文件 → saveStore 的 mkdirSync 必失败
  const routes = new Map()
  const ctx = makeCtx(routes)
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e19a=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    const handler = routes.get('/__lysmor-companion/rational')
    assert.ok(handler, '/rational 路由应已注册')
    const req = new EventEmitter()
    req.method = 'POST'
    req.url = '/__lysmor-companion/rational'
    req.headers = { host: '127.0.0.1' }
    req.destroy = () => {}
    setImmediate(() => {
      req.emit('data', Buffer.from(JSON.stringify({ session: 'e19-save', rational: true })))
      req.emit('end')
    })
    const res = makeRes()
    await handler(req, res)
    const body = JSON.parse(String(res.body || '{}'))
    assert.equal(res.statusCode, 200)
    assert.equal(body.ok, true)
    assert.equal(body.rational, true, '写盘失败不挡内存态切换')
    assert.ok(ctx._logs.some((m) => m.includes('会话状态写盘失败')), '写盘失败必须打 warn 日志留痕，实际日志：' + JSON.stringify(ctx._logs))
  } finally {
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-4：轮次写回失败进入 outbox，至少一次重试且 /panel 可见积压', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e19b-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { port: 18792, fishRuntimeDir: fishRuntime } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary({ 'e19-turn': { bound: true, rational: false } })), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map()
  const ctx = makeCtx(routes)
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e19b=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    const sid = 'e19-turn'
    const events = [
      { type: 'user/message', data: { role: 'user', turn: 1, content: [{ type: 'text', text: '你好呀' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我在' }] } } },
    ]
    await ctx.emit('agent/turn-stopping', { agent: { session: { id: sid, ownEvents: () => events } }, turn: 1 })
    const handler = routes.get('/__lysmor-companion/panel')
    assert.ok(handler)
    const res = makeRes()
    await handler({ method: 'GET', url: '/__lysmor-companion/panel', headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59999 } }, res)
    const body = JSON.parse(String(res.body || '{}'))
    assert.ok(body.outbox && body.outbox.pending >= 1, '失败轮次必须留在 outbox 待重试：' + JSON.stringify(body.outbox))
    assert.ok(!body.fishSyncError, '进入可靠队列后不应走旧的直接写回错误字段')
    const ob = JSON.parse(fs.readFileSync(path.join(dir, 'outbox', 'outbox-0000.jsonl'), 'utf8').trim().split('\n')[0])
    assert.equal(ob.sid, sid)
    assert.equal(ob.turn_id.startsWith('trn_'), true, '必须有幂等 turn_id')
  } finally {
    globalThis.fetch = oldFetch
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('E-19：outbox 初始化失败时降级直接写回并留痕可查', async () => {
  process.env.LYSMOR_TEST_HOOKS = '1'
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e19c-'))
  const fishRuntime = path.join(dir, 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ bridge: { port: 18792, fishRuntimeDir: fishRuntime } }), 'utf8')
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary({ 'e19-turn': { bound: true, rational: false } })), 'utf8')
  // 用普通文件占住 outbox 目录名，让 createOutbox 抛错，触发降级分支
  fs.writeFileSync(path.join(dir, 'outbox'), 'not a dir', 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  const routes = new Map()
  const ctx = makeCtx(routes)
  try {
    const mod = await import(pathToFileURL(libEntry).href + '?e19c=' + encodeURIComponent(dir))
    await mod.apply(ctx)
    const sid = 'e19-turn'
    const events = [
      { type: 'user/message', data: { role: 'user', turn: 1, content: [{ type: 'text', text: '你好呀' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我在' }] } } },
    ]
    await ctx.emit('agent/turn-stopping', { agent: { session: { id: sid, ownEvents: () => events } }, turn: 1 })
    assert.ok(ctx._logs.some((m) => m.includes('轮次写回鱼脑失败')), '降级路径写回失败必须打 warn 日志留痕，实际日志：' + JSON.stringify(ctx._logs))
    const handler = routes.get('/__lysmor-companion/panel')
    const res = makeRes()
    await handler({ method: 'GET', url: '/__lysmor-companion/panel', headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59999 } }, res)
    const body = JSON.parse(String(res.body || '{}'))
    assert.match(String(body.fishSyncError || ''), /recordTurn/, '降级失败原因必须从 /panel 可查')
    assert.equal(body.outbox && body.outbox.disabled, true)
  } finally {
    globalThis.fetch = oldFetch
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('P0-5：primary 归属——非 primary 已绑定会话零注入，primary 正常注入', async () => {
  const store = { __primary: 's-own', 's-own': { bound: true, rational: true }, 's-other': { bound: true, rational: true } }
  const { ctx, dir } = await loadWithStore(store)
  try {
    const mk = (sid) => ({ agent: { session: { id: sid } }, turn: 1 })
    const dOwn = decision()
    await ctx.emit('agent/pre-step', mk('s-own'), dOwn)
    const ownMsgs = (dOwn.messages || []).filter((m) => (m.source && m.source.kind || '').endsWith('/volatile'))
    assert.equal(ownMsgs.length, 1, 'primary 会话必须注入')
    const dOther = decision()
    await ctx.emit('agent/pre-step', mk('s-other'), dOther)
    const otherMsgs = (dOther.messages || []).filter((m) => (m.source && m.source.kind || '').endsWith('/volatile'))
    assert.equal(otherMsgs.length, 0, '非 primary 会话零注入')
  } finally {
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makePostReq(url, body) {
  var req = {
    method: 'POST', url, headers: {},
    socket: { remoteAddress: '127.0.0.1', localPort: 59999 },
    on(ev, fn) {
      if (ev === 'data') fn(Buffer.from(JSON.stringify(body || {})))
      if (ev === 'end') fn()
      return req
    },
    destroy() {},
  }
  return req
}

test('P0-8：/interrupt 记 played_ms + 清未播队列 → 下一轮账本落 assistant_played_ms', async () => {
  const sid = 's-barge'
  const { ctx, routes, dir } = await loadWithStore({ [sid]: { bound: true, rational: false } })
  const oldFetch = globalThis.fetch
  globalThis.fetch = () => Promise.reject(new Error('ECONNREFUSED (test stub)'))
  try {
    const h = routes.get('/__lysmor-companion/interrupt')
    assert.ok(h, '必须注册 /interrupt 路由')
    const res = makeRes()
    await h(makePostReq('/__lysmor-companion/interrupt', { session: sid, played_ms: 1234 }), res)
    const body = JSON.parse(String(res.body || '{}'))
    assert.strictEqual(res.statusCode, 200)
    assert.equal(body.ok, true)
    assert.equal(body.played_ms, 1234)
    assert.equal(body.cut, true, 'L2：必须给该会话投递 cut 清未播队列')
    assert.equal(body.cancelled, false, '测试宿主无 agents 能力时必须如实返回未取消（退化 L1/L2）')
    const qh = routes.get('/__lysmor-companion/voice/queue')
    const qres = makeRes()
    await qh({ method: 'GET', url: '/__lysmor-companion/voice/queue?session=' + sid + '&since=0', headers: {}, socket: { remoteAddress: '127.0.0.1', localPort: 59999 } }, qres)
    const qb = JSON.parse(String(qres.body || '{}'))
    assert.ok((qb.items || []).some((x) => x && x.cut === true), '队列里必须有 cut 项')
    const events = [
      { type: 'user/message', data: { role: 'user', turn: 1, content: [{ type: 'text', text: '打断测试' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '她说到一半' }] } } },
    ]
    await ctx.emit('agent/turn-stopping', { agent: { session: { id: sid, ownEvents: () => events } }, turn: 1 })
    const shard = path.join(dir, 'outbox', 'outbox-0000.jsonl')
    const rec = JSON.parse(fs.readFileSync(shard, 'utf8').trim().split('\n')[0])
    assert.equal(rec.assistant_played_ms, 1234, 'played_ms 必须进账本')
  } finally {
    globalThis.fetch = oldFetch
    ctx.dispose()
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
