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
import { EMOTIONS, resolveEmotion, describeEmotions } from './emotion.js'

export const OPS = ['list', 'rig', 'animate', 'workshop', 'action', 'motion', 'params', 'look', 'expression', 'emotion', 'perform', 'camera', 'stage', 'reset']
/** 小窗即相机取景框：默认上半身近景，LLM 可显式换焦段/平移镜头（camera）并让角色在框内移动站位（stage）。 */
export const CAMERA_PRESETS = ['face', 'bust', 'half', 'full']
export const DEFAULT_CAMERA = Object.freeze({ preset: 'bust', zoom: 1, x: 0, y: 0 })
export const CAMERA_RANGES = Object.freeze({ zoom: [0.6, 2.2], x: [-1, 1], y: [-1, 1] })
export const DEFAULT_STAGE = Object.freeze({ x: 0, y: 0, scale: 1 })
export const STAGE_RANGES = Object.freeze({ x: [-1, 1], y: [-1, 1], scale: [0.6, 1.6] })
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
  { id: 'angry', label: '生气', note: '皱眉鼓脸表达不满', ms: 1400, tracks: [
    { id: 'ParamMouthForm', keys: [[0, 0], [0.25, -0.55], [0.75, -0.55], [1, 0]] },
    { id: 'ParamBrowLY', keys: [[0, 0], [0.25, -0.35], [0.75, -0.35], [1, 0]] },
    { id: 'ParamBrowRY', keys: [[0, 0], [0.25, -0.35], [0.75, -0.35], [1, 0]] },
    { id: 'ParamAngleZ', keys: [[0, 0], [0.25, -5], [0.75, -5], [1, 0]] },
  ] },
  { id: 'think', label: '思考', note: '若有所思地偏头', ms: 1600, tracks: [
    { id: 'ParamAngleX', keys: [[0, 0], [0.3, 8], [0.8, 8], [1, 0]] },
    { id: 'ParamAngleY', keys: [[0, 0], [0.3, -5], [0.8, -5], [1, 0]] },
    { id: 'ParamEyeBallX', keys: [[0, 0], [0.3, 0.35], [0.8, 0.35], [1, 0]] },
    { id: 'ParamMouthForm', keys: [[0, 0], [0.3, -0.2], [0.8, -0.2], [1, 0]] },
  ] },
  { id: 'wink', label: '眨眼', note: '俏皮地眨一只眼', ms: 1000, tracks: [
    { id: 'ParamEyeLOpen', keys: [[0, 1], [0.25, 0.05], [0.7, 0.05], [1, 1]] },
    { id: 'ParamMouthForm', keys: [[0, 0], [0.25, 0.75], [0.75, 0.75], [1, 0]] },
  ] },
  { id: 'sleepy', label: '困倦', note: '眼睛半闭打瞌睡', ms: 1800, tracks: [
    { id: 'ParamEyeLOpen', keys: [[0, 1], [0.3, 0.15], [0.8, 0.15], [1, 1]] },
    { id: 'ParamEyeROpen', keys: [[0, 1], [0.3, 0.15], [0.8, 0.15], [1, 1]] },
    { id: 'ParamAngleY', keys: [[0, 0], [0.3, 7], [0.8, 7], [1, 0]] },
    { id: 'ParamMouthForm', keys: [[0, 0], [0.3, 0.25], [0.8, 0.25], [1, 0]] },
  ] },
  { id: 'heart', label: '心动', note: '眼睛发亮满是喜欢', ms: 1600, tracks: [
    { id: 'ParamMouthForm', keys: [[0, 0], [0.25, 0.85], [0.8, 0.85], [1, 0]] },
    { id: 'ParamEyeLOpen', keys: [[0, 1], [0.25, 0.82], [0.8, 0.82], [1, 1]] },
    { id: 'ParamEyeROpen', keys: [[0, 1], [0.25, 0.82], [0.8, 0.82], [1, 1]] },
    { id: 'ParamAngleZ', keys: [[0, 0], [0.3, 6], [0.75, 6], [1, 0]] },
  ] },
  { id: 'pout', label: '嘟嘴', note: '鼓起脸颊撒娇', ms: 1400, tracks: [
    { id: 'ParamMouthForm', keys: [[0, 0], [0.25, -0.5], [0.75, -0.5], [1, 0]] },
    { id: 'ParamAngleX', keys: [[0, 0], [0.3, -5], [0.75, -5], [1, 0]] },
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
  '生气': 'angry', '皱眉': 'angry',
  '思考': 'think', '沉思': 'think',
  '眨眼': 'wink', '俏皮': 'wink',
  '困': 'sleepy', '困倦': 'sleepy',
  '心动': 'heart', '喜欢': 'heart',
  '嘟嘴': 'pout', '撒娇': 'pout',
}

const BY_KEY = new Map()
for (const m of MOTIONS) { BY_KEY.set(m.id.toLowerCase(), { id: m.id, kind: 'motion' }); if (m.label) BY_KEY.set(m.label, { id: m.id, kind: 'motion' }) }
for (const p of PRESETS) { BY_KEY.set(p.id.toLowerCase(), { id: p.id, kind: 'preset' }); if (p.label) BY_KEY.set(p.label, { id: p.id, kind: 'preset' }) }
for (const k of Object.keys(EXTRA_ALIASES)) BY_KEY.set(k, BY_KEY.get(EXTRA_ALIASES[k]) || null)

function motionGroupName(g) {
  return String(g && typeof g === 'object' ? (g.group || g.name || '') : g || '').trim()
}
function availableMotionIds(ctx) {
  if (!ctx || !Array.isArray(ctx.motionGroups)) return null
  return new Set(ctx.motionGroups.map((g) => motionGroupName(g).toLowerCase()).filter(Boolean))
}
function canonicalMotionGroup(input, ctx) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) return ''
  if (!ctx || !Array.isArray(ctx.motionGroups)) return raw
  const r = raw.toLowerCase()
  for (const g of ctx.motionGroups) {
    const name = motionGroupName(g)
    if (name && name.toLowerCase() === r) return name
  }
  return ''
}
function expressionEntries(ctx) {
  if (!ctx || !Array.isArray(ctx.expressions)) return null
  const out = []
  for (const e of ctx.expressions) {
    if (e && typeof e === 'object') {
      const name = String(e.name || e.Name || '').trim()
      const label = String(e.label || e.Label || '').trim()
      const file = String(e.file || e.File || '').trim()
      const stem = file ? file.split(/[\\/]/).pop().replace(/\.exp3\.json$/i, '') : ''
      if (name) out.push({ name, label, file, stem })
    } else {
      const name = String(e || '').trim()
      if (name) out.push({ name, label: '', file: '', stem: '' })
    }
  }
  return out
}
export function availableExpressions(ctx) {
  const list = expressionEntries(ctx)
  if (!list) return null
  return list.map((e) => ({ name: e.name, label: e.label || e.name }))
}
function canonicalExpression(input, ctx) {
  const raw = String(input == null ? '' : input).trim()
  if (!raw) return ''
  const list = expressionEntries(ctx)
  if (!list) return raw
  const r = raw.toLowerCase()
  for (const e of list) {
    if ([e.name, e.label, e.stem].some((v) => v && v.toLowerCase() === r)) return e.name
  }
  return ''
}
export function allowedActions(ctx) {
  const avail = availableMotionIds(ctx)
  const motions = MOTIONS.filter((m) => !avail || avail.has(m.id.toLowerCase())).map((m) => m.id)
  if (ctx && Array.isArray(ctx.motionGroups)) {
    const seen = new Set(MOTIONS.map((m) => m.id.toLowerCase()))
    for (const g of ctx.motionGroups) {
      const name = motionGroupName(g)
      if (name && !seen.has(name.toLowerCase())) { motions.push(name); seen.add(name.toLowerCase()) }
    }
  }
  return { motions, presets: PRESETS.map((p) => p.id), emotions: EMOTIONS.map((e) => e.id) }
}

