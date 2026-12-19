# M1-2b 插话 admission 复审（第二轮：返工验收）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象（本轮工作树实测）
  - `dsh-plugin/lysmor-companion/src/turn/admission.js`：513 行 / 24,953 B，sha256 `61df785fd7c6a50efb950b44949fd23b1462e9d24620915fdfd99d10695662f3`（重写）
  - `dsh-plugin/lysmor-companion/tests/admission.test.mjs`：605 行 / 32,423 B，34 用例，sha256 `1cde6af828b27fe19b1d3f19470047c27823aeef03f49ae703894ea07f1c8793`
  - `dsh-plugin/lysmor-companion/tests/index.js`：64 行 / 4,043 B，sha256 `ddbacdc3d106e3188823e28d22f4a9ba843fd597532cf6a7abbc02117d92c57c`（与本轮相关的变化仅在头注释数字 233/209 → 268/244，实测吻合）
- 上轮结论：`docs/review/m1-2-admission.md` = needs_revision（B-1、B-2 blocker；H-1/H-2/H-3 high；M-1–M-4 medium）
- 宿主真值（本机 `/tmp/dshx/agent-loop/src/`）：`agent.ts:168-198`（send/steer/followup/inject/cancel）、`inbox.ts:20/54`（对象 + 字符串 id；重复 id 抛 `message "<id>" is already pending`）、`agent.ts:232-256`（wakeDriver 在 splice 之后同步执行）；另 `dsh-llm/src/message.ts:164-189`（`MessageBase` 必填 `source`）、`agent.ts:447`（无保护读 `message.source.kind`）、`dsh-agent/src/model-selection.ts:167`（`'form' in message.source`）
- 审查日期：2026-12-17
- 过程约束：只读 `src/`、`tests/`、设计文档；变异实验临时改 `admission.js` 后逐组恢复并校验 sha256；未提交 git；未改 `src/`、`tests/`（除新写的本报告）

## 结论

**needs_revision**（1 个新 blocker：B-3）。

一句话：**上轮点名的 B-1、H-1、H-3、M-1、M-2、M-3 全部按要求修好（独立契约探针 22 项里 21 项通过、两组指定变异都真红）；但 B-2 只修到一半 —— 消息对象有了 `id/role/content`，缺了宿主 `MessageBase` 必填的 `source`，宿主在 `step()` 里对每条 `decision.messages` 无条件读 `message.source.kind`，真机上一投递就会 TypeError。** 这个缺陷在现有测试里也测不出来，因为他们的「契约型假 agent」同样没有校验 `source`。

其余：H-3 的「expired 后自动重投一次」已在模块内落地并可复验；`expiredUnavailable`、`expiredRetries` 已暴露在 `stats()`，但模块仍未接线（全仓无人 import），接线层必须消费，见 §7。

---

## 1. 测试基线（本轮实跑）

```text
cd dsh-plugin/lysmor-companion && node --test tests/admission.test.mjs
# tests 34 / pass 34 / fail 0 / skipped 0 / duration_ms 94.45

cd dsh-plugin/lysmor-companion && node --test tests/
# tests 268 / pass 267 / fail 0 / skipped 1 / duration_ms 35,208
# 唯一 skip 仍是「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」

cd dsh-plugin/lysmor-companion && node --test tests/*.test.mjs
# tests 244 / pass 244 / fail 0 / skipped 0 / duration_ms 18,841
```

读法：`tests/` 268 = `tests/*.test.mjs` 244 + `replay/` 24，与 `tests/index.js:8-10` 的注释数字逐项一致（上轮 L-2 的 233/209 已修正为 268/244）。

## 2. 上轮问题关闭表

上轮问题共 B-1、B-2、H-1、H-2、H-3、M-1、M-2、M-3、M-4。主控本轮点名的是「2B + 2H + 3M」（B-1、B-2、H-1、H-3、M-1、M-2、M-3）；H-2 已在设计层收口（`docs/research/2026-12-17-system-refactor.md:530-541` 把 `AdmissionResult.result` 扩为 7 值并加 `delivery` 字段），M-4 不在本轮范围。逐项状态：

