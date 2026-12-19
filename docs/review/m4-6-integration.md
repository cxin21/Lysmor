# M4-6 阶段集成审查报告（M4-1..M4-5 整体验收）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查时间：2026-12-17 23:02–23:20（Asia/Shanghai）
- 审查者：rev-m4-6
- 审查对象：M4-1 上下文装配接线、M4-2 鱼脑记忆层、M4-3 协议握手/held/outbox、M4-4a presence 纯模块与 priority、M4-4b 健康四态/鉴权/限流、M4-5 配置 v4/前端/视频页适配
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.6–§5.12、§7.1 M4（行 1125）、§7.3、§8 S-24..S-39（行 1228–1253）与负控（行 1263–1266）
- 约束：只读审查；除本报告外未改 `src/`、`tests/`、`docs/`；未改真实数据库/真实用户配置；未提交 git。临时探针/日志在 `.tmp-m4-6-review/`。

## 0. 结论

**结论：pass（附条件／遗留登记，可关账进入 M5）。**

- 未发现必须修复的 **blocker / high**。M4-3 的 M-1..M-4、M4-4b 的 H1/M1/M2/M3/M4、M4-4a 的 F-1/F-2/F-3 与 M4-5 的 I-1/I-3/I-4/Pill/loading 均经独立探针或路由级实测关闭。
- **唯一未达成的设计场景是 S-34（两前端同情绪参数一致）**：共享 `src/presence/expression.js` 仍未被两个前端生产消费；moodface 为手抄表（本轮补了 12 个真实 `exp*` 键与 8 个情绪键），client.js 仍是另一套 LIVE2D 参数引擎。真实 `exp*` override 已生效、负控能红，但"共享构建 + 双前端参数 diff/截图"未落地。该缺口在 M4-5 报告中定为 **I-2 medium**，按本轮口径（medium/low 可带入 M5/收尾）**不阻塞 M4 关账**，但必须在 M5/收尾补卡跟踪。
- M4-5 原判 needs_revision 的阻断项 I-1（high）已关闭；I-3、I-4、Pill、loading 已关闭；I-2（medium）保留为遗留。M4-4a F-4 为**部分关闭**（真实 override 路径与负控达成；共享构建未达成）。
- 真实浏览器、真实 Live2D 模型/视频 10s 采样、真实音频/朗读播放、真实 T 线与真实 DSH 宿主端到端仍属 deferred 验证缺口；不伪造为已实测。

## 1. 必跑测试与一致性核对

### 1.1 Node 全量

- 命令：`cd dsh-plugin/lysmor-companion && node --test tests/`
- 结果：**tests 735 / pass 734 / fail 0 / skip 1 / exit 0 / 50767.55ms**（日志 `.tmp-m4-6-review/node-full-test.log`）。唯一 skip 为既有真实会话目录集成（未设 `LYSMOR_SESSION_DIR`）。本次未出现 SSE 心跳/context-wiring 偶发红，无需单独重跑。
- 定向复跑（8 个 M4 主测试文件）：**tests 207 / pass 207 / fail 0 / skip 0 / exit 0 / 5196.7ms**。逐文件 `test(` 数：context-wiring 21、context-assembler 48、protocol-held 23、sys-health 23、auth-guard 23、config-v4 15、m4-frontend 25、presence 29（21+48+23+23+23+15+25+29=207）。注：任务描述中的 context-wiring 18 / context-assembler 45 是旧口径，返修后新增了回归用例。

### 1.2 lib ↔ src 逐文件哈希

- 审查开始与 M4 快照结束时：**src 37 / lib 37 / 逐文件 SHA-256 一致 37 / 无差异**（包括 `lib/brain/protocol.js`、`lib/context/{assembler,budget}.js`、`lib/sys/health.js`、`lib/host/middleware.js`、`lib/config.js`、`lib/client.js`、`lib/presence/*` 等）。未运行 `node build.mjs`（其为递归 copyFileSync，哈希比较等价于构建产物；为保持只读未写 `lib/`）。
- 审查进行中（23:04–23:05）M5 实施侧在 `src/` 新增了两个未入库文件：`src/audio/capture.js`、`src/speech/asr.js`，`lib/` 尚无对应文件（**ONLY_SRC**）。它们属于 M5 并行工作，不在 M4 审查范围；M4 的 37 个文件仍 37/37 一致。最终再核对时 src=39/lib=37/一致 37，差异仅上述两个 M5 WIP 文件。

### 1.3 Python 必跑测试与数据保护

- 命令：`C:\Users\Administrator\.local\bin\python3.12.exe -X utf8 -m unittest tests_py.test_protocol_handshake tests_py.test_memory_writer_fts tests_py.test_backup tests_py.test_recall_v2 tests_py.test_static_guard -v`（cwd 仓库根）
- 结果：**Ran 34 tests in 5.726s / OK / exit 0**（日志 `.tmp-m4-6-review/py-tests.log`）。日志中的坏时间 warning、重复正文 hash、故意恢复演练失败均为测试内负控输出，终态 OK。
- `data/state/dsh_turns.jsonl`：测试前备份到 `.tmp-m4-6-review/dsh_turns.jsonl.bak`；测试前后 SHA-256 均为 `2BFABC4EE049998812DD569D569C4522813BB47A4733B1ED072A4AC44936AB6D`（15752 字节，mtime 未变），**tests_py 未污染真实 state**，无需恢复。
- 真实库 `data/livingmemory/livingmemory.db`：测试/探针前后 SHA-256 均为 `5008635E63538876148BC6F452DF67B89668CDF92C600786F404A0D13D0776FD`（106496 字节，mtime 未变）。
- 真实用户配置 `C:/Users/Administrator/.dsh/lysmor-companion/config.json`：前后 SHA-256 均为 `28E8EFB23B3059F987A7F8DC8902A15D5EE27135E414FF51168387C35559B571`（1516 字节，mtime 未变）。

### 1.4 真实库状态、备份与负控（只读）

