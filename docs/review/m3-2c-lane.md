# M3-2 第三轮返工复审报告：T 线载体探针与运行时 `src/turn/lane.js`
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象：[lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)（1773 行）、[talk-lane.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/talk-lane.test.mjs>)（1089 行，44 例）。
- 上轮报告：[m3-2b-lane.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m3-2b-lane.md>)（needs_revision：N-1..N-5 新问题；上轮 10 项已关闭）。
- 审查基线 SHA-256：
  - `src/turn/lane.js`：`AA18F0298D5CDB25B926DB3D23AD88800283B5D9451D2AE5F95D9C9669AC9FE5`
  - `tests/talk-lane.test.mjs`：`B6A83DEFA26FD3FD92B7C857F976DDA350AEF3AEF7982D2A50C2F9A22887DE33`
  - `tests/index.js`：`72CF91CDCDA62BDEE5A880E8F4E2701E665EE754AB10D52ED988FE4E4B710AAB`
- 环境：Windows，Node `v22.23.4`。审查期间未改 `src/`、`tests/`、其它 `docs/`；仅临时变异 `lane.js` 用于负控并在 `finally` 中逐字节恢复；未提交 git。

## 结论

**needs_revision**。

- **N-1..N-5 五项全部关闭**：本轮实现逐项满足复审要求；专项 44/44 通过、全量 558 例 557 pass / 0 fail / 1 skip（exit 0）、独立探针 137/137 检查通过、指定变异真实打红 N-3 用例并已恢复。
- **但独立探针发现两项新问题，其中 R-2 为中危**：N-3 只修了无 claim 路径的 `persistSafe()` 窗口；`ensure` 的其它 `await` 窗口（映射命中后的异步 `exists`、`ensurePending` 反查/复用的异步 `exists`、异步 claim 落败分支）在 `hangup` 之后仍会返回 `ok:true`、把已销毁/已退休的 `talkId` 重新登记使 `isTalk` 变真，甚至在挂断后写回映射（R-2）。另外 N-3 的 closed 分支在 hangup 已经 dispose 后再次调用 dispose，造成重复销毁与“成功挂断却误报 orphan”（R-1）。
- 按上轮“新中危即需返工”的口径，R-2 未关闭前不建议 pass；N-1..N-5 关闭表本身全部通过。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令/时点 | tests | pass | fail | skipped | exit | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `node --test tests/talk-lane.test.mjs`（基线） | 44 | 44 | 0 | 0 | 0 | duration ≈190ms；44 例全绿 |
| `node --test tests/`（基线） | 558 | 557 | 0 | 1 | 0 | duration ≈36.5s；skip 为既有会话目录用例（未设置 `LYSMOR_SESSION_DIR`）；本卡 44 例在列 |
| `node --test tests/talk-lane.test.mjs`（变异恢复后复跑） | 44 | 44 | 0 | 0 | 0 | duration ≈188ms；`lane.js` SHA 与基线一致 |

- 全量运行时并行会话在改 `index.js`/`say.js`/`config.js`，本次未遇到瞬时红，全量一次 exit 0，无需重跑归因。
- 基线 `lane.js`、`talk-lane.test.mjs` 在全部复审与变异恢复后 SHA 均与上表一致。

## 2. 关闭表

