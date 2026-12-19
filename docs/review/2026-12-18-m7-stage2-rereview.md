# M7 Stage 2 返工复核报告（H-4 长回复朗读上限）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- **复核对象**：`dsh-plugin/lysmor-companion` 未提交返工工作树（HEAD `96abe92e24060f58bb87bba77fdb6308bcb712c0`）
- **原审查报告**：`docs/review/2026-12-18-m7-stage2-review.md`（结论 `needs_revision`：M1 + L1/L2/L3/L4）
- **返工摘要来源**：lead 复核请求 + 工作树 `git diff` + 源码/测试逐行核对
- **结论**：**PASS**（M1、L1、L2 均已关闭；无新增回归；L3、L4 维持非阻塞信息项）
- **复核边界**：除本报告外未修改 `src/`、`tests/` 或其它 `docs/`；未提交 git；负控临时变异全部按字节恢复并哈希校验一致。

## 1. 结论摘要

| 项目 | 结论 | 复核依据 |
| --- | --- | --- |
| M1 孤儿流 `turn=null` 预算绕过与清理残留 | **已关闭** | `speechCharsSpent` 对数字 turn 计入同 sid 的 `na` 条目；前缀路径同样纳入 `na`；`clearSpeechTurn`/`abortSpeechForFailedTurn` 清理本轮 key + `na` 并保留其它数字 turn；独立探针与回归用例均通过；负控 A/B 均真红 |
| L1 `speakMaxChars` 布尔/非数值脏值归一 | **已关闭** | 独立严格归一（非数值/布尔/对象/数组/null/空白/非纯数字串回落 800）；`currentSpeakMaxChars` 仅接受有限数字；配置用例、独立 45 项探针、真实 `loadConfig` 活配置均验证；负控 C 真红 |
| L2 H-4 f 测试 metrics 快照恢复 | **已关闭** | 测试先快照 `metrics.samples()`，`finally` 中 `reset` 后按原序 `record(stage, ms, meta)`；未直接清空其它打点；`samples()` 返回副本 |
| L3 `chars` 为 UTF-16 长度 | 非阻塞信息项，可接受 | 预算按 Unicode 码点，`chars` 仅诊断字段；播放/写回一致 |
| L4 filler nudge 不经预算 | 非阻塞信息项，可接受 | `progress.nudgeEnabled` 默认 false，nudge 非回复正文；极端口径差异仅 10 字，建议后续显式记录口径 |
| 定向测试 | **192 / 192 pass**（9 文件，exit 0） | `.out/rev-m7-2/rereview-directed.log` |
| 全量测试 | **945 tests / 944 pass / 1 skip / 0 fail**（exit 0） | `.out/rev-m7-2/rereview-full.log` |
| 独立探针 | W 66/66 + 对抗用例 0 失败；T 8/8；补充 45/45 | `rereview-probe-w.log`、`rereview-probe-talk.log`、`rereview-extra.log` |
| 变异负控 | 3 组均真红，恢复后 12 文件 sha256 与变异前逐字节一致 | `rereview-neg-a/b/c.log`、`rereview-hashes-before/after.txt` |

## 2. 返工改动核对

### 2.1 M1：孤儿 `turn=null` 流预算计入与清理

已核对 `src/index.js`：

- `enqueueSentences` / `speechCharsSpent`（约 L2047-2148）：数字 turn 统计时 `includeOrphanNa = tk !== 'na'`，把同 sid 的 `na` 已入队条目计入 `spent`；`na` 条目若 `truncated` 则返回 `cap` 封口，避免孤儿流截断后数字 final 再从 0 预算追加。
- `enqueueTurnFinalText` 前缀快速路径（约 L2475-2515）：`queuedJoined` 同时拼接同 turn key 与同 sid `na` 条目（按 Map 入队顺序）；若为 final 清理文本前缀，仅把后缀交给 `enqueueSentences`，并再次受同一剩余预算约束；`abortSpeechForFailedTurn`（约 L2185-2207）与 `clearSpeechTurn`（约 L2559-2578）均清理本轮 key 与 `na`，不删除其它数字 turn 的入队条目，同时清理 `spokenByTurn`/`sentenceSeqByTurn` 的 `na` 键。
- 新增回归用例 `tests/speak-cap.test.mjs` L385-443 两条：
  - `H-4 M1 孤儿流(turn=null) + 数字 turn final 同文：共享预算 ≤800、无重复、写回完整`
  - `H-4 M1 写回清理 na 孤儿条目，后续数字 turn 与新孤儿 chunk 预算不被永久封口`
