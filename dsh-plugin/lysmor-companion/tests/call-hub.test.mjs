import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCallHub, BUILTIN_WORKSPACE_NAME, CALL_CONTROL_PROMPT, classifyControlUtterance, normalizeCallMode, controlVoiceprintDecision, sidecarVoiceprintEvidence } from '../src/call-hub.js'

function makeEnv(opts = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-callhub-'))
  const clock = { now: opts.startAt == null ? 1000000 : opts.startAt }
  let counter = 0
  const workspaces = []
  const sessions = []
  const events = { created: [], active: [], ended: [], prompts: [], selects: [], cancels: [] }
  const reg = {
    list() { return workspaces },
    get(id) { return workspaces.find(w => w.id === id) },
    async create(dir, title) {
      const real = fs.realpathSync(dir)
      let ws = workspaces.find(w => w.path === real)
      if (!ws) {
        ws = {
          id: 'ws-' + (++counter),
          path: real,
          title: title || path.basename(real),
          sessionIds: [],
          async setTitle(t) { this.title = t },
          getSessionHeaders() { return this.sessionIds.map(id => ({ id, agentPreset: 'default' })) },
        }
        workspaces.push(ws)
      }
      return ws
    },
  }
  const sc = {
    async create(req) {
      if (opts.failCreate) throw new Error('boom create')
      const sid = 'ctl-' + (++counter)
      const ws = workspaces.find(w => w.id === req.workspaceId)
      if (ws) ws.sessionIds.unshift(sid)
      const row = { sessionId: sid, updatedAt: clock.now, running: false, blank: true, agentAvailable: true }
      sessions.push(row)
      events.created.push({ req, sid })
      return { sessionId: sid, agentPreset: req.agentPreset || 'default' }
    },
    async list() { return { items: sc2items() } },
    async rename(req) { const r = sessions.find(s => s.sessionId === req.sessionId); if (opts.failRename) throw new Error('rename boom'); if (r) r.title = req.title; return { title: req.title, seq: 1 } },
    async prompt(req, signal) {
      if (!signal || typeof signal.throwIfAborted !== 'function') throw new Error('prompt requires AbortSignal')
      if (opts.failPrompt) throw new Error('prompt boom')
      events.prompts.push({ req })
      return { accepted: true }
    },
  }
  function sc2items() {
    // 用独立 list（避免与上面闭包同名）返回 live list；标题从 rename 结果合并。
    return sessions.map(s => ({ ...s }))
  }
  const ctx = { get(name) { if (name === 'workspaceRegistry') return opts.noRegistry ? null : reg; if (name === 'sessionController') return opts.noController ? null : sc; return null } }
  const hub = createCallHub({
    ctx, stateDir, now: () => clock.now, ttlMs: opts.ttlMs || 1000,
    onControlCreated: sid => events.created.push({ createdControl: sid }),
    onCallActive: (sid, mode) => events.active.push({ sid, mode }),
    onCallEnded: (sid, reason) => events.ended.push({ sid, reason }),
    isControlBusy: () => !!opts.busy,
    cancelControl: async sid => { events.cancels.push(sid); if (opts.failCancel) throw new Error('cancel boom') },
    isControlState: sid => opts.controlStates ? opts.controlStates.has(sid) : false,
  })
  return { stateDir, clock, reg, sc, ctx, hub, workspaces, sessions, events, opts }
}

