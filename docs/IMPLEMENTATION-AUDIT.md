> **文档状态：historical（2026-12-19 实施审计快照，非永久规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md) · 裁定见 [ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md)

# 实现审计（IMPLEMENTATION-AUDIT）· 2026-12-19

> 审计对象：`dsh-plugin/lysmor-companion` 的 `src/`（63 个 `.js`，含本轮新增 `src/exposure/**`、`src/live2d-motion.js`、`src/live2d-rig.js`）与 `lib/` 同步产物、相关测试。基线提交 `e2b2ef4`（分支 `fix/minimal-verify-repairs`）。本文件是**只读源码 + 实跑命令**的审计账本；设计与实现冲突以 live source 为准并在此记录，不把设计稿/调研/历史评审当作实现证据。
>
> **覆盖边界（必须先读）**：✅ 已逐项核对插件 `src/` 的结构化盘点、本轮改动链路及其测试；❌ **没有**逐行审计仓库根 `runtime/fish_runtime/**`、`code/**`、`desktop/**`、`services/**`、`tools/**` 与 `src/client.js` 全部 UI 页面（仅核对了 Live2D 相关段与语法/测试）。这些区域的结论只能由后续审计补充，本文不作已审计声明。行号均为本轮工作树当前行号。

## 0. 结论摘要

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 唯一工具声明源 / 作用域策略 / 适配器 | ✅ M0/M1 已完成并接入；M2 仅稳定规则 + TTS prompts + section/TTS 静态规则迁入，动态/辅助上下文尚未全迁；M3 代码与单测完成、真实 DSH 宿主未证；M4 仅部分清理 | 下文 D1–D6、C1–C3；`tests/exposure.test.mjs` 10/10；schema 黄金快照 26 工具逐字一致 |
| Live2D 自由动作 | 🔶 P0/P2 纯模块完成；P1 仅轮询链路 + 客户端基础 mixer（无 SSE、无真机帧验收）；P3 服务端 `rig`/`animate` + dryRun + 能力握手 + 入队 + ack + 2 次上限 + reset 已接入并通过 Node 集成测试；P4–P7 未实现（flags 默认 false） | 下文 D7–D10、C4–C10；`tests/live2d-motion.test.mjs` 22、`tests/live2d-rig.test.mjs` 7、`tests/live2d-free-motion.test.mjs` 2 全过 |
| 相机/站位 | ✅ 既有基线（79c7201）代码与旧测试在本地通过；本轮未做真实 Chrome 复验 | 下文 D11 |
| 回归 | ✅ 显式全量 Node test 文件 83 个：tests 1162 / pass 1161 / fail 0 / skipped 1；根 Python `Ran 564 tests OK`；`tests_py` `Ran 35 tests OK` | 本轮实际命令，见 §3；已知一次并发时序 flaky 见 §3 |
| 真实浏览器/真实 DSH | ⏳ 未执行；P1/P3 的视觉参数/像素验收、M3 的真实宿主工具隐藏/放行均不能宣完成 | C3、C10 |

## 1. 分级口径

- ✅ 本轮工具/命令直接证实（源码行号或测试/构建输出）。
- 🔶 代码/单测已实现但缺真实宿主或真机视觉证据。
- ⏳ 尚未实现或尚未验证。
- 分类：`已废弃` / `未接线` / `未完成` / `已实现符合` / `设计冲突或缺失`。

## 2. 逐项账本

### 2.1 已废弃（4 项）

| ID | 分类 | 位置:行 | 结论与证据 | 设计章节 | 调用方 | 测试证据 | 建议动作 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | 已废弃（残留兼容别名） | `dsh-plugin/lysmor-companion/src/section.js:21-23` | 旧 `RATIONAL_PROMPT` 长版不再单独维护；现为 `RATIONAL_CONTRACT` 的兼容别名，实际注入与 compiler 均用唯一契约。`src/index.js` 已移除未使用导入 | exposure §5.5、§6 M4；free-motion 无关 | `tests/section.test.mjs:12,89` 仍导入别名；运行时 section 走 `compileSection` | `tests/section.test.mjs`、`tests/exposure.test.mjs`（RATIONAL_PROMPT === RATIONAL_CONTRACT）本轮通过 | M4 时迁移测试到 `RATIONAL_CONTRACT` 后删除别名；勿在文档再称“双理智提示词” |
| A2 | 已废弃（仅测试兼容） | `dsh-plugin/lysmor-companion/src/call-hub.js:35-47` | `createCallControlToolGuard` 现仍返回 `undefined`（不拦截）；生产 guard 已由统一适配器安装。`src/index.js:66` 导入已移除 | exposure §5.6 A、§6 M4 | 仅 `tests/call-hub.test.mjs:94-103` 调用；生产无调用方 | `tests/call-hub.test.mjs`、`tests/exposure.test.mjs`（适配器 guard 生效）本轮通过 | 将该旧测试改测新 policy guard 后删除本导出；避免未来误接回 no-op |
| A3 | 已废弃（薄包装） | `dsh-plugin/lysmor-companion/src/call-tools.js:209` | `CALL_TOOL_DEFS` 保留为兼容投影（内部来自 `CALL_TOOLS`），元数据已唯一来自 `src/exposure/tools/call.js`；生产直接由 `createCallToolHandlers` + `mountExposureTools` | exposure §5.6 A、§6 M1/M4 | 生产不再调用；仅 `tests/call-tools.test.mjs:6,361` | `tests/call-tools.test.mjs` 16/16、`tests/exposure.test.mjs` 本轮通过 | 迁移旧测试到 `mountExposureTools` 后整段删除 |
| A4 | 已废弃语义（仅兼容谓词） | `dsh-plugin/lysmor-companion/src/call-hub.js:29-32` | `isCallControlToolAllowed(name)` 只判断 trim 后非空、恒真，不代表权限边界；真实权限在 `src/exposure/policy.js` 与适配器 execute | exposure §5.6、§6 M4 | 仅兼容导出/测试 `tests/call-hub.test.mjs:92` | 单测通过，但该谓词不具判别力 | 文档/UI 不再把它当权限；M4 删除或改名为纯 UI 展示判断 |

### 2.2 未接线（4 项）

| ID | 分类 | 位置:行 | 结论与证据 | 设计章节 | 调用方 | 测试证据 | 建议动作 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | 未接线 | `dsh-plugin/lysmor-companion/src/presence/expression.js:14-32` | 导出 frame 顺序/override 模式/表情预设，但 `src/` 内无生产 import（全 src 导入检索仅显示注释/测试引用）；客户端表情由 `src/client.js` 自己的 `live2dApplyExpression` 实现 | free-motion §8.3 眼/嘴/表情所有权、§11 P4 | 无生产调用方；测试 `tests/presence.test.mjs` 等引用 | 旧模块单测存在；本轮未改 | 二选一：在 P4 接线为 blink/expression 策略源并补调用方断言；或明确归档并标注仅测试参考 |
| B2 | 未接线 | `dsh-plugin/lysmor-companion/src/presence/lipsync.js:84,118` | `opennessAt`/`createLipsync` 无 `src/` 生产 import；口型同步在 `src/client.js:4215-4230` 附近由 `SPEECH.level()` 直接写 `ParamMouthOpenY` | free-motion §8.3（口型归 TTS/运行时）、§11 P4 | 无生产调用方 | `tests/presence.test.mjs` 等旧单测 | 与 P4 生命层一起决定接线或归档；在此之前不要在工具/设计宣称 lipsync 已接入 |
| B3 | 未接线 | `dsh-plugin/lysmor-companion/src/speech/voiceprint.js:8,35-52,81` | 本地 Node 声纹库无 `src/` 生产 import；真实声纹/识人走 Python 侧车与 HTTP 桥（另一条链） | 社交接线契约 §0、M7 声纹设计；与本轮 designs 无直接冲突 | 无生产调用方 | `tests/voiceprint.test.mjs` 等旧单测 | 标明为测试/历史库或接入真实 provider；避免与 Python 声纹两套口径 |
| B4 | 未接线 | `dsh-plugin/lysmor-companion/src/audio/capture.js:28-32,83-96` | `WORKLET_SOURCE`/`rmsOf`/`floatTo16BitPCM` 无 `src/` 生产 import；`src/client.js:109-111,132,145` 仅出现同名概念/自实现采集段（无 import） | 非自由动作设计范围 | 无生产调用方（client 自行实现浏览器采集） | 相关旧前端测试存在 | 确认是否有意双实现；统一或归档，避免后续把死代码当现行实现 |

### 2.3 未完成（10 项）

| ID | 分类 | 位置:行 | 结论与证据 | 设计章节 | 调用方 | 测试证据 | 建议动作 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | 完成（本轮收口：动态/aux/context 唯一源） | `src/exposure/context.js` 共 27 条 ContextEntry（volatile header/模式更正/身份锚/情绪降级/时间锚/interrupt-note/attached-events/健康警报/理智时间与模式/call-origin/budget 与 TALK 标题/记忆降级/无记忆/基础摘要截断）；`section.js`、`context/budget.js`、`context/assembler.js`、`call-hub.js`、`index.js` 全部经 `contextText()`；分支 prompts 均由 `compileAuxPrompt(EXPOSURE_MANIFEST,...)` 生成；新增 `context-memory-entries.test.mjs` 静态+输出断言。真实 DSH 宿主内注入效果仍由 C3/C10 待验。 |
| C2 | 部分完成（M4 主体已清理） | 已删空守卫/薄包装/旧别名/`CALL_CONTROL_ALLOWED_TOOLS`；新增 `exposure/adapters/dsh-runtime.js` 集中接收 agent 注入与 decision.messages 写入；静态门禁扩围至 `agent.inject`/`.messages.push` 并 0 违例；仅保留 adapter 的 legacy `scopeEnforcement` 回退分支，待真实宿主验收后按 E6 决策。 |
| C3 | 未完成（真实宿主验证） | `src/exposure/adapters/dsh-tools.js:41-65` | `applyAgentExposurePolicy` 通过 `scopedTools.getAll()` 枚举当前可见工具再 `restrict({allow})`；若宿主无法枚举则退回 guard-only（不盲目 restrict 误伤宿主工具）。该行为只在 mock ctx 验证，未在真实 DSH 宿主验证；M3 依赖真实 `restrict/guard/execute` 三处同源 | exposure §5.6 A、§5.9、§6 M3 | `agent/created` 监听（`mountExposureTools` 内）；index 另有分支专属 `applyBranchToolRestriction`（`src/index.js:6703-6745`）走 `setRoot`+`scopedTools.guard` | 单测 matrix/guard/restrict；真实 DSH ⏳ | 在真实宿主打开后核对：未绑定/普通/理智/控制/通话旁路/分支子会话各矩阵、宿主工具不被误隐藏；验证前保留 `scopeEnforcement='legacy'` 回滚开关（不改用户项目配置，仅说明支持） |
| C4 | 未完成（P1 实时推送） | `src/client.js:4652`（`setInterval(pollActions, 800)`）；`src/live2d.js:410` 队列轮询；服务端无 avatar SSE v2 | 目前 animate 下发靠 800ms 轮询 + 首次不回放；没有 SSE `phase/cue/cancel/ack` 事件流、没有 <100ms 实时指标；ack 只到 HTTP 路由。设计 P1 要求的 SSE 主通道 + 旧 poll 兜底尚未实现 | free-motion §9.4、§11 P1/P7 | client pack `sources/live2d-motion.js` 不共享；server queue→poll | `tests/live2d.test.mjs` 断言首次轮询不回放；`tests/live2d-free-motion.test.mjs` 验证轮询队列形状 | 复用 `src/shared/events.js` SSE 总线新增 avatar 事件通道；客户端先 SSE 后 800ms poll 兜底；补 ack/延迟指标与真实浏览器验收；§13 本轮补客户端指数退避/抖动/上限与 onerror 定时重连（真实 Chrome eval 退避区间通过；未做断线重连注入）。；§14 已用真实 Chrome 注入 onerror 端到端验证自动重连成功（旧ES关闭→首档退避564ms→新ES connected 且 attempt 重置0）。 |
| C5 | 部分完成（P1 mixer + 共享采样已实现并真实验证） | 真实 Chrome 验证真实 `lib/client.js` L0 与 clip `ParamAngleZ`：base=0→peak 约17.88–17.96（目标18）→收尾回0；ack running/completed；修复 `beforeModelUpdate` 写入被 core.loadParameters 覆盖（包装 internalModel.update + 帧净增量回滚）；新增 `src/live2d-sampling-core.js` 单源：Node `live2d-motion.js` 直接 import，`build.mjs` 注入 `lib/client.js`，client clip 采样与 legacy `live2dEase` 只调用共享 API；新增 shared-sampling 3 测试。残余：仅旧动作预设 `live2dSample`（参数域超出 [-1,1]）保留本地线性插值并显式标注；多浏览器帧率/T1–T20 像素回归未完成。 |
| C6 | 未完成（P4） | `src/config.js:105-114`（`director.enabled=false`、`lifeLayer.enabled=false`）；`src/index.js:2567-2590` 仅旧 turn 账本/文本兜底 | 无 L0/L1 生命导演相位账本、无 pre/post-step/assistant-stream/tool/session/TTS 相位接线、无冷却/TTL/多标签隔离与影子模式；`CALL_CONTROL_PROMPT` 仍要求每轮调用但真实硬约束只有文本兜底（`autoLive2dForControl` 文本推断） | free-motion §9.1、§11 P4、§14 T10+ | config flag 默认关闭；无生产调用（未实现） | 无对应测试；旧 auto 兜底测试通过 | 在 P1–P3 真机验收后实现相位账本（仅元数据，绝不读 reasoning 正文），先影子观测；§17 本轮修复导演重建前清理 thinking/settle 定时器（director-timers 1 测试）。 |
| C7 | 未完成（P5） | `src/config.js:110-113`（`contract.enabled=false`、`inlineMarkers.enabled=false`） | 无 order 122 稳定契约段、无动态相位注入、无 inline 标记过滤/回退 sidecar；`lysmor_live2d` schema/描述只按 freeMotion flag 追加 animate | free-motion §10、§11 P5 | 无实现 | 无 | 先证宿主会过滤 inline 标记/工具 schema 行为，再实现并保持默认关闭；§10 本轮修复 end 帧尾部 text/actions/rejected 消费（drainInlineFlush）。；§11 本轮补齐 inline action amp/durationMs 下发与客户端 preset 消费（需补真浏览器参数缩放曲线测量）。；§12 已用真实 Chrome 实测 preset action amp=0.5/durationMs=1800（tilt）：peak 6.981944561004639@558ms、末值0。 |
| C8 | 未完成（P6） | `src/config.js:114`（`workshop.enabled=false`） | 无本地 workshop 存储/导出、无道具拾放/步态转正；rig 明确 `arbitraryObjectGrab:false`、`legControls:'parameter-only-unverified'`、`walk:false` | free-motion §11 P6 | 无实现 | `tests/live2d-rig.test.mjs` 断言不支持能力 | 维持关闭；只有真实多帧目视验收后才将具体道具/步态从 unsupported 转正；禁止写模型目录/Git；§15 本轮修复 live2dGetWorkshop 未传 catalog 的缺陷，并按 modelId/modelHash/runtime.at 失效缓存（wiring 1 测试；真宿主 op=workshop 端到端未验）。；§16 新增真实 rig defaultCatalog 端到端测试（save/list/preview/export 不传 catalog + 无catalog负控 CATALOG_REQUIRED）。 |
| C9 | 未完成（P7 灰度/观测） | `src/index.js:6181-6193`（`/live2d/status`）；`src/config.js:102-114` | 已有 `/live2d/status` 元数据出口与 flags/ack 记录；但无灰度矩阵/回退验收文档、无 SSE/成功/失败/延迟比率面板、无真实环境启停演练；`clipMixer.enabled` 默认 true 但仅在服务端作为观测字段，客户端始终加载 mixer 代码 | free-motion §11 P7 | status 路由 owner-only；flag 仅 freeMotion 真正门控 | `tests/live2d-free-motion.test.mjs` 断言默认关闭/开启 schema 与开关状态 | 真机验证后补灰度/回滚演练；`clipMixer.enabled=false` 应同时门控客户端或明确仅调试字段；§18 本轮补齐 sidecar 观测白名单 attempts/unsupported/breakerOpen/lastErrorCode 与 breakerOpen 比值回退（sidecar-observability 1 测试）。；§19 本轮 /live2d/status 在 sidecarStats 之后构建 observability，director 富统计优先、外层回退（status wiring 1 测试）。 |
| C10 | 未完成（真实验收） | `src/client.js:4135-4200`、`src/index.js:3423-3510` | 未启动真实 Chrome/DSH 加载新 client；未验证真实 Live2D 模型逐帧参数/像素回归（T1–T20）、未验证真实宿主工具可见性；Node 只能证明协议/数据结构/纯逻辑 | free-motion §14 T1–T20；exposure §6 M3 | 无真实运行证据 | 本轮仅 Node 测试与 `node --check`；无真机截图/参数 dump | 在隔离测试环境用真 Chrome + 实际模型跑 ≥3 固定样例与负例；用真 DSH 记录 scope matrix；未完成前不得把 P1/P3 标为已验收 |

