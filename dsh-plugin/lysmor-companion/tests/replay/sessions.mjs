/** 会话日志读取（M0-3；设计 §0.2 / 附录 A）：只读、无副作用，供离线回放统计使用。
 *
 *  - 文件是多帧 zstd 拼接（一次 append 写一帧）。按 §0.2/附录 A 的魔数 28 b5 2f fd 切帧后逐帧解压。
 *    切帧仍是承重的：① 老版本 Node 的 zstdDecompressSync 只解第一帧（§0.2 踩过的坑）；
 *    ② 只有切帧才知道 frames 数；③ 末帧写到一半被杀时，逐帧容错还能保住前面所有完整帧。
 *  - 魔数还可能偶然出现在压缩载荷里（假帧头）：这样的段会被切成两半而都解不出来。
 *    **不合并自愈**——实测截断帧会被静默解成空串，合并只会把后续真帧吞掉而不报错（详见 decodeFrames 注释）：
 *    宁可少这一帧，也不拿半帧冒充一帧。
 *  - 不写文件、不联网；唯一失败模式是 Node 没有 zstd 能力时抛可读错误（见 requireZstd）。
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const SESSION_FILE = 'session.v4.jsonl.zstd'
// zstd 在 Node 22.15+ 才有；低于这个版本必须说清楚，不能静默返回空事件伪装成「没有会话」。
const MIN_NODE = '22.15'

/** 取 zlib 的 zstd 同步 API；缺失时抛带 Node 版本与最低要求的可读错误。 */
export function requireZstd() {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    const v = typeof process !== 'undefined' && process.version ? process.version : 'unknown'
    throw new Error('需要带 zstd 的 Node（zlib.zstdDecompressSync，Node >= ' + MIN_NODE + '）；当前 ' + v + ' 没有该 API')
  }
  return zlib
}

/** 按魔数切帧：返回帧起始下标（每个魔数位置；首帧前若有杂散前缀则从第一个魔数开始）。 */
export function frameStarts(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const starts = []
  let i = 0
  while ((i = b.indexOf(ZSTD_MAGIC, i)) !== -1) { starts.push(i); i += ZSTD_MAGIC.length }
  return starts
}

/**
 * 把一份 buffer 按魔数切帧并逐帧解压，返回 { texts, frames }。
 *
 * 严格按魔数切，不合并自愈：实测（Node v22.23.4）截断帧会被 zstdDecompressSync **静默解成空串**，
 * 所以「解不开就合并下一段再试」会把后续真帧吞掉而不报错 —— 那比少读一帧更危险。
 * 解成空串 / 抛错的段一律跳过（典型是写到一半被杀掉的末帧），前面完整帧照旧保留。
 * 已知残余风险：魔数偶然出现在压缩载荷里时，该帧会被切成两段而都读不出来（本机 274 个会话、
 * 8k+ 帧实测 0 次；真发生就是少一帧，不会静默算错）。
 */
export function decodeFrames(buf) {
  const z = requireZstd()
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf)
  const starts = frameStarts(b)
  const texts = []
  for (let k = 0; k < starts.length; k++) {
    const s = starts[k]
    const e = k + 1 < starts.length ? starts[k + 1] : b.length
    let text
    try {
      text = z.zstdDecompressSync(b.subarray(s, e)).toString('utf8')
    } catch {
      // 解不开只有两种：写到一半的末帧，或魔数偶然出现在载荷里（假帧头）。跳过这一段，
      // 不拿半帧冒充一帧；也不往上抛，否则一个残帧会让整份会话读不出来。
      continue
    }
    if (!text) continue // 残帧：不能当成一帧空数据
    texts.push(text)
  }
  return { texts, frames: texts.length }
}

/**
 * 读会话文件：读文件 → 切帧 → 逐帧解压 → 按行 JSON.parse（坏行跳过并计数）。
 * 返回 { events, frames, badLines }；文件不是 zstd（没有魔数）时按未压缩 JSONL 读（frames: 0）。
 */
