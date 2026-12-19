# M1-2 插话 admission 审查（闸门判定 → 宿主动作）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/turn/admission.js`（314 行 / 14,627 B，sha256 `b2ad4df4fed863ee2dd652bc96c0e2f82bd7301d2946d9797724ed44529a9073`）
  - `dsh-plugin/lysmor-companion/tests/admission.test.mjs`（359 行 / 19,545 B，27 用例，sha256 `c0ffa8ec8fe9c6248f77a438fd9a83e1fb3e6ef3e6292353e392fef39d424369`）
  - `dsh-plugin/lysmor-companion/tests/index.js`（65 行，sha256 `5a738e8f8db39c83e088911f9509cd44394e12b4bfe6f2343514b9ea633d8968`，第 62 行 `import './admission.test.mjs'`，无注释）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.4 / §5.3 / §4.7 / §7.1 M1；`docs/research/2026-12-17-interjection.md` §4.3.4 / §4.3.5 / §4.10.1 / §4.10.2
- 宿主真值来源：本机 `D:\DSH\resources\app.asar`（244,547,552 B，DeepSeek Harness 当前安装）内 `Agent` 实现与 inbox schema（§5 逐条给出原文）
- 审查日期：2026-12-17
- 过程约束：只读 `src/`、`tests/`；变异实验临时改 `admission.js`，每组备份 → 跑测 → 恢复并校验 sha256（4 组全部逐字节还原）；未提交 git；未改设计文档

## 结论

**needs_revision**（2 blocker + 2 high；模块内部逻辑质量高，问题全部出在「对宿主的调用契约」上，而现有测试恰好把这套错误契约固化成了绿色）。

一句话：**这个模块的判定层是对的，动作层是错的。** 六路由映射、L2 硬前提、失败回退、去重、expired、afterStop 的语义与设计 §5.3 / §4.7 高度一致（独立探针 37 条断言全过）；但它在真正调用宿主时给出的两个参数形状，与宿主 API 不符：

1. **B-1（blocker）** `cancel` 丢掉 `keepInbox`：宿主签名是 `cancel(cause, options = {})`，`keepInbox` 在**第二个**参数上；模块调的是 `agent.cancel({keepInbox: true})`（单参）→ 宿主读到 `options = {}` → **`this.inbox.clear()`**。后果不是「少保留一点」，而是把 L3 变成「连收件箱一起清掉」：`stop` 之后 `inbox.nextStep/nextTurn` 必然为空，**X2 的补唤醒（afterStop）在真机上永不触发**，且那条已被 steer 进去的指令被物理删除 —— 正好是 R-04 要修的那个缺陷，只是换了个位置复现。
2. **B-2（blocker）** `steer/followup/inject` 传纯字符串：宿主 `send(message, …)` 把 message 原样塞进 inbox，而 inbox 的 zod schema 要求元素是**带字符串 `id` 的对象**（`UserMessage extends MessageBase { role:'user' }`），且同一 id 重复入队会抛 `message "<id>" is already pending`。模块传的是 `'把 A 换成 B'` 这种裸字符串，**既不满足对象形状、也完全没有 id**。

这两条都不是「还没写适配器」能带过的：`admission.js` 自己就是这个适配层（模块头注释第 3 行：「本模块只回答这条路由对宿主做什么」），而且注释与测试把错误形状写成了契约（`tests/admission.test.mjs:129` 断言 `deepEqual(agent.calls[0].arg, { keepInbox: true })`）。**测试越绿越危险** —— 它证明的是「假 agent 接受任何东西」，不是「宿主接受这个」。

修复面很小（`call()` 支持第二参 + 消息形状由调用方注入或构造），但**必须在本轮改**：M1 的接线步骤是 §7.2「引入模块但不接线 → 双跑 → 切 10%」，一旦带着这个契约进入双跑，会得到「stop 之后指令消失、且 afterStop 从不补唤醒」的静默错误，而双跑观测点（`T_eff`、滞留消费）恰好验不出来它。

其余方面：五态之外多了 `failed`/`none` 两个结果（越出 §3.4 类型，需在接线前定映射，H-2）；`expired` 依赖的 `agent.currentTurn()` 在本机宿主上**不存在**（H-1）；`afterStop` 没有 per-stop 幂等闩（M-2）；`admit` 回执丢弃了 `level`/`why`/`downgrade`（M-3）。均为可改的小项，详见 §7。

---

## 1. 测试基线（本轮实跑）

```text
cd dsh-plugin/lysmor-companion && node --test tests/admission.test.mjs
# tests 27 / suites 0 / pass 27 / fail 0 / cancelled 0 / skipped 0 / todo 0 / duration_ms 84.68

cd dsh-plugin/lysmor-companion && node --test tests/
# tests 261 / suites 0 / pass 260 / fail 0 / cancelled 0 / skipped 1 / todo 0 / duration_ms 35,299
# 唯一 skip：集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）

cd dsh-plugin/lysmor-companion && node --test tests/*.test.mjs
# tests 237 / pass 237 / fail 0 / skipped 0 / duration_ms 18,892
```

