# M6-1 审查报告：X3 / S-15 连续两句排序与同轮语义去重
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查人：rev-m6-1（只读审查；并行验证者 rev-m6-2）
- 审查时间：2026-12-18
- 仓库：`D:/DSH-PLUGIN/Lysmor`（HEAD `e3fbf8a5cc02c15ab867f9a15f3f6bfe0d2a047e`）
- 审查对象（未提交 diff）：
  - `dsh-plugin/lysmor-companion/src/turn/say.js`（当前 587 行）
  - `dsh-plugin/lysmor-companion/src/index.js`（+10）
  - `dsh-plugin/lysmor-companion/src/client.js`（+22）
  - `dsh-plugin/lysmor-companion/tests/interjection-order.test.mjs`（新，17 例）
  - `dsh-plugin/lysmor-companion/tests/index.js`（+1 import）
  - `dsh-plugin/lysmor-companion/tests/m5-wiring.test.mjs`（适配）
  - `dsh-plugin/lysmor-companion/tests/playback-client.test.mjs`（适配）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §4.7 X3（L794）、§3.4（L509-541）、§8 S-11（L1200）/S-15（L1204）/负控（L1258-1262）；`docs/research/2026-12-17-interjection.md` §4.3.2（L461-476）。
- 硬约束遵守：未改 `src/`、`tests/`、`docs/`（仅新增本报告）；未提交 git。审查开始时 `docs/review/v4-progress.md` 已被修改（进度记录，非本次改动）；审查期间并行出现 `docs/review/m6-2-real-session-replay.md`（rev-m6-2 产物），均未触碰。变异负控在隔离临时副本中完成，仓库内 `src/turn/say.js` sha256 审查前后均为 `7e386dd33e11caae191159b2991b38fc8f889d06e92e23b092f8829e21018022`。

## 1. 结论

**needs_revision**

- 核心实现（按 t0 窗口重排、无 t0 旧路径、同轮语义去重、迟到者守卫、事件/回执结构、定时器 unref/dispose）经独立探针与 3 组变异负控验证成立，无 blocker 级逻辑错误。
- 但存在 **1 个 high**：S-11「≤150ms ack」与本实现的「等 t0+300ms 窗口结束才返回 `say()`/HTTP 回执」直接冲突（快 ASR 尤其明显；实测 HTTP 约 311-312ms 才返回 ack）。
- 另存在 **4 个 medium**：客户端时钟超前/极大 t0 会污染 `lastDeliveredT0` 导致同轮后续正常指令被误判迟到丢弃；轮边界重置后旧轮指令与 X1 自动重投的跨轮问题；`lib/` 发布物未重建（M6-1 改动不在 `package.json` 指向的 `lib/` 中）；迟到守卫对 `stop` 等非重复旧指令也直接丢弃（需按 X3「丢弃后到且完全重复的」口径确认）。
- 另有若干 low：`seq` 透传但未使用、`config.js DEFAULTS` 缺 `gate.reorderWindowMs`、`dispose()` 生产卸载路径未接线、诊断字段 `outOfOrder/semanticDuplicates` 属契约外增量字段、确定性 `u-<requestId>` 在客户端刷新/多标签页命名空间重置下的潜在撞键风险（当前被既有服务端 ASR tracker 的 dropped 逻辑屏蔽）。

## 2. 测试结果

| 命令 | tests | pass | fail | skipped | 退出码 | 耗时 |
|---|---:|---:|---:|---:|---:|---:|
| 指定 9 文件子集（interjection-order / say-wiring / admission / m5-wiring / playback-client / voice-client / barge / runtime-apply / interrupt-note） | 145 | 145 | 0 | 0 | 0 | 1310.6ms |
| 全量 `node --test tests/` | 811 | 810 | 0 | 1 | 0 | 52308.9ms |
| 新文件 `tests/interjection-order.test.mjs` 单跑 | 17 | 17 | 0 | 0 | 0 | — |

- 子集与全量均全绿；1 skip 为既有 bridge 真服务不可达时按环境跳过（`tests/bridge.test.mjs:301/314`），与 M6-1 无关。
- 无失败，无 cancelled。

## 3. 改动范围与 diff 核对

- `git diff --name-only` 的 M6-1 相关改动恰为：`src/client.js`、`src/index.js`、`src/turn/say.js`、`tests/index.js`、`tests/m5-wiring.test.mjs`、`tests/playback-client.test.mjs`（+ 未跟踪新测试 `tests/interjection-order.test.mjs`）；另有进度文档 `docs/review/v4-progress.md`（审查开始前已改，归 lead/进度记录）。
- `admission.js` 未改：`git diff --stat -- src/turn/admission.js` 为空；sha256 `6e4562c22f9c688d8413ff961d83220ed66b11cb2b41bc1c21f6f47ed196df69`，与既有审查记录的基线一致。
- `gate.js`、`classifier.js`、`config.js`、`shared/events.js` 均未改。
- **发布物漂移（medium）**：`package.json` `main: "lib/index.js"`、`exports["."]: "./lib/index.js"`、`exports["./client"]: "./lib/client.js"`；`src/` 与 `lib/` 各 39 文件，当前 3 个文件不一致：`client.js`（src 300924 / lib 299739 bytes）、`index.js`（313860 / 313225）、`turn/say.js`（27886 / 15062，src 587 行 / lib 296 行）。`lib/` 中不存在 `reorderWindowMs`、`outOfOrder`、`semanticDuplicates`、`E_DISPOSED`、`enqueueSay`、`t0: body && typeof body.t0`、`utteranceId: 'u-' + acceptedRid`、`var meta = arguments.length > 2` 等任一 M6-1 标记。测试均 import `src/`，所以全绿不证明打包产物包含 M6-1。交付前须执行 `node build.mjs` 并核对 `src/↔lib/` 39 文件逐字节一致（本审查遵守约束不改 `lib/`）。

## 4. 设计对照表