| 编号 | 上轮要求 | 本轮实现 / 证据 | 判定 |
|---|---|---|---|
| B-1 | `cancel` 必须两参 `(cause, options)`，`keepInbox:true` 在第二参 | `admission.js:325/337` 改为 `call('cancel', CANCEL_CAUSE, CANCEL_OPTIONS)`；`call()` 透传全部实参（`:230-235`）；`CANCEL_CAUSE={kind:'user'}`、`CANCEL_OPTIONS={keepInbox:true}` 冻结导出（`:85-86`）。探针 R3（L2）与 R4（stop）校验实参个数=2、第二参 `keepInbox===true` 通过；变异 A（改回单参）探针红 | ✅ 关闭 |
| B-2 | `steer/followup/inject` 必须传满足宿主 inbox 契约的对象（字符串 id、不复用 utteranceId、每次投递 id 唯一） | `makeUserMessage` 产出 `{id, role:'user', content:[{type:'text',text}]}`；`nextId()` 每次现生成（`:239-248`），失败/expired 不消费；探针 R2/R5/R7/R8/R9 通过：全为对象、id 非空字符串、绝不等于 utteranceId、跨投递互不相同、宿主无重复入队 | **⚠️ 部分关闭 → B-3**：缺 `source`（见 §5） |
| H-1 | `expired` 不能依赖宿主不存在的 `agent.currentTurn`；轮号由调用方提供、不可判定要可观测 | `resolveTurn` 只认 `params.currentTurn`（数字或函数）与注入的 `readCurrentTurn`（`:260-276`）；`agent.currentTurn` 仅写进回执观测（`:279-287`，抛错捕获）；不可判定不判过期（保守投递）并 `st.expiredUnavailable++`（`:445`）；`stats()` 暴露 `expiredUnavailable` | ✅ 关闭（接线前置：见 §7） |
| H-2 | `failed`/`none` 越出五态需设计裁决 | 设计文档已改 7 值 + `delivery`（§3.4 第 530-541 行），模块 `RESULTS` 7 值、`delivery` 只在 failed/none 出现（`:289-291`、`:438`）；测试 #32/#34 断言 | ✅ 关闭 |
| H-3 | `expired` 的「自动重投一次」要在模块内发生且不无限重试 | `handleExpired` + `retryExpired`（`:378-409`）：按 `retryDelayMs` 排期一次、到点重读当前轮；轮翻了就 `deliver`（`retried:true, retries:1`），没动就再报 expired 且不再排期；`retryExpiredOnce:false` 可关。探针 H3-a…e 全过（见 §4） | ✅ 关闭 |
| M-1 | `currentTurn` 抛错不许穿透 `admit()` | `resolveTurn` 两处 try/catch（`:262-267`、`:269-274`）；探针 M1（params 函数抛错）与 M1b（readCurrentTurn 抛错）都未抛出、保守投递且 `expiredUnavailable=1` | ✅ 关闭 |
| M-2 | `afterStop` 需 per-stop 幂等闩，失败不落闩 | `stopKey` 按 `session / turn`（`:463-468`），`rewoken` 有界 Map（`:470-473`）；`:490` 重复 → `{rewoke:false, skipped:'duplicate-stop', pending}`；`:495-501` followup 抛错不 `markRewoken`；探针 M2/M2b 通过 | ✅ 关闭 |
| M-3 | 回执要带 `level/why/downgrade`，未知路由兜底要可观测 | `base` 带 `level/why/downgrade/routeFallback`（`:429-434`），未知路由在 `admit` 合并成 `fallback:'unknown-route'`（`:456-460`）；`st.unknownRoutes++`（`:426`）；探针 M3/M3b 通过。注：`stats` 有 `unknownRoutes` 但没有独立的 `downgrades` 计数，降级只体现在回执（可接受，见 §7） | ✅ 关闭 |
| M-4 | L2 动作层要同时守「正在流式生成」 | `decideAction` 仍只校验 `toolRunning === false`（`:143-146`），未读 `workPhase`；设计上 L2 目前只有 gate 单一生产者，实际安全 | ⏳ 未修（本轮范围外，记残余） |

