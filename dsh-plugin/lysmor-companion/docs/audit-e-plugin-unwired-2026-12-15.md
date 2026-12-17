# 插件中断链路与未接线审计（E 轮 · DSH 插件 / 宿主集成 / UI）

- 审计对象：`dsh-plugin/lysmor-companion/src/*.js`（`lib/` 为 `build.mjs` 逐字节拷贝产物，本轮 `cmp` 11 个文件全 SAME，故只写 `src/` 行号），以及插件与宿主的交互契约。不审 Python 服务内部。
- 时间：2026-12-15（Asia/Shanghai）。方法：只读源码 grep + 只读 GET 活体探测（127.0.0.1:51049 宿主 / 8791 鱼脑 / 8006 脑图）+ 与第三方已实测实现 `@tdb/agemem-dsh`（`~/.dsh/profiles/settingsprobe/node_modules/@tdb/agemem-dsh`）对照宿主契约。唯一写入=本文件。
- 活体事实（本次实测）：宿主对插件所有 `webServer.register` 路由默认 `auth:'required'`——无 cookie 的 GET 全部 `401 unauthorized`，只有 `llm/v1/health` 声明 `anonymous` 回 `403 forbidden`（缺 Bearer）→ 认证闸门生效，非缺陷。
- 关键背景（未读 `app.asar`，宿主 pre-step/section 语义以 agemem 注释中记录的实测结论为准，并在「未验证清单」留边界）。

## 0. 结论摘要（先看这 5 条）

1. **E-01（P0）稳定前缀被宿主按会话冻结，但两个中途开关立即生效**：宿主只在会话建立/compaction 时取 `systemPrompt.section` 文本（agemem `dist/config.js:69`「section text is frozen; only compaction invalidates it」；本插件 `section.js:3` 自己也这么写）。结果是：会话中途点「理智·开」→ `volatile` 立即停（`index.js:206`、`section.js:113`），而 `RATIONAL_PROMPT` 进不了已冻结的前缀 → 用户得到「人格卡还在、状态没了、理性规范也没来」；中途点「她·开」→ 前缀里的 `section` 仍是冻住的空串（`section.js:77`），只剩 volatile → **没有人格卡的“她”**。
2. **E-09（P1）心迹页最显眼的检索框是假功能**：输入走 `8006 /api/search`（查图谱节点），实测 `8006 /api/graph`=`{"nodes":[]}`、`/api/search?q=你好`=`{"items":[]}`，而她 15 条真记忆在 `livingmemory.db documents`（`memory.js:82-83` 自己写明 graph_nodes=0）。搜任何词永远 0 条。
3. **E-03（P1）volatile 每轮全量重发并永久落盘**：agemem 记录宿主会把它落成 `user/message` 永久留在历史（`volatile.js:7-12`），但 lysmor 只在「同一 turn」去重（`index.js:225`），无跨轮抑制、无字符上限 → 同一份「快照+生命+8条记忆」每轮追加一份且写进历史。
4. **E-04（P1）主动消息广播给全部已绑定会话，且投递失败/无句柄不可见**：`deliverToSessions` 遍历 store 里所有 `bound && !rational`（`index.js:1797`，当前 `session-state.json` 有 **8 个 bound**）→ 同一句推 8 个会话；调用处 `deliverToSessions(item)` 丢弃返回值（`index.js:1841`），`!agent.followup` 直接 `continue` 无日志（`:1801`）→ “targets>0 但 delivered=0”零痕迹。
5. **E-16/E-15（P2）配置页有 5 个死字段还在承诺行为**：`model.maxTokens/temperature/topP` 不传给宿主 `llm.stream`（`index.js:1698`）；`proactive.pollMs/notify` 从未被读，轮询硬编码 6000ms（`:1821`）；`restore-fish` 有 `.lysmor-bak` 时无条件覆盖当前 `llm_config.json`（`config.js:260-264`）。

## 1. 双向接线表

### 1A. `webServer.register` / `registerUpgrade` / `connection.fetch` 每个 path → 谁调用

