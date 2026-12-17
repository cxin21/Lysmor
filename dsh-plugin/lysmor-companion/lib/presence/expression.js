/** presence/expression.js — 单一表达式写入点（§5.9 第 2/3 条、S-33）。
 *
 * 纯函数模块：不碰 DOM / Live2D 实例。
 *  - 情绪 preset 对照 code/video/static/live2d/moodface.js 的 VIVID_POOLS 与
 *    EXPR_PARAMS（PARAM_EXP2..PARAM_EXP8）。
 *  - 每帧按口型 → 表情 → 眨眼 → look 的顺序合成参数（FRAME_ORDER）。
 *  - 每个 preset 声明 overrideMouth / overrideEye / overrideLook ∈ {none, block, blend}：
 *      none  不抑制受保护层；
 *      block 受保护层参数 × (1 - amount)，amount 默认 1（完全抑制）；
 *      blend 受保护层参数 × (1 - amount)，amount 取 preset.amount，默认 0.5；
 *     若多个 override 同时作用，用 (1 - Σamount) 乘法抑制（借 three-vrm 语义，下限 0）。
 */

export const FRAME_ORDER = Object.freeze(['mouth', 'expression', 'blink', 'look'])
export const OVERRIDE_MODES = Object.freeze(['none', 'block', 'blend'])
export const DEFAULT_BLEND_AMOUNT = 0.5

function definePreset(params, overrides = {}) {
  const out = {
    params: Object.freeze({ ...params }),
    overrideMouth: overrides.overrideMouth || 'none',
    overrideEye: overrides.overrideEye || 'none',
    overrideLook: overrides.overrideLook || 'none',
  }
  if (overrides.amount !== undefined) out.amount = overrides.amount
  return Object.freeze(out)
}

/** 情绪 preset 表。params 只使用 PARAM_EXP2..PARAM_EXP8（对照 moodface.js）。
 *  happy/calm/sad/low/sleepy/tired 为基本情绪；excited/neutral 为补充。
 *  overrideEye 全部保持 none（S-33 负控：错标成 block 必须让眨眼断言变红）。 */
export const EXPRESSION_PRESETS = Object.freeze({
  neutral: definePreset({}),
  calm: definePreset({}, { overrideLook: 'none' }),
  happy: definePreset({ PARAM_EXP4: 1, PARAM_EXP5: -1 }),
  sad: definePreset({ PARAM_EXP6: 1, PARAM_EXP7: -1 }, { overrideLook: 'blend' }),
  low: definePreset({ PARAM_EXP7: -1, PARAM_EXP8: -1 }, { overrideLook: 'blend' }),
  sleepy: definePreset({ PARAM_EXP5: 1 }, { overrideLook: 'blend' }),
  tired: definePreset({ PARAM_EXP5: 1, PARAM_EXP7: 1 }, { overrideLook: 'blend' }),
  excited: definePreset({ PARAM_EXP2: 1, PARAM_EXP8: 1 }),
})

// 别名：便于调用方按语义选名。
export const EMOTION_PRESETS = EXPRESSION_PRESETS
export const PRESETS = EXPRESSION_PRESETS

function presetOf(preset) {
  if (typeof preset === 'string') return EXPRESSION_PRESETS[preset] || {}
  return preset && typeof preset === 'object' ? preset : {}
}

function pickMode(v) {
  const s = typeof v === 'string' ? v.toLowerCase() : ''
  return s === 'block' || s === 'blend' ? s : 'none'
}

/** 解析 preset 的三类 override 策略；缺省或非法值一律 none。 */
export function resolveOverride(preset) {
  const p = presetOf(preset)
  return {
    mouth: pickMode(p.overrideMouth),
    eye: pickMode(p.overrideEye),
    look: pickMode(p.overrideLook),
  }
}

function clamp01(n) {
  return Math.max(0, Math.min(1, n))
}

function amountFor(mode, source) {
  // block 固定 amount=1（完全抑制受保护层）；blend 用 preset.amount，缺省 0.5。
  if (mode === 'block') return 1
  if (mode === 'blend') {
    const raw = source && source.amount != null ? Number(source.amount) : NaN
    return Number.isFinite(raw) ? clamp01(raw) : DEFAULT_BLEND_AMOUNT
  }
  return 0
}

