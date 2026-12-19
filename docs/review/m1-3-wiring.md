# M1-3 接线审查（`/voice/say` + 中止写回 + 滞留补唤醒 + 客户端切换 + barge 不 cancel）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m1-3（独立审查，非作者）
- 审查时间：2026-12-17 14:51–15:02（Asia/Shanghai）
- 审查对象：`dsh-plugin/lysmor-companion` 的 `src/turn/say.js`（新）、`src/index.js`、`src/client.js`、`src/shared/events.js`、`tests/say-wiring.test.mjs`、`tests/events.test.mjs`，以及 lead 在审查期间合并的 4 处修复（H-x、events `result` 枚举、say.js 载荷、lib 重建）。
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §3.4 / §3.7 / §4.7 / §5.3（含 887–894 宿主调用契约）/ §5.7 / §7.1 M1 / §8 S-10..S-16；`docs/review/m1-2*.md` 与 `docs/review/m1-2c-admission.md`。
- 硬约束遵守：未改 `src/`、`tests/`、`docs/`（仅新增本报告）；未提交 git；变异期间对 `src/` 的临时改动均从备份恢复并逐字节校验 sha256；`lib/` 未改动；临时探针/输出全部在 `.out/rev-m1-3/`。

## 0. 结论

**pass**。

按本卡必做清单：

1. 指定子集测试 130/130 通过（0 fail / 0 skipped）；全量 `node --test tests/` 281 例：280 pass / 0 fail / 1 skipped（唯一的 skip 是既有环境型集成用例 `tests/replay.test.mjs:399`，未设置 `LYSMOR_SESSION_DIR` 时跳过，与本卡无关）。
2. 审查者独立契约探针 80/80 通过（直接调 `say.js` + 真 `apply(src/index.js)` 经 `makeFakeCtx` 调真实路由 + 真 `createEventBus`/SSE）。
3. 3 组指定变异负控全部按预期变红；另加 2 组（events 枚举、H-x Array.isArray）也变红；全部恢复后 sha256 与基线一致。
4. 宿主调用契约已从 `D:\DSH\resources\app.asar` 解出源码独立核对：`cancel` 是同步 `void`（不是 async/Promise）；`inbox.nextStep/nextTurn` 是 `readonly UserMessage[]`（lead 的 H-x 修复方向正确且已独立验证生效）；`steer/followup/inject` 的 `UserMessage` 形状与 `makeUserMessage` 一致。
5. 行为零回归：`/interrupt` 默认仍两参 `cancel({kind:'user'},{keepInbox:true})`；`deliverText` 失败回退旧 `stepDelivery`（pending 不清）；barge 门限常量与 `src/barge.js` 的 `BARGE_DEFAULTS` 一致（500/2000/3000/400）；`lib/` 与 `src/` 24 个文件逐字节一致。

审查期间（约 14:54:49–14:55:37）主控并发修了 H-x：`admission.js` 的 `count()` 增加 `Array.isArray(v) → v.length`，`index.js` 的 `okShape` 从只认 number 改为 `numOrArr`（数组或有限数字），对应测试同步改为真实数组 inbox，`lib/` 已重建。我 14:51 的首次快照跑的是修复前版本（子集 129/129、全量 280/279 pass/1 skip）；本报告全部结论以 14:56:23 之后稳定的最终快照为准，并已独立验证该修复承重（见 §3、§5 变异 E、§4 探针 A10/A11/B5）。

未发现 blocker / high。但存在 3 条 medium 与若干 low 残余（不属于本卡必做探针的失败项，但属于设计对照缺口，见 §7）：X1 `expired` 在 `/voice/say` 接线中实际不可达；§7.1 承诺的 M1 回滚开关（`gate.enabled`、`interrupt.bargeCancels=false`）未实现；X9「连说两次停」只有同 `utteranceId` 去重，没有空闲轮幂等。建议作为后续卡处理，不阻塞本卡验收。

## 1. 最终快照（稳定态）

| 文件 | 最终 sha256 | 字节 | 备注 |
|---|---|---:|---|
| `src/index.js` | `50fc6d12ac1df13ed617e58690900a832a985b6605e57905dd50c97af7257569` | 189586 | 含 lead 的 `numOrArr` / `okShape` 修复（14:54:49） |
| `src/turn/say.js` | `945a78bc77170c5a5aab8b02f7dc5059b95e4b223bcbdcbc213a80419d6de888` | 11817 | lead 补 routed id/confidence、admitted id/turnBefore 后的版本（14:50:07） |
| `src/turn/admission.js` | `6e4562c22f9c688d8413ff961d83220ed66b11cb2b41bc1c21f6f47ed196df69` | 28899 | 含 lead 的 `count()` `Array.isArray` 修复（14:55:37） |
| `src/client.js` | `3f1e7405db328a0e263f7072105c4191973acaf334b8e646d30cb0fba690a403` | 227469 | 未再变动（14:43:26） |
| `src/shared/events.js` | `9809fa0836609e08ca8a988552d83d5cd2df5b70529b5480670e95873cf11e32` | 9259 | `result` 枚举放行（14:50:07） |
| `tests/say-wiring.test.mjs` | `9b6c4a7e3b88359eece07ddbc258b90be01752ff4678a64788ec735ad1414a60` | 30461 | 9 例；滞留测试使用真实数组 inbox |
| `tests/admission.test.mjs` | `701fed36a6dbdabbbfc7cf24f16263af097834132db7860fd09c3b59892b616ed` | 37608 | 37 例；新增真实 array inbox 用例 |
| `tests/events.test.mjs` | `16e8529dac9b8ea632dd81c7eb6899b20db5b7909c5096d21044364c51edd5d9` | 9190 | 14 例；新增 result 枚举用例 |

- `lib/` 24 个文件与 `src/` 24 个文件逐字节相同（关键：`lib/index.js`=`50fc6d12…`、`lib/turn/say.js`=`945a78bc…`、`lib/turn/admission.js`=`6e4562c2…`、`lib/shared/events.js`=`9809fa08…`）。审查期间观察到 14:55 前后 `lib/turn/admission.js`/`lib/index.js` 短暂落后于 `src/`，14:55:48 后已同步；最终无漂移。
- 版本判断以内容 sha256 为准（变异恢复会更新 mtime，内容不变）。