test('classifyControlUtterance：附和/停止/消息/空', () => {
  for (const t of ['嗯', '嗯嗯', '好的', '好。', 'OK', '收到！']) assert.equal(classifyControlUtterance(t), 'backchannel', t)
  for (const t of ['停', '停下', '停止！', '别做了', '等等', '打住。']) assert.equal(classifyControlUtterance(t), 'stop', t)
  assert.equal(classifyControlUtterance('帮我给 Main 工作区建个会'), 'message')
  assert.equal(classifyControlUtterance('   '), 'empty')
  assert.equal(normalizeCallMode('voice'), 'voice')
  assert.equal(normalizeCallMode('video'), 'video')
  assert.equal(normalizeCallMode('audio'), null)
  assert.ok(CALL_CONTROL_PROMPT.includes('Lysmor-Sessions'))
  assert.ok(CALL_CONTROL_PROMPT.includes('既是「执行者」也是「调度员」'), '控制会话是执行者 + 调度员双角色')
  assert.ok(CALL_CONTROL_PROMPT.includes('直接自己动手完成'), '简单/实时任务必须自己执行，不再禁止执行')
  assert.ok(CALL_CONTROL_PROMPT.includes('lysmor_delegations_list'), '必须指导控制会话调用监控工具追踪自己派发的任务')
  assert.ok(CALL_CONTROL_PROMPT.includes('subagent'), '必须允许通过派代理/新会话/已有会话派发任务')
  assert.ok(CALL_CONTROL_PROMPT.includes('lysmor_session_update'), '必须说明可管理会话绑定与绝对理智')
  assert.ok(CALL_CONTROL_PROMPT.includes('lysmor_live2d'), '通话每轮必须有 Live2D 表情/动作')
  assert.ok(CALL_CONTROL_PROMPT.includes('lysmor_see'), '视频通话必须可调用实时视觉工具')
})

test('控制会话声纹门：主人/唤醒放行；旁人/灰区/未知拒绝；侧车不可用默认降级放行、严格模式拒绝', () => {
  const cfg = { enabled: true, wakeWords: ['小满', 'Lysmor'], speaker: { enabled: true, provider: 'http', matchThreshold: 0.7, rejectThreshold: 0.45 } }
  assert.equal(controlVoiceprintDecision('帮我查天气', { ownerScore: 0.9, owner: true, profileMatched: true, diarized: true }, cfg).allow, true)
  const calibrated = controlVoiceprintDecision('帮我查天气', { ownerScore: 0.64, owner: true, profileMatched: true, diarized: true }, cfg)
  assert.equal(calibrated.allow, true, '声纹侧车按档案校准阈值后标记 owner:true 应放行')
  assert.equal(calibrated.reason, 'voiceprint-owner')
  const other = controlVoiceprintDecision('今天吃什么', { ownerScore: 0.12, owner: false, profileMatched: true, diarized: true, speakerLabel: '小林' }, cfg)
  assert.equal(other.allow, false); assert.equal(other.reason, 'other-speaker'); assert.equal(other.speakerLabel, '小林')
  assert.equal(controlVoiceprintDecision('嗯', { ownerScore: 0.3, diarized: true, profileMatched: false }, cfg).reason, 'voiceprint-other')
  assert.equal(controlVoiceprintDecision('嗯', { ownerScore: 0.55, diarized: true }, cfg).reason, 'voiceprint-uncertain')
  assert.equal(controlVoiceprintDecision('嗯', { ownerScore: null, diarized: true }, cfg).reason, 'voiceprint-unknown')
  const unavailable = controlVoiceprintDecision('嗯', { ownerScore: null }, cfg)
  assert.equal(unavailable.allow, true)
  assert.equal(unavailable.reason, 'voiceprint-unavailable-open')
  assert.equal(unavailable.degraded, true)
  const strictCfg = { ...cfg, speaker: { ...cfg.speaker, failCloseOnUnavailable: true } }
  assert.equal(controlVoiceprintDecision('嗯', { ownerScore: null }, strictCfg).allow, false)
  assert.equal(controlVoiceprintDecision('嗯', { ownerScore: null }, strictCfg).reason, 'voiceprint-unavailable')
  // 明确称呼她/唤醒词允许旁人搭话
  assert.equal(controlVoiceprintDecision('小满，帮我记一下', { ownerScore: 0.12, owner: false, profileMatched: true, diarized: true }, cfg).allow, true)
  // 未携带 addressee 证据的内部旧调用保持兼容
  assert.equal(controlVoiceprintDecision('停', null, cfg).allow, true)
  // 默认 provider='none'：没有声纹证据时必须如实标为降级放行，不能冒充 voiceprint-owner。
  const noneCfg = { ...cfg, speaker: { ...cfg.speaker, provider: 'none' } }
  const none = controlVoiceprintDecision('今天天气不错，下午出去走走', { inCall: true, ownerScore: null, wakeWord: false, duringPlayback: false, speechMs: 1200 }, noneCfg)
  assert.equal(none.allow, true)
  assert.equal(none.reason, 'voiceprint-unavailable-open')
  assert.equal(none.degraded, true)
})