### 2.4 已实现符合（12 项）

| ID | 分类 | 位置:行 | 结论与证据 | 设计章节 | 调用方 | 测试证据 | 建议动作 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | 已实现符合（M0/M1） | `src/exposure/index.js:7-12`、`src/exposure/registry.js:13-153`、`src/exposure/tools/direct.js:2`、`src/exposure/tools/call.js:2`、`src/exposure/compile.js:14-30` | 唯一 manifest：26 工具（17 直接 + 9 call）、6 条静态规则、contexts 0；validator 检查 ID/scope/access/版本/引用/重复规则文本；manifestHash 稳定；schema 与迁移前黄金快照逐字一致（新增 rig 与门控 animate 后按默认配置重生成快照） | exposure §5.4、§5.7、§6 M0/M1 | `index.js` 导入 `EXPOSURE_MANIFEST`、`manifestSummary`；`section/call-hub/lane/voice` 经 compiler 读取规则 | `tests/exposure.test.mjs` 10/10；`tests/fixtures/exposure/tools-snapshot.json` | 保持 manifest 为唯一源；新增工具只加 registry 元数据 |
| D2 | 已实现符合（M1） | `src/exposure/adapters/dsh-tools.js:68-137`、`src/index.js:3854`、`src/call-tools.js:212` | `ctx.tools.register` 只在适配器出现；index 仅保留 17 个 `EXPOSURE_HANDLERS.*` 业务体 + 9 个 call handler；原 540 行工具定义缩减，元数据不再内嵌业务模块；静态门禁测试通过 | exposure §5.6 A、§6 M1；§6 静态门禁部分 | index.js `mountExposureTools` 一次挂载；`getToolRegistrationAudit` 记录 26 条注册元数据 | `tests/exposure.test.mjs`（注册 26、execute 二次校验、静态扫描零违规） | M4 删除 call-tools 兼容包装后保持唯一入口 |
| D3 | 已实现符合（M3 代码/单测） | `src/exposure/scopes.js:3-16`、`src/exposure/policy.js:19-67`、`src/exposure/adapters/dsh-tools.js:41-137` | 作用域优先级 branch>talk>control>rational>bound>unbound；strict 下 unbound/talk/branch 零工具，bound/rational 21 工具（无 5 个管理工具），control 26；guard 只拦 manifest 工具，宿主工具放行；execute 二次拒绝 E_SCOPE_DENIED/E_CALL_CONTROL_ONLY；`applyAgentExposurePolicy` 保留宿主工具白名单、仅移除被拒插件工具，无法枚举时退回 guard-only | exposure §5.5、§5.6、§6 M3 | index resolveScope（bound/rational/control/talk/branch 状态来自 store/callHub/isTalkActive/isBranchSession）；guard 经 `ctx.effect` 安装 | `tests/exposure.test.mjs` 策略矩阵/guard/适配器/per-agent restrict；真实宿主见 C3 | 真宿主验收后评估删除 legacy；观察 DSH `restrict` allow 语义是否与假设一致 |
| D4 | 已实现符合（M2 静态子集） | `src/exposure/rules/static.js:3-88`、`src/section.js:21-23,94-101`、`src/call-hub.js:15`、`src/turn/lane.js:16`、`src/voice.js:78,84`、`src/exposure/adapters/dsh-prompt.js:12-20`、`src/index.js:1889-1925` | USAGE_RULES / RATIONAL_CONTRACT / CALL_CONTROL_PROMPT / TALK_CONTRACT / HER_VOICE_PROMPT / HER_STYLE_PROMPT 文本只存在 `RULE_TEXTS`；section/rules 均走 `compileRule/compileSection`；稳定 section 注册经 dsh-prompt 适配器；审计记录附加 manifestVersion/hash/entryIds（`src/index.js:686-698`、`1889-1925`） | exposure §5.5、§5.7、§6 M2（部分） | index pre-step/section、call-hub、talk lane、voice TTS | `tests/exposure.test.mjs`、`tests/section.test.mjs`、`tests/talk-lane.test.mjs`、`tests/call-hub.test.mjs`、`tests/voice.test.mjs` 本轮通过 | 继续 C1 把动态/aux 全迁完才算 M2 完成 |
| D5 | 已实现符合（M1/M4 部分） | `src/call-tools.js:209`、`src/call-hub.js:20`、`src/exposure/tools/call.js:2` | 9 个 call 工具定义唯一在 registry；`CALL_TOOL_DEFS` 仅为兼容投影；`CALL_CONTROL_ALLOWED_TOOLS` 中插件项从 manifest control scope 派生，不再手写第二份名单；旧 `CALL_SCOPE_TOOLS` 已从生产注册路径移除 | exposure §5.6 A、§6 M1/M4 | getToolRegistrationAudit；`call-hub` 展示/策略列表；适配器 control-only 检查 | `tests/call-tools.test.mjs` 16/16、`tests/call-hub.test.mjs`、`tests/exposure.test.mjs` | 后续把 call-hub 中宿主工具名列表也改为可注入宿主清单，减少静态残留 |
| D6 | 已实现符合（部分） | `src/index.js:686-698,1876,1902-1908` | `recordInjection` 记录 `manifestVersion/manifestHash/entryIds` 与 chars/hash/at；talk-context/section/call-control 入口带 entryIds；`lysmor_capabilities` 暴露 exposure 摘要与 `scopeMode`；`lysmor_persona` 仍可预览 | exposure §5.7 | 人格面板/诊断读取 `cache.injections`；测试/运维 | `tests/runtime-apply.test.mjs`、`tests/exposure.test.mjs`、`tests/section.test.mjs` 通过 | 解决 E2 的 preview 正文冲突（设计要求仅元数据） |
| D7 | 已实现符合（P2） | `src/live2d-rig.js:179-520`、`src/index.js:3423-3430` | 纯 Node 画像：从真实 cdi3/model3/physics3/expression 生成 modelId/hash、controls（owner/range/group）、physics outputs excluded、gestureGroups、supportedProps、capabilities、motionGroups/expressions/references；summary 紧凑（deepseek-niang 实测 2146 字符），full 按 group 分页≤80；缺失文件返回 null/{ok:false} 不抛；不写模型目录 | free-motion §8、§11 P2 | `runExposureLive2dRig` → `lysmor_live2d op=rig`；`op=list` 仍保留旧接口 | `tests/live2d-rig.test.mjs` 7/7（含 deepseek-niang 与 c_0120 回退真实资产）；`tests/live2d-free-motion.test.mjs` 断言 rig/full/references | 真实 Chrome 参数上报后可用 runtimeParams 覆盖范围；rig 是只读查询默认常开 |
| D8 | 已实现符合（P1/P2 纯模块） | `src/live2d-motion.js:712-1185` | 纯 ESM 无 IO：11 个错误码 validator（schema/未知控制/物理输出/所有权/范围/时间/端点/静态/手势冲突/限额/不支持语义）、实时 cues 限额、compiler、确定性采样（含 8 种缓动、override/additive、fade、restore）、createClipMixer（优先级、幂等 seq、cancel、TTL）；不 eval/不执行代码 | free-motion §8.1–§9.3、§11 P1/P2 | server `runExposureLive2dAnimate` 使用 compileMotionProgram/compileRealtimeCues；client 内联等价 sampler（C5） | `tests/live2d-motion.test.mjs` 22/22（每个错误码负测、采样/混合/限额） | 为客户端提供共享采样器或 parity 测试；文档示例补 `overrideBlink:true`（E4） |
| D9 | 已实现符合（P3 服务端） | `src/index.js:3431-3510`、`src/live2d.js:20,410`、`src/config.js:105-114`、`src/exposure/tools/direct.js:440,604-605` | `op=animate`：需 `live2d.freeMotion.enabled=true`；validate/compile 后才入队；非法返回 `{ok:false,validation:{status:'rejected',code,retry_reason,path,...}}`；dryRun 不入队；客户端须在 `/live2d/meta` 上报 `protocolVersion>=2 + clipMixer` 才下发，否则 E_CLIENT_UNSUPPORTED；每个类实例 turn 最多 2 次尝试（reset 清计数），超限 E_ANIMATE_LIMIT；队列条目 ttlMs=15000、protocolVersion=2；`op=rig` 只读；新增 `/live2d/ack`、`/live2d/status`（元数据） | free-motion §9.4、§10.1–10.3、§11 P3、§13、§14 | `lysmor_live2d` handler（index 约 3799+）；队列→客户端 poll；ack/status 路由 owner-only | `tests/live2d-free-motion.test.mjs` 2/2（真 lib apply：rig、dryRun、各错误码、未握手拒发、握手后入队、2 次上限、ack/status、reset、默认关闭 FEATURE_DISABLED/schema 不含 animate）；`tests/exposure.test.mjs` 门控 schema；旧 live2d 测试 46 合计通过 | 真机验收（C10）前不把 P3 称为完整验收；SSE/TTL 等见 C4–C5 |
| D10 | 已实现符合（P1/P3 客户端代码级） | `src/client.js:4024-4076,4135-4200,4320-4324,4626-4652` | 客户端加载模型后 POST `/live2d/meta` 上报 protocolVersion 2/supports；收到 `op=animate` 时 `live2dPushClip` 入本机 clip 队列；beforeModelUpdate 在旧 preset/hold/anims 之后、口型之前采样（override/additive、fade、stage/camera 轨道、restore、events），回 running/completed ack；reset 清空并 ack cancelled；旧 op 行为保留 | free-motion §9.2–§9.4、§11 P1/P3；camera 设计保持 | `pollActions` 每 800ms 拉取 `/live2d/actions`；ack POST `/live2d/ack` | `node --check src/client.js` 通过；`tests/live2d.test.mjs` 客户端旧行为检查通过；无真实浏览器帧验证（C10） | 必须补真实 Chrome/DSH 验收与逐帧参数/像素比对；处理 C5 的抢占/TTL/隐藏恢复 |
| D11 | 已实现符合（既有基线） | `src/client.js:4496-4530`（`live2dStageFit`）、`src/index.js:343-376`（`live2dListPayload` camera/stage defaults/ranges/presets）、`src/live2d.js:22-31` | 相机/站位公式与设计 camera 一致：基础缩放 `H/(ih*visibleH)` × zoom × stage.scale；mx=`W/2+stage.x*.42W-camera.x*.32W`；my=`preset.top*H+显示高/2+stage.y*.36H-camera.y*.28H`；presets face/bust/half/full top/visibleH 与 ranges 同设计；未传字段保持；reset → bust/1/0/0 + stage 0/0/1；perform.steps 可带 camera/stage（客户端递归） | camera 设计 §2–§4、§6 | `lysmor_live2d op=list/camera/stage/perform/reset`；`her` 弹窗/通话弹窗单一舞台；ResizeObserver 重算（`client.js` live2dStageApplyOwner 附近） | 旧 `tests/live2d.test.mjs` 相机/客户端检查本轮通过；79c7201 历史验收见设计 §6 与插件 README；本轮无真 Chrome 复验 | 真 Chrome 回归纳入 C10；本轮不改其行为 |
| D12 | 已实现符合（P7 配置基础） | `src/config.js:100-114` | 新增 `exposure`（mode=registry、scopeEnforcement=strict、audit.enabled=true）与 `live2d`（clipMixer.enabled=true、freeMotion.enabled=false、director/lifeLayer/contract/inlineMarkers/workshop.enabled=false、rational.l0=true）默认合并；无密钥/路径泄漏；不改真实用户 config/运行态/模型目录 | exposure §5.9、§6；free-motion §11 P7 | `loadConfig()` 被 index/policy/rig/animate 读取；测试/用户可覆盖 | `tests/config.test.mjs` + `tests/config-v4.test.mjs` 等 138 通过；`tests/live2d-free-motion.test.mjs` 验证默认关闭/开启行为 | 真机灰度前保持 freeMotion 默认关闭；`clipMixer.enabled` 门控需在客户端也生效（C9） |

### 2.5 设计冲突或缺失（8 项）

| ID | 分类 | 位置:行 | 冲突/缺失 | 本轮裁定/证据 | 建议动作 |
| --- | --- | --- | --- | --- | --- |
| E1 | 设计冲突（已裁定） | 设计 exposure §5.5 表 vs §7.3；`src/exposure/policy.js:19-27`、`tests/exposure.test.mjs` | §5.5 矩阵 talk=无工具；§7.3 又建议 4 个只读 call 工具作用域含 talk。二者不可能同时为真 | 以 §5.5 矩阵 + `TALK_CONTRACT`“不调用工具”为准：strict 下 talk allow=[]；4 只读 call 工具 scopes 实际为 `bound/rational/control`（`src/exposure/tools/call.js`）。见 ADR 0003 | 设计正文 §7.3 加注解指向 ADR 0003，避免后续实现按 talk 开放 |
| E2 | 设计冲突（未决） | `src/index.js:686-698` vs exposure §5.7（审计只记 metadata、不落正文） | `recordInjection` 仍保存 `preview` 前 600 字进内存 `cache.injections`（供面板诊断），与“只记元数据不记正文”冲突；同时含稳定段/动态/talk 内容 | 本轮未删除 preview（会破坏面板预览与既有测试/诊断，属产品决策）；已在 `tests/runtime-apply.test.mjs` 等仍通过 | 由负责人定隐私口径：保留需显式开关/脱敏/仅本地内存，或移除 preview 并更新面板与测试；ADR 0003 记录未决 |
| E3 | 设计冲突（提示 vs 硬保证） | `src/exposure/rules/static.js:6`（CALL_CONTROL_PROMPT“每一轮口语回复都要至少调用一次 lysmor_live2d”）；`src/index.js:2567-2590`（turn 账本/autoLive2dForControl 文本情绪兜底） | 设计/工具说明要求“每轮必须调用工具”，但运行时没有工具调用强制力；若模型不调，只有文本推断兜底或静默无动作；auto source=`auto` 也不是设计枚举 `llm/director/inline/runtime` | 现状如实保留；旧行为测试通过；未伪造 guarantee。exposure §5.5 的提示措辞≠实际保证 | 在工具/设计说明改为“优先调用；运行时有文本情绪兜底”，或实现 P4 的真正 ack/账本保证后再声明；枚举映射在 P4 统一 |
| E4 | 设计缺失/示例过期 | `src/live2d-motion.js:629-631`（owner=runtime 且未 `overrideBlink:true` 拒绝）；设计 free-motion §8.1 样例 | 模块按“眼 blink 默认归 runtime”实现：想控制 ParamEyeLOpen/ROpen 必须在 program 顶层声明 `overrideBlink:true`；原设计样例若未声明会被拒。MouthOpenY 永远 UNOWNED_OR_LOCKED、PartOpacity 永远拒 | 以 live module 行为为准并已写入工具参数描述（`src/exposure/tools/direct.js:573-576` 中 program 描述）；工具 dryRun 负测覆盖 | 把设计 §8.1 示例与说明同步为需 `overrideBlink:true`（不改语义）；真实 rig 能力以 op=rig 返回为准 |
| E5 | 文档自相矛盾（待作者收敛） | `README.md:1`（已停止维护/参考实现）、`:98`（旧 OBS 已移除）、`:102-114`（仍保留 OBS 叠加）、`:230`（桌面 Lysmor 实验性） | 根 README 同时声称旧形态移除/停止维护与保留 OBS/desktop 章节；本轮不改历史/README 正文（仅索引入口），详见 ADR 0002 §4 | 本轮实测 grep 行号确认；docs agent 仅改 README 文档表入口行 | 作者明确根 README 定位并清理过期段/加指针；不影响插件实现 |
| E6 | 设计阶段默认值冲突（风险） | `src/config.js:102`（scopeEnforcement 默认 strict）vs exposure §5.9（迁移初期 legacy 默认，strict 需验收后启用） | 本轮按用户“收紧”目标默认 strict；设计原意 M1/M2 先 legacy 保持行为、M3 验真宿主后切 strict。真实宿主未验证（C3），若宿主 `restrict({allow})` 语义与假设不同可能影响可见工具 | 单测矩阵/mock 通过；legacy 回退开关仍在（`config.exposure.scopeEnforcement='legacy'`）；真实 DSH ⏳；ADR 0003 记录 | 真宿主验收前可把默认改回 legacy 或用配置回滚；验收后固化默认并在设计正文更新 |
| E7 | 本轮已扩围并清零 | 静态门禁现同时禁止 adapter 之外直接 `ctx.tools.register/guard`、`systemPrompt.section`、`agent.inject`、`.messages.push`；本轮实跑违例 0（业务注入改走 `exposure/adapters/dsh-runtime.js`）。 |
| E8 | 设计/资产数字漂移 | `src/live2d-rig.js` 真实资产实测（deepseek-niang 82 controls/61 physics-output excluded/38 expressions/3 gestureGroups；c_0120 191 controls/56 excluded）；`tests/live2d-rig.test.mjs` | 仓库文档/README 旧描述（如 13 motion/38 表情/143 参数等）与真实 cdi3/physics3 解析数字不一致；临时 avatar 资产存在但部分被 `.gitignore`/pack 排除（deepseek-niang 不入 npm 包） | 以动态 `op=rig`/`op=list` 为唯一运行时事实源（modelHash 可对账）；本轮 `npm pack --dry-run --ignore-scripts --json` 实测 147 文件 / 8,705,539 bytes，`deepseek-niang/**` 已排除，无 `llm_config`/config.json/data/runtime 打包项（公共回退模型 c_0120 资产在内） | 文档中的固定数字改为“以 op=list/op=rig 实时为准”，避免硬编码；资产分发策略见 README/pack 结果 |
| E9 | 设计/安全风险（待确认） | `src/index.js:6134-6160`（`/live2d/meta` POST 接收 params/protocol/supports）、`src/live2d-rig.js` runtimeParams 覆盖范围 | 客户端上报的 runtime params 会进入 rig catalog 的 controls 范围覆盖（rangeSource=runtime）；协议版本/supports 亦为客户端自报。仓库内 `guardRoute` 只做路由侧访问防护，本轮未独立验证其对本机/同源调用的认证强度；恶意/错误客户端可能上报异常范围或假能力，影响校验/入队判断 | 单测只验证正常握手/关闭门控；未见本轮报告有鉴权绕过证据，标为待确认风险而非已证漏洞 | 在真宿主确认 `guardRoute` 认证边界；对 runtime min/max/def 做合理性与默认范围夹紧；能力仅作为下发许可之一，不用于安全授权；补伪造能力/极端范围负测 |

