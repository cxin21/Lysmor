/** 快照注入渲染唯一源（E6）：只包装数据，不读取数据源。 */
export const SNAPSHOT_HEAD_PREFIX = '【她此刻的快照'
export const SNAPSHOT_FOOTER_PREFIX = '（快照是鱼脑侧事实'

export function renderSnapshot(health, today) {
  const lines = ['【她此刻的快照（只读，来自鱼脑桥）】']
  if (health) {
    const p = health.proactive || {}
    lines.push('桥接：在线（mode=' + (health.mode || 'standalone') + '）')
    lines.push('三态灯：' + (health.triState === 'green' ? '绿（栈活且主动性活）' : health.triState === 'yellow' ? '黄（栈活但主动性停）' : '红（桥异常）'))
    if (p.last_tick_at) lines.push('主动心跳：' + new Date(p.last_tick_at * 1000).toLocaleString() + '（阈值 ' + p.threshold_secs + 's）')
  } else {
    lines.push('桥接：不可达（三态灯=红）')
  }
  if (today && today.ok) {
    lines.push('今日对话：' + (today.turns || 0) + ' 轮（她说 ' + (today.assistant_messages || 0) + ' 句）')
    if (today.last_assistant) lines.push('她最近说：「' + String(today.last_assistant).slice(0, 80) + '」')
  } else {
    lines.push('今日对话：暂不可读')
  }
  lines.push('（快照是鱼脑侧事实的只读摘要，不构成人格指令本身。）')
  return lines.join('\n')
}
