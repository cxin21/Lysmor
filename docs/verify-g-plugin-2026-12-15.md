# 独立验证报告 · 插件三处改动 + 回归（2026-12-15）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 验证身份：蓝军 / 独立验证者（不采信实现者自述，全部命令取证）
- 仓库：D:\DSH-PLUGIN\Lysmor；插件：dsh-plugin/lysmor-companion
- 写入范围：仅本文件 + Windows 临时目录 `%TEMP%/lysmor-verify`（已删除）；未改仓库代码/配置，未碰 51049 现役宿主，未 kill 9 个 Python 服务。
- 说明：按任务要求执行过 `node build.mjs`（纯 src→lib 拷贝，会重写 lib/，任务明确授权）；因此「构建前 lib 是否落后于 src」在取证时已不可回溯，见 R3。

## 结论表

| 编号 | 结论 | 命令 | 关键输出 | 判断 |
| --- | --- | --- | --- | --- |
| R1 构建 | VERIFIED | `cd dsh-plugin/lysmor-companion && node build.mjs` | `built lib/`，exit 0 | 构建成功 |
| R2 单测 | VERIFIED | `cd dsh-plugin/lysmor-companion && node --test tests/` | `# tests 53 / # pass 53 / # fail 0`（19.57s） | 53/53 全绿；注意测试对两处改动无运行时覆盖（见 R11/R15） |
| R3 lib↔src | PARTIAL | `for f in src/*.js; do cmp -s src/$b lib/$b; done` | 11/11 文件 `SAME`；`src/index.js == lib/index.js`；package.json `main`/`exports` 指向 `lib/index.js` | 当前 lib 与 src 字节一致，但比对发生在 build 之后、build 是纯拷贝 → 一致性是构造性成立的，不能证明实现者此前构建过。真实性由运行时负载 lib 证明：临时宿主加载 lib 后仍出现两处缺陷 |
| R4 E-09 E2E（q 命中词） | FAILED | 起临时宿主 55241（--profile web --no-open），日志取 token URL → `curl -c cookies` 换 dsh-auth cookie → `curl -b cookies 'http://127.0.0.1:55241/__lysmor-companion/studio?view=memory&q=她：'` | `HTTP 500 {"ok":false,"error":"roots is not defined"}` | **E-09 未解决且比修复前更差**：非空 q 直接 500（修复前是 200 返回空）。根因：`src/index.js:1435`（lib 同行）在 memory 分支引用 `roots.repoRoot`，而 `roots` 只在 `:1385` persona 分支块内 `const roots = dataRoots()` 声明，作用域不可见 |
| R5 E-09 E2E（q 不存在词 / 空 q / now） | VERIFIED（负控与基线） | 同上：`q=__no_such_word_xyz__`；`q=`；`view=now` | 不存在词：`HTTP 500 roots is not defined`；空 q：`HTTP 200 ok:true view:memory`；`view=now`：`HTTP 200 ok:true` | 与 R4 同因（非空 q 必 500）；空 q 与其他视图正常。q=不存在词 无法得到「0 条」——路由在查询前就抛错 |
| R6 E-09 数据层隔离 | VERIFIED | 临时脚本 import `lib/memory.js` 直接调 `searchMemoryDocuments`；另用假 ctx 调 `lysmor_memory` 工具 | `q=她：`→`ok:true,total:15,count:6`；不存在词→`count:0`；工具输出「检索『她：』命中 5 条（库 ...livingmemory.db，总 15 条）」；不存在词→「没有匹配…条目」 | 真值表与函数正确，唯一故障点是 studio 路由的 `roots` 作用域；`lysmor_memory` 工具正常（见 R10） |
| R7 E-09 文案残留 | PARTIAL | `grep -n '在 8006 里检索' src/client.js` | `src/client.js:895 placeholder: '在 8006 里检索记忆…'` | 审计修复项 2 明确要求「删『在 8006 里检索』文案」，未删；`8006 /api/search` 调用已从 src/client.js/index.js 消失（已改查 documents 的意图在，但路由跑不通） |
| R8 临时宿主关闭 + 配置未抢占 | VERIFIED | `job_kill bash-dbb77b2277604a1d`；`curl -m3 http://127.0.0.1:55241/`；`netstat -ano | grep 55241/51049`；`grep api_base runtime/fish_runtime/llm_config.json` | kill 前 pid 77504 监听 55241；kill 后 `55241 -> 000`、无 LISTENING、pid 77504 消失；51049 仍 `LISTENING pid 73184`；`api_base: http://127.0.0.1:51049/__lysmor-companion/llm/v1` | 临时宿主已关闭；api_base 未被抢走，仍指向 51049 |
| R9 E-04 代码级 | FAILED | 读 `src/index.js`（非 dump，版本与 lib 字节一致）；`grep -n 'liveAgents\|lastActive' src/index.js` | 声明在 `:193 liveAgents = new Map()`、`:196 lastActive = new Map()`，位于 `:190 try {` 内，`:245 } catch {/* 旧宿主无 pre-step 钩子 */}` 结束；引用在 `:1790/:1794/:1805/:1813/:1819`（try 之外）；排序 `:1813 (lastActive.get(y)||0)-(lastActive.get(x)||0)`、单次 `followup` `:1819`、无句柄 warn `:1810-1811`、失败 `refreshPollError('deliver', e)` `:1829` 均在 | 修复要素代码都在，但 `liveAgents`/`lastActive` 被 try 块作用域锁死，外部引用必抛 `ReferenceError` → 整条投递链路运行时不可达 |
| R10 E-04 假宿主运行 | FAILED | 临时脚本 import `lib/index.js` + 假 ctx 调 `apply(ctx)`，触发 `agent/created`、`agent/disposed` | 两者均抛 `ReferenceError: liveAgents is not defined` | 运行时坐实作用域缺陷：`agent/created` 登记钩子一触发就抛错，句柄表无法由它填充 |
| R11 E-04 隔离轮询 E2E（2 个 bound 会话） | FAILED | 临时 state（仅 `s-A`/`s-B` 两 bound）+ 假 ctx + 隔离 `fetch` stub（push 第 2 轮回 1 条主动消息）+ 先 pre-step(s-A) 再 80ms 后 pre-step(s-B) | 真实 lib：`FOLLOWUPS_CALLED=0`，日志 `warn lysmor-companion: bridge refresh failed — push: liveAgents is not defined`、`info [她的主动消息] 测试主动消息` | 2 个 bound 会话 + 2 个活句柄时实际投递 0 次：`deliverToSessions` 在 `targets.filter` 里访问 `liveAgents` 即抛错，被轮询 catch 记为 push 错误。E-04 目标「只投最近活跃的 1 个」未达成（是 0 个） |
| R12 E-04 意图算法对照 | VERIFIED（仅临时副本） | 复制 lib/ 到临时目录，只把 193/196 两行声明移到 try 前，再跑同一隔离轮询：prestep / created / nohandle 三模式 | `prestep`: `FOLLOWUPS_CALLED=1 ["s-B"]`、日志「→会话 s-B（候选 2/2）」；`nohandle`: `FOLLOWUPS=0`、warn「无可用会话句柄（bound=2）」；`created`（无 pre-step）: `FOLLOWUPS=1 ["s-A"]` | 修复作用域后：2 个候选只投最近活跃的 s-B 共 1 次；无句柄有 warn。证明算法本身正确、唯一阻断是作用域。边界洞见 R14 |
| R13 回归·同源/媒体/健康/懒注册 | PARTIAL | `grep -n 'searchMemoryDocuments' src/index.js`；`grep -n 'contentToBlocks' src/index.js`；curl 55241 health；读 `:206-207` | `:543`（lysmor_memory 工具）与 `:1435`（studio 路由）调用同一 `searchMemoryDocuments`；media.js：`:26` import、`:779` 使用，`media.test.mjs` 7 条过；health：带 `Authorization: Bearer dsh-host-local` → `HTTP 200 {"ok":true,"service":"lysmor-companion","pid":77504,"llm":true,"multimodal":true}`，无 key→403；pre-step 懒注册代码 `:206-207` 在 | 工具/路由同源：YES；media 仍被引用：YES；health multimodal:true：YES（真宿主实测）；pre-step 懒注册：代码在且 pre-step 内可用，但映射对投递链路不可见 → 实际失效（PARTIAL/FAILED） |
| R14 E-04 逻辑洞清单 | FAILED（问题列举） | 代码阅读 + R12 三模式实测 | 见下 | 逐条见下 |
| R15 回归·其他 studio 视图 | VERIFIED | `curl -b cookies` 逐个 view：now memory home life persona gallery companion node system | now/home/life/persona/gallery/companion/system 均 `HTTP 200 ok:true`；node 200 `ok:false`（缺 id，预期） | 其他页面不回归（E-09 仅影响 memory+q） |
| R16 审计文档 E-04/E-09 核对 | FAILED（均未解决） | `grep -n 'E-04\|E-09' dsh-plugin/lysmor-companion/docs/audit-e-plugin-unwired-2026-12-15.md`（注意：文件在插件 docs/，不在仓库根 docs/） | 见下 | 见下 |

