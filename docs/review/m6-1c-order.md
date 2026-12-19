# M6-1c 复审报告：M6-1 第二轮返工（N-1 / N-2 / N-3 / N-4 / N-5）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查人：rev-m6-1c（只读复审；独立探针 + 变异负控）
- 审查时间：2026-12-18（Asia/Shanghai）
- 仓库：`D:/DSH-PLUGIN/Lysmor`（HEAD `e3fbf8a5cc02c15ab867f9a15f3f6bfe0d2a047e`；本轮改动均在工作树，未提交）
- 上轮报告：`docs/review/m6-1b-order.md`（needs_revision：N-1 / N-3 为 medium，N-2 low，N-4 取舍待文档化，N-5 low；M-3 由 lead 统一重建 lib）
- 本轮审查对象（实际工作树；审查开始/结束 hash 一致）：
  - `dsh-plugin/lysmor-companion/src/turn/say.js`：919 行（Get-Content 计），sha256 `7f247b27645617b60d74a1ccb2e57706f02b07b11e240d0f52a7c8333e5ef5c4`
  - `src/turn/admission.js`：626 行，sha256 `6963ac2c8e2c4556f77f1371e0e670c9cb27e0d4384749cf6de6347681ebfab1`
  - `src/client.js`：4630 行，sha256 `a35a30ad2e85005c35c8532f322353e3b06dbb2de69d1079539282cecc7de9af`
  - `src/index.js`：5637 行，sha256 `15b5cdbeb4c370fe69cf263d03593b1c028e93edd51309d90805beb9fda47317`
  - `src/config.js`：690 行，sha256 `19de3545dbad16702d0bf6380c152419715d56323ab76bb31e1f0317526c2050`
  - `tests/interjection-order.test.mjs`：1331 行，36 例，sha256 `5568950f1777c05779fa2c706d27548f0f97f77f17e7b5d170a983f1a2e2b87d`
  - `tests/speech-wiring.test.mjs`：1207 行，sha256 `73c37429ec40751da56e509ffeb1a79b95892b9cddb1797817ead105fd9561b9`（已含 lead 的嵌套 cleanup 顺序修复；全量 847 pass / 1 skip 验证）
- 说明：任务书标注行数为 say.js 861 / admission.js 568 / client.js 4576；当前工作树实际为 919 / 626 / 4630 行（与上轮 872/576 相比均有新增，应为任务书沿用较早快照）。本报告以当前工作树实际文件与 hash 为准；整个审查期间这些文件 hash 未变化。
- 约束遵守：未改 `src/`、`tests/`、其他 `docs/`；仅新增本报告；未提交 git；探针与变异均在 `%TEMP%` 下独立副本/脚本完成，仓库源文件未被触碰。

## 1. 结论

**pass**

- N-1 / N-2 / N-3 / N-4 / N-5 五项返工要求全部通过代码核对、独立探针（假时钟直调 + 客户端 VM + harness 真 apply/真 TCP HTTP）与变异负控。
  - **N-1 关闭**：worklet 与 MediaRecorder 两路径均把 seq 取号移到真正交付前（空文本 / dropped / 失败 / tracker 拒绝不占号）；并发/乱序返回按交付顺序自增且旧响应被 tracker 拒绝不耗号；客户端 VM 产出 seq 1、2 后真 HTTP 两次均 <150ms（3 轮：36.02/5.47、23.64/5.34、22.59/5.02 ms）。
  - **N-2 关闭**：`seqLast` 改为只增（`Math.max` 语义），`processSeqEntryLocked` 对 `seq <= seqLast` 走 stale-seq（none/outOfOrder，零 agent，不改 seqLast）；drain 先摘过期低 seq；`flushOldSeqPendingLocked` 复用；独立探针 seq3(1000,due1300)→seq2(1200,due1500) 得到 seq2 none/outOfOrder、seqLast 保持 3、seq4 立即 steered、顺序 `['C','D']`。
  - **N-3 关闭**：admission 新增 `dispose()` / `retryTimers` / disposed 守卫；say.js `dispose()` 取消 t0/seq 定时器并调用全部 admission.dispose；disposed 后 `callAgent` 抛错、`afterStop` 返回 `{rewoke:false}`、后续 `say` 返回 `E_DISPOSED`。假时钟直调与 sayService 集成、index `ctx` 卸载路径（真实 200ms 定时器 + 350ms 观察）均零 agent、无活动定时器；正常未 dispose 的 200ms 重投仍投进首次过期轮。去掉定时器取消或去掉 say.dispose→admission.dispose 的变异均使 N-3 用例变红。
  - **N-4 关闭（文档化取舍）**：say.js 头注释 L63-65 明确「单会话单活跃 epoch；多标签页/跨页交替说话时非最近活跃页签后续消息按 stale-seq 丢弃，直到刷新生成新 epoch；若需多页并发须按 (session, epoch) 隔离并另行规定跨 epoch 顺序（本期不做）」。行为测试与独立探针一致：e1 seq1 steered、e2 seq1 steered、e1 seq2 → none/outOfOrder/why stale-seq/ack late、零 agent。该取舍在「每会话单活跃页面」前提下可接受；若产品预期多标签页并发使用，需在用户文档/UI 明示，否则后续另立需求按 epoch 隔离。
  - **N-5 关闭（按要求）**：`retiredEpochs` 改为 Map，上限 256，头注释 L66-67 记录极端残留；40 次 epoch 切换后旧 e1 迟到仍 none/stale-seq（探针 + 测试均通过）。残留：第 258 次切换后 e1 被淘汰，迟到 e1 seq1 会被当新 epoch 切回并 steered（探针实测 newAgentCalls=1）——属头注释已声明的有界内存极端残留，低风险可接受；另注：实现是「按退休时间淘汰」的 Map 插入序 FIFO（stale 命中不刷新），称 LRU 略不精确，不影响行为/上限。