## 3. 本轮验证记录（实际输出摘要）

> 全部在本轮最后编辑后执行（若有后续编辑须重跑）。Windows PowerShell / Node v22.23.4。
>
> 1) **Node 显式全量**（83 个 `tests/**/*.test.mjs` 文件；见下“为何显式”）：
> `node --test --test-force-exit @files` → `tests 1162 / pass 1161 / fail 0 / cancelled 0 / skipped 1 / todo 0`，`duration_ms 11532.8885`，exit 0。
> 2) **专项**：`tests/exposure.test.mjs` 10/10；`tests/live2d-free-motion.test.mjs` 2/2；`tests/live2d-motion.test.mjs` + `tests/live2d-rig.test.mjs` 29/29（motion 22 + rig 7）；旧 Live2D 相关 46 合计通过（含 motion/rig 的本次运行）。
> 3) **Python 回归**：`py -3 -m unittest discover -s tests -q` → `Ran 564 tests in 42.716s` / `OK`；`py -3 -m unittest discover -s tests_py -q` → `Ran 35 tests in 6.582s` / `OK`。
> 4) **构建/产物**：`cd dsh-plugin/lysmor-companion; node build.mjs` → `built lib/`；`lib/exposure/**` 10 个文件与 `lib/live2d-motion.js`、`lib/live2d-rig.js` 已生成；最终 `git status` 与 `git diff --check` 见交付报告/§4。
> 5) **已知 flaky**：一次早期用目录参数 `node --test --test-force-exit tests/` 运行（只收敛到旧 1121 条、未包含新文件）时，`tests/context-wiring.test.mjs:707 M-5 冷启动 single-flight` 在并发负载下报 `5 !== 1`；该用例随后单独重跑通过，并在显式全量 1162 条中通过。结论：该时序敏感用例在并发负载下可能偶发，不归于本轮改动；仍建议后续查其 discovery 共享竞态或降低并发敏感度。新测试文件必须显式传入或确认测试发现规则，不能拿目录运行的旧 1121 数冒充包含新测试。
> 6) **未运行/未验证**：真实 Chrome/真实 DSH 宿主的加载与逐帧参数/像素验收、性能延迟测量、真实模型多帧目视验收（见 §2 C3/C10）。
>
> 7) **npm pack 核验（实际输出）**：`cd dsh-plugin/lysmor-companion; npm pack --dry-run --ignore-scripts --json` → exit 0；`dsh-lysmor-companion 0.3.0`，files 147，unpackedBytes 8,705,539；`lib/index.js`、`lib/client.js`、`lib/exposure/registry.js`、`lib/exposure/adapters/dsh-tools.js`、`lib/live2d-motion.js`、`lib/live2d-rig.js`、`src/live2d-motion.js`、`src/exposure/tools/direct.js` 均在包内；`deepseek-niang/**` 排除，`sensitive_or_model_assets_in_pack` 过滤（llm_config / config.json / data/ / runtime/fish_runtime / .env / deepseek-niang）命中 0；包含 c_0120 回退模型资产（texture/cdi3/moc3/model3/physics3/motions 样本）。
>
> 8) **文档链接**：README.md + docs/**/*.md 共 182 份 Markdown（docs 181 份）相对链接检查：md_links_checked=533，missing=0，missingRows=0（DESIGN-INDEX 覆盖 docs 全部 181 份；历史 review 文档中的绝对 file-style 链接按绝对路径解析后目标存在）；`git diff --check` exit 0。
>
> 本轮没有执行任何 `git add/commit/push/reset/clean/checkout--/branch -D/stash/worktree`；不修改真实用户 config/运行数据/模型目录。测试临时目录均在系统临时目录并清理（`LYSMOR_COMPANION_DIR` 指向临时目录；`globalThis.fetch` stub；`ctx.dispose()`）。

## 4. 变更文件与下一步建议

- **新增（实现）**：`src/exposure/{registry,scopes,policy,compile,index}.js`、`src/exposure/adapters/{dsh-tools,dsh-prompt}.js`、`src/exposure/rules/static.js`、`src/exposure/tools/{direct,call}.js`、`src/live2d-motion.js`、`src/live2d-rig.js`。
- **修改（实现）**：`src/index.js`（工具元数据迁出/统一挂载/作用域解析/静态规则编译结果/turn 审计/Live2D rig+animate+ack+status+握手）、`src/call-tools.js`、`src/call-hub.js`、`src/section.js`、`src/turn/lane.js`、`src/voice.js`、`src/live2d.js`、`src/config.js`、`src/client.js`；`lib/**` 由 `build.mjs` 同步生成（受控构建产物，不得手改）。
- **新增（测试）**：`tests/exposure.test.mjs`、`tests/live2d-motion.test.mjs`、`tests/live2d-rig.test.mjs`、`tests/live2d-free-motion.test.mjs`、`tests/fixtures/exposure/tools-snapshot.json`。
- **文档**：`docs/DESIGN-INDEX.md`、`docs/IMPLEMENTATION-AUDIT.md`、`docs/adr/0002-*.md`、`docs/adr/0003-*.md`、全量历史文档状态 banner、根 README 文档表入口；两份设计顶部实施状态回填。
- **下一步（按优先级）**：① 真实 DSH/Live2D 环境验证（C3/C10）+ 真 Chrome 逐帧/像素回归；② 补 P1 SSE/共享 mixer/TTL（C4/C5）；③ 完成 exposure M2 动态/aux 迁移和 M4 清理（C1/C2/A1–A4/E7）；④ 再排 P4–P7（C6–C9）。未过真实验收前，P1/P3 只宣“代码/单测完成（🔶）”，不宣“全阶段完成”。

## 5. 2026-12-19 本轮增量审计（真实 Chrome 验证后更新；历史行保留不改写）

> 本节只追加本轮事实，不删除上面的固定 39 项历史记录。未完成/未实证项不宣完成。

| 项 | 本轮状态 | 证据与残余 |
|---|---|---|
| A1–A4 | 本轮已完成清理 | 已删除 `RATIONAL_PROMPT` 兼容别名、`CALL_CONTROL_ALLOWED_TOOLS`、no-op 守卫 `createCallControlToolGuard`/`isCallControlToolAllowed` 与薄包装 `registerCallTools`；对应测试改为直接验证 manifest/统一 handler；`CALL_CONTROL_PROMPT` 仍由 manifest 规则编译（多通道文案）。 |
| C1 | 完成（本轮收口：动态/aux/context 唯一源） | `src/exposure/context.js` 共 27 条 ContextEntry（volatile header/模式更正/身份锚/情绪降级/时间锚/interrupt-note/attached-events/健康警报/理智时间与模式/call-origin/budget 与 TALK 标题/记忆降级/无记忆/基础摘要截断）；`section.js`、`context/budget.js`、`context/assembler.js`、`call-hub.js`、`index.js` 全部经 `contextText()`；分支 prompts 均由 `compileAuxPrompt(EXPOSURE_MANIFEST,...)` 生成；新增 `context-memory-entries.test.mjs` 静态+输出断言。真实 DSH 宿主内注入效果仍由 C3/C10 待验。 |
| C2 | 部分完成（M4 主体已清理） | 已删空守卫/薄包装/旧别名/`CALL_CONTROL_ALLOWED_TOOLS`；新增 `exposure/adapters/dsh-runtime.js` 集中接收 agent 注入与 decision.messages 写入；静态门禁扩围至 `agent.inject`/`.messages.push` 并 0 违例；仅保留 adapter 的 legacy `scopeEnforcement` 回退分支，待真实宿主验收后按 E6 决策。 |
| C3 | ⏳ 真实 DSH 宿主未验证 | 本轮真实 Chrome 只验证真实 `lib/client.js` + 真 PIXI/Live2D 模型；未在真实 DSH 宿主验证 `restrict({allow})` 语义/工具可见性。 |
| C4 | 部分完成（P1 SSE 客户端链路真实验证） | `/__lysmor-companion/live2d/events` SSE 路由 + 客户端 EventSource/phase/cue/cancel 已有；真实 Chrome 经真实 HTTP SSE 验到 connected=true、phase=thinking、cue 入列、过期 cue expired ack、cancel 后 active=0。真实 DSH 认证/心跳/背压/断线重连退避/连接指标未实证。；§13 本轮补客户端指数退避/抖动/上限与 onerror 定时重连（真实 Chrome eval 退避区间通过；未做断线重连注入）。；§14 已用真实 Chrome 注入 onerror 端到端验证自动重连成功（旧ES关闭→首档退避564ms→新ES connected 且 attempt 重置0）。 |
| C5 | 部分完成（P1 mixer + 共享采样已实现并真实验证） | 真实 Chrome 验证真实 `lib/client.js` L0 与 clip `ParamAngleZ`：base=0→peak 约17.88–17.96（目标18）→收尾回0；ack running/completed；修复 `beforeModelUpdate` 写入被 core.loadParameters 覆盖（包装 internalModel.update + 帧净增量回滚）；新增 `src/live2d-sampling-core.js` 单源：Node `live2d-motion.js` 直接 import，`build.mjs` 注入 `lib/client.js`，client clip 采样与 legacy `live2dEase` 只调用共享 API；新增 shared-sampling 3 测试。残余：仅旧动作预设 `live2dSample`（参数域超出 [-1,1]）保留本地线性插值并显式标注；多浏览器帧率/T1–T20 像素回归未完成。 |
| C6 | 部分完成（P4 服务端+客户端接线，真宿主未验） | 新增 director/contract 规则与接线（pre-step/assistant-stream/tool/turn-stopping/barge/SSE emit/账本 ack/TTL/冷却/shadow/sidecar 适配）；纯单测 29+ 通过；真实 Chrome L0 通过。真实 DSH 相位/多标签/真实 sidecar provider（需用户显式配置 provider/model 且未实测）仍 ⏳，不得宣全阶段完成。；§17 本轮修复导演重建前清理 thinking/settle 定时器（director-timers 1 测试）。 |
| C7 | 部分完成（P5，默认关闭合规） | 稳定契约 order122、11 条 motion 规则入 manifest、动态相位/开关补偿、内联解析器 host-gated（`inlineMarkers` 仍默认 false，仅 `enabled && hostFilterConfirmed` 生效）、schema gating 与多通道提示已实现；纯单测通过。真实宿主输出过滤证据仍缺 → `inlineMarkers=false` 符合设计“未证实前不得启用”。；§10 本轮修复 end 帧尾部 text/actions/rejected 消费（drainInlineFlush）。；§11 本轮补齐 inline action amp/durationMs 下发与客户端 preset 消费（需补真浏览器参数缩放曲线测量）。；§12 已用真实 Chrome 实测 preset action amp=0.5/durationMs=1800（tilt）：peak 6.981944561004639@558ms、末值0。 |
| C8 | 部分完成（P6） | `live2d-workshop.js` 存储/校验/LRU/导出 Motion3 与 `op=workshop` 门控接线、真实 catalog 单测通过；导出仅参数曲线（不含 stage/camera/events），抓取任意物/步态仍不支持（rig 明确 false）；工坊管理 UI 未新建。；§15 本轮修复 live2dGetWorkshop 未传 catalog 的缺陷，并按 modelId/modelHash/runtime.at 失效缓存（wiring 1 测试；真宿主 op=workshop 端到端未验）。；§16 新增真实 rig defaultCatalog 端到端测试（save/list/preview/export 不传 catalog + 无catalog负控 CATALOG_REQUIRED）。 |
| C9 | 部分完成（P7 观测） | `/live2d/status` 含 features/metrics/sse；ack 更新延迟与 director 账本；真实浏览器 ack 已验证；灰度矩阵/指标面板/真实启停演练与延迟比率面板未全部建成。；§18 本轮补齐 sidecar 观测白名单 attempts/unsupported/breakerOpen/lastErrorCode 与 breakerOpen 比值回退（sidecar-observability 1 测试）。；§19 本轮 /live2d/status 在 sidecarStats 之后构建 observability，director 富统计优先、外层回退（status wiring 1 测试）。 |
| C10 | 部分完成（新增真实 Chrome 证据） | 真实 Chrome 加载真实 `lib/client.js` + 真 `deepseek-niang` 模型跑通 L0/clip/SSE/ack/过期/cancel（结果见下）；真实浏览器 252×236 截图 55,339 bytes 非空；真实 DSH 与 T1–T20 全量像素/多浏览器回归仍 ⏳。 |
| E2 | 本轮已解决 | `recordInjection` 改为只存元数据（kind/session/chars/hash/entryIds/turn，不再存 preview 正文）；同时写 exposure audit 白名单元数据；context-wiring 两处断言改为无 preview + 降级 entryId；客户端审计面板仅显示字数/指纹，本来就不依赖 preview。 |
| E3 | 文案已解决，真宿主仍待验 | `rule.call-control.system` 段落改为多通道（内联仅宿主确认 / lysmor_live2d 工具 / 系统导演兜底）；真实控制会话未在 DSH 实测。 |
| E6 | 未决（保留） | 默认仍 strict，与设计迁移期 legacy 默认不同；需真实宿主验收后作者裁定。 |
| E7 | 本轮已扩围并清零 | 静态门禁现同时禁止 adapter 之外直接 `ctx.tools.register/guard`、`systemPrompt.section`、`agent.inject`、`.messages.push`；本轮实跑违例 0（业务注入改走 `exposure/adapters/dsh-runtime.js`）。 |
| E9 | 未解决风险 | `/live2d/meta` 客户端上报 runtime params/能力仍为信任边界风险；本次真实浏览器 harness 直接写 `LIVE2D_STAGE`/ranges 并调用 test API，不经过 `/live2d/meta` 握手，modelId/modelHash 握手仍留空待后续。 |

### 本轮新增发现/残余（不计入固定 39 项，追加待办）

- **N1 真实参数写入时序缺陷（已修+实测）**：PIXI `live2d-cubism4` 内部在 `beforeModelUpdate` 之后执行 `coreModel.update(); loadParameters()`，旧客户端把参数写在 `beforeModelUpdate` 会被覆盖；本轮改为包装 `internalModel.update` 并在更新后写入、下一帧先回滚上一帧净增量（防止 L0/收尾 clip 残值累积），真实 Chrome 验证通过。旧测试中“必须挂 beforeModelUpdate”的断言已更新为“update 后写入 + 保留 beforeModelUpdate 回退”。
- **N2 工具快照变更**：`tests/fixtures/exposure/tools-snapshot.json` 同步 `lysmor_live2d` 新描述（缩短且按配置门控）、`workshop` 参数对象、`opGates.workshop`；当前 manifestHash（snapshot）= `a4cd126e71f10c1132402b4bdcaf28aa7e07d17f59a9f6d60fb498e72cb4be7f`；规则 59、工具 26、上下文 27。
- **N3 默认开关**：`live2d.clipMixer.enabled` 已按设计“P1 验收后默认开”改为 `true`（真实 Chrome 证据在此）；`freeMotion/director/lifeLayer/contract/inlineMarkers/workshop` 仍默认 `false`（sidecar 仅在 director.enabled && mode=sidecar 且用户配置 provider/model 时才可能调用；无真实 provider 实证）。
- **N4 未接线模块**：`presence/expression.js`、`presence/lipsync.js`、`speech/voiceprint.js`、`audio/capture.js` 仍无真实 importer；`src/barge.js`（67 行、2 exports）无 importer 且不在原审计 B 项，需后续接线或正式废弃登记。
- **N5 新模块边界**：inline 模块参数白名单不按命令耦合、amp 范围 0..1（设计 0..2 处已知差异需裁）；workshop 导出仅参数曲线；sidecar 真实 provider/结构化输出未实证，默认关闭与失败降级已测。
- **N6 测试变更理由**：`exposure.test` 规则数 48→59、contextCount 0→27；`exposure-aux.test` 规则数 48→59（6 静态+42 aux+11 motion）；`context-wiring.test` preview 断言改为元数据/降级 entryId；`live2d.test` hook 断言改为 update-wrap + beforeModelUpdate 回退，派发断言接受 items[i]/it。均对应本轮设计实现/安全约束，不是放宽需求。
- **N7 本轮真实 Chrome 数据**（临时产物 `%TEMP%\lysmor-live2d-verify\{harness.html,run.mjs,result.json,result.png}`，不写入仓库运行态）：errors=[]；`l0Changed=true`；`clipPeak={base:0, peak:17.902286529541016, atPeak:347, delta:17.902286529541016}`；`clipAfter=0`；SSE `{connected:true, sid:'sess-verify'}`、phase=`thinking`、cueCount=1、afterStale=1（过期 ack 已记录）、afterCancel=0；acks 包含 seq9001 running/completed(714ms)、seq9901 running/cancelled、seq9902 expired。真实 DSH/T1–T20 未跑。

