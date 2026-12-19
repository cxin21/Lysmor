# M4-4b 审查报告：健康四态、统一路由守卫/鉴权、限流、/sys/* 别名与 config 脱敏
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

日期：2026-12-17；审查者：rev-m4-4b；仓库：`D:/DSH-PLUGIN/Lysmor`；基线 HEAD：`28c73ec9b4b45ac64d6378936df9654d1e9a0743`。

## 结论

**needs_revision（需返修）**。核心实现与测试整体扎实：目标测试 36/36、相关回归 140/140、全量 716 pass / 0 fail / 1 skip；独立纯逻辑探针 28/28、真实接线探针 17/17；三组变异均把对应测试打红并已逐字节恢复。

但存在 1 个高优先级功能问题与若干安全/设计口径缺口：
- **High**：默认 memory 探针在本地 `livingmemory.db` 不可读时，只要鱼脑 `/api/health` 返回 ok，就把 memory finding 报成 `ok`；当 voice 等其余面正常时 `/sys/health` 整体返回 `status:"ok"`，四态自检出现假绿。
- **Medium**：config 脱敏键名正则漏掉 `secretKey`/`privateKey` 等未知密钥字段（GET 明文泄露，POST `***` 反向写坏）；WebSocket/GET 的跨源 Origin 未由插件守卫拒绝（当前 DSH 宿主层有 Host/Origin fence 兜底，属纵深防御缺口）；启动自检未在 apply/启动时执行且 refused 无退避重试；限流默认值与“10/5min、30/15min”的口径不一致。

## 审查对象与基线哈希

| 文件 | 基线 SHA-256 | 说明 |
|---|---|---|
| `dsh-plugin/lysmor-companion/src/sys/health.js` | `2F5B227FB96D50D558ED3C7FA006A2E8004EA568CD3C50F671D90012382503BA` | 297 行，新 |
| `dsh-plugin/lysmor-companion/src/host/middleware.js` | `5293E36E5A3F763D12D0FB4FC8EC98260060E86ECD25C93D76EA81CD8C5DA992` | 312 行，新 |
| `dsh-plugin/lysmor-companion/src/index.js` | `EF217F65DD6C861F34436470F4C44FD71AC7F64EFD4640F575773BCC7FE54AAC` | 5343 行，接线修改 |
| `dsh-plugin/lysmor-companion/tests/sys-health.test.mjs` | `94645A7A614B724B632E75A99D513996A7CCAFCFC7E8E80588B1BB9A298110C7` | 18 例 |
| `dsh-plugin/lysmor-companion/tests/auth-guard.test.mjs` | `D8F3E63907A9CC1FF6E9AA7DB971088200BBEB648C4ACE38DA56538181891FFE` | 18 例 |
| `dsh-plugin/lysmor-companion/tests/index.js` | `6BA92E431390C4B495FDA8375B0A10EC178D9A506F97F765B915C255A66C1E5E` | 注册新用例 |

审查期间只修改了本报告（`docs/review/m4-4b-health-auth.md`）；未提交 git；未触碰 M4-5 并行文件（`src/client.js`、`src/config.js`、`code/video/static/live2d/*`、`src/presence/*`、`tests/config-v4.test.mjs`、`tests/m4-frontend.test.mjs`）。变异测试临时修改 `src/host/middleware.js`、`src/sys/health.js` 后已按备份恢复，恢复后六个文件哈希全部等于上表基线。探针脚本/日志保存在未跟踪的 `.tmp-m44b-review/` 供复核。

## 测试结果

| 命令 | 结果 | 备注 |
|---|---|---|
| `node --test tests/sys-health.test.mjs tests/auth-guard.test.mjs` | tests 36 / pass 36 / fail 0 / skip 0（exit 0，422ms） | 18+18 全部通过 |
| `node --test tests/runtime-apply.test.mjs tests/interrupt-note.test.mjs tests/say-wiring.test.mjs tests/protocol-held.test.mjs tests/speech-wiring.test.mjs tests/config.test.mjs tests/config-v4.test.mjs tests/voice-client.test.mjs tests/voice-runtime.test.mjs tests/voice-stream.test.mjs tests/voice-split.test.mjs tests/events-sse.test.mjs` | tests 140 / pass 140 / fail 0 / skip 0（exit 0，6.78s） | 既有相关路由/语音/协议/配置回归未误伤 |
| `node --test tests/` | tests 717 / pass 716 / fail 0 / skip 1（exit 0，49.84s） | 唯一 skip 是既有真实会话目录集成：未设置 `LYSMOR_SESSION_DIR`（CI 无真实会话日志） |

