# M6-1b 复审报告：X3 / S-15 连续两句排序与同轮语义去重（返工复审）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查人：rev-m6-1b（只读复审；独立探针 + 变异负控）
- 审查时间：2026-12-18（Asia/Shanghai）
- 仓库：`D:/DSH-PLUGIN/Lysmor`（HEAD `e3fbf8a5cc02c15ab867f9a15f3f6bfe0d2a047e`）
- 上轮报告：`docs/review/m6-1-order.md`（needs_revision：H-1 / M-1 / M-2 / M-4 / LOW；M-3 由 lead 统一重建 lib）
- 本轮审查对象（未提交 diff）：
  - `dsh-plugin/lysmor-companion/src/turn/say.js`（872 行，sha256 `a2ff3df89f2f3a0017f7fbb4f3c0c790b209e02fac12c25c88c38ddf3c907d75`）
  - `src/turn/admission.js`（576 行，sha256 `9e85d2f6d967fb3640fb814545c43ca39a2383089ba999b726389998674ccdc6`）
  - `src/index.js`（M6-1 相关 hunk：4702 / 5297 / 5305；审查期间被并行会话改动，hash 从 `125d8f6e…` 变为 `6fa7916f0bf1598689b64d8f0d35594b0fa1e27d25918a39fa51c6f36d0dd854`，M6-1 hunk 仍为原语义）
  - `src/client.js`（sha256 `aff5a60be35250560d771d01a5d61b922871f8722ac080143077dee3278dea88`）
  - `src/config.js`（sha256 `19de3545dbad16702d0bf6380c152419715d56323ab76bb31e1f0317526c2050`）
  - `tests/interjection-order.test.mjs`（1061 行，31 例，sha256 `dbab2904f162838fbf6bdf8f630fcaaae944893fc80220ccee576431abef8e42`）
  - `tests/say-wiring.test.mjs`、`tests/config.test.mjs`、`tests/m3-wiring.test.mjs`、`tests/m5-wiring.test.mjs`、`tests/playback-client.test.mjs`、`tests/index.js`
- 约束遵守：未改 `src/`、`tests/`、其他 `docs/`；仅新增本报告；未提交 git；变异负控全部在临时副本完成并恢复。

## 1. 结论

**needs_revision**

- 上轮 H-1 / M-1 / M-2 / M-4 与 LOW 的 config / seq / epoch id **核心语义全部通过**独立探针、真 HTTP 与 3 组变异负控；上轮 high 与 4 个 medium 的主体问题已修复。
- 但本轮独立探针发现 **2 个新的 medium 缺陷**，均在本次返工新增机制内，且直接落在 H-1/S-11 与 LOW dispose 的验收面上：
  1. **N-1（medium）**：客户端在 final **发送时**就分配 `seq`（`sendFinal` L699、MediaRecorder L3981），若该次 ASR 为空文本 / `dropped` / 失败 / 超时，`seq` 被消耗却永不送达服务端，造成该 epoch 永久缺口；**下一句 final 到达时 seq=N+1 被服务端当作缺口等待满 300ms**（真 HTTP 实测 317.13ms，超过 S-11 ≤150ms）。这使 H-1 在“空识别/掉包 final 之后”重新出现 ack 超时。
  2. **N-3（medium）**：`dispose()` 只清理 `st.timers` / `st.seqTimers`，**未取消 admission 的 200ms expired 自动重投定时器**；在 M-2 新口径下（轮未变则重投投递），插件卸载后该定时器仍会触发并调用旧 agent 的 `steer`（探针：dispose 后 timers=1，推进 200ms → `agent.steer('旧轮 A')`、`admitted=1`），违反 LOW dispose“零 agent、无定时器泄漏”。
- 另有 1 个 low（N-2：seqLast 在乱序缺口超时 flush 时回退，导致后续正常 seq 被延迟 300ms 且投递顺序 3→2→4）与 1 个需产品确认的取舍（N-4：每会话单活跃 epoch，多标签页交替说话时旧标签页后续消息被 stale-seq 丢弃；N-5：retiredEpochs 上限 32 的极端复活）。
- M-3（`lib/` 未重建）仍留给 lead，**不阻塞代码复审，但记为交付前必须门禁**：当前 src↔lib 39 文件中 7 个不一致（M6-1 相关：`client.js`/`config.js`/`index.js`/`turn/admission.js`/`turn/say.js`；并行会话的 `turn/progress.js`/`turn/vis.js` 亦不一致）；`lib/turn/say.js` 仍为 272 行旧版，无 `handleSeqSay`。交付前须 `node build.mjs` 并核对 39 文件逐字节一致。
- 结论不是否定返工：上轮 5 项关闭表里 4 项完全关闭、H-1 主路径与 LOW dispose 的 pending 路径关闭；但 N-1 / N-3 是本次机制引入的可复现缺陷，建议修复并补回归后再判 pass。

## 2. 测试结果