| 设计/验收条款 | 设计预期 | 实现证据（源码 + 独立探针） | 判定 |
|---|---|---|---|
| X3 排序（§4.7 L794；interjection L473） | 按 utterance.id/t0 排序后再投递 | `say.js`：带有限数字 t0 入每会话 pending，due=`max(arrival, min(t0,arrival)+reorderWindowMs)`（L371）；flush 只在 due<=now 中选 t0 最小，t0 相同按 arrival 再按入队 seq（L333-364）。探针 1/2/3/4d/5/5b 与变异 a/b 证实 | 通过（同 due 多条按 t0→到达→入队序；但 `seq` 字段未参与，见 L-1） |
| X3 同轮语义重复合并（L794；interjection L474） | 同轮同义重复仅 steer 一次 | NFKC→小写→只留 `\p{L}\p{N}`（L86-91）；仅 work 且实际投递才记忆；命中→`result:'duplicate'`、零 agent、ack「这句刚说过了」、routed+admitted 照发；最近 10 条；跨轮重置；按会话隔离（探针 8a-8e；变异 c 红） | 通过（纯标点不参与；不同文本不合并） |
| X3 迟到丢弃（L794；本任务必做项） | B 已投递后 A（更早 t0）到：零 agent、none、delivery none、outOfOrder、ack「这句来晚了，没插进去」、事件照发 | `say.js` L457-470；仅 actionable route（排除 backchannel/talk），仅 `hasT0` 且 `t0 < lastDeliveredT0`；探针 7 全字段吻合、无正文、result 合法；test 7/8c 覆盖 | 通过（但覆盖 stop/note/newtask 的语义范围需确认，见 M-4） |
| Utterance（§3.4 L509-517） | id=`u-<requestId>`；t0=VAD 判停时刻 | `client.js` sendFinal 在 `collector.finish()/reset()` 后、`postAsr` 前记 `t0=Date.now()`（L676-704，探针索引 finish29/reset64/t0 461/postAsr704）；`utteranceId:'u-'+acceptedRid`；MediaRecorder 在 onstop 先记 turnBefore/t0、用 `u-<r.requestId||mrRid>`（L3957-3967，探针索引 t0 1027 < blobToWav 1206 < voiceAsr 1264）；无 meta 旧调用保留随机前景键 | 通过（tAsr 未持久化，服务以 arrival=now() 代替；不影响排序） |
| AdmissionResult / 五态（§3.4 L529-541） | result 仅用合法枚举；failed/none 带 delivery；不新增结果值 | 新路径返回 `result:'duplicate'`（五态之一）与原 `result:'none'`+delivery none；无新 result 字符串；`ackFor` 对 duplicate/late 给固定诚实文案；`outOfOrder` 为增量布尔诊断（见 L-4） | 通过（五态枚举未污染；诊断字段属契约外增量） |
| S-15（§8 L1204） | 「用 A」+「不对，用 B」→ 落序 B 在后、不重复 steer | 探针 8a：先「用 A」steered，再「不对，用 B」steered，steers 顺序正确；同文重复只 steer 一次；test 6 覆盖 | 通过 |
| S-11 ack（§8 L1200） | ≤150ms ack；1s 内 steered；turn 不重启 | 排序/steer 不 cancel、1s 内 steered 成立；但 HTTP `/voice/say` await `sayService.say`（`index.js` L4671）而 `say()` 等窗口结束才 resolve；客户端只收到响应后才 `markMsg(d.ack)`（`client.js` L3930-3934）。探针 9：快 ASR 到 t0+50ms 时听感回执在 t0+300ms（到达后 250ms）；真 HTTP 实测 311-312ms | **不通过（high，H-1）** |
| §3.7 事件/回执无正文、result 合法 | payload 无 text/content；result 枚举合法 | 探针 7/8a：routed+admitted 对均发布，admitted payload 仅 id/result/turnBefore?/route/fallback?/outOfOrder，无正文；test 8c 断言所有 result ∈ RESULTS； `why` 固定串 | 通过（outOfOrder 字段为增量，见 L-4） |
| 负控（§8.3 L1258-1262） | 关键判据删掉必须红 | 本审查自做 3 组变异（§6）均真红并恢复；其中 S-11 steer 生效负控为既有 m1-4 做的 admission 层负控，M6-1 未新增「ack 时限」断言 | 自做 3 组均红；缺 S-11 时限/S-15 专项负控 |

## 5. 独立探针结果（逐条）

临时脚本位于 `%TEMP%/rev-m6-1-probes/`（`probe-say.mjs`、`probe-turn-stop.mjs`、`http-probe.mjs`、`client-probe.mjs`、`probe-seq.mjs`），直调 `createSayService`（注入 now/schedule 假时钟/假 agent/假 gate，必要时注入慢 classifier）及 harness 真 `apply` + 真 HTTP `/voice/say`。

### 5.1 乱序 / 窗内 / 超窗

| 探针 | 输入 | 实测 | 判定 |
|---|---|---|---|
| 乱序 | B(t0=1300，到 1300) 先到；A(t0=1000) 于 1400 到（已晚于 t0+300=1300） | B 入队后 `calls=0`，定时器 at=1600；1400 时 A due=1400 立即发出 steered；1599 仍只有 A；1600 B 发出 steered；steers=`['用 A','用 B']` | 通过 |
| 窗内顺序 | A(t0=1000，到 1050)；B(t0=1300，到 1350) | A 定时器 at=1300（等 250ms），1299 未 settle/零调用，1300 settle 为 steered；B 定时器 at=1600（等 250ms），1599 未 settle，1600 steered；顺序 A、B。注：任务描述中「A 1050 发」与 300ms 窗口算术不符；实现按 t0+300=1300 发出，符合设计 due 公式与新增 test 2 | 通过（按设计公式） |
| 超窗零等待 | A(t0=1000，到 1800)；B(t0=1300，到 2100) | A due=max(1800,1300)=1800 立即 steered，timers 0；B due=max(2100,1600)=2100 立即 steered，timers 0；steers A,B | 通过 |

### 5.2 t0 边界与客户端时钟偏移

