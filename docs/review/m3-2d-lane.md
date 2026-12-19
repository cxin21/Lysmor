# M3-2 第四轮返工复审报告：T 线载体探针与运行时 `src/turn/lane.js`
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象：[lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)（1809 行）、[talk-lane.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/talk-lane.test.mjs>)（1261 行，48 例）。
- 上轮报告：[m3-2c-lane.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m3-2c-lane.md>)（needs_revision：R-2 medium、R-1 low；N-1..N-5 已关闭）。
- 审查基线 SHA-256：
  - `src/turn/lane.js`：`67D8ECAD0079672D0DD01074F588EF67CA69EEE84634E2CDCA366B447812E205`（SHA-1：`B825A554BCFAD3E9FB0C9B8B26AACD34E6D24A7D`）
  - `tests/talk-lane.test.mjs`：`0DCBB5F2BCB193E8CC97201E795AE6BE97E3CA064891565F5FFF9EF90EF86832`
- 环境：Windows，Node `v22.23.4`。审查期间未改仓库 `src/`、`tests/`、其它 `docs/`；仅新增本报告；变异负控在仓库外逐字节一致的隔离副本中执行并恢复，未触碰仓库源文件；未提交 git。

## 结论

**pass**。

- **R-2（a/b/c）与 R-1 全部关闭**：指定的异步 `exists`/反查/`claim` 窗口挂断后均返回 `{ok:false,reason:'hungup'}`、不登记已退休/落败 `talkId`、不写映射、不发 `talk/created`；R-1 的 closed 分支不再二次 dispose、不再误报 orphan。
- 专项 48/48 通过；全量 562 例 561 pass / 0 fail / 1 skip（exit 0）；独立探针 257/257 检查通过；指定 R-2a 变异真实打红对应测试并已恢复。
- 未发现新的中/高危问题；仅记录两项低危边界观察（见 §5），均不属于本轮指定关闭项，不阻塞本卡通过。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令/时点 | tests | pass | fail | skipped | exit | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `node --test tests/talk-lane.test.mjs`（基线） | 48 | 48 | 0 | 0 | 0 | duration ≈217ms；48 例全绿 |
| `node --test tests/`（基线） | 562 | 561 | 0 | 1 | 0 | duration ≈36.5s；skip 为既有会话目录用例（未设置 `LYSMOR_SESSION_DIR`）；本卡 48 例在列 |
| `node --test tests/talk-lane.test.mjs`（变异恢复后复跑） | 48 | 48 | 0 | 0 | 0 | exit 0；`lane.js`/测试 SHA 与基线一致 |
| `node --test tests/`（收尾复跑，显式取 `$LASTEXITCODE`） | 562 | 561 | 0 | 1 | 0 | duration ≈36.5s；无瞬时红，无需归因重跑 |

- 并行会话在改 `index.js`/`say.js`/`config.js`，本轮两次全量均 exit 0，未遇到非 lane 瞬时红。
- 全部复审与变异恢复后 `lane.js`、`talk-lane.test.mjs` 的 SHA-256 仍与基线一致。

## 2. 关闭表

