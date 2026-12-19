# M1-2c 插话 admission 复审（第三轮：定点验证 B-3）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审范围：只验证上轮 blocker **B-3**（`makeUserMessage` 缺宿主必填 `source`，`agent-loop/src/agent.ts:447` 无条件读 `message.source.kind`）；不做全量复审。
- 复审对象（本轮最终定格快照）：
  - `dsh-plugin/lysmor-companion/src/turn/admission.js`：561 行 / 28,551 B，sha256 `c66e493a7a98471f36ea093202ce6c8cfa9a7f885e90e28e4f02c80765b98481`
  - `dsh-plugin/lysmor-companion/tests/admission.test.mjs`：681 行 / 36 用例，sha256 `b1a44a9bf0a6038725d0e47760b29f0eb550d719b76ea5b377314c44db24867e`
- 审查日期：2026-12-17

## 结论

**pass —— B-3 已关闭。** 三处投递（steer / followup / inject）与 REWAKE 消息全部经 `makeUserMessage` 产出，均带 `source: { kind: 'plugin:dsh-lysmor-companion' }`；独立探针 10/10 全绿、零 TypeError；删掉 `source` 的变异负控同时打红探针（9/10 红）与现有测试（21/36 红）；恢复后 `cmp` 逐字节一致、sha 回到 `c66e493a…`，探针与测试重新全绿。

> ⚠️ 过程事实（必须披露）：审查期间另一个会话正在改这两份文件（14:14→14:18 之间 `admission.js` 出现 3 个不同 sha）。本报告只以 **14:18:17 之后稳定 25s 的 `c66e493a…` / `b1a44a9b…`** 为准；期间我抓到并复跑的中途态（`564da3fa…`：`wasAlreadyPending` 加了 `id` 参数但调用点未同步，其自身 36 例中 1 红）**不是最终态、未作为结论**，14:18 被同一会话补齐调用点后转绿。详见 §1。

## 1. 快照与并发修改时间线

| 时刻（本机 +08:00） | admission.js | tests/admission.test.mjs | 观测 |
|---|---|---|---|
| 14:14:12 会话开始 | 557 行 / `6679148502713ae99ddfce85218ad302afe2fc89707226f0483a1c0b8f497418` | 658 行 / `b623c9418368155ea6ce3ba827e261f5ec23716015c13fc0eedebad0a1d0f9ef` | `node --test tests/admission.test.mjs` → **35/35 pass**（符合主控给的 35/35 期望） |
| 14:15:09 | 561 行 / `564da3fa691afb789ffc68895bd14b6b8ef089cae3dbaf5420a5a4d67fe6ee80`（被并发改动） | 14:15:26 变为 681 行 / `b1a44a9b…` | 中间态：`wasAlreadyPending(err, id)` 已加 id 判定，但 5 处调用点仍只传 `err` → 映射失效；探针 P9 红、其 36 例中 1 红。**未作为结论** |
| 14:18:17 | 561 行 / `c66e493a7a98471f36ea093202ce6c8cfa9a7f885e90e28e4f02c80765b98481`（调用点补上 `msg.id`） | `b1a44a9b…` | 25s 内稳定；**探针 10/10、测试 36/36 全绿** —— 本报告定格于此 |
| 14:19:32 | `c66e493a…` 未变 | `b1a44a9b…` 未变 | 变异恢复后复核仍一致 |

两个版本的 `makeUserMessage` 都带 `source`（B-3 在会话开始时就已修好）；并发改动改的是 `wasAlreadyPending` 的 id 判定，不在 B-3 范围内。若后续再改，请重新复核——本报告的证据只对 `c66e493a…` / `b1a44a9b…` 生效。

## 2. B-3 证据一：代码（三处投递 + REWAKE 全部带 `source.kind`）

