/** M0-3 离线回放基线回归（设计 §0.2 / §0.3 / §0.5 尺子 1）：可复现、固定种子、不依赖真实 ~/.dsh。
 *
 *  这里逐条钉住 §0.2 的口径：多帧切帧、turn 区间、tool 区间（callId 在 data.message.toolCallId）、
 *  插话等待=轮末、steer 下界=下一个 step/start、以及「同 seed 两次运行逐位一致」。
 *  真实会话目录只在 LYSMOR_SESSION_DIR 存在时跑（可选集成），否则 skip —— CI 上没有 ~/.dsh 也能全绿。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { mulberry32, percentile, seedDistribution, summarize } from './stats.mjs'
import { collectSessionFiles, decodeSessionFile, frameStarts, normalize, requireZstd } from './sessions.mjs'

// 确定性合成事件集：turn1 = 2 个 step + 1 个工具（200→600，400ms），turn2 = 纯文本轮。
// 手算口径：turn [1000, 3000] → p50=1000、p95=3000、p99=3000、max=3000；step [2, 1] → p50=1、p95=2；
// 工具 [400] → p50=p95=p99=max=400；含工具的 turn [1000] → toolTurnP50=toolTurnP95=1000；
// toolTurnShare 的分母只算含工具的 turn（1000）→ 400/1000 = 0.4 → 40%（工具时长占工具轮时长）；
// turnsWithTool / turnsWithToolShare = 含工具的 turn 数 / 总 turn 数 → 1/2 = 0.5（轮数占比）——
// 这两个「占比」口径不同，下面各有一条断言钉住，别把它们当成同一格。
const FIXTURE = [
  { type: 'turn/start', time: 0, turn: 1 },
  { type: 'step/start', time: 10, turn: 1, step: 1 },
  { type: 'tool/call', time: 200, turn: 1, step: 1, callId: 'c1', name: 'read' },
  { type: 'step/start', time: 600, turn: 1, step: 2 },
  { type: 'tool/result', time: 600, turn: 1, step: 2, callId: 'c1' },
  { type: 'turn/end', time: 1000, turn: 1, reason: 'completed' },
  { type: 'turn/start', time: 2000, turn: 2 },
  { type: 'step/start', time: 2100, turn: 2, step: 1 },
  { type: 'turn/end', time: 5000, turn: 2, reason: 'completed' },
]

// 等待分位是「种子 1 的 20 个到达点」手算出来的常量（见报告里的到达点/等待明细）。
// 到达点 = turn.start + r * turn 时长；插话等待 = turn.end - 到达点；steer 等待 = 下一个 step/start - 到达点。
const SEED1 = {
  turns: 2,
  turnP50: 1000,
  turnP95: 3000,
  turnP99: 3000,
  turnMax: 3000,
  toolCalls: 1,
  toolP50: 400,
  toolP95: 400,
  toolP99: 400,
  toolMax: 400,
  toolTurnShare: 0.4,
  toolTurnSharePct: 40,
  turnsWithTool: 1,
  turnsWithToolShare: 0.5,
  toolTurnP50: 1000,
  toolTurnP95: 1000,
  stepsP50: 1,
  stepsP95: 2,
  queueWaitP50: 719,
  queueWaitP95: 2583,
  steerWaitP50: 387,
  steerWaitP95: 2583,
  reasons: { completed: 2 },
}

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** 把事件数组压成一帧 zstd（一次 append 一帧，正是真实会话文件的写法）。 */
function frameOf(events) {
  const text = events.map((e) => JSON.stringify(e)).join('\n') + '\n'
  return zlib.zstdCompressSync(Buffer.from(text))
}

const countLines = (text) => text.split('\n').filter((l) => l.trim()).length

test('percentile：最近秩（不插值）、无样本 null、p 越界抛错', () => {
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2, 'ceil(0.5*4)=2 → 第 2 个，不是 2.5')
  assert.equal(percentile([1, 2, 3, 4], 0.95), 4)
  assert.equal(percentile([1, 2, 3, 4], 1), 4)
  const hundred = Array.from({ length: 100 }, (_, i) => i + 1)
  assert.equal(percentile(hundred, 0.5), 50)
  assert.equal(percentile(hundred, 0.95), 95)
  assert.equal(percentile([], 0.5), null, '无样本返回 null，不能编一个 0')
  assert.throws(() => percentile([1], 0), /\(0,1\]/)
  assert.throws(() => percentile([1], 1.5), /\(0,1\]/)
  assert.throws(() => percentile('nope', 0.5), /数组/)
})

