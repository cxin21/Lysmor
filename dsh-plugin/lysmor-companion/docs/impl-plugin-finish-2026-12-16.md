# 插件侧收口（E-05 / E-12 / E-17 / E-18 / E-13 / E-19）

- 日期：2026-12-16（Asia/Shanghai）
- 对象：`dsh-plugin/lysmor-companion`（ESM，`src/` → `node build.mjs` → `lib/`；测试 `node --test tests/`）
- 约束遵守：**未 kill 8791 / 51049**、**未改 `runtime/fish_runtime/llm_config.json`**、**未执行 git reset/checkout/clean**、未 `git add -A`、未提交 `data/`。所有运行期实验都在临时目录、`LYSMOR_TEST_HOOKS=1`（该开关本身跳过启动自愈，见 `tests/runtime-apply.test.mjs` 事故回归）下完成。

## 0. 结论总表

| 项 | 结论 | 是否有命令证据 |
|---|---|---|
| E-05 | 宿主**确实**提供 `ctx.agents`（以 sessionId 为键、`get()` 返回裸 Agent）；已在投递链路优先 `ctx.get('agents').get(sid)`，失败回落 `liveAgents` | VERIFIED（app.asar 取证 + 回归测试 + 变异负控） |
| E-12 | `/panel` 保留并加注释（运维聚合面 + 测试在用）；`/persona` **删除**（`/studio?view=persona` 的逐字别名，零消费者）；`/chat/history` 保留并加注释（唯一只读全量历史入口） | VERIFIED（client.js 全量 grep + 路由清单 + 测试） |
| E-17 | 顶层 `inject` 补齐 `attachments` / `credentials`；`webServer` **保持** `ctx.inject([...])` 动态注入 | VERIFIED（真 cordis 4.2.0 加载真实 `lib/index.js`：补齐后 apply=1、13 工具注册；缺 credentials 时 `ctx.credentials` 抛错 → 老代码静默回落 env） |
| E-18 | 新增 `/studio` 三个视图的运行时测试（8 条断言）；变异负控证明会红 | VERIFIED（测试红→绿 + 变异负控） |
| E-13 | push `since` 语义 + 轮询首轮「游标只读 last、不回放 items」各 1 条回归（拆成独立文件，原因见 §5） | VERIFIED（2 条测试 + 变异负控） |
| E-19 | 写盘失败 / 轮次写回失败必须留痕各 1 条回归 | VERIFIED（2 条测试） |
| 契约命令 | `node build.mjs && node --test tests/` → **74/74 pass，0 fail**（基线 65/65 未退化，新增 9 条） | VERIFIED（见 §7） |

## 1. E-05 热重载后无会话句柄

### 1.1 改动前问题

`deliverToSessions` 只查进程内 `liveAgents`（由 `agent/created` / `agent/disposed` / pre-step 懒登记填充）。插件热重载后，宿主不会为「已存在但未再说话」的已绑定会话重放 `agent/created` → 这类会话永远 `no_live_agent`，主动消息投不进去。全仓此前没有任何 `ctx.agents` 用法：

```text
$ grep -n 'ctx\.agents' dsh-plugin/lysmor-companion/src/*.js
(无输出)
```

### 1.2 先确认宿主是否真的暴露 `ctx.agents`（不猜）

宿主实现不在磁盘上（`D:/DSH/resources/app.asar` 是 244MB 单文件，无 `.d.ts`），故直接解析 asar 头部并按偏移提取目标包：

```text
$ node list.mjs            # 解析 asar header（uint32@4=headerPickleSize, uint32@12=jsonSize, dataStart=8+headerPickleSize）
files 23174 dts 0 agentish 448
```

提取 `@deepseek-ai/dsh-agent` 后得到的关键证据（`lib/types/index.js` 与 `README.md`）：

```text
extract/lib__index.js:456: * Agent service (`ctx.agents`): tracks live agents and carries the initiating
extract/lib__index.js:479:   super(ctx, "agents");
extract/lib__index.js:777: * All live agents, in registration order.
extract/lib__types__index.js:384: get(id) {
extract/lib__types__index.js:385:   return this.store.get(id)?.agent;
extract/README.md:28: Mount `dsh-agent` with `dsh-session-projection`: it provides `ctx.agents`, the `Agent` handle,
extract/README.md:32: `get(id)` and `list()` find live agents.
extract/README.md:138: `ctx.agents.get(id)` still returns a bare `Agent` — the handle is exposed only to the consumer that created it.
```

