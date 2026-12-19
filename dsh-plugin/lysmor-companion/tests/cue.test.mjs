/** P0-3 cue 模型回归：结构化 cue 校验/冷却/让位/legacy 计数 + 插件真实接线。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EventEmitter } from 'node:events'
import { makeFakeCtx } from './helpers/harness.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const libEntry = path.join(here, '..', 'lib', 'index.js')
const mod = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

test('cue 纯函数：校验 / 模板 / 闸门（冷却·让位·过期）/ legacy 判定', async () => {
  const { normalizeCue, cuePrompt, createCueGate, isCueItem } = await mod('cue.js')
  assert.equal(normalizeCue(null).ok, false)
  assert.equal(normalizeCue({ kind: 'nope', facts: ['x'] }).code, 'bad-kind')
  assert.equal(normalizeCue({ kind: 'hungry', facts: [] }).code, 'no-facts')
  const ok = normalizeCue({ kind: 'hungry', facts: ['她饿了', '阿澈 40 分钟没说话'], ttl: 5, urgency: 3 })
  assert.equal(ok.ok, true)
  assert.equal(ok.cue.ttl, 10, 'ttl 夹到下限 10s')
  assert.equal(ok.cue.urgency, 1, 'urgency 夹到 0..1')
  assert.equal(ok.cue.cooldown_key, 'hungry')
  assert.equal(cuePrompt(ok.cue), '（你此刻想主动说一句：她饿了；阿澈 40 分钟没说话。简短，别说破是系统提示。）')
  assert.equal(isCueItem({ kind: 'time', facts: ['a'] }), true)
  assert.equal(isCueItem({ text: '旧文本' }), false)

  let t = 1_000_000
  const gate = createCueGate({ now: () => t })
  const c = { atMs: t, ttl: 300, cooldown_key: 'hungry' }
  assert.equal(gate.check(c, { now: t, turnActive: true }).reason, 'turn-active')
  assert.equal(gate.check(c, { now: t, callActive: true }).reason, 'call-active')
  assert.equal(gate.check(c, { now: t, lastUserAt: t - 5000 }).reason, 'user-just-spoke')
  assert.equal(gate.check(c, { now: t, lastUserAt: t - 60_000 }).ok, true)
  assert.equal(gate.check({ atMs: t - 400_000, ttl: 300, cooldown_key: 'k' }, { now: t }).reason, 'ttl-expired')
  gate.markFired(c, t)
  assert.equal(gate.check(c, { now: t + 1000 }).reason, 'cooldown', '同 cooldown_key 30 分钟内只一次')
  assert.equal(gate.check({ atMs: t, ttl: 300, cooldown_key: 'other' }, { now: t + 1000 }).ok, true, '不同 key 互不阻塞')
  const t2 = t + 31 * 60 * 1000
  assert.equal(gate.check({ atMs: t2, ttl: 300, cooldown_key: 'hungry' }, { now: t2 }).ok, true, '30 分钟后解除')
})

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-cue-'))
  process.env.LYSMOR_COMPANION_DIR = dir
  process.env.LYSMOR_TEST_HOOKS = '1'
  fs.writeFileSync(path.join(dir, 'session-state.json'), JSON.stringify({ __primary: 's1', s1: { bound: true, rational: false } }), 'utf8')
  const delivered = []
  const hot = { followup: (msg) => { delivered.push(msg) } }
  const h = makeFakeCtx({ services: { agents: { get: (sid) => (sid === 's1' ? hot : null) } } })
  const m = await import(pathToFileURL(libEntry).href + '?cue=' + encodeURIComponent(dir) + '-' + Date.now())
  await m.apply(h.ctx)
  const cleanup = () => {
    try { h.dispose() } catch { /* ignore */ }
    delete process.env.LYSMOR_COMPANION_DIR
    delete process.env.LYSMOR_TEST_HOOKS
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return { h, dir, delivered, seam: h.ctx.__lysmorTest, cleanup }
}

