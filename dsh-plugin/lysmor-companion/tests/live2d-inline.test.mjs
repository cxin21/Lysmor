/** live2d-inline.js：内联动作标记纯流式解析/剥离（§7.5, T13）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  INLINE_COMMANDS, INLINE_PARAMS, INLINE_PRESETS, INLINE_PARAM_RANGES,
  MAX_MARKER_BYTES, MAX_MARKER_INNER_BYTES, INLINE_MARKER_OVERHEAD_BYTES,
  parseInlineMarker, createInlineParser, stripInlineMarkers, utf8ByteLength,
} from '../src/live2d-inline.js'

function marker(inner) {
  return '⟦m:' + inner + '⟧'
}

/** Feed chunks, collect every observable result (return values + callbacks). */
function run(chunks, options = {}) {
  const callbackActions = []
  const callbackRejected = []
  const parser = createInlineParser({
    ...options,
    onAction: (a) => callbackActions.push(a),
    onRejected: (m) => callbackRejected.push(m),
  })
  let text = ''
  const actions = []
  const rejected = []
  const outputs = []
  for (const chunk of chunks) {
    const res = parser.feed(chunk)
    outputs.push(res)
    text += res.text
    actions.push(...res.actions)
    rejected.push(...res.rejected)
  }
  const flushed = parser.flush()
  text += flushed.text
  if (Array.isArray(flushed.rejected)) rejected.push(...flushed.rejected)
  return { text, actions, rejected, outputs, flushed, parser, callbackActions, callbackRejected }
}

test('常量导出：白名单命令/参数/范围与字节上限', () => {
  assert.deepEqual([...INLINE_COMMANDS], ['think', 'nod', 'shake', 'tilt', 'lookLeft', 'lookRight', 'smile', 'wave', 'heart', 'camera', 'stage', 'stop'])
  assert.deepEqual([...INLINE_PARAMS], ['amp', 'preset', 'zoom', 'x', 'y', 'scale', 'durationMs'])
  assert.deepEqual([...INLINE_PRESETS], ['face', 'bust', 'half', 'full'])
  assert.equal(MAX_MARKER_BYTES, 256)
  assert.equal(INLINE_MARKER_OVERHEAD_BYTES, 8)
  assert.equal(MAX_MARKER_INNER_BYTES, 248)
  assert.deepEqual({ ...INLINE_PARAM_RANGES }, { amp: [0, 1], zoom: [0.6, 2.2], x: [-1, 1], y: [-1, 1], scale: [0.6, 1.6], durationMs: [0, 8000] })
})

test('utf8ByteLength：ASCII/中文/表情符号/标记定界符', () => {
  assert.equal(utf8ByteLength(''), 0)
  assert.equal(utf8ByteLength('abc'), 3)
  assert.equal(utf8ByteLength('你好'), 6)
  assert.equal(utf8ByteLength('😀'), 4)
  assert.equal(utf8ByteLength('⟦m:⟧'), 8)
  assert.equal(utf8ByteLength('⟦m: nod amp=0.7⟧'), 8 + 12) // ' nod amp=0.7' = 12 ASCII bytes
  assert.equal(utf8ByteLength(null), 0)
  assert.equal(utf8ByteLength(123), 3)
})

test('每个白名单命令都合法；流式解析产出 action 并回调', () => {
  for (const cmd of INLINE_COMMANDS) {
    const direct = parseInlineMarker(cmd)
    assert.equal(direct.ok, true, cmd)
    assert.equal(direct.command, cmd)
    assert.deepEqual(direct.params, {})

    const r = run([marker(' ' + cmd + ' ')])
    assert.equal(r.text, '', cmd)
    assert.deepEqual(r.actions, [{ command: cmd, params: {} }], cmd)
    assert.deepEqual(r.callbackActions, r.actions)
    assert.deepEqual(r.rejected, [])
    assert.deepEqual(r.callbackRejected, [])
  }
})

test('parseInlineMarker 容忍 m: 前缀与完整标记；空白归一', () => {
  assert.deepEqual(parseInlineMarker('  nod   amp=0.7  '), { ok: true, command: 'nod', params: { amp: 0.7 } })
  assert.deepEqual(parseInlineMarker('m: nod amp=0.7'), { ok: true, command: 'nod', params: { amp: 0.7 } })
  assert.deepEqual(parseInlineMarker('⟦m: camera preset=face zoom=1.2 durationMs=600⟧'), { ok: true, command: 'camera', params: { preset: 'face', zoom: 1.2, durationMs: 600 } })
  assert.deepEqual(parseInlineMarker('camera preset=FACE'), { ok: true, command: 'camera', params: { preset: 'face' } })
  assert.deepEqual(parseInlineMarker('nod amp=.7'), { ok: true, command: 'nod', params: { amp: 0.7 } })
  assert.deepEqual(parseInlineMarker('nod amp=-0'), { ok: true, command: 'nod', params: { amp: 0 } })
})

