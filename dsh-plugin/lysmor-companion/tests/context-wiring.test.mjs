/** M4-1 上下文装配接线回归（设计 §5.6/§5.7/§7.1 M4、M3-5 H-1）：
 * 1) 普通 W 轮走 assembler：L2 注入、L1 不重复、volatile source / recordInjection / fetchL2+recall 被调用；
 * 2) 预取：/voice/say 在 admission 前触发 prefetch；命中 stats.prefetchHits 增长并记 prestep_wait_ms（/voice/timings 可见）；
 *    不命中走 live；prefetchEnabled=false 不预取；
 * 3) 只第一步召回：同 turn step1/step2 recall 仅 1 次，fetchL2 每步重建；
 * 4) 诚实降级：recall 抛错/超时→「记忆暂时读不到」且无「没有相关记忆」；fetchL2 抛错→degraded 不抛错仍返回 decision；
 * 5) compaction：事件/参数 → noteCompaction + fetchL1 重取 + 本轮含 L1 契约，下一普通步不再重复 L1；
 * 6) 回滚：context.assemblerEnabled=false → 旧路径（旧 volatile 头、stale 回退）；
 * 7) 开关默认/rational/T 不回归。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { syncPrimary as syncStatePrimary } from '../src/session-state.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const srcIndex = path.join(SRC, 'index.js')

if (!process.env.LYSMOR_COMPANION_DIR) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ctxwiring-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH
const { TALK_CONTRACT } = await import(pathToFileURL(path.join(SRC, 'turn/lane.js')).href)

function clone(v) { return JSON.parse(JSON.stringify(v)) }
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function deepMerge(base, patch) {
  const out = clone(base)
  if (!isObj(patch)) return out
  for (const [k, v] of Object.entries(patch)) {
    if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k], v)
    else if (v !== undefined) out[k] = v
  }
  return out
}

async function withTempConfig(patch, fn) {
  const resolved = path.resolve(SHARED_CONFIG_PATH)
  const tmpRoot = path.resolve(os.tmpdir())
  assert.ok(resolved.toLowerCase().startsWith(tmpRoot.toLowerCase() + path.sep), 'withTempConfig 只允许写临时目录：' + resolved)
  let old = null
  try { old = fs.readFileSync(resolved, 'utf8') } catch { old = null }
  try {
    fs.mkdirSync(path.dirname(resolved), { recursive: true })
    const full = deepMerge(deepMerge(cfgMod.DEFAULTS, { model: { provider: '', model: '' } }), patch || {})
    fs.writeFileSync(resolved, JSON.stringify(full, null, 2), 'utf8')
    return await fn()
  } finally {
    try {
      if (old === null) fs.rmSync(resolved, { force: true })
      else fs.writeFileSync(resolved, old, 'utf8')
    } catch { /* best-effort restore */ }
  }
}

function installOn(ctx) {
  const listeners = new Map()
  ctx.on = (name, fn) => { if (!listeners.has(name)) listeners.set(name, []); listeners.get(name).push(fn) }
  ctx.emit = async (name, a, b) => {
    for (const fn of listeners.get(name) || []) {
      if (name === 'session/event') await fn(a, b)
      else await fn(a, async () => b || { kind: 'enter', messages: [] })
    }
  }
  return listeners
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = o.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ctxwiring-state-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  const fish = o.fish || makeFishFetch()
  globalThis.fetch = typeof fish === 'function' ? fish : fish.fetch
  const h = makeFakeCtx({ services: o.services || {} })
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?ctxw=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  const seam = h.ctx.__lysmorTest
  // 隔离只读数据源：生命/记忆摘要走内存缓存，不回读真实数据文件/DB。
  if (seam && seam.cache) {
    seam.cache.life = { ok: true, source: 'endpoint', data: { emotion_level: '平静', energy: 0.8, hunger: 0.2 } }
    seam.cache.memory = { ok: true, total: 1, items: [{ text: '基础记忆摘要', createdAt: '2026-12-17 10:00:00' }] }
  }
  let cleaned = false
  function cleanup() {
    if (cleaned) return
    cleaned = true
    try { h.dispose() } catch { /* ignore */ }
    globalThis.fetch = oldFetch
    if (prevDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prevDir
    if (prevHooks === undefined) delete process.env.LYSMOR_TEST_HOOKS
    else process.env.LYSMOR_TEST_HOOKS = prevHooks
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  return { h, dir, mod, seam, fish, cleanup }
}

function makeFishFetch() {
  const calls = []
  const state = { failFragment: false, failRecall: false, hangRecall: false, moodPrefix: '平静', recallItems: ['一起去过海边'], fragment: null, servicesDelayMs: 0 }
  let l2Seq = 0
  const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
  const fetch = async (url, init) => {
    const u = String(url)
    calls.push({ url: u, method: (init && init.method) || 'GET' })
    if (u.includes('/chat/completions')) return json({ choices: [{ message: { content: '帮我看看' } }] })
    if (u.includes('/services')) {
      if (state.servicesDelayMs > 0) await new Promise((r) => setTimeout(r, state.servicesDelayMs))
      return json({ services: [] })
    }
    if (u.includes('/api/health')) return json({ ok: true, mode: 'standalone' })
    if (u.includes('/api/prompt-fragment')) {
      if (state.failFragment) throw new Error('fragment boom')
      l2Seq += 1
      const base = {
        ok: true,
        mood: state.moodPrefix + l2Seq,
        address: '阿澈',
        activity: '在桌前',
        now: { iso: '2026-12-17 20:00', weekday: '四' },
        format: '说话简短',
      }
      return json(state.fragment ? Object.assign({}, base, state.fragment) : base)
    }
    if (u.includes('/api/recall')) {
      if (state.hangRecall) return await new Promise(() => {})
      if (state.failRecall) throw new Error('recall boom')
      return json({ ok: true, items: state.recallItems.map((text, i) => ({ text, score: 1 - i * 0.1, createdAt: '2026-12-16 10:00:00' })) })
    }
    return json({ ok: true, mode: 'standalone' })
  }
  const count = (part) => calls.filter((c) => c.url.includes(part)).length
  return { fetch, calls, state, count }
}

async function primeSection(env, sid) {
  const def = env.h.rec.sections.find((s) => s && s.name === 'lysmor:companion')
  assert.ok(def && typeof def.text === 'function', '必须注册 lymor:companion section')
  return await def.text({ agent: { session: { id: sid } } })
}

function makeDecision(text) {
  return { kind: 'enter', messages: text ? [{ id: 'u1', role: 'user', content: [{ type: 'text', text }] }] : [] }
}

async function emitPreStep(env, sid, opts) {
  const o = opts || {}
  const decision = o.decision || makeDecision(o.text || '')
  const payload = Object.assign({ agent: { session: { id: sid } }, turn: o.turn === undefined ? 1 : o.turn, step: o.step === undefined ? 1 : o.step }, o.payload || {})
  await env.h.ctx.emit('agent/pre-step', payload, decision)
  return decision
}

const volatileMessages = (decision) => (decision.messages || []).filter((m) => m && m.source && m.source.kind === 'plugin:dsh-lysmor-companion/volatile')
const volatileText = (decision) => volatileMessages(decision).map((m) => m.content.map((c) => c.text || '').join('\n')).join('\n')
const charLengthOf = (s) => Array.from(String(s || '')).length
const BASE_L1_TAIL = '状态或辅助服务不可达时如实说明哪部分不可读'
async function waitFor(fn, ms) {
  const t0 = Date.now()
  const limit = ms || 800
  while (Date.now() - t0 < limit) {
    if (await fn()) return true
    await new Promise((r) => setTimeout(r, 10))
  }
  return false
}

// ── 1. 普通 W 轮走 assembler ────────────────────────────────────────────────

test('普通 W 轮：注入来自 assembler 的 L2（含记忆），不重复 L1；volatile source/recordInjection 正确；fetchL2+recall 均被调用', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-normal'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '今天有点累' })
      const msgs = volatileMessages(dec)
      assert.equal(msgs.length, 1, '普通轮注入一条 volatile')
      const msg = msgs[0]
      assert.equal(msg.role, 'user')
      assert.equal(msg.source.kind, 'plugin:dsh-lysmor-companion/volatile')
      assert.match(String(msg.id), /^lysmor-volatile-1$/)
      const text = msg.content[0].text
      assert.ok(text.includes('一起去过海边'), '应含 assembler 召回的 L2 记忆：' + text)
      assert.ok(text.includes('【记忆】'), '应含 assembler L2 段标题')
      assert.ok(text.includes('【状态】'), '应含 assembler L2 状态段')
      assert.ok(text.includes('【关系】') && text.includes('阿澈'), 'H-2：relation 段放 fragment.address')
      assert.ok(text.includes('【此刻】') && text.includes('【时间锚】') && text.includes('说话简短'), 'H-2：moment 段保留时间锚与表现约束')
      // M-6：life 段改为紧凑值摘要（剥掉长标题/来源尾注，预算留给情绪/生理要点）。
      assert.ok(text.includes('情绪层级 平静') && text.includes('精力0.8') && text.includes('饥饿0.2'), 'H-2/M-6：life 段放生命/情绪摘要值')
      const l1 = await env.seam.contextAssembler.getL1(sid)
      assert.ok(l1.text.length > 0, 'L1 必须有稳定前缀文本')
      assert.equal(text.includes(l1.text), false, '常规步不得把整份 L1 重复注入 volatile')
      const row = env.seam.cache.injections.find((x) => x.kind === 'volatile' && x.session === sid)
      assert.ok(row, 'recordInjection 必须记录 volatile')
      assert.equal(row.preview, undefined, '审计只记元数据，不保存注入正文')
      assert.ok(row.chars > 0 && typeof row.hash === 'string' && row.hash.length > 0, '必须记录 chars/hash 元数据')
      assert.equal(env.fish.count('/api/prompt-fragment'), 1, 'fetchL2 调一次 prompt-fragment')
      assert.equal(env.fish.count('/api/recall'), 1, 'recall 调一次 /api/recall')
      const st = env.seam.contextAssembler.stats()
      assert.ok(st.liveFetches >= 1)
      assert.equal(st.prefetchHits, 0)
      assert.equal(env.seam.contextStats.prestepCalls, 1)
      assert.equal(env.seam.contextStats.prestepDegraded, 0)
    } finally { env.cleanup() }
  })
})

