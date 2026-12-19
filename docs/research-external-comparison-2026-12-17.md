# 外系统对照调研（2026-12-17）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 目的：为 P0 四项决定（打断、主动性、记忆时间与分层、单脑边界）各找 1–2 个生产/开源实现对照，写清一致、差异、我们采纳什么、拒绝什么。
> 方法：当天联网检索 + 只读页面原文（`web_fetch` / `research`）。引用处用 Markdown 链接。检索日期 2026-12-17（Asia/Shanghai）。
> 限制：只做文档级对照，未逐个读源码；页面内容可能过期；对没有找到同类实现的点如实写「未找到」。

## 1. 打断（barge-in / interruption）

| 外部做法 | 关键事实 | 来源 |
| --- | --- | --- |
| LiveKit Adaptive Interruption Handling | 用模型分析声学信号区分「真打断」与「backchannel（嗯/对/好）」；不以固定时长或音量阈值为唯一依据；Python Agents v1.5.0+ / TypeScript v1.2.0+ 默认启用，可设 `interruption.mode = \"vad\"` 退回 VAD 判定 | [docs](https://docs.livekit.io/agents/logic/turns/adaptive-interruption-handling/)、[blog](https://livekit.com/blog/adaptive-interruption-handling) |
| OpenAI Realtime（WebSocket） | `input_audio_buffer.speech_started` → 立刻停播、丢弃排队音频、以毫秒记录已播时长 → 发 `conversation.item.truncate`（带 `item_id`、`content_index`、`audio_end_ms`）把未播部分从对话里移除；VAD 打断时服务端发 `response.done`（status=cancelled）；可用 `turn_detection.interrupt_response` / `create_response` 分别关闭自动取消/自动新建响应 | [realtime-conversations](https://platform.openai.com/docs/guides/realtime-conversations) |

**我们现在的做法**（设计 §3.4.5 + 本轮实现）：阈值分层（duck 0.5s → AudioContext.suspend 2s → 2s 后 commit），backchannel（<400ms）只 duck；`POST /__lysmor-companion/interrupt` 记 `played_ms`、清未播队列、`agent.cancel({kind:'user'},{keepInbox:true})`；历史不改写。

**结论**：
- 一致：打断时「停播 + 丢队列 + 记已播时长 + 取消当前响应」四件事都有。
- 差异：OpenAI 会用 `conversation.item.truncate` 把没播出去的部分从上下文里删掉，模型能区分「说过」和「只在文本里」；我们保留完整历史（DSH session 是事实源），代价是她下一轮仍会以为自己说了全部。
- 本轮采纳（已落地）：不改历史，改为**下一轮一次性注入**「你上次开口只播出去 X 秒就被打断…不要假设对方听见了全部」（`interruptNote`，消费即删，10 分钟过期）。见 `tests/interrupt-note.test.mjs`。
- 拒绝：像 OpenAI 那样在会话层截断历史——会破坏 DSH session log 的不可变性与复盘的完整性；P1 若要更贴近截断语义，写一个只读派生视图，而不是删记录。

## 2. 主动性（proactive / schedule / cue）

| 外部做法 | 关键事实 | 来源 |
| --- | --- | --- |
| Letta Schedules | 一次性或周期性的「prompt」到点注入 agent；agent 可以自己建 schedule；云沙盒 / 本地电脑 / 当前会话本地三种执行位置；目标电脑离线则该次失败（`TARGET_DEVICE_UNAVAILABLE`），不回退云沙盒 | [schedules](https://docs.letta.com/configuration/schedules/index.md) |
| Letta Code 总述 | 主动 agent、跨 Telegram/WhatsApp/Slack 等渠道；git 版本化的记忆文件系统（MemFS）；sleep-time 子代理做反思与记忆整理 | [llms.txt](https://docs.letta.com/llms.txt) |

**我们现在的做法**（§3.6）：鱼脑只产出结构化 cue（`kind/urgency/facts/ttl/cooldown_key`，不含正文），插件在 primary + 非通话 + 非 turn 进行中 + 用户 10s 内没说话时才投；正文由 DSH 会话用同一 L1 生成；30 分钟同 key 冷却；ttl 过期丢弃；无 facts 的旧文本按 legacy 照投并计数。

**结论**：
- 一致：「到点把一段话交给同一个大脑生成」——Letta 的 schedule prompt 与我们的 cue 同源（只给由头，不给对话正文）。
- 差异：Letta 的 schedule 由 agent 自建且可执行任意 prompt；我们把闸门（冷却/让位/过期/primary）放在插件侧，鱼脑绕不过去；cue 有明确 `ttl` 与 `cooldown_key` 两个可控字段。
- 未找到：开源项目里「cue 不含正文、正文必须由宿主会话生成 + 调用点白名单契约测试」这一整套没有看到等价实现；这是本设计自己的增量（应视为自定契约，不能拿它去要求别人）。

## 3. 记忆：时间归一与分层

| 外部做法 | 关键事实 | 来源 |
| --- | --- | --- |
| Graphiti（Zep） | 面向 agent 的 temporal context graph：追踪事实随时间变化、保留来源（provenance）；事实用 valid / invalid 时间区间表达，而不是覆盖 | [github](https://github.com/getzep/graphiti) |
| MemoryOS（北大） | 三级存储（short / mid / long-term personal memory）；short→mid 按对话链 FIFO，mid→long 用分段页组织；论文报 LoCoMo F1 +49.11%；heat 更新公式被本设计 §3.2.4 借鉴 | [arXiv](https://arxiv.org/html/2506.06326)、[docs](https://bai-lab.github.io/MemoryOS/docs) |

**我们现在的做法**（§3.2.2–§3.2.4）：`documents.metadata` 里加 `tier/mode/valid_from/valid_to/source_episode_ids/heat/last_access`，不改表结构；渲染时用 `relTime` 生成「今天/昨天/N 天前/N 周前/YYYY-MM-DD」；条数 ≤5、字符 ≤600；`heat` 默认 0.2。

**结论**：
- 一致：存储绝对时间、渲染才相对化；双时态（valid_from/valid_to）与 Graphiti 的 valid/invalid 同思路，但我们落在 JSON 字段而不是图边。
- 差异：Graphiti 建的是图（实体 + 关系边，可溯源）；我们是扁平 documents + metadata，溯源只到 `source_episode_ids` 数组，没有实体图。
- 拒绝（当前阶段）：引入图存储——documents 只有 25 行，收益低于复杂度；设计文档也把向量/图召回放到 P2。
- 注意：MemoryOS 的三级存储与我们的 `tier` 不是同一语义：它的 short/mid/long 是存储层，我们的 M0/M1/M2 是「普通记忆 / 承诺与边界 / 派生」。文档里不要把两者混写。

## 4. 单脑边界（谁能生成她的话）

| 外部做法 | 关键事实 | 来源 |
| --- | --- | --- |
| Letta | agent 可改写自己的上下文/系统提示与技能，强调自适应；没有外部的「发言调用点白名单」概念 | [github](https://github.com/letta-ai/letta) |

**我们现在的做法**（§3.7.2）：`src/single-brain.js` 枚举 W1/W2/W3；代理路由按 `purpose` 分类，`dialogue/chat/reply` 直接 403；契约测试从源码里数 `llm.stream(` 与 `.followup(` 各只允许一处（扫描前剥注释）。

**结论**：
- 未找到同类「枚举 + 源码扫描契约测试」的开源先例；这是本项目为「一个身体、一个声音来源」加的自定义门禁。
- 代价：白名单要求以后任何新增发言点都同时改枚举与测试，这是有意的摩擦；
- 风险：契约测试基于源码正则，重构改名会误报或漏报；已用「剥注释后计数 + 运行断言」降到最低，但不等价于类型系统。

## 5. 采纳 / 拒绝 / 待定

| # | 事项 | 判断 | 依据 |
| --- | --- | --- | --- |
| 1 | 打断后下一轮告知「只念到 X 秒」 | 采纳并已落地 | OpenAI 用 truncate；我们改历史不可取，用一次性提示对冲 |
| 2 | 历史层截断（删未播部分） | 拒绝 | 破坏 DSH session 不可变；P1 可做只读派生视图 |
| 3 | 打断改由模型判 backchannel（LiveKit 式） | 待定 | 需要额外模型与音频；当前 400ms 时长启发式已在 barge.js，先收集误判数据 |
| 4 | 给 agent 自建 schedule（Letta 式） | 待定 | 与「鱼脑确定性触发 + 插件闸门」冲突；若采纳必须先把闸门搬到可信侧 |
| 5 | 图记忆 / 实体溯源（Graphiti 式） | 拒绝（P0/P1） | 数据量小（documents 25 行），收益低；P2 再评估 |
| 6 | 三级存储（MemoryOS 式）与我们的 tier 区分 | 采纳（文档澄清） | 语义不同，避免混写 |

## 6. 复现方式

- 页面抓取：`web_fetch` / `research`（2026-12-17）
- 本地对照实现：`src/barge.js`、`src/cue.js`、`src/single-brain.js`、`src/timefmt.js`、`src/memory.js`
- 测试：`tests/barge.test.mjs`、`tests/cue.test.mjs`、`tests/interrupt-note.test.mjs`、`tests/single-brain.test.mjs`、`tests/timefmt.test.mjs`