test('内置工作区 Lysmor-Sessions：目录自动创建、注册一次并复用；无活动时 state 也确保存在', async () => {
  const env = makeEnv()
  const s0 = await env.hub.state()
  assert.equal(s0.ok, true); assert.equal(s0.active, false); assert.equal(s0.mode, 'off'); assert.equal(s0.ttlMs, 1000)
  assert.equal(env.workspaces.length, 1)
  assert.equal(env.workspaces[0].title, BUILTIN_WORKSPACE_NAME)
  assert.equal(env.workspaces[0].path, fs.realpathSync(path.join(env.stateDir, 'workspaces', 'Lysmor-Sessions')))
  assert.ok(fs.statSync(path.join(env.stateDir, 'workspaces', 'Lysmor-Sessions')).isDirectory())
  await env.hub.state(); await env.hub.start({ mode: 'voice' })
  assert.equal(env.workspaces.length, 1)
})

test('已有同路径工作区但标题不符时改回 Lysmor-Sessions', async () => {
  const env = makeEnv()
  const dir = path.join(env.stateDir, 'workspaces', 'Lysmor-Sessions')
  fs.mkdirSync(dir, { recursive: true })
  env.workspaces.push({ id: 'ws-old', path: fs.realpathSync(dir), title: '旧名字', sessionIds: [], async setTitle(t) { this.title = t } })
  const s = await env.hub.state()
  assert.equal(s.ok, true); assert.equal(env.workspaces[0].title, 'Lysmor-Sessions')
})

test('start 创建全新控制会话并返回私有 callToken；voice↔video 仅原持有者可切换；重复/冒领不新建', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  assert.equal(a.ok, true); assert.equal(a.active, true); assert.equal(a.mode, 'voice')
  assert.equal(a.controlSid, 'ctl-2') // ws 用掉 counter 1
  assert.equal(a.workspace.title, 'Lysmor-Sessions'); assert.equal(a.workspace.id, env.workspaces[0].id)
  assert.ok(a.callId.startsWith('call-')); assert.equal(a.startedAt, env.clock.now); assert.equal(a.updatedAt, env.clock.now)
  assert.ok(typeof a.callToken === 'string' && a.callToken.length > 10, 'start 返回不可猜测的 callToken')
  assert.equal((await env.hub.state()).callToken, undefined, 'state 快照不得泄漏 callToken')
  assert.equal(env.sessions.length, 1); assert.ok(env.workspaces[0].sessionIds.includes(a.controlSid))
  const firstCreate = env.events.created.find(x => x && x.req)
  assert.ok(firstCreate && /^session-/.test(firstCreate.req.sessionId), 'start 必须传全新 sessionId 强制新建控制会话（不复用空白会话）')
  assert.ok(env.sessions[0].title.startsWith('语音通话 · '))
  assert.deepEqual(env.events.created.filter(x => x.createdControl).map(x => x.createdControl), [a.controlSid])
  assert.deepEqual(env.events.active, [{ sid: a.controlSid, mode: 'voice' }])
  env.clock.now += 300
  const b = await env.hub.start({ mode: 'video', callId: a.callId, callToken: a.callToken })
  assert.equal(b.callId, a.callId); assert.equal(b.controlSid, a.controlSid); assert.equal(b.mode, 'video')
  assert.equal(b.callToken, a.callToken)
  assert.equal(b.startedAt, a.startedAt); assert.equal(b.updatedAt, env.clock.now)
  assert.equal(env.sessions.length, 1)
  assert.deepEqual(env.events.active, [{ sid: a.controlSid, mode: 'voice' }, { sid: a.controlSid, mode: 'video' }])
  const c = await env.hub.start({ mode: 'video', callId: a.callId, callToken: a.callToken })
  assert.equal(c.callId, a.callId); assert.equal(env.events.active.length, 2)
  await assert.rejects(() => env.hub.start({ mode: 'voice' }), (e) => e.code === 'E_CALL_BUSY')
  await assert.rejects(() => env.hub.start({ mode: 'voice', callId: a.callId, callToken: 'wrong' }), (e) => e.code === 'E_CALL_BUSY')
  assert.equal(env.hub.verifyCallOwner(a.controlSid, a.callToken), true)
  assert.equal(env.hub.verifyCallOwner(a.controlSid, 'wrong'), false)
  await assert.rejects(() => env.hub.start({ mode: 'audio' }), /mode 只能是/)
})