读法：`tests/`（经 `tests/index.js` 逐文件 import）比 `tests/*.test.mjs`（不递归子目录）多 **24** 例，即 `tests/replay/` 的量，与 `tests/index.js` 注释里的「差 = replay/ 的 24 例」一致。

**基线注释已过期（L-2）**：`tests/index.js:8-10` 写的是「`node --test tests/` = 233 例（232 pass / 1 skip）」「`node --test tests/*.test.mjs` = 209 例」，实测 **261 / 237**，两个数各差 **+28**（不是主控交办时估的 233→234）。差值 24 的部分仍然成立，失效的是两个绝对值。

## 2. 设计对照表

| # | 设计要求 | 出处 | 实现 | 判定 |
|---|---|---|---|---|
| D1 | 六路由 `backchannel/work/stop/note/talk/newtask`，顺序同 §5.3 表 | §3.4、§5.3 | `ROUTES` 冻结数组，顺序一致 | ✅ |
| D2 | backchannel → 不路由、不朗读（不碰宿主） | §5.3 | `action:'none'`、零调用、`result:'none'` | ✅ |
| D3 | stop → `cancel` + L3 + 清播 | §5.3 L3 表 | `action:'cancel'`、强制 `level:'L3'`（不信入参） | ✅（档位）/ **❌ 参数形状，见 B-1** |
| D4 | L3 的 cancel「保留收件箱里排队的用户消息」 | interjection §1 第 89 行、§4.3.5 | 实际会 `inbox.clear()` | **❌ B-1** |
| D5 | work → `steer`(L1)，L2 仅在「无工具在执行且正在流式生成」时 `cancel+followup` | §5.3、interjection §4.3.5 | L2 要求 `toolRunning === false` 硬证据，否则降 L1；未校验 streaming 半边 | ✅（工具半边）/ ⚠️ 见 M-4 |
| D6 | note → `inject`（不唤醒）+ 通话结束写 `call-note` | §5.3 | `action:'inject'`，只调 inject；持久化留给调用方（注释已写明） | ✅（本模块边界内） |
| D7 | talk → 只走 T（W 空闲时直接答） | §5.3、§4.3.6 | `action:'talk'`、零调用，T/仲裁交调用方 | ✅ |
| D8 | newtask → `followup` 排队 | §5.3 | `action:'followup'`、`result:'queued'` | ✅ |
| D9 | 五态 `steered/queued/started/duplicate/expired` | §3.4、§5.3、§4.10.1 | 五态齐备且全部可达 | ✅ |
| D10 | 五态是 `/voice/say` 返回与 SSE 事件的**封闭**取值 | §3.4 类型、§5.3 | 另有 `failed`、`none` 两个结果 | **❌ 越界，H-2** |
| D11 | steer 失败 → followup，UI 标「已改为排队」 | §5.3 失败回退、§4.3.4 | `steer` 抛错 → `followup`，回执 `queued` + `fallback:'steer→followup'` | ✅ |
| D12 | cancel 失败 → 只停播、如实说「没停下来」，不谎称已停 | §5.3、§4.3.4 | cancel 抛错 → `failed`，绝不 `started`/`steered` | ✅ |
| D13 | 去重：`duplicate` 用 ASR `requestId`（utteranceId） | §5.3、§4.10.1 | TTL 内同 id → `duplicate`，零调用 | ✅ |
| D14 | `expired` 插件自算（DSH 无 `expectedTurnId`） | §3.4、§4.10.1 第 79 行 | 比对注入的 `currentTurn`；读不到不判过期（保守投递） | ✅（逻辑）/ **⚠️ 宿主无此方法，H-1** |
| D15 | `expired` 后「自动按 started/queued 重投一次」，用户无感 | §4.10.1 表 | 不消费幂等键以允许重投，但**重投责任外推给调用方**，模块内无重投 | **⚠️ H-3** |
| D16 | `stop` 后 `inbox.nextStep/nextTurn` 非空 → 补**一次** `followup` | §5.3、§4.7 X2、§4.3.4 | `afterStop()` 判定 + 单次 followup + 失败如实 `rewoke:false` | ✅（实现）/ **⚠️ 前提被 B-1 摧毁** |
| D17 | 不自建队列（cancel 清理窗口由宿主 latch） | §5.3 末、§4.10.2 | 无队列、无定时器、无 turnId 缓存 | ✅ |
| D18 | X3/X9 连续两句/连说两次停 → 幂等 | §4.7 X3/X9 | 同一 utteranceId 归一去重 | ✅ |
| D19 | 未知/超时路由 → 默认 `work`（宁可污染上下文，不可漏指令） | §5.3 模型层、§4.3.4 | 未知/缺失路由 → `steer`/L1 | ✅（方向）/ ⚠️ 不可观测，M-3 |
| D20 | `why` ≤12 字、只进日志、不拼用户原文 | §3.4、§5.3 | `WHY` 冻结表，最长「未知路由按work」= 10 字符 | ✅ |
| D21 | 本模块不接线、纯逻辑、依赖注入 | §7.2 第 2 步、任务书 | 零 `import`、无模块级可变状态、`now`/`agent` 全注入 | ✅ |

