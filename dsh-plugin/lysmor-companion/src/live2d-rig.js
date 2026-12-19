/**
 * Live2D Rig Catalog（模型画像，P2）：
 *   - buildRigCatalog({modelDir, cdi3, model3, physics, motions})：从 cdi3/model3/physics3 生成唯一可信的能力清单；
 *   - loadRigCatalog({assetsDir, runtimeParams})：与 src/index.js live2dCatalog() 相同的本地回退顺序
 *       assetsDir/model/deepseek-niang/model.model3.json（+ model.cdi3.json / physics3.json）
 *       否则 assetsDir/model/c_0120.model3.json（+ c_0120.cdi3.json / c_0120.physics3.json）；
 *   - summarizeRig(catalog, {detail, group, limit})：紧凑 summary / full 分组分页 / references 摘要。
 *
 * 本文件是 Node ESM（只读 node:fs / node:path / node:crypto），只读模型目录、绝不写入。
 *
 * 所有权事实（写死前均以 cdi3/physics3 实际内容为依据，不凭模型名猜）：
 *   - ParamMouthOpenY 归 TTS 口型电平；其他 ParamMouthForm 等归 clip。
 *   - ParamEyeLOpen/ParamEyeROpen 默认归 runtime（自动眨眼），允许 clip 用 overrideBlink:true 短时覆盖。
 *   - ParamEyeBallX/Y 与 ParamAngleX/Y/Z 归 clip（look 基线在客户端按 overrideLook 约定处理）。
 *   - physics3.json 的 PhysicsSettings[].Output[].Destination.Id 是物理输出参数：登记为 excluded（reason:'physics-output'），
 *     不进入 controls，校验器遇到这些 ID 返回 PHYSICS_OUTPUT；注意不是 Input 也不是旧版 Source 字段。
 *   - PartOpacity：cdi3.json 的 Parameters 通常不含 PartOpacity（它们在 Parts/Drawables 里）；只有 cdi3 Parameters 中
 *     确实出现以 "PartOpacity" 开头的参数时，才登记 excluded（reason:'part-opacity-direct'）。不猜、不合成不存在的参数。
 *     （校验器 live2d-motion.js 对任何 PartOpacity* 写入一律 UNOWNED_OR_LOCKED。）
 *   - gestureGroups：扫描 cdi3 Parameters 中 Id/Name 含 "Gesture" 的参数，全部互斥（exclusiveWith 为其余手势）；
 *     prop 若能从 Expression 文件内容推断（某 expression 把该手势参数置为非零，如 g4_bowl → ParamGestureBowl）则填，
 *     否则省略，不编造。固定道具 supportedProps 仅来自 model3.FileReferences.Expressions 的名称/文件内容。
 *   - 参数范围：cdi3 不带 min/max/neutral，按常见 Cubism 约定给保守默认（rangeSource:'default'）；
 *     runtimeParams:[{id,min,max,def}] 对匹配 ID 优先覆盖并标 rangeSource:'runtime'。腿部参数标 verified:false，
 *     对应 capabilities.legControls='parameter-only-unverified'，不宣称已验证的全身步态/任意抓取。
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const RIG_SCHEMA_VERSION = 1
const DEFAULT_MODEL_ID = 'deepseek-niang'
const FALLBACK_MODEL_ID = 'c_0120'
const MAX_PAGE_LIMIT = 80
const SUMMARY_REFERENCES_SAMPLE = 5

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

function safeReadJson(file) {
  try {
    const text = fs.readFileSync(file, 'utf8')
    return { ok: true, value: JSON.parse(text) }
  } catch (err) {
    const code = err && err.code
    return { ok: false, missing: code === 'ENOENT' || code === 'ENOTDIR', error: String((err && err.message) || err) }
  }
}

function resolveRef(dir, rel) {
  if (typeof rel !== 'string' || !rel) return null
  const cleaned = rel.replace(/\\/g, '/')
  const abs = path.isAbsolute(cleaned) ? cleaned : path.resolve(dir, cleaned)
  return abs
}

function defaultRange(id) {
  if (/^ParamAngle[XYZ]$/.test(id)) return { min: -30, max: 30, neutral: 0, unit: 'deg' }
  if (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen') return { min: 0, max: 1, neutral: 1, unit: 'normalized' }
  // 常见 Cubism 约定：口型开合 0..1（neutral 0），嘴型变形 -1..1（neutral 0）
  if (id === 'ParamMouthOpenY') return { min: 0, max: 1, neutral: 0, unit: 'normalized' }
  if (id === 'ParamMouthForm') return { min: -1, max: 1, neutral: 0, unit: 'normalized' }
  return { min: -1, max: 1, neutral: 0, unit: 'normalized' }
}

function ownerFor(id) {
  if (id === 'ParamMouthOpenY') return 'tts'
  if (id === 'ParamEyeLOpen' || id === 'ParamEyeROpen') return 'runtime'
  return 'clip'
}

function isLegControl(id) {
  return /^Param(Leg|Foot)/i.test(id)
}

function normalizeRuntimeParams(runtimeParams) {
  const map = new Map()
  if (Array.isArray(runtimeParams)) {
    for (const r of runtimeParams) {
      if (isPlainObject(r) && typeof r.id === 'string' && r.id) map.set(r.id, r)
    }
  } else if (isPlainObject(runtimeParams)) {
    for (const id of Object.keys(runtimeParams)) {
      const r = runtimeParams[id]
      if (isPlainObject(r)) map.set(id, r)
    }
  }
  return map
}

function stableStringify(v) {
  if (v === null || v === undefined) return 'null'
  const t = typeof v
  if (t === 'number') return Number.isFinite(v) ? JSON.stringify(v) : 'null'
  if (t === 'string' || t === 'boolean') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']'
  if (t === 'object') {
    const keys = Object.keys(v).filter((k) => typeof v[k] !== 'undefined' && typeof v[k] !== 'function').sort()
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}'
  }
  return 'null'
}

function inferModelId(modelDir, model3, explicit) {
  if (typeof explicit === 'string' && explicit) return explicit
  const base = typeof modelDir === 'string' && modelDir ? path.basename(path.resolve(modelDir)) : ''
  if (base && base !== 'model' && base !== '.' && base !== path.sep) return base
  const fr = model3 && isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
  const moc = typeof fr.Moc === 'string' ? fr.Moc : ''
  if (moc && moc.replace(/\\/g, '/').split('/').pop() !== 'model.moc3') return moc.replace(/\\/g, '/').split('/').pop().replace(/\.moc3$/i, '')
  const dis = typeof fr.DisplayInfo === 'string' ? fr.DisplayInfo : ''
  if (dis && dis.replace(/\\/g, '/').split('/').pop() !== 'model.cdi3.json') return dis.replace(/\\/g, '/').split('/').pop().replace(/\.cdi3\.json$/i, '')
  return base || 'unknown'
}

function collectPhysicsOutputs(physics) {
  const out = []
  const seen = new Set()
  if (!isPlainObject(physics) || !Array.isArray(physics.PhysicsSettings)) return out
  for (const setting of physics.PhysicsSettings) {
    if (!isPlainObject(setting) || !Array.isArray(setting.Output)) continue
    for (const o of setting.Output) {
      let id
      if (typeof o === 'string') id = o
      else if (isPlainObject(o)) {
        if (isPlainObject(o.Destination) && typeof o.Destination.Id === 'string') id = o.Destination.Id
        else if (typeof o.Id === 'string') id = o.Id
      }
      if (typeof id === 'string' && id && !seen.has(id)) { seen.add(id); out.push(id) }
    }
  }
  return out
}

function collectMotionReferences(model3, motions) {
  const refs = []
  const seen = new Set()
  const add = (f) => {
    if (typeof f !== 'string' || !f) return
    const s = f.replace(/\\/g, '/')
    if (!seen.has(s)) { seen.add(s); refs.push(s) }
  }
  const fr = model3 && isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
  const groups = isPlainObject(fr.Motions) ? fr.Motions : {}
  for (const g of Object.keys(groups)) {
    const list = Array.isArray(groups[g]) ? groups[g] : []
    for (const item of list) {
      if (typeof item === 'string') add(item)
      else if (isPlainObject(item) && typeof item.File === 'string') add(item.File)
    }
  }
  // 可选输入 motions：接受字符串数组、{file|path|File} 数组、或已解析 map（键为 motion 文件路径）。
  if (Array.isArray(motions)) {
    for (const m of motions) {
      if (typeof m === 'string') add(m)
      else if (isPlainObject(m)) add(m.file || m.path || m.File)
    }
  } else if (isPlainObject(motions)) {
    if (Array.isArray(motions.references)) {
      for (const m of motions.references) if (typeof m === 'string') add(m)
    }
    for (const k of Object.keys(motions)) {
      if (/\.motion3\.json$/i.test(k)) add(k)
    }
  }
  return refs
}

/**
 * 从 cdi3/model3/physics（已解析对象）构建 Rig Catalog。
 * 输入均为可选解析结果；modelDir 用于读 expression 文件推断道具/手势 prop 以及可按默认文件自动读取缺失的 physics。
 */
