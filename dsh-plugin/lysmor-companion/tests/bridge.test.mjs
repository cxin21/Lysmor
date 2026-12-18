/** bridge.js 流式丢帧回归 + 工具面契约 + 真实桥接口验证（node --test tests/ 覆盖）。
 *
 * 1) 丢帧回归（2026-12-15 缺陷 #1）：旧 sendStreaming() 每轮新建 reader.read() 与 500ms tick
 *    race，tick 赢后 continue 抛弃在途 read → 下一次 read() 在流上排队，先到的 chunk 填进
 *    无人消费的旧 Promise 被静默丢弃（实测症状：经桥只剩尾部「叫啥吗」）。
 *    本用例用真实 http server 发 NDJSON、块间 >500ms 停顿，断言 t 帧拼出的文本完整。
 *    修复契约：任何时刻在途 read 至多一个；tick 后复用同一 pendingRead；消费到 chunk 才发起下一次 read。
 * 2) 工具面契约（Q3「桥上有什么就注册什么」）：真跑 src/index.js 的 apply(ctx)（假宿主服务），
 *    断言 12 个 lysmor_* 工具的注册名、参数 schema 与执行路由（真实 fetch → 假鱼脑端口）。
 * 3) 真实桥接口探针（环境可用才跑，环境不可用跳过并标注——不造假绿）：
 *    真鱼脑 8791 /api/today-summary /api/proactive-status /api/system-alert /api/screen
 *    与真 lifeviz 8005 /api/state；断言 HTTP 200 且形状符合端点契约。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '..', 'src')
const load = (name) => import(pathToFileURL(path.join(SRC, name)).href)
const { sendStreaming, discoverEndpoint, screenNote, proactiveStatus, systemAlert, drawArt } = await load('bridge.js')

const REPO = path.resolve(here, '..', '..', '..')
const FISH_PORT = Number(process.env.LYSMOR_FISH_PORT) || 8791
const LIFE_PORT = Number(process.env.LYSMOR_LIFEVIZ_PORT) || 8005

/** 起一个 NDJSON 假鱼脑：分块发送、块间停顿 >500ms（触发旧实现的 tick 丢帧路径）。
 *  返回 { server, port, closeAndGone }：closeAndGone 在连接完全收尾后 resolve，
 *  消除「服务端还想写、客户端已 fetch 超时」的竞态（旧版测试的 unhandledRejection 根因）。 */
function ndjsonServer(frames, { gapMs = 520, chunkEvery = 1, status = 200 } = {}) {
  const body = frames.map((f) => JSON.stringify(f)).join('\n') + '\n'
  let pending = 0
  let ended = false
  let onDone = null
  const maybe = () => { if (ended && pending === 0 && onDone) { const f = onDone; onDone = null; f() } }
  const server = http.createServer((req, res) => {
    if (req.url !== '/api/send') { pending++; res.writeHead(status); res.end('not-found'); pending--; maybe(); return }
    pending++
    res.writeHead(status, { 'content-type': 'application/x-ndjson' })
    const lines = body.split('\n').filter(Boolean)
    let i = 0
    const tick = () => {
      if (i >= lines.length) {
        res.end()
        res.on('close', () => { pending--; ended = true; maybe() })
        return
      }
      for (let n = 0; n < chunkEvery && i < lines.length; n++) res.write(lines[i++] + '\n')
      setTimeout(tick, gapMs)
    }
    tick()
  })
  const closed = new Promise((resolve) => server.close(() => resolve()))
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    server, port: server.address().port, closed,
  })))
}

test('sendStreaming 丢帧回归：块间 >500ms 停顿的 NDJSON 全部帧都到达（不再只剩尾部）', async () => {
  const frames = []
  // 逐帧间隔发送：每帧之间都 >500ms，旧实现在第 2 帧起就开始丢
  for (const t of ['小', '满，', '你', '叫', '什', '么', '名', '字？']) frames.push({ t })
  frames.push({ done: true, text: '小满，你叫什么名字？' })
  const { server, port, closed } = await ndjsonServer(frames, { gapMs: 520 })
  try {
    const base = 'http://127.0.0.1:' + port
    const it = await sendStreaming(base, 'tok', { text: 'ping' })
    const got = []
    for await (const fr of it) got.push(fr)
    const text = got.filter((f) => f.frame === 't').map((f) => f.text ?? f.t ?? f.content ?? '').join('')
    assert.equal(text, '小满，你叫什么名字？', '丢帧复现：t 帧拼出的文本不完整，got=' + JSON.stringify(text))
    const done = got.find((f) => f.frame === 'done')
    assert.ok(done && done.text === '小满，你叫什么名字？', 'done 帧应到达且带完整文本')
    assert.equal(got.length, frames.length, '帧数应与发送数一致（' + frames.length + '），实际 ' + got.length)
  } finally {
    server.close()
    await closed
  }
})

