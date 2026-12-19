# M3-3 审查：上下文分层预算与装配（context/budget.js + context/assembler.js）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m3-3
- 审查时间：2026-12-17
- 审查对象：[`budget.js`](../../dsh-plugin/lysmor-companion/src/context/budget.js)（438 行）、[`assembler.js`](../../dsh-plugin/lysmor-companion/src/context/assembler.js)（538 行）、[`context-assembler.test.mjs`](../../dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs)（29 例，612 行）、[`tests/index.js:73`](../../dsh-plugin/lysmor-companion/tests/index.js#L73) 登记行。
- 设计依据：[`2026-12-17-system-refactor.md`](../research/2026-12-17-system-refactor.md) §5.6（956-966 行）、§5.4 第 3/7 条（920、924 行）、§3.5（545-565 行）、F-16/F-19（1097、1100 行）。

## 结论

**needs_revision**。

主体实现与 29 个既有测试成立：纯逻辑、无 IO/宿主依赖、正常路径的分层预算、L1 冻结/compaction 重取、预取命中、只第一步召回、诚实降级都有独立证据；3 组变异全部使对应测试变红，且已逐字节恢复。

需要返修的核心问题只有一条，但直接影响 §5.6 的延迟验收口径：**`stepBudgetMs` 不是整次 `assembleStep` 的总截止时间，而是一次 `raceSettled` 的局部等待时间**。当 `assembleStep` 恰逢一个 pending 的 prefetch、该 prefetch 在 `stepBudgetMs` 内以失败/null 结束时，live 分支会再获得一份完整的 `stepBudgetMs`；独立探针在 `stepBudgetMs=100`、prefetch 约 40ms 失败时实测整步墙钟 **155.65ms**（>100ms），名义 300ms 预算下最坏可接近 600ms，与「prestep_wait_ms p95 ≤300ms」冲突。

另有预算口径（标题/换行计入 total 导致默认满载时整段丢弃 note、T 的 window 只剩 572）、预取跨 turn 复用、失败召回按 turn 缓存不重试、`elapsedMs` 依赖注入时钟等中低风险问题，见下。

## 1. 基线、范围与原始测试

### 1.1 工作树状态与 sha256（审查前）

仓库工作树原本大量未提交/未跟踪改动；M3-3 的两个源码文件与测试文件均为未跟踪新文件（`?? src/context/`、`?? tests/context-assembler.test.mjs`）。审查前 sha256：

| 文件 | sha256（小写） | 备注 |
|---|---|---|
| `src/context/budget.js` | `30699818682146f8746f7b0508f78f39ef4cd2ddd5c782ddc11c716d142e87cd` | 438 行，14,460 字节 |
| `src/context/assembler.js` | `196fccf88c50d38b9718c1c4f709f16a355eedf549f86ace925307d5f92f129d` | 538 行，18,699 字节 |
| `tests/context-assembler.test.mjs` | `a940a0412d166e38a48af9e0f1ebeb66b26bc134f097c6761fd68ea687c9440e` | 29 例 |
| `tests/index.js` | `ddfdda57392eb5abee89860be704b8e937e8660fdef987b215131a139a575d65` | 第 73 行登记 |
| `src/section.js` | `f689f049ff287306114f40f2a1ba6cafa758ea402b85cf33e4e50820c32ff826` | 审查期间未变 |
| `src/index.js` | `552a1598b5b02699f1b923a765b6478892d4ed5f21e62eb676da2ff0ad411949` | 审查期间未变 |

### 1.2 命令与结果

Node `v22.23.4`，工作目录 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令 | tests | pass | fail | skipped | 备注 |
|---|---:|---:|---:|---:|---|
| `node --test tests/context-assembler.test.mjs` | 29 | 29 | 0 | 0 | 审查前与变异恢复后各跑一次，均同结果 |
| `node --test tests/` | 477 | 476 | 0 | 1 | 全量 36.07s；skip 为「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」因未设环境变量。并行会话可能新增用例，此数为本次实测 |

全量入口 [`tests/index.js:73`](../../dsh-plugin/lysmor-companion/tests/index.js#L73) 已登记 `import './context-assembler.test.mjs'`；入口文件顶部注释的 270 例是旧快照，不影响登记。

### 1.3 独立探针

自写临时脚本 `C:/Users/ADMINI~1/AppData/Local/Temp/m3-3-review/probe.mjs`（仓库外，未写入仓库），直接 import 两个模块，注入假回调、假时钟与真实 `performance.now()`/`setTimeout`。共 **137 项检查全过（pass=137 fail=0）**，并记录下列关键数值。探针不是修改既有测试。

## 2. 设计对照表

| 设计条款 | 判定 | 证据/偏差 |
|---|---|---|
| L1 人格+契约 ≤1200 | ✅ | `fitL1({persona:'人'×1500,contract:'约'×800})` → chars=1200、persona 998、contract 200、truncated=true；单独 1500 字 persona 也截到 1200；只 persona/只 contract 及坏输入不抛、不拆代理对 |
| L1 每会话冻结；并发去重；compaction 重取；旧请求不覆盖 | ✅ | 假 `fetchL1` 调用次数：重复 `getL1` 仅 1 次，3 路并发仅 1 次；`invalidateL1`/`noteCompaction` 后重取；v1 请求挂起→invalidate→v2 先回→v1 晚到，缓存仍是 v2，旧调用者只拿到 v1 快照；`l1Refetches` 计数正确 |
| L2 六段预算 60/60/600/120/120/120 | ⚠️ 口径偏差 | 单段正文上限全对（`total:10000` 时 life/relation/memory/callState/note/interjection=60/60/600/120/120/120）；但渲染标题与换行计入总预算，六段正文合计 1080 时渲染长 1117 > 默认 total 1080，默认调用会把 note 整段砍掉，最终 991 字、浪费 89 字额度 |
| L2 裁剪顺序 note→callState→interjection→memory 条数→relation→life | ✅ | `total:250/60` 与逐档 `1116/990/800/700/400/250/60` 探针证实顺序与 `dropped` 顺序（需排除初始单段超限记的 `memory:truncated`） |
| life 永不砍到 0（含极端小 total） | ⚠️ 边界 | total≥1 时 `sections.life` 码点数 >0；但 total=1 只有 `…`（无原字），total=6 变成 `【状态】\n…`（原「生」全丢），total=5 反而能保留 4 个「生」；total=0 渲染 text 为空但 sections.life 仍留 60 字，口径不一致 |
| T 四段 ≤400/≤200/≤200/≤600，总 ≤1400，窗口最近 6 条 | ⚠️ 口径偏差 | 默认满载输出 chars=1400，persona400/contract200/digest200/window**572**；标题+3 个分隔符共 28 字挤占 window，600 的 window 预算默认无法用满。8 条窗口只取后 6 条正确，单条 700 截到 600 正确 |
| 预取 + 部分文本哈希命中，目标 ≤50ms | ⚠️ 部分符合 | 预热 L1 后命中路径实测墙钟 **0.338ms**，`fetchL2`/`recall` 各只 1 次，`recallSource='prefetch'`；但只比 32bit FNV-1a 哈希，不比较规范文本，独立探针找到真实碰撞并造成错配；`elapsedMs` 依赖注入 `now`，默认 `now=()=>0`；pending prefetch 失败后的 live 会使整步超 `stepBudgetMs` |
| 只第一步召回，2..N 步按 turn 复用 | ✅ 正常路径（失败缓存见问题） | step1 `live` 调 recall 1 次；step2/3 `step-cache` 不调 recall，但 `fetchL2` 每次调用（2/3 步状态更新如「开心」仍进文本）；换 turn 重新召回；不同会话同 turn 号互不污染；缺 step1 缓存的 step2 回退 live |
| 诚实降级：召回失败 vs 空结果 | ✅ 主路径 | recall 抛错/null/undefined/`{ok:false}`/空字符串 → `recallFailed=true`、`degraded=true`、`recallSource='failed'`、记忆段精确为 `记忆暂时读不到`；`lines:[]` 与 `[]` → `没有相关记忆`、degraded=false、recallFailed=false |
| F-16「下次重试」 | ⚠️ | 同 turn 后续 step 复用第一步的失败状态，不重试；下一 turn 才重试恢复（探针验证 rec=1→1→2） |
| F-19 compaction 重注入/每步重建契约 | ✅ | `isCompactionEvent` 识别 type/reason 含 compact；`assembleStep({compaction:true})` 与 `noteCompaction` 重取 L1；T 为纯函数每次调用重建；`event.payload.reason`/`data` 为原始字符串时未识别（低风险） |
| `section.js` 未被改 | ⚠️ 说明 | 本次审查期间 sha 未变；文件 mtime 03:00，早于 M3-3 新文件 18:57-18:59；但工作区相对 HEAD 已有既有改动（`git diff --stat` 23+/5-），只能证明 M3-3 未改，不能宣称相对 HEAD 干净 |
| 无 IO、无外部依赖 | ✅ | `budget.js` 0 import；`assembler.js` 仅 import `./budget.js`，只用 `setTimeout/clearTimeout`，无 fs/net/host |
| 不接线，`src/index.js` 引用为 0 | ✅ | `git grep` 在 `src/`、`lib/` 搜 `context/(assembler|budget)|createAssembler|assembleStep|assembleTalkContext|assembleL2|fitL1` 为 0 命中；`src/index.js` 仍 import `section.js` |
| 无入参修改、坏输入不抛 | ✅（个别语义边界见问题） | 冻结 input/opts/l2/recall 结果不抛不改；坏 input、缺失 callback、同步/异步抛错、opts getter 抛错均不抛；`total:null`/`''` 被 Number 转为 0 清空内容（低） |

## 3. 独立探针结果（137/137 通过预期检查，关键数据）

### 3.1 budget.js

- `BUDGETS` 所有值为 1200/60/60/600/120/120/120 与 talk 1400/400/200/200/600，`Object.isFrozen` 为 true。
- `cutText`：`'😀😀😀😀',2 → '😀…'`（2 码点，无孤立代理项）；`'a😀b😀c😀',5 → 'a😀b😀…'`；max=1 → `…`；0/-3/NaN/Infinity/null → `''`；数字 12345 截到 3 → `'12…'`。
- `fitL1`：小输入原样；1500 persona + 800 contract → `chars=1200`、persona 998、contract 200、truncated；只有 1300 字 contract（persona 空）→ 截成 200，只用 200 额度（策略上先收 contract，记录为观察）。
- L2 单段（total=10000）：`sections` = `{life:60,relation:60,memory:600,callState:120,note:120,interjection:120}`，正文合计 1080，渲染 chars=1117（标题+换行 37），`dropped=['memory:truncated']`。
- **L2 默认 total（不传）满载**：`chars=991`，`sections`=`{life:60,relation:60,memory:600,callState:120,note:0,interjection:120}`，`dropped=['memory:truncated','note']`。默认总预算 1080 被标题/换行挤占；为省 37 字把 120 字的 note 整段丢掉，最终 991 字，89 字未用。

| total | chars | sections: life/relation/memory/callState/note/interjection | dropped（按发生顺序） |
|---:|---:|---|---|
| 1116 | 991 | 60/60/600/120/0/120 | memory:truncated, note |
| 990 | 990 | 60/60/600/119/0/120 | memory:truncated, note, callState:0.99 |
| 800 | 800 | 60/60/600/0/0/55 | memory:truncated, note, callState, interjection:0.46 |
| 700 | 638 | 60/60/501/0/0/0 | memory:truncated, note, callState, interjection, memory:0.67 |
| 400 | 387 | 60/60/250/0/0/0 | memory:truncated, note, callState, interjection, memory:0.33 |
| 250 | 131 | 60/60/0/0/0/0 | memory:truncated, note, callState, interjection, memory |
| 60 | 60 | 55/0/0/0/0/0 | memory:truncated, note, callState, interjection, memory, relation, life:truncated |

说明：`memory:truncated` 是进入总预算裁剪前「第三条记忆 250 字被单段 600 截断」的记录；总预算裁剪顺序看其余项为 note→callState→interjection→memory→relation→life，与 `memory:truncated` 的初始位置无关。

- 部分裁剪：callState 120 字、total=80 → 保留 75 左右并记 `callState:0.63`，chars≤80，truncated=true。
- life 极端预算（输入 life/relation 各 200 字，取 total 0/1/2/3/4/5/6/7/10/12/20/60）：所有值 `chars===Array.from(text).length≤total`；≥1 时 sections.life 码点数>0 且 text 非空；total=0 时 text='' 但 sections.life 仍为 60 字；total=1 sections.life=`…`；total=6 sections.life=`…`、text=`【状态】\n…`（丢失全部原字，非单调）；total≥7 保留标题+`生…`。
- talk 满载默认：chars=1400，sections={persona:400,contract:200,digest:200,window:572}，truncated=true；若传 `total:10000` 则 window 可达 600。`total:100` → persona=95、其余三段空，chars=100。窗口 8 条取后 6 条；单条 700 截到 600；对象 `{role:'user',text:'你好'}` 渲染为 `user：你好`；emoji 截断安全；极端 total=0 时 sections.persona 仍留 200 但 text=''，total=6 同样只剩标题+`…`。
- 冻结入参不被修改、不可枚举的奇怪输入不抛；`assembleL2({life:'平静',total:null})` 与 `total:''` 因 `Number(null)===0` 返回空文本（低风险边界）。

### 3.2 assembler.js

**L1 与失效竞态**

- 同会话重复 `getL1`/`assembleStep` 只调 `fetchL1` 一次；3 路并发 `getL1` 共享同一 promise，`fetchL1` 仅 1 次，首调用 `cached=false`、其余 `cached=true`。
- `noteCompaction('s')` 在第一次 fetch 挂起时触发第二次 fetch；fetch2 先回 v2、fetch1 后回 v1：旧调用者收到 v1，但缓存与新 `getL1` 仍是 v2，`fetchL1` 共 2 次、`l1Refetches=1`。`invalidateL1`/`noteCompaction` 在已缓存后各重取一次，`l1Refetches=2`。
- `fetchL1` 抛错：第一次 `assembleStep` degraded=true、l1.text=''；下一次 step 重试成功（l1Calls=2、l1Refetches=1），失败不被缓存。
- `fetchL1` 返回 null：被当作「有效空对象」缓存，`l1Calls=1`、首次 `degraded=false`、之后 `getL1` `cached=true`，不再重试（问题清单低）。

**预取、哈希与命中**

- 预热 L1 后：`prefetch({session:'s',partialText:' 一起去海边 '})` 调 fetchL2/recall 各 1 次；`assembleStep({partialText:'一起去海边'})` 得 `recallSource='prefetch'`、`recallFailed=false`、`degraded=false`、文本含「一起去过海边」与「【状态】」，l2/text 码点数一致，`stats` 为 hits=1/misses=0/liveFetches=0；实测墙钟 **0.338ms**，注入时钟未推进时 `elapsedMs=0`。
- 同规范化键连续 `prefetch` 返回同一 promise，recall/L2 各 1 次；`'  Hello '` 与 `'hello'` 同 hash；NFKC `'Ａ'` 与 `'a'` 同 hash。
- 不同 partialText（'aa' vs 'bb'）或不同 session（s1 vs s2）：`assembleStep` 走 `live`，recall 收到各自文本，不命中旧预取；旧预取未被消费时，之后同 session 同文本的另一 turn 仍可命中（跨 turn 复用，见问题）。
- 失败预取：L2 抛错或 recall 抛错 → `await pf.promise` 得 null；随后 `assembleStep` 走 live，fetchL2/recall 再调各一次并成功。`prefetchBudgetMs=40`、recall 挂起 → promise 约 46.02ms 返回 null；随后 live 现场召回成功，recCalls=2，misses=1/liveFetches=1；晚 resolve 的底层 promise 未产生 unhandledRejection。
- LRU `maxPrefetch=2`：预取 aa、bb，再次预取 aa（只刷新不重调，promise 相同），再加入 cc → 淘汰 bb；bb 走 live，aa/c 命中预取；recall 调用序列 `['aa','bb','cc','bb']`，stats hits=2/misses=1/liveFetches=1。`stats()` 返回副本，篡改不影响内部。

**召回缓存与降级**

- 正常 step：step1 `live`（recall=1，L2=1）→ step2/3 `step-cache`（recall=1，L2=3；L2 现场值从「平静」变「开心」反映到 step2/3 文本）；换 turn 重新召回（recall=2，L2=4）；不同 session 同 turn 号独立；step2 无 step1 缓存时回退 `live` 并写入缓存。
- 召回失败被缓存：recall 第 1 次抛 `db locked` → step1 failed/degraded/source failed；step2 同 turn `source='step-cache'`、`recallFailed=true`、`degraded=true`、memory=`记忆暂时读不到`、**recall 仍只 1 次**；stats `recallFailed=1`、`recallCached=1`；下一 turn 才重新调用并恢复（第 2 次成功、source live、degraded=false）。
- 错误文案：recall 抛错 / null / undefined / `{ok:false}` / 空字符串 → `recallFailed=true`、`degraded=true`、`source='failed'`、`l2.sections.memory==='记忆暂时读不到'`、文本含该行且不含「没有相关记忆」；`lines=[]` 与 `[]` → `source='live'`、failed=false、degraded=false、memory=`没有相关记忆`，stats recallFailed=0。
- 有基础 memories 时：recall 非空 `['召回记忆']` 会 concat 进 `基础记忆`；recall 为空 `lines:[]` 时只输出「没有相关记忆」，L2 的 `基础记忆` 被丢（见低风险）。recall 条目混合空串/对象可清理为 `A\nB\nC`。
- fetchL2 抛错/null：仍展示成功的 recall 行，`degraded=true`、`recallFailed=false`、source live；两者都失败 → 诚实失败行。step2 L2 抛错：degraded=true，回退用 step1 缓存 L2（如「第一步状态」）和 step-cache recall。

**真实时间预算与超时（performance.now 注入 + 真实 setTimeout）**

| 场景 | 墙钟 | 返回 elapsedMs | 结果 |
|---|---:|---:|---|
| stepBudgetMs=40，recall 永挂 | 44.25~55.96ms | 44.22~55.94ms | 按时返回；degraded/recallFailed/failed；L2 已回的「还在」保留，记忆行「记忆暂时读不到」 |
| stepBudgetMs=300，recall 永挂 | 309.87~310.46ms | 309.83~310.41ms | 约 300ms 返回，不卡死 |
| stepBudgetMs=50，now 冻结返回 12345 | 62.25ms | 0 | 真实 setTimeout 照常超时，但 elapsedMs 用冻结时钟算成 0 |
| stepBudgetMs=50，未注入 now（默认 ()=>0） | 61.60ms | 0 | 同上，默认时钟不测真实耗时 |
| stepBudgetMs=50，L2 永挂、recall 快速成功 | 61.87ms | 61.81ms | 整体按时返回 degraded，但成功召回被丢弃并标 recallFailed=true、记忆「记忆暂时读不到」 |
| **stepBudgetMs=100，先发 prefetch，其 recall 40ms 后失败，step 立即进入 live（live recall 永挂）** | **155.65ms** | **155.64ms** | **超预算；recCalls=2，prefetch 等待 40ms 后用 null 未命中，live 再等满 100ms** |
| stepBudgetMs=30，prefetch 80ms 后才成功 | 33.40ms | — | step 按时失败并缓存 turn1 失败；80ms 后预取完成留在缓存，turn2 step1 以 `prefetch` 命中旧预取「晚到的预取」，degraded=false |

### 3.3 哈希碰撞实证（32bit FNV-1a）

临时脚本对随机 9 字符 ascii 串做生日搜索，在检查到 **9,081** 个串时找到真实碰撞：

- `a = 'etbq7o67p'`，`b = 'krfq7o61j'`，两者 `hashPartialText` 都是 **`aaa1f8e4`**，规范文本不同。
- 同一 session 先 `prefetch(partialText=a)`（fetchL2/recall 返回带 `a` 的结果），再用 `partialText=b` 调 `assembleStep`：返回 `recallSource='prefetch'`、`recallFailed=false`，文本包含 `RECALL:etbq7o67p`、不包含 `RECALL:krfq7o61j`。即不同 partialText 因哈希碰撞发生错配，key 仅 `session|hash`，命中时不校验规范文本。

### 3.4 未改入参/坏输入/清理

- 冻结的 recall 结果、L2 结果、opts 都不被修改，装配正常；`createAssembler()` 无任何回调时 `assembleStep()` 返回字符串形状、`degraded=true`、`recallFailed=true`，不抛；同步抛错/异步拒绝/getter 抛错/奇怪 step 值（0、负、NaN、Infinity、'2'、1.9、null、undefined）都不抛；`prefetch` 异常 opts 返回安全 `{hash,promise:null}`。
- `evict('s')` 清 L1、预取缓存、turn 缓存：之后 `getL1` 重取（l1Calls=2）、step1 预取 miss 走 live、同 turn step2 因无 turn 缓存回 fallback live（rec=2）；`evict(null/123)` 不抛。
- 探针结束 `unhandledRejection` 计数 0。

## 4. 变异负控（真改源码→跑测试→逐字节恢复）

脚本 `C:/Users/ADMINI~1/AppData/Local/Temp/m3-3-review/mutate.mjs`，只改目标源码，每次 `try/finally` 写回原始 Buffer；测试文件与 `tests/index.js` 全程未改。3 组均为手动对 `src/context/*.js` 的真实写入，源码 sha256 变化后再恢复。

| 组 | 变异内容 | 原 sha256 → 变异 sha256 → 恢复 sha256 | `node --test tests/context-assembler.test.mjs` | 变红用例 |
|---|---|---|---|---|
| a | `assembleL2` 裁剪顺序调换：在 note 之前先用 `shrinkToFit('life', ...)` 砍 life | `budget.js`: `30699818…e87cd` → `c316195a…99d5` → `30699818…e87cd` | exit=1；29 tests，27 pass，**2 fail**，0 skip | ①「assembleL2 超总预算裁剪顺序：note → callState → interjection → memory → relation → life」②「assembleL2 life 永不砍到 0（极端预算仍保非空片段且 chars 合规）」 |
| b | 去掉 step>1 复用第一步 recall：`const cachedTurn = stepNo > 1 ? turnCache.get(turnKey) : null` → `null`（每步重新召回） | `assembler.js`: `196fccf8…f129d` → `1dbdd7e870eaae79addd40ab7f9dfddce3ac05eb3806e6a4d911c89cac93736d` → `196fccf8…f129d` | exit=1；29 tests，27 pass，**2 fail**，0 skip | ①「第 2..N 步复用第一步召回（step-cache），L2 每步重建；不同 turn 重新召回」②「stats 返回字段完整且是副本；evict 清理该会话 L1/预取/turn 缓存」 |
| c | 去掉 recall 错误时的诚实行：`buildMemories` 失败分支 `return ['记忆暂时读不到']` → `return []` | `assembler.js`: `196fccf8…f129d` → `93b5b4a5a1b358ccc3700f534a552e9f2e2057dd2687fdca233d8dcbd3c4f405` → `196fccf8…f129d` | exit=1；29 tests，25 pass，**4 fail**，0 skip | ①「现场 fetch 超时：stepBudgetMs 到点返回、degraded/recallFailed 且注入诚实文案」②「recall 抛错 → 记忆段含『记忆暂时读不到』，与空结果区分」③「recall 返回 null/undefined → 同样降级为『记忆暂时读不到』」④「坏输入与内部 callback 缺失/抛错不抛，返回可用形状并 degraded」 |

恢复校验 `RESTORE_VERIFY allExact=true`：`budget.js`、`assembler.js`、`context-assembler.test.mjs`、`tests/index.js` 四个文件恢复后 sha256 与审查前逐字节一致；恢复后复跑目标测试 29/29 pass。a 的变异 sha 完整值：`c316195ab773ca0a32b82910166231e0af8c376265cc195578885772404a99d5`。三组均按预期变红，**无变异缺口**。

## 5. 问题清单

### Blocker

无。

### High

**H-01 `stepBudgetMs` 不是整步总预算；prefetch 失败后 live 再拿一整份预算，整步可接近 2× 预算。**

- 位置：[`assembler.js:347-452`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L347-L452)（对现有预取等待在 374 行，live 等待在 407-413 行；`stepBudgetMs` 定义在 157 行）。
- 复现（独立探针，真实计时）：`stepBudgetMs:100, prefetchBudgetMs:500`；先 `prefetch`（其 recall 约 40ms 后抛错），紧接着 `assembleStep`（live recall 永不返回）。374 行用 `raceSettled([pfEntry.promise],100)` 等 40ms 得 `{ok:true,value:null}`，未 timedOut → 397 行记 miss → 进入 live，407-413 行再开一份 100ms。实测整步墙钟 **155.65ms**（elapsedMs 155.64）。若预取在 99ms 失败/返回 null，live 可再等 100ms，约 200ms；默认 300ms 时最坏接近 **600ms**，超 §5.6「不命中才现场取且预算降到 300ms」及验收「prestep_wait_ms p95 ≤300ms」。
- 影响：交付给用户前的 pre-step 延迟边界失真，且该路径不是纯理论：VAD/首个 preview 发起的 prefetch 若很快失败或返回不可用，紧接着的 pre-step 正好命中这条路径。
- 建议修复：`assembleStep` 入口建立**单调整体 deadline**（预算用真实单调时钟，与用于回报的注入 `now` 解耦或同时保留），每次 race 传 `remaining = deadline - monotonicNow()`；等待 pending prefetch 失败后 live 只能用剩余时间（≤0 则直接返回失败降级）；补回归测试（40ms 失败 prefetch + 永不返回 live + budget=100，整步 <110ms，且 `recallSource='failed'`）。

### Medium

**M-01 L2/T 的总预算把标题与换行计入，但分段上限按正文定义，默认满载时整段 note 被丢、window 只能到 572；测试用 total:10000/期望 572 固化了该口径而未说明。**

- 位置：[`budget.js:131-139`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L131-L139)（标题 `【】\n` 与段间 `\n`）、[`budget.js:238-252`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L238-L252)（默认 total=六段和 1080 且含标题、note 整段删除）、[`budget.js:344-425`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L344-L425)（talk 同理）；[`context-assembler.test.mjs:69-95`](../../dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs#L69-L95) 用 `total:10000` 掩盖默认行为，[`context-assembler.test.mjs:182-198`](../../dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs#L182-L198) 断言 window=572。
- 证据：L2 六段正文都正好在各自上限（合计 1080），渲染 chars=1117（标题/换行 37），默认 total=1080 → 先把 note 整段（120 字）删掉，最终 991 字，89 字闲置；talk 满载 400+200+200+600=1400，标题 28 字使 window 被裁到 572。默认 `assembleStep` 调用 `assembleL2` 正是默认 total，生产路径会触发。
- 影响：表面「每段预算」在默认路径不能同时兑现；note（低优先级但明确给了 120 预算）最先整段消失，且未说明 chars 含标题/换行。对产品行为影响有限（总上限没破），但属于预算契约口径不清，需产品/设计确认并按口径修代码或修文档/测试。
- 建议：明确总预算是否含标题——若含，按渲染宽度重算各段有效上限或在文档/返回中写清；若 1080 是正文预算，默认 total 应加标题/分隔符开销（或提供单独计算），避免 37 字超限把 120 字整段牺牲。补默认 total 满载测试与 T 满载说明。

**M-02 预取缓存只按 `session|FNV32(partialText)` 且无 turn/TTL；已完成的旧预取可跨 turn 复用，step 等待超时后晚完成的预取还会留在缓存供后续 turn 直接命中。**

- 位置：[`assembler.js:284-307`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L284-L307)（key 不含 turn；已有 key 无论是否 settled 都复用旧 promise）、[`assembler.js:370-398`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L370-L398)（step 等预取超时只记失败，不删除条目；runPrefetch 只在自己返回 null 时按 token 删除）。
- 证据：①先 `prefetch('aa')` 不消费，其他文本/session miss 后，下一 turn 同 session `partialText:'aa'` 仍 `recallSource='prefetch'`；②stepBudget=30、prefetch 80ms 完成：turn1 step1 在 33.4ms 超时 `recallSource='failed'`，等 80ms 后 turn1 step2 仍是 `step-cache` 失败，但 turn2 step1 以 `prefetch` 命中并输出 80ms 前的旧召回/L2，degraded=false。
- 影响：旧 L2（生命/关系/通话状态）与旧召回可能在后续 turn 顶替现场数据；同一句话再次出现时 `prefetch()` 命中已 settled 的旧条目也不会刷新。
- 建议：预取 key 绑定当前 turn（或由调用方传 turn/requestId），或在 turn 开始/结束时按会话清理/TTL；命中前比较完整规范化文本；等待超时后若条目仍 pending 标记 detached 并在完成时丢弃或不供下一 turn 使用。

**M-03 召回失败结果按 turn 缓存到 2..N 步，不在本 turn 重试；F-16 的「下次重试」实际只发生在下一 turn，且 `stats.recallFailed` 不累计后续复用失败的 step。**

- 位置：[`assembler.js:347-354`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L347-L354)（cachedTurn 存在即复用其 `recall`，包括 `ok:false`）、[`assembler.js:451`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L451)（失败状态写入 turnCache）；设计 F-16 见 [`2026-12-17-system-refactor.md:1097`](../research/2026-12-17-system-refactor.md#L1097)「下次重试」。
- 证据：recall 第一次 throw、第二次会成功；同 turn step1 `recallFailed=true`（rec=1），step2 `recallSource='step-cache'`、`recallFailed=true`、memory=`记忆暂时读不到`、rec 仍=1，stats `recallFailed=1, recallCached=1`；turn2 才 rec=2 恢复。
- 影响：一次瞬时 DB 锁/超时会让整个工具循环后续所有 step 都丢记忆，直至下一 turn；`prestep_wait_ms` 虽省了，但可用性下降，且与「下次重试」直觉不符。
- 建议：明确产品口径：若只缓存成功的召回，失败时 step≥2 可每步重试（仍受预算约束）或按退避重试；若保持缓存失败，至少在 report/注释/F-16 对齐为「下一 turn 重试」，并考虑 `recallFailed` 对复用失败步计数或新增 `recallFailedSteps`。

**M-04 `elapsedMs` 只由注入的 `now()` 计算，默认 `now=()=>0`；超时由真实 `setTimeout` 控制。用假时钟的既有测试能「证明」命中很快/超时准，却可能与真实墙钟脱节。**

- 位置：[`assembler.js:156-166`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L156-L166)（默认时钟）、[`assembler.js:493-497`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L493-L497)（elapsed 计算）、[`assembler.js:73-109`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L73-L109)（真实 setTimeout）；测试 [`context-assembler.test.mjs:329-351`](../../dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs#L329-L351) 用假时钟 `t+=10` 断言 elapsedMs=10。
- 证据：真实 `setTimeout` 50ms 超时、注入 `now:()=>12345` 时墙钟 62.25ms 但 elapsedMs=0；未注入 now 时墙钟 61.60ms 仍 elapsedMs=0。正常注入 `performance.now` 时 stepBudget=300 墙钟 309.87/310.46ms、elapsedMs 309.83/310.41ms，基线真实计时正常；预热 prefetch 命中墙钟 0.338ms，说明命中本身很快，但现有测试的假时钟证明力有限。
- 影响：M3-4 接线若忘记注入真实时钟，验收指标会全变成 0；且超时与 elapsed 用两套时间源，长阻塞后可能不一致。
- 建议：在模块内部预算路径使用真实单调时钟（`performance.now()`/注入的 monotonic clock 分离于回报 clock），默认不再返回 0；或至少强制/校验注入 `now` 并在接线测试用真实墙钟。

### Low

**L-01 32bit FNV-1a 只校验哈希，碰撞会把 A 文本的预取召回/L2 错配给 B 文本。**

- 位置：[`assembler.js:37-46`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L37-L46)、[`assembler.js:289-291`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L289-L291)、[`assembler.js:369-385`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L369-L385)。真实碰撞 `etbq7o67p` / `krfq7o61j` → 同 hash `aaa1f8e4`，探针证实后者命中前者召回且 `recallFailed=false`。
- 建议：命中时比较完整 `normalizePartialText` 文本（或 key 拼接完整文本/双哈希），仅把哈希当快速索引；碰撞即可安全回退 live。

**L-02 `fetchL1` 返回 null/undefined 被当作成功空对象缓存，`degraded=false` 且之后永不重取。**

- 位置：[`assembler.js:216-233`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L216-L233)（`isObject(raw) ? raw : {}` 后无条件写 cache）、[`assembler.js:239-242`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L239-L242)。探针：l1Calls=1、首步 degraded=false、getL1 cached=true。抛错路径反而正确重试；建议 null/非对象按 failed 处理或至少不写缓存并置 degraded。

**L-03 recall 返回 `{ok:false,error:'boom',lines:['仍被采用']}` 时显式失败被忽略，当作成功采用 lines。**

- 位置：[`assembler.js:112-127`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L112-L127)：先看 `lines` 再看 `ok===false || error`；探针结果 failed=false、degraded=false、memory='仍被采用'。建议优先尊重显式 `ok:false/error`，或规定 lines 与错误互斥。

**L-04 空召回 `lines:[]` 时 `buildMemories` 丢弃 L2 自带 `memories`（只输出「没有相关记忆」）。**

- 位置：[`assembler.js:140-149`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L140-L149)；探针设置 `fetchL2.memories=['基础记忆']`、`recall.lines=[]`，输出 memory 只有「没有相关记忆」，基础记忆不在文本中。若这是有意的「召回首选，空就不注入基础」需在文档/测试说明；否则应保留 base。

**L-05 极端预算的边界口径不一致：L2 total=0 时 text='' 但 sections.life 仍是 60 字；L2 total=6 只剩「【状态】\n…」丢失全部原字（total=5 还有 4 个原字），非单调；talk total=0 同样 sections.persona 留 200 而 text=''；`total:null`/`''` 被数值化为 0 清空全部内容。**

- 位置：[`budget.js:279-309`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L279-L309)、[`budget.js:404-425`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L404-L425)、[`budget.js:240-243`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L240-L243) 与 389-392。既有测试只测 L2 total=10/20，没覆盖 0/1/6。建议至少让 total=6 优先保内容而不是保标题，total=0 返回 sections 与 text 同步（或注明不可保留），并拒绝 null/'' 作为未提供处理。

**L-06 L2 超时时即使 recall 在预算内成功返回，也被整体标记 `recallFailed=true` 并丢弃成功召回，注入「记忆暂时读不到」；该文案对「记忆其实读到了但 L2 超时」不够精确。**

- 位置：[`assembler.js:416-422`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L416-L422)；探针 `stepBudgetMs=50`、fetchL2 永挂、recall 返回 `['快速召回']`：wall 61.87ms，recallFailed=true，source='failed'，memory=`记忆暂时读不到`，文本不含成功召回。建议超时后若 recallRes 已成功则仍采用召回，只对 L2 标降级；或明确这是整步失败策略。

**L-07 超时/evict 不取消底层任务；预取超时会继续跑完并可能影响后续（见 M-02），live 超时后底层 fetchL2/recall 继续执行；虽已正确避免 unhandledRejection，但资源/副作用不受控。另外 `isCompactionEvent` 不识别 `payload.reason` 或 `data` 为字符串的 compact 事件。**

- 位置：[`assembler.js:73-110`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L73-L110)（raceSettled 无 abort/取消）、[`assembler.js:265-282`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L265-L282)（runPrefetch 超时后底层继续）、[`assembler.js:48-58`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L48-L58)（事件形状）。若底层回调支持 AbortSignal 可在接线层传入；至少为晚到结果无效化并排除出缓存并在文档标记。

## 6. 未覆盖与建议

1. **未接线**（按任务要求）：`src/index.js`/`lib` 对两个新模块引用为 0，因此没有真实宿主适配（fetchL1 从 section/persona、L2 从生命/记忆/通话状态、recall 从 memory 检索、真实 turn/step 事件形状、compaction 事件实际字段）验证；`src/index.js` 仍使用旧 `section.js`。M3-4 接线时应补：真实时钟、真实适配失败路径、事件 payload 形状、首步/后续步在 real pre-step hook 中的调用，以及 `p95≤300ms` 的墙钟测量。
2. **既有 29 例未覆盖**：pending prefetch 在 step 内失败后的总预算超限（H-01）；预取跨 turn/超时后晚完成仍进缓存（M-02）；失败召回被同 turn 复用的策略（M-03）；`now` 冻结/缺失与真实 setTimeout 差异（M-04）；`fetchL1` 返回 null、recall `{ok:false,lines}`、`lines:[]` 丢 base、L2 超时但 recall 成功、total=0/1/6、total:null/''、FNV 真实碰撞。建议把其中关键路径补为回归用例，并在变异负控之外加入以上正/负控。
3. **测试口径建议**：现有 prefetch 命中测试用假时钟（`t+=10`）断言 `elapsedMs < 50`，这验证的是注入时钟差值，不是墙钟；若要守 §5.6 的 ≤50ms 目标，建议测试用真实 `performance.now()` 包住 await 并断言真实墙钟（预热 L1 后），同时保留注入时钟单测。
4. **清理与容量**：`turnCache` 按会话只保留最新 turn，但跨会话无容量上限，依赖调用方 `evict`/会话结束；`prefetchCache` 有 LRU 16。`rememberTurn`/`evict` 用 `k.startsWith(sid + '|')` 清理，session id 含 `|` 时 `rememberTurn` 取第一个 `|` 之前的 sid 可能误删其他会话的 turn 缓存，当前宿主 session id 形态下风险低，可顺手用分隔符转义或 Map 嵌套。
5. **可读性/证据**：`dropped` 数组把「单段超限截断」（如初始 `memory:truncated`、`life:truncated`）与「总预算裁剪」（`note`、`callState` 等）混在同一数组且同名重复（life 极端 even 两次 `life:truncated`），测试需过滤才能断言顺序；建议区分 `dropped`/`events` 或附阶段字段，减少报告误读。
6. **总体建议**：先修 H-01（总 deadline），同时由设计/产品拍板 M-01 的标题/换行预算口径；M-02/M-03/M-04 建议在 M3-4 接线前明确策略并补回归，至少不要让验收指标依赖可被冻结的注入时钟。其余 Low 可作为后续加固。

---

审查约束遵守：未改 `src/`、`tests/`、`docs/` 的其他文件（仅新增本报告）；未执行任何 git 提交；变异期间临时写入的两个源码文件已按 sha256 逐字节恢复。
