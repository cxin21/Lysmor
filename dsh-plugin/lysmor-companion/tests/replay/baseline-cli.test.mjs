/** baseline.mjs 命令行契约回归（M0-3；设计 §0.2 / §0.3 / §0.5 尺子 1）。
 *
 *  钉住三件事：
 *  1. CI 友好：没有会话目录 → { skipped: true } 且 exit 0（不是失败）。
 *  2. 封样：--write-manifest 生成带逐文件 sha256 的清单；--manifest 只读清单列出的文件、逐个校验 sha256；
 *     同 manifest + 同 seed 两次运行输出逐字节一致（manifestSha 因此可判定「是否同一封样」）。
 *  3. 篡改（sha256 不匹配 / 文件缺失）→ exit 2，不允许静默降级成「少读几个会话」。
 *  4. 清单可搬（N-2）：--write-manifest 写相对清单所在目录的路径（pathBase=manifest-dir）；
 *     换 cwd 运行、乃至整棵树搬到别处后按同一清单仍能跑出同一封样（manifestSha 不变）。
 *
 *  全部用 os.tmpdir() 里的临时夹具，不依赖真实 ~/.dsh。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { requireZstd } from './sessions.mjs'

const BASELINE = fileURLToPath(new URL('./baseline.mjs', import.meta.url))
const SESSION_FILE = 'session.v4.jsonl.zstd'

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function frameOf(events) {
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n'
  return zlib.zstdCompressSync(Buffer.from(text))
}

/** 造一个两帧的会话目录（一次 append 一帧，正是真实日志的写法），返回会话文件路径。 */
function makeSession(root, name) {
  const dir = path.join(root, name)
  fs.mkdirSync(dir, { recursive: true })
  const first = [
    { type: 'session', id: 'sess-' + name, time: 0 },
    { type: 'turn/start', time: 1000, data: { turn: 1 } },
    { type: 'step/start', time: 1010, data: { turn: 1, step: 1 } },
  ]
  const second = [
    { type: 'tool/call', time: 1200, data: { turn: 1, step: 1, callId: 'c1', name: 'read' } },
    { type: 'tool/result', time: 1600, data: { turn: 1, step: 1, message: { toolCallId: 'c1' } } },
    { type: 'turn/end', time: 5000, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const file = path.join(dir, SESSION_FILE)
  fs.writeFileSync(file, Buffer.concat([frameOf(first), frameOf(second)]))
  return file
}

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function runBaseline(args, options) {
  const opts = Object.assign({ encoding: 'utf8', timeout: 120000 }, options || {})
  const res = spawnSync(process.execPath, [BASELINE, ...args], opts)
  if (res.error) throw res.error
  return { status: res.status, stdout: res.stdout || '', stderr: res.stderr || '' }
}

test('baseline CLI：目录不存在/为空 → skipped:true 且 exit 0（CI 友好）', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-baseline-cli-empty-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  for (const target of [dir, path.join(dir, 'missing')]) {
    const res = runBaseline(['--dir', target])
    assert.equal(res.status, 0, '没有会话目录不能当失败：stderr=' + res.stderr)
    const out = JSON.parse(res.stdout)
    assert.equal(out.skipped, true, '必须显式 skipped:true，不能输出一份空统计冒充正常')
    assert.equal(out.reason, 'no sessions dir')
  }
})

test('baseline CLI：未给 --manifest 时明确「样本是活的、未封样」', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-baseline-cli-live-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  makeSession(dir, 'a')
  const res = runBaseline(['--dir', dir])
  assert.equal(res.status, 0, res.stderr)
  const out = JSON.parse(res.stdout)
  assert.equal(out.frozen, false, '直接跑目录 = 未封样')
  assert.equal(out.manifestSha, null, '没有 manifest 就没有封样指纹，不能编一个')
  assert.match(out.warning, /--manifest/, '必须提示 CI 用 --manifest 冻结样本（high-2）')
  assert.equal(out.sessions, 1)
  assert.ok(out.frames >= 2, '两帧夹具必须读出两帧，实际 ' + out.frames)
  assert.equal(out.turns, 1, '夹具里有一个完整 turn')
  assert.ok(out.seedDistribution, '抽样指标必须带 seed 分布，不能只报单点（high-1.4）')
  assert.equal(out.seedDistribution.seedFrom, 1)
  assert.equal(out.seedDistribution.seedTo, 20)
})