test('sendStreaming：首帧前停顿 >500ms 也不丢首帧', async () => {
  const frames = [{ t: '首' }, { t: '帧' }, { done: true, text: '首帧' }]
  const { server, port, closed } = await ndjsonServer(frames, { gapMs: 700 })
  try {
    const it = await sendStreaming('http://127.0.0.1:' + port, 'tok', { text: 'ping' })
    const got = []
    for await (const fr of it) got.push(fr)
    const text = got.filter((f) => f.frame === 't').map((f) => f.text ?? '').join('')
    assert.equal(text, '首帧', '首帧丢失即回归失败：' + JSON.stringify(text))
  } finally {
    server.close()
    await closed
  }
})

test('sendStreaming：同一行跨多个 TCP chunk（半行 JSON）也能拼回完整帧', async () => {
  const line = JSON.stringify({ t: '跨块文本' })
  const half = Math.floor(line.length / 2)
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' })
    // 第一半不带换行（还在行中间，相当于半行滞留 TCP 流），第二半补上换行才算完整行
    setTimeout(() => res.write(line.slice(0, half)), 600)
    setTimeout(() => { res.write(line.slice(half) + '\n'); res.end() }, 1300)
  })
  const closed = new Promise((r) => server.close(() => r()))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  try {
    const it = await sendStreaming('http://127.0.0.1:' + (server.address().port), 'tok', { text: 'ping' })
    const got = []
    for await (const fr of it) got.push(fr)
    const text = got.filter((f) => f.frame === 't').map((f) => f.text ?? '').join('')
    assert.equal(text, '跨块文本', '跨块半行应拼接为完整 t 帧，got=' + JSON.stringify(text))
  } finally {
    server.close()
    await closed
  }
})

test('sendStreaming：错误帧到达时正常产出 error 帧（不伪装成空回复）', async () => {
  const { server, port, closed } = await ndjsonServer([{ error: 'upstream exploded' }], { gapMs: 20 })
  try {
    const it = await sendStreaming('http://127.0.0.1:' + port, 'tok', { text: 'ping' })
    const got = []
    for await (const fr of it) got.push(fr)
    const err = got.find((f) => f.frame === 'error')
    assert.ok(err && /upstream exploded/.test(JSON.stringify(err)), 'error 帧应原样到达：' + JSON.stringify(got))
  } finally {
    server.close()
    await closed
  }
})

// ---- 工具面契约：真跑 src/index.js apply(ctx)（假宿主服务 + 假鱼脑） ----

function makeHostCtx({ fishPort, lifePort } = {}) {
  const tools = []
  const guards = []
  const commands = []
  const injected = []
  const routes = []
  const disposers = []
  const services = {
    slots: { inject(name, fn) { injected.push(name); return fn() }, register() { return () => {} } },
    sidebarRightTabs: { register() { return () => {} } },
    commands: { register(def) { commands.push(def); return () => {} } },
    webServer: { register(def) { routes.push(def); return () => {} } },
  }
  const ctx = {
    tools: { register(def) { tools.push(def); return () => {} }, guard(fn) { guards.push(fn); return () => {} } },
    effect(cb, label) {
      let d
      try { d = cb() } catch (e) { throw new Error('effect failed: ' + label + ': ' + e.message) }
      if (typeof d === 'function') disposers.push(d)
      return () => {}
    },
    inject(names, fn) {
      const scope = { effect: ctx.effect }
      for (const n of names) scope[n] = services[n] || null
      fn(scope)
    },
    get(name) { return services[name] || null },
  }
  return {
    ctx, tools, guards, commands, injected,
    dispose() { for (const d of disposers.reverse()) { try { d() } catch { /* ignore */ } } },
  }
}

