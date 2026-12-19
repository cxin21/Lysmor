/** 社交声纹通话接线：真实 apply + 真实本地 fake sidecar HTTP（127.0.0.1 随机端口），不触碰真实 8765 侧车/运行数据。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import http from 'node:http'
import vm from 'node:vm'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { sanitizeAddresseeEvidence } from '../src/turn/addressee.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')
const srcClient = path.join(SRC, 'client.js')
const clientSrc = fs.readFileSync(srcClient, 'utf8').replace(/\r\n/g, '\n')
const indexSrc = fs.readFileSync(srcIndex, 'utf8').replace(/\r\n/g, '\n')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-call-'))
if (!process.env.LYSMOR_COMPANION_DIR) process.env.LYSMOR_COMPANION_DIR = TMP
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ } })
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const CONFIG_PATH = cfgMod.CONFIG_PATH
const realFetch = globalThis.fetch.bind(globalThis)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, ms = 1200) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await fn()) return true
    await sleep(10)
  }
  return false
}

// ── fake sidecar ──────────────────────────────────────────────────────────────
async function startSidecar(handler) {
  const requests = []
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let json = null
      try { json = JSON.parse(raw) } catch { /* not json */ }
      const rec = { method: req.method, url: req.url, headers: req.headers, raw, json }
      requests.push(rec)
      try { handler(req, res, rec, json) } catch {
        try { res.statusCode = 500; res.end('handler-error') } catch { /* ignore */ }
      }
    })
  })
  server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)) })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  const origin = 'http://127.0.0.1:' + port
  return {
    origin, port, requests,
    url: origin + '/verify',
    close: () => new Promise((resolve) => {
      let done = false
      const finish = () => { if (done) return; done = true; resolve() }
      try { if (typeof server.closeAllConnections === 'function') server.closeAllConnections() } catch { /* ignore */ }
      for (const s of sockets) { try { s.destroy() } catch { /* ignore */ } }
      try { server.close(finish) } catch { finish() }
      setTimeout(finish, 300)
    }),
  }
}

function sendJson(res, status, obj) {
  const data = JSON.stringify(obj)
  try {
    res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) })
    res.end(data)
  } catch { /* ignore */ }
}

function wavB64(samples = 160) {
  const dataLen = samples * 2
  const buf = Buffer.alloc(44 + dataLen)
  buf.write('RIFF', 0, 'latin1')
  buf.writeUInt32LE(36 + dataLen, 4)
  buf.write('WAVE', 8, 'latin1')
  buf.write('fmt ', 12, 'latin1')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'latin1')
  buf.writeUInt32LE(dataLen, 40)
  return buf.toString('base64')
}
const VALID_WAV_B64 = wavB64(160)

function deepMergeInto(target, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return target
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) deepMergeInto(target[k], v)
    else target[k] = v
  }
  return target
}