| 项 | 上轮问题 | 本轮实现证据 | 判定 | 独立探针证据 |
|---|---|---|---|---|
| **N-1** | 直接 `adapter.probe` 返回 `{}`/`{error}` 等无显式判决对象被当五项全过 | [lane.js:148-166](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L148-L166>) `interpretProbeResult` 仅 `true` 或 `{ok:true}` 判过；`{}`、`{error}`、`{ok:1}`、`'true'`、`1` 均 `ok:false`；[lane.js:452-460](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L452-L460>) 五项直接结果齐全时原样落 checks | **关闭** | 5 种坏返回：`probeCarriers` 全为 `carrier:'O4'`、`fallback:true`、5 项 checks 全 `false`；带 forkSide 的 lane 下 `ensure` 返回 `ok:false` 且 fork 0、sessions 0；`true` 与 `{ok:true}` 均 `carrier:'O1'`、`fallback:false`、5 项全 `true` |
| **N-2** | `listAllTalkIds` 的 `session`/`key` 归属字段反查不识别，热重载可能双建 T | [lane.js:668-706](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L668-L706>) `ownerOf` 候选含 `item.session`（非对象）与 `item.key`；[lane.js:1124-1137](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1124-L1137>) `tryAt` 仅收养 `parentSession === session` 且非孤儿/非他人归属/存在性为真 | **关闭** | `[{id:'t-old',session:'w1'}]` 与 `[{id:'t-old',key:'w1'}]`：均 `reused:true`、`talkSessionId:'t-old'`、fork 0、mapping `w1→t-old`、created 0/reused 1；`w2` 归属不误复用并新建 1 个 T；`{id:'t-obj',session:{id:'w1'}}`、`{id:'t-obj',session:{id:'w2'}}`、`session:{}` 均不误匹配（保守不收养、新建）；无主孤儿 `{id:'t-orphan'}` 不复用、新建 1 个 T |
| **N-3** | 无 claim 路径异步 `persist` 期间 hangup 后 ensure 仍成功、重新登记已销毁 T | [lane.js:1156-1188](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1156-L1188>) 无 claim 分支 `setMapping → persistSafe` 后在 [1162-1170](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1162-L1170>) 复查 `closedSessions.has(session)`：已挂断则退休、清映射、尽力 dispose、返回 `{ok:false,reason:'hungup'}`，不 `registerTalk`/不增 created/不发 `talk/created` | **关闭**（指定路径；附新问题 R-1/R-2） | 真实挂起 Promise 的 `persist`：ensure 返回 thenable，persist 未决时 mapping 已为 `w1→fake-2`；期间 `hangup('w1')` 返回 `{ok:true,disposed:true}`；resolve 后 `ensure` 返回 `{ok:false,reason:'hungup',carrier:'O1'}`、`isTalk(talkId)===false`、`talkSessionFor('w1')===null`、mapping 空、无 `talk/created`、created 0、结果不含 `talkSessionId`；persist 正常不挂断：`ensure` 返回 `ok:true,reused:false,talkSessionId:'fake-2'`、mapping 写入、`isTalk true`、`talk/created` 1 次 |
| **N-4** | 运行时缺 `restrictTools` 函数时 `createNew` 直接放行 | [lane.js:1223-1227](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1223-L1227>) 创建前检查 `typeof adapter.restrictTools === 'function'`，缺失直接 `{ok:false,carrier,reason:'restrict-unavailable'}`，在 creator 调用之前返回 | **关闭** | 直接 probe 全过（`probe:()=>true`）下三种缺失：属性不存在、`null`、非函数 `true` 均 `ensure` 返回 `{ok:false,carrier:'O1',reason:'restrict-unavailable'}`；fork 0、sessions 0、mapping 0、`talkSessionFor('w1')===null`、无 `talk/created`、created 0 |
| **N-5** | 并发落败者 dispose 失败被吞，不报告 orphan | [lane.js:1173-1181](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1173-L1181>) 无 claim 落败分支与 [1204-1219](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1204-L1219>) claim 落败分支均在 dispose 失败时 `noteOrphan(talkId)`；[lane.js:1743](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1743>) `stats().orphans` 返回副本 | **关闭** | 无 claim 落败（persist 把 mapping 改写为 `winner-talk`）：dispose 失败 → 复用 `winner-talk`、`stats.orphans` 含落败 `fake-1`；dispose 成功 → `orphans:[]`。claim 落败（`claim` 返回 `{ok:false,winner:'winner-talk'}`）：dispose 失败 → `orphans` 含落败 `fake-1`；成功 → `orphans:[]`。修改 `stats().orphans` 返回值不污染内部状态 |

## 3. 独立探针结果

审查者自写脚本（不在仓库内）：`C:/Users/Administrator/AppData/Local/Temp/m3-2c-independent-probe.mjs`，自建 fake adapter（未复制测试夹具或断言），直接 import `lane.js`。共 **137 项检查全部 PASS（total=137, pass=137, fail=0, exit 0）**；其中既有 N-1..N-5/回归检查全部通过，另有 R-1/R-2 的 OBSERVE 检查记录新问题（见 §5）。

