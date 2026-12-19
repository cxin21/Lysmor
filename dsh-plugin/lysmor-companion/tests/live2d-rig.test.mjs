/** live2d-rig.js：合成 fixtures（cdi3/model3/physics/expressions）与本地真实模型 assets 的 Rig Catalog / summary / full 分页测试。只读模型目录。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRigCatalog, loadRigCatalog, summarizeRig, clearRigCache } from '../src/live2d-rig.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const REAL_ASSETS = path.join(PLUGIN_ROOT, 'assets', 'live2d')

function makeTempDir(prefix = 'lysmor-rig-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  return dir
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
}

function miniCdi({ withPhysicsParam = true, withPartOpacity = true } = {}) {
  const params = [
    { Id: 'ParamAngleX', Name: '角度 X', GroupId: 'ParamGroupFace' },
    { Id: 'ParamAngleY', Name: '角度 Y', GroupId: 'ParamGroupFace' },
    { Id: 'ParamAngleZ', Name: '角度 Z', GroupId: 'ParamGroupFace' },
    { Id: 'ParamEyeLOpen', Name: '左眼开合', GroupId: 'ParamGroupEyes' },
    { Id: 'ParamEyeROpen', Name: '右眼开合', GroupId: 'ParamGroupEyes' },
    { Id: 'ParamEyeBallX', Name: '眼球 X', GroupId: 'ParamGroupEyes' },
    { Id: 'ParamEyeBallY', Name: '眼球 Y', GroupId: 'ParamGroupEyes' },
    { Id: 'ParamMouthOpenY', Name: '口型开合', GroupId: 'ParamGroupMouth' },
    { Id: 'ParamMouthForm', Name: '嘴型', GroupId: 'ParamGroupMouth' },
    { Id: 'ParamArmRA', Name: '右大臂', GroupId: 'ParamGroupSkeleton' },
    { Id: 'ParamLegLA', Name: '左大腿', GroupId: 'ParamGroupSkeleton' },
    { Id: 'ParamFootR', Name: '右脚', GroupId: 'ParamGroupSkeleton' },
    { Id: 'ParamGestureBowl', Name: 'G4 捧饭碗开关', GroupId: '' },
    { Id: 'ParamGestureWave', Name: 'G1 招手开关', GroupId: '' },
    { Id: 'ParamGestureCheer', Name: 'G2 加油开关', GroupId: '' },
    { Id: 'ParamWaveSwing', Name: 'G1 招手摆动', GroupId: '' },
  ]
  if (withPartOpacity) params.push({ Id: 'PartOpacityBody', Name: '身体透明度', GroupId: 'ParamGroupBody' })
  if (withPhysicsParam) params.push({ Id: 'ParamPhysicsOut', Name: '物理输出末端', GroupId: '' })
  return {
    Version: 3,
    Parameters: params,
    ParameterGroups: [
      { Id: 'ParamGroupFace', Name: '面部' },
      { Id: 'ParamGroupEyes', Name: '眼睛' },
      { Id: 'ParamGroupMouth', Name: '嘴巴' },
      { Id: 'ParamGroupSkeleton', Name: '骨骼' },
      { Id: 'ParamGroupBody', Name: '身体' },
    ],
    Parts: [{ Id: 'PartBody', Name: '身体' }],
  }
}

function miniModel3() {
  return {
    Version: 3,
    FileReferences: {
      Moc: 'model.moc3',
      Physics: 'physics3.json',
      DisplayInfo: 'model.cdi3.json',
      Motions: {
        idle: [{ File: 'motions/idle.motion3.json' }],
        Wave: [{ File: 'motions/wave.motion3.json', FadeInTime: 0.2 }],
        Bowl: [{ File: 'motions/bowl.motion3.json' }],
      },
      Expressions: [
        { Name: 'g4_bowl', Label: '捧饭碗', File: 'expressions/g4_bowl.exp3.json' },
        { Name: 'g1_wave', Label: '招手', File: 'expressions/g1_wave.exp3.json' },
        { Name: 'g2_cheer', Label: '加油', File: 'expressions/g2_cheer.exp3.json' },
        { Name: 'acc_rice', Label: '饰品 饭粒', File: 'expressions/acc_rice.exp3.json' },
        { Name: 'smile', Label: '笑眼', File: 'expressions/smile.exp3.json' },
      ],
    },
    Groups: [
      { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeLOpen', 'ParamEyeROpen'] },
      { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
    ],
  }
}

function miniPhysics() {
  return {
    Version: 3,
    Meta: { PhysicsSettingCount: 1, Fps: 60 },
    PhysicsSettings: [
      {
        Id: 'PhysicsHair',
        // Input 里的 ParamEyeLOpen/ParamAngleZ 不受影响；只有 Output.Destination.Id 才是物理输出
        Input: [
          { Source: { Target: 'Parameter', Id: 'ParamEyeLOpen' }, Weight: 100 },
          { Source: { Target: 'Parameter', Id: 'ParamAngleZ' }, Weight: 100 },
        ],
        Output: [
          { Destination: { Target: 'Parameter', Id: 'ParamPhysicsOut' }, VertexIndex: 0, Scale: 1 },
        ],
      },
    ],
  }
}

function writeMiniModel(rootDir, opts = {}) {
  const modelDir = path.join(rootDir, opts.modelId || 'deepseek-niang')
  fs.mkdirSync(path.join(modelDir, 'expressions'), { recursive: true })
  fs.mkdirSync(path.join(modelDir, 'motions'), { recursive: true })
  writeJson(path.join(modelDir, 'model.cdi3.json'), opts.cdi3 || miniCdi(opts))
  writeJson(path.join(modelDir, 'model.model3.json'), opts.model3 || miniModel3())
  if (opts.physics !== null) writeJson(path.join(modelDir, 'physics3.json'), opts.physics || miniPhysics())
  // 表达式文件内容：g4_bowl 等手势开关置 1，acc_rice 激活固定饰品控制
  writeJson(path.join(modelDir, 'expressions', 'g4_bowl.exp3.json'), { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamGestureWave', Value: 0, Blend: 'Overwrite' }, { Id: 'ParamGestureBowl', Value: 1, Blend: 'Overwrite' }, { Id: 'ParamGestureCheer', Value: 0, Blend: 'Overwrite' },
  ] })
  writeJson(path.join(modelDir, 'expressions', 'g1_wave.exp3.json'), { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamGestureWave', Value: 1, Blend: 'Overwrite' }, { Id: 'ParamGestureBowl', Value: 0, Blend: 'Overwrite' },
  ] })
  writeJson(path.join(modelDir, 'expressions', 'g2_cheer.exp3.json'), { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamGestureCheer', Value: 1, Blend: 'Overwrite' },
  ] })
  writeJson(path.join(modelDir, 'expressions', 'acc_rice.exp3.json'), { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamAccRice', Value: 1, Blend: 'Overwrite' },
  ] })
  writeJson(path.join(modelDir, 'expressions', 'smile.exp3.json'), { Type: 'Live2D Expression', Parameters: [
    { Id: 'ParamEyeLSmile', Value: 1, Blend: 'Overwrite' },
  ] })
  return modelDir
}

test('buildRigCatalog：合成 cdi3/model3/physics/expressions → controls/owner/range/excluded/gestureGroups/道具/能力/hash', () => {
  const root = makeTempDir()
  const cdi = miniCdi()
  const model3 = miniModel3()
  const physics = miniPhysics()
  const modelDir = writeMiniModel(root, { cdi3: cdi, model3, physics })
  const cat = buildRigCatalog({ modelDir, cdi3: cdi, model3, physics })
  assert.equal(cat.ok, true, JSON.stringify(cat))
  assert.equal(cat.schemaVersion, 1)
  assert.equal(cat.modelId, 'deepseek-niang')
  assert.equal(cat.physicsParsed, true)
  assert.match(cat.modelHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(cat.ownership.mouth, 'tts')
  assert.equal(cat.ownership.eyeBlink, 'runtime')
  assert.equal(cat.ownership.physicsOutputs, 'physics-only')

  const byId = new Map(cat.controls.map((c) => [c.id, c]))
  // 物理输出与 PartOpacity 不作为普通控制
  assert.equal(byId.has('ParamPhysicsOut'), false)
  assert.equal(byId.has('PartOpacityBody'), false)
  assert.ok(cat.excluded.some((e) => e.id === 'ParamPhysicsOut' && e.reason === 'physics-output'))
  assert.ok(cat.excluded.some((e) => e.id === 'PartOpacityBody' && e.reason === 'part-opacity-direct'))
  // 物理 Input 中的控制仍可正常使用
  assert.ok(byId.has('ParamEyeLOpen'))
  assert.ok(byId.has('ParamAngleZ'))

  // 名称/分组/默认范围
  const az = byId.get('ParamAngleZ')
  assert.equal(az.label, '角度 Z'); assert.equal(az.name, '角度 Z')
  assert.equal(az.group, '面部'); assert.equal(az.groupId, 'ParamGroupFace')
  assert.equal(az.min, -30); assert.equal(az.max, 30); assert.equal(az.neutral, 0)
  assert.equal(az.unit, 'deg'); assert.equal(az.drive, 'normal'); assert.equal(az.owner, 'clip'); assert.equal(az.rangeSource, 'default')
  assert.equal(byId.get('ParamArmRA').min, -1); assert.equal(byId.get('ParamArmRA').max, 1); assert.equal(byId.get('ParamArmRA').neutral, 0)
  const mouth = byId.get('ParamMouthOpenY')
  assert.equal(mouth.owner, 'tts'); assert.equal(mouth.rangeSource, 'default')
  assert.ok(mouth.min === 0 && mouth.max === 1 && mouth.neutral === 0)
  const form = byId.get('ParamMouthForm')
  assert.equal(form.owner, 'clip'); assert.ok(form.min <= -1 && form.max >= 1)
  assert.equal(byId.get('ParamEyeLOpen').owner, 'runtime')
  assert.equal(byId.get('ParamEyeROpen').owner, 'runtime')
  assert.equal(byId.get('ParamEyeLOpen').min, 0); assert.equal(byId.get('ParamEyeLOpen').max, 1); assert.equal(byId.get('ParamEyeLOpen').neutral, 1)
  // Angle / EyeBall 默认 clip
  for (const id of ['ParamAngleX', 'ParamAngleY', 'ParamEyeBallX', 'ParamEyeBallY']) assert.equal(byId.get(id).owner, 'clip', id)
  // 腿部控件可用但标 verified:false（不宣称已验证步态）
  assert.equal(byId.get('ParamLegLA').verified, false)
  assert.equal(byId.get('ParamFootR').verified, false)
  assert.equal(byId.get('ParamArmRA').verified, true)
  // 空 GroupId 参数归入未分组，不编造组名
  assert.equal(byId.get('ParamGestureBowl').group, '未分组'); assert.equal(byId.get('ParamGestureBowl').groupId, '')

  // 手势组：从 cdi3 Gesture 参数动态生成互斥列表，prop 从 expression 文件内容推断
  assert.equal(cat.gestureGroups.length, 3)
  const gBy = new Map(cat.gestureGroups.map((g) => [g.id, g]))
  for (const id of ['ParamGestureBowl', 'ParamGestureWave', 'ParamGestureCheer']) {
    assert.ok(gBy.has(id), id)
    assert.deepEqual([...gBy.get(id).exclusiveWith].sort(), ['ParamGestureBowl', 'ParamGestureCheer', 'ParamGestureWave'].filter((x) => x !== id).sort())
  }
  assert.equal(gBy.get('ParamGestureBowl').prop, 'g4_bowl')
  assert.equal(gBy.get('ParamGestureWave').prop, 'g1_wave')
  assert.equal(gBy.get('ParamGestureCheer').prop, 'g2_cheer')
  assert.ok(!gBy.has('ParamWaveSwing'), '非 Gesture 控制不进入手势互斥组')

  // 固定道具只来自 Expression 名称/文件内容，不宣称任意抓取
  assert.deepEqual(cat.capabilities.arbitraryObjectGrab, false)
  assert.deepEqual(cat.capabilities.legControls, 'parameter-only-unverified')
  assert.equal(cat.capabilities.armControls, 'parameter-only')
  assert.equal(cat.capabilities.freeClip, true)
  assert.equal(cat.capabilities.cameraTracks, true)
  assert.equal(cat.capabilities.stageTracks, true)
  for (const p of ['g4_bowl', 'g1_wave', 'g2_cheer', 'acc_rice']) assert.ok(cat.supportedProps.includes(p), `supportedProps 缺 ${p}`)
  assert.ok(cat.capabilities.supportedProps.includes('g4_bowl'))
  assert.ok(!cat.supportedProps.includes('smile'), '普通表情不算固定道具')
  assert.ok(!cat.supportedProps.some((p) => /any|arbitrary/i.test(p)))

  assert.deepEqual(cat.motionGroups, ['idle', 'Wave', 'Bowl'])
  assert.equal(cat.expressions, 5)
  assert.deepEqual(cat.references, ['motions/idle.motion3.json', 'motions/wave.motion3.json', 'motions/bowl.motion3.json'])

  // 确定性 hash：同输入一致，cdi3 / physics 变化时变化
  const catSame = buildRigCatalog({ modelDir, cdi3: cdi, model3, physics })
  assert.equal(catSame.modelHash, cat.modelHash)
  const cdiChanged = miniCdi(); cdiChanged.Parameters[0].Name = '角度 X 改'
  const cat2 = buildRigCatalog({ modelDir, cdi3: cdiChanged, model3, physics })
  assert.notEqual(cat2.modelHash, cat.modelHash)
  const physicsChanged = miniPhysics(); physicsChanged.PhysicsSettings[0].Output[0].Scale = 0.5
  const cat3 = buildRigCatalog({ modelDir, cdi3: cdi, model3, physics: physicsChanged })
  assert.notEqual(cat3.modelHash, cat.modelHash)
})

test('buildRigCatalog：无 physics → excluded 为空且 physicsParsed:false；无 Gesture/无 PartOpacity 不合成假条目', () => {
  const root = makeTempDir()
  const cdi = miniCdi({ withPhysicsParam: true, withPartOpacity: false })
  const model3 = miniModel3()
  const modelDir = writeMiniModel(root, { cdi3: cdi, model3, physics: null })
  const cat = buildRigCatalog({ modelDir, cdi3: cdi, model3 })
  assert.equal(cat.ok, true, JSON.stringify(cat))
  assert.equal(cat.physicsParsed, false)
  assert.deepEqual(cat.excluded, [])
  assert.ok(!cat.controls.some((c) => c.id.startsWith('PartOpacity')))
  assert.ok(cat.controls.some((c) => c.id === 'ParamPhysicsOut'), '没有 physics3 时该名字只是普通 cdi 参数')
  // 没有 Gesture 参数的模型：gestureGroups 为空，属性仍来自 expressions
  const cdiNoGesture = miniCdi({ withPhysicsParam: false, withPartOpacity: false })
  cdiNoGesture.Parameters = cdiNoGesture.Parameters.filter((p) => !/Gesture/.test(p.Id))
  const catNoG = buildRigCatalog({ modelDir, cdi3: cdiNoGesture, model3 })
  assert.deepEqual(catNoG.gestureGroups, [])
  assert.ok(catNoG.supportedProps.includes('g4_bowl')) // 名称来自 Expression，仍如实列出
  // 无 physics 时 excluded 不因为旧表达式文件而多出条目
  assert.deepEqual(catNoG.excluded, [])
})

test('buildRigCatalog：runtimeParams 覆盖范围/中性值并标 rangeSource:"runtime"；未知 id 忽略', () => {
  const root = makeTempDir()
  const cdi = miniCdi({ withPhysicsParam: false, withPartOpacity: false })
  const model3 = miniModel3()
  const modelDir = writeMiniModel(root, { cdi3: cdi, model3, physics: null })
  const cat = buildRigCatalog({
    modelDir, cdi3: cdi, model3,
    runtimeParams: [
      { id: 'ParamAngleZ', min: -15, max: 15, def: 2 },
      { id: 'ParamEyeLOpen', min: 0, max: 1, def: 0.5 },
      { id: 'ParamNotInCdi', min: -1, max: 1, def: 0 },
    ],
  })
  assert.equal(cat.ok, true)
  const byId = new Map(cat.controls.map((c) => [c.id, c]))
  assert.equal(byId.get('ParamAngleZ').rangeSource, 'runtime')
  assert.equal(byId.get('ParamAngleZ').min, -15); assert.equal(byId.get('ParamAngleZ').max, 15); assert.equal(byId.get('ParamAngleZ').neutral, 2)
  assert.equal(byId.get('ParamEyeLOpen').rangeSource, 'runtime'); assert.equal(byId.get('ParamEyeLOpen').neutral, 0.5)
  // 未覆盖的控制保持 default
  assert.equal(byId.get('ParamAngleX').rangeSource, 'default'); assert.equal(byId.get('ParamAngleX').min, -30)
  assert.equal(byId.has('ParamNotInCdi'), false)
  // runtime 覆盖 def 越界会被夹到 [min,max]
  const catClamp = buildRigCatalog({ modelDir, cdi3: cdi, model3, runtimeParams: [{ id: 'ParamAngleZ', min: -10, max: 10, def: 99 }] })
  assert.equal(catClamp.controls.find((c) => c.id === 'ParamAngleZ').neutral, 10)
  // 非法 runtime 项（max<=min）不采用范围，仍保留默认标记
  const catBad = buildRigCatalog({ modelDir, cdi3: cdi, model3, runtimeParams: [{ id: 'ParamAngleZ', min: 10, max: -10 }] })
  assert.equal(catBad.controls.find((c) => c.id === 'ParamAngleZ').rangeSource, 'default')
})

test('loadRigCatalog：空目录/缺失返回 null，c_0120 回退与 deepseek-niang 优先，不抛未捕获异常、不编造', () => {
  clearRigCache()
  const empty = makeTempDir()
  assert.equal(loadRigCatalog({ assetsDir: empty }), null)
  assert.equal(loadRigCatalog({}), null)
  // 不存在的目录也安全
  assert.equal(loadRigCatalog({ assetsDir: path.join(empty, 'nope') }), null)

  // 仅 c_0120 回退模型（无 physics 文件，无 gestures）
  const assets1 = makeTempDir()
  const modelRoot = path.join(assets1, 'model')
  fs.mkdirSync(modelRoot, { recursive: true })
  const fbCdi = miniCdi({ withPhysicsParam: false, withPartOpacity: false })
  fbCdi.Parameters = fbCdi.Parameters.filter((p) => !/Gesture/.test(p.Id) && p.Id !== 'ParamFootR' && p.Id !== 'ParamLegLA')
  const fbModel3 = {
    Version: 3,
    FileReferences: {
      Moc: 'c_0120.moc3', Physics: 'c_0120.physics3.json', DisplayInfo: 'c_0120.cdi3.json',
      Motions: { idle: [{ File: 'motions/idle.motion3.json' }] }, Expressions: [],
    },
  }
  writeJson(path.join(modelRoot, 'c_0120.model3.json'), fbModel3)
  writeJson(path.join(modelRoot, 'c_0120.cdi3.json'), fbCdi)
  const before = fs.readFileSync(path.join(modelRoot, 'c_0120.model3.json'), 'utf8')
  const cat = loadRigCatalog({ assetsDir: assets1 })
  assert.ok(cat && cat.ok === true, JSON.stringify(cat))
  assert.equal(cat.modelId, 'c_0120')
  assert.equal(cat.physicsParsed, false)
  assert.deepEqual(cat.excluded, [])
  assert.ok(cat.controls.length > 0)
  assert.equal(cat.capabilities.freeClip, true)
  assert.deepEqual(cat.gestureGroups, [])
  assert.deepEqual(cat.supportedProps, [])
  assert.equal(fs.readFileSync(path.join(modelRoot, 'c_0120.model3.json'), 'utf8'), before, '加载不得改模型文件')

  // 同时存在 deepseek-niang 与 c_0120 时优先 deepseek-niang
  const assets2 = makeTempDir()
  const dsDir = writeMiniModel(path.join(assets2, 'model'), { modelId: 'deepseek-niang' })
  const fbDir = path.join(assets2, 'model')
  writeJson(path.join(fbDir, 'c_0120.model3.json'), fbModel3)
  writeJson(path.join(fbDir, 'c_0120.cdi3.json'), fbCdi)
  clearRigCache()
  const cat2 = loadRigCatalog({ assetsDir: assets2 })
  assert.equal(cat2.ok, true)
  assert.equal(cat2.modelId, 'deepseek-niang')
  assert.equal(cat2.physicsParsed, true)
  assert.ok(cat2.controls.some((c) => c.id === 'ParamGestureBowl'))
  // runtimeParams 通过 loadRigCatalog 生效
  const catRt = loadRigCatalog({ assetsDir: assets2, runtimeParams: [{ id: 'ParamAngleZ', min: -12, max: 12, def: 1 }] })
  assert.equal(catRt.controls.find((c) => c.id === 'ParamAngleZ').rangeSource, 'runtime')
  assert.equal(catRt.controls.find((c) => c.id === 'ParamAngleZ').max, 12)
  // 再次调用无 runtime 覆盖时缓存不被污染
  const catPlain = loadRigCatalog({ assetsDir: assets2 })
  assert.equal(catPlain.controls.find((c) => c.id === 'ParamAngleZ').rangeSource, 'default')
  // 模型文件原样保留
  assert.ok(fs.existsSync(path.join(dsDir, 'model.model3.json')))

  // deepseek-niang 的 model3 损坏 → 回退 c_0120（与 index.js 的 try/catch 回退一致）
  fs.writeFileSync(path.join(dsDir, 'model.model3.json'), '{ broken json', 'utf8')
  clearRigCache()
  const catFallback = loadRigCatalog({ assetsDir: assets2 })
  assert.equal(catFallback.ok, true, JSON.stringify(catFallback))
  assert.equal(catFallback.modelId, 'c_0120')

  // cdi3 损坏/缺失 → 返回 {ok:false,error}，不抛异常
  fs.writeFileSync(path.join(modelRoot, 'c_0120.cdi3.json'), '{ not json', 'utf8')
  clearRigCache()
  const broken = loadRigCatalog({ assetsDir: assets1 })
  assert.equal(broken.ok, false)
  assert.equal(typeof broken.error, 'string')
  assert.ok(broken.error.length > 0)
})

test('summarizeRig：summary 紧凑、full 分组分页 ≤limit、references 受控、未知 detail 拒绝', () => {
  const cat = buildRigCatalog({ modelDir: null, cdi3: miniCdi(), model3: miniModel3(), physics: miniPhysics() })
  assert.equal(cat.ok, true)
  // modelDir null → physics 显式提供仍可解析；modelId 从 model3 推断（moc=model.moc3 且无目录时 unknown）
  assert.ok(typeof cat.modelId === 'string' && cat.modelId.length > 0)

  const sum = summarizeRig(cat)
  assert.equal(sum.ok, true); assert.equal(sum.detail, 'summary')
  assert.equal(sum.modelId, cat.modelId)
  assert.equal(sum.modelHash, cat.modelHash)
  assert.equal(sum.physicsParsed, true)
  assert.equal(sum.totalControls, cat.controls.length)
  assert.equal(sum.controlsCount, cat.controls.length)
  assert.equal(sum.expressions, 5)
  assert.deepEqual(sum.motionGroups, ['idle', 'Wave', 'Bowl'])
  assert.ok(Array.isArray(sum.groups))
  assert.equal(sum.groups.reduce((n, g) => n + g.count, 0), cat.controls.length)
  assert.ok(sum.groups.some((g) => g.id === 'ParamGroupFace' && g.name === '面部' && g.count === 3))
  assert.equal(sum.capabilities.arbitraryObjectGrab, false)
  assert.ok(Array.isArray(sum.gestureGroups) && sum.gestureGroups.length === 3)
  assert.ok(sum.supportedProps.includes('g4_bowl'))
  assert.equal(sum.references.count, 3)
  assert.ok(sum.references.sample.length <= 5)
  assert.equal(sum.examples.full.detail, 'full')
  assert.ok(sum.examples.full.limit <= 80)
  assert.equal('controls' in sum, false, 'summary 不应带完整 controls 数组')
  assert.ok(JSON.stringify(sum).length < 4000)

  // full 按 GroupId 过滤 + limit
  const skel = summarizeRig(cat, { detail: 'full', group: 'ParamGroupSkeleton', limit: 2 })
  assert.equal(skel.ok, true); assert.equal(skel.detail, 'full')
  assert.equal(skel.total, 3)
  assert.equal(skel.controls.length, 2)
  assert.equal(skel.count, 2); assert.equal(skel.returned, 2)
  assert.equal(skel.limit, 2); assert.equal(skel.offset, 0)
  assert.equal(skel.hasMore, true); assert.equal(skel.nextOffset, 2)
  assert.ok(skel.controls.every((c) => c.groupId === 'ParamGroupSkeleton'))
  // full 按组名过滤也生效
  const skelByName = summarizeRig(cat, { detail: 'full', group: '骨骼', limit: 10 })
  assert.equal(skelByName.total, 3); assert.equal(skelByName.controls.length, 3); assert.equal(skelByName.hasMore, false)
  // 第二页与第一页不重叠
  const skel2 = summarizeRig(cat, { detail: 'full', group: 'ParamGroupSkeleton', limit: 2, offset: 2 })
  assert.equal(skel2.controls.length, 1)
  assert.equal(skel2.hasMore, false)
  assert.equal(new Set([...skel.controls, ...skel2.controls].map((c) => c.id)).size, 3)
  // 不传 group：全部分页，默认/上限 80
  const all = summarizeRig(cat, { detail: 'full' })
  assert.equal(all.total, cat.controls.length)
  assert.ok(all.controls.length <= 80)
  assert.equal(all.limit, 80)
  const clamped = summarizeRig(cat, { detail: 'full', limit: 999 })
  assert.equal(clamped.limit, 80)
  assert.ok(clamped.controls.length <= 80)
  const one = summarizeRig(cat, { detail: 'full', limit: 1 })
  assert.equal(one.controls.length, 1)
  assert.ok(one.hasMore)
  // 返回的是副本：改分页结果不影响 catalog
  one.controls[0].min = -99999
  assert.notEqual(cat.controls.find((c) => c.id === one.controls[0].id).min, -99999)
  // 未知 group → 空页 + availableGroups 提示，而不是抛异常或返回全部
  const miss = summarizeRig(cat, { detail: 'full', group: 'NoSuchGroup' })
  assert.equal(miss.ok, true); assert.equal(miss.total, 0); assert.deepEqual(miss.controls, [])
  assert.ok(Array.isArray(miss.availableGroups) && miss.availableGroups.includes('ParamGroupFace'))

  // references 详情
  const refs = summarizeRig(cat, { detail: 'references', limit: 2 })
  assert.equal(refs.ok, true); assert.equal(refs.detail, 'references')
  assert.equal(refs.total, 3); assert.equal(refs.references.length, 2)
  assert.equal(refs.hasMore, true); assert.equal(refs.nextOffset, 2)
  assert.deepEqual(refs.motionGroups, ['idle', 'Wave', 'Bowl'])
  assert.equal(refs.expressions, 5)
  const refs2 = summarizeRig(cat, { detail: 'references', limit: 2, offset: 2 })
  assert.deepEqual(refs2.references, ['motions/bowl.motion3.json'])
  assert.equal(refs2.hasMore, false)
  const refsAll = summarizeRig(cat, { detail: 'references' })
  assert.deepEqual(refsAll.references, cat.references)
  assert.ok(JSON.stringify(refsAll).length < 4000)

  // 未知 detail / 空 catalog
  const badDetail = summarizeRig(cat, { detail: 'everything' })
  assert.equal(badDetail.ok, false); assert.match(badDetail.error, /summary\/full\/references/)
  assert.equal(summarizeRig(null).ok, false)
})

const hasDeepseek = fs.existsSync(path.join(REAL_ASSETS, 'model', 'deepseek-niang', 'model.model3.json'))
const hasC0120 = fs.existsSync(path.join(REAL_ASSETS, 'model', 'c_0120.model3.json'))

test('真实本地 assets（若存在）：deepseek-niang catalog summary/full/references 分页与体积约束', { skip: !hasDeepseek ? '本地无 deepseek-niang 模型（gitignore）' : false }, () => {
  clearRigCache()
  const cat = loadRigCatalog({ assetsDir: REAL_ASSETS })
  assert.ok(cat && cat.ok === true, JSON.stringify(cat && { ok: cat.ok, error: cat.error }))
  assert.equal(cat.modelId, 'deepseek-niang')
  assert.ok(cat.schemaVersion === 1)
  assert.match(cat.modelHash, /^sha256:[0-9a-f]{64}$/)
  assert.equal(cat.physicsParsed, true)
  // 实际 cdi3 143 参数 - 61 物理输出 = 82 controls（无 PartOpacity 参数在 cdi3.Parameters 中）
  assert.ok(cat.controls.length > 50)
  assert.ok(cat.excluded.length > 0)
  const physicsExcluded = cat.excluded.filter((e) => e.reason === 'physics-output')
  assert.ok(physicsExcluded.length > 0)
  for (const e of physicsExcluded) {
    assert.ok(!cat.controls.some((c) => c.id === e.id), `物理输出 ${e.id} 不得出现在 controls`)
  }
  assert.ok(cat.excluded.every((e) => e.reason !== 'part-opacity-direct'), '真实 cdi3.Parameters 不含 PartOpacity，不应合成')
  const byId = new Map(cat.controls.map((c) => [c.id, c]))
  assert.equal(byId.get('ParamMouthOpenY').owner, 'tts')
  assert.equal(byId.get('ParamEyeLOpen').owner, 'runtime')
  assert.equal(byId.get('ParamEyeROpen').owner, 'runtime')
  for (const id of ['ParamEyeBallX', 'ParamEyeBallY', 'ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamMouthForm', 'ParamArmRA', 'ParamArmRB']) {
    assert.ok(byId.has(id), `真实模型缺 ${id}`)
    assert.equal(byId.get(id).owner, 'clip', id)
    assert.equal(byId.get(id).drive, 'normal', id)
    assert.equal(byId.get(id).rangeSource, 'default', id)
  }
  assert.equal(byId.get('ParamAngleZ').min, -30); assert.equal(byId.get('ParamAngleZ').max, 30)
  assert.equal(byId.get('ParamLegLA').verified, false)
  assert.equal(cat.capabilities.freeClip, true)
  assert.equal(cat.capabilities.armControls, 'parameter-only')
  assert.equal(cat.capabilities.legControls, 'parameter-only-unverified')
  assert.equal(cat.capabilities.arbitraryObjectGrab, false)
  assert.equal(cat.capabilities.cameraTracks, true)
  assert.equal(cat.capabilities.stageTracks, true)
  for (const p of ['g4_bowl', 'acc_rice', 'acc_basin', 'acc_chef', 'acc_glasses', 'acc_clip']) {
    assert.ok(cat.supportedProps.includes(p), `真实 supportedProps 缺 ${p}`)
  }
  assert.ok(!cat.supportedProps.some((p) => /any|arbitrary/i.test(p)))
  assert.ok(cat.motionGroups.includes('Upper Wave'))
  assert.ok(cat.motionGroups.includes('招手'))
  assert.equal(cat.motionGroups.length, 13)
  assert.equal(cat.expressions, 38)
  assert.equal(cat.references.length, 14)
  assert.ok(cat.references.every((r) => r.endsWith('.motion3.json')))
  assert.equal(cat.gestureGroups.length, 3)
  const g = new Map(cat.gestureGroups.map((x) => [x.id, x]))
  assert.equal(g.get('ParamGestureBowl').prop, 'g4_bowl')
  assert.equal(g.get('ParamGestureWave').prop, 'g1_wave')
  assert.equal(g.get('ParamGestureCheer').prop, 'g2_cheer')
  assert.deepEqual([...g.get('ParamGestureBowl').exclusiveWith].sort(), ['ParamGestureCheer', 'ParamGestureWave'])
  assert.equal(JSON.stringify(g.get('ParamGestureBowl')).includes('ParamGestureBowl'), true)

  // summary 紧凑且信息完整
  const sum = summarizeRig(cat)
  const sumText = JSON.stringify(sum)
  assert.ok(sumText.length < 4000, `summary 长度 ${sumText.length} 应 <4000`)
  assert.equal(sum.totalControls, cat.controls.length)
  assert.equal(sum.groups.reduce((n, x) => n + x.count, 0), cat.controls.length)
  assert.ok(sum.groups.length >= 7)
  assert.equal(sum.physicsParsed, true)
  assert.equal(sum.capabilities.supportedProps.includes('g4_bowl'), true)
  assert.ok(sum.references.count === 14 && sum.references.sample.length <= 5 && sum.references.truncated === true)
  assert.ok(!('controls' in sum))

  // full 分页：上限 80、单页 <= limit、group 过滤、offset 连续无重叠
  const skeleton = summarizeRig(cat, { detail: 'full', group: 'ParamGroupSkeleton', limit: 5 })
  assert.equal(skeleton.ok, true)
  assert.equal(skeleton.total, 19)
  assert.equal(skeleton.controls.length, 5)
  assert.equal(skeleton.hasMore, true)
  assert.ok(skeleton.controls.every((c) => c.groupId === 'ParamGroupSkeleton'))
  const skeletonPage4 = summarizeRig(cat, { detail: 'full', group: 'ParamGroupSkeleton', limit: 5, offset: 15 })
  assert.equal(skeletonPage4.controls.length, 4)
  assert.equal(skeletonPage4.hasMore, false)
  // 按中文组名过滤同样生效
  assert.equal(summarizeRig(cat, { detail: 'full', group: '骨骼', limit: 80 }).total, 19)
  // 不传 group：默认页 <=80，limit>80 截到 80
  const firstPage = summarizeRig(cat, { detail: 'full' })
  assert.equal(firstPage.ok, true)
  assert.equal(firstPage.limit, 80)
  assert.ok(firstPage.controls.length <= 80)
  assert.equal(firstPage.total, cat.controls.length)
  assert.equal(firstPage.hasMore, firstPage.total > 80)
  const maxPage = summarizeRig(cat, { detail: 'full', limit: 500 })
  assert.equal(maxPage.limit, 80)
  assert.ok(maxPage.controls.length <= 80)
  // 翻页覆盖全部 controls 且不重复
  const seen = new Set()
  let off = 0
  for (;;) {
    const pg = summarizeRig(cat, { detail: 'full', limit: 30, offset: off })
    assert.ok(pg.controls.length <= 30)
    for (const c of pg.controls) {
      assert.equal(seen.has(c.id), false, `分页重复 ${c.id}`)
      seen.add(c.id)
    }
    if (!pg.hasMore) break
    off = pg.nextOffset
  }
  assert.equal(seen.size, cat.controls.length)
  // 完整控制定义字段齐全（取 ParamAngleZ）
  const anglePage = summarizeRig(cat, { detail: 'full', group: 'ParamGroupFace', limit: 80 })
  const angleZ = anglePage.controls.find((c) => c.id === 'ParamAngleZ')
  assert.ok(angleZ)
  for (const k of ['id', 'label', 'group', 'groupId', 'min', 'max', 'neutral', 'unit', 'drive', 'owner', 'rangeSource']) assert.ok(k in angleZ, `control 缺 ${k}`)

  // references 详情受控
  const refs = summarizeRig(cat, { detail: 'references', limit: 5 })
  assert.equal(refs.total, 14); assert.equal(refs.references.length, 5); assert.equal(refs.hasMore, true); assert.equal(refs.nextOffset, 5)
  assert.equal(JSON.stringify(refs).length < 4000, true)
  assert.equal(summarizeRig(cat, { detail: 'references', limit: 999 }).limit, 80)
})

test('真实本地 assets（若存在）：c_0120 回退模型 catalog（拷贝小 JSON 到临时 assets，不写模型目录）', { skip: !hasC0120 ? '本地无 c_0120 模型' : false }, () => {
  const srcModelDir = path.join(REAL_ASSETS, 'model')
  const tmpAssets = makeTempDir()
  const dstModelDir = path.join(tmpAssets, 'model')
  fs.mkdirSync(dstModelDir, { recursive: true })
  for (const name of ['c_0120.model3.json', 'c_0120.cdi3.json', 'c_0120.physics3.json']) {
    fs.copyFileSync(path.join(srcModelDir, name), path.join(dstModelDir, name))
  }
  clearRigCache()
  const cat = loadRigCatalog({ assetsDir: tmpAssets })
  assert.ok(cat && cat.ok === true, JSON.stringify(cat && { ok: cat.ok, error: cat.error }))
  assert.equal(cat.modelId, 'c_0120')
  assert.equal(cat.physicsParsed, true)
  assert.ok(cat.controls.length > 100)
  assert.ok(cat.excluded.length > 0)
  assert.ok(cat.excluded.every((e) => e.reason === 'physics-output'))
  const byId = new Map(cat.controls.map((c) => [c.id, c]))
  assert.equal(byId.get('ParamMouthOpenY').owner, 'tts')
  assert.equal(byId.get('ParamEyeLOpen').owner, 'runtime')
  assert.equal(byId.get('ParamAngleZ').owner, 'clip')
  assert.equal(cat.capabilities.freeClip, true)
  assert.equal(cat.capabilities.arbitraryObjectGrab, false)
  assert.equal(cat.capabilities.legControls, 'parameter-only-unverified')
  assert.deepEqual(cat.supportedProps, [])
  assert.deepEqual(cat.gestureGroups, [])
  assert.equal(cat.expressions, 0)
  assert.equal(cat.motionGroups.length, 8)
  assert.equal(cat.references.length, 8)
  const sum = summarizeRig(cat)
  assert.ok(JSON.stringify(sum).length < 4000, `c_0120 summary 长度 ${JSON.stringify(sum).length} 应 <4000`)
  assert.equal(sum.totalControls, cat.controls.length)
  const full = summarizeRig(cat, { detail: 'full', group: 'ParamGroup2', limit: 5 })
  assert.equal(full.ok, true)
  assert.ok(full.total > 0)
  assert.equal(full.controls.length, Math.min(5, full.total))
  assert.ok(full.controls.every((c) => c.groupId === 'ParamGroup2'))
  const all = summarizeRig(cat, { detail: 'full', limit: 999 })
  assert.equal(all.limit, 80)
  assert.ok(all.controls.length <= 80)
  // 源模型目录内容未变（只读验证）
  assert.ok(fs.existsSync(path.join(srcModelDir, 'c_0120.model3.json')))
})