- 独立探针实测（旧报告的对抗场景）：`ORPHAN_NULL_STREAM_CP=781`、`ORPHAN_TOTAL_SPOKEN_CP=781`（`nullPart=781 turn301Part=0`），写回后 `queuedBySession.has=false nullEntries=0`。
- 额外独立场景（未截断短孤儿流先入队，再数字 final 同文）：孤儿 13 cp + 数字后缀 787 cp，总入队 800 cp，为清理后 final 的纯前缀且前缀文本只出现 1 次；写回 outbox 保存完整 final；清理后无 `na` 残留；下一数字 turn 重新获得 781 码点句末预算；下一孤儿 chunk 也可正常入队。
- 说明：`clearSpeechTurn` 按 sid 清理 `na` 条目依赖当前事件模型“同一 session 单活跃 turn/流”的前提；本轮定向/全量/探针未观察到并发 turn 交错导致的新问题。

### 2.2 L1：`voice.speakMaxChars` 严格归一

已核对 `src/config.js`：

- DEFAULTS 默认 800（L90）；`NUM_RANGES` 保留登记但归一主循环跳过该键（L321-322），由独立块（L337-352）处理。
- 仅接受有限数字或 trim 后纯数字字符串（正则 `^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$`）；布尔/对象/数组/null/空白/非纯数字串（如 `abc`、`0x10`、`1e3`）回落 800 并写 `fix`；数字及纯数字字符串按 `round` + `[0, 20000]` 夹取，`0`/`'0'` 保留为不限制。
- `currentSpeakMaxChars`（`src/index.js` L2121-2130）仅接受 `typeof raw === 'number' && Number.isFinite(raw)`，否则 800；负数 clamp 0、>20000 clamp 20000、`0` 不限制。
- 新增/相关用例：`tests/config.test.mjs` L528、L572（布尔/对象/数组/非数字串回落 800；数字/字符串取整与夹取；v4 迁移 `false/true` 不变成 0/1）。
- 独立探针 10 个脏值全部 `-> 800 + fix`；合法值 `0 -> 0`（无 fix）、`'0' -> 0`、`'1200' -> 1200`、`' 800.6 ' -> 801`、`800.4 -> 800`、`-10 -> 0`、`99999 -> 20000`、`20000/800` 无 fix；v4 `false/true -> 800`。
- 真实 `loadConfig` 活配置：`false`、`true`、`'abc'`、`'x'` 均按默认 800 封顶（781 码点句末前缀）；`' 1200 '` 归一为 1200 后封顶到 1181 码点；每轮 outbox 仍保存完整 final。

### 2.3 L2：H-4 f 测试 metrics 快照恢复

- `tests/speak-cap.test.mjs` L566 在插件加载前快照 `metrics.samples()`；`finally` L588-596 中 `resetMetrics()` 后逐条 `record(sample.stage, sample.ms, sample.meta)`，恢复既有样本而非直接丢弃全局打点。
- 已核对 `src/sys/metrics.js`：`samples()` 返回环形缓冲的只读副本（`stage/ms/ts/meta` 均复制，`meta` 浅拷贝）；`record` 重新走 `sanitizeMeta`。独立验证 `reset + replay` 后 `count/stage/ms/meta` 与快照一致。
- 唯一差异：`record` 会以当前 `Date.now()` 重新打 `ts`；`snapshot()` 聚合不使用 `ts`，且 H-4 f 位于该文件末尾，不构成回归或泄漏。该点作为非阻塞说明记录。
- 结论：L2 修复合理，未发现把其它计数清空或影响后续用例的问题。

## 3. 测试证据

### 3.1 定向测试（9 文件，返工后）

```text
node --test tests/speak-cap.test.mjs tests/config.test.mjs tests/config-v4.test.mjs tests/speech-wiring.test.mjs tests/interjection-order.test.mjs tests/playback-client.test.mjs tests/barge-gate.test.mjs tests/addressee-wiring.test.mjs tests/metrics.test.mjs
# tests 192
# pass 192
# fail 0
# skipped 0
# duration_ms 6908.2821
exit 0
```

日志：`.out/rev-m7-2/rereview-directed.log`

### 3.2 全量测试

```text
node --test tests/
# tests 945
# pass 944
# fail 0
# skipped 1
# duration_ms 52394.8018
exit 0
```

结果与 lead 提供的实施者自述一致（945/944/1/0）。日志：`.out/rev-m7-2/rereview-full.log`

### 3.3 恢复后复跑

