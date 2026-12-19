# Lysmor v4 系统重构方案（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)；v4 实施台账见 [review/v4-progress.md](../review/v4-progress.md)（追加式，以最新条目为准）

> **基线（实测，本机）**：近 120 个 Lysmor 工作区会话（138,979 事件 / 407 turn / 15,126 次工具调用）中，`turn` p50 = 352.6s、p95 = 2156.1s；插话按随机时刻到达、等到轮末的等待 p50 = 127.1s、p95 = 1295.4s；工具调用 p50 = 0.36s、p95 = 27.6s、p99 = 120.1s，工具占工具轮时长的 40.7%。
> **采用指标（一句话）**：以「**插话接住时延 `T_ack`**（用户说完最后一个字 → 她给出可感知且路由正确的反应）的 **p95**」为主指标，基线 **≈1297s**（1295.4s 等待 + 1.2s ASR + 0.6s 首音），目标 **≤1.3s**（≈**1000×**）；并列指标：`T_eff` p95 ≤5s、工具期静默占比 <0.5%、旁白误播率 <0.3%、工作作废率 <1%。

---

## 0. 怎么读、基线怎么来、100× 怎么算

### 0.0 引用约定

- `§x.y`（不带文档名）= **本文**的节；`interjection §x.y` / `latency §x.y` / `design-v3 §x.y` = 对应既有文档的节。
- `index.js:123` / `client.js:456` = `dsh-plugin/lysmor-companion/src/` 下的行号；`agent.ts:123` / `inbox.ts:45` / `facade.ts:196` = 宿主 `@deepseek-ai/dsh-*` 解出源码的行号（包名与目录映射见 interjection §1.6）。
- `[未核实]` = 本机没有证据；`[假设]` = 设计依赖但需实测；`实测` = 本机脚本/命令结果（口径见 §0.2）。

### 0.1 本文的定位

这是**全系统重构方案**，不是单点优化：覆盖语音采集/朗读、插话闸门、轮次编排、人格与上下文装配、记忆写入与召回、投递、形象、两个前端、观测与自检。通话与插话只是其中最痛的一条链路，本文把它放进系统里重排。

与既有文档的关系（细节见 §9）：

| 文档 | 本文的处理 |
|---|---|
| `docs/research/2026-12-17-interjection.md` | **包含并扩展**：保留其三档打断、可见性契约、admission 五态、进度状态机；升格为 v4 的流量控制层（§5.3–5.5） |
| `docs/research/2026-12-17-realtime-latency.md` | **吸收并收敛**：P0-1 打点、P0-3 人为等待、P0-4 并发与已播边界、P0-5 采集、P1-1/P1-2 两级 ASR、P1-3 预取、P1-4 事件推送、P1-5 已播写回全部并入；**P0-2 只保留第 2 步（预录 filler）**，第 1/3 步不采纳（该文已有反向指针，:329） |
| `docs/design-v3-research-driven-2026-12-17.md` | **继承并重排**：B1–B9 与 D1–D17 全部纳入本文的模块/迁移表；D9 扩为三档打断；D13 的「`LLM_PURPOSES` 长度不变」改为「dialogue 仍 403」 |
| `docs/architecture.md`、`docs/state-ownership.md` | **不改端口与进程拓扑**；新增状态 owner 行（§1.3、§9.4） |
| `docs/dsh-plugin-gap-analysis.md` | 缺口 G-01…G-26 中与本文相关的部分并入 §1.5 的缺陷总表 |

### 0.2 基线怎么取的（可复现）

数据源：`C:/Users/Administrator/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--/` 下的 `session.v4.jsonl.zstd`。文件是**多帧 zstd 拼接**（一次 append 一帧），必须按魔数 `28 b5 2f fd` 切帧逐帧解压，直接用 `zstdDecompressSync` 只能拿到第一帧（这是本次统计踩到的坑，脚本见附录 A）。

抽取规则（全部可从事件重放）：

- `turn` 时长 = `turn/start.time` → `turn/end.time`（事件字段见 `dsh-session` 的 `SessionEventMap`；`turn/end.data.reason.kind ∈ completed|aborted|error|blocked|interrupted`，实测 6 类）。
- 工具调用时长 = `tool/call.time` → 同 `callId` 的 `tool/result.time`；注意 `tool/result` 的 callId 在 `data.message.toolCallId`（**不是** `data.callId`）。
- **插话等待（现状）**：对每个 turn 取 10 个均匀随机到达点，等待 = `turn/end.time - 到达点`。因为现状插话只能排队到轮末（`inputActions.submit()` 写死 queue → `agent.followup`，`facade.ts:196`、`commands.ts:399-400`）。
- **steer 等待（目标路径的理论下界）**：等待 = 下一个 `step/start.time - 到达点`（steer 在 step 边界被 claim，`agent.ts:290`、`inbox.ts:201-207`）。

样本与取舍（**必须写明，否则数字会被误用**）：

1. 这 120 个会话是**代理式长任务**（本工作区的开发/调研会话），不是通话会话。它衡量的是「她在干活时」的等待，正是用户抱怨的场景；通话闲聊轮会短得多，但主指标的分母取这个更保守（若用闲聊轮，基线会小，100× 更难成立）。
2. 只取最近 120 个会话，按文件 mtime 排序；未做会话去重（同一用户不同任务）。
3. 407 个 turn 中 90.9% 含工具调用，因此「等轮末」几乎等于「等她把活干完」。
4. ASR 1.2s、首音 0.6s 来自 latency 文档 §1.3 的**估算**（该文自述「数字除配置常量外均为估算」，:47-49）；主指标对这两项不敏感（1295.4 → 1297.2），但它们的不确定性记入 §10 U1。

### 0.3 基线表（历史参考值；2026-12-17 12:10 窗口、未封样）

> **口径裁定（2026-12-17 二次修订）**：本表是**历史参考值**，不是可复现的验收常量——原样本未封样（按 mtime 取最近 120 个会话），且活跃会话持续追加，事后无法精确重建该窗口（实测按 mtime 前缀累加无任何前缀命中 138,979）。因此：
> 1. **回归只比同一封样内的一致**：`--manifest` 冻结样本后，同 seed 两次运行逐字节一致（M0-3 已验证）；
> 2. **跨样本只比口径、不比绝对值**：结构与抽样指标都允许随样本漂移；如要与本表对照，仅作**量级参考**（差距 >5% 时须在报告里解释样本差异，不得直接判实现错）；
> 3. 若需要可执行的绝对门禁，必须**入库一份封样清单**并把本表重基线——这是 M4 的待办（见 §7.1 M4 的「观测收口」）。

| 指标 | p50 | p95 | p99 | max | 说明 |
|---|---|---|---|---|---|
| turn 时长 | 352.6s | 2156.1s | 4924.8s | 17428.9s | 407 turn；`turn/end` 四类 reason 之外还有 `max-tokens` |
| 含工具的 turn | 400.0s | 2315.4s | — | — | 占 90.9% |
| 工具调用时长 | 0.36s | 27.6s | 120.1s | 601.0s | 15,126 次；p99 已超过 2 分钟 |
| 工具占工具轮时长 | 40.7% | — | — | — | 这段时间**完全静默**（现状） |
| 每 turn 的 step 数 | 21 | 120 | — | — | `step/start` 计数 |
| **插话等到轮末（现状）** | **127.1s** | **1295.4s** | — | — | 随机到达模拟；这是 `T_ack` 的主要成分 |
| steer 到下一步边界 | 7.2s | 128.9s | — | — | 理论下界；p95 仍被长工具拖住 |
| turn 结束原因 | completed 370 / error 17 / aborted 8 / blocked 8 / interrupted 3 / max-tokens 1 | | | | `aborted` 只占 2%，但现状**不写回**（§1.5 R-03） |

### 0.4 100× 的口径（以及为什么不是每个指标都 100×）

> **样本来源与可变性（2026-12-17 二次修订）**：上表是「2026-12-17 12:10 前后、按文件 mtime 取最近 120 个会话、seed=1」的**历史参考值**，既不是可无限复现的常量，也不是可事后重建的窗口（活跃会话仍在追加）。实测同目录两次运行之间 `turns` 会在 406–407、`rawEvents` 会有 ±100 漂移。因此：`turn*`、`tool*`、`steps*`、`reasons`、份额属于**结构指标**，`queueWait*`、`steerWait*` 属于**抽样指标**；两者都**只在同一封样内比较**（同 manifest + 同 seed 逐字节一致），跨样本只比口径、不比绝对值（与上表差距 >5% 时须解释样本差异）。M0-3 的 baseline 提供 `--manifest/--write-manifest`、`manifestSha`、`sampleWindow` 与 seed 1..20 分布，`tests/replay/README.md` 有字段对照表。

**主指标 `T_ack`（p95）**：

```text
现状 = 1295.4s（等到轮末）+ 1.2s（整段 ASR）+ 0.6s（首音，估算） ≈ 1297.2s
目标 ≤ 1.3s  →  1297.2 / 1.3 ≈ 998×  ≈ 1000×
```

为什么 `T_ack` 能做到 1.3s：她不必等轮末——预录确认音/通话线先出声（≤300ms 本地缓存音频），路由判定 ≤250ms 并行（§5.3），二者取最早；1.3s 是**含排队与抖动**的 p95 预算，不是乐观值。

**并列指标（各自的口径，不硬凑 100×）**：

| 指标 | 现状基线 | 目标 | 倍率 | 为什么可以/不可以 100× |
|---|---|---|---|---|
| `T_ack` p95 | 1297.2s | ≤1.3s | ≈1000× | 可以：不依赖模型生成，确认音本地缓存 + 路由并行 |
| `T_eff` p95（插话被工作线真正消费） | 同 1297.2s（现状只能等下一轮） | ≤5s | ≈259× | 受 step 边界限制；靠「长工具后台化」+ L2 请求级中断把 p95 压到秒级。27.6s 的工具 p95 是主要敌人 |
| 工具期静默占比（无任何可感知反馈的时长 / 工具时长） | 40.7%（工具占工具轮时长） | <0.5% | ≈80× | 受「不念工具、不念 commentary」约束，只能靠**可见状态**（进度条/文字）与预录提示，不能靠朗读填满 |
| 旁白误播率（一轮里被念出半句后掐断的比例） | **不可测**（全仓无打点，`first_audio_ms` 零命中） | <0.3% | 从「不可测」到「可测且极低」 | 现状连分母都没有；P0-1 打点后才可测。这是「可靠性」而非「速度」类 100× |
| 工作作废率（插话导致当前轮被 cancel 的比例） | 朗读期插话 = 100%（`client.js:2483-2490` → `agent.cancel`，`index.js:2372`） | <1% | ≈100× | 可以：把 cancel 从 barge 默认路径里拿掉（§5.3 L1/L3） |
| 中止轮写回覆盖率 | 0%（`turn-stopping` 只在成功路径 dispatch，`agent.ts:378-382/405`） | 100% | 0→100% | 正确性指标，用兜底写回（§5.7） |
| 崩溃/失联可恢复率 | 未知（无统一 health） | 100% 可区分四种失败 | — | 正确性指标，见 §5.11 |

> 结论：**100× 由主指标 `T_ack` 承载并留 30% 余量（3 倍安全边界）**；其余指标给物理上限与正确性目标，不写成「也 100×」来凑数。任何一次发版必须先跑「同口径回放」（§0.5），否则数字不可比。

### 0.5 怎么测（三把尺子，缺一不可）

**尺子 1：事件回放（离线、可复现、进 CI）**

- 输入：DSH session log（只读）+ 一份「到达时刻剧本」（在 turn 内均匀/对抗性取点）。
- 输出：`T_ack`、`T_eff`、`queue_wait`、`steer_wait`、静默占比、误播率、作废率。
- 实现：`tests/replay/` 下的纯函数 + 假 agent（可用现有 tests 的宿主替身），不依赖浏览器。
- 判据（**2026-12-17 修订**：原文「固定种子复现 1295.4s±1%」不成立——抽样指标随种子与样本窗口变化，实测 200 个种子的 `queueWaitP95` 区间 1153.9–1331.5s，±1% 带内仅 15/200）：
  1. **封样 + 定种**：CI 用 `--manifest` 冻结文件清单（含逐文件 sha256），同 manifest + 同 seed 两次运行**逐字节一致**；换样本必须重新封样并记录，不得与旧数字直接比较。
  2. **两类指标分开判**：
     - **跨样本不比绝对值**：结构指标（turn/tool/step/reasons/份额/分位 p99/max）与抽样指标（`queueWait*`、`steerWait*`）都只与「同一 manifest 的基线」比较；§0.3 只作量级参考（>5% 差距须解释样本差异）。
     - 抽样指标额外要求：单次运行必须打印 `manifestSha` 与 `seed`，并给出 seed 1..20 的分布（min/median/max），便于判断单点是否在正常区间。
  3. 回归测试只断言「同 seed 同输入逐字节一致」，**不**断言与文档数字相等（文档数字是一次冻结样本的参考值）。

**尺子 2：真机打点（在线、可观测）**

- 统一计时对象（P0-1）：`vad_commit_ms / decode_ms / asr_upload_ms / asr_done_ms / route_ms / admit_result / ack_enqueue_ms / first_audio_ms / prestep_wait_ms / llm_first_delta_ms / queue_dispatch_ms / tts_first_chunk_ms / played_boundary_ms`。
- 出口：`GET /__lysmor-companion/voice/timings`（环形 50 条，只存时长与长度，**不存文本**）+ `GET /__lysmor-companion/health`（§5.11）。
- 判据：每发版跑 20 条样本（短句 7 / 长句 7 / 工具轮 6），p50/p95 回填本文 §0.3 表。

**尺子 3：故障注入（负控）**

- 场景：鱼脑离线、TTS 超时、ASR 超时、SSE 断线、宿主升级、双 T、压缩介入、outbox 满、并发插话。
- 判据：每个场景必须**变红**（没有红过的验收不算验收），并在 §8 表里给出「怎么让它红」的负控方法。

---

## 1. 现状全景（系统级）

### 1.1 三层与进程矩阵

```text
┌──────────────────────────── 浏览器 ────────────────────────────┐
│  插件面板（client.js，2950 行）：HerStage/HerDock/HerPopup/HerVideoCall/HerSpeakWatcher │
│  - WebAudio 播放、VAD+MediaRecorder 采集、打断、Live2D（c_0120）                    │
│  视频通话页（code/video/static/）：另一套 Live2D + moodface 600ms 清写              │
└───────────────┬───────────────────────────────────┬────────────┘
                │ HTTP/SSE（同源 /__lysmor-companion/*）│ WS /ws（视频）
┌───────────────▼───────────────────────────────────▼────────────┐
│ DSH 宿主（进程内插件：index.js 2996 行）                          │
│  - 31 条路由（§3.6）、agent/pre-step、assistant-stream、turn-stopping、interrupt │
│  - 唯一能产生「她的话」的地方（single-brain W1/W2）                │
└───────────────┬────────────────────────────────────────────────┘
                │ HTTP（bridge.js）
┌───────────────▼────────────────────────────────────────────────┐
│ 鱼脑（Python，code/ + runtime/fish_runtime/）                    │
│  /api/send、/api/turn、/api/recall、/api/prompt-fragment、/api/health …（bridge.js:66/179/186/211/232）│
│  记忆库 livingmemory.db、人格文件 data/state/persona/、生命面板 8005、记忆星图 8006 …│
└────────────────────────────────────────────────────────────────┘
```