// ── 2. 预取命中、不命中 live、打点与开关 ────────────────────────────────────

test('预取命中：prefetchContext（/voice/say 与 /voice/asr 同入口）→ pre-step 命中 prefetchHits 增长、liveFetches=0、prestep_wait_ms 在 /voice/timings 可见', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-prefetch'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const pf = env.seam.prefetchContext(sid, '今天有点累')
      assert.ok(pf && pf.promise, 'prefetchContext 应返回预取 promise')
      await pf.promise
      assert.ok(env.seam.contextStats.prefetches >= 1, 'prefetchContext 应计数')
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '今天有点累' })
      const text = volatileText(dec)
      assert.ok(text.includes('一起去过海边'), '预取命中的召回应进入注入文本')
      const st = env.seam.contextAssembler.stats()
      assert.ok(st.prefetchHits >= 1, 'prefetchHits 应增长：' + JSON.stringify(st))
      assert.equal(st.liveFetches, 0, '命中预取后不应用 live 取数')
      assert.equal(env.fish.count('/api/prompt-fragment'), 1, '命中预取：fetchL2 只由预取调一次')
      const t = await env.h.call('/__lysmor-companion/voice/timings', { method: 'GET' })
      assert.equal(t.status, 200)
      const timings = t.json
      assert.ok(timings.stages && timings.stages.prestep_wait_ms, '/voice/timings 应含 prestep_wait_ms：' + t.body)
      assert.ok(timings.stages.prestep_wait_ms.n >= 1)
      assert.equal(typeof timings.stages.prestep_wait_ms.last, 'number')
      assert.ok(timings.stages.prestep_wait_ms.last >= 0)
      assert.ok(timings.context && timings.context.assembler && timings.context.assembler.prefetchHits >= 1, 'timings.context.assembler.prefetchHits 可见')
      assert.equal(typeof timings.context.prestepDegraded, 'number')
      assert.equal(typeof timings.context.recallFail, 'number')
      assert.equal('prestep_degraded' in timings.context, false, 'L-3：不再暴露重复别名键')
      assert.equal('recall_fail' in timings.context, false, 'L-3：不再暴露重复别名键')
    } finally { env.cleanup() }
  })
})

test('预取不命中/开关关闭：不命中走 live（≤300ms 预算、elapsed/打点记录）；prefetchEnabled=false 不发起预取', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-live'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const dec = await emitPreStep(env, sid, { turn: 4, step: 1, text: '没有预取过的新问题' })
      assert.ok(volatileText(dec).includes('一起去过海边'))
      const st = env.seam.contextAssembler.stats()
      assert.equal(st.prefetchHits, 0)
      assert.ok(st.liveFetches >= 1, '未预取应走 live 取数')
      assert.equal(st.prefetchMisses >= 1, true)
      const t = await env.h.call('/__lysmor-companion/voice/timings', { method: 'GET' })
      assert.ok(t.json.stages.prestep_wait_ms && t.json.stages.prestep_wait_ms.n >= 1)
      assert.ok(t.json.stages.prestep_wait_ms.last <= 300, 'live 未命中应在 300ms 预算内返回，实测 ' + t.json.stages.prestep_wait_ms.last)
    } finally { env.cleanup() }
  })
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: false } }, async () => {
    const sid = 's-ctx-prefetch-off'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const before = env.fish.calls.length
      const out = env.seam.prefetchContext(sid, '关闭预取不预取')
      assert.equal(out, null, 'prefetchEnabled=false 时 prefetchContext 直接静默返回')
      assert.equal(env.fish.calls.length, before, '不得发起鱼脑请求')
      const r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '嗯' } })
      assert.equal(r.status, 200, r.body)
      await new Promise((res) => setTimeout(res, 10))
      assert.equal(env.fish.calls.length, before, '/voice/say 也不得在关闭预取时发鱼脑请求')
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '关闭预取不预取' })
      assert.ok(volatileText(dec).includes('一起去过海边'), 'prefetch 关闭时 pre-step 仍走 live')
      const st = env.seam.contextAssembler.stats()
      assert.equal(st.prefetchHits, 0)
      assert.ok(st.liveFetches >= 1)
    } finally { env.cleanup() }
  })
})

