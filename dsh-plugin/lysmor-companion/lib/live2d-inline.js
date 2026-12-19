/**
 * Live2D inline action markers: pure streaming parser / stripper.
 *
 * Syntax (design §7.5): `⟦m: <command> [key=value ...]⟧`, escaped literal opener
 * `⟦⟦m:` renders as visible `⟦m:`. Markers are host-gated: this module only
 * parses/strips; callers decide whether inline markers are enabled.
 *
 * Safety:
 *  - Recognized (valid + invalid) markers never appear in the visible text.
 *    Invalid markers are dropped silently and reported through metadata only:
 *    `{code, length?}` (never the raw marker/body text).
 *  - A single marker may occupy at most MAX_MARKER_BYTES UTF-8 bytes including
 *    both delimiters (⟦m: is 5 bytes, ⟧ is 3 bytes, so inner <= 248 bytes).
 *    Once the bound is exceeded the remaining marker bytes are dropped up to
 *    the closing delimiter (or until timeout/flush).
 *  - An unclosed recognized marker is dropped after timeoutMs (checked on
 *    feed/flush with injected now); `flush()` drops any still-open marker and
 *    emits safe partial-prefix text unchanged.
 *
 * This file is intentionally dependency-free (browser/Node).
 */

export const INLINE_COMMANDS = Object.freeze([
  'think', 'nod', 'shake', 'tilt', 'lookLeft', 'lookRight', 'smile', 'wave', 'heart', 'camera', 'stage', 'stop',
])

export const INLINE_PARAMS = Object.freeze(['amp', 'preset', 'zoom', 'x', 'y', 'scale', 'durationMs'])

export const INLINE_PRESETS = Object.freeze(['face', 'bust', 'half', 'full'])

export const MAX_MARKER_BYTES = 256

/** Bytes occupied by the marker frame itself: `⟦`(3) + `m`(1) + `:`(1) + `⟧`(3). */
export const INLINE_MARKER_OVERHEAD_BYTES = 8
export const MAX_MARKER_INNER_BYTES = MAX_MARKER_BYTES - INLINE_MARKER_OVERHEAD_BYTES

/** Inclusive numeric ranges for inline marker parameters. */
export const INLINE_PARAM_RANGES = Object.freeze({
  amp: Object.freeze([0, 1]),
  zoom: Object.freeze([0.6, 2.2]),
  x: Object.freeze([-1, 1]),
  y: Object.freeze([-1, 1]),
  scale: Object.freeze([0.6, 1.6]),
  durationMs: Object.freeze([0, 8000]),
})

const COMMAND_SET = new Set(INLINE_COMMANDS)
const PARAM_SET = new Set(INLINE_PARAMS)
const PRESET_SET = new Set(INLINE_PRESETS)
const NUMERIC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
const OPEN = '⟦m:'
const ESCAPED_OPEN = '⟦⟦m:'
const CLOSE = '⟧'
const HOLD_PREFIXES = [OPEN, ESCAPED_OPEN]

/** UTF-8 byte length of a string without requiring Buffer/TextEncoder. */
export function utf8ByteLength(value) {
  const str = typeof value === 'string' ? value : String(value == null ? '' : value)
  let bytes = 0
  for (const ch of str) {
    const cp = ch.codePointAt(0)
    if (cp <= 0x7f) bytes += 1
    else if (cp <= 0x7ff) bytes += 2
    else if (cp <= 0xffff) bytes += 3
    else bytes += 4
  }
  return bytes
}

function fail(code, reason) {
  return { ok: false, code, reason }
}

/**
 * Parse the content of one inline marker (everything after `⟦m:`, before `⟧`).
 * Also tolerates being handed `m: <...>` or the full `⟦m: <...>⟧` marker.
 * Never echoes raw input in `reason`.
 *
 * @returns {{ok:true,command:string,params:object}|{ok:false,code:string,reason:string}}
 */