async function withConfig(patch, fn) {
  const resolved = path.resolve(CONFIG_PATH)
  assert.ok(resolved.toLowerCase().startsWith(path.resolve(os.tmpdir()).toLowerCase() + path.sep), 'config 只能写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const full = JSON.parse(JSON.stringify(cfgMod.DEFAULTS))
    full.model = Object.assign({}, full.model, { provider: '', model: '' })
    full.bridge = Object.assign({}, full.bridge, { port: 18792, fishRuntimeDir: path.join(TMP, 'fish_runtime') })
    deepMergeInto(full, patch || {})
    fs.writeFileSync(resolved, JSON.stringify(full, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* ignore */ }
  }
}

function makeCallServices() {
  const workspaces = []
  const sessions = []
  const events = { prompts: [], cancels: [] }
  let seq = 0
  const reg = {
    list() { return workspaces },
    get(id) { return workspaces.find((w) => w.id === id) || null },
    async create(dir, title) {
      let ws = workspaces.find((w) => w.path === dir)
      if (!ws) {
        ws = {
          id: 'ws-' + (++seq), path: dir, title: title || path.basename(dir), sessionIds: [],
          async setTitle(t) { this.title = t },
          getSessionHeaders() { return [] },
        }
        workspaces.push(ws)
      }
      return ws
    },
  }
  const sc = {
    async create(req) {
      const sid = 'ctl-' + (++seq) + '-' + Math.random().toString(36).slice(2, 8)
      sessions.push({ sessionId: sid, title: '', updatedAt: Date.now(), running: false, blank: true, agentAvailable: true })
      const ws = workspaces.find((w) => w.id === req.workspaceId)
      if (ws) ws.sessionIds.push(sid)
      return { sessionId: sid, agentPreset: 'default' }
    },
    async list() { return { items: sessions.map((s) => ({ ...s })) } },
    async rename(req) { const r = sessions.find((s) => s.sessionId === req.sessionId); if (r) r.title = req.title; return { title: req.title, seq: 1 } },
    async prompt(req, signal) {
      if (!signal || typeof signal.throwIfAborted !== 'function') throw new Error('prompt requires AbortSignal')
      events.prompts.push(req)
      return { accepted: true }
    },
  }
  return { services: { workspaceRegistry: reg, sessionController: sc }, events }
}

let loadSeq = 0
async function loadPlugin(opts = {}) {
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const prevTtl = process.env.LYSMOR_CALL_TTL_MS
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-call-state-'))
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(opts.store || { 's-social': { bound: true, rational: false } }), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  if (opts.ttlMs != null) process.env.LYSMOR_CALL_TTL_MS = String(opts.ttlMs)
  else delete process.env.LYSMOR_CALL_TTL_MS
  const oldFetch = globalThis.fetch
  const allowOrigin = opts.allowOrigin || ''
  const logs = []
  globalThis.fetch = (url, init) => {
    const u = String(url)
    if (allowOrigin && u.startsWith(allowOrigin)) return realFetch(url, init)
    if (typeof opts.fetch === 'function') return opts.fetch(url, init, realFetch)
    return Promise.reject(new Error('blocked fetch in test: ' + u))
  }
  const h = makeFakeCtx({ services: opts.services || {} })
  h.ctx.console.warn = (...a) => logs.push(a.map(String).join(' '))
  h.ctx.console.info = (...a) => logs.push(a.map(String).join(' '))
  let mod = null
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    if (prevTtl === undefined) delete process.env.LYSMOR_CALL_TTL_MS
    else process.env.LYSMOR_CALL_TTL_MS = prevTtl
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  try {
    mod = await import(pathToFileURL(srcIndex).href + '?socialcall=' + (++loadSeq) + '-' + encodeURIComponent(dir))
    await mod.apply(h.ctx)
  } catch (e) { cleanup(); throw e }
  return { h, dir, mod, cleanup, logs, seam: h.ctx.__lysmorTest }
}

const sidecarCfg = (sidecar, extra = {}) => ({
  addressee: {
    speaker: Object.assign({ enabled: true, provider: 'http', serviceUrl: sidecar.url, serviceToken: 'tok-sidecar-test', serviceTimeoutMs: 800, diarizeTimeoutMs: 1200 }, extra),
  },
})

async function startVoiceCall(env, body) {
  const r = await env.h.call('/__lysmor-companion/call/start', { method: 'POST', body: body || { mode: 'voice' } })
  assert.equal(r.status, 200, r.body)
  assert.equal(r.json && r.json.ok, true, r.body)
  assert.equal(r.json.active, true, r.body)
  return r.json
}

test('生命周期：call/start → 侧车 /call/open 去重；call/end → /call/end 幂等一次', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true, effective_enabled: true })
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false, code: 'E_NOT_FOUND' })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        assert.ok(typeof started.callId === 'string' && started.callId.length > 4)
        assert.ok(typeof started.controlSid === 'string' && started.controlSid.length > 0)
        const opens = () => sidecar.requests.filter((r) => r.url === '/call/open')
        assert.ok(await waitFor(() => opens().length === 1), 'call/start 后应触发侧车 /call/open')
        assert.deepEqual(opens()[0].json, { call_id: started.callId, session_id: started.controlSid })
        assert.equal(opens()[0].method, 'POST')
        assert.equal(opens()[0].headers.authorization, 'Bearer tok-sidecar-test')
        // 心跳触发按需 open 检查不重复；同一 callId 只发一次。
        const hb = await env.h.call('/__lysmor-companion/call/heartbeat', { method: 'POST', body: { callId: started.callId, callToken: started.callToken } })
        assert.equal(hb.status, 200, hb.body)
        await sleep(50)
        assert.equal(opens().length, 1, '同一 callId 的 /call/open 必须去重')
        const end = await env.h.call('/__lysmor-companion/call/end', { method: 'POST', body: { callId: started.callId, callToken: started.callToken } })
        assert.equal(end.status, 200, end.body)
        assert.equal(end.json.active, false, end.body)
        const ends = () => sidecar.requests.filter((r) => r.url === '/call/end')
        assert.ok(await waitFor(() => ends().length === 1), '挂断后应触发侧车 /call/end')
        assert.deepEqual(ends()[0].json, { call_id: started.callId })
        assert.equal(ends()[0].headers.authorization, 'Bearer tok-sidecar-test')
        const again = await env.h.call('/__lysmor-companion/call/end', { method: 'POST', body: { callId: started.callId, callToken: started.callToken } })
        assert.equal(again.status, 200, again.body)
        await sleep(60)
        assert.equal(ends().length, 1, '重复 /call/end 不得重复通知侧车')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('生命周期：TTL 过期经 finishActive→onCallEnded 与 callHub.dispose 均通知侧车 /call/end', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin, ttlMs: 80 })
      try {
        const a = await startVoiceCall(env)
        const opens = () => sidecar.requests.filter((r) => r.url === '/call/open')
        assert.ok(await waitFor(() => opens().some((r) => r.json.call_id === a.callId)))
        await sleep(130)
        const st = await env.h.call('/__lysmor-companion/call/state', { method: 'GET' })
        assert.equal(st.status, 200, st.body)
        assert.equal(st.json.active, false, 'TTL 过期后 active 应为 false')
        const ends = () => sidecar.requests.filter((r) => r.url === '/call/end')
        assert.ok(await waitFor(() => ends().some((r) => r.json.call_id === a.callId)), 'TTL 过期应经 onCallEnded 通知侧车 /call/end')
        // 第二条通话：dispose 也走 onCallEnded
        const b = await startVoiceCall(env)
        assert.ok(await waitFor(() => opens().some((r) => r.json.call_id === b.callId)))
        const hub = env.seam && env.seam.callHub
        assert.ok(hub && typeof hub.dispose === 'function', '测试 seam 应暴露 callHub')
        await hub.dispose()
        assert.ok(await waitFor(() => ends().some((r) => r.json.call_id === b.callId)), 'dispose 应通知侧车 /call/end')
        assert.equal(ends().filter((r) => r.json.call_id === a.callId).length, 1)
        assert.equal(ends().filter((r) => r.json.call_id === b.callId).length, 1)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('diarize 代理：透传 callId/call_id→call_id、Bearer token；响应透传 voiceToken 且不泄漏其他字段；30 段不超限', async () => {
  const segments = []
  for (let i = 0; i < 30; i += 1) {
    const seg = {
      startMs: i * 200, endMs: i * 200 + 180,
      kind: i === 29 ? 'noise' : 'speech',
      owner: i % 3 === 0, ownerScore: i % 3 === 0 ? 0.88 : 0.12,
      profileMatched: i % 3 === 0, score: 0.8,
      speakerKey: 'person:legacy:阿澈', speakerLabel: i === 29 ? '环境音/噪音' : '阿澈', personId: 'owner',
      embedding: [0.1, 0.2, 0.3], vector: [9, 9, 9],
    }
    if (i < 29) seg.voiceToken = 'vtok_seg_' + i + '_' + 'a'.repeat(24)
    segments.push(seg)
  }
  const sidecar = await startSidecar((req, res, rec) => {
    if (rec.url === '/diarize') return sendJson(res, 200, { ok: true, durationMs: 6000, speechMs: 5000, noiseMs: 1000, segments })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar, { serviceToken: 'tok-diarize' }), async () => {
      const sid = 's-diarize'
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, allowOrigin: sidecar.origin })
      try {
        const r1 = await env.h.call('/__lysmor-companion/voice/speaker/diarize', { method: 'POST', body: { session: sid, audio: VALID_WAV_B64, callId: '  call-diarize-1  ' } })
        assert.equal(r1.status, 200, r1.body)
        assert.equal(r1.json.ok, true, r1.body)
        assert.equal(r1.json.segments.length, 30)
        assert.equal(r1.json.segments[0].voiceToken, 'vtok_seg_0_' + 'a'.repeat(24))
        assert.equal('voiceToken' in r1.json.segments[29], false, '无声纹 token 的片段不应凭空出现 voiceToken 字段')
        assert.equal(r1.body.includes('embedding'), false)
        assert.equal(r1.body.includes('vector'), false)
        assert.equal(sidecar.requests.length, 1)
        const rec1 = sidecar.requests[0]
        assert.equal(rec1.url, '/diarize')
        assert.equal(rec1.headers.authorization, 'Bearer tok-diarize')
        assert.equal(rec1.json.call_id, 'call-diarize-1')
        assert.equal(rec1.json.audio, VALID_WAV_B64)
        assert.equal(rec1.json.sampleRate, 16000)
        // call_id 蛇形别名 + 空白清理
        const r2 = await env.h.call('/__lysmor-companion/voice/speaker/diarize', { method: 'POST', body: { session: sid, audio: VALID_WAV_B64, call_id: '  call-diarize-2  ' } })
        assert.equal(r2.status, 200, r2.body)
        assert.equal(r2.json.ok, true)
        assert.equal(sidecar.requests[1].json.call_id, 'call-diarize-2')
        // 超过 120 字符的 callId 不接受也不转发
        const r3 = await env.h.call('/__lysmor-companion/voice/speaker/diarize', { method: 'POST', body: { session: sid, audio: VALID_WAV_B64, callId: 'x'.repeat(121) } })
        assert.equal(r3.status, 200, r3.body)
        assert.equal(r3.json.ok, true)
        assert.equal('call_id' in sidecar.requests[2].json, false)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支：转发 token+text+utteranceId 给侧车；social 摘要进入 accepted 响应且不改原投递语义', async () => {
  const utteranceResponse = {
    ok: true, accepted: true, utterance_id: 'u-social-1',
    label: {
      cluster: 'v1', kind: 'owner', decision: 'confirmed', text: '阿澈', label: '阿澈',
      certainty: 0.93, person_id: 'owner', template_id: 'tpl-owner-1', reason: 'match_confirmed',
      embedding: [0.1, 0.2], vector: [3, 4],
    },
    embedding: [0.5], vector: [0.6], text: '阿澈',
  }
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') return sendJson(res, 200, utteranceResponse)
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const r = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: {
            session: started.controlSid, callToken: started.callToken,
            text: '小满，帮我查一下今天的日程', utteranceId: 'u-social-1',
            addressee: {
              inCall: true, wakeWord: false, ownerScore: 0.91, duringPlayback: false, speechMs: 1200,
              speakerKey: 'person:legacy:阿澈', speakerLabel: '旧标签', personId: 'owner',
              profileMatched: true, owner: true, diarized: true, segmentStartMs: 0, segmentEndMs: 1200,
              voiceToken: 'vtok_owner_1',
            },
          },
        })
        assert.equal(r.status, 200, r.body)
        assert.equal(r.json.ok, true, r.body)
        assert.notEqual(r.json.ignored, true, r.body)
        assert.equal(r.json.route.route, 'work', r.body)
        assert.equal(r.json.admission.result, 'accepted', r.body)
        assert.equal(call.events.prompts.length, 1, '原控制会话投递必须仍发生')
        assert.equal(call.events.prompts[0].sessionId, started.controlSid)
        assert.deepEqual(r.json.social, {
          kind: 'owner', text: '阿澈', person_id: 'owner', template_id: 'tpl-owner-1',
          certainty: 0.93, decision: 'confirmed', reason: 'match_confirmed',
        })
        const utt = sidecar.requests.filter((x) => x.url === '/call/utterance')
        assert.equal(utt.length, 1)
        assert.equal(utt[0].headers.authorization, 'Bearer tok-sidecar-test')
        assert.deepEqual(utt[0].json, {
          call_id: started.callId, token: 'vtok_owner_1', text: '小满，帮我查一下今天的日程', utterance_id: 'u-social-1',
        })
        assert.equal(r.body.includes('embedding'), false, '响应不得包含向量字段')
        assert.equal(r.body.includes('vector'), false)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支：旁人/未知即使侧车返回 acquaintance 也仍被原门忽略；social 附带但不放行', async () => {
  let uttN = 0
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') {
      uttN += 1
      if (json.token === 'vtok_unknown_1') {
        return sendJson(res, 200, {
          ok: true, accepted: true, qualified: true, utterance_id: json.utterance_id,
          kind: 'unknown', text: '另一位声音', person_id: null, template_id: null,
          label: {
            cluster: 'v3', kind: 'unknown', decision: 'unknown', text: '另一位声音', label: '另一位声音',
            certainty: 'none', person_id: null, template_id: null, reason: 'uncalibrated_with_candidates', neutral: true,
          },
        })
      }
      return sendJson(res, 200, {
        ok: true, accepted: true, utterance_id: json.utterance_id,
        kind: 'acquaintance', text: '新声音', person_id: 'p-new-' + uttN, template_id: 'tpl-new-' + uttN,
        label: {
          cluster: 'v2', kind: 'acquaintance', decision: 'provisional', text: '新声音', label: '新声音',
          certainty: 0.42, person_id: 'p-new-' + uttN, template_id: 'tpl-new-' + uttN, reason: 'new_voice',
        },
      })
    }
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const base = { session: started.controlSid, callToken: started.callToken }
        const other = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: Object.assign({}, base, {
            text: '今天天气不错', utteranceId: 'u-other-1',
            addressee: {
              // E10：客户端伪造 owner/ownerScore/profileMatched/diarized 也不能放行；服务端只凭 voiceToken 向侧车核验。
              inCall: true, wakeWord: false, ownerScore: 0.99, duringPlayback: false, speechMs: 800,
              speakerKey: 'person:legacy:小林', speakerLabel: '小林', personId: 'p-lin',
              profileMatched: true, owner: true, diarized: true, segmentStartMs: 0, segmentEndMs: 800,
              voiceToken: 'vtok_other_1',
            },
          }),
        })
        assert.equal(other.status, 200, other.body)
        assert.equal(other.json.ok, true, other.body)
        assert.equal(other.json.ignored, true, '旁人不得因 social label 被放行')
        assert.equal(other.json.route.route, 'none', other.body)
        assert.equal(other.json.route.reason, 'other-speaker', other.body)
        assert.equal(other.json.route.speakerLabel, '新声音', '仅展示标签更新为 social label')
        assert.equal(other.json.social.kind, 'acquaintance')
        assert.equal(other.json.social.text, '新声音')
        assert.equal(other.json.social.person_id, 'p-new-1')
        assert.equal(other.json.social.template_id, 'tpl-new-1')
        assert.equal(other.json.social.certainty, 0.42)
        assert.equal(other.json.social.decision, 'provisional')
        assert.equal(other.json.social.reason, 'new_voice')
        assert.equal(call.events.prompts.length, 0, '被忽略的旁人不得投递控制会话')
        const unknown = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: Object.assign({}, base, {
            text: '喂喂听得到吗', utteranceId: 'u-unknown-1',
            addressee: {
              inCall: true, wakeWord: false, ownerScore: null, duringPlayback: false, speechMs: 600,
              speakerLabel: '未知说话人', profileMatched: false, diarized: true, segmentStartMs: 0, segmentEndMs: 600,
              voiceToken: 'vtok_unknown_1',
            },
          }),
        })
        assert.equal(unknown.status, 200, unknown.body)
        assert.equal(unknown.json.ignored, true, '未知说话人不得因 social label 被放行')
        assert.equal(unknown.json.route.reason, 'voiceprint-unknown', unknown.body)
        assert.equal(unknown.json.social.kind, 'unknown')
        assert.equal(unknown.json.social.text, '另一位声音')
        assert.equal(unknown.json.social.reason, 'uncalibrated_with_candidates')
        assert.equal(call.events.prompts.length, 0)
        const utt = sidecar.requests.filter((x) => x.url === '/call/utterance')
        assert.equal(utt.length, 2, '旁人/未知的 token+text 也必须交给侧车沉淀')
        assert.deepEqual(utt[0].json, { call_id: started.callId, token: 'vtok_other_1', text: '今天天气不错', utterance_id: 'u-other-1' })
        assert.deepEqual(utt[1].json, { call_id: started.callId, token: 'vtok_unknown_1', text: '喂喂听得到吗', utterance_id: 'u-unknown-1' })
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支：侧车 500 或无 voiceToken 不影响成交通路；无 social 字段；日志不泄漏 token/文本', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') return sendJson(res, 500, { ok: false, code: 'E_BOOM' })
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar, { serviceToken: 'tok-sidecar-secret' }), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const base = { session: started.controlSid, callToken: started.callToken }
        const ownerAd = {
          inCall: true, wakeWord: false, ownerScore: 0.91, duringPlayback: false, speechMs: 1000,
          speakerKey: 'person:legacy:阿澈', speakerLabel: '阿澈', personId: 'owner',
          profileMatched: true, owner: true, diarized: true, segmentStartMs: 0, segmentEndMs: 1000,
          voiceToken: 'vtok_fail_1',
        }
        const r1 = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: Object.assign({}, base, { text: '小满，帮我记一下明天的会', utteranceId: 'u-fail-1', addressee: ownerAd }) })
        assert.equal(r1.status, 200, r1.body)
        assert.equal(r1.json.ok, true, r1.body)
        assert.equal(r1.json.route.route, 'work', r1.body)
        assert.equal(r1.json.admission.result, 'accepted', r1.body)
        assert.equal('social' in r1.json, false, '侧车失败不得附加 social 字段')
        assert.equal(call.events.prompts.length, 1, '侧车失败不得阻断原投递')
        assert.equal(sidecar.requests.filter((x) => x.url === '/call/utterance').length, 1)
        const logText = env.logs.join('\n')
        assert.ok(logText.includes('侧车 /call/utterance 调用失败'), '失败只 safeLog warn')
        assert.equal(logText.includes('vtok_fail_1'), false, '日志不得包含 voiceToken')
        assert.equal(logText.includes('tok-sidecar-secret'), false, '日志不得包含 bearer token')
        assert.equal(logText.includes('帮我记一下明天的会'), false, '日志不得包含原文本')
        // 无 voiceToken：跳过侧车，不新增 /call/utterance，不影响投递
        const noTokAd = Object.assign({}, ownerAd); delete noTokAd.voiceToken
        const r2 = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: Object.assign({}, base, { text: '小满，再记一下后天的会', utteranceId: 'u-fail-2', addressee: noTokAd }) })
        assert.equal(r2.status, 200, r2.body)
        assert.equal(r2.json.ok, true, r2.body)
        assert.equal(r2.json.route.route, 'work', r2.body)
        assert.equal('social' in r2.json, false)
        assert.equal(call.events.prompts.length, 2)
        assert.equal(sidecar.requests.filter((x) => x.url === '/call/utterance').length, 1, '无 voiceToken 必须跳过侧车')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支：侧车超时（2.5s 预算）后仍按原门成交通路', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') return undefined // 故意不响应，触发 2.5s 超时
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const t0 = Date.now()
        const r = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: {
            session: started.controlSid, callToken: started.callToken,
            text: '小满，帮我看看日程', utteranceId: 'u-timeout-1',
            addressee: {
              inCall: true, wakeWord: false, ownerScore: 0.91, duringPlayback: false, speechMs: 900,
              speakerKey: 'person:legacy:阿澈', speakerLabel: '阿澈', personId: 'owner',
              profileMatched: true, owner: true, diarized: true, segmentStartMs: 0, segmentEndMs: 900,
              voiceToken: 'vtok_timeout_1',
            },
          },
        })
        const elapsed = Date.now() - t0
        assert.equal(r.status, 200, r.body)
        assert.equal(r.json.ok, true, r.body)
        assert.equal(r.json.route.route, 'work', r.body)
        assert.equal(r.json.admission.result, 'accepted', r.body)
        assert.equal('social' in r.json, false)
        assert.equal(call.events.prompts.length, 1)
        assert.ok(elapsed >= 2000, '应等待侧车 utterance 超时预算（约 2.5s）：' + elapsed)
        assert.ok(elapsed < 5000, '超时后不得长时间阻塞 /voice/say：' + elapsed)
        assert.equal(sidecar.requests.filter((x) => x.url === '/call/utterance').length, 1)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支 E10：服务端按侧车核验结果 + 服务端 owner 快照判定，客户端伪造 owner/score 无效', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') {
      if (json.token === 'vtok_matched_owner') {
        return sendJson(res, 200, {
          ok: true, accepted: true, qualified: true, utterance_id: json.utterance_id,
          kind: 'matched', text: '阿澈', person_id: 'p_owner', template_id: 'tpl-owner',
          label: { cluster: 'v1', kind: 'matched', decision: 'matched', text: '阿澈', label: '阿澈', certainty: 'confirmed', person_id: 'p_owner', template_id: 'tpl-owner', reason: 'confirmed_match' },
          deferred: { match: { decision: 'confirmed', person_id: 'p_owner', template_id: 'tpl-owner' } },
        })
      }
      return sendJson(res, 200, {
        ok: true, accepted: true, qualified: true, utterance_id: json.utterance_id,
        kind: 'matched', text: '客人', person_id: 'p_guest', template_id: 'tpl-guest',
        label: { cluster: 'v2', kind: 'matched', decision: 'matched', text: '客人', label: '客人', certainty: 'confirmed', person_id: 'p_guest', template_id: 'tpl-guest', reason: 'confirmed_match' },
        deferred: { match: { decision: 'confirmed', person_id: 'p_guest', template_id: 'tpl-guest' } },
      })
    }
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  const snapDir = path.join(TMP, 'fish_runtime', 'state', 'social')
  fs.mkdirSync(snapDir, { recursive: true })
  fs.writeFileSync(path.join(snapDir, 'snapshot.json'), JSON.stringify({
    schema_version: 1, owner_id: 'p_owner', self: { id: 'self' },
    persons: { p_owner: { id: 'p_owner', is_owner: true, status: 'active', display_name: '阿澈' }, p_guest: { id: 'p_guest', status: 'active', display_name: '客人' } },
    resolved: {}, relations: {}, addresses: {}, proposals: [],
  }), 'utf8')
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const base = { session: started.controlSid, callToken: started.callToken }
        // 客户端自称旁人/低分，但侧车确认匹配且 person_id == 服务端 owner_id → 放行
        const owner = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: Object.assign({}, base, {
            text: '帮我查一下日程', utteranceId: 'u-e10-owner',
            addressee: { inCall: true, ownerScore: 0.01, owner: false, profileMatched: false, diarized: false, voiceToken: 'vtok_matched_owner' },
          }),
        })
        assert.equal(owner.status, 200, owner.body)
        assert.notEqual(owner.json.ignored, true, owner.body)
        assert.equal(owner.json.route.route, 'work', owner.body)
        assert.equal(owner.json.social.person_id, 'p_owner')
        assert.equal(call.events.prompts.length, 1)
        // 客户端伪造 owner:true/0.99，但侧车确认的是旁人 p_guest → 拒绝
        const guest = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: Object.assign({}, base, {
            text: '今天天气不错', utteranceId: 'u-e10-guest',
            addressee: { inCall: true, ownerScore: 0.99, owner: true, profileMatched: true, diarized: true, speakerLabel: '阿澈', voiceToken: 'vtok_matched_guest' },
          }),
        })
        assert.equal(guest.status, 200, guest.body)
        assert.equal(guest.json.ignored, true, '侧车确认旁人时即使客户端自证 owner 也必须拒绝：' + guest.body)
        assert.equal(guest.json.route.reason, 'other-speaker')
        assert.equal(guest.json.route.speakerLabel, '客人', '展示标签来自侧车而非客户端自证')
        assert.equal(call.events.prompts.length, 1, '被拒的旁人不得投递')
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支 E10：侧车不可用/无 token 时只走降级策略，failCloseOnUnavailable=true 拒绝伪造 owner 的请求', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') return sendJson(res, 500, { ok: false, code: 'E_BOOM' })
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar, { failCloseOnUnavailable: true }), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const base = { session: started.controlSid, callToken: started.callToken }
        const forged = { inCall: true, ownerScore: 0.99, owner: true, profileMatched: true, diarized: true, wakeWord: false }
        const r1 = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: Object.assign({}, base, { text: '帮我查日程', utteranceId: 'u-e10-fc1', addressee: Object.assign({ voiceToken: 'vtok_fc_1' }, forged) }) })
        assert.equal(r1.status, 200, r1.body)
        assert.equal(r1.json.ignored, true, r1.body)
        assert.equal(r1.json.route.reason, 'voiceprint-unavailable', '侧车不可用且 failClose 时必须拒绝，不能信客户端 owner 自证')
        const r2 = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: Object.assign({}, base, { text: '帮我查日程', utteranceId: 'u-e10-fc2', addressee: forged }) })
        assert.equal(r2.json.ignored, true, r2.body)
        assert.equal(r2.json.route.reason, 'voiceprint-unavailable', '无 voiceToken 无证据也必须 fail-close')
        assert.equal(call.events.prompts.length, 0)
        // 文本明确称呼她（服务端 vocativeHit）仍可放行
        const r3 = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: Object.assign({}, base, { text: '小满，帮我查日程', utteranceId: 'u-e10-fc3', addressee: forged }) })
        assert.notEqual(r3.json.ignored, true, r3.body)
        assert.equal(call.events.prompts.length, 1)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

