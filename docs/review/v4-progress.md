# v4 重构 · 实施进度台账
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)（追加式台账，早期快照以文末最新条目为准）

> 对应方案：`docs/research/2026-12-17-system-refactor.md`（M0–M5）。
> 规则：每个任务「实施 → 独立审查（含变异负控）→ 修 blocker/high/medium → 再验」，审查报告落在 `docs/review/`。

## 基线（实施前，2026-12-17）

| 项 | 事实 |
|---|---|
| 单元测试（25 个文件，排除探针） | **152 pass / 0 fail** |
| 契约入口 `node --test tests/` | 145（M0 前） |
| 探针类测试 | `gui-panes-probe.mjs`、`measure-injection.mjs` **既有红/挂起**，不作为回归判据 |
| 工作区 | 401 个既有未提交改动（非本次），本次只按文件计增量 |

## M0 观测层

| 任务 | 实施 | 审查 | 结论 | 修复/状态 |
|---|---|---|---|---|
| M0-1 打点 `src/sys/metrics.js` + `/voice/timings` | impl-m0-1 | rev-m0-1（`m0-1-observability.md`） | **pass**（1 medium M-1） | 已修：`measure` 改 `safeRecord`（打点自身失败不掩盖原异常）+ 回归测试 + 变异负控；已登记 `tests/index.js`；设计文档路径消歧 |
| M0-2 `src/shared/events.js` + SSE `/voice/events` + 只读投影 | impl-m0-2 | rev-m0-2（`m0-2-events.md`） | **pass**（3 medium + 5 low） | 已修：`ts` 改单调；SSE 抽 `createSseHandler` 工厂 + `tests/events-sse.test.mjs`；连接上限 8 + 写缓冲 256KB 丢帧；`sys/resync` 事件（无 id）；`turn/end` 增发 `work/end` |
| M0-3 回放基线 `tests/replay/*` | impl-m0-3 + 两轮返工 | rev-m0-3 → rev-m0-3b → 末轮小修完成 | **pass（关账）** | 封样 `--manifest/--write-manifest`（相对路径 + sha256，篡改 exit 2）、`manifestSha/sampleWindow/frozen/seedDistribution`、`turnsWithToolShare` 金常量、calls 分桶、CLI 5 条；全量 233（232 pass/1 skip） |

## M1 入口与打断

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M1-1 闸门规则层 `src/turn/gate.js` | impl-m1-1 + 两轮返工 | rev-m1-1 → **needs_revision**（H-1 R2 误停 / H-2 R3 过判）→ 返工 → rev-m1-1b **pass（附条件）** → N-1 修复 | **pass（关账）** | H-1：R2 改整句精确短语 + 逐层剥语气词；H-2：CJK bigram + ASCII≥2、弱实体需 2 命中；M-1 latencyMs、M-3 R4 收紧、M-4 L2 仅显式 false、L-1 冻结；N-1 红绿自证（剥到底 vs 逐层） | turn-gate 33/33；全量 234（233 pass / 1 skip）；**未接线** |
| M1-2 admission（RouteResult → 宿主动作） | impl-m1-2 + 两轮返工 | rev-m1-2 → 2 blocker → 返工 → rev-m1-2b → B-3 → 返工 → rev-m1-2c **pass** | **pass（关账）** | B-3：`makeUserMessage` 补 `source.kind`（宿主 `agent.ts:447` 必读）+ 假 agent 校验 + 变异红绿；附带 already-pending→queued 与 id 匹配；`afterStop` 幂等闩；36/36，全量 270（269 pass/1 skip） |
| M1-3 `/voice/say` 接线 + 中止写回 + 滞留补唤醒 + 客户端切换 | impl-m1-3 完成 | rev-m1-3 **pass**（无 blocker/high）；3 medium 已修并复跑 | **pass（关账）** | M-1：say() 接受 turnBefore、currentTurn 传函数（expired 可达）；M-2：config DEFAULTS 加 gate.enabled/interrupt.bargeCancels + BOOL_PATHS，/voice/say 409 GATE_DISABLED，/interrupt 默认不 cancel；M-3：idleSessions 守卫，空闲「停」零 cancel；lead 修：§3.7 载荷 id/confidence/turnBefore、events result 枚举、**宿主 inbox 数组形状**（H-x）；全量 288（287 pass / 1 skip） |
| M1-4 M1 阶段集成审查（§7.1 M1 + S-10..S-16） | — | rev-m1-4 **pass**（无 blocker/high；独立探针 123/123） | **pass（M1 关账）** | S-11/S-12/S-13/S-14/S-16 实测通过（假宿主）；S-15 部分（到达顺序正确，无乱序排序/语义合并）；S-10 deferred（T 线 M3）；lib↔src 24 文件零漂移；全量 288（287 pass / 1 skip） |

## M2–M5（未开始）

| 期 | 内容 | 状态 |
|---|---|---|
| M2 | 可见性契约、切句、并发播放、已播边界、进度 SSE | 未开始 |
| M3 | 分类器、T 载体探针、TTS 闸门、compaction 安全 | 未开始 |
| M4 | 记忆统一写者/FTS/衰减、备份、protocolVersion/held、形象、前端收敛、健康、鉴权、封样入库 | 未开始 |
| M5 | AudioWorklet 采集 + 两级 ASR | 未开始 |

## 已登记的偏离与解释

| 项 | 方案 | 实现 | 理由 |
|---|---|---|---|
| 打点出口路径 | §5.11 原文 `/sys/timings` | `/voice/timings` | 与 §0.5/§3.6 一致；M4 归并到 `/sys/*` 时保留别名（设计文档已消歧） |
| `ts` | §3.1 毫秒单调 | 单调（hrtime），仅排序/展示 | 修正 M0-2 审查 M-1 |
| SSE 重同步 | 注释提示 | 额外 `sys/resync` 事件（无 id） | 注释行 EventSource 会丢弃 |
| §0.3 数字 | 一度写成「±1% 复现」 | 改为历史参考值；回归只比同封样 | 实测抽样指标随 seed/窗口漂移（200 seed 区间 1153.9–1331.5s） |
| SSE data | §3.7 示例写 payload | 发完整 LyEvent 信封（含 session/lane/type/payload） | M0-2 L-4：只发 payload 丢 session，客户端无法按会话过滤；M2-5 发现并修 |

## 待主控裁定/跟踪

- M0-3 收尾完成后关账，进入 M1-2。
- M1-1 复审若仍有 high，继续返工；通过后接 M1-2（admission）。
- 后续如需可执行绝对门禁：M4 入库封样清单并重基线 §0.3。