## 3. 独立场景测试（审查者自写探针，未复用他们的测试文件）

探针：`.out/rev-m1-2/probe.mjs`（临时文件，跑完已删），用自建假 agent（记录 `[方法, 实参]`、可按方法注入抛错、`currentTurn` 仅在显式给出时存在）。**37 条断言全过**。

### 3.1 必做项逐条

| # | 场景 | 断言 | 结果 |
|---|---|---|---|
| A1 | stop | 恰好一次 `cancel`，实参 `{keepInbox:true}`（见 B-1：这恰是错形状）；`result=started`；`level=L3` | ✅ |
| A1b | stop 的档位 | 入参 `level` 给 L1/L2/L3/undefined，一律输出 `L3` + `cancel` | ✅ |
| A2 | note | **只**调 `inject` 一次；绝不 `followup`；结果不冒充 `queued`/`started` | ✅ |
| A3 | talk / backchannel | 零调用；`result=none`；`admitted` 不增 | ✅ |
| A4 | work+L1 / newtask | work→一次 steer（steered）；newtask→一次 followup（queued） | ✅ |
| B1 | work+L2+`toolRunning=true` | 必须 steer（不是 cancelThenFollowup）；`cancel` 从未出现 | ✅ |
| B2 | work+L2+`toolRunning=undefined` | 必须 steer（降 L1） | ✅ |
| B3 | work+L2+`toolRunning=false` | `cancel` + `followup`，`result=started` | ✅ |
| B4 | 脏 `toolRunning`（0 / `'false'` / 1 / `'true'` / null） | 一律不升档 | ✅ |
| C1 | steer 抛错 | `followup` 被调用；`result=queued`（**不是** steered）；`fallbacks=1`、`admitted=1` | ✅ |
| C2 | steer + followup 都抛 | `result=failed`；`admitted` 不增；`error` 与 `steerError` 都在 | ✅ |
| C3 | cancel 抛错（stop 与 L2 两条路） | `result=failed`；绝不为 `started`/`steered`；cancel 失败后**不再** followup；`admitted` 不增 | ✅ |
| C4 | inject 抛错 | `failed`，`admitted` 不增 | ✅ |
| C5 | followup 抛错（newtask） | `failed`，`admitted` 不增 | ✅ |
| D1 | afterStop `{nextStep:1}` | **恰好一次** followup；`{rewoke:true, pending:{1,0}}`；文案 = `REWAKE_MESSAGE`；`rewokes=1` | ✅ |
| D2 | afterStop `{nextStep:0,nextTurn:0}` / `{}` / `undefined` | 零调用；`rewoke:false`；`rewokes` 不增 | ✅ |
| D3 | afterStop + followup 抛错 | `rewoke:false` 且带 `error`；`pending` 仍如实返回；`rewokes` 不增 | ✅ |
| D4 | afterStop `{nextTurn:2}` | 同样只唤醒一次 | ✅ |
| E1 | 同 id 两次 | 第二次 `duplicate`；零调用；`duplicates=1` | ✅ |
| E2 | 第一次 failed 后同 id 重投 | 第二次**能**成功投递（失败不消耗幂等键） | ✅ |
| E3 | TTL（注入 now，ttlMs=30000） | +29,999ms 仍 duplicate；+30,001ms 可重投 | ✅ |
| E4 | `ttlMs:0` | 去重关闭，同 id 每次都投 | ✅ |
| F1 | `expectedTurn=3` / `currentTurn=4` | `expired`；零调用；回执带 `turn=4`、`expectedTurn=3`；`expired=1` | ✅ |
| F2 | expired 后同 id 重投 | **能**成功（expired 不消耗 id，不误判 duplicate） | ✅ |
| F3 | `currentTurn` 不可读 | 不判过期、保守投递（`steered`） | ✅ |
| F4 | 轮号相等 / 未给 expectedTurn | 正常投递 | ✅ |
| G1 | 未知/缺失路由、`decideAction(null)` | 兜底 `steer`/L1；不改入参（冻结对象可深比对） | ✅ |
| G2 | `stats()` | 返回副本；`admitted` 只数成功投递 | ✅ |
| G3 | `utteranceId` 缺失/非字符串 | 抛 `TypeError` | ✅ |
| G4 | 两实例隔离 | 同 id 在两个实例各自投递成功（无模块级状态串扰） | ✅ |