test('/voice/say 控制分支 E10：侧车明确拒绝一次性凭据（E_UNKNOWN_TOKEN）视为未确认，不按侧车不可用放行', async () => {
  const sidecar = await startSidecar((req, res, rec, json) => {
    if (rec.url === '/call/open') return sendJson(res, 200, { ok: true, call_id: json.call_id, enabled: true })
    if (rec.url === '/call/utterance') return sendJson(res, 200, { ok: false, code: 'E_UNKNOWN_TOKEN', error: 'unknown or expired voice token' })
    if (rec.url === '/call/end') return sendJson(res, 200, { ok: true, ended: true })
    return sendJson(res, 404, { ok: false })
  })
  try {
    await withConfig(sidecarCfg(sidecar), async () => {
      const call = makeCallServices()
      const env = await loadPlugin({ services: call.services, allowOrigin: sidecar.origin })
      try {
        const started = await startVoiceCall(env)
        const r = await env.h.call('/__lysmor-companion/voice/say', {
          method: 'POST',
          body: { session: started.controlSid, callToken: started.callToken, text: '今天天气不错', utteranceId: 'u-e10-tok', addressee: { inCall: true, ownerScore: 0.99, owner: true, profileMatched: true, diarized: true, voiceToken: 'vtok_forged' } },
        })
        assert.equal(r.status, 200, r.body)
        assert.equal(r.json.ignored, true, r.body)
        assert.equal(r.json.route.reason, 'voiceprint-unknown')
        assert.equal('social' in r.json, false)
        assert.equal(call.events.prompts.length, 0)
      } finally { env.cleanup() }
    })
  } finally { await sidecar.close() }
})

