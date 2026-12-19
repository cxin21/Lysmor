# M0-1 打点模块 + 只读出口 审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`dsh-plugin/lysmor-companion/src/sys/metrics.js`（新增）、`dsh-plugin/lysmor-companion/src/index.js` 中 `/__lysmor-companion/voice/timings` 路由（2287–2296 行）、`dsh-plugin/lysmor-companion/tests/metrics.test.mjs`（新增）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §0.5 尺子 2、§5.11 第 1 条、§2.2 metrics 行、§7.1 M0
- 审查日期：2026-12-17

## 结论

**pass** — 设计对打点的每一条硬判据（环形 50 默认、最近秩非插值、单调时钟、meta 白名单、无落盘/上报/采样、GET-only 只读且不泄露文本）都能被源码和测试证据对上，16 项测试全绿（metrics 11 + single-brain 5）、3 组变异负控全部按预期变红且已逐字节恢复，`index.js` 的本次增量仅 1 行 import + 10 行路由；只留 1 个 medium（`measure` 在打点自身抛错时会顶掉原始异常）建议在首个调用点落地前修掉，不阻塞 M0-1 验收。

## 审查证据

### 1. 测试基线

```
cd dsh-plugin/lysmor-companion && node --test tests/metrics.test.mjs tests/single-brain.test.mjs
# tests 16 / pass 16 / fail 0
```

metrics 11 条（容量、分位、meta、断言、measure、reset）+ single-brain 5 条，全部通过。变异实验结束后重跑同一命令仍为 16/16，确认没有把实验改动留在工作树。

### 2. 本次改动范围（行为零变化）

`git diff --numstat -- src/index.js` 显示 1061/81，其中既有改动占绝大多数；用 `git diff -U0` 精确定位后，与本任务相关的只有：

```diff
+import { snapshot as metricsSnapshot } from './sys/metrics.js'      // index.js:27
+    // ---- 打点只读出口（M0-1 / P0-1；设计 §0.5 尺子 2、§5.11）：环形 50 条，只存时长与长度，不存文本 ----
+    webCtx.effect(() => webCtx.webServer.register({
+      kind: 'exact', path: '/__lysmor-companion/voice/timings',
+      handler: (req, res) => {
+        try {
+          if (req.method !== 'GET') { sendJson(res, 405, { ok: false, error: 'method not allowed' }); return }
+          sendJson(res, 200, Object.assign({ ok: true }, metricsSnapshot()))
+        } catch (e) { sendJson(res, 500, { ok: false, error: String((e && e.message) || e) }) }
+      },
+    }), 'lysmor-companion: sys timings')
```

纯新增，无删除或改写既有行；`metrics.js` 与 `metrics.test.mjs` 均为未跟踪新文件（`??`）。全仓库 `grep` 确认 `sys/metrics` 只有 index.js 一处 import、`record`/`measure` 目前**零调用点**，因此 M0 要求的「行为零变化」在静态层面成立。

## 设计对照表