## 2. 测试基线（最终快照实跑）

```text
# 必做子集
cd dsh-plugin/lysmor-companion && node --test tests/say-wiring.test.mjs tests/admission.test.mjs tests/turn-gate.test.mjs tests/events.test.mjs tests/events-sse.test.mjs tests/runtime-apply.test.mjs tests/interrupt-note.test.mjs tests/barge.test.mjs tests/voice-client.test.mjs
# tests 130 / suites 0 / pass 130 / fail 0 / cancelled 0 / skipped 0 / todo 0 / duration_ms 953.0716

# 全量
node --test tests/
# tests 281 / suites 0 / pass 280 / fail 0 / cancelled 0 / skipped 1 / todo 0 / duration_ms 35099.7059
# 唯一 skip：tests/replay.test.mjs:399 集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）
```

- 审查开始时（修复前）同样命令：子集 129/129（旧 `say-wiring.test.mjs` 9 例 + 旧 admission 36 例）；全量 280 tests / 279 pass / 0 fail / 1 skipped。修复后测试数 +1（admission 新增 1 例），与 lead 所述 280→281 一致。

## 3. Lead 4 处修复的独立验证

| # | 修复 | 独立验证 | 结论 |
|---|---|---|---|
| 1 | H-x：`admission.js count()` 支持数组 + `index.js okShape` 接受 `readonly UserMessage[]`（或有限数字） | 探针 A10（直接 `say.js` stop + 数组 inbox → cancel + REWAKE one followup，`rewoke:true`）、A11（空数组不唤醒/数字旧桩兼容）、B5（真路由 `turn/end(aborted)` + 数组 inbox → afterStopCalled=1、followup 1、REWAKE 文本/source/id 正确；空数组不 followup；`{}` 跳过并计数；numeric 兼容；`/voice/say` stop 即时 afterStop 与 turn/end 只补一次）；变异 E（去掉 `Array.isArray` 分支）→ admission+say-wiring 46 例中 2 例红（真实数组 inbox 用例 + 滞留用例），恢复后绿且 sha 回到 `6e4562c2…` | **通过** |
| 2 | `events.js`：`result` 键只放行 admission 7 枚举，其余文本仍丢弃 | 探针 A5：真 `createEventBus` 发布 routed/admitted 后订阅收到，7 个枚举值逐一通过 `sanitizePayload`，`'工具结果正文'`/`'STEERED'`/`'steered '`/对象均被丢且 id/turnBefore 保留；B3 经真插件 `/voice/events` SSE 再次确认 admitted 保留 `result:'steered'/'started'`、`id`、`turnBefore`，routed 保留 `id/route/confidence/source/level/latencyMs`，SSE 全文无正文。变异 D（禁止 result 枚举放行）→ `tests/events.test.mjs` 14 例中 1 例红；恢复后 sha 回 `9809fa08…` | **通过** |
| 3 | `say.js`：routed 补 id/confidence，admitted 补 id/turnBefore | 探针 A5/B3：routed 含 `id/route/confidence/source/level/latencyMs`（另含诊断 `why`，无正文），admitted 含 `id/result/turnBefore`（另含 route/fallback，可加字段）；`turnStarted('s-ev',7)` 后 admitted.turnBefore=7，路由 turn/start 1 后 turnBefore=1；变异 C1（admitted 去 id）与 C2（admitted 去 result）均使 `say-wiring` 事件载荷用例红（9 例中 1 例红），恢复后 sha 回 `945a78bc…` | **通过** |
| 4 | lib 重建；全量 281 | 逐文件比较 `src/` 与 `lib/` 各 24 文件：字节全等，无缺失/多余；全量 281 tests / 280 pass / 0 fail / 1 skipped | **通过** |

## 4. 设计对照表