test('每个参数边界：合法值（含上下界）通过，越界 OUT_OF_RANGE', () => {
  const valid = [
    ['amp', '0', 0], ['amp', '0.7', 0.7], ['amp', '1', 1],
    ['zoom', '0.6', 0.6], ['zoom', '1.2', 1.2], ['zoom', '2.2', 2.2],
    ['x', '-1', -1], ['x', '0', 0], ['x', '1', 1],
    ['y', '-1', -1], ['y', '0.3', 0.3], ['y', '1', 1],
    ['scale', '0.6', 0.6], ['scale', '1.1', 1.1], ['scale', '1.6', 1.6],
    ['durationMs', '0', 0], ['durationMs', '600', 600], ['durationMs', '8000', 8000],
  ]
  for (const [k, raw, expected] of valid) {
    const res = parseInlineMarker(`camera ${k}=${raw}`)
    assert.equal(res.ok, true, `${k}=${raw}`)
    assert.equal(res.params[k], expected, `${k}=${raw}`)
  }
  for (const preset of INLINE_PRESETS) {
    assert.deepEqual(parseInlineMarker(`camera preset=${preset}`), { ok: true, command: 'camera', params: { preset } })
  }
  const outOfRange = [
    ['amp', '-0.01'], ['amp', '1.01'], ['amp', '2'],
    ['zoom', '0.59'], ['zoom', '2.21'],
    ['x', '-1.01'], ['x', '1.01'], ['y', '-1.01'], ['y', '1.01'],
    ['scale', '0.59'], ['scale', '1.61'],
    ['durationMs', '-1'], ['durationMs', '8001'],
  ]
  for (const [k, raw] of outOfRange) {
    const res = parseInlineMarker(`camera ${k}=${raw}`)
    assert.equal(res.ok, false, `${k}=${raw}`)
    assert.equal(res.code, 'OUT_OF_RANGE', `${k}=${raw}`)
    assert.equal(typeof res.reason, 'string')
  }
})

test('非法值/非法命令/未知参数/重复参数/畸形 token/空标记均拒绝', () => {
  const cases = [
    ['dance', 'UNKNOWN_COMMAND'],
    ['NOD', 'UNKNOWN_COMMAND'],
    ['m:', 'EMPTY'],
    ['   ', 'EMPTY'],
    ['', 'EMPTY'],
    ['nod speed=1', 'UNKNOWN_PARAM'],
    ['nod amp=0.5 amp=0.6', 'DUPLICATE_PARAM'],
    ['nod preset=face preset=bust', 'DUPLICATE_PARAM'],
    ['nod amp', 'MALFORMED'],
    ['nod =1', 'MALFORMED'],
    ['nod amp=', 'MALFORMED'],
    ['nod amp=0.5=x', 'MALFORMED'],
    ['nod amp=abc', 'INVALID_VALUE'],
    ['nod amp=NaN', 'INVALID_VALUE'],
    ['nod amp=Infinity', 'INVALID_VALUE'],
    ['nod zoom=0x10', 'INVALID_VALUE'],
    ['nod scale=1e999', 'INVALID_VALUE'],
    ['camera preset=side', 'INVALID_VALUE'],
    ['camera preset=face-extra', 'INVALID_VALUE'],
  ]
  for (const [inner, code] of cases) {
    const res = parseInlineMarker(inner)
    assert.equal(res.ok, false, inner)
    assert.equal(res.code, code, inner)
    assert.equal(typeof res.reason, 'string')
  }
  assert.equal(parseInlineMarker(null).ok, false)
  assert.equal(parseInlineMarker(123).code, 'MALFORMED')
})

test('解析失败 reason 不回显原始输入正文', () => {
  const samples = [
    'SECRET_COMMAND_ABC payload=TOPSECRET_VALUE_XYZ',
    'nod TOPSECRET_PARAM_XYZ=1',
    'nod amp=TOPSECRET_VALUE_XYZ',
    'camera preset=TOPSECRET_PRESET_XYZ',
  ]
  for (const inner of samples) {
    const res = parseInlineMarker(inner)
    assert.equal(res.ok, false)
    const serialized = JSON.stringify(res)
    assert.ok(!serialized.includes('SECRET'), inner)
    assert.ok(!serialized.includes('TOPSECRET'), inner)
  }
})

