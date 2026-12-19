# M0-3 离线回放基线 审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象（sha256 为本次审查快照，实测于 Node v22.23.4）
  - `dsh-plugin/lysmor-companion/tests/replay/stats.mjs`（8313 B，`b11370f682e485e8c94401df856e3a5e9515bd2700452ab348fb53d4aa000294`）
  - `dsh-plugin/lysmor-companion/tests/replay/sessions.mjs`（8328 B，`7ffc8931ef46ab7a41f8b4fda1ca67416922d235ecb8e21764477b1215cba1a3`）
  - `dsh-plugin/lysmor-companion/tests/replay/baseline.mjs`（3836 B，`6d8932f01aaa97f5206cc7ab435f4cdffbeeac66dfce4e9dc1a484f4f59fed8a`）
  - `dsh-plugin/lysmor-companion/tests/replay/replay.test.mjs`（15770 B，14 条，`c7f87e4020724dac651518966fb1e927dbda4b04b8c68ee4098c7050a62c4648`）
  - `dsh-plugin/lysmor-companion/tests/index.js:56-57`（登记行 `import './replay/replay.test.mjs'`，`38566ec2b4dfa5ef399808685828654778011f4e4c6cce563a63cb28a04ab7cb`）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §0.2（口径）、§0.3（基线表）、§0.4（100× 主指标）、§0.5 尺子 1（回放：可复现、进 CI、固定种子）、附录 A（脚本要点）
- 审查日期：2026-12-17

> 并发编辑说明：`tests/replay/baseline.mjs` 在我审查过程中（13:04）被实施方改过一次（新增 `rawEvents` 输出）。本报告审的是 13:04 之后的快照（sha `6d8932f0…`），早于该快照的结论不作数；其余三个文件（stats/sessions/replay.test）自 13:02 起未再变化。
> 工作树说明：我只做变异实验并逐字节恢复，未改 `src/`、`tests/`（净零）、未提 git；复现性实验用的临时脚本全部建在系统临时目录，跑完已清理（仓库内一度存在的 `.tmp-rev/` 只存 baseline 输出，已删除）。

## 结论

**needs_revision**（无 blocker；2 个 high、3 个 medium、4 个 low）。

**测试资产本身质量高**：4 组指定变异**全部真红过**且逐字节恢复（sha256 回到原值）；分位口径与 `src/sys/metrics.js:33-41` 的 `nearestRank` **逐字一致**；确定性指标（turn p95/p99/max、tool p99/max、含工具 turn p50/p95、90.9% 占比）与 §0.3 **逐位吻合**；跨会话 turn 配对的修复**成立且彻底**（真实 120 会话 407 个 turn 一个不丢，变异回退后掉到 283）。

**但 §0.5 尺子 1 的两条判据按字面都不成立**，这是判 needs_revision 的唯一理由：

1. 「固定种子后应复现 1295.4s±1%」**不成立**：seed 1 实测 `queueWaitP95 = 1216.9s`（-6.06%）。13 个可比指标里 7 个超出 ±1%。200 个种子的实测分布显示，文档那个数字是「**未固定种子的单次随机抽样**」，落在该分布约 93 分位；±1% 带内只有 15/200 个种子。也就是说：**用固定种子不可能稳定复现一个随机抽样的结果**，判据需要改写成「同 seed 逐位一致 + 多种子中心/区间」，或把文档数字标注为单次抽样。
2. 「两次运行结果完全一致」**只在会话静止窗口内成立**：默认目录是活的（275 个会话，最新那个就是本次审查会话本身，且落在 `--limit 120` 的 mtime 窗口内）。同一 `--limit 120 --seed 1` 隔 15 分钟两次运行 sha 不同（`a6f02ae3…` → `22e61208…`，rawEvents 141140→141251、toolCalls 15282→15293）。要做成「进 CI、可复现」的尺子，必须**把 120 个会话封样**（清单+hash），否则任何一次对比都可能是样本漂移而不是回归。

修复量很小（封样清单 + 补 3 组输出 + 一行 `calls` 分桶 + 给 baseline.mjs 补测试），完成后可直接转 pass，见「未覆盖与建议」。

## 审查证据

### 1. 测试基线

```
cd dsh-plugin/lysmor-companion
node --test tests/replay/replay.test.mjs
# tests 14 / pass 13 / fail 0 / skipped 1（唯一 skip = 集成用例，未设 LYSMOR_SESSION_DIR）

node --test tests/
# tests 191 / pass 190 / fail 0 / skipped 1
node --test tests/index.js
# tests 191 / pass 190 / fail 0 / skipped 1
node --test "tests/*.test.mjs"
# tests 177 / pass 177 / fail 0 / skipped 0   ← 注意：glob 不含嵌套 replay（见 L-3）
```

