/** E-18：/studio 其余视图的运行时回归（真加载 src/index.js → 真 apply → 真调路由 handler）。
 *  选的是当前零测试覆盖、且含真实分支逻辑的视图：
 *   - view=persona：宿主实际取走的 section（taken）与现算文本的 drift 判定（E-02 观测面）；
 *   - view=node / 未知 view：视图路由的分支与错误路径（不静默成功）；
 *   - view=system：按 loadConfig() 的端口/路径聚合 fish 与 hub，并回传自洽的真实路径。
 *
 *  隔离纪律（重要）：本文件会被 tests/index.js 聚合进**同一个进程**，所以
 *   1) 不在 import 期改 process.env / globalThis.fetch（那会污染整条套件）；
 *   2) 每个用例自己建临时目录、自己 boot 一份插件实例、finally 里还原；
 *   3) 期望值从插件自己用的 loadConfig() 派生，不写死端口（配置是进程级单例）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { loadConfig } from '../src/config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const srcEntry = path.join(here, '..', 'src', 'index.js')

/** 每个用例一份隔离实例：临时状态目录 + 唯一 query（重新求值模块级 STATE_DIR）。 */
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e18-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1' // 跳过启动自愈：绝不让测试改真实鱼脑 llm_config
  const mod = await import(pathToFileURL(srcEntry).href + '?e18=' + encodeURIComponent(dir) + '-' + Date.now())
  const h = makeFakeCtx({ services: { agents: { get: () => null } } })
  await mod.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { h, dir, cleanup }
}

test('E-18/E-02：view=persona 区分宿主实际取走的 section 与现算文本，开关翻转后 drift=true', async () => {
  const { h, cleanup } = await boot()
  try {
    const sid = 'e18-persona'
    const sectionDef = h.rec.sections.find((s) => s.name === 'lysmor:companion')
    assert.ok(sectionDef, '必须注册 systemPrompt section lysmor:companion')
    const bound = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, bound: true, rational: false } })
    assert.equal(bound.json.bound, true)
    // 宿主取一次 section：这一版就是被冻结的那份
    const taken = sectionDef.text({ agent: { session: { id: sid } } })
    assert.ok(String(taken).length > 0, '已绑定非理智会话的 section 必须非空')
    let res = await h.call('/__lysmor-companion/studio?view=persona&session=' + sid)
    assert.equal(res.status, 200)
    assert.equal(res.json.ok, true)
    assert.ok(res.json.section.taken, '必须回传宿主实际取走的那份（taken），否则界面会把现算当已注入')
    assert.equal(res.json.section.taken.hash, res.json.section.hash, 'store 未变时现算指纹应等于取走那份')
    assert.equal(res.json.section.drift, false, '未漂移时 drift 必须 false')
    assert.equal(res.json.section.text, taken, 'view=persona 的现算文本应与宿主取走的文本一致')
    // 中途开理智：前缀仍是旧版人格卡，现算变成 RATIONAL_PROMPT → 必须标出漂移
    await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, rational: true } })
    res = await h.call('/__lysmor-companion/studio?view=persona&session=' + sid)
    assert.equal(res.json.rational, true)
    assert.notEqual(res.json.section.hash, res.json.section.taken.hash)
    assert.equal(res.json.section.drift, true, '中途切理智后前缀与现算不一致，drift 必须为 true')
  } finally { cleanup() }
})

test('E-18：view=node 缺 id 如实报错、未知 view 不静默成功；已删除的 /persona 别名不再注册', async () => {
  const { h, cleanup } = await boot()
  try {
    const noId = await h.call('/__lysmor-companion/studio?view=node')
    assert.equal(noId.status, 200)
    assert.equal(noId.json.ok, false)
    assert.match(String(noId.json.error), /id required/)
    const unknown = await h.call('/__lysmor-companion/studio?view=not-a-view')
    assert.equal(unknown.status, 200)
    assert.equal(unknown.json.ok, false)
    assert.match(String(unknown.json.error), /unknown view: not-a-view/)
    assert.equal(h.rec.routes.some((r) => r.path === '/__lysmor-companion/persona'), false, 'E-12：/persona 别名已删除')
    assert.equal(h.rec.routes.some((r) => r.path === '/__lysmor-companion/studio'), true, '主数据路由 /studio 必须在')
  } finally { cleanup() }
})

test('E-18：view=system 按配置端口聚合鱼脑/hub 状态并回传自洽的真实路径', async () => {
  const { h, cleanup } = await boot()
  const oldFetch = globalThis.fetch
  const fetchCalls = []
  try {
    const cfg = loadConfig() // 与插件同一份配置单例：断言从它派生，不写死端口
    const fishPort = Number(cfg.bridge && cfg.bridge.port) || 8791
    const hubPort = Number(cfg.panels && cfg.panels.hub) || 8009
    globalThis.fetch = async (url) => {
      const u = String(url)
      fetchCalls.push(u)
      const j = (obj) => ({ ok: true, status: 200, json: async () => obj })
      if (u === 'http://127.0.0.1:' + fishPort + '/api/health') return j({ ok: true, mode: 'standalone' })
      return j({ ok: true })
    }
    const res = await h.call('/__lysmor-companion/studio?view=system')
    assert.equal(res.status, 200)
    const d = res.json
    assert.equal(d.ok, true)
    assert.equal(d.view, 'system')
    assert.ok(fetchCalls.includes('http://127.0.0.1:' + fishPort + '/api/health'), '鱼脑必须按 config bridge.port 取 health，实际请求：' + fetchCalls.join(' , '))
    assert.ok(fetchCalls.some((u) => u.startsWith('http://127.0.0.1:' + hubPort + '/api/status')), 'hub 必须按 config panels.hub 取 status')
    assert.equal(d.fish.health.ok, true)
    assert.equal(d.fish.health.data.mode, 'standalone')
    assert.equal(d.hub.status.ok, true)
    // 路径自洽：repo 必须是 fishRoot 的上两级（repoRootOf 的真实语义）
    assert.equal(path.resolve(d.paths.repo).toLowerCase(), path.resolve(d.paths.fishRoot, '..', '..').toLowerCase())
    assert.equal(path.resolve(d.paths.fishRoot).toLowerCase(), path.resolve(cfg.bridge.fishRuntimeDir).toLowerCase())
  } finally {
    globalThis.fetch = oldFetch
    cleanup()
  }
})