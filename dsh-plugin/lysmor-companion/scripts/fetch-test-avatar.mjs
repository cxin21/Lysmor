#!/usr/bin/env node
/** 下载临时测试用 DeepSeek娘 Live2D 皮套 v4z7 到本地（不提交、不对外分发）。
 *
 * 来源：https://github.com/jingshendegege/deepseek-niang-live2d （Release v4z7）
 * 许可：模型与美术 CC BY-NC-SA 4.0（署名·非商业·相同方式共享；不得商用；
 * 再分发/修改须署名、注明修改并沿用同一许可）。完整署名见 assets/live2d/NOTICE.md。
 * 本脚本只把 Release ZIP 中的运行时文件解压到本地 gitignore 目录，并生成适配的
 * model.model3.json（表达式 canonical Name + 中文 Label；Idle 组归一为 idle）。
 * 禁止把该目录提交到 Git 或打进 npm 包；商业/公开发布前请先取得授权或替换模型。
 *
 * 用法：
 *   node scripts/fetch-test-avatar.mjs [--force] [--local-zip <DeepSeekNiang-v4z7.zip>]
 */
import fs from 'node:fs/promises'
import { createReadStream, existsSync } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import zlib from 'node:zlib'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const MODEL_ID = 'deepseek-niang'
const dest = path.resolve(here, '..', 'assets', 'live2d', 'model', MODEL_ID)
const RELEASE_TAG = 'v4z7'
const ZIP_NAME = 'DeepSeekNiang-v4z7.zip'
const ZIP_URL = 'https://github.com/jingshendegege/deepseek-niang-live2d/releases/download/' + RELEASE_TAG + '/' + ZIP_NAME
const ZIP_SHA256 = '362ca95dd61066b452bb083021d4af5ea38f921869299c91cf6d8a0add3c85e8'
// 解压后的 moc3 哈希（用于重复执行时的幂等校验；与上游 Release v4z7 固定对应）。
const MOC3_SHA256 = 'e903e8a0193927578ac952b3d33f69491a135d1dda802af034e9cdb08d1735cc'

const argv = process.argv.slice(2)
const force = argv.includes('--force')
let localZip = ''
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--local-zip') { localZip = String(argv[i + 1] || ''); i++ }
  else if (argv[i].startsWith('--local-zip=')) localZip = argv[i].slice('--local-zip='.length)
  else if (argv[i] === '--help' || argv[i] === '-h') { console.log('用法：node scripts/fetch-test-avatar.mjs [--force] [--local-zip <zip>]'); process.exit(0) }
  else if (argv[i] !== '--force') { console.error('未知参数：' + argv[i]); process.exit(2) }
}

function sha256(buf) { return createHash('sha256').update(buf).digest('hex') }
async function sha256File(file) {
  const h = createHash('sha256')
  for await (const chunk of createReadStream(file)) h.update(chunk)
  return h.digest('hex')
}
async function existsNonEmpty(file) {
  try { const st = await fs.stat(file); return st.isFile() && st.size > 0 } catch { return false }
}

async function downloadZip(out) {
  console.log('下载 ' + ZIP_URL + '（约 394MB，首次需要一点时间）…')
  const res = await fetch(ZIP_URL)
  if (!res.ok) throw new Error('下载失败 HTTP ' + res.status + '：' + ZIP_URL)
  const fh = await fs.open(out, 'w')
  let got = 0; let lastLog = 0
  try {
    for await (const chunk of res.body) {
      await fh.write(chunk)
      got += chunk.length
      if (got - lastLog >= 64 * 1024 * 1024) { lastLog = got; console.log('  downloaded ' + (got / 1024 / 1024).toFixed(0) + ' MB') }
    }
  } finally { await fh.close() }
  console.log('  downloaded ' + (got / 1024 / 1024).toFixed(1) + ' MB')
  return got
}

