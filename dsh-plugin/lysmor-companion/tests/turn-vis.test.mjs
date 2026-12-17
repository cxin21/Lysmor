/** M2-1 可见性判定纯函数回归（设计 §5.2 / §3.3 / §3.7；验收 S-03/S-04/S-05）。
 *
 * 覆盖：三级判定（final/commentary/tool）、final 必须晚于最后一个 tool/result、
 * 多 turn 过滤、assistant 文本多种形状、toolCallId 两种形状、同毫秒/乱序定序、
 * 已播即算（spoken ∪ final 去重、offsetChars 截断）、坏输入防御与纯函数性质。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const vis = await load('turn/vis.js')
const { classifyTurnSpeech } = vis

function assistant(id, text, opts = {}) {
  const { turn, time } = opts
  return {
    type: 'assistant/message',
    ...(time !== undefined ? { time } : {}),
    data: {
      ...(turn !== undefined ? { turn } : {}),
      message: { id, role: 'assistant', content: [{ type: 'text', text }] },
    },
  }
}

function toolCall(callId, name, opts = {}) {
  const { turn, time } = opts
  return {
    type: 'tool/call',
    ...(time !== undefined ? { time } : {}),
    data: { ...(turn !== undefined ? { turn } : {}), callId, ...(name !== undefined ? { name } : {}) },
  }
}

function toolResult(callId, opts = {}) {
  const { turn, time } = opts
  return {
    type: 'tool/result',
    ...(time !== undefined ? { time } : {}),
    data: { ...(turn !== undefined ? { turn } : {}), message: { toolCallId: callId } },
  }
}

test('S-03 纯文本轮：唯一文本即 final，commentary=[]，写回含 final', () => {
  const events = [
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    { type: 'user/message', time: 5, data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '在吗' }] } } },
    assistant('m-1', '在的，我一直都在。', { turn: 1, time: 10 }),
    { type: 'turn/end', time: 20, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const r = classifyTurnSpeech(events)
  assert.deepEqual(r.final, { text: '在的，我一直都在。', messageId: 'm-1', turn: 1 })
  assert.deepEqual(r.commentary, [])
  assert.deepEqual(r.tools, [])
  assert.equal(r.replies, 1)
  assert.equal(r.reason, 'final')
  assert.equal(r.turn, 1)
  assert.deepEqual(r.remembered, [{ text: '在的，我一直都在。', source: 'final' }])
  assert.equal(r.rememberedText, '在的，我一直都在。')
})

test('S-04 文本→tool/call→tool/result→文本：final=后文本，前文本进 commentary 不进 final', () => {
  const events = [
    assistant('m-1', '我先看一下这两处代码。', { turn: 1, time: 100 }),
    toolCall('c-1', 'read', { turn: 1, time: 110 }),
    toolResult('c-1', { turn: 1, time: 120 }),
    assistant('m-2', '改好了，两处都收口了。', { turn: 1, time: 200 }),
  ]
  const r = classifyTurnSpeech(events)
  assert.equal(r.final.text, '改好了，两处都收口了。')
  assert.equal(r.final.messageId, 'm-2')
  assert.equal(r.final.turn, 1)
  assert.deepEqual(r.commentary, [{ text: '我先看一下这两处代码。', messageId: 'm-1', turn: 1 }])
  assert.ok(!r.final.text.includes('我先看一下'))
  assert.equal(r.replies, 2)
  assert.equal(r.reason, 'final')
  assert.deepEqual(r.tools, [
    { name: 'read', callId: 'c-1' },
    { name: '', callId: 'c-1' },
  ])
  assert.deepEqual(r.remembered, [{ text: '改好了，两处都收口了。', source: 'final' }])
  assert.equal(r.rememberedText, '改好了，两处都收口了。')
})

test('S-05 tool/result→无收尾（只有 reasoning/空 assistant）：final=null，写回仅已播', () => {
  const events = [
    toolCall('c-1', 'bash', { turn: 1, time: 10 }),
    toolResult('c-1', { turn: 1, time: 20 }),
    { type: 'reasoning-delta', time: 21, data: { turn: 1, text: '这是思考，不应成为 final' } },
    { type: 'assistant/message', time: 22, data: { turn: 1, message: { id: 'm-empty', role: 'assistant', content: [] } } },
  ]
  const spoken = [{ sentenceId: 's-1-1', text: '刚才说过的一句。', offsetChars: 99 }]
  const r = classifyTurnSpeech(events, { spoken })
  assert.equal(r.final, null)
  assert.equal(r.reason, 'no-text')
  assert.deepEqual(r.commentary, [])
  assert.equal(r.replies, 0)
  assert.deepEqual(r.remembered, [{ sentenceId: 's-1-1', text: '刚才说过的一句。', source: 'spoken' }])
  assert.equal(r.rememberedText, '刚才说过的一句。')
  assert.equal(r.tools.length, 2)
  const noSpoken = classifyTurnSpeech(events)
  assert.equal(noSpoken.final, null)
  assert.deepEqual(noSpoken.remembered, [])
  assert.equal(noSpoken.rememberedText, '')
})

test('S-05 变体：旁白→tool/result→无收尾：不把工具前旁白当 final（before-tool），已播仍进写回', () => {
  const events = [
    assistant('m-1', '我先查一下。', { turn: 1, time: 10 }),
    toolCall('c-1', 'read', { turn: 1, time: 20 }),
    toolResult('c-1', { turn: 1, time: 30 }),
  ]
  const r = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '我先查一下。' }] })
  assert.equal(r.final, null)
  assert.equal(r.reason, 'before-tool-result')
  assert.deepEqual(r.commentary, [{ text: '我先查一下。', messageId: 'm-1', turn: 1 }])
  assert.equal(r.replies, 1)
  assert.deepEqual(r.remembered, [{ sentenceId: 's-1-1', text: '我先查一下。', source: 'spoken' }])
  const r2 = classifyTurnSpeech(events)
  assert.equal(r2.final, null)
  assert.deepEqual(r2.remembered, [])
  assert.equal(r2.rememberedText, '')
})

test('文本→steer(user/message)→文本：final=最后一条，前一条为 commentary', () => {
  const events = [
    assistant('m-1', '我先用 A 文件。', { turn: 1, time: 100 }),
    { type: 'user/message', time: 150, data: { turn: 1, message: { role: 'user', content: [{ type: 'text', text: '用 B 文件' }] } } },
    assistant('m-2', '好，改用 B 文件。', { turn: 1, time: 200 }),
  ]
  const r = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '我先用 A 文件。' }] })
  assert.equal(r.final.text, '好，改用 B 文件。')
  assert.deepEqual(r.commentary, [{ text: '我先用 A 文件。', messageId: 'm-1', turn: 1 }])
  assert.equal(r.replies, 2)
  assert.deepEqual(r.remembered, [
    { sentenceId: 's-1-1', text: '我先用 A 文件。', source: 'spoken' },
    { text: '好，改用 B 文件。', source: 'final' },
  ])
  assert.equal(r.rememberedText, '我先用 A 文件。\n好，改用 B 文件。')
})

test('toolCallId 两种形状都识别（data.callId / data.message.toolCallId，call/result 均兼容），name 三处兜底', () => {
  const events = [
    { type: 'tool/call', time: 10, data: { turn: 1, callId: 'c-1', name: 'read' } },
    { type: 'tool/call', time: 11, data: { turn: 1, callId: 'c-2', toolName: 'bash' } },
    { type: 'tool/call', time: 12, data: { turn: 1, callId: 'c-3', call: { name: 'grep', arguments: '不应读取' } } },
    { type: 'tool/call', time: 13, data: { turn: 1, callId: 'c-4' } },
    { type: 'tool/call', time: 14, data: { turn: 1, message: { toolCallId: 'c-5' }, name: 'from-message-callid' } },
    { type: 'tool/result', time: 20, data: { turn: 1, message: { toolCallId: 'c-1' } } },
    { type: 'tool/result', time: 21, data: { turn: 1, callId: 'c-2' } },
    { type: 'tool/result', time: 22, data: { turn: 1, message: { toolCallId: 'c-5' } } },
  ]
  const r = classifyTurnSpeech(events)
  assert.deepEqual(r.tools, [
    { name: 'read', callId: 'c-1' },
    { name: 'bash', callId: 'c-2' },
    { name: 'grep', callId: 'c-3' },
    { name: '', callId: 'c-4' },
    { name: 'from-message-callid', callId: 'c-5' },
    { name: '', callId: 'c-1' },
    { name: '', callId: 'c-2' },
    { name: '', callId: 'c-5' },
  ])
  assert.equal(r.final, null)
  assert.equal(r.reason, 'no-reply')
})

test('多 turn：options.turn 只取指定轮；不传取最后轮；缺失 data.turn 时按 turn/start..turn/end 区间归属', () => {
  const events = [
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    assistant('m-1', '第一轮回答', { time: 10 }),
    assistant('m-1b', '第一轮补充', { turn: 1, time: 15 }),
    { type: 'turn/end', time: 20, data: { turn: 1 } },
    { type: 'turn/start', time: 100, data: { turn: 2 } },
    assistant('m-2a', '第二轮旁白', { time: 110 }),
    toolCall('c-2', 'read', { time: 120 }),
    toolResult('c-2', { time: 130 }),
    assistant('m-2b', '第二轮收尾', { time: 140 }),
    { type: 'turn/end', time: 150, data: { turn: 2 } },
  ]
  const last = classifyTurnSpeech(events)
  assert.equal(last.turn, 2)
  assert.equal(last.final.text, '第二轮收尾')
  assert.equal(last.final.messageId, 'm-2b')
  assert.equal(last.final.turn, 2)
  assert.deepEqual(last.commentary, [{ text: '第二轮旁白', messageId: 'm-2a', turn: 2 }])
  assert.deepEqual(last.tools, [{ name: 'read', callId: 'c-2' }, { name: '', callId: 'c-2' }])
  const t1 = classifyTurnSpeech(events, { turn: 1 })
  assert.equal(t1.turn, 1)
  assert.equal(t1.final.text, '第一轮补充')
  assert.equal(t1.final.turn, 1)
  assert.deepEqual(t1.commentary, [{ text: '第一轮回答', messageId: 'm-1', turn: 1 }])
  assert.deepEqual(t1.tools, [])
  assert.equal(t1.replies, 2)
  const t2 = classifyTurnSpeech(events, { turn: 2 })
  assert.equal(t2.final.text, '第二轮收尾')
  assert.equal(t2.replies, 2)
  const missing = classifyTurnSpeech(events, { turn: 99 })
  assert.equal(missing.turn, 99)
  assert.equal(missing.final, null)
  assert.equal(missing.reason, 'no-reply')
  assert.deepEqual(missing.commentary, [])
  const badTurn = classifyTurnSpeech(events, { turn: NaN })
  assert.equal(badTurn.turn, 2)
  assert.equal(badTurn.final.text, '第二轮收尾')
})

test('同毫秒/乱序事件确定性：按 time 排序，同毫秒按 seq 或传入顺序，重复调用 deepEqual', () => {
  const before = assistant('m-before', '旁白', { turn: 1, time: 100 })
  const call = toolCall('c-1', 'read', { turn: 1, time: 200 })
  const result = toolResult('c-1', { turn: 1, time: 250 })
  const after = assistant('m-after', '收尾', { turn: 1, time: 300 })
  const r1 = classifyTurnSpeech([after, result, call, before])
  const r2 = classifyTurnSpeech([before, call, result, after])
  assert.deepEqual(r1, r2)
  assert.equal(r1.final.text, '收尾')
  assert.deepEqual(r1.commentary.map((x) => x.text), ['旁白'])
  assert.deepEqual(r1.tools, [{ name: 'read', callId: 'c-1' }, { name: '', callId: 'c-1' }])
  // 同毫秒且缺 seq：保持传入顺序
  const sameA = assistant('m-before', '先说的', { turn: 1, time: 100 })
  const sameCall = toolCall('c-1', 'read', { turn: 1, time: 100 })
  const sameResult = toolResult('c-1', { turn: 1, time: 100 })
  const sameB = assistant('m-after', '最后说的', { turn: 1, time: 100 })
  const sameMs = classifyTurnSpeech([sameA, sameCall, sameResult, sameB])
  assert.equal(sameMs.final.text, '最后说的')
  assert.deepEqual(sameMs.commentary, [{ text: '先说的', messageId: 'm-before', turn: 1 }])
  // 同毫秒带 seq：乱序传入也按 seq 定序
  const seqA = { ...sameA, seq: 1 }
  const seqCall = { ...sameCall, seq: 2 }
  const seqResult = { ...sameResult, seq: 3 }
  const seqB = { ...sameB, seq: 4 }
  const s1 = classifyTurnSpeech([seqB, seqResult, seqA, seqCall])
  const s2 = classifyTurnSpeech([seqA, seqCall, seqResult, seqB])
  assert.deepEqual(s1, s2)
  assert.equal(s1.final.text, '最后说的')
  assert.deepEqual(s1.commentary, [{ text: '先说的', messageId: 'm-before', turn: 1 }])
  // 同毫秒缺 seq：最后一条文本在 tool/result 之前 → 不能当 final
  const beforeTool = classifyTurnSpeech([sameA, sameCall, sameResult])
  assert.equal(beforeTool.final, null)
  assert.equal(beforeTool.reason, 'before-tool-result')
})

test('已播即算：spoken ∪ final 按文本全等/sentenceId 去重，offsetChars 不足时只计截断片段', () => {
  const events = [assistant('m-1', '收尾这句。', { turn: 1, time: 10 })]
  const bare = classifyTurnSpeech(events)
  assert.deepEqual(bare.remembered, [{ text: '收尾这句。', source: 'final' }])
  const full = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '收尾这句。', offsetChars: 5 }] })
  assert.deepEqual(full.remembered, [{ sentenceId: 's-1-1', text: '收尾这句。', source: 'spoken' }])
  assert.equal(full.rememberedText, '收尾这句。')
  assert.equal(full.final.text, '收尾这句。')
  const over = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '收尾这句。', offsetChars: 99 }] })
  assert.deepEqual(over.remembered, [{ sentenceId: 's-1-1', text: '收尾这句。', source: 'spoken' }])
  const multi = classifyTurnSpeech(events, {
    spoken: [
      { sentenceId: 's-1-1', text: '第一句。' },
      { sentenceId: 's-1-2', text: '第二句。', offsetChars: 10 },
    ],
  })
  assert.deepEqual(multi.remembered, [
    { sentenceId: 's-1-1', text: '第一句。', source: 'spoken' },
    { sentenceId: 's-1-2', text: '第二句。', source: 'spoken' },
    { text: '收尾这句。', source: 'final' },
  ])
  assert.equal(multi.rememberedText, '第一句。\n第二句。\n收尾这句。')
  const byId = classifyTurnSpeech(events, { spoken: [{ sentenceId: 'm-1', text: '另一段已播。' }] })
  assert.deepEqual(byId.remembered, [
    { sentenceId: 'm-1', text: '另一段已播。', source: 'spoken' },
    { text: '收尾这句。', source: 'final' },
  ])
  assert.equal(byId.rememberedText, '另一段已播。\n收尾这句。')
  const partial = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '收尾这句。', offsetChars: 2 }] })
  assert.deepEqual(partial.remembered, [
    { sentenceId: 's-1-1', text: '收尾', source: 'spoken' },
    { text: '收尾这句。', source: 'final' },
  ])
  assert.equal(partial.rememberedText, '收尾\n收尾这句。')
  const zero = classifyTurnSpeech(events, { spoken: [{ text: '收尾这句。', offsetChars: 0 }] })
  assert.deepEqual(zero.remembered, [{ text: '收尾这句。', source: 'final' }])
})

test('空/坏 spoken 忽略，不抛错；offsetChars 非法项跳过', () => {
  const events = [assistant('m-1', '最终回答', { turn: 1, time: 10 })]
  const spoken = [
    null,
    undefined,
    '字符串',
    42,
    [],
    {},
    { text: '' },
    { text: '   ' },
    { text: 123 },
    { text: '坏 offset', offsetChars: NaN },
    { text: '坏 offset2', offsetChars: Infinity },
    { text: '坏 offset3', offsetChars: '3' },
    { text: '负 offset', offsetChars: -1 },
    { sentenceId: 7, text: '有效一句', offsetChars: 2 },
  ]
  const r = classifyTurnSpeech(events, { spoken })
  assert.deepEqual(r.remembered, [
    { text: '有效', source: 'spoken' },
    { text: '最终回答', source: 'final' },
  ])
  assert.equal(r.rememberedText, '有效\n最终回答')
  assert.deepEqual(classifyTurnSpeech(events, { spoken: 'oops' }).remembered, [{ text: '最终回答', source: 'final' }])
  assert.deepEqual(classifyTurnSpeech(events, { spoken: { text: 'x' } }).remembered, [{ text: '最终回答', source: 'final' }])
})

test('assistant 文本形状兼容：content 文本块 / message.text / data.content 字符串；reasoning 块与空文本不计', () => {
  const events = [
    { type: 'assistant/message', time: 10, data: { turn: 1, message: { id: 'm-blocks', content: [
      { type: 'reasoning', text: '不该被读到的思考' },
      { type: 'text', text: '第一段' },
      { type: 'tool_use', text: '工具块里的字也不算' },
      { type: 'text', text: '第二段' },
    ] } } },
    { type: 'assistant/message', time: 11, data: { turn: 1, message: { id: 'm-text', text: '来自 message.text' } } },
    { type: 'assistant/message', time: 12, data: { turn: 1, message: { id: 'm-content-string', content: '来自 message.content 字符串' } } },
    { type: 'assistant/message', time: 13, data: { turn: 1, messageId: 'm-data-content', content: '来自 data.content 字符串' } },
    { type: 'assistant/message', time: 14, data: { turn: 1, message: { id: 'm-empty', content: [{ type: 'text', text: '   ' }], text: ' \n ' } } },
  ]
  const r = classifyTurnSpeech(events)
  assert.equal(r.replies, 4)
  assert.deepEqual(r.final, { text: '来自 data.content 字符串', messageId: 'm-data-content', turn: 1 })
  assert.deepEqual(r.commentary, [
    { text: '第一段\n第二段', messageId: 'm-blocks', turn: 1 },
    { text: '来自 message.text', messageId: 'm-text', turn: 1 },
    { text: '来自 message.content 字符串', messageId: 'm-content-string', turn: 1 },
  ])
  assert.ok(!JSON.stringify(r).includes('不该被读到的思考'))
  assert.ok(!JSON.stringify(r).includes('工具块里的字'))
})

test('只有 reasoning-* 或空 assistant：final=null，reasoning 正文不成为 final/commentary', () => {
  const events = [
    { type: 'reasoning-delta', time: 10, data: { turn: 1, text: '思考正文' } },
    { type: 'reasoning/message', time: 11, data: { turn: 1, message: { content: [{ type: 'text', text: '思考消息' }] } } },
    { type: 'assistant/message', time: 12, data: { turn: 1, message: { id: 'm-1', content: [{ type: 'reasoning', text: '块内思考' }] } } },
    { type: 'assistant/message', time: 13, data: { turn: 1, message: { id: 'm-2', content: [] } } },
  ]
  const r = classifyTurnSpeech(events)
  assert.equal(r.final, null)
  assert.equal(r.reason, 'no-text')
  assert.deepEqual(r.commentary, [])
  assert.deepEqual(r.tools, [])
  assert.equal(r.replies, 0)
  assert.deepEqual(r.remembered, [])
  assert.equal(r.rememberedText, '')
})

test('坏输入不抛错：null/非数组/缺 data/垃圾项返回安全默认，合法事件仍可判', () => {
  const safe = (r) => {
    assert.equal(r.final, null)
    assert.deepEqual(r.commentary, [])
    assert.deepEqual(r.tools, [])
    assert.equal(r.replies, 0)
    assert.equal(typeof r.reason, 'string')
    assert.ok(r.reason.length > 0)
    assert.deepEqual(r.remembered, [])
    assert.equal(r.rememberedText, '')
    assert.equal(typeof r.rememberedText, 'string')
  }
  safe(classifyTurnSpeech())
  safe(classifyTurnSpeech(null))
  safe(classifyTurnSpeech(undefined))
  safe(classifyTurnSpeech('not-array'))
  safe(classifyTurnSpeech(42))
  safe(classifyTurnSpeech({}))
  safe(classifyTurnSpeech([null, undefined, 1, 'x', [], { type: 123 }, { type: 'assistant/message' }, { type: 'assistant/message', data: null }]))
  assert.equal(classifyTurnSpeech(null).turn, null)
  assert.equal(typeof classifyTurnSpeech(null, null).reason, 'string')
  assert.equal(classifyTurnSpeech(null, { turn: '2' }).turn, null)
  // 缺 data 的 tool 事件不抛：name 空串、callId null
  const missingData = classifyTurnSpeech([{ type: 'tool/call' }, { type: 'tool/result' }])
  assert.equal(missingData.final, null)
  assert.deepEqual(missingData.tools, [{ name: '', callId: null }, { name: '', callId: null }])
  // 合法的缺 data.turn 区间 + 中间垃圾项不抛
  const mixed = [null, { type: 'turn/start', time: 1 }, { type: 'assistant/message', time: 2, data: { message: { id: 'm-1', content: [{ type: 'text', text: '仍可判定' }] } } }, '坏项', { type: 'turn/end', time: 3 }]
  const r = classifyTurnSpeech(mixed)
  assert.equal(r.final.text, '仍可判定')
  assert.equal(r.final.turn, null)
  // 无可解析轮次时显式 turn 仍可作用于唯一隐式轮
  const implicit = classifyTurnSpeech([{ type: 'assistant/message', time: 2, data: { message: { id: 'm-1', content: [{ type: 'text', text: '隐式轮' }] } } }], { turn: 7 })
  assert.equal(implicit.turn, 7)
  assert.equal(implicit.final.text, '隐式轮')
  assert.equal(implicit.final.turn, 7)
})

test('纯函数：同一输入两次 deepEqual、入参深冻结不改、返回每次新对象', () => {
  const deepFreeze = (o) => {
    if (!o || typeof o !== 'object' || Object.isFrozen(o)) return o
    Object.freeze(o)
    for (const k of Object.keys(o)) deepFreeze(o[k])
    return o
  }
  const events = deepFreeze([
    { type: 'turn/start', time: 0, data: { turn: 1 } },
    assistant('m-1', '先看看', { turn: 1, time: 10 }),
    toolCall('c-1', 'read', { turn: 1, time: 20 }),
    toolResult('c-1', { turn: 1, time: 30 }),
    assistant('m-2', '看完了', { turn: 1, time: 40 }),
    { type: 'turn/end', time: 50, data: { turn: 1 } },
  ])
  const options = deepFreeze({ turn: 1, spoken: [{ sentenceId: 's-1-1', text: '先看看', offsetChars: 3 }, { sentenceId: 's-1-2', text: '第一句' }] })
  const snapshotEvents = JSON.stringify(events)
  const snapshotOptions = JSON.stringify(options)
  const r1 = classifyTurnSpeech(events, options)
  const r2 = classifyTurnSpeech(events, options)
  assert.deepEqual(r1, r2)
  assert.equal(JSON.stringify(events), snapshotEvents)
  assert.equal(JSON.stringify(options), snapshotOptions)
  assert.ok(Object.isFrozen(events[1].data.message.content[0]))
  r1.commentary.push({ text: '污染', messageId: 'x', turn: 1 })
  r1.remembered.length = 0
  const r3 = classifyTurnSpeech(events, options)
  assert.deepEqual(r3, r2)
  assert.notEqual(r1.commentary, r2.commentary)
  assert.notEqual(r1.remembered, r2.remembered)
  assert.notEqual(r1.final, r2.final)
})

test('不触碰工具参数/结果：arguments/result/content 抛错 getter 也不影响判定', () => {
  const boom = () => { throw new Error('不应读取工具参数/结果') }
  const callData = { turn: 1, callId: 'c-1', name: 'read' }
  Object.defineProperty(callData, 'arguments', { get: boom, enumerable: true })
  const callObj = { name: 'grep' }
  Object.defineProperty(callObj, 'arguments', { get: boom, enumerable: true })
  const callData2 = { turn: 1, callId: 'c-2', call: callObj }
  const resultData = { turn: 1, message: { toolCallId: 'c-1' } }
  Object.defineProperty(resultData, 'result', { get: boom, enumerable: true })
  Object.defineProperty(resultData, 'content', { get: boom, enumerable: true })
  Object.defineProperty(resultData.message, 'content', { get: boom, enumerable: true })
  const reasoningData = { turn: 1 }
  Object.defineProperty(reasoningData, 'text', { get: boom, enumerable: true })
  const events = [
    { type: 'tool/call', time: 10, data: callData },
    { type: 'tool/call', time: 11, data: callData2 },
    { type: 'tool/result', time: 20, data: resultData },
    { type: 'reasoning-delta', time: 21, data: reasoningData },
    assistant('m-1', '回答', { turn: 1, time: 30 }),
  ]
  const r = classifyTurnSpeech(events)
  assert.equal(r.final.text, '回答')
  assert.deepEqual(r.tools, [
    { name: 'read', callId: 'c-1' },
    { name: 'grep', callId: 'c-2' },
    { name: '', callId: 'c-1' },
  ])
})

test('轮次归属优先 data.turn，其次 event.turn；无 turn/end 的显式 turn 仍成套', () => {
  const events = [
    { type: 'assistant/message', time: 10, turn: 3, data: { message: { id: 'm-top', content: [{ type: 'text', text: '顶层 turn' }] } } },
    { type: 'assistant/message', time: 20, turn: 3, data: { turn: 4, message: { id: 'm-data', content: [{ type: 'text', text: 'data.turn 优先' }] } } },
  ]
  const r3 = classifyTurnSpeech(events, { turn: 3 })
  assert.equal(r3.final.text, '顶层 turn')
  assert.equal(r3.final.turn, 3)
  const r4 = classifyTurnSpeech(events, { turn: 4 })
  assert.equal(r4.final.text, 'data.turn 优先')
  assert.equal(r4.final.turn, 4)
  const last = classifyTurnSpeech(events)
  assert.equal(last.turn, 4)
  assert.equal(last.final.text, 'data.turn 优先')
})

test('H-1 尾部悬空 tool/call（无 result，error 收尾）：不把调用前文本当 final', () => {
  const events = [
    assistant('m-a', '我这就去改文件。', { turn: 1, time: 10 }),
    toolCall('c-edit', 'edit_file', { turn: 1, time: 20 }),
    { type: 'turn/end', time: 30, data: { turn: 1, reason: { kind: 'error' } } },
  ]
  const r = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '我这就去改文件。' }] })
  assert.equal(r.final, null)
  assert.equal(r.reason, 'before-tool-call')
  assert.deepEqual(r.commentary, [{ text: '我这就去改文件。', messageId: 'm-a', turn: 1 }])
  assert.deepEqual(r.remembered, [{ sentenceId: 's-1-1', text: '我这就去改文件。', source: 'spoken' }])
  assert.equal(r.rememberedText, '我这就去改文件。')
  const bare = classifyTurnSpeech(events)
  assert.equal(bare.final, null)
  assert.deepEqual(bare.remembered, [])
})

test('H-1 尾部悬空 tool/call（aborted）：A→result→B→call(无 result)，final=null，B 进 commentary', () => {
  const events = [
    assistant('m-a', '我先跑一下构建。', { turn: 1, time: 10 }),
    toolCall('c-build', 'bash', { turn: 1, time: 20 }),
    toolResult('c-build', { turn: 1, time: 30 }),
    assistant('m-b', '构建好像卡住了，我看一下输出。', { turn: 1, time: 40 }),
    toolCall('c-readout', 'read_output', { turn: 1, time: 50 }),
    { type: 'turn/end', time: 60, data: { turn: 1, reason: { kind: 'aborted' } } },
  ]
  const r = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-2', text: '构建好像卡住了' }] })
  assert.equal(r.final, null)
  assert.equal(r.reason, 'before-tool-call')
  assert.deepEqual(r.commentary, [
    { text: '我先跑一下构建。', messageId: 'm-a', turn: 1 },
    { text: '构建好像卡住了，我看一下输出。', messageId: 'm-b', turn: 1 },
  ])
  assert.equal(r.replies, 2)
  assert.deepEqual(r.remembered, [{ sentenceId: 's-1-2', text: '构建好像卡住了', source: 'spoken' }])
  assert.equal(r.rememberedText, '构建好像卡住了')
  const bare = classifyTurnSpeech(events)
  assert.equal(bare.final, null)
  assert.deepEqual(bare.remembered, [])
})

test('H-1 正常收口：文本→call→result→文本 与 文本→result→文本→call→result→文本', () => {
  const simple = [
    assistant('m-a', '我先查一下配置。', { turn: 1, time: 10 }),
    toolCall('c-cfg', 'read_file', { turn: 1, time: 20 }),
    toolResult('c-cfg', { turn: 1, time: 30 }),
    assistant('m-b', '配置没问题，我改完了。', { turn: 1, time: 40 }),
  ]
  const r1 = classifyTurnSpeech(simple)
  assert.deepEqual(r1.final, { text: '配置没问题，我改完了。', messageId: 'm-b', turn: 1 })
  assert.deepEqual(r1.commentary, [{ text: '我先查一下配置。', messageId: 'm-a', turn: 1 }])
  assert.equal(r1.reason, 'final')

  const multi = [
    assistant('m-1', '第一段旁白。', { turn: 1, time: 10 }),
    toolResult('c-0', { turn: 1, time: 20 }),
    assistant('m-2', '第二段旁白。', { turn: 1, time: 30 }),
    toolCall('c-1', 'bash', { turn: 1, time: 40 }),
    toolResult('c-1', { turn: 1, time: 50 }),
    assistant('m-3', '最后收尾。', { turn: 1, time: 60 }),
  ]
  const r2 = classifyTurnSpeech(multi)
  assert.deepEqual(r2.final, { text: '最后收尾。', messageId: 'm-3', turn: 1 })
  assert.deepEqual(r2.commentary, [
    { text: '第一段旁白。', messageId: 'm-1', turn: 1 },
    { text: '第二段旁白。', messageId: 'm-2', turn: 1 },
  ])
  assert.equal(r2.reason, 'final')
})

test('H-1 同毫秒悬空调用：seq 定序后仍判 final=null（确定性）', () => {
  const events = [
    { ...toolCall('c-tail', 'read', { turn: 1, time: 1000 }), seq: 14 },
    { ...assistant('m-b', '后文本', { turn: 1, time: 1000 }), seq: 13 },
    { ...toolResult('c-1', { turn: 1, time: 1000 }), seq: 12 },
    { ...assistant('m-a', '前文本', { turn: 1, time: 1000 }), seq: 11 },
  ]
  const r1 = classifyTurnSpeech(events)
  const r2 = classifyTurnSpeech(events.slice().reverse())
  assert.deepEqual(r1, r2)
  assert.equal(r1.final, null)
  assert.equal(r1.reason, 'before-tool-call')
  assert.deepEqual(r1.commentary.map((x) => x.text), ['前文本', '后文本'])
})

test('M-1 部分已播且 sentenceId===final.messageId：截断片段与完整 final 都保留', () => {
  const events = [assistant('msg-rain', '她说明天会下雨，记得带伞。', { turn: 1, time: 10 })]
  const r = classifyTurnSpeech(events, {
    spoken: [{ sentenceId: 'msg-rain', text: '她说明天会下雨，记得带伞。', offsetChars: 4 }],
  })
  assert.equal(r.final.text, '她说明天会下雨，记得带伞。')
  assert.deepEqual(r.remembered, [
    { sentenceId: 'msg-rain', text: '她说明天', source: 'spoken' },
    { text: '她说明天会下雨，记得带伞。', source: 'final' },
  ])
  assert.equal(r.rememberedText, '她说明天\n她说明天会下雨，记得带伞。')
})

test('M-1 同 id 整句已播但文本不同：final 仍保留；整句同文本才只留一条', () => {
  const events = [assistant('msg-rain', '她说明天会下雨，记得带伞。', { turn: 1, time: 10 })]
  const diff = classifyTurnSpeech(events, { spoken: [{ sentenceId: 'msg-rain', text: '另一段已播。' }] })
  assert.deepEqual(diff.remembered, [
    { sentenceId: 'msg-rain', text: '另一段已播。', source: 'spoken' },
    { text: '她说明天会下雨，记得带伞。', source: 'final' },
  ])
  const subset = classifyTurnSpeech(events, { spoken: [{ sentenceId: 'msg-rain', text: '她说明天' }] })
  assert.deepEqual(subset.remembered, [
    { sentenceId: 'msg-rain', text: '她说明天', source: 'spoken' },
    { text: '她说明天会下雨，记得带伞。', source: 'final' },
  ])
  const same = classifyTurnSpeech(events, { spoken: [{ sentenceId: 'msg-rain', text: '她说明天会下雨，记得带伞。' }] })
  assert.deepEqual(same.remembered, [
    { sentenceId: 'msg-rain', text: '她说明天会下雨，记得带伞。', source: 'spoken' },
  ])
  assert.equal(same.rememberedText, '她说明天会下雨，记得带伞。')
  const fullCover = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '前缀。她说明天会下雨，记得带伞。' }] })
  assert.deepEqual(fullCover.remembered, [
    { sentenceId: 's-1-1', text: '前缀。她说明天会下雨，记得带伞。', source: 'spoken' },
  ])
})

test('L-2 offsetChars 落在 emoji 代理对中间：回退到高代理之前，不拆对', () => {
  const events = [assistant('m-emoji', '好😀世界', { turn: 1, time: 10 })]
  const mid = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '好😀世界', offsetChars: 2 }] })
  assert.deepEqual(mid.remembered, [
    { sentenceId: 's-1-1', text: '好', source: 'spoken' },
    { text: '好😀世界', source: 'final' },
  ])
  assert.equal(mid.rememberedText, '好\n好😀世界')
  assert.equal(mid.remembered[0].text.isWellFormed(), true)
  const beforeEmoji = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '好😀世界', offsetChars: 1 }] })
  assert.deepEqual(beforeEmoji.remembered[0], { sentenceId: 's-1-1', text: '好', source: 'spoken' })
  const wholeEmoji = classifyTurnSpeech(events, { spoken: [{ sentenceId: 's-1-1', text: '好😀世界', offsetChars: 3 }] })
  assert.deepEqual(wholeEmoji.remembered, [{ sentenceId: 's-1-1', text: '好😀', source: 'spoken' }, { text: '好😀世界', source: 'final' }])
  assert.equal(wholeEmoji.remembered[0].text.isWellFormed(), true)
  const full = classifyTurnSpeech(events, { spoken: [{ sentenceId: 'm-emoji', text: '好😀世界' }] })
  assert.deepEqual(full.remembered, [{ sentenceId: 'm-emoji', text: '好😀世界', source: 'spoken' }])
})

test('L-1 非字符串 text 块与 index.js messageTextOf 对齐；message.text 仍为兼容兜底', () => {
  const events = [
    { type: 'assistant/message', time: 10, data: { turn: 1, message: { id: 'm-1', content: [{ type: 'text', text: 123 }, { type: 'text', text: 'B' }] } } },
    { type: 'assistant/message', time: 20, data: { turn: 1, message: { id: 'm-2', content: [{ type: 'text', text: '正文' }], text: '不应覆盖正文' } } },
    { type: 'assistant/message', time: 30, data: { turn: 1, message: { id: 'm-3', content: '字符串正文' } } },
  ]
  const r = classifyTurnSpeech(events)
  assert.deepEqual(r.final, { text: '字符串正文', messageId: 'm-3', turn: 1 })
  assert.deepEqual(r.commentary, [
    { text: '123\nB', messageId: 'm-1', turn: 1 },
    { text: '正文', messageId: 'm-2', turn: 1 },
  ])
})