- **M-3 仍未关闭（留给 lead，交付前必须门禁）**：当前 `src/` 与 `lib/` 各 39 文件，32 一致、**7 个不一致**：`client.js`、`config.js`、`index.js`、`turn/admission.js`、`turn/progress.js`、`turn/say.js`、`turn/vis.js`。`lib/turn/say.js` 仅 296 行、无 `handleSeqSay`/无 `dispose`；`lib/turn/admission.js` 无 `dispose`；`lib/client.js` 不含 `M6-1b N-1` 修复（仍为 ASR 前取号旧逻辑）。测试均 import `src/`，所以源码复审通过不代表打包产物已含修复。交付前须 `node build.mjs` 并核对 39 文件逐字节一致。
- 本轮发现的新问题均为 **low/观察级残留**（不影响 N-1..N-5 关闭）：① expired stop 经 admission 重投成功 cancel 时，say.js 层不调用 `afterStop`（rewoke 依赖 index 的 turn/end(aborted) 事件路径，直调探针 rewokes=0、inbox 滞留）；② 在途 `say` 与 `dispose` 竞态时仍 resolve `ok:true` 且 ack「好，记下了」，admission 为 failed/none(disposed)，零 agent；③ MediaRecorder 路径对空白串未先 trim（当前服务端 `parseAsrResponse` 已 trim 且空串抛错，真实链路不可达）；④ deliverText 在 `/voice/say` 传输失败回退草稿时已消耗 seq，下次成功交付会出现一次缺口等待。详见 §7。

## 2. 测试结果

| 运行 | tests | pass | fail | skipped | 退出码 | 耗时 | 说明 |
|---|---:|---:|---:|---:|---:|---:|---|
| 指定 10 文件子集（任务书命令原样） | 176 | 176 | 0 | 0 | 0 | 1136.2ms | interjection-order / say-wiring / admission / config / m5-wiring / playback-client / voice-client / barge / runtime-apply / interrupt-note |
| 全量 `node --test tests/` | 848 | 847 | 0 | 1 | 0 | 51353.4ms | 与 lead 预期一致；含 speech-wiring 修复，无 fetch stub 失败 |
| `tests/interjection-order.test.mjs` 单跑 | 36 | 36 | 0 | 0 | 0 | 671.8ms | 36 例全绿（含 N-1/N-2/N-3/N-4/N-5 新回归） |
| `tests/admission.test.mjs` 单跑 | 37 | 37 | 0 | 0 | 0 | — | 既有 37 例全绿，默认行为保持 |
| `tests/config.test.mjs` 单跑 | 12 | 12 | 0 | 0 | 0 | — | 含 L-2 严格归一用例 |

- 说明：全量命令为 plain `node --test tests/`（未加 `--test-concurrency=1`），一次通过；1 skip 为既有 bridge 真服务不可达用例。

## 3. 改动核对（逐项对照任务书）

工作树相对 HEAD 的 diff 包含第一轮 + 第二轮全部 M6-1 改动（第一轮未提交，无单独提交可 diff）；以下按上轮问题定位逐行核对当前文件与 `git diff`。

### 3.1 N-1（client.js）

