> **文档状态：canonical（当前有效规范/裁定）** · 导航见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

# ADR 0002 · 设计文档状态与 canonical 地图

- 日期：2026-12-19
- 状态：已采纳（本次文档状态与导航收敛裁定）
- 相关：[DESIGN-INDEX.md](../DESIGN-INDEX.md)、[ADR 0001 · F-11 冻结字段](0001-f11-state-producers.md)、[README.md](../../README.md)

## 背景

收敛前 `docs/` 下共有 177 份 Markdown，混有现行设计、被后续版本取代的旧稿、调研、独立审查/验收报告、历史审计和验证记录。存在三类问题：

1. 同一主题有多份“定稿/v3/v4/追加迭代”，读者难以判断哪一份对当前有效；
2. 部分文档顶部的起草状态（如“设计待批准”“仅设计，未实现”）没有随实现/验收更新，另一些旧设计没有状态行；
3. 没有唯一导航把全量文档、适用范围、取代链、实现状态与验证入口放在一起。

本 ADR 只做文档状态与导航裁定，不改写任何历史正文、数字与结论，不修改代码、构建产物或运行数据。

## 决定

### 1. 唯一导航与状态枚举

`docs/DESIGN-INDEX.md` 是唯一设计文档导航，覆盖 `docs/` 下所有不同的 Markdown 文件（包括本 ADR；不含验证/预览图片）。每份文档只使用以下五种状态之一：

| 状态 | 含义 | 是否当前规范 | 使用规则 |
| --- | --- | --- | --- |
| `canonical` | 当前有效设计、规范、契约、ADR 或现行操作/元规范 | 是，但仅在索引写明的适用范围内 | 同一范围只能有一个主 canonical；配套契约和不同范围的分层 canonical 在索引明确标注 |
| `superseded` | 已被更新的设计/文档取代 | 否 | 保留为过程稿/证据，顶部指向取代链与 `DESIGN-INDEX.md` |
| `historical` | 历史证据、旧版本说明、历史审计或验证记录 | 否 | 只证明当时事实，不代表当前实现或当前测试通过；建议不自动成为必做需求 |
| `research` | 调研、方案调研或外部对照 | 否 | 建议不自动成为必做需求；只有被 canonical 规范/独立验收采纳后才进入必做范围 |
| `review` | 独立审查、验收、复核或实施台账 | 否 | 记录审查当时结论与证据；最终以最新有效复核/独立验收为准，不替代规范 |

补充规则：

- 文档状态与实现状态分开：`canonical` 设计稿仍可能处于实施中；实现是否完成看索引“实现状态”、实施台账与独立验收。
- 位于 `research/` 的 [通话分支设计 v4](../research/2026-12-18-visible-call-branches-design.md) 与 [M7 改进设计基线](../research/2026-12-18-m7-improvements-design.md) 是明确指定的 **canonical 例外**；其余 `research/**` 全部为 `research`。
- `docs/review/**` 全部为 `review`；`verify-g-*`、`verify-web-all`、`audit-*` 等验证/审计记录全部为 `historical`。
- `docs/agents/*`、ADR 0001/0002 作为现行元规范/决策记录为 `canonical`；`deploy-new-machine.md` 及仍被 README 使用的开源参考栈操作文档在其各自范围内为 `canonical`，不构成架构设计的主 canonical。

### 2. 主题 canonical 地图与取代链