export function buildRigCatalog(input = {}) {
  const opts = isPlainObject(input) ? input : {}
  const modelDir = typeof opts.modelDir === 'string' && opts.modelDir ? path.resolve(opts.modelDir) : null
  let cdi3 = opts.cdi3
  let model3 = opts.model3
  let physics = opts.physics

  // 容忍直接传 modelDir 而不传解析结果：按约定文件名读取（失败则返回错误，不编造）。
  if ((cdi3 === undefined || model3 === undefined) && modelDir) {
    if (model3 === undefined) {
      for (const name of ['model.model3.json', 'c_0120.model3.json']) {
        const r = safeReadJson(path.join(modelDir, name))
        if (r.ok && isPlainObject(r.value)) { model3 = r.value; break }
      }
    }
    if (cdi3 === undefined) {
      const fr = model3 && isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
      const candidates = []
      if (typeof fr.DisplayInfo === 'string' && fr.DisplayInfo) candidates.push(fr.DisplayInfo)
      candidates.push('model.cdi3.json', 'c_0120.cdi3.json')
      for (const rel of candidates) {
        const abs = resolveRef(modelDir, rel)
        if (!abs) continue
        const r = safeReadJson(abs)
        if (r.ok && isPlainObject(r.value)) { cdi3 = r.value; break }
      }
    }
  }
  if (!isPlainObject(cdi3)) return { ok: false, error: 'buildRigCatalog: cdi3 必须是已解析的对象' }
  if (!isPlainObject(model3)) return { ok: false, error: 'buildRigCatalog: model3 必须是已解析的对象' }

  // physics 未显式给（undefined）且提供了 modelDir 时尝试按 model3 引用读取；null/false 表示确无物理文件。
  let physicsParsed = false
  if (physics === undefined && modelDir) {
    const fr = model3 && isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
    const rel = typeof fr.Physics === 'string' && fr.Physics ? fr.Physics : 'physics3.json'
    const abs = resolveRef(modelDir, rel)
    if (abs) {
      const r = safeReadJson(abs)
      if (r.ok && isPlainObject(r.value)) physics = r.value
      else if (!r.missing) return { ok: false, error: `physics3.json 解析失败：${r.error}` }
      else physics = null
    }
  }
  if (isPlainObject(physics)) physicsParsed = true
  else physics = null

  const groupsMap = new Map()
  if (Array.isArray(cdi3.ParameterGroups)) {
    for (const g of cdi3.ParameterGroups) {
      if (isPlainObject(g) && typeof g.Id === 'string' && g.Id) {
        groupsMap.set(g.Id, typeof g.Name === 'string' && g.Name ? g.Name : g.Id)
      }
    }
  }

  const physicsOutputIds = collectPhysicsOutputs(physics)
  const physicsOutputSet = new Set(physicsOutputIds)
  const excluded = []
  const excludedSeen = new Set()
  const addExcluded = (id, reason) => {
    if (typeof id !== 'string' || !id || excludedSeen.has(id)) return
    excludedSeen.add(id)
    excluded.push({ id, reason })
  }
  for (const id of physicsOutputIds) addExcluded(id, 'physics-output')
  const rawParams = Array.isArray(cdi3.Parameters) ? cdi3.Parameters : []
  for (const p of rawParams) {
    if (isPlainObject(p) && typeof p.Id === 'string' && p.Id.startsWith('PartOpacity')) addExcluded(p.Id, 'part-opacity-direct')
  }

  const runtimeMap = normalizeRuntimeParams(opts.runtimeParams)
  const controls = []
  const seenControls = new Set()
  const cdiParams = []
  for (const p of rawParams) {
    if (!isPlainObject(p) || typeof p.Id !== 'string' || !p.Id) continue
    cdiParams.push(p)
    const id = p.Id
    if (seenControls.has(id)) continue
    if (id === 'PartOpacity' || id.startsWith('PartOpacity')) continue // excluded，理由已在上面登记
    if (physicsOutputSet.has(id)) continue // 物理输出：excluded，绝不作为普通控制
    seenControls.add(id)
    const rawGroupId = typeof p.GroupId === 'string' ? p.GroupId : ''
    const groupName = rawGroupId ? (groupsMap.get(rawGroupId) || rawGroupId) : '未分组'
    const range = defaultRange(id)
    let rangeSource = 'default'
    const rt = runtimeMap.get(id)
    if (rt) {
      const mn = Number(rt.min)
      const mx = Number(rt.max)
      let applied = false
      if (Number.isFinite(mn) && Number.isFinite(mx) && mx > mn) {
        range.min = mn
        range.max = mx
        applied = true
      }
      const def = Number(rt.def)
      if (Number.isFinite(def)) {
        range.neutral = Math.max(range.min, Math.min(range.max, def))
        applied = true
      }
      if (applied) rangeSource = 'runtime'
    }
    const owner = ownerFor(id)
    const control = {
      id,
      label: typeof p.Name === 'string' && p.Name ? p.Name : id,
      name: typeof p.Name === 'string' && p.Name ? p.Name : id,
      group: groupName,
      groupId: rawGroupId,
      min: range.min,
      max: range.max,
      neutral: range.neutral,
      unit: range.unit,
      drive: 'normal',
      owner,
      rangeSource,
      verified: !isLegControl(id),
    }
    if (owner === 'runtime') control.overrideHint = 'overrideBlink'
    controls.push(control)
  }

  // Expressions：数量、固定道具识别、手势 prop 推断
  const fr = isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
  const expressions = Array.isArray(fr.Expressions) ? fr.Expressions.filter((e) => isPlainObject(e)) : []
  const supportedProps = []
  const propSeen = new Set()
  const addProp = (name) => {
    if (typeof name !== 'string' || !name || propSeen.has(name)) return
    propSeen.add(name)
    supportedProps.push(name)
  }
  const gestureIds = controls.filter((c) => /gesture/i.test(c.id) || /gesture/i.test(c.label || '')).map((c) => c.id)
  const gestureIdSet = new Set(gestureIds)
  const gestureProp = new Map()
  const PROP_NAME_RE = /^(?:acc|g\d+)_[A-Za-z0-9_]+$/i
  for (const e of expressions) {
    const name = typeof e.Name === 'string' ? e.Name : ''
    let params = null
    if (modelDir && typeof e.File === 'string' && e.File) {
      const abs = resolveRef(modelDir, e.File)
      if (abs) {
        const r = safeReadJson(abs)
        if (r.ok && isPlainObject(r.value) && Array.isArray(r.value.Parameters)) params = r.value.Parameters
      }
    }
    let propFromFile = false
    if (params) {
      for (const pp of params) {
        if (!isPlainObject(pp) || typeof pp.Id !== 'string') continue
        const val = Number(pp.Value)
        if (!Number.isFinite(val) || val === 0) continue
        if (/^Param(Acc|Gesture|Prop)/i.test(pp.Id)) propFromFile = true
        if (gestureIdSet.has(pp.Id) && name && !gestureProp.has(pp.Id)) gestureProp.set(pp.Id, name)
      }
    }
    if (name && (PROP_NAME_RE.test(name) || propFromFile)) addProp(name)
  }
  const gestureGroups = gestureIds.map((id) => {
    const g = { id, exclusiveWith: gestureIds.filter((x) => x !== id) }
    if (gestureProp.has(id)) g.prop = gestureProp.get(id)
    return g
  })

  const motionGroups = Object.keys(isPlainObject(fr.Motions) ? fr.Motions : {})
  const references = collectMotionReferences(model3, opts.motions)
  const modelId = inferModelId(modelDir, model3, opts.modelId)
  const capabilities = {
    freeClip: controls.length > 0,
    cameraTracks: true,
    stageTracks: true,
    armControls: 'parameter-only',
    legControls: 'parameter-only-unverified',
    arbitraryObjectGrab: false,
    walk: false,
    supportedProps: supportedProps.slice(),
  }
  const hashPayload = stableStringify({
    schemaVersion: RIG_SCHEMA_VERSION,
    modelId,
    cdi3,
    model3,
    physics,
    references,
  })
  const modelHash = 'sha256:' + crypto.createHash('sha256').update(hashPayload, 'utf8').digest('hex')

  return {
    ok: true,
    op: 'rig',
    schemaVersion: RIG_SCHEMA_VERSION,
    modelId,
    modelHash,
    capabilities,
    controls,
    excluded,
    ownership: {
      mouth: 'tts',
      eyeBlink: 'runtime',
      look: 'clip-or-follow',
      physicsOutputs: 'physics-only',
    },
    gestureGroups,
    supportedProps: supportedProps.slice(),
    motionGroups,
    expressions: expressions.length,
    references,
    physicsParsed,
  }
}

