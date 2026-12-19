# M0-2 统一事件信封 + SSE 出口 + 只读投影 审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/shared/events.js`（新增，121 行，`??` 未跟踪）
  - `dsh-plugin/lysmor-companion/src/index.js`：`:28` import、`:42-43` 单例、`:700-727` session/event 只读投影（注入块 `:703-719`）、`:2321-2359` `/voice/events` SSE 路由
  - `dsh-plugin/lysmor-companion/tests/events.test.mjs`（新增，13 条）、`tests/index.js:22` 登记
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.1（LyEvent）、§3.7（SSE 与载荷）、§5.5（投影器只读元数据）、§2.2（`shared/events.js` 职责）、§2.4（只加一条 SSE）、§7.1 M0（行为零变化）
- 审查日期：2026-12-17

> 行号说明：主控给的 `import` 位置为第 27 行，实测为 `src/index.js:28`（:27 是 M0-1 的 metrics import）；其余行号与实测一致。`index.js` 相对 HEAD 有大量既有改动（HEAD 版本连 `session/event` 监听器都没有），因此本报告**只判定 M0-2 自身增量**，不把既有改动算进本次。

## 结论

**pass**（附 3 个 medium、5 个 low，均不阻塞 M0-2 验收；M-1、M-2 建议在 M1 消费事件前完成）。

四条硬要求全部成立：(1) 指定 4 个测试文件 46/46 通过，全量 `tests/` 169/169 通过；(2) 4 组变异负控**全部真红过**并逐字节恢复（sha256 回到原值）；(3) SSE 生命周期 6 项用假宿主直调真 handler + 真 HTTP 语义探针全部验证到（含 405、4 个响应头、首帧、补发、resync、close 清理、心跳内容与清理）；(4) 行为零变化在结构上成立：投影在独立 `try/catch` 内、位于 `assistant/message` 处理之前、不 return/不抛出不改变其控制流，且不调用任何业务函数。

## 审查证据

### 1. 测试基线

```
cd dsh-plugin/lysmor-companion && node --test tests/events.test.mjs tests/metrics.test.mjs tests/single-brain.test.mjs tests/runtime-apply.test.mjs
# tests 46 / pass 46 / fail 0

node --test tests/            # 全量（*.test.mjs）
# tests 169 / pass 169 / fail 0
node --test tests/index.js    # 登记入口（含 import './events.test.mjs'）
# tests 169 / pass 169 / fail 0
```

`tests/events.test.mjs` 13 条，逐条对应：信封字段、跨 lane 全局 seq、环形 50、replayFrom 命中、replayFrom 未命中+resync、payload 键黑名单、payload 超 2KB 整体拒、payload 非对象、encodeSse 线格式、sseComment 压平、subscribe 取消幂等、订阅者抛异常隔离、counts 三段。

### 2. 本次改动范围与「行为零变化」

`src/shared/events.js` 全文件无 `fs` / `fetch` / `http` / `setTimeout` / 配置读取，仅导出纯函数与一个显式构造的总线工厂 —— 与 §2.2「`shared/events.js`（~150）：LyEvent 信封、seq/ts 生成、SSE 编码、版本号；依赖：无」一致（121 行，在预算内）。

投影片段（`src/index.js:703-719`）的完整控制流：

```js
try {
  if (event && typeof event === 'object') {
    const evSid = String(session?.header?.id ?? session?.id ?? '')
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    const turn = Number(data.turn)
    if (evSid && (event.type === 'turn/start' || event.type === 'turn/end' || event.type === 'step/start')) {
      ... eventBus.publish({ session: evSid, lane: 'work', type: 'work/state', payload: {...} })
    }
  }
} catch { /* 只读投影失败不影响 assistant/message 既有处理 */ }
if (!event || event.type !== 'assistant/message') return
```

判定依据（全部为读码 + 静态检索，无推测）：