test('P0-3：cue 投递由 DSH 会话生成（followup 文本是受控提示），冷却/legacy/非法 计数可见', async () => {
  const { h, delivered, seam, cleanup } = await boot()
  try {
    assert.ok(seam && typeof seam.applyCueItem === 'function', '测试缝应暴露 applyCueItem')
    const r1 = seam.applyCueItem({ seq: 1, kind: 'hungry', facts: ['她饿了'], ttl: 300, at: new Date().toISOString() })
    assert.equal(r1.delivered, 1)
    assert.equal(delivered.length, 1)
    const txt = delivered[0].content[0].text
    assert.match(txt, /你此刻想主动说一句：她饿了/, 'followup 文本必须是受控 cue 提示，不含正文')
    assert.equal(delivered[0].role, 'user')
    assert.equal(seam.cache.cue.fired, 1)
    assert.equal(seam.cache.cue.lastKind, 'hungry')
    // 同 cooldown_key 第二次 → 冷却延后，不再投递
    const r2 = seam.applyCueItem({ seq: 2, kind: 'hungry', facts: ['又饿了'], ttl: 300, at: new Date().toISOString() })
    assert.equal(r2.delivered, 0)
    assert.equal(r2.reason, 'cooldown')
    assert.equal(seam.cache.cue.deferred.cooldown, 1)
    // 不同 cooldown_key → 可投递
    const r3 = seam.applyCueItem({ seq: 3, kind: 'time', facts: ['晚上十点了'], ttl: 300, cooldown_key: 'night', at: new Date().toISOString() })
    assert.equal(r3.delivered, 1)
    // legacy 文本：兼容期照投并计数
    const r4 = seam.applyCueItem({ seq: 4, text: '旧的主动文本' })
    assert.equal(r4.delivered, 1)
    assert.equal(seam.cache.cue.legacy, 1)
    // 非法 cue
    const r5 = seam.applyCueItem({ seq: 5, kind: 'bogus', facts: ['x'] })
    assert.equal(r5.delivered, 0)
    assert.equal(seam.cache.cue.invalid, 1)
    // 路由门禁：非回环/无 Bearer 必 403
    const res = await h.call('/__lysmor-companion/cue', { method: 'POST', body: { kind: 'time', facts: ['x'] } })
    assert.equal(res.status, 403)
  } finally { cleanup() }
})

test('P0-3：冷却状态落盘（重启后不清零）', async () => {
  const { dir, delivered, seam, cleanup } = await boot()
  const at = new Date().toISOString()
  try {
    assert.equal(seam.applyCueItem({ seq: 1, kind: 'lonely', facts: ['她有点孤单'], at }).delivered, 1)
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'cue-state.json'), 'utf8'))
    assert.ok(saved.lastFired.lonely > 0, '冷却时间必须落盘')
  } finally { cleanup() }
})

test('POST /cue 真跑：回环 + Bearer 才通，body 解析必须是对象（活网踩过 bad-json）', async () => {
  const { h, delivered, seam, cleanup } = await boot()
  try {
    const def = h.rec.routes.find((r) => r.kind === 'exact' && r.path === '/__lysmor-companion/cue')
    assert.ok(def, '必须注册 /cue 路由')
    const mkReq = (body, headers, addr) => {
      const req = new EventEmitter()
      req.method = 'POST'
      req.headers = headers || {}
      req.socket = { remoteAddress: addr || '127.0.0.1' }
      setImmediate(() => {
        const payload = typeof body === 'string' ? body : JSON.stringify(body)
        if (payload) req.emit('data', Buffer.from(payload, 'utf8'))
        req.emit('end')
      })
      return req
    }
    const mkRes = () => {
      const res = { status: 0, chunks: [], headers: {} }
      res.writeHead = (code) => { res.status = code; return res }
      res.setHeader = () => {}
      res.write = (c) => { res.chunks.push(Buffer.from(c)); return true }
      res.end = (c) => { if (c) res.chunks.push(Buffer.from(c)); res.ended = true; return res }
      Object.defineProperty(res, 'json', { get: () => { try { return JSON.parse(Buffer.concat(res.chunks).toString('utf8')) } catch { return null } } })
      return res
    }
    const AUTH = { host: '127.0.0.1', authorization: 'Bearer dsh-host-local' }
    // 无 Bearer → 403
    const r403 = mkRes()
    await def.handler(mkReq({ kind: 'time', facts: ['x'] }, { host: '127.0.0.1' }), r403)
    assert.equal(r403.status, 403)
    // 非回环 → 403
    const r403b = mkRes()
    await def.handler(mkReq({ kind: 'time', facts: ['x'] }, AUTH, '10.0.0.9'), r403b)
    assert.equal(r403b.status, 403)
    // 合法 JSON → 200/202 且真的投递（body 必须是对象，不能 JSON.parse('[object Object]')）
    const ok = mkRes()
    await def.handler(mkReq({ kind: 'time', cooldown_key: 'night-nudge', facts: ['现在是凌晨三点'], ttl: 300, at: new Date().toISOString() }, AUTH), ok)
    assert.ok(ok.status === 200 || ok.status === 202, '合法 cue 不该 400，实际 ' + ok.status + ' body=' + JSON.stringify(ok.json))
    assert.equal(ok.json && ok.json.result && ok.json.result.delivered, 1, '合法 cue 必须真的投递到会话')
    assert.equal(delivered.length, 1)
    assert.match(delivered[0].content[0].text, /现在是凌晨三点/)
    // 非法 kind：facts 存在但 kind 不在枚举里 → 计 invalid，不投递（活网调试踩到 'night'）
    const badKind = mkRes()
    await def.handler(mkReq({ kind: 'night', facts: ['x'] }, AUTH), badKind)
    assert.equal(badKind.json.result.delivered, 0, 'bad-kind 必须计入 invalid 且不投递')
    assert.equal(seam.cache.cue.invalid, 1)
    // 空 body → 400
    const r400 = mkRes()
    await def.handler(mkReq('', AUTH), r400)
    assert.equal(r400.status, 400, '空 body 必须 400（不能静默当成空 cue）')
    assert.equal(seam.cache.cue.fired, 1)
  } finally { cleanup() }
})