三组负控恢复并校验哈希后，复跑 `tests/speak-cap.test.mjs tests/config.test.mjs tests/config-v4.test.mjs`：**56 tests / 56 pass / 0 fail**，exit 0。日志：`.out/rev-m7-2/rereview-postrestore.log`

## 4. 独立探针证据

| 探针 | 结果 | 关键断言 / 输出 | 日志 |
| --- | --- | --- | --- |
| `probe-w.mjs`（真实 `apply` + 真实 HTTP 路由 + 真实事件/outbox） | core **66/66 pass**，`advFail=0` | 旧对抗场景孤儿 781 码点 + 数字 final 总朗读 781（`nullPart=781 turn301Part=0`）；写回后 `queuedBySession.has=false nullEntries=0`；a-e/g/f/T/emoji 等核心契约全部 PASS | `.out/rev-m7-2/rereview-probe-w.log` |
| `probe-talk.mjs`（假 agents talk host + 真实 `/voice/say`） | **8/8 pass** | T 线 1056 cp 全文入队 `lane=talk kind=chat`，无截断字段、无 work 项、无 `speech/queued`/`speech/truncated` W 事件；响应 talk.ok=true / 全文 | `.out/rev-m7-2/rereview-probe-talk.log` |
| `rereview-extra.mjs`（补充独立探针，45 项） | **45/45 pass** | 短孤儿 13 cp + 数字 final = 总 800 cp、纯前缀、无重复、写回完整、清理无 na、后续 turn 781 恢复、新孤儿可入队；配置 10 脏值 + 合法值边界 + 真活配置 `false/true/'abc'/1200/x`；metrics 快照重放 stage/ms/meta 一致 | `.out/rev-m7-2/rereview-extra.log` |

补充探针场景输出摘录：

```text
extra: short orphan + numeric final total <= 800 and > short prefix :: 800 suffix=787
extra: combined spoken is pure prefix of cleaned final :: joinedEnd=限。第039句测
extra: prefix text occurs exactly once (no duplicate) :: 1
extra: cleanup after writeback has no na residual :: 0
extra: next turn 402 fresh 800 budget :: 781
live: speakMaxChars=false -> capped clean 781 :: 781 vs 781
live: speakMaxChars=true -> capped clean 781 :: 781 vs 781
live: speakMaxChars=" 1200 " -> capped clean 1181 :: 1181 vs 1181
EXTRA_SUMMARY total=45 pass=45 fail=0
```

说明：`rereview-extra.mjs` 是本次复核自建的等价独立探针，放在允许的 `.out/rev-m7-2/` 下落点，不进入源码或测试集。

## 5. 变异负控（真做 → 跑测 → 恢复 → sha256 校验）

备份目录：`.out/rev-m7-2/rereview-backup/`（`index.js.orig`、`config.js.orig`、`speakcap.js.orig`）。

| 组 | 临时变异 | 运行与红证据 | 恢复 |
| --- | --- | --- | --- |
| A | `src/index.js` `speechCharsSpent` 中 `const includeOrphanNa = tk !== 'na'` → `false`（不再把 `na` 计入数字 turn） | `node --test tests/speak-cap.test.mjs` exit 1；`not ok 12 - H-4 M1 孤儿流(turn=null) + 数字 turn final 同文`；**expected 781 / actual 1581**；16 tests / 15 pass / 1 fail | 从备份恢复；sha256 `c7ee7200…fa57f3` 与变异前一致；日志 `rereview-neg-a.log` |
| B | `src/index.js` `clearSpeechTurn` 删除条件从“本轮 key 或 `na` 均删除”改为“仅删除本轮 key”（保留 `na` 孤儿条目） | `node --test tests/speak-cap.test.mjs` exit 1；`not ok 13 - H-4 M1 写回清理 na 孤儿条目，后续数字 turn 与新孤儿 chunk 预算不被永久封口`；**expected false / actual true**（`queuedBySession.has(sid)` 仍为 true）；16 tests / 15 pass / 1 fail | 从备份恢复；sha256 `c7ee7200…fa57f3` 一致；日志 `rereview-neg-b.log` |
| C | `src/config.js` 严格归一分支把布尔纳入数值分支（`typeof raw === 'boolean'` 经 `Number(raw)`），回到 `Number(false)=0` / `Number(true)=1` | `node --test tests/config.test.mjs` exit 1；`not ok 25 - M7 Stage 2 L1 voice.speakMaxChars：布尔/对象/数组/非数字串回落 800…`；**expected 800 / actual 0**；25 tests / 24 pass / 1 fail | 从备份恢复；sha256 `62c7df6c…86e15d` 与变异前一致；日志 `rereview-neg-c.log` |