| 运行 | tests | pass | fail | skipped | 退出码 | 耗时 | 说明 |
|---|---:|---:|---:|---:|---:|---:|---|
| 指定 11 文件子集（首次） | 195 | 195 | 0 | 0 | 0 | 5510.8ms | 含 interjection-order / admission / say-wiring / config / m5-wiring / playback-client / m3-wiring 等 |
| 指定 11 文件子集（并行改动后重跑） | 195 | 195 | 0 | 0 | 0 | 5469.4ms | 当前工作树（index.js hash 6fa7916…）仍全绿 |
| `tests/interjection-order.test.mjs` 单跑（副本基线） | 31 | 31 | 0 | 0 | 0 | — | 31 例新测试全绿 |
| 全量 `node --test tests/`（首次，并行运行） | 673 | 671 | 1 | 1 | 1 | 33305.7ms | **非断言失败**：m5-wiring VM 测试附近子进程 OOM（`Fatal process out of memory: Zone`），当时系统可用物理内存仅约 1213MB/32250MB；该子进程崩溃导致文件后半测试未计入（总数 673 < 843），并报 1 个 `ERR_TEST_FAILURE` |
| 全量串行重跑 #2（`--test-concurrency=1`，并行会话改 vis/progress/index 期间） | 843 | 822 | 20 | 1 | 1 | 38487.1ms | 20 fail = turn-vis/speech-wiring 相关 10 例（并行会话 M6-4 在改 `vis.js`/`progress.js`/`index.js` 造成的瞬时红）+ bridge 5（690-693、695）+ workbench 2（700、703）+ protocol-held 2（826、827）+ section 1（829） |
| 上述 6 个非 M6-1 失败文件定向重跑 | 124 | 124 | 0 | 0 | 0 | — | 全部通过 → 前一轮 20 fail 属并行改动/环境瞬时红 |
| 全量串行重跑 #3（并行 vis 改动落定后） | 843 | 832 | 10 | 1 | 1 | — | 剩余 10 fail 全为 bridge(5)/workbench(2)/protocol-held(2)/section(1) 的鱼脑桥/端点/8005/protocolVersion 环境相关用例；与 M6-1 无关，且定向重跑已全绿；1 skip 为既有 bridge 真服务不可达跳过 |

- M6-1 相关文件（say/admission/client/config + 新测试 + 各适配测试）在子集与单跑中全绿，无失败、无 cancelled。
- 说明：全量 plain 命令已按要求执行；OOM 为并行会话高内存压力下的瞬时资源问题，串行重跑用于归因，非 M6-1 断言红。`bridge.test.mjs` 的 sendStreaming 在全量中报 `ECONNREFUSED (test stub)` 但在定向重跑通过，属测试环境/全局 fetch 桩干扰，非本次改动引入。

## 3. 改动范围、语义与回归核对

### 3.1 admission.js（37 测试默认行为保持）

改动 3 处：
1. `handleExpired`（L435）：`const allowRetry = retryExpiredOnce && p.retryExpiredOnce !== false` —— 实例默认 `retryExpiredOnce = o.retryExpiredOnce !== false`（默认 true）不变；仅当条目显式 `p.retryExpiredOnce === false` 时关闭自动重投。
2. `retryExpired`（L454）：`const blocked = next === null || (p.retryOnlySameTurn === true ? next !== turn : next === turn)` —— 仅在调用方显式传 `retryOnlySameTurn: true` 时改判；未传时仍为旧逻辑 `next === turn` 阻塞。
3. `innerAdmit`（L477）：`p.forceDuplicate === true` 时直接按 duplicate 收口（`st.duplicates++`、零 agent、不消耗投递），仅由 say.js 旧 seq/retired epoch 且 utteranceId 已见时传入。

核对：
- `tests/admission.test.mjs` 共 37 个 test（grep 计数），全部在子集 195 中通过。
- 独立直调 admission（默认参数）：expectedTurn=1、currentTurn=2 → 首次 expired 并排 1 次重投；重投时仍 turn2 → 仍 expired、零 agent（旧行为）；重投时 turn 翻到 3 → 投递（旧行为）。显式 `retryOnlySameTurn:true` 时：仍 turn2 → 投递；翻到 3 → blocked 再报 expired。实例 `retryExpiredOnce:false` 与条目 `retryExpiredOnce:false` 均不排期。`forceDuplicate:true` → duplicate、零 agent、duplicates=1。**默认行为保持，37 测试通过。**

### 3.2 say-wiring X1 旧断言适配（合理，但属契约口径反转）