- `memory_writer.py --verify-fts --json --db data/livingmemory/livingmemory.db`：**rc=0**，`{"ok":true,"active":22,"fts":22,"missing":[],"extra":[],"errors":[],"active_total":22,"empty_active":0}`。
- `--verify-timestamps --json --db ...`：**rc=0**，`{"ok":true,"checked":25,"issues":[]}`。
- 真实备份演练：`make_backup.py --drill data/livingmemory/backups/livingmemory_complete_20261217_220708.manifest.json` → **rc=0，checked=12 / missing=[] / mismatch=[] / errors=[] / extracted=12**。包内 1 个 DB + 11 个 state 文件，包含 `state/persona/{traits.json,identity.txt,identity_anchor.txt,beliefs.jsonl,persona_origin_events.jsonl,pet_touch.json}` 与 `self_emotion.json/relationship.json/scars.json/her_notes.jsonl/self.json`。manifest `dbCounts.documents=25, livingmemory_memories_fts=22, missing_targets=[]`。
- S-26 负控（在临时副本 `.tmp-m4-6-review/neg-fts.db` 上删 1 行 FTS，不动真实库）：`verify_fts` → `ok=false, active=22, fts=21, errors=["count_mismatch:active=22 fts=21","missing_active_rows:1"]`；`rebuild_fts` 后 → `ok=true, active=22, fts=22, rebuilt=22`。真实库哈希保持 `5008635E...`。
- 真实库仍保留两份备份：`livingmemory_pre_fts_20261217.db` 与 `livingmemory_complete_20261217_220708.db(+manifest+_files)`；另有旧的 `livingmemory_complete_20261216_113225.db`。真实库只读校验/探针均未改动它。

## 2. M4-1..M4-5 汇总

| 卡 | 交付与测试 | 既有审查结论 | 本轮复核 | 状态 |
|---|---|---|---|---|
| M4-1 W 线上下文装配接线 | `src/context/{budget,assembler}.js`、index pre-step 接线；context-wiring 21 + context-assembler 48 | rev-m4-1c **pass**（37/37 探针；lib 31 文件一致） | 全量/定向通过；S-24 微基准 prefetch hit p50=0.195ms（20 样本，max 0.434ms），miss p50=15.45ms / max=16.55ms <300ms；S-25 recall 失败注入「记忆暂时读不到」且不出现「没有相关记忆」，空结果才出现「没有相关记忆」 | **pass（关账）**；带 3 条 low 观察（见 §7） |
| M4-2 鱼脑记忆层 | `memory_writer.py`、`memory_recall.py`、`memory_consolidate.py`、`standalone_webchat.py`、`make_backup.py`；tests_py 34 项 | rev-m4-2b **pass**（H1/H2/M1/M2/M3/M5 关闭；L 级残余） | Python 34 OK；真实库 verify-fts 22/22、verify-timestamps 25/0、备份演练 12 文件；S-26 副本负控真红；S-27/S-28/S-29 对应单测通过 | **pass（关账）**；L7/L8/L9 等 low 带入 |
| M4-3 协议握手/held/四类错误 | `brain/protocol.js`、`bridge.js`、`outbox.js`、index 接线；protocol-held 23 | rev-m4-3 **pass**（4 medium 返修） | **M-1..M-4 全部独立探针关闭**（§3.1）；S-30 真实 apply 假鱼脑 999 → 自动握手 version + held 增长；S-31 三时间同刻 diff=0ms、ISO 直写 age=null | **pass（关账）** |
| M4-4a 形象 presence + priority + moodface 钩子 | `src/presence/{motion,expression,lipsync}.js`、`live2d.js`、`moodface.js`；presence 29 | rev-m4-4a **needs_revision**（F-1 blocker、F-2 high、F-3/F-4 medium） | F-1/F-2/F-3 已由 M4-5 接线关闭；F-4 部分关闭（真实 exp* override 生效、负控红；共享构建未落地 = I-2 medium） | **pass（附遗留 I-2）** |
| M4-4b 健康四态/鉴权/限流/sys 别名 | `sys/health.js`、`host/middleware.js`、index；sys-health 23 + auth-guard 23 | rev-m4-4b **needs_revision**（H1 high、M1..M4） | **H1/M1/M2/M3/M4 全部独立探针关闭**；/sys/health 已内联 protocol.held；/sys/timings 已带 recent 最近 10 条；S-36/S-38/S-39 路由级/纯逻辑通过 | **pass（关账）**；低风险见 §7 |
| M4-5 配置 v4 + 前端 + 视频适配 | `config.js`、`client.js`、`code/video/static/live2d/{live2d,live2d2,moodface}.js`；config-v4 15 + m4-frontend 25 | rev-m4-5 **needs_revision**（I-1 high、I-2/I-3/I-4 medium、I-5..I-12 low） | I-1/I-3/I-4/Pill/loading 均关闭（§3.3）；I-8 已修（/sys/health 内联 held）；I-10 已修（lib 37/37 一致）；**I-2 medium 仍开**；I-5/I-6/I-9/I-11/I-12 low 仍开 | **pass（附遗留 I-2）** |

## 3. 各卡返修项独立复核（独立探针，不只读报告）

### 3.1 M4-3 返修关闭表

