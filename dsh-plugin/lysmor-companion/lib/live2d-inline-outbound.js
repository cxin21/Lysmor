/** Live2D 内联动作标记的正式出站变换层（DSH llm/stream waterfall）。
 *
 * 背景（审计 E3）：agent/assistant-stream 是 emit/void，监听器返回值会被宿主丢弃，
 * 不能修改 UI/历史。宿主正式提供的出站变换钩子是 llm/stream（@mode waterfall，见
 * @deepseek-ai/dsh-llm src/index.ts:76-78/1173-1178；preparedCall 同样经过
 * streamWithRegistration），监听器返回包装后的 AsyncIterable<StreamChunk>，在
 * agent-loop 消费之前生效，因此流式帧（assistant-stream）、持久化 assistant/message
 * 与历史都由同一份已剥离标记的 chunks 生成。
 *
 * 本模块只做纯 chunk 变换：文本 delta 经跨 chunk 状态机解析/剥离 ⟦m:…⟧，动作与拒绝
 * 只通过回调上报（不把原文写回可见文本）；block-end 的权威文本用已过滤文本重建；
 * 流终止前 flush 未闭合缓冲，避免尾部文本/拒绝计数丢失。
 *
 * 多 text block：StreamChunk 的 index 用于关联可交错的 block delta，因此每个 text
 * block index 持有独立的 parser/可见缓冲；交错到达的多个 text block 不会互相污染
 * 标记状态，block-end 只关闭并 flush 自己 index 的状态。
 */
import { createInlineParser, drainInlineFlush } from './live2d-inline.js'

export function createInlineOutboundTransform(options = {}) {
  const o = options && typeof options === 'object' ? options : {}
  const makeParser = () => (typeof o.createParser === 'function' ? o.createParser() : createInlineParser(o.parserOptions || {}))
  const onAction = typeof o.onAction === 'function' ? o.onAction : null
  const onRejected = typeof o.onRejected === 'function' ? o.onRejected : null
  const visibleByIndex = new Map()
  const states = new Map() // key(index|'default') -> { parser, deltaSeen }
  let currentTextIndex = null
  let ended = false

  function notify(actions, rejected) {
    if (Array.isArray(actions)) {
      for (const action of actions) { try { if (onAction) onAction(action) } catch { /* 回调失败不影响文本 */ } }
    }
    if (Array.isArray(rejected)) {
      for (const meta of rejected) { try { if (onRejected) onRejected(meta) } catch { /* ignore */ } }
    }
  }

  function keyFor(index) {
    if (Number.isInteger(index)) return index
    return currentTextIndex != null ? currentTextIndex : 'default'
  }

  function stateFor(key) {
    let st = states.get(key)
    if (!st) { st = { parser: makeParser(), deltaSeen: false }; states.set(key, st) }
    return st
  }

  function appendText(key, text) {
    if (!text) return
    visibleByIndex.set(key, (visibleByIndex.get(key) || '') + text)
  }

  function makeDelta(key, text) {
    return Number.isInteger(key) ? { type: 'text-delta', index: key, text } : { type: 'text-delta', text }
  }

  function flushState(key, out) {
    const st = states.get(key)
    if (!st) return
    const parser = st.parser
    const tail = drainInlineFlush(parser.flush())
    notify(tail.actions, tail.rejected)
    if (!tail.text) return
    appendText(key, tail.text)
    out.push(makeDelta(key, tail.text))
  }

  function finish() {
    if (ended) return []
    ended = true
    const out = []
    for (const key of Array.from(states.keys())) flushState(key, out)
    states.clear()
    return out
  }

  function push(chunk) {
    if (!chunk || typeof chunk !== 'object') return [chunk]
    if (chunk.type === 'text-delta') {
      if (typeof chunk.text !== 'string') return [chunk]
      if (Number.isInteger(chunk.index)) currentTextIndex = chunk.index
      const key = keyFor(chunk.index)
      const st = stateFor(key)
      st.deltaSeen = true
      const res = st.parser.feed(chunk.text)
      notify(res.actions, res.rejected)
      if (res.text) appendText(key, res.text)
      if (!res.text) return []
      return [Object.assign({}, chunk, { text: res.text })]
    }
    if (chunk.type === 'block-start') {
      if (chunk.blockType === 'text' && Number.isInteger(chunk.index)) {
        currentTextIndex = chunk.index
        stateFor(chunk.index)
      }
      return [chunk]
    }
    if (chunk.type === 'block-end') {
      const block = chunk.block && typeof chunk.block === 'object' ? chunk.block : null
      if (block && block.type === 'text') {
        const out = []
        const idx = Number.isInteger(chunk.index) ? chunk.index : currentTextIndex
        const key = idx != null ? idx : 'default'
        const st = states.get(key)
        if (st && st.deltaSeen) {
          // 该 index 的文本已经以 delta 流式经过 parser：flush 尾部后以累计过滤文本作为权威 block。
          flushState(key, out)
          states.delete(key)
          const full = visibleByIndex.get(key) || ''
          out.push(Object.assign({}, chunk, { block: Object.assign({}, block, { text: full }) }))
          return out
        }
        // 适配器只发权威 block-end、没有先发 delta：直接把 block.text 走同一解析器过滤。
        states.delete(key)
        const raw = typeof block.text === 'string' ? block.text : ''
        const parser = st ? st.parser : makeParser()
        const fed = parser.feed(raw)
        notify(fed.actions, fed.rejected)
        const tail = drainInlineFlush(parser.flush())
        notify(tail.actions, tail.rejected)
        const full = fed.text + tail.text
        if (idx != null) visibleByIndex.set(key, full)
        if (full && idx != null) out.push(makeDelta(key, full))
        out.push(Object.assign({}, chunk, { block: Object.assign({}, block, { text: full }) }))
        return out
      }
      return [chunk]
    }
    if (chunk.type === 'finish') {
      const out = finish()
      out.push(chunk)
      return out
    }
    return [chunk]
  }

  return {
    push,
    finish,
    pending() {
      let key = currentTextIndex
      if (key == null && states.size) key = Array.from(states.keys()).pop()
      const st = key != null ? states.get(key) : null
      return st ? st.parser.pending() : ''
    },
    visibleText(index) {
      const key = index == null ? (currentTextIndex != null ? currentTextIndex : 'default') : index
      return visibleByIndex.get(key) || ''
    },
  }
}

/** 包装 AsyncIterable<StreamChunk>：逐个变换，流结束（含无 finish chunk 的短路流）前 flush 尾部。 */
export async function* transformInlineOutboundStream(source, options = {}) {
  const transform = createInlineOutboundTransform(options)
  for await (const chunk of source) {
    for (const out of transform.push(chunk)) yield out
  }
  for (const out of transform.finish()) yield out
}
