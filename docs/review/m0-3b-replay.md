# M0-3 离线回放基线 复审报告（返工，rev-m0-3b）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象（sha256 为本次审查全程核对过的快照；实测于 Node v22.23.4）
  - `dsh-plugin/lysmor-companion/tests/replay/stats.mjs`（12031 B，`06ddb4b266c61245cca9ba85c8935053825f161c7b6fa4714edff9bdf2286228`）
  - `dsh-plugin/lysmor-companion/tests/replay/sessions.mjs`（8533 B，`e60b7ece0e452a4b89b670009bc7a2b044aa2614ae1eece8c41c2f58af351b6d`）
  - `dsh-plugin/lysmor-companion/tests/replay/baseline.mjs`（11383 B，`292f85e7d4c9e7a11ad883ea3b16892a1cbb9551d8161ebf4bbcf9d53b705e4c`）
  - `dsh-plugin/lysmor-companion/tests/replay/replay.test.mjs`（19676 B，`e1743d1f0abe21d2c00bec1b7ac8b66c7cfbb8ae627696fe432b48f5a312f4e9`）
  - `dsh-plugin/lysmor-companion/tests/replay/baseline-cli.test.mjs`（7739 B，`f83f4edd22d0eca0e72c152756d69c014a611aa2c1160134e4d9a44da4cd048e`）
  - `dsh-plugin/lysmor-companion/tests/replay/README.md`（3995 B，`3a5b6e14e5f066650e93307d1c0e70d0b81eae0d70e509d7e29b9aac06f3c398`）
  - `dsh-plugin/lysmor-companion/tests/index.js`（已登记 `replay/replay.test.mjs` 与 `replay/baseline-cli.test.mjs`，`97e6736d3d19cab460d8ea867b07c88ebe74390bb3160fee0f4b38bbcafb59a0`）
- 设计依据（2026-12-17 修订版）：`docs/research/2026-12-17-system-refactor.md` §0.2 注、§0.3、§0.4 样本可变性注、§0.5 尺子 1 三条判据、§8.2 S-00
- 上轮报告：`docs/review/m0-3-replay.md`（2 high / 3 medium / 4 low）
- 审查日期：2026-12-17

> 工作树说明：本次只对 `tests/replay/stats.mjs`、`tests/replay/baseline.mjs` 做变异实验并逐字节恢复（恢复后 sha256 与快照一致，见 §3）；未改 `src/`、`tests/`（净零）、未提交 git；临时脚本与夹具全部建在 `os.tmpdir()`，跑完已清理。

## 结论

**needs_revision**（无 blocker）。

两项 high（判据、封样）与 M-2、M-3、L-1、L-2、L-3 已关闭，封样闭环、变异负控与独立重算都拿到了硬证据；**但还差两处**：

1. **M-1 未完全关闭（medium）**：上一轮点名缺 7 个 §0.3 单元格，本次补齐 6 个（`turnP99/turnMax/toolP99/toolMax/toolTurnP50/toolTurnP95`），但 **「含工具的 turn 占比 90.9%」仍然不在输出里**——补的 `toolTurnSharePct` 是「工具占工具轮时长 40.7%」那一行的百分数，不是这一格。独立重算：370/407 = 90.91%，输出无任何字段可读出它。
2. **新发现 high N-1**：修订后的 §0.5/S-00 判据「非抽样指标对 §0.3 ±1%」**不可执行**——§0.3 的参考样本没有入库封样清单，且已不可复现（按 mtime 倒序累加 rawEvents，**没有任何前缀命中 138,979**：累到第 102 个文件已是 139,051，说明原 120 个文件在快照之后被追加改写）。在今天的 120 会话上，16 个结构格里有 **6 个超出 ±1%**（见 §4）。这一步需要主控/设计方裁定（入库清单并重基线，或改写判据），不是改代码能关的；但在裁定之前 S-00 无法跑绿。

