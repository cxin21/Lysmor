/** M1-1 规则层标注集回归（设计 §5.3 / interjection §4.3.1–§4.3.2）。
 *
 * 三件事：① 六类标注集逐类断言（规则层负责的类必须判对，talk/newtask 必须交模型）；
 * ② 必测反例（H-1 误停、H-2 过判、M-2/M-3/M-4 边界）；
 * ③ 契约性质：RouteResult.latencyMs、why ≤12 字且不含原文、level 按阶段、纯函数
 *    （同输入同输出、不改入参、导出常量冻结）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const gate = await load('turn/gate.js')
const { classifyByRules, RULES, STOP_WORDS, BACKCHANNEL_WORDS, MAX_WHY_CHARS } = gate

// 标注集共用 digest（§3.5：task + last 是规则层唯一的任务证据来源）。
// H-2 收紧后 R3 只认 ≥2 字关键词（CJK bigram / ASCII ≥2 字符），digest 必须真的含那些关键词：
// 「库/读/下」这类单字不再能单独命中，因此下面同时给出「脚本/个库/文件/summary/out.txt」等 2 字证据。
const DIGEST = {
  task: '把 logs 目录下的采样脚本换成 Go 版本，重构那个库 utils，导出 report 模块为 markdown 文件，并补上 summary 命令',
  step: '第 2 步 · 读文件',
  elapsed: '8s',
  last: '正在读 out.txt、src/sys/metrics.js 与 docs/design-v3.md',
}
// A/B 两个文件的场景（「换文件」类插话：任务实体 + digest 文件名命中）。
const DIGEST_AB = { task: '把 A 文件改成 B 文件', last: '正在读 A.md 与 B.md' }

const BACKCHANNEL = ['嗯', '对', '好', '行', '是', '哦', '啊', '哈', '好嘞', '嗯嗯', '对对', '好的', '行的', 'OK']
const STOP = ['停', '停下', '停一下', '停手', '停住', '别做了', '不用了', '不要了', '取消', '取消掉', '算了', 'stop', '停吧', '取消了吧', '算了吧', '不用了吧', '不要了吧', '别做了吧']
const WORK = [
  '以后别用那个库',
  '刚才那个 metrics 读完了吗',
  '继续，把 metrics 改成 ts',
  '看一下 utils 和 report 的导出格式',
  '别删 docs/design-v3.md',
  '把 report 改成 csv',
  '这个模块的导出格式对吗',
  '上面那个 design.md 再读一遍',
  '换成 markdown 好了吗',
  '别把 utils 删了',
  '别用那个旧脚本了',
  '继续把 summary 命令补完',
  '把 out.txt 删掉',
  '改成 B 文件',
]
const NOTE = [
  '我对花生过敏',
  '记住我喜欢短的',
  '我一般在晚上才睡',
  '我不喜欢太长的回答',
  '记住我的时区是上海',
  '我更偏好简洁的回答',
  '我昨天读过 design-v3.md',
  '我养了一只猫',
  '我饿了',
]
const TALK = ['今天几号', '你累不累', '你在干嘛呢', '外面下雨了吗', '你喜欢猫吗', '现在几点了', '你好呀', '在吗']
const NEWTASK = ['帮我把 README 翻译一下', '查一下明天北京的天气', '帮我订一张机票', '给我讲个笑话', '搜索一下 pytest 的用法', '把今天的会议纪要整理成文档', '帮我把周报整理一下']

// 标注集全集：why/纯函数/等级三组测试共用。
const ALL = []
for (const text of BACKCHANNEL) ALL.push({ text, digest: DIGEST })
for (const text of STOP) ALL.push({ text, digest: DIGEST })
for (const text of WORK) ALL.push({ text, digest: DIGEST })
for (const text of NOTE) ALL.push({ text, digest: DIGEST })
for (const text of TALK) ALL.push({ text, digest: DIGEST })
for (const text of NEWTASK) ALL.push({ text, digest: DIGEST })

const run = (text, digest) => classifyByRules({ text, digest: digest === undefined ? DIGEST : digest })

test('标注集规模：≥40 句，六类各 ≥5 句（§5.3 验收要点）', () => {
  assert.ok(ALL.length >= 40, '总句数 ' + ALL.length)
  for (const [name, list] of [['backchannel', BACKCHANNEL], ['stop', STOP], ['work', WORK], ['note', NOTE], ['talk', TALK], ['newtask', NEWTASK]]) {
    assert.ok(list.length >= 5, name + ' 只有 ' + list.length + ' 句')
  }
})

test('RULES 清单：R1–R5 有序、字段齐备、R5 不产出（talk 交模型层）', () => {
  assert.deepEqual(RULES.map((r) => r.id), ['R1', 'R2', 'R3', 'R4', 'R5'])
  for (const r of RULES) {
    assert.equal(typeof r.id, 'string')
    assert.equal(typeof r.name, 'string')
    assert.equal(typeof r.note, 'string')
    assert.ok('output' in r)
  }
  assert.equal(RULES[4].output, null, '规则层不许直接判 talk')
  assert.deepEqual(RULES.filter((r) => r.output).map((r) => r.output), ['backchannel', 'stop', 'work', 'note'])
})

test('R1 backchannel：白名单短句 → route backchannel、confidence 1、无 level、latencyMs 0', () => {
  for (const text of BACKCHANNEL) {
    const r = run(text)
    assert.deepEqual(r, { route: 'backchannel', confidence: 1, source: 'rule', why: '确认词', latencyMs: 0 }, text)
    assert.equal(r.level, undefined, 'backchannel 没有打断档')
  }
})

test('R2 stop：整句停词短语（可带句末语气词）→ stop + L3', () => {
  for (const text of STOP) {
    const r = run(text)
    assert.equal(r && r.route, 'stop', text)
    assert.equal(r.level, 'L3', text)
    assert.equal(r.confidence, 1)
  }
})

test('R3 work：任务实体 + digest 关键词命中 → work（空闲/未知阶段 L1）', () => {
  for (const text of WORK) {
    const r = run(text)
    assert.equal(r && r.route, 'work', text)
    assert.equal(r.level, 'L1', text)
    assert.equal(r.source, 'rule')
  }
})

test('R4 note：不指向当前任务的第一人称陈述 → note（不许许成 work）', () => {
  for (const text of NOTE) {
    const r = run(text)
    assert.equal(r && r.route, 'note', text)
    assert.equal(r.level, undefined)
  }
})

test('talk 类（寒暄/无关）交模型层：规则层必须返回 null，不判 talk', () => {
  for (const text of TALK) assert.equal(run(text), null, text)
})

test('newtask 类（新的无关请求）交模型层：规则层返回 null（除非命中 R1/R2）', () => {
  for (const text of NEWTASK) assert.equal(run(text), null, text)
})

test('必测反例：「以后别用那个库」走 work，不被「以后/我」吸成 note', () => {
  const r = run('以后别用那个库')
  assert.equal(r.route, 'work')
  assert.notEqual(r.route, 'note')
})

test('必测反例：「等一下，用 B 文件」不是 stop；只有弱实体「用」+1 个 digest 命中 → 交模型', () => {
  const plain = run('等一下，用 B 文件')
  assert.notEqual(plain && plain.route, 'stop', '停词后面还有补语，不许判 stop')
  const withDigest = run('等一下，用 B 文件', DIGEST_AB)
  assert.equal(withDigest, null, '弱实体需 ≥2 个 digest 关键词命中，收紧后交模型层')
})

test('必测反例：「别用 A，用 B」不是 stop（单字母 A/B 不再算 digest 命中 → 交模型）', () => {
  const r = run('别用 A，用 B', DIGEST_AB)
  assert.notEqual(r && r.route, 'stop')
  assert.equal(r, null, 'H-2 后单字母不命中，规则层保守交模型（不是 stop）')
})

test('必测反例：单字「停」→ stop；「嗯」→ backchannel；「嗯，等一下」不是 backchannel', () => {
  assert.equal(run('停').route, 'stop')
  assert.equal(run('嗯').route, 'backchannel')
  assert.equal(run('嗯，等一下'), null, '超长且不在白名单 → 交模型层')
})

test('R2 细边界：只接受整句停词短语（可带句末语气词）；有补语/指代一律不算', () => {
  assert.equal(run('停').route, 'stop')
  assert.equal(run('停吧').route, 'stop')
  assert.equal(run('取消了吧').route, 'stop')
  assert.equal(run('取消掉了').route, 'stop')
  // M-2：取消 + 指代/补语不是 stop；以「取消」开头且有补语时跳过 R3，防止被吸成 work。
  assert.equal(run('取消那个'), null)
  assert.equal(run('取消那个文件', DIGEST_AB), null)
  assert.equal(run('取消那个文件', DIGEST), null)
  assert.equal(run('取消了一下'), null)
  // 不是 stop；强弱实体约束下这些交模型层（停用 B / 不要用 A / 别删 都曾被误当 stop）。
  assert.equal(run('停，用 B 文件', DIGEST_AB), null)
  assert.equal(run('停用 B', DIGEST_AB), null)
  assert.equal(run('不要用 A', DIGEST_AB), null)
  assert.equal(run('别删'), null, '否定式约束没有 digest 证据 → 交模型，不许判 stop')
})

test('N-1 语气词逐层比对：算了吧/不用了吧/不要了吧/别做了吧 → stop + L3', () => {
  // 回归背景：早先「剥到底再比对」会把这些整句剥成「算/不用/不要/别做」，全部退化成 null，L3 叫停丢失。
  for (const text of ['算了吧', '不用了吧', '不要了吧', '别做了吧']) {
    const r = run(text)
    assert.equal(r && r.route, 'stop', text)
    assert.equal(r.level, 'L3', text)
  }
  // 最小证据：「算了吧」剥 1 层（仅「吧」）就命中了「算了」，所以无「吧」的「算了」必为 stop。
  assert.equal(run('算了').route, 'stop')
  // 反向边界：剥完仍不在停词表里，就不许判 stop（不能靠「剥到最后剩一个字」蒙混）。
  assert.equal(run('别做吧'), null, '剥「吧」得「别做」，不在停词表 → 不判 stop')
  assert.equal(run('停了一下'), null, '「下」不是句末语气词，剥不动 → 不判 stop')
})

test('H-1 反例：别急/别客气/取消订单/取消一下 等带补语短句一律不是 stop，也不许 L3', () => {
  const H1 = ['别急', '别客气', '别担心', '别想了', '别等了', '别管我', '别动', '别怕', '取消订单', '取消会议', '取消那个文件', '取消一下']
  for (const text of H1) {
    for (const digest of [DIGEST, DIGEST_AB, {}]) {
      const r = run(text, digest)
      assert.notEqual(r && r.route, 'stop', text)
      assert.notEqual(r && r.level, 'L3', text)
      assert.notEqual(r && r.route, 'work', text + '（不许被 R3 吸成 work）')
    }
    assert.equal(run(text), null, text + ' 交模型层')
  }
  // M-2：取消 + 有补语，即便 digest 命中「文件」也不是 stop，也不能变 work。
  assert.equal(run('取消那个文件', DIGEST_AB), null)
  assert.equal(run('取消那个文件', DIGEST), null)
})

test('H-2 探针：含 digest 高频字的闲聊/新任务不得判 work（全部交模型）', () => {
  const H2 = [
    '我刚才看了一下手机',
    '这个下载速度好慢',
    '你帮我查一下这个',
    '你刚才说下载的那个软件叫什么',
    '你刚才读的那本书好看吗',
    '帮我把周报整理一下',
  ]
  for (const text of H2) {
    const r = run(text)
    assert.notEqual(r && r.route, 'work', text)
    assert.notEqual(r && r.route, 'stop', text)
    assert.equal(r, null, text + ' 应 null（或 note），不得 work')
  }
})

test('H-2 正例：收紧关键词后这些任务句仍必须判 work', () => {
  for (const text of ['继续把 summary 命令补完', '别用那个旧脚本了', '以后别用那个库', '改成 B 文件', '把 out.txt 删掉']) {
    const r = run(text)
    assert.equal(r && r.route, 'work', text)
  }
})

test('M-3 R4 note 收窄：疑问/号召/光秃秃的「我」交模型（null），不许假 note', () => {
  for (const text of ['我该怎么办呢', '我们开始吧', '我想知道答案', '我想知道这个', '我', '我是谁', '我们一起走吧']) {
    const r = run(text)
    assert.ok(r === null || r.route !== 'note', text + ' => ' + JSON.stringify(r))
  }
  assert.equal(run('我该怎么办呢'), null)
  assert.equal(run('我们开始吧'), null)
  assert.equal(run('我想知道答案'), null)
  assert.equal(run('我'), null)
})

test('R1 长度上限：白名单外的 4 字组合不判 backchannel（不许按长度硬吞）', () => {
  for (const text of ['好的呢', '嗯嗯嗯嗯', '好好好', '对对对']) {
    assert.equal(run(text), null, text)
  }
  assert.ok(BACKCHANNEL_WORDS.indexOf('好的') >= 0)
})

test('规则顺序：R1 先于 R2/R4（「好」不是 note、「是」不是 stop）', () => {
  assert.equal(run('好').route, 'backchannel')
  assert.equal(run('是').route, 'backchannel')
})

test('规则顺序：R2 先于 R3（「取消」即使 digest 命中也不许变 work）', () => {
  const r = run('取消')
  assert.equal(r.route, 'stop')
  assert.equal(r.level, 'L3')
})

test('带实体但无 digest 证据的指令句交模型：不许许成 note（「以后别用那个库」无 digest → null）', () => {
  assert.equal(run('以后别用那个库', {}), null, '无 digest 证据不许判 note')
  assert.equal(run('记住别用那个库', {}), null)
  assert.equal(run('以后别用那个库', { task: '' }), null)
})

test('M-4 level：streaming 且 toolRunning === false 才 L2；true/undefined/非布尔一律 L1', () => {
  const text = '继续，把 metrics 改成 ts'
  assert.equal(run(text).level, 'L1')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'streaming', toolRunning: false }).level, 'L2')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'streaming', toolRunning: true }).level, 'L1')
  // M-4：缺省/未知的工具状态按「有工具」保守给 L1，不许缺省成 L2。
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'streaming' }).level, 'L1')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'streaming', toolRunning: undefined }).level, 'L1')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'streaming', toolRunning: 'false' }).level, 'L1')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'tool' }).level, 'L1')
  assert.equal(classifyByRules({ text, digest: DIGEST, workPhase: 'idle' }).level, 'L1')
})

test('stop 恒为 L3，与阶段/工具无关（叫停没有「等一下」档）', () => {
  for (const extra of [{ workPhase: 'streaming', toolRunning: false }, { workPhase: 'streaming', toolRunning: true }, { workPhase: 'idle' }]) {
    assert.equal(classifyByRules(Object.assign({ text: '停', digest: DIGEST }, extra)).level, 'L3')
  }
})

test('duringPlayback 不参与规则判定：播放与否同一句同一结果', () => {
  for (const m of ALL) {
    const a = classifyByRules(Object.assign({ text: m.text, digest: m.digest, duringPlayback: false }))
    const b = classifyByRules(Object.assign({ text: m.text, digest: m.digest, duringPlayback: true }))
    assert.deepEqual(a, b, m.text)
  }
})

test('M-1 latencyMs：有限数值透传，缺省/非法回 0（RouteResult §3.4 必填）', () => {
  assert.equal(run('好').latencyMs, 0)
  assert.equal(run('停').latencyMs, 0)
  assert.equal(run('以后别用那个库').latencyMs, 0)
  assert.equal(run('我对花生过敏').latencyMs, 0)
  assert.equal(classifyByRules({ text: '好', latencyMs: 12.5 }).latencyMs, 12.5)
  assert.equal(classifyByRules({ text: '好', latencyMs: 0 }).latencyMs, 0)
  for (const bad of [undefined, NaN, Infinity, -Infinity, '5', null, {}]) {
    assert.equal(classifyByRules({ text: '好', latencyMs: bad }).latencyMs, 0, String(bad))
  }
})

test('why 契约：四个分支都有 why，≤12 字且不含原文任一连续 6 字', () => {
  const samples = [
    ['好', DIGEST_AB, 'backchannel'],
    ['停', DIGEST_AB, 'stop'],
    ['继续把 summary 命令补完', DIGEST, 'work'],
    ['把 out.txt 删掉', DIGEST, 'work'],
    ['我对花生过敏', DIGEST, 'note'],
    ['记住我喜欢短的', DIGEST, 'note'],
  ]
  const seen = new Set()
  for (const [text, digest, route] of samples) {
    const r = run(text, digest)
    assert.equal(r && r.route, route, text)
    seen.add(r.route)
    assert.equal(typeof r.why, 'string')
    assert.ok(r.why.length > 0)
    assert.ok(r.why.length <= MAX_WHY_CHARS, text + ' 的 why 超 12 字：' + r.why)
    assert.ok(r.why.length <= 12)
    for (let i = 0; i + 6 <= text.length; i++) {
      assert.equal(r.why.indexOf(text.slice(i, i + 6)) < 0, true, text + ' 的 why 泄漏原文：' + r.why)
    }
  }
  assert.deepEqual(Array.from(seen).sort(), ['backchannel', 'note', 'stop', 'work'], '四个分支都要有 why 覆盖')
})

test('why 全标注集：≤12 字，且不含原文任一连续 6 字（日志/SSE 不许泄漏转写）', () => {
  const texts = ALL.map((m) => m.text).concat(['别用 A，用 B', '等一下，用 B 文件'])
  for (const text of texts) {
    const r = run(text, DIGEST_AB)
    if (!r) continue
    assert.equal(typeof r.why, 'string')
    assert.ok(r.why.length > 0)
    assert.ok(r.why.length <= 12, text + ' 的 why 超 12 字：' + r.why)
    for (let i = 0; i + 6 <= text.length; i++) {
      assert.equal(r.why.indexOf(text.slice(i, i + 6)) < 0, true, text + ' 的 why 泄漏了原文：' + r.why)
    }
  }
})

test('纯函数性：同一输入两次调用 deepEqual；不修改 input（深冻结也不抛）', () => {
  const deepFreeze = (v) => {
    if (!v || typeof v !== 'object') return v
    Object.freeze(v)
    for (const k of Object.keys(v)) deepFreeze(v[k])
    return v
  }
  const input = deepFreeze({
    text: '继续，把 metrics 改成 ts',
    digest: Object.assign({}, DIGEST),
    workPhase: 'streaming',
    toolRunning: false,
    duringPlayback: true,
    latencyMs: 7,
  })
  const before = JSON.stringify(input)
  const a = classifyByRules(input)
  const b = classifyByRules(input)
  assert.deepEqual(a, b)
  assert.equal(a.latencyMs, 7)
  assert.equal(JSON.stringify(input), before, 'input 被改写了')
  assert.notEqual(a, input)
})

test('纯函数性：结果不共享可变状态（改上一次结果不影响下一次）', () => {
  const input = { text: '继续，把 metrics 改成 ts', digest: DIGEST }
  const first = classifyByRules(input)
  first.route = 'talk'
  const second = classifyByRules(input)
  assert.equal(second.route, 'work')
})

test('L-1 导出常量冻结：STOP_WORDS/BACKCHANNEL_WORDS/RULES 只读，调用方改不坏规则', () => {
  assert.ok(Object.isFrozen(STOP_WORDS))
  assert.ok(Object.isFrozen(BACKCHANNEL_WORDS))
  assert.ok(Object.isFrozen(RULES))
  for (const r of RULES) assert.ok(Object.isFrozen(r))
  assert.throws(() => { STOP_WORDS.push('x') }, TypeError)
  assert.throws(() => { BACKCHANNEL_WORDS.push('x') }, TypeError)
  assert.throws(() => { RULES.push({ id: 'R6' }) }, TypeError)
})

test('健壮性：空/非字符串/缺字段不抛，返回 null 或稳定结论', () => {
  for (const bad of [undefined, null, {}, { text: '' }, { text: '   ' }, { text: '。。。！' }, { text: 42 }, { text: [] }]) {
    const r = classifyByRules(bad)
    assert.equal(r, null, JSON.stringify(bad))
  }
  assert.equal(classifyByRules({ text: 'stop' }).route, 'stop', 'stop 是停词短语')
  assert.equal(classifyByRules({ text: '记住我喜欢短的' }).route, 'note', 'note 不依赖 digest')
})

test('规则层永不输出 talk / newtask（这两条只在模型层出现）', () => {
  const texts = ALL.map((m) => m.text).concat(['别用 A，用 B', '等一下，用 B 文件', '随便聊聊'])
  for (const text of texts) {
    const r = run(text)
    if (!r) continue
    assert.notEqual(r.route, 'talk', text)
    assert.notEqual(r.route, 'newtask', text)
    assert.equal(r.source, 'rule')
    assert.equal(r.confidence, 1)
    assert.equal(typeof r.latencyMs, 'number')
  }
})