## 设计对照

依据：`docs/research/2026-12-17-system-refactor.md` §5.11（行 1040-1056）、§5.12（1058-1074）、§6 F-24/F-25/F-26（1105-1107）、§8 S-36..S-39（1250-1253）与负控（1266）。

| 设计项 | 实现证据 | 独立探针/测试 | 判定 |
|---|---|---|---|
| §5.11-1 `/sys/timings` 归并，保留 `/voice/timings` 别名，只读且不存文本 | `index.js:4226-4246` 同一 `timingsHandler` 注册两个 exact 路由；metrics 沿用 M0-1 | A2：两者 200 且 `deepEqual`；GET/POST 均符合 405 约定；metrics 既有测试通过 | 通过 |
| §5.11-2 四态 `ok / degraded / failed / unknown` + `findings/warnings/skippedChecks/failedFaces/protocolVersion` | `health.js:28-296`；优先级 critical failed > unknown > degraded > ok；超时/refused 分开；缓存与副本隔离 | 纯探针 28/28：全 ok、skipped→degraded、bridge/memory failed、非关键 failed→degraded、抛错/超时→unknown、version→degraded、空探针→unknown、缓存 cached:true、guard incident→finding/warning/failedFaces、held warning 注入 | 通过（默认 memory 探针见 H1） |
| §5.11-3 启动自检四面（桥/语音/记忆/形象）、refused 退避重试、timeout 与 refused 可区分 | `index.js:597-620` 定义四探针；`index.js:513-561` 桥探针分类 timeout/refused；`memoryHealthProbe` 见 H1 | A1/A3：鱼脑离线 bridge/memory failed，`/api/lysmor/health` 200 + legacy `ok:false` + `status:failed`；A8/B3 guard 异常记 health；B2 真实 held 101 条注入 `protocol.held.warn` | 部分通过：探针存在且分类正确，但无启动时调用、无 refused 退避重试，memory 可假绿（H1/M3） |
| §5.11-4 面板健康徽章/held/failedFaces/最近 5 条打点 | `src/client.js` 属 M4-5 并行范围；全量中 m4-frontend 测试 273 通过；本次未改未深入审查 | 不在 M4-4b 审查对象 | 范围外（依赖 M4-5） |
| §5.12-1 所有 `/__lysmor-companion/*` 统一先过守卫；只读 loopback 允许，写要求 token/同源；异常 fail-closed 记 health | `index.js:3205-3227` 包装所有 HTTP 路由；静态计数 39 个 `webServer.register` 全部为 `register(guardRoute(...))`，1 个 upgrade 手工调用 guard；`middleware.js:162-305` | A4/A5/A8/A9：回环读 200；非回环读/写 401；回环写无 Origin 200；跨源 POST 403；same-origin/sec-fetch-site 200；Bearer/x-lysmor-token 有效 200；headers getter 抛错→403 `GUARD_ERROR` + health `guard-error`；非回环 WS 403 | 通过（GET/WS 跨源见 M2，宿主层有兜底） |
| §5.12-2 config 读取脱敏，密码/密钥字段 `***`；POST 回传 `***` 不覆盖真实密钥 | `index.js:3154-3180` 脱敏/还原；`index.js:3380-3418` GET/POST 使用；已知字段 `voice.apiKey`、`bridge.token`、`model.custom.apiKey` 全部遮蔽 | C1/C2/C3：已知密钥在 config 与 meta 均 `***`、响应无明文；POST `***` 保留磁盘真实值且 `model.maxTokens=640` 写入；空串可清除、新值可替换；未知 `secretKey/privateKey` 见 M1 | 部分通过（已知字段通过，未知密钥键漏网） |
| §5.12-3 `/asset` `/data` `/media` 路径穿越/编码/反斜杠/空字节/绝对路径拒绝 | `middleware.js:73-160` 多变体解码 + 路径/查询检查；所有路径先查再判前缀 | 纯探针 44 个恶意样例全部 400/403；A6 真实路由 8 例全部 400 `BAD_PATH`；普通省略号文本 `q=hello...world` 不误伤 | 通过 |
| §5.12-4 LLM 代理保留 Bearer + purpose 门禁，dialogue/chat/reply 403，summary 允许 | `index.js:4743-4880`；`single-brain.js:10-22` 禁 dialogue/chat/reply；非 loopback 仍由 `llmCallerAllowed` 拒绝 | D1：dialogue/chat/reply 403；缺/错 Bearer 403；summary 200 且只此一次进入 `llm.stream`；非回环仅 Bearer 401（守卫）；非回环带守卫 token 仍 403（handler）；跨源 403 | 通过（未知 purpose 落 `other` 见 L4） |
| §5.12-5 `/voice/asr`、`/voice/tts`、`/voice/say` 各自令牌桶；429 不阻塞朗读 | `middleware.js:28-39,220-245,292-295`；`index.js:3214-3220` 输出 `retryAfterMs` + `Retry-After` | 纯探针：asr 第 11 次 429 + retryAfterMs；tts/say 独立容量 30、第 31 次 429；注入 now 前进恢复；queue/played/turn-state/sys-health 不受限；A7 路由级 ASR 前 10 次非 429、第 11 次 429，queue 200、played/tts/say 非 429 | 通过（默认速率口径见 M4） |
| §6 F-24 配置 schema 不匹配迁移 | 属 M4-5 `config.js`/`config-v4.test.mjs`，本次未改；全量测试中 config-v4 用例通过 | 相关回归中 config-v4 通过 | 范围外（M4-5 已覆盖） |
| §6 F-25 鉴权中间件异常 fail-closed 并记 health | `middleware.js:298-301`；`index.js:3210-3213` 双保险；`health.js:284-292` recordIncident | A8 路由级 403 `GUARD_ERROR` + finding/warning；B3 缓存失效、status degraded、failedFaces 含 guard | 通过 |
| §6 F-26 限流 429 且不阻塞朗读/播放 | `middleware.js:292-295`；A7 `/voice/queue` 200，`/voice/played`、`/voice/tts`、`/voice/say` 均非 429 | 通过 | 通过 |
| §8 S-36 断网/端口/慢响应可区分、skippedChecks 可见 | A1/A3 离线 failed/refused；纯探针 timeout→unknown 与 refused 分离；skipped voice disabled/api-key-missing/model not installed | 通过（启动/退避缺口见 M3） |
| §8 S-37 打点 p50/p95 与 timings | metrics 既有 M0-1 测试通过；A2 `/sys/timings` 与 `/voice/timings` 深等 | 本次未重新压测 20 样本 | 既有覆盖，非本卡改动 |
| §8 S-38 非回环无 token 写 401/403；`..` 拒绝；dialogue 403；负控去掉中间件必须红 | A4/A5/A6/D1；现有测试 auth-guard 第 15 例副本恒放行；本次实改源码变异 A 打红 2 例 | 通过 | 通过 |
| §8 S-39 连发 20 次 ASR 触发 429，朗读与播放不受影响 | A7 22 次中第 11 次起 429；queue/played/turn-state/tts/say 非 429；纯探针 refill | 通过 | 通过 |