- 旧断言：轮号未动（仍 turn4）→ 重投不投递；轮号翻过去（4→5）→ 投递一次。
- 新断言：轮号未动（仍 turn4）→ 投递一次进 turn4；翻过去（4→5）→ 零 agent、expired（stats expired=2、admitted=0）。
- 该反转与任务书 M-2 新口径一致（`turnBefore=1 在 turn2 到达 → expired；200ms 后仍 turn2 → steer 一次进 turn2；200ms 内 turnStarted(3) → 零 agent、expired`），且仅 say.js 层传 `retryOnlySameTurn:true`；admission 直接调用默认仍保留旧 H-3 行为（37 测试不受影响）。因此适配合理，不是放松断言，而是把 say 层的新语义固化。
- 注意（非缺陷，记录）：生产 say 路径对所有调用都传 `retryOnlySameTurn:true`，即“expired 后 200ms 重投时，若轮仍停在首次过期看到的轮则投递，若轮又变则放弃”。这与旧版“轮再翻一次才投”相反，是有意契约变更；say.js/admission.js 注释已说明，测试已同步。

### 3.3 config / index / client / tests

- `config.js`：`DEFAULTS.gate.reorderWindowMs=300`（L42）；严格归一（L212-224）：仅有限 number 或非空数字字符串且 [0,2000] 接受，四舍五入取整，否则回落 300 并记录 fixes；不夹取、不让 `Number('   ')=0` 误关窗。
- `index.js`：M6-1 hunk 仅 3 处（4702-4706 透传 t0/seq 有限数字与 trim 后非空 epoch；5297-5301 `reorderWindowMs` 活读 `loadConfig().gate`；5305-5310 `ctx.effect` 卸载时 `ownSayService.dispose()`）。其余 hunk（2118/2338/2487 等）为并行会话 M6-4 改动，不属本次审查范围。
- `client.js`：`PAGE_EPOCH`/`PAGE_FINAL_SEQ`/ `nextPageFinalSeq` 在 factory 顶部（L58-60）；worklet `sendFinal` 记录 `t0`（final 提交时）、`seq=nextFinalSeq()`、交付 `utteranceId:'u-'+epoch+'-'+acceptedRid`（L699/L720）；MediaRecorder `startRecorder` 同样用页面 `PAGE_EPOCH`/`nextPageFinalSeq()`、t0 在 `blobToWav` 前记录、`uid='u-'+epoch+'-'+(r.requestId ?? mrRid)`（L3981/L3987/L3988）。L-5 的 epoch 前缀撞键面已修复（同页不同 final 的 requestId/mrRid 不同；刷新后 epoch 不同）。
- 测试适配：
  - `m3-wiring.test.mjs`：DEFAULTS.gate deepEqual 补 `reorderWindowMs:300`（必要同步）。
  - `m5-wiring.test.mjs`：deliverText 替身捕获第三参 meta，并新增 epoch/seq/utteranceId/t0 断言（加强，不放松）。
  - `playback-client.test.mjs`：旧精确调用串断言替换为新 `deliverText(..., {t0,utteranceId:uid,seq,epoch})` + `uid` epoch 前缀断言（行为由 m5 VM 与独立 VM 探针覆盖，合理）。
  - `config.test.mjs`：新增 L-2 归一用例（含 '0'/0/'100'/' 150 '/负/布尔/空白/超界/null/NaN/Infinity 与 migrateConfig）。
  - `tests/interjection-order.test.mjs`：31 例覆盖顺序零等待、缺口补齐、超时 flush、1,2,3、新 epoch/刷新、非法 seq/epoch、M-1、M-2、M-4、H1-7 真 handler HTTP、dispose 接线、客户端 VM/源码。覆盖较完整；缺口见 §7（N-1/N-2/N-3/N-4 均无用例）。

## 4. 关闭表