- 投影在**自己的 `try/catch`** 内，catch 为空且不 rethrow、不 return → 异常不会逃逸到外层 `try { ctx.on?.(...) } catch`，也不会跳过后续代码。
- 投影块**没有 `return`/`break`/`throw`**，其后 `if (!event || ...) return` 与 `rememberMessage(sid, mid, raw)` 的判断条件、顺序、语义一字未改 → 控制流不变。
- 投影只调用 `String` / `Number` / 可选链 / `eventBus.publish`，**没有调用任何业务函数**（不碰 `speakQueue`、`queueSpeak`、`rememberMessage`、bridge、outbox、config）。
- 全仓 `grep`：`eventBus` 只有 4 处消费点（`:710/:712/:715` 发布、`:2336` 补发、`:2342` 订阅），没有第二处 `session/event` 监听器，符合 §2.3「只有投影器读 `session/event`」。
- `eventBus` 单例只在 `apply()` 外的模块顶层构造一次（`:43`，容量 50），无 IO、无定时器、无落盘。

### 3. SSE 生命周期证据（本次独立探针）

方式：**不启真宿主**，沿用 `tests/runtime-apply.test.mjs` 的假宿主模式（假 `ctx` 捕获 `webServer.register` 的 handler），但直接加载被审对象 `src/index.js`，真调 `apply(ctx)`，再**直调真 handler**；`session/event` 通过假 `ctx.on` 捕获的监听器驱动（即真实发布路径）。探针文件为临时文件（`src/`、`tests/` 之外），跑完已删，工作树无残留。

| # | 断言 | 结果 |
|---|---|---|
| ① | `POST` / `PUT` / `DELETE` → `405`，body `{"ok":false,"error":"method not allowed"}`，`content-type: application/json`（非 SSE），且**不创建** 15s 定时器（计数 0） | PASS |
| ② | `content-type: text/event-stream; charset=utf-8`、`cache-control: no-cache`、`connection: keep-alive`、`x-accel-buffering: no`（要求的三个都在，多一个反代理缓冲头，属加分） | PASS |
| ③ | 无 `Last-Event-ID` 首帧 `: connected\n\n`，随后 3 次 `session/event` 实时推送 `id: work:1/2/3`（`work/1` 带 `turn`，`work/2` 带 `step:2`，`work/3` 为 `phase:"idle"`+`reason`）；带 `Last-Event-ID: work:2` 时**只补** `work:3`、`work:4`，不先发 resync | PASS |
| ④ | `Last-Event-ID: nope:999` → 首帧 `: resync\n\n`，随后环形全部 4 条（`work:1..4`），共 5 帧 | PASS |
| ⑤ | `res.emit('close')` 后继续发布**零写入**（帧数不变）；`clearInterval` 已对心跳句柄调用；15s 定时器 `created == cleared`；改走 `req.emit('close')` 路径同样成立（3 条连接关后发布，帧数仍为 1）；最终 15s `created=7 / cleared=7` | PASS |
| ⑥ | 截获 `setInterval` 回调（`ms === 15000`）手动触发一次 → 写入 `: heartbeat\n\n` 且只加一帧；**未真等 15s**（`unref()` 与 15000 周期已断言） | PASS |

补充的真 HTTP 语义探针（Node **v22.23.4**，独立最小 server，非产品代码）：

- 在 GET 的 SSE 请求上，`req` 的 `close` **不会**在请求体收完时提前触发（实测 1028ms 客户端断开才触发 `REQ aborted`/`REQ close`/`RES close`）→ 路由同时绑 `req.on('close')` 与 `res.on('close')` 是安全的，不会一上来就把订阅清掉。
- 向已销毁的 `res` 再写：返回 `false`，不抛、不产生未捕获 `error`（进程存活）→ 订阅循环里的 `try/catch` 是冗余保险，真正的风险是**静默缓冲**（见 M-3），不是崩溃。

> 诚实说明：探针首轮有 2 条断言是**我自己写错**（把 405 的 `content-type` 当成「不存在」、把命中补发条数算成 3 条），修正断言后全部 PASS；上表是修正后的结果。

### 4. 变异负控记录

原始文件 `cp src/shared/events.js /tmp/m02/events.js.orig`，**原始 sha256 = `2f3ef7b0772ba23b02c73ce5e3c56221cdf780c95d197876d1da2db3601e9a9e`**（5188 bytes，备份与源文件一致）。每组：改一处 → `node --test tests/events.test.mjs` → `cp` 回备份 → 逐字节 `cmp` 校验。