## 独立探针结果

脚本与原始输出：`.tmp-m44b-review/probe-pure.mjs` / `probe-pure.out.json`（28/28），`.tmp-m44b-review/probe-wiring.mjs` / `probe-wiring.out.json` / `probe-wiring.log`（17/17）。探针均自写，未复用测试文件断言；真实接线探针用自建 ctx 真 `apply(index.js)`，用临时 `LYSMOR_COMPANION_DIR` 与临时配置，未触碰真实用户配置。

### 纯逻辑探针（28/28）

- 健康：全 ok→`ok` 且 schema 完整；voice/presence skipped→`degraded` 且 `skippedChecks=[voice: disabled, presence: model not installed]`、`failedFaces=[]`；bridge refused→`failed`、`failedFaces=[bridge]`、`code=refused`；memory failed→`failed`、`failedFaces` 含 memory；voice failed→`degraded`、`failedFaces=[voice]`。
- 健康未知：探针抛错→`unknown` + `probe-error` + warning；timeout 结果→`unknown/code=timeout` 与 refused→`failed/code=refused` 可区分；4 个挂起探针并行，`timeoutMs=85` 时 `check()` 约 95ms 返回，全部 `unknown/timeout`（不是串行 340ms）；探针自身 `timeoutMs` 覆盖服务默认；迟到 reject 无未处理异常。
- 健康其他：version mismatch→`degraded` 且 `protocolVersion=999`；空/非法探针→`unknown` 不冒充 ok；unknown marker 进 `skippedChecks`；held warn 注入不改变 `ok`；缓存命中 `cached:true` 且修改返回副本不污染缓存，注入时钟前进后重新执行；`recordIncident` 立即失效缓存并产生 guard failed finding/warning、`failedFaces=[guard]`、status degraded；优先级 critical failed > unknown > degraded > ok。
- 守卫：127.0.0.1/127.0.0.2/::1/::ffff:127.0.0.1 的 GET/HEAD 放行；非回环 GET/POST 无 token 401；回环写无 Origin 放行 POST/PUT/PATCH/DELETE；跨源 Origin 在回环/非回环/带有效 token 时均 403，`Origin: null` 403；same-origin Origin 与 `sec-fetch-site: same-origin` 放行，same-site/cross-site 403；Bearer（大小写不敏感）/x-lysmor-token/函数多 token 放行，错误 token 与未配置 token 拒绝。
- 穿越：44 个拒绝样例覆盖 `/asset` `/data` `/media` 的 `../`、`%2e%2e`、双重编码、反斜杠、空字节、双重空字节、绝对路径（含 URL 编码与 Windows 盘符）以及路径本身穿越，全部 400/403；普通文本省略号不误伤。
- 限流：默认 asr 容量 10，第 11 次 429 `RATE_LIMITED` 且 `retryAfterMs≈12000ms`；tts/say 各自容量 30，第 31 次 429；桶互不影响；queue/played/turn-state/sys-health 不受限；注入时钟前进 500ms 仍 429 且 retryAfterMs 收敛，再前进 600ms 恢复 1 个令牌并立刻消费。

