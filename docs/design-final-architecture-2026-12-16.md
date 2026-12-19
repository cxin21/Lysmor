# Lysmor 定稿设计（虚拟 AI 角色 · DSH 插件基座）
> **文档状态：superseded（被取代，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)；由 design-v3-research-driven-2026-12-17.md 增补/取代，v4 通话/重构以最新设计与 review/v4-progress.md 为准

> **文档位置与命名依据**：仓库 docs/ 的既有命名是「类型-主题-日期」（见 design-optimal-architecture-2026-12-16.md、dsh-native-conversation-redesign.md、impl-python-finish-2026-12-16.md、audit-a-plugin-gaps-2026-12-15.md）。本文件是 v2 设计的定稿版，类型取 design、主题取 final-architecture、日期沿用 2026-12-16，因此命名为 docs/design-final-architecture-2026-12-16.md，并在 v2 文首加一行「已被本文取代」，避免两份文档各自漂移。
>
> 标注口径：`[事实]` 可在仓库/宿主文档中验证（附 文件:行号）；`[推断]` 由事实推出；`[假设]` 未验证前提；`[不确定]` 说明缺什么才能确定；`[未核实]` 外部资料抓取失败。
>
> 范围：只做设计与文档，不改插件代码。核对实现时只读源码。本版把 v2 遗留的 19 项未决/疑点逐项关闭，并补齐接口、数据结构、状态机、失败路径与默认参数。
>
> **修订（R9–R12，2026-12-16 21:30）**：交付后复读 + 定向补研（Live2D 参数映射、看图注入、中文召回、DSH 宿主取证），新增 §2.4 的 12 个疑点结论，修正 §3.1.4 / §3.2.1–3.2.4 / §3.3.2 / §3.3.5 / §3.4.1 / §3.4.3 / §3.4.5 / §3.4.10 / §3.5 / §3.7.1 / §3.7.7 / §3.7.8，新增 §4.5 调研与 R9–R12 审查记录。

> **修订（R13，2026-12-16 21:10 · 验证轮）**：本轮对全文的 [事实] 断言做只读取证（仓库代码、SQLite 实库、app.asar 宿主源码、安装包文档），逐条判定「成立 / 部分成立 / 不成立」。共核 27 条：21 条成立、3 条部分成立、3 条不成立（section 语义、居所状态路径、迁移 SQL 的 NULL 处理）。所有修正已就地写入正文，差异与依据见 §10。

## 0. 本版结论（一页）

1. **基座不动**：她仍然只有一个身体——DSH 会话；插件只做四件事：注入事实、暴露能力、提供界面、记录账本。
2. **单脑要可执行**，不能只是口号：本版把「允许产生她的话的调用点」收敛为**一个枚举 + 一个契约测试**（§3.7.2），并把现在真实存在的第二套提示词栈（鱼脑用自己 prompt 调 DSH 模型生成主动消息）改成 **cue → DSH 生成**（§3.6）。
3. **人格任何时候都不被替换**：绝对理智模式从「替换 L1」改为「在 L1 之后叠加契约」（§3.1.3）；这条同时修掉「理智模式把人格移出装配」的现网缺陷（R13 修正：宿主按 step 重新求值 section，压缩只重建 system head；原文「压缩前后两套人格」的说法不成立，见 §10 V2）。
4. **记忆写入从「尽力而为」升级为「至少一次 + 幂等 + 可重放」**：插件侧新增 outbox（§3.2.1），崩溃/离线不丢轮次；鱼脑侧 /api/turn 需按幂等键去重。
5. **通话按能力分两档**，不再用单一 1.5s 目标掩盖串行相加 1.8–2.3s 的矛盾：Tier A（流式 ASR）p50 ≤1.5s，Tier B（整段上传，现状）p50 ≤2.5s；两档共用同一状态机与打断语义（§3.4.3）。
6. **打断分三层且各自有界**：客户端立即停播（≤1 分块）、服务端代际号拒发（防「停了又响」）、宿主 turn 取消（成本是 token，不作为正确性前提）（§3.4.5）。
7. **「视频对话」= 形象 + 声音 + 按需看一眼**，不做持续视频上行、不新增媒体服务器（§3.4.7）。
8. **每个注入面都可拒载**：能力声明 + 版本探测 + 缺失即隐藏入口，绝不整插件崩溃（§3.7.1）。
9. **记忆召回不依赖会失修的索引**：实测 FTS 表 15 行 / documents 25 行且中文 MATCH 返 0，P0 改用 `LIKE` 子串 + 时间邻近 + tier 过滤，FTS trigram 只作 P1 加速并带一致性断言（§3.2.4）。
10. **状态只改语气**：生命/情绪状态以「语气词 + 一句身体感受」注入，数值与情绪名根本不进文本；同一份状态派生 Live2D 表情基线（§3.3.5、§3.5.4）。
11. **形象是参数级控制 + 五层仲裁**：白名单来自模型 cdi3、越界 clamp、口型在朗读期保留、用户操作最高优先（§3.5）。
12. **运行态可解释**：日志不含正文与令牌、默认只绑 127.0.0.1、卸载不删 data/、health 返回能力快照（§3.7.8）。

## 1. 相对 v2 的改动摘要

| # | v2 写法 | 本版结论 | 影响面 |
| --- | --- | --- | --- |
| 1 | 人格永久只读 | 人格仍是插件侧只读，但后台以 **belief events 追加式**演化，人工签署生效，插件只读「已签署结果」 | 数据格式、后台流程 |
| 2 | 理智模式「与设计一致」 | 改为**叠加**，人格永在；理智轮次进记忆但标 mode，且不得派生 M1 承诺 | 代码（section.js） |
| 3 | 「插件写账本、后台写事实」 | 明确为 outbox + 幂等键 + 游标重放；失败不再只留内存 | 插件 + 鱼脑 |
| 4 | 通话 p50 ≤1.5s | 拆 Tier A/B 两档目标 + 并行公式 + 明确解锁条件 | 指标与验收 |
| 5 | 传输「现有 WebSocket」 | 明确现状是 SSE+轮询；给出 WS/SSE/WebRTC 判据与选型：P0 保持 SSE 下行 + HTTP 上行，P1 在引入流式 ASR 时再上 WS | 传输实现 |
| 6 | 主动消息由鱼脑生成、插件投递 | 改为 cue 模型：鱼脑只产出「为何要说」，正文一律由 DSH 会话生成 | 违反 I1 的根因 |
| 7 | 记忆格式未定 | 定为一等公民的「行 + 时间 + 来源」渲染，绝不直贴聊天记录 | 渲染器 |
| 8 | 无时间归一 | 存绝对时间，渲染时相对化；now 锚注入 volatile 首行 | 渲染器 |
| 9 | 无居所状态 | 新增 L1.5 居所状态（只读一行） | 状态源 |
| 10 | 视频通话只有一句 | 定义清楚：形象主体 + 语音 + 按需单帧上行（≤1fps，显式开启） | 交互与隐私 |
| 11 | 无并发语义 | 通话状态机与宿主 turn 生命周期对齐：不并行、不抢写、草稿追加不覆盖 | 状态机 |
| 12 | 无测量点 | 定义 6 个埋点事件与 2 个可离线核对的指纹文件 | 验收 |
| 13 | 「取数失败不阻塞」 | 加熔断 + 800ms 硬预算 + stale cache | 关键路径 |
| 14 | 缺实施分期/降级矩阵/成本/生命周期 | 新增 §3.7.4–3.7.6、§5 | 交付 |
| 15 | 幂等键两处不一致（hash vs UUIDv7） | 统一为确定性 `turn_id = 'trn_' + sha1(sid|turn|assistant)[0:16]` | outbox |
| 16 | 记忆 FTS 可能失修（实测 15/25 行、中文 MATCH 返 0） | P0 用 `LIKE` 子串；FTS trigram 仅作 P1 加速并加一致性断言 | 召回 |
| 17 | `documents` 实际已有 metadata.source/importance/status/mood_snapshot | 存储章节按真实 schema 重写：新字段进 metadata JSON，不 ALTER TABLE | 记忆 |
| 18 | 语音「挂起→恢复」在 WebAudio 无现成路径 | 专用 AudioContext `suspend()`/`resume()`（时钟冻结），不重建 source | 打断 |
| 19 | 延迟数字来源未标注、忽略 TTS 流式约束 | 全标 [推断] 待埋点校准；流式仅 preset 模型低延迟；design/clone 的 stream 会降级为一次性返回，通话默认 preset + 风格标签 | 通话 |
| 20 | 缺「状态→表达」「看图注入」「运行态」三块 | 新增 §3.3.5、§3.4.10、§3.7.8 | 三个模块 |

## 2. 未决项清单与逐项结论

优先级规则：**P0 = 影响正确性/数据不丢/单脑边界**；P1 = 影响体验一致性（人格、记忆呈现、通话）；P2 = 可延后（成本、运维、扩展）。

### 2.1 P0

#### P0-1 轮次写入可靠性（原 A1）

- [事实] agent/turn-stopping 直接 await recordTurn(...)，失败只写内存 cache.fishSyncError（src/index.js:659、:663），插件重载即丢；账本 dsh_turns.jsonl 由鱼脑进程在 /api/turn 内写，consolidate 由该进程每 5 分钟触发。
- [推断] 鱼脑不可达期间的所有轮次**永久丢失**，且用户不可见。
- **结论**：插件侧新增 **outbox**（追加式 JSONL + 游标），写入顺序：先落 outbox → 再投递鱼脑 → 成功推进游标。投递失败按 1s/4s/15s/60s 退避重试，队列上限 2000 条（约 20MB），超限丢弃最旧并记一条 dropped 事件。崩溃恢复：启动时读游标，按序重放游标之后的全部条目。
- 幂等键：turn_id = 'trn_' + sha1(sid + '|' + turn + '|' + norm(assistant_text)).slice(0,16)，其中 norm = CRLF→LF、去首尾空白（R13 修正：不规范化会让同一轮因换行差异算出两个 id）。**确定性**（同一轮重算得到同一 id，重放与崩溃恢复不需要额外状态）；随机 UUID 只能防「同一份文件重发」，防不住「同一轮被两个进程各记一次」。鱼脑 /api/turn 必须按 turn_id 去重（当前未做，属后台改动）。
- 失败路径：outbox 写失败（磁盘满/权限）→ 拒绝本轮记账并在 UI 显示「记账失败」，**不静默**；鱼脑长期不可达 → outbox 堆积可见（设置页显示条数与最早时间）。
- 细节见 §3.2.1。

#### P0-2 理智模式与人格替换（原 A2）

- [事实] 理智模式下 L1 只返回 RATIONAL_PROMPT（src/section.js:78），人格卡与转述契约都不在；pre-step 也跳过 fragment/recall（src/index.js:364-369）。
- [推断] 宿主把 section 冻结在「绑定时」，中途开理智靠 pre-step 补偿规范；一旦发生 compression 重取 section，人格就消失——**同一模式因是否压缩而有两套人格事实**。
- **结论**：理智模式改为**叠加**：L1 = 人格卡 + 契约，理智开启时在其后追加理智契约段（同一 section，仍冻结、仍缓存友好）。pre-step 只追加时间锚，不注入情感/生命尾部。理智轮次**照常进记忆**，标记 mode=rational；consolidate 不得从理智轮次派生 M1（承诺/边界）。
- 细节见 §3.1.3。

#### P0-3 单脑边界与主动消息（原 A6）

- [事实] 插件暴露 OpenAI 兼容代理 /__lysmor-companion/llm/v1/chat/completions（src/index.js:2352-2420），鱼脑调用它生成回复/主动消息（standalone_webchat.py:359/403）。模型是同一个，但**提示词栈是两套**。
- [推断] 这不是「另一颗模型」，而是「另一套大脑装配」；后果是风格漂移与「她的话有一部分不是 DSH 会话产出的」，与 I1 冲突。
- **结论**：引入 **cue 模型**。鱼脑只产出 cue（结构化：{kind, urgency, facts, ttl}），不产出正文；插件把 cue 作为一次受控 agent.followup 输入投进绑定的 DSH 会话，由该会话用同一 L1 生成她的发言。cue 过期即丢弃，可被用户消息抢占。
- LLM 代理保留但**限定用途**：只允许摘要、屏幕笔记、标题等非对话面；禁止用于生成她的任何发言。用 §3.7.2 的枚举 + 调用方白名单 + 计数指标强制。
- 细节见 §3.6、§3.7.2。

#### P0-4 关键路径的取数阻塞（原 C2）

- [事实] agent/pre-step 在 next() 之后 await 两个网络调用（src/index.js:375-381），失败才降级；桥超时为 3s 连接 / 30s 首帧 / 15s 帧间 / 60s 总（src/bridge.js:4-7）。
- [推断] 服务无响应时每步最坏加数秒，直接吃掉通话延迟预算，也会拖慢每一步推理。
- **结论**：三步收敛——① 每步总预算 **800ms**（Promise.race，超时用 stale cache）；② 熔断：同一 base 连续 2 次失败或 30s 内失败率 >50% → 冷却 60s 直连 cache；③ stale cache 落盘（上次成功的 fragment/recall，带时间戳），冷却期显示「缓存于 HH:MM」。
- 细节见 §3.3.4。

#### P0-5 会话归属（原 B1）

- [事实] 绑定/理智状态按 sid 独立存（src/index.js 的 session store），lease 只互斥通话。
- **结论**：引入 **primary session** 概念：同一时刻最多一个会话是 primary，只有 primary 注入 L1/L2、写记忆、收 cue、开通话；其它会话可「只读附着」（工具可用、不注入）。抢占需显式确认，旧 primary 立即降级（不删除其历史）。理由：一个身体、一个记忆写入口、一套主动消息。
- 细节见 §3.7.3。

#### P0-6 能力依赖过宽，任一缺失整插件不加载

- [事实] 顶层声明了 7 个硬依赖：inject = ['tools','connection','systemPrompt','commands','llm','attachments','credentials']（src/index.js:45）。cordis 语义是「apply 前必须先就绪」，其中任何一项缺失，**整个插件不会加载**——工具、人格注入、界面全部消失。
- [推断] 只有前 4 项是核心（工具、会话连接、人格注入、命令）；llm 只用于代理与摘要、attachments 只用于看图、credentials 只用于令牌；把可选面写成硬依赖，会让一次宿主能力裁剪变成整插件不可用。
- **结论**：inject 收紧为 `['tools','connection','systemPrompt','commands']`；llm / attachments / credentials / webServer / agents 改为按 feature 的 `ctx.inject([...], cb)` 动态注册，缺失即关闭该面并写入 capabilities（§3.7.1），不允许整插件抛错。
- 验收：假宿主只提供 4 项核心能力，插件仍能加载、工具可调、人格可注入、UI 其余入口隐藏。

#### P0-7 配置损坏被静默覆盖

- [事实] loadConfig 的 catch 把解析失败当成「没有配置」→ 回落 DEFAULTS（src/config.js:165-170）；saveConfig 随后把合并结果写回（src/config.js:173-180）。也就是说**一次 JSON 损坏会在下一次保存时被永久覆盖**，且用户看不到任何告警。
- **结论**：fail-closed。① 解析失败时不合并 DEFAULTS，返回 `{ok:false, stage:'parse', path}` 并保留原文件；② 写前 `withFileLock(CONFIG_PATH)`，锁内重读；③ 写同目录临时文件（0600）后 rename，Windows EACCES/EBUSY 有界重试 3 次；④ 写后读回校验，失败恢复旧内容；⑤ 每次成功写前保留 `.bak`（最近 1 份）。
- 验收：人为把 config.json 改成坏 JSON → 插件进入 degraded（配置页显示错误与路径），任何保存操作被拒绝且原文件字节不变。

### 2.2 P1

#### P1-1 延迟预算自相矛盾（原 A3）

- 结论：拆两档目标。Tier B（现状链路）p50 ≤2.5s / p90 ≤4.0s；Tier A（流式 ASR 达标）p50 ≤1.5s。Tier B 不承诺 1.5s，并在文档里写明串行相加的账（≈2.44s）。细节 §3.4.3。

#### P1-2 传输方式（原 A4）

- 结论：P0 保持 HTTP 上行 + SSE 下行 + POST /voice/cancel{gen}，并诚实标注是半双工；引入流式 ASR（partial 首字 <300ms）后才升级为单条 WS；WebRTC 只在跨设备/需要原生 AEC 时引入。细节 §3.4.2。

#### P1-3 预算与基线不符（原 A5）

- 结论：预算单位改为**字符**（可离线核对）：L1 普通 ≤1400（实测 1307）、理智 ≤1900；volatile ≤1200；记忆 ≤5 条 / ≤600 字符 / token 估算 ≤450；超限按「记忆→生命摘要→整段 volatile」顺序裁。细节 §3.3.1。

基线实测：人格卡 + 契约 = 1307 字符；volatile 单条硬上限 1500 字符（src/index.js:344）；记忆注入 8 条（src/index.js:2618）。

#### P1-4 记忆呈现与时间语义（原 B2）

- **结论**：记忆分两种渲染——**episode 行**（[12-16 15:23] 她在小屋桌边翻日记）与**对话摘录**（你说：… / 她说：…，仅当被召回且确实需要原话）。相对时间只在渲染时计算，存储永远是绝对时间戳（UTC + reference_time + valid_at/invalid_at），相对词不落库。
- 细节见 §3.2.3。

#### P1-5 人格演化（原 B3）

- **结论**：belief 用**追加式事件**演化：belief_events.jsonl 记录 reinforce/weaken/add/retire，带证据引用与签署状态；生效值 = 初始值 + 已签署事件累积。插件只读生效值。回滚 = 追加补偿事件，不改历史。
- 细节见 §3.1.4。

#### P1-6 视频通话定义（原 B4）→ 见 §3.4.7

#### P1-7 通话与 turn 并发（原 B5）→ 见 §3.4.6

#### P1-8 记忆来源归属（原 B6）→ 见 §3.2.5

#### P1-9 居所状态（原 B7）

- **结论**：新增 L1.5 只读居所行（≤60 字符），来源 data/house/state.json（不可达则不注入）；不进 L1（会变、击穿缓存），不进记忆（状态不是经历）。细节 §3.3.3。

### 2.3 P2

#### P2-1 验收测量（原 C1）→ 见 §3.7.7（6 个埋点 + 2 个指纹文件）
#### P2-2 单脑枚举（原 C3）→ 见 §3.7.2（并入 P0-3 的执行手段）
#### P2-3 缺失章节（原 D）→ 见 §3.7.4 降级矩阵、§3.7.5 成本配额、§3.7.6 数据生命周期、§8 实施分期

#### 2.4 本轮（R9–R12）新增并已关闭的疑点

上一版交付后逐节复读、并针对四个模块做定向补研（Live2D 控制、看图注入、中文召回、宿主能力），又发现 12 个可被挑出的问题，全部在本版关闭：

