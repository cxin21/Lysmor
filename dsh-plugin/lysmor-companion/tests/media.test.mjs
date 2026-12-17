import test from 'node:test'
import assert from 'node:assert'
import { contentToBlocks, parseDataUrl } from '../src/media.js'

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const dataUrl = 'data:image/png;base64,' + PNG_1PX

test('media: 纯文本字符串 -> 单个 text 块', async () => {
  const blocks = await contentToBlocks('你好')
  assert.deepStrictEqual(blocks, [{ type: 'text', text: '你好' }])
})

test('media: 空内容 -> 空数组（不产生空 text 块）', async () => {
  assert.deepStrictEqual(await contentToBlocks(''), [])
  assert.deepStrictEqual(await contentToBlocks(null), [])
  assert.deepStrictEqual(await contentToBlocks([{ type: 'text', text: '' }]), [])
})

test('media: 文本 + 图片 -> 顺序保留，图片经 saveImages 换成 attachment 引用', async () => {
  let seen = null
  const blocks = await contentToBlocks([
    { type: 'text', text: '看看这个' },
    { type: 'image_url', image_url: { url: dataUrl } },
  ], {
    saveImages: async (parts) => {
      seen = parts
      return [{ attachmentId: 'att-1', mediaType: 'image/png', bytes: 70, width: 1, height: 1 }]
    },
  })
  assert.strictEqual(blocks.length, 2)
  assert.deepStrictEqual(blocks[0], { type: 'text', text: '看看这个' })
  assert.strictEqual(blocks[1].type, 'image')
  assert.strictEqual(blocks[1].attachment.attachmentId, 'att-1')
  assert.strictEqual(seen.length, 1, 'saveImages 应只收到一张图')
  assert.strictEqual(seen[0].mediaType, 'image/png')
  // 字节必须真的解码出来，而不是把 base64 当字符串塞进去
  assert.ok(seen[0].data instanceof Uint8Array)
  assert.strictEqual(seen[0].data.length, 70)
  assert.deepStrictEqual(Buffer.from(seen[0].data).subarray(0, 8), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
})

test('media: 只有图片时也能构造（视觉网关只用图）', async () => {
  const blocks = await contentToBlocks([{ type: 'image_url', image_url: { url: dataUrl } }], {
    saveImages: async () => [{ attachmentId: 'att-2' }],
  })
  assert.strictEqual(blocks.length, 1)
  assert.strictEqual(blocks[0].type, 'image')
})

test('media: 有图但没有 attachments 服务 -> 明确报错（不静默丢图）', async () => {
  await assert.rejects(
    () => contentToBlocks([{ type: 'image_url', image_url: { url: dataUrl } }], {}),
    /attachments 服务不可用/,
  )
})

test('media: 非 data URL 的图片被忽略，不崩、不误报', async () => {
  const blocks = await contentToBlocks([
    { type: 'text', text: '图在这儿' },
    { type: 'image_url', image_url: { url: 'https://example.com/a.png' } },
  ], { saveImages: async () => [] })
  assert.deepStrictEqual(blocks, [{ type: 'text', text: '图在这儿' }])
})

test('media: parseDataUrl 解析 mediaType 与 base64，非法输入返回 null', () => {
  assert.strictEqual(parseDataUrl({ image_url: { url: dataUrl } }).mediaType, 'image/png')
  assert.strictEqual(parseDataUrl({ image_url: { url: 'https://x/y.png' } }), null)
  assert.strictEqual(parseDataUrl({}), null)
  assert.strictEqual(parseDataUrl({ image_url: { url: 'data:image/jpeg;base64,' } }), null)
})