| 编号 | 上轮问题 | 本轮独立证据 | 判定 |
|---|---|---|---|
| **H-1** | S-11 ≤150ms ack 被 300ms 窗口拖住 | seq1 到达即处理零定时器（clock 未推进）；seq2 先到 <窗口→seq1 后到：seq1 立即、seq2 补齐后立即连续按序（A 先 B 后，不等原 due 1600）；seq3/seq2 早到 seq1 补齐→1,2,3；真 HTTP 28 次顺序 seq：min 1.99 / **median 2.66** / **p95 5.35** / max 5.55ms，28/28 <150ms 且 200 steered；seq2→seq1 真 HTTP：r1 4.98ms、r2 57.90ms（含 40ms 等待），steer 顺序 A,B；缺 seq1 超时 317.13ms 后 flush seq2；旧 epoch 迟到 1.98ms none/outOfOrder/late ack；t0-only 旧路径保留但 ack 上限 300ms（真 HTTP 7 次 median 310.33 / p95 314.01ms） | **主路径关闭；N-1 残留**：空/掉包/失败 final 消耗 seq 后，下一句 final 仍会等满 300ms（真 HTTP 317.13ms） |
| **M-1** | 未来/极大 t0 污染排序键与 lastDeliveredT0 | t0=1e15 arrival 1000：定时器 at=1300（等待封顶）；投递后 1350 到 normal t0=1100 due=1400 → steered、outOfOrder undefined、顺序 [极大 t0, 后续正常]；负/0 t0 零等待 steered；seq 优先时钟回拨（seq1 t0=100000、seq2 t0=100）→ steered 顺序不变；缺口补齐 seq1(t0=100000) 先于 seq2(t0=100) | **关闭** |
| **M-2** | 轮边界 + expired 自动重投进错轮 | turnBefore=1 在 turn2 到达：首次 expired、零 agent、定时器 2200；2199 仍零；2200 仍 turn2 → steer 一次进 turn2（expiredRetries=1, admitted=1）；200ms 内 turnStarted(3) → 零 agent、expired=2、admitted=0；旧轮 pending 三种（无 turnBefore / 有 turnBefore=1 / seq 缺口）到期 → expired、expiredRetries=0、推进到 1800 仍零 agent；admission 直调默认旧行为保持 + 37 测试通过 | **关闭** |
| **M-4** | 迟到守卫口径 | B work(t0=1300) 已投递后，旧 t0=1000 的 stop/note/newtask/talk/backchannel/同文 work：全部 result none、delivery none、outOfOrder true、ack「这句来晚了，没插进去」、host 调用增量 0（仅既有 steer）、每次事件 +2（routed+admitted）且 payload 无正文；即时 stop（t0-only 与 seq）正常 cancel（cause {kind:'user'}、opts {keepInbox:true}，ack 好，停了）；X9 空闲 stop 零 agent/none/why idle/ack 好，停了；空闲下迟到 stop 走迟到守卫（late ack、零 cancel）；duplicate 交互：同 id→duplicate、同文晚 t0→same-turn-duplicate、更早 t0 同文→outOfOrder late | **关闭** |
| **LOW config** | 归一缺失/字符串布尔强转 | 25+ 组归一全对：'0'→0、0→0、'100'→100、' 150 '→150、-5→300、'-5'→300、true/false→300、'   '/''→300、2001→300、null/NaN/Infinity/-Infinity→300、150.6→151、0.4→0、'300'→300、2000→2000、' 2000 '→2000、'12px'→300、[]/{}→300；合法值无 fixes、被纠正值有 fixes 回执；migrateConfig({})→300、-1→300、'100'→100；DEFAULTS=300；say 服务侧非法值（'100'/负/布尔/NaN/3000）回落 300、0/200/函数 50 生效。观察：字符串 '-0' 输出 -0（JSON 序列化为 0），数值 -0 经 JSON 克隆变 +0，均等效 0ms，非阻塞 | **关闭**（minor -0 备注） |
| **LOW seq** | 非法 seq 回退 | seq 为字符串 '2' / 负数 -1 / 0 / 小数 1.5 且带 t0：均不进 seq 路径，回退 t0 窗口（1300 到达 → 定时器 1600、零调用、1600 steered）；无 t0 的非法 seq 同步立即 steered、零定时器；空白 epoch '   ' 回退 t0 窗口；合法 seq 无 t0 仍立即 steered | **关闭** |
| **LOW dispose** | 卸载清理 | pending t0 say → dispose 后 `{ok:false,error:'E_DISPOSED'}`、定时器 0、零 agent；seq 缺口 pending → E_DISPOSED、定时器 0、零 agent；dispose 后再 say → E_DISPOSED；默认调度器 unref + clearTimeout 实测通过；插件卸载接线测试通过 | **部分关闭（N-3）**：pending 清理通过，但 admission 200ms expired 重投定时器不在 dispose 清理范围，卸载后仍会 steer 旧 agent（探针：timersAfterDispose=1、calls ['steer:旧轮 A']、admitted=1） |
| **LOW epoch id** | 刷新/多标签页撞键 | VM 两次页面加载（Date.now 固定、随机不同）→ epoch 不同、各自 seq 1,2；源码核对 worklet 与 MediaRecorder 共用页面 `PAGE_EPOCH`/`nextPageFinalSeq`；worklet 两段 final 的 utteranceId 为 `u-<epoch>-asr-1` / `u-<epoch>-asr-2` 不同（m5-wiring VM 断言通过）；MediaRecorder uid 为 `u-<epoch>-<requestId||mrRid>`，mrRid 每次含 t0+随机后缀不同 | **关闭**（多标签页交替说话受 N-4 单活跃 epoch 限制，另列） |
| **M-3** | lib 未重建 | 当前 src/lib 各 39 文件，7 文件 hash 不一致（client/config/index/turn admission/turn say + 并行 progress/vis）；`lib/turn/say.js` 272 行、无 `handleSeqSay`；测试均 import src | **未关闭（交付前必须，由 lead 统一 `node build.mjs` 并核验 39 文件逐字节一致）** |

## 5. 独立探针结果

脚本位于 `%TEMP%/rev-m6-1b-probes/`（`probe-say.mjs`、`probe-http.mjs`、`probe-multitab.mjs`、`mutate-run.mjs`），未写入仓库。

### 5.1 假时钟直调 createSayService（probe-say.mjs：55 checks / 0 failed）

