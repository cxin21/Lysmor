/** 语音面（MiMo TTS/ASR）纯函数单测：请求体、响应解析、可读状态、文本清洗。不发网络请求。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTtsRequest, parseTtsResponse, buildAsrRequest, parseAsrResponse,
  stripForSpeech, resolveVoice, voiceStatus, HER_VOICE_PROMPT, HER_STYLE_PROMPT, ASR_MODEL, TTS_MODELS,
  buildStreamTtsRequest, parseStreamDelta, STREAM_FORMAT,
} from '../src/voice.js'
import { normalizeConfig, DEFAULTS, configMeta } from '../src/config.js'

test('TTS design：user 是音色描述，assistant 是带风格标签的正文，无 voice 字段', () => {
  const cfg = { voice: { enabled: true, apiKey: 'k', tts: { mode: 'design', format: 'mp3', styleTag: '温柔' } } }
  const v = resolveVoice(cfg)
  const body = buildTtsRequest(v, { text: '你回来啦' })
  assert.equal(body.model, TTS_MODELS.design)
  assert.equal(body.messages[0].role, 'user')
  assert.equal(body.messages[0].content, HER_VOICE_PROMPT)
  assert.equal(body.messages[1].role, 'assistant')
  assert.equal(body.messages[1].content, '(温柔)你回来啦')
  assert.deepEqual(body.audio, { format: 'mp3' })
})

test('TTS preset：走 mimo-v2.5-tts 并带预置音色；clone 用参考音频', () => {
  const v = resolveVoice({ voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset', presetVoice: '茉莉' } } })
  const b = buildTtsRequest(v, { text: '嗯' })
  assert.equal(b.model, TTS_MODELS.preset)
  assert.equal(b.audio.voice, '茉莉')
  const c = buildTtsRequest(v, { text: '嗯', mode: 'clone', cloneRef: 'data:audio/wav;base64,QUFB' })
  assert.equal(c.model, TTS_MODELS.clone)
  assert.equal(c.audio.voice, 'data:audio/wav;base64,QUFB')
})

test('TTS：空文本直接拒绝，不构造请求', () => {
  const v = resolveVoice({})
  assert.throws(() => buildTtsRequest(v, { text: '   ' }), /待合成文本为空/)
})

test('ASR：input_audio data URL + asr_options', () => {
  const v = resolveVoice({ voice: { asr: { language: 'auto' } } })
  const b = buildAsrRequest(v, { base64: 'AAAA', mime: 'audio/wav' })
  assert.equal(b.model, ASR_MODEL)
  assert.deepEqual(b.messages[0].content[0], { type: 'input_audio', input_audio: { data: 'data:audio/wav;base64,AAAA' } })
  assert.equal(b.asr_options.language, 'auto')
  assert.throws(() => buildAsrRequest(v, { base64: '' }), /音频为空/)
})

test('响应解析：缺字段抛错而不是假装成功', () => {
  assert.equal(parseTtsResponse({ choices: [{ message: { audio: { data: 'QUJD' } } }] }).audio, 'QUJD')
  assert.throws(() => parseTtsResponse({ choices: [{}] }), /没有返回音频/)
  assert.equal(parseAsrResponse({ choices: [{ message: { content: ' 你好 ' } }] }).text, '你好')
  assert.equal(parseAsrResponse({ choices: [{ message: { content: [{ text: 'a' }, { text: 'b' }] } }] }).text, 'ab')
  assert.throws(() => parseAsrResponse({ choices: [{ message: { content: '' } }] }), /没有返回识别文本/)
})

test('可读状态：缺 Key / 未启用时给出具体阻塞原因', () => {
  const off = voiceStatus({ voice: { enabled: false } }, {})
  assert.equal(off.ok, false)
  assert.ok(off.blockers.some((x) => x.includes('enabled')))
  assert.ok(off.blockers.some((x) => x.includes('API Key')))
  const on = voiceStatus({ voice: { enabled: true, apiKey: 'k' } }, {})
  assert.equal(on.ok, true)
  assert.equal(on.keySource, 'config')
  const envOnly = voiceStatus({ voice: { enabled: true } }, { MIMO_API_KEY: 'env-k' })
  assert.equal(envOnly.keyConfigured, true)
  assert.equal(envOnly.keySource, 'env')
})

test('stripForSpeech：清掉代码块、链接、标题、列表符并限长', () => {
  const s = stripForSpeech('# 标题\n- 看 [这里](https://x.com) 和 `代码`\n```\nconst a = 1\n```\n**强调** 内容', 200)
  assert.ok(!s.includes('```'))
  assert.ok(!s.includes('https://x.com'))
  assert.ok(!s.includes('# 标题'))
  assert.ok(s.includes('标题') && s.includes('这里') && s.includes('强调') && s.includes('内容'))
  assert.equal(stripForSpeech('一二三四五六七八九十', 4).length, 4)
})

test('配置：voice 段有默认值与值域归一，configMeta 暴露语音条目', () => {
  // configMeta 会经 voiceStatus 读取宿主环境；隔离两个 Key，避免外部环境让“缺 Key”断言失真，并在 finally 原样恢复。
  const savedEnv = {}
  for (const key of ['MIMO_API_KEY', 'LYSMOR_VOICE_API_KEY']) savedEnv[key] = process.env[key]
  try {
    delete process.env.MIMO_API_KEY
    delete process.env.LYSMOR_VOICE_API_KEY
    assert.ok(DEFAULTS.voice && DEFAULTS.voice.tts && DEFAULTS.voice.asr)
    const dirty = JSON.parse(JSON.stringify(DEFAULTS))
    dirty.voice.enabled = 'yes'
    dirty.voice.timeoutMs = 10
    dirty.voice.tts.maxChars = 1
    const { config, fixes } = normalizeConfig(dirty)
    assert.equal(config.voice.enabled, true, '字符串 yes 归一为 true')
    assert.equal(config.voice.timeoutMs, 3000)
    assert.equal(config.voice.tts.maxChars, 20)
    assert.ok(fixes.some((f) => f.key === 'voice.timeoutMs'))
    const meta = configMeta(config)
    const sec = meta.sections.find((x) => x.id === 'voice')
    assert.ok(sec, 'configMeta 必须有 voice 段')
    assert.ok(sec.items.some((it) => it.key === 'voice.apiKey'))
    assert.ok(sec.voice && sec.voice.blockers.length >= 1, '缺 Key 时 voice 状态必须如实给阻塞')
  } finally {
    for (const key of Object.keys(savedEnv)) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
  }
})

test('流式 TTS：默认遵循自定义音色 design（voicedesign + pcm16 + stream:true），不再硬编码预置音色', () => {
  const v = resolveVoice({ voice: { enabled: true, apiKey: 'k' } })
  const b = buildStreamTtsRequest(v, { text: '你回来啦' })
  assert.equal(b.model, TTS_MODELS.design)
  assert.equal(b.stream, true)
  assert.equal(b.audio.format, STREAM_FORMAT)
  assert.equal(b.audio.voice, undefined, 'design 模型不能带 preset 的 voice 字段')
  assert.equal(b.messages[0].role, 'user')
  assert.ok(b.messages[0].content.includes(HER_VOICE_PROMPT), 'user 消息必须保留她的自定义音色描述')
  assert.equal(b.messages[1].role, 'assistant')
  assert.equal(b.messages[1].content, '你回来啦')
  assert.throws(() => buildStreamTtsRequest(v, { text: '  ' }), /待合成文本为空/)
})

test('流式 TTS：preset 用预置女声 + 语气指令，clone 带参考音频与情绪演绎', () => {
  const pv = resolveVoice({ voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset', streamVoice: '冰糖' } } })
  const p = buildStreamTtsRequest(pv, { text: '你回来啦' })
  assert.equal(p.model, TTS_MODELS.preset)
  assert.equal(p.audio.voice, '冰糖')
  assert.equal(p.messages[0].content, HER_STYLE_PROMPT)
  const cv = resolveVoice({ voice: { enabled: true, apiKey: 'k', tts: { mode: 'clone', cloneRef: 'data:audio/wav;base64,QUJD' } } })
  const c = buildStreamTtsRequest(cv, { text: '你回来啦', emotion: 'shy' })
  assert.equal(c.model, TTS_MODELS.clone)
  assert.equal(c.audio.voice, 'data:audio/wav;base64,QUJD')
  assert.match(c.messages[0].content, /羞怯|害羞/)
  assert.equal(c.messages[1].content, '你回来啦')
})

test('情绪导演指令：design 流式 user 消息带上情绪演绎，未知情绪不产生风格（不假装生效）', () => {
  const v = resolveVoice({ voice: { enabled: true, apiKey: 'k' } })
  const sad = buildStreamTtsRequest(v, { text: '我有点难过', emotion: '难过' })
  assert.match(sad.messages[0].content, /低落|难过/)
  assert.equal(sad.messages[1].content, '我有点难过', '情绪不得污染朗读正文')
  const one = buildTtsRequest(resolveVoice({ voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset' } } }), { text: '嗯', emotion: 'happy' })
  assert.match(one.messages[0].content, /明亮|笑意|开心/)
  const unknown = buildStreamTtsRequest(v, { text: '嗯', emotion: '不存在的情绪xyz' })
  assert.equal(unknown.messages[0].content, HER_VOICE_PROMPT, '未知情绪不拼入指令')
})

test('流式分块解析：delta.audio.data 取出，[DONE] 与错误帧按契约处理', () => {
  assert.equal(parseStreamDelta('[DONE]'), null)
  assert.equal(parseStreamDelta(JSON.stringify({ choices: [{ delta: { content: 'x' } }] })), null)
  assert.equal(parseStreamDelta(JSON.stringify({ choices: [{ delta: { audio: { data: 'QUJD' } } }] })), 'QUJD')
  assert.equal(parseStreamDelta('not-json'), null)
  assert.throws(() => parseStreamDelta(JSON.stringify({ error: { message: 'bad key' } })), /MiMo 流式错误/)
})

test('voiceStatus 暴露流式字段（模型/格式/音色/是否低延迟）', () => {
  const st = voiceStatus({ voice: { enabled: true, apiKey: 'k' } }, {})
  assert.equal(st.stream.model, TTS_MODELS.design)
  assert.equal(st.stream.mode, 'design')
  assert.equal(st.stream.format, STREAM_FORMAT)
  assert.equal(st.stream.lowLatency, false, 'design 仅兼容流式，不具备预置女声的低延迟')
  assert.equal(st.stream.streaming, 'compat')
  const preset = voiceStatus({ voice: { enabled: true, apiKey: 'k', tts: { mode: 'preset', streamVoice: '冰糖' } } }, {})
  assert.equal(preset.stream.model, TTS_MODELS.preset)
  assert.equal(preset.stream.voice, '冰糖')
  assert.equal(preset.stream.lowLatency, true)
  const off = voiceStatus({ voice: { enabled: true, apiKey: 'k', tts: { stream: false } } }, {})
  assert.equal(off.stream.lowLatency, false)
})


test('接口地址按 Key 类型选择：tp-/ttp- 走 Token Plan，sk- 走按量付费（2026-12-16 实测 401 的根因）', async () => {
  const mod = await import('../src/voice.js')
  const { effectiveBaseUrl, keyKindOf, TOKEN_PLAN_BASES, PAYG_BASE, authHint } = mod
  assert.equal(keyKindOf('tp-abc'), 'token-plan')
  assert.equal(keyKindOf('ttp-abc'), 'token-plan')
  assert.equal(keyKindOf('sk-abc'), 'payg')
  assert.equal(keyKindOf('whatever'), 'unknown')
  // tp- Key + 默认按量付费地址 → 自动切 Token Plan（否则必然 401 invalid_key）
  assert.deepEqual(effectiveBaseUrl({ apiKey: 'tp-abc', baseUrl: PAYG_BASE }), { baseUrl: TOKEN_PLAN_BASES.cn, source: 'key-kind' })
  assert.equal(effectiveBaseUrl({ apiKey: 'tp-abc', baseUrl: PAYG_BASE, tokenPlanCluster: 'sgp' }).baseUrl, TOKEN_PLAN_BASES.sgp)
  assert.equal(effectiveBaseUrl({ apiKey: 'tp-abc', baseUrl: PAYG_BASE, tokenPlanBaseUrl: 'https://x.example/v1' }).baseUrl, 'https://x.example/v1')
  // sk- Key + Token Plan 地址 → 切回按量付费
  assert.deepEqual(effectiveBaseUrl({ apiKey: 'sk-abc', baseUrl: TOKEN_PLAN_BASES.cn }), { baseUrl: PAYG_BASE, source: 'key-kind' })
  // 显式配了同类型地址 → 尊重配置
  assert.deepEqual(effectiveBaseUrl({ apiKey: 'tp-abc', baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1' }), { baseUrl: 'https://token-plan-sgp.xiaomimimo.com/v1', source: 'config' })
  // resolveVoice 输出生效地址与 Key 类型
  const v = resolveVoice({ voice: { enabled: true, apiKey: 'tp-real', baseUrl: PAYG_BASE } })
  assert.equal(v.baseUrl, TOKEN_PLAN_BASES.cn)
  assert.equal(v.keyKind, 'token-plan')
  assert.equal(v.baseUrlSource, 'key-kind')
  const st = voiceStatus({ voice: { enabled: true, apiKey: 'tp-real', baseUrl: PAYG_BASE } }, {})
  assert.equal(st.baseUrl, TOKEN_PLAN_BASES.cn)
  assert.equal(st.keyKind, 'token-plan')
  // 401 错误带可执行提示
  const hint = authHint(401, 'token-plan')
  assert.match(hint, /token-plan-cn/)
  assert.equal(authHint(500, 'token-plan'), '')
})

test('Token Plan 集群与地址在配置里有默认值与配置项', () => {
  const cfg = normalizeConfig(JSON.parse(JSON.stringify(DEFAULTS))).config
  assert.equal(cfg.voice.tokenPlanCluster, 'cn')
  assert.equal(cfg.voice.tokenPlanBaseUrl, '')
  const meta = configMeta(cfg)
  const voiceSec = (meta.sections || []).find((s) => s.id === 'voice')
  assert.ok(voiceSec && voiceSec.items.some((it) => it.key === 'voice.tokenPlanCluster'), '配置面板必须能改 Token Plan 集群')
})
