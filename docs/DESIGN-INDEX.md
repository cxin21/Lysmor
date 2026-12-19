> **文档状态：canonical（当前有效设计/规范）** · 唯一设计导航：本文件；状态裁定见 [ADR 0002](adr/0002-design-doc-status-and-canonical-map.md)

# Lysmor 设计文档索引（DESIGN-INDEX）

> 更新：2026-12-19 · 覆盖 `docs/` 下全部 **182** 份 Markdown（含本索引、ADR 0002、ADR 0003 与 IMPLEMENTATION-AUDIT；不含验证/预览图片）。
> 本文件是**唯一设计导航**：先按主题看 canonical，再按下表查全量文档的状态、适用范围、取代链、实现状态与验证入口。每份文档只列一次；顶部状态行由本索引与 ADR 0002 统一裁定。

## 0. 读法与状态枚举

| 状态 | 含义 | 使用规则 |
| --- | --- | --- |
| canonical | 当前有效设计、规范、配套契约、ADR 或现行操作/元规范 | **只在索引写明的适用范围内有效**；同主题只有一个主 canonical，配套契约/不同范围分层 canonical 不算第二主 canonical |
| superseded | 被后续设计取代 | 不再是当前规范；保留为过程稿/证据，按取代链追溯 |
| historical | 历史证据（旧版本说明、审计、验证、交接等） | 只证明当时事实，不代表当前实现/测试通过；历史建议不自动成为必做需求 |
| research | 调研、方案调研、外部对照（含研究附属审查记录） | 建议不自动成为必做需求；被 canonical 规范/独立验收采纳后才进入必做范围 |
| review | 独立审查、验收、复核、实施台账 | 记录审查当时结论与证据；最终以最新有效复核/独立验收为准，不替代规范 |