| 主题 | 当前 canonical（范围） | 取代链 / 非规范归口 |
| --- | --- | --- |
| 总体架构与模块/数据流 | [architecture.md](../architecture.md)：通用 AI 伴侣框架/旧参考栈的总览与数据流；[design-v3-research-driven-2026-12-17.md](../design-v3-research-driven-2026-12-17.md)：v3 增补基线，只对 17 条增量中未被 v4 覆盖的部分作当前有效裁定 | [design-optimal-architecture-2026-12-16.md](../design-optimal-architecture-2026-12-16.md) → [design-final-architecture-2026-12-16.md](../design-final-architecture-2026-12-16.md) → design-v3。`architecture.md` 中的旧端口/旧 Web 栈/“视频通话（预留）”不是 DSH 插件当前架构全图；DSH 插件主形态与 v4 以 v3 增补和 v4 文档为准 |
| 实时通话、可见分支、全双工 | [research/2026-12-18-visible-call-branches-design.md](../research/2026-12-18-visible-call-branches-design.md)（v4 通话分支协议 canonical，住 research）；[design-detached-call-control-2026-12-18.md](../design-detached-call-control-2026-12-18.md)（通话全局控制面 canonical）；[research/2026-12-18-m7-improvements-design.md](../research/2026-12-18-m7-improvements-design.md)（仅 M7 三项 canonical） | v4 取代 v3 的“普通 fork 后 detach 成未分组临时会话”载体与半双工/旧双前端通话假设。`research/2026-12-17-system-refactor.md` 为 v4 重构**调研/方案**（research），其实施由 [review/v4-progress.md](../review/v4-progress.md) 与 v4 代码/审查验证；`research/2026-12-18-full-duplex-interjection-solution.md` 等全双工调研/技术解法为 research，M7 已实现部分归口到 M7 canonical |
| 社交档案与关系网 | [design-social-profiles-and-network-2026-12-18.md](../design-social-profiles-and-network-2026-12-18.md) 为主 canonical；[design-social-implementation-contract-2026-12-18.md](../design-social-implementation-contract-2026-12-18.md) 与 [design-social-wiring-contract-2026-12-18.md](../design-social-wiring-contract-2026-12-18.md) 是 **canonical 配套契约，隶属社交主题 canonical**，不算第二个主 canonical | 独立设计符合性评审最终通过；独立全场景验收最终 PASS（0 FAIL）；接线验收最终 PASS。两轮验收与三轮评审报告作为 `review` 证据保留 |
| Live2D | [design-live2d-camera-2026-12-19.md](../design-live2d-camera-2026-12-19.md)：已实现基线 `79c7201` 的相机/站位/表演 canonical；[design-live2d-free-motion-2026-12-19.md](../design-live2d-free-motion-2026-12-19.md)：自由动作与主动表演 canonical 设计稿 v1 | camera 验收见其 §6 与插件 README（`dsh-plugin/lysmor-companion/README.md`）2026-12-19 追加/审计修正节。free-motion 当前实施中，最终状态以 `docs/IMPLEMENTATION-AUDIT.md` 为准（该文件截至本次收敛尚未生成，见下节） |
| 工具与注入规则唯一源 | [design-single-source-exposure-2026-12-19.md](../design-single-source-exposure-2026-12-19.md)：canonical 设计稿，实施中 | 最终实施状态以 `docs/IMPLEMENTATION-AUDIT.md` 为准（当前缺失）。设计内现状盘点与外部调研是设计依据，不是独立规范 |
| 界面 | [ui-design.md](../ui-design.md)：**仅**通用/旧 Web 参考界面的页面结构与只读/口令门禁原则 | 不描述也不约束当前 DSH 插件界面；插件界面以 camera、社交、通话控制面、free-motion/exposure（实施中）等最新设计与插件源码为准。旧 `dsh-native-conversation-redesign`、`dsh-plugin-integration-design` 已 superseded，不恢复旧六页签/旧聊天入口 |
| 状态所有权 | [state-ownership.md](../state-ownership.md)：单一 writer/单次 feedback 与 owner 矩阵；[ADR 0001](0001-f11-state-producers.md)：F-11 无生产者登记，不补造数值 | `代谢与反射弧-v0.8.9.md` 的所有权原则由 state-ownership 收回，标 superseded。state-ownership 中“当前未接线”等实现快照不作为现状断言，实际接线与字段口径以 ADR 0001、`state_producers.py` 和当前代码/测试为准 |
| 部署、配置与参考接入 | [deploy-new-machine.md](../deploy-new-machine.md)：当前新机部署指南（DSH 插件为主、旧参考栈可选）；[setup-checklist.md](../setup-checklist.md)、[login-checklist.md](../login-checklist.md)、[model-requirements.md](../model-requirements.md)、[REFERENCE-INTEGRATION.md](../REFERENCE-INTEGRATION.md)：仅作为开源旧参考栈的现行操作/接入指南 | `便携全功能运行包-0.9.0`、`桌面全功能运行包-0.9.1`、`桌面门禁-0.9.2/0.9.3/0.9.4` 与 `清污交接-20261210` 均为 historical，不是当前部署规范；其顶部指向 DESIGN-INDEX/当前部署指南 |
| 仓库元规范与决策记录 | [docs/agents/domain.md](../agents/domain.md)、[issue-tracker.md](../agents/issue-tracker.md)、[triage-labels.md](../agents/triage-labels.md)、[ADR 0001](0001-f11-state-producers.md)、本 ADR | 仅约束仓库协作/文档消费与对应决策，不是产品架构 canonical |