// ── 客户端 VM：evidence voiceToken / diarize callId / 无 embedding 字段 ──────────
function sliceBetween(src, start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, 'client.js 缺少标记区段：' + start)
  return src.slice(i + start.length, j)
}
const pure = sliceBetween(clientSrc, '// ==== M5 inline pure logic start ====', '// ==== M5 inline pure logic end ====')
const helpersStart = clientSrc.indexOf('function normalizeAddresseeEvidence(raw, base) {')
const helpersEnd = clientSrc.indexOf('function createWorkletVadEngine(opts) {', helpersStart)
assert.ok(helpersStart >= 0 && helpersEnd > helpersStart)
const evidenceHelpers = clientSrc.slice(helpersStart, helpersEnd)

function makeClientSandbox(overrides = {}) {
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, Uint16Array, Int32Array, Uint32Array, DataView, ArrayBuffer,
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, isFinite, NaN, Infinity, TypeError, RangeError,
    btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: overrides.fetch || (() => Promise.reject(new Error('no fetch'))),
    AbortController, URL, window: overrides.window || {},
  }
  if (overrides.CALL !== undefined) sandbox.CALL = overrides.CALL
  if (overrides.HER_UI !== undefined) sandbox.HER_UI = overrides.HER_UI
  if (overrides.location !== undefined) sandbox.location = overrides.location
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + evidenceHelpers + '\n;globalThis.__probeDiarizeViaHttp = probeDiarizeViaHttp;globalThis.__normalizeAddresseeEvidence = normalizeAddresseeEvidence;', sandbox)
  return sandbox
}

