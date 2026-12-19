/**
 * Live2D action workshop: persistent local storage for user-authored
 * MotionPrograms (design §12.4 / P6). Pure Node: node:fs/path/crypto + the
 * shared validator/compiler from ./live2d-motion.js. No network, no model
 * directory writes, no modifications to existing assets.
 *
 * Layout under stateDir (everything stays inside it):
 *   <stateDir>/live2d-motions/<modelId>/<sha256>.json   entry (meta+program+clip)
 *   <stateDir>/live2d-motions/index.json                 rebuildable index
 *
 * `id`/`hash` = sha256 hex of canonicalized {modelId, program}; `programHash`
 * is sha256 of the canonical program alone. Entry files are authoritative;
 * the index is maintained on every mutation and can be rebuilt with repair().
 * Export is explicit and writes only into the caller-provided outDir.
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { validateMotionProgram, compileMotionProgram } from './live2d-motion.js'

export const WORKSHOP_ENTRY_FORMAT = 'lysmor-live2d-workshop-entry'
export const WORKSHOP_INDEX_VERSION = 1
export const WORKSHOP_EXPORT_PREFIX = 'PluginAuto_'

/** Stricter workshop spec (design §12.4) plus storage defaults. */
export const WORKSHOP_LIMITS = Object.freeze({
  nameLength: Object.freeze({ min: 1, max: 64 }),
  schemaVersion: 1,
  durationMs: Object.freeze({ min: 500, max: 8000 }),
  fadeMs: Object.freeze({ min: 200, max: 500 }),
  tracks: Object.freeze({ min: 1, max: 24 }),
  keysPerTrack: Object.freeze({ min: 3, max: 24 }),
  totalKeys: 256,
  maxEntries: 200,
  maxBytes: 50 * 1024 * 1024,
})

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MODEL_HASH_RE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,199}$/
const ID_RE = /^[a-f0-9]{64}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cmpStr(a, b) {
  return a < b ? -1 : a > b ? 1 : 0
}

function safeErr(err) {
  return String((err && err.message) || err || 'storage failure')
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

function canonicalize(value) {
  if (value === null) return 'null'
  const t = typeof value
  if (t === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (t === 'string' || t === 'boolean') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return '[' + value.map((v) => (v === undefined ? 'null' : canonicalize(v))).join(',') + ']'
  }
  if (t === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalize(value[k])).join(',') + '}'
  }
  return 'null'
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

function validateModelId(v) {
  if (typeof v !== 'string' || !MODEL_ID_RE.test(v)) {
    return { ok: false, code: 'INVALID_MODEL_ID', reason: 'modelId must be a safe path segment (1..64 chars: letters, digits, . _ -)' }
  }
  return { ok: true, value: v }
}

function validateModelHash(v) {
  if (typeof v !== 'string' || !MODEL_HASH_RE.test(v)) {
    return { ok: false, code: 'INVALID_MODEL_HASH', reason: 'modelHash must be a safe identifier (1..200 chars: letters, digits, : . _ -)' }
  }
  return { ok: true, value: v }
}

function validateWorkshopName(v) {
  if (typeof v !== 'string') return { ok: false, code: 'INVALID_NAME', reason: 'name must be a string' }
  const trimmed = v.trim()
  if (trimmed.length < 1 || trimmed.length > 64 || CONTROL_RE.test(trimmed)) {
    return { ok: false, code: 'INVALID_NAME', reason: 'name must be 1..64 visible characters' }
  }
  return { ok: true, value: trimmed }
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v)
}

/**
 * Structural workshop spec check (before catalog/control validation).
 * Accepts MotionSpec.status (ok|unsupported) and strips it from the stored
 * program, because MotionProgram itself has no status field.
 */
