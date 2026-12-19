import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { loadClientBarge } from './helpers/client-inline.mjs'
const { createBargeMachine, BARGE_DEFAULTS } = loadClientBarge()

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))

function run(events) {
  const m = createBargeMachine()
  m.begin(0)
  assert.equal(m.warmingUp(2999), true)
  assert.equal(m.warmingUp(3000), false)
  return events.map(function (e) { return m.frame(e) })
}

test('barge：首个有声帧 duck；短促 backchannel 只 duck 后恢复', function () {
  const ev = run([
    { now: 3000, voiced: true, speaking: true },
    { now: 3150, voiced: true, speaking: true },
    { now: 3300, voiced: false, speaking: true },
  ])
  assert.deepEqual(ev[0], { type: 'duck' })
  assert.equal(ev[1], null)
  assert.deepEqual(ev[2], { type: 'resume', reason: 'backchannel' })
})

test('barge：连续有声 500ms 挂起，2s 内静音恢复，不清队列', function () {
  const ev = run([
    { now: 3000, voiced: true, speaking: true },
    { now: 3400, voiced: true, speaking: true },
    { now: 3500, voiced: true, speaking: true },
    { now: 3600, voiced: false, speaking: true },
  ])
  assert.deepEqual(ev[0], { type: 'duck' })
  assert.equal(ev[1], null)
  assert.deepEqual(ev[2], { type: 'suspend' })
  assert.deepEqual(ev[3], { type: 'resume', reason: 'short' })
})

test('barge：挂起后继续说满 2s 才 commit，commit 后不再产生动作', function () {
  const m = createBargeMachine()
  m.begin(0)
  assert.deepEqual(m.frame({ now: 3000, voiced: true, speaking: true }), { type: 'duck' })
  assert.deepEqual(m.frame({ now: 3500, voiced: true, speaking: true }), { type: 'suspend' })
  assert.equal(m.frame({ now: 5400, voiced: true, speaking: true }), null)
  assert.deepEqual(m.frame({ now: 5500, voiced: true, speaking: true }), { type: 'commit' })
  assert.equal(m.state(), 'committed')
  assert.equal(m.frame({ now: 9000, voiced: false, speaking: true }), null)
})

test('barge：播放结束或 warmup 期间不判打断', function () {
  const m = createBargeMachine()
  m.begin(0)
  assert.equal(m.frame({ now: 1000, voiced: true, speaking: true }), null, '3s 热身窗口内忽略')
  assert.equal(m.frame({ now: 3000, voiced: true, speaking: false }), null)
  assert.equal(m.state(), 'idle')
})

test('barge：client.js 的门限常量与主机状态机一致（防双实现漂移）', function () {
  const src = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')
  for (const k of Object.keys(BARGE_DEFAULTS)) {
    const re = new RegExp(k + '\\s*:\\s*' + BARGE_DEFAULTS[k] + '\\b')
    assert.ok(re.test(src), 'client.js 缺省 ' + k + ' 与 barge.js 不一致')
  }
  for (const api of ['duck:', 'suspend:', 'resume:', 'playedMs:', 'isDucked:']) {
    assert.ok(src.indexOf(api) >= 0, 'client.js SPEECH 未暴露 ' + api)
  }
  assert.ok(src.indexOf('/interrupt') >= 0, 'client.js 必须上报打断（played_ms）')
})