test('并发 start 串行：只创建一个控制会话与 callId，非持有者并发请求被 409 语义拒绝', async () => {
  const env = makeEnv()
  const rs = await Promise.allSettled([env.hub.start({ mode: 'voice' }), env.hub.start({ mode: 'video' })])
  const ok = rs.filter(r => r.status === 'fulfilled')
  const bad = rs.filter(r => r.status === 'rejected')
  assert.equal(ok.length, 1); assert.equal(bad.length, 1); assert.equal(bad[0].reason.code, 'E_CALL_BUSY')
  const a = ok[0].value
  assert.equal(env.sessions.length, 1)
  assert.equal(env.events.created.filter(x => x.createdControl).length, 1)
  const s = await env.hub.state(); assert.equal(s.mode, a.mode); assert.equal(s.active, true)
})

test('心跳续期、TTL 过期自动结束、下次通话新建控制会话', async () => {
  const env = makeEnv({ ttlMs: 1000 })
  const a = await env.hub.start({ mode: 'voice' })
  env.clock.now += 800
  const h = await env.hub.heartbeat({ callId: a.callId, callToken: a.callToken })
  assert.equal(h.active, true); assert.equal(h.updatedAt, env.clock.now)
  const noTok = await env.hub.heartbeat({ callId: a.callId })
  assert.equal(noTok.active, false, '缺 callToken 不得续期')
  env.clock.now += 700 // 距 updatedAt 700 < 1000
  const s1 = await env.hub.state(); assert.equal(s1.active, true)
  env.clock.now += 400 // 距 updatedAt 1100 >= 1000
  const s2 = await env.hub.state(); assert.equal(s2.active, false); assert.equal(s2.controlSid, null)
  assert.deepEqual(env.events.ended, [{ sid: a.controlSid, reason: 'expired' }])
  const b = await env.hub.start({ mode: 'voice' })
  assert.notEqual(b.controlSid, a.controlSid); assert.notEqual(b.callId, a.callId)
  assert.equal(env.sessions.length, 2)
  assert.ok(env.workspaces[0].sessionIds.includes(a.controlSid))
})

test('心跳/挂断必须同时匹配 callId 与 callToken；缺 callId/token 不影响当前通话，正确持有者才挂断', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  const bad = await env.hub.heartbeat({ callId: 'call-other', callToken: a.callToken })
  assert.equal(bad.active, false); assert.equal((await env.hub.state()).active, true)
  const badToken = await env.hub.heartbeat({ callId: a.callId, callToken: 'wrong' })
  assert.equal(badToken.active, false)
  const badEnd = await env.hub.end({ callId: 'call-other', callToken: a.callToken })
  assert.equal(badEnd.active, true)
  const noIdEnd = await env.hub.end({})
  assert.equal(noIdEnd.active, true, '省略 callId 不再能挂断当前通话')
  const wrongTokEnd = await env.hub.end({ callId: a.callId, callToken: 'wrong' })
  assert.equal(wrongTokEnd.active, true, '错误 callToken 不能挂断')
  const ended = await env.hub.end({ callId: a.callId, callToken: a.callToken })
  assert.equal(ended.active, false); assert.equal(ended.controlSid, null)
  assert.deepEqual(env.events.ended, [{ sid: a.controlSid, reason: 'user' }])
  const again = await env.hub.end({ callId: a.callId, callToken: a.callToken }); assert.equal(again.active, false)
  assert.equal(env.events.ended.length, 1)
})