function checkWorkshopSpec(rawProgram) {
  if (!isPlainObject(rawProgram)) return { ok: false, code: 'INVALID_PROGRAM', reason: 'program must be a JSON object' }
  let program
  try {
    program = cloneJson(rawProgram)
  } catch {
    return { ok: false, code: 'INVALID_PROGRAM', reason: 'program must be JSON-serializable data' }
  }
  if (!isPlainObject(program)) return { ok: false, code: 'INVALID_PROGRAM', reason: 'program must be a JSON object' }
  if (Object.prototype.hasOwnProperty.call(program, 'status')) {
    const status = program.status
    delete program.status
    if (status === 'unsupported') return { ok: false, code: 'UNSUPPORTED', reason: 'motion status is unsupported' }
    if (status !== 'ok') return { ok: false, code: 'INVALID_STATUS', reason: 'status must be "ok" or "unsupported"' }
  }
  if (program.schemaVersion !== WORKSHOP_LIMITS.schemaVersion) {
    return { ok: false, code: 'SCHEMA_INVALID', reason: 'program schemaVersion must be 1' }
  }
  if (!isFiniteNumber(program.durationMs)) return { ok: false, code: 'SCHEMA_INVALID', reason: 'durationMs must be a finite number' }
  if (program.durationMs < WORKSHOP_LIMITS.durationMs.min || program.durationMs > WORKSHOP_LIMITS.durationMs.max) {
    return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'durationMs must be within 500..8000' }
  }
  for (const field of ['fadeInMs', 'fadeOutMs']) {
    const v = program[field]
    if (!isFiniteNumber(v)) return { ok: false, code: 'SCHEMA_INVALID', reason: `${field} is required and must be a finite number` }
    if (v < WORKSHOP_LIMITS.fadeMs.min || v > WORKSHOP_LIMITS.fadeMs.max) {
      return { ok: false, code: 'LIMIT_EXCEEDED', reason: `${field} must be within 200..500` }
    }
  }
  if (!Array.isArray(program.tracks)) return { ok: false, code: 'SCHEMA_INVALID', reason: 'tracks must be an array' }
  if (program.tracks.length < WORKSHOP_LIMITS.tracks.min || program.tracks.length > WORKSHOP_LIMITS.tracks.max) {
    return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'tracks count must be within 1..24' }
  }
  let totalKeys = 0
  for (const tr of program.tracks) {
    if (!isPlainObject(tr)) return { ok: false, code: 'SCHEMA_INVALID', reason: 'track must be an object' }
    if (!Array.isArray(tr.keys)) return { ok: false, code: 'SCHEMA_INVALID', reason: 'track.keys must be an array' }
    if (tr.keys.length < WORKSHOP_LIMITS.keysPerTrack.min || tr.keys.length > WORKSHOP_LIMITS.keysPerTrack.max) {
      return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'keys per track must be within 3..24' }
    }
    totalKeys += tr.keys.length
    if (totalKeys > WORKSHOP_LIMITS.totalKeys) {
      return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'total keys must not exceed 256' }
    }
  }
  return { ok: true, program }
}

function publicMeta(meta, bytes) {
  const out = {
    id: meta.id,
    name: meta.name,
    modelId: meta.modelId,
    modelHash: meta.modelHash,
    createdAt: meta.createdAt,
    usedAt: meta.usedAt,
    updatedAt: meta.updatedAt === undefined ? meta.usedAt : meta.updatedAt,
    source: meta.source || 'workshop',
    status: meta.status || 'ok',
    hash: meta.hash || meta.id,
    programHash: meta.programHash || null,
    disabled: meta.disabled === true,
    disabledReason: meta.disabled === true ? (meta.disabledReason || 'manual') : null,
    incompatible: meta.disabled === true && meta.disabledReason === 'incompatible',
  }
  if (meta.disabled === true && meta.disabledReason === 'incompatible' && meta.incompatibleReason) {
    out.incompatibleReason = meta.incompatibleReason
  }
  if (typeof bytes === 'number') out.bytes = bytes
  return out
}

function roundNumber(n) {
  if (!Number.isFinite(n)) return 0
  const r = Math.round(n * 1e6) / 1e6
  return r === 0 ? 0 : r
}