代码侧质量结论：**封样机制实现正确**（同 manifest + 同 seed 逐字节一致，篡改/缺失 exit 2 且 stdout 为空，manifestSha 与清单文件 sha 一致）；**统计口径与输出自洽**（我另写一份不复用 `summarize` 的独立实现重算 16 项，与 baseline 输出逐位一致）；上轮 4 组变异之外我实做了 3 组指定变异 + 2 组补充变异，除「seedDistribution 塌成 seed=1」这一条外全部真红。

## 1. 测试基线

```
cd dsh-plugin/lysmor-companion
node --test tests/replay/replay.test.mjs tests/replay/baseline-cli.test.mjs
# tests 21 / pass 20 / fail 0 / skipped 1   （唯一 skip = 集成用例，未设 LYSMOR_SESSION_DIR）

node --test tests/
# tests 223 / pass 222 / fail 0 / skipped 1

node --test "tests/*.test.mjs"
# tests 202 / pass 202 / fail 0 / skipped 0   （与 tests/index.js 注释里的 223/202 一致，L-3 已核实）
```

replay 两文件从 14 条增到 21 条：replay.test.mjs 17 条（+3：跨会话同 callId、seq 定序、原型污染），baseline-cli.test.mjs 4 条。

## 2. 封样闭环证据

### 2.1 夹具（我自建，os.tmpdir）

3 个会话目录 `a/b/c`，每份 `session.v4.jsonl.zstd` 由 `zlib.zstdCompressSync` 生成 **两帧**（帧 1：session + turn/start + step/start；帧 2：tool/call + tool/result + turn/end）。共 6 帧 21 事件。

| 步骤 | 命令 | 结果 |
|---|---|---|
| 写清单 | `baseline.mjs --dir <fixture> --write-manifest m.json` | exit 0；stdout sha256 `d82bd66aeb66a97fefb4231693d089340fbe66406ccfb9eb74f6a14c3d11c705` |
| 按清单跑 1 | `baseline.mjs --manifest m.json` | exit 0；stdout sha256 `d82bd66a…c705` |
| 按清单跑 2 | `baseline.mjs --manifest m.json` | exit 0；stdout sha256 `d82bd66a…c705` |
| 逐字节比对 | — | **r1 == r2 == write-manifest 那次输出（IDENTICAL）** |
| manifestSha | 输出 vs `sha256(m.json)` | `f4a7d416a82651464d3eaba953651e4eb059fe373e3f98f4581b07efd4f3397a`，**两者相等** |
| 输出字段 | JSON | `frozen:true, warning:null, dir:null, limit:null, seed:1, manifestSha, manifestCreatedAt, manifestPath, sampleWindow:{files:3, from:"2026-12-17T05:24:35.842Z", to:"…35.844Z"}, seedDistribution:{seedFrom:1, seedTo:20, queueWaitP50:{min:1471,median:2099,max:2560}, queueWaitP95:{min:3414,median:3835,max:3982}, steerWaitP50:{min:1347,median:2099,max:2560}, steerWaitP95:{min:3414,median:3835,max:3957}}` |
| 篡改 1 字节 | 翻转 a 会话文件最后一字节，`--manifest m.json` | **exit 2**；**stdout 0 字节（无统计残留）**；stderr `baseline 失败: sha256 不匹配 …\sessions\a\session.v4.jsonl.zstd: manifest=ee2969c7… 实际=2dfd19cf…` |
| 还原后重跑 | — | exit 0，输出与 r1 逐字节一致 |
| 清单列的文件缺失 | 复制树到 machineB、删 machineA 后跑（手写清单位置） | exit 2；stdout 0 字节；stderr `manifest 列出的文件读不到 …` |
| 相对路径清单 | 手写 `path` 相对清单所在目录，**从另一 cwd（os.tmpdir）** 运行 | exit 0；turns 等指标与 r1 一致（解析正确） |

### 2.2 真实封样副本（120 会话）

从活目录 `~/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--` 用 `--limit 120 --write-manifest` 取最近 120 个，**复制到临时目录**并用相对路径手写清单（复现「封样副本」形态），再跑两次：