export function parseInlineMarker(inner) {
  if (typeof inner !== 'string') return fail('MALFORMED', 'marker content must be a string')
  let s = inner.trim()
  if (s.startsWith('⟦') && s.endsWith('⟧')) s = s.slice(1, -1).trim()
  if (s.startsWith('m:')) s = s.slice(2).trim()
  if (!s) return fail('EMPTY', 'marker is empty')
  const tokens = s.split(/\s+/u)
  const command = tokens[0]
  if (!COMMAND_SET.has(command)) return fail('UNKNOWN_COMMAND', 'unknown inline command')
  const params = {}
  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]
    const eq = token.indexOf('=')
    if (eq <= 0 || eq === token.length - 1 || token.indexOf('=', eq + 1) !== -1) {
      return fail('MALFORMED', 'parameters must be key=value tokens')
    }
    const key = token.slice(0, eq)
    const raw = token.slice(eq + 1)
    if (!PARAM_SET.has(key)) return fail('UNKNOWN_PARAM', 'parameter is not allowed')
    if (Object.prototype.hasOwnProperty.call(params, key)) return fail('DUPLICATE_PARAM', 'parameter is repeated')
    if (key === 'preset') {
      const preset = raw.toLowerCase()
      if (!PRESET_SET.has(preset)) return fail('INVALID_VALUE', 'preset is not allowed')
      params.preset = preset
      continue
    }
    if (!NUMERIC_RE.test(raw)) return fail('INVALID_VALUE', 'parameter must be a finite number')
    let n = Number(raw)
    if (!Number.isFinite(n)) return fail('INVALID_VALUE', 'parameter must be a finite number')
    const range = INLINE_PARAM_RANGES[key]
    if (n < range[0] || n > range[1]) return fail('OUT_OF_RANGE', 'parameter is outside its allowed range')
    if (n === 0) n = 0 // normalize -0
    params[key] = n
  }
  return { ok: true, command, params }
}

/**
 * Create a stateful streaming parser. `feed(chunk)` returns ONLY visible-safe
 * text plus metadata for this chunk; actions/rejected arrays are per-call.
 * `pending()` returns the currently buffered unresolved text (string).
 * `flush()` emits safe partial-prefix text and drops/rejects an open marker;
 * after flush the parser is reusable.
 */
