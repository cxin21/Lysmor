# tests/replay — 离线回放基线（M0-3）

设计文档：`docs/research/2026-12-17-system-refactor.md` §0.2（口径）、§0.3（基线表）、§0.5 尺子 1（可复现、进 CI、固定种子）。
本目录是**纯测试资产**：不 import `src/`，不进运行时路径，不依赖真实 `~/.dsh`（真实目录只在 `LYSMOR_SESSION_DIR` 存在时跑可选集成）。

## 文件

| 文件 | 作用 |
|---|---|
| `stats.mjs` | 纯函数：`percentile`（最近秩）、`mulberry32`（确定性 RNG）、`summarize`（§0.3 全部指标）、`seedDistribution`（抽样指标的 seed 1..20 分布） |
| `sessions.mjs` | 只读会话日志：按 zstd 魔数 `28 b5 2f fd` 切多帧 → 逐帧解压 → 按行 `JSON.parse`（坏行计数）；`normalize` 映射成 stats 需要的形状（`data.message.toolCallId` / `data.callId` 都兼容、`reason.kind`、`seq` 保留） |
| `baseline.mjs` | 可执行入口：跑一个目录或一份封样清单，打印单份 JSON 汇总 |
| `replay.test.mjs` | 口径回归（合成事件、手算金常量、两个「占比」口径不同、`seedDistribution` 值断言、两帧拼接、跨会话同 callId、seq 定序、原型污染防护） |
| `baseline-cli.test.mjs` | `baseline.mjs` 命令行契约回归（skipped exit 0 / 封样逐字节一致 / 相对路径清单跨 cwd 与整树搬迁 / 篡改 exit 2） |

## 与 §0.3 基线表逐项对应

| §0.3 行 | `baseline.mjs` 输出字段（= `summarize` 的键） |
|---|---|
| turn 时长 p50 / p95 / p99 / max | `turnP50` / `turnP95` / `turnP99` / `turnMax`（样本数 `turns`） |
| 含工具的 turn p50 / p95 | `toolTurnP50` / `toolTurnP95` |
| 工具调用时长 p50 / p95 / p99 / max | `toolP50` / `toolP95` / `toolP99` / `toolMax`（样本数 `toolCalls`） |
| 工具占工具轮时长 | `toolTurnShare`（0..1，四位小数）/ `toolTurnSharePct`（百分数，两位小数）；分母只含「含工具的 turn」 |
| 含工具的 turn 占比 | `turnsWithTool`（含工具的 turn 数）/ `turnsWithToolShare`（0..1，四位小数）；分母是全部 turn |
| 每 turn 的 step 数 p50 / p95 | `stepsP50` / `stepsP95` |
| 插话等到轮末 p50 / p95 | `queueWaitP50` / `queueWaitP95` |
| steer 到下一步边界 p50 / p95 | `steerWaitP50` / `steerWaitP95` |
| turn 结束原因 | `reasons`（`{kind: 次数}`） |
| 数据源规模（§0.3 记的 138,979 事件，历史参考值） | `rawEvents`（原始行数）/ `events`（归一化后）/ `frames` |
| 抽样指标的可复现性（§0.5 判据 2） | `seedDistribution`（seed 1..20 的 `queueWait*` / `steerWait*` 的 min / median / max） |

单位一律毫秒（四舍五入）；无样本为 `null`。分位是最近秩，不做线性插值。

> **两个「占比」不是同一格**（M-1）：`turnsWithToolShare` = 含工具的 turn 数 / 总 turn 数（多少比例的轮用了工具）；
> `toolTurnShare` / `toolTurnSharePct` = 工具时长 / **含工具的** turn 时长（用了工具的轮里，多少时间花在工具上）。
> 名字像但分母不同，写基线数字时别混用。

## 样本必须封样（high-2）

**默认目录是活的**：`~/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--/` 会随新会话不断变化，`--limit 120` 取的是「当下最近 120 个」，
两次运行的集合可能不同（实测同目录两次运行 `turns` 会漂移）。所以：

- 本地看一眼：`node tests/replay/baseline.mjs --dir <sessions-root> [--limit 120] [--seed 1]`
  → 输出 `frozen: false` 与 `warning`（提醒未封样）。
- 冻结一份可进 CI 的样本：

```bash
node tests/replay/baseline.mjs --dir <sessions-root> --limit 120 --write-manifest tests/replay/fixtures/sessions-2026-12-17.json
node tests/replay/baseline.mjs --manifest tests/replay/fixtures/sessions-2026-12-17.json --seed 1
```

清单形状：`{version, pathBase, createdAt, sourceDir, limit, files: [{path, sha256, mtimeMs}]}`。

- `files[].path` 写的是**相对清单所在目录**的路径（POSIX 分隔符），`pathBase: 'manifest-dir'` —— 所以清单连同
  会话副本整体搬迁 / 换一台机 / 换一个 cwd 都还能跑（`baseline-cli.test.mjs` 有对应回归）。`mtimeMs` 保留，
  `sampleWindow` 用它而不是现读 `stat`，这样封样窗口在搬迁后也不变。
- **跨盘符例外**：Windows 上会话在 C:、清单在 D: 时没有相对路径可言，此时退回绝对路径、
  `pathBase: 'absolute'` 并在 stderr 提示（宁可如实标出来，也不写一条假相对路径）。要把清单入库，
  先把会话副本放到与清单同一盘符（例如仓库内）再 `--write-manifest`。
- `--manifest` 模式**只读清单列出的文件**（忽略 `--dir` / `--limit`），逐个校验 `sha256`：
  不匹配或文件缺失 → 打印原因到 stderr 并 **exit 2**（不静默少读）。清单项的相对路径按清单所在目录解析。

输出里的 `manifestSha`（清单文件内容的 sha256）与 `sampleWindow`（文件数 + mtime 范围）用来判定两次运行是否同一封样；
同 manifest + 同 seed 两次运行输出**逐字节一致**。

**跨样本不比绝对值**（N-1 裁定）：§0.3 的基线表是当时那一次冻结样本的历史参考值，样本没有入库且已不可复现
（原始会话文件之后被继续追加）。所以：

- 只在**同一份 manifest** 内比较（同封样 = 同一个 `manifestSha`），或只比较**口径**（字段是否有、算法是否一致）；
- 不要拿今天的运行结果去和 §0.3 的绝对数字比，也不要跨 `manifestSha` 比绝对值。

## 测试

```bash
node --test tests/replay/replay.test.mjs
node --test tests/replay/baseline-cli.test.mjs
node --test tests/                     # 通过 tests/index.js 登记
```

真实目录集成：`LYSMOR_SESSION_DIR=<sessions-root> node --test tests/replay/replay.test.mjs`（否则该条 skip）。
