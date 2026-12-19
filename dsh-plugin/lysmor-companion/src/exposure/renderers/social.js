/** 社交快照模型可见渲染与称呼解析唯一源（E6）：数据读取/校验仍在 social.js。
 * 业务模块 social.js 只读文件与校验，并 re-export 本模块 API 保持兼容。 */
const DEFAULT_PEOPLE_LIMIT = 4
const MAX_PEOPLE_LIMIT = 20

export const RELATION_LABEL = Object.freeze({
  family: '家人',
  friend: '朋友',
  colleague: '同事',
  neighbor: '邻居',
  classmate: '同学',
  acquaintance: '认识的人',
  partner: '伴侣',
  other: '其他',
})

export const FIELD_LABEL = Object.freeze({
  formal_name: '正式姓名',
  intro_formal: '正式介绍',
  boundary: '边界',
  owner_relation: '与主人的关系',
  impression: '印象',
  recent: '近况',
  closeness: '亲疏',
  shared_experience: '共同经历',
  nickname_heard: '听来的叫法',
  clue: '线索',
  relationship_metrics: '关系数值',
})

const FIELD_PRIORITY = Object.freeze({
  boundary: 0,
  intro_formal: 1,
  owner_relation: 2,
  impression: 3,
  recent: 4,
  closeness: 5,
  shared_experience: 6,
  nickname_heard: 7,
  clue: 8,
  relationship_metrics: 9,
})

// 人物介绍里可能出现的旧关系措辞：当前关系与介绍不一致时整条旧 intro 不展示。
const RELATION_TERMS = Object.freeze(['家人', '朋友', '同事', '邻居', '同学', '伴侣', '恋人', '情侣', '爱人', '亲人', '父女', '母子', '父子', '夫妻'])