- 页面级 `PAGE_EPOCH` / `PAGE_FINAL_SEQ` / `nextPageFinalSeq()`：client.js L58-60。
- worklet `sendFinal`（L691-729）：L710 `!res || !res.ok` 直接 return；L716 `res.dropped` return；L717-718 `tracker.accept(acceptedRid)` 拒绝 return；L719-720 先 `trim()` 且仅 `t` 非空才进入 L722 `var seq = nextFinalSeq()` → L723 `deliverText(t, turnBefore, {t0, utteranceId:'u-'+epoch+'-'+acceptedRid, seq, epoch})`。空文本、纯空白、dropped、error、tracker 拒绝均不取号。并发/乱序：取号发生在各请求 `.then` 真正交付时（同步顺序），tracker.accept 水位只接受更新 requestId；旧响应被拒后不取号、不交付，因此 seq 严格等于交付顺序 1,2,...。
- MediaRecorder `startRecorder`（L3963-3997）：L3988-3989 检查 `r && r.ok && r.text`，不通过只 markMsg 返回；L3991 `var seq = nextPageFinalSeq()` 在确认有效文本后、L3992 `deliverText(...)` 前；epoch 取页面 `PAGE_EPOCH`；utteranceId 为 `u-<epoch>-<r.requestId||mrRid>`。注意点见 §7 O-3（空白串未 trim；当前服务端已 trim）。
- `deliverText`（L3917-3961）：meta.utteranceId 优先；`isNum(meta.seq)` 才放 body；`meta.epoch` trim 后非空才放；fetch 失败回退草稿（O-4 残留）。

### 3.2 N-3（admission.js + say.js + index.js）

- admission.js：`retryTimers = new Map()` + `disposed`（L225-228）；`call()` disposed 抛错（L260）；`handleExpired` 在 scheduler 前登记 token/rec，回调先查 `if (disposed) return`（L450-458），scheduler 返回后若已 disposed 再取消并清理（L462-466），调度抛错清理（L467-471）；`retryExpired` disposed 返回 expired（L479-482）；`innerAdmit` disposed 返回 `{result:'none', delivery:'none', why:'disposed'}`（L505-507）；`afterStop` disposed 返回 `{rewoke:false}`（L581）；`dispose()` 幂等、遍历 retryTimers 调 `cancelSchedule(rec.handle)`（缺省回退 `rec.handle.cancel`）并清空（L607-618）；返回对象含 dispose（L625）。
- say.js：`cancelSchedule` 缺省 clearTimeout / 可注入（L139-143）；`callAgent` 开头 `if (disposed) throw new Error('say: disposed')`（L174-176）；`afterStop` disposed 返回 `{rewoke:false}`（L268）；`scheduleSeqDrain`/`scheduleSeqTimer` disposed 守卫（L446/L455）；`handleSeqSay` 锁任务首行 disposed 返回 E_DISPOSED（L604）；`say()` 入口 disposed 返回 E_DISPOSED（L875）；`dispose()`（L893-916）置 disposed、清 `st.timers`/`st.pending`（resolve E_DISPOSED）、清 `st.seqTimers`/`st.seqPending`（resolve E_DISPOSED）、遍历 `admissions.values()` 调 `a.dispose()`。
- index.js：`ctx.effect` 卸载 disposer 调 `ownSayService.dispose()`（L5308-5314）；`/voice/say` 透传 seq/epoch（L4700-4710）。

### 3.3 N-2（say.js）

- `processSeqEntryLocked`（L510-536）：入口 `if (entry.seq <= st.seqLast)` 走 `processSay(..., {mode:'seq', pending:false, seqStale:true})` 并直接返回（不投递、不改 seqLast）；正常路径结束后 `if (entry.seq > st.seqLast) st.seqLast = entry.seq`（只增不减）。
- `drainSeqLocked`（L538-572）：每轮先收集 `s <= st.seqLast` 的 staleSeqs 按升序摘除并走 stale 收口（resolve 原 resolver），再取 `nextExpected=seqLast+1` 或「已到期中 seq 最小」的条目；结尾 `scheduleSeqTimer`。
- `flushOldSeqPendingLocked`（L574-582）：取消 seq 定时器、按 seq 升序逐个 `processSeqEntryLocked`（过期低 seq 同样 stale 收口）后清空；被 `switchSeqEpochLocked`（L584-597）复用。
- 其他：handleSeqSay 对 `seq <= seqLast` 直接 stale（L616-620）；同 seq pending 已存在且 utteranceId 不同 → 直接 stale 收口（L643-649）。

### 3.4 N-5 / N-4（say.js）

- `MAX_RETIRED_EPOCHS = 256`（L105）；state `retiredEpochs: new Map()`（L232）；`switchSeqEpochLocked` 将旧 epoch `delete` 后 `set` 到 Map 末尾，超 256 删最旧 key（L588-591）；`handleSeqSay` 检查 `st.retiredEpochs.has(epoch)` → stale-seq（L609-612）。
- 头注释 L57-67 覆盖 N-1..N-5；N-4 单活跃 epoch 取舍见 L63-65；N-5 上限与淘汰残留见 L66-67。