- **N-3**：见关闭表；异步 persist 挂起 + hangup 的 12 项断言全过；正常异步 persist 4 项全过。
- **N-2**：`session`/`key` 复用与 fork 0/mapping/统计；`w2` 与对象形态不误匹配；无主孤儿不复用，全部通过。
- **N-1**：5 种坏返回（`{}`、`{error:'x'}`、`{ok:1}`、`'true'`、`1`）在 `probeCarriers` 与 lane `ensure` 两侧均不通过/不创建；`true`、`{ok:true}` 通过。
- **N-4**：`restrictTools` 不存在/`null`/非函数三种均 `restrict-unavailable` 且零创建/零映射/零事件。
- **N-5**：无 claim 与 claim 落败两条路径的 dispose 失败/成功均正确反映到 `stats.orphans`，且返回副本。
- **B-1**：字符串 id、裸 `{id}` 均被拒（O1/O2 isolation 失败，最终 O4）；仅 getter 返回 `origin:'side'` 的显式证据才通过 O1。
- **H-1**：`listSessions`、`searchSessions` 分别返回 `undefined`/`null`/字符串/数字/`{}` 共 10 组全部拒绝（O4，reason 含 `O1.isolation`）；合法空数组 `[]` 与 `{sessions:[]}` 按上轮关闭口径为“可解析的空列表、未含 T”，isolation 通过（与既有回归用例一致；不是把不可解析空值当成功）。
- **H-2**：运行时 restrict 返回 `false`/`{ok:false}`/`{effective:false}`、同步抛错、异步 reject 共 5 组均 `{ok:false,reason:'restrict-failed'}`，临时 T 被 dispose、mapping 空、无 `talk/created`、created 0；探针侧 restrict 失败拒 O1（O4，reason 含 `O1.restrict`）。
- **H-3**：同 lane 并发 ensure `p1===p2`、fork 1、sessions 1、created 1、两调用同 talkId；跨 lane 共享 Map 并发 fork 1、sessions 1、两 lane created 合计 1；跨 lane 原子 claim：两 lane 都 ok 且同 winner，落败者 dispose 1 次、sessions 1、created 合计 1、reused 合计 1。
- **M-1**：async reinject 返回 `false`/`{ok:false}`/`{effective:false}`/reject 均 `reinjected:false`、`compactionReinjections=0`、reinject 调用 1 次；async `true` 与 sync `true` 均 `reinjected:true`、计数 1（sync 立即返回对象）。
- **O1–O4**：O1 默认五项全过、探针会话清理；O1 fork 抛错 → O2；O1/O2 不可用 → O3 五项全过；全失败 → O4 fallback，reasons 含 O1/O2/O3；`decideLane` talk+O1→T/T、talk+O4→W/W、work 长工具→W/T。
- **ask/hangup/热重载**：`ask` 四段上下文（含 persona/digest/window 与完整契约）、`maxTokens`/`budgetMs` 传递正确、统计与 firstAudio 记录；`toolCalls:1` → `tool-violation` 且不返回正文；空回复 → `empty/degraded`；超时 → `timeout/degraded`；`hangup({session})` dispose、清映射、`isTalk false`、`talkSessionFor null`、`talk/hangup` 1 次、之后 ask/ensure 均 `hungup` 且不再 fork；新 lane 同 mappingStore + exists 真 → `reused:true` 同 talkId、无新 fork/restrict、新 lane created 0/reused 1。
- **OBSERVE（新问题）**：R-1/R-2 的观察结果见 §5。

## 4. 变异负控记录

- 变异脚本（仓库外）：`C:/Users/Administrator/AppData/Local/Temp/m3-2c-mutation.mjs`；原文件备份：`C:/Users/Administrator/AppData/Local/Temp/m3-2c-lane-backup.js`。
- 变异内容：删除 [lane.js:1162-1170](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1162-L1170>) 中无 claim 分支 `persistSafe()` 之后的 `if (closedSessions.has(session)) { ... return {ok:false,reason:'hungup'} }` 整段复查（锚点唯一，命中 1 次），即“去掉 persist 后 closedSessions 复查”。

