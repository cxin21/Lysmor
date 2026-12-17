/** Live2D 控制命令模型：LLM（lysmor_live2d 工具）下发命令 → DSH 里「她」的弹窗轮询后由形象执行。
 *
 *  命令（op）：
 *   - action：语义动作，走动作表（模型自带 motion 或内置预设）。
 *   - motion：直接指定模型 motion 组与下标（灵活，但要先 list 拿到组名）。
 *   - params：任意 Cubism 参数直写，可指定时长 / 缓动 / 是否保持。
 *   - look：视线与头部朝向（x/y ∈ [-1,1]，或 follow=true 跟随鼠标）。
 *   - reset：清掉所有常驻覆盖与在播参数动画，交还给 motion。
 *
 *  这里只做「归一化 + 校验 + 队列」，不碰网络与 DOM，便于单测；客户端与宿主共用同一份动作表。
 *
 *  M4-4a（§5.9 第 1 条 / S-32）：op='motion' 的 priority 行为变更 —— 旧实现把 priority 夹在 1..3、
 *  缺省为 3(FORCE) 且 0 会被夹成 1；现在统一走 presence/motion.js 的 normalizePriority：
 *  缺省/非数字为 2(NORMAL)，0 原样保留，有限数字夹紧到 0..3；归一化返回对象仍含 priority。
 */

import { normalizePriority } from './presence/motion.js'

export const OPS = ['list', 'action', 'motion', 'params', 'look', 'reset']
export const EASINGS = ['linear', 'easeIn', 'easeOut', 'easeInOut', 'step']
export const PARAM_LIMIT = 32
export const DEFAULT_DURATION_MS = 600
export const MAX_DURATION_MS = 10000
export const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]{0,63}$/

export const MOTIONS = [
  { id: 'idle', label: '待机', note: '回到默认待机动作' },
  { id: 'aidale', label: '靠过来', note: '轻轻靠过来' },
  { id: 'selfie', label: '自拍', note: '举起相机自拍' },
  { id: 'selfieQuick', label: '快速自拍', note: '快速拍一张' },
  { id: 'ketchup', label: '番茄酱', note: '挤番茄酱的小动作' },
  { id: 'openLid', label: '开盖', note: '打开盖子' },
  { id: 'bubble', label: '吹泡泡', note: '吹泡泡' },
  { id: 'splash', label: '喷水', note: '喷水' },
]

// 参数预设：客户端按 keys（归一化时间 0..1 → 参数值）线性插值，写进 Cubism 参数。
// 只用模型 cdi3.json 里确认存在的标准参数（角度 / 眼睛 / 嘴 / 眉毛 / 眼球）。
export const PRESETS = [
  { id: 'nod', label: '点头', note: '点头回应', ms: 900, tracks: [
    { id: 'ParamAngleY', keys: [[0, 0], [0.25, -14], [0.5, 0], [0.75, -14], [1, 0]] },
  ] },
  { id: 'shake', label: '摇头', note: '摇头否认', ms: 900, tracks: [
    { id: 'ParamAngleX', keys: [[0, 0], [0.25, 16], [0.5, -16], [0.75, 16], [1, 0]] },
  ] },
  { id: 'tilt', label: '歪头', note: '歪一下头', ms: 1000, tracks: [
    { id: 'ParamAngleZ', keys: [[0, 0], [0.3, 14], [0.7, 12], [1, 0]] },
  ] },
  { id: 'smile', label: '笑', note: '笑一下', ms: 1600, tracks: [
    { id: 'ParamMouthForm', keys: [[0, 0], [0.25, 0.9], [0.8, 0.9], [1, 0]] },
    { id: 'ParamEyeLOpen', keys: [[0, 1], [0.25, 0.72], [0.8, 0.72], [1, 1]] },
    { id: 'ParamEyeROpen', keys: [[0, 1], [0.25, 0.72], [0.8, 0.72], [1, 1]] },
  ] },
  { id: 'sad', label: '难过', note: '情绪低落', ms: 1800, tracks: [
    { id: 'ParamMouthForm', keys: [[0, 0], [0.3, -0.85], [0.8, -0.85], [1, 0]] },
    { id: 'ParamAngleY', keys: [[0, 0], [0.3, 9], [0.8, 9], [1, 0]] },
    { id: 'ParamBrowLY', keys: [[0, 0], [0.3, -0.5], [0.8, -0.5], [1, 0]] },
    { id: 'ParamBrowRY', keys: [[0, 0], [0.3, -0.5], [0.8, -0.5], [1, 0]] },
  ] },
  { id: 'surprise', label: '惊讶', note: '被惊到', ms: 1300, tracks: [
    { id: 'ParamMouthOpenY', keys: [[0, 0], [0.2, 0.72], [0.7, 0.6], [1, 0]] },
    { id: 'ParamBrowLY', keys: [[0, 0], [0.2, 0.62], [0.7, 0.62], [1, 0]] },
    { id: 'ParamBrowRY', keys: [[0, 0], [0.2, 0.62], [0.7, 0.62], [1, 0]] },
  ] },
  { id: 'shy', label: '害羞', note: '害羞地别开脸', ms: 1700, tracks: [
    { id: 'ParamAngleX', keys: [[0, 0], [0.3, -12], [0.75, -10], [1, 0]] },
    { id: 'ParamAngleZ', keys: [[0, 0], [0.3, -8], [0.75, -7], [1, 0]] },
    { id: 'ParamMouthForm', keys: [[0, 0], [0.3, 0.42], [0.75, 0.42], [1, 0]] },
  ] },
  { id: 'lookLeft', label: '看左', note: '往左看', ms: 1100, tracks: [
    { id: 'ParamEyeBallX', keys: [[0, 0], [0.3, -0.85], [0.75, -0.85], [1, 0]] },
    { id: 'ParamAngleX', keys: [[0, 0], [0.3, -10], [0.75, -10], [1, 0]] },
  ] },
  { id: 'lookRight', label: '看右', note: '往右看', ms: 1100, tracks: [
    { id: 'ParamEyeBallX', keys: [[0, 0], [0.3, 0.85], [0.75, 0.85], [1, 0]] },
    { id: 'ParamAngleX', keys: [[0, 0], [0.3, 10], [0.75, 10], [1, 0]] },
  ] },
]

