/** M3-1 模型分类层回归（设计 §5.3 模型层 / §3.4 RouteResult / §3.9 gate 配置 / §8 负控）。
 * 纯模块 + 依赖注入：用假 callModel / 注入 now / 短 budget 覆盖解析、寒暄快捷判定、
 * 规则→模型→默认决策、超时中止与计时器清理、why 清洗与输入机密不泄漏。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.join(here, '..', 'src')
const load = (name) => import('file://' + path.join(SRC, name).replace(/\\/g, '/'))

const mod = await load('turn/classifier.js')
const { ROUTES, DEFAULTS, parseRouteOutput, obviousChitchat, createClassifier, classifyUtterance } = mod

const DIGEST = {
  task: '把 logs 目录下的采样脚本换成 Go 版本，并补上 summary 命令',
  step: '第 2 步 · 读文件',
  elapsed: '8s',
  last: '正在读 out.txt 与 docs/design-v3.md',
}
const BASE_INPUT = { text: '帮我看下这个问题', digest: DIGEST, workPhase: 'thinking', toolRunning: false }
const WORK_JSON = '{"route":"work","confidence":0.9,"why":"任务需要"}'
const DEFAULT_KEYS = ['confidence', 'latencyMs', 'level', 'route', 'source', 'why']
const sortedKeys = (obj) => Object.keys(obj).sort()

// ---------- 导出常量 ----------

test('导出常量：ROUTES 只含模型允许路由、DEFAULTS 冻结且默认值正确', () => {
  assert.ok(Object.isFrozen(ROUTES))
  assert.ok(Object.isFrozen(DEFAULTS))
  for (const r of ['work', 'talk', 'note', 'newtask']) assert.ok(ROUTES.includes(r), r)
  assert.ok(!ROUTES.includes('stop'), 'stop 由规则层负责，模型层不允许')
  assert.ok(!ROUTES.includes('backchannel'), 'backchannel 由规则层负责')
  assert.deepEqual({ ...DEFAULTS }, { budgetMs: 250, minConfidence: 0.6, defaultRoute: 'work', maxTokens: 20 })
})

// ---------- parseRouteOutput ----------

test('parseRouteOutput：纯 JSON → 只返回 route/confidence/why', () => {
  const r = parseRouteOutput(WORK_JSON)
  assert.deepEqual(r, { route: 'work', confidence: 0.9, why: '任务需要' })
  assert.deepEqual(sortedKeys(r), ['confidence', 'route', 'why'])
})

test('parseRouteOutput：```json 围栏与前后散文、多余字段、只取第一个 JSON 对象', () => {
  const fenced = '```json\n{"route":"talk","confidence":0.8,"why":"寒暄"}\n```'
  assert.deepEqual(parseRouteOutput(fenced), { route: 'talk', confidence: 0.8, why: '寒暄' })
  const prose = '分析如下 {不是合法 JSON}，结论：{"route":"note","confidence":0.75,"why":"偏好","extra":"SECRET","nested":{"a":1}} 完毕'
  const r = parseRouteOutput(prose)
  assert.deepEqual(r, { route: 'note', confidence: 0.75, why: '偏好' })
  assert.equal(JSON.stringify(r).includes('SECRET'), false, '多余字段必须丢弃')
  const two = '{"route":"talk","confidence":0.9,"why":"先"} 后面 {"route":"work","confidence":0.9,"why":"后"}'
  assert.equal(parseRouteOutput(two).route, 'talk', '只取第一个 JSON 对象')
  const firstInvalid = '{"route":"stop","confidence":0.9,"why":"停"} {"route":"work","confidence":0.9,"why":"后"}'
  assert.equal(parseRouteOutput(firstInvalid), null, '第一个对象 route 无效时不得回退到第二个对象')
})

test('parseRouteOutput：confidence 越界/NaN/非数字 → null；缺失按低置信 0；边界 0/1 接受', () => {
  for (const bad of [1.2, -0.01, 'NaN', '0.9', true, [], {}]) {
    const text = JSON.stringify({ route: 'work', confidence: bad, why: '任务' })
    assert.equal(parseRouteOutput(text), null, String(bad))
  }
  assert.equal(parseRouteOutput('{"route":"work","confidence":NaN,"why":"任务"}'), null, 'NaN 不是合法 JSON，解析失败')
  assert.equal(parseRouteOutput('{"route":"work","confidence":null,"why":"任务"}').confidence, 0, '缺失按低置信')
  assert.equal(parseRouteOutput('{"route":"work","why":"任务"}').confidence, 0, '缺失按低置信')
  assert.equal(parseRouteOutput('{"route":"work","confidence":0,"why":"任务"}').confidence, 0)
  assert.equal(parseRouteOutput('{"route":"work","confidence":1,"why":"任务"}').confidence, 1)
})

test('parseRouteOutput：未知 route、stop/backchannel、空串、非字符串、坏 JSON → null', () => {
  for (const route of ['stop', 'backchannel', 'unknown', '', 123, null]) {
    assert.equal(parseRouteOutput(JSON.stringify({ route, confidence: 0.9, why: 'x' })), null, String(route))
  }
  for (const bad of ['', '   ', null, undefined, 42, {}, [], 'not json', '{"route":"work"']) {
    assert.equal(parseRouteOutput(bad), null, String(bad))
  }
})

test('parseRouteOutput：why 截断 ≤12 字（按码点）、折叠空白；缺失/非字符串 why 为空串', () => {
  const longWhy = '这是一段超过十二个字的分类理由说明'
  const r = parseRouteOutput(JSON.stringify({ route: 'talk', confidence: 0.7, why: longWhy }))
  assert.ok(Array.from(r.why).length <= 12)
  assert.equal(r.why, Array.from(longWhy).slice(0, 12).join(''))
  const spaced = parseRouteOutput(JSON.stringify({ route: 'talk', confidence: 0.7, why: '  寒暄\n  闲聊  ' }))
  assert.equal(spaced.why, '寒暄 闲聊')
  assert.equal(parseRouteOutput('{"route":"talk","confidence":0.7}').why, '')
  assert.equal(parseRouteOutput('{"route":"talk","confidence":0.7,"why":123}').why, '')
  const emoji = parseRouteOutput(JSON.stringify({ route: 'talk', confidence: 0.7, why: '😀😀😀😀😀😀😀😀😀😀😀😀😀' }))
  assert.equal(Array.from(emoji.why).length, 12, '按码点截断，不切坏代理对')
})

// ---------- obviousChitchat ----------

test('obviousChitchat：明显寒暄 → talk / 明显寒暄', () => {
  for (const text of ['今天天气好吗', '你在干嘛呢', '吃了吗', '今天天气好吗？', '你好呀！', '在吗？', '外面下雨了吗']) {
    assert.deepEqual(obviousChitchat(text), { route: 'talk', why: '明显寒暄' }, text)
  }
})

test('obviousChitchat：工作句即使带语气词也不得误判 talk', () => {
  for (const text of ['继续把 summary 命令补完', '以后别用那个库', '把 out.txt 删掉', '这个下载速度好慢']) {
    assert.equal(obviousChitchat(text), null, text)
  }
  for (const text of ['继续把 summary 命令补完吧', '以后别用那个库呀', '把 out.txt 删掉吧', '这个下载速度好慢啊', '帮我把文件删了吧']) {
    assert.equal(obviousChitchat(text), null, text)
  }
  for (const bad of ['', '   ', null, undefined, 123]) assert.equal(obviousChitchat(bad), null)
})

test('obviousChitchat：窄白名单寒暄整句（含语气词/标点）全部 talk', () => {
  const chats = [
    '你好', '嗨', '哈喽', '早上好', '早安', '午安', '晚安', '晚上好',
    '在吗', '你在吗', '在不在', '在干嘛', '在干嘛呢', '你在干嘛', '你在干嘛呢',
    '吃了吗', '吃了没', '吃过了吗', '今天天气好吗', '今天天气怎么样', '外面下雨了吗',
    '你叫什么', '你是谁', '讲个笑话', '谢谢', '谢谢你', '多谢', '辛苦了', '没事', '好的谢谢', '好久不见',
    '你好呀！', '在吗？', '晚安呀', '晚上好呀', '谢谢啦', '辛苦了！',
  ]
  for (const text of chats) assert.deepEqual(obviousChitchat(text), { route: 'talk', why: '明显寒暄' }, text)
})

test('obviousChitchat：工作对抗集 0 误判（含吗/呢/吧/呀也不得判 talk）', () => {
  const work = [
    // 原必测
    '继续把 summary 命令补完', '以后别用那个库', '把 out.txt 删掉', '改成 B 文件', '停一下',
    '取消订单', '别用 A 用 B', '这个下载速度好慢', '再快一点吧', '给我看看', '你先等等',
    // 审查扩展 + 常见短指令
    '再试一下吧', '重新来吧', '换个方式吧', '简单点吧', '快一点吧', '慢一点吧', '声音大一点吧',
    '先这样吧', '就这样吧', '取消了吗', '重启了吗', '好了吗', '行吗', '这样行吗', '停好了吗',
    '再等等吧', '能取消吗', '选 B 吧', '别急呀', '再跑一遍吧', '帮我看看', '继续吧', '改一下吧',
    '看看日志吧', '再快一点', '帮我把周报整理一下', '继续把 summary 命令补完吗', '把 out.txt 删掉呢',
    '取消了吗？', '重启了吗！', '这个下载速度好慢啊', '以后别用那个库呀', '把文件删了吧',
  ]
  for (const text of work) {
    assert.equal(obviousChitchat(text), null, text)
  }
  // 「任意含吗/呢→talk」变异必须被杀：这些含吗/呢的工作问句不得走本地 talk 短路
  for (const text of ['取消了吗', '重启了吗', '行吗', '这样行吗', '停好了吗', '能取消吗', '好了吗', '继续把 summary 命令补完吗']) {
    assert.equal(obviousChitchat(text), null, text)
  }
})

test('obviousChitchat：含数字/ASCII/动作词/超 12 字即使像寒暄也交模型', () => {
  for (const text of ['在吗 123', '你好 2', 'hi', 'hello', '在吗 a', '今天天气好吗 2026', '在吗在吗在吗在吗在吗在吗在吗']) {
    assert.equal(obviousChitchat(text), null, text)
  }
})

test('H-1 端到端：对抗工作短句不被寒暄快捷抢断，仍调模型返回 work', async () => {
  const work = ['再快一点吧', '再试一下吧', '先这样吧', '取消了吗', '重启了吗', '选 B 吧', '继续吧', '改一下吧', '看看日志吧']
  for (const text of work) {
    let calls = 0
    const c = createClassifier({ callModel: async () => { calls++; return WORK_JSON } })
    const r = await classifyUtterance({ ...BASE_INPUT, text, rules: () => null, classifier: c })
    assert.equal(r.route, 'work', text)
    assert.equal(r.source, 'model', text)
    assert.equal(calls, 1, text + ' 应交给模型而不是被快捷判 talk')
  }
})

// ---------- createClassifier ----------

test('classify：有效模型输出 → route/confidence/source model，注入 now 得有限 latencyMs', async () => {
  const calls = []
  const ticks = [100, 137]
  const c = createClassifier({
    now: () => ticks.shift(),
    callModel: async (arg) => { calls.push(arg); return WORK_JSON },
  })
  const r = await c.classify(BASE_INPUT)
  assert.deepEqual(r, { route: 'work', confidence: 0.9, source: 'model', level: 'L1', why: '任务需要', latencyMs: 37 })
  assert.deepEqual(sortedKeys(r), DEFAULT_KEYS)
  assert.equal(calls.length, 1)
  const arg = calls[0]
  assert.equal(arg.purpose, 'route')
  assert.equal(arg.maxTokens, 20)
  assert.ok(arg.signal instanceof AbortSignal)
  assert.equal(arg.signal.aborted, false)
  assert.equal(typeof arg.system, 'string')
  assert.ok(arg.system.includes('{') && arg.system.includes('route') && arg.system.includes('confidence') && arg.system.includes('why'))
  assert.ok(arg.system.includes('12'), 'system prompt 说明 why ≤12 字')
  assert.ok(arg.system.includes('JSON'))
  assert.equal(typeof arg.user, 'string')
  for (const part of [BASE_INPUT.text, DIGEST.task, DIGEST.step, DIGEST.elapsed, DIGEST.last]) {
    assert.ok(arg.user.includes(part), 'user prompt 应包含: ' + part)
  }
})

test('classify：user prompt 对文本与 digest 限长，且只送所需字段', async () => {
  let seen = null
  const c = createClassifier({ callModel: async (arg) => { seen = arg; return WORK_JSON } })
  const long = '甲'.repeat(5000)
  await c.classify({
    text: long,
    digest: { task: '乙'.repeat(3000), step: '丙'.repeat(1000), elapsed: '丁'.repeat(500), last: '戊'.repeat(3000), secret: '不该出现' },
    workPhase: 'thinking',
    toolRunning: false,
  })
  assert.ok(seen.user.length < 2000, 'user prompt 必须限长，实际 ' + seen.user.length)
  assert.equal(seen.user.includes('甲'.repeat(501)), false, 'text 截断到上限')
  assert.equal(seen.user.includes('乙'.repeat(241)), false, 'digest.task 截断')
  assert.equal(seen.user.includes('不该出现'), false, 'digest 只取 task/step/elapsed/last')
})

test('classify：level — work 仅 streaming 且 toolRunning === false 时 L2，其余 L1', async () => {
  const c = createClassifier({ callModel: async () => WORK_JSON })
  const l2 = await c.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: false })
  assert.equal(l2.level, 'L2')
  const t1 = await c.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: true })
  assert.equal(t1.level, 'L1')
  const t2 = await c.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: undefined })
  assert.equal(t2.level, 'L1')
  const t3 = await c.classify({ ...BASE_INPUT, workPhase: 'thinking', toolRunning: false })
  assert.equal(t3.level, 'L1')
  for (const route of ['talk', 'note', 'newtask']) {
    const cc = createClassifier({ callModel: async () => JSON.stringify({ route, confidence: 0.9, why: '寒暄' }) })
    const r = await cc.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: false })
    assert.equal(r.route, route)
    assert.equal('level' in r, false, route + ' 不应有 level')
  }
})

test('classify：低置信（<0.6）→ default work/L1 source default；恰好 0.6 成功', async () => {
  const low = createClassifier({ callModel: async () => '{"route":"talk","confidence":0.59,"why":"寒暄"}' })
  const r = await low.classify(BASE_INPUT)
  assert.equal(r.route, 'work')
  assert.equal(r.source, 'default')
  assert.equal(r.level, 'L1')
  assert.equal(r.confidence, 0)
  assert.equal(typeof r.why, 'string')
  assert.ok(Number.isFinite(r.latencyMs))
  assert.deepEqual(sortedKeys(r), DEFAULT_KEYS)
  const edge = createClassifier({ callModel: async () => '{"route":"talk","confidence":0.6,"why":"寒暄"}' })
  const ok = await edge.classify(BASE_INPUT)
  assert.equal(ok.route, 'talk')
  assert.equal(ok.source, 'model')
  const missing = createClassifier({ callModel: async () => '{"route":"talk","why":"寒暄"}' })
  assert.equal((await missing.classify(BASE_INPUT)).source, 'default', '缺失 confidence 按低置信')
})

test('classify：超时（budgetMs 20ms）→ 默认 work/L1，signal 被 abort，latency 有限', async () => {
  let signal = null
  const c = createClassifier({
    budgetMs: 20,
    callModel: ({ signal: s }) => { signal = s; return new Promise(() => {}) },
  })
  const started = Date.now()
  const r = await c.classify(BASE_INPUT)
  const wall = Date.now() - started
  assert.equal(r.route, 'work')
  assert.equal(r.source, 'default')
  assert.equal(r.level, 'L1')
  assert.equal(r.confidence, 0)
  assert.ok(Number.isFinite(r.latencyMs) && r.latencyMs >= 0)
  assert.ok(signal instanceof AbortSignal)
  assert.equal(signal.aborted, true, '超时后必须 abort 传入的 signal')
  assert.ok(wall >= 10 && wall < 1000, '应在短 budget 附近返回，实际 ' + wall + 'ms')
})

test('classify：callModel 抛错/同步抛错/未注入 → 默认 work/L1', async () => {
  const rej = createClassifier({ callModel: async () => { throw new Error('boom') } })
  assert.equal((await rej.classify(BASE_INPUT)).source, 'default')
  const sync = createClassifier({ callModel: () => { throw new Error('sync boom') } })
  const rs = await sync.classify(BASE_INPUT)
  assert.equal(rs.route, 'work')
  assert.equal(rs.level, 'L1')
  assert.equal(rs.source, 'default')
  const none = createClassifier({})
  const rn = await none.classify(BASE_INPUT)
  assert.equal(rn.source, 'default')
  assert.equal(rn.route, 'work')
  const bad = await createClassifier().classify(null)
  assert.equal(bad.source, 'default')
})

test('classify：空输出/坏 JSON/未知 route/stop → 默认 work/L1', async () => {
  for (const out of ['', '   ', 'not json', '{"route":"bogus","confidence":0.9,"why":"x"}', '{"route":"stop","confidence":0.99,"why":"停"}', '{"route":"backchannel","confidence":0.99,"why":"嗯"}']) {
    const c = createClassifier({ callModel: async () => out })
    const r = await c.classify(BASE_INPUT)
    assert.equal(r.route, 'work', out)
    assert.equal(r.source, 'default', out)
    assert.equal(r.level, 'L1', out)
  }
})

test('classify：async iterable 返回值（分块）也兼容', async () => {
  async function* gen() {
    yield '{"route":"talk",'
    yield '"confidence":0.8,'
    yield '"why":"寒暄"}'
  }
  const c1 = createClassifier({ callModel: () => gen() })
  const r1 = await c1.classify({ ...BASE_INPUT, text: '随便聊聊' })
  assert.equal(r1.route, 'talk')
  assert.equal(r1.source, 'model')
  assert.equal(r1.confidence, 0.8)
  const c2 = createClassifier({ callModel: async () => gen() })
  const r2 = await c2.classify({ ...BASE_INPUT, text: '随便聊聊' })
  assert.equal(r2.route, 'talk')
})

test('M-2：async iterable 的 next() 永不 resolve 时超时返回 default 且调用 iterator.return()', async () => {
  let returnCalls = 0
  let cleanedAtTimeout = false
  let nextCalls = 0
  let signal = null
  const iterable = {
    [Symbol.asyncIterator]() {
      return {
        next() { nextCalls++; return new Promise(() => {}) },
        return() { returnCalls++; cleanedAtTimeout = true; return Promise.resolve({ done: true }) },
      }
    },
  }
  const c = createClassifier({ budgetMs: 20, callModel: (arg) => { signal = arg.signal; return iterable } })
  const started = Date.now()
  const r = await c.classify(BASE_INPUT)
  const wall = Date.now() - started
  assert.equal(r.route, 'work')
  assert.equal(r.source, 'default')
  assert.equal(r.level, 'L1')
  assert.equal(signal.aborted, true)
  assert.equal(cleanedAtTimeout, true, '超时瞬间就应调用 iterator.return()')
  assert.equal(returnCalls, 1)
  assert.equal(nextCalls, 1)
  assert.ok(wall >= 10 && wall < 1000, '应在 budget 附近返回，实际 ' + wall + 'ms')
})

test('M-2：已吐出半截 JSON 后卡在 next()，超时同样收尾且 return 抛错/拒绝不影响降级', async () => {
  for (const mode of ['throw', 'reject']) {
    let returnCalls = 0
    let cleanedAtTimeout = false
    const iterable = {
      [Symbol.asyncIterator]() {
        let first = true
        return {
          next() {
            if (first) { first = false; return Promise.resolve({ done: false, value: '{"route":"talk",' }) }
            return new Promise(() => {})
          },
          return() {
            returnCalls++
            cleanedAtTimeout = true
            if (mode === 'throw') throw new Error('return boom')
            return Promise.reject(new Error('return rejected'))
          },
        }
      },
    }
    const c = createClassifier({ budgetMs: 15, callModel: () => iterable })
    const r = await c.classify(BASE_INPUT)
    assert.equal(r.route, 'work', mode)
    assert.equal(r.source, 'default', mode)
    assert.equal(r.level, 'L1', mode)
    assert.equal(cleanedAtTimeout, true, mode)
    assert.equal(returnCalls, 1, mode)
  }
})

test('classify：明显寒暄快捷判定不调模型 → talk/source model/confidence 1/why 明显寒暄，latency 实测', async () => {
  let called = 0
  const ticks = [10, 17]
  const c = createClassifier({ now: () => ticks.shift(), callModel: async () => { called++; return WORK_JSON } })
  const r = await c.classify({ ...BASE_INPUT, text: '今天天气好吗' })
  assert.deepEqual(r, { route: 'talk', confidence: 1, source: 'model', why: '明显寒暄', latencyMs: 7 })
  assert.equal(called, 0, '寒暄快捷命中不应调模型')
  assert.equal('level' in r, false)
  // 显式关掉快捷判定后走模型
  const c2 = createClassifier({ chitchatShortcut: false, callModel: async () => { called++; return WORK_JSON } })
  const r2 = await c2.classify({ ...BASE_INPUT, text: '今天天气好吗' })
  assert.equal(called, 1)
  assert.equal(r2.route, 'work')
  // 单次调用也可关
  const c3 = createClassifier({ callModel: async () => { called++; return WORK_JSON } })
  await c3.classify({ ...BASE_INPUT, text: '今天天气好吗', chitchatShortcut: false })
  assert.equal(called, 2)
})

test('classify：why ≤12 字；含用户原文/机密串时被清洗，返回对象不含用户正文或额外字段', async () => {
  const secret = 'sk-live-SECRET-9f8e7d'
  const text = '请把 ' + secret + ' 这个文件删除'
  const leaky = JSON.stringify({ route: 'work', confidence: 0.95, why: secret, text, secret })
  const c = createClassifier({ callModel: async () => leaky })
  const r = await c.classify({ ...BASE_INPUT, text })
  assert.equal(r.route, 'work')
  assert.equal(r.source, 'model')
  assert.ok(Array.from(r.why).length <= 12)
  assert.equal(JSON.stringify(r).includes(secret), false, '返回 JSON 不得包含机密串')
  assert.equal(JSON.stringify(r).includes('这个文件删除'), false, '返回 JSON 不得包含用户原文')
  assert.deepEqual(sortedKeys(r), DEFAULT_KEYS)
  // 中文原文片段也会被清洗
  const c2 = createClassifier({ callModel: async () => JSON.stringify({ route: 'work', confidence: 0.9, why: '关于紫罗兰密码' }) })
  const r2 = await c2.classify({ ...BASE_INPUT, text: '紫罗兰密码是什么' })
  assert.equal(r2.why.includes('紫罗兰'), false)
  assert.ok(Array.from(r2.why).length <= 12)
  // 单字原文同样不复述
  const c2b = createClassifier({ callModel: async () => JSON.stringify({ route: 'work', confidence: 0.9, why: '删' }) })
  const r2b = await c2b.classify({ ...BASE_INPUT, text: '删' })
  assert.equal(r2b.why.includes('删'), false)
  // 长 why 截断
  const c3 = createClassifier({ callModel: async () => JSON.stringify({ route: 'talk', confidence: 0.9, why: '一二三四五六七八九十甲乙丙丁' }) })
  const r3 = await c3.classify({ ...BASE_INPUT, text: '聊聊天' })
  assert.equal(Array.from(r3.why).length, 12)
})

test('classify：超时后计时器被 clearTimeout（成功路径也清理）', async () => {
  const realSet = globalThis.setTimeout
  const realClear = globalThis.clearTimeout
  const scheduled = []
  const cleared = new Set()
  globalThis.setTimeout = (fn, ms, ...args) => { const id = realSet(fn, ms, ...args); scheduled.push({ id, ms }); return id }
  globalThis.clearTimeout = (id) => { cleared.add(id); return realClear(id) }
  try {
    const ok = createClassifier({ budgetMs: 60000, callModel: async () => WORK_JSON })
    const r = await ok.classify(BASE_INPUT)
    assert.equal(r.source, 'model')
    const okTimer = scheduled.find((x) => x.ms === 60000)
    assert.ok(okTimer, '成功路径也应创建过预算计时器')
    assert.equal(cleared.has(okTimer.id), true, '成功路径必须 clearTimeout')
    const slow = createClassifier({ budgetMs: 15, callModel: () => new Promise(() => {}) })
    const r2 = await slow.classify(BASE_INPUT)
    assert.equal(r2.source, 'default')
    const slowTimer = scheduled.find((x) => x.ms === 15)
    assert.ok(slowTimer)
    assert.equal(cleared.has(slowTimer.id), true, '超时路径也必须清理计时器引用')
  } finally {
    globalThis.setTimeout = realSet
    globalThis.clearTimeout = realClear
  }
})

// ---------- classifyUtterance ----------

test('classifyUtterance：规则命中优先且原样返回，不调 classifier', async () => {
  const verdict = { route: 'stop', confidence: 1, source: 'rule', level: 'L3', why: '句首停词', latencyMs: 0 }
  let called = 0
  const classifier = { classify: async () => { called++; return { route: 'talk', confidence: 1, source: 'model', why: '明显寒暄', latencyMs: 1 } } }
  const r = await classifyUtterance({ ...BASE_INPUT, text: '停', rules: () => verdict, classifier })
  assert.equal(r, verdict, '规则结果应原样返回（同一对象）')
  assert.equal(called, 0, '规则命中不得调 classifier')
  const r2 = await classifyUtterance({ ...BASE_INPUT, text: '停', classifier })
  assert.equal(r2.route, 'stop')
  assert.equal(r2.level, 'L3')
  assert.equal(r2.source, 'rule')
  assert.equal(called, 0, '默认 gate 判 stop，不调 classifier')
  const r3 = await classifyUtterance({ ...BASE_INPUT, text: '继续把 summary 命令补完', classifier })
  assert.equal(r3.route, 'work')
  assert.equal(r3.source, 'rule')
  assert.equal(called, 0)
})

test('classifyUtterance：规则 null + 模型成功 → 返回 work/talk（source model）', async () => {
  const classifier = createClassifier({ callModel: async () => WORK_JSON })
  const work = await classifyUtterance({ ...BASE_INPUT, text: '随便说点什么', rules: () => null, classifier })
  assert.equal(work.route, 'work')
  assert.equal(work.source, 'model')
  assert.equal(work.level, 'L1')
  const chat = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: () => null, classifier })
  assert.equal(chat.route, 'talk')
  assert.equal(chat.source, 'model')
  assert.equal(chat.why, '明显寒暄')
  // 自定义 rules 返回 null 时也能用默认 gate
  const custom = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: { classifyByRules: () => null }, classifier })
  assert.equal(custom.route, 'talk')
})

test('classifyUtterance：规则 null + modelEnabled false → default work/L1，不调 classifier', async () => {
  let called = 0
  const classifier = { classify: async () => { called++; return { route: 'talk', confidence: 1, source: 'model', why: '明显寒暄', latencyMs: 1 } } }
  const r = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: () => null, classifier, modelEnabled: false, latencyMs: 12 })
  assert.equal(called, 0, '关闭模型时不得调 classifier')
  assert.deepEqual(r, { route: 'work', confidence: 0, source: 'default', level: 'L1', why: '默认路由', latencyMs: 12 })
  const noClassifier = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: () => null })
  assert.equal(noClassifier.route, 'work')
  assert.equal(noClassifier.source, 'default')
  assert.equal(noClassifier.level, 'L1')
})

test('classifyUtterance：classifier 抛错/同步抛错/低置信默认结果 → 统一 default work/L1 不抛错', async () => {
  const throwsAsync = { classify: async () => { throw new Error('classifier down') } }
  const r1 = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: () => null, classifier: throwsAsync })
  assert.equal(r1.route, 'work')
  assert.equal(r1.source, 'default')
  assert.equal(r1.level, 'L1')
  assert.equal(r1.confidence, 0)
  const throwsSync = { classify: () => { throw new Error('sync') } }
  const r2 = await classifyUtterance({ ...BASE_INPUT, text: '今天天气好吗', rules: () => null, classifier: throwsSync })
  assert.equal(r2.source, 'default')
  const low = createClassifier({ callModel: async () => '{"route":"talk","confidence":0.1,"why":"寒暄"}' })
  const r3 = await classifyUtterance({ ...BASE_INPUT, text: '随便聊聊', rules: () => null, classifier: low })
  assert.equal(r3.route, 'work')
  assert.equal(r3.source, 'default')
  assert.equal(r3.level, 'L1')
  const badClassifier = { classify: async () => ({ route: 'stop', confidence: 1, source: 'rule' }) }
  const r4 = await classifyUtterance({ ...BASE_INPUT, text: '随便聊聊', rules: () => null, classifier: badClassifier })
  assert.equal(r4.route, 'work')
  assert.equal(r4.source, 'default')
  const rulesThrow = await classifyUtterance({ ...BASE_INPUT, text: '停', rules: () => { throw new Error('rules boom') }, classifier: low })
  assert.equal(rulesThrow.route, 'work')
  assert.equal(rulesThrow.source, 'default')
  assert.equal(rulesThrow.level, 'L1')
})

test('M-1：defaultRoute 非 work（talk/note/newtask）时 classify 与 classifyUtterance 一致且无 level', async () => {
  for (const route of ['talk', 'note', 'newtask']) {
    const c = createClassifier({ defaultRoute: route, callModel: async () => '{"route":"work","confidence":0.1,"why":"低置信"}' })
    const direct = await c.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: false })
    assert.equal(direct.route, route)
    assert.equal(direct.source, 'default')
    assert.equal(direct.confidence, 0)
    assert.equal(direct.why, '默认路由')
    assert.equal('level' in direct, false, route + ' 默认结果不应带 level')
    assert.ok(Number.isFinite(direct.latencyMs))
    const unified = await classifyUtterance({ ...BASE_INPUT, text: '随便说点什么', rules: () => null, classifier: c })
    assert.equal(unified.route, route)
    assert.equal(unified.source, 'default')
    assert.equal(unified.confidence, 0)
    assert.equal(unified.why, '默认路由')
    assert.equal('level' in unified, false, route + ' 统一入口不应带 level')
    assert.deepEqual(sortedKeys(unified), ['confidence', 'latencyMs', 'route', 'source', 'why'])
  }
})

test('M-1：defaultRoute=work 按 levelFor 给 L1/L2；非法 defaultRoute 回退 work/L1', async () => {
  const low = async () => '{"route":"talk","confidence":0.1,"why":"低置信"}'
  const cw = createClassifier({ defaultRoute: 'work', callModel: low })
  const thinking = await cw.classify({ ...BASE_INPUT, workPhase: 'thinking', toolRunning: false })
  assert.equal(thinking.route, 'work')
  assert.equal(thinking.level, 'L1')
  const streaming = await cw.classify({ ...BASE_INPUT, workPhase: 'streaming', toolRunning: false })
  assert.equal(streaming.route, 'work')
  assert.equal(streaming.level, 'L2', 'default 路径按 levelFor(work) 计算')
  const unified = await classifyUtterance({ ...BASE_INPUT, text: '随便', rules: () => null, classifier: cw, workPhase: 'streaming', toolRunning: false })
  assert.equal(unified.route, 'work')
  assert.equal(unified.source, 'default')
  assert.equal(unified.level, 'L2')
  for (const bad of ['stop', 'bogus', '', undefined]) {
    const c = createClassifier({ defaultRoute: bad, callModel: low })
    const r = await c.classify(BASE_INPUT)
    assert.equal(r.route, 'work', String(bad))
    assert.equal(r.level, 'L1', String(bad))
  }
})

test('纯/无副作用：不改入参、两次调用独立、不写全局', async () => {
  const input = Object.freeze({ text: '帮我看下这个问题', digest: Object.freeze({ ...DIGEST }), workPhase: 'streaming', toolRunning: false })
  let n = 0
  const c = createClassifier({ now: () => 1000, callModel: async () => { n++; return n === 1 ? '{"route":"talk","confidence":0.8,"why":"寒暄"}' : WORK_JSON } })
  const before = new Set(Object.getOwnPropertyNames(globalThis))
  const a = await c.classify(input)
  const b = await c.classify(input)
  const after = Object.getOwnPropertyNames(globalThis)
  assert.equal(a.route, 'talk')
  assert.equal(b.route, 'work')
  assert.notEqual(a, b, '两次调用返回独立对象')
  assert.equal(input.text, '帮我看下这个问题', '入参未被修改')
  assert.deepEqual(input.digest, DIGEST)
  for (const k of after) assert.ok(before.has(k), '不应新增全局属性: ' + k)
  const frozen = Object.freeze({ ...BASE_INPUT, rules: () => null, classifier: c })
  const r = await classifyUtterance(frozen)
  assert.equal(r.source, 'model')
  assert.equal(frozen.text, BASE_INPUT.text)
  const c2 = createClassifier({ now: () => 1000, callModel: async () => WORK_JSON })
  const r1 = await c2.classify(BASE_INPUT)
  const r2 = await c2.classify(BASE_INPUT)
  assert.deepEqual(r1, r2)
  assert.notEqual(r1, r2)
})