| 项 | 记录 |
|---|---|
| 基线 SHA-256 | `aa18f0298d5cdb25b926db3d23ad88800283b5d9451d2ae5f95d9c9669ac9fe5` |
| 变异后 SHA-256 | `9efcadfb8724d58342600e442b45d53e648b9cb75846e9f47beab5d7f10c2d31` |
| 专项测试结果 | **exit 1；44 tests / 43 pass / 1 fail**；唯一红例：`not ok 40 - 复审回归 N-3：无 claim 路径异步 persist 期间 hangup → ensure 拒绝 hungup、不登记、不发 talk/created、映射清空` |
| 独立探针结果 | exit 1；137 项中 9 项红：N-3 的 `ok:false`、reason `hungup`、`isTalk false`、无 `talk/created`、created 0、结果不含 `talkSessionId` 共 6 项，加 R-1 相关 3 项（变异后 `ensure` 返回 `ok:true,talkSessionId:'fake-2'`，事件出现 `talk/hangup` 后又 `talk/created`，created 1） |
| 恢复结果 | `restoredSha=aa18f0298d5cdb25b926db3d23ad88800283b5d9451d2ae5f95d9c9669ac9fe5`，`byteIdentical=true`；恢复后专项复跑 44/44 pass（exit 0），独立探针复跑 137/137 pass（exit 0） |

- 变异负控成立：去掉复查后指定的 N-3 用例真实变红，恢复后逐字节回到基线。

## 5. 新问题清单

### R-1（low/medium，本轮 N-3 修复的副作用）异步 persist 挂断路径重复 dispose，成功清理却被误报为 orphan

- 位置：[lane.js:1162-1170](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1162-L1170>) closed 分支。`hangup` 在 persist 挂起期间已调用 `dispose(talkId)` 并成功、清映射、退休该 id；persist resolve 后 `commitCreated` 的 closed 分支又调用 `disposeTalkBestEffort(talkId)` 一次。
- 证据（独立探针 R-1，dispose 实现为“已不存在则返回 false”的非幂等语义）：`hangup('w1')` 返回 `{ok:true,disposed:true}`，dispose 调用序列为 `['fake-1','fake-2','fake-2']`（`fake-1` 为探针会话，`fake-2` 为 T，挂断一次 + persist 后一次）；第二次 dispose 返回 false，触发 `noteOrphan('fake-2')`，最终 `stats().orphans===['fake-2']`，但该 T 实际已在 hangup 时成功销毁。即使 adapter 的 dispose 幂等返回 true，同一 talkId 仍被 dispose 两次。
- 影响：对外报告不存在的 orphan（排障/清扫误报），且对已销毁会话重复调用破坏性 dispose；若 adapter 对第二次 dispose 抛错/返回失败，错误被归因为清理失败。N-3 指定的“ok:false、isTalk false、无 talk/created、映射空”仍成立，但该副作用应修。
- 建议：closed 分支在 hangup 已负责销毁的情况下不再第二次 dispose（例如记录已销毁/由 hangup 处置的 talkId 集合，或仅在本次分支确实持有未销毁 T 时才 dispose）；仅当本次必须执行且失败的 dispose 才 `noteOrphan`。补回归：挂断成功后 `dispose` 只被调用一次、`stats.orphans` 为空（包括非幂等 dispose 与抛错 dispose）。

### R-2（medium，新；与 N-3 同类，未覆盖其它异步 adapter 窗口）hangup 后 ensure 仍成功、复活已退休 talkId 或在挂断后写映射

模块头明确“所有 adapter 调用都允许同步或 Promise”，但 `ensure` 链路只在部分 await 后复查 `closedSessions`。独立探针在以下三个窗口均真实复现：