| 设计条目 | 要求 | 实现 / 证据 | 结论 |
|---|---|---|---|
| §5.3 六路由表 | backchannel→none、work→steer/cancelThenFollowup、stop→cancel(L3)+清播、note→inject、talk→T、newtask→followup；ack 文案 | gate 规则 + admission 动作；探针 A1–A4b/B1；`ackFor` 对 stop 失败返回「没停下来，只停了播」（A8）。talk/newtask 规则层不判（M3 模型层），本卡规则 null 走默认 work/L1；六路由动作映射由 `say-wiring` 注入 gate 用例覆盖 | ✅（talk/newtask 全链路留 M3） |
| §5.3 L1/L2/L3 | L1 steer；L2 仅「正在流式且无工具」cancel+followup；L3 cancel+清播 | 探针 B2：`assistant-stream start` 置 streaming 且 toolRunning=false → L2 `cancelThenFollowup`，恰好 cancel(两参 keepInbox) 后 followup；`tool/call` 置 toolRunning=true → L1 steer 不 cancel；`tool/result` 后仍 streaming → L2 再次生效；`assistant-stream end` 置 streaming=false → L1 steer 不 cancel。stop→cancel L3（A1/B1） | ✅ |
| §5.3 宿主调用契约（887–894）`cancel(cause, options)` | `keepInbox` 在第二参；只传一参会清空 inbox | 探针 A1（直接 say）与 B1/B6（路由及 /interrupt 默认）：`agent.calls` 记录 cancel `arguments.length===2`、第二参 `keepInbox===true`、cause `{kind:'user'}`；严格假 agent 零 violation | ✅ |
| §5.3 宿主消息契约 `steer/followup/inject(input: UserMessage)` | `{id, role:'user', content:[{type:'text',text}], source:{kind}}`；同 id 重复入队抛错；新 id 不得复用 utteranceId | `makeUserMessage` 每次新 id / 新 source 对象；探针 A2/A5/B1/B5：每条消息四字段齐全、id 为独立非空字符串且 ≠ utteranceId、REWAKE 同形；严格假 agent 对 id/role/content/source 与重复 id 全检零违规 | ✅ |
| §5.3 stop 后检查 inbox 非空补一次 followup（R-04 / X2） | 真实宿主 `nextStep/nextTurn` 是数组；非空补一次唤醒；不能重复 | H-x 修复后探针 A10/A11/B5 通过（见 §3 第 1 行）；per-stop 闩（同 session+turn）在「stop 即时 afterStop → turn/end(aborted)」与「直接重复 afterStop」两条路径都只 followup 一次；宿主 `wakeDriver` latch（agent.ts:168-175/239-241）与 `kick()` finally（agent.ts:276-282）确认补发的 followup 会在 abort 收敛后重放唤醒 | ✅（依赖 lead 的 H-x 修复；修复前为 blocker 级失效） |
| §5.3 规则未命中默认 work/L1 | 宁可污染上下文不可漏指令；source 默认 | 探针 A4/B1：`'顺便问一下今天星期几'` → route=work、level=L1、confidence=0.5、source='default'、why='规则未命中'、action=steer、result=steered、ack='好，记下了' | ✅（source 名与 §3.4 枚举不一致，见 L-3） |
| §5.3 barge 不再 cancel | 客户端 barge commit 不 cancel W；/interrupt cancel:false 只记 played/清播 | 探针 B6：cancel:false → 200、cancelled:false、cut:true、why='client requested no cancel'、`agent.cancel` 零调用、`cache.played=500`、`lastInterrupt={ms:500,at}`、`/voice/queue` 含 cut:true 项；默认无 cancel 字段 → cancelled:true 且 cancel 两参 keepInbox；B7 静态：barge commit 非注释行唯一调用 `reportInterrupt(sid, ms, { cancel: false })`，`reportInterrupt` 仅在 opts.cancel===false 时写 `body.cancel=false`；BARGE 常量未动（与 `src/barge.js` 一致） | ✅ |
| §3.4 AdmissionResult | 7 值 steered/queued/started/duplicate/expired/failed/none + delivery | 探针 A1/A2/A8/A9/A6 观察到 steered/started/failed/none/duplicate；queued 由 admission 自身测试覆盖；expired 见 M-1（接线不可达） | ⚠️ expired 休眠（M-1） |
| §3.7 `utterance/routed` 载荷 | `{id, route, confidence, source, level?, latencyMs}`；不传正文 | 探针 A5（真 eventBus）与 B3（真插件 SSE）：字段齐；work L1 有 level；backchannel 无 level；另有 `why` 诊断字段；无 text/content | ✅（why 为附加字段，§3.7 允许新增字段） |
| §3.7 `utterance/admitted` 载荷 | `{id, result, turnBefore?}`；result 为 admission 枚举；不传正文 | 探针 A5/B3：`id/result/turnBefore` 经 events.js 清洗后仍在（steered/started/none 等），另有 `route`、`fallback?` 附加字段；非枚举文本/大小写/空格/对象值均丢弃；SSE 文本无用户正文/JSON 的 `text`/`content` 键 | ✅ |
| §4.7 X1 ASR 期间轮已结束 | 比对 turn/start 自算 expectedTurn，与投递时当前轮不同则 expired（并可重试） | `say.js:198-208` 把同一快照 `turn=currentTurn(session)` 同时作为 `expectedTurn` 与 `currentTurn`（静态数字）传入，二者恒等 → admission 的 `turn !== expectedTurn` 永不成立；且 `resolveTurn` 优先读静态 `p.currentTurn`，注入的 `readCurrentTurn` 在重试时被遮蔽，轮号变化也读不到。探针 B2 观测：currentTurn=1、expectedTurn=1、result=steered；路由 body 不接收 expectedTurn | ❌ **M-1（medium）** |
| §4.7 X2 先 steer 后 stop 滞留 | stop 后 inbox.nextStep/nextTurn 非空 → 补一次 followup；同 stop 只一次 | 探针 A10/A11/B5；数组/数字两种形状；空/形状不符不猜；失败不落闩由 admission 测试覆盖；per-stop 闩跨「即时 afterStop」与「turn/end(aborted)」只一次。修复后的 count/okShape 是关键，变异 E 已证承重 | ✅（H-x 修复后） |
| §4.7 X3 连续两句/重复 | 同 utteranceId 在 TTL 内只投一次 | 探针 A6（直接 say 同 id 第二次 duplicate、steer 只 1 次、stats.duplicates=1）、B1（路由同 id 第二次 duplicate 且无新 agent 调用）；客户端 `deliverText` 每次生成新 `u-<ts>-<rand>` | ✅（同 id 去重；语义合并/300ms 排序未覆盖，见 §8） |
| §4.7 X9 连说两次停 | 第二次因无活动轮幂等 duplicate，UI 不重复播 | 探针 A7：两个不同 utteranceId 的「停」在空闲会话上都得到 started，且 cancel 被调 2 次；没有活动轮守卫，只有同 id 去重；另 A6 观测 duplicate 仍返回非空 ack | ⚠️ **M-3 / L-1** |
| §5.7 note 持久化 | note 在通话结束走 call-note 写入记忆 | M1-3 只做 inject + ack「这轮记着，通话完写进记忆」；本卡未接线 call-note（设计 §5.7 属 M4 记忆写入） | ⚠️ 范围外残余（L-6） |
| §7.1 M1 期次/开关/回滚 | `gate.enabled`、`interrupt.bargeCancels=false` 开关；关回 queue + barge cancel 旧行为 | 全仓检索 `gate.enabled`/`modelEnabled`/`bargeCancels` 无结果；`/voice/say` 始终启用，客户端 barge `cancel:false` 硬编码；回滚只能回退插件版本/改代码。另 `turn/interrupt-policy.js` 未单独建文件，三档逻辑分布在 gate/admission/客户端`reportInterrupt` | ⚠️ **M-2（medium）** |
| §7.1 M1 主要交付 | /voice/say + gate 规则层 + admission + 中止写回 + 滞留修复 | 全部落地并经探针验证（除 expired 休眠、开关缺失） | ✅（核心）/ ⚠️ 开关 |
| §8 S-10 | 长工具中无关问题走 T，W 不中断 | T/模型层属 M3；本卡规则 null 默认 work（会 steer），不产生 talk | 未覆盖/延后 M3 |
| §8 S-11 | work 指令 ≤150ms ack、1s 内 steered、不重启当前 turn | 探针 B1：work L1 → steer 一次、result steered、ack 正确、无 cancel；未跑真宿主端到端 | 逻辑覆盖；真机未跑 |
| §8 S-12 | 「停」→ cancel、abort、30s 内 source=stop 写回 | 探针 B1/B4：stop→cancel 两参；turn/end(aborted) 写 outbox source=stop user/assistant 正确；重复/中断/并发不双写；S-12 指定的负控见变异 A（红） | 逻辑覆盖；真机时序未跑 |
| §8 S-13 | 朗读 final 时打断说「等一下，改成 B」→ 停播不 cancel、L2 或 L1、「等一下」不判 stop | 探针 A4b：`'等一下，改成 B'` 不判 stop、无 cancel、默认 work/L1 steer；B6/B7：barge commit cancel:false、/interrupt 不 cancel；探针 B2 验证 streaming+无工具才 L2 | 逻辑覆盖（未跑真音频） |
| §8 S-14 | 先 steer「用 B」再 2s「停」→ 5s 内被消费或 UI 明示重新排队 | 探针 A10/B5：stop 后数组 inbox 非空补一次 REWAKE followup（含 source/id/content）；宿主 latch 源码确认会重放唤醒；同 stop 只补一次 | 逻辑覆盖；真机 5s 时效未跑 |
| §8 S-15 | 300ms 内「用 A」「不对，用 B」落序正确不重复 steer | 探针 A6/B1 验证同 utteranceId 去重；不同 utterance 的 300ms 时序/落序未跑 | 部分覆盖 |
| §8 S-16 | 朗读中只说「嗯」→ backchannel 只 duck 不打断 | 探针 A3/B1：「嗯」零 agent 调用、route backchannel、action/result none、ack null；客户端 barge 状态机常量未动、barge 测试绿 | ✅（逻辑） |
| §8.3 S-12 负控 | 去掉 aborted 兜底 → source=stop 记录缺失必须失败 | 变异 A 实际去掉 `handleAbortedTurn` 的 writebackTurn 调用 → `say-wiring` 9 例中 1 例红（正是中止写回用例） | ✅ |