### 3.2 探针额外发现（他们未覆盖的行为）

| # | 场景 | 现状 | 影响 |
|---|---|---|---|
| X1 | `agent.currentTurn()` **抛错** | `admit()` 直接抛出，既不产出五态也不回落保守投递 | M-1 |
| X2 | `agent.currentTurn()` 返回非数字 | 当作读不到 → 保守投递（正确） | 与 X1 对照，说明只缺 try/catch |
| X3 | 同一 stop 上重复调 `afterStop()` | 每次都再发一次 followup（模块无 per-stop 闩） | M-2 |
| X4 | 注入时钟返回 `NaN` | 回落到真实 `Date.now()`（`at≈1.7e12`） | L-4 |
| X5 | `text:''` | 照常投递，`steer('')` | L-5 |
| X6 | 全部可达 `result` 取值 | `[duplicate, expired, failed, none, queued, started, steered]` —— **7 个，超出 §3.4 的 5 个** | H-2 |

## 4. 变异抽查（4 组，真改、真跑、逐组恢复并校验 sha256）

基线 `admission.js` sha256 = `b2ad4df4…a9073`（14,627 B）。每组：备份 → 改 → 记 sha → 跑他们的测试 + 我的探针 → 写回原文 → 校验 sha。

| 组 | 变异 | 变异后 sha256 | 他们的测试 | 我的探针 | 恢复 |
|---|---|---|---|---|---|
| M1 | L2 的 `it.toolRunning === false` → `!it.toolRunning` | `f62b83c5…7020b` | **红 1**：`#2 decideAction：work L2 只在 toolRunning === false 时升档…` | **红 2**：B2、B4 | ✅ `b2ad4df4…` |
| M2a | afterStop 去掉「空 inbox 不调」（`if (nextStep>0 \|\| nextTurn>0)` → `if (true)`） | `21b7ecae…77c` | **红 2**：`#19 绝不调用没声明的 agent 方法…`、`#21 afterStop：收件箱空 → 不调用 followup…` | **红 1**：D2 | ✅ `b2ad4df4…` |
| M2b | afterStop 去掉「只一次」（补唤醒里连发两次 followup） | `32a84260…320` | **红 1**：`#20 afterStop：inbox.nextStep/nextTurn 非空 → 补一次 followup 唤醒…` | **红 3**：D1、D4、D5 | ✅ `b2ad4df4…` |
| M3 | cancel 抛错时谎报 `started` | `7dab16c5…746` | **红 1**：`#17 cancel 抛错 → failed 且没有把结果写成 steered/started…` | **红 2**：C3、G7 | ✅ `b2ad4df4…` |

结论：

1. 三组指定变异（a→M1、b→M2a+M2b、c→M3）**全部真红**，且红在承重用例上（不是断言形状漂移），测试的辨识力成立。
2. 恢复后 4 次 sha256 均回到 `b2ad4df4…`，逐字节一致；审查结束时 `sha256sum` 复核仍为该值。
3. 我的独立探针在 4 组里分别红 2 / 1 / 3 / 2 条 —— 独立性成立（没有从他们的断言反推）。
4. **但**：4 组变异都改不到 B-1/B-2 —— 因为 `cancel` 的参数形状与消息形状被测试**断言出来**了（`admission.test.mjs:129/137` 断言单参 `{keepInbox:true}`）。也就是说这套测试对「内部逻辑」有强辨识力，对「宿主契约」有**反向**辨识力（越错越绿）。

## 5. 宿主契约核对（B-1 / B-2 / H-1 的证据）

证据来自本机 `D:\DSH\resources\app.asar` 内的 `Agent` 实现（asar 为明文拼接包，按字节检索所得）：

```js
// B-1：cancel 是 (cause, options)，keepInbox 在第二个参数
cancel(cause, options = {}) {
  try {
    if (!options.keepInbox) this.inbox.clear();
  } finally {
    if (this.phase.kind !== "idle") {
      if (!options.keepInbox) this.phase.wakeRequested = false;
      this.phase.abort.abort(cause);
    }
  }
}
```

而 `admission.js:232/244` 是 `call('cancel', { keepInbox: true })`，`call()` 只透传**一个**实参（`fn.call(agent, arg)`）→ 宿主拿到 `cause={keepInbox:true}`、`options={}` → `!options.keepInbox` 为真 → **`inbox.clear()`**。