| 路由（method） | 注册位置 | 页面/client 调用方 | 真实状态 |
|---|---|---|---|
| `/__lysmor-companion/studio`（GET） | `index.js:1476` | `client.js:315,543,680,869,1034,1098,1238,1471,1668`（9 个页签里的 7 个） | 在用，主力数据路由 |
| `/__lysmor-companion/rational`（GET/POST） | `index.js:650` | `client.js:472,1621,1626,1638,1646`（输入坞「她·开」「理智·开」+ 会话页） | 在用 |
| `/__lysmor-companion/config`（GET/POST） | `index.js:784` | `client.js:1473,1501`（系统页） | 在用 |
| `/__lysmor-companion/config/restore-fish`（POST） | `index.js:816` | `client.js:1533`（API.restore） | 在用 |
| `/__lysmor-companion/data`（GET/POST） | `index.js:1329` | `client.js:1113(src=notes POST),1118(src=draw),1386(src=playalong GET),1392→1408/1411(src=pettouch/petsay)` | 部分在用；`src=doodles/live2d/she/video/notes(GET)` 与 POST `companionflush/skin` 无客户端调用（见 E-12） |
| `/__lysmor-companion/asset`（GET） | `index.js:1347` | 间接：服务端下发 `url:'/__lysmor-companion/asset?name=…'`（`index.js:936`）→ `client.js:1125,1159` 渲染 | 间接在用 |
| `/__lysmor-companion/media`（GET） | `index.js:1524` | `client.js:1125,1134,1135,1159`（`API.media?src=doodle`） | 在用 |
| `/__lysmor-companion/video/json`（GET/POST） | `index.js:1575` | `client.js:1348,1398,1399`（toggle/panic 等） | 在用 |
| `/__lysmor-companion/video/audio`（POST） | `index.js:1590` | `client.js:1335` | 在用 |
| `/__lysmor-companion/video/look`（POST） | `index.js:1594` | `client.js:1318` | 在用 |
| `/__lysmor-companion/pet/json`（GET/POST） | `index.js:1598` | `client.js:1426`（保存外观） | 在用 |
| `/__lysmor-companion/ws/video`（upgrade） | `index.js:1556` → `registerWsBridge` | `client.js:1290`（`new WebSocket(API.wsVideo…)`） | 在用 |
| `/__lysmor-companion/ws/pet`（upgrade） | `index.js:1557` → `registerWsBridge` | **无**：`API.wsPet` 仅定义（`client.js:31`），全文件零引用 | 死路由 |
| `/__lysmor-companion/llm/v1/health`（GET, anonymous） | `index.js:1634` | 无前端；`config.js:253 probeFishLlmProxy` 调；测试 `config.test.mjs:72` | 在用（服务间） |
| `/__lysmor-companion/llm/v1/chat/completions`（POST, anonymous） | `index.js:1645` | 无前端；鱼脑 `llm_config.json` 的 `provider_sources[0].api_base`（`config.js:171`） | 在用（鱼脑→插件→宿主 `llm.stream`） |
| `/__lysmor-companion/panel`（GET） | `index.js:686` | **无**：`client.js` 无 `panel` 路由常量（只在 `wsVideo` 查询串里出现 `&panel=1`）；仅测试 `workbench.test.mjs` | 死路由（字段与 `/studio?view=now`、`/rational`、`/config` 重复） |
| `/__lysmor-companion/persona`（GET） | `index.js:1486` | **无**：client 用 `/studio?view=persona`（`client.js:543,604`） | 死路由 |
| `/__lysmor-companion/workbench`（GET） | `index.js:1043` | **无**（`API` 表无 workbench）；其 `buildWorkbench()` 被 `/studio` 复用 | 路由死、函数活（测试命中该路由） |
| `/__lysmor-companion/chat/history`（GET） | `index.js:1497` | **无**：`API.chatHistory` 仅定义（`client.js:19`） | 死路由 |
| `/__lysmor-companion/chat/send`（POST） | `index.js:1510` | **无**：`API.chatSend` 仅定义（`client.js:20`）；处理器回 410 墓碑 | 死路由（有意保留的 410） |
| `/data?view=node`（studio 分支） | `index.js:1456` | **无**：client 的 `view=` 只出现 `now/persona/life/memory/home/gallery/companion/system` | 死分支 |
| `connection.fetch` `/api/lysmor/health|today-summary|send` | `index.js:587-612` | 无代码调用方；仅 README:7/22 提及、`lysmor_send` 回执文案（`:374`）指向它 | 活路由、零消费者 |

### 1B. `client.js` 每个 fetch → 是否有对应路由

| client 调用点 | 目标 | 服务端路由 | 结论 |
|---|---|---|---|
| `client.js:315,543,680,869,1034,1098,1238,1471,1668` | `API.studio?view=*` | `/studio`（`index.js:1476`，8 个 view 分支） | ✅ 有 |
| `client.js:472,1621,1626,1638,1646` | `API.rational` | `/rational`（`index.js:650`） | ✅ 有 |
| `client.js:1113,1118,1386,1392→1408/1411` | `API.data?src=*` | `/data`（`index.js:1329`，分支 `notes/draw/playalong/pettouch/petsay`） | ✅ 有；`draw` 传参缺 idea（E-10） |
| `client.js:1125,1134,1135,1159` | `API.media?src=doodle` | `/media`（`index.js:1524`，`src=doodle`） | ✅ 有 |
| `client.js:1125,1159`（服务端下发 `it.url`） | `/__lysmor-companion/asset?name=…` | `/asset`（`index.js:1347`） | ✅ 有（间接） |
| `client.js:1290` | `WS API.wsVideo` | `ws/video`（`index.js:1556`） | ✅ 有 |
| `client.js:1318` | `POST API.videoLook` | `/video/look`（`index.js:1594`） | ✅ 有 |
| `client.js:1335` | `POST API.videoAudio` | `/video/audio`（`index.js:1590`） | ✅ 有 |
| `client.js:1348,1398,1399` | `API.videoJson?path=*` | `/video/json`（`index.js:1575`，白名单 allowGet/allowPost `:1563-1565`） | ✅ 有；实参 `/api/companion/toggle|panic` 均在 allowPost |
| `client.js:1426` | `API.petJson?path=/api/skin` | `/pet/json`（`index.js:1598`，allowPost `:1605`） | ✅ 有 |
| `client.js:1473,1501` | `API.config` | `/config`（`index.js:784`） | ✅ 有 |
| `client.js:1533` | `API.restore` | `/config/restore-fish`（`index.js:816`） | ✅ 有 |

**反向结论**：不存在「界面能点但 404/410/无路由」。所有客户端 fetch 都有对应路由；问题是反向——服务端有 9 处路径/分支/常量无任何页面消费者（E-12）。

## 2. 文案与实现矛盾（逐条）

