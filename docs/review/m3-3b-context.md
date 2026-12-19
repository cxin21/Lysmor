# M3-3 返修复审：上下文分层预算与装配（context/budget.js + context/assembler.js）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m3-3b（复审）
- 审查时间：2026-12-17
- 上轮报告：[m3-3-context.md](./m3-3-context.md)（needs_revision：H-01 / M-01..M-04）
- 审查对象：
  - [`src/context/budget.js`](../../dsh-plugin/lysmor-companion/src/context/budget.js)（443 行，14,671 字节）
  - [`src/context/assembler.js`](../../dsh-plugin/lysmor-companion/src/context/assembler.js)（726 行，25,475 字节）
  - [`tests/context-assembler.test.mjs`](../../dsh-plugin/lysmor-companion/tests/context-assembler.test.mjs)（42 例，957 行）
  - [`tests/index.js:73`](../../dsh-plugin/lysmor-companion/tests/index.js#L73) 登记行
- 主控 M-01 裁定：预算只约束各段正文（不含标题/换行），标题为固定开销；`chars` 可含标题，另给 `contentChars`。

## 结论

**pass**。

上轮 H-01 与 M-01、M-02、M-03、M-04 均已按要求关闭；既有 L-01 → L-05、L-07 的缓存污染面已关闭，L-06 与 L-07 的「不取消底层任务」仍是上轮遗留 Low，另有少量低风险边界见第 6 节，均不构成返修阻塞。42 个目标用例通过；3 组语义变异均使对应回归用例变红并已逐字节恢复；独立探针 **33/33 检查通过、0 失败、0 unhandledRejection**。全量套件在并行 lane/classifier 改造前的快照上 523/524 通过（1 skip），改造期间两次重跑出现且仅出现 `talk-lane.test.mjs` 的瞬时失败（10 → 5 个），本卡目标用例在同两次全量运行中全部通过，详见 1.2。

## 1. 基线、命令与结果

### 1.1 文件 sha256（审查前；恢复后再次核对完全一致）

| 文件 | sha256（小写） | 备注 |
|---|---|---|
| `src/context/budget.js` | `c352c4d630e6724e1e0091f762b7152ed9b8d320ea51395fbb0ec681dbba48a0` | 443 行，14,671 字节 |
| `src/context/assembler.js` | `0be8ee3ca1c2c9c8a2c4eb5cd5e5fe5bc589dc7ecd59b541ecb128b703c5e58f` | 726 行，25,475 字节 |
| `tests/context-assembler.test.mjs` | `7479e832eeb454a843e138942c370231330bb911d0cb90054309f16d9b42c6a8` | 42 例，957 行 |
| `tests/index.js` | `41914782c24529c89e8b54b23af9706a3c3d32ce447073a5ef68b63e78994b7e` | 第 73 行登记 `import './context-assembler.test.mjs'` |

Node `v22.23.4`，工作目录 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

### 1.2 命令与结果

| 时点 / 命令 | tests | pass | fail | skip | exit | 备注 |
|---|---:|---:|---:|---:|---:|---|
| 审查初始：`node --test tests/context-assembler.test.mjs` | 42 | 42 | 0 | 0 | 0 | 507.85ms；42 例名称/数量与任务一致 |
| 审查初始：`node --test tests/` | 524 | 523 | 0 | 1 | 0 | 38.02s；全量快照含并行会话当时已登记的其它用例，故总数高于上轮 477 |
| 变异恢复校验后：`node --test tests/context-assembler.test.mjs` | 42 | 42 | 0 | 0 | 0 | mutate 脚本内 `POST_RESTORE_TEST` |
| 变异恢复后全量第 1 次：`node --test tests/` | 536 | 525 | 10 | 1 | 1 | 36.29s；**10 个失败全部是 `tests/talk-lane.test.mjs` 新增的「审查回归 …」用例**；同次运行中本卡 42 例全 ok（含 H-01 / M-01..M-04 新用例） |
| 变异恢复后全量第 2 次（复跑）：`node --test tests/` | 536 | 530 | 5 | 1 | 1 | 37.19s；失败收敛为 talk-lane 的 H-3×2 / H-2 / M-1 / M-4 共 5 个；同次运行本卡 42 例仍全 ok |

说明：`tests/talk-lane.test.mjs` 在本次审查期间（19:26）被并行会话改写（本轮新增/调整 12 个用例，文件长度 39,458 字节，sha256 `963229a951427dafb88ea72098685658003525c9eda47f9c1cc10fc463b49d7d`）；两次全量红均为该文件内并行改造的瞬时失败（10→5 表明对方仍在修复），与 `src/context/*` 无关。本卡目标测试、独立探针、变异恢复后复跑均为绿。全量 1 skip 为环境门控集成用例，与上轮相同。

### 1.3 独立探针与变异脚本位置

自写临时脚本均在仓库外（未写入仓库）：

- `C:/Users/Administrator/AppData/Local/Temp/m3-3b-review/probe.mjs`（输出 `probe-output.txt`）：直接 import 两个模块，默认真实 `performance.now()` + 真实 `setTimeout`；**33 个 check 全部 PASS，failed=0，failures=[]，unhandled=[]**（含 1 个低风险观察 check）。
- `C:/Users/Administrator/AppData/Local/Temp/m3-3b-review/extra.mjs`：补齐上轮 L-02/L-06/L-07 与极端 getter/字段形状观察。
- `C:/Users/Administrator/AppData/Local/Temp/m3-3b-review/mutate.mjs`（输出 `mutate-output.txt`、`mutate-result.json`）：实际写源码 → 跑 `node --test tests/context-assembler.test.mjs` → `try/finally` 写回原始 Buffer → 校验 sha256。

## 2. 关闭表（上轮问题逐项）

| 编号 | 上轮问题 | 本轮判定 | 关键证据（详见第 3/5 节） |
|---|---|---|---|
| **H-01** | `stepBudgetMs` 是局部等待而非整步 deadline | **关闭** | [`assembler.js:443-446`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L443-L446) 入口建立 `deadline=startedAt+stepBudgetMs`、`remainingMs()=deadline-readClock()`；L1（477-488）、step≥2 L2（502-519）、prefetch（533-544）、live（581-598）全部只取剩余时间；超时/失效 entry 566-570 与 `invalidatePrefetchEntry` 封闭晚到结果。独立探针默认真实时钟：prefetch 60ms 失败 + live 200ms（budget=100）墙钟 **102.52ms**（另一次 113.38ms，均≤120），live 只在 72.00ms 启动、实际窗口 30.51ms；prefetch 80ms 成功墙钟 **92.36ms**；budget=5ms 分别 **14.57/15.30ms** 快速降级；慢 L1 60ms 也共享 deadline（**108.42ms**）。测试例 31 通过；变异 a 使其唯一变红。 |
| **M-01** | 标题/换行计入预算导致默认满载丢 note、window=572 | **关闭** | [`budget.js:143-148`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L143-L148) 的 `contentTotal` 只累加各段 `bodies` 码点；默认 total 为六段上限之和 1080（252-255），返回 `chars=Array.from(text).length` 与 `contentChars=totalNow()`（320-334）；talk 同理（430-442）。默认满载 L2：60/60/600/120/120/120、`contentChars=1080`、`chars=1117`、note 保留 120 字、dropped 无 `note`；T：400/200/200/600、`contentChars=1400`、`chars=1428`、window 600；total=0 文本与 sections 同步清空。详见 3.1。变异 b 使 note 保留用例变红。 |
| **M-02** | 预取跨 turn 残留、超时晚到仍可命中、FNV 碰撞错配、无 TTL | **关闭** | [`assembler.js:14`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L14) TTL 30s；key `sid|turn|hash`（385）+ `normalizedText` 二次校验（390、526）；[`invalidateOtherTurnPrefetches` 316-323](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L316-L323) 每步作废同会话其它 turn；命中即 delete+consumed（531-532）；`finalizePrefetch` 对 invalidated/过期/被消费条目处理（325-353）；超时在 562-570 作废 entry。探针：turn1 未消费→turn2 source=`live`、hits=0、旧 turn 后续也 live；pending 旧预取被新 turn 作废返回 null；命中一次后再 step1 走 live（recall 2 次）；step 超时晚到 null 且 turn2 用现场结果；TTL 29999ms 命中、30000ms 过期回退 live、30001ms live；碰撞对 `etbq7o67p`/`krfq7o61j` 双向都回退 live。 |
| **M-03** | 召回失败被 turn 缓存不重试、stats 不累计 | **关闭** | [`assembler.js:492-501`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L492-L501) 仅 `cachedTurn.recall.ok === true` 才走 `step-cache`；失败分支不调用 `rememberTurn`（622-628）；成功 live（617-621）与成功 prefetch（550-558）才写入；`recordRecallFailure` 每个失败 step 累加（454-457）。探针：step1 抛错→source=`failed`、`degraded=true`、memory=`记忆暂时读不到`、stats.recallFailed=1/recallCached=0；step2 同 turn source=`live`，采用新结果「重试成功记忆」+ 新 L2「开心」，recall 调用 2 次；step3 source=`step-cache`，recall 仍 2 次，recallCached=1，recallFailed 仍 1；连续失败 3 步+下一 turn 第 4 次→recallFailed=4，每步重试；prefetch 失败+live 失败后 step2 重试成功（recall 3 次）。 |
| **M-04** | elapsedMs 只靠注入 `now`，默认 `()=>0` | **关闭（默认口径）** | [`assembler.js:16-23`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L16-L23) 默认 `realNow()` 优先 `performance.now()`，否则 `Date.now()`；184 行 `clock` 默认 realNow；444/680 用同一时钟算 deadline 与 elapsed。探针默认时钟：慢 30ms recall → wall **44.04ms**、elapsedMs **44.03ms**（差 0.01）；budget=40 挂起→wall **46.16ms**、elapsedMs **46.10ms**；均正且同量级。注入假时钟口径见 3.4 与新-01：冻结 `now=12345` 时 elapsedMs=0 而真实计时仍超时；冻结 now 同时会冻结 deadline（已列为低风险残余，不是默认路径）。 |
| L-01 | FNV32 碰撞错配 | **关闭** | 预取复用/命中与 step 命中都比 `normalizedText`（390/526）；探针碰撞对双向 source=`live`、recall 收到请求文本、结果只含对应 `RECALL:<text>`、hits=0/liveFetches=1。见 3.2。 |
| L-02 | fetchL1 返回 null/非对象被缓存为成功空对象 | **关闭** | [`assembler.js:249-252`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L249-L252) 非对象清理 inflight 并返回 null，不写 l1Cache；失败/拒绝同理（273-276）。extra 探针：第 1 次 null→degraded=true/l1=''；第 2 次数组→degraded=true/l1=''；第 3 次有效→degraded=false、l1 含新人格；fetchL1 共 3 次、l1Refetches=2。既有测试 40 覆盖。 |
| L-03 | recall `{ok:false,error,lines}` 忽略显式失败 | **关闭** | [`assembler.js:134-152`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L134-L152) 先判 `ok===false || error` 再判 lines；探针 7 类失败中 `{ok:false,error:'boom',lines:['仍被采用']}` 和 `{error:'only'}` 都 memory=`记忆暂时读不到`、failed/degraded=true、不含「仍被采用」、stats.recallFailed=1；测试 41 通过。 |
| L-04 | 空召回丢 L2 base memories | **关闭** | [`assembler.js:168-177`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L168-L177)：`hasRecall=false` 时 `base.concat(['没有相关记忆'])`。探针 base=`基础记忆` + recall `{lines:[]}` → memory=`基础记忆\n没有相关记忆`、degraded=false、recallFailed=false、hits 正常；测试 24 通过。 |
| L-05 | total=0/极小/6 非单调、null/'' 清空 | **关闭** | [`budget.js:156-169`](../../dsh-plugin/lysmor-companion/src/context/budget.js#L156-L169) `parseLimit` 把 undefined/null/'' 视作未指定，0 保留为 0；L2 极小 total 探针：1→`生`（保原字）、2/5/6/7/10/12/20 均 `contentChars≤total`、chars 合规、life 非空且在 total=6 为 `生生生生生…`；talk total=6 为 `人人人人人…`；total=0 时 L2/T 的 text=''、chars=0、contentChars=0、所有 sections=''；`total:null`/`''` 与默认结果 deepEqual。测试 30 通过。 |
| L-06 | L2 超时但 recall 快速成功仍整体判 recallFailed 并丢弃成功召回 | **未关闭（残留 Low，不阻塞）** | 本轮未改该策略；extra 探针 budget=40、fetchL2 永挂、recall 立即返回「快速召回」→ wall 41.44ms、recallCalls=1、recallFailed=true、degraded=true、source=`failed`、memory=`记忆暂时读不到`、文本不含「快速召回」、stats.recallFailed=1。上轮即为 Low（「若整步失败策略有意，需说明」）；建议后续明确或保留已成功的 recall。 |
| L-07 | 超时/evict 不取消底层任务；预取晚到影响后续；compaction 事件识别不全 | **部分关闭（残留 Low，不阻塞）** | 缓存污染面已封：extra 探针 live 超时后 80ms 晚到 resolve 的结果不入缓存、下一 turn 只用现场「现场新召回」且不含「迟到live」；evict 后 pending prefetch 晚到 resolve→`pf.promise=null`、之后 step 走 live 失败降级；`isCompactionEvent` 现识别 `data` 字符串、`data.reason`、`payload.reason`（[`assembler.js:66-80`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L66-L80)）；全部探针 unhandledRejection=0。仍不取消底层 `fetchL2/recall`（无 AbortSignal，raceSettled 注释明示），资源/副作用不受控为残留 Low。 |

## 3. 独立探针结果（33 checks / 0 fail）

### 3.1 预算（M-01）

- 常量/冻结：`BUDGETS` 与 `BUDGETS.talk` 值正确且 frozen。
- 默认满载 L2（life/relation 各 200、memories 3×250、其余 200）：
  - sections 长度 `{life:60, relation:60, memory:600, callState:120, note:120, interjection:120}`
  - `contentChars=1080`，`chars=1117`（=1080+标题/括号/换行 37），`chars===charLength(text)`
  - `sections.note` 为 `备×119 + …`（120 码点，单段截断规则保留省略号），文本含完整 `【备注】` 段；`dropped=['life:truncated','relation:truncated','memory:truncated','callState:truncated','note:truncated','interjection:truncated']` 中无 `note` 整段删除项；`truncated=true`。

**关于「正文合计 1100（超 1080）」的口径说明**：六个单段上限之和恰为 60+60+600+120+120+120=1080，经单段上限后公开 API 不可能得到 >1080 的正文合计；因此精确的「1100 超 1080」只能作为**单段原始输入超限**来喂入。探针构造原始正文合计 1100（life60+relation60+memory600+callState120+note140+interjection120），`assembleL2(raw)` 被单段上限把 note 收到 120，结果 `contentChars=1080`、`chars=1117`、note 仍保留、`dropped=['note:truncated']`（单段截断，不是总预算删 note）。总预算裁剪顺序用**正文恰为 1080 的输入 + 显式 total 覆盖**逐档验证如下（默认 total=1080 时 dropped=[]、全部保留）：

| total | contentChars | 各段正文长度（life/rel/mem/call/note/inter） | dropped（纯总预算裁剪顺序） |
|---:|---:|---|---|
| 1080 | 1080 | 60/60/600/120/120/120 | `[]` |
| 1000 | 960 | 60/60/600/120/0/120 | `['note']` |
| 950 | 950 | 60/60/600/110/0/120 | `['note','callState:0.92']` |
| 900 | 900 | 60/60/600/60/0/120 | `['note','callState:0.5']` |
| 800 | 800 | 60/60/600/0/0/80 | `['note','callState','interjection:0.67']` |
| 700 | 120 | 60/60/0/0/0/0 | `['note','callState','interjection','memory']` |
| 250 | 120 | 60/60/0/0/0/0 | `['note','callState','interjection','memory']` |
| 120 | 120 | 60/60/0/0/0/0 | `['note','callState','interjection','memory']` |
| 100 | 100 | 60/40/0/0/0/0 | `['note','callState','interjection','memory','relation:0.67']` |
| 60 | 60 | 60/0/0/0/0/0 | `['note','callState','interjection','memory','relation']` |
| 40 | 40 | 40/0/0/0/0/0 | `['note','callState','interjection','memory','relation','life:truncated']` |
| 20 / 10 / 6 / 1 | 20/10/6/1 | life 依次 20/10/6/1 字 | 同上（life:truncated）；6→`生生生生生…`，1→`生` |
| 0 | 0 | 全 0 | `['note','callState','interjection','memory','relation','life']` |

每档均断言 `contentChars≤total`、`contentChars===sections 码点和`、`chars===charLength(text)`；total>0 时 life 非空，total=0 时 text=''、chars=0、contentChars=0、sections 全空。裁剪顺序严格为 note（整段）→callState（按超出量截或整段删）→interjection→memory（逐条弹）→relation→life：与裁定一致。

- T 满载：persona400/contract200/digest200/window600，`contentChars=1400`，`chars=1428`（标题/换行开销 28），window 正文完整 600，truncated=true。
- total:null/''：L2 与 T 的 sections/contentChars/chars 与未传 total 完全一致；total:0 的 text/chars/contentChars/sections/truncated 边界一致；L2/T 极小 total（0,1,2,5,6,7,10,12,20）全部不破预算且保原字/非空。
- 坏输入 `undefined/null/7/'x'/[]/{memories:null,life:{}}` 不抛；冻结 L2/T 入参 JSON 前后一致、不被修改。

### 3.2 预取、TTL 与碰撞（M-02）

| 场景 | 结果 |
|---|---|
| prefetch turn1「同一句」完成未消费 → assembleStep turn2 step1 | `recallSource='live'`，文本含 `R:同一句`；stats prefetchHits=0/prefetchMisses=1/liveFetches=1；随后回 turn1 step1 也 `live`、hits=0、recallCalls=3 |
| prefetch turn1 pending 80ms → 立刻 assembleStep turn2 | turn2 `live`、文本「现场:同句」不含旧预取；`await pf.promise===null`；旧 turn1 之后也 `live`；hits=0、recallCalls=3 |
| prefetch turn1「一句」→ step1 命中 → 同 turn 再 step1 | 第 1 次 `prefetch`（recallCalls=1、l2Calls=1）；第 2 次 `live`（recallCalls=2、l2Calls=2）；hits=1/misses=1/liveFetches=1 |
| stepBudget=40、prefetch 晚到 80ms；step 等预取超时 | step 墙钟 43.61ms，`failed`/`recallFailed=true`/`degraded=true`；`pf.promise===null`；turn2 走 `live` 得「现场新召回」且不含「晚到的预取」、recallCalls=2、hits=0 |
| TTL 注入 now 从 1000 推进 | 30999ms（+29999）仍 `prefetch` 命中、recallCalls=1；31000ms（恰好 +30s）`live`、recallCalls=2、hits=0/misses=1；31001ms 同样 `live` |
| FNV 碰撞对 | `hashPartialText('etbq7o67p')===hashPartialText('krfq7o61j')==='aaa1f8e4'`，规范化文本不同；A→B 与 B→A 两向：`recallSource='live'`、recallCalls=2、收到序列 [预取文本, 请求文本]、输出只含`RECALL:<请求文本>`、l2 life 为请求文本状态、hits=0/liveFetches=1 |

### 3.3 召回缓存与诚实降级（M-03 / 回归）

- 重试用例（见关闭表 M-03）：step1 failed/degraded、memory=`记忆暂时读不到`；step2 同 turn `live`、degraded=false、含「重试成功记忆」+ L2「开心」；step3 `step-cache`、recallCalls 仍 2、l2Calls 3、stats=`{prefetchMisses:1, liveFetches:2, recallCached:1, recallFailed:1}`。
- 连续失败：同 turn 3 步 + 下一 turn 1 步全部 failed、各得「记忆暂时读不到」，recallCalls=4、stats.recallFailed=4、recallCached=0、liveFetches=4。
- prefetch 失败（pf=null）+ step1 live 失败（recall #1/#2 抛错）→ step2 重试 #3 成功：source live、degraded=false、含「重试三成功」、stats.recallFailed=1、recallCalls=3。
- 诚实降级矩阵：7 类失败（throw / null / undefined / `{ok:false,error}` / `{ok:false,error,lines}` / 空字符串 / `{error:'only'}`）全部 failed/degraded/source=failed、memory 精确「记忆暂时读不到」、不含「没有相关记忆」/「仍被采用」、recallFailed=1；5 类空结果（`{lines:[]}` / `[]` / `{items:[]}` / `{ok:true}` / `{lines:''}`）全部 recallFailed=false/degraded=false/source=live、含「没有相关记忆」不含失败文案、recallFailed=0。base「基础记忆」在空召回时保留；fetchL2 抛错但 recall 成功→degraded=true、recallFailed=false、仍展示召回、不注入失败文案；两者皆抛→degraded=true、recallFailed=true、失败文案。

### 3.4 时钟口径（M-04）

| 场景 | 墙钟 | elapsedMs | 说明 |
|---|---:|---:|---|
| 默认真时钟，recall sleep 30ms | 44.04ms | 44.03ms | 正、差 0.01ms、同量级 |
| 默认真时钟，stepBudget=40，recall 永挂 | 46.16ms | 46.10ms | 超时与 elapsed 同用真实单调时钟 |
| 注入冻结 now=12345，stepBudget=40，recall 永挂 | 44.02ms | 0 | 真实计时器照常超时；elapsed 按注入假时钟=0（口径如此，测试/调用方注入冻结时钟时不能拿 elapsed 验收） |
| 注入推进 now：fetchL2 内 +25 | 0.24ms | 25 | elapsed 跟注入时钟；验证 fake clock 可控口径 |
| **观察**：注入冻结 now=777，stepBudget=60，prefetch 60ms 失败 + live 永挂 | **122.98ms**（另次约 126.69ms） | 0 | deadline 使用同一注入时钟，冻结时剩余时间不减少，live 又拿到完整 60ms；默认 real clock 无此问题，列新-01 |

## 4. 变异负控（真改源码 → 跑目标测试 → 逐字节恢复）

3 组规定变异（a/b/c）全部实做且对应回归用例变红；另做 1 组等价变异对照 c0（不计入 3 组负控）。每次均在 `try/finally` 写回原 Buffer 并校验 `restoredExact=true`；恢复后四文件 sha256 全部与审查前一致，`POST_RESTORE_TEST` 42/42 pass。测试文件与 `tests/index.js` 全程未改（sha 未变）。

| 组 | 变异内容 | 源文件原 sha256 → 变异 sha256 → 恢复 sha256 | 目标测试结果 | 变红用例 |
|---|---|---|---|---|
| **a** | `assembler.js` live 分支 `const rem = remainingMs()` → `const rem = stepBudgetMs`（live 重新拿完整预算，回退 H-01） | assembler: `0be8ee3c…3c5e58f` → `c359b4b196104057b27aaca61f46711390640e8b1f5e6723007347018a048d9b` → `0be8ee3c…3c5e58f` | exit=1；42 tests，41 pass，**1 fail**，0 skip | 「H-01 整步单 deadline：prefetch 慢失败后 live 仅用剩余预算，真实墙钟 ≤ stepBudgetMs+容差」 |
| **b** | `budget.js` `contentTotal` 对每个非空段加回标题+换行固定开销（标题长度映射：life/relation/memory/callState/note 各+5、interjection+7、persona+5、contract/digest+7、window+6，另加非空段间换行；回退 M-01） | budget: `c352c4d6…dbba48a0` → `c469c50210b07b5a6eee907521ba8a722c582279a761d300fd4a6d1bf4381580` → `c352c4d6…dbba48a0` | exit=1；42 tests，37 pass，**5 fail**，0 skip | 含「assembleL2 各段预算：默认满载六段正文 1080 全保留，标题/换行不计入正文预算」（note 保留/默认满载用例）以及 life 极端、talk 满载/裁剪、M-01/L-05 边界共 5 个 |
| **c0（等价对照，不计入负控 3 组）** | 只在 live 失败分支插入 `rememberTurn(..., {ok:false,...})`，**读取仍保留** `cachedTurn.recall.ok===true` | assembler: `0be8ee3c…3c5e58f` → `e02f21c42e07abb494c183676dcf5efdbf4c562b03434bd0f6fbc1ea55837fa7` → `0be8ee3c…3c5e58f` | exit=0；42 tests，42 pass，0 fail | 无（行为等价：失败 entry 写入但消费者拒绝非 ok 缓存，故不构成 M-03 的可判别变异；说明读侧 `ok===true` 守卫同样承重） |
| **c** | 语义回退 M-03（两处 hunk）：live 失败分支写入 `rememberTurn(..., recallState{ok:false})`；同时读取守卫 `cachedTurn.recall && cachedTurn.recall.ok===true` → `cachedTurn.recall`，使后续 step 复用失败缓存不再重试 | assembler: `0be8ee3c…3c5e58f` → `e6c0f6481677ab2baa531e3ec7eedd05e1a4585c9feb9a6986da0786510e528a` → `0be8ee3c…3c5e58f` | exit=1；42 tests，40 pass，**2 fail**，0 skip | 「M-03 召回失败不入 turn 缓存：同 turn 下一步重试成功并采用新结果，recallCached 只计成功复用」「M-03 连续失败不缓存，同 turn 每步重试且 stats.recallFailed 每次累计」 |

说明：规定原文是「召回失败也写入 turn 缓存 → M-03 用例必须红」。单写侧变异 c0 是等价变异（新消费守卫只认 `ok===true`，所以测试保持绿），因此真正判别回归的负控 c 必须同时回退消费侧守卫（还原「失败缓存会被后续 step 消费」的旧语义），结果两个 M-03 用例均准确变红。这不是测试缺口：若只改读侧（允许消费失败缓存）或只改写侧为成功空缓存都会红；c 证明写+读两处守卫不可同时回退。

恢复校验：`RESTORE_VERIFY {"budget":true,"assembler":true,"test":true,"index":true}`；审查结束再次 `Get-FileHash` 四文件与基线一致。

## 5. 回归探针摘要

- **L1 冻结/并发/compaction/旧请求不覆盖**：并发两次 `getL1('s')` 共享 in-flight，fetchL1 仅 1 次，r1/r2 文本一致；再取仍 1 次；`noteCompaction` 重取计 1 次 refetch、`invalidateL1` 再取累计 2；旧 v1 请求挂起→invalidate→v2 先回→v1 晚到：旧调用者得 v1 快照，但缓存与新 `getL1` 始终 v2、fetchL1 共 2 次；`isCompactionEvent` type/reason/data 字符串/data.reason/payload.reason 识别、normal/normalize/null/'compact' 拒绝；`assembleStep({compaction:true})` 重取人格 v2、`l1Refetches=1`。
- **预取命中只召回一次**：prefetch 后 L2/recall 各 1 次；assembleStep 命中 source=`prefetch`、degraded=false、recallFailed=false、命中后 recallCalls 仍 1/l2Calls 仍 1，wall 0.04ms（真实计时）、elapsedMs 0.04ms，文本含「一起去过海边」、状态/备注段完整，hits=1/liveFetches=0，l1/l2 chars===charLength(text)。
- **LRU**：`maxPrefetch:2`，prefetch aa、bb，再 prefetch `' aa '` 返回同一 promise 不重调 recall；加入 cc 淘汰 bb；assemble aa 命中、bb 走 live（文本 r:bb）、cc 命中；recall 调用序列 `['aa','bb','cc','bb']`，stats hits=2/misses=1/liveFetches=1。
- **坏输入不抛**：`createAssembler()` 无 callback：`assembleStep()` 得字符串形状、degraded=true/recallFailed=true；`getL1(null)` 对象；`prefetch()` 有 hash、promise→null；`evict()/stats()` 不抛；坏 step 值（undefined/null/7/'x'/[]/NaN turn/null session/对象 partialText）不抛；`assembleStep` 的 opts getter 抛错被 catch 成降级形状；同步抛错 callback、异步 reject、now 抛错均返回可用形状且 elapsedMs=0（now 抛错时）。极端 getter 见新-03。
- **不修改入参**：冻结 `assembleStep` opts、`prefetch` args、冻结 L2 值（含冻结 memories 对象）、冻结 recall value（含冻结 lines 对象）均正常装配，JSON 快照前后逐字一致，数组顺序未变。
- **unhandledRejection**：超时后晚到 reject/resolve 与 probe 结束等待 260ms 后 `unhandled=[]`（count=0）。
- **额外（extra.mjs）**：L-02、L-06、L-07、极端 getter、`{lines:[{memory:'...'}]}` 结果见关闭表与新问题；unhandled=[]。

## 6. 新问题清单

### Blocker / High / Medium

无。

### Low（均为残余边界/既有问题，不阻塞本卡）

- **新-01（Low，注入时钟口径约束）**：[`assembler.js:444-446`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L444-L446) 的 deadline 与 elapsed 共用 `readClock()`，若调用方显式注入冻结或回退的 `now`，整步预算又退化成分段预算且 elapsedMs=0。探针：冻结 `now:()=>777`、stepBudgetMs=60、prefetch 60ms 失败 + live 永挂 → 墙钟 **122.98ms / 126.69ms**、elapsedMs=0；默认真实时钟则全部达标。头注释已声明「与 elapsedMs 用同一时钟，默认真实单调时钟」，故按约定不算违约；M3-4 接线**不得注入冻结/慢于真实时间的假时钟**，或后续将 deadline 拆成独立单调时钟。建议在接线/设计文档写明。
- **新-02（Low，既有边界）**：`turnCache` 复合键 `sid + '|' + turn`（[`assembler.js:469`](../../dsh-plugin/lysmor-companion/src/context/assembler.js#L469)）在 session/turn 自身含 `|` 时可碰撞：探针先 `{session:'a|1',turn:2,step:1}`（写出 `SID:a|1`），再 `{session:'a',turn:'1|2',step:2}` 命中同一 key `a|1|2` 走 `step-cache`，输出含 `SID:a|1`、recallCalls=1。当前宿主 id 形态通常不含 `|` 故风险低；建议 Map 嵌套（按 sid 再按 turn）或转义分隔符。
- **新-03（Low，既有对抗性输入边界）**：普通坏输入均不抛，但带**抛错 getter** 的对象仍可穿透：`assembleL2({get life(){throw...}})`、`assembleTalkContext({get persona(){throw...}})`、`createAssembler({get now(){throw...}})` / `get fetchL1(){throw...}` 会同步抛出（`assembleStep` 的 opts getter 已被 try/catch 兜住）。不属于正常坏输入契约，不作为阻塞；如需全防御可在外层 try/catch 或复制字段时包一层。
- **新-04（Low，召回条目字段形状不一致）**：`budget.js` 的 `memoryText` 支持 `{memory:'...'}`，但 `assembler.js` 的 `memoryTextOf`（154-166）只读 `text/content/line`；recall 返回 `{lines:[{memory:'MEMORY_FIELD_ONLY'}]}` 时被判「没有相关记忆」且不失败（memory=`没有相关记忆`、文本不含该条、recallFailed=false/degraded=false）。若记忆检索后端会返回 `memory` 字段需统一；否则收紧类型并在契约中写明。

### 遗留（上轮 Low，本轮未新增）

- **L-06**：L2 超时但 recall 成功时仍丢弃成功召回并判 `recallFailed=true`（探针 wall 41.44ms、recallCalls=1、memory=`记忆暂时读不到`、不含「快速召回」）。建议明确产品口径或采用已成功召回。
- **L-07 残留**：晚到结果已不入缓存、不污染后续 turn（探针证实），但底层 `fetchL2/recall` 任务仍不能取消（无 AbortSignal、`raceSettled` 仅放弃等待），属资源/副作用边界；接线层若回调支持取消可补传。

## 7. 约束遵守

- 未修改 `src/`、`tests/`、`docs/` 的其它文件；本报告为唯一新增/修改的仓库内文档。变异期间对 `src/context/budget.js` / `src/context/assembler.js` 的临时写入已在 `finally` 中逐字节恢复，恢复后 sha256 与基线一致，目标测试复跑 42/42。
- 探针/变异脚本与输出均在系统临时目录 `C:/Users/Administrator/AppData/Local/Temp/m3-3b-review/`（仓库外），未写入仓库。
- 未执行任何 `git add/commit`。
- 并行会话的 `tests/talk-lane.test.mjs` 改动仅被观测记录，未触碰、未回退、未归因于本卡。
