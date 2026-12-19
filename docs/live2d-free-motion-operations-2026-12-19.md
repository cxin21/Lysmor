# Live2D 自由动作与唯一源机制 · 配置 / 回退 / 已知限制（P7 运维手册）

> 状态：canonical（现行操作手册，2026-12-19）。隶属 [Live2D 自由动作与主动表演设计](design-live2d-free-motion-2026-12-19.md) 与 [工具与注入规则唯一源机制设计](design-single-source-exposure-2026-12-19.md) 的 P7 运维交付；不另立设计 canonical。

## 1. 适用范围与来源

- 来源：`docs/design-live2d-free-motion-2026-12-19.md` §13 P7（部署说明、README、NOTICE、配置说明、回退手册、已知限制）。
- 事实依据：`docs/IMPLEMENTATION-AUDIT.md` §20（设计对照默认值回退）、§22（审计 sink/观测/客户端身份/通话归属修复）、§36（全量审计整改 E1–E16 最终落地）与 `docs/adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md` 后续修订。
- 许可：模型/运行时许可不变，见 [Live2D 素材与运行时许可](../dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md)；本手册不修改 NOTICE、不新增素材。

## 2. 配置默认矩阵（2026-12-19 审计整改后当前源码）

| 配置项 | 默认值 | 作用 | 开启建议 |
| --- | --- | --- | --- |
| `exposure.mode` | `registry` | 工具/规则暴露由 manifest 唯一源编译；`legacy` 仅显式配置回退 | 保持默认；值缺失/未知也落到安全默认 `registry` |
| `exposure.scopeEnforcement` | `strict` | 按作用域隐藏+拒绝：unbound/talk/branch 零工具，bound/rational 21 个，control 26 个 | 保持默认；仅在确需回滚时显式设为 `legacy`（全部 26 个工具可见） |
| `exposure.audit.enabled` | `true` | 暴露审计账本（cap 40，主注入由 recordInjection 单独记录） | 保持开启以保留证据链 |
| `live2d.clipMixer.enabled` | `false` | P1 客户端 clip mixer 新路径 | 需显式开启后使用新 mixer；默认走旧 params/preset/stage/camera 路径 |
| `live2d.freeMotion.enabled` | `false` | P2/P3 自由动作 DSL/校验/混合 | 需显式开启 |
| `live2d.director.enabled` | `false` | P4 导演状态机（`mode=hybrid`、`shadow=false`） | 需显式开启；shadow 模式仅观测不接管 |
| `live2d.lifeLayer.enabled` | `false` | P5 生命层/规则动作 | 需显式开启 |
| `live2d.contract.enabled` | `false` | P5 强制履约契约 | 需显式开启 |
| `live2d.inlineMarkers.enabled` | `false` | P5 inline 标记动作；仅当插件正式安装 `llm/stream` waterfall 出站钩子成功后 `features.inlineMarkers` 才为真（不再有假过滤开关） | 需显式开启且宿主提供 `ctx.on('llm/stream')`；真实宿主端到端过滤未验收 |
| `live2d.workshop.enabled` | `false` | P6 动作工坊 | 需显式开启；真实宿主 op=workshop 与 UI 尚未验收 |
| `live2d.rational.l0` | `true` | L0 理智参数过滤 | 保持默认 |

> 说明：以上默认值来自 `dsh-plugin/lysmor-companion/src/config.js`（2026-12-19 审计整改后当前源码）。§20 的 `exposure` legacy/legacy 回退已被全量审计整改 E1 推翻：最终默认回到 `registry/strict`，`normalizeExposureConfig` 仅在显式 `legacy` 时回退；`clipMixer.enabled` 仍为 `false`。旧审计中关于默认值的描述为历史快照，以本节与审计 §36 为准。

## 3. 回退手册