## 5. 独立契约探针（审查者自写）

- 文件：`.out/rev-m1-3/probe.mjs`（598 行，独立于作者测试；直接 import `say.js`/`events.js`/`admission.js`，并用 `tests/helpers/harness.mjs` 的 `makeFakeCtx` 真 `apply(src/index.js)` 调真实路由）。
- 输出：`.out/rev-m1-3/probe-output.txt`。
- 最终结果：`SUMMARY checks=80 pass=80 fail=0`，exit=0。
- 探针执行过程中有一次我自己的断言写错（重复 turn/end 时把 `sayDiag.abortEvents` 期望为 1，实际该计数统计原始 aborted 事件为 2，而 outbox 去重后仍为 1 条）；修正探针断言后 80/80，不影响任何产品结论。

### 5.1 结果分组（全部 PASS）

**A. 直接调 `say.js`（真 gate + 真 admission + 严格假 agent）**

- A1 「停」：route=stop/L3、action=cancel、result=started、ack=「好，停了」；`cancel` 恰调用 1 次、`arguments.length===2`、`args[0]={kind:'user'}`、`args[1].keepInbox===true`、契约零违规。
- A2 「继续把 summary 命令补完」（digest 含 summary/命令）：route=work、source=rule、L1、steer 一次；steer 消息 `{id,role:'user',content:[{type:'text',text:原句}],source:{kind:'plugin:dsh-lysmor-companion'}}` 且 id≠utteranceId。
- A3 「嗯」：零 agent 调用；route=backchannel、action/result=none、ack=null。
- A4 规则 null 句「顺便问一下今天星期几」（digest={task:'任务：把 summary 命令补完'}）：route=work、source=default、level=L1、confidence=0.5、why=规则未命中、action=steer、result=steered、ack 正确；latencyMs 为 number。
- A4b 「等一下，改成 B」：不判 stop、无 cancel、默认 work/L1 steer。
- A5 真 `createEventBus` 路径（非注入假 publish）：3 条 routed + 3 条 admitted 均经 `sanitizePayload` 后入总线/订阅；admitted 保留 `id='u-ev-work'`、`result='steered'`、`turnBefore=7`，以及 started/none；routed 保留 `id/route/confidence/source/level/latencyMs`；事件 blob 不含用户正文；7 个 admission 枚举全部放行；非枚举文本、大小写变体、带空格值、对象值均被丢且 id/turnBefore 保留；`text/content/arguments` 等仍被挡。
- A6 X3 同 utteranceId 二次：第二次 result=duplicate，steer 仅 1 次、stats.duplicates=1；观测到 duplicate 仍返回非空 ack（L-1）。
- A7 X9 两个不同 utteranceId 的「停」：两次都 started、cancel 被调 2 次（无空闲轮幂等，M-3）。
- A8 cancel 同步抛错：result=failed、delivery=failed、ack=「没停下来，只停了播」（不谎称已停）。
- A9 假设宿主 cancel 返回 rejected Promise：admission 仍报 started、ack=「好，停了」，拒绝被 `say.js` 的 `.catch` 吞掉且无 unhandledRejection（未来异步化风险 L-2；当前宿主不触发，见 §6）。
- A10 stop + 真实数组 inbox `{nextStep:[msg],nextTurn:[]}`：cancel 后恰一次 REWAKE followup（文本/role/source/id 正确且 id≠滞留消息 id），`admission.rewoke.rewoke===true`；同 stop 再 `afterStop` → skipped duplicate-stop、followup 仍 1。
- A11 空数组 → rewoke:false 零调用；数字旧桩 `{nextStep:1}` → rewoke:true、followup 1。

**B1/B2/B3. 真 `apply(src/index.js)` 路由 + 窗口状态 + 真 SSE**