- **H-1 seq 路径**
  - seq1 顺序到达：立即 steered、timers=0、clock 未推进、ack「好，记下了」。
  - seq2 先到（clock 1300，due 1600）：未处理、1 个定时器 at=1600；1400 时 seq1 到 → seq1 立即 steered、seq2 随即补齐（A-resolved 先于 B 的 resolve，steer 顺序 A,B），clock 停在 1400、定时器 0。
  - seq2 缺 seq1 超窗：1599 仍零调用未 settle；1600 flush seq2 steered；1700 旧 seq1（新 id）→ none/delivery none/outOfOrder true/ack late、零 agent、事件 +2 且 admitted payload outOfOrder；旧 seq2（同 id）→ duplicate、ack「这句刚说过了」、stats.duplicates=1；seq3 正常 steered。
  - seq3/seq2 早到（clock 1000/1100，定时器 1 个，被去重到最早 due 1300）、seq1 于 1200 到 → 立即连续按 1,2,3 处理、clock 仍 1200、定时器 0。
  - 新 epoch：旧 epoch seq2 缺口 pending 在新 epoch seq1 到达时先按序 flush（steer「旧 B」）再切新 epoch（「新 A」）；新 epoch seq2、再刷新 e3 seq1 均 steered（不被旧 lastSeq 误杀）；旧 epoch 迟到新 id → none/outOfOrder/late ack 零 agent；旧 epoch 同 id → duplicate 零 agent。
  - 非法 seq/epoch 回退见关闭表；合法 seq 无 t0 立即 steered。
  - t0-only 旧路径保留：arrival 1050/t0 1000 → 定时器 1300（arrival 后等 250ms、t0 后 300ms）；arrival=t0 → 等满 300ms；慢 ASR arrival 1800/t0 1000 → 0 等待；ack 上限 = reorderWindowMs（默认 300ms）。
  - 额外观察：**N-1**（客户端 seq 缺口导致 300ms 等待，见 §7）；**N-2**（seqLast 回退，见 §7）。
- **M-1**：见关闭表（全部通过）。
- **M-2**：见关闭表（全部通过）；admission 直调旧默认/显式 retryOnlySameTurn/retryExpiredOnce:false/forceDuplicate 全部通过。
- **M-4**：见关闭表（全部通过）；迟到事件 JSON 中无「记一下/新任务/聊聊天/用 B」正文。
- **LOW**：config 归一全对；say 窗口参数校验通过（0 立即、200→1200、'100'/-5/true/NaN/3000→1300、函数 50→1050）；dispose pending t0 / seq 缺口通过；**N-3** 观测到 admission 重试定时器泄漏；客户端 VM epoch/seq 与源码共享点通过。
- **回归抽测**：窗内（arrival 1050/t0 1000，定时器 1300，1299 未 settle，1300 steered）；窗外（arrival 1800/t0 1000，0 等待）；慢分类串行（slow-A 分类挂起时 B 入队零调用、maxConc=1；释放后 A steered、B 等到 1600，顺序 A,B）；同 due 多条（m1/m2/m3 同 arrival 1000、future t0 封顶，按入队序 steered）；多会话隔离（s2 的「用 A」重复判 duplicate、s1 的「用 A」仍 steered，s1 顺序 A,B）；stop pending（B pending 时同步「停」cancel，1600 B 仍 steered，调用 cancel,steer）；默认调度器 unref（真实 60ms 窗口 elapsed 65ms、rec.unrefed=true）与 dispose clearTimeout（500ms 定时器 cleared=true）；五态枚举抽测 seen = steered/duplicate/started/queued/none/expired 全部 ∈ RESULTS（steered, queued, started, duplicate, expired, failed, none）；事件/回执无正文。

### 5.2 真 apply + 真 HTTP（probe-http.mjs，fresh apply/场景，真 Node http.createServer + real fetch）

说明：`/voice/say` 既有令牌桶容量 30/分钟（middleware.js:41），首次探针连续 30+ 请求后收到 429 RATE_LIMITED；改为一场景一 fresh apply（新守卫桶），每场景请求数 ≤30，保证测的是路径时延不是限流。M6-1 未改限流。

| 场景 | 请求数 | 结果 | 时延（ms） |
|---|---:|---|---|
| seq 顺序（2 预热 + 28 实测，同 epoch seq 1..28，t0=Date.now） | 28 | 28/28 200、admission=steered、ack「好，记下了」；steer 总数 30 | min 1.99 / **median 2.66** / **p95 5.35** / p99 5.55 / max 5.55 / mean 3.15；28/28 <150ms |
| t0-only 旧路径（无 seq/epoch） | 7 | 7/7 200 steered | min 304.27 / **median 310.33** / **p95 314.01** / max 314.01 → 等满窗口，ack 上限 ~300ms |
| seq2 先到、40ms 后 seq1 补齐 | 2 | 均 200 steered；steer 顺序「补序 A」→「补序 B」 | seq1 4.98ms；seq2 57.90ms；总 57.91ms |
| 缺 seq1（seq2 单发，等价空/drop final 后的缺口） | 1 | 200 steered | **317.13ms**（等满窗口后 flush；N-1 证据） |
| 新 epoch 首句 + 旧 epoch 迟到 | 3 | oldFirst/newFirst steered；oldLate result none、outOfOrder true、ack「这句来晚了，没插进去」，未进 steer 列表 | oldFirst 4.72 / newFirst 3.01 / oldLate 1.98ms |
| 进程内 harness h.call seq 顺序（对照） | 10 | 10/10 200 steered | median 1.51 / p95 2.85 / max 2.85ms |