/** 动作名归一：接受 id（大小写不敏感）、中文标签与少量同义词；其它一律拒绝并给出可用清单。 */
export function normalizeAction(input, ctx) {
  const raw = input == null ? '' : String(input).trim()
  if (!raw) return { ok: false, error: 'action 不能为空', allowed: allowedActions(ctx) }
  const hit = BY_KEY.get(raw) || BY_KEY.get(raw.toLowerCase())
  if (hit && hit.id) {
    if (hit.kind === 'motion') {
      const avail = availableMotionIds(ctx)
      if (avail && !avail.has(String(hit.id).toLowerCase())) {
        return { ok: false, error: '当前形象不支持模型动作：' + hit.id + '（可用 motion：' + [...avail].join('/') + '；可用参数预设：' + PRESETS.map((p) => p.id).join('/') + '）', allowed: allowedActions(ctx) }
      }
    }
    return { ok: true, action: hit.id, kind: hit.kind }
  }
  // 模型自己的 motion 组（可能含空格/中文，如 Upper Wave、招手）也允许作为语义 action 直接播。
  if (ctx && Array.isArray(ctx.motionGroups)) {
    const dyn = canonicalMotionGroup(raw, ctx)
    if (dyn) return { ok: true, action: dyn, kind: 'motion' }
  }
  return { ok: false, error: '未知动作：' + raw, allowed: allowedActions(ctx) }
}