端口与职责沿用 `docs/architecture.md:26-38`：网页聊天 8001、Hub 8009、视频 8003/8004、生命 8005、记忆星图 8006、房间 8007、画廊 8002、Ollama 11434。**本文不改这些端口与进程拓扑**，只在插件内新增 SSE 与内部模块。

### 1.2 代码规模与模块（实测 `wc -l`）

| 模块 | 行数 | 现状职责 | 本文去向 |
|---|---|---|---|
| `src/index.js` | 2996 | 路由、WS、section、pre-step、流式朗读、轮末写回、打断、cue、live2d、studio、config | 拆成 `host/`（路由装配）+ `turn/`（轮次与朗读）+ `sys/`（健康与配置） |
| `src/client.js` | 2950 | 面板 UI、SPEECH、VAD、通话 UI、Live2D | 拆成 `ui/`（页面）+ `audio/`（采集/播放）+ `presence/`（形象） |
| `src/voice.js` | 620 | MiMo ASR/TTS、切句 | `speech/asr.js`、`speech/tts.js`、`speech/splitter.js` |
| `src/bridge.js` | 296 | 鱼脑 HTTP 客户端 | `brain/client.js`（加 protocolVersion/幂等） |
| `src/config.js` | 523 | 配置读写与默认值 | `config/schema.js` + `config/store.js` |
| `src/section.js` | 188 | L1 稳定前缀 + L2 易变 | `context/assembler.js`（分层预算） |
| `src/outbox.js` | 204 | 记忆写回队列 | `memory/outbox.js`（统一写者、held） |
| `src/memory.js` | 149 | 读 livingmemory.db | `memory/read.js`（加 status 过滤） |
| `src/persona.js` | 194 | 读人格文件 | `persona/read.js` |
| `src/life.js` / `snapshot.js` / `timefmt.js` / `media.js` / `credentials.js` | 93/20/45/48/15 | 状态/快照/时间/媒体/凭据 | 并入 `state/`、`util/` 或保留 |
| `src/live2d.js` | 222 | 动作预设 | `presence/motion.js`（priority 显式映射） |
| `src/cue.js` | 97 | 主动性消息投递 | `turn/cue.js`（受通话态门控） |
| `src/resilience.js` | 77 | withBudget | `sys/budget.js`（四类错误） |
| `src/single-brain.js` | 22 | 发言点与 LLM 用途白名单 | `contract/single-brain.js`（W1–W5） |
| `src/barge.js` | 66 | 打断阈值 | `turn/interrupt-policy.js`（三态） |

### 1.3 状态与 owner（沿用并补三行）

现有唯一 owner 表见 `docs/state-ownership.md:9-17`（`life_state`、情绪 deltas、`proactive_pending`、`standalone_proactive`、`mood_event_queue`、`standalone_chat.db`）。本文**新增三行**（必须同一条规则：一个字段一个 writer）：

| 新增状态 | 唯一 owner | 其他模块 |
|---|---|---|
| `CallSession`（通话态、绑定会话、lane 表） | 插件 `turn/call-session.js`（内存 + 落盘快照） | 客户端只读（SSE 投影） |
| `SpeechQueue`（待播/在播/已播边界） | 客户端 `audio/playback.js`（唯一播放者） | 服务端只读队列（`/voice/queue`），不得自行推断已播 |
| `WorkFrame`（turn/step/工具类别/耗时/插话） | 插件 `turn/progress.js`（从事件投影，只读事实） | T/闸门只读 digest |

> 冲突提醒：现在「已播边界」由客户端 `playedMs()` 计算（`client.js:1778-1782`）并回传（`:1878`），而服务端也维护 `speakQueue`（`index.js:515-523`）——两者都可能被当成「已播」的真值。本文明确：**已播只由客户端权威**，服务端只保存客户端回报的快照。

### 1.4 一次通话/一次插话，钱花在哪（现状链路）

```text
用户开口
  │ VAD：80ms 帧；silenceMs 700 / minSpeechMs 350（client.js:2245）
  │ MediaRecorder 整段 → decodeAudioData → 16k WAV（client.js:2410-2418）  ← 只能 stop() 后拿到完整文件
  ▼
POST /voice/asr（整段，非流式）→ MiMo 一次性文本（index.js:2301、voice.js:607）
  │ onstop → deliverText（client.js:2419-2422）
  ▼
stepDelivery：写输入框草稿 → inputActions.submit()（client.js:2347-2395）
  │ 宿主写死 queue（facade.ts:196）
  ▼
agent.followup(userMessage) → next-turn（commands.ts:399-400、agent.ts:177-179；`userMessage` 必须是 `{id, role:'user', content:[{type:'text',text}], source:{kind:'plugin:dsh-lysmor-companion'}}`——**`source` 是必填**：`MessageBase` 定义它在 `dsh-llm/src/message.ts:164-189`，`agent-loop/src/agent.ts:447` 对每条消息无条件读 `message.source.kind`；裸字符串或漏 `source` 会 schema 失败或运行时 TypeError）
  │ 当前轮仍在跑 → 等 turn/end（实测 p50 127.1s / p95 1295.4s）
  ▼
新一轮：pre-step 召回（预算 800/1500ms）→ LLM → 首句 → TTS 首音（估算 0.6s）
```

另一条路（朗读中打断）：

```text
VAD 检测到用户持续发声 → duck 0.5s → suspend 2s → commit（barge.js:12）
  → POST /interrupt → cutSpeech + `agent.cancel({kind:'user'}, {keepInbox:true})`（index.js:2353-2378、:2372；**keepInbox 在第二个参数**，写成单参对象会让 `cancel` 清空收件箱）
  → 当前轮中止（aborted），本轮不写回（agent.ts:378-382/405）
```

三段核心代价（实测/估算）：

| 段 | 现状 | 证据 |
|---|---|---|
| 断句+编码 | 静音 700ms + 整段编码/重采样 | `client.js:2245`、`2410-2418`；latency §1.2 |
| ASR | 整段一次性，无 partial | `index.js:2301`、`voice.js:607`；latency §1.2 |
| 投递等待 | **等轮末**（p50 127.1s / p95 1295.4s） | 本次实测 + `facade.ts:196` |

### 1.5 缺陷总表（R 编号；后续章节逐条对应）

> 严重度：**S1** 会让用户以为她坏了/丢数据；**S2** 明显伤体验；**S3** 结构性/可观测性。每条都有证据，未核实的标 `[未核实]`。

| # | 缺陷 | 证据 | 级别 | 本文落点 |
|---|---|---|---|---|
| R-01 | 插话只能排队到轮末（无 steer 路径） | `facade.ts:196`、`commands.ts:399-400`；实测 p95 1295.4s | S1 | §5.3 / M1 |
| R-02 | 朗读期打断 = 取消整轮（工作作废） | `client.js:2483-2490`、`index.js:2372` | S1 | §5.3 / M1 |
| R-03 | 中止轮不写回鱼脑（`turn-stopping` 只在成功路径） | `agent.ts:378-382`、`405`；`index.js:737-798` | S1 | §5.7 / M1 |
| R-04 | 先 steer 后 stop 的指令滞留（wake 不锁存） | `agent.ts:171-174`、`239-241`、`279-281` | S1 | §5.3 / M1 |
| R-05 | 工具前旁白可能被念半句（700ms grace + 遇 tool 即 cut） | `index.js:607`、`635-648` | S2 | §5.2 / M2 |
| R-06 | 「一轮以工具结束」时把工具前旁白当 final 念 | `index.js:706-733` 缺「晚于最后一个 tool/result」判据 | S2 | §5.2 / M2 |
| R-07 | 工具期完全无反馈（静默占比 40.7%） | 实测；`index.js:635-648` | S2 | §5.5 / M2 |
| R-08 | 通话条文案静态（`callPhase` 由播放态驱动） | `client.js:2309`、`2416`、`1666`、`2686-2691` | S2 | §5.5 / M2 |
| R-09 | 全链路无打点（`first_audio_ms` 零命中） | latency §1、P0-1；本次实测无法测误播率 | S2 | §5.11 / M0 |
| R-10 | 队列 400ms 轮询 + 串行 TTS（第 2 句等第 1 句） | `client.js:2843-2856`、`:2859` | S2 | §5.2 / M2 |
| R-11 | 采集只能整段（MediaRecorder），无 partial ASR | `client.js:2410-2418`；latency P0-5/P1-1/P1-2 | S2 | §5.1 / M3 |
| R-12 | pre-step 每步 await 召回（预算 800/1500ms） | latency P1-3；`index.js:410-498` | S2 | §5.6 / M3 |
| R-13 | 记忆 FTS 无维护者（0 生产写入；15/25 行） | design-v3 B4（`[实测]`） | S1 | §5.7 / M4 |
| R-14 | 记忆衰减公式与定稿不一致（半衰期 5.8 天） | design-v3 B3 / D1 | S1 | §5.7 / M4 |
| R-15 | `status=duplicate` 不过滤污染召回/注入 | design-v3 B5；`memory.js:63/97` | S2 | §5.7 / M4 |
| R-16 | 记忆有 12 个写入点（4 INSERT + 8 UPDATE），无统一写者 | design-v3 D2/D11 | S1 | §5.7 / M4 |
| R-17 | 人格文件不在备份内（不可恢复） | design-v3 B8 / D12 | S1 | §5.7 / M4 |
| R-18 | 动作默认 priority=3(FORCE) 无条件打断 | design-v3 B1；`live2d.js:156`、`client.js:2034/2042` | S2 | §5.9 / M4 |
| R-19 | 视频页 600ms 清写表情 + 无 beforeModelUpdate | design-v3 B2 / D5 | S2 | §5.9 / M4 |
| R-20 | 两个前端两套事实（模型/表情/口型各自实现） | design-v3 §2.4 | S3 | §5.10 / M4 |
| R-21 | 无 `engines.dsh`、无插件↔鱼脑 protocolVersion 握手 | design-v3 B7 / D6 | S2 | §5.8 / M4 |
| R-22 | 自检四类失败不可区分（timeout vs refused） | design-v3 B9；`resilience.js:5` | S3 | §5.11 / M4 |
| R-23 | 注册期任一模块 throw 影响全插件 | design-v3 D8 | S3 | §2.5 / M4 |
| R-24 | 单脑守卫测试过严（ids 恰为 W1-W3、`followup`/`llm.stream` 唯一） | `tests/single-brain.test.mjs:32/53-58/64-71` | S3 | §2.6 / M2 |
| R-25 | 记忆写回 `plugin:` 源被跳过 → note 的「记下了」是假承诺 | `index.js:755`；interjection §4.3.4 | S2 | §5.7 / M4 |
| R-26 | 面板路由无统一鉴权层（部分只靠 localhost/token 各自判断） | `index.js:1316-2578` 各路由自行处理 `[未核实]` 是否有遗漏 | S2 | §5.12 / M4 |

| R-27 | T 的回复过不了 `speechGate`（无 T 分支则静默） | `index.js:591-600`、`652-658`、`713-714`；interjection §4.2.2 | S1 | §5.4 / M3 |
### 1.6 与既有文档的冲突（显式，不静默改写）

| # | 冲突 | 本文立场 | 处理 |
|---|---|---|---|
| C-01 | latency P0-2 第 1/3 步要求「调工具前先念一句」「短中间说明可念」；interjection §3.1 明确「不念 commentary」 | 以 interjection 为准：**commentary 不进 TTS** | latency 文档 :329 已有反向指针；本文 §5.2 再写明 |
| C-02 | design-v3 D9 的 `barge_in`（停播并听）与 `stop`（丢弃 turn），未规定 cancel 归属；interjection 要求 barge 不 cancel | 保留三态语义，**明确 barge 不 cancel**，并新增 L2 请求级中断 | §5.3；§9.3 |
| C-03 | design-v3 D13 断言「`LLM_PURPOSES` 长度不变」；本文需要新增 `route` 用途（非对话） | 改为「**只允许新增非对话用途；dialogue 仍 403**」 | §2.6；§9.3 |
| C-04 | interjection 的 P1-2 提议 `agents.create` 建 side 会话；但宿主 side 是 fork 构造（`commands.ts:300-317`），`list()` 不过滤 origin（`list.ts:110-143`） | 本文把 T 的载体改为**三选一 + 探针前置**，不假设「侧栏隐藏」 | §5.4；§10 U3 |
| C-05 | `state-ownership.md` 只列 `life_state`/情绪/proactive；新增的通话/播放/WorkFrame 状态无 owner | 本文补三行（§1.3），并规定「已播只由客户端权威」 | §1.3；§9.4 |
| C-06 | `architecture.md` 的模块表没有插件内部模块 | 本文补充插件内部模块表（§2.2），端口/进程不变 | §2.2 |
| C-07 | `dsh-plugin-gap-analysis.md` 的 G-01…G-26 与 R 编号重叠 | 本文只收与本次重构相关的项；其余仍以 gap-analysis 为准 | §9.5 |
| C-08 | latency P0-3 建议 `SPEECH_GRACE_MS` 降到 150–200ms；interjection P0-3 要求「work 态 text-delta 不入队」 | 两者可共存：grace 只影响「首句是否已被念出」，**work 态仍不入队**；grace 仅作为「工具尚未出现时的投机窗口」 | §5.2 |

---

## 2. 目标架构（v4）

### 2.1 七条不变量（违反即回滚）

| # | 不变量 | 现状是否满足 | 怎么守 |
|---|---|---|---|
| I1 | **单脑**：语音里每一句都由一个 DSH 会话生成；插件不编话、不拿旁路 LLM 当嘴 | 满足（`single-brain.js`） | `contract/single-brain.js` + 守卫测试（W1–W5） |
| I2 | **一个会话同时只有一个 turn**；并发靠第二条会话，不靠改宿主 | 满足（宿主硬约束，`agent.ts:378-383`） | `turn/lane.js` 只允许 W/T 各一 turn |
| I3 | **事实源唯一**：会话日志是唯一事实；旁线不复制主历史 | 部分（T 未实现） | 只 inject 摘要，不复制原文（§5.4） |
| I4 | **可见性三级**：final 可朗读；commentary 只进审计；tool 只折算进度 | 部分（边缘漏） | `classifyTurnSpeech` 纯函数 + 4 类轮次测试 |
| I5 | **已播即算**：播出去的句子算「她说过的话」，进写回 | 不满足 | `playedSentences` 记账 + 写回并集（§5.2） |
| I6 | **单写者**：每个状态一个 owner（`state-ownership.md` 规则） | 部分（新增状态无 owner） | §1.3 三行 + owner 测试 |
| I7 | **失败必须可区分**：timeout / refused / 4xx / version-mismatch 不混为一谈 | 不满足（`resilience.js:5`） | `sys/errors.js` + health 四类（§5.11） |

