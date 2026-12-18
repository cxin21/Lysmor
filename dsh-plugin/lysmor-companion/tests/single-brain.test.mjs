/** P0-9 单脑白名单契约（设计 §3.7.2）：源码 + 运行断言。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const REPO = path.join(here, '..', '..', '..')
const READ = (name) => fs.readFileSync(path.join(SRC, name), 'utf8')
const SRC_FILES = fs.readdirSync(SRC).filter((f) => f.endsWith('.js'))

/** 契约只数真实调用点：注释里提到 `xxx(` 不算。 */
const stripComments = (src) => src
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
  .replace(/(^|[^:])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length))

const findCalls = (needle) => {
  const out = []
  for (const f of SRC_FILES) {
    const src = stripComments(READ(f))
    const re = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
    let m
    while ((m = re.exec(src))) out.push({ file: f, idx: m.index, src })
  }
  return out
}

test('P0-9：白名单枚举完整（W1/W2/W3/B1/B2/B3 各有 where/how）', async () => {
  const { SPEAK_SITES, LLM_PURPOSES } = await import('file://' + path.join(SRC, 'single-brain.js').replace(/\\/g, '/'))
  assert.deepEqual(SPEAK_SITES.map((x) => x.id), ['W1', 'W2', 'W3', 'B1', 'B2', 'B3'])
  for (const site of SPEAK_SITES) {
    assert.ok(site.where && site.how, '每个调用点必须有 where/how：' + site.id)
    assert.equal(typeof site.inPlugin, 'boolean')
  }
  assert.ok(LLM_PURPOSES.includes('summary') && LLM_PURPOSES.includes('title') && LLM_PURPOSES.includes('screen-note'))
})

test('P0-9：classifyLlmPurpose 拒绝对话用途，非对话用途放行', async () => {
  const { classifyLlmPurpose } = await import('file://' + path.join(SRC, 'single-brain.js').replace(/\\/g, '/'))
  for (const bad of ['dialogue', 'chat', 'reply', ' DIALOGUE ']) {
    const r = classifyLlmPurpose(bad)
    assert.equal(r.ok, false, '必须拒绝：' + bad)
    assert.equal(r.code, 'dialogue-forbidden')
  }
  assert.equal(classifyLlmPurpose('summary').purpose, 'summary')
  assert.equal(classifyLlmPurpose('screen-note').purpose, 'screen-note')
  assert.equal(classifyLlmPurpose(undefined).purpose, 'unspecified', '旧调用方未传 purpose 时默认 unspecified（可计数）')
  assert.equal(classifyLlmPurpose('weird').purpose, 'other')
})

test('P0-9 源码契约：llm.stream 只在代理路由一处，且带 purpose（非 dialogue）', () => {
  const hits = findCalls('llm.stream(')
  assert.equal(hits.length, 1, 'llm.stream( 必须只在代理路由一处，实际：' + JSON.stringify(hits.map((h) => h.file)))
  assert.equal(hits[0].file, 'index.js')
  const tail = hits[0].src.slice(hits[0].idx, hits[0].idx + 400)
  assert.match(tail, /purpose:\s*pc\.purpose/, 'llm.stream 调用必须带 purpose 且来自 classifyLlmPurpose')
  const src = stripComments(READ('index.js'))
  assert.match(src, /classifyLlmPurpose\(body && body\.purpose\)/, '代理入口必须用 classifyLlmPurpose 判定用途')
  assert.match(src, /if \(!pc\.ok\)[\s\S]{0,240}?403/, 'dialogue 用途必须 403 拒绝')
})

test('P0-9 源码契约：agent.followup 只有一处（cue 投递），不得再有第二条「她的话」通道', () => {
  const hits = findCalls('.followup(')
  assert.equal(hits.length, 1, 'followup( 调用点必须只有 cue 一处，实际：' + JSON.stringify(hits.map((h) => h.file)))
  assert.equal(hits[0].file, 'index.js')
  const around = hits[0].src.slice(Math.max(0, hits[0].idx - 2200), hits[0].idx + 200)
  assert.match(around, /deliverToSessions/, '唯一 followup 调用必须在 deliverToSessions 内')
  assert.equal(stripComments(READ('client.js')).includes('.followup('), false, '客户端不得投递会话消息')
})

test('P0-9 跨仓库：鱼脑不再用自有 prompt 生成主动正文', () => {
  const py = fs.readFileSync(path.join(REPO, 'runtime', 'fish_runtime', 'lifekernel', 'standalone_webchat.py'), 'utf8')
  for (const dead of ['def _proactive_prompt', 'def _proactive_context', 'def _proactive_gate', '_push_append(reply)']) {
    assert.equal(py.includes(dead), false, '第二套 prompt 栈残留：' + dead)
  }
  assert.match(py, /_push_append\(kind=str\(kind\), facts=facts/, '主动路径必须只写 cue（facts）')
})