## R14 E-04 逻辑洞（逐条）

1. **主洞（阻断）**：`liveAgents`/`lastActive` 在 `src/index.js:190 try {}` 块内声明（193/196），`agent/created`/`agent/disposed`/`deliverToSessions` 在 try 外（1789-1829）引用 → `ReferenceError: liveAgents is not defined`；隔离 E2E 实测投递 0 次。与 E-09 的 `roots` 是同一类「块作用域声明」缺陷模式。
2. **调用方仍丢弃返回值**：`src/index.js:1853 deliverToSessions(item)` 未接返回 `{delivered,targets}`；审计建议「返回值落 `cache.pollError`」只做到函数内失败分支 `refreshPollError('deliver', e)`，成功/部分/无句柄的 delivered/targets 汇总未落面板状态。
3. **失败面会被清掉**：`src/index.js:1873 if (cache.health) cache.pollError = null`，健康刷新每 2 tick（≈12s）一跑；投递错误写入后在健康成功时被清空，面板 `pollError` 常为 null（隔离轮询日志呈现 warn/info 交替重复即可见反复写入-清除）。
4. **lastActive 缺失退化**：`lastActive` 只在 `agent/pre-step` 写入（:207）；若句柄仅由 `agent/created` 登记（或插件热重载后先 created 后 pre-step 的窗口），`lastActive.get` 全为 undefined→0，`sort` 全等时按稳定排序保留 `candidates` 原序 = `Object.keys(store)` 的插入序，并非「最近活跃」。R12 `created` 模式实测投给了 `s-A`（store 第一键）而非 s-B。
5. **平局边界**：两个会话同一毫秒进入 pre-step（或同 tick 内）时 `lastActive` 相等，同样落到 store 插入序；属可接受但应文档化。
6. **candidates 为空路径本身正常**：`nohandle` 模式实测 warn「无可用会话句柄（bound=2）」并返回 `{delivered:0, targets:2, reason:'no_live_agent'}`，不是洞。