function readModelSet(assetsDir) {
  const root = path.resolve(assetsDir)
  const modelRoot = path.join(root, 'model')
  const primaryDir = path.join(modelRoot, DEFAULT_MODEL_ID)
  const primaryFile = path.join(primaryDir, 'model.model3.json')
  let modelDir = null
  let modelId = null
  let model3 = null

  const primary = safeReadJson(primaryFile)
  if (primary.ok && isPlainObject(primary.value)) {
    modelDir = primaryDir; modelId = DEFAULT_MODEL_ID; model3 = primary.value
  } else {
    const fbFile = path.join(modelRoot, 'c_0120.model3.json')
    const fb = safeReadJson(fbFile)
    if (fb.ok && isPlainObject(fb.value)) {
      modelDir = modelRoot; modelId = FALLBACK_MODEL_ID; model3 = fb.value
    } else {
      if (!primary.missing && !primary.ok) return { ok: false, error: `无法解析 ${primaryFile}: ${primary.error}` }
      if (!fb.missing && !fb.ok) return { ok: false, error: `无法解析 ${fbFile}: ${fb.error}` }
      if (fb.ok && !isPlainObject(fb.value)) return { ok: false, error: `${fbFile} 不是 JSON 对象` }
      if (primary.ok && !isPlainObject(primary.value)) return { ok: false, error: `${primaryFile} 不是 JSON 对象` }
      return null
    }
  }

  const fr = isPlainObject(model3.FileReferences) ? model3.FileReferences : {}
  const cdiRel = typeof fr.DisplayInfo === 'string' && fr.DisplayInfo
    ? fr.DisplayInfo
    : (modelId === DEFAULT_MODEL_ID ? 'model.cdi3.json' : 'c_0120.cdi3.json')
  const cdiAbs = resolveRef(modelDir, cdiRel)
  let cdiRes = cdiAbs ? safeReadJson(cdiAbs) : { ok: false, missing: true, error: 'missing DisplayInfo' }
  if (!cdiRes.ok && modelId === DEFAULT_MODEL_ID && cdiRel !== 'model.cdi3.json') {
    const alt = safeReadJson(path.join(modelDir, 'model.cdi3.json'))
    if (alt.ok) cdiRes = alt
  }
  if (!cdiRes.ok) return { ok: false, error: `无法读取 cdi3（${cdiAbs || cdiRel}）：${cdiRes.error || 'unknown error'}` }
  if (!isPlainObject(cdiRes.value)) return { ok: false, error: `cdi3（${cdiAbs || cdiRel}）不是 JSON 对象` }
  if (!Array.isArray(cdiRes.value.Parameters)) return { ok: false, error: `cdi3（${cdiAbs || cdiRel}）缺少 Parameters 数组` }

  const physRel = typeof fr.Physics === 'string' && fr.Physics
    ? fr.Physics
    : (modelId === DEFAULT_MODEL_ID ? 'physics3.json' : 'c_0120.physics3.json')
  const physAbs = resolveRef(modelDir, physRel)
  let physics = null
  if (physAbs) {
    const pRes = safeReadJson(physAbs)
    if (pRes.ok) {
      if (!isPlainObject(pRes.value)) return { ok: false, error: `physics 文件（${physAbs}）不是 JSON 对象` }
      physics = pRes.value
    } else if (!pRes.missing) {
      return { ok: false, error: `physics 文件（${physAbs}）解析失败：${pRes.error}` }
    }
  }
  return { ok: true, modelDir, modelId, cdi3: cdiRes.value, model3, physics }
}