其余上轮 low 项：L-3 已修（`admit` 改用 `ACTION_RESULT`）；L-2 已修（实测 268/244 正确）；L-1 标题仍写「五态·started：note…」而断言是 steered（文字瑕疵，不计）；L-4（`nowAt` 仍回落 `Date.now()`）、L-5（空 `text` 仍投递）、L-8（`tests/index.js:62` 的 admission import 仍无说明注释）维持原状，不影响本轮判定。

## 3. 独立契约探针（不复用他们的测试与假 agent）

探针：`.out/rev-m1-2b/probe.mjs`（自写、保留在工作区供复跑，`node .out/rev-m1-2b/probe.mjs`）。严格契约假 agent：

- `cancel(...args)`：实参必须 **2 个**，第一参为 cause 对象，第二参 `keepInbox === true`，否则记录 violation 并抛错；
- `steer/followup/inject(msg)`：必须是对象、`typeof id === 'string'` 非空、`id !== utteranceId`、已投递 id 不得复用（重复抛错）、`role === 'user'`、`content[0]` 为 `{type:'text',text}`；
- 另设观察项：`msg.source?.kind` 缺失时只计数（不混入必需判据），单独在 O1/O2 报告。

### 3.1 六路由逐条结果（22 项检查，21 通过）

| 检查 | 场景 | 断言 | 结果 |
|---|---|---|---|
| R1 | backchannel | 零调用；`result=none`、`delivery=none` | ✅ PASS |
| R2 | work L1 | 只 `steer` 一次；消息是对象、id 合法、文本正确 | ✅ PASS |
| R3 | work L2 + `toolRunning===false` | `cancel`（**两参**，`keepInbox===true`）+ `followup`；`result=started`、`level=L2` | ✅ PASS |
| R4 | stop（入参 `level:'L1'`） | `cancel` 恰一次、**两参**、`keepInbox===true`、cause.kind=`user`；`result=started`、`level=L3` | ✅ PASS |
| R5 | note | **只** `inject`（无 steer/followup）；`result=steered` | ✅ PASS |
| R6 | talk | 零调用；`result=none`、`delivery=none` | ✅ PASS |
| R7 | newtask | 只 `followup`；`result=queued` | ✅ PASS |
| R8 | 同实例多次投递（5 次 admit + 1 次 afterStop） | 所有消息 id 互不相同，且都不等于任何 utteranceId | ✅ PASS |
| R9 | 六路由连跑 | 严格 agent 全程零 violation | ✅ PASS |
| M1 | `params.currentTurn` 是抛错函数 | 不抛出；`result=steered`；`stats.expiredUnavailable=1` | ✅ PASS |
| M1b | 注入的 `readCurrentTurn` 抛错 | 不抛出；保守投递；`expiredUnavailable=1` | ✅ PASS |
| M2 | `afterStop` 同 `session / turn` 第二次 | `rewoke:false`、`skipped:'duplicate-stop'`、`pending` 如实；只 1 次 followup | ✅ PASS |
| M2b | 首次 followup 抛错后再调 | 首次 `rewoke:false` + error；失败不落闩，第二次 `rewoke:true`、`rewokes=1` | ✅ PASS |
| M3 | 未知路由 `mystery` | `result=steered`；回执有 `why`（非空）、`fallback:'unknown-route'`；`stats.unknownRoutes=1`、`admitted=1` | ✅ PASS |
| M3b | 正常 work/L1 vs 未知路由 | 正常回执无 `fallback`，两者 `why` 不同（可区分） | ✅ PASS |
| O1 | `makeUserMessage('你好','fixed-id')` | 要求 `source.kind` 是非空字符串 | ❌ FAIL（实际返回 `{id, role, content}`，无 `source`） |
| O2 | 复刻宿主 `agent.ts:447`：`message.source.kind === 'runtime-context'` | 对 `makeUserMessage` 的产出调用应不抛 | ✅ PASS（即断言「会抛 TypeError」成立：产出对象缺 source） |

探针输出首行示例（节选）：`PASS R4 stop：cancel 恰一次、两参、keepInbox===true、L3、result started`、`FAIL O1 makeUserMessage 产出含 source.kind…`、`checks: 22  fail: 1`。

## 4. H-3 重投时序证据（探针 H3-a…e）

