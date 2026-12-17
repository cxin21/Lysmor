/**
 * P0-8 L1 打断状态机（纯函数，无 DOM）。
 *
 * 设计口径（docs/design-final-architecture-2026-12-16.md §3.4.5，参数取自 LiveKit agents
 * voice/turn.py）：首个有声帧 duck；连续有声 ≥500ms → suspend（停播、不清队列，起 2s 计时）；
 * 2s 内仍有人说 → commit（清队列 + gen++）；2s 内静音 → resume（从冻结位置续播）。
 * AEC 热身 3s 内不判打断；连续有声 <400ms 视为 backchannel，只 duck 不挂起。
 *
 * 浏览器端（src/client.js）有一份等价实现：它不能 import ESM（走 DSH ModuleLoader），
 * 由 tests/barge.test.mjs 比对两边的四个门限常量，防漂移。
 */
export const BARGE_DEFAULTS = { minVoiceMs: 500, resumeMs: 2000, warmupMs: 3000, backchannelMs: 400 }

export function createBargeMachine(opts) {
  const o = Object.assign({}, BARGE_DEFAULTS, opts || {})
  let state = 'idle' // idle | duck | suspended | committed
  let voicedSince = 0
  let suspendedAt = 0
  let armAt = 0

  function begin(now) {
    state = 'idle'
    voicedSince = 0
    suspendedAt = 0
    armAt = (Number.isFinite(Number(now)) ? Number(now) : Date.now()) + o.warmupMs
  }
  function reset() { state = 'idle'; voicedSince = 0; suspendedAt = 0 }
  function warmingUp(now) { return (Number.isFinite(Number(now)) ? Number(now) : Date.now()) < armAt }

  /** 每个 VAD 帧调一次；返回 null 或 { type: 'duck'|'suspend'|'resume'|'commit' }。 */
  function frame(input) {
    const now = Number.isFinite(Number(input && input.now)) ? Number(input.now) : Date.now()
    const voiced = !!(input && input.voiced)
    const speaking = !!(input && input.speaking)
    if (!speaking) { reset(); return null }
    if (state === 'committed') return null
    if (warmingUp(now)) return null
    if (state === 'idle') {
      if (!voiced) return null
      voicedSince = now
      state = 'duck'
      return { type: 'duck' }
    }
    if (state === 'duck') {
      if (!voiced) {
        const held = now - voicedSince
        reset()
        return { type: 'resume', reason: held < o.backchannelMs ? 'backchannel' : 'short' }
      }
      if (now - voicedSince >= o.minVoiceMs) {
        state = 'suspended'
        suspendedAt = now
        return { type: 'suspend' }
      }
      return null
    }
    if (state === 'suspended') {
      if (!voiced) { reset(); return { type: 'resume', reason: 'short' } }
      if (now - suspendedAt >= o.resumeMs) { state = 'committed'; return { type: 'commit' } }
      return null
    }
    return null
  }

  return { begin: begin, frame: frame, reset: reset, warmingUp: warmingUp, state: function () { return state }, opts: o }
}
