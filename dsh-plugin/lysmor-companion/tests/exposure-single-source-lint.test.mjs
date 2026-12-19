/** E6 单一来源静态防回流：模型可见包装/模板/风格规则只能在 src/exposure/**；
 * 业务模块只做数据读取/解析/错误码并 re-export 旧 API。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) {
      if (e.name === 'exposure' && dir === SRC) continue
      walk(p, out)
    } else if (e.name.endsWith('.js')) out.push(p)
  }
  return out
}

function stripComments(code) {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const TARGET_MODULES = [
  'section.js', 'emotion.js', 'voice.js', 'persona.js', 'snapshot.js', 'life.js', 'memory.js', 'social.js',
  path.join('context', 'budget.js'), path.join('context', 'assembler.js'),
]

const FORBIDDEN_PROMPT_PHRASES = [
  '此刻的情绪与演绎', '用下面的语气读出来', '用自然的语气读出来',
  '情绪表达克制一些', '情绪表达更饱满一些',
  '只读 volatile（每步刷新', '【她是谁 · 只读人格卡', '【她此刻的生理状态',
  '【她记得的事 · 只读记忆摘要', '【相关人物 · 只读社交快照', '【她此刻的快照（只读',
  '【本轮相关记忆', '【此刻（只影响语气', '状态摘要过长已截断',
  '此刻状态部分读不到', '此刻状态取自缓存', '对方称呼「',
  '当前用户的称呼与关系尚无确定记录', '你是小满，住在电脑里小屋的女孩',
  '记忆库当前不可读', '记忆库存在但还没有条目', '生命状态暂不可读',
  '她的身份文件尚未初始化', '身份文件不可读', '没有召回到相关记忆',
  '没有相关记忆', '记忆暂时读不到', '（基础摘要已截断）',
]

test('E6 静态 lint：src/exposure 之外不再硬编码模型可见包装/提示片段', () => {
  const violations = []
  for (const file of walk(SRC)) {
    const rel = path.relative(SRC, file).replace(/\\/g, '/')
    const code = stripComments(fs.readFileSync(file, 'utf8'))
    for (const phrase of FORBIDDEN_PROMPT_PHRASES) {
      if (code.includes(phrase)) violations.push(rel + ': 残留模型可见文案 ' + phrase)
    }
    if (rel === 'client.js') continue // 浏览器 UI 文案不属于模型注入面
    if (TARGET_MODULES.includes(rel.replace(/\//g, path.sep)) || TARGET_MODULES.includes(rel)) {
      if (/['"`][^'"`\n]*【/.test(code)) violations.push(rel + ': 残留段头包装「【…】」')
    }
  }
  assert.deepEqual(violations, [], '模型可见包装必须收编到 src/exposure/**：\n' + violations.join('\n'))
})

test('E6 结构：业务模块委托/再导出 exposure renderers，renderers 不反向依赖业务模块', () => {
  const section = fs.readFileSync(path.join(SRC, 'section.js'), 'utf8')
  assert.ok(section.includes("from './exposure/renderers/section.js'"))
  assert.ok(section.includes('buildVolatileInjection'))
  const persona = fs.readFileSync(path.join(SRC, 'persona.js'), 'utf8')
  assert.ok(persona.includes("from './exposure/renderers/persona.js'"))
  assert.equal(persona.includes('renderPersonaCard(card) {'), false, 'persona.js 不得保留渲染实现')
  assert.ok(fs.readFileSync(path.join(SRC, 'snapshot.js'), 'utf8').includes("from './exposure/renderers/snapshot.js'"))
  const life = fs.readFileSync(path.join(SRC, 'life.js'), 'utf8')
  assert.ok(life.includes("from './exposure/renderers/life.js'"))
  const memory = fs.readFileSync(path.join(SRC, 'memory.js'), 'utf8')
  assert.ok(memory.includes("from './exposure/renderers/memory.js'"))
  const social = fs.readFileSync(path.join(SRC, 'social.js'), 'utf8')
  assert.ok(social.includes("from './exposure/renderers/social.js'"))
  assert.equal(social.includes('【相关人物'), false)
  const emotion = fs.readFileSync(path.join(SRC, 'emotion.js'), 'utf8')
  assert.ok(emotion.includes("from './exposure/renderers/emotion.js'"))
  assert.equal(/voiceStyle:\s*'/.test(emotion), false, 'emotion.js 不得内嵌 voiceStyle 文案')
  const voice = fs.readFileSync(path.join(SRC, 'voice.js'), 'utf8')
  assert.ok(voice.includes("from './exposure/renderers/voice.js'"))
  assert.ok(voice.includes('compileVoicePrompt('))
  const budget = fs.readFileSync(path.join(SRC, 'context', 'budget.js'), 'utf8')
  assert.ok(budget.includes("from '../exposure/renderers/budget.js'"))
  // renderers 只依赖 exposure 与纯工具（timefmt），不得反向 import 业务渲染模块
  const renderersDir = path.join(SRC, 'exposure', 'renderers')
  for (const f of fs.readdirSync(renderersDir)) {
    const text = fs.readFileSync(path.join(renderersDir, f), 'utf8')
    for (const m of text.matchAll(/from ['"]([^'"]+)['"]/g)) {
      const spec = m[1]
      assert.equal(spec.startsWith('..') && /(section|persona|social|life|memory|snapshot|emotion|voice)\.js$/.test(spec), false, f + ' 不得反向依赖业务模块 ' + spec)
    }
  }
})

test('E6 manifest：语音包装/fallback 规则进入 EXPOSURE_MANIFEST 并可编译', async () => {
  const { EXPOSURE_MANIFEST } = await import('../src/exposure/index.js')
  const { compileVoicePrompt } = await import('../src/exposure/compile.js')
  const ids = new Set(EXPOSURE_MANIFEST.rules.map((r) => r.id))
  for (const id of ['rule.voice.emotion-suffix', 'rule.voice.direction-prefix', 'rule.voice.fallback', 'rule.voice.style-prefix']) {
    assert.ok(ids.has(id), 'manifest 缺少 ' + id)
  }
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'emotion', { vars: { style: '温柔' } }).text, '\n\n此刻的情绪与演绎：温柔')
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'direction', { vars: { style: '温柔' } }).text, '用下面的语气读出来：温柔')
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'fallback', {}).text, '用自然的语气读出来。')
  assert.equal(compileVoicePrompt(EXPOSURE_MANIFEST, 'style-prefix', { vars: { style: '温柔' } }).text, '(温柔)')
})