- 场景运行期间 `src/index.js` hash 前后一致（6fa7916f…），无并发改动干扰；`src/turn/say.js` 等 hash 不变。
- 真 HTTP seq 顺序 ack 远低于 150ms，H-1 主路径确认修复；t0-only 旧路径仍 ~310ms（保留旧路径的已知上限）；N-1 的 317ms 实测见 §7。

### 5.3 多标签页单活跃 epoch（probe-multitab.mjs）

- 同会话 turn1：e1 seq1「tab1 A」→ steered；e2 seq1「tab2 A」→ steered（e1 退休）；e1 seq2「tab1 B」→ result none、outOfOrder true、why stale-seq、ack「这句来晚了，没插进去」，steer 仅 [tab1 A, tab2 A]。即两个标签页交替说话时，先说话/较早的标签页后续句子会被当作旧 epoch 丢弃（直到刷新生成新 epoch）。见 N-4。

## 6. 变异负控记录（隔离副本真做并恢复）

方式：复制 `dsh-plugin/lysmor-companion` 到 `%TEMP%/rev-m6-1b-mut/companion`；脚本 `mutate-run.mjs` 逐组替换副本文件、记录变异后 sha256、运行 `node --test tests/interjection-order.test.mjs`、恢复原文件并校验 sha 与仓库基线一致；仓库 `src/` 未触碰。

基线：say.js `a2ff3df89f2f3a0017f7fbb4f3c0c790b209e02fac12c25c88c38ddf3c907d75`；admission.js `9e85d2f6d967fb3640fb814545c43ca39a2383089ba999b726389998674ccdc6`。副本基线运行：31 tests / 31 pass / 0 fail，exit 0。

| 组 | 变异 | 变异后 sha256 | 结果 | 变红用例（必须红已满足） | 恢复 |
|---|---|---|---|---|---|
| a | 关闭 seq 立即路径：say.js `if (hasSeq && epoch) return await handleSeqSay(...)` → `if (false && hasSeq && epoch) ...`（带 seq 回退 t0 窗口/同步） | say.js `239794ea1f407e674e38728fafe55329ee131392a99b1d9df85f5eec97ab310f` | exit 1；31 例中 17 pass、**14 not ok**（TAP 摘要 fail 计数解析异常，按 not ok 列表计） | H1-1 seq 顺序零等待、H1-2 补齐、H1-3 超窗、H1-4 1,2,3、H1-5 新 epoch、H1-6 非法回退、**H1-7 真 HTTP <150ms**、M1-1、M1-2、M2-1、M2-2、M2-3、M4、dispose 接线（14 例） | 副本恢复 `a2ff3df…` matchesBaseline=true；仓库 untouched=true |
| b | 去掉 retryOnlySameTurn 守卫：admission.js `const blocked = next === null || (p.retryOnlySameTurn === true ? next !== turn : next === turn)` → `const blocked = next === null || next === turn` | admission.js `a8a010ec08c82fe63af7489c3678d430862ed31d6b439e6b402d7876b70368c2` | exit 1；31 tests / 29 pass / **2 fail** / 0 skip | **M2-1**（200ms 后仍 turn2 应 steer 一次，实际旧逻辑 blocked 零 agent）、**M2-2**（turn3 应零 agent expired；旧逻辑反而投递进 turn3） | 副本恢复 `9e85d2f…` matchesBaseline=true；仓库 untouched=true |
| c | 迟到守卫限回只拦 work：say.js `if (hasT0 && Number.isFinite(st.lastDeliveredT0) && effT0 < st.lastDeliveredT0) {` → 加 `routeInfo.route === 'work' &&` | say.js `c6e49136eb1f6070edece69b8591fdfbf3ec672b666fb12816e4812c7d05e91e` | exit 1；31 tests / 30 pass / **1 fail** / 0 skip | **M4**（迟到 stop/note/newtask/talk/backchannel 不再被拦：stop 会 cancel、note inject、newtask followup 等，host 调用数 ≠1、result/ack 不符） | 副本恢复 `a2ff3df…` matchesBaseline=true；仓库 untouched=true |

结论：三组变异均真实变红且恢复后 sha 与基线一致，仓库文件审查前后不变（say.js `a2ff3df…`、admission.js `9e85d2f…`）。a 组同时覆盖 H-1 零等待与 HTTP 时限；b 组只红 M2-1/M2-2；c 组只红 M4。