test('mulberry32：同种子逐位一致、不同种子不同、取值落在 [0,1)', () => {
  const a = mulberry32(1)
  const b = mulberry32(1)
  const c = mulberry32(2)
  const seqA = Array.from({ length: 20 }, () => a())
  const seqB = Array.from({ length: 20 }, () => b())
  assert.deepEqual(seqA, seqB, '同种子必须逐位一致')
  assert.notDeepEqual(seqA, Array.from({ length: 20 }, () => c()), '不同种子必须给出不同序列')
  for (const x of seqA) assert.ok(x >= 0 && x < 1, 'RNG 必须落在 [0,1)')
  assert.deepEqual(Array.from({ length: 3 }, () => mulberry32(0)()), Array.from({ length: 3 }, () => mulberry32(0)()), '种子 0 也必须确定')
})

test('summarize：2 个 turn（工具轮 + 纯文本轮）的分位与口径全部符合手算', () => {
  assert.deepEqual(summarize(FIXTURE, { seed: 1 }), SEED1)
})

test('summarize：同 seed 完全一致；不同 seed 允许不同（这里确实不同，证明种子承重）', () => {
  const a = summarize(FIXTURE, { seed: 1 })
  const b = summarize(FIXTURE, { seed: 1 })
  assert.deepEqual(a, b, '同 seed 两次调用必须逐位一致（§0.5 判据：无种子泄漏）')
  const other = summarize(FIXTURE, { seed: 2 })
  assert.notEqual(other.queueWaitP50, a.queueWaitP50, '到达点由种子决定：换种子等待分位应改变')
  // 与种子无关的指标必须一模一样，否则说明统计掺了噪声。
  assert.deepEqual(
    { turns: other.turns, turnP50: other.turnP50, toolP50: other.toolP50, stepsP50: other.stepsP50 },
    { turns: a.turns, turnP50: a.turnP50, toolP50: a.toolP50, stepsP50: a.stepsP50 },
  )
})

test('summarize：未配对的 tool/call 不计入时长与次数（不拿 turn 结束臆造端点）', () => {
  const events = [
    { type: 'turn/start', time: 0, turn: 1 },
    { type: 'tool/call', time: 100, turn: 1, callId: 'lost' },
    { type: 'turn/end', time: 900, turn: 1, reason: 'aborted' },
  ]
  const s = summarize(events, { seed: 1 })
  assert.equal(s.toolCalls, 0)
  assert.equal(s.toolP50, null)
  assert.equal(s.toolTurnShare, 0)
  assert.equal(s.turnsWithTool, 0, '没有配对成功的工具调用 → 含工具的 turn 数为 0')
  assert.equal(s.turnsWithToolShare, 0, '没有含工具的 turn → 占比 0')
  assert.deepEqual(s.reasons, { aborted: 1 })
})

test('summarize：两个「占比」口径不同，不能互相顶替（M-1 金常量）', () => {
  const s = summarize(FIXTURE, { seed: 1 })
  assert.equal(s.turns, 2, '夹具是 2 个 turn')
  assert.equal(s.turnsWithTool, 1, '只有 turn1 有配对成功的工具调用')
  assert.equal(s.turnsWithToolShare, 0.5, '含工具的 turn 数 / 总 turn 数 = 1/2 = 0.5')
  assert.equal(s.toolTurnShare, 0.4, '工具 400ms / 含工具的 turn 1000ms = 0.4')
  assert.equal(s.toolTurnSharePct, 40, 'toolTurnShare 的百分数写法')
  assert.notEqual(s.turnsWithToolShare, s.toolTurnShare, '本夹具上两个占比必须不同，否则这格区分不出来')
})

