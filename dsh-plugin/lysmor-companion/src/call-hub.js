/** 全局通话控制面：同一个宿主进程内只有一个活动通话，控制会话固定放在内置工作区 Lysmor-Sessions。
 *  本模块不接触麦克风/浏览器：只持有控制会话身份、生命周期（start/heartbeat/end/TTL）与语音文本投递。
 *  宿主服务按需从 ctx 读取；测试可注入 fake ctx，不要求真实 DSH 进程。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { sanitizeAddresseeEvidence, vocativeHit } from './turn/addressee.js'
import { EXPOSURE_MANIFEST } from './exposure/index.js'
import { compileRule } from './exposure/compile.js'
import { contextText } from './exposure/context.js'

export const BUILTIN_WORKSPACE_NAME = 'Lysmor-Sessions'

/** 仅对 control:true 会话注入的操作性契约（不是人格内容；理智模式下也应保留）。 */
export const CALL_CONTROL_PROMPT = compileRule(EXPOSURE_MANIFEST, 'rule.call-control.system')

export function normalizeCallMode(mode) {
  return mode === 'voice' || mode === 'video' ? mode : null
}

/**
 * 全局通话控制会话的声纹/说话人门。
 * 仅当声纹匹配主人、或文本明确称呼她（唤醒词/称呼）时允许投递；
 * 旁人（profileMatched && owner=false）、低分、灰区、未知一律忽略。
 * 侧车不可用（未拿到任何声学证据）默认放行但标记 voiceprint-unavailable-open，避免侧车故障导致整通电话失声；
 * 需要严格模式时在 addressee.speaker.failCloseOnUnavailable=true。
 * 未携带 addressee 证据的旧客户端/内部调用保持旧行为（allow）。
 */
export function controlVoiceprintDecision(text, raw, addresseeConfig) {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { allow: true, reason: 'no-evidence' }
    const ac = sanitizeAddresseeEvidence(raw)
    const cfg = addresseeConfig && typeof addresseeConfig === 'object' ? addresseeConfig : {}
    const sp = cfg.speaker && typeof cfg.speaker === 'object' ? cfg.speaker : {}
    const speakerActive = cfg.enabled !== false && sp.enabled !== false && sp.provider !== 'none'
    const wake = ac.wakeWord === true || vocativeHit(String(text == null ? '' : text), cfg.wakeWords)
    if (wake) return { allow: true, reason: 'wake', wakeWord: true }
    const match = Number.isFinite(Number(sp.matchThreshold)) ? Number(sp.matchThreshold) : 0.7
    const reject = Number.isFinite(Number(sp.rejectThreshold)) ? Number(sp.rejectThreshold) : 0.45
    let drop = ''
    // 声纹拆分侧车已按（可能按档案自相似校准过的）阈值给出最终归属；profileMatched && owner 直接信任。
    if (ac.diarized === true && ac.profileMatched === true && ac.owner === true) return { allow: true, reason: 'voiceprint-owner', ownerScore: ac.ownerScore }
    if (ac.diarized === true && ac.profileMatched === true && ac.owner !== true) drop = 'other-speaker'
    else if (!speakerActive) drop = 'voiceprint-unavailable'
    else if (ac.ownerScore !== null && ac.ownerScore <= reject) drop = 'voiceprint-other'
    else if (ac.ownerScore !== null && ac.ownerScore < match && speakerActive) drop = 'voiceprint-uncertain'
    else if (ac.ownerScore === null && ac.diarized === true) drop = 'voiceprint-unknown'
    else if (ac.ownerScore === null && speakerActive) drop = 'voiceprint-unavailable'
    if (drop) {
      const failClosed = sp.failCloseOnUnavailable === true || cfg.failCloseOnUnavailable === true
      if (drop === 'voiceprint-unavailable' && !failClosed) {
        return { allow: true, reason: 'voiceprint-unavailable-open', degraded: true, speakerLabel: ac.speakerLabel || null, speakerKey: ac.speakerKey || null, ownerScore: ac.ownerScore }
      }
      return { allow: false, reason: drop, speakerLabel: ac.speakerLabel || null, speakerKey: ac.speakerKey || null, ownerScore: ac.ownerScore }
    }
    return { allow: true, reason: 'voiceprint-owner', ownerScore: ac.ownerScore }
  } catch {
    return { allow: false, reason: 'voiceprint-error' }
  }
}