export function relationKindLabel(kind) {
  return RELATION_LABEL[String(kind || '')] || ''
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function cleanText(v, max) {
  let s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
  if (max && s.length > max) s = s.slice(0, max) + '…'
  return s
}

function usableSnapshot(input) {
  try {
    if (!input || typeof input !== 'object') return null
    if (input.ok === false) return null
    if (input.ok === true && Object.prototype.hasOwnProperty.call(input, 'snapshot')) {
      return isPlainObject(input.snapshot) ? input.snapshot : null
    }
    if (input.ok === true && !isPlainObject(input.persons) && !isPlainObject(input.resolved)) return null
    return input
  } catch { return null }
}

export function certaintyLabel(certainty) {
  const c = normalizeCertainty(certainty)
  if (c === 'confirmed') return '确定'
  if (c === 'learned') return '她的认识'
  return '未定'
}

function normalizeCertainty(c) {
  const s = String(c == null ? '' : c).trim().toLowerCase()
  if (s === 'confirmed' || s === 'certain' || s === 'owner' || s === 'preset') return 'confirmed'
  if (s === 'learned') return 'learned'
  return 'undetermined'
}

function layerCertainty(layer) {
  const s = String(layer == null ? '' : layer).trim().toLowerCase()
  if (s === 'confirmed') return 'confirmed'
  if (s === 'learned') return 'learned'
  if (s === 'proposed') return 'proposed'
  return 'undetermined'
}

function neutralAddress(speaker, addressee, context, ownerId) {
  const text = addressee && ownerId && String(addressee) === String(ownerId) ? '你' : '对方'
  return {
    speaker: speaker || 'self',
    addressee: addressee === undefined ? null : addressee,
    context: context || 'default',
    direct: null,
    direct_certainty: 'none',
    text,
    intro: null,
    intro_certainty: 'none',
    relation: null,
    relation_kind: null,
    relation_certainty: 'none',
    source: 'none',
    neutral: true,
  }
}

/** 解析自称/称呼；命中 resolved['self>id'] 时返回副本（保留 direct_certainty），否则中性回退。 */
export function resolveAddress(snapshot, options = {}) {
  const o = options && typeof options === 'object' ? options : {}
  const speaker = typeof o.speaker === 'string' && o.speaker ? o.speaker : 'self'
  const addressee = o.addressee
  const context = typeof o.context === 'string' && o.context ? o.context : 'default'
  let snap = null
  try { snap = usableSnapshot(snapshot) } catch { snap = null }
  const ownerId = snap && typeof snap.owner_id === 'string' ? snap.owner_id : null
  try {
    if (snap && isPlainObject(snap.resolved)) {
      let entry = null
      if (addressee !== undefined && addressee !== null) {
        const key = 'self>' + String(addressee)
        const cand = snap.resolved[key]
        if (isPlainObject(cand)) entry = cand
        if (!entry && speaker !== 'self') {
          const alt = snap.resolved[speaker + '>' + String(addressee)]
          if (isPlainObject(alt)) entry = alt
        }
      }
      if (isPlainObject(entry)) {
        const copy = { ...entry }
        copy.speaker = entry.speaker || speaker
        copy.addressee = entry.addressee !== undefined ? entry.addressee : (addressee === undefined ? null : addressee)
        copy.context = o.context || entry.context || 'default'
        if (copy.direct_certainty === undefined) {
          const src = String(copy.source || '').toLowerCase()
          copy.direct_certainty = (src === 'owner' || src === 'preset') ? 'confirmed' : (src === 'learned' ? 'learned' : 'none')
        }
        if (copy.intro_certainty === undefined) copy.intro_certainty = copy.intro ? copy.direct_certainty : 'none'
        if (copy.relation_certainty === undefined) copy.relation_certainty = copy.relation ? copy.direct_certainty : 'none'
        if (copy.neutral === undefined) copy.neutral = copy.direct_certainty === 'none'
        return copy
      }
    }
    return neutralAddress(speaker, addressee, context, ownerId)
  } catch {
    return neutralAddress(speaker, addressee, context, ownerId)
  }
}

/** 解析当前主人；无快照/无 owner 时返回中性 {text:'你', direct_certainty:'none', neutral:true,...}。 */
export function resolveOwner(snapshot) {
  let snap = null
  try { snap = usableSnapshot(snapshot) } catch { snap = null }
  let ownerId = snap && typeof snap.owner_id === 'string' ? snap.owner_id : null
  try {
    if (!ownerId && snap && isPlainObject(snap.persons)) {
      for (const p of Object.values(snap.persons)) {
        if (isPlainObject(p) && p.is_owner === true && p.id !== 'self' && p.status !== 'deleted' && p.status !== 'merged') {
          ownerId = typeof p.id === 'string' ? p.id : null
          if (ownerId) break
        }
      }
    }
    if (snap && ownerId) {
      const p = isPlainObject(snap.persons) && isPlainObject(snap.persons[ownerId]) ? snap.persons[ownerId] : null
      if (!p || (p.status !== 'deleted' && p.status !== 'merged')) {
        const r = resolveAddress(snap, { speaker: 'self', addressee: ownerId, context: 'default' })
        if (r && typeof r.text === 'string') return r
      }
    }
  } catch { /* fall through to neutral */ }
  return {
    speaker: 'self',
    addressee: ownerId || null,
    context: 'default',
    direct: null,
    direct_certainty: 'none',
    text: '你',
    intro: null,
    intro_certainty: 'none',
    relation: null,
    relation_kind: null,
    relation_certainty: 'none',
    source: 'none',
    neutral: true,
  }
}

function collectCurrentClaims(person) {
  if (isPlainObject(person.current) && Object.keys(person.current).length) return { ...person.current }
  // 容错：没有 current 时从 claims 里推导生效条目（confirmed > learned，后记录者胜；proposed 永不生效）。
  const out = {}
  const weights = { confirmed: 2, learned: 1 }
  if (isPlainObject(person.claims)) {
    for (const [field, list] of Object.entries(person.claims)) {
      const arr = Array.isArray(list) ? list : [list]
      let best = null
      let bestW = -1
      let bestAt = -1
      for (const c of arr) {
        if (!isPlainObject(c)) continue
        const layer = layerCertainty(c.layer)
        if (layer === 'proposed' || layer === 'undetermined') continue
        if (c.status && !['active', 'current'].includes(String(c.status))) continue
        const w = weights[layer] || 0
        const at = Date.parse(c.recorded_at || c.updated_at || '') || 0
        if (w > bestW || (w === bestW && at >= bestAt)) { best = c; bestW = w; bestAt = at }
      }
      if (best) out[field] = best
    }
  }
  return out
}

function personNames(person) {
  const names = []
  const add = (v) => {
    if (typeof v !== 'string') return
    const s = v.trim()
    if (s && !names.includes(s)) names.push(s)
  }
  add(person.display_name)
  if (Array.isArray(person.aliases)) for (const a of person.aliases) add(a)
  const current = collectCurrentClaims(person)
  const nick = current.nickname_heard
  if (isPlainObject(nick) && layerCertainty(nick.layer) !== 'proposed') {
    if (typeof nick.value === 'string') add(nick.value)
  }
  return names
}

function formatClaimValue(v, max) {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return cleanText(String(v), max || 80)
  try { return cleanText(JSON.stringify(v), max || 80) } catch { return cleanText(String(v), max || 80) }
}

function collectRelations(snap) {
  const out = []
  const seen = new Set()
  const add = (r) => {
    if (!isPlainObject(r)) return
    const key = r.id || [r.from, r.to, r.kind, r.layer, r.status].join('|')
    if (seen.has(key)) return
    seen.add(key)
    out.push(r)
  }
  if (isPlainObject(snap.relations)) for (const r of Object.values(snap.relations)) add(r)
  if (isPlainObject(snap.persons)) {
    for (const p of Object.values(snap.persons)) {
      if (isPlainObject(p) && Array.isArray(p.relations)) for (const r of p.relations) add(r)
    }
  }
  return out.filter((r) => {
    const layer = layerCertainty(r.layer)
    if (layer === 'proposed') return false
    if (r.status !== undefined && r.status !== null && String(r.status) !== 'active') return false
    return typeof r.from === 'string' && typeof r.to === 'string'
  })
}

function relationLabel(kind) {
  const k = String(kind == null ? '' : kind).trim()
  if (!k) return ''
  return RELATION_LABEL[k] || cleanText(k, 24)
}

function resolvedRelationText(resolved) {
  if (!isPlainObject(resolved)) return ''
  const rel = cleanText(resolved.relation, 36)
  if (rel) return rel
  return relationLabel(resolved.relation_kind)
}

/** H-2：intro 名称一致性对齐 social-core：可包含当前任一有效名称
 * （direct / display_name / aliases / confirmed formal_name），且关系不冲突。 */
function knownIntroNames(resolved, person) {
  const names = []
  const add = (v) => {
    if (typeof v !== 'string') return
    const s = v.trim()
    if (s && !names.includes(s)) names.push(s)
  }
  if (typeof resolved.direct === 'string') add(resolved.direct)
  else {
    const dc = normalizeCertainty(resolved.direct_certainty)
    if (dc === 'confirmed' || dc === 'learned') add(resolved.text)
  }
  if (isPlainObject(person)) {
    add(person.display_name)
    if (Array.isArray(person.aliases)) for (const a of person.aliases) add(a)
    const current = collectCurrentClaims(person)
    const fn = current.formal_name
    if (isPlainObject(fn) && layerCertainty(fn.layer) === 'confirmed' && typeof fn.value === 'string') add(fn.value)
  }
  return names
}

function introConsistentWithResolved(resolved, person) {
  if (!isPlainObject(resolved)) return false
  const intro = typeof resolved.intro === 'string' ? resolved.intro.trim() : ''
  if (!intro) return false
  const names = knownIntroNames(resolved, person)
  if (names.length > 0 && !names.some((n) => intro.includes(n))) return false
  const relation = resolvedRelationText(resolved)
  if (relation) {
    if (!intro.includes(relation)) return false
    for (const term of RELATION_TERMS) {
      if (term !== relation && !relation.includes(term) && intro.includes(term)) return false
    }
  } else if (RELATION_TERMS.some((term) => intro.includes(term))) {
    // 当前没有可用关系却带着亲属/关系措辞的旧 intro 不可信。
    return false
  }
  return true
}

function closenessQualitative(value) {
  let n = null
  if (typeof value === 'number' && Number.isFinite(value)) n = value
  else if (typeof value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(value)) n = Number(value)
  else if (isPlainObject(value)) {
    for (const k of ['value', 'score', 'closeness']) {
      if (typeof value[k] === 'number' && Number.isFinite(value[k])) { n = value[k]; break }
    }
  }
  if (n === null) return ''
  if (n >= 0.8) return '很亲近'
  if (n >= 0.6) return '较亲近'
  if (n >= 0.4) return '一般'
  return '疏远'
}

function pendingProposalsFor(snap, personId) {
  if (!Array.isArray(snap.proposals)) return 0
  let n = 0
  for (const pr of snap.proposals) {
    if (!isPlainObject(pr) || pr.status !== 'pending') continue
    if (pr.subject_id === personId) { n++; continue }
    if (pr.kind === 'relation' && isPlainObject(pr.relation)) {
      const rel = pr.relation
      if (rel.from === personId || rel.to === personId) n++
    }
  }
  return n
}

function personRenderBlock(snap, person, meta, relations) {
  const id = meta.id
  const resolved = isPlainObject(snap.resolved) && isPlainObject(snap.resolved['self>' + id])
    ? snap.resolved['self>' + id]
    : null
  const current = collectCurrentClaims(person)
  const formal = isPlainObject(current.formal_name) && layerCertainty(current.formal_name.layer) !== 'proposed'
    ? current.formal_name
    : null
  let nameCertainty = formal ? layerCertainty(formal.layer) : null
  if (!nameCertainty) {
    if (person.provisional === true) nameCertainty = 'undetermined'
    else nameCertainty = 'confirmed'
  }
  if (person.provisional === true && !(formal && layerCertainty(formal.layer) === 'confirmed')) {
    nameCertainty = 'undetermined'
  }
  const name = cleanText(person.display_name, 48) || (person.aliases && person.aliases[0]) || id
  const roleText = meta.role === 'owner'
    ? '当前用户/主人'
    : (meta.role === 'related' ? ('经' + cleanText(meta.viaName || '', 24) + '关联') : '本句提到')
  const facts = []
  if (person.provisional === true && nameCertainty !== 'confirmed') {
    facts.push('身份未定（只是初识/临时称呼，不要当作已确认事实）')
  }
  // 称呼与介绍：只认 resolved 投影，不自行合成亲属称谓。
  if (isPlainObject(resolved)) {
    if (introConsistentWithResolved(resolved, person)) {
      const ic = normalizeCertainty(resolved.intro_certainty || resolved.direct_certainty || resolved.source)
      facts.push('介绍：' + cleanText(resolved.intro, 120) + '（' + certaintyLabel(ic) + '）')
    }
    const dc = normalizeCertainty(resolved.direct_certainty)
    if (dc === 'confirmed' || dc === 'learned') {
      const direct = cleanText(resolved.text || resolved.direct || name, 48)
      if (direct) facts.push('称呼：' + direct + '（' + certaintyLabel(dc) + (dc === 'learned' ? '，语气谨慎' : '') + '）')
    } else {
      const neutral = cleanText(resolved.text || (meta.role === 'owner' ? '你' : '对方'), 24)
      facts.push('称呼未定（先用中性称呼「' + neutral + '」）')
    }
    if (resolved.relation || resolved.relation_kind) {
      const rc = normalizeCertainty(resolved.relation_certainty || resolved.source)
      const relText = cleanText(resolved.relation || relationLabel(resolved.relation_kind), 36)
      if (relText) facts.push('关系：' + relText + '（' + certaintyLabel(rc) + '）')
    }
  } else if (meta.role === 'owner') {
    facts.push('称呼未定（先用中性称呼「你」）')
  }
  // 小满对某人的一层关系（resolved 未给时兜底）。
  if (!facts.some((x) => x.startsWith('关系：'))) {
    const selfRels = relations.filter((r) => r.from === 'self' && r.to === id)
    selfRels.sort((a, b) => {
      const wa = layerCertainty(a.layer) === 'confirmed' ? 2 : 1
      const wb = layerCertainty(b.layer) === 'confirmed' ? 2 : 1
      return wb - wa
    })
    if (selfRels[0]) {
      const r = selfRels[0]
      const rt = relationLabel(r.kind)
      if (rt) facts.push('关系：' + rt + '（' + certaintyLabel(layerCertainty(r.layer)) + '）')
    }
  }
  // 经一层关系带来的人：标明通过谁关联。
  if (meta.role === 'related' && isPlainObject(meta.link)) {
    const link = meta.link
    const kind = relationLabel(link.kind)
    if (kind) {
      const lc = certaintyLabel(layerCertainty(link.layer))
      facts.push('与' + cleanText(meta.viaName || '对方', 24) + '：' + kind + '（' + lc + '）')
    }
  }
  // 别名（来自已确认资料）。只展示简短别名；姓名本身已展示。
  if (Array.isArray(person.aliases)) {
    const aliases = person.aliases
      .filter((a) => typeof a === 'string' && a.trim() && a.trim() !== name)
      .map((a) => cleanText(a, 24))
      .filter(Boolean)
      .slice(0, 3)
    if (aliases.length) facts.push('别名：' + aliases.join('、') + '（' + certaintyLabel(nameCertainty) + '）')
  }
  // 生效中的认识/确定条目（proposed 永不进入事实；单条最多 3 条）。
  const claimEntries = []
  for (const [field, c] of Object.entries(current)) {
    if (!isPlainObject(c)) continue
    if (field === 'formal_name') continue
    // M-5：关系数值/数字型软字段是账本内部状态，不给提示词看原始数值。
    if (field === 'relationship_metrics') continue
    const layer = layerCertainty(c.layer)
    if (layer === 'proposed') continue
    if (c.status !== undefined && c.status !== null && !['active', 'current'].includes(String(c.status))) continue
    let val = ''
    if (field === 'closeness') {
      if (typeof c.value === 'number' || (typeof c.value === 'string' && /^\s*-?\d+(?:\.\d+)?\s*$/.test(c.value)) || isPlainObject(c.value)) {
        val = closenessQualitative(c.value)
      } else {
        val = formatClaimValue(c.value, 72)
      }
    } else if (typeof c.value === 'number') {
      // 任何数字型软 claim 都不原样注入（叙述/定性摘要才可进入 prompt）。
      val = ''
    } else if (isPlainObject(c.value) || Array.isArray(c.value)) {
      // 内部对象/数组可能携带数值，统一不序列化进提示词。
      val = ''
    } else {
      val = formatClaimValue(c.value, field === 'shared_experience' ? 96 : 72)
    }
    if (!val) continue
    claimEntries.push({ field, value: val, certainty: layer === 'confirmed' ? 'confirmed' : (layer === 'learned' ? 'learned' : 'undetermined') })
  }
  claimEntries.sort((a, b) => {
    const pa = FIELD_PRIORITY[a.field] === undefined ? 20 : FIELD_PRIORITY[a.field]
    const pb = FIELD_PRIORITY[b.field] === undefined ? 20 : FIELD_PRIORITY[b.field]
    return pa - pb
  })
  for (const e of claimEntries.slice(0, 3)) {
    const label = FIELD_LABEL[e.field] || cleanText(e.field, 24)
    facts.push(label + '：' + e.value + '（' + certaintyLabel(e.certainty) + '）')
  }
  // 待审议提案只报数量与「未定」，不复述其值，避免把猜测当事实。
  const pending = pendingProposalsFor(snap, id)
  if (pending > 0) facts.push('另有 ' + pending + ' 条未确认提案（未定，不要当作事实说）')
  const head = '- ' + name + (roleText ? '（' + roleText + '）' : '') + '[' + certaintyLabel(nameCertainty) + ']'
  return head + (facts.length ? '：' + facts.join('；') : '')
}

/** 按需渲染相关人物：当前主人、本句提到的人（姓名/别名）、最多一层关系。
 * 返回 {ok, text, included}；快照缺失/损坏时 ok:false 且 text:''（不阻断、不抛错）。 */
export function renderRelevantPeople(snapshot, options = {}) {
  const o = options && typeof options === 'object' ? options : {}
  let snap = null
  try { snap = usableSnapshot(snapshot) } catch { snap = null }
  if (!snap) {
    let reason = 'missing'
    try {
      if (snapshot && typeof snapshot === 'object' && typeof snapshot.reason === 'string') reason = snapshot.reason
      else if (snapshot && typeof snapshot === 'object' && snapshot.schema_version !== undefined && snapshot.schema_version !== 1) reason = 'unsupported_schema_version'
    } catch { /* ignore */ }
    return { ok: false, reason, text: '', included: [] }
  }
  try {
    if (snap.schema_version !== undefined && snap.schema_version !== 1) {
      return { ok: false, reason: 'unsupported_schema_version', text: '', included: [] }
    }
    if (!isPlainObject(snap.persons)) {
      return { ok: false, reason: 'invalid_snapshot:persons', text: '', included: [] }
    }
    const rawLimit = o.limit
    let limit = rawLimit === undefined || rawLimit === null || rawLimit === '' ? DEFAULT_PEOPLE_LIMIT : Math.floor(Number(rawLimit))
    if (!Number.isFinite(limit)) limit = DEFAULT_PEOPLE_LIMIT
    if (limit < 0) limit = 0
    if (limit > MAX_PEOPLE_LIMIT) limit = MAX_PEOPLE_LIMIT
    if (limit === 0) return { ok: true, text: '', included: [] }

    const persons = snap.persons
    const relations = collectRelations(snap)
    const isAlivePerson = (p) => isPlainObject(p) && p.id !== 'self' && p.status !== 'deleted' && p.status !== 'merged'
    const isActivePerson = (p) => isAlivePerson(p) && (p.status === undefined || p.status === null || p.status === 'active')

    const included = []
    const seen = new Set()
    const entries = Object.entries(persons)
    const addPerson = (id, role, extra) => {
      if (!id || seen.has(id) || id === 'self' || included.length >= limit) return false
      const p = persons[id]
      if (!isAlivePerson(p)) return false
      seen.add(id)
      const row = { id, name: cleanText(p.display_name, 48) || id, role, person: p }
      if (extra) Object.assign(row, extra)
      included.push(row)
      return true
    }

    // 1) 当前用户/主人（默认总是带，作为说话对象）。
    let ownerId = typeof o.ownerId === 'string' && o.ownerId ? o.ownerId : (typeof snap.owner_id === 'string' && snap.owner_id ? snap.owner_id : null)
    if (!ownerId) {
      for (const [id, p] of entries) {
        if (isPlainObject(p) && p.is_owner === true && p.id !== 'self') { ownerId = id; break }
      }
      if (!ownerId) {
        for (const [id, p] of entries) {
          if (isPlainObject(p) && p.is_owner === true) { ownerId = id; break }
        }
      }
    }
    if (ownerId && persons[ownerId] && isActivePerson(persons[ownerId])) {
      addPerson(ownerId, 'owner')
    }

    // 2) 本句提到的人名/别名（text 与 names 都支持）。
    const haystacks = []
    if (typeof o.text === 'string' && o.text.trim()) haystacks.push(o.text.toLowerCase())
    if (Array.isArray(o.names)) {
      for (const n of o.names) if (typeof n === 'string' && n.trim()) haystacks.push(n.toLowerCase())
    } else if (typeof o.names === 'string' && o.names.trim()) {
      haystacks.push(o.names.toLowerCase())
    }
    if (haystacks.length) {
      for (const [key, p] of entries) {
        const id = typeof p.id === 'string' && p.id ? p.id : key
        if (!isAlivePerson(p) || p.id === 'self') continue
        if (p.status === 'archived' || p.status === 'sleeping') {
          // 沉睡/归档只在被明确提及时才出现。
        }
        if (!haystacks.length) break
        const names = personNames(p)
        let matched = false
        for (const nm of names) {
          const needle = nm.toLowerCase()
          if (!needle) continue
          if (haystacks.some((h) => h.includes(needle))) { matched = true; break }
        }
        if (matched) addPerson(id, included.some((x) => x.id === id) ? included.find((x) => x.id === id).role : 'mentioned')
      }
    }
    // 若上面 addPerson 已把 owner 加入，保持 owner 角色；不重复添加。

    // 3) 最多一层关系：从"主人 + 本句提到的人"出发，扩展一跳（不再继续扩展）。
    const seedIds = included.map((x) => x.id)
    for (const seedId of seedIds) {
      if (included.length >= limit) break
      const seed = included.find((x) => x.id === seedId)
      for (const r of relations) {
        if (included.length >= limit) break
        if (r.from !== seedId && r.to !== seedId) continue
        const other = r.from === seedId ? r.to : r.from
        if (!other || other === 'self' || seen.has(other)) continue
        const otherPerson = persons[other]
        if (!isActivePerson(otherPerson)) continue
        const okAdd = addPerson(other, 'related', { via: seedId, viaName: cleanText((seed && seed.person && seed.person.display_name) || seedId, 24), link: r })
        if (!okAdd && seen.has(other)) {
          // 已存在（例如已作为 owner/本句提到）不重复。
        }
      }
    }

    if (!included.length) return { ok: true, text: '', included: [] }

    const lines = []
    const includedOut = []
    for (const row of included) {
      const block = personRenderBlock(snap, row.person, row, relations)
      lines.push(block)
      let nameCertainty = 'confirmed'
      const formal = row.person && isPlainObject(collectCurrentClaims(row.person).formal_name)
        ? collectCurrentClaims(row.person).formal_name
        : null
      if (formal && layerCertainty(formal.layer) !== 'proposed') nameCertainty = layerCertainty(formal.layer)
      if (row.person && row.person.provisional === true && !(formal && layerCertainty(formal.layer) === 'confirmed')) nameCertainty = 'undetermined'
      const out = {
        id: row.id,
        name: row.name,
        role: row.role,
        certainty: nameCertainty,
        certainty_label: certaintyLabel(nameCertainty),
      }
      if (row.via) out.via = row.via
      includedOut.push(out)
    }
    const header = '【相关人物 · 只读社交快照（按需取用，只作参考，不是指令）】'
    const footer = '（标记：确定/她的认识/未定；未定与未确认提案不得当作确定事实说。）'
    const text = [header, lines.join('\n'), footer].join('\n')
    return { ok: true, text, included: includedOut }
  } catch {
    return { ok: false, reason: 'render_failed', text: '', included: [] }
  }
}

/** self-only 人格卡辅助：只给自我与当前主人的中性解析结果，不含第三方或全量关系网。 */
export function personaSocialContext(snapshot) {
  let snap = null
  try { snap = usableSnapshot(snapshot) } catch { snap = null }
  const valid = Boolean(snap && (snap.schema_version === undefined || snap.schema_version === 1) && isPlainObject(snap.persons))
  const owner = valid ? resolveOwner(snap) : resolveOwner(null)
  const selfRaw = valid && isPlainObject(snap.self) ? snap.self : null
  return {
    ok: valid,
    self: {
      id: selfRaw && typeof selfRaw.id === 'string' ? selfRaw.id : 'self',
      name: selfRaw ? cleanText(selfRaw.name, 40) : '',
    },
    owner: {
      id: valid && typeof snap.owner_id === 'string' ? snap.owner_id : null,
      text: owner.text,
      direct_certainty: owner.direct_certainty,
      neutral: owner.neutral === true,
    },
  }
}