test('控制会话已不可见时 start 作废旧通话并新建控制会话', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  env.sessions.length = 0; env.workspaces[0].sessionIds.length = 0
  const b = await env.hub.start({ mode: 'voice', callId: a.callId, callToken: a.callToken })
  assert.notEqual(b.controlSid, a.controlSid); assert.notEqual(b.callId, a.callId)
  assert.deepEqual(env.events.ended, [{ sid: a.controlSid, reason: 'control-missing' }])
})

test('handleSay：非控制 session / 空文本报错；正常消息 queue/steer 投给 sessionController.prompt', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  assert.equal((await env.hub.handleSay({ session: 'other', text: '你好' })).ok, false)
  env.opts.busy = false
  const r1 = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '帮我在 Main 工作区新建一个会话', utteranceId: 'u-1' })
  assert.equal(r1.ok, true); assert.equal(r1.control, true); assert.equal(r1.ignored, undefined)
  assert.deepEqual(r1.route, { route: 'work' }); assert.equal(r1.ack, ''); assert.equal(r1.session, a.controlSid)
  assert.equal(env.events.prompts.length, 1)
  assert.deepEqual(env.events.prompts[0].req.sessionId, a.controlSid)
  assert.equal(env.events.prompts[0].req.mode, 'queue'); assert.equal(env.events.prompts[0].req.requestId, 'u-1')
  assert.deepEqual(env.events.prompts[0].req.content, [{ type: 'text', text: '帮我在 Main 工作区新建一个会话' }])
  env.opts.busy = true
  const r2 = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '顺便告诉它要快一点' })
  assert.equal(r2.ok, true); assert.equal(r2.admission.action, 'steer'); assert.equal(env.events.prompts[1].req.mode, 'steer')
  assert.ok(env.events.prompts[1].req.requestId.startsWith('lysmor-call-'))
  env.opts.failPrompt = true
  const r3 = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '再试试' })
  assert.equal(r3.ok, false); assert.equal(r3.code, 'E_PROMPT_FAILED'); assert.match(r3.error, /prompt boom/)
  const r3b = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: a.controlSid === 'x' ? '' : '   ' })
  assert.equal(r3b.ok, false)
})

test('handleSay：附和忽略不打断；停止取消忙碌控制轮，空闲只回执；取消失败必须如实回执', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  env.opts.busy = true
  const n = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '嗯嗯' })
  assert.deepEqual(n, { ok: true, control: true, ignored: true, route: { route: 'backchannel' }, ack: null, session: a.controlSid })
  assert.equal(env.events.prompts.length, 0)
  const stop = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '停！' })
  assert.equal(stop.ok, true); assert.equal(stop.ack, '好，停了'); assert.equal(stop.admission.result, 'cancelled')
  assert.deepEqual(env.events.cancels, [a.controlSid]); assert.equal(env.events.prompts.length, 0)
  env.opts.busy = false
  const stopIdle = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '停下' })
  assert.equal(stopIdle.ack, '好，没在做'); assert.equal(stopIdle.admission.result, 'noop'); assert.equal(env.events.cancels.length, 1)
  env.opts.busy = true; env.opts.failCancel = true
  const stopFail = await env.hub.handleSay({ callToken: a.callToken, session: a.controlSid, text: '打住' })
  assert.equal(stopFail.ok, true); assert.equal(stopFail.admission.result, 'cancel_failed'); assert.notEqual(stopFail.ack, '好，停了'); assert.equal(env.events.cancels.length, 2)
})

test('handleSay：取消/取消任务/停止任务/别说了与唤醒词前缀的停都被识别为 stop', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice' })
  env.opts.busy = true
  for (const phrase of ['取消', '取消任务', '停止任务', '别说了', '小满，取消', '小满，停一下']) {
    const r = await env.hub.handleSay({ session: a.controlSid, text: phrase, callToken: a.callToken })
    assert.equal(r.ok, true, phrase)
    assert.equal(r.route.route, 'stop', phrase)
    assert.equal(r.admission.result, 'cancelled', phrase)
  }
  assert.equal(env.events.prompts.length, 0)
  assert.equal(env.events.cancels.length, 6)
})