- 两次均 exit 0，**stdout 逐字节一致**，sha256 `d3b81c92d165ba3330cabefa92f4b3e0e51c7ba9f98edf4152e35974d12c652d`
- `manifestSha f322f266b10a8689fb885e07e53ff921d957a70f37e93620ad26c74835d464ad`；sessions 120 / rawEvents 142,317 / events 46,718 / frames 54,494 / badLines 0
- **独立重算**（自己分桶、按 time+seq 排序、最近秩分位，不调用 `summarize`）：`turns 407 / turnP50 358516 / turnP95 2156074 / turnP99 4924751 / turnMax 17428857 / toolCalls 15298 / toolP50 364 / toolP95 28049 / toolP99 120099 / toolMax 600938 / toolTurnP50 400005 / toolTurnP95 2315446 / toolTurnShare 0.4227 / stepsP50 23 / stepsP95 120 / reasons {completed:371, max-tokens:1, error:16, interrupted:3, aborted:8, blocked:8}` —— **与 baseline 输出 16 项全部 SAME**。
- 独立重算 **turnsWithTool = 370 / 407 = 90.91%**，输出里没有任何字段对应它（`Object.keys(out)` 无 `*WithTool*`）。

### 2.3 未封样（活目录）

`--dir <活目录> --limit 120 --seed 1`：exit 0；`frozen:false, manifestSha:null, manifestPath:null, dir:"C:/Users/Administrator/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--", limit:120, sessions:120, turns:407`；`warning` 原文：

> 样本来自活动会话目录（默认目录是活的，新会话会改变最近 120 个的集合）；CI 必须用 --manifest 冻结样本（--write-manifest 生成清单）。

→ 未封样时明确「活目录」+ 指向 `--manifest`，满足要求。另：在活目录上 `--write-manifest` 后连续 3 次 `--manifest` 在本次窗口内均 exit 0（窗口内无会话追加；跨分钟若样本文件追加则会 exit 2，这是封样应有的行为）。

## 3. 变异负控记录（真改源码、真跑、逐字节恢复）

备份 5 个测试文件到 `os.tmpdir()`，每组「改一处 → 跑对应测试 → 拷回备份 → sha256 比对」。

| # | 改动（真实改到源码） | 变异后 sha256 | 变红/变绿的测试 | 计数 | 恢复后 sha256 |
|---|---|---|---|---|---|
| a（指定） | `baseline.mjs`：`if (got !== entry.sha256) {` → `if (false && got !== entry.sha256) {`（禁用 sha 校验） | `2fde66fee069c98d355e401a5144b6ed1b0d6d2106bc0038c2bd69ea6dca00f9` | **红**：`not ok 4 - baseline CLI：manifest 里 sha256 被篡改 → exit 2` | tests 4 / pass 3 / fail 1 | ✅ `292f85e7…c4c` |
| b（指定） | `stats.mjs`：把 `const calls = new Map()` 从 `scan()` 里挪到外面（全局共享） | `a1b162bdd230c39b746dc832bec3c130092f0bd29965526380ad47cc8d65d654` | **红**：`not ok 14 - summarize：跨会话同 callId 不能互相覆盖（calls 必须按会话分桶）` | tests 17 / pass 15 / fail 1 / skip 1 | ✅ `06ddb4b2…6228` |
| c1（指定，细分变体） | `stats.mjs`：`seedDistribution` 循环里 `{ seed: s }` → `{ seed: 1 }`（元数据仍 seedTo=20，20 次抽样塌成同一次） | `e3b42a43a2222dc88a154a2b7d84df870acf517c6a3ecdd07030648321159af7` | **全绿**（21 / 20 pass / 0 fail / 1 skip）→ **新测试缺口 N-3** | 0 fail | ✅ `06ddb4b2…6228` |
| c2（指定，变体） | `stats.mjs`：`const seedTo = 20` → `const seedTo = 1` | `21dca2b1ee6d0287bfc89253ec3c9594642ff124d102c7e5089dee9ffb4a76cd` | **红**：`not ok 2 - baseline CLI：未给 --manifest 时明确「样本是活的、未封样」`（断言 seedTo=20） | tests 21 / pass 19 / fail 1 / skip 1 | ✅ `06ddb4b2…6228` |
| c3（指定，变体） | `stats.mjs`：删 `export` 改为普通函数（等价移除 seedDistribution） | `e314a4b7c7ce2048e4f3a96ea1f6470d90e71915e13d6a3b42b3817d2494c71e` | **红**：baseline-cli 4 条全红（`import { seedDistribution }` 报错） | tests 4 / pass 0 / fail 4 | ✅ `06ddb4b2…6228` |
| 补充 L-1 | `stats.mjs`：去掉 `compareEvents` 的 seq 第二键（`return 0`） | `f90e8029f0ba3a6f58f0aeebb52892ece8256b477641f91c61decea478c2f912` | **红**：`not ok 15 - summarize：同一毫秒的事件按 seq 定序` | tests 17 / pass 15 / fail 1 / skip 1 | ✅ `06ddb4b2…6228` |
| 补充 L-2 | `stats.mjs`：`Object.defineProperty(reasons, key, …)` → `reasons[key] = next` | `750bf37fe015c83ddbea4801db0d21f2714d90c75e2a3f6eac6cccf9e79a9ba5` | **红**：`not ok 16 - summarize：reasons 计数不能被 __proto__ / constructor 等键污染原型` | tests 17 / pass 15 / fail 1 / skip 1 | ✅ `06ddb4b2…6228` |