### 3.5 测试与 config

- `tests/interjection-order.test.mjs` 36 例：新增 N1（L1147-1220，worklet VM 三次不交付 final + 两正常 final seq 1/2 + 真 HTTP <150ms）、N-2（L1222-1249）、N-3（L1251-1298，admission 直调 + sayService + 正常重投）、N-4（L1300-1314）、N-5（L1316-1331，40 次切换）；既有 dispose 接线（L1040-1061）、H1-7 真 HTTP（L1009-1038）保留。
- `config.js` 未在本轮改动（sha 与上轮一致）；严格归一 L212-224 仍在；`DEFAULTS.gate.reorderWindowMs=300`。
- `tests/speech-wiring.test.mjs` 已含 lead 的 135 行新增修复；全量无 fetch stub 红。

## 4. 关闭表

| 编号 | 上轮问题 | 本轮独立证据 | 判定 |
|---|---|---|---|
| **N-1** | 客户端在 ASR 结果前消耗 seq，空/dropped/失败 final 致下一句等满 300ms | 源码核对 worklet L697-723 / MediaRecorder L3982-3992 均在交付前取号；客户端 VM 探针（23/23）：worklet 连续 4 次不交付（空、纯空白、dropped、ok:false 504）后两句正常 final seq=1/2、epoch 稳定、utteranceId 不同且为 `u-<epoch>-<rid>`；MediaRecorder 空/dropped/error 后两句 seq=1/2；并发乱序（req2 先返回接受、req1 旧响应被 tracker 拒绝）交付顺序 B(seq1)→C(seq2)，旧响应不耗号；顺序返回 seq 1/2；真 apply + 真 TCP HTTP（3 轮）seq1/seq2 均 200 steered，耗时 36.02/5.47、23.64/5.34、22.59/5.02 ms，全部 <150ms；变异 a（取号退回 ASR 前）使 N1 用例（#32）与源码用例（#15）变红 | **关闭**（O-3/O-4 为 low 残留） |
| **N-2** | 缺口乱序超时 flush 后 seqLast 回退、3→2→4 乱序与后续再等 300ms | 假时钟探针：seq3(1000,due1300)、seq2(1200,due1500) → 1300 前零 agent/1 定时器；1300 时 seq3 先 steered「用 C」，seq2 立即 stale（result none、outOfOrder true、why stale-seq、ack late、零 agent）；seqLast 仍 3（seq4 于 1600 立即 steered 无等待、pendingCount 0）；最终顺序 `['用 C','用 D']`；测试 N-2 通过 | **关闭** |
| **N-3** | dispose 未取消 admission expired 重投定时器，卸载后仍 steer 旧 agent | admission 直调：expired 排 1 个 200ms 定时器 → dispose 后 pendingCount=0 → 推进 2500 零 agent、admitted=0、admit 返回 none/none、afterStop rewoke=false；无 cancelSchedule 时 disposed 守卫仍零 agent；sayService：expired 定时器 1→dispose→0，推进 2400 零 agent、stats admitted=0、后续 say E_DISPOSED、afterStop false；正常路径 2199 零 agent / 2200 steer 一次「旧轮 A」、admitted=1；turn 变化时重投零 agent；index ctx 卸载路径（harness 真 apply）：expired 后 dispose，pending say 得 E_DISPOSED，真实等待 350ms 后 agentCalls=0、stats admitted=0/expiredRetries=0、say 后 E_DISPOSED、afterStop false；变异 b1（admission.dispose 去掉定时器取消）与 b2（say.dispose 不调 admission.dispose）均使 N-3 用例（#34）变红 | **关闭** |
| **N-4** | 单活跃 epoch 取舍需产品确认/文档化 | say.js 头注释 L63-65 明确单会话单活跃 epoch 取舍、旧页签 stale-seq 丢弃行为与「本期不做多页并发」边界；探针/测试：e1 seq1 steered、e2 seq1 steered、e1 seq2 none/outOfOrder/stale-seq、零新 agent；可接受性：单活跃页面前提下合理，建议产品/用户文档同步说明（见 §7） | **关闭（文档化取舍）** |
| **N-5** | retiredEpochs 上限 32，极端复活 | Map 上限 256 + 头注释 L66-67；40 次 epoch 切换后旧 e1 seq1 迟到 → none/outOfOrder/stale-seq、零新 agent（测试 + 探针通过）；探针加测 258 次切换后 e1 被淘汰、迟到 e1 seq1 被当新 epoch 切回并 steered（newAgentCalls=1），与头注释声明的极端残留一致；判定为可接受低风险残留（另注 FIFO 非访问 LRU 的命名精度） | **关闭（含已文档化 low 残留）** |
| **M-3** | lib 未重建 | src/lib 各 39 文件，32 一致、7 不一致（client/config/index/turn admission/turn progress/turn say/turn vis）；lib/turn/say.js 296 行无 handleSeqSay/dispose；lib/turn/admission.js 无 dispose；lib/client.js 无 M6-1b N-1 修复 | **未关闭（lead 交付前必须 build + 39 文件逐字节核验）** |