test('流式：示例标记在每一个字符边界切开都能正确解析，文本不漏标记', () => {
  const sample = '你好⟦m: camera preset=face zoom=1.2 durationMs=600⟧世界'
  for (let cut = 0; cut <= sample.length; cut++) {
    const r = run([sample.slice(0, cut), sample.slice(cut)])
    assert.equal(r.text, '你好世界', `cut=${cut}`)
    assert.equal(r.text.includes('⟦') || r.text.includes('⟧') || r.text.includes('m:'), false, `cut=${cut}`)
    assert.deepEqual(r.actions, [{ command: 'camera', params: { preset: 'face', zoom: 1.2, durationMs: 600 } }], `cut=${cut}`)
    assert.deepEqual(r.rejected, [], `cut=${cut}`)
    assert.deepEqual(r.callbackActions, r.actions)
  }
})

test('流式：逐字符输入多个标记、文本、转义混合，actions 有序', () => {
  const input = '前⟦m: nod amp=0.7⟧中⟦⟦m: wave⟧后⟦m: stop⟧尾⟦m: bogus⟧末'
  const chunks = Array.from(input)
  const r = run(chunks)
  assert.equal(r.text, '前中⟦m: wave⟧后尾末')
  assert.deepEqual(r.actions, [{ command: 'nod', params: { amp: 0.7 } }, { command: 'stop', params: {} }])
  assert.deepEqual(r.callbackActions, r.actions)
  assert.equal(r.rejected.length, 1)
  assert.equal(r.rejected[0].code, 'UNKNOWN_COMMAND')
  assert.deepEqual(r.callbackRejected, r.rejected)
  assert.equal(r.parser.pending(), '')
})

test('一个 chunk 内多个标记 + 前后文本：一次返回全部 text/actions，顺序保持', () => {
  const input = 'A⟦m: nod amp=0.7⟧B⟦m: stop⟧C⟦m: stage x=0.3 y=-0.1 scale=1.1 durationMs=600⟧D⟦m: think⟧E'
  const r = run([input])
  assert.equal(r.text, 'ABCDE')
  assert.equal(r.outputs.length, 1)
  assert.deepEqual(r.actions, [
    { command: 'nod', params: { amp: 0.7 } },
    { command: 'stop', params: {} },
    { command: 'stage', params: { x: 0.3, y: -0.1, scale: 1.1, durationMs: 600 } },
    { command: 'think', params: {} },
  ])
  assert.deepEqual(r.rejected, [])
  assert.deepEqual(r.callbackActions, r.actions)
  assert.equal(r.flushed.text, '')
})

test('转义 ⟦⟦m: 在每个字符边界切分都输出字面量，不产生 action', () => {
  const input = 'A⟦⟦m: nod amp=0.7⟧B'
  const expected = 'A⟦m: nod amp=0.7⟧B'
  for (let cut = 0; cut <= input.length; cut++) {
    const r = run([input.slice(0, cut), input.slice(cut)])
    assert.equal(r.text, expected, `cut=${cut}`)
    assert.deepEqual(r.actions, [], `cut=${cut}`)
    assert.deepEqual(r.rejected, [], `cut=${cut}`)
  }
  // 只含转义前缀、非转义跟随、以及转义后真正标记
  assert.equal(run(['⟦⟦m:']).text, '⟦m:')
  assert.equal(run(['⟦⟦x']).text, '⟦⟦x')
  assert.equal(run(['⟦x⟧']).text, '⟦x⟧')
  const mixed = run(['⟦⟦m: wave⟧ then ⟦m: heart amp=0.9⟧'])
  assert.equal(mixed.text, '⟦m: wave⟧ then ')
  assert.deepEqual(mixed.actions, [{ command: 'heart', params: { amp: 0.9 } }])
  assert.deepEqual(mixed.rejected, [])
})

test('不足前缀在 chunk 末尾缓冲，flush 输出字面安全文本', () => {
  const p = createInlineParser()
  let r = p.feed('abc⟦')
  assert.equal(r.text, 'abc')
  assert.equal(p.pending(), '⟦')
  r = p.feed('m')
  assert.equal(r.text, '')
  assert.equal(p.pending(), '⟦m')
  const f = p.flush()
  assert.equal(f.text, '⟦m')
  assert.equal(p.pending(), '')
  assert.deepEqual(r.actions, [])
  assert.deepEqual(r.rejected, [])

  const p2 = createInlineParser()
  assert.equal(p2.feed('abc⟦mx').text, 'abc⟦mx')
  assert.equal(p2.pending(), '')
  assert.equal(p2.flush().text, '')
})