| 探针 | 输入 | 实测 | 判定 |
|---|---|---|---|
| 无 t0 / 非法 t0 | 无 t0；`'1000'`；NaN；+Infinity；-Infinity；null | 全部走同步旧路径：每条 newCalls=1、newTimers=0，顺序按调用顺序；steers 7 条全部发出 | 通过（旧行为不变） |
| t0 为负 | t0=-500，arrival=1000 | 进入 pending 路径（typeof number 且 finite），due=max(1000, min(-500,1000)+300=-200)=1000 → 立即 steered，无定时器 | 通过（零等待，排序键仍为原始负值） |
| 未来/极大 t0 的等待上限 | t0=6000（arrival=1000）、t0=1e15（arrival=1000） | 两者定时器都 at=1300，即等待被限制为 window=300ms：due=max(arrival, min(t0,arrival)+300) | 等待有界，通过 |
| 未来/极大 t0 的排序键与污染 | (a) 同时 pending：normal(t0=1000) 与 huge(t0=1e15) 同 due=1300；(b) huge 于 1300 已投递后，normal A(t0=1100) 于 1350 到 due1400 | (a) steers `['normal','huge']`，原始 t0 单调；(b) huge steered 后 `lastDeliveredT0=1e15`，随后 t0=1100 的 A 被判 `t0 < lastDeliveredT0` → `result:'none'`、`outOfOrder:true`、delivery none、ack「这句来晚了，没插进去」，agent 只调用过 B（零调用给 A） | **风险 confirmed（M-1）**：等待封顶但排序/迟到键未封顶，客户端时钟超前会让同轮后续正常指令被静默丢弃 |
| t0 相同 | 同 t0=1000：同刻到达 B 后 A；B 先到(1000)、A 后到(1200) | 同刻到达按入队 seq：B、A；后到者仍 B、A（按到达序）；两者 due 都=1300 | 通过 |

### 5.3 并发 / 异步 classifier 与同 due 多条

- **慢分类（A 分类 50ms、B 到期在后）**：A(t0=1000，到 1300) 开始分类后（events `start:slow-A`），1350 入队 B(t0=1300，due=1600)。实测事件序列 `start:slow-A → end:slow-A → start:B → end:B`，`maxConc=1`；B 入队时 zero calls，A 完成后仍未开始 B，直到 1600 推进才分类并发出；steers=`['slow-A','B']`，两者均 steered。**flush 串行保序通过**。
- **同 due 多条在途排队**：先启动慢分类 X(t0=500，due=2000)，在其 50ms 分类期间依次入队 B(t0=1300)、A1(t0=1000)、A2(t0=1000)（均 due=2000）；X 完成后 flush 选出顺序 `['X','A1','A2','B']`（先 t0 升序，同 t0 按入队 seq），全部 steered。**通过**。
- 残余边界（观察，不计独立缺陷）：若较晚 t0 的条目已经在处理中（已从 pending 取出），随后较早 t0 且更晚到达的条目无法抢占；后者可能在前者投递后按迟到守卫被丢弃。该情形本质上是「A 到达时 B 已开始投递」，与「A 在 B 到期前已在 pending」的验收场景不同，记录备查。

### 5.4 轮边界（结论）

| 场景 | 实测 | 结论 |
|---|---|---|
| B(turn1, t0=1300) 已于 1600 投递；`turnStarted(2)`；1700 时旧 A(t0=1000, turnBefore=1, t0 更早) 到 | A `result:'expired'`（expectedTurn=1，retries=0），agent 仍只调用过 B；推进到 1900 的 200ms 重投仍 expired，A 未被 steer | 带 `turnBefore`（真实客户端 sendFinal 总会带）时，旧轮 A 不会 steer 进 turn2；`lastDeliveredT0` 已随换轮重置，不再按迟到丢弃，由 X1 过期逻辑拦住 |
| 同场景但 A 不带 `turnBefore` | A 立即 `steered`，ack「好，记下了」，calls=`['steer:用 B','steer:用 A']` | `lastDeliveredT0` 换轮重置后，无 `turnBefore` 的旧/直调请求会按「旧行为」以当前轮（turn2）为 expectedTurn 并 steer 进新轮 |
| B(turn2, t0=2000) 已投递后，旧 A(t0=1000, turnBefore=1) 才到（t=turn2 内） | A `result:'none'`、delivery none、outOfOrder true、ack 迟到文案；agent 仅 B | 新一轮已有更晚 t0 实际投递时，旧 A 仍被迟到守卫丢弃（不 steer） |
| turn1 入队的 pending A(t0=1000, turnBefore=1)，due=1300；1100 时 `turnStarted(2)` | 1300 到期处理：A `result:'expired'`（agent 零新调用）；1500 重投仍无新调用 | 旧轮 pending 到期时按当前轮 2 与 turnBefore1 判定 expired，不会 steer 进 turn2（带 turnBefore 时） |
| 6a 变体：turn2 中 A expired（重投排到 1900）；1800 时又 `turnStarted(3)` | 1900 重投执行：`retryExpired` 读活轮 3 ≠ 首次 turn 2 → 实际投递，calls=`['steer:用 B','steer:用 A']`，stats `expired:1, expiredRetries:1, admitted:2` | **风险 confirmed（M-2）**：旧轮 A 在 turn2 过期后，若 200ms 重试窗口内又翻到 turn3，X1 自动重投会把旧轮指令 steer 进 turn3 |
| stop 后 pending | B(t0=1300,due1600) pending；1350 时同步「停」→ cancel started、ack「好，停了」，pending 定时器仍在；1600 时 B 正常 steered、ack「好，记下了」；calls=`['cancel','steer:用 B']` | 通过（stop 不丢 pending） |

### 5.5 迟到者（详）

- B(t0=1300) 于 1600 投递后，A(t0=1000) 于 1700 到：
  - agent 调用增量 **0**（仅既有的 B steer）；
  - `admission.result='none'`、`action='none'`、`delivery='none'`、`why='out-of-order'`、`admission.outOfOrder=true`、返回顶层 `outOfOrder:true`、`ack='这句来晚了，没插进去'`；
  - stats：`outOfOrder:1`、`admitted:1`、其余 0；
  - 事件照发：`utterance/routed` payload `{id:'u-a',route:'work',confidence:1,source:'rule',level:'L1',why:'test',latencyMs:0}` + `utterance/admitted` payload `{id:'u-a',result:'none',turnBefore:1,route:'work',outOfOrder:true}`；
  - result 属合法枚举；`JSON.stringify(events/return)` 不含用户正文「用 A」。