## 5. 独立探针结果

脚本位于 `C:/Users/Administrator/AppData/Local/Temp/rev-m6-1c-probes/`（`probe-say.mjs`、`probe-client.mjs`、`probe-http.mjs`、`probe-interaction.mjs`、`m3-check.mjs`），未写入仓库。

### 5.1 假时钟直调 say/admission（probe-say.mjs：88 checks / 0 fail）

- **N-3 admission 直调（11 checks）**：expired 排 1 定时器；dispose 后 pendingCount=0；推进 2500 零 agent、admitted=0；dispose 后 admit → result none + delivery none、零 agent；afterStop → rewoke:false、零 agent；无 cancelSchedule 场景：手动触发已排定时器，disposed 守卫使回调直接返回，零 agent。
- **N-3 sayService（12 checks）**：expired → 1 定时器；dispose → 0；推进 2400 零 agent、admitted=0；后续 say `{ok:false,error:'E_DISPOSED'}`；afterStop rewoke=false 零 agent；正常路径 200ms 后 steer 一次「旧轮 A」、admitted=1；重投前轮翻到 3 时零 agent。
- **N-2（10 checks）**：见关闭表；1300 时 seq2 已 stale 收口且 pendingCount=0；seq4 于 1600 零等待 steered；最终顺序 `['用 C','用 D']`。
- **N-5（3 checks + 1 观察）**：40 次 epoch 切换全部 steered；旧 e1 迟到 none/outOfOrder/why stale-seq、零新 agent。观察：258 次切换后旧 x1 seq1 被 steered、newAgentCalls=1（已文档化残留）。
- **回归 H-1（7 checks）**：seq1 立即 steered、0 定时器、clock 未推进；seq2 先到（pending 1 定时器、零 agent）→ seq1 于 1100 补齐 → 顺序 A,B 且不等到 1300、pendingCount=0；刷新 epoch：e1 seq1 与 e2 seq1 均 steered、e1 seq2 late → none/outOfOrder/stale-seq。
- **回归 M-1（4 checks）**：t0=1e15 封顶到 arrival+300（1300 前零 agent、1300 steered）；后续 t0=1100 于 1350 到达等窗到 1400 后 steered 且不误判迟到；t0=-50 零等待 steered。
- **回归 M-2（7 checks）**：turn2 下 turnBefore=1 首次 expired、零 agent、1 定时器；2199 仍零 agent；2200 steer 一次；轮变 3 后重投零 agent，stats expired=2/admitted=0。
- **回归 M-4（6 checks）**：B(t0=1300) 先投递；迟到 stop(t0=1000) → none/outOfOrder/why out-of-order、ack late、零 cancel、事件照发且不含正文「停」。
- **回归 §3.7（6 checks）**：routed/admitted 事件已发布、payload 无 `text` 键、JSON 不含正文；routed 含 id/route/confidence/source/latencyMs；admitted 含 id/result=steered/route；result ∈ RESULTS。
- **回归 config 归一（23 checks）**：'0'→0、'100'→100、' 150 '→150、-5/' -5'/true/'   '/''/2001/'12px'/null/NaN/Infinity/[]/{}→300、150.6→151、0.4→0、2000/' 2000 '→2000、'300'→300；DEFAULTS=300；migrateConfig({})→300。

### 5.2 客户端 VM（probe-client.mjs：23 checks / 0 fail + 1 观察）

- worklet 引擎切片（纯逻辑 + 引擎）在独立 VM 运行：4 次不交付 final（空、纯空白、dropped、ok:false 504）零交付；随后两句正常 final 交付 seq 1、2、epoch 相同非空、utteranceId 为 `u-<epoch>-<requestId>` 且互异、文本正确。
- 并发乱序：req asr-1/asr-2 同时在途；先 resolve asr-2「并发 B」→ 交付 seq1；后 resolve asr-1「并发 A」→ tracker.accept(asr-1) 拒绝，不交付不耗号；再发 asr-3「并发 C」→ seq2。交付顺序即 seq 顺序。
- 并发顺序返回：asr-1→A 交付 seq1，asr-2→B 交付 seq2。
- MediaRecorder 切片 VM：空文本/dropped/error 三次零交付（ASR 仍被调用 3 次）；两句有效文本交付 seq 1、2、epoch `eprobe-mr`、utteranceId `u-eprobe-mr-*` 互异。
- 观察：MediaRecorder 收到 `{ok:true,text:'   '}` 时因只做 truthiness 检查，消耗 seq=3 并调用 deliverText('')（见 §7 O-3；当前服务端 parseAsrResponse 已 trim 且空文本抛错，真实链路不可达）。

