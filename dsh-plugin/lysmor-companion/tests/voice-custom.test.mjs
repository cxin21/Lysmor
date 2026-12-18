/** 自定义音色流式与降级：design 流式请求带自定义音色 + 情绪，上游明确不支持时回退预设并如实标注。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveVoice, streamSynthesize, synthesize, cloneAudioRef, TTS_MODELS, HER_VOICE_PROMPT, HER_STYLE_PROMPT, STREAM_FORMAT } from '../src/voice.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function sseResponse(pcmBase64) {
  const lines = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: pcmBase64 } } }] }) + '\n\ndata: [DONE]\n\n'
  const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(lines)); c.close() } })
  return { ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) }, body: stream }
}

test('streamSynthesize：design 默认发送 voicedesign + 自定义音色 + 情绪演绎，按块回调', async () => {
  const old = globalThis.fetch; const calls = []
  globalThis.fetch = async (url, init) => { const body = JSON.parse(String(init.body)); calls.push(body); return sseResponse('AAAA') }
  try {
    const cfg = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'design' } } }
    const chunks = []
    const r = await streamSynthesize(cfg, { text: '你回来啦', emotion: 'shy', onChunk: (c) => chunks.push(c) })
    assert.equal(r.ok, true, r.error)
    assert.equal(r.mode, 'design'); assert.equal(r.model, TTS_MODELS.design)
    assert.equal(chunks.length, 1); assert.equal(chunks[0], 'AAAA')
    assert.equal(calls[0].model, TTS_MODELS.design)
    assert.equal(calls[0].stream, true); assert.equal(calls[0].audio.format, STREAM_FORMAT); assert.equal(calls[0].audio.voice, undefined)
    assert.ok(calls[0].messages[0].content.includes(HER_VOICE_PROMPT), '必须带自定义音色描述')
    assert.match(calls[0].messages[0].content, /羞怯|害羞/, '情绪必须进入流式导演指令')
    assert.equal(calls[0].messages[1].content, '你回来啦')
  } finally { globalThis.fetch = old }
})

test('streamSynthesize：design 风格标签进入 assistant；显式括号不重复；preset 风格进入导演指令', async () => {
  const old = globalThis.fetch; const calls = []
  globalThis.fetch = async (url, init) => { calls.push(JSON.parse(String(init.body))); return sseResponse('AAAA') }
  try {
    const design = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'design', styleTag: '温柔' } } }
    const r1 = await streamSynthesize(design, { text: '你好呀' })
    assert.equal(r1.ok, true, r1.error)
    assert.equal(calls[0].messages[1].content, '(温柔)你好呀', 'design 必须应用 styleTag')
    const r2 = await streamSynthesize(design, { text: '你好呀', style: '(慵懒)' })
    assert.equal(r2.ok, true, r2.error)
    assert.equal(calls[1].messages[1].content, '(慵懒)你好呀', '已有括号不得重复包裹')
    const preset = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset', streamStyle: '轻快一点' } } }
    const r3 = await streamSynthesize(preset, { text: '你好呀' })
    assert.equal(r3.ok, true, r3.error)
    assert.match(calls[2].messages[0].content, /轻快一点/)
    assert.equal(calls[2].messages[1].content, '你好呀', 'preset 风格应留在导演指令而不是正文前缀')
  } finally { globalThis.fetch = old }
})

test('streamSynthesize：无效 mode 明确拒绝；无尾换行的 SSE 尾行不丢失', async () => {
  const old = globalThis.fetch
  try {
    const cfg = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'design' } } }
    const bad = await streamSynthesize(cfg, { text: '你好', mode: 'custom' })
    assert.equal(bad.ok, false); assert.match(bad.error, /未知音色模式/)
    const bad2 = await synthesize(cfg, { text: '你好', mode: 'custom' })
    assert.equal(bad2.ok, false); assert.match(bad2.error, /未知音色模式/)
    globalThis.fetch = async () => {
      const payload = 'data: ' + JSON.stringify({ choices: [{ delta: { audio: { data: 'TAIL' } } }] })
      const stream = new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(payload)); c.close() } })
      return { ok: true, status: 200, headers: { get: (k) => (String(k).toLowerCase() === 'content-type' ? 'text/event-stream' : null) }, body: stream }
    }
    const chunks = []
    const ok = await streamSynthesize(cfg, { text: '尾行测试', onChunk: (c) => chunks.push(c) })
    assert.equal(ok.ok, true, ok.error)
    assert.deepEqual(chunks, ['TAIL'], '没有尾换行的最后一条 data 行也必须被处理')
  } finally { globalThis.fetch = old }
})

test('streamSynthesize：voicedesign 被上游明确拒绝流式/格式时回退 preset 重试一次，并如实返回 fallbackFrom', async () => {
  const old = globalThis.fetch; const calls = []
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init.body)); calls.push(body)
    if (calls.length === 1) return { ok: false, status: 400, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ error: { message: 'stream is not supported for this model' } }) }
    return sseResponse('BBBB')
  }
  try {
    const cfg = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'design', streamVoice: '冰糖', streamStyle: '温柔一点' } } }
    const chunks = []
    const r = await streamSynthesize(cfg, { text: '试一下', emotion: 'happy', onChunk: (c) => chunks.push(c) })
    assert.equal(r.ok, true, r.error)
    assert.equal(calls.length, 2, '只重试一次')
    assert.equal(calls[0].model, TTS_MODELS.design)
    assert.equal(calls[1].model, TTS_MODELS.preset)
    assert.equal(calls[1].audio.voice, '冰糖')
    assert.match(calls[1].messages[0].content, /温柔一点/)
    assert.match(calls[1].messages[0].content, /开心|明亮|笑意/)
    assert.equal(r.mode, 'preset'); assert.equal(r.fallbackFrom, 'design'); assert.match(r.fallbackReason, /HTTP 400/)
    assert.equal(chunks.length, 1); assert.equal(chunks[0], 'BBBB')
  } finally { globalThis.fetch = old }
})

test('streamSynthesize：非流式兼容 JSON 整包也能返回；非不支持类的错误不静默降级', async () => {
  const old = globalThis.fetch; let n = 0
  globalThis.fetch = async () => { n += 1; if (n === 1) return { ok: false, status: 401, headers: { get: () => 'application/json' }, text: async () => JSON.stringify({ error: { message: 'invalid key' } }) }
    return { ok: false, status: 500, headers: { get: () => 'application/json' }, text: async () => 'server error' } }
  try {
    const cfg = { voice: { enabled: true, apiKey: 'k' } }
    const r = await streamSynthesize(cfg, { text: '你好' })
    assert.equal(r.ok, false); assert.match(r.error, /HTTP 401/); assert.equal(n, 1, '401 不得伪装降级成 preset')
  } finally { globalThis.fetch = old }
})

test('synthesize 缓存按完整请求体隔离：不同预置音色/不同 clone 参考音频不能复用同一缓存', async () => {
  const old = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (url, init) => {
    calls += 1
    const body = JSON.parse(String(init.body))
    const payload = { choices: [{ message: { audio: { data: Buffer.from('audio-' + calls + '-' + String(body.audio && body.audio.voice || body.model)).toString('base64') } } }] }
    const raw = JSON.stringify(payload)
    return { ok: true, status: 200, headers: { get: () => 'application/json' }, text: async () => raw, json: async () => payload }
  }
  try {
    const cfg = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset' } } }
    const text = '缓存隔离测试_' + Date.now()
    const a = await synthesize(cfg, { text, mode: 'preset', voice: '冰糖' })
    const b = await synthesize(cfg, { text, mode: 'preset', voice: '柚子' })
    assert.equal(a.ok, true, a.error); assert.equal(b.ok, true, b.error)
    assert.notEqual(a.audio, b.audio, '不同预置音色必须得到各自请求的音频')
    assert.equal(calls, 2, '音色不同不应命中同一缓存')
    const a2 = await synthesize(cfg, { text, mode: 'preset', voice: '冰糖' })
    assert.equal(a2.cached, true, '完全相同的请求应命中缓存')
    assert.equal(calls, 2)
    const c1 = await synthesize(cfg, { text, mode: 'clone', cloneRef: 'data:audio/wav;base64,QUFB' })
    const c2 = await synthesize(cfg, { text, mode: 'clone', cloneRef: 'data:audio/wav;base64,QkJC' })
    assert.equal(c1.ok, true, c1.error); assert.equal(c2.ok, true, c2.error)
    assert.notEqual(c1.audio, c2.audio, '不同参考音频必须各自请求')
    assert.equal(calls, 4)
    const d1 = await synthesize(cfg, { text, mode: 'design', prompt: '温柔的女声' })
    const d2 = await synthesize(cfg, { text, mode: 'design', prompt: '活泼的女声' })
    assert.equal(d1.ok, true, d1.error); assert.equal(d2.ok, true, d2.error)
    assert.notEqual(d1.audio, d2.audio, '不同音色描述必须各自请求')
    assert.equal(calls, 6)
  } finally { globalThis.fetch = old }
})

test('cloneAudioRef 安全：只读插件状态目录内 wav/mp3/ogg/m4a（有上限）；目录外任意本地文件不读内容', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-clone-'))
  const allowed = path.join(root, 'state')
  fs.mkdirSync(allowed)
  const inside = path.join(allowed, 'ref.wav')
  fs.writeFileSync(inside, Buffer.from('RIFFtest-audio-bytes'))
  const outside = path.join(root, 'secret.wav')
  fs.writeFileSync(outside, 'TOP_SECRET_SHOULD_NOT_BE_READ')
  const prev = process.env.LYSMOR_COMPANION_DIR
  process.env.LYSMOR_COMPANION_DIR = allowed
  try {
    const ok = cloneAudioRef(inside)
    assert.match(ok, /^data:audio\/wav;base64,/, '状态目录内音频可安全编码')
    assert.ok(ok.includes(Buffer.from('RIFFtest-audio-bytes').toString('base64')))
    const bad = cloneAudioRef(outside)
    assert.equal(bad, '', '目录外路径不得读取，也不得原样上送')
    assert.equal(bad.includes(Buffer.from('TOP_SECRET_SHOULD_NOT_BE_READ').toString('base64')), false, '不得泄露本地文件内容')
    const wrongExt = path.join(allowed, 'notes.txt')
    fs.writeFileSync(wrongExt, 'not audio')
    assert.equal(cloneAudioRef(wrongExt), '', '非音频扩展名不读也不上送')
    const oggInside = path.join(allowed, 'ref.ogg')
    fs.writeFileSync(oggInside, 'OGG')
    assert.equal(cloneAudioRef(oggInside), '', 'clone 只接受官方支持的 mp3/wav')
    assert.equal(cloneAudioRef('data:audio/ogg;base64,QUFB'), '', 'ogg data URL 不接受')
    assert.equal(cloneAudioRef('https://example.com/ref.mp3'), '', '远程 URL 不接受')
    assert.equal(cloneAudioRef('data:audio/wav;base64,QUFB'), 'data:audio/wav;base64,QUFB')
  } finally {
    if (prev === undefined) delete process.env.LYSMOR_COMPANION_DIR
    else process.env.LYSMOR_COMPANION_DIR = prev
    fs.rmSync(root, { recursive: true, force: true })
  }
})