/** Build a Cubism Motion3 JSON document from a compiled clip (parameter curves only). */
function buildMotion3(clip) {
  const durationSec = clip.durationMs / 1000
  const curves = []
  let totalSegments = 0
  let totalPoints = 0
  for (const tr of clip.tracks) {
    if (!isPlainObject(tr) || typeof tr.control !== 'string' || !tr.control) continue
    const keys = Array.isArray(tr.keys) ? tr.keys : []
    if (keys.length < 2) continue
    let min = Number.isFinite(tr.min) ? tr.min : -1
    let max = Number.isFinite(tr.max) ? tr.max : 1
    if (max < min) { const tmp = min; min = max; max = tmp }
    let neutral = Number.isFinite(tr.neutral) ? tr.neutral : 0
    neutral = Math.max(min, Math.min(max, neutral))
    const segments = []
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      const t = Number(key && key[0])
      const v = Number(key && key[1])
      const vv = Number.isFinite(v) ? v : 0
      let raw = neutral + vv * (vv >= 0 ? (max - neutral) : (neutral - min))
      raw = Math.max(min, Math.min(max, raw))
      if (!Number.isFinite(raw)) raw = neutral
      const tt = Math.max(0, Math.min(durationSec, (Number.isFinite(t) ? t : 0) * durationSec))
      if (i === 0) segments.push(roundNumber(tt), roundNumber(raw))
      else segments.push(0, roundNumber(tt), roundNumber(raw)) // 0 = linear segment
    }
    curves.push({ Target: 'Parameter', Id: tr.control, Segments: segments })
    totalSegments += keys.length - 1
    totalPoints += keys.length
  }
  const meta = {
    Version: 3,
    Duration: roundNumber(durationSec),
    Fps: 30,
    Loop: clip.loop === true,
    AreBeziersRestricted: true,
    CurveCount: curves.length,
    TotalSegmentCount: totalSegments,
    TotalPointCount: totalPoints,
    UserDataCount: 0,
    TotalUserDataSize: 0,
  }
  if (Number.isFinite(clip.fadeInMs)) meta.FadeInTime = roundNumber(clip.fadeInMs / 1000)
  if (Number.isFinite(clip.fadeOutMs)) meta.FadeOutTime = roundNumber(clip.fadeOutMs / 1000)
  return { Meta: meta, Curves: curves }
}

/**
 * Create a workshop handle. Nothing is created on disk until the first write.
 * @param {{stateDir:string, now?:()=>number, maxEntries?:number, maxBytes?:number, catalog?:object|null}} options
 */