| 项 | 上轮问题 | 本轮实现证据 | 判定 | 独立探针结果 |
|---|---|---|---|---|
| **R-2a** | 映射命中后的异步 `exists`（及 `mappedAgain` 同构分支）期间 `hangup` 后 `ensure` 仍成功并复活已退休 `talkId` | [lane.js:1374-1386](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1374-L1386>) 异步 `checkExists` resolve 后在 [1378](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1378>) 复查 `closedSessions.has(session)`，命中直接返回 `{ok:false,reason:'hungup',carrier}`，不 `registerTalk`/不 `reused++`；[lane.js:1311-1322](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1311-L1322>) `mappedAgain` 分支在 [1314](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1314>) 同样复查 | **关闭** | 两侧均用真实挂起 Promise：`ensure` 返回 thenable；挂断返回 `{ok:true,disposed:true}` 且仅 dispose 一次；resolve `true` 后 `ensure` 返回 `{ok:false,reason:'hungup',carrier:'O1'}`、无 `talkSessionId`、`isTalk(talkId)===false`、`talkSessionFor('w1')===null`、mapping 空、无 `talk/created`、`created===0 && reused===0` |
| **R-2b** | `listAllTalkIds`/反查 `exists` 挂起期间 `hangup` 后 `ensure` 返回 `ok:true`、写映射并登记 `t-old` | [lane.js:1289-1306](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1289-L1306>) `ensurePending` 在 `reverseLookup` resolve 后 [1292](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1292>) 复查 closed；复用前再次 `checkExists` 后在 [1295](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1295>) 复查；[lane.js:1094-1144](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1094-L1144>) 反查链路由外层 guard 兜底 | **关闭** | 两路独立挂起：① `listAllTalkIds` 挂起期间挂断，resolve `[{id:'t-old',session:'w1'}]` 后 `ensure` 返回 `ok:false/reason:'hungup'`、`isTalk('t-old')===false`、`talkSessionFor('w1')===null`、mapping 空、fork 0、无 `talk/created`、`created/reused` 均 0；② 反查 `exists('t-old')` 挂起期间挂断，resolve true 后同上，且不写映射（反查内部仅多一次只读 `exists` 查询，无状态副作用） |
| **R-2c** | 异步 `claim` 落败/成功期间 `hangup` 后仍登记 winner 或返回 `ok:true` | [lane.js:1173-1176](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1173-L1176>) `commitCreated` 在 `claimStore` resolve 后、任何分支之前先查 closed，命中走 [hungupCreatedResult](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1160-L1171>)：释放 claim、退休自己的 `talkId`、仅当 hangup 未处置时 dispose；落败分支 [1236](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1236>) 另有 dispose 后 closed 复查 | **关闭** | ① 异步 `claim` resolve `{ok:false,claimed:false,winner:'winner-talk'}` 期间挂断：`ensure` 返回 `ok:false/reason:'hungup'`、无 `talkSessionId`、`isTalk('winner-talk')===false`、`isTalk('talk-1')===false`、mapping 空、无 `talk/created`、`created/reused` 0、自己的临时 T dispose 一次且 claim release 被调用；② 异步 `claim` resolve `true`（成功）期间挂断：同样 `ok:false/reason:'hungup'`、`isTalk('talk-1')===false`、mapping 空、无 `talk/created`、`created/reused` 0、临时 T dispose 一次且 release 被调用、orphans 空；③ 附加：落败后异步 dispose 挂起期间挂断，dispose resolve 后仍返回 hungup、winner 未登记 |
| **R-1** | closed 分支重复 dispose 已由 hangup 成功销毁的 `talkId`，误记 `stats.orphans` | [lane.js:816](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L816>) 新增 `hangupHandledTalkIds`；hangup 在 [1647-1649](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1647-L1649>) 发起 dispose 前登记；no-claim closed 分支在 [1182-1192](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1182-L1192>) 命中该集合时直接返回 `{ok:false,reason:'hungup'}`，不再二次 `dispose`/`noteOrphan` | **关闭** | 异步 persist 挂起 + `dispose` 非幂等（第一次 true 并销毁，第二次会 false）：`hangup('w1')` 返回 `{ok:true,disposed:true}`；persist resolve 后 `ensure` 返回 `ok:false/reason:'hungup'`；`dispose` 调用序列仅 `['talk-1']`（恰好一次）；`stats().orphans` 为 `[]` 且不含 `talk-1`；`isTalk false`、`talkSessionFor null`、mapping 空、无 `talk/created`、created 0。附加异步 dispose 挂起变体：resolve 前后均只发起一次 dispose，orphans 空。 |

## 3. 独立探针结果

审查者自写脚本（仓库外）：`C:/Users/Administrator/AppData/Local/Temp/m3-2d-independent-probe.mjs`，自建 fake adapter/store（未复制测试夹具或断言），直接 import `lane.js`。

