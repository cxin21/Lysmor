/** 生命状态渲染唯一源（E6）：renderLifeDigest 与 compactLifeSummary；数据读取仍在 life.js。 */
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

/** life 120 紧凑摘要：只放生命/情绪摘要值，剥掉固定标题/来源尾注/空行。 */
export function compactLifeSummary(life) {
  const d = life && life.ok && life.data && typeof life.data === 'object' ? life.data : null
  if (!d) return '生命状态暂不可读'
  const fmt = (v) => (typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '—')
  const build = (withLabels) => {
    const bits = []
    if (d.emotion_level) {
      const labels = withLabels && Array.isArray(d.emotion_labels) && d.emotion_labels.length > 1
        ? '（' + d.emotion_labels.slice(0, 3).join('、') + '）'
        : ''
      bits.push('情绪层级 ' + String(d.emotion_level) + labels)
    }
    if (d.hunger !== undefined) bits.push('饥饿' + fmt(d.hunger) + (withLabels && d.hunger_text ? '（' + d.hunger_text + '）' : ''))
    if (d.energy !== undefined) bits.push('精力' + fmt(d.energy))
    if (d.dopamine !== undefined) bits.push('多巴胺' + fmt(d.dopamine))
    if (d.oxytocin !== undefined) bits.push('催产素' + fmt(d.oxytocin))
    if (d.cortisol !== undefined) bits.push('皮质醇' + fmt(d.cortisol))
    if (d.serotonin !== undefined) bits.push('血清素' + fmt(d.serotonin))
    if (d.pad && typeof d.pad === 'object') {
      const pp = ['pleasure', 'arousal', 'dominance'].filter((k) => d.pad[k] !== undefined).map((k) => k + fmt(d.pad[k]))
      if (pp.length) bits.push('PAD ' + pp.join('/'))
    }
    const ax = d.axes && typeof d.axes === 'object' ? d.axes : null
    if (ax) {
      const ap = []
      if (ax.sympathetic !== undefined) ap.push('交感' + fmt(ax.sympathetic))
      if (ax.parasympathetic !== undefined) ap.push('副交感' + fmt(ax.parasympathetic))
      if (ax.stress_load !== undefined) ap.push('压力' + fmt(ax.stress_load))
      if (ap.length) bits.push('轴 ' + ap.join('/'))
    }
    return bits.join('；')
  }
  if (!build(true)) return '端点已连通，但响应里没有已知的生理字段'
  const withLabels = build(true)
  if (Array.from(withLabels).length <= 120) return withLabels
  return build(false)
}