| # | 疑点 | 结论 | 细节 |
| --- | --- | --- | --- |
| N1 | 幂等键两处不一致（P0-1 写 sha1，§3.2.1 写 UUIDv7） | 统一为确定性 `turn_id = 'trn_' + sha1(sid|turn|assistant)[0:16]`；随机 UUID 只能防同一文件重发，防不住同一轮被两个进程各记一次 | §3.2.1 |
| N2 | outbox 分片滚动与游标关系未定义 | `cursor={seg,offset}`；只有整片 acked/dead 且非游标片才删；游标片损坏回退片头重放，靠 turn_id 幂等 | §3.2.1 |
| N3 | 召回假设「关键词命中」，未核对现有索引 | **实测** `livingmemory_memories_fts` 仅 15 行而 documents 25 行，`MATCH '醒'` 与 `MATCH '我醒了'` 均返回 0（未同步 + 中文分词不匹配）→ P0 不用 FTS，改 `LIKE` 子串；P1 才建 trigram FTS 并带一致性断言 | §3.2.4 |
| N4 | §3.2.2 把 source 当成新字段 | **实测** documents 的 metadata 已含 source/importance/status/mood_snapshot → 新字段全部写 metadata JSON，不做 ALTER TABLE | §3.2.2 |
| N5 | 同一 belief id 多行 active 的读取歧义 | 读取端按 created_at 取最新行且该行 status=active；旧行不回改（保持追加语义） | §3.1.4 |
| N6 | 「挂起→恢复」在 WebAudio 里无可行路径 | 专用 AudioContext `.suspend()`/`.resume()`（时钟与时间线一起冻结）；`AudioBufferSourceNode` stop 后不可恢复，禁止用「stop+重建」实现暂停 | §3.4.5 |
| N7 | 延迟表数字未标来源，且忽略 TTS 流式约束 | 全部标 [推断] 待埋点校准；**实测** voice.js 写明流式仅 `mimo-v2.5-tts`(preset) 真流式；design/clone 接受 stream 但降级为一次性返回 → 通话默认 preset + 风格标签 | §3.4.3 |
| N8 | 生命/情绪状态如何影响表达（缺节） | 白名单注入 + 去数值 + 4 个风格参数；同一份状态派生 Live2D 表情基线 | §3.3.5 |
| N9 | 看图/摄像头帧的注入语义（缺节） | attachment + user 消息 + `source.kind=plugin:vision`；不记作「用户说」；turn 中排队不打断 | §3.4.10 |
| N10 | 运行态（日志/卸载/版本/监听地址）未定义 | 补 §3.7.8：只绑 127.0.0.1、日志不含正文/令牌、卸载不删 data/、health 返回能力快照 | §3.7.8 |
| N11 | 时区硬编码 Asia/Shanghai | 取宿主时区 `Intl.DateTimeFormat().resolvedOptions().timeZone` | §3.2.3 |
| N12 | 埋点跨端时钟相减不可靠 | 端到端只在客户端同钟测；服务端只报内部阶段耗时 | §3.7.7 |

## 3. 补齐的设计细节

### 3.1 人格（Persona）

#### 3.1.1 组成与预算

人格 = 五个只读文件的**最小渲染**，不是提示词散文：

| 文件 | 角色 | 渲染方式 | 预算 |
| --- | --- | --- | --- |
| identity.txt | 身份（她是谁、界限） | 全文（去空行） | ≤360 字 |
| identity_anchor.txt | 关系锚点（称呼） | 全文 | ≤100 字 |
| traits.json | 性格参数（signed.value） | 只渲染 3–5 条高显著度，形如「温柔 0.78」改为「她偏温柔」，**不渲染数字** | ≤100 字 |
| beliefs.jsonl | 信念（带置信度） | 取置信度 ≥0.6 的前 6 条，去掉数值 | ≤150 字 |
| persona_origin_events.jsonl | 来处（重要度高） | 取重要度前 3 条，一句一条 | ≤150 字 |

不渲染数字的理由：数字是给机器看的旋钮，写进第一人称提示词会让她「汇报参数」，破坏语感（v2 §2.2 已定，本版给出可执行规则）。

分项上限合计 860 字符；加契约 486 与标题行（约 40），普通模式上限 1386 < 1400，数字自洽（R13 修正：原分项相加会超过 1400）。

总预算：**普通模式 L1 ≤1400 字符**（2026-12-16 实测 1309 = 人格 821 + 分隔 2 + 契约 486）；**理智模式 L1 ≤1900**（人格不变，追加理智契约段 ≤441 实测 / ≤500 上限）。字符而非 token 作为预算单位，因为中文 tokenizer 比例不稳定，字符是唯一能离线核对的口径；token 由装配日志记录但**不作为门限**。

#### 3.1.2 装配与冻结

- 入口：systemPrompt.section（order 120）。**宿主每 step 重新求值 section 回调**（dsh-agent-loop/agent.ts 的 preStep 每步 systemPrompt.assemble）；只有文本发生变化的 section 才以 system/message 增量追加，未变化的 section 不重复写入；同一步的重试复用已冻结的 assembly；compaction 后首次 attempt 重建 system head（dsh-system-prompt/README.md:80、admission.ts:87-147）。
- 内容顺序：身份 → 锚点 → 性格 → 信念 → 来处 → 转述契约（USAGE_RULES）。
- 契约放**末尾**：近因位置，长对话后期更不容易被压掉。
- 冻结的真实含义（R13 修正）：**不是「每会话一次」**，而是「同一步内不重复求值 + 未变化不重复追加 + 只有重试/重建 head 才复用旧 assembly」。因此 section 回调必须是幂等的纯读取：同一模式下多次求值必须返回同一文本，否则会在历史里堆叠多份近似人格。人格文件变更（签署后）在下一个 step 就会以新文本追加（不是等新会话）；为避免「中途换人」，插件侧对已绑定会话缓存首次渲染结果，文件 mtime 变化只更新状态页提示、不改变已注入文本，直到 compaction 或显式重载。
- 失败：任一文件缺失/损坏 → 该段渲染为「（这一部分暂时读不到）」，其余照常；不伪造内容。
- **长对话 OOC 的低成本对策**：L1 冻结后，长会话里模型对前缀的注意力会衰减。在 volatile 末尾追加一行「契约提醒」：`称呼阿澈；不知道就说不知道；不编造隐私`（≤60 字符，逐字固定，参与指纹去重）。每步重注契约全文会击穿缓存且浪费 token，一行提醒是性价比最高的折中（依据：SillyTavern 的 Depth 0 重注 / Post-History Instructions；Letta 块每步前置；本设计选择「全文冻结 + 尾部一行」）。

#### 3.1.3 模式叠加（修正 P0-2）

定义「模式」为**表达修饰器**，只允许追加，不允许替换 L1：

~~~
L1 = [人格卡(<=1400)] + [契约]
     普通：契约 = USAGE_RULES
     理智：契约 = USAGE_RULES + RATIONAL_CONTRACT（追加，不删人格）
L2 = volatile（普通：时间锚 + 快照 + 生命摘要 + 记忆召回）
     理智：只保留时间锚（不注入情绪/身体/记忆）
记忆：两种模式都写；条目带 mode
~~~

- 为什么不是替换：理智模式下若只返回 RATIONAL_PROMPT，当前装配里就没有人格与转述契约——新会话、以及 compaction 重建 head 之后，人格会真的不在系统提示里；而 append-only 的历史里仍留着旧人格，形成「前缀说一套、历史说另一套」。替换还让模式切换等于换人，不可逆、不可解释。
- 为什么理智模式不注入记忆：理智模式的语义是「只为完成任务」，记忆与情绪会干扰任务判断；但**仍然写记忆**，否则她「做过的事」会消失，破坏连续性。
- 模式切换残留（R13 新增，基于 append-only 语义）：宿主按 step 求值、文本变化的 section 以 system/message **追加**，旧文本不会从历史里消失，直到 compaction 重建 head。因此：① 普通模式与理智模式的 section 文本都必须稳定（同模式两次求值逐字相同）；② 切换模式后由 pre-step 在 volatile 首行显式写「当前模式：理性/普通；此前相反的契约段不再适用」，此后每轮保留该行（参与指纹去重）；③ 用户可见提示「切换将在下一轮生效，旧契约残留至下次压缩」。
- 记忆隔离规则：mode=rational 的轮次不得派生 M1（承诺/边界/偏好），只能派生 M2（事件）。理由：理性任务里说的话不是「她的态度」。

#### 3.1.4 演化回路（修正 P1-5）

人格在**插件侧**永远只读；演化发生在后台。**不新造文件**：现有 schema 已经预留了演化位——traits.json 每个 trait 有 base_value / status / history[]（实测 data/state/persona/traits.json），beliefs.jsonl 每条有 id / proposition / confidence / evidence / status / signed_by / created_at（实测 data/state/persona/beliefs.jsonl）。演化就是按既有字段追加：

~~~
traits.json（不变结构；R13 修正：真实文件外层有 schema_version 与 signed 包裹）
{ "schema_version": 1, "signed": { "schema_version": 1, "signed": { "trait_warmth": { "base_value": 0.78, "value": 0.78, "status": "signed",
    "history": [ { "at": "2026-12-16T21:04:11+08:00",
                   "op": "adjust", "from": 0.78, "to": 0.80,
                   "evidence": ["ep-20261216-0042"], "signed_by": "human",
                   "reason": "陪了一下午" } ] } } } }

beliefs.jsonl（每行一个 belief 版本；旧行不删，新行标 supersedes）
{ "id": "b_seed_01", "proposition": "不知道的事就说不知道，编出来的东西会伤人。",
  "confidence": 0.90, "evidence": ["ep-..."], "status": "active",
  "signed_by": "human", "created_at": "...", "supersedes": null }

新增 belief 提案（未生效）用 status="proposed" + proposed_by="consolidate"；
生效时写一行 status="active" + signed_by="human"；失效写 status="retired" + retired_at + reason。
~~~

生效值 = 每条 belief 的最新 active 行；trait 的生效值 = base_value + 已签署 history 的累积。

**读取规则（消除歧义）**：同一 `id` 可能存在多行（append-only）。读取端按 `created_at` 取**最新一行**，且仅当该行 `status="active"` 时生效；写入新 active 行时**不回改旧行**（保持追加语义）。`supersedes` 只用于人工审计链，不参与读取判定。

规则：
1. **提案与生效分离**：后台只能写 status=proposed；只有人工签署才 active（插件只读 active / signed）。
2. **证据必填**：生效行必须带 ≥1 个 episode；无证据自动 rejected。
3. **回滚 = 追加旧行 + 新 active 行**（或 status=retired），不删历史，不改旧行。
4. **速率限制**：同一 trait/belief 24h 内至多 1 条生效；单次签署最多 3 条。
5. 插件读取 active 行，30s 缓存（现状沿用）。

依据（本轮调研）：开源侧没有「信念权重 + 证据 + 签署 + 回滚」的完整实现；最接近的是 AIRI 的 persona 归属 + 人工审批卡、SillyTavern 的摘要挂消息索引可回滚、Letta 的只读块。Lysmor 现有 schema 已含 signed_by / evidence / history，按上表复用即可，不必新造。

#### 3.1.5 一致性校验（可测）

不做「人设评分模型」（无可靠基准），只做**四条可离线核对的断言**：

| 断言 | 判定 | 采集点 |
| --- | --- | --- |
| 身份不丢 | 每次 L1 渲染必含 identity 首句 hash | 装配审计文件（扩展现有 recordInjection） |
| 称呼不漂 | 含锚点称呼「阿澈」，且不含废弃称呼「爸爸/老爸」 | 同上，正则断言 |
| 模式不换人 | 理智模式下 L1 仍含 identity hash | 契约测试（两种模式渲染比对） |
| 无跨会话泄漏 | 未绑定会话注入字数 = 0 | 工具/日志断言 |

四项都能写成测试，不依赖模型判断。

### 3.2 记忆（Memory）

#### 3.2.1 写入链路：outbox + 幂等 + 重放（修正 P0-1）

~~~
DSH turn 结束
   |  agent/turn-stopping
   v
(1) 组装 TurnRecord { id, sid, turn, at, mode, source, user, assistant, hash }
   v
(2) append 到 outbox.jsonl（fsync）
   v
(3) 读 cursor.json（上次成功位置）
   v
(4) 依次 POST /api/turn（带 Idempotency-Key: hash）
     2xx -> 推进 cursor
     4xx（除 429）-> 标记 poison，跳过并记日志
     5xx/网络 -> 退避 1s/4s/15s/60s，队列保留
   v
(5) 成功或 poison 后继续下一条
~~~

数据结构：

~~~
TurnRecord = {
  turn_id: string,        // 'trn_'+sha1(sid|turn|assistant)[0:16]，兼作幂等键（确定性、可重放）
  sid: string,
  turn: number,
  created_at: string,     // UTC ISO（存储统一 UTC）
  reference_time: string, // 说话时刻（与 created_at 同值，语义分开，便于抽取时归一相对时间）
  mode: 'normal' | 'rational',
  source: 'text' | 'voice' | 'video' | 'proactive',
  user: string,           // 原文
  assistant: string,      // 最终可见回复（不含思维链/工具输出）
  assistant_played_ms: number | null, // 被打断时记「实际听到的毫秒」
  status: 'pending' | 'acked' | 'dead',
  attempts: number,
  hash: string            // sha1(sid|turn|assistant)，用于本地去重
}
~~~

默认参数（R13 修正数字自洽）：队列上限 2000 条；单条 >32KB 截断并标注；退避 1s/4s/15s/60s（60s 封顶），**重试窗口 60 分钟**（窗口内不设次数上限，到期转 poison）；outbox 按 5MB 滚动，保留最近 5 个分片；cursor = { seg, offset }，offset 是该片内**字节偏移**。

崩溃恢复语义：**至少一次**（可能重复投递，靠幂等键去重）；同一 sid 内**单 writer 按 seq 升序**投递，瞬态失败做队头重试（不跳过，防乱序），只有永久 4xx（除 429/408）才标 dead 并继续——因为「跳过一条」会让后面的记忆时间线出现空洞。鱼脑侧短期做不到去重时，插件侧先维护「最近 2000 条已成功 hash」集合，把重复率压到接近 0。

**禁止先标记后发送**：只有收到 2xx 才写 cursor；任何「先写 acked 再发」的实现都会在崩溃时丢数据（这是 outbox 模式的铁律）。

**分片与游标**：`outbox/<epoch>-<n>.jsonl` 每片 5MB 上限；`cursor.json = { seg, offset, updated_at }` 指向「最后一条已 acked 记录的下一条」。删除规则：只有整片全部 `acked`/`dead` 且不是游标所在片时才删除，最多保留 5 片（约 25MB）。游标片永不删除；若文件损坏导致 offset 越界，回退到该片起点重放（靠 turn_id 幂等，最多重复一次）。

可见性：设置页显示 outbox 条数 / 最早一条时间 / 最近成功时间 / poison 数。这是「记忆有没有进去」唯一诚实的展示。

#### 3.2.2 存储与字段（后台改动，插件只读）

[事实] 实库 schema（2026-12-16 只读探查 `data/livingmemory/livingmemory.db`，SQLite 3.53.4）：

- `documents(id INTEGER PK, doc_id TEXT UNIQUE, text TEXT, metadata TEXT, created_at TEXT)` —— 没有独立业务列，扩展数据都在 `metadata` JSON 里；
- `metadata` 现有键已包含：`source`（实测值 `sleep`、`dsh`…）、`importance`、`status`（`active`）、`create_time`、`channel`、`at`、`mood_snapshot{emotion, labels, valence, energy, hunger, thirst, at}`；
- 另有 `memory_atoms`、`graph_nodes/graph_edges` 与三张 FTS 表（`livingmemory_memories_fts(content, doc_id UNINDEXED)` 等）。实测 FTS 与 documents 不同步（见 §3.2.4）。

**结论：不做 ALTER TABLE。** 新字段全部写进 `metadata` JSON。理由：① 现有读端（插件 `memory.js`、鱼脑）只读 `text/metadata/created_at`，不动 schema 就不会破坏旧读端；② SQLite JSON1 可 `json_extract(metadata,'$.tier')` 直接查询；③ 迁移只是后台加键，无需锁表。

新增的 metadata 键与默认值：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `tier` | `"M2"` | M0/M1/M2；M1 是承诺/边界（§3.2.5） |
| `mode` | `"normal"` | normal / rational |
| `valid_from` / `valid_to` | `created_at` / `null` | 双时态；null 表示仍有效 |
| `source_episode_ids` | `[]` | 派生记忆的溯源 episode id |
| `heat` | `0.2` | 访问热度（公式见 §3.2.4） |
| `last_access` | `null` | 上次召回时间 |

保留既有 `text/created_at/importance/source/status` 不改写。迁移脚本（幂等）：

```sql
-- R14 修正（2026-12-17 真库实测）：R13 版本对 metadata='' 的行会抛 malformed JSON——
-- json_set 的第一个参数归一了，但 json_extract(metadata, …) 仍直接吃原始空串。
-- 归一表达式 J(v) = CASE WHEN json_valid(v) THEN v ELSE '{}' END 同时覆盖 NULL / '' / 坏 JSON。
UPDATE documents
   SET metadata = json_set(
         CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,
         '$.tier', COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.tier'), 'M2'),
         '$.mode', COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.mode'), 'normal'),
         '$.valid_from', COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.valid_from'), created_at),
         '$.heat', COALESCE(json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.heat'), 0.2))
 WHERE json_extract(CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END,'$.tier') IS NULL;
```

工具：`code/tools/migrate_memory_meta.py`（`--dry-run` 可先看条数；幂等，实测真库 25 行一次迁移完、二次 0 改动）。

索引：P0 不建（当前 25 行，全表扫 <1ms）；P1 若 M2 >2000 行，再建生成列 + 索引（`ADD COLUMN tier TEXT GENERATED ALWAYS AS (json_extract(metadata,'$.tier')) STORED`），属后台可选项，不改变插件接口。

#### 3.2.3 呈现与时间归一（修正 P1-4）

存储永远是绝对时间（UTC）+ reference_time + valid_at/invalid_at + ingested_at + 原始文本；**渲染时**才按宿主本地时区归一。相对词（「昨天」「上周」）**绝不落库**：抽取阶段按 reference_time 把相对词解析成绝对时间（Graphiti 的 <REFERENCE_TIME> 做法），渲染阶段再生成相对词。

~~~
渲染规则（按优先级）
1) tier=M2 且为陈述句 -> episode 行：
   [12-16 15:23] 她在小屋桌边翻日记，把想写的句子排好顺序。
2) tier=M1 -> 承诺行：
   [钉住 12-16] 她答应过：晚上会留一盏灯。
3) 原始对话摘录（仅当显式检索命中且需要原话）：
   [12-16 13:53] 你说：介绍一下自己 / 她说：唔…刚在睡
~~~

时间归一（纯函数，可单测）：

~~~
rel(ts, now):
  同一天     -> "今天 HH:MM"
  前一天     -> "昨天 HH:MM"
  2..6 天    -> "N 天前"
  7..29 天   -> "N 周前"
  >=30 天    -> "YYYY-MM-DD"
  未来时间   -> "（时间异常）"
~~~

时区取**宿主本地时区**（`Intl.DateTimeFormat().resolvedOptions().timeZone`，当前机器为 Asia/Shanghai；不得硬编码），注入时带出 now 的 ISO 与星期，避免模型自己推算。

**不注入聊天体原文**：v2 遗留的「我：… 她：…」会让她把历史当「剧本」而不是「经历」；只有显式检索命中时才用对话摘录格式。

#### 3.2.4 召回与预算

- **触发与去重**：pre-step 用最后一条**用户**文本做 query（现状 `lastUserText` 已过滤插件注入的 volatile，index.js:73-87）。**远端优先、本地兜底**：鱼脑 `/api/prompt-fragment` 返回的 `memory_refs` 非空时直接用 `renderRecall(memory_refs)`；为空才走插件本地召回（现状两路都会注入，重复）。
- **主路径是鱼脑已有的 hybrid 召回，不是我方新造**：[事实] `runtime/fish_runtime/lifekernel/memory_recall.py` 已有 `recall(query, limit, mode)`，mode 取 `fts|substring|hybrid`，并在 `_apply_recency_importance` 里把「多久以前×多重要」乘进分数（:249-315）；CJK 场景另有子串兜底。插件 `readMemoryContext` 只做「最近 N 条摘要」，**不承担语义召回**——设计上明确分工：语义召回在鱼脑，插件只负责注入与兜底。
- **插件兜底检索（实测约束下）**：`SELECT doc_id,text,metadata,created_at FROM documents WHERE (text LIKE '%'||?||'%') AND json_extract(metadata,'$.status')='active' LIMIT ?`。理由：[事实] 实测 `livingmemory_memories_fts` 仅 15 行（documents 25 行），`MATCH '醒'` 与 `MATCH '我醒了'` 均返回 0 —— 该 FTS 表未与写入同步，且 unicode61 对中文按连续字处理；插件兜底宁可慢一点也不能召回为空。
- **渲染必须带时间**：[事实] 现状 `renderRecall` 只渲染 `- <text>`（section.js:115），而摘要渲染 `renderMemoryContext` 已带 `[createdAt]`（memory.js:112-126）——两处不一致。本设计要求 `renderRecall` 也输出 `[MM-DD HH:MM] 文本`，并由 LongMemEval 的证据支撑（检索项按时间排序、时间感知对 temporal 题 +6.8~11.3%）。
- **P1 加速（可选）**：新建 `memory_fts_v2 USING fts5(content, doc_id UNINDEXED, tokenize='trigram')`（SQLite 3.34+ 支持 trigram；本机 3.53.4 可建），由鱼脑写入时同步；加**一致性断言**：fts 行数/documents 行数 ∈ [0.99, 1.01] 且抽样 10 条能 MATCH 命中，否则重建并告警；插件侧带开关，校验失败自动回退 `LIKE`。
- **P2**：向量召回（bge-small-zh-v1.5，512 维/512 token/约 24M 参数；P2 再上 bge-m3 + reranker），属后台，插件接口不变。

