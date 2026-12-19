# 未完成 / 缺素材 / 需接入 三类清单（2026-12-16 14:04 · 已并入 verify-batch22）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 口径：只写有证据的。已修的（04:00 链 nightly=ok、mood_recall 死分支、E-01/E-03/E-15）不列。

## A. 没完成（做了但没收口，或已知缺陷仍在）

| # | 项 | 现状（证据） | 卡在哪 |
| --- | --- | --- | --- |
| A1 | ~~F-11 冻结字段收口~~ **已定（B，可验证子集）** | 2026-12-16：静态扫描落成 `runtime/fish_runtime/lifekernel/state_producers.py`（148 个无生产者）；`/api/field-audit` 把 frozen 拆成 `declared_no_producer_*` 与 `unexplained_frozen_*`；不改 prompt 取数分支（默认值相同、删分支无可测差异且风险大）——见 `docs/adr/0001-f11-state-producers.md`。重启后实测 declared=147 / unexplained 仅含慢变量 | 已收口；真异常看 unexplained_frozen |
| A2 | **F-13 内容打分** | 硬拒绝（空/超 120 字/索取）已做并有测试 | 「内容好不好」的打分没做，缺人工口径 |
| A3 | **F-23 未完成话题张力** | 只在「她最后一条是问句」才算；30min=0.55、54min 顶到 1.0 后一直是 1.0 | 规则太窄 + 无回落 |
| A4 | **mood_snapshot 覆盖率** | 近 24h 3/8=38%；全库 3/23=13%；check_snapshot_coverage 仍 GAP | 旧记忆写时没记录，无法回填；只能靠新记忆涨 |
| A5 | **醒来链未真实发生** | 她仍 asleep=true、energy 0.667（约 15:23 醒）；只在隔离环境预演（tests/test_wake_chain.py 3 条 OK） | 等时间到 |
| A6 | **DSH Web 浏览器点击验证** | HTTP+cookie 通道已验：/ 200、插件 8 视图 ok:true、合法 src 6/6、鱼脑 31 PASS；**扩展发起的导航**被 403 | 栅栏按 `Sec-Fetch-Site` 判：**cross-site→403**，none/same-origin/same-site→200（batch22 抓头复现）。**设计内跨站防御，非「浏览器不可用」**；你地址栏打开不挡 |
| A7 | **session_search 未验证完成** | 我调用超时（30s 上限） | 工具太重，非故障 |
| A8 | **/chat/send 未验证** | 路由存在、chat/history 可读 | 会真给她发消息（她在睡），未获授权 |
| A9 | **插件 E-05/E-12/E-17/E-18** | 文档记「处理中（plugin-finish 子代理）」，但 docs/impl-plugin-finish-2026-12-16.md 不存在 → 实际未做 | 热重载后无句柄会话 / 无消费者路由 / inject 依赖面 / /studio 其余视图零测试 |
| A10 | ~~验证者 batch22 未回~~ **已回** | batch22：栅栏判据 VERIFIED 且承重；插件 Web 面 PARTIAL（1 处假阳性）；回归 VERIFIED；指出我矩阵 1 处夸大 + 3 处标注错 + 2 处半验 → **已全部修正**（见 docs/verify-web-all-2026-12-16.md 顶部「已按 batch22 修正」） | 无需再等 |

## B. 缺素材（功能在，但没有东西可喂 / 缺人工输入）