### 真实接线探针（17/17）

| 编号 | 探针 | 结果 |
|---|---|---|
| A1 | GET `/sys/health`（鱼脑 fetch refused） | 200；`status=failed`；`failedFaces=[bridge,memory]`；`skippedChecks=[voice: disabled]`；`protocolVersion=4`；紧接第二次 `cached=true` |
| A2 | POST `/sys/health` 405；timings 别名 | POST health 405；`/sys/timings` 与 `/voice/timings` 均 200 且 `deepEqual`；两者 POST 405 |
| A3 | `/api/lysmor/health` 鱼脑离线 | HTTP 200；legacy `ok:false`、`error` 字符串、`status=failed`、`health.status=failed`、`findings` 含 bridge failed、保留 `protocol` 对象 |
| A4 | 守卫基础 | 回环 GET `/config` 200；非回环 GET 401；非回环 POST `/rational` 401；Bearer/x-lysmor-token 有效 200；回环无 Origin POST 200 |
| A5 | 跨源/同源 | 跨源 POST 403（含有效 token）；`sec-fetch-site: same-origin` 200；Host/Origin 同源 200；same-site 403 |
| A6 | 路由级穿越 | `/asset` `/data` `/media` 8 个编码/反斜杠/空字节/绝对路径样例全部 400 `BAD_PATH` |
| A7 | 路由级限流 | 22 次 ASR：前 10 次 400（无 Key/无网络）、第 11 次 429 + `RATE_LIMITED` + `retryAfterMs>0` + `Retry-After` 头；`/voice/queue` 200；`/turn/state` 200；`/voice/played`、`/voice/tts`、`/voice/say` 均非 429 |
| A8 | 守卫异常 fail-closed | 构造 headers getter 抛错请求 `/rational`：403 `GUARD_ERROR`；下一条 `/sys/health` 出现 face=guard/status=failed/code=guard-error/detail=headers boom，warning 含错误，`failedFaces` 含 guard，缓存失效 |
| A9 | WS upgrade 守卫 | 注册到 `/__lysmor-companion/ws/video`；非回环无 token 的 GET Upgrade 被 403；回环带 `Origin: http://evil.example` 的 Upgrade 未被插件守卫拒绝（见 M2；宿主层另有 fence） |
| B1 | 默认 memory 探针假绿 | 临时环境无 `livingmemory.db`，鱼脑 `/api/health` 返回 ok，voice 配置 enabled+apiKey（探针只查配置）：`/sys/health` 整体 `status=ok`，但 memory finding 为 `status=ok` 且 detail 明写“fish health ok; local memory: 未找到 livingmemory.db…”（见 H1） |
| B2 | held 告警 | 预置 101 条 held `turns.jsonl`：warnings 含 `protocol.held.warn: count=101 reasons=count` |
| B3 | guard incident 与健康 | 在线实例先 ok/cached=true；触发 guard 异常后下一次 `/sys/health` 为 degraded、`failedFaces=[guard]`、cached=false |
| C1 | config 脱敏 | 已知 `voice.apiKey`/`bridge.token`/`model.custom.apiKey` 响应与 meta 均为 `***`、无明文；但未知 `customSecrets.secretKey`/`privateKey` 明文出现在响应（见 M1） |
| C2 | config POST `***` | 已知密钥磁盘保留原值，`model.maxTokens=640` 落盘；响应仍脱敏；未知 `secretKey/privateKey` 被写成 `***`（见 M1） |
| C3 | config 清除/替换 | 发送空串清空 `voice.apiKey`；发送新值替换且响应不回显明文；`bridge.token` 未被无关字段改动 |
| D1 | LLM 代理 | dialogue/chat/reply 403；缺 Bearer 403；错 Bearer 403；summary 200 且 `llm.stream` 仅被调用一次（purpose=summary）；非回环仅 Bearer 401（守卫）；非回环带守卫 token 仍 403（handler loopback 门禁）；跨源 403 |
| E1 | 真实 Node HTTP socket | 本机真实 HTTP 请求 `req.socket.remoteAddress=127.0.0.1`、`remoteFamily=IPv4`；缺 socket 兼容分支不会被真实 TCP HTTP 请求命中 |

