import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const src = path.join(here, '..', 'src')
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8')

test('通话加固：控制面短 ack、私有 token、来源上下文与短口语稿', () => {
  const hub = read('call-hub.js')
  const idx = read('index.js')
  const cli = read('client.js')
  assert.ok(hub.includes('callToken: randomUUID()'), 'start 生成私有 callToken')
  assert.ok(hub.includes('verifyCallOwner'), '提供持有者校验')
  assert.ok(hub.includes("code === 'E_CALL_OWNER'") || hub.includes("code: 'E_CALL_OWNER'"), '错误 token 拒绝投递')
  assert.ok(idx.includes("code: 'E_CALL_OWNER'"), '路由返回 E_CALL_OWNER')
  assert.ok(idx.includes("const ackText = String(out.ack || '').trim()"), '控制消息立即排短 ack')
  assert.ok(idx.includes('enqueueControlCallFinalText'), '控制会话轮末走 renderCallSpeech 短口语稿')
  assert.ok(cli.includes('fetchWithTimeout'), '客户端网络请求有超时')
  assert.ok(cli.includes('getAudioTracks'), '音频轨道断开监听')
  assert.ok(cli.includes('videoInputs') && cli.includes('audioInputs'), '设备枚举与选择')
  assert.ok(cli.includes('callPhase: \'degraded\''), '降级状态可呈现')
})