/** E10：把侧车 /call/utterance 的核验结果转成控制门证据。只信侧车响应 + 服务端已知 owner id，
 *  绝不读取客户端自证的 owner/ownerScore/profileMatched/wakeWord。
 *  - 显式 owner（label.is_owner/owner/isOwner 或 kind=owner）→ 主人放行；
 *  - 已确认匹配（kind=matched / decision=confirmed）必须 person_id 等于服务端解析出的 owner id，否则按旁人处理；
 *  - provisional/acquaintance/显式非主人 → 旁人；unknown/ambiguous/uncalibrated/opted_out → 未确认（voiceprint-unknown）；
 *  - 返回 null 表示响应不可解析（调用方按无可信证据走降级策略）。
 */
export function sidecarVoiceprintEvidence(result, ownerId) {
  try {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return null
    const label = result.label && typeof result.label === 'object' && !Array.isArray(result.label) ? result.label : {}
    const dm = result.deferred && result.deferred.match && typeof result.deferred.match === 'object' && !Array.isArray(result.deferred.match) ? result.deferred.match : {}
    const pickStr = (vals, max) => { for (const v of vals) { if (typeof v === 'string' && v.trim()) return v.trim().slice(0, max) } return '' }
    const kind = pickStr([label.kind, result.kind], 40).toLowerCase()
    const decision = pickStr([label.decision, dm.decision, result.decision], 40).toLowerCase()
    const personId = pickStr([label.person_id, result.person_id, dm.person_id], 120)
    const labelText = pickStr([label.text, label.label, result.text], 80)
    const cluster = pickStr([label.cluster, result.cluster, result.cluster_id], 120)
    const ownerIdStr = ownerId == null ? '' : String(ownerId)
    let score = null
    for (const cand of [label.ownerScore, label.owner_score, result.ownerScore, result.owner_score]) {
      if (typeof cand === 'number' && Number.isFinite(cand)) { score = Math.max(0, Math.min(1, cand)); break }
    }
    const explicitOwner = label.is_owner === true || label.isOwner === true || label.owner === true || result.is_owner === true || result.isOwner === true || result.owner === true
    const explicitNonOwner = label.is_owner === false || label.isOwner === false || label.owner === false || result.is_owner === false || result.isOwner === false || result.owner === false
    const base = { inCall: true, wakeWord: false, speakerLabel: labelText || null, speakerKey: cluster || null }
    if (explicitOwner || kind === 'owner') return Object.assign(base, { diarized: true, profileMatched: true, owner: true, ownerScore: score })
    const otherKinds = kind === 'provisional' || kind === 'acquaintance' || kind === 'other' || kind === 'other-speaker'
    if (explicitNonOwner || otherKinds || decision === 'acquaintance' || decision === 'provisional') {
      return Object.assign(base, { diarized: true, profileMatched: true, owner: false, ownerScore: score })
    }
    const confirmed = kind === 'matched' || decision === 'confirmed' || decision === 'matched'
    if (confirmed) {
      if (ownerIdStr && personId && personId === ownerIdStr) {
        return Object.assign(base, { diarized: true, profileMatched: true, owner: true, ownerScore: score, personId })
      }
      // 已确认但身份不是服务端 owner（或无法核验 owner）→ 绝不当作主人
      return Object.assign(base, { diarized: true, profileMatched: true, owner: false, ownerScore: score, personId: personId || undefined })
    }
    // unknown / uncalibrated / ambiguous / opted_out / disabled 等：有声学拆分但未确认主人
    return Object.assign(base, { diarized: true, profileMatched: false, ownerScore: null })
  } catch { return null }
}