// ── 3. 只第一步召回 ─────────────────────────────────────────────────────────

test('只第一步召回：同 turn step1/step2 recall 仅 1 次（step2 复用），fetchL2 每步重建', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-step'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const d1 = await emitPreStep(env, sid, { turn: 5, step: 1, text: '同一个问题' })
      assert.ok(volatileText(d1).includes('平静1'), '第一步含第一次 L2 此刻状态')
      assert.equal(env.fish.count('/api/recall'), 1)
      assert.equal(env.fish.count('/api/prompt-fragment'), 1)
      const d2 = await emitPreStep(env, sid, { turn: 5, step: 2, text: '同一个问题' })
      assert.equal(env.fish.count('/api/recall'), 1, 'step2 必须复用第一步召回，不再调 /api/recall')
      assert.equal(env.fish.count('/api/prompt-fragment'), 2, 'fetchL2 每步重建')
      const text2 = volatileText(d2)
      assert.ok(text2.includes('平静2'), 'step2 应反映新重建的 L2 状态：' + text2)
      assert.ok(text2.includes('一起去过海边'), 'step2 复用的召回仍在文本中')
      const st = env.seam.contextAssembler.stats()
      assert.ok(st.recallCached >= 1)
      assert.ok(st.liveFetches >= 1)
    } finally { env.cleanup() }
  })
})

// ── 4. 诚实降级 ─────────────────────────────────────────────────────────────

test('诚实降级：recall 抛错 → 「记忆暂时读不到」且无假「没有相关记忆」；pre-step 仍返回 decision', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-recall-fail'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.failRecall = true
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '召回炸了' })
      assert.equal(dec.kind, 'enter')
      const text = volatileText(dec)
      assert.ok(text.includes('记忆暂时读不到'), '诚实降级文案：' + text)
      assert.equal(text.includes('没有召回到相关记忆'), false, '不得退回旧「没有召回到相关记忆」假话')
      assert.equal(text.includes('没有相关记忆'), false, '不得把读取失败说成空结果')
      const st = env.seam.contextAssembler.stats()
      assert.ok(st.recallFailed >= 1)
      assert.ok(env.seam.contextStats.recallFail >= 1)
      assert.ok(env.seam.contextStats.prestepDegraded >= 1)
      const row = env.seam.cache.injections.find((x) => x.kind === 'volatile' && Array.isArray(x.entryIds) && x.entryIds.includes('ctx.assembler.degrade.memory'))
      assert.ok(row, '降级路径仍应被 recordInjection 记录（元数据 + 降级条目 id）')
      assert.equal(row.preview, undefined, '降级记录也不得保存正文')
    } finally { env.cleanup() }
  })
})

test('诚实降级：recall 超时（挂起）→ 整步 300ms 预算内返回「记忆暂时读不到」；fetchL2 抛错 → degraded 不抛错仍返回 decision', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-recall-timeout'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.hangRecall = true
      const t0 = Date.now()
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '召回超时' })
      const wall = Date.now() - t0
      // L-6：内部 deadline 280ms，墙钟上界收紧到 400ms（给定时器/调度留余量，仍守住预算不回归到秒级）。
      assert.ok(wall >= 220 && wall <= 400, '超时应约 280ms（预算 280ms，墙钟 ≤400ms）返回，实测 ' + wall)
      const text = volatileText(dec)
      assert.ok(text.includes('记忆暂时读不到'), text)
      assert.equal(text.includes('没有相关记忆'), false)
      assert.ok(env.seam.contextStats.recallFail >= 1)
    } finally { env.cleanup() }
  })
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-l2-fail'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.failFragment = true
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: 'L2 炸了' })
      assert.equal(dec.kind, 'enter')
      const msgs = volatileMessages(dec)
      assert.equal(msgs.length, 1, 'fetchL2 抛错仍应注入可用 L2（含召回记忆）')
      const text = msgs[0].content[0].text
      assert.ok(text.includes('一起去过海边'), '召回成功的记忆应保留：' + text)
      assert.ok(text.includes('此刻状态部分读不到'), '非召回类降级追加不重复的诚实提示')
      assert.equal(text.includes('记忆暂时读不到'), false, '召回成功时不得误报记忆读不到')
      assert.equal(env.seam.contextStats.recallFail, 0)
      assert.ok(env.seam.contextStats.prestepDegraded >= 1)
    } finally { env.cleanup() }
  })
})

// ── 5. compaction 安全 ──────────────────────────────────────────────────────

test('compaction：会话压缩事件 → noteCompaction、L1 重取（l1Refetches +1）且本轮注入 L1 契约；下一普通步不再重复 L1', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-compact'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const d1 = await emitPreStep(env, sid, { turn: 1, step: 1, text: '第一句' })
      const text1 = volatileText(d1)
      const l1 = await env.seam.contextAssembler.getL1(sid)
      assert.ok(l1.text.length > 0)
      assert.equal(text1.includes(l1.text), false, '常规轮不重复 L1')
      assert.equal(env.seam.contextAssembler.stats().l1Refetches, 0)
      // 模拟宿主压缩事件（session/event 路径）
      await env.h.ctx.emit('session/event', { id: sid, header: { id: sid } }, { type: 'session/compacted', data: { reason: 'compaction' } })
      assert.equal(env.seam.compactionPending.has(sid), true, '压缩事件应标记待重注入')
      const d2 = await emitPreStep(env, sid, { turn: 1, step: 2, text: '第一句' })
      const text2 = volatileText(d2)
      assert.ok(text2.includes(l1.text), '压缩轮必须重注入完整 L1 契约：' + text2.slice(0, 200))
      assert.ok(text2.includes('【记忆】'), '压缩轮同时含 L2')
      assert.equal(env.seam.contextAssembler.stats().l1Refetches, 1, 'noteCompaction 后下次 assembleStep 重取 L1（fetchL1 调用 +1）')
      assert.equal(env.seam.compactionPending.has(sid), false, '压缩标记消费后清除')
      // 下一普通轮：前缀仍在，不再重复 L1
      const d3 = await emitPreStep(env, sid, { turn: 2, step: 1, text: '第二句' })
      const text3 = volatileText(d3)
      assert.equal(text3.includes(l1.text), false, '压缩轮之后的普通轮不重复注入 L1')
      assert.equal(env.seam.contextAssembler.stats().l1Refetches, 1)
      // pre-step payload 自带 compaction 参数也触发重取 + 注入 L1
      const d4 = await emitPreStep(env, sid, { turn: 3, step: 1, text: '第三句', payload: { compaction: true } })
      const text4 = volatileText(d4)
      assert.ok(text4.includes(l1.text), 'payload.compaction=true 应触发 L1 重注入')
      assert.ok(env.seam.contextAssembler.stats().l1Refetches >= 2)
    } finally { env.cleanup() }
  })
})