**口径说明**
- **research 目录内的 canonical 例外**只有两份：[通话分支设计 v4](research/2026-12-18-visible-call-branches-design.md)（v4 通话分支协议）与 [M7 改进设计基线](research/2026-12-18-m7-improvements-design.md)（仅 M7 三项）；其余 `docs/research/**` 全为 research。
- **社交主题**只有一个主 canonical：[人物档案与关系网设计](design-social-profiles-and-network-2026-12-18.md)；[实现契约](design-social-implementation-contract-2026-12-18.md) 与 [接线契约](design-social-wiring-contract-2026-12-18.md) 是 **canonical 配套契约，隶属社交主题 canonical**，不是第二主 canonical。
- **顶层状态受范围限制**：[architecture.md](architecture.md) 只作通用 AI 伴侣框架/旧参考栈总览；[ui-design.md](ui-design.md) 只作通用/旧 Web 界面结构；当前 DSH 插件架构/UI 以 v3/v4 与最新插件设计为准。[state-ownership.md](state-ownership.md) 的“当前未接线”为旧快照，状态实现口径以 [ADR 0001](adr/0001-f11-state-producers.md) 与当前代码为准。
- **部分实现/已落地测试的设计稿（2026-12-19 状态回填 + 审计整改 E1–E16）**：[自由动作与主动表演](design-live2d-free-motion-2026-12-19.md)（设计稿 v1；E7 animate 入口计数/清理、E8 共享 clip mixer/loop/steal/fade/restore、E16 杂项、E3、E14 已落地；P4–P7 模块/局部真实 Chrome 证据保留；真实 DSH 宿主、T1–T20 全矩阵与部分真机视觉未验收，flags 默认关闭）与 [唯一源机制](design-single-source-exposure-2026-12-19.md)（E1 默认 `registry/strict`、E2 per-agent 策略生命周期、E3 正式 llm/stream 钩子、E6 11 个 renderers 收编与静态 lint、E12 section 补偿、E13 entryIds 全链路、E15 删 compileAgentContext 已完成；真实 DSH 宿主端到端未验收）均为**部分实现 🔶（自动测试已通过，真宿主待验）**；逐项状态/证据/残余见 [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36 与 [ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md)。
- **历史/调研非必做**：`verify-g-*`、`verify-web-all`、`audit-*` 等是 historical 证据；调研建议不自动成为必做需求。review 报告中首审不通过/返工是历史记录，最终以复核 PASS/验收为准。
- **canonical 速查**：总体 [architecture](architecture.md) + [v3 增补基线](design-v3-research-driven-2026-12-17.md)；通话 [全局控制面](design-detached-call-control-2026-12-18.md) + [分支 v4](research/2026-12-18-visible-call-branches-design.md) + [M7](research/2026-12-18-m7-improvements-design.md)；社交 [主设计](design-social-profiles-and-network-2026-12-18.md) + 配套契约；Live2D [camera](design-live2d-camera-2026-12-19.md) + [free-motion](design-live2d-free-motion-2026-12-19.md)；工具暴露 [唯一源](design-single-source-exposure-2026-12-19.md)；界面/所有权 [ui-design](ui-design.md) + [state-ownership](state-ownership.md) + [ADR 0001](adr/0001-f11-state-producers.md)。

## 1. canonical（当前有效，26 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [DESIGN-INDEX.md](DESIGN-INDEX.md) | Lysmor 设计文档索引（DESIGN-INDEX） | 2026-12-19 | canonical | 唯一设计导航：docs/ 全量文档索引、状态枚举、主题归口、取代链与验证入口 | — | 2026-12-19 新增；本次收敛产物 | 本文件相对链接检查（Node 脚本，missing=0）；ADR 0002 |
| [architecture.md](architecture.md) | 架构总览 | — | canonical | 总体架构与模块/数据流概述（通用 AI 伴侣框架/旧 Web 参考栈；不是 DSH 插件当前架构全图） | — | 通用参考实现概述；端口/模块为示例；DSH 插件主形态与 v4 后续见 design-v3 及 v4 文档 | README 目录结构 / code/services 示例；无独立测试 |
| [design-v3-research-driven-2026-12-17.md](design-v3-research-driven-2026-12-17.md) | Lysmor 设计 v3（外部调研驱动，经对抗性审查修订）—— 25 个 GitHub 项目对照、17 条设计增量与审查记录 | 2026-12-17 | canonical | v3 增补基线：17 条设计增量中未被 v4 覆盖部分的当前有效裁定；通话/分支/全双工/系统重构以 v4 文档为准 | supersedes: design-final-architecture-2026-12-16.md（冲突处）；superseded-by: —（部分范围被 v4 覆盖） | 设计增补/裁定基线；落地分散于后续提交与 review/v4-progress.md；v4 覆盖段按 v4 台账 | §8 A1–A7 对抗性审查；§11 实测命令；review/v4-progress.md |
| [design-live2d-camera-2026-12-19.md](design-live2d-camera-2026-12-19.md) | Live2D 小窗取景器与 LLM 导演控制设计（第一性原理） | 2026-12-19 | canonical | DSH 插件 Live2D 视口/相机/站位/表演协议（单例舞台，已实现基线） | — | 已实现基线 79c7201；验收见本文 §6 与插件 README 2026-12-19 追加/审计修正节（根 README 仅入口行） | §6 自动测试与 Chrome headless 实测；dsh-plugin/lysmor-companion/README.md 2026-12-19 追加节 |
| [design-live2d-free-motion-2026-12-19.md](design-live2d-free-motion-2026-12-19.md) | Live2D 自由动作与主动表演系统 · 全阶段设计（2026-12-19） | 2026-12-19 | canonical | Live2D 自由动作与主动表演全阶段设计（设计稿 v1；P0–P7） | — | **部分实现 🔶（审计整改 E3/E7/E8/E14/E16 已落地测试；真宿主与全矩阵待验收）**：共享纯 clip mixer（Node + build 注入浏览器同一实现，loop/steal/fade/restore/TTL/有界 seen）、animate 非 dryRun 入口计数/上限前移/dryRun 只读/turn 清理、inlineMarkers 正式 llm/stream 钩子、director.stateCount 修正已完成；P4–P7 模块与局部真实 Chrome 证据保留；flags 除 rational.l0 外默认关闭（clipMixer=false）；真实 DSH 宿主与 T1–T20 全矩阵未验收。见 AUDIT §36 与本文附录 E | `npm test` 全量 110 文件（含 tests/live2d-mixer-shared/parity/shared-sampling/animate-attempts/contract/free-motion 等）；真机/全矩阵验收待办 |
| [design-single-source-exposure-2026-12-19.md](design-single-source-exposure-2026-12-19.md) | 工具与注入规则唯一源机制：现状调研与设计（2026-12-19） | 2026-12-19 | canonical | 工具与注入规则唯一源机制（ExposureRegistry/策略编译器/适配器；M0–M4） | — | **部分实现 🔶（审计整改后默认 `registry/strict`；自动测试通过，真宿主待验）**：26 工具/63 规则/27 contexts 唯一源；11 个 renderers 收编全部模型可见包装与 voice 规则（静态 lint 防回流）；per-agent policy 生命周期、inlineMarkers 正式 llm/stream 钩子、section 补偿、审计 entryIds 全链路、`compileAgentContext` 删除已完成；真实 DSH 宿主工具可见性/注入与 restrict 语义待验收。见 AUDIT §36 与本文附录 C | `npm test` 全量 110 文件（含 tests/exposure*.test.mjs、context-wiring、context-memory-entries、audit-sink-shadow-wiring 等）；真宿主验收待办 |
| [design-detached-call-control-2026-12-18.md](design-detached-call-control-2026-12-18.md) | 通话独立会话与 Lysmor-Sessions 内置工作区设计（定稿） | 2026-12-18 | canonical | 通话全局单例控制面、Lysmor-Sessions 控制会话、会话/工作区工具与客户端通话生命周期（含当日三轮追加迭代与 2026-12-19 审计整改 §11） | — | 定稿并已落地：2026-12-18 三轮追加迭代 + 2026-12-19 E9 session-state 显式 primary 单主、E10 服务端 voiceToken 核验/挂断 abort/originBriefSent、E11 delegations 有界并发/总预算/清理已实现并测试；真实侧车响应/matched 数据根待线上核对 | `npm test`（tests/session-state、call-hub、call-tools、social-call-voice、voice-diarize、voice-env 等）；本文 §11；review/v4-progress.md |
| [design-social-profiles-and-network-2026-12-18.md](design-social-profiles-and-network-2026-12-18.md) | 小满的社交世界：人物档案与关系网设计 | 2026-12-18 | canonical | 社交主题主 canonical：人物档案、关系网、唯一可写账本、声纹分权与通话识人（配套契约见下两行） | —（配套契约隶属本主题，不算第二主 canonical） | 已实现并独立验收 PASS（0 FAIL）；原起草行“设计待批准”保留为历史，裁定见 ADR 0002 | review/2026-12-18-social-acceptance-report.md（最终 PASS）；social-design-conformance-review；tests/test_social_*.py 等 |
| [design-social-implementation-contract-2026-12-18.md](design-social-implementation-contract-2026-12-18.md) | 社交档案与关系网：实现契约（2026-12-18） | 2026-12-18 | canonical | canonical 配套契约，隶属社交主题 canonical：数据目录/事件账本/API/声纹保管实现接口 | —（隶属 design-social-profiles-and-network） | 实现契约；随社交实现验收 PASS（设计符合性评审最终通过） | review/2026-12-18-social-acceptance-report.md；review/2026-12-18-social-design-conformance-review.md |
| [design-social-wiring-contract-2026-12-18.md](design-social-wiring-contract-2026-12-18.md) | 社交档案与关系网：未接线项接入契约（2026-12-18） | 2026-12-18 | canonical | canonical 配套契约，隶属社交主题 canonical：未接线项接入（声纹 HTTP/UI、通话管线、记忆抽取、校准）；2026-12-19 §8 同步 E10 控制声纹门服务端化 | —（隶属 design-social-profiles-and-network） | 接线已落地并独立验收 PASS（最终 R3 复验 0 FAIL）；2026-12-19 追加 E10：控制分支只信 voiceToken 侧车核验 + 服务端 owner_id，客户端只传证据引用 | review/2026-12-18-social-wiring-acceptance-report.md（最终 PASS）；social-wiring-design-conformance-review；本文 §8；tests/social-call-voice.test.mjs |
| [deploy-new-machine.md](deploy-new-machine.md) | 新机部署说明（Lysmor · DSH 插件 · MiMo 语音 · Live2D） | — | canonical | 当前新机部署指南：DSH 插件形态为主、旧 Web/视频参考栈可选；含 MiMo 语音与 Live2D 临时形象 | — | 现行操作指南（非架构规范）；按当前代码/插件 README 维护 | 按文档执行（node build.mjs、node --test tests/、配置与体检）；本次未
| [live2d-free-motion-operations-2026-12-19.md](live2d-free-motion-operations-2026-12-19.md) | Live2D 自由动作与唯一源机制 · 配置/回退/已知限制（P7 运维手册） | 2026-12-19 | canonical | 现行操作手册：flags 默认矩阵、分阶段回退、已知限制与验证入口；隶属 free-motion/exposure 的 P7 运维交付，不另立设计 canonical | —（配套操作手册） | 按 §20/§22 审计事实编写；未新增代码 | README 与 DESIGN-INDEX 链接检查 |运行 |
| [setup-checklist.md](setup-checklist.md) | 配置清单（从下载到跑起来） | — | canonical | 开源参考实现（旧 Web/视频栈）从下载到启动的配置指南；非 DSH 插件安装替代 | — | 现行参考栈操作指南；README 快速开始引用 | README 快速开始；configure.py / preflight.py 自检 |
| [login-checklist.md](login-checklist.md) | 登入清单（所有账号/API 都是使用者自己的） | — | canonical | 开源参考实现登入账号/API 密钥准备清单（旧参考栈） | — | 现行参考栈操作指南 | README 快速开始；配置向导 |
| [model-requirements.md](model-requirements.md) | 模型与接口需求清单 | — | canonical | 开源参考实现模型/接口/软件依赖清单（旧参考栈） | — | 现行参考栈操作指南；DSH 插件模型另见 deploy-new-machine/插件 README | README 环境要求；preflight.py |
| [REFERENCE-INTEGRATION.md](REFERENCE-INTEGRATION.md) | Hub / 她 · 此刻 接入参考 | — | canonical | 旧 Web/视频参考栈 Hub“她·此刻”只读接入数据约定；非 DSH 插件工具接口 | — | 现行参考接入说明（旧参考栈） | code/hub/static/she.html 与 Hub /api/she 约定 |
| [state-ownership.md](state-ownership.md) | 状态所有权（恢复版） | — | canonical | 状态所有权矩阵与单一 writer/单次 feedback 原则；具体接线与例外以代码与 ADR 0001 为准 | supersedes: 代谢与反射弧-v0.8.9.md（所有权原则部分）；superseded-by: — | 规范已采纳；文中“当前未接线”为旧快照，不作现状断言；F-11 见 ADR 0001 与 state_producers.py | ADR 0001；python code/tools/scan_state_fields.py；runtime/.../state_producers.py；当前测试 |
| [ui-design.md](ui-design.md) | 界面设计 | — | canonical | 通用/旧 Web 参考界面结构与只读/口令门禁原则；2026-12-19 追加数据接口安全与 CORS（E5）；不描述也不约束当前 DSH 插件界面 | —（范围受限；插件 UI 见最新设计与插件源码） | 旧 Web 参考界面规范；E5 gate.check 来源/Host 校验与 lifeviz `/api/state` 去 ACAO:* 已落地（Python 全量 591 OK / tests_py 35 OK）；DSH 插件 UI 以各最新设计为准 | 对照旧 code/services 页面；test_gate/test_lifeviz_cors；审计 §36 |
| [adr/0001-f11-state-producers.md](adr/0001-f11-state-producers.md) | ADR 0001 · F-11 冻结字段：登记「无生产者」而不是补造数值 | 2026-12-16 | canonical | ADR：F-11 冻结字段登记“无生产者”，不补造生理数值；停消费口径的可验证子集 | — | 已采纳并落地 state_producers.py 与 /api/field-audit | python code/tools/scan_state_fields.py；GET /api/field-audit 的 declared/unexplained 计数 |
| [adr/0002-design-doc-status-and-canonical-map.md](adr/0002-design-doc-status-and-canonical-map.md) | ADR 0002 · 设计文档状态与 canonical 地图 | 2026-12-19 | canonical | ADR：文档状态枚举、canonical 主题地图、冲突裁定与待收敛矛盾清单（本次收敛） | — | 2026-12-19 新增；文档治理决策，不改代码/历史正文 | DESIGN-INDEX.md 覆盖与相对链接检查；git diff 范围核对 |
| [adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md) | ADR 0003 · Exposure M0–M3 与 Live2D 自由动作 P0–P3 实施决策及未决项 | 2026-12-19 | canonical | ADR：落地决策、作用域矩阵、Rig 所有权、animate 门控、默认值/共享 mixer/会话单主/声纹门/死码清理的最终裁定与残余 | — | 已采纳；初始记录保留，文末“后续修订（E1–E16 最终落地）”更新最终口径：默认 `registry/strict`、E8 共享 mixer、E9 显式 primary、E10 服务端声纹门、E5 gate/CORS、E15 清理与残余风险 | 本文 + [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36 + audit-remediation-plan §5 |
| [agents/domain.md](agents/domain.md) | Domain Docs | — | canonical | 仓库领域文档消费约定（single-context GLOSSARY + docs/adr；ADR 冲突显式暴露）；元规范 | — | 当前仓库协作约定（非产品设计） | AGENTS.md 引用；docs/adr 实际存在 |
| [agents/issue-tracker.md](agents/issue-tracker.md) | Issue tracker: GitHub | — | canonical | GitHub issue/PR 协作约定（gh CLI 操作）；元规范 | — | 当前仓库协作约定（非产品设计） | AGENTS.md 引用 |
| [agents/triage-labels.md](agents/triage-labels.md) | Triage Labels | — | canonical | triage 五角色标签映射（GitHub labels）；元规范 | — | 当前仓库协作约定（非产品设计） | AGENTS.md 引用；docs/agents/issue-tracker.md |
| [research/2026-12-18-visible-call-branches-design.md](research/2026-12-18-visible-call-branches-design.md) | Lysmor 通话分支设计 v4（DSH 子代理会话作为可见通话分支） | 2026-12-18 | canonical | v4 通话分支协议（可见 DSH 子代理会话作为分支载体；角色/Listener/Speaker/W 唯一执行/新拉与保留约束）；位于 research/ 的 canonical 例外 | supersedes: v1–v3 的“普通 fork 后 detach 成未分组临时会话”载体；superseded-by: — | 设计稿 v4；分支/通话链 M0–M6 在 3ee5fd0 基线已落地（见 full-duplex-solution 开头）；后续以 v4-progress 为准 | review/2026-12-18-visible-call-branches-self-review.md；review/v4-progress.md；review/m* 系列 |
| [research/2026-12-18-m7-improvements-design.md](research/2026-12-18-m7-improvements-design.md) | M7 设计基线：三项提高项落地（2026-12-18） | 2026-12-18 | canonical | M7 三项设计基线：Stage1 barge 说话人门、Stage2 H-4 长回复朗读上限、Stage3 本地声纹 provider 桥；位于 research/ 的 canonical 例外 | — | 已实现并验收（Stage1/2/3 均两轮审查、复核 PASS；v4-progress M7 已验收条目） | review/2026-12-18-m7-stage{1,2,3}-rereview.md；review/v4-progress.md；tests barge-gate/speak-cap/speaker-bridge |

## 2. superseded（被取代，5 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [design-optimal-architecture-2026-12-16.md](design-optimal-architecture-2026-12-16.md) | Lysmor 最优设计（虚拟 AI 角色 · DSH 插件基座） | 2026-12-16 | superseded | v2 过程稿（原“最优设计”，DSH 插件基座方向） | superseded-by: design-final-architecture-2026-12-16.md（v2 定稿）→ design-v3-research-driven-2026-12-17.md | 未实现的设计过程稿；后续落地见 v3/v4 | design-final §2/§6 关闭记录；DESIGN-INDEX |
| [design-final-architecture-2026-12-16.md](design-final-architecture-2026-12-16.md) | Lysmor 定稿设计（虚拟 AI 角色 · DSH 插件基座） | 2026-12-16 | superseded | v2 定稿架构设计（DSH 插件基座，含 R9–R13 修订） | supersedes: design-optimal-architecture-2026-12-16.md；superseded-by: design-v3-research-driven-2026-12-17.md（冲突/增补处），v4 通话/重构见新设计 | v2 设计；被 v3 增补与 v4 重构取代；当前实现状态见 v4-progress | design-v3 §7/§8；review/v4-progress.md |
| [dsh-native-conversation-redesign.md](dsh-native-conversation-redesign.md) | Lysmor × DSH：原生会话深度融合设计与迁移（R4） | 2026-12-15 | superseded | 2026-12-15 R4 原生会话融合设计与迁移（过程稿） | superseded-by: design-final-architecture-2026-12-16.md → design-v3-research-driven-2026-12-17.md → v4 文档 | 被后续 v2/v3/v4 取代；不再作为当前对话/插件规范 | DESIGN-INDEX 归口；后续设计/评审 |
| [dsh-plugin-integration-design.md](dsh-plugin-integration-design.md) | Lysmor 插件接入 DSH · 阶段2 接入设计 | 2026-12-14 | superseded | 2026-12-14 阶段2 DSH 六页签/缺口接入设计（旧插件形态） | superseded-by: design-final-architecture-2026-12-16.md → design-v3-research-driven-2026-12-17.md → v4/最新插件设计 | 旧接入设计；当前插件形态与 UI 以 architecture/design-v3 及最新插件设计为准 | DESIGN-INDEX；review/v4-progress.md |
| [代谢与反射弧-v0.8.9.md](代谢与反射弧-v0.8.9.md) | 代谢与反射弧设计说明（v0.8.9） | — | superseded | v0.8.9 代谢/反射弧设计说明与参考实现（旧算法层） | superseded-by: state-ownership.md（所有权原则）；当前架构见 design-v3-research-driven-2026-12-17.md | 旧参考实现说明；单 owner 原则已收回 state-ownership，状态接线以 ADR 0001 与当前代码为准 | state-ownership.md；ADR 0001 |

## 3. historical（历史证据，45 份）

### 3.1 旧设计/审计/运维/实施记录（18 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) | 实现审计（IMPLEMENTATION-AUDIT）· 2026-12-19 | 2026-12-19 | historical | 本轮实施审计账本：39 项（已废弃 4/未接线 4/未完成 10/已实现符合 12/设计冲突或缺失 9），每项位置:行/设计章节/调用方/测试/建议；含覆盖边界 | — | 本轮实际实施与验证快照；非永久规范 | 本文 §3 实跑摘要；最新追加 §7–§20 见文末；tests/exposure.test.mjs、live2d-motion/rig/free-motion/workshop/observability 测试 |
| [2026-12-19-lysmor-companion-upgrade-notes.md](2026-12-19-lysmor-companion-upgrade-notes.md) | Lysmor 五项升级实现与验证记录（2026-12-19） | 2026-12-19 | historical | 五项升级实现与验证记录（2026-12-19） | — | 历史实现/验证记录，非当前规范；其中行为已被后续文档/代码演进覆盖 | 本文列出的自动验证与诚实边界（历史）；当前回归以插件测试/CI 为准 |
| [便携全功能运行包-0.9.0.md](便携全功能运行包-0.9.0.md) | 便携全功能运行包 v0.9.0 | — | historical | 旧 0.9.0 Windows 便携全功能运行包说明 | — | 历史版本说明（0.9.0），不是当前部署指南；当前见 deploy-new-machine/DSH 插件 | 无（历史版本文档）；当前部署验收见 deploy-new-machine.md |
| [仓库取证与设计补全报告-20261212.md](仓库取证与设计补全报告-20261212.md) | Lysmor 仓库分析与设计补全报告 | 2026-12-12 | historical | 2026-12-12 仓库取证与设计补全（五分区合并版分析报告） | — | 历史分析/设计补全证据，非规范；结论已被后续设计覆盖 | 本文证据与行号（历史）；设计归口 DESIGN-INDEX |
| [清污交接-20261210.md](清污交接-20261210.md) | 2026-12-10 清污与安全改造交接 | 2026-12-10 | historical | 2026-12-10 清污与安全改造交接（分支/门禁/路径改动） | — | 历史交接记录，非当前运维规范 | 本文交接清单（历史） |
| [桌面门禁-0.9.2.md](桌面门禁-0.9.2.md) | 桌面版 v0.9.2 门禁 | — | historical | 桌面版 v0.9.2 门禁（fullstack 全功能栈纳入安装/启动/配置门禁） | — | 历史桌面 0.9.x 门禁记录；旧桌面运行形态非当前 DSH 插件主形态 | 本文启动顺序/验收记录（历史）；当前部署见 deploy-new-machine.md |
| [桌面门禁-0.9.3.md](桌面门禁-0.9.3.md) | 桌面门禁 v0.9.3 修复 | — | historical | 桌面门禁 v0.9.3 修复（部分服务掉线重试、Hub+7 服务全在线） | — | 历史桌面 0.9.x 门禁修复记录；非当前规范 | 本文修复/验证记录（历史）；当前部署见 deploy-new-machine.md |
| [桌面门禁-0.9.4.md](桌面门禁-0.9.4.md) | 桌面门禁 v0.9.4 退出验收 | — | historical | 桌面门禁 v0.9.4 退出验收（/api/quit 停 fullstack） | — | 历史桌面 0.9.x 退出验收记录；非当前规范 | 本文实测记录（历史）；当前部署见 deploy-new-machine.md |
| [桌面全功能运行包-0.9.1.md](桌面全功能运行包-0.9.1.md) | 桌面全功能运行包 v0.9.1 | — | historical | 桌面全功能运行包 v0.9.1（portable fullstack 整合进桌面壳） | — | 历史版本说明（0.9.1）；后续门禁修复见 0.9.2–0.9.4；非当前部署规范 | 本文启动链记录（历史）；当前部署见 deploy-new-machine.md |
| [audit-a-interrupted-chains.md](audit-a-interrupted-chains.md) | Lysmor 中断链路与未接线实现审计（A 组） | 2026-12-15 | historical | 2026-12-15 全仓中断链路/未接线审计 A 组（23 条） | — | 历史只读审计证据，非规范；修复/收口见 fix-plan/plan-g/v4 | 本文命令与行号（历史） |
| [audit-d-python-chains-2026-12-15.md](audit-d-python-chains-2026-12-15.md) | Lysmor Python 侧中断链路与未接线审计（D 组 · 2026-12-15 复核） | 2026-12-15 | historical | 2026-12-15 Python 侧中断链路复核 D 组（27 条） | — | 历史只读审计证据，非规范 | 本文 §0 数字与复核命令（历史） |
| [audit-f-algorithm-intent-2026-12-15.md](audit-f-algorithm-intent-2026-12-15.md) | 审计 F · 算法层：先证目的，再判实现（2026-12-15） | 2026-12-15 | historical | 2026-12-15 算法层目的/实现审计 F（9 条结论与旧文档漂移） | — | 历史只读审计证据；相关修复见 plan-g 与 ADR 0001 | 本文命令/行号（历史） |
| [dsh-plugin-gap-analysis.md](dsh-plugin-gap-analysis.md) | Lysmor 插件 × DSH 六页签接入 —— 全量盘点与缺口分析（T1） | 2026-12-14 | historical | 2026-12-14 插件×DSH 六页签盘点与缺口分析 T1 | — | 历史盘点快照（旧插件形态），非当前需求 | 本文实测证据（历史）；后续设计见 v3/v4 |
| [f11-field-audit-2026-12-16.md](f11-field-audit-2026-12-16.md) | F-11 字段静态取证（2026-12-16） | 2026-12-16 | historical | F-11 life_state 字段静态取证（2026-12-16） | — | 历史审计证据、ADR 0001 的依据；数字口径与 ADR 0001 存在 1 字段差异，见 ADR 0002 | python code/tools/scan_state_fields.py；ADR 0001 |
| [fix-plan-2026-12-15.md](fix-plan-2026-12-15.md) | Lysmor 断链修复总台账（2026-12-15） | 2026-12-15 | historical | 2026-12-15 断链修复总台账（汇总 audit-a、插件缺口与 research-c） | — | 历史修复台账；后续由 plan-g/v4 逐步收口 | 本文台账与各审计；后续 review/v4-progress.md |
| [impl-python-finish-2026-12-16.md](impl-python-finish-2026-12-16.md) | Python 侧收口：D-19 未用接口 / D-23 测试资产倒挂 | 2026-12-16 | historical | 2026-12-16 Python 侧 D-19/D-23 收口记录 | — | 历史实施记录；非当前规范 | 本文隔离负控与测试输出（历史） |
| [open-items-2026-12-16.md](open-items-2026-12-16.md) | 未完成 / 缺素材 / 需接入 三类清单（2026-12-16 14:04 · 已并入 verify-batch22） | 2026-12-16 | historical | 2026-12-16 14:04 未完成/缺素材/需接入三类清单快照（并入 verify-batch22） | — | 历史快照，不代表当前未完成项；最新状态见 v4-progress/新评审 | 本文证据与 verify-batch22（历史） |
| [plan-g-2026-12-15.md](plan-g-2026-12-15.md) | 方案 G · 三份审计的收敛与执行（2026-12-15 夜） | 2026-12-15 | historical | 2026-12-15 方案 G：三份审计的收敛与执行台账 | — | 历史执行方案/台账；后续由 v4 重构等继续演进 | 本文实施/审查记录（历史）；review/v4-progress.md |

### 3.2 独立验证报告 verify-*（27 份，均为历史证据）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [verify-g-batch10-2026-12-16.md](verify-g-batch10-2026-12-16.md) | verify-g-batch10 — 独立复验 2026-12-16 13:45–14:20 批次 | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch11-2026-12-16.md](verify-g-batch11-2026-12-16.md) | 复核报告 · batch11（A#9 接线 / check_scripts / 6 个脚本 / 回归） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch12-2026-12-16.md](verify-g-batch12-2026-12-16.md) | 复核报告 · batch12（反刍防护 / harness 噪声 / recall.py 死依赖 / drive hint / 回归） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch13-2026-12-16.md](verify-g-batch13-2026-12-16.md) | 复核报告 · batch13（读取侧噪声过滤 / 连接与句柄关闭 / 测试整洁 / 回归） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch14-2026-12-16.md](verify-g-batch14-2026-12-16.md) | 复核报告 · batch14（全仓 `json.load(open())` 收口） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch15-2026-12-16.md](verify-g-batch15-2026-12-16.md) | 复核报告 · batch15（「测试污染真实状态」事故修复复验） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch16-2026-12-16.md](verify-g-batch16-2026-12-16.md) | 复核报告 · batch16（隔离补齐 / 守卫判别力 / `_fnum` 67 处 / 状态复验） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch17-2026-12-16.md](verify-g-batch17-2026-12-16.md) | 复核报告 · batch17（batch16 待补项 / 递质衰减 / 回归） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch18-2026-12-16.md](verify-g-batch18-2026-12-16.md) | verify-g-batch18 — 独立复验 2026-12-16 12:47–12:55 批次（测试间路径/env 泄漏修复） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch19-2026-12-16.md](verify-g-batch19-2026-12-16.md) | verify-g-batch19 — 独立复验 2026-12-16 12:56–13:02 批次（batch18 FAILED 修复 + 反刍接线） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch2-2026-12-15.md](verify-g-batch2-2026-12-15.md) | 第二批（plan-g §6）独立复验报告 · 蓝军第三位 | 2026-12-15 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch20-2026-12-16.md](verify-g-batch20-2026-12-16.md) | verify-g-batch20 — 独立复验 2026-12-16 13:05–13:10 批次（batch19 三条建议修复） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch21-2026-12-16.md](verify-g-batch21-2026-12-16.md) | verify-batch21 · 独立蓝军复核：全功能接口实测（2026-12-16 13:05–13:22 结论） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch22-2026-12-16.md](verify-g-batch22-2026-12-16.md) | 独立复核：DSH Web 全功能验证矩阵（batch22 · 蓝军） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch3-2026-12-16.md](verify-g-batch3-2026-12-16.md) | G 批（batch3）独立复验报告 — 2026-12-16 08:00–08:35 改动 | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch4-2026-12-16.md](verify-g-batch4-2026-12-16.md) | 独立复验报告 · G 批（batch4）· 2026-12-16 09:00–09:20 批次 | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch5-2026-12-16.md](verify-g-batch5-2026-12-16.md) | G 批 5 独立验证报告（2026-12-16） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch6-2026-12-16.md](verify-g-batch6-2026-12-16.md) | Batch 6 独立复验报告（2026-12-16 09:22–10:50 批次） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch7-2026-12-16.md](verify-g-batch7-2026-12-16.md) | G 批第 7 批复验报告（独立验证者 / 蓝军） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch8-2026-12-16.md](verify-g-batch8-2026-12-16.md) | 独立验证报告 · G 批第 8 轮（2026-12-16） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch9-2026-12-16.md](verify-g-batch9-2026-12-16.md) | 独立验证报告 · G 批第 9 轮（2026-12-16） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch9b-2026-12-16.md](verify-g-batch9b-2026-12-16.md) | 复验：batch9 的 1 FAILED + 1 PARTIAL（蓝军，2026-12-16） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-batch9c-2026-12-16.md](verify-g-batch9c-2026-12-16.md) | 复验：batch9b 的 4 条残留（batch9c，蓝军，2026-12-16） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-plugin-2026-12-15.md](verify-g-plugin-2026-12-15.md) | 独立验证报告 · 插件三处改动 + 回归（2026-12-15） | 2026-12-15 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-plugin2-2026-12-15.md](verify-g-plugin2-2026-12-15.md) | 独立复验报告 · 插件 E-04/E-09 返工（第二位蓝军 · 2026-12-15） | 2026-12-15 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-g-python-2026-12-15.md](verify-g-python-2026-12-15.md) | 方案 G 第 1 节「本轮已修」独立验证报告（蓝军） | 2026-12-15 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |
| [verify-web-all-2026-12-16.md](verify-web-all-2026-12-16.md) | DSH Web 全功能验证矩阵（2026-12-16 14:02 · 已按 verify-batch22 修正） | 2026-12-16 | historical | 历史独立验证/复核范围：见本文标题与结论表（2026-12-15/16 G 批、插件或 Web 矩阵快照） | — | 历史验证记录，非当前规范；不用于宣称当前通过 | 本文结论表/命令输出（历史）；当前回归以仓库测试/CI 为准 |

## 4. research（调研，29 份）

### 4.1 核心调研、快照与 v4 方案调研（14 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [research-c-emotion-proactive.md](research-c-emotion-proactive.md) | 情绪管理算法与「陪伴型 AI 主动发消息」调研（research-c） | 2026-12-15 | research | 情绪管理算法与陪伴型 AI 主动消息调研（research-c；结论与参数建议） | — | 调研结论/参数建议，非规范、非必做；旧参数口径已被 audit-f 指出过期 | 本文引用与 audit-f 对照（研究） |
| [research-external-comparison-2026-12-17.md](research-external-comparison-2026-12-17.md) | 外系统对照调研（2026-12-17） | 2026-12-17 | research | P0 四项决定（打断/主动性/记忆时间分层/单脑边界）的外系统对照调研 | — | 调研材料（文档级对照，未逐源码），非规范 | 本文来源（研究） |
| [research/2026-12-15-code-survey.md](research/2026-12-15-code-survey.md) | Lysmor code/ 全量盘点（code-survey，2026-12-15） | 2026-12-15 | research | 旧 code/、desktop/、根启动链全量盘点（2026-12-15 调研快照） | — | 调研材料，非规范/非必做 | 本文 file:line 证据（2026-12-15 快照） |
| [research/2026-12-15-dsh-ui-capability.md](research/2026-12-15-dsh-ui-capability.md) | DSH Web 插件 UI 注入能力调研（dsh-ui-capability，2026-12-15） | 2026-12-15 | research | DSH Web 插件 UI 注入能力调研（slots/manifest/client） | — | 调研材料，非规范/非必做 | 本文宿主源码/插件源码证据（2026-12-15） |
| [research/2026-12-15-lab-desktop-survey.md](research/2026-12-15-lab-desktop-survey.md) | Lysmor code/lab、desktop、tools 与全仓端口盘点（lab-desktop-survey，2026-12-15） | 2026-12-15 | research | code/lab、desktop、tools 与全仓端口盘点 | — | 调研材料，非规范/非必做 | 本文源码盘点（2026-12-15） |
| [research/2026-12-15-runtime-survey.md](research/2026-12-15-runtime-survey.md) | Lysmor runtime/ + desktop/ 能力盘点（runtime-survey，2026-12-15） | 2026-12-15 | research | runtime/ + desktop/ 能力、HTTP 路由与 SQLite 盘点 | — | 调研材料，非规范/非必做 | 本文源码/实测证据（2026-12-15） |
| [research/2026-12-17-interjection.md](research/2026-12-17-interjection.md) | 通话中插话 · 「她继续干活」的双线设计（2026-12-17） | 2026-12-17 | research | 通话中插话与“她继续干活”双线设计调研：两线一闸/P0–P2 建议；非当前规范 | — | 调研与建议；后续被 v4 重构/M0–M6 吸收，是否实现以 v4 文档为准 | 本文外部来源与子调研 review-d1/d2；review/v4-progress.md |
| [research/2026-12-17-realtime-latency.md](research/2026-12-17-realtime-latency.md) | 实时语音 / 视频通话与 LLM 任务执行延迟调研（2026-12-17） | 2026-12-17 | research | 实时语音/视频通话与 LLM 任务执行延迟调研及改动建议 | — | 调研建议（非必做）；流式/进度/打断落地见 v4 M0–M5、M7 | 本文归因/外部来源；review/v4-progress.md |
| [research/2026-12-17-system-refactor.md](research/2026-12-17-system-refactor.md) | Lysmor v4 系统重构方案（2026-12-17） | 2026-12-17 | research | v4 系统重构方案/调研（M0–M5 指标口径、分层、状态机、39 条验收）；是 v4 重构实施依据但不提升为 canonical | — | 方案已由 review/v4-progress.md 与独立 review 验证实施：M0–M5 关账；M6/M7/Addressee 后续见台账 | review/v4-progress.md；review/m0..m5* 报告；v4 代码测试 |
| [research/2026-12-18-call-branch-deep-dive.md](research/2026-12-18-call-branch-deep-dive.md) | 音视频通话分支再评估：上一版目标架构是不是最优？（2026-12-18 深挖） | 2026-12-18 | research | 音视频通话分支目标架构二次评估（2026-12-18 深挖；无实测、无代码） | — | 调研材料，非规范/非必做 | 本文业界来源（研究；不替代实测） |
| [research/2026-12-18-call-branch-industry-research.md](research/2026-12-18-call-branch-industry-research.md) | 音视频通话分支：业界设计对照与响应速度评估（2026-12-18） | 2026-12-18 | research | 音视频通话分支业界设计对照与响应速度评估 | — | 调研材料，非规范/非必做 | 本文业界来源（研究） |
| [research/2026-12-18-full-duplex-interjection-solution.md](research/2026-12-18-full-duplex-interjection-solution.md) | Lysmor 通话全双工插话、内部过程不外显与说话对象判断 —— 技术解法与调研结论（2026-12-18） | 2026-12-18 | research | 通话全双工插话、内部过程不外显、说话对象判断技术解法调研（含 Addressee/M7 更新附录）；非规范 | — | 调研/技术方案；Addressee WP-A/B/C 与 M7 已落地验收（见 v4-progress），早期非目标段与 M7 存在冲突（closure L-4） | review/2026-12-18-solution-doc-audit.md；addressee/m7 rereview；review/v4-progress.md |
| [research/2026-12-18-research-full-duplex.md](research/2026-12-18-research-full-duplex.md) | 全双工语音对话：轮次判定、打断、AEC 与对 Lysmor 的启示（2026-12-18） | 2026-12-18 | research | 全双工语音对话轮次判定、打断、AEC 外部调研（50 来源） | — | 调研材料，非规范/非必做 | 本文来源与核实级别（研究） |
| [research/2026-12-18-research-speaker-addressee.md](research/2026-12-18-research-speaker-addressee.md) | 通话中「她在对谁说话、是否需要回应」调研（2026-12-18） | 2026-12-18 | research | 说话人分离、声纹验证、addressee 判定外部调研 | — | 调研材料，非规范/非必做 | 本文来源与核实级别（研究） |

### 4.2 外部项目对照子文件 ext-2026-12-17（5 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [research/ext-2026-12-17/00-index.md](research/ext-2026-12-17/00-index.md) | 外部项目调研清单（2026-12-17，25 个 GitHub 仓库） | 2026-12-17 | research | 外部 25 个 GitHub 项目调研索引（对应 design-v3 §4）；非必做 | — | 调研材料，非规范/非必做（核实级别见文内） | 本文来源/核实级别；design-v3 §4 |
| [research/ext-2026-12-17/01-persona.md](research/ext-2026-12-17/01-persona.md) | 外部项目对照调研 · 01 · 视角：AI 人格 / 虚拟角色系统 | 2026-12-17 | research | 外部人格/虚拟角色系统对照调研（视角 01，6 项目） | — | 调研材料，非规范/非必做（核实级别见文内） | 本文来源/核实级别；design-v3 §4 |
| [research/ext-2026-12-17/02-memory.md](research/ext-2026-12-17/02-memory.md) | 02 · 记忆与上下文工程：外部项目对照（2026-12-17） | 2026-12-17 | research | 外部记忆与上下文工程对照调研（视角 02，6 项目） | — | 调研材料，非规范/非必做（核实级别见文内） | 本文来源/核实级别；design-v3 §4 |
| [research/ext-2026-12-17/03-realtime.md](research/ext-2026-12-17/03-realtime.md) | 03 · 实时语音 / 视频交互 —— 外部项目对照调研 | 2026-12-17 | research | 外部实时语音/视频交互对照调研（视角 03，8 项目） | — | 调研材料，非规范/非必做（核实级别见文内） | 本文来源/核实级别；design-v3 §4 |
| [research/ext-2026-12-17/04-host.md](research/ext-2026-12-17/04-host.md) | 04 · 视角 host：插件宿主扩展契约 / 版本门禁 / 多通道一致性（外部对照） | 2026-12-17 | research | 外部插件宿主扩展契约/版本门禁/多通道对照调研（视角 04，5 项目） | — | 调研材料，非规范/非必做（核实级别见文内） | 本文来源/核实级别；design-v3 §4 |

### 4.3 插话调研子文件 2026-12-17-interjection（6 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [research/2026-12-17-interjection/01-steer-interrupt.md](research/2026-12-17-interjection/01-steer-interrupt.md) | 01 · 工作中途插入用户输入 / steer / interrupt & resume | 2026-12-17 | research | 外部工作中途 steer/interrupt & resume 机制源码调研 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |
| [research/2026-12-17-interjection/02-channels-progress.md](research/2026-12-17-interjection/02-channels-progress.md) | 02 · 工具调用与推理不进用户可见/朗读通道 + 状态下沉为进度提示 | 2026-12-17 | research | reasoning/commentary/final 通道分层与进度展示外部调研 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |
| [research/2026-12-17-interjection/03-dual-lane-async.md](research/2026-12-17-interjection/03-dual-lane-async.md) | 双线并行：前台即时对话 × 后台持续任务 / 长任务异步化 / 工具执行不阻塞对话（2026-12-17） | 2026-12-17 | research | 双线并行/后台长任务异步化外部调研 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |
| [research/2026-12-17-interjection/04-routing-relevance.md](research/2026-12-17-interjection/04-routing-relevance.md) | 04 · 插话相关性判定与路由 + 通话中的对话状态管理 —— 外部项目对照调研 | 2026-12-17 | research | 插话相关性判定/路由/对话状态外部调研 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |
| [research/2026-12-17-interjection/review-d1.md](research/2026-12-17-interjection/review-d1.md) | 设计红队审查：通话中插话「两线一闸」方案（review-d1） | 2026-12-17 | research | 主插话调研的附属红队审查（两线一闸设计）——研究过程记录，非 review 状态 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |
| [research/2026-12-17-interjection/review-d2.md](research/2026-12-17-interjection/review-d2.md) | 证据与一致性审查（review-d2） | 2026-12-17 | research | 主插话调研的附属证据/一致性审查（920/945 行版本）——研究过程记录，非 review 状态 | — | 调研/审查过程材料，非规范/非必做 | 本文来源与证据；主调研 design/interjection 归口 |

### 4.4 延迟调研子文件 2026-12-17-latency（4 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [research/2026-12-17-latency/01-streaming-asr.md](research/2026-12-17-latency/01-streaming-asr.md) | 流式 ASR / 边说边识别 / 提前提交（不等整句） | 2026-12-17 | research | 流式 ASR/边说边识别/提前提交外部调研 | — | 调研材料，非规范/非必做 | 本文来源与证据级别（研究） |
| [research/2026-12-17-latency/02-incremental-tts.md](research/2026-12-17-latency/02-incremental-tts.md) | 增量 TTS / 首音优化 / 提前开始合成 —— 6 个项目的一手调研 | 2026-12-17 | research | 增量 TTS/首音优化/流式取消外部调研（6 项目） | — | 调研材料，非规范/非必做 | 本文来源与证据级别（研究） |
| [research/2026-12-17-latency/03-voice-agent-orchestration.md](research/2026-12-17-latency/03-voice-agent-orchestration.md) | 语音 agent 端到端编排：流水线并行、抢占式生成、打断与取消 | 2026-12-17 | research | 语音 agent 端到端编排、流水线并行、打断与取消调研 | — | 调研材料，非规范/非必做 | 本文来源与证据级别（研究） |
| [research/2026-12-17-latency/04-streaming-llm-tools-video.md](research/2026-12-17-latency/04-streaming-llm-tools-video.md) | 04 · 流式 LLM / 工具调用期反馈 / 长任务异步化 / 音视频并行 | 2026-12-17 | research | 流式 LLM/工具调用期反馈/长任务异步/音视频并行调研 | — | 调研材料，非规范/非必做 | 本文来源与证据级别（研究） |

## 5. review（审查/验收/台账，77 份）

### 5.1 v4 实施台账（1 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/v4-progress.md](review/v4-progress.md) | v4 重构 · 实施进度台账 | 2026-12-17～18 | review | v4 重构实施进度台账（M0–M7、Addressee、声纹/收口；追加式） | — | 截至 2026-12-18 最终追加：M0–M7、Addressee、声纹/M7、closure M-1 修复等已完成；早期“未开始/进行中”为当时快照 | 台账各条列出的 node --test/独立探针/报告；当前回归以插件测试/CI 为准 |

### 5.2 v3 对抗性审查 A1–A7（7 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/adv-2026-12-17-A1.md](review/adv-2026-12-17-A1.md) | 对抗性审查 · 红队 / 失败模式猎手（A1） | 2026-12-17 | review | v3 对抗性审查 A1：红队/失败模式猎手 | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A2.md](review/adv-2026-12-17-A2.md) | A2 对抗性审查：成本/范围与内部一致性（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A2：成本/范围与内部一致性 | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A3.md](review/adv-2026-12-17-A3.md) | A3 收敛轮审查：是否还存在成立且有价值的改进点（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A3：收敛轮（改进点复检） | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A4.md](review/adv-2026-12-17-A4.md) | A4 收敛确认：是否还存在成立且有价值的改进点（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A4：收敛确认 | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A5.md](review/adv-2026-12-17-A5.md) | A5 最终收敛确认：是否还存在成立且有价值的改进点（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A5：最终收敛确认 | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A6.md](review/adv-2026-12-17-A6.md) | A6 最终收敛确认：是否还存在成立且有价值的改进点（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A6：最终收敛确认 | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |
| [review/adv-2026-12-17-A7.md](review/adv-2026-12-17-A7.md) | A7 最终收敛确认：是否还存在成立且有价值的改进点（2026-12-17） | 2026-12-17 | review | v3 对抗性审查 A7：最终收敛确认（0 条，收敛） | — | 历史审查记录；v3 最终稿已吸收修订（A1–A6），A7 为收敛确认 0 条 | 本文 + design-v3 §8 审查记录 |

### 5.3 v4 M0–M2 审查/复审（23 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/m0-1-observability.md](review/m0-1-observability.md) | M0-1 打点模块 + 只读出口 审查报告 | 2026-12-17 | review | M0 观测层：打点 metrics 与只读 /voice/timings | — | 历史审查快照；M0 已全部关账（v4-progress M0） | 本文结论 + review/v4-progress.md（M0）；底层测试见插件 tests/ |
| [review/m0-2-events.md](review/m0-2-events.md) | M0-2 统一事件信封 + SSE 出口 + 只读投影 审查报告 | 2026-12-17 | review | M0 观测层：统一事件信封、SSE 出口与只读投影 | — | 历史审查快照；M0 已全部关账（v4-progress M0） | 本文结论 + review/v4-progress.md（M0）；底层测试见插件 tests/ |
| [review/m0-3-replay.md](review/m0-3-replay.md) | M0-3 离线回放基线 审查报告 | 2026-12-17 | review | M0 观测层：离线回放基线与封样（首审） | — | 历史审查快照；M0 已全部关账（v4-progress M0） | 本文结论 + review/v4-progress.md（M0）；底层测试见插件 tests/ |
| [review/m0-3b-replay.md](review/m0-3b-replay.md) | M0-3 离线回放基线 复审报告（返工，rev-m0-3b） | 2026-12-17 | review | M0 观测层：离线回放基线返工复审 | — | 历史审查快照；M0 已全部关账（v4-progress M0） | 本文结论 + review/v4-progress.md（M0）；底层测试见插件 tests/ |
| [review/m1-1-gate.md](review/m1-1-gate.md) | M1-1 闸门规则层（`turn/gate.js`）审查报告 | 2026-12-17 | review | M1 入口：闸门规则层 turn/gate.js（首审） | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-1b-gate.md](review/m1-1b-gate.md) | M1-1 闸门规则层返工复审（第 2 轮） | 2026-12-17 | review | M1 入口：闸门规则层返工复审 | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-2-admission.md](review/m1-2-admission.md) | M1-2 插话 admission 审查（闸门判定 → 宿主动作） | 2026-12-17 | review | M1 入口：插话 admission（首审） | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-2b-admission.md](review/m1-2b-admission.md) | M1-2b 插话 admission 复审（第二轮：返工验收） | 2026-12-17 | review | M1 入口：插话 admission 第二轮复审 | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-2c-admission.md](review/m1-2c-admission.md) | M1-2c 插话 admission 复审（第三轮：定点验证 B-3） | 2026-12-17 | review | M1 入口：插话 admission 第三轮定点复核 B-3 | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-3-wiring.md](review/m1-3-wiring.md) | M1-3 接线审查（`/voice/say` + 中止写回 + 滞留补唤醒 + 客户端切换 + barge 不 cancel） | 2026-12-17 | review | M1 入口：/voice/say 接线、中止写回、滞留补唤醒与客户端切换 | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m1-4-integration.md](review/m1-4-integration.md) | M1 阶段集成审查（M1-4：gate 规则层 + admission + 接线，对照 §7.1 M1 / §8 S-10..S-16） | 2026-12-17 | review | M1 阶段集成审查（S-10..S-16） | — | 历史审查快照；M1 已关账（v4-progress M1） | 本文结论 + review/v4-progress.md（M1）；底层测试见插件 tests/ |
| [review/m2-1-vis.md](review/m2-1-vis.md) | M2-1 可见性判定纯函数审查（`src/turn/vis.js`；对照 §5.2 / §3.3 / §3.7 / S-03..S-05） | 2026-12-17 | review | M2 可见性：判定纯函数 turn/vis.js（首审） | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-1b-vis.md](review/m2-1b-vis.md) | M2-1 返工复审（`src/turn/vis.js` / `tests/turn-vis.test.mjs`） | 2026-12-17 | review | M2 可见性：判定纯函数返工复审 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-2-splitter.md](review/m2-2-splitter.md) | M2-2 切句与思考剥离纯函数审查报告 | 2026-12-17 | review | M2 可见性：切句与思考剥离 splitter.js（首审） | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-2b-splitter.md](review/m2-2b-splitter.md) | M2-2 返工复审报告（M2-2b） | 2026-12-17 | review | M2 可见性：切句/思考剥离返工复审 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-2c-splitter.md](review/m2-2c-splitter.md) | M2-2 第二轮返工复审报告（M2-2c） | 2026-12-17 | review | M2 可见性：切句/思考剥离第二轮返工复审 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-3-progress.md](review/m2-3-progress.md) | M2-3 进度投影审查报告（`turn/progress.js` + `index.js` 接线 + `/turn/state`） | 2026-12-17 | review | M2 可见性：进度投影、SSE 与 /turn/state（首审） | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-3b-progress.md](review/m2-3b-progress.md) | M2-3b 复审：进度投影（progress.js / SSE / `/turn/state`）返工 | 2026-12-17 | review | M2：进度投影返工复审 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-4-speech.md](review/m2-4-speech.md) | M2-4 审查：服务端朗读接线（vis + splitter + 已播边界 + 配置默认） | 2026-12-17 | review | M2：服务端朗读接线（vis/splitter/已播边界/配置） | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-4b-speech.md](review/m2-4b-speech.md) | M2-4b 复审：服务端朗读接线返工（H-1/H-2/H-3/M-1/L-2） | 2026-12-17 | review | M2：服务端朗读接线返工复审 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-5-client.md](review/m2-5-client.md) | M2-5 客户端审查：播放并发/淡出、已播边界、进度合并、SSE 兜底、turnBefore、TTS 回退 | 2026-12-17 | review | M2：客户端播放并发/淡出、已播边界、进度合并与 SSE 兜底 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-6-integration.md](review/m2-6-integration.md) | M2 阶段集成审查（M2-6） | 2026-12-17 | review | M2 阶段集成审查 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |
| [review/m2-6b-integration.md](review/m2-6b-integration.md) | M2-6b 集成复审：H-1（M2 回滚开关未落地）修复复核 | 2026-12-17 | review | M2 集成复审：回滚开关 H-1 修复复核 | — | 历史审查快照；M2 已关账（v4-progress M2 关账） | 本文结论 + review/v4-progress.md（M2）；底层测试见插件 tests/ |