`tests/` 与 `tests/index.js` 同为 191/190/0/1，说明登记行生效、契约命令可跑；191 − 177 = 14 正好是 replay 的 14 条。

### 2. 变异负控（4 组指定 + 1 组额外，全部逐字节恢复）

备份：`cp tests/replay/{stats,sessions,baseline,replay.test}.mjs /tmp/revbak/`，备份与源 sha256 一致。每组「改一处 → 跑 `node --test tests/replay/replay.test.mjs` → cp 回备份 → sha256 比对」。

| # | 改动（真实改到源码里） | 变异后 sha256 | 变红的测试 | 计数 | 恢复后 sha256 |
|---|---|---|---|---|---|
| a | `stats.mjs:72` 分组键改成常量：`const key = e.session == null ? '' : String(e.session)` → `const key = ''` | `c54ab69a217ceb1a6e8ee5c283330c3f5cdffdc319f975bd30dd2a26cc5a5fb3` | `not ok 11 - summarize：跨会话交错 turn 必须分开配对（A.start(100) B.start(150) A.end(400) B.end(500)）`<br>`not ok 13 - summarize：并发会话的 turn 交错时必须按会话分桶（回放 120 会话踩过的坑）` | 11 pass / 2 fail | ✅ `b11370f6…0294` |
| b | `sessions.mjs:111` 候选表只留 `data.callId`：`[d.callId, msg && msg.toolCallId, src && src.callId, msg && msg.callId]` → `[d.callId]` | `2891b0b3063c3ec892b800c544e34cc1caedcef9c8598a563f06ab391812c559` | `not ok 8 - normalize：toolCallId 与 callId 两种形状都能配上，reason 取 data.reason.kind` | 12 pass / 1 fail | ✅ `7ffc8931…ba1a3` |
| c | `sessions.mjs:76-79` 改成整包一次解压（只解第一帧、不按魔数逐帧）：`texts = [requireZstd().zstdDecompressSync(buf).toString('utf8')]; frames = 1` | 未记（本条不承重） | `not ok 6 - decodeSessionFile：两帧拼接必须逐帧解压（frames>=2 且事件一条不少）`<br>`not ok 7 - decodeSessionFile：坏行跳过并计数，末帧截断不抛错且保留完整帧` | 11 pass / 2 fail | ✅ `7ffc8931…ba1a3` |
| d | `stats.mjs:23-25` 最近秩 → 线性插值（`pos = p*(n-1)`，`lo/hi/frac` 混合） | 未记（本条不承重） | `not ok 1 - percentile：最近秩（不插值）、无样本 null、p 越界抛错`<br>`not ok 3 - summarize：2 个 turn（工具轮 + 纯文本轮）的分位与口径全部符合手算`<br>`not ok 8 - normalize：toolCallId 与 callId 两种形状都能配上…`<br>`not ok 11 - summarize：跨会话交错 turn 必须分开配对…`<br>`not ok 13 - summarize：并发会话的 turn 交错时必须按会话分桶…` | 8 pass / 5 fail | ✅ `b11370f6…0294` |
| e | （额外）`stats.mjs:48-52` 去掉 `bumpReason` 的 `defineProperty` 防原型污染加固，改成裸 `reasons[key] = (reasons[key] \|\| 0) + 1` | 未记 | **无**（14 条全绿） | 13 pass / 0 fail / 1 skip | ✅ `b11370f6…0294` |

收尾校验：`sha256sum tests/replay/*.mjs` 与备份逐字节相同（stats `b11370f6…`、sessions `7ffc8931…`；baseline 与 replay.test 全程未改，仍是 `6d8932f0…`、`c7f87e40…`）；恢复后重跑 14 条 → 13 pass / 0 fail / 1 skip。

结论：**指定的 4 组全部真红**（不是空断言）；额外第 5 组**没红**，暴露出一个未覆盖的加固（L-2）。

### 3. 复现性（同 `--limit 120 --seed 1` 两次逐字节 diff）

运行 A/B（13:07，背靠背）：

```
sha256 .tmp-rev/b1.json = a6f02ae3255d9b6b3fd8c279c97dc45086c5a5025ee76952101480f3ea6ea35e
sha256 .tmp-rev/b2.json = a6f02ae3255d9b6b3fd8c279c97dc45086c5a5025ee76952101480f3ea6ea35e
diff b1 b2 → 空（IDENTICAL）
两者：turns 407 / turnP50 358516 / turnP95 2156074 / toolCalls 15282
```

