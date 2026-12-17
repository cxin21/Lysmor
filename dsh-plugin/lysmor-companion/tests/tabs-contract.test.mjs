/** 右侧面板注册契约单测：把真实 src/client.js（浏览器 bundle）载入 vm，用假宿主服务跑真实 exports.apply(ctx)，
 *  断言 v1 原生工作台九模块两阶段注册（sidebarRightTabs.register + slots.register name='sidebar.right.pane.tab' key=id）。
 *  另断言无 iframe / 无内嵌原页面。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const CLIENT = path.resolve(here, '..', 'src', 'client.js')

function loadClientBundle(fetchImpl) {
  const code = fs.readFileSync(CLIENT, 'utf8')
  let def = null
  const sandbox = {
    window: { __ModuleLoader__: { load(d) { def = d } } },
    console: { log() {}, warn() {}, error() {}, info() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    fetch: fetchImpl || (async () => ({ ok: false, status: 0, json: async () => null })),
    URL, TextEncoder, TextDecoder,
  }
  vm.createContext(sandbox)
  vm.runInContext(code, sandbox, { filename: 'client.js' })
  assert.ok(def && typeof def.factory === 'function', 'client bundle 必须通过 window.__ModuleLoader__.load 暴露 factory')
  // R4：模块 id 必须用包名。宿主会把同一 bundle 同时放进聚合批次与独立条目，
  // 若用 `<包名>/client` 会与宿主自动注册键冲突 → duplicate factory registration，整个客户端不初始化。
  // 实测：改为包名后 [data-lysmor-open] 由 0 → 1（见 docs/dsh-native-conversation-redesign.md §2）。
  assert.equal(def.id, 'dsh-lysmor-companion')
  const react = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: 'Fragment',
    useState: (v) => [v, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }),
    useCallback: (f) => f, useMemo: (f) => f(), useReducer: (r, i) => [i, () => {}],
  }
  const requireFn = (name) => {
    if (name === 'react') return react
    throw new Error('unexpected require: ' + name)
  }
  return def.factory(requireFn)
}

function makeClientCtx() {
  const tabs = []
  const slotRegs = []
  const injected = []
  const disposers = []
  const services = {
    slots: {
      inject(name, fn) { injected.push(name); return fn() },
      register(def, component) { slotRegs.push({ def, component }); return () => {} },
    },
    sidebarRightTabs: { register(def) { tabs.push(def); return () => { const i = tabs.indexOf(def); if (i >= 0) tabs.splice(i, 1) } } },
    sidebarRight: { openTab() {} },
    // 会话作用域：侧边栏/按钮都以「她」是否接入本会话为准（bound）。
    uiSession: { adapter: { current: { getSnapshot: () => ({ props: { sessionId: 's-tabs' } }), subscribe: () => () => {} } } },
  }
  const ctx = {
    effect(cb, label) {
      let d
      try { d = cb() } catch (e) { throw new Error('effect failed: ' + label + ': ' + e.message) }
      if (typeof d === 'function') disposers.push(d)
      return () => { try { if (typeof d === 'function') d() } catch (e) { /* ignore */ } }
    },
    inject(names, fn) {
      const scope = { effect: ctx.effect }
      for (const n of names) scope[n] = services[n]
      fn(scope)
    },
    get(name) { return services[name] || null },
  }
  return {
    ctx, tabs, slotRegs, injected,
    dispose() { for (const d of disposers.reverse()) { try { d() } catch { /* ignore */ } } },
  }
}

const EXPECTED = [
  { pane: 'now', label: '此刻' },
  { pane: 'session', label: '会话' },
  { pane: 'persona', label: '人格' },
  { pane: 'life', label: '生命' },
  { pane: 'memory', label: '心迹' },
  { pane: 'home', label: '居所' },
  { pane: 'gallery', label: '创作' },
  { pane: 'companion', label: '相伴' },
  { pane: 'system', label: '系统' },
]