| 设计要求 | 实现 | 判定 |
|---|---|---|
| 环形 50 条为默认（§0.5 尺子 2 / §5.11-1） | `DEFAULT_CAPACITY = 50`（metrics.js:8）；`createMetrics()` 与进程单例 `defaultMetrics` 均未传 capacity → 50（:113） | 满足 |
| 环形裁剪，最老样本淘汰 | `if (ring.length > capacity) ring = ring.slice(ring.length - capacity)`（:53），测试断言 1..10 被淘汰 | 满足 |
| 分位为最近秩，不做线性插值 | `nearestRank`：`ceil(p*n)` 取升序第 rank 个（:35-40）；4 条样本 p50=2 而非 2.5 | 满足 |
| 时长用单调时钟，不得 `Date.now()` 相减 | `monoMs()` = `process.hrtime.bigint()/1e6`，退化到 `performance.now()`（:14-18）；`measure` 全部用 `monoMs() - t0`（:89/94/95/98） | 满足 |
| 只存时间戳与长度，**不存文本** | `record` 存 `{stage, ms, ts, meta}`（:52）；meta 经 `sanitizeMeta` 白名单：布尔 / 有限数字 / ≤64 字符字符串，其余丢弃（:21-32） | 满足（64 字符闸门见 L-2 说明） |
| 出口 `GET /__lysmor-companion/voice/timings`，只读 | index.js:2287-2296，`kind:'exact'`，响应 `{ok, count, stages}` | 满足（设计文档另一处写 `/sys/timings`，见 L-1） |
| GET-only，非 GET 返回 405 | `if (req.method !== 'GET') sendJson(res, 405, ...)`（:2292） | 满足（无自动化测试，见「未覆盖」） |
| 只读、不泄露文本 | 路由只调 `snapshot()`，返回按 stage 聚合的 n/p50/p95/p99/min/max/last，**不含 meta 也不含 samples**；`samples()`（可能含 meta 字符串）刻意不暴露（:104-107） | 满足 |
| 不落盘 / 不上报 / 不采样 | 全文件 grep：无 `fs`、无 `fetch/http`、无 `setInterval/setTimeout`、无 `sampleRate` | 满足 |
| 容量不进配置界面，只能由 `createMetrics` 给定（§2.2/§5.11「无依赖」） | `capacity` 仅作构造参数（:44），无配置读取、无导出配置项 | 满足 |
| 打点失败不影响被测调用（模块自述契约：原异常原样抛出） | `measure` 的 catch 分支先 `record(...)` 再 `throw e`（:88-91）；record 自身抛错时会顶掉原异常 | **部分满足** → M-1 |
| 异常路径不污染数据 | `record` 先校验 stage/ms 再 push（:48-52），断言失败不留样本（测试第 8 条显式验证） | 满足 |
| 行为零变化（§7.1 M0） | 仅新增模块与只读路由，无调用点、不改任何既有路径 | 满足 |

## 变异负控记录

原始文件备份 `cp src/sys/metrics.js /tmp/metrics.orig.js`，原始 sha256 = `0205921183542c9c1eecc8fc1eefadba45dc49b9d7f366cfb781bb40c4c85026`（121 行，备份与源文件一致）。每次实验跑 `node --test tests/metrics.test.mjs`，随后 `cp` 回备份并逐字节 `cmp` 校验。

| # | 改动 | 变异后 sha256 | 变红的测试（not ok） | 结果 | 恢复 |
|---|---|---|---|---|---|
| a | `nearestRank` 改为 `sorted[Math.floor(p * sorted.length)]`（0-based 截断，等价于换分位口径/插值类改法） | `e71f6d1f…90dae6` | `最近秩分位：1..100 的确定性样本 p50/p95/p99 = 50/95/99`（ok 4→not ok 4）<br>`最近秩分位：取真实样本，不做线性插值（4 条的 p50 是 2，不是 2.5）`（not ok 5） | 9 pass / 2 fail | ✅ sha 回到 `0205921…85026` |
| b | 删除环形裁剪行 `if (ring.length > capacity) ring = ring.slice(...)` | `887e67a2…7e19b9` | `环形容量 50：写 60 条后只剩 50 条，最老的被淘汰`（not ok 2）<br>`容量可配置（但不进配置界面）：capacity=3 只留最近 3 条`（not ok 3） | 9 pass / 2 fail | ✅ sha 回到 `0205921…85026` |
| c | 删除 `MAX_META_STRING` 校验（`else if (typeof v === 'string') { out[key] = v }`） | `6e1248c6…ac72095` | `meta：100 字符字符串被丢弃、数值/布尔/短字符串保留、对象数组不存`（not ok 6）<br>`meta 边界：64 字符保留、65 字符丢弃；__proto__ 输入不污染原型`（not ok 7） | 9 pass / 2 fail | ✅ sha 回到 `0205921…85026` |

收尾校验：实验全部结束后 `sha256sum src/sys/metrics.js /tmp/metrics.orig.js` 两值相同，`cmp` 结果为 `FINAL IDENTICAL: yes`；重跑全量测试 16/16 通过。三组负控都「真的红过」，说明这三条判据不是空断言。

## 问题清单

### blocker

无。

### high

无。

### medium

**M-1 `measure` 在打点自身抛错时会顶掉原始异常，违背模块自述的「原异常原样抛出」**

- 位置：`metrics.js:82-100`，catch 分支第 89 行 `record(stage, monoMs() - t0, { ok: false })` 先于 `throw e` 执行。若 `record` 自身抛错（stage 为空/非字符串，或 ms 校验失败），替换掉原始异常。
- 复现（实测，非推断）：
  ```
  $ node -e "import('./src/sys/metrics.js').then(m=>{const i=m.createMetrics();const boom=new Error('ORIGINAL');try{i.measure('',()=>{throw boom})}catch(e){console.log(e===boom?'original preserved':'MASKED -> '+e.message)}})"
  MASKED -> metrics.record: stage 必须是非空字符串
  ```