const EXTRA_ALIASES = {
  '微笑': 'smile', '开心': 'smile', '高兴': 'smile',
  '委屈': 'sad', '失望': 'sad',
  '吃惊': 'surprise', '震惊': 'surprise',
  '不好意思': 'shy', '脸红': 'shy',
  '点头同意': 'nod', '拒绝': 'shake',
  '不好意思地歪头': 'tilt',
  '偷看': 'lookLeft',
}

const BY_KEY = new Map()
for (const m of MOTIONS) { BY_KEY.set(m.id.toLowerCase(), { id: m.id, kind: 'motion' }); if (m.label) BY_KEY.set(m.label, { id: m.id, kind: 'motion' }) }
for (const p of PRESETS) { BY_KEY.set(p.id.toLowerCase(), { id: p.id, kind: 'preset' }); if (p.label) BY_KEY.set(p.label, { id: p.id, kind: 'preset' }) }
for (const k of Object.keys(EXTRA_ALIASES)) BY_KEY.set(k, BY_KEY.get(EXTRA_ALIASES[k]) || null)

export function allowedActions() {
  return { motions: MOTIONS.map((m) => m.id), presets: PRESETS.map((p) => p.id) }
}

/** 动作名归一：接受 id（大小写不敏感）、中文标签与少量同义词；其它一律拒绝并给出可用清单。 */
export function normalizeAction(input) {
  const raw = input == null ? '' : String(input).trim()
  if (!raw) return { ok: false, error: 'action 不能为空', allowed: allowedActions() }
  const hit = BY_KEY.get(raw) || BY_KEY.get(raw.toLowerCase())
  if (hit && hit.id) return { ok: true, action: hit.id, kind: hit.kind }
  return { ok: false, error: '未知动作：' + raw, allowed: allowedActions() }
}

export function describeActions() {
  const m = MOTIONS.map((x) => x.id + '（' + x.label + '）').join('、')
  const p = PRESETS.map((x) => x.id + '（' + x.label + '）').join('、')
  return '模型动作：' + m + '；参数动作：' + p
}

export function describeOps() {
  return '可用 op：list（列出动作 / 参数 / motion 组）、action（语义动作）、motion（指定 motion 组与下标）、params（任意参数直写）、look（视线朝向）、reset（清掉覆盖）'
}

/** 参数表归一：{ 参数名: 数值 }，最多 32 个，名字必须是 Cubism 参数标识。 */
export function normalizeParams(input) {
  if (input == null) return { ok: false, error: 'params 不能为空' }
  if (typeof input !== 'object' || Array.isArray(input)) return { ok: false, error: 'params 必须是对象：{ "ParamAngleX": 20 }' }
  const keys = Object.keys(input)
  if (!keys.length) return { ok: false, error: 'params 至少写一个参数' }
  if (keys.length > PARAM_LIMIT) return { ok: false, error: 'params 最多 ' + PARAM_LIMIT + ' 个参数' }
  const out = {}
  for (const k of keys) {
    if (!PARAM_NAME_RE.test(k)) return { ok: false, error: '参数名非法：' + k + '（应为 ParamXxx 这类标识）' }
    const v = Number(input[k])
    if (!Number.isFinite(v)) return { ok: false, error: '参数值必须是有限数字：' + k }
    if (Math.abs(v) > 1000) return { ok: false, error: '参数值超出 ±1000：' + k }
    out[k] = v
  }
  return { ok: true, params: out }
}

