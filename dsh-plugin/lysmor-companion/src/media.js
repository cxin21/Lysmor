// OpenAI 兼容内容 -> 宿主 Message content blocks。
// 宿主不允许自造图片块：图片必须先经 attachments 服务入库，换成 ImageAttachmentRef。
// 抽成独立模块是为了能被 tests/ 直接测（index.js 里的闭包依赖 cordis ctx，测不到）。
export function parseDataUrl(part) {
  const u = String((part && part.image_url && part.image_url.url) || '')
  const m = /^data:([^;,]+);base64,([\s\S]+)$/.exec(u)
  return m ? { mediaType: m[1], base64: m[2] } : null
}

/**
 * @param content OpenAI messages[].content（string 或 parts 数组）
 * @param opts.saveImages async (parts: {data: Uint8Array, mediaType, name}[]) => ImageAttachmentRef[]
 * @returns host content blocks: {type:'text'} | {type:'image', attachment}
 */
export async function contentToBlocks(content, opts = {}) {
  const saveImages = opts.saveImages
  if (!Array.isArray(content)) {
    const t = String(content == null ? '' : content)
    return t ? [{ type: 'text', text: t }] : []
  }
  const images = []
  const out = []
  for (const b of content) {
    if (!b) continue
    if (b.type === 'text') { const t = String(b.text || ''); if (t) out.push({ type: 'text', text: t }); continue }
    if (b.type === 'image_url') {
      const d = parseDataUrl(b)
      if (d) { images.push(d); out.push({ type: '__image__', index: images.length - 1 }) }
      continue
    }
  }
  if (images.length) {
    if (typeof saveImages !== 'function') throw new Error('宿主 attachments 服务不可用，无法把图片送入模型')
    const refs = await saveImages(images.map((d, i) => ({
      data: new Uint8Array(Buffer.from(d.base64, 'base64')),
      mediaType: d.mediaType,
      name: 'lysmor-' + (i + 1),
    })))
    for (const blk of out) {
      if (blk.type === '__image__') {
        blk.type = 'image'
        blk.attachment = refs[blk.index]
        delete blk.index
      }
    }
  }
  return out.filter((b) => (b.type === 'text' && b.text) || b.type === 'image')
}