/** 兼容用：loadRigCatalog 每次直接读取本地文件（不保留陈旧缓存），此函数保留为无副作用的 API。 */
export function clearRigCache() {
}

/**
 * 读取本地 Live2D 资产目录生成 Rig Catalog。
 * 找不到任何 model3（deepseek-niang 与 c_0120 都不存在）→ 返回 null；
 * 文件存在但解析失败/缺 cdi3 → 返回 {ok:false,error}；不抛未捕获异常、不编造控制。
 */
export function loadRigCatalog(input = {}) {
  try {
    const opts = isPlainObject(input) ? input : {}
    const assetsDir = opts.assetsDir
    if (typeof assetsDir !== 'string' || !assetsDir) return null
    const root = path.resolve(assetsDir)
    // 每次读取本地小 JSON（cdi3/model3/physics/expressions 合计仅几百 KB 内），避免测试夹具或模型热更新后缓存陈旧。
    const base = readModelSet(root)
    if (base && base.ok === false) return { ok: false, error: base.error }
    if (!base) return null
    const cat = buildRigCatalog({
      modelDir: base.modelDir,
      modelId: base.modelId,
      cdi3: base.cdi3,
      model3: base.model3,
      physics: base.physics,
      runtimeParams: opts.runtimeParams,
    })
    if (!cat || cat.ok === false) return cat || { ok: false, error: 'buildRigCatalog 失败' }
    return cat
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) }
  }
}

