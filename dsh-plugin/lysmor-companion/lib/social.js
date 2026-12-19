/** 社交快照只读消费（设计 docs/design-social-profiles-and-network-2026-12-18.md §3/§4/§6）。
 *
 * 唯一可写事实源是鱼脑的社交状态模块；插件只读 <data_root>/state/social/snapshot.json。
 * 约束：绝不写文件、绝不抛异常；缺失/损坏/旧 schema 一律返回 {ok:false, reason} 并中性降级。
 * 稳定前缀只描述小满自己；相关人物由 section/pre-step 按需取用（owner、本句提到的人、最多一层关系）。
 */
import fs from 'node:fs'
import path from 'node:path'

const CACHE_MAX = 16
const snapshotCache = new Map()

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cleanText(v, max) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
  if (max && s.length > max) s = s.slice(0, max) + '…'
  return s
}

function errorMessage(e) {
  try { return String((e && e.message) || e || '').slice(0, 240) } catch { return '' }
}

function existsFile(p) {
  try { return fs.statSync(p).isFile() } catch { return false }
}

/** 向上找含 runtime/fishpack.py 的仓库根（最多 6 级）——与 persona.js 的解析口径一致。 */
function findRepoRoot(start) {
  let dir = path.resolve(start || process.cwd())
  for (let i = 0; i < 6; i++) {
    if (existsFile(path.join(dir, 'runtime', 'fishpack.py'))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}

function candidateSocialDirs(opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  const roots = []
  const pushRoot = (r) => { if (typeof r === 'string' && r.trim()) roots.push(r.trim()) }
  // data_root 解析顺序与 personaDirs 一致，并兼容新旧 env 名称。
  for (const k of ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']) {
    try { pushRoot(process.env[k]) } catch { /* ignore */ }
  }
  pushRoot(o.dataRoot)
  pushRoot(o.data_root)
  pushRoot(o.fishRuntimeDir)
  pushRoot(o.repoRoot)
  if (typeof o.repoRoot === 'string' && o.repoRoot.trim()) {
    // 显式 repoRoot 时也认仓库 data 布局（即使临时夹具没有 runtime/fishpack.py）。
    roots.push(path.join(o.repoRoot, 'data'))
  }
  const repo = findRepoRoot(o.repoRoot || process.cwd())
  if (repo) {
    roots.push(path.join(repo, 'data'), repo, path.join(repo, 'runtime', 'fish_runtime'), path.join(repo, 'runtime', 'fish_runtime', 'lifekernel'))
  }
  const out = []
  for (const r of roots) {
    for (const d of [path.join(r, 'state', 'social'), path.join(r, 'lifekernel', 'state', 'social')]) {
      if (!out.includes(d)) out.push(d)
    }
  }
  return out
}

function snapshotPaths(opts) {
  const o = opts && typeof opts === 'object' ? opts : {}
  if (typeof o.snapshotPath === 'string' && o.snapshotPath.trim()) return [path.resolve(o.snapshotPath)]
  if (typeof o.socialDir === 'string' && o.socialDir.trim()) return [path.join(path.resolve(o.socialDir), 'snapshot.json')]
  return candidateSocialDirs(o).map((d) => path.join(d, 'snapshot.json'))
}

/** schema_version=1 基本结构校验；通过返回 null，否则返回 reason。 */
function validateSnapshot(v) {
  if (!isPlainObject(v)) return 'invalid_snapshot'
  if (v.schema_version !== 1) return 'unsupported_schema_version'
  if (!isPlainObject(v.self)) return 'invalid_snapshot:self'
  if (!Object.prototype.hasOwnProperty.call(v, 'owner_id')) return 'invalid_snapshot:owner_id'
  if (!(v.owner_id === null || typeof v.owner_id === 'string')) return 'invalid_snapshot:owner_id'
  if (!isPlainObject(v.persons)) return 'invalid_snapshot:persons'
  if (!isPlainObject(v.resolved)) return 'invalid_snapshot:resolved'
  if (!isPlainObject(v.relations)) return 'invalid_snapshot:relations'
  if (!isPlainObject(v.addresses)) return 'invalid_snapshot:addresses'
  if (!Array.isArray(v.proposals)) return 'invalid_snapshot:proposals'
  return null
}

function failure(reason, file, detail) {
  const out = { ok: false, reason }
  if (file) out.path = file
  if (detail) out.detail = String(detail).slice(0, 240)
  return out
}

/** 只读读取社交快照；带 mtime/size 缓存，文件变化立即重读。永不抛异常、绝不写文件。 */
export function readSocialSnapshot(opts = {}) {
  try {
    const o = opts && typeof opts === 'object' ? opts : {}
    const paths = snapshotPaths(o)
    const explicit = typeof o.snapshotPath === 'string' && o.snapshotPath.trim()
      ? path.resolve(o.snapshotPath)
      : (typeof o.socialDir === 'string' && o.socialDir.trim() ? path.join(path.resolve(o.socialDir), 'snapshot.json') : null)
    let file = null
    for (const p of paths) {
      if (existsFile(p)) { file = p; break }
    }
    if (!file) return failure('missing', explicit || paths[0] || null, 'snapshot.json not found')
    let st
    try {
      st = fs.statSync(file, { bigint: true })
    } catch (e) {
      return failure('read_failed', file, errorMessage(e))
    }
    const mtimeNs = st.mtimeNs !== undefined ? st.mtimeNs : BigInt(Math.round(Number(st.mtimeMs || 0) * 1e6))
    const ctimeNs = st.ctimeNs !== undefined ? st.ctimeNs : BigInt(Math.round(Number(st.ctimeMs || 0) * 1e6))
    const size = st.size
    const key = file + '|' + String(mtimeNs) + '|' + String(ctimeNs) + '|' + String(size)
    const hit = snapshotCache.get(key)
    if (hit) {
      snapshotCache.delete(key)
      snapshotCache.set(key, hit)
      return { ...hit, cached: true }
    }
    let text
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (e) {
      return failure('read_failed', file, errorMessage(e))
    }
    let parsed
    try {
      parsed = JSON.parse(text)
    } catch (e) {
      return failure('invalid_json', file, errorMessage(e))
    }
    const invalid = validateSnapshot(parsed)
    if (invalid) return failure(invalid, file, 'snapshot failed basic schema validation')
    // 同一路径旧版本的缓存条目清掉，避免 Map 里堆积。
    for (const k of Array.from(snapshotCache.keys())) {
      if (k.startsWith(file + '|')) snapshotCache.delete(k)
    }
    const mtimeMs = st.mtimeNs !== undefined ? Number(st.mtimeNs / 1000000n) : Number(st.mtimeMs || 0)
    const result = {
      ok: true,
      snapshot: parsed,
      path: file,
      mtimeMs,
      size: Number(size),
      revision: parsed.revision !== undefined ? parsed.revision : null,
      digest: parsed.digest !== undefined ? parsed.digest : null,
      cached: false,
    }
    snapshotCache.set(key, result)
    while (snapshotCache.size > CACHE_MAX) {
      const oldest = snapshotCache.keys().next().value
      if (oldest === undefined) break
      snapshotCache.delete(oldest)
    }
    return { ...result }
  } catch (e) {
    return failure('read_failed', null, errorMessage(e))
  }
}

/** 清空进程内快照缓存（仅供测试/诊断）。 */
export function clearSocialCache() {
  snapshotCache.clear()
}


/** 清空进程内快照缓存（仅供测试/诊断）。 */
export function resetSocialState() {
  snapshotCache.clear()
}

export {
  certaintyLabel,
  resolveAddress,
  resolveOwner,
  renderRelevantPeople,
  personaSocialContext,
  relationKindLabel,
  RELATION_LABEL,
  FIELD_LABEL,
} from './exposure/renderers/social.js'
import {
  certaintyLabel,
  resolveAddress,
  resolveOwner,
  renderRelevantPeople,
  personaSocialContext,
  relationKindLabel,
} from './exposure/renderers/social.js'

export default {
  readSocialSnapshot,
  resolveAddress,
  resolveOwner,
  renderRelevantPeople,
  certaintyLabel,
  personaSocialContext,
  clearSocialCache,
  resetSocialState,
}