| 项 | 要求 | 独立探针结果 | 判定 |
|---|---|---|---|
| M-1 | 发现失败归 refused，退避 0.5/1/2/4s | `classifyError` 对 discovery 失败消息与带 `code/class=E_REFUSED` 错误均返回 `refused`；`backoffDelay('refused',0..4,9)` = [500,1000,2000,4000,8000,30000]；真实 `createOutbox.drain`（send 抛 discovery 失败，假 timer 捕获）4 次重试延迟实测 **[500,1000,2000,4000]**，日志 4 条 `[refused]`，无 dead，游标未前进 | **关闭** |
| M-2 | 408/429 可重试（非 dead） | `classifyError(null,408/429)` = `timeout`，400=`http-4xx`，503=`http-5xx`；outbox 真 drain：408,408,200 → 重试延迟 [1000,4000] 后 ack，pending=0，无 dead；429 → 调度 1000ms 重试、pending=1、无 dead；400 → dead 1 条 `errorClass=http-4xx,status=400`、游标前进 | **关闭** |
| M-3 | held 连续 4xx 3 次 → dead 且后续继续 | held 两条（bad-1 持续 400、good-2 成功）：第 1 次 `attempts=1,dead=0,remaining=2`；重建 store（模拟重启）第 2 次 `attempts=2`；第 3 次 `dead=1,sent=1,remaining=0,failed=false`，`held/dead.jsonl` 记录 bad-1 attempts=3 errorClass=http-4xx，good-2 已发送；408/429/500 各 4 次 drain 均 remaining=1/dead=0 | **关闭** |
| M-4 | 自动握手不再被 env 绕过（仅 ctx.__lysmorTestHooks 替身） | 真 `apply(index.js)` + 临时 `LYSMOR_COMPANION_DIR` + 假鱼脑 health=999：进程 env `LYSMOR_TEST_HOOKS=1`、ctx 无 `__lysmorTestHooks` 时，apply 后无需任何显式调用，`/outbox.protocol` 实测 `checkedAt` 非空、`compatible=false, reason=version, remote.protocolVersion=999`；预置 outbox 记录被转入 `held/turns.jsonl`（1 行，held.count=1），未走 /api/turn；同一 env 下仅当 `ctx.__lysmorTestHooks=true` 时 `checkedAt=null`（替身跳过） | **关闭** |

### 3.2 M4-4b 返修关闭表

| 项 | 要求 | 独立探针结果 | 判定 |
|---|---|---|---|
| H1 | 本地库不可读 + fish ok → /sys/health 不为 ok（unknown/failed，memory-unreadable，skippedChecks 含原因） | 真 apply + 临时配置 voice 启用 + `LYSMOR_MEMORY_DB` 指向不存在库 + 假鱼脑 health ok v4：`/sys/health` → `status=unknown`（非 ok），memory finding `{status:unknown, code:memory-unreadable, detail:"unable to open database file"}`，`skippedChecks=["memory: memory-unreadable"]`，failedFaces=[]；纯 health 探针同样 `unknown` + skippedChecks；反向：用真实配置副本（fishRuntimeDir 指向真实路径，真实库只读）→ memory finding `ok / livingmemory.db readable`，不误报 | **关闭** |
| M1 | secretKey/privateKey/嵌套对象脱敏 + POST `***` 还原 | 真路由 GET /config：`customSecrets.secretKey/privateKey/nested.apiKey/deep.password` 全为 `***`，`deep.list` 数组元素全 `***`，`deep.count=7` 保留，响应体无任何明文；POST 回传 `***` + maxTokens=640 + 新增 `newSecretKey:'***'` → 200，磁盘 secretKey/privateKey/nested.apiKey/deep.password/list 全部还原原值，maxTokens=640 落盘，voice.apiKey/bridge.token 未动，新增 `***` 键被丢弃（不落盘字面 `***`），POST 响应仍无明文 | **关闭** |
| M2 | 回环 GET/WS Upgrade 带 evil Origin → 403 | 纯 guard：回环 GET/HEAD/Upgrade 带 `Origin: http://evil.example` 均 403 `CROSS_ORIGIN`（带有效 token 仍 403）；同源 GET 200；非回环无 token GET/WS 401；`sec-fetch-site: cross-site` 403；路由级：GET /config 带 evil Origin 403，同源 GET 200，token+evil 403；WS upgrade `/__lysmor-companion/ws/video` 回环 evil Origin → socket 写出 403、token+evil → 403、非回环无 token → 403 | **关闭** |
| M3 | apply 后自动自检（cached:true 可命中）+ bridge refused 退避重试（注入 timer/短 env 验证，dispose 清理） | 真 apply + 假鱼脑在线：未发任何请求前已探测 `/api/health` 1 次；首读 `/sys/health` → `cached:true`；短 env（base=40ms,max=80ms,attempts=3，测试替身禁用自动握手避免干扰）离线：430ms 内共 4 次 health fetch（1 启动 + 3 重试），180ms 后仍 4 次（有界停止），`/sys/health` bridge finding `failed/refused`；dispose：在途重试定时器清理（dispose 前 1 次，等待 180ms 后仍 1 次），`LYSMOR_STARTUP_CHECK_DELAY_MS=60` 下 apply 后立即 dispose，130ms 内 0 次探测；纯 `createBackoffRetrier` 注入 timer 延迟 [100,200,250,250]（cap=250）、4 次后 exhausted、reset 可重排、stop 清定时器 | **关闭** |
| M4 | 默认限流 asr 10 容量 +10/min、tts/say 30+30/min | 纯 guard：`defaultLimits` 实测 asr {10,10}、tts {30,30}、say {30,30}；asr 前 10 次允许、第 11 次 429 `RATE_LIMITED` `retryAfterMs=6000`，5999ms 仍拒，6000ms+ 恢复 1 令牌并立即被下一次消耗；tts/say 各 30 次允许、第 31 次 429 `retryAfterMs=2000`；asr 耗尽后 queue/played 不受限；路由级 11 次 ASR：前 10 非 429、第 11 次 429 + `retryAfterMs>0` + `Retry-After`，queue 200，played/tts 非 429 | **关闭** |
| 追加 | /sys/health 含 protocol.held；/sys/timings 含 recent 最近 10 条 | 真 apply 预置 2 条 held：GET /sys/health 返回顶层 `protocol.held.count=2`（含 bytes/oldestAt/newestAt/warn/reasons/dead/lastError*）；记录 12 条 metrics 后 GET /sys/timings：`recent.length=10`、首条 ms=3、末条 ms=12，`stages.m46_probe={n:12,p50:6,p95:12,...}`，`/voice/timings` 与之逐字节相同 | **关闭** |

### 3.3 M4-4a / M4-5 返修关闭表