## 6. 2026-12-19 第二轮增量（P7 观测 + M4 清理 + P5 尾提示保护）

- **P7 灰度/观测**：新增纯函数 `src/live2d-observability.js` 与 `tests/live2d-observability.test.mjs`；`buildLive2dObservability` 只聚合开关矩阵 `rollout`、计数、ack 状态分布、sidecar/inline/sse/queue 比率与回退开关说明，分母为 0 返回 `null`，不接收/返回正文或未知字段；`/live2d/status` 新增 `observability`、`director` 聚合与 `sidecar.stats` 白名单；ack 路由累计 `metrics.ackStatus`；sidecar 请求按实际 `status/errorCode` 累计 ok/fallback/skipped/unavailable/explicit/busy/cooldown/errors/cancelled/stale/unsupported/timeout/invalid。定向观测测试 3/3 通过。
- **P5 尾提示保护**：抽出纯函数 `src/live2d-motion-compose.js`（`composeMotionText`）与 `tests/live2d-motion-compose.test.mjs`（4 测试）；优先级 tail（时间敏感尾提示，≤cap 完整保留）→ base 保底份额（≤40% 剩余预算）→ comp 压缩；任何截断段带省略号且总长 ≤ cap。`live2dComposeMotion` 已改为调用该纯函数；避免旧实现 `chunks.join().slice(0,cap)` 截掉相位指引或把基础摘要全部挤掉。
- **M4 清理**：删除 `RATIONAL_PROMPT` 兼容别名、`CALL_CONTROL_ALLOWED_TOOLS`、no-op `createCallControlToolGuard`/`isCallControlToolAllowed`、薄包装 `registerCallTools` 及 `registerEntries` 导入；新增 `src/exposure/adapters/dsh-runtime.js` 的 `injectAgentMessage`/`hasDecisionMessage`/`upsertDecisionMessage`，`index.js` 全部改走适配器；静态门禁测试扩围到四类旁路且实跑 0 违例；`tests/call-hub.test.mjs`、`call-tools.test.mjs`、`exposure.test.mjs`、`section.test.mjs` 对应断言更新。
- **C1 动态上下文**：ContextEntry 增至 27 条（新增 `ctx.volatile.interrupt-note`、`ctx.volatile.attached-events`、`ctx.tool.health-alert`），`interruptNote` 与 `index.js` 的附带事件/警报输出改由 `contextText` 渲染。
- **最终全量验证**：全量 Node 测试 1239 tests / 1239 pass / 0 fail / 0 skipped（exit 0）；`git diff --check` exit 0；真实 Chrome 证据沿用 §5 N7，本轮未重跑浏览器脚本。

## 7. 2026-12-19 第三轮增量（P1 共享采样 + 真实 Chrome 复跑）

- 新增 `src/live2d-sampling-core.js` 单源：`EASE_FNS`/`ease`/`sampleKeys`；语义为 t 夹紧 [0,1]、NaN→0、未知 easing 退化为 linear、插值结果夹紧 [-1,1]、支持 easingTable（端点按关键帧原值返回，关键帧范围由编译校验）。
- `src/live2d-motion.js` 删除本地 `ease`/`sampleKeys` 实现，改为从 core import 并再导出；`sampleMotionClip` 等内部调用继续使用同一绑定。
- `src/client.js` 的 `live2dClipEase`/`live2dClipSampleKeys` 改为只调用构建注入的 `window.__LYSMOR_SHARED_SAMPLING__`（缺失时显式抛错），不再保留第二份 clip 采样/缓动实现。
- `build.mjs` 在复制后把同一份 core 源码注入 `lib/client.js` 顶部（IIFE + window/globalThis 挂载）；实测 `lib/client.js` 含 `__LYSMOR_SHARED_SAMPLING__`（lib len 385644 / src 382222）。
- 新增 `tests/live2d-shared-sampling.test.mjs`（2 测试）：验证 motion 与 core 同一函数绑定、未知 easing→linear、easeOutCubic、t 夹紧、easingTable、client 无本地重复实现、build 注入产物存在。
- 全量 Node 测试：**1241 tests / 1241 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full8.txt`）。
- 真实 Chrome harness 重跑（`%TEMP%\lysmor-live2d-verify\run.mjs`，真实 `lib/client.js` + 真 PIXI `deepseek-niang`）：`errors=[]`、`hasTestApi=true`、`l0Changed=true`、`clipPeak={base:0, peak:17.9588565826416, atPeak:348, delta:17.9588565826416}`、`clipAfter=0`、SSE `{connected:true,sid:'sess-verify'}`、phase=`thinking`、cueCount=1、afterStale=1（过期 ack 已记录）、afterCancel=0；acks 为 9001:running → 9001:completed、9901:running → 9901:cancelled、9902:expired。
- 残余：共享范围为 clip 采样；旧 legacy `live2dEase`/`live2dSample`（preset/anims）仍是客户端旧实现，未迁共享；多浏览器帧率/T1–T20 像素回归仍未跑；其余 P4–P7 剩余项同 §5/§6。

## 8. 2026-12-19 第四轮增量（legacy 缓动收敛 + 参数域残余标注）

- `src/client.js` 的 `live2dEase` 不再保留本地 easing 分支，改为调用注入的共享 `window.__LYSMOR_SHARED_SAMPLING__.ease`（缺失显式抛错）；旧 preset/anims 中的 easing 现在与 Node `ease` 同语义（含 cubic 名称、t 夹紧、未知名称→linear）。
- `live2dSample` 保留为旧动作预设的**参数域**线性采样（关键帧值为角度/参数原值，如 -14/16，超出 MotionProgram 归一化 [-1,1]，不能套用 `sampleKeys` 的归一化夹紧），已在源码显式标注该域差异；作为 C5 明示残余不冒充已共享。
- `tests/live2d-shared-sampling.test.mjs` 增加第 3 条断言（legacy `live2dEase` 无本地 easing 分支、`live2dSample` 残余注释存在），测试 3/3；定向 live2d 相关 16/16 通过。
- 全量 Node 测试：**1242 tests / 1242 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full9.txt`）。
- 真实 Chrome harness 重跑（真实 `lib/client.js` + 真 PIXI `deepseek-niang`）：`errors=[]`、`l0Changed=true`、`clipPeak={base:0, peak:17.876571655273438, atPeak:346, delta:17.876571655273438}`、`clipAfter=0`、SSE `{connected:true,sid:'sess-verify'}`、phase=`thinking`、cue=1、afterStale=1、afterCancel=0、acks 9001 running/completed、9901 running/cancelled、9902 expired。
- 残余同 §7/§5：仅 `live2dSample` 本地参数域保留；其他 P4–P7 真实宿主/多浏览器/像素回归未实证；finish 门禁问题仍未解决。

## 9. 2026-12-19 第五轮增量（C1 收口：ContextEntry 27 条 + 静态断言）

- 复扫 `src/turn/*.js`、`src/context/*.js`、`src/call-hub.js`、`src/index.js` 动态提示路径：`buildListenerPrompt`/`buildSpeakerPrompt`/`buildTalkPrompt`/`buildMeetingPrompt` 全部走 `compileAuxPrompt(EXPOSURE_MANIFEST, ...)`；`buildTalkPreStep` 走 `assembleTalkContext`（标题来自 `ctx.assembler.talk-title.*` 与 `ctx.assembler.l2-title.*`）；`call-hub` origin brief 走 `ctx.call.origin-brief`；`interruptNote`、附带事件、警报均走 `contextText`；未发现剩余硬编码 prompt 正文（其余中文为状态/UI/探针/错误文案）。
- 迁移最后 3 处 assembler/budget 提示字面量：`'没有相关记忆'` → `ctx.assembler.memory-none`；`sections.memory` 降级占位 `'记忆暂时读不到'` → `ctx.assembler.degrade.memory-short`；基础摘要截断提示 `'（基础摘要已截断）'` → `ctx.assembler.base-summary-truncated`。ContextEntry 25 → **27 条**。
- 新增 `tests/context-memory-entries.test.mjs`（2 测试）：验证三条模板输出与原字面量逐字一致、ContextEntry 总数为 27、assembler/budget 源码不再硬编码这些提示且调用 `contextText`。
- 定向测试 99/99 通过；全量 Node 测试 **1244 tests / 1244 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full10.txt`）。
- C1 状态：动态/aux/context 唯一源迁移本轮收口（完成）；真实 DSH 宿主内注入效果仍属 C3/C10 待实证，不在本条冒充真宿主验证。

## 10. 2026-12-19 第六轮增量（P5 inline 尾部 flush 收口）

- 修复 `live2dOnAssistantFrame` 的 `end` 帧：此前 `parser.flush()` 只把 `tail.text` 追加到可见缓冲，`tail.rejected`（如 UNCLOSED/TIMEOUT）未计入指标、`tail.actions` 未派发、尾部 text 未驱动导演 text-delta；现新增 `drainInlineFlush`（`src/live2d-inline.js` 纯函数，归一化并保留 text/actions/rejected），`end` 帧统一消费：`tail.text` 写回可见缓冲并 `driveLive2dDirector('text-delta', ...)`、`tail.actions` 逐个 `live2dDispatchInline`、`tail.rejected` 累加 `LIVE2D_METRICS.inline.rejected`。
- 新增 `tests/live2d-inline-flush.test.mjs`（2 tests）：验证空值安全、真实 `createInlineParser` 对 `你好⟦m:no` flush 产生 `UNCLOSED` 拒绝记录且被 `drainInlineFlush` 保留；静态断言 `end` 帧确实消费 tail.text/actions/rejected 与 dispatch/metrics。
- 定向测试 25/25 通过（inline-flush + inline + observability）；全量 Node 测试 **1246 tests / 1246 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full11.txt`）。
- 残余：真实宿主 inline 输出过滤确认（`inlineHostFilterConfirmed`）仍缺，`inlineMarkers` 默认 false 合规；本轮未改客户端，未重跑浏览器 harness（沿用第四轮真实 Chrome 证据）。

## 11. 2026-12-19 第七轮增量（P5 inline action 的 amp/durationMs 消费）

- 服务端 `live2dDispatchInline` 的 action 分支在 `amp` 之外补发 `durationMs`：`Number.isFinite(Number(p.durationMs))` 时 `cmd.durationMs = Math.max(0, Math.min(8000, Number(p.durationMs)))`，与 inline parser 参数范围一致。
- 客户端 `live2dApplyPreset(model, name, opts)` 消费 `opts.amp`（夹紧 0..1，缺省 1）与 `opts.durationMs`（>0 时夹紧 50..8000，否则用预设原时长 `p.ms`）；帧渲染把采样值按“首帧 rest 基准”缩放偏差：`rest + (sample - rest) * amp`，避免把眼睑/嘴部等 rest=1 的参数错误压成半闭；`live2dCommand` 的 action 与 emotion preset 都把 item 传入 `live2dDispatch/live2dApplyPreset`。
- 新增 `tests/live2d-inline-action-amp.test.mjs`（1 测试）：静态断言服务端下发 amp/durationMs、clamp 规则、客户端 applyPreset 消费字段、rest 缩放公式、dispatch/item 透传。定向 inline-action-amp + live2d + inline-flush + shared-sampling 15/15 通过。
- 全量 Node 测试：**1247 tests / 1247 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full12.txt`）。
- 真实 Chrome harness 重跑（真实 `lib/client.js` + 真 PIXI `deepseek-niang`）：`errors=[]`、`l0Changed=true`、`clipPeak={base:0, peak:17.86628532409668, atPeak:346, delta:17.86628532409668}`、`clipAfter=0`、SSE `{connected:true,sid:'sess-verify'}`、phase=`thinking`、cue=1、afterStale=1、afterCancel=0、acks 9001 running/completed、9901 running/cancelled、9902 expired。
- 残余：本轮新增的 inline amp/durationMs 真实行为仅由静态断言覆盖，尚未在真实浏览器里测量 `ParamAngleY` 等预设参数缩放曲线；`durationMs` 目前只作用于 preset（native motion group 仍走库 motion，不消费 amp/durationMs）；真实宿主 inline 过滤确认仍缺。

## 12. 2026-12-19 第八轮增量（P5 inline action amp/durationMs 真实 Chrome 实测）

- 在真实 Chrome harness（真实 `lib/client.js` + 真 PIXI `deepseek-niang`）页面通过 `window.__REAL_CLIENT__.__lysmorLive2dTest.command` 注入 preset action：`{op:'action',action:'tilt',amp:0.5,durationMs:1800,seq:9101}`，每 25ms 采样 `ParamAngleZ` 共 84 点（>2000ms）。
- 实测结果（`%TEMP%\lysmor-live2d-verify\amp-result.json`，脚本 `run-amp.mjs`）：`ret='preset'`、采样前 `ParamAngleZ=0`、`peak={t:558ms, v:6.981944561004639}`、末值 `last=0`。目标峰值为 `0.5 × 14 = 7`，峰值时刻理论 `0.3 × 1800 = 540ms`，与实测一致（+18ms 采样/渲染调度误差）；证明 `amp` 按首帧 rest 基准缩放偏差与 `durationMs` 覆写时长均真实生效，预设结束回 0。
- 模型 motion definitions 含 idle/Upper Blink/Upper Nod/Upper Shake/Upper TailSwing/Upper Shy/Upper Wave/Upper HeadTilt/Upper Cheer/Upper Sway/招手/捧饭碗待机/加油；`tilt` 不在其中，走 preset 分支（`ret='preset'`）。
- 残余：native motion group action（definitions 命中时）仍走库 `model.motion`，不消费 amp/durationMs；实测为单浏览器/单模型；本轮无仓库源码改动，全量 Node 测试沿用 1247/1247（exit 0）。

## 13. 2026-12-19 第九轮增量（P1 SSE 客户端退避/重连调度）

- 客户端 `src/client.js` 新增 `live2dSseBackoffMs(attempt)`：`base=min(30000,500*2^min(8,attempt))`，jitter `0.8..1.2`，结果夹紧 `[200,30000]`（指数退避 + 抖动 + 上限）。
- `live2dCloseEvents` 清 `retryTimer`/`retryAttempt`/`nextRetryMs`；`live2dConnectEvents` 遇 pending `retryTimer` 且同 sid 直接 return（轮询不会绕过退避）；`onopen` 重置 `error/retryAttempt/nextRetryMs/lastEventAt`；`onerror` 关闭旧 ES、`LIVE2D_SSE.es=null`、按当前 attempt 计算 delay、attempt+1、setTimeout 后若同 sid 且无 ES 则重新 `live2dConnectEvents()`。
- 新增 `tests/live2d-sse-backoff.test.mjs`（1 测试）静态断言退避公式/jitter/封顶、pending guard、onerror 关闭+定时重连、onopen 重置与清理；定向 4/4 通过。
- 真实 Chrome harness eval（`%TEMP%\lysmor-live2d-verify\run-sse-backoff.mjs` / `sse-backoff-result.json`）：`hasBackoff=true`、`connected=true`、`sid='sess-verify'`；各 40 次采样：attempt0 `{min:400,max:594}`、attempt5 `{min:13320,max:19162}`、attempt20 `{min:24348,max:30000}`，与设计区间一致。
- 全量 Node 测试：**1248 tests / 1248 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full13.txt`）。
- 残余：本轮验证了退避函数区间与初始 SSE 连接，尚未在真实浏览器中做“断网/服务端断开→自动重连成功”的端到端故障注入；SSE 认证/心跳/背压/容量裁决仍按原审计残余。

## 14. 2026-12-19 第十轮增量（P1 SSE 断线→自动重连真实 Chrome 故障注入）