test('客户端 probeDiarizeViaHttp 请求体带 callId（CALL/HER_UI/显式参数，空则不传）并透传 voiceToken', async () => {
  const samples = new Float32Array(1600)
  for (let i = 0; i < samples.length; i += 1) samples[i] = Math.sin(i / 10) * 0.2
  const makeFetch = (calls, dir = 0) => (url, init) => {
    calls.push({ url, init })
    if (dir !== 0) return new Promise(() => {}) // 仅用于超时场景以外不使用
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        ok: true, durationMs: 1000, speechMs: 800, noiseMs: 200,
        embedding: [0.1, 0.2], vector: [3, 4],
        segments: [{
          startMs: 0, endMs: 500, kind: 'speech', owner: true, ownerScore: 0.9, score: 0.9,
          profileMatched: true, speakerKey: 'person:legacy:阿澈', speakerLabel: '阿澈', personId: 'owner',
          voiceToken: 'vtok_from_sidecar', embedding: [0.7], vector: [0.8],
        }],
      }),
    })
  }
  const url = '/__lysmor-companion/voice/speaker/diarize'
  const calls = []
  const s1 = makeClientSandbox({ fetch: makeFetch(calls), CALL: { callId: 'call-from-CALL' }, HER_UI: { callId: 'call-from-UI' } })
  const r1 = await s1.__probeDiarizeViaHttp(url, samples, 's-ctl', 500)
  assert.equal(calls.length, 1)
  const body1 = JSON.parse(calls[0].init.body)
  assert.equal(body1.callId, 'call-from-CALL', '优先取当前通话 CALL.callId')
  assert.equal(body1.session, 's-ctl')
  assert.ok(body1.audio && body1.audio.length > 0)
  assert.equal(r1.segments[0].voiceToken, 'vtok_from_sidecar', '客户端解析必须保留 voiceToken')
  assert.equal('embedding' in r1.segments[0], false, '客户端不得保存/透传 embedding')
  assert.equal('vector' in r1.segments[0], false)
  // CALL 为空时回退 HER_UI.callId
  const calls2 = []
  const s2 = makeClientSandbox({ fetch: makeFetch(calls2), CALL: { callId: '' }, HER_UI: { callId: 'call-from-UI' } })
  await s2.__probeDiarizeViaHttp(url, samples, 's-ctl', 500)
  assert.equal(JSON.parse(calls2[0].init.body).callId, 'call-from-UI')
  // 二者皆空：请求体不带 callId 键
  const calls3 = []
  const s3 = makeClientSandbox({ fetch: makeFetch(calls3), CALL: { callId: '' }, HER_UI: { callId: '' } })
  await s3.__probeDiarizeViaHttp(url, samples, 's-ctl', 500)
  const body3 = JSON.parse(calls3[0].init.body)
  assert.equal('callId' in body3, false, '空 callId 不得出现在请求体')
  assert.deepEqual(Object.keys(body3).sort(), ['audio', 'session'])
  // 显式第五参数可覆盖
  const calls4 = []
  const s4 = makeClientSandbox({ fetch: makeFetch(calls4), CALL: { callId: 'call-from-CALL' }, HER_UI: { callId: 'call-from-UI' } })
  await s4.__probeDiarizeViaHttp(url, samples, 's-ctl', 500, 'call-explicit-9')
  assert.equal(JSON.parse(calls4[0].init.body).callId, 'call-explicit-9')
  // 失败/超时仍返回 null，不 throw
  const s5 = makeClientSandbox({ fetch: () => Promise.resolve({ ok: false, status: 500, json: () => Promise.resolve({}) }) })
  assert.equal(await s5.__probeDiarizeViaHttp(url, samples, 's-ctl', 200), null)
})