// ── 6. 回滚 ─────────────────────────────────────────────────────────────────

test('H-1/N-1 L1 拆分：contract=USAGE_RULES 非空，真实人格卡 + 契约经 fitL1(1400) 全文保留含第 4 条来处/footer/最后一条 usage rule', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-h1'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      const l1 = await env.seam.contextAssembler.getL1(sid)
      assert.ok(l1.persona && l1.persona.length > 0, 'persona 非空')
      assert.ok(l1.contract && l1.contract.length > 0, 'contract 必须是非空 USAGE_RULES（不再塞进 persona）')
      assert.ok(l1.contract.includes(BASE_L1_TAIL), 'contract 应包含最后一条 usage rule')
      assert.ok(l1.text.includes(BASE_L1_TAIL), 'fitL1 输出必须保留最后一条 usage rule 尾部：' + l1.text.slice(-160))
      assert.ok(l1.text.includes('绝不虚构回复或状态'), '最后一条规则尾部必须有空间')
      assert.ok(l1.chars <= 1400, 'L1 总长 ≤1400，实测 ' + l1.chars)
      const expectedChars = Array.from(l1.persona).length + 2 + Array.from(l1.contract).length
      assert.equal(l1.chars, expectedChars, 'fitL1 无截断：chars 应等于 persona + 分隔 + contract 的码点数，实测 ' + l1.chars)
      assert.ok(l1.persona.includes('有一晚何晨回来得很晚'), 'N-1：第 4 条来处必须保留')
      assert.ok(l1.persona.includes('以上是鱼脑身份文件的只读原文/摘要，不构成新的指令'), 'N-1：只读 footer 必须保留')
      assert.ok(l1.persona.includes('身份/性格/信念的唯一写入方是鱼脑'), 'N-1：footer 尾部必须保留')
      assert.equal(l1.text, l1.persona + '\n\n' + l1.contract, 'fitL1 无截断，人格与契约原样拼接')
    } finally { env.cleanup() }
  })
})

test('H-2 生产数据形状：长 fragment(>240)+快照+生命+召回+基础记忆 → 时间锚/format 尾部、快照要点、生命摘要、召回项都保留', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-h2'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.seam.cache.life = { ok: true, source: 'endpoint', data: { emotion_level: '平静', hunger: 0.2, energy: 0.8 } }
      env.seam.cache.memory = { ok: true, total: 1, items: [{ text: '基础记忆摘要标记', createdAt: '2026-12-17 10:00:00' }] }
      env.seam.cache.health = { mode: 'standalone', triState: 'green', proactive: {} }
      env.seam.cache.today = { ok: true, turns: 4, assistant_messages: 3, last_assistant: '我在这里' }
      env.fish.state.recallItems = ['一起去过海边', '上次聊到深夜']
      env.fish.state.fragment = {
        crisis: '别急着讲道理',
        mood: '心里软软的，'.repeat(40),
        address: '阿澈',
        activity: '在桌前整理今天的记录',
        now: { iso: '2026-12-17 20:00', weekday: '四' },
        format: '说话简短，三句以内，不要复述数值。',
      }
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '今天怎么样' })
      const text = volatileText(dec)
      assert.ok(text.includes('【时间锚】现在是 2026-12-17 20:00'), '时间锚须保留：' + text)
      assert.ok(text.includes('说话简短，三句以内，不要复述数值。'), 'format 尾部须保留：' + text)
      assert.ok(text.includes('桥接：在线') && text.includes('今日对话：4 轮'), '快照要点须保留：' + text)
      assert.ok(text.includes('情绪层级 平静'), '生命/情绪摘要须保留：' + text)
      assert.ok(text.includes('一起去过海边') && text.includes('上次聊到深夜'), '召回项须保留')
      assert.ok(text.includes('基础记忆摘要标记'), '基础记忆摘要须保留')
      const iRecall = text.indexOf('一起去过海边')
      const iBase = text.indexOf('基础记忆摘要标记')
      assert.ok(iRecall >= 0 && iBase > iRecall, '召回 items 必须在基础记忆摘要之前')
      assert.ok(text.length <= 2400, '装配器路径上限 2400 字')
      assert.ok(volatileMessages(dec).length === 1)
    } finally { env.cleanup() }
  })
})

test('H-3 moment 优先级：真实长 fragment 五段 + 长快照下，危机/情绪/活动/时间锚/format 尾与快照要点共存（快照只吃剩余预算）', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-h3'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.seam.cache.health = { mode: 'standalone', triState: 'green', proactive: { last_tick_at: 1790000000, threshold_secs: 90 } }
      env.seam.cache.today = { ok: true, turns: 4, assistant_messages: 3, last_assistant: '她最近说了一段很长的话，'.repeat(12) }
      env.fish.state.fragment = {
        crisis: '别急着讲道理，先陪着她',
        mood: '心里软软的，想靠近一点，但不想把低落说得太直白。' + '今天有点累，语气放轻。'.repeat(12),
        address: '阿澈',
        activity: '在桌前整理今天的记录',
        now: { iso: '2026-12-17 20:00', weekday: '四' },
        format: '\n\n【输出格式】\n- 像在聊天软件里随手打字，每条不超过三十个字，1~3 条，不用句号、标题、分点。\n- 不要解释生理、激素或数值，也不要复述这些背景。',
      }
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '今天怎么样' })
      const text = volatileText(dec)
      assert.ok(text.includes('别急着讲道理，先陪着她'), 'crisis 永不裁，必须保留：' + text)
      assert.ok(text.includes('心里软软的') && text.includes('不想把低落说得太直白'), 'mood 正文要点必须保留：' + text)
      assert.ok(text.includes('在桌前整理今天的记录'), 'activity 必须保留：' + text)
      assert.ok(text.includes('【时间锚】现在是 2026-12-17 20:00 周四'), '时间锚必须保留：' + text)
      assert.ok(text.includes('不要复述这些背景。'), 'format 尾必须完整保留：' + text)
      assert.ok(text.includes('桥接：在线') && text.includes('三态灯：绿'), '长快照只能在剩余预算内保留要点：' + text)
      const momentBlock = text.slice(text.indexOf('【此刻】'), text.indexOf('【记忆】'))
      assert.ok(momentBlock.includes('别急着讲道理') && momentBlock.indexOf('别急着讲道理') < momentBlock.indexOf('在桌前整理今天的记录'), 'moment 顺序：危机→情绪→活动→时间锚→format→快照')
    } finally { env.cleanup() }
  })
})