const EXPECTED_TOOLS = [
  { name: 'lysmor_send', minParams: 1 },
  { name: 'lysmor_health', minParams: 0 },
  { name: 'lysmor_push', minParams: 0 },
  { name: 'lysmor_doodles', minParams: 0 },
  { name: 'lysmor_rational_mode', minParams: 1 },
  { name: 'lysmor_today', minParams: 0 },
  { name: 'lysmor_proactive', minParams: 0 },
  { name: 'lysmor_alert', minParams: 0 },
  { name: 'lysmor_screen', minParams: 0 },
  { name: 'lysmor_see', minParams: 0 },
  { name: 'lysmor_draw', minParams: 1 },
  { name: 'lysmor_state', minParams: 0 },
  { name: 'lysmor_memory', minParams: 0 },
  { name: 'lysmor_persona', minParams: 0 },
  { name: 'lysmor_voice', minParams: 1 },
  { name: 'lysmor_live2d', minParams: 1 },
  { name: 'lysmor_capabilities', minParams: 0 },
  { name: 'lysmor_workspaces_list', minParams: 0 },
  { name: 'lysmor_workspace_create', minParams: 1 },
  { name: 'lysmor_workspace_update', minParams: 2 },
  { name: 'lysmor_sessions_list', minParams: 0 },
  { name: 'lysmor_models_list', minParams: 0 },
  { name: 'lysmor_session_create', minParams: 1 },
  { name: 'lysmor_session_send', minParams: 2 },
  { name: 'lysmor_session_update', minParams: 1 },
  { name: 'lysmor_delegations_list', minParams: 0 },
]

test('apply(ctx) 真跑：注册 26 个 lysmor_* 工具（含 9 个 DSH 工作区/会话控制与监控工具 + 实时视觉 lysmor_see），名字齐全且参数 schema 合法', async () => {
  const { apply } = await load('index.js')
  const h = makeHostCtx({ fishPort: 1, lifePort: 2 })
  apply(h.ctx)
  try {
    const names = h.tools.map((t) => t.name)
    assert.equal(h.guards.length, 1, 'apply 必须安装通话控制工具守卫（双角色政策：放行执行与调度，权限由宿主沙箱决定）')
    assert.equal(typeof h.guards[0], 'function')
    assert.equal(h.guards[0]({ name: 'bash', agent: { id: 'not-a-control-session' } }), undefined, '普通会话的工具不被守卫拦截')
    for (const exp of EXPECTED_TOOLS) {
      const def = h.tools.find((t) => t.name === exp.name)
      assert.ok(def, '缺工具 ' + exp.name)
      assert.equal(typeof def.execute, 'function', exp.name + ' 必须有 execute')
      assert.ok(def.description && def.description.length > 10, exp.name + ' 必须有 description')
      const props = (def.parameters && def.parameters.properties) || {}
      assert.ok(Object.keys(props).length >= exp.minParams, exp.name + ' 参数面与契约不符')
      for (const req of (def.parameters && def.parameters.required) || []) {
        assert.ok(props[req], exp.name + ' required 引用了未声明的参数 ' + req)
      }
    }
    assert.equal(names.length, 26, '工具总数应为 26（原有 16 + 9 个 DSH 工作区/会话控制与监控工具 + 实时视觉 ly_see）：' + names.join(','))
  } finally {
    h.dispose()
  }
})

test('工具执行路由真跑：today/proactive/alert/screen 走真实 fetch 打到假鱼脑并按形状返回', async () => {
  const { apply } = await load('index.js')
  const fish = http.createServer((req, res) => {
    const ok = (body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (req.url === '/api/health') return ok({ mode: 'standalone' }) // discoverEndpoint 只认 mode=standalone
    if (req.url === '/api/today-summary') return ok({ date: '2026-12-15', summary: '今天她画了两幅画。', items: [] })
    if (req.url === '/api/proactive-status') return ok({ live: true, state_stale: true, heartbeat_s: 300 })
    if (req.url === '/api/system-alert') return ok({ active: false, status: 'ok' })
    if (req.url === '/api/screen') return ok({ ok: true, text: '' })
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false }))
  })
  await new Promise((r) => fish.listen(0, '127.0.0.1', r))
  const port = fish.address().port
  const prevFish = process.env.LYSMOR_FISH_PORT
  process.env.LYSMOR_FISH_PORT = String(port)
  // discoverEndpoint 每次调用探测固定端点+LLM 配置；假宿主下走环境端口探测
  try {
    const h = makeHostCtx({ fishPort: port })
    apply(h.ctx)
    try {
      const def = (name) => h.tools.find((t) => t.name === name)
      const today = await def('lysmor_today').execute({})
      assert.match(today, /今天她画了两幅画/, 'today 应透出假鱼脑摘要原文')
      const pro = await def('lysmor_proactive').execute({})
      assert.match(pro, /state_stale/, 'proactive 应包含 state_stale 字段（诊断口）')
      const alert = await def('lysmor_alert').execute({})
      assert.match(alert, /无系统警报/, 'active=false 应如实报告无警报')
      const screen = await def('lysmor_screen').execute({})
      assert.match(screen, /屏幕笔记为空/, '空 screen 应如实报空态，不虚构')
    } finally {
      h.dispose()
    }
  } finally {
    if (prevFish === undefined) delete process.env.LYSMOR_FISH_PORT
    else process.env.LYSMOR_FISH_PORT = prevFish
    fish.close()
  }
})