- `admission.js:98`：`export const MESSAGE_SOURCE_KIND = 'plugin:dsh-lysmor-companion'`（与同仓 `src/index.js:2835` 一致）。
- `admission.js:130-141`：`makeUserMessage` 返回 `{ id, role: 'user', content: [{ type: 'text', text }], source: { kind: MESSAGE_SOURCE_KIND } }`，`source` **每次新建对象**（不共享可变对象）。
- `admission.js:265-270`：`messageFrom(p)` = `makeUserMessage(text, nextId())`；`deliver()` 里 `const msg = action === 'cancel' ? null : messageFrom(p)`（`admission.js:335`），**steer / followup / inject / cancelThenFollowup 的 followup 全部复用这一条 msg**。
- `admission.js:542`：`afterStop` 的补唤醒（REWAKE）单独 `makeUserMessage(text, nextId())` —— 与用户原文无关的固定短语，同样带 `source`。
- `cancel`（stop / L2 前半段）不构造消息，无需 `source`。
- 唯一两条建消息路径就是这两处（`grep -n 'makeUserMessage('` → `:269` 与 `:542`），没有旁路。

## 3. B-3 证据二：测试基线

```text
cd dsh-plugin/lysmor-companion && node --test tests/admission.test.mjs

# 会话开始时（557 行 / b623c941 版）：
# tests 35 / pass 35 / fail 0 / skipped 0 / duration_ms 100.30

# 定格快照（561 行 / c66e493a + b1a44a9b）：
# tests 36 / pass 36 / fail 0 / skipped 0 / duration_ms 97.19
```

用例数 35→36 是并发会话新增了一条定向用例（`tests/admission.test.mjs:377`「already pending 点名的是别的 id → failed；报文没 id 时按语义放行」），不是回归。测试的契约假 agent 现在**强制校验** `source.kind`（`tests/admission.test.mjs:55-58`），缺失即抛，这正是变异负控能红的基础。

## 4. B-3 证据三：独立探针（自写，不复用他们的测试/假 agent）

探针：`.out/rev-m1-2c/probe.mjs`（按主控要求跑完即删；源码见附录，可原样重建）。严格契约假 agent：

- `steer/followup/inject(msg)`：必须是对象、`id` 非空字符串、`role === 'user'`、`content` 为单段 `{type:'text',text}`；然后**无保护读 `m.source.kind`**（复刻 `agent.ts:447`，缺 source 就真 TypeError）；同 id 二次入队按宿主抛 `message "<id>" is already pending`；
- `cancel(cause, options)`：必须是两参且第二参 `keepInbox === true`；
- 汇总断言：全部消息 `source.kind` 非空、`id` 互不相同、绝不等于任何 `utteranceId`、`source` 对象互不共享。

驱动五条路径 + REWAKE，**10 项检查全部通过（exit 0）**：

```text
PASS P1 stop 路径：cancel 两参 keepInbox，零消息、零 TypeError
PASS P2 L2 路径：cancel + followup，消息带 source.kind
PASS P3 note 路径：仅 inject，消息带 source.kind
PASS P4 newtask 路径：仅 followup，消息带 source.kind
PASS P5 steer 路径：仅 steer，消息带 source.kind
PASS P6 REWAKE：afterStop 补唤醒 followup 带 source.kind，文本=REWAKE_MESSAGE
PASS P7 全部消息汇总：id 唯一、不等于 utteranceId、source 都是独立对象
PASS P8 makeUserMessage 直产：含 source.kind/role/content/id 形状
PASS P9 steer 已入队后 wake 抛错 → followup 撞 already pending → queued（不是 failed）
PASS P10 非 already-pending 错误不被吞：followup 抛普通错误 → failed（非 queued）
checks: 10  pass: 10  fail: 0
```

P7 的 5 条消息分别来自 L2-followup / note-inject / newtask-followup / steer / REWAKE，覆盖三处投递与补唤醒；零 TypeError 说明宿主消费端 `message.source.kind` 读到的是合法值。

## 5. B-3 证据四：变异负控（删 `source` → 红；恢复 → 绿 + sha 一致）

对定格快照 `c66e493a…` 做**唯一一组**变异：删除 `makeUserMessage` 里的 `    source: { kind: MESSAGE_SOURCE_KIND },` 一行（其余字节不动）。