1. **R-2a 映射命中后的异步 `exists`** — [lane.js:1342-1352](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1342-L1352>)：mapping 预置 `w1→t1`、`exists` 返回挂起 Promise；期间 `hangup('w1')` 返回 `{ok:true,disposed:true}`、t1 被 dispose 且退休；`exists` resolve true 后 `ensure` 返回 `{ok:true,carrier:'O1',talkSessionId:'t1',session:'w1',reused:true}`，`isTalk('t1')===true`（`registerTalk` 把已退休 id 重新加回 `talkIds` 并移出 `retiredTalkIds`），`talkSessionFor('w1')===null`、mapping 空。同一模式还存在于 [lane.js:1280-1290](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1280-L1290>) 的 `mappedAgain` 异步 `checkExists` 分支（代码同构，未另设探针）。
2. **R-2b `ensurePending` 反查/复用路径的异步 `listAllTalkIds`/`exists`** — [lane.js:1261-1271](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1261-L1271>)：`listAllTalkIds` 返回挂起 Promise（resolve 后为 `[{id:'t-old',session:'w1'}]`）；期间 `hangup('w1')` 返回 `{ok:true,disposed:false}` 并标记 closed；resolve 后 `ensure` 返回 `{ok:true,carrier:'O1',talkSessionId:'t-old',session:'w1',reused:true}`，`isTalk('t-old')===true`，且 mapping 被写回 `w1→t-old`（`setMapping`），`talkSessionFor('w1')===null`。
3. **R-2c 异步 claim 落败分支** — [lane.js:1204-1219](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1204-L1219>)：`claim` 返回挂起 Promise（resolve 后 `{ok:false,claimed:false,winner:'winner-talk'}`）；期间 `hangup('w1')` 返回 `{ok:true,disposed:false}` 并标记 closed；resolve 后落败分支 dispose 自己、`localMap.set(w1,winner-talk)`、`registerTalk(winner-talk)`、`reused++` 并返回 `{ok:true,carrier:'O1',talkSessionId:'winner-talk',session:'w1',reused:true}`，`isTalk('winner-talk')===true`、`talkSessionFor('w1')===null`。

- 影响：`hangup` 不是终态；调用方在挂断后仍拿到 `ok:true` 与已销毁/不应使用的 `talkId`；`isTalk` 把已退休 id 重新当真（污染写回豁免判定）；R-2b 还会在挂断后把映射重新写回 store（热重载/其它实例可能再次捡起）；与 N-3 同属 S-19/F-18/S-20 生命周期一致性违约，且 R-2a 直接复活了已 dispose 的 T。
- 触发条件：adapter 的 `exists` / `listAllTalkIds` / `claim` 返回 Promise（模块明确支持），调用方在该 await 窗口内 `hangup(session)`；与 N-3 的异步 persist 窗口同源。
- 建议：不要在每条分支零散补 `closedSessions` 判断，建议把“提交/复用登记”收敛为一个带 closed 复查的 guard：任何 await 之后、任何 `registerTalk`/`setMapping`/`localMap.set`/`stats.created|reused++`/`emit talk/created`/返回 `ok:true` 之前统一检查 `closedSessions.has(session)`；已 closed 则不得登记或写映射，按需释放/清理自己刚创建且尚未被 hangup 销毁的 T（已被 hangup dispose 的不要重复 dispose，见 R-1），返回 `{ok:false,reason:'hungup'}`。补三组回归：异步 `exists`（映射命中与反查复用）、异步 `listAllTalkIds`、异步 claim 落败期间 hangup，断言 `ensure ok:false/reason:'hungup'`、`isTalk` 对相关 id 为 false、映射不存在、无 `talk/created`。

### 既有低项观察（非本轮新问题，未改）

- N-2 对嵌套对象 `session:{id:'w1'}` 采取保守不收养（不误复用，会新建 T）；当前验收要求为字符串 `session`/`key` 与“不误匹配”，已满足；若宿主实际输出嵌套对象形状，可另开兼容项。
- O4 的 `checks` 仍只保留最后一个候选 O3 的 5 项（上轮 L-2）；`stats()` 的延迟字段仍为非枚举（上轮 L-3）；写回豁免与 T 分支接线仍属 M3-4 集成前置（上轮 L-4）；本轮范围不接线。

## 6. 建议

1. 先修 R-2（所有 `ensure` 异步窗口的 closed 复查与提交 guard），再修 R-1（closed 分支不重复 dispose、不误报 orphan），并为 R-1/R-2 各补回归用例。
2. N-1..N-5 的关闭结论保持不变；修完后重跑专项 44+ 例、全量、本报告独立探针与变异负控，确认 `lane.js`/`talk-lane.test.mjs` 新哈希后再复审。