test('未闭合标记：flush 丢弃并报 UNCLOSED；超时后报 TIMEOUT 且不重复', () => {
  let t = 1000
  const callback = []
  const r = run([], {})
  assert.equal(r.text, '')
  // 独立实例验证时间控制
  const parser = createInlineParser({ now: () => t, timeoutMs: 250, onRejected: (m) => callback.push(m) })
  let res = parser.feed('hello ⟦m: nod')
  assert.equal(res.text, 'hello ')
  assert.deepEqual(res.rejected, [])
  assert.equal(parser.pending(), '⟦m: nod')
  t = 1249
  res = parser.feed('')
  assert.deepEqual(res.rejected, [])
  t = 1250
  res = parser.feed('')
  assert.equal(res.text, '')
  assert.equal(res.rejected.length, 1)
  assert.equal(res.rejected[0].code, 'TIMEOUT')
  assert.equal(parser.pending(), '')
  res = parser.feed(' world')
  assert.equal(res.text, ' world')
  const f = parser.flush()
  assert.equal(f.text, '')
  assert.deepEqual(f.rejected, [])
  assert.equal(callback.length, 1)
  assert.deepEqual(callback[0], { code: 'TIMEOUT', length: 12 }) // 8-byte frame + ' nod' (4 bytes)

  // flush 时仍未超时（UNCLOSED）与已超时（TIMEOUT）
  let t2 = 500
  const p2 = createInlineParser({ now: () => t2, timeoutMs: 250 })
  assert.equal(p2.feed('A⟦m: wave').text, 'A')
  let f2 = p2.flush()
  assert.equal(f2.text, '')
  assert.equal(f2.rejected[0].code, 'UNCLOSED')
  assert.equal(p2.pending(), '')

  let t3 = 500
  const p3 = createInlineParser({ now: () => t3, timeoutMs: 250 })
  p3.feed('A⟦m: wave')
  t3 += 250
  f2 = p3.flush()
  assert.equal(f2.text, '')
  assert.equal(f2.rejected[0].code, 'TIMEOUT')
})

test('超时后紧跟的关闭定界符不泄漏到可见文本；后续 feed 正常', () => {
  let t = 100
  const seen = []
  const p = createInlineParser({ now: () => t, timeoutMs: 250, onRejected: (m) => seen.push(m) })
  let r = p.feed('A⟦m: nod')
  assert.equal(r.text, 'A')
  t += 250
  r = p.feed('⟧B')
  assert.equal(r.text, 'B')
  assert.equal(r.text.includes('⟧'), false)
  assert.deepEqual(r.actions, [])
  assert.equal(r.rejected.length, 1)
  assert.equal(r.rejected[0].code, 'TIMEOUT')
  assert.equal(seen.length, 1)
  r = p.feed('⟦m: smile⟧C')
  assert.equal(r.text, 'C')
  assert.deepEqual(r.actions, [{ command: 'smile', params: {} }])
  assert.equal(p.flush().text, '')
})

test('超长标记 >256 字节：丢弃并报 TOO_LONG（不泄出标记/正文），后续文本恢复', () => {
  const secret = 'SECRET_OVERLONG_BODY_' + 'x'.repeat(300)
  const r = run(['before⟦m: ' + secret, 'STILL_DROPPING⟧after⟦m: stop⟧end'])
  assert.equal(r.text, 'beforeafterend')
  assert.equal(r.text.includes('SECRET'), false)
  assert.equal(r.text.includes('⟧'), false)
  assert.deepEqual(r.actions, [{ command: 'stop', params: {} }])
  assert.equal(r.rejected.length, 1)
  assert.equal(r.rejected[0].code, 'TOO_LONG')
  assert.ok(r.rejected[0].length > MAX_MARKER_BYTES)
  assert.deepEqual(r.callbackRejected, r.rejected)
  assert.deepEqual(Object.keys(r.rejected[0]).sort(), ['code', 'length'])
  assert.equal(JSON.stringify(r.rejected).includes('SECRET'), false)
  assert.equal(JSON.stringify(r.callbackRejected).includes('x'.repeat(50)), false)
  assert.equal(r.parser.pending(), '')

  // 完整超长标记在同一个 chunk 内
  const one = run(['X' + marker(' nod amp=0.5 ' + 'a'.repeat(300)) + 'Y'])
  assert.equal(one.text, 'XY')
  assert.deepEqual(one.actions, [])
  assert.equal(one.rejected.length, 1)
  assert.equal(one.rejected[0].code, 'TOO_LONG')
  // 超长且始终没有闭合：flush 静默清理，不重复拒绝
  const p = createInlineParser()
  const r2 = p.feed('A⟦m: ' + 'z'.repeat(400))
  assert.equal(r2.text, 'A')
  assert.equal(r2.rejected.length, 1)
  assert.equal(r2.rejected[0].code, 'TOO_LONG')
  const f = p.flush()
  assert.equal(f.text, '')
  assert.deepEqual(f.rejected, [])
  assert.equal(p.pending(), '')
  assert.equal(p.feed('B').text, 'B')
})