| 项 | 要求 | 独立探针结果 | 判定 |
|---|---|---|---|
| F-1 / S-32 | client.js 两处 priority 默认 2/0 保留 | VM 真执行 client `live2dCommand`：motion 缺省→2、显式 0→0、显式 3→3；action 缺省→2、显式 0→0；源码无 `Number(item.priority) || 3` 与 `model.motion(action, 0, 3)`；传给假 model.motion 的参数实测 [2,0,3,2,0] | **关闭** |
| F-2 | 拒绝记录 | VM 真执行：Promise resolve false → `__lysmorMotionRejected` 增 1 条 `{group:'happy',priority:0,reason:'motion-rejected'}`；Promise reject → reason 保留原错误；同步 throw → 返回 `unknown` 且记录 `boom`；3 条均有 `console.warn` 与 `HER_CTL.notice`「动作被模型拒绝：...」；priority 0 保留在记录中 | **关闭（可见性目标）**；low 残余 I-6 见 §7 |
| F-3 / I-4 | 主视频页与 widget2 均 hook；ticker 不双写 | VM 分别加载 `live2d.js` 与 `live2d2.js` + moodface（假 PIXI/假 core，internalModel.on 可用）：两者 `__companionMoodfaceMode='hook'`、无错误、适配器保留 `coreModel` 且有 `beforeModelUpdate/on`、listener 数 1；hook 写入顺序 mouth(0)→expr(8)→blink(9)→look(11)；ticker hook 模式不写 `ParamMouthOpenY`；提供 `__companionLookParams` 时不写 `ParamEyeBallX/Y`（只写 AngleX/Y/BodyAngleX/Breath）；移除 look 层后 ticker 恢复写眼球但仍不写口型；无 `internalModel.on` 时两页均回退 static、传裸 coreModel、不崩，ticker 仍写口型/眼球 | **关闭** |
| F-4 | EXPR_OVERRIDES 与共享 expression.js 一致；真实 exp* 路径生效；负控 | VM 取 moodface 内 `EXPR_OVERRIDES` 与 import 的 `EXPRESSION_PRESETS` 比对：8 个共享情绪键的 overrideMouth/Eye/Look 全部一致（mismatches=0）；新增 12 个 `exp*` 键共 20 键：`exp05_oo/exp06_xx/exp08_worry/exp08_chestnut` 的 overrideLook=blend、其余 none，overrideEye 全 none。真实轮询路径（假 fetch `/api/mood` 返回 `expression:'exp08_worry'` → `__companionRefreshMood()` → want=exp08_worry → hook）：`ParamEyeBallX=0.2`（0.4×0.5），`PARAM_EXP7=-1` 照写，`ParamEyeLOpen=0.254`（overrideEye=none 时眨眼保持，时刻 4650ms 处于眨眼闭眼相位）；纯模块 29 测试通过。负控（内存中临时副本把 `exp08_worry` 改为 overrideEye='block'，不改生产文件）：同场景 `ParamEyeLOpen` 不再写出 → 眨眼断言必红。**但生产 moodface 仍是手抄表，未 import/构建共享 expression.js；client.js 另有独立 LIVE2D 引擎——共享构建未落地** | **部分关闭**（真实路径+负控关闭；共享构建/I-2 仍开） |
| I-1 | 真实 exp* 轮询路径 override 生效（exp08_worry→look 0.2；overrideEye none 眨眼保持） | 同上真实轮询 VM：look=0.2、EyeLOpen≈0.25397 写出、PARAM_EXP7=-1；主视频页与 widget2 两页一致 | **关闭** |
| I-3 | 面板 recent 最近 5 条 + stages p50/p95（VM 渲染） | 服务端：12 条 samples 后 /sys/timings recent=10 条（首 ms=3、末 ms=12），stages 带 n/p50/p95/p99/min/max/last。前端 VM 真渲染 SystemView（迷你 React hooks + 假 fetch 返回 recent 7 条 s0..s6、stages prestep p50=21/p95=65、tts p50=5/p95=9）：标题「最近打点（/sys/timings，最近 5 条）」；表格前 15 个 td 实测 `s2,30,09:08:09, s3,40,09:08:10, s4,50,09:08:11, s5,60,09:08:12, s6,70,09:08:13`；同时渲染「阶段延迟 p50 / p95」表（prestep 21/65、tts 5/9） | **关闭** |
| I-4 | live2d2.js 适配器 hook 模式 + ticker 不双写 | 见 F-3 行：widget2 VM 实测 hook、适配器、帧顺序、ticker 不写口型/眼球、static 回退全部通过 | **关闭** |
| Pill | data-health-status 透传 | VM 渲染真实节点树：Pill 根节点为 `span`，`props['data-health-status']='degraded'`、className 含 `lx-pill warn`；四态/失败/loading 值由测试覆盖且全量通过 | **关闭** |
| loading | 显示「检查中…」 | VM 渲染：健康请求挂起（假 fetch Promise 未 resolve）时，页面文本含「检查中…」且不含「健康状态不可用」，badge `data-health-status='checking'`、文本含「检查中…」；resolve ok 后切换「ok · 正常」、badge `ok` | **关闭** |
| I-2 | 共享构建/两前端消费共享 expression.js（S-34） | 全仓引用检索：`src/presence/expression.js` 仅被 tests 与 lib 自身引用；moodface 仅在注释提及 `EXPRESSION_PRESETS`，实际手抄 20 键表与独立 FRAME_WRITERS；client.js 有独立 `LIVE2D_PRESETS` 与 `live2dAttachHook` 引擎；无共享构建生成/漂移校验；无两前端真实参数 diff | **仍开（medium，带入 M5/收尾）** |

## 4. S-24..S-39 对照表