- **迟到 stop（7b）**：B work 已投递后，旧 t0 的「停」到达 → `result:'none'`、outOfOrder true、ack 迟到文案、agent calls 仍只有 `steer`（**无 cancel**）。见 M-4。

### 5.6 同轮语义去重（详）

| 用例 | 实测 | 判定 |
|---|---|---|
| 「用 A」(u-1) | steered，ack「好，记下了」 | 基线 |
| 「 用 A。 」(u-2)、「用　Ａ！」(u-3) | 均 duplicate，ack「这句刚说过了」；agent 总调用仍 1 次（只有第一次 steer） | 通过（空白/句号/全角 NFKC 归一） |
| 同 utteranceId u-1 重发 | duplicate，ack「这句刚说过了」，admission `duplicates=1`，agent 未新增调用 | 通过（仍走 admission 幂等，未被语义去重截走） |
| 纯标点「……」「！！！」 | 两者均 steered，均 steer | 通过（归一化为空不参与去重） |
| 「用 A」vs「不对，用 B」 | 两者均 steered，顺序正确（共 4 条 steer 含前两项） | 通过（不做模糊合并） |
| 跨轮：`turnStarted(2)` 后同文「用 A」 | steered（再次 steer） | 通过（换轮重置） |
| 全角「ＵＳＥ　Ａ」vs「use a」 | 前者 steered，后者 duplicate | 通过 |
| 跨会话：s2 说「use a」 | s1 duplicate 不影响 s2：s2 steered | 通过（按会话隔离） |
| 非 work：note 两次「记一下」、newtask 两次「新任务」 | inject/followup 各执行两次（note result steered、newtask result queued）；不去重 | 通过（仅 work 语义去重） |
| 10 条上限 | 连续 11 条不同句后再说「句子0」被重新 steer（已淘汰），说「句子10」仍 duplicate；steerCount=12 | 符合「最近 10 条」实现约定 |
| 事件 | 共 14 条（7 条 routed+7 条 admitted 成对）；results 列表合法；JSON 不含「用 A」「不对」 | 通过（无正文泄漏） |

### 5.7 S-11 ack 时限（对照）

直调 `say()` 在 t0=1000、默认 window=300ms 下，按 ASR 返回（arrival）相对 t0 的偏移测量首次 resolve（也是 HTTP 响应/客户端 ack 的时刻）：

| ASR 延迟（arrival-t0） | say() 等待（从 arrival 起） | settle 时刻 | 相对 t0 的 ack 时刻 | 对照 S-11 ≤150ms ack |
|---:|---:|---:|---:|---|
| 50ms（快 ASR） | **250ms** | 1300 | 300ms | 从 arrival 算 250ms >150ms；从语音终点 t0 算 300ms >150ms → **冲突** |
| 150ms | 150ms | 1300 | 300ms | 从 arrival 正好 150ms（临界）；从 t0 算 300ms 仍超 |
| 250ms | 50ms | 1300 | 300ms | 从 arrival 算通过；从 t0 算 300ms 超 |
| 300ms（正常偏慢 ASR） | 0ms（due 已到） | 1300 | 300ms | 相对 arrival 无额外延迟；相对 t0 仍 300ms |
| 500ms（更慢 ASR） | 0ms | 1500 | 500ms | 额外延迟 0；总时延由 ASR 主导 |

- 真 HTTP 路由实测：4 次以 `t0=Date.now()` 发 `POST /__lysmor-companion/voice/say`（harness 真 apply + 真 handler），响应耗时 **311、311、312、312ms**（服务端 t0→响应返回，含 ack「好，记下了」）。旧客户端不带 t0 为 10ms；config `reorderWindowMs:0` 为 3ms。
- 结论：**当前实现无法同时满足「300ms 重排窗口」与「S-11 ≤150ms ack」**。正常 ASR ≥300ms 时 HTTP 请求本身不会再额外等待（但总 ack 仍≥300ms）；快 ASR（<150ms）时 HTTP ack 延迟=300−ASR延迟 >150ms，明确违反 S-11 的 ≤150ms ack（若 S-11 从语音终点计，则任何 ASR 延迟都违反，因为必须等到 t0+300 才能确定不迟到/不重复并返回 ack）。这是设计取舍问题，不应由测试默认 17 例（未测 ack 时刻）掩盖：要么在排序窗口外单独提前发 ack（如先回中性确认、后补 duplicate/late 更正），要么正式修订 S-11 的口径/门限并在文档登记。

### 5.8 定时器 / dispose / 多会话

- **默认调度器**：不注入 schedule 时，用 monkeypatch 捕获全局 `setTimeout`：80ms 窗口下单次调用延迟 80ms，返回 handle 具 `unref()`（实测 `hasUnref:true`）；无 keepalive 的独立 Node 进程会因 unref 定时器无 ref 句柄而退出（证实 unref 生效）。
- **dispose**：`svc.dispose()` 调用了 `clearTimeout`（clearedCalled:true）；pending Promise 立即以 `{ok:false,error:'E_DISPOSED'}` 收口；等待 2s 后 agent 零调用、无活动定时器（test 8d 与探针 10a 一致）。
- **正常触发**：保留 ref 保活后，真实 30ms 窗口在 43ms 内 resolve 且 steered（探针 10b）。
- **多会话隔离**：s1 B pending 时 s2 C 不提前发；s1 A 先 steered；s2 说同文「用 A」不被 s1 去重表误判，s2 steered；1600 后 s1 顺序 [用A,用B]，s2 顺序 [用A,用C]（探针 12）。
- **生产 dispose 未接线（low）**：`index.js` 无 `sayService.dispose()` 调用；默认 unref + 窗口仅 300ms，泄漏风险有限，但热重载时旧 sayService 的 pending 定时器仍可能短暂存在。见 L-3。

