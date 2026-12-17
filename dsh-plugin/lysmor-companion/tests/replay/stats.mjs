/** 离线回放统计（M0-3；设计 §0.2 / §0.3 / §0.5 尺子 1）：纯函数，无 IO、无依赖、除 seed 外无随机源。
 *
 *  口径（与 §0.2 逐条对齐，改口径必须先改文档，否则基线数字会被误用）：
 *  - turn 区间 = turn/start.time → turn/end.time；按事件顺序配对（**不用 turn 号当主键**：
 *    回放会把多个会话拼在一起，而 turn 号每个会话都从 1 重来，用号码配对会跨会话错配）。
 *  - 工具区间 = tool/call.time → 同 callId 的 tool/result.time；未配对的 call（被中断、没有 result）
 *    不计时长也不计入 toolCalls，因为它的区间端点根本不存在，不能拿 turn 结束去猜。
 *    callId 只在所属会话内配对（calls 按 session 分桶：跨会话同 callId 不得互相覆盖）。
 *  - 插话等待（现状）= turn/end.time - 到达点：现状插话只能排队到轮末。
 *  - steer 等待（目标路径理论下界）= 下一个 step/start.time - 到达点；无后续 step 则用 turn 结束。
 *  - 到达点：每个 turn 内均匀取 arrivalsPerTurn 个，随机源是 mulberry32(seed)；同 seed 结果逐位一致。
 *  - 排序：组内按 time 升序，同一毫秒用 seq 作第二键（日志按 seq 追加，缺 seq 保持传入顺序）。
 *
 *  与设计 §0.3 基线表逐项对应（baseline.mjs 输出字段名 = 这里的键名）：
 *  §0.3 行                          | 输出字段
 *  turn 时长（p50/p95/p99/max）     | turns（样本数）, turnP50, turnP95, turnP99, turnMax
 *  含工具的 turn（p50/p95）         | toolTurnP50, toolTurnP95
 *  工具调用时长（p50/p95/p99/max）  | toolCalls（样本数）, toolP50, toolP95, toolP99, toolMax
 *  工具占工具轮时长                 | toolTurnShare（0..1，四位小数）, toolTurnSharePct（百分数，两位小数）
 *  含工具的 turn 占比               | turnsWithTool（含工具的 turn 数）, turnsWithToolShare（0..1，四位小数）
 *  每 turn 的 step 数（p50/p95）    | stepsP50, stepsP95
 *  插话等到轮末（p50/p95）          | queueWaitP50, queueWaitP95
 *  steer 到下一步边界（p50/p95）    | steerWaitP50, steerWaitP95
 *  turn 结束原因                    | reasons（{kind: 次数}）
 *  数据源规模                       | baseline.mjs 的 rawEvents / events / frames
 *  抽样指标稳定性（§0.5 判据 2）    | baseline.mjs 的 seedDistribution（seed 1..20 的 min/median/max）
 *
 *  两个「占比」不是同一格，别混用（M-1）：
 *  - turnsWithToolShare = 含工具调用的 turn 数 / 总 turn 数（多少比例的轮用了工具）；
 *  - toolTurnShare / toolTurnSharePct = 工具时长 / 含工具的 turn 时长（用了工具的轮里，多少时间花在工具上）。
 *
 *  刻意不做：不读文件、不读时钟、不采样、不做线性插值分位；分位一律最近秩（与 sys/metrics.js 同一口径）。
 */

/** 最近秩（nearest-rank）分位：sortedAsc 必须升序，p ∈ (0,1]，无样本返回 null。
 *  取 ceil(p*n) 那一档的真实样本，不做线性插值（4 个样本的 p50 是第 2 个，不是 2.5）。
 */
export function percentile(sortedAsc, p) {
  if (!Array.isArray(sortedAsc)) throw new TypeError('percentile: sortedAsc 必须是数组')
  const pp = Number(p)
  if (!Number.isFinite(pp) || pp <= 0 || pp > 1) throw new TypeError('percentile: p 必须在 (0,1] 内')
  if (!sortedAsc.length) return null
  const rank = Math.ceil(pp * sortedAsc.length)
  const idx = Math.min(sortedAsc.length - 1, Math.max(0, rank - 1))
  return sortedAsc[idx]
}

/** mulberry32：32 位种子的确定性 RNG，返回 [0,1) 的 next()。
 *  只有它能把「随机到达点」变成可复现的（同一 Node 主版本下逐位一致；只依赖 Math.imul 与位运算，
 *  不使用 Math.random，因此不受运行时随机种子影响）。
 */