function readZip(buf) {
  const min = Math.max(0, buf.length - 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= min; i--) { if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break } }
  if (eocd < 0) throw new Error('不是有效的 ZIP：找不到 EOCD')
  const total = buf.readUInt16LE(eocd + 10)
  const cdOffset = buf.readUInt32LE(eocd + 16)
  if (total === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 归档')
  const entries = []
  let p = cdOffset
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('ZIP 中央目录损坏（entry ' + n + '）')
    const method = buf.readUInt16LE(p + 10)
    const compressedSize = buf.readUInt32LE(p + 20)
    const uncompressedSize = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28)
    const extraLen = buf.readUInt16LE(p + 30)
    const commentLen = buf.readUInt16LE(p + 32)
    const localOffset = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function readZipEntry(buf, e) {
  const off = e.localOffset
  if (buf.readUInt32LE(off) !== 0x04034b50) throw new Error('ZIP 本地文件头损坏：' + e.name)
  const nameLen = buf.readUInt16LE(off + 26)
  const extraLen = buf.readUInt16LE(off + 28)
  const start = off + 30 + nameLen + extraLen
  const data = buf.subarray(start, start + e.compressedSize)
  let out
  if (e.method === 0) out = Buffer.from(data)
  else if (e.method === 8) out = zlib.inflateRawSync(data)
  else throw new Error('不支持的 ZIP 压缩方式：' + e.method + '（' + e.name + '）')
  if (out.length !== e.uncompressedSize) throw new Error('ZIP 解压大小不匹配：' + e.name)
  return out
}

function basename(p) { return String(p || '').split(/[\\/]/).pop() }
function mapEntry(name) {
  const prefix = 'DeepSeekNiang_v4/'
  if (!name || name.endsWith('/') || !name.startsWith(prefix)) return null
  const rel = name.slice(prefix.length)
  if (rel === 'DeepSeekNiang.model3.json') return { kind: 'manifest' }
  if (rel === 'DeepSeekNiang.moc3') return { kind: 'file', rel: 'model.moc3' }
  if (rel === 'DeepSeekNiang.cdi3.json') return { kind: 'file', rel: 'model.cdi3.json' }
  if (rel === 'DeepSeekNiang.physics3.json') return { kind: 'file', rel: 'physics3.json' }
  if (rel.startsWith('DeepSeekNiang.4096/')) { const b = basename(rel); return /^texture_\d+\.png$/i.test(b) ? { kind: 'file', rel: 'textures/' + b } : null }
  if (rel.startsWith('expressions/')) { const b = basename(rel); return /\.exp3\.json$/i.test(b) ? { kind: 'file', rel: 'expressions/' + b } : null }
  if (rel.endsWith('.motion3.json')) {
    const b = basename(rel)
    if (/v4eUpperShowcase/i.test(b)) return null
    return { kind: 'file', rel: 'motions/' + b }
  }
  return null
}

function buildAdapter(upstream) {
  const fr = upstream.FileReferences || {}
  const textures = (fr.Textures || []).map((p) => 'textures/' + basename(p))
  const motions = {}
  for (const group of Object.keys(fr.Motions || {})) {
    const files = []
    for (const m of (fr.Motions[group] || [])) {
      const b = basename(m && m.File)
      if (!b || /v4eUpperShowcase/i.test(b) || !/\.motion3\.json$/i.test(b)) continue
      files.push(Object.assign({}, m, { File: 'motions/' + b }))
    }
    if (!files.length) continue
    const key = String(group).toLowerCase() === 'idle' ? 'idle' : String(group)
    motions[key] = files
  }
  const expressions = (fr.Expressions || []).map((e) => {
    const base = basename(e && e.File)
    const name = base.replace(/\.exp3\.json$/i, '')
    return { Name: name, Label: String((e && e.Name) || name), File: 'expressions/' + base }
  }).filter((e) => /^[A-Za-z0-9_\-]{1,48}$/.test(e.Name))
  const groups = Array.isArray(upstream.Groups) && upstream.Groups.length ? upstream.Groups : [
    { Target: 'Parameter', Name: 'EyeBlink', Ids: ['ParamEyeROpen', 'ParamEyeLOpen'] },
    { Target: 'Parameter', Name: 'LipSync', Ids: ['ParamMouthOpenY'] },
  ]
  return {
    Version: 3,
    FileReferences: {
      Moc: 'model.moc3',
      Textures: textures,
      Physics: 'physics3.json',
      DisplayInfo: 'model.cdi3.json',
      Motions: motions,
      Expressions: expressions,
    },
    Groups: groups,
  }
}