## 变异负控记录（真改源码、跑测试、逐字节恢复）

备份位于 `.tmp-m44b-review/backup/`；三组均先记录原哈希，恢复后复核哈希与基线一致。

| 组 | 变异（真实源码） | 变异后 SHA-256 | 运行命令 | 结果（必须红） | 恢复后 SHA-256 |
|---|---|---|---|---|---|
| A 鉴权放行 | `middleware.js` 写拒绝分支 `if (!authorized) {` 改为 `if (false && !authorized) {` | `A0B67A53183F7AB7AE98C7A2219B0ED32253C8D35D38E3DB670A66EA7E0DE20E` | `node --test tests/auth-guard.test.mjs tests/sys-health.test.mjs` | exit 1；tests 36 / pass 34 / fail 2 / skip 0；红：第 7 例“guard 非回环写无 token → 401/403…”、第 14 例“路由级：非回环写请求…→401/403；回环同请求 200”（S-38 负控成立） | `5293E36E5A3F763D12D0FB4FC8EC98260060E86ECD25C93D76EA81CD8C5DA992` |
| B 限流禁用 | `middleware.js` 的 `checkRateLimit` 开头插入 `return null` | `BCA6DDE6D8DFB984F04E8B8D5488EA0A62C4C50898A83C0B97120135971CBC44` | `node --test tests/auth-guard.test.mjs` | exit 1；tests 18 / pass 13 / fail 5 / skip 0；红：第 10、11、12、13、18 例（默认 asr 桶、隔离、补桶、limits 覆盖、路由级 S-39） | `5293E36E5A3F763D12D0FB4FC8EC98260060E86ECD25C93D76EA81CD8C5DA992` |
| C unknown 冒充 ok | `health.js` 的 `if (anyUnknown) return 'unknown'` 改为 `return 'ok'` | `ECEF734939401534DAB8C5933C77F24CD3BA162F1FCED995A66D1753875C2B3A` | `node --test tests/sys-health.test.mjs` | exit 1；tests 18 / pass 13 / fail 5 / skip 0；红：第 7、8、9、13、14 例（探针抛错、timeout/refused、挂起超时、非法/空探针、unknown marker） | `2F5B227FB96D50D558ED3C7FA006A2E8004EA568CD3C50F671D90012382503BA` |