test('seedDistribution：seed 1..20 各算一次，并有值断言（不只看 seedFrom/seedTo）', () => {
  const dist = seedDistribution(FIXTURE, {})
  assert.equal(dist.seedFrom, 1)
  assert.equal(dist.seedTo, 20)
  assert.equal(dist.seedTo - dist.seedFrom + 1, 20, '必须覆盖 seed 1..20 共 20 个样本')

  const keys = ['queueWaitP50', 'queueWaitP95', 'steerWaitP50', 'steerWaitP95']
  for (const k of keys) {
    const d = dist[k]
    assert.ok(d && typeof d === 'object', k + ' 必须有分布对象，不能是 null')
    for (const f of ['min', 'median', 'max']) {
      assert.ok(Number.isFinite(d[f]), k + '.' + f + ' 必须是有限数字，实际 ' + d[f])
    }
    assert.ok(d.min <= d.median && d.median <= d.max, k + ' 必须 min <= median <= max，实际 ' + JSON.stringify(d))
  }
  assert.ok(
    dist.queueWaitP95.max > dist.queueWaitP95.min,
    '20 个 seed 的 queueWaitP95 必须有差异：20 次抽样塌成同一个 seed 时这里必红',
  )

  // 分布值必须真的来自 20 次不同抽样：与手工按 seed 1..20 逐次 summarize 再聚合的结果逐位一致。
  // （变异「循环里固定 { seed: 1 }」→ 20 个样本全相等 → min=median=max，下面三条必红。）
  const medianOf = (asc) => (asc.length % 2
    ? asc[asc.length >> 1]
    : Math.round((asc[asc.length / 2 - 1] + asc[asc.length / 2]) / 2))
  for (const k of keys) {
    const vals = []
    for (let s = 1; s <= 20; s++) {
      const v = summarize(FIXTURE, { seed: s })[k]
      if (v != null) vals.push(v)
    }
    vals.sort((a, b) => a - b)
    assert.equal(vals.length, 20, k + '：20 个 seed 都应该有值')
    assert.equal(dist[k].min, vals[0], k + '.min 必须是 20 个 seed 里的最小值')
    assert.equal(dist[k].max, vals[vals.length - 1], k + '.max 必须是 20 个 seed 里的最大值')
    assert.equal(dist[k].median, medianOf(vals), k + '.median 必须是 20 个样本的中位数（偶数取中间两个平均）')
  }
})

test('decodeSessionFile：两帧拼接必须逐帧解压（frames>=2 且事件一条不少）', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-replay-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'session.v4.jsonl.zstd')
  const first = [
    { type: 'turn/start', time: 1, data: { turn: 1 } },
    { type: 'step/start', time: 5, data: { turn: 1, step: 1 } },
  ]
  const second = [
    { type: 'tool/call', time: 9, data: { turn: 1, step: 1, callId: 'c1', name: 'read' } },
    { type: 'tool/result', time: 20, data: { turn: 1, step: 1, message: { toolCallId: 'c1' } } },
    { type: 'turn/end', time: 30, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const buf = Buffer.concat([frameOf(first), frameOf(second)])
  fs.writeFileSync(file, buf)
  assert.equal(frameStarts(buf).length, 2, '构造出来的文件必须是两帧')

  const got = decodeSessionFile(file)
  assert.equal(got.sessionId, path.basename(dir), 'sessionId 必须由文件所在目录名带回（header 缺失时）')
  assert.ok(got.frames >= 2, 'frames 必须 >= 2，实际 ' + got.frames)
  assert.equal(got.events.length, 5, '两帧共 5 条事件，一条都不能丢')
  assert.equal(got.badLines, 0)
  assert.equal(got.events[4].type, 'turn/end', '第二帧的最后一条也要读出来')

  // 负控 1（与 Node 版本无关）：只解第一帧必然漏 —— 这就是切帧承重的原因。
  const firstOnly = zlib.zstdDecompressSync(buf.subarray(0, frameStarts(buf)[1])).toString('utf8')
  assert.ok(countLines(firstOnly) < got.events.length, '只解第一帧必然少于全部事件')

  // 负控 2（§0.2 的坑）：整包一次 zstdDecompressSync 在 Node 22.x 上只拿到第一帧。
  const whole = zlib.zstdDecompressSync(buf).toString('utf8')
  const wholeCount = countLines(whole)
  t.diagnostic(
    'node ' + process.version + '：整包解压 ' + wholeCount + ' 条 / 切帧 ' + got.events.length + ' 条',
  )
  assert.ok(
    wholeCount < got.events.length,
    '不切帧会漏数据：整包 zstdDecompressSync 只解第一帧（§0.2）；若此断言变红，说明这台 Node 已支持多帧整包解压，需复核 §0.2 口径',
  )
})