| 文案位置 | 原文承诺 | 实现事实 | 结论 |
|---|---|---|---|
| `client.js:860` | 「双击/点击节点可读取 8006 /api/node?id」 | `StarCanvas.onClick`（`client.js:843-861`）只 `setSelected(best.id)` 并显示「已选节点：id」，从不 fetch；服务端 `?view=node`（`index.js:1456-1460`）无客户端消费者；且实测 `GET 8006/api/node?id=1` → `{"error":"not found"}`（图谱节点=0） | **仍在，且即使接线也无节点可读** |
| `client.js:895` | 输入框 placeholder「在 8006 里检索记忆…」 | 提交走 `/studio?view=memory&q=` → `8006 /api/search`（`index.js:1435-1437`）；实测 `/api/search?q=你好`=`{"items":[]}`；真记忆在 livingmemory.db documents（`memory.js:82-83` 自述 graph_nodes=0） | **假功能：任何词 0 条**（E-09） |
| `client.js:1288-1292` | WS 状态「已连接 8003 /ws（经插件同源代理，panel=1 静音观察）」 | `registerWsBridge` 转发 `/ws`，真实 | 一致 |
| `client.js:1149` | 「落盘：… · 经 8003 /api/her-notes」 | `POST /data?src=notes` 调 `postJsonMsg(videoBase+'/api/her-notes')`（`index.js:1300`） | 一致 |
| `client.js:1140` 按钮「让她画一张」 | 仅当 `draw.available`（`fishRoot/art/make_art.py` 存在）可点 | 当前 `make_art.py` 不存在 → 按钮 disabled，显示「阻塞：…」；一旦装上，处理器 `drawArt(b,t)` 缺 `idea/title`（`index.js:1321` vs `bridge.js:157`），发空 `{idea:"",title:""}` | 潜伏缺陷（E-10） |
| `config.js:288` 单轮最大 token / `:289` 温度 / `:290` top_p | 描述为用户可调、影响回复 | `index.js:1698 llm.stream({provider,model,system,messages,signal})` 全不传；全仓除 config.js 无读取 | **仍在（G9）** |
| `config.js:330` 推送轮询间隔 / `:331` 新主动消息提示 | 「越小越及时」「关闭后仍缓存、只是不弹提示」 | `index.js:1821 setInterval(…, 6000)` 硬编码；`notify` 全仓仅注释命中；无任何提示实现 | **仍在（G8）** |
| `index.js:399` 工具 `lysmor_push` 描述 | 「since 游标，at-least-once，通知面按 seq 去重」「0 或缺省=从当前最大 seq 初始化（不回放历史）」 | 执行体（`:405-410`）只 `pushSince(b,t,since)` 原样转鱼脑并拼字符串：无去重、无游标、不初始化；`since=0` 时直接发 `?since=0`（`bridge.js:115-117`） | 描述与行为不符 |
| `index.js:532` 工具 `lysmor_memory` 参数描述 | 「最多返回条数（默认 8，上限 50）」 | `memory.js:86 Number(opts.limit) || 10`（注入用 `readMemoryContext` 才是默认 8） | 默认值写错 |
| `index.js:512-513` 工具 `lysmor_state` 描述 | 「生命面板 8005 /api/state 实时值」 | `:517` 只读 `process.env.LYSMOR_LIFEVIZ_PORT || 8005`，**忽略 `cfg.panels.life`**；同插件轮询/注入用 `cfg.panels.life`（`:1857`） | 改配置后工具与注入走不同端口 |
| `index.js:385` 工具 `lysmor_health` 描述 | 「合成三态灯（绿/黄/红）」 | `healthCheck` 在桥不可达/非 200/mode 不符时直接 throw（`bridge.js:98,100`）→ 工具抛异常，永远不会返回「红」文案 | 行为缺一态 |
| `client.js:604` | 「渲染自 …?view=persona … 指纹 …」 | `view=persona` 每次现算 `buildSectionText`（`index.js:1383`），不是宿主已冻结那份 | 观测面可能≠模型实收（见 E-02） |

## 3. 注入链路（L1 稳定前缀 / L2 每步易变 / 三态）

**分别注入什么**：
- `systemPrompt.section`（`index.js:155-166`，`order:120`）：调用 `buildSectionText(sid, getStore(), cache, dataRoots())` → `section.js:72-81`：未绑定 `''`；已绑定+理智 `RATIONAL_PROMPT`；已绑定 `persona卡 + USAGE_RULES`（`buildSectionParts` `section.js:47-54`，人格数据经 `readPersonaCard` 30s 缓存 `persona.js:116-167`）。
- `agent/pre-step`（`index.js:194-241`）：先 `await next()`，只在 `decision.kind==='enter'` 时处理；`decision.messages` 里追加一条 `role:'user'`、`source.kind='plugin:dsh-lysmor-companion/volatile'`、`id='lysmor-volatile-'+turn` 的消息；文本来自 `buildVolatileText`（`section.js:109-126`）：`prompt-fragment`（此刻情绪/时间锚）+ `recall`（本轮相关记忆）+ 快照/生命/记忆摘要；同一 turn 同 hash 才去重（`index.js:225`）。

**三态矩阵**：

| 状态 | section（L1） | pre-step volatile（L2） | 结论 |
|---|---|---|---|
| 未绑定 | `''`（`section.js:77`） | `return decision`（`index.js:206`、`section.js:112`） | ✅「未绑定零注入」在提示词层成立 |
| 已绑定非理智 | 人格卡+契约 | 每步追加 volatile | 设计一致 |
| 已绑定+理智 | `RATIONAL_PROMPT` | `''`（`section.js:113`、`index.js:206`） | 设计一致，**但仅当 section 被重新渲染时成立** |

- ⚠️ **E-01**：宿主把 section 文本在会话内冻结（agemem `dist/config.js:69`、`dist/head-pack.js:2`「fetched once and frozen」、README:10；lysmor `section.js:3` 同述）。中途切状态时 L1 不变、L2 立刻按新状态走 → 三态在「会话中途切换」这一维上自相矛盾。
- ⚠️ **过期缓存**：无「陈旧到错误」级，但有「冻结」级：persona 30s TTL / memory 30s TTL（key=文件+limit，稳定）/ life 每 12s / health+ today 每 12s（`index.js:1854-1871`）。真正会过期的是 **section 整体**（会话冻结，到 compaction 才重取），以及 `view=persona` 展示的现算文本（E-02）。
- 架构边界：13 个 `lysmor_*` 工具是全局注册（`ctx.tools.register` 无按会话能力），未绑定会话的工具目录里仍可见可调（README:71 自认）；`lysmor_rational_mode` 可在未绑定会话写 `st.rational`。提醒词层「零注入」成立，工具面零隔离不成立。

## 4. 主动投递链路（逐段状态）

| 段 | 实现位置 | 状态 | 失败/边界是否可见 |
|---|---|---|---|
| 轮询 | `index.js:1821-1871` `setInterval(6000)`；`pushSince` `bridge.js:114-121` | 运行中；间隔不读 `proactive.pollMs` | 抛错 → `refreshPollError('push')` → `cache.pollError`；UI「此刻」页渲染（`client.js:398`） |
| 游标持久化 | 读 `loadPushCursor` `:47-53`；写 `savePushCursor` `:54-65`（原子替换）；实际路径 `~/.dsh/lysmor-companion/push-cursor.json` | **落盘，不是仅内存**；实测文件 `{cursor:0}`，mtime 22:20；鱼脑 `GET /api/push` 实测 `{"items":[],"last":0}`（当前无消息可推） | 损坏/非法 → 静默回 `null` → 被当首次装机丢 backlog（E-08） |
| 会话→agent 注册表 | `liveAgents` `:193`；`agent/created` `:1782`、`agent/disposed` `:1786`、pre-step 懒补 `:202-203` | 进程内 Map | 无句柄 → `continue` 无日志（E-04） |
| 投递 | `deliverToSessions` `:1791-1819`；`agent.followup({id,role,content,source:{kind:'plugin:dsh-lysmor-companion'}})` | 代码在位；投递目标=store 里全部 `bound&&!rational`（**8 个 bound**） | followup 抛错 → `refreshPollError('deliver')` 可见；**无句柄/未命中不可见**；返回值被丢弃（`:1841`） |
| 会话真出现消息 | 宿主 `agent.followup` | **未验证**：鱼脑 `/api/push` 无真实推送、日志无 `[她的主动消息→会话]` 命中；只做代码级核对 | — |