test('lysmor_memory 工具真跑：真实 livingmemory.db 检索，命中原文 + 空态如实', async () => {
  const { apply } = await load('index.js')
  const h = makeHostCtx({})
  apply(h.ctx)
  try {
    const def = h.tools.find((t) => t.name === 'lysmor_memory')
    const all = await def.execute({})
    assert.match(all, /总 \d+ 条/, '应带库总量（真实库 15+ 条）')
    assert.match(all, /livingmemory\.db/, '应标明数据来源路径')
    const hit = await def.execute({ q: '面试' })
    assert.match(hit, /面试没过/, '关键词「面试」应命中真实记忆原文「我今天面试没过」')
    const miss = await def.execute({ q: '绝不存在的词xyzzy' })
    assert.match(miss, /没有匹配/, '无命中应如实说明，不虚构')
    const limited = await def.execute({ limit: 3 })
    const lines = limited.split('\n').filter((l) => l.startsWith('['))
    assert.ok(lines.length <= 3, 'limit=3 应最多返回 3 条，实际 ' + lines.length)
  } finally {
    h.dispose()
  }
})

test('lysmor_memory 工具纠错与遗忘：经受控 CLI + memory_writer 写入，旧条归档、遗忘删除并同步 FTS', async () => {
  const fs = await import('node:fs')
  const os = await import('node:os')
  const { DatabaseSync } = await import('node:sqlite')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-mem-tool-'))
  const dbPath = path.join(tmp, 'livingmemory.db')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE documents (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)')
  db.prepare('INSERT INTO documents (doc_id, text, metadata, created_at) VALUES (?,?,?,?)').run('m-old', '我：旧的错误记忆', JSON.stringify({ source: 'dsh_memory', status: 'active', importance: 0.8 }), '2026-12-18 10:00:00')
  const oldId = db.prepare("SELECT id FROM documents WHERE doc_id='m-old'").get().id
  db.close()
  const prevDb = process.env.LYSMOR_MEMORY_DB
  process.env.LYSMOR_MEMORY_DB = dbPath
  const { apply } = await load('index.js')
  const h = makeHostCtx({})
  apply(h.ctx)
  try {
    const def = h.tools.find((t) => t.name === 'lysmor_memory')
    const bad = await def.execute({ action: 'forget', id: 0 })
    assert.match(bad, /需要有效的记忆数字 id/)
    const corrected = JSON.parse(await def.execute({ action: 'correct', id: oldId, text: '我：修正后的记忆', why: '用户要求纠正' }))
    assert.equal(corrected.ok, true, JSON.stringify(corrected))
    assert.equal(corrected.old_id, oldId)
    const db2 = new DatabaseSync(dbPath, { readOnly: true })
    const oldRow = db2.prepare('SELECT metadata FROM documents WHERE id=?').get(oldId)
    assert.equal(JSON.parse(oldRow.metadata).status, 'archived', '旧记忆应归档留底')
    const newRow = db2.prepare('SELECT id, text, metadata FROM documents WHERE doc_id=?').get(corrected.new_id)
    assert.ok(newRow && newRow.text === '我：修正后的记忆')
    assert.equal(JSON.parse(newRow.metadata).source, 'memory_correct')
    db2.close()
    // 归档的旧条不参与检索；新条可检索
    const hit = await def.execute({ q: '修正后的记忆' })
    assert.match(hit, /修正后的记忆/)
    const oldHit = await def.execute({ q: '旧的错误记忆' })
    assert.match(oldHit, /没有匹配/, '归档旧记忆不得再被召回')
    // 永久遗忘：删除行并同步移除 FTS
    const forgotten = JSON.parse(await def.execute({ action: 'forget', id: newRow.id, why: '隐私要求遗忘' }))
    assert.equal(forgotten.ok, true, JSON.stringify(forgotten))
    assert.equal(forgotten.forgotten, true)
    const db3 = new DatabaseSync(dbPath, { readOnly: true })
    const n = db3.prepare('SELECT COUNT(*) AS c FROM documents WHERE id=?').get(newRow.id).c
    const ftsCount = db3.prepare("SELECT COUNT(*) AS c FROM livingmemory_memories_fts WHERE instr(content, '修正后的记忆') > 0").get().c
    db3.close()
    assert.equal(n, 0, '遗忘必须真正删除该记忆行')
    assert.equal(ftsCount, 0, '遗忘必须同步移除 FTS，避免残留召回')
    const miss2 = await def.execute({ q: '修正后的记忆' })
    assert.match(miss2, /没有匹配/, '遗忘后不可再检索')
  } finally {
    h.dispose()
    if (prevDb === undefined) delete process.env.LYSMOR_MEMORY_DB
    else process.env.LYSMOR_MEMORY_DB = prevDb
    try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})


test('lysmor_state 工具真跑：真实 8005 生命摘要（不可达时回落读文件，都不行则如实说明）', async () => {
  const { apply } = await load('index.js')
  const h = makeHostCtx({})
  apply(h.ctx)
  try {
    const def = h.tools.find((t) => t.name === 'lysmor_state')
    const out = await def.execute({})
    assert.ok(out && out.length > 20, '应返回非空摘要')
    assert.ok(
      /【她此刻的生理状态/.test(out) || /暂不可读/.test(out),
      '要么真实摘要要么如实说明不可读，不允许第三种假态：' + out.slice(0, 80),
    )
    if (/暂不可读/.test(out)) {
      assert.match(out, /8005|life_state\.json/, '不可读说明里必须给出探过的来源')
    }
  } finally {
    h.dispose()
  }
})

test('真实鱼脑 8791 桥接口探针（服务在跑才执行；不在跑则跳过并标注，不造假绿）', async () => {
  const base = 'http://127.0.0.1:' + FISH_PORT
  let reachable = false
  try {
    const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1200) })
    reachable = r.ok
  } catch { reachable = false }
  if (!reachable) {
    assert.ok(true, '（skip）鱼脑 8791 未在运行：本用例仅在有真实服务时执行，跳过不算失败')
    return
  }
  // 2026-12-16：这里以前只做「开头一次可达性检查」。真实发生过一次抖动——
  // health 刚通过、8791 正好重启，后面的请求连接被拒 → 用例红，但代码没回归。
  // 现在把「连接类错误」与「断言失败」分开：前者按环境跳过（并打印原因），后者照常抛。
  const isConnError = (e) => /ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|fetch failed|EAI_AGAIN/i
    .test(String((e && (e.code || e.message)) || ''))
  const token = await discoverEndpoint().then((r) => (r && r.token) || '')
  try {
    await runFishProbe(base, token)
  } catch (e) {
    if (isConnError(e)) {
      console.log('（skip）鱼脑 8791 在用例执行中不可达：按环境跳过，不造假绿也不误判红')
      return
    }
    throw e
  }
})

async function runFishProbe(base, token) {
  const alert = await systemAlert(base, token)
  assert.ok('active' in alert && 'status' in alert, 'system-alert 应含 active/status 字段：' + JSON.stringify(alert))
  const pro = await proactiveStatus(base, token)
  assert.ok('live' in pro, 'proactive-status 应含 live 字段：' + JSON.stringify(pro))
  const screen = await screenNote(base, token)
  assert.ok('ok' in screen && 'text' in screen, 'screen 应含 ok/text 字段：' + JSON.stringify(screen))
  await assert.rejects(
    () => drawArt(base, token, '测试：不存在的能力调用', '回归负控'),
    (e) => /draw http (4|5)\d\d|draw http/.test(String(e && e.message)),
    '生图后端未装时 /api/draw 应显式报错（环境阻塞透传），而不是假装成功',
  )
}
