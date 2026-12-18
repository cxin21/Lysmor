/** Live2D 新控制面：情绪（联动语气/表情）、模型表情、组合编排与模型元数据解析。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OPS, PRESETS, EMOTIONS, normalizeCommand, allowedActions, describeActions, modelMetaFromModel3 } from '../src/live2d.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')

test('OPS/情绪表/预设：新增 emotion、expression、perform，且每个情绪都有模型预设与声音语气', () => {
  for (const op of ['list', 'action', 'motion', 'params', 'look', 'expression', 'emotion', 'perform', 'reset']) assert.ok(OPS.includes(op), op)
  assert.ok(PRESETS.length >= 15)
  assert.ok(EMOTIONS.length >= 9)
  const presetIds = new Set(PRESETS.map((p) => p.id))
  for (const e of EMOTIONS) {
    assert.ok(e.id && e.label && e.voiceStyle, e.id + ' 缺字段')
    assert.ok(presetIds.has(e.preset), e.id + ' 指向不存在的预设 ' + e.preset)
  }
  const acts = allowedActions()
  assert.ok(acts.emotions.includes('happy')); assert.ok(acts.emotions.includes('shy'))
  const text = describeActions()
  assert.match(text, /情绪：/); assert.ok(text.includes('开心'))
})

test('normalizeCommand emotion：中文/英文/id 归一，未知情绪拒绝；强度夹到 0..1', () => {
  const a = normalizeCommand({ op: 'emotion', emotion: '害羞' })
  assert.equal(a.ok, true); assert.equal(a.item.op, 'emotion'); assert.equal(a.item.emotion, 'shy'); assert.equal(a.item.preset, 'shy'); assert.equal(a.item.expression, 'blush')
  const b = normalizeCommand({ op: 'emotion', emotion: 'HAPPY', intensity: 2 })
  assert.equal(b.ok, true); assert.equal(b.item.emotion, 'happy'); assert.equal(b.item.intensity, 1)
  const c = normalizeCommand({ op: 'emotion', emotion: '不存在' })
  assert.equal(c.ok, false); assert.match(c.error, /未知情绪/)
})

test('normalizeCommand expression：校验名称；perform：组合步骤、累计 delayMs、拒绝嵌套与空步骤', () => {
  const ex = normalizeCommand({ op: 'expression', name: 'blush' })
  assert.equal(ex.ok, true); assert.deepEqual(ex.item, { op: 'expression', name: 'blush', note: '' })
  assert.equal(normalizeCommand({ op: 'expression', name: 'bad name!' }).ok, false)
  assert.equal(normalizeCommand({ op: 'expression' }).ok, false)
  const perf = normalizeCommand({ op: 'perform', steps: [
    { op: 'emotion', emotion: 'shy' },
    { op: 'action', action: 'nod', delayMs: 400 },
    { op: 'expression', name: 'heart', delayMs: 300 },
  ] })
  assert.equal(perf.ok, true)
  assert.equal(perf.item.op, 'perform')
  assert.equal(perf.item.steps.length, 3)
  assert.deepEqual(perf.item.steps.map((s) => s.delayMs), [0, 400, 700])
  assert.equal(perf.item.steps[0].emotion, 'shy')
  assert.equal(perf.item.steps[1].op, 'action'); assert.equal(perf.item.steps[1].action, 'nod')
  assert.equal(normalizeCommand({ op: 'perform', steps: [] }).ok, false)
  assert.equal(normalizeCommand({ op: 'perform', steps: [{ op: 'perform', steps: [{ op: 'reset' }] }] }).ok, false)
  assert.equal(normalizeCommand({ op: 'perform', steps: Array.from({ length: 9 }, () => ({ op: 'reset' })) }).ok, false)
})

test('modelMetaFromModel3：读出 lowercase motion 组与 Expressions；真实 DeepSeek-chan 适配清单含 LipSync 参数与表情', () => {
  const meta = modelMetaFromModel3({ FileReferences: { Motions: { idle: [{ File: 'idle.motion3.json' }] }, Expressions: [{ Name: 'blush', File: 'exp/blush.exp3.json' }, { Name: 'heart', File: 'exp/heart.exp3.json' }] } })
  assert.deepEqual(meta.groups, [{ group: 'idle', count: 1 }])
  assert.deepEqual(meta.expressions.map((e) => e.name), ['blush', 'heart'])
  const mf = path.join(here, '..', 'assets', 'live2d', 'model', 'deepseek-chan', 'model.model3.json')
  if (fs.existsSync(mf)) {
    const real = JSON.parse(fs.readFileSync(mf, 'utf8'))
    const rm = modelMetaFromModel3(real)
    assert.ok(rm.groups.some((g) => g.group === 'idle'), '适配清单应有 idle motion 组')
    assert.ok(rm.expressions.some((e) => e.name === 'blush'))
    const ls = (real.Groups || []).find((g) => g.Name === 'LipSync')
    assert.deepEqual(ls && ls.Ids, ['ParamMouthOpenY'], 'LipSync 必须接上嘴部参数')
  }
})

test('客户端接线：口型同步 ParamMouthOpenY、表情执行、DeepSeek-chan 加载与失败回退、视觉帧上行', () => {
  assert.ok(clientSrc.includes("setParameterValueById('ParamMouthOpenY', lv)"), '必须按音频电平驱动口型')
  assert.ok(clientSrc.includes('SPEECH.level()'), '口型使用正在播放的 TTS 电平')
  assert.ok(clientSrc.includes('function live2dApplyExpression'), '必须支持模型表情')
  assert.ok(clientSrc.includes("if (op === 'emotion')"), '必须执行情绪命令')
  assert.ok(clientSrc.includes("if (op === 'perform')"), '必须执行组合编排')
  assert.ok(clientSrc.includes('/model/deepseek-chan/model.model3.json'), '优先加载 DeepSeek-chan 临时测试形象')
  assert.ok(clientSrc.includes('/model/c_0120.model3.json'), '加载失败回退 c_0120')
  assert.ok(clientSrc.includes("'data-lysmor-self-video': 'true'"), '视频元素必须带采集标记')
  assert.ok(clientSrc.includes('HER_CTL.captureFrame = captureFrame'), '通话客户端必须暴露抓帧入口')
  assert.ok(clientSrc.includes('requestBody: reqBody'), 'SPEECH 请求体必须带已解析的 session，服务端才能应用该会话情绪')
  assert.ok(clientSrc.includes('Object.assign({}, body || {}, session ? { session: session } : {})'), 'session 必须合并进流式 TTS 请求体')
  assert.ok(clientSrc.includes('seq: vseq'), '视觉帧必须携带所处理的请求序号')
})