- 三层硬限：**条数 ≤5**（修正现状 8 条）、**总字符 ≤600**、**token 估算 ≤450**（中文按 chars/2 粗估）。
- heat 公式（MemoryOS 式，τ=24h）：`heat = 0.5*visits + 0.3*interactions + 0.2*exp(-ageHours/24)`，每次召回 visits+1 并写 last_access；低于 0.1 且超过 180 天的条目转冷存档。
- 混合排序：`score = 0.5×相关 + 0.3×重要度 + 0.2×新鲜度`；相关 = 子串命中（命中位置越靠前越高；P1 可换 FTS rank/向量），重要度取 `metadata.importance`，新鲜度 = `exp(-ageDays/30)`。
- 去重：同 text hash 或相似度 >0.9 只留一条；与 `memory_refs` 重复的按 doc_id 去重。
- 无结果就是无结果：不编「她想起…」。

#### 3.2.5 来源归属与隔离矩阵（修正 P1-8）

| 来源 | 进 M2 事件 | 可派生 M1 承诺 | 可用于主动消息 | 备注 |
| --- | --- | --- | --- | --- |
| text（打字） | 是 | 是（需确认） | 是 | 主路径 |
| voice / video | 是 | 是（需确认） | 是 | 与 text 同等，不降级 |
| proactive（她主动说） | 是，标 source=proactive | **否** | 否 | 独白不是承诺，也不喂回主动性（防自激） |
| rational 模式 | 是，标 mode=rational | **否** | 否 | 任务语言不等于态度 |

「需确认」定义：会改变 M1 的候选，插件必须在当轮回复里显式询问，用户下一轮明确同意才写入；否则只落 M2。

#### 3.2.6 容量、淘汰与回滚

- M1 容量：≤30 条；超限需人工 retire（不自动淘汰承诺）。
- M2 容量：≤5000 条；超出按 heat x 时间淘汰到冷存储（不删除，转 archived 表）。
- 回滚：消息编辑/删除时，按 source_episode_ids 找派生记忆，写 valid_to = 该消息时间并追加撤销事件；不物理删除。
- 导出：/__lysmor-companion/memory/export?format=jsonl（只读、需令牌），用于对账。

### 3.3 上下文装配

#### 3.3.1 预算表（修正 P1-3）

| 层 | 内容 | 预算（字符） | 超限处理 |
| --- | --- | --- | --- |
| L1 稳定前缀 | 人格卡 + 契约（+ 理智追加段） | 普通 ≤1400（实测 1307）；理智 ≤1900 | 按段裁剪：来处 → 信念 → 性格 → 锚点（身份与契约不裁） |
| L2 尾部 | now 锚 + 居所行 + 快照 + 生命摘要 + 记忆 ≤5 | ≤1200（渲染后总长，硬门限） | 记忆先减条数 → 记忆截断 → 生命摘要只留 3 项 → 丢弃整段 volatile |
| L2 单条 | 任一 volatile 段 | 输入上限 ≤1500（沿用现状 src/index.js:344）；渲染前仍受 1200 总预算裁剪——1500 是「单段不得更长」的护栏，不是允许超过 1200 | 截断并注明「摘要过长已截断」 |
| 工具返回 | 按需 | 不限（不进前缀） | 由工具自身分页 |

裁剪顺序的判据：**越接近「她是谁」的越不可裁，越接近「此刻数值」的越先裁**。

#### 3.3.2 装配时序

~~~
会话创建
  systemPrompt.section(order 120) -> L1（冻结，compaction 才重取）
每步推理前
  agent/pre-step
    1. next() 拿 decision（不修改下游消息）
    2. now 锚（必加，失败则用本机时钟）
    3. 居所行（有则加，缺失跳过）
    4. 快照/生命摘要（800ms 预算内取，超时用 stale cache）
    5. 记忆召回（≤5 条，600 字符）
    6. 指纹去重（同文本不重复追加）
    7. decision.messages.push({ id: 'lysmor-volatile-<turn>', role:'user', source:{kind:'plugin:...'} })
每轮结束
  agent/turn-stopping -> outbox 写入 -> 异步投递
~~~

为什么要 next() 之后再改：agent/pre-step 的返回值是权威决策，包装 next() 才能保留下游消息与 startsRequestSeries 语义（宿主文档 agent-lifecycle.md:88）。

#### 3.3.3 L1.5 居所状态（修正 P1-9）

她「在哪」既不是人格也不是记忆，是**空间事实**。新增一个只读状态源：

~~~
来源优先级（R13 修正：真实路径与字段如下，实测 2026-12-16）：
  1. houseviz 状态文件 data/state/house-state.json：
     { clock, window, her:{ room, room_name, activity, since, asleep, nap }, env:{ lamp, tv, video }, mood:{…} }
  2. 不可达 -> 不注入（不猜）
渲染（一行，进 volatile）：
  她在自己的房间，正在画画，房间灯亮着。
映射：room_name ?? room → 房间名；activity → 正在…；env.lamp → 灯亮/灯灭；her.asleep → 睡着（此时不注入活动）。floor 字段不存在，不得渲染「卧室层」。
预算：≤60 字符。
~~~

不进 L1 的理由：位置会变，放前缀会击穿缓存；不进记忆的理由：位置是状态不是经历，经历由 consolidate 另行生成。

#### 3.3.4 失败与熔断（修正 P0-4）

~~~
per-step 预算：800ms（Promise.race 包住 fragment + recall）
冷启动例外：无任何 stale cache 的首次取数放宽到 1500ms（只此一次，不进入后续超时策略）
熔断键：baseUrl 维度
  触发：连续 2 次失败 或 30s 窗口失败率 > 50%
  冷却：60s（期间直接用 stale cache，不发请求）
  half-open：冷却结束后放 1 个探针请求，成功则恢复
stale cache：
  文件 data/cache/fragment.json、recall.json
  结构 { at, payload }
  使用条件：实时取数失败或熔断中；渲染时标注「缓存于 HH:MM」
  过期：>24h 的 stale cache 不再使用（防止「她的状态是昨天的」）
~~~

降级后的注入文本示例：『（此刻状态不可读，最近一次成功取数 13:02）』——诚实，不编造。

#### 3.3.5 生命/情绪状态 → 表达的映射（去数值）

来源：`/api/prompt-fragment`（`mood`、`activity`、`now`、`format`）与 `life_state` 数值（只读）。原则：**状态只改语气，不进事实**；数值与情绪名不进入提示词。

注入（L2 内，≤120 字符，两行以内）：

```
【此刻】语气偏软、慢、想靠近（仅影响语气，不复述）
【身体】身上松下来了，嗓子有点干（仅影响语气，不复述）
```

| 状态输入（内部） | 渲染（给模型） | 风格参数（内部） |
| --- | --- | --- |
| 情绪层级 / PAD | 只给 2–4 个语气词（软/欢/安静/专注）；不给 PAD 数值、不给情绪名 | 语速系数 0.9–1.1、句长偏好、颜文字 0–2 |
| 能量 / 精力 | 「精神一般」或省略 | 句长、主动度 |
| 饥饿 / 口渴 / 疲倦 | 一句身体感受（不带数字） | 语气偏软/偏懒 |
| 活动（此刻在做什么） | 一行「正在…」 | 被问到时可说出来 |

- **不得注入**：激素名与数值、PAD 三值、情绪层级原词、时间戳。理由：模型会复述数值。本设计把这条从「提示词约束」升级为**渲染层保证**——数值根本不进文本（约束靠提示词会被长对话稀释）。
- **刷新**：每步取，受 §3.3.4 的 800ms 预算与 30s 缓存约束；同一会话内按文本指纹去重，不重复追加。
- **不可读时**：注入一行「（此刻状态不可读，不要虚构情绪、身体感受或日程）」，**不用**技术细节（HTTP 码、端口、服务名）。
- **与 Live2D 联动**：同一份状态在同一响应里派生「表情基线」（§3.5.4 的映射表），优先级低于显式 `lysmor_live2d` 命令：状态决定「默认表情」，命令决定「此刻动作」。
- **与记忆的关系**：状态本身**不写记忆**（状态不是经历）；但每轮的 `mood_snapshot` 随 TurnRecord 记账（现网 metadata 已有该键），供 consolidate 生成「那天她情绪如何」的经历条目。

### 3.4 实时语音 / 视频通话

#### 3.4.1 通话状态机（与宿主 turn 对齐）

[事实] 现网客户端已有 `HER_UI.callPhase`：`idle | listening | thinking | speaking`（client.js:1617、1665、2220、2327、2373），本地 VAD 在 `listening` 内运行。本设计**沿用这四个名字**，只新增 `connecting` 与 `degraded`；排队用内部计数 `queueDepth` 表达，不新增可见状态。

```
        +------------------- call.end -------------------+
        v                                               |
  idle --call.start--> connecting --ready--> listening  |
                            |                  |        |
                            |            端点判定完成    |
                            |                  v        |
                            |              thinking    |
                            |           (提交并等回复)   |
                            |                  |        |
                            |           首个音频分块    |
                            |                  v        |
                            |              speaking ----+
                            |                  |
                            +--- 失败 --> degraded（文字模式）
```

| 设计状态 | 现网 callPhase | 进入条件 | 退出 |
| --- | --- | --- | --- |
| connecting | （新增，界面沿用 idle） | 点击语音/视频通话并取得 lease | ready → listening；失败 → degraded |
| listening | listening | VAD 运行中 | 端点判定完成 → thinking；call.end → idle |
| thinking | thinking | 转写已提交、等首个可见文本 | 首个音频分块 → speaking；30s 超时 → listening |
| speaking | speaking | 首个音频分块开始播放 | 播完 → listening；真打断 → thinking（新转写入队）或 listening |
| degraded | （新增） | 挂载/权限/AEC 不可用 | 用户关闭或重试成功后回 connecting |
| （队列） | 无 | `queueDepth>0`：思考/朗读期间的新转写 | 前一轮结束后自动弹出为下一轮用户输入 |

状态与宿主 turn 的耦合点只有两个：**thinking**（把转写投成一次用户输入）与 **speaking**（等 turn 的第一段可见文本）。其余状态完全在插件与客户端内。

失败出口：
- connecting 失败（无麦克风/无权限/AudioContext 不可用）→ degraded，显示原因，不重试。
- thinking 超时（30s 无可见文本）→ 提示「她没回」，回 listening。
- speaking 期间 TTS 全失败 → 降级为文字 + 提示，继续 listening。
- **挂起不是独立状态**：`pause` 期间仍显示 speaking（口型与音量指示按挂起态渲染）；2s 内恢复 = 同一 speaking 继续；2s 后提交打断才离开 speaking。

#### 3.4.2 传输选型（修正 P1-2）

现状 [事实]：上行是 HTTP（录音整段 → wav → POST 识别）；下行是 SSE（/voice/stream 流式合成）+ 客户端轮询队列。

| 方案 | 双工 | 延迟 | 背压 | 部署 | 适用 |
| --- | --- | --- | --- | --- | --- |
| HTTP 逐句（现状） | 半双工 | 每句一个 RTT | 天然（一问一答） | 最简单 | P0 |
| WS 单连接 | 全双工 | 低 | 需自管 | 中 | 引入流式 ASR / 连续上行 |
| WebRTC | 全双工 | 最低 | 内建 | 高（信令/ICE） | 跨设备、需要原生 AEC |

**结论**：
- **P0（Tier B，半双工回合）保持 HTTP 上行 + SSE 下行 + POST /voice/cancel {gen}**。判据：此模式下用户只在「她说完/被打断」后开口，音频与控制不需要同一通道排序；打断由客户端本地 VAD 决定，服务端只需按 gen 丢弃待发分块。必须诚实标注：这不是全双工，「她一直在听」在 P0 不成立。
- **升级 WS 的触发条件**：ASR 供应商提供 partial 结果 API 且实测 partial 首字 <300ms（Tier A）；R13 核实：MiMo 官方 API 已有 stream=true 与 SSE delta.content 增量字段，但文档未定义增量是「临时 partial 可被修正」还是「稳定前向增量」，也无任何首字延迟数值——所以必须先写探针实测语义与延迟，不能按「partial 会被自动替换」设计 UI；或需要连续上行音频（全双工）。届时应把音频帧、partial/final 转写、播放控制收进**一条 WS**，否则交互事件跨通道无法排序——这正是 SSE + 轮询的结构性缺陷，不在 P0 修是因为收益只在 Tier A 兑现。
- **WebRTC 触发条件**：跨设备（手机当麦克风/电脑当音箱）或需要浏览器原生 AEC 参考信号。依据：OpenAI Realtime 文档建议浏览器/移动端用 WebRTC、服务端之间用 WS；WebRTC 带来 STUN/TURN/SDP 与重连复杂度，本地同机通话不需要。

#### 3.4.3 延迟预算（修正 P1-1）

Tier B（现状：整段上传 ASR + 流式 TTS）：

> [推断] 下表除「封装+上传」按 100KB/局域网量级估算外，其余均为工程估算，**不是实测**；必须由 §3.7.7 的埋点（endpoint_wait / asr_rtt / tts_first_chunk / time_to_first_audio）校准后回填 p50/p90。

| 环节 | p50 | p90 | 手段 |
| --- | --- | --- | --- |
| 端点判定 | 700ms | 900ms | 本地 RMS，静音 0.6–0.8s |
| 封装+上传 | 120ms | 250ms | 16k 单声道，3s 音频约 100KB |
| ASR 往返 | 500ms | 900ms | 非流式，整段一次 |
| LLM 首 token | 800ms | 1500ms | 前缀命中缓存 |
| TTS 首块 | 300ms | 600ms | SSE，首句先合成 |
| 播放启动 | 20ms | 50ms | AudioContext 排程 |
| **合计** | **≈2.44s** | **≈4.2s** | |

→ Tier B 目标：**p50 ≤2.5s，p90 ≤4.2s**（R13 修正：原写 p90 ≤4.0s，但表中 p90 逐项相加为 900+250+900+1500+600+50 = 4200ms，目标必须不低于分项和，否则自相矛盾）。这是诚实的数字，不是 1.5s。

Tier A（解锁条件：流式 ASR partial + partial 首字 <300ms）：

| 环节 | p50 | 说明 |
| --- | --- | --- |
| 端点判定 | 400ms | 有 partial 时可更激进 |
| ASR 尾包 | 200ms | 最后一个 final 到整句 |
| LLM 首 token | 500ms | 短上下文 + 缓存命中 |
| TTS 首块 | 300ms | 同 Tier B |
| 播放启动 | 20ms | |
| **合计** | **≈1.42s** | |

→ Tier A 目标：**p50 ≤1.5s**。**不承诺 Tier B 达到 1.5s**，因为串行相加与实际链路都不支持。

Tier A 的现实前提：[事实] MiMo ASR 文档同时给出「非流式调用」与「流式调用」两节（mimo.mi.com Speech-Recognition.md，本轮抓取），说明供应商侧存在流式入口；但 [未实测] 是否返回 incremental partial、首字延迟是否 <300ms 尚无数据。因此 Tier A 是**有条件目标**，达标前对外只承诺 Tier B。

可选优化（P1，不改变 tier 目标）：首块 >700ms 时先播一个 0.4s 的「嗯」垫音，垫音标 source=filler，不进记忆、不打断、可被真实音频替换。收益是感知延迟，代价是多一次 TTS 调用。

#### 3.4.4 端点判定（Tier B 的替代判据，修正 A3 的一半）

没有 partial 时，「静音 + STT finalized」双计时器不成立。Tier B 用三段判据：

1. **静音计时（统一为 600ms）**：连续 600ms RMS 低于阈值（自适应：阈值 = 环境噪声均值 ×1.8，下限 0.008）→ 判结束。可配区间 500–900ms；下限取 LiveKit min_delay 0.5s，默认 600ms 与 §3.4.3 的 700ms 端点预算一致（R13 修正：原文同时出现 0.6–0.8s 与 0.5s 两个值）。
2. **最长句限制**：单句 >15s 强制切断并提交（避免一口气说完 30s 才响应）。
3. **强制提交**：保持「发送」手势（空格/按钮）可立即提交，用于嘈杂环境。

默认参数（对照来源）：VAD 判定：start_secs=0.2、stop_secs=0.2、confidence=0.7、min_volume=0.6（Pipecat vad_analyzer 默认值）；端点静音 600ms（下限取 LiveKit min_delay 0.5s / OpenAI server_vad silence_duration_ms 500，本项目默认 600ms）→ 最大等待 3.0s 强制提交（LiveKit max_delay 3.0s / OpenAI 语义型可到更久）。为保留句首（ASR 首字常被吞）录制时保留 300ms 预卷（OpenAI prefix_padding_ms 300）。min_utterance=0.3s；max_utterance=15s。

**转写超时**（LiveKit transcription_timeout 思想）：VAD 已判停说但 ASR 在 5s 内没有 final → 发一次「没听清，再说一次」提示并回到 listening，不无限等、不提交空 turn。

Tier A 时追加：STT finalized 与静音计时取**先到者**，且 finalized 后再等 150ms 防截断。

#### 3.4.5 打断：三层，各自有界（修正 A7）

| 层 | 动作 | 延迟 | 失败后果 | 是否必需 |
| --- | --- | --- | --- | --- |
| L1 客户端 | 首个有声帧立即 duck（音量降 0、播放位置冻结）；连续有声 ≥500ms → 挂起（停播但**不清队列**，起 2s 计时）；2s 后仍有语音 → 提交打断：清队列 + gen++；2s 内静音 → 从暂停点恢复 | ≤1 个分块 | 只 duck 不停：她继续说完（可接受） | 必需 |
| L2 服务端 | 队列项带 gen；客户端上报 gen，服务端丢弃旧 gen 的待发分块；提供 POST /voice/cancel {gen} | <1 个 RTT（本地） | 旧分块到达即丢（客户端兜底） | 必需 |
| L3 宿主 turn | ctx.agents.get(sid)?.cancel({kind:'user'},{keepInbox:true})（[事实] R13 取证：Agent 暴露 cancel(cause, options)，keepInbox 保留待处理工作，dsh-agent/src/runtime-types.ts:205-213；sessionController.cancel 走同一路径，dsh-api-session-controller/commands.ts:550-567；插件侧可通过 inject:['agents'] 或 ctx.get('agents') 取得） | 100–500ms | 旧 turn 继续，稍后仍会出现一条完整回复 | 需要 agents 能力（缺失则退化为 L1/L2） |

门限与恢复（参数取自 LiveKit agents voice/turn.py：min_duration 0.5s / min_words 0 / false_interruption_timeout 2.0s / resume_false_interruption / backchannel_boundary 1.0s；aec_warmup_duration 3.0s）：
- **三段式**：① 首个有声帧立即 duck（音量 0、冻结播放位置、保留队列）；② **连续有声 ≥500ms 且（Tier A 下）≥1 个词** → 进入「挂起」：停播、不清队列、起 2.0s 计时；③ 2.0s 内用户仍在说 → **提交打断**（清队列 + gen++ + 把转写排入下一轮）；2.0s 内静音 → **恢复**（从冻结位置续播，音量 200ms 线性恢复）。
- **硬取消**：用户点按/按键（pointerdown/keydown）视为显式取消，直接清队列，不等 2.0s，也不恢复。
- backchannel（「嗯」「对」「好」）：Tier A 用句首/句尾各 1.0s 窗口的文本白名单抑制；**Tier B 无 partial，只能按时长 <400ms 且单音节能量包络**做启发式，命中则只 duck 不打断。这条限制必须写进产品说明，不能假装做到。
- **AEC 热身**：通话开始（或恢复采音）后 3.0s 内默认不判打断，防 AEC 尚未收敛时被自身回声打断（LiveKit aec_warmup_duration 默认 3.0s；MDN 明确 echoCancellation 是 best-effort 约束，不能当保证）。
- **截断语义**：真打断时记录 playback_ms（用户实际听到的毫秒），写入账本 `assistant_played_ms`，并在该助手消息旁标注「（被打断，只念到此处）」。不删该条消息、不伪造；截断只影响「她念到哪」，不影响上下文事实。
- 打断后最多再听到**一个**正在播的分块（浏览器解码缓冲决定，无法更小）。