> 注：设计文档把这一步写成 `cancel({keepInbox:true})`（§5.3 表、§4.3.5、interjection §4.3.1/§4.3.5 均如此），所以这是**全仓库一致的口径偏差**，不是实现者臆造；但正因为口径统一，评审与测试都不会自然发现它。同仓已有正确写法可对照：`src/index.js:2419` `await agent.cancel({ kind: 'user' }, { keepInbox: true })`。

```js
// B-2：send 把 message 原样入队，followup/steer/inject 都只是它的糖
send(message, target, wakeup) {
  const wakingAfterAbort = wakeup && this.phase.kind !== "idle" && this.phase.abort.signal.aborted;
  const resolvedTarget = wakingAfterAbort ? "next-turn" : target;
  this.inbox.splice(resolvedTarget, Infinity, 0, [message]);
  if (wakeup) this.wakeDriver(wakingAfterAbort);
}
followup(input) { this.send(input, "next-turn", true); }
steer(input)    { this.send(input, "next-step", true); }
inject(input)   { this.send(input, "next-step", false); }
```

inbox 的元素契约（同一 asar 的 schema 与类型声明）：

```js
const messages = z.array(z.custom((value) =>
  typeof value === "object" && value !== null && typeof Reflect.get(value, "id") === "string"
)).readonly();

// 并且同一 id 不得重复入队：
for (const { id } of pending) {
  if (ids.has(id)) throw new Error(`message "${id}" is already pending`);
  ids.add(id);
}

// 类型：export interface UserMessage extends MessageBase { readonly role: 'user'; }
```

即：入队元素必须是**对象**、`id` 必须是**字符串**、且**全局唯一**。`admission.js` 传的是裸字符串（`'把 A 换成 B'`）且不含 id。同仓正确写法：`src/index.js:2831` 传 `{ id: rid, role:'user', content:[{type:'text',text}], source:{kind:…} }`（`rid` 用 `crypto.randomUUID()`）。

```js
// H-1：宿主 Agent 没有 currentTurn —— 公开面只有这些
get status() { … }
setPhase(next) { … }
send / followup / steer / inject / cancel / runMaintenance / wakeDriver
// currentTurn 在整包中只作为 ConversationLocationIndex 的内部字段出现（由 turn/start、step/start 事件驱动），不是 Agent 方法
```

→ `admission.js:159` 的 `typeof agent.currentTurn === 'function'` 在真宿主上恒为 false，`expired` 的**唯一活路径是调用方显式传 `params.currentTurn`**。这与设计一致（§4.10.1 第 79 行：「`expectedTurnId` 来自插件在 `turn/start` 时记录的活动轮号」），但意味着 H-1 是**接线必答题**，不是可选项。

## 6. 设计对照的四个具体裁决

**(1) 五态封闭性：`failed` / `none` 越界，设计不允许。**
§3.4 的 `AdmissionResult.result` 是五值联合，§5.3 明写「admission 五态……作为 `/voice/say` 返回与 SSE 事件」。模块把 `failed`（动作抛错）与 `none`（talk/backchannel 不产生 W 动作）作为**同级 result** 返回。两者语义都对、都必要，但**不能出现在 `/voice/say` 的 result 字段里**。这是契约缺口不是实现错误（H-2）。

**(2) 未知路由兜底 work/L1：方向安全，但完全静默。**
安全 —— §4.3.4 明写「宁可污染上下文，不可漏指令」，兜底成 `steer` 保证不丢指令，且 L1 不 cancel，最坏只是多一句上下文。
但**静默**：`decideAction` 给的 `why:'未知路由按work'` 与 `downgrade:'L2→L1'` 都没被 `admit()` 带进回执（`meta` 只有 `utterance/route/action/turnBefore/expectedTurn/at`），`stats` 也没有对应计数。实测未知路由的回执是 `{"utterance":"k2","route":"mystery","action":"steer","at":1,"result":"steered"}` —— 与一条正常 work/L1 **完全无法区分**（M-3）。

**(3) 去重只记成功：与 §4.10.1「重投一次」一致，且是必需的。**
`remember()` 只在 5 条成功路径调用；`failed` 与 `expired` 都不记（`expired` 处还有明确注释说明为什么不记）。实测：failed 后同 id 可重投成功、expired 后同 id 可重投成功、TTL 内重投为 duplicate。**判定：一致，且这是让「重投一次」成立的前提**。另 `duplicate` 也计 `stats.duplicates`，可观测。

**(4) afterStop：单次调用只调一次、不自建队列 —— 都成立；但没有 per-stop 幂等。**
单次调用内最多一次 `followup`（M2b 证明：多调一次就红）；失败不谎报 `rewoke:true`；无 pending 队列、无定时器、不缓存 turnId（§4.10.2「不重复实现队列」✅）。
缺口：模块不知道「这是不是同一个 stop」，同一 stop 调两次 `afterStop()` 就唤醒两次（我的 X3、M2b 的 D5）。§5.3 说的是「补**一次**」，M-2。

