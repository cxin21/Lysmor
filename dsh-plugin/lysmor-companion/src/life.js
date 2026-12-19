/** 生命状态（只读）：生命面板 8005 /api/state → systemPrompt 注入摘要。
 *
 *  数据源：生命面板服务（code/lifeviz）实时算出的生理/情绪状态，字段见
 *  http://127.0.0.1:8005/api/state（hunger / energy / dopamine / cortisol / valence / axes …）。
 *  契约：只读；端点不可达时回落读 data/state/life_state.json（若有），再不行如实说明「暂不可读」。
 *  同步渲染给 systemPrompt.section 用，异步拉取在 index.js 的轮询里刷新到 cache。
 */
import fs from 'node:fs'
import path from 'node:path'

/** 端点取数：返回 { ok, source, url, data, error }。 */
export async function fetchLifeState(opts = {}) {
  const port = Number(opts.port) || 8005
  const url = 'http://127.0.0.1:' + port + '/api/state'
  const ms = Math.max(200, Number(opts.timeoutMs) || 1500)
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) })
    if (!r.ok) return { ok: false, source: 'endpoint', url, data: null, error: 'HTTP ' + r.status }
    const data = await r.json()
    if (!data || typeof data !== 'object') return { ok: false, source: 'endpoint', url, data: null, error: '响应不是 JSON 对象' }
    return { ok: true, source: 'endpoint', url, data, error: null }
  } catch (e) {
    return { ok: false, source: 'endpoint', url, data: null, error: String((e && e.message) || e).slice(0, 160) }
  }
}

/** 文件回落：data/state/life_state.json / mood_state.json / 鱼脑 lifekernel/state/life_state.json。 */
export function readLifeFile(opts = {}) {
  const repo = String(opts.repoRoot || process.env.LYSMOR_REPO_ROOT || '').trim()
  const fish = String(opts.fishRuntimeDir || process.env.LYSMOR_FISH_RUNTIME || '').trim()
  const cands = []
  const push = (p) => { if (p && !cands.includes(p)) cands.push(p) }
  const envFile = String(process.env.LYSMOR_LIFE_FILE || '').trim()
  if (envFile) push(path.resolve(envFile))
  if (repo) {
    // 鱼脑的生命状态真值在 data/lifekernel/state（DATA_ROOT 契约）；data/state 是桌面端的旧布局。
    push(path.join(repo, 'data', 'lifekernel', 'state', 'life_state.json'))
    push(path.join(repo, 'data', 'state', 'life_state.json'))
    push(path.join(repo, 'data', 'state', 'mood_state.json'))
  }
  if (fish) push(path.join(fish, 'lifekernel', 'state', 'life_state.json'))
  for (const f of cands) {
    try {
      const data = JSON.parse(fs.readFileSync(f, 'utf8'))
      if (data && typeof data === 'object') return { ok: true, source: 'file', path: f, data, error: null }
    } catch { /* next */ }
  }
  return { ok: false, source: 'file', path: cands[0] || null, data: null, error: '文件缺失', candidates: cands }
}

export { renderLifeDigest, compactLifeSummary } from './exposure/renderers/life.js'