- 宿主契约对照（间接证据，不读 asar）：`agent/followup` 在其它插件用法为 `agent.followup(createUserMessage({content,source}))`（`dsh-plugin-esn-workbench/lib/index.js:6197-6204`）；lysmor 手传 `id/role` 对象（`index.js:1806`），与 `createUserMessage` 类型约束（`@deepseek-ai/dsh-llm` 0.2.0-rc.2 `message.d.ts:213-216` 禁传 `id/role`）不同——运行期是否接受「未验证」。`source.kind` 用生产者自有前缀 `plugin:…` 与 agemem 的 `plugin:tdb-agemem-dsh`（`volatile.js:35`、「`'plugin'` 会被宿主拒绝」）一致，**不是**缺陷；`config.test.mjs:244` 锁该字符串合理。
- 轮次写回（L3）：`agent/turn-stopping` `:246-280` 读 `session.ownEvents()` 后 `POST /api/turn`；实测证据：`data/state/dsh_turns.jsonl` mtime `19:45:51.556` 与已绑定会话 `session-9eafeacb…` 文件 mtime `19:45:51` 同秒，文件尾行干净（`你是谁` → 正常回复）→ 该路径在运行且有效。已知边界：`agent/turn-stopping` 只在正常结束路径触发（agemem `writeback.js:460-466` 实测：被中断的 turn 不触发）→ 中断轮不写回；失败被 `:279 catch { /* 写回失败不影响对话 */ }` 静默吞（E-19）。
- `data/state/dsh_turns.jsonl` 首行（19:06:52）`user` 字段是整段未剥离的 `<system-reminder>…</system-reminder>`：当前源码已有剥离正则（`index.js:267`），判定为**旧构建遗留脏数据**，不是现行代码缺陷；但该脏行已经进了鱼脑真值文件，需人工清理（见「必须人类拍板」）。

## 5. 工具面逐个核对（13 个，注册 `index.js:335-556`；测试只覆盖注册 + 4 个执行）

| 工具 | 实现 | 谁在用 | 描述一致 | 测试 |
|---|---|---|---|---|
| `lysmor_send` | `:335-381` 流式 `/api/send`，帧计数 | 唯一在注入契约里点名的工具（`section.js:42`）；模型可选 | 一致（三段超时=60s/30s/15s 对应 `bridge.js:5-7`） | 仅注册断言 |
| `lysmor_health` | `:383-395` | 注入/召回失败提示（`section.js:43` 泛指）、模型 | ❌ 桥不可达抛错不返回「红」 | 仅注册 |
| `lysmor_push` | `:397-411` | 无提示引导；模型 | ❌ 去重/游标/初始化承诺未实现 | 仅注册 |
| `lysmor_doodles` | `:413-421` | 无提示引导 | 一致 | 仅注册 |
| `lysmor_rational_mode` | `:423-447` | 无提示引导；也可在未绑定会话写状态 | 一致 | 仅注册 |
| `lysmor_today` | `:450-458` | 无提示引导 | 一致 | 注册+执行（`bridge.test.mjs:205`） |
| `lysmor_proactive` | `:460-468` | 无提示引导 | 一致 | 注册+执行 |
| `lysmor_alert` | `:470-479` | 无提示引导 | 一致 | 注册+执行 |
| `lysmor_screen` | `:481-490` | 无提示引导 | 一致 | 注册+执行 |
| `lysmor_draw` | `:492-508`；`drawArt` 超时 920s（`bridge.js:9`） | 无提示引导 | 一致（但 `/data?src=draw` 另一入口传参错，E-10） | 仅注册 |
| `lysmor_state` | `:510-523` | 无提示引导 | ❌ 忽略 `cfg.panels.life` | 仅注册 |
| `lysmor_memory` | `:525-546` | 无提示引导 | ❌ 默认条数写 8 实为 10 | 仅注册 |
| `lysmor_persona` | `:548-570` | 无提示引导 | 一致 | 仅注册 |

结论：13 个工具里只有 `lysmor_send` 在注入契约中被提到一次；其余 12 个是「全局被动面」，模型只能靠 description 发现，没有任何场景提示。`section.js:40-43` 的契约不引导模型使用工具，这是设计选择但等于「工具面没有消费者引导」。

## 6. 配置守卫（`config.js` + `/config` + `/config/restore-fish`）

- **写入口是否收敛**：鱼脑 `llm_config.json` 的写入口 3 处 → 现收敛为 2 个受守卫函数：`ensureFishLlmApplied`（启动自愈，只有 `_lysmor_managed` 文件才改，`config.js:190-204`；调用 `index.js:723-758`）与 `applyFishLlmConfig`（POST `/config`，非受管/不可读需显式 `force:true`，`config.js:208-234`、`index.js:802-805`）；`writeFishLlmConfig` 只被这两个收口调用。✅ G4 已修。
- **GET 是否只读**：`GET /config`（`index.js:787-793`）只做 `loadConfig` / `describeFishLlm` / `configMeta` / `listHostModels`，无写盘；实测语义与 `config.test.mjs:163-204` 一致（其中 `:194-204` 是源码正则锁定，非行为测试）。✅ G5 已修。
- **失败是否暴露**：启动自愈失败 → `cache.fishSyncError` + `safeLog('warn')`（`index.js:745-751`）；`POST /config` 的 `applied` 直接回传，`applied.error` 可读；但 HTTP 仍 `ok:true`（`index.js:807`），UI 文案是「已保存；鱼脑同步：…」靠 JSON 串兜底。备份失败仍静默（`config.js:156`）。
- **残留缺口**：① `restoreFishLlmConfig` 只要有 `.lysmor-bak` 就把当前文件覆盖回去，不校验当前文件是不是用户后来手写的（`config.js:261-264`，注释里的「用户手写绝不能删」只保护了无备份分支）；② `POST /config` 的 `body.config` 无键白名单，`merge` 接受任意键（`config.js:126-134`）；③ `GET /config` 回显 `config` 含 `bridge.token` 明文（`index.js:792` + `config.js:308`）；④ 多模态依赖 `ctx.get('attachments')`（`:774-779`）、token 依赖 `ctx.credentials`（`credentials.js:6`），都不在 `inject` 列表（`index.js:35`）——若宿主按声明装载服务，图片一律 400「宿主 attachments 服务不可用」、token 静默回落 env（**运行期未验证**）。