**(5) 零依赖 / 无全局状态 / 不读真实时钟：前两项成立，第三项有泄漏。**
`admission.js` 零 `import`（已 grep 确认）；模块级只有冻结常量（`ROUTES/ACTIONS/ACTION_RESULT/REWAKE_MESSAGE/DEFAULT_TTL_MS/MAX_SEEN/WHY`），可变状态 `seen`/`st` 都在闭包内；G4 证明两实例不串。
时钟：全部测试路径都注入 `now`，默认则是 `() => Date.now()`，且 `nowAt()` 在注入时钟返回非有限值时**回落 `Date.now()`**（实测 `at≈1.7e12`）。「不读真实时钟」在测试下成立、在生产默认真读（L-4）。

## 7. 问题清单

### B-1（blocker，接线前必修）`cancel` 丢掉 `keepInbox` → 清空收件箱 → X2 补唤醒永不触发
- **位置**：`src/turn/admission.js:232`、`:244`（`call('cancel', { keepInbox: true })`）、`:145-149`（`call()` 只透传一个实参）
- **证据**：宿主 `cancel(cause, options = {})` + `if (!options.keepInbox) this.inbox.clear()`（§5）；同仓正确写法 `src/index.js:2419`。
- **后果链**：`stop` → `cancel({keepInbox:true})` → 宿主持有 `options={}` → `inbox.clear()` + `wakeRequested=false` → ①「先 steer 后 stop」的那条指令被物理删除（R-04 复现）；② `afterStop()` 读到的 `inbox.nextStep/nextTurn` 恒为 0 → 永不补唤醒 → 设计 §5.3 那条硬处理在真机上**是死代码**；③ 与 interjection §1 第 89 行「保留收件箱里排队的用户消息」直接相反。
- **为什么测试没抓到**：`tests/admission.test.mjs:129/137` 把单参形状写成了断言。
- **修法**：`call(name, ...args)` 透传多参，调用改 `call('cancel', { kind: 'user' }, { keepInbox: true })`（cause 用宿主认的 `{kind}`）；同步改测试断言为双参，并加一条「keepInbox 在第二参」的形状用例。

### B-2（blocker，接线前必修）`steer/followup/inject` 传裸字符串，不满足宿主 inbox 的元素契约
- **位置**：`src/turn/admission.js:209/214/249/262/272/296`（一律 `call(method, msg)`，`msg` 为字符串）
- **证据**：`send(message,…)` 原样入队；inbox schema 要求 `typeof value === 'object' && typeof value.id === 'string'`；同 id 重复入队抛 `message "<id>" is already pending`；`UserMessage extends MessageBase { role:'user' }`；同仓正确写法 `src/index.js:2831`。
- **后果**：轻则消息被 schema 拒绝/降级为空内容（用户「说了但没进去」），重则所有投递共用 `id=undefined` 触发 `already pending` 抛错 → 全部走 `failed` 分支。且 `REWAKE_MESSAGE` 的补唤醒同样受影响。
- **修法（需在 H-2 的契约讨论里一并定）**：`admit` 接受由调用方构造好的 `message`（推荐：id 生成/去重键与 `utteranceId` 解耦，交给已持有 `crypto` 与 source 语义的调用方），并保留「只传文本」的便捷入口时用注入的 `makeMessage` 构造，**不要在模块内引入随机源或全局计数**（会破坏纯度与可测性）。

### H-1（high，接线前必须有结论）`expired` 的唯一活路径是 `params.currentTurn`，宿主无 `agent.currentTurn`
- **证据**：§5 末段。公开面没有 `currentTurn`；`currentTurn` 只是 `ConversationLocationIndex` 的内部字段。
- **后果**：`admission.js:159` 那个钩子恒不成立。接线时若只把 `RouteResult` 摊进 `admit()`（`RouteResult` 只有 `route/confidence/source/level/why/latencyMs`，**没有轮号**，见 `gate.js:205-223`），`expired` 永不触发 → X1 从「竞态守卫」退化为「恒保守投递」（不丢指令，但不可观测，且 §4.10.1 的 `expired` 在 SSE 上永不可见）。
- **可选修法**：① 调用方从 `turn/start` 记账并传 `params.currentTurn`（最小改动，与 §4.10.1 一致）；② 删掉 `agent.currentTurn` 这条永假分支，避免误导后来者；（建议同时做 ①+②）。

