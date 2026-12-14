'use strict';
// lysmor-companion 桥接逻辑探针：mock 鱼脑验证发现协议/健康三态/NDJSON 流式三段超时/游标/快照渲染。
import http from 'node:http'

const PORT = 18799
const BASE = 'http://127.0.0.1:' + PORT
const R = []
function check(name, cond, detail) {
  R.push([name, !!cond])
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' | ' + JSON.stringify(detail).slice(0, 220) : ''))
}

function json(res, obj) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)) }

const server = http.createServer((req, res) => {
  const u = new URL(req.url, BASE)
  if (u.pathname === '/api/health') return json(res, { ok: true, mode: 'standalone', port: PORT })
  if (u.pathname === '/api/proactive-status') return json(res, { ok: true, live: true, last_tick_at: Date.now() / 1000, last_at: null, threshold_secs: 90, proactive_disabled: false, now: Date.now() / 1000 })
  if (u.pathname === '/api/push') {
    const since = Number(u.searchParams.get('since') || 0)
    const items = []
    for (let s = since + 1; s <= Math.min(since + 2, 5); s++) items.push({ seq: s, ts: Date.now() / 1000, text: '主动消息 ' + s })
    return json(res, { items, last: 5 })
  }
  if (u.pathname === '/api/today-summary') return json(res, { ok: true, date: '2026-12-14', turns: 4, user_messages: 2, assistant_messages: 2, first_user: '早上好', last_assistant: '晴，适合出门' })
  if (u.pathname === '/api/doodles') return json(res, { items: [{ name: 'cat.png' }] })
  if (u.pathname === '/api/send' && req.method === 'POST') {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      let text = ''
      try { text = JSON.parse(body).text || '' } catch {}
      res.writeHead(200, { 'content-type': 'application/x-ndjson' }); res.flushHeaders()
      const send = (s) => res.write(s)
      if (text.includes('__slow_first__')) {
        setTimeout(() => { send(JSON.stringify({ frame: 't', text: '迟到的' }) + '\n'); res.end() }, 3500)
        return
      }
      if (text.includes('__slow_idle__')) {
        // 首帧立即，第二帧延迟 2.5s（探针实例 IDLE_TIMEOUT=1s → 应触发 ndjson_idle_timeout）
        send(JSON.stringify({ frame: 't', text: '第一帧' }) + '\n')
        setTimeout(() => { send(JSON.stringify({ frame: 'done' }) + '\n'); res.end() }, 2500)
        return
      }
      send(JSON.stringify({ frame: 't', text: '我在的，' }) + '\n')
      setTimeout(() => send(JSON.stringify({ frame: 't', text: '她说。' }) + '\n'), 120)
      setTimeout(() => { send(JSON.stringify({ frame: 'done' }) + '\n'); res.end() }, 260)
    })
    return
  }
  res.writeHead(404); res.end()
})

async function loadBridge(extraEnv) {
  const u = new URL('./lib/bridge.js', import.meta.url)
  const mod = await import(u.href + '?v=' + Math.random())
  return mod
}