**挂起/恢复的实现（WebAudio）**：朗读使用**专用** AudioContext（现状 SPEECH 自建 ctx）。挂起 = `ctx.suspend()`——规范定义 suspend 时 currentTime 停止推进，已排程的 source 与时间线一起冻结，`resume()` 后从原位置继续，无需重建 source、也不丢已解码缓冲 [事实: MDN AudioContext.suspend/resume]。**禁止**用 `source.stop()+重建` 实现暂停：`AudioBufferSourceNode` 是一次性节点，stop 后不可 resume，重建会丢失跨块时间线对齐。硬取消仍沿用现有 `stop()`（gen++ / abort fetch / 全部 source.stop(0) / 清队列）。

L3 的取舍（写清楚）：不做 turn 取消时，被打断的回复仍会作为一条完整助手消息出现。设计选择是**保留它**（事实完整性），但客户端不再自动朗读这条消息；界面可在该消息旁标注「（被打断，未念完）」。不伪造删除。

#### 3.4.6 并发：与 DSH turn、草稿、抢占（修正 P1-7）

| 情形 | 规则 |
| --- | --- |
| 她在生成中，用户又说一句 | 不并行：转写排入宿主队列，作为下一个用户输入；当前 turn 继续（除非触发打断 L3） |
| 她在朗读中，用户开口 | 走 §3.4.5；若判真打断，停播 + 清队列 + 排入下一轮 |
| 输入框已有草稿 | **追加**，不覆盖：草稿非空时以换行 + 转写文本插入，光标置末尾；不自动发送 |
| 转写为空/失败 | 不提交空消息；提示「没听清」，保持 listening |
| 同一 sid 已有通话 | 拒绝第二路（409），按钮置灰 |
| 另一 sid 正在通话 | 同上（全局 lease） |
| 通话中切换会话 | 通话随 sid 走：切到非通话会话不显示通话条；回到通话会话恢复 |

#### 3.4.7 视频对话（定义，修正 P1-6）

「视频对话」= **看得见她 + 听得见她 + 她能看你一眼**，不做持续视频通道。

- 画面：Live2D 全舞台 + 字幕条 + 音量指示；可选摄像头小窗（本地预览，默认关）。
- 上行：只有「看一眼」动作触发。单帧，最长边 768px，JPEG q0.8，作为 DSH attachment 入库，并注入一条 user 角色消息，source kind = plugin:vision，内容为「（她把镜头转向你）」。这条消息 **不写记忆为「用户说」**，只作为一个 attach 事件记录。
- 频率：1 帧 / 2s，单次通话 ≤30 帧；通话结束自动关闭采集。
- 隐私：采集期间窗口常显红点；不后台采集；帧文件保留 7 天后自动删除；可在设置里一键清空。
- 失败：无摄像头/被占用 → 按钮不可用并说明；附件入库失败 → 只提示，不重试。

#### 3.4.8 AEC 与半双工（补充具体门限）

- 采音必须带 echoCancellation / noiseSuppression / autoGainControl（现状已是，client.js:2360）。
- getUserMedia 的 AEC 在同机扬声器 + 同设备麦克风时通常够用；**不够用**的三种情况：外接大音量音箱、蓝牙设备、播放与采集不是同一设备。这三种情况无法从 API 判断，只能靠行为检测。
- 半双工门控：从**首个播放分块**开始到**最后一个分块结束后 250ms**，VAD 阈值上调 6dB（或至少 0.02 RMS）；期间需连续 500ms 超阈值才允许打断。这样既防自激，又保留「她能被打断」。
- 自激检测（可选 P2）：若 1s 内触发打断 ≥3 次，判定为自激，自动进入 10s 严格半双工（完全闭麦）。

#### 3.4.9 降级矩阵

见 §3.7.4（统一一页表）。

#### 3.4.10 多模态：用户发图与「看一眼」

[事实] DSH 的 user 消息结构是 `{role:'user', content: ContentBlock[], source: MessageSource}`，图片块是 `{type:'image', attachment: ImageAttachmentRef}`（只存 attachmentId/mediaType/bytes/宽高，不存路径或 base64）；图片必须先入库：`ctx.attachments.saveImage({data, mediaType, name})`，或对浏览器提交的内容用 `admitPromptContent`（dsh-llm/src/message.ts:163-189、dsh-attachment/src/index.ts:116-190）。

两条入口、两种 source：
1. **用户自己发的图**：走宿主原生路径（composer 附件），`source.kind='user'`——本来就是他发的，不需要插件注入。
2. **视频通话「看一眼」**：截一帧（最长边 768px、JPEG q0.8）→ `saveImage` → 构造一条 user 消息，content 为 `[{type:'text',text:'（他把镜头转向你）'},{type:'image',attachment:ref}]`，`source:{kind:'plugin:dsh-lysmor-companion/look', form:'notice', summary:'看了一眼'}`。

```js
const ref = await ctx.attachments.saveImage({ data: jpegBytes, mediaType: 'image/jpeg', name: 'camera-1f' })
decision.messages.push({
  id: 'lysmor-look-' + seq, role: 'user',
  source: { kind: 'plugin:dsh-lysmor-companion/look', form: 'notice', summary: '看了一眼' },
  content: [
    { type: 'text', text: '[图片] 阿澈把镜头对准了你。' },
    { type: 'image', attachment: ref },
  ],
})
```

- **为什么不写为用户发言**：[事实] DSH 客户端按 source.kind 分流——不等于 user 的走 context 分支（waking 触发则走 turn-trigger），等于 user 的才是人类气泡（dsh-client-ui-chat/src/client/conversation-nodes/message.ts:96-157）。R13 修正：不是「所有非 user 都是折叠 context 行」。插件现有的 volatile 已用 `plugin:` 前缀（index.js:356），写回时也按 `srcKind.indexOf('plugin:')===0` 过滤（index.js:643），因此「看一眼」不会污染「阿澈说过什么」。
- **UI 事实（必须诚实写清）**：折叠态只显示 producer label / summary，**连正文都不显示**；展开后 text 块用 pre 渲染，非 text 块（含图片）落进 JSON 块，**不显示缩略图**（ContextInjectionRow.tsx:31-52、ContextBody.tsx:43-55/141-161）。所以「看一眼」的反馈放在**通话窗口自己的预览区**，不在聊天流里期待缩略图；聊天流只留一行「（他给你看了一张图）」。
- **不朗读占位文本**：只朗读她的回复（按 source 过滤后再进 TTS）。
- **并发**：当前有 turn 在生成/朗读时，帧进 `queueDepth`（最多 1 帧，新帧覆盖旧帧），当前轮结束后作为下一轮输入提交；不打断朗读。显式打断按 §3.4.5。
- **保留与成本（DSH 硬事实）**：[事实] 附件**永不自动删除**（dsh-attachment README「Attachments are never deleted」）；图片数量超限时 `compaction-image-offload` 会把最旧的图**不可逆**换成占位文本（默认上限 50 张/请求）。因此：单帧入库前先缩到 512–768 / <200KB；同画面按 hash 去重；每轮最多 1 帧；不需要留档时**不要 saveImage**，只走一行 caption 文本（SillyTavern 的纯文本降级法）。
- **失败**：无摄像头/被占用 → 按钮禁用并说明；入库失败 → 提示、不重试、不伪造；模型不支持图像 → Host 会报 `MODEL_DOES_NOT_SUPPORT_IMAGES`，此时降级为 caption 文本并如实说明。
### 3.5 形象（Live2D）

#### 3.5.1 指令协议（现状 + 补齐字段）

[事实] 现有 `lysmor_live2d` 五类 op（live2d.js:137-175）：`action`（语义动作，接受中文）、`motion`（指定 motion 组与下标）、`params`（直写任意 Cubism 参数，可带 durationMs/easing/hold）、`look`（视线/头部，x/y ∈ -1..1 或 follow）、`reset`。`op=list` 返回动作表、motion 组、参数全表（含中文名与范围）；参数范围来自客户端加载模型后的上报（index.js 的 `live2dParamsWithRange` / `paramsHaveRange`）。

指令对象（插件与客户端共用的补全版）：

```
Live2DCommand = {
  op: 'action' | 'motion' | 'params' | 'look' | 'reset',
  action?: string,            // 中文或 id；别名表 BY_KEY
  motionGroup?: string, motionIndex?: number, priority?: number,
  params?: { [ParamName: string]: number },
  durationMs?: number,        // 默认 300，范围 80..2000
  easing?: 'linear'|'easeIn'|'easeOut'|'easeInOut'|'step',
  hold?: boolean,             // 常驻覆盖，直到 reset 或新 hold
  look?: { x?: number, y?: number, follow?: boolean },
  ttlMs?: number              // 默认 8000
}
```

#### 3.5.2 参数白名单与范围校验

- 白名单 = 模型 cdi3 的 `Parameters` 全量（`op=list` 可查），**不维护手写清单**：换模型时白名单自动跟随；未知参数返回 `{ok:false, code:'unknown-param', candidates:[最相近 5 个]}`。
- 范围：`value = clamp(value, min, max)`，`min/max` 取模型定义（未上报时用 Cubism 常见 -1..1 或 -30..30）；越界不失败、**clamp 并回执 `clamped:true`**（一次越界不该让整条命令作废）。
- 保留参数（**朗读口型**）：`ParamMouthOpenY` / `ParamMouthForm` 在 TTS 播放期间由口型驱动接管，`params` 写入被拒并返回 `{ok:false, code:'reserved-by-tts'}`；播放结束自动交还。理由：口型与音频不同步会被一眼看出假。
- 频率护栏：同一参数 200ms 内多次写入只保留最后一个（last-write-wins）；单条命令 params 数量 ≤24；`hold` 覆盖总数 ≤8，超出按最早释放。

**运行期事实与由此产生的护栏**：[事实] 本机运行时（pixi-live2d-display 0.4.0）每帧顺序是 `motionManager.update → saveParameters → expression → eyeBlink（仅当 motion 未移动时）→ updateFocus（眼球，add）→ updateNaturalMovements（呼吸，add）→ physics → pose → beforeModelUpdate → coreModel.update() → loadParameters`（R13 修正：原文漏了开头的 motionManager.update 与结尾的 loadParameters）；插件现有的参数写入挂在 `beforeModelUpdate`，**优先级最高，会压掉眨眼、呼吸与物理**。因此：
- 写 `ParamEyeLOpen/ROpen` 等于冻结眨眼——只在「困/闭眼」状态接管，其余状态写 1.0 交还，或显式停眨眼（ChatDollKit 的做法：非中性表情时 `blinker.StopBlink()`）。
- `ParamBreath`、`ParamHair*`、物理驱动参数**禁止写**（hook 在 physics 之后，写了就是压掉物理）。
- `ParamBodyAngleX/Y/Z` 范围是 -10..10（不是 -30..30）；角度参数统一 ±30。
- repeat 类参数越界会被 SDK **环绕**而不是停在上限（`isRepeat ? wrap : clamp`）——所以必须用模型上报的 min/max 自夹，不能只靠 SDK。
- 限速与驻留：同一参数两次写入间隔 ≥120ms；连续状态目标变化 <0.05（角度 <2°）不下发；持续状态只用单调 easing（linear/easeIn/easeOut/easeInOut），**禁用 step**（step 会跳）。


#### 3.5.3 优先级仲裁

| 层 | 内容 | 优先级 | 说明 |
| --- | --- | --- | --- |
| L0 运行时 | 呼吸、眨眼、物理 | 最低 | Cubism 每帧自动更新，LLM 不能关 |
| L1 状态基线 | 情绪/生命 → 表情目标值（§3.3.5） | 低 | 无更高层覆盖时生效，随状态刷新 |
| L2 LLM 命令 | `params`/`look`/`action` | 中 | TTL 8s，到期回收 |
| L3 常驻覆盖 | `hold:true` | 高 | 直到 reset 或新 hold |
| L4 用户直接操作 | 弹窗菜单/拖拽窗口 | 最高 | 用户优先，LLM 不抢占 |

同层内按时间戳后写优先。冲突示例：`hold` 住 `ParamAngleX=15` 时来一条 `look.follow=true` → `look` 生效并清除该 hold（避免定格），回执 `preempted:['hold']`。

#### 3.5.4 情绪 → 参数映射表（状态基线）

[事实] 本机模型的 `model3.json` **没有 Expressions**（`FileReferences.Expressions=null`），因此不能像 airi / Open-LLM-VTuber 那样播 exp3 表情文件，**只能做参数映射**；cdi3 报告 247 个参数，含标准 Angle/Eye/Brow/Mouth/BodyAngle/Breath，但没有 `ParamEyeLSmile/RSmile`，也没有精确的 `ParamCheek`（只有 `ParamCheekNN`）。[事实] 标准参数范围（Live2D 官方表）：`ParamAngleX/Y/Z` -30..30、`ParamEyeLOpen/ROpen` 0..1、`ParamEyeBallX/Y` -1..1、`ParamBrowLY/RY/LAngle/RAngle` -1..1、`ParamMouthForm` -1..1、`ParamMouthOpenY` 0..1、`ParamBodyAngleX/Y/Z` -10..10、`ParamBreath` 0..1（docs.live2d.com 标准参数表）。

每行是一次「过渡到目标值」；数值是 [推断] 的工程取值（未逐项真机标定），角度已按 ±30 夹过：

| 状态 | ParamAngleX/Y/Z | ParamEyeOpen | ParamEyeBallX/Y | ParamBrowLY/RY | ParamBrowLAngle/RAngle | ParamMouthForm | ParamMouthOpenY | 过渡 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 平静 | 0 / 0 / 0 | 1.0 | 0 / 0 | 0 | 0 | 0 | 0 | 800ms |
| 开心 | +6 / -4 / +3 | 0.72 | 0 / 0 | +0.2 | 0 | +0.9 | 0 | 600ms |
| 害羞 | -12 / +6 / -8 | 0.85 | -0.5 / 0 | -0.2 | 0 | +0.42 | 0 | 700ms |
| 困 | -4 / -6 / +4 | 0.35 | 0 / -0.2 | -0.2 | 0 | 0 | +0.15 | 1200ms |
| 难过 | -3 / -9 / -2 | 0.8 | 0 / -0.3 | -0.5 | -0.4 | -0.85 | 0 | 900ms |
| 专注 | 0 / -3 / 0 | 0.75 | 0 / -0.3 | -0.3 | -0.5 | -0.2 | 0 | 600ms |

- **与仓库现有 PRESETS 对齐**：`src/live2d.js` 的 `smile` 用 `ParamMouthForm=0.9 / ParamEyeLOpen=0.72`，`shy` 用 `ParamAngleX=-12 / ParamAngleZ=-8 / ParamMouthForm=0.42`——上表与之一致，避免「状态基线」和「语义动作」两套数值互相打架。
- **一处需要真机核对**：仓库 `sad` 预设用 `ParamAngleY=+9`，但官方 +30 是**抬头**方向；上表按语义取 `-9`（低头）。开工前用 `op=params` 各跑一次确认方向，别照抄预设。
- 实现：状态基线 = 一组 `hold:false` 的 params 命令（`source='life'`、`durationMs` 取上表最后一列）；新状态覆盖旧基线而不堆叠；与 LLM 命令冲突按 §3.5.3 仲裁。
- **默认关闭**：`life.emoji` 默认 `false`，真机标定一次（6 状态 × 6 参数的人工验收）后再打开——参数映射的收益是「像」，但错误的方向比没有表情更伤。

#### 3.5.5 失败与降级

| 故障 | 行为 |
| --- | --- |
| 模型缺失/加载失败 | 原生 SVG 占位 + 一行原因（沿用现状）；工具可调，返回 `{ok:false, code:'model-missing'}` |
| 运行时（Cubism core）缺失 | 同上 |
| 客户端未连接（弹窗未开） | `clientConnected:false`（现状 5s 窗口）；命令入队 5s，超时丢弃并回执 `dropped:'client-offline'`；`hold` 保留等客户端回来补播 |
| 参数不存在 | 回候选，不写 |
| 命令 TTL 到期 | 丢弃，回执 `dropped:'ttl'` |
| 帧率不足 | 降到 30fps（<24fps 停物理）；命令语义不变 |

#### 3.5.6 性能预算

- 目标 60fps（16.7ms/帧），纹理 2048²；[推断] 集显下 30–45fps 为常态，低端按 30fps + 关物理降级。
- 只有弹窗打开时渲染（现状）；`hidden` 时暂停 RAF。
- 二次挂载一致性沿用既有回归口径：首挂与重挂内容盒顶留白差 ≤2px、高度差 ≤2px。

#### 3.5.7 给 LLM 的用法约定

1. 先 `op=list` 拿真实参数与范围，不凭记忆写参数名；
2. 优先中文语义动作（`害羞`、`点头`），参数级只用于微调；
3. 一句话最多一条命令，不要每句都改参数（抖动）；
4. 不写保留参数（口型）；不滥用 `hold`（那是定格，不是情绪）；
5. 失败按回执降级，不对同一参数重试第二次。

### 3.6 主动性：cue 模型（修正 P0-3）

#### 3.6.1 问题

现状是鱼脑用**自己的 prompt 栈**生成主动消息正文，再写 push_queue，由插件投递。这产生两套人格装配、风格漂移，并且「她主动说的话」不经过 DSH 大脑。

#### 3.6.2 设计

把「为什么说」和「说什么」拆开：

~~~
触发（确定性代码，在鱼脑）
  饥饿/久未说话/时间点/刚回来 ...
        |
        v
cue（结构化，不含正文）
  { "id": "cue-20261216-01",
    "sid": "<绑定的 DSH session id>",
    "at": "2026-12-16T21:10:00+08:00",
    "kind": "hungry | lonely | time | return | event",
    "urgency": 0.0-1.0,
    "facts": ["她饿了", "阿澈 40 分钟没说话"],
    "ttl": 300,                  // 秒，过期作废
    "cooldown_key": "hungry" }
        |
        v
插件（只在 primary session、且用户空闲时）
  - 冷却检查（同 cooldown_key 30 分钟内至多 1 次）
  - 让位检查（turn 进行中 / 草稿非空 / 10s 内用户刚发过言 -> 延后，不打断；
    注意不含「最后活动时间」— 用户持续打字也不应让 cue 永不触发）
  - 组装一次受控 followup：
      「（你此刻想主动说一句：她饿了。简短，别说破是系统提示。）」
        |
        v
DSH 会话用同一 L1 生成 -> 正常落会话、正常记账（source=proactive）
~~~

关键点：
1. cue 不含正文，**正文只能由 DSH 会话产生**；这就消除了第二套 prompt 栈。
2. cue 是一次普通的 followup 输入，不是特殊通道：她的话仍在会话里、仍可被用户下一句打断。
3. 冷却与让位在插件侧判定，鱼脑无法绕过。
4. 过期与抢占：ttl 到期丢弃；用户消息到达即取消待发 cue。

#### 3.6.3 兼容与迁移

- 鱼脑侧 push_queue 短期保留，但只写 cue（新字段 kind=facts），不再写文本；插件读到无 facts 的旧文本消息时按 legacy 投递并计数（legacy_proactive++），迁移完成后移除。
- 插件新增 POST /__lysmor-companion/cue（本机回环 + Bearer），供鱼脑投递；也支持直接读 push_queue（兼容）。

#### 3.6.4 记忆隔离

proactive 轮次照常写 outbox，但标 source=proactive；consolidate 规则（§3.2.5）：可派生 M2 事件，不可派生 M1 承诺，也不作为主动性的输入（防自激）。

### 3.7 DSH 集成

#### 3.7.1 能力声明与拒载

插件在加载时做一次性能力探测，结果写入内存 capabilities，并暴露为工具 lysmor_capabilities（只读）：

