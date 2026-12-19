# verify-batch21 · 独立蓝军复核：全功能接口实测（2026-12-16 13:05–13:22 结论）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核时间：2026-12-16 13:17–13:22（Asia/Shanghai）
- 角色：独立验证者（蓝军），只读取证。
- 边界：未执行 `git reset/checkout/clean`；未 kill 8791/51049；未改 `llm_config.json`；未改源码/数据；未读用户浏览器 cookie/token；未尝试绕过 51049 鉴权。唯一落盘是本报告（探针脚本写在系统 Temp，不在仓库）。
- 被复核对象：`docs/plan-g-2026-12-15.md` 第 37 节（13:05–13:20 的「全功能接口实测」结论）。

## 0. 总览

| # | 复核项 | 结论 | 关键证据 |
| --- | --- | --- | --- |
| 1 | 9 服务接口实测与三条断言 | **VERIFIED（附报告端点名小错）** | 9 端口全 LISTENING；根 8×200 + 8010 404；`/api/look` `/api/live2d_arch` GET 405 且仅 `add_post`；8010 root 404 为既有设计 |
| 2 | 空图谱=已接受决策而非新断链 | **VERIFIED（措辞附注）** | E-09 行 + `searchMemoryDocuments` 已落地；全仓无 graph_nodes/memory_atoms 写入者；7 表只读计数；`lysmor_memory` 实测命中 |
| 3 | 插件软链 + lib sha + 「磁盘最新」 | **VERIFIED（附一个前提）** | desktop/web 两个 profile 均软链到工作区；11 个 `lib/*.js` sha 全同；`src/*.js` 与 `lib/*.js` 逐字节相同；build 是复制 |
| 4 | DSH Web 51049 不可达（401） | **VERIFIED** | `/`、`/api/status`、`/__lysmor-companion/panel` 均 401；未绕过 |
| 5 | 回归 + md5 + 现役状态 + ETA | **PARTIAL（py 275 而非 270，其余全对）** | py **275 tests OK**（并发新增 5 条）；node **74/74**；md5 `08e7a751...` 未变；asleep=true/energy=0.613/loneliness=0.32；ETA≈15:24:48 |

---

## 1. 接口实测复现（自写脚本，HTTP GET）

探针脚本：`C:/Users/Administrator/AppData/Local/Temp/verify_batch21_probe.py`（`http.client` 直连 127.0.0.1，超时 5s；仅 GET，不写任何状态）。

### 1.1 监听面

`netstat -ano | grep LISTENING`：8002/8003/8005/8006/8007/8009/8010/9455/8791 **9 个端口全部 LISTENING**。
服务进程与 cwd（psutil 只读）：
- 8003 PID 78972 → cwd `code/video`，`server.py`（即 `code/video/server.py`）
- 8009 PID 72488 → cwd `code/hub`，`server.py`
- 8010 PID 88504 → cwd `code/lab/hands`，`hands_server.py`（不是 `services/hands/server.py`）
- 8791 PID 87548 → cwd `runtime/fish_runtime/lifekernel`，`standalone_webchat.py`
- 8002 PID 71104 → cwd `code/art`，`gallery_server.py`

### 1.2 状态码明细（GET）

| 端口 | 路径 | 状态 | 备注 |
| --- | --- | --- | --- |
| 8002 | `/` | 200 | text/html 3644B |
| 8003 | `/` | 200 | html 5465B |
| 8003 | `/api/companion/state` | 200 | json |
| 8003 | `/status` | **404** | 无此路由（见 1.3 报告笔误） |
| 8003 | `/api/companion/status` | 200 | json `{history:0,idle:null,pending:0}` |
| 8003 | `/her-notes` | 200 | html |
| 8003 | `/api/history` | 200 | json |
| 8003 | `/api/camera_source` | 200 | `{"source":"pc"}` |
| 8003 | `/api/look` | **405** | `405: Method Not Allowed` |
| 8003 | `/api/live2d_arch` | **405** | `405: Method Not Allowed` |
| 8005 | `/` | 200 | html |
| 8005 | `/api/state` | 200 | json 2978B |
| 8006 | `/` | 200 | html |
| 8006 | `/api/graph` | 200 | `{"nodes": [], "links": []}` |
| 8006 | `/api/stats` | 200 | nodes 0 / edges 0 / atoms 0 / memories 23 |
| 8006 | `/api/recent` | 200 | items |
| 8006 | `/api/decay` | 200 | json |
| 8006 | `/stats` `/recent` `/decay` | **404** | 报告里写成裸路径，实为 `/api/*` |
| 8007 | `/` | 200 | html |
| 8007 | `/api/house` | 200 | json |
| 8009 | `/` | 200 | html 175993B |
| 8009 | `/api/ping` | 200 | `{ok:true}` |
| 8009 | `/api/status` | 200 | json（含各服务 ok） |
| 8009 | `/permissions` | 200 | html |
| 8009 | `/api/permissions` | 200 | json |
| 8009 | `/api/life` | 200 | json |
| 8009 | `/api/art` | 200 | json `{ok:true,items:[]}` |
| 8009 | `/api/ops` | 200 | json |
| 8009 | `/life` `/art` `/ops` | **404** | 报告里写成裸路径，实为 `/api/*` |
| 8010 | `/` | **404** | `{"ok": false, "error": "not found"}` |
| 8010 | `/health` | **200** | `{"ok": true, "stopped": false}` |
| 8010 | `/hand` | **200** | `{"ok": true, "physical_actions": [...]}` |
| 9455 | `/` | 200 | html 1865B（桌宠 · OBS） |
| 8791 | `/` | 200 | html 25409B |
| 8791 | `/api/health` | 200 | `{ok:true,mode:standalone,port:8791}` |
| 8791 | `/api/system-alert` | 200 | json |
| 8791 | `/api/proactive-status` | 200 | `{ok:true,live:true,...}` |
| 8791 | `/api/field-audit` | 200 | 见 1.4 数值差异 |
| 8791 | `/api/today-summary` | 200 | json |
| 8791 | `/system-alert` `/proactive-status` `/field-audit` `/today-summary` | **404** | 报告里写成裸路径，实为 `/api/*` |