async function main() {
  const manifestFile = path.join(dest, 'model.model3.json')
  const mocFile = path.join(dest, 'model.moc3')
  if (!force && await existsNonEmpty(manifestFile) && await existsNonEmpty(mocFile)) {
    const got = await sha256File(mocFile)
    if (got === MOC3_SHA256) { console.log('skip ' + MODEL_ID + ' ' + RELEASE_TAG + '（已存在且 moc3 SHA-256 校验通过）'); return }
    console.log('已存在的模型校验不匹配，重新下载安装…')
  }

  let zipPath = localZip ? path.resolve(localZip) : ''
  let tempZip = ''
  if (!zipPath) {
    tempZip = path.join(os.tmpdir(), ZIP_NAME + '.' + process.pid + '.part')
    zipPath = tempZip
    await downloadZip(zipPath)
  } else if (!existsSync(zipPath)) {
    throw new Error('--local-zip 文件不存在：' + zipPath)
  }
  try {
    const zipHash = await sha256File(zipPath)
    if (zipHash !== ZIP_SHA256) throw new Error('ZIP SHA-256 校验失败（上游内容变化或文件损坏）：' + zipHash)
    console.log('ZIP SHA-256 ok')
    const buf = await fs.readFile(zipPath)
    const entries = readZip(buf)
    let manifest = null
    let staged = 0
    await fs.rm(dest, { recursive: true, force: true })
    await fs.mkdir(dest, { recursive: true })
    for (const e of entries) {
      const mapped = mapEntry(e.name)
      if (!mapped) continue
      const data = readZipEntry(buf, e)
      if (mapped.kind === 'manifest') { manifest = JSON.parse(data.toString('utf8')); continue }
      const file = path.join(dest, mapped.rel)
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, data)
      staged++
    }
    if (!manifest) throw new Error('ZIP 内缺少 DeepSeekNiang.model3.json')
    const adapter = buildAdapter(manifest)
    await fs.writeFile(manifestFile, JSON.stringify(adapter, null, 2) + '\n', 'utf8')
    // 校验适配清单引用的每个运行时文件都真实落盘且非空。
    const refs = [adapter.FileReferences.Moc, ...adapter.FileReferences.Textures, adapter.FileReferences.Physics, adapter.FileReferences.DisplayInfo]
    for (const group of Object.keys(adapter.FileReferences.Motions)) for (const m of adapter.FileReferences.Motions[group]) refs.push(m.File)
    for (const e of adapter.FileReferences.Expressions) refs.push(e.File)
    for (const rel of refs) if (!await existsNonEmpty(path.join(dest, rel))) throw new Error('解压后缺少运行时文件：' + rel)
    const gotMoc = await sha256File(mocFile)
    if (gotMoc !== MOC3_SHA256) throw new Error('moc3 SHA-256 校验失败：' + gotMoc)
    const expressionCount = adapter.FileReferences.Expressions.length
    const groupNames = Object.keys(adapter.FileReferences.Motions)
    console.log('安装完成：' + MODEL_ID + ' ' + RELEASE_TAG)
    console.log('  文件 ' + (staged + 1) + ' 个；motion 组 ' + groupNames.length + ' 个（' + groupNames.join(' / ') + '）；表情 ' + expressionCount + ' 个')
    console.log('  写入 ' + path.relative(path.resolve(here, '..'), manifestFile))
    console.log('注意：模型与美术为 CC BY-NC-SA 4.0；仅本地临时测试，不提交/不进 npm 包/不商用；再分发须署名并注明修改。')
  } finally {
    if (tempZip) { try { await fs.rm(tempZip, { force: true }) } catch {} }
  }
}

main().catch((e) => { console.error('安装临时 Live2D 形象失败：' + String((e && e.message) || e)); process.exitCode = 1 })