test('256 字节恰好为上限（含定界符）：接受；多 1 字节拒绝', () => {
  const prefix = ' camera durationMs='
  const innerOk = prefix + '0'.repeat(MAX_MARKER_INNER_BYTES - prefix.length)
  assert.equal(utf8ByteLength(innerOk), MAX_MARKER_INNER_BYTES)
  const okRes = run([marker(innerOk)])
  assert.equal(okRes.text, '')
  assert.deepEqual(okRes.rejected, [])
  assert.equal(okRes.actions.length, 1)
  assert.equal(okRes.actions[0].command, 'camera')
  assert.equal(okRes.actions[0].params.durationMs, 0)

  const innerBad = prefix + '0'.repeat(MAX_MARKER_INNER_BYTES - prefix.length + 1)
  const badRes = run([marker(innerBad)])
  assert.equal(badRes.text, '')
  assert.deepEqual(badRes.actions, [])
  assert.equal(badRes.rejected.length, 1)
  assert.equal(badRes.rejected[0].code, 'TOO_LONG')
  assert.equal(badRes.rejected[0].length, MAX_MARKER_BYTES + 1)
})

test('非法标记静默丢弃并记元数据（无原文），不刷可见文本', () => {
  const r = run(['A⟦m: TOP_SECRET_CMD body=SECRET_BODY⟧B⟦m: nod unknowable=42⟧C⟦m:⟧D'])
  assert.equal(r.text, 'ABCD')
  assert.deepEqual(r.actions, [])
  assert.deepEqual(r.rejected.map((m) => m.code), ['UNKNOWN_COMMAND', 'UNKNOWN_PARAM', 'EMPTY'])
  for (const meta of r.rejected) {
    assert.deepEqual(Object.keys(meta).sort(), ['code', 'length'])
    assert.equal(typeof meta.length, 'number')
  }
  assert.equal(JSON.stringify(r.rejected).includes('SECRET'), false)
  assert.equal(JSON.stringify(r.rejected).includes('unknowable'), false)
  assert.deepEqual(r.callbackRejected, r.rejected)
})

test('flush 后解析器可复用；actions 回调与返回数组内容一致', () => {
  const p = createInlineParser()
  let r = p.feed('A⟦m: nod amp=0.7')
  assert.equal(r.text, 'A')
  assert.deepEqual(r.actions, [])
  assert.equal(p.flush().rejected[0].code, 'UNCLOSED')
  assert.equal(p.pending(), '')
  r = p.feed('B⟦m: stop⟧C')
  assert.equal(r.text, 'BC')
  assert.deepEqual(r.actions, [{ command: 'stop', params: {} }])
  assert.equal(p.flush().text, '')
})

test('stripInlineMarkers 便捷剥离：合法/非法标记移除，转义保留，未闭合安全丢弃', () => {
  assert.equal(stripInlineMarkers('hi ⟦m: nod amp=0.7⟧there ⟦m: bad⟧! ⟦⟦m: stop⟧'), 'hi there ! ⟦m: stop⟧')
  assert.equal(stripInlineMarkers('你好⟦m: camera preset=face zoom=1.2 durationMs=600⟧世界'), '你好世界')
  assert.equal(stripInlineMarkers('a⟦m: nod'), 'a')
  assert.equal(stripInlineMarkers('a⟦'), 'a⟦')
  assert.equal(stripInlineMarkers(''), '')
  assert.equal(stripInlineMarkers(null), '')
  assert.equal(stripInlineMarkers(123), '123')
  assert.equal(stripInlineMarkers('⟦⟦m: nod amp=0.7⟧'), '⟦m: nod amp=0.7⟧')
  assert.equal(stripInlineMarkers('x⟦m: nod amp=9⟧y'), 'xy')
})

test('feed 非字符串抛 TypeError；空字符串 feed 不改变缓冲', () => {
  const p = createInlineParser()
  assert.throws(() => p.feed(null), TypeError)
  assert.throws(() => p.feed(42), TypeError)
  assert.deepEqual(p.feed(''), { text: '', actions: [], rejected: [] })
  assert.equal(p.pending(), '')
  assert.deepEqual(p.flush(), { text: '', rejected: [] })
})
