import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAddresseeJudge } from '../src/turn/addressee.js'
import { migrateConfig, normalizeConfig, DEFAULTS, configMeta } from '../src/config.js'
import { buildMeetingPrompt, parseMeetingRecord } from '../src/turn/branch-protocol.js'

test('config callBranches：v4 缺省合并、脏值归一、只允许 fork、configMeta 暴露', () => {
  const m = migrateConfig({ schemaVersion: 4 })
  assert.equal(m.config.callBranches.enabled, true)
  assert.equal(m.config.callBranches.provider, 'fork')
  assert.equal(m.config.callBranches.listenerTimeoutMs, 12000)
  assert.equal(m.config.callBranches.speakerTimeoutMs, 15000)
  assert.equal(m.config.callBranches.talkTimeoutMs, 12000)
  assert.equal(m.config.callBranches.reasoningEffort, 'off')
  assert.equal(m.config.callBranches.meetingMode, false)
  assert.equal(m.config.callBranches.retryStaleOnce, true)
  assert.equal(m.config.callBranches.fallbackSpeech, true)
  assert.equal(m.config.callBranches.meetingTimeoutMs, 10000)
  assert.equal(m.config.callBranches.meetingMaxTokens, 512)
  assert.equal(m.config.callBranches.speechMode, 'local')
  assert.equal(m.config.callBranches.speechMaxChars, 96)
  assert.equal(m.config.callBranches.classifierEnabled, true)
  assert.equal(m.config.callBranches.classifierBudgetMs, 800)

  const dirty = normalizeConfig({
    schemaVersion: 4,
    callBranches: {
      provider: 'spawn',
      reasoningEffort: 'turbo',
      enabled: 'false',
      listenerTimeoutMs: 999999,
      speakerTimeoutMs: 1,
      listenerMinConfidence: 2,
      meetingMode: 'true',
      retryStaleOnce: '0',
      speechMode: 'turbo',
    },
  })
  const cb = dirty.config.callBranches
  assert.equal(cb.provider, 'fork')
  assert.equal(cb.reasoningEffort, 'off')
  assert.equal(cb.enabled, false)
  assert.equal(cb.listenerTimeoutMs, 30000)
  assert.equal(cb.speakerTimeoutMs, 200)
  assert.equal(cb.listenerMinConfidence, 1)
  assert.equal(cb.meetingMode, true)
  assert.equal(cb.retryStaleOnce, false)
  assert.equal(cb.talkTimeoutMs, 12000)
  assert.equal(cb.speechMode, 'local')
  assert.ok(dirty.fixes.some(f => f.key === 'callBranches.speechMode'))
  assert.ok(dirty.fixes.some(f => f.key === 'callBranches.provider'))
  assert.ok(dirty.fixes.some(f => f.key === 'callBranches.reasoningEffort'))
  assert.ok(dirty.fixes.some(f => f.key === 'callBranches.listenerTimeoutMs'))

  const meta = configMeta(migrateConfig({ schemaVersion: 4 }).config)
  const sec = meta.sections.find(s => s.id === 'callBranches')
  assert.ok(sec && sec.items.some(i => i.key === 'callBranches.enabled'))
  assert.ok(sec.items.some(i => i.key === 'callBranches.provider'))
  assert.ok(sec.items.some(i => i.key === 'callBranches.meetingTimeoutMs'))
  assert.ok(sec.items.some(i => i.key === 'callBranches.reasoningEffort'))
})

const cfg = {
  enabled: true,
  semanticEnabled: true,
  minConfidence: 0.65,
  defaultTarget: 'her',
  wakeWords: ['小满'],
  speaker: { enabled: true, provider: 'none', matchThreshold: 0.7, rejectThreshold: 0.45 },
  bargeGate: { enabled: true },
}