| # | 改动（真实改到源码里） | 变异后 sha256 | 变红的测试 | 结果 | 恢复 |
|---|---|---|---|---|---|
| a | `BLOCKED_PAYLOAD_KEYS` 删掉 `'content'` | `df2abd8993d45538c2863237e2480a77f9902eef3fb0727ef2924192a5f70dd4` | `not ok 6 - payload 清洗：正文/工具细节键按名拒绝…` | 12 pass / 1 fail | ✅ `cmp` OK，sha 回 `2f3ef7b0…9a9e` |
| b | 删掉环形裁剪行 `if (ring.length > capacity) ring = ring.slice(...)` | `e9e604a38fb6fd357aa3336ba6f2a1be6b0b3d848eaa2908a63516159ae5a170` | `not ok 3 - 环形 50：写 60 条后只剩最近 50 条…`<br>`not ok 5 - replayFrom 未命中：返回环形全部并带 resync…` | 11 pass / 2 fail | ✅ `cmp` OK，sha 回 `2f3ef7b0…9a9e` |
| c | `replayFrom` 命中分支 `ring.slice(idx + 1)` 改成 `[]` | `0f88788aa0091ef66ef49e2b56d9e7e99bfc293df4c728596f2680d03f47539f` | `not ok 4 - replayFrom 命中：只回 lastId 之后的事件，不带 resync` | 12 pass / 1 fail | ✅ `cmp` OK，sha 回 `2f3ef7b0…9a9e` |
| d | 删掉 `publish` 订阅者循环的 `try/catch`（改成裸 `fn(event)`） | `3a962734396d9e90378bef785b9e8fe1cd91844a951718660b19683af67b6fd9` | `not ok 12 - 订阅者抛异常：不影响发布者与其他订阅者…` | 12 pass / 1 fail | ✅ `cmp` OK，sha 回 `2f3ef7b0…9a9e` |

收尾校验：四组做完后 `sha256sum src/shared/events.js /tmp/m02/events.js.orig` 两值相同（`2f3ef7b0…9a9e`），`git status` 里 `src/shared/` 仍只有新增目录、无残留改动；随后重跑全量 169/169 通过。四条判据都「真的红过」，不是空断言。

## 设计对照表

| 设计要求 | 实现 | 判定 |
|---|---|---|
| §3.1 信封字段 `v/id/ts/session/lane/type/payload` | `publish` 补齐全部（events.js:57-66）；`turn/step` 可选，仅有限数字才挂（:67-68） | 满足 |
| §3.1 `id = <source>:<seq>`，SSE 用它做 Last-Event-ID | `id = lane + ':' + seq`（:60），seq 全局单调（测试 2 跨 lane 验证）；路由 `:2334/:2336` 按该 id 续传 | 满足 |
| §3.1 `v: 1` | 常量 1（:58），不读配置 | 满足 |
| §3.1 `ts` **毫秒单调（`performance.now` 偏移，不依赖墙钟）** | `Date.now()`（:61）；仅 events.js 头注释声明「只做展示」，README/设计文档均无偏离记录 | **偏离 → M-1** |
| §3.1 `lane: 'work' \| 'talk'` | 默认 `'work'`，但接受任意字符串且不校验 | 部分 → L-3 |
| §3.7 不传正文/工具参数/结果/reasoning | 键名黑名单 10 键（大小写不敏感）+ 值白名单（布尔/有限数字/≤64 字符串）+ 序列化 ≤2KB 整体拒（events.js:14-39）；测试 6/7/8 覆盖 | 满足（只命中黑名单键时仍发 `{}`，见 L-3） |
| §3.7 `id` 用于 `Last-Event-ID` 重连 | 命中补其后、未命中先 `: resync` 再环形全部（events.js:92-97 + index.js:2334-2341）；本次探针③④实测 | 满足（resync 用注释，见 L-1） |
| §3.7 事件类型（`work/state`、`work/end` …） | 只产出 `work/state`；turn/end 被投影成 `phase:'idle' + reason`，未用 `work/end` | 部分（M0 范围）→ L-2 |
| §5.5 投影器只读元数据（type/turn/step/reason），不读 arguments/content | 只读 `event.type`、`data.turn`、`data.step`、`data.reason.kind`；不出现 `arguments`/`content` | 满足（模块位置仍在 index.js，M1 再迁 `turn/progress.js`） |
| §2.2 `shared/events.js` 职责：信封/seq/ts/SSE 编码/版本号，**无依赖** | 121 行；无任何 `import`；导出 `createEventBus/sanitizePayload/encodeSse/sseComment` 与常量 | 满足 |
| §2.4 只加一条 SSE `/voice/events` + Last-Event-ID + 400ms 兜底 | `kind:'exact'` 路由就位（:2324-2359）；400ms 兜底属客户端，不在本卡 | 满足（本卡范围） |
| §7.1 M0「行为零变化」 | 独立 try/catch、无 return/throw、无业务调用；测试全绿 | 满足（路由/投影零自动化测试 → M-2） |
| M0 观测口径「环形 50」 | `DEFAULT_CAPACITY = 50`（events.js:10）+ `createEventBus({ capacity: 50 })`（index.js:43）；测试 3 验证 1..10 被淘汰 | 满足 |
| 出口只读、不产生副作用 | 路由只做 `replayFrom`/`subscribe`/`write`/`setInterval`；无 fs、无 fetch、无业务调用、无落盘 | 满足 |