export function decodeSessionFile(filePath) {
  const buf = fs.readFileSync(filePath)
  let texts
  let frames
  const starts = frameStarts(buf)
  if (starts.length) {
    const r = decodeFrames(buf)
    texts = r.texts
    frames = r.frames
  } else {
    texts = [buf.toString('utf8')]
    frames = 0
  }
  const events = []
  let badLines = 0
  for (const text of texts) {
    for (const raw of text.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line))
      } catch {
        badLines += 1
      }
    }
  }
  // 会话 id：优先取 header（type:'session' 的 id），没有就退到目录名（每个会话一个目录，正是 sessionId）。
  // 必须带出来：多个会话在墙钟上并发交错，summarize 要靠它分组，否则 turn 会被跨会话配错。
  const header = events.find((e) => e && e.type === 'session' && typeof e.id === 'string' && e.id)
  const sessionId = header ? header.id : path.basename(path.dirname(path.resolve(filePath)))
  return { events, frames, badLines, sessionId }
}

/** callId 的两种落地形状：工具调用在 data.callId，工具结果在 data.message.toolCallId（§0.2 明确）。
 *  另顺带兼容 data.message.source.callId（实测 tool/result 里也有）与 data.message.callId。
 */
function readCallId(d) {
  if (!d || typeof d !== 'object') return null
  const msg = d.message && typeof d.message === 'object' ? d.message : null
  const src = msg && msg.source && typeof msg.source === 'object' ? msg.source : null
  const cand = [d.callId, msg && msg.toolCallId, src && src.callId, msg && msg.callId]
  for (const v of cand) if (typeof v === 'string' && v) return v
  return null
}

/** 把 session 事件映射成 stats.summarize 需要的形状。
 *  只保留回放关心的 5 类事件；其余（message/request/sandbox…）直接丢弃。
 *  输出：{ type, time, seq?, session?, turn?, step?, callId?, name?, reason? }（原始字段，不做聚合）。
 *  seq 必须带出来：同一毫秒可能有多条事件，stats.summarize 靠 seq 作第二排序键（L-1）。
 *
 *  session 必须带：summarize 按它分组配对 turn。取值优先级 = 事件自带的会话号 > options.sessionId
 *  （decodeSessionFile 给的文件级 sessionId，通常是 header id 或目录名）。
 */
export function normalize(events, options) {
  const o = options || {}
  const fallback = typeof o.sessionId === 'string' && o.sessionId ? o.sessionId : ''
  const out = []
  for (const e of Array.isArray(events) ? events : []) {
    if (!e || typeof e !== 'object' || typeof e.type !== 'string') continue
    const time = Number(e.time)
    if (!Number.isFinite(time)) continue
    const d = e.data && typeof e.data === 'object' ? e.data : {}
    const base = { type: e.type, time }
    if (e.seq != null && Number.isFinite(Number(e.seq))) base.seq = Number(e.seq)
    const sid = typeof e.session === 'string' && e.session ? e.session : fallback
    if (sid) base.session = sid
    if (Number.isFinite(Number(d.turn))) base.turn = Number(d.turn)
    if (Number.isFinite(Number(d.step))) base.step = Number(d.step)
    switch (e.type) {
      case 'turn/start':
      case 'step/start':
        out.push(base)
        break
      case 'turn/end': {
        const kind = d.reason && typeof d.reason === 'object' ? d.reason.kind : undefined
        base.reason = typeof kind === 'string' && kind ? kind : 'unknown'
        out.push(base)
        break
      }
      case 'tool/call': {
        const callId = readCallId(d)
        if (callId) base.callId = callId
        if (typeof d.name === 'string') base.name = d.name
        out.push(base)
        break
      }
      case 'tool/result': {
        const callId = readCallId(d)
        if (callId) base.callId = callId
        out.push(base)
        break
      }
      default: break
    }
  }
  return out
}

/** 列出 <dir> 下每个会话子目录里的 session.v4.jsonl.zstd，按文件 mtime 倒序
 *  （同 mtime 按路径升序定序，保证可复现）。目录不存在/不可读 → 返回 []（调用方走 skipped）；
 *  单个子目录没有这个文件就跳过。
 */
export function collectSessionFiles(dir) {
  const root = typeof dir === 'string' ? dir : ''
  if (!root) return []
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch { return [] }
  const found = []
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const file = path.join(root, ent.name, SESSION_FILE)
    let stat
    try { stat = fs.statSync(file) } catch { continue }
    if (stat.isFile()) found.push({ file, mtimeMs: stat.mtimeMs })
  }
  found.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  return found.map((x) => x.file)
}

export { ZSTD_MAGIC, SESSION_FILE, MIN_NODE }