## R16 审计文档核对（行号引 `dsh-plugin/lysmor-companion/docs/audit-e-plugin-unwired-2026-12-15.md`）

- **E-09**：问题与建议见 `L11`（问题描述：搜 8006 图谱恒空；真记忆 15 条在 documents）、`L162`（证据行 `client.js:895, index.js:1435-1437, memory.js:82-83`）、`L179`（修复项 2：改查 documents + 删 8006 文案）。
  - 现状：`L162` 指出的 `index.js:1435` 已改为 `searchMemoryDocuments`，但同行 `roots` 未定义 → 路由 500；`L179` 要求的文案未删（`client.js:895` 仍在）。**判定：FAILED（未解决，且引入更差的 500）**。
- **E-04**：问题见 `L13`、`L157`（证据行 `index.js:1797, :1806-1819, :1841`）、`L181`（修复项 4：至少记录未投递目标/返回值落 pollError）、`L192`（旧状态「已修（代码）但带新缺陷，残留 E-04/E-05」）。
  - 现状：单投最近活跃的排序/单 followup/无句柄 warn/`refreshPollError('deliver')` 已写入，但被 try 块作用域整段失效（运行时 0 次投递 + ReferenceError）；`L181` 的「返回值落 cache.pollError」未做；`L157` 的「广播 8 个会话」因投递恒失败而不复现，但这是假修复。**判定：FAILED（未解决）**。