`super(ctx, 'agents')` 之前有 `typeCtx.typert.contexts.registerHost('agent', { resolve: sessionId => this.get(sessionId) })`、`installTurnArchiveAdmission(ctx, sessionId => this.get(sessionId))` —— 证明 **`get()` 的键就是 sessionId**（不是另一个 agentId）。

旁证（运行中的 profile 里已有插件在用同一接口）：

```text
$ grep -n "agents.get(\|agents?.get?." ~/.dsh/profiles/desktop/node_modules/dsh-drawai/lib/index.js
4977:      agent = agents.get(sessionId)
  # 取服务的方式：const agents = typeof ctx.get === 'function' ? ctx.get('agents') : undefined
$ sed -n '5039p' .../dsh-drawai/lib/index.js
      if (agent?.followup) { agent.followup({ id: randomUUID(), role: 'user', content, source: { kind: 'plugin:' + name } }); return }
```

### 1.3 改法（src/index.js）

新增 `resolveAgent(sid)`：先查 `liveAgents`（事件注册表），没有再 `ctx.get('agents').get(sid)`，取到就缓存进 `liveAgents`；服务不可用/旧宿主则回落。`deliverToSessions` 的候选过滤与真正 `followup` 都改走它。用 `ctx.get`（不是 `ctx.agents`）是因为 cordis 里 `ctx.get` 不要求 `inject` 声明、也不会抛 `cannot get property ... without inject`。

```diff
+  const resolveAgent = (sid) => {
+    if (!sid) return null
+    const cached = liveAgents.get(sid)
+    if (cached && typeof cached.followup === 'function') return cached
+    try {
+      const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
+      if (svc && typeof svc.get === 'function') {
+        const a = svc.get(sid)
+        if (a && typeof a.followup === 'function') { liveAgents.set(sid, a); return a }
+      }
+    } catch { /* agents 服务不可用 / 旧宿主：回落事件注册表 */ }
+    return null
+  }
     const candidates = targets.filter((sid) => {
-      const a = liveAgents.get(sid)
+      const a = resolveAgent(sid)
       return a && typeof a.followup === 'function'
     })
     ...
-      liveAgents.get(sid).followup({
+      resolveAgent(sid).followup({
```

### 1.4 证据

```text
$ node --test tests/runtime-apply.test.mjs
ok 10 - E-05：热重载后 liveAgents 无句柄时，回落 ctx.get("agents").get(sessionId) 仍能投递
# tests 13 / pass 13 / fail 0
```

变异负控（去掉服务回落、只留 `liveAgents`）：

```text
$ sed -i 's/const svc = typeof ctx.get === .function. ? ctx.get(.agents.) : null/const svc = null \/* M2 *\//' src/index.js && node build.mjs && node --test tests/runtime-apply.test.mjs
not ok 10 - E-05：热重载后 liveAgents 无句柄时，回落 ctx.get("agents").get(sessionId) 仍能投递
# tests 13 / pass 12 / fail 1     (M2_EXIT=1)
$ cp /tmp/index-keep.js src/index.js && node build.mjs   # 还原后 byte-identical，见 §7
```

**状态：VERIFIED**（宿主服务面静态取证 + 真插件回归 + 变异负控）。边界：桌面宿主真实热重载未实测（本轮不许重启 51049），测试用假 `agents` 服务覆盖的是本插件这一侧的回落逻辑。
## 2. E-12 无消费者路由（/panel、/persona、/chat/history）

### 2.1 逐个核实：前端确实不消费，还是用了别的名字

```text
$ grep -n 'companion/panel\|companion/persona\|companion/chat/history\|chatHistory' src/client.js
19:    chatHistory: '/__lysmor-companion/chat/history',      # 只有常量定义，全文件零引用
289/544/605: '?view=persona'                              # /persona 的替代：走 /studio?view=persona
```

- `/panel`：`client.js` 里**没有**该路由常量（唯一的 `panel=1` 是 `wsVideo` 的查询串，语义是「静音观察」，与路由无关）→ 前端确实不消费。
- `/persona`：前端用的是 `/studio?view=persona`（`client.js:544, 605`）；服务端 `/persona` 的处理体只是 `u.searchParams.set('view','persona')` 再调同一个 `studioPayload` → **逐字重复**。
- `/chat/history`：前端「此刻」页的聊天摘要来自 `/studio?view=now` 的 `chat` 字段，`API.chatHistory` 只有定义、零引用 → 前端确实不消费。