- B1 状态码：GET→405 `{ok:false}`；缺 session→400；空白文本→400 `E_ASR_EMPTY`；未绑定→503 `E_NO_BIND`；正常 stop→200 且响应含 `ok/utteranceId/route/admission/ack`，`cancel` 两参 keepInbox；work→200 route=work(L1,rule) steer 消息形状正确且 id≠utteranceId；「嗯」→零 agent 调用、backchannel/none/null ack；规则 null 句→默认 work/L1 source=default steer；同 utteranceId 重发→duplicate 且无新 agent 调用。
- B2：`turn/start` 后 thinking。emit `agent/assistant-stream {frame:{type:'start',attemptId:'a1',turn:1}}` → streaming=true 且 toolRunning=false → `/voice/say` 得 route.level=L2、action=cancelThenFollowup、result=started，且尾部调用为 cancel(两参 keepInbox) + followup(带 source)。emit `session/event tool/call` → workState toolRunning=true → 返回 L1、action=steer、无新 cancel（不升级 L2）。emit `tool/result` → toolRunning=false，streaming 仍 true → 再次 L2 cancelThenFollowup。emit `assistant-stream {frame:{type:'end'}}` → streaming=false → 返回 L1 steer、无 cancel。
- B2 X1 观测：`currentTurn=1`、`admission.expectedTurn=1`、result=steered；路由入参只取 session/text/utteranceId，expectedTurn 恒等于当前轮快照（M-1）。
- B3 真插件 eventBus + 真 `/__lysmor-companion/voice/events` SSE：订阅后调 `/voice/say`，解析 SSE 帧得到 `utterance/admitted`（`u-route-work`: result='steered', turnBefore=1；`u-route-stop`: result='started'；`u-l2-1`: result='started'）与 `utterance/routed`（`u-route-work`: id/route=work/confidence=1/source=rule/level=L1/latencyMs number）；SSE 全文不含用户句子文本与 `"text"`/`"content"` 键。

**B4. 中止写回与并发占位**

- `turn/end(aborted)`（turn 1）→ outbox `sid|turn=1` 恰 1 条，`source='stop'`、user=「中止轮用户」、assistant=「中止轮助手」。重复同 turn/end(aborted) → 仍 1 条（`abortEvents` 计数为 2，只是原始终止事件计数，不重复写盘）。
- `turn/end(interrupted)`（turn 2）→ 恰 1 条 `source='stop'`，user/assistant 正确。
- 先 `agent/turn-stopping`（turn 3）→ 1 条 `source='text'`；再 `turn/end(aborted)` 同 turn → 仍 1 条 `source='text'`。
- 并发：同一 tick 同时发 `agent/turn-stopping({turn:4})` 与 `session/event turn/end(aborted, turn:4)`，`Promise.all` 等待 → outbox 恰 1 条（不是双写）。
- 占位跨挂起：turn 5 在 `session.ownEvents()` 内重入触发 `agent/turn-stopping` 第二次写回（此时第一次已占 `writebackDone` 但尚未 `outbox.append`）→ 第二次在 `writebackSeen` 被挡，最终仍恰 1 条。占位逻辑成立。

**B5. 滞留补唤醒（真实 host 数组形状）**

- `inbox={nextStep:[queuedMsg],nextTurn:[]}` + `turn/end(aborted,5)` → 恰一次 `followup(REWAKE_MESSAGE)`，消息 `{id,role:'user',content:[{type:'text',text:REWAKE_MESSAGE}],source:{kind:'plugin:dsh-lysmor-companion'}}`，id 新于且不等于 `queued-1`；`sayDiag.afterStopCalled=1`、`afterStopSkipped=0`、`stats().rewokes=1`、agent violations=[]。
- 同 turn/end 重复 → followup 仍 1、afterStopCalled 仍 1；直接调 `sayService.afterStop({session,turn:5,inbox:...})` → `{rewoke:false,skipped:'duplicate-stop'}`、followup 仍 1。
- 空数组 inbox（turn 6）→ afterStopCalled=2、无新 followup；形状不符 `{}`（turn 7）→ afterStopSkipped≥1、afterStopCalled 仍 2、无新 followup；数字旧桩 `{nextStep:1,nextTurn:0}`（turn 8）→ afterStopCalled=3、followup=2（兼容）。
- `/voice/say` stop 即时 afterStop + 数组 inbox（turn/start 9）：cancel + REWAKE 一次（followup 累计 3），响应 `admission.rewoke.rewoke===true`；随后同 turn `turn/end(aborted)` → per-stop 闩生效，followup 仍 3。

**B6. `/interrupt`**

- `cancel:false, played_ms:500`：200、`played_ms=500`、`cancelled=false`、`cut=true`、`why='client requested no cancel'`；零 `agent.cancel`；`cache.played[sid]=500`；`lastInterrupt.get(sid).ms=500` 且有 `at`；`/voice/queue?session=...` 返回含 `cut:true` 的项（证明 `cutSpeech` 执行）。
- 默认（无 cancel 字段）, played_ms:600：`cancelled=true`，`cancel` 被调恰 1 次且 `arguments.length===2`、`args=[{kind:'user'},{keepInbox:true}]`、零 violation；played/lastInterrupt 更新为 600。
- 回归：GET `/interrupt`→405；缺 session→400。

**B7. 客户端静态（`src/client.js`）**

- `API.say` 为 `/__lysmor-companion/voice/say`；`deliverText` 先以 POST JSON `{session: sid, text: txt, utteranceId}` 调该路由；HTTP 非 ok、解析失败/`!d.ok`、网络异常/同步异常都走 `fallback`；fallback 重置 `pendingRef.current = txt`、启动/复用 `setInterval(stepDelivery,200)` 并立刻 `stepDelivery()`（pending 不清）；成功 `stopDelivery()` + 清 pending + `markMsg(d.ack || '')`，不写草稿/不 submit。
- barge commit 区域（`startVad..endCall`）：去掉注释后唯一 `reportInterrupt` 调用为 `reportInterrupt(sid, ms, { cancel: false })`，不存在裸 `reportInterrupt(sid, ms)` 或 `cancel:true`；`reportInterrupt` 实现仅在 `opts && opts.cancel === false` 时设 `body.cancel = false`，默认请求体仍无 cancel 字段（兼容旧宿主）。
- `BARGE` 常量 `{minVoiceMs:500,resumeMs:2000,warmupMs:3000,backchannelMs:400}` 与 `src/barge.js` 的 `BARGE_DEFAULTS` 完全一致；既有 `stepDelivery` 的 submit/draft 路径仍存在。

**B8. 漂移**：`src/` 与 `lib/` 24 个文件逐字节相等。

## 6. 变异负控（真做、真跑、逐组恢复并校验 sha256）

脚本 `.out/rev-m1-3/mutate.mjs`；结果 `.out/rev-m1-3/mutation-results.json`、`mutation-output.txt`。每组在变异前后校验基线 sha、`from` 字符串唯一匹配；跑测试后立即从内存备份写回并验证恢复 sha。`lib/` 未改。