function normalizeParamMap(src) {
  const out = {}
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out
  for (const [key, value] of Object.entries(src)) {
    if (key === 'params' || key === 'amount' || key === 'weight' || key.startsWith('override')) continue
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    out[key] = value
  }
  return out
}

function pushRecord(records, frame, value) {
  if (!frame || FRAME_ORDER.indexOf(frame) < 0 || value == null) return
  let params
  let meta = null
  if (typeof value === 'object' && !Array.isArray(value) && value.params && typeof value.params === 'object') {
    params = normalizeParamMap(value.params)
    meta = value
  } else if (Array.isArray(value)) {
    return
  } else {
    params = normalizeParamMap(value)
  }
  records.push({ frame, params, meta })
}

function collectLayerRecords(layers) {
  const records = []
  if (Array.isArray(layers)) {
    for (const entry of layers) {
      if (!entry || typeof entry !== 'object') continue
      const frame = entry.frame || entry.layer || entry.name || entry.kind || entry.type || entry.slot
      pushRecord(records, frame, entry)
    }
    return records
  }
  if (!layers || typeof layers !== 'object') return records
  for (const frame of FRAME_ORDER) {
    if (Object.prototype.hasOwnProperty.call(layers, frame)) pushRecord(records, frame, layers[frame])
  }
  return records
}

function layerWeight(meta) {
  if (!meta) return 1
  const raw = meta.weight != null ? Number(meta.weight) : NaN
  return Number.isFinite(raw) ? clamp01(raw) : 1
}

/** 某受保护层被 override 抑制后的缩放系数：max(0, 1 - Σamount)。
 *  preset 的 override 声明与其它层的 override 声明（若有）都计入。 */
function suppressionScale(preset, field, records, targetFrame) {
  let sum = amountFor(pickMode(preset[field]), preset)
  for (const rec of records) {
    if (rec.frame === targetFrame || !rec.meta) continue
    const mode = pickMode(rec.meta[field])
    if (mode !== 'none') sum += amountFor(mode, rec.meta)
  }
  return Math.max(0, 1 - sum)
}

/** 按 FRAME_ORDER 合成一帧参数（纯函数，不改 layers / preset，返回新对象）。
 *
 * layers 支持：
 *  - 以帧名为键的对象：{ mouth:{...}, expression:{...}, blink:{...}, look:{...} }；
 *    每层可以是纯参数表，或 { params:{...}, weight?, override*?/amount? }；
 *  - 数组：[{ name|layer|kind:'mouth'|'expression'|'blink'|'look', params:{...}, ... }]。
 * preset 可以是 preset 对象、preset 名（字符串）或缺省 {}；其 params 作为表情层，
 * 写在 layers.expression 之后。后写的层覆盖先写的同名参数；
 * 受保护层（mouth←overrideMouth、blink←overrideEye、look←overrideLook）按乘法缩放。
 */
export function applyExpressionHook(layers, preset) {
  const records = collectLayerRecords(layers)
  const p = presetOf(preset)
  const presetParams = normalizeParamMap(p.params)
  const result = {}
  const fieldByFrame = { mouth: 'overrideMouth', blink: 'overrideEye', look: 'overrideLook' }
  for (const frame of FRAME_ORDER) {
    if (frame === 'expression') {
      for (const rec of records) {
        if (rec.frame !== frame) continue
        const weight = layerWeight(rec.meta)
        for (const [key, value] of Object.entries(rec.params)) result[key] = value * weight
      }
      for (const [key, value] of Object.entries(presetParams)) result[key] = value
      continue
    }
    const field = fieldByFrame[frame]
    const scale = field ? suppressionScale(p, field, records, frame) : 1
    for (const rec of records) {
      if (rec.frame !== frame) continue
      const weight = layerWeight(rec.meta)
      for (const [key, value] of Object.entries(rec.params)) result[key] = value * scale * weight
    }
  }
  return result
}
