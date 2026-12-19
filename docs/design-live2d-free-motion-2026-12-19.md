# Live2D 自由动作与主动表演系统 · 全阶段设计（2026-12-19）
> **文档状态：canonical（当前有效设计/规范）** · 导航见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；实施状态：设计稿 v1；实施中，最终状态以 docs/IMPLEMENTATION-AUDIT.md 为准
>
> **实施状态回填（2026-12-19）**：原“仅设计，未实现”为定稿时状态，保留不改。本轮为**部分实现（🔶）**：P0/P2 纯模块、rig 真实画像、P3 服务端 op=rig/animate + dryRun/错误码/能力握手/入队/ack/2 次上限，以及客户端基础 clip mixer（Node 测试通过）；P1 仍为 800ms 轮询（无 SSE/共享采样）；P4–P7 未实现，相关 flags 默认关闭；真实 Chrome/DSH 逐帧与像素验收未执行。逐项证据/冲突/风险见 [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) 与 [ADR 0003](adr/0003-exposure-and-live2d-implementation-status-2026-12-19.md)。
> **审计整改最终状态（2026-12-19，E3/E7/E8/E14/E16）**：clip mixer 已收敛为 Node 与浏览器注入共用的纯实现 `src/live2d-mixer-core.js`（loop/steal/fade/restore/TTL/有界 seen/cancel 语义）；animate 非 dryRun 入口计数与 turn 清理完成；inlineMarkers 仅在正式 `llm/stream` 钩子安装后生效；`/live2d/status` 导演状态数修正。默认矩阵不变（各新能力默认关闭，clipMixer=false）。最终实现同步见本文附录 E；验证/残余见 [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36。


> 状态：**设计稿 v1（仅设计，未实现）**。本稿把“LLM 自由生成动作”与“LLM 每轮回复/思考/工具期都主动做动作”合并成一条完整链路，并附红队自审。当前可运行基线仍是提交 `79c7201` 的相机取景 + 固定动作/表情/参数引擎（见 [Live2D 小窗取景器设计](design-live2d-camera-2026-12-19.md)）。
> 核查方式：对照当前仓库真实代码与前序 GitHub 源码调研（2026-12-19），不把尚未实现的能力写成已交付。

## 目录
- 0. 一页结论
- 1. 背景、目标与非目标
- 2. GitHub 相关项目调研
- 3. 当前仓库基线
- 4. 总体架构：五层动作栈 + 三层主动性
- 5. Rig Catalog / 模型画像（`op=rig`）
- 6. 工具暴露机制设计（工具面、schema、可见性、结果反馈）
- 7. 强制模型动作规则注入设计（稳定前缀/易变尾部/内联标记/旁路导演）
- 8. MotionProgram / MotionClip / 实时 cue 协议
- 9. 校验器 + 编译器
- 10. 运行时混合器、镜头/站位时间轴与生命周期
- 11. 主动性 L0/L1 导演状态机、相位事件与账本
- 12. 复杂交互语义与动作工坊
- 13. 实施阶段 P0–P7（全部阶段、依赖、交付物、验收、回滚）
- 14. 验收矩阵（测试计划）
- 15. 安全、隐私、性能、兼容与风险登记
- 16. 自审（红队视角：发现、修订与残余风险）
- 17. 附录

## 0. 一页结论（给决策者）

1. **不要让 LLM 当 60fps 动画师，也不要继续堆固定动作宏。** 正确分工：LLM 生成受约束的**动作程序/关键帧曲线/时间轴**，运行时负责校验、编译、分层混合与逐帧执行。
2. **自由动作的最小抓手 = 模型画像（Rig Catalog）+ MotionProgram 协议 + 严格校验编译器 + 运行时混合器 + 失败反馈重试。** 固定动作表降级为快捷方式、参考样例与兜底，不再是能力上限。
3. **“强制每轮做动作”不能押在提示词自觉上。** 运行时确定性保证“始终有动作”（L0 程序化生命层 + L1 导演状态机），LLM（L2）负责表达与覆盖；插件自有导演旁路可用 JSON Schema / tool_choice 强制，DSH 主模型在宿主不开放强制 tool_choice 时只能契约约束 + 兜底，必须如实披露。
4. **拿起/放下/走进/远离不是写死四个 `op`，而是 MotionProgram 的 planner 产物。** 镜头/站位/参数曲线同一时间轴；真实拿起/走路依赖 rig 的手臂、腿脚、道具部件，当前 Niang 模型有骨架参数但未验证美术表现，不能先宣称完成。
5. **分阶段落地，先协议与运行时，再自由生成，再做强制导演，最后做持久化工坊与复杂交互。** 每阶段有明确入口条件、交付物、验收口径、特性开关与回滚路径；不跨阶段偷跑。

## 1. 背景、目标与非目标

### 1.1 用户真实诉求

- 当前 `lysmor_live2d` 的 `action`/`motion`/`expression`/`emotion`/`camera`/`stage` 只能从既有动作组和参数预设里选，属于**固定动作菜单 + 镜头/站位控制**，不能灵活生成新动作。
- 用户希望：只描述“从左边探头招手再退回”“拿起饭碗得意地转一下”“边走边靠近镜头”等意图，LLM 能编排/生成对应的连续动作，而不是在固定列表里硬匹配。
- 用户还希望：LLM 在**每次回复、思考、调用工具、停顿**时都主动做动作，不依赖它“记得调工具”。
- 形象是小窗取景框（默认 `bust` 上半身近景），动作与镜头/站位必须能在同一时间线上配合。

### 1.2 目标（可验收的行为）

| 编号 | 目标 | 可观察验收 |
| --- | --- | --- |
| G1 | 自由动作生成 | 对固定动作表里没有的动作描述，LLM 能生成合法 MotionProgram 并真实驱动参数/表情/镜头/站位；非法或表达不了时返回结构化拒绝，不静默无效 |
| G2 | 动作与镜头同轴 | 同一时间线内 `Param*` 曲线、`cameraTracks`、`stageTracks` 同步；带时长与缓动，可打断/可淡出，结束后恢复基线 |
| G3 | 主动表演不僵住 | 纯思考/纯文本/工具循环/长停顿/被插话各场景下，运行时都能自动给出与相位匹配的动作；LLM 不调用工具时形象也不定格 |
| G4 | LLM 表达可覆盖自动层 | LLM 通过工具、内联动作标记或导演旁路下发的合法动作按优先级覆盖自动层；旧 turn/迟到指令丢弃 |
| G5 | 失败可见且可降级 | 校验失败返回可读错误码并有限重试；LLM/旁路超时或非法时规则导演接管；断线、旧宿主、回退模型 `c_0120` 仍能工作 |
| G6 | 隐私与成本可控 | 不读取、不记录、不向旁路发送隐藏 reasoning 正文；动作有冷却、限频、最大时长/轨道/关键帧上限与旁路预算 |
| G7 | 真实能力不夸大 | 拿起/放下/走路等复杂语义只有通过真实浏览器/插件弹窗视觉验收才标为可用；否则明确标为实验或 `unsupported` |

### 1.3 非目标与红线

- 不修改模型骨骼绑定、网格、moc3 或美术资源；不通过改模型文件“凭空长出手脚/物体”。
- 不做任意代码执行：MotionProgram 是纯数据，不含 JS/eval/HTML/URL；所有控制必须来自模型画像允许清单。
- 不把“参数被写入”等同于“观众看起来像那个动作”；视觉语义必须真实渲染验收。
- 不把“DSH 主模型必须每次调用工具”当作可工程保证的事实；不把提示词软约束伪装成系统级强制。
- 不自动写入或提交用户私有内容、模型文件或密钥；动作缓存存储在本机插件状态目录，可删除。

## 2. GitHub 相关项目调研：别人怎么实现

> 以下为前序调研（2026-12-19）核对源码/文档后的结论；引用链接指向对应公开仓库与文章。

| 项目 | 实现方式 | 可借鉴 / 不可照搬 |
| --- | --- | --- |
| [PromptSoul](https://github.com/promptwhisper/promptsoul)（[项目解读](https://blog.mushroom.cv/blog/promptsoul-live2d-ai-motion-npc/)） | 从 `cdi3.json` + 现有 `motion3` 推导模型画像与安全范围；动作工坊让 LLM 输出严格 JSON 动作规格，经校验器编译成新的 `.motion3.json`；实时对话输出 NDJSON 参数曲线 cue，校验失败带原因重试 | **最接近本需求**：用受约束参数程序替代固定动作表；明确“不碰骨骼/网格绑定”，表达不了返回 `unsupported`。不能照搬“任意动作都能做”——仍受模型参数与美术部件限制 |
| [SoulLink_Live2D](https://github.com/nanlingyin/SoulLink_Live2D)（[原理文档](https://github.com/nanlingyin/SoulLink_Live2D/blob/main/docs/LLM_EXPRESSION_PRINCIPLE.md)） | 后端 LLM 读取模型参数描述生成表情参数字典；前端范围校验、平滑过渡；TTS 期间按帧生成连续动作 | 证明参数级生成的可行性；重点是表情/口型，不是完整任意全身动作 |
| [Soullink Emotion SDK](https://github.com/nanlingyin/soullink-emotion-sdk) | 连续情绪 VAD/FACS 语义层 + Idle/Reaction/Speech 多层动作 + `MotionMixer` + 模型 Profile；JEV 生成多帧参数计划 | **最值得借鉴的运行时架构**：语义层与参数层解耦、原生 motion/expression 与程序化参数共存、可混合可打断 |
| [Mitscherlich/live2d-mcp](https://github.com/Mitscherlich/live2d-mcp) | Electron 渲染器 + MCP 服务，暴露 `get_model_info`、`set_expression`、`play_motion`、`set_parameter`、`look_at`、`reset` 及 WebSocket 事件桥 | 证明语义工具与原始参数可同时暴露；单次 `set_parameter` 太原始，不能直接表达完整动作 |
| [VTube Studio API](https://github.com/DenchiSoft/VTubeStudio) | `InputParameterListRequest` 读参数，`InjectParameterDataRequest` 逐帧注入任意默认/自定义参数；支持注册 custom parameters 与热键 | 参数注入协议的工业参考；真正的灵活动作仍需要上层生成曲线与混合器 |
| [akukanara/live2d-mcp](https://github.com/akukanara/live2d-mcp)、[hkopenai/vtube-studio-plugin-mcp-server](https://github.com/hkopenai/vtube-studio-plugin-mcp-server) | MCP 封装 Live2D 表情/动作/语音或 VTube Studio 能力 | 主流工程形态是 MCP/工具桥接，但多数停留在动作/热键/参数工具面 |

### 2.1 PromptSoul 源码核对要点（可直接转化为我们校验器）

- 模型画像不直接把全部参数丢给 LLM：从 `cdi3.json` 与现有 `motion3` 推导可用参数、基础姿势、观察到的安全范围；排除物理输出参数、`PartOpacity` 等不适合直接持久化的控制；可用不透明 token 替代原始参数名。
- 动作工坊规格约束：时长 `0.5..8s`、淡入淡出 `0.2..0.5s`、`1..24` 条曲线、每条 `3..24` 关键帧、总计不超过 `256` 个；数值归一化 `-1..1`，首尾回到 `0`，中间必须有非零动作；表达不了返回 `{"status":"unsupported"}`；服务端校验范围、关键帧时间、物理参数、`PartOpacity`、主曲线幅度与语义显著性，失败带原因回给 LLM 重写；编译为 `.motion3.json` 只写自有动作组，不覆盖原动作。
- 实时 cue 约束：LLM 输出 NDJSON，每段最多 3 个 cue；每 cue `1..40` 条曲线、每条 `3..64` 关键帧；相位严格 `0→1`，数值 `[-1,1]`，首尾 `[0,0]` 且中间非零；提示词提供当前模型原始 Cubism Parameter/PartOpacity ID、范围、基础值与最多 3 份完整现有 motion3 参考；校验失败带 `retry_reason` 重试；实时 cue 只存浏览器内存、结束恢复原参数，不污染模型文件。
- 结论：**自由动作的最小可行抓手是可校验参数/关键帧 DSL + 模型画像 + 安全范围 + 参考样例 + 反馈重试 + 分层混合**；不是让 LLM 直接写渲染代码，也不是继续增加固定宏。

## 3. 当前仓库基线（设计必须落在真实代码上）

### 3.1 已实现且可复用

| 能力 | 真实位置/实现 | 现状与限制 |
| --- | --- | --- |
| 命令模型与动作表 | `dsh-plugin/lysmor-companion/src/live2d.js`：`OPS`、`MOTIONS`、`PRESETS`、`normalizeCommand`、`allowedActions` | 已有 `action/motion/expression/emotion/params/look/perform/camera/stage/reset`；`params` 一次最多 32 参数、单段时长上限 10s、支持 `linear/easeIn/easeOut/easeInOut/step` |
| 服务端队列/工具 | `src/index.js`：`lysmor_live2d` 工具、`LIVE2D_ACTIONS` 队列、`/live2d/actions` 路由、`LIVE2D_TURN`（约 L268、L2542） | `LIVE2D_TURN` 目前主要是通话控制会话轮末兜底（`autoLive2dForControl` 仅在 `isControlSession` 时触发）；队列轮询由客户端拉取 |
| 客户端参数引擎 | `src/client.js`：`live2dAttachHook`（`beforeModelUpdate`，约 L3994-4061）、`live2dApplyPreset`、`live2dPushParams`、`live2dCommand`、`live2dStageFit`（约 L4341） | 在 `beforeModelUpdate` 里按顺序写 look → preset → hold → anims → 口型；已有 keyframe 插值（`live2dSample`）与缓动；但只有单次参数写入/短预设，没有多轨 clip、没有运行时混合层、`stage`/`camera` 是即时的，无持续时间/缓动 |
| 客户端取图/轮询 | `src/client.js`：`pollActions`（约 L4475-4497）每 **800ms** 轮询 `/live2d/actions?since=`；`/voice/events` SSE 已在客户端用于 work/speech 事件 | 现阶段动作传输是轮询；800ms 延迟意味着思考相位若只靠轮询会慢半拍；SSE 通道可扩展推送相位/动作事件 |
| 模型资产 | 本地 `assets/live2d/model/deepseek-niang/`：13 个 motion 组、38 个表达式、143 个参数（含 `ParamArmLA/LB/HandL`、`ParamArmRA/RB/HandR`、`ParamLegLA/LB/FootL`、`ParamGestureBowl/Wave/Cheer`、`ParamAcc*` 等） | 现有动作主要是上半身/待机/手势；表达式含道具/饰品开关；**没有**拿起/放下/走路 motion 文件；腿脚/手臂美术表现尚未验证 |
| 通话提示词 | `src/call-hub.js` 的 `CALL_CONTROL_PROMPT` | 要求每轮至少调用一次 `lysmor_live2d`，描述相机/站位/动作；只是软约束，主模型可漏掉 |
| 宿主钩子 | `src/index.js`：`agent/pre-step`（约 L1918 已有易变注入链）、`agent/assistant-stream`（约 L2692）、`session/event`（约 L2736）、`agent/turn-stopping`（约 L2995/L3276） | 都已接线，可用于相位状态机；`assistant-stream` 已在读取帧类型/块类型元数据（并明确不传正文给 projector）；后续导演层只能消费相位元数据 |

### 3.2 关键缺口（本设计要解决的）

1. 没有 `op=rig` 模型画像与参数安全范围目录；LLM 看不到“能控什么、边界在哪、哪些参数归谁”。
2. 没有多轨 MotionProgram/Clip 协议、校验编译器、混合器与失败重试；现有 `params` 只能单次写入少量参数，不能表达带语义的连续动作。
3. `stage`/`camera` 是即时设置，没有 `duration`/缓动轨道，无法和动作在同一时间轴同步“走近 + 抬手 + 推镜”。
4. 没有 L0 程序化生命层（呼吸/眨眼/微扫视/尾巴）；除通话控制会话外，`LIVE2D_TURN` 不记录/兜底普通会话的思考/回复动作。
5. 没有 L1 导演状态机、相位事件、动作账本与自动兜底；普通会话里 LLM 漏调工具就完全没动作。
6. 没有内联动作标记、旁路动作导演 JSON Schema、或任何强制 LLM 参与的结构化通道。
7. 没有动作工坊（持久化新动作）与复杂语义（拿起/放下/走进/远离）；当前也没有验证过的骨架步态或道具抓取动画。

## 4. 总体架构：五层动作栈 + 三层主动性

```text
                    ┌─────────────────────────────────────────────┐
                    │ LLM / 导演（表达决策，不逐帧渲染）            │
                    │  工具调用 / 内联标记 ⟦m:…⟧ / 旁路导演 JSON    │
                    └──────────────────┬──────────────────────────┘
                                       ▼
  ① Rig Catalog / ModelProfile：参数、范围、所有权、物理排除、手势耦合、能力标志
                                       ▼
  ② MotionProgram / MotionClip：参数曲线 + camera 轨道 + stage 轨道 + 事件，同一时间轴
                                       ▼
  ③ Validator + Compiler：schema/范围/关键帧/物理/所有权/显著性；失败返回 retry_reason
                                       ▼
  ④ Runtime Mixer（客户端）：base motion + L0 程序化 + L1 导演 + L2 clip + 口型/视线/物理
                                       ▼
  ⑤ 可选持久化 / 动作工坊：校验 → 预览 → 存入插件状态；显式导出 .motion3.json，不覆盖模型
```

主动性三层（与动作栈正交）：

| 层 | 运行位置 | 职责 | 依赖 LLM 自觉？ |
| --- | --- | --- | --- |
| **L0 程序化生命层** | 客户端本地 | 呼吸、眨眼、眼球微扫视、尾巴/身体轻摆、口型基线；任何时刻都活着 | 完全不依赖 |
| **L1 导演状态机** | 插件宿主 + 客户端 | 按 `idle/listening/thinking/tool/speaking/settle/interrupted` 相位发姿态/节拍动作；每轮逐 step 账本；LLM 漏调时自动兜底 | 不依赖 |
| **L2 LLM 表演层** | 主 LLM + 可选插件旁路导演 | 语义选择、`perform` 编排、自由参数关键帧动作、镜头/站位轨道；高优先级覆盖 L0/L1 | 依赖契约；失败有 L1 兜底 |

**设计原则**：LLM 决定“演什么、怎么演”，运行时决定“一定演得出来、不冲突、不卡顿、能回收”。

## 5. Rig Catalog / 模型画像（`op=rig`）

### 5.1 目标

- 从真实模型文件自动生成**唯一可信的能力清单**，LLM 只在这个清单内生成动作，校验器用同一份清单校验。
- 同时暴露给：LLM（`lysmor_live2d {op:"rig"}`）、校验编译器、客户端运行时、测试夹具。
- 模型切换（`deepseek-niang` ↔ `c_0120` ↔ 未来模型）时 catalog 自动变化，动作生成不写死参数名。

### 5.2 数据来源

1. `model.cdi3.json`：全部参数 ID、中文名、分组、枚举；作为控制目录主来源。
2. `model.model3.json`：motion 组、expression 清单、physics 引用、groups（EyeBlink / LipSync 等）。
3. `physics3.json`：推导物理输出参数，标记为不可由外部 clip 直接写（避免和物理引擎对抗）。
4. 现有 `.motion3.json`：从关键帧观察每个参数实际出现过的安全范围/常用幅度；生成参考样例索引与显著性阈值建议。
5. 客户端运行时上报的参数范围/默认值（现有 `/live2d/meta` 已有 `ids/minimumValues/maximumValues/defaultValues`）；与 cdi3 交叉校验。

### 5.3 Catalog 结构（示意）

```json
{
  "op": "rig",
  "schemaVersion": 1,
  "modelId": "deepseek-niang",
  "modelHash": "sha256:…",
  "capabilities": {
    "freeClip": true,
    "cameraTracks": true,
    "stageTracks": true,
    "armControls": "parameter-only",
    "legControls": "parameter-only-unverified",
    "arbitraryObjectGrab": false,
    "supportedProps": ["g4_bowl", "acc_rice", "acc_basin", "acc_chef", "acc_glasses", "acc_clip"]
  },
  "controls": [
    { "id": "ParamAngleZ", "label": "歪头", "group": "ParamGroupFace", "min": -30, "max": 30, "neutral": 0, "unit": "deg", "drive": "normal", "owner": "clip" },
    { "id": "ParamArmRA", "label": "右大臂", "group": "ParamGroupSkeleton", "min": -1, "max": 1, "neutral": 0, "unit": "normalized", "drive": "normal", "owner": "clip" },
    { "id": "ParamLegLA", "label": "左大腿", "group": "ParamGroupSkeleton", "min": -1, "max": 1, "neutral": 0, "unit": "normalized", "drive": "normal", "owner": "clip", "verified": false }
  ],
  "excluded": [
    { "id": "…", "reason": "physics-output" },
    { "id": "…", "reason": "part-opacity-direct" }
  ],
  "ownership": {
    "mouth": "tts",
    "eyeBlink": "runtime",
    "look": "clip-or-follow",
    "physicsOutputs": "physics-only"
  },
  "gestureGroups": [
    { "id": "ParamGestureBowl", "prop": "g4_bowl", "exclusiveWith": ["ParamGestureWave", "ParamGestureCheer"] },
    { "id": "ParamGestureWave", "prop": "g1_wave", "exclusiveWith": ["ParamGestureBowl", "ParamGestureCheer"] },
    { "id": "ParamGestureCheer", "prop": "g2_cheer", "exclusiveWith": ["ParamGestureWave", "ParamGestureBowl"] }
  ],
  "motionGroups": ["idle", "Upper Blink", "Upper Nod", "Upper Shake", "Upper TailSwing", "Upper Shy", "Upper Wave", "Upper HeadTilt", "Upper Cheer", "Upper Sway", "招手", "捧饭碗待机", "加油"],
  "expressions": 38,
  "references": ["motions/DeepSeekNiang.upperWave.motion3.json", "motions/DeepSeekNiang.g4_bowl_idle.motion3.json"]
}
```

注意：上例的 excluded 具体 ID 必须由 `physics3.json` 实际解析生成，不可写死猜测；`verified:false` 的骨架参数可以生成实验性动作，但默认不允许作为“已验证真实走路/抓取”能力对外宣称。

### 5.4 所有权与耦合规则

- **口型所有权归 TTS**：`ParamMouthOpenY` 由播放中语音电平驱动（现有 `beforeModelUpdate` 已这样做）；MotionProgram 如需嘴型只能写 `ParamMouthForm`/表情参数，不得覆盖口型开合。
- **眨眼所有权归运行时/模型**：`ParamEyeLOpen/ROpen` 的自动眨眼由程序化层管理；显式 clip 可以短时覆盖（如闭眼哭/眨眼），但需声明并设置优先级与自动回收，避免与眨眼叠加抖动。
- **物理输出参数禁止直接驱动**：由 `physics3.json` 推导输出端；若 LLM 写这些参数，校验器返回 `PHYSICS_OUTPUT`，而不是静默忽略。
- **手势/道具互斥组耦合**：`ParamGestureBowl/Wave/Cheer` 等互斥开关必须“同相位切换 + 成组校验”；`PartOpacity` 类控制若允许，必须与主姿势曲线同相位并限制幅度，否则拒绝。
- **视线/跟随**：`look` 与 `follow` 是基线覆盖层，MotionProgram 显式头/眼曲线需声明 `overrideLook:true` 才允许覆盖，否则优先级低于 baseline；结束时归还。
- **Niang 能力标志**：`freeClip:true`（上半身/表情/参数可生成）；`armControls: parameter-only`（有参数但需实测）；`legControls: parameter-only-unverified`；`arbitraryObjectGrab:false`（只有固定道具表达式，没有任意物体抓取/挂点/IK）。


## 6. 工具暴露机制设计（LLM 如何看见、何时看见、如何反馈）

### 6.1 当前真实机制（必须先对齐）

- **注册方式**：`src/index.js` 使用 `ctx.tools.register({ name, description, parameters, output, execute })` 注册全局工具；`lysmor_live2d` 位于约 L3883。
- **当前 schema**：`parameters.type = "object"`，`op` 是枚举（`OPS`），并含 `action/emotion/name/steps/group/index/priority/params/durationMs/easing/hold/preset/zoom/scale/x/y/follow/note` 等字段；`required:["op"]`，**`additionalProperties:false`**。任何新字段必须显式进 schema，否则模型/宿主会拒绝。
- **当前 description**：`lysmor_live2d` 的 `description` 是一个很长的中文字符串，直接列出所有 op、范围与通话控制会话要求；这既占上下文，也把“动作规则”混进了工具说明。
- **动态发现**：`op=list` 调用 `live2dListPayload()` 返回当前模型真实可用的 motions/expression/params/camera/stage/actions 摘要；LLM 还能调用 `op=params` 直写参数。
- **结果回传**：`execute` 返回 JSON 字符串（经 `toolOutput` 包装），包含 `ok/queued/clientConnected/hint`；目前只返回入队回执，不返回客户端执行确认。
- **可见性与守卫**：`ctx.tools.register` 是全局注册；插件另用 `ctx.tools.guard(createCallControlToolGuard(...))` 约束**会话管理工具**只在当前通话控制会话可用（约 L3389-3402），并在 `adapter.restrictTools` 封装了宿主作用域的 `agent.ctx.tools.restrict({allow})`（约 L1371-1388）。现有 `lysmor_live2d` 本身没有做成按会话/按模型动态隐藏；未绑定会话的提示注入为零（`section.js` 硬约束），但工具是否在模型工具列表里取决于宿主全局注册行为。
- **工具暴露与提示词是两套机制**：工具 schema/description 由宿主提供给模型；`agent/pre-step` / `systemPrompt.section` 决定额外注入什么规则。两者必须同步设计，不能只改提示词不改 schema，也不能只加 schema 不告诉模型何时用。

### 6.1.1 DSH 宿主扩展点核对（权威口径，2026-12-19）

- **按 agent 隐藏工具**：宿主文档 `dsh-doc` 的 `references/practices.md` 明确：`ctx.tools.restrict()` 只能移除工具，且保持 schema 展示、lookup、执行一致；应按 agent 在其 `agent.ctx` 上调用 `restrict({allow})`，并在 `agent/created` 里取得 `agent.ctx`、用 `agent.ctx.effect()`/disposer 随 agent 释放（不能只挂全局导致泄漏）。`ctx.tools.guard()` 只能同步拒绝，适合硬权限拒绝（如控制会话管理工具），不是隐藏工具的主要手段；不要用 `system-prompt/assemble` 增删工具或文本。现有插件已在 `adapter.restrictTools` 封装 `agent.ctx.tools.restrict({allow})`（约 L1371-1388），并在 `src/index.js` 约 L6432 监听 `agent/created` 收集句柄；新设计沿用该纪律。注意 `restrict` 只能整工具移除，不能只隐藏某个 `op`；`op`/字段是否出现在 schema 由启动时插件配置与注册决定。
- **工具生命周期**：DSH 提供 `tools/pre-execute`（可返回 allow/deny/ask）、`tools/execute`、`tools/post-execute`（只转换结果）、`tools/result`（观察最终结果）；同步硬拒绝走 `ctx.tools.guard()`。动作工具校验在 `execute` 内完成后返回 `retry_reason`；账本/审计应监听 `tools/result` 或现有工具执行记录，不要重复包装结果。
- **规则/上下文注入**：稳定文本用 `ctx.systemPrompt.section()`；per-agent 动态上下文用 `agent.inject()`（写入该 agent 收件箱，记录 `agent/inbox/spliced`，进入下一个 admitted step）。现有插件在 `adapter.reinject`（约 L1487-1496）已使用 `agent.inject()`，并注明 `agent.inject()` 不唤醒 agent，定时器起活必须 `agent.followup()`（约 L6427-6430）。`agent/request` 不能修改 request messages；`agent/pre-step` 等 waterfall 不拥有决策时要返回 `next()`，改写 decision 时必须 spread 保留 `startsRequestSeries` 等字段；不得用 `system-prompt/assemble` 增删工具或文本。现有 `agent/pre-step` volatile 路径是兼容实现，P5 新增动作规则优先评估 `agent.inject()`，两者都要有测试。

### 6.2 工具面决策：先单工具扩展，后按证据拆分

| 方案 | 优点 | 风险 | 设计结论 |
| --- | --- | --- | --- |
| A. 单工具 `lysmor_live2d` + 新 op（`rig` / `animate` / 可选 `workshop`） | 现有 LLM 已认识该工具；不新增工具选择成本；守卫/测试/调用记录沿用；旧调用完全兼容 | description/schema 变大；`additionalProperties:false` 需要显式加字段；一个工具承担快慢两类操作 | **P1–P3 采用 A**，控制 description 长度，把详细能力放到 `op=rig`/`op=list` 动态返回 |
| B. 拆分 `lysmor_live2d_motion`（自由动作/工坊） | 工具职责更清晰；可按 feature flag 注册/隐藏；schema 专注列表头结构 | 多一个工具竞争模型注意力；主模型可能忘记新工具；全局注册下难以真正按会话隐藏；工具数量/守卫测试联动 | **仅在 A 的工具选择错误率或上下文占用成为实测问题后，P6 评估拆分**；若拆分必须 feature-gate 且在契约里明确指路 |

推荐采用 **单工具扩展 + 渐进式披露**：

- `lysmor_live2d` 的 `op` 枚举逐步扩为 `list/action/motion/params/look/expression/emotion/perform/camera/stage/reset/rig/animate`（`workshop` 等 P6 再加）。
- 新增字段：`program`（object，承载 MotionProgram）、`dryRun`（boolean，只校验不入队）、`rig` 查询参数（复用 `group` 或显式 `rigGroup`，增加 `detail:"summary"|"full"|"references"`、`limit`；最终字段名在实现时用测试固定，避免复用歧义）。
- `description` 收敛为**短而稳定的工具使用说明**：说明“可控制动作/表情/镜头/站位；先 `op=rig` 查当前模型能力；复杂自由动作 `op=animate`；校验失败会返回 `retry_reason`；系统导演会自动兜底基础动作”。**不在 description 中堆 143 个参数或完整契约**；规则放稳定系统提示（见第 7 节），动态目录放 `op=rig`/`op=list`。
- 按 dsh-doc `tool-design.md`：描述行为与返回，不在 description 堆实现细节或重复规则；参数范围/配对/默认值放在对应参数描述或 schema；关键约束在相关动作前可见；同一事实只说一次；改动前后比较首轮 prompt token。
- 工具结果保持纯 JSON 文本，避免改变现有 `toolOutput` 约定；验证失败的 `retry_reason` 可直接被主模型在同一 step 读取重试。

### 6.3 暴露时序与能力门控

1. **启动时读取配置 + 探测宿主能力**：`live2d.freeMotion.enabled`、`live2d.director.enabled`、宿主是否支持 scoped tools/guard、当前模型是否有 `model.cdi3.json` 与 physics 清单。
2. **基础工具始终可用**：`list/action/expression/emotion/camera/stage/perform/params/look/reset` 保持原样；`rig` 在 P2 上线（只读、即使自由动作关闭也可用于诊断/未来动作）。
3. **自由动作 op 按开关暴露**：P1–P2 期间 `animate` 先只在开发模式/`dryRun` 校验开放；P3 起在 `live2d.freeMotion.enabled=true` 且客户端能力握手成功时开放。**不要用「先注册、执行时报错」来假装隐藏**——description/schema 一旦包含，模型就会尝试；若 schema 是静态注册，开关切换要按宿主插件重载流程生效，并在文档/工具结果里如实说明。
4. **客户端能力握手**：客户端挂载 Live2D 时调用 `/live2d/meta` 或扩展后的 `/live2d/hello` 上报 `protocolVersion`、`supports:["animate","clipMixer","cameraTracks"]`、`modelId`、`modelHash`；服务端保存到 `LIVE2D_CLIENTS`。`op=animate` 若客户端未连接或版本不支持，直接返回 `E_CLIENT_UNSUPPORTED` 并建议回退 `perform/params`，**不把未知 op 留在队列里**。
5. **会话范围**：保持 `section.js` 的零注入边界——未绑定会话不注入动作规则、不启动 L0/L1 自动导演、不做自动兜底；通话控制会话可额外使用 `CALL_CONTROL_PROMPT`；分支会话跳过自动注入与朗读/导演管线（沿用现有 `isBranchSession`/`isTalkActive` 过滤）。按 §6.1.1：宿主确认支持后，在 `agent/created` 捕获的 `agent.ctx` 上用 `agent.ctx.tools.restrict({allow})` 按 agent 隐藏不需要的工具（只能移除工具，schema/lookup/execution 一致；配 `agent.ctx.effect()` 或 disposer 清理）；`ctx.tools.guard()` 仅用于同步硬拒绝（管理工具现有守卫不动）。若宿主版本不提供这些能力，如实记录“全局注册，靠提示与执行期检查约束”，不假装工具已按会话隐藏。
6. **旧客户端兼容**：旧客户端只认识旧 op；服务端按握手版本过滤。P1 先保证旧 op 语义/返回不变；新增 `rig` 对旧客户端无影响；`animate` 只对新客户端入队。

### 6.4 工具结果、重试与可观测反馈

`op=animate` / `op=rig` 结果建议结构（保持向后兼容字段）：

```json
{
  "ok": true,
  "queued": { "seq": 42, "op": "animate", "name": "探头招手", "durationMs": 2600 },
  "validation": { "status": "ok" },
  "clientConnected": true,
  "clientCapabilities": { "protocolVersion": 2, "clipMixer": true },
  "hint": "已入队；下一次客户端推送/轮询执行"
}
```

校验失败示例：

```json
{
  "ok": false,
  "validation": {
    "status": "rejected",
    "code": "OUT_OF_RANGE",
    "retry_reason": "control ParamAngleZ at key 2 value 1.7 exceeds allowed normalized range [-1,1]",
    "path": "tracks[0].keys[2]",
    "availableControls": ["ParamAngleX", "ParamAngleY", "ParamAngleZ"],
    "hint": "请修正后重试；最多重试 2 次；也可改用 op=action"
  }
}
```

- `dryRun:true` 只跑校验编译器，不写入队列、不触发客户端动作；主模型可在真正下发前自检。
- `execute` 不等待客户端渲染完成（避免工具调用卡住模型）；客户端执行后通过 `/live2d/ack` 回传 `seq/turn/step/status/latencyMs`，服务端账本记录 `llm/director/inline/runtime` 来源与实际耗时，供验收与排障。
- 同一 step 最多允许 2 次 `animate` 工具尝试（含失败重试），防止模型在校验失败循环里烧 token；服务端拒绝时返回明确剩余次数/建议回退。
- `op=rig` 输出必须分页/分组控 token：默认 `summary` 只给组名、参数数量、关键能力与示例入口；`detail:"full", group:"ParamGroupSkeleton"` 才返回该组完整定义，单次最多 80 条；完整清单缓存按 `modelHash` 失效。工具结果里放 1–2 个**截断的规范示例**（或 `references` 原始 motion3 摘要），不要把整个 6MB motion 文件塞进上下文。

## 7. 强制模型动作规则注入设计（分层、缓存、边界与旁路）

### 7.1 当前已有注入通道（事实）

| 通道 | 代码位置 | 真实行为/约束 |
| --- | --- | --- |
| 稳定系统前缀 | `src/section.js` `buildSectionText`；`src/index.js` `ctx.systemPrompt.section` order 120 `lysmor:companion`、order 121 `lysmor:call-control` | 每会话冻结、compaction 后重取；已绑定=人格卡+`USAGE_RULES`，理智模式=人格卡+`USAGE_RULES`+`RATIONAL_CONTRACT`；未绑定返回空；order 121 仅当前通话控制会话返回 `CALL_CONTROL_PROMPT`。保护 KV cache 的稳定前缀设计不能随意破坏。 |
| 每步易变尾部 | `src/index.js` `agent/pre-step`（约 L1918）；`appendVolatile`；`src/section.js` `buildVolatileText`/`buildVolatileParts` | 在 `await next()` 得到 `decision.kind==="enter"` 后追加一条 `role:"user"`、`source:{kind:"plugin:dsh-lysmor-companion/volatile"}` 的消息；按整段文本 hash **跨轮去重**；单条上限 1500/2400 字（装配器路径）；`recordInjection` 留审计；未绑定时零注入；理智模式只注入时间锚/模式更正；TALK 会话走独立 `buildTalkPreStep`。 |
| DSH 原生 per-agent 注入 | `agent.inject()`（现有 `adapter.reinject` 约 L1487-1496 用法）；`agent/created` 收集句柄约 L6432 | 写入 agent 收件箱，记录 `agent/inbox/spliced`，进入下一个 admitted step；不唤醒 agent（定时器触发需 `agent.followup()`）。P5 新增动态动作规则优先评估此通道，保留现有 pre-step volatile 作为兼容路径。 |
| 工具 description/schema | `src/index.js` L3883-3912 | 随 `ctx.tools.register` 提供给模型，属于静态工具说明；当前把“通话控制会话每轮必须调用”等规则也写在这里。 |
| 通话控制专用提示 | `src/call-hub.js` `CALL_CONTROL_PROMPT` | 通过 order 121 注入，当前写“每轮至少调用一次 `lysmor_live2d`”；只是软约束且仅控制会话。 |
| 流式与相位信号 | `agent/assistant-stream`（约 L2692）、`session/event`（约 L2736）、`agent/turn-stopping`（约 L2995/L3276） | 现有流式朗读、进度投影、轮末判定与 `autoLive2dForControl` 兜底；能拿到相位元数据与可见文本，不应用于读取隐藏推理正文。 |

### 7.2 注入分层原则：不变的进稳定前缀，变化的进易变尾部

**必须避免的坑**：如果只在 `pre-step` 的 volatile 里注入一段不变的“动作契约”，现有 `appendVolatile` 的 `textFingerprint` 跨轮去重会在下一轮把同一段文本直接跳过；若再遇上下文压缩/裁剪，契约可能消失。因此：

1. **不变的动作契约（短、稳定）** → 新增稳定 `systemPrompt.section`，例如 `name:"lysmor:motion-contract"`，`order:122`，仅在已绑定会话且 `live2d.autonomy.enabled` 时返回文本。与人格卡一样每会话冻结、compaction 后重取；KV cache 只在会话开头/压缩时变化。
2. **动态相位/冷却/当前动作提示** → 优先通过宿主原生的 per-agent 上下文 `agent.inject()`（记录 `agent/inbox/spliced`，进入下一个 admitted step）；如果沿用现有 `agent/pre-step` volatile 装配路径，文本必须包含 `turn/step/phase/最近动作/冷却` 等变化字段，避免与既有整段 hash 去重冲突；单段控制在约 200–350 字内，不能挤掉既有快照/生命/记忆/相关人物；保留现有限长与 `recordInjection` 审计。
3. **能力目录** → 不整段注入。稳定契约只写“用 `lysmor_live2d {op:"rig"}` 查当前模型能力与示例”；`op=list`/`op=rig` 动态返回，避免 143 参数每次进 prompt。
4. **工具 description** → 改短，只保留工具用途、核心调用与失败反馈语义；不要在 description 和稳定契约里重复整段规则，避免上下文膨胀与维护漂移。
5. **不越过现有硬约束**：未绑定的 `sid` 一律零注入；理智模式不得擅自注入情绪化动作契约（建议理智模式下关闭 L1 表达性导演与 sidecar，只保留显式工具控制；L0 是否保留仅做无情绪的微动/眨眼由配置决定，并在验收中明确）。TALK/分支会话沿用各自隔离逻辑。
6. **与 DSH 扩展点对齐**：按宿主文档，稳定前缀用 `ctx.systemPrompt.section()`；动态 per-agent 上下文用 `agent.inject()`（不唤醒；定时器触发用 `agent.followup()`）；`agent/request` 不能修改 request messages；`agent/pre-step` 等 waterfall 不拥有决策时返回 `next()`，改写 `decision` 时 spread 保留 `startsRequestSeries` 等字段；不得监听 `system-prompt/assemble` 来增删工具或文本。P5 先在真实宿主核对 `agent.inject()`/`agent.ctx` 可用性，再决定新动作规则走原生通道还是兼容的 volatile 路径。

### 7.3 稳定动作契约（建议文案，控制在约 300–450 字）

```text
【Live2D 表演契约】
你是这个形象的导演，不必逐帧写动画，也不能只当文字大脑。
- 系统导演层会自动保证基础生命感与相位动作；你负责在需要表达时给出更高优先级的主动作。
- 快速表演：可在正文中用内联标记 `⟦m: think⟧`、`⟦m: nod amp=0.7⟧`、`⟦m: camera preset=face⟧`（仅在宿主已启用标记剥离时可用）。
- 复杂/自由动作：先调用 `lysmor_live2d {op:"rig"}` 看当前模型可用的参数、道具与能力，再一次调用 `lysmor_live2d {op:"animate", program:{...}}`；简单常用动作仍可用 `op=action/expression/emotion/perform/camera/stage`。
- 校验失败按 `retry_reason` 修正，最多 2 次；表达不了就让系统兜底，不要编造不存在的动作或道具，也不要对用户解释这些标记。
- 默认保持镜头稳定、动作克制；不要连续重复同一动作，不要刷屏；用户明确要求静止/隐藏形象/绝对理智时服从用户。
```

说明：最终文案需在产品文案/测试中定稿；`op=animate` 在对应阶段未开启时，契约必须自动去掉该条，避免指向不存在的工具能力。控制会话的 `CALL_CONTROL_PROMPT` 同步改为“内联/工具/导演旁路均可，系统保证有动作；复杂动作用 `animate`；默认 `bust` 稳定”，不再要求“每轮必须调用至少一次工具”作为唯一合规路径。

### 7.4 每步易变尾部注入（建议格式与注入点）

示例（仅示意，实际字段精简）：

```text
【动作相位】phase=thinking · turn=14 · step=2 · source=pre-step
最近动作：none/8s 前（cooldown=ready）。本步可给一个内联动作标记或在需要时调用一次 `lysmor_live2d`；未给出时导演层将接管。
```

- 注入点（首选 DSH 原生）：稳定契约在 `systemPrompt.section`；动态相位段通过 `agent.inject()` 写入该 agent 收件箱（在 `agent/created` 保存句柄；调用时记录 `agent/inbox/spliced`；定时器触发需 `agent.followup()`），仅已绑定、非理智、非分支/TALK 会话生成。兼容路径：现有 `agent/pre-step` 在 `await next()` 得到 `enter` decision 后，通过 `appendVolatile`/装配器追加；此时必须 spread `decision` 保留 `startsRequestSeries` 等字段、非所有者返回 `next()`，并调用 `recordInjection`。
- `turn/step/phase` 来自 payload 与现有 `turnStarted`/`LIVE2D_TURN`；每步文本随 step 变化，不会被 `volatileState` 同 hash 去重；若连续两步状态完全相同可显式允许去重，但稳定契约仍在系统前缀。
- 控制单条长度：若拼入既有 volatile 后触发 1500/2400 上限，优先缩短动作动态段而不是截掉原有生命/记忆摘要；在测试中覆盖“接近上限时注入仍完整或显式降级”。
- 不在 volatile 中写隐藏推理内容、密钥、文件路径或完整参数表；只放动作相位元数据与动作决策提示。

### 7.5 内联动作标记：低延迟通道，但先解决可见文本泄漏

语法（快速动作，不承载复杂 MotionProgram）：

```text
⟦m: think⟧
⟦m: nod amp=0.7⟧
⟦m: camera preset=face zoom=1.2 durationMs=600⟧
⟦m: stage x=0.3 y=-0.1 scale=1.1 durationMs=600⟧
⟦m: stop⟧
```

- 允许的命令：`think/nod/shake/tilt/lookLeft/lookRight/smile/wave/heart/camera/stage/stop` 等短语义；参数仅允许白名单 `amp/preset/zoom/x/y/scale/durationMs`，全部经 `normalizeCommand`/服务端校验并夹紧范围；复杂曲线/多轨必须走 `op=animate`，避免把大 JSON 塞进正文。
- 流式解析：在 assistant-stream 文本增量进入 TTS 与可见输出**之前**用跨 chunk 状态机缓冲识别 `⟦m:` 到 `⟧`；单标记最大 256 字节，超限/未闭合缓冲超时按普通文本处理或丢弃并记录；支持 `⟦⟦m:` 转义字面量。标记本身不入 TTS、不入最终可见文本、不写入记忆。
- **关键风险（必须在实现前确认）**：当前插件能控制 `speakStreamFrame` 进入 TTS 的文本，但 DSH 宿主聊天界面展示的是宿主收到的模型消息；如果宿主不提供助手消息文本改写/渲染钩子，原样标记会出现在聊天记录里，甚至被用户复制。**因此内联标记必须 host-gated**：只有确认宿主支持输出过滤（或通过与用户消息通道隔离的 sidecar 输出来实现）才默认开启；否则 Phase 3 默认关闭内联标记，改由 `lysmor_live2d` 工具或旁路导演下发动作，并在契约中不展示标记用法。不能为了低延迟让用户看到内部协议。
- 非法标记：静默丢弃并记一条 `inline.rejected` 元数据（不含正文），不向用户刷错误；LLM 若反复输出非法标记，下一轮稳定契约已告知可用命令，或退回工具方式。

### 7.6 真正“强制 LLM 参与”：旁路动作导演（plugin-owned）

**为什么需要**：DSH 主模型的一次生成如果没调用动作工具，插件通常无法在同一 step 内强制它再生成一次 tool call；`tool_choice` 是否可用取决于宿主/模型服务。要获得“每段思考/每句回复都经过 LLM 动作决策”的确定性，应由插件发起一个**独立、受约束、可超时降级的动作导演调用**，而不是和主模型自觉硬碰硬。

设计：

- **配置**：`live2d.director.mode = off | runtime | hybrid | sidecar`（默认 `hybrid`：L0+L1+主模型契约+兜底；`sidecar` 额外启用旁路；`runtime` 不依赖主模型工具；`off` 仅旧行为）。`provider/model/timeoutMs/maxTokens/maxCallsPerTurn` 可配置；没有可用模型或开关关闭时绝不发起外呼。
- **输入最小化**：仅传 `phase/turn/step`、用户最后一条可见消息（截断且脱敏，≤400 字）、当前可见回复文本片段（≤600 字，若有）、模型画像摘要（能力/道具，不含完整 143 参数）、最近动作与冷却、时间。**绝不传隐藏 reasoning 正文、系统提示、密钥、历史隐私**；旁路日志只记元数据/错误码。
- **强制结构化输出**：优先使用提供方支持的 `tool_choice` 强制调用单个 `submit_motion_plan` 工具或 JSON Schema 结构化输出；输出 `{phase, emotion, clip? or quickCue, note}`，由同一校验编译器验证；不合法重试 1 次；仍失败 → 规则导演接管。若提供方不支持任何结构化强制，只允许在“结构化输出仍能被严格校验”模式运行并标记为 best-effort；不得依赖自由散文解析。
- **触发点与预算**：`thinking` 进入时（可与主模型并行，不阻塞首字）；`speaking` 的句界/情绪拐点（只消费可见文本/TTS 句子，不消费隐藏思考）；工具调用开始/结束；`turn-stopping`。每轮最多 `maxCallsPerTurn`（建议 4，按配置）；同一会话同时最多 1 个在途请求；新相位/新 turn 取消旧请求；超时（thinking 预算约 600–900ms，句界约 400ms）即回退规则导演；熔断：连续 3 次超时/非法则本会话冷却 30s。
- **优先级与冲突**：主模型显式动作（工具或合法内联标记）优先级高于旁路；旁路只在该 phase/step 没有主模型明确动作时补充（或做低幅度叠加）；同一参数轨冲突按运行时优先级/淡入淡出解决；`turn` 不匹配/过期 TTL 的旁路结果丢弃。
- **延迟与费用**：旁路只用于有形象且已绑定/允许的会话；默认 hybrid 不增加额外模型调用；sidecar 模式下必须显示预算/可关闭；首字上屏不被旁路阻塞；超时结果不排队补播。
- **诚实边界**：旁路导演是插件自有的 LLM 调用，结构化强制只在所用 provider 支持时成立；对 DSH 主 agent 会话，本设计不承诺宿主层面强制其调用 `lysmor_live2d`——只承诺契约注入 + 合法输入解析 + 运行时 L0/L1 兜底。

### 7.7 规则注入与强制的验收

- 稳定前缀：绑定且开启 autonomy 时包含动作契约；未绑定/关闭/理智模式按约定不出现表达性动作契约；compaction 后重取仍包含；`recordInjection` 有记录。
- 易变尾部：包含当前 `turn/step/phase`；连续多轮不会因整段 hash 去重而丢失（契约在稳定前缀，动态段随 step 变化）；长度上限/截断有测试；不污染原有生命/记忆摘要。
- DSH 扩展点校准：若采用 `agent.inject()`，验证日志 `agent/inbox/spliced`、进入下一 admitted step、不唤醒语义与清理；若沿用 `agent/pre-step` volatile，验证 spread `decision`/`next()`/disposer 与既有约束；禁止用 `system-prompt/assemble` 增删工具或文本。
- 工具暴露：`op` 枚举、`program`/`dryRun` 字段与 description 一致；关闭 freeMotion 时模型看不到/无法成功调用 `animate`（schema 静态注册时需在部署说明写明重载生效）；旧客户端拒收 `animate` 有明确错误码。
- 内联标记：跨 chunk 解析、转义、超长/未闭合、非法命令、TTS/可见文本不泄出；在宿主不支持输出过滤时默认关闭并写入自审记录。
- 旁路：合法计划经编译器通过；非法/超时回退规则导演；不读取 reasoning 正文；预算与熔断生效；取消/过期结果不执行。


## 8. MotionProgram / MotionClip / 实时 cue 协议

### 8.1 MotionProgram（一次自由动作/多轨编排）

```json
{
  "schemaVersion": 1,
  "name": "探头招手再退回",
  "durationMs": 2600,
  "loop": false,
  "fadeInMs": 200,
  "fadeOutMs": 300,
  "priority": 2,
  "tracks": [
    { "control": "ParamAngleZ", "blend": "additive", "keys": [[0, 0, "linear"], [0.2, 0.7, "easeOut"], [0.55, 0.4, "linear"], [0.8, 0.2, "linear"], [1, 0, "linear"]] },
    { "control": "ParamArmRA", "blend": "override", "keys": [[0, 0, "linear"], [0.25, 0.8, "easeOut"], [0.6, 0.6, "linear"], [1, 0, "linear"]] },
    { "control": "ParamEyeLOpen", "blend": "additive", "keys": [[0, 0], [0.3, 0], [0.42, -0.9], [0.55, 0], [1, 0]] }
  ],
  "stageTracks": [
    { "property": "x", "from": -0.9, "to": -0.2, "start": 0, "end": 0.35, "easing": "easeOutCubic" },
    { "property": "scale", "from": 0.95, "to": 1.05, "start": 0, "end": 0.35, "easing": "easeOutCubic" },
    { "property": "x", "from": -0.2, "to": 1.0, "start": 0.65, "end": 1, "easing": "easeInCubic" }
  ],
  "cameraTracks": [
    { "property": "zoom", "from": 1, "to": 1.18, "start": 0, "end": 0.4, "easing": "easeOutCubic" },
    { "property": "x", "from": 0, "to": 0.18, "start": 0.1, "end": 0.6, "easing": "easeInOutCubic" }
  ],
  "events": [
    { "at": 0.12, "op": "expression", "name": "smile" },
    { "at": 0.68, "op": "expression", "name": "smile" }
  ]
}
```

字段约束（默认值，可在配置中收紧；最终以校验器与 Rig Catalog 为准）：

| 字段 | 约束 | 说明 |
| --- | --- | --- |
| `schemaVersion` | `1` | 协议版本；不匹配拒绝 |
| `name` | 字符串 1..64，可选；用于审计/工坊名称 | 不参与执行；工坊保存时需唯一/哈希 |
| `durationMs` | 500..8000（实时 cue 300..5000） | 单段时长；更长动作拆段/循环需显式声明 |
| `loop` | boolean，默认 false | 循环动作视为状态，不得阻塞更高优先级；限时/可取消 |
| `fadeInMs/fadeOutMs` | 0..1000 | 首尾淡入淡出；fadeOut 结束时恢复基线 |
| `priority` | 0..3；控制类默认 2，导演类 1，L0=0，reset=3 | 与现有 `motion` priority 规则对齐 |
| `tracks` | 1..24 条（实时 cue 1..40）；每条 3..24 关键帧（实时 3..64）；总关键帧 ≤256（实时 ≤512） | PromptSoul 风格上界；防止上下文/帧循环爆炸 |
| `tracks[].control` | 必须存在于当前 Rig Catalog 且 `drive:"normal"` 且 `owner` 允许 | 原始参数 ID 或 catalog 语义别名；禁止未知/物理输出/未开放控制 |
| `tracks[].blend` | `additive` / `override` | 归一化值 0=neutral；see §9.2 映射 |
| `tracks[].keys` | `[t, v, easing?]`，t 首=0、末=1 严格递增；v∈[-1,1]；首尾 v=0，中间至少一个 | 实时 cue 同样首尾归零；单值点必须明确 easing |
| `stageTracks` | property∈`x/y/scale`；from/to 在现有范围；start/end∈[0,1]，end>start；easing 白名单 | 与动作共享归一化时间轴；最终夹紧现有 `STAGE_RANGES` |
| `cameraTracks` | property∈`zoom/x/y`；from/to 在现有范围；同上 | `preset` 切换走 events/step 或独立 `presetTransition`；不得越界 |
| `events` | 可选；at∈[0,1]；仅白名单 `expression`/`emotion`/`preset` 等短事件；参数耦合由校验器检查 | 用于道具/表情切换；不得含可执行内容/URL |

### 8.2 实时 cue（NDJSON / 浏览器内存态）

```json
{"type":"cue","seq":1,"durationMs":1400,"fadeInMs":150,"fadeOutMs":200,"tracks":[{"control":"ParamAngleZ","blend":"additive","keys":[[0,0],[0.3,0.65],[0.7,0.4],[1,0]]}]}
{"type":"cue","seq":2,"durationMs":900,"tracks":[{"control":"ParamEyeLOpen","blend":"additive","keys":[[0,0],[0.2,-0.85],[0.5,-0.85],[1,0]]}]}
{"type":"done"}
```

- 每批最多 3 个 cue；可验收的 `op=animate` 既可接受单个 MotionProgram JSON，也可接受 `{cues:[...]}` 数组统一编译；实时 NDJSON 主要给未来流式输出/旁路导演使用，先走内存、结束恢复基线、**不写入任何模型文件**。
- 实时 cue 数值同样归一化；首尾 `[0,0]`，中间非零；持续时间结束后自动淡出/清理；`done` 只表示本次输出结束，不自动取消仍在播放且带 `loop` 的状态。
- 超出上限的 cue 整段拒绝（不截断后假装成功）；错误码带 `cueIndex`/`path` 便于重试。

### 8.3 与现有 `params` / `perform` 的关系

- 现有 `op=params`（最多 32 参数、单段时长上限 10s、单/多参数写入）保留为低层直写/调试接口；新自由动作优先 `op=animate`，因为后者有模型画像校验、多轨、混合优先级、镜头/站位同轴、失败反馈与回收。
- `op=perform` 保留为简单有序步骤（1..8步、`delayMs`）并继续兼容；**新语义动作不应继续用 perform 堆宏**。将来 `perform` 可以接受 `animate` 步骤，但需版本校验；P1 先不改变既有语义。
- `camera`/`stage` 现有即时 op 保留；新增 `durationMs`/`easing`（或 `animate` 轨道）是向后兼容的扩展。

## 9. 校验器 + 编译器（失败要可解释、可重试）

### 9.1 管线

```text
raw JSON (tool/op animate or director)
  → schema/类型/长度/枚举检查
  → 控制存在性 + 归属/物理排除/手势耦合检查
  → 数值范围 + 归一化映射 + 时间单调/首尾归零/显著性检查
  → stage/camera 范围与时间轴检查
  → compile：内部 Clip（归一化曲线 + 原始值映射元数据 + 时间轴）
  → 校验失败：{ok:false, code, retry_reason, path, allowed?}（仅有限信息，不回显全 prompt）
```

### 9.2 归一化与混合语义（必须先定义清楚）

- 对每个 control，Rig Catalog 给出 `neutral/min/max`。归一化值 `v ∈ [-1,1]` 映射为目标参数值：
  - `target(v) = neutral + v * (v >= 0 ? (max - neutral) : (neutral - min))`，再夹紧 `[min,max]`（若有更保守的 catalog safeMin/safeMax 则用安全范围）。
  - `blend:"override"`：写入 `target(v)`，但结合进出淡入与混合权重 `w` 做 `base + (target - base) * w`，避免硬跳。
  - `blend:"additive"`：写入 `base + (target(v) - neutral)`，最终 clamp；`v=0` 时零增量。
- 例：`ParamAngleZ` 范围 `-30..30`、neutral=0，`v=0.7` → +21°；`ParamEyeLOpen` 范围 `0..1`、neutral=1，`v=-0.9` → target 0.1（闭眼方向）；`additive` 在 base 1 时加 `(0.1-1)= -0.9` → 0.1。
- 运行时按优先级叠加：同一 control 的高优先级层覆盖/相加由 `blend` 决定；audio/mouth、自动眨眼和 physics 所有权优先级单列（见 §10、§11）。

### 9.3 错误码与重试原因（节选）

| 错误码 | 触发 | 给 LLM 的 retry_reason 示例 |
| --- | --- | --- |
| `SCHEMA_INVALID` | 缺少字段/类型错/未知顶层字段 | 缺 `tracks`；`keys` 必须是 `[t,v,easing?]` 数组 |
| `UNKNOWN_CONTROL` | control 不在 catalog | 当前模型无 `ParamTail`；可用控制请查 `op=rig` |
| `PHYSICS_OUTPUT` | 写入 physics 输出参数 | 该参数由物理驱动；请改驱动主姿态参数或相关参数 |
| `UNOWNED_OR_LOCKED` | 写口型/眨眼/视线未授权或 PartOpacity 直写 | 口型归 TTS；请改用 `ParamMouthForm`；PartOpacity 不可直写 |
| `OUT_OF_RANGE` | 归一化/原始范围越界、camera/stage 越界 | `zoom` 1.8 超过 0.6..2.2 或安全范围 |
| `TIME_INVALID` | t 非单调、首尾不是 0/1、start>=end | 第 2 条 track 的 keys 时间倒退 |
| `ENDPOINTS_NONZERO` | 首尾未回到 0（实时/自由 cue 规定） | 首帧必须为 0；请在尾部补 [1,0] |
| `TOO_FLAT` | 所有轨迹几乎为零或远低于显著性阈值 | 动作幅度不足；请明确主控参数与非零峰值 |
| `GESTURE_CONFLICT` | 互斥手势/道具同时置 1 或非同相位切换 | `ParamGestureBowl` 与 `ParamGestureWave` 互斥，需成组切换 |
| `LIMIT_EXCEEDED` | 轨道/关键帧/时长/事件数超上限 | 最多 24 tracks、256 keys、8000ms |
| `UNSUPPORTED_SEMANTIC` | 目标语义需要模型没有的 rig/道具（例如任意物体抓取/全身走路但能力未验证） | 当前模型仅支持上半身参数与固定道具开关；不支持任意抓取/全身步态；返回 supportedProps |
| `FEATURE_DISABLED` | 配置未开 freeMotion / 客户端版本不匹配 | `animate` 当前未开启或客户端不支持 clipMixer |

### 9.4 语义显著性校验（不要只做格式校验）

- 格式合法 ≠ 看起来像那个动作。对带语义的工坊动作（如 `nod`、`wave`、`tilt`、`cheer`、`bowl`）要求声明或推导关键控制组的最小峰值；例如 `nod` 需要 `ParamAngleY` 类俯仰曲线有足够幅度；`wave` 需要手/臂或对应手势参数有非零曲线；阈值按 Rig Catalog/既有 motion3 观察到的基础幅度设，不写死一个任意数字。
- 常用动作表/模型自带 motion 作为参考基线；校验器只做结构与显著性初筛，**最终以真实渲染视觉验收为准**。显著性阈值过高会误拒细微表情，过低会放行无效动作；因此：先在真实浏览器跑黄金样例校准，阈值可配置，拒绝时给出可读原因而不是静默改值。
- 表达不了的目标（模型没有骨骼/道具/美术部件）必须返回 `unsupported` 带缺失能力说明与替代建议（如用 `stage/camera` 近似），不能生成垃圾曲线冒充。

### 9.5 编译器输出与运行时输入

- 编译产物是**纯内部数据**（非模型文件）：`{id, source, priority, durationMs, loop, fadeInMs, fadeOutMs, tracks:[{controlIndex, blend, keys:Float32Array/int pairs, easingTable}], stageTracks, cameraTracks, events}`；所有参数 ID/范围在编译期解析成 catalog 索引与映射表，客户端热路径不再查模型字符串。
- 每个 clip 带 `turn/step/seq/expiresAt/source` 元数据；服务端编译（或客户端再次轻量校验）保持一致；客户端对未知 control 丢弃并上报 `UNKNOWN_CONTROL`，不让脏数据进 `setParameterValueById`。
- 采用确定性采样：给定本地时间 t（ms）可用纯函数 `sampleClip(clip, tMs, baseValues)` 计算目标值；便于单元测试/离线验证，不受浏览器时钟抖动。

## 10. 运行时混合器、镜头/站位时间轴与生命周期

### 10.1 `beforeModelUpdate` 合成顺序（目标架构）

现有引擎（`src/client.js` 约 L3994-4061）顺序是 look → preset → hold → anims → 口型/look最后；目标改为显式分层、所有权优先（从低到高写入，后写覆盖）：

1. 模型原始 motion / base pose（保留现有 `model.motion`）。
2. **L0 程序化生命层**：极低幅度 additive（呼吸、眼球微扫视、尾巴/身体轻摆、眨眼）；不覆盖高优先级显式控制。
3. **L1 导演层 clip**（priority 1）：相位姿态、句界手势；按冷却调度。
4. **L2 LLM clips / 自由动作 / perform**（priority 2）：override/additive 按层混合；保留现有 preset/hold/anims 兼容层，统一到同一个采样器。
5. **视线/头部覆盖**：显式 `overrideLook` 或 `look`/`follow` 按约定处理；默认 look 基线不完全压掉表情/肢体。
6. **口型所有权**：TTS 播放电平驱动 `ParamMouthOpenY`；静音归零后不压嘴型；自由 clip 不得写口型开合。
7. **收尾**：对全部写入 clamp 到模型/安全范围；更新淡出/过期/回调；物理层在之后正常计算。

### 10.2 时间轴、淡入淡出与打断

- 时钟：客户端用单调 `performance.now()` 作为视觉主时钟；说话句界如需要与 TTS 对齐，可把 `AudioContext`/播放器的已播时间映射到同一时间轴，避免 `Date.now()` 回拨与标签页节流造成跳变。
- clip 状态：`queued → validated → sent → running → completed | cancelled | expired | failed`；客户端执行后 ack；重复 seq 幂等忽略。
- 淡入/淡出：`fadeInMs/fadeOutMs` 在层权重上平滑；新 clip 抢占同 control 时旧 clip 走短 fadeOut（默认 120ms）或被取消；不同 control 可并行叠加但受全局轨道/CPU 预算限制。
- 过期与回放：director 相位 cue TTL 约 1500ms，自由 clip TTL 约 15000ms，旧式简单命令保留现有 120s 离线队列；页面刚打开不补播旧 turn 的动作（沿用当前 `seen==null` 不回放策略）；携带 `turn/step/sid` 的 cue 校验会话与轮次，不匹配丢弃。
- `reset` / 用户要求停止：优先级 3，立即取消所有 clip 定时器、清 hold/look/preset、清 L0 显式覆盖并恢复基线；镜头/站位复位默认 `bust`；旧 `perform`/clip 迟到回调用 generation 令牌丢弃（沿用现有 `performGen` 思路）。
- 标签页隐藏/弹窗收起：暂停或大幅降低 L0/L1 自动动作频率；不累计待播自动 cue；用户重新打开时回到当前相位静息而不是补演；显式工具命令可按现有策略打开弹窗。

### 10.3 镜头/站位轨道（让 `approach/retreat` 真正连续）

- 现有 `LIVE2D_STAGE.cam = {preset, zoom, x, y}`、`place = {x, y, scale}`；运行时对 `cameraTracks/stageTracks` 在归一化时间 `u` 采样插值：`zoom/x/y/scale` 线性或 cubic-bezier 缓动，最终夹紧 `CAMERA_RANGES`/`STAGE_RANGES`。
- `preset` 变化：正在显示的 `visibleH/top` 不硬切，用 200–300ms 在两个 preset 之间插值（或 `presetTransitionMs`），除非 `durationMs=0` 的显式 reset；轨道结束停在最终态，若 clip 有 `restore:true` 则淡回基线（默认 false，镜头/站位是导演有意安排的镜头语言）。
- 轨道与参数轨共用 `clip` 时间轴；打断时旧轨停止写入，新的 camera/stage 轨道接管；帧率无关，`live2dStageFit()` 每帧只算一次投影；DOM 属性 `data-lysmor-live2d-*` 继续记录当前实际值便于验收。
- 复合动作示例：`stageTracks` 让 `x:-0.9→-0.2`、`scale:.95→1.05`，同时 `ParamArmRA` 抬起 + `ParamAngleZ` 歪头 + `camera zoom 1→1.18`，即可表达“从左边探头招手”；是否像走路要看是否叠加并经视觉验证的腿脚步态（见 §12）。

### 10.4 性能与生命周期

- 编译后 clip 定长数组/索引，热路径无 JSON.parse、无字符串查找；每帧轨道采样 O(clips×tracks×keys) 有界（默认总时长 ≤8s、轨道 ≤24、总 keys ≤256）。
- 60fps 下目标 <2–4ms/帧 JS 开销；用 `requestAnimationFrame` 已有循环，不新起多个定时器；clip 结束从队列移除，事件/回调解绑；模型卸载/弹窗重建时清理全部 timer/clip/hook。
- 无新依赖（不把 pixi 换成别的 runtime）；保留现有 `c_0120` 回退与 `deepseek-niang` 模型加载逻辑；freeClip 仅在模型 catalog 支持时启用。

## 11. 主动性 L0/L1 导演状态机、相位事件与账本（强制的落点）

### 11.1 L0 程序化生命层（客户端确定性）

- 绑定到客户端 `beforeModelUpdate`，不依赖宿主/LLM/网络；弹窗可见且模型加载即运行。
- 组成（全部从当前 Rig Catalog 校验）：呼吸（极低幅度胸/身曲线，若参数存在）、自然眨眼（2.5–6s 随机间隔，覆盖 `ParamEyeLOpen/ROpen` 的短暂闭合）、眼球微扫视（`ParamEyeBallX/Y` ±小数）、尾巴/身体轻摆（极低幅度）、待机微动；现有 `beforeModelUpdate` 里已有口型逻辑，不要重复写。
- 约束：L0 只写 `drive:"normal"` 且未被高优先级显式覆盖的参数；幅度小到不干扰主 clip；尊重 `prefers-reduced-motion`/弹窗隐藏/理智模式配置；绝不访问网络或推理文本。
- 它保证“任何时候都不僵”，但**不负责语义动作**（不会自己拿起/走进）；语义由 L1/L2 负责。

### 11.2 L1 导演状态机（宿主确定性）

状态：`idle / listening / thinking / tool / speaking / settle / interrupted`（可按实际事件细分，但客户端只消费有限枚举）。

| 相位 | 进入信号（现有钩子/事件） | 自动动作（低优先级 priority 1，受冷却） | 退出 |
| --- | --- | --- | --- |
| `idle` | 无活动 turn / settle 超时 / 页面空闲 | 仅 L0；可低频 idle 变体（15–30s 一次、可关） | 新一轮/用户说话 |
| `listening` | 通话中用户说话/ASR 活跃/TTS 停顿 | 身体朝前/轻微点头/注视；不抢话 | 用户停顿/模型开始 |
| `thinking` | `agent/pre-step` enter、`assistant-stream` 开始但尚无可见文本、或 reasoning 相位元数据 | 进入即发思考姿态（如 `think` preset + 眼神/歪头，约 600–1500ms）；若 800–1200ms 无新事件，轮换第二个思考小动作（歪头→看左→轻点） | 首个可见文本（→ speaking）、工具开始（→ tool）、轮末（→ settle） |
| `tool` | `session/event` 的 tool/call、`toolRunning`、工具调用帧 | “查一下”小点头/视线转向；同 turn 内工具循环不重复同一动作 | tool/result（回 thinking 或继续）、speaking |
| `speaking` | 首个 text-delta / TTS 播放开始 / 控制会话口语输出 | 口型由 TTS 电平驱动（现有）；句界手势：疑问句 tilt、感叹句 nod/cheer 小幅度、陈述句轻微呼吸；避免每句都弹；LLM 显式动作优先 | 文本/语音结束 → settle；用户插话 → interrupted |
| `settle` | `agent/turn-stopping` / TTS 播放结束 / 轮末 | 若本步账本 `used=false` 且没有 L0/L1 动作记录，按可见文本情绪兜底一次（`autoLive2dForControl` 扩展为所有绑定会话）；1–2s 后回 idle | 新 turn / idle |
| `interrupted` | 用户声学 barge / `cutSpeech` / 明确取消 | 立刻停当前 TTS/动作队列中自动项（保留显式 reset），小惊讶/看向用户；短冷却后回 listening/idle | 用户停顿 / 新 turn |

事件映射落地：

- `agent/pre-step`（L1918）：每个 model step `enter` 时令 `turn/step` 递增、重置本步动作账本、进入 `thinking` 并向客户端发 `avatar/phase`；现有 `LIVE2D_TURN` 从“通话控制会话轮末兜底”升级为通用账本（保留旧字段兼容）。
- `agent/assistant-stream`（L2692）：只消费帧/块元数据与可见文本流；`start` 保持/进入 thinking；首个可见 text-delta → speaking；tool-call-delta → tool；`end` → settle；现有 `speakStreamFrame` 继续负责 TTS；**不读取、不存储 reasoning 正文**，只把 reasoning 相位当 `thinking` 心跳（若宿主只给文本块类型，不转发内容给导演/旁路）。
- `session/event`（L2736）：`turn/start`、`tool/call`、`tool/result`、`turn/end`、错误/重试等更新相位；分支会话、TALK 会话沿用现有跳过逻辑。
- `agent/turn-stopping`（L2995/L3276）：检查本步/本轮账本，按需兜底收尾动作、写审计元数据、设置 settle；`isTalkActive`/`isBranchSession` 仍跳过。
- 通话/TTS 事件：`SPEECH` 播放/played/cut/speechGate 等驱动 listening/speaking/interrupted；口型仍由现有 RMS 逻辑执行，不重复造轮子。

### 11.3 动作账本与优先级/冷却

`LIVE2D_TURN` 目标结构（内存态，不写磁盘正文）：

```text
sessionId -> {
  turn, step, phase, streaming, toolRunning,
  used, explicitEmotion, auto,               // 兼容现有字段
  sources: { llm, inline, director, runtime }, // 计数
  lastActionAt, lastActionKey, cooldownUntil,
  history: [{ seq, source, op, controlSummary, at, ack? }] // 最近 20 条元数据
}
```

- 优先级：L0 `0`；L1 导演与 sidecar `1`；主模型显式工具/内联合法动作 `2`；`reset`/用户停止 `3`。高优先级抢占低优先级同 control；低优先级不能覆盖正在执行的高优先级显式动作，除非显式动作结束/取消。
- 冷却/限频默认（可配置）：同一语义动作冷却 1500ms；导演自动手势每句最多 1 次、每 2.5s 最多 1 次；每轮自动大动作最多 2 次；全局最多 6 个自动动作/10s；同动作不连续重复；短思考心跳至少间隔 800ms。
- 无客户端在线（`clientConnected=false` 且超过 5s）时 director 自动 cue 不积压、直接丢弃；显式工具命令按现有策略保留（简单命令 120s），但 `animate` 类仅保留短 TTL（约 15s）并需客户端能力匹配。
- 会话隔离：多标签页/多会话只由当前匹配 `sid` 的激活弹窗执行；分支/TALK 会话不进入自动导演；旧 turn 的迟到 cue 按 `turn/step/TTL` 丢弃。

### 11.4 相位事件传输：SSE 推送为主，轮询兜底

- 现状：客户端 `pollActions` 每 **800ms** 拉 `/live2d/actions?since=`；`/voice/events` SSE 已用于 work/speech 事件；客户端动作执行无 ack。
- 目标：扩展现有 `eventBus`/SSE 通道（或新增 `/live2d/events` SSE），推送事件：
  - `avatar/phase`：`{sessionId, turn, step, phase, since, ttlMs, seq}`；驱动客户端 L1 本地相位与即时姿态（低延迟，首 token 前就能开始思考姿态）。
  - `avatar/cue`：`{sessionId, turn, step, seq, source:"director", priority:1, ttlMs, clip}`；内容与 `/live2d/actions` 同一协议。
  - `avatar/cancel`：`{sessionId, turn?, seqs?, reason:"turn-end|interrupted|superseded"}`。
  - 保留 `/live2d/actions` 轮询 800ms 作为断线/旧客户端兜底；队列统一由服务端 `seq` 单调分配，重复 seq 幂等。
- 客户端收到 SSE 先校验 `sessionId` 与当前会话；切换会话/断线重连需补拉 `since` 的未过期显式命令，但不补播过期自动 cue；现有 EventSource 重连/轮询降级策略沿用并补测试。
- 延迟目标：SSE 正常路径客户端应用 <100ms（同机）；轮询兜底最坏约 800ms+请求时间。**未实现 SSE 前不得在文档/验收中宣称 <200ms 保证**。

### 11.5 观测与隐私

- 账本/日志只存：动作 op/来源/seq/耗时/是否 ack/错误码/相位与 turn/step；不存用户正文、不存 reasoning、不存完整参数曲线（调试模式需用户显式开启并本地脱敏）。
- 可观测端点（owner-only）：`/live2d/status` 或现有诊断工具可返回当前模型、capacities、connected clients、最近拒绝原因计数、导演相位；不暴露消息文本。
- 隐私红线：`agent/assistant-stream` 的 reasoning 只当相位信号；旁路导演只用可见文本片段；不向第三方发送隐藏推理或系统提示；所有动作存储都在本地。

## 12. 复杂交互语义与动作工坊

### 12.1 走进 / 远离 / 入画 / 出画

- 首选实现：`stageTracks`（x/y/scale）+ `cameraTracks`（zoom/x/y）在同一 clip 时间轴内带 `durationMs` + 缓动；默认镜头 `bust` 下通过 scale/位移制造走近/远离的透视变化，产生平滑连续效果。
- 如果未来验证了 Niang rig 的腿脚/身体骨架表现：可在同一 MotionProgram 叠加 `ParamLegLA/LB/FootL`、`ParamLegRA/RB/FootR`、`ParamBodyAngle*`、手臂摆动形成步态；在通过真实浏览器逐帧视觉验收前，catalog 标 `legControls:"parameter-only-unverified"`，只能作为实验动作，不得默认标为“真实走路”。
- 无步态验证时文案/能力说明应称“镜头/站位靠近/远离（步态未启用）”，而不是“走路循环”。

### 12.2 拿起 / 放下（固定道具，不装作任意抓取）

- **当前能力边界**：Niang 只有固定道具/饰品开关（`g4_bowl` 捧饭碗、`acc_rice` 饭粒、`acc_basin` 铁盆、`acc_chef` 厨师帽、`acc_glasses` 眼镜、`acc_clip` 鲸鱼发夹等）与 `ParamArmLA/LB/HandL`、`ParamArmRA/RB/HandR`、`ParamGestureBowl/Wave/Cheer` 参数；没有任意物体图层、手部挂点或 IK，也没有现成的拿起/放下 motion 文件。
- 实现路径（P6 实验）：LLM/planner 把“拿起饭碗”编译为语义动作计划：
  1. 目标道具必须在 `supportedProps` 中；否则返回 `unsupported` 并列出可用道具/替代（如只做表情或空手手势）。
  2. 手臂/手参数曲线（从静息到抓取/抬起、停留、放回放下）+ 头部/视线跟随 `ParamAngle*`/`ParamEyeBall*` + 道具状态切换（`g4_bowl` 或 `ParamGestureBowl` 与互斥手势按相位成组切换）+ 可选 `捧饭碗待机` 参考 motion 混合。
  3. 校验器检查互斥手势、手臂范围、口型/眨眼所有权、首尾归零/停留；编译器输出 clip；必须先 `dryRun` + 预览。
  4. 真实浏览器/插件弹窗逐帧视觉验收：道具是否真的出现/消失、手臂是否像抓取/放下、是否穿模/抖动；验收不通过则保持 `experimental`/拒绝，不向用户宣称已支持。
- **任意物体抓取/放下**：当前 rig 无法凭空生成未绑定物体、碰撞或 IK；需要新增模型部件/挂点/物理或迁移到 VRM/3D + 交互资产，不能靠参数曲线硬编。

### 12.3 全身自由动作 / 长时间连续动作

- 现有 Niang 的随包动作是上半身/待机/手势；自由 MotionProgram 能在这个 rig 的 143 个参数上做大量上半身/表情/身体角度/手臂/镜头/站位组合，但“全身跳舞/跑步/复杂手物交互”仅在 rig 的美术部件、腿脚骨架、物理与绑定支持且通过验证时才可能。
- 若产品最终需要真正完整的全身运动、IK、多物体交互：架构上的 MotionProgram/Rig Catalog/Validator/Mixer 可以保留，但**模型侧需要迁移到支持全身骨骼/道具的 VRM/3D 或扩展 Live2D rig**；这是另一个模型资产项目，不在本插件里用提示词伪装。

### 12.4 动作工坊（持久化新动作，可选 Phase 6）

- 流程：LLM 输出 MotionSpec（同 MotionProgram schema，更严格：时长 500..8000ms、fade 200..500ms、1..24 tracks、每条 3..24 keys、总计 ≤256、首尾 0、中间非零、status=ok|unsupported）→ 校验 + 显著性 → 真实渲染预览 → 存入插件本机。
- 存储位置：`~/.dsh/lysmor-companion/live2d-motions/<modelId>/<sha256>.json` + 索引（名称/来源/创建时间/modelHash）；**不要写进 `assets/live2d/model/deepseek-niang/`**——它是 gitignore 的临时模型目录，`fetch-test-avatar.mjs --force` 会整体重建，且不得把生成内容提交/进 npm。
- 加载：运行时直接从插件状态的内部 clip JSON 播放，不需要修改 model3 或重载模型；如需导出为 `.motion3.json`，由用户显式触发导出到本地独立目录，写自有动作组命名空间（如 `PluginAuto_<hash>`），绝不覆盖上游文件；`fetch-test-avatar --force` 不会删除插件状态目录。
- 管理：列出/删除/禁用；上限（如 200 条或 50MB，LRU 淘汰最旧未使用）；迁移到另一模型时校验 modelHash/控制范围，不兼容则禁用并提示；所有文件仅本机、可删除、不联网上传。


## 13. 实施阶段 P0–P7（全部阶段、依赖、交付物、验收、回滚）

```text
P0 基线与夹具
  → P1 协议/混合器/传输底座
       → P2 模型画像 + 校验编译器
            → P3 自由动作实时生成（工具接口）
            ↘ P4 生命层 + 导演状态机 + 事件推送
                 → P5 强制规则注入 + 内联标记(host-gated) + 旁路导演
                      → P6 动作工坊持久化 + 复杂交互语义验证
                           → P7 灰度上线、观测、回滚收口
```

P4 只依赖 P1 的事件/运行时底座，可与 P2/P3 并行开发；P5 依赖 P4 的相位账本与 P3 的自由动作校验。每个阶段都必须独立可关闭，不能把后续阶段的能力提前写进验收。

### P0 基线、夹具与文档冻结

- 目标：把当前基线固定成可回归起点，不新增功能。
- 现状基线：提交 `79c7201`；Node 全量 1121 tests / 1120 pass / 1 skipped；Python `tests` 564 OK、`tests_py` 35 OK；Node 构建 `node build.mjs` 后 `lib` 同步；`npm pack` 123 files 且模型文件 0 命中；真实 Chrome 252×236 取景截图与数据在本地 `.out/live2d-verify/`。
- 交付物：现有 `tests/live2d*.test.mjs` 保留；记录当前工具 schema/description、`LIVE2D_TURN` 字段、hooks 接线、800ms 轮询、SSE 现有点位；准备不含大模型的合成 fixture（迷你 cdi3/physics/model3 样本）供 CI 用，本地真实浏览器测试用 gitignore 的真实模型。
- 退出条件：基线测试全绿；本设计文档评审通过；明确本阶段不改代码。

### P1 协议与运行时底座（MotionClip / 混合器 / 镜头站位时间轴 / 传输 v2）

- 目标：先让运行时能确定性播放一个合法多轨 clip，并把 camera/stage 纳入同一时间轴；尚未对 LLM 开放自由生成。
- 交付物：
  - 共享纯模块（建议 `src/live2d-motion.js`）：MotionProgram schema 常量、归一化采样纯函数、运行时 clip 数据结构；服务端与客户端测试向量一致（客户端可内联/构建合并，保持 `lib/client.js` 单 bundle）。
  - 客户端：升级 `beforeModelUpdate` 为分层采样器；支持多轨 additive/override、fadeIn/fadeOut、预抢占/cancel/generation 令牌、过期清理；保留旧 `params/preset/perform` 兼容；`camera/stage` 增加轨道/`durationMs`/`easing` 平滑过渡；镜头/站位仍受现有范围夹紧。
  - 传输：`LIVE2D_ACTIONS` 队列项加 `kind/source/turn/step/priority/ttlMs/protocolVersion`；新增 SSE `avatar/phase`/`avatar/cue`/`avatar/cancel`（复用现有 eventBus/SSE 通道优先）；客户端 `/live2d/hello` 或 `/live2d/meta` 上报协议与能力；执行后 `/live2d/ack` 回执；旧轮询 800ms 保留作兜底。
  - 配置开关：`live2d.clipMixer.enabled`（默认按阶段开启/关闭）。
- 验收：
  - 纯函数采样单元测试（t=0、中间、1、越界/未知参数/NaN）；确定性向量与浏览器结果一致。
  - 真实 Chrome 252×236 逐帧/多时间点截图验证：参数曲线、`stageTracks`（x/scale 连续）、`cameraTracks`（zoom/x 连续）同步变化；淡出后恢复基线；`reset`/新 clip 抢占旧 clip 不残留。
  - SSE 正常路径客户端应用延迟目标 <100ms（同机实测并写入测试记录）；轮询兜底最坏约 800ms；断线重连不补播过期自动 cue。
  - 旧 op 回归全部通过；旧客户端握手拒绝/降级有测试。
- 回滚：`live2d.clipMixer.enabled=false` 走原引擎；SSE 失败自动退回轮询；无模型改动。

### P2 模型画像与校验编译器（`op=rig` + Validator + dryRun）

- 目标：让 LLM 与校验器共享唯一可信的模型能力目录，具备严格拒绝与可读重试原因。
- 交付物：
  - 新模块建议 `src/live2d-rig.js`：解析 `model.cdi3.json`、`model.model3.json`、`physics3.json`、`motions/*.motion3.json`；生成 Rig Catalog（controls/groups/ownership/gestureGroups/supportedProps/capabilities/references）；缓存按 `modelHash`；模型缺失回退 `c_0120` 的 catalog；`Param*` 范围与客户端 `/live2d/meta` 交叉校验。
  - 新模块 `src/live2d-motion.js` 扩展：Validator + Compiler，完整错误码（§9.3）、限值、物理/所有权/互斥手势校验、显著性初筛、unsupported 输出、`dryRun`。
  - 工具：`lysmor_live2d` 注册 `op=rig`（schema 增加 `detail`/`limit` 等，工具 description 精简）；`op=rig` 支持 summary/group 分页/示例限长。
  - 测试：合成 fixture 覆盖 cdi3/model3/physics；真实本地模型 catalog 快照（不把模型入库）；非法 control/物理输出/口型所有权/手势冲突/范围/时间/首尾/过平/超限/unsupported 的拒绝测试；模型缺失回退测试；`op=rig` 分页/token 长度测试。
- 验收：合法样例编译成功且信息无损；每个错误码至少一条负测且 `retry_reason` 可读；`op=rig` 默认响应不超过约定 token/条数上限；旧工具调用兼容。
- 回滚：`op=rig` 是只读新增；校验器可用配置关闭自由动作入口而不影响旧 op。

### P3 自由动作实时生成接口（`op=animate` / 实时 cue / 重试反馈）

- 目标：LLM 能对固定动作表之外的动作描述生成合法 MotionProgram 并真正播放；表达不了返回 `unsupported`。
- 交付物：
  - 工具暴露：`op=animate`（`program`/`cues`、`dryRun`）按 `live2d.freeMotion.enabled` 与客户端能力门控；`program` 校验失败返回 §6.4 结构；同 step 最多 2 次尝试。
  - 客户端：播放编译后的 clip；实时 cue 仅内存态、结束恢复；不写模型文件；支持 `op=stop/cancel`（或 `reset` 优先取消）与过期丢弃。
  - 提示注入：稳定契约加入 `op=rig`/`op=animate` 简短用法（此时先不含内联标记）；`op=rig` 返回示例；给主模型/控制会话更新提示（`src/call-hub.js` `CALL_CONTROL_PROMPT` 相应调整）。
  - 本地可选缓存：内存中的编译 clip 缓存（不持久化）。
- 验收：
  - 至少 3 个**固定动作表外**的新动作样例（如 `歪头+抬手+眨眼`、`捧饭碗+低头看+镜头推近`、`从左侧探头招手`）由 LLM/样例生成、校验通过、真实 Chrome 252×236 参数与像素双验收；不能只看 queue 回执。
  - 非法/物理输出/过短/过平/未知控制返回 `retry_reason`，模拟 LLM 修正后成功；`unsupported` 请求不产生无效队列。
  - token/调用上限：`op=rig` 默认摘要 + 分组查询长度受控；`dryRun` 无副作用；重复 seq 幂等；旧客户端不收到 animate。
- 回滚：`live2d.freeMotion.enabled=false`，保留旧工具全部行为。

### P4 生命层与导演状态机（运行时确定性保证“每步都有动作”）

- 目标：不依赖 LLM 自觉，思考/回复/工具/停顿/打断时都持续有可见动作；建立通用动作账本与相位传输。
- 交付物：
  - 客户端 L0 程序化生命层（呼吸/眨眼/扫视/轻摆），按 Rig Catalog 过滤参数，低幅度 additive，隐藏/减少动态可暂停；`beforeModelUpdate` 统一优先级。
  - 新模块建议 `src/live2d-director.js`：相位状态机（§11.2）与 L1 规则动作；宿主侧接线 `agent/pre-step`、`agent/assistant-stream`、`session/event`、`agent/turn-stopping`、通话/TTS 事件。
  - `LIVE2D_TURN` 升级为通用逐 step 账本（保留旧字段兼容）；`autoLive2dForControl` 逻辑泛化为已绑定会话的 settle 兜底，但仅绑定/允许的会话；分支/TALK/理智模式约束按既有隔离与 §7.2。
  - 事件推送：SSE `avatar/phase`/`avatar/cue`/`avatar/cancel`；客户端订阅、过滤 sid/turn/step、ack；冷却/限频/TTL/优先级（§11.3）。
  - 可选配置 `live2d.director.enabled`（先影子模式只记账不发动作做 dry-run，再开实际动作）。
- 验收：
  - 模拟/真实事件序列测试：纯 reasoning 无文本无工具 ≥2s 内进入思考姿态并轮换小动作；纯文本回复且 LLM 不调用工具仍有 speaking 口型+句界动作+settle 收尾；工具循环 `thinking→tool→thinking→speaking` 相位正确；打断立即停自动项。
  - 账本记录 `source=director/runtime/llm/inline`，旧 turn/过期 cue 丢弃，重复/刷屏冷却生效；无 reasoning 正文/用户正文写入账本日志。
  - SSE 断开时 800ms 轮询兜底；弹窗隐藏/无客户端不积压自动 cue；多标签/分会话隔离有测试。
  - 真实 Chrome 验证 L0 无 LLM 调用时仍有持续微动（帧差/参数轨迹）。
- 回滚：`live2d.director.enabled=false` 恢复此前只在通话控制会话轮末兜底；L0 单独开关 `live2d.lifeLayer.enabled`。

### P5 强制规则注入 + 内联标记（host-gated）+ 旁路动作导演

- 目标：把动作契约与相位规则稳定/准确地注入模型上下文；在宿主与模型能力允许的范围内让 LLM 参与每次动作决策；失败与隐私边界可验证。
- 交付物：
  - 稳定系统前缀：在 `src/section.js`/`src/index.js` 增加 `lysmor:motion-contract`（建议 order 122），仅已绑定+autonomy 开启+非理智返回；`buildSectionText` 与 compaction 测试；未绑定/关闭/理智零注入。
  - 动态相位注入：优先 `agent.inject()`（per-agent context，记录 `agent/inbox/spliced`，进入下一 admitted step；不唤醒 agent，定时器用 `agent.followup()`），在 `agent/created` 保存句柄并随 `agent/disposed`/effect 清理；若宿主或现有装配只支持 `agent/pre-step` volatile，则按 §7.4 的 spread `decision`/`next()`/`recordInjection` 兼容路径实现（约 200–350 字，含 `turn/step/phase/cooldown/last action`；防 hash 去重；超限优先压缩动态段；配置中途开关补偿仿 E-01）。
  - 工具/提示词同步：`lysmor_live2d` description 精简；`CALL_CONTROL_PROMPT` 更新为多通道与系统兜底口径；稳定契约与 schema 无矛盾。
  - 内联标记解析器（仅当宿主输出过滤能力确认后启用；否则默认关闭，保留工具/旁路路径）：跨 chunk 缓冲、白名单命令、转义、超限/非法处理、TTS 与可见文本剥离、审计计数无正文。
  - 旁路导演（`live2d.director.mode=sidecar`）：复用/适配宿主 `llm` 服务或配置的模型路由；探测结构化输出/tool_choice 能力；严格 JSON Schema；输入最小化与脱敏；超时/熔断/取消/预算；优先级低于主模型显式动作；结果走同一 Validator/Compiler；回执与日志只记元数据。
- 验收：
  - 注入快照测试：稳定 section 含契约且仅一次；动态相位段（`agent.inject()` 或兼容 volatile）含相位且不被跨轮去重误删；未绑定/理智/分支/TALK 不注入；压缩后重取包含契约；开关中途变更补偿生效；单条长度不挤掉原有 volatile 内容。
  - DSH 扩展点核对：`agent.inject()` 在目标宿主可用时确认 `agent/inbox/spliced` 落日志、进入下一 admitted step、清理正确；兼容路径确认 waterfall 返回 `next()`、spread `decision` 保留 `startsRequestSeries`；`tools/result` 或工具执行记录能观测最终调用/失败；未使用 `system-prompt/assemble` 增删工具或文本。
  - 内联：若宿主过滤未证实，明确记录“默认关闭”；若启用，需证明 TTS/最终可见文本/复制内容均无标记泄漏，非法/跨 chunk/超限不破坏流式。
  - 旁路：真实配置的模型路由（若可用）用强制 JSON Schema/tool_choice 调用成功并产生合法动作；超时/非法输出/无能力时回退 L1；日志/网络出站抓包确认不含 reasoning 正文与密钥；预算/熔断/单飞/取消测试。
  - 主模型工具选择：在真实 DSH 会话中验证 `op=rig`/`op=animate` 能被发现和调用（如宿主环境不可用则记录为待真机验收，不用单测替代并宣称完成）。
- 回滚：`live2d.contract.enabled=false`（下一轮 volatile 显式更正，compaction 后消失）；`inlineMarkers.enabled=false`；`director.mode=hybrid/runtime`。

### P6 动作工坊持久化 + 复杂交互语义（pickup/putdown/gait 验证）

- 目标：在已验证的 rig 能力内支持命名新动作的持久化与复杂语义；“拿起/放下/走进/远离”按真实美术能力验收后再开放。
- 交付物：
  - `op=workshop`（或等价 `animate` 持久化参数）：保存/列出/删除/预览；规格更严格（§12.4）；存储插件状态目录 + 索引 + modelHash 失效 + LRU 上限；可选导出 `.motion3.json` 到本地独立目录（不覆盖上游、不提交）。
  - 语义规划器与模板（不是硬编码四个宏替代自由生成）：`approach/retreat/enter/exit` 用 stage/camera 轨道（P1 已可）；`pickup/putdown` 仅对 `supportedProps` 与已注册手臂/手势参数生成，必须 `dryRun` + 预览 + 视觉验收；腿脚步态若验证通过再打开 `walk` 能力标志。
  - 真实浏览器逐帧/视频级视觉验收夹具：不仅测参数/像素统计，必要时导出多帧截图供人工目视；记录验收模型 hash 与夹具版本。
  - 工具描述/契约增加 workshop 能力（仅开启时）；存储清理/权限/损坏恢复测试。
- 验收：
  - 工坊动作保存→重启→加载→播放→删除闭环；模型更新/切换后不兼容动作自动禁用；`fetch-test-avatar --force` 重建模型不丢插件状态动作；npm/Git 不包含用户生成动作。
  - 仅当真实视觉验收证明固定道具的拿起/放下看起来成立时才把对应能力标 `supported`；否则保留实验/unsupported。全身走路/任意物体抓取若 rig 不支持，明确拒绝并记录；不做假成功。
- 回滚：`live2d.workshop.enabled=false`；删除本地目录/单条动作；能力标志降级不影响旧动作。

### P7 灰度上线、观测与回滚收口

- 目标：按配置矩阵逐步开启，观测真实使用表现，发现问题可一键回退到旧行为。
- 交付物：
  - 配置矩阵（详见附录 B）；默认值偏保守：`clipMixer=false` 到 P1 验收后开启；`freeMotion=false` 到 P3 验收；`director=false` 影子验证后开启；`sidecar=false` 到用户显式配置；`inlineMarkers=false` 直到宿主输出过滤证实；`workshop=false`。
  - 本地观测端点/日志摘要：相位切换次数、动作来源计数、校验拒绝码分布、客户端 ack 延迟、SSE/轮询延迟、旁路超时/熔断触发、队列丢弃原因；不记录正文，不上传遥测。
  - 文档/运维：更新部署说明、README、NOTICE（模型许可不变）、配置说明、回退手册、已知限制（含未在真实 DSH 宿主验证的项）。
  - 最终回归：全量 Node/Python、构建 lib 零漂移、npm pack 模型 0 命中、敏感信息扫描、真实浏览器验收记录。
- 退出条件：所有开启的 flag 有自动化+真实渲染证据；未满足项保持关闭并明确列出；“设计”与“实现”状态分开记录，不把设计稿当交付代码。
- 回滚：关闭任一 flag 即回退上一阶段行为；模型回退 `c_0120` 仍可运行；不删除用户数据；本地动作缓存可保留或由用户清理。

## 14. 验收矩阵（测试计划）

| ID | 场景 / 输入 | 期望可观察结果 | 阶段 | 验证方式 |
| --- | --- | --- | --- | --- |
| T1 | `op=animate` 生成固定表外新动作（如歪头+抬手+眨眼） | 编译成功、真实播放、参数轨迹与像素变化符合预期；账本 source=llm | P1/P3 | 单测 + 真实 Chrome 逐帧 |
| T2 | 写不存在的 `ParamTail` 或 `ParamPhysicsOutput` | `ok:false` + `UNKNOWN_CONTROL`/`PHYSICS_OUTPUT` + `retry_reason`；不入队 | P2 | 单测 + 工具调用 |
| T3 | 写 `ParamMouthOpenY` 覆盖口型 / PartOpacity 直写 | 拒绝并说明所有权/不可直写 | P2 | 单测 |
| T4 | 超出范围/关键帧时间倒退/首尾非零/超 24 轨 | 对应错误码，带 path；不入队；无部分执行 | P2 | 单测 |
| T5 | 目标语义模型不支持（任意抓取/全身跳舞） | `UNSUPPORTED_SEMANTIC` + 缺失能力/替代建议，不生成垃圾 clip | P2/P6 | 单测 + 浏览器 |
| T6 | camera/stage 轨道与参数轨道混合同一时间轴 | 各时间点缩放/位移/像素质心按预期连续变化；结束停在最终态；reset 复位 | P1 | 真实 Chrome 多帧 |
| T7 | 新 clip 抢占旧 clip / 淡出 / 过期 / reset | 旧 clip 不残留、无参数抖动、无迟到执行；ack 状态正确 | P1 | 单测 + 浏览器 |
| T8 | 旧客户端或未握手客户端收到 animate | 服务端拒收 `E_CLIENT_UNSUPPORTED`，旧 op 仍正常 | P1/P3 | 集成测试 |
| T9 | 纯 thinking 无文本无工具 ≥2s | 200ms/SSE 可达后进入思考姿态；长思考轮换小动作；无冻结窗口；logs 无 reasoning 正文 | P4 | hooks 模拟 + 客户端测试 |
| T10 | 纯文本回复且 LLM 从不调工具 | 流式 speaking 口型 + 句界手势 + settle 收尾；账本 source=director；不依赖工具调用 | P4 | 集成模拟 + 浏览器 |
| T11 | 工具循环 `thinking→tool→thinking→speaking`、用户打断 | 相位正确切换；打断立刻停自动项；旧 turn cue 丢弃 | P4 | 事件序列测试 |
| T12 | 稳定契约/易变相位注入、未绑定、理智、压缩、开关中途变更 | 契约在稳定前缀且仅一次；volatile 动态段不被去重吞掉；边界会话零注入；补偿生效；长度不超限 | P5 | 注入快照测试 |
| T13 | 内联标记跨 chunk/转义/超长/非法；TTS 与 UI | 启用时 TTS/可见文本/复制无标记；非法不刷屏；宿主不支持过滤时默认关闭有记录 | P5 | 单测 + 真实宿主（若可用） |
| T14 | 旁路导演超时/非法 JSON/不支持 tool_choice/隐私检查 | 有限重试后回退规则导演；不阻塞首字；不读取隐藏 reasoning；预算/熔断/单飞生效 | P5 | fake LLM + 配置真实路由（若可用） |
| T15 | 冷却/防刷屏/同动作连续/弹窗隐藏/无客户端 | 冷却与限频生效；自动 cue 不积压；恢复后不补演旧动作 | P4 | 单测 + 集成 |
| T16 | 多标签/分支会话/TALK/未绑定/非当前会话 cue | 只有当前匹配会话执行；分支/TALK 不进入自动导演；不跨会话串台 | P4 | 集成测试 |
| T17 | 固定道具拿起/放下（仅 P6 实验） | 先 `dryRun`/预览/视觉验收；视觉不通过则 `unsupported`/实验，不宣称可用 | P6 | 多帧截图人工+像素验收 |
| T18 | 工坊保存/重启/模型切换/--force/fetch 后 | 保存恢复；不兼容禁用；模型重建不丢插件状态；Git/npm 不含生成动作 | P6 | 集成/打包测试 |
| T19 | 任一阶段关闭 flag / 回退模型 `c_0120` | 回到上一阶段行为；旧工具/显示/许可不受影响；无未清理定时器/队列 | 各阶段 | 回归测试 |
| T20 | 真实 DSH 宿主模型可见性与注入 | 模型能看到工具/契约，按约定调用或由运行时兜底；验证记录真实环境与未覆盖项 | P5/P7 | 真机验收（环境不可用则如实待验） |

## 15. 安全、隐私、性能、兼容与风险登记

### 15.1 安全与权限

- 所有 MotionProgram 都是纯 JSON 数据，校验器严格白名单；禁止 `eval`/函数字符串/URL/HTML/脚本注入。
- 工具/路由只允许 owner/同源已认证调用（沿用现有 `routeGuard` 与工具守卫）；旁路导演的出站请求只发往配置的 provider，发送最小化可见片段；不对用户公开服务端密钥。
- 旁路/工具输出防止 prompt injection：模型返回的动作字段只作为数据校验，不执行也不拼进系统提示；工具结果里的 `retry_reason` 服务端生成并截断，不回显恶意完整输入。
- 限制资源滥用：每 step 最多 2 次 animate 尝试、队列容量、TTL、单条 clip 上限、缓存上限；旁路单飞/预算/熔断；Web 路由体大小上限沿用现有限制。

### 15.2 隐私

- 不读取、不保存、不发送模型隐藏 reasoning 正文；`agent/assistant-stream` 只消费帧/块类型元数据用于相位；可见文本才可进旁路且截断/脱敏/不持久化。
- 账本/审计日志只存动作元数据、相位、seq、错误码与耗时；不存用户正文；本地动作缓存只存用户主动保存的曲线并明确位置/删除方式。
- 文档与 UI 如实说明旁路会把可见文本片段发给哪个 provider（如果开启），默认 `hybrid` 不做额外模型调用。

### 15.3 性能预算（设计目标，待阶段验收实测）

| 项 | 目标 | 验证 |
| --- | --- | --- |
| 客户端 clip 采样/混合 | 常规 ≤2–4ms/帧（60fps 预算内），无每帧 JSON 解析/热循环分配 | 浏览器 Performance 采样 + 帧率/长任务统计 |
| SSE 相位/动作延迟（同机） | 正常 <100ms；轮询兜底最坏约 800ms + 请求时间 | 实测日志，不提前宣称 |
| 旁路导演 | 不阻塞首字；thinking 预算 600–900ms/句界约 400ms；超时回退 | fake 定时器 + 真实可用路由 |
| 工具输出/token | `op=rig` 默认摘要，分页上限；契约短小（稳定前缀 ≤约 450 字，volatile ≤350 字） | 响应长度/快照断言 |
| 内存/存储 | clip 队列有界；工坊动作 LRU 上限（如 200 条/50MB）；模型卸载清理 hook/timer | 单测/压力测试 |

### 15.4 兼容与降级

- 旧工具 op/旧客户端/旧宿主 hook 缺失：逐项特性检测与降级；不因新钩子不存在而报错刷屏；保留现有朗读/通话逻辑。
- 模型：`deepseek-niang` 与回退 `c_0120` 的 catalog/能力不同；freeMotion/复杂语义基于实际 modelHash；回退模型无 freeClip 能力时 `animate` 明确拒绝/降级旧 op。
- 许可：模型文件仍只本地、CC BY-NC-SA 4.0 署名/非商业/不二次分发；生成动作默认存插件状态，不写入模型目录/不提交；不改变现有模型分发边界。

### 15.5 风险登记（主要项）

| 风险 | 表现 | 缓解/设计落点 | 验收/回滚 |
| --- | --- | --- | --- |
| 校验合法但动画难看/无意义 | 参数曲线合法却不像语义动作 | 显著性初筛 + 参考样例 + 真实渲染预览/人工验收；不把参数写入当成功 | P3/P6 预览门槛；失败标实验/拒绝 |
| rig 不具备腿部/抓取能力 | 生成“走路/拿起”是假动作或抖动 | Catalog 标 unverified/arbitraryObjectGrab=false；stage/camera 近似如实命名；必要时迁移 VRM/3D | P6 视觉验收；不通过不开放 |
| 主模型不服从提示/不调工具 | 动作缺失或只靠自觉 | 运行时 L0/L1 强保证 + 侧车结构化强制（若可用）+ settle 兜底；不宣称强制主模型 | P4/P5 场景测试；降级规则导演 |
| 提示注入/上下文膨胀 | 契约被去重丢失、挤占生命/记忆、模型混淆 | 稳定前缀放不变契约；易变尾部短动态；工具 description 精简；目录动态分页；hash/长度测试 | P5 注入快照；上限回归 |
| 内联标记泄漏到 UI | 用户看到/听到内部标记 | host-gated，默认关闭除非输出过滤确认；先工具/旁路；TTS 解析前置 | P5 验收；开关关闭 |
| 参数所有权冲突 | 口型被覆盖、物理抖动、手势互斥冲突 | Catalog ownership/physics 排除/手势耦合校验；运行时严格顺序 | P2/P4 单测+浏览器 |
| 旁路延迟/成本/隐私 | 首字慢、额外费用、推理隐私外泄 | 默认 hybrid 不调用；sidecar 仅显式开启；只发可见片段；超时取消/预算/熔断；不读 reasoning | P5 隐私/预算测试；可关 |
| 旧客户端/旧宿主/回退模型不兼容 | 卡死、旧轮询拿不到/未知 op | 协议握手/能力拒收；特性检测；旧队列保留；开关回退 | P1/P7 兼容矩阵回归 |
| 多会话/多标签串台或迟到补播 | 别的会话做动作/页面重开补播旧动作 | sid/turn/step/TTL 过滤，分支会话跳过，首次连通不回放旧自动 cue | P4 集成测试 |
| 性能/时钟/后台标签页 | 掉帧、动画跳变、隐藏时积压 | 编译定长数组、轨道上限、单调时钟/音频时钟对齐、隐藏暂停自动 cue、无补演 | P1/P4 性能/浏览器测试 |
| 配置切换/版本漂移 | 冻结前缀中旧契约仍在/新 schema 不生效 | 中途开关 volatile 补偿；feature flag 重载说明；协议版本校验；文档与工具一致 | P5/P7 配置切换测试 |
| 设计被误当已实现 | 文档承诺与实际代码脱节 | 本稿显式状态；P0–P7 出口条件；最终回复与记录只陈述实际完成项 | 每阶段验收；自审记录 |

## 16. 自审（红队视角：发现、修订与残余风险）

### 16.1 审查方法与范围

- 对照三条需求：① LLM 能自由生成动作而非固定菜单；② LLM 在每次回复/思考/工具期都主动做动作的强制与规则注入；③ 工具暴露机制正确、Schema/提示/可见性一致。
- 对照仓库真实代码（`src/section.js`、`src/index.js` hooks/tool register/`LIVE2D_TURN`、`src/client.js` 参数引擎/800ms 轮询/`/voice/events` SSE、`src/live2d.js` schema）与前序 PromptSoul/SoulLink 源码调研。
- 检查假设：哪些能靠运行时保证、哪些依赖宿主能力、哪些依赖模型资产、哪些未实证。

### 16.2 自审发现与修订（按本稿定稿前的原始设计逐条挑刺）

| 编号 | 原始问题 / 自审发现 | 严重度 | 修订（本稿落点） | 残余风险 |
| --- | --- | --- | --- | --- |
| R1 | 原先把“强制 LLM 每轮调用工具”当可实现目标，混淆了提示词软约束与系统强制 | Blocker | 拆成运行时确定性保证（L0/L1 让动作必然发生）+ 主模型契约注入 + 可选旁路结构化强制；明确宿主不开放 tool_choice 时不能强制主模型（§0/7.6/11） | 主模型仍可能不调工具；sidecar 有成本/延迟；需真机验证模型可用性 |
| R2 | 契约若只放 `agent/pre-step` volatile，会被现有 `textFingerprint` 跨轮去重吞掉；稳定前缀又会每会话冻结，开关切换会残留旧契约 | Blocker | 不变契约进新稳定 section `lysmor:motion-contract`（order 122）；动态相位进 volatile（带 turn/step）；开关中途变更用 volatile 显式更正（仿 E-01）；加入注入快照/压缩/切换测试（§7.2/7.4/P5） | 宿主 section 冻结/压缩行为若与当前实现存在版本差异，需真机回归 |
| R3 | 工具 schema `additionalProperties:false`，新 op/字段无法悄悄加；把规则全塞进超长 description 会膨胀上下文、诱导模型乱调；feature flag 关闭但 schema 仍暴露会引导模型调用失败 | Major | 显式 schema 演化；description 精简；`op=rig` 分页/动态目录；单工具先扩展、证据驱动才拆分；feature-gate 与重载说明；客户端握手拒收不支持的 animate（§6） | 宿主是否支持按会话隐藏工具需实测；schema 体积/工具选择效果需真机评估 |
| R4 | 内联标记虽省一次工具往返，但 DSH 宿主聊天 UI 由宿主渲染，插件只能控制 TTS，标记可能原样显示/被复制 | Major | 内联标记 host-gated，只能在确认可过滤可见输出的宿主启用；未确认则默认关闭，改走工具/旁路导演（§7.5/T13） | 若宿主未来仍无法过滤，需要放弃内联标记或改由旁路输出，不能赌 |
| R5 | 自由动作只做格式校验会放行“合法但什么都不做/语义不对”的曲线；追求任意会承诺模型没有的骨骼/道具能力 | Major | 模型画像限定控制；显著性初筛+真实渲染验收；unsupported；复杂语义按 rig 能力门控；不把参数写入等同视觉成立（§9/12/P3/P6） | 视觉验收需要人工/多帧成本；显著性阈值可能误拒/漏放，需黄金样例校准 |
| R6 | 参数所有权冲突：口型被 clip 覆盖、眨眼叠加、物理参数被直接写、手势互斥参数同时置 1 造成穿模 | Major | Catalog 标 owner/physics-output/gesture 互斥；校验器拒绝；运行时固定写入顺序与口型 TTS 所有权；带回归测试（§5.4/9/10） | Niang rig 手势/手臂真实表现未完整验证；需实机观察 |
| R7 | “拿起/放下/走进/远离”容易被包装成已有能力，但当前模型只有上半身动作、固定道具表达式与未经视觉验证的腿脚/手臂参数 | Major | 拆清 stage/camera 轨道（P1 可做）与真实抓取/步态（P6 实验门槛）；无任意物体挂点/IK；能力标志与诚实文案；VRM/3D 迁移另立项（§12） | 固定道具的手部动作可能仍不自然；需具体美术验收后决定是否开放 |
| R8 | 旁路导演若把隐藏 reasoning 或整段对话发给第三方模型，会引入隐私风险；并行调用可能拖慢首字/增加费用 | Major | 旁路只发可见片段与相位元数据，不读 reasoning 正文；默认 hybrid 不调用；sidecar 显式开启；超时/预算/熔断/单飞/取消；主模型显式动作优先（§7.6/11.5） | 不同 provider 的数据策略与 tool_choice 支持需逐个探测；真实成本需实测 |
| R9 | 工坊若把生成动作写进 `assets/live2d/model/deepseek-niang/`，`fetch-test-avatar.mjs --force` 会重建目录导致丢失，还可能误提交/进 npm | Major | 动作存插件状态目录 `~/.dsh/lysmor-companion/live2d-motions/...`；内部 clip 播放；导出 `.motion3.json` 显式可选，不覆盖上游；Git/npm 排除（§12.4/P6） | 用户换机需自行迁移插件状态；模型更新后动作需重新验证 |
| R10 | 当前客户端是 800ms 轮询，设计若宣称 <200ms 相位延迟就是虚假承诺；SSE 扩展现有 `/voice/events` 涉及多标签/重连/回放 | Major | 稿中明确现状 800ms；SSE 推送为主、轮询兜底；给出目标与分阶段验收，不提前宣称；TTL/取消/不补播（§3/11.4） | SSE 通道容量/会话过滤/旧宿主兼容需集成实测 |
| R11 | 多会话、多标签页、分支/TALK 会话若共用全局队列/默认回放，会串台或补演旧动作 | Major | 事件带 sid/turn/step/seq/ttl；客户端过滤当前会话；分支/TALK 沿用跳过；首次连通不回放旧自动 cue；reset/迟到 generation 丢弃（§10/11） | 宿主会话切换与事件顺序需集成验证 |
| R12 | 理智模式/未绑定会话若被注入动作契约，会破坏现有 section.js 的三条硬约束与隐私边界 | Major | 稳定契约仅绑定+autonomy 开启+非理智返回；未绑定零注入；理智模式不注入情绪化动作契约（L1 表达性导演/sidecar 关闭；L0 是否保留可配置）；TALK 独立路径不变（§7.2/7.7） | 理智模式下 L0 的取舍需产品确认；额外分支需回归测试 |
| R13 | `op=rig` 输出 143 参数、示例完整 motion3 会让 prompt/tool 结果爆炸；同时工具描述已很长 | Major | 默认摘要 + 分组/分页 + 示例截断；目录缓存按 modelHash；稳定契约只指路不列全表；工具 description 缩短（§6.2/6.4/P2） | 主模型可能需要多轮查目录；需观测工具调用次数与失败率 |
| R14 | 时钟用 `Date.now()` / 后台标签页节流会导致动画跳变、恢复补演；每帧查找/分配影响 60fps | Major | 单调时钟/可选音频时钟；编译定长数组；轨道/时长/队列上限；隐藏暂停自动 cue、可见后回静息不补演；清理定时器（§10/11/15.3） | 低端设备 GPU/CPU 表现待实测；TTS 与动画对齐需实际音频验证 |
| R15 | 验收漂移：把设计稿或单测绿当成“全功能已实现”；尤其复杂动作/真实 DSH 注入无自动化替代 | Process | 标题/全文声明“仅设计未实现”；每阶段出口条件、真实浏览器/真机验收项、未知项显式列入；最终记录只陈述实际完成（§0/13/14） | 需要后续实施阶段逐项兑现；本稿不代替代码交付 |
| R16 | 规则注入可能挤掉现有生命/记忆/相关人物 volatile（1500/2400 字上限）或破坏 KV cache | Minor/Major | 不变契约放稳定前缀；动态段限 200–350 字；超限优先压缩动态段；保留原 volatile 拼装与测试；稳定前缀只在会话开头/压缩变化（§7.2/7.4） | 需在真实长度分布上测 token/截断；多段注入需回归 |
| R17 | 过动/刷屏、用户想安静时仍被自动导演打扰 | Minor/Major | 冷却/限频/同动作不连续；用户停止/隐藏/绝对理智服从；L0 幅度小；settle 后回 idle；弹窗隐藏暂停自动 cue（§11.3/15.3） | 主观舒适度需真机体验调参；提供关闭开关 |
| R18 | 初稿对 DSH 扩展点写得不够细：只说“restrict/guard/pre-step volatile”；宿主 practices 明确：隐藏工具用 agent 自己上下文的 `ctx.tools.restrict({allow})`（只能移除工具，schema/lookup/execution 一致；agent/created 取 agent.ctx + effect 清理），`ctx.tools.guard()` 只能同步拒绝；动态 per-agent 上下文用 `agent.inject()`（记录 `agent/inbox/spliced`，不唤醒，定时器用 `agent.followup()`）；`agent/request` 不能改请求消息，`system-prompt/assemble` 不可用于增删工具/文本，waterfall 必须 `next()`/spread `decision`。 | Major | 新增 §6.1.1、更新 §6.3/§7.1/§7.2/§7.4/§7.7 与 P5 验收：工具可见性按 `agent.ctx.tools.restrict` 设计，动态规则优先 `agent.inject`，兼容 volatile 路径遵守 waterfall 纪律；附录 D 记录依据。 | 需真实 DSH 版本确认 `agent.inject()`/`agent.ctx` 可用性与日志/压缩行为；现有 pre-step volatile 仍为兼容路径需回归。 |

### 16.3 自审结论与仍待实证的事项

- 本稿已解决设计层面两个 Blocker（R1 强制口径、R2 注入去重/冻结）以及工具暴露/内联泄漏/复杂动作过度承诺等主要问题；**没有改动仓库代码或模型文件**，实现风险留在对应阶段验收中。
- 仍待实证：① DSH 宿主版本对 `agent.ctx.tools.restrict`、`agent.inject`（`agent/inbox/spliced`）与输出文本过滤的实际支持/行为（影响 P5 内联标记与工具可见性）；② 宿主 `llm` 服务/配置 provider 是否支持 `tool_choice`/结构化 JSON 强制（影响旁路导演的强制强度）；③ Niang rig 的手臂/腿脚/固定道具美术动作能否通过真实视觉验收（影响 pickup/walk 是否从实验转正）；④ SSE 扩展在现有 `/voice/events` 的连接复用、延迟与多标签隔离；⑤ 真实主模型对契约注入的服从度与 token 开销（需真机 A/B 观察，不能靠想象）。
- 在这些事项确认前，文档中对应的能力默认关闭或标 experimental，不以设计稿冒充已交付。

### 16.4 未决决策（给产品/需求方的拍板项与建议默认）

| 决策 | 选项 | 建议默认 |
| --- | --- | --- |
| 默认自主模式 | runtime / hybrid / sidecar | **hybrid**（运行时保证 + 主模型契约 + 工具；不额外调用模型）；sidecar 显式开启 |
| 旁路导演模型/费用 | 复用宿主配置小模型 / 用户指定 provider / 禁用 | P5 先本地 fake+能力探测；用户显式配置 provider 后才发真实请求 |
| 内联标记 | 默认开 / host-gated / 放弃 | **host-gated，默认关**；宿主无法过滤可见输出就放弃内联，保留工具/旁路 |
| 理智模式下 L0 | 完全停 / 仅无情绪微动（眨眼呼吸） | 建议仅保留无情绪 L0（可配置），不注入动作契约、不启用 L1 表达性导演/sidecar |
| 自由动作开放范围 | 仅通话控制会话 / 绑定会话 / 全部 | 先控制会话+白名单测试，再开放已绑定会话；未绑定不注入/不自动导演 |
| 复杂动作转正标准 | 自动通过 / 人工目视 / 多帧+参数 + 人工 | 多帧真实浏览器验收 + 人工目视确认，记录 modelHash/夹具；未通过保持 experimental/unsupported |
| 工坊持久化格式 | 内部 clip JSON / 直接写 `.motion3.json` | 默认内部 JSON（插件状态）；导出 `.motion3.json` 仅显式可选，不覆盖上游/不提交 |

## 17. 附录

### A. 与当前代码的落点清单（实现时按此拆分）

| 模块/文件 | 当前存在 | 计划改动（对应阶段） |
| --- | --- | --- |
| `dsh-plugin/lysmor-companion/src/live2d.js` | OPS/MOTIONS/PRESETS/normalizeCommand/allowedActions | 扩展 OPS（rig/animate 等）、schema/校验入口、保持旧 op 兼容（P1/P2/P3） |
| `dsh-plugin/lysmor-companion/src/live2d-rig.js`（新） | 无 | 解析 cdi3/model3/physics/motion3 → Rig Catalog、分页摘要、能力标志、缓存（P2） |
| `dsh-plugin/lysmor-companion/src/live2d-motion.js`（新，纯函数） | 无 | MotionProgram/实时 cue schema、Validator/Compiler、错误码、采样纯函数（P1/P2）；客户端共享测试向量 |
| `dsh-plugin/lysmor-companion/src/live2d-director.js`（新） | 无 | L1 相位状态机、规则动作、冷却/限频、动作账本辅助（P4） |
| `dsh-plugin/lysmor-companion/src/live2d-contract.js`（新，或并入 section.js） | 无 | 稳定动作契约文本、动态 volatile 渲染、开关补偿（P5） |
| `dsh-plugin/lysmor-companion/src/section.js` | 稳定前缀/易变尾部装配唯一入口 | `buildSectionText`/`buildVolatile` 增加动作契约与动态相位；保持未绑定/理智/TALK 约束（P5） |
| `dsh-plugin/lysmor-companion/src/index.js` | tool register、hooks、LIVE2D_TURN、routes、SSE/eventBus | `op=rig/animate/workshop` 工具 schema/execute、handshake/ack/SSE avatar 事件、hooks 状态机、通用账本、能力门控（P1–P6） |
| `dsh-plugin/lysmor-companion/src/client.js` | 参数引擎/live2dCommand/live2dStageFit/pollActions 800ms/SSE 消费 | 分层 clip mixer、L0 程序化层、camera/stage 轨道、SSE/ack、客户端能力上报、L1 本地相位动作（P1/P4） |
| `dsh-plugin/lysmor-companion/src/call-hub.js` | CALL_CONTROL_PROMPT | 更新通话控制契约：工具/内联/导演旁路均可、系统兜底、free motion 入口（P5） |
| `dsh-plugin/lysmor-companion/tests/` | 现有 live2d*.test 等 | 新增 motion/rig/validator/director/contract/transport 单测与回归；保持全量 CI；真实浏览器夹具扩展在本地 `.out/` |
| `docs/design-live2d-free-motion-2026-12-19.md` | 本稿 | 设计/自审；实现后再补验证记录，不回填为“已实现” |

### B. 建议配置开关（默认值在相应阶段验收后才开启）

| 配置 | 建议默认 | 作用 | 关闭后行为 |
| --- | --- | --- | --- |
| `live2d.clipMixer.enabled` | 开发/验收时开，P1 后默认开 | 启用新 clip 播放/镜头站位轨道/ack | 回退现有 params/preset/stage/camera 即时逻辑 |
| `live2d.freeMotion.enabled` | P3 验收前 false | 开放 `op=animate` 与自由 cue | 拒绝 animate；旧 op 不变 |
| `live2d.director.enabled` | P4 验收前 false（可影子模式） | 启用 L0/L1 相位导演与自动兜底 | 回到现有仅通话控制会话轮末兜底 |
| `live2d.lifeLayer.enabled` | 与 director 分开开关 | 客户端本地 L0 微动 | 关闭所有 L0 自动微动 |
| `live2d.director.mode` | `hybrid` | off/runtime/hybrid/sidecar | 关闭旁路外呼或退回纯运行时 |
| `live2d.contract.enabled` | 随 P5 | 稳定动作契约+动态相位注入 | 下一轮 volatile 更正；不注入新契约 |
| `live2d.inlineMarkers.enabled` | **false**（host-gated） | 启用内联 `⟦m:…⟧` 解析 | 忽略/按普通文本处理；仅工具/旁路 |
| `live2d.workshop.enabled` | P6 验收前 false | 启用持久化工坊 | 只允许内存实时动作 |
| `live2d.rational.l0` | 建议 true（仅无情绪微动） | 理智模式下是否保留 L0 | false 时理智模式完全静止，仅显式工具控制 |

### C. 术语

- **Rig Catalog / 模型画像**：从 cdi3/model3/physics/motion3 推导的参数、范围、所有权、手势耦合与能力清单。
- **MotionProgram / Clip**：归一化多轨参数曲线 + 镜头/站位轨道 + 可选事件的纯数据动作程序；`Clip` 是编译后的内部运行时结构。
- **L0 / L1 / L2**：客户端程序化生命层 / 宿主确定性导演状态机 / LLM 表演层（含主模型与可选旁路导演）。
- **TTL / seq / turn / step**：队列条目的过期时间与幂等/轮次作用域，用于防止迟到补播与多会话串台。
- **host-gated**：只有宿主实际具备所需能力（如输出文本过滤）才启用的特性；否则默认关闭，不用提示词或猜测替代。

### D. 外部参考链接

- PromptSoul: https://github.com/promptwhisper/promptsoul ；解读: https://blog.mushroom.cv/blog/promptsoul-live2d-ai-motion-npc/
- SoulLink_Live2D: https://github.com/nanlingyin/SoulLink_Live2D ；原理: https://github.com/nanlingyin/SoulLink_Live2D/blob/main/docs/LLM_EXPRESSION_PRINCIPLE.md
- Soullink Emotion SDK: https://github.com/nanlingyin/soullink-emotion-sdk
- Mitscherlich/live2d-mcp: https://github.com/Mitscherlich/live2d-mcp
- VTube Studio API: https://github.com/DenchiSoft/VTubeStudio
- akukanara/live2d-mcp: https://github.com/akukanara/live2d-mcp
- hkopenai/vtube-studio-plugin-mcp-server: https://github.com/hkopenai/vtube-studio-plugin-mcp-server
- DSH 扩展点依据（本机安装文档，2026-12-19 核对）：dsh-doc skill `references/tool-design.md`、`references/practices.md`。

---

*本稿为设计文档与自审记录，不代表功能已实现；实现与验证必须按第 13–15 节的阶段门槛推进并另行记录真实证据。*

## 附录 E：2026-12-19 审计整改最终实现同步（E3/E7/E8/E14/E16）

> 追加记录，不改写前文定稿时判断；完整验收、测试计数与残余风险见 [IMPLEMENTATION-AUDIT.md](IMPLEMENTATION-AUDIT.md) §36 与 [audit-remediation-plan-2026-12-19.md](audit-remediation-plan-2026-12-19.md) §5。

### E.1 E8 单一共享 clip mixer

- 新增纯 ESM `src/live2d-mixer-core.js`（约 600 行，无 DOM/Node/第三方依赖），只 import `./live2d-sampling-core.js` 的 `ease`/`sampleKeys`；导出 `DEFAULT_STAGE/DEFAULT_CAMERA`、`STAGE_RANGES/CAMERA_RANGES`、`sampleMotionClip/sampleClip/createClipMixer`，常量 `MIXER_DEFAULT_TTL_MS=15000`、`MIXER_STEAL_FADE_MS=120`、`MIXER_MAX_SEEN=512`、`MIXER_SEQ_RETENTION_MS=30000`。
- **Node 与浏览器同一实现**：`src/live2d-motion.js` 顶部 import 并底部 re-export（旧 API 不变），校验/干跑/测试均调用共享 mixer；`build.mjs` 把 `src/live2d-sampling-core.js` 与 `src/live2d-mixer-core.js` 一起注入 `lib/client.js` 前导（`window.__LYSMOR_SHARED_SAMPLING__` / `window.__LYSMOR_SHARED_MIXER__`），`src/client.js` 的 `C.clipMixer = __shared.createClipMixer(...)` 只做应用层（写 Cubism 参数、舞台/镜头应用、事件、ack）。客户端不再保留独立 clip 采样/完成判定；仅旧动作预设 `live2dSample` 的参数域（可超 [-1,1]）线性插值按原注释保留，不属于 clip mixer。
- **语义**：优先级低→高叠加（同优先级按 push 顺序）；新 clip 与活跃旧 clip 冲突且 `priority >= 旧` 时旧 clip 进入 120ms steal 淡出（结束后 lifecycle `cancelled/superseded`）；`loop` 按周期回绕，事件每周期至多触发一次；非 loop 事件整个生命周期只触发一次；`fadeInMs/fadeOutMs/restore`/TTL 过期/幂等 seq/cancel 均生效。
- 验证：`tests/live2d-mixer-shared.test.mjs`、`tests/live2d-mixer-parity.test.mjs`（Node createClipMixer 与真实 `lib/client.js` 注入运行时逐帧一致；要求 `lib/client.js` 为最终 build 注入后的产物，主代理 build 后复跑）、`tests/live2d-shared-sampling.test.mjs`、`tests/live2d-motion.test.mjs` 等。

### E.2 E16 mixer 杂项

- `seen` 在条目完成/过期/取消后转为有界 tombstone（保留窗口 `seqRetentionMs=30000`、容量上限 `maxSeen=512`，超限优先淘汰最旧 done/过期项），长跑不增长且保留窗口内仍防晚到重复。
- `cancel(undefined)`/`cancel(null)`/`cancel({})`/仅 `{reason}` 统一取消全部；`cancel(seq)` 或 `{seq,turn,step,source,priority}` 过滤取消；非法参数（非数字/字符串/普通对象）返回 `{ ok:false, error }`。
- `ParamMouthOpenY` 报错文案改为明确说明「由 TTS 播放电平独占驱动，顶层 overrideMouth:true 也不适用；请改用 ParamMouthForm 等表情参数」，别名解析路径同样提示，不再误导为加开关即可。
- 验证：`tests/live2d-mixer-shared.test.mjs` 中 E16 用例。

### E.3 E7 animate 尝试次数入口计数与清理

- 非 dryRun 的 animate 提交在校验入口即计数（校验失败/非法 program 也消耗配额），同一会话实例同一 turn 最多 2 次尝试，检查前移，超限返回 `E_ANIMATE_LIMIT`；`dryRun:true` 只读不计数；attempts Map（`LIVE2D_ANIMATE_ATTEMPTS`，key 为 `[sid, turn]`）按 sid 清理旧 turn，并在轮末/生命周期清理；reset 清除当前 turn 计数；工具契约/提示文案与实际一致。
- 验证：`tests/live2d-animate-attempts.test.mjs`、`tests/live2d-free-motion.test.mjs`、`tests/live2d-contract.test.mjs`。

### E.4 E3 / E14 与默认矩阵

- E3 inlineMarkers 改走宿主正式 `llm/stream` waterfall 出站变换（多 text block 独立 parser、flush、未安装成功时 features 恒 false），详见 [单源设计附录 C.3](design-single-source-exposure-2026-12-19.md)。
- E14：`/live2d/status` 的 `director.stateCount` 用 `Object.keys(getAllStates()).length` 返回真实状态数。
- 默认矩阵未变：`clipMixer.enabled=false`，`freeMotion/director/lifeLayer/contract/inlineMarkers/workshop=false`，`rational.l0=true`（`src/config.js` 实测）。本轮未重新做真实 Chrome 逐帧/像素验收，也未改变 flags 默认；最终 `lib/client.js` 需主代理 `node build.mjs` 重建后复跑全量（parity 测试依赖注入产物）。

### E.5 残余风险

- 真实 DSH 宿主工具可见性/相位/多标签、真实 Chrome 全页验收与 T1–T20 多浏览器像素回归仍未完成；`lib/client.js` 与 `src` 同步以主代理最终 build 为准；sidecar 真实 provider/模型路由、P6 工坊真宿主 `op=workshop` 仍未验收。前文 §28–§34 的真实 Chrome harness 证据是阶段性真实采样，不替代全页验收。