### 2.2 分层与模块

```text
L7 观测    metrics.js  health.js  replay/（离线回放）  tests/（守卫+负控）
L6 形象    presence/motion.js  presence/expression.js  presence/lipsync.js
L5 记忆    memory/read.js  memory/outbox.js  fish: memory_writer.py  recall.py  ledger.py
L4 上下文  context/assembler.js  context/budget.js  persona/read.js  state/*.js
L3 编排    turn/lane.js  turn/call-session.js  turn/admission.js  turn/interrupt-policy.js  turn/cue.js
L2 流量    turn/gate.js（规则+分类器）  turn/progress.js  turn/vis.js（可见性判定）
L1 语音    speech/asr.js  speech/tts.js  speech/splitter.js  audio/playback.js（客户端）  audio/capture.js（客户端）
L0 传输    host/plugin.js  host/routes/*.js  brain/client.js  shared/events.js
```

**模块表（文件名即落地位置；括号内是行数预算）**

| 模块 | 职责 | 输入 → 输出 | 依赖 |
|---|---|---|---|
| `host/plugin.js`（~250） | 面级注册（bridge/voice/gate/live2d/memory/panel），拓扑排序，`failedFaces[]` | ctx → 面注册结果 | 下面所有面 |
| `host/routes/*.js`（~600） | 31 条路由按面拆分；统一鉴权与错误码 | HTTP/SSE → JSON | `shared/events`、`sys/errors` |
| `shared/events.js`（~150） | `LyEvent` 信封、seq/ts 生成、SSE 编码、版本号 | 内部事件 → 线格式 | 无 |
| `brain/client.js`（~350） | 鱼脑 HTTP 客户端；protocolVersion 握手；幂等键；四类错误 | 请求 → 语义化结果 | `sys/errors`、`sys/budget` |
| `speech/asr.js`（~200） | 整段/预览两态 ASR；`{text,isFinal,requestId}`；requestId 单调 | PCM/WAV → 文本 | `brain/client` |
| `speech/tts.js`（~250） | 流式合成、缓存、并发配额、首音打点 | 文本 → PCM 流 | `brain/client`、`sys/metrics` |
| `speech/splitter.js`（~120） | 句级切分（minFirst 6–8 / 后续 20–48 / 从句降级） | 流式文本 → 句子 | 无（纯函数） |
| `audio/capture.js`（~450，客户端） | AudioWorklet 采集、VAD 决策、两级断句、重开窗口 | 麦克风 → PCM 块 → ASR 请求 | `speech/asr` |
| `audio/playback.js`（~600，客户端） | **唯一播放者**：lane 表、优先级、duck/淡出、已播边界 | SpeechItem 流 → 音频 + 已播边界 | 无 |
| `turn/gate.js`（~350） | 规则层 + 分类器；六路由；admission 五态 | Utterance + digest → RouteResult | `brain/client`（purpose=route） |
| `turn/admission.js`（~200） | 把 RouteResult 变成宿主动作（steer/followup/inject/cancel）；竞态 | RouteResult → AdmissionResult | DSH agent API |
| `turn/lane.js`（~250） | W/T 生命周期、T 的载体探针、幂等键 | 通话事件 → lane 状态 | `agents`/`subagent` 服务 |
| `turn/call-session.js`（~300） | 通话状态机、绑定、挂断清理 | 开始/结束 → CallSession | `turn/lane` |
| `turn/progress.js`（~250） | 从 `session/event` 投影 WorkFrame/ProgressSnapshot | 事件 → 状态 + 进度 | `shared/events` |
| `turn/vis.js`（~120） | final/commentary/tool 判定（纯函数） | 事件序列 → 可播文本 | 无 |
| `turn/interrupt-policy.js`（~200） | 三态（backchannel/barge/stop）+ L1/L2/L3 | VAD+文本 → 决策 | `barge.js`（阈值） |
| `turn/cue.js`（~120） | 主动消息，受通话态门控 | cue → followup | DSH agent API |
| `context/assembler.js`（~300） | L1 稳定前缀 + L2 易变；分层预算；compaction 安全 | 会话 → 注入文本 | `persona`、`memory`、`state` |
| `context/budget.js`（~80） | 各段字符/token 预算，超限裁剪顺序 | 段 → 裁剪后 | 无 |
| `memory/read.js`（~180） | 只读 livingmemory.db；`status='active'` 过滤 | 查询 → 记忆行 | 无 |
| `memory/outbox.js`（~250） | 写回队列：幂等、held、dead、分片 | turn → 投递 | `brain/client` |
| `presence/motion.js`（~200） | 动作 priority 显式映射、rejected 可见 | 动作 → motion 调用 | `live2d` 库 |
| `presence/expression.js`（~250） | `beforeModelUpdate` 单点写参数、override 策略 | 情绪 → 参数 | 模型 |
| `sys/metrics.js`（~200） | 环形 50 条打点、p50/p95 计算、只读出口 | 计时点 → 统计 | 无 |
| `sys/health.js`（~200） | 四面探活、四类错误、`skippedChecks[]` | 探针 → HealthReport | 各面 |
| `sys/errors.js`（~100） | 错误码表与分类 | 异常 → 语义化错误 | 无 |
| `sys/config.js`（~300） | schema v4、迁移、校验 | 文件 → 配置 | 无 |
| `contract/single-brain.js`（~60） | W1–W5、`LLM_PURPOSES`（含 `route`） | 用途 → 允许/拒绝 | 无 |

### 2.3 三条数据流（单向，禁止回环）

```text
① 输入：麦克风 → audio/capture → speech/asr → turn/gate → turn/admission → DSH agent（steer/followup/inject/cancel）
② 输出：DSH 事件 → turn/progress（进度） + turn/vis（可播文本）→ speech/splitter → speech/tts → audio/playback → 喇叭 + 已播边界
③ 状态：DSH 事件 + 播放回报 → turn/progress → SSE /voice/events → 通话条/气泡/T 的 digest
```

硬规则：

- **只有 `audio/playback.js` 能出声**（现状服务端 `speakQueue` 只是待播登记，`index.js:515-523`）；任何模块不得直接 `AudioContext.start`。
- **只有 `turn/gate.js` 能对宿主下插话动作**（现状 `client.js` 直接 `inputActions.submit()`，`client.js:2347-2395`）。
- **只有 `turn/progress.js` 能读 `session/event` 做投影**（避免多处各自解析，现状 `index.js:695` 与 `706` 两处钩子各取所需）。

### 2.4 通道与端口（不改拓扑，只加一条 SSE）

| 通道 | 现状 | v4 |
|---|---|---|
| HTTP 路由 | 31 条 `/__lysmor-companion/*`（`index.js:1316-2578`） | 归并为 6 组（voice/turn/panel/memory/presence/sys），旧路径**保留别名一个版本** |
| 队列 | 400ms 轮询 `/voice/queue`（`client.js:2859`） | `/voice/events`（SSE，`Last-Event-ID`）+ 400ms 兜底 |
| 视频 WS | `/__lysmor-companion/ws/video` → 鱼脑 `/ws`（`index.js:2239`） | 不变 |
| 鱼脑 HTTP | `bridge.js`（`/api/send`、`/api/turn`、`/api/recall`、`/api/prompt-fragment`） | 加 `protocolVersion` 与幂等键；不改既有路径 |

### 2.5 注册期隔离（D8 落地）

```js
// host/plugin.js 伪代码
const faces = ['bridge','voice','gate','presence','memory','panel','sys']
const failed = []
for (const face of topoSort(faces)) {
  try { face.register(ctx) } catch (e) { failed.push({ face, code: classify(e), message: e.message }) }
}
ctx.systemPrompt.section(...)   // 永远注册：人格不能因某个面失败而消失
```

- 面间依赖拓扑：`bridge → voice/gate/presence → panel/system`；环内失败只跳过环内（D8）。
- `failedFaces[]` 进 `/health` 与面板（可见的降级，不静默）。
- **人格 section 必须无条件注册**：否则「某个面 throw → 她失声」正是 D6 批评的失败模式。

### 2.6 单脑契约的扩展（W1–W5）

| 发言点 | 产生者 | 是否进语音 | 备注 |
|---|---|---|---|
| W1 | DSH 主轮 final | ✅ | 现状 |
| W2 | cue → followup | ✅ | 现状（`cue.js`） |
| W3 | 工具输出 | ❌ | 现状（不朗读不进人格） |
| W4 | 通话线 T（side 会话） | ✅ | 新增：tab 同一人格段驱动、工具禁用 |
| W5 | `/voice/say` 直接入口 | ✅ | 新增：**必须复用 `deliverToSessions` 的注入路径**，不再新增第二个 `.followup(` |

`LLM_PURPOSES` 增 `route`（非对话用途，只输出 5–20 token JSON）；`classifyLlmPurpose` 对 `dialogue|chat|reply` 仍 403。**未知 purpose 归 `other` 放行**（`single-brain.js:16-21`），所以 `route` 的增列是**可观测性**而非行为前置——这一点与 D13 的「长度不变」冲突，按 C-03 处理。

守卫测试改写（R-24）：

```js
// 现状：assert.deepEqual(SPEAK_SITES.map(x=>x.id), ['W1','W2','W3'])  // :32
// 现状：assert.equal(findCalls('llm.stream(').length, 1)               // :53-58
// 现状：assert.equal(findCalls('.followup(').length, 1)                 // :64-71
// v4：白名单 + 理由
const ALLOWED_FOLLOWUP = ['turn/cue.js', 'turn/admission.js']   // W2/W5
const ALLOWED_LLM = ['host/routes/llm-proxy.js', 'turn/gate.js'] // 代理 + route 分类
// 每条白名单在测试文件里写一行理由；新增任何一条都要改这张表（评审可见）
```

### 2.7 目录结构（目标）

```text
dsh-plugin/lysmor-companion/src/
  host/        plugin.js  routes/{voice,turn,panel,memory,presence,sys,llm-proxy}.js
  shared/      events.js  ids.js  ring.js
  brain/       client.js  protocol.js
  speech/      asr.js  tts.js  splitter.js
  turn/        gate.js  admission.js  lane.js  call-session.js  progress.js  vis.js  interrupt-policy.js  cue.js
  context/     assembler.js  budget.js
  memory/      read.js  outbox.js
  presence/    motion.js  expression.js  lipsync.js
  sys/         metrics.js  health.js  errors.js  config.js  budget.js
  contract/    single-brain.js
  (client)  ui/{panel,call,bubbles}.js   audio/{capture,playback}.js
```

> 迁移方式：旧文件保留为**re-export 壳**（`src/index.js` export 新 `host/plugin.js` 的 `apply`），保证插件入口路径不变；每拆一个模块跑一次全量测试（§7）。

---

## 3. 接口与数据结构

> 约定：以下都是**线格式/内存结构**的定义，不是代码；字段名一旦落地即为契约，变更需升 `schemaVersion`（§3.8）。

### 3.1 统一事件信封 `LyEvent`

```ts
type LyEvent = {
  v: 1                        // 信封版本；不兼容变更 +1
  id: string                   // `<source>:<seq>`，SSE 的 Last-Event-ID 用它
  ts: number                   // 毫秒，单调（用 performance.now 偏移，不依赖墙钟）
  session: string              // 绑定会话 id（W）或 T 的 id
  lane: 'work' | 'talk'        // 两条线
  turn?: number; step?: number
  type: LyEventType
  payload: object              // 见 3.7 各类型
}
type LyEventType =
  | 'call/state' | 'lane/state'
  | 'utterance/captured' | 'utterance/asr' | 'utterance/routed' | 'utterance/admitted'
  | 'work/state' | 'work/progress' | 'work/final' | 'work/end'
  | 'speech/queued' | 'speech/started' | 'speech/cut' | 'speech/ended'
  | 'sys/health' | 'sys/metric'
```

为什么要有信封：现状是「每个路由各自拼 JSON」（如 `/interrupt` 返回 `{played_ms,cut,cancelled,why}`，`index.js:2375`），客户端要按路由猜字段。统一信封后，客户端只写一个 `switch(type)`（对齐 Claude SDK 的块类型分层，interjection §2.C2）。

### 3.2 会话/轮次/工作帧

```ts
type CallSession = {
  id: string
  boundSession: string         // 绑定的 DSH 会话（W）
  kind: 'voice' | 'video'
  state: 'idle'|'connecting'|'live'|'degraded'|'ending'
  lanes: { work: LaneState; talk?: LaneState }
  startedAt: number
  caps: { talk: boolean; events: boolean; steer: boolean }   // 能力探测结果（F7 版本门禁）
}

type LaneState = {
  lane: 'work'|'talk'
  session?: string             // T 的 session id；W 用 boundSession
  turn?: number                // 当前 turn（null = 空闲）
  status: 'idle'|'running'|'cancelling'
  lastBoundaryAt?: number      // 最近一次 step 边界（steer 可被消费的理论时刻）
}

type TurnFrame = {
  turn: number; startedAt: number; endedAt?: number
  reason?: 'completed'|'aborted'|'error'|'blocked'|'interrupted'|'max-tokens'
  steps: StepFrame[]
  toolMs: number               // 本 turn 工具耗时合计（只从事件算）
  interjections: string[]      // 本轮吸收的 utteranceId
}

type StepFrame = { step: number; startedAt: number; endedAt?: number; tools: ToolFrame[] }
type ToolFrame = {
  callId: string; name: string; category: ToolCategory
  startedAt: number; endedAt?: number; ok?: boolean; background?: boolean
}
type ToolCategory = 'fs-read'|'fs-write'|'shell'|'search'|'web'|'subagent'|'schedule'|'other'

type WorkFrame = {
  session: string; lane: 'work'
  turn?: number; step?: number
  phase: 'idle'|'thinking'|'tool'|'streaming'|'finalizing'|'aborted'
  tool?: { name: string; category: ToolCategory; startedAt: number }
  elapsedMs: number; lastProgressAt: number
  goalGist?: string            // 本轮 user 消息前 80 字（只给 T/闸门，不进语音）
}
```

来源约束：`ToolFrame` 只能由 `tool/call`/`tool/result` 生成（`dsh-session` 事件；callId 在 `data.callId` 与 `data.message.toolCallId` 两处，**必须都兼容**——这是本次统计踩过的坑）。`work/tool` 事件必须早于工具结果（§10 U6）。

### 3.3 语音条目与播放状态

```ts
type SpeechItem = {
  id: string                   // `sp-<seq>`
  seq: number                  // 全局单调；同 lane 内按 seq 播
  lane: 'work'|'talk'
  kind: 'final'|'ack'|'filler'|'chat'
  turn?: number
  sentenceId: string           // `s-<turn>-<n>`；已播边界以它为单位
  text: string
  chars: number
  tts?: { voice: string; style?: string; cached: boolean }
}

type PlaybackState = {
  lane: 'work'|'talk'
  itemId?: string; sentenceId?: string
  offsetChars: number           // 句内已播字符（由 AudioContext 时钟换算）
  ducked: boolean
  updatedAt: number
}
```

