# 插件功能缺口与未接线审计（DSH · dsh-plugin/lysmor-companion）

- 审计对象：`dsh-plugin/lysmor-companion`（src/、lib/、tests/、docs/ 及其调用的鱼脑端点）
- 审计时间：2026-12-15（Asia/Shanghai）
- 硬约束遵守情况：未改任何代码、未 build、未启停宿主、未扫 app.asar / node_modules；本文件是唯一写入。
- 取证方式：三种，缺一不可区分——
  - `代码`：只读源码 + grep（给 file:line）
  - `实测`：在临时目录跑真实 `apply(ctx)` / 真实 route handler（`LYSMOR_COMPANION_DIR` 隔离，不碰 ~/.dsh，不碰宿主）
  - `未验证`：需要宿主进程/鱼脑活体才能确认的，明确标注
- 一次性背景事实：`src/` 与 `lib/` 当前逐字节相同（`cmp` 全部 SAME），故下文只写 `src/` 行号，lib 同位置同内容；`package.json` main 指向 `lib/index.js`。

---

## 一、必查项 1：9 个页签 × 后端路由对照（逐个给结论）

页签清单的唯一事实源是 `src/client.js:286-296`（PANES，9 项；同处注释写「8 模块」，注释与实现差 1，属注释陈旧）。渲染分派在 `src/client.js:1573-1589`（PaneBody）。

| # | 页签(UI 文案) | 客户端实现 | 后端路由（实现文件:行） | 数据签名（参数 / 关键返回） | 结论 |
|---|---|---|---|---|---|
| 1 | 此刻 now | `client.js:314-315` NowView | `src/index.js:1330-1347` `GET /__lysmor-companion/studio?view=now` | 入：`view=now`；出：`workbench,hub,video,pet,hands,services,live2d,notes,alert,chat` | 有路由，且 `buildWorkbench` 内部聚合（`index.js:798-972`） |
| 2 | 会话 session | `client.js:462-537` SessionView | **无 studio view**；用 `GET/POST /__lysmor-companion/rational`（`index.js:609-635`）+ 宿主服务（`client.js:1718-1720` sessions/uiWorkspace/uiSession） | 入：`?session=<sid>`；出：`{ok,session,bound,rational}` | 不需要 studio view（列表来自宿主），路由齐 |
| 3 | 人格 persona | `client.js:540-604` PersonaView | `index.js:1307-1329` `?view=persona` | 入：`view=persona&session=<sid>`；出：`card,sources,section,volatile,parts,injections,commands,note` | 齐；另有独立 `/persona` 路由无 UI 入口（见 G13） |
| 4 | 生命 life | `client.js:679-680` LifeView | `index.js:1348-1351` `?view=life` | 出：`life`(workbench.life：端点优先/文件回落),`live2d` | 齐 |
| 5 | 心迹 memory | `client.js:864-869` MemoryView | `index.js:1352-1362` `?view=memory` | 入：`view=memory&q=<kw>`；出：`memory,decay,recent,graph,search,query` | 齐 |
| 6 | 居所 home | `client.js:1033-1034` HomeView | `index.js:1363-1366` `?view=home` | 出：`house`(workbench.house：8007 端点/文件回落/plan) | 齐 |
| 7 | 创作 gallery | `client.js:1097-1098` GalleryView（写：`1113`、`1118`） | `index.js:1367-1376` `?view=gallery`；写 `POST /data?src=notes`(`1226-1233`)、`POST /data?src=draw`(`1246-1251`) | 出：`gallery,notes,doodles,draw{available,scriptPath,reason}` | 齐（出画在缺脚本时按钮 disabled 且如实标阻塞） |
| 8 | 相伴 companion | `client.js:1237-1238` CompanionView + VideoPanel/PlayPanel/PetPanel/ObsPanel(`1266/1380/1416/1447`) | `index.js:1377-1385` `?view=companion` + `/video/json`(`1504-1507`，白名单 `1494-1495`) + `/pet/json`(`1527-1544`，白名单 `1534-1535`) + `/video/audio`(`1519-1522`) + `/video/look`(`1523-1526`) + `WS /ws/video`(`1486`) | 出：`video{state,settings,status,history,camera},pet{skin,figures,looks,prefs},hands,live2d,notes` | 齐；逐按钮核过 allowlist（见下） |
| 9 | 系统 system | `client.js:1470-1471,1473` SystemView（保存 `1501`、恢复 `1533`） | `index.js:1392-1402` `?view=system` + `/config`(`717-745`) + `/config/restore-fish`(`747-757`) | 出：`services,hub{status,permissions,ops,runtime},hands,fish{health,alert,proactive,today},live2d,configMeta,paths` | 齐；但 `/config` 的写副作用见 G4/G5 |