test('TTL 到期后 handleSay/isControlSession/verifyCallOwner/end 不再授权或误记 user 结束', async () => {
  const env = makeEnv({ ttlMs: 1000 })
  const a = await env.hub.start({ mode: 'voice' })
  env.clock.now += 1500
  assert.equal(env.hub.isControlSession(a.controlSid), false)
  assert.equal(env.hub.verifyCallOwner(a.controlSid, a.callToken), false)
  const r = await env.hub.handleSay({ session: a.controlSid, text: '帮我查一下明天的天气', callToken: a.callToken, utteranceId: 'u-ttl' })
  assert.equal(r.ok, false); assert.equal(r.code, 'E_CALL_ENDED')
  assert.equal(env.events.prompts.length, 0)
  assert.equal(env.hub.active, null)
  assert.deepEqual(env.events.ended, [{ sid: a.controlSid, reason: 'expired' }])
  const env2 = makeEnv({ ttlMs: 1000 })
  const b = await env2.hub.start({ mode: 'voice' })
  env2.clock.now += 1500
  const ended = await env2.hub.end({ callId: b.callId, callToken: b.callToken })
  assert.equal(ended.active, false)
  assert.deepEqual(env2.events.ended, [{ sid: b.controlSid, reason: 'expired' }])
})

test('isControlSession / isControlSessionRecord：活动会话与持久 control 标记', async () => {
  const env = makeEnv({ controlStates: new Set(['ctl-old']) })
  const a = await env.hub.start({ mode: 'voice' })
  assert.equal(env.hub.isControlSession(a.controlSid), true)
  assert.equal(env.hub.isControlSession('ctl-old'), false)
  assert.equal(env.hub.isControlSessionRecord(a.controlSid), true)
  assert.equal(env.hub.isControlSessionRecord('ctl-old'), true)
  assert.equal(env.hub.isControlSessionRecord('other'), false)
  await env.hub.end({ callId: a.callId, callToken: a.callToken })
  assert.equal(env.hub.isControlSession(a.controlSid), false)
})

test('缺少宿主服务时错误清楚，且不会创建半截状态', async () => {
  const env = makeEnv({ noRegistry: true })
  await assert.rejects(() => env.hub.state(), /缺少 workspaceRegistry/)
  const env2 = makeEnv({ noController: true })
  await assert.rejects(() => env2.hub.start({ mode: 'voice' }), /缺少 sessionController/)
  assert.equal(env2.hub.active, null)
  const env3 = makeEnv({ failCreate: true })
  await assert.rejects(() => env3.hub.start({ mode: 'voice' }), /创建通话控制会话失败：boom create/)
  assert.equal(env3.hub.active, null)
  const env4 = makeEnv({ failRename: true })
  const a = await env4.hub.start({ mode: 'voice' })
  assert.equal(a.active, true) // rename 失败不阻断通话
})

test('originSid 来源上下文只在首条消息注入一次；callToken 错误拒绝投递', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice', originSid: 'user-origin-1' })
  assert.equal(a.originSid, 'user-origin-1')
  assert.equal((await env.hub.state()).originSid, 'user-origin-1')
  const denied = await env.hub.handleSay({ session: a.controlSid, text: '接着刚才', callToken: 'wrong' })
  assert.equal(denied.ok, false); assert.equal(denied.code, 'E_CALL_OWNER')
  const r1 = await env.hub.handleSay({ session: a.controlSid, text: '接着刚才', utteranceId: 'u-o1', callToken: a.callToken, originBrief: '用户：刚聊到 A\nLys：好的' })
  assert.equal(r1.ok, true)
  assert.match(env.events.prompts[0].req.content[0].text, /通话来源会话摘要/)
  assert.match(env.events.prompts[0].req.content[0].text, /刚聊到 A/)
  const r2 = await env.hub.handleSay({ session: a.controlSid, text: '继续', utteranceId: 'u-o2', callToken: a.callToken, originBrief: '不应再注入' })
  assert.equal(r2.ok, true)
  assert.deepEqual(env.events.prompts[1].req.content, [{ type: 'text', text: '继续' }])
})

