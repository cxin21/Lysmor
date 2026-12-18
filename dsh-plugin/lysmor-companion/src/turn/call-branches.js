/** 通话版本绑定分支管理器：DSH 本地子代理会话作为可见分支。
 *
 * 不变量：
 *  - 只从主 W 创建；永不从分支再建分支（由调用方只传 W 保证）。
 *  - 分支绑定到 W 的已完成轮次边界：最后一条 turn/end 事件的 seq（与 DSH fork 继承的 seed 边界一致）。
 *    W 完成新的轮次后该版本变化，旧分支冻结不再发送请求；fork 自身写入父会话的 subagent/catalog
 *    等元数据事件不改变版本，不会误杀正在回答的分支。
 *  - 旧分支不删除、不归档；只冻结 metadata / 超时 interrupt 在途。
 *  - 同 W 版本 + 同角色/范围 + 健康才复用同一 childId（sendMessage 冷恢复）。
 *  - 所有 host 交互通过注入，便于单测；真实 host 见 index.js。
 */

const ROLE_LABEL = {
  listener: '通话导演',
  speaker: '语音表达',
  talk: '通话闲聊',
  meeting: '会议记录',
}

/** W 的完成轮次版本：最后一条 turn/end 的 seq；尚无完成轮次为 0。
 *  这正是 DSH fork 的 seed 边界（forkAsOf 之前最后一条 turn/end），因此同一版本意味着分支继承的上下文相同。
 *  父会话因建立子代理而追加的 subagent/catalog 等元数据事件不会改变该值。 */
export function branchConversationVersion(session) {
  try {
    if (!session) return null
    let events = null
    if (typeof session.ownEvents === 'function') events = session.ownEvents()
    else if (Array.isArray(session.events)) events = session.events
    if (events) {
      let last = 0
      for (let i = events.length - 1; i >= 0; i--) {
        const ev = events[i]
        if (ev && ev.type === 'turn/end') {
          const seq = Number(ev.seq)
          if (Number.isFinite(seq) && seq >= 0) { last = seq; break }
        }
      }
      return last
    }
    const n = session.seq
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
  } catch { return null }
}

function defaultRandomId() {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') return globalThis.crypto.randomUUID()
  } catch { /* fallback */ }
  return 'br-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}

function safeRole(role) {
  const r = String(role || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')
  return r || 'branch'
}

function shortToken(randomId) {
  const raw = String(randomId()).toLowerCase().replace(/[^a-z0-9]/g, '')
  return (raw.slice(-8) || 'id').padEnd(8, '0')
}

function textFromBlocks(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
  }
  return parts.join('\n').trim()
}

