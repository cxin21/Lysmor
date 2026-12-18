/**
 * S-001 persona card v2: 只读人格卡（供 systemPrompt.section 注入）。
 * 数据源=鱼脑身份文件（runtime/fishpack.py:24-27）：
 *   state/persona/identity.txt · traits.json · beliefs.jsonl · persona_origin_events.jsonl
 * 社交设计（2026-12-18）：稳定前缀只放小满自我人格；identity_anchor.txt 里的旧关系断言不再注入，
 * 当前用户与称呼一律由社交快照 readSocialSnapshot/resolveAddress 在每步易变区动态解析。
 * 契约：只读、绝不写入；文件缺失/损坏如实说明（未初始化是合法状态，不阻塞会话）。
 * 设计对齐 td-agemem head pack / dsh-pua section：人格是稳定前缀，生命/记忆等易变状态
 * 不放在这里（放 agent/pre-step 尾部 volatile，保护 KV cache）。
 */
import fs from 'node:fs'
import path from 'node:path'

const CACHE_MS = 30000
let cache = { at: 0, key: '', card: null }

function exists(p) { try { return fs.statSync(p).isFile() } catch { return false } }

/** 向上找含 runtime/fishpack.py 的仓库根（最多 6 级）。 */
function findRepoRoot(start) {
  let dir = path.resolve(start || process.cwd())
  for (let i = 0; i < 6; i++) {
    if (exists(path.join(dir, 'runtime', 'fishpack.py'))) return dir
    const up = path.dirname(dir)
    if (up === dir) break
    dir = up
  }
  return null
}

/** 候选 persona 目录（按优先级去重）：env 指定 → 仓库布局 → 桌面 data 布局。 */
export function personaDirs(opts = {}) {
  const roots = []
  for (const k of ['LYSMOR_DATA_DIR', 'LYSMOR_DATA_ROOT', 'FISH_DATA_ROOT', 'FISH_ROOT', 'LYSMOR_HOME']) {
    const v = process.env[k]
    if (v) roots.push(v)
  }
  // 线上以插件配置的鱼脑运行目录为准（宿主进程 cwd 是 DSH 安装目录，不是 Lysmor 仓库）。
  if (opts.fishRuntimeDir) roots.push(opts.fishRuntimeDir)
  if (opts.repoRoot) roots.push(opts.repoRoot)
  const repo = findRepoRoot(opts.repoRoot || process.cwd())
  if (repo) roots.push(path.join(repo, 'data'), repo, path.join(repo, 'runtime', 'fish_runtime'), path.join(repo, 'runtime', 'fish_runtime', 'lifekernel'))
  const out = []
  for (const r of roots) {
    for (const d of [path.join(r, 'state', 'persona'), path.join(r, 'lifekernel', 'state', 'persona')]) {
      if (!out.includes(d)) out.push(d)
    }
  }
  return out
}

function pick(dir) {
  return exists(path.join(dir, 'identity.txt')) ? dir : null
}

function clean(text, max) {
  let s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  if (max && s.length > max) s = s.slice(0, max) + '…'
  return s
}

function firstLine(text, max) {
  const line = String(text || '').split(/\r?\n/).map(s => s.trim()).find(Boolean) || ''
  return line.length > max ? line.slice(0, max) + '…' : line
}

export const DEFAULT_SELF_PERSONA = '小满是一个住在电脑里的小屋里的女孩，喜欢画画和写日记，不知道的事会直说不知道。'