| # | 场景 | 判定 | 实测/证据与缺口 |
|---|---|---|---|
| S-24 | 预取已开说长请求：prestep_wait_ms p50 ≤50ms，不命中 ≤300ms | **实测通过（假宿主/微基准）** | 独立 `probe-s24.mjs`：createAssembler 真时钟、假 fetchL2/recall（recall 延迟 5ms）：20 次 prefetch 命中 `elapsedMs` p50=**0.195ms**（min 0.115 / max 0.434），stats.prefetchHits=21/liveFetches=0；20 次未命中 p50=15.45ms、p95=16.33ms、max=16.55ms <300ms。context-wiring 21 例中预取命中写 `prestep_wait_ms` 到 /voice/timings 通过。真实 DSH 宿主端到端 p50 未测（deferred）。 |
| S-25 | 鱼脑断开：turn 继续；注入「记忆暂时读不到」；不冒充「没有记忆」 | **实测通过（脚本/假宿主）** | 独立 `probe-s25.mjs`：recall 抛错 → `recallFailed=true, degraded=true`，`l2.sections.memory="记忆暂时读不到"`，文本不含「没有相关记忆」，L1 仍在；recall 返回空 lines → `recallFailed=false`，含「没有相关记忆」且不含「记忆暂时读不到」。context-wiring 21 例含 recall 抛错/挂起超时降级用例通过。 |
| S-26 | 重建 FTS 后 verify：FTS==active==22，逐条整行 MATCH 命中 | **实测通过（真实库只读+副本负控）** | 真实库 `--verify-fts`：ok=true, active=22, fts=22, missing=[], extra=[], errors=[]；副本删 1 行 FTS 后 verify 红（count_mismatch + missing_active_rows:1），rebuild 后 22/22 绿；真实库哈希前后不变 `5008635E...`。 |
| S-27 | 90 天重要记忆 + 11 条碎记忆：重要记忆进前 2 且被注入 | **实测通过（夹具）** | `tests_py.test_recall_v2` 6 项全 OK，含 `test_s27_90day_important_enters_top2_and_injection`、`test_formula_v2_exact_and_legacy_option`、`test_protection_keeps_important_when_truncated`、`test_mutation_recency_only_breaks_s27`、`test_active_filter_and_body_hash_dedupe`、`test_l3_invalid_created_at_uses_neutral_age_and_counts`。 |
| S-28 | 同 turn 重放两次只落一条 | **实测通过（脚本/单测）** | `tests_py.test_memory_writer_fts` 的 `test_s28_replay_same_turn_writes_one_row`、`test_s28_s31_consolidate_dsh_replay_and_time` 通过（34 项 OK）；M4-2b 复审记录双线程 Barrier 同 key 并发仅 1 行、duplicate=true。 |
| S-29 | 删除一个 persona 文件恢复演练报缺失，不静默成功 | **实测通过（真实备份演练+单测）** | 真实 manifest `--drill`：checked=12/missing=[]/mismatch=[]/errors=[]/extracted=12；`test_backup` 3 项全 OK，含 `test_s29_backup_manifest_hashes_and_drill_detects_missing`、`test_s29_deleted_persona_file_vs_previous_backup_reported`、`test_s29_missing_source_target_recorded_and_drill_red`（缺失时 ok=false 真红）。 |
| S-30 | 伪造 protocolVersion=999：对话可用；写路径 held 增长；面板告警 | **实测通过（真实 apply+假鱼脑）** | 独立 `probe-wiring.mjs`：env `LYSMOR_TEST_HOOKS=1` 且 ctx 无替身标志时自动握手照常执行 → `compatible=false, reason=version, remote.protocolVersion=999`；预置 outbox 记录被转入 held，`held/turns.jsonl` 1 行、`protocol.held.count=1`；未调用 /api/turn。protocol-held 的「真 apply：999 → 对话/工具仍可用、writeback 进 held；恢复 4 后补投」用例通过。面板告警：健康卡片 VM 渲染 held warn=true/count/reasons 通过；>100 条时 getWarnings 注入 `protocol.held.warn` 由 sys-health 用例覆盖。真实鱼脑进程未重启验证（deferred）。 |
| S-31 | 升级后补投三处时间一致（<1s）；负控 ISO 直写变红 | **实测通过（脚本/单测）** | 独立纯探针：ISO `2026-12-17T12:34:56.000Z` → 本地 `2026-12-17 20:34:56`（Asia/Shanghai）→ 解析 ms 与 ISO 差 **0ms**；epochSecondsOf=1797510896 同刻；本地格式 1 小时后 age=1h；**负控**把 ISO 直接当 created_at → `ageHoursFromCreatedAt` 返回 null（不静默 age=0）。`test_s31_iso_is_converted_and_raw_iso_fails_guard`、`test_s28_s31_consolidate_dsh_replay_and_time` 通过。 |
| S-32 | 不传 priority 不打断 NORMAL；priority:0 不变 3 | **实测通过（单测/VM）** | 独立前端探针：client VM motion/action 缺省→2、显式 0→0、显式 3→3，传入 model.motion 参数 [2,0,3,2,0]；presence 29 项全 OK（normalizePriority 缺省/非数字 2、0 保留、越界夹紧、小数截断；live2d normalizeCommand 同）。真实模型/浏览器未测（deferred）。 |
| S-33 | 视频页录 10s 无 600ms 周期回零；错标 overrideEye 负控变红 | **部分：VM/负控通过；真实 10s 视频 deferred** | 源码/VM：moodface 无 `setInterval(paint,600)`，仅 tick 轮询（interval 无 600）；hook 帧写入 mouth→expression→blink→look；主视频页与 widget2 均 hook。负控：内存副本错标 exp08_worry overrideEye=block → `ParamEyeLOpen` 不写出，眨眼断言变红；纯 expression 模块 presence 测试同样覆盖错标 block 变红。真实浏览器加载 model3.json 的 10s 参数采样未执行（环境/模型外部依赖，deferred）。 |
| S-34 | 两前端同一情绪参数一致（截图/参数 diff） | **未达成（部分；I-2 medium 遗留）** | 表值层：moodface `EXPR_OVERRIDES` 8 个情绪键与共享 `EXPRESSION_PRESETS` 逐字段一致，另补 12 个 exp* 别名；真实 exp* 路径与主视频/widget2 VM 各自通过。**但**共享 `presence/expression.js` 未被生产消费（仅 tests/lib 引用），moodface 是手抄表 + 独立 FRAME_WRITERS，client.js 是另一套 `LIVE2D_PRESETS/live2dAttachHook`，无构建期生成/漂移校验，无真实双前端同情绪参数 diff 或截图。结论：当前手抄表/未共享构建**不满足** §5.10-1 与 S-34 的「参数一致」要求；需在 M5/收尾以共享构建+双端对比测试补齐。 |
| S-35 | 面板各页签无空壳；健康/通话/状态有真实数据 | **部分：系统页健康卡 VM 通过；其余页签/真实页面 deferred** | VM 真实渲染 SystemView：健康卡消费真实 /sys/health 形状（四态徽章、held 内联、failedFaces、skippedChecks、warnings）、loading「检查中…」、失败「健康状态不可用」、timings recent 5 条 + stages p50/p95、/voice/timings 回落均通过；通话线不可用判定与两处通话条由 m4-frontend 用例覆盖；其余页签真实数据/真实 DSH Web 页面未逐一验收（deferred）。 |
| S-36 | 断网/端口占用/慢响应三态可区分；skippedChecks 可见 | **实测通过（假宿主/注入）** | 纯 health：refused→failed/code refused/failedFaces=[bridge]；timeout（挂起探针超时）→unknown/code timeout；memory 不可读→unknown/memory-unreadable 且 skippedChecks 含 `memory: memory-unreadable`；voice disabled/presence 未装→skippedChecks 可见；真 apply 离线 /sys/health=failed、/api/lysmor/health HTTP 200 + ok:false + status failed + error + findings + protocol。真实网络断网/端口占用环境未在部署机单独演练（假宿主覆盖等价错误类，deferred 真实环境）。 |
| S-37 | 20 条样本跑通话：面板能读 p50/p95；e2e - sum(段) ≤50ms | **部分：面板 p50/p95 可读 VM 通过；真实 20 样本通话/e2e 误差 deferred** | 服务端 /sys/timings 返回 stages 每阶段 n/p50/p95/p99/min/max/last 与 recent 最近 10；前端 VM 渲染 p50/p95 表通过；metrics 12 条样本测试 p50/p95 计算正确；真实 20 样本通话与 e2e-sum≤50ms 未测（deferred）。 |
| S-38 | 非 loopback 无 token 写 401/403；`..` 被拒；dialogue 用途 403；负控去中间件变红 | **实测通过（路由级/纯逻辑+负控）** | 独立纯 guard：非回环 GET/WS 401、跨源 GET/HEAD/WS/写 403 CROSS_ORIGIN（带 token 也 403）、`/asset?name=../../package.json` 403 BAD_PATH；路由级：跨源 GET /config 403、同源 200、WS upgrade 跨源/非回环 403；LLM 代理 dialogue/chat/reply 403、summary 仅 1 次进 llm（auth-guard 用例通过）；负控「去掉中间件→非回环写 200」由 auth-guard 用例真跑通过（全量 735 含）；`/sys/health` 守卫异常 fail-closed 403 GUARD_ERROR 记 health。 |
| S-39 | 连发 20 次 ASR 触发 429；朗读与播放不受影响 | **实测通过（路由级/纯逻辑；真实音频播放 deferred）** | 独立纯 guard：asr 第 11 次 429 retryAfterMs=6000、tts/say 第 31 次 429 retryAfterMs=2000、queue/played 不受限；真 apply 路由级 11 次 ASR：前 10 非 429，第 11 次 429 `RATE_LIMITED` + retryAfterMs + Retry-After 头，`/voice/queue` 200，`/voice/played`、`/voice/tts` 非 429；auth-guard 路由级 22 次 ASR 用例通过。真实朗读/播放音频未播放（deferred）。 |