- 真实 Chrome harness 页面（真实 `lib/client.js`，`sess-verify` 已连 SSE）手动调用当前 `T.sse.es.onerror(new Event('error'))` 注入连接错误，随后等待 1.3s 采样（`%TEMP%\lysmor-live2d-verify\run-reconnect.mjs` / `reconnect-result.json`）：
  - before：`{connected:true,error:0,sid:'sess-verify'}`
  - afterErr：`{connected:false,error:1,retryAttempt:1,nextRetryMs:564,esNull:true,retryTimer:true,oldReadyState:2}`（旧 ES 已关闭 readyState=CLOSED，句柄置空，首档退避命中 400–600ms 区间并已排定时器）
  - afterRetry（1.3s 后）：`{connected:true,error:0,retryAttempt:0,nextRetryMs:0,esNew:true,retryTimer:false,sid:'sess-verify'}`（新 EventSource 对象建立并恢复连接，attempt/nextRetryMs 在 onopen 重置，retryTimer 清空）
- 结论：第九轮新增的退避/重连调度在真实浏览器中完成“错误→关闭→定时器→重连成功”端到端链路；本轮无仓库源码改动，全量 Node 测试沿用 1248/1248（exit 0）。
- 残余：未做真实断网/服务端进程退出场景（本次为浏览器 EventSource error 事件注入）；SSE 认证/心跳/背压/容量裁决仍按审计残余。

## 15. 2026-12-19 第十一轮增量（P6 workshop catalog 接线修复）

- 修复 `src/index.js` 的 `live2dGetWorkshop()` 真实缺陷：此前 `createWorkshop({ stateDir: STATE_DIR })` 未传 `catalog`（默认 catalog=null，依赖默认 catalog 的工坊方法会 `CATALOG_REQUIRED`），且单例不随模型/运行参数变化失效。
- 现在每次调用先 `exposureRigCatalog()` 取真实 rig catalog；缓存签名 `live2dWorkshopSig = [cat.modelId, cat.modelHash, LIVE2D_RUNTIME_PARAMS.at].join('|')`（不可用为 `'unavailable'`）；签名变化时重建 `createWorkshop({ stateDir: STATE_DIR, catalog: usable ? cat : null })`，保证工坊校验/编译/导出使用当前真实模型画像。
- 新增 `tests/live2d-workshop-wiring.test.mjs`（1 测试）：静态断言 `live2dGetWorkshop` 调用 `exposureRigCatalog()`、将 `catalog` 传入 `createWorkshop`、缓存签名含 `modelId/modelHash/runtime.at` 且命中 `live2dWorkshopSig === sig`。
- 定向测试 18/18 通过（workshop-wiring + workshop + free-motion）；全量 Node 测试 **1249 tests / 1249 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full14.txt`）。
- 残余：本轮为接线与静态回归验证，未在真实 DSH 宿主通过 `lysmor_live2d op=workshop` 执行 save/list/preview/export 端到端；workshop 管理面板 UI、抓取/步态视觉验证仍按原审计残余。

## 16. 2026-12-19 第十二轮增量（P6 真实 rig defaultCatalog 端到端测试 + E2 代码核对）

- 新增 `tests/live2d-workshop-real-catalog.test.mjs`（1 测试）：用仓库真实 `assets/live2d` 加载 `loadRigCatalog`（真实 modelId/modelHash），`createWorkshop({ stateDir: tmp, catalog: realCat })` 后**不逐调用传 catalog** 执行 save → list（断言 `entries` 含新条目）→ preview → exportMotion3（断言 `res.path` 真实存在）；另建无 catalog 的实例作负控，断言 save 返回 `CATALOG_REQUIRED`。验证第 11 轮 `live2dGetWorkshop()` 传入 catalog 的默认路径有效；定向 1/1，全量 Node 测试 **1250 tests / 1250 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full15.txt`）。
- 附代码核对（E2 历史行）：`recordInjection` 现仅写 `{at,kind,session,chars,hash,manifestVersion,manifestHash,entryIds[,turn,scope]}`，不再保存 `preview/text`；早期审计 E2 行是历史快照，已由后续实现收口。
- 残余：本轮为模块级真实画像 defaultCatalog 路径实证，未在真实 DSH 宿主通过 `lysmor_live2d op=workshop` 端到端；workshop 管理面板 UI、抓取/步态视觉验证仍属原残余。

## 17. 2026-12-19 第十三轮增量（P4 导演重建时定时器清理）

- 修复 `ensureLive2dDirector()` 在配置签名变化重建（含禁用/模式切换）时未清理旧 thinking/settle 定时器的问题：新增 `clearLive2dDirectorTimers()` 遍历清空 `live2dThinkingTimers`/`live2dSettleTimers` 两张 Map（clearTimeout + clear），在重建 `live2dDirector = createLive2dDirector(...)` 之前调用；避免旧 timer 在新导演/新相位上误触发 thinking-tick 或 settle-timeout。
- 新增 `tests/live2d-director-timers.test.mjs`（1 测试）：静态断言重建前调用清理、清理函数覆盖两张 Map 的值与 clear；定向 4/4 通过（director-timers + observability）。
- 全量 Node 测试：**1251 tests / 1251 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full16.txt`）。
- 残余：本轮为静态回归+定向/全量测试，未在真实 DSH 宿主做“运行中切换 director 配置签名触发重建”的实时观察；导演真实宿主相位/多标签验证仍属 C6/C10 残余。

## 18. 2026-12-19 第十四轮增量（P7 observability sidecar 计数补齐）

- `src/live2d-observability.js`：`counters.sidecar` 改用 `sidecarView` 白名单，补齐 `attempts`、`unsupported`、`breakerOpen`（并保留 `breaker` 兼容外层镜像字段）；`lastErrorCode` 仅当为字符串时保留并截断 32 字符；`ratios.sidecarOk/Fallback/Timeout/Invalid/Errors` 改用 sidecarView；`sidecarBreaker` 优先取 `breakerOpen`（显式 0 也优先），否则回退 `breaker`。
- 新增 `tests/live2d-observability-sidecar.test.mjs`（1 测试）：输入 `{calls:5,attempts:7,unsupported:2,breakerOpen:1,ok:3,secret:'不应该出现',lastErrorCode:'E'*80}` 断言 attempts=7/unsupported=2/breakerOpen=1/lastErrorCode 长度32/secret 不出现/sidecarOk=0.6/sidecarBreaker=0.2；另断言 `{breaker:1,breakerOpen:0}` 取显式0→ratio=0，零分母 ratio=null。
- 定向 4/4（新测试+旧 observability）；全量 Node 测试 **1252 tests / 1252 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full17.txt`）。
- 残余：`/live2d/status` 路由当前把外层 `LIVE2D_METRICS` 传给 `buildLive2dObservability`，director 的富统计仍只暴露在 `sidecar.stats`；若需 observability counters 直接消费 director.stats 需后续显式合并（避免双计/语义混用）。

## 19. 2026-12-19 第十五轮增量（/live2d/status observability 消费 director sidecar 富统计）

- 修复 `/live2d/status` 的组装顺序：原先 `obs = buildLive2dObservability({ features: f, metrics: LIVE2D_METRICS, sse: sseView })` 在 `sidecarStats` 计算之前构建，observability 永远只看外层镜像；现先计算 `sidecarStats`（director stats 白名单 + 截断 lastErrorCode），再以 `Object.assign({}, LIVE2D_METRICS, { sidecar: sidecarStats || LIVE2D_METRICS.sidecar })` 浅拷贝传入（不修改全局 LIVE2D_METRICS），director 富统计优先、sidecar 不可用时回退外层镜像。
- 新增 `tests/live2d-status-observability-wiring.test.mjs`（1 测试）：静态断言 status 路由块中 `sidecarStats = null` 在 `obs = buildLive2dObservability(` 之前、传参含 `sidecar: sidecarStats || LIVE2D_METRICS.sidecar` 且用 `Object.assign({}, LIVE2D_METRICS, ...)` 浅拷贝。
- 定向 5/5 通过（status-observability-wiring + observability-sidecar + observability）；全量 Node 测试 **1253 tests / 1253 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full18.txt`）。
- 残余：本轮为静态接线断言 + 纯函数单测，未在真实 DSH 宿主 HTTP 路由上直接请求 `/live2d/status` 校验响应 JSON；真实 sidecar provider 仍不可得。

## 20. 2026-12-19 第二十轮增量（设计对照修正：默认值回退 + 文档状态回填）

- 默认值按设计对齐：`src/config.js` 的 `exposure` 默认由 `registry/strict` 回退为 `legacy/legacy`（audit 仍 true）；`live2d.clipMixer.enabled` 默认由 `true` 回退为 `false`（其余 freeMotion/director/lifeLayer/contract/inlineMarkers/workshop 保持 false、rational.l0 true）。`src/exposure/policy.js` 的 `normalizeExposureConfig` 缺省也改为 `legacy/legacy`，仅显式传 `registry`/`strict` 才启用（仍保留 strict 路径供 M3 真宿主验收后开启）。恢复 `node build.mjs` 产物同步。
- 测试：新增 `tests/design-defaults.test.mjs`（1 测试）断言 DEFAULTS 与 normalize 的保守默认及显式 strict/registry 可开启；`tests/exposure.test.mjs` 的 M3 strict 用例改为显式 `{exposure:{mode:'registry',scopeEnforcement:'strict'}}` 不依赖默认；`exposure.test.mjs` 默认断言改为 legacy 并验证显式 strict。定向 38/38；全量 Node **1254 tests / 1254 pass / 0 fail / 0 skipped（exit 0）**（`%TEMP%\lysmor-full19.txt`）。
- 文档状态回填：[DESIGN-INDEX.md](DESIGN-INDEX.md) 顶部“部分实现的设计稿”说明与两条 canonical 行（free-motion/exposure）更新为当前真实进展（P0–P7 模块/测试/局部真 Chrome 证据已落地；M0/M1/M2 完成、M3 真宿主未证默认 legacy、M4 主体清理完成）；ADR 0003 行标注后续修订。历史正文与冻结设计不改，保留历史证据；[ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md) 追加“后续修订”节记录默认值回退、决策 6 已收口（recordInjection 仅元数据）与最新分级。
- 残余（未冒充已修正）：真实 DSH 宿主工具可见性/契约注入/T20、sidecar 真实模型路由、inline 宿主输出过滤确认、P3 三个固定表外动作的真实 Chrome 参数+像素验收、P1 camera/stage 轨道与 SSE <100ms 延迟记录、P6 真宿主 op=workshop 保存-重启-播放-删除/管理 UI/步态视觉、P7 真实启停演练/T1–T20 全矩阵、README/NOTICE/回退手册收口仍未完成，必须继续按设计与审计列项验证。

## 21. 2026-12-19 第二十一轮增量（真实 dsh web 宿主验证 + finish 根因定位）

- 真实 DSH web 验证环境：`~/.dsh/profiles/web` 的 `package.json` 已把 `dsh-lysmor-companion` link 到 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion`；以 `dsh --profile web --host 127.0.0.1 --port 0 --no-open` 启动隔离端口实例（日志仅无关 `tdb-agemem-dsh` 缺失告警），并设置 `LYSMOR_COMPANION_DIR=%TEMP%\lysmor-dshweb-state` 为空目录，避免读用户旧配置。
- 真实 web HTTP 闭环（带 token 会话 cookie + 同源 Origin）：GET `/` 200（len 51712，设置 cookie）；GET `/__lysmor-companion/live2d/status` 200，`features.clipMixer=false/freeMotion=false/director=false/lifeLayer=false/contract=false/inlineMarkers=false/workshop=false/rationalL0=true`，`observability.rollout` 同步；GET `/live2d/actions` 200 `latest=0 items=[]`；GET `/live2d/meta` 200 `catalog=143`；POST `/live2d/meta` 握手返回 `{"ok":true,"count":1,"protocolVersion":2}`，status `clientConnected=true` 且客户端能力保存；POST `/live2d/action {op:reset}` 返回 `{"ok":true,"seq":1,"op":"reset"}`，GET `/live2d/actions?since=0` 读到 `seq:1 source:route`；POST `/live2d/ack {seq:1,status:completed,latencyMs:120,source:dsh-web-verify}` 返回 recorded，status `acks` 含 completed/120，`observability.counters.ack={total:1,completed:1}`、`ratios.ackCompleted=1`；GET `/__lysmor-companion/panel` 200 `ok=true`。
- 验证边界：本轮验证的是真实 dsh web 宿主加载本仓库插件后的页面入口与 HTTP 路由/写读闭环，不等价于真实浏览器像素/多点帧 T1–T20 全矩阵；测试实例使用隔离状态目录，不改用户 desktop 配置；测试进程用完关闭。
- finish 根因与进展：默认堆导致 task-gate exit=134 OOM；设置 `NODE_OPTIONS=--max-old-space-size=8192` 后 task-gate 正常输出 `exit=1`。同时修正 6 处旧审计锚点、PLAN R2 真实出处锚、design-warrant 的 `request.hardConstraints`、requirement-package A01 真实 `probe:` 映射；`claim-check --root dsh-plugin/lysmor-companion` 72/72 OK，acceptance A01 1/1 mapped。剩余 task-gate 失败为 L1/L3 任务闭环载体缺失（capsules/欠账/realized/test 胶囊）与 five-stage 子会话记录缺失 [21,22,23,25,26,33]，不能靠伪造记录绕过；需运行完整五阶段/子会话流程后收口。

## 22. 2026-12-19 第二十二轮增量（第一性原理审计问题修复）

- 审计 sink 统一：`src/index.js` 接入 `setAuditSink(auditSink)` 并导入 `setAuditSink/getAuditSink`；aux/TTS/context 的 `recordExposure` 元数据统一进入主 `cache.injections`（cap 40，kind=aux/tts/context），`channel=injected:*` 的主注入仍由 `recordInjection` 直接记录一次，避免重复；`ctx.effect` 清理时只在仍是当前 sink 时置空。`src/exposure/context.js` 改用 registry 导出的 `EXPOSURE_MANIFEST_VERSION`，不再硬编码 1。
- shadow 兜底不变量：新增 `live2dDirectorOwning(sid)`（enabled && shadow!==true && 存在 director 状态且 phase 非 idle）；`autoLive2dForControl` 仅在 owning 为真时让位，shadow 或无导演状态时保留旧 auto 表情兜底；auto 入队同时递增 `LIVE2D_METRICS.actionsBySource.auto`，指标初始化与 `buildLive2dObservability` 白名单均加入 `auto`。
- 真实客户端模型身份：`live2dLoadModel` 成功加载时记录实际 modelId（`deepseek-niang` 或回退 `c_0120`）；/live2d/meta 握手改为上报 `LIVE2D_CTL.modelId/modelHash`（不再固定空串）；服务端 POST 在 modelHash 缺失且 modelId 与 `exposureRigCatalog()` 匹配时用 catalog 的 `modelHash` 补全。真实 dsh web 复验：`modelId=deepseek-niang`、`modelHashPrefix=sha256:3ec00`，默认 features 全关且 `rationalL0=true`，action seq1 / actions 读回 / ack completed / observability actionsBySource 含 auto:0 / panel 200。
- 策略与通话一致性：`src/exposure/policy.js` 的 `allowedToolNames`、`denyReasonFor`、`createExposureToolGuard` 缺省 enforcement 统一回退 `legacy`，与 `normalizeExposureConfig` 默认对齐；strict 用例显式传 strict。`call-hub.handleSay` 现在强制要求 `callToken` 并通过 `verifyCallOwner`；`call-hub.test.mjs` 的活跃通话 handleSay 调用同步带 token。
- 设计澄清（不夸大）：L0 当前按运行期参数 ranges + claimed 优先级过滤标准参数，不依赖全量 Rig Catalog ownership；眼睛控制 `overrideBlink:true` 以 ADR 决策 5/live module 为准；P6 pickup/putdown、gait/walk 在真实 rig 能力中为 unsupported/experimental，不视为已支持；所有新 Live2D 能力默认仍关闭（P7 保守矩阵）。
- 测试与构建：定向 63/63 通过；新增 `tests/audit-sink-shadow-wiring.test.mjs`（3 测试）与 observability auto 断言；全量 Node 测试 **1281 tests / 1280 pass / 1 skipped / 0 fail（exit 0）**；`node build.mjs` exit 0；真实 dsh web 隔离实例复验通过（测试进程已关闭）。
- ADR 0003 后续修订同步：决策 7 已修订（控制提示不再强制每轮调用 live2d 工具），并记录 shadow/auto/audit sink/modelId 与策略默认变更。

## 23. 2026-12-19 第二十三轮增量（任务闭环载体补齐与门禁顺序阻塞）