test('client.js 真跑：九模块页签只在「她」接入当前会话时注册（同源 bound，解绑即撤）', async () => {
  const state = { bound: true }
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, bound: state.bound, rational: false }) })
  const bundle = loadClientBundle(fetchImpl)
  const h = makeClientCtx()
  assert.equal(typeof bundle.apply, 'function', 'client 必须导出 apply')
  bundle.apply(h.ctx)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  try {
    await sleep(40)
    assert.equal(h.tabs.length, EXPECTED.length, '接入时应注册全部页签类型，实际 ' + h.tabs.length)
    for (let i = 0; i < EXPECTED.length; i++) {
      const { pane, label } = EXPECTED[i]
      const def = h.tabs[i]
      assert.equal(def.id, 'dsh-lysmor-companion/v1/' + pane)
      assert.equal(def.kind, 'lysmor.v1.' + pane)
      assert.equal(typeof def.title, 'function')
      assert.equal(def.title(), label)
      assert.equal(def.patterns, undefined, '页面类型必须省略 patterns（宿主契约）')
    }
    const paneRegs = h.slotRegs.filter((r) => r.def && r.def.name === 'sidebar.right.pane.tab')
    assert.equal(paneRegs.length, EXPECTED.length, '每个页签类型都要有对应正文注册')
    for (let i = 0; i < EXPECTED.length; i++) {
      assert.equal(paneRegs[i].def.key, h.tabs[i].id, '正文 key 必须等于页签 id')
      assert.equal(typeof paneRegs[i].component, 'function', '正文必须是组件')
    }
    const guides = h.tabs[0].guide
    assert.ok(Array.isArray(guides), '此刻应挂 guide 入口')
    assert.equal(guides.length, 2)
    assert.deepEqual([...guides.map((g) => String(g.id))], ['lysmor-v1-workbench', 'lysmor-v1-session'])
    assert.deepEqual([...guides.map((g) => Number(g.order))], [20, 21])
    for (const g of guides) { assert.equal(typeof g.title, 'function'); assert.equal(typeof g.description, 'function') }
    for (const t of h.tabs.slice(1)) assert.equal(t.guide, undefined, '只有此刻挂 guide')

    // 「她·关」→ 侧边栏页签必须撤下；「她·开」→ 恢复（同源控制，不是静态常驻）
    state.bound = false
    await sleep(2700)
    assert.equal(h.tabs.length, 0, '解绑后侧边栏页签注册必须撤下')
    state.bound = true
    await sleep(2700)
    assert.equal(h.tabs.length, EXPECTED.length, '重新接入后侧边栏页签应恢复')

    const dock = h.slotRegs.filter((r) => r.def && r.def.name === 'conversation.input.left')
    // 输入坞只留「她」一个按钮：理智 / Lysmor 面板 / 语音 全部收进悬停弹窗。
    assert.equal(dock.length, 1, '输入坞只能有「她」一个按钮')
    assert.deepEqual([...dock.map((r) => String(r.def.id))], ['lysmor-her'])
    const reads = h.slotRegs.filter((r) => r.def && r.def.name === 'conversation.chat.assistant-actions')
    assert.equal(reads.length, 0, '「读出来」按钮已删除：assistant-actions 不再注册任何东西（语音走语音对话）')
    assert.equal(h.slotRegs.filter((r) => r.def && r.def.name === 'conversation.composer.dock').length, 0, '朗读/语音按钮不得再挂在输入框下方 dock')
    const overlays = h.slotRegs.filter((r) => r.def && r.def.name === 'shell.overlay')
    assert.equal(overlays.length, 3, 'shell.overlay 应有「她」的悬浮弹窗、视频对话悬浮窗与自动朗读观察者')
    assert.deepEqual([...overlays.map((r) => String(r.def.id))].sort(), ['lysmor-her-popup', 'lysmor-her-video', 'lysmor-voice-watch'])
    for (const o of overlays) assert.equal(typeof o.component, 'function')
  } finally { h.dispose() }
})

test('client.js 源码契约标记：两阶段注册与 kind 命名规则都在', () => {
  const src = fs.readFileSync(CLIENT, 'utf8')
  for (const marker of [
    'sidebarRightTabs.register',
    "name: 'sidebar.right.pane.tab'",
    'key: def.id',
    "ctx.inject(['slots', 'sidebarRightTabs']",
    'useBound',
  ]) assert.ok(src.includes(marker), 'client.js 缺契约标记：' + marker)
  assert.match(src, /lysmor\.v1/, '源码应体现 v1 kind 命名规则')
})

test('client.js 零 iframe、零内嵌原页面：不存在 iframe 元素与远程页面 URL', () => {
  const src = fs.readFileSync(CLIENT, 'utf8')
  assert.equal(/jsx\(\s*['"]iframe['"]/.test(src), false, '不得渲染 iframe 元素')
  assert.equal(/createElement\(\s*['"]iframe['"]/.test(src), false, '不得 createElement iframe')
  assert.equal(/\bsrc\s*:\s*['"]https?:\/\//.test(src), false, '不得用远程页面 URL 作为资源 src')
  assert.equal(/<(iframe|frame)\b/i.test(src), false, '源码不得含 iframe/frame 标签')
  // OBS 地址只作为文本说明展示，不作为嵌入资源；figure-frame / dress 等原页面不得出现
  for (const remote of ['figure-frame.html', 'dress.html']) {
    assert.equal(src.includes(remote), false, 'client 不应指向原页面：' + remote)
  }
  assert.equal(/[^-]pet\.html/.test(src), false, 'client 不应指向 pet.html 原页面')
  assert.equal(src.includes('room3d'), false, 'client 不应出现旧 room3d 页签')
  // 桌宠模块已整体移除：客户端不得再引用 petweb / 9455 / 旧桌宠页面
  for (const gone of ['9455', 'petweb', 'obs-pet.html', 'PetPanel', 'ObsPanel']) {
    assert.equal(src.includes(gone), false, 'client 不应残留桌宠模块引用：' + gone)
  }
})