1. **配置回退（优先，无需改代码）**：在插件配置中把上表任一 `enabled` 置回 `false`；`exposure` 回滚需同时显式设 `mode:'legacy'`、`scopeEnforcement:'legacy'`（缺省/未知值不会再回退到 legacy）。保存后重启/重载 DSH 宿主或插件实例，使配置重新加载。
2. **按阶段回退**：关闭 `clipMixer` 回到旧即时参数/预设/舞台/相机路径；关闭 `freeMotion` 拒绝 `animate` 新动作并保留旧 `params/preset/stage/camera`；关闭 `director` 回到 L1 规则导演/auto 表情兜底；关闭 `lifeLayer/contract/inlineMarkers/workshop` 回到各自上一阶段行为。
3. **源码回退**：以任务基线 `tasks/lysmor-companion-design-completi-8864c7/baselines/files/` 或 git HEAD 中对应文件为准；本手册不改动基线、不做 git 写操作。回退后运行 `node build.mjs` 同步 `lib/`，再跑插件测试。
4. **数据与素材**：不删除用户数据、模型/素材、历史文档证据或第三方代码；本地动作缓存可保留或由用户自行清理。
5. **回退后验证**：在插件目录 `dsh-plugin/lysmor-companion` 执行 `node build.mjs` 与 `npm test`（显式递归收集 `tests/**/*.test.mjs` 后传给 `node --test --test-force-exit`），并检查 `/live2d/status` 的 features 回到默认关闭、`/live2d/meta` 握手仍可用。

## 4. 已知限制与未验证项（不冒充完成）

- **真实 DSH 宿主**：工具可见性/相位/多标签、strict 作用域在真实宿主的拒绝矩阵、`restrict({allow})` 语义与 `llm/stream` 正式出站钩子的宿主端到端过滤未验收；代码+单测完成，默认已为 `registry/strict`，真宿主若与假设不符可用显式 legacy 回退。
- **真实 Chrome 页面**：真实 Chrome 全页验收仍未覆盖；已有 Node 回归、局部真实 Chrome harness（动作/SSE/ack）与隔离 dsh web HTTP 闭环，但不等于 Chrome 页面验收通过。
- **sidecar 真实 provider/模型路由**：真实模型路由不可得；observability 已消费 director sidecar 富统计，不可用回退外层镜像。
- **inline host-gated 真实过滤**：已从无效的 `agent/assistant-stream` 监听返回值改为正式 `llm/stream` waterfall 出站变换（E3，`src/live2d-inline-outbound.js`），多 text block/flush 有单测；真实宿主输出过滤端到端未验证，未安装成功时 `features.inlineMarkers=false`。
- **P3 固定表外动作**：三个客户端多轨样例（歪头+抬头+眨眼、歪头+抬手+手部、从左侧探头招手）已有真实 Chrome 参数轨迹与像素变化证据（审计 §28–§30）；服务端 `op=animate` 编译、LLM→校验→入队→SSE 端到端、真实 DSH 宿主仍未验证；camera/stage 混合轨道与 reset 复位已有真实 Chrome 参数/像素证据（审计 §31–§32）；SSE avatar/phase 正常路径同机真实 Chrome 实测 5 条 2–7ms、平均 3ms（<100ms，审计 §33），跨网络/断线重连/多标签/真实 DSH 宿主端到端仍未验证；新 clip 抢占旧 camera/stage 轨已有真实 Chrome 采样证据（审计 §34）。
- **P6 工坊**：真实宿主 `lysmor_live2d op=workshop` 的保存-重启-播放-删除、管理 UI、抓取/步态视觉未验收；模块级真实 catalog 测试通过不等于真宿主通过。
- **P7 真实启停演练与 T1–T20 全矩阵**：未完成多浏览器像素回归与真实启停演练；P7 观测与 sidecar 白名单已由单测/接线覆盖；E8 共享 clip mixer（loop/steal/fade/restore/TTL/seen 裁剪）与 E16 已由 Node/注入一致性测试覆盖，但未重做真实 Chrome 逐帧复验；最终 `lib/` 需由主代理 `node build.mjs` 重建后复跑 `npm test`。
- **兼容字段**：`proactive.notify` 仍是待确认的兼容旧开关（无系统通知通道，非 canonical 必做），未删除；见审计 §26。

## 5. 验证入口

- 插件测试：在 `dsh-plugin/lysmor-companion` 下 `npm test`（脚本递归显式列出 `tests/**/*.test.mjs`，不依赖 `node --test tests/` 目录入口；2026-12-19 审计整改后实测结果见 `docs/IMPLEMENTATION-AUDIT.md` §36 与 `docs/audit-remediation-plan-2026-12-19.md` §5）。
- 构建：`node build.mjs`（输出 `built lib/`）。
- 真实宿主：隔离 `dsh --profile web` 实例 + 本仓库插件 link；隔离状态目录；不触碰用户 62510 实例。
- 审计账：`docs/IMPLEMENTATION-AUDIT.md` §20–§22、§27、§36；整改登记：`docs/audit-remediation-plan-2026-12-19.md` §5；设计索引：`docs/DESIGN-INDEX.md`。