test('decodeSessionFile：坏行跳过并计数，末帧截断不抛错且保留完整帧', (t) => {
  requireZstd()
  const dir = tmpDir('lysmor-replay-bad-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'session.v4.jsonl.zstd')

  const good = frameOf([{ type: 'turn/start', time: 1, data: { turn: 1 } }])
  const withBadLine = zlib.zstdCompressSync(Buffer.from('{不是 JSON}\n' + JSON.stringify({ type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'completed' } } }) + '\n'))
  fs.writeFileSync(file, Buffer.concat([good, withBadLine]))
  const bad = decodeSessionFile(file)
  assert.equal(bad.badLines, 1, '坏行必须计数，不能静默吞掉')
  assert.equal(bad.events.length, 2, '坏行之外的事件必须保留')

  // 末帧写到一半被杀：不能因为最后半帧读不出来就把前面所有帧丢掉。
  const next = frameOf([{ type: 'turn/end', time: 3, data: { turn: 1, reason: { kind: 'error' } } }, { type: 'turn/start', time: 4, data: { turn: 2 } }])
  const half = next.subarray(0, Math.max(1, Math.floor(next.length / 2)))
  fs.writeFileSync(file, Buffer.concat([good, half]))
  const truncated = decodeSessionFile(file)
  assert.equal(truncated.events.length, 1, '完整帧必须保留')
  assert.ok(truncated.frames >= 1)
})

test('normalize：toolCallId 与 callId 两种形状都能配上，reason 取 data.reason.kind', () => {
  const raw = [
    { type: 'turn/start', seq: 1, time: 100, data: { turn: 1 } },
    { type: 'tool/call', seq: 2, time: 200, data: { turn: 1, step: 1, callId: 'call_a', name: 'read' } },
    { type: 'tool/result', seq: 3, time: 260, data: { turn: 1, step: 1, message: { toolCallId: 'call_a' } } },
    { type: 'tool/call', seq: 4, time: 300, data: { turn: 1, step: 1, callId: 'call_b', name: 'list' } },
    { type: 'tool/result', seq: 5, time: 400, data: { turn: 1, step: 1, message: { source: { callId: 'call_b' } } } },
    { type: 'turn/end', seq: 6, time: 500, data: { turn: 1, reason: { kind: 'aborted' } } },
    { type: 'assistant/message', seq: 7, time: 550, data: { turn: 1 } },
  ]
  const events = normalize(raw)
  assert.deepEqual(events.map((e) => e.type), ['turn/start', 'tool/call', 'tool/result', 'tool/call', 'tool/result', 'turn/end'], '非回放事件必须丢掉')
  assert.equal(events[1].callId, 'call_a', 'data.callId 必须读出')
  assert.equal(events[2].callId, 'call_a', 'data.message.toolCallId 必须读出（§0.2 的重点）')
  assert.equal(events[4].callId, 'call_b', 'data.message.source.callId 也要兼容')
  assert.equal(events[1].seq, 2, 'seq 必须保留：同一毫秒的事件只能靠它定序（L-1）')
  assert.equal(events[1].name, 'read')
  assert.equal(events[5].reason, 'aborted')
  const s = summarize(events, { seed: 1 })
  assert.equal(s.toolCalls, 2, '两种 callId 形状都必须能配上 result')
  assert.equal(s.toolP50, 60)
})

test('normalize：缺 time / 缺 data / 非对象一律丢弃，不抛错', () => {
  const events = normalize([
    null,
    { type: 'turn/start' },
    { type: 'turn/start', time: 'x' },
    { type: 'turn/start', time: 5 },
    { type: 'turn/end', time: 6, data: { reason: { kind: 'weird-kind' } } },
  ])
  assert.deepEqual(events.map((e) => e.type), ['turn/start', 'turn/end'])
  assert.equal(events[1].reason, 'weird-kind')
  assert.deepEqual(normalize('nope'), [])
})