**「界面能点但后端 404/410」：未发现。** 取证方法与结果：

- 页面按钮的全部 onClick 已枚举（`grep -n onClick src/client.js`，共 44 处），其中发请求的只有 3 类：`API.data?src=*`、`API.videoJson?path=*`、`API.petJson?path=*`，外加 `API.config/restore/rational/videoAudio/videoLook/wsVideo`。
- 代理白名单与按钮实参逐一比对：`act('/api/companion/toggle'|'/api/companion/panic'|'/api/companion/flush')`（`client.js:1371-1373`）⊆ `allowPost`(`index.js:1495`)；`API.petJson?path=/api/skin`（`client.js:1426`）⊆ `allowPost`(`index.js:1535`)。
- 上游真实存在性（非插件内）：8003 路由表 `code/video/server.py:4111-4152`（含 `/api/voice`、`/api/look`、`/api/pet-line`、`/api/pet-touch`、`/api/pet-say`、`/api/her-notes`、`/api/companion/{state,status,toggle,panic,flush}`、`/api/she-state`、`/api/settings`、`/api/camera_source`、`/ws`）；9455 `code/app/petweb/host_server.py:241-249`（`/api/figures`、`/api/skin` GET+POST、`/api/prefs`、`/api/looks`）；8010 `code/lab/hands/hands_server.py:1256-1261`（`/health`、`/hand`、`/actions`，与 `index.js:1067,1190-1191` 一致，`/health` 确实存在，服务体温不会假红）。
- 反向（后端有、界面没入口）是真实存在的，见 G13。

---

## 二、缺口总表（按后果严重度排序）