/** 确定性分流：附和继续播报，停止命令取消当前控制轮；其余都投给控制会话。 */
export function classifyControlUtterance(text) {
  let s = String(text == null ? '' : text).trim()
  s = s.replace(/^(?:小满同学|小满|lysmor)[\s,，、:：]*/i, '').trim()
  s = s.replace(/[\s。．.!！?？~～…]+$/g, '')
  if (!s) return 'empty'
  if (/^(嗯+|恩+|哦+|噢+|啵+|好的?|好吧|好|行|可以|收到|明白|知道了|知道了啦|ok|okay|嗯哼|对)$/i.test(s)) return 'backchannel'
  if (/^(停|停下|停一下|停止|停止吧|取消|取消吧|取消任务|停止任务|别说了|别做了|别弄了|不要做了|先停|先停下|等等|等一下|等一下下|打住)$/i.test(s)) return 'stop'
  return 'message'
}

function errMsg(e) { return String((e && e.message) || e || '未知错误') }

function withTimeout(promise, ms, code) {
  let timer = null
  const timeout = new Promise(function (_, reject) {
    timer = setTimeout(function () {
      const e = new Error('timeout after ' + ms + 'ms')
      e.code = code || 'ETIMEOUT'
      reject(e)
    }, ms)
    try { if (timer && typeof timer.unref === 'function') timer.unref() } catch {}
  })
  return Promise.race([Promise.resolve(promise), timeout]).finally(function () {
    if (timer) { try { clearTimeout(timer) } catch {} }
  })
}

function svcOf(ctx, name) {
  try {
    if (ctx && typeof ctx.get === 'function') return ctx.get(name) || null
    return (ctx && ctx[name]) || null
  } catch { return null }
}

function pad2(n) { return String(n).padStart(2, '0') }

/**
 * @param {object} options
 * @param {object} options.ctx 宿主 ctx（或测试 fake ctx）
 * @param {string} options.stateDir 插件数据目录
 * @param {() => number} [options.now]
 * @param {number} [options.ttlMs]
 * @param {(level: string, msg: string) => void} [options.log]
 * @param {(sid: string) => void} [options.onControlCreated]
 * @param {(sid: string, mode: 'voice'|'video') => void} [options.onCallActive]
 * @param {(sid: string, reason?: string) => void} [options.onCallEnded]
 * @param {(sid: string) => boolean} [options.isControlBusy]
 * @param {(sid: string) => Promise<void>|void} [options.cancelControl]
 * @param {(sid: string) => boolean} [options.isControlState]
 */
