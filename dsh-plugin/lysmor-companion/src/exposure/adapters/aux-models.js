/** 辅助模型输入适配器（M2）：把 7 个 builder 的原始入参规范化为受控占位符变量，
 *  逐字保留迁移前的截断/格式化/默认值/排序语义；只产生数据，不含任何 prompt 文案。
 *  compiler 用这些 vars/conds 渲染 rules/aux-rules.js 的模板（单遍插值，不 eval、不二次展开）。
 */

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** 与 turn/branch-protocol.js 原 clip 一致：按 Unicode 码点截断。 */
function clip(value, max) {
  const s = typeof value === 'string' ? value : (value == null ? '' : String(value))
  const chars = Array.from(s)
  return chars.length > max ? chars.slice(0, max).join('') : s
}

/** 与 turn/addressee.js 原 clipText 一致：只接受字符串，按码点截断。 */
function clipText(v, max) {
  if (typeof v !== 'string') return ''
  const chars = Array.from(v)
  return chars.length > max ? chars.slice(0, max).join('') : v
}

/** 与 turn/branch-protocol.js 原 acousticBrief 完全一致。 */
function acousticBrief(ac) {
  if (!isPlainObject(ac)) return '（无声纹/声学证据）'
  const out = []
  if (ac.inCall !== undefined) out.push('inCall=' + (ac.inCall === true ? 'true' : 'false'))
  if (ac.ownerScore !== null && ac.ownerScore !== undefined && Number.isFinite(Number(ac.ownerScore))) out.push('ownerScore=' + Number(ac.ownerScore).toFixed(3))
  if (ac.echoRisk !== undefined && Number.isFinite(Number(ac.echoRisk))) out.push('echoRisk=' + Number(ac.echoRisk).toFixed(3))
  if (ac.wakeWord !== undefined) out.push('wakeWord=' + (ac.wakeWord === true ? 'true' : 'false'))
  if (ac.duringPlayback !== undefined) out.push('duringPlayback=' + (ac.duringPlayback === true ? 'true' : 'false'))
  return out.length ? out.join(', ') : '（安静/无可用证据）'
}

/** 按 scope 返回 { vars, conds }：vars 用于 {{name}} 插值；conds 用于 RuleEntry.when 条件。 */
export function prepareAuxInput(scope, input) {
  switch (scope) {
    case 'aux:listener': {
      const it = isPlainObject(input) ? input : {}
      const w = isPlainObject(it.workState) ? it.workState : {}
      const digest = isPlainObject(it.digest) ? it.digest : {}
      const recent = Array.isArray(it.recentSpoken) ? it.recentSpoken.slice(-3).map(x => clip(x, 120)).join(' | ') : ''
      return {
        vars: {
          callKind: clip(it.callKind === 'video' ? 'video' : 'voice', 20),
          text: clip(it.text, 400),
          acousticBrief: acousticBrief(it.acoustic),
          workPhase: clip(w.workPhase || 'thinking', 20),
          toolRunning: w.toolRunning === true ? 'true' : 'false',
          idle: w.idle === true ? 'true' : 'false',
          taskSummary: clip(digest.task || digest.goal || '', 240),
          recentSpoken: clip(recent || '（无）', 260),
        },
        conds: { meetingMode: it.meetingMode === true },
      }
    }
    case 'aux:speaker': {
      const it = isPlainObject(input) ? input : {}
      const spoken = Array.isArray(it.recentSpoken) ? it.recentSpoken.slice(-3).map(x => clip(x, 100)).join(' | ') : ''
      return {
        vars: {
          callKind: clip(it.callKind === 'video' ? 'video' : 'voice', 20),
          turn: clip(String(it.turn == null ? 'unknown' : it.turn), 16),
          finalText: clip(it.finalText, 6000),
          digestTask: clip(it.digestTask || '', 200),
          userText: clip(it.userText || '', 240),
          recentSpoken: clip(spoken || '（无）', 260),
        },
        conds: {},
      }
    }
    case 'aux:talk': {
      const it = isPlainObject(input) ? input : {}
      const recent = Array.isArray(it.recentTalk) ? it.recentTalk.slice(-4).map(x => clip(x, 120)).join(' | ') : ''
      return {
        vars: {
          callKind: clip(it.callKind === 'video' ? 'video' : 'voice', 20),
          text: clip(it.text, 300),
          digestTask: clip(it.digestTask || '', 160),
          recentTalk: clip(recent || '（无）', 300),
        },
        conds: {},
      }
    }
    case 'aux:meeting': {
      const it = isPlainObject(input) ? input : {}
      return {
        vars: {
          at: clip(String(it.at == null ? '' : it.at), 40),
          callKind: clip(it.callKind === 'video' ? 'video' : 'voice', 20),
          speakerLabel: clip(it.speakerLabel || '未知说话人', 60),
          acousticBrief: acousticBrief(it.acoustic),
          text: clip(it.text, 500),
          decisionSummary: clip(it.decisionSummary || '', 120),
        },
        conds: {},
      }
    }
    case 'aux:call-control': {
      // 原 buildCallControlPrompt 用 UTF-16 slice / String 强制转换，这里逐字保留。
      const it = input && typeof input === 'object' ? input : {}
      const ws = it.workState && typeof it.workState === 'object' ? it.workState : {}
      const digest = it.digest && typeof it.digest === 'object' ? it.digest : {}
      const recent = Array.isArray(it.recentSpoken) ? it.recentSpoken.slice(-3).map((x) => String(x || '').slice(0, 80)).join(' | ') : ''
      return {
        vars: {
          text: String(it.text || '').slice(0, 300),
          mode: it.meetingMode === true ? '会议' : '1:1通话',
          acoustic: JSON.stringify(it.acoustic || {}).slice(0, 200),
          workPhase: String(ws.workPhase || 'thinking'),
          toolRunning: (ws.toolRunning === true) ? 'true' : 'false',
          idle: (ws.idle === true) ? 'true' : 'false',
          taskSummary: String(digest.task || '').slice(0, 160),
          recentSpoken: recent || '（无）',
        },
        conds: {},
      }
    }
    case 'aux:addressee': {
      const it = isPlainObject(input) ? input : {}
      const ctx = isPlainObject(it.context) ? it.context : {}
      return {
        vars: {
          text: clipText(it.text, 300),
          lastAssistant: clipText(ctx.lastAssistant, 200),
          awaitingReply: ctx.awaitingReply === true ? 'true' : 'false',
          digestTask: clipText(ctx.digestTask, 120),
          inCallKind: ctx.inCallKind === 'video' ? 'video' : 'voice',
          duringPlayback: ctx.duringPlayback === true ? 'true' : 'false',
        },
        conds: {},
      }
    }
    case 'aux:vision': {
      const opts = input && typeof input === 'object' ? input : {}
      const source = opts.source === 'screen' ? '屏幕' : '摄像头画面'
      const q = String(opts.question || '').trim()
      return {
        vars: { source, question: q },
        conds: { hasQuestion: !!q },
      }
    }
    default:
      return { vars: {}, conds: {} }
  }
}