仓内其它引用（排除 `tests/evidence/` 历史快照）：

```text
$ grep -rn --exclude-dir=evidence --exclude-dir=lib 'companion/panel\|companion/persona\|companion/chat/history' .
README.md:110                     （把 /panel 记作数据源，已过期：UI 现在走 /studio）
tests/workbench.test.mjs:21,126   （注册断言 + 直接调 /panel）
docs/feature-parity-table.md:183  （历史 PASS 记录里引用了 /persona）
.tmp-verify/audit.js              （一次性手工探针）
```

### 2.2 处置与理由

| 路由 | 处置 | 理由 |
|---|---|---|
| `/panel` | **保留 + 注释 + 新增 `pushCursor` 字段** | 不是遗留桩：一次请求给出运维排障所需的全部聚合状态（健康三态 / 今日摘要 / 推送缓存 / 轮询游标 / 投递与自愈错误），`curl` 一条即可；`tests/workbench.test.mjs` 直接断言它。顺带修掉「`cache.pushCursor` 赋值后零读取」：`/panel` 现在真的返回 `pushCursor`。 |
| `/persona` | **删除** | 与 `/studio?view=persona` 完全重复（同一 `studioPayload`），零页面消费者、零测试；保留只会让两个入口各自漂移。唯一引用是一次性手工探针 `.tmp-verify/audit.js`，不属于「有外部调用方的路由」。 |
| `/chat/history` | **保留 + 注释** | 有真实用途：唯一的只读全量历史入口（`limit` 夹到 ≤500、可按 `session` 过滤），排障/外部只读消费方需要；工作台有意不放第二个对话入口，所以「页面零消费者」是设计结果。写入口是 `/chat/send`（410 墓碑）。 |

改动片段：

```diff
       kind: 'exact', path: '/__lysmor-companion/panel',
+      // E-12：前端 client.js 不 fetch 本路由（界面走 /studio?view=now|system + /rational + /config）。
+      // 保留原因（不是遗留桩）：一次请求返回运维排障需要的全部聚合状态——健康三态、今日摘要、
+      // 推送缓存、轮询游标、投递/自愈错误——curl 一条命令即可看全；tests/workbench.test.mjs 也直接断言它。
               pollOkAt: cache.pollOkAt || null,
+              pushCursor: (typeof cache.pushCursor === 'function' ? cache.pushCursor() : null),
             })
-    webCtx.effect(() => webCtx.webServer.register({
-      kind: 'exact', path: '/__lysmor-companion/persona',  ...（整块删除）
+    // E-12：/__lysmor-companion/persona 已删除（/studio?view=persona 的逐字别名，零消费者）
       kind: 'exact', path: '/__lysmor-companion/chat/history',
+      // E-12：前端不直接 fetch 本路由……唯一只读全量历史入口（limit ≤500 / session 过滤）
```

### 2.3 证据

```text
$ grep -n "path: '/__lysmor-companion/" src/index.js   # 现状：persona 已不在清单中
728 rational / 764 panel / 870 config / 902 config/restore-fish / 1129 workbench / 1419 data /
1437 asset / 1580 studio / 1596 chat/history / 1613 chat/send / 1627 media / 1678 video/json /
1693 video/audio / 1697 video/look / 1701 pet/json / 1737 llm/v1/health / 1748 llm/v1/chat/completions

$ node --test tests/studio-views.test.mjs
ok 2 - E-18：view=node 缺 id 如实报错、未知 view 不静默成功；已删除的 /persona 别名不再注册

$ node --test tests/e13-push.test.mjs
ok 2 - E-13：轮询首轮只读 r.last 落盘游标…（含 /panel 返回 pushCursor=2、push 为空）
```

**状态：VERIFIED**。遗留文档漂移（未修，避免与仓里 100+ 未提交改动相撞，留给文档轮）：`README.md:110` 仍把 `/panel` 记作 UI 数据源；`docs/feature-parity-table.md:183` 仍引用已删除的 `/persona`（该能力仍可经 `/studio?view=persona` 观测）。

## 3. E-17 inject 依赖面不全

### 3.1 改动前问题（先读懂两套机制，才动手）

顶层 `inject` = **apply 之前必须先就绪的静态依赖**；`apply` 内的 `ctx.inject([...], cb)` = 动态/可选注入。二者不能互相替代。

代码实际用了、但顶层没声明的：`attachments`（`attachmentsSvc()` → `ctx.get('attachments')`）、`credentials`（`credentials.js` → `ctx.credentials`）。