export function createCallHub(options = {}) {
  const ctx = options.ctx
  const stateDir = String(options.stateDir || '')
  const now = typeof options.now === 'function' ? options.now : Date.now
  const envTtl = Number(process.env.LYSMOR_CALL_TTL_MS)
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs >= 50
    ? Math.floor(options.ttlMs)
    : (Number.isFinite(envTtl) && envTtl >= 50 ? Math.floor(envTtl) : 60000)
  const log = typeof options.log === 'function' ? options.log : function () {}
  const onControlCreated = typeof options.onControlCreated === 'function' ? options.onControlCreated : function () {}
  const onCallActive = typeof options.onCallActive === 'function' ? options.onCallActive : function () {}
  const onCallEnded = typeof options.onCallEnded === 'function' ? options.onCallEnded : function () {}
  const isControlBusy = typeof options.isControlBusy === 'function' ? options.isControlBusy : function () { return false }
  const cancelControl = typeof options.cancelControl === 'function' ? options.cancelControl : async function () {}
  const isControlState = typeof options.isControlState === 'function' ? options.isControlState : function () { return false }

  let active = null
  let workspace = null
  let workspacePending = null
  let chain = Promise.resolve()
  const controlIds = new Set()
  // E10：在途 prompt 的 AbortController；挂断时主动取消并标记 ended，避免挂断后投递/携带过期简报。
  const inflightPrompts = new Set()
  function abortInflightForCall(call) {
    if (!call) return
    for (const entry of Array.from(inflightPrompts)) {
      if (entry.callId !== call.callId && entry.sid !== call.controlSid) continue
      entry.ended = true
      try { const err = new Error('call ended'); err.code = 'E_CALL_ENDED'; entry.ac.abort(err) } catch { /* ignore */ }
    }
  }

  function enqueue(fn) {
    const run = chain.then(fn, fn)
    chain = run.then(function () {}, function () {})
    return run
  }

  function workspaceDir() { return path.join(stateDir, 'workspaces', BUILTIN_WORKSPACE_NAME) }
  function workspaceView(ws) { return ws ? { id: String(ws.id), title: String(ws.title), path: String(ws.path) } : null }

  async function ensureWorkspace() {
    if (workspace) return workspace
    if (workspacePending) return workspacePending
    workspacePending = (async function () {
      const reg = svcOf(ctx, 'workspaceRegistry')
      if (!reg || typeof reg.create !== 'function') throw new Error('宿主缺少 workspaceRegistry，无法创建内置工作区 ' + BUILTIN_WORKSPACE_NAME)
      const dir = workspaceDir()
      fs.mkdirSync(dir, { recursive: true })
      let ws = await reg.create(dir, BUILTIN_WORKSPACE_NAME)
      if (!ws) throw new Error('workspaceRegistry 未返回内置工作区 ' + BUILTIN_WORKSPACE_NAME)
      if (ws.title !== BUILTIN_WORKSPACE_NAME && typeof ws.setTitle === 'function') {
        try {
          await ws.setTitle(BUILTIN_WORKSPACE_NAME)
          if (reg.get && typeof reg.get === 'function') ws = reg.get(ws.id) || ws
        } catch (e) { log('warn', '[call-hub] 内置工作区改名失败：' + errMsg(e)) }
      }
      workspace = ws
      return ws
    })()
    try { return await workspacePending } catch (e) { workspacePending = null; throw e }
  }

  function snapshot(call, includeToken) {
    const out = {
      ok: true,
      active: !!call,
      callId: call ? call.callId : null,
      mode: call ? call.mode : 'off',
      controlSid: call ? call.controlSid : null,
      workspace: call ? call.workspace : null,
      originSid: call && call.originSid ? call.originSid : null,
      busy: !!(call && isControlBusy(call.controlSid)),
      startedAt: call ? call.startedAt : 0,
      updatedAt: call ? call.updatedAt : 0,
      ttlMs,
    }
    if (call && includeToken === true) out.callToken = call.callToken
    return out
  }

  function finishActive(reason) {
    const old = active
    if (!old || old.__ending) return false
    old.__ending = true
    // 先回调 onCallEnded（此时 active 仍指向旧通话，setVoiceMode 能识别 control 会话并走控制面清理），再清空活动状态。
    try {
      try { onCallEnded(old.controlSid, reason || 'ended') } catch (e) { log('warn', '[call-hub] onCallEnded 失败：' + errMsg(e)) }
    } finally {
      active = null
      try { controlIds.delete(old.controlSid) } catch {}
      abortInflightForCall(old)
    }
    return true
  }

  function expireIfNeeded() {
    if (!active) return false
    if (active.__ending) return false
    if ((now() - Number(active.updatedAt || 0)) < ttlMs) return false
    finishActive('expired')
    return true
  }

  async function controlSessionExists(sid) {
    const sc = svcOf(ctx, 'sessionController')
    if (!sc) return false
    let listOk = false
    if (typeof sc.list === 'function') {
      try {
        const ac = new AbortController()
        const r = await withTimeout(sc.list({}, ac.signal), 3000, 'CALL_LIST_TIMEOUT')
        const items = Array.isArray(r && r.items) ? r.items : []
        listOk = true
        if (items.some(function (x) { return x && String(x.sessionId) === String(sid) })) return true
      } catch (e) { listOk = false }
    }
    if (listOk) return false
    try {
      const sessions = svcOf(ctx, 'sessions')
      if (sessions && typeof sessions.get === 'function' && sessions.get(sid)) return true
      const ws = await ensureWorkspace()
      if (ws && Array.isArray(ws.sessionIds) && ws.sessionIds.some(function (x) { return String(x) === String(sid) })) return true
    } catch {}
    return controlIds.has(sid)
  }

  async function start(request) {
    const mode = normalizeCallMode(request && request.mode)
    if (!mode) { const e = new Error('mode 只能是 voice 或 video'); e.code = 'BAD_MODE'; throw e }
    return enqueue(async function () {
      const ws = await ensureWorkspace()
      expireIfNeeded()
      const sc = svcOf(ctx, 'sessionController')
      if (!sc || typeof sc.create !== 'function') throw new Error('宿主缺少 sessionController，无法启动通话控制会话')
      if (active) {
        const sameOwner = String((request && request.callId) || '') === String(active.callId) &&
          String((request && request.callToken) || '') === String(active.callToken || '')
        if (!sameOwner) {
          const e = new Error('已有通话进行中，请在原标签页继续或挂断')
          e.code = 'E_CALL_BUSY'
          throw e
        }
        const exists = await controlSessionExists(active.controlSid)
        if (exists) {
          const changed = active.mode !== mode
          active.mode = mode
          active.updatedAt = now()
          if (changed) {
            try { onCallActive(active.controlSid, mode) } catch (e) { log('warn', '[call-hub] onCallActive(mode) 失败：' + errMsg(e)) }
          }
          return snapshot(active, true)
        }
        finishActive('control-missing')
      }
      let created = null
      // 传全新的 sessionId 强制新建控制会话；不传时宿主会复用工作区里的空白会话。
      try { created = await withTimeout(sc.create({ workspaceId: ws.id, sessionId: 'session-' + randomUUID() }), 15000, 'CALL_CREATE_TIMEOUT') } catch (e) {
        const err = new Error('创建通话控制会话失败：' + errMsg(e)); err.code = 'CREATE_FAILED'; throw err
      }
      const controlSid = String((created && created.sessionId) || '')
      if (!controlSid) throw new Error('sessionController.create 未返回 sessionId')
      controlIds.add(controlSid)
      try { onControlCreated(controlSid) } catch (e) { log('warn', '[call-hub] onControlCreated 失败：' + errMsg(e)) }
      try {
        if (typeof sc.rename === 'function') {
          const d = new Date(now())
          await sc.rename({ sessionId: controlSid, title: '语音通话 · ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) })
        }
      } catch (e) { log('info', '[call-hub] 控制会话改名跳过：' + errMsg(e)) }
      active = {
        callId: 'call-' + randomUUID(),
        callToken: randomUUID(),
        mode,
        controlSid,
        workspace: workspaceView(ws),
        originSid: request && typeof request.originSid === 'string' ? request.originSid.trim().slice(0, 200) : '',
        originBriefSent: false,
        startedAt: now(),
        updatedAt: now(),
      }
      try { onCallActive(controlSid, mode) } catch (e) { log('warn', '[call-hub] onCallActive 失败：' + errMsg(e)) }
      return snapshot(active, true)
    })
  }

  async function state() {
    return enqueue(async function () {
      await ensureWorkspace()
      expireIfNeeded()
      return snapshot(active)
    })
  }

  async function heartbeat(request) {
    const callId = request && request.callId != null ? String(request.callId) : ''
    const token = request && request.callToken != null ? String(request.callToken) : ''
    return enqueue(async function () {
      expireIfNeeded()
      if (!active) return snapshot(null)
      if (!callId || callId !== active.callId || !token || token !== active.callToken) return snapshot(null)
      active.updatedAt = now()
      return snapshot(active)
    })
  }

  async function end(request) {
    const callId = request && request.callId != null ? String(request.callId) : ''
    const token = request && request.callToken != null ? String(request.callToken) : ''
    return enqueue(async function () {
      expireIfNeeded()
      if (active && callId && token && callId === active.callId && token === active.callToken) finishActive('user')
      return snapshot(active)
    })
  }

  function isControlSession(sid) {
    expireIfNeeded()
    return !!(sid && active && String(sid) === String(active.controlSid))
  }

  function verifyCallOwner(sid, token) {
    expireIfNeeded()
    return !!(sid && active && String(sid) === String(active.controlSid) && token && String(token) === String(active.callToken || ''))
  }

  function isControlSessionRecord(sid) {
    if (!sid) return false
    if (isControlSession(sid)) return true
    try { return !!isControlState(String(sid)) } catch { return false }
  }

  async function handleSay(request) {
    const sid = String((request && request.session) || '')
    const text = String((request && request.text) != null ? request.text : '')
    expireIfNeeded()
    if (!isControlSession(sid)) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束或不是当前通话控制会话' }
    if (!text.trim()) return { ok: false, code: 'E_ASR_EMPTY', error: 'E_ASR_EMPTY' }
    if (!request || request.callToken == null || !verifyCallOwner(sid, request.callToken)) return { ok: false, code: 'E_CALL_OWNER', error: '通话归属已失效，请在发起通话的页面继续' }
    const callRef = active
    if (!callRef || callRef.__ending) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束，消息未生效' }
    const kind = classifyControlUtterance(text)
    if (kind === 'backchannel') return { ok: true, control: true, ignored: true, route: { route: 'backchannel' }, ack: null, session: sid }
    if (kind === 'stop') {
      let busy = false
      try { busy = !!isControlBusy(sid) } catch { busy = false }
      let cancelled = false
      if (busy) {
        try { const r = await cancelControl(sid); cancelled = r !== false } catch (e) { cancelled = false; log('warn', '[call-hub] cancelControl 失败：' + errMsg(e)) }
      }
      if (active !== callRef || callRef.__ending) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束，停止指令未生效' }
      return { ok: true, control: true, route: { route: 'stop' }, admission: busy ? { result: cancelled ? 'cancelled' : 'cancel_failed' } : { result: 'noop' }, ack: busy ? (cancelled ? '好，停了' : '停不下来，可能还在跑') : '好，没在做', session: sid }
    }
    const sc = svcOf(ctx, 'sessionController')
    if (!sc || typeof sc.prompt !== 'function') return { ok: false, code: 'E_NO_SESSION_CONTROLLER', error: '宿主缺少 sessionController，无法投递通话消息' }
    let busy = false
    try { busy = !!isControlBusy(sid) } catch { busy = false }
    const mode = busy ? 'steer' : 'queue'
    const requestId = (request && typeof request.utteranceId === 'string' && request.utteranceId.trim())
      ? request.utteranceId.trim()
      : ('lysmor-call-' + now().toString(36) + '-' + randomUUID().slice(0, 8))
    const ac = new AbortController()
    const entry = { ac, sid, callId: callRef.callId, ended: false }
    inflightPrompts.add(entry)
    const timer = setTimeout(function () { try { ac.abort(new Error('prompt timeout')) } catch {} }, 15000)
    try { if (timer && typeof timer.unref === 'function') timer.unref() } catch {}
    let usedOriginBrief = false
    try {
      let promptText = text
      if (callRef.originSid && !callRef.originBriefSent && typeof request.originBrief === 'string' && request.originBrief.trim()) {
        const brief = request.originBrief.trim().slice(0, 1600)
        promptText = contextText('ctx.call.origin-brief', { brief, text }, { scope: 'control' })
        usedOriginBrief = true
      }
      // 投递前二次确认仍属同一次活动通话；挂断/过期后不得再发 prompt。
      if (entry.ended || active !== callRef || callRef.__ending || !isControlSession(sid)) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束，消息未生效' }
      await sc.prompt({ sessionId: sid, requestId, mode, content: [{ type: 'text', text: promptText }] }, ac.signal)
      // 只有 prompt 真正成功且通话仍有效时才记 originBriefSent；失败/挂断后可重发简报，不会被吞。
      if (entry.ended || active !== callRef || callRef.__ending || !isControlSession(sid)) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束，消息未生效' }
      if (usedOriginBrief) callRef.originBriefSent = true
    } catch (e) {
      if (entry.ended || active !== callRef || callRef.__ending || !isControlSession(sid)) return { ok: false, code: 'E_CALL_ENDED', error: '通话已结束，消息未生效' }
      return { ok: false, code: 'E_PROMPT_FAILED', error: '发送到通话控制会话失败：' + errMsg(e) }
    } finally { try { clearTimeout(timer) } catch {} ; inflightPrompts.delete(entry) }
    return {
      ok: true, control: true, session: sid, requestId,
      route: { route: 'work' },
      admission: { result: mode === 'steer' ? 'steered' : 'accepted', action: mode },
      ack: '',
    }
  }

  async function dispose() {
    return enqueue(async function () { if (active) finishActive('dispose'); return snapshot(null) })
  }

  return {
    ensureWorkspace,
    init: ensureWorkspace,
    state,
    start,
    heartbeat,
    end,
    dispose,
    handleSay,
    isControlSession,
    isControlSessionRecord,
    verifyCallOwner,
    snapshot: function () { return snapshot(active) },
    get workspace() { return workspace },
    get active() { try { expireIfNeeded() } catch {} return active },
    ttlMs,
  }
}