| # | 缺口 | 位置(file:line) | 证据 | 用户可感知的后果 | 修复代价 |
|---|---|---|---|---|---|
| G1 | **输入坞「她·开/她·关」会顺带翻转「绝对理智模式」**：绑定按钮只提交 `{session,bound}`，而路由把「没给 rational 布尔」当作 toggle | `client.js:1643-1647`（提交 `{session,bound}`）；`index.js:619-629`（`624-625`：`else st.rational = !st.rational`） | `实测`：临时目录跑真实 handler——POST `{session:s1,bound:true}` → `{"rational":true,"bound":true}`；POST `{bound:false}` → `rational:false`。注入后果：`section.js:77-78`（bound+rational → 只返回 RATIONAL_PROMPT）、`section.js:113`（volatile 返回 ''） | 点「她·开」后本会话进入理智模式：**人格卡/生命/记忆/此刻全部零注入**，她只按冷理性规范说话；用户以为「接上她了」，实际恰好把「她」关掉了 | 低（1 行：只有 `typeof body.rational === 'boolean'` 才改 rational；toggle 语义移到显式 `action`） |
| G2 | **push 拉到消息后不投递会话**：只有 `safeLog` + `cache.push` | `index.js:1702-1727`（`1716` safeLog、`1717-1718` cache.unshift/截 20） | `代码`：全仓 `grep session.append|agent.followup` = 0 命中（仅 docs 提到）；`实测`：假鱼脑返回新消息后控制台只有 `info: [她的主动消息] …`，`cache.push` 有值，无任何会话事件。设计上的正解已写在 `docs/dsh-native-conversation-redesign.md:400`（`agent.followup(createUserMessage(...))` 投到已绑定会话） | 她的主动消息**永远不会进入 DSH 会话**；用户不主动打开「此刻」页就完全收不到（README:9 只承诺"通知桥"，README:28 自认兜底未接） | 中（followup + 已绑定门控 + 未绑定回落看板） |
| G3 | **push 冷启动那一次丢弃全部积压；游标只在内存** | `index.js:1708-1711`（`cursor === null` 分支只取 `r.last`，从不消费 `r.items`）；`index.js:1691`（`let cursor = null`，不落盘） | `实测`：首轮 `since=0`，假鱼脑回 `items:[seq5,seq6],last:6` → `cache.push=[]`、无日志、cursor 直接跳到 6；第二轮才收到 seq7 | 宿主重启/插件重载期间她发的消息**被静默吞掉**（README:9 声称 at-least-once，实际跨重启不是）；面板也查不到 | 低-中（首轮也遍历 items；cursor 落 session-state 或独立 json） |
| G4 | **配置写鱼脑有两处入口，POST 绕过「只改自己受管文件」守卫**：`ensureFishLlmApplied` 有 `_lysmor_managed`/`otherAlive` 保护，`POST /config` 直接调 `writeFishLlmConfig` | `index.js:735-739`（直接写）vs `index.js:687`+`config.js:190-204`（带守卫）；无守卫实现 `config.js:151-185` | `实测`：预先放一份**用户自己写的**（无 `_lysmor_managed`）`llm_config.json`，POST `{config:{model:{model:"m2"}},applyFish:true}` → 文件被改写，`default_provider` 从 `my-own-provider` 变成 `dsh-host`，并写入 `_lysmor_managed`（凭据/端点被劫到插件代理） | 用户手写/别的工具写的鱼脑 LLM 配置被**整份覆盖**，鱼脑下一次对话改走本插件代理；多宿主并存时互相抢占（守卫形同虚设） | 低-中（POST 也走 `syncFishLlm/ensureFishLlmApplied`，或显式 `force:true` 才允许覆盖非受管文件） |
| G5 | **`GET /config` 是只读语义却写盘；保存失败仍 200** | `index.js:724`（GET 里调 `syncFishLlm`）→ `config.js:202`（`writeFishLlmConfig`）；失败回执 `index.js:737-739`（`applied:{error}` 但 `ok:true`）；启动自愈失败**完全静默** `index.js:696`；备份失败静默 `config.js:156`；无备份时「恢复」直接删文件 `config.js:224` | `实测`：受管文件 `api_base` 指向已死宿主 → 仅 `GET /config` 后文件被改写（`fishSync:{changed:true,...}`，`api_base` 变为当前宿主） | 打开「系统」页签就会改鱼脑配置（读页面 = 写文件），用户无法预期；写失败时界面显示"已保存"，实际鱼脑没同步 | 低-中（GET 只读、自愈失败写进 `cache.pollError` 面、restore 无备份时拒绝而非删除） |
| G6 | **「桥接令牌」配置项完全无效**：`cfg.bridge.token` 运行期零读取 | 字段 `config.js:260`；真正取 token 的是 `credentials.js:4-14`（credentials 服务或 `FISH_API_TOKEN` env） | `代码`：`grep -rn "bridge.token"` 仅 `config.js:260`（元数据）命中；`index.js` 全部 8 处 token 都来自 `resolveToken(ctx)` | 鱼脑一旦启用 `FISH_API_TOKEN`，用户在配置页填了令牌也没用 → 桥全部 401，而 401 又被吞成「黄灯/主动性停止」（见 G8/G16） | 低（`resolveToken` 追加 `loadConfig().bridge.token` 兜底） |
| G7 | **「鱼脑端口」文案不实**：写"端点发现的第一步"，但 `discoverEndpoint` 从不读插件配置 | 文案 `config.js:259`；发现实现 `bridge.js:17-69`（读 env / 仓库 config.json 的 `ports.chat` / 8898 supervisor / 默认 8001,8788,8791,8899） | `代码`：`bridge.js` 无 `config.js` import；`cfg.bridge.port` 只用于面板取数(`index.js:1069,1306,1463`)，不参与发现 | 用户改端口后：工作台部分数据跟着变，但桥（push/健康/工具）仍打旧端口 → 一半好一半坏，极难判断 | 低（发现候选把 `cfg.bridge.port` 放首位，或改文案） |
| G8 | **`proactive.pollMs` / `proactive.notify` 无效** | 字段 `config.js:282-283`；轮询硬编码 `index.js:1702,1748`（`setInterval(...,6000)`）；通知无实现 | `代码`：`grep pollMs|notify` 仅 config.js 元数据；`实测`：新消息只产生 `console.info` 一行 | 用户在配置页调"轮询间隔"没有任何变化；"新主动消息提示"开关承诺弹提示，实际**从来没有提示**（与 G2 同源） | 低（轮询读配置 + 删掉假开关或真做提示） |
| G9 | **模型三参数未透传**：`maxTokens/temperature/topP` 不影响任何调用 | 字段 `config.js:240-242`；代理调用 `index.js:1623`（`llm.stream({provider,model,system,messages,signal})`，无这三项） | `代码`：`grep maxTokens|temperature|topP` 仅 config.js 命中 | 用户调"单轮最大 token / 温度 / top_p"看不到任何效果（回复长度/风格不变） | 低-中（透传给 `llm.stream`，需确认宿主支持；未验证） |
| G10 | **服务体温硬编码端口**，配置页改面板端口不生效 | `index.js:1060-1070`（`serviceDefs` 全字面量 8002/8003/8005/8006/8007/8009/8010/9455，仅 fish 读 `cfg.bridge.port`） | `代码`：同一文件里 `studioPayload` 用 `cfg.panels.*`(`1304-1401`)、`panelDefs` 用 `cfg.panels.*`(`1674-1677`)，唯 `serviceDefs` 不用 | 把生命面板改到 9005：「生命」页数据正常，但「此刻 · 服务体温」里 8005 那盏灯永远红 → 自相矛盾的假故障 | 低（`serviceDefs` 改读 cfg） |
| G11 | **契约测试命令漏跑一个测试文件** | `tests/index.js:9-13`（只 import 5 个；缺 `recall-alias.test.mjs`） | `实测`：`node --test tests/` → `# tests 36`；`node --test "tests/*.test.mjs"` → `# tests 39`（差的 3 条正是召回别名断言 `tests/recall-alias.test.mjs:22,29,36`） | 召回口语别名（"在不在/没反应/想她"）回归**永远不会被 CI/契约命令发现**，坏了也没人知道 | 低（加一行 import；顺带把 39 写成基线） |
| G12 | **测试覆盖倒挂**：UI 真用的 `/studio`（8 个 view）零断言；有断言的 `/workbench`、`/panel` 恰恰没有 UI 消费者 | 断言分布见下；缺断言路由清单见「三」 | `实测`：逐路径 `grep -rl "__lysmor-companion<path>" tests/` —— `/studio`、`/persona`、`/chat/history`、`/chat/send`、`/media`、`/video/json|audio|look`、`/pet/json`、`/config/restore-fish`、`/ws/*`、`/api/lysmor/*` 全部「(无)」；`/workbench`、`/panel`、`/asset`、`/data` 有测试 | 主数据路由（9 页签里 7 个都走它）改坏了测试全绿；反过来测试维护着无人调用的路由 | 中（补 `/studio` 每 view 的结构断言；删/合并死路由测试） |
| G13 | **后端有接口、界面没入口**（共 11 处），且 `view=node` 处 UI 文案在说谎 | `/workbench` `index.js:974-980`；`/panel` `639-673`；`/persona` `1415-1424`；`/chat/history` `1426-1437`；`/chat/send` `1439-1451`；`?view=node` `1386-1391`；`/data?src=she|video|skin|companionflush` `1185-1204,1252-1255`；`WS /ws/pet` `1487`；`/api/lysmor/{health,today-summary,send}` `546-568` | `代码`：客户端 `API` 表(`client.js:17-32`)与 `grep` 均无这些路径的调用；**文案却说有**：`client.js:860` 写"双击/点击节点可读取 8006 /api/node?id"，而 `client.js:843-861` 的 onClick 只 `setSelected(id)`、只显示"已选节点"，从不发请求 | 用户看到"可以点开节点详情"，点了只高亮一个 id；类目里其它接口则是纯运维/测试面，无人知道存在 | 低（node 详情接一个 fetch；死路由删除或挂调试入口） |
| G14 | **R4 遗留：贴图/语音帧在 DSH 内无承接**，多模态字段无去处 | 帧只计数 `index.js:322-338`；注入只塞 text `index.js:187-193`；LLM 代理丢弃非 text block `index.js:712-715` | `代码`：`blocksOfContent` 只保留 `b.type==='text'`（`713-715`），`textOfContent` 同（`712`）；`grep image_b64` 仅工具入参(`301,312`)。`docs/feature-parity-table.md:196` 已登记为已知阻塞 | 她的 `img`/`voice`/`art` 帧只在工具回执里变成"贴纸/图片×1、语音×1"，DSH 会话里看不到图、听不到声 | 高（要走 DSH 附件/交付物机制，非一行改动） |
| G15 | **7 处静默吞异常会掩盖真实故障**（含"401 被吞"同类） | 见下逐条 | `代码`+`实测`（探针里 401/失败路径已观察） | 故障期间界面"看起来还好"，用户无法自查 | 低（每条都给错误面/日志） |
| G16 | **死代码/重复输出/静默降级** | `index.js:1692`（`cache.pushCursor` 赋值后零读取）；`index.js:106-107`（非 info 级别会打两遍）；`index.js:1130-1132`（宿主无 `registerUpgrade` 时静默 return，WS 面板只会显示"未连接"，无原因） | `代码`：`grep pushCursor` 仅 1 处赋值 | 排障时日志重复、WS 失败无因由、看板拿不到游标 | 低 |