读 cordis 4.2.0 源码确认未声明 inject 的后果：

```text
lib/index.js:1114: const error = createAccessError(`cannot get property "${prop}" without inject`);
lib/index.js:1188: * Read a service from the store without the inject requirement.  // 即 ctx.get
```

即：`ctx.credentials` 在未声明时会抛，`credentials.js` 的 `catch {}` 把它吞掉 → 令牌永远静默回落 env，401 看起来像「没配令牌」。

### 3.2 改法

```diff
-export const inject = ['tools', 'connection', 'systemPrompt', 'commands', 'llm']
+// E-17：顶层 inject 是「apply 前必须先就绪的静态依赖」；与 apply 内 ctx.inject([...], cb) 的
+// 动态/可选注入是两套机制，不要互相替代。
+//  - 补上 attachments（多模态入库）与 credentials（鱼脑令牌）……
+//  - webServer 继续走动态注入：浏览器路由是增强面，宿主不提供时仍要能加载工具与注入逻辑。
+export const inject = ['tools', 'connection', 'systemPrompt', 'commands', 'llm', 'attachments', 'credentials']
```

**没有**把 `webServer` 挪进静态 inject（会改变加载语义）；`ctx.inject?.(['webServer'], ...)` 原样保留（测试里锁住它必须还在）。

### 3.3 证据 A：服务确实来自 base 层（不会永远等不到）

```text
$ # app.asar 内 @deepseek-ai/dsh-base/cordis.patch.yml
129:    - id: credentials
130:      name: '@deepseek-ai/dsh-credentials-local'
155:    - id: attachment-local
156:      name: '@deepseek-ai/dsh-attachment-local'

$ # 服务名来自基类：
@deepseek-ai_dsh-credentials_lib_index.js:185:  super(ctx, "credentials");
@deepseek-ai_dsh-attachment_lib_index.js:221:   super(ctx, "attachments");
# 本地适配器是子类，构造器 super(ctx) 会走到同名基类 → 服务名一致
@deepseek-ai_dsh-credentials-local/lib/index.js:406: var LocalCredentialProvider = class extends CredentialProvider {
@deepseek-ai_dsh-attachment-local/lib/index.js:1000: var LocalAttachmentStore = class extends AttachmentStore {
```

### 3.4 证据 B：真 cordis + 真插件加载（不是只跑单测）

把 asar 里的 `@deepseek-ai/cordis@4.2.0`（只依赖 cosmokit）提取到临时目录，然后用它加载**插件真实 `lib/index.js`**：

```text
$ node probe2.mjs
PROBE2 applied= 1 | tools= [lysmor_send, lymor_health, lymor_push, lymor_doodles, lymor_rational_mode, lymor_today, lymor_proactive, lymor_alert, lymor_screen, lymor_draw, lymor_state, lymor_memory, lymor_persona] | sectionRegistered= true
PROBE2 hasWebServerProvided= false (dynamic inject webServer 未提供时仍应 apply)
PROBE2 without-credentials-inject accessError= "cannot get property credentials without inject"
```

旧的 inject 行为对照（同一真 cordis）：

```text
$ node probe.mjs
BEFORE_PROVIDE applied= 0 | noInjectError= "cannot get property credentials without inject"
AFTER_PROVIDE applied= 1 | tokenSeen= "K-FROM-SERVICE"
BAD2_THROW cannot get property credentials without inject
```

即：**声明了 inject 的插件在服务就绪前 apply 根本不会执行**（applied 0→1）；未声明时属性访问必抛。

### 3.5 证据 C：回归测试

```text
$ node --test tests/runtime-apply.test.mjs
ok 11 - E-17：inject 补齐 attachments 与 credentials，webServer 保持动态注入
```

**状态：VERIFIED**。边界：桌面宿主**真实重载**未执行（约束不许重启 51049/8791），加载语义用真 cordis 4.2.0 + 真实构建产物验证；服务是否挂载用 base bundle 配置取证。
## 4. E-18 /studio 其余视图零测试

### 4.1 现状清点

`/studio` 的视图分支（`studioPayload`）：`now / persona / life / memory / home / gallery / companion / node / system`。既有覆盖只有 `view=memory`（`runtime-apply.test.mjs` 第 1 条）。

挑选标准：零覆盖 + 有真实分支逻辑 + 能不靠外部服务确定性复现。**新增 3 个视图测试、共 8 条断言**：