**已播边界回报**：`POST /voice/played`（新）或复用 `/interrupt` 的 `played` 字段，形状 `{lane, sentenceId, offsetChars, at}`。服务端只保存快照（§1.3），不自行推断。

### 3.4 插话：`Utterance` / `RouteResult` / `AdmissionResult`

```ts
type Utterance = {
  id: string                   // `u-<requestId>`；ASR requestId 同名（幂等键）
  session: string
  text: string
  t0: number                   // VAD 判停时刻
  tAsr: number                 // ASR 返回时刻
  duringPlayback: boolean
}

type Route = 'backchannel'|'work'|'stop'|'note'|'talk'|'newtask'
type RouteResult = {
  route: Route
  confidence: number           // 0..1；规则命中 = 1
  source: 'rule'|'model'|'fallback'
  level?: 'L1'|'L2'|'L3'      // 仅 work/stop 有
  why?: string                 // ≤12 字，只进日志
  latencyMs: number
}

type AdmissionResult = {
  utterance: string
  route: Route
  result: 'steered'|'queued'|'started'|'duplicate'|'expired'|'failed'|'none'
  // 五态（steered/queued/started/duplicate/expired）+ 两个**非投递**结果：
  // failed = 宿主动作抛错（绝不冒充成功，也不计 admitted）；none = backchannel/talk 不投递给 W。
  // 客户端必须结合 route 出文案（route=stop 才是「好，停了」），只看 result 会把 stop 显示成「新轮开始」。
  turnBefore?: number
  expectedTurn?: number
  delivery?: 'failed'|'none'   // 仅当 result 为 failed/none 时给（可选字段，便于旧客户端按五态 switch）
  at: number
}
```

`expired` 是**插件自算**：DSH 的 `agent.steer` 无 `expectedTurnId`（`agent.ts:181-183`），不能写成「宿主拒绝」（interjection §4.10.1 已改）。

### 3.5 进度快照与 digest

```ts
type ProgressSnapshot = {
  session: string; turn?: number; step?: number
  phase: WorkFrame['phase']
  label: string                // 「看文件… 第 2 步 · 8s」
  category?: ToolCategory
  elapsedMs: number
  silentMs: number             // 距上次可感知反馈的时长（用于「超过 20s」提示）
}

type GateDigest = {            // 只给闸门与 T，≤200 字
  task: string                 // 一句话目标
  step: string                 // 「第 2 步 · 看文件」
  elapsed: string              // 「8s」
  last: string                 // 「正在读 docs/design-v3.md」
}
```

digest 由 `turn/progress.js` 从事件计算，**不允许模型自述**（对齐 interjection §2.C3 与 interjection §4.4.4）。

### 3.6 HTTP 路由（v4 归并表；旧路径保留别名一个版本）

| v4 路由 | 方法 | 作用 | 对应现状 |
|---|---|---|---|
| `/voice/events` | GET(SSE) | 统一事件流 | 无（新增；latency P1-4） |
| `/voice/say` | POST | 插话入口（唯一） | `deliverText`→`inputActions`（`client.js:2397-2401`） |
| `/voice/queue` | GET | 兜底拉取（旧客户端） | `index.js:2334` |
| `/voice/played` | POST | 已播边界回报 | `/interrupt` 的 `played` |
| `/voice/asr` | POST | 整段/预览 ASR | `index.js:2301` |
| `/voice/tts` | POST | 合成（缓存/并发） | `index.js:2287` |
| `/voice/stream` | POST | 流式合成 | `index.js:2427` |
| `/turn/interrupt` | POST | 三态打断（`cancel:true` 才 abort） | `index.js:2353` |
| `/turn/state` | GET | CallSession/WorkFrame 快照 | 无（集中） |
| `/panel`、`/studio`、`/workbench`、`/data`、`/asset`、`/config` | GET/POST | 面板与配置 | 既有（`index.js:1353/2164/1722/2006/2024/1468`） |
| `/memory/*` | GET | 只读记忆查询（status=active） | `index.js:2180` 等 |
| `/presence/*` | POST | 动作/表情单一入口 | `live2d/actions`（`index.js:2478`） |
| `/sys/health` | GET | 四面健康 + failedFaces + protocolVersion | 无（新增） |
| `/voice/timings` | GET | 环形打点（M0-1 已实现；M4 归并到 `/sys/*` 时保留别名） | 无（新增；latency P0-1） |
| `/llm/v1/chat/completions` | POST | 代理（含 `route` 用途） | `index.js:2578` |

> 归并原则：按**面**分组（voice/turn/panel/memory/presence/sys），一个面一个文件；旧路径用 302 或直接别名转发，**一个版本后删除**并在 `CHANGELOG` 标注。

### 3.7 SSE 事件与载荷

```text
event: call/state      data: {state, kind, lanes:{work:{status,turn},talk?:{...}}}
event: work/state      data: {phase, turn, step, category?, elapsedMs}
event: work/progress   data: {turn, step, elapsedMs, silentMs}   // ≥1s 节流
event: work/final      data: {turn, chars}                        // 只报长度，不报正文
event: work/end        data: {turn, reason}
event: utterance/routed data: {id, route, confidence, source, level?, latencyMs}
event: utterance/admitted data: {id, result, turnBefore?}
event: speech/queued   data: {id, lane, kind, seq, chars}
event: speech/cut      data: {lane, sentenceId, offsetChars}
event: sys/health      data: {status, findings[], warnings[], skippedChecks[]}
```

约束：**不传正文、不传工具参数/结果、不传 reasoning**；`id` 用于 `Last-Event-ID` 重连；事件只增不改语义（新字段可加，旧字段不删）。

> **线格式（2026-12-17 M2 修订）**：SSE 的 vent: 行为事件类型、id: 行为游标；data: 是**完整 LyEvent 信封** {v,seq,id,ts,session,lane,type,payload}（单行 JSON），不是仅 payload——客户端据此做会话过滤（?session= 当前仅客户端过滤）。原因：只发 payload 会丢 session（M0-2 审查 L-4）。

### 3.8 鱼脑协议扩展

| 扩展 | 形状 | 用途 |
|---|---|---|
| `GET /api/health` | `{ok, protocolVersion, schemaVersion, ts}` | 插件启动握手；不匹配 → 降级但**对话仍可用**（D6） |
| `POST /api/turn` | 请求加 `idempotencyKey`；响应加 `accepted` | 重放不重复写记忆 |
| `POST /api/recall` | 响应加 `traceId` 与 `miss`（未命中原因） | 召回可观测；「读失败」与「没有记忆」区分 |
| `POST /api/call-note` | `{session, notes:[{text, at}], summary?}` | note 与通话摘要的持久化（§5.7）；未实现前 T 话术不承诺 |
| 统一写者 | `memory_writer.write({op, row, runId, textSha})` | 4 INSERT + 8 UPDATE 收敛（D2/D11） |

### 3.9 配置 schema v4（新增字段与默认值）

```json
{
  "schemaVersion": 4,
  "voice": {
    "asr": { "mode": "final", "preview": false, "previewMinMs": 400, "reopenMs": 800 },
    "tts": { "concurrency": 2, "cacheSize": 64, "fallback": ["mimo", "text"] },
    "graceMs": 200, "splitMinFirst": 8, "splitMaxFirst": 60, "splitRest": 32
  },
  "gate": { "enabled": true, "modelBudgetMs": 250, "minConfidence": 0.6, "defaultRoute": "work" },
  "talk": { "enabled": false, "carrier": "probe", "maxTokens": 160, "firstAudioBudgetMs": 1200 },
  "interrupt": { "levels": ["L1","L2","L3"], "bargeCancels": false },
  "progress": { "nudgeAfterMs": 20000, "nudgeEveryMs": 30000, "nudgeEnabled": false },
  "memory": { "statusFilter": "active", "recallFormula": "v2", "writerStrict": true },
  "presence": { "defaultPriority": "normal", "expressionHook": true },
  "obs": { "timings": true, "events": true, "sampleRate": 1.0 }
}
```

迁移：`config.js` 读旧字段 → 映射到 v4 → 写回带 `schemaVersion`；旧字段保留一版并标 deprecated（避免用户配置丢失）。

### 3.10 错误码（四类 + 业务码）

| 类 | 码 | 含义 | 处理 |
|---|---|---|---|
| `timeout` | `E_TIMEOUT_UPSTREAM` / `E_TIMEOUT_LOCAL` | 上游超时 / 本地预算超时 | 退避重试；UI 显示「慢」而非「坏」 |
| `refused` | `E_REFUSED` | 连接被拒（鱼脑未启动） | 退避 + 明确提示「鱼脑没开」 |
| `http` | `E_HTTP_4XX` / `E_HTTP_5XX` | 上游返回 | 4xx 进 dead（不重试）；5xx 退避 |
| `version` | `E_VERSION_MISMATCH` | protocolVersion/schemaVersion 不匹配 | held 队列 + 告警；对话继续 |
| 业务 | `E_NO_BIND` / `E_STEER_UNAVAILABLE` / `E_TTS_EMPTY` / `E_ASR_EMPTY` | 未绑定/不可 steer/空音频/空文本 | 各自降级（§6） |

---

## 4. 状态机与时序

### 4.1 CallSession 状态机（`turn/call-session.js`）

```text
idle ──开始通话──▶ connecting ──绑定成功──▶ live
                       │                    │  ├─ 鱼脑离线/降级 ─▶ degraded ──恢复──▶ live
                       │ 绑定失败/超时        │
                       ▼                    ▼
                    ended ◀──挂断/超时/崩溃── ending ──清理完成──▶ ended
```

| 迁移 | 守卫 | 动作 | 失败回退 |
|---|---|---|---|
| idle→connecting | 选择会话、读配置、建 `CallSession` | 并行：预合成 ack（§5.3）、探测 `agents`/`steer` 能力、建 T 探针（若启用） | 任一失败 → `degraded`，仍可通话（单线） |
| connecting→live | 绑定会话存在、mic 授权成功 | 打开 SSE、启动进度投影、`/voice/events` 首帧 | 授权失败 → ended + 明确提示 |
| live→degraded | 鱼脑 refused/timeout、T 失败、SSE 断线 | 保留 W 通话；降级路径（预录 ack、轮询） | 自动重连（退避 0.5/1/2/4s），恢复回 live |
| live→ending | 挂断、会话切换、页面卸载、空闲 30 分钟 | 停播、清两 lane 队列、`dispose T`、写 `CallSession` 统计 | 清理超时 5s 强制结束 |

### 4.2 Utterance 生命周期

```text
captured ─▶ asr-running ─▶ routed ─▶ admitted ─▶ resolved
   │             │            │          │
   │             ├─ asr 空 ─▶ dropped    ├─ steered / queued / started / duplicate / expired
   │             └─ asr 超时 ─▶ dropped  │
   └─ VAD 误切（重开窗口内继续）→ 同一 utterance 继续录音
```

超时与预算（目标值）：

| 阶段 | 预算 | 超时处理 |
|---|---|---|
| VAD 断句 | silence 400ms（preview）/ 700ms（final 兼容） | 重开窗口 800ms：期间有声则作废 preview |
| ASR | preview ≤1.5s；final ≤4s | 超时 → `dropped` + UI「没听清」；**不静默** |
| 路由 | 规则 0ms；模型 250ms | 超时 → 默认 `work`（§5.3） |
| admission | 1s 内完成 `steer/followup/inject` 调用 | 失败 → `followup` 或 `expired` 重投一次 |

### 4.3 工作轮（Work lane）状态机

```text
                 ┌────────── 用户插话（L1）───────────┐
                 ▼                                     │
idle ──turn/start──▶ thinking ──tool/call──▶ tool ──tool/result──▶ thinking
                       │                        │                   │
                       │                        └─（长工具 >阈值 → 进度提示）
                       ├─ text-delta ─▶ streaming（可朗读 final 段）
                       │                    │
                       │                    ├─ tool-call-delta ─▶ tool（cutSpeech）
                       │                    └─ 轮末 ─▶ finalizing ─▶ idle
                       │
                       ├─ cancel（L3）─▶ aborted ─▶ idle（兜底写回）
                       └─ 错误 ─▶ idle（error 写回 + 健康上报）
```

- `streaming` 与 `tool` 的区别决定 L2 是否可用（§4.6、§5.3）。
- `aborted` 是**独立终态**，必须触发兜底写回（R-03）。
- 状态由 `turn/progress.js` 从 `session/event` 单向投影；**任何模块不得自行改状态**（单写者）。

### 4.4 播放（Playback）状态机（客户端 `audio/playback.js`）

```text
idle ──enqueue(item)──▶ queued ──轮到──▶ playing ──ended──▶ idle
                          │              │  │
                          │              │  ├─ VAD voiced ─▶ ducked ──(barge/stop/无事)──▶ playing/idle
                          │              │  └─ cut（lane clear）─▶ cut ─▶ idle
                          │              └─ 同 lane 新 item 到达 ─▶ 排序后继续
                          └─ 挂断/清队 ─▶ idle
```

| 事件 | 规则 |
|---|---|
| 用户开口（VAD voiced） | 立即 duck（音量线性降到 0.25 于 0.5s），**不 cancel** |
| barge commit（≥500ms 持续） | 停播并清「当前 lane 的未播」；写已播边界；`/voice/say` 路由；**不 cancel W** |
| stop 判定 | 停播、清两 lane 未播、`/turn/interrupt {cancel:true}` |
| 同 lane 新 ack | 只保留最新一条；正在播的 final 不被打断（剩余 >6s 才 duck 播 ack） |
| 跨 lane（T 回复到、W final 在播） | 不抢麦：T 排队；W final 播完再播 T；若 T 已等 >3s 则 duck W 到句末 |
| 挂断 | 清两 lane、`stop()`、淡出 20–60ms |

### 4.5 通话线 T 状态机

```text
absent ──通话开始且 gate.talk.enabled──▶ probing ──探针通过──▶ ready ──收到 talk/ack 路由──▶ replying ──▶ ready
                                            │                                                      │
                                            └─ 探针失败 ─▶ unavailable（退回 P0 预录 ack）            └─ 挂断 ─▶ disposed
```

- `probing` 只在首次需要 T 时做（或通话开始预热）；5 项探针见 interjection §4.2.2 与本文 §5.4。
- **T 的回复必须显式过 `speechGate` 的 T 分支**（`talkSessions.has(sid)` 绕过 bound，`index.js:591-600`），否则静默（R-27，见 §5.4）。

### 4.6 四条关键时序

**时序 A：长工具中，用户说了一句相关的话（`work` L1）**

```text
 t0  用户说完（VAD 判停）
 t0+0ms     gate 规则层判定（0ms）→ route=work, level=L1
 t0+5ms     admission: `agent.steer(userMessage)`（不 cancel）；ack 入队（预录，若开启）
 t0+~50ms   ack 开始播（本地缓存）→ 用户听到「好，记下了」
 t0+~150ms  /voice/events: utterance/admitted → 通话条「已插入当前工作 · 第 2 步」
 t?        当前工具结束 → step 边界 → 模型看到这句话 → 下一步回答并继续
 （当前工具可能还要 27.6s p95；通话条显示「跑命令… 第 2 步 · 41s」）
```