### H-2（high，接线前必须有结论）`failed` / `none` 越出 §3.4 五态，`/voice/say` 会违约
- **证据**：§6(1)；实测可达 result 集合 7 个（探针 G7）。
- **需要设计给一版口径**（三选一）：① 扩 `AdmissionResult` 为 `result: 五态 | 'failed' | 'none'` 并在 §3.4/§5.3 同步；② 保持五态封闭，`/voice/say` 把 `failed` 映射为「未投递」并在**另一个字段**（如 `delivery`）如实表达，`none` 不产生 admission 记录（talk/backchannel 本就不该有一条「插话」）；③ 引入上层状态（`state: delivered|failed|ignored` + `result?: 五态`）。
- 我的建议：② —— 五态是「用户可感知的投递结果」，`none` 根本不是一次投递，`failed` 是一次失败的投递；混进同一字段会让 UI 必须处理 7 个分支，也让 §4.10.4 的统计口径变得含混。

### H-3（high）`expired` 的「自动重投一次」在模块内没有实现，责任外推且无护栏
- **设计**：§4.10.1「`expired` …… 自动按 `started`/`queued` 重投一次」，用户侧「无感」。
- **实现**：只做到「不消费幂等键」以避免重投被判 duplicate（注释已写明，这点很好）；但重投**没有任何代码**，也没告诉调用方该怎么投。若接线方漏做，用户那句话**静默消失** —— 违反 §5.3「宁可污染上下文，不可漏指令」。
- **修法（小）**：在 `admit` 内对 `expired` 做一次内部重投（用当前轮号重判一次后直接执行），或提供显式的 `admitWithRetry()`；至少要有一条测试断言「expired 之后调用方重投能成功」——已有（F2），但那是「允许」不是「发生」。

### M-1（medium）`agent.currentTurn()` 抛错会让 `admit()` 整体抛出，破坏五态契约
- 证据：探针 X1。`currentTurn()` 里只做了 `Number.isFinite` 判断，没有 try/catch；宿主侧任何异常（会话销毁、句柄失效）都会穿透 `admit()`。
- 后果：`/voice/say` 从「返回五态」变成 500；且此时**指令既没投递也没报告**——比 `failed` 更糟（`failed` 至少有回执）。
- 修法：`currentTurn` 内 try/catch，异常按「读不到」处理（保守投递），与已有注释的意图一致。

### M-2（medium）`afterStop` 没有 per-stop 幂等闩，重复调用会重复唤醒
- 证据：探针 X3 / D5。
- 后果：接线侧若在 `turn/end` 与 `/interrupt` 两处都调一次（很可能，因为 §5.3 的触发点写了两个），会连发两次唤醒 → 用户听到两遍、W 被多唤一次。
- 修法：`afterStop({ turnId })` 记住已补过的 turnId（有界 Map，与 `seen` 同款），或在文档里明确「调用方按 turn 幂等」。

### M-3（medium）`admit` 回执丢弃 `level`/`why`/`downgrade`，降级不可观测
- 证据：§3.2 X6 与 §6(2)。成功路径的 `meta` 不含这三项；`stats` 无降级/兜底计数。
- 后果：`/voice/say` 无法区分「L1 正常插入」「L2 降级为 L1」「未知路由兜底」，§4.10.4 的校准数据里 `route` 之外没有「是否降级」这一维；`why` 只进日志的说法在**最需要日志的成功路径**上无法兑现。
- 修法：`meta` 带上 `level`、`why`、`downgrade`（三者都是纯数据）；`stats` 加 `downgrades`、`routeFallbacks`。

### M-4（medium）L2 的第二个前提（正在流式生成）在动作层没有守卫
- 设计：interjection §4.3.5 判据「当前在流式生成且插话是修正/追问 → L2」。`gate.js:170` 用 `workPhase === 'streaming' && toolRunning === false` 才能产出 `L2`，所以目前是**单一生产者**、实际安全。
- 风险：`decideAction` 只校验了 `toolRunning === false` 这半边；一旦有第二个地方能产出 `level:'L2'`（模型层、别的规则、测试助手），`cancel` 就会在没有流式前提的轮上开火 —— 而 `cancel` 是整轮粒度，代价是丢本轮收尾。
- 修法：`decideAction` 同时要求 `workPhase === 'streaming'`（或要求 `L2` 必须由 `gate` 的信封携带 `workPhase`），把前提收在动作层而不是调用方。

### L-1（low）测试标题与断言不符
`tests/admission.test.mjs:114` 标题「五态·started：note → inject（不唤醒）」，但断言是 `result === 'steered'`（`:120` 还专门写了理由）。标题里的「started」是错的（应为 steered）。`:351` 「ACTION_RESULT：每个动作都有五态映射」同理 —— 该表里 `none/talk` 映射到非五态的 `'none'`，标题夸大。

### L-2（low）`tests/index.js` 基线注释过期
注释 233 / 209，实测 261 / 237（各 +28）。建议改成「以当次实测为准」并把两个数写成日期化的实测值，或直接删掉绝对值只留「差 = replay/」。