| 指标 | 运行 A | 运行 B |
|---|---|---|
| turns | 407 | 407 |
| turnP50 | 358516 | 358516 |
| turnP95 | 2156074 | 2156074 |

完整 A 输出要点：`sessions 120 / rawEvents 141140 / events 46599 / frames 54112 / badLines 0 / toolCalls 15282 / toolP50 361 / toolP95 27720 / toolTurnShare 0.416 / stepsP50 23 / stepsP95 120 / queueWaitP50 128283 / queueWaitP95 1216910 / steerWaitP50 7537 / steerWaitP95 113746 / reasons{completed 371, max-tokens 1, error 16, interrupted 3, aborted 8, blocked 8}`。

**但 15 分钟后再跑（运行 C/D）**：C/D 彼此逐字节一致（`22e6120881aafb89f9bc78c4fd9bdc0ee8149036f9c6d46c3c6940a92923e610`），却与 A 不同：`rawEvents 141251 (+111) / events 46632 / frames 54157 / toolCalls 15293 (+11) / toolP95 27740 / toolTurnShare 0.4165`（turns/turnP50/turnP95 未变）。原因是**当前审查会话自身还在往日志追加，且它在 mtime 前 120 内**。→ 逐字节可复现只在会话静止窗口内成立（见 H-2）。

换 seed（允许不同，证明种子承重）：seed 2 → `queueWaitP50 126035 / queueWaitP95 1239203`；seed 1 → `128283 / 1216910`。与 seed 无关的指标（turns/turnP50/toolP50/stepsP50）两 seed 完全一致。

### 4. 与 §0.3 逐项对照

以运行 A（seed 1，120 会话）为准；标「重算」的项 baseline 输出里没有，我在同一份样本上用同口径补算（见 M-1）。

| §0.3 指标 | 设计值 | 本次实测 | 差值 | 判定 |
|---|---|---|---|---|
| turn 数 | 407 | 407 | 0 | ✅ |
| turn 时长 p50 | 352.6s | 358.516s | +1.68% | ❌ 超 ±1% |
| turn 时长 p95 | 2156.1s | 2156.074s | -0.001% | ✅ |
| turn 时长 p99 | 4924.8s | 4924.751s（重算） | -0.001% | ✅（但不在输出） |
| turn 时长 max | 17428.9s | 17428.857s（重算） | 0 | ✅（但不在输出） |
| 工具调用次数 | 15,126 | 15,282 | +1.03% | ❌ 边缘超 ±1%（并随会话追加漂移） |
| 工具时长 p50 | 0.36s | 0.361s | +0.28% | ✅ |
| 工具时长 p95 | 27.6s | 27.72s | +0.43% | ✅ |
| 工具时长 p99 | 120.1s | 120.099s（重算） | 0 | ✅（但不在输出） |
| 工具时长 max | 601.0s | 600.938s（重算） | 0 | ✅（但不在输出） |
| 含工具的 turn p50 | 400.0s | 400.005s（重算） | 0 | ✅（但不在输出） |
| 含工具的 turn p95 | 2315.4s | 2315.446s（重算） | 0 | ✅（但不在输出） |
| 含工具的 turn 占比 | 90.9% | 90.91%（370/407，重算） | 0 | ✅（但不在输出） |
| 工具占工具轮时长 | 40.7% | 41.6% | +2.2% | ❌ 超 ±1% |
| 每 turn step 数 p50 | 21 | 23 | +9.5% | ❌ 超 ±1% |
| 每 turn step 数 p95 | 120 | 120 | 0 | ✅ |
| 插话等到轮末 p50 | 127.1s | 128.283s | +0.93% | ✅ |
| 插话等到轮末 p95 | 1295.4s | 1216.910s | **-6.06%** | ❌（种子抽样，见 H-1） |
| steer 到下一步 p50 | 7.2s | 7.537s | +4.7% | ❌（种子抽样） |
| steer 到下一步 p95 | 128.9s | 113.746s | **-11.77%** | ❌（种子抽样） |
| turn 结束原因 | completed 370 / error 17 / aborted 8 / blocked 8 / interrupted 3 / max-tokens 1 | 371 / 16 / 8 / 8 / 3 / 1 | completed +1、error −1 | ⚠️ 样本漂移（合计仍 407，与 turns 一致） |

**判定：「复现 ±1%」不成立**（13 项可比里 6 项达标、7 项不达标）。但不是实现算错——证据是：凡是**与随机抽样无关**的指标全部**逐位吻合**（p99/max/含工具 turn p50,p95/90.9% 一毫秒不差），说明口径与算法是对的；差异全部集中在（i）会随活会话追加而漂移的计数类（toolCalls +1.03%、toolTurnShare +2.2%），（ii）分位对样本边界敏感的量（turnP50、stepsP50），（iii）随机到达点抽样量（queueWait/steerWait 的 p95）。