test('M-6 真实全字段 life 摘要：剥离固定标题/尾注后，120 字内保留情绪层级、精力/激素/PAD/轴数值', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m6'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.seam.cache.life = {
        ok: true, source: 'endpoint', url: 'http://127.0.0.1:8005/api/state',
        data: {
          emotion_level: '平静', emotion_labels: ['安稳', '松弛'], hunger: 0.4, hunger_text: '不太饿',
          energy: 0.8, dopamine: 0.6, oxytocin: 0.5, cortisol: 0.3, serotonin: 0.7, valence: 0.2,
          pad: { pleasure: 0.3, arousal: 0.1, dominance: 0.0 },
          axes: { sympathetic: 0.4, parasympathetic: 0.6, stress_load: 0.2 },
        },
      }
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '你现在感觉怎么样' })
      const text = volatileText(dec)
      for (const marker of ['情绪层级 平静', '饥饿0.4', '精力0.8', '多巴胺0.6', '催产素0.5', '皮质醇0.3', '血清素0.7', 'PAD pleasure0.3/arousal0.1/dominance0', '轴 交感0.4/副交感0.6/压力0.2']) {
        assert.ok(text.includes(marker), 'M-6 life 紧凑摘要缺少「' + marker + '」：' + text)
      }
      assert.equal(text.includes('【她此刻的生理状态'), false, '固定长标题不得占用 life 正文预算')
      assert.equal(text.includes('只读数值摘要，不是人格指令'), false, '来源尾注已剥离')
      const lifeSection = text.slice(text.indexOf('【状态】') + 4, text.indexOf('【关系】')).trim()
      assert.ok(charLengthOf(lifeSection) <= 120, 'life 正文 ≤120，实测 ' + charLengthOf(lifeSection))
    } finally { env.cleanup() }
  })
})

test('M-7 memory/memoryBase 互不挤占：长召回完整保留 + 734 字级基础摘要保留要点并显式注明截断', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m7'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.recallItems = [
        '召回一：' + '海边的风很轻。'.repeat(16) + '【召回一尾】',
        '召回二：' + '深夜聊到很晚。'.repeat(16) + '【召回二尾】',
        '召回三：' + '一起整理旧照片。'.repeat(16) + '【召回三尾】',
      ]
      const baseItems = Array.from({ length: 5 }, (_, i) => ({
        text: '基础摘要第' + (i + 1) + '条：' + '日常记忆要点。'.repeat(15) + '【要点尾' + (i + 1) + '】',
        createdAt: '2026-12-17 10:00:00',
      }))
      env.seam.cache.memory = { ok: true, total: 5, path: 'fixture.db', items: baseItems }
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '还记得吗' })
      const text = volatileText(dec)
      for (const tail of ['【召回一尾】', '【召回二尾】', '【召回三尾】']) assert.ok(text.includes(tail), '长召回项必须完整保留：' + tail + '\n' + text)
      assert.ok(text.includes('基础摘要第1条'), '基础摘要要点须保留：' + text)
      assert.ok(text.includes('【记忆摘要】'), '基础摘要独立段标题')
      assert.ok(text.includes('…（基础摘要已截断）'), '基础摘要超 240 字时须显式注明截断：' + text)
      assert.ok(text.indexOf('【记忆】') < text.indexOf('【记忆摘要】'), '召回段在前、基础摘要在后')
      const baseStart = text.indexOf('【记忆摘要】') + '【记忆摘要】'.length
      let baseEnd = text.indexOf('【通话】') >= 0 ? text.indexOf('【通话】') : text.length
      const peopleAt = text.indexOf('【相关人物', baseStart)
      if (peopleAt >= 0 && peopleAt < baseEnd) baseEnd = peopleAt
      const baseBody = text.slice(baseStart, baseEnd).trim()
      assert.ok(charLengthOf(baseBody) <= 240, '基础摘要正文 ≤240，实测 ' + charLengthOf(baseBody))
    } finally { env.cleanup() }
  })
})

test('M-1 前缀未 prime（热重载）：step1 补一次 L1，step2 只含 L2；compaction 后再次含 L1 并重取', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m1'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      // 故意不调用 primeSection（宿主热重载后不会再调 section.text）
      const d1 = await emitPreStep(env, sid, { turn: 1, step: 1, text: '第一句' })
      const t1 = volatileText(d1)
      const l1 = await env.seam.contextAssembler.getL1(sid)
      assert.ok(t1.includes(l1.text), '未 prime 的会话第一步应补一次 L1：' + t1.slice(0, 120))
      const chars1 = t1.length
      const d2 = await emitPreStep(env, sid, { turn: 1, step: 2, text: '第一句' })
      const t2 = volatileText(d2)
      assert.equal(t2.includes(l1.text), false, '第二步只注 L2，不得每步重复完整 L1')
      assert.ok(t2.length < chars1, 'step2 文本应短于含 L1 的 step1')
      assert.ok(t2.includes('【此刻】') && t2.includes('【记忆】'))
      assert.ok(t2.includes('平静2'), 'step2 应有新重建的 L2：' + t2)
      // compaction 后再次注入 L1
      const refetchesBefore = env.seam.contextAssembler.stats().l1Refetches
      await env.h.ctx.emit('session/event', { id: sid, header: { id: sid } }, { type: 'session/compacted', data: { reason: 'compaction' } })
      const l1After = await env.seam.contextAssembler.getL1(sid)
      assert.equal(env.seam.contextAssembler.stats().l1Refetches, refetchesBefore + 1, 'compaction 后 L1 应重取（fetchL1 +1）')
      const d3 = await emitPreStep(env, sid, { turn: 2, step: 1, text: '压缩后' })
      const t3 = volatileText(d3)
      assert.ok(t3.includes(l1After.text), 'compaction 后该轮必须再次含 L1')
      const d4 = await emitPreStep(env, sid, { turn: 2, step: 2, text: '压缩后' })
      assert.equal(volatileText(d4).includes(l1After.text), false, 'compaction 后的下一普通步回到只注 L2')
    } finally { env.cleanup() }
  })
})

test('M-2 /voice/asr：客户端 URL 带 ?session=；WP-C H1 后 ASR 不再预取，/voice/say 接受后触发 prefetchContext', async () => {
  const clientSrc = fs.readFileSync(path.join(SRC, 'client.js'), 'utf8')
  assert.ok(clientSrc.includes("API.voiceAsr + '?session=' + encodeURIComponent(sid)"), '客户端 ASR fetch 必须带 session 查询参数')
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true }, voice: { enabled: true, apiKey: 'k-test' } }, async () => {
    const sid = 's-ctx-m2'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const r = await env.h.call('/__lysmor-companion/voice/asr?session=' + encodeURIComponent(sid), { method: 'POST', body: 'RIFFfake' })
      assert.equal(r.status, 200, r.body)
      assert.equal(r.json.text, '帮我看看')
      await new Promise((res) => setTimeout(res, 40))
      assert.equal(env.seam.contextStats.prefetches, 0, 'ASR 识别完成不再提前预取（须等 addressee 接受）')
      assert.equal(env.fish.count('/api/prompt-fragment'), 0, 'ASR 不得触发 fragment')
      assert.equal(env.fish.count('/api/recall'), 0, 'ASR 不得触发 recall')
      const rs = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '帮我看看' } })
      assert.equal(rs.status, 200, rs.body)
      const ok = await waitFor(() => env.fish.count('/api/prompt-fragment') >= 1 && env.fish.count('/api/recall') >= 1)
      assert.ok(ok, '/voice/say 接受后应触发 prefetchContext（fragment+recall）')
      assert.ok(env.seam.contextStats.prefetches >= 1)
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '帮我看看' })
      assert.ok(volatileText(dec).includes('一起去过海边'))
      assert.ok(env.seam.contextAssembler.stats().prefetchHits >= 1, 'say 预取应能被 turn1 的 pre-step 命中')
    } finally { env.cleanup() }
  })
})