| 组 | 变异（文件） | 基线 sha256 → 变异 sha256 | 跑的测试 | 结果（tests/pass/fail） | 变红的用例 | 恢复 sha 校验 |
|---|---|---|---|---|---|---|
| **A（必做 a）** | 去掉 `handleAbortedTurn` 的 `writebackTurn({...source:'stop'})` 调用（`src/index.js`） | `50fc6d12…7257569` → `d5cc8bbaa6b55b1b68b85105d26b932da2f22cf4a070128465051e51817e394c` | `tests/say-wiring.test.mjs` | **9 / 8 / 1** | 「中止轮写回：turn/end(aborted) 补写 outbox source=stop；重复 turn/end 与 turn-stopping 已写过的 turn 均不双写」 | 回 `50fc6d12…` ✅ |
| **B（必做 b）** | `/interrupt` 的 `if (body.cancel === false)` 改为 `if (false && body.cancel === false)`（一律 cancel，`src/index.js`） | `50fc6d12…` → `5b39807abbb91e877a51a7a16c3fe022fb98f8250c7d359c8b8fcae26eb4e98e` | `tests/say-wiring.test.mjs` | **9 / 8 / 1** | 「路由 /voice/say：405/400/503/200；…；/interrupt cancel:false 不 cancel」 | 回 `50fc6d12…` ✅ |
| **C1（必做 c）** | `say.js` 的 `utterance/admitted` 载荷去掉 `id`（保留 result/turnBefore） | `945a78bc…9d6de888` → `2c38b84b96a4caaddf4c927219ebf20dd5e5a37fd605d5799405c478be211b13` | `tests/say-wiring.test.mjs` | **9 / 8 / 1** | 「say.js：事件载荷不含用户正文（utterance/routed + utterance/admitted）」 | 回 `945a78bc…` ✅ |
| **C2（必做 c）** | `say.js` 的 `utterance/admitted` 载荷去掉 `result`（保留 id/turnBefore） | `945a78bc…` → `1484eae05dc44fd940fe95759c04545ad1a5838035ae2e3c2c59c949872b5b60` | `tests/say-wiring.test.mjs` | **9 / 8 / 1** | 同上（事件载荷用例） | 回 `945a78bc…` ✅ |
| **D（附加）** | `events.js` 禁止 `result` 键枚举放行 | `9809fa08…73cf11e32` → `4cfba6a26840fd9657bfe98178c022ebb317953da1d1c01b54b08ce5f41b6119` | `tests/events.test.mjs` | **14 / 13 / 1** | 「payload result 键：只放行 admission 结果枚举（§3.7），任意文本照旧丢弃」 | 回 `9809fa08…` ✅ |
| **E（附加，H-x）** | `admission.js count()` 去掉 `if (Array.isArray(v)) return v.length` | `6e4562c2…ed196df69` → `ecbcda9bfccaa96577dc90a5f534421e6afaac57d953251c267978ce5937b08c` | `tests/admission.test.mjs` + `tests/say-wiring.test.mjs` | **46 / 44 / 2** | 「afterStop：宿主真实 inbox 形状（nextStep/nextTurn 是 readonly UserMessage[]）→ 也必须补一次 followup」；「滞留补唤醒：inbox={nextStep:1} 的 turn/end aborted → followup(REWAKE_MESSAGE) 一次；inbox 空不调；形状不符跳过并计数」 | 回 `6e4562c2…` ✅ |

- 结论：**A/B/C 三组指定变异全部变红，没有测试缺口**；D 证明 events.js 的枚举放行修复是承重断言；E 证明 H-x 的数组 inbox 修复是承重断言。
- 全部恢复后 `FINAL_HASHES_MATCH=true`，`src/` 四文件 sha 回到基线，`lib/` 与 `src/` 漂移 0；恢复后必做子集复跑 **130/130 pass / 0 fail**。
- 过程中 lead 并发改动期间我未做变异；变异前已明确告知 lead 暂停并发改 `src/lib/tests`；没有发生互覆盖。

## 7. 宿主契约核实（独立读 `app.asar` 解出源码）

来源目录：`C:\Users\Administrator\AppData\Local\Temp\dshx`（此前从 `D:\DSH\resources\app.asar` 解出的宿主 TS 源码；本轮只读，未改）。

### 7.1 `agent.cancel(cause, options)` 是否 async / 返回 Promise？是否有「谎称已停」风险

- `agent-loop/src/agent.ts:189-199`：`cancel(cause: AgentCancelCause, options: CancelOptions = {}): void` —— **同步、返回 `void`，不是 async、不返回 Promise**。实现是 `if (!options.keepInbox) this.inbox.clear()`（try）然后 `this.phase.abort.abort(cause)`（finally）。`abort.abort` 同步通知监听者，实际 turn 收敛/结束是异步的，通过后续 `turn/end` 事件体现；因此 admission 把 `cancel` 返回记为 `result:'started'` 与设计 §5.3「cancel 已发出」一致，**当前宿主不存在异步 reject 被误报 started 的现实风险**。
- 当前宿主唯一失败面是 **同步 throw**（如 `inbox.clear()` 持久化异常/监听者同步异常）；`admission.deliver` 的 try/catch 会捕获并返回 `failed`/`delivery:'failed'`，`ackFor` 给「没停下来，只停了播」。探针 A8 实测同步 throw → failed，不谎称已停。
- **潜在风险（L-2，当前不触发）**：`say.js:76-84 callAgent` 对返回 thenable 只挂 `.catch(()=>{})` 吞掉拒绝，`admission` 把「返回了 thenable」当同步成功，于是若未来宿主把 `cancel` 改成 async 且 reject，回执会是 `started`、ack 仍是「好，停了」，但取消并未生效。探针 A9 用 rejected Promise 的假 cancel 复现：`result=started`、`ack='好，停了'`、无 unhandledRejection。建议：`say.js` 对 stop/cancelThenFollowup 的 thenable 做显式处理（等到 settle 再发布 admitted/给 ack；或至少把拒绝映射为 failed/unknown 并补发更正事件），不要静默吞。当前 `cancel(): void` 契约下不阻塞。

### 7.2 `agent.inbox` 是否真有 `nextStep`/`nextTurn` 数字字段（afterStop 判据）