test('baseline CLI：--write-manifest → --manifest 封样，两次运行逐字节一致', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-baseline-cli-freeze-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  makeSession(dir, 'a')
  const manifestFile = path.join(dir, 'manifest.json')

  const wrote = runBaseline(['--dir', dir, '--write-manifest', manifestFile])
  assert.equal(wrote.status, 0, wrote.stderr)
  const wroteOut = JSON.parse(wrote.stdout)
  assert.ok(fs.existsSync(manifestFile), '--write-manifest 必须落盘')
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  assert.match(manifest.createdAt, /^\d{4}-\d{2}-\d{2}T/, 'manifest 必须带 createdAt')
  assert.equal(manifest.pathBase, 'manifest-dir', '同盘符内必须写相对清单目录的路径（跨机可搬，N-2）')
  assert.equal(manifest.files.length, 1)
  const entry = manifest.files[0]
  assert.match(entry.sha256, /^[0-9a-f]{64}$/, '每个文件必须带 sha256')
  assert.ok(Number.isFinite(entry.mtimeMs), 'manifest 必须带 mtime（封样窗口）')
  assert.ok(!/^[A-Za-z]:/.test(entry.path), '清单项不能带盘符：' + entry.path)
  assert.ok(!entry.path.startsWith('/'), '清单项不能是绝对路径：' + entry.path)
  assert.equal(
    entry.sha256,
    sha256File(path.resolve(path.dirname(manifestFile), entry.path)),
    'sha256 必须与（按清单目录解析出的）文件内容一致',
  )
  assert.match(wroteOut.manifestSha, /^[0-9a-f]{64}$/, '输出必须带 manifestSha')
  assert.equal(wroteOut.frozen, true)
  assert.equal(wroteOut.sampleWindow.files, 1)
  assert.ok(wroteOut.warning == null, '封样后不应再警告未封样')

  const first = runBaseline(['--manifest', manifestFile])
  const second = runBaseline(['--manifest', manifestFile])
  assert.equal(first.status, 0, first.stderr)
  assert.equal(second.status, 0, second.stderr)
  assert.equal(first.stdout, second.stdout, '同 manifest + 同 seed 两次运行必须逐字节一致（§0.5 判据 1）')
  assert.equal(first.stdout, wrote.stdout, '写清单那次与随后按清单跑也必须一致（同一封样）')
  const out = JSON.parse(first.stdout)
  assert.equal(out.manifestSha, wroteOut.manifestSha, 'manifestSha 必须与写清单时同一个封样指纹')
  assert.equal(out.sessions, 1)
  assert.equal(out.turns, 1)
  assert.equal(out.frozen, true)
})

test('baseline CLI：清单写相对路径，换 cwd / 整树搬迁后仍可跑（跨机可搬，N-2）', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-baseline-cli-rel-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  makeSession(dir, 'a')
  // 清单故意放到子目录 meta/ 里：相对路径必须真的带 ../，而不是刚好同名同层
  const metaDir = path.join(dir, 'meta')
  fs.mkdirSync(metaDir, { recursive: true })
  const manifestFile = path.join(metaDir, 'manifest.json')

  const wrote = runBaseline(['--dir', dir, '--write-manifest', manifestFile])
  assert.equal(wrote.status, 0, wrote.stderr)
  const wroteOut = JSON.parse(wrote.stdout)

  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  assert.equal(manifest.pathBase, 'manifest-dir')
  const entry = manifest.files[0]
  assert.ok(!/^[A-Za-z]:/.test(entry.path), '不能写盘符：' + entry.path)
  assert.ok(!entry.path.startsWith('/'), '不能写绝对路径前缀：' + entry.path)
  assert.ok(entry.path.startsWith('../'), '清单在 meta/ 下，相对路径必须显式指回上一层：' + entry.path)
  assert.ok(Number.isFinite(entry.mtimeMs), '相对路径清单仍必须保留 mtimeMs')

  // 关键：换一个 cwd 运行 —— 相对路径必须按**清单所在目录**解析，不能按 cwd。
  const fromElsewhere = runBaseline(['--manifest', manifestFile], { cwd: os.tmpdir() })
  assert.equal(fromElsewhere.status, 0, '从别的 cwd 按清单跑必须成功：' + fromElsewhere.stderr)
  assert.equal(fromElsewhere.stdout, wrote.stdout, '同封样 + 同 seed：换 cwd 也必须逐字节一致')

  // 负控（等价于「整体搬迁到另一台机」）：整棵树复制到别处、原树删掉，同一份清单必须照跑。
  const moved = tmpDir('lysmor-baseline-cli-moved-')
  t.after(() => fs.rmSync(moved, { recursive: true, force: true }))
  fs.cpSync(dir, moved, { recursive: true })
  fs.rmSync(dir, { recursive: true, force: true })
  const movedRun = runBaseline(['--manifest', path.join(moved, 'meta', 'manifest.json')], { cwd: os.tmpdir() })
  assert.equal(movedRun.status, 0, '整树搬迁后同一份清单必须还能跑：' + movedRun.stderr)
  const movedOut = JSON.parse(movedRun.stdout)
  assert.equal(movedOut.manifestSha, wroteOut.manifestSha, '搬迁前后是同一封样（manifestSha 不变）')
  assert.equal(movedOut.turns, wroteOut.turns, '搬迁后指标不变')
  assert.equal(movedOut.sessions, wroteOut.sessions)
})

test('baseline CLI：manifest 里 sha256 被篡改 → exit 2（不静默少读）', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-baseline-cli-tamper-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  makeSession(dir, 'a')
  const manifestFile = path.join(dir, 'manifest.json')
  const wrote = runBaseline(['--dir', dir, '--write-manifest', manifestFile])
  assert.equal(wrote.status, 0, wrote.stderr)

  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  manifest.files[0].sha256 = '0'.repeat(64)
  const tampered = path.join(dir, 'tampered.json')
  fs.writeFileSync(tampered, JSON.stringify(manifest) + '\n')
  const bad = runBaseline(['--manifest', tampered])
  assert.equal(bad.status, 2, 'sha256 不匹配必须 exit 2，不能静默跳过这个文件：stdout=' + bad.stdout)
  assert.match(bad.stderr, /sha256/i, '错误信息必须点名 sha256 与文件：' + bad.stderr)
  assert.equal(bad.stdout, '', '校验失败时不能输出一份看起来正常的统计')

  // 文件缺失同样是 exit 2：缺文件等于样本变了，不能当成「那个会话没数据」跳过。
  manifest.files[0].path = path.join(dir, 'gone', SESSION_FILE)
  const missing = path.join(dir, 'missing.json')
  fs.writeFileSync(missing, JSON.stringify(manifest) + '\n')
  const gone = runBaseline(['--manifest', missing])
  assert.equal(gone.status, 2, 'manifest 列出的文件不存在也必须 exit 2：' + gone.stderr)
})
