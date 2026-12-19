/** 社交快照 -> DSH agent/pre-step 易变注入接线测试（assembler 新路径 + 旧 buildVolatileText 路径）。
 *  全部使用临时目录：配置、会话状态、社交快照都在 os.tmpdir()，绝不写仓库真实 data/。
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
const FIX = path.join(here, 'fixtures', 'social')
const srcIndex = path.join(SRC, 'index.js')

const __prevSocialDir = process.env.LYSMOR_COMPANION_DIR
if (!__prevSocialDir) {
  process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-wiring-config-'))
}
const cfgMod = await import(pathToFileURL(path.join(SRC, 'config.js')).href)
if (__prevSocialDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
else process.env.LYSMOR_COMPANION_DIR = __prevSocialDir
const SHARED_CONFIG_PATH = cfgMod.CONFIG_PATH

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

function makeFishFetch() {
  const calls = []
  const json = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
  const fetch = async (url) => {
    const u = String(url)
    calls.push({ url: u })
    if (u.includes('/chat/completions')) return json({ choices: [{ message: { content: '嗯' } }] })
    if (u.includes('/services')) return json({ services: [] })
    if (u.includes('/api/health')) return json({ ok: true, mode: 'standalone' })
    if (u.includes('/api/prompt-fragment')) {
      return json({ ok: true, mood: '平静', address: '阿澈', activity: '在桌前', now: { iso: '2026-12-18 10:00', weekday: '五' }, format: '说话简短' })
    }
    if (u.includes('/api/recall')) return json({ ok: true, items: [{ text: '一起去过海边', score: 1, createdAt: '2026-12-17 10:00:00' }] })
    return json({ ok: true, mode: 'standalone' })
  }
  fetch.calls = calls
  return fetch
}

let loadSeq = 0
async function loadPlugin(opts) {
  const o = opts || {}
  const prevDir = process.env.LYSMOR_COMPANION_DIR
  const prevHooks = process.env.LYSMOR_TEST_HOOKS
  const dir = o.dir || fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-wiring-state-'))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify(withExplicitPrimary(o.store), null, 2), 'utf8')
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  const oldFetch = globalThis.fetch
  const fish = makeFishFetch()
  globalThis.fetch = fish
  const h = makeFakeCtx()
  installOn(h.ctx)
  const mod = await import(pathToFileURL(srcIndex).href + '?socialw=' + (++loadSeq) + '-' + encodeURIComponent(dir))
  await mod.apply(h.ctx)
  const seam = h.ctx.__lysmorTest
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

function volatileText(decision) {
  return (decision.messages || [])
    .filter((m) => m && m.source && m.source.kind === 'plugin:dsh-lysmor-companion/volatile')
    .map((m) => m.content.map((c) => c.text || '').join('\n')).join('\n')
}

test('DSH pre-step：assembler 新路径与旧路径都把社交快照的 people 段拼进易变注入', async () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-wiring-repo-'))
  const fishRuntime = path.join(repo, 'runtime', 'fish_runtime')
  fs.mkdirSync(fishRuntime, { recursive: true })
  const socialDir = path.join(repo, 'data', 'state', 'social')
  fs.mkdirSync(socialDir, { recursive: true })
  const snapshot = JSON.parse(fs.readFileSync(path.join(FIX, 'learned-proposals.json'), 'utf8'))
  fs.writeFileSync(path.join(socialDir, 'snapshot.json'), JSON.stringify(snapshot, null, 2), 'utf8')
  try {
    for (const assemblerEnabled of [true, false]) {
      await withTempConfig({ context: { assemblerEnabled, prefetchEnabled: assemblerEnabled }, bridge: { fishRuntimeDir: fishRuntime } }, async () => {
        const sid = 's-social-wiring-' + (assemblerEnabled ? 'assembler' : 'legacy')
        const env = await loadPlugin({ store: { [sid]: { bound: true, rational: false } } })
        try {
          const decision = { kind: 'enter', messages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: '今天遇到小林了，聊了很久' }] }] }
          const payload = { agent: { session: { id: sid } }, turn: 1, step: 1 }
          await env.h.ctx.emit('agent/pre-step', payload, decision)
          const text = volatileText(decision)
          assert.ok(text.length > 0, 'pre-step 必须注入 volatile：' + (assemblerEnabled ? 'assembler' : 'legacy'))
          assert.ok(text.includes('【相关人物'), 'volatile 必须包含 people 段：\n' + text)
          assert.ok(text.includes('这是阿澈，我的家人'), '预置 intro 必须进入注入：\n' + text)
          assert.ok(text.includes('小林'), '本句提到的人必须按需进入注入：\n' + text)
          assert.ok(text.includes('她的认识'), 'learned 标记必须保留：\n' + text)
          assert.equal(/爸爸|老爸/.test(text), false, '注入不得回退旧称呼：\n' + text)
          assert.equal(text.includes('恋人'), false, 'proposed 不得当作事实注入：\n' + text)
          assert.equal(text.includes('老周'), false, '无关人物不得泄露：\n' + text)
        } finally { env.cleanup() }
      })
    }
  } finally { fs.rmSync(repo, { recursive: true, force: true }) }
})

/** 测试夹具显式迁移：无 __primary 时按确定性选举写回首个 bound 会话（与用户显式认领后的状态一致）。 */
function withExplicitPrimary(store) {
  const s = JSON.parse(JSON.stringify(store || {}))
  syncStatePrimary(s)
  return s
}