- **没有数字字段 —— 是数组**：`dsh-agent/src/runtime-types.ts:75-79` 的 `Inbox` 接口：`readonly nextTurn: readonly UserMessage[]`、`readonly nextStep: readonly UserMessage[]`；`agent-loop/src/inbox.ts:148-156` 的 `ReactLoopInbox` getter 直接返回 `this.readState().queues['next-turn']` / `['next-step']`（`readonly UserMessage[]`）；`inbox.ts:183-186` 另有 `hasPending: boolean`；全仓宿主用到的是 `.nextStep.length` / `.nextTurn.length` / `.map` / `.find`（如 `api-sess/src/state/controller.ts:218-219`、`api-sess/src/commands.ts:511-512`、`agent-loop/src/agent.ts:378/577`）。`agent.ts:113/149` 的 `this.inbox = new ReactLoopInbox(...)` 就是 `agent.inbox`。
- **修复前**：`admission.count()` 的 `Number([msg]) → NaN → 0`，`index.js okShape` 要求 `typeof === 'number'` → `handleAbortedTurn` 直接 `afterStopSkipped++` 不调 `sayService.afterStop`；`say.js` stop 路径虽然传入 inbox，`afterStop` 也数成 0 → **R-04 滞留补唤醒在真实宿主上永不触发**，是 blocker 级失效。
- **lead 修复后（已独立验证）**：`count()` 增加 `Array.isArray(v) → v.length`；`index.js` 的 `numOrArr` 接受数组或有限数字（保留旧桩兼容）。探针 A10/A11/B5 用真实 `{nextStep:[UserMessage],nextTurn:[]}` 形状验证：`/voice/say` stop 与 `turn/end(aborted)` 两路都补一次 `followup(REWAKE_MESSAGE)`，空数组不调，`{}` 跳过并计数，numeric 兼容；per-stop 闩只补一次；`agent violations=[]`。变异 E 去掉 `Array.isArray` 后 2 条用例红。结论：修复有效，R-04 在真实数组形状下可触发。
- 补唤醒的宿主可行性核对：`agent.send(message, target, wakeup)`（`agent.ts:168-175`）在 `wakingAfterAbort = wakeup && phase.kind !== 'idle' && phase.abort.signal.aborted` 时把目标改成 `'next-turn'` 并入队，`wakeDriver(wakingAfterAbort)` 对非 idle/aborted 阶段把 `phase.wakeRequested = true`（`agent.ts:232-242`）；`kick()` 的 finally（`agent.ts:271-282`）在 phase 回到 idle 时 `if (wakeRequested && this.inbox.hasPending) this.wakeDriver()`。因此 stop 取消 aborted 阶段中补发的 `followup(REWAKE)` 会被 latch 并在 abort 收敛后重放唤醒，原 `next-step` 滞留消息可被下一轮 claim 消费。

### 7.3 `agent.steer/followup/inject` 消息形状是否与 `makeUserMessage` 一致

- `agent-loop/src/agent.ts:168-187`：`steer(input)` → `send(input,'next-step',true)`；`followup(input)` → `send(input,'next-turn',true)`；`inject(input)` → `send(input,'next-step',false)`；`send(message: UserMessage, ...)` 把 message 原样 `this.inbox.splice(resolvedTarget, Infinity, 0, [message])`，不转换。
- `dsh-llm/src/message.ts:164-189`：`MessageBase` 要求 `id: MessageId`、`content: readonly ContentBlock[]`、`source: MessageSource`（必填，注释明说 source required）；`UserMessage extends MessageBase { role: 'user' }`。`makeUserMessage` 产出 `{ id: 新生成字符串, role: 'user', content: [{type:'text', text}], source: { kind: 'plugin:dsh-lysmor-companion' } }` —— 字段齐全，形状一致；`source` 每次新建对象，不与其它消息共享可变引用。
- `inbox.ts:19-21` 的入队 schema 只校验元素是对象且 `id` 为字符串；重复 id 在 `spliceQueue` 抛 `message "<id>" is already pending`（`inbox.ts:52-55`）。admission 每次投递用 `nextId()` 新 id，绝不复用 utteranceId；探针严格假 agent 对全部 steer/inject/followup/REWAKE 消息做四字段+重复 id 校验，零 violation。`source.kind` 与同仓 `deliverToSessions` 既有写法 `'plugin:dsh-lysmor-companion'` 一致（index.js 约 3077 行）。

### 7.4 其他宿主契约核对

- `turn/end` 事件载荷 `{ turn: number; reason: TurnEndReason }`（`dsh-session/src/types.ts`）；`TurnEndReasonMap.aborted:{kind:'aborted';reason:TurnEndCancelCause}`、`interrupted:{kind:'interrupted'}`（`dsh-session/src/types.ts:201-222`）都是合法 kind，index.js 监听 `kind === 'aborted' || kind === 'interrupted'` 能命中；`interrupted` 注释说明是 crash-orphaned 恢复闭轮标记（loop 不 live emit），处理它无害且有利于恢复后补写回。
- `agent.currentTurn()` 仍不存在（前序审查 H-1 已定论）；本卡用 `turn/start` 记账（index.js 约 757 行 `sayService.turnStarted`）并提供 `currentTurn`，但 X1 因传参恒等而不可达（M-1）。

## 8. 问题清单