### 5.9 config 与路由级

- **DEFAULTS**：`config.js:42` `gate` 仅 `{ enabled, modelEnabled, modelBudgetMs, minConfidence, defaultRoute }`；探针确认 `hasOwnProperty(DEFAULTS.gate,'reorderWindowMs') === false`。`NUM_RANGES` 仅有 `gate.modelBudgetMs` / `gate.minConfidence`，无该键归一化；`normalizeConfig` 保留未知键，因此配置值可透传到运行时。`index.js` L5269-5275 活读 `loadConfig().gate.reorderWindowMs`。
- **路由透传**：真 HTTP 带数值 t0/seq 时，wrap `sayService.say` 捕获到 `{t0: 1797524940926, seq: 7}` 与请求值完全一致（t0Match/seqMatch true）；不带 t0 的旧客户端 10ms 同步、无 t0/seq 传入；字符串 `t0:'12345', seq:'8'` 被 index 的有限数字过滤丢弃（seen 无 t0/seq，2ms 返回）。`config.gate.reorderWindowMs=0` 时带 t0 请求 3ms 返回、无等待。
- **config 变体（真 HTTP）**：`0` → normalized 0，3ms 立即；`-5` → 原值保留 -5，运行时按默认 300ms（实测 304ms）；`'100'` → 配置保留字符串，运行时 Number 强转 100ms（实测 109ms）；`'abc'` → 默认 300ms（312ms）；未配置 → 309ms。直调 createSayService 还测了：`'   '`→Number=0ms 立即、`true`→1ms、`NaN/Infinity/null/''/undefined`→300ms、`50`→50ms。见 L-2。
- **seq 未参与排序（low）**：index 虽透传 `seq`，但 `say.js` 未读取 `p.seq`（其内部 `st.seq` 是入队序号）；探针：同 t0 下 seq=2 先到、seq=1 后到 → steers `['first-arrival','second-arrival']`，按到达序而非客户端 seq。设计 X3 只说 utterance.id/t0，不要求 seq，但当前是死字段；客户端 sendFinal/MediaRecorder 也从未填 meta.seq。

### 5.10 客户端（VM + 源码断言）

- `deliverText(text,turnBefore,meta)` VM 直跑（独立沙箱，Date.now=123456）：
  - meta `{t0:1000, utteranceId:'u-asr-9', seq:2}` → body `{session:'s-vm',text:'用 A',utteranceId:'u-asr-9',turnBefore:7,t0:1000,seq:2}`；
  - t0=0、seq=0 被保留（有限数字，含 0）；t0=-5 亦保留；
  - t0=NaN/字符串、seq=Infinity/字符串/空 utteranceId → body 无 t0/seq，utteranceId 回退随机 `u-123456-...`；
  - 旧调用两参、meta=null → 随机 u-键、无 t0/seq，turnBefore 正常；
  - 失败（fetch 非 2xx）→ fallbackCalled=1、pendingRef 保留「回退句」、msgs=[]、未 stopDelivery（不丢话、不误报成功）。
- **sendFinal 取点**：源码切片顺序 finish(29) → reset(64) → nextRid(223) → turnBefore(296) → t0=Date.now()(461) → postAsr(704) → acceptedRid(985) → deliverText(1157)；`t0=Date.now()` 不在 `.then` 回调内（t0InsideThen:false），确为判停/提交 final 时记录而非 ASR 返回时。`acceptedRid = res.requestId != null ? res.requestId : rid`，交付 `{t0, utteranceId:'u-'+acceptedRid}`。
- **MediaRecorder 路径**：turnBefore(896) → t0=Date.now()(1027) → mrRid(1055) → blobToWav(1206) → voiceAsr fetch(1264) → uid(1552) → deliverText(1623)；t0 在 onstop 解码前记录；`uid='u-'+(r.requestId!=null?r.requestId:mrRid)`；mrRid 含随机后缀，每次 onstop 不同。
- **两段 final id 不同**：`createRequestTracker` 每页实例 `next()` 递增为 `asr-1,asr-2,asr-3`（探针）；m5-wiring VM 测试实际断言两段 final 交付 meta.utteranceId 分别为 `u-<requestId1>`、`u-<requestId2>` 且不相等，均带有限 t0。两段同页 final 不撞 id，通过。
- **多标签页/刷新后 requestId 重置（新引入的潜在撞键 vs 既有风险）**：
  - 客户端 tracker 每页 counter=0，刷新/新标签页首请求重新从 `asr-1` 开始（探针 freshFirstNext=asr-1, freshAcceptAsr1=true）；
  - 服务端 `/voice/asr` 的每会话 tracker 是头水位，`accept('asr-1')` 首次 true，在同一会话再次 `asr-1` 返回 false → 直接 `200 {dropped:true}`（探针 server_tracker_same_session_reset: first true / refresh false / asr2 true），`sendFinal` 遇 `res.dropped` 直接 return，**不会走到 deliverText/admission**。这是 M5 既有问题（刷新后语音请求被丢），不是 M6-1 触发。
  - 若 ASR tracker 状态重置/LRU 淘汰（>1024 会话）或 ASR 被绕过，M6-1 新引入的确定性键 `u-asr-1` 会在同一会话重复：探针 `same_utteranceId_diff_text` 用同一 `u-asr-1` 发两句不同文本 → 第一句 steered ack「好，记下了」，第二句走 admission 幂等 duplicate、ack「这句刚说过了」、agent 只 steer 第一句（stats.duplicates=1）。因此：命名空间重置是既有问题；M6-1 把随机幂等键改为确定性 `u-<requestId>` 后新增了「同 id 不同话被误判 duplicate」的潜在面，当前仅被服务端 tracker 的 dropped 提前拦截；若后续修 M5 允许 tracker 重置，应同时给 utteranceId 加客户端实例 nonce（如 `u-<clientNonce>-<requestId>`）或服务端签发全局唯一 requestId。见 L-5。

## 6. 变异负控记录（在隔离副本真做，逐字节恢复）