## 问题清单

### blocker

无。

### high

无。

### medium

**M-1 `ts` 用 `Date.now()`，偏离 §3.1「毫秒单调、不依赖墙钟」，且未登记为设计偏差**
- 位置：`src/shared/events.js:61`。设计 §3.1 明确写 `ts: number // 毫秒，单调（用 performance.now 偏移，不依赖墙钟）`，§3.1 开头还声明「字段名一旦落地即为契约」。同仓库 `src/sys/metrics.js:14-17` 已有现成的 `monoMs()`（`process.hrtime.bigint()/1e6`，退化 `performance.now()`），M0-1 就是这么做的 —— 同一个 M0 期次里两套时间口径不一致。
- 影响：当前 `ts` **没有消费方**（`encodeSse` 只编码 `payload`，`ts` 不上线，见 L-4），所以今天零故障；但 §5.5 要求 `work/progress` 做「≥1s 节流」，一旦用它算间隔，墙钟回拨/步进会让节流跳变或漏报。
- 处置：改成与 metrics 同源的 `monoMs()`（三行），或把偏离写进 README「设计偏差记录」并说明「ts 永不参与排序/节流」。建议 M1 消费 `ts` 之前完成，不阻塞 M0-2。

**M-2 `/voice/events` 路由与 `session/event` 投影零自动化覆盖，且新测试文件的头注释声称的兜底并不存在**
- `tests/events.test.mjs:3` 写「路由与投影属运行时接线，由 tests/index.js 的宿主回归兜底」；实测 `tests/index.js` 第 22 行只是 `import './events.test.mjs'`，全仓 `grep -rn 'voice/events' tests/` **零命中**，`runtime-apply.test.mjs` 也不涉及该路径。也就是说：本卡新增的 HTTP 路由与投影**没有任何自动化测试**，唯一证据是本次手写探针。
- 影响：M1/M2 很快要把 SSE 变成主通道（§2.4 用它替代 400ms 轮询），届时 405/首帧/补发/resync/close 清理任何一条退化都无人发现。头注释这句「已被兜底」还会让后来者误判覆盖率。
- 处置：(a) 把本次探针固化为 `tests/events-sse.test.mjs`（假 `webServer` 直调 handler，用 `setInterval` 截获断心跳，40 行左右）；(b) 修正或删掉 `tests/events.test.mjs:3` 的兜底表述。建议 M1 前完成。

**M-3 SSE 无背压处理、无连接上限**
- 位置：`src/index.js:2342-2344`（订阅者）与 `:2345-2347`（心跳）。`res.write(...)` 的返回值被丢弃，全仓无 `writableLength` / `highWaterMark` / `maxClients` / `drain` 任何判断（已 grep 确认）。
- 影响：客户端暂停读取（后台标签页、断网未 FIN）时 Node 会在内存里无限缓冲该连接；且 `publish` 是在 `session/event` 监听器里**同步**遍历订阅者，慢连接会拖慢同一条链路上的 `assistant/message` 缓存与朗读排队。现实速率很低（每轮几个事件，15s 心跳），所以不是当下事故，但一旦客户端数量不受约束就是无上限增长。
- 处置：加订阅者上限（如 8）超限直接 `res.end()`；`write()` 返回 `false` 时记 `writableLength`，超阈值（如 1MB）就主动断开该连接。可留到 M1，但要写进待办。