### 5.3 harness 真 apply + 真 TCP HTTP + index 卸载（probe-http.mjs：16 checks / 0 fail，3 轮）

- 用 `makeFakeCtx` + 真实 `apply(src/index.js)` 注册路由，再用 Node `http.createServer` 把真实 `/__lysmor-companion/voice/say` handler 挂到本地 TCP 端口，用真实 `fetch` 发两次 POST（同 epoch，seq=1/2，t0=Date.now()，utteranceId `u-<epoch>-asr-1/2`）：
  - 3 轮均 status 200、admission.result=steered、steer 顺序为「继续 deploy 第一句」→「继续 deploy 第二句」；耗时：第 1 轮 36.02 / 5.47 ms，第 2 轮 23.64 / 5.34 ms，第 3 轮 22.59 / 5.02 ms，全部 <150ms。
- index 卸载路径（真实定时器）：`turnStarted(2)` 后 `say({turnBefore:1})` → expired（stats.expired=1）；挂起一条 t0 say；调用 `h.dispose()`（触发 `ctx.effect` disposer → `ownSayService.dispose()`）→ 挂起 say 得 `{ok:false,error:'E_DISPOSED'}`；真实等待 350ms 后 `agent.calls.length===0`、stats admitted=0 / expiredRetries=0（200ms 重投被取消，未触发）；后续 `say` 返回 E_DISPOSED；`afterStop` 返回 rewoke=false 且零 agent。

### 5.4 交互观察（probe-interaction.mjs）

- **expired stop 重投与 afterStop/rewoken**：turn2 下 `say({text:'停', turnBefore:1})`（gate 判 stop，agent.inbox={nextStep:1}）→ 首次 result=expired、ack「好，停了」、零调用、1 个 200ms 定时器；推进 2200 → 只调用 `cancel` 一次，`followup` 0 次、stats.rewokes=0、inbox.nextStep 仍为 1。对照：当前轮即时 stop（turnBefore=2）→ result=started、calls=[cancel, followup]、rewokes=1。说明 say.js 的 afterStop 补唤醒只在首次 admission 结果为 started 时触发，重投成功 cancel 不会回调 say.js；生产环境依赖 index.js `handleAbortedTurn`（L2671-2707）在 turn/end(aborted) 事件里再调 `sayService.afterStop`，若宿主 cancel 不产生该事件或单独使用 sayService，则滞留 inbox 不会被唤醒。另：首次 expired 的 stop 回执即为「好，停了」而 cancel 尚未发出（ackFor 只把 failed 当失败）。
- **在途 say 与 dispose 竞态**：gate 分类挂起时调用 dispose，再放行分类 → 无既有 admission 的会话：`{ok:true, ack:'好，记下了', admission:{result:'failed', delivery:'failed', error:{message:'say: disposed'}}}`、agentCalls=0（新 admission 在 dispose 后被创建，callAgent 守卫拦截）；已有 admission 被 dispose 的会话：`{ok:true, ack:'好，记下了', admission:{result:'none', delivery:'none', why:'disposed'}}`、agentCalls 仅此前正常一句。零 agent 安全要求满足，但回执 ok/ack 不诚实；且前者可能在 dispose 后新排一个 200ms admission 重试定时器（回调经 callAgent 抛错，零 agent，但定时器未随 dispose 取消）。

## 6. 变异负控记录（隔离副本真做并恢复）

方式：复制 `dsh-plugin/lysmor-companion` 到 `%TEMP%/rev-m6-1c-mut/companion`；脚本 `mutate-run.mjs` 逐组替换副本文件、记录变异后 sha256、运行 `node --test tests/interjection-order.test.mjs`、恢复原文件并校验 sha 与仓库基线一致、确认仓库源文件未被触碰；全部结束后副本基线重跑 36/36。

基线：`client.js a35a30ad…`、`admission.js 6963ac2c…`、`say.js 7f247b27…`；副本基线 36 tests / 36 pass / 0 fail，exit 0。