**时序 B：长工具中，用户问了无关的话（`talk`，T 在场）**

```text
 t0 说完
 t0+0ms    gate 规则/模型 → route=talk
 t0+~250ms 分类完成（与 T 并行发起，谁先到不重要）
 t0+~250ms T 的 LLM 首 token（预算 250ms 分类不阻塞 T）
 t0+~600ms T 首音（目标 p50 ≤1.2s，含预热）
            同时 W 的 turn **完全不受影响**；W 的下一步上下文只多一条 digest/note（若有）
```

**时序 C：用户说「停」（L3）**

```text
 t0 说完「停」
 t0+0ms    gate 规则：句首停词、无补语 → stop（L3）
 t0+~10ms  /turn/interrupt {cancel:true} → cutSpeech + `agent.cancel({kind:'user'},{keepInbox:true})`
            预录「好，停了」入队并播
 t0+~100ms /voice/events: utterance/admitted(stop) → 通话条「已停止」
 t0+?      turn/end(aborted) → 兜底写回（source=stop）
           若 inbox 非空 → 补一次 followup（P0-2 滞留修复）
```

**时序 D：她在朗读 final，用户插话「等一下，改成 B」（相关、流式期）**

```text
 t0 用户开口 → duck（不 cancel），W 若正在 streaming 则记录「可打断点」
 t0+300ms  gate → work + level=L2（流式且无工具在跑）
 t0+~10ms  cancel 当前轮 + followup(已生成摘要 + 新指令)，同时 ack「好，改成 B」
           若在工具执行中 → L1（等边界），不 L2（§5.3）
```

### 4.7 竞态矩阵（12 条）

| # | 竞态 | 现状后果 | 守卫 | 回退 | 依据 |
|---|---|---|---|---|---|
| X1 | ASR 期间轮已结束 | 现状 queue 通常无事；steer 空闲开新轮 | 比对 `turn/start` 自算 `expectedTurn` | 记为 `started`（不是错误） | `agent.ts:wakeDriver` 注释 |
| X2 | steer 后 1s 内 stop | 指令滞留（R-04） | stop 分支检查 `inbox.nextStep/nextTurn` | 非空 → 补 `followup` 唤醒 | `agent.ts:171-174/239-241/279-281` |
| X3 | 连续两句 300ms 内到达 | 落序可能反 | 按 `utterance.id`/`t0` 排序；同轮语义重复合并 | 丢弃后到且完全重复的 | interjection §4.3.2 |
| X4 | 分类超时（>250ms） | 无（现状无分类） | 250ms AbortController | 默认 `work`；明显寒暄降 `talk` | §5.3 |
| X5 | 分类与 T 并行，T 先说 | 无 | T 只说中性句；route 到了再补正确 ack | `stop` 时补「好，停了」 | interjection §4.3.4 |
| X6 | 双 T（热重载/重试） | 无 | 幂等键 `boundSession→talkSessionId`；创建前反查 | 已有则复用 | interjection §4.7 F9 |
| X7 | T 被 compaction | 无 | 每步重建契约段 | 检测丢失 → 重注入 | §5.4 |
| X8 | 挂断时仍在生成 | 现状 `SPEECH.stop()` 但句子可能入队 | `CallSession.state=ending` 后拒收新 item；清两 lane | 强制停止，写结束统计 | `index.js:515-523` |
| X9 | 用户连说两次「停」 | 无 | 第二次因无活动轮 → 幂等 `duplicate` | UI 不重复播 | §5.3 |
| X10 | 宿主升级/API 变化 | 崩溃或静默 | 启动能力探测 `caps{steer,events,talk}`；`engines.dsh` | 降级到单线 + 预录 ack | §5.4、§5.11 |
| X11 | SSE 断线重连 | 无 | 客户端 `Last-Event-ID`；服务端保留最近 50 条 | 重连后补发，重复 id 忽略 | §3.7 |
| X12 | 播放结束与轮末 final 同时到 | 乱序 | 同 lane 按 `seq`；跨 lane 走仲裁 | 丢弃过期 ack（turn 已变） | §4.4 |

---

## 5. 子系统设计

> 每节格式：**现状（证据）→ 设计 → 落点/接口 → 失败回退 → 验收要点**。完整验收场景在 §8。

### 5.1 语音采集与端点（`audio/capture.js` + `speech/asr.js`）

**现状**：VAD 在主线程，参数 `threshold .045 / duringSpeech .09 / silenceMs 700 / minSpeechMs 350 / maxSegmentMs 15000 / intervalMs 80`（`client.js:2245`）；断句后 `MediaRecorder.stop()` 拿到完整 webm，`decodeAudioData`+重采样成 16k WAV（`client.js:2410-2418`），再整段发 `/voice/asr`（`index.js:2301`、`voice.js:607`）。**只能整段、无 partial**（latency P0-5/P1-1/P1-2）。

**设计**：

1. **采集**：`getUserMedia → MediaStreamAudioSourceNode → AudioWorkletNode`，worklet 内按 100–200ms 块算 RMS 推回主线程；主线程只做决策（VAD）与拼 PCM。断句后不再 decode，直接带 WAV 头发 `/voice/asr`。保留 MediaRecorder 作旧浏览器 fallback（能力探测）。
2. **两级断句**：静音到 400ms 先发 preview（`isFinal:false`），若 400–1200ms 内再次有声则作废本次 preview（`previewRequestId` 单调），继续同一段直到下一次 400ms 静音发 final；`minSpeechMs 350` 与 `maxSegmentMs 15000` 保留。误切恢复：静音后 1.5s 内继续说话则合并为一个 turn（pending-turn 状态）。
3. **ASR 协议**：`POST /voice/asr {audio, isFinal, requestId}` → `{text, isFinal, requestId, latencyMs}`；服务端**只返回文本**，不对文本做意图判断（意图在闸门）。后到的旧 requestId 结果丢弃。
4. **两级预算**：preview ≤1.5s、final ≤4s；超时返回 `E_TIMEOUT_UPSTREAM`，客户端提示「没听清，再说一次」——**不静默**。

**落点**：`audio/capture.js`（新，替换 `client.js:2240-2520` 的采集函数）、`speech/asr.js`（替换 `voice.js` 的 ASR 部分）、`host/routes/voice.js` 的 `/voice/asr`。

**失败回退**：worklet 不可用则退回 MediaRecorder 整段（现有行为）；PCM 上传失败则回落 wav dataURL；ASR 全失败则显示「听不清」，不写记忆、不推进 turn。

**验收要点**：3s 语音 `decode_ms → 0`；preview 首字 p50 比 700ms 方案少 ≥250ms；ASR 请求数 ≤1.5×；误切率下降且不把长句切两个 turn（§8 S-01/02）。

### 5.2 朗读与可见性契约（`turn/vis.js` + `speech/splitter.js` + `audio/playback.js`）

**现状**：

- 流式只处理 `text-delta`（`index.js:671-677`），遇 `tool-call-delta` 就 `markWorkTurn` 整轮静音并 `cutSpeech`（`index.js:635-648`）；700ms grace 内已入队的句子会先出声（`index.js:607`）。
- 轮末取「最后一条 assistant」（`index.js:706-733`），**没有**「晚于最后一个 `tool/result`」判据，因此工具前旁白可能被当 final（R-06）。
- 播放串行：第 2 句等第 1 句流读完（`client.js:2843-2856`）；打断用 `playedMs()` 全局秒数（`client.js:1778-1782`），`interruptNote` 只说「只念到 N 秒」（`index.js:334-341`）。

**设计**：

1. **三级判定（纯函数 `classifyTurnSpeech(events)`）**：

| 级别 | 判定 | 处置 |
|---|---|---|
| final | 本轮最后一条 assistant 消息，且（若本轮有 `tool/result`）晚于最后一个；或「已播即算」的句子 | 朗读 + 写回 |
| commentary | 同轮其余 assistant 文本 | **不朗读**；只进审计与进度素材 |
| tool | `tool/call`、`tool/result`、`reasoning-*` | 不朗读；只折算进度 |

2. **流式策略**：`work` 态下 text-delta 一律记 commentary 不入队；**只有轮末 final 与「已播句子」进 TTS**。grace 保留为「工具尚未出现」的投机窗口（默认 200ms，可配置），一旦进 work 态立即 cut。
3. **已播即算**：每个入队句子记 `sentenceId` 与 `offsetChars`；写回 = `已播句子 ∪ 轮末 final`（去重），保证「说过的话都记得」（I5）。
4. **切句**：`minFirst 6–8`、后续 `20–48`（几何：8→16→32 封顶）；首句 20 字仍无句末标点则按 `，、；：` 降级切一刀；显式返回 overhang。
5. **并发与淡出**：同一 lane 最多 2–3 条并发请求 `/voice/stream`，播放按 `seq` 排程；`stop()` 前 20–60ms 线性淡出（防爆音）。
6. **防御性剥离**：朗读前保守剥离开头的 `<think>...</think>`（只在开头、只剥首个、未闭合按流式处理；照 OpenHands `splitInlineThink`，interjection 子文件 02），防模型把思考写进正文。

**落点**：`turn/vis.js`（新纯函数，替换 `index.js:635-648`/`706-733` 的判定）、`speech/splitter.js`（替换 `voice.js:320-340`）、`audio/playback.js`（替换 `client.js:1708-1843` 的 SPEECH）。

**失败回退**：TTS 失败则出文本气泡 + 一句「我说不出来，你看字」；切句失败则整段入队；`classifyTurnSpeech` 判不出 final 则**不朗读**（宁可少念，不念错）。

**验收要点**：4 类轮次（纯文本/文本→工具→文本/工具→无收尾/文本→steer→文本）只有 final 与已播被念；`/voice/queue` 无 commentary；含 `<think>` 样本不被念（§8 S-03/04/05）。

### 5.3 插话闸门与三档打断（`turn/gate.js` + `turn/admission.js` + `turn/interrupt-policy.js`）

**现状**：语音投递只能 queue（`facade.ts:196`），barge 即 cancel（`client.js:2483-2490`、`index.js:2372`），无分类、无 admission 回执。

**设计（六路由）**：

| 路由 | 判据 | 动作 | 用户听到 |
|---|---|---|---|
| backchannel | ≤4 字语气词或确认词 | 不路由、不朗读 | 无（或 0.2s「嗯」） |
| work | 约束/修正/追问当前任务 | `steer`（L1）或 `cancel+followup`（L2，仅流式且无工具） | ack「好，记下了」 |
| stop | 句首停词且无补语 | `cancel`（L3）并清播 | 「好，停了」 |
| note | 不指向当前任务的事实或偏好 | `inject`（不唤醒）并在通话结束写 `call-note` | 「这轮记着，通话完写进记忆」 |
| talk | 与工作无关 | 只走 T（W 空闲时直接答） | T 直接答 |
| newtask | 新的无关请求 | `followup` 排队 | 「好，手头这个做完就做」 |

**规则层（0ms，先跑，顺序即优先级）**：① 纯语气词 → backchannel；② 句首停词无补语 → stop；③ 含任务实体或指代（这个/那个/刚才/继续/改成/别/以后 加 digest 关键词）的祈使句 → work（优先于 ④）；④ 不指向当前任务的偏好自述 → note；⑤ 其余交模型。

**模型层（≤250ms，非对话）**：`llm.stream({purpose:'route', maxTokens:20})` 输出 `{route, confidence, why}`；与 T 的回复**并行发起**；`AbortController` 250ms；低置信或超时或错误 → **默认 work**（宁可污染上下文，不可漏指令）；明显寒暄（含「吗/呢/呀」且无任务指代）→ talk。**route 未定期间只播不含承诺的中性短句**（「嗯，我在」），不允许先说「记下了」再判 stop。

**三档打断（对齐 interjection §4.3.5 与 cline 的两个中断域）**：

| 档 | 做法 | 可用条件 | 代价 |
|---|---|---|---|
| L1 | `agent.steer(userMessage)`，下一步被 claim | 任何运行中或空闲（空闲会开新 turn） | 等 step 边界（长工具 p95 27.6s，需后台化治理） |
| L2 | `cancel` 后立刻 `followup(刚才说到 X；改成 Y；继续)` | **仅当无工具在执行且正在流式生成** | 丢本次响应未执行的 tool calls、丢未播文本 |
| L3 | `agent.cancel({kind:'user'},{keepInbox:true})` 并清播与兜底写回 | 用户明确叫停 | 本轮收尾丢失 |

**admission 五态**：`steered|queued|started|duplicate|expired`，作为 `/voice/say` 返回与 SSE 事件（§3.4）；`duplicate` 用 ASR `requestId` 去重；`expired` 由插件比对 `turn/start` 自算。

**两个竞态的硬处理**：

> **宿主调用契约（2026-12-17 从本机 `D:\DSH\resources\app.asar` 解出的源码核实，M1-2 审查 B-1/B-2）**：
> - `agent.cancel(cause, options?)`：`keepInbox` 在**第二个参数**（`agent-loop/src/agent.ts:189-198`）；写成 `cancel({keepInbox:true})` 会让 `options={}` → `inbox.clear()`，stop 会物理删除已 steer 的指令，`afterStop` 永远读不到滞留（X2 变死代码）。
> - `agent.steer/followup/inject(input: UserMessage)`：入参必须是 `{id: string, role:'user', content:[...], source:{kind:string}}`（**`source` 必填**，见 `dsh-llm/src/message.ts:164-189`；`agent-loop/src/agent.ts:447` 无条件读 `message.source.kind`，`dsh-agent/src/model-selection.ts:167` 还会 `'form' in message.source`。同仓可用写法：`src/index.js:2835` 的 `source:{kind:'plugin:dsh-lysmor-companion'}`）；`inbox` 的 schema 要求 `typeof value === 'object' && typeof value.id === 'string'`（`inbox.ts:20`），**同 id 重复入队抛 `message "<id>" is already pending"`**（`inbox.ts:54`）。因此每次投递都要新生成 id（不能复用 utteranceId），`REWAKE_MESSAGE` 那条也要独立 id。
> - `agent.send` 对「wake 且在 abort 中」的输入会自动降级为 next-turn 并 latch（`agent.ts:168-173`），插件不重复实现队列。
> - **`agent.currentTurn()` 在本机宿主不存在**：expired 只能由调用方传入当前轮号（从 `turn/start` 记账），读不到则保守投递（不丢指令）。

- `stop` 之后：检查 `agent.inbox.nextStep/nextTurn` 非空则**补一次 `followup`**（唤醒），否则先 steer 后 stop 的指令滞留（R-04，`agent.ts:171-174/239-241/279-281`）。
- `cancel` 清理窗口：abort 期间到达的唤醒型 send 宿主会自动降级为 next-turn 并 latch（`agent.ts:168-175`），插件**不重复实现队列**，只做 UI 呈现与上面的补唤醒。

