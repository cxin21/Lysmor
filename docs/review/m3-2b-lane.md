# M3-2 返工复审报告：T 线载体探针与运行时 `src/turn/lane.js`
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象：[lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)（1754 行，新）、[talk-lane.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/talk-lane.test.mjs>)（960 行，39 例）。
- 上轮报告：[m3-2-lane.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m3-2-lane.md>)（needs_revision：B-1、H-1、H-2、H-3、M-1..M-5）。
- 审查基线 SHA-256：
  - `lane.js`：`C35CE152E53A5A93844912C4B3D64FDFD454A7C006E87EAC52EC9D8694D979BF`
  - `talk-lane.test.mjs`：`33ABB1942680F30025A71C7C6B5A9AE783EA4EAB7429366E08F29F8994035BB7`
  - `tests/index.js`：`41914782C24529C89E8B54B23AF9706A3C3D32CE447073A5EF68B63E78994B7E`
- 运行环境：Windows，Node `v22.23.4`。审查期间未改 `src/`、`tests/`、其它 `docs/`；仅临时变异 `lane.js` 用于负控并逐字节恢复；未提交 git。

## 结论

**needs_revision**。

上轮 10 项（B-1、H-1、H-2、H-3、M-1..M-5）**全部关闭**：专项 39/39、全量 537 例 536 pass / 0 fail / 1 skip（exit 0）、独立探针 66/66 检查通过、两组指定变异均真实打红对应测试并已按 SHA 逐字节恢复。

但复审独立探针发现新的中危生命周期/反查问题，返工未引入但当前实现仍存在：

1. **N-3（medium）**：无 claim 的 `commitCreated` 路径在 `await persistSafe()` 之后未复查 `closedSessions`。`persist` 返回 Promise 且挂断发生在等待期间时，`hangup` 已 dispose 并清映射、标记 closed，随后 `ensure` 仍返回 `ok:true`、把已销毁的 `talkId` 重新 `registerTalk`、`isTalk` 变真、`created` +1，并发出 `talk/created`（事件顺序为 `talk/hangup` 后 `talk/created`）。
2. **N-2（medium）**：`normalizeTalkEntries` 的归属字段识别与同文件其它路径不一致：`recordMatchesSession` / `collectStoreTalkOwners` 识别 `session`、`key` 为归属，但 `ownerOf` 不识别字符串 `item.session` / `item.key`，导致 `listAllTalkIds` 用这两种形状返回的已有 T 被当孤儿跳过，热重载时新建第二个 T。

另有 3 项低危残留（N-1、N-4、N-5，见 §5）。若按上轮“新中危即需返工”的口径，N-3（及 N-2）修掉前不建议 pass；关闭表本身全部通过。

## 1. 测试实跑