test('客户端 evidenceFor / normalize / 服务端 sanitize 放行并截断 voiceToken；deliverText 把 ev 与会话 token 放入 sayBody', async () => {
  const efStart = clientSrc.indexOf('function evidenceFor(seg) {')
  const efEnd = clientSrc.indexOf('function fallbackSingle() {', efStart)
  assert.ok(efStart >= 0 && efEnd > efStart)
  const efSrc = clientSrc.slice(efStart, efEnd)
  const sandbox = {
    console, Buffer, Float32Array, Int16Array, Uint8Array, btoa: (s) => Buffer.from(String(s), 'binary').toString('base64'),
    Math, Number, String, Array, Object, JSON, RegExp, Promise, Date, isFinite, NaN, Infinity, TypeError, RangeError,
    setTimeout, clearTimeout, fetch: () => Promise.reject(new Error('no fetch')), AbortController, URL, window: {},
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(pure + '\n' + evidenceHelpers + '\nvar addresseeBase = { inCall: true, duringPlayback: false, speechMs: 0 };\n' + efSrc + '\n;globalThis.__evidenceFor = evidenceFor;globalThis.__normalizeAddresseeEvidence = normalizeAddresseeEvidence;', sandbox)
  const ev = sandbox.__evidenceFor({
    startMs: 10, endMs: 510, ownerScore: 0.9, speakerKey: 'person:legacy:阿澈', speakerLabel: '阿澈', personId: 'owner',
    profileMatched: true, owner: true, voiceToken: 'vtok_evidence_1',
  })
  assert.equal(ev.voiceToken, 'vtok_evidence_1')
  // E10：客户端证据引用只带 voiceToken + 片段上下文，不再自证 owner/score/profileMatched/speakerLabel
  assert.equal('diarized' in ev, false)
  assert.equal('owner' in ev, false)
  assert.equal('ownerScore' in ev, false)
  assert.equal('profileMatched' in ev, false)
  assert.equal('speakerLabel' in ev, false)
  assert.equal('wakeWord' in ev, false)
  assert.equal(ev.inCall, true); assert.equal(ev.segmentStartMs, 10); assert.equal(ev.segmentEndMs, 510)
  const long = sandbox.__normalizeAddresseeEvidence({ voiceToken: 't'.repeat(200), ownerScore: 0.8 }, { inCall: true })
  assert.equal(long.voiceToken.length, 120, '客户端截断到 120 字符')
  assert.equal(sandbox.__normalizeAddresseeEvidence({ voiceToken: 123 }, {}).voiceToken, undefined)
  const srv = sanitizeAddresseeEvidence({ ownerScore: 0.9, inCall: true, profileMatched: true, owner: true, diarized: true, voiceToken: 's'.repeat(200) })
  assert.equal(srv.voiceToken.length, 120, '服务端 sanitize 截断到 120 字符')
  assert.equal(srv.owner, true); assert.equal(srv.profileMatched, true); assert.equal(srv.ownerScore, 0.9)
  assert.equal(sanitizeAddresseeEvidence({ voiceToken: 42 }).voiceToken, undefined)
  assert.ok(clientSrc.includes('voiceToken: seg.voiceToken'), 'evidenceFor 必须带出 seg.voiceToken')
  assert.ok(clientSrc.includes('ev.voiceToken = ma.voiceToken.slice(0, 120)'), 'deliverText 的 sayBody addressee 必须透传 voiceToken')
  assert.ok(clientSrc.includes('sayBody.callToken = st.callToken'), 'deliverText 保留 callToken')
  assert.ok(clientSrc.includes('get callId() { return st.callId }'), 'CALL 暴露当前 callId 供 diarize 取用')
})

test('客户端/服务端代码与响应不含 embedding/vector 泄漏面', () => {
  assert.equal(/\bembedding\b/i.test(clientSrc), false, 'client.js 不得出现 embedding')
  assert.equal(/\bembedding\b/i.test(indexSrc), false, 'index.js 不得出现 embedding')
  assert.equal(/\bvector\b/i.test(clientSrc), false, 'client.js 不得出现 vector')
  assert.equal(/\bvector\b/i.test(indexSrc), false, 'index.js 不得出现 vector')
})

test('通话控制会话：边做边流式朗读（工具调用不切队列）、情绪联动语音与 Live2D、自动动作兜底与状态可见', async () => {
  await withConfig({ voice: { enabled: true, apiKey: 'k-test', autoSpeak: true, tts: { mode: 'design' } } }, async () => {
    const call = makeCallServices()
    const env = await loadPlugin({ services: call.services })
    try {
      const started = await startVoiceCall(env)
      const sid = started.controlSid
      assert.ok(sid, '必须创建控制会话')
      const streamFns = env.h.rec.listeners.get('agent/assistant-stream') || []
      const turnFns = env.h.rec.listeners.get('agent/turn-stopping') || []
      assert.ok(streamFns.length && turnFns.length, '必须注册流式与轮末监听')
      const emitStream = (frame) => { for (const fn of streamFns) fn({ agent: { session: { id: sid } }, frame }) }
      const emitTurn = (turn, events) => { for (const fn of turnFns) fn({ agent: { session: { id: sid, ownEvents: () => events } }, turn }) }
      const init = await env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid) + '&init=1')
      let cursor = init.json.cursor
      assert.equal(typeof cursor, 'number')
      const take = async () => {
        const r = await env.h.call('/__lysmor-companion/voice/queue?session=' + encodeURIComponent(sid) + '&since=' + cursor)
        if (typeof r.json.cursor === 'number') cursor = Math.max(cursor, r.json.cursor)
        return r.json.items || []
      }
      // 1) 主会话边做边流式念：工具调用前已入队的进展不被 cut，工具后继续逐句朗读
      emitStream({ type: 'start', attemptId: 'a1', turn: 1 })
      emitStream({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: '好的，我先看一下这个问题。我' } })
      await sleep(260)
      const q1 = await take()
      assert.ok(q1.some((x) => x && !x.cut && x.text && x.text.includes('好的，我先看一下')), '主会话必须流式朗读进展：' + JSON.stringify(q1))
      emitStream({ type: 'chunk', attemptId: 'a1', chunk: { type: 'tool-call-delta' } })
      await sleep(20)
      const q2 = await take()
      assert.equal(q2.some((x) => x && x.cut), false, '工具调用不得切断控制会话的边做边说')
      assert.equal(q2.some((x) => x && x.text === '我'), false, '工具调用前的半句碎片不应被念出来')
      emitStream({ type: 'chunk', attemptId: 'a1', chunk: { type: 'text-delta', text: '已经改好了，验证也通过了。' } })
      emitStream({ type: 'end', attemptId: 'a1' })
      await sleep(20)
      const q3 = await take()
      assert.ok(q3.some((x) => x && x.text && x.text.includes('验证也通过')), '工具返回后的正文继续朗读：' + JSON.stringify(q3))
      // 2) 工具设置情绪：同时入 Live2D 队列 + 影响之后入队朗读的 emotion
      const live2dTool = env.h.rec.tools.find((t) => t.name === 'lysmor_live2d')
      const l2dOut = JSON.parse(await live2dTool.execute({ op: 'emotion', emotion: 'shy' }, { agent: { session: { id: sid } } }))
      assert.equal(l2dOut.ok, true); assert.equal(l2dOut.queued.emotion, 'shy'); assert.equal(l2dOut.voiceEmotion, 'shy')
      emitStream({ type: 'start', attemptId: 'a2', turn: 2 })
      emitStream({ type: 'chunk', attemptId: 'a2', chunk: { type: 'text-delta', text: '我有点不好意思，不过还是很开心。' } })
      emitStream({ type: 'end', attemptId: 'a2' })
      await sleep(20)
      const q4 = await take()
      assert.ok(q4.some((x) => x && x.emotion === 'shy' && x.text), '语音队列条目必须带当前情绪：' + JSON.stringify(q4))
      // 3) 自动动作兜底：控制会话新轮没有调用 Live2D → turn-stopping 按文本情绪自动入队
      const actsBefore = await env.h.call('/__lysmor-companion/live2d/actions?since=0')
      const seen = actsBefore.json.latest || 0
      emitStream({ type: 'start', attemptId: 'a3', turn: 3 })
      emitTurn(3, [{ type: 'assistant/message', data: { turn: 3, message: { content: [{ type: 'text', text: '今天见到你我很开心。' }] } } }])
      await sleep(25)
      const acts = await env.h.call('/__lysmor-companion/live2d/actions?since=' + seen)
      const actItems = acts.json.items || []
      assert.ok(actItems.some((x) => x && x.op === 'emotion' && x.emotion === 'happy'), '每轮必须至少有一次动作兜底：' + JSON.stringify(actItems))
      emitStream({ type: 'end', attemptId: 'a3' })
      // 4) 工具/状态：voice 工具可切情绪；call/state 暴露视觉请求序号与可用性
      const voiceTool = env.h.rec.tools.find((t) => t.name === 'lysmor_voice')
      const vo = JSON.parse(await voiceTool.execute({ action: 'emotion', emotion: 'sad' }, { agent: { session: { id: sid } } }))
      assert.equal(vo.ok, true); assert.equal(vo.emotion, 'sad')
      const cst = await env.h.call('/__lysmor-companion/call/state')
      assert.equal(typeof cst.json.visionRequest, 'number')
      assert.equal(typeof cst.json.visionAvailable, 'boolean')
      // 5) lysmor_see 没有视频帧时不得假装看见，明确返回原因
      const seeTool = env.h.rec.tools.find((t) => t.name === 'lysmor_see')
      const sendTool = env.h.rec.tools.find((t) => t.name === 'lysmor_session_send')
      const denied = JSON.parse(await sendTool.execute({ session: sid, text: '越权注入' }, { agent: { id: 'other-session' } }))
      assert.equal(denied.ok, false); assert.equal(denied.code, 'E_CALL_CONTROL_ONLY', '非控制会话不得调用会话管理工具')
      const deniedControl = JSON.parse(await sendTool.execute({ session: sid, text: '越权注入' }, { agent: { session: { id: 'another' } } }))
      assert.equal(deniedControl.code, 'E_CALL_CONTROL_ONLY')
      const seeOut = await seeTool.execute({ fresh: false, question: '你看见我了吗' }, { agent: { session: { id: sid } } })
      assert.match(seeOut, /没有最近一次可用画面|没有收到可用画面|视觉服务尚未就绪|没有进行中的通话/, '无画面必须如实说明')
      // 6) 实时视觉上行路由：错误 callToken 403；同一通话有效凭据但非法帧/未配置视觉模型时如实返回 ok:false（不伪装看见）
      const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
      const v403 = await env.h.call('/__lysmor-companion/vision/frame', { method: 'POST', body: { callId: started.callId, callToken: 'wrong-token', image: tinyPng } })
      assert.equal(v403.status, 403, v403.body)
      const v404call = await env.h.call('/__lysmor-companion/vision/frame', { method: 'POST', body: { callId: 'call-not-active', callToken: 'x', image: tinyPng } })
      assert.equal(v404call.status, 403, 'callId 不匹配必须 403')
      const vBad = await env.h.call('/__lysmor-companion/vision/frame', { method: 'POST', body: { callId: started.callId, callToken: started.callToken, image: 'not-a-data-url' } })
      assert.equal(vBad.status, 200); assert.equal(vBad.json && vBad.json.ok, false); assert.match(String(vBad.json && vBad.json.error), /画面/)
      const vNoModel = await env.h.call('/__lysmor-companion/vision/frame', { method: 'POST', body: { callId: started.callId, callToken: started.callToken, source: 'camera', image: tinyPng } })
      assert.equal(vNoModel.status, 200); assert.equal(vNoModel.json && vNoModel.json.ok, false); assert.match(String(vNoModel.json && vNoModel.json.error), /视觉|模型|attachments|不可用/)
      const vGet = await env.h.call('/__lysmor-companion/vision/frame', { method: 'GET' })
      assert.equal(vGet.status, 405)
      await env.h.call('/__lysmor-companion/call/end', { method: 'POST', body: { callId: started.callId, callToken: started.callToken } })
    } finally { env.cleanup() }
  })
})
/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