| 项 | 值 |
|---|---|
| 变异前 sha | `c66e493a7a98471f36ea093202ce6c8cfa9a7f885e90e28e4f02c80765b98481` |
| 变异后 sha | `406750075941913d17136c5ccb08ec947cf3ff22e97b1a5610f9e9299d127a09` |
| 探针（变异后） | **红**：`checks: 10  pass: 1  fail: 9`，`probe_exit=1`；P2–P10 全部因缺 `source.kind` 失败（P6 直接报 `Cannot read properties of undefined (reading 'kind')`） |
| 现有测试（变异后） | **红**：`tests 36 / pass 15 / fail 21` |
| 恢复方式 | `cp` 回变异前备份 → `cmp` 与备份逐字节一致 |
| 恢复后 sha | `c66e493a7a98471f36ea093202ce6c8cfa9a7f885e90e28e4f02c80765b98481`（= 变异前） |
| 恢复后复跑 | 探针 `checks: 10 pass: 10 fail: 0`；测试 `tests 36 / pass 36 / fail 0` |

（并发期间对中途态 `564da3fa…` 也跑过一次同型变异，同样红：探针 1 pass/9 fail、测试 22 fail；每次变异后都恢复并校验 sha。）

结论：这组负控证明「`source` 存在」是被探针与测试**承重**的断言，不是空跑；B-3 的修复可被机械证伪。

## 6. 顺带确认：「already pending → queued」映射存在且不吞其他错误

读代码（定格快照）：

- **映射存在**：`admission.js:309-319` `wasAlreadyPending(err, id)` —— 先要求报文匹配 `/is already pending/i`，再要求报文引号里点名的 id **就是本条消息的 id**；报文不带引号 id 时按语义放行。`admission.js:321-327` `queuedAlready()`：`st.alreadyPending++`、记幂等键、`st.admitted++`，返回 `{ result: 'queued', queued: true }`，**不带 `delivery`**（queued 是五态之一）。
- 5 处调用点（`:340`、`:346`、`:387`、`:402`、`:414`）在定格快照里全部传 `msg.id`（这是 14:18 并发会话补齐的；14:15 那版漏传导致映射失效，已修）。
- **不吞其他错误**：`steer` 的普通错误走 followup 回退；`followup`/`inject` 的普通错误返回 `failed`（`delivery:'failed'`、`error` 原样、`alreadyPending` / `admitted` 不增）；点名为**别的消息** id 时不冒领、照旧 failed。

测试证据（各 1 条）：`tests/admission.test.mjs:337` 覆盖真实「先入队后 wake 抛错 → already pending → queued、不重复入队」；`:377` 覆盖「点名别的 id → failed」与「报文无 id → queued」；我另在探针 P9/P10 独立复核（全绿）。

残余低风险（不阻塞）：若某个无关错误文案恰好是 `message is already pending`（不带引号 id），会被当成「我们自己已入队」。宿主真值 `inbox.ts:54` 固定带引号 id，实际不可达；记录备查。

## 7. 过程约束核对

- 未改 `src/`、`tests/` 的最终状态：变异唯一一次，恢复后 `cmp` 与备份一致、sha 回到 `c66e493a…`；`tests/admission.test.mjs` 全程未被我改动（sha `b1a44a9b…`）。
- 未提交 git。
- 探针按主控要求跑完即删（`.out/rev-m1-2c/` 整个目录清理），源码留在本报告附录，可原样重建复跑。
- 未重跑全量测试（主控只要求 `tests/admission.test.mjs`）。

## 8. 残余与提请注意