### G15 明细（哪些会静默吞掉真实故障）

| 位置 | 吞掉了什么 | 为什么算真故障 | 判定 |
|---|---|---|---|
| `index.js:238` `catch { /* 写回失败不影响对话 */ }` | `recordTurn`（POST `/api/turn`）任何失败，含 401/404 | 轮次没写回 → today-summary 轮次、主动性决策都看不见这段对话，且无任何痕迹 | **会吞真故障** |
| `index.js:696` `catch { /* 自愈失败不影响插件其它能力 */ }` | 启动期 `syncFishLlm` | 端口变化后鱼脑 LLM 配置没跟上 → 鱼脑侧调用失败，但用户只看到"鱼脑不说话了" | **会吞真故障** |
| `index.js:65` `catch { /* best-effort */ }`（saveStore） | 绑定/理智状态落盘失败 | UI 当场显示成功（返回值来自内存 STORE），重启后状态消失；`session-state.json` 被别的进程/permission 弄坏时完全无感 | **会吞真故障** |
| `bridge.js:98-101`（`if (p.ok) {...} catch {}`） | `/api/proactive-status` 的 401/500/网络错 | 一律变成 `proactive=null` → `triState='yellow'`(`bridge.js:102-105`)，UI 显示"主动性停止"(`client.js:347`)，**原因丢失**（这就是"fish 401 被吞"的同构点） | **会吞真故障** |
| `credentials.js:12` `catch {}` | credentials 服务读取异常 | 静默回落 env → 无 token → 后续全部 401，根因被前置吞掉 | **会吞真故障**（建议至少 safeLog） |
| `client.js:1621` / `1638` `.catch(function () {})` | 输入坞两个开关的状态读 | 路由 500/404 时按钮永久停在旧值（甚至 disabled 永不解锁），用户以为"点了没反应" | **会吞真故障**（UI 侧） |
| `config.js:120` `catch { raw = null }` | 插件配置 JSON 损坏 | 静默回落默认值；下次保存即覆盖损坏文件 → 用户原有设置不可恢复（`tests/config.test.mjs:56-70` 把它当"预期行为"锁定了） | 设计如此，但应给可见提示 |
| `bridge.js:37,39,51,66`；`index.js:768,987,999,1036,1115,1158-1160,1614,1620`；`memory.js:41,73,107`；`persona.js:92`；`life.js:46`；`client.js:304-310,419,434,450-456,1298,1302,1308,1338,1656,1718-1720` | 探测候选、abort、关闭句柄、动画帧、autoplay、宿主服务注入 | 均为"试下一个/尽力而为"性质，有明确降级路径 | 可接受（本审计不计为缺口） |