工作目录：`D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。

| 命令/时点 | tests | pass | fail | skipped | exit | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `node --test tests/talk-lane.test.mjs`（基线） | 39 | 39 | 0 | 0 | 0 | duration ≈222ms；39 例全绿 |
| `node --test tests/`（基线） | 537 | 536 | 0 | 1 | 0 | duration ≈36.5s；skip 为真实会话目录用例（`未设置 LYSMOR_SESSION_DIR`）；本卡 39 例在列 |
| `node --test tests/talk-lane.test.mjs`（两组变异恢复后复跑） | 39 | 39 | 0 | 0 | 0 | duration ≈222ms；`lane.js` SHA 与基线一致 |

- 全量运行时并行会话正在改 `index.js`/`say.js`/`config.js`，本次未遇到瞬时红；全量一次全绿，无需重跑归因。
- 基线 `lane.js`、`talk-lane.test.mjs` 在全部复审与变异恢复后 SHA 均与上表一致。

## 2. 关闭表

| 项 | 上轮问题 | 本轮实现证据 | 判定 | 独立探针证据 |
|---|---|---|---|---|
| **B-1** | isolation 对字符串 id 放行 | [lane.js:243-306](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L243-L306>) `classifySessionMeta` 仅对对象识别 `origin:'side'` / 匹配 `parentSession`；字符串与裸 `{id}` 返回 `none`，`inspectMeta` 无 getter 明确证据即 false | **关闭** | B-1.1 字符串 `'talk-1'` → O1.isolation false、O4；B-1.2 裸 `{id:'talk-1'}` → O1.isolation false、O4；B-1.3 `origin:'side'` → O1 五项全过；B-1.4 `meta.parentSession=PROBE_PARENT` → O1；B-1.5 getter `origin:'side'` → O1、getter 裸 `{id}` → O4 |
| **H-1** | list/search 空值当隔离成功 | [lane.js:308-351](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L308-L351>) `resultContainsSession` 仅接受数组或 `{sessions/items/list:[]}`；其余 invalid；`checkSessionList` 对 invalid 返回 false；异常/reject 也 false | **关闭** | listSessions、searchSessions 各自返回 undefined/null/字符串/数字/`{}`/`{sessions:'bad'}` 共 12 组均 O1.isolation false、O4；`[]` 与 `{sessions:[]}` 通过；`[{id:'talk-1'}]` 与 `{sessions:[{id:'talk-1'}]}` 在 list/search 任一侧均 O4 且 reason 含“结果包含 T 会话” |
| **H-2** | 运行时忽略 restrictTools 失败 | [lane.js:1228-1240](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1228-L1240>) 运行时 `safeCall(restrictTools(talkId, []))`，`!res.ok || restrictOutcomeBad(res.value)` 即 `failCreated('restrict-failed')`，先 dispose 后返回失败；[lane.js:353-363](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L353-L363>) `false/{ok:false}/{effective:false}` 均 bad，undefined/null 视为 void 成功 | **关闭** | 5 种失败（`{ok:false}`、`{effective:false}`、false、同步抛、async reject）均 `ensure ok:false, reason:'restrict-failed'`、mapping 0、无 `talk/created`、created 0、dispose 收到 `['s1']`、会话清空；undefined 与 true 均成功、写映射、发 1 次 `talk/created`、dispose 0 |
| **H-3** | 并发 ensure 双建 T | [lane.js:1278-1342](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1278-L1342>) 同实例 `inFlight` 按 session 复用同一 Promise；[lane.js:111-146](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L111-L146>) `STORE_LOCKS` 对共享 store 串行化无 claim 路径；[lane.js:906-924](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L906-L924>)、[lane.js:1150-1204](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1150-L1204>) 原子 claim/落败 dispose | **关闭** | 同 lane 两次 `ensure`（异步 fork 15ms）`p1===p2`、`talkId:'at-1'`、fork 1、mapping 1、created 1、reused 0、sessions 1；跨 lane 共享 Map：两者同 `map-1`、fork 1、sessions 1、created 合计 1；跨 lane claim store：fork 2、两个都 ok 且同 `clm-1`，落败 `clm-2` 被 dispose，sessions 1、created 合计 1、reused 合计 1 |
| **M-1** | async reinject 失败仍报成功 | [lane.js:1677-1711](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1677-L1711>) thenable 分支 resolve 后先 `reinjectOutcomeBad(value)`，false/`ok:false`/`effective:false`/`reinjected:false`/reject 均返回 `reinjected:false` 且不累加；成功才 `succeed()` | **关闭** | 5 种 async 失败均返回 thenable、await 后 `reinjected:false`、`compactionReinjections=0`、reinject 调用 1 次；async true → `reinjected:true`、计数 1；sync true 立即返回对象计数 1；sync throw → false/0 |
| **M-2** | decideLane fail-open | [lane.js:579-611](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L579-L611>) `enabled = talkEnabled === true`，`carrierOk = SELECTABLE.indexOf(carrier) >= 0`（仅 O1/O2/O3）；work 长工具不满足也回 W/W | **关闭** | talk 路由下 `talkEnabled:'true'`、`1`、carrier `UNKNOWN`/缺/O4 全 W/W；work 长工具下同样矩阵全 W/W；talk+O1/O2/O3 → T/T；work 长工具+O2 → `{lane:'W',answerBy:'T',reason:'long-tool'}` |
| **M-3** | O3 放宽门槛 | [lane.js:513-518](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L513-L518>) `carrierPasses` 对 O1/O2/O3 一律要求 5 项全 `true`；[lane.js:544-565](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L544-L565>) 任一失败继续下一候选，否则 O4 | **关闭** | O3 五项全过 → `carrier:'O3',fallback:false,checks` 全 true、探针已清理；O3 isolation=false（list 含探针 id）→ O4、reason 含 `O3.isolation`；O3 lifecycle 清理失败 → O4、orphans `['sub-2']`、lifecycle false；O3 restrict=false → O4 |
| **M-4** | 反查收养无主孤儿 | [lane.js:1118-1133](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1118-L1133>) `tryAt` 仅 `e.parentSession === session` 才复用，无归属/他人归属跳过；[lane.js:670-706](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L670-L706>) 提取 `parentSession/boundSession/bound/owner/meta.parentSession` | **关闭** | `[{id:'orphan-1'}]` + exists 真 → 不收养，新建 `s1`、reused false、fork 1、mapping `w1→s1`、`isTalk('orphan-1')` false；`other-1/other-2` 他人归属不收养；`parentSession:'w1'` → 复用 `owned-1`、fork 0、reused true；`meta.parentSession:'w1'` → 复用 `meta-1`、fork 0 |
| **M-5** | 探针清理失败不重试 | [lane.js:373-383](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L373-L383>) `cleanupProbeSession` 首次失败重试一次；[lane.js:492-508](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L492-L508>) 最终失败把 lifecycle 覆写 false 并把 probeId 放入 `orphans`；[lane.js:513-518](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L513-L518>) 候选不通过 | **关闭** | dispose 首次 false 再 true → 重试 2 次、`orphans:[]`、O1 五项全过、sessions 0；async false→true 同样通过；始终 false（仅 O1 可用）→ `carrier:'O4',fallback:true,orphans:['s1']`、dispose 2 次、sessions 仍有 `s1`、reason 含 `O1.lifecycle` 与“清理失败”、lifecycle 检查 false |

## 3. 独立探针结果

审查者自写临时脚本（不在仓库内）：`C:/Users/Administrator/AppData/Local/Temp/m3-2b-independent-probe.mjs`，自建 fake host（未复制测试夹具或断言），直接 import `lane.js`。共 **66 项检查全部 PASS（pass=66, fail=0, exit 0）**；另有 5 组新问题观察探针输出见 §5。

- **B-1**：见关闭表。补充 getter 证据：getter 返回 `{id, origin:'side'}` → O1；getter 返回 `{id}` → O4。
- **H-1**：见关闭表；12 组坏返回全部 isolation=false，`[]`/`{sessions:[]}` 通过，两种泄漏形状均拒绝。
- **H-2**：见关闭表；运行时 `dispose` 精确收到 `['s1']` 且 `sessions.size===0`；成功路径 `restrictTools` 被调用 1 次且参数 `[talkId, []]`。
- **H-3**：同 lane `p1===p2`、fork=1、created=1、talkId `at-1`；跨 lane 共享 Map fork=1、sessions=1、dispose=0（锁串行，第二实例直接复用，无需清理落败者）；跨 lane claim store fork=2、survivor `clm-1`、disposed `['clm-2']`、sessions=1、created 合计 1、reused 合计 1。
- **M-1**：async throw / async false / `{ok:false}` / `{effective:false}` / `{reinjected:false}` 全部 `reinjected:false`、计数 0；async true → true、计数 1；sync true → 立即对象、计数 1；sync throw → false、0。
- **M-2**：10 组坏输入（talk 5 组 + work 长工具 5 组）全 W/W；合法 talk O1/O2/O3 全 T/T；合法 work 长工具 O2 → W/T long-tool。
- **M-3**：O3 五项全过才 O3；isolation/lifecycle/restrict 任一失败均 O4（lifecycle 失败同时暴露 orphan 并重试 dispose 2 次）。
- **M-4**：孤儿/他人归属不收养、走新建；`parentSession` 与 `meta.parentSession` 匹配均复用旧 T 且 fork=0。
- **M-5**：同步与异步“首次 false 再 true”均重试后通过且 `orphans=[]`；始终 false → O4、orphans 列出探针 id、lifecycle false、仅 dispose 两次。
- **回归**：
  - O1 默认全过（5 项 check id 齐全、探针 restrict 收到 `[]`、探针已清理、orphans=[]）；O1 fork 抛错 → O2；O1/O2 不可用 → O3；全失败 → O4 fallback（5 项 checks 仍在，reasons 含 O1/O2/O3）；O1 list 泄漏 → O2。
  - ask 四段齐全（`【人格】/【通话契约】/【工作摘要】/【对话窗】`），默认 payload `maxTokens=160,budgetMs=1200`，system 码点 206 ≤1400，含 persona、digest 四字段、完整契约（契约 ≤200）、window 仅保留 WIN-3..WIN-8；超长输入（persona 4000/digest 2000/6×500）仍 1291 ≤1400 且四段与完整契约在。
  - toolViolations 负控：同一正文 `toolCalls:1` → 精确 `{ok:false,reason:'tool-violation'}`、stats.toolViolations=1、事件/返回不含正文；去掉 toolCalls 同正文 → `ok:true`、violations=0；`toolCallCount:()=>2` → tool-violation。
  - hangup：dispose 收到 talkId、mapping 删除、`talk/hangup` 事件、`isTalk=false`、`talkSessionFor=null`、stats.hangup=1、之后 ask `{ok:false,reason:'hungup'}` 且 send 不增、同实例 ensure `hungup` 不新建；dispose 抛错仍清理并 `{ok:true,disposed:false}`。
  - 热重载：新 lane + 同 mappingStore + exists 真 → `reused:true`、同 `s1`、fork/restrict 不增、新实例 created=0/reused=1、无 `talk/created`、`isTalk/talkSessionFor` 成立。
  - enabled `false/1/'true'/undefined` 全部 disabled、无 probe/fork/mapping/events；事件串不含用户原文、回复正文、persona、digest。

## 4. 变异负控记录

两组均实际改写 [lane.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js>)，运行 `node --test tests/talk-lane.test.mjs` 与独立探针，`finally` 写回原 Buffer 并校验 SHA-256 与逐字节复比。基线：`C35CE152E53A5A93844912C4B3D64FDFD454A7C006E87EAC52EC9D8694D979BF`。

| 组 | 变异内容 | 变异后 SHA-256 | 专项测试结果 | 独立探针结果 | 恢复后 SHA / 逐字节 |
|---|---|---|---|---|---|
| a | `classifySessionMeta` 在对象检查前插入 `if (typeof value === 'string' && value) return { status:'pass', detail:'MUTATION string id trusted' }`，令字符串 id 被信任 | `4dadcbb5313b9d513e25695bd0f8b4a07839ae95a844f53daeea52df1b75251a` | exit 1；39 tests / 38 pass / **1 fail**：`审查回归 B-1：仅字符串 id / 裸 {id} 无明确元信息 → isolation 失败；getter 明确证据才可过` | exit 1；66 total / 64 pass / **2 fail**：B-1.1（字符串 id 被放行）、B-1.5（getter 裸 id 被放行） | `C35CE152E53A5A93844912C4B3D64FDFD454A7C006E87EAC52EC9D8694D979BF`，byteIdentical=true |
| b | 删除 `ensure` 中 `if (inFlight.has(session)) return inFlight.get(session)`（去掉同实例 in-flight 去重） | `c492345f9bc1a30eaa96c0f0081c6567b57e40e65cbd18d13d8b9ac94ffc84f8` | exit 1；39 tests / 38 pass / **1 fail**：`审查回归 H-3：同 lane 并发 ensure 复用同一 in-flight Promise，只建一个 T` | exit 1；66 total / 65 pass / **1 fail**：H-3 同 lane `Promise.all`（异步 fork 15ms） | `C35CE152E53A5A93844912C4B3D64FDFD454A7C006E87EAC52EC9D8694D979BF`，byteIdentical=true |

- 两组都打红了指定的回归用例与独立探针，没有“不变红”的组。恢复后 `lane.js` SHA 与基线一致；恢复后专项复跑 39/39 pass。
- 变异脚本位于 `C:/Users/Administrator/AppData/Local/Temp/m3-2b-mutation.mjs`，原文件备份位于 `C:/Users/Administrator/AppData/Local/Temp/m3-2b-lane-backup.js`（均在仓库外）。

## 5. 新问题清单

### N-3（medium，新）无 claim 提交路径在异步 persist 后未复查 hangup，已销毁 T 被“复活”登记

- 位置：[lane.js:1150-1171](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1150-L1171>) `commitCreated` 的无 claim 分支：`setMapping` → `await persistSafe()` → 读 winner → `registerTalk(talkId)`/`created++`/`emit talk/created`；等待 persist 期间没有 `closedSessions` 检查。
- 证据（独立探针 NEW-3，真实 Promise persist）：`ensure('w1')` 启动后 mapping 已为 `w1→s1`，persist Promise 未决时调用 `hangup('w1')` → `{ok:true,disposed:true}`、dispose `['s1']`、`isTalk('s1')===false`、`talkSessionFor('w1')===null`；随后 resolve persist，`ensure` 返回 `{ok:true,carrier:'O1',talkSessionId:'s1',session:'w1',reused:false}`，最终 `isTalk('s1')===true`、`talkSessionFor('w1')===null`、mapping 为空、`stats.created===1`、事件顺序 `['talk/hangup','talk/created']`、dispose 调用数仍为 1。
- 影响：挂断本应是终态（S-19），且 `ensure` 不得返回已销毁的 T；当前会让调用方拿到 dead talkId，`isTalk` 把 retired id 重新当真（写回豁免判断被污染），统计/事件出现挂断后的假 created，违反 F-18/S-19/S-20 的生命周期一致性。
- 触发条件：`persist` 回调返回 thenable（[lane.js:850-857](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L850-L857>) 显式支持并等待异步 persist），且挂断发生在该窗口；`mappingStore` 无 `claim`。
- 建议修复：无 claim 分支在 `persistSafe()` resolve 后先复查 `closedSessions.has(session)`；若已挂断，置 retired、尽力 dispose（若尚未被 hangup 处理）、释放自己的映射，并返回 `{ok:false,reason:'hungup',carrier:probe.carrier}`，不 `registerTalk`、不递增 created、不发 `talk/created`。补异步 persist + 并发 hangup 的回归用例。

### N-2（medium，新）`listAllTalkIds` 的 `session`/`key` 归属字段在反查中不识别，可能热重载双建 T

- 位置：[lane.js:670-706](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L670-L706>) `normalizeTalkEntries.ownerOf` 候选不含 `item.session`（字符串）与 `item.key`；对比同文件 [lane.js:631-636](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L631-L636>) `recordMatchesSession` 与 [lane.js:750-759](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L750-L759>) `collectStoreTalkOwners` 数组分支都识别 `session/boundSession/bound/parentSession/key`。
- 证据（独立探针 NEW-2，listAllTalkIds 各返回 `{id:'old-1', <field>:'w1'}`，exists 真、mapping 空、`ensure('w1')`）：`field:'session'` → `reused:false, talkSessionId:'s1', fork:1`；`field:'key'` → 同样 `reused:false, talkSessionId:'s1', fork:1`；`boundSession` 与 `parentSession` → `reused:true, talkSessionId:'old-1', fork:0`。
- 影响：宿主若按 `{id, session}` 或 `{key, talkId}` 形状返回 listAllTalkIds，旧 T 被当作无主孤儿跳过，热重载后新建第二个 T，违背 S-20/F-18 的“热重载不产生两个 T”；当前是 fail-safe 方向（不串线），但功能上会双建。
- 建议修复：`ownerOf` 与 `collectStoreTalkOwners` 数组分支统一支持 `session`（字符串或对象 id）、`key`（含 `meta.owner` 等），并在适配层固定返回 schema；补 session/key 形状的反查复用用例。

### N-1（low，新）直接 `adapter.probe` 返回无显式判决的对象（含 `{}`、`{error:...}`）被当成五项全过

- 位置：[lane.js:148-168](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L148-L168>) `interpretProbeResult`：对象上 `ok/pass/supported/available/effective` 全 undefined 时 `okValue` 默认 `true`。
- 证据：`probeCarriers({probe:()=>({})})` → `carrier:'O1'`、checks 全 `[true,true,true,true,true]`；`probe:()=>({error:'boom'})` → 同样 O1 五项全过。
- 影响：若宿主适配层直接 probe 在失败时返回 `{error}` 或未给 verdict 的对象，会被误判全过并跳过真实创建/隔离探针；当前仅影响提供直接 `probe()` 的适配器路径（fallback 创建探针不受影响）。
- 建议：只把显式肯定值（boolean `true` 或 `ok/pass/supported/available/effective === true`）判过；无 verdict 或带 `error` 的对象按未通过/未提供处理，并补 `{}`/`{error}` 负控。

### N-4（low，新）直接 probe 全过但运行时缺 `restrictTools` 时，`createNew` 直接放行

- 位置：[lane.js:1228-1237](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1228-L1237>)：`if (!restrictFn) return proceed()`。
- 证据（NEW-4）：`readyHost({omit:['restrictTools']})`（`probe:()=>true`）下 `ensure('w1')` → `{ok:true,carrier:'O1',talkSessionId:'s1',session:'w1',reused:false}`、mapping `w1→s1`、`restrict` 调用 0 次。
- 影响：H-2 要求的返回值失败路径已全部关闭；但若宿主用直接 `adapter.probe` 声明 restrict 可用而运行时对象缺 `restrictTools`，创建 T 不会调用任何限制，也不会失败。
- 建议：运行时无 `restrictTools` 时默认 fail-closed（`failCreated('restrict-failed')`），除非适配器显式声明其它硬隔离机制；补缺失方法 + 直接 probe 的负控用例。

### N-5（low，新）并发创建落败者 dispose 失败被吞，重复 T 残留且不报告 orphan

- 位置：[lane.js:1158-1165](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/lane.js#L1158-L1165>) 无 claim 复核到其它 winner 时 `maybe(disposeTalkBestEffort(talkId), ...)` 忽略清理结果，直接返回 `reused:true`。
- 证据（NEW-5）：`persist` 把映射改写为 `winner-talk`、`dispose:()=>false`：`ensure('w1')` 返回 `{ok:true,reused:true,talkSessionId:'winner-talk'}`，`sessions` 仍含 `['s1']`、`disposeCalls=['s1']`、`isTalk('s1')=false`、events 为空，返回无 `orphans` 字段。
- 影响：并发落败者清理失败时宿主残留第二个 T；虽然已从本 lane 的 `talkIds` 退休且不会复用，但没有像探针清理失败（M-5）那样暴露 orphan，排障/宿主清扫看不到。
- 建议：检查 loser dispose 结果，失败时在返回中暴露 `orphans:[talkId]`/清理失败原因（或返回失败），并补 dispose 失败的并发回归。

### 既有低项观察（非本轮新问题，未改）

- O4 的 `checks` 仍只保留最后一个候选 O3 的 5 项（上轮 L-2）；`stats()` 的延迟字段仍为非枚举（上轮 L-3）；写回豁免与 T 分支接线仍属集成前置（上轮 L-4）；本轮范围不接线。

## 6. 建议

1. 优先修 N-3（异步 persist 与 hangup 的竞态，补回归）与 N-2（统一 owner 字段识别，补 `session`/`key` 形状回归）。
2. N-1、N-4、N-5 可同轮以最小改动收紧 fail-closed / orphan 报告，并各补一条负控。
3. 修完后重跑专项 39 例 + 全量 + 本报告两组变异，确认 `lane.js`/`talk-lane.test.mjs` 哈希更新后再复审。