## 7. 新问题清单

### N-1（medium，H-1/S-11 残留）：客户端在 ASR 结果前分配 seq，空/dropped/失败 final 消耗 seq → 下一句等满 300ms

- 位置：`src/client.js` L697-720（`sendFinal` 在 L699 `var seq = nextFinalSeq()` 后才 `postAsr`；L716 `res.dropped` 直接 return、L719 空文本不交付、L718 tracker 拒绝 return）、L3981-3988（MediaRecorder 同样在 blobToWav/ASR 前分配 seq）；`src/turn/say.js` L600-625（seq>last+1 进入缺口 pending，due=arrival+window）、L511-531（到期才 flush）。
- 证据：假时钟探针：seq1 从未到达、seq2 到达 → 立即 pending，定时器 at=1300（+300ms），期间零调用，1600 才 steered；真 HTTP 单发 seq2（等价跳号）实测 **317.13ms** 返回。真实客户端中，一次空识别（`res.ok && !res.text`）、`res.dropped`、ASR 失败/超时或 `tracker.accept` 拒绝都会消耗一个 seq 且不向 `/voice/say` 发送任何消息；该页下一句 final 的 seq 比服务端 seqLast 大 2，于是被当作缺口等待 300ms 后 flush。之后 seqLast 追上，恢复正常；即每次掉号使下一句 ack 超过 S-11 ≤150ms（约 300ms+）。
- 建议：让 seq 只在“确定有文本交付”时推进（如把 `nextFinalSeq()` 移到 `if (t) deliverText(...)` 之前；若两段 final 的 ASR 可能乱序返回，则需按提交顺序分配并保留占位，但对空/dropped/失败 final 发送显式 void/advance 消息或由服务端提供 skip-seq 接口）；或客户端复用被丢弃 final 的 seq 给下一次 final（需保证在途并发 final 不撞号）。补“空 ASR / dropped / 失败 final 后下一句 ack ≤150ms”回归。

### N-2（low）：缺口乱序超时 flush 导致 seqLast 回退、乱序投递与后续 seq 被延迟

- 位置：`src/turn/say.js` L507（`st.seqLast = entry.seq` 无条件赋值）、L511-531（drain 只在 `due<=cur` 中选最小 seq；已到期的高 seq 先处理）。
- 证据：假时钟探针：seq3 于 1000 到（due 1300）、seq2 于 1200 到（due 1500）、seq1 缺失。1300 时 seq3 到期先处理（steered C，seqLast=3，seq2 仍 pending 定时器 1500）；1500 时 seq2 处理（steered B，**seqLast 回退为 2**），steer 顺序 [C(seq3), B(seq2)]；1600 时 seq4 到达，因 seqLast=2 期望 3 缺失，seq4 被当作缺口 pending 定时器 1900（再等 300ms），最终顺序 3,2,4。
- 建议：`st.seqLast = Math.max(st.seqLast, entry.seq)`；对 `seq <= seqLast` 的 pending 条目不再投递（按 stale/outOfOrder/duplicate 收口）；超时 flush 时优先按 seq 升序处理当前所有可 flush 条目，避免高 seq 先超时后低 seq 迟到仍投递。补“缺 seq1、seq2 晚到、seq3 先超时”回归。

### N-3（medium，LOW dispose 残留）：dispose 未取消 admission expired 重投定时器，卸载后仍可调用 agent

- 位置：`src/turn/say.js` L850-869（dispose 仅清 `st.timers`/`st.seqTimers`，不触碰 admission 内部 scheduler 定时器）；`src/turn/admission.js` L435-445（`handleExpired` 用 `scheduler(..., retryDelayMs)` 排 200ms 重投，无 cancel/ dispose API）；say.js L163-170 `callAgent` 不检查 `disposed`。
- 证据：假时钟探针：turn2 下 `say({turnBefore:1})` → expired，排 1 个 200ms 重投定时器；随后 `svc.dispose()` → 该定时器仍在（`timersAfterDispose=1`）；推进到 2200 → 定时器触发 `retryExpired`，因 M-2 新口径（仍 turn2 则投递）调用 `agent.steer('旧轮 A')`，`stats.admitted=1`。真实插件热重载/卸载后 200ms 窗口内可向旧 agent 注入消息。
- 建议：admission 暴露 `dispose()` 取消其重试定时器（或 say.js 注入可跟踪/可取消的 scheduler 并统一清理）；同时在 say.js 的 `callAgent`/getAgent 代理加 `disposed` 守卫，确保 dispose 后任何迟到路径零 host 调用。补“expired 重投挂起时 dispose → 推进时钟零 agent、无活动定时器”回归。

### N-4（medium/low 取舍，需产品确认）：每会话单活跃 epoch，多标签页交替说话时旧标签页消息被 stale-seq 丢弃