test('E10 sidecarVoiceprintEvidence：只信侧车结果 + 服务端 ownerId；伪造字段不参与', () => {
  const cfg = { enabled: true, wakeWords: ['小满'], speaker: { enabled: true, provider: 'http', matchThreshold: 0.7, rejectThreshold: 0.45 } }
  // 显式 owner（兼容旧 fake / 未来侧车字段）
  const ex = sidecarVoiceprintEvidence({ ok: true, label: { kind: 'owner', text: '阿澈', person_id: 'p_owner' } }, '')
  assert.equal(ex.owner, true); assert.equal(controlVoiceprintDecision('帮我查日程', ex, cfg).allow, true)
  // 真实侧车形状：label.kind=matched + person_id 必须等于服务端 ownerId
  const matchedOwner = sidecarVoiceprintEvidence({ ok: true, kind: 'matched', label: { kind: 'matched', decision: 'matched', text: '阿澈', person_id: 'p_owner' }, deferred: { match: { decision: 'confirmed', person_id: 'p_owner' } } }, 'p_owner')
  assert.equal(matchedOwner.owner, true); assert.equal(controlVoiceprintDecision('帮我查日程', matchedOwner, cfg).reason, 'voiceprint-owner')
  // 真实侧车新增 label.is_owner：不依赖插件与侧车 data_root 路径一致性，也不需要服务端 ownerId 匹配
  const explicitOwner = sidecarVoiceprintEvidence({ ok: true, label: { kind: 'matched', decision: 'matched', text: '阿澈', person_id: 'p_other_root', is_owner: true } }, '')
  assert.equal(explicitOwner.owner, true); assert.equal(controlVoiceprintDecision('帮我查日程', explicitOwner, cfg).reason, 'voiceprint-owner')
  const explicitGuest = sidecarVoiceprintEvidence({ ok: true, label: { kind: 'matched', decision: 'matched', text: '客人', person_id: 'p_guest', is_owner: false } }, 'p_guest')
  assert.equal(explicitGuest.owner, false, '显式 is_owner:false 即使 person_id 撞上也不得当作主人'); assert.equal(controlVoiceprintDecision('今天天气不错', explicitGuest, cfg).reason, 'other-speaker')
  // 已确认旁人的 person_id != ownerId → other-speaker；无 ownerId 可核时也绝不当作主人
  const matchedGuest = sidecarVoiceprintEvidence({ ok: true, label: { kind: 'matched', decision: 'matched', text: '客人', person_id: 'p_guest' } }, 'p_owner')
  assert.equal(matchedGuest.owner, false); assert.equal(controlVoiceprintDecision('今天天气不错', matchedGuest, cfg).reason, 'other-speaker')
  const unknownOwner = sidecarVoiceprintEvidence({ ok: true, label: { kind: 'matched', person_id: 'p_owner' } }, '')
  assert.equal(unknownOwner.owner, false); assert.equal(controlVoiceprintDecision('今天天气不错', unknownOwner, cfg).allow, false)
  // provisional/acquaintance → other-speaker；unknown/uncalibrated → voiceprint-unknown
  const acq = sidecarVoiceprintEvidence({ ok: true, kind: 'acquaintance', label: { kind: 'acquaintance', text: '新声音', person_id: 'p_new' } }, 'p_owner')
  assert.equal(controlVoiceprintDecision('今天天气不错', acq, cfg).reason, 'other-speaker')
  const unk = sidecarVoiceprintEvidence({ ok: true, kind: 'unknown', label: { kind: 'unknown', text: '另一位声音' } }, 'p_owner')
  assert.equal(controlVoiceprintDecision('今天天气不错', unk, cfg).reason, 'voiceprint-unknown')
  // 非法/空输入返回 null（调用方按无证据降级）
  assert.equal(sidecarVoiceprintEvidence(null, 'p_owner'), null)
  assert.equal(sidecarVoiceprintEvidence([], 'p_owner'), null)
  // 文本唤醒仍由服务端 vocativeHit 判定，不依赖客户端 wakeWord
  assert.equal(controlVoiceprintDecision('小满，帮我查日程', unk, cfg).allow, true)
})