## 5. 独立探针汇总

脚本与原始结果均在 `.tmp-m4-6-review/`（非生产代码；未复用被测测试断言文件）：

| 探针 | 结果 | 覆盖 |
|---|---|---|
| `probe-pure.mjs` → `probe-pure.json` | **12/12 PASS** | M4-3 M-1/M-2/M-3；S-31 时间+ISO 负控；M4-4b M4 限流默认/补桶；M2 GET/WS Origin+穿越；M3 retrier 注入 timer；H1 纯 health unknown/skippedChecks；metrics p50/p95/recent |
| `probe-wiring.mjs` → `probe-wiring.json` | **9/9 PASS** | 真 apply(index.js) + 临时 `LYSMOR_COMPANION_DIR`：M-4 env 绕过+999→held 增长；H1 真路由 memory-unreadable；M1 脱敏/POST 还原；M2 路由 GET/WS 403；M3 启动自检 cached:true+退避有界+dispose 清理；/sys/health 内联 held；/sys/timings recent/stages；/api/lysmor/health 离线兼容；S-39 路由级 429；真实配置副本+真实库只读 memory=ok |
| `probe-frontend.mjs` → `probe-frontend.json` | **5/5 PASS** | client VM F-1/S-32、F-2；视频 live2d.js+live2d2.js+moodface VM（F-3/I-4/I-1 真实 exp* 轮询、帧顺序、ticker 协调、static 回退）；F-4 表一致性 + 内存变异负控；SystemView VM 渲染 I-3 recent 5 条+p50/p95、Pill data-health-status、loading「检查中…」 |
| `probe-s24.mjs` → `probe-s24.json` | **通过** | 20 样本 prefetch 命中 p50=0.195ms ≤50ms；未命中 max=16.55ms ≤300ms；stats 计数正确 |
| `probe-s25.mjs` → `probe-s25.json` | **通过** | recall 失败 vs 空结果文案严格区分 |
| `probe-config.mjs` → `probe-config.json` | **只读通过** | 真实 config 未改；纯 migrate 预测 + 临时目录副本真 loadConfig 演练（见 §6.3） |
| Python unittest | **34 OK** | 5 个指定模块全通过 |
| 真实库只读校验 + 备份演练 + 副本负控 | **全通过** | 见 §1.4 |