注入假时钟（`now:()=>clock.t`）、假 id、可控 `schedule`。

| 检查 | 场景 | 观测 | 结果 |
|---|---|---|---|
| H3-a | `expectedTurn=3, currentTurn:4` 首次 admit | 回执 `result=expired, turn=4, expectedTurn=3`；宿主零调用；`scheduleCalls.length=1`、`ms=DEFAULT_RETRY_DELAY_MS(200)`；`stats.expired=1, expiredRetries=0` | ✅ |
| H3-b | 同步 scheduler 在回调前把轮改成 5（`currentTurn:()=>turn`） | 首次 admit 直接返回重投后回执：`result=steered, retried=true, retries=1`；宿主仅 1 次 `steer`；`stats.expired=1, expiredRetries=1, admitted=1` | ✅ |
| H3-c | 到点轮号仍 4（先拿 `scheduleCalls[0].fn` 再触发） | `fn()` 后 `stats.expired=2, expiredRetries=1, admitted=0`；`scheduleCalls.length` 仍为 1（第二次 expired 不再排期）；宿主零调用。注：异步 scheduler 下重投回执不回传（模块头注释已声明），二次 expired 只体现在 stats —— 我初版探针误以为 `fn()` 有返回值，已按模块语义修正 | ✅ |
| H3-d | expired→重投仍 expired 后，同 utteranceId 手工 admit（`expectedTurn=4, currentTurn=4`） | `result=steered`，宿主 1 次 `steer` —— **expired 不消耗幂等键** | ✅ |
| H3-e | 重投成功后再来同 id | `result=duplicate`，宿主仍只有 1 次调用（成功后才记入 seen） | ✅ |

## 5. 新 blocker B-3：`makeUserMessage` 缺宿主必填的 `source`（B-2 未闭合）

- **位置**：`src/turn/admission.js:117-125`（`makeUserMessage` 返回 `{id, role:'user', content}`），所有 `steer/followup/inject` 以及 `afterStop` 的补唤醒都经它（`:250-255`、`:494`）。
- **宿主真值**：
  - `dsh-llm/src/message.ts:164-189`：`MessageBase` 的 `id / content / source` 三个字段均非可选，`source: MessageSource` 是必填；`createUserMessage(input)` 的注释明写「complete content and source」。
  - `agent-loop/src/agent.ts:447`（`private async step()` 主路径）：`for (const message of decision.messages) { if (message.source.kind === 'runtime-context') { … } else { this.session.append('user/message', message, …) } }` —— 对**每一条**进入步骤的消息无保护读取 `message.source.kind`。
  - `dsh-agent/src/model-selection.ts:167`：`'form' in message.source` 也是无保护读取（换 provider/model 时遍历全部 `decision.messages`）。
  - 宿主生产代码所有入队消息均由 `createUserMessage({ content, source })` 构造（`api-sess/src/commands.ts:390`、`subagent/src/manager.ts:1382/1532` 等）。
  - 同仓正确写法：`src/index.js:450`、`:2835` 均带 `source: { kind: 'plugin:dsh-lysmor-companion' }`；设计文档 interjection:703 也写明 `source:{kind:'plugin:dsh-lysmor-companion/talk-note'}`。
- **后果**：消息能通过 inbox 的 zod schema（它只校验 `value.id` 是 string）与 session 的 `assertMessageEventShape`（只校验 id/role），所以在**入队阶段全绿**；但下一轮被 `claim` 进 `decision.messages`、`step()` 执行到第 447 行时必然抛 `TypeError: Cannot read properties of undefined (reading 'kind')` → 该轮以错误结束，消息消费失败。这是「测试越绿越危险」的第二处：假 agent 没查 `source`，真实宿主第一个读者就崩。
- **探针证据**：O1（`makeUserMessage` 无 `source`）与 O2（复刻 `message.source.kind` 读取直接 TypeError）。
- **修法（小）**：`makeUserMessage` 产出带 `source: { kind: 'plugin:dsh-lysmor-companion' }`（或允许调用方注入 `source`，默认该值）；`afterStop` 的 `REWAKE_MESSAGE` 同；同步把 `tests/admission.test.mjs:31-55` 的契约假 agent 校验加上 `source.kind` 非空；`docs/research/2026-12-17-system-refactor.md:889` 的入参简写补上 `source`。改完重跑探针 O1/O2 应变绿。
- **严重度**：blocker（接线前必修；按真机行为，每一条经 admission 的消息都会在消费端抛错）。