方式：复制 `dsh-plugin/lysmor-companion` 到 `%TEMP%/rev-m6-1-mut/companion`（不触碰仓库 `src/`），在副本 `src/turn/say.js` 上逐组替换；每组运行 `node --test tests/interjection-order.test.mjs` 后立即用原始内容恢复副本并校验 sha256。仓库原文件 sha256 审查前后不变。

基线：`src/turn/say.js` SHA-256 = `7e386dd33e11caae191159b2991b38fc8f889d06e92e23b092f8829e21018022`（副本初始 hash 与仓库一致；副本基线 17/17 pass）。

| 组 | 变异 | 变异后 sha256 | 结果（17 例） | 变红用例 | 恢复校验 |
|---|---|---|---|---|---|
| a | 关闭重排入口：`if (hasT0) return await enqueueSay(...)` → `if (false && hasT0) return await enqueueSay(...)`（带 t0 也同步立即投递，并令 processSay 收不到 t0） | `2a793845ab51c950317da017ca7ddf583788cff6fdc719cf050e857883da8e0d` | exit 1；tests 17 / pass 7 / **fail 10** / skip 0 | **1 乱序**（calls 期望 1 实际 0）、**2 顺序且窗口内**（无定时器）、7 迟到、8a 多会话、8b stop pending、8c 事件/回执、8d dispose、8e 窗口覆盖、11 flush 排序、9 路由级 | 副本回 `7e386d…8022` matchesBaseline=true；仓库 untouched=true |
| b | 去掉 t0 比较器，改为按到达序/入队序选：`flushSession` 条件 `if (!best || e.t0 < best.t0 || (t0 相同…))` → `if (!best || e.arrival < best.arrival || (e.arrival === best.arrival && e.seq < best.seq))` | `5660d5c8570731b94b2707095c52068d50d7c63eb961a96995b62d671dd465d7` | exit 1；tests 17 / pass 16 / **fail 1** / skip 0 | **11 同到期多条按 t0 升序**（期望 steered，实际 A 被 B 投递后的迟到守卫判 none） | 副本回 `7e386d…8022` matchesBaseline=true；仓库 untouched=true |
| c | 关闭语义去重条件：`if (routeInfo.route === 'work' && norm && ...)` → `if (false && routeInfo.route === 'work' && norm && ...)` | `419ae16953d65f9f8d2dcf3e05e7116456b0c9238c0ed6175190bc0920ac7746` | exit 1；tests 17 / pass 15 / **fail 2** / skip 0 | **5 同轮同文/变体 duplicate**（期望 duplicate，实际 steered）、**8c 返回值/事件**（期望 duplicate，实际 steered） | 副本回 `7e386d…8022` matchesBaseline=true；仓库 untouched=true |

结论：a（乱序/窗内）真红；b（同到期 t0 比较器）真红；c（同轮语义去重）真红；三组均有判别力，无「不变红」缺口。b 组仅 test 11 变红，说明同到期按 t0（而非到达序）的覆盖集中在 1 个用例，建议后续补「多条同 due、混合 t0/相同 t0」参数化用例；a/c 组覆盖充分。

## 7. 问题清单

### blocker
- 无。

### high
- **H-1｜S-11「≤150ms ack」与 300ms 重排窗口冲突**
  - 位置：`src/turn/say.js` `say()`/enqueueSay（L366-378、549-565）；`src/index.js` `/voice/say` await `sayService.say`（L4671-4686）；`src/client.js` ack 仅在 HTTP 响应后 `markMsg(d.ack)`（L3930-3934）。
  - 证据：独立探针 9：arrival=t0+50ms → settle 在 t0+300（arrival 后 250ms）；真 HTTP 4 次 t0=now → 响应 311/311/312/312ms；config=0 时才 3ms。正常 ASR≥300ms 时 HTTP 额外等待为 0，但总 ack 仍≥300ms（从 t0 计）；快 ASR(<150ms) 时额外等待 >150ms，违反 S-11（`system-refactor.md:1200`）。S-15「1s 内 steered」仍满足，但 ack 时限不满足。
  - 建议：明确设计取舍。若 S-11 仍有效，需要把 ack 与排序/投递解耦（例如收到 ASR 后先回中性 ack，窗口结束再由后续事件/补充回执纠正 duplicate/late；或缩短/取消等窗口返回），或正式修订 S-11 的计时起点与门限并补逐条验收（含快 ASR 200ms/50ms 对照）。不能只靠默认 17 例（未测 ack 时刻）视为通过。

### medium
- **M-1｜未来/极大 t0 只封顶了等待，未封顶排序键与迟到基线 `lastDeliveredT0`，客户端时钟超前会导致同轮后续正常指令被丢弃**
  - 位置：`src/turn/say.js` L371（due 用 `min(t0,arrival)`）、L345（比较原始 `e.t0`）、L459（`t0 < lastDeliveredT0`）、L528-530（存原始 t0）。
  - 证据：探针 4b/4c：t0=1e15 等待仅 300ms（封顶有效），但投递后 `lastDeliveredT0=1e15`；同轮随后 t0=1100（正常）的指令被判定 outOfOrder，`result:'none'`、ack「这句来晚了，没插进去」、零 agent 调用。之后该轮所有正常 t0 指令都会被丢弃。负 t0 不触发等待但同样以原始值作键。
  - 建议：为排序/迟到比较定义「有效 t0」=`Math.min(t0, arrival)`（或设允许时钟偏移上限，超出视为 arrival/弃用），due、比较器、lastDeliveredT0 统一用有效值；补 t0 极大/未来/负值回归。