## 7. 测试倒挂（`tests/` 断言 vs 真在用）

| 分类 | 路径 | 说明 |
|---|---|---|
| 真在用、零断言 | `/studio`（8 个 view）、`/persona`（接口本身）、`/media` 路由、`/video/json|audio|look`、`/pet/json`、`/config/restore-fish`、`/ws/video|pet`、`/api/lysmor/*` | 逐路径 `grep -rlF` 于 `*.test.mjs` 全空（`media.test.mjs` 测的是 `src/media.js` 模块，不是 `/media` 路由） |
| 有断言、UI 无消费者 | `/workbench`（`workbench.test.mjs:39`）、`/panel`（`:123`）、`/data?src=live2d|notes`（`:97`）、`/asset`（`:84`，间接在用） | 测试维护着界面不调的路由 |
| 源码正则型测试 | `config.test.mjs:72-80`（B1 正则 `auth: 'anonymous'`/`llmCallerAllowed`）、`:194-204`（G5 正则 `describeFishLlm`）、`:237-247`（G2 正则 `agent/created`/`agent.followup`/`source: { kind: … }`）；`tabs-contract.test.mjs:130-139`（`includes` 契约标记）、`:141-160`（无 iframe 负向正则） | 只保证源码字符串存在，不证明行为；G2 的 followup 从未被执行验证 |
| 环境依赖型断言 | `workbench.test.mjs:52`（记忆恰好 15 条）、`:40`（8005 必须是 endpoint） | 换库/停服即红，掩盖真回归 |


## 8. E 条目表

