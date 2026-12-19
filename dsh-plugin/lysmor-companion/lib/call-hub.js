/** 全局通话控制面：同一个宿主进程内只有一个活动通话，控制会话固定放在内置工作区 Lysmor-Sessions。
 *  本模块不接触麦克风/浏览器：只持有控制会话身份、生命周期（start/heartbeat/end/TTL）与语音文本投递。
 *  宿主服务按需从 ctx 读取；测试可注入 fake ctx，不要求真实 DSH 进程。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { sanitizeAddresseeEvidence, vocativeHit } from './turn/addressee.js'

export const BUILTIN_WORKSPACE_NAME = 'Lysmor-Sessions'

/** 仅对 control:true 会话注入的操作性契约（不是人格内容；理智模式下也应保留）。 */
export const CALL_CONTROL_PROMPT = [
  '【Lysmor-Sessions 通话控制会话】',
  '你是 Lysmor（小满）的全局语音/视频通话主会话，固定属于内置工作区「Lysmor-Sessions」。用户正在通过通话和你说话；你的回复会边生成边流式朗读出来。',
  '核心职责：你既是「执行者」也是「调度员」。听清目标后，简单、需要实时确认或你正在对话的任务就直接自己动手完成；需要并行、隔离、较长独立工作或不同工作区/模型时，再派发出去并持续监听进度。',
  '亲自执行（默认优先）：你可以使用宿主提供的全部常规工具——读写文件、改代码、跑命令与测试、检查环境、管理 DSH 工作区/会话；不要因为自己处在通话里就把能顺手做完的事推给别人。完成后用你亲自执行/看到的真实结果汇报，而不是猜。',
  '派发与监听（需要时）：',
  '- 派代理：独立子任务用宿主 subagent（或 subagent_fork）；派出后可用宿主列表工具或 lysmor_delegations_list 跟踪。',
  '- 新建会话：需要独立会话、不同工作区/模型/预设时，用 lysmor_session_create（新会话默认绑定 Lysmor；不自动抢占已有主会话；无主会话时 bound 自动生效）。',
  '- 新建/改名工作区：用 lysmor_workspace_create（path 必须是已存在目录）与 lysmor_workspace_update；不确定路径时先询问用户，不要凭空猜目录。',
  '- 已有会话：用 lysmor_session_send 发送（queue 排队或 steer 插话）。',
  '- 监听：派发后周期性调用 lysmor_delegations_list 查看 running / queued / waiting_input / completed / inactive / missing 等真实状态；任务有变化或用户询问时及时口头汇报；完成后汇报结果，有阻塞如实说明，不要假装成功。',
  '工具规则：',
  '- 说话简短、口语化、自然，一次只讲重点；不要念出工具名、长 ID、JSON 或大段 Markdown；你写出的说明会进入流式朗读，所以工作过程只讲用户需要知道的关键进展，代码和长输出留在工具/文件里。',
  '- 管理其他工作区或会话前，先用 lysmor_workspaces_list / lysmor_sessions_list 核对真实状态（准确工具名以实际已注册的工具为准）；绝对不要假装已经创建、发送或完成。',
  '- 可用 lysmor_session_update 调整 bound / rational，但除非用户明确要求否则不要改动；若返回 active:false 说明已有别的主会话，只有用户明确要求切换时才传 takeover:true；通话控制会话自身不能解绑或接管主会话。',
  '- 目标工作区、会话名、模型、预设或任务归属不明确，或工具返回多个候选时，先问清楚或列出可选项；只有工具返回 ok:true 并经过必要验证后才能说办好了。',
  '- 不要删除、归档或解绑任何已有会话或工作区；不要改动目标会话的预设、模型或设置，除非用户明确要求。',
  '- 你是当前通话唯一的大脑；不要另开旁路监听或旁白分支。当前通话自己的理智开关属于本控制会话，与用户正在查看的其他会话互不影响。',
  '形象与感知（通话中必须执行）：',
  '- 每一轮口语回复都要至少调用一次 lysmor_live2d 工具：优先 op="emotion"（如 happy/sad/shy/angry/surprised/thinking/sleepy/love/gentle）或 op="action"（如 nod/smile/tilt/wink），必要时用 perform 编排组合动作。小窗是相机取景框（默认上半身近景）：可用 op="camera"（preset=face/bust/half/full、zoom、x/y）换焦段或平移镜头，用 op="stage"（x/y/scale）让角色在框内走近、退后、从边角探头/入画；需要多步时用 op="perform" 把 stage/camera 与 emotion/action 编排在一起。默认保持 bust 镜头稳定，只在表达情绪或叙事需要时推近/换角度/移动站位，不要每轮乱切镜头。它同时驱动 Live2D 表情动作与你的情绪语气；不要只说话不动。',
  '- 视频通话时对方已授权摄像头画面：当用户问「你看见我了吗/看看我/我现在的样子」或你想确认对方状态时，调用 lysmor_see 获取最新观察；不要假装看见，也不要在没有画面时说看到了什么。',
].join('\n')