test('collectSessionFiles：空目录 []，缺目录 []，只认 session.v4.jsonl.zstd', (t) => {
  const dir = tmpDir('lysmor-replay-collect-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  assert.deepEqual(collectSessionFiles(dir), [], '空目录必须返回 []')
  assert.deepEqual(collectSessionFiles(path.join(dir, 'nope')), [], '目录不存在返回 []，不抛错')
  assert.deepEqual(collectSessionFiles(''), [])
  fs.mkdirSync(path.join(dir, 'a'))
  fs.writeFileSync(path.join(dir, 'a', 'session.v4.jsonl.zstd'), 'x')
  fs.mkdirSync(path.join(dir, 'b'))
  fs.writeFileSync(path.join(dir, 'b', 'other.jsonl'), 'x')
  const got = collectSessionFiles(dir)
  assert.equal(got.length, 1, '没有目标文件的子目录要跳过')
  assert.ok(got[0].endsWith(path.join('a', 'session.v4.jsonl.zstd')))
})

test('summarize：跨会话交错 turn 必须分开配对（A.start(100) B.start(150) A.end(400) B.end(500)）', () => {
  // 缺陷回归：把两个会话并成一个扁平数组、用「一个当前 turn」游标配对时，B 的 turn/start 会顶掉 A 的，
  // 结果 turns=1（少一个），A 的时长被算成 300 或 400 都说不准 —— 这条在修前必红。
  const events = [
    { type: 'turn/start', time: 100, turn: 1, session: 'A' },
    { type: 'turn/start', time: 150, turn: 1, session: 'B' },
    { type: 'turn/end', time: 400, turn: 1, reason: 'completed', session: 'A' },
    { type: 'turn/end', time: 500, turn: 1, reason: 'completed', session: 'B' },
  ]
  const s = summarize(events, { seed: 1 })
  assert.equal(s.turns, 2, '两个会话各一个 turn，必须都算到')
  assert.equal(s.turnP50, 300, 'A = 400-100 = 300（升序第一个）')
  assert.equal(s.turnP95, 350, 'B = 500-150 = 350（升序第二个）')
  assert.deepEqual(s.reasons, { completed: 2 })
})

test('summarize：session 分组与传入顺序无关（同 seed 逐位一致）', () => {
  const events = [
    { type: 'turn/start', time: 100, turn: 1, session: 'B' },
    { type: 'turn/end', time: 400, turn: 1, reason: 'completed', session: 'B' },
    { type: 'turn/start', time: 50, turn: 1, session: 'A' },
    { type: 'turn/end', time: 90, turn: 1, reason: 'error', session: 'A' },
  ]
  const forward = summarize(events, { seed: 7 })
  const reversed = summarize(events.slice().reverse(), { seed: 7 })
  assert.deepEqual(forward, reversed, '分组按键排序 + 组内按 time 排序：输入顺序不得影响结果')
})

test('summarize：并发会话的 turn 交错时必须按会话分桶（回放 120 会话踩过的坑）', () => {
  // 两个会话墙钟交错：A 的 turn/start 还没等到 turn/end，B 的 turn/start 就来了。
  // 用「一个全局开着的 turn」会配对失败（turn 从 2 掉到 0），必须按 session 分桶。
  const events = [
    { type: 'turn/start', time: 0, turn: 1, session: 'A' },
    { type: 'turn/start', time: 10, turn: 1, session: 'B' },
    { type: 'step/start', time: 20, turn: 1, step: 1, session: 'A' },
    { type: 'tool/call', time: 30, turn: 1, step: 1, callId: 'a1', session: 'A' },
    { type: 'tool/result', time: 40, turn: 1, step: 1, callId: 'a1', session: 'A' },
    { type: 'turn/end', time: 100, turn: 1, reason: 'completed', session: 'A' },
    { type: 'turn/end', time: 1000, turn: 1, reason: 'error', session: 'B' },
  ]
  const s = summarize(events, { seed: 1, arrivalsPerTurn: 2 })
  assert.equal(s.turns, 2, '两个会话各一个 turn，一个都不能丢')
  assert.equal(s.turnP50, 100, 'turn 时长 [100, 990] 的第 1 个 = 100')
  assert.equal(s.toolCalls, 1)
  assert.equal(s.toolP50, 10)
  assert.equal(s.stepsP50, 0, 'A 有 1 个 step、B 有 0 个 → 排序后第 1 个是 0')
  assert.equal(s.stepsP95, 1)
  assert.deepEqual(s.reasons, { completed: 1, error: 1 })
})

test('summarize：跨会话同 callId 不能互相覆盖（calls 必须按会话分桶）', () => {
  // 缺陷回归（medium-2）：calls 留在 summarize 共享作用域时，A 会话一条悬空的同 callId 调用
  // 会让 B 会话的 tool/call 被当成重复忽略，B 的 result 反而去配 A 的 call —— 时长算成
  // 300-100=200 而不是 100，且 A 的悬空调用没有被丢弃。修前 toolP95 会是 200（本断言必红）。
  const events = [
    { type: 'turn/start', time: 0, turn: 1, session: 'A' },
    { type: 'tool/call', time: 100, turn: 1, callId: 'dup', session: 'A' }, // A 的悬空调用：没有 result
    { type: 'turn/start', time: 150, turn: 1, session: 'B' },
    { type: 'tool/call', time: 200, turn: 1, callId: 'dup', session: 'B' },
    { type: 'tool/result', time: 300, turn: 1, callId: 'dup', session: 'B' },
    { type: 'turn/end', time: 400, turn: 1, reason: 'completed', session: 'B' },
    { type: 'turn/start', time: 500, turn: 1, session: 'C' },
    { type: 'tool/call', time: 600, turn: 1, callId: 'dup', session: 'C' },
    { type: 'tool/result', time: 700, turn: 1, callId: 'dup', session: 'C' },
    { type: 'turn/end', time: 800, turn: 1, reason: 'completed', session: 'C' },
  ]
  const s = summarize(events, { seed: 1 })
  assert.equal(s.toolCalls, 2, 'B、C 各一次配对成功的调用；A 的悬空调用不得计入也不得顶掉它们')
  assert.equal(s.toolP50, 100, '两次时长都是 100：B=300-200、C=700-600')
  assert.equal(s.toolP95, 100, 'B 的 100 不能被 A 的 call 顶成 200（跨会话 callId 覆盖的典型症状）')
})

test('summarize：同一毫秒的事件按 seq 定序（tool/call 必须先于 tool/result）', () => {
  // L-1：会话日志追加时同一毫秒可能有多条。只按 time 排序会保留传入顺序，result 先到就丢了这一笔。
  const events = [
    { type: 'tool/result', time: 100, callId: 'c1', seq: 3, session: 'A' },
    { type: 'tool/call', time: 100, callId: 'c1', seq: 2, session: 'A' },
    { type: 'turn/start', time: 100, turn: 1, seq: 1, session: 'A' },
    { type: 'turn/end', time: 200, turn: 1, reason: 'completed', seq: 4, session: 'A' },
  ]
  const s = summarize(events, { seed: 1 })
  assert.equal(s.toolCalls, 1, '同毫秒时 seq 决定先后：call(seq2) 先于 result(seq3)，不能丢这一笔')
  assert.equal(s.toolP50, 0, '两端同毫秒，时长 0 也要算进去')
  assert.equal(s.turns, 1)
})

test('summarize：reasons 计数不能被 __proto__ / constructor 等键污染原型（L-2）', () => {
  const events = [
    { type: 'turn/start', time: 0, turn: 1, session: 'A' },
    { type: 'turn/end', time: 10, turn: 1, reason: '__proto__', session: 'A' },
    { type: 'turn/start', time: 20, turn: 1, session: 'B' },
    { type: 'turn/end', time: 30, turn: 1, reason: 'constructor', session: 'B' },
    { type: 'turn/start', time: 40, turn: 1, session: 'C' },
    { type: 'turn/end', time: 50, turn: 1, reason: 'hasOwnProperty', session: 'C' },
  ]
  const s = summarize(events, { seed: 1 })
  assert.equal(Object.getPrototypeOf(s.reasons), Object.prototype, 'reasons 必须是普通对象，原型不得被改写')
  assert.equal({}.polluted, undefined, 'Object.prototype 不能被写入任何东西')
  assert.ok(Object.prototype.hasOwnProperty.call(s.reasons, '__proto__'), '__proto__ 只能作为自有键被计数')
  assert.equal(s.reasons['__proto__'], 1)
  assert.equal(s.reasons.constructor, 1)
  assert.equal(s.reasons.hasOwnProperty, 1)
  assert.equal(Object.keys(s.reasons).length, 3)
})

test('集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）', (t) => {
  const dir = process.env.LYSMOR_SESSION_DIR
  if (!dir) { t.skip('未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）'); return }
  const files = collectSessionFiles(dir)
  if (!files.length) { t.skip('LYSMOR_SESSION_DIR 下没有 session.v4.jsonl.zstd'); return }
  const events = []
  let frames = 0
  for (const file of files.slice(0, 5)) {
    const parsed = decodeSessionFile(file)
    frames += parsed.frames
    for (const ev of normalize(parsed.events, { sessionId: parsed.sessionId })) events.push(ev)
  }
  const summary = summarize(events, { seed: 1 })
  t.diagnostic('真实会话 ' + Math.min(5, files.length) + ' 个 / 事件 ' + events.length + ' / 帧 ' + frames + '：' + JSON.stringify(summary))
  assert.ok(frames >= Math.min(5, files.length), '每个会话至少一帧')
  assert.ok(summary.turns >= 1, '真实会话里至少该有一个 turn')
})