server.listen(PORT, '127.0.0.1', async () => {
  try {
    // 1) 发现协议：env 指定 mock 端口
    process.env.FISH_STANDALONE_PORT = String(PORT)
    const { discoverEndpoint, healthCheck, pushSince, todaySummary, sendStreaming } = await loadBridge()
    const base = await discoverEndpoint(m => console.log('  [discover] ' + m))
    check('D1 发现协议命中 mock 端口', base === BASE, base)

    // 2) 健康三态
    const h = await healthCheck(base, '')
    check('D2 health 三态灯=green', h.triState === 'green', h)

    // 3) today-summary 数据通道
    const ts = await todaySummary(base, '')
    check('D3 today-summary 透传', ts.ok === true && ts.turns === 4, ts)

    // 4) NDJSON 流式正常帧序
    const iter = await sendStreaming(base, '', { text: '你好' })
    const frames = []
    for await (const f of iter) frames.push(f)
    const kinds = frames.map(f => f.frame).join(',')
    check('D4 流式帧序 t,t,done', kinds === 't,t,done', frames)
    const text = frames.filter(f => f.frame === 't').map(f => f.text).join('')
    check('D5 t 帧文本拼接=我在的，她说。', text === '我在的，她说。', text)

    // 5) 首帧超时（本实例默认 FIRST=30s；mock 延迟 3.5s 不该触发）→ 用 env 覆盖需新模块实例
    process.env.FISH_BRIDGE_FIRST_FRAME_TIMEOUT = '2'
    const b2 = await loadBridge()
    const t0 = Date.now()
    let err1 = null
    try {
      const it2 = await b2.sendStreaming(base, '', { text: '__slow_first__' })
      for await (const f of it2) void f
    } catch (e) { err1 = e }
    const dt1 = Date.now() - t0
    check('D6 首帧超时触发 first_frame_timeout', err1 && String(err1.message).includes('first_frame_timeout'), { msg: err1 && err1.message, ms: dt1 })

    // 6) 帧间空闲超时
    process.env.FISH_BRIDGE_FIRST_FRAME_TIMEOUT = '5'
    process.env.FISH_BRIDGE_IDLE_TIMEOUT = '1'
    const b3 = await loadBridge()
    let err2 = null
    try {
      const it3 = await b3.sendStreaming(base, '', { text: '__slow_idle__' })
      for await (const f of it3) void f
    } catch (e) { err2 = e }
    check('D7 帧间超时触发 ndjson_idle_timeout', err2 && String(err2.message).includes('ndjson_idle_timeout'), err2 && err2.message)

    // 7) push 游标语义
    const p1v = await pushSince(base, '', 0)
    check('D8 push 初始化 last=5', p1v.last === 5 && Array.isArray(p1v.items), p1v)
    const p2v = await pushSince(base, '', 5)
    check('D9 push since=5 无新条目', p2v.items.length === 0, p2v)

    // 8) 发现协议负例：env 指死端口且默认候选被收紧（FISH_BRIDGE_NO_DEFAULT_CANDIDATES=1，与真实例解耦） → 抛错
    process.env.FISH_STANDALONE_PORT = '18790'
    process.env.FISH_BRIDGE_NO_DEFAULT_CANDIDATES = '1'
    const b4 = await loadBridge()
    let err3 = null
    try { await b4.discoverEndpoint() } catch (e) { err3 = e }
    check('D10 发现协议全败抛错', err3 && String(err3.message).includes('endpoint discovery failed'), err3 && err3.message)

    // 9) 快照渲染（S-001）
    const snapMod = await import(new URL('./lib/snapshot.js', import.meta.url).href)
    const snap = snapMod.renderSnapshot(h, ts)
    check('D11 快照含三态灯与今日轮次', snap.includes('绿') && snap.includes('今日对话：4 轮'), snap.slice(0, 120))

    // 10) 凭据回退（无 ctx → env）
    delete process.env.FISH_API_TOKEN
    const credMod = await loadBridge()
    const tk0 = await credMod.resolveToken ? null : null // placeholder
    const cred = await import(new URL('./lib/credentials.js', import.meta.url).href)
    const t1 = await cred.resolveToken({})
    check('D12 无凭据无env → 空 token（回环免口令）', t1 === '', t1)
    process.env.FISH_API_TOKEN = 'tk_env_fallback'
    const t2 = await cred.resolveToken({})
    check('D13 env 回退取到 token', t2 === 'tk_env_fallback', t2)
  } catch (e) {
    console.log('PROBE_ERROR: ' + (e && e.stack || e))
    R.push(['no-crash', false])
  } finally {
    server.close()
  }
  const fails = R.filter(x => !x[1]).map(x => x[0])
  console.log('\n== RESULT: ' + (R.length - fails.length) + '/' + R.length + ' PASS ==' + (fails.length ? ' FAILED: ' + fails.join(',') : ''))
  process.exit(fails.length ? 1 : 0)
})
