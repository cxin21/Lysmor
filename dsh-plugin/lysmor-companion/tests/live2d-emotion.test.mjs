/** Live2D 新控制面：情绪（联动语气/表情）、模型表情、组合编排与模型元数据解析。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { OPS, PRESETS, EMOTIONS, normalizeCommand, normalizeAction, allowedActions, describeActions, modelMetaFromModel3 } from '../src/live2d.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSrc = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')

test('OPS/情绪表/预设：新增 emotion、expression、perform，且每个情绪都有模型预设与声音语气', () => {
  for (const op of ['list', 'action', 'motion', 'params', 'look', 'expression', 'emotion', 'perform', 'camera', 'stage', 'reset']) assert.ok(OPS.includes(op), op)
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

test('modelMetaFromModel3：读出 lowercase motion 组与 Expressions；真实 DeepSeek娘 v4z7 适配清单含 LipSync 参数与中文 label', () => {
  const meta = modelMetaFromModel3({ FileReferences: { Motions: { idle: [{ File: 'idle.motion3.json' }] }, Expressions: [{ Name: 'blush', File: 'exp/blush.exp3.json' }, { Name: 'heart', File: 'exp/heart.exp3.json' }] } })
  assert.deepEqual(meta.groups, [{ group: 'idle', count: 1 }])
  assert.deepEqual(meta.expressions.map((e) => e.name), ['blush', 'heart'])
  const mf = path.join(here, '..', 'assets', 'live2d', 'model', 'deepseek-niang', 'model.model3.json')
  if (fs.existsSync(mf)) {
    const real = JSON.parse(fs.readFileSync(mf, 'utf8'))
    const rm = modelMetaFromModel3(real)
    assert.ok(rm.groups.some((g) => g.group === 'idle'), '适配清单应有 idle motion 组')
    assert.ok(rm.expressions.some((e) => e.name === 'blush'))
    assert.ok(rm.expressions.some((e) => e.name === 'smile' && e.label === '笑眼'), '适配清单应保留中文 label 供 LLM 使用')
    assert.ok(rm.groups.some((g) => g.group === 'Upper Wave'), '适配清单应保留模型自带上半身动作组')
    const ls = (real.Groups || []).find((g) => g.Name === 'LipSync')
    assert.deepEqual(ls && ls.Ids, ['ParamMouthOpenY'], 'LipSync 必须接上嘴部参数')
  }
})

test('客户端接线：口型同步 ParamMouthOpenY、表情执行、DeepSeek娘 v4z7 加载与失败回退、视觉帧上行', () => {
  assert.ok(clientSrc.includes("setParameterValueById('ParamMouthOpenY', lv)"), '必须按音频电平驱动口型')
  assert.ok(clientSrc.includes('SPEECH.level()'), '口型使用正在播放的 TTS 电平')
  assert.ok(clientSrc.includes('function live2dApplyExpression'), '必须支持模型表情')
  assert.ok(clientSrc.includes("if (op === 'emotion')"), '必须执行情绪命令')
  assert.ok(clientSrc.includes("if (op === 'perform')"), '必须执行组合编排')
  assert.ok(clientSrc.includes('/model/deepseek-niang/model.model3.json'), '优先加载 DeepSeek娘 v4z7 临时测试形象')
  assert.ok(clientSrc.includes("data-lysmor-live2d-camera"), '客户端必须把当前镜头状态写到可观测属性')
  assert.ok(clientSrc.includes("if (op === 'camera')"), '客户端必须执行 camera 命令')
  assert.ok(clientSrc.includes("if (op === 'stage')"), '客户端必须执行 stage 命令')
  assert.ok(clientSrc.includes('/model/c_0120.model3.json'), '加载失败回退 c_0120')
  assert.ok(clientSrc.includes("'data-lysmor-self-video': 'true'"), '视频元素必须带采集标记')
  assert.ok(clientSrc.includes('HER_CTL.captureFrame = captureFrame'), '通话客户端必须暴露抓帧入口')
  assert.ok(clientSrc.includes('requestBody: reqBody'), 'SPEECH 请求体必须带已解析的 session，服务端才能应用该会话情绪')
  assert.ok(clientSrc.includes('Object.assign({}, body || {}, session ? { session: session } : {})'), 'session 必须合并进流式 TTS 请求体')
  assert.ok(clientSrc.includes('seq: vseq'), '视觉帧必须携带所处理的请求序号')
})

test('camera/stage：小窗取景与站位归一化、夹紧、非法值拒绝、可编排进 perform', () => {
  const c = normalizeCommand({ op: 'camera', preset: 'FACE', zoom: 9, x: -9, y: 0.25, note: '近景' })
  assert.equal(c.ok, true)
  assert.equal(c.item.op, 'camera')
  assert.equal(c.item.preset, 'face')
  assert.equal(c.item.zoom, 2.2)
  assert.equal(c.item.x, -1)
  assert.equal(c.item.y, 0.25)
  assert.equal(c.item.note, '近景')
  const partial = normalizeCommand({ op: 'camera', zoom: 1.2 })
  assert.equal(partial.ok, true)
  assert.equal(partial.item.zoom, 1.2)
  assert.equal('preset' in partial.item, false, '未传字段保持当前值，不得重置')
  assert.equal('x' in partial.item, false)
  assert.equal(normalizeCommand({ op: 'camera' }).ok, false, '空 camera 必须拒绝')
  assert.equal(normalizeCommand({ op: 'camera', preset: 'nope' }).ok, false)
  assert.equal(normalizeCommand({ op: 'camera', zoom: 'abc' }).ok, false)
  assert.equal(normalizeCommand({ op: 'camera', zoom: '' }).ok, false)
  const s = normalizeCommand({ op: 'stage', x: 9, y: -9, scale: 9 })
  assert.equal(s.ok, true)
  assert.deepEqual(s.item, { op: 'stage', x: 1, y: -1, scale: 1.6, note: '' })
  assert.equal(normalizeCommand({ op: 'stage', scale: 0.1 }).item.scale, 0.6)
  assert.equal(normalizeCommand({ op: 'stage' }).ok, false)
  assert.equal(normalizeCommand({ op: 'stage', x: 'bad' }).ok, false)
  const perf = normalizeCommand({ op: 'perform', steps: [
    { op: 'camera', preset: 'face' },
    { op: 'stage', x: -0.5, delayMs: 300 },
    { op: 'emotion', emotion: 'shy', delayMs: 200 },
  ] })
  assert.equal(perf.ok, true)
  assert.equal(perf.item.steps.length, 3)
  assert.equal(perf.item.steps[0].preset, 'face')
  assert.equal(perf.item.steps[1].x, -0.5)
  assert.deepEqual(perf.item.steps.map((x) => x.delayMs), [0, 300, 500])
})

test('动态模型目录：motion 组名含空格/中文、表达式支持中文 label 归一为 canonical 名', () => {
  const ctx = {
    motionGroups: [{ group: 'idle', count: 2 }, { group: 'Upper Wave', count: 1 }],
    expressions: [{ name: 'smile', label: '笑眼', file: 'expressions/smile.exp3.json' }, { name: 'blush', label: '脸红', file: 'expressions/blush.exp3.json' }],
  }
  assert.deepEqual(normalizeAction('Upper Wave', ctx), { ok: true, action: 'Upper Wave', kind: 'motion' })
  assert.deepEqual(normalizeAction('upper wave', ctx), { ok: true, action: 'Upper Wave', kind: 'motion' })
  assert.equal(normalizeAction('跳舞', ctx).ok, false)
  assert.equal(allowedActions(ctx).motions.includes('Upper Wave'), true)
  assert.equal(normalizeCommand({ op: 'motion', group: 'upper wave' }, ctx).item.group, 'Upper Wave')
  assert.equal(normalizeCommand({ op: 'expression', name: '笑眼' }, ctx).item.name, 'smile')
  assert.equal(normalizeCommand({ op: 'expression', name: 'smile' }, ctx).item.name, 'smile')
  assert.equal(normalizeCommand({ op: 'expression', name: '不存在' }, ctx).ok, false)
  assert.match(normalizeCommand({ op: 'expression', name: '不存在' }, ctx).error, /smile\(笑眼\)/)
})