---

## 三、必查项 3/4/5/6/7/8 的逐条结论

### 3) 绑定开关链：`/rational` 还是 `/lysmor`？状态是否共用？有无语义冲突？

- 链路：`client.js:1646` → `POST /__lysmor-companion/rational` → `index.js:619-628` → `getStore()/saveStore()` → `~/.dsh/lysmor-companion/session-state.json`（`index.js:40-66`）。**不是 `/lysmor` 命令**，两者共用同一份文件与同一 `bound` 字段（`index.js:249-266` 的 `/lysmor on|off|status|preview`）。
- **状态共用：是**（同一 `STATE_FILE`，读侧按 mtime 刷新 `index.js:51-55`，写侧读-合并-原子替换 `56-66`）。**没有第二份状态**。
- **语义冲突：有，且严重**（G1）：路由把"没有 `rational` 布尔"当成"取反 rational"（`index.js:624-625`），而绑定按钮恰恰只发 `{session,bound}`（`client.js:1646`）。实测结果 `bind→rational:true/false` 跟随绑定翻转。正确面（`/lysmor on|off`、`/rational`、`lysmor_rational_mode` 工具）本身都是显式赋值，没有这个问题。
- 另：`view=protocol`/`session` 不需要 studio view，结论见第一张表第 2 行。

