/** M2-5 客户端回归：播放并发与顺序、呼叫条进度合并、SSE 断线轮询兜底、已播边界回报、turnBefore、TTS 失败回退。
 * 静态/切片断言为主，辅以 vm 执行 herCallLabel 与类别表纯逻辑；不启动浏览器。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { CATEGORY_LABELS as SERVER_CATEGORY_LABELS } from '../src/turn/progress.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8').replace(/\r\n/g, '\n')

function slice(start, end) {
  const i = src.indexOf(start)
  const j = src.indexOf(end, i + start.length)
  assert.ok(i >= 0 && j > i, '必须能找到代码区段：' + start)
  return src.slice(i, j)
}
const speech = slice('var SPEECH = (function () {', '  })()\n  // ---------------- 呼叫条进度合并')
const work = slice('var HER_WORK = (function () {', '  // L1 状态机：与 src/barge.js 等价')
const watcher = slice('function HerSpeakWatcher() {', 'function applyVoice(ctx) {')
const deliver = slice('function deliverText(text) {', '// ---- 录音')

// 在 vm 里加载 SPEECH IIFE（静态切片不含结尾的 })()，这里补上并暴露给测试）。
function makeSpeechHarness(opts) {
  const o = opts || {}
  const calls = []
  const sandbox = {
    isNum: (v) => typeof v === 'number' && Number.isFinite(v),
    API: { voiceStream: '/voice/stream', played: '/voice/played' },
    postJson: () => Promise.resolve(),
    markMsg: () => {},
    window: o.window || {},
    AbortController,
    TextDecoder,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: (url, opts) => new Promise((resolve, reject) => { calls.push({ url, opts, resolve, reject }) }),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(speech + '\n  })()\n;globalThis.__speech = SPEECH', sandbox)
  function resolveCall(i) {
    calls[i].resolve({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: () => Promise.resolve('{"ok":true}'),
    })
  }
  return { SPEECH: sandbox.__speech, calls, resolveCall }
}
const flush = () => new Promise((resolve) => setImmediate(resolve))

test('API 表包含 /voice/played、/voice/events、/turn/state', () => {
  assert.ok(src.includes("played: '/__lysmor-companion/voice/played'"))
  assert.ok(src.includes("events: '/__lysmor-companion/voice/events'"))
  assert.ok(src.includes("turnState: '/__lysmor-companion/turn/state'"))
})

test('SPEECH.unlock：在用户手势内创建/恢复 AudioContext；startCall 同步解锁；HerSpeakWatcher 优先用 HER_UI.sid', () => {
  const counts = { ctx: 0, resume: 0, gain: 0 }
  const fakeCtx = {
    state: 'suspended',
    destination: {},
    resume() { counts.resume += 1; this.state = 'running'; return Promise.resolve() },
    createGain() { counts.gain += 1; return { gain: { value: 1, connect() {} }, connect() {} } },
  }
  function FakeAC() { counts.ctx += 1; return fakeCtx }
  const { SPEECH } = makeSpeechHarness({ window: { AudioContext: FakeAC } })
  assert.equal(typeof SPEECH.unlock, 'function', 'SPEECH 必须暴露 unlock()')
  assert.equal(SPEECH.unlock(), true)
  assert.equal(counts.ctx, 1, '首次 unlock 必须创建 AudioContext')
  assert.equal(counts.resume, 1, 'suspended 的 AudioContext 必须 resume')
  assert.equal(counts.gain, 1, '必须建立播放 gain 链')
  assert.ok(speech.includes('unlock: unlock'), '返回对象必须暴露 unlock')
  assert.ok(speech.includes('function tryResume(c)'), 'resume 必须统一走 tryResume 并吞掉 Promise 拒绝')
  const call = slice('function startCall(kind) {', 'HER_CTL.call = startCall')
  assert.ok(call.includes('SPEECH.unlock()'), 'startCall 必须在点击同步栈里解锁 AudioContext')
  assert.ok(call.indexOf('SPEECH.unlock()') < call.indexOf('startVad(k)'), 'unlock 必须在启动 VAD/任何异步之前同步执行')
  assert.ok(watcher.includes('HER_UI.sid || dshCurrentId()'), 'HerSpeakWatcher 必须优先用输入坞发布的当前会话 id')
  assert.ok(watcher.includes('herSub('), 'HerSpeakWatcher 必须订阅 HER_UI.sid/bound 变化')
  assert.equal(src.includes("openPane('companion'"), false, '旧相伴页入口必须清除')
  assert.equal(src.includes('进入相伴'), false, '旧相伴按钮文案必须清除')
})

test('SPEECH：TTS_CONCURRENCY=2 预取、按 seq 排队、receiving 前不排后句', () => {
  assert.match(speech, /var TTS_CONCURRENCY = 2\b/)
  assert.ok(speech.includes('st.inflight < st.limit'), '在途请求数必须受可配并发上限 st.limit 约束')
  assert.ok(speech.includes('function compareItems(a, b)'), '必须有按 seq 的比较器')
  assert.ok(speech.includes('return isNum(it.seq) ? it.seq : 1e12'))
  assert.ok(speech.includes('st.items.sort(compareItems)'))
  assert.ok(speech.includes('function pumpSchedule()'), '必须有顺序合并调度')
  assert.ok(speech.includes('!sorted[i].failed && !sorted[i].scheduledAll'), '只取最小 seq 的未排程句')
  const iPush = speech.indexOf('pushPcm(head, head.chunks.shift())')
  const iWait = speech.indexOf('if (!head.received) return')
  const iDone = speech.indexOf('head.scheduledAll = true')
  assert.ok(iPush >= 0 && iWait > iPush && iDone > iWait, '队头未收完时不得把后句排进 WebAudio')
  assert.ok(speech.includes('function pumpFetch()'), '预取泵必须存在')
  assert.ok(speech.includes('startFetch(it)'))
})

test('SPEECH：setConcurrency 存在且 clamp 1..4（NaN 不变），pumpFetch 用 st.limit 而非硬编码常量', () => {
  assert.match(speech, /var TTS_CONCURRENCY = 2\b/, '默认并发常量保持 2')
  assert.ok(speech.includes('limit: TTS_CONCURRENCY'), 'st.limit 初始等于 TTS_CONCURRENCY')
  assert.ok(speech.includes('function setConcurrency(n)'), '必须定义 setConcurrency')
  assert.ok(speech.includes('setConcurrency: setConcurrency'), '返回对象必须公开 setConcurrency')
  assert.ok(speech.includes('st.inflight < st.limit'), 'pumpFetch 必须比较 st.limit')
  assert.equal(speech.includes('st.inflight < TTS_CONCURRENCY'), false, 'pumpFetch 不得再硬编码常量上限')
  const { SPEECH } = makeSpeechHarness()
  assert.equal(SPEECH.setConcurrency(0), 1, '0 clamp 到 1')
  assert.equal(SPEECH.setConcurrency(1), 1)
  assert.equal(SPEECH.setConcurrency(3), 3)
  assert.equal(SPEECH.setConcurrency(9), 4, '9 clamp 到 4')
  assert.equal(SPEECH.setConcurrency(2.9), 2, '向下取整')
  assert.equal(SPEECH.setConcurrency(NaN), 2, 'NaN 不改变上限')
  assert.equal(SPEECH.setConcurrency(Infinity), 2, '非有限数字不改变上限')
})

test('SPEECH：并发数随配置动态变化（limit=1 串行逐句发，limit=3 三路并发）', async () => {
  // limit=1：3 句入队只发 1 路；首句完成后才发第 2 路，第 2 句完成后才发第 3 路。
  const serial = makeSpeechHarness()
  serial.SPEECH.setConcurrency(1)
  const p1 = serial.SPEECH.enqueue({ text: '一句', _id: 's1', seq: 1 })
  serial.SPEECH.enqueue({ text: '二句', _id: 's2', seq: 2 })
  serial.SPEECH.enqueue({ text: '三句', _id: 's3', seq: 3 })
  await flush()
  assert.equal(serial.calls.length, 1, 'limit=1 时只发 1 路在途请求')
  assert.ok(p1 && typeof p1.then === 'function')
  serial.resolveCall(0)
  await flush()
  assert.equal(serial.calls.length, 2, '首句完成后才发第 2 路')
  serial.resolveCall(1)
  await flush()
  assert.equal(serial.calls.length, 3, '第 2 句完成后才发第 3 路')
  serial.resolveCall(2)
  await flush()
  assert.equal(serial.calls.length, 3, '三句完成不再多发请求')

  // limit=3：3 句入队立即三路并发。
  const parallel = makeSpeechHarness()
  parallel.SPEECH.setConcurrency(3)
  parallel.SPEECH.enqueue({ text: '一句', _id: 't1', seq: 1 })
  parallel.SPEECH.enqueue({ text: '二句', _id: 't2', seq: 2 })
  parallel.SPEECH.enqueue({ text: '三句', _id: 't3', seq: 3 })
  await flush()
  assert.equal(parallel.calls.length, 3, 'limit=3 时三句同时发起 3 路在途请求')
  for (let i = 0; i < 3; i++) parallel.resolveCall(i)
  await flush()
  assert.equal(parallel.calls.length, 3)

  // 排队中调高上限：setConcurrency 触发 pumpFetch，立即补发排队项。
  const raised = makeSpeechHarness()
  raised.SPEECH.setConcurrency(1)
  raised.SPEECH.enqueue({ text: '一句', _id: 'u1', seq: 1 })
  raised.SPEECH.enqueue({ text: '二句', _id: 'u2', seq: 2 })
  raised.SPEECH.enqueue({ text: '三句', _id: 'u3', seq: 3 })
  await flush()
  assert.equal(raised.calls.length, 1)
  raised.SPEECH.setConcurrency(3)
  await flush()
  assert.equal(raised.calls.length, 3, '调高上限后 pumpFetch 立即启动排队项')
  for (let i = 0; i < 3; i++) raised.resolveCall(i)
  await flush()
})

test('watcher：/voice/queue 响应的 concurrency 下发给 SPEECH.setConcurrency（仅有限数字）', () => {
  assert.ok(watcher.includes('fetchJson(url).then(function (r) {'), '仍轮询 /voice/queue')
  assert.ok(watcher.includes('if (isNum(r.concurrency)) SPEECH.setConcurrency(r.concurrency)'), '必须把响应 concurrency 传给 SPEECH.setConcurrency，clamp 交给 SPEECH')
  const iGuard = watcher.indexOf('if (!alive || !r || !r.ok || !stillOwner()) return')
  const iCall = watcher.indexOf('if (isNum(r.concurrency)) SPEECH.setConcurrency(r.concurrency)')
  const iInit = watcher.indexOf('if (cursorRef.current < 0)')
  assert.ok(iGuard >= 0 && iCall > iGuard && iInit > iCall, '先校验响应与租约，再在 init=1 返回前下发并发')
})

test('SPEECH：stop 前 40ms 线性淡出、gen++ 立即挡迟到分块，duck/suspend/resume/playedMs 保留', () => {
  assert.ok(speech.includes('st.gen += 1'))
  assert.ok(speech.includes('if (gen !== st.gen)'), '打断后迟到分块/读取必须被代际号挡掉')
  assert.ok(speech.includes('if (st.gain && c) {'))
  assert.ok(speech.includes('st.gain.gain.cancelScheduledValues(t)'))
  assert.ok(speech.includes('st.gain.gain.setValueAtTime(st.gain.gain.value, t)'))
  assert.ok(speech.includes('st.gain.gain.linearRampToValueAtTime(0, t + 0.04)'), 'stop 必须线性淡出 40ms（20–60ms 内）')
  assert.ok(speech.includes('}, 40)'), '40ms 后才硬取消 sources')
  assert.ok(speech.includes('s.onended = null; s.stop(0)'))
  assert.ok(speech.includes('function duck()'))
  assert.ok(speech.includes('function suspend()'))
  assert.ok(speech.includes('function resume()'))
  assert.ok(speech.includes('st.gain.gain.linearRampToValueAtTime(1, t + 0.2)'), 'resume 200ms 恢复音量保持')
  assert.ok(speech.includes('function playedMs()'))
  assert.ok(speech.includes('function enqueue(body)'))
  assert.ok(speech.includes('function speak(body) { stop(); return enqueue(body) }'))
})

test('已播边界回报：POST /voice/played 带 session/lane/sentenceId/offsetChars/at，缺 sid/sentenceId 不报', () => {
  assert.ok(speech.includes("var body = { session: String(sid), lane: 'work', sentenceId: sentenceId, offsetChars: off, at: now }"))
  assert.ok(speech.includes('postJson(API.played, body)'))
  assert.ok(speech.includes('postJson(API.played, body).catch(function () {})'), '回报失败必须静默、不打断播放')
  assert.ok(speech.includes('if (!sid || !sentenceId) return false'), '没有 sid 或 sentenceId 不报')
  const pp = slice('function postPlayed(item, offsetChars, force) {', 'function currentItemAt(now) {')
  assert.ok(pp.includes("var sid = item.session || (typeof HER_UI !== 'undefined' && HER_UI.sid) || (typeof dshCurrentId === 'function' ? dshCurrentId() : '')"))
  assert.ok(pp.includes('var sentenceId = item.sentenceId ? String(item.sentenceId) : \'\''))
})

test('已播边界回报：同句 200ms 节流 + 句末 force 必报 + stop 时强制上报', () => {
  assert.ok(speech.includes('var PLAYED_THROTTLE_MS = 200'))
  assert.ok(speech.includes('if (!force && item.lastReportAt && (now - item.lastReportAt) < PLAYED_THROTTLE_MS) return false'))
  assert.ok(speech.includes('item.lastReportAt = now'))
  assert.ok(speech.includes('postPlayed(item, item.chars, true) // 句末必报一次'), '最后一块 onended 必须 force 报满句')
  assert.ok(speech.includes('function finalizeItem(item) {') && speech.includes('finalizeItem(item)'), 'onended 末块走 finalizeItem')
  assert.ok(speech.includes('reportCurrentPlayed(true)'), 'stop() 必须强制上报当前句边界')
  assert.ok(speech.includes('postPlayed(item, offsetCharsFor(item, now), force)'))
  assert.ok(speech.includes('setInterval(tickPlayed, 100)'), '播放中周期检查边界（内部 200ms 节流）')
})

test('已播字符换算：AudioContext 已播秒 / 本句总秒 × 字符数，四舍五入并 clamp 0..chars', () => {
  const off = slice('function offsetCharsFor(item, now) {', '// 已播边界回报')
  assert.ok(off.includes('var total = (item.received && item.fetchDur > 0) ? item.fetchDur : item.duration'))
  assert.ok(off.includes('var sec = Math.max(0, Math.min(now - item.audioStart, total))'))
  assert.ok(off.includes('var off = Math.round((sec / total) * chars)'))
  assert.ok(off.includes('if (off > chars) off = chars'))
  assert.ok(off.includes('if (!isFinite(off) || off < 0) off = 0'))
  // vm 执行纯换算函数验证数值口径
  const sandbox = { isNum: (v) => typeof v === 'number' && Number.isFinite(v) }
  vm.runInNewContext(off + '; globalThis.__f = offsetCharsFor', sandbox)
  const f = sandbox.__f
  const item = { chars: 100, received: true, fetchDur: 4, duration: 4, audioStart: 10 }
  assert.equal(f(item, 10), 0)
  assert.equal(f(item, 11), 25)
  assert.equal(f(item, 12), 50)
  assert.equal(f(item, 11.03), 26, '已播 1.03s/4s × 100 = 25.75 四舍五入为 26')
  assert.equal(f(item, 11.01), 25, '已播 1.01s/4s × 100 = 25.25 四舍五入为 25')
  assert.equal(f(item, 99), 100, 'clamp 到 chars')
  assert.equal(f(item, 0), 0, 'clamp 到 0')
  assert.equal(f({ ...item, chars: 0 }, 12), 0)
  assert.equal(f({ ...item, audioStart: 0 }, 12), 0)
})

test('watcher：并发预取（不再串行等上一句），仍经 SPEECH.enqueue 且带 sentenceId/lane/turn/seq/session', () => {
  assert.ok(watcher.includes('SPEECH.enqueue({ text: it.text, _id: it.id })'), '必须保留既有 enqueue 调用字面（旧静态断言）')
  assert.ok(watcher.includes('SPEECH.meta({ _id: it.id, sentenceId: it.sentenceId || it.sentence_id, lane: it.lane || \'work\', turn: it.turn, seq: it.seq, session: sid'))
  assert.equal(watcher.includes('SPEECH.speak('), false, '自动朗读不得用 speak() 打断上一句')
  assert.equal(watcher.includes('chainRef.current.then'), false, '不得再串行等待上一句请求完成才发下一句')
  assert.ok(watcher.includes("if (it.cut) { SPEECH.stop(); chainRef.current = Promise.resolve(); return }"), 'cut 仍立即停播')
  assert.ok(watcher.includes("'&init=1'") && watcher.includes("'&since=' + cursorRef.current"), '游标仍按 seq 且首次 init=1 不回放')
  assert.ok(speech.includes('if (st.seen[body._id]) return Promise.resolve()'), 'same _id 只播一次，重连/双轮询不重复播')
})

test('SSE：订阅 /voice/events，监听五类事件、解析 data JSON、按当前会话过滤', () => {
  assert.ok(work.includes("var EVENTS = ['work/state', 'work/progress', 'work/end', 'speech/queued', 'speech/cut']"))
  assert.ok(work.includes('openEs(API.events + \'?session=\' + encodeURIComponent(st.sid))'), 'API.events 必须来自 API 表')
  assert.ok(work.includes('new window.EventSource(url)') && work.includes('new EventSource(url)'), '必须用 EventSource 建立订阅')
  assert.ok(work.includes("'?session=' + encodeURIComponent(st.sid)"))
  assert.ok(work.includes("if (es.addEventListener) es.addEventListener(t, function (ev) { handleSse(t, ev) })"))
  assert.ok(work.includes('try { msg = JSON.parse(ev && ev.data) } catch (e) { return }'))
  assert.ok(work.includes('if (msg.session != null && String(msg.session) !== String(st.sid)) return'), '必须按当前会话过滤')
  for (const t of ['work/state', 'work/progress', 'work/end', 'speech/queued', 'speech/cut']) {
    assert.ok(work.includes("t === '" + t + "'"), '缺事件处理：' + t)
  }
})

test('呼叫条进度：work/state + work/progress 写入 HER_UI.work 同形状字段，不覆盖 callPhase', () => {
  assert.ok(work.includes('HER_UI.work = out'))
  assert.ok(work.includes('var out = { phase: cur.phase, category: cur.category, step: cur.step, turn: cur.turn, elapsedMs: cur.elapsedMs, silentMs: cur.silentMs, at: cur.at }'))
  assert.ok(work.includes("if (t === 'work/state') applyStatePayload(p, at)"))
  assert.ok(work.includes("else if (t === 'work/progress') applyProgress(p, at)"))
  const state = slice('function applyStatePayload(p, at) {', 'function applyProgress(p, at) {')
  assert.ok(state.includes("phase: phase,"))
  assert.ok(state.includes("category: p && typeof p.category === 'string' ? p.category : (phase === 'tool' ? 'other' : '')"))
  assert.ok(state.includes('step: p && isNum(p.step) ? p.step : null'))
  assert.ok(state.includes('turn: p && isNum(p.turn) ? p.turn : null'))
  assert.ok(state.includes('elapsedMs: p && isNum(p.elapsedMs) ? p.elapsedMs : 0'))
  const prog = slice('function applyProgress(p, at) {', 'function applyEnd(p, at) {')
  assert.ok(prog.includes('elapsedMs: p && isNum(p.elapsedMs) ? p.elapsedMs : cur.elapsedMs'))
  assert.ok(prog.includes('silentMs: p && isNum(p.silentMs) ? p.silentMs : cur.silentMs'))
  assert.ok(prog.includes('at: at'))
  assert.equal(/HER_UI\.callPhase\s*=/.test(work), false, '进度状态不得覆盖 callPhase')
})

test('speech/queued 只更新状态不触发播放；speech/cut 才停播；播放仍由 /voice/queue watcher 驱动', () => {
  const qStart = work.indexOf("else if (t === 'speech/queued') {")
  const qEnd = work.indexOf("} else if (t === 'speech/cut') {", qStart)
  assert.ok(qStart >= 0 && qEnd > qStart)
  const q = work.slice(qStart, qEnd)
  assert.ok(q.includes('HER_UI.speechQueued = st.queued'))
  assert.ok(!q.includes('SPEECH.enqueue') && !q.includes('SPEECH.speak'), 'SSE speech/queued 绝不能触发播放')
  const cut = work.slice(qEnd, work.indexOf('function handleSse(type, ev) {', qEnd))
  assert.ok(cut.includes('SPEECH.stop()'), 'speech/cut 应停播')
  assert.ok(watcher.includes('SPEECH.enqueue({ text: it.text, _id: it.id })'), '唯一播放入口仍是 /voice/queue watcher')
})

test('SSE 断线 → 关闭 EventSource 并每 3000ms 轮询 /turn/state；每 5s 重连，成功后停轮询', () => {
  assert.ok(work.includes('function onSseDown() {') && work.includes('closeEs()') && work.includes('startPolling()') && work.includes('startRetry()'))
  assert.ok(work.includes('es.onerror = function () { if (st.es !== es) return; onSseDown() }'))
  assert.ok(work.includes('es.onclose = function () { if (st.es !== es) return; onSseDown() }'))
  assert.ok(work.includes('st.pollTimer = setInterval(pollOnce, 3000)'), '断线兜底必须 3s 轮询')
  assert.ok(work.includes('}, 5000)'), '重连尝试必须每 5s')
  const onopen = slice('es.onopen = function () {', 'es.onerror =')
  assert.ok(onopen.includes('stopPolling()') && onopen.includes('stopRetry()'), '重连成功必须停轮询')
  assert.ok(work.includes("fetchJson(API.turnState + '?session=' + encodeURIComponent(sid))"), '轮询必须打 /turn/state?session=')
  assert.ok(work.includes('if (!state && Array.isArray(d.states))'))
  assert.ok(work.includes('String(d.states[i].session) === String(sid)'))
  const poll = slice('function applyPollState(d, sid, at) {', 'function pollOnce() {')
  for (const field of ['phase', 'category', 'step', 'turn', 'elapsedMs', 'silentMs', 'at']) {
    assert.ok(poll.includes(field + ':'), '轮询 state 必须映射 ' + field)
  }
})

test('老宿主降级：无 EventSource 直接走轮询；close/切会话清理 EventSource、定时器与 work', () => {
  assert.ok(work.includes("var ES = (typeof window !== 'undefined' && window.EventSource) || (typeof EventSource !== 'undefined' ? EventSource : null)"))
  assert.ok(work.includes('if (!ES) { startPolling(); return }'), '无 EventSource 直接轮询兜底')
  const td = slice('function teardown(clear) {', 'function open(sid) {')
  assert.ok(td.includes('closeEs()'))
  assert.ok(td.includes('stopPolling()'))
  assert.ok(td.includes('stopRetry()'))
  assert.ok(td.includes('st.sid = \'\''))
  assert.ok(td.includes('st.lastTurn = null'))
  assert.ok(td.includes('HER_UI.work = null'))
  assert.ok(work.includes('function close() { teardown(true) }'))
  assert.ok(src.includes('if (sid && bound) HER_WORK.open(sid)'))
  assert.ok(src.includes('else if (!herCallOn()) HER_WORK.close()'))
  assert.ok(src.includes('return function () { HER_WORK.close() }'))
  const vad = slice('function startVad(callKind) {', 'function endCall() {')
  assert.ok(vad.includes('HER_WORK.open(sid)'), '起麦即开启进度订阅')
  const end = slice('function endCall() {', 'function startCall(kind) {')
  assert.ok(end.includes('HER_WORK.close()'), '挂断必须清理进度订阅与 work')
})

test('herCallLabel 类别表与 src/turn/progress.js CATEGORY_LABELS 逐项一致', () => {
  const line = src.slice(src.indexOf('var CATEGORY_LABELS = {'), src.indexOf('\n', src.indexOf('var CATEGORY_LABELS = {')))
  const sandbox = {}
  vm.runInNewContext(line + '; globalThis.__cat = CATEGORY_LABELS', sandbox)
  const clientTable = JSON.parse(JSON.stringify(sandbox.__cat))
  const serverTable = JSON.parse(JSON.stringify(SERVER_CATEGORY_LABELS))
  assert.deepEqual(clientTable, serverTable)
  assert.equal(Object.keys(clientTable).length, 8)
  for (const v of Object.values(clientTable)) assert.equal(typeof v, 'string')
})

test('herCallLabel 合并规则：speaking 优先；thinking/tool/streaming/finalizing/aborted/idle 文案', () => {
  const labelSrc = slice('function herWorkSec(w) {', 'function herCallClock(since) {')
  function labelWith(HER_UI, playing) {
    const sandbox = {
      HER_UI,
      SPEECH: { isActive: () => playing === true },
      CATEGORY_LABELS: JSON.parse(JSON.stringify(SERVER_CATEGORY_LABELS)),
      isNum: (v) => typeof v === 'number' && Number.isFinite(v),
      herCallOn: () => HER_UI.callKind === 'voice' || HER_UI.callKind === 'video',
    }
    vm.runInNewContext(labelSrc + '; globalThis.__label = herCallLabel', sandbox)
    return sandbox.__label()
  }
  const now = Date.now()
  const base = { callKind: 'voice', callPhase: 'listening', work: null }
  // 非通话为空
  assert.equal(labelWith({ ...base, callKind: '' }, false), '')
  // speaking 优先（callPhase speaking 或 SPEECH 正在播），即便 work 是 tool
  assert.equal(labelWith({ ...base, callPhase: 'speaking', work: { phase: 'tool', category: 'shell', step: 2, elapsedMs: 9000, at: now } }, false), '她在说')
  assert.equal(labelWith({ ...base, work: { phase: 'tool', category: 'shell', step: 2, elapsedMs: 9000, at: now } }, true), '她在说')
  // thinking 带秒数（elapsedMs + 本地流逝）
  assert.equal(labelWith({ ...base, work: { phase: 'thinking', category: '', step: null, elapsedMs: 3200, at: now } }, false), '她在想… · 3s')
  // tool：类别中文 + 第 N 步 + 秒；无 step 省略第 N 步；未知类别回落 忙一下
  assert.equal(labelWith({ ...base, work: { phase: 'tool', category: 'shell', step: 2, elapsedMs: 8000, at: now } }, false), '跑命令… · 第 2 步 · 8s')
  assert.equal(labelWith({ ...base, work: { phase: 'tool', category: 'fs-read', step: null, elapsedMs: 8000, at: now } }, false), '看文件… · 8s')
  assert.equal(labelWith({ ...base, work: { phase: 'tool', category: 'shell', step: 0, elapsedMs: 8000, at: now } }, false), '跑命令… · 8s')
  assert.equal(labelWith({ ...base, work: { phase: 'tool', category: 'weird', step: 1, elapsedMs: 1000, at: now } }, false), '忙一下… · 第 1 步 · 1s')
  // 其余阶段 / idle 回落既有 听/想 逻辑
  assert.equal(labelWith({ ...base, work: { phase: 'streaming', elapsedMs: 0, at: now } }, false), '她在说')
  assert.equal(labelWith({ ...base, work: { phase: 'finalizing', elapsedMs: 0, at: now } }, false), '她在整理…')
  assert.equal(labelWith({ ...base, work: { phase: 'aborted', elapsedMs: 0, at: now } }, false), '已停止')
  assert.equal(labelWith({ ...base, work: { phase: 'idle', elapsedMs: 0, at: now } }, false), '在听你说')
  assert.equal(labelWith({ ...base, callPhase: 'thinking', work: null }, false), '她在想…')
  assert.equal(labelWith({ ...base, callPhase: 'idle', work: null }, false), '在听你说')
})

test('deliverText body 仅在 turnBefore 为有限数字时携带；语音起点从 work/state 或 /turn/state 取轮号', () => {
  assert.ok(deliver.includes('var turnBefore = arguments.length > 1 ? arguments[1] : undefined'))
  assert.ok(deliver.includes('var tb = isNum(turnBefore) ? turnBefore : (HER_WORK && HER_WORK.currentTurn ? HER_WORK.currentTurn() : null)'))
  assert.ok(deliver.includes('var sayBody = { session: sid, text: txt, utteranceId: utteranceId }'))
  assert.ok(deliver.includes('if (isNum(tb)) sayBody.turnBefore = tb'), '仅有限数字才加 turnBefore 字段')
  assert.ok(deliver.includes('body: JSON.stringify(sayBody)'))
  assert.ok(!deliver.includes('setDraft'), 'deliverText 成功路径不得写草稿')
  assert.equal(/JSON\.stringify\(\{[^}]*turnBefore/.test(deliver), false, 'turningBefore 不得无条件放进 body')
  const rec = slice('function startRecorder(stream, opts) {', '// ---- 通话（VAD）')
  assert.ok(rec.includes('var turnBefore = HER_WORK.currentTurn()'), 'ASR 开始提交时读取当前轮号')
  assert.ok(rec.includes('var t0 = Date.now()'), 'MediaRecorder 旧路径也记录语音终点时刻 t0')
  assert.ok(rec.includes('var epoch = PAGE_EPOCH'), '旧路径沿用页面级 epoch')
  assert.ok(rec.includes('var seq = nextPageFinalSeq()'), '旧路径每发 final 递增页面级 seq')
  assert.ok(rec.includes('wav16Samples(wav)'), '旧路径从 WAV 还原采样用于声纹')
  assert.ok(rec.includes('collectAddresseeEvidence(samples16k, baseEv,'), '旧路径也必须采集声纹证据，不能 ownerScore:null 直接放行')
  assert.ok(rec.includes("deliverText(String(r.text).trim(), turnBefore, { t0: t0, utteranceId: uid, seq: seq, epoch: epoch, addressee: ev })"), '旧路径交付带 t0/seq/epoch/addressee 与本次唯一 utteranceId（M6-1/WP-B）')
  assert.ok(rec.includes("var uid = 'u-' + epoch + '-' + (r.requestId != null ? r.requestId : mrRid)"), '旧路径幂等键带 epoch 前缀（防刷新/多标签页撞键）')
  assert.ok(work.includes("if (isNum(out.turn)) st.lastTurn = out.turn"))
  assert.ok(work.includes('if (HER_UI.work && isNum(HER_UI.work.turn)) return HER_UI.work.turn'))
  assert.ok(work.includes("return isNum(st.lastTurn) ? st.lastTurn : null"))
})

test('TTS 失败回退：非 ok / ok:false / 网络错 / JSON 错 → 气泡提示「我说不出来，你看字」且跳过该句继续后续', () => {
  assert.ok(speech.includes("markMsg('我说不出来，你看字')"), '失败必须出文本回退文案')
  assert.ok(src.includes("function markMsg(m) { try { if (HER_CTL && typeof HER_CTL.notice === 'function') HER_CTL.notice(m) } catch (e) {} }"), 'markMsg 经 HER_CTL.notice 落到既有提示（文字气泡仍保留）')
  const fail = slice('function failItem(item) {', 'function pushPcm(item, pcm) {')
  assert.ok(fail.includes('item.failed = true'))
  assert.ok(fail.includes('removeItem(item)'), '该句跳过、不阻断后续')
  assert.ok(fail.includes('pumpFetch()') && fail.includes('pumpSchedule()'), '失败后继续后续句请求/排程')
  assert.ok(speech.includes("throw new Error((j && j.error) || ('语音流 HTTP ' + r.status))"), '非 ok 响应')
  assert.ok(speech.includes("if (msg.error || msg.ok === false) throw new Error(String(msg.error || '语音合成失败'))"), 'SSE {ok:false,error}')
  assert.ok(speech.includes("try { j = JSON.parse(t) } catch (e) { throw new Error('语音流响应不是 JSON') }"), 'JSON 错误')
  assert.ok(speech.includes("try { msg = JSON.parse(payload) } catch (e) { throw new Error('语音流 JSON 解析失败') }"), 'SSE JSON 解析错误')
  assert.ok(speech.includes("if (err && (err.name === 'AbortError' || String(err).indexOf('Abort') >= 0)) {"), 'stop/打断的 Abort 不得误判为 TTS 失败')
  assert.ok(speech.includes('if (item.gen !== st.gen) return'), '旧代际失败不得触发提示')
})