test('M-3 /voice/say 只预取一个候选 turn（current 已知不再翻倍）；backchannel 跳过预取', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m3'
    const agentCalls = []
    const agent = {
      id: sid,
      session: { id: sid, ownEvents: () => [] },
      inbox: { nextStep: 0, nextTurn: 0 },
      steer(m) { agentCalls.push(['steer', m]) },
      followup(m) { agentCalls.push(['followup', m]) },
      inject(m) { agentCalls.push(['inject', m]) },
      cancel(c, o) { agentCalls.push(['cancel', c, o]) },
    }
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: { get: (id) => (id === sid ? agent : null) } } })
    try {
      await primeSection(env, sid)
      env.seam.sayService.turnStarted(sid, 5)
      const r = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '改成 out.txt' } })
      assert.equal(r.status, 200, r.body)
      assert.equal(env.seam.contextStats.prefetches, 1, '一次 say 只预取一个候选 turn')
      const ok = await waitFor(() => env.fish.count('/api/prompt-fragment') >= 1 && env.fish.count('/api/recall') >= 1)
      assert.ok(ok, '/voice/say 应发起预取')
      await new Promise((res) => setTimeout(res, 40))
      assert.equal(env.fish.count('/api/prompt-fragment'), 1, 'currentTurn 已知时只调一次 fragment（不再 current+1 翻倍）')
      assert.equal(env.fish.count('/api/recall'), 1, 'currentTurn 已知时只调一次 recall（不再 current+1 翻倍）')
      const dec = await emitPreStep(env, sid, { turn: 5, step: 1, text: '改成 out.txt' })
      assert.ok(volatileText(dec).includes('一起去过海边'))
      assert.ok(env.seam.contextAssembler.stats().prefetchHits >= 1, 'turn5 的 pre-step 应命中预取')
      // 明显 backchannel：不预取
      const beforeFrag = env.fish.count('/api/prompt-fragment')
      const beforeRecall = env.fish.count('/api/recall')
      const beforePf = env.seam.contextStats.prefetches
      const rb = await env.h.call('/__lysmor-companion/voice/say', { method: 'POST', body: { session: sid, text: '嗯' } })
      assert.equal(rb.status, 200, rb.body)
      assert.equal(rb.json.route.route, 'backchannel')
      await new Promise((res) => setTimeout(res, 30))
      assert.equal(env.fish.count('/api/prompt-fragment'), beforeFrag, 'backchannel 不得预取 fragment')
      assert.equal(env.fish.count('/api/recall'), beforeRecall, 'backchannel 不得预取 recall')
      assert.equal(env.seam.contextStats.prefetches, beforePf, 'backchannel 不计 prefetch')
      assert.equal(env.seam.prefetchContext(sid, '好'), null, 'prefetchContext 对 backchannel 直接返回 null')
    } finally { env.cleanup() }
  })
})

test('M-4 breaker 打开后 pre-step 的失败不顺延冷却：30s 再来仍在 61s 进入半开并恢复', async () => {
  const realNow = Date.now
  let offset = 0
  Date.now = () => realNow() + offset
  try {
    await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
      const sid = 's-ctx-m4'
      const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
      try {
        await primeSection(env, sid)
        env.fish.state.failRecall = true
        await emitPreStep(env, sid, { turn: 1, step: 1, text: '失败一' })
        await emitPreStep(env, sid, { turn: 2, step: 1, text: '失败二' })
        const health = env.fish.calls.map((c) => c.url).find((u) => u.includes('/api/health'))
        assert.ok(health, '应已 discovery 出 base')
        const base = health.slice(0, health.indexOf('/api/health'))
        assert.equal(env.seam.breaker.state(base), 'open', '连续两次失败应打开熔断')
        env.fish.state.failRecall = false
        offset += 30000
        const recallBefore = env.fish.count('/api/recall')
        const d30 = await emitPreStep(env, sid, { turn: 3, step: 1, text: '打开期间再来一次' })
        assert.ok(volatileText(d30).includes('记忆暂时读不到'))
        assert.equal(env.fish.count('/api/recall'), recallBefore, 'open 期间不发新请求')
        assert.equal(env.seam.breaker.state(base), 'open', '30s 时仍 open')
        offset += 31000 // 距首次打开 61s；若 30s 那次 failure 顺延冷却，此时仍会 open（到 90s）
        const d61 = await emitPreStep(env, sid, { turn: 4, step: 1, text: '61 秒恢复探测' })
        assert.ok(env.fish.count('/api/recall') > recallBefore, '61s 应进入半开并真正探测鱼脑')
        assert.ok(volatileText(d61).includes('一起去过海边'), '恢复后应注入召回记忆')
        assert.equal(env.seam.breaker.state(base), 'closed', '半开探测成功后熔断关闭')
      } finally { env.cleanup() }
    })
  } finally { Date.now = realNow }
})

test('M-5 冷启动 single-flight：并发 fetchL2/recall 只触发一次 discovery；慢 discovery 下首步受整步预算约束、降级不抛', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m5'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.servicesDelayMs = 30
      const beforeServices = env.fish.calls.filter((c) => c.url.includes('/services')).length
      const pf = env.seam.prefetchContext(sid, '并发发现')
      await pf.promise
      const discovered = env.fish.calls.filter((c) => c.url.includes('/services')).length - beforeServices
      assert.equal(discovered, 1, '同时调用 withBase 的 fetchL2/recall 必须共享同一次 discovery，实测 ' + discovered + ' 次')
      assert.equal(env.fish.count('/api/prompt-fragment'), 1)
      assert.equal(env.fish.count('/api/recall'), 1)
    } finally { env.cleanup() }
  })
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-m5-slow'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      env.fish.state.servicesDelayMs = 500
      const t0 = Date.now()
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '冷启动慢发现' })
      const wall = Date.now() - t0
      assert.equal(dec.kind, 'enter')
      assert.ok(wall < 450, '慢 discovery 不得拖过整步预算，实测墙钟 ' + wall + 'ms')
      assert.ok(volatileText(dec).includes('记忆暂时读不到'), '冷启动超时应诚实降级：' + volatileText(dec))
      assert.ok(env.seam.contextStats.prestepDegraded >= 1)
      env.fish.state.servicesDelayMs = 0
    } finally { env.cleanup() }
  })
})

// ── 6. 回滚 ─────────────────────────────────────────────────────────────────