export function createWorkshop(options = {}) {
  const opt = isPlainObject(options) ? options : {}
  if (typeof opt.stateDir !== 'string' || !opt.stateDir.trim()) {
    throw new TypeError('createWorkshop requires a non-empty stateDir')
  }
  const stateRoot = path.resolve(opt.stateDir)
  const motionsRoot = path.join(stateRoot, 'live2d-motions')
  const indexFile = path.join(motionsRoot, 'index.json')
  const maxEntries = Number.isFinite(opt.maxEntries) && opt.maxEntries >= 1
    ? Math.floor(opt.maxEntries)
    : WORKSHOP_LIMITS.maxEntries
  const maxBytes = Number.isFinite(opt.maxBytes) && opt.maxBytes >= 1
    ? Math.floor(opt.maxBytes)
    : WORKSHOP_LIMITS.maxBytes
  const clock = typeof opt.now === 'function' ? opt.now : () => Date.now()
  const defaultCatalog = opt.catalog || null
  let tmpSeq = 0

  function getNow() {
    try {
      const v = Number(clock())
      return Number.isFinite(v) ? v : Date.now()
    } catch {
      return Date.now()
    }
  }

  function entryDir(modelId) {
    return path.join(motionsRoot, modelId)
  }

  function entryFile(modelId, id) {
    return path.join(motionsRoot, modelId, id + '.json')
  }

  function atomicWrite(file, text) {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true })
    const tmp = path.join(dir, `.tmp-${process.pid}-${getNow()}-${++tmpSeq}-${crypto.randomBytes(4).toString('hex')}`)
    try {
      fs.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx' })
      try {
        fs.renameSync(tmp, file)
      } catch (err) {
        // Windows antivirus/indexers can briefly hold the destination; retry
        // the replace once after removing the old file.
        if (process.platform === 'win32' && (err.code === 'EPERM' || err.code === 'EACCES' || err.code === 'EEXIST')) {
          try { fs.unlinkSync(file) } catch {}
          fs.renameSync(tmp, file)
        } else {
          throw err
        }
      }
    } catch (err) {
      try { fs.unlinkSync(tmp) } catch {}
      throw err
    }
  }

  function parseEntryPayload(text, expectedModelId, expectedId) {
    let data
    try { data = JSON.parse(text) } catch { return { ok: false, reason: 'entry is not valid JSON' } }
    if (!isPlainObject(data) || data.format !== WORKSHOP_ENTRY_FORMAT || data.formatVersion !== 1) {
      return { ok: false, reason: 'entry envelope is invalid' }
    }
    if (!isPlainObject(data.meta) || !isPlainObject(data.program) || !isPlainObject(data.clip)) {
      return { ok: false, reason: 'entry is missing meta/program/clip' }
    }
    const m = data.meta
    if (!ID_RE.test(m.id) || (expectedId !== undefined && m.id !== expectedId)) return { ok: false, reason: 'entry id mismatch' }
    if (typeof m.modelId !== 'string' || (expectedModelId !== undefined && m.modelId !== expectedModelId)) return { ok: false, reason: 'entry modelId mismatch' }
    if (typeof m.name !== 'string' || m.name.length < 1 || m.name.length > 64) return { ok: false, reason: 'entry name is invalid' }
    if (typeof m.modelHash !== 'string' || !MODEL_HASH_RE.test(m.modelHash)) return { ok: false, reason: 'entry modelHash is invalid' }
    if (!isFiniteNumber(m.createdAt) || !isFiniteNumber(m.usedAt)) return { ok: false, reason: 'entry timestamps are invalid' }
    if (m.source !== 'workshop' || m.status !== 'ok') return { ok: false, reason: 'entry metadata is invalid' }
    if (typeof m.hash !== 'string' || m.hash !== m.id) return { ok: false, reason: 'entry hash is invalid' }
    const spec = checkWorkshopSpec(data.program)
    if (!spec.ok) return { ok: false, reason: 'entry program is invalid' }
    if (!Array.isArray(data.clip.tracks) || typeof data.clip.durationMs !== 'number') {
      return { ok: false, reason: 'entry clip is invalid' }
    }
    return { ok: true, meta: m, program: spec.program, clip: data.clip }
  }

  function scan(filterModelId = null) {
    const entries = []
    const corrupt = []
    if (!fs.existsSync(motionsRoot)) return { entries, corrupt }
    let dirNames = []
    if (filterModelId) {
      dirNames = [filterModelId]
    } else {
      let dirents = []
      try { dirents = fs.readdirSync(motionsRoot, { withFileTypes: true }) } catch { return { entries, corrupt } }
      for (const d of dirents) if (d.isDirectory()) dirNames.push(d.name)
    }
    for (const modelId of dirNames) {
      if (!MODEL_ID_RE.test(modelId)) continue
      const dir = path.join(motionsRoot, modelId)
      let names = []
      try {
        if (!fs.statSync(dir).isDirectory()) continue
        names = fs.readdirSync(dir)
      } catch { continue }
      for (const fname of names) {
        if (fname.startsWith('.') || !fname.endsWith('.json')) continue
        const stem = fname.slice(0, -5)
        const full = path.join(dir, fname)
        let fstat
        try {
          fstat = fs.statSync(full)
          if (!fstat.isFile()) continue
        } catch { continue }
        if (!ID_RE.test(stem)) {
          corrupt.push({ modelId, id: stem, code: 'CORRUPT', reason: 'unexpected entry filename' })
          continue
        }
        let raw
        try { raw = fs.readFileSync(full, 'utf8') } catch {
          corrupt.push({ modelId, id: stem, code: 'CORRUPT', reason: 'entry file is unreadable' })
          continue
        }
        const parsed = parseEntryPayload(raw, modelId, stem)
        if (!parsed.ok) {
          corrupt.push({ modelId, id: stem, code: 'CORRUPT', reason: parsed.reason })
          continue
        }
        entries.push({ id: stem, modelId, file: full, bytes: fstat.size, meta: parsed.meta, program: parsed.program, clip: parsed.clip })
      }
    }
    return { entries, corrupt }
  }

  function writeIndex(entriesArg) {
    try {
      const entries = Array.isArray(entriesArg) ? entriesArg : scan().entries
      const metas = entries.map((e) => publicMeta(e.meta, e.bytes))
      metas.sort((a, b) => (b.createdAt - a.createdAt) || cmpStr(a.id, b.id))
      atomicWrite(indexFile, JSON.stringify({ version: WORKSHOP_INDEX_VERSION, updatedAt: getNow(), entries: metas }))
      return { ok: true }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function persistEntry(entry) {
    const txt = JSON.stringify({ format: WORKSHOP_ENTRY_FORMAT, formatVersion: 1, meta: entry.meta, program: entry.program, clip: entry.clip })
    atomicWrite(entry.file, txt)
    entry.bytes = Buffer.byteLength(txt, 'utf8')
    return entry.bytes
  }

  function readEntry(modelId, id) {
    if (!ID_RE.test(id)) return { ok: false, code: 'NOT_FOUND', reason: 'motion entry not found' }
    const file = entryFile(modelId, id)
    if (!fs.existsSync(file)) return { ok: false, code: 'NOT_FOUND', reason: 'motion entry not found' }
    let raw
    try { raw = fs.readFileSync(file, 'utf8') } catch {
      return { ok: false, code: 'CORRUPT', reason: 'entry file is unreadable' }
    }
    const parsed = parseEntryPayload(raw, modelId, id)
    if (!parsed.ok) return { ok: false, code: 'CORRUPT', reason: parsed.reason }
    return { ok: true, entry: { id, modelId, file, bytes: Buffer.byteLength(raw, 'utf8'), meta: parsed.meta, program: parsed.program, clip: parsed.clip } }
  }

  function enforceLimits(protectedId, protectedModelId) {
    const evicted = []
    let entries = scan().entries
    let totalBytes = entries.reduce((sum, e) => sum + e.bytes, 0)
    const over = () => entries.length > maxEntries || totalBytes > maxBytes
    while (over()) {
      const candidates = entries
        .filter((e) => !(e.meta.id === protectedId && e.meta.modelId === protectedModelId))
        .sort((a, b) => (a.meta.usedAt - b.meta.usedAt) || (a.meta.createdAt - b.meta.createdAt) || cmpStr(a.meta.id, b.meta.id))
      if (candidates.length === 0) break
      const victim = candidates[0]
      try { fs.unlinkSync(victim.file) } catch (err) { if (err.code !== 'ENOENT') throw err }
      try { fs.rmdirSync(path.dirname(victim.file)) } catch {}
      entries = entries.filter((e) => e !== victim)
      totalBytes -= victim.bytes
      evicted.push(victim.meta.id)
    }
    return evicted
  }

  function save(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const nameRes = validateWorkshopName(p.name)
      if (!nameRes.ok) return nameRes
      const mi = validateModelId(p.modelId)
      if (!mi.ok) return mi
      const mh = validateModelHash(p.modelHash)
      if (!mh.ok) return mh
      const spec = checkWorkshopSpec(p.program)
      if (!spec.ok) return spec
      const program = spec.program
      if (program.name === undefined) program.name = nameRes.value
      const cat = p.catalog !== undefined ? p.catalog : defaultCatalog
      if (!cat) return { ok: false, code: 'CATALOG_REQUIRED', reason: 'workshop save requires a rig catalog' }
      if (!isPlainObject(cat) || cat.ok === false) return { ok: false, code: 'CATALOG_UNAVAILABLE', reason: 'rig catalog is unavailable' }
      if (typeof cat.modelId === 'string' && cat.modelId && cat.modelId !== mi.value) {
        return { ok: false, code: 'MODEL_MISMATCH', reason: 'catalog modelId does not match the requested model' }
      }
      if (typeof cat.modelHash === 'string' && cat.modelHash && cat.modelHash !== mh.value) {
        return { ok: false, code: 'MODEL_MISMATCH', reason: 'catalog modelHash does not match the requested modelHash' }
      }
      const validated = validateMotionProgram(program, cat)
      if (!validated.ok) {
        return {
          ok: false, code: validated.code || 'INVALID_PROGRAM',
          reason: validated.retry_reason || 'motion program rejected', path: validated.path, validation: validated,
        }
      }
      const compiled = compileMotionProgram(program, cat)
      if (!compiled.ok) {
        return {
          ok: false, code: compiled.code || 'INVALID_PROGRAM',
          reason: compiled.retry_reason || 'motion program failed to compile', path: compiled.path, validation: compiled,
        }
      }
      const clip = compiled.clip
      const programHash = sha256Hex(canonicalize(program))
      const id = sha256Hex(canonicalize({ modelId: mi.value, program }))
      const ts = getNow()
      const existing = scan()
      const same = existing.entries.find((e) => e.meta.id === id && e.meta.modelId === mi.value) || null
      for (const e of existing.entries) {
        if (e.meta.modelId === mi.value && e.meta.id !== id && e.meta.name === nameRes.value) {
          return { ok: false, code: 'DUPLICATE_NAME', reason: 'a workshop motion with this name already exists for the model' }
        }
      }
      const meta = {
        id,
        name: nameRes.value,
        modelId: mi.value,
        modelHash: mh.value,
        createdAt: same ? same.meta.createdAt : ts,
        usedAt: ts,
        updatedAt: ts,
        source: 'workshop',
        status: 'ok',
        hash: id,
        programHash,
        disabled: false,
        disabledReason: null,
      }
      const text = JSON.stringify({ format: WORKSHOP_ENTRY_FORMAT, formatVersion: 1, meta, program, clip })
      const bytes = Buffer.byteLength(text, 'utf8')
      if (bytes > maxBytes) return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'motion entry exceeds maxBytes' }
      const file = entryFile(mi.value, id)
      atomicWrite(file, text)
      const evicted = enforceLimits(id, mi.value)
      writeIndex()
      if (!fs.existsSync(file)) {
        return { ok: false, code: 'LIMIT_EXCEEDED', reason: 'motion entry could not be retained within limits', evicted }
      }
      const result = { ok: true, id, entry: publicMeta(meta, bytes) }
      if (evicted.length) result.evicted = evicted
      return result
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function resolveEntry(input = {}, touch) {
    const p = isPlainObject(input) ? input : {}
    const mi = validateModelId(p.modelId)
    if (!mi.ok) return mi
    const got = readEntry(mi.value, p.id)
    if (!got.ok) return got
    const entry = got.entry
    const explicitHash = typeof p.modelHash === 'string' && p.modelHash ? p.modelHash : ''
    const cat = p.catalog !== undefined ? p.catalog : defaultCatalog
    let incompatibleReason = null
    if (explicitHash && entry.meta.modelHash !== explicitHash) incompatibleReason = 'modelHash mismatch'
    if (!incompatibleReason && cat && isPlainObject(cat) && cat.ok !== false) {
      if (typeof cat.modelHash === 'string' && cat.modelHash && entry.meta.modelHash !== cat.modelHash) {
        incompatibleReason = 'catalog modelHash mismatch'
      } else if (typeof cat.modelId === 'string' && cat.modelId && entry.meta.modelId !== cat.modelId) {
        incompatibleReason = 'modelId mismatch'
      } else {
        const v = validateMotionProgram(entry.program, cat)
        if (!v.ok) incompatibleReason = 'control validation failed: ' + (v.code || 'INVALID')
      }
    }
    if (incompatibleReason) {
      if (!(entry.meta.disabled === true && entry.meta.disabledReason === 'manual')) {
        entry.meta.disabled = true
        entry.meta.disabledReason = 'incompatible'
        entry.meta.incompatibleReason = incompatibleReason
        entry.meta.updatedAt = getNow()
        persistEntry(entry)
        writeIndex()
      }
      return { ok: false, code: 'INCOMPATIBLE', reason: 'motion is incompatible with the current model (' + incompatibleReason + ')' }
    }
    if (entry.meta.disabled === true) {
      return { ok: false, code: 'DISABLED', reason: 'motion is disabled' + (entry.meta.disabledReason ? ': ' + entry.meta.disabledReason : '') }
    }
    let clip
    if (cat && isPlainObject(cat) && cat.ok !== false) {
      const compiled = compileMotionProgram(entry.program, cat)
      if (!compiled.ok) {
        return { ok: false, code: 'INCOMPATIBLE', reason: 'motion failed to compile against the current catalog (' + (compiled.code || 'INVALID') + ')' }
      }
      clip = compiled.clip
    } else {
      clip = entry.clip
    }
    if (touch) {
      const ts = getNow()
      entry.meta.usedAt = ts
      entry.meta.updatedAt = ts
      persistEntry(entry)
      writeIndex()
    }
    return { ok: true, entry: publicMeta(entry.meta, entry.bytes), clip }
  }

  function load(input = {}) {
    try { return resolveEntry(input, true) } catch (err) { return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) } }
  }

  function preview(input = {}) {
    try { return resolveEntry(input, false) } catch (err) { return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) } }
  }

  function list(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const includeDisabled = p.includeDisabled === true
      let modelIdOpt = null
      if (p.modelId !== undefined && p.modelId !== null && p.modelId !== '') {
        const mi = validateModelId(p.modelId)
        if (!mi.ok) return mi
        modelIdOpt = mi.value
      }
      const cat = p.catalog !== undefined ? p.catalog : defaultCatalog
      const validCat = cat && isPlainObject(cat) && cat.ok !== false ? cat : null
      const catId = validCat && typeof validCat.modelId === 'string' && validCat.modelId ? validCat.modelId : ''
      const catHash = validCat && typeof validCat.modelHash === 'string' && validCat.modelHash ? validCat.modelHash : ''
      const scopeModelId = modelIdOpt || catId || null
      const explicitHash = typeof p.modelHash === 'string' && p.modelHash ? p.modelHash : ''
      const sc = scan(modelIdOpt)
      let mutated = false
      const outEntries = []
      for (const e of sc.entries) {
        let incompatibleReason = null
        const inScope = !scopeModelId || e.meta.modelId === scopeModelId
        if (inScope) {
          if (explicitHash && e.meta.modelHash !== explicitHash) incompatibleReason = 'modelHash mismatch'
          if (!incompatibleReason && validCat) {
            if (catId && catId !== e.meta.modelId) {
              // Only reachable when the caller explicitly scoped to a model
              // different from the default catalog's model.
              if (modelIdOpt === e.meta.modelId) incompatibleReason = 'modelId mismatch'
            } else {
              if (catHash && catHash !== e.meta.modelHash) incompatibleReason = 'catalog modelHash mismatch'
              else {
                const v = validateMotionProgram(e.program, validCat)
                if (!v.ok) incompatibleReason = 'control validation failed: ' + (v.code || 'INVALID')
              }
            }
          }
        }
        if (incompatibleReason && e.meta.disabled !== true) {
          e.meta.disabled = true
          e.meta.disabledReason = 'incompatible'
          e.meta.incompatibleReason = incompatibleReason
          e.meta.updatedAt = getNow()
          persistEntry(e)
          mutated = true
        }
        const effectiveDisabled = e.meta.disabled === true || incompatibleReason !== null
        if (effectiveDisabled && !includeDisabled) continue
        const pm = publicMeta(e.meta, e.bytes)
        if (incompatibleReason) {
          pm.disabled = true
          pm.disabledReason = 'incompatible'
          pm.incompatible = true
          pm.incompatibleReason = incompatibleReason
        }
        outEntries.push(pm)
      }
      if (mutated) writeIndex()
      outEntries.sort((a, b) => (b.createdAt - a.createdAt) || cmpStr(a.id, b.id))
      const totalBytes = sc.entries.reduce((sum, e) => sum + e.bytes, 0)
      return { ok: true, entries: outEntries, total: outEntries.length, totalBytes, corrupt: sc.corrupt }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function disable(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const mi = validateModelId(p.modelId)
      if (!mi.ok) return mi
      const got = readEntry(mi.value, p.id)
      if (!got.ok) return got
      const entry = got.entry
      entry.meta.disabled = true
      entry.meta.disabledReason = 'manual'
      delete entry.meta.incompatibleReason
      entry.meta.updatedAt = getNow()
      persistEntry(entry)
      writeIndex()
      return { ok: true, entry: publicMeta(entry.meta, entry.bytes) }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function enable(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const mi = validateModelId(p.modelId)
      if (!mi.ok) return mi
      const got = readEntry(mi.value, p.id)
      if (!got.ok) return got
      const entry = got.entry
      const explicitHash = typeof p.modelHash === 'string' && p.modelHash ? p.modelHash : ''
      const cat = p.catalog !== undefined ? p.catalog : defaultCatalog
      let incompatibleReason = null
      if (explicitHash && entry.meta.modelHash !== explicitHash) incompatibleReason = 'modelHash mismatch'
      if (!incompatibleReason && cat && isPlainObject(cat) && cat.ok !== false) {
        if (typeof cat.modelId === 'string' && cat.modelId && entry.meta.modelId !== cat.modelId) incompatibleReason = 'modelId mismatch'
        else if (typeof cat.modelHash === 'string' && cat.modelHash && entry.meta.modelHash !== cat.modelHash) incompatibleReason = 'catalog modelHash mismatch'
        else {
          const v = validateMotionProgram(entry.program, cat)
          if (!v.ok) incompatibleReason = 'control validation failed: ' + (v.code || 'INVALID')
        }
      }
      if (incompatibleReason) {
        if (!(entry.meta.disabled === true && entry.meta.disabledReason === 'incompatible')) {
          entry.meta.disabled = true
          entry.meta.disabledReason = 'incompatible'
          entry.meta.incompatibleReason = incompatibleReason
          entry.meta.updatedAt = getNow()
          persistEntry(entry)
          writeIndex()
        }
        return { ok: false, code: 'INCOMPATIBLE', reason: 'motion is incompatible with the current model (' + incompatibleReason + ')' }
      }
      if (entry.meta.disabled === true || entry.meta.disabledReason) {
        entry.meta.disabled = false
        entry.meta.disabledReason = null
        delete entry.meta.incompatibleReason
        entry.meta.updatedAt = getNow()
        persistEntry(entry)
        writeIndex()
      }
      return { ok: true, entry: publicMeta(entry.meta, entry.bytes) }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function remove(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const mi = validateModelId(p.modelId)
      if (!mi.ok) return mi
      if (!ID_RE.test(p.id)) return { ok: false, code: 'NOT_FOUND', reason: 'motion entry not found' }
      const file = entryFile(mi.value, p.id)
      if (!fs.existsSync(file)) return { ok: false, code: 'NOT_FOUND', reason: 'motion entry not found' }
      try { fs.unlinkSync(file) } catch (err) {
        if (err.code === 'ENOENT') return { ok: false, code: 'NOT_FOUND', reason: 'motion entry not found' }
        throw err
      }
      try { fs.rmdirSync(path.dirname(file)) } catch {}
      writeIndex()
      return { ok: true, id: p.id }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function repair() {
    try {
      fs.mkdirSync(motionsRoot, { recursive: true })
      const sc = scan()
      const metas = sc.entries.map((e) => publicMeta(e.meta, e.bytes))
      metas.sort((a, b) => (b.createdAt - a.createdAt) || cmpStr(a.id, b.id))
      writeIndex(sc.entries)
      return {
        ok: true,
        entries: metas,
        corrupt: sc.corrupt,
        totalBytes: sc.entries.reduce((sum, e) => sum + e.bytes, 0),
        indexRebuilt: true,
      }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function stats() {
    try {
      const sc = scan()
      const enabled = sc.entries.filter((e) => e.meta.disabled !== true).length
      const disabled = sc.entries.length - enabled
      const incompatible = sc.entries.filter((e) => e.meta.disabled === true && e.meta.disabledReason === 'incompatible').length
      const totalBytes = sc.entries.reduce((sum, e) => sum + e.bytes, 0)
      return {
        ok: true,
        entries: sc.entries.length,
        count: sc.entries.length,
        enabled,
        disabled,
        incompatible,
        corrupt: sc.corrupt.length,
        totalBytes,
        bytes: totalBytes,
        maxEntries,
        maxBytes,
      }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  function validateOutDir(outDir) {
    if (typeof outDir !== 'string' || !outDir.trim() || outDir.includes('\u0000')) {
      return { ok: false, code: 'E_INVALID_OUTDIR', reason: 'outDir must be a non-empty directory path' }
    }
    const resolved = path.resolve(outDir)
    const parts = resolved.split(/[\\/]+/).filter(Boolean).map((s) => s.toLowerCase())
    for (let i = 0; i + 2 < parts.length; i++) {
      if (parts[i] === 'assets' && parts[i + 1] === 'live2d' && parts[i + 2] === 'model') {
        return { ok: false, code: 'E_MODEL_DIR', reason: 'outDir must not be inside assets/live2d/model' }
      }
    }
    const motionsAbs = path.resolve(motionsRoot)
    if (resolved === motionsAbs || resolved.startsWith(motionsAbs + path.sep)) {
      return { ok: false, code: 'E_INVALID_OUTDIR', reason: 'outDir must be independent of the workshop state directory' }
    }
    if (fs.existsSync(resolved)) {
      let st
      try { st = fs.statSync(resolved) } catch {
        return { ok: false, code: 'E_INVALID_OUTDIR', reason: 'outDir is not accessible' }
      }
      if (!st.isDirectory()) return { ok: false, code: 'E_INVALID_OUTDIR', reason: 'outDir exists and is not a directory' }
    }
    return { ok: true, dir: resolved }
  }

  function exportMotion3(input = {}) {
    try {
      const p = isPlainObject(input) ? input : {}
      const outRes = validateOutDir(p.outDir)
      if (!outRes.ok) return outRes
      const loaded = resolveEntry(p, false)
      if (!loaded.ok) return loaded
      const motion3 = buildMotion3(loaded.clip)
      const group = WORKSHOP_EXPORT_PREFIX + loaded.entry.hash
      const filename = group + '.motion3.json'
      const outDir = outRes.dir
      const target = path.join(outDir, filename)
      if (path.dirname(target) !== outDir) return { ok: false, code: 'E_INVALID_OUTDIR', reason: 'invalid export target' }
      fs.mkdirSync(outDir, { recursive: true })
      if (fs.existsSync(target)) return { ok: false, code: 'E_EXISTS', reason: 'refusing to overwrite an existing motion3 file' }
      const text = JSON.stringify(motion3, null, 2) + '\n'
      try {
        fs.writeFileSync(target, text, { encoding: 'utf8', flag: 'wx' })
      } catch (err) {
        if (err.code === 'EEXIST') return { ok: false, code: 'E_EXISTS', reason: 'refusing to overwrite an existing motion3 file' }
        throw err
      }
      return {
        ok: true,
        path: target,
        group,
        curves: motion3.Curves.length,
        bytes: Buffer.byteLength(text, 'utf8'),
        id: loaded.entry.id,
      }
    } catch (err) {
      return { ok: false, code: 'STORAGE_ERROR', reason: safeErr(err) }
    }
  }

  return { save, list, load, delete: remove, disable, enable, preview, exportMotion3, repair, stats }
}
