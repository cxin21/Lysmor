#!/usr/bin/env node
/** 离线回放基线（M0-3；设计 §0.2 / §0.3 / §0.5 尺子 1 的可执行入口）：只读会话日志，仅在 --write-manifest 时写清单文件。
 *
 *  用法：
 *    node tests/replay/baseline.mjs --dir <sessions-root> [--limit 120] [--seed 1] [--write-manifest <file>]
 *    node tests/replay/baseline.mjs --manifest <file> [--seed 1]
 *    --dir             会话根目录（其下每个子目录一份 session.v4.jsonl.zstd）；省略时用 LYSMOR_SESSION_DIR，
 *                      再省略用 <home>/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--
 *    --limit           取最近多少个会话（按文件 mtime 倒序），默认 120（§0.2 的样本量）；--manifest 模式下忽略
 *    --seed            随机到达点种子，默认 1；同 seed 两次运行必须逐位一致
 *    --manifest <file> 封样清单 JSON {createdAt, files:[{path, sha256, mtimeMs?}]}：只读清单列出的文件，
 *                      逐个校验 sha256；不匹配 / 读不到 → 原因打印到 stderr 并 exit 2（不静默降级）。
 *                      清单里的相对路径按清单所在目录解析。
 *    --write-manifest <file>
 *                      按当前 --dir/--limit 的选择生成封样清单（每文件 sha256 + mtimeMs），然后照常跑本次统计；
 *                      本次输出与随后 --manifest 同一清单的输出逐字节一致（同一封样）。
 *                      清单里的 path 写成**相对清单所在目录**的路径（跨机 / 进 CI 可搬）；同一盘符内才有相对
 *                      路径可言，Windows 跨盘符（会话在 C:、清单在 D:）时退回绝对路径并把 pathBase 标成
 *                      'absolute' + 在 stderr 提示 —— 宁可如实标出来，也不写一条假相对路径。
 *
 *  样本可变性（high-2）：默认目录是**活的**（新会话会不断改变「最近 120 个」的集合，实测同目录两次运行
 *  之间 turns 会漂移）。CI 必须用 --manifest 冻结样本：先 --write-manifest 落一份清单并入库，之后只按清单跑。
 *  输出的 manifestSha = 清单文件内容的 sha256，可判定两次运行是否同一封样；未封样时输出 frozen:false + warning。
 *
 *  CI 友好：目录不存在 → 打印 { skipped: true, reason: 'no sessions dir' } 并 exit 0（不是失败）。
 *  输出：单份 JSON（会话数/事件数/帧数 + §0.3 全部指标 + manifestSha/sampleWindow/seedDistribution）。
 *  §0.3 字段对应关系见 tests/replay/stats.mjs 头部注释与 tests/replay/README.md。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { collectSessionFiles, decodeSessionFile, normalize } from './sessions.mjs'
import { seedDistribution, summarize } from './stats.mjs'

const DEFAULT_LIMIT = 120
const DEFAULT_SEED = 1
const DEFAULT_DIR = path.join(os.homedir(), '.dsh', 'sessions', '--D-DSH-PLUGIN-Lysmor--')
const MANIFEST_VERSION = 2
const LIVE_WARNING = '样本来自活动会话目录（默认目录是活的，新会话会改变最近 120 个的集合）；CI 必须用 --manifest 冻结样本（--write-manifest 生成清单）。'

function usageError(msg) {
  const err = new Error(msg)
  err.exitCode = 1
  return err
}

/** 封样校验类错误一律 exit 2：样本变了就该失败，不能悄悄少读几个文件。 */
function manifestError(msg) {
  const err = new Error(msg)
  err.exitCode = 2
  return err
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function parseArgs(argv) {
  const args = { dir: '', limit: DEFAULT_LIMIT, seed: DEFAULT_SEED, manifest: '', writeManifest: '' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      const v = argv[i + 1]
      if (v == null || v.startsWith('--')) throw usageError(a + ' 需要一个值')
      i += 1
      return v
    }
    if (a === '--dir') args.dir = next()
    else if (a === '--limit') args.limit = Number(next())
    else if (a === '--seed') args.seed = Number(next())
    else if (a === '--manifest') args.manifest = next()
    else if (a === '--write-manifest') args.writeManifest = next()
    else if (a === '--help' || a === '-h') args.help = true
    else throw usageError('未知参数: ' + a)
  }
  if (args.manifest && args.writeManifest) throw usageError('--manifest 与 --write-manifest 不能同时给')
  if (!Number.isFinite(args.limit) || args.limit < 1) throw usageError('--limit 必须是 >= 1 的整数')
  args.limit = Math.floor(args.limit)
  if (!Number.isFinite(args.seed)) throw usageError('--seed 必须是数字')
  return args
}

