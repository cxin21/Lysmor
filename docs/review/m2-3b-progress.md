# M2-3b 复审：进度投影（progress.js / SSE / `/turn/state`）返工
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 复审执行：rev-m2-3b（独立探针与变异）。该审查者在写报告前因 RATE_LIMIT 中断，但已把探针脚本、结果 JSON 与变异记录落在 `.out/rev-m2-3b/`。本报告据这些工件与主控复核整理，结论与工件一致。

## 结论

**pass**（无 blocker/high）。上轮 `docs/review/m2-3-progress.md` 的 B-1（blocker）、M-1、M-2、M-3 全部关闭；H-1（lib 未重建）由主控在 M2 收尾时统一 `node build.mjs`。

## 基线

- 审查工件记录的基线 sha256（与当前工作树逐字节一致）：`progress.js` `086c9d8c…`、`index.js` `d5144a6f…`、`tests/progress.test.mjs` `f0baaf3d…`、`tests/say-wiring.test.mjs` `76eca7d4…`。
- 主控复核：`node --test tests/progress.test.mjs tests/say-wiring.test.mjs tests/events.test.mjs tests/events-sse.test.mjs tests/runtime-apply.test.mjs tests/interrupt-note.test.mjs tests/admission.test.mjs tests/splitter.test.mjs tests/turn-vis.test.mjs` → **175 / 175 pass**。
- 全量 `node --test tests/` → **371 tests / 370 pass / 1 skip / 0 fail**（skip 为未设 `LYSMOR_SESSION_DIR` 的真实会话目录集成用例）。

## 上轮问题关闭表

| 项 | 判定 | 证据（rev-m2-3b 工件） |
|---|---|---|
| B-1 工具期被 assistant-stream 覆盖成 streaming | **关闭** | `probe-results.json` 17/17 通过：`wire-b1` 在 tool/call 后注入 frame start / text-delta / tool-call-delta / assistant/message / assistant/stream / end，phase 始终 `tool`、category 保持、label 不变、不重复发 work/state；`pure-b1` 离开 tool 的合法路径仅 turn/start、turn/end(aborted)、tool/result；streaming/thinking 期 `tool-call-delta` → tool(other)。 |
| M-1 sessions() 无 TTL/上限 | **关闭** | `pure-m1` 四项全过：默认 `idleTtlMs=300000`、`maxSessions=200`；sessions/tick/查询均淘汰过期已结束会话；活跃会话不淘汰；超限淘汰最老已结束会话。 |
| M-2 userTextOf 嵌套 source 过滤缺口 | **关闭** | `pure-m2` 通过：两种 shape 的真实用户任务保留；嵌套/顶层 `plugin:` volatile 与 role 非 user 全部忽略。 |
| M-3 digestFor 未接线 | **关闭** | `wire-m3` 通过：sayService 的 digest = `progressProjector.digest`（task=goalGist、last 为状态/类别，不含模型正文、工具名、sayDigests、ownEvents 正文）；`say-wiring.test.mjs` 仅补发真实形状 `user/message`（2 行 fixture）。 |
| L-3 无 step 文案「第 0 步」 | 关闭 | `pure-regression: labelFor 文案表` 通过（无 step 省略步数段）。 |
| L-4 tick 边界抖动 | 关闭 | 注入时钟仍严格 999→null / 1000→发布；真实系统时钟容差 990ms；真实 1s 定时器探针收到 work/progress 帧（`tickProgress`）。 |
| L-1 类型漂移（tool.name 缺失） | 接受并注释 | `progress.js` 头部注明 tool 只保留 `{category, startedAt}`（隐私收紧，不存 name）。 |
| H-1 lib 未重建 | 待主控 | M2 收尾统一 `node build.mjs` 并核对 src/lib 逐文件一致。 |

## 变异负控（rev-m2-3b 工件，均已逐字节恢复）

| 组 | 变异 | 结果 | 变红用例 |
|---|---|---|---|
| a | 去掉 tool 期 guard（`inTool=false`） | `10155454…` → 21/24 pass，**3 fail** | 工具名兼容；B-1 纯投影；接线 B-1 |
| b | 禁用 evict | `d0569356…` → 22/24 pass，**2 fail** | TTL 淘汰；maxSessions 淘汰 |
| c | digestFor 改回旧 ownEvents+sayDigests 版 | `dec986d8…` → 23/24 pass，**1 fail** | 接线 M-3 |

恢复校验：`mutation-results.json` 三组 `restoredOk=true`，主控复核当前四个文件 sha 与基线一致。

## 残余（不阻塞，带入后续）

- 客户端消费 work/state + work/progress、SSE 断线 3s 轮询 `/turn/state`、speaking 优先合并——属 M2-5（客户端）范围。
- `progress.nudgeEnabled` 20s 预录提示默认关闭、未实现；`finalizing` 阶段在真实接线中暂无事件源（仅投影器直接可测）；`/turn/state` 无鉴权（设计表「无（集中）」）；`work/state` 不再带 `reason`（仓内无消费者依赖，`work/end` 保留）。
- 孤立 `assistant-stream` end 帧（无 turn/start）会建出一个 `thinking` 会话状态：`orphanEnd` 观测记录在案，影响仅是多一条 idle 前状态，由 TTL 淘汰，不阻塞。