test('addressee semanticJudge：语义灰区走注入判定；规则唤醒早停不调用；异常不抛', async () => {
  const calls = []
  let semantic = { target: 'other', confidence: 0.94 }
  const judge = createAddresseeJudge({
    config: cfg,
    semanticJudge: async (q) => { calls.push(q); return semantic },
  })
  const acoustic = { inCall: true, ownerScore: 0.52, echoRisk: 0, wakeWord: false, duringPlayback: false }
  const r1 = await judge({ text: '把那个东西挪一下', acoustic, context: {}, session: 's1' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].session, 's1')
  assert.equal(calls[0].text, '把那个东西挪一下')
  assert.equal(r1.target, 'other'); assert.equal(r1.respond, false)

  semantic = { target: 'her', confidence: 0.9 }
  const r2 = await judge({ text: '小满帮我看一下', acoustic: { ...acoustic, wakeWord: true }, context: {}, session: 's1' })
  assert.equal(calls.length, 1, '规则唤醒应早停，不再调语义分支')
  assert.equal(r2.target, 'her'); assert.equal(r2.respond, true)

  const throwing = createAddresseeJudge({ config: cfg, semanticJudge: async () => { throw new Error('branch-down') } })
  const r3 = await throwing({ text: '随便说', acoustic, context: {}, session: 's1' })
  assert.equal(typeof r3.target, 'string')
})

test('single-brain：Speaker/Talk 分支来源进入白名单', async () => {
  const { SPEAK_SITES } = await import('../src/single-brain.js')
  const ids = SPEAK_SITES.map(x => x.id)
  assert.ok(ids.includes('B1') && ids.includes('B2'))
  assert.ok(SPEAK_SITES.find(x => x.id === 'B1').where.includes('dispatchCallFinalSpeech'))
  assert.ok(SPEAK_SITES.find(x => x.id === 'B2').where.includes('talkBranchReply'))
  assert.ok(SPEAK_SITES.find(x => x.id === 'B3').where.includes('queueCallAck'))
})
test('Meeting 分支与客户端语义 barge 接线静态断言（全局控制会话明确不走旧分支）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const idx = fs.readFileSync(path.join(here, '..', 'src', 'index.js'), 'utf8')
  const cli = fs.readFileSync(path.join(here, '..', 'src', 'client.js'), 'utf8')
  assert.ok(idx.includes("role: 'meeting'"))
  assert.ok(idx.includes("path: '/__lysmor-companion/voice/meeting/notes'"))
  assert.ok(idx.includes('recordMeetingBranch('))
  assert.ok(idx.includes('meetingSpeakerLabel('))
  assert.ok(idx.includes('branchStats.meetingNotes'))
  assert.ok(idx.includes('agentOptions.reasoningEffort = effort'))
  assert.ok(idx.includes('reasoningEffort: String(cfg.reasoningEffort'))
  assert.ok(cli.includes('branchBargeMode: branchBargeMode'))
  assert.ok(cli.includes('bargeOutcome'))
  assert.ok(cli.includes('var branchBargeMode = false'), '全局控制会话明确关闭旧 Listener 分支')
  assert.ok(idx.includes('isControlSession(sid)) return false'), '服务端 branchModeFor/branchSpeechActive 对控制会话返回 false')
})

test('Meeting 分支协议：prompt 去从属/不回答边界，记录解析校验', () => {
  const prompt = buildMeetingPrompt({
    text: '周五下午三点前把合同发给陈工',
    acoustic: { ownerScore: 0.2, wakeWord: false },
    speakerLabel: '其他说话人（声纹不匹配）',
    at: '2026-12-18T04:00:00.000Z',
    callKind: 'voice',
    decisionSummary: 'target=other route=note action=note',
  })
  assert.ok(prompt.includes('不要回答'))
  assert.ok(prompt.includes('不调用任何工具'))
  assert.ok(prompt.includes('声纹标签只是参考证据'))
  assert.ok(prompt.includes('周五下午三点前把合同发给陈工'))
  assert.ok(prompt.includes('其他说话人（声纹不匹配）'))
  assert.equal(parseMeetingRecord('{"record":true,"note":"陈工：周五15点前发合同","important":true}').note, '陈工：周五15点前发合同')
  assert.equal(parseMeetingRecord('谢谢，随便聊聊'), null)
  assert.equal(parseMeetingRecord('\u0060\u0060\u0060json\n{"record":false,"note":""}\n\u0060\u0060\u0060').record, false)
  assert.equal(parseMeetingRecord('{"record":true,"note":""}'), null)
  assert.equal(parseMeetingRecord('{"record":"yes","note":"x"}'), null)
  assert.equal(parseMeetingRecord('not json'), null)
  const long = parseMeetingRecord(JSON.stringify({ record: true, note: '字'.repeat(500), important: false }))
  assert.ok(long && long.note.length <= 300)
})