### 1.3 三条断言核对

1. **「9 服务里 8 个活」**：9/9 进程都在监听；8 个根 `/` 返回 200；8010 根 `/` 返回 404 **但 `/health` `/hand` 均 200**——8010 服务本身是活的，只是根无页面。措辞上「8 个活」不准确，应为「9 个服务均在监听；8 个根 200，8010 根 404」。
2. **「8010 根 404 属既有」**：**成立**。运行的是 `code/lab/hands/hands_server.py`，其 `do_GET` 只登记具体路径，其余（含 `/`）落到 `self._json({"ok": false, "error": "not found"}, 404)`（该文件 L1313）；且 `docs/plan-g` D-20（L344：「8010 根 404 属真版无状态页，预期」）、`docs/fix-plan-2026-12-15.md:268`、batch11–14 报告均已记录为既有行为。
3. **「8003 的 `/api/look` 与 `/api/live2d_arch` 是 `add_post` 的 POST-only 路由（GET 405 正确）」**：**成立**。运行代码 `code/video/server.py` 仅 `app.router.add_post("/api/look", api_look)`（L4180）与 `app.router.add_post("/api/live2d_arch", api_live2d_arch)`（L4182），全文件无这两个路径的 `add_get`；aiohttp 对方法不匹配返回 405（非 gate_middleware 的 401/403），实测响应体就是 `405: Method Not Allowed`。

### 1.4 报告端点名/数值的小错（不影响结论）

- 报告表里多处漏写 `/api/`：8003 `/status` `/history` 实际 404（真实路径 `/api/companion/status`、`/api/history`）；8009 `/life` `/art` `/ops` 404（真实 `/api/life`、`/api/art`、`/api/ops`）；8006 `/stats` `/recent` `/decay` 404（真实 `/api/*`）；8791 `/system-alert` 等 4 条 404（真实 `/api/*`）。**结论「服务活」不变，但报告里的路径清单需要更正**。
- 报告副产物写 `/api/field-audit` → `total 180 / moved 0 / frozen 179`；本轮 13:18–13:21 实测为 `total 180 / moved 18 / frozen_count 161`。该接口按其设计会刷新基线文件，数量随抓取时刻/窗口变化；若引用需标注抓取时刻（非本轮 5 项验收内容，仅提示口径）。

---

## 2. 空图谱是否为已决策（E-09）

### 2.1 E-09 行原文

`docs/plan-g-2026-12-15.md:24`：
> | **E-09** | 心迹检索永远 0 条（查 8006 图谱节点，graph_nodes=0） | 检索改走 `searchMemoryDocuments`（livingmemory documents，与注入/工具同一张表） | `query=""` → 15 条；`query="她："` → 5 条命中 |

### 2.2 绕开方案确已实施且已验证

- 插件源码：`dsh-plugin/lysmor-companion/src/index.js:1531-1537` memory 分支注释「E-09：心迹检索改搜 documents（记忆真值表），不再搜 8006 图谱节点（graph_nodes=0 恒空）」并调用 `searchMemoryDocuments(...)`；`src/memory.js:85-110` 只读打开 `livingmemory.db` 的 `documents` 表按子串检索。
- 前轮独立验证：`docs/verify-g-plugin-2026-12-15.md` R6（VERIFIED：`q=她：`→ total 15 / count 6；工具输出命中 5 条）；`docs/verify-g-plugin2-2026-12-15.md` V3/V14（VERIFIED：memory 分支内 `roots` 已声明，`searchMemoryDocuments` 真表检索；placeholder 文案已改）。
- 本轮运行时实测（13:19）：`lysmor_memory(q="她：", limit=10)` → `命中 10 条（库 ...livingmemory.db，总 23 条）`；无 q → 最近 3 条，总 23 条。检索链路可用（当前总数已从 E-09 时的 15 条增长到 23 条，命中数随之变化属正常）。