| # | 项 | 证据 | 需要什么 |
| --- | --- | --- | --- |
| B1 | **生图后端（ComfyUI）仍需用户安装** | 2026-12-16 已修：出画路径改为读插件配置 `art` 段（`~/.dsh/lysmor-companion/config.json`，UI 可编辑），并修了产物写 `code/art/gallery` 而画廊读 `data/art/gallery` 的根目录错位；后端缺失时 `lysmor_draw` 与 `/api/draw` 返回可读原因+hint（4 秒失败），不再吐异常栈。**但 ComfyUI 本身仍未安装**（8188 未监听，无 art.comfyRoot）→ 现在仍画不出 | 装 ComfyUI 后在插件配置「出画后端」填 `art.comfyRoot`（或先自行启动 ComfyUI 监听 8188） |
| B2 | **旧记忆无心情快照** | 23 条里只有 3 条带 mood_snapshot（都是今天新写的 dsh_turn） | 旧 20 条当时没记录，无法回填——只能接受，靠新记忆提升覆盖率 |
| B3 | **F-13「好内容」标准** | 打分没做 | 你的口径：什么算她该说的话（自然度？不重复？有信息量？） |
| B4 | ~~F-11 的 A/B 决策~~ 已拍板 | 用户 2026-12-16 授权「其他的你自己定」→ 采 B 的可验证子集（登记无生产者 + 审计拆分），见 ADR 0001 | 无需再拍板 |
| B5 | **她的真实生活样本** | 她在睡，队列空（data/video/pending_memories.json 无新增） | 醒来 + 真实对话/喝水/吃饭才会产生 |

## C. 需接入（代码在磁盘上，但没接到运行中的宿主/链路）

| # | 项 | 现状 | 怎么接 |
| --- | --- | --- | --- |
| C1 | **宿主重载（最要紧）** | 软链到工作区、lib 与 src 逐字节一致（batch21 11 个文件 sha 全同）。但**进程启动时间对不上**：51049 桌面壳 pid 73184 启动于 **12-15 20:32**，早于插件改动（index.js 12-16 09:40、life.js 10:56）→ **跑的是旧模块**；用户 3080 web pid 76144 启动于 **12-16 13:28** → 已是新代码 | **重启 DSH 桌面壳**（或让它重新 import）才生效；web profile 不用再重启 |
| C2 | **DSH Web 的浏览器入口** | 你的浏览器能开 51049/3080；我的自动化浏览器 cross-site 被 403 | 若要我做 UI 级验证：需同源打开（或你授权借标签页） |
| C3 | **插件 E-05 热重载后无句柄会话** | 未做（见 A9） | 用 ctx.agents 取回句柄 |
| C4 | **插件管理 / MCP 连接管理写操作** | 未验（需审批） | 你授权，或你手动点一次 |
| C5 | **/studio 其余视图的运行时测试** | 只有 persona/now/life 等少数被覆盖，E-18 记「零测试」 | 补 runtime-apply.test.mjs 用例 |

## 已经修好、不要再当遗留的（避免误导）

| 项 | 证据 |
| --- | --- |
| 04:00 维护链 | data/state/maintenance.json: last_nightly_result = ok（11:38:36） |
| mood_recall 死依赖 | code/tools/recall.py 已删该 import（只剩注释说明） |
| persona_daily 硬编码路径 | 已改为 paths 解析（grep data 工具目录 = 0） |
| E-01 / E-03 / E-15 | 已修 + 有运行时测试（5.2/26） |
| 测试污染真实状态 | 已修：112 条假事件清除 + 状态回滚 + 隔离助手 + 守卫 + 运行期护栏 |

## batch22 修正留痕（避免我自己的旧结论误导）

| 我原来写的 | 实际 | 教训 |
| --- | --- | --- |
| `/data?src=diary` → 200「存在」 | 200 但 `ok:false error=unknown src`；合法 src 只有 doodles/live2d/she/video/playalong/notes（6/6 ok:true） | **未知 src 也回 200 → HTTP 状态码不能当成功判据，要看 `ok`** |
| 「Lysmor 14 个工具」 | 注册 **13 个** | 数数要对着注册点，不要凭印象 |
| 「MCP 2 条（Idea、自定义）」 | Idea(enabled) + **高德地图(disabled)** | 数量对但标签错，也算错 |
| 「配置 2318B」 | 全量 **5203B** | 尺寸是另一个时刻的字段 |
| 「媒体/视频/宠物 400 属正常」 | 是设计内校验，但我**没打合法参数**；补验 `/video/json?path=/api/mood` → 200 真数据 | 「400 合理」不等于「验过了」 |
| 未提启动 warning | `dsh web` 打 1 条：`tdb-agemem-dsh` 缺 dist（web 仍正常） | 环境事实也要记，否则别人以为干净 |