**queueWait 的差异必须解释而不是放过**（要求 4）。我做了两组测量：

(1) **同一份样本 × 200 个种子**（`arrivalsPerTurn=10`，4070 个到达点）：

```
queueWaitP95: min 1153.9s / p05 1181.3s / median 1228.5s / mean 1231.5s / max 1331.5s
  设计值 1295.4s；±1% 带 = [1282.4s, 1308.4s]；200 个种子里只有 15 个落在带内
  seed 1 = 1216.9s（-6.06%）；25 种子表的 p50 也在 121.1–137.6s 之间摆（设计 127.1s）
steerWaitP95: min 112.3s / median 123.9s / mean 123.9s / max 139.2s
  设计值 128.9s；±1% 带内 26/200 个种子；seed 1 = 113.7s（-11.77%）
```

即：**设计表里的 1295.4s 落在该抽样的高端尾部（约 93 分位），不是中心值**；而 200 个种子的均值 1231.5s 仍比文档低 4.9%——说明文档那次抽样既没有固定种子，也没有声明抽样次数/种子，本身不可复算。固定种子后只能复现「一个合法抽样」，不能复现「那一次抽样」。→ H-1 要求把判据改写或把文档数字降级为单次抽样。

(2) **样本边界敏感性**（同一算法，只改 mtime 前 N 个会话）：

| N | turns | turnP50 | stepsP50 | toolTurnShare | queueP95 | steerP95 |
|---|---|---|---|---|---|---|
| 60 | 179 | 417704 | 36 | 0.4438 | 1036.996s | 72.456s |
| 80 | 319 | 359645 | 26 | 0.4737 | 1191.356s | 118.984s |
| 100 | 387 | 349593 | 23 | 0.4295 | 1244.887s | 125.136s |
| **120** | **407** | **358516** | **23** | **0.416** | **1216.910s** | **113.746s** |
| 140 | 427 | 359645 | 20 | 0.3972 | 1192.457s | 131.901s |
| 160 | 447 | 360904 | 20 | 0.3794 | 1172.076s | 142.422s |
| 200 | 554 | 317596 | 16 | 0.3956 | 1173.151s | 175.014s |
| 275 | 641 | 349593 | 15 | 0.3311 | 1259.016s | 183.491s |

细分窗口（112–128）里 turnP50 在 348056/349593/354989/358516 之间跳，stepsP50 在 127 才掉到 21。**设计值 352600 在当前 407 个 turn 的样本里根本不存在**（现有值只有 349593、354989、358516、358905），所以 turnP50 的 +1.68% 与 stepsP50 的 +9.5% 都应归因于**文档那次用的是另一份边界样本**，而不是实现口径错。这条同时是 H-2 的直接证据：样本不封样，指标就没有稳定含义。

### 5. 口径正确性核对

