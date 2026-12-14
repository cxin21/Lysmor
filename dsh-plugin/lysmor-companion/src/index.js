/** dsh-lysmor-companion — host half (cordis plugin).
 *  Single-brain principle (A-001/E11): everything flows through the fish brain bridge.
 *  Surfaces: T-001..T-004 agent tools, /api/lysmor/* fetch routes,
 *  scoped systemPrompt section (session isolation + absolute-rational mode),
 *  per-session commands (/lysmor bind, /rational), push polling loop (v1, P7 cursor).
 *
 *  Session isolation (m03954): unbound sessions get ZERO prompt injection.
 *  The S-001 skill-catalog registration was REMOVED for this reason — the global
 *  available_skills catalog would leak into every session; a scoped section
 *  (gated per-session) replaces it. Deviation from S-001 design recorded in README.
 */
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {
  discoverEndpoint, healthCheck, pushSince, latestDoodle, todaySummary, sendStreaming,
} from './bridge.js'
import { resolveToken } from './credentials.js'
import { renderSnapshot } from './snapshot.js'

export const name = 'lysmor-companion'

export const inject = ['tools', 'connection', 'systemPrompt', 'commands']

export const Config = undefined // all configuration comes from env + credentials for now

// ---- per-session state store (bound / rational), persisted, best-effort ----
const STATE_DIR = path.join(os.homedir(), '.dsh', 'lysmor-companion')
const STATE_FILE = path.join(STATE_DIR, 'session-state.json')
function loadStore() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')) || {} } catch { return {} }
}
function saveStore(store) {
  try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(STATE_FILE, JSON.stringify(store, null, 2)) } catch { /* best-effort */ }
}
function sessionKey(agent) {
  return String(agent?.session?.id ?? agent?.session?.header?.id ?? '')
}

const RATIONAL_PROMPT = [
  '【绝对理智模式 · 本会话已启用】',
  '- 直接给结论、依据与下一步；禁止情感化表达、陪伴语气、寒暄与鼓励性话术。',
  '- 不主动闲聊；信息不足时只提最小必要问题。',
  '- 事实与推测严格区分；不确定就明说不确定。',
  '- 本模式仅改变表达方式，不改变工具与安全约束。',
].join('\n')

const USAGE_RULES = [
  '本会话已绑定她（Lysmor 具身会话，单脑原则）。',
  '- 与她对话：把用户原话经 lysmor_send 工具透传（不解析、不改写触发词，E11）。',
  '- 查她的状态：lysmor_health；她的主动消息由通知桥自动呈现，无需轮询。',
  '- 皮不落库、不直调 LLM；桥不可达时按离线态如实告知，绝不虚构她的回复。',
].join('\n')