function clampInt(v, lo, hi, dflt) {
  const n = Number(v)
  if (!Number.isFinite(n)) return dflt
  return Math.max(lo, Math.min(hi, Math.round(n)))
}

/** 命令归一：接受工具参数或 HTTP body，返回可入队的 item 或 error。 */
export function normalizeCommand(body) {
  const b = (body && typeof body === 'object') ? body : {}
  let op = String(b.op || '').trim().toLowerCase()
  if (!op) op = (b.action != null && String(b.action).trim() !== '') ? 'action' : ''
  if (!op) return { ok: false, error: '缺少 op（' + OPS.join('/') + '）' }
  if (OPS.indexOf(op) < 0) return { ok: false, error: '未知 op：' + op + '。' + describeOps() }
  const note = String(b.note || '').slice(0, 40)
  if (op === 'list') return { ok: false, error: 'list 不是入队命令' }
  if (op === 'reset') return { ok: true, item: { op: 'reset', note } }
  if (op === 'action') {
    const n = normalizeAction(b.action)
    if (!n.ok) return n
    return { ok: true, item: { op: 'action', action: n.action, kind: n.kind, note } }
  }
  if (op === 'motion') {
    const group = String(b.group == null ? 'idle' : b.group).trim()
    if (!group) return { ok: false, error: 'motion 需要 group（可先 op=list 看组名）' }
    if (!PARAM_NAME_RE.test(group)) return { ok: false, error: 'motion 组名非法：' + group }
    const index = clampInt(b.index, 0, 999, 0)
    const priority = normalizePriority(b.priority)
    return { ok: true, item: { op: 'motion', group, index, priority, note } }
  }
  if (op === 'params') {
    const p = normalizeParams(b.params)
    if (!p.ok) return p
    const hold = b.hold === true
    const durationMs = clampInt(b.durationMs, 0, MAX_DURATION_MS, hold ? 0 : DEFAULT_DURATION_MS)
    const easing = String(b.easing || 'easeOut').trim()
    if (EASINGS.indexOf(easing) < 0) return { ok: false, error: '未知 easing：' + easing + '（' + EASINGS.join('/') + '）' }
    return { ok: true, item: { op: 'params', params: p.params, durationMs, easing, hold, note } }
  }
  // look
  const follow = b.follow === true
  if (follow) return { ok: true, item: { op: 'look', follow: true, note } }
  const x = Number(b.x); const y = Number(b.y)
  if (!Number.isFinite(x) && !Number.isFinite(y) && b.follow !== false) return { ok: false, error: 'look 需要 x/y（-1..1）或 follow:true/false' }
  const cx = Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0
  const cy = Number.isFinite(y) ? Math.max(-1, Math.min(1, y)) : 0
  return { ok: true, item: { op: 'look', x: cx, y: cy, follow: b.follow === false ? false : null, note } }
}

/** 从 model3.json 提取 motion 组与每组条数（op=list 用；读不到就返回空数组，不编造）。 */
export function modelMetaFromModel3(json) {
  const out = { groups: [], params: [] }
  try {
    const m = (json && json.FileReferences && json.FileReferences.Motions) || {}
    for (const k of Object.keys(m)) {
      const arr = Array.isArray(m[k]) ? m[k] : []
      out.groups.push({ group: k, count: arr.length })
    }
  } catch { /* ignore */ }
  return out
}

/** 有界命令队列：seq 单调递增；默认保留 120s / 100 条，避免旧命令在形象重新加载后被补播。 */
export function createActionQueue(opts = {}) {
  const clock = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 120000
  const max = Number(opts.max) > 0 ? Number(opts.max) : 100
  let seq = 0
  let items = []
  const prune = () => {
    const t = clock()
    items = items.filter((it) => t - it.at <= ttlMs)
  }
  return {
    push(item, meta) {
      prune()
      seq += 1
      const it = { seq, at: clock(), ...(item || {}), ...(meta || {}) }
      items.push(it)
      if (items.length > max) items = items.slice(items.length - max)
      return it
    },
    /** since 缺省/非法 → 只回 latest（新打开的形象不补播历史命令）。 */
    list(since) {
      prune()
      const s = Number(since)
      if (!Number.isFinite(s) || s < 0) return { latest: seq, items: [] }
      return { latest: seq, items: items.filter((it) => it.seq > s) }
    },
    latest() { return seq },
    size() { return items.length },
    reset() { items = []; seq = 0 },
  }
}