- **M-2｜轮边界重置与 X1 自动重投叠加：旧轮指令可能被 steer 进更新轮**
  - 位置：`src/turn/say.js` `turnStarted`/`clearTurnWindow`/`syncTurnState`（L204-230、L443），`processSay` 的 expectedTurn（L439-441）；admission 既有 `handleExpired/retryExpired`（H-3 自动重投一次）。
  - 证据：探针 5.4：带 `turnBefore=1` 的旧 A 在 turn2 到达/到期 → expired（不 steer，符合预期）；但不带 `turnBefore` 时立即 steer 进 turn2；pending 旧 A 无 `turnBefore` 同样在 due 时 steer 进 turn2；6e：turn2 中 expired 的旧 A 排在 200ms 后重投，期间 `turnStarted(3)` → 1900ms 重投实际 steer 进 turn3（stats expiredRetries=1、admitted=2、calls 含 steer A）。`lastDeliveredT0` 重置后迟到守卫也不再拦截这类旧轮消息。
  - 建议：明确旧轮指令在换轮后的语义：至少重投应携带「原始轮次」并禁止跨到非紧邻/已多次翻转的新轮；或 pending 中仍属旧轮（turnBefore 与当前轮不符）的条目在 turnStarted 时主动清理/标 expired 不再自动重投。真实客户端 sendFinal 始终带 turnBefore，但直调/旧客户端缺 turnBefore 场景与多轮翻转场景需设防；补轮边界测试（含 turnBefore/无 turnBefore/pending 跨轮/连续翻轮）。

- **M-3｜`lib/` 发布物未重建，M6-1 改动不在打包入口**
  - 位置：`dsh-plugin/lysmor-companion/package.json`（main/exports 指向 `lib/index.js`、`lib/client.js`）；`lib/turn/say.js`（296 行旧版）、`lib/index.js`、`lib/client.js`。
  - 证据：src 与 lib 各 39 文件，3 文件 drift（client/index/turn/say）；lib 中无任何 M6-1 标记；`git status -- lib` 干净=未重建，当前 diff 未包含 lib。测试全部 import `src/`，所以 811 全绿不代表发布包生效。前序审查 m1-4 也要求 `src↔lib` 逐字节一致，m2-3 已提示同类漂移。
  - 建议：交付前执行 `node build.mjs`，核对 39 文件逐字节一致（至少 `lib/turn/say.js`、`lib/index.js`、`lib/client.js`  sha 与 src 相等）；若按仓库流程不由实施者构建，则在集成交付单列为必做门禁。本审查遵守只读约束未代改 `lib/`。

- **M-4｜迟到守卫对 `stop` 等非重复旧指令也直接丢弃，超出 X3 字面「丢弃后到且完全重复的」，需确认口径**
  - 位置：`src/turn/say.js` L457-470（`actionableRoute` 只排除 backchannel/talk，包含 work/stop/note/newtask；未检查文本是否重复）。
  - 证据：探针 7b：B work（t0=1300）已投递后，旧 t0=1000 的「停」到达 → `result:'none'`、outOfOrder true、ack「这句来晚了，没插进去」、agent 仅已有 steer、**无 cancel**；note/newtask 同理会被丢。任务书要求的迟到探针（更早 t0 的 A 在 B 后到→零调用）与 X3 原文「丢弃后到且完全重复的」存在口径张力：实现丢弃所有 actionable 的更早 t0（即使内容不同），只有 non-actionable 的 backchannel/talk 被排除。
  - 建议：由设计确认是否接受「更早 t0 的非重复指令也一律丢弃」。若按 X3 字面只丢完全重复，则迟到守卫应限 work 重复/或对 stop 采用安全优先（迟到 stop 仍应 cancel，除非已有更晚 stop）；至少为迟到 stop 增加专门用例并写明产品口径。

### low
- **L-1｜`seq` 透传但未被 say.js 使用，属死字段**
  - 位置：`src/index.js` L4678 把有限数字 seq 传给 `say()`；`src/client.js` deliverText 支持 meta.seq（L3921）但 sendFinal/MediaRecorder 不传；`src/turn/say.js` 全文未读 `p.seq`（排序 tie-break 用内部 `st.seq` 入队序）。
  - 证据：探针 probe-seq：同 t0=1000、seq=2 先到、seq=1 后到 → steers `['first-arrival','second-arrival']`（按到达序，不按客户端 seq）。
  - 建议：要么把 seq 作为同 t0 的第二排序键（并在客户端 final 生成/携带稳定 seq），要么删掉路由/客户端透传与注释，避免看似支持排序但实际无效。

- **L-2｜`config.js DEFAULTS` 无 `gate.reorderWindowMs`，归一化缺失且字符串/布尔值会被 Number 强转**
  - 位置：`src/config.js:42` 默认 gate 无此键；`NUM_RANGES`（L166-167）未登记；`src/turn/say.js` `readReorderWindowMs`（L143-149）用 `Number(raw)`，只拒绝非有限/负数（负值回落 300）。
  - 证据：HTTP 探针：DEFAULTS 无键；0→3ms，-5→保留但运行时默认 304ms，`'100'`→109ms（被接受），`'abc'`→312ms；直调 `'   '`→0ms（意外关掉窗口）、`true`→1ms。配置面板/文档/schema 不体现此旋钮。
  - 建议：在 DEFAULTS 加 `gate.reorderWindowMs: 300`，在 NUM_RANGES 加范围（如 [0,2000] 整数），`readReorderWindowMs` 改为仅接受有限 number（或严格数字字符串）并对负/非法回落默认；补字符串/负值/0 测试。

- **L-3｜`dispose()` 未接入插件卸载路径**
  - 位置：`src/turn/say.js` L568-583 导出 dispose；`src/index.js` 无 `sayService.dispose` 调用/ctx 卸载钩子（grep 仅构造与使用，无 dispose）。
  - 证据：单测/探针证明 dispose 本身正确（清定时器、pending 回执 E_DISPOSED）；默认定时器已 unref，故非阻塞泄漏。但热重载时旧实例 pending 定时器最长 300ms 仍存在，可能触达旧 agent 代理。
  - 建议：在插件 effect cleanup / 卸载钩子调用 `sayService?.dispose?.()`。