- 审计文档本身未更新状态列（仍标 P1/待修），`docs/plan-g-2026-12-15.md` 之外无证据表明 E-04/E-09 收口。

## 最不可信的一条

**「53/53 全绿 + build 通过 + lib 与 src 一致」= 三处改动可交付** 这一验收信号最不可信：`tests/config.test.mjs:237-250` 的 G2 用例只用正则匹配源码文本（不执行 `apply`/不触发路由/不跑轮询），对 E-09 的 studio 检索零覆盖；于是两个运行时必抛 `ReferenceError` 的缺陷（`roots`、`liveAgents`）在 53/53 下完全隐形。

## 建议返工的一条

**建议返工 E-04**（`src/index.js:190-245` 把 `liveAgents`/`lastActive` 声明移出 try 块，使 `agent/created`/`disposed`/`deliverToSessions` 可见；同时接住 `:1853` 返回值、避免 `:1873` 清掉投递错误、为 `lastActive` 缺失兜底）；并**同根一并修 E-09**（`src/index.js:1435` 在 memory 分支内补 `const roots = dataRoots()`、删 `client.js:895` 的 8006 文案），返工后补一条真正调用 `apply` + 触发路由/轮询的运行时测试替代源码正则断言。

## 附：关键取证快照

- 临时宿主启动日志末行：`dsh web: http://127.0.0.1:55241/?token=...`；端口 `127.0.0.1:55241 LISTENING pid 77504`（验证后已关，`55241 -> 000`）。
- 鉴权：`curl -c cookies 'http://127.0.0.1:55241/?token=<token>'` → 303 并 Set-Cookie `dsh-auth-...`；无 cookie 访问 studio → 401 `unauthorized`；未改任何鉴权配置。
- E-09 路由实测：`view=memory&q=她：` → `500 {"ok":false,"error":"roots is not defined"}`；空 q → `200 {"ok":true,"view":"memory"}`。
- E-04 隔离轮询（真实 lib）：`FOLLOWUPS_CALLED=0`，`push: liveAgents is not defined`；临时副本仅移动两行声明：`FOLLOWUPS_CALLED=1 ["s-B"]`（候选 2/2）。
- health：`GET /__lysmor-companion/llm/v1/health`（Bearer dsh-host-local）→ `{"ok":true,"pid":77504,"llm":true,"multimodal":true}`。
- 临时目录 `%TEMP%/lysmor-verify` 已删除；未触碰桌面宿主 51049（现仍 LISTENING pid 73184）与现役 Python 服务。

## 归因（git diff 证据，只读）

`git diff -U4 -- dsh-plugin/lysmor-companion/src/index.js` 显示两处缺陷都是**本轮新增行**（`+`）：

- E-04：`+    const liveAgents = new Map()` / `+    const lastActive = new Map()` 位于 `+  try {` 之后（diff 行 219-225），下游 `deliverToSessions`/`agent/created` 在 try 外；
- E-09：`+          q ? Promise.resolve(searchMemoryDocuments({ query: q, limit: 20, repoRoot: roots.repoRoot, ...`（diff 行 1488）——新增调用引用了本分支未声明的 `roots`（`roots` 仅在同文件 persona 分支 `+ const roots = dataRoots()` 处）。

即：两处都不是历史遗留，是本轮改动引入；`src/index.js` 与 `lib/index.js` 字节一致，故运行时（main=lib/index.js）必然复现。

