/** M2-2 切句与思考剥离纯函数回归（设计 §5.2 第 4/6 条、§3.9、§3.3）。
 *
 * 覆盖：首句/后续句阈值与几何目标、fallbackPunctAt 降级与 maxFirst 硬切、
 * 后续句 rest->maxRest=48 硬上限与超过 rest 的逗号降级、ASCII '.' 规则、
 * 连续终止符/右引号右括号归前句、换行、overhang/final flush 语义、
 * B-1 最终 pieces 首尾相接逐字符覆盖原文（句间空白归后一句）、
 * B-2 终止符/关闭符长连跑在首句 60/后续 48 硬上限处截断并 degraded、
 * M-1 sanitizeForSpeech（fenced 代码块丢弃/未闭合流式扣住/行内代码与 Markdown 清理）与 splitForSpeech 组合、
 * L-1 偏移基准、L-2 final 尾段 degraded 口径、L-3 代理对安全硬切、L-4 前导空白 <think>、
 * 逐字符累计喂入的前缀稳定性（不重切）、纯函数/不改入参/空与非字符串/超长无标点不抛、
 * N-1 非 final 末片不被 final 尾空白回裁改写、N-2 前导空白不计预算且不产纯空白片、
 * N-3 自然恰好到硬上限不标 degraded、N-6 splitForSpeech 的 thinking 字段。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const { DEFAULTS, splitSpeech, stripInlineThink, splitForSpeech, sanitizeForSpeech } = await load('speech/splitter.js')

const EMPTY = { pieces: [], overhang: '', complete: true, degraded: false }
const EMPTY_SPEECH = { ...EMPTY, thinking: false }
const contentLen = (t) => t.replace(/^\s+/, '').length

test('DEFAULTS 冻结且为设计默认值，四个入口均导出', () => {
  assert.deepEqual(DEFAULTS, { minFirst: 8, maxFirst: 60, rest: 32, fallbackPunctAt: 20 })
  assert.ok(Object.isFrozen(DEFAULTS))
  assert.equal(typeof splitSpeech, 'function')
  assert.equal(typeof stripInlineThink, 'function')
  assert.equal(typeof splitForSpeech, 'function')
  assert.equal(typeof sanitizeForSpeech, 'function')
})

test('空/非字符串/全空白返回空结果且不抛', () => {
  for (const input of ['', '   ', '\n\t  \r\n', null, undefined, 0, 42, true, {}, [], () => {}]) {
    assert.deepEqual(splitSpeech(input), EMPTY, 'input=' + String(input))
    assert.deepEqual(splitSpeech(input, { final: true }), EMPTY)
  }
  assert.deepEqual(splitForSpeech(null), EMPTY_SPEECH)
})

test('中文多句标准切分：首句 8、第二句 16、第三句 32；final 冲尾并给出准确 offsets', () => {
  const first = '今天天气真好呀。' // 8
  const second = '我们准备一起出发去公园玩耍好呀！' // 16
  const third = '三'.repeat(31) + '。' // 32
  const text = first + second + third

  const r = splitSpeech(text, { final: true })
  assert.deepEqual(r.pieces, [
    { text: first, start: 0, end: 8 },
    { text: second, start: 8, end: 24 },
    { text: third, start: 24, end: 56 },
  ])
  for (const p of r.pieces) assert.equal(p.text, text.slice(p.start, p.end))
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)
  assert.equal(r.degraded, false)

  // 不带 final 时，贴在缓冲区末尾的第三句终止符连跑待定，留进 overhang；前两句照样稳定吐出。
  const streaming = splitSpeech(text)
  assert.deepEqual(streaming.pieces, r.pieces.slice(0, 2))
  assert.equal(streaming.overhang, third)
  assert.equal(streaming.complete, false)
  assert.equal(streaming.degraded, false)
})

test('首句过短「好。」不切，累计够 minFirst 遇终止符才切；final=true 把 overhang 作为最后一句冲出', () => {
  let r = splitSpeech('好。')
  assert.deepEqual(r.pieces, [])
  assert.equal(r.overhang, '好。')
  assert.equal(r.complete, false)
  assert.equal(r.degraded, false)

  // 追加第二句：首句的 。 不够 8 字被跳过，整段合并成首句，到 >=8 的 。 才切。
  r = splitSpeech('好。今天天气真不错呀。')
  assert.deepEqual(r.pieces, [])
  assert.equal(r.overhang, '好。今天天气真不错呀。')
  assert.equal(r.complete, false)

  r = splitSpeech('好。今天天气真不错呀。', { final: true })
  assert.deepEqual(r.pieces, [{ text: '好。今天天气真不错呀。', start: 0, end: 11 }])
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)
  assert.equal(r.degraded, false)

  // 后面还有正文时，非 final 就能在累计 >=8 的终止符处切出首句。
  r = splitSpeech('好。今天天气真不错呀。还有下一句呢')
  assert.deepEqual(r.pieces, [{ text: '好。今天天气真不错呀。', start: 0, end: 11 }])
  assert.equal(r.overhang, '还有下一句呢')
  assert.equal(r.complete, false)

  // final=true 对过短文本直接冲尾：不要求 minFirst，不标降级。
  r = splitSpeech('好。', { final: true })
  assert.deepEqual(r.pieces, [{ text: '好。', start: 0, end: 2 }])
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)
  assert.equal(r.degraded, false)
})

test('final=true 冲尾：无标点尾巴/空白的 overhang；不 trim 正文内部换行；不标 degraded', () => {
  let r = splitSpeech('没有标点的短尾巴', { final: true })
  assert.deepEqual(r.pieces, [{ text: '没有标点的短尾巴', start: 0, end: 8 }])
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)
  assert.equal(r.degraded, false)

  r = splitSpeech('  嗯嗯  ', { final: true })
  assert.deepEqual(r.pieces, [{ text: '嗯嗯', start: 2, end: 4 }])
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)

  // 只有空白尾巴：overhang 去掉首尾纯空白后为空，complete=true。
  r = splitSpeech('第一句话已经足够长了。   ')
  assert.equal(r.pieces.length, 1)
  assert.equal(r.overhang, '')
  assert.equal(r.complete, true)

  // 未成句尾巴里的内部换行保留。
  r = splitSpeech('第一行文字足够长了\n第二行文字\n第三行还没')
  assert.deepEqual(r.pieces, [{ text: '第一行文字足够长了\n', start: 0, end: 10 }])
  assert.equal(r.overhang, '第二行文字\n第三行还没')
  assert.equal(r.complete, false)

  const rf = splitSpeech('第一行文字足够长了\n第二行文字\n第三行还没', { final: true })
  assert.equal(rf.pieces.length, 2)
  assert.equal(rf.pieces[0].text, '第一行文字足够长了\n')
  assert.equal(rf.pieces[1].text, '第二行文字\n第三行还没')
  assert.equal(rf.overhang, '')
  assert.equal(rf.complete, true)
})

test('前缀稳定性：逐字符累计喂入与一次性喂入最终 pieces 完全一致，且每步只追加不重切', () => {
  const sample = '她惊讶地说：“真的吗？！”然后看了看 out.txt 和 3.5 版本，点点头。\n接着又补充了一句比较长的话，确认没有问题。'
  const full = splitSpeech(sample, { final: true })
  assert.ok(full.pieces.length >= 2, '样本应至少切出两句')
  assert.equal(full.complete, true)

  let prev = []
  for (let i = 0; i <= sample.length; i++) {
    const prefix = sample.slice(0, i)
    const r = splitSpeech(prefix)
    // 1) 每步相对上一步只增不改：旧 pieces 原样保留为前缀（流式不重切）。
    assert.deepEqual(r.pieces.slice(0, prev.length), prev, 'prefix length ' + i)
    // 2) 任意前缀已吐出的 pieces 就是最终结果 pieces 的前缀（确定性）。
    assert.deepEqual(r.pieces, full.pieces.slice(0, r.pieces.length), 'not prefix of final at ' + i)
    for (const p of r.pieces) assert.equal(p.text, prefix.slice(p.start, p.end))
    prev = r.pieces
  }
  // 3) 逐字符累计到末尾（非 final）再一次性 final，与整串一次性 final 完全一致。
  const streamedFinal = splitSpeech(sample, { final: true })
  assert.deepEqual(streamedFinal, full)
  assert.equal(splitSpeech(sample).pieces.length <= full.pieces.length, true)

  // 换一段带连续标点/引号/换行/降级的样本再走一遍循环。
  const tricky = '前面这些字足够长了，后面还有很多字没有句号呢。' + '！？'.repeat(2) + '好。”\n' + '第二段'.repeat(12)
  const finalTricky = splitSpeech(tricky, { final: true })
  let acc = ''
  prev = []
  for (const ch of tricky) {
    acc += ch
    const r = splitSpeech(acc)
    assert.deepEqual(r.pieces.slice(0, prev.length), prev)
    assert.deepEqual(r.pieces, finalTricky.pieces.slice(0, r.pieces.length))
    prev = r.pieces
  }
  assert.deepEqual(splitSpeech(tricky, { final: true }), finalTricky)
})

test('首句 fallbackPunctAt：到 20 字仍无句末标点，在已扫过的最后一个降级标点处切（degraded=true）', () => {
  const text = '前面这些字足够长了，后面还有很多字没有句号呢'
  const r = splitSpeech(text)
  assert.deepEqual(r.pieces, [{ text: '前面这些字足够长了，', start: 0, end: 10 }])
  assert.equal(r.overhang, '后面还有很多字没有句号呢')
  assert.equal(r.complete, false)
  assert.equal(r.degraded, true)

  const rf = splitSpeech(text, { final: true })
  assert.deepEqual(rf.pieces.map((p) => p.text), ['前面这些字足够长了，', '后面还有很多字没有句号呢'])
  assert.equal(rf.degraded, true)

  // 前 20 字里出现多个降级标点：取最后一个（不是第一个）。
  const multi = '一二三四，五六七八，九十十一十二十三继续写'
  assert.equal(multi.length, 21)
  assert.deepEqual(splitSpeech(multi).pieces, [{ text: '一二三四，五六七八，', start: 0, end: 10 }])
  assert.equal(splitSpeech(multi).degraded, true)
})

test('首句到 fallbackPunctAt 仍无任何降级标点：继续等待之后遇到的下一个降级标点再切', () => {
  const text = '前面这些字足够长了还没有标点后面才遇到逗号，然后继续写很多很多字'
  const commaAt = text.indexOf('，')
  assert.ok(commaAt > 20, '逗号应在 20 字之后')
  const r = splitSpeech(text)
  assert.equal(r.pieces.length, 1)
  assert.equal(r.pieces[0].text, text.slice(0, commaAt + 1))
  assert.equal(r.pieces[0].end, commaAt + 1)
  assert.equal(r.degraded, true)
  assert.equal(r.overhang, text.slice(commaAt + 1))
})

test('首句 maxFirst=60 仍切不了则硬切在 60（degraded=true），余量留 overhang', () => {
  const text = '啊'.repeat(70)
  const r = splitSpeech(text)
  assert.equal(r.pieces.length, 1)
  assert.equal(r.pieces[0].text, '啊'.repeat(60))
  assert.deepEqual([r.pieces[0].start, r.pieces[0].end], [0, 60])
  assert.equal(r.overhang, '啊'.repeat(10))
  assert.equal(r.complete, false)
  assert.equal(r.degraded, true)

  const rf = splitSpeech(text, { final: true })
  assert.equal(rf.pieces.length, 2)
  assert.equal(rf.pieces[0].text.length, 60)
  assert.equal(rf.pieces[1].text, '啊'.repeat(10))
  assert.equal(rf.overhang, '')
  assert.equal(rf.complete, true)
  assert.equal(rf.degraded, true)
})

test('options 可覆盖 minFirst/maxFirst/rest/fallbackPunctAt；非法值回落默认且不抛', () => {
  // maxFirst 覆盖为 12：12 字处硬切。
  const r = splitSpeech('字'.repeat(25), { maxFirst: 12 })
  assert.equal(r.pieces.length, 1)
  assert.equal(r.pieces[0].text, '字'.repeat(12))
  assert.equal(r.overhang, '字'.repeat(13))
  assert.equal(r.degraded, true)

  // minFirst 覆盖为 4：「四个字呀。」5 字（>=4 且遇终止符）即可成句。
  const short = '四个字呀。'
  assert.deepEqual(splitSpeech(short).pieces, [])
  assert.deepEqual(splitSpeech(short, { minFirst: 4, final: true }).pieces, [{ text: short, start: 0, end: 5 }])

  // fallbackPunctAt 覆盖为 6：minFirst=2 时到 6 字在最后一个逗号处降级。
  const fb = splitSpeech('一二三四，五六七八九十', { minFirst: 2, fallbackPunctAt: 6 })
  assert.deepEqual(fb.pieces, [{ text: '一二三四，', start: 0, end: 5 }])
  assert.equal(fb.degraded, true)

  // rest 覆盖为 8：第二句目标 min(8, 8*2)=8，第 3 句起同样 8；maxRest=round(8*1.5)=12。
  const restSmall = splitSpeech('首句正好八个字。' + '甲'.repeat(20), { rest: 8 })
  assert.equal(restSmall.pieces.length, 2)
  assert.equal(restSmall.pieces[1].text, '甲'.repeat(12))
  assert.equal(restSmall.overhang, '甲'.repeat(8))
  assert.equal(restSmall.degraded, true)

  // 非法数值回落 DEFAULTS：不抛。
  const bad = { minFirst: NaN, maxFirst: -5, rest: 0, fallbackPunctAt: 'abc', final: true }
  assert.deepEqual(splitSpeech('今天天气真好呀。', bad).pieces, [{ text: '今天天气真好呀。', start: 0, end: 8 }])
  assert.doesNotThrow(() => splitSpeech('abc', { minFirst: Symbol('x') }))
  assert.doesNotThrow(() => splitSpeech('abc', 'not-an-options-object'))
})

test('后续句几何目标：第 2 句目标 16、第 3 句起 32（封顶），终止符够早则并入同句', () => {
  const first = '首句正好八个字。' // 8
  // 第二句：内部 ！ 在第 14 字（<16）跳过，到第 20 字的 。 才切。
  const second = '二'.repeat(13) + '！' + '三'.repeat(5) + '。'
  // 第三句：内部 ！ 在第 21 字（<32）跳过，到第 37 字的 。 才切。
  const third = '四'.repeat(20) + '！' + '五'.repeat(15) + '。'
  // 第四句：仍然 32（不是 64），31 字 + 。 = 32 整好切。
  const fourth = '六'.repeat(31) + '。'
  const text = first + second + third + fourth
  const r = splitSpeech(text, { final: true })
  assert.equal(r.degraded, false)
  assert.deepEqual(r.pieces.map((p) => p.text), [first, second, third, fourth])
  assert.equal(r.pieces[1].text.length, 20)
  assert.ok(r.pieces[1].text.length >= 16 && r.pieces[1].text.length <= 48)
  assert.ok(r.pieces[1].text.startsWith('二'.repeat(13) + '！'))
  assert.equal(r.pieces[2].text.length, 37)
  assert.ok(r.pieces[2].text.length >= 32 && r.pieces[2].text.length <= 48)
  assert.ok(r.pieces[2].text.startsWith('四'.repeat(20) + '！'))
  assert.equal(r.pieces[3].text.length, 32)
  assert.deepEqual([r.pieces[0].start, r.pieces[3].end], [0, text.length])
})

test('后续句硬上限 rest*1.5=48：到 48 仍无标点硬切并标 degraded；余量留 overhang', () => {
  const first = '首句正好八个字。'
  const second = '乙'.repeat(15) + '。' // 16，正好切
  const third = '丙'.repeat(60) // 无标点：第 3 句目标 32、硬上限 48 → 硬切 48
  const text = first + second + third
  const r = splitSpeech(text)
  assert.equal(r.pieces.length, 3)
  assert.deepEqual(r.pieces.map((p) => p.text), [first, second, '丙'.repeat(48)])
  assert.equal(r.overhang, '丙'.repeat(12))
  assert.equal(r.complete, false)
  assert.equal(r.degraded, true)

  const rf = splitSpeech(text, { final: true })
  assert.deepEqual(rf.pieces.map((p) => p.text), [first, second, '丙'.repeat(48), '丙'.repeat(12)])
  assert.equal(rf.complete, true)
  assert.equal(rf.degraded, true)
})

test('后续句超过 rest 后遇降级标点才切：早于 rest 的逗号不回头触发，不把句子缩到 rest 以下', () => {
  const first = '首句正好八个字。'
  // 第 6 字有逗号（<32），后面到第 34 字才遇第二个逗号；必须切在第二个逗号之后，总长 34 >= rest。
  const second = '丁'.repeat(5) + '，' + '戊'.repeat(27) + '，'
  const restText = '己'.repeat(10) + '。'
  const r = splitSpeech(first + second + restText)
  assert.equal(r.pieces.length, 2)
  assert.equal(r.pieces[1].text, second)
  assert.equal(r.pieces[1].text.length, 34)
  assert.ok(r.pieces[1].text.length > 32 && r.pieces[1].text.length <= 48)
  assert.equal(r.degraded, true)
  assert.equal(r.overhang, restText)

  // 目标 16 的第 2 句：超过 rest 后遇逗号降级；若后面没有逗号则到 48 硬切。
  const secondLong = '庚'.repeat(33) + '，' + '辛'.repeat(10) + '。'
  const r2 = splitSpeech(first + secondLong)
  assert.equal(r2.pieces[1].text, '庚'.repeat(33) + '，')
  assert.equal(r2.pieces[1].text.length, 34)
  assert.equal(r2.degraded, true)
  assert.equal(r2.overhang, '辛'.repeat(10) + '。')

  // 极短第二句带逗号后一直无标点：不因早逗号提前切，硬切在 48。
  const earlyComma = '子'.repeat(3) + '，' + '丑'.repeat(60)
  const r3 = splitSpeech(first + earlyComma)
  assert.equal(r3.pieces[1].text, ('子'.repeat(3) + '，' + '丑'.repeat(60)).slice(0, 48))
  assert.equal(r3.pieces[1].text.length, 48)
  assert.equal(r3.degraded, true)
})

test('ASCII 句点：小数点/文件名不在点处切；点后空白/CJK/结束才算句末', () => {
  // 3.5 与 out.txt / src/a.js 里的点都被忽略，只在中文句号处成句。
  assert.deepEqual(splitSpeech('版本号是 3.5 没问题。', { final: true }).pieces.map((p) => p.text), ['版本号是 3.5 没问题。'])
  const files = '请打开 out.txt 和 src/a.js 这两个文件。'
  assert.deepEqual(splitSpeech(files, { final: true }).pieces.map((p) => p.text), [files])
  assert.equal(splitSpeech(files, { final: true }).degraded, false)
  assert.equal(splitSpeech(files, { final: true }).pieces[0].text.includes('out.txt 和 src/a.js'), true)

  // 点后空白：成句；B-1 起句间空白原样归后一句开头，pieces 首尾相接且 join 覆盖原文。
  const en = 'Hello world this is a test. Next sentence is here.'
  const rEn = splitSpeech(en, { final: true })
  assert.deepEqual(rEn.pieces.map((p) => p.text), ['Hello world this is a test.', ' Next sentence is here.'])
  assert.equal(rEn.degraded, false)
  assert.equal(rEn.pieces[1].text, en.slice(rEn.pieces[1].start, rEn.pieces[1].end))
  assert.equal(rEn.pieces[0].end, rEn.pieces[1].start)
  assert.equal(rEn.pieces.map((p) => p.text).join(''), en)

  // 点后 CJK：成句。
  const cjkAfterDot = '第一句话已经足够长.第二句也够长'
  const rCjk = splitSpeech(cjkAfterDot)
  assert.deepEqual(rCjk.pieces, [{ text: '第一句话已经足够长.', start: 0, end: 10 }])
  assert.equal(rCjk.overhang, '第二句也够长')
  assert.equal(rCjk.degraded, false)

  // 点后结束：非 final 时待定留 overhang；final=true 才算句末。
  const endDot = 'This sentence is long enough.'
  assert.deepEqual(splitSpeech(endDot).pieces, [])
  assert.equal(splitSpeech(endDot).overhang, endDot)
  assert.deepEqual(splitSpeech(endDot, { final: true }).pieces, [{ text: endDot, start: 0, end: endDot.length }])

  // 点后字母：不是句末（继续粘在同一句里）。
  const joined = '第一句话已经足够长.next sentence'
  assert.deepEqual(splitSpeech(joined, { final: true }).pieces.map((p) => p.text), [joined])
})

test('连续终止符与紧随的引号/括号归入前句（中文引号、括号、ASCII !?\"）', () => {
  const r1 = splitSpeech('这真的可以吗？！”她笑着点了点头然后继续说下去。', { final: true })
  assert.deepEqual(r1.pieces.map((p) => p.text), ['这真的可以吗？！”', '她笑着点了点头然后继续说下去。'])
  assert.equal(r1.degraded, false)

  const r2 = splitSpeech('（这真的可以吗？！）她说完这句话之后转身离开了房间。', { final: true })
  assert.deepEqual(r2.pieces.map((p) => p.text), ['（这真的可以吗？！）', '她说完这句话之后转身离开了房间。'])
  assert.equal(r2.degraded, false)

  const r3 = splitSpeech('Hello there my friend!?" Next up.', { final: true })
  assert.deepEqual(r3.pieces.map((p) => p.text), ['Hello there my friend!?"', ' Next up.'])
  assert.equal(r3.degraded, false)
  assert.equal(r3.pieces.map((p) => p.text).join(''), 'Hello there my friend!?" Next up.')

  // 连续换行也是终止符连跑的一部分，归前句；太短的终止符连跑（<minFirst）不切。
  const nl = splitSpeech('第一句话已经足够长！！\n\n后面还有正文在继续', undefined)
  assert.equal(nl.pieces[0].text, '第一句话已经足够长！！\n\n')
  assert.equal(nl.overhang, '后面还有正文在继续')

  // 首句终止符太早（累计 <8）即使带引号也不切。
  assert.deepEqual(splitSpeech('好吗？！”后面还有很多字').pieces, [])
  assert.equal(splitSpeech('好吗？！”后面还有很多字').overhang, '好吗？！”后面还有很多字')
})

test('stripInlineThink 状态机：只在开头/只剥首个/未闭合 thinking/中间与近似标签不剥/非字符串不抛', () => {
  // 不在开头：原样。
  assert.deepEqual(stripInlineThink('前缀<think>秘密</think>正文'), { text: '前缀<think>秘密</think>正文', thinking: false, stripped: false })
  // 普通正文：原样。
  assert.deepEqual(stripInlineThink('普通正文。'), { text: '普通正文。', thinking: false, stripped: false })
  // 开头闭合：剥掉，内容可含换行，剩余不 trim。
  assert.deepEqual(
    stripInlineThink('<think>先想一想\n再算一下</think>  你好呀，今天天气不错。</think>'),
    { text: '  你好呀，今天天气不错。</think>', thinking: false, stripped: true },
  )
  // 只剥首个：第二个 <think> 留在正文（中间出现不剥）。
  assert.deepEqual(
    stripInlineThink('<think>a</think><think>b</think>正文内容足够长。'),
    { text: '<think>b</think>正文内容足够长。', thinking: false, stripped: true },
  )
  // 未闭合：流式仍在思考，不吐字，stripped=false。
  assert.deepEqual(stripInlineThink('<think>还在想\n没有结束'), { text: '', thinking: true, stripped: false })
  assert.deepEqual(stripInlineThink('<think>'), { text: '', thinking: true, stripped: false })
  // 只认字面 <think>：<thinking> / 带属性 / 大写都不剥。
  assert.deepEqual(stripInlineThink('<thinking>秘密</thinking>正文'), { text: '<thinking>秘密</thinking>正文', thinking: false, stripped: false })
  assert.deepEqual(stripInlineThink('<think foo="1">秘密</think>正文'), { text: '<think foo="1">秘密</think>正文', thinking: false, stripped: false })
  assert.deepEqual(stripInlineThink('<THINK>秘密</THINK>正文'), { text: '<THINK>秘密</THINK>正文', thinking: false, stripped: false })
  // 只有闭合标签不算。
  assert.deepEqual(stripInlineThink('</think>正文'), { text: '</think>正文', thinking: false, stripped: false })
  // 非字符串不抛。
  assert.deepEqual(stripInlineThink(null), { text: '', thinking: false, stripped: false })
  assert.deepEqual(stripInlineThink(123), { text: '', thinking: false, stripped: false })
  // 空闭合内容。
  assert.deepEqual(stripInlineThink('<think></think>正文'), { text: '正文', thinking: false, stripped: true })
})

test('splitForSpeech 组合：闭合后正常切句、未闭合返回空 pieces、中间 <think> 不剥', () => {
  const closed = '<think>先想一想\n再算一下</think>你好呀今天天气不错。我们出去走走吧！'
  const peeled = stripInlineThink(closed)
  assert.equal(peeled.stripped, true)
  assert.deepEqual(splitForSpeech(closed, { final: true }), { ...splitSpeech(peeled.text, { final: true }), thinking: false })
  const r = splitForSpeech(closed, { final: true })
  assert.equal(r.pieces.length, 2)
  assert.deepEqual(r.pieces.map((p) => p.text), ['你好呀今天天气不错。', '我们出去走走吧！'])
  assert.ok(r.pieces.every((p) => !p.text.includes('想') && !p.text.includes('<think>')))

  // 未闭合（thinking）：不吐任何字，即使 final=true。
  assert.deepEqual(splitForSpeech('<think>还在思考但流还没结束', { final: true }), { ...EMPTY, thinking: true })
  // 中间出现的 <think> 不剥：stripInlineThink 原样返回；splitForSpeech 只做 Markdown 清理（> 按旧口径变空格），思考内容仍在正文里。
  const midRaw = '正文开头足够长了。<think>中间不剥</think>后面继续。'
  assert.deepEqual(stripInlineThink(midRaw), { text: midRaw, thinking: false, stripped: false })
  const mid = splitForSpeech(midRaw, { final: true })
  assert.ok(mid.pieces.some((p) => p.text.includes('中间不剥')))
  assert.ok(mid.pieces.map((p) => p.text).join('').includes('<think'))
  // 不以 think 开头：与直接 splitSpeech 一致。
  const plain = '第一句话已经足够长了。第二句也在继续。'
  assert.deepEqual(splitForSpeech(plain, { final: true }), { ...splitSpeech(plain, { final: true }), thinking: false })
})

test('纯函数：同输入重复调用 deepEqual、不改冻结 options、返回对象彼此独立', () => {
  const text = '今天天气真好呀。我们准备一起出发去公园玩耍好呀！三三三三三三三三三三三三三三三三三三三三三三三三三三三三三三三。'
  const opts = Object.freeze({ minFirst: 8, maxFirst: 60, rest: 32, fallbackPunctAt: 20, final: true })
  const before = JSON.stringify(opts)
  const r1 = splitSpeech(text, opts)
  const r2 = splitSpeech(text, opts)
  assert.deepEqual(r1, r2)
  assert.equal(JSON.stringify(opts), before)
  assert.notEqual(r1.pieces, r2.pieces)
  assert.notEqual(r1.pieces[0], r2.pieces[0])
  r1.pieces[0].text = 'mutated'
  assert.equal(r2.pieces[0].text, '今天天气真好呀。')
  assert.deepEqual(splitSpeech(text, opts), r2)
  // stripInlineThink / splitForSpeech 也一样不共享返回对象。
  const s1 = stripInlineThink('<think>x</think>你好')
  const s2 = stripInlineThink('<think>x</think>你好')
  assert.notEqual(s1, s2)
  assert.deepEqual(s1, s2)
  // sanitizeForSpeech / splitForSpeech 同样幂等、不改冻结 options、返回对象彼此独立。
  const speechRaw = '**加粗** `代码` [链接](https://x.com)\n你好呀今天天气不错。还有下一句。'
  const sn1 = sanitizeForSpeech(speechRaw, opts)
  const sn2 = sanitizeForSpeech(speechRaw, opts)
  assert.equal(sn1, sn2)
  assert.equal(sn1, '加粗 代码 链接 你好呀今天天气不错。还有下一句。')
  const sp1 = splitForSpeech(speechRaw, opts)
  const sp2 = splitForSpeech(speechRaw, opts)
  assert.deepEqual(sp1, sp2)
  assert.notEqual(sp1.pieces, sp2.pieces)
  assert.equal(JSON.stringify(opts), before)
  assert.equal(sp1.pieces.map((p) => p.text).join(''), sn1)
  assert.doesNotThrow(() => sanitizeForSpeech('abc', { minFirst: Symbol('x') }))
})

test('超长无标点不抛：多段硬切后 final 冲尾拼回原文', () => {
  const long = '长'.repeat(30000)
  let r
  assert.doesNotThrow(() => { r = splitSpeech(long) })
  assert.ok(r.pieces.length > 1)
  assert.ok(r.pieces.every((p) => p.text.length <= 60))
  assert.equal(r.degraded, true)
  assert.ok(r.overhang.length > 0)

  const rf = splitSpeech(long, { final: true })
  assert.equal(rf.pieces.map((p) => p.text).join(''), long)
  assert.equal(rf.degraded, true)
  assert.equal(rf.overhang, '')
  assert.equal(rf.complete, true)
  assert.ok(rf.pieces.every((p) => p.text.length <= 60))

  // 全是分隔符/空白混合也不抛。
  assert.doesNotThrow(() => splitSpeech(' ，、：:'.repeat(1000), { final: true }))
})


test('B-1 final 覆盖：句间空白归后一句，pieces 首尾相接、join 逐字符还原原文（trim）', () => {
  const cases = [
    'Hello world this is a test. Next sentence is here.',
    '第一句话已经足够长了。  第二句话也已经足够长了。',
    '第一行文字足够长了\n  第二行也足够长了。\n\t第三行收尾。  ',
    '  Hello world this is a test.   Next sentence is here.  ',
  ]
  for (const text of cases) {
    const r = splitSpeech(text, { final: true })
    assert.ok(r.pieces.length >= 2, 'case should split: ' + JSON.stringify(text))
    for (let k = 0; k < r.pieces.length; k++) {
      const p = r.pieces[k]
      assert.equal(p.text, text.slice(p.start, p.end))
      if (k > 0) assert.equal(r.pieces[k - 1].end, p.start, 'adjacent at ' + k)
    }
    const joined = r.pieces.map((p) => p.text).join('')
    assert.equal(joined, text.slice(r.pieces[0].start, r.pieces[r.pieces.length - 1].end))
    assert.equal(joined, text.trim())
    assert.equal(r.pieces[0].start, text.length - text.trimStart().length)
    assert.equal(r.pieces[r.pieces.length - 1].end, text.trimEnd().length)
  }
  // 中文句号后两个空格归下一句开头；换行终止符归前句末尾、换行后的空格归下一句开头。
  const twoSpaces = splitSpeech(cases[1], { final: true })
  assert.equal(twoSpaces.pieces[1].text.startsWith('  '), true)
  const nl = splitSpeech(cases[2], { final: true })
  assert.equal(nl.pieces[0].text.endsWith('\n'), true)
  assert.equal(nl.pieces[1].text.startsWith('  '), true)
  assert.equal(nl.pieces.map((p) => p.text).join(''), cases[2].trim())

  // 非 final：已吐出的 pieces 同样首尾相接，中间无缺口。
  const en = cases[0]
  const partial = splitSpeech(en)
  assert.deepEqual(partial.pieces.map((p) => p.text), ['Hello world this is a test.'])
  assert.equal(partial.pieces.map((p) => p.text).join(''), en.slice(partial.pieces[0].start, partial.pieces[0].end))
  assert.equal(partial.overhang, 'Next sentence is here.')
})

test('B-2 终止符/关闭引号长连跑在硬上限处截断：首句 <=60、后续 <=48、degraded=true', () => {
  const cases = [
    '啊'.repeat(59) + '！'.repeat(100),
    '甲'.repeat(7) + '。' + '二'.repeat(15) + '。' + '乙'.repeat(13) + '！'.repeat(100),
    '！'.repeat(100),
    '丙'.repeat(7) + '。' + '！？”'.repeat(60),
  ]
  for (const text of cases) {
    const r = splitSpeech(text, { final: true })
    assert.equal(r.degraded, true)
    assert.equal(r.complete, true)
    assert.equal(r.overhang, '')
    assert.ok(r.pieces.length >= 2, 'long run must split')
    assert.ok(r.pieces[0].text.length <= 60)
    assert.ok(r.pieces.slice(1).every((p) => p.text.length <= 48), 'rest caps')
    assert.ok(r.pieces.every((p) => p.text.length > 0))
    assert.equal(r.pieces.map((p) => p.text).join(''), text)
  }
  // 59 啊 + 100 ！ -> 首句 60（59 啊 + 1 ！），余下连跑按后续句上限分块。
  const a = splitSpeech(cases[0], { final: true })
  assert.deepEqual(a.pieces.map((p) => p.text.length), [60, 48, 48, 3])
  const b = splitSpeech(cases[1], { final: true })
  assert.deepEqual(b.pieces.slice(0, 2).map((p) => p.text.length), [8, 16])
  assert.ok(b.pieces.slice(2).every((p) => p.text.length <= 48))
  // 非 final 也不会吐出超上限连跑句，余下连跑留 overhang。
  const stream = splitSpeech(cases[0])
  assert.equal(stream.degraded, true)
  assert.ok(stream.pieces.every((p, k) => p.text.length <= (k === 0 ? 60 : 48)))
  assert.equal(stream.pieces.map((p) => p.text).join('') + stream.overhang, cases[0])
})

test('前缀稳定性随机属性：任意前缀只追加不重切，final 首尾相接且不超硬上限', () => {
  let seed = 20261217
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const tokens = ['你好', '世界', '今天天气', '我们出发', '。', '！', '？', '!', '?', '；', ';', '…', '\n', '\r\n', '\t', ' ', '  ', 'a', 'hello ', '3.5', 'out.txt', 'src/a.js', '😀', '”', '」', '）', ')', '"', '.', '，', '、', '：', ':', '甲', '乙', '丙', '丁']
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  for (let s = 0; s < 80; s++) {
    let text = ''
    const count = 4 + Math.floor(rnd() * 18)
    for (let j = 0; j < count; j++) text += pick(tokens)
    if (!text.trim()) continue
    const full = splitSpeech(text, { final: true })
    assert.equal(full.pieces.map((p) => p.text).join(''), text.trim(), 'join at ' + JSON.stringify(text))
    if (full.pieces.length === 0) continue
    assert.ok(full.pieces.every((p) => p.text.trim() !== ''))
    assert.ok(contentLen(full.pieces[0].text) <= 60)
    assert.ok(full.pieces.slice(1).every((p) => contentLen(p.text) <= 48))
    for (let k = 1; k < full.pieces.length; k++) assert.equal(full.pieces[k - 1].end, full.pieces[k].start)
    let prev = []
    for (let k = 0; k <= text.length; k++) {
      const prefix = text.slice(0, k)
      const r = splitSpeech(prefix)
      assert.deepEqual(r.pieces.slice(0, prev.length), prev, 'prev stable at ' + k + ' ' + JSON.stringify(text))
      assert.deepEqual(r.pieces, full.pieces.slice(0, r.pieces.length), 'prefix final at ' + k + ' ' + JSON.stringify(text))
      for (const p of r.pieces) assert.equal(p.text, prefix.slice(p.start, p.end))
      prev = r.pieces
    }
  }
})

test('M-1 sanitizeForSpeech：fenced 代码块丢弃，行内代码/加粗/链接/标题/列表清理与旧口径一致', () => {
  const oldSample = '# 标题\n- 看 [这里](https://x.com) 和 `代码`\n```\nconst a = 1\n```\n**强调** 内容'
  const s = sanitizeForSpeech(oldSample, { final: true })
  assert.equal(s, '标题 看 这里 和 代码 强调 内容')
  assert.equal(sanitizeForSpeech(oldSample), s)
  assert.ok(!s.includes('```'))
  assert.ok(!s.includes('https://x.com'))
  assert.ok(!s.includes('# 标题'))
  assert.ok(!s.includes('const a'))
  for (const good of ['标题', '这里', '代码', '强调', '内容']) assert.ok(s.includes(good))
  assert.equal(sanitizeForSpeech('看 `代码` 和 **强调** 以及 [这里](https://x.com)'), '看 代码 和 强调 以及 这里')
  assert.equal(sanitizeForSpeech('前面 ![图](u.png) 后面'), '前面 后面')
  assert.equal(sanitizeForSpeech('a\n\n  b\t c'), 'a b c')
  assert.equal(sanitizeForSpeech(''), '')
  assert.equal(sanitizeForSpeech(null), '')
  assert.equal(sanitizeForSpeech(123), '')
  assert.equal(sanitizeForSpeech('正文', 'not-object'), '正文')
})

test('M-1 fenced 代码块：完整块被丢弃，未闭合流式扣住不吐、闭合后恢复', () => {
  const md = ['好的，我先看一下代码。', '```js', 'const answer = 42', 'console.log("done.")', '```', '然后我再告诉你结果怎么样，请稍等一下。'].join('\n')
  const san = sanitizeForSpeech(md, { final: true })
  assert.equal(san, '好的，我先看一下代码。 然后我再告诉你结果怎么样，请稍等一下。')
  assert.ok(!san.includes('`') && !san.includes('const answer') && !san.includes('console.log'))
  const r = splitForSpeech(md, { final: true })
  assert.deepEqual(r.pieces.map((p) => p.text.trim()), ['好的，我先看一下代码。', '然后我再告诉你结果怎么样，请稍等一下。'])
  assert.ok(r.pieces.every((p) => !p.text.includes('const answer') && !p.text.includes('console.log') && !p.text.includes('```')))
  assert.equal(r.pieces.map((p) => p.text).join(''), san)

  // 未闭合 fence：围栏前已确认的句子照常吐出，围栏内容/反引号流式扣住不吐（一直丢弃）。
  const open = '先说结论。还有内容```js\nconst a = 1\n``'
  const opts = { minFirst: 4, rest: 8 }
  assert.equal(sanitizeForSpeech(open), '先说结论。还有内容')
  assert.equal(sanitizeForSpeech(open, { final: true }), '先说结论。还有内容')
  const rOpen = splitForSpeech(open, opts)
  assert.deepEqual(rOpen.pieces.map((p) => p.text), ['先说结论。'])
  assert.equal(rOpen.overhang, '还有内容')
  assert.ok(!rOpen.overhang.includes('const'))
  assert.ok(rOpen.pieces.every((p) => !p.text.includes('const a') && !p.text.includes('`')))
  const rOpenFinal = splitForSpeech(open, { ...opts, final: true })
  assert.ok(rOpenFinal.pieces.every((p) => !p.text.includes('const') && !p.text.includes('`')))
  assert.ok(!rOpenFinal.pieces.map((p) => p.text).join('').includes('const a = 1'))

  // 闭合围栏后恢复输出其后正文。
  const closed = '先说结论。还有内容```js\nconst a = 1\n```后面正常。还有下一句'
  assert.equal(sanitizeForSpeech(closed), '先说结论。还有内容后面正常。还有下一句')
  const rClosed = splitForSpeech(closed, opts)
  assert.deepEqual(rClosed.pieces.map((p) => p.text), ['先说结论。', '还有内容后面正常。'])
  assert.equal(rClosed.overhang, '还有下一句')
  const rClosedFinal = splitForSpeech(closed, { ...opts, final: true })
  assert.deepEqual(rClosedFinal.pieces.map((p) => p.text), ['先说结论。', '还有内容后面正常。', '还有下一句'])
  assert.ok(rClosedFinal.pieces.every((p) => !p.text.includes('const a = 1') && !p.text.includes('`')))
})

test('M-1 部分反引号 run 待定尾部留在未吐区；成对反引号按旧口径剥离，未闭合行内只去反引号保留内容', () => {
  assert.equal(sanitizeForSpeech('你好。`'), '你好。')
  assert.equal(sanitizeForSpeech('你好。``'), '你好。')
  assert.equal(sanitizeForSpeech('你好。``x'), '你好。x')
  assert.equal(sanitizeForSpeech('你好。```\ncode'), '你好。')
  assert.equal(sanitizeForSpeech('你好。```\ncode```后面'), '你好。后面')
  for (const p of ['你好。`', '你好。``', '你好。```', '你好。```\nconst a = 1']) {
    assert.equal(sanitizeForSpeech(p).includes('`'), false)
    assert.equal(sanitizeForSpeech(p, { final: true }).includes('const'), false)
  }
  // 未闭合行内代码：反引号本身不吐；内容按行内代码去反引号保留（比旧 stripForSpeech 字面保留反引号更保守）。
  const openInline = '前面这句话足够长。`未闭合的行内'
  assert.equal(sanitizeForSpeech(openInline), '前面这句话足够长。未闭合的行内')
  assert.equal(sanitizeForSpeech(openInline, { final: true }), '前面这句话足够长。未闭合的行内')
  const r = splitForSpeech(openInline, { minFirst: 4, rest: 8, final: true })
  assert.deepEqual(r.pieces.map((p) => p.text), ['前面这句话足够长。', '未闭合的行内'])
  assert.ok(r.pieces.every((p) => !p.text.includes('`')))
  // 闭合行内代码后内容正常输出（去反引号）。
  assert.equal(sanitizeForSpeech('前面这句话足够长。`行内内容`后续'), '前面这句话足够长。行内内容后续')
})

test('前缀稳定性随机属性（含 fence/Markdown/think）：sanitize 前缀单调，splitForSpeech 不重切', () => {
  let seed = 987654321
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 }
  const tokens = ['好的', '代码', '正文', '。', '！', '？', ' ', '  ', '\n', '\t', 'a', 'hello ', '3.5', 'out.txt', '😀', '”', '）', '**加粗**', '*斜体*', '`inline`', '```', '```js\n', '\n```\n', 'const a = 1\n', '[链接](https://x.com)', '![图](u.png)', '# 标题\n', '- 列表项\n', '> 引用\n', '`', '``', '|表格|', '~~删~~', '!', '[', ']', '(', ')', '<think>', '</think>', '<think>想法</think>', '<think>未闭合']
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  for (let s = 0; s < 60; s++) {
    let text = ''
    const count = 3 + Math.floor(rnd() * 16)
    for (let j = 0; j < count; j++) text += pick(tokens)
    if (!text) continue
    const full = splitForSpeech(text, { final: true })
    const peeledFull = stripInlineThink(text)
    const sanFinal = peeledFull.thinking ? '' : sanitizeForSpeech(peeledFull.text, { final: true })
    if (peeledFull.thinking) {
      assert.deepEqual(full, { ...EMPTY, thinking: true })
    } else {
      assert.equal(full.thinking, false)
      assert.equal(full.pieces.map((p) => p.text).join(''), sanFinal, 'coverage final ' + JSON.stringify(text))
      if (sanFinal) {
        assert.ok(full.pieces.length > 0)
        assert.ok(full.pieces.every((p) => p.text.trim() !== ''))
        assert.ok(contentLen(full.pieces[0].text) <= 60)
        assert.ok(full.pieces.slice(1).every((p) => contentLen(p.text) <= 48))
      }
    }
    let prev = []
    for (let k = 0; k <= text.length; k++) {
      const prefix = text.slice(0, k)
      const r = splitForSpeech(prefix)
      assert.deepEqual(r.pieces.slice(0, prev.length), prev, 'speech prev stable at ' + k + ' ' + JSON.stringify(text))
      assert.deepEqual(r.pieces, full.pieces.slice(0, r.pieces.length), 'speech prefix final at ' + k + ' ' + JSON.stringify(text))
      const peeled = stripInlineThink(prefix)
      if (!peeled.thinking) {
        assert.equal(r.thinking, false)
        const san = sanitizeForSpeech(peeled.text)
        // 未经 <think> 剥离时清理输出本身也必须前缀单调；剥过 think 的样本只比 pieces 前缀。
        if (!peeledFull.thinking && !peeledFull.stripped) {
          assert.equal(sanFinal.startsWith(san), true, 'sanitize prefix at ' + k + ' ' + JSON.stringify(text))
        }
        for (const p of r.pieces) assert.equal(p.text, san.slice(p.start, p.end))
      } else {
        assert.deepEqual(r.pieces, [])
        assert.equal(r.thinking, true)
      }
      prev = r.pieces
    }
  }
})

test('L-3 硬切不拆 UTF-16 代理对：a + 😀x40 的 pieces 边界都在完整字符处', () => {
  const text = 'a' + '😀'.repeat(40)
  const r = splitSpeech(text, { final: true })
  assert.equal(r.pieces.map((p) => p.text).join(''), text)
  assert.equal(r.pieces[0].text.length, 59)
  assert.equal(r.degraded, true)
  for (const p of r.pieces) {
    assert.equal(/[\uD800-\uDBFF]$/.test(p.text), false, 'no trailing high surrogate')
    assert.equal(/^[\uDC00-\uDFFF]/.test(p.text), false, 'no leading low surrogate')
    assert.equal(p.text, text.slice(p.start, p.end))
  }
  for (let k = 1; k < r.pieces.length; k++) assert.equal(r.pieces[k - 1].end, r.pieces[k].start)
  const stream = splitSpeech(text)
  assert.equal(stream.pieces[0].text.length, 59)
  assert.equal(/[\uD800-\uDBFF]$/.test(stream.pieces[0].text), false)
  assert.equal(stream.pieces[0].text + stream.overhang, text)
})

test('L-4 stripInlineThink 允许开头纯空白/换行后 <think>；只剥首个；普通前导空白不误剥', () => {
  assert.deepEqual(stripInlineThink('  \n<think>秘密\n继续</think>你好'), { text: '你好', thinking: false, stripped: true })
  assert.deepEqual(stripInlineThink('\t <think>未闭合'), { text: '', thinking: true, stripped: false })
  assert.deepEqual(stripInlineThink('  \n<thinking>不认</thinking>正文'), { text: '  \n<thinking>不认</thinking>正文', thinking: false, stripped: false })
  assert.deepEqual(stripInlineThink('  普通正文'), { text: '  普通正文', thinking: false, stripped: false })
  assert.deepEqual(stripInlineThink('  <think>a</think><think>b</think>正文'), { text: '<think>b</think>正文', thinking: false, stripped: true })
  const r = splitForSpeech('  \n<think>秘密想法不该念</think>正文足够长的一句话。还有一句也足够长。', { final: true })
  assert.ok(r.pieces.every((p) => !p.text.includes('秘密') && !p.text.includes('think')))
  assert.deepEqual(r.pieces.map((p) => p.text), ['正文足够长的一句话。', '还有一句也足够长。'])
})

test('L-2 degraded 口径：final 冲尾段长度 > rest 置 degraded=true，<=rest 不置', () => {
  const first = '甲'.repeat(8) + '。'
  const over = splitSpeech(first + '乙'.repeat(40), { final: true })
  assert.deepEqual(over.pieces.map((p) => p.text.length), [9, 40])
  assert.equal(over.degraded, true)
  const atRest = splitSpeech(first + '乙'.repeat(32), { final: true })
  assert.deepEqual(atRest.pieces.map((p) => p.text.length), [9, 32])
  assert.equal(atRest.degraded, false)
  assert.equal(splitSpeech('没有标点的短尾巴', { final: true }).degraded, false)
  const pending = splitSpeech(first + '乙'.repeat(40))
  assert.deepEqual(pending.pieces.map((p) => p.text), [first])
  assert.equal(pending.degraded, false)
  assert.equal(pending.overhang, '乙'.repeat(40))
  const solo = splitSpeech('丙'.repeat(40), { final: true })
  assert.deepEqual(solo.pieces.map((p) => p.text.length), [40])
  assert.equal(solo.degraded, true)
})

test('L-1 splitForSpeech 的 start/end 相对于清理后的文本，不是原始入参下标', () => {
  const raw = '  \n<think>先想一想\n再算一下</think>你好呀今天天气不错。\n**还有一句** 内容足够长。'
  const peeled = stripInlineThink(raw)
  assert.equal(peeled.stripped, true)
  const cleaned = sanitizeForSpeech(peeled.text, { final: true })
  assert.equal(cleaned, '你好呀今天天气不错。 还有一句 内容足够长。')
  const r = splitForSpeech(raw, { final: true })
  assert.equal(r.pieces.map((p) => p.text).join(''), cleaned)
  for (const p of r.pieces) {
    assert.equal(p.text, cleaned.slice(p.start, p.end))
    assert.notEqual(p.text, raw.slice(p.start, p.end))
    assert.ok(!p.text.includes('<think>') && !p.text.includes('**'))
  }
  assert.deepEqual(r.pieces.map((p) => p.text), ['你好呀今天天气不错。', ' 还有一句 内容足够长。'])
})


test('N-1 非 final 已吐末片不被 final 尾空白回裁改写：最小复现与尾随空白模式', () => {
  const first = '首句正好八个字。'
  const second = '一二三四五六七八九十一二三四。'
  const text = first + second + '  \n   '
  const fin = splitSpeech(text, { final: true })
  assert.deepEqual(fin.pieces, [{ text: first, start: 0, end: 8 }, { text: second, start: 8, end: 23 }])
  assert.equal(fin.pieces.map((p) => p.text).join(''), text.trim())
  for (let k = 0; k <= text.length; k++) {
    const prefix = text.slice(0, k)
    const pre = splitSpeech(prefix)
    assert.deepEqual(pre.pieces, fin.pieces.slice(0, pre.pieces.length), 'minimal prefix k=' + k)
    const preFin = splitSpeech(prefix, { final: true })
    assert.deepEqual(pre.pieces, preFin.pieces.slice(0, pre.pieces.length), 'minimal nonfinal vs final k=' + k)
  }
  // 关键最小复现：前缀 27（第二句后带两个空格 + 换行）此前会吐出带尾空白的第二片，final 时被裁掉。
  const p27 = splitSpeech(text.slice(0, 27))
  assert.deepEqual(p27.pieces, [fin.pieces[0]])
  assert.equal(p27.overhang, second)
  assert.equal(p27.complete, false)

  const patterns = [' ', '  ', '\n', '\n\n', ' \n \t ', '\r\n  ']
  for (const ws of patterns) {
    const base = first + second + ws
    const baseFinal = splitSpeech(base, { final: true })
    assert.equal(baseFinal.pieces[baseFinal.pieces.length - 1].text, second)
    for (let k = 0; k <= base.length; k++) {
      const prefix = base.slice(0, k)
      const pre = splitSpeech(prefix)
      assert.deepEqual(pre.pieces, baseFinal.pieces.slice(0, pre.pieces.length), 'ws pattern ' + JSON.stringify(ws) + ' k=' + k)
      const preFin = splitSpeech(prefix, { final: true })
      assert.deepEqual(pre.pieces, preFin.pieces.slice(0, pre.pieces.length), 'ws pattern final ' + JSON.stringify(ws) + ' k=' + k)
    }
    // 追加非空白后，带尾空白的已吐末片不被后续 final 改写（它已不是最后一片）。
    const extended = base + '下一句正文足够长了。' + '再来一句也足够长。'
    const extNonFinal = splitSpeech(extended)
    const extFinal = splitSpeech(extended, { final: true })
    assert.deepEqual(extNonFinal.pieces, extFinal.pieces.slice(0, extNonFinal.pieces.length), 'extended ' + JSON.stringify(ws))
    assert.ok(extNonFinal.pieces.length >= 2, 'extended should split ' + JSON.stringify(ws))
    assert.equal(extNonFinal.pieces[1].text.startsWith(second), true)
    assert.equal(extNonFinal.pieces[1].text.endsWith('\n'), ws.includes('\n'))
    for (const p of extNonFinal.pieces) assert.equal(p.text, extended.slice(p.start, p.end))
  }
})

test('N-2 前导空白不计入长度预算、不产纯空白片、正文不被提前硬切、join 还原原文', () => {
  const first = '首句正好八个字。'
  const s1 = first + ' '.repeat(20) + '\n' + '第二句内容也足够长了。'
  const s2 = first + ' '.repeat(70) + '第二句话足够长了。'
  const body3 = '第三句正文三十五个字左右用来测试提前硬切的问题吧。'
  const s3 = first + ' '.repeat(30) + body3
  const cases = [
    { text: s1, content: '第二句内容也足够长了。' },
    { text: s2, content: '第二句话足够长了。' },
    { text: s3, content: body3 },
  ]
  for (const { text, content } of cases) {
    for (const final of [false, true]) {
      const r = splitSpeech(text, final ? { final: true } : undefined)
      assert.equal(r.pieces.some((p) => p.text.trim() === ''), false, 'no whitespace-only piece final=' + final)
      for (const p of r.pieces) {
        assert.equal(p.text, text.slice(p.start, p.end))
        assert.ok(p.text.trim().length > 0)
      }
    }
    const f = splitSpeech(text, { final: true })
    assert.equal(f.pieces.length, 2)
    assert.equal(f.degraded, false)
    assert.equal(f.complete, true)
    assert.equal(f.overhang, '')
    assert.equal(f.pieces[1].text.replace(/^\s+/, ''), content, 'body kept intact')
    assert.equal(f.pieces.map((p) => p.text).join(''), text.trim())
    assert.equal(f.pieces[0].end, f.pieces[1].start)
    assert.equal(contentLen(f.pieces[1].text), content.length)
  }
  // 整段只有空白：仍是权威空结果。
  for (const ws of ['', '   ', ' '.repeat(70), '\n'.repeat(20), ' \n\t  ']) {
    assert.deepEqual(splitSpeech(ws, { final: true }), EMPTY)
    assert.deepEqual(splitSpeech(ws), EMPTY)
  }
  // 前导空白后的降级/硬切仍按正文长度：30 空格后 60 个正文，硬切落在正文第 48 字而不是被空白提前挤占。
  const gapHard = splitSpeech(first + ' '.repeat(30) + '甲'.repeat(60), { final: true })
  assert.equal(gapHard.pieces.length, 3)
  assert.equal(gapHard.pieces[1].text.replace(/^\s+/, '').length, 48)
  assert.equal(gapHard.pieces[1].text, ' '.repeat(30) + '甲'.repeat(48))
  assert.equal(gapHard.pieces[2].text, '甲'.repeat(12))
  assert.equal(gapHard.pieces.map((p) => p.text).join(''), (first + ' '.repeat(30) + '甲'.repeat(60)).trim())
  assert.equal(gapHard.degraded, true)
})

test('N-3 自然恰好到达硬上限以终止符结束不标 degraded；只有被迫硬切才标', () => {
  const n3a = splitSpeech('啊'.repeat(59) + '。' + '后文足够长了。', { final: true })
  assert.deepEqual(n3a.pieces.map((p) => p.text.length), [60, 7])
  assert.equal(n3a.degraded, false)

  // 非 final：恰在缓冲区末尾自然到达上限的终止符待定，不提前以 degraded 吐出；追加后仍是同一片、不降级。
  const p59 = splitSpeech('啊'.repeat(59) + '。')
  assert.deepEqual(p59.pieces, [])
  assert.equal(p59.overhang, '啊'.repeat(59) + '。')
  assert.equal(p59.degraded, false)
  const withNext = splitSpeech('啊'.repeat(59) + '。' + '后文足够长了。')
  assert.deepEqual(withNext.pieces[0], { text: '啊'.repeat(59) + '。', start: 0, end: 60 })
  assert.equal(withNext.degraded, false)

  // 后续句自然 48 字：47 甲 + 。 恰好 48，不降级。
  const first = '首句正好八个字。'
  const n3b = splitSpeech(first + '甲'.repeat(47) + '。' + '后面还有内容。', { final: true })
  assert.deepEqual(n3b.pieces.map((p) => p.text.length), [8, 48, 7])
  assert.equal(n3b.degraded, false)

  // 48 字后再跟一个连跑终止符：连跑越过上限被迫在 48 处截断，才 degraded=true。
  const n3c = splitSpeech(first + '甲'.repeat(47) + '。！' + '后面还有内容。', { final: true })
  assert.equal(n3c.degraded, true)
  assert.equal(n3c.pieces[1].text, '甲'.repeat(47) + '。')
  assert.equal(n3c.pieces[1].text.length, 48)
  assert.equal(n3c.pieces[2].text, '！后面还有内容。')

  // 无终止符在 48 处同样是被迫硬切 -> degraded=true。
  const hard = splitSpeech(first + '乙'.repeat(60), { final: true })
  assert.equal(hard.pieces[1].text.length, 48)
  assert.equal(hard.degraded, true)
})

test('N-6 splitForSpeech 返回 thinking 字段：未闭合为 true，空输入/正常为 false，原四字段不变', () => {
  const baseKeys = ['pieces', 'overhang', 'complete', 'degraded']
  for (const input of ['', '   ', null, undefined, 42, true, {}, [], () => {}]) {
    const r = splitForSpeech(input)
    assert.deepEqual(r, EMPTY_SPEECH)
    for (const k of baseKeys) assert.ok(Object.prototype.hasOwnProperty.call(r, k))
    assert.equal(r.thinking, false)
  }
  const open = splitForSpeech('<think>还在想\n没有结束', { final: true })
  assert.deepEqual(open, { pieces: [], overhang: '', complete: true, degraded: false, thinking: true })
  for (const k of baseKeys) assert.ok(Object.prototype.hasOwnProperty.call(open, k))
  assert.equal(splitForSpeech('<think>还在想').thinking, true)
  assert.equal(splitForSpeech('  \n<think>未闭合').thinking, true)
  // 普通正文里出现的 <think> 不触发挥 thinking；闭合后的正文 thinking=false。
  const closed = splitForSpeech('<think>想完</think>你好呀今天天气不错。', { final: true })
  assert.equal(closed.thinking, false)
  assert.ok(closed.pieces.some((p) => p.text.includes('你好')))
  const normal = splitForSpeech('你好呀今天天气不错。', { final: true })
  assert.equal(normal.thinking, false)
  assert.deepEqual(Object.keys(normal).sort(), ['complete', 'degraded', 'overhang', 'pieces', 'thinking'])
  assert.equal('thinking' in splitSpeech('你好呀今天天气不错。'), false)
})

test('N-1 随机前缀稳定性（200 组含尾随空格/换行/final）：非 final 已吐 pieces 严格为 final 前缀，0 失败', () => {
  let seed = 0x22B2026
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 }
  const tokens = ['你好', '世界', '今天天气', '我们出发', '。', '！', '？', '!', '?', '；', ';', '…', '\n', '\r\n', '\t', ' ', '  ', 'a', 'hello ', '3.5', 'out.txt', 'src/a.js', '😀', '”', '」', '）', ')', '"', '.', '，', '、', '：', ':', '甲', '乙', '丙', '丁']
  const tails = ['', ' ', '  ', '\n', '\n\n', ' \n ', '  \n   ', '\r\n\t', '\t \n  ']
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)]
  let calls = 0
  let fails = 0
  for (let g = 0; g < 200; g++) {
    let text = '你好世界。今天天气不错，我们出发吧！'
    const count = 8 + Math.floor(rnd() * 16)
    for (let j = 0; j < count; j++) text += pick(tokens)
    text += pick(tails)
    if (!text.trim()) continue
    const full = splitSpeech(text, { final: true })
    assert.equal(full.overhang, '')
    assert.equal(full.complete, true)
    assert.ok(full.pieces.length > 0)
    assert.ok(full.pieces.every((p) => p.text.trim() !== ''), 'no whitespace-only piece at ' + JSON.stringify(text))
    assert.equal(full.pieces.map((p) => p.text).join(''), text.trim(), 'join at ' + JSON.stringify(text))
    assert.equal(full.pieces[0].start, text.length - text.trimStart().length)
    assert.equal(full.pieces[full.pieces.length - 1].end, text.trimEnd().length)
    for (let k = 1; k < full.pieces.length; k++) assert.equal(full.pieces[k - 1].end, full.pieces[k].start)
    assert.ok(contentLen(full.pieces[0].text) <= 60, 'first cap at ' + JSON.stringify(text))
    assert.ok(full.pieces.slice(1).every((p) => contentLen(p.text) <= 48), 'rest cap at ' + JSON.stringify(text))
    for (let k = 0; k <= text.length; k++) {
      const prefix = text.slice(0, k)
      const pre = splitSpeech(prefix)
      calls++
      const ok = JSON.stringify(pre.pieces) === JSON.stringify(full.pieces.slice(0, pre.pieces.length))
      if (!ok) fails++
      assert.ok(ok, 'strict prefix fail at k=' + k + ' text=' + JSON.stringify(text) + ' pre=' + JSON.stringify(pre.pieces) + ' final=' + JSON.stringify(full.pieces))
      for (const p of pre.pieces) assert.equal(p.text, prefix.slice(p.start, p.end))
      assert.ok(pre.pieces.every((p) => p.text.trim() !== ''))
      // 非 final 前缀的已吐 pieces 也不能被同一前缀的 final=true 调用改写
      const preFinal = splitSpeech(prefix, { final: true })
      assert.deepEqual(pre.pieces, preFinal.pieces.slice(0, pre.pieces.length), 'nonfinal vs prefix-final at k=' + k + ' ' + JSON.stringify(text))
      if (prefix.trim()) assert.equal(preFinal.pieces.map((p) => p.text).join(''), prefix.trim())
    }
  }
  assert.equal(fails, 0)
  assert.ok(calls > 5000)
})