| §0.2 要求 | 实现 | 判定 |
|---|---|---|
| turn 时长 = `turn/start` → `turn/end`，**按事件顺序**配对 | `summarize` 先按 `session` 分桶，桶内 `sort((a,b)=>a.time-b.time)`，每桶一个 `openTurn`（stats.mjs:70-98） | ✅ 组内顺序配对；变异 a 红；真实 407 turn 与文档一致 |
| 工具 = `tool/call` → **同 callId** 的 `tool/result`；未配对不计时长也不计次数 | 只有 `calls.get(callId)` 命中才 `toolDurations.push`，`toolCalls = toolDurations.length`（stats.mjs:104-120, 168） | ✅ 测试 5（未配对 → `toolCalls 0`）；真实数据 `resultWithoutPending = 0` |
| callId 两种形状：`data.callId`（call）与 `data.message.toolCallId`（result） | `readCallId` 依次取 `d.callId`、`msg.toolCallId`、`src.callId`、`msg.callId`（sessions.mjs:107-114） | ✅ 变异 b 红（测试 8）；真实数据两种形状都能配上 |
| 插话等待（现状）= `turn/end.time - 到达点` | `queueWaits.push(end - at)`（stats.mjs:132-135） | ✅ |
| steer 下界 = **下一个 `step/start`** − 到达点；无后续用 turn 结束 | `for (const s of openTurn.steps) if (s >= at) { next = s; break }`，`next == null ? end : next`（stats.mjs:136-137） | ✅ 语义正确（含「同刻 step 也算」）；`SEED1.steerWaitP50/95` 金常量钉住 |
| 每 turn 10 个均匀随机到达点 | `arrivalsPerTurn` 默认 10（stats.mjs:62） | ✅（但 CLI 不暴露，见建议 2） |
| 分位 = 最近秩，不插值 | `Math.ceil(p*n)` 取真实样本（stats.mjs:18-26），与 `src/sys/metrics.js:33-41 nearestRank` **逐字一致** | ✅ 变异 d 红 5 条 |
| `turn/end.data.reason.kind` 六类 | `base.reason` 取 `d.reason.kind`，缺失/非串记 `'unknown'`（sessions.mjs:142-147）；`bumpReason` 用 `defineProperty` 防原型污染（stats.mjs:48-52） | ✅ 口径正确；防污染无测试（L-2） |
| 多帧 zstd 必须按魔数切帧逐帧解压 | `frameStarts` + `decodeFrames`，逐帧 `try/catch`，空串跳过（sessions.mjs:28-65） | ✅ 测试 6 双向负控（只解第一帧、整包解压都不足数）；变异 c 红 |
| 会话归属（跨会话必须分开） | `decodeSessionFile` 返回 header id 优先、目录名兜底（sessions.mjs:99-101）；`normalize` 挂 `session`（:133-134）；`summarize` 按 `session` 分桶 | ✅ 变异 a 红；真实数据 0 个重复 sessionId |
| **RNG 消费顺序与传入顺序无关** | 分桶 → `keys.sort()` → 桶内按 time 扫描（stats.mjs:150-153） | ✅ 机制成立；真实 120 会话整数组打乱后同 seed 输出**逐位一致**（`shuffle-equal true`）；同毫秒边界例外见 L-1 |

**RNG 顺序的额外证据**：把 46,626 条归一化事件用 seeded Fisher–Yates 打乱后 `summarize(events, {seed:1})` 与未打乱的 JSON **完全相同**（turns 407 / toolCalls 15289 / turnP50 358516 / queueWaitP95 1216910 / steerWaitP95 113746 全部一致）。真实数据里 46,516 个不同时刻中有 104 个「同毫秒多事件」组，打乱没有改变结果 → 今天没有踩到，但机制上排序只用 `time`，见 L-1。

**跨会话 turn 配对的修复是否彻底**（本卡重点）：彻底。证据三条——(i) 真实 120 会话 407 个 turn 全部配对（`backToBackStart 0 / endWithoutStart 0 / zeroOrNegDur 0`）；(ii) 变异 a 后同一份真实数据掉到 **283** turn、toolCalls 从 15293 掉到 10748（与源码注释「407→282、连带丢 4k 次工具调用」一致，差的 1 是活会话增长）；(iii) 桶内 `openTurn` 每桶重置，不存在跨桶残留。

**同类的第二处（我已实测其影响面，见 M-2）**：`calls` 映射是 `scan()` **外面**的全局 Map（stats.mjs:85），不像 `openTurn` 那样按 session 重置。真实数据里 13,648 个 callId 有 **1,645 个跨会话重复**（fork 会话复制了日志，如 `call_00_SZ7Z8ksPBT0xRgd7r3xg4452`）。我按「桶内 `calls`」重算一遍：`turns 407 / toolCalls 15292 / toolP50 361 / toolP95 27740 / toolTurnShare 0.4165 / queue、steer 分位完全一致` —— **今天零影响**；插桩统计跨会话命中 `crossMatch = 0`、扫描结束残留 pending 仅 2 个。所以是**潜伏缺陷**，不是现行错误，但仍属「同一类问题」，建议一行修掉（把 `calls` 移进 `scan()`）。

### 6. 边界与 CI 友好性

| 场景 | 实测结果 | 判定 |
|---|---|---|
| 空目录（存在但无会话） | `{"skipped": true, "reason": "no sessions dir"}`，**exit 0** | ✅ |
| 目录不存在 | 同上，**exit 0**（stderr 为空） | ✅ |
| 坏行 | `badLines: 1`，其余 2 条事件保留，exit 0 | ✅ 计数不静默 |
| 非 zstd（无魔数的明文 JSONL） | `frames: 0`，事件照读（2 条） | ✅ 兜底可用 |
| 多帧文件 | `frames: 2`，4 条事件全读 | ✅ |
| 没有 header id 的会话 | 用目录名当 sessionId（测试 6 断言） | ✅ |
| 缺 zstd 能力 | `requireZstd()` 抛 `需要带 zstd 的 Node（zlib.zstdDecompressSync，Node >= 22.15）；当前 v22.23.4 没有该 API`；`baseline` 打到 stderr `baseline 失败: …` 并 **exit 1** | ✅ 可读、非静默 |
| `--limit 0` / `--bogus` | `baseline 失败: --limit 必须是 >= 1 的整数` / `未知参数: --bogus`，exit 1 | ✅ |
| tests 是否依赖 `~/.dsh` | 假 HOME（`USERPROFILE=/tmp/fakehome HOME=/tmp/fakehome`）仍 13 pass / 1 skip；`LYSMOR_SESSION_DIR` 未设或指向空目录 → 集成用例 **skip 而非 fail**；指向真实目录 → 14 pass（真跑：5 会话/1935 事件/2647 帧） | ✅ 判据成立 |
| 注入无 zstd 的方式 | 我删 `zlib.zstdDecompressSync` 制造「低版本 Node」；注意 plain-JSONL 分支**不需要** zstd，仍可工作（设计如此） | ⚠️ 只覆盖了伪低版本，未在真 Node < 22.15 跑（见未覆盖 3） |

