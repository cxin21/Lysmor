/** E3：Live2D 内联标记正式出站变换（DSH llm/stream waterfall）回归。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createInlineOutboundTransform, transformInlineOutboundStream } from '../src/live2d-inline-outbound.js'

async function collect(chunks, opts = {}) {
  const actions = []
  const rejected = []
  const out = []
  const source = (async function* () { for (const c of chunks) yield c })()
  for await (const c of transformInlineOutboundStream(source, {
    ...opts,
    onAction: (a) => actions.push(a),
    onRejected: (r) => rejected.push(r),
  })) out.push(c)
  return { out, actions, rejected }
}

const textOf = (out) => out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')

test('跨 text-delta chunk 状态机：标记被剥离、动作按序派发、block-end 权威文本用过滤后内容重建', async () => {
  const raw = '你好⟦m: camera preset=face zoom=1.2 durationMs=600⟧世界'
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '你好⟦m: ca' },
    { type: 'text-delta', index: 0, text: 'mera preset=face zoom=1.2 durationMs=600⟧世界' },
    { type: 'block-end', index: 0, block: { type: 'text', text: raw } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const r = await collect(chunks)
  assert.equal(textOf(r.out), '你好世界')
  assert.equal(r.out.some((c) => JSON.stringify(c).includes('⟦m:')), false, '输出 chunk 不含标记')
  const end = r.out.find((c) => c.type === 'block-end')
  assert.equal(end.block.type, 'text')
  assert.equal(end.block.text, '你好世界', 'BlockAssembler 以 block-end 为权威，必须也是已过滤文本')
  assert.deepEqual(r.actions, [{ command: 'camera', params: { preset: 'face', zoom: 1.2, durationMs: 600 } }])
  assert.deepEqual(r.rejected, [])
  assert.equal(r.out[r.out.length - 1].type, 'finish')
  assert.ok(r.out.findIndex((c) => c.type === 'text-delta') < r.out.findIndex((c) => c.type === 'block-end'))
})

test('流末尾 flush：未闭合标记与半截前缀在 finish 前/无 finish 时都不丢尾部文本与拒绝计数', async () => {
  const withFinish = await collect([
    { type: 'text-delta', index: 0, text: 'A⟦m: nod amp=0.7' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(textOf(withFinish.out), 'A')
  assert.equal(withFinish.out[withFinish.out.length - 1].type, 'finish')
  assert.equal(withFinish.actions.length, 0)
  assert.deepEqual(withFinish.rejected.map((x) => x.code), ['UNCLOSED'])
  assert.equal(JSON.stringify(withFinish.rejected).includes('nod'), false, '拒绝元数据不回显标记原文')

  const noFinish = await collect([{ type: 'text-delta', index: 0, text: 'hello⟦' }])
  assert.equal(textOf(noFinish.out), 'hello⟦')
  assert.deepEqual(noFinish.rejected, [])

  const halfMarker = await collect([{ type: 'text-delta', index: 0, text: 'tail⟦m: wave' }])
  assert.equal(textOf(halfMarker.out), 'tail')
  assert.deepEqual(halfMarker.rejected.map((x) => x.code), ['UNCLOSED'])
})

test('转义 ⟦⟦m: 输出字面量；非法/超长标记静默拒绝且不泄漏正文', async () => {
  const escaped = await collect([{ type: 'text-delta', index: 0, text: 'A⟦⟦m: wave⟧B' }])
  assert.equal(textOf(escaped.out), 'A⟦m: wave⟧B')
  assert.deepEqual(escaped.actions, [])
  assert.deepEqual(escaped.rejected, [])

  const bad = await collect([
    { type: 'text-delta', index: 0, text: 'x⟦m: SECRET_CMD body=TOPSECRET⟧y' },
    { type: 'text-delta', index: 0, text: 'z⟦m: nod ' + 'a'.repeat(300) + '⟧w' },
  ])
  assert.equal(textOf(bad.out), 'xyzw')
  assert.deepEqual(bad.rejected.map((x) => x.code), ['UNKNOWN_COMMAND', 'TOO_LONG'])
  assert.equal(JSON.stringify(bad.rejected).includes('SECRET'), false)
})

test('适配器只发权威 block-end（无 delta）时同样过滤；多点标记与 params 顺序保持', async () => {
  const r = await collect([
    { type: 'block-start', index: 2, blockType: 'text' },
    { type: 'block-end', index: 2, block: { type: 'text', text: 'P⟦m: nod amp=0.7⟧Q⟦m: stop⟧R' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(textOf(r.out), 'PQR')
  assert.equal(r.out.find((c) => c.type === 'block-end').block.text, 'PQR')
  assert.deepEqual(r.actions, [{ command: 'nod', params: { amp: 0.7 } }, { command: 'stop', params: {} }])
})

test('不触碰非 text 内容：reasoning/tool-call/usage 原样透传；markdown 代码中的无标记文本不被改动', async () => {
  const chunks = [
    { type: 'block-start', index: 0, blockType: 'reasoning' },
    { type: 'reasoning-delta', index: 0, text: '思考里出现 ⟦m: nod⟧ 不能当动作也不能被改写' },
    { type: 'tool-call-delta', index: 1, id: 'c1', name: 'bash', argumentsDelta: '{"cmd":"⟦m: stop⟧"}' },
    { type: 'text-delta', index: 2, text: '普通文本 and ```code``` 保留' },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const r = await collect(chunks)
  assert.deepEqual(r.actions, [])
  assert.deepEqual(r.rejected, [])
  const reasoning = r.out.find((c) => c.type === 'reasoning-delta')
  assert.ok(reasoning.text.includes('⟦m: nod⟧'), 'reasoning 原样透传')
  const tool = r.out.find((c) => c.type === 'tool-call-delta')
  assert.ok(tool.argumentsDelta.includes('⟦m: stop⟧'), 'tool-call 参数原样透传')
  assert.equal(textOf(r.out), '普通文本 and ```code``` 保留')
  assert.ok(r.out.find((c) => c.type === 'usage'))
})

test('同步 transform API：finish 幂等、可见文本累计与 pending 诊断；原 chunk 对象不被修改', async () => {
  const t = createInlineOutboundTransform()
  const original = { type: 'text-delta', index: 0, text: 'A⟦m: nod⟧B⟦m: ca' }
  const copy = { ...original }
  const out = []
  for (const c of t.push(original)) out.push(c)
  assert.deepEqual(original, copy, '不得原地改写宿主 chunk')
  assert.equal(t.visibleText(0), 'AB')
  assert.equal(t.pending(), '⟦m: ca')
  const tail = t.finish()
  assert.deepEqual(tail, [])
  assert.deepEqual(t.finish(), [], 'finish 幂等')
  assert.equal(t.pending(), '')
  assert.equal(textOf(out), 'AB')
})

test('多 text block（顺序）：每个 block 独立解析/关闭，block-end 文本与动作不跨块污染', async () => {
  const r = await collect([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'A⟦m: nod' },
    { type: 'text-delta', index: 0, text: '⟧B' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'A⟦m: nod⟧B' } },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 1, text: 'C⟦m: wa' },
    { type: 'text-delta', index: 1, text: 've⟧D' },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'C⟦m: wave⟧D' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(textOf(r.out), 'ABCD')
  assert.deepEqual(r.actions.map((a) => a.command), ['nod', 'wave'])
  assert.deepEqual(r.out.filter((c) => c.type === 'block-end').map((c) => c.block.text), ['AB', 'CD'])
  assert.equal(JSON.stringify(r.out).includes('⟦m:'), false)
})

test('多 text block（交错 delta，StreamChunk index 关联）：各 index 独立状态机，交错标记不泄漏不误派发', async () => {
  const r = await collect([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'A⟦m: no' },
    { type: 'text-delta', index: 1, text: 'X⟦m: wave⟧Y' },
    { type: 'text-delta', index: 0, text: 'd⟧B' },
    { type: 'text-delta', index: 1, text: 'Z' },
    { type: 'block-end', index: 0, block: { type: 'text', text: 'A⟦m: nod⟧B' } },
    { type: 'block-end', index: 1, block: { type: 'text', text: 'X⟦m: wave⟧YZ' } },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(textOf(r.out.filter((c) => c.index === 0)), 'AB')
  assert.equal(textOf(r.out.filter((c) => c.index === 1)), 'XYZ')
  assert.deepEqual(r.actions.map((a) => a.command), ['wave', 'nod'])
  assert.deepEqual(r.out.filter((c) => c.type === 'block-end').map((c) => c.block.text), ['AB', 'XYZ'])
  assert.equal(JSON.stringify(r.out).includes('⟦m:'), false)
  assert.deepEqual(r.rejected, [])
})

test('finish / 中断：无 block-end 的多个开放 text block 在 finish 前各自 flush；消费者提前 return 或 aborted finish 不泄漏未闭合标记', async () => {
  const openMulti = await collect([
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'block-start', index: 1, blockType: 'text' },
    { type: 'text-delta', index: 0, text: 'p⟦m: nod⟧q' },
    { type: 'text-delta', index: 1, text: 'r⟦m: smi' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  assert.equal(textOf(openMulti.out.filter((c) => c.index === 0)), 'pq')
  assert.equal(textOf(openMulti.out.filter((c) => c.index === 1)), 'r')
  assert.deepEqual(openMulti.actions.map((a) => a.command), ['nod'])
  assert.deepEqual(openMulti.rejected.map((x) => x.code), ['UNCLOSED'])
  assert.equal(openMulti.out[openMulti.out.length - 1].type, 'finish')

  // 消费者在首个 chunk 后提前结束（对应 agent-loop signal abort 的 iterator.return）：未闭合标记不得泄漏
  const actions = []
  const out = []
  const src = (async function* () {
    yield { type: 'text-delta', index: 0, text: 'hi⟦m: nod' }
    yield { type: 'text-delta', index: 0, text: '⟧bye' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
  for await (const c of transformInlineOutboundStream(src, { onAction: (a) => actions.push(a) })) {
    out.push(c)
    break
  }
  assert.equal(textOf(out), 'hi')
  assert.deepEqual(actions, [])
  assert.equal(JSON.stringify(out).includes('⟦m:'), false)

  // 适配器产出 aborted finish：flush 尾部文本/拒绝计数，未闭合标记丢弃，finish 保留
  const aborted = await collect([
    { type: 'text-delta', index: 0, text: 'hello⟦m: nod amp=0.7' },
    { type: 'finish', reason: { kind: 'aborted', reason: 'user' } },
  ])
  assert.equal(textOf(aborted.out), 'hello')
  assert.deepEqual(aborted.actions, [])
  assert.deepEqual(aborted.rejected.map((x) => x.code), ['UNCLOSED'])
  assert.equal(aborted.out[aborted.out.length - 1].reason.kind, 'aborted')
})