### 4) `/chat/*` 剩余端点是否还有消费者？410 之后客户端有无残留？

- `/chat/history`（`index.js:1426-1437`）：**零消费者**。客户端 `API.chatHistory`（`client.js:19`）定义了但从未 fetch（`grep -n "API.chatHistory"` 只命中定义行）。`此刻` 页的"最近对话"走的是 `?view=now` 里的 `readChat`（`index.js:1344`）。
- `/chat/send`（`index.js:1439-1451`）：返回 410 + `movedTo:dsh-native-session`，这是**有意保留的墓碑**；客户端 `API.chatSend`（`client.js:20`）同样只有定义、无调用 → **残留只有这两个死常量**，没有还在发请求的代码。
- 结论：410 之后没有调用残留；但两个死常量 + 一个无消费者的 history 路由建议一并删除（否则下一个维护者会以为还有第二对话入口）。

### 5) R4 遗留（贴图/语音 / 多模态字段）

- 无承接，已列 G14。补充三个具体位置：`index.js:322-338`（img/voice/art 只统计数量并提示"完整 NDJSON 帧可经 /api/lysmor/send 获取"，而该路由无任何消费者 = G13）；`index.js:187-193`（pre-step 注入只有 `content:[{type:'text',text}]`）；`index.js:712-715`（LLM 代理把非 text block 静默过滤）。
- 项目自身已如实登记：`docs/feature-parity-table.md:196`「贴图/语音帧无法在 DSH 会话内表达 … 多模态表达暂缺」。本审计确认该登记**至今仍然成立**。

### 6) 空 catch 全景