| 视图 | 被测真实逻辑 | 断言 |
|---|---|---|
| `view=persona` | 宿主实际取走的 section（`taken`）与现算文本的 `drift` 判定（E-02 观测面） | taken 非空；未变化时 `taken.hash === hash`、`drift === false`；中途开理智后 `hash !== taken.hash`、`drift === true`；`section.text === taken` |
| `view=node` / 未知 view | 视图路由的错误路径（不静默成功） | 缺 id → `ok:false` + `id required`；未知 view → `ok:false` + `unknown view: …`；`/persona` 别名不再注册 |
| `view=system` | 按 `loadConfig()` 的 `bridge.port` / `panels.hub` 取数、`repoRootOf` 路径语义 | 请求命中 `bridge.port` 的 `/api/health`；命中 `panels.hub` 的 `/api/status`；`fish.health.ok/data.mode`；`paths.repo === resolve(fishRoot,'..','..')`；`paths.fishRoot === cfg.bridge.fishRuntimeDir` |

新文件：`tests/studio-views.test.mjs`（3 条测试）。隔离纪律写在文件头：**不在 import 期改 `process.env` / `globalThis.fetch`**（该文件被 `tests/index.js` 聚合进同一进程，否则会污染整条套件 —— 第一版就是这么把套件跑挂的，见 §5 注）。

### 4.2 证据

```text
$ node --test tests/studio-views.test.mjs
ok 1 - E-18/E-02：view=persona 区分宿主实际取走的 section 与现算文本，开关翻转后 drift=true
ok 2 - E-18：view=node 缺 id 如实报错、未知 view 不静默成功；已删除的 /persona 别名不再注册
ok 3 - E-18：view=system 按配置端口聚合鱼脑/hub 状态并回传自洽的真实路径
# tests 3 / pass 3 / fail 0
```

变异负控（把 `drift` 改成恒 `false`）：

```text
$ sed -i 's/drift: Boolean(taken && taken.hash !== hash)/drift: false \/* M1 *\//' src/index.js && node build.mjs && node --test tests/studio-views.test.mjs
not ok 1 - E-18/E-02：view=persona …（drift=true）
    中途切理智后前缀与现算不一致，drift 必须为 true
  expected: true
  actual: false
$ cp /tmp/index-keep.js src/index.js && node build.mjs && node --test tests/studio-views.test.mjs
# tests 3 / pass 3 / fail 0     (RESTORED_EXIT=0)
```

**状态：VERIFIED**（红→绿完整闭环，变异点明确落在被断言的分支上）。

## 5. E-13 / E-19 缺回归测试

### 5.1 E-13：push `since` 语义 + 轮询「游标只读 last」

先读源码确认「E-13」落在哪：`src/index.js:471-482`（`lysmor_push` 执行体）明确写着 `// E-13：描述里的「0/缺省=从当前最大 seq 初始化（不回放历史）」以前没实现`。

被测行为（两条，`tests/e13-push.test.mjs`）：

1. `since=0` / 缺省 → 只回「已初始化：当前最大 seq=last」，**不得返回历史 items**；`since>0` → 只返回增量；无增量 → `(无新推送)`。
2. 轮询首轮（`cursor === null`）→ 只把 `r.last` 落盘为游标，**不遍历 items**（`cache.push` 仍为空），且 `/panel` 能读到该游标。

```text
$ node --test tests/e13-push.test.mjs
ok 1 - E-13：lysmor_push 的 since 语义（0/缺省只初始化到 last 不回放；since>0 只取增量）
ok 2 - E-13：轮询首轮只读 r.last 落盘游标，不消费历史 items（cache.push 为空）
# tests 2 / pass 2 / fail 0
```

变异负控（把 `since<=0` 分支改成永不进入 → 0 变成增量拉取）：

```text
$ sed -i 's/if (!Number.isFinite(Number(raw)) || since <= 0) {/if (false) { \/* M3 *\//' src/index.js && node build.mjs && node --test tests/e13-push.test.mjs
not ok 1 - E-13：lysmor_push 的 since 语义…
  error: 'since=0 必须只初始化'      (M3_EXIT=1)
```

**为什么单独一个文件**：`config.js` 的 `CONFIG_PATH` 在进程内**首次 import 时固化**；若与其它用例同进程，临时 `config.json` 里的 `proactive.pollMs` / `bridge.port` 不会被读到（第一版就因此红在 `endpoint discovery failed`）。拆文件后每个用例自己 boot 一份实例，用 `FISH_STANDALONE_PORT` 钉发现端口、用 `loadConfig().proactive.pollMs` 派生等待上限。