export function describeActions() {
  const m = MOTIONS.map((x) => x.id + '（' + x.label + '）').join('、')
  const p = PRESETS.map((x) => x.id + '（' + x.label + '）').join('、')
  return '模型动作：' + m + '；参数动作：' + p + '；情绪：' + describeEmotions()
}

export function describeOps() {
  return '可用 op：list（列出动作 / 情绪 / 参数 / motion 组 / 表情 / 镜头与站位范围）、action（语义动作）、motion（指定 motion 组与下标）、params（任意参数直写）、look（视线朝向）、expression（模型表情，支持 canonical 名/中文标签）、emotion（情绪：同时驱动表情与声音语气）、perform（组合编排多步动作）、camera（小窗取景：preset=face/bust/half/full、zoom 0.6..2.2、x/y 镜头偏移 -1..1）、stage（角色在取景框内移动/缩放：x/y -1..1、scale 0.6..1.6）、reset（清掉表演覆盖并把镜头/站位复位到默认 bust）'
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
    const raw = input[k]
    if (typeof raw !== 'number' && (typeof raw !== 'string' || raw.trim() === '')) return { ok: false, error: '参数值必须是数字（不接受 null/布尔/对象）：' + k }
    const v = Number(raw)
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
export function normalizeCommand(body, ctx) {
  const b = (body && typeof body === 'object') ? body : {}
  let op = String(b.op || '').trim().toLowerCase()
  if (!op) op = (b.action != null && String(b.action).trim() !== '') ? 'action' : ''
  if (!op) return { ok: false, error: '缺少 op（' + OPS.join('/') + '）' }
  if (OPS.indexOf(op) < 0) return { ok: false, error: '未知 op：' + op + '。' + describeOps() }
  const note = String(b.note || '').slice(0, 40)
  if (op === 'list') return { ok: false, error: 'list 不是入队命令' }
  if (op === 'rig') return { ok: false, error: 'rig 是只读模型画像查询，不入队' }
  if (op === 'animate') return { ok: false, error: 'animate 需经 lysmor_live2d 工具校验编译器下发（不能直接入队）' }
  if (op === 'reset') return { ok: true, item: { op: 'reset', note } }
  if (op === 'action') {
    const n = normalizeAction(b.action, ctx)
    if (!n.ok) return n
    return { ok: true, item: { op: 'action', action: n.action, kind: n.kind, note } }
  }
  if (op === 'motion') {
    const rawGroup = String(b.group == null ? 'idle' : b.group).trim()
    if (!rawGroup) return { ok: false, error: 'motion 需要 group（可先 op=list 看组名）' }
    if (!/^[^\u0000-\u001F\u007F]{1,64}$/.test(rawGroup)) return { ok: false, error: 'motion 组名非法：' + rawGroup }
    const avail = availableMotionIds(ctx)
    const group = avail ? canonicalMotionGroup(rawGroup, ctx) : rawGroup
    if (!group) return { ok: false, error: '当前形象没有 motion 组：' + rawGroup + '（可用：' + ([...avail].join('/') || '无') + '）' }
    const index = clampInt(b.index, 0, 999, 0)
    const priority = normalizePriority(b.priority)
    if (priority === 0) return { ok: false, error: 'motion priority 不能为 0（0=NONE 不会播放）；请用 1..3' }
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
  if (op === 'expression') {
    const rawName = String(b.name == null ? (b.expression == null ? '' : b.expression) : b.name).trim()
    if (!rawName) return { ok: false, error: 'expression 需要 name（可先 op=list 看模型表达式列表）' }
    if (!/^[^\u0000-\u001F\u007F]{1,64}$/.test(rawName)) return { ok: false, error: 'expression 名称非法：' + rawName }
    const exList = expressionEntries(ctx)
    let name = rawName
    if (exList) {
      name = canonicalExpression(rawName, ctx)
      if (!name) {
        const availText = exList.map((e) => e.label && e.label !== e.name ? e.name + '(' + e.label + ')' : e.name).join('/') || '无'
        return { ok: false, error: '当前形象没有表情：' + rawName + '（可用：' + availText + '）' }
      }
    } else if (!/^[A-Za-z0-9_\-]{1,48}$/.test(rawName)) {
      return { ok: false, error: 'expression 名称非法：' + rawName }
    }
    return { ok: true, item: { op: 'expression', name, note } }
  }
  if (op === 'emotion') {
    const raw = b.emotion != null ? b.emotion : b.action
    const e = resolveEmotion(raw)
    if (!e) return { ok: false, error: '未知情绪：' + String(raw == null ? '' : raw) + '。可用：' + describeEmotions() }
    const iv = Number(b.intensity)
    const intensity = Number.isFinite(iv) ? Math.max(0, Math.min(1, iv)) : 0.6
    return { ok: true, item: { op: 'emotion', emotion: e.id, label: e.label, preset: e.preset, expression: e.expression || null, intensity, note } }
  }
  if (op === 'perform') {
    const rawSteps = Array.isArray(b.steps) ? b.steps : []
    if (!rawSteps.length) return { ok: false, error: 'perform 需要 steps 数组（1..8 步）' }
    if (rawSteps.length > 8) return { ok: false, error: 'perform 最多 8 步' }
    const steps = []
    let elapsed = 0
    for (const raw of rawSteps) {
      if (!raw || typeof raw !== 'object') return { ok: false, error: 'perform 的每一步必须是对象' }
      const subOp = String(raw.op || '').trim().toLowerCase()
      if (subOp === 'list' || subOp === 'perform') return { ok: false, error: 'perform 不能嵌套 list/perform' }
      const n = normalizeCommand(Object.assign({}, raw, { note: undefined }), ctx)
      if (!n.ok) return { ok: false, error: 'perform 第 ' + (steps.length + 1) + ' 步无效：' + n.error }
      const delay = clampInt(raw.delayMs, 0, 5000, 0)
      elapsed += delay
      steps.push(Object.assign({}, n.item, { delayMs: elapsed }))
    }
    return { ok: true, item: { op: 'perform', steps, note } }
  }
  if (op === 'camera') {
    const item = { op: 'camera', note }
    let any = false
    if (b.preset != null) {
      const p = String(b.preset).trim().toLowerCase()
      if (!CAMERA_PRESETS.includes(p)) return { ok: false, error: '未知镜头 preset：' + b.preset + '（可用：' + CAMERA_PRESETS.join('/') + '）' }
      item.preset = p; any = true
    }
    for (const key of ['zoom', 'x', 'y']) {
      if (b[key] == null) continue
      const raw = b[key]
      if (typeof raw === 'string' && raw.trim() === '') return { ok: false, error: 'camera.' + key + ' 必须是有限数字' }
      const v = Number(raw)
      if (!Number.isFinite(v)) return { ok: false, error: 'camera.' + key + ' 必须是有限数字' }
      const range = CAMERA_RANGES[key]
      item[key] = Math.max(range[0], Math.min(range[1], v)); any = true
    }
    if (!any) return { ok: false, error: 'camera 需要 preset/zoom/x/y 至少一个' }
    return { ok: true, item }
  }
  if (op === 'stage') {
    const item = { op: 'stage', note }
    let any = false
    for (const key of ['x', 'y', 'scale']) {
      if (b[key] == null) continue
      const raw = b[key]
      if (typeof raw === 'string' && raw.trim() === '') return { ok: false, error: 'stage.' + key + ' 必须是有限数字' }
      const v = Number(raw)
      if (!Number.isFinite(v)) return { ok: false, error: 'stage.' + key + ' 必须是有限数字' }
      const range = STAGE_RANGES[key]
      item[key] = Math.max(range[0], Math.min(range[1], v)); any = true
    }
    if (!any) return { ok: false, error: 'stage 需要 x/y/scale 至少一个' }
    return { ok: true, item }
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
  const out = { groups: [], params: [], expressions: [] }
  try {
    const m = (json && json.FileReferences && json.FileReferences.Motions) || {}
    for (const k of Object.keys(m)) {
      const arr = Array.isArray(m[k]) ? m[k] : []
      out.groups.push({ group: k, count: arr.length })
    }
    const ex = (json && json.FileReferences && json.FileReferences.Expressions) || []
    if (Array.isArray(ex)) {
      for (const e of ex) {
        if (e && typeof e.Name === 'string' && e.Name) out.expressions.push({ name: e.Name, label: typeof e.Label === 'string' ? e.Label : '', file: String(e.File || '') })
      }
    }
  } catch { /* ignore */ }
  return out
}

export { EMOTIONS }

/** 有界命令队列：seq 单调递增；默认保留 120s / 100 条，避免旧命令在形象重新加载后被补播。 */
export function createActionQueue(opts = {}) {
  const clock = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const ttlMs = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : 120000
  const max = Number(opts.max) > 0 ? Number(opts.max) : 100
  let seq = 0
  let items = []
  const prune = () => {
    const t = clock()
    // P1：每个条目可带更短的自身 TTL（如 animate 15s）；旧命令仍用队列默认 120s。
    items = items.filter((it) => t - it.at <= (Number(it.ttlMs) > 0 ? Number(it.ttlMs) : ttlMs))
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