### 2.3 全仓写入者排查

- `grep -rn 'graph_nodes'` / `'memory_atoms'` 全仓（排除 .git）：除 `code/brainviz/server.py` 的 **SELECT**、`code/tools/memory_growth.py` 的只读统计、测试建表 `tests/measure-recall.mjs`（`CREATE TABLE graph_nodes/memory_atoms`，仅临时库）与文档外，**没有任何写入点**。
- `grep -rn 'INSERT INTO'`（.py/.js/.mjs/.sql，排除 node_modules/.git）：全部只写 `documents` / `messages` / `users` / `sessions` / `settings` / FTS 表（`livingmemory_memories_fts` 等），**没有任何一条写 `graph_nodes` 或 `memory_atoms`**；也无 `REPLACE INTO graph_nodes/memory_atoms` 或动态表名拼接写入。
- 只读查库（`file:...?mode=ro`）：`documents=23`、`graph_nodes=0`、`graph_edges=0`、`memory_atoms=0`。
- 8006 运行态：`/api/graph` = `{"nodes":[],"links":[]}`；`/api/stats` = `nodes 0, edges 0, atoms 0, memories 23`。

### 2.4 判定：**站得住**（判定成立，措辞可再钉一句）

- 「不是新断链」成立：图谱三张表从未有过写入者/写入记录（历史审计 `docs/audit-f-algorithm-intent-2026-12-15.md:289`、`docs/research/2026-12-15-runtime-survey.md:100` 也记 0 行），本轮没有任何回归把它打空；而检索这一真实功能已通过 E-09 改走 `documents` 并实测可用。
- 小保留：严格说 `docs/plan-g` 的 E-09 只写了「检索改走 documents」，**没有一句显式写「接受图谱永久留空、不做 atomizer」**。「已接受决策」是把「文档化绕开 + 恒空且无写入者」推论为决策；作为「非新断链/无需本轮修」的结论足够稳，但若要让口径无可挑剔，建议在 plan 里补一行显式「图谱留空为接受项」（本蓝军不改文档，仅提示）。

---

## 3. 插件软链与 lib sha

### 3.1 软链

