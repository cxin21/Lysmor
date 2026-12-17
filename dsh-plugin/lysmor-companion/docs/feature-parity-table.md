# Lysmor × DSH 功能覆盖矩阵（R3 · 2026-12-15）

> **当前口径（R3，取代旧「19 页签/iframe」描述）。** 旧版 F-001..F-018 原文保留在文末附录，仅作历史证据，不再代表现状。
>
> 三条硬约束：① **DSH 是大脑**：对话、思考、会话历史全部在 DSH 会话内，插件不自建输入框、不镜像/不伪造聊天记录；鱼脑（8791）是后台的状态/记忆/身份辅助源，lysmor_send 只是**可选辅助**，不是每句必走。② **全原生 UI**：9 个模块全部原生 React + 原生 SVG/Canvas 绘制，**0 个 iframe、0 个原页面内嵌**。③ **不造假**：空数据如实空态并给出源路径/端口；外部依赖缺失列为阻塞。

## 1. 服务与数据资产盘点（2026-12-15 实测全部 UP）

| 服务 | 端口 | 核心入口/接口（实测） | 数据来源 | 插件模块 | 状态 |
|---|---|---|---|---|---|
| gallery 画廊 | 8002 | /api/doodles、/art/ | code/art、四级画廊目录 | 创作 Gallery | 200；0 张简笔画=真实空态 |
| video 视频/声纹/陪玩/笔记 | 8003 | /ws、/api/voice、/api/look、/api/her-notes、/api/companion/*、/api/settings、/api/pet-line | code/video + likememory | 相伴 Companion、创作（笔记） | 200；WS 经插件同源 WS 代理 |
| lifeviz 生命面板 | 8005 | /api/state（100+ 字段）、/live2d/* | 生命状态服务 | 生命 Life | 200；Live2D 模型 404=阻塞 |
| brainviz 记忆星图 | 8006 | /api/stats、/api/recent、/api/graph、/api/decay、/api/search、/api/node | livingmemory.db | 心迹 Memory | 200；nodes/edges/atoms=0=真实空态 |
| houseviz 大平层 | 8007 | /api/house、/plan.json、/bg/、/static/ | 房间状态 + 样本布局 | 居所 Home | 200；样本布局与 her_room 不一致已如实提示 |
| hub 聚合 | 8009 | /api/status、/api/she、/api/ops、/api/permissions、/api/runtime/*、/api/camera_source | 各服务聚合 | 此刻 Now、系统 System | 200；/api/she 返回「she_state 未生成」 |
| hands 她的手 | 8010 | /health、/hand、/actions、/windows、/running、/volume | 本机物理操作白名单 | 系统 System（**只读**） | 200；写操作不入工具面/不提供写按钮 |
| fish 鱼脑 | 8791 | /api/health、/api/send(NDJSON)、/api/push、/api/today-summary、/api/proactive-status、/api/system-alert、/api/screen、/api/doodles、/api/draw | runtime/fish_runtime、data/state/persona、standalone_chat.db | 此刻/会话/人格/系统 | 200；draw 依赖 make_art.py/ComfyUI=阻塞 |
| 8001 网页聊天 | 8001 | 旧 Web 聊天页 | 被 DSH 会话取代 | —（不纳入插件） | 未启；DSH 是唯一对话载体 |
| 8004 手机麦克风 HTTPS | 8004 | TLS 网关 | — | —（阻塞） | 缺证书未启动 |

## 2. 插件 9 模块（全原生）与旧 19 页签映射

| 旧页签 | 新模块 | 新形态（原生） | 关键数据/动作 | 缺失/说明 |
|---|---|---|---|---|
| overview | 此刻 now | 此刻总览 + 今日摘要 + 服务体温 + 最近只读对话参考 + 主动消息 + 最近笔记 | 8009 her、8005、8791 today/push/alert、8003 companion/state、8002/8003... | 8009 /api/she 空=真实空态 |
| life | 生命 life | 原生曲线/环/轴/HPA Canvas、100+ 字段表、Live2D 阻塞壳 | 8005 /api/state | Live2D 素材 404=阻塞 |
| memory | 心迹 memory | 原生 SVG 星系/脑区/遗忘曲线/清晰度/检索/节点详情 | 8006 stats/recent/graph/decay/search/node + livingmemory.db | 0 节点不画假星图；15 条文档/遗忘曲线真实 |
| house | 居所 home | 原生 2D SVG + 3D 等距 Canvas 房间/家具/门窗/光照/事件 | 8007 /api/house、plan.json | 样本布局标注；头像/窗外图 404 已改文字空态 |
| gallery | 创作 gallery | 画廊列表/原图/简笔画 pair/笔记读写/出画尝试 | 四级画廊目录、8002 /api/doodles、8003 /api/her-notes、8791 /api/draw | 0 画作、0 简笔画真实空态；出画阻塞 |
| config | 系统 system | 服务矩阵 + 配置表单（动态 meta sections）+ 保存/回读 + Hub ops/权限 + hands 只读 + fish 状态 + 路径 | /config、/config/restore-fish、8009 /api/status|ops|permissions、8010 /hand|actions、8791 health/alert/proactive/today | 模型/桥接/观察面板端口/主动轮询真实可改 |
| live2d | 生命（Live2D 壳） | 探测 /live2d/companion/model3.json 与 /live2d/lib/，无素材时明确阻塞 | 8005 | 模型/moc3 版权素材缺失 |
| room3d | 居所 home | 原生 Canvas 等距投影（不加载 three.js） | 8007 /api/house + plan | 视觉近似非 three.js 原版 |
| room2d | 居所 home | 原生 2D Canvas 等距俯视 | 同上 | 只读观看 |
| brainmap | 心迹 memory | 原生星系 Canvas/SVG + 节点详情 + 搜索高亮 | 8006 | 空图谱时如实空态 |
| gallerypage | 创作 gallery | 原生简笔画/画作/lightbox | 8002 + 画廊目录 | 0 张 |
| hub | 此刻 now / 系统 system | Hub 状态、服务矩阵、ops、权限、运行时只读；不再 iframe 内嵌 Hub 页面 | 8009 | 不内嵌 8009 UI |
| she | 此刻 now | 她此刻（8009 her / 8003 she-state 真实字段） | 8009/8003 | she_state 未生成如实提示 |
| video | 相伴 companion + 悬浮视频窗 | 原生视频舞台（同源 WS 代理、麦克风录音→/api/voice、摄像头抓帧→/api/look、字幕/状态）已在相伴面板与「她」弹窗的悬浮视频窗（点即开）双入口 | 8003 /ws /api/voice /api/look /api/settings /api/presence | Live2D 素材阻塞；摄像头/麦克风权限由浏览器授予 |
| notes | 创作 gallery | 原生列表 + 代笔 textarea（POST /api/her-notes tag=manual） | 8003 /api/her-notes | 当前 0 条 |
| playalong | 已下架 | 桌宠模块删除后无落点；不再提供开始/停止/紧急停按钮，仅保留状态只读展示 | 8003 /api/companion/*、/api/pet-line、/api/pet-touch、/api/pet-say、/api/companion/flush | 桌面 overlay/屏幕读写的实际陪玩在 DSH 不可复制 |
| pet | 相伴 companion | 原生 SVG Coo 形象 + 装扮表单（palette/head/side/glasses/neck/scale）+ 保存/重置 | 9455 /api/skin /api/looks /api/figures /api/prefs | palette=deepseek 不在 coo.js 12 色板，UI 如实警告 |
| obs | 相伴 companion | OBS 地址与机制边界说明 + overlay 状态 | 9455 /obs-pet.html | Electron 透明置顶窗/OBS 浏览器源本身在 DSH 内不可复制 |
| dress | 相伴 companion | 原生形象装扮（同 pet） | 9455 /api/skin/looks/prefs | 不内嵌 dress.html |

## 3. 全量功能清单（按能力，含非 UI/系统能力）

| 能力 | 原生路径（代码/端点） | 插件形态 | 覆盖/结论 |
|---|---|---|---|
| DSH 会话内对话/思考 | DSH session（宿主）；插件不改宿主 | 会话模块列出/新建/打开 DSH 会话；不建输入框、不转外部 | 通过；真实会话 TOOL EVENTS 0 由她本人回应 |
| 人格/身份注入 | fish 五身份文件（identity/anchor/traits/beliefs/origins）经 persona.js + section.js L1 稳定前缀 | 系统提示词 section + 每步 volatile；lysmor_persona 只读工具；/studio?view=persona（原 /persona 路由已删，逐字别名且零消费者） | 2320/2320 注入通过；真实会话已验 |
| 设备/工具 | 13 个 lysmor_* 工具（send/health/push/doodles/rational_mode/today/proactive/alert/screen/draw/state/memory/persona） | 工具注册（lysmor_send 为可选辅助） | 真会话调用已验 |
| 绑定与绝对理智 | /lysmor、/rational；session-state.json | 输入坞按钮 + 命令 + /rational 路由 | 真会话/真点击已验 |
| 生命 12 组面板（pulse/hunger/water/anger/homeo/cycle/token/digest/milieu/sick/axes/endo3d） | 8005 /api/state + 100+ 字段 | 9 模块中的 life：全部原生重画（曲线/环/轴/HPA） | 通过；token_balance=null 等如实空态 |
| 记忆系统 | livingmemory.db documents 15 条；图谱 0；遗忘模型 | 心迹：最近/图谱空态/脑区 0/遗忘曲线 15/decay 表/搜索/节点 | 通过；图谱 0 为真实空态 |
| 大平层 2D/3D | 8007 /api/house、plan.json、/2d、/3d | 居所原生 Canvas；家具/房间/事件中文化 | 通过；样本布局/头像/窗外图缺口如实标注 |
| 画廊/简笔画/出画 | 8002 /api/doodles；8791 /api/draw；make_art.py/ComfyUI | 创作画廊、出画按钮（阻塞态） | 空态真实；出画因外部缺失阻塞 |
| 视频通话/视觉/语音 | 8003 /ws、/api/voice、/api/look、/api/presence、/api/settings | 相伴原生视频面板（WS 代理+录音+抓帧+字幕） | 已实现并验证 WS 连接；Live2D/麦克风需用户授权 |
| 陪玩/桌宠/换装 | 8003 companion、9455 skin/looks/prefs；Electron 桌宠 | 原生 SVG 形象 + 装扮 + 陪玩控制 | 网页部分通过；Electron/OBS/语音唤醒不可复制 |
| 她的笔记 | 8003 /api/her-notes（code/state 或 data/state her_notes.jsonl） | 创作笔记原生读写 | 通过；0 条真实空态 |
| 她的此刻/Hub | 8009 status/she/ops/permissions/runtime；8003 state | 此刻 + 系统原生卡片 | 通过；/api/she 空 |
| 主动性/提醒/推送 | 8791 /api/proactive-status、/api/push、/api/system-alert | 此刻/系统展示 + 6s 推送轮询 | 通过；state_stale（无 life_state writer）为已知边界 |
| 今日摘要/屏幕 | 8791 /api/today-summary、/api/screen | 此刻/系统只读 | 通过；screen 当前空 |
| 画图 | 8791 /api/draw → make_art.py/ComfyUI 8188 | 系统/创作展示阻塞原因 | 阻塞（外部未装） |
| 她的手 | 8010 /hand /actions /windows /volume /stop /resume | 系统只读状态；**不注册写工具/不提供写按钮** | 只读通过；写操作边界见机制 |
| 配置/模型代理 | /config、/config/restore-fish，写鱼脑 llm_config.json、/llm/v1/chat/completions | 系统配置表单 + 保存/回读；OpenAI 兼容代理 | 通过；多宿主会互改端口，单宿主约束 |
| 服务管理 | services.ps1；9 服务 | 系统服务矩阵（只探不杀） | 9/9 UP |
| 备份/迁移/一键配置/桌面门禁 | fishpack.py、fish_migrate、setup 8090、desktop 壳 | 不进插件工具面；保留原机制 | 现状保留（确认制/桌面壳生命周期） |
| 8004 手机麦克风 | HTTPS/TLS | 无 | 缺证书阻塞 |

## 4. 与旧报告的差异（本轮独立核实）

- 旧文档写「19 页签（6 数据 + 13 原生若 iframe）」已过时：R3 为 **9 个全原生模块**，tabs-contract 测试断言 0 iframe/0 原页面文件名（figure-frame.html、dress.html、pet.html 只允许 OBS 说明文本中的 1 处 URL）。
- 旧文档「六个宿主页签」「217/218」「召回 216/218」等口径以本轮实测为准：单测 33/33、注入 2320/2320、召回见 plugin-verification-report.md R3 节。
- 旧设计集成 INT-009「iframe 嵌入五面板」与用户 R3 硬要求冲突，**已作废**（详见设计项目同步记录）。
- 旧设计 INT-001「一切对话经鱼脑桥」与 m03061 冲突，改为「DSH 是大脑，鱼脑后台辅助」；插件不写第二份人格/记忆/状态。
- 文档冲突单列：INT-001/INT-009 与现行实现不一致，以本条与源码为准；旧 F-001..F-018 中 iframe 相关验证证据保留在附录，仅作历史。

## 5. 阻塞/未验证/待决策（详见报告）

1. Live2D 模型素材（model3.json/*.moc3）缺失（版权）→ 生命页只显示阻塞说明；8005 /live2d/lib/ 可加载。
2. 8004 手机麦克风 HTTPS 缺 TLS 证书未启动。
3. ComfyUI 未安装 + make_art.py 缺失 → 出画阻塞。
4. 记忆图谱 nodes/edges/atoms=0（真实空态）；画廊 0 张、简笔画 0 组；她的笔记 0 条。
5. 8007 her.room=her_room 不在示例 plan 房间表；/static/avatar.png、/bg/*.jpg 404 → 如实提示、不伪造。
6. 9455 /api/skin palette=deepseek 不在 coo.js 12 色板（运行数据不一致）。
7. 主动性 live=true 但 state_stale（无 life_state writer，metabolism_budget 未接线）。
8. 桌宠 Electron 透明置顶窗、OBS overlay、语音唤醒、hands 写操作在 DSH 插件机制内不可复制（机制证据见报告）。
9. 多宿主并行会互改 fish llm_config.json api_base（当前单宿主约束）。

---

## 附录：历史 F-001..F-018（R2 口径，保留原文，已过时）

# 18 项功能映射对照表（F-001..F-018 全覆盖零降级）

> 依据 m03023 目标：插件化必须完整包含且真实可用原项目所有功能，禁止降级。验收基线=仓库功能×本机实况交集（QA-004）。

| 卡 | 功能 | 原生路径（文件:行号） | 插件实现位置 | 验证证据 |
|---|---|---|---|---|
| F-001 | 聊天对话 | 鱼脑 /api/send（standalone_webchat.py:1010-1159，NDJSON t/img/voice/done） | 插件 /api/lysmor/send 流式路由 + lysmor_send 工具透传 | 桥探针 D4 帧序 t,t,done / D5 拼接；QA-014 双端对照待活体 |
| F-002 | 主动性问候 | 鱼脑 _proactive_loop（standalone_webchat.py:441-500）（九级拒绝链+30s 循环） | 鱼脑循环零改动（唯一事实源）+ 插件通知桥 6s 轮询 /api/push | P3 探针 A2/A4/A5 心跳与判死翻转；D8/D9 push 游标 |
| F-003 | 语音唤醒与贴图 | voice_loop.py:36 env 化 LYSMOR_HER_API 默认 8001 不变 | 零改动保留（进程内循环不开端口） | py_compile OK + grep 默认值不变 |
| F-004 | 生命面板 | lifeviz 8005 只读 | INT-009 iframe（Phase 2 UI 卡）；页面入口卡已有 | D2 三态灯；iframe 渲染待活体（B3） |
| F-005 | 记忆星图 | brainviz 8006 FTS5 三通道 | INT-009 + S-001 快照（scoped section） | D11 快照含三态灯+今日轮次 |
| F-006 | 大平层 | houseviz 8007 2D/3D | INT-009 只读边界（3D 写回按现状记录） | B3 待活体 |
| F-007 | 画廊 | gallery 8002 已收敛 127.0.0.1 | INT-009 + 页面入口链接 | B3 待活体 |
| F-008 | 控制台 | desktop services 状态页（console 服务不存在） | v0.3 侧栏页桥接状态卡代偿 | mock ⑤ section 契约 + panel 路由空缓存 red |
| F-009 | 记忆系统 | 鱼脑 HybridMemoryProvider FTS5 三通道+衰减归档 | 鱼脑唯一事实源零改动；S-001 今日摘要（P5 /api/today-summary） | P3 A6/A7 过滤验证；D3 透传 |
| F-010 | persona 身份 | 五身份文件 fishpack.py:24-28 | 鱼脑唯一事实源；S-001 只读快照 | D11 快照渲染 |
| F-011 | 旧数据迁移 | fish_migrate 只读预览→确认→commit | 不进插件工具面（四层确认制保留） | 现状记录 |
| F-012 | 桌宠与换装 | Electron 壳 PET_ROOT 硬编码仓外（本机死功能） | INT-003 Phase 3 收编（验收基线=本机实况交集） | B8 计划；本机本来就缺=不算插件降级 |
| F-013 | 视觉理解与语音 | vision qwen3-vl 8b→4b 降级；edge-tts→piper | INT-007 鱼脑 _voice(788)/_sticker 帧序透传 | 帧序变体 D 系列；编译 OK |
| F-014 | 简笔画 | /api/doodles 957+ /api/draw POST | T-004 lysmor-doodles 工具 | 真脑联测 L5 doodles [] |
| F-015 | 她的手 | hands 8010 白名单+禁区+急停 fail-closed | 不进工具面（写操作面）；INT-006 | 现状记录（本机未装硬件） |
| F-016 | 一键配置 | setup 8090 十端点+configure.apply_config | 零改动（check_setup 第四处已归一 0324ac5） | 现状记录 |
| F-017 | 进程监督与备份 | supervisor 8898 + fishpack scrypt/AES | E8 双轨保留：插件只持 PID+健康永不 kill | QA-002 判据（B8 计划） |
| F-018 | 桌面应用 | desktop 壳四步门禁 | 零改动（双栈互斥保留） | 现状记录 |

## 统计

- 真实插件面实现：F-001/002/005/008/009/010/014（工具/路由/快照/通知桥/侧栏卡）
- 零改动保留：F-003/011/015/016/017/018（确认制/硬件/CLI/监督/门禁不进工具面=安全边界，非降级）
- 待活体收口：F-004/006/007 iframe（B3）、F-012 壳收编（B8/Phase 3）——**插件上缺失的功能 ⊆ 本机本来就缺失的功能**（QA-004 判据成立）

---

## 第二轮更新（2026-12-15 下午 · 真实 DSH 会话验证）

上一版表格以"探针/单测"为主证据；本轮按用户要求补齐**真实 DSH 界面 + 真实会话**证据（自起 55220 实例 + bsk 真浏览器），并修复 2 个确定 bug。证据目录：`docs/verify/2026-12-15-round2/`（19 张截图 + 3 份配置快照）。

### 本轮修复

| Bug | 修复 | 证据 |
|---|---|---|
| lysmor_send 流式丢帧（reader.read 与 500ms tick 竞态悬挂） | src/bridge.js sendStreaming 重写：读完再进下一轮 race，首帧/长间隔不再丢 | 鱼脑 8791 原始 NDJSON 完整 ↔ 工具返回完整（03-round2 会话：模型回复「问这么多遍，是想把我名字记住了吧」与 standalone_chat.db id 49/50 逐字一致） |
| /llm/v1 stream 缺省违反 OpenAI 规范（缺省本应非流式） | src/index.js wantStream 改为 `body.stream === true` 才走 SSE；鱼脑两处调用均显式传值不受影响（standalone_webchat.py:359/403） | 实测 stream:true→SSE+DONE；缺省→JSON chat.completion；26/26 测试绿 |

### 页签实拍更新（55220 真实实例，bsk 自动化）

- 6 数据页签 05~10 截图：概览/生命/记忆/大平层/画廊/配置全部真实渲染；空态如实展示（画廊 0 张、星图 0 节点未伪造）。
- 13 原生页签 11 截图抽验：Live2D 页面壳可加载、模型素材 404 如实标注（仓库不含 model3.json/moc3，版权）。
- 五工具真会话验证：send/health（完整回复）、push（空）、doodles（空）、rational_mode status↔按钮双向联动（19 截图）。
- 配置页保存回读：temperature 0.9→0.85→回读 0.85→恢复 0.9；保存自动写鱼脑 llm_config.json（apiBase 随宿主端口）。

### 统计口径更新

- 单测 17/17 → **26/26**（新增 sendStreaming 帧序、流式/非流式分支契约）。
- F-001 验证证据由"待活体"升级为：真实会话 UI + DB 双向逐字对照 PASS。
 F-001 验证证据由"待活体"升级为：真实会话 UI + DB 双向逐字对照 PASS。


---

## R4（2026-12-15 夜）：对话迁到 DSH 原生会话

> 用户口径：「对话居然还是工作台对话，我想要的是 dsh 原生对话」。本轮把对话从工作台搬回 DSH 原生会话，并把原项目最关键的**情绪/生理语气、按句记忆召回、称呼覆盖**注入进去。
> 设计与剖析全文：`docs/dsh-native-conversation-redesign.md`。

### R4-1 原项目对话实现（结论）

原项目一轮对话 = **七层提示词装配 + 一次 LLM 调用 + 一套输出后处理**（`standalone_webchat.py:369-476`）：身份锚 → 情绪/生理语气（`mood_prompt_core._prompt` 813-1249）→ 称呼覆盖 → 活动上下文 → 输出格式 → 按句记忆召回（拼进 user 轮）→ 最近 8 轮历史。

### R4-2 本轮改动

| # | 改动 | 位置 |
|---|---|---|
| 1 | **修客户端重复注册致命缺陷**：模块 id 由 `<包名>/client` 改为包名，否则宿主聚合批次 + 独立条目各执行一次 → `duplicate factory registration` → 工作台整体不出现 | `src/client.js`；`tests/tabs-contract.test.mjs` |
| 2 | 鱼脑新增三个端点：`GET /api/prompt-fragment`（渲染此刻提示词，不调 LLM）、`POST /api/recall`（按句召回，expand=0 走确定性别名）、`POST /api/turn`（DSH 轮次写回独立 NDJSON） | `runtime/fish_runtime/lifekernel/standalone_webchat.py` |
| 3 | 插件新增 bridge：`promptFragment / recallMemories / recordTurn`（2.5s 超时，失败降级） | `src/bridge.js` |
| 4 | 每步 volatile 改为「此刻情绪/生理 + 本轮相关记忆 + 时间锚 + 格式 + 称呼」 | `src/section.js` |
| 5 | pre-step 取**最后一条真实用户消息**（跳过插件注入与 harness 提醒）去召回；turn-stopping 写回一轮 | `src/index.js` |
| 6 | **拆掉第二对话入口**：`/chat/send` 返回 410；工作台「文字对话（WS）」输入框与状态删除 | `src/index.js`；`src/client.js` |
| 7 | 输入坞新增「她·开/她·关」绑定开关（复用 `/rational` 的 bound 字段） | `src/client.js`（lysmor-bind，order 9） |
| 8 | 注入审计加 `preview`（前 600 字），可看到到底喂了什么 | `src/index.js` recordInjection |

### R4-3 实测证据（真实 DSH 会话，55221 自起宿主 + bsk 真浏览器）

| 判据 | 实测 | 结论 |
|---|---|---|
| 插件客户端可用 | `[data-lysmor-open]` 数量 0 → **1**；输入坞 `[data-lysmor-bind]`=1，文案「她·开」 | PASS |
| 此刻情绪/生理注入 | `/__lysmor-companion/persona` 返回最近 volatile **2168 字**，含「PAD：愉悦 +0.09 / 唤醒 0.55 / 掌控 +0.46；标签：安心、满足、幸福」+ 五递质等级 + 身体感受 | PASS |
| 称呼覆盖 | 注入含「她对用户的称呼是「阿澈」，所有称呼一律用「阿澈」，不要叫爸爸」 | PASS |
| 按句召回 | 「今天面试怎么样了」→ 面试没过（0.252/0.4）；「你还在不在呀」→ 在吗（0.6785）/在呢（0.6713） | PASS |
| 行为一致 | 真实回复「在呢，一叫就应 (●´ω｀●) 刚才在房间里画东西，没走远」——房间/画画来自注入的居所状态 | PASS |
| 轮次写回 | `data/state/dsh_turns.jsonl` 记录 user=你还在不在呀 / assistant=在呢，一叫就应… / channel=dsh（已修掉误抓 system-reminder） | PASS |
| 第二入口关闭 | `POST /__lysmor-companion/chat/send` → **410** + `movedTo: dsh-native-session`；工作台 `compose=0 textarea=0` | PASS |
| 单测 | **34/34**（新增 4 条 R4 断言：此刻片段/召回渲染/分流/降级） | PASS |

### R4-4 已知阻塞（如实登记，未修）

| 项 | 证据 | 影响 |
|---|---|---|
| 鱼脑 LLM 走宿主代理需鉴权 | `curl -X POST 55221/__lysmor-companion/llm/v1/chat/completions`（带 `Authorization: Bearer dsh-host-local`）→ **401** | 鱼脑自身的 `_llm_keywords` 改写、`_reply`（主动性表达）在无 cookie 时不可用；DSH 原生对话不受影响（用 DSH 自己的模型） |
| 贴图/语音帧无法在 DSH 会话内表达 | 原项目走 NDJSON `img`/`voice` 帧，DSH 会话无对应槽位 | 多模态表达暂缺，需后续用 DSH 交付物/附件机制补 |