- **L-4｜诊断字段 `outOfOrder` / `semanticDuplicates` 属于 §3.4/§3.7 契约外增量字段**
  - 位置：`say.js` 返回 `outOfOrder:true`（L469）、`admission.outOfOrder/why='out-of-order'`（L461）、`admitted` payload 加 `outOfOrder:true`（L467）、`admission.why='same-turn-duplicate'`（L477）、`stats` 加 `semanticDuplicates/outOfOrder`（L250-251）。
  - 证据：无正文泄漏、result 仍在合法枚举；但 §3.4 AdmissionResult 未列 outOfOrder/why，§3.7 admitted payload 注释仅 `{id,result,turnBefore?}`（已有 route/fallback 旧扩展）。旧消费者按已知字段读取不受影响；严格 schema/快照断言或文档读者可能认为越界。
  - 建议：把新字段登记到 §3.4/§3.7 契约（或放独立 diagnostics 对象），并更新事件/回执形状测试基线；不改变 result 枚举。

- **L-5｜确定性 `u-<requestId>` 在客户端刷新/多标签页的命名空间重置下存在潜在撞键（当前被既有 ASR tracker 屏蔽）**
  - 位置：`src/client.js` 每页 `createRequestTracker` 从 asr-1 开始（L638/682）；`sendFinal` `utteranceId:'u-'+acceptedRid`（L700-703）；服务端 `/voice/asr` 每会话单调 tracker（`src/index.js` L4405-4422、4493-4499）先于 ASR 拒绝重复/回退 requestId；admission 幂等 TTL 30s（`admission.js` L86-87、470-474）。
  - 证据：探针 tracker：新实例从 asr-1 重置；同会话服务端 tracker 第二次 asr-1 返回 false→`dropped:true`，客户端 `if (res.dropped) return` 不交付（既有 M5 刷新丢话问题，非 M6-1 引入）；若 tracker 重置/淘汰/绕过，则同一 `u-asr-1` 的不同文本会被 admission 判 duplicate（探针 same_utteranceId_diff_text：第二句 duplicate ack「这句刚说过了」，零 steer）。改动前 deliverText 随机键不会撞；故该撞键面是 M6-1 新引入、目前靠既有 dropped 逻辑掩盖。
  - 建议：与 M5 一起收口：requestId 带客户端实例 nonce 或由服务签发唯一值，保持「同一 ASR 请求重试同 id、不同客户端实例不同 id」；补刷新/双标签页用例。

## 8. 测试适配是否合理

- `tests/m5-wiring.test.mjs`：仅把测试 harness 的 `deliverText(text, turnBefore)` 替身扩为捕获第三参 `meta`，并新增断言：第一段 final 的 `meta.utteranceId === 'u-asr-4'`、`meta.t0` 为有限数字；两段 final 的 `meta.utteranceId` 分别等于各自 `u-<requestId>` 且不相等、第二段也带有限 `t0`。属于**加强断言**，未放松原有核心断言（识别文本、turnBefore、preview/final 顺序等仍在）。
- `tests/playback-client.test.mjs`：原断言 `rec.includes('deliverText(String(r.text).trim(), turnBefore)')` 因签名升级必然变化，改为断言 `var t0 = Date.now()`、新调用字符串含 `{ t0: t0, utteranceId: uid }`；并保留 turnBefore 来源、`var uid = 'u-' + (r.requestId != null ? r.requestId : mrRid)` 断言。未删减旧路径的核心行为断言，合理。
- `tests/index.js`：仅新增注册 `interjection-order.test.mjs`；`tests/interjection-order.test.mjs` 17 例覆盖窗口内/外/乱序/无 t0/非法 t0/同轮去重变体/纯标点/同 utteranceId/跨轮/迟到/多会话/stop pending/dispose/窗口覆盖/§3.7/客户端 VM 与源码/真 HTTP 路由/config 0。质量较好。
- 覆盖缺口（建议补）：
  1. 无 ack 时限断言（S-11 时序），导致 H-1 不会被测试发现；
  2. 无 t0 负值/极大值/未来值/客户端时钟超前污染 lastDeliveredT0 的用例；
  3. 轮边界只测了「turnStarted(2) 后无 turnBefore 的迟到 A」（test 7 后半），未测带 turnBefore 的旧轮 A、pending 旧轮 A、turn2 已投递后旧 A、连续翻轮触发 H-3 重投；
  4. 无 config 负值/字符串/空白/布尔值用例（仅测 0）；
  5. 无同 due 多条混合 t0/相同 t0 的独立参数化用例（变异 b 仅 test 11 红）；
  6. 无多标签页/刷新 requestId 重置用例（L-5）；
  7. 无迟到 stop/note/newtask 用例（M-4）。
- 建议在修复 H-1/M-1/M-2/M-4 后把上述场景固化为回归测试；测试适配本身合理，无「为过测试放松核心断言」情况。

## 9. 交付建议（按优先级）

1. **H-1**：先裁决 S-11 口径。若保留 ≤150ms ack：需要在等排序窗口前输出不冒充成功的中性 ack，或把排序窗口/ack 返回解耦（例如立即返回「收到」类中间态、事件后再补最终 ack/更正）；若接受 300ms：更新 S-11 与文档并明确快 ASR 行为。补 ack 时序测试。
2. **M-3**：交付前 `node build.mjs` 重建 `lib/` 并核验 39 文件 src↔lib 一致（当前 `lib/turn/say.js` 仍是 296 行旧版，打包后无 M6-1 功能）。
3. **M-1**：对排序/迟到比较使用封顶后的有效 t0（如 min(t0,arrival)），避免未来时间污染 `lastDeliveredT0`；补边界测试。
4. **M-2**：收紧换轮后旧指令/自动重投的跨轮语义，至少在 turnStarted 时处理 pending 旧轮条目，禁止把旧轮 utterance 重投进非预期新轮；补轮边界测试。
5. **M-4**：与设计确认迟到守卫是否应覆盖 stop/非重复指令；若按 X3 字面只丢完全重复，需调整过滤条件并补停/note/newtask 用例。
6. 低优先：`seq` 去留、`config.js` 补 DEFAULTS/范围校验、dispose 接线、诊断字段登记 §3.4/§3.7、client instance nonce 与 M5 一起收口。

---

结论重申：**needs_revision**。核心逻辑（排序/去重/迟到/事件/定时器）证据充分且变异负控全部真红；阻塞项集中在 S-11 ack 时限冲突与打包产物未重建，以及时钟偏移/轮边界/迟到 stop 的语义收口。