| 组 | 变异 | 变异后 sha256 | 结果 | 变红用例 | 恢复 |
|---|---|---|---|---|---|
| a（N-1） | client.js：worklet `sendFinal` 在 `var rid = tracker.next()` 后立即 `var consumedSeq = nextFinalSeq()`（ASR 请求前取号，交付处改用 `consumedSeq`）；MediaRecorder `onstop` 在 ASR 前 `var consumedSeq = nextPageFinalSeq()`，交付处改用 `consumedSeq` | `60cd8a855ac49e274adab0b29096f27ded69070222d2b76588fc1879f0e2e24f` | exit 1；36 tests / 34 pass / **2 fail** / 0 skip | **#32 N1 客户端 seq 只在交付时消耗…**（必须红）；#15 客户端源码 sendFinal/MediaRecorder 取号断言（源码位置变化同时红） | 恢复 `a35a30ad…` matchesBaseline=true |
| b1（N-3） | admission.js：`dispose()` 去掉遍历 retryTimers 取消 `cancelSchedule(rec.handle)` 的循环（保留 disposed 守卫与 clear） | `ff0c1dc56f353995c79015877a7c2f729090029a6cb69e3c46ff568a8d7ed193` | exit 1；36 tests / 35 pass / **1 fail** / 0 skip | **#34 N-3 dispose 取消 admission expired 重投定时器…**（pendingCount 断言红） | 恢复 `6963ac2c…` matchesBaseline=true |
| b2（N-3） | say.js：`dispose()` 去掉遍历 admissions 调 `a.dispose()` 的循环 | `0b2a9d7514621c55faf553c8b479d7dd6d378e1739d7ed857f6bbc08384185c6` | exit 1；36 tests / 35 pass / **1 fail** / 0 skip | **#34 N-3 dispose 取消 admission expired 重投定时器…**（sayService 集成：定时器未取消 + 推进后 steer 旧 agent） | 恢复 `7f247b27…` matchesBaseline=true |

- `REPO_UNTOUCHED true`：审查前后仓库三文件 sha 完全一致；恢复后副本重跑 36/36、exit 0。两组（a、b；b 额外拆 b1/b2 两个子变异）均真实变红并恢复。

## 7. 新问题 / 残留与建议

### O-1（low，交互观察）：expired stop 经 admission 重投成功 cancel 时，say.js 不调用 afterStop，rewoke 依赖宿主 turn/end(aborted) 路径
- 位置：`src/turn/say.js` L826-836（仅 `adm.result === 'started'` 时调 afterStop）；`src/turn/admission.js` L453-457 retryExpired 只返回/投递，无回调给调用方；`src/index.js` L2671-2707 handleAbortedTurn 在 turn/end(aborted) 事件补调 afterStop。
- 证据：§5.4 探针：expired stop 重投后 calls=[cancel]、rewokes=0、inbox.nextStep 仍 1；即时 stop 为 [cancel, followup]、rewokes=1。另首次 expired stop 的回执已说「好，停了」（cancel 200ms 后才发生）。
- 影响：真实宿主若在 cancel 后发出 turn/end(aborted)，index 的 handleAbortedTurn 会补唤醒，风险被覆盖；若事件缺失/被 abortHandled 去重/直调 sayService，则 X2 滞留补唤醒漏一次。建议后续在 admission 重投成功（或 say.js 侧在 retry 定时器回调）补一次 afterStop 检查，或让 stop 首次 expired 的 ack 不冒充已停；非本轮 N-3 范围，不阻塞。

### O-2（low，dispose 边界）：在途 say 与 dispose 竞态返回 ok:true + 成功类 ack，实际 admission failed/none(disposed)
- 位置：`say.js` L174-176 callAgent 抛错、L805-817 admission.admit、L856-863 返回 ok:true/ackFor；`say()` 入口 disposed 检查只拦新调用（L875）；`admissionFor` 未检查 disposed，可能在 dispose 后新建 admission 并排 200ms 重试定时器。
- 证据：§5.4 探针：`{ok:true, ack:'好，记下了', admission:{result:'failed', delivery:'failed', error:'say: disposed'}}`（无既有 admission）或 `result:'none', why:'disposed'`（既有 admission 已 dispose）；agentCalls=0。零 agent 与「后续 say 返回 E_DISPOSED」均满足。
- 建议：processSay 在返回前检查 disposed 或 admission.why==='disposed' 时返回 `{ok:false,error:'E_DISPOSED'}`/诚实 ack；admissionFor 在 disposed 后不新建实例（复用已 dispose 的或直接抛 E_DISPOSED）。low，不阻塞。