- 全仓空 catch 总数：`bridge.js` 7、`index.js` 21、`client.js` 22、`config.js` 1、`credentials.js` 1、`memory.js` 2、`persona.js` 1、`life.js` 1（`grep -n "catch {}|catch (e) {}|catch { /*"`）。
- 需要处理的是上表 G15 的 7 条；其余是"试下一个候选/abort/关句柄"的有意降级，不计入缺口。

### 7) 测试覆盖盲区

| 项 | 结论 | 证据 |
|---|---|---|
| 漏 import | `tests/index.js:9-13` 漏 `recall-alias.test.mjs` | `node --test tests/`=36，`node --test "tests/*.test.mjs"`=39（G11） |
| 完全无断言的后端路由 | `/studio`(全部 8 view)、`/persona`、`/chat/history`、`/chat/send`、`/media`、`/video/json`、`/video/audio`、`/video/look`、`/pet/json`、`/config/restore-fish`、`/config`(POST 行为)、`/ws/video`、`/ws/pet`、`/api/lysmor/{health,today-summary,send}` | 逐路径 grep tests/（见 G12 证据） |
| 只查字符串、不查行为的断言 | `tests/config.test.mjs:72-80`（对 `src/index.js`/`lib/index.js` 正则匹配 `auth: 'anonymous'`、`llmCallerAllowed(req)`，**不验证实际放行/拒绝**）；`tests/tabs-contract.test.mjs:130-153`（源码包含 `sidebarRightTabs.register`、无 iframe 等标记） | 两处均为 `assert.match/assert.ok(src.includes(...))`，路由行为未被执行 |
| 真实行为断言但取值绑死本机数据 | `tests/workbench.test.mjs:52`（`d.memory.items.length === 15`）、`:40`（`d.life.kind==='endpoint'`，要求 8005 在跑） | 换机器/换库即红，属"环境依赖型断言"，会把真回归淹没在噪声里 |
| 覆盖倒挂 | 有断言的是 `/workbench`（UI 不调用）、`/panel`（UI 不调用）；UI 真用的 `/studio` 无断言 | 同 G12 |

### 8) 配置写入面（`/config` 与 `ensureFishLlmApplied`）

- **写入路径不是一处，是三处**，且语义不同：
  1. `config.js:151-185` `writeFishLlmConfig`：无条件重写（每次换 `_lysmor_managed.at` 时间戳 → **不是字节幂等**，但是行为幂等）。
  2. `config.js:190-204` `ensureFishLlmApplied`：有 `_lysmor_managed`/`in-sync`/`otherAlive` 三道守卫，**行为幂等**；被 `index.js:687` 的 `syncFishLlm` 使用，触发点两处：`GET /config`(`724`) 与启动自愈(`691-699`)。
  3. `config.js:218-226` `restoreFishLlmConfig`：有 `.lysmor-bak` 就回填，**没有备份且文件存在时直接 `unlinkSync`**（`224`）——配合 `config.js:156` 备份失败静默，存在"本该恢复却删掉"的路径。
- **幂等性**：`ensureFishLlmApplied` 幂等（`have===want` 早返回）；`writeFishLlmConfig` 语义幂等、字节不幂等；`POST /config` 路径**每次都写**（`autoApply` 默认 true，`index.js:735`），哪怕模型没变。
- **失败是否只记日志不报错**：三种情况各不同——`POST /config` 把异常塞进 `applied:{error}` 但 HTTP 仍 `ok:true`（`737-739`，界面会说"已保存"）；`GET /config` 塞进 `fishSync.reason`（`724`，可见）；**启动自愈 `696` 完全静默**。另有 `index.js:65` `saveStore` 静默（绑定状态可能没落盘）。

---

## 四、风险排序（只能修 3 个，修哪 3 个，为什么）