（上轮 4 组：分组键常量化、readCallId 收窄、切帧改整包解、最近秩改插值——本次未重复。恢复校验：`stats.mjs 06ddb4b2…`、`sessions.mjs e60b7ece…`、`baseline.mjs 292f85e7…`、`replay.test.mjs e1743d1f…`、`baseline-cli.test.mjs f83f4edd…`，全部与快照一致；恢复后重跑 21 条与 223 条均全绿。）

## 4. 与设计新判据的对照（§0.5 修订版 + S-00）

| 新判据 | 代码是否支持 | 本次证据 / 缺口 |
|---|---|---|
| §0.5-1 封样+定种：CI 用 `--manifest` 冻结文件清单（逐文件 sha256），同 manifest + 同 seed 两次运行**逐字节一致**；换样本须重新封样 | **支持** | 夹具与真实 120 封样副本均两次 stdout 逐字节一致；`manifestSha` 与清单文件 sha 相同；篡改/缺失 exit 2 且 stdout 0 字节。 |
| §0.5-2a 与抽样无关（turn/tool/step/reasons/份额/分位 p99/max）对 §0.3 ±1%（同批次样本内） | **输出字段支持，但判据不可执行** | 结构格缺「含工具 turn 占比 90.9%」1 格（M-1）。§0.3 的参考样本没有入库清单且不可复现：按 mtime 倒序累加 rawEvents 无任何前缀命中 138,979（第 102 个文件即 139,051）。今天的 120 会话上 16 个结构格里 **6 个超 ±1%**：`turnP50 +1.68%`、`toolCalls +1.14%`、`toolP50 +1.11%`、`toolP95 +1.63%`、`stepsP50 +9.52%`、`toolTurnShare +3.86%`（另 `reasons` completed 371 vs 370、error 16 vs 17）；其余 turns / turnP95 / turnP99 / turnMax / toolP99 / toolMax / toolTurnP50 / toolTurnP95 / stepsP95 与设计值差 ≤0.01%。→ **N-1**。 |
| §0.5-2b 依赖抽样（`queueWait*`、`steerWait*`）不比单点：固定 seed 期望 ±5% 或 seed 1..20 分布区间；单次运行必须同时打印 `manifestSha` 与 `seed` | **部分支持** | 输出 `seedDistribution`（seed 1..20 的 queueWait/steerWait 的 P50/P95 的 min/median/max）且单次输出带 `manifestSha` + `seed` ✓。但「落在 seed 1..20 分布区间」对 seed∈1..20 **恒真**（seed 1 必在自己的分布内；实测 seed 1 四项均在区间内；换 `--seed 21` 的 `queueWaitP95 1,278,288` 才落在 `[1,194,585, 1,268,358]` 之外）→ 判据只在 seed>20 时有区分力（**N-8**）。 |
| §0.5-3 回归测试只断言「同 seed 同输入逐字节一致」，不断言与文档数字相等 | **支持** | `SEED1` 是合成夹具手算金常量；`baseline-cli` 断言两次运行 stdout 相等；测试里没有对 §0.3 文档数字的断言。 |
| 输出里结构指标 vs 抽样指标**可区分** | **可推断，不显式** | 无 `category/class` 字段；只能按字段名（`queueWait*/steerWait*` = 抽样，`turn*/tool*/steps*/reasons/份额` = 结构）和 README §0.3 映射表推断 → **N-7**。 |
| 未封样时 `warn` 明确「活目录」 | **支持** | `frozen:false` + `warning` 原文点名「默认目录是活的」并指向 `--manifest`（§2.3）。 |

