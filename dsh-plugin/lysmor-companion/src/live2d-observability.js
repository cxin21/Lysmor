/** P7 Live2D 灰度/观测纯函数：只聚合计数与开关，不接受/返回推理正文、曲线或用户文本。
 *  status 路由与离线测试共用；比率在分母为 0 时返回 null（不伪造 0% 或 100%）。 */

export function safeRatio(part, total) {
  const p = Number(part)
  const t = Number(total)
  if (!Number.isFinite(p) || !Number.isFinite(t) || t <= 0) return null
  const v = p / t
  return Math.max(0, Math.min(1, Math.round(v * 10000) / 10000))
}

function num(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0 }

function copyCounts(obj, keys) {
  const out = {}
  for (const k of keys) out[k] = num(obj && obj[k])
  return out
}

export function buildLive2dObservability(input = {}, now = Date.now()) {
  const src = input && typeof input === 'object' ? input : {}
  const f = src.features && typeof src.features === 'object' ? src.features : {}
  const m = src.metrics && typeof src.metrics === 'object' ? src.metrics : {}
  const sidecar = m.sidecar && typeof m.sidecar === 'object' ? m.sidecar : {}
  const inline = m.inline && typeof m.inline === 'object' ? m.inline : {}
  const dropped = m.queueDropped && typeof m.queueDropped === 'object' ? m.queueDropped : {}
  const sse = src.sse && typeof src.sse === 'object' ? src.sse : {}
  const ackStatus = copyCounts(m.ackStatus, ['completed', 'cancelled', 'expired', 'failed', 'running'])
  const ackTotal = ackStatus.completed + ackStatus.cancelled + ackStatus.expired + ackStatus.failed
  const sidecarCalls = num(sidecar.calls)
  const sidecarView = copyCounts(sidecar, ['calls', 'attempts', 'timeouts', 'invalid', 'errors', 'unsupported', 'fallback', 'cancelled', 'stale', 'breakerOpen', 'breaker', 'ok', 'skipped', 'busy', 'cooldown', 'explicit', 'unavailable'])
  const sidecarLastError = typeof sidecar.lastErrorCode === 'string' && sidecar.lastErrorCode ? sidecar.lastErrorCode.slice(0, 32) : ''
  if (sidecarLastError) sidecarView.lastErrorCode = sidecarLastError
  const sidecarBreakerCount = sidecar.breakerOpen != null ? num(sidecar.breakerOpen) : num(sidecar.breaker)
  const inlineAccepted = num(inline.accepted)
  const inlineRejected = num(inline.rejected)
  const ssePublished = num(sse.published != null ? sse.published : m.ssePublished)
  const sseDropped = num(sse.dropped != null ? sse.dropped : m.sseDropped)
  const queueStale = num(dropped.stale)
  const queueNoClient = num(dropped.noClient)
  const rollback = {
    clipMixer: 'live2d.clipMixer.enabled',
    freeMotion: 'live2d.freeMotion.enabled',
    director: 'live2d.director.enabled',
    lifeLayer: 'live2d.lifeLayer.enabled',
    contract: 'live2d.contract.enabled',
    inlineMarkers: 'live2d.inlineMarkers.enabled',
    workshop: 'live2d.workshop.enabled',
    note: '任一异常时关闭对应配置开关即回退；inlineMarkers 另需宿主输出过滤确认，不得仅凭开关开启。',
  }
  return {
    at: new Date(Number.isFinite(Number(now)) ? Number(now) : Date.now()).toISOString(),
    rollout: {
      clipMixer: f.clipMixer === true,
      freeMotion: f.freeMotion === true,
      director: f.director === true,
      directorMode: String(f.directorMode || 'hybrid').slice(0, 16),
      directorShadow: f.directorShadow === true,
      lifeLayer: f.lifeLayer === true,
      contract: f.contract === true,
      inlineMarkers: f.inlineMarkers === true,
      inlineMarkersRequested: f.inlineMarkersRequested === true,
      inlineHostFilterConfirmed: f.inlineHostFilterConfirmed === true,
      workshop: f.workshop === true,
      rationalL0: f.rationalL0 !== false,
    },
    counters: {
      phaseTransitions: num(m.phaseTransitions),
      actionsBySource: copyCounts(m.actionsBySource, ['llm', 'inline', 'director', 'runtime', 'auto']),
      validationReject: Object.assign({}, m.validationReject && typeof m.validationReject === 'object' ? m.validationReject : {}),
      queueDropped: { noClient: queueNoClient, stale: queueStale },
      sse: { published: ssePublished, dropped: sseDropped, subscribers: num(sse.subscribers) },
      sidecar: sidecarView,
      inline: { accepted: inlineAccepted, rejected: inlineRejected },
      ack: { total: ackTotal, completed: ackStatus.completed, cancelled: ackStatus.cancelled, expired: ackStatus.expired, failed: ackStatus.failed },
    },
    ratios: {
      ackCompleted: safeRatio(ackStatus.completed, ackTotal),
      ackCancelled: safeRatio(ackStatus.cancelled, ackTotal),
      ackExpired: safeRatio(ackStatus.expired, ackTotal),
      ackFailed: safeRatio(ackStatus.failed, ackTotal),
      sidecarOk: safeRatio(sidecarView.ok, sidecarCalls),
      sidecarFallback: safeRatio(sidecarView.fallback, sidecarCalls),
      sidecarTimeout: safeRatio(sidecarView.timeouts, sidecarCalls),
      sidecarInvalid: safeRatio(sidecarView.invalid, sidecarCalls),
      sidecarErrors: safeRatio(sidecarView.errors, sidecarCalls),
      sidecarBreaker: safeRatio(sidecarBreakerCount, sidecarCalls),
      inlineReject: safeRatio(inlineRejected, inlineAccepted + inlineRejected),
      sseDrop: safeRatio(sseDropped, ssePublished + sseDropped),
      queueStale: safeRatio(queueStale, queueStale + queueNoClient),
    },
    rollback,
  }
}