1. **并发改动**：审查期间 `src/turn/admission.js` 与 `tests/admission.test.mjs` 被另一会话改动三次。本结论钉在 `c66e493a…` / `b1a44a9b…`；若此后文件再变，需重新复核（尤其 `wasAlreadyPending` 的调用点传参）。
2. **B-3 之外的附带变化**：并发会话顺带把 `wasAlreadyPending` 收紧为「id 必须匹配」（并补了用例 `:377`），属于对 §「不吞其他错误」的加强，不是 B-3 的返工；其自身也经历了一次「调用点没跟上」的中途红，已自愈。
3. `source.kind` 目前固定为 `plugin:dsh-lysmor-companion`；设计文档 interjection:703 另提到 `/talk-note` 变体，本模块尚未区分。当前与同仓 `src/index.js:2835` 一致，不阻塞 B-3。
4. 上轮报告的其余残余（M-4 的 L2 只看 `toolRunning`、`downgrades` 无独立计数、`afterStop` 判定顺序、`nowAt` 时钟回落等）本轮未复查，状态未知。

## 附录：独立探针源码（`.out/rev-m1-2c/probe.mjs`，探针文件已按约定删除）

```js
// Independent probe for M1-2c review (B-3 closure). Strict host-contract fake agent.
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const SRC = path.resolve(here, '../../dsh-plugin/lysmor-companion/src')
const admMod = await import(pathToFileURL(path.join(SRC, 'turn/admission.js')).href)
const { createAdmission, makeUserMessage, REWAKE_MESSAGE, MESSAGE_SOURCE_KIND } = admMod

const checks = []
function check(name, fn) {
  try { fn(); checks.push({ name, ok: true }); console.log('PASS ' + name) }
  catch (e) { checks.push({ name, ok: false, err: e }); console.log('FAIL ' + name + ' :: ' + (e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : String(e))) }
}

// Strict host MessageBase contract: id/role/content/source. Reads message.source.kind
// exactly like agent-loop/src/agent.ts:447 (unguarded) — a missing source throws a real TypeError.
function makeStrictAgent(hooks = {}) {
  const calls = []
  const messages = []
  const pending = new Set()
  const violations = []
  function validate(method, m) {
    if (typeof m !== 'object' || m === null) { violations.push(method + ': msg must be object'); throw new TypeError(method + ': msg must be object') }
    if (typeof m.id !== 'string' || !m.id) { violations.push(method + ': id must be non-empty string'); throw new TypeError(method + ': id must be non-empty string') }
    if (m.role !== 'user') { violations.push(method + ': role must be user'); throw new TypeError(method + ': role must be user') }
    if (!Array.isArray(m.content) || m.content.length !== 1) { violations.push(method + ': content must be single-part array'); throw new TypeError(method + ': content shape') }
    const c = m.content[0]
    if (!c || c.type !== 'text' || typeof c.text !== 'string') { violations.push(method + ': content[0] must be {type:text,text}'); throw new TypeError(method + ': content[0] shape') }
    // host step() unconditionally reads message.source.kind
    const kind = m.source.kind
    if (typeof kind !== 'string' || !kind) { violations.push(method + ': source.kind must be non-empty string'); throw new TypeError(method + ': source.kind must be non-empty string') }
    if (pending.has(m.id)) throw new Error('message "' + m.id + '" is already pending')
    if (hooks.consume) hooks.consume(m, kind)
  }
  function deliver(method, m) {
    calls.push({ method, msg: m })
    validate(method, m)
    messages.push(m)
    if (hooks[method]) { const r = hooks[method](m); if (r === 'queued-throw') { pending.add(m.id); throw new Error('wakeDriver sync throw') } }
    pending.add(m.id)
  }
  return {
    calls, messages, pending, violations,
    steer(m) { deliver('steer', m) },
    followup(m) { deliver('followup', m) },
    inject(m) { deliver('inject', m) },
    cancel(cause, opts) { calls.push({ method: 'cancel', cause, opts }); if (!opts || opts.keepInbox !== true) { violations.push('cancel: second arg keepInbox !== true'); throw new TypeError('cancel: keepInbox missing') } },
  }
}

const typeErrors = []
const allMessages = []
const allUtterances = []
let globalIdCounter = 0 // shared across all instances: ids must stay unique within one host queue

function makeAdm(agent, extra = {}) {
  return createAdmission({ agent, now: () => 0, newId: () => 'probe-id-' + (++globalIdCounter), ...extra })
}

check('P1 stop 路径：cancel 两参 keepInbox，零消息、零 TypeError', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-stop', route: 'stop', level: 'L1', text: '停' })
  if (r.result !== 'started') throw new Error('result=' + r.result)
  if (agent.calls.length !== 1 || agent.calls[0].method !== 'cancel') throw new Error('calls=' + JSON.stringify(agent.calls.map(c => c.method)))
  if (agent.violations.length) throw new Error('violations=' + agent.violations.join('; '))
  allUtterances.push('u-stop')
})

check('P2 L2 路径：cancel + followup，消息带 source.kind', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-l2', route: 'work', level: 'L2', toolRunning: false, text: '改成 B' })
  if (r.result !== 'started') throw new Error('result=' + r.result)
  if (agent.calls.map(c => c.method).join(',') !== 'cancel,followup') throw new Error('calls=' + agent.calls.map(c => c.method))
  if (agent.messages.length !== 1 || agent.messages[0].content[0].text !== '改成 B') throw new Error('msg text mismatch')
  if (agent.messages[0].source.kind !== MESSAGE_SOURCE_KIND) throw new Error('source.kind=' + JSON.stringify(agent.messages[0].source))
  allMessages.push(...agent.messages); allUtterances.push('u-l2')
})

check('P3 note 路径：仅 inject，消息带 source.kind', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-note', route: 'note', text: '我更喜欢短一点' })
  if (r.result !== 'steered') throw new Error('result=' + r.result)
  if (agent.calls.map(c => c.method).join(',') !== 'inject') throw new Error('calls=' + agent.calls.map(c => c.method))
  if (agent.messages.length !== 1 || agent.messages[0].source.kind !== MESSAGE_SOURCE_KIND) throw new Error('missing source.kind')
  allMessages.push(...agent.messages); allUtterances.push('u-note')
})

check('P4 newtask 路径：仅 followup，消息带 source.kind', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-new', route: 'newtask', text: '顺便列个清单' })
  if (r.result !== 'queued') throw new Error('result=' + r.result)
  if (agent.calls.map(c => c.method).join(',') !== 'followup') throw new Error('calls=' + agent.calls.map(c => c.method))
  if (agent.messages.length !== 1 || agent.messages[0].source.kind !== MESSAGE_SOURCE_KIND) throw new Error('missing source.kind')
  allMessages.push(...agent.messages); allUtterances.push('u-new')
})

check('P5 steer 路径：仅 steer，消息带 source.kind', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-steer', route: 'work', level: 'L1', text: '别用缓存' })
  if (r.result !== 'steered') throw new Error('result=' + r.result)
  if (agent.calls.map(c => c.method).join(',') !== 'steer') throw new Error('calls=' + agent.calls.map(c => c.method))
  if (agent.messages.length !== 1 || agent.messages[0].source.kind !== MESSAGE_SOURCE_KIND) throw new Error('missing source.kind')
  allMessages.push(...agent.messages); allUtterances.push('u-steer')
})

check('P6 REWAKE：afterStop 补唤醒 followup 带 source.kind，文本=REWAKE_MESSAGE', () => {
  const agent = makeStrictAgent()
  const adm = makeAdm(agent)
  const r = adm.afterStop({ session: 's1', turn: 7, inbox: { nextStep: 1, nextTurn: 0 } })
  if (r.rewoke !== true) throw new Error('rewoke=' + JSON.stringify(r))
  if (agent.calls.map(c => c.method).join(',') !== 'followup') throw new Error('calls=' + agent.calls.map(c => c.method))
  const m = agent.messages[0]
  if (m.content[0].text !== REWAKE_MESSAGE) throw new Error('rewake text mismatch')
  if (m.source.kind !== MESSAGE_SOURCE_KIND) throw new Error('missing source.kind')
  allMessages.push(...agent.messages); allUtterances.push('--')
})

// Aggregate: ids unique across all paths, never equal an utteranceId, source objects distinct
check('P7 全部消息汇总：id 唯一、不等于 utteranceId、source 都是独立对象', () => {
  const ids = allMessages.map(m => m.id)
  if (new Set(ids).size !== ids.length) throw new Error('duplicate ids: ' + JSON.stringify(ids))
  for (const m of allMessages) for (const u of allUtterances) if (m.id === u) throw new Error('id equals utteranceId: ' + m.id)
  const sources = new Set(allMessages.map(m => m.source))
  if (sources.size !== allMessages.length) throw new Error('source object shared between messages')
  for (const m of allMessages) {
    if (typeof m.source.kind !== 'string' || !m.source.kind) throw new Error('bad source.kind on ' + m.id)
    // simulate host consumption at agent.ts:447 + model-selection.ts:167
    if (m.source.kind === 'runtime-context') throw new Error('unexpected runtime-context')
    if ('form' in m.source) throw new Error('unexpected form')
  }
  if (allMessages.length !== 5) throw new Error('expected 5 delivered messages, got ' + allMessages.length)
})

check('P8 makeUserMessage 直产：含 source.kind/role/content/id 形状', () => {
  const m = makeUserMessage('你好', 'fixed-id')
  if (m.id !== 'fixed-id') throw new Error('id=' + m.id)
  if (m.role !== 'user') throw new Error('role=' + m.role)
  if (!Array.isArray(m.content) || m.content[0].type !== 'text' || m.content[0].text !== '你好') throw new Error('content shape')
  if (!m.source || typeof m.source.kind !== 'string' || !m.source.kind) throw new Error('source missing: ' + JSON.stringify(m))
})

// already-pending mapping sanity: exists, and does not swallow other errors
check('P9 steer 已入队后 wake 抛错 → followup 撞 already pending → queued（不是 failed）', () => {
  const agent = makeStrictAgent({ steer() { return 'queued-throw' } })
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-q', route: 'work', text: '改成 B' })
  if (r.result !== 'queued') throw new Error('result=' + r.result + ' ' + JSON.stringify(r))
  if (r.queued !== true) throw new Error('queued flag missing')
  if (r.delivery !== undefined) throw new Error('queued should not carry delivery')
  if (adm.stats().alreadyPending !== 1) throw new Error('alreadyPending=' + adm.stats().alreadyPending)
  if (agent.calls.map(c => c.method).join(',') !== 'steer,followup') throw new Error('calls=' + agent.calls.map(c => c.method))
  if (agent.calls[0].msg.id !== agent.calls[1].msg.id) throw new Error('fallback must reuse same msg id')
})

check('P10 非 already-pending 错误不被吞：followup 抛普通错误 → failed（非 queued）', () => {
  const errors = []
  const agent = makeStrictAgent({ steer() { throw new Error('session destroyed') }, followup() { throw new Error('boom-other') } })
  const adm = makeAdm(agent)
  const r = adm.admit({ utteranceId: 'u-f', route: 'work', text: '改成 B' })
  if (r.result !== 'failed') throw new Error('result=' + r.result)
  if (r.delivery !== 'failed') throw new Error('delivery=' + r.delivery)
  if (!r.error || r.error.message !== 'boom-other') throw new Error('error=' + JSON.stringify(r.error))
  if (r.queued) throw new Error('must not be flagged queued')
  if (adm.stats().alreadyPending !== 0) throw new Error('alreadyPending=' + adm.stats().alreadyPending)
  if (adm.stats().admitted !== 0) throw new Error('admitted=' + adm.stats().admitted)
})

const failed = checks.filter(c => !c.ok)
console.log('checks: ' + checks.length + '  pass: ' + (checks.length - failed.length) + '  fail: ' + failed.length)
if (failed.length) {
  for (const f of failed) console.log('FAILED: ' + f.name + ' :: ' + (f.err && f.err.message ? f.err.message : f.err))
  process.exit(1)
}
process.exit(0)
```