### low

**L-1 `: resync` 用 SSE 注释表达，浏览器 `EventSource` 会直接丢弃注释行**
- 位置：`index.js:2337` + `events.js:116-119`。标准 `EventSource` 不把 `:` 开头的注释交给 JS，客户端**无法据此得知发生了重同步**，只能继续用旧状态。设计没有规定 resync 载体，所以不算违约；但它按现状达不到「让客户端重同步」的目的。建议补一个真实事件（如 `sys/resync`），注释仅当保活。

**L-2 事件类型未按 §3.7 分流：`turn/end` 被投影为 `work/state{phase:'idle',reason}`，`work/end` 从未发出**
- 位置：`index.js:713-716`。§3.7 定义了独立的 `work/end data:{turn,reason}`。客户端按 `switch(type)` 写会漏掉这一支。M0 只做最小投影可以接受，建议 M1 与 `work/progress` 一起对齐。

**L-3 信封字段不校验 / payload 只命中黑名单键时仍发布 `{}`**
- `lane` 接受任意字符串（未来传 `'foo'` 会生成 `foo:1` 的 id 而不报错）；`session` 允许空串。投影侧靠 `if (evSid ...)` 兜住，模块本身没有约束。
- payload 全部键被黑名单命中时清洗结果是 `{}`，`publish` **仍然发布**（`!payload` 只拦 `null`）；`tests/events.test.mjs:186-188` 已把这一行为固化为预期。判断：**不违背「不传正文」**（一个字节正文都没出去），但会产生空事件占环形位、并可能顶掉真正的事件。建议：清洗后 `Object.keys(out).length === 0` 时按丢弃计数（`dropped`），或保持现状并在注释里写明理由。

**L-4 信封 `v` / `ts` / `session` 没有上线**
- `encodeSse` 只输出 `id` / `event`（=`type`）/ `data`（=`payload`）（`events.js:108-113`），这与 §3.7 的 `event: work/state  data: {…}` 写法一致；但同时意味着**多会话时客户端无法归属事件**——总线是所有 session 共用的一条（投影对任意非空 `evSid` 都发布），SSE 流里没有 `session` 字段也没有 header。M0 还没有消费方，先记录；等 T 线/多会话接进来之前要么把 `session` 放进 `data`，要么按会话分路。

**L-5 测试缝没有暴露 `eventBus`，`counts().subscribers` 无法在宿主回归里断言**
- `index.js:3068-3070` 的 `LYSMOR_TEST_HOOKS` 缝只挂了投递相关闭包。本次只能用「关闭后零写入 + 15s 定时器 created==cleared」等价证明订阅已回收（结论成立），但拿不到 `counts()` 本身。建议顺手把 `eventBus` 加进该缝，成本一行。

## 未覆盖与建议

1. **未覆盖：路由/投影没有自动化测试**（M-2）。本次 6 项生命周期断言全部来自临时探针，跑完已删除；建议固化为 `tests/events-sse.test.mjs` 并在 `tests/index.js` 登记。
2. **未覆盖：15s 心跳没有真等一个周期**。验证到的是「周期常量 = 15000」「回调体写入 `: heartbeat\n\n`」「close 后 `clearInterval` 被调用且 created==cleared」；没有跑真实 15s 墙钟（避免无谓等待）。
3. **未覆盖：插件 reload / dispose 场景**。SSE 的清理只绑了 `req`/`res` 的 `close`；`webCtx.effect` 只负责注销路由，不负责关掉已建立的长连接与心跳。宿主热重载后，旧连接会继续收心跳但再也收不到事件（旧 `eventBus` 已不可达）。影响小，建议在 effect 的 disposer 里对活动连接做一次 `res.end()`。
4. **未覆盖：多会话归属、T 线（`call/state`、`lane/state`）、`work/progress` / `work/tool` 节流**——均不在 M0-2 范围（§7.1 把它们放在 M1/M2）。
5. **建议顺序**：M-1（`monoMs`）→ M-2（补路由测试 + 改掉那句不成立的兜底注释）→ M-3（上限与背压）→ L-1（`sys/resync`）→ L-2（`work/end`）。M-1/M-2 都很小，建议在 M1 动 SSE 消费端之前清掉。
