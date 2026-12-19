> **参考实现，已停止维护。**
>
> 本仓库保留为历史参考；默认数据路径为相对 `data/`，配置由 `config/configure.py` 管理。

# Lysmor

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL%20v3-blue.svg)](LICENSE)
[![Python 3.12](https://img.shields.io/badge/Python-3.12-blue.svg)](https://www.python.org/)
[![Platform: Windows](https://img.shields.io/badge/Platform-Windows-lightgrey.svg)](#环境要求)

**可自托管的 AI 伴侣系统（开源参考实现）。**

Lysmor 把一套完整的「AI 伴侣」系统拆成可复用的模块：长期记忆、情绪与生理状态、多端界面（聊天 / 视频通话 / 生命面板 / 记忆星图 / 3D 房间 / 画廊 / 控制台），以及一套灾后备份与复活工具。

所有数据、账号与密钥都只存在于使用者自己的电脑上——不依赖任何云端服务，也不收集任何用户数据。

---

## 功能特性

### 记忆与人格
- **长期记忆库**：文档 + 向量检索 + 图记忆，按重要度 / 相关度 / 时间召回；
- **记忆维护**：只归档不物理删除，支持快照与去重；
- **情绪与生理层**：情绪、饥饿、口渴、睡眠、精力等状态，驱动语气与行为。

### 界面
| 界面 | 说明 |
|---|---|
| 网页聊天 | 浏览器直接访问，不依赖 IM |
| 视频通话 | 实时视频 + 语音 + Live2D 挂件（形象素材自备） |
| 生命面板 | 生理 / 情绪状态可视化，只读仪表与曲线 |
| 记忆星图 | 记忆按主题聚类的可视化星图 |
| 3D 大平层 | 角色"家"的等距 3D 房间，可旋转 / 点击家具 |
| 画廊 | 角色作品陈列与过程展示 |
| 控制台 | 一页总览所有状态 |

### 通道与工具
- **可视化装机向导**：账号清单、自动装机（Python / Ollama / ffmpeg / 模型）、声纹与人脸登记、素材导入、一键配置与自动体检（`setup/` + `configure.py`）。

---

## 快速开始

### 环境要求
- Windows 10 / 11
- [Python 3.12](https://www.python.org/downloads/)（安装时勾选 **Add to PATH**）
- [Ollama](https://ollama.com/)（本地模型：视觉 `qwen3-vl:4b`、向量 `bge-m3`）
- ffmpeg（视频功能）
- 一个 DeepSeek API Key（`platform.deepseek.com`）

> 完整依赖与可选组件见 [`docs/model-requirements.md`](docs/model-requirements.md)。

### 三步启动

```text
1. 装环境    按 docs/model-requirements.md 安装（或直接用向导里的「🔧 自动装机」）
2. 备账号    按 docs/login-checklist.md 准备账号与密钥
3. 配置启动  双击 一键配置.cmd →（可选：写「🧬 身份词」→ 点「✨ 用我的 API 优化成提示词」→ 保存）→ 点「⚡ 一键自动配置」→ 双击 打开入口.cmd
```

首次配置完成后，日常使用只需双击 **`打开入口.cmd`**：自动启动服务、自动体检、自动打开总入口。

### 装不上怎么办

两个入口都会先跑一遍自检，缺什么会直接写出来（`python preflight.py` 可手动跑）：

| 提示 | 怎么办 |
|---|---|
| `Python 3.12 was not found on PATH` | 去 [python.org/downloads](https://www.python.org/downloads/) 装 3.12+，**安装时勾选 Add python.exe to PATH**；或用 `winget install Python.Python.3.12` |
| `缺少 aiohttp、Pillow…` | 在本目录执行 `python -m pip install -r requirements.txt` |
| `config.json 还没有配置` | 双击 `一键配置.cmd` 走一遍配置向导 |
| `ffmpeg 未找到`（可选） | 只有视频通话需要；`winget install Gyan.FFmpeg` |

装完 Python 后如果双击没反应，双击 `一键配置.cmd` 再看一遍自检输出。

---

## 素材导入

Live2D 模型、表情包、视频通话背景都需使用者自备（本项目不附带任何角色形象素材）。打开 **`一键配置.cmd`** → 页面里的 **「🎨 素材导入」** 可直接导入：

| 素材 | 导入位置 |
|---|---|
| Live2D 模型（.moc3 + .model3.json + 贴图文件夹） | `code/video/static/live2d/` |
| 表情包 | `code/assets/stickers/` |
| 视频通话背景（图片 / 视频） | `code/video/static/backgrounds/` |

素材只保存在本地数据目录，不会上传到任何地方。

---

## DSH 插件

形态层只有一个落点：`dsh-plugin/lysmor-companion`（DSH 插件）。

- 对话发生在 DSH 会话里，会话就是 DSH 的会话；
- 形象是插件自带的 Live2D（`assets/live2d/`），由 LLM 通过 `lysmor_live2d` 工具控动作；
- 旧的桌宠页面 / Electron 壳 / OBS 叠加已整体移除，不再维护。

---

> 旧桌宠直播叠加（OBS 浏览器源）已随旧桌宠形态一起移除；当前交付形态是 DSH 插件（见上节）。

## 启动与自愈

日常启动只认 `打开入口.cmd` / `scripts\start-all.cmd`；它会拉起 Hub / 网页聊天 / 视频 / 生命 / 星图 / 大平层。

本开源包不包含私有灾备/看门狗工具；换机恢复属于使用者的私有运维，不在包内。

---

## 文档

> 设计文档的唯一入口是 [设计文档索引（DESIGN-INDEX）](docs/DESIGN-INDEX.md)：逐份列出 `docs/` 下全部文档的状态（canonical / superseded / historical / research / review）、适用范围、取代链、实现状态与验证入口。下表只列常用入口。实现与设计的差距、真实测试证据与未完成项见 [实现审计（IMPLEMENTATION-AUDIT）](docs/IMPLEMENTATION-AUDIT.md)；本轮设计/实现裁定见 [ADR 0003](docs/adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md)。

| 文档 | 内容 |
|---|---|
| [设计文档索引（唯一设计导航）](docs/DESIGN-INDEX.md) | 全量文档状态总表与主题归口；canonical 选择、取代链、历史/调研/审查边界见索引与 [ADR 0002](docs/adr/0002-design-doc-status-and-canonical-map.md) |
| [实现审计（IMPLEMENTATION-AUDIT）](docs/IMPLEMENTATION-AUDIT.md) | 2026-12-19 只读审计 + 本轮实施证据：已废弃/未接线/未完成/已实现符合/设计冲突或缺失逐项 `path:line`、设计章节、调用方、测试证据与建议；含真实验证输出与覆盖边界（未做真 Chrome/DSH 验收） |
| [Live2D 小窗取景器设计（canonical，已实现基线 79c7201）](docs/design-live2d-camera-2026-12-19.md) | 第一性原理：弹窗小空间=相机取景框；camera/stage 协议、默认近景、LLM 导演提示与实测验收（§6 与插件 README 2026-12-19 追加节） |
| [Live2D 自由动作与主动表演全阶段设计（canonical 设计稿 v1，部分实现 🔶）](docs/design-live2d-free-motion-2026-12-19.md) | LLM 自由生成动作 DSL/校验/混合、模型画像、工具暴露、动作规则注入、导演状态机与强制履约、复杂交互边界、P0–P7 阶段验收与红队自审。**部分实现 🔶：E7 animate 入口计数/清理、E8 共享 clip mixer（loop/steal/fade/restore，Node 与浏览器注入同一份纯实现，E16 杂项）已完成并测试；freeMotion/director/lifeLayer/contract/inlineMarkers/workshop 仍默认关闭，`clipMixer.enabled` 默认 `false`；真实 DSH 宿主、T1–T20 全矩阵与部分真机视觉未验收；详见审计 §36 与 ADR 0003** |
| [工具与注入规则唯一源机制设计（canonical 设计稿，已落地测试 🔶）](docs/design-single-source-exposure-2026-12-19.md) | 盘点 26 个工具与全部注入通道；设计 ExposureRegistry + 策略编译器 + DSH/辅助适配器与 M0–M4 迁移。**审计整改后：默认 `registry/strict`（未绑定/talk/branch 零工具，legacy 仅显式回退）；M0/M1/M2/M4 完成，E6 模型可见包装全部收编 `src/exposure/renderers/**`（26 工具/63 规则/27 contexts），E12 section 补偿、E13 审计 entryIds 全链路完成；E3 inlineMarkers 仅在正式 `llm/stream` 钩子安装后可用；真实 DSH 宿主 restrict 语义端到端仍未验证；详见审计 §36 与 ADR 0003** |
| [架构总览（canonical，通用参考框架/旧参考栈概述）](docs/architecture.md) | 模块关系与数据流总览；DSH 插件当前架构与 v4 以索引中的 design-v3/v4 文档为准 |
| [外部调研与设计 v3（canonical 增补基线）](docs/design-v3-research-driven-2026-12-17.md) | 25 个 GitHub 项目对照、17 条设计增量、迭代与对抗性审查记录（2026-12-17）；只对未被 v4 覆盖的增补裁定有效，通话/分支/全双工/重构以 v4 文档为准 |
| [通话全局控制面设计（canonical）](docs/design-detached-call-control-2026-12-18.md) | 通话是全局单例控制面：Lysmor-Sessions 内置工作区、独立控制会话、会话管理工具与客户端 HUD/生命周期（含当日追加迭代） |
| [通话分支设计 v4（canonical，位于 research/）](docs/research/2026-12-18-visible-call-branches-design.md) | DSH 子代理会话作为可见通话分支：W 唯一执行、Listener/Speaker 角色、新拉与保留约束；取代 v1–v3 临时会话载体 |
| [M7 改进设计基线（canonical，位于 research/，已验收）](docs/research/2026-12-18-m7-improvements-design.md) | M7 三项：barge 说话人门、长回复朗读上限、本地声纹 provider 桥；独立复核与实施验收见索引 |
| [社交档案与关系网设计（canonical，已验收 PASS）](docs/design-social-profiles-and-network-2026-12-18.md) | 人物档案、关系网、唯一可写账本、声纹分权与通话识人；实现契约与接线契约是隶属本主题的 canonical 配套契约 |
| [界面设计（canonical，仅通用/旧 Web 界面结构）](docs/ui-design.md) | 旧 Web 参考页面结构、只读面板与口令门禁原则；不约束当前 DSH 插件 UI（插件 UI 见 Live2D/通话/社交/工具设计） |
| [状态所有权（canonical）](docs/state-ownership.md) | 单一 writer、单次 feedback 与 owner 矩阵；当前接线以 ADR 0001 与代码为准 |
| [ADR 0002 · 文档状态与 canonical 地图](docs/adr/0002-design-doc-status-and-canonical-map.md) | 本次收敛裁定：状态枚举、主题 canonical、取代链、调研非必做边界与待作者收敛的矛盾/缺口 |
| [ADR 0003 · Exposure 与 Live2D 自由动作实施决策及未决项](docs/adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md) | 实施决策与未决项：talk/作用域矩阵裁定、最终默认 `registry/strict`、animate 入口 2 次尝试门控、rig 所有权、E8 共享 mixer、E9 单主会话状态、E10 服务端声纹门、E5 gate/lifeviz CORS、E15 死码清理与残余风险；最终修订见审计 §36 |
| [配置清单](docs/setup-checklist.md) | 从下载到跑起来的完整步骤 |
| [新机部署说明](docs/deploy-new-machine.md) | 新机依赖、DSH 插件安装、MiMo 音色设置、Live2D 临时形象（DeepSeek娘 v4z7）下载地址与许可 |
| [Live2D 自由动作与唯一源机制 · 配置/回退/已知限制（P7 运维手册）](docs/live2d-free-motion-operations-2026-12-19.md) | flags 默认矩阵、按阶段回退、已知限制与验证入口；许可口径见 assets/live2d/NOTICE.md |
| [模型需求清单](docs/model-requirements.md) | 本地模型、软件环境与可选工具 |
| [登入清单](docs/login-checklist.md) | 需要准备的账号与密钥 |
| [外部调研清单（research）](docs/research/ext-2026-12-17/00-index.md) | 四视角 25 个项目的索引、核实级别与未核实边界 |
| [实时语音/视频延迟调研（research）](docs/research/2026-12-17-realtime-latency.md) | 通话与工具轮「为什么等很久」的链路归因、26 个 GitHub 项目对照、按优先级落到模块的改动建议（2026-12-17） |
| [通话中插话与双线设计（research）](docs/research/2026-12-17-interjection.md) | 通话中随时插话：现状「排队/作废」两端、DSH steer 语义、16 个仓库 17 条外部机制、两线一闸与三级可见性、按 P0/P1/P2 的改动清单（2026-12-17） |
| [插话调研子文件（research）](docs/research/2026-12-17-interjection/) | 四路调研原文（steer 三态 / 通道与进度 / 双线异步 / 路由判定）与对抗性审查记录 |
| [v4 系统重构方案（research，实施见 v4-progress）](docs/research/2026-12-17-system-refactor.md) | 全系统重构：实测基线（407 turn / 15,126 工具调用）、100× 指标口径、分层架构与模块表、接口与状态机、竞态回退、分期迁移与 39 条验收（2026-12-17）；实施台账见索引 review 区 |

---

## 目录结构

```text
├─ README.md               本文件
├─ LICENSE                 许可协议（AGPL-3.0）
├─ SECURITY.md             安全红线与发布前自查
├─ CHANGELOG.md            版本历史
├─ configure.py            一键配置（命令行版）
├─ 一键配置.cmd            双击打开可视化配置向导
├─ 打开入口.cmd            日常入口：起服务 + 自动体检 + 打开总入口
├─ config.example.json     主配置模板（真值在 config.json，不进仓库）
├─ setup/                  可视化配置向导（含素材导入）
├─ docs/                   配置清单、架构、模型、登入、界面设计
├─ code/                   完整参考实现代码
├─ services/               可运行的最小示例（聊天/生命/记忆星图/大平层/画廊/控制台）
└─ scripts/                启动脚本模板
```

---

## 常见问题

**双击 `打开入口.cmd` 没反应？**
确认已安装 Python 3.12 并勾选 Add to PATH；也可以先双击 `一键配置.cmd` 查看体检结果。

**页面打不开 / 白屏？**
入口会自动体检并停在体检页，按页面提示逐项修复即可。

**Live2D 形象不显示？**
确认模型已导入 `code/video/static/live2d/`，且目录内含 `.model3.json` 与 `.moc3` 文件。

**Hub 卡片全是灰的？**
日常请用 `打开入口.cmd`（或 `scripts\start-all.cmd`）启动正式栈：Hub / 网页聊天 / 视频通话 / 生命面板 / 记忆星图 / 大平层。
Hub 里的卡片需要对应服务在跑；`services\` 下是可独立运行的最小示例，不是日常入口。

本版本不包含 IM 通道，聊天只走本机 standalone webchat。

**视频通话怎么「一键部署」？**
`打开入口.cmd` 已经包含视频服务（默认 8003），不需要单独部署。Live2D 形象、通话背景等素材需自备，用配置向导的「🎨 素材导入」导入。

**换电脑了怎么办？**
本开源包不包含私有灾后恢复工具；请用你自己的备份方案恢复数据后重新配置。

---

## 贡献

欢迎提交 Issue 与 Pull Request。提交前请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [SECURITY.md](SECURITY.md)。

---

## 许可

本项目按 **GNU Affero General Public License v3.0（AGPL-3.0）** 发布，详见 [LICENSE](LICENSE)：

- 可以自由使用、修改、分发；
- 修改后的版本必须同样以 AGPL-3.0 开源；
- 如果把它作为网络服务提供给他人使用，也必须提供对应源码。

第三方组件（模型、Python、Ollama、ffmpeg、Live2D 模型与运行时等）不属于本项目，各自遵循其官方授权；Live2D 模型与运行时的来源与许可见 [assets/live2d/NOTICE.md](dsh-plugin/lysmor-companion/assets/live2d/NOTICE.md)。

---

## 免责声明

- 本项目不附带任何角色记忆、人格设定、日记或形象素材；
- 使用者在本地养成的角色、产生的数据与账号，完全属于使用者自己；
- 本项目按"现状"提供，维护者不对使用后果承担责任。
- **陪玩 / 游戏辅助风险**：陪玩可能包含屏幕读取、图像识别与模拟键鼠输入，部分游戏用户协议禁止自动化、宏或第三方辅助。即使不读游戏内存、不注入 DLL、不改游戏封包，也**不能保证不会被游戏运营商检测、警告、限制或封号**。是否开启自动按键、使用哪个账号、是否无人值守，均由使用者自行决定并承担后果；重要账号请勿开启自动按键，建议先阅读游戏条款并用小号测试。


## 桌面 Lysmor（实验性）

`desktop/` 是新的桌面壳：带图标、独立窗口、本机账号、DPAPI 自动登录、版权声明、环境检查、设置和安装器。

重要边界：

- 桌面壳检测不到 Hub 时会自动启动**内置 Hub**（127.0.0.1:8009）；已有 Hub 时优先复用。聊天由本机 standalone webchat 提供。
- 桌面壳会自动探测 Hub `9440`（现役栈）或 `8009`（开源包默认），webchat `8788` 或 `8001`。
- 聊天由本机 standalone webchat 处理。
- 桌面壳不会读取或复制你的 Key；本机后端模式直接复用已配置的 standalone webchat。

开发运行：

```powershell
cd desktop
python -m pip install -r requirements-desktop.txt
python app.py
```

打包：

```powershell
cd desktop
powershell -ExecutionPolicy Bypass -File .\build.ps1
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

安装路径必须是纯 ASCII；不要直接从中文目录运行 PyInstaller 产物。