另：`speakcap.js` 本次复核未变异，仅作备份与哈希基线核对；三组负控均真实改变了判据相关行为，未修改测试文件。

### 5.1 恢复校验

`rereview-hashes-before.txt` 与 `rereview-hashes-after.txt` 对 12 个文件逐一比对：**HASH_AFTER_IDENTICAL_TO_BEFORE=YES (12 files)**。

关键恢复后 sha256：

| 文件 | sha256 |
| --- | --- |
| `src/index.js` | `c7ee7200a218f60ccd961436f700e8baa873de271a63be984a67ad70d3fa57f3` |
| `src/config.js` | `62c7df6c59d16c4fa313b4bfe9e634e359beea1e337afb13287e471748a6e15d` |
| `src/speech/speakcap.js` | `925c88de038eb2241f5685fcee6ace6e116d9a9dbdec1c4a5df3866f260e91b3` |
| `tests/speak-cap.test.mjs` | `6e556540face1581acb76f241bb06230ca545d0f3984a342291d251638ae1149` |
| `tests/config.test.mjs` | `fb137c5b0b6fb327a5bb0407224869d5bddaaf3bdf07432f4690515a8c1583e8` |
| `tests/config-v4.test.mjs` | `cd02625ca231e4533f3d9c39f651f6c167e18d1e999c102ed0b9731a9723a2a8` |

恢复后 `git status --porcelain=v1` 仍为原 4 个修改文件（`src/config.js`、`src/index.js`、`tests/config.test.mjs`、`tests/index.js`）+ 原新增未跟踪 `src/speech/speakcap.js`、`tests/speak-cap.test.mjs` + 原 `docs/review/2026-12-18-m7-stage2-review.md`（及环境已有 `data/`、`runtime/fish_runtime.bak-20261214-162918/`）；本次仅新增本复核报告。`git diff --stat` 与返工基线一致：`src/config.js +21`、`src/index.js +130/-5`、`tests/config.test.mjs +67`、`tests/index.js +1`。

## 6. L3 / L4 信息项复核

- **L3（可接受，非阻塞）**：`chars` 字段仍为 UTF-16 `text.length`，预算/截断按 Unicode 码点计；emoji 场景连接后总 `chars` 可大于 800，但实际送入 TTS 与 outbox 写回均一致，不拆代理对。`chars` 仅用于诊断/事件 payload，不参与预算。建议后续注释或补一份 `codePoints` 口径，不阻塞。
- **L4（可接受，非阻塞）**：`progress.nudgeEnabled` 默认 false；filler nudge 由 `queueSpeak` 单独入队，不走 `enqueueSentences` 预算。它是进度提示而非长回复正文；即便开启，单条固定 10 字也可能让“严格全部工作队列字符”达到 810。建议在口径文档中明确“`speakMaxChars` 只约束回复正文句子”，或后续统一计费；不阻塞 H-4 交付。
- 未发现新增的 M 级或 L 级缺陷。

## 7. 问题清单（返工后）

| 编号 | 级别 | 状态 | 说明 |
| --- | --- | --- | --- |
| M1 | medium（原） | **CLOSED** | 孤儿 `turn=null` 流预算/清理已修复；负控 A/B 真红；探针对抗场景转 PASS |
| L1 | low（原） | **CLOSED** | 布尔/非数值归一回落 800；真实活配置验证；负控 C 真红 |
| L2 | low（原） | **CLOSED** | metrics 快照恢复，不全局丢失其它打点；独立重放验证；仅 `ts` 重打（非阻塞） |
| L3 | low/info | 接受 | UTF-16 诊断口径差异；预算按码点；不阻塞 |
| L4 | low/info | 接受 | filler nudge 不计回复正文预算；默认关闭；建议口径文档化 |

**最终结论：PASS。**

## 8. 本复核证据文件索引

均位于 `dsh-plugin/lysmor-companion/.out/rev-m7-2/`：

- 日志：`rereview-directed.log`、`rereview-full.log`、`rereview-probe-w.log`、`rereview-probe-talk.log`、`rereview-extra.log`、`rereview-postrestore.log`、`rereview-neg-a.log`、`rereview-neg-b.log`、`rereview-neg-c.log`
- 哈希：`rereview-hashes-before.txt`、`rereview-hashes-after.txt`
- 备份：`rereview-backup/index.js.orig`、`rereview-backup/config.js.orig`、`rereview-backup/speakcap.js.orig`
- 本次自建补充探针：`rereview-extra.mjs`