test('E10 handleSay 与挂断竞态：在途 prompt 收到 AbortSignal 取消并返回 E_CALL_ENDED；忽略 signal 的 prompt 完成后也不生效', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice', originSid: 'origin-race' })
  let startedResolve; const startedP = new Promise((r) => { startedResolve = r })
  let seenSignal = null; let aborted = false
  env.sc.prompt = async (req, signal) => {
    seenSignal = signal
    signal.addEventListener('abort', () => { aborted = true })
    startedResolve()
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason || new Error('aborted')))
    })
  }
  const pending = env.hub.handleSay({ session: a.controlSid, callToken: a.callToken, text: '帮我查日程', utteranceId: 'u-race-1', originBrief: '来源摘要 A' })
  await startedP
  assert.ok(seenSignal && typeof seenSignal.aborted === 'boolean', 'handleSay 必须向宿主 prompt 传 AbortSignal')
  const ended = await env.hub.end({ callId: a.callId, callToken: a.callToken })
  assert.equal(ended.active, false)
  const res = await pending
  assert.equal(res.ok, false); assert.equal(res.code, 'E_CALL_ENDED')
  assert.equal(aborted, true, '挂断必须 abort 在途 prompt')
  assert.equal(seenSignal.aborted, true)
  // 宿主 prompt 忽略 abort 且挂断后才 resolve：二次 active 检查保证不返回成功、不记 originBriefSent
  const env2 = makeEnv()
  const b = await env2.hub.start({ mode: 'voice', originSid: 'origin-race-2' })
  let release; const gate = new Promise((r) => { release = r })
  env2.sc.prompt = async () => { await gate; return { accepted: true } }
  const pending2 = env2.hub.handleSay({ session: b.controlSid, callToken: b.callToken, text: '帮我查日程', utteranceId: 'u-race-2', originBrief: '来源摘要 B' })
  await new Promise((r) => setTimeout(r, 10))
  await env2.hub.end({ callId: b.callId, callToken: b.callToken })
  release()
  const res2 = await pending2
  assert.equal(res2.ok, false); assert.equal(res2.code, 'E_CALL_ENDED', '挂断后才完成的 prompt 不得回报成功')
})

test('E10 originBriefSent 只在 prompt 成功后置位：失败可重发简报，成功后才不再注入', async () => {
  const env = makeEnv()
  const a = await env.hub.start({ mode: 'voice', originSid: 'origin-brief' })
  env.opts.failPrompt = true
  const rFail = await env.hub.handleSay({ session: a.controlSid, callToken: a.callToken, text: '接着刚才', utteranceId: 'u-brief-1', originBrief: '用户：刚聊到 A\nLys：好的' })
  assert.equal(rFail.ok, false); assert.equal(rFail.code, 'E_PROMPT_FAILED')
  assert.equal(env.hub.active.originBriefSent, false, 'prompt 失败后 originBriefSent 必须保持 false')
  env.opts.failPrompt = false
  const rOk = await env.hub.handleSay({ session: a.controlSid, callToken: a.callToken, text: '接着刚才', utteranceId: 'u-brief-2', originBrief: '用户：刚聊到 A\nLys：好的' })
  assert.equal(rOk.ok, true)
  assert.match(env.events.prompts[0].req.content[0].text, /刚聊到 A/, '失败后的下一次重试必须重新带简报')
  assert.equal(env.hub.active.originBriefSent, true)
  const rNext = await env.hub.handleSay({ session: a.controlSid, callToken: a.callToken, text: '继续', utteranceId: 'u-brief-3', originBrief: '不应再注入' })
  assert.equal(rNext.ok, true)
  assert.deepEqual(env.events.prompts[1].req.content, [{ type: 'text', text: '继续' }])
})