### 7. 设计对照表（§0.5 尺子 1 逐条）

| 设计要求 | 实现 | 判定 |
|---|---|---|
| 输入：DSH session log（只读） | `decodeSessionFile` 只 `readFileSync`；`baseline.mjs` 不写任何文件（头注释与实际一致；我跑完 `git status` 无新文件，除临时输出已删） | ✅ |
| 输出：`T_ack`/`T_eff`/`queue_wait`/`steer_wait`/静默占比/误播率/作废率 | 只实现 `queue_wait`/`steer_wait`（+turn/tool/step/reasons）。**`T_ack`/`T_eff`/误播率/作废率/静默占比均未实现** | ⚠️ 部分（M0 范围可接受，但需在设计里标明「尺子 1 的 4 项待 M1/M2」） |
| 实现：`tests/replay/` 纯函数 + 假 agent，不依赖浏览器 | 4 个文件、纯函数、零依赖、不涉浏览器；无假 agent（不需要） | ✅ |
| 判据：同一剧本两次运行结果完全一致（无随机种子泄漏） | 合成夹具上成立（测试 4/12 + 变异 a/b/c/d 全部真红）；真实目录上只在静止窗口成立（H-2） | ⚠️ 部分 |
| 判据：基线脚本固定种子后应复现 1295.4s±1% | seed 1 = 1216.9s（-6.06%）；200 种子中 15 个落在 ±1% 带 | ❌ 不成立（H-1） |
| 进 CI | `node --test tests/` 191 条全绿且不碰 `~/.dsh`；`baseline.mjs` **无自动化测试**（M-3） | ⚠️ 部分 |
| 附录 A 脚本要点 | 切帧、turn 区间、callId 形状、10 点/轮、steer 下界逐条对齐；分位额外钉成「最近秩」 | ✅ |

## 问题清单

### blocker

无。

### high

**H-1 §0.5 判据「固定种子复现 §0.3 ±1%」不成立，且交付物没有把这条差异写成结论**
- 证据：seed 1 下 13 个可比指标 7 个超 ±1%（`queueWaitP95` -6.06%、`steerWaitP95` -11.77%、`stepsP50` +9.5%、`steerWaitP50` +4.7%、`toolTurnShare` +2.2%、`turnP50` +1.68%、`toolCalls` +1.03%）。200 种子实测：`queueWaitP95` 中心 1231.5s、区间 1153.9–1331.5s，文档 1295.4s 在约 93 分位，±1% 带内仅 15/200；`steerWaitP95` 仅 26/200。
- 判断：**这不是实现算错**（与抽样无关的 p99/max/含工具 turn p50,p95/90.9% 全部逐位吻合），而是**判据把一个「未固定种子的单次随机抽样结果」当成了可复现目标**。附录 A 只写「每个 turn 取 10 个均匀随机到达点」，没有种子、没有抽样次数，文档数字不可复算。
- 影响：任何后续发版按 §0.5 跑都会「红」，然后被人以「±1% 做不到」为由放宽到「大概差不多」，尺子失效——这正是 §0.5 想避免的。
- 处置（任一即可，建议一起）：(a) 把判据改成「同 seed 逐位一致 + N 个种子的中心值与区间」（本次实测可作基线：queue 中心 1231.5s、steer 中心 123.9s）；(b) 或明确写「文档 1295.4s 为单次抽样，回放判据为 ±10%」；(c) 在设计文档 §0.3 标注「随机抽样项，seed 敏感」。需与设计方确认后落字，本卡不能自行放宽。