| 能力 | 探测方式 | 缺失时的行为 |
| --- | --- | --- |
| systemPrompt.section | typeof ctx.systemPrompt.section === 'function' | 无人格注入：工具仍可用，UI 显示「未接入人格面」 |
| agent/pre-step | ctx.on 监听后由首次调用确认（事件触发才算有） | 无易变尾部，仅前缀；仍可对话 |
| agent/turn-stopping | 同上 | 不记账：outbox 不写，UI 明示「本轮未记账」 |
| agent/assistant-stream | 同上 | 退回整条朗读（assistant/message） |
| tools.register | typeof ctx.tools.register === 'function' | 工具面整体关闭，插件只做 UI |
| webServer | ctx.inject(['webServer'], ...) 成功 | 路由面关闭：语音/配置/代理全不可用，UI 隐藏对应入口 |
| slots | 注册返回句柄 | 单面隐藏，不影响其它面 |
| credentials | ctx.inject(['credentials']) | 令牌改读环境变量，失败则语音面不可用 |
| agents 服务 | ctx.inject(['agents'], cb) 成功且 get(sid) 返回带 cancel 的 Agent | 不做 L3 打断，只做 L1/L2（见 §3.4.5） |

拒载规则：**任一面缺失只关闭该面**，插件主体仍加载；不允许「因为可选依赖缺失导致整个插件抛错」。

#### 3.7.2 单写者枚举与契约测试

允许产生「她的话」的调用点（白名单，写进代码常量并由测试校验）：

| # | 调用点 | 说明 |
| --- | --- | --- |
| W1 | DSH 会话主轮回合 | 用户输入触发的正常生成 |
| W2 | DSH 会话 followup（cue） | §3.6 的主动消息，同一会话 |
| W3 | 子代理/工具输出 | 不是「她说话」，不朗读、不进人格 |

禁止：
- 插件内任何直接调用 llm.stream 生成对话（代理路由只允许非对话用途：摘要/标题/屏幕笔记，且调用方白名单 + 计数）。
- 鱼脑用自身 prompt 生成她的发言。