| 编号 | 位置 | 现象 | 影响面 | 证据 | 严重度 | 最小验证方案(≤5行) |
|---|---|---|---|---|---|---|
| E-01 | `index.js:155-166`, `section.js:72-81`, `index.js:206`, `client.js:1626,1646` | 稳定前缀被宿主按会话冻结（compaction 才重取），而 `/rational`、绑定开关立即生效于 pre-step gate → 中途开理智：人格卡保留、volatile 被切断、RATIONAL_PROMPT 未进前缀；中途绑定：前缀仍空串，只有 volatile | 会话中途绑定/切理智（最常用入口）全程错态；「她·开」得到无人格卡的“她” | agemem `dist/config.js:69`「section text is frozen; only compaction invalidates it」、`dist/head-pack.js:2`、`README.md:10`；lysmor `section.js:3` 自述「每会话取一次冻结」；`section.js:78,113` | P0 | 1) 在已开会话点「她·开」；2) 同会话发一句；3) `GET /studio?view=persona` 看 `section.text` 仍为空 & `injections` 无 `kind:'section'`；4) 触发 compaction 后再看 |
| E-02 | `index.js:1383`, `client.js:604` | 人格页 `view=persona` 展示的 `section.text` 是现算的，不是宿主冻结那份；标注「渲染自…指纹」 | 观测面称“已注入”，模型实际没有；排障被误导 | `index.js:1383` 现算 `buildSectionText`；`index.js:155-166` 只在宿主调用时 `recordInjection`；E-01 的冻结事实 | P2 | 同 E-01 步骤 3：对比 `section.text` 非空而 `injections` 无 section 记录 |
| E-03 | `index.js:220-236`, `section.js:109-126` | volatile 每轮追加新 `user/message`（`id=lysmor-volatile-<turn>`）且只在同 turn 去重，跨轮同文本重复追加，无字符上限；宿主会把它永久落盘 | 长会话上下文/成本线性膨胀；同一份状态反复占 token；每轮新 id 扰乱前缀缓存 | agemem `volatile.js:7-12`（追加会落盘为 user/message 一直留在历史）、`:20-30`（1200 字符上限、近 3 轮同文本去重）、`:230`；lysmor `index.js:225` 条件只比 `prev.turn===turn`，`section.js:114-125` 无上限 | P1 | 同会话连续 3 轮不改状态发“嗯”；数 `injections` 中 `kind:'volatile'` 行文本相同但各占一条，且会话历史含 3 条 `lysmor-volatile-*` |
| E-04 | `index.js:1797`, `:1806-1819`, `:1841` | 主动消息广播给 store 里全部 `bound&&!rational`（实测 8 个 bound）；调用方丢弃 `{delivered,targets}` 返回；无句柄时 `continue` 无日志 | 一句主动消息推 8 个无关会话；某些会话没投出去零痕迹（“她发了没人收到”仍不可查） | `:1797` 遍历全部 sessions；`:1841` `deliverToSessions(item)` 未接返回值；`:1801` `continue`；`session-state.json` 有 8 个 `"bound": true` | P1 | 在 session-state 放 2 个 bound 假会话、仅 1 个有句柄 → 鱼脑假 push 回 1 条 → 断言 followup 调用次数=1 而 targets=2 且无日志提示第 2 个未投 |
| E-05 | `index.js:193-205`, `:1782-1789` | agent 句柄只靠 `agent/created`/`disposed` 与 pre-step 懒登记；插件热重载后从未对话的已绑定会话无句柄 | 热重载后推送给不到“沉睡”的已绑定会话；对照 esn-workbench 用 `ctx.agents.get(sessionId)` 可直接取 | `:203` 懒登记；esn `lib/index.js:6129` `ctx.agents?.get?.(SessionId(id))` | P2 | 热重载插件后不向某 bound 会话发消息，触发 push → 该会话无 followup、无日志 |
| E-06 | `index.js:177-189`（`:184`） | `lastUserTextOf` 只跳过 `plugin:dsh-lysmor-companion/volatile`，不跳过主动投递的 `plugin:dsh-lysmor-companion` | 主动消息成为最后一条 user 时，被当成“用户这句话”去取 prompt-fragment 与召回 | `:184` 只比一个 kind；followup 的 kind 在 `:1810` | P2 | 构造 `decision.messages=[{role:'user',source:{kind:'plugin:dsh-lysmor-companion'},content:[{type:'text',text:'我在客厅'}]}]` 调 pre-step → 记录发给 `/api/prompt-fragment?text=` 的值为「我在客厅」 |
| E-07 | `index.js:229-235`, `:238-241` | pre-step 就地 `decision.messages.push` 并返回原对象；agemem 已验证实现返回 `{...decision, messages:[...messages,message]}`；若宿主冻结数组则抛错被 `catch {}` 全吞 | 若宿主冻结 decision，volatile 注入静默失效，无任何日志 | agemem `volatile.js:230`；lysmor `:229` push、`:238` 空 catch | P2 | 假宿主里 `Object.freeze(decision.messages)` 再 `apply(ctx)` 跑 pre-step → 捕获到异常被吞、decision 无新消息且无日志 |
| E-08 | `index.js:47-53`, `:1827-1831` | 游标文件损坏/非法值 → `loadPushCursor` 静默返回 `null` → 被当“首次装机” → 首轮只取 `r.last` 不消费 `r.items` | 游标文件一坏，重启窗口中她发的消息全部静默丢失 | `loadPushCursor` `catch { return null }` 无日志；`:1828-1830` 只赋 `cursor=Number(r.last)`，`items` 不遍历 | P2 | 把 `push-cursor.json` 改成 `{坏`，假鱼脑 first call 返回 `{items:[seq1,seq2],last:2}` → 重启后 `cache.push=[]`、无日志、cursor=2 |
| E-09 | `client.js:895`, `index.js:1435-1437`, `memory.js:82-83` | 心迹检索框查 `8006 /api/search`（图谱节点），实测 `nodes=0`、`items=[]`；15 条真记忆在 documents 表 | 用户搜任何词恒 0 条，误以为她失忆；同一插件有 `lysmor_memory` 查真表却未接进页面 | `curl 8006/api/graph`→`{"nodes":[],"links":[]}`；`/api/search?q=你好`→`{"items":[]}`；`/api/stats`→`memories:15`；`memory.js:82` 自述 | P1 | curl 上述两条；再 `GET /studio?view=memory&q=你好` 看 `search.data.items=[]` 与 `memory.items.length=15` 并存 |
| E-10 | `index.js:1321`, `bridge.js:157`, `client.js:1118,1140` | `/data?src=draw` 调 `drawArt(b, t)` 漏传 `idea/title`，向鱼脑发 `{idea:"",title:""}`；UI「让她画一张」发 `{}`；当前 `make_art.py` 不存在所以按钮 disabled → 潜伏 | 一旦装上出画脚本，按钮变亮即发出空 idea 的生图请求（要么 400，要么画出无关内容） | `bridge.js:157 drawArt(base,token,idea,title)` vs `index.js:1321 drawArt(b,t)`；`client.js:1118` body `{}`；`ls runtime/fish_runtime/art/make_art.py` 不存在 | P2 | 在 `fishRuntimeDir/art/` 放占位 `make_art.py` → 打开创作页按钮可点 → 点一次抓鱼脑 `/api/draw` 请求体 `idea==""` |
| E-11 | `client.js:843-861`, `client.js:860`, `index.js:1456-1460` | 星图文案承诺「双击/点击节点读 8006 /api/node」但 onClick 只 `setSelected`；服务端 `?view=node` 无客户端；且 8006 `api/node?id=1` 实测 `{"error":"not found"}`（节点=0） | 点节点只高亮 id；即使接了也无节点详情 | 代码如上 + `curl 8006/api/node?id=1` | P2 | 打开心迹页点击任意节点，看 Network 无请求；`curl 8006/api/node?id=1` 得 not found |
| E-12 | `index.js:686,1043,1486,1456,1497,1510,1296-1327,587-612,1557`；`client.js:19,20,31`；`index.js:1767` | 无消费者路由/分支/常量：`/panel`、`/persona`、`/workbench`(路由)、`/chat/history`、`/chat/send`(410 墓碑)、`ws/pet`、`?view=node`、`/data` GET `doodles/live2d/she/video/notes`、POST `companionflush/skin`、`/api/lysmor/*`；client 死常量 `API.chatHistory/chatSend/wsPet`；`cache.pushCursor` 写入后零读取 | 维护者以为有第二对话入口/面板桥/令牌推送；`pushCursor` 注释称 panel 读实际不返回 | `client.js` 的 `API.*` 只命中定义行；`grep pushCursor index.js` 仅 `:1767` 赋值 | P2 | 对每个路由 `grep -rlF` 于 `client.js` 与 `tests/*.test.mjs`（除定义行）；确认零命中 |
| E-13 | `index.js:398-411`, `:532`, `:517` | 3 个工具描述与实现不符：`lysmor_push` 去重/游标/初始化未实现；`lysmor_memory` 默认 8 实为 10；`lysmor_state` 忽略 `cfg.panels.life` | 模型按描述行为会得到不符的结果；改面板端口后工具与注入读不同端口 | `index.js:399` vs `:405-410`；`memory.js:86`；`index.js:517` vs `:1868` | P2 | 改 `config.json panels.life=9005`（临时目录隔离）→ 调 `lysmor_state` 仍打 8005；调 `lysmor_memory{}` 数返回 ≥10 条 |
| E-14 | `index.js:383-395`, `bridge.js:96-109` | `lysmor_health` 在桥不可达/非 standalone 时 throw，从不返回描述里的「红」 | 工具面三态少一态，模型拿到异常而非结构化状态 | `healthCheck` throw `bridge.js:98,100`；描述 `index.js:385` | P2 | 把 `bridge.port` 指到死端口（隔离目录）→ 调 `lysmor_health` → 观察是异常抛出而非「红：…」 |
| E-15 | `config.js:22-25`, `index.js:1698`, `index.js:1821`, `config.js:35,330-331` | 5 个配置字段死：`model.maxTokens/temperature/topP` 不进 `llm.stream`；`proactive.pollMs/notify` 不被读（硬编码 6000ms，无通知实现） | 用户调参完全无效果；「新主动消息提示」开关无效 | `grep -n 'maxTokens\|temperature\|topP' index.js`=0；`grep pollMs`=0；`setInterval(…,6000)` `:1821` | P2 | 隔离目录改 `pollMs=5000`、`topP=0.5` 保存 → 抓一次 `/__lysmor-companion/llm/v1/chat/completions` 转发给宿主的入参无采样字段；观察轮询仍 6000ms |
| E-16 | `config.js:260-264`, `config.js:126-134`, `index.js:792`, `config.js:308` | `restore-fish` 只要有 `.lysmor-bak` 就无条件覆盖当前 `llm_config.json`（不校验当前归属）；`POST /config` 接受任意嵌套键；`GET /config` 明文回显 `bridge.token` | 用户后来自写的配置点一次「恢复」被旧备份覆盖；配置写面可写到任意 `fishRuntimeDir` | `restoreFishLlmConfig` `:261-264` 只判备份存在；`merge` 无白名单；`configMeta` `type:'password'` 但 `value` 明文进 HTTP | P2 | 隔离目录：先写受管+生成 bak → 用户手写新内容 → 调 `restoreFishLlmConfig` → 文件被旧 bak 覆盖（非 `refused`） |
| E-17 | `index.js:35`, `index.js:774-779`, `credentials.js:4-14` | `inject` 只声明 `tools/connection/systemPrompt/commands/llm`；`attachments` 与 `credentials` 靠 `ctx.get`/属性直取 | 若宿主按 inject 栅格化服务：图片通道 400「attachments 服务不可用」、鱼脑令牌静默回落 env（401→黄灯） | `index.js:35`；`:774-779`；`credentials.js:6`（`catch {}` 吞） | P2 | 查宿主 cordis 语义或冷启一次带图请求到 `/llm/v1/chat/completions` 看是否 400；查 `lysmor` 日志无 credentials 读取痕迹（未验证） |
| E-18 | `tests/` 全目录 | 测试倒挂：真在用的 `/studio` 等零断言；有断言的 `/workbench`、`/panel` 无 UI 消费者；5 处源码正则型测试；环境依赖型断言 | 改坏主数据路由测试全绿；维护成本花在死路由上 | 见第 7 节逐路径 grep 与行号 | P2 | `for p in studio persona media video/json pet/json config/restore-fish ws api/lysmor; do grep -rlF "/__lysmor-companion/$p" tests/*.test.mjs; done` 全空 |
| E-19 | `index.js:279`, `index.js:88`, `bridge.js:104`, `index.js:110`, `client.js:1621,1638` | 仍静默吞真故障：`recordTurn` 失败、`saveStore` 失败、`/api/proactive-status` 401/500、`resolveToken` 异常、输入坞两处状态读失败；另 `registerUpgrade` 缺失静默 return（`index.js:1201`） | 写回没发生/绑定没落盘/主动性原因丢失/WS 面板永远“未连接”都无原因 | 各位置 `catch {}` / `catch { /* … */ }`；`healthCheck` `if (p.ok)` `catch {}` | P2 | 断鱼脑 8791 后触发一轮绑定会话 → `dsh_turns.jsonl` 无新增且无日志；WS 面板失败无原因 |

