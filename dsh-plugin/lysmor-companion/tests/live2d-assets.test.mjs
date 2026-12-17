/** Live2D 形象资源从插件同源路由提供（不依赖视频服务）。 */
import test from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

process.env.LYSMOR_TEST_HOOKS = '1'
if (!process.env.LYSMOR_COMPANION_DIR) process.env.LYSMOR_COMPANION_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-l2d-'))
const here = path.dirname(fileURLToPath(import.meta.url))
const libEntry = path.join(here, '..', 'lib', 'index.js')

function makeCtx(routes) {
  const disposers = []
  const ctx = {
    get: () => null,
    console: { info() {}, warn() {}, error() {}, debug() {} },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    on: () => {},
    effect: (fn) => { try { const d = fn(); if (typeof d === 'function') disposers.push(d) } catch { /* ignore */ } },
    inject: (deps, cb) => { if (Array.isArray(deps) && deps.includes('webServer')) cb(ctx) },
    systemPrompt: { section: () => {} },
    tools: { register: () => {} },
    commands: { register: () => {} },
    connection: {},
    dispose: () => { for (const fn of disposers.splice(0)) { try { fn() } catch { /* ignore */ } } },
  }
  ctx.webServer = {
    origin: 'http://127.0.0.1:59997',
    register: (def) => { routes.set(def.path, def); return () => {} },
    registerUpgrade: () => {},
  }
  return ctx
}

async function get(routes, pathname) {
  const def = routes.get('/__lysmor-companion/live2d')
  assert.ok(def, '必须注册 /__lysmor-companion/live2d 路由')
  assert.equal(def.kind, 'prefix')
  const res = { statusCode: 0, headers: {}, writeHead(c, h) { this.statusCode = c; Object.assign(this.headers, h || {}) }, end(b) { this.body = b } }
  await def.handler({ method: 'GET', url: pathname, headers: {} }, res)
  return res
}

test('Live2D 资源路由：模型/运行时文件可取，越界与缺失必须如实拒绝', async (t) => {
  const routes = new Map()
  const ctx = makeCtx(routes)
  t.after(() => ctx.dispose())
  const mod = await import(pathToFileURL(libEntry).href + '?v=l2d-' + Date.now())
  await mod.apply(ctx)
  const m3 = await get(routes, '/__lysmor-companion/live2d/model/c_0120.model3.json')
  assert.equal(m3.statusCode, 200, String(m3.body).slice(0, 200))
  assert.match(String(m3.headers['content-type']), /application\/json/)
  const model = JSON.parse(String(m3.body))
  assert.ok(model.FileReferences && model.FileReferences.Moc, 'model3.json 必须能解析')
  // model3.json 引用的每个文件都必须在路由下真实可读（不是只放了个清单）
  const refs = [model.FileReferences.Moc, ...model.FileReferences.Textures, model.FileReferences.Physics, model.FileReferences.DisplayInfo]
  for (const rel of refs) {
    const r = await get(routes, '/__lysmor-companion/live2d/model/' + rel)
    assert.equal(r.statusCode, 200, '缺文件：' + rel)
    assert.ok(r.body && r.body.length > 0)
  }
  for (const lib of ['live2dcubismcore.min.js', 'pixi.min.js', 'index.min.js', 'cubism4.min.js']) {
    const r = await get(routes, '/__lysmor-companion/live2d/lib/' + lib)
    assert.equal(r.statusCode, 200, '缺运行时：' + lib)
    assert.match(String(r.headers['content-type']), /javascript/)
  }
  const miss = await get(routes, '/__lysmor-companion/live2d/model/nope.json')
  assert.equal(miss.statusCode, 404)
  const bad = await get(routes, '/__lysmor-companion/live2d/..%2f..%2fpackage.json')
  assert.ok(bad.statusCode === 403 || bad.statusCode === 404, '越界路径不得返回 200，实际 ' + bad.statusCode)
})