### 3. 冲突如何收敛

1. **v2/v3 与 v4 的边界**：v2 过程稿 → v2 定稿 → v3 增补是历史取代链；v3 仅保留 17 条增量中未被 v4 覆盖的裁定。v3 中涉及通话载体/分支、全双工、实时链路、旧视频页/双前端与 v4 系统重构的落点已被 v4 设计、M0–M7 实施与独立审查覆盖，不再作为当前落点依据；v4 内部由通话分支 v4 + 全局控制面 + M7 基线 + `v4-progress` 实施台账/独立审查共同界定。
2. **旧 Web 界面与 DSH 插件形态**：`ui-design.md` 是通用/旧参考 Web 界面结构，保留为范围内的 canonical；它的一页一功能、只读面板、口令门禁原则仍适用，但其聊天/视频/3D 房间等旧页面描述不约束当前插件。插件 UI/交互以最新插件设计与代码为准，旧 `dsh-plugin-integration-design` 与 `dsh-native-conversation-redesign` 标 superseded，旧缺口盘点 `dsh-plugin-gap-analysis` 为 historical。
3. **调研建议不是必做需求**：`docs/research/**`（除两份研究目录内的 canonical 特例外）、`research-c-emotion-proactive.md`、`research-external-comparison-2026-12-17.md` 均为 research。调研里的 P0/P1/P2、候选机制、外部对照均为建议/证据，不自动成为必做需求；只有进入 canonical 设计/契约，或被明确采纳并验收，才成为实施/验收范围。`system-refactor.md` 是 v4 重构方案/调研，其 M0–M5 的执行证据在 `review/v4-progress.md` 与独立 review，不把它伪装成 canonical 规范。
4. **起草状态与正式状态冲突**：社交主设计顶部“设计待批准（2026-12-18）”是起草时记录；后续独立设计符合性评审最终通过、社交独立全场景验收最终 PASS、接线验收最终 PASS。本次按任务收敛裁定其为社交主 canonical，同时保留原句不改，并在索引写明实现/验收状态。本次没有发现可引用的人工签批文件，不补造人工签批记录。
5. **“仅设计，未实现/实施中”边界**：free-motion 原文“仅设计，未实现”和 exposure 原文“调研+设计稿（未实现）”是各自定稿时状态，保留不改；本次索引按任务口径标为 canonical 设计稿且实施中，最终实施状态只能由 `docs/IMPLEMENTATION-AUDIT.md` 给出。该文件目前不存在，属于待补齐的验收入口，不据此宣称实现已完成。
6. **台账/复核的追加式历史**：`review/v4-progress.md` 与部分返工复核采用追加记录，早期“未开始/进行中/首审不通过”是当时快照，后续追加了关账、修复与最终复核。索引的实现状态取最终有效条目；`v4-progress` 仍为 `review`，不提升为 canonical 规范。
7. **历史保留**：不删除、不改写任何历史/调研/审查文档正文、数字、结论或图片；只在文件最前或标题行后加状态 banner 与导航指针。被取代/历史文档仍可追溯。

