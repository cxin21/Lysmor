/** P0-9 单脑白名单（设计 §3.7.2）：谁能产生「她的话」，以及代理路由允许的用途。 */

/** 允许产生「她的话」的调用点。新增任何一条都必须同时改这张表和 tests/single-brain.test.mjs。 */
export const SPEAK_SITES = Object.freeze([
  { id: 'W1', where: 'dsh-session:main-turn', how: '宿主主轮（用户输入触发）', inPlugin: false },
  { id: 'W2', where: 'index.js:deliverToSessions', how: 'cue -> agent.followup（同一会话生成正文）', inPlugin: true },
  { id: 'W3', where: 'tool-output', how: '子代理/工具输出（不朗读、不进人格）', inPlugin: false },
  { id: 'B1', where: 'index.js:dispatchCallFinalSpeech', how: 'W canonical 结果本地渲染短 speakable -> TTS（不读 W 全文；Speaker 分支仅 opt-in）', inPlugin: true },
  { id: 'B2', where: 'index.js:talkBranchReply', how: '可见 Talk 通话分支回答 -> TTS', inPlugin: true },
  { id: 'B3', where: 'index.js:queueCallAck', how: '通话已接受指令的模板短确认（不是任务结果）', inPlugin: true },
])

/** 代理路由允许的非对话用途。'dialogue' 明确禁止：她的发言只能由 DSH 会话生成。 */
export const LLM_PURPOSES = Object.freeze(['summary', 'title', 'screen-note', 'embedding', 'other'])

export const LLM_PURPOSE_DEFAULT = 'unspecified'

/** 判定一次代理调用属于什么用途。dialogue 一律拒绝（返回 ok:false）。 */
export function classifyLlmPurpose(raw) {
  const p = String(raw == null ? '' : raw).trim().toLowerCase()
  if (!p) return { ok: true, purpose: LLM_PURPOSE_DEFAULT }
  if (p === 'dialogue' || p === 'chat' || p === 'reply') return { ok: false, code: 'dialogue-forbidden', purpose: p }
  if (LLM_PURPOSES.includes(p)) return { ok: true, purpose: p }
  return { ok: true, purpose: 'other', requested: p }
}