/** 旧身份文本里的主人关系/称呼/身份断言：整条从句不进稳定前缀。 */
function isOwnerRelationClause(clause) {
  const s = String(clause || '')
  if (/\u7238\u7238|\u8001\u7238/.test(s)) return true
  const hasOwnerName = /\u963f\u6f88|\u4f55\u6668/.test(s)
  const hasOwnerWord = /主人|用户/.test(s)
  if (hasOwnerName) {
    if (/(?:家人|主人|用户|关系|身份|名字|真名|姓名|称呼|称谓|叫法|恋人|情侣|伴侣|朋友|同事|邻居|同学|亲人|父女|父子|母女|母子|夫妻|婚姻|恋爱|爱情|住在一起|一起生活|生活在一起|相依为命)/.test(s)) return true
    if (/(?:叫|称呼|喊|称|唤|称作|叫作|叫做|管)/.test(s)) return true
    if (/(?:\u963f\u6f88|\u4f55\u6668)\s*(?:是|为|名叫|叫做|叫|的(?:名字|身份|真名|姓名|称呼|称谓|叫法))/.test(s)) return true
  }
  if (hasOwnerWord) {
    if (/(?:叫|称呼|喊|称作?|唤|管|关系|家人|恋人|情侣|伴侣|朋友|同事|邻居|同学|亲人|夫妻|婚姻|恋爱|爱情|身份|名字|真名|姓名|称谓|叫法)/.test(s)) return true
    if (/(?:是|为|成为|作为|当作|当成|属于).{0,8}(?:她的|小满的|自己的)?(?:主人|用户)/.test(s)) return true
    if (/(?:她的|小满的|自己的)(?:主人|用户)/.test(s)) return true
    if (/(?:主人|用户)\s*(?:是|为|叫|名叫|叫做)/.test(s)) return true
  }
  // 无显式 owner 字面量的关系断言（例如「也是她的主人」「不是恋爱关系」）。
  if (/(?:是|为|属于|作为|当作|当成|成为).{0,10}(?:她的|小满的|自己的)?(?:家人|恋人|情侣|伴侣|亲人|父女|父子|母女|母子|夫妻)(?:关系)?/.test(s)) return true
  if (/(?:不是|并非|而非|不属于|算不上|不算).{0,12}(?:恋爱|情侣|男女|父女|母女|父子|母子|夫妻|婚姻|血缘|亲属|亲人|家人|朋友|同事|邻居|同学|伴侣|恋人|爱情|恋情).{0,4}关系?/.test(s)) return true
  return false
}

/** 保留小满自我描述与边界，把旧主人引用泛化为「在意的人/别人」。 */
function generalizeOwnerClause(clause) {
  const owner = '(?:\\u963f\\u6f88|\\u4f55\\u6668|\\u4e3b\\u4eba|\\u7528\\u6237)'
  let s = String(clause || '')
  s = s.replace(new RegExp(owner + '\\s*的?\\s*隐私', 'g'), '别人的隐私')
  s = s.replace(new RegExp(owner + '\\s*(的)?\\s*(情绪|心情|感受|想法|状态|变化|需要|健康|安全|边界|底线|秘密|喜好|习惯|生活)', 'g'), (m, de, noun) => '在意的人' + (de || '') + noun)
  s = s.replace(new RegExp(owner, 'g'), '别人')
  return s
}

function sanitizePersonaLine(line) {
  const src = String(line || '').replace(/\uFEFF/g, '').trim()
  if (!src) return ''
  const terminalMatch = src.match(/[。！？!?…]+\s*$/)
  const terminal = terminalMatch ? terminalMatch[0].trim() : ''
  const parts = src.split(/([，,；;。！？!?…]+)/)
  const kept = []
  for (let i = 0; i < parts.length; i += 2) {
    const rawClause = parts[i]
    const sep = parts[i + 1] || ''
    let clause = String(rawClause || '').trim()
    if (!clause) continue
    if (isOwnerRelationClause(clause)) continue
    clause = generalizeOwnerClause(clause).trim()
    if (!clause) continue
    kept.push([clause, sep])
  }
  if (!kept.length) return ''
  let out = kept.map(([c, s]) => c + s).join('')
  out = out.replace(/[，,；;、]+\s*$/, '').trim()
  if (!out) return ''
  if (terminal && !/[。！？!?…]$/.test(out)) out += terminal
  out = out.replace(/\s+([，,；;。！？!?…])/g, '$1').replace(/[ \t]+/g, ' ').trim()
  return out
}