**落点**：`turn/gate.js`、`turn/admission.js`、`turn/interrupt-policy.js`（替换 `barge.js` 与 `client.js:2483-2490` 的分支）、`host/routes/voice.js` 的 `/voice/say` 与 `/turn/interrupt`。

**失败回退**：分类器不可用则规则加默认 work；steer 失败则 followup；cancel 失败则只停播并如实说「没停下来」；T 不可用则预录 ack。

**验收要点**：六路由各 5 句标注集准确率 ≥85%、work/talk 混淆 ≤10%；`stop` 不被词数规则吞；先 steer 后 stop 5s 内被消费；barge 不再 cancel（§8 S-10 至 S-16）。

### 5.4 双线（W/T）与载体探针（`turn/lane.js`）

**现状**：只有 W，没有 T。宿主 side conversation 是 **fork 构造**（`commands.ts:300-317`：分段前缀 + `createFromData` + `attachSession`），与「新建会话加 `origin:'side'` header」不同构；`list()` 对 origin 不过滤（`list.ts:110-143`），只有 `search()` 过滤（`:181-183`）。**「侧栏隐藏」未验证**（§10 U3）。

**设计**：

1. **T 是升级路径，不是常态**：仅当闸门判 `work` 且 W 正被长工具占住、或判 `talk` 时启用；否则 W 自己答（路由与状态矩阵见 interjection §4.3.6）。
2. **载体三选一（探针前置，失败即退回 O4 单线）**：

| 选项 | 做法 | 优点 | 风险 |
|---|---|---|---|
| O1 | 走宿主 fork（`origin:'side'`，继承前缀） | 面包屑、归属、隐藏规则由宿主给 | 继承工具历史，需投影裁剪；插件能否调 fork `[未核实]` |
| O2 | `agents.create` 加 `meta{origin:'side',parentSession}` | 上下文干净 | 侧栏、归属、清理自理；可能落「未分组」 |
| O3 | `dsh-subagent` 承载 | 父子归属与生命周期 | 模型面工具，插件调用 `[未核实]` |
| O4 | 不做，只有 W 加预录 ack | 零依赖 | 长工具期间只能确认 |

3. **T 的上下文四段**（每次 pre-step 重建，总计 ≤1400 字）：人格精简 ≤400；通话线契约 ≤200；工作摘要（digest）≤200；对话窗最近 6 条 ≤600。
4. **T 不做四件事**：不调工具（`tools.restrict({allow:[]})`，`dsh-tools:278-295`，空 allow 合法）；不写鱼脑（`isActiveSession` 过滤，`index.js:737-798`）；不引用工具参数或结果；不声称已完成动作。
5. **语音闸门**：`speechGate` 增 T 分支（`talkSessions.has(sid)` 绕过 bound，lane=talk），否则静默（`index.js:591-600`、`652-658`、`713-714`）。
6. **幂等**：`boundSession` 映射到 `talkSessionId` 并落盘；创建前反查；热重载后复用而不重建。
7. **compaction 安全**：每步重建契约段；检测到 T 的上下文被压缩后重注入。

**落点**：`turn/lane.js`（新）、`host/routes/turn.js`、`index.js` 的 `speechGate`、section 与 pre-step 分流。

**失败回退**：探针全失败则 O4；T 首音 p95 超过 2.5s 则 T 只做确认不做实质回答；T 回复为空则不播、UI 显示「通话线无响应」并降级。

**验收要点**：T 不出现在侧栏与搜索（专项探针）、T 的 `tool/call` 为 0、T 不写鱼脑、`talk_first_audio_ms` p50 ≤1.2s、热重载不产生两个 T（§8 S-17 至 S-20）。

### 5.5 进度与状态投影（`turn/progress.js`）

**现状**：通话条只有三种静态文案（`client.js:1666`、`2686-2691`）；`callPhase` 由播放态驱动（`:2309`），`thinking` 只在 ASR 提交时置一次（`:2416`），因此工具轮常显示「在听你说」（R-08）；无任何进度事件（R-07）。

**设计**：

1. **唯一投影器**：`turn/progress.js` 订阅 `session/event`（`index.js:695` 已是入口），产出 `WorkFrame` 与 `ProgressSnapshot`；**只读事件元数据**（type/turn/step/name/callId/error），**不读 arguments 与 content**。
2. **文案表**：thinking「她在想… · Ns」；tool「{类别}… · 第 N 步 · Ns」；streaming「她在说」；finalizing「她在整理…」；aborted「已停止」。
3. **SSE**：`/voice/events` 推 `work/state`（变更即推）与 `work/progress`（≥1s 节流）；客户端把状态与播放态**合并**（speaking 优先），不覆盖 `callPhase`。
4. **静默阈值**：`silentMs > 20s` 且开关开启则预录「还在跑，稍等我一下」（1 次/30s，不进对话流、不写记忆）；默认关闭。
5. **共用 digest**：T 与闸门用同一份 digest（§3.5），保证两边说法一致。

**落点**：`turn/progress.js`（新）、`host/routes/voice.js` 的 SSE、`client.js` 的 callbar（`:1666`、`:2686-2691`）。

**失败回退**：SSE 断线则 3s 轮询 `/turn/state`；事件缺失则用 `agent.status` 兜底；投影异常则显示「状态不可用」，不显示假进度。

**验收要点**：`work/tool` 在 `tool/call` 后 ≤100ms 到达；工具期静默占比 <0.5%；文案与 `ownEvents` 对得上；SSE 重连不重复播（§8 S-21 至 S-23）。

### 5.6 人格与上下文装配（`context/assembler.js` + `context/budget.js`）

**现状**：`section.js` 提供 L1 稳定前缀（人格卡 + 契约）与 L2 易变（`agent/pre-step`：快照/生命/记忆/召回，`index.js:369`、`410`）；pre-step 每步 await fragment+recall，预算 800/1500ms（latency P1-3）；`volatileState` 有去重但未按 step 复用。

**设计**：

1. **分层预算（字符）**：L1 人格与契约 ≤1200（每会话冻结，compaction 后重取）；L2 易变按价值排序——生命/情绪 60、关系 60、记忆 top-k 600、通话状态 120、note 120、插话摘要 120；超预算按「先砍 note/通话状态，再砍记忆条数，最后砍生命」顺序裁剪（life 永不砍到 0）。**（2026-12-17 M4-1 主控裁定细化：真实数据放不下原预算，L1 fitL1 改为 1400（真实人格卡 821 + USAGE_RULES 486 全文保留）；L2 改为八段：life 120、relation 60、moment 360（fragment 的 crisis→mood→activity→now→format→snapshot 优先级）、memory 600（仅召回 items）、memoryBase 240（基础记忆摘要）、callState 120、note 120、interjection 120，合计 1740；裁剪序 note→callState→interjection→memoryBase→memory 条数→relation→life→moment。实现见 src/context/budget.js 头注释与 m4-1c 报告。）**
2. **预取与哈希校验**（latency P1-3）：VAD 开始说话（或首个 ASR preview）就以「部分文本哈希」预取 fragment+recall；pre-step 只校验哈希，命中即用（目标 ≤50ms），不命中才现场取且预算降到 300ms。
3. **只第一步召回**：工具循环的第 2..N 步复用第一步的召回结果（按 turn 缓存），避免「每一步都等 800ms」。
4. **compaction 安全**：L1 在检测到压缩轮后重取并重注入；L2 不依赖历史（每步重建），因此压缩不会丢契约。
5. **诚实降级**：召回失败时注入一行「记忆暂时读不到」，与「没有相关记忆」区分（D7/§5.11）。

**落点**：`context/assembler.js`（替换 `section.js` 的装配部分）、`context/budget.js`（新）、`index.js:369`/`410` 改为调用新装配器。

**失败回退**：预取失败则现场取（预算 300ms）；两次都失败则跳过记忆段（不阻塞 turn），并在 health 里记一次 `recall_fail`。

**验收要点**：`prestep_wait_ms` p50 ≤50ms（预热后）、p95 ≤300ms；压缩后 L1 仍在；召回失败与「无记忆」在 UI/日志可区分（§8 S-24/25）。

### 5.7 记忆写入与召回（`memory/*` + 鱼脑 `memory_writer.py`）

**现状（design-v3 实测）**：`documents` 25 行、FTS 15 行且**生产代码 0 处写 FTS**（B4）；12 个写入点（4 INSERT + 8 UPDATE，D2/D11）；衰减用乘性 `0.995^age_hours`（半衰期 5.8 天，B3/D1）；`memory.js:63/97` 不过滤 `status`（B5）；人格文件不在备份内（B8/D12）；插件写回跳过 `plugin:` 源（R-25，`index.js:755`）。

**设计**：

1. **统一写者**：鱼脑新增 `memory_writer.write({op, row, runId, textSha})`，在同一事务里写 `documents` 与 FTS；4 INSERT + 8 UPDATE + 迁移/恢复脚本全部改调它（D2/D11）。仓库加静态守卫：除该函数外出现裸 `INSERT INTO documents` / `UPDATE documents` 即测试失败。
2. **索引口径**：FTS 只覆盖 `status='active'`；一致性检查 = `fts 行数 == active 行数` 且「逐条整行 content 全等 MATCH」命中（不用关键词/前缀，中文 unicode61 实测不可靠，D2）；健康库必须为绿（负控）。
3. **召回公式**：改为 v2 的 `0.5*rel + 0.3*importance + 0.2*exp(-ageDays/30)`，乘性退为 `legacy` 选项（D1）；`importance ≥0.8` 或 `pinned` 至少保 1 条不被裁。
4. **状态过滤与去重**：插件读与注入加 `status='active'`，正文哈希去重。
5. **note 持久化**：`note` 路由的文本在通话结束（或每 3 条）走 `POST /api/call-note` 写 `call-notes`（`source:'call-note'`），由鱼脑合并进记忆；未实现前 T 的话术只承诺「通话完写进记忆」，不说「已记住」（R-25）。
6. **备份**：`make_backup.py` 扩到 `data/state/persona/`、`self_emotion.json`、`relationship.json`、`scars.json`、`her_notes.jsonl`，逐文件 sha256 + 恢复演练（D12）。

**落点**：`memory/read.js`、`memory/outbox.js`、鱼脑 `memory_writer.py`/`memory_recall.py`/`make_backup.py`/`memory_ledger.py`。

**失败回退**：写失败则 outbox 退避重试（4xx 进 dead）；FTS 不同步则 `--rebuild-fts` 命令 + 健康红；召回失败见 §5.6。

**验收要点**：重建后 FTS == active == 22 且逐条 MATCH 命中；写入 1s 内可检索；同 `turn_id` 重放只落一条；90 天重要记忆进前 2；备份含人格文件且恢复演练报缺失（§8 S-26 至 S-29）。

### 5.8 投递与鱼脑协议（`brain/client.js` + `memory/outbox.js`）

**现状**：`bridge.js` 调鱼脑 `/api/health`、`/api/send`、`/api/turn`、`/api/recall`、`/api/prompt-fragment`（`bridge.js:66/179/186/211/232`）；无 protocolVersion 握手（D6/B7 延伸）；outbox 幂等键 `sha1(sid|turn|text)[:16]`（`outbox.js`），失败进 `dead.jsonl` 但不区分四类错误（R-22）。

**设计**：

1. **握手**：启动与每次重连读 `/api/health` 的 `{protocolVersion, schemaVersion}`；不匹配 → **对话继续**，写路径进独立 `data/held/turns.jsonl`（不动 outbox 游标、不占队头、不过期），面板显示 held 计数与原因（D6）。
2. **幂等**：`POST /api/turn` 加 `idempotencyKey`（沿用 turnId）；鱼脑侧按 key 去重。
3. **四类错误**：`timeout`/`refused`/`http-4xx`/`http-5xx`/`version` 分开重试策略；4xx 直接 dead；refused 退避 0.5/1/2/4s（上限 30s）。
4. **三处时间表示写死**（D6/A5-01）：outbox `created_at`（ISO UTC）→ `documents.created_at`（本地 `YYYY-MM-DD HH:MM:SS`）→ `metadata.create_time`（epoch 秒）；禁止把 ISO 原样写入，否则 age=0 静默击穿衰减。
5. **分片与上限**：outbox 5MB×5 保留；held 单独计数告警（>100 条或 >7 天）。

**落点**：`brain/client.js`（替换 `bridge.js` 的调用层）、`memory/outbox.js`、鱼脑 `standalone_webchat.py` 的 `/api/turn`、`/api/health`、`memory_consolidate.py`。

**失败回退**：鱼脑全离线 → 对话与朗读仍可用（她不失声），写回进 held；恢复后按序补投。

**验收要点**：伪造 protocolVersion=999 时对话可用且 held 增长；升级后补投三处时间一致（误差 <1s）；负控：ISO 原样写 `created_at` 时测试必须变红（§8 S-30/31）。

### 5.9 形象与表情（`presence/*`）

**现状**：动作默认 `priority=3`（FORCE）无条件打断（`live2d.js:156`、`client.js:2034/2042`，R-18）；视频页 `moodface.js` 每 600ms 清写表情且无 `beforeModelUpdate`（R-19）；两个前端两套实现（R-20）。

**设计**：

1. **priority 显式映射**：`1→IDLE, 2→NORMAL, 3→FORCE`，默认 NORMAL；`|| 3` 改 `=== undefined`；`:2042` 的硬编码 3 改配置（默认 2）；库拒绝时把 `rejected` 写回 op 结果与日志（可见的「命令发了但没反应」）。
2. **单一表达式写入点**：两个前端都通过 `beforeModelUpdate` 钩子按「口型 → 表情 → 眨眼 → look」顺序写；每帧库覆盖参数的问题由钩子解决；删除 `setInterval(paint, 600)`。
3. **override 策略**：每个情绪 preset 声明 `overrideMouth/overrideEye/overrideLook ∈ {none, block, blend}`，钩子内用 `1 - Σamount` 乘法抑制受保护参数（借 three-vrm 语义，不移植类）。
4. **口型与播放同源**：口型由 `audio/playback.js` 的播放时钟驱动（AnalyserNode 或包络），不再由第二个 `<audio>` 驱动（避免双时钟漂移）。
5. **模型资产**：`companion_full/model3.json` 不在仓库（外部依赖），验收必须在部署机跑，CI 只做静态断言。

**落点**：`presence/motion.js`（替换 `live2d.js`）、`presence/expression.js`（新，两个前端共用构建产物）、`presence/lipsync.js`。

**失败回退**：钩子不可用 → 只用 idle 动作 + 静态表情；模型缺失 → 显示占位并明确「模型未安装」。

**验收要点**：不传 priority 不再打断 NORMAL；`priority:0` 不静默变 3；10s 采样无 600ms 周期回零；错标 `overrideEye` 的负控能变红（§8 S-32/33）。

### 5.10 两个前端的收敛（`ui/*` + 共享构建）

