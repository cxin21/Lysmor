/** E-13 回归：lysmor_push 的 since 语义 + 轮询首轮「游标只读 last、不回放历史 items」。
 *  隔离纪律（本文件被 tests/index.js 聚合进同一进程）：
 *   - 不在 import 期改 env / globalThis.fetch；每个用例自己 boot 一份实例、finally 还原；
 *   - 发现端口用 FISH_STANDALONE_PORT（discoverEndpoint 运行时读取），不依赖 config.json 单例；
 *   - 轮询间隔由 lib/config.js 的 loadConfig() 运行时派生，不写死。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'
import { loadConfig } from '../lib/config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')
const PORT = '18791'

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-e13-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  process.env.FISH_STANDALONE_PORT = PORT
  const mod = await import(pathToFileURL(libEntry).href + '?e13=' + encodeURIComponent(dir) + '-' + Date.now())
  const h = makeFakeCtx()
  await mod.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    delete process.env.FISH_STANDALONE_PORT
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { h, dir, cleanup }
}

function installFetch(fetchCalls) {
  const oldFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    const u = String(url)
    fetchCalls.push(u)
    const j = (obj) => ({ ok: true, status: 200, json: async () => obj })
    if (u === 'http://127.0.0.1:' + PORT + '/api/health') return j({ ok: true, mode: 'standalone' })
    if (u.startsWith('http://127.0.0.1:' + PORT + '/api/push')) {
      const since = Number(new URL(u).searchParams.get('since') || 0)
      if (since <= 0) return j({ items: [{ seq: 1, text: '旧A' }, { seq: 2, text: '旧B' }], last: 2 })
      if (since === 5) return j({ items: [{ seq: 6, text: '新消息' }], last: 6 })
      return j({ items: [], last: 2 })
    }
    return j({ ok: true })
  }
  return () => { globalThis.fetch = oldFetch }
}

test('E-13：lysmor_push 的 since 语义（0/缺省只初始化到 last 不回放；since>0 只取增量）', async () => {
  const fetchCalls = []
  const restoreFetch = installFetch(fetchCalls)
  const { h, cleanup } = await boot()
  try {
    const tool = h.rec.tools.find((t) => t.name === 'lysmor_push')
    assert.ok(tool, '必须注册 lymor_push')
    const init = await tool.execute({ since: 0 })
    assert.match(String(init), /已初始化/, 'since=0 必须只初始化')
    assert.match(String(init), /seq=2/, '初始化游标必须是鱼脑返回的 last=2')
    assert.equal(String(init).includes('旧A'), false, 'since=0 不得回放历史 items')
    const dflt = await tool.execute({})
    assert.match(String(dflt), /已初始化/, '缺省 since 与 0 同义：只初始化')
    const inc = await tool.execute({ since: 5 })
    assert.match(String(inc), /\[6\] 新消息/, 'since>0 只返回增量')
    const none = await tool.execute({ since: 2 })
    assert.match(String(none), /\(无新推送\)/)
    assert.ok(fetchCalls.some((u) => u.startsWith('http://127.0.0.1:' + PORT + '/api/push?since=5')), '增量请求必须带 since=5')
  } finally { restoreFetch(); cleanup() }
})

test('E-13：轮询首轮只读 r.last 落盘游标，不消费历史 items（cache.push 为空）', async () => {
  const fetchCalls = []
  const restoreFetch = installFetch(fetchCalls)
  const { h, dir, cleanup } = await boot()
  try {
    const cfg = loadConfig()
    const interval = Math.min(60000, Math.max(2000, Number(cfg.proactive && cfg.proactive.pollMs) || 6000))
    const cursorFile = path.join(dir, 'push-cursor.json')
    const deadline = Date.now() + interval + 8000 // 等至少一次 tick 落盘
    while (!fs.existsSync(cursorFile) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100))
    assert.ok(fs.existsSync(cursorFile), '首轮轮询必须把游标落盘（interval=' + interval + 'ms），fetchCalls=' + fetchCalls.join(' , '))
    const cur = JSON.parse(fs.readFileSync(cursorFile, 'utf8'))
    assert.equal(cur.cursor, 2, '首轮只初始化到 r.last=2（不得消费 items 推进）')
    const res = await h.call('/__lysmor-companion/panel')
    const body = res.json
    assert.equal(body.ok, true)
    assert.equal(body.pushCursor, 2, '/panel 应暴露当前轮询游标（2）')
    assert.equal(Array.isArray(body.push) ? body.push.length : -1, 0, '首轮初始化不得把历史 items 灌进 cache.push')
  } finally { restoreFetch(); cleanup() }
})