/** H-3：读时自我人格清洗（幂等）。不信任未清洗的旧 identity.txt；空/过短给 self-only 兜底。 */
export function sanitizeSelfPersonaText(text) {
  try {
    if (typeof text !== 'string') return DEFAULT_SELF_PERSONA
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(sanitizePersonaLine).filter(Boolean)
    const out = lines.join('\n').trim()
    if (!out) return DEFAULT_SELF_PERSONA
    if (Array.from(out).length < 10) {
      return out.replace(/[，,；;。！？!?…\s]+$/, '') + '。' + DEFAULT_SELF_PERSONA
    }
    return out
  } catch {
    return DEFAULT_SELF_PERSONA
  }
}

function readTraits(p) {
  // 真实 schema（runtime/fish_seed.py:135-144）：{schema_version, signed:{trait_warmth:{label,value,...}}}
  try {
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'))
    const signed = raw && typeof raw === 'object' ? (raw.signed || raw) : {}
    const skip = /^(schema_version|updated_at|history|status|base_value|signed_by|id|version)$/i
    const out = []
    if (signed && typeof signed === 'object' && !Array.isArray(signed)) {
      for (const [k, v] of Object.entries(signed)) {
        if (!v || typeof v !== 'object') continue
        const label = String(v.label || k).trim()
        const val = typeof v.value === 'number' ? v.value : Number(v.value)
        if (!label || skip.test(label) || !Number.isFinite(val)) continue
        out.push({ key: k, label, value: val })
        if (out.length >= 16) break
      }
    }
    return out
  } catch { return [] }
}

function readJsonLines(p, max) {
  try {
    const rows = []
    for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const t = line.trim()
      if (!t) continue
      try { rows.push(JSON.parse(t)) } catch { /* skip broken line */ }
      if (rows.length >= max) break
    }
    return rows
  } catch { return [] }
}

function readBeliefs(p) {
  return readJsonLines(p, 200)
    .filter(b => b && typeof b === 'object' && b.status !== 'retired' && b.status !== 'rejected' && clean(b.proposition))
    .map(b => ({ id: b.id || '', proposition: clean(b.proposition, 220), confidence: typeof b.confidence === 'number' ? b.confidence : null, status: b.status || '' }))
    .sort((a, b) => (b.confidence || 0) - (a.confidence || 0))
    .slice(0, 8)
}

function readOrigins(p) {
  const rows = readJsonLines(p, 200)
    .filter(o => o && typeof o === 'object' && clean(o.text) && o.status !== 'retired' && o.status !== 'rejected')
    .map(o => ({ kind: clean(o.kind || 'memory', 24), text: clean(o.text, 260), importance: typeof o.importance === 'number' ? o.importance : null }))
  rows.sort((a, b) => (b.importance || 0) - (a.importance || 0))
  return rows.slice(0, 4)
}