**现状**：插件面板与视频通话页是两套代码、两套 Live2D、两套表情（design-v3 §2.4）；面板有 6 个页签（概览/生命/记忆/大平层/画廊/配置，gap-analysis §2），视频页独立部署。

**设计**：

1. **不合并页面，合并内核**：抽出 `audio/`（采集+播放）与 `presence/`（动作+表情+口型）为共享 ES 模块，两个前端各自打包引入；页面壳保留（部署方式不变）。
2. **单一数据源**：两个前端都订阅同一 `/voice/events` 与 `/turn/state`，不再各自轮询、各自推断状态。
3. **功能对齐矩阵**：把「面板有、视频页没有」与反之列成矩阵（§8 表），逐项决定「对齐/明确不做」。
4. **面板页签收敛**：概览只保留三个卡片（健康/通话/记忆），生命与记忆合并为「状态」，大平层/画廊保留；缺数据的页签先隐藏而不是显示空壳（gap-analysis G 类）。

**落点**：`ui/panel.js`、`ui/call.js`、`styles/*`；构建产物 `lib/` 重新打包。

**失败回退**：共享模块构建失败 → 回退各自实现（一个版本），并在 health 报 `degraded: presence`。

**验收要点**：两个前端同一情绪在同一模型上参数一致（截图对比）；无重复轮询；页签无空壳（§8 S-34/35）。

### 5.11 观测与自检（`sys/metrics.js` + `sys/health.js`）

**现状**：无打点（R-09）；`resilience.js:5` 只回 `{ok:false,timedOut:true}`（R-22）；`probeServices` 失败只留字符串；无 `failedFaces`（R-23）。

**设计**：

1. **打点**：`sys/metrics.js` 环形 50 条，字段见 §0.5；`GET /voice/timings` 只读（M0-1 已实现；M4 归并到 `/sys/timings` 并保留别名）；不存文本。
2. **健康四态**：`status ∈ ok|degraded|failed|unknown`，加 `findings[]`、`warnings[]`、`skippedChecks[]`、`failedFaces[]`、`protocolVersion`；四类错误码（§3.10）。
3. **启动自检**：桥/语音/记忆/形象四面各一个探针；`connection-refused` 退避重试而不是判死；`timeout` 与 `refused` 必须可区分。
4. **面板**：设置页显示健康徽章（绿/黄/红）、held 计数、failedFaces、最近 5 条打点。
5. **测试尺子**：`tests/replay/`（事件回放）+ `tests/fault/`（8 类故障注入）+ 守卫测试（单脑/owner/路由鉴权）。

**落点**：`sys/metrics.js`、`sys/health.js`、`host/routes/sys.js`、面板设置页。

**失败回退**：探针本身失败 → `unknown`（不冒充 ok）；指标缺失 → 面板显示「未采集」。

**验收要点**：断网/端口占用/慢响应三场景产出可区分状态；`skippedChecks` 可见；打点 p50/p95 能在面板读出（§8 S-36/37）。

### 5.12 安全与权限（`host/routes/*` 统一中间件）

**现状**：路由各自处理鉴权（token/localhost/Bearer，`index.js:1316-2578` 分散）；LLM 代理有 `LLM_PROXY_KEY`（`:2590-2599`）；`[未核实]` 是否存在漏检路由。

**设计**：

1. **统一中间件**：所有 `/__lysmor-companion/*` 先过 `requireLocalOrToken`；分类：只读面板允许 loopback，写操作（config/voice/interrupt/live2d/presence）要求 token 或同源 CSRF 头。
2. **敏感输出脱敏**：config 读取时密码/密钥字段一律 `***`；日志不写 token。
3. **路径穿越防护**：`/asset`、`/data`、`/media` 的 name 参数做白名单与 `..` 拒绝（现状部分有，需统一）。
4. **LLM 代理**：保留 Bearer + purpose 门禁；新增 `route` 用途白名单；`dialogue|chat|reply` 仍 403。
5. **限流**：`/voice/asr`、`/voice/tts`、`/voice/say` 各一个令牌桶（防误触循环烧钱）。

**落点**：`host/routes/middleware.js`（新）、各路由改造。

**失败回退**：中间件异常 → 拒绝（fail-closed），并记 `sys/health` 一条。

**验收要点**：非 loopback 且无 token 的写请求一律 401/403；`..` 路径被拒；`dialogue` 用途 403；限流触发返回 429 且不阻塞朗读（§8 S-38/39）。

## 6. 失败模式与回退（汇总）

> 每条都要求「可检测 + 有回退 + 可恢复」；没有检测手段的失败不算被处理。

| # | 失败 | 触发 | 检测 | 回退（用户看到什么） | 恢复 | 依据 |
|---|---|---|---|---|---|---|
| F-01 | 鱼脑离线 | 进程未启动/端口占用 | `/api/health` refused | 通话继续（她不失声）；写回进 held；面板「鱼脑离线」 | 退避重连，恢复后补投 | `bridge.js:66`；D6 |
| F-02 | 鱼脑超时 | 慢响应 | `E_TIMEOUT_UPSTREAM` | 该次召回跳过（不阻塞 turn）；UI 不显示假记忆 | 下次重试 | `resilience.js:5`；D7 |
| F-03 | protocolVersion 不匹配 | 升级半路 | 握手响应 | 对话继续；写路径 held；面板告警 | 升级完成后续投 | D6 |
| F-04 | ASR 超时 | 网络/模型慢 | 请求超时 | 「没听清，再说一次」；不推进 turn、不写记忆 | 用户重说 | §5.1 |
| F-05 | ASR 返回空 | 噪声/静音 | `text===''` | 不路由、不朗读；不显示错误 | 继续听 | §5.1 |
| F-06 | 路由分类超时 | 模型慢 | 250ms Abort | 默认 `work` + ack | 无 | §5.3 |
| F-07 | 分类误判（talk→work） | 模型错 | 用户纠正/日志 | 不影响主流程；`inject` 一条「可能误判」并继续 | 用户可说「不是这个」重路由 | interjection F1 |
| F-08 | steer 失败 | 会话已销毁/API 不存在 | `agent.steer` 抛错 | 改 `followup`；UI 标「已改为排队」 | 新轮处理 | §5.3 |
| F-09 | cancel 失败 | 会话已结束 | 抛错 | 只停播，如实说「没停下来」 | 用户再叫停一次 | interjection §4.3.4 |
| F-10 | T 探针失败 | 宿主无 API/被拒 | 探针 5 项任一失败 | 退回 O4：单线 + 预录 ack；UI 标「通话线不可用」 | 下次通话重试 | §5.4 |
| F-11 | T 中途失联 | 模型错误/超时 | 无回复或超时 | 本轮 T 的回复不播；UI 显示「通话线无响应」；W 不受影响 | 下一句重试；连续 3 次禁用 T | §5.4 |
| F-12 | SSE 断线 | 网络/宿主重启 | 连接关闭 | 3s 轮询 `/turn/state` 兜底；文案仍更新 | 自动重连（带 Last-Event-ID） | §3.7 |
| F-13 | 浏览器崩溃/刷新 | 用户操作 | `beforeunload` 无（不可靠） | 服务端检测 `CallSession` 超时 30s → 清理两 lane、dispose T | 用户重开 | §4.1 |
| F-14 | outbox 满/积压 | 鱼脑长时间离线 | held/dead 计数 | 面板告警；对话不受影响 | 恢复后补投 | D6 |
| F-15 | FTS 不同步 | 写者漏写/迁移 | `fts 行数 == active 行数` 检查 | 健康红；`--rebuild-fts` | 重建 | D2 |
| F-16 | 召回读失败 | DB 锁/损坏 | 异常分类 | 注入「记忆暂时读不到」；继续 turn | 下次重试 | §5.6 |
| F-17 | 记忆写失败 | DB 锁/磁盘满 | 写异常 | outbox 重试；4xx 进 dead | 人工/自动重投 | §5.7 |
| F-18 | 双 T | 热重载/重试 | `talkSessionId` 已存在 | 复用旧 T；不新建 | 无需恢复 | §5.4 |
| F-19 | T 被 compaction | 宿主压缩轮 | 契约段检测 | 每步重建契约；不依赖历史 | 自动 | §5.6 |
| F-20 | 压缩发生在插话中 | 压缩轮与插话重叠 | 压缩事件 | 插话改 `followup`；UI 说「正在压缩，稍后」 | 压缩完成后消费 | §5.3 |
| F-21 | 宿主升级/API 缺失 | 大版本更新 | 启动能力探测 `caps` | 降级到单线 + 预录 ack + 轮询 | 新版适配后恢复 | §5.4/§5.11 |
| F-22 | 模型文件缺失 | 视频页模型不在仓库 | 加载失败 | 占位 + 明确提示「模型未安装」 | 安装后恢复 | D5 |
| F-23 | 播放被系统中断 | 浏览器策略/音频焦点 | `AudioContext.state` | 下次朗读前 resume；不清队列 | 用户手势后恢复 | §4.4 |
| F-24 | 配置 schema 不匹配 | 旧配置/新代码 | `schemaVersion` 比较 | 迁移函数映射；失败则用默认并备份旧配置 | 用户确认 | §3.9 |
| F-25 | 鉴权中间件异常 | 代码错误 | 异常 | fail-closed（拒绝），记 health | 修复后恢复 | §5.12 |
| F-26 | 限流触发 | 误触循环 | 429 | 提示「太快了」，不阻塞朗读与播放 | 令牌恢复 | §5.12 |
| F-27 | 长工具（>60s） | 命令本身慢 | `work/progress` `silentMs` | 进度条显示「跑命令 · 41s」；相关插话只能 L1（如实说「这步做完就按你说的来」） | 工具结束 | 实测 p99 120s |
| F-28 | 插话语义重复 | ASR 重复识别 | 文本相等 + 同 turn | 合并，不重复 steer | — | §4.7 X3 |

---

## 7. 迁移路径（分期、开关、回滚）

> 原则：**先建尺子，再改行为；每期可独立回滚**。不考虑预算最小化，但必须可安全上线（可观测、可回滚）。

### 7.1 期次总览

| 期 | 目标 | 主要交付 | 开关 | 回滚条件 | 验收 |
|---|---|---|---|---|---|
| **M0 观测** | 有尺子、有回放 | `sys/metrics`、`/voice/timings`、统一事件信封、`tests/replay/` 基线段 | `obs.timings`（默认 on） | 无行为变化；出问题关打点 | §8 S-00（基线段可比） |
| **M1 入口与打断** | 不死等、不作废、不滞留 | `/voice/say` + `turn/gate` 规则层 + `turn/admission` + `turn/interrupt-policy` + 中止写回 + 滞留修复 | `gate.enabled`、`interrupt.bargeCancels=false` | 开关关回「queue + barge cancel」旧行为 | S-10…S-16 |
| **M2 可见性与朗读** | 只念该念的、念了就算 | `turn/vis`、`speech/splitter`、`audio/playback` 并发、已播边界、SSE 进度 | `voice.graceMs`、`playback.concurrency` | 关回「整轮静音 + 串行 TTS」 | S-03…S-05、S-21…S-23 |
| **M3 闸门与 T** | 无关也能立刻答 | `turn/gate` 模型层、`turn/lane` T 探针与 O2/O1/O3、TTS 闸门、compaction 安全、长工具后台化提示 | `gate.modelEnabled`、`talk.enabled` | 关 T（回 O4）、关分类器（回规则+默认 work） | S-17…S-20、S-10 |
| **M4 系统收口** | 记忆、人格、形象、前端一致 | 统一写者 + FTS + 衰减、备份、protocolVersion/held、presence、两前端内核、health、鉴权 | `memory.writerStrict`、`presence.expressionHook` | 逐项开关；记忆写者回旧路径（保留 writer 但不强制） | S-24…S-39 |
| **M5 采集升级** | 去掉断句等待 | AudioWorklet 采集 + 两级 ASR（preview/reopen） | `voice.asr.preview` | 回 MediaRecorder + 700ms | S-01/02 |

### 7.2 每期的实施步骤（以 M1 为例）

1. **先加不变量测试**：六路由标注集、`stop` 不被词数规则吞、先 steer 后 stop 5s 内消费、barge 不再 cancel（先红）。
2. **引入模块但不接线**：`turn/gate.js`、`turn/admission.js`、`turn/interrupt-policy.js` 上线，开关关闭。
3. **双跑**：语音入口同时走旧路径（记录）与新路径（只记录不执行），比对路由结果与延迟；差异 >5% 停。
4. **切 10%**：只对测试会话开新路径；看 `T_ack`/`T_eff`/误判率。
5. **全量**：切所有会话；旧路径保留一个版本（开关回滚）。
6. **删旧**：一个稳定版本后删除旧路径与死代码。

### 7.3 数据与配置迁移

| 对象 | 迁移 | 回滚 |
|---|---|---|
| 插件配置 | 旧字段 → v4（§3.9），写回 `schemaVersion:4`，旧字段保留一版 | 备份 `config.json.bak`；读失败用默认 |
| 记忆 FTS | 一次性重建覆盖 `status='active'`（预期 22 行）+ 逐条整行 MATCH 校验 | 保留重建前 DB 副本 |
| 人格备份 | 新备份包引入 persona 目录 + manifest | 旧备份脚本保留 |
| outbox | 不改路径与游标；新增 held 目录（并行） | held 仅新增，可清空 |
| 会话存储 | **不迁移、不改格式**（只读消费） | — |

### 7.4 旧代码的退场顺序（防「拆到一半」）

```text
① index.js 路由外壳 → host/routes/*（保留 re-export）
② client.js 采集/播放 → audio/*（保留旧函数直到 M5 完成）
③ voice.js → speech/*
④ bridge.js → brain/client.js
⑤ section.js → context/assembler.js（L1 稳定前缀逻辑整段搬迁，不改文案）
⑥ outbox.js → memory/outbox.js（路径与幂等键不变）
```

每一步的完成判据：**旧文件只剩 re-export 或常量，且对应测试仍在跑**。

---

## 8. 验收场景与指标

### 8.1 指标（发版门禁）

| 指标 | 基线 | 目标 | 测量 | 门禁 |
|---|---|---|---|---|
| `T_ack` p95 | 1297.2s | ≤1.3s | 回放 + 真机打点 | **阻断** |
| `T_ack` p50 | 128.3s | ≤0.6s | 同上 | 阻断 |
| `T_eff` p95（work 插话被消费） | 1297.2s | ≤5s | 回放（含后台化剧本） | 阻断 |
| 路由准确率（40 句标注） | 无 | ≥85% | 固定标注集 | 阻断 |
| work/talk 混淆率 | 无 | ≤10% | 同上 | 阻断 |
| 工具期静默占比 | 40.7% | <0.5% | 回放 + 真机 | 阻断 |
| 旁白误播率 | 不可测 | <0.3% | 打点（新） | 阻断（有打点后） |
| 工作作废率 | 朗读期 100% | <1% | 回放 | 阻断 |
| 中止轮写回率 | 0% | 100% | 回放 | 阻断 |
| `talk_first_audio_ms` p50 | 无 | ≤1.2s | 真机（预热后） | 不阻断（T 可关） |
| `prestep_wait_ms` p50 | 数百 ms（待测） | ≤50ms | 真机 | 警告 |
| SSE 事件到达延迟 p95 | 无 | ≤100ms | 真机 | 警告 |
| held 积压 | 无 | 0（稳态） | health | 警告 |

