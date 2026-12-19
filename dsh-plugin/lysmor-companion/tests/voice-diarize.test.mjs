import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sanitizeAddresseeEvidence } from '../src/turn/addressee.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const plugin = path.resolve(here, '..')
const repo = path.resolve(plugin, '..', '..')
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n')
const client = read(path.join(plugin, 'src', 'client.js'))
const index = read(path.join(plugin, 'src', 'index.js'))
const addressee = read(path.join(plugin, 'src', 'turn', 'addressee.js'))
const service = read(path.join(repo, 'code', 'lab', 'voice', 'speaker_service.py'))
const diarize = read(path.join(repo, 'code', 'lab', 'voice', 'diarize_lib.py'))

test('addressee 证据白名单保留声纹拆分归属字段（说话人/片段/是否 diarized）', () => {
  const ev = sanitizeAddresseeEvidence({ ownerScore: 0.91, inCall: true, speakerKey: 'person:legacy:阿澈', speakerLabel: '阿澈', personId: 'owner', profileMatched: true, owner: true, diarized: true, segmentStartMs: 400, segmentEndMs: 2200 })
  assert.equal(ev.ownerScore, 0.91); assert.equal(ev.speakerKey, 'person:legacy:阿澈'); assert.equal(ev.speakerLabel, '阿澈')
  assert.equal(ev.personId, 'owner'); assert.equal(ev.profileMatched, true); assert.equal(ev.owner, true); assert.equal(ev.diarized, true)
  assert.equal(ev.segmentStartMs, 400); assert.equal(ev.segmentEndMs, 2200)
  assert.equal(addressee.includes('speakerLabel'), true)
})

test('客户端在 final 前调用声纹拆分、按片段分别 ASR，并把说话人证据交给 /voice/say', () => {
  assert.ok(client.includes('function probeDiarizeViaHttp('), '缺少声纹拆分 HTTP 探测')
  assert.ok(client.includes('function sendFinal() {') && client.includes('probeDiarizeViaHttp(diarizeUrl, samples, session, diarizeTimeoutMs)'))
  assert.ok(client.includes("if (!diar || !Array.isArray(diar.segments)) { fallbackSingle(); return }"), 'diarization 不可用时回退旧 ASR 链路')
  assert.ok(client.includes("if (!speech.length) { finishNoSpeech('只听到环境音/噪音，未发送'); return }"), '纯噪音不送 ASR/主会话')
  assert.ok(client.includes('delivered.push({ text: t, rid: accepted, t0: t0 + Math.round(seg.startMs), ev: evidenceFor(seg) })'), '按片段分别收集 ASR 文本与归属')
  // E10：控制通话客户端只提交证据引用（voiceToken + 片段上下文），不再自证 owner/ownerScore/profileMatched/diarized。
  assert.ok(client.includes('normalizeAddresseeEvidence({ voiceToken: seg.voiceToken, segmentStartMs: seg.startMs, segmentEndMs: seg.endMs }, base2)'))
  assert.ok(client.includes('ref.voiceToken = norm.voiceToken'))
  assert.equal(client.includes('ownerScore: (typeof seg.ownerScore'), false)
  assert.equal(client.includes('ev.diarized = true'), false)
  assert.ok(client.includes('ev.voiceToken = ma.voiceToken.slice(0, 120)'))
  assert.equal(client.includes('ev.ownerScore ='), false)
  assert.equal(client.includes('ev.owner ='), false)
  assert.equal(client.includes('ev.wakeWord ='), false)
  assert.ok(client.includes('activeSpeakerCfg.diarizeUrl = gateCfg.diarizeUrl'), 'startVad 把 diarize 配置注入引擎')
})

test('服务端代理 /voice/speaker/diarize；控制会话只接受主人声纹或明确称呼', () => {
  assert.ok(index.includes("path: '/__lysmor-companion/voice/speaker/diarize'"), '缺少 diarize 代理路由')
  assert.ok(index.includes("u.pathname = '/diarize'"), '代理必须打侧车 /diarize')
  assert.ok(index.includes('controlVoiceprintDecision(text, ctrlEvidence, ctrlCfg)'), '控制分支必须调用声纹门且只传服务端核验证据')
  assert.ok(index.includes('sidecarVoiceprintEvidence(socialRes, socialOwnerId())'), '控制分支必须由服务端凭 voiceToken 向侧车核验并映射证据')
  assert.equal(index.includes('controlVoiceprintDecision(text, ctrlRawAd'), false, '不得再把客户端 addressee 自证直接送进门')
  assert.ok(index.includes("diarizeUrl, diarizeTimeoutMs"), '/voice/status 下发 diarizeUrl/timeout')
  assert.ok(index.includes("const out = await callHub.handleSay("), '通过声纹门后才 handleSay')
})

test('本地侧车提供 /diarize：能量 VAD + 噪声特征 + 同句内说话人嵌入聚类 + 人物档案匹配', () => {
  assert.ok(service.includes('if path not in ("/verify", "/diarize")'))
  assert.ok(service.includes('def _load_profiles()') && service.includes('VoiceprintCustody'))
  assert.ok(service.includes('def _diarize_payload(') && service.includes('diarize_lib.diarize_pcm('))
  assert.ok(diarize.includes('def detect_regions(') && diarize.includes('def _match_vector(') && diarize.includes('def diarize_pcm('))
  assert.ok(diarize.includes('== "noise"') && service.includes('ownerThreshold'), 'diarize_lib 做噪声判定，阈值由服务端传入')
  assert.ok(diarize.includes('owner_threshold') && diarize.includes('cluster_threshold'))
  assert.ok(diarize.includes('max_speakers=6'))
  assert.ok(service.includes('os.path.join(repo, "data")'), '侧车必须读取实际运行数据根 <repo>/data 的社交声纹账本')
  assert.ok(service.includes('VoiceprintCustody(root)'), '社交域档案必须按实际数据根实例化读取')
  assert.ok(diarize.includes('matchThreshold') && diarize.includes('p.get("matchThreshold")'), '人物档案可带校准后的个人匹配阈值')
  assert.ok(client.includes("if (/other/.test(rs)) im = '已忽略：听见的是别人的声音'"), '被声纹门忽略时客户端必须恢复聆听并给出原因')
  assert.ok(client.includes('Date.now() - st.thinkAt > 25000'), '思考相位必须有看门狗，不能在她在想卡死')
  assert.ok(client.includes('probeDiarizeViaHttp(diarizeUrl, samples, session, diarizeTimeoutMs)') && client.includes('var diarizeTimeoutMs = 1200'))
})
