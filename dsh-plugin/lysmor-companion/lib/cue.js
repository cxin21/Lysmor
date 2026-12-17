/** P0-3 cue 模型：拆开「为什么说」（鱼脑确定性触发，只出结构化 cue）与「说什么」（DSH 会话用同一 L1 生成）。 */

export const CUE_KINDS = ['hungry', 'lonely', 'time', 'return', 'event']

export const CUE_DEFAULTS = {
  ttlSec: 300,
  ttlMin: 10,
  ttlMax: 3600,
  cooldownMs: 30 * 60 * 1000,
  userQuietMs: 10 * 1000,
  maxFacts: 4,
  factMaxLen: 200,
}

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

/** 校验并归一化一条 cue。返回 { ok:true, cue } 或 { ok:false, code }。 */
export function normalizeCue(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'bad-cue' }
  const kind = String(raw.kind || '').trim()
  if (!CUE_KINDS.includes(kind)) return { ok: false, code: 'bad-kind' }
  const list = Array.isArray(raw.facts) ? raw.facts : []
  const facts = list
    .map((x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, CUE_DEFAULTS.maxFacts)
    .map((s) => s.slice(0, CUE_DEFAULTS.factMaxLen))
  if (!facts.length) return { ok: false, code: 'no-facts' }
  const ttlNum = Number(raw.ttl)
  const ttl = Number.isFinite(ttlNum) && ttlNum > 0 ? clamp(Math.round(ttlNum), CUE_DEFAULTS.ttlMin, CUE_DEFAULTS.ttlMax) : CUE_DEFAULTS.ttlSec
  const urgNum = Number(raw.urgency)
  const urgency = Number.isFinite(urgNum) ? clamp(urgNum, 0, 1) : 0.5
  const atMs = Date.parse(String(raw.at || '')) || now
  const id = String(raw.id || '').trim().slice(0, 80) || ('cue-' + kind + '-' + now)
  const cooldown_key = String(raw.cooldown_key || kind).trim().slice(0, 64) || kind
  const sid = raw.sid ? String(raw.sid).trim().slice(0, 200) : ''
  return { ok: true, cue: { id, sid, at: new Date(atMs).toISOString(), atMs, kind, urgency, facts, ttl, cooldown_key } }
}

/** cue -> 受控 followup 文本。不含人格正文，正文只能由 DSH 会话生成。 */
export function cuePrompt(cue) {
  const facts = (cue && Array.isArray(cue.facts) ? cue.facts : []).join('；')
  return '（你此刻想主动说一句：' + facts + '。简短，别说破是系统提示。）'
}

/** 冷却 + 让位 + 过期闸门。状态可注入持久化回调（落盘 coord）。 */
export function createCueGate(opts = {}) {
  const o = Object.assign({
    now: () => Date.now(),
    cooldownMs: CUE_DEFAULTS.cooldownMs,
    userQuietMs: CUE_DEFAULTS.userQuietMs,
    init: null,
    persist: null,
  }, opts)
  // 审计高-1：除 cooldown_key 冷却外，还要按 cue.id 幂等——同一条 cue 重复送达只许触发一次
  // （design §8.1#7）。firedIds 与 lastFired 一起落盘，重启后仍然认账。
  let state = { lastFired: {}, firedIds: {}, lastAt: null, lastReason: null }
  if (o.init && typeof o.init === 'object') {
    const lf = (o.init.lastFired && typeof o.init.lastFired === 'object') ? o.init.lastFired : {}
    const ids = (o.init.firedIds && typeof o.init.firedIds === 'object') ? o.init.firedIds : {}
    state = { lastFired: Object.assign({}, lf), firedIds: Object.assign({}, ids), lastAt: Number(o.init.lastAt) || null, lastReason: null }
  }
  const save = () => { try { if (o.persist) o.persist({ lastFired: state.lastFired, firedIds: state.firedIds, lastAt: state.lastAt }) } catch { /* 持久化失败不影响闸门本身 */ } }
  function check(cue, ctx = {}) {
    const t = Number.isFinite(ctx.now) ? ctx.now : o.now()
    if (cue && cue.id && state.firedIds[cue.id]) return { ok: false, duplicate: true, reason: 'duplicate-id' }
    if (ctx.turnActive) return { ok: false, defer: 'yield', reason: 'turn-active' }
    if (ctx.callActive) return { ok: false, defer: 'yield', reason: 'call-active' }
    if (Number.isFinite(ctx.lastUserAt) && t - ctx.lastUserAt < o.userQuietMs) return { ok: false, defer: 'yield', reason: 'user-just-spoke' }
    if (Number.isFinite(cue.atMs) && t - cue.atMs > cue.ttl * 1000) return { ok: false, defer: 'ttl', reason: 'ttl-expired' }
    const prev = Number(state.lastFired[cue.cooldown_key]) || 0
    if (prev > 0 && t - prev < o.cooldownMs) return { ok: false, defer: 'cooldown', reason: 'cooldown' }
    return { ok: true }
  }
  function markFired(cue, t) {
    const tt = Number.isFinite(t) ? t : o.now()
    state.lastFired[cue.cooldown_key] = tt
    if (cue && cue.id) {
      state.firedIds[cue.id] = tt
      // 只留 24h：id 幂等的窗口远大于任何 ttl，清掉旧条目避免状态文件无限增长。
      const cut = tt - 24 * 60 * 60 * 1000
      for (const k of Object.keys(state.firedIds)) { if (!(state.firedIds[k] >= cut)) delete state.firedIds[k] }
    }
    state.lastAt = tt
    state.lastReason = null
    save()
  }
  function hasFired(id) { const k = String(id || ''); return !!(k && state.firedIds[k]) }
  function snapshot() { return { lastFired: Object.assign({}, state.lastFired), firedIds: Object.keys(state.firedIds).length, lastAt: state.lastAt, cooldownMs: o.cooldownMs } }
  return { check, markFired, snapshot, hasFired }
}

/** 旧文本推送（无 facts）判定为 legacy，仅兼容期投递并计数。 */
export function isCueItem(item) {
  if (!item || typeof item !== 'object') return false
  return Array.isArray(item.facts) || CUE_KINDS.includes(String(item.kind || '').trim())
}