- 最终结果：**total=257, pass=257, fail=0, exit=0**。
- **R-2a**：mapped 与 mappedAgain 两分支各 12 项检查全部通过（见关闭表）。
- **R-2b**：`listAllTalkIds` 挂起与反查 `exists` 挂起两路共 25 项检查全部通过。
- **R-2c**：落败、成功、附加异步 dispose 窗口共 37 项检查全部通过。
- **R-1**：同步 dispose 与异步 dispose 两变体共 25 项检查全部通过。
- **回归抽查**：N-3 异步 persist 挂断复查、N-2 `session`/`key` 反查归属与不误收养、B-1 字符串 id/裸 `{id}` 拒绝与 getter 明确证据、H-1 十组坏列表/合法空列表、H-2 运行时 restrict 7 种失败与探针侧 restrict 失败、H-3 同 lane 并发/跨 lane 共享 store/跨 lane 原子 claim、O1–O4 回退与 5 项检查、`decideLane` 路由矩阵、`ask` 四段上下文/`maxTokens`/`budgetMs`/`tool-violation`/`empty`/`timeout`、`hangup` 清理与后续拒绝、热重载复用旧 T，全部通过。
- **附加异步窗口**：探针阶段、`forkSide` 创建阶段、`restrictTools` 阶段分别挂起期间 `hangup`，resolve 后 `ensure` 均返回 `{ok:false,reason:'hungup'}`、不登记、不写映射、无 `talk/created`，且对尚未被 hangup 处置的临时 T dispose 恰好一次。
- 说明：R-2b 的 `listAllTalkIds` 窗口在 resolve 后 `reverseLookup` 会做一次只读 `exists('t-old')`，随后被 `ensurePending` 的 closed 复查阻断；无 mapping 写入、无登记、无事件，不影响判据。

## 4. 变异负控记录

- 为遵守“不改仓库 `src/`”硬约束，变异在仓库外隔离副本执行：`C:/Users/Administrator/AppData/Local/Temp/m3-2d-mut/`，从仓库复制 `src/` 与 `tests/talk-lane.test.mjs`；副本初始 `lane.js` SHA-256 与仓库基线完全一致（`67D8...E205`）。备份/恢复脚本：`C:/Users/Administrator/AppData/Local/Temp/m3-2d-mutate.mjs`。
- 变异内容：删除 [lane.js:1378](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1378>)（即 mapped 分支异步 `checkExists` 之后、`existsRes === false` 之前的 `if (closedSessions.has(session)) return { ok: false, reason: 'hungup', carrier: probe.carrier }` 一行），锚点唯一、命中 1 次。

| 项 | 记录 |
|---|---|
| 基线/副本 SHA-256 | `67d8ecad0079672d0dd01074f588ef67ca69eee84634e2cdca366b447812e205` |
| 变异后副本 SHA-256 | `e871725c9a2b3585c5608ca6442b15eca53f75d7b0b90a1b8cf3b736d8204d49` |
| 变异副本专项测试 | **exit 1；48 tests / 47 pass / 1 fail**；唯一红例：`not ok 45 - 复审回归 R-2a：映射命中后异步 exists 期间 hangup → ensure 拒绝 hungup、不登记已退休 T` |
| 变异副本独立探针 | exit 1；257 项中 4 项红：`ensure ok false`、`ensure reason hungup`、`no talkSessionId in result`、`created/reused 0`（`isTalk` 仍因 `retiredTalkIds` 兜底为 false，但结果仍错返 `ok:true` 与已退休 `talkId`） |
| 恢复结果 | 副本从备份恢复后 SHA-256=`67d8ecad0079672d0dd01074f588ef67ca69eee84634e2cdca366b447812e205`，`restoredEqualsBase=true`；仓库原文件 SHA-256 全程保持基线（`origUnchanged=true`）；恢复后仓库专项复跑 48/48 pass（exit 0） |

- 变异负控成立：去掉 R-2a 的 closed 复查后，对应测试真实变红；恢复后逐字节回到基线。

## 5. 新问题清单

本轮未发现新的中/高危问题；以下两项为低危边界观察，已在仓库外独立探针中复现并记录，不影响 R-2/R-1 关闭结论。