## M1 带入 M2 的遗留（rev-m1-4 报告 §6）
- M1-4-M-1：真实客户端 deliverText 不带 turnBefore → 真实语音入口 X1 expired 仍不触发（建议 M2 在 ASR 起点采集轮号透传）。
- M1-4-M-2：barge 回滚开关对新客户端不完整（新客户端恒 cancel:false，bargeCancels:true 无法恢复旧 barge cancel）—— 需补回滚路径或版本回退说明。
- M1-4-M-3：S-15/X3 未实现 utteranceId/t0 排序与同轮语义合并；乱序到达会乱序 steer。
- M1-4-M-4（验证缺口）：真实宿主/真实音频端到端未跑（S-11 下一步照做、S-13 真播放停播、S-14 真宿主 5s 消费）—— 需回放或真机会话复核。
- 低：voice-client.test.mjs:42 旧断言只被注释命中；say-wiring 有两处字面量 +test( 残留；admission 回执无 turnBefore（可选）而事件 turnBefore 取活轮号；M1-3 L-6/L-7 延续。

## M2 可见性与朗读（进行中）

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M2-1 可见性判定 `src/turn/vis.js` | impl-m2-1 + 返工（387 行，24 测试） | rev-m2-1 → **needs_revision**（H-1 尾部悬空 tool/call；M-1 sentenceId 去重）→ 返工 → rev-m2-1b **pass** | **pass（关账）** | H-1：final 须严格晚于 max(lastToolCall, lastToolResult)；M-1：整句+文本覆盖才去重；emoji 不拆代理对 |
| M2-2 切句与 think `src/speech/splitter.js` | impl-m2-2 + 两轮返工（558 行，35 测试） | rev-m2-2 → needs_revision → rev-m2-2b → needs_revision（N-1 前缀稳定性回归）→ 返工 → rev-m2-2c **pass**（独立探针 413,688 检查 0 失败） | **pass（关账）** | B-1 句间空白/首尾相接；B-2 连跑硬上限；M-1 新增 sanitizeForSpeech（fenced 丢弃 + Markdown 清理，对齐旧实现）；N-1 非 final 末片不被 final 回裁；N-2 前导空白不计预算；thinking 字段 |
| M2-3 进度投影 `src/turn/progress.js` + SSE + `/turn/state` | impl-m2-3 + 返工（679 行，24 测试） | rev-m2-3 → **needs_revision**（B-1 工具期被 assistant-stream 覆盖成 streaming；M-1 sessions 无 TTL；M-2 嵌套 source；M-3 digestFor 未接线）→ 返工 → rev-m2-3b **pass**（探针 17/17，3 组变异全红并恢复） | **pass（关账）** | B-1 工具期保护 + chunk 类型透传；TTL 5min/LRU 200；嵌套 source 过滤；digestFor=progressProjector.digest；lib 由主控统一重建 |
| M2-4 接线 vis/splitter/grace/已播边界/配置 | impl-m2-4 + 返工（index 3725 行；speech-wiring 28 例） | rev-m2-4 → **needs_revision**（H-1/H-2/H-3/M-1）→ 返工 → rev-m2-4b 复审中 | 返工完成 | H-1 跨 attempt 序号唯一；H-2 final 去重纳入已入队多重集；H-3 cancelSpeechStream + 门禁复核；M-1 账本按 sid→Map<turn>；L-2 work/final 出语音门禁；lead 修 speak-mode off 空 cut 回归；lib 已重建；全量 415（414 pass / 1 skip） |
| M2-5 客户端播放并发 + 呼叫条 + /voice/played + 轮询兜底 | impl-m2-5 完成（client.js 改动 + tests/playback-client 16 例） | rev-m2-5 **pass**（独立 VM 探针 74/74；3 组变异真红并恢复；早期发现 SSE 线格式 + lib 漂移两个 blocker，已修并复核） | **pass（关账）** | TTS_CONCURRENCY=2 顺序排程、40ms 淡出、offsetChars 回报、HER_WORK SSE 五类事件 + 3s 轮询 + 5s 重连、herCallLabel 合并、turnBefore、TTS 失败文案；带入 M2 遗留：watcher 并发乱序、fetch 无超时、非数字 turnBefore 回落 currentTurn、HER_WORK.close 不保停 SPEECH、played lane 硬编码 work、重连无 Last-Event-ID |
| M2-6 M2 阶段集成审查 | — | rev-m2-6 → needs_revision（唯一 high H-1 回滚开关）→ H-1 修复 → rev-m2-6b **pass**（H-1 关闭；探针 31/31；2 组变异真红并恢复） | **pass（M2 关账）** | S-03/04/05/21/22/23 全部实测通过（探针 58/58 + M1 回归 9/9）；回滚：`voice.streamSpeak=false`（整轮静音仅轮末念 final）+ `playback.concurrency=1`（串行 TTS）；lib↔src 27 文件一致；全量 424（423 pass / 1 skip） |
## M2 关账（2026-12-17 18:50）
- M2-1 vis（24 测试）、M2-2 splitter（35）、M2-3 progress（24）、M2-4 朗读接线（speech-wiring 34）、M2-5 客户端（playback-client 19）、M2-6 集成审查全部 pass。
- 全量：424 tests / 423 pass / 1 skip / 0 fail；lib↔src 27 文件逐字节一致。
- 设计对照：S-03/S-04/S-05/S-21/S-22/S-23 实测通过（假宿主/注入时钟/真实 SSE 与客户端 VM）；真实宿主、真实浏览器 WebAudio、真机 TTS/ASR、真实墙钟 41s 长工具为 deferred 验证缺口。
- M2 带入 M3 的遗留见上一节（M2-5-M-1..M-6、M2-4b L-4/O-1、grace 口径 L-3、__lysmorTest 门禁 L-1）。

## M3 闸门与 T（进行中）

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M3-1 模型分类层 `src/turn/classifier.js` | impl-m3-1 + 返工（404 行，32 测试） | rev-m3-1 → **needs_revision**（H-1 寒暄白名单误杀工作短句 59%；M-1 defaultRoute level；M-2 iterable 超时未 return）→ 返工 → rev-m3-1b **pass**（探针 800/800） | **pass（关账）** | obviousChitchat 改窄白名单整句匹配（对抗集 42 句 0 误判、寒暄 28 句全中）；levelFor 按路由；超时调用 iterator.return()；规则优先→模型→默认 work |
| M3-2 T 线载体探针与运行时 `src/turn/lane.js` | impl-m3-2 + 四轮返工（1809 行，48 测试） | rev-m3-2 → needs_revision → 返工 → rev-m3-2b → 10 项关闭、新 N-2/N-3 → 返工 → rev-m3-2c → N-1..N-5 关闭、新 R-2/R-1 → 返工 → rev-m3-2d **pass**（探针 257/257） | **pass（关账）** | isolation 须显式 origin/meta 证据；list/search 须有效列表；restrict 失败即拒绝并 dispose；inFlight/claim 并发去重；O3 五项全过；不收养孤儿；探针清理重试+orphans；persist 后与每个异步窗口复查 closedSessions；registerTalk 拒 retired；hangupHandledTalkIds 防重复 dispose |
| M3-3 上下文预算与装配 `src/context/{budget,assembler}.js` | impl-m3-3 + 返工（443+726 行，42 测试） | rev-m3-3 → **needs_revision**（H-01 整步 deadline；M-01 标题计入预算；M-02 预取跨 turn；M-03 召回失败缓存；M-04 默认时钟）→ 返工 → rev-m3-3b **pass**（探针 33/33，3 组变异真红并恢复） | **pass（关账）** | 整步 deadline（默认 performance.now）；正文预算不含标题（contentChars；满载 L2 六段全保留 chars 1117）；预取一次性+turn+TTL 30s+全文二次校验；失败不缓存、同 turn 后续重试；诚实降级 |
| M3-4 接线：config 默认、分类器入 say、T 线入 index、T pre-step/speechGate/写回豁免/挂断、nudge | impl-m3-4 + 返工（config 560 / say 295 / index 4726 行；m3-wiring 24 例） | rev-m3-4 → **needs_revision**（B-1/H-1/H-2/H-3/M-1/M-2/M-3）→ 返工 → rev-m3-4b：7/8 关闭，仅 M-2 部分（坏映射旧 T 未回收） | **pass（附裁定）** | 裁定：现网真实宿主 list() 含 side → isolation 失败 → 诚实退 O4（不会产生 T），接受「坏映射→.bad 备份+告警+重建」；孤儿清理/真实联调带入 M4。B-1 toolCalls 三形状 fail-closed；H-1 maxTokens 20；H-2 T 单一朗读出口入父队列 lane talk；H-3 按真实 agents.create({sessionId,meta,agentOptions})→{agent,dispose} + agent.ctx.get("tools").restrict({allow:[]})；M-1 probes.checks 5 项；M-3 写回守卫负控；L-2 nudge 加 speechGate |
| M3-5 M3 阶段集成审查（§7.1 M3 + S-10/S-17..S-20） | — | rev-m3-5：无 blocker；1 high H-1（W 线分层装配未接入 pre-step）；独立探针 75/75；变异真红 | **pass（附主控裁定）** | S-10/S-17/S-18/S-19/S-20 假宿主实测通过（探针 75/75）；S-18 负控 tool-violation；回滚开关成立；真实宿主 list() 含 side → 诚实 O4；lib↔src 31 文件零漂移；全量 570（569 pass / 1 skip） |
## M3 关账（2026-12-17 20:25）与裁定
- M3-1 分类器（32 测试）、M3-2 T 线（48）、M3-3 上下文（42）、M3-4 接线（24）全部 pass/附条件；M3-5 集成审查无 blocker，探针 75/75，全量 570（569 pass / 1 skip），lib↔src 31 文件一致。
- **主控裁定（M3-5 H-1）**：W 线 pre-step 接入 createAssembler/assembleStep（L1 冻结、L2 预算、预取哈希、只第一步召回、compaction 重取、诚实降级）**不阻塞 M3 关账，但列为 M4 首项强制任务（M4-1）**，必须接线并审查，不得再留模块空转。
- M3-5 变异观察：单层把 sendTalk 的 toolCalls 统计归零未红（第二层 adapter.toolCallCount 仍检出）——双层防线有效但测试判别力按单层记录；两层同时归零 6 项红。
- M3 带入 M4 的遗留：M4-1 W 线 assembler 接线（H-1）；S-17 UI 明示（client 不消费 /talk/state）；O4/失败 ack 仅响应字段、未入语音队列；adapter.sendTalk 不返回 firstAudioMs → firstAudioSamples 恒空；work+longTool→answerBy T 未接线、长工具后台化提示未实现；坏映射旧 T 孤儿清理；测试假宿主 list/search 形状与真实 Registry 不一致；§3.9 完整 v4 schema 字段；/talk/state 无鉴权与 reasons 暴露面；真实宿主端到端与 S-18 p50 未实测。

## M4 系统收口（进行中）

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M4-1 W 线上下文装配接线（M3-5 H-1） | impl-m4-1 + 返工（index 4951；budget 470；context-wiring 18 例；context-assembler 45 例） | rev-m4-1 → **needs_revision**（H-1 L1 契约被截尾；H-2 L2 字段错位 60 字裁掉快照/生命；M-1..M-5）→ 返工 → rev-m4-1b **needs_revision**（H-3 moment 优先级倒置；M-6 life 被固定标题占满；M-7 基础摘要被挤；N-1 人格卡 821→712；H-4 lib 未重建）→ 二次返工（预算再裁定：L1 1400、八段含 memoryBase、life 120/moment 360/memoryBase 240 总 1740）→ rev-m4-1c **pass**（37/37 探针；lib↔src 31 文件一致） | **pass（关账）** | H-1 fetchL1 拆 persona/contract + fitL1 契约≤600 全文保留；H-2 主控裁定新增 `moment` 240 段（fragment 此刻+快照），总预算 1320，裁剪序 …→relation→life→moment；M-1 l1Injected 只补一次；M-2 client ASR URL 带 session；M-3 单候选+跳过 backchannel；M-4 breaker open 不顺延；M-5 withBase single-flight；stepBudgetMs 280；全量 597（596 pass / 1 skip），lib 已重建 |
| M4-2 鱼脑记忆：统一写者 + FTS + 召回 v2 + 状态过滤 + 备份 | impl-m4-2 + 返工（memory_writer 598；tests_py 31 测试；既有 272 OK） | rev-m4-2 → **needs_revision**（H1 --db 默认路径错；H2 update 自动写 run_id/text_sha；M1 坏 createdAt 阻塞游标；M2 缺 FTS 不回填；M3 守卫可绕过；M5 幂等非原子）→ 返工 → rev-m4-2b **pass** | **pass（关账）** | H1 parents[3]；H2 只写显式字段 + rhythm 只改 importance；M1 坏行兜底+游标推进；M2 建表即回填；M3 AST 守卫 11 变体负控；M5 锁串行+持久化失败告警；L 级空正文/非法时间中性/回滚/备份注释；tests_py 31 OK + 既有 272 OK；真实库仍 active=22/fts=15（待 lead 执行 --rebuild-fts）；4 条旧行时间漂移待运维；**L9：tests/test_proactive_retreat.py 会向真实 data/state/dsh_turns.jsonl 追加记录**（审查已恢复，跑 python 测试时注意） |
| M4-3 协议握手 protocolVersion/held + outbox 四类错误/时间表示 | impl-m4-3 完成 + medium 修复（protocol 338；outbox 400；bridge 335；index 5116；protocol-held 23 例；Python 4 例） | rev-m4-3 **pass**（无 blocker/high；4 medium）→ 4 medium 已修：M-1 发现失败归 refused；M-2 408/429 可重试；M-3 held 连续 4xx 达 3 次进 dead；M-4 去掉 env 绕过（仅 ctx.__lysmorTestHooks） | **pass（关账，medium 修复待 M4-6 抽查）** | 全量 620（619 pass / 1 skip）；tests_py 35 OK；真实库 FTS 已重建（active=22/fts=22）、4 条旧行时间漂移已归一到 create_time、verify-timestamps 25/25 ok；完整备份 livingmemory_complete_20261217_220708 |
| M4-4a 形象 presence 纯模块 + live2d priority + moodface 钩子 | impl-m4-4a 完成（presence 3 模块 + live2d.js + moodface.js；presence 29 例） | rev-m4-4a needs_revision（F-1 client 仍 ||3；F-2 拒绝记录无生产调用；F-3 视频页裸 core；F-4 表未对齐）→ M4-5 处理 F-1..F-4 | 部分关闭（M4-5 关闭 F-1/F-2/F-3 主视频页与 widget2；F-4 表对齐） | 已由 M4-6 复核关闭 |
| M4-4b 健康四态 + 统一鉴权 + 限流 + /sys/* 别名 | impl-m4-4b 完成 + 返修（health 362；middleware 320；index 5461；sys-health 23 例 + auth-guard 23 例） | rev-m4-4b needs_revision（H1 memory 假绿；M1 脱敏漏键；M2 GET/WS Origin；M3 启动自检/退避；M4 限流口径）→ 全部返修 + /sys/health 内联 protocol、timings recent | 已由 M4-6 复核关闭 | H1 memory 读不到 → unknown/memory-unreadable；M1 敏感键递归脱敏；M2 全方法 Origin；M3 启动自检 + refused 退避；M4 asr 10+10/min、tts/say 30+30/min |
| M4-5 config schema v4 + 前端接线（健康面板/priority/视频页适配） | impl-m4-5 完成 + 返修（config 677；client 3786；live2d/live2d2/moodface；config-v4 15 例 + m4-frontend 25 例） | rev-m4-5 needs_revision（I-1 exp* override 不命中；I-2 共享构建未落地；I-3 timings recent；I-4 live2d2 未适配）→ I-1/I-3/I-4/Low 返修 | 已由 M4-6 复核关闭（I-2 带入收尾遗留） | I-1 exp* 全表 override；I-3 recent 5 条 + stages p50/p95；I-4 widget2 适配器 + ticker 协调；Pill data-* 透传；loading 检查中 |
| M4-6 M4 阶段集成审查（S-24..S-39） | — | rev-m4-6 pass（无 blocker/high；Node 735/734，定向 207/207，python 34 OK，真实库未变） | pass（M4 关账） | S-26/S-28/S-30/S-31/S-32/S-33/S-36/S-38/S-39 等实测通过；S-34 两前端共享一致未达成（I-2 medium）；真实浏览器/模型/音频/T 线 deferred；部署注意：真实 config 首次加载迁移、standalone_webchat.py 需重启鱼脑 |

## M5 采集升级（进行中）

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M5-1 纯模块 src/speech/asr.js + src/audio/capture.js | impl-m5-1 完成（asr 447；capture 252；m5-asr 31 例） | rev-m5 → needs_revision → 返修 → rev-m5b pass | pass（关账） | F1：previewEnabled 时 final 阈值 = max(silenceMs, previewSilenceMs+reopenMs)=1200ms（reopen 生效）；F2：collector 仅段内 PCM（10.24s 空闲+1.024s 语音 → preview 1.66s/final 2.43s）；F3：WORKLET_SOURCE 两侧逐字符一致（1321 chars，含 samples）；F4：preview 独立桶 30/min、final 10/min；Low：requestId 同值 dropped、LRU 1024、raw>12MB→413、504 带字段、asr.decode 0ms 打点 |
| M5-2 接线 /voice/asr 协议/预算 + 客户端 AudioWorklet 采集 | impl-m5-2 完成 + 返修（index 5589；voice 638；client 4591；middleware 338；m5-wiring 27 例；lib 已重建） | rev-m5 → needs_revision（F1 blocker/F2 high/F3/F4 medium）→ 返修 → rev-m5b pass（独立探针全过；finalThreshold 变异 10 红后恢复） | pass（M5 关账） | 全量 794（793 pass / 1 skip）；src↔lib 39/39 一致；S-01 decode_ms=0 经 metrics asr.decode 可查、S-02 默认 600/750ms reopen 实测（纯模块+VM）；pending-turn 1.5s 合并、真实浏览器 AudioWorklet/MiMo 网络/真实声学回放 deferred |

## 收尾（2026-12-17 23:50）
- M0–M5 全部关账；Node 全量 794 tests / 793 pass / 1 skip / 0 fail；lib 已重建且与 src 一致（39 文件）。
- 真实库 data/livingmemory/livingmemory.db：FTS 重建 active=22/fts=22/errors=[]；4 条旧行 created_at/valid_from 归一到 metadata.create_time；verify-timestamps 25 checked/0 issues；备份 livingmemory_pre_fts_20261217.db 与 livingmemory_complete_20261217_220708.db(+manifest+files)。
- 真实用户配置 ~/.dsh/lysmor-companion/config.json 为旧版（无 schemaVersion），首次 loadConfig 将迁移到 v4 并备份 config.json.bak（未在本会话修改真实配置）。
- 部署注意：standalone_webchat.py 改动需重启鱼脑进程生效；否则新插件握手 version 不匹配 → 写回进 held（不丢，重启后自动补投）。
- 遗留（非阻塞）：M4-6 I-2 两前端共享构建未落地（S-34 未达成）；真实浏览器/Live2D 模型/真实音频/T 线 deferred；M5 pending-turn 1.5s 合并未接线；各卡 low 清单见对应报告。
- 本轮全部改动提交并推送到 fix/minimal-verify-repairs。

## M6 插话收口（M1-4-M-1/M-3 遗留，进行中）

| 任务 | 实施 | 审查 | 结论 | 状态 |
|---|---|---|---|---|
| M6-1 X3/S-15 连续两句排序与同轮语义去重（say.js/client.js） | impl-m6-1 完成（say.js 543 行；interjection-order 17 例；m5-wiring/playback-client 适配） | rev-m6-1 → **needs_revision**（H-1 S-11 ack 被 300ms 窗口拖住；M-1 未来 t0；M-2 轮边界+重投；M-4 迟到守卫口径）→ 返工完成（seq/epoch 补缺排序零等待、有效 t0、重投绑定轮次、config 归一、dispose、epoch id；interjection-order 31 例）→ rev-m6-1b **needs_revision**（N-1 客户端 seq 在 ASR 前消耗缺口；N-3 dispose 未取消 admission 200ms 重投；N-2 seqLast 回退；N-5 retiredEpochs 上限；N-4 文档化）→ 二轮返工完成（seq 交付时取号、admission.dispose + retryTimers、seqLast 只增、LRU 256、文档化；interjection-order 36 例）→ rev-m6-1c **pass**（N-1..N-5 全关闭；探针 88+23+16；真 HTTP seq 5-36ms <150ms；3 组变异真红；留下 O-1..O-4 low 与 M-3 lib 重建门禁） | **pass（关账，O-1..O-4 low 记录在案）** | 带 t0 的每会话重排窗口（默认 300ms，gate.reorderWindowMs 可配）、迟到者守卫（result none + outOfOrder + 诚实 ack）、同轮 work 语义去重（NFKC 归一化完全相等 → duplicate）；客户端 sendFinal 记 t0 与 u-<requestId>；全量 811（810 pass / 1 skip） |
| M6-2 真实会话日志回放验证（S-03/04/05/21/22） | 未开始 | — | — | — |

## M6 关账（2026-12-18 01:35）
- M6-1（X3/S-15 排序与同轮语义去重，say/client/admission/config）：rev-m6-1 → needs_revision → rev-m6-1b → needs_revision → 二轮返工 → rev-m6-1c **pass**（36 例；seq/epoch 缺口补缺排序零等待、有效 t0、重投绑定轮次、dispose 取消 admission 重投、config 归一、epoch id）。
- M6-2 真实会话日志回放：342→349 会话 / 752→762 真实 turn（只读回放，见 m6-2-real-session-replay.md）。发现 progress 僵尸复活（B-1）、goalGist 被注入污染（H-3）、PTC 内层工具不可见（H-2）、vis max-tokens/DSML 失控（H-1）、splitter 对真实长 Markdown 高 degraded（H-4，产品口径待定，deferred）。
- M6-3 progress 修复：rev-m6-3 **pass**（B-1 结束态复活 262→0、turn/end 后非 idle 139→0、真实 user goalGist 100%、工具期 shell 时间占比 99.9%→33.3%、S-22 工具 45s label 41s；探针 16/16；变异 3/3；R-1/R-2 medium 与 L-1..L-8 记录在案）。
- M6-4 vis 护栏：rev-m6-4 → needs_revision（B-1 completed 超长写回丢失；M-1 失败轮流式残留；M-2 DSML 剥除过度）→ 返工 → rev-m6-4b **pass**（completed 超长 final 保留 speakable:false 写回 / max-tokens/DSML 纯残片 null / 失败轮清未播队列 / 正文保真；真实回放 7/7 max-tokens null、16/16 DSML null、15/15 completed 超长保留写回；探针 13/13+19/19；变异 2/2）。
- 测试隔离修复：tests/speech-wiring.test.mjs 新增 M6-4 测试嵌套 setupSpeech 的 cleanup 顺序反了导致 globalThis.fetch 回写为旧 stub，聚合跑 10 红；改为 LIFO 后恢复。
- 最终：
ode build.mjs 重建 lib，src↔lib 39/39 零漂移；全量 node --test tests/ 连续两次 848 tests / 847 pass / 1 skip / 0 fail。
- 遗留（非阻塞）：M6-2 H-4 splitter 对真实长 Markdown 报告的朗读策略待产品口径（是否整篇朗读/摘要/前 N 字）；M6-4b low（maxFinalChars 未接 config、outbox 32k 截断 6/15 条超长、hadQueued 未按失败轮过滤）；M6-1c O-1..O-4 low（expired stop 经重投成功时 say 层不调 afterStop 依赖 index turn/end、dispose 竞态 ack 不诚实、MediaRecorder 未 trim、回退路径 seq 已消耗）；M6-3 R-1/R-2 medium（PTC 并发未写回 pendingTools、stray tool/result 删最早 pending）；真实浏览器/真实音频/T 线真实宿主端到端仍未实测。
## 2026-12-18 Addressee 全双工感知（WP-A/WP-B/WP-C）
- 方案/调研：docs/research/2026-12-18-full-duplex-interjection-solution.md（六节，含 WP-C 后实现与验证附录）；两份调研报告 2026-12-18-research-full-duplex.md（50 来源）/ 2026-12-18-research-speaker-addressee.md。
- 实现：新增 src/turn/addressee.js（规则+语义模型融合、默认 fail-open her、echoRisk≥0.8 拒绝、wake/vocative、voiceprint band、200ms 预算超时回退、异常健壮）、src/speech/voiceprint.js（纯逻辑 cosine/enroll/score）；config addressee 块（enabled/semanticEnabled/modelBudgetMs 200/minConfidence 0.65/defaultTarget her/wakeWords/speaker{enabled true, matchThreshold 0.70, rejectThreshold 0.45, probeTimeoutMs 150}）；say.js 在 seq/t0 排序、迟到/stale 之后、gate/classifier 之前判定 addressee：ignored 返回 ok/ignored/addressed:false/ack:null、发 utterance/ignored（无正文）、零 classifier 副作用之外不调 admission/agent、不更新 lastDeliveredT0、仍消耗 seq；onAccepted 仅在 her 后触发 prefetchContext（修复 H1：旁聊不再触发 /api/prompt-fragment 或 /api/recall）；addressee 语义与路由 classifier 并排（修复 M1：假 LLM 180+180ms her 183–197ms，原串行 380–434ms）；index /voice/say 白名单清洗 addressee，/voice/status 下发 probeTimeoutMs，purpose 透传（addressee）；client worklet sendFinal 调可选 window.__lysmorSpeaker.probe(samples16k)（超时取配置，默认150ms，异常/超时回退 null 不阻塞），meta.addressee 白名单进 sayBody，MediaRecorder 路径附 inCall/duringPlayback，ignored 无 ack/不 fallback。
- 审查：docs/review/2026-12-18-addressee-review.md（首审 needs_revision：H1 high 预取泄露、M1 medium 串行延迟、low；5 组变异负控真红）；docs/review/2026-12-18-addressee-rereview.md（复核 pass：H1/M1/lows 关闭、probe-wpc 8/8、定向 93/93、全量 908/907/1、lib 41/41、新增 2 组变异真红并恢复）；docs/review/2026-12-18-solution-doc-audit.md（首审 needs_revision：附录占位、待定项、来源错链、fail-open 取舍、ack 延迟、死配置/信号、流式陈述、backchannel 陈述等 → 已由 audit-doc 修订方案，无 blocker/high）。
- 测试：全量 node --test tests/ = 908 tests / 907 pass / 1 skip / 0 fail（约 51–52s）；新增定向 51/51（addressee/voiceprint/addressee-wiring）；lib 由 node build.mjs 重建后 src↔lib 41/41 sha256 一致。
- 沿用不变：vis/splitter/progress/gate/admission/barge 阈值/T 线语义不改；不做直连 LLM 回答（single-brain 白名单）。
- 遗留（明确非目标/未执行验收边界）：真实浏览器外放/耳机 AEC、真实声纹 provider EER/ROC、真麦克风旁聊 A/B、真实 TTS 打断与真实宿主 T 线/O4 端到端未执行；barge 说话人门未实现；pending-turn 合并未做；多页并发单活跃 epoch；H-4 长报告朗读优化；T 线默认关闭 O4 ack；configMeta UI 无 addressee 分组；rev-wp 复核 low L6 configMeta、L7 ignored 也可能发起一次路由 classifier LLM（无 routed/agent/prefetch 副作用，仅成本）、L8 speaker.enabled=false 客户端仍会跑 provider probe（服务端忽略 ownerScore）。
## 2026-12-18 M7 Stage 1：Barge 说话人门（已验收）
- 设计基线：docs/research/2026-12-18-m7-improvements-design.md。实现：src/client.js createWorkletVadEngine 播放态门控（300ms voiced 首次探测一次、provider 判 other 只 duck 不 suspend/commit，等 base suspend/commit 事件到达再取消并恢复；owner/unknown/超时/异常/无 provider 走旧路径；suppressOther 静音复位；close 清理）；src/index.js /voice/status 下发 addressee.speaker.{rejectThreshold,probeTimeoutMs} 与 addressee.bargeGate.enabled（不泄漏敏感字段）；client.js startVad 经 resolveBargeGateStatus 同步注入引擎，status 失败/ok:false/非JSON/缺字段 fail-closed 不探测；src/config.js + src/turn/addressee.js ADDRESSEE_DEFAULTS 新增 bargeGate.enabled 默认 true 与归一。
- 审查：docs/review/2026-12-18-m7-stage1-review.md（首审 needs_revision：H1 异步 /config 卡死、H2 失败路径不尊重 disabled、M1 拉整份 /config、M2 other 提前 resume、M3 测试缺口）；docs/review/2026-12-18-m7-stage1-rereview.md（复核 needs_revision 仅剩 H2-R/M3-R → 最终 PASS，H1/H2/M1/M2/M3/L1-L4 全部关闭，独立探针 99/99，负控 n1/n2/n3 真红并恢复）。
- 测试：barge-gate 17/17；全量 node --test tests/ = 927 tests / 926 pass / 1 skip / 0 fail（约 51.5s）；lib 重建后 src↔lib 41/41 一致。
- 遗留观察（非阻塞）：既有 /voice/status fetch 无超时；config.js 与 ADDRESSEE_DEFAULTS 默认常量双源（已加完整一致性测试）；legacy MediaRecorder 路径不在 barge 门控范围（非目标）。
## 2026-12-18 M7 Stage 2：H-4 长回复朗读上限（已验收）
- 设计基线：docs/research/2026-12-18-m7-improvements-design.md Stage 2。实现：新增 src/speech/speakcap.js（capSpeechText 按码点/句末标点优先/硬截/不拆代理对/不追加语音；remainingSpeechBudget）；src/config.js voice.speakMaxChars 默认 800、范围 0..20000 整数、布尔/非数值脏值回落 800（不 Number 强转）；src/index.js enqueueSentences 统一预算（queuedBySession 码点统计、流式+轮末共享、截断封口并发布 speech/truncated 无正文、speech/queued 字段兼容、T 线 lane talk 不受限、写回/rememberedText/outbox 始终完整）；轮末 enqueueTurnFinalText 前缀快速路径（含 turn=null 孤儿流条目，不重念/不重复）；clearSpeechTurn/abortSpeechForFailedTurn 清理本轮 key 与 na 孤儿；currentSpeakMaxChars 严格归一。
- 审查：docs/review/2026-12-18-m7-stage2-review.md（首审 needs_revision：M1 turn=null 孤儿预算绕过与残留；L1 布尔强转 0/1；L2 metrics 清理过粗）；docs/review/2026-12-18-m7-stage2-rereview.md（复核 PASS：M1/L1/L2 关闭；独立 probe-w 66/66 + probe-talk 8/8 + rereview-extra 45/45；负控 3 组真红并恢复）。
- 测试：全量 node --test tests/ = 945 tests / 944 pass / 1 skip / 0 fail（约 51s）；speak-cap 定向全绿；lib 重建后 src↔lib 41/41 一致。
- 说明：chars 字段仍为 UTF-16 text.length（诊断口径差异，预算按码点）；filler nudge 默认关闭且非回复正文，不纳入预算。
## 2026-12-18 M7 Stage 3：本地声纹 provider 桥（已验收）
- 设计基线：docs/research/2026-12-18-m7-improvements-design.md Stage 3。实现：src/config.js addressee.speaker 新增 provider('none'|'http' 默认 none)/serviceUrl('')/serviceToken('')/serviceTimeoutMs(800,100..5000)；归一 fixes 脱敏（serviceUrl/serviceToken 不回显敏感值）；src/index.js 新增 POST /__lysmor-companion/voice/speaker/probe（guardRoute；专用 readProbeBody：Content-Length 预检与 chunked 超限排空后 413 JSON E_BODY_TOO_LARGE 不 ECONNRESET；4MB body/3M base64/2MB decoded 限制；session 绑定 503 E_NO_BIND；audio base64 严格与 WAV RIFF/WAVE 头；provider 门控不满足返回 200 E_SPEAKER_UNAVAILABLE 不发外部请求；上游 fetch redirect:'error'、AbortController serviceTimeoutMs 超时、拒绝非 identity content-encoding、流式读取 64KB 硬上限超限立即 cancel/abort、非2xx/非JSON/ok!==true/score|ownerScore 非有限或越界一律 E_SPEAKER_UNAVAILABLE；不打印/回显 audio/token）；/voice/status 增加 provider 与同源相对 probeUrl，不返回 serviceUrl/serviceToken；src/client.js isValidSameOriginProbePath（拒绝 C0/DEL/反斜杠/协议相对，有 location 时 new URL 校验 origin/protocol/pathname）用于 probeSpeakerViaHttp、collectAddresseeEvidence、resolveBargeGateStatus、applyGateAddresseeConfig；probeSpeakerViaHttp 同源 POST {session,audio} 超时/失败/非法回 null 不 throw；window.__lysmorSpeaker.probe 优先，否则 probeUrl HTTP；barge gate provider 仅 provider==='http' 时走 HTTP wrapper；code/lab/voice/speaker_service.py Python 标准库侧车（/health、/verify、缺依赖/模型/登记优雅降级、owner-only、排空超限 413、loopback host 校验、非 GET/POST 405 JSON、临时 wav 删除、不保存音频/不外发）。
- 审查：docs/review/2026-12-18-m7-stage3-review.md（首审 needs_revision：S3-01 High 控制字符绕过同源校验；S3-02 chunked 超限 ECONNRESET；S3-03 Python 413 不稳定；S3-04 上游无界缓冲；S3-05~S3-09 Low）；docs/review/2026-12-18-m7-stage3-rereview.md（复核 PASS：S3-01~S3-09 全部关闭；定向 146/146；负控 4 组真红并恢复；残余 Low S3-R1~R5 记录在案）。
- 测试：全量 node --test tests/ = 964 tests / 963 pass / 1 skip / 0 fail（约 56s；Python 自动化 2 例实际执行不 skip，约 2-3s）；lib 重建后 src↔lib 42/42 sha256 一致。
- 内存口径：默认 provider='none' 不启动侧车/不加载模型，额外常驻 0 MB；实测降级模式侧车（缺 onnxruntime/librosa/模型）Working Set 23.8 MB / Private 13.7 MB，测完已关闭；模型加载后的内存、真实声纹打分/EER/ROC 未实测（本机无模型/onnxruntime/librosa），不宣称已实测；模型/权重许可由部署方核实。
- 部署：pip install onnxruntime librosa soundfile；模型 code/lab/voice/models/wespeaker_resnet34.onnx；登记 people/voices.npz + people.json（role=owner）；python code/lab/voice/speaker_service.py --host 127.0.0.1 --port 8765；插件配置 addressee.speaker.provider='http'、serviceUrl='http://127.0.0.1:8765/verify'。

## 2026-12-18 声纹侧车真实依赖/模型安装与内存实测（M7 Stage 3 部署补充）
- 已安装到系统 Python 3.11.9：onnxruntime 1.32.0、librosa 0.11.0（依赖 numba/llvmlite/scipy/scikit-learn 等；soundfile 已有）；官方模型 Wespeaker/wespeaker-voxceleb-resnet34 的 voxceleb_resnet34.onnx（Apache-2.0，25.3MB，SHA256 9FEA6516…E056A1）放 code/lab/voice/models/wespeaker_resnet34.onnx；models/ 与 people/ 已加入 .gitignore（不进仓库）。
- 真实侧车（临时合成登记，仅内存/延迟测试，测完删除）默认线程限制实测：启动 23.7MB WS / 13.7MB Private；/health 后 54.2MB WS / 35.6MB Private；首次 /verify 后 249.9MB WS / 230.5MB Private（2.1s 冷启动）；10 次后稳定 260.9MB WS / 248.6MB Private，稳态 117–133ms；idle 5s 不变。未限制线程时同机 Private 约 1.2GB、稳态约 237ms。
- 代码优化：speaker_service.py 默认限制 OPENBLAS/OMP/MKL/NUMBA 线程为 1；speaker_lib.py SessionOptions 默认 intra_op=1/inter_op=1（LYSMOR_SPEAKER_ORT_THREADS 可覆盖）；测试适配依赖/模型已装但未登记 people/ 的环境（available:false reason no_enrollment）。
- 仍未实测：真人 EER/ROC、跨设备 AEC、真实旁聊/打断；默认 provider='none' 时额外常驻仍为 0MB。

## 2026-12-18 闭环审计与收口（closure-audit）
- 独立审计报告：docs/review/2026-12-18-closure-audit.md（1 Medium M-1：startVad 缺单飞/pending 取消，重复点击可双开麦克风且泄漏首路 stream/AudioContext；herVoiceMode 409 未 await；另有 Low：configMeta 缺口、README/方案文档过期、serviceUrl 可配远端且 query 未脱敏）。
- M-1 已修：src/client.js startVad 入口同步占位（v+handsRef）、await herVoiceMode 且 false 不启动、每个 await 后检查 closed/vadRef、stopVad/endCall 取消 pending 并释放晚到 stream/engine、异常统一 stopVad 清理；新增 tests/startvad-singleflight.test.mjs 8 例（注册 tests/index.js）；独立探针修复前 2 路麦克风/2 stream → 修复后 fetch=1/getUserMedia=1/streams=1。
- 补充：configMeta 增加 addressee 分组（含 serviceToken password）与 voice.speakMaxChars/streamSpeak/graceMs/playback.concurrency；isValidSpeakerServiceUrl 收紧为本机回环 http/https、拒绝账号密码/query/hash；CI 新增 plugin job（build + lib 零漂移 + node --test tests/）；.gitignore 忽略 data/ 与 runtime/fish_runtime.bak-*/（保留数据未删）；README 与方案文档更新 M7 落地/部署/内存口径。
- 验证：定向 barge-gate/speaker-bridge/voice-client/m5-wiring/playback-client 86/86；config/speaker-bridge/startvad-singleflight/barge-gate 68/68；根 Python tests 272 OK、desktop/tests 56 OK；py_compile 全部通过、JSON 模板 OK；最终构建后全量 973 tests / 972 pass / 1 skip / 0 fail（新增 8 例 + 1 configMeta 例，以实际输出为准）。
- 仍未实测/非目标：真实设备 AEC、真人声纹 EER/ROC、真实外放旁聊与 T 线 O4 端到端；真实声纹侧车需用户亲自登记 people/ 后才能启用（当前 provider='none' 默认不加载）。

## 2026-12-18 语音体验修复与旧入口清理（问题复现反馈）
- **用户反馈 1（还没说完就发给 DSH）根因**：客户端 VAD 引擎默认静音断句阈值 700ms、单段上限 15000ms，自然停顿 >0.7s 就触发 final 并提交；修复：默认静音等待改为 1800ms、单段上限 30000ms，并做成配置 `voice.asr.silenceMs`（300..10000）/ `voice.asr.maxSegmentMs`（3000..120000），经 configMeta 面板、/voice/status asr 下发到 startVad 注入引擎（旧 MediaRecorder 回退 VAD 常量同步更新）。
- **用户反馈 2（听不到她的声音）排查**：配置 enabled=true / autoSpeak=true / tp- Key 有效；直接调用 MiMo TTS 上游验证：一次性合成 OK（26784B mp3，约 1.1s），流式合成 OK（6 chunks，约 1.06s），baseUrl 自动命中 token-plan-cn。代码缺陷：服务端 speechGate 只放行 voiceMode==='voice' 且 setVoiceMode 在切到 video 时 cutSpeech，导致新视频通话（同一条 DSH 语音链路）完全静音；修复为 speechGate 允许 'voice'/'video'，只有切到 off 才打断；普通打字对话仍不自动朗读。
- **旧入口清理**：侧栏「相伴」旧 VideoPanel/CompanionView（8003 旧视频舞台）仍残留 toggleRec「说一句 / 按住说话 / 停止录音」，已从客户端移除（含 API.videoJson/videoAudio/videoLook/wsVideo 与相伴页签）；服务端对应旧 8003 代理 /video/audio、/video/json、/video/look、/ws/video 与 registerWsBridge/videoJsonProxy/videoBinaryProxy 一并移除；只保留「她」弹窗的语音通话 / 视频通话入口。测试同步更新（tabs-contract 8 页签、voice-client 禁旧残留、voice-stream video 可朗读 / off 才 cut、auth-guard 旧升级路由已移除、新增 VAD 默认 1800/30000 与 status 透传回归、speech-wiring video 自动朗读回归）。
- **仍需用户操作**：浏览器端刷新/重载 DSH 页面加载新 lib/client.js；服务端若宿主未热重载，请重启/重载 DSH 使新 lib/index.js 生效；整体测试结果见本次提交前最终验证。

## 2026-12-18 语音对话仍无声的客户端修复（重启后反馈）
- 运行态核对：DSH 宿主 10:11:35 重启（晚于 27a456b）；config voice.enabled/autoSpeak=true、当前会话 bound=true 且无 voiceSpeak=false；声纹服务 8765 /health 正常、provider=http；TTS 上游此前已实测一次性与流式均 OK。
- 根因 1（会话来源不一致）：HerSpeakWatcher 只读 dshCurrentId()，而通话按钮/绑定/队列都用输入坞发布的 HER_UI.sid；若桌面宿主当前会话快照取不到或不一致，朗读观察者会轮询错会话或根本不轮询。修复：优先 HER_UI.sid || dshCurrentId()，并订阅 herEmit() 在 sid/bound 发布或变化时重渲染；与通话/绑定同源。
- 根因 2（AudioContext 自动播放策略）：SPEECH 的 AudioContext 等到首块 TTS 到达才懒创建，不在点击通话的用户手势同步栈里；Chromium/Electron 可能把它保持 suspended，队列有数据却无声。修复：SPEECH 新增 unlock()/tryResume()，startCall 入口同步调用 SPEECH.unlock() 创建并 resume 上下文（在 startVad/任何 await 之前）；resume/stop 统一走 tryResume 并吞掉 Promise 拒绝；若播放时上下文仍 suspended，提示「声音被浏览器暂停了，点一下通话按钮或刷新页面」。
- 顺手清理：NowView 旧「进入相伴」按钮（openPane('companion')，旧页签已移除会落错页）与 guide 文案中的「相伴」已删除。
- 回归：playback-client 新增 SPEECH.unlock 行为（创建/恢复 AudioContext）、startCall 同步解锁顺序、HerSpeakWatcher 使用 HER_UI.sid、旧入口清除断言；全量插件测试 976 tests / 975 pass / 1 skip / 0 fail；node build.mjs 后 src↔lib 42/42 零漂移。
- 仍需用户操作：刷新 DSH 页面加载新 lib/client.js（若宿主在启动时缓存了客户端 bundle，则需重载/重启 DSH 一次）；并确认 Windows 默认输出设备——当前系统默认输出为「耳机 (Redmi Buds 4 Lite)」，没戴耳机时需在系统音量把输出切到扬声器，否则声音会送到蓝牙耳机。


## 2026-12-18 声纹判定修复（旁人说“呃”误触发 / 说话对象与插话）
- **现象**：阿澈反馈自己没说“呃”也被提交；核对发现声纹链路已存在但有三处放水：① 探测超时 150ms，而本地声纹侧车实测 90–254ms（冷启动 254ms），经常超时成 ownerScore=null；② addressee 回退 defaultTarget='her'，未知/灰区/语义超时都当“对她说”；③ 客户端播放打断门只用 rejectThreshold=0.45，>0.45 就判 owner（没用到 0.7 的 matchThreshold），且异常/超时按旧行为 commit；旧 MediaRecorder 回退路径直接 ownerScore:null。
- **修复**：addressee 在 speaker.provider!='none' 时未知/灰区/超时 fail-closed→other；ownerScore≥matchThreshold→her；唤醒词/称呼仍直接 her；声纹 other 不再提前封死语义层，非主人直接对她说（语义 her）可回应；默认 modelBudgetMs 与 speaker.probeTimeoutMs 150/200→600；/voice/status 下发 matchThreshold；客户端播放打断门仅在 ownerScore≥0.7（或 wakeWord）时 suspend/commit，旁人/灰区/未知/超时只 duck 后 resume；旧 MediaRecorder 路径用 wav16Samples 还原 PCM 并 collectAddresseeEvidence 后再交付。用户本地配置已改为 probeTimeoutMs=600、modelBudgetMs=600（备份 config.json.bak-spk-600），provider=http、侧车 8765 可用。
- **工作插话链路（已有，确认未改）**：gate 规则/模型分类 → admission：work+L1→steer（步骤边界插入当前工作/思考）、work+L2 且 toolRunning=false→cancelThenFollowup、stop→cancel、note→inject、talk→T 线（当前配置 talk.enabled=false，走 O4 单线只回 ack，不会真正回答；要闲聊也回答需开启 T 线）。
- **验证**：插件全量 978 tests / 977 pass / 1 skip / 0 fail；src↔lib 42/42 零漂移；新增/更新测试：addressee（provider=http fail-closed、语义 her 覆盖 voiceprint-other）、barge-gate（d2 灰区 0.55 不打断、c 有 provider 时抛错/拒绝/非法/超时 fail-closed）、speaker-bridge（h3 matchThreshold、h5 HTTP 探测失败/超时 fail-closed）、config 默认值 600、旧 MediaRecorder 声纹证据静态断言。