export function createCallBranchManager(options) {
  const o = options && typeof options === 'object' ? options : {}
  const host = o.host && typeof o.host === 'object' ? o.host : null
  const getConfig = typeof o.getConfig === 'function' ? o.getConfig : () => ({})
  const now = typeof o.now === 'function' ? o.now : () => Date.now()
  const randomId = typeof o.randomId === 'function' ? o.randomId : defaultRandomId
  const onRecord = typeof o.onRecord === 'function' ? o.onRecord : null
  const branches = new Map()      // lockKey -> current BranchRecord
  const byChild = new Map()       // childId -> BranchRecord (含 frozen 旧分支)
  const records = []              // 有界审计记录（保留活跃与最近冻结项，最多 MAX_RECORDS）
  const pending = new Map()       // childId -> pending request
  const locks = new Map()         // lockKey -> latest promise marker
  let disposed = false
  let lastError = null
  let unsubscribeEnd = null
  const MAX_RECORDS = 300

  function pruneRecords() {
    if (records.length <= MAX_RECORDS) return
    const excess = records.length - MAX_RECORDS
    let removed = 0
    for (let i = 0; i < records.length && removed < excess;) {
      const rec = records[i]
      if (!rec || rec.state === 'active') { i += 1; continue }
      records.splice(i, 1)
      if (byChild.get(rec.childId) === rec) byChild.delete(rec.childId)
      if (rec.key && branches.get(rec.key) === rec) branches.delete(rec.key)
      removed += 1
    }
  }

  function readCfg() {
    try {
      const c = getConfig()
      return c && typeof c === 'object' ? c : {}
    } catch { return {} }
  }

  function latestSeq(parentAgent) {
    if (!parentAgent) return null
    let seq
    if (host && typeof host.latestSeq === 'function') {
      try { seq = host.latestSeq(parentAgent) } catch { seq = undefined }
    } else {
      try { seq = branchConversationVersion(parentAgent && parentAgent.session) } catch { seq = undefined }
    }
    return typeof seq === 'number' && Number.isFinite(seq) && seq >= 0 ? seq : null
  }

  function available() {
    if (disposed || !host) return false
    try {
      if (typeof host.available === 'function') return host.available() !== false
      return true
    } catch { return false }
  }

  function roleLabel(role) {
    return ROLE_LABEL[role] || role || 'branch'
  }

  function freeze(record, reason) {
    if (!record) return
    if (record.state === 'active') {
      record.state = 'frozen'
      record.frozenReason = String(reason || 'frozen')
      record.frozenAt = now()
    }
  }

  function armPending(childId, timeoutMs, signal) {
    return new Promise((resolve, reject) => {
      if (disposed) { reject(new Error('branch-disposed')); return }
      if (signal && signal.aborted) { reject(new Error('branch-aborted')); return }
      const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2500
      let settled = false
      let timer = null
      const entry = {
        resolve: (value) => { if (settled) return; settled = true; cleanup(); resolve(value) },
        reject: (err) => { if (settled) return; settled = true; cleanup(); reject(err) },
        timeout: () => {
          if (settled) return
          settled = true
          cleanup()
          try { host && typeof host.interrupt === 'function' && host.interrupt(childId) } catch { /* ignore */ }
          reject(new Error('branch-timeout'))
        },
        abort: () => {
          if (settled) return
          settled = true
          cleanup()
          try { host && typeof host.interrupt === 'function' && host.interrupt(childId) } catch { /* ignore */ }
          reject(new Error('branch-aborted'))
        },
      }
      function cleanup() {
        if (timer !== null) { clearTimeout(timer); timer = null }
        if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', entry.abort)
        if (pending.get(childId) === entry) pending.delete(childId)
      }
      pending.set(childId, entry)
      timer = setTimeout(() => entry.timeout(), ms)
      if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', entry.abort, { once: true })
    })
  }

  function failPending(childId, err) {
    const entry = pending.get(childId)
    if (entry) entry.reject(err instanceof Error ? err : new Error(String(err)))
  }

  function handleChildEnd(info) {
    try {
      if (!info || typeof info !== 'object') return
      const childId = String(info.id || info.childId || '')
      if (!childId) return
      const entry = pending.get(childId)
      if (entry) {
        if (info.stopReason !== 'completed') {
          entry.reject(new Error('branch-stop:' + String(info.stopReason || 'unknown')))
          return
        }
        const text = textFromBlocks(info.lastAssistantMessage)
        if (!text) { entry.reject(new Error('branch-empty')); return }
        entry.resolve({ text, stopReason: 'completed', runId: info.runId })
      }
    } catch { /* 事件处理失败只影响本次 pending 超时 */ }
  }

  if (host && typeof host.onChildEnd === 'function') {
    try { unsubscribeEnd = host.onChildEnd((info) => handleChildEnd(info)) } catch { unsubscribeEnd = null }
  }

  function withLock(key, fn) {
    const prev = locks.get(key) || Promise.resolve()
    const run = prev.catch(() => {}).then(fn)
    const marker = run.then(() => {}, () => {})
    locks.set(key, marker)
    marker.then(() => { if (locks.get(key) === marker) locks.delete(key) })
    return run
  }

  function makeRecord({ role, scopeKey, key, parentId, seq, label, maxTokens }) {
    const id = String(randomId())
    const short = shortToken(() => id)
    const safeRoleName = safeRole(role).slice(0, 16)
    const name = (safeRoleName + '-' + short).slice(0, 32)
    const rec = {
      role,
      scopeKey,
      key,
      childId: id,
      name,
      label: String(label || (roleLabel(role) + ' · ' + new Date().toISOString().slice(11, 19))).slice(0, 120),
      parentSessionId: parentId,
      baseSeq: seq,
      state: 'active',
      createdAt: now(),
      lastUsedAt: now(),
      requests: 0,
      maxTokens: Number.isFinite(maxTokens) ? maxTokens : undefined,
      frozenReason: null,
    }
    return rec
  }

  async function doStart(record, parentAgent, prompt, timeoutMs, signal) {
    const childId = record.childId
    const wait = armPending(childId, timeoutMs, signal)
    wait.catch(() => {})
    const cfg = readCfg()
    try {
      const p = host.start({
        childId,
        name: record.name,
        label: record.label,
        provider: String(cfg.provider || 'fork'),
        parentAgent,
        prompt,
        maxTokens: record.maxTokens,
        signal,
      })
      if (p && typeof p.catch === 'function') p.catch(() => {})
      await p
    } catch (e) {
      failPending(childId, e)
      await wait.catch(() => {})
      throw e
    }
    return await wait
  }

  async function doSend(record, parentAgent, prompt, timeoutMs, signal) {
    const childId = record.childId
    const wait = armPending(childId, timeoutMs, signal)
    wait.catch(() => {})
    try {
      const p = host.send({
        parentAgent,
        childId,
        prompt,
        signal,
      })
      if (p && typeof p.catch === 'function') p.catch(() => {})
      await p
    } catch (e) {
      failPending(childId, e)
      await wait.catch(() => {})
      throw e
    }
    return await wait
  }

  async function requestLocked(input) {
    if (disposed) return { ok: false, error: 'branch-disposed' }
    if (!available()) return { ok: false, unavailable: true, error: 'branch-unavailable' }
    const cfg = readCfg()
    const role = String(input.role || 'listener')
    const parentAgent = input.parentAgent
    const parentId = String((parentAgent && (parentAgent.id || (parentAgent.session && parentAgent.session.id) || (parentAgent.session && parentAgent.session.header && parentAgent.session.header.id))) || '')
    if (!parentId) return { ok: false, error: 'branch-no-parent' }
    const scopeKey = String(input.scopeKey || role)
    const key = role + '|' + parentId + '|' + scopeKey
    const prompt = String(input.prompt == null ? '' : input.prompt)
    if (!prompt.trim()) return { ok: false, error: 'branch-empty-prompt' }
    const roleTimeout = role === 'listener' ? cfg.listenerTimeoutMs
      : role === 'speaker' ? cfg.speakerTimeoutMs
      : role === 'talk' ? cfg.talkTimeoutMs
      : role === 'meeting' ? cfg.meetingTimeoutMs : 5000
    const defaultTimeout = Number.isFinite(roleTimeout) && roleTimeout > 0 ? roleTimeout : 12000
    const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0 ? input.timeoutMs : defaultTimeout
    const maxTokens = Number.isFinite(input.maxTokens) && input.maxTokens > 0 ? input.maxTokens : undefined
    const attempts = cfg.retryStaleOnce === false ? 1 : 2
    let record = branches.get(key) || null
    for (let attempt = 0; attempt < attempts; attempt++) {
      const seq = latestSeq(parentAgent)
      if (seq === null) return { ok: false, error: 'branch-no-seq' }
      if (record) {
        if (record.state === 'active' && record.parentSessionId === parentId && record.baseSeq === seq) {
          try {
            const out = await doSend(record, parentAgent, prompt, timeoutMs, input.signal)
            const after = latestSeq(parentAgent)
            if (after === null || after !== record.baseSeq) {
              const staleRec = record
              freeze(staleRec, 'stale')
              lastError = 'stale'
              record = null
              if (attempt + 1 < attempts) continue
              return { ok: false, stale: true, error: 'branch-stale', branch: staleRec }
            }
            record.requests += 1
            record.lastUsedAt = now()
            return { ok: true, text: out.text, branch: record, reused: true, stopReason: out.stopReason }
          } catch (e) {
            const msg = String((e && e.message) || e)
            freeze(record, msg.startsWith('branch-timeout') ? 'timeout' : (msg.startsWith('branch-aborted') ? 'aborted' : 'error'))
            record.errors = (record.errors || 0) + 1
            lastError = msg
            // 模型偶发只产出 reasoning 块、没有最终 text 块（branch-empty）：视为该次响应无效，
            // 用同一 W 版本重拉一条新分支再问一次（旧分支冻结保留）；不在旧分支上重放避免污染历史。
            if (msg === 'branch-empty' && attempt + 1 < attempts) { record = null; continue }
            return { ok: false, error: msg.startsWith('branch-timeout') ? 'branch-timeout' : (msg.startsWith('branch-aborted') ? 'branch-aborted' : 'branch-failed'), message: msg, branch: record }
          }
        }
        if (record.state === 'active' && record.baseSeq !== seq) freeze(record, 'stale')
        record = null
      }
      const fresh = makeRecord({ role, scopeKey, key, parentId, seq, label: input.label, maxTokens })
      branches.set(key, fresh)
      byChild.set(fresh.childId, fresh)
      records.push(fresh)
      pruneRecords()
      try { if (onRecord) onRecord(fresh) } catch { /* 持久 registry 失败不影响分支创建 */ }
      record = fresh
      try {
        const out = await doStart(fresh, parentAgent, prompt, timeoutMs, input.signal)
        const after = latestSeq(parentAgent)
        if (after === null || after !== fresh.baseSeq) {
          freeze(fresh, 'stale')
          lastError = 'stale'
          if (attempt + 1 < attempts) { record = null; continue }
          return { ok: false, stale: true, error: 'branch-stale', branch: fresh }
        }
        fresh.requests += 1
        fresh.lastUsedAt = now()
        return { ok: true, text: out.text, branch: fresh, reused: false, stopReason: out.stopReason }
      } catch (e) {
        const msg = String((e && e.message) || e)
        freeze(fresh, msg.startsWith('branch-timeout') ? 'timeout' : (msg.startsWith('branch-aborted') ? 'aborted' : 'error'))
        fresh.errors = (fresh.errors || 0) + 1
        lastError = msg
        if (msg === 'branch-empty' && attempt + 1 < attempts) { record = null; continue }
        return { ok: false, error: msg.startsWith('branch-timeout') ? 'branch-timeout' : (msg.startsWith('branch-aborted') ? 'branch-aborted' : 'branch-failed'), message: msg, branch: fresh }
      }
    }
    return { ok: false, error: 'branch-failed', message: 'exhausted' }
  }

  function request(input) {
    const it = input && typeof input === 'object' ? input : {}
    const role = String(it.role || 'listener')
    const parentId = String((it.parentAgent && (it.parentAgent.id || (it.parentAgent.session && it.parentAgent.session.id) || (it.parentAgent.session && it.parentAgent.session.header && it.parentAgent.session.header.id))) || 'unknown')
    const scopeKey = String(it.scopeKey || role)
    const key = role + '|' + parentId + '|' + scopeKey
    return withLock(key, () => requestLocked(Object.assign({}, it, { role, scopeKey })))
  }

  function isBranchChild(id) {
    return byChild.has(String(id == null ? '' : id))
  }

  function branchForChild(id) {
    return byChild.get(String(id == null ? '' : id)) || null
  }

  /** 注册旧分支（例如插件重启后从持久 registry 恢复 childId 映射）；不发送、不删除。 */
  function rememberChild(childId, meta) {
    const id = String(childId || '')
    if (!id || byChild.has(id)) return
    const rec = Object.assign({
      role: 'listener', scopeKey: 'legacy', key: 'legacy|' + id, childId: id,
      name: id, label: '历史分支', parentSessionId: '', baseSeq: -1,
      state: 'frozen', createdAt: now(), lastUsedAt: now(), requests: 0, frozenReason: 'legacy',
    }, meta && typeof meta === 'object' ? meta : {})
    byChild.set(id, rec)
    records.push(rec)
    pruneRecords()
  }

  function list() {
    return records.map(r => ({
      role: r.role, scopeKey: r.scopeKey, childId: r.childId, name: r.name, label: r.label,
      parentSessionId: r.parentSessionId, baseSeq: r.baseSeq, state: r.state,
      createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, requests: r.requests,
      frozenReason: r.frozenReason || null, errors: r.errors || 0,
    }))
  }

  function status() {
    let active = 0
    let frozen = 0
    for (const r of records) { if (r.state === 'active') active += 1; else frozen += 1 }
    return {
      enabled: readCfg().enabled !== false,
      available: available(),
      active,
      frozen,
      pending: pending.size,
      total: records.length,
      lastError: lastError || null,
    }
  }

  function dispose() {
    disposed = true
    for (const [id, entry] of [...pending]) {
      try { entry.reject(new Error('branch-disposed')) } catch { /* ignore */ }
      try { host && typeof host.interrupt === 'function' && host.interrupt(id) } catch { /* ignore */ }
    }
    pending.clear()
    try { if (typeof unsubscribeEnd === 'function') unsubscribeEnd() } catch { /* ignore */ }
    unsubscribeEnd = null
  }

  return {
    request,
    handleChildEnd,
    isBranchChild,
    branchForChild,
    rememberChild,
    list,
    status,
    dispose,
    latestSeq,
    _records: records,
    _byChild: byChild,
  }
}