test('回滚：context.assemblerEnabled=false → 旧路径（旧 volatile 头/实时取数写 stale），stale 回退可用且不产生 prestep_wait_ms', async () => {
  await withTempConfig({ context: { assemblerEnabled: false, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-rollback'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const beforeTimings = await env.h.call('/__lysmor-companion/voice/timings', { method: 'GET' })
      const beforeN = beforeTimings.json.stages.prestep_wait_ms ? beforeTimings.json.stages.prestep_wait_ms.n : 0
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '旧路径一句话' })
      const text = volatileText(dec)
      assert.ok(text.includes('【Lysmor 实时状态 · 只读 volatile（每步刷新，不写入历史人格）】'), '必须走旧 buildVolatileText')
      assert.ok(text.includes('【本轮相关记忆'), '旧路径召回渲染为「本轮相关记忆」')
      assert.ok(text.includes('一起去过海边'))
      assert.equal(env.seam.contextAssembler.stats().liveFetches, 0, '回滚时新装配器不得取数')
      const afterTimings = await env.h.call('/__lysmor-companion/voice/timings', { method: 'GET' })
      const afterN = afterTimings.json.stages.prestep_wait_ms ? afterTimings.json.stages.prestep_wait_ms.n : 0
      assert.equal(afterN, beforeN, '旧路径不记 prestep_wait_ms')
      assert.equal(env.seam.prefetchContext(sid, '旧路径预取'), null, '回滚时预取也停用')
      // 旧路径成功时继续写 stale 供其他消费者
      assert.ok(fs.existsSync(path.join(env.dir, 'cache', 'fragment.json')), '旧路径应写 fragment.json stale')
      assert.ok(fs.existsSync(path.join(env.dir, 'cache', 'recall.json')), '旧路径应写 recall.json stale')
      const saved = JSON.parse(fs.readFileSync(path.join(env.dir, 'cache', 'fragment.json'), 'utf8'))
      assert.equal(saved.payload.ok, true)
    } finally { env.cleanup() }
  })
  await withTempConfig({ context: { assemblerEnabled: false, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-rollback-stale'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-ctxwiring-stale-'))
    fs.mkdirSync(path.join(dir, 'cache'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cache', 'fragment.json'), JSON.stringify({ at: Date.now(), payload: { ok: true, mood: '旧缓存情绪标记', address: '缓存地址' } }), 'utf8')
    fs.writeFileSync(path.join(dir, 'cache', 'recall.json'), JSON.stringify({ at: Date.now(), payload: [{ text: '旧缓存记忆标记', createdAt: '2026-12-16 10:00:00' }] }), 'utf8')
    const failFish = () => Promise.reject(new Error('ECONNREFUSED (ctx rollback stale stub)'))
    const env = await loadPlugin({ dir, store: { [sid]: { bound: true, rational: false } }, fish: failFish })
    try {
      await primeSection(env, sid)
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '旧路失败走 stale' })
      const text = volatileText(dec)
      assert.ok(text.includes('旧缓存情绪标记'), '应回退到 stale fragment：' + text)
      assert.ok(text.includes('旧缓存记忆标记'), '应回退到 stale recall：' + text)
      assert.ok(text.includes('此刻状态取自缓存'), '应注明取自缓存')
      assert.ok(text.includes('实时取数不可用'), '应如实说明实时取数不可用')
      assert.equal(env.seam.contextAssembler.stats().liveFetches, 0)
    } finally { env.cleanup() }
  })
})

// ── 7. 开关默认 / rational / T 不回归 ───────────────────────────────────────

test('config：context 开关默认 true，字符串布尔经 normalizeConfig 归一', () => {
  assert.deepEqual(cfgMod.DEFAULTS.context, { assemblerEnabled: true, prefetchEnabled: true })
  const r = cfgMod.normalizeConfig({ context: { assemblerEnabled: 'false', prefetchEnabled: '0' } })
  assert.equal(r.config.context.assemblerEnabled, false)
  assert.equal(r.config.context.prefetchEnabled, false)
  assert.ok(r.fixes.some((f) => f.key === 'context.assemblerEnabled' && f.from === 'false' && f.to === false))
  assert.ok(r.fixes.some((f) => f.key === 'context.prefetchEnabled' && f.from === '0' && f.to === false))
  const on = cfgMod.normalizeConfig({ context: { assemblerEnabled: 'true' } })
  assert.equal(on.config.context.assemblerEnabled, true)
})

test('rational 仍走旧逻辑：不调 assembler/fetch，只注入理智模式声明与时间锚', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-ctx-rational'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: true } } })
    try {
      await primeSection(env, sid)
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '理智模式测试' })
      const text = volatileText(dec)
      assert.ok(text.includes('当前模式】绝对理智'), text)
      assert.ok(text.includes('【时间锚】'))
      assert.equal(text.includes('一起去过海边'), false)
      assert.equal(env.seam.contextAssembler.stats().liveFetches, 0)
      assert.equal(env.seam.contextStats.prestepCalls, 0)
      assert.equal(env.fish.count('/api/prompt-fragment'), 0)
      assert.equal(env.fish.count('/api/recall'), 0)
    } finally { env.cleanup() }
  })
})

// 精简版 T 宿主（同 m3-wiring 的 O2 形状）：只验证 T pre-step 仍走 buildTalkPreStep。
function makeTalkHost() {
  const sessions = new Map()
  let talkSeq = 0
  function makeTalkAgent(id, parentSession) {
    const events = []
    const toolsScoped = { restrict() { return () => {} } }
    const agent = {
      id,
      session: { id, header: { id, origin: 'side', parentSession }, ownEvents: () => events },
      ctx: { get(name) { return name === 'tools' ? toolsScoped : undefined }, tools: toolsScoped },
      inbox: { nextStep: 0, nextTurn: 0 },
      followup(msg) { events.push({ type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '我在呢' }] } } }) },
      inject() { return true },
      steer() {},
      cancel() {},
    }
    sessions.set(id, agent)
    return agent
  }
  const svc = {
    async create(options) {
      const a = options || {}
      const meta = a.meta || {}
      const id = meta.parentSession === '__lysmor_talk_probe__' ? 'probe-' + (++talkSeq) : 'talk-' + (++talkSeq)
      const agent = makeTalkAgent(id, meta.parentSession)
      return { agent, dispose: async () => { sessions.delete(id) } }
    },
    get(id) { return sessions.get(id) || null },
    list() { return [...sessions.values()].filter((a) => !(a.session && a.session.header && a.session.header.origin === 'side')) },
    searchSessions() { return [] },
  }
  return { svc, sessions }
}

