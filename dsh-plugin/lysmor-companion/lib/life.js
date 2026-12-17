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

const num = (v, d = 2) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '—')

/** 渲染注入文本：端点/文件实时值优先；都不可读时如实说明。 */
export function renderLifeDigest(life) {
  const head = '【她此刻的生理状态 · 只读（生命面板 8005 /api/state）】'
  if (!life || !life.ok || !life.data) {
    const why = (life && life.error) ? life.error : '端点与文件均不可读'
    return head + '\n生命状态暂不可读（' + why + '）：不要假设她的饥饿/精力/情绪数值，需要时用 lysmor_health 探测。'
  }
  const d = life.data
  const parts = []
  // F-05（2026-12-16）：情绪层级是**内核现算**的（mood_prompt_core.emotion_now，面板与提示词同源），
  // 以前这里只报激素数值，导致在 DSH 里问她「现在什么心情」看不到层级——只看到一堆数字。
  if (d.emotion_level) {
    const labels = Array.isArray(d.emotion_labels) && d.emotion_labels.length > 1
      ? '（' + d.emotion_labels.slice(0, 3).join('、') + '）'
      : ''
    parts.push('情绪层级 ' + String(d.emotion_level) + labels)
  }
  if (d.hunger !== undefined) parts.push('饥饿 ' + num(d.hunger) + (d.hunger_text ? '（' + d.hunger_text + '）' : ''))
  if (d.energy !== undefined) parts.push('精力 ' + num(d.energy))
  if (d.dopamine !== undefined) parts.push('多巴胺 ' + num(d.dopamine))
  if (d.oxytocin !== undefined) parts.push('催产素 ' + num(d.oxytocin))
  if (d.cortisol !== undefined) parts.push('皮质醇 ' + num(d.cortisol))
  if (d.serotonin !== undefined) parts.push('血清素 ' + num(d.serotonin))
  if (d.valence !== undefined) parts.push('情绪效价 ' + num(d.valence))
  // F-01：PAD 基底（内核派生，事件与时间驱动）——只报数值与含义，不教她演情绪。
  if (d.pad && typeof d.pad === 'object') {
    const pp = ['pleasure', 'arousal', 'dominance'].filter((k) => d.pad[k] !== undefined).map((k) => k + ' ' + num(d.pad[k]))
    if (pp.length) parts.push('心情基底 PAD（-1..1）' + pp.join(' / '))
  }
  const ax = d.axes && typeof d.axes === 'object' ? d.axes : null
  if (ax) {
    const ap = []
    if (ax.sympathetic !== undefined) ap.push('交感 ' + num(ax.sympathetic))
    if (ax.parasympathetic !== undefined) ap.push('副交感 ' + num(ax.parasympathetic))
    if (ax.stress_load !== undefined) ap.push('压力负荷 ' + num(ax.stress_load))
    if (ap.length) parts.push('轴：' + ap.join(' / '))
  }
  if (!parts.length) parts.push('端点已连通，但响应里没有已知的生理字段（字段数 ' + Object.keys(d).length + '）')
  const src = life.source === 'endpoint' ? ('来源 ' + (life.url || '8005/api/state')) : ('来源文件 ' + (life.path || 'life_state.json'))
  return head + '\n' + parts.join('；') + '\n（' + src + '；只读数值摘要，不是人格指令。）'
}