### 4. 发现的矛盾、漂移与缺口（供作者后续收敛）

本次只记录，不修历史正文：

1. **根 README 自我矛盾**：`README.md:1-3` 写“参考实现，已停止维护”，但同文件第 94-98 行称 DSH 插件是唯一形态落点且旧桌宠/Electron/OBS 已移除，第 102-119 行仍保留 OBS 叠加，自第 230 行起的“桌面 Lysmor（实验性）”整节又保留 `desktop/` 运行/打包说明。且活跃说明在插件 README（`dsh-plugin/lysmor-companion/README.md`），根 README 只有 2026-12-19 三份设计的入口行，没有其“2026-12-19 追加”验收节；camera 的验收应在索引指向插件 README，避免读者误以为根 README 有该节。
2. **社交主设计状态行过期**：`design-social-profiles-and-network-2026-12-18.md` 的原有状态行（新增 banner 之后现为第 4 行）仍写“设计待批准”，与后续 PASS 验收/评审并存；建议作者在保留历史原文的前提下明确批准/验收记录出处。
3. **自由动作/唯一源设计的最终审计入口缺失**：两份设计均指向 `docs/IMPLEMENTATION-AUDIT.md`，该文件当前不存在；且其正文仍是定稿时“未实现/未落地”描述，与当前任务分支“实施中”需要明确衔接，否则实施完成度无法被独立核对。
4. **F-11 数字口径漂移**：`f11-field-audit-2026-12-16.md` 写 166 字段 / 17 有写入者 / 149 无赋值点；`adr/0001-f11-state-producers.md` 写 18 有写入者 / 148 无生产者；`open-items-2026-12-16.md` 又记录重启后 `declared_no_producer=147`。可能是统计时点/口径变化，但文档未解释差异，建议补口径说明，避免把历史审计数字当当前实现数。
5. **全双工方案文的旧非目标段与 M7 冲突**：`research/2026-12-18-full-duplex-interjection-solution.md` 顶部已声明 M7 三项已落地/覆盖，闭包审计 `2026-12-18-closure-audit.md` L-4 仍指出早期段落写“barge 门未做、speakMaxChars 后续非目标”；旧段与新附录并存，建议作者加指针或统一为非规范历史段。
6. **接线设计符合性评审首段与最终结论不一致**：`review/2026-12-18-social-wiring-design-conformance-review.md` 开头是首轮“需修复（不通过；阻塞验收）”，后续追加 R2/R3 复审与最终通过；最终验收报告为 PASS。索引/读者应以最终复审/验收为准，建议首段标注“首轮历史结论”。
7. **`v4-progress` 早期表格滞后**：文件前部仍有“M2–M5（未开始）”等当时快照，后部追加了全部关账/M7/收口；这是追加台账的阅读陷阱，建议顶部加“以文末最新追加条目为准”。
8. **`architecture.md` 范围误导风险**：它把视频通话写为“预留”，模块/端口是旧参考栈示例，而 README 又把 DSH 插件放在活跃位置；本次已在索引限定其范围为通用参考框架概述。若希望它真正成为当前总体架构 overview，需另补 DSH 插件/v4 当前架构映射，而不能让读者以为旧栈就是当前主形态。

## 后果

- 读者从 [DESIGN-INDEX.md](../DESIGN-INDEX.md) 按主题找到唯一 canonical 与验证入口；从旧文档顶部可回到索引。
- 新增文档必须同时登记到 `DESIGN-INDEX.md` 并选择一个状态枚举；成为 canonical 必须说明范围、取代链/配套关系、实现状态与验证入口。修改 canonical 归属或状态冲突时更新本 ADR 或在 `docs/adr/` 追加新 ADR。
- 历史文档不删除、不改写；调研建议继续作为输入，不因被索引为 `research` 自动升级为必做需求。