## 5. 上一轮问题关闭表

| 编号 | 上轮要求 | 本次核对 | 判定 |
|---|---|---|---|
| high-1（判据） | 固定种子复现 §0.3 ±1% 不成立；需改写判据或降级文档数字 | 设计已改：§0.5 三条新判据 + §0.2/§0.4 样本可变性注 + S-00；代码输出 `manifestSha`/`seed`/`seedDistribution`，回归只断言逐字节一致 | **已关闭**（判据已落字且代码支持；残余见 N-1/N-8） |
| high-2（封样） | 基线样本没封样；建议 `manifest.json` + `--manifest` | `--manifest` 逐文件 sha256 校验；不匹配/缺失 exit 2 且 stdout 空；`frozen/manifestSha/sampleWindow/warning`；同 manifest+seed 逐字节一致（夹具 + 真实 120 封样副本） | **已关闭**（机制与证据到位；残余：未入库清单 + 清单绝对路径不可移植，见 N-1/N-2） |
| M-1（§0.3 单元格） | 补 `turnP99/turnMax/toolP99/toolMax/toolTurnP50/toolTurnP95/turnsWithToolShare` 等 7 个 | 新增 6 个（turnP99/turnMax/toolP99/toolMax/toolTurnP50/toolTurnP95）+ `toolTurnSharePct`；**缺「含工具的 turn 占比 90.9%」**（独立重算 370/407=90.91%，输出无字段可读出） | **未关闭（6/7）** |
| M-2（calls 分桶） | `calls` 移进 `scan()` + 跨会话同 callId 回归 | `stats.mjs:124` 每会话新建 `calls`；`replay.test.mjs:289` 回归；变异 b 真实变红 | **已关闭** |
| M-3（CLI 零测试） | 新增 baseline CLI 自动化测试 | `baseline-cli.test.mjs` 4 条（空目录 exit0+skipped、未封样 warning、封样逐字节一致、篡改/缺失 exit 2）；变异 a 真实变红 | **已关闭**（残余：CLI 层 badLines/缺 zstd/参数校验未覆盖，手测行为正确，见 N-6） |
| L-1（seq 第二排序键） | `normalize` 保留 seq；排序键 `(time, seq)`；补同毫秒换序测试 | `sessions.mjs:134` 保留 seq；`stats.mjs:64-69` `compareEvents`；`replay.test.mjs:311` 测试；补充变异真实变红 | **已关闭** |
| L-2（bumpReason 防污染无测试） | 补 `__proto__`/`constructor` 原型污染回归 | `replay.test.mjs:325` 断言原型未被改写 + 自有键计数；把 defineProperty 改回裸赋值真实变红 | **已关闭** |
| L-3（index.js 等价性注释） | 注释与实测不符 | 注释改为「223 例（222 pass / 1 skip，含 replay 21 例）；tests/*.test.mjs = 202 例」——本次实测 223/222/1 与 202/202 逐项吻合 | **已关闭** |
| L-4（注释历史数字） | 「407→282」等已是历史值，建议定性化或标日期 | `stats.mjs:101` 与 `baseline.mjs:199` 仍是「407→283、15,314→10,765」具体数字；当前实测 15,298 | **未关闭**（low） |

## 6. 新问题清单

### high

**N-1 修订后的「结构指标对 §0.3 ±1%」（S-00 / §0.5-2a）不可执行：没有 §0.3 的封样清单，参考样本且已不可复现**
- 证据：(1) 仓库里不存在任何封样清单（`tests/replay/fixtures/` 不存在，README 只是举例）；(2) §0.3 自称「12:10 前后按 mtime 最近 120 会话、seed=1 的一次冻结样本参考值」，但按 mtime 倒序累加 rawEvents，**没有任何前缀等于 138,979**（102 个文件时已 139,051）→ 原始 120 个文件在此后被追加改写，原样本无法从磁盘重建；(3) 今天活目录最近 120 的采样（rawEvents 142,317）有 6 个结构格超 ±1%（`turnP50 +1.68%`、`toolCalls +1.14%`、`toolP50 +1.11%`、`toolP95 +1.63%`、`stepsP50 +9.52%`、`toolTurnShare +3.86%`）。
- 判断：**不是实现算错**（独立重算与输出逐位一致；与抽样无关的 p95/p99/max/含工具 turn p50,p95 均 ≤0.01%）。问题是新判据仍把一个「不可再得的样本快照」当比较基准：任何人在今天跑 S-00 都会红。
- 处置（需主控/设计方裁定，二选一或并用；**都不需要改统计代码**）：
  - (a) 把一份封样清单连同冻结的会话文件入库（注意 120 会话约 110 MB，`~/.dsh` 这份目录 253 MB），然后把 §0.3 重基线到那份清单的数字；
  - (b) 把 S-00 / §0.5-2a 的「对 §0.3 ±1%」改成「同一 manifest 下结构指标对自身基线逐位一致（或换 seed 不变）」，并把 §0.3 明确标注为「历史单次抽样参考值，不作 CI 门禁」。
- 若主控认为这属于文档/资产而非 M0-3 实现，可把它降为 medium；但在裁定前 S-00 这一场景按当前写法无法通过。

### medium

**N-2 `--write-manifest` 写绝对路径，封样清单跨机/进 CI 不可用（README 的入库配方会直接踩坑）**
- 位置：`baseline.mjs:124-127`（`path: path.resolve(s.file)`）。实测生成的清单项：`C:\Users\ADMINI~1\AppData\Local\Temp\…\machineA\sessions\a\session.v4.jsonl.zstd`。
- 证据：把清单与工作树复制到 machineB、删掉 machineA 后 `--manifest` → exit 2，stderr `manifest 列出的文件读不到 …machineA…`。而 README:43 的示例正是把清单写到 `tests/replay/fixtures/`（会被提交/在另一台机跑）。手写相对路径清单是能正确按清单目录解析的（§2.1 已验证），所以只需让 `--write-manifest` 写相对清单所在目录的 `path.relative(...)`（或加 `--rel-paths`）。
- 影响：`--manifest` 只能在同一台机上复跑；S-00 说的「CI 用 --manifest 冻结文件清单」在现有做法下落不了地。

### low

**N-3（测试缺口，按约定未改测试）`seedDistribution` 没有任何值断言：把 20 次抽样塌成 seed=1 仍全绿**
- 证据：变异 c1（循环里固定 `{ seed: 1 }`、元数据 `seedTo` 仍 20）→ 21 条 20 pass / 0 fail。现有断言只有 `baseline-cli.test.mjs:90-92` 的「存在 + seedFrom=1 + seedTo=20」，以及 `stats.mjs` 的 `seedDistribution` 在 `replay.test.mjs` 里**完全没被 import**。
- 建议（不在本报告改动）：在 `replay.test.mjs` 直接测 `seedDistribution`：四个键 `min <= median <= max`、与手工调 `summarize(seed 1..20)` 聚合一致、`queueWaitP95.max > min`；并断言换 seed 循环会改变值（即 c1 变异必红）。

**N-4 `sessions.mjs:6` 头部注释与实现相反（声称会「合并下一段再试」，实际是不合并、跳过）**
- 位置：`sessions.mjs:6`「魔数还可能偶然出现在压缩载荷里（假帧头）：逐帧解压失败时把该段与下一段合并再试，不丢数据」；而 `decodeFrames` 的文档（:39-43）与实现（:54-60）明确「不合并自愈，解不开的段跳过」。同文件自相矛盾，且与上轮确认的口径相反。

**N-6 baseline-cli.test 未覆盖 CLI 层的坏行计数、缺 zstd、参数校验**
- 上轮 M-3 处置点过这几条；本次我手测行为均正确：plain JSONL → `frames:0, events:2, turns:1`；坏行夹具 → `badLines:1, events:2`；`--limit 0` / `--bogus` / `--dir` 缺值 → exit 1、stdout 空、stderr 可读；用 `--require` 预加载把 `zlib.zstdDecompressSync` 置 undefined 再跑 zstd 夹具 → exit 1、stdout 空、stderr `需要带 zstd 的 Node（zlib.zstdDecompressSync，Node >= 22.15）；当前 v22.23.4 没有该 API`。行为对，但 CI 里没有东西守着它们。

**N-7 输出没有显式标注「结构指标 / 抽样指标」类别**
- `baseline.mjs` 输出是扁平键：结构字段与 `queueWait*/steerWait*` 混在一起，只能靠字段名与 README 推断。S-00 要按两类分开判；建议加一个 `metricClass: { structural: [...], sampling: [...] }` 或在 README 给两份清单。

**N-8 「抽样指标落在 seed 1..20 分布区间内」对 seed∈1..20 是恒真判据**
- 因为 seed=1 本身就在 seed 1..20 的样本里，min/max 一定包住它（实测 seed 1 的 queueWait/steerWait 四项全在区间内）。我换 `--seed 21` 才有区分力（`queueWaitP95 1,278,288` 落区间外，`steerWaitP95 125,292` 仍在区间内）。建议判据改为「seed=1 的值落在 seed 1..200 分布的中部（如 p05..p95）」或「固定 seed 期望 ±5%」，否则这条判据永远绿。

## 7. 复审确认「未引入的新问题」

- **exit 2 时 stdout 无残留**：夹具篡改、清单缺文件、跨机路径不存在三种情形 stdout 都是 0 字节；错误信息在 stderr 且带文件名与 sha256，exit code 为 2（非 1）。
- **manifest 相对路径解析正确**：`loadManifest` 用 `path.dirname(manifest)` 解析相对路径；手写相对清单从任意 cwd 运行都成功。问题只在 `--write-manifest` 不写相对路径（N-2）。
- 输出与 manifest 无关字段（`dir`/`limit`）在封样模式下置 `null`，保证两次运行逐字节一致 ✓；`sampleWindow` 取清单里冻结的 mtimeMs（不是现读 stat）✓。
- 未发现修复引入的其它回归。

## 8. 转 pass 最小条件

1. **M-1**：输出补「含工具的 turn 占比」一格（`turnsWithTool = toolTurnDurations.length`，`turnsWithToolShare = round(toolTurnDurations.length / turnDurations.length * 1e4) / 1e4` 或直接输出 `turnsWithTool` 计数），并在 `replay.test.mjs` 的 `SEED1` 里补金常量（夹具：1/2 turn 含工具 → 0.5）。
2. **N-1（主控裁定）**：入库一份封样清单并重基线 §0.3，或将 S-00/§0.5-2a 改成「同一 manifest 内比对」并在 §0.3 标注为历史参考值。
3. （建议同轮）**N-2**：`--write-manifest` 写相对清单目录的路径；并补一条「清单与文件整体搬迁后 `--manifest` 仍成功」的 CLI 测试。

以上 1 与 2 完成后即可转 pass；N-3..N-8 属 low，可随后补。