## 6. 变异抽查（2 组，真改、真跑、逐组恢复并校验 sha256）

基线 `admission.js`：sha256 `61df785fd7c6a50efb950b44949fd23b1462e9d24620915fdfd99d10695662f3`（24,953 B）。

| 组 | 变异 | 变异后 sha256 | 我的探针 | 他们的测试（34 例） | 恢复 |
|---|---|---|---|---|---|
| A | `call('cancel', CANCEL_CAUSE, CANCEL_OPTIONS)` → `call('cancel', CANCEL_CAUSE)`（2 处全改，即改回单参） | `c93291774f82a74e49da6ad1da42d9c8b55b22a85acb14785ae07c33fc77b1fa` | **红**：exit=1，R3、R4 红（+O1 既有红） | **红 5** | ✅ 回到 `61df785f…` |
| B | `const retryExpiredOnce = o.retryExpiredOnce !== false` → `const retryExpiredOnce = false`（硬编码关掉重投） | `3db08285e492645a653d89d3d025d96ba13c5bfeb5686c0a83197c372000c7dc` | **红**：exit=1，H3-a…e 全部红（+O1 既有红） | **红 3** | ✅ 回到 `61df785f…` |

结论：两组指定变异都被独立探针抓住（且红在承重断言上）；恢复后 sha256 逐字节一致，并在结束前复核仍为 `61df785f…`。

## 7. 残余风险与接线前置条件

### R1 「报 failed 但实际已排队」窗口 —— 存在、属于窄边界，需接线层按「未知状态」处理

宿主 `send(message, target, wakeup)` 是**先 splice 入队再 `wakeDriver`**（`agent.ts:168-175`）；`wakeDriver` 在 splice 之后、同一同步栈内执行（`setPhase` 的 `dispatch.emit('agent/status')`、`agents.withInitiator` 都有同步抛错可能）。用复刻宿主语义的假宿主跑（`.out/rev-m1-2b/host_semantics.mjs`）实测：

| 场景 | 宿主调用 | 回执 | 实际已入队 | admitted |
|---|---|---|---|---|
| A 正常 | `steer` | `steered` | 1 | 1 |
| B `wakeDriver` 同步抛错 | `steer→followup` | `failed`（`stage:'followup'`、`fallback:'steer→followup'`、`steerError`=wake 抛错、`error`=`message "…" is already pending`） | **1**（消息已入队） | 0 |
| C `session.append` 抛错（未入队） | `steer→followup` | `failed`（两错同因） | 0 | 0 |

判定：
- **可接受的部分**：回退复用同一个 `msg`（同 id）而不是新造消息，所以不会把同一句话入队两次（第二次撞 `already pending` 被宿主拒绝）；`admitted` 不增如实。
- **不可接受的部分**：场景 B 下 UI 会告诉用户「没送出去」，但消息其实已在 next-step 队列里，下一轮会被消费 —— 要么用户重复说一遍造成双投，要么以为失败而放弃。这是对用户说了假话，虽然窗口很窄。
- **接线建议（按优先级）**：
  1. 接线层把 `result==='failed'` 当作「投递状态未知」而不是「确定未投递」：收到 failed 时先查 `agent.inbox.nextStep/nextTurn` 里是否有该 `msg.id`（或直接用回执里 `stage==='followup' && error.message` 含 `is already pending` 判定），是则按 `queued` 渲染并告知「已改为排队」，不引导用户重说。
  2. 更稳的做法是让模块本身识别：在 `steer` 的 catch 里，如果 `followup` 抛出的错误是 `message "<同一个 msg.id>" is already pending`，就视为这次投递已成功落队 —— `remember + admitted++ + 返回 {result:'queued', fallback:'steer→followup', queued:true}`，而不是 `failed`。这不引入新 id、不重复入队，只是把回执改真。（建议返工时顺手做，附一条用例。）
  3. 用户重说/前端重试必须走同一 `utteranceId` 让 30s TTL 去重（模块已有）；失败重试不要另造 utteranceId。

