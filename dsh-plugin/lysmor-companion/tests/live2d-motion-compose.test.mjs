import test from 'node:test'
import assert from 'node:assert/strict'
import { composeMotionText } from '../src/live2d-motion-compose.js'

test('composeMotionText：总长上限内 tail 必须完整保留，只压缩契约补偿与基础摘要', () => {
  const base = 'B'.repeat(2000)
  const comp = 'C'.repeat(1000)
  const tail = 'T'.repeat(500)
  const out = composeMotionText(base, { compText: comp, compIds: ['c1'], tailText: tail, tailIds: ['t1'] }, 1500)
  assert.equal(out.text.length, 1500)
  assert.equal(out.text.endsWith(tail), true, 'tail 必须完整保留在末尾')
  assert.equal(out.text.includes('…'), true, '被压缩的段必须带省略号')
  assert.deepEqual(out.truncated, { comp: true, tail: false, base: true })
  assert.deepEqual(out.entryIds, ['c1', 't1'])
  assert.equal(out.text.startsWith('B'.repeat(100)), true, 'base 保留首部')
})

test('composeMotionText：预算充足时四段原样拼接，不丢字', () => {
  const out = composeMotionText('base', { compText: 'comp', compIds: ['c'], tailText: 'tail', tailIds: ['t'] }, 1500)
  assert.equal(out.text, 'base\n\ncomp\n\ntail')
  assert.deepEqual(out.truncated, { comp: false, tail: false, base: false })
  assert.deepEqual(out.entryIds, ['c', 't'])
})

test('composeMotionText：无契约/尾提示时原样返回基础文本；tail 自身超上限时才裁剪 tail', () => {
  assert.deepEqual(composeMotionText('base', {}, 1500), { text: 'base', entryIds: [] })
  const out = composeMotionText('', { tailText: '0123456789ABC' }, 10)
  assert.equal(out.text, '0123456789')
  assert.deepEqual(out.truncated, { comp: false, tail: true, base: false })
  assert.equal(out.entryIds.length, 0)
})

test('composeMotionText：只有 tail 时基础摘要让位，tail 仍完整，长度不超 cap', () => {
  const tail = 'tail-phase'
  const out = composeMotionText('BASE-'.repeat(20), { tailText: tail, tailIds: ['t'] }, 30)
  assert.equal(out.text.length <= 30, true)
  assert.equal(out.text.endsWith('\n\n' + tail), true)
  assert.deepEqual(out.truncated, { comp: false, tail: false, base: true })
})