function clampLimit(limit) {
  const n = Number(limit)
  if (!Number.isFinite(n)) return MAX_PAGE_LIMIT
  return Math.max(1, Math.min(MAX_PAGE_LIMIT, Math.floor(n)))
}

function normalizeOffset(offset) {
  const n = Number(offset)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.floor(n)
}

/**
 * summarizeRig(catalog, {detail='summary', group, limit=80, offset=0})
 *  - summary：紧凑目录（<~4000 字符），只含模型标识/能力/组名与计数/手势组/道具/入口；
 *  - full：按 group（匹配组名或 GroupId）过滤后的 controls 定义分页，单页最多 min(limit,80) 条；
 *  - references：references 分页 + motionGroups/gestureGroups/supportedProps。
 */
export function summarizeRig(catalog, options = {}) {
  if (!isPlainObject(catalog)) return { ok: false, error: 'catalog 为空或无效' }
  const opts = isPlainObject(options) ? options : {}
  const detail = typeof opts.detail === 'string' && opts.detail ? opts.detail : 'summary'
  const controls = Array.isArray(catalog.controls) ? catalog.controls : []
  const references = Array.isArray(catalog.references) ? catalog.references : []
  const capabilities = isPlainObject(catalog.capabilities) ? catalog.capabilities : {}
  const supportedProps = Array.isArray(catalog.supportedProps) ? catalog.supportedProps : (Array.isArray(capabilities.supportedProps) ? capabilities.supportedProps : [])
  const gestureGroups = Array.isArray(catalog.gestureGroups) ? catalog.gestureGroups : []
  const motionGroups = Array.isArray(catalog.motionGroups) ? catalog.motionGroups : []
  const expressions = isFiniteNumber(catalog.expressions) ? catalog.expressions : 0

  if (detail === 'summary') {
    const groupMap = new Map()
    for (const c of controls) {
      if (!isPlainObject(c)) continue
      const name = typeof c.group === 'string' && c.group ? c.group : '未分组'
      const id = typeof c.groupId === 'string' ? c.groupId : ''
      const key = `${id}\u0000${name}`
      if (!groupMap.has(key)) groupMap.set(key, { id, name, count: 0 })
      groupMap.get(key).count++
    }
    const groups = Array.from(groupMap.values()).map((g) => (g.id ? { id: g.id, name: g.name, count: g.count } : { name: g.name, count: g.count }))
    const sample = references.slice(0, SUMMARY_REFERENCES_SAMPLE)
    const firstGroup = groups.length ? (groups[0].id || groups[0].name) : ''
    const out = {
      ok: true,
      op: 'rig',
      schemaVersion: RIG_SCHEMA_VERSION,
      detail: 'summary',
      modelId: catalog.modelId || 'unknown',
      modelHash: typeof catalog.modelHash === 'string' ? catalog.modelHash : '',
      physicsParsed: catalog.physicsParsed === true,
      totalControls: controls.length,
      controlsCount: controls.length,
      excludedCount: Array.isArray(catalog.excluded) ? catalog.excluded.length : 0,
      groups,
      capabilities: {
        freeClip: capabilities.freeClip === true,
        cameraTracks: capabilities.cameraTracks !== false,
        stageTracks: capabilities.stageTracks !== false,
        armControls: capabilities.armControls || 'parameter-only',
        legControls: capabilities.legControls || 'parameter-only-unverified',
        arbitraryObjectGrab: capabilities.arbitraryObjectGrab === true,
        walk: capabilities.walk === true,
        supportedProps: supportedProps.slice(),
      },
      supportedProps: supportedProps.slice(),
      gestureGroups: gestureGroups.map((g) => (isPlainObject(g) ? { id: g.id, ...(g.prop !== undefined ? { prop: g.prop } : {}), exclusiveWith: Array.isArray(g.exclusiveWith) ? g.exclusiveWith.slice() : [] } : g)),
      motionGroups: motionGroups.slice(),
      expressions,
      references: { count: references.length, sample, truncated: references.length > sample.length },
      examples: {
        full: { detail: 'full', ...(firstGroup ? { group: firstGroup } : {}), limit: MAX_PAGE_LIMIT },
        references: { detail: 'references', limit: 20 },
      },
    }
    return out
  }

  if (detail === 'full') {
    const groupFilter = typeof opts.group === 'string' && opts.group.trim() ? opts.group.trim() : null
    const limit = clampLimit(opts.limit)
    const offset = normalizeOffset(opts.offset)
    let all = controls
    if (groupFilter) {
      const lower = groupFilter.toLowerCase()
      all = controls.filter((c) => isPlainObject(c) && (
        c.group === groupFilter || c.groupId === groupFilter ||
        (typeof c.group === 'string' && c.group.toLowerCase() === lower) ||
        (typeof c.groupId === 'string' && c.groupId.toLowerCase() === lower) ||
        (groupFilter === '未分组' && !c.groupId)
      ))
    }
    const page = all.slice(offset, offset + limit)
    const out = {
      ok: true,
      op: 'rig',
      schemaVersion: RIG_SCHEMA_VERSION,
      detail: 'full',
      modelId: catalog.modelId || 'unknown',
      modelHash: typeof catalog.modelHash === 'string' ? catalog.modelHash : '',
      group: groupFilter,
      total: all.length,
      offset,
      limit,
      count: page.length,
      returned: page.length,
      hasMore: offset + page.length < all.length,
      controls: page.map((c) => ({ ...c })),
    }
    if (out.hasMore) out.nextOffset = offset + page.length
    if (groupFilter && all.length === 0) {
      out.availableGroups = Array.from(new Set(controls.map((c) => (c && (c.groupId || c.group)) || '未分组'))).slice(0, 24)
    }
    return out
  }

  if (detail === 'references') {
    const limit = clampLimit(opts.limit)
    const offset = normalizeOffset(opts.offset)
    const page = references.slice(offset, offset + limit)
    const out = {
      ok: true,
      op: 'rig',
      schemaVersion: RIG_SCHEMA_VERSION,
      detail: 'references',
      modelId: catalog.modelId || 'unknown',
      modelHash: typeof catalog.modelHash === 'string' ? catalog.modelHash : '',
      physicsParsed: catalog.physicsParsed === true,
      total: references.length,
      offset,
      limit,
      count: page.length,
      returned: page.length,
      hasMore: offset + page.length < references.length,
      references: page,
      motionGroups: motionGroups.slice(),
      expressions,
      gestureGroups: gestureGroups.map((g) => (isPlainObject(g) ? { id: g.id, ...(g.prop !== undefined ? { prop: g.prop } : {}), exclusiveWith: Array.isArray(g.exclusiveWith) ? g.exclusiveWith.slice() : [] } : g)),
      supportedProps: supportedProps.slice(),
    }
    if (out.hasMore) out.nextOffset = offset + page.length
    return out
  }

  return { ok: false, error: `未知 detail "${detail}"；仅支持 summary/full/references` }
}