| ID | 级别 | 问题 | 证据 / 影响 | 建议 |
|---|---|---|---|---|
| M-1 | medium | X1 `expired` 在 `/voice/say` 接线中不可达 | `say.js:198-208` 把同一快照 `turn=currentTurn(session)` 同时作为 `expectedTurn` 和 `currentTurn`（静态数字），`admission` 的 `turn !== expectedTurn` 永不成立；`resolveTurn` 优先取静态 `p.currentTurn`，使注入的 `readCurrentTurn` 在过期重试重判时也被遮蔽。探针 B2 观测 `currentTurn=1, expectedTurn=1, result=steered`；路由不接收 client 的 expectedTurn。影响：ASR 期间轮已结束不会产生 expired/自动重投/统计（`stats.expired*` 恒 0），但保守 steer 仍不会丢指令。 | 在 utterance 开始/ASR 请求时记录 expectedTurn 并随 `/voice/say` 传入（或客户端带 expectedTurn）；`say.js` 传 `currentTurn: () => currentTurn(session)`（函数）让重试读活轮号；补一条 wiring 级 expired 测试。 |
| M-2 | medium | §7.1 M1 回滚开关未实现 | 全仓无 `gate.enabled` / `modelEnabled` / `bargeCancels` 配置键；`/voice/say` 恒启用，客户端 barge `cancel:false` 硬编码。回滚需改代码/回退版本，与设计「开关关回 queue + barge cancel 旧行为」不符。 | 加 `gate.enabled`、`interrupt.bargeCancels` 配置与读取；关闭时 `/voice/say` 走旧 queue/submit 或 404 让客户端回退，barge 恢复旧 cancel；补开关开/关测试。 |
| M-3 | low-medium | X9 两次「停」不同 utteranceId 不去重 | 探针 A7：空闲会话连续两次不同 id 的「停」均 started、cancel 2 次；admission 只按 utteranceId TTL 去重，没有「无活动轮 → duplicate」守卫。 | `/voice/say` stop 分支判断当前无活动 turn（或宿主 phase idle）时返回 duplicate；至少用 turn 状态/短暂 stop 窗去重。 |
| L-1 | low | duplicate/重复投递仍返回非空 ack | 探针 A6：同 id 第二次 `result='duplicate'` 但 `ack='好，记下了'`；`ackFor` 只看 route 不看 result。客户端语音若按 ack 播报会重复一句。 | `ackFor` 对 `duplicate`（以及无动作/失败场景按需）返回 null 或淡出；保持 stop 失败文案正确。 |
| L-2 | low（潜在） | 未来异步 cancel reject 会谎称已停 | 当前宿主 `cancel(): void` 同步，无现实风险；探针 A9：若 cancel 返回 rejected Promise，`say.js` `.catch` 吞掉且 admission 返回 started/ack「好，停了」。 | `say.js`/admission 检测 thenable：异步取消要等 settle 再定 result/ack，或把 reject 映射 failed/unknown 并补发更正事件；至少不要把拒绝静默吞掉。 |
| L-3 | low | `RouteResult.source='default'` 不在 §3.4 枚举 `'rule'|'model'|'fallback'` | `say.js:187` 与探针 A4/B1 输出 `source='default'`；设计 §3.4 写的枚举没有 default。类型/消费方若按封闭枚举校验会不认。 | 设计文档把 `'default'` 补进枚举，或实现改用 `'fallback'` 并同步测试/客户端。 |
| L-4 | low | events.js 的 `result` 放行是全局值白名单，不按事件类型限定 | `events.js:41-43` 对任意事件 payload 的 `result` 键都按值枚举放行；当前只放行固定枚举词，无正文泄漏，非枚举正文仍丢弃。 | 如担心未来事件把 `result:'started'` 误当工具结果透传，可限制为 `type==='utterance/admitted'` 或只在已知信封类型放行；至少保留当前单测。 |
| L-5 | low | 无 turn 时 afterStop 退化为 per-admission `singleton` 闩 | `admission.stopKey` 在 turn 缺失时返回 `singleton`；say.js 的 admission 按会话分实例，比进程级好，但若某会话漏收 `turn/start`，该会话后续无 turn 的 stop 都被 `duplicate-stop` 挡掉补唤醒。 | 确保 turn/start 必记或有兜底用会话最新轮/序号作 key；加漏 turn 场景测试。 |
| L-6 | low / 范围外 | note 路由未接 call-note 记忆持久化 | M1-3 只 `inject`，ack 文案承诺「通话完写进记忆」；`call-note` 属设计 §5.7/M4。 | 在 M4 完成前避免承诺已持久化，或提前接 `/api/call-note`。 |
| L-7 | low / 设计落点 | 无单独 `turn/interrupt-policy.js` | §5.3 落点列了 `turn/interrupt-policy.js`；实际三档决策分布在 gate/admission，barge 由客户端 `reportInterrupt` + 服务端 `/interrupt` cancel 标志实现。 | 若后续多个入口消费三档策略，再抽独立模块；当前行为正确。 |

无 blocker / high。

## 9. 未覆盖与建议

- **未跑真实宿主/真音视频端到端**：所有路由探针基于 `makeFakeCtx` + 严格假 agent；未启动真实 DSH 会话跑 S-10..S-16 的完整语音链路（TTS/ASR/播放/真实 abort 时序、真实 `agent/assistant-stream` 帧节奏）。建议在真实宿主用真实 session 做一次 S-11/S-12/S-13/S-14/S-16 手工或自动化回放。
- **S-10（talk/T）**：T 与模型分类层是 M3；本卡规则层不判 talk，规则 null 一律默认 work。S-10 的「W 不中断、W 上下文无这句」需 M3 的 T 通道，未覆盖。
- **S-15 排序/300ms 语义合并**：只验证同 utteranceId 去重与消息顺序的机制未端到端验证 300ms 内不同 utterance 的落序。
- **expired（X1）**：接线层不可达（M-1），没有可执行的接线级 expired 探针；admission 模块内 expired/重试由 `admission.test.mjs` 覆盖。
- **客户端运行时行为**：按任务要求只做静态断言（deliverText/barge/reportInterrupt/常量），未在浏览器中真发请求/真播音频验证 fallback、cut 队列与 barge 停顿听感。
- **note 持久化与回滚开关**：见 L-6 / M-2，建议后续卡补齐。

## 10. 过程与产物

- 未改 `src/`、`tests/`、`docs/`（除本报告 `docs/review/m1-3-wiring.md`）；未改 `lib/`；未提交 git。
- 临时产物（均在 `.out/rev-m1-3/`，不属源码）：
  - `probe.mjs`、`probe-output.txt`（独立契约探针，80 checks）
  - `mutate.mjs`、`mutation-results.json`、`mutation-output.txt`（变异负控 6 组：A/B/C1/C2/D/E）
  - `index.js.bak`、`say.js.bak`、`events.js.bak`、`admission.js.bak`（变异前备份，恢复后与基线 sha 一致；可删除）
- 并发披露：本轮审查期间主控在 14:54:49–14:55:37 修改了 `admission.js`/`index.js`/两份测试并重建 `lib`；我在 14:56 之后重新读取、重跑全部基线，最终证据只对 §1 所列 sha 生效。期间我抓到一次 `admission.js` 的瞬时 mutant 状态（文件注释含 `// mutant`、admission 测试 36/37），发生在主控变异/恢复窗口，未作为结论；恢复后所有探针/测试/漂移均基于最终稳定态。