| 排名 | 缺口 | 为什么是它 | 不修的代价 |
|---|---|---|---|
| 1 | **G1 绑定开关副作用翻转理智模式** | 命中产品最核心卖点（"她是被注入的人格"），且触发路径是用户每天点的按钮；一行可修、可回归 | 用户点"她·开"得到的恰好是"没有人格的她"——功能看起来能用，实际是反的，比报错更糟 |
| 2 | **G4 + G5 配置写入面越权/读副作用** | 唯一会**破坏用户既有资产**的缺口（覆盖用户自写 `llm_config.json`，且无备份时会删文件）；且 `GET` 写盘违反最小惊讶 | 一次误点"保存配置"就把用户/别的工具的鱼脑 LLM 配置整份替换；恢复功能在缺备份时反向删文件 |
| 3 | **G2 + G3 主动消息不投递 + 冷启动丢积压** | 唯一"她的输出对用户不可见"的断链，且丢数据是静默的；修法在 `docs/dsh-native-conversation-redesign.md:400` 已有定稿方案 | 主动性系统等于白跑：她发了，用户收不到；宿主重启还吞掉积压，事后无法追查 |

> 备选第 4：G6（`bridge.token` 无效）——若目标环境启用了鱼脑 token，它会瞬间升级为"整个插件数据全空 + 401 被吞成黄灯"，优先级取决于部署形态。

---

## 五、修复顺序建议（含验证方式）

1. **G1**（低代价、最高收益）：`index.js:624-625` 改为仅显式布尔生效；回归：`POST {session,bound:true}` 后 `rational` 必须保持原值；并补一条测试（现有 `tests/workbench.test.mjs:123-143` 只测了"带 rational 的 POST"与"缺 session 400"，恰好漏掉这个 case）。
2. **G4/G5**（先止血）：`POST /config` 走 `ensureFishLlmApplied`；`GET /config` 改只读；`restore` 无备份时返回错误而非 `unlink`；自愈失败写入可见错误面。回归：用本审计的假配置目录探针（用户自写文件必须保持 `default_provider` 不变；GET 前后文件 mtime 必须不变）。
3. **G3 → G2**（先止丢数据，再接投递）：首轮也消费 `items`；`cursor` 落盘；再用 `agent.followup` 投到已绑定会话并做未绑定回落。
4. **G6/G7**（配置真相）：`resolveToken` 读 `bridge.token`；`discoverEndpoint` 把 `cfg.bridge.port` 置首或改文案。
5. **G11**（一行）：补 `import './recall-alias.test.mjs'`，并把契约基线从 36 改 39。
6. **G12**（防回归）：给 `/studio` 每个 view 补结构断言（`ok:true` + 关键键存在 + 未知 view 返回 `ok:false`）；把 `workbench.test` 里绑死本机数据的断言（15 条记忆、8005 必在跑）改成"形状断言 + 可达时校验取值"。
7. **G8/G9/G10**（配置效果）：轮询读 `pollMs`、`serviceDefs` 读 `cfg.panels`、模型参数透传或改文案为"鱼脑侧生效"。
8. **G13/G14/G16**（清账）：node 详情要么接线要么删文案；死路由/死常量删除；`pushCursor`、`safeLog` 双打、WS 静默降级修掉。G14 按文档已登记，单独排期（需 DSH 附件机制）。

---

## 六、未验证清单（不臆断）

| 项 | 为什么未验证 |
|---|---|
| 宿主 `llm.stream()` 是否接受 `maxTokens/temperature/topP` | 需读宿主实现，本次硬约束不扫 app.asar；G9 只断言"插件没传" |
| 宿主 `agent.followup` / `session.append` 的确切签名与调用限制 | 同上；仅以 `docs/dsh-native-conversation-redesign.md:107,238,400` 的记录为设计依据 |
| `registerUpgrade` 缺失时 WS 面板的真实表现 | 需在无该能力的宿主上跑；G16 只断言"会静默 return" |
| `docs/feature-parity-table.md:195` 的"鱼脑 LLM 走代理 401"当前是否仍复现 | 需宿主 + 鱼脑活体；本审计只确认"该文档把它登记为已知阻塞" |
| 8005/8006/8007/8009 的取数契约 | 本审计只核到插件侧调用点与 `workbench.test` 的真实断言；未逐端点读服务实现（8003/9455/8010 已读路由表，见第一张表） |