## 9. ROI 修复顺序（先修性价比最高的）

| 顺序 | 项 | 改动面 | 验证 |
|---|---|---|---|
| 1 | **E-01** 让中途开关有正确语义（二选一：绑定/理智切状态后提示“下个会话生效”，或把 L1 依赖状态改为全部走 volatile；至少让切开关时不再单独切断 volatile——`index.js:206` 与 `section.js:113` 改成与冻结前缀一致） | 2 个判断 + UI 一句提示 | 绑定已开会话→同会话发一轮→inspect `injections`；`view=persona` 文本与冻结是否一致 |
| 2 | **E-09** 心迹检索改查 documents（复用 `searchMemoryDocuments`，或 `/studio?view=memory` 用 `readMemoryContext` 匹配），删「在 8006 里检索」文案 | 1 个 view 分支 + 1 个 placeholder | `GET /studio?view=memory&q=你好` 返回命中条目；curl 8006 不再作为判据 |
| 3 | **E-03** volatile 加字符上限 + 近 N 轮同文本抑制（对齐 agemem 已验证参数），或改成只注入变化部分 | `index.js:220-236` | 连发 3 轮同状态 → 只 1 条/或长度受限 |
| 4 | **E-04/E-05** 投递收敛到「显式当前会话」或至少记录未投递目标；返回值落 `cache.pollError`；优先 `ctx.agents.get(sid)` | `deliverToSessions` + 调用处 | 假 push → 日志/错误面能看出 delivered/targets 差 |
| 5 | **E-10/E-11** 出画带 idea（UI 增加输入或传默认 prompt）；节点详情要么接线要么删文案 | 2 处 | 点节点出请求/按钮发非空 idea |
| 6 | **E-15/E-16** 配置真相：删死字段或照实透传；restore 校验当前是否受管/有改动；`POST /config` 加键白名单；token 不回显明文 | `config.js` + `/config` | 隔离目录行为探针（见 E-15/E-16 方案） |
| 7 | **E-18** 给 `/studio` 每 view 补结构断言，把源码正则测试降级为辅助；删死路由测试 | `tests/` | `node --test tests/` 覆盖 `/studio` 各 view |
| 8 | **E-12/E-13/E-14/E-19** 清账：删/收死路由与死常量、修 3 个工具描述、health 返回红、补 5 处 catch 日志 | 多处小改 | 静态 grep + 单测 |

## 10. 与 `audit-b-plugin-gaps.md` 的差异