export function apply(ctx) {
  // ---- endpoint discovery (cached; re-run on failure) ----
  let base = null
  async function withBase() {
    if (!base) base = await discoverEndpoint(m => ctx.console?.info?.(m))
    return base
  }
  async function bridgeCall(fn, label) {
    try {
      const b = await withBase()
      const token = await resolveToken(ctx)
      return await fn(b, token)
    } catch (e) {
      base = null // force re-discovery next call (INT-001 recovery)
      const err = new Error(label + ' failed: ' + (e?.message || e))
      err.kind = 'bridge_error'
      throw err
    }
  }

  // ---- per-session store + scoped prompt section (isolation + rational mode) ----
  const store = loadStore()
  const cache = { health: null, today: null, push: [] } // refreshed by poller; section renders sync; push=recent proactive messages (v0.3 panel)

  ctx.systemPrompt?.section?.({
    name: 'lysmor:companion',
    order: 130,
    text: ({ agent }) => {
      const sid = sessionKey(agent)
      if (!sid) return ''
      const st = store[sid] || {}
      if (st.rational) {
        return st.bound
          ? RATIONAL_PROMPT + '\n（本会话仍绑定 Lysmor 桥：与她交互时用 lysmor_send / lysmor_health，但保持绝对理智表达。）'
          : RATIONAL_PROMPT
      }
      if (!st.bound) return '' // 未绑定会话零注入（不介入 Lysmor）
      return renderSnapshot(cache.health, cache.today) + '\n\n' + USAGE_RULES
    },
  })

  ctx.commands?.register?.({
    name: 'lysmor',
    description: '把当前会话绑定为「她的会话」（Lysmor 具身会话）；再次执行解绑。',
    input: { hint: '无参数' },
    handler: invocation => {
      const sid = sessionKey(invocation?.agent)
      if (!sid) return { kind: 'error', text: '无法识别当前会话，绑定失败。' }
      const st = store[sid] || (store[sid] = {})
      st.bound = !st.bound
      saveStore(store)
      return { kind: 'success', text: st.bound
        ? '已绑定：本会话现在是「她的会话」——她的状态快照将随提示词注入，与她对话用 lysmor_send 透传。再次 /lysmor 解绑。'
        : '已解绑：本会话恢复普通会话，Lysmor 零注入（不介入）。' }
    },
  })

  ctx.commands?.register?.({
    name: 'rational',
    description: '绝对理智模式：本会话切换纯理性任务执行（无情感表达、无陪伴语气、直接给结论）。再次执行关闭。',
    input: { hint: '无参数' },
    handler: invocation => {
      const sid = sessionKey(invocation?.agent)
      if (!sid) return { kind: 'error', text: '无法识别当前会话，切换失败。' }
      const st = store[sid] || (store[sid] = {})
      st.rational = !st.rational
      saveStore(store)
      return { kind: 'success', text: st.rational
        ? '绝对理智模式已开启（仅本会话）：纯理性任务执行，无情感化表达。再次 /rational 关闭。'
        : '绝对理智模式已关闭（本会话）。' }
    },
  })

  // ---- agent tools T-001..T-004 (global tool face; passive, never auto-invoked) ----
  ctx.tools.register({
    name: 'lysmor_send',
    description: '把一条用户发言经 INT-001 桥透传给 Lysmor 鱼脑并取回流式回复（NDJSON 帧序 t/img/voice/done）。三段超时：连接 3s、首帧 30s、帧间 15s，总 60s。',
    parameters: {
      text: { type: 'string', required: true, description: '原样透传的发言文本（皮不解析触发词，E11）。' },
      image_b64: { type: 'string', description: '可选：base64 图片（带图轮次）。' },
    },
    async execute(args, exec) {
      const frames = []
      const b = await withBase()
      const token = await resolveToken(ctx)
      const payload = { text: String(args.text) }
      if (args.image_b64) payload.image_b64 = String(args.image_b64)
      const iter = await sendStreaming(b, token, payload)
      for await (const f of iter) frames.push(f)
      const text = frames.filter(f => f.frame === 't').map(f => f.text ?? f.content ?? '').join('')
      const kinds = frames.map(f => f.frame).join(',')
      return {
        kind: 'success',
        text: text || '(空回复)',
        metadata: { frames: kinds, done: kinds.includes('done'), count: frames.length },
      }
    },
  })
  ctx.tools.register({
    name: 'lysmor_health',
    description: '探测 Lysmor 鱼脑桥：可达性、mode=standalone 校验与主动性活性，合成三态灯（绿/黄/红）。',
    parameters: {},
    async execute() {
      const r = await bridgeCall((b, t) => healthCheck(b, t), 'health')
      const s = r.triState === 'green' && r.proactive?.live === true ? '绿：栈活且主动性活' : r.triState === 'yellow' ? '黄：栈活但主动性死' : '红：桥不可达或模式不符'
      return { kind: 'success', text: s, metadata: r }
    },
  })
  ctx.tools.register({
    name: 'lysmor_push',
    description: '增量拉取她的主动消息与提醒推送（since 游标，at-least-once，通知面按 seq 去重）。',
    parameters: { since: { type: 'number', description: '上次游标（seq）。0 或缺省=从当前最大 seq 初始化（不回放历史）。' } },
    async execute(args) {
      const since = Number.isFinite(args.since) ? Number(args.since) : 0
      const r = await bridgeCall((b, t) => pushSince(b, t, since), 'push')
      const items = Array.isArray(r.items) ? r.items : []
      return { kind: 'success', text: items.length ? items.map(i => '[' + i.seq + '] ' + i.text).join('\n') : '(无新推送)', metadata: { count: items.length, last: r.last } }
    },
  })
  ctx.tools.register({
    name: 'lysmor_doodles',
    description: '读取她最新的简笔画（无参）。',
    parameters: {},
    async execute() {
      const r = await bridgeCall((b, t) => latestDoodle(b, t), 'doodles')
      return { kind: 'success', text: JSON.stringify(r).slice(0, 2000), metadata: r }
    },
  })
  ctx.tools.register({
    name: 'lysmor_rational_mode',
    description: '绝对理智模式开关（仅当前会话）：用户要求开启/关闭/查询时调用。on=开启纯理性任务执行（无情感化表达、直接给结论）；off=关闭；status=查询当前状态。',
    parameters: {
      action: { type: 'string', required: true, description: 'on | off | status' },
    },
    async execute(args, exec) {
      const sid = sessionKey(exec?.agent)
      if (!sid) return { kind: 'error', text: '无法识别当前会话，无法切换绝对理智模式。' }
      const action = String(args.action || 'status').toLowerCase()
      const st = store[sid] || (store[sid] = {})
      if (action === 'on' || action === 'off') {
        st.rational = action === 'on'
        saveStore(store)
      }
      const now = !!st.rational
      const text = action === 'status'
        ? (now ? '绝对理智模式：当前会话已开启。' : '绝对理智模式：当前会话未开启。')
        : (now ? '绝对理智模式已开启（仅本会话）：直接给结论、禁情感化表达。' : '绝对理智模式已关闭（本会话），恢复正常表达。')
      return { kind: 'success', text, metadata: { session: sid, rational: now } }
    },
  })

  // ---- authenticated fetch routes (owner-only, BR-129: no bare webserver routes) ----
  const conn = Reflect.get(ctx, 'connection')
  if (conn?.fetch?.register) {
    const route = (path2, handler) => conn.fetch.register({
      path: path2, methods: ['GET', 'POST'], requestBody: 'streaming',
      fetch: async (request) => {
        try { return await handler(request) }
        catch (e) {
          return new Response(JSON.stringify({ error: String(e?.message || e) }), {
            status: 502, headers: { 'content-type': 'application/json' },
          })
        }
      },
    })
    route('/api/lysmor/health', async () => {
      const r = await bridgeCall((b, t) => healthCheck(b, t), 'health')
      return new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } })
    })
    route('/api/lysmor/today-summary', async () => {
      const r = await bridgeCall((b, t) => todaySummary(b, t), 'today-summary')
      return new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } })
    })
    route('/api/lysmor/send', async (request) => {
      const body = await request.json()
      const b = await withBase()
      const token = await resolveToken(ctx)
      const iter = await sendStreaming(b, token, body)
      const stream = new ReadableStream({
        async start(controller) {
          try {
            for await (const f of iter) controller.enqueue(new TextEncoder().encode(JSON.stringify(f) + '\n'))
            controller.close()
          } catch (e) { controller.error(e) }
        },
      })
      return new Response(stream, { headers: { 'content-type': 'application/x-ndjson' } })
    })
  }

  // ---- UI bridge routes (webServer, same-origin page-reachable, notify-me pattern) ----
  // 浏览器端与桌面端共用：shell 把 dsh-app://app 非 static 路径原样转发到宿主 webServer（带 host cookie），
  // 页面同源 fetch 即可达。只承载提示词开关状态（无密钥、无记忆写入），风险面最小。
  ctx.inject?.(['webServer'], (webCtx) => {
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
    webCtx.effect(
      () => webCtx.webServer.register({
        kind: 'exact', path: '/__lysmor-companion/rational',
        handler: async (request) => {
          try {
            const u = new URL(request.url)
            if (request.method === 'GET') {
              const sid = u.searchParams.get('session') || ''
              const st = sid ? (store[sid] || {}) : {}
              return json({ ok: true, session: sid, rational: !!st.rational, bound: !!st.bound })
            }
            if (request.method === 'POST') {
              const body = await request.json().catch(() => ({}))
              const sid = String(body.session || u.searchParams.get('session') || '')
              if (!sid) return json({ ok: false, error: 'session id required' }, 400)
              const st = store[sid] || (store[sid] = {})
              if (typeof body.rational === 'boolean') st.rational = body.rational
              else st.rational = !st.rational // 无显式值=切换
              if (typeof body.bound === 'boolean') st.bound = body.bound
              saveStore(store)
              return json({ ok: true, session: sid, rational: !!st.rational, bound: !!st.bound })
            }
            return json({ ok: false, error: 'method not allowed' }, 405)
          } catch (e) {
            return json({ ok: false, error: String(e?.message || e) }, 500)
          }
        },
      }),
      'lysmor-companion: rational state bridge route',
    )
    webCtx.effect(
      () => webCtx.webServer.register({
        kind: 'exact', path: '/__lysmor-companion/panel',
        handler: async (request) => {
          try {
            const u = new URL(request.url)
            const sid = u.searchParams.get('session') || ''
            const st = sid ? (store[sid] || {}) : {}
            const h = cache.health
            return json({
              ok: true,
              session: sid,
              bound: !!st.bound,
              rational: !!st.rational,
              bridge: h ? {
                reachable: h.mode === 'standalone',
                mode: h.mode || null,
                triState: (h.proactive && h.proactive.live === true && !h.proactive?.disabled) ? 'green'
                  : (h.mode === 'standalone') ? 'yellow' : 'red',
                proactive: h.proactive || null,
                fetchedAt: h.fetchedAt || null,
              } : { reachable: false, triState: 'red', proactive: null, fetchedAt: null },
              today: cache.today || null,
              push: cache.push || [],
            })
          } catch (e) {
            return json({ ok: false, error: String(e?.message || e) }, 500)
          }
        },
      }),
      'lysmor-companion: panel state bridge route',
    )
  })

  // NOTE: S-001 skill provider registration REMOVED (session isolation, m03954) —
  // snapshot now injected via the scoped systemPrompt.section above; see README.

  // ---- v1 notification bridge: poll /api/push every 6s (BR-132, >=5s) + cache refresh ----
  let cursor = null
  cache.pushCursor = () => cursor // panel 路由读取当前游标（闭包）
  let stopped = false
  let tick = 0
  let polling = false
  const timer = setInterval(async () => {
    if (stopped || polling) return
    polling = true
    try {
      const b = await withBase()
      const token = await resolveToken(ctx)
      if (cursor === null) {
        // P7: 初始化不回放历史（防装机后通知洪水）
        const r = await pushSince(b, token, 0)
        cursor = Number(r.last) || 0
      } else {
        const r = await pushSince(b, token, cursor)
        for (const item of Array.isArray(r.items) ? r.items : []) {
          if (Number(item.seq) > cursor) cursor = Number(item.seq)
          ctx.console?.info?.('[她的主动消息] ' + (item.text || ''))
          cache.push.unshift({ seq: item.seq, ts: item.ts, text: String(item.text || '') })
          if (cache.push.length > 20) cache.push.length = 20
        }
      }
    } catch {
      // 轮询失败不推进游标（at-least-once），下轮重拉
    } finally {
      polling = false
    }
    // 缓存刷新（每 2 个 tick ≈ 12s）：供 scoped section 同步渲染（≤12s 新鲜度）
    if (tick % 2 === 1) {
      try {
        const b = await withBase()
        const token = await resolveToken(ctx)
        cache.health = await healthCheck(b, token).catch(() => cache.health)
        cache.today = await todaySummary(b, token).catch(() => cache.today)
      } catch { /* keep last known */ }
    }
    tick++
  }, 6000)
  ctx.effect(() => () => { stopped = true; clearInterval(timer) }, 'lysmor-companion: push polling loop')
}