### 8.2 场景（S-00 至 S-39）

**A. 基线复现与语音链路**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-00 | 冻结样本（`--manifest`，逐文件 sha256） | 跑 `tests/replay/baseline --manifest ... --seed 1` 两次 | 两次输出逐字节一致且 `manifestSha` 相同；输出含 `frozen:true`、`sampleWindow` 与 seed 分布；与 §0.3 仅作量级对照（>5% 须解释样本） | 脚本 diff + 分布表 | §0.2/§0.5 |
| S-01 | 3s 语音 | 说话→判停 | 无 decode 段；`decode_ms=0` | 打点 | latency P0-5 |
| S-02 | 10 句含句中停顿 | 说话（停顿 300ms 再续） | 不被切成两个 turn；preview 作废无残留 | 回放 | latency P1-1 |
| S-03 | 纯文本轮 | 说完等她回 | final 被念；写回含 final | 回放 | §5.2 |
| S-04 | 文本→工具→文本 | 同上 | 只念 tool 之后的 final；旁白不进 `/voice/queue` | 回放 + 队列快照 | R-05/R-06 |
| S-05 | 工具→无收尾 | 同上 | 全程无 TTS；写回跳过 | 回放 | R-06 |

**B. 插话与打断**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-10 | W 跑 15s bash | 说「顺便今天几号」 | ≤1.3s 听到回答；W 不中断；W 上下文无这句 | 回放（含 T 开/关两跑） | R-01 |
| S-11 | 同上 | 说「把输出存到 out.txt」 | ≤150ms ack；1s 内 `steered`；该 turn 不重启；下一步照做 | 事件断言 | R-01 |
| S-12 | 同上 | 说「停」 | ≤150ms「好，停了」；1s 内 `turn/end(aborted)`；30s 内 source=stop 写回 | 事件断言 | R-03 |
| S-13 | 她朗读 final | 打断说「等一下，改成 B」 | 停播；**不 cancel**；L2 或 L1；「等一下」不判 stop | 事件断言 | R-02 |
| S-14 | 先 steer「用 B」再 2s 说「停」 | — | 5s 内「用 B」被消费，或 UI 明示「已重新排队」 | 事件断言 | R-04 |
| S-15 | 连续两句 300ms 内 | 说「用 A」+「不对，用 B」 | 落序正确（B 在后）；不重复 steer | 事件断言 | X3 |
| S-16 | 她朗读中用户只说「嗯」 | — | backchannel：只 duck 不打断 | 回放 | D9 |

**C. 通话线 T**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-17 | `talk.enabled` | 通话开始 | 探针 5 项输出结论；失败则 O4，UI 明示 | 探针报告 | §5.4 |
| S-18 | T 已就绪 | 长工具中问无关问题 | T 首音 p50 ≤1.2s；W 的 turn 不受影响；T 的 `tool/call`=0 | 打点 + 事件 | R-01 |
| S-19 | T 已就绪 | 挂断 | T 不再收消息；两 lane 清空；无残留会话（探针复检） | 事件 + store | §5.4 |
| S-20 | 热重载插件 | 再通话 | 不产生第二个 T（复用旧或重建一个） | store 计数 | F-18 |

**D. 进度与播放**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-21 | 3 步工具轮 | 听/看通话条 | 依次显示「看文件… 第 1 步」「跑命令… 第 2 步」；无工具名/参数/结果 | SSE 快照 + 截图 | R-07/R-08 |
| S-22 | 工具 41s | 观察 | 文案持续计时；静默占比 <0.5%（20s 提示可选） | 事件统计 | R-07 |
| S-23 | 播放中 SSE 断线 | 断网 3s 再恢复 | 文案仍更新（轮询兜底）；恢复后不重复播 | 故障注入 | F-12 |

**E. 上下文与记忆**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-24 | 预取已开 | 说一句长请求 | `prestep_wait_ms` p50 ≤50ms；不命中 ≤300ms | 打点 | latency P1-3 |
| S-25 | 鱼脑断开 | 发一句 | turn 继续；注入「记忆暂时读不到」；不冒充「没有记忆」 | 故障注入 | D7 |
| S-26 | 重建 FTS | 跑 verify | FTS==active==22；逐条整行 MATCH 命中 | 脚本 | D2 |
| S-27 | 90 天重要记忆 + 11 条碎记忆 | 召回 | 重要记忆进前 2 且被注入 | 夹具 | D1 |
| S-28 | 同 turn 重放两次 | 写回 | 只落一条 | 脚本 | D11 |
| S-29 | 删除一个 persona 文件 | 恢复演练 | 报缺失，不静默成功 | 脚本 | D12 |
| S-30 | 伪造 protocolVersion=999 | 通话+对话 | 对话可用；写路径 held 增长；面板告警 | 故障注入 | D6 |
| S-31 | 升级后补投 | 检查三处时间 | ISO/本地/epoch 表示同一时刻（<1s）；负控：ISO 直写则变红 | 脚本 | D6/A5-01 |

**F. 形象与前端**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-32 | 不传 priority | 触发动作 | 不打断正在播的 NORMAL；`priority:0` 不变 3 | 单测 | D4 |
| S-33 | 视频页 | 录 10s | 无 600ms 周期回零；错标 overrideEye 的负控变红 | 采样 + 负控 | D5 |
| S-34 | 两个前端 | 同一情绪 | 参数一致（截图/参数 diff） | 对比 | §5.10 |
| S-35 | 面板 | 打开各页签 | 无空壳页签；健康/通话/状态有真实数据 | 人工 + 数据断言 | gap-analysis |

**G. 观测与安全**

| # | 前置 | 操作 | 期望 | 判定方式 | 依据 |
|---|---|---|---|---|---|
| S-36 | 断网/端口占用/慢响应 | 启动 | 三种可区分状态；`skippedChecks` 可见 | 故障注入 | D7 |
| S-37 | 20 条样本 | 跑通话 | 面板能读 p50/p95；`e2e - sum(段) ≤50ms` | 打点 | latency P0-1 |
| S-38 | 非 loopback 无 token | 调写路由 | 401/403；`..` 路径被拒；`dialogue` 用途 403 | 安全用例 | §5.12 |
| S-39 | 触发限流 | 连发 20 次 ASR | 429；朗读与播放不受影响 | 压测 | §5.12 |

### 8.3 负控要求（没有红过的验收不算验收）

| 验收 | 负控（必须让它红） |
|---|---|
| S-04/S-05 final 判定 | 把「晚于最后一个 tool/result」判据删掉，断言必须失败 |
| S-11 steer 生效 | 把 `steer` 换成 `followup`，`steered` 断言必须失败 |
| S-12 写回 | 去掉 aborted 兜底，`source=stop` 记录缺失必须失败 |
| S-18 T 隔离 | 给 T 放一个工具，`tool/call=0` 必须失败 |
| S-26 FTS | 删 1 行 FTS，检查必须变红 |
| S-31 时间表示 | ISO 直写 `created_at`，age=0 断言必须抓到 |
| S-33 表情 | 错标 `overrideEye=block`，眨眼断言必须失败 |
| S-38 鉴权 | 去掉中间件，写路由 200 必须失败 |

---

## 9. 与既有文档的冲突、取代与映射

### 9.1 取代关系（谁说了算）

| 主题 | 旧文档 | 本文 |
|---|---|---|
| 插话路由/三档打断/可见性 | interjection 文档 §4.3–4.5、P0–P2 | **本文为准**；interjection 的 P0/P1/P2 映射为 M1/M3/M2（§9.2） |
| 延迟优化项 | latency 文档 P0-1…P1-5 | 本文吸收；P0-2 只留第 2 步（filler），其余以本文模块为准 |
| 记忆/人格/形象 | design-v3 D1–D17 | 本文并入 M4；D9 扩三档、D13 断言改口径 |
| 端口/进程 | architecture.md | 不变 |
| 状态 owner | state-ownership.md | 追加三行（§1.3） |
| 插件缺口 | gap-analysis G-01…G-26 | 不重复；本文只收与重构相关项 |

### 9.2 interjection 的 P0/P1/P2 → 本文模块

| interjection | 本文 |
|---|---|
| P0-1 语音入口切 steer | `turn/gate`+`turn/admission`（M1） |
| P0-2 barge 不 cancel + 中止写回 + 滞留修复 | `turn/interrupt-policy` + `memory/outbox` 兜底（M1） |
| P0-3 final 判据 + commentary 不入队 | `turn/vis`（M2） |
| P0-4 预录确认音 | `audio/playback` 的 `ack` lane（M1） |
| P0-5 进度状态机 + `/voice/events` | `turn/progress`（M2） |
| P0-6/P0-7 测试与打点 | `sys/metrics` + `tests/*`（M0/M1） |
| P1-1 分类器 | `turn/gate` 模型层（M3） |
| P1-2 T 与 TTS 闸门 | `turn/lane`（M3） |
| P1-3 T↔W 同步与 note | `memory/outbox` + `/api/call-note`（M4） |
| P1-4 播放仲裁 | `audio/playback`（M2） |
| P1-5 单脑白名单 | `contract/single-brain`（M2） |
| P1-6/P2-x 皮肤/气泡/长工具 | `ui/*` + `context` 契约（M3/M4） |

### 9.3 与 design-v3 的逐条差异

| design-v3 | 本文 | 差异 |
|---|---|---|
| D9 三态 | §5.3 三态 + L1/L2/L3 | 新增 L2；明确 barge 不 cancel |
| D13 「`LLM_PURPOSES` 长度不变」 | §2.6 增 `route` | 改为「只允许新增非对话用途」 |
| D6 held 队列 | §5.8 | 沿用，补四类错误与三处时间表示 |
| D7 自检三态 | §5.11 | 扩为四态 + failedFaces |
| D16 端点两层 | §5.1 | 以 preview ASR 为前提落地，不再是「条件项」 |

### 9.4 state-ownership 的追加

见 §1.3（`CallSession`、`SpeechQueue`、`WorkFrame` 三行）；规则不变：一字段一 writer，无 owner 不写。

### 9.5 与 gap-analysis 的关系

G-01…G-26 里与本文相关的：G 类的「页签有壳无数据」（§5.10 收敛）、「配置项散落」（§3.9）、「健康不可见」（§5.11）。其余（如鱼脑 API 未接）仍以 gap-analysis 为 backlog，本文不重复。

---

## 10. 未核实与假设（必须随实施一起验证）

| # | 假设/未核实 | 影响 | 验证方式 |
|---|---|---|---|
| U1 | ASR 1.2s / 首音 0.6s 为 latency 文档估算，非实测 | 主指标绝对值 | P0-1 打点后回填 §0.3 |
| U2 | `T_ack` 1.3s 可在目标机稳定达到（含抖动） | 100× 结论 | M1 起 20 条样本 p95 |
| U3 | T 的载体（O1/O2/O3）在插件作用域可用，且「侧栏隐藏」成立 | M3 的 T | 5 项探针（§5.4） |
| U4 | `agent.steer` 接受 `source.kind:'user'` 并按用户消息渲染 | M1 | 测试会话直接调 |
| U5 | `tool/call` 事件在工具执行前落盘 | 进度延迟 | 3s bash 实测 |
| U6 | `agents.create` 的 `meta.cwd`/`parentSession` 被接受 | M3 | 探针 |
| U7 | `dispose()` 后无持久化残留 | M3 | 挂断后列会话与 store |
| U8 | 宿主无「压缩/维护」可观察事件 | F-20 | grep 事件并实测 |
| U9 | `foldedReplies` 只折叠完成轮（已读代码，未浏览器验证） | 「不展示」口径 | 浏览器实测 |
| U10 | 视频页 DOM 可作为皮肤挂点（P1-6） | 真隐藏 | 实测选择器 |
| U11 | `dsh-subagent` 可被插件直接调用（O3） | T 备选 | 读 API + 试调 |
| U12 | 鱼脑接受 `/api/call-note` 并合并进记忆 | note 承诺 | 与鱼脑确认 |
| U13 | MiMo 是否支持 partial/流式 ASR | M5 | 供应商确认 + 实测 |
| U14 | 音频 worklet 在目标浏览器/设备可用 | M5 | 真机 |
| U15 | 现有 31 条路由的鉴权是否完整 | 安全 | 逐条审计 |
| U16 | TTS 并发 2–3 条不会触发供应商限流 | M2 | 压测 |
| U17 | 长工具后台化后 `T_eff` p95 ≤5s | 并列指标 | 回放（后台化剧本） |
| U18 | 两个前端的 Live2D 版本一致（同 md5 库） | M4 | 构建校验 |
| U19 | outbox held 队列不会与旧游标冲突 | M4 | 迁移演练 |
| U20 | 本文所有目标值可在 3 个连续发版内达成 | 计划 | 每期验收 |

---

## 附录 A：基线统计脚本要点

```js
// 1) 多帧 zstd 必须切帧（Node 22 的 zstdDecompressSync 只解第一帧）
const magic = Buffer.from([0x28,0xb5,0x2f,0xfd])
const pos = []; let i = 0
while ((i = buf.indexOf(magic, i)) !== -1) { pos.push(i); i += 4 }
for (let k = 0; k < pos.length; k++) {
  const s = pos[k], e = k + 1 < pos.length ? pos[k+1] : buf.length
  txt += zstdDecompressSync(buf.subarray(s, e)).toString('utf8')
}
// 2) turn 时长 = turn/start.time → turn/end.time
// 3) 工具时长 = tool/call.time → tool/result.time（callId 在 data.message.toolCallId）
// 4) 插话等待：每个 turn 取 10 个均匀随机到达点，等待 = turn/end.time - 到达点
// 5) steer 下界：等待 = 下一个 step/start.time - 到达点
```

样本：120 会话 / 138,979 事件 / 407 turn / 15,126 工具调用；结果见 §0.3。

## 附录 B：术语

| 术语 | 含义 |
|---|---|
| W | 工作线：绑定的 DSH 会话，跑工具与思考，只有 final 进语音 |
| T | 通话线：可选的第二会话，只负责立刻接话，不调工具、不写记忆 |
| `T_ack` | 用户说完 → 可感知且路由正确的反应（声音或 UI 明确态） |
| `T_eff` | 用户说完 → 插话被工作线真正消费（steer claimed / L2 续跑 / stop 完成） |
| L1/L2/L3 | 三档打断：边界插入 / 请求级中断 / 整轮停止 |
| admission | 插话落点结果：steered/queued/started/duplicate/expired |
| digest | 给闸门与 T 的工作摘要（≤200 字，不含工具细节） |
| held | 版本不匹配时暂存的写回队列（不动 outbox 游标） |
| 面（face） | 插件注册单元：bridge/voice/gate/presence/memory/panel/sys |