### 5.2 E-19：静默吞真故障必须留痕

先读注释定位（`src/index.js` 两处 `E-19`）：

```text
$ grep -n 'E-19' src/index.js
125:    // E-19：绑定/理智开关写盘失败以前完全静默（用户以为已切换，重启后全丢）。
332:        // E-19：写回失败不影响对话，但**必须留痕**——否则「DSH 里聊过的轮次没进鱼脑」
```

两条回归（`tests/runtime-apply.test.mjs`）：

1. 状态目录位置放一个同名**文件**（`mkdirSync` 必 `EEXIST`）→ `POST /rational` 仍要 200 且内存态生效，但 `ctx.console.warn` 必须出现「会话状态写盘失败」。
2. `agent/turn-stopping` 正常路径触发 + `fetch` 全拒 → 必须出现「轮次写回鱼脑失败」，且失败原因能从 `/panel` 的 `fishSyncError` 查到（`recordTurn:` 前缀）。

```text
$ node --test tests/runtime-apply.test.mjs
ok 12 - E-19：绑定/理智写盘失败必须留痕（不再静默）
ok 13 - E-19：轮次写回鱼脑失败必须留痕并可经 /panel 的 fishSyncError 查到
# tests 13 / pass 13 / fail 0
```

**状态：VERIFIED**。

## 6. 改动文件清单

| 文件 | 性质 |
|---|---|
| `src/index.js` | E-05 回落 + E-12 三路由处置 + E-17 inject（+42/−13） |
| `lib/index.js` | `node build.mjs` 产物（与 `src/index.js` 逐字节一致，`cmp` SAME） |
| `tests/runtime-apply.test.mjs` | makeCtx 增加日志捕获；新增 E-05 / E-17 / E-19×2 共 4 条 |
| `tests/studio-views.test.mjs` | 新增（E-18，3 条） |
| `tests/e13-push.test.mjs` | 新增（E-13，2 条） |
| `tests/index.js` | 两条 `import` 登记新测试文件（`node --test tests/` 的入口是它，不登记就不会跑） |
| `docs/impl-plugin-finish-2026-12-16.md` | 本文件 |

未触碰：`runtime/fish_runtime/llm_config.json`、8791 / 51049 进程、仓内其它 100+ 未提交改动、`data/`。

## 7. 最终验证（契约命令）

```text
$ cd dsh-plugin/lysmor-companion && node build.mjs && node --test tests/
built lib/
# tests 74
# pass 74
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 26426.5196
```

基线对照（改动前，同一命令）：

```text
# tests 65 / pass 65 / fail 0
```

新增 9 条 = E-05(1) + E-17(1) + E-19(2) + E-18(3) + E-13(2)，无退化。

还原完整性：

```text
$ cmp src/index.js /tmp/index-keep.js && echo SRC_BYTE_IDENTICAL
SRC_BYTE_IDENTICAL
$ for f in index.js config.js bridge.js credentials.js; do cmp -s src/$f lib/$f && echo "$f SAME"; done
index.js SAME / config.js SAME / bridge.js SAME / credentials.js SAME
$ grep -c 'M1 \*/\|M2 \*/\|M3 \*/' src/index.js || echo NO_MUTATION_LEFT
0  →  NO_MUTATION_LEFT
```

## 8. 未验证 / 边界（不装作已覆盖）

1. **桌面宿主真实重载未执行**：约束不允许重启 51049/8791，因此「新 inject 在活宿主里确实等到了 credentials/attachments 并 apply」只在真 cordis 4.2.0 + 真实 `lib/index.js` + 假服务实现里验证，未在活宿主验证。宿主服务面用 `dsh-base/cordis.patch.yml` 静态取证（无条件挂载 credentials-local / attachment-local）。
2. **E-05 的真实热重载场景**：测试用假 `agents` 服务触发回落；未能在活宿主里「重载插件后给沉睡会话推一条」实测（会打扰真实会话且需重启宿主）。
3. **`/panel` 新字段**未在活宿主 curl（handler 已被测试覆盖；`pushCursor` 值在测试里断言为 2）。
4. `agent.followup` 传递对象形态（手传 `id/role` 而非 `createUserMessage`）与宿主 V4 契约的匹配，沿用既有实现，本轮未改、未验证。
5. 文档漂移两项（§2.3）未修，避免与仓内他人未提交改动相撞。