**H-2 基线样本没有封样（非 hermetic），「两次运行逐字节一致」只在会话静止窗口成立**
- 证据：默认目录现在有 275 个会话，`--limit 120` 按 mtime 取，**本次审查会话自身就在窗口内且仍在追加**。13:07 两次背靠背 → sha 相同（`a6f02ae3…`）；13:22 再跑 → `22e61208…`，差异 `rawEvents 141140→141251`、`frames 54112→54157`、`toolCalls 15282→15293`、`toolP95 27720→27740`、`toolTurnShare 0.416→0.4165`。另：设计值 `turnP50 352.6s` 在当前 407 个 turn 的样本里**根本不存在**（现值 349593/354989/358516/358905），证明文档那次用的就是另一份边界样本。
- 影响：§0.5「进 CI、可复现」在默认目录上不成立；任何「对齐 §0.3」的结论都可能是样本漂移造成的假红/假绿。集成用例只断言 `turns >= 1`，不会红，但也就永远量不出漂移。
- 处置：在 `tests/replay/` 放一份 `manifest.json`（120 个会话目录名 + 每文件 sha256 + 采样顺序），给 `baseline.mjs` 加 `--manifest <file>`；默认目录的跑法保留，但在输出里加 `"hermetic": false` 或在文档里注明「数字会漂」。

### medium

**M-1 §0.3 有 6 个单元格不在 `baseline.mjs` 输出里，交付物无法自证对照**
- 缺：`turn p99/max`、`tool p99/max`、`含工具的 turn p50/p95`、`含工具的 turn 占比 90.9%`。我用同口径补算的结果与设计值**逐位一致**（4924.751s / 17428.857s / 120.099s / 600.938s / 400.005s / 2315.446s / 90.91%），但脚本本身吐不出来。
- 影响：验收只能靠「另外写脚本」，且 §0.3 的可比性靠人工记忆维持；M1 之后没人会记得补算。
- 处置：`summarize` 增出 `turnP99/turnMax/toolP99/toolMax/toolTurnP50/toolTurnP95/turnsWithToolShare` 七个字段（数据都在内存里，约 10 行），并在测试里补一组金常量。

**M-2 `calls` 映射是全局的（与刚修的 turn 配对同类），今天是潜伏缺陷**
- 位置：`stats.mjs:85` 的 `const calls = new Map()` 在 `scan()` 之外，跨会话共享；`openTurn` 是每桶重置的（:95），`calls` 不是。
- 证据：真实 120 会话 13,648 个 callId 中 **1,645 个跨会话重复**（fork 复制日志）。按 session 分桶重算 → 全部指标**完全一致**（15292/361/27740/0.4165）；插桩统计 `crossMatch = 0`、结束后残留 pending = 2。
- 影响：无现行错误；但只要出现「某会话的 call 没有 result + 另一会话有同 id 的 result」（fork 场景很容易造），就会配对错、把工具时长记到别人的 turn 上，且**没有任何测试会红**。
- 处置：把 `calls` 移进 `scan()`（`scan` 内 `const calls = new Map()`），并在跨会话测试里加一条「A 遗留未完成 call + B 同 callId，toolCalls 不得为 1」。

**M-3 `baseline.mjs` 零自动化测试（唯一可执行入口）**
- 证据：`grep -rn 'baseline' tests/*.test.mjs tests/replay/replay.test.mjs` 无命中；`skipped:true` + exit 0 的契约、`badLines` 汇总、`--limit/--seed` 校验、`no zstd → exit 1` 全部靠本次手测（结果都正确）。
- 影响：CI 里没有任何东西守着这个入口；一旦它静默退化成「目录不存在就 exit 1」或「badLines 不算」，`node --test tests/` 仍全绿。
- 处置：新增 `tests/replay/baseline.test.mjs`，用 `child_process.spawnSync(process.execPath, ['tests/replay/baseline.mjs', '--dir', tmp])` 跑真进程，断言：空目录 exit 0 + `skipped:true`；坏行 fixture `badLines:1`；缺 zstd（通过 `--require` 或 `NODE_OPTIONS` 注入删 API 的 preload）exit 1 且 stderr 含「需要带 zstd 的 Node」；`--limit 0` exit 1。约 60 行。

### low

**L-1 排序只用 `time`（稳定排序保留输入顺序），`normalize` 丢弃了 `seq`**
- 位置：`stats.mjs:91` `sort((a, b) => a.time - b.time)`；`sessions.mjs` 的 `normalize` 不带 `seq`。
- 证据（合成）：`[start@0, end@10, start@10, end@20]` → turns 2（10ms 两轮）；把同毫秒的两条换序成 `[start@0, start@10, end@10, end@20]` → turns 1。即**同毫秒的 turn/end 与 turn/start 会让结果依赖传入顺序**。真实数据打乱后一致（104/46516 同毫秒组里没有这种组合），所以是运气边界。
- 处置：`normalize` 保留 `seq`，排序键改 `(a.time - b.time) || (a.seq - b.seq)`（缺 seq 时回退 0），并补一条「同毫秒换序结果不变」的测试。