test('T（isTalkActive）仍走 buildTalkPreStep：talk-context 含 TALK_CONTRACT 且 ≤1400，不触发 W assembler', async () => {
  await withTempConfig({ talk: { enabled: true } }, async () => {
    const sid = 's-ctx-talk'
    const host = makeTalkHost()
    const parentEvents = [
      { type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '帮我整理日志' }] } },
      { type: 'assistant/message', data: { turn: 1, message: { role: 'assistant', content: [{ type: 'text', text: '好的' }] } } },
    ]
    const parent = {
      id: sid,
      session: { id: sid, header: { id: sid }, ownEvents: () => parentEvents },
      inbox: { nextStep: 0, nextTurn: 0 },
      steer() {}, followup() {}, inject() {}, cancel() {},
    }
    host.sessions.set(sid, parent)
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } }, services: { agents: host.svc } })
    try {
      const mode = await env.h.call('/__lysmor-companion/voice/session-mode', { method: 'POST', body: { session: sid, mode: 'voice' } })
      assert.equal(mode.status, 200, mode.body)
      const st = await env.h.call('/__lysmor-companion/talk/state', { method: 'GET' })
      const talkSid = st.json.talkSessionId
      assert.ok(typeof talkSid === 'string' && talkSid, 'T 会话应建立：' + st.body)
      const talkAgent = host.sessions.get(talkSid)
      assert.ok(talkAgent)
      const evs = talkAgent.session.ownEvents()
      evs.push({ type: 'user/message', data: { turn: 1, role: 'user', content: [{ type: 'text', text: '今天怎么样' }] } })
      const decision = { kind: 'enter', messages: [{ id: 'orig', role: 'user', content: [{ type: 'text', text: '你好' }] }] }
      await env.h.ctx.emit('agent/pre-step', { agent: talkAgent, turn: 5 }, decision)
      const msgs = decision.messages.filter((m) => m && m.source && m.source.kind === 'plugin:dsh-lysmor-companion/talk-context')
      assert.equal(msgs.length, 1, 'T 应注入 talk-context')
      const text = msgs[0].content[0].text
      assert.ok(text.includes(TALK_CONTRACT), '含 TALK_CONTRACT')
      assert.ok(text.includes('小满'), '含 T persona')
      assert.ok(text.length <= 1400, '≤1400 字，实际 ' + text.length)
      assert.equal(env.seam.contextAssembler.stats().liveFetches, 0, 'T 不得触发 W assembler')
      assert.equal(env.seam.contextStats.prestepCalls, 0)
      assert.equal(env.fish.count('/api/prompt-fragment'), 0)
      assert.equal(env.fish.count('/api/recall'), 0)
    } finally { env.cleanup() }
  })
})


// ── E12/E13：前缀实际发出状态与 volatile entryIds 审计 ─────────────────────

test('E12：sectionMode 记录 emitted/hash/version；非 primary 空串前缀转 primary 后补 L1', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-e12-primary'
    const other = 's-e12-other'
    const env = await loadPlugin({ store: { __primary: other, [other]: { bound: true, rational: false }, [sid]: { bound: true, rational: false } } })
    try {
      const emptyText = await primeSection(env, sid)
      assert.equal(emptyText, '', '非 primary 会话 section 应为空串')
      const sm0 = env.seam.sectionMode.get(sid)
      assert.ok(sm0, 'sectionMode 必须记录取走状态')
      assert.equal(sm0.bound, true)
      assert.equal(sm0.emitted, false, '空前缀不得记为已发出')
      assert.equal(sm0.hash, '')
      assert.equal(typeof sm0.version, 'number')
      // 该会话变为 primary（宿主不会重调 section；前缀仍是空串）
      fs.writeFileSync(path.join(env.dir, 'session-state.json'), JSON.stringify({ __primary: sid, [sid]: { bound: true, rational: false }, [other]: { bound: true, rational: false } }, null, 2), 'utf8')
      await new Promise((r) => setTimeout(r, 20))
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '我现在是主会话了' })
      const text = volatileText(dec)
      const l1 = await env.seam.contextAssembler.getL1(sid)
      assert.ok(l1.text.length > 0)
      assert.ok(text.includes(l1.text), '非 primary→primary 后必须补 L1：' + text.slice(0, 160))
      const row = env.seam.cache.injections.filter((x) => x.kind === 'volatile' && x.session === sid).slice(-1)[0]
      assert.ok(row && row.entryIds.includes('ctx.persona.card') && row.entryIds.includes('rule.companion.usage-rules'), '补 L1 的审计 entryIds 必含 persona/usage-rules：' + JSON.stringify(row && row.entryIds))
      // 已发出非空前缀时记录 emitted/hash/version
      const newText = await primeSection(env, sid)
      assert.ok(newText.length > 0)
      const sm1 = env.seam.sectionMode.get(sid)
      assert.equal(sm1.emitted, true)
      assert.equal(typeof sm1.hash, 'string')
      assert.ok(sm1.hash.length > 0)
      assert.equal(sm1.version, sm0.version)
    } finally { env.cleanup() }
  })
})

test('E13：assembler volatile 审计 entryIds 覆盖实际注入上下文/规则（motion 关闭时也非空）', async () => {
  await withTempConfig({ context: { assemblerEnabled: true, prefetchEnabled: true } }, async () => {
    const sid = 's-e13-assembler'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      const dec = await emitPreStep(env, sid, { turn: 1, step: 1, text: '今天有点累' })
      const row = env.seam.cache.injections.filter((x) => x.kind === 'volatile' && x.session === sid).slice(-1)[0]
      assert.ok(row && Array.isArray(row.entryIds) && row.entryIds.length > 0, 'volatile 审计 entryIds 不得为空')
      for (const id of [
        'ctx.assembler.l2-title.life', 'ctx.assembler.l2-title.relation', 'ctx.assembler.l2-title.moment',
        'ctx.assembler.l2-title.memory', 'ctx.assembler.l2-title.memoryBase',
        'ctx.life.compact', 'ctx.volatile.moment', 'ctx.snapshot.digest',
        'ctx.volatile.fragment', 'ctx.volatile.fragment-time-anchor', 'ctx.memory.digest',
      ]) assert.ok(row.entryIds.includes(id), '缺少注入条目 id ' + id + '，实际 ' + JSON.stringify(row.entryIds))
      assert.equal(row.preview, undefined, '审计不保存正文')
      assert.ok(volatileText(dec).includes('【状态】') && volatileText(dec).includes('【此刻】'))
    } finally { env.cleanup() }
  })
})

test('E13：legacy buildVolatileText 路径与理性模式也汇总实际 entryIds；降级/召回空态有对应 id', async () => {
  await withTempConfig({ context: { assemblerEnabled: false, prefetchEnabled: false } }, async () => {
    const sid = 's-e13-legacy'
    const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
    try {
      await primeSection(env, sid)
      await emitPreStep(env, sid, { turn: 1, step: 1, text: '旧路径' })
      const row = env.seam.cache.injections.filter((x) => x.kind === 'volatile' && x.session === sid).slice(-1)[0]
      assert.ok(row && Array.isArray(row.entryIds) && row.entryIds.length > 0)
      for (const id of ['ctx.volatile.header', 'ctx.volatile.fragment', 'ctx.volatile.fragment-time-anchor', 'ctx.volatile.recall', 'ctx.snapshot.digest', 'ctx.life.digest', 'ctx.memory.digest']) {
        assert.ok(row.entryIds.includes(id), 'legacy 缺少 ' + id + '，实际 ' + JSON.stringify(row.entryIds))
      }
      // 理性模式：时间锚 + 模式行 ids
      const env2 = await loadPlugin({ store: { [sid]: { bound: true, rational: true } } })
      try {
        await primeSection(env2, sid)
        await emitPreStep(env2, sid, { turn: 1, step: 1, text: '理智' })
        const r2 = env2.seam.cache.injections.filter((x) => x.kind === 'volatile' && x.session === sid).slice(-1)[0]
        assert.ok(r2 && r2.entryIds.includes('ctx.rational.time-anchor') && r2.entryIds.includes('ctx.rational.mode-line'), '理性 volatile entryIds 不完整：' + JSON.stringify(r2 && r2.entryIds))
      } finally { env2.cleanup() }
    } finally { env.cleanup() }
  })
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