### O-3（low，客户端健壮性）：MediaRecorder 路径对空白串未先 trim，会消耗 seq 并调用 deliverText('')
- 位置：`src/client.js` L3988-3992：`if (!(r && r.ok && r.text)) return` 只判 truthy，随后 `String(r.text).trim()` 传给 deliverText；worklet L719-720 先 trim 再判空（正确）。
- 证据：§5.2 VM 探针：响应 `{ok:true,text:'   '}` 时 delivered 增加空文本且 seq=3。当前服务端 `src/voice.js` `parseAsrResponse` 已 `String(content||'').trim()` 且空文本抛错，`/voice/asr` 不会返回空白串（dropped 返回 text:''），因此真实链路暂不可达；建议与 worklet 对齐为 `var t = String(r.text||'').trim(); if (!(r && r.ok && t)) return; ... deliverText(t, ...)`，并顺手显式检查 `r.dropped`。low，不阻塞。

### O-4（low，客户端传输失败残留）：deliverText 取号后 fetch 失败回退草稿，seq 已消耗未送达服务端
- 位置：`client.js` L722-723 / L3991-3992 先取 seq 再 deliverText；deliverText L3943-3960 在 `/voice/say` 非 2xx/网络错/!ok 时 `fallback()` 写草稿。
- 影响：若一次 /voice/say 传输失败而下一句成功，下一句 seq 跳 1，服务端按缺口等待 300ms 后 flush（一次性；之后追上）。属失败降级路径的已知代价，非 N-1 验收面（验收面为空/dropped/error final 与 tracker 拒绝），记录备查；若需消除可在 fallback 路径发送显式 void/skip 或延迟取号到响应确认（需权衡重试与顺序）。

### N-4 取舍评估
- 头注释 L63-65 已明确单会话单活跃 epoch 的取舍与不做多页并发；行为诚实（stale-seq → none/outOfOrder/ack「这句来晚了，没插进去」），零 agent。若产品定位是「主界面单页签说话」，可接受；若用户可能在两个标签页交替说话，应至少在用户文档/发布说明标注「同一会话只认最近活跃页面，旧页面后续语音会被丢弃，刷新后恢复」，后续另立需求按 (session, epoch) 隔离。

### N-5 残留与 LRU 命名
- 40 次切换旧 e1 仍被识别为 retired（探针/测试通过）；第 258 次切换后 e1 被淘汰，迟到 e1 seq1 会被当新 epoch 切回并 steered（探针实测 newAgentCalls=1），与头注释 L66-67 声明的有界内存极端残留一致；可接受（正常页面/刷新远达不到 256 次单会话切换）。
- 代码是 Map 按退休插入序淘汰（旧 epoch 在切换时 delete+set 到末尾，stale 命中不刷新），实为 FIFO 而非访问序 LRU；对上限/残留结论无影响，建议注释措辞改「Map 上限 256（按退休顺序淘汰）」。

### 其他观察
- **index.js 卸载 disposer**：已确认 `ctx.effect(() => () => ownSayService.dispose())` 接线存在（L5309-5314）；harness `h.dispose()` 实测触发且零 agent。
- **t0-only 旧路径**仍等满 reorderWindowMs（默认 300ms），与本轮无关，保留上轮 N-6 观察。
- **M-3**：见 §1 与关闭表；当前 lib 产物明显滞后（lib/turn/say.js 296 行无 handleSeqSay/dispose），交付前必须重建。

## 8. 交付建议

1. **本轮代码判定 pass**：N-1 / N-2 / N-3 / N-4 / N-5 全部按任务书关闭；M-6-1 相关测试 176 子集 + 全量 848（847 pass / 1 skip）全绿；3 组变异均真实变红并恢复。
2. **交付前必须由 lead 关闭 M-3**：运行 `node build.mjs`，核对 `src/` 与 `lib/` 39 文件逐字节一致（重点 `lib/turn/say.js`、`lib/turn/admission.js`、`lib/client.js`、`lib/config.js`、`lib/index.js`；并行会话的 `turn/progress.js`、`turn/vis.js` 亦不一致），否则打包产物仍不含本轮 N-1/N-2/N-3 修复。
3. **可选后续（不阻塞本轮）**：处理 O-1（重投 stop 的 rewoke / ack 诚实性）、O-2（在途 say 的 disposed 回执）、O-3（MediaRecorder trim 对齐）、O-4（/voice/say 传输失败 seq 缺口）；N-4 在产品文档写明单活跃页面取舍；N-5 注释措辞由 LRU 改为按退休顺序淘汰。

---

结论重申：**pass**。N-1 客户端取号时机（worklet + MediaRecorder）、N-2 seqLast 单调与 stale 低 seq 收口、N-3 admission/say/index 三级 dispose 清理与 disposed 守卫、N-4 头注释文档化、N-5 Map 256 与 40 次切换验证均经独立探针、真 HTTP 与变异负控证实；M-3（lib 重建）仍留给 lead，为交付前门禁。