`ls -la ~/.dsh/profiles/desktop/node_modules/`：
```
lrwxrwxrwx 1 Administrators None 48 Dec 14 09:16 dsh-lysmor-companion -> D:\DSH-PLUGIN\Lysmor\dsh-plugin\lysmor-companion
```
`readlink -f` / `pwd -P` 解析到 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`。
额外发现：`~/.dsh/profiles/web/node_modules/dsh-lysmor-companion` 也是指向同一目标的软链（Dec 14 12:35），两 profile 均无独立副本。

### 3.2 lib/*.js sha256 对比（profile 路径 vs 工作区同名文件）

11/11 全部相同（经软链同一 inode，一致性成立）：
```
SAME lib/bridge.js aad58eecb0d7d83d      SAME lib/client.js 1a7a49999873ec6e
SAME lib/config.js dfb1e758bd1fd83d      SAME lib/credentials.js cd7a3ef273b19d23
SAME lib/index.js 83e84e2e9719a6c3       SAME lib/life.js 1d778c4485560e95
SAME lib/media.js c2d5ce8dc4484dbb       SAME lib/memory.js 4e9c6f449f268367
SAME lib/persona.js cdb291fd151685b7     SAME lib/section.js f6e0283bec0ff7e7
SAME lib/snapshot.js 5a2aa71072f7623e
```
补充：`src/*.js` 与 `lib/*.js` 逐字节相同（11/11）；`package.json` 的 `main`/`exports` 指向 `./lib/index.js`；`build.mjs` 只是把 `src/` 复制到 `lib/`。

### 3.3 对「磁盘代码永远最新、只需重载宿主」的判断

**基本准确，但有两个前提要钉**：
1. 软链成立、两 profile 都指工作区、当前 `src == lib` 逐字节相同 → 不存在「profile 里另存旧副本」导致的漂移；磁盘就是唯一事实源。
2. 但「永远最新」只对「已构建产物」成立：`build.mjs` 是手工复制（`node build.mjs`），若只改 `src/` 不跑 build，`lib/` 就会旧于 `src/`（当前恰好同步）。运行中的宿主进程把旧模块留在内存里，改盘后必须触发重新 import（重载/重启宿主）才生效；「只需重载宿主」成立的前提也是 DSH 真的重新加载模块。本轮未验证 DSH 热重载行为（51049 401，不绕鉴权），只证「磁盘无漂移」。

---

## 4. DSH Web 51049 不可达

`curl -s -o /dev/null -w '%{http_code}'`（仅 GET，无 token/cookie，未尝试任何绕过）：
```
http://127.0.0.1:51049/                          -> 401
http://127.0.0.1:51049/api/status               -> 401
http://127.0.0.1:51049/__lysmor-companion/panel -> 401
```
**独立确认：不可达（401），与报告一致。**

---

## 5. 回归

### 5.1 Python 单测

命令：`py -3 -X utf8 -m unittest discover -s tests`（cwd `D:\DSH-PLUGIN\Lysmor`）
```
Ran 275 tests in 1.348s
OK
```
**是 275 OK，不是 270 OK。** 差异原因（非失败/非回归）：`tests/test_check_features.py` mtime `13:18:07`，含 **5** 条 `def test_`；`tests/test_emotion_single_source.py`（13:08:03）、`tests/_isolation.py`（13:13:22）也在窗口内被并发修改；本轮全仓 `def test_` 合计正好 275。即 batch20 的 270 是较早的快照，13:05–13:22 之间测试在并发增加。**结论：全绿（275/275），但「270」数字已过时，需更新。**

### 5.2 插件 Node 测试

命令：`cd dsh-plugin/lysmor-companion && node --test tests/`
```
# tests 74
# pass 74
# fail 0
# cancelled 0
# skipped 0
```
**74/74 pass，与报告一致。**

### 5.3 llm_config md5

`md5sum runtime/fish_runtime/llm_config.json` = `08e7a751fa667b668af56ad14c76d82d`（与 batch9/9b/9c 记录基线一致，未变；文件 mtime 仍为 08:57）。

### 5.4 现役状态 + 醒来 ETA

8005 `/api/state`（13:21:09 抓取）：
```
asleep    = true
energy    = 0.613
loneliness= 0.32
sleep_kind= ""   wake_after = 0.0   groggy_until = 0.0
```
ETA 推算（与既往批次同口径：阈值 `energy>=0.85`、`SLEEP_RECOVER_PER_HOUR=0.115`，`runtime/fish_runtime/lifekernel/life_tick.py:48,163`）：
- `(0.85 - 0.613) / 0.115 = 2.061 h` → 以 13:21:09 为基准 **约 2026-12-16 15:24:48**（每 tick 重算，互动/自理会改变；与既往 ~15:23–15:24 吻合）。

---

## 6. 关键疑点清单（给 lead）

1. **报告端点清单需更正**：多处漏 `/api/` 前缀而实测 404（8003 `/status` `/history`；8009 `/life` `/art` `/ops`；8006 `/stats` `/recent` `/decay`；8791 `/system-alert` `/proactive-status` `/field-audit` `/today-summary`）。三条款核心结论不受影响。
2. **「8 个活」措辞不准**：8010 服务本身活（`/health` `/hand` 200），只是根 `/` 无路由；9 个服务均在监听。
3. **py 回归是 275 OK 而非 270**：`tests/test_check_features.py`（13:18，5 条）等并发新增，全绿但数字要更新。
4. **field-audit 数值与报告不一致**：报告 180/0/179 vs 本轮 180/18/161（接口会刷新基线、随时间变化）；引用需标时刻。
5. **E-09「已接受决策」是合理推断而非显式决策句**：结论（非新断链/已绕开）站得住；建议 plan 补一句显式「接受图谱留空」。

## 7. 复现命令（只读）

```
# 端口/监听
netstat -ano | grep LISTENING
# 探测脚本（临时文件，不在仓库）: C:/Users/Administrator/AppData/Local/Temp/verify_batch21_probe.py
py -3 -X utf8 C:/Users/Administrator/AppData/Local/Temp/verify_batch21_probe.py
# 图谱写者
grep -rn 'graph_nodes\|memory_atoms' . | grep -v .git/
grep -rn 'INSERT INTO' --include=*.py --include=*.js --include=*.mjs --include=*.sql . | grep -v node_modules
# 只读计数
py -3 -X utf8 -c "import sqlite3;c=sqlite3.connect('file:data/livingmemory/livingmemory.db?mode=ro',uri=True);print(c.execute('select count(*) from documents').fetchone(),c.execute('select count(*) from graph_nodes').fetchone(),c.execute('select count(*) from memory_atoms').fetchone())"
# 软链/sha
ls -la ~/.dsh/profiles/desktop/node_modules/ | grep lysmor
sha256sum dsh-plugin/lysmor-companion/lib/*.js
# 鉴权
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:51049/
# 回归
py -3 -X utf8 -m unittest discover -s tests
cd dsh-plugin/lysmor-companion && node --test tests/
md5sum runtime/fish_runtime/llm_config.json
```