变异日志：`.tmp-m44b-review/mut-a.log`、`mut-b.log`、`mut-c.log`。

## 问题清单

### High

**H1（High）默认 memory 探针把本地记忆库不可读判成 ok，四态可整体假绿。**
- 位置：`src/index.js:563-581`（`memoryHealthProbe`），`src/index.js:597-620`（默认探针注入）。
- 现象：`readMemoryContext()` 返回 `ok:false` 时，代码调用 `fetchFishHealthForProbe()`；只要鱼脑 `/api/health` 为 ok，就返回 `{ ok:true, detail:'fish health ok; local memory: ...' }`（行 575-576）。
- 独立证据：B1 临时环境无 `livingmemory.db`，鱼脑 health 正常、voice 配置完整时，`/sys/health` 整体 `status:"ok"`，而 memory finding 的 detail 同时写着本地记忆库未找到。这直接违反“探针本身失败 → unknown（不冒充 ok）”与四面自检中 memory 面的意义。现有 `tests/sys-health.test.mjs:408` 的注释“memory 本地不可读时按 fish health 归 ok”把这一行为固化成了测试口径，需要一并纠正。
- 建议修复：本地 `livingmemory.db` 不可读本身就是 memory 面失败/不可判定，不应归 ok；鱼脑 `/api/health` 正常只能说明桥/进程健康，不能替代本地记忆可读性。可将 memory finding 报 `failed`（关键面→整体 failed）或 `unknown`（带 `skippedChecks`/原因），至少不能为 `ok`；若要区分“鱼脑侧记忆服务正常但本地库不可读”，单独给 degraded/unknown 并保留 detail。同步更新测试。

### Medium

**M1（Medium）config 脱敏键名正则不完整：未知密钥字段明文泄露，POST `***` 还会写坏它们。**
- 位置：`src/index.js:3155-3180`（`SENSITIVE_KEY_RE`、`redactSecrets`、`restoreMaskedSecrets`）。
- 现象：正则仅匹配以 `token|secret|password|passwd|api[_-]?key|credential|authorization` 结尾或恰为 `key` 的键；`secretKey`、`privateKey` 等不匹配。C1 中临时配置的 `customSecrets.secretKey`/`privateKey` 原样出现在 GET `/config` 响应；C2 中客户端回传 `***` 时因 `isSensitiveKey` 为 false，直接把磁盘值覆盖成 `***`。此外，敏感键若值为对象/数组，`typeof val !== 'object'` 使递归进入对象后数组元素/子值不会被遮蔽。
- 当前已知 schema（`src/config.js:29,33,67`）只有 `voice.apiKey`、`bridge.token`、`model.custom.apiKey`，这些均已正确脱敏/保留；问题在于设计口径是“密码/密钥字段一律 ***”，而配置保留未知键（M4-5 迁移语义），未来/自定义密钥键会漏。
- 建议修复：扩大敏感键模式（至少覆盖 `privateKey`、`secretKey`、`accessKey`、`bearer` 等），并让 `redactSecrets` 对敏感键下的对象/数组整体替换为 `***`（或逐元素遮蔽但不可明文）；`restoreMaskedSecrets` 共用同一判定，补 `secretKey`/`privateKey` 回归用例。

