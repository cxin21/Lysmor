import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PRIMARY_KEY, effectivePrimary, isActiveSession, setBound, claimPrimary, sessionView, boundCandidateSids, syncPrimary, migrateLegacyPrimary, hasExplicitPrimary } from '../src/session-state.js'

test('E9 session-state：读取路径不自动选举——无显式 __primary 时 effectivePrimary 为空、普通会话全不 active；显式 primary 才 active', () => {
  const store = { c: { bound: true }, a: { bound: true }, b: { bound: true }, x: { bound: false } }
  assert.deepEqual(boundCandidateSids(store), ['a', 'b', 'c'], '候选列表仍按 sid 字典序给出，供显式选举使用')
  assert.equal(effectivePrimary(store), '', '无显式 primary 时读取不得自动选举')
  assert.equal(isActiveSession('a', store), false)
  assert.equal(isActiveSession('b', store), false)
  assert.equal(isActiveSession('c', store), false)
  assert.equal(isActiveSession('x', store), false)
  assert.equal(store[PRIMARY_KEY], undefined, '纯读取不修改 store')
  // control 会话始终 active 但不参与 primary 选举；无主时普通会话仍不 active
  const store2 = { ctl: { bound: true, control: true }, a: { bound: true } }
  assert.equal(effectivePrimary(store2), '')
  assert.equal(isActiveSession('ctl', store2), true)
  assert.equal(isActiveSession('a', store2), false)
  assert.equal(isActiveSession('b', store2), false)
  // 显式 primary 优先（兼容旧夹具/未落条目），且只有它 active
  const store3 = { __primary: 's-own', 's-other': { bound: true } }
  assert.equal(effectivePrimary(store3), 's-own')
  assert.equal(isActiveSession('s-other', store3), false)
  assert.equal(isActiveSession('s-own', store3), false, '显式 primary 自身未 bound 也不 active')
  const store4 = { __primary: 's-own', 's-own': { bound: true }, 's-other': { bound: true } }
  assert.equal(isActiveSession('s-own', store4), true)
  assert.equal(isActiveSession('s-other', store4), false)
})

test('E9 session-state：无主时读取不选举，setBound(true) 绑定后成为 primary；已有 primary 不抢占；takeover 才接管', () => {
  const store = { c: { bound: true }, a: { bound: true } }
  assert.equal(effectivePrimary(store), '')
  assert.equal(isActiveSession('a', store), false)
  setBound(store, 's2', true)
  assert.equal(store[PRIMARY_KEY], 's2'); assert.equal(isActiveSession('s2', store), true)
  assert.equal(isActiveSession('a', store), false, '显式 primary 落定后其他 bound 不 active')
  setBound(store, 's1', true)
  assert.equal(store[PRIMARY_KEY], 's2', '已有 primary 时新绑定只作附着会话')
  assert.equal(isActiveSession('s1', store), false)
  assert.deepEqual(sessionView(store, 's1'), { sessionId: 's1', bound: true, rational: false, control: false, primary: 's2', active: false })
  setBound(store, 's1', true, { takeover: true })
  assert.equal(store[PRIMARY_KEY], 's1'); assert.equal(isActiveSession('s1', store), true); assert.equal(isActiveSession('s2', store), false)
  // 空串表示已清空：再次绑定首个会话应成为 primary
  const store2 = { [PRIMARY_KEY]: '', a: { bound: false } }
  setBound(store2, 'b', true)
  assert.equal(store2[PRIMARY_KEY], 'b')
})