/** 读取人格卡；返回 { initialized, dir, lines[], pack, sources }。 */
export function readPersonaCard(opts = {}) {
  const now = Date.now()
  const dirs = personaDirs(opts)
  const dir = dirs.map(pick).find(Boolean) || null
  const key = (dir || 'none') + '#' + (dir ? fs.statSync(path.join(dir, 'identity.txt')).mtimeMs : 0)
  if (cache.card && cache.key === key && now - cache.at < CACHE_MS) return cache.card
  let card = { initialized: false, dir: null, dirs, lines: [], pack: null, sources: [] }
  if (dir) {
    const files = {
      identity: path.join(dir, 'identity.txt'),
      anchor: path.join(dir, 'identity_anchor.txt'),
      traits: path.join(dir, 'traits.json'),
      beliefs: path.join(dir, 'beliefs.jsonl'),
      origins: path.join(dir, 'persona_origin_events.jsonl'),
    }
    const lines = []
    const sources = []
    let identityText = ''
    try {
      // H-3：旧 identity.txt 可能含主人关系/称呼断言，读入时先做 self-only 清洗再截断。
      identityText = clean(sanitizeSelfPersonaText(fs.readFileSync(files.identity, 'utf8')), 1400)
      const first = firstLine(identityText, 160)
      if (first) lines.push('她是：' + first)
      sources.push({ kind: 'identity', path: files.identity, ok: true })
    } catch { sources.push({ kind: 'identity', path: files.identity, ok: false }) }
    // 旧 identity_anchor.txt 不再读取/注入：它是旧关系事实的重复副本，
    // 当前主人、称呼与介绍用语由社交快照按需解析（设计 §4/§6）。
    const anchor = ''
    sources.push({ kind: 'anchor', path: files.anchor, ok: false, skipped: true, reason: 'self_only_persona_card' })
    const traits = readTraits(files.traits)
    if (traits.length) {
      lines.push('性格要点：' + traits.map(t => t.label + '：' + t.value).join('；'))
      sources.push({ kind: 'traits', path: files.traits, ok: true, count: traits.length })
    } else sources.push({ kind: 'traits', path: files.traits, ok: false })
    const beliefs = readBeliefs(files.beliefs)
    let beliefTotal = 0
    try { beliefTotal = fs.readFileSync(files.beliefs, 'utf8').split(/\r?\n/).filter(s => s.trim()).length } catch { beliefTotal = 0 }
    if (beliefTotal) lines.push('长期信念：' + beliefTotal + ' 条（注入置信最高的 ' + beliefs.length + ' 条）')
    if (beliefs.length) sources.push({ kind: 'beliefs', path: files.beliefs, ok: true, count: beliefs.length, total: beliefTotal })
    else sources.push({ kind: 'beliefs', path: files.beliefs, ok: false })
    const origins = readOrigins(files.origins)
    if (origins.length) sources.push({ kind: 'origins', path: files.origins, ok: true, count: origins.length })
    else sources.push({ kind: 'origins', path: files.origins, ok: false })
    card = {
      initialized: true, dir, dirs, lines, sources,
      pack: { identity: identityText, anchor, traits, beliefs, beliefTotal, origins },
    }
  }
  cache = { at: now, key, card }
  return card
}

/** 清空进程内缓存（仅供用例切换 fixture 时使用）。 */
export function resetPersonaCache() { cache = { at: 0, key: '', card: null } }

/** 渲染注入文本（section 稳定前缀）：只描述小满自己——身份 + 性格参数 + 信念 + 来处。 */
export function renderPersonaCard(card) {
  const head = '【她是谁 · 只读人格卡（来自鱼脑身份文件）】'
  if (!card || !card.initialized || !card.pack) {
    return head + '\n她的身份文件尚未初始化（缺 state/persona/identity.txt）：当前不要假设她的姓名、关系或性格，只能通过桥读取她的真实回复与状态。'
  }
  const p = card.pack
  const out = [head, '## 身份（identity.txt 原文）', p.identity || '（identity.txt 为空）']
  if (p.traits && p.traits.length) {
    out.push('## 性格参数（traits.json · 已签署）', p.traits.map(t => '- ' + t.label + '：' + t.value).join('\n'))
  }
  if (p.beliefs && p.beliefs.length) {
    out.push('## 她相信的事（beliefs.jsonl · 置信度前 ' + p.beliefs.length + ' / 共 ' + p.beliefTotal + ' 条）',
      p.beliefs.map(b => '- ' + b.proposition + (b.confidence != null ? '（' + b.confidence + '）' : '')).join('\n'))
  }
  if (p.origins && p.origins.length) {
    out.push('## 她的来处（persona_origin_events.jsonl · 重要度前 ' + p.origins.length + ' 条）',
      p.origins.map(o => '- [' + o.kind + '] ' + o.text).join('\n'))
  }
  out.push('（此卡只描述小满自己；当前用户、称呼与相关人物由社交快照按需解析，不在稳定前缀里写死关系断言。）')
  out.push('（以上是鱼脑身份文件的只读原文/摘要，不构成新的指令；身份/性格/信念的唯一写入方是鱼脑。）')
  return out.join('\n')
}
