/** dsh-lysmor-companion — host half (cordis plugin).
 *  Single-brain principle (A-001/E4/E11): everything flows through the fish brain bridge.
 *  Surfaces: T-001..T-004 agent tools, /api/lysmor/* fetch routes, companion-skill (S-001),
 *  push notification polling loop (v1, >=5s interval, P7 cursor).
 */
import {
  discoverEndpoint, healthCheck, pushSince, latestDoodle, todaySummary, sendStreaming,
} from './bridge.js'
import { resolveToken } from './credentials.js'
import { renderSnapshot } from './snapshot.js'

export const name = 'lysmor-companion'

/** Minimal inject set: tools for agent tools, connection for authenticated fetch routes,
 *  skills for the companion skill provider, systemPrompt is NOT used (skill provider covers it). */
export const inject = ['tools', 'connection', 'skills']

export const Config = undefined // all configuration comes from env + credentials for now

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

  // ---- agent tools T-001..T-004 ----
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
      return { kind: 'success', text: items.length ? items.map(i => `[${i.seq}] ${i.text}`).join('\n') : '(无新推送)', metadata: { count: items.length, last: r.last } }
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

  // ---- authenticated fetch routes (owner-only, BR-129: no bare webserver routes) ----
  const conn = Reflect.get(ctx, 'connection')
  if (conn?.fetch?.register) {
    const route = (path, handler) => conn.fetch.register({
      path, methods: ['GET', 'POST'], requestBody: 'streaming',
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

  // ---- companion skill (S-001 dynamic snapshot; get() 现调无缓存) ----
  const provider = {
    name: 'lysmor-companion-snapshot',
    list: () => Promise.resolve([{
      name: 'lysmor-companion',
      description: '她此刻的状态快照：五身份文件摘要、life_state 六轴、今日对话摘要与三态灯桥接状态（只读，来自鱼脑）。',
      invocation: { modelInvocable: true, userInvocable: true },
      provider: 'lysmor-companion-snapshot',
      source: 'plugin',
    }]),
    async get() {
      try {
        const b = await withBase()
        const token = await resolveToken(ctx)
        const [health, today] = await Promise.all([
          healthCheck(b, token).catch(() => null),
          todaySummary(b, token).catch(() => null),
        ])
        return {
          name: 'lysmor-companion',
          description: '她此刻的状态快照（只读，来自鱼脑桥）。',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'lysmor-companion-snapshot',
          source: 'plugin',
          content: renderSnapshot(health, today),
        }
      } catch (e) {
        // S-001 降级契约：读取失败降级占位，会话不阻塞
        return {
          name: 'lysmor-companion',
          description: '她此刻的状态快照（桥不可达降级占位）。',
          invocation: { modelInvocable: true, userInvocable: true },
          provider: 'lysmor-companion-snapshot',
          source: 'plugin',
          content: '[Lysmor 桥不可达：快照暂不可用。三态灯=红。请稍后重试 lysmor_health。]',
        }
      }
    },
  }
  ctx.skills.registerProvider(() => provider)

  // ---- v1 notification bridge: poll /api/push every 6s (BR-132, >=5s) ----
  let cursor = null
  let stopped = false
  const timer = setInterval(async () => {
    if (stopped) return
    try {
      const b = await withBase()
      const token = await resolveToken(ctx)
      if (cursor === null) {
        // P7: 初始化不回放历史（防装机后通知洪水）
        const r = await pushSince(b, token, 0)
        cursor = Number(r.last) || 0
        return
      }
      const r = await pushSince(b, token, cursor)
      for (const item of Array.isArray(r.items) ? r.items : []) {
        if (Number(item.seq) > cursor) cursor = Number(item.seq)
        ctx.console?.info?.('[她的主动消息] ' + (item.text || ''))
      }
    } catch {
      // 轮询失败不推进游标（at-least-once），下轮重拉
    }
  }, 6000)
  ctx.effect(() => () => { stopped = true; clearInterval(timer) }, 'lysmor-companion: push polling loop')
}