/** 通话控制会话的工具策略：执行 + 调度双角色。
 *  真实权限边界仍由宿主工具/审批与文件沙箱决定；这里不再额外封锁常规执行工具，
 *  并把常用工具列出来供 UI/文档展示（未知的新宿主工具也默认放行，避免误伤）。 */
export const CALL_CONTROL_ALLOWED_TOOLS = Object.freeze([
  'read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'bash', 'pwsh', 'run_code',
  'terminal_open', 'terminal_send', 'terminal_read', 'terminal_close', 'skill',
  'lysmor_workspaces_list',
  'lysmor_workspace_create',
  'lysmor_workspace_update',
  'lysmor_sessions_list',
  'lysmor_models_list',
  'lysmor_session_create',
  'lysmor_session_send',
  'lysmor_session_update',
  'lysmor_delegations_list',
  'lysmor_live2d', 'lysmor_see', 'lysmor_voice', 'lysmor_memory',
  'subagent',
  'subagent_fork',
  'list_subagent_models',
])

export function isCallControlToolAllowed(name) {
  const n = String(name == null ? '' : name).trim()
  return n.length > 0
}

/** 结合 DSH tools.guard 的守卫：双角色策略下不拦截任何工具；保留函数是为了兼容既有接线与测试。 */
export function createCallControlToolGuard(options = {}) {
  const isControl = typeof options.isControl === 'function' ? options.isControl : function () { return false }
  const sessionIdOf = typeof options.sessionIdOf === 'function'
    ? options.sessionIdOf
    : function (agent) {
      try {
        return String((agent && agent.session && (agent.session.id || (agent.session.header && agent.session.header.id))) || (agent && agent.id) || '')
      } catch { return '' }
    }
  return function callControlToolGuard(exec) {
    // 双角色：执行与调度都允许；未知工具放行，信任宿主自己的权限/审批门。
    return undefined
  }
}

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
    if (request && request.callToken != null && !verifyCallOwner(sid, request.callToken)) return { ok: false, code: 'E_CALL_OWNER', error: '通话归属已失效，请在发起通话的页面继续' }
    const kind = classifyControlUtterance(text)
    if (kind === 'backchannel') return { ok: true, control: true, ignored: true, route: { route: 'backchannel' }, ack: null, session: sid }
    if (kind === 'stop') {
      let busy = false
      try { busy = !!isControlBusy(sid) } catch { busy = false }
      let cancelled = false
      if (busy) {
        try { const r = await cancelControl(sid); cancelled = r !== false } catch (e) { cancelled = false; log('warn', '[call-hub] cancelControl 失败：' + errMsg(e)) }
      }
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
    const timer = setTimeout(function () { try { ac.abort(new Error('prompt timeout')) } catch {} }, 15000)
    try { if (timer && typeof timer.unref === 'function') timer.unref() } catch {}
    try {
      let promptText = text
      if (active && active.originSid && !active.originBriefSent && typeof request.originBrief === 'string' && request.originBrief.trim()) {
        const brief = request.originBrief.trim().slice(0, 1600)
        promptText = '【通话来源会话摘要（只作背景，不要逐字复述）】\n' + brief + '\n\n【用户当前说】\n' + text
        active.originBriefSent = true
      }
      await sc.prompt({ sessionId: sid, requestId, mode, content: [{ type: 'text', text: promptText }] }, ac.signal)
    } catch (e) {
      return { ok: false, code: 'E_PROMPT_FAILED', error: '发送到通话控制会话失败：' + errMsg(e) }
    } finally { try { clearTimeout(timer) } catch {} }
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
