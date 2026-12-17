/** P1 流式朗读的句切分纯函数回归：首句门槛、后续门槛、代码块丢弃、无标点强制切、flush 不吞字。 */
import test from 'node:test'
import assert from 'node:assert'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const voiceEntry = path.join(here, '..', 'src', 'voice.js')

test('createSpeechSplitter：首句攒够门槛才出声，flush 收尾不吞字', async () => {
  const { createSpeechSplitter } = await import(pathToFileURL(voiceEntry).href)
  const sp = createSpeechSplitter()
  assert.deepEqual(sp.push('你好呀。'), [], '首句 4 字 < 门槛：先不出声，等更多文本或 flush')
  const got = sp.push('我在这儿等你回来呢。')
  assert.equal(got.length, 1, '攒够门槛后一次给出完整句')
  assert.ok(got[0].indexOf('你好呀') === 0)
  assert.ok(got[0].indexOf('等你回来') > 0)
  assert.deepEqual(sp.push('这句没有标点'), [], '没有句末标点不切')
  assert.deepEqual(sp.flush(), ['这句没有标点'], 'flush 把剩余文本作为最后一句吐出')
  assert.deepEqual(sp.flush(), [], 'flush 之后不重复吐')
})

test('createSpeechSplitter：后续句子按 minRest 门槛合并，不吐碎片', async () => {
  const { createSpeechSplitter } = await import(pathToFileURL(voiceEntry).href)
  const sp = createSpeechSplitter({ minFirst: 2, minRest: 8, maxRest: 80 })
  assert.deepEqual(sp.push('好。'), ['好。'], '首句门槛调小后立刻出声')
  assert.deepEqual(sp.push('走。'), [], '后续碎片不足门槛：和下一句合并')
  const got = sp.push('我们现在去吃饭吧。')
  assert.equal(got.length, 1)
  assert.equal(got[0], '走。我们现在去吃饭吧。')
})

test('createSpeechSplitter：``` 代码块整段丢弃（含跨增量拆开的围栏）', async () => {
  const { createSpeechSplitter } = await import(pathToFileURL(voiceEntry).href)
  const sp = createSpeechSplitter({ minFirst: 4, minRest: 4 })
  const a = sp.push('先说结论。```js')
  assert.deepEqual(a, ['先说结论。'], '围栏前的正常句子照常出声')
  assert.deepEqual(sp.push('const a = 1'), [], '代码块内容不朗读')
  assert.deepEqual(sp.push('`'), [], '半个围栏也不泄露')
  assert.deepEqual(sp.push('``'), [], '围栏补齐前不输出')
  const b = sp.push('后面正常。')
  assert.equal(b.length, 1)
  assert.equal(b[0], '后面正常。')
  assert.ok(b[0].indexOf('const') < 0, '代码块内容不得进入朗读文本')
})

test('createSpeechSplitter：无标点长句强制切，拼回来不丢字', async () => {
  const { createSpeechSplitter } = await import(pathToFileURL(voiceEntry).href)
  const src = '没有标点的一句话'.repeat(20)
  const sp = createSpeechSplitter({ minFirst: 10, maxFirst: 40, minRest: 10, maxRest: 60 })
  const out = sp.push(src).concat(sp.flush())
  assert.ok(out.length > 1, '超长无标点必须强制切，不能攒成一整段')
  assert.ok(out.every((s) => s.length <= 60), '每块不超过 maxRest')
  assert.equal(out.join(''), src, '拼回来必须与原文逐字一致（不吞字）')
})

test('createSpeechSplitter：英文句点后接空白才断句；缩写/小数不误切', async () => {
  const { createSpeechSplitter, splitSpeechChunks } = await import(pathToFileURL(voiceEntry).href)
  const got = splitSpeechChunks('Hello world. Next one here.', { minFirst: 10 })
  assert.deepEqual(got, ['Hello world.', 'Next one here.'])
  const sp = createSpeechSplitter({ minFirst: 4, minRest: 4 })
  assert.deepEqual(sp.push('Pi is 3.'), [], '小数/句尾点的下一位还不是空白：不切')
  assert.deepEqual(sp.push('14 exactly. '), ['Pi is 3.14 exactly.'])
})

test('createSpeechSplitter：maxChars 总量上限真的生效', async () => {
  const { splitSpeechChunks } = await import(pathToFileURL(voiceEntry).href)
  const text = '第一句很长。第二句也很长。第三句还是长。'
  const got = splitSpeechChunks(text, { minFirst: 4, minRest: 4, maxChars: 10 })
  assert.ok(got.length >= 1)
  assert.ok(got.join('').length <= 10, '超过 maxChars 之后不再出声')
})