## 6. 集成风险检查与部署注意

### 6.1 守卫是否误伤既有路由/WS/客户端 fetch

- 全量 735（734 pass / 1 skip）与定向 207/207 通过，覆盖 say-wiring、speech-wiring、runtime-apply、voice-runtime、events-sse、talk-lane、protocol-held、sys-health、auth-guard 等既有路由/客户端用例，未见守卫误伤。
- 抽查：回环 GET /config 无 Origin 200；同源 GET 200；回环 POST /rational 无 Origin 200；非回环带有效 Bearer/x-lysmor-token 放行（auth-guard 用例）；`/voice/queue`、`/turn/state`、`/voice/played` 不受限流；LLM 代理 summary 200、dialogue/chat/reply 403。唯一口径变化：回环 GET/HEAD/WS 若带跨源 Origin 或 `sec-fetch-site: cross-site` 会被插件层 403（符合 M2 要求；真实浏览器同源请求带同源 Origin 或 Sec-Fetch-Site: same-origin，实测 200）。

### 6.2 /sys/health 四态与 /api/lysmor/health 兼容

- `/sys/health` 200 返回四态 `status/findings/warnings/skippedChecks/failedFaces/protocolVersion/checkedAt/cached` + 本轮新增内联 `protocol`（含 held）；顶层 `ok:true` 只表示 HTTP/服务成功，**不等于健康**，调用方必须读 `status`（M4-4b L1 仍为 low 风险）。
- `/api/lysmor/health` 鱼脑离线实测仍 HTTP 200，保留旧字段 `ok:false` + `error` 字符串，同时并入 `status:'failed'`、`health` 四态对象、`findings/failedFaces/protocol`（含 held）。仓库内既有消费者兼容通过；外部调用方若只看 HTTP 状态码会误判为健康（L5 风险，建议文档强调检查 `ok`/`status`）。
- 客户端：/sys/health 已有内联 protocol.held 时不再二次请求 /outbox（VM 断言通过）；旧服务无内联时回退 /outbox/warnings 解析。

### 6.3 配置 v4 迁移对真实用户配置的影响（只读核对）

- 真实 `C:/Users/Administrator/.dsh/lysmor-companion/config.json`：1516 字节，SHA-256 `28E8EFB2...59B571`，mtime `1797488225438`，**无 schemaVersion**；顶层键 model/bridge/panels/proactive/voice/art；非敏感事实：bridge.port=8791、fishRuntimeDir=D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime、autoApply=true、hasToken=false、voice.enabled=true、provider=mimo、hasApiKey=true。目录已有 `config.json.bak`（1472 字节，SHA-256 `d0c76d30...`）。审查前后真实文件哈希与 mtime 均未变。
- 纯 `migrateConfig` 预测：migrated=true, fromVersion=0, schemaVersion=4；原 6 个顶层段的所有叶子值逐项比对 **changedOriginalLeaves=[]**（voice 顶层对象因新增 `voice.asr` 默认字段而不逐字相等，但原叶子全部保留）；新增顶层键 context/gate/interrupt/memory/obs/playback/presence/progress/schemaVersion/talk；voice.asr 补 mode=final/preview=false/previewMinMs=400/reopenMs=800 等，voice.tts 补 concurrency=2/cacheSize=64/fallback=['mimo','text'] 等，memory/presence/obs/talk/gate/interrupt/progress 默认值与 §3.9 一致。
- 在隔离临时目录复制真实配置后真调 `loadConfig()` 演练：migrated=true，磁盘 schemaVersion=4（2702 字节），`config.json.bak` 与原文件逐字节相同，fault=null，voice.apiKey/bridge.token 原值保留，所有旧顶层段保留（含新增嵌套默认）。
- **风险（I-12 low）**：真实首次加载新 lib 会迁移并**覆盖现有 1472 字节的 config.json.bak**，且迁移备份/写回未使用 saveConfig 的 lock；建议部署/重载插件前手工另存当前 config.json，确认迁移后 schemaVersion=4、旧值与密钥逐项保留、.bak 等于迁移前原文。首次真实迁移尚未发生（真实文件仍为旧版）。

### 6.4 lib↔src、真实库、部署顺序

- M4 文件 lib↔src 37/37 一致（含 config/client/index/health/middleware/presence/context）；M5 并行新增的 `src/audio/capture.js`、`src/speech/asr.js` 尚未进 lib，属 M5 工作，不阻塞 M4，但进入 M5 前需正常 build。
- 真实库已处于验收态：verify-fts active=22/fts=22/errors=[]、verify-timestamps 25/0、备份包含 persona 等 12 文件；审查全程未修改真实库（哈希不变）。
- **鱼脑必须重启**：`standalone_webchat.py` 的 `/api/health` 新增 protocolVersion/schemaVersion、`/api/turn` 幂等与 `turn_ids.json` 持久化只在鱼脑进程重启后生效。若新插件对旧鱼脑：握手返回 version 不匹配 → 对话继续但写回进 held（不丢、面板 held 增长/告警），重启后下一次握手/轮询自动补投。建议顺序：备份真实 config → 重建 lib（已一致）→ 重启鱼脑并确认 `/api/health` 返回 protocolVersion=4/schemaVersion=4 → 重载插件 → 查看 `/__lysmor-companion/outbox` 的 `protocol.compatible=true` 与 held 回落；视频页/浏览器刷新静态 `live2d.js/live2d2.js/moodface.js`（未做真实浏览器验收）。
- `tests_py` 不污染真实 data/state：本次跑完 dsh_turns.jsonl 哈希前后一致 `2BFABC...`。**但**既有 legacy `tests/test_proactive_retreat.py` 仍会向真实 dsh_turns.jsonl 追加夹具行（M4-2 L9）；跑全量 legacy `tests/` 前仍需备份并事后恢复。

### 6.5 其他风险（low / 口径）

