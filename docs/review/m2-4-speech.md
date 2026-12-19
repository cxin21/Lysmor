# M2-4 审查：服务端朗读接线（vis + splitter + 已播边界 + 配置默认）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m2-4（独立于实现者）
- 日期：2026-12-17（Asia/Shanghai）
- 审查对象：[`src/index.js`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>)（M2-4 接线）、[`src/config.js`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/config.js>)（+10）、[`src/voice.js`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/voice.js>)（+10 透传）、[`tests/speech-wiring.test.mjs`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/speech-wiring.test.mjs>)（20 例）、[`tests/voice-stream.test.mjs`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/voice-stream.test.mjs>)
- 追加纳入：主控审查期间修的 [`src/shared/events.js`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/shared/events.js>)（`encodeSse` 改发完整 LyEvent 信封）、[`tests/events.test.mjs`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/events.test.mjs>)、[`tests/events-sse.test.mjs`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/events-sse.test.mjs>)、[`tests/progress.test.mjs`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/progress.test.mjs>)
- 设计依据：[`docs/research/2026-12-17-system-refactor.md`](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §1.3、§3.3、§3.7、§3.9、§5.2、§8 S-03/S-04/S-05；[`docs/review/m2-1b-vis.md`](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-1b-vis.md>)、[`m2-2c-splitter.md`](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-2c-splitter.md>)、[`m2-3b-progress.md`](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-3b-progress.md>)
- 工件：[`.out/rev-m2-4/probe.mjs`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/probe.mjs>)、[`probe-results.json`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/probe-results.json>)、[`mutate.mjs`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/mutate.mjs>)、[`mutation-results.json`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/mutation-results.json>)
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；未提交 git。变异在字节一致的隔离副本（`.out/rev-m2-4/mut/`）执行并逐字节恢复，工作树 `src/index.js` 全程未动、sha256 与开工一致。

## 0. 结论

**needs_revision（不通过）**。

上一轮的两个阻塞项在 **src 与重建后的 lib 中均已关闭**：
- **BLOCKER-1 关闭**：`POST /voice/played` 只更新快照/账本，不发布任何事件（更无 `speech/cut`），不改 `/voice/queue`。
- **BLOCKER-2 关闭**：入队只写 `queuedBySession`，不再写 `spokenByTurn`；写回文本由客户端权威回报的已播账本 ∪ 轮末 final 构成。

但独立探针发现 **3 个 high + 1 个 medium 新问题**（现有 20 例与全量 407 例均绿，未覆盖这些路径）：

| 编号 | 级别 | 摘要 |
|---|---|---|
| H-1 | high | 同一轮出现第二次 `assistant-stream start`（工具结果后的新 attempt，即 S-04 常规路径）时 `sentenceSeq` 从 0 重置，final 句的 `sentenceId` 与已入队/已 cut 的 commentary 冲突（`s-<turn>-1` 重复），覆盖 `queuedBySession`；若客户端先回报过 commentary 的 partial offset，随后播 final 会把同一账本条目 offset 推满，写回把未播的 commentary 整句写进去。 |
| H-2 | high | 纯文本流式已整句入队，但轮末 final 文本与切句后的文本不一致（含 Markdown 加粗/链接等被 sanitize，或开头 `<think>…</think>` 被剥离）且尚无「整句已播」回报时，`spokeTurns` 快路径失配、`enqueueTurnFinalText` 只对已播账本去重，导致 final 被再次整段入队（重复朗读）。 |
| H-3 | high | 朗读撤销/替换时未清理 pending grace 定时器与在途流：grace 窗口内切到 video 会先 cut，200ms 后旧定时器仍把旁白追加进队列；关闭 `voiceSpeak` 后同一条流继续入队后续句；新 attempt `start` 覆盖旧 `cur` 不清旧定时器，旧轮句子照常入队。 |
| M-1 | medium | `spokenByTurn` 每会话单槽按 turn 覆盖；旧轮尚未写回、新轮已回报 played 时旧轮已播账本丢失；`clearSpeechTurn` 也不看 turn 直接删整会话条目。 |

低级别：`__lysmorTest` 测试缝在 `LYSMOR_TEST_HOOKS=1` 时暴露含助手正文的流/账本对象（生产模式无该属性）；`work/final` 只在语音门禁打开时发；S-04/S-05 字面口径与 grace 投机窗口存在设计张力。

## 1. 基线与测试

### 1.1 必跑测试（均 exit 0）

| 命令 | 结果 |
|---|---|
| 指定 9 文件：`node --test tests/speech-wiring.test.mjs tests/voice-stream.test.mjs tests/voice-runtime.test.mjs tests/voice-client.test.mjs tests/playback-client.test.mjs tests/runtime-apply.test.mjs tests/say-wiring.test.mjs tests/progress.test.mjs tests/config.test.mjs` | **tests 113 / pass 113 / fail 0 / skipped 0**（6.8s） |
| 追加 events 两文件：同 9 文件 + `tests/events.test.mjs tests/events-sse.test.mjs` | **tests 135 / pass 135 / fail 0 / skipped 0** |
| 全量：`node --test tests/`（主控 SSE 改动后重跑） | **tests 407 / pass 406 / fail 0 / skipped 1 / cancelled 0 / todo 0**（约 35.8s）；唯一 skip 为需 `LYSMOR_SESSION_DIR` 的真实会话目录集成用例，与上轮一致 |

### 1.2 文件 sha256（审查结束时）

| 文件 | sha256 |
|---|---|
| `src/index.js` / `lib/index.js` | `637AD56DFCD0E35FA2D9E276CB3CF14F2A5D77D84CEEAC222DBCD79D0B692AD5`（同一） |
| `src/config.js` / `lib/config.js` | `5933D4445A72F090D2EA90C30A1E41774DAC555A5BB7771628A5BC16CE783DF2`（同一） |
| `src/voice.js` / `lib/voice.js` | `D7997B4E90754E5D1E10896250850F7F44D5CA81EC67F0A64FF6F86690EBE861`（同一） |
| `src/turn/vis.js` | `92C46B48FCBA23BEB969697C16D4CFCDE37515D67A51CD26CFCEBA8B3E1C66226` |
| `src/turn/progress.js` | `086C9D8C4D44B29C4CA469E348C443C6430CD89FB99BFA0459F4F66F94890039` |
| `src/speech/splitter.js` | `2DDD147F15BC4A23DCE15927D6FE8A505222B10C93E835FF8002F213784F7065` |
| `src/shared/events.js` / `lib/shared/events.js` | `E5078BE1B56915F4B689282A2FAD11265852421FB636BA52EE9DD6D591C469A6`（同一） |
| `tests/speech-wiring.test.mjs` | `C6FF987DC77C7B2318D1DC52B9296763175EB560D72EA324DDAAEA02FAD22B6B` |
| `tests/voice-stream.test.mjs` | `06338AF42677199F916AD4F092D517985C1726B42B316D4AE31A0918DABEDE59` |
| `tests/events.test.mjs` | `33B91EFC4CC40E90CABD8445148AB78A853CEABEAE280D01971C6EAFDDCAD76D` |
| `tests/events-sse.test.mjs` | `486A3EBFAECC2547D55218DD8B52DE9B48102F4AD8FF3C5F7EF6E56C46BA7CD8` |
| `tests/progress.test.mjs` | `B90EB2654CA5240B24BD1EFEBAE8B168C9F85F9446D8DDF60718DC5CB10635FB` |

### 1.3 lib 与 SSE 改动核对

- 审查初期（18:02）曾观测到 `lib/index.js` 比 `src/index.js` 旧，且旧 lib 仍含「入队即写 spoken」「`/voice/played` 发 `speech/cut`」；主控在 18:04 前重跑 `node build.mjs` 后，**逐文件递归比对 src/ 与 lib/：0 DIFF、0 MISSING、0 EXTRA**。`voice-runtime/voice-stream/playback-client/runtime-apply` 等加载 lib 的测试均通过；独立探针 K1b/K2b 也对 lib 实测了「入队≠已播」「`/voice/played` 零事件」，均通过。
- 新 [`encodeSse`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/shared/events.js#L122-L131>) 输出 `id: <lane:seq>\nevent: <type>\ndata: <完整 LyEvent JSON>\n\n`，data 为 `{v,seq,id,ts,session,lane,type,payload}`；对应测试断言已改（events.test 校验 envelope.session；events-sse 校验续传 envelope；progress parseSse 解包信封），三文件重跑通过。
- 独立探针经真实 `/voice/events` 路由与 fake SSE 连接抓取 M2-4 的 `speech/queued`、`speech/cut`、`work/final`：**H1–H6 全过**。三种事件的 SSE data 均为完整信封，`session`/`lane`/`type`/`payload` 完整，`event:` 与 `env.type`、`id:` 与 `env.id` 一致；payload 键分别严格为：
  - `speech/queued`：`id,lane,kind,seq,chars`
  - `speech/cut`：`lane,sentenceId,offsetChars`
  - `work/final`：`chars,turn`
  原始 SSE 文本不含用户正文、助手正文、工具名、参数、`argumentsDelta` 或 `"text"` 字段。

### 1.4 `voice-stream.test.mjs` 断言更新核对

该文件仓库内未被 git 跟踪，无旧字节可直接 diff；逐段核对现文件内容：改动集中在新 splitter 时序语义——
- 第一句 chunk 现在带上下句开头（`…窗外的光慢慢暗下来了。`）使首句非末尾待定终止符定稿吐出；断言仍为首句长度 1、文本等于首句、无 audio、不回放旧条目。
- `end` 帧后断言尾句 = 上一片待定终止符句 + 无标点尾句合并（`窗外的光慢慢暗下来了。今天想写点东西`），与 m2-2c 的 N-1/W-2「末尾待定终止符留到下一字符或 final」一致；业务原意（流式逐句入队、非 text 不念、工作轮不念 commentary、轮末只念最后一条、已念不重念、切视频/未绑定零朗读、`init=1` 不回放）全部保留，未发现放松无关断言。
- 工作轮 commentary chunk 末尾保留「然后」以让首句非待定；cut 仍断言 `{cut:true}` 一条、后续 text/end 不入队；轮末仍断言只念最后一条 final。切视频后仍断言 `{cut:true}` 且之后零朗读。

## 2. 设计对照表

| 设计条目 | 结果 | 独立证据 |
|---|---|---|
| §3.9 DEFAULTS：`voice.graceMs=200 / splitMinFirst=8 / splitMaxFirst=60 / splitRest=32 / tts.concurrency=2` | ✅ pass | 探针 config 5/5：DEFAULTS、`normalizeConfig` 越界夹取（-9→0、99.7→30、1→20、999→120、9.2→4，fixes 含全部 5 键）、合法值零 fixes、`resolveVoice` 默认与自定义透传均通过。 |
| §3.3 SpeechItem：`id=sp-<seq>`、seq 单调、`lane='work'`、`kind='final'`、`turn`、`sentenceId=s-<turn>-<n>`、`chars=去前导空白长度` | ⚠️ 部分 pass | 单 attempt 纯文本流 B1–B8 全过（首句 `s-7-1` chars=11、后续 `s-7-2`/`s-7-3` 连续、seq 递增、chars 去前导空白）。**多 attempt 同轮冲突**：C9b 实测第二次 start 后 final 句重新用 `s-5-1`（期望 `s-5-2` 起），C9c `queuedBySession` 的 `s-5-1` 被 final 覆盖 → H-1。 |
| §3.3 PlaybackState 快照 `{lane,sentenceId,offsetChars,ducked,updatedAt}`；`/voice/played` 405/400/200、offset clamp、未知句/offset≤0 不登记、同句只一条、talk 不记 work 账本 | ✅ pass | 探针 E0–E17 全过：GET→405、缺 session→400、合法→200；`offsetChars` 非数字/负数/Infinity→0、小数向下取整、2e9→1e6；快照字段齐全、按 sid 隔离；未知句与 0 不登记；`lane=talk` 不碰 work 账本；同句重复只更新同一条；响应仅 `ok,session,played`，无正文。 |
| §3.3 / §1.3 已播只由客户端权威：入队≠已播；写回 = 已播 ∪ final；partial 截断 + 完整 final；无 played 纯文本写回完整 final | ✅ pass（单 attempt/单轮场景） | D1b 入队后 `spokenByTurn` 无条目；D2 cut 未回报→写回不含旁白仅 final；D4 整句已播旁白+final 顺序正确；D6 partial 4/17→截断 4 字 + 完整 final 且只出现一次；D8 无 played 纯文本写回完整 final 且不重念；D14 整句全已播写回不重复。D17 写回失败（outbox 不可建 + recordTurn 网络失败）后已播/已入队账本仍在（catch 路径未清账本）。**多 attempt 冲突见 H-1，多轮单槽见 M-1**。 |
| §3.7 事件：`speech/queued {id,lane,kind,seq,chars}` 无正文、`speech/cut {lane,sentenceId,offsetChars}`、`work/final {turn,chars}`、`encodeSse` 后信封完整 | ✅ pass（SSE）；⚠️ work/final 门禁见 L-2 | B4/B4b、C2b、C5/C5b、F5/F6、H0–H6 全过；SSE 原始文本无正文/工具名/参数。`work/final` 只在 `speechGate(sid)` 非 null 时发（L-2）。 |
| §5.2 三级判定：final 只取最后一条且晚于所有 tool/call+tool/result；commentary 只审计不念；tool 不算 | ✅ pass（vis 已由 m2-1b 审查） | C4 只念 tool/result 之后 final；C10 工具→无 final 不念不写；C11/C12 aborted/interrupted 仍写回 `source='stop'`。 |
| §5.2 流式策略：text-delta 切句入队、grace 投机、工具出现立即 cut、工作轮后续 text 不念 | ⚠️ 部分 pass | 基础时序 B1–B8、C1–C3、C7–C8、voice-stream 回归通过：<8 不切、末尾终止符待定、grace 后首句入队、继续追加不重吐、end 冲尾不重吐、thinking 未闭合不吐、闭合后仅正文、block-start(tool) 立即 cut、工具后 text/end 不入队、轮末 final 句子号继续递增（单 attempt 场景）。**H-3**：grace 内切 video 的旧定时器晚到入队（G2/G2b）、关闭朗读后在途流继续入队（G4）、新 attempt 覆盖旧 pending 清不掉旧定时器（G5）。 |
| §5.2 写回=已播∪final 去重、已念不重念 | ⚠️ 部分 pass | 简单纯文本与工具轮通过（D4/D6/D8/D14、F3/F4）；**H-2** Markdown/think 前缀 pure-text final 轮末重复入队（D10/D12）；**H-1** 碰撞会污染 played 账本使 partial 变整句（C9d）。 |
| §8 S-03 纯文本轮：final 被念 + 写回含 final | ✅ pass（普通文本） | S-03 探针通过；D10/D12 属格式化/think 文本的重复入队缺陷（仍被念且写回正确，但多念一遍）。 |
| §8 S-04 文本→工具→文本：只念 tool 后 final；旁白不进 `/voice/queue` | ⚠️ 条件 pass | S-04a/b：工具在 grace 内到达→旁白从未入队，轮末只念 final；S-04c/d：工具晚于 grace→旁白已入队而后被 cut（§5.2 grace 投机窗口的设计结果，非实现偏差）；literal「旁白不进 /voice/queue」仅在 grace 内工具成立。另 H-1 会污染该常规路径的 sentenceId/已播账本。 |
| §8 S-05 工具→无收尾：全程无 TTS、写回跳过 | ⚠️ 条件 pass | C10/S-05 工具先到且无 final：无入队、无 work/final、无写回、账本清理。若工具前已有 commentary 且超过 grace，投机窗口内已可能入队/开播，随后 cut；见 L-3（设计张力）。 |
| thinking 防御剥离（§5.2 第 6 条） | ✅ pass | B9/B9b/B9c 未闭合 `<think>` 不切不入队不泄漏；B10/B10b 闭合后只念正文；D11/D12 只念正文（但 D12 轮末重复一次，归 H-2）。 |
| 钩子顺序：turn-stopping 朗读与写回共存 | ✅ pass | F1 两个监听（朗读先注册、写回后）；F8 在两钩子之间插入观察者：已播账本仍在且 final 已入队；F9 写回含已播旁白+final；F2–F7 真实 emit 完整轮：队列不重念、写回完整 final、事件齐全、账本清理。 |
| 不泄漏：事件 / `/voice/played` 响应 / 测试缝 | ✅ 事件与响应；⚠️ 测试缝 | I1 事件总线无用户/助手正文、工具名/结果；I2 played 响应无正文/工具名；H3 SSE 原始文本无正文/参数；I4 生产模式（未设 `LYSMOR_TEST_HOOKS`）`ctx.__lysmorTest === undefined`。I3 在测试钩子打开时 exposed seam 的 `streamSpeech`/`spokenByTurn`/`queuedBySession`/`spokeTurns` 含助手正文（测试自身断言 `text` 依赖）→ L-1（仅测试）。队列项含 text 属 TTS 素材，不算事件泄漏。 |
| 进度/文案不回归 | ✅ pass | `src/turn/progress.js` sha 与 m2-3b 基线一致（`086C9D8C…`）；progress 测试、say-wiring、runtime-apply、voice-runtime 全绿；M2-4 未改 progress 语义。 |

## 3. 独立探针结果

脚本：[`.out/rev-m2-4/probe.mjs`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/probe.mjs>)（自写，独立于实现者测试；每个插件实例经 `makeFakeCtx` 真 `apply(src/index.js)`，真实路由/监听/定时器，`LYSMOR_COMPANION_DIR` 隔离配置与 state，子进程外不污染真实目录；lib 另以 `lib/index.js` 真加载）。结果：**143 项 / 130 通过 / 13 失败**；按节：

| 分节 | pass | fail | 说明 |
|---|---|---|---|
| config | 5 | 0 | 默认值、夹取、合法值、resolveVoice 默认/透传 |
| pure-text-stream | 22 | 0 | 纯文本全流程、thinking、env grace 优先级、事件无正文 |
| tool-round | 23 | 3 | 工具前 cut、事件、block-start、工具→无收尾、aborted/interrupted 均过；C9b/C9c/C9d-5 为 H-1 |
| enqueue-not-played | 22 | 5 | BLOCKER-2 修复全过；D10/D10b、D12/D12b 为 H-2，D16 为 M-1；D17 写回失败留账本通过 |
| voice-played | 22 | 0 | 405/400/200、clamp、未知/0、talk 隔离、同句去重、零事件、不改队列 |
| hook-order | 9 | 0 | 两监听共存、中间观察者、完整轮 emit |
| race-gate | 7 | 4 | 多会话租约隔离通过；G2/G2b/G4/G5 为 H-3 |
| sse-envelope | 7 | 0 | 真实 /voice/events：信封字段、三类事件、payload 白名单、无正文泄漏 |
| leak | 3 | 1 | I1/I2/I4 通过；I3 测试缝含正文（L-1） |
| scenarios | 6 | 0 | S-03、S-04(grace 内/外)、S-05 工具先行 |
| lib-parity | 4 | 0 | 重建后 lib 运行时验证 BLOCKER-1/2 修复 |

关键失败输出原文摘要：
- `C9b actual ["s-5-1","s-5-2"] expected ["s-5-2","s-5-3"]`
- `C9c actual "最终版本已经写完了。" expected "我先看看这段代码。"`
- `C9d-5 actual ["我先看看这段代码。\n最终版本已经写完了。"] expected ["我先看看\n最终版本已经写完了。"]`
- `D10 actual ["记得带伞 ，外面下雨了。","记得带伞 ，外面下雨了。"]`（queuedEvents=2）
- `D12 actual ["正式回答在这里，记得喝水。","正式回答在这里，记得喝水。"]`
- `D16 actual ["第一轮最终答复。"] expected ["第一轮旁白说完了。\n第一轮最终答复。"]`
- `G2/G2b grace 内切 video：cut 后队列仍有 text ["第一句话足够长了吧。"]`
- `G4 关闭朗读后总 text 数 3（期望 1）`
- `G5 新 attempt 后旧 turn=33 的 "旧尝试的第一句话足够长。" 仍入队`
- `I3 seamLeaks=["assistant text in ledger seam"], textHolderKeys=["streamSpeech"]`

## 4. BLOCKER-1 / BLOCKER-2 关闭验证

| 项 | 判定 | 证据 |
|---|---|---|
| **BLOCKER-1**：`/voice/played` 不得发布 `speech/cut` | **关闭（src+lib）** | [index.js:2871-2918](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L2871-L2918>) 无 `eventBus.publish`、无 `cutSpeech`。探针 E14：调用前后 eventBus 事件总数相等、`speech/cut` 计数 0；E15：`/voice/queue` 前后 JSON 完全相同（无 cut 条目）；F 探针三类事件仍正常。lib K2b 同样零新事件。变异 b（插入 publish `speech/cut`）→ 对应测试真红。 |
| **BLOCKER-2**：入队≠已播；写回只认客户端 played 账本 ∪ final | **关闭（src+lib）** | [index.js:711-746](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L711-L746>) `enqueueSentences` 只写 `cur.queued`/`queuedBySession`，不写 `spokenByTurn`；[index.js:2896-2914](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L2896-L2914>) 仅 `/voice/played` 写账本，且只按已入队 sentenceId 对应文本登记/更新。探针：D1b 入队后无账本；D2 未回报被 cut 旁白不进写回；D4 完整回报后才进且在 final 前；D6 partial 写回截断+完整 final；D8 无回报写回完整 final；E 路由全部通过；lib K1b 无条目。变异 a（入队写账本）→ 20 测 5 红；变异 c（写回忽略账本 / spoken=[]）→ 20 测 3 红。 |

**注意**：上述两项的关闭仅在既有单 attempt / 单轮路径成立；H-1 是「已播账本被 sentenceId 冲突污染」的新变体（见下），不是原 BLOCKER-2 复现，但同样破坏「未播不写回」。

## 5. 变异负控（真做、逐字节恢复、记 sha）

因工作树 src 正被并行会话使用，变异在字节一致的隔离副本 `.out/rev-m2-4/mut/` 执行（复制 `src/tests/lib/package.json`；复制后 `src/index.js` sha 与工作树一致 `637ad56d…`）；每组写入变异→跑 `node --test tests/speech-wiring.test.mjs`→从内存原始 Buffer 写回→校验 sha。工作树 `src/index.js` 前后 sha 均为 `637AD56DFCD0E35FA2D9E276CB3CF14F2A5D77D84CEEAC222DBCD79D0B692AD5`。工件 [`mutation-results.json`](</D:/DSH-PLUGIN/Lysmor/.out/rev-m2-4/mutation-results.json>)。

| 组 | 变异 | 变异文件 sha256 | 结果（20 测） | 变红用例（摘要） | 恢复 |
|---|---|---|---|---|---|
| a | `enqueueSentences` 把每条入队句同时 push 进 `spokenRecordFor(sid,turn).items`（`offsetChars=item.chars`） | `cb79b8000dea40d894e34ac4bf6aaa5ef861fc033f13fdf636797d774d4dc4b4` | 15 pass / **5 fail**，exit 1 | 工具轮旁白入队即登记；写回=已播∪final；partial 写回；入队≠已播（无 played）；纯文本无 played 不重念 | 恢复后 sha `637ad56d…` 一致，20/20 绿 |
| b | `/voice/played` 在 `playbackState.set` 后 `eventBus.publish({type:'speech/cut', payload:{lane,sentenceId,offsetChars}})` | `8ac7ea10d3068d6165f0765495a9bade06561cf4469d15f6b9ba90d8503174a3` | 19 pass / **1 fail**，exit 1 | `POST /voice/played：405/400/200；存 playbackState 快照、不发布 speech/cut…` | 恢复后 sha 一致，20/20 绿 |
| c | `writebackTurn` 内 `const spoken = spokenForTurn(sid, turn)` 改为 `const spoken = []`（写回忽略已播账本） | `a24b76507ea78a227abcd1ac53334959dcc2c30e7c2043ac8f141a348a6f2f91` | 17 pass / **3 fail**，exit 1 | 写回=已播∪final；partial 写回；已播即算（cut 旁白整句已播→写回含该句且在 final 前） | 恢复后 sha 一致，20/20 绿 |

三组均被现有测试真杀死，无变异缺口；注意现有测试的**探针盲区**是 H-1/H-2/H-3/M-1（不在上述三种变异内，而是独立探针发现的新路径）。

## 6. 问题清单

### H-1（high）同轮新 assistant attempt 的 sentenceId 从 0 重置，与已入队/已 cut commentary 冲突并污染已播账本

- **位置**：[index.js:659-680](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L659-L680>) `newTurnSpeech` 固定 `sentenceSeq: 0`；[index.js:798-801](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L798-L801>) `start` 直接 `newTurnSpeech`，未用 `nextSentenceSeq(sid, turn)`（而轮末 [index.js:1003-1004](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1003-L1004>) 用了）；[index.js:715-717](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L715-L717>) 生成 `s-<turn>-<seq>`；[index.js:736](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L736>) `queuedBySession.set` 覆盖；[index.js:2902-2905](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L2902-L2905>) 按 sentenceId 更新账本条目只改 offset（`clamped = Math.min(offset, q.chars)` 用新 q 的 chars）。
- **触发**：S-04 常规路径——第一段流式 commentary 超过 grace 入队 `s-5-1`，`tool-call-delta` cut；工具结果后 DSH 开新 attempt `start`（m2-3 审查已确认 tool/result 后新 attempt start），final 流式入队却仍分配 `s-5-1`。C9 实测 final 两片 id 为 `["s-5-1","s-5-2"]`，而 commentary 已占用 `s-5-1`；`queuedBySession.s-5-1` 被 final 覆盖（C9c）。
- **后果**：C9d 实测——客户端先回报 commentary partial `4/9`，cut 后 final（同 id `s-6-1`）播完回报 `offset=10`，账本仍存 commentary 原文但 offset 变 10（≥9 视为整句已播），写回变成 `我先看看这段代码。\n最终版本已经写完了。` 而非应有的截断 `我先看看\n最终版本…`。把未播内容写进鱼脑，直接违反 §1.3/§3.3「已播以客户端权威」与「已播即算/未播不写」。
- **修复建议**：`start` 创建新 `cur` 时用 `nextSentenceSeq(sid, turn)` 初始化 `sentenceSeq`（需同时覆盖 `queuedBySession` 与 `spokenByTurn` 中该 turn 已用最大序号；并确保已 cut 但仍留在 `queuedBySession` 的条目计入）；或按轮维护跨 attempt 的序号/账本。补回归：工具轮两 attempt 流式（commentary→tool→final）sentenceId 唯一递增；partial commentary+整句 final 的写回截断正确。

### H-2（high）Markdown / think 前缀纯文本 final 在轮末被重复整段入队

- **位置**：[index.js:1063-1071](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1063-L1071>) 的 `spokeTurns` 去重比较的是 `cur.queued` 拼接文本 `done.text` 与原始 `finalText` 的 `normText`（去空白但不去 Markdown/think）；一旦不等就落入 [index.js:967-1007](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L967-L1007>) `enqueueTurnFinalText`，后者只按 `spokenForTurn(sid, turn)`（客户端 `/voice/played` 的**已播**账本，且只计 `offsetChars >= chars` 整句）做多重集去重，未用 `cur.queued`/`spokeTurns` 的流式已入队文本；若此时没有整句已播回报，`remaining` 包含整段 final 并再次入队。
- **触发/证据**：D9/D10：raw `**记得带伞**，外面下雨了。` 流式入队 sanitize 后 `记得带伞 ，外面下雨了。`；turn-stopping 后队列出现两条相同文本、`speech/queued` 2 条。D11/D12：raw `<think>秘密推理过程</think>正式回答在这里，记得喝水。` 流式只念后半句；turn-stopping 后再入队同一句。这两类在正常时序下轮末早于整句播放完成（或客户端尚未回报），因此会重复朗读。
- **修复建议**：轮末 final 去重时，把同一 turn 流式已入队（`cur.queued`/按轮保存的 streamed 文本或清理后的 pieces）也纳入「已念/已入队」多重集；比较应针对 splitter final=true 后的 pieces 或统一规范化（去 markdown/think 后）进行，而不是只比 raw final。补回归 D10/D12，并保留简单纯文本不重念用例。

### H-3（high）朗读撤销/替换未清理 pending grace 定时器与在途流，cut 后仍会入队

- **位置**：[index.js:752-762](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L752-L762>) `pushSentences` 的定时器回调只判 `cur.work`，不判 `speechGate`/当前 `streamSpeech` 是否仍是自己；[index.js:575-579](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L575-L579>) `setVoiceMode` 非 voice 只 `streamSpeech.delete`+`cutSpeech`，不清旧 `cur.graceTimer`；[index.js:798-801](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L798-L801>) 新 `start` 直接覆盖 `streamSpeech` 也不清旧定时器；[index.js:803-823](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L803-L823>) 对已存在 `cur` 的 chunk 不再取 `v=speechGate(sid)`、`speak-mode` 路由（[index.js:2998-3013](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L2998-L3013>)）关 `voiceSpeak` 时也不清理 `streamSpeech`/`cutSpeech`。
- **触发/证据**：
  - G2/G2b：grace=80ms，收到首句 text-delta 后立即 `POST /voice/session-mode {mode:'video'}` → 队列立即 `[cut]`；等 150ms 后旧定时器把 `第一句话足够长了吧。` 追加进队列，cut 后出现 text 条目（违反 voice-stream「切视频立即打断并清队列，之后不再朗读」）。
  - G4：首句已入队后 `POST /voice/speak-mode {on:false}`，继续 chunk+end → 队列从 1 条变 3 条，关闭朗读后仍继续入队后续句。
  - G5：旧 attempt `r3a` turn=33 在 grace 窗口内被新 attempt `r3b` turn=34 `start` 覆盖；150ms 后旧 turn=33 的句子 `s-33-1` 入队（旧轮残留 + 事件泄漏）。
- **修复建议**：给 `cur` 一个 cancel/clear 辅助：清 `graceTimer`、清 `pending`、从 `streamSpeech` 移除并按需 cut；`setVoiceMode` 非 voice、`start` 覆盖旧 `cur`、`frame end` 都要调用；`speak-mode off` 时删除 `streamSpeech` 并 cut 当前队列；chunk/end 处理前重新取 `speechGate(sid)`，门禁失效时丢弃 `cur` 且不入队。补 G2/G4/G5 回归。

### M-1（medium）`spokenByTurn` 每会话单槽覆盖旧轮已播账本；`clearSpeechTurn` 无视 turn 清整会话

- **位置**：[index.js:681-688](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L681-L688>) `spokenRecordFor` 发现 `rec.turn !== turn` 直接重建并替换 `spokenByTurn(sid)`；[index.js:689-694](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L689-L694>) 不同 turn 返回 `[]`；[index.js:1010-1019](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1010-L1019>) `clearSpeechTurn` 无条件 `spokenByTurn.delete(sid)`。
- **证据**：D15/D16——turn 21 旁白已 cut 且回报整句已播（账本 turn=21），turn 22 在 turn 21 写回前回报已播，`spokenByTurn.turn` 变 22；随后 turn 21 `turn-stopping` 写回只剩 `第一轮最终答复。`，已播旁白丢失（期望含 `第一轮旁白说完了。\n`）。正常串行宿主因 turn-stopping 先于下一轮且 outbox 路径同步，触发窗口窄；但写回失败/跳过、未发 turn-stopping、延迟写回或并发路径下会真实发生；且 `clearSpeechTurn` 会把新轮账本一并删掉。
- **修复建议**：按 `sid → Map<turn, items>` 存账本（或 key `sid|turn`），`clearSpeechTurn(sid,turn)` 只清该 turn；`queuedBySession` 已是 Map 但清理也应按 turn。补多轮交错探针回归。

### L-1（low，测试缝）`__lysmorTest` 暴露含助手正文的对象

- **位置**：[index.js:3649-3654](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3649-L3654>) 在 `LYSMOR_TEST_HOOKS === '1'` 时挂 `spokenByTurn/queuedBySession/streamSpeech/spokeTurns/eventBus`。
- **实测**：I3 测试钩子打开时 `streamSpeech`（以及入队/已播/已念账本在存在时的条目）含助手原文 `第二轮助手机密_LEDGER`；I4 生产模式未设该 env 时 `ctx.__lysmorTest === undefined`，没有生产暴露面。现有 speech-wiring 测试本身断言 `spokenByTurn...text`、`spokeTurns...text`，因此去掉正文需同步改测试口径。若验收把 `__lysmorTest` 也算入泄漏面，这一项严格不通过；建议要么在报告/契约中明确「仅测试构建，受 env 门禁保护」，要么给测试缝换成按需的脱敏快照（不影响行为断言的前提下）。
- 事件总线、SSE、`/voice/played` 响应、`/voice/queue` 非 text 字段均未发现正文/工具名/参数泄漏。

### L-2（low）`work/final` 只在语音门禁打开时发布

- **位置**：[index.js:1023-1050](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1023-L1050>) `turn-stopping` 钩子先 `const v = speechGate(sid); if (!v) return`，之后才 `eventBus.publish('work/final')`。`speechGate` 要求已绑定 + `voiceMode==='voice'` + `voice.enabled` + `autoSpeak` + `voiceSpeak!==false`（[index.js:628-637](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L628-L637>)）。
- **影响**：普通打字会话、TTS 关闭/不可用或视频通话轮次不会发 `work/final`；若 §3.7 的 `work/final` 被进度/观测消费当所有轮次的收口事件，会缺失。设计未明确说该事件跟语音门禁绑定；建议把 `work/final` 的发布移到 speechGate 之外（仍只报 `{turn,chars}`，分类可保留）。当前 M2-3 进度投影/客户端未依赖它，故 low。

### L-3（low，设计口径）S-04/S-05 字面期望与 200ms grace 投机窗口不完全一致

- §5.2 明确「grace 保留为工具尚未出现的投机窗口，一旦进 work 态立即 cut」；实现遵循此条（C2/C3、S-04c/d）。但因此：
  - 若工具调用晚于 grace 到达，commentary 已进入 `/voice/queue`（随后被 cut），字面「旁白不进 `/voice/queue`」不成立；客户端若在 cut 前轮询到已开始 TTS，可能已开口。
  - S-05「工具→无收尾全程无 TTS」在工具前已有 commentary 超过 grace 且客户端已取走时也会开过口（随后 cut）。
- 这是设计取舍而非 M2-4 实现偏离；建议验收口径写成「工具在 grace 内到达→零入队；否则已入队者立即 cut 且不续播」，或在真实宿主测 grace 时延并决定窗口默认值/是否只在确认无工具倾向时开窗。

### 其它低风险备注

- `classifyTurnSpeech` 异常兜底分支（[index.js:1051-1062](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1051-L1062>)）回退到「最后一条 assistant」且不发 `work/final`；`splitForSpeech` 按契约不抛，故仅极端异常路径。
- `enqueueTurnFinalText` splitter 抛错兜底用 `stripForSpeech` 整段入队，无去重；同属极端路径。
- `/voice/played` 缺 `sentenceId` 时仍 200 并更新快照（只缺 session 才 400）；与 §3.3 回报形状相比偏宽松，客户端本身不发送缺句 id 的回报（M2-5 测试有断言），建议文档明确或收紧 400。
- turn-stopping 两钩子依赖注册顺序（朗读在前、写回在后）。当前实测顺序正确且写回不依赖朗读钩子补 final（final 来自 ownEvents），但若未来调换顺序，写回先清账本会让随后朗读钩子的 `nextSentenceSeq` 从 0 起、可能再撞 H-1；建议 H-1 修复时一并消除顺序依赖。

## 7. 未覆盖与建议

1. **无真实 DSH 宿主帧轨迹/真实音频端到端**：所有探针真实性到 `makeFakeCtx` + 真 `apply` + 真路由/事件监听 + 真实定时器；未启动真实会话验证 DSH 的 `attemptId` 节奏、`tool-call-delta` 与 session `tool/call` 相对时延、真实 TTS/播放回报时序。H-1 的多 attempt 路径从 m2-3 审查的「tool/result 后新 attempt start」结论高度可信，建议修复后用真实会话回放/录制确认。
2. **M2-5 客户端未在本报告独立审查**：本报告只读取/运行了现有 `voice-client/playback-client` 测试（均绿，含 TTS 失败回退气泡「我说不出来，你看字」），服务端只保证切句失败回退整段入队、判不出 final 不朗读；未发现服务端必须出文本气泡的缺口——§5.2 的文本气泡由客户端负责。客户端对 `speech/cut`、`/voice/played` 的消费以另行审查为准。
3. **TTS 真实网络失败/超时未测**：只经代码路径与现有客户端测试确认，未打真实 MiMo。
4. **建议修复顺序**：先修 H-1（sentenceId/序号跨 attempt 唯一）与 H-2（final 去重纳入流式已入队文本）——两者都会直接破坏 S-03/S-04 的朗读/写回正确性；再修 H-3（撤销/覆盖清理定时器与门禁复核）；M-1 可同批把账本按 turn 隔离。补对应回归（C9/C9d、D10/D12、D16、G2/G4/G5）后重跑指定 9 文件 + 全量 + 本报告探针。
5. 修复完成后记得再 `node build.mjs`，保持 src/lib 全树一致；本次最终已核对一致（`index.js` `637AD56d…`，`events.js` `E5078BE1…`）。

---

**最终裁定：needs_revision**。上一轮 BLOCKER-1、BLOCKER-2 已关闭并有变异负控；配置、单 attempt 纯文本流、工具轮 cut、/voice/played 路由与 SSE 信封/无泄漏主体扎实。但 H-1/H-2/H-3（high）与 M-1（medium）是独立探针可重复触发的真实行为缺陷，现有测试未覆盖，须修复并补回归后再复审。