### R2 `expiredUnavailable` 必须在接线层被消费（否则 H-1 等于没修）

- 模块已暴露：`stats()` 返回 `{admitted, duplicates, expired, fallbacks, rewokes, expiredRetries, expiredUnavailable, unknownRoutes}`（`admission.js:201-210`、`:508-510`），其中 `expiredUnavailable` 在「给了 expectedTurn 但当前轮读不到」时 +1（`:445`），`expiredRetries` 在重投时 +1（`:397`），`expired` 在过期回执时 +1。
- 现状核实：全仓 `grep` 仅 `admission.js` 自身与 `tests/admission.test.mjs` 提到它，**没有任何生产代码 import admission 或读取 stats**（`src/turn/` 只有 `admission.js`、`gate.js`）；与「M1-2 不接线（§7.2 第 2 步）」一致。
- 接线前置条件：
  1. 接线层必须把 `stats().expiredUnavailable`、`expiredRetries`、`expired`、`unknownRoutes`、`fallbacks` 接进观测（§4.10.4 的校准数据 / `T_eff` / 打点），并设告警阈值：`expiredUnavailable > 0` 说明轮号没有喂进来，X1 退化为恒保守投递；
  2. 轮号来源：从 `turn/start` 记账，注入 `readCurrentTurn(session)`（或每次传 `params.currentTurn`）；否则 `expired` 永不触发；
  3. `afterStop` 必须传 `turn`（与 `session`），否则 `stopKey` 退化为 `'singleton'`：进程内所有无 turn 的 stop 共用一把闩，第二次起全部 `skipped:'duplicate-stop'`，X2 补唤醒会静默失效；
  4. `retryDelayMs` 默认 200ms；接线时要保证 scheduler 用 `setTimeout` 且进程活着（模块不重试第二次），并把重投结果（异步时只有 stats 与宿主调用）纳入日志；
  5. `failed` 语义按 R1 处理。

### R3 其他残余（不阻塞）

- **M-4 未修**：`decideAction` 对 L2 只校验 `toolRunning === false`，不校验 `workPhase === 'streaming'`；目前 L2 仅由 gate 产出，实际安全。若后续有第二个 L2 生产者，需把前提收进动作层。
- **`downgrades` 无计数**：降级只体现在回执 `downgrade` 字段，`stats` 没有独立计数；若 §4.10.4 要按「降级率」统计，需要接线层从回执累计或模块加计数。
- **`afterStop` 判定顺序**：先查 `rewoken.has(key)` 再看 inbox 是否为空 —— 同一 stop 第二次即使 inbox 已空也会返回 `skipped:'duplicate-stop'`（而非 `{rewoke:false}`）。无害，记录备查。
- **`nowAt` 时钟回落**（L-4）与**空文本照常投递**（L-5）维持上轮判断，低优。
- **`tests/index.js:62`** 的 admission import 仍缺说明注释（L-8 风格项）。

## 8. 过程约束核对

- `src/turn/admission.js` 最终 sha256 `61df785fd7c6a50efb950b44949fd23b1462e9d24620915fdfd99d10695662f3`（24,953 B / 513 行），与审查开始一致；两次变异均恢复并复核。
- `tests/admission.test.mjs` sha256 `1cde6af828b27fe19b1d3f19470047c27823aeef03f49ae703894ea07f1c8793`（605 行），未改动。
- `tests/index.js` sha256 `ddbacdc3d106e3188823e28d22f4a9ba843fd597532cf6a7abbc02117d92c57c`（64 行），未改动。
- 未提交 git；未改 `src/`、`tests/`、设计文档；唯一新增为报告 `docs/review/m1-2b-admission.md`。
- 临时文件保留在 `.out/rev-m1-2b/`：`probe.mjs`（独立契约探针，可复跑）、`host_semantics.mjs`（宿主 send 语义模拟）、`mutate.mjs`、`mutA.sh`、`mutB.sh`、`probeA.txt`、`probeB.txt`、`admission.bak`。
- 只读核对宿主：`/tmp/dshx/` 下的 `.ts` 仅读取，未改动。

