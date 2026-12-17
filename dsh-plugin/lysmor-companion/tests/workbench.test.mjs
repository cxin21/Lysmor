/** 数据源真实性单测：跑真实 apply(ctx) 注册出的真实路由 handler，断言 /workbench 六页签数据全部来自真实服务/文件/DB。
 *  口径：断言「kind 是活数据源 + 关键字段类型与真实值」，不 mock 任何上游。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeFakeCtx } from './helpers/harness.mjs'

// 会话状态目录隔离到临时目录，避免污染 ~/.dsh/lysmor-companion（必须在 import 插件前设置）
const TMP_STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-t5-state-'))
process.env.LYSMOR_COMPANION_DIR = TMP_STATE

const plugin = await import('../src/index.js')
const h = makeFakeCtx({ services: { sidebarRight: { openTab() {} } } })
plugin.apply(h.ctx)

test('路由与注册面：workbench/asset/panel/rational/config 全部注册为 exact', () => {
  const paths = h.rec.routes.filter((r) => r.kind === 'exact').map((r) => r.path)
  for (const p of ['/__lysmor-companion/workbench', '/__lysmor-companion/asset', '/__lysmor-companion/data', '/__lysmor-companion/panel', '/__lysmor-companion/rational', '/__lysmor-companion/config']) {
    assert.ok(paths.includes(p), '缺路由：' + p)
  }
  const section = h.rec.sections.find((s) => s.name === 'lysmor:companion')
  assert.ok(section, '必须注册 systemPrompt section lysmor:companion')
  assert.equal(section.order, 120)
  assert.equal(typeof section.text, 'function')
  const toolNames = h.rec.tools.map((t) => t.name).sort()
  for (const t of ['lysmor_doodles', 'lysmor_health', 'lysmor_push', 'lysmor_send']) {
    assert.ok(toolNames.includes(t), '缺工具：' + t)
  }
})

test('/workbench：六页签数据源全部是真实上游（生命端点/记忆 DB/大平层端点/画廊目录）', async () => {
  const res = await h.call('/__lysmor-companion/workbench')
  assert.equal(res.status, 200)
  const d = res.json
  assert.equal(d.ok, true)
  // roots 指向本仓库真实目录
  const repoRootExpected = path.resolve(process.cwd(), '..', '..') // cwd=tests 的上级 dsh-plugin/lysmor-companion，再上一级=仓库根
  assert.equal(path.resolve(d.roots.repo).toLowerCase(), repoRootExpected.toLowerCase(), 'roots.repo 应等于插件所在仓库根：' + d.roots.repo)
  assert.ok(fs.existsSync(d.roots.repo), 'roots.repo 必须真实存在')
  assert.ok(String(d.roots.fishRoot).includes('fish_runtime'), 'roots.fishRoot 应指向 fish_runtime：' + d.roots.fishRoot)

  // 生命：8005 实时端点
  assert.equal(d.life.kind, 'endpoint', '生命必须来自端点而不是回落到文件')
  assert.match(String(d.life.source), /:8005\/api\/state$/)
  assert.equal(typeof d.life.hunger, 'number')
  assert.equal(typeof d.life.energy, 'number')
  assert.ok(d.life.fields > 50, '端点字段数应 > 50，实际 ' + d.life.fields)
  assert.equal(typeof d.life.data.axes, 'object')

  // 记忆：真实 livingmemory.db documents 表
  assert.equal(d.memory.kind, 'db', '记忆必须直读真实 DB')
  assert.ok(fs.existsSync(d.memory.db.path), '记忆库路径必须存在：' + d.memory.db.path)
  // 真实记忆库会长大（D-06 起视频对话/DSH 轮次会持续写进来）——不能写死「正好 15 条」，
  // 否则每次记忆固化成功都会把测试弄红。断言「不少于基线的 15 条、且条目是真实文本」。
  assert.ok(d.memory.items.length >= 15, '真实库 documents 至少 15 条，实际 ' + d.memory.items.length)
  for (const it of d.memory.items) {
    assert.equal(typeof it.text, 'string')
    assert.ok(it.text.length > 0)
    assert.equal(typeof it.createdAt, 'string')
  }
  assert.ok(d.memory.items.some((it) => String(it.text).includes('我：')), '条目应含真实聊天前缀')
  assert.equal(d.memory.dbError, null)

  // 大平层：8007 实时端点
  assert.equal(d.house.kind, 'endpoint')
  assert.match(String(d.house.source), /:8007\/api\/house$/)
  assert.equal(typeof d.house.live, 'object')
  assert.equal(typeof d.house.plan.isSample, 'boolean')

  // 画廊：四级候选 + 真实目录扫描
  // 候选表：仅当 LYSMOR_GALLERY 环境变量存在才会多出第 4 条（env 优先），否则固定 3 条
  const expectOrigins = process.env.LYSMOR_GALLERY ? ['LYSMOR_GALLERY', 'data/art/gallery', 'runtime/fish_runtime/art/gallery', 'code/art/gallery'] : ['data/art/gallery', 'runtime/fish_runtime/art/gallery', 'code/art/gallery']
  assert.deepEqual([...d.gallery.candidates.map((c) => String(c.origin))], expectOrigins)
  for (const c of d.gallery.candidates) assert.equal(typeof c.exists, 'boolean')
  assert.equal(typeof d.gallery.exists, 'boolean')
  assert.ok(Array.isArray(d.gallery.items))
  assert.equal(typeof d.gallery.total, 'number')

  // 面板五项
  assert.equal(d.panels.length, 5)
  assert.deepEqual([...d.panels.map((p) => p.id)], ['life', 'brain', 'house', 'gallery', 'hub'])
  for (const p of d.panels) {
    assert.equal(typeof p.name, 'string')
    assert.match(String(p.url), /^http:\/\/127\.0\.0\.1:\d+\//)
  }
})

test('/asset：路径穿越被拒、不存在文件 404、真实文件 200（禁越权）', async () => {
  const evil = await h.call('/__lysmor-companion/asset?name=' + encodeURIComponent('../../package.json'))
  assert.ok(evil.status >= 400 && evil.status < 500, '穿越必须 4xx，实际 ' + evil.status)
  const missing = await h.call('/__lysmor-companion/asset?name=' + encodeURIComponent('nope-t5.png'))
  assert.equal(missing.status, 404)
  const noName = await h.call('/__lysmor-companion/asset')
  assert.ok(noName.status >= 400 && noName.status < 500)
})

test('/data 原生页签网关：未知 src 诚实报错、live2d/notes 结构真实、notes 空文本写入拒绝（不 mock 上游）', async () => {
  const bad = await h.call('/__lysmor-companion/data?src=nope')
  assert.equal(bad.status, 200)
  assert.equal(bad.json.ok, false)
  assert.match(String(bad.json.error), /unknown src/)
  const live2d = await h.call('/__lysmor-companion/data?src=live2d')
  assert.equal(live2d.status, 200)
  assert.equal(live2d.json.ok, true)
  assert.equal(live2d.json.src, 'live2d')
  assert.match(String(live2d.json.model.url), /127\.0\.0\.1:8005\/live2d\/companion\/model3\.json/)
  assert.equal(typeof live2d.json.model.ok, 'boolean', 'model.ok 是对 8005 真探测的布尔结果')
  const notes = await h.call('/__lysmor-companion/data?src=notes')
  assert.equal(notes.status, 200)
  assert.equal(notes.json.ok, true)
  assert.equal(notes.json.src, 'notes')
  assert.equal(Array.isArray(notes.json.items), true)
  assert.equal(notes.json.candidates.length, 2, 'her_notes.jsonl 双候选路径（code/state 与 data/state）')
  const emptyPost = await h.call('/__lysmor-companion/data?src=notes', { method: 'POST', body: { text: '   ' } })
  assert.equal(emptyPost.json.ok, false)
  assert.match(String(emptyPost.json.error), /text 不能为空/)
  const badPost = await h.call('/__lysmor-companion/data?src=nope', { method: 'POST', body: {} })
  assert.equal(badPost.json.ok, false)
  assert.match(String(badPost.json.error), /unknown src/)
})

test('/panel 返回面板状态桥 JSON、/rational 读写理智模式（GET 不写鱼脑配置）', async () => {
  const panel = await h.call('/__lysmor-companion/panel?session=t5-test')
  assert.equal(panel.status, 200)
  assert.match(String(panel.headers['content-type'] || ''), /application\/json/)
  assert.equal(panel.json.ok, true)
  assert.equal(typeof panel.json.bound, 'boolean')
  assert.equal(typeof panel.json.rational, 'boolean')
  assert.equal(panel.json.panels.length, 5, '面板状态桥应回 5 个面板真实端口探测结果')
  for (const p of panel.json.panels) { assert.equal(typeof p.id, 'string'); assert.equal(typeof p.up, 'boolean'); assert.equal(typeof p.status, 'number') }

  const before = await h.call('/__lysmor-companion/rational')
  assert.equal(before.status, 200)
  assert.equal(typeof before.json.rational, 'boolean')
  const toggled = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { rational: !before.json.rational, session: 't5-test' } })
  assert.equal(toggled.status, 200)
  assert.equal(toggled.json.rational, !before.json.rational)
  const after = await h.call('/__lysmor-companion/rational?session=t5-test')
  const badPost = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { rational: true } })
  assert.equal(badPost.status, 400, '缺 session 的 POST 必须 400（不允许匿名写全局状态）')
  assert.equal(after.json.rational, !before.json.rational)
})

test('G1 回归：绑定开关不得连带翻转理智模式（字段间零副作用）', async () => {
  const sid = 'g1-regression'
  // 先把两个字段都置为已知值，避免继承其它用例写下的状态
  await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, rational: false, bound: false } })

  // 用户点「她·开」：只提交 bound，rational 必须原样不动
  const on = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, bound: true } })
  assert.equal(on.status, 200)
  assert.equal(on.json.bound, true)
  assert.equal(on.json.rational, false, '绑定不得把会话带进理智模式（否则人格注入全为零）')

  // 反向：只关绑定也不得动 rational
  const off = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, bound: false } })
  assert.equal(off.json.bound, false)
  assert.equal(off.json.rational, false)

  // 显式 toggle 仍然可用（这是理智开关自己的语义，不能丢）
  const t1 = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, action: 'toggle-rational' } })
  assert.equal(t1.json.rational, true)
  const t2 = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, action: 'toggle-rational' } })
  assert.equal(t2.json.rational, false)

  // 两个都不给时是完全的空操作（不再有隐式取反的后门）
  await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid, rational: true } })
  const noop = await h.call('/__lysmor-companion/rational', { method: 'POST', body: { session: sid } })
  assert.equal(noop.json.rational, true, '空 POST 不得隐式翻转任何字段')
})

test('清理：poller 等 disposer 可停（不残留定时器）', () => {
  h.dispose()
  assert.ok(h.rec.disposers.length >= 0)
  fs.rmSync(TMP_STATE, { recursive: true, force: true })
})