**M2（Medium）routeGuard 的跨源校验只作用于写方法，GET/WebSocket Upgrade 的跨源 Origin 在插件层被放行（纵深防御缺口；当前 DSH 宿主有兜底）。**
- 位置：`src/host/middleware.js:265-290`（GET/HEAD 分支在 Origin 检查之前直接 `return allow`），`src/index.js:3793-3808`（WS upgrade 只调用 `routeGuard.guard(req)`）。
- 独立证据：纯探针与 A9 中，回环 `GET /__lysmor-companion/ws/video` 带 `Origin: http://evil.example`、`Upgrade: websocket` 时 `guard()` 返回 `allow:true`，注册的 upgrade handler 没有写 403；非回环无 token 的 Upgrade 则正确被 403。
- 宿主兜底核实：检查本机 DSH `app.asar` 内 `@deepseek-ai/dsh-host-webserver` 的 upgrade 分派（先 `this.authorize(..., route.auth)`，默认 policy=`required`）与 `@deepseek-ai/dsh-client-connection` 的 `isTrustedRequest/isTrustedApiRequest`（校验 Host 为 loopback/bind/trusted，且 `Origin` 必须与 Host 同 authority、`sec-fetch-site` 不可 cross-site）可知：当前真实 DSH 宿主会在进入插件 handler 前拒绝该跨源 Upgrade，因此本次未证明端到端可利用；但插件守卫自身没有这道防线，若路由改 `auth:'anonymous'`、脱离 DSH 复用或宿主策略变化，就会形成 CSWSH/跨源 GET 风险。
- 建议修复：在 `routeGuard.guard` 中对 `Upgrade: websocket`（或所有带 Origin 的请求）执行与写操作相同的同源/跨源判定；WS handler 保留 403 fail-closed；补纯逻辑与 upgrade 路由测试。

**M3（Medium）§5.11-3 的“启动自检”与“connection-refused 退避重试”未真正实现。**
- 位置：`src/index.js:582-621` 只创建 `healthService` 与默认探针；`healthService.check()` 仅出现在 `/api/lysmor/health`（`index.js:3111`）与 `/sys/health`（`index.js:4219`）两个按需请求处理器中；`apply()` 没有启动调用、定时自检或启动日志。`fetchFishHealthForProbe`（`index.js:513-561`）对 refused 只做单次 fetch 分类为 `refused`，没有退避重试。
- 影响：若无人打开设置页或调用健康端点，插件启动后不会主动发现四面故障；鱼脑短暂抖动会立刻显示 failed，没有设计要求的退避重试；与 §5.11-3 原文不符。
- 建议修复：在 `apply()` 内触发一次非阻塞启动自检（或注册宿主启动钩子/定时检查），并让 bridge 探针对 refused 做有界退避重试（如 0.5/1/2/4s，最多窗口内重试，不阻塞主流程）；若产品决定改为纯按需检查，需要修订设计文档并明确验收口径。

**M4（Medium/Low）限流默认值与“asr 10/5min、tts/say 30/15min”的口径不一致，需确认是突发容量+补充速率还是固定时间窗。**
- 位置：`src/host/middleware.js:28-34`。代码实际是：`asr { capacity:10, refillPerMin:5 }`；`tts/say { capacity:30, refillPerMin:15 }`。即突发 10 次后每分钟补 5 个（持续约 25 次/5 分钟）；TTS/say 突发 30 次后每分钟补 15 个（持续约 105 次/15 分钟），并非“每 5 分钟最多 10 次 / 每 15 分钟最多 30 次”。
- 评估：本地单用户场景下，ASR 持续 1 次/12s、TTS 持续 1 次/4s，作为防误触循环基本合理，且不阻塞 queue/played；但若验收按字面固定窗口，默认值过宽。建议统一注释/文档/测试口径；若意图固定窗口，将补充速率改为 asr 2/min、tts/say 2/min（或改用滑动窗口）。

### Low / 风险说明

