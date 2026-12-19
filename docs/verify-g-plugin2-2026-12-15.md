# 独立复验报告 · 插件 E-04/E-09 返工（第二位蓝军 · 2026-12-15）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 验证身份：独立验证者（蓝军），不采信实现者自述；全部命令自己跑。
- 仓库：D:\DSH-PLUGIN\Lysmor；被测：dsh-plugin/lysmor-companion。
- 写入范围：仅本文件 + 临时副本 `.tmp-verify/negctl*`（已删）；未改仓库代码/配置，未碰 51049 宿主，未 kill 9 个现役服务，未 git reset。
- 说明：按任务授权运行过 `node build.mjs`（src→lib 拷贝，执行前后 lib 与 src md5 完全一致，净变更=0）。

## 结论表

| 编号 | 结论 | 命令 | 关键输出 | 判断 |
| --- | --- | --- | --- | --- |
| V1 E-04 声明作用域（代码级） | VERIFIED | 读 `src/index.js`（lib 同字节） | `:196 const liveAgents = new Map()`、`:199 const lastActive = new Map()` 位于 `:200 try {` 之前（apply 作用域）；`:210` pre-step 内懒注册；`:1793/:1797` agent/created·disposed 钩子；`:1803` deliverToSessions | 两处声明已移出 try，投递闭包可见 |
| V2 E-04 单投/无句柄/失败通道（代码级） | VERIFIED | `grep -n` 上述符号 | `:1816` 无句柄 `safeLog('warn', '[她的主动消息] 无可用会话句柄…')`；`:1819` 按 `lastActive` 降序；`:1820 const sid = candidates[0]`；`:1825` 仅一次 `followup`；`:1835 cache.deliverError = 'deliver: …'`；`:1862` 仅 `dr.delivered` 成功时清空；`:1887` 健康检查只清 `pollError` | 只投 1 个会话；无句柄有日志；失败写 deliverError 且不再被健康检查清空 |
| V3 E-09 roots 作用域（代码级） | VERIFIED | `sed -n '1430,1443p' src/index.js` | `:1430 if (view === 'memory') {`；`:1432 const roots = dataRoots()`；`:1441 q ? Promise.resolve(searchMemoryDocuments({ query: q, limit: 20, repoRoot: roots.repoRoot, … }))` | roots 已在 memory 分支内声明并用于真表检索 |
| V4 变异负控 A：改坏 liveAgents | 测试会红 ✅ | 临时副本改 `const liveAgents`→`liveAgentsRenamed`，`node --test tests/runtime-apply.test.mjs` | `A_EXIT=1`；`not ok 1/2/3`；`ReferenceError: liveAgents is not defined`；`# pass 0 / # fail 3` | 新测试对 liveAgents 作用域有判别力（能红） |
| V5 变异负控 B：删 memory 分支 roots 行 | 测试会红 ✅ | 临时副本删 `:1432 const roots = dataRoots()`，跑同一测试 | `B_EXIT=1`；`not ok 1`；`500 !== 200`（`HTTP 200 / 500`）；`# pass 2 / # fail 1` | 新测试对 roots 作用域有判别力，失败形态与线上 500 一致 |
| V6 忠实复刻原始 bug（声明移回 try 内）+ 自写探针 | FAILED（仅变异副本） | 副本把两声明移入 try、seam 仅暴露 deliverToSessions；`node probe-deliver.mjs <副本>`；同一探针跑真 lib | 副本：`THREW: ReferenceError: liveAgents is not defined`；真 lib：`RESULT= {"delivered":1,"session":"s-old","targets":2,"candidates":2}` | 变异副本精确复现生产故障；真 lib 不抛且单投 1 次 |
| V7 投递三态探针（真 lib） | VERIFIED | `node probe-deliver2.mjs lib/index.js` | 无句柄：`{"delivered":0,"targets":2,"reason":"no_live_agent"}` + `warn … 无可用会话句柄（bound=2）`；followup 抛错：`{"delivered":0,"targets":2,"reason":"followup_failed"}` + `warn … 投递失败 — deliver: boom`；正常：`{"delivered":1,"session":"s-2"} hits=1`（lastActive 1000/2000 时投最近活跃） | 三种路径行为符合契约 |
| V8 build + 契约全量测试 | VERIFIED（首次遇并发写盘暂态红，见下） | `node build.mjs && node --test tests/` | build 前 `md5sum src/index.js lib/index.js` 同为 `610b3dd9081459fcc7c4c8e3095259a1`；build 后仍同；全量 `# tests 56 / # pass 56 / # fail 0`（exit 0，19.9s） | 构建成功，全量 56/56 绿 |
| V9 注册验证（新测试是否被契约命令覆盖） | VERIFIED | 临时副本删 `tests/index.js` 里 `import './runtime-apply.test.mjs'` 后跑 `node --test tests/` | 去掉后 `# tests 53 / # pass 53`；保留时 `# tests 56 / # pass 56` | 3 条运行时用例确实由注册行带入，不是孤立文件 |
| V10 E2E 临时宿主（55321）memory q=她： | VERIFIED | 起 `ELECTRON_RUN_AS_NODE=1 … cli.js --profile web --port 55321 --no-open` → 取日志 token → `curl -c cookies '/?token=…'` → `curl -b cookies '/__lysmor-companion/studio?view=memory&q=她：'` | 登录 `auth_http=303`；无 cookie 控制 `nocookie_http=401`；`HTTP=200`；`ok:true`；`search.ok:true`、`search.path=D:\DSH-PLUGIN\Lysmor\data\livingmemory\livingmemory.db`、`search.total=15`、`items=6`（含 `她：就一句话…` 等） | 200 + 非空，来源为 livingmemory documents |
| V11 E-09 负控与基线 | VERIFIED | 同上 `q=__no_such_word_xyz__` 与 `view=now` | 不存在词：`ok:true`，`query=__no_such_word_xyz__`，`searchTotal=15`，`count=0`；`view=now`：`now_http=200`，`ok:true`，`hasWorkbench:true` | 不存在词 0 条，now 200，无回归 |
| V12 DB 真值对照（独立复核，不走插件代码） | VERIFIED | `node -e` 用 `node:sqlite` 只读打开 `data/livingmemory/livingmemory.db` | `docs_total=15`；`select count(*) … where text like '%她：%'` = `6` | 与 V10 的 total=15 / items=6 完全一致，源于 documents 表 |
| V13 收尾与安全边界 | VERIFIED | `job_kill` 后查端口/进程/配置 | `55321=000`、`netstat 55321` 无 LISTENING；`51049` 仍 `LISTENING pid 73184`；9 服务端口 8002/8003/8005/8006/8007/8009/8010/9455/8791 全部 LISTENING；`llm_config.json` `api_base=http://127.0.0.1:51049/__lysmor-companion/llm/v1`、`_lysmor_managed.at=2026-12-15T12:32:29.950Z` 未变 | 宿主已关、配置未抢占、现役服务未动 |
| V14 审计文档 E-04/E-09 核对 | E-09 已解决；E-04 实质解决、口径有出入 | 读 `dsh-plugin/lysmor-companion/docs/audit-e-plugin-unwired-2026-12-15.md`（仓库根 `docs/` 下无此文件） | E-09 修复项 2（L179）：「改查 documents + 删 8006 文案」两项均落地（`src/index.js:1441` 走 `searchMemoryDocuments`；`src/client.js:895` placeholder 现为「在记忆库（livingmemory documents）里检索…」）。E-04 修复项 1（L181）：「收敛到当前会话/记录未投递 / 返回值落 pollError / 优先 ctx.agents.get(sid)」——单投+日志+返回已做；但「落 pollError」按字面未做（改用独立 `deliverError`），且 `deliverError` 全仓无读取方；未见 `ctx.agents.get` 用法 | E-09 完整解决；E-04 运行时行为解决，可见性未闭环 |

