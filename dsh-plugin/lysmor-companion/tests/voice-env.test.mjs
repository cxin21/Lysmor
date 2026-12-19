/** E4：resolveVoice 默认 env=process.env；仅 env Key 时 synthesize/streamSynthesize/transcribe/voiceStatus 不误报缺少 Key（无真实网络）。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveVoice, voiceStatus, synthesize, streamSynthesize, transcribe } from '../src/voice.js'

function saveEnv(keys) {
  const saved = {}
  for (const k of keys) saved[k] = process.env[k]
  return () => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  }
}

test('E4：resolveVoice 默认读 process.env（仅 env Key 时 keySource=env）；显式 env 注入仍可覆盖/隔离', () => {
  const restore = saveEnv(['MIMO_API_KEY', 'LYSMOR_VOICE_API_KEY'])
  try {
    delete process.env.LYSMOR_VOICE_API_KEY
    process.env.MIMO_API_KEY = 'env-only-key'
    const v = resolveVoice({ voice: { enabled: true } })
    assert.equal(v.apiKey, 'env-only-key')
    assert.equal(v.keySource, 'env')
    assert.equal(resolveVoice({ voice: { enabled: true } }, {}).keySource, 'none', '显式传 {} 不回落 process.env')
    assert.equal(resolveVoice({ voice: { enabled: true } }, { MIMO_API_KEY: 'explicit' }).keySource, 'env')
    process.env.LYSMOR_VOICE_API_KEY = 'voice-specific'
    assert.equal(resolveVoice({ voice: { enabled: true } }).apiKey, 'voice-specific', 'LYSMOR_VOICE_API_KEY 优先于 MIMO_API_KEY')
  } finally { restore() }
})

test('E4：voiceStatus 仅 env Key 时 ok=true、keySource=env、不再报缺少 Key', () => {
  const restore = saveEnv(['MIMO_API_KEY', 'LYSMOR_VOICE_API_KEY'])
  try {
    delete process.env.LYSMOR_VOICE_API_KEY
    process.env.MIMO_API_KEY = 'env-only-key'
    const st = voiceStatus({ voice: { enabled: true } })
    assert.equal(st.ok, true, JSON.stringify(st.blockers))
    assert.equal(st.keyConfigured, true)
    assert.equal(st.keySource, 'env')
    assert.equal(st.blockers.some((x) => x.includes('API Key')), false)
    const explicitOff = voiceStatus({ voice: { enabled: true } }, {})
    assert.equal(explicitOff.keyConfigured, false, '显式空 env 可用于隔离测试')
  } finally { restore() }
})

test('E4：仅 env Key 时 synthesize / streamSynthesize / transcribe 通过 Key 检查并带 env Key 发请求（假 fetch，无网络）', async () => {
  const restore = saveEnv(['MIMO_API_KEY', 'LYSMOR_VOICE_API_KEY'])
  const oldFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init && init.headers })
    const payload = { choices: [{ message: { audio: { data: 'QUJD' }, content: '识别结果' } }] }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    delete process.env.LYSMOR_VOICE_API_KEY
    process.env.MIMO_API_KEY = 'env-only-key'
    const cfg = { voice: { enabled: true, apiKey: '' } }
    const syn = await synthesize(cfg, { text: '你好' })
    assert.equal(syn.ok, true, JSON.stringify(syn))
    assert.equal(syn.audio, 'QUJD')
    const chunks = []
    const streamed = await streamSynthesize(cfg, { text: '你好', onChunk: (c) => chunks.push(c) })
    assert.equal(streamed.ok, true, JSON.stringify(streamed))
    assert.ok(chunks.length >= 1)
    const asr = await transcribe(cfg, { audio: Buffer.from('fake-audio'), mime: 'audio/wav' })
    assert.equal(asr.ok, true, JSON.stringify(asr))
    assert.equal(asr.text, '识别结果')
    assert.equal(calls.length >= 3, true, '三个调用都应在通过 Key 检查后发请求')
    for (const c of calls) {
      assert.equal(c.headers['api-key'], 'env-only-key', '请求必须使用 env Key')
    }
  } finally {
    globalThis.fetch = oldFetch
    restore()
  }
})