- **L1 `/sys/health` 顶层 `ok:true` 与业务 `status:'failed'` 并存**（`index.js:4220`）：HTTP 成功与健康状态混用字段名，调用方若只看 `ok` 会误判；建议文档强调用 `status`/`findings`，或考虑顶层 `ok` 与四态对齐（注意兼容现有测试/客户端）。
- **L2 探针超时只停止等待，不取消底层探针**（`health.js:52-69`）：挂起的异步探针仍可能在后台运行；同步阻塞探针会卡住事件循环导致定时器无法抢占。默认 fetch 自带 1200ms AbortController，风险有限；建议向 `probe.run({signal})` 传递 AbortSignal 并在超时 abort。
- **L3 `recordWarning` 实际是 `recordIncident` 别名**（`health.js:296`）：若未来有人用它记普通 warning，会被记成 guard failed 并拉低健康；建议拆分 API。`recordIncident` 历史最多 20 条且直到插件重载才清空，瞬时 guard 异常会使健康持续 degraded（`health.js:284-292`），可考虑 TTL/clear。
- **L4 LLM 未知 purpose 落 `other` 而非严格白名单**（`src/single-brain.js:10-22`）：`dialogue/chat/reply` 已 403、`summary` 允许，符合任务“或按现有门禁”；但设计文字写“用途白名单”，若要求严格白名单需把未知 purpose 也 403。
- **L5 `/api/lysmor/health` 鱼脑离线由 502→200 的兼容风险**（`index.js:3100-3118`）：新契约返回 HTTP 200 + legacy `ok:false` + `error` + 四态 `status:failed`，已保留旧字段语义且仓库内未发现活跃代码消费者（仅 README/旧设计文档提及）；外部调用方若只判断 HTTP 状态码会误以为健康。建议在 README/接口契约注明必须检查 `ok`/`status`；如需兼容旧状态码可加显式开关或单独字段。
- **L6 缺 socket/remoteAddress 视为回环的兼容口径**（`middleware.js:193-199`）：真实 Node HTTP/TCP 请求一定有 `req.socket.remoteAddress`（E1 实测 127.0.0.1），该分支只影响测试替身/非 HTTP 直接调用/本机非 TCP socket，不能被真实非回环网络请求利用；保留兼容时建议注释并确保不会在未知传输上误用。
- **L7 同源判定只比较 Origin.host 与 Host 头**（`middleware.js:201-209,272-279`）：若脱离 DSH 宿主单独使用，DNS rebinding 页面可让 Host=Origin=攻击者域名而通过；当前 DSH 宿主 `isTrustedApiRequest` 会先校验 Host 必须是 loopback/bind/trusted 并校验 Origin，因此当前部署有兜底。建议守卫自身也校验 Host 可信集合，或明确依赖宿主 fence 的部署前提。

## 未覆盖与建议

- 本次未启动真实 DSH 宿主做端到端浏览器/WS 联调；真实接线用 `apply()` + 自建 ctx 验证，宿主 upgrade/Origin 行为通过读取本机 `app.asar` 中 `@deepseek-ai/dsh-host-webserver` 与 `dsh-client-connection` 实现核对。若需要最终安全签字，建议在真实 DSH 进程上补一条跨源 WS/跨源 GET 实测。
- 未改 `lib/`（按任务由 lead 统一重建）；本报告只验证 `src/`。
- 未修改 M4-5 并行文件；全量测试包含其用例并通过（config-v4/m4-frontend 等）。
- 测试缺口建议补齐：① `/sys/health` 离线时明确断言 `status` 为 failed/degraded，及 `/api/lysmor/health` 离线 200 + `ok:false`（现有 sys-health 路由用例只断言 `status` ∈ STATES，未锁离线状态）；② memory 本地库不可读但鱼脑正常的负向用例（修复 H1 后应红/绿相反）；③ 真实 held 告警的路由级用例（目前仅纯逻辑 getWarnings）；④ WS upgrade 的跨源 Origin、非回环无 token、有效 token 用例；⑤ config `secretKey/privateKey` 与敏感值对象/数组脱敏用例；⑥ 启动自检触发与 refused 退避重试用例；⑦ 路由级 tts/say 独立桶与 refill（目前纯逻辑覆盖）。
- 测试运行注意：目标测试与既有测试共用 `tests/index.js` 入口契约；新增用例已登记在 `tests/index.js` 末尾。本次全量唯一 skip 是未设置 `LYSMOR_SESSION_DIR` 的既有真实会话目录测试，与本卡无关。

## 证据附件

- 纯逻辑探针：`.tmp-m44b-review/probe-pure.mjs`、`.tmp-m44b-review/probe-pure.out.json`（28/28，exit 0）。
- 真实接线探针：`.tmp-m44b-review/probe-wiring.mjs`、`.tmp-m44b-review/probe-wiring.log`、`probe-wiring.out.json`（17/17，exit 0）。
- 全量日志：`.tmp-m44b-review/full-test.log`（717 tests / 716 pass / 0 fail / 1 skip）。
- 变异日志：`.tmp-m44b-review/mut-a.log`、`mut-b.log`、`mut-c.log`；备份 `.tmp-m44b-review/backup/{middleware.js,health.js}`。
