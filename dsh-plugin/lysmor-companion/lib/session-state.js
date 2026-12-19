/** 会话状态唯一纯模块（E9）：active/primary 判定、确定性选举与绑定/解绑状态迁移。
 *
 *  存储形状保持历史契约：store[sid] = { bound, rational, control, ... } + store.__primary = sid | ''。
 *  规则：
 *   - 显式认领语义优先：读取路径只认显式 __primary（非空字符串）；空串/缺失表示无主，绝不按 bound 自动选举。
 *   - 任意时刻最多一个普通 bound 会话 active（control 会话由插件托管，始终 active 且不参与 primary 选举）。
 *   - isActiveSession：普通会话必须 bound 且 sid === 显式 primary 才 active。
 *   - 绑定新会话时若无显式 primary，新会话成为 primary；已有 primary 不抢占（takeover 才接管）。
 *   - 解绑 primary 时确定性选举下一个 bound 或清空为 ''；非 primary 解绑不动 primary。
 *   - syncPrimary 仅供显式迁移调用：可确定性选举并写回；读取路径不得悄悄选举。
 *   - 清空用空串 '' 而不是 delete：index.js 的 saveStore 以 loadStore()+STORE 合并跨进程写入，delete 会被磁盘旧值复活。
 *  纯函数不读写文件；调用方决定何时 saveStore。
 */

export const PRIMARY_KEY = '__primary'

function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v) }

export function primaryRaw(store) {
  if (!isObj(store)) return ''
  const v = store[PRIMARY_KEY]
  return typeof v === 'string' ? v : ''
}

function isEligibleBound(store, sid) {
  if (!sid || sid === PRIMARY_KEY) return false
  const st = store && store[sid]
  return isObj(st) && st.bound === true && st.control !== true
}

/** 确定性候选：全部 bound 且非 control 的会话，按 sid 字典序排序；excludeSid 用于解绑时排除自身。 */
export function boundCandidateSids(store, excludeSid) {
  if (!isObj(store)) return []
  const ex = excludeSid == null ? '' : String(excludeSid)
  return Object.keys(store).filter((sid) => sid !== ex && isEligibleBound(store, sid)).sort()
}

/** 生效的 primary：只返回显式 __primary（空串/缺失=无主），读取绝不自动选举。 */
export function effectivePrimary(store) {
  return primaryRaw(store)
}

/** 兼容旧名：读取当前生效 primary（空串表示未指定/无主）。 */
export function primarySid(store) {
  return effectivePrimary(store)
}

export function isActiveSession(sid, store) {
  if (!sid || sid === PRIMARY_KEY) return false
  const st = store && store[sid]
  if (!isObj(st) || st.bound !== true) return false
  if (st.control === true) return true
  return effectivePrimary(store) === String(sid)
}

/** 确定性选举：显式 primary 若存在且不是 excludeSid 则保留；否则取排除 excludeSid 后字典序第一个 bound 非 control 会话，没有则 ''。 */
export function electNextPrimary(store, excludeSid) {
  const ex = excludeSid == null ? '' : String(excludeSid)
  const raw = primaryRaw(store)
  if (raw && raw !== ex) return raw
  const cands = boundCandidateSids(store, ex)
  return cands.length ? cands[0] : ''
}

/** 是否存在显式 primary 字段（包括空串 ''：表示用户/插件已明确选择无主）。 */
export function hasExplicitPrimary(store) {
  return isObj(store) && Object.prototype.hasOwnProperty.call(store, PRIMARY_KEY)
}

/** 旧状态文件迁移：只在“完全没有 __primary 字段且存在 bound 候选”时确定性选举并写回。
 *  返回 { changed, primary }。文件读取方（index.js 的 loadStore）负责把 changed 的状态落盘；
 *  纯读取/测试路径不自动调用，避免破坏显式空主语义。 */
export function migrateLegacyPrimary(store) {
  if (!isObj(store)) return { changed: false, primary: '' }
  if (hasExplicitPrimary(store)) return { changed: false, primary: primaryRaw(store) }
  const cands = boundCandidateSids(store)
  if (!cands.length) return { changed: false, primary: '' }
  const pri = syncPrimary(store)
  return { changed: true, primary: pri }
}

/** 显式迁移用：已有显式 primary 保留；否则确定性选举第一个 bound 并写回（空则 ''）。读取路径不要调用。 */
export function syncPrimary(store) {
  if (!isObj(store)) return ''
  const raw = primaryRaw(store)
  if (raw) { store[PRIMARY_KEY] = raw; return raw }
  const cands = boundCandidateSids(store)
  const pri = cands.length ? cands[0] : ''
  store[PRIMARY_KEY] = pri
  return pri
}

/** 绑定/解绑状态迁移（就地修改 store）。bound:true 时可带 takeover:true 抢占 primary。 */
export function setBound(store, sid, bound, opts) {
  if (!isObj(store) || !sid) return store
  const key = String(sid)
  const st = isObj(store[key]) ? store[key] : (store[key] = {})
  if (bound === false) {
    st.bound = false
    const raw = primaryRaw(store)
    if (raw === key) {
      // 解绑 primary：确定性选举下一个 bound 或清空为 ''
      const next = boundCandidateSids(store, key)[0] || ''
      store[PRIMARY_KEY] = next
    }
    return store
  }
  st.bound = true
  if (st.control === true) return store
  if (opts && opts.takeover === true) { store[PRIMARY_KEY] = key; return store }
  const raw = primaryRaw(store)
  if (!raw) store[PRIMARY_KEY] = key
  return store
}

/** /lysmor on 语义：抢占（takeover）或只在无主时认领；绑定 + 成为 primary。 */
export function claimPrimary(store, sid, takeover) {
  if (!isObj(store) || !sid) return { ok: false, existing: null }
  const key = String(sid)
  const existing = effectivePrimary(store)
  if (existing && existing !== key && !takeover) return { ok: false, existing }
  const st = isObj(store[key]) ? store[key] : (store[key] = {})
  store[PRIMARY_KEY] = key
  st.bound = true
  return { ok: true, previous: existing || null, sid: key }
}

/** 统一会话视图：sessionUpdate / sessionsList / rational 路由共用，保证返回字段一致。 */
export function sessionView(store, sid) {
  const key = sid == null ? '' : String(sid)
  const st = (isObj(store) && isObj(store[key])) ? store[key] : {}
  const pri = effectivePrimary(store)
  return {
    sessionId: key || null,
    bound: st.bound === true,
    rational: st.rational === true,
    control: st.control === true,
    primary: pri || null,
    active: key ? isActiveSession(key, store) : false,
  }
}