契约测试（新增，读源码 + 运行断言）：
1. 源码中 llm.stream( 只出现在代理路由文件，且调用参数带 purpose != 'dialogue'。
2. 插件不存在其它 followup( 调用点（只允许 cue 一处）。
3. 鱼脑侧（python）不再调用 /reply 生成主动正文——以文本检索 + 单测断言（跨仓库，标记为后台任务）。

#### 3.7.3 会话归属与切换（P0-5 落地）

- 存储：session-state.json 增 primary: true|false，全局只允许一个。
- 绑定即认领：/lysmor bind 若已有 primary，需 --takeover 显式确认；旧 primary 变为 attached（可查询工具，不注入、不写记忆、不收 cue）。
- 切换成本：旧 primary 的待发 cue 全部丢弃；通话若在旧 primary 上，先结束通话再切换。
- 为什么不是多绑定：多绑定会导致（a）记忆写入竞争，（b）同一时刻两个窗口都能说话，（c）主动消息不知道投给谁。这三条都会立刻造成「分裂」。

#### 3.7.4 降级矩阵（一页表）

| 故障 | 表现 | 降级行为 | 用户可见 |
| --- | --- | --- | --- |
| 鱼脑不可达 | fragment/recall/turn 全失败 | volatile 只剩 now 锚 + 居所；轮次进 outbox 排队 | 「状态暂不可读」+ outbox 条数 |
| MiMo TTS 失败 | 合成 4xx/5xx | 只显示文字；不重试同一句 | 「语音不可用」 |
| MiMo ASR 失败 | 识别超时/错误 | 保留录音 10s 可重试一次；仍失败则提示 | 「没听清，再说一次」 |
| 无麦克风权限 | getUserMedia 拒绝 | 通话按钮禁用 + 原因 | 按钮 tooltip |
| 无 AudioContext | 浏览器不支持 | 只能文字 | 同上 |
| Live2D 模型缺失 | 加载失败 | SVG 占位 + 原因 | 弹窗内一行 |
| 宿主无 slot | 注册失败 | 隐藏该入口 | 无 |
| 宿主无 webServer | 路由不可用 | UI 隐藏语音/配置 | 无 |
| outbox 写失败 | 磁盘满/权限 | 不记账 + 明确报错 | 「记账失败」红色提示 |
| 宿主无 turn-stopping | 事件不触发 | 用 assistant/message 兜底记账（可能缺 user 文本，标 partial） | 「本轮记账不完整」 |
| 通话 lease 冲突 | 409 | 按钮置灰，显示占用会话 | 明确文案 |

#### 3.7.5 成本与配额

单价未核实（不写死价格），但给出**用量上限**（可在配置里调）：

| 项 | 默认上限 | 说明 |
| --- | --- | --- |
| 单次通话时长 | 60 分钟（55 分钟提醒） | 超时自动结束，不静默断 |
| 每小时通话次数 | 4 | 防误触 |
| TTS 每日请求 | 500 | 每条约 100 字 → 5 万字符，按中文 4.5 字/秒约 3 小时语音（R13 修正：原写 5 小时偏乐观） |
| TTS 单次文本 | 200 字 | 超长切句 |
| 语音消息重试 | 1 次 | 防重复计费 |
| 视觉帧 | 30 帧/通话，1 帧/2s | 见 §3.4.7 |
| outbox | 2000 条 / 20MB | 见 §3.2.1 |
| 内存中消息文本缓存 | 60 条/会话 | 现状值 |

成本可观测：metrics 里记 tts_chars、asr_seconds、llm_tokens（来自宿主返回的 usage，若没有则不记），按日汇总到 data/metrics/summary.json。

#### 3.7.6 数据生命周期

| 数据 | 位置 | 保留 | 删除方式 |
| --- | --- | --- | --- |
| 轮次账本 | data/dsh_turns.jsonl（鱼脑侧） | 180 天 | 后台轮转 |
| outbox | data/state/outbox/*.jsonl | 成功后按分片删除；失败者保留至 poison | 自动 |
| 注入审计 | data/audit/injections.jsonl | 30 天 / 20MB 滚动 | 自动 |
| 语音合成缓存 | data/cache/tts/<hash>.opus | 24 小时 | 自动 |
| 视觉帧 | data/vision/*.jpg | 7 天 | 自动 + 手动清空 |
| metrics | data/metrics/*.jsonl | 14 天 | 自动 |
| 记忆 M2 归档 | 后台 archived 表 | 不限（可导出） | 手动 |
| 人格/信念事件 | data/state/persona/* | 永久（签署资产） | 手动 + 版本控制 |

隐私：视觉帧与语音缓存都不进记忆库；导出接口只读且需令牌。

#### 3.7.7 测量与埋点（修正 P2-1）

事件统一写 data/metrics/YYYYMMDD.jsonl，一行一个：

~~~
{ "name": "time_to_first_audio", "sid": "...", "at": "...", "value": 2380, "meta": { "tier": "B", "turn": 12 } }
~~~

6 个必须事件：

| 事件 | 采集点 | 用途 |
| --- | --- | --- |
| endpoint_wait | 客户端 VAD 判定结束时 | 端点预算 |
| asr_rtt | 服务端 transcribe 前后 | ASR 预算 |
| tts_first_chunk | 服务端首个 SSE 分块 | TTS 预算 |
| time_to_first_audio | 客户端首帧播放 | 端到端 |
| barge_in_latency | 客户端判真打断到 stop 完成 | 打断 |
| injection_chars | 服务端装配后 | 预算与裁剪 |

2 个可离线核对的指纹文件：

- data/audit/injections.jsonl：每次 L1/L2 渲染的 {sid, turn, kind, chars, hash, preview}。用于「前缀是否变化」「是否泄漏」「模式是否换人」三项断言。
- data/audit/calls.jsonl：每次通话 {sid, start, end, tier, turns, interrupts}。

**时钟纪律**：端到端延迟（time_to_first_audio）只在客户端用同一时钟测（请求发出 t0 → 首帧播放 t1），不与服务端戳相减；服务端只报内部阶段（asr_rtt、tts_first_chunk）。原因：浏览器与 Node 没有共享单调时钟，跨端相减会把偏移算进「延迟」。

读取方：设置页「诊断」页签（表格 + 最近 50 行）+ 测试直接读文件。**不依赖任何外部 APM。**

#### 3.7.8 运行态、兼容与卸载

| 项 | 设计 |
| --- | --- |
| 网络暴露 | webServer 路由默认只接受 127.0.0.1；所有 `/__lysmor-companion/*` API 需 Bearer（保留现状 401 行为）；不提供局域网/公网入口 |
| 日志 | `data/logs/plugin.log`，5MB × 3 滚动；级别 info/warn/error；**不写对话正文、令牌、图片内容**（只写字符数、hash 前 8 位、错误码） |
| 状态文件 | `session-state.json` 原子写（tmp + rename）+ `.bak`；损坏从 `.bak` 恢复，不静默重置 |
| health 自检 | `GET /__lysmor-companion/health` 返回 `{ok, dshVersion, capabilities, bridge, outbox:{pending,poison}, voice:{ok,reason}}` |
| 版本兼容 | `package.json` 声明 `engines.dsh`；启动记录 `dshVersion`；能力探测失败走 §3.7.1 拒载而非抛错 |
| 卸载/停用 | **不删除** `data/`（记忆、人格、账本是她的资产，不是缓存）；只清 `data/cache/` 可重建项；提供「导出全部数据」后再手动清空的显式动作 |
| 热重载 | 从 `session-state.json` 恢复 primary/绑定；outbox 游标继续；同一 turn 不重复投递（turn_id 幂等） |
| 令牌 | 优先 credential store，其次环境变量，再次配置（现状）；日志与错误消息打码 |

## 4. 外部项目调研（27 项：22 项沿用上一版 + 本轮新增 5 项见 §4.5）

说明：v2（design-optimal-architecture-2026-12-16.md §10）已列 12 项；本版只列**本轮新抓取或重查**的项目，每项给出可访问链接与证据类型。抓取失败的项在文末「抓取边界」列出，不写入结论。

### 4.1 角色与人格演化

本轮调研的 6 个项目/论文，聚焦「人格演化、可测性、模式切换、长对话 OOC」：

| 项目 | 链接 | 核心机制（证据） | 可借鉴 | 不可照搬 | 对 Lysmor 的启示 |
| --- | --- | --- | --- | --- | --- |
| SillyTavern + 角色卡 V3 | https://github.com/SillyTavern/SillyTavern 、https://github.com/kwaroran/character-card-spec-v3 | 卡片字段分层：spec_version / description / personality / scenario / mes_example / character_book / extensions（SPEC_V3.md）；世界书按 keys + 插入顺序 + @D 深度 + 递归激活；摘要写进「生成时最后一条消息」的 chat metadata，可 Restore Previous 回滚（docs） | 分段 + 深度注入；摘要版本可回退 | 卡片是人写静态资产，无置信度、无签署 | 回滚粒度：摘要挂消息索引 → 信念变更也挂「触发它的对话序号」 |
| AIRI | https://github.com/moeru-ai/airi | MemoryEntry{id, description, body, persona?, date, updatedAt}，persona 空为全局；工具 read/write/forget/share/changeGeneral；改全局必须 requestApproval 审批卡（stage-ui/src/tools/memory.ts） | **人格归属 + 人工签字的 diff** | 记忆≠信念：无权重、无证据链 | 回答「由谁签署」：角色内自写，跨角色/关系级变更走审批 |
| Open-LLM-VTuber | https://github.com/Open-LLM-VTuber/Open-LLM-VTuber | CharacterConfig：conf_name/conf_uid/persona_prompt（非空校验）/agent_config；tool prompt 追加到 persona prompt；表情提示占位 [<insert_emomap_keys>]（源码 conf.default.yaml 等） | 人格=可切换静态配置集；输出标签与人格解耦 | 无演化、无版本、无回滚 | 「模式」应是追加段，不写进 persona_prompt |
| Letta | https://docs.letta.com/guides/agents/memory-blocks | block {label, description, value, limit, read_only}，以 XML 前置并带 chars_current/chars_limit；persona/human 默认块；memory tools 自改（官方文档） | 人格块每轮前置 + 字符上限；只读开关 | 自改无审批、无历史 diff | 长对话 OOC 的最低成本方案是「全文冻结 + 尾部一行提醒」（见 §3.1.2） |
| ChatdollKit | https://github.com/uezo/ChatDollKit | [face:ExpressionName] 标签由 system prompt 约定；对话状态/主题路由；长记忆接外部（README） | 情绪/表情走标签，不进人格文件 | Unity 运行时，无文本人格审计面 | 情绪与人格分文件 |
| CharacterEval / InCharacter | https://arxiv.org/abs/2401.01275 、https://arxiv.org/abs/2310.17976 | CharacterEval：13 指标 4 维、1785 段对话 77 角色；InCharacter：32 角色 14 个心理量表访谈，对齐度 80.7%（论文摘要） | 一致性可量化 | 静态评测集，非回归用例 | 自建 20–30 条人格回归断言，改人格前后跑同一集 |

**四问结论**：
A. **演化**：开源侧没有「信念权重 + 证据 + 签署 + 回滚」的可运行完整实现。最接近的替代是版本化人格文件 + 事件溯源（摘要挂消息索引）+ 人工审批 diff。Lysmor 的 traits.json（base_value/status/history）与 beliefs.jsonl（confidence/evidence/signed_by）已经预留字段，直接按 §3.1.4 复用，不新造文件。
B. **可测性**：人格一致性可量化（CharacterEval / InCharacter），但没有项目把它做成 CI。Lysmor 做**可离线核对的断言**（§3.1.5），不训练评审模型。
C. **模式切换**：没有项目允许模式改写人格文件；通行做法都是独立段（ST Prompt Manager 的 position/depth、OLLV 追加段、AIRI 的 system/personality/greetings 分层）。故「绝对理智模式」= 末尾追加契约段，人格原样保留。
D. **长对话 OOC**：有证据的四种手段——Depth 0 重注 / Post-History Instructions 置尾 / 摘要可回滚 / 块每步前置。本设计取「全文冻结 + 契约放 L1 末尾 + volatile 尾部一行提醒」。


### 4.2 记忆与上下文

本轮调研的 5 个项目，聚焦「写入可靠性、注入格式、时间语义、预算」：

| 项目 | 链接 | 核心机制（证据） | 可借鉴 | 不可照搬 | 对 Lysmor 的启示 |
| --- | --- | --- | --- | --- | --- |
| Graphiti (Zep) | https://github.com/getzep/graphiti | EpisodicNode{source, content, valid_at, episode_metadata}；EntityEdge{valid_at, invalid_at, expired_at, reference_time}，失效不删除（graphiti_core/nodes.py、edges.py）；抽取时用 <REFERENCE_TIME> 把「昨天」解析成 UTC（prompts/extract_edges.py） | episode 溯源 + 双时态 + reference_time 归一 | 需 LLM 抽取 + 图库，插件过重 | 每条记忆带 source_turn_id、valid_at/invalid_at、ingested_at；相对时间只在抽取与渲染时换算 |
| Letta | https://docs.letta.com/guides/agents/memory-blocks | block {label, description, value, limit(字符), read_only}；注入带 chars_current/chars_limit；建议 <50k 字符、<20 块（docs/context-hierarchy） | 一等公民块 + 字符硬限 | always-visible、无检索 | 预算三层硬限（条数 / 字符 / token 估算）以字符为主 |
| MemoryOS | https://github.com/BAI-LAB/MemoryOS | short_term_capacity=7、mid_term_heat_threshold=5、retrieval_queue_capacity=7、long_term_knowledge_capacity=100（README）；heat=α·N_visit+β·L_interaction+γ·R_recency，R=time_decay(last_visit, now, τ=24h)，超容量 evict_lfu()（memoryos-pypi/mid_term.py） | heat 迁移 + LFU 淘汰 | 向量分段成本高；short_term 淘汰源码抓取超时 [未核实] | 直接给 heat 公式与 τ=24h、容量 5000；迁移按阈值 |
| mem0 | https://github.com/mem0ai/mem0 | 单次 ADDITIVE_EXTRACTION_PROMPT，返回 event:"ADD"；payload 带 hash、created_at/updated_at(UTC ISO)、expiration_date；README 明示 ADD-only、不覆盖（mem0/memory/main.py） | 追加写 + hash + 过期 | 依赖向量库；去重弱 | 不 UPDATE 正文：追加新行 + 旧行过期（valid_to） |
| Transactional outbox | https://microservices.io/patterns/data/transactional-outbox.html | 业务事务内写 outbox 表，独立 relay 发送，提交即必发；relay 可能重复，消费端按 message id 幂等（官方文档） | outbox + relay + 幂等消费 | 假设同库事务，Lysmor 跨进程无共享事务 | 本地追加队列当 outbox，成功后才推进游标；禁止先标后发 |

**四问结论**：
A. **不丢不重复**：turn 结束先写本地 outbox（turn_id UUIDv7、session_id、content、created_at UTC、status=pending、attempts），fsync 后返回；单 writer 按 seq 升序 POST，带 Idempotency-Key: turn_id；服务端 turn_id 唯一约束，重复返回已存在；成功后写 acked/cursor=seq；重启扫 pending 或 seq>cursor 重放。at-least-once，重复由服务端幂等消除；禁止先记后发；同一 session 内瞬态失败队头重试不跳过（永久 4xx 才进 dead-letter）。
B. **注入格式**：元数据放条目首部、正文第三人称一句，保留语感；不直贴「我：…她：…」（原文留 episode 供溯源）。本设计选紧凑方括号行（而非 XML 标签），理由是中文语感与 token 成本（见 §3.2.3）。
C. **相对时间**：存 UTC 绝对时间 + reference_time（说话时刻）+ valid_at/invalid_at + ingested_at；抽取时把「昨天/上周」解析成绝对时间；渲染时再按当前时区生成相对词；绝不落库相对词；跨天查询把「上周」转成 [now-7d, now)。
D. **预算**：三层硬限——条数（MemoryOS 7/100 级别）、字符（Letta 每块 limit）、token 估算（中文按 chars/1.7~2.5 或 tokenizer）；预算 = 窗口 − 输出预留 − 系统开销；裁剪顺序：低 heat/低 tier → 更旧 → 单条截断（保首句+时间）→ 最后减条数；每条渲染前估算，超限按序丢，不静默整块截断。


### 4.3 实时语音 / 视频

| 项目 | 链接 | 核心机制（证据类型） | 可借鉴 | 不可照搬 | 对 Lysmor 的启示 |
| --- | --- | --- | --- | --- | --- |
| Pipecat | https://github.com/pipecat-ai/pipecat | 帧分三级：SystemFrame 不被用户打断，DataFrame/ControlFrame 会被打断取消（src/pipecat/frames/frames.py:124-157）；InterruptionFrame 取消进行中的 bot 输出（:1520）；interim 与 finalized 转写是**不同帧型**（:680/:671）；VADState 四态，VADParams confidence=0.7 / start_secs=0.2 / stop_secs=0.2 / min_volume=0.6（src/pipecat/audio/vad/vad_analyzer.py:25-60）；默认 turn 策略 start=[VAD,Transcription]、stop=[TurnAnalyzer]，另有 Eager(speculation_timeout 5.0)（src/pipecat/turns/user_turn_strategies.py:288-433） | 打断=作废「数据流」而非置一个 bool；interim/final 必须分开 | 依赖本地 smart-turn ONNX 与整条 pipeline 帧调度 | 没有 pipeline 时用「代际号」模拟帧分类；VAD 参数可直接照抄 |
| LiveKit Agents | https://github.com/livekit/agents | 端点 min_delay 0.5s / max_delay 3.0s（流式 0.3/2.5）（livekit-agents/livekit/agents/voice/turn.py:143-167）；打断 min_duration 0.5s / min_words 0 / false_interruption_timeout 2.0s / resume_false_interruption / backchannel_boundary(1.0,1.0)（:190-218）；停顿 < min_endpointing_delay/2 仍算在说（voice/agent_activity.py:3036-3043）；打断是 pause 输出 + 挂恢复计时（:2929-2942）；final transcript 也触发打断（:3107-3137）；transcription_timeout（agent_session.py:543-555）；aec_warmup_duration 3.0s 防 AEC 未就绪被回声打断（:556-559） | 可恢复打断（暂停→2s 无后续→续播）；句首尾抑制 backchannel；五个可直接落地的数 | adaptive 打断需模型判定 + STT 词数 | 0.5 / 2.0 / 3.0 三个数已写入 §3.4.5 |
| OpenAI Realtime | https://platform.openai.com/docs/guides/realtime-vad 、https://platform.openai.com/docs/guides/realtime-conversations | server_vad：threshold 0.5 / prefix_padding_ms 300 / silence_duration_ms 500 / create_response / interrupt_response；semantic_vad 用 eagerness（low/medium/high）；WebRTC 下服务端知道已播时长并自动截断；WS 下客户端必须停播、丢队列、记 audio_end_ms、发 conversation.item.truncate，或 response.cancel 后 response.done(cancelled)（官方文档） | 打断 = 停播 + 截断 + 取消三件事；截断位置按「用户实际听到的 ms」 | 托管服务，VAD/ASR 不可替换 | 引入 playback_ms 截断语义（§3.4.5）；浏览器用 WebRTC、服务间用 WS 的官方口径支持 §3.4.2 判据 |
| Deepgram | https://developers.deepgram.com/docs/interim-results | interim_results=true 持续推中间结果；final 是「到该点为止全部音频」的累积文本（官方文档） | partial 驱动 UI/提前判意 | partial 不能当端点判据 | 无 partial 时端点只能靠 VAD（Tier B 已按此设计） |
| Moshi | https://github.com/kyutai-labs/moshi | 双音频流（自身/用户）+ inner monologue；160ms 理论延迟（80ms Mimi 帧 + 80ms 声学延迟），L4 实测约 200ms（README） | 全双工 = 永远在听，无需端点 | 需专用全双工模型 | 级联架构不能自称「全双工」；P0 明确标半双工 |
| MDN echoCancellation | https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation | 布尔约束是 best-effort：「will not fail if this can't be done」（文档） | AEC 不能当前提 | — | 必须有半双工兜底 + 3s 热身（§3.4.8） |

### 4.4 插件宿主与集成

| 项目 | 链接 | 核心机制（证据类型） | 可借鉴 | 不可照搬 | 对 Lysmor 的启示 |
| --- | --- | --- | --- | --- | --- |
| VS Code | https://code.visualstudio.com/api/references/extension-manifest 、https://code.visualstudio.com/api/extension-guides/workspace-trust 、https://code.visualstudio.com/api/advanced-topics/extension-host | engines.vscode 必填且不能为 *；activationEvents 懒加载；capabilities.untrustedWorkspaces 取 true / false / 'limited' + description + restrictedConfigurations；extensionKind 选 ui/workspace（官方文档） | 声明式槽位/版本/信任；缺失即禁用而非崩溃；limited 必须可解释 | contribution 体系与 local/web/remote 三宿主过重 | 把所需服务/槽位/版本写进自述；能力缺失按 feature 关面（§3.7.1） |
| Open WebUI | https://docs.openwebui.com/reference/plugins/ 、https://docs.openwebui.com/reference/plugins/functions/ | required_open_webui_version 旧版拒存；保存先跑新代码，失败不写入、旧版继续跑；加载失败自动 switch off；Valves 用 pydantic 定义配置（官方文档） | 保存前试跑、失败不落盘、加载失败自动禁用 | 插件在服务进程内全权限执行，无 sandbox/能力系统 | 配置保存必须 dry-run（§3.7.4）；能力缺失只关功能 |
| Letta | https://docs.letta.com/v1-sdk/memory/memory-blocks/index.md 、https://docs.letta.com/configuration/schedules/index.md 、https://docs.letta.com/agent-sdk/sessions/index.md | block 字段 label/description/value/limit/read_only；schedule 绑同一 agent，默认新 conversation，--conversation self 投现有；活跃 turn 由 runtime 排队；stateless 不写记忆（官方文档） | 同一 agent 多线程共享记忆；只读人格块；后台只做反思 | 独立 agent server / 云 schedule / dreaming 进程 | 主动消息复用绑定会话与同一 agent，不建第二对话线程（§3.6）；人格块只读（§3.1） |
| Temporal | https://docs.temporal.io/workflow-execution/workflowid-runid.md 、https://docs.temporal.io/workflows.md 、https://docs.temporal.io/activities.md | 一个 Workflow ID 同时最多一个 open execution；Event History 是唯一事实源；replay 需确定性；Activity 建议幂等；Signal 异步写、Update 同步校验（官方文档） | key 级单写入者、append-only 历史、幂等消费 | Temporal Server / Workflow-as-code / 事件历史运维成本 | 以 sessionId 串行化（primary 唯一，§3.7.3）；outbox 追加日志 + 幂等键（§3.2.1） |
| 事务性 outbox | https://microservices.io/patterns/data/transactional-outbox.html | 业务更新与 outbox 消息同一事务；独立 relay 发送；relay 可能重复，消费者按 message ID 幂等（官方文档） | 状态变更与待发事件原子提交；单 relay；消费端去重 | 依赖关系库事务与消息中间件；Lysmor 是 JSON + SQLite + HTTP | 本地追加日志即可实现「单 relay + 幂等键」；不需要 MQ |

**四视角共识**：
1. 人格必须是**可声明、只读、可签署**的最小事实集；能力提示与人格分层（v2 已定，本版补演化与校验）。
2. 记忆写入必须**单写者 + 追加日志 + 幂等键**；呈现与存储分离。
3. 打断分三层、参数有明确出处（0.5s / 2.0s / 3.0s / 500ms / 300ms）；系统级「截断」必须记录播放位置。
4. 宿主集成走**声明 + 探测 + 拒载 + 保存前试跑**；没有一家把「人格一致性」做成校验环节——这正是 Lysmor 可占的位置。

**抓取边界**：docs.pipecat.ai 的 interruptions 指南返回 404（改用仓库源码为准）；platform.openai.com 直连 403（改用同一官方文档的检索摘要与站点镜像，字段名可核对）；getzep/graphiti 的 README raw 拉取超时（沿用 v2 已核实的字段结论，标「沿用」）。

### 4.5 本轮新增调研（5 项，含 DSH 安装包取证）

> 说明：DSH 宿主条目不是 GitHub 项目，证据是安装包内文件（`app.asar!/dsh/…`，只读提取，无公网链接）；其余 4 项为公开项目/文档。

| 项目/资料 | 链接或位置 | 核心机制（证据） | 可借鉴 | 不可照搬 | 对 Lysmor 的启示 |
| --- | --- | --- | --- | --- | --- |
| DSH 宿主（agent / systemPrompt / attachment / session-controller） | `D:/DSH/resources/app.asar`（dsh 0.3.0-rc.2） | 投递只有 `followup/steer/inject`，参数是 `UserMessage`（`content: ContentBlock[]`、`source` 必填；followup 唤醒 idle、inject 不唤醒）（dsh-agent/README.md:63-69、runtime-types.ts:246-272）；取消 = `ctx.agents.get(sid).cancel(cause,{keepInbox:true})`（dsh-api-session-controller/commands.ts:550-568）；section 每 step 组装一次并冻结、增量追加不重算前缀、compaction 才重建（dsh-system-prompt/README.md:81、admission.ts:88-148）；附件 = `ctx.attachments.saveImage/admitPromptContent`，图片块 `{type:'image',attachment:ref}`，`source.kind!=='user'` 渲染为折叠 context 行（message.ts:96-134） | 用 `source.kind` 区分「她的观察」与「用户发言」；取消有真实入口；前缀冻结靠增量追加 | 私有实现，随 rc 版本可能变，不能当跨版本稳定契约 | 本版据此修正 L3 可触达性、cue/volatile 的 content 结构、看图注入与 UI 呈现（§3.3.2/§3.4.5/§3.4.10/§3.6.2） |
| Open-LLM-VTuber 输入类型 | https://github.com/Open-LLM-VTuber/Open-LLM-VTuber/blob/main/src/open_llm_vtuber/agent/input_types.py | `BatchInput{texts, images?, files?, metadata?}`；`ImageData{source: camera/screen/clipboard/upload, data, mime_type}`；metadata 支持 `skip_memory` / `skip_history` | 「看一眼」按来源打标 + 显式「是否入记忆」 | 它是「一轮输入」批模型，不是消息级注入 | 看图事件必须带 `source` 与「是否入记忆」两个开关（§3.4.10） |
| SillyTavern Image Captioning | https://docs.sillytavern.app/extensions/captioning/ | 默认模板 `[{{user}} sends {{char}} a picture that contains: {{caption}}]`；`/caption quiet=true` 静默 | 纯文本模型的降级路径：图片→一行带来源的文本 | caption 是额外模型调用，会引入第二套描述 | 模型不支持图像时降级为 caption 文本而不是报错（§3.4.10 失败路径） |
| LongMemEval | https://arxiv.org/abs/2410.10813 | 检索项按时间排序；key expansion 使 recall@k +9.4%、QA +5.4%；时间感知 query expansion 对 temporal 题 +6.8~11.3%；用摘要替代原文会掉点（§5.2） | 时间戳与时间过滤必须进检索；摘要不能无条件替代原文 | 英文长对话评测集，不是中文个人记忆 | 召回条目必须带时间（§3.2.3/§3.2.4），且保留原始片段兜底 |
| bge-small-zh-v1.5 / bge-m3 + reranker | https://huggingface.co/BAAI/bge-small-zh-v1.5 、https://huggingface.co/BAAI/bge-m3 、https://huggingface.co/BAAI/bge-reranker-v2-m3 | small-zh：512 维 / 512 token / 约 24M 参数，C-MTEB Avg 57.82、Retrieval 61.77；m3：1024 维 / 8192 token、dense+sparse；m3 模型卡建议「embedding 取 top-100 → reranker 取 top-3」 | 中文短记忆用 small-zh；混合检索 + 重排的分工 | m3 仓库 13.7GB 级、CPU 重排慢；需本地运行时 | P1 向量召回选 small-zh；P2 再上 m3（§3.2.4 升级路径） |

**本轮四问结论**：
A. **看图**：DSH 允许 image+text 同消息，插件必须走 `attachments.saveImage`；`source.kind!=='user'` 是折叠 context 行且**不显示缩略图**，所以摄像头帧用插件 source（诚实、不进用户发言），用户自己发的图走宿主原生路径。
B. **取消**：L3 可落地为 `ctx.agents.get(sid)?.cancel({kind:'user'},{keepInbox:true})`，`keepInbox` 正好保留排队中的下一轮转写——上一版的 [不确定] 由此关闭。
C. **注入结构**：volatile 与 cue 的 content 必须是 `[{type:'text',text}]`、`source` 必填；`followup` 才唤醒 idle agent，`inject` 不会（这决定了主动消息必须走 followup）。
D. **召回**：鱼脑已有 `recall(mode='fts'|'substring'|'hybrid')` 与 recency/importance 修正（memory_recall.py:249-315）；插件 `readMemoryContext` 只取最近 N。设计改为「远端 hybrid 为主、插件 LIKE 兜底」，不是我方新造召回。

## 5. 逐模块对比矩阵

符号：✓ 有可执行机制且已引用代码/文档；◐ 部分具备或依赖外部组件；— 无或未覆盖。**行 = 21 个项目/资料（较上一版新增 3 行）；每格先给符号再给一句差距说明。

| 项目 | 人格与角色 | 记忆与上下文 | 实时语音/视频 | DSH 插件集成 |
| --- | --- | --- | --- | --- |
| SillyTavern（沿用 + 重查） | ✓ 卡片分层、Depth 重注、摘要可回滚；**无信念演化** | ✓ 摘要挂消息索引；— 无时间归一 | — | ◐ 宿主扩展直改 DOM、无权限 |
| AIRI（沿用 + 重查） | ◐ persona 归属 + 人工审批卡；无信念权重 | ✓ persona 归属、general 需审批 | ◐ Web 语音对话 | ◐ 大型 monorepo 插件体系 |
| Open-LLM-VTuber（沿用 + 重查） | ✓ 人格配置集、表情白名单；无演化 | — 长期记忆已移除 | ◐ VAD/ASR 管线 | ◐ FastAPI+WS 独立栈 |
| Letta（新） | ✓ 只读块 + 字符限额；自改无审批 | ✓ 一级块 + 每步注入 | — | ◐ agent server/云 schedule |
| ChatdollKit（新） | ◐ 表情标签约定；无审计面 | ◐ 外接记忆库 | ◐ Unity 客户端 | — |
| CharacterEval / InCharacter（新） | ✓ 一致性可量化（13 指标 / 14 量表） | — | — | — |
| Graphiti（新） | — | ✓ 双时态、episode 溯源、REFERENCE_TIME 归一 | — | — 需图库 |
| MemoryOS（新） | — | ✓ 三层容量 + heat 公式 + LFU；无冲突版本化 | — | — |
| mem0（新） | — | ✓ ADD-only + hash + 过期；去重弱 | — | — 依赖向量库 |
| Transactional outbox（新） | — | ✓ 单 relay + 幂等消费 | — | ◐ 假设同库事务，Lysmor 需本地队列等价物 |
| Pipecat（沿用 + 重查） | — | — | ✓ 帧三级、打断=作废数据流、VAD 参数 | ◐ 可能作独立管线；Lysmor 不引入 |
| LiveKit Agents（沿用 + 重查） | — | — | ✓ 端点 0.5/3.0、打断 0.5/2.0/backchannel/AEC 热身 3.0 | ◐ 需媒体服务器 |
| OpenAI Realtime（新） | — | — | ✓ VAD 参数、truncate 语义、WebRTC/WS 分工 | — 托管服务 |
| Deepgram（新） | — | — | ✓ interim/final 语义 | — |
| Moshi（沿用 + 重查） | — | — | ✓ 真全双工 ~200ms；需端到端模型 | — |
| VS Code（新） | — | — | — | ✓ 声明、版本、信任分级（capabilities） |
| Open WebUI（新） | — | — | — | ✓ 保存前试跑、失败自动禁用 |
| Temporal（新） | — | — | — | ✓ workflow id 级单写者、事件历史 |
| DSH 宿主安装包（agent/attachment/systemPrompt，本轮取证） | — | — | — | ✓ 投递三态、取消入口、section 冻结增量、附件服务 |
| LongMemEval（评测集） | — | ✓ 时间排序/时间过滤的量化证据 | — | — |
| bge-small-zh / bge-m3（检索模型） | — | ◐ 512/8192 token、hybrid+rerank 分工 | — | — |
| **Lysmor（本设计）** | 只读实现 + 追加契约 + 签署演化 + 可离线断言 | outbox 至少一次 + 幂等 + 双时态 + 时间归一 + 三层预算 | Tier A/B + 三层打断（含截断）+ 半双工 + 按需看一眼 | inject 收紧 + 按 feature 拒载 + 单写者枚举 + 配置 fail-closed |

**对照结论（每个模块的「没有明显缺点」判据）**：
- 人格与角色：外部项目在「静态人设 + 注入位置」上强，在「演化 + 签署 + 回滚 + 可测断言」上弱或空白；本设计用既有 schema + 追加事件补齐，并给出 4 条离线断言。**没有比本设计更完整的开源实现可比**（这是调研结论，不是自夸）。
- 记忆与上下文：本设计把 outbox、幂等、时间归一、三层预算全部落到字段级；与 Graphiti/MemoryOS/Letta 相比，缺的只有「图结构召回」，而那是后台实现细节，不影响接口。
- 实时语音/视频：本设计的参数与 LiveKit/Pipecat/OpenAI 对齐，且明确 Tier B 不承诺 1.5s、不做假全双工；差距是全双工模型（Moshi 类）在当前级联架构下不可得，已标为不做。
- 插件集成：VS Code/Open WebUI 的声明 + 拒载 + 试跑全部吸收；本设计多出「单写者枚举 + 契约测试」，这是外部项目没有而 Lysmor 特有的约束（因为它是跨进程双栈）。

## 6. 迭代与对抗性审查记录

### R5 · 本轮调研整合（4 组子代理：人格演化 / 记忆 / 实时 / 宿主）

| 发现 | 采纳 | 改动 |
| --- | --- | --- |
| 人格演化无完整开源实现；Lysmor 现有 traits.history 与 beliefs.evidence/signed_by 已可承载 | 采纳 | §3.1.4 重写为「复用现有 schema + 追加 active 行」，不新造 belief_events 文件 |
| 人格一致性可量化（CharacterEval/InCharacter），但无项目做 CI | 部分采纳 | §3.1.5 用 4 条离线断言，不引入评测模型 |
| 模式应为追加段（ST/OLLV/AIRI 都是分段） | 采纳 | §3.1.3 改为叠加，section.js 保留人格 |
| 长对话 OOC 的低成本手段是尾部提醒 | 采纳 | §3.1.2 增 volatile 尾部一行契约提醒 |
| outbox 必须「成功后才推进游标、先写后发、单 writer」 | 采纳 | §3.2.1 增「禁止先标后发」「单 writer 序」 |
| 相对时间在抽取时按 reference_time 解析、渲染时生成 | 采纳 | §3.2.3 增 reference_time / 不落库相对词 |
| 注入用带元数据条目而非聊天直贴 | 部分采纳 | 用紧凑方括号行（保语感/省 token），不用 XML 标签 |
| heat 公式 + τ=24h + 容量 | 采纳 | §3.2.4、§3.2.6 |
| LiveKit/Pipecat/OpenAI 的打断参数（0.5/2.0/3.0/500ms/300ms） | 采纳 | §3.4.4、§3.4.5 全量重写 |
| 截断语义（playback_ms / truncate） | 采纳 | §3.2.1 增 assistant_played_ms；§3.4.5 增截断标注 |
| AEC 是 best-effort，需 3s 热身与半双工兜底 | 采纳 | §3.4.8 增 aec_warmup 3.0s |
| 浏览器用 WebRTC、服务间用 WS；SSE 与「边说边出」自相矛盾 | 部分采纳 | §3.4.2 分 P0/Tier A 两段结论：P0 保持 HTTP+SSE 并诚实标注半双工；Tier A 再上 WS；WebRTC 仅跨设备 |
| 主动消息复用同一 agent/session（Letta schedule 默认新 conversation 是反面教材） | 采纳 | §3.6 cue 模型 |
| DSH 顶层 inject 是硬依赖，现状 7 项任一缺失整插件不加载 | 采纳 | 新增 P0-6；§3.7.1 |
| config 解析失败回落 DEFAULTS 会被 saveConfig 覆盖 | 采纳 | 新增 P0-7；§3.7.4 |
| Temporal 的 workflow id 级单写者 | 采纳 | §3.7.3 primary session；§3.7.2 契约测试 |
| Temporal 工作流引擎 / Graphiti 图库 / MemoryOS 向量分段 | 拒绝 | 运维过重，违背 I5 与单机常驻 |

### R6 · 对本版的对抗性自审（逐条质疑假设）

| 质疑 | 是否成立 | 改动 |
| --- | --- | --- |
| 「瞬态失败队头重试不跳过」与「poison 跳过」自相矛盾 | 成立 | §3.2.1 区分：瞬态→队头重试；永久 4xx→dead-letter 继续；按 created_at 排序防时间线空洞 |
| L1 预算 ≤1400，但理智模式追加理智契约段（约 400 字符）会超 | 成立 | §3.1.1/§3.3.1 改为「普通 ≤1400；理智追加段单独 ≤500，合计 ≤1900」 |
| 冷启动时无 stale cache，800ms 硬超时会让她「醒来失忆」 | 成立 | §3.3.4 增：无任何缓存时允许一次 1.5s 冷启动预算，仅首次 |
| 「用户空闲」判定若包含「最后活动时间」，用户持续打字会让 cue 永远过期 | 成立 | §3.6.2 明确让位条件仅为「turn 进行中 / 草稿非空 / 10s 内发过言」，不含空闲计时 |
| 理智模式保留人格，会不会「不够理智」 | 部分成立 | 契约段显式声明「不表达情绪、不撒娇、直接给结论」，身份一致优先于风格彻底；接受为取舍 |
| 打断但宿主 turn 继续，会留下「用户没听到的完整回复」 | 成立（无法根除） | 记录 assistant_played_ms 并在消息旁标注；不改宿主历史；列为剩余风险 |
| 视频通话按需单帧是否名不副实 | 成立 | 界面可标「视频」，文档与产品说明明确「形象视频 + 按需看一眼」；P2 才考虑 1fps 可选连续 |
| 「L1 冻结」与人格签署后需新会话生效，会不会用户改完没反应 | 成立 | 状态页显示「人格已更新，新会话生效」；提供「重开对话」按钮（不偷偷改前缀） |
| 记忆注入用方括号行会不会丢失元数据（tier/source） | 部分成立 | 只渲染对语感有用的 kind 标签；tier/source 留在后台，不进正文 |
| 契约测试要跨仓库扫 Python（鱼脑），单仓库 CI 覆盖不到 | 成立 | 标注为后台任务 + 在鱼脑仓库加对应单测；本仓库测试只覆盖插件侧白名单 |

### R7 · 对 R6 修复的再质疑

| 质疑 | 是否成立 | 改动 |
| --- | --- | --- |
| 理智模式追加段使 L1 变长，开/关模式切换会重算前缀 | 成立（可接受） | 记录为已知代价：切换一次付费一次缓存失效；模式切换频率低 |
| 冷启动 1.5s 预算会被当成「正常路径」加长 | 部分成立 | 明确「仅无缓存且首次」；有缓存后的超时仍 800ms |
| 按 created_at 排序需要插件能拿到时间，时钟不一致怎么办 | 成立 | 以插件本地 UTC 为准；鱼脑按收到时间落库，不比较时钟 |
| 「10s 内发过言」让位会延迟主动消息 | 成立（设计意图） | 延迟到 ttl 内下一个空闲点；过期即丢，不排队补发 |
| dead-letter 之后游标推进，重启不会重放 dead 条目 | 成立（设计意图） | dead 条目保留在 outbox 供导出与人工重放，UI 显示计数 |

### R8 · 收敛检查

逐项检查仍存候选改进，均不成立或价值不足：
- 「引入本地向量库做召回」——需要 embedding 服务与索引维护，收益只在 M2 规模 >5000 时出现；列为后台可选。
- 「把人格评测接进 CI 用 LLM 打分」——无可靠基准且成本高；§3.1.5 的 4 条离线断言已覆盖可判定部分。
- 「把 outbox 换成 SQLite WAL」——JSONL 追加 + 游标已满足单写者与崩溃恢复；SQLite 只在条目数 >2000 时有性能优势，记为 P2。
- 「Tier B 直接上 WebRTC」——只有跨设备/原生 AEC 才划算，已有触发条件。
- 「视频持续 1fps 上行」——隐私与成本理由反对，列为 P2 可选项。
- 「契约段每步全文重注」——击穿缓存且冗余；尾部一行提醒已覆盖 OOC 风险。

**R8 结论：本轮无成立且有价值的新改进点，迭代收敛。**

### R9 · 本轮复读与实现核对（12 个疑点，对应 §2.4 N1–N12）

| 发现 | 处置 |
| --- | --- |
| 幂等键两处写法冲突（sha1 vs UUIDv7） | 统一为确定性 `turn_id`（§3.2.1） |
| outbox 分片与游标关系未定义 | 补 `cursor={seg,offset}` 与删除规则（§3.2.1） |
| 实测 FTS 15 行 / documents 25 行、中文 MATCH 返 0 | P0 改 `LIKE`；FTS trigram 只作 P1（§3.2.4） |
| 实测 documents 的 metadata 已有 source/importance/status/mood_snapshot | 重写存储章节，新字段进 metadata（§3.2.2） |
| 同一 belief id 多行 active 的读取歧义 | 读端取最新行 + 要求 active（§3.1.4） |
| WebAudio 不能「暂停再恢复」 | 专用 AudioContext suspend/resume（§3.4.5） |
| 延迟表未标来源；流式仅 preset 模型 | 标 [推断] + 写明约束（§3.4.3） |
| 缺「状态→表达」映射 | 新增 §3.3.5（白名单 + 去数值 + 风格参数） |
| 缺看图注入语义 | 新增 §3.4.10（attachment + source + 不记为用户言） |
| 缺运行态定义 | 新增 §3.7.8 |
| 时区硬编码 | 取宿主时区（§3.2.3） |
| 埋点跨端时钟 | 端到端同端测（§3.7.7） |

### R10 · 对新增内容的对抗性自审

| 质疑 | 是否成立 | 处置 |
| --- | --- | --- |
| P0 用 `LIKE` 在几千条时会慢 | 部分成立 | 25 行 <1ms；2000 行全表扫约 10–20ms（同进程只读）可接受；阈值 2000 触发 P1 索引（§3.2.4） |
| 表情映射数值是拍的，可能比不做更糟 | 成立 | 标 [推断]；`life.emoji` 默认关闭，真机标定后再开（§3.5.4） |
| AudioContext.suspend 会冻结别的音频 | 不成立（当前） | SPEECH 自建专用 ctx；将来共用需改独立 gain（§3.4.5） |
| 摄像头帧排队会错过「她看到的那一刻」 | 部分成立 | 排队语义写明「当前轮结束后成下一轮输入」；listening 时直接提交（§3.4.10） |
| 状态只给语气词，模型会不会「不知道她累了」 | 不成立 | 身体感受一句已表达；注入数值会导致复述，取舍正确（§3.3.5） |
| 16 hex 的 turn_id 会碰撞 | 不成立 | 64 bit，2000 条/日，生日碰撞可忽略；只在同 sid 内比较（§3.2.1） |
| 日志不含正文会难排障 | 部分成立 | 默认不打正文；用户显式开 debug 才落样本且 24h 自动删（§3.7.8） |
| 卸载不删 data/ 会留隐私 | 部分成立 | 提供「导出后清空」显式动作；理由是她的资产不是缓存（§3.7.8） |
| trigram FTS 谁来维护 | 成立 | 鱼脑写入时同步 + 一致性断言自动重建；插件不写库（§3.2.4） |
| 「定稿」里全是 [推断] 的延迟数字 | 部分成立 | 定稿=设计定稿；数字标注 + 明确「必须埋点校准后回填」（§3.4.3） |

### R11 · 对 R10 修复的再质疑

| 质疑 | 是否成立 | 处置 |
| --- | --- | --- |
| 状态基线会覆盖 LLM 的表情命令 | 不成立 | 仲裁表 L1<L2，命令永远高于基线（§3.5.3） |
| suspend 期间 SSE 分块继续到达会错位 | 不成立 | currentTime 冻结，已排程时间线一起冻结；新分块在 resume 后按 nextAt 续排（§3.4.5） |
| 看图不打断朗读，那她何时回应画面 | 部分成立 | 轮内排队；当前无生成时立即提交，视觉触发仍走正常 turn（§3.4.10） |
| belief 签署后 30s 缓存 + L1 冻结 → 用户改完没反应 | 不成立 | 设计本就要求「新会话/重载生效」，状态页明示（§3.1.2） |
| 幂等键含 assistant 文本，若被编辑则不幂等 | 部分成立 | 以最终落库文本为准；已 acked 的轮次不再重放（§3.2.1） |
| 折叠 context 行看不到图，产品体验变差 | 成立（无法两全） | 预览放通话窗口；聊天流只留一行说明（§3.4.10） |

### R12 · 收敛检查

仍存的候选改进及处置：
- 「向量召回今天就上」——鱼脑已有 hybrid；P1 触发条件是「库 >2000 条或自测 recall@5 <0.8」，现在上没有收益。
- 「让模型直接输出表情 token（airi 式）」——本机模型无 Expressions，只能参数映射；token 方案要有 exp3 才能用，暂不做。
- 「全双工（Moshi 式）」——需端到端模型，级联架构不可得，不做。
- 「自适应打断（STT 词级时间戳）」——当前供应商无词级时间戳，Tier B 不做。
- 「把图片直接 inject 而不 admitPromptContent」——会绕过每消息图片配额，不做。

**R12 结论：四个模块内已无「成立且值得现在做」的改进点；剩余项均被显式拒绝或标为 P2。**
## 7. 剩余假设与风险

| # | 类型 | 内容 | 影响 | 如何消除 |
| --- | --- | --- | --- | --- |
| 1 | [已核实·关闭] | Agent 暴露 cancel(cause, options)（runtime-types.ts:205-213），keepInbox:true 保留待处理工作；插件 ctx 可通过 inject:['agents'] / ctx.get('agents') 取到同一 Agent（dsh-agent/src/index.ts:648-650，dsh-goal-round-driver 实证）。L3 可实现 | L3 不再是不确定项；缺 agents 能力时退化为 L1/L2 | — |
| 2 | [事实+未实测] | MiMo ASR 文档有「非流式调用」与「流式调用」两节（mimo.mi.com Speech-Recognition.md，本轮抓取），说明供应商侧存在流式入口；但**是否返回 incremental partial、首字延迟多少未实测** | Tier A 能否解锁（≤1.5s 目标） | 写一个 20 行探针测 partial 首字与最终一致性；不达标就停在 Tier B |
| 3 | [假设] | 浏览器 echoCancellation 在常见外放设备上够用；3.0s 热身能覆盖 AEC 收敛 | 不够时出现自激打断 | 通话中统计「1s 内打断 ≥3 次」触发严格半双工 |
| 4 | [假设] | 鱼脑 consolidate 在本机负载下分钟级完成，且能实现 /api/turn 幂等 | 记忆滞后或重复 | 鱼脑侧加唯一约束（turn_id）与 SLA 日志 |
| 5 | [未核实] | MiMo TTS/ASR 单价与配额 | 成本估算 | 以官方价目页为准，本文只给用量上限 |
| 6 | [假设] | 宿主 agent.followup 只接受 user 角色（host-integ 调研引 dsh-agent README）；cue 文本必须写成机器事件而非角色台词 | cue 文案设计 | 已按此写 §3.6.2 |
| 7 | [风险] | 打断后宿主 turn 继续跑完，留下「用户没听到的完整回复」 | 上下文与真实听到的不一致 | 记 assistant_played_ms + 消息旁标注；无法从外部消除 |
| 8 | [风险] | 人格/记忆同处 data/，机器故障一起丢 | 不可恢复 | 属既有备份议题；建议把签订后的 persona 与 livingmemory.db 纳入每日快照 |
| 9 | [假设] | 外部项目的源码行号（Pipecat/LiveKit/Graphiti/MemoryOS/mem0/AIRI）取自 2026-12-16 抓取，上游变动会漂移 | 引用核对 | 引用机制不引用行号判断；需要时按仓库当次版本复核 |
| 10 | [事实] | 附件在 DSH 中**永不自动删除**，图片超限（默认 50 张/请求）会被 compaction-image-offload **不可逆**替换成占位文本（dsh-attachment README） | 看图积累会推高每次请求的图片数并触发卸载 | 帧缩到 <200KB、同画面 hash 去重、每轮 ≤1 帧；不想留档时不 saveImage 只写 caption（§3.4.10） |
| 11 | [事实] | 宿主 API 取自 DSH 0.3.0-rc.2 安装包（ctx.agents、saveImage、section 冻结语义），rc 版本可能变化 | 升级后能力面可能失效 | 能力探测 + §3.7.1 拒载 + engines.dsh + health 返回能力快照（§3.7.8） |
| 12 | [假设] | 表情映射数值未真机标定；仓库 sad 预设 AngleY 符号与官方方向可能相反 | 表情方向错比没有表情更伤 | life.emoji 默认关闭；6 状态 × 6 参数人工验收一次后开（§3.5.4） |
| 13 | [未核实] | 鱼脑 hybrid recall 的实际召回质量（无标注集）；bge 模型在目标 CPU 的编码耗时未测 | P1 升级触发条件没有基线数 | 20–30 组中文 query-episode 对自测 recall@5/MRR（§3.2.4） |
| 14 | [未核实] | 中文 FTS5 trigram 在本机未建表验证（只核实 SQLite 3.53.4 支持 trigram 文档） | P1 加速方案需实测确认 | 建 memory_fts_v2 后抽样 10 条 MATCH 验证再切开关 |

## 8. 实施分期与验收

分期原则：先修「会丢数据 / 会整插件挂 / 会换人」的三类 P0，再补体验与观测，最后做演化与扩展。

### 8.1 P0（正确性，先做）

| # | 改动 | 改动面 | 验收（可执行） |
| --- | --- | --- | --- |
| 1 | inject 收紧为 4 项核心；llm/attachments/credentials/webServer/agents 改动态注入；capabilities 工具 | 插件 src/index.js | 假宿主只给 4 项核心时插件仍加载、工具可调、注入生效；缺 webServer 时路由面关闭且无抛错 |
| 2 | 配置 fail-closed：解析失败不回落 DEFAULTS；file lock + 临时文件 + rename + .bak + 读回 | 插件 src/config.js | 坏 JSON → 保存被拒、原文件字节不变；并发 20 次 saveConfig 后 JSON 完整 |
| 3 | 理智模式叠加：section.js 返回 人格+契约(+RATIONAL_CONTRACT)；理智轮次照常记账（mode） | 插件 src/section.js、index.js | 两种模式渲染对比测试含 identity hash；压缩重取后仍含人格；理智轮次进 outbox |
| 4 | outbox + 幂等键 + 游标重放 + 可见性 | 插件 index.js、新 src/outbox.js；鱼脑 /api/turn | 杀进程重启后未投递条目全部重放；同 turn_id 投 2 次只落 1 条 |
| 5 | pre-step 800ms 预算 + 熔断 + stale cache（冷启动 1.5s 一次） | 插件 index.js | 把鱼脑端口指死，单步耗时 ≤800ms 且注入降级文本，对话可继续 |
| 6 | primary session + takeover + lease 合并 | 插件 index.js、client.js | 第二会话绑定需确认；非 primary 注入字数 = 0；通话互斥 409 |
| 7 | cue 模型：鱼脑只写 cue；插件 followup 投递；legacy 兼容计数 | 插件 index.js；鱼脑 standalone_webchat.py | 发 2 条同 cue id 只触发 1 次发言；cue 文案不含角色台词；记忆标 source=proactive |
| 8 | 打断三层（0.5s 门限、2s 恢复、截断记录、gen/cancel） | 插件 client.js、index.js | 播放中开口 → ≤1 分块内停；500ms 咳嗽不打断；2s 内无后续恢复播放；账本含 played_ms |
| 9 | 契约测试：单脑白名单、能力一致性、人格 4 断言 | 插件 tests/ | node --test 全绿；注入 grep 断言 White-list 生效 |

### 8.2 P1（体验与观测）

| # | 改动 | 改动面 | 验收 |
| --- | --- | --- | --- |
| 10 | 记忆 schema 迁移（tier/source/mode/valid_from/valid_to/source_episode_ids/heat/last_access）+ 渲染器（时间归一、≤5 条、≤600 字、方括号行） | 鱼脑迁移脚本；插件 memory 渲染 | 跨天召回输出「昨天 HH:MM」；超 5 条被裁；不出现「我：…她：…」直贴 |
| 11 | 6 个 metrics 事件 + injections/calls 审计文件 + 诊断页签 | 插件 | 一通 3 轮通话后 metrics 有 6 类事件；injections 可离线断言前缀 hash 稳定 |
| 12 | Tier A 评估：MiMo 流式 ASR 探针；达标才把通话通道升级为单 WS | 插件 client/index/voice | 探针数据：partial 首字 <300ms 且最终一致；否则记录不升级 |
| 13 | 视频「按需看一眼」：单帧 768px、1 帧/2s、≤30 帧、7 天保留、显式开关 | 插件 client/index、media | 帧作为附件进入会话；不写为「用户说」；关闭后不再采集 |
| 14 | 降级矩阵 UI 文案与状态 | 插件 client | §3.7.4 每行有对应可见文案 |

### 8.3 P2（演化与扩展）

| # | 改动 | 说明 |
| --- | --- | --- |
| 15 | 人格签署工具：propose → 人工签 → beliefs.active/history 追加 | 复用现有 schema；先做文件/CLI，再做 UI |
| 16 | 跨设备 WebRTC（手机麦/电脑音箱） | 仅在提出需求时做 |
| 17 | 垫音（首块 >700ms 先播「嗯」）、SQLite outbox、1fps 连续视频可选 | 收益明确但不影响正确性 |

## 9. 自检记录

- **占位符检查**：全文检索 5 个占位关键词（清单在自检脚本里，正文不复述）→ 0 命中；「占位」2 处均非文档占位（Live2D 模型缺失时的 SVG 占位图、OLLV 的 [<insert_emomap_keys>] 表情占位标签）。检索方式：node 读文件逐行关键词过滤。
- **结论回查（随机抽 3 条）**：
  1. 「顶层 inject 是 7 项硬依赖，任一缺失整插件不加载」→ 回查 `dsh-plugin/lysmor-companion/src/index.js:45` 原文：export const inject = ['tools','connection','systemPrompt','commands','llm','attachments','credentials'] ✓。
  2. 「宿主有取消进行中 turn 的会话级原语」→ 回查 app.asar 内 `dsh/node_modules/@deepseek-ai/dsh/docs/subsystems/session.md:1258-1262`：@Remote('cancel') cancel(request: SessionCancelRequest) "Cancel one active Agent turn without dropping its pending inbox." ✓（插件侧可达性已标 [不确定]）。
  3. 「配置损坏会被 DEFAULTS 覆盖」→ 回查 `src/config.js:165-180`：loadConfig catch 后回落 DEFAULTS，saveConfig 写回合并结果 ✓。
- **外部引用核对**：LiveKit 参数（0.5s/2.0s/3.0s/aec_warmup 3.0s）与 Pipecat VAD 参数均来自子代理实际抓取的仓库源码行号；抓取失败项（Pipecat 文档站 404、OpenAI 文档页 403、Graphiti raw 超时）已在 §4 末尾列明，未用于结论。
- **未改代码**：本轮仅改 docs/（新增本文 + 旧文档首行取代指针），未修改 src/、tests/ 或任何运行时代码。
- **本轮（R9–R12）追加自检**：
  - 占位符检查复跑：同一组 5 个占位关键词 → 0 命中。
  - 结论回查（新增 3 条）：
    1. 「鱼脑已有 hybrid 召回与 recency/importance 修正」→ 回查 runtime/fish_runtime/lifekernel/memory_recall.py:249-315：_apply_recency_importance 与 recall(query, limit, mode in ("fts","substring","hybrid")) ✓。
    2. 「取消可经 ctx.agents 触达」→ 回查 app.asar!/dsh/node_modules/@deepseek-ai/dsh-api-session-controller/src/commands.ts:550-568：const agent = this.ctx.agents.get(request.sessionId) → agent.cancel({ kind: 'user' }, { keepInbox: true }) ✓；dsh-plugin/lysmor-companion/src/index.js:2508 已有 ctx.agents 注释 ✓。
    3. 「FTS 表与 documents 不同步」→ 回查实库：livingmemory_memories_fts = 15 行、documents = 25 行、MATCH '醒' = 0 ✓（SQLite 3.53.4，只读）。
  - 外部引用回查：Live2D 标准参数范围取自 docs.live2d.com/en/cubism-editor-manual/standard-parameter-list/（本轮抓取原文：ParamAngleX -30 0 30、ParamMouthForm -1 0 1 等）✓；SQLite trigram tokenizer 存在性取自 sqlite.org/fts5.html 目录 ✓；LongMemEval/bge 数字来自子代理抓取的论文/模型卡原文，标 [事实]。
  - 未核实项均已列在 §7 与各节，不作结论使用。


## 10. R13 验证记录（只读取证 + 修正，2026-12-16 21:10）

### 10.1 取证范围与方法

- 仓库代码旁证：dsh-plugin/lysmor-companion/src/ 的 index.js、config.js、section.js、persona.js、memory.js、bridge.js、voice.js、live2d.js；并运行了 node --test tests/（113/113 通过，作为基线）。
- SQLite 实库只读：data/livingmemory/livingmemory.db（documents / FTS 表 / metadata）。
- 数据文件只读：data/state/persona/*、data/state/house-state.json。
- DSH 宿主取证：D:/DSH/resources/app.asar 内 dsh/node_modules/@deepseek-ai/* 的源码与 README（子代理 + 本会话 grep 交叉核对）。
- 外部资料：W3C Web Audio 规范、MDN AudioContext.suspend、Live2D 官方标准参数表、SQLite 3.34.0 release log 与 fts5.html、MiMo 官方 TTS/ASR 文档、pixi-live2d-display 0.4.0 源码、Live2D CubismWebFramework 源码。
- 判定口径：成立 / 部分成立（含需修正） / 不成立。所有「不成立」均给出第一性原理的替代方案并写入正文。

### 10.2 逐条判定（27 条）

| # | 断言（摘要） | 判定 | 证据 | 处置 |
| --- | --- | --- | --- | --- |
| V1 | 顶层 inject 7 项任一缺失整插件不加载 | 成立 | cordis registry.ts:105（required services）、fiber.ts:639-667（缺依赖保持 PENDING，不执行 apply） | 收敛 inject 为 4 项并动态注入（P0-6） |
| V2 | section 每会话组装一次并冻结，compaction 才重取 | **不成立** | dsh-system-prompt/README.md:80：每 proposed step 调 assemble；重试复用 assembly；compaction 后首个 attempt 重建 system head；未变化 section 不追加（admission.ts:87-147） | 重写 §3.1.2、§3.1.3、§3.3.2、§0；新增「模式切换残留」处理 |
| V3 | agent/pre-step 可 await next() 拿 decision 并写 messages | 成立 | runtime-types.ts:351（事件签名）、139-146（PreStepDecision）；practices.md:16 要求 spread 保留 startsRequestSeries | §3.3.2 改为 spread 写法 |
| V4 | agent/turn-stopping 在 turn 结束前触发 | 成立（仅正常收口） | runtime-types.ts:401-418；agent.ts:378-380；错误/取消路径走 catch 不触发 | 记账兜底补「取消/失败分支走 assistant/message + 标记 partial」 |
| V5 | agent/assistant-stream 帧含 start/chunk/end | 成立 | runtime-types.ts:155-188；agent.ts:462-468（transient 事件，不可回放） | 照用 |
| V6 | L3 取消可达 | 成立 | Agent.cancel(runtime-types.ts:205-213)、keepInbox 保留 inbox；sessionController 同路径；插件需 agents 能力（runtime-types 声明 Context.agents，agent/src/index.ts:648-650） | §3.4.5 L3 由「可选/不确定」改为「可实现，前置 agents」；§7 第 1 条关闭 |
| V7 | ctx.attachments.saveImage / admitPromptContent | 成立 | attachment/src/index.ts:186、135-157；types.ts:127-133 | 照用；图片先 saveImage 再构造 image 块 |
| V8 | source.kind !== user 渲染为折叠 context 行，图片不显示缩略图 | 部分成立 | message.ts:96-157：非 user 走 context（waking 触发走 turn-trigger）；ContextInjectionRow 折叠只显示 label/summary；ContextBody 展开 text 用 pre、非 text 落 JSON 块 | 修正 §3.4.10 的 UI 描述（折叠不显示正文；展开非 text 是 JSON 不是缩略图） |
| V9 | ctx.inject([...], cb) 动态注入，缺失不抛错 | 成立 | cordis registry.ts:166-176、300-302；fiber.ts:639-667（缺失保持 PENDING） | P0-6 照此实现 |
| V10 | engines.dsh 被宿主读取并拒绝不匹配 | 成立（profile/preset/install 边界） | app-boot/plugin-compatibility.ts:55-61；plugin-manager/operations.ts:373-380 | package.json 补 engines.dsh；注明第三方 embedder 不经过该 preflight |
| V11 | turn-stopping 直接 await recordTurn，失败只进内存 cache | 成立 | index.js:650-668（cache.fishSyncError，进程重启即丢） | P0-1 outbox |
| V12 | 理智模式 section 只返回 RATIONAL_PROMPT，pre-step 跳过取数 | 成立 | section.js:78；index.js:364-369 | P0-2 叠加改造 |
| V13 | 鱼脑用自有 prompt 经插件代理生成对话/主动消息 | 成立 | standalone_webchat.py:580-610（自拼 persona/mood/address/activity）、llm_config.json api_base 指向 /__lysmor-companion/llm/v1、_push_append(reply) | P0-3 cue 模型 |
| V14 | pre-step 每步 await 网络取数，失败才降级 | 成立 | index.js:374-381；bridge.js FRAGMENT_TIMEOUT_MS=2500（不是 3s/30s/60s 那组） | 800ms 预算 + 熔断（P0-4） |
| V15 | config 解析失败回落 DEFAULTS，保存时覆盖原文件 | 成立 | config.js:165-180（loadConfig catch→DEFAULTS；saveConfig 合并后 rename 写回） | P0-7 fail-closed |
| V16 | L1 实测 1307 字符 | 实测 1309（persona 821 + 分隔 2 + rules 486） | node 直接 import persona.js/section.js 计算 | 全文改 1309，预算仍成立 |
| V17 | 现状人格渲染把性格数值与信念置信度写进提示词 | 成立 | persona.js renderPersonaCard：- 温柔度：0.78、- 信念（0.90） | 设计 §3.1.1 要求去数值；列为开发项 |
| V18 | traits.json 每项有 base_value/status/history | 成立，但结构为 {schema_version, signed:{...}} | 实测 data/state/persona/traits.json | 修正 §3.1.4 示例加 signed 包裹 |
| V19 | FTS 15 行 / documents 25 行，MATCH 醒 与 我醒了 均 0 | 成立 | sqlite3 只读实测（2026-12-16） | P0 用 LIKE；P1 trigram 需 ≥3 字符（见 V24） |
| V20 | documents.metadata 已含 source/importance/status/mood_snapshot | 成立 | 实库最新行 metadata keys：at/channel/create_time/importance/mood_snapshot/source/status | §3.2.2 不改表结构 |
| V21 | 居所状态源 data/house/state.json {room,floor,since,lights} | **不成立** | 实际文件 data/state/house-state.json：{clock,window,her:{room,room_name,activity,since,asleep,nap,pos,...},env:{lamp,tv,video},mood:{...}}；无 floor/lights | 修正 §3.3.3 路径、字段与映射 |
| V22 | 迁移 SQL UPDATE ... json_set(metadata, ...) WHERE json_extract(metadata,tier) IS NULL | **有缺陷** | sqlite 实测 json_set(NULL,$.a,1) 返回 NULL（不是 {}） | 改为 json_set(COALESCE(NULLIF(metadata,''),'{}'), ...)（已写入 §3.2.2） |
| V23 | TTS 流式仅 preset（mimo-v2.5-tts）可用，design/clone 不支持 | 部分成立 | MiMo 官方文档：design/clone 接受 stream=true 但降级为兼容模式，全部推理完成后一次性返回；只有 mimo-v2.5-tts 低延迟流式；流式格式 pcm（24kHz PCM16LE mono） | §3.4.3/§4 表述改为「降级为一次性返回」，不写「不支持」 |
| V24 | MiMo ASR 流式存在但 partial 首字是否 <300ms 未实测 | 成立（未核实项保持） | 官方 API 有 stream=true 与 delta.content；文档无 partial 语义/首字延迟数值 | Tier A 维持条件目标；升级 WS 前必须写探针 |
| V25 | WebAudio suspend 冻结 currentTime，已排程 source 可恢复 | 成立 | W3C Web Audio 规范 suspend()/resume() 原文；MDN | §3.4.5 保留专用 AudioContext suspend/resume 方案 |
| V26 | Live2D 标准参数范围（Angle±30、Body±10 等） | 成立 | docs.live2d.com 标准参数表；补充：EyeOpen 默认 1、Brow±1、MouthForm±1、MouthOpenY 0..1、Breath 0..1；官方允许以 0.1 单位扩展超界 | §3.5.4 数值保留 |
| V27 | pixi 每帧顺序（saveParam 开头、coreModel.update 结尾）与 repeat 越界 wrap | 部分成立 | pixi-live2d-display@0.4.0 Cubism4InternalModel.ts:184-227：motionManager.update 在 saveParameters 之前；eyeBlink 仅 !motionUpdated；update 后还有 loadParameters；CubismWebFramework setParameterValueByIndex：repeat→wrap、否则→clamp；wrap 会在边界跳变 | 修正 §3.5.2 顺序描述；保留「用模型上报 min/max 自行 clamp」 |

### 10.3 失败项的第一性原理替代方案

**V2（section 语义）**：原设计假设「section 冻结在绑定时，压缩后才重取」，据此推出「压缩前后两套人格」并要求补偿。事实是该假设不成立：宿主每 step 重新求值、变化才追加、重试复用、压缩后重建 head。第一性原理看，问题只剩两个真实命题：
1. 人格在任何模式、任何装配状态下都必须在场 → 结论不变：L1 = 人格 + 契约，理智只追加；此时压缩前/后人格都在，无需补偿。
2. append-only 导致模式切换留下旧契约 → 替代方案：section 文本保持确定性（同模式逐字相同，未变化即不追加）；切换后由 pre-step 的 volatile 首行声明当前模式与「旧契约不再适用」，每轮保留，压缩后自然消失；插件缓存首次渲染结果避免同一模式下文本抖动。已写入 §3.1.2/§3.1.3。

**V21（居所状态）**：原路径不存在（find data -iname *house* 只命中 data/state/house-state.json）。替代：直接读既有 house-state.json 的 her.room_name / her.activity / env.lamp / her.asleep；不可达则不注入；不渲染不存在的 floor。已写入 §3.3.3。

**V22（迁移 SQL）**：json_set 对 NULL 输入返回 NULL，按原 SQL 执行后 metadata 为 NULL 的行原样不动，而 WHERE 又恒真，形成静默空转。替代：COALESCE(NULLIF(metadata,''),'{}') 后再 json_set；WHERE 用同一表达式保证幂等。已验证 sqlite 行为并写入 §3.2.2。

**V8（看图 UI）**：原设计把非 user 消息笼统写成「折叠 context 行、只渲染 text」。实际折叠态只有 label/summary、展开后 text 以 pre 渲染、图片块落为 JSON。替代：保留「不进用户气泡」的结论，但 UI 预期改为「聊天流不期待缩略图；预览放通话窗口」，并说明 waking 触发走 turn-trigger。已写入 §3.4.10。

**V23/V24（MiMo）**：TTS 侧修正措辞为「design/clone 流式降级为一次性返回」；ASR 侧不把 stream 存在等同于可用 partial，Tier A 解锁条件加入「探针实测增量语义与首字延迟」。

### 10.4 内部一致性修正（非取证，由数字/逻辑自检发现）

| 项 | 原文问题 | 修正 |
| --- | --- | --- |
| Tier B p90 | 分项和 4.2s，目标却写 ≤4.0s | 目标改 ≤4.2s（§3.4.3） |
| L2 预算 | 总预算 1200 与单条上限 1500 并列易误读为矛盾 | 明确 1200 是渲染后硬门限，1500 是输入单段护栏（§3.3.1） |
| outbox 重试 | 「12 次 ≈ 1 小时」与 1/4/15/60 退避不符（实际约 8 分钟） | 改为「退避 1/4/15/60 封顶，重试窗口 60 分钟」（§3.2.1） |
| 端点静音 | §3.4.3 写 0.6–0.8s，§3.4.4 写 0.5s | 统一默认 600ms、可配 500–900ms（§3.4.3/§3.4.4） |
| L1 分项上限 | 上限之和 1040 + 契约 486 > 1400 | 收紧为 360/100/100/150/150=860，合计 ≤1386（§3.1.1） |
| TTS 配额折算 | 500×100 字写「约 5 小时」 | 按 4.5 字/秒约 3 小时（§3.7.5） |
| turn_id | 未规定 assistant 文本规范化 | 增加 norm=CRLF→LF+trim（§3.2.1） |

### 10.5 验证结论

- 27 条断言：成立 21 条、部分成立 3 条（V8/V23/V27）、不成立 3 条（V2/V21/V22）。
- 三处不成立均已给出第一性原理替代并写回正文；六处部分成立按证据修正表述；其余内部一致性 7 项已改。
- 结论：设计在四个模块（人格与角色、记忆与上下文、实时语音/视频、DSH 集成）上无遗留的伪证前提；剩余不确定项已收敛为 §7 的 [未核实]/[假设]，且都附了消除手段。

## 11. 实施记录（P0-8 打断三层，2026-12-17）

| 层 | 状态 | 落点 |
| --- | --- | --- |
| L1 客户端 | 已实现 | `src/client.js`：首帧 duck（音量 0 + AudioContext.suspend 冻结播放位置，不清队列）→ 连续有声 ≥500ms suspend（起 2s 计时）→ 2s 内静音 resume（200ms 线性恢复）→ 2s 后仍有语音 commit（清队列 + gen++）。AEC 热身 3s 内不判打断；连续有声 <400ms 视为 backchannel，只 duck。`installBargeIn` 的 pointerdown/keydown 仍是硬取消（立即 stop，不等 2s）。 |
| L2 服务端 | 已实现 | 新增 `POST /__lysmor-companion/interrupt`：`cutSpeech(sid)` 把该会话未播队列替换为 `{cut:true}`，浏览器下一次轮询（400ms 内）停播并丢未播；`/voice/queue` 的 cut 逻辑复用既有实现。 |
| L3 宿主 turn | 已实现（可退化） | 同一路由尽力调用 `ctx.get('agents').get(sid).cancel({kind:'user'},{keepInbox:true})`；能力缺失/调用失败时返回 `cancelled:false` 并附 `why`，不假装取消。 |

截断语义：真打断时客户端上报 `played_ms`（按 WebAudio 已推进时长累计，suspend 冻结 currentTime 所以包含冻结前的播放量，按总时长截断上限），宿主写入 `cache.played[sid]`，`agent/turn-stopping` 把它作为 `assistant_played_ms` 写进账本后清除；弹窗提示「已打断（只念到 Xs）」。消息本身不删、不改，`assistant_played_ms` 只记录「她念到哪」。

对齐 OpenAI Realtime 的 truncate 语义（[realtime-conversations](https://platform.openai.com/docs/guides/realtime-conversations)）：它用 `conversation.item.truncate` 把未播部分从对话里移除，模型因此知道「说到哪」。本设计不改历史，改为`interruptNote`——被投诉/打断后的**下一轮一次性**注入「你上次开口只播出去 X 秒…没有说出口」，消费即删、10 分钟过期（`tests/interrupt-note.test.mjs`）。

纯函数与防漂移：新增 `src/barge.js`（`BARGE_DEFAULTS = {minVoiceMs:500, resumeMs:2000, warmupMs:3000, backchannelMs:400}` + `createBargeMachine`）。浏览器端不能 import ESM，`client.js` 内置等价的 `createBargeLocal`；`tests/barge.test.mjs` 读取 client.js 比对四个门限常量，任一侧改动即红。

验证：`node --test tests/` = **125/125**（新增 barge 5 例；`runtime-apply.test.mjs` 新增 `/interrupt → played_ms → outbox 账本` 端到端 1 例）。未做真实浏览器听感验证（需要麦克风/扬声器与 AEC 环境），本段只证明接线与数值语义。

### 实施状态（2026-12-17，P0 第二棒）

| 设计项 | 状态 | 落地位置与证据 |
| --- | --- | --- |
| §3.6 cue 模型 | 已实现 | `src/cue.js`（normalize / cuePrompt / gate）+ `POST`·`GET /__lysmor-companion/cue` + 鱼脑 `_push_append(kind=…, facts=…)`；冷却与让位状态落盘 `cue-state.json`；legacy 文本照投并计数 `cue.legacy`。`tests/cue.test.mjs` 4 例 + `tests/test_cue_push.py` 3 例 |
| §3.7.2 单脑枚举与契约 | 已实现 | `src/single-brain.js`（SPEAK_SITES W1/W2/W3 + `classifyLlmPurpose`）；代理路由 `purpose=dialogue` 直接 403 并计数 `llmProxy`；`tests/single-brain.test.mjs` 5 例（含跨仓库断言：鱼脑不再生成正文） |
| §3.2.3 / §3.2.4 时间归一与预算 | 已实现 | `src/timefmt.js`（parseTs / relTime / stampShort）+ `renderMemoryContext` 硬限 ≤5 条 / ≤600 字符（超限显式注明）+ `renderRecall` 带 `[MM-DD HH:MM]`；`tests/timefmt.test.mjs` 5 例 |
| §3.2.2 metadata 键迁移 | 已实现 | 鱼脑 `_life_memory_record` 写入 tier / mode / valid_from / valid_to / source_episode_ids / heat / last_access；`code/tools/migrate_memory_meta.py` 迁移存量（真库 25 行已迁移，备份 `livingmemory.db.bak-metamigrate`）；`tests/test_memory_meta.py` 2 例 |
| §3.4.5 打断三层 | 已实现（服务端） | `/interrupt` 记 `played_ms` + `cutSpeech` + `agent.cancel`；客户端 `SPEECH.suspend/resume`、`cut` 停播；未做真机听感 / AEC |

本轮活网（`http://127.0.0.1:51020`）实测发现并修掉三个只有真跑才暴露的缺陷：

1. `/cue` 的 body 解析写成 `JSON.parse(String(await readJsonBody(req)))` —— `readJsonBody` 已返回对象，`String({})` 得 `[object Object]`，于是合法请求永远 `400 bad-json`。改为直接用对象并校验空 / 数组。（单测原本只覆盖 403 路径，故漏过；已补「POST 真跑」用例。）
2. §3.2.2 原迁移 SQL 对 `metadata=''` 抛 `malformed JSON`（json_set 归一了、json_extract 没归一）。已改为 `json_valid` 守卫，设计文档同步 R14 修正。
3. 整段替换误删 `FIELD_BASELINE` / `_field_audit_update()`（与 plan-g §25.2 同一坑复现）：宿主 `/api/field-audit` 会 AttributeError。已恢复实现，并保留 `tests/test_route_wiring.py` 三条守门测试。

### 审计处置（2026-12-17，子代理设计对照：3 高 / 5 中 / 5 低）

| 编号 | 问题 | 处置 |
| --- | --- | --- |
| 高-1 | cue 无 id 幂等，同 id 可重复触发 | 已修：`createCueGate` 增 `firedIds`（落盘 `cue-state.json`，24h 剪枝）与 `hasFired`；`applyCueItem` 命中即计 `cue.duplicate` 并拒绝。 |
| 高-2 | 让位用「最后活动时间」（含她自己生成的步） | 已修：新增 `lastUserAt`，只在 pre-step 解析到非空用户文本时刷新；gate 只读它。 |
| 高-3 | 让位=丢弃，与「延后」语义不符 | 已修：让位项进 `pendingCues`（同 id 去重、上限 20、10 分钟与 ttl 双过期），`turn-stopping` 与轮询 tick 各 flush 一次。 |
| 中-1 | 草稿非空未观测 | 未做（P1）：插件没有草稿通道，客户端 `useInput` 状态不外发。要么加 `POST /draft {sid,len}` 节流上报，要么在设计里降级为「不可观测、不参与让位」。当前实现不依赖它。 |
| 中-2 | 无 primary 时投递目标不确定 | 已修：无 primary 且 cue 未指 sid → 直接 `no-primary` 拒绝，不再按 `lastActive` 猜会话。 |
| 中-3 | §3.2.4 召回预算 / heat 回写 / 混合排序 / 去重 / 远端 `memory_refs` 优先未实现 | 未做（P1）：现为 `ORDER BY id DESC LIMIT 5` + 字符预算；`memory_refs` 无消费端，鱼脑侧 refs 被丢弃。 |
| 中-4 | tier 渲染不分级（M1 承诺未「钉住」） | 未做（P1）：M0/M1/M2 渲染一致，新字段只写不读。 |
| 中-5 | L2 未按设计做 gen/cancel | 已知偏差：替代实现（`cut` 标记 + 客户端本地 gen）能停播，但服务端没有「丢弃旧 gen 待发分块」能力；按单端假设使用。 |
| 低 1-5 | at 缺省 / legacy 不过闸 / 无消息旁标注 / `__primary` 命名 / `inPlugin` 与 `urgency` 只写不读 | 记录不改：`__primary` 与既有 session-state 兼容；其余低优先。 |

验证：插件 `node --test tests/` = 144/144；Python unittest 272 OK。