## 变异/探针原始关键输出

```text
# V4 mutation A (rename const liveAgents)
A_EXIT=1
not ok 1 - apply() 后 /studio?view=memory&q=... 不抛 ReferenceError 且 ok:true
  error: 'liveAgents is not defined'   name: 'ReferenceError'
not ok 2 - 投递闭包可执行且只投最近活跃的一个会话（liveAgents 作用域）
not ok 3 - 无可用句柄时投递返回原因且不静默成功
# pass 0 / # fail 3

# V5 mutation B (delete const roots = dataRoots() in view==='memory')
B_EXIT=1
not ok 1 - apply() 后 /studio?view=memory&q=... 不抛 ReferenceError 且 ok:true
  error: |-
    HTTP 200
    500 !== 200
ok 2 / ok 3
# pass 2 / # fail 1

# V6 faithful mutant + probe
THREW: ReferenceError: liveAgents is not defined
# same probe on real lib
RESULT= {"delivered":1,"session":"s-old","targets":2,"candidates":2} a= 1 b= 0

# V7 real lib three-state probe
CASE_noHandle= {"delivered":0,"targets":2,"reason":"no_live_agent"}
CASE_throw= {"delivered":0,"targets":2,"reason":"followup_failed"}
CASE_ok= {"delivered":1,"session":"s-2","targets":2,"candidates":2} hits= 1
LOG_noHandle= warn [她的主动消息] 无可用会话句柄（bound=2），本条只进面板缓存
LOG_throw= warn lysmor-companion: 主动消息投递失败 — deliver: boom

# V8 build + full tests
610b3dd9081459fcc7c4c8e3095259a1  src/index.js
610b3dd9081459fcc7c4c8e3095259a1  lib/index.js
built lib/
1..56 / # tests 56 / # pass 56 / # fail 0

# V10-V12 E2E
auth_http=303 ; nocookie_http=401
HTTP=200 ; ok:true ; search.ok:true ; total=15 ; items=6 ; path=...livingmemory.db
q=__no_such_word_xyz__ → ok:true, count:0, searchTotal:15
now_http=200 ; ok:true ; hasWorkbench:true
docs_total=15 ; q_她：=6
```