| 旧编号 | 状态 | 依据 |
|---|---|---|
| G1 绑定副作用翻转理智 | **已修** | `index.js:667-673` 已按布尔字段显式赋值 + `action` toggle，注释标注 G1 |
| G2 push 不投递 | **已修（代码）但带新缺陷** | `deliverToSessions`+`agent/created`（`index.js:1782-1819`）已加；残留 E-04/E-05 |
| G3 游标只在内存/冷启动丢积压 | **已修（持久化）** | `loadPushCursor/savePushCursor` `index.js:47-65`、`:1827-1834`；残留 E-08 损坏游标丢 backlog |
| G4 POST 绕过受管守卫 | **已修** | `index.js:802-805` 走 `applyFishLlmConfig({force})`；测试 `config.test.mjs:96-160` |
| G5 GET 写盘/恢复删用户文件/自愈静默 | **已修（大部分）** | `index.js:787-793` GET 只读 `describeFishLlm`；`:745-751` 自愈错误入 `cache.fishSyncError`；`config.js:270` 无备份拒绝删；残留 E-16 备份盲覆盖 + 备份失败静默 `config.js:156` |
| G6 `bridge.token` 无效 | **已修** | `tokenOf` `index.js:108-113` 兜底 `loadConfig().bridge.token` |
| G7 鱼脑端口不参与发现 | **已修** | `withBase` `index.js:99-106` 传 `preferredPort` |
| G8 pollMs/notify 无效 | **还在** | 见 E-15（全仓无读取，硬编码 6000ms） |
| G9 模型三参数未透传 | **还在** | 见 E-15（`index.js:1698` 无参数） |
| G10 体温硬编码端口 | **已修（部分，有意保留）** | `index.js:1129-1141` 读 `cfg.panels.*`，video/hands/petweb 注释说明无配置项故用真实默认端口 |
| G11 漏 `recall-alias.test.mjs` | **已修** | `tests/index.js:15` 已 import（另加 `media.test.mjs` `:16`） |
| G12 测试覆盖倒挂 | **还在** | 见 E-18 / 第 7 节：`/studio` 仍零断言 |
| G13 后端有接口界面没入口 + node 文案 | **还在** | 见 E-11/E-12（清单已复核，位置随源码位移） |
| G14 R4 贴图/语音无承接 | **还在** | `lysmor_send` 仅统计帧数 `index.js:363-375`；`textOfContent` 只取 text `:769`；LLM 代理已支持 image_url→attachments `:775-780`（反向她→会话仍缺） |
| G15 静默吞异常 | **部分修** | 自愈已可见、restore 无备份已拒绝；仍静默：`recordTurn` `:279`、`saveStore` `:88`、`healthCheck` proactive `bridge.js:104`、`credentials.js:12`、`client.js:1621,1638` → E-19 |
| G16 死代码/重复日志/WS 静默降级 | **部分修** | WS 仍静默 `:1201`；`cache.pushCursor` 仍死 `:1767`；`safeLog` 非 info 仍会打两遍 `:143-146` |

**本轮新增（旧审计没有的）**：E-01（冻结前缀 vs 中途开关，P0）、E-03（volatile 落盘累积）、E-04（广播 + 返回值丢弃）、E-06（主动消息被当用户输入）、E-07（就地 push vs 新对象）、E-08（游标损坏丢 backlog）、E-09（心迹检索查空图谱）、E-10（`/data?src=draw` 传参缺失）、E-17（inject 缺 attachments/credentials）、E-16（restore 盲覆盖/无键白名单/token 回显）。

## 11. 必须人类拍板的问题（≤5）

1. **E-01 修复方向**：会话中途切绑定/理智，是「立即语义」还是「提示下个会话/compaction 生效」？若要立即，就必须放弃稳定前缀里放人格卡（改全走 volatile），KV cache 成本由谁承担？
2. **主动消息投递范围**：`deliverToSessions` 目前广播给所有 bound 会话（当前 8 个）。是只投「当前活跃会话」，还是维持广播？维持广播的重复打扰是否可接受？
3. **脏数据处置**：`data/state/dsh_turns.jsonl` 首行含未剥离的 `<system-reminder>` 整段（19:06 旧构建写入），已进鱼脑真值文件。是否清理该行/只保留后两行？（本轮只读，未动）
4. **死路由/死常量清理范围**：`/panel`、`/persona`、`/chat/history`、`/chat/send`、`ws/pet`、`/api/lysmor/*` 是删除还是保留为运维/调试面？`/workbench` 与 `/studio?view=now` 重复，保留哪个？
5. **配置页死字段**：`model.maxTokens/temperature/topP` 与 `proactive.pollMs/notify`——是补实现（透传宿主需确认 `llm.stream` 采样参数支持）还是删字段改文案？

## 12. 未验证清单（不臆断）

| 项 | 原因/边界 |
|---|---|
| 宿主 `systemPrompt.section` 是否真的「会话内冻结」 | 本轮硬约束不读 `app.asar`；依据是 agemem（已实测实现）注释 `dist/config.js:69`、`dist/head-pack.js:2` 与本插件 `section.js:3`。需在真宿主上按 E-01 方案复核 |
| `agent/pre-step` 的 `decision`/`messages` 是否可被就地 `push` | agemem 返回新对象 `volatile.js:230`；lysmor 就地 push `index.js:229`。未在真宿主上压测冻结对象 |
| `agent.followup` 端到端「会话真出现消息」 | 鱼脑 `/api/push` 实测空（`{"items":[],"last":0}`），无真实推送可跑；日志无 `[她的主动消息→会话]` 命中；仅代码级核对 |
| `ctx.get('attachments')` / `ctx.credentials` 在未声明 `inject` 时是否可用 | 需宿主 cordis 装载语义或冷启带图请求实测；本轮仅静态核对 `index.js:35,774-779` 与 `credentials.js:6` |
| `llm.stream` 是否接受 `maxTokens/temperature/topP` | 同上，未读宿主实现；E-15 只断言「插件没传」 |
| `8006 /api/node` 在有节点时是否有详情返回 | 当前图谱 0 节点，`id=1` 实测 `not found`，无法验证有数据路径 |
| `lysmor_health` 在宿主层面的异常呈现 | 仅静态看 `healthCheck` throw；未在真宿主调一次工具看 UI 报错 |