- **I-5（low）**：client.js priority 用 `Number.isFinite(Number(...))`，null/''/false→0、true→1、-1/9/1.5 不夹紧/截断，与共享 `normalizePriority`（非 number 缺省 2、clamp 0..3、trunc）不一致；服务端入队已归一，正常队列路径安全，直接调用 client dispatch/未来扩展有漂移风险。
- **I-6（low）**：F-2 仅处理 thenable；同步返回非 Promise false 不记录；异步拒绝时同步返回仍为 `'motion'`；初始 `m.motion('idle')`（client.js:2916）未包装。
- **F-5/I-9（low）**：moodface hook 每帧强制写 `ParamEyeLOpen/ROpen`（4.6s 周期眨眼），真实库自带 eyeBlink 在 emit 前执行，钩子可能覆盖库眨眼；真实模型未采样。
- **I-11（low）**：健康卡在「系统」页（配置表单页），不在 §5.10-4 字面「概览三卡片」；可见性偏弱；tests/index.js 头注释计数过期。
- **M4-3 low**：outbox 的 `rec.attempts` 从不写回（内存 attempt 重启归零、日志 window-expired 的 n 恒 1；windowMs 仍按 created_at 封顶）；离线写回走 outbox 而非 held（F-01 字面 vs §5.8-3 口径偏离，held.count 离线时为 0，靠 protocol.reason/outbox.pending 表达）；握手仅启动/健康/约 12s poll 刷新，期间旧鱼脑可能先收到写请求（L4）；3xx 归 timeout 重试至窗口过期（L5）。
- **M4-4b low**：/sys/health 顶层 ok:true 与 status failed 并存（L1）；`recordWarning` 是 recordIncident 别名，瞬时 guard 异常使健康持续 degraded 到重载（L3）；LLM 未知 purpose 落 other 非严格白名单（L4）；legacy health 离线 HTTP 200（L5）；sameOrigin 仅比较 Origin.host 与 Host，当前依赖 DSH 宿主 Host 校验兜底（L7）；探针超时只停止等待不取消底层探针（L2）。
- **M4-1c low**：compactLifeSummary 未输出 valence，长标签回退会丢 emotion_labels/hunger_text；memoryBase 自定义总预算路径不追加「（基础摘要已截断）」注明；仓库 M-7 基础摘要夹具实际 686 字而非标题 734 字。
- **M4-2 low**：L7 静态守卫仍有非常量拼接/join 绕过写法与裸字符串语句误报；L8 caller-conn 首次写旧库（缺 FTS 表）中途失败回滚后可能留下空 FTS 表需 rebuild；L9 legacy 测试污染 dsh_turns（见 6.4）。
- **真实环境 deferred**：真实浏览器/DSH Web 页面（四态徽章、10s 轮询、布局）、真实 Live2D model3.json 加载与 10s 采样、真实 WebAudio 播放/朗读与限流不阻塞播放的听感、真实 T 线、真实鱼脑进程重启前后补投、真实跨时区部署。

## 7. M4 遗留（带入 M5/收尾）

| 级别 | 项 | 说明/建议 |
|---|---|---|
| **medium（唯一未关闭的返修项）** | I-2 / S-34 共享构建未落地 | 将 `src/presence/expression.js` 的 FRAME_ORDER/override 表作为构建来源生成/注入 moodface 与 client，或统一两端消费共享产物；补双前端同情绪（含 exp*）参数 diff 测试/截图；消除手抄 20 键表与 client 独立引擎的漂移风险。不阻塞 M4 关账，M5/收尾必须跟踪。 |
| low | I-5、I-6、F-5/I-9、I-11、I-12 | 见 §6.5；I-12 建议部署前手工备份真实 config 并评估给首迁加锁/保留旧 bak。 |
| low | M4-3 L1/L2/L4/L5 | outbox attempts 持久化/退避日志、离线 held 口径修订、写路径版本 freshness、3xx 归类。 |
| low | M4-4b L1..L7 | 健康字段语义文档化（用 status 不用顶层 ok）、legacy health 状态码说明、guard Host 白名单、探针 AbortSignal、incident TTL。 |
| low | M4-1c 3 项观察、M4-2 L7/L8/L9 | 见 §6.5；L9 建议把 legacy `tests/test_proactive_retreat.py` 隔离到临时 data_root。 |
| deferred | 真实浏览器/模型/音频/T 线/真实鱼脑重启 | 部署机验收清单：重建 lib → 备份真实 config → 重启鱼脑确认 protocolVersion=4/schemaVersion=4 → 重载插件 → 真页面四态/held/timings/视频页 10s 采样/朗读限流/升级补投。 |

## 8. 复现命令与证据位置

- 全量 Node：`cd dsh-plugin/lysmor-companion && node --test tests/`（日志 `.tmp-m4-6-review/node-full-test.log`）
- 定向 Node：`node --test tests/context-wiring.test.mjs tests/context-assembler.test.mjs tests/protocol-held.test.mjs tests/sys-health.test.mjs tests/auth-guard.test.mjs tests/config-v4.test.mjs tests/m4-frontend.test.mjs tests/presence.test.mjs`（207/207）
- Python：见 §1.3 命令（日志 `.tmp-m4-6-review/py-tests.log`）
- 独立探针：`node .tmp-m4-6-review/probe-pure.mjs`（12/12）、`node .tmp-m4-6-review/probe-wiring.mjs`（9/9）、`node .tmp-m4-6-review/probe-frontend.mjs`（5/5）、`node .tmp-m4-6-review/probe-s24.mjs`、`node .tmp-m4-6-review/probe-s25.mjs`、`node .tmp-m4-6-review/probe-config.mjs`（只读预测+临时副本演练）
- 结果 JSON：同目录 `probe-pure.json`、`probe-wiring.json`、`probe-frontend.json`、`probe-s24.json`、`probe-s25.json`、`probe-config.json`
- 真实库/备份/配置保护：`dsh_turns.jsonl.bak` 与前后哈希见 §1.3–§1.4；未提交 git。