### 5.4 v4 M3–M5 审查/复审（23 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/m3-1-classifier.md](review/m3-1-classifier.md) | M3-1 审查报告：闸门模型分类层 `src/turn/classifier.js` | 2026-12-17 | review | M3 闸门与 T：闸门模型分类层 classifier.js（首审） | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-1b-classifier.md](review/m3-1b-classifier.md) | M3-1 复审报告：闸门模型分类层 `src/turn/classifier.js` 返工 | 2026-12-17 | review | M3 闸门与 T：模型分类层返工复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-2-lane.md](review/m3-2-lane.md) | M3-2 审查报告：T 线载体探针与运行时 `src/turn/lane.js` | 2026-12-17 | review | M3 闸门与 T：T 线载体探针与运行时 lane.js（首审） | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-2b-lane.md](review/m3-2b-lane.md) | M3-2 返工复审报告：T 线载体探针与运行时 `src/turn/lane.js` | 2026-12-17 | review | M3 闸门与 T：T 线运行时第二轮复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-2c-lane.md](review/m3-2c-lane.md) | M3-2 第三轮返工复审报告：T 线载体探针与运行时 `src/turn/lane.js` | 2026-12-17 | review | M3 闸门与 T：T 线运行时第三轮复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-2d-lane.md](review/m3-2d-lane.md) | M3-2 第四轮返工复审报告：T 线载体探针与运行时 `src/turn/lane.js` | 2026-12-17 | review | M3 闸门与 T：T 线运行时第四轮复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-3-context.md](review/m3-3-context.md) | M3-3 审查：上下文分层预算与装配（context/budget.js + context/assembler.js） | 2026-12-17 | review | M3：上下文分层预算与装配 context/budget+assembler（首审） | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-3b-context.md](review/m3-3b-context.md) | M3-3 返修复审：上下文分层预算与装配（context/budget.js + context/assembler.js） | 2026-12-17 | review | M3：上下文分层预算与装配返修复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-4-wiring.md](review/m3-4-wiring.md) | M3-4 接线审查报告（分类器 / T 线 / speechGate / 写回豁免 / 挂断 / 热重载 / nudge） | 2026-12-17 | review | M3：分类器/T 线/speechGate/写回豁免/挂断/nudge 接线（首审） | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-4b-wiring.md](review/m3-4b-wiring.md) | M3-4b 复审报告（M3-4 返工：T 工具违规检测 / maxTokens / 单一朗读出口 / 真实宿主契约 / 探针 checks / 映射持久化 / 写回豁免判别力 / nudge 门禁） | 2026-12-17 | review | M3：模块接线返工复审 | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m3-5-integration.md](review/m3-5-integration.md) | M3-5 阶段集成审查报告（M3：闸门与 T） | 2026-12-17 | review | M3 阶段集成审查（分类器/T 线/上下文/接线） | — | 历史审查快照；M3 已关账（v4-progress M3 关账） | 本文结论 + review/v4-progress.md（M3）；底层测试见插件 tests/ |
| [review/m4-1-context-wiring.md](review/m4-1-context-wiring.md) | M4-1 W 线上下文装配接线 —— 架构审查报告 | 2026-12-17 | review | M4：W 线上下文装配接线（首审） | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-1b-context-wiring.md](review/m4-1b-context-wiring.md) | M4-1b W 线上下文装配返工 —— 架构复审报告 | 2026-12-17 | review | M4：W 线上下文装配返工复审 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-1c-context-wiring.md](review/m4-1c-context-wiring.md) | M4-1c W 线上下文装配第二轮返工 —— 架构复审报告 | 2026-12-17 | review | M4：W 线上下文装配第二轮返工复审 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-2-memory.md](review/m4-2-memory.md) | M4-2 鱼脑记忆层（Python 侧）审查报告 | 2026-12-17 | review | M4：鱼脑记忆统一写者/FTS/召回 v2（首审） | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-2b-memory.md](review/m4-2b-memory.md) | M4-2 返工复审报告（M4-2b） | 2026-12-17 | review | M4：鱼脑记忆层返工复审 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-3-protocol.md](review/m4-3-protocol.md) | M4-3 协议握手 / outbox 四类错误 / 三处时间表示 审查报告 | 2026-12-17 | review | M4：协议握手/held/outbox 四类错误/时间表示 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-4a-presence.md](review/m4-4a-presence.md) | M4-4a 审查报告：presence 纯模块 + live2d priority + 视频页 moodface 钩子 | 2026-12-17 | review | M4：presence 纯模块、Live2D priority 与视频页 moodface | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-4b-health-auth.md](review/m4-4b-health-auth.md) | M4-4b 审查报告：健康四态、统一路由守卫/鉴权、限流、/sys/* 别名与 config 脱敏 | 2026-12-17 | review | M4：健康四态、统一鉴权/限流、/sys/* 与脱敏 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-5-config-frontend.md](review/m4-5-config-frontend.md) | M4-5 审查报告：配置 schema v4 迁移 + 前端接线/健康面板 + 视频页 live2d 适配器与 moodface | 2026-12-17 | review | M4：配置 schema v4、前端健康面板与视频页适配 | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m4-6-integration.md](review/m4-6-integration.md) | M4-6 阶段集成审查报告（M4-1..M4-5 整体验收） | 2026-12-17 | review | M4 阶段集成审查（M4-1..M4-5） | — | 历史审查快照；M4 已关账（v4-progress M4 关账） | 本文结论 + review/v4-progress.md（M4）；底层测试见插件 tests/ |
| [review/m5-capture-asr.md](review/m5-capture-asr.md) | M5 采集升级（AudioWorklet 采集 + 两级 ASR preview/final + 协议/预算 + 回退）审查报告 | 2026-12-17 | review | M5 采集升级：AudioWorklet 采集与两级 ASR（首审） | — | 历史审查快照；M5 已关账（v4-progress M5 关账） | 本文结论 + review/v4-progress.md（M5）；底层测试见插件 tests/ |
| [review/m5b-capture-asr.md](review/m5b-capture-asr.md) | M5 采集/ASR 返工复审报告（F1–F4 与 Lows） | 2026-12-17 | review | M5 采集/ASR 返工复审 F1–F4 | — | 历史审查快照；M5 已关账（v4-progress M5 关账） | 本文结论 + review/v4-progress.md（M5）；底层测试见插件 tests/ |

### 5.5 v4 M6–M7 审查/复核（13 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/2026-12-18-m7-stage1-rereview.md](review/2026-12-18-m7-stage1-rereview.md) | M7 Stage 1 返工复核报告（Barge 说话人门，2026-12-18） | 2026-12-18 | review | M7 Stage 1：Barge 说话人门（返工复核） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/2026-12-18-m7-stage1-review.md](review/2026-12-18-m7-stage1-review.md) | M7 Stage 1（Barge 说话人门）独立审查报告（2026-12-18） | 2026-12-18 | review | M7 Stage 1：Barge 说话人门（首审） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/2026-12-18-m7-stage2-rereview.md](review/2026-12-18-m7-stage2-rereview.md) | M7 Stage 2 返工复核报告（H-4 长回复朗读上限） | 2026-12-18 | review | M7 Stage 2：H-4 长回复朗读上限（返工复核） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/2026-12-18-m7-stage2-review.md](review/2026-12-18-m7-stage2-review.md) | M7 Stage 2（H-4 长回复朗读上限）独立审查报告 | 2026-12-18 | review | M7 Stage 2：H-4 长回复朗读上限（首审） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/2026-12-18-m7-stage3-rereview.md](review/2026-12-18-m7-stage3-rereview.md) | M7 Stage 3 返工复核报告（独立复核） | 2026-12-18 | review | M7 Stage 3：本地声纹 provider 桥（返工复核） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/2026-12-18-m7-stage3-review.md](review/2026-12-18-m7-stage3-review.md) | M7 Stage 3（本地声纹 provider 桥 / HTTP 侧车契约）独立审查报告 | 2026-12-18 | review | M7 Stage 3：本地声纹 provider 桥与 HTTP 侧车（首审） | — | 历史审查快照；M7 Stage 已验收（v4-progress 2026-12-18 条目） | 本文结论 + review/v4-progress.md（M7）；底层测试见插件 tests/ |
| [review/m6-1-order.md](review/m6-1-order.md) | M6-1 审查报告：X3 / S-15 连续两句排序与同轮语义去重 | 2026-12-18 | review | M6：连续两句排序与同轮语义去重（首审） | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-1b-order.md](review/m6-1b-order.md) | M6-1b 复审报告：X3 / S-15 连续两句排序与同轮语义去重（返工复审） | 2026-12-18 | review | M6：排序与同轮去重返工复审 | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-1c-order.md](review/m6-1c-order.md) | M6-1c 复审报告：M6-1 第二轮返工（N-1 / N-2 / N-3 / N-4 / N-5） | 2026-12-18 | review | M6：排序与同轮去重第二轮返工复审 | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-2-real-session-replay.md](review/m6-2-real-session-replay.md) | M6-2 真实 DSH 会话日志回放验证报告 | 2026-12-18 | review | M6：真实 DSH 会话日志回放验证（独立验证报告） | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-3-progress-real.md](review/m6-3-progress-real.md) | M6-3 审查报告：progress.js 真实数据修复（B-1 / H-2 / H-3 / M-1 / M-2 / M-4） | 2026-12-18 | review | M6：progress.js 真实数据修复审查 | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-4-vis-guards.md](review/m6-4-vis-guards.md) | M6-4 审查报告：vis.js 真实数据护栏（H-1 / H-1b / L-1） | 2026-12-18 | review | M6：vis.js 真实数据护栏审查 | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |
| [review/m6-4b-vis-guards.md](review/m6-4b-vis-guards.md) | M6-4 返工复审报告：B-1 / M-1 / M-2（rev-m6-4b） | 2026-12-18 | review | M6：vis.js 护栏返工复审 | — | 历史审查快照；M6 已关账（v4-progress 2026-12-18 01:35） | 本文结论 + review/v4-progress.md（M6）；底层测试见插件 tests/ |

### 5.6 全双工/社交/收口专项评审（10 份）

| 路径 | 标题 | 日期 | 状态 | 适用范围 | supersedes / superseded-by | 实现状态 | 验证入口 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| [review/2026-12-18-addressee-rereview.md](review/2026-12-18-addressee-rereview.md) | addressee / voiceprint WP-C 复核报告（2026-12-18） | 2026-12-18 | review | 全双工感知：Addressee/voiceprint WP-C 返工复核 | — | 复核 PASS（H1/M1/lows 关闭；v4-progress 记全量 908/907/1/0） | 本文探针/测试结论 + review/v4-progress.md |
| [review/2026-12-18-addressee-review.md](review/2026-12-18-addressee-review.md) | addressee / voiceprint 独立复审报告（2026-12-18） | 2026-12-18 | review | 全双工感知：Addressee/voiceprint WP-A/B/C 首轮独立复审 | — | 首审 needs_revision；返工后由 addressee-rereview 复核 PASS（v4-progress） | 本文结论 + 2026-12-18-addressee-rereview.md + review/v4-progress.md |
| [review/2026-12-18-closure-audit.md](review/2026-12-18-closure-audit.md) | Lysmor 2026-12-18 收口独立审计（Closure Audit） | 2026-12-18 | review | 2026-12-18 收口独立审计（M7/全量测试/startVad 竞态/配置文档） | — | 发现 M-1 Medium 等；Lead 文末已记修复并复验（startVad 单飞、configMeta、安全 Low、CI）；遗留 Low 记在案 | 本文 §4 实跑（965/964/1/0）；review/v4-progress.md 2026-12-18 收口条目 |
| [review/2026-12-18-social-acceptance-report.md](review/2026-12-18-social-acceptance-report.md) | 社交档案与关系网 · 独立全场景验收报告（2026-12-18，评审回归 + 生命周期自动对账复验版） | 2026-12-18 | review | 社交档案/关系网独立全场景验收（A–G+回归+自动对账，最终复验版） | — | 最终 PASS（0 FAIL、0 阻塞缺陷）；实现已验收 | 本文测试与临时数据根探针；tests/test_social_*.py 等 |
| [review/2026-12-18-social-design-conformance-review.md](review/2026-12-18-social-design-conformance-review.md) | 社交档案与关系网设计符合性独立评审（2026-12-18） | 2026-12-18 | review | 社交设计符合性独立评审（三轮；设计+实现契约） | — | 最终通过（附已知限制/残余风险 Low）；B/H/M 复测关闭 | 本文最终结论与独立复跑；social-acceptance-report |
| [review/2026-12-18-social-wiring-acceptance-report.md](review/2026-12-18-social-wiring-acceptance-report.md) | 社交未接线项全部接入 · 独立全场景验收报告（2026-12-18，R2/R3 复核最终修订版） | 2026-12-18 | review | 社交未接线项接入独立全场景验收（R2/R3 最终修订版） | — | 最终 PASS（0 FAIL）；接线实现已验收 | 本文最终结论与探针（Chrome/侧车/Node/Python）；wiring contract |
| [review/2026-12-18-social-wiring-design-conformance-review.md](review/2026-12-18-social-wiring-design-conformance-review.md) | 社交档案与关系网：本轮接线设计符合性独立评审（2026-12-18） | 2026-12-18 | review | 社交未接线项接线设计符合性独立评审（三轮） | — | 首轮不通过（2 B/3 H…）→ R2/R3 修复后最终通过；文中首段为首轮历史结论，最终以复审/验收为准 | 本文 R3/复审最终结论；social-wiring-acceptance-report（最终 PASS） |
| [review/2026-12-18-solution-doc-audit.md](review/2026-12-18-solution-doc-audit.md) | 方案文档独立审计报告：2026-12-18-full-duplex-interjection-solution | 2026-12-18 | review | 全双工技术解法方案文档独立审计（首审） | — | 文档审查 needs_revision；后续方案已修订，非运行实现验收 | 本文审计发现；方案文 M7/Addressee 更新与 review/v4-progress.md |
| [review/2026-12-18-visible-call-branches-self-review.md](review/2026-12-18-visible-call-branches-self-review.md) | 自审：通话分支设计 v4（先对照原话与最新约束，再机制/改动/冲突） | 2026-12-18 | review | v4 通话分支设计自审（原话/约束/机制/冲突） | — | 设计自审（运行时待验证）；v4 M0–M6 后已落地（v4-progress） | 本文 + review/v4-progress.md + m* 审查 |
| [review/2026-12-18-voice-video-call-technical-review.md](review/2026-12-18-voice-video-call-technical-review.md) | Lysmor 语音 / 视频通话功能技术与实现评审报告 | 2026-12-18 | review | 语音/视频通话技术与实现评审（2026-12-18 快照） | — | 只读评审快照（aa86bd8 基线）；后续 M7/声纹/全局通话迭代见 v4-progress | 本文证据与缺失清单；review/v4-progress.md 后续条目 |

## 6. 覆盖与维护

- 覆盖核对：canonical 26 + superseded 5 + historical 45 + research 29 + review 77 = **182** 份，与 `docs/` 下 Markdown 实际文件数一致。
- 新增/改名文档：同时更新本索引、顶部状态 banner；状态/归属变更同时更新 [ADR 0002](adr/0002-design-doc-status-and-canonical-map.md) 或追加 ADR。历史正文、数字与图片不删除、不改写。
- 状态与冲突裁定细节、以及本次发现但未改正文的文档矛盾/缺口，见 [ADR 0002](adr/0002-design-doc-status-and-canonical-map.md)。

## 7. 2026-12-19 实施/验证增量

- 已实现并验证：exposure ContextEntry 22 条与元数据审计、motion 11 条规则入 manifest（规则 59/上下文 27/工具 26）、客户端 update-wrap 参数时序修复、SSE phase/cue/cancel/过期 ack、真实 Chrome + 真实 `lib/client.js` + 真 PIXI `deepseek-niang` 模型验证（L0/clip/SSE/ack）；`clipMixer.enabled` 默认 `false`（2026-12-19 §20 设计对照回退；P1 真实验收后需显式开启）。详见 [IMPLEMENTATION-AUDIT.md §5](IMPLEMENTATION-AUDIT.md)。
- 仍待完成/待真实验证（不宣全完成）：真实 DSH 宿主工具可见性/相位/多标签、sidecar 真实 provider/模型路由、inline host-gated 真实过滤、workshop 真宿主 op 与 UI/抓取步态、P3 LLM 端到端（已补三个固定表外客户端多轨样例的真实 Chrome 参数/像素证据：歪头+抬头+眨眼、歪头+抬手+手部、从左侧探头招手，见审计 §28–§30；服务端 op=animate 编译/LLM→校验→入队→SSE 与真实 DSH 宿主仍未验证）、camera/stage 混合轨道与 reset 复位已有真实 Chrome 参数/像素证据（审计 §31–§32）；SSE avatar/phase 正常路径真实 Chrome 同机实测 5 条延迟 2–7ms、平均 3ms（<100ms，审计 §33），新 clip 抢占旧 camera/stage 轨已有真实 Chrome 采样证据（审计 §34），但真实 DSH 宿主/异常重连延迟等仍未验证、T1–T20 多浏览器像素回归、真实 Chrome 页面验收；exposure 默认仍 legacy/legacy（M3 strict 仅显式开启，待真宿主验收后决定）。
- 第二轮增量：P7 观测纯函数 + `/live2d/status` 扩展（rollout/比率/ackStatus/director/sidecar 白名单）、P5 `live2dComposeMotion` 尾提示保护、M4 清理（删别名/薄包装/no-op、新增 dsh-runtime 适配器、静态门禁四类 0 违例）、ContextEntry 增至 27 条（interrupt-note/attached-events/health-alert）；详见 IMPLEMENTATION-AUDIT §6。
- 第三轮增量：P1 共享采样 `src/live2d-sampling-core.js` 单源（Node motion import + build 注入 `lib/client.js`，client clip 采样只调用共享 API），新增 shared-sampling 2 测试并重跑真实 Chrome harness（clip base=0→peak=17.9589→0、SSE/ack 正常），详见 IMPLEMENTATION-AUDIT §7。
- 第四轮增量：客户端 legacy `live2dEase` 也委托共享 core；`live2dSample` 明确保留为旧动作预设参数域（关键帧值可超 [-1,1]，不套归一化 clamp）并加回归断言；shared-sampling 3 测试、全量 1242/1242；真实 Chrome 复跑 clip 0→17.8766→0、SSE/ack 正常。详见 IMPLEMENTATION-AUDIT §8。
- 第五轮增量：C1 动态/aux/context 收口，ContextEntry 27 条（新增 `memory-none`/`base-summary-truncated` 并迁移 assembler/budget 字面量），新增 context-memory-entries 2 测试；定向 99/99、全量 1244/1244；详见 IMPLEMENTATION-AUDIT §9。
- 第六轮增量：P5 inline `end` 帧尾部收口，新增 `drainInlineFlush` 消费 tail.text/actions/rejected（不再丢弃 UNCLOSED/TIMEOUT 与尾动作），新增 inline-flush 2 测试；定向 25/25、全量 1246/1246；详见 IMPLEMENTATION-AUDIT §10。
- 第七轮增量：P5 inline action 服务端补发 `durationMs`，客户端 preset 消费 `amp/durationMs`（按首帧 rest 缩放偏差），新增 inline-action-amp 1 测试；全量 1247/1247，真实 Chrome harness 重跑通过（clip 0→17.8663→0、SSE/ack 正常）；详见 IMPLEMENTATION-AUDIT §11。
- 第八轮增量：真实 Chrome 实测 P5 inline preset action amp/durationMs（`tilt`, amp=0.5, durationMs=1800）：ret=preset、ParamAngleZ peak=6.981944561004639@558ms（目标7/540ms）、末值0；脚本/结果在 `%TEMP%\lysmor-live2d-verify\run-amp.mjs` 与 `amp-result.json`；详见 IMPLEMENTATION-AUDIT §12。
- 第九轮增量：P1 SSE 客户端退避/重连调度 `live2dSseBackoffMs`（500ms×2^n+jitter，封顶30s；onerror 定时重连、onopen 重置、pending guard），新增 sse-backoff 1 测试；真实 Chrome eval 区间 a0 400–594 / a5 13320–19162 / a20 24348–30000；全量 1248/1248；详见 IMPLEMENTATION-AUDIT §13。
- 第十轮增量：真实 Chrome 注入 SSE onerror 故障，端到端验证自动重连：旧 ES readyState=2/句柄置空→error=1、attempt=1、nextRetryMs=564→1.3s 后新 ES connected=true、attempt=0；脚本/结果 `%TEMP%\lysmor-live2d-verify\run-reconnect.mjs` 与 `reconnect-result.json`；详见 IMPLEMENTATION-AUDIT §14。
- 第十一轮增量：P6 workshop 接线修复——`live2dGetWorkshop()` 从 `exposureRigCatalog()` 传真实 catalog 给 `createWorkshop`，缓存按 modelId/modelHash/runtime.at 失效；新增 workshop-wiring 1 测试；定向18/18、全量1249/1249；详见 IMPLEMENTATION-AUDIT §15。
- 第十二轮增量：P6 真实 rig defaultCatalog 端到端测试（`tests/live2d-workshop-real-catalog.test.mjs`：save/list/preview/exportMotion3 不逐调用传 catalog 成功 + 无catalog负控 CATALOG_REQUIRED）；全量 1250/1250；另核对 E2 代码 recordInjection 已只记元数据；详见 IMPLEMENTATION-AUDIT §16。
- 第十三轮增量：P4 导演配置签名重建前新增 `clearLive2dDirectorTimers()` 清理 thinking/settle 全部定时器，新增 director-timers 1 测试；全量 1251/1251；详见 IMPLEMENTATION-AUDIT §17。
- 第十四轮增量：P7 observability sidecar 白名单补齐（attempts/unsupported/breakerOpen/lastErrorCode 截断32，sidecarBreaker 优先 breakerOpen 回退 breaker），新增 sidecar-observability 1 测试；全量 1252/1252；详见 IMPLEMENTATION-AUDIT §18。
- 第十五轮增量：`/live2d/status` observability 改为在 sidecarStats 之后构建并传浅拷贝 metrics（director 富统计优先、外层镜像回退），新增 status-observability-wiring 1 测试；全量 1253/1253；详见 IMPLEMENTATION-AUDIT §19。
- 第二十轮增量：设计对照对齐——exposure 默认回退 legacy/legacy、clipMixer 默认 false、normalizeExposureConfig 缺省 legacy（显式 strict/registry 保留）；新增 design-defaults 1 测试；DESIGN-INDEX canonical 状态行与 ADR 0003 后续修订同步；全量 1254/1254；详见 IMPLEMENTATION-AUDIT §20。
- 第二十一轮增量：真实 dsh web 宿主验证通过（隔离 web profile + 本仓库插件 link；页面入口与 /live2d/status、/live2d/actions、/live2d/meta、/live2d/action、/live2d/ack、/panel HTTP 闭环；隔离状态目录验证新默认 clipMixer=false 等）；NODE_OPTIONS=8192 后 finish 不再 OOM，仍余 L1/L3 任务闭环门 [21,22,23,25,26,33] 与 five-stage 子会话记录待补；详见 IMPLEMENTATION-AUDIT §21。
- 第二十二轮增量：第一性原理审计问题修复——M2 全表面审计 sink 接线（aux/TTS/context 入主账本）、director shadow/无状态不抑制 auto 兜底、auto 计入 actionsBySource/observability、真实客户端上报 modelId 且服务端按 rig catalog 补全 modelHash、policy helper 默认 legacy 对齐、call-hub handleSay 强制 callToken；新增 audit-sink-shadow-wiring 3 测试 + observability auto 断言；定向 63/63、全量 1281 tests / 1280 pass / 1 skipped / 0 fail、构建 exit 0、真实 dsh web 隔离复验通过；详见 IMPLEMENTATION-AUDIT §22。
- 最新全量 Node 测试：1281 tests / 1280 pass / 0 fail / 1 skipped（exit 0）；语法/构建/diffcheck exit 0。真实 Chrome 测试脚本与截图位于系统临时目录，不提交。
- 第二十七轮增量：P7 运维文档收口——新增 `docs/live2d-free-motion-operations-2026-12-19.md`（flags 默认矩阵/按阶段回退/已知限制/验证入口），同步根 README 两条 canonical 状态行、ADR 行与 DESIGN-INDEX 覆盖计数（182 份）、§7 残余项；不改代码、不改 NOTICE、不删历史证据。详见 IMPLEMENTATION-AUDIT §27。
- 第二十八轮增量：真实 Chrome 固定表外三轨自由动作验证——客户端 `T.pushClip` 返回 `animate`，`ParamAngleZ` 与 `ParamAngleY` 基线 0→峰值 17.79199981689453（458ms）→末值 0（1167ms），`ParamEyeLOpen` 基线 1→最低 0.15000000596046448（210ms）→末值 1（1167ms），44 采样；动作前/峰值截图 sha256 不同（55215→55504 bytes，changed=true）。边界：仅客户端 T.pushClip 三轨播放，不含服务端 LLM 端到端/抬手等其他样例/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §28。
- 第二十九轮增量：真实 Chrome 第二固定表外三轨样例（歪头+抬手+手部）通过——`T.pushClip` 返回 `animate`；`ParamAngleZ` 峰值 17.665199（504ms）、`ParamArmRA` 48（371ms）、`ParamHandR` 54（426ms），末次 1271ms 三参数回到 0，48 采样；截图 55261→55244 bytes 且 sha256 不同（changed=true）；仅客户端播放，不含服务端 LLM 端到端/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §29。
- 第三十轮增量：真实 Chrome 第三个固定表外客户端四轨样例“从左侧探头招手”通过——`T.pushClip` 返回 `animate`；`ParamAngleX` 峰值 18（421ms）、`ParamAngleZ` 峰值 17.6147995（502ms）、`ParamArmRA` 48（370ms）、`ParamHandR` 54（421ms），末次 1262ms 全部回到 0，48 采样；截图 55272→55470 bytes 且 sha256 不同（changed=true）；仅客户端播放，不含服务端 LLM 端到端/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §30。
- 第三十一轮增量：真实 Chrome P1 camera/stage 混合轨道验证——`T.pushClip` 返回 `animate`；同一 clip 中 `zoom` 1→1.18（588ms）、`cam.x` 0→0.18（854ms）、`stage.x` 起点附近最小 -0.795533、末段最大 0.938628（1404ms）、`stage.scale` 0.95→1.05（505ms）、`ParamAngleZ` 峰值 7.327（377ms）末值 0；末次 1481ms camera/stage 保持最终态，截图 55198→58922 bytes 且 sha256 不同（changed=true）；仅客户端播放，不含 reset 复位/SSE 延迟/服务端 LLM 端到端/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §31。
- 第三十二轮增量：真实 Chrome camera/stage reset 复位验证——最终态 `zoom=1.18, cam.x=0.18, stage.x=0.8711907540137251, scale=1.05`，`T.command(m,{op:'reset'})` 返回 `reset`，160ms 后回到 `zoom=1,x=0,y=0,px=0,py=0,ps=1`，`clipsLeft=0`；截图 49908→55641 bytes 且 sha256 不同（changed=true）。仅客户端播放，不含 SSE 延迟/服务端 LLM 端到端/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §32。
- 第三十三轮增量：真实 Chrome SSE avatar/phase 应用延迟实测——EventSource 连接 `connected=true,sid=sess-verify,esReady=1`，5 次 `/test/sse` POST 全部 HTTP 200，延迟 7/2/2/2/2ms（min 2,max 7,avg 3，allUnder100=true），相位 thinking/speaking 交替应用，末态 phase=thinking；仅同机 localhost 正常路径 5 条样本，不含 WAN/断线重连/多标签/真实 DSH 宿主 eventBus 端到端。详见 IMPLEMENTATION-AUDIT §33。
- 第三十四轮增量：真实 Chrome 新 clip 抢占旧 camera/stage 轨验证——旧 clip A（priority 2，zoom→1.18、stage.x→-0.2）运行 420ms 时 `zoom=1.047441, stage.x=-0.60481`；推入新 clip B（priority 3，zoom→1.5、stage.x→0.5）后 `retA/retB=animate`，810ms 达 `zoom=1.4980625, stage.x=0.4980625`，末次 1571ms 活跃 clips=[] 且保持新目标附近，未残留旧 A 目标值；60 采样，截图 55226→58220 bytes 且 sha256 不同（changed=true）。仅客户端抢占，不含服务端 LLM 端到端/真实 DSH 宿主。详见 IMPLEMENTATION-AUDIT §34。
- 第三十五轮增量：最终全量验证——插件 `node --test tests/` 1120 tests / 1119 pass / 1 skipped / 0 fail（exit 0）；插件根 `node --test` 1281 / 1280 pass / 1 skipped / 0 fail（exit 0）；`node build.mjs` exit 0（built lib/）；`git diff --check` exit 0；文档链接 DESIGN-INDEX 212 条、P7 运维手册 3 条 missing=0；vault check PASS（checked=6）。finish 仍仅 gate34 顺序死锁。详见 IMPLEMENTATION-AUDIT §35。

## 8. 2026-12-19 全量审计整改（E1–E16 最终落地）

- 来源：[audit-remediation-plan-2026-12-19.md](audit-remediation-plan-2026-12-19.md)（E1–E16）；实现与死码清理进入当前源码，逐项账本见 [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36，最终验收/残余风险见整改登记 §5 与 [ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md) 文末修订。
- 状态要点：exposure 默认切回 `registry/strict`（M0/M1/M2/M4 落地；E2 per-agent 生命周期、E3 正式 llm/stream 钩子、E6 11 个 renderers + 静态 lint、E12/E13 补偿与审计、E14 status 计数、E15 死码清理完成）；Live2D E7 animate 入口计数、E8 共享纯 clip mixer（loop/steal/fade/restore/TTL/seen 裁剪）、E16 杂项完成，flags 仍默认关闭；E9 session-state 显式 primary 单主、E10 服务端声纹核验/AbortSignal/简报置位、E11 delegations 有界并发+总预算、E4 voice env Key 完成；E5 gate/lifeviz CORS 修复完成。
- 验证（docs-fixer 实跑）：插件 `npm test`（显式 110 文件）→ **1317 tests / 1316 pass / 0 fail / 1 skipped（exit 0，duration_ms 10193.043）**；Python gate 30 tests OK、lifeviz CORS 10 tests OK；t3 全量 Python 591 OK、tests_py 35 OK。已知一次并行负载下 events-sse 20ms 心跳计时 flaky（单跑 8/8、重跑 green），见审计 §36.3。
- 残余收口（2026-12-20，详见 audit-remediation-plan §5.5）：真实 DSH 宿主 ToolsService/restrict 与 llm/stream waterfall 已实测；真实 Chrome + Live2D 模型渲染与像素变化已验证（changedPixels=168334，glErr=0）；侧车 matched 标签显式 `is_owner`；delegations 原子持久化；旧状态自动迁移；`audio/capture.js`+`barge.js` 已删并迁移测试到真实 client 切片；SSE 心跳测试改为有界轮询。最终验证：JS **1320 tests / 1319 pass / 0 fail / 1 skipped**，Python **591 OK**、tests_py **35 OK**，`node build.mjs` 后 src/lib 86:86 同步。仍保留非代码边界：真人声纹准确率未校准、既有唤醒词语义、真实 Electron GUI 全页人工点验。