export function createInlineParser(options = {}) {
  const opt = options && typeof options === 'object' ? options : {}
  const limitBytes = typeof opt.maxBytes === 'number' && Number.isFinite(opt.maxBytes) && opt.maxBytes > 0
    ? Math.floor(opt.maxBytes)
    : MAX_MARKER_BYTES
  const timeoutMs = typeof opt.timeoutMs === 'number' && Number.isFinite(opt.timeoutMs) && opt.timeoutMs >= 0
    ? opt.timeoutMs
    : 250
  const clock = typeof opt.now === 'function' ? opt.now : () => Date.now()
  const onAction = typeof opt.onAction === 'function' ? opt.onAction : null
  const onRejected = typeof opt.onRejected === 'function' ? opt.onRejected : null

  let mode = 'text' // 'text' | 'marker' | 'overflow' (dropping an already-rejected overlong marker)
  let pendingBuf = ''
  let markerStart = null

  function readNow() {
    try {
      const v = Number(clock())
      return Number.isFinite(v) ? v : Date.now()
    } catch {
      return Date.now()
    }
  }

  function markerLength(inner) {
    return INLINE_MARKER_OVERHEAD_BYTES + utf8ByteLength(inner)
  }

  function emitRejected(list, code, length) {
    const meta = { code }
    if (typeof length === 'number' && Number.isFinite(length)) meta.length = length
    list.push(meta)
    if (onRejected) onRejected(meta)
  }

  function emitAction(out, parsed) {
    const action = { command: parsed.command, params: parsed.params }
    out.actions.push(action)
    if (onAction) onAction(action)
  }

  // Consume text-mode pendingBuf. Stops when pendingBuf is exhausted (mode
  // stays 'text') or when a marker opener is recognized (mode becomes 'marker',
  // leaving the inner content in pendingBuf for drain()).
  function consumeText(out) {
    while (pendingBuf.length > 0) {
      if (pendingBuf[0] !== '⟦') {
        const idx = pendingBuf.indexOf('⟦')
        if (idx < 0) {
          out.text += pendingBuf
          pendingBuf = ''
          return
        }
        out.text += pendingBuf.slice(0, idx)
        pendingBuf = pendingBuf.slice(idx)
        continue
      }
      if (pendingBuf.startsWith(OPEN)) {
        pendingBuf = pendingBuf.slice(OPEN.length)
        mode = 'marker'
        markerStart = readNow()
        return
      }
      if (pendingBuf.startsWith(ESCAPED_OPEN)) {
        // `⟦⟦m:` -> literal `⟦m:`; consuming both opening brackets leaves `m:`
        // to be emitted as ordinary text by the next loop iteration.
        out.text += '⟦'
        pendingBuf = pendingBuf.slice(2)
        continue
      }
      if (HOLD_PREFIXES.some((p) => p.startsWith(pendingBuf))) return // wait for more chunks
      out.text += '⟦'
      pendingBuf = pendingBuf.slice(1)
    }
  }

  function drain(out) {
    for (;;) {
      if (mode === 'text') {
        consumeText(out)
        if (mode === 'text') return
        continue
      }
      if (mode === 'overflow') return
      // mode === 'marker'
      const idx = pendingBuf.indexOf(CLOSE)
      if (idx < 0) {
        const total = markerLength(pendingBuf)
        if (total > limitBytes) {
          emitRejected(out.rejected, 'TOO_LONG', total)
          pendingBuf = ''
          markerStart = null
          mode = 'overflow'
        }
        return
      }
      const inner = pendingBuf.slice(0, idx)
      const total = markerLength(inner)
      pendingBuf = pendingBuf.slice(idx + CLOSE.length)
      mode = 'text'
      markerStart = null
      if (total > limitBytes) {
        emitRejected(out.rejected, 'TOO_LONG', total)
        continue
      }
      const parsed = parseInlineMarker(inner)
      if (parsed.ok) emitAction(out, parsed)
      else emitRejected(out.rejected, parsed.code, total)
    }
  }

  function feed(chunk = '') {
    if (typeof chunk !== 'string') throw new TypeError('inline parser feed(chunk) expects a string')
    const out = { text: '', actions: [], rejected: [] }

    if (mode === 'marker' && markerStart !== null && (readNow() - markerStart) >= timeoutMs) {
      emitRejected(out.rejected, 'TIMEOUT', markerLength(pendingBuf))
      pendingBuf = ''
      mode = 'text'
      markerStart = null
      // The delimiter that was meant to close the timed-out marker must not
      // leak into visible text.
      if (chunk.startsWith(CLOSE)) chunk = chunk.slice(CLOSE.length)
    }

    if (mode === 'overflow') {
      const idx = chunk.indexOf(CLOSE)
      if (idx < 0) return out
      mode = 'text'
      pendingBuf = chunk.slice(idx + CLOSE.length)
    } else {
      pendingBuf += chunk
    }
    drain(out)
    return out
  }

  function flush() {
    const out = { text: '', rejected: [] }
    if (mode === 'marker') {
      const elapsed = markerStart === null ? 0 : (readNow() - markerStart)
      const code = elapsed >= timeoutMs ? 'TIMEOUT' : 'UNCLOSED'
      emitRejected(out.rejected, code, markerLength(pendingBuf))
      pendingBuf = ''
      mode = 'text'
      markerStart = null
    } else if (mode === 'overflow') {
      pendingBuf = ''
      mode = 'text'
      markerStart = null
    } else if (pendingBuf) {
      out.text += pendingBuf
      pendingBuf = ''
    }
    return out
  }

  function pending() {
    if (mode === 'overflow') return ''
    return mode === 'marker' ? OPEN + pendingBuf : pendingBuf
  }

  return { feed, flush, pending }
}

/**
 * Convenience one-shot strip: valid and invalid markers removed, escaped
 * `⟦⟦m:` rendered as literal `⟦m:`. Does not expose actions/rejections.
 */
export function stripInlineMarkers(text) {
  const parser = createInlineParser()
  const input = text == null ? '' : String(text)
  const first = parser.feed(input)
  const rest = parser.flush()
  return first.text + rest.text
}

/** P5 尾部 flush 归一化：保留文本/动作/拒绝记录，供 end 帧统一消费（不丢 UNCLOSED/TIMEOUT 等拒绝计数）。 */
export function drainInlineFlush(tail) {
  const t = tail && typeof tail === 'object' ? tail : {}
  return {
    text: typeof t.text === 'string' ? t.text : '',
    actions: Array.isArray(t.actions) ? t.actions.slice() : [],
    rejected: Array.isArray(t.rejected) ? t.rejected.slice() : [],
  }
}