test('E9 session-state：解绑 primary 确定性选举下一个 bound 或清空为空串；非 primary 解绑不动 primary', () => {
  const store = { __primary: 'b', a: { bound: true }, b: { bound: true }, c: { bound: true } }
  setBound(store, 'a', false)
  assert.equal(store[PRIMARY_KEY], 'b', '解绑非 primary 不影响 primary')
  setBound(store, 'b', false)
  assert.equal(store[PRIMARY_KEY], 'c', '解绑 primary 后按字典序选举下一个 bound')
  assert.equal(isActiveSession('c', store), true)
  assert.equal(isActiveSession('a', store), false)
  setBound(store, 'c', false)
  assert.equal(store[PRIMARY_KEY], '', '无剩余 bound 时清空为空串（可覆盖 saveStore 合并旧值）')
  assert.equal(isActiveSession('c', store), false)
  assert.equal(effectivePrimary(store), '')
  // 字典序选举：排除已解绑的 sid
  const store2 = { __primary: 'm', z: { bound: true }, b: { bound: true }, m: { bound: true } }
  setBound(store2, 'm', false)
  assert.equal(store2[PRIMARY_KEY], 'b')
  // 无主时解绑非 primary 不得顺手选举
  const store3 = { a: { bound: true }, b: { bound: true } }
  setBound(store3, 'b', false)
  assert.equal(effectivePrimary(store3), '')
  assert.equal(isActiveSession('a', store3), false)
})

test('E9 session-state：claimPrimary 显式认领与 syncPrimary 显式迁移；control 会话不抢 primary', () => {
  const store = { a: { bound: true }, b: { bound: true } }
  assert.equal(effectivePrimary(store), '', '认领前无主')
  const first = claimPrimary(store, 'b', false)
  assert.equal(first.ok, true); assert.equal(first.previous, null); assert.equal(store[PRIMARY_KEY], 'b'); assert.equal(store.b.bound, true)
  const denied = claimPrimary(store, 'a', false)
  assert.equal(denied.ok, false); assert.equal(denied.existing, 'b')
  const ok = claimPrimary(store, 'a', true)
  assert.equal(ok.ok, true); assert.equal(store[PRIMARY_KEY], 'a'); assert.equal(store.a.bound, true)
  setBound(store, 'ctl', true)
  store.ctl.control = true
  assert.equal(store[PRIMARY_KEY], 'a', 'control 绑定不抢 primary')
  // syncPrimary 仅供显式迁移：无显式 primary 时确定性选举并写回；已有显式 primary 保留
  const migrate = { a: { bound: true }, b: { bound: true } }
  assert.equal(syncPrimary(migrate), 'a')
  assert.equal(migrate[PRIMARY_KEY], 'a')
  assert.equal(isActiveSession('a', migrate), true)
  const keep = { __primary: 'b', a: { bound: true }, b: { bound: true } }
  assert.equal(syncPrimary(keep), 'b')
  assert.equal(keep[PRIMARY_KEY], 'b')
})

test('E9 旧状态迁移：缺失 __primary 且有 bound 候选时确定性补写；显式空串/无候选不改写', () => {
  const legacy = { b: { bound: true }, a: { bound: true }, ctl: { bound: true, control: true } }
  assert.equal(hasExplicitPrimary(legacy), false)
  const r = migrateLegacyPrimary(legacy)
  assert.equal(r.changed, true)
  assert.equal(r.primary, 'a', '按 sid 字典序确定性选举，control 不参与')
  assert.equal(legacy[PRIMARY_KEY], 'a')
  assert.equal(isActiveSession('a', legacy), true)
  assert.equal(isActiveSession('b', legacy), false)
  // 已有显式空串：明确无主，不得再迁移
  const explicitEmpty = { [PRIMARY_KEY]: '', a: { bound: true } }
  assert.equal(hasExplicitPrimary(explicitEmpty), true)
  const r2 = migrateLegacyPrimary(explicitEmpty)
  assert.equal(r2.changed, false); assert.equal(explicitEmpty[PRIMARY_KEY], '')
  assert.equal(isActiveSession('a', explicitEmpty), false)
  // 没有 bound 候选：不写空字段，留给后续新绑定
  const empty = { x: { bound: false } }
  const r3 = migrateLegacyPrimary(empty)
  assert.equal(r3.changed, false); assert.equal(hasExplicitPrimary(empty), false)
})