/** 读清单：返回 { path, sha, createdAt, entries:[{ file, sha256, mtimeMs }] }；任何形状错误都按 exit 2 处理。 */
function loadManifest(file) {
  const abs = path.resolve(file)
  let raw
  try { raw = fs.readFileSync(abs) } catch (err) { throw manifestError('读不到 manifest ' + abs + ': ' + err.message) }
  const sha = sha256(raw)
  let parsed
  try { parsed = JSON.parse(raw.toString('utf8')) } catch (err) { throw manifestError('manifest 不是合法 JSON: ' + err.message) }
  if (!parsed || !Array.isArray(parsed.files) || !parsed.files.length) throw manifestError('manifest.files 必须是非空数组')
  const base = path.dirname(abs)
  const entries = parsed.files.map((entry, i) => {
    if (!entry || typeof entry.path !== 'string' || !entry.path) throw manifestError('manifest.files[' + i + '].path 缺失')
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-fA-F]{64}$/.test(entry.sha256)) {
      throw manifestError('manifest.files[' + i + '].sha256 必须是 64 位十六进制')
    }
    const file = path.isAbsolute(entry.path) ? entry.path : path.resolve(base, entry.path)
    const mtimeMs = entry.mtimeMs != null && Number.isFinite(Number(entry.mtimeMs)) ? Number(entry.mtimeMs) : null
    return { file, sha256: entry.sha256.toLowerCase(), mtimeMs }
  })
  return { path: abs, sha, createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null, entries }
}

/** 按清单逐个读文件并校验 sha256；不匹配或读不到直接抛 exit 2，绝不跳过。 */
function verifyManifestFiles(entries) {
  const selected = []
  for (const entry of entries) {
    let buf
    try { buf = fs.readFileSync(entry.file) } catch (err) { throw manifestError('manifest 列出的文件读不到 ' + entry.file + ': ' + err.message) }
    const got = sha256(buf)
    if (got !== entry.sha256) {
      throw manifestError('sha256 不匹配 ' + entry.file + ': manifest=' + entry.sha256 + ' 实际=' + got)
    }
    let mtimeMs = entry.mtimeMs
    if (mtimeMs == null) {
      try { mtimeMs = fs.statSync(entry.file).mtimeMs } catch { mtimeMs = 0 }
    }
    selected.push({ file: entry.file, mtimeMs: Math.round(mtimeMs) })
  }
  return selected
}

/** 由当前选择（selected）生成清单文本：path 写成**相对清单所在目录**的路径（跨机 / 进 CI 可搬），
 *  mtimeMs 取整保留（封样窗口要靠它），sha256 按文件内容现算。
 *  同一盘符内才有相对路径可言：Windows 跨盘符（会话在 C:、清单在 D:）时退回绝对路径并把 pathBase 标成
 *  'absolute'，由调用方在 stderr 提示 —— 这笔信息必须显式写出来，不能靠猜。
 */
function buildManifestText(selected, dir, args, manifestFile) {
  const manifestDir = path.dirname(path.resolve(manifestFile))
  const toPosix = (p) => p.split(path.sep).join('/')
  const resolved = selected.map((s) => {
    const abs = path.resolve(s.file)
    return { abs, rel: path.relative(manifestDir, abs), mtimeMs: Math.round(s.mtimeMs) }
  })
  const portable = resolved.every((r) => r.rel && !path.isAbsolute(r.rel))
  const files = resolved.map((r) => ({
    path: toPosix(portable ? r.rel : r.abs),
    sha256: sha256(fs.readFileSync(r.abs)),
    mtimeMs: r.mtimeMs,
  }))
  const sourceRel = path.relative(manifestDir, path.resolve(dir))
  const sourcePortable = portable && sourceRel && !path.isAbsolute(sourceRel)
  const payload = {
    version: MANIFEST_VERSION,
    createdAt: new Date().toISOString(),
    // pathBase 说明 files[].path 以什么为基准：清单所在目录（可搬）还是绝对路径（跨盘符，不可搬）
    pathBase: portable ? 'manifest-dir' : 'absolute',
    sourceDir: sourcePortable ? toPosix(sourceRel) : toPosix(path.resolve(dir)),
    limit: args.limit,
    files,
  }
  return { text: JSON.stringify(payload, null, 2) + '\n', pathBase: payload.pathBase }
}