- 位置：`src/turn/say.js` L563-573（每会话单一 `seqEpoch`；非当前且非 retired → `switchSeqEpochLocked`；retired → seqStale）、L544-555（切 epoch 时旧 epoch 加入 retired、seqLast 重置）、L94/L548-549（retired 上限 32）。
- 证据：probe-multitab：同会话 e1 seq1 steered；e2 seq1 steered 后 e1 退休；e1 seq2 → `result:'none'`、`outOfOrder:true`、`why:'stale-seq'`、ack「这句来晚了，没插进去」、零 agent。即两个同会话标签页交替说话时，非最近活跃标签页的后续句子会被丢弃直到刷新。若产品接受“单会话同一时刻仅一个活跃页面”，需在文档/UI 写明；否则应把 seq 状态按 `(session, epoch)` 隔离并允许少量并发 epoch，或让服务端把不同 epoch 视作独立流而非互斥退休。
- 另：retiredEpochs 仅保留 32 个，超过 32 次 epoch 切换后极旧 epoch 迟到会不被识别为 retired 而被当作新 epoch 切回并重置 seqLast（极低概率，N-5 low）。

### N-6（观察/取舍，非缺陷）

- **t0-only 旧路径仍等满窗口**：无 seq/epoch 的旧客户端或降级路径 ack 上限仍为 reorderWindowMs（默认 300ms；真 HTTP 7 次 median 310ms）；真实新客户端走 seq 零等待。需确认旧客户端可接受，或后续强制 epoch/seq。
- **新 epoch 先 flush 旧 pending 再切**：刷新/新页面首句到达时，旧 epoch 的 pending（缺口）先按序 flush（若轮未变仍会 steer 旧页面语句），新页面首句要等旧 flush 处理完才返回；H1-5 测试即按此预期。若旧页面是误识别/已放弃语音，可能在新页面说话前插入旧句；建议产品确认是否应丢弃旧 pending 而非投递。
- **pending 跨轮关闭重投的副作用**：旧轮 pending 到期按 expired 且不自动重投（M2-3 要求，零 agent）；快速翻轮时排队中的旧轮指令不会补投，直接丢失（仅回执 expired）；这是为阻止跨轮污染接受的语义。
- **config 旋钮未进 UI/schema 文档**：`gate.reorderWindowMs` 仅在 DEFAULTS/normalize/say/index 中生效；grep 未见于配置面板/schema/README 文档，后续可补。
- **normalizeConfig('-0')**：字符串 '-0' 归一结果为 -0（JSON 序列化为 0），数值 -0 经 JSON 克隆为 +0；行为等效 0ms，仅 Object.is 细节。
- **forceDuplicate 与 expired 的边界**：say.js L777 的 `admittedIds` 在 admission 返回后无条件加入（含 expired/failed），若同一 utteranceId 的旧 seq 重试会 forceDuplicate 返回 duplicate/ack「这句刚说过了」，尽管首次并未实际投递；极低概率（同一 id 先 expired 再旧 seq 重发），可考虑仅在 deliveryHappened 或 duplicate 时加入。

## 8. 交付建议（按优先级）

1. **N-1**：修客户端 seq 分配/作废语义（只在交付时消耗或对 dropped/empty/error 显式 void），补空/drop final 后下一句 ack 时限回归；这是 H-1/S-11 的最后一处超时口。
2. **N-3**：admission 增加可取消重试定时器的 dispose（或 say.js disposed 守卫拦截 callAgent），补卸载后零 agent/无定时器回归。
3. **N-2**：`seqLast = Math.max(seqLast, entry.seq)` 并丢弃/降级已过期的低 seq pending，补多缺口超时回归。
4. **N-4**：与产品确认多标签页单活跃 epoch 取舍并文档化，或按 (session, epoch) 隔离。
5. **M-3（lead）**：交付前执行 `node build.mjs`，核对 src↔lib 39 文件逐字节一致（重点 `lib/turn/say.js`/`lib/turn/admission.js`/`lib/config.js`/`lib/client.js`/`lib/index.js`），否则打包产物不含本次 M6-1 修复。
6. 测试建议：把 N-1/N-2/N-3/N-4 场景固化为回归；H1-7 真 HTTP 建议多轮取 median/p95（当前单次 <150ms）；可保留 t0-only 时限说明作为已知上限。

---

结论重申：**needs_revision**。上轮 H-1 主路径、M-1、M-2、M-4、LOW config/seq/epoch id 经独立探针、真 HTTP 与 3 组变异负控验证关闭；但 N-1（掉号 final 后下一句 ack 317ms）与 N-3（dispose 后 admission 重投仍 steer 旧 agent）是本次返工机制内可复现的 medium 缺陷，LOW dispose 未完全满足“零 agent、无定时器泄漏”，故判 needs_revision，修完 N-1/N-3（并建议顺手修 N-2）后可复审转 pass。M-3 由 lead 交付前统一重建 lib。