export function mulberry32(seed) {
  let a = Math.trunc(Number(seed)) || 0
  a = a >>> 0
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const isEvent = (e) => !!e && typeof e === 'object' && typeof e.type === 'string' && Number.isFinite(e.time)
const roundMs = (v) => (v == null ? null : Math.round(v))
const maxOf = (sortedAsc) => (sortedAsc.length ? sortedAsc[sortedAsc.length - 1] : null)

/** 排序键：time 优先，同一毫秒用 seq 作第二键；任一方没有 seq 时保持稳定排序的原有顺序。 */
function compareEvents(a, b) {
  const dt = a.time - b.time
  if (dt !== 0) return dt
  if (Number.isFinite(a.seq) && Number.isFinite(b.seq)) return a.seq - b.seq
  return 0
}

/** 记录一条 turn 结束原因：对象字面量 + defineProperty，reason.kind 来自不可信日志，不能让它改原型。 */
function bumpReason(reasons, kind) {
  const key = typeof kind === 'string' && kind ? kind : 'unknown'
  const next = (Object.prototype.hasOwnProperty.call(reasons, key) ? reasons[key] : 0) + 1
  Object.defineProperty(reasons, key, { value: next, enumerable: true, configurable: true, writable: true })
}

/** median：传入升序数组；偶数个取中间两个的平均（与最近秩 percentile(0.5) 不同，分布输出用真中位数）。 */
function median(sortedAsc) {
  const n = sortedAsc.length
  if (!n) return null
  const mid = Math.floor(n / 2)
  return n % 2 ? sortedAsc[mid] : (sortedAsc[mid - 1] + sortedAsc[mid]) / 2
}

/**
 * 把归一化事件（见 replay/sessions.mjs 的 normalize）汇总成 §0.3 的基线口径。
 * events: [{ type, time, seq?, session?, turn?, step?, callId?, name?, reason? }]
 * 返回毫秒（四舍五入），无样本的指标为 null（与 sys/metrics.js 的 no-sample 约定一致）。
 */
export function summarize(events, options) {
  const o = options || {}
  const seed = o.seed == null ? 1 : o.seed
  const arrivalsPerTurn = Math.max(1, Math.floor(Number(o.arrivalsPerTurn) || 10))
  const rand = mulberry32(seed)

  const list = (Array.isArray(events) ? events.slice() : []).filter(isEvent)

  // **必须按会话分桶**：回放会把多个会话拼在一起，而会话在墙钟上是并发交错的。
  // 用「一个全局开着的 turn」配对，A 会话的 turn/start 就会把 B 会话的开着的 turn 顶掉，
  // 120 会话上会少算掉相当一部分 turn 与工具调用（具体差额以当次运行为准，别把数字写进断言）—— 这是必须留回归的一条。
  const buckets = new Map()
  for (const e of list) {
    const key = e.session == null ? '' : String(e.session)
    let arr = buckets.get(key)
    if (!arr) { arr = []; buckets.set(key, arr) }
    arr.push(e)
  }

  const turnDurations = []
  const turnStepCounts = []
  const toolTurnDurations = [] // 只有「含工具调用的 turn」才进这个数组：toolTurnShare 的分母
  const toolDurations = []
  const queueWaits = []
  const steerWaits = []
  const reasons = {}
  let openTurn = null

  /** 单个会话内的顺序扫描：turn 区间、step、工具、到达点都按这一路状态机算。
   *  calls 必须在 scan 内部新建（按会话分桶）：留在外面会让跨会话同 callId 互相覆盖。 */
  function scan(sessionEvents) {
    // 会话日志按 seq 追加；按 (time, seq) 排序，让乱序传入不至于算出负时长或丢同毫秒事件。
    const ordered = sessionEvents.slice().sort(compareEvents)
    const calls = new Map() // callId → { time, turn }（仅本会话）
    openTurn = null
    for (const e of ordered) {
      switch (e.type) {
        case 'turn/start':
          // 上一轮没等到 turn/end（会话被杀/日志截断）就作废，不臆造结束时间。
          openTurn = { start: e.time, steps: [], toolMs: 0, hasTool: false }
          break

        case 'step/start':
          if (openTurn) openTurn.steps.push(e.time)
          break

        case 'tool/call':
          if (openTurn && e.callId && !calls.has(e.callId)) calls.set(e.callId, { time: e.time, turn: openTurn })
          break

        case 'tool/result': {
          const pending = e.callId ? calls.get(e.callId) : null
          if (!pending) break
          calls.delete(e.callId)
          const ms = e.time - pending.time
          if (ms < 0) break // 端点乱序只可能是坏数据，宁可丢掉这一笔也不记负时长
          toolDurations.push(ms)
          if (pending.turn) {
            pending.turn.toolMs += ms
            pending.turn.hasTool = true
          }
          break
        }

        case 'turn/end': {
          if (!openTurn) break
          const end = e.time
          const dur = end - openTurn.start
          bumpReason(reasons, e.reason)
          if (dur >= 0) {
            turnDurations.push(dur)
            turnStepCounts.push(openTurn.steps.length)
            if (openTurn.hasTool) toolTurnDurations.push(dur)
            if (dur > 0) {
              for (let k = 0; k < arrivalsPerTurn; k++) {
                const at = openTurn.start + rand() * dur
                queueWaits.push(end - at)
                let next = null
                for (const s of openTurn.steps) { if (s >= at) { next = s; break } }
                steerWaits.push((next == null ? end : next) - at)
              }
            }
          }
          openTurn = null
          break
        }

        default: break
      }
    }
  }

  // 固定 RNG 消费顺序：按 session 排序（不依赖调用方传入顺序），组内按 (time, seq) 顺序、turn 顺序抽样。
  // 这样同 seed 两次运行、甚至事件先后顺序打乱，结果都逐位一致。
  const keys = Array.from(buckets.keys()).sort()
  for (const key of keys) scan(buckets.get(key))

  const asc = (arr) => arr.slice().sort((a, b) => a - b)
  const byTurn = asc(turnDurations)
  const byTool = asc(toolDurations)
  const byToolTurn = asc(toolTurnDurations)
  const bySteps = asc(turnStepCounts)
  const byQueue = asc(queueWaits)
  const bySteer = asc(steerWaits)
  const toolMs = toolDurations.reduce((s, v) => s + v, 0)
  const toolTurnMs = toolTurnDurations.reduce((s, v) => s + v, 0)
  const share = toolTurnMs > 0 ? toolMs / toolTurnMs : 0

  return {
    turns: turnDurations.length,
    // 含工具的 turn 占比（M-1）：turnsWithTool = 有配对成功工具调用的 turn 数。
    // 注意与 toolTurnSharePct 区分：那个是「工具时长 / 含工具轮时长」，这格是「含工具轮数 / 总轮数」。
    turnsWithTool: toolTurnDurations.length,
    turnsWithToolShare: turnDurations.length
      ? Math.round((toolTurnDurations.length / turnDurations.length) * 1e4) / 1e4
      : 0,
    turnP50: roundMs(percentile(byTurn, 0.5)),
    turnP95: roundMs(percentile(byTurn, 0.95)),
    turnP99: roundMs(percentile(byTurn, 0.99)),
    turnMax: roundMs(maxOf(byTurn)),
    toolCalls: toolDurations.length,
    toolP50: roundMs(percentile(byTool, 0.5)),
    toolP95: roundMs(percentile(byTool, 0.95)),
    toolP99: roundMs(percentile(byTool, 0.99)),
    toolMax: roundMs(maxOf(byTool)),
    // 工具占「工具轮」时长的比例：toolTurnShare = 0..1（四位小数），toolTurnSharePct = 百分数（两位小数）
    toolTurnShare: Math.round(share * 1e4) / 1e4,
    toolTurnSharePct: Math.round(share * 1e4) / 100,
    toolTurnP50: roundMs(percentile(byToolTurn, 0.5)),
    toolTurnP95: roundMs(percentile(byToolTurn, 0.95)),
    stepsP50: percentile(bySteps, 0.5),
    stepsP95: percentile(bySteps, 0.95),
    queueWaitP50: roundMs(percentile(byQueue, 0.5)),
    queueWaitP95: roundMs(percentile(byQueue, 0.95)),
    steerWaitP50: roundMs(percentile(bySteer, 0.5)),
    steerWaitP95: roundMs(percentile(bySteer, 0.95)),
    reasons,
  }
}

/** 抽样指标的 seed 分布（§0.5 判据 2）：对 seed 1..20 各算一次 summarize，
 *  给出 queueWait/steerWait 的 p50/p95 的 min / median / max（毫秒，median 偶数取中间两个平均）。
 *  用途：判断某一次运行的 seed 是否落在正常区间，而不是只报一个不可比对的单点。
 */
export function seedDistribution(events, options) {
  const o = options || {}
  const seedFrom = 1
  const seedTo = 20
  const keys = ['queueWaitP50', 'queueWaitP95', 'steerWaitP50', 'steerWaitP95']
  const samples = { queueWaitP50: [], queueWaitP95: [], steerWaitP50: [], steerWaitP95: [] }
  for (let s = seedFrom; s <= seedTo; s++) {
    const r = summarize(events, Object.assign({}, o, { seed: s }))
    for (const k of keys) if (r[k] != null) samples[k].push(r[k])
  }
  const dist = { seedFrom, seedTo }
  for (const k of keys) {
    const vals = samples[k].slice().sort((a, b) => a - b)
    dist[k] = vals.length
      ? { min: vals[0], median: roundMs(median(vals)), max: vals[vals.length - 1] }
      : null
  }
  return dist
}