- 需求包补齐：`requirement-package.md` 的 8 条覆盖轴全部落地（业务实体/业务场景/字段口径/状态与枚举/边界与异常/并发与幂等为 confirm，权限与组织 derive fact: F1，兼容与存量为 na 并写明理由）；A01 映射保留真实 `probe:`；待确认项改为已登记 Q1（open、blocking=false）。
- 设计包与保证账：`design-package.md` 按当前任务库模板补齐全部规定 H2，设计映射表 D1–D3 的 `planned:` 精确覆盖 8 个源码文件；`design-warrant.json` 置 `status=ready`、`referencePolicy=no-reference` 并写清检索范围与理由，补齐 deliverables 的 reader 与 dimensions；`vault.mjs check` 通过（checked=6），INDEX 已重建 design/test 链接。
- 基线、一致性与胶囊链：`baselines/manifest.txt` 对 4 个 tracked 文件记录 `git show HEAD` 改前全文 sha256，对 4 个 untracked 新文件按新增登记；`conformance.mjs capture` 结果 planned 8 / extra 0 / missing 0 / 偏差放行 0 / 结论一致；requirement→design→dev→test 四枚胶囊自洽、欠账全兑现，`capsule.mjs verify` exit 0；派单包 digest `bb7661df20e5` 有效。
- 事实账、未知账与探针：`evidence.mjs fact` 记录 F1（design-defaults 回归 exit 0），`evidence.mjs ask` 登记 Q1（blocking=false）；真实负控 P1 通过 `probe.mjs record` 记录——临时把 `src/config.js` 的 clipMixer 默认改回 true 时 `design-defaults.test.mjs` exit 1（baseline），逐字节恢复原文件后 exit 0（after）；`probe.mjs verify` 与 `evidence.mjs check` 均通过，恢复后字节一致（config restored exact=true）。
- 子会话记录：通过 DSH 正规 `session/fork` RPC（origin=side，父会话为作者会话）创建真实子会话 `session-c0b734e9-d9c9-4960-918d-ca809d7b662b`，并用隔离 web 实例 + `scm-analysis` 预设临时 overlay 投递 requirement 评审消息；子会话日志记录父链与 43+ 事件，含真实工具调用读取任务包，gate33 已通过。该子会话是 side child 而非 subagent delivery（隔离实例中作者树根不在 live tree，subagent/prompt 返回 delivery-unavailable）。
- 门禁与 finish：原始缺口 [21,22,23,25,26,33] 已全部转绿；`task-gate` 当前 exit 1 且仅剩 `FAIL [34] 设计材料已写（status=ready）但 stage 仍为 requirement；先推进 stage=design 再过设计门`。`task-advance --task <task> --to design` 返回 `REFUSED gates=34`，形成循环：gate34 要求先推进 stage=design，而 task-advance 的 pre-gate 要求 gate34 先绿；L3 下 gate25 强制 test 胶囊、gate23 强制 realized/conformance、conformance 需要 design-package，无法通过临时移除载体合法绕过。未手改 STATUS/TASK 的 stage，也未修改中央仓工具。
- finish 真实回执：`FINISH-RECEIPT task=lysmor-companion-design-completi-8864c7 stage=requirement gate=task-gate exit=1 failures=[34] claims=72/72 ok acceptance=1/1 mapped VERDICT: FAIL receiptSha=621afa04f6df0ce47a364f97d9327de7f7bb6a8cf2734fd22c8b6877262a2c9a gateFailures: 34`。
- 建议：修复中央仓门禁顺序——让 task-advance 的 pre-gate 对 gate34 的“stage 仍在 requirement”提示做进入 design 前豁免，或让 gate34 只在 `stage >= design` 时校验；修好后重跑 task-advance 与 finish。
- 记录口径：本轮只记录可见 PUA 交付输出，不记录评分、不发起 survey、不写 feedback 文件；未执行 git 写操作。

## 24. 2026-12-19 第二十四轮增量（交付文档链接与门禁阻塞复核）

- 文档链接复核：根 `README.md` 34 条相对链接 missing=0；`docs/DESIGN-INDEX.md` 211 条相对链接 missing=0；`docs/adr/0002-design-doc-status-and-canonical-map.md` 33 条 missing=0；`docs/adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md` 8 条 missing=0。
- 文档集合核对：`docs/` 下 Markdown 实际 181 份，与 `DESIGN-INDEX.md` 声明的 181 份一致。
- 工作区洁净度：`git diff --check` exit 0（仅 CRLF 转换提示，无 whitespace 错误）；未执行任何 git 写操作。
- 子会话阶段覆盖复核：真实 side child `session-c0b734e9-d9c9-4960-918d-ca809d7b662b` 日志 43 events，按 gate33 的 `hasTaskWork` 口径核对，requirement/design/test 三词均已命中，dev 暂未命中；后续进入 dev 前需补真实 dev 子会话工作记录。
- 门禁阻塞持续：`task-gate` 仍仅 `FAIL [34]`；`task-advance --task <task> --to design` 仍返回 `REFUSED gates=34`；task-gate 无官方 waiver/顺序参数，未手改 stage。
- 记录口径：只记录可见 PUA 交付输出，不记录评分、不发起 survey、不写 feedback 文件。

## 25. 2026-12-19 第二十五轮增量（当前制品全量验证与任务状态账回填）

- 测试入口实测（插件目录 `dsh-plugin/lysmor-companion`）：`node --test tests/` exit 0，测试 1120 / 通过 1119 / 跳过 1 / 失败 0；插件根 `node --test` exit 0，测试 1281 / 通过 1280 / 跳过 1 / 失败 0。两条命令均为本轮真实输出，差异来自 Node 测试发现范围，不把 1281 写成 `node --test tests/` 的结果。
- 构建与同步：`npm run build` exit 0（输出 `built lib/`）；`git diff --check` exit 0（仅 CRLF 换行提示，无空白错误）；工作区未执行任何 git 写操作。
- 任务账回填：`STATUS.md` 的当前判断、当前阶段交付位（需求/设计/测试已交，实施 RESULT.md 与交付门未建）、阻塞与下一步已按真实状态回填；未改状态、holder、stage、轮次。
- 门禁现状：`task-gate` 仍仅 `FAIL [34] 设计材料已写（status=ready）但 stage 仍为 requirement；先推进 stage=design 再过设计门`；`task-advance --to design` 仍返回 `REFUSED gates=34`，门禁顺序死锁未解除，未手改 stage 或中央仓工具。
- 记录口径：本轮只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 26. 2026-12-19 第二十六轮增量（待确认兼容旧开关审计）

- 审计发现（待确认，不删）：`dsh-plugin/lysmor-companion/src/config.js:953` 的 `proactive.notify` 在配置面板描述中注明“未实现：当前没有系统通知通道；关闭与否都只缓存到面板（保留字段做兼容）”。该字段仍被默认配置（config.js 第 38 行）与 BOOL_PATHS（config.js 第 272 行）引用，用于兼容旧配置；两份 canonical 设计（design-live2d-free-motion-2026-12-19.md、design-single-source-exposure-2026-12-19.md）未把系统通知通道列为必做，源码无其他生产消费方。
- 分类：待确认的兼容旧开关（非 canonical 设计要求，非本轮可自行删除项）；建议保留字段与面板说明，若后续产品确认不做通知通道，再按兼容策略在配置模板/文档中统一标注废弃；本轮不扩需求、不删字段。
- 验证口径：本项为只读审计记录，不新增代码改动；`claim-check`、`finish` 与 `git diff --check` 结果见本轮交付。

## 27. 2026-12-19 第二十七轮增量（P7 运维文档收口与设计索引/README 状态同步）

- P7 文档交付：新增 `docs/live2d-free-motion-operations-2026-12-19.md`，包含配置默认矩阵、按阶段回退手册、已知限制与未验证项、验证入口；明确许可口径仍以 `dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md` 为准，未修改 NOTICE。
- README 状态同步：根 `README.md` 的两条 canonical 设计行与 ADR 0003 行已按当前审计事实回填——Live2D free-motion P0–P7 模块/测试与局部真实 Chrome 证据已落地、真实 DSH 宿主/全矩阵/部分真机视觉未验收、flags 默认关闭且 `clipMixer.enabled=false`；exposure M0/M1/M2 完成、M3 代码+单测完成但默认 legacy/legacy、M4 主体清理与审计 sink 接线完成。新增 P7 运维手册入口。
- 设计索引修正：`docs/DESIGN-INDEX.md` 覆盖计数更新为 182 份（canonical 26 + superseded 5 + historical 45 + research 29 + review 77 = 182，与递归统计 `docs/` 下 Markdown 文件数一致）；canonical 区新增 P7 运维手册行；§7 中将 `clipMixer` 默认值改为 false（§20 设计对照回退），残余项更新为真实未验证项（真实 DSH 宿主/Chrome 页面/sidecar 真实 provider/workshop 真宿主/P3 固定表动作/camera-stage/SSE 延迟/T1–T20 多浏览器像素回归等），删除已解决的“E6 strict/legacy 冲突、E9 modelId/modelHash 握手未做”等过期表述。
- 链接与洁净度：README 35 条相对链接 missing=0；DESIGN-INDEX 212 条相对链接 missing=0；新运维手册 3 条相对链接 missing=0；`git diff --check` exit 0（仅 CRLF 提示，无空白错误）。
- 本轮为文档与索引收口，不改代码、不改 NOTICE、不删历史证据、不执行 git 写操作；插件全量测试/构建沿用第 25 轮实测（`node --test tests/` 1120/1119 pass/1 skipped；`node --test` 1281/1280 pass/1 skipped/0 fail；`npm run build` exit 0）。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 28. 2026-12-19 第二十八轮增量（真实 Chrome 固定表外三轨自由动作参数/像素验收）