- 影响：目前 `measure` 零调用点，不构成现行回归；但模块头注释第 5 行承诺「打点自身不能影响被测调用……并把原始异常原样抛出」，首次接入（M1 的 vad/tts `measure`）后，一个 stage 笔误就会让真实上游异常在日志里消失，正是本任务要求排查的「在错误处理里再抛错吞掉原异常」反模式。
- 建议（1 行级）：catch 里把 `record` 包一层 try/catch 静默（或用 `try { record(...) } catch {}`），保留 `throw e`；或在 `measure` 入口先校验 stage（与 `record` 同样的 TypeError 早抛），使 try 块内不再有第二种失败源。两种改法都不破坏现有 11 条测试。

### low

- **L-1 设计文档路径二义**：§0.5 尺子 2 写 `GET /__lysmor-companion/voice/timings`，§5.11 第 1 条与 §5 路由表写 `/sys/timings`。实现取 §0.5（也与本卡任务书一致），不判缺陷；建议后续按 §5「归并原则」拆 `sys` 面时保留 `/sys/timings` 别名，或直接改设计文档消歧，避免 §8 验收时被判「路径不符」。
- **L-2 `stage` 无长度/枚举校验，与 meta 的 64 字符闸门不对称**：`stage` 只校验非空字符串，理论上可写入超长串（`meta` 反而有上限）。stage 是仓内枚举名、不是外部输入，实际风险低；若担心将来有人把旁路文本塞进 stage，可加同量级长度上限。
- **L-3 全局 50 条环形跨全部 stage 共享**：§0.5 的 13 个计时点若同时启用，单 stage 在窗口内可能只剩 3–4 条样本，此时 p95/p99 的统计意义有限（设计本身写的就是「环形 50 条」，属口径解释而非实现缺陷）。建议在回填 §0.3 表时注明「p95 基于全环 50 条窗口，多 stage 并发时单 stage 样本可能不足」。
- **L-4 `sanitizeMeta` 把数组当对象处理**：`sanitizeMeta([1,2])` → `{0:1, 1:2}`。无文本泄露、无危害，仅记录。
- **L-5 打点只记 `ok` 布尔，不区分失败种类**：与 §2.1 I7「失败可区分」不冲突（该职责归 `sys/errors.js`，本任务明确不涉及），但 `{ok:false}` 无法区分 timeout / refused，M1 接入时若需要分辨建议改用错误码枚举字符串（≤64 字符的白名单已可承载）。

## 未覆盖与建议

- **路由层零自动化测试**：`GET` 200 / 非 GET 405 / 响应不含 `meta` 与文本，目前只有源码对照，没有断言。建议补一条不依赖完整 DSH 宿主的测试：把 handler 抽成可注入 `{register}` 的纯函数（或用假 `webServer` 注册表抓 handler 后直接调用），断言 405 分支、200 响应体仅含 `ok/count/stages` 且 `stages.*` 不含 `meta`/`ts` 字段。
- **尚无调用点，属预期**：因此「零行为变化」成立，但也意味着「打点不在热路径」无法从运行期取证。M1 接入时建议：`measure` 只包整段调用（vad 提交、一次 ASR、一次首音），**不要**包在 per-chunk / per-delta 循环里；`record` 本身是 O(1) push + 最多 50 条 slice，风险可控。
- **面板「最近 5 条打点」（§5.11 第 4 条）未实现**：属后续面板任务；`samples()` 已就绪且刻意不进路由，符合「不存文本/不泄露」，届时面板侧可直接读单例的 `samples()`。
- **仓库无 `npm test` 脚本（既有状态，非本次引入）**：metrics 测试目前只能靠 `node --test` 显式点名，M0 收口时建议登记进统一测试入口，否则容易被 CI 漏跑。
- **本次未做**：没有跑真实 HTTP 宿主验证路由端到端（只为 M0-1 一条只读路由搭宿主不成比例）；`tests/replay/`（§7.1 M0 的另一半交付）不在本卡范围，未审。

## 审查约束声明

未修改 `src/` 与 `tests/` 下任何文件——三次变异实验的改动均已从 `/tmp/metrics.orig.js` 恢复，最终 sha256 与原始值逐字节一致（见变异负控记录）；未提交 git；未改动设计文档。