/** 样本窗口：文件数与 mtime 范围（ISO 字符串），用来判断两次运行覆盖的是不是同一段时间。 */
function sampleWindow(selected) {
  const mtimes = selected.map((s) => s.mtimeMs).filter((v) => Number.isFinite(v))
  const from = mtimes.length ? Math.min.apply(null, mtimes) : null
  const to = mtimes.length ? Math.max.apply(null, mtimes) : null
  return {
    files: selected.length,
    from: from == null ? null : new Date(from).toISOString(),
    to: to == null ? null : new Date(to).toISOString(),
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    process.stdout.write('用法: node tests/replay/baseline.mjs --dir <sessions-root> [--limit 120] [--seed 1] [--write-manifest <file>]\n')
    process.stdout.write('      node tests/replay/baseline.mjs --manifest <file> [--seed 1]\n')
    return 0
  }
  const dir = args.dir || process.env.LYSMOR_SESSION_DIR || DEFAULT_DIR
  let selected
  let frozen = null // { path, sha, createdAt }

  if (args.manifest) {
    // 封样模式：只读清单列出的文件（不扫目录、不看 --limit），逐个校验 sha256。
    const m = loadManifest(args.manifest)
    selected = verifyManifestFiles(m.entries)
    frozen = { path: m.path, sha: m.sha, createdAt: m.createdAt }
  } else {
    const files = collectSessionFiles(dir)
    if (!files.length) {
      process.stdout.write(JSON.stringify({ skipped: true, reason: 'no sessions dir', dir }, null, 2) + '\n')
      return 0
    }
    selected = files.slice(0, args.limit).map((file) => {
      let mtimeMs = 0
      try { mtimeMs = fs.statSync(file).mtimeMs } catch { mtimeMs = 0 }
      return { file, mtimeMs: Math.round(mtimeMs) }
    })
    if (args.writeManifest) {
      const abs = path.resolve(args.writeManifest)
      const built = buildManifestText(selected, dir, args, abs)
      const text = built.text
      try { fs.writeFileSync(abs, text) } catch (err) { throw usageError('写 manifest 失败 ' + abs + ': ' + err.message) }
      if (built.pathBase !== 'manifest-dir') {
        process.stderr.write('注意：会话文件与清单不在同一盘符，清单只能写绝对路径（跨机不可用）；把会话副本放到与清单同一盘符即可写出相对路径。\n')
      }
      const written = JSON.parse(text)
      frozen = { path: abs, sha: sha256(Buffer.from(text, 'utf8')), createdAt: written.createdAt }
      // 本次也按清单里的 mtime 出 sampleWindow，保证写清单那次与随后 --manifest 的输出逐字节一致。
      selected = written.files.map((f, i) => ({ file: selected[i].file, mtimeMs: Math.round(f.mtimeMs) }))
    }
  }

  const events = []
  let rawEvents = 0
  let frames = 0
  let badLines = 0
  for (const item of selected) {
    const parsed = decodeSessionFile(item.file)
    rawEvents += parsed.events.length
    frames += parsed.frames
    badLines += parsed.badLines
    // 会话 id 由 decodeSessionFile 带回、normalize 挂到每条事件：多个会话在墙钟上并发交错，
    // summarize 必须按 session 分组配对 turn，否则会少算掉相当一部分 turn 与工具调用（差额以当次运行为准）。
    for (const ev of normalize(parsed.events, { sessionId: parsed.sessionId })) events.push(ev)
  }

  const summary = summarize(events, { seed: args.seed })
  const dist = seedDistribution(events, {})
  const out = Object.assign({
    // 封样模式下 dir/limit 不参与（样本由清单定义），置 null 让两次运行逐字节一致
    dir: frozen ? null : dir,
    manifestPath: frozen ? frozen.path : null,
    manifestSha: frozen ? frozen.sha : null,
    manifestCreatedAt: frozen ? frozen.createdAt : null,
    frozen: !!frozen,
    warning: frozen ? null : LIVE_WARNING,
    limit: frozen ? null : args.limit,
    seed: args.seed,
    sessions: selected.length,
    rawEvents, // 原始事件数（可对照 §0.3 的 138,979）
    events: events.length, // 归一化后进入统计的事件数
    frames,
    badLines,
    sampleWindow: sampleWindow(selected),
    seedDistribution: dist,
  }, summary)
  process.stdout.write(JSON.stringify(out, null, 2) + '\n')
  return 0
}

try {
  process.exitCode = main()
} catch (err) {
  // 只有真错误（参数打错 / 封样不匹配=exit 2 / 文件坏了）才非零退出；
  // 「没有会话目录」已在 main 里按 skipped 处理（exit 0）。
  process.stderr.write('baseline 失败: ' + (err && err.message ? err.message : String(err)) + '\n')
  process.exitCode = err && Number.isInteger(err.exitCode) ? err.exitCode : 1
}
