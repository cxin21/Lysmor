import test from 'node:test'
import assert from 'node:assert/strict'
import { renderCallSpeech, extractExplicitSpeakable, stripUiOnlyForSpeech, CALL_SPEECH_FALLBACK } from '../src/turn/call-speech.js'

test('显式 speakable：JSON 字段 / 围栏 / 语音行优先于正文', () => {
  assert.equal(extractExplicitSpeakable('{"speakable":"改好了，周三下午三点。","canonical":"长文"}'), '改好了，周三下午三点。')
  assert.equal(extractExplicitSpeakable('```json\n{"speakable":"已经查到了。"}\n```'), '已经查到了。')
  const r1 = renderCallSpeech('语音：改好了，周三下午三点。\n\n完整结果：……', { maxChars: 96 })
  assert.equal(r1.speakable, '改好了，周三下午三点。')
  assert.equal(r1.source, 'explicit')
  const r2 = renderCallSpeech({ speakable: '好，我来看一下。', canonical: '很长的内容' })
  assert.equal(r2.speakable, '好，我来看一下。')
  assert.equal(r2.source, 'explicit')
})

test('长结果只取前 1–2 句，绝不整段照读', () => {
  const long = '已经查到了，周三下午三点有两个空位。第一家是林医生，第二家是陈医生。\n\n| 医生 | 时间 |\n|---|---|\n| 林医生 | 15:00 |\n\n补充说明：' + '很长的解释。'.repeat(30)
  const r = renderCallSpeech(long, { maxChars: 80 })
  assert.equal(r.source, 'extractive')
  assert.ok(r.speakable.includes('周三下午三点'))
  assert.ok(Array.from(r.speakable).length <= 80)
  assert.ok(r.speakable.length < long.length)
  assert.equal(r.truncated, true)
  assert.ok(!r.speakable.includes('|'))
})

test('Markdown 代码链接路径被清理，只保留可说文字', () => {
  const raw = '## 结果\n\n**已经处理好了**。详情见 [报告](https://example.com/a) 和 `C:\\work\\a.txt`。\n\n```js\nconsole.log(1)\n```'
  const r = renderCallSpeech(raw, { maxChars: 96 })
  assert.equal(r.source, 'extractive')
  assert.ok(r.speakable.startsWith('结果'))
  assert.ok(r.speakable.includes('已经处理好了'))
  assert.ok(!r.speakable.includes('console'))
  assert.ok(!r.speakable.includes('https'))
  assert.ok(!r.speakable.includes('C:'))
})

test('纯代码/纯 JSON 无可读内容走短模板，不读全文', () => {
  const code = '```python\nprint("hello")\n```'
  const r1 = renderCallSpeech(code)
  assert.equal(r1.speakable, CALL_SPEECH_FALLBACK)
  assert.equal(r1.source, 'fallback')
  assert.equal(r1.fallback, true)
  const r2 = renderCallSpeech('{"result":{"ok":true,"items":[1,2,3]}}')
  assert.equal(r2.source, 'fallback')
  assert.equal(r2.speakable, CALL_SPEECH_FALLBACK)
})

test('短自然回复完整保留，不额外加模板', () => {
  const r = renderCallSpeech('好呀，我这就去办。')
  assert.equal(r.speakable, '好呀，我这就去办。')
  assert.equal(r.source, 'extractive')
  assert.equal(r.fallback, false)
})

test('stripUiOnlyForSpeech 去掉 think/URL/围栏', () => {
  const s = stripUiOnlyForSpeech('<think>secret</think>\n好的。https://x.test/a\n```\nsecret()\n```')
  assert.ok(!s.includes('secret'))
  assert.ok(!s.includes('https'))
  assert.ok(s.includes('好的'))
})