**L-2 `bumpReason` 的防原型污染加固没有测试（变异 e 全绿）**
- 位置：`stats.mjs:48-52`。去掉 `Object.defineProperty` 改成裸赋值后，14 条全绿。
- 影响：加固是**有意为之**（`reason.kind` 来自不可信日志），却没有负控；后来者重构时很容易把它改回 `reasons[key] = …`（`__proto__` 会改原型），而测试不会红。
- 处置：补一条 `summarize` 测试喂 `reason: '__proto__'`/`'constructor'`，断言 `Object.getPrototypeOf(reasons) === Object.prototype`、`reasons.__proto__ === '…'` 且计数为 1。

**L-3 `tests/index.js:8` 的「等价性」注释与实测不符**
- 位置：`tests/index.js:8`「`node --test tests/` 与 `node --test "tests/*.test.mjs"` 的用例数/通过数一致」。
- 实测：`tests/` = 191/190/0/1；`"tests/*.test.mjs"` = **177/177/0/0**（glob 不含 `tests/replay/` 的 14 条，且少 1 个 skip）。契约命令本身没问题（`tests/` 与 `tests/index.js` 都是 191），是注释写错了。
- 处置：把注释改成实测数字，或改成「`tests/` 覆盖 191 条，其中 14 条在 `tests/replay/` 子目录（glob 不含）」。

**L-4 `stats.mjs:69` 注释里的「407→282」已是历史值**
- 实测（当前 120 会话）：常量键 → turns **283**、toolCalls 10748。差 1 是活会话增长所致，说明这类具体数字会漂。建议改成定性描述（「掉到 2/3 左右，连带丢 4k+ 工具调用」），或标注测量日期。

## 未覆盖与建议

1. **未覆盖：封样与 CI 接线**。本次所有「对齐 §0.3」的对比都在活目录上跑，因此既有真漂移也有抽样噪声。建议先做 H-2 的 `manifest.json` + `--manifest`，再谈是否把 `baseline --dir <frozen>` 接进 CI。
2. **未覆盖：`T_ack`/`T_eff`/静默占比/误播率/作废率**（§0.5 尺子 1 的输出清单里有 4 项没实现）。M0-3 只做了 queue/steer 这一半，属范围问题，但应在设计文档或 README 里显式登记「尺子 1 剩余 4 项待 M1/M2」，否则会被当成「尺子 1 已完成」。
3. **未覆盖：真 Node < 22.15**。我只用「删 `zlib.zstdDecompressSync`」伪造低版本（错误信息与 exit code 都对），没有真跑旧版本运行时；`MIN_NODE = '22.15'` 是常量，没有代码从 `process.versions` 校验实际版本（也不需要——API 存在性检测更可靠）。
4. **未覆盖：假魔数出现在压缩载荷里的自愈**。`decodeFrames` 明确选择「不合并自愈」（宁可少一帧也不吞后续帧），注释给了实测 0/8k 帧；我没有刻意构造这种样本。属**已声明的残余风险**，可接受，但建议加一条「构造含假魔数的帧 → 只少一帧、不抛错」的负控，把已知风险钉住。
5. **未覆盖：跨会话重复 sessionId**（两个文件同 header id 会合并成一个桶，等价于把 turn 配错）。今天 `dupIds = 0`，但 fork 场景理论上可能；建议 `baseline` 里对重复 sessionId 计数并在输出里暴露（`dupSessionIds`），或断言为 0。
6. **建议修复顺序**：H-1（判据落字，需设计方确认）→ H-2（manifest 封样）→ M-1（补 7 个输出字段，含测试）→ M-2（`calls` 分桶 + 回归）→ M-3（`baseline.test.mjs`）→ L-1（seq tie-break）→ L-2（原型污染负控）→ L-3/L-4（注释改数字）。H-1/H-2 决定「尺子能不能用」，其余都是小改动。

**转 pass 的最小条件**：(i) `--limit 120 --seed 1` 在**封样清单**上两次运行逐字节一致（含清单 sha），且 CI 里能在封样上复跑；(ii) §0.3 的全部单元格都能由 `baseline.mjs` 自己输出（M-1）；(iii) 文档/README 里写明随机抽样项的判据（H-1 的 a/b/c 之一）；(iv) `calls` 按 session 分桶（M-2）并有回归。