## 必须披露的暂态红（环境并发写盘）

build 后**首次**跑 `node --test tests/` 出现 `# pass 53 / # fail 3`（exit 1），3 条红全部是 `recall-alias.test.mjs`，根因不是插件：traceback 指向 `runtime/fish_runtime/lifekernel/standalone_webchat.py:782 IndentationError`（该文件 `ls -l --time-style=full-iso` mtime `2026-12-16 07:31:28`，`git diff --stat` 显示 +528/-60，且有进程正在改）。数秒后 `py -3` 语法通过、`recall-alias` 3/3 绿，重跑全量 56/56 绿。即：该红是**并发写入瞬间的暂态**，非插件缺陷；但若他人此刻复跑契约命令可能遇到同一暂态红，复跑即可。

## 最不可信的一条

**「失败写 `cache.deliverError`（且不再被健康检查清空）⇒ 投递失败/无句柄已可见」** 这一交付口径最不可信。事实：`grep -rn deliverError src/` 只有 3 处写（`:131` 声明、`:1835` 赋值、`:1862` 清空）与 1 处日志拼接（`:1836`），**没有任何读取方**；`buildWorkbench`（`:717/:990`）与面板（`src/client.js:398`）只读 `pollError`，`/studio` 各视图响应也不含 `deliverError`。生产者成立、消费者缺失：用户界面仍看不到「她发了但没人收到」，真实可见面只有 `ctx.console` 日志。

（次不可信：「56 全绿 = 可交付」这一信号本身——新测试确实有判别力，但契约命令会被无关 Python 文件的并发写盘瞬间打红，稳定性依赖外部工作树状态。）

## 仍会炸的路径（若有）

1. **deliverError 只写不读**（同上）：投递失败/无句柄在 UI/接口层面不可查，只留控制台日志。不崩，但「可见性」未闭环。
2. **lastActive 未设时选错会话**：`lastActive` 只在 `agent/pre-step`（`:211`）写入；若句柄仅由 `agent/created` 登记（或插件热重载后先 created 的窗口），`lastActive.get` 全为 0，排序退化为 `Object.keys(store)` 插入序。我的探针实测：未设 lastActive 时投给 `s-old`（store 第一键），设了 1000/2000 才投 `s-new`。不是崩溃，是「最近活跃」语义在冷窗口退化为任意第一键。
3. **lastActive 不随 disposed 清理**：`:1799` 仅 `liveAgents.delete(sid)`，`lastActive` 键只增不减（每会话一条，量级可忽略）。
4. **未发现新的运行时崩溃**：真实 lib 的 `view=memory`、`view=now`、`deliverToSessions` 三态探针均正常；E-04 声明作用域与 E-09 roots 作用域的原始崩溃已消除，且被新测试与变异负控双重覆盖。

## 写入与清理说明

- 只写了本报告文件；临时变异副本与日志均在 `.tmp-verify/` 下自建前缀并已删除（保留他人原有文件）。
- `node build.mjs` 执行前后 `src/` 与 `lib/` 所有文件 md5 一致，未产生内容变更。
