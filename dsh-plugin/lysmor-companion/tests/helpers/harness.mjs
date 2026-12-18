/** 宿主 ctx 的线下替身：只模拟 index.js 实际用到的能力面（systemPrompt/commands/tools/effect/inject/webServer/console/get）。
 *  用途：让 tests 能直接调用真实 apply(ctx) 注册出来的真实路由 handler，而不是复刻一份 HTTP 逻辑。
 */
import { EventEmitter } from 'node:events'

export function makeFakeCtx(opts = {}) {
  const rec = { sections: [], commands: [], tools: [], routes: [], injects: [], disposers: [], logs: [], llmCalls: [], listeners: new Map() }
  const disposers = rec.disposers

  const effect = (cb, label) => {
    let d
    try { d = cb() } catch (e) { rec.logs.push('effect-failed:' + label + ':' + (e && e.message)) }
    if (typeof d === 'function') disposers.push(d)
    return () => { if (typeof d === 'function') d() }
  }

  const webCtx = {
    effect,
    webServer: { register(def) { rec.routes.push(def); return () => {} } },
  }

  const ctx = {
    // M4-3 M-4：仅线下替身显式携带的内部标志（不是生产可命中的 env 分支）；真实宿主 ctx 没有该字段。
    __lysmorTestHooks: process.env.LYSMOR_TEST_HOOKS === '1',
    console: { info() {}, warn() {}, error() {}, debug() {}, log() {} },
    logger: { info() {}, warn() {}, error() {} },
    systemPrompt: { section(def) { rec.sections.push(def); return () => {} } },
    commands: { register(def) { rec.commands.push(def); return () => {} } },
    tools: { register(def) { rec.tools.push(def); return () => {} } },
    on(name, fn) { if (!rec.listeners.has(name)) rec.listeners.set(name, []); rec.listeners.get(name).push(fn) },
    effect,
    inject(names, fn) {
      rec.injects.push(names)
      if (names.includes('webServer')) fn(webCtx)
      if (names.includes('sidebarRight')) fn({ sidebarRight: { openTab() {} } })
    },
    get(name) { return (opts.services || {})[name] || null },
    credentials: opts.credentials,
    connection: opts.connection,
    llm: opts.llm || null,
  }

  const makeRes = () => {
    const res = {
      status: 0, headers: {}, chunks: [], ended: false,
      writeHead(status, headers) { res.status = status; Object.assign(res.headers, headers || {}); return res },
      setHeader(k, v) { res.headers[String(k).toLowerCase()] = v },
      write(chunk) { res.chunks.push(Buffer.from(chunk)); return true },
      end(chunk) { if (chunk !== undefined) res.chunks.push(Buffer.from(chunk)); res.ended = true; return res },
      get body() { return Buffer.concat(res.chunks).toString('utf8') },
      get json() { try { return JSON.parse(res.body) } catch { return null } },
    }
    return res
  }

  const makeReq = (pathname, { method = 'GET', body = null } = {}) => {
    const req = new EventEmitter()
    req.url = pathname
    req.method = method
    req.headers = { host: '127.0.0.1' }
    req.destroy = () => {}
    if (method !== 'GET') {
      const payload = body === null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
      setImmediate(() => {
        if (payload) req.emit('data', Buffer.from(payload, 'utf8'))
        req.emit('end')
      })
    }
    return req
  }

  /** 按 exact path 找路由并调用真实 handler。 */
  async function call(pathname, { method = 'GET', body = null } = {}) {
    const pathOnly = String(pathname).split('?')[0]
    const def = rec.routes.find((r) => r.kind === 'exact' && r.path === pathOnly)
    if (!def) throw new Error('route not registered: ' + pathOnly)
    const res = makeRes()
    await def.handler(makeReq(pathname, { method, body }), res)
    return res
  }

  function dispose() {
    for (const d of disposers.reverse()) { try { d() } catch { /* ignore */ } }
    disposers.length = 0
  }

  return { ctx, rec, call, dispose }
}
