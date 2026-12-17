/** P0-8 对齐 OpenAI Realtime：打断后下一轮一次性告知她只念到哪（不改历史）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')

test('打断后 interruptNote 一次性生成「只念到 X 秒」，第二次为空；/interrupt 写入 played_ms', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-int-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: 's1', s1: { bound: true, rational: false } }), 'utf8')
  const h = makeFakeCtx({ services: { agents: { get: () => null } } })
  const m = await import(pathToFileURL(libEntry).href + '?int=' + encodeURIComponent(dir) + '-' + Date.now())
  await m.apply(h.ctx)
  try {
    const seam = h.ctx.__lysmorTest
    assert.ok(seam && seam.interruptNote && seam.lastInterrupt, '测试缝应暴露 interruptNote / lastInterrupt')
    assert.equal(seam.interruptNote('s1'), '', '没被打断过时必须为空')
    const res = await h.call('/__lysmor-companion/interrupt', { method: 'POST', body: { session: 's1', played_ms: 4200 } })
    assert.equal(res.status, 200)
    assert.equal(res.json.played_ms, 4200)
    assert.ok(seam.lastInterrupt.has('s1'), '/interrupt 必须登记本次打断')
    const note = seam.interruptNote('s1')
    assert.match(note, /【上一轮只念到 4\.2 秒】/)
    assert.match(note, /不要假设对方听见了全部/)
    assert.equal(seam.interruptNote('s1'), '', '只对她下一轮说一次，不能每轮重复')
  } finally {
    try { h.dispose() } catch { /* ignore */ }
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