- 环境：真实 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`，headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本与结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-p3-multitrack.mjs`、`p3-multitrack-result.json`、`p3-before.png`、`p3-peak.png`（未提交，不改仓库代码）。
- 验证对象：固定表外的客户端三轨自由动作组合“歪头 + 抬头 + 眨眼”，通过客户端测试入口 `T.pushClip` 注入（900ms、fadeIn 80ms、fadeOut 120ms）：`ParamAngleZ` override keys `[[0,0],[0.5,0.6],[1,0]]`；`ParamAngleY` override 同 keys；`ParamEyeLOpen` additive keys `[[0,0],[0.2,-0.85],[0.5,-0.85],[1,0]]`；`T.pushClip` 返回 `animate`。
- 测试输入修正（非客户端缺陷）：首跑眨眼轨误用 override 正向 keys `[0,1],[0.5,0.05],[1,1]`；按混合公式 `neutral + v*(v>=0 ? max-neutral : neutral-min)`，`ParamEyeLOpen` 的 neutral=1，正向值仍映射为 1（全程 1）；按设计 §6 示例改为 additive 负向 -0.85 后重跑成功。旧结果已由本次重跑结果覆盖。
- 真实采样（44 个 25ms 间隔采样）：动作前 `ParamAngleZ=0`、`ParamAngleY=0`、`ParamEyeLOpen=1`；`ParamAngleZ` 与 `ParamAngleY` 在 458ms 同时达到峰值 **17.79199981689453**，末次 1167ms 回到 **0**；`ParamEyeLOpen` 在 210ms 达到最低值 **0.15000000596046448**（眨眼闭合方向），末次 1167ms 回到 **1**；44 个采样覆盖三轨轨迹。
- 像素证据：动作前截图 55215 bytes，sha256 `671a4c6c39505d9066dd81846460394ce139de9257d3bca6334799db561580ed`；峰值截图 55504 bytes，sha256 `813f75b4ef36ce3b6e17074503bd216284a874e3ac91953b833b60c0a6d9940c`；`changed=true`，真实渲染画面发生像素变化。
- 边界（不夸大）：本轮证明客户端 `T.pushClip` 的三轨“歪头+抬头+眨眼”参数轨迹与真实像素变化；不证明服务端 `op=animate` 编译/LLM→校验→入队→SSE 端到端链路（服务端编译由既有 Node 回归覆盖），不证明抬手或其他固定表外样例（如捧饭碗/探头招手），不证明真实 DSH 宿主验收；这些仍保留在 P3/P7 未验证残余中。
- 对设计与残余的影响：为 P3/T1 的固定表外真实 Chrome 参数与像素双验收补一条三轨真机证据；本轮不修改任何源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 29. 2026-12-19 第二十九轮增量（真实 Chrome 第二固定表外样例：歪头+抬手+手部）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-p3-arm.mjs`、`p3-arm-result.json`、`p3-arm-before.png`、`p3-arm-peak.png`（未提交，不改仓库代码）。
- 参数探测：真实模型参数范围 `ParamArmRA` min -8 / max 60 / def 0，`ParamHandR` min -90 / max 90 / def 0（`run-arm-dump.mjs` / `arm-param-dump.json`）。
- 验证对象：第二个固定表外客户端三轨组合“歪头 + 抬手 + 手部”——`ParamAngleZ` override keys `[[0,0],[0.5,0.6],[1,0]]`；`ParamArmRA` additive keys `[[0,0],[0.35,0.8],[0.65,0.8],[1,0]]`；`ParamHandR` additive keys `[[0,0],[0.4,0.6],[0.7,0.6],[1,0]]`；时长 1000ms、fadeIn 80ms、fadeOut 120ms；`T.pushClip` 返回 `animate`。
- 真实采样（48 个 25ms 间隔采样）：动作前三参数均为 0；`ParamAngleZ` 在 504ms 达到峰值 **17.665199279785156**；`ParamArmRA` 在 371ms 达到 **48**；`ParamHandR` 在 426ms 达到 **54**；末次 1271ms 三参数均回到 **0**。
- 像素证据：动作前截图 55261 bytes，sha256 `525c983995f00997788ca129ed86099756ca18321d1f1485ea147af48fc4f36f`；峰值截图 55244 bytes，sha256 `257686249262ae168126ef7f82b4ae9b07213e3b92d64aa86303e5c8e305526d`；`changed=true`。
- 边界（不夸大）：本轮证明客户端 `T.pushClip` 的第二条固定表外三轨参数轨迹与真实像素变化；不证明服务端 `op=animate` 编译/LLM→校验→入队→SSE 端到端链路，不证明真实 DSH 宿主、其他固定表外样例或完整 T1–T20 矩阵；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 30. 2026-12-19 第三十轮增量（真实 Chrome 第三个固定表外样例：从左侧探头招手）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-p3-peek.mjs`、`p3-peek-result.json`、`p3-peek-before.png`、`p3-peek-peak.png`（未提交，不改仓库代码）。
- 验证对象：第三个固定表外客户端四轨组合“从左侧探头招手”——`ParamAngleX` override keys `[[0,0],[0.4,0.6],[0.7,0.6],[1,0]]`；`ParamAngleZ` override keys `[[0,0],[0.5,0.6],[1,0]]`；`ParamArmRA` additive keys `[[0,0],[0.35,0.8],[0.65,0.8],[1,0]]`；`ParamHandR` additive keys `[[0,0],[0.4,0.6],[0.7,0.6],[1,0]]`；时长 1000ms、fadeIn 80ms、fadeOut 120ms；`T.pushClip` 返回 `animate`。
- 真实采样（48 个 25ms 间隔采样）：动作前四参数均为 0；`ParamAngleX` 在 421ms 达到 **18**；`ParamAngleZ` 在 502ms 达到 **17.61479949951172**；`ParamArmRA` 在 370ms 达到 **48**；`ParamHandR` 在 421ms 达到 **54**；末次 1262ms 四参数均回到 **0**。
- 像素证据：动作前截图 55272 bytes，sha256 `c8393d7c31db8ed9c111e37f7afc4853649a72bc6f32177ff3b30df6144d1d66`；峰值截图 55470 bytes，sha256 `c78895006a9933934700d0f49ab495dc6b373a3792a3626c027b53cc96efd202`；`changed=true`，真实渲染画面发生像素变化。
- 边界（不夸大）：至此三个固定表外客户端多轨样例（§28 歪头+抬头+眨眼、§29 歪头+抬手+手部、本轮从左侧探头招手）均有真实 Chrome 参数轨迹与像素变化证据；但都只证明客户端 `T.pushClip` 播放，不证明服务端 `op=animate` 编译、LLM→校验→入队→SSE 端到端链路，不证明真实 DSH 宿主或完整 T1–T20 矩阵；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 31. 2026-12-19 第三十一轮增量（真实 Chrome P1 camera/stage 混合轨道验证）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-p1-cam.mjs`、`p1-cam-result.json`、`p1-cam-before.png`、`p1-cam-peak.png`（未提交，不改仓库代码）。
- 验证对象：同一 clip 时间轴混合参数轨 + stageTracks + cameraTracks（`durationMs=1400`、fadeIn 100ms、fadeOut 150ms、priority 2）：`ParamAngleZ` additive keys `[[0,0],[0.25,0.25],[1,0]]`；stageTracks `x: -0.9→-0.2 (0..0.35, easeOutCubic)`、`scale: 0.95→1.05 (0..0.35, easeOutCubic)`、`x: -0.2→1.0 (0.65..1, easeInCubic)`；cameraTracks `zoom: 1→1.18 (0..0.4, easeOutCubic)`、`x: 0→0.18 (0.1..0.6, easeInOutCubic)`；`T.pushClip` 返回 `animate`。
- 真实采样（56 个 25ms 间隔采样，读取 `T.stage.cam/place` 与 `ParamAngleZ`）：基线 `zoom=1,x=0,y=0,px=0,py=0,ps=1,z=0`；`zoom` 在 588ms 达到 **1.18**；`cam.x` 在 854ms 达到 **0.18**；`stage.x` 起点附近 28ms 最小 **-0.7955330259782343**、末段 1404ms 最大 **0.9386280550620911**；`stage.scale` 在 505ms 达到 **1.05**；`ParamAngleZ` 在 377ms 达到 **7.327142715454102** 后回落，末次 1481ms 回到 **0**。
- 末态与像素：末次 1481ms camera/stage 保持最终态 `zoom=1.18, cam.x=0.18, stage.x=0.9386280550620911, stage.scale=1.05`（与设计 T6“结束停在最终态”一致）；动作前截图 55198 bytes，sha256 `c8b62eb5da870a0650f05826c335ded28fbb7e08dea3dee0024192b0232222d7`；峰值截图 58922 bytes，sha256 `78d5adcdd5cf3f8cbc951eadff78bc37b102480040fb9c4c5b2365f555e5fab3`；`changed=true`。
- 边界（不夸大）：本轮证明客户端 `T.pushClip` 在同一时间轴混合参数轨/cameraTracks/stageTracks 的真实 Chrome 参数轨迹与像素变化；未验证 `reset`/新 clip 抢占后的复位残留、SSE <100ms 延迟记录、服务端 `op=animate` 编译/LLM→校验→入队→SSE 端到端链路、真实 DSH 宿主或完整 T1–T20 矩阵；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 32. 2026-12-19 第三十二轮增量（真实 Chrome camera/stage reset 复位验证）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-p1-cam-reset.mjs`、`p1-cam-reset-result.json`、`p1-cam-reset-final.png`、`p1-cam-reset-after.png`（未提交，不改仓库代码）。
- 验证对象：同一 clip 混合 `ParamAngleZ` + stageTracks + cameraTracks（`durationMs=900`、fadeIn 80ms、fadeOut 120ms、priority 2），通过 `T.pushClip` 注入（`ret=animate`）；52 个 25ms 采样后 clip 到最终态，再执行 `T.command(m,{op:'reset',seq:9702})` 并等待 160ms 采样。
- 最终态采样（1392ms）：`zoom=1.18`、`cam.x=0.18`、`cam.y=0`、`stage.x=0.8711907540137251`、`stage.y=0`、`stage.scale=1.05`、`ParamAngleZ=0`。
- reset 复位：`T.command` 返回 **`reset`**；160ms 后采样 `zoom=1`、`cam.x=0`、`cam.y=0`、`stage.x=0`、`stage.y=0`、`stage.scale=1`、`ParamAngleZ=0`；`T.state.clips` 剩余数量 **0**（clip 队列已清空）。
- 像素证据：最终态截图 49908 bytes，sha256 `4925a4093c6188a49c201162b3e511ac6fd71ce5fe63a64da15673aff0607d98`；reset 后截图 55641 bytes，sha256 `c74b37ba77be56ec78c197340bd9033ec252aded263d22e40a698f7207489e0a`；`changed=true`，reset 后画面恢复。
- 边界（不夸大）：本轮在真实 Chrome 客户端证明 camera/stage 轨道结束停在最终态后 `op=reset` 能回到基线并清空 clips；未验证新 clip 抢占旧 camera/stage 轨的残留、SSE <100ms 延迟记录、服务端 `op=animate` 编译/LLM→校验→入队→SSE 端到端链路、真实 DSH 宿主或完整 T1–T20 矩阵；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 33. 2026-12-19 第三十三轮增量（真实 Chrome SSE avatar/phase 应用延迟实测）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；harness 提供 `/__lysmor-companion/live2d/events` SSE 与 `/test/sse` 推送入口；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-sse-latency.mjs`、`sse-latency-result.json`（未提交，不改仓库代码）。
- 连接与测量：客户端 `T.setSession("sess-verify"); T.connectEvents()` 后 `T.sse.connected=true`、`sid=sess-verify`、`es.readyState=1`、初始相位 thinking；页面在真实 EventSource 上注册 `avatar/phase` 监听（在客户端既有事件处理之后执行），记录 `Date.now() - msg.ts` 作为“到达并应用”延迟；Node 端以 `Date.now()` 作为发送时间戳，向 `/test/sse` 连续 POST 5 条 `avatar/phase`（turn=8，step 1..5，thinking/speaking 交替），全部 HTTP 200。
- 实测结果：5 条全部收到，逐条延迟 **7 / 2 / 2 / 2 / 2 ms**，最小 **2ms**、最大 **7ms**、平均 **3ms**，`allUnder100=true`；收到相位依次 thinking、speaking、thinking、speaking、thinking（step 1..5）；末态 `phaseAfter=thinking`、`connected=true`、`lastEventAt=1797672220460`。
- 对照设计目标：设计 §11.4/§14 要求“SSE 正常路径客户端应用 <100ms（同机实测并写入测试记录）”，本次同机真实 Chrome 5 条样本全部 <100ms，最大 7ms，满足该正常路径目标。
- 边界（不夸大）：仅为同机 localhost 正常路径、真实 Chrome EventSource + harness SSE 推送的 5 条样本；未验证跨网络/WAN 延迟、断线重连与轮询兜底延迟、多标签隔离、真实 DSH 宿主 eventBus/hook 产生相位事件的端到端延迟；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 34. 2026-12-19 第三十四轮增量（真实 Chrome 新 clip 抢占旧 camera/stage 轨验证）

- 环境：真实 Chrome（headless=new）加载仓库真实 `dsh-plugin/lysmor-companion/lib/client.js`、真实 PIXI/Live2D `deepseek-niang` 模型与 harness 页面；脚本/结果位于系统临时目录 `%TEMP%/lysmor-live2d-verify/run-preempt.mjs`、`preempt-result.json`、`preempt-before.png`、`preempt-after.png`（未提交，不改仓库代码）。
- 验证对象：先推旧 clip A（priority 2、durationMs 2000、fadeIn 50ms、fadeOut 50ms）：`ParamAngleZ` additive + stageTracks `x: -0.9→-0.2 (0..0.5, linear)` + cameraTracks `zoom: 1→1.18 (0..0.8, linear)`；A 运行 420ms 后推入新 clip B（priority 3、durationMs 800、fadeIn 0、fadeOut 0）：`ParamAngleY` additive + stageTracks `x: 0→0.5 (0..1, linear)` + cameraTracks `zoom: 1→1.5 (0..1, linear)`；`retA=animate`、`retB=animate`。
- 抢占前采样（A 运行 420ms）：`zoom=1.0474412500053645`、`cam.x=0`、`stage.x=-0.6048099999666214`、`stage.scale=1`，说明旧 A 的 camera/stage 轨正在生效。
- 抢占后采样（B 推入后 60 个 25ms 采样）：810ms 时 `zoom=1.4980625000596046`、`stage.x=0.4980625000596046`、`stage.scale=1`，活跃 clips 为 `[{seq:9802,priority:3,steal:false,done:false}]`；末次 1571ms 活跃 clips 为 `[]`，camera/stage 保持 `zoom=1.4980625000596046`、`stage.x=0.4980625000596046`，未残留旧 A 的 `zoom=1.18` 或 `stage.x=-0.2` 目标值。
- 像素证据：抢占前截图 55226 bytes，sha256 `fae3f78977f7447816de469d02c925eae0e31a9041e10064aaf97aad140333d3`；抢占后截图 58220 bytes，sha256 `b99b962c7b56acfce7ecb8a229615dec8ab564310ddd1d19941583ff6fdc44a7`；`changed=true`。
- 边界（不夸大）：本轮证明真实 Chrome 客户端 `T.pushClip` 下，新 priority 3 clip 自带 camera/stage 轨可抢占旧 priority 2 clip 的 camera/stage 轨并接管到新目标，无旧轨目标值残留；未验证同优先级抢占、旧 clip 淡出期间中间帧细节、服务端 `op=animate` 编译/LLM→校验→入队→SSE 端到端、真实 DSH 宿主或完整 T1–T20 矩阵；不修改源码、默认矩阵或 NOTICE。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 35. 2026-12-19 第三十五轮增量（最终全量回归、构建与门禁回执）

- 全量 Node 回归（插件目录 `dsh-plugin/lysmor-companion`）：`node --test tests/` exit 0——测试 1120 / 通过 1119 / 跳过 1 / 失败 0；插件根 `node --test` exit 0——测试 1281 / 通过 1280 / 跳过 1 / 失败 0。两条命令为本轮真实输出，不把插件根 1281 写成 `tests/` 的结果。
- 构建与同步：`node build.mjs` exit 0（输出 `built lib/`）；`git diff --check` exit 0（仅 CRLF 换行提示，无空白错误）。本轮未修改源码、未执行 git 写操作。
- 文档与台账：DESIGN-INDEX 212 条相对链接 missing=0；P7 运维手册 3 条相对链接 missing=0；`vault.mjs check` 仍 PASS（checked=6）；`claim-check` 对 IMPLEMENTATION-AUDIT 与 DESIGN-INDEX 的全部锚点通过（见本轮回执）。
- 门禁现状：`task-gate` 仍仅 `FAIL [34] 设计材料已写（status=ready）但 stage 仍为 requirement；先推进 stage=design 再过设计门`；`task-advance --to design` 仍因 pre-gate gate34 拒绝，顺序死锁未解除；未手改 stage、未改中央仓工具。
- 记录口径：只记录可见 PUA 交付输出与事实说明，不记录评分、不发起 survey、不写 feedback 文件。

## 36. 2026-12-19 第三十六轮增量（全量审计整改 E1–E16 落地、死码清理与最终回归）

> 来源：[audit-remediation-plan-2026-12-19.md](audit-remediation-plan-2026-12-19.md)（E1–E16）。子代理实现、docs-fixer 做 E15/文档同步；不改写前 35 轮历史账本；最终 `node build.mjs`、独立复核与真实宿主验收由主代理执行。以下为当前工作树实跑证据。

### 36.1 E1–E16 最终状态

| ID | 最终状态 | 最终实现落点 | 验证证据 | 残余风险 |
| --- | --- | --- | --- | --- |
| E1 | ✅ 已修复 | `src/config.js:102` 默认 `registry/strict`；`src/exposure/policy.js` 仅显式 legacy 回退；strict 下 unbound/talk/branch=0、bound/rational=21、control=26 | `tests/design-defaults.test.mjs`、`tests/exposure.test.mjs`、`tests/exposure-lifecycle-wiring.test.mjs`；全量 `npm test` 通过 | 真实 DSH 宿主 `restrict({allow})` 语义/工具可见矩阵未真机验证；可用显式 `legacy` 回退 |
| E2 | ✅ 已修复 | `src/exposure/adapters/dsh-tools.js`：WeakMap per-agent restriction、release→recompute、allow 跳过 `run_code`、branch 跟踪；`src/index.js` syncExposureAgent/ForSid/All 接线 | `tests/exposure-lifecycle-wiring.test.mjs`（先建后绑/解绑/切 rational/talk/control/pre-step/路线重算）；全量通过 | 真宿主 `tools.restrict` 枚举形状/多 restriction 交集语义未真机验收；无法枚举退回 guard-only |
| E3 | ✅ 已修复（代码+单测） | 撤除无效 `agent/assistant-stream` 返回过滤；`src/live2d-inline-outbound.js` + `src/index.js` 安装正式 `llm/stream` waterfall；`features.inlineMarkers` 仅在请求且钩子安装成功时为真；`assistant-stream` 只保留可见缓冲/导演 | `tests/live2d-inline-outbound.test.mjs`、`tests/live2d-inline-flush.test.mjs`、`tests/exposure-lifecycle-wiring.test.mjs` E3 三组（过滤/默认关闭/多 text block+flush）；全量通过 | 真实 DSH 宿主输出过滤端到端未验；无 `ctx.on` 的宿主开关不生效（不是假过滤）；默认 false |
| E4 | ✅ 已修复 | `src/voice.js` `resolveVoice(cfg, env=process.env)`；synthesize/streamSynthesize/transcribe/voiceStatus 默认读 process.env；仅 env Key 时 `keySource='env'` | `tests/voice-env.test.mjs`（3 条，假 fetch 无网络；env-only keySource/voiceStatus/3 调用点）、`tests/voice.test.mjs`；全量通过 | 未发起真实 MiMo 网络请求（本项只验 Key 解析/请求构造） |
| E5 | ✅ 已修复 | `code/tools/gate.py`：Host/Origin/Sec-Fetch-Site 来源校验（回环/远程）、拒绝跨源/Origin:null/跨站/DNS rebinding/非法 Host/Origin、`cors_origin_for`；`code/lifeviz/server.py` `/api/state` 去 `ACAO:*`，恒发 `Vary: Origin`，仅回显回环 Origin | `tests/test_gate.py` 30 tests OK（本轮新增 17 条来源校验）、`tests/test_lifeviz_cors.py` 10 tests OK（真实 HTTP）；t3 全量 Python `tests` 591 OK、`tests_py` 35 OK | 监听地址仍 `0.0.0.0`（LAN 访问仍需口令；跨源浏览器读取被拒/CORS 受控），本次不改监听与页面功能 |
| E6 | ✅ 已修复 | 新增 `src/exposure/renderers/{ids,emotion,voice,snapshot,life,memory,persona,budget,social,section,talk}.js`；业务模块只读/解析并 re-export；manifest 实测 26 tools/63 rules/27 contexts；voice 包装/fallback 4 规则入 manifest 由 compileVoicePrompt 编译 | `tests/exposure-single-source-lint.test.mjs`（静态防回流+结构+manifest 编译）、聚焦 7 文件 69 tests 全过、全量 `npm test` 通过 | 真实宿主模型可见输出未逐字比对（golden 契约单测通过）；client.js 浏览器 UI 文案按 lint 白名单不属于模型注入面 |
| E7 | ✅ 已修复 | `src/index.js`：非 dryRun animate 在校验入口计数（失败也消耗）；检查前移；同实例同 turn 最多 2 次 E_ANIMATE_LIMIT；dryRun 只读；attempts Map 按 sid/turn 清理并在轮末/生命周期清理；reset 清计数；契约/提示文案同步 | `tests/live2d-animate-attempts.test.mjs`、`tests/live2d-free-motion.test.mjs`、`tests/live2d-contract.test.mjs`；全量通过 | 测试缝仅 `LYSMOR_TEST_HOOKS=1` 暴露；真实宿主 LLM 重试行为未验证 |
| E8 | ✅ 已修复 | 新增纯 `src/live2d-mixer-core.js`（无 DOM/Node 依赖）；`src/live2d-motion.js` import+re-export；`build.mjs` 注入 `lib/client.js` 前导（`__LYSMOR_SHARED_MIXER__`）；client 只保留应用层；loop/steal 120ms/fade/restore/TTL/事件幂等 | `tests/live2d-mixer-shared.test.mjs`、`tests/live2d-mixer-parity.test.mjs`（Node 与 lib/client.js 注入运行时逐帧一致）、`tests/live2d-shared-sampling.test.mjs`、`tests/live2d-motion.test.mjs`；全量通过 | parity 依赖 build 注入产物，主代理最终 `node build.mjs` 后需复跑；本轮未重做真实 Chrome 逐帧/像素验收；旧预设 `live2dSample` 参数域插值保留并标注 |
| E9 | ✅ 已修复 | 新增 `src/session-state.js` 唯一纯模块；读取只认显式 `__primary` 不自动选举；control 始终 active 不抢 primary；绑定无主成为 primary、解绑 primary 字典序选举或写 `''`；`/lysmor off` 清 primary；`onCallEnded` 无显式 primary 时认领控制会话；index/call-tools 共用 sessionView | `tests/session-state.test.mjs`（重写 4 组）、`tests/exposure-lifecycle-wiring.test.mjs` E9 路由/抢占/解绑、`tests/cue.test.mjs` 8/8、`tests/runtime-apply.test.mjs` 16/16（t10 补夹具）、20 个既有测试夹具显式 primary/syncPrimary；全量通过 | **迁移风险**：已落盘但无显式 `__primary` 的旧 bound 会话不会 active，需用户重新 `/lysmor on` 认领或显式 `syncPrimary` 迁移；本轮不自动改写用户状态文件。旧 lib 自动选举已由调用方刷新，最终 build 由主代理执行 |
| E10 | ✅ 已修复 | `src/call-hub.js` `sidecarVoiceprintEvidence`；`src/index.js` /voice/say 控制分支只用 voiceToken 调侧车 `/call/utterance`(2500ms) + 服务端 social owner_id；忽略客户端自证；handleSay AbortSignal(15s)/挂断 abort/三次 active 校验 E_CALL_ENDED/originBriefSent 成功后置位；client deliverText/evidenceFor 只传 voiceToken+片段上下文 | `tests/call-hub.test.mjs`（E10 3 组：映射/取消/简报）、`tests/social-call-voice.test.mjs`（服务端核验/伪造 owner 无效/不可用降级/E_UNKNOWN_TOKEN 3 组）、`tests/voice-diarize.test.mjs`、`tests/addressee-wiring.test.mjs`；全量通过 | 真实 speaker_service 响应无显式 `is_owner`，真实 matched 依赖服务端读取与侧车同源 social snapshot 的 owner_id；snapshot 缺失/路径不一致时 fail-closed 按旁人拒绝，上线前核对 `bridge.fishRuntimeDir` 与侧车数据根；既有唤醒词/称呼语义仍允许旁人称呼放行（原设计）。未验证真实模型/真人语音准确率 |
| E11 | ✅ 已修复 | `src/call-tools.js` delegations：concurrency 8(1..32)、probeTimeoutMs 2500、totalTimeoutMs 4000 整轮共享（含 list/listDescendants/state 探测）、TTL 6h、maxOwners 32；`registerCleanup` 在 `onCallEnded` 清理控制会话记录；每 owner≤50 条 | `tests/call-tools.test.mjs` E11 四组（50 慢任务有界并发+总预算、listDescendants 挂起、sessionController.list 挂起、清理+TTL）；全量通过 | 记录仅进程内内存，不跨宿主重启持久化；极端大任务量仍在总预算内截断（返回状态可能 degraded 如实标注） |
| E12 | ✅ 已修复 | `src/index.js` sectionMode 记 `{bound,emitted,hash,version}`；includeL1 以实际发出前缀 emitted+manifestVersion 为准；l1InjectedVersion 跟踪；非 primary 空前缀→primary 补 L1；legacy emitted=false 补身份锚 | `tests/context-wiring.test.mjs` E12 用例、`tests/section.test.mjs`；全量通过 | 真实宿主 systemPrompt section 调用时序未真机验证（单测覆盖 emitted/补偿/compaction） |
| E13 | ✅ 已修复 | budget/assembler/legacy 全链路收集 entryIds；appendVolatile 合并 assembler+motion ids；persona 记 `ctx.persona.card` 且 section row `source=persona`；noAudit 仅保留已汇总处；审计仅白名单元数据不存正文/preview | `tests/context-wiring.test.mjs` E13 两组（assembler/motion 关闭也非空；legacy/理性/降级/召回空态）、`tests/context-memory-entries.test.mjs`、`tests/audit-sink-shadow-wiring.test.mjs`；全量通过 | 无（entryIds 集合基于当前 manifest id，新增渲染入口需同步加 id 并由测试覆盖） |
| E14 | ✅ 已修复 | `src/index.js` `/live2d/status` `director.stateCount = Object.keys(getAllStates()).length` | `tests/exposure-lifecycle-wiring.test.mjs` E14 用例（0→N，不再 undefined）；全量通过 | 无 |
| E15 | ✅ 完成（2 项按条款暂留并报告） | 删除 `compileAgentContext`（src+lib）；删除 `src/presence/expression.js`、`src/presence/lipsync.js`、`src/speech/voiceprint.js`（含 lib 副本）与仅测死码的 `tests/voiceprint.test.mjs`/presence expression+lipsync 用例/m4 中两条死预设断言；删 `tests/index.js` 对 voiceprint 的 import；根 README 移除已删 `code/app/obs_overlay.py` OBS 节；加 `package.json` `test` + `scripts/run-tests.mjs` | grep：`presence/expression`、`presence/lipsync`、`speech/voiceprint`、`compileAgentContext` 0 处；`node --check` 5 编辑文件 exit 0；聚焦 7 文件 69 tests/69 pass；`npm test` 全量通过（见 36.3） | `src/audio/capture.js` 与 `src/barge.js` 生产零 import，但 live 测试仍分别作为客户端内联 WORKLET_SOURCE 一致性 oracle 与 barge 状态机驱动/参考实现；删除会迫使改写/放宽 live 回归测试，按 E15「若测试仍依赖则停止并报告」暂留，待后续将测试迁移到内联实现再删。`tests/index.js` 仍是旧的不完整入口，全量请用 `npm test` |
| E16 | ✅ 已修复 | `src/live2d-mixer-core.js`：seen 完成/过期/取消转有界 tombstone（seqRetentionMs=30s、maxSeen=512）；cancel(undefined)/null/{}/仅 reason 统一取消全部，非法参数返回 ok:false；ParamMouthOpenY 文案明确 overrideMouth:true 也不适用（含别名） | `tests/live2d-mixer-shared.test.mjs` E16 三组（cancel 空参、seen tombstone 有界/长跑、口型文案）；全量通过 | 无；旧 lib 客户端保留旧逻辑直至最终 build |

### 36.2 E15 死码复核明细

| 候选 | 生产 import | 测试/其他依赖 | 处置 |
| --- | --- | --- | --- |
| `src/presence/expression.js` | 0（仅注释/测试） | `tests/presence.test.mjs` expression 10 条 + `tests/m4-frontend.test.mjs:10,733-734` 两条预设断言 | **删除** src+lib；删 presence expression 用例（10 条）与 m4 两条死预设断言/import；m4 的 moodface 静态/运行时 live 断言全部保留；`AssertionError` 等死 import 清理 |
| `src/presence/lipsync.js` | 0 | `tests/presence.test.mjs` lipsync 5 条 | **删除** src+lib；删 lipsync 5 条用例/import |
| `src/speech/voiceprint.js` | 0（真实声纹走 Python 侧车 + HTTP 桥） | `tests/voiceprint.test.mjs` 仅测该模块（9 条） | **删除** src+lib+整个死测试文件；从 `tests/index.js` 移除 import |
| `compileAgentContext`（`src/exposure/context.js`） | 0 | 无测试/无调用；定义在 `src/exposure/context.js:133`（lib 同） | **删除**函数块（src+lib 同步）；`contextText` 等 live API 保留 |
| `src/audio/capture.js` | 0（`src/client.js` 浏览器经典 bundle 无法 import ESM，自行内联等价采集实现并注明同源语义） | `tests/m5-asr.test.mjs` 7 条 capture 纯函数测试 + `tests/m5-wiring.test.mjs:21,973` 以 capture.js 的 WORKLET_SOURCE 校验 client 内联逐字符一致 | **暂留并报告**：该文件是 live 客户端内联实现的 oracle/防漂移基准；删除需同步改写 live 接线测试，超出「只删死码测试」授权；残余登记，建议后续把 oracle 迁移到从 client.js 切片或明示归档 |
| `src/barge.js` | 0（`src/client.js:3862` 有等价内联 `createBargeLocal`） | `tests/barge.test.mjs`、`tests/barge-gate.test.mjs`、`tests/speaker-bridge.test.mjs` 共 3 个 live 测试文件 import `createBargeMachine` 作为客户端引擎状态机/参考驱动（`createBargeLocal: () => createBargeMachine()`），test 非仅测死码 | **暂留并报告**：删除会迫改写三个 live 测试以内联切片重建状态机/或失去参考驱动；按 E15 条款保留并在残余风险登记 |

- README：根 `README.md` 删除了「桌宠直播叠加（OBS，可选）」整节（含已不存在的 `code/app/obs_overlay.py`/`obs-pet.html` 引用），保留一行说明旧 OBS 叠加已随旧桌宠形态移除；同步更新文档表的 free-motion/exposure/ADR 状态行。插件 README 追加整改落地节。
- 测试入口：`package.json` `scripts.test = "node scripts/run-tests.mjs"`；`scripts/run-tests.mjs` 递归收集 `tests/**/*.test.mjs`（110 个，排序）作为显式文件列表传给 `node --test --test-force-exit`，不依赖 `node --test tests/`/`tests/index.js` 目录入口；脚本打印 `[lysmor test] explicit files: N (tests/**/*.test.mjs)`。

### 36.3 最终验证记录（实际输出）

- 工作目录 `dsh-plugin/lysmor-companion`，命令 `npm test`（exit 0）：
```text
> dsh-lysmor-companion@0.3.0 test
> node scripts/run-tests.mjs