### L-3（low）`ACTION_RESULT` 与 `admit()` 的字符串各自硬编码
`ACTION_RESULT` 被导出、被测试遍历（`:351`），但 `admit()` 内部**从未引用**它（已核对），12 处 result 字符串是手写的。改动表不会改变行为，测试却会继续绿 —— 典型的两处真相。建议 `admit` 用 `ACTION_RESULT[action]` 取默认值（`inject`/`none` 等特例再显式覆盖）。

### L-4（low）时钟纯度泄漏
`now` 缺省 `() => Date.now()`；`nowAt()` 对非有限值回落 `Date.now()`。测试全注入所以不受影响，但「不读真实时钟」的表述应加限定（或让非法时钟抛错/返回 NaN 显式失败）。

### L-5（low）空 `text` 照常投递
`messageFor()` 接受 `''`，`steer('')` 在真宿主上还会因 B-2 变成非法元素。建议空文本直接 `failed`（`error: message 为空`），比投一条空消息更诚实。

### L-6（low）`MAX_SEEN` 淘汰按 Map 插入序，重投不刷新位置
`seen.set` 对已存在键不改变插入序；TTL 过期后同一 id 重投会更新 value 但保持老位置，极端情况下先于新键被淘汰（影响面很小，因为第二次到达先被 duplicate 短路）。

### L-7（low）`duplicate` 回执缺 `turnBefore/expectedTurn`
其余四态都带（`expired` 还带 `turn`/`why`），`duplicate` 只有 `utterance/route/result/at`。统一渲染时要多写一个空值分支；`why` 的有无也在五种回执间不一致（只有 `none`/`expired` 有）。

### L-8（low）`tests/index.js:62` 的 import 缺注释
相邻的 `turn-gate.test.mjs`（M1-1）有「2026-12-17：M1-1 …」说明行，admission 这行没有。不影响功能，但与既有风格不一致。

## 8. 接线前必须有结论的 3 个问题

### Q1 `/voice/say` 的 `result` 到底允许几个值？（决定 H-2 怎么改）
§3.4 的类型只给五态，§5.3 说五态就是 `/voice/say` 的返回与 SSE 事件；模块实际会产出 7 种。**必须在接线前定**：扩类型、还是把 `failed`/`none` 移到另一个字段。这决定 `/voice/say` 的 schema、SSE 事件 payload、以及前端分支数。我的建议见 H-2 的方案 ②。**不得以「先上线再补」处理**：一旦 `failed` 进了 `result`，客户端按五态写的 switch 会落进 default，而 default 很可能是「当作成功」。

### Q2 谁负责把文本变成宿主的 `UserMessage`（含唯一 `id`）？（决定 B-2 怎么改）
宿主需要对象 + 字符串 id + 全局唯一 id；`CancellationError` 不谈，但 inbox 会对重复 id 抛错。需要决定：id 由调用方生成（`crypto.randomUUID()`，与 `src/index.js:2831` 一致）还是模块内生（需注入生成器）。同时要定：`REWAKE_MESSAGE` 那条补唤醒用哪个 id、是否与 `utteranceId` 复用（**不能复用**：同 id 二次入队会抛）。

### Q3 `expired` 的轮号从哪来、重投由谁做？（决定 H-1 + H-3）
宿主没有 `agent.currentTurn`（本机证据），`RouteResult` 也不带轮号；所以必须由路由/接线层从 `turn/start` 记账后传 `params.currentTurn`，否则 X1 静默失效。同时要定「自动重投一次」落在模块内还是调用方：落在模块内则 §4.10.1 的「无感」成立；落在调用方则必须在 `/voice/say` 的响应契约里写清「`expired` 需要客户端/服务端重投一次」。

## 9. 过程约束核对

- 未修改 `src/turn/admission.js` 的最终内容：4 组变异全部恢复，审查开始与结束的 sha256 均为 `b2ad4df4fed863ee2dd652bc96c0e2f82bd7301d2946d9797724ed44529a9073`（14,627 B）。
- 未修改 `tests/admission.test.mjs`：sha256 全程 `c0ffa8ec8fe9c6248f77a438fd9a83e1fb3e6ef3e6292353e392fef39d424369`（19,545 B）。
- 未修改 `tests/index.js`：sha256 全程 `5a738e8f8db39c83e088911f9509cd44394e12b4bfe6f2343514b9ea633d8968`。
- 未提交 git（工作区仍是 `?? src/turn/`、`?? tests/admission.test.mjs` 的未跟踪状态）；未改设计文档。
- 临时文件（`.out/rev-m1-2/probe.mjs`、`mutate.mjs`、`keys*.mjs`、`asar*.mjs`、`admission.js.bak`）已删除。
- 只读核对宿主：`app.asar` 仅按字节检索读取，未解包、未执行、未改动。