test('审计高-1：同 cue id 只触发一次（cooldown_key 不同也挡）', async () => {
  const { delivered, seam, cleanup } = await boot()
  try {
    const at = new Date().toISOString()
    const a = seam.applyCueItem({ id: 'same-1', kind: 'time', cooldown_key: 'ka', facts: ['第一次'], ttl: 300, at })
    assert.equal(a.delivered, 1)
    const b = seam.applyCueItem({ id: 'same-1', kind: 'time', cooldown_key: 'kb', facts: ['第二次'], ttl: 300, at })
    assert.equal(b.delivered, 0)
    assert.equal(b.reason, 'duplicate-id', '同 id 第二次必须按 id 判重，不能只靠 cooldown_key')
    assert.equal(seam.cache.cue.duplicate, 1)
    assert.equal(delivered.length, 1)
  } finally { cleanup() }
})

test('审计高-3：turn 进行中不丢弃，进待发队列，turn 结束后补发', async () => {
  const { delivered, seam, cleanup } = await boot()
  try {
    const at = new Date().toISOString()
    seam.turnStarted.set('s1', Date.now())
    const r1 = seam.applyCueItem({ id: 'defer-1', kind: 'time', cooldown_key: 'd1', facts: ['她在忙时的一句话'], ttl: 300, at })
    assert.equal(r1.delivered, 0)
    assert.equal(r1.reason, 'turn-active')
    assert.equal(seam.pendingCues.length, 1, '让位必须进待发队列，不能丢')
    assert.equal(seam.cache.cue.pending, 1)
    seam.turnStarted.delete('s1')
    assert.equal(seam.flushPendingCues(), 1, 'turn 结束后 flush 必须补发')
    assert.equal(seam.pendingCues.length, 0)
    assert.match(delivered[0].content[0].text, /她在忙时的一句话/)
  } finally { cleanup() }
})

test('审计高-2：让位只看用户发言时间，不看最后活动时间', async () => {
  const { seam, cleanup } = await boot()
  try {
    const at = new Date().toISOString()
    // 她自己刚生成过内容（lastActive 被刷新）但用户没说话：不该延后
    seam.lastActive.set('s1', Date.now())
    const r1 = seam.applyCueItem({ id: 'u1', kind: 'time', cooldown_key: 'u1', facts: ['用户没说话'], ttl: 300, at })
    assert.equal(r1.delivered, 1, 'lastActive 不该再参与让位')
    // 用户 5 秒前刚说过话：延后进队列
    seam.lastUserAt.set('s1', Date.now() - 5000)
    const r2 = seam.applyCueItem({ id: 'u2', kind: 'lonely', cooldown_key: 'u2', facts: ['用户刚说完'], ttl: 300, at })
    assert.equal(r2.delivered, 0)
    assert.equal(r2.reason, 'user-just-spoke')
    assert.equal(seam.pendingCues.length, 1)
    // 用户安静下来后补发
    seam.lastUserAt.set('s1', Date.now() - 60000)
    assert.equal(seam.flushPendingCues(), 1)
  } finally { cleanup() }
})

test('审计中-2：显式无主（__primary=""）时拒绝投递（不再按 lastActive 猜一个会话）', async () => {
  const { seam, cleanup } = await boot()
  try {
    fs.writeFileSync(path.join(process.env.LYSMOR_COMPANION_DIR, 'session-state.json'), JSON.stringify({ __primary: '', s1: { bound: true, rational: false } }), 'utf8')
    const at = new Date().toISOString()
    const r = seam.applyCueItem({ id: 'np-1', kind: 'time', cooldown_key: 'np', facts: ['没有 primary'], ttl: 300, at })
    assert.equal(r.delivered, 0)
    assert.equal(r.reason, 'no-primary')
    assert.equal(seam.cache.cue.lastReason, 'no-primary')
  } finally { cleanup() }
})