[lysmor test] explicit files: 110 (tests/**/*.test.mjs)
...
1..1315
# tests 1317
# suites 0
# pass 1316
# fail 0
# cancelled 0
# skipped 1
# todo 0
# duration_ms 10193.043
```
- 说明（不隐瞒偶发）：整改过程中一次全量 `npm test` 曾出现 1 条计时敏感失败 `tests/events-sse.test.mjs`「心跳：按 heartbeatMs 写 : heartbeat（用 20ms 注入验证周期与内容）」；该文件单独复跑 `node --test --test-force-exit tests/events-sse.test.mjs` → 8 tests / 8 pass / 0 fail（173.867ms），随后全量重跑 green（1317/1316/0/1）。属并行负载下既有计时 flaky（20ms 心跳 vs 事件循环负载），与 E15 清理无关，记录备查。
- 聚焦 E15/单源/策略/会话/语音（`node --test --test-force-exit tests/presence.test.mjs tests/m4-frontend.test.mjs tests/exposure.test.mjs tests/exposure-single-source-lint.test.mjs tests/exposure-lifecycle-wiring.test.mjs tests/voice-env.test.mjs tests/session-state.test.mjs`）：`tests 69 / pass 69 / fail 0 / skipped 0`，exit 0。
- 语法：`node --check` 对 `tests/presence.test.mjs`、`tests/m4-frontend.test.mjs`、`tests/index.js`、`src/exposure/context.js`、`lib/exposure/context.js` 均 exit 0。
- 死引用 grep（插件内 src/tests/scripts/docs/package.json 等，不含历史 evidence）：`presence/expression`、`presence/lipsync`、`speech/voiceprint`、`compileAgentContext` 均 0 命中。
- Python（docs-fixer 复核 E5）：`py -3 -m unittest discover -s tests -p test_gate.py -v` → **Ran 30 tests in 0.010s / OK**（exit 0）；`py -3 -m unittest discover -s tests -p test_lifeviz_cors.py -v` → **Ran 10 tests in 0.587s / OK**（exit 0）。t3 全量：`tests` **Ran 591 tests OK**、`tests_py` **Ran 35 tests OK**。
- 构建：本轮 docs-fixer 未执行 `node build.mjs`（主代理最终执行）。当前 `lib/session-state.js` 已是显式 primary 语义（cue 8/8 pass）、`lib/client.js` 已含 build 注入前导（parity 测试通过）；但 `src/index.js` 在 t9 的 onCallEnded 认领改动尚未由 build 刷进 `lib/index.js`，主代理最终 build 后必须复跑 `npm test` 并核对 `lib/**` 与 `src/**` 同步。
- 其余子任务聚焦证据（来自各自实跑报告）：t1 聚焦 41/41；t4 聚焦 237 tests 全过；t5 聚焦 16/16；t6 聚焦 9 文件 102/102；t9 聚焦 3 文件 32/32 + 临时 lib 副本 cue 8/8；t10 runtime-apply 16/16、cue 8/8；t3 新增 gate 17 条 + lifeviz 10 条。最终以上全部被全量 1317 tests/0 fail 覆盖。

### 36.4 残余风险汇总（不冒充完成）

1. **真实 DSH 宿主未验收**：strict 默认下的工具可见性/拒绝矩阵、`tools.restrict({allow})` 语义、`llm/stream` waterfall 出站过滤端到端、systemPrompt section 实际发出时序均只有单测/mock；上线前在隔离 dsh web 实例验收，异常时用显式 `exposure.mode='legacy', scopeEnforcement='legacy'` 回退。
2. **E9 显式 primary 迁移**：无显式 `__primary` 的旧 bound 会话不再 active（需用户重新认领或显式迁移）；本轮不自动改用户 session-state 文件。
3. **通话声纹线上数据根**：真实 speaker_service 无显式 is_owner；matched 依赖服务端读取同一 social snapshot 的 owner_id，缺失/路径不一致会 fail-closed 按旁人拒绝；需确认 `bridge.fishRuntimeDir` 与侧车数据根一致。既有唤醒词/称呼仍允许旁人称呼放行（按原设计）。
4. **E15 不完全删除**：`audio/capture.js` 与 `barge.js` 因 live 测试依赖作为 oracle/驱动暂留（见 36.2）；双实现漂移风险由现有测试守护，后续迁移测试后再删。
5. **E11 仅内存**：delegations 记录不跨重启持久化。
6. **真实 Chrome / 全矩阵未重跑**：E8 共享 mixer 与 E16 只做 Node/注入一致性自动测试，本轮未重做真实 Chrome 逐帧/像素复验；P4–P7 真宿主/真实 sidecar 模型路由/workshop 真宿主验收仍未完成；T1–T20 多浏览器像素回归未做。
7. **最终 build**：`lib/index.js` 等生成物需主代理 `node build.mjs` 刷新并复跑全量；`tests/index.js` 旧入口不含全部新测试，完整验证请用 `npm test`。
8. **已知计时 flaky**：`tests/events-sse.test.mjs` 20ms 心跳用例在并行高负载下可能偶发（单独 8/8、全量重跑 green），非本轮引入，建议后续加宽阈值/假时钟。

### 36.5 本轮变更文件（供复核）

- **E15/docs-fixer 直接改动**：`src/exposure/context.js`、`lib/exposure/context.js`（删 compileAgentContext）；`tests/presence.test.mjs`（删 expression/lipsync 死用例/import）、`tests/m4-frontend.test.mjs`（删死预设 import/2 断言）、`tests/index.js`（删 voiceprint import）；删除 `src/presence/expression.js`、`src/presence/lipsync.js`、`src/speech/voiceprint.js`、`lib/presence/expression.js`、`lib/presence/lipsync.js`、`lib/speech/voiceprint.js`、`tests/voiceprint.test.mjs`；新增 `scripts/run-tests.mjs`；`package.json`（test 脚本）。
- **实现子任务改动（他人完成，主代理复核 diff）**：t1/t4 `src/index.js`、`src/config.js`、`src/exposure/**`、`src/emotion.js`、`src/persona.js`、`src/section.js`、`src/snapshot.js`、`src/life.js`、`src/memory.js`、`src/social.js`、`src/context/{assembler,budget}.js`、`src/voice.js`、`src/live2d-inline-outbound.js`；t2 `src/live2d-mixer-core.js`、`src/live2d-motion.js`、`src/live2d.js`、`src/live2d-director.js`、`src/client.js`、`build.mjs`；t5/t9/t10 `src/index.js`、`src/session-state.js`、`src/call-hub.js`、`src/call-tools.js`、`src/client.js`；t3 `code/tools/gate.py`、`code/lifeviz/server.py`；t6/t9 相关测试与夹具；`lib/**` 为受控构建产物（最终由主代理 build 刷新）。
- **文档改动**：`docs/audit-remediation-plan-2026-12-19.md`（追加 §5）、`docs/IMPLEMENTATION-AUDIT.md`（§36）、`docs/adr/0003-*.md`（整改最终修订）、`docs/design-single-source-exposure-2026-12-19.md`（附录 C/顶部状态）、`docs/design-live2d-free-motion-2026-12-19.md`（附录 E/顶部状态）、`docs/design-detached-call-control-2026-12-18.md`（§11）、`docs/design-social-wiring-contract-2026-12-18.md`（§8）、`docs/ui-design.md`（E5 接口安全/CORS）、`docs/live2d-free-motion-operations-2026-12-19.md`（默认矩阵/验证入口）、`docs/DESIGN-INDEX.md`（状态行/§8）、根 `README.md`（OBS 死节/状态行）、插件 `README.md`（整改落地节）。
- 未执行任何 commit/add/reset/checkout/clean/stash；未触碰用户真实 data/runtime 配置与模型目录。

## §36.5 残余风险收口（2026-12-20）

- **真实宿主**：真实 `@deepseek-ai/dsh-tools` ToolsService + NativeToolRegistry + `dsh-scope` 作用域实测 strict 适配器（26→0/21/0/26，释放恢复 26）；真实 Cordis `llm/stream` waterfall 签名实测。未在用户当前 Electron 会话做全页人工点验。
- **E9**：旧状态文件无 `__primary` 且有 bound 候选时自动确定性迁移并落盘；显式空串不迁移。新增 `session-state.test.mjs` 与 `exposure-lifecycle-wiring.test.mjs` 集成用例。
- **E10**：`call_voice_session.py` matched 标签输出 `is_owner`；插件显式优先，不再依赖 owner_id 路径一致性；JS/Python 断言。
- **E15**：`src/audio/capture.js`、`src/barge.js` 及 lib 副本已彻底删除；测试通过 `tests/helpers/client-inline.mjs` 从真实 `src/client.js` 切片验证。
- **E11**：`call-tools.js` delegations 原子落盘到 `<STATE_DIR>/call-delegations.json`，加载/清理/TTL 全同步；新增重启恢复测试。
- **真实 Chrome**：Chrome headless SwiftShader 加载 `lib/client.js` + 真实 Live2D 模型；clip 驱动 `ParamAngleX=15`，`changedPixels=168334`、`glErr=0`。
- **测试**：JS `tests 1320 / pass 1319 / fail 0 / skipped 1`；Python `tests 591 OK`、`tests_py 35 OK`；`node build.mjs` 后 src/lib 86:86 一致。
- **SSE 计时**：`events-sse.test.mjs` 心跳改为 2s 有界轮询，消除 70ms 固定睡眠假红。
- **残余边界**：真人声纹 EER/准确率未校准；唤醒词/称呼放行属既有产品语义；lifeviz 仍监听 0.0.0.0 但跨源已拒绝且 LAN 需口令。