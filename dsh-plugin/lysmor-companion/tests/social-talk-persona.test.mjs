/** T 线/通话分支动态称呼：稳定人格只写小满自己，当前用户称呼/关系从社交快照解析；无快照中性不猜。 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '..', 'src')
const FIX = path.join(here, 'fixtures', 'social')
const load = (name) => import(pathToFileURL(path.join(SRC, name)).href)
const readFix = (name) => JSON.parse(fs.readFileSync(path.join(FIX, name), 'utf8'))
const clone = (v) => JSON.parse(JSON.stringify(v))

const talkStateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lysmor-social-talk-'))
const __prevTalkDir = process.env.LYSMOR_COMPANION_DIR
process.env.LYSMOR_COMPANION_DIR = talkStateDir
process.on('exit', () => { try { fs.rmSync(talkStateDir, { recursive: true, force: true }) } catch { /* ignore */ } })
let talkPersona, buildTalkPrompt
try {
  ;({ talkPersona } = await load('index.js'))
  ;({ buildTalkPrompt } = await load('turn/branch-protocol.js'))
} finally {
  if (__prevTalkDir === undefined) delete process.env.LYSMOR_COMPANION_DIR
  else process.env.LYSMOR_COMPANION_DIR = __prevTalkDir
}

test('talkPersona：稳定部分是 self-only；有快照时动态解析称呼与关系，learned 标「她的认识」', () => {
  const preset = readFix('preset.json')
  const withSnap = talkPersona({ snapshot: preset })
  assert.match(withSnap, /你是小满/)
  assert.match(withSnap, /称呼「阿澈」（确定）/)
  assert.match(withSnap, /与对方的关系：家人（确定）/)
  assert.equal(/爸爸|老爸/.test(withSnap), false)
  assert.ok(withSnap.length <= 400, 'T 线人格预算 ≤400，实际 ' + withSnap.length)

  const learned = clone(preset)
  learned.resolved['self>p_owner'].direct_certainty = 'learned'
  learned.resolved['self>p_owner'].relation_certainty = 'learned'
  learned.resolved['self>p_owner'].source = 'learned'
  const l = talkPersona({ snapshot: learned })
  assert.match(l, /称呼「阿澈」（她的认识，语气谨慎）/)
  assert.match(l, /与对方的关系：家人（她的认识）/)
})

test('talkPersona：无快照/损坏/旧 schema 中性降级，不出现名字与关系、不猜称呼', () => {
  for (const opts of [
    { snapshotPath: path.join(talkStateDir, 'missing-snapshot.json') },
    { snapshot: readFix('stale-schema.json') },
  ]) {
    const text = talkPersona(opts)
    assert.match(text, /你是小满/)
    assert.match(text, /中性称呼/)
    assert.equal(text.includes('阿澈'), false, '无有效快照不得写名字：' + text)
    assert.equal(text.includes('家人'), false, '无有效快照不得写关系：' + text)
    assert.equal(/爸爸|老爸/.test(text), false)
  }
})

test('buildTalkPrompt：使用通用「当前用户」，不含硬编码称呼', () => {
  const tp = buildTalkPrompt({ text: '你好', callKind: 'voice', digestTask: '改文件' })
  assert.match(tp, /对当前用户说的纯口语短答/)
  assert.equal(tp.includes('阿澈'), false)
  assert.equal(/爸爸|老爸/.test(tp), false)
})