### R-3（low，非阻塞）同步回调重入 `hangup`：claim 成功路径的 `ensure` 仍返回 `ok:true` 与已退休 `talkId`

- 位置：[lane.js:1216-1225](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1216-L1225>) `claim.claimed` 分支。`setMapping` 后 `persistSafe()` 不 await，随后未复查 `closedSessions`、也未检查 `registerTalk(talkId)` 返回 false，继续 `stats.created++`、`talk/created` 与 `ok:true`。
- 触发条件：异步 `persist` 场景不触发（`ensure` 已先返回）；仅当注入的 `persist` 回调在 `ensure` 同步执行期间重入调用 `hangup(session)`。
- 探针证据（`observations.reentrantPersistClaimSuccess`）：`mappingStore.claim=()=>true`，`persist` 首次同步调用 `lane.hangup('w1')`（返回 `{ok:true,disposed:true}`），随后 `ensure` 返回 `{ok:true,carrier:'O1',talkSessionId:'talk-1',session:'w1',reused:false}`；此时 `mappingSize===0`、`isTalk('talk-1')===false`、`talkSessionFor('w1')===null`、`stats.created===1`，事件序列 `['talk/hangup','talk/created']`。
- 影响：重入回调（如 persist 钩子内同步清理）会让调用方拿到已挂断会话的成功结果，并伪发一次 `talk/created`；触发面很窄。
- 建议：`persistSafe()` 后统一复查 `closedSessions.has(session)`（必要时检查 `registerTalk` 返回值），命中则回收并返回 hungup；[lane.js:1298-1301](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1298-L1301>) 复用分支的 `persistSafe()` 后也有相同的未复查形状，可一并收敛。

### R-4（low，非阻塞）首次 dispose 失败时 `hangupHandledTalkIds` 过早登记，closed 分支不重试且不记 orphan

- 位置：[lane.js:1647-1663](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1647-L1663>) hangup 在调用 dispose 前就加入 `hangupHandledTalkIds`；[lane.js:1185-1188](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1185-L1188>) closed 分支只看集合命中即跳过，不再判断首次 dispose 是否成功。
- 探针证据（`observations.r1FailedFirstDispose`）：异步 persist 期间，`dispose` 首次返回 `false`（第二次调用本会返回 `true` 并销毁）→ `hangup('w1')` 返回 `{ok:true,disposed:false}`；persist resolve 后 `ensure` 返回 `{ok:false,reason:'hungup',carrier:'O1'}`，`disposeCalls===1`，`stats().orphans===[]`。即 hangup 已明确报告销毁失败，但后续既不重试也不把该 T 记入 orphans。
- 影响：R-1 指定的“首次 dispose 成功、第二次会返回 false”路径完全正确；仅首次 dispose 失败时存在漏报/不重试。调用方仍可从 `disposed:false` 得知失败。
- 建议：若需覆盖失败侧，可在 hangup 异步/同步 dispose 结果明确失败时允许 closed 分支重试并仅对失败的本次处置 `noteOrphan`（或在 hangup 失败时直接 `noteOrphan`），同时保持首次成功时不二次 dispose；补一条首次 false 的回归。

### 既有低项/非问题观察

- 既有低项未改：N-2 对嵌套对象 `session:{id}` 保守不收养；O4 checks 仍只保留最后候选 O3 的五项；`stats()` 延迟字段仍非枚举；写回豁免与 T 分支接线仍属后续集成卡。
- 另测“旧 lane 异步 persist 挂断后，新 lane 同 store 立即 ensure”：因 `STORE_LOCKS` 按 store/session 串行化，新 lane 等旧 persist resolve 后再创建 `talk-2`，共享映射保留 `w1→talk-2`，未复现映射被旧 closed 分支删除的竞态；不计问题。

## 6. 结论与建议

1. R-2（a/b/c）与 R-1 逐项满足关闭判据，建议本轮 **pass**。
2. R-3/R-4 为低危边界项，可另开跟进或在本卡收尾时顺手补；不改变本轮关闭结论。
