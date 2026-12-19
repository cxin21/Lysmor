# Lysmor 通话全双工插话、内部过程不外显与说话对象判断 —— 技术解法与调研结论（2026-12-18）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)；M7 已落地部分归口 research/2026-12-18-m7-improvements-design.md；早期非目标段与 M7 冲突，见 ADR 0002

> 依据的假设：以本仓库 commit `3ee5fd0`（v4 M0–M6 已完成并推送）为基线，通话发生在 DSH Web 客户端（浏览器 AudioWorklet 采集 + 本地 RMS VAD → `/voice/asr` → `/voice/say`）与本地插件/DSH 会话之间；主要使用者是阿澈，但允许外放、旁人或视频背景音；ASR/TTS 走小米 MiMo 云端、LLM 走 DSH 配置的模型。
>
> 约束清单：① 思考/工具调用不外显，工作照常推进；② 对话非必要不打断工作，但及时回应；③ 自动判断说话对象是否是她及是否需要回应；④ 落到现有 M6-1 基线，单脑白名单（她的话只能由 DSH 会话 W1/W2/W3 产生）；⑤ 真实设备声学/声纹 EER 等实验本轮不做，列为未执行验收边界。

**实现状态口径（先读）**：M7（Stage 1 barge 说话人门、Stage 2 voice.speakMaxChars、Stage 3 本地声纹 provider 桥）已于 2026-12-18 落地并验收，详见文末「M7 更新」；下文早期段落中「barge 门未实现 / speakMaxChars 后续非目标」的旧口径已被 M7 覆盖。**WP-A/WP-B/WP-C 均已在当前工作树落地**（`src/turn/addressee.js`、`src/speech/voiceprint.js`、config addressee 块、say.js addressee 判定与 `onAccepted`/并行判定、index.js `/voice/say` 接线与 judge/`onAccepted`/`/voice/status` probeTimeoutMs/purpose 透传、client.js 证据采集与 probeTimeoutMs、voiceprint 许可注释等）。§2–§5 描述当前实现契约；全量实测 **908 tests / 907 pass / 1 skip / 0 fail**（约 52.4s，详见附录）。**barge 说话人门明确未实现，列为后续非目标**。

## 1. 解法总览

### 1.1 现状链路（M0–M6 基线 + 本轮 addressee）

```
浏览器                                       DSH 宿主进程（插件 src/index.js）
麦克风 getUserMedia(echoCancellation/noiseSuppression/AGC)
  └ AudioWorklet(RMS, 6144帧批, PCM) → endpoint machine      （src/audio/capture.js、client.js createWorkletVadEngine）
        ├ preview/final → POST /voice/asr（WAV base64）  → MiMo ASR → {text}
        ├ 通话中检测到说话：barge 状态机（duck→suspend→commit/resume；warmup 3s / 500ms / 2s）
        └ final 有效文本：取 addressee 证据 → 交付时取 seq →
             POST /voice/say {text, t0, seq, epoch, utteranceId, addressee}
                 └ sayService.say()  [M6-1: seq/epoch 排序、t0 窗、迟到守卫]
                        ├ addressee 判定（规则 0ms；语义 ≤200ms） ∥ gate 规则→classifier（≤250ms）
                        │     ├ other → utterance/ignored（无正文）、ack:null、返回 ignored；
                        │     │         不 prefetch/召回、不进 gate/admission/agent/TTS、不写记忆
                        │     └ her → 使用并行得到的路由结果；onAccepted → prefetchContext（W 预取/召回）
                        ├ admission（steer/followup/inject/cancel；L1/L2/L3；X1 expired 一次重投）
                        └ talk 路由 → decideLane → T 线（独立 DSH 会话）或 O4 ack
会话事件（turn/start、tool/call、tool/result、assistant/message、turn/end、agent/assistant-stream）
  ├ vis.js classifyTurnSpeech → final / commentary（M6-4: max-tokens/DSML/超长护栏，speakable）
  ├ splitter.js splitForSpeech / sanitize → final 切句入 TTS 队列；streamSpeak=true 时流式纯文本在 graceMs 后可先入队
  ├ progress.js → {phase,turn,step,category,elapsedMs,silentMs} → SSE /voice/events、/turn/state（无正文、无工具名）
  └ 写回：已播账本（POST /voice/played） ∪ final 的 rememberedText → 鱼脑 outbox
播放：client SPEECH 并发 2、/voice/played 回报、/voice/events + 3s 轮询 /turn/state
```

### 1.2 总体设计：双线 + 四层过滤

- **工作线 W**：DSH 主会话照常思考、调工具、写文件、产 final。用户的语音对话**不是命令它停下**，只通过 admission 按需插入（steer）或升档。
- **对话线 T**：独立于 W 的短回答通道（T 线）或 O4 降级（ack）。**默认 `talk.enabled=false`，O4 只给 ack、不回答**；真实宿主隔离探针失败时诚实退 O4；不绕过 DSH 直连 LLM 生成回答（违反 single-brain）。
- **四层过滤（新增第 1 层 addressee，其余沿用）**：
  1. **L0 声学前过滤（现有客户端）**：播放态门控（播放中抬高 VAD 阈值 duringSpeech 0.09）、warmup 3s、barge 假打断恢复；无内建声学回声/旁白分类，真实外放未实测。
  2. **L1 说话对象判定（新增 addressee）**：句级证据（可选声纹分 ownerScore、唤醒词/文本称呼、echoRisk、是否正在播放 duringPlayback、语义与上下文）→ `her` / `other`；`duringPlayback` 只进语义 prompt 作为上下文，**不是**独立拒绝规则；`echoRisk≥0.8` 才在规则层拒绝。other 不回应、不进对话流/W 上下文/TTS/记忆，且**不触发 prefetch/召回**。
  3. **L2 意图路由（现有 gate + classifier）**：her 的话语判 work / talk / note / newtask / stop / backchannel；与 addressee 语义并行发起，ignored 时丢弃路由结果。
  4. **L3 动作与输出（现有 admission + lane + speech）**：steer/followup/cancel/inject；TTS 主要来自 final 与 T 线回答，`voice.streamSpeak=true` 时流式纯文本可在工具调用前投机先播（见 §2.3）；写回 = 已播账本 ∪ final。

### 1.3 三条硬要求的落点

| 要求 | 机制 | 现状 | 本轮落点 |
|---|---|---|---|
| 思考与工具调用不外显，但工作照常推进 | vis/splitter/progress：final/commentary 分流；reasoning/tool-call-delta/tool 参数与结果永不朗读；进度只报类别/步数/时长；写回=已播∪final | M2/M6-2/M6-3/M6-4 已实现并经真实日志回放；**流式投机边界**：`streamSpeak=true` 时纯文本流式 chunk 在 200ms grace 后可能先播，工具调用到达后 cut 未播，已播保留并计入写回（已播即算） | 不改 vis/splitter/progress 机制；要求严格零 commentary 投机时配置 `voice.streamSpeak=false`（轮末只读 vis final）；不新增工具/推理出口 |
| 对话非必要不打断工作，但及时响应 | M6-1 seq 排序；work→steer（L1）不 cancel；流式且无工具在跑（L2）才 cancel+followup；stop L3 cancel(keepInbox)+兜底唤醒；talk→T 线独立回答或 O4 ack | M0–M6 已实现；T 线默认关闭；**M6-1b 2.66/5.35ms 是加 addressee 前、规则命中的 ack 测量**（M6-1b §3） | addressee 在 seq 排序后进入；WP-C 已实现：addressee 语义与路由分类并行，最坏等待 max(≤200ms, ≤250ms)，不串行叠加；规则命中/规则 ignored 更快；ignored 不 prefetch/召回；O4 仍只 ack |
| 判断对话对象/是否需要回应 | 可选声纹软判定 + 唤醒词/文本称呼 + echoRisk + duringPlayback（仅语义 prompt 上下文）+ 语义分类 + 上下文 + 回退 | 目前无 addressee 层：任何可听语音都会进 ASR→/voice/say | 新增 `src/turn/addressee.js`、`src/speech/voiceprint.js`；接入 say 管线、客户端证据、配置与测试；`speaker.enabled` 默认 true 且 false 时忽略 ownerScore；无 provider 时 ownerScore=null；barge 说话人门不做 |

### 1.4 与 M6-1 的关系（沿用/改/不要重做）

- **沿用（不要重复实现）**：`say.js` 的 seq/epoch 补缺排序（seq==seqLast+1 立即处理；缺口等待 `reorderWindowMs` 默认 300ms；过期低 seq 走 stale）、t0-only 路径与有效 t0、迟到者守卫（更早 t0 作废）、同轮语义去重（NFKC+保留 Unicode 字母数字、完全相等 → duplicate）、X1 expired 只投首次过期轮一次的 `retryOnlySameTurn`、dispose 取消定时器、`gate.reorderWindowMs` 配置归一（0..2000，默认 300）；客户端在交付时取 seq、t0 在发送 final 时取、utteranceId=`u-<epoch>-<rid>`。
- **修改（已落地 WP-B/WP-C）**：`say.js` 在 **seq/t0 排序、迟到/stale 判定之后，gate/classifier 之前**调用 addressee 判定；addressee 语义与 gate/classifier 并行发起（ignored 时丢弃路由结果）；`onAccepted` 仅在判定为 her 后触发（由 index 注入，用于 `prefetchContext`；实际在路由分类已并行完成、发布 routed/进入 admission 前调用）。**ignored 的 utterance 消耗 seq，但不写入 `admittedIds`、不更新 `lastDeliveredT0`、不触发 prefetch/召回**；同 id 在 ignored 之后重试按 stale-seq/迟到语义处理（outOfOrder/ack late），不是 duplicate。`index.js` 的 `/voice/say` 与 `/voice/asr` 已移除前置 `prefetchContext`（全仓仅 `onAccepted` 回调调用）；addresseeJudge 通过 index 闭包构造上下文（`buildAddresseeContext` 只含 lastAssistant/awaitingReply/digestTask）；`routeCallModel` 透传 purpose（addressee 请求为 `purpose:'addressee'`，classifier 为 `'route'`）；`/voice/status` 仅下发 `addressee.speaker.probeTimeoutMs`（clamp 10..1000，默认 150）给 client，`speaker.enabled` 由服务端 rule/decide/judge 判定、不下发。`config.js` 新增 `addressee` 默认值与归一；`client.js` 按 `/voice/status` 的 probeTimeoutMs 采集并透传 `addressee` 证据（可选 `window.__lysmorSpeaker.probe`）。
- **不要做（非目标）**：不重写 gate 六路由/五态（含 R1 整句 backchannel 优先；她刚问完问题用户答“好”当前仍判 backchannel、不触发回答，本轮不改 gate R1）；不改 `barge.js` 常量；barge 帧说话人门已由 M7 Stage 1 落地（2026-12-18：旁人只 duck 不打断，owner/unknown/无 provider 旧行为；见文末 M7 更新）；真实外放/AEC 仍未做；不用直接调用 LLM 生成“她的话”做 O4 兜底（违反 `src/single-brain.js` 单脑白名单：她的发言只能由 DSH 会话 W1/W2/W3 产生）；不把 addressee 放在 HTTP 路由外层直接 return（会让该句不消耗 seq → 下一句等 300ms 缺口）；不重复实现 M6-1 排序/去重；不实现 pending-turn 1.5s 合并（见 §6.1）。

## 2. 思考与工具调用不外显：具体机制与数据流

### 2.1 四个可能泄漏的出口与原则

1. **TTS 朗读队列**（/voice/queue → 客户端播放）：来源为 ① `splitForSpeech(final)` 的 final 句、② T 线回答（`lane:'talk'`）、③ `voice.streamSpeak=true` 时流式 text-delta 在 `graceMs` 后可能先入队的纯文本句（投机朗读；工具调用到达后未播部分 cut，已播保留）；当前 ack 只作 UI 文案，不入 TTS。**reasoning-delta、tool-call-delta、tool 参数与结果永不朗读、不入队**。要严格零 commentary 投机，配置 `voice.streamSpeak=false`（轮末只读 vis 判定的 final）。
2. **语音事件/对话流**（SSE /voice/events、/turn/state、callbar）：只出现阶段元数据（phase/turn/step/category/elapsedMs/silentMs），不出现工具名、参数、结果、正文。`utterance/ignored` 只带 `{id,target,source,confidence,reason,latencyMs}`，无正文。
3. **写回记忆/outbox**：`vis.rememberedText = spokenLedger ∪ final`（去重）。未播的 commentary/reasoning/tool 内容不入写回；但**已播的 pre-tool 旁白会保留在已播账本并进入写回（已播即算）**；中止轮只写 user+已播（source=stop）；max-tokens 失控轮与 DSML 纯残片不写回。
4. **界面提示**：progress label 只有类别词与步数/秒数（“看文件… · 第 2 步 · 8s”），goalGist 只取真实用户消息（role 显式 user 且 source.kind 为 user 或缺省）。

### 2.2 轮末可见性判定（vis.js，现状）

- **输入**：会话事件数组 + turn（真实 DSH 日志中 turn/start 的 `data.turn` 存在率 752/752）。事件类型：`turn/start`、`step/start`、`tool/call`、`tool/result`、`assistant/message`（content 块 text/reasoning/tool_call）、`turn/end`（reason.kind 如 completed/max-tokens/error/aborted）、`user/message`。
- **判定条件**（`classifyTurnSpeech`）：final = 严格晚于该轮 max(lastToolCall, lastToolResult) 的 assistant 文本；之前的一律 commentary；final 若命中 M6-4 护栏则降级：
  - `turn/end reason.kind === 'max-tokens'` → final=null，reason=`incomplete-max-tokens`（`allowIncomplete===true` 仅放行小输出，>maxFinalChars 仍 null、reason=`oversize`）；
  - 文本 > `maxFinalChars`（默认 20000 UTF-16 **常量**；vis 函数选项可传，**config 尚未接**）→ completed 轮保留 final 但 `speakable:false`、reason=`oversize`（写回仍含全文；不朗读）；
  - 含 DSML 工具调用残片：结构标记剥除后剩余正文 ≥24 非空白字符 → final=剥除后的正文；否则 final=null，reason=`dsml-tool-call`；弱裸标记（无结构）且剥除后剩 1–23 字时按普通 final 保留原文（避免把语法说明误杀）；
  - `orderEvents` 容忍无 time/seq 的 session header；全部可比事件有 time 时按 time（再 seq）排序；否则若全部有 seq 按 seq；否则保持传入顺序。
- **输出**：`{turn, final:{messageId,text,turn,speakable,speechBlockReason?}, commentary, tools, replies, reason, rememberedText, remembered}`。
- **失败/降级**：会话读取失败/事件缺失 → `safeDefault` 返回 final=null（不朗读）；若已有已播账本，rememberedText 仍保留已播项并可写回（不是“绝不写回”）；只有 commentary → 不朗读不写回；turn 未结束（无 turn/end）时按已出现事件判定，轮末由 turn-stopping 路径再次分类。

### 2.3 流式期间的保护（index.js，现状）

- 输入：`agent/assistant-stream` 帧（start/chunk/end）：text-delta、reasoning-delta、tool-call-delta。
- 判定与动作：
  - 收到 text-delta：先入 `streamSpeech` 缓冲；`voice.streamSpeak`（默认 true）为 true 时，纯文本句在 `graceMs`（默认 200ms）到点且仍未出现工具调用时**即可入队**（`pushSentences` 定时器；是流式中途而非等轮末）；若随后出现 tool-call-delta/工具块：`markWorkTurn` 置工作态、清 pending/graceTimer，已入队/已播的走 `cutSpeech` 停播，未播的丢弃；后续 text-delta 忽略；轮末只念 final；`voice.streamSpeak=false` 时整轮不流式入队，仅轮末由 vis 判定的 final 整段切句。
  - 收到 tool-call-delta 或工具轮/工作态：`cancelSpeechStream(sid)` + `markWorkTurn`（必要时 cutSpeech，队列里可能留 cut 标记）；已播部分不追回；后续 text-delta 忽略；轮末只念 final。
  - `turn/end` 属于 {max-tokens,error,aborted,interrupted}：`abortSpeechForFailedTurn` 清 streamSpeech/pending/graceTimer/该轮 queuedBySession 与 spokeTurns，必要时 cutSpeech 并发布 speech/cut；**保留已播账本**；completed 不误 cut。
- 失败/降级：TTS 合成失败 → 文本/队列不冒充已播，客户端拿不到音频时保持静默；`/voice/played` 只由客户端上报真实播放边界；SSE 断线 → 3s 轮询 /turn/state 兜底。

### 2.4 进度投影（progress.js，现状）

- 输入：全部 session 事件（含真实 DSH 的 `tool/ptc-dispatch-start`/`tool/ptc-dispatch`、`job/registered`、注入的 `user/message` kinds）。
- 判定与输出：`WorkFrame {phase:'thinking'|'streaming'|'tool'|'idle'|'aborted', turn, step, category?, elapsedMs, silentMs, at}`；`labelFor` 工具期用工具自身时长（M6-4 后 S-22 实测 45.869s 显示 41s 而非 419s）；`digest {task,step,elapsed,last}` 只给 gate/classifier/T 线用。
- 关键规则（M6-3）：
  - **结束态总闸**：endedAt≠null / idle / aborted 的会话只能由 `turn/start` 重新打开；turn/end 后注入的 `user/message`（source.kind 为 dsh-context-compression / dsh-rewind / time-context / runtime-context / agent-message / subagent-settled / agent-teams / ptc-mode / compact-checkpoint 等）不改变 phase、不刷新 feedback、不复活；TTL 可正常淘汰。
  - **goalGist 过滤**：只接受 role 显式为 `user`（顶层或嵌套至少一处，给出即须为 user）且 source.kind 为 `user` 或缺省（旧 fixture）的消息；其它 kind 全部忽略。
  - **工具类别**：`categorizeTool` 精确映射（示例：ops_bash/pwsh/run_code→shell；read/glob/grep/ops_glob/ops_inspect_local_file→fs-read；write/edit/apply_patch→fs-write；web_fetch/web_search/read_url→web；list_agents/wait_agent/subagent→subagent；todo_write/create_goal/job_list/run_design_skill/unlag_refresh→other；完整表以 progress.js 为准）；PTC 内层 `tool/ptc-dispatch-start.data.name` 只更新类别不离开 tool、不存 name/args；`job/registered.kind` 仅在 tool 期 other/shell→shell；多调用用 pendingTools(callId) 管理，全完成才回 thinking。
- **不泄漏**：frame/digest 永不存工具名/参数/结果/正文；真实日志 356,511 个输出串 0 泄漏（M6-3 报告）。
- 失败/降级：事件钩子抛错被隔离不影响主轮；过期会话由 TTL/maxSessions 清理（M6-3 后 ended 可淘汰；活跃不淘汰）；无事件时 frame 为 null（/turn/state 返回无）。

### 2.5 切句、播放与写回（splitter / /voice/queue / /voice/played）

- `splitForSpeech(text,{final})` 先 `stripInlineThink` 再 `sanitizeForSpeech`（去闭合 thinking 段、Markdown/代码围栏）再切句。**精确阈值**（splitter.js）：首句目标/最小 minFirst=8、fallbackPunctAt=20、**硬上限 maxFirst=60**；后续第 n 句目标 = min(rest=32, 8×2^(n-1))（8→16→32），**硬上限 maxRest = round(32×1.5)=48**（不是 60）；final 冲尾段正文 >rest 也记 degraded。未闭合 `<think>` 返回 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:true}`（`thinking:true` 标记，不是 overhang/degraded）。
- **失败降级**：splitter 抛错（`splitForSpeech` 异常）→ 用 `stripForSpeech(text, tts.maxChars || 400)` 单片入队（超过 400 截断，**不是整段全文**）；没有 `failed=true` 字段（`failed` 只是局部变量）；正常返回空 pieces/thinking 时不入队。
- 客户端 `/voice/queue` 拉取按 seq 播放（并发 2），每句播完 POST /voice/played 回报 offsetChars；服务端 `spokenByTurn` 是唯一已播权威；写回 `rememberedText = merge(played, final)`（只有完整已播项覆盖 final；部分播放不覆盖 final）。
- **H-4 口径（本期明确）**：本期**默认保持现行整篇朗读 completed final，不改默认**；长 Markdown 报告（p50 1578、p90 6775 字符；98.8% degraded）的整篇/摘要/前 N 字优化（如 `voice.speakMaxChars`）**已由 M7 Stage 2 落地**（默认 800，0=不限；流式+轮末共享预算、写回完整），不再是非目标。`maxFinalChars` 是 vis 函数选项可传，**config 未接**，默认常量 20000 UTF-16。

### 2.6 兜底矩阵（思考/工具不外显）

| 情形 | 输入/判定 | 输出/动作 | 降级 |
|---|---|---|---|
| 工具轮有两段旁白 | final 严格晚于最后 tool/call/result | 前段 commentary 不读，后段 final 读+写回 | 若事件缺失无 final → 不读不写 |
| 流式 text-delta 在工具前已入队/已播 | streamSpeak=true；200ms grace 到点且尚未出现 tool-call-delta | 已入队句可能先播；随后 tool-call-delta → cutSpeech 停播并清 streamSpeech，丢弃未播旁白 | 已播部分保留在已播账本并计入写回（已播即算）；严格零投机配置 streamSpeak=false |
| 模型失控 max-tokens | reason.kind=max-tokens | final=null，不读不写；commentary 仅审计 | 若流式已入队句 → abortSpeechForFailedTurn 清队列（已播保留） |
| 正常超长报告 | completed 且 final >20000 字符 | final 保留写回、speakable:false 不读 | 函数选项 maxFinalChars 可传、config 未接；>32k 写回按既有 32k 截断；H-4 优化已由 M7 Stage 2 落地（voice.speakMaxChars 默认 800） |
| DSML 残片 | 结构标记命中且剥除后 <24 非空白字 | final=null，不读不写 | 弱裸标记且剩 1–23 字保留原文为普通 final；无正文不读不写 |
| 进度事件/工具调用 | session/event 元数据 | 只发 phase/category/step/elapsed；不读 | 失败静默；SSE 断线 3s 轮询 |
| 写回 | /voice/played 回报 + final | rememberedText 去重写回 | 鱼脑不可达 → outbox/held 重试，不丢 |

真实日志回放证据（M6-2 校验快照 342→349 会话 / 752→762 轮，活跃日志增长）：旧“取最后 assistant”逻辑会念而 vis 正确拦截 121 轮（before-tool-result 119 + before-tool-call 2）；M6-4 修后 7/7 max-tokens → null、16/16 DSML → null、15/15 completed 超长保留 final 但 speakable:false；M6-3 修后结束态复活 262→0、turn/end 后非 idle 139→0、真实 user goalGist 100%（270/270）、工具期 shell 时间占比 99.9%→33.3%、工具 label 45s 实测 41s。

## 3. 及时回应与打断插入判定

### 3.1 信号来源（判定依据）

| 信号 | 来源（现有代码/字段） | 用途 | 失败/缺失 |
|---|---|---|---|
| 语音是否到达/何时说完 | AudioWorklet RMS VAD（threshold 0.045，播放中 duringSpeech 0.09；minSpeechMs 350、silenceMs 700、maxSegmentMs 15000、interval 80ms）+ endpoint machine（previewMinMs 400/reopenMs 800 可选；preview=true 时 final 静音阈值=max(700,400+800)=1200ms） | 切出 utterance，发送 final 时记 t0 | VAD 失败/无音频 → 无 utterance；maxSegment 强制切段仍发 final |
| 文本与时间戳 | ASR final {text}；客户端 meta {t0, utteranceId=u-<epoch>-<rid>, seq, epoch}；turnBefore=HER_WORK.currentTurn() | 排序、去重、过期判定 | 空文本/dropped/error 不消耗 seq（N-1）；旧客户端无 seq 回退 t0 窗/同步 |
| 语音终点与次序 | 客户端 seq（每页 epoch 内交付时递增）；服务端 say seqLast/seqPending | 乱序补序、迟到守卫、同轮去重 | 缺口最多等 gate.reorderWindowMs（默认 300ms，0..2000）；超时 flush 并按序推进；无效 seq 回退 |
| 业务上下文 | progress digest {task,step,elapsed,last}（仅真实用户 goalGist + 类别元数据）；workState {workPhase, toolRunning, idle}；/turn/state | R3 work 命中、L1/L2 判定、模型 prompt | digest 无 task → 规则跳过交模型；模型关闭/超时 → 默认 defaultRoute（默认 work）/L1 |
| 播放态 | 客户端 SPEECH.isAudible()；barge 状态机（duck/suspend/resume/commit；warmup 3s、500ms、2s、backchannel 400ms）；duringPlayback 证据 | barge 与打断上报；duringPlayback 写入 addressee 语义 prompt 作为上下文（不作单独拒绝规则） | AEC/播放失败 → 仅 VAD 门控；echoRisk 仅 provider/实测给出，无默认来源 |
| 路由结果 | gate R1 backchannel / R2 stop / R3 work / R4 note / null；classifier routes work/talk/note/newtask（≤250ms，minConfidence 0.6，默认 defaultRoute=work） | 决定动作档位 | 模型不可用/超时/低置信 → 回退 defaultRoute（默认 work；只有缺 classifier/模型关闭/异常统一入口才硬回 work/L1）；stop 仅规则层（模型不能输出 stop） |
| 工具/生成状态 | 会话事件：tool/call、tool/result、assistant-stream、turn/start/end | 是否 L2（流式且无工具才允许 cancel+followup）；是否 stop 后重投 | 事件丢失 → 保守 L1 steer，不 cancel |
| 说话对象 | §4 的 addressee 证据与判定（ownerScore、wakeWord、duringPlayback、echoRisk、文本/语境） | 是否回应/是否进 W/T | 声纹/模型不可用 → 回退 defaultTarget（默认 her；known-other 才忽略；precision-first 配置 defaultTarget=other） |

### 3.2 决策流程（每一步：输入 → 判定 → 输出 → 失败/超时）

1. **端点切句（客户端）**：**输入** RMS 帧；**判定** 段内 voiced≥阈值累计 ≥350ms 且静音 ≥700ms（preview=true 时 final 静音阈值 1200ms；或 ≥15s）；**输出** final ASR 请求（WAV+requestId），t0=发送 final 请求时 `Date.now()`（判停后、请求前），turnBefore 记下；**失败/降级** 上游 429/504/网络 → 客户端显示“太快了/听不清/语音失败”，不消耗 seq；旧路径回退 MediaRecorder 整段。
2. **ASR 结果交付**：**输入** {text}；**判定** 非空且 tracker 接受；**输出** 等待 addressee 证据 promise（无 provider 同步 resolve；有 provider 最多等到 `/voice/status` 下发的 `probeTimeoutMs`，默认 150ms、clamp 10..1000）后 `nextPageFinalSeq()` 取号，`deliverText(text, turnBefore, {t0, utteranceId=u-<epoch>-<rid>, seq, epoch, addressee})` → POST /voice/say；**失败/降级** 空/dropped/error/closed/tracker 拒绝不交付不取号；HTTP 失败 → 回退草稿输入路径（旧机制）；证据超时/失败只回退默认证据，不阻止交付。
3. **排序与到达**：**输入** {session,epoch,seq,t0,...}；**判定**（M6-1）：seq==seqLast+1 立即处理；seq>last+1 入 pending，最多等 reorderWindowMs 后按 seq flush；seq<=last 旧序列 → stale（none/outOfOrder/ack late；仅对已记入 admittedIds 的同 id 走 duplicate）；无 seq 带 t0 → t0 窗（effT0=min(t0,arrival)，due=max(arrival,effT0+win)）；都无 → 同步旧路径；**输出** 进入 processSay（或在 t0 路径按 due/flush 顺序）；**失败/降级** 超时正常 flush 跳过缺失 seq；dispose → E_DISPOSED；ignored 句消耗 seq（seqLast 照常推进），但不更新 lastDeliveredT0、不记入 admittedIds。
4. **说话对象判定（本轮新增，见 §4；与路由分类并行）**：**输入** 文本 + acoustic 证据（经 sanitize）+ 上下文（lastAssistant≤200、awaitingReply、duringPlayback、digestTask≤120、inCallKind（当前 index 未传，默认 voice；video 预留））；**判定** 规则→（未定且 semanticEnabled）语义模型；`other` → 诊断事件、返回 `{ok:true, ignored:true, addressed:false, ack:null, route:null, addressee:judge, admission:{result:'none',action:'none',why:'not-addressed',delivery:'none'}}`，**不**调 gate/admission/agent/TTS、**不** prefetch/召回、不写对话/记忆/TTS；`her` → 使用已并行得到的路由结果，并在发布 routed/进入 admission 前调用 `onAccepted`（index 注入，触发 prefetchContext）继续；**失败/降级** 证据缺失/非法字段忽略、judge 异常按 her 继续（addresseeErrors++）、超时/低置信走 §4.5 回退；**并行口径**：已实现（WP-C）：addressee 语义与 gate/classifier 同时发起，addressee=other 丢弃路由结果，her 用路由结果；最坏等待 max(≤200ms, ≤250ms)；规则命中/规则 ignored 更快；同一 utteranceId 在 ignored 后重试按 stale-seq/迟到语义（非 duplicate）。
5. **gate 规则层（0ms，规则命中不调模型）**：**输入** text、digest、workPhase、toolRunning（不读 duringPlayback）；**判定** R1 整句 backchannel 白名单（去空白/标点后 ≤4 字：嗯/对/好/行/是/哦/啊/哈/好嘞/嗯嗯/对对/好的/行的/OK/ok；`好，等一下` 不命中）→ backchannel；R2 整句停词精确短语（停/停下/停一下/停手/停住/别做了/不用了/不要了/取消/取消掉/算了/stop，可逐层剥 0–2 个句末语气词；有补语不算；`停`/`算了` 整句才命中，`停，把那个取消` 不命中）→ stop L3；以“取消”开头且有补语 → 直接返回 null 交模型；R3 任务实体/指代 + digest 关键词：强实体（这个/那个/刚才/上面/继续/改成/换成/别/以后）需 ≥1 个 digest 关键词命中，弱实体（用/把/看/删/存）需 ≥2 个；digest 关键词=CJK 相邻 bigram（双虚字丢弃）+ ASCII ≥2 词；命中 → work（workPhase==='streaming' 且 toolRunning===false → L2，否则 L1）；R4 第一人称陈述/记住：前缀 `记住` 或 `我`，无任务实体、无 QUESTION_MARKERS 疑问词、无 EXHORT_MARKERS 号召词；“记住”长度>2 直接 note，其余需含 `了/过` 或 NOTE_PREDICATES（喜欢/讨厌/过敏/偏好/一般/平时/习惯/爱吃/不吃/记住/害怕/受不了/以后不要/有/是）→ note；否则 null 交模型；**输出** `{route,confidence:1,source:'rule',level?,why,latencyMs}`；**失败/降级** 纯函数不抛错；空文本/无命中 → null；规则层不判 talk/newtask（R5）。
6. **模型分类层（≤gate.modelBudgetMs=250ms）**：**输入** text+digest（限长）；**输出** JSON route∈{work,talk,note,newtask}+confidence+why（≤12 字、清洗防复述）；**判定** 明显寒暄白名单短路 talk（source model）；否则调用 classifier；confidence≥minConfidence(0.6) 采纳，否则回退 defaultRoute；**失败/降级** 超时/非法 JSON/低置信 → `{route: defaultRoute, confidence:0, source:'default', why:'默认路由'}`（默认 defaultRoute=work，work 在 streaming 且 toolRunning===false 时 level L2，否则 L1）；`gate.defaultRoute` 可配为 talk/note/newtask（此时回退走该路由，不硬编码 work）；只有缺 classifier/模型关闭/统一入口异常才硬回 `work/L1`；模型不能输出 stop。
7. **T 线分流**：**输入** route=talk；**判定** decideLane({route:'talk',talkEnabled:config.talk.enabled,carrier})；**输出** T 可用（talk.enabled 且 carrier O1/O2/O3 且探测通过）→ `ensureTalkLane().ask({text,digest,persona,window})`，成功把回答入 speech queue（lane talk，kind chat）并返回 ack:null；**失败/降级** 关闭/无载体 → lane work + talk {ok:false,reason:'no-talk-lane'} + O4_ACK“稍等，我手头还在忙，做完再答你”；T 失败/超时/空 → lane talk + talk {ok:false,reason} + TALK_UNAVAILABLE_ACK“通话线暂时没有响应，再说一遍好吗”；**不调用 W 的 agent**（零 W 调用）；O4 仅 ack，不生成回答。
8. **admission 动作**：**输入** {utteranceId,route,level,text,session,expectedTurn(turnBefore),currentTurn 函数,toolRunning}；**判定**：backchannel → none；stop → cancel({kind:'user'},{keepInbox:true})（X9 空闲 → none/idle，零 agent；成功 started；失败 failed，ack stopFailed“没停下来，只停了播”；随后 X2 afterStop 检查 inbox.nextStep/nextTurn 非空补一次 followup，per-stop 幂等）；note → inject（只记不说）；newtask → followup（下一轮）；work L2 且 toolRunning===false → cancelThenFollowup（清当前流式轮 + followup **用户原句 text**；当前 say 不附进度摘要，admission.messageFrom 取 p.message||p.text，调用方可传 message 但 say 未传）；其余 work（L1/L3 脏值/缺省/工具在跑）→ steer；expired（X1）turnBefore≠当前轮 → expired，200ms 后重投一次、只投首次过期看到的同一轮（retryOnlySameTurn）；duplicate（已见同 id / 同轮归一化相同 work 文本）→ result duplicate，不调 agent，ack“这句刚说过了”；outOfOrder（M-4 统一迟到）→ none + ack late；**输出** result/action/level/turnBefore/expectedTurn/at + delivery；事件 routed/admitted 无正文；ack 按 ackFor；**失败/降级** admission 异常 → result failed/delivery failed，不冒充成功；stop 用 stopFailed；**ignored 不进入本步**（无 admittedIds、无 duplicate、无 routed/admitted）。
9. **立即响应**：**输入** /voice/say 响应；**判定/输出** 客户端 markMsg(d.ack||'')（窄条提示；ignored 时 ack=null → markMsg('')、不触发草稿回退）；T 线回答随后经 /voice/queue 播放；**S-11/延迟口径**：M6-1b 实测 HTTP ack 中位 2.66ms/p95 5.35ms 是**加 addressee 之前、规则命中**的测量（m6-1b-order.md:80、117）；M6-1c 3 轮为 36.02/5.47、23.64/5.34、22.59/5.02ms（m6-1c-order.md:23、117）；WP-C 已实现 addressee 语义（≤200ms）与路由分类（≤250ms）并行，最坏 ack 为 max(≤200,≤250ms)+开销，**不再串行叠加**；规则命中/规则 ignored 更快；并行测试（fake LLM 各 180ms）断言 her ack<330ms（串行约 360ms+），真实 HTTP 同样 <330ms（WP-C 测试通过；具体毫秒以测试诊断/报告为准）；**失败/降级** t0-only 旧客户端最多等 reorderWindowMs（300ms，best-effort）；当前 ack 是文字提示，不是语音；若要求“听到 ack”需另接预录音频播放（扩展点，本轮不做）。

### 3.3 四类边界情形的处理

| 情形 | 路由/例子 | 判定与动作 | 边界/降级 |
|---|---|---|---|
| 无关闲聊 | “今天天气怎么样”“顺便今天几号” → talk | 模型/寒暄白名单 → talk；T 线独立回答并朗读；W 零调用、不打断、上下文不污染；若 T 不可用 → O4 ack（如实说明忙完再答，不假装已回答） | T 默认关闭/探测失败 → O4；模型关闭时规则寒暄仍命中；分类超时 → defaultRoute（默认 work，不因超时丢指令，可能保守插入 W） |
| 与当前工作相关指令 | “把输出存到 out.txt”“改成 B”“用第二个方案” → work | 实体/指代+digest 命中 → R3 work；或模型 work；L1 steer 进 next-step（不取消、不重启；工具执行中也能在下一步生效）；ack“好，记下了”；若 streaming 且 toolRunning===false → L2 cancel+followup（只清生成不杀工具）；若 level 脏值/工具在跑 → 降 L1 | 模型/规则未命中但默认 defaultRoute=work → 仍 steer；admission 失败 → result failed（ack 不冒充成功）；expired 只投同轮一次 |
| 对上一句的更正 | “不对，用 B”“不是那个，用 A” | 仍为 work：含否定/实体/指代 + digest → 模型/规则 work；M6-1 排序保证 A 先、B 后（seq/t0），同轮语义去重只丢完全归一化相同的文本（“用 A”vs“不对，用 B”不同 → 两条都 steer）；模型看到顺序为 A→B，以最新为准；若上一条还在队列未发出 vs 已投递由 seq/迟到守卫保证不反序；若更早轮消息迟到 → outOfOrder 丢弃并 ack late | 若更正句**整句**命中 stop 短语（如单独“算了”）则走 stop L3（规则优先）；“算了，用 B”有补语不命中 R2，交模型；“取消…”有补语时跳过 R3 交模型；同轮同文重复（ASR 重复识别）→ duplicate 只插一次 |
| 多条几乎同时到达 | 300ms 内“用 A”“不对，用 B”；网络/ASR 乱序 | 客户端 seq 连续（交付时取号，空/dropped 不占号）；服务端 seq==last+1 立即，seq>last+1 等缺口补齐或 reorderWindowMs 超时后按 seq 升序 flush；迟到低 seq 判 stale（none/outOfOrder，不插到高 seq 后）；t0-only 客户端按 effT0 排序+迟到守卫；同轮归一化相同文本 → duplicate | 缺口超时 → flush 已到条目、缺失 seq 后续到达按 stale；**多标签页仅单活跃 epoch 为已接受默认（N-4），旧页签消息被判 stale 丢弃；多页并发为非目标**；t0-only ack 最多等 300ms；旧轮 pending 不投新轮；expired 重投绑定轮次；ignored 句消耗 seq，不占 admittedIds/lastDeliveredT0 |

补充：stop 规则是**整句**精确停词短语（可带句末语气词），不是仅句首匹配；“停一下”整句命中，“停，把那个取消”不命中；“等一下”不在停词表（不判 stop，交模型/默认 work）；对上一句的更正不能因为短/带否定被杀（“不对”不含停词）；backchannel 仅整句白名单，不按长度粗杀（“好，等一下”不命中 R1）。**已知边界**：R1 整句 backchannel 优先判 backchannel，所以即使她刚问完问题、用户答“好”，当前仍不触发回答（无 ack、无 TTS、无 admission 回答动作）；本轮 addressee 不改 gate R1，语义/上下文判断不在本轮实现，列为后续非目标。

### 3.4 超时与失败降级矩阵（及时回应/插入）

| 环节 | 超时/失败 | 行为 |
|---|---|---|
| ASR final | 429/504/超时/空 | 客户端提示（太快了/听不清/语音失败），不取 seq 不交付；不说“已完成” |
| /voice/say 网络失败/404/非 2xx | 旧客户端/卸载 | 回退草稿输入路径（不丢话）；E_DISPOSED → 失败提示 |
| 排序缺口 | 超 reorderWindowMs | flush 已到条目按 seq 升序（跳过缺失）；缺失 seq 后到 → stale；不阻塞后续正常 seq（seqLast 只增） |
| 模型分类 | 250ms 超时/异常/低置信 | 回退 defaultRoute（默认 work；source default）；work 在 streaming 且 toolRunning===false 为 L2，否则 L1；只有缺 classifier/模型关闭统一入口才 work/L1 |
| 规则停词 vs 模型 | 规则命中 | 立即动作（0ms），无需等模型 |
| addressee 语义/声纹 | 超时/异常/低置信/无 provider | 见 §4.5；规则/证据缺失不阻止交付；judge 异常按 her 继续；ignored 不 prefetch/召回 |
| admission steer/followup/inject | 宿主异常 | result failed/delivery failed；stop 用 stopFailed ack；绝不报成功 |
| expired 重投 | 200ms 后轮变/再变 | 只投首次过期看到的那一轮一次；否则 expired 零 agent |
| T 线 | talk 关闭/载体 probe 失败/ask 失败/超时 | O4 ack 或 TALK_UNAVAILABLE_ACK；零 W 调用；不冒充已回答 |
| 播放 TTS | 合成失败/断网/被 cut | 不播、不记为已播；已播账本保留；客户端 3s 轮询 /turn/state 补进度 |
| 客户端 barge | AEC 未消/回声 | warmup 3s 内不判；<400ms 记 backchannel 恢复；2s 内静音恢复；commit 只上报 played、不 cancel W（bargeCancels=false）；**barge 说话人门已由 M7 Stage 1 落地（旁人不打断；owner/unknown/无 provider 旧行为）** |
| 客户端证据 probe | provider 慢/失败/超时 | 等待 `/voice/status` 下发的 `probeTimeoutMs`（默认 150ms，clamp 10..1000）后回退默认证据（ownerScore=null、wakeWord=false），不阻塞交付 |

## 4. 说话人分辨与“她是否需要回应”

### 4.1 目标定义：五个输出类别

| 类别 | 例子 | 处理 |
|---|---|---|
| 回声/自身 TTS 漏回/噪声 | 她自己的声音、电视声、咳嗽 | 目标：不进入回应/W/T；现状由客户端 VAD/播放期阈值 0.09/warmup 3s 尽量挡，ASR 后可由 echoRisk≥0.8 判 other；**无内建声学回声分类，真实外放未实测（未做项）** |
| backchannel | “嗯”“好”“行”“okay” | R1 整句白名单 → backchannel（admission none，无 ack，只 duck 不打断，不提交 TTS）；**已知边界**：她刚问完问题用户答“好”当前仍判 backchannel、不触发回答（本轮不改 gate R1，后续非目标） |
| 真打断/纠正/停止 | “停”“等一下”“不是，用 B” | 纠正→work L1/L2；stop→L3（整句无补语规则）；“等一下”不判 stop，交模型默认 work；**“等一下”不进入 stop 词表** |
| 相关指令/补充 | “把输出存到 out.txt” | work → steer（不 cancel 工具）；立即 ack |
| 提问/闲聊/新任务 | “今天几号”“讲个笑话”“帮我建个新项目” | talk → T 线立即回答/朗读（不打断 W）；newtask → followup 排队；talk 不可用 → O4 ack（仅 ack，不回答） |

### 4.2 信号与取舍（调研 + 本机条件）

| 信号 | 用什么 | 优势 | 代价/局限 | 本方案定位 |
|---|---|---|---|---|
| 浏览器 AEC / 降噪 / AGC | `getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}})`（已启用）；播放参考 + warmup 3s | 零依赖，消自身 TTS 回声的基础；Deepgram 指南建议优先平台原生 AEC | 只消自己播放、已知参考的回声；不能消旁人/电视；对 WebAudio 本地播放是否被浏览器 AEC 参考不保证 → 必须实测；过激 AEC 会伤 barge-in | 已有：播放期门限 0.09、warmup 3s；新增可选 echoRisk 证据（由 provider/实测给出），**规则层 echoRisk≥0.8 才拒绝**；duringPlayback 只进语义 prompt 上下文 |
| VAD | 当前：本地 RMS（AudioWorklet 6144 帧批、80ms 轮询、阈值 0.045/播放中 0.09）；升级路径：Silero VAD（MIT，ONNX/wasm）或 WebRTC VAD | 免费本地；Silero 在噪声/低音量更稳（官方 README 自述，未在本机实测） | RMS 对背景噪声/远场敏感；神经 VAD 增加 CPU/模型体积 | 沿用 RMS；speechMs/能量记入证据；Silero 作为可选升级（非目标，不阻塞本轮） |
| 声纹验证（owner） | 纯逻辑 `src/speech/voiceprint.js`（`normalizeVector`/`cosineSimilarity`/`enrollVoice`/`scoreEmbedding`，默认阈值常量 `VOICEPRINT_DEFAULTS`，minSamples=2）；嵌入由可选 `window.__lysmorSpeaker.probe(samples16k)` 提供 | 区分“是不是阿澈”；本地计算可保护隐私 | 需注册样本、阈值校准；短语音/情绪/外放跨设备 EER 上升；需反欺骗（ASVspoof）；**模型/权重不随仓库捆绑，权重许可由 provider 接入方核实**（WeSpeaker/3D-Speaker 代码 Apache-2.0，权重随数据集） | 软证据：`speaker.enabled` 默认 true；true 且 provider 给分时：ownerScore≥matchThreshold(0.70) 倾向 her（仍交语义，高置信 other 可覆盖）；≤rejectThreshold(0.45) 且无称呼 → other；**speaker.enabled=false 时服务端 rule/decide/judge 入口将 ownerScore 置 null（客户端仍可 probe/发送但不参与判定；文本称呼/语义/wakeWord 仍可用）**；无 provider/未启用 → ownerScore=null（不拦截，交文本/语义/defaultTarget） |
| 说话人分离（diarization） | pyannote.audio **库 MIT**；community-1 **模型卡 CC-BY-4.0、gated**（本地需 HF token；版本接口以模型卡为准）；3D-Speaker、NeMo 等 | 多人场景区分说话人/形成声纹 | 重、延迟高、不适合每个短句；离线/实时形态与模型权重许可需逐项核实（见调研文档） | 不作主路径；仅“检测到另一人长期在场”时作为离线/后台标记（**本轮不实现**） |
| 唤醒词/关键词 | 文本称呼规则：“小满/小满同学/Lysmor”（NFKC+lower；中文子串，英文词边界）；可选本地声学唤醒词 openWakeWord（Apache-2.0）或 Picovoice Porcupine（需 AccessKey/许可） | 强信号：明确对她说；文本称呼零成本 | 每次叫名字不自然；声学 KWS 需模型/训练；Snowboy 官方公告计划 2020 年底停止服务、仅社区维护 | 文本 vocative 规则（本轮实现）；声学 wakeWord 字段由可选 provider 给（`speaker.enabled=false` 仅忽略 ownerScore；provider 的 wakeWord 仍可用，文本 vocative 始终可用）；不强制唤醒词 |
| 语义/上下文（addressee model） | 规则 + 模型分类器（≤modelBudgetMs=200ms，输出 {target: her|other|uncertain, confidence}）；上下文：lastAssistant（≤200 字）、awaitingReply、duringPlayback、digestTask（≤120 字）、inCallKind（当前 index 未传，默认 voice）；模型输入文本≤300 字 | 捕捉“跟别人说话/对她说”的语境（例如“你吃了吗”对旁人说 vs 回答她的问题） | 需要 LLM；延迟；误判；用户文本可能含注入指令（视为数据）；不返回 why 防复述 | 新增 `src/turn/addressee.js`；规则未定且 semanticEnabled 且 model 可用 → 模型；超时/低置信 → 回退；已与路由 classifier 并行（WP-C 已实现） |
| 对话连续性 | 她最后一句是问题/刚结束 → 下一句短应答更可能是对她的回应；若上句被判定 other/旁白 → 不延续 | 无需额外模型即可提升准确 | 也可能误把对旁人的“好”当回答；**当前 gate R1 优先，回答“好”不触发回答** | 作为 model prompt 上下文（awaitingReply）+ 回退默认；**不改变 gate R1**（后续非目标） |

**取舍结论（明确产品选择，不声称与调研一致）**：调研 `2026-12-18-research-speaker-addressee.md` L10 指出“误报比漏报更贵”，L174–177 对主动插话建议 precision-first（残响非播放 + VAD + 阿澈声纹高分 + 至少一个文本/连续性证据才回应；低置信只 UI 提示/短确认），L187–216 伪代码在 `user_match low && wake false` 时“不回应”。本需求的产品前提是**用户主动发起的 1:1 通话、阿澈是主要说话人**；在该前提下，漏回应阿澈的体验代价高于偶尔回应一次旁聊，因此**默认选择 fail-open：`defaultTarget='her'`**。同时提供 **precision-first 配置**：`addressee.defaultTarget='other'`（灰区/无 provider/语义不可用/低置信时默认不回应，除非 wake/vocative 或 ownerScore≥match 或语义高置信 her），并保留 `speaker.enabled`/`wakeWords`/`minConfidence` 调参。代价：默认下旁聊/电视可能被回应、额外 LLM 调用；已知 other 只有声纹≤reject（无称呼）或语义高置信 other 才忽略；默认无 provider 时 ownerScore=null，不能靠声纹拦截侧聊。所有阈值仅作初始值；真实样本校准为后续非目标/未执行验收边界（不阻塞本轮）。

### 4.3 融合判定（输入 → 条件 → 输出 → 降级）

1. **声学证据清洗（server `sanitizeAddresseeEvidence`）**：**输入** `{inCall?, ownerScore?, wakeWord?, duringPlayback?, echoRisk?, speechMs?}`；**判定** 仅保留白名单字段：inCall/wakeWord/duringPlayback 严格 true 才保留（默认 false）；ownerScore/echoRisk 有限 0..1 否则 null/0；speechMs≥0 否则 0；非法/缺失/extra 丢弃；**输出** `{inCall,ownerScore,wakeWord,duringPlayback,echoRisk,speechMs}`；**失败/降级** getter 异常/非对象被兜住回默认；无 inCall 或 inCall!==true 的旧请求默认不启用（保持现有行为）；`speaker.enabled=false` 时后续把 ownerScore 视为 null（WP-C 已实现：ruleAddressee/decideAddressee/createAddresseeJudge 入口均处理）。
2. **规则层（0ms，`ruleAddressee`）**：**输入** text、清洗后的 acoustic、config；**判定**（顺序即优先级）：① `echoRisk ≥ 0.8` → **other**（reason echo；忽略，不交付/不回应；已进入 say 则返回 ignored 无 ack）；② `wakeWord===true` 或文本命中唤起码/称呼（NFKC+lower，中文子串“小满/小满同学”，英文词边界“lysmor”）→ **her**（wake/vocative）；③ 若 `speaker.enabled!==false` 且 `ownerScore` 有效：`≤ rejectThreshold(0.45)` 且无称呼/唤醒 → **other**（voiceprint-other）；`≥ matchThreshold(0.70)` 不早停（不输出 owner-voiceprint 标记，继续由语义/默认得到 her，若语义高置信 other 可覆盖）；④ 其它（ownerScore∈(0.45,0.70) 或 null，或 speaker.enabled=false）→ 规则未定，进入第 3 步；**输出** her/other 或 null；**失败/降级** 无 provider/ownerScore=null → 未定；规则不抛错；`duringPlayback` 规则层不读（只进语义 prompt）。
3. **语义层（≤modelBudgetMs=200ms，`createAddresseeJudge`）**：**输入** 文本（截 300 码点）+ 上下文（lastAssistant 截 200、awaitingReply、**duringPlayback**、digestTask≤120、inCallKind（当前 index 未传，默认 voice；video 预留）、场景说明“可能在对旁人/电视/电话说话，也可能对助手（Lysmor/小满）说”）；**判定** `semanticEnabled!==false` 且有 callModel 时调用（purpose:'addressee'；AbortController+预算超时 abort；已实现）；模型只输出 `{target:'her|other|uncertain',confidence:0..1}`（不返回 why，避免复述正文）；confidence≥minConfidence(0.65) 且 target!=='uncertain' 采纳，否则视为 uncertain；**输出** semantic {target,confidence} 或 null；**失败/降级** 解析失败/超时/低置信/抛错 → semantic null（uncertain），不阻塞；judge 外层 catch 兜底回退（按 §4.5），永不向调用方抛错。
4. **回退（`decideAddressee`）**：**输入** text、acoustic、config、semantic；**判定** `config.enabled===false` → `{target:'her',respond:true,source:'disabled',reason:'disabled'}`；`inCall!==true` → `{target:'her',respond:true,source:'disabled',reason:'not-in-call'}`；规则命中直接采用；semantic 有效（非 uncertain 且 ≥minConfidence）→ 采用 semantic target（source model）；否则 fallback：`ownerScore≤reject`（且 speaker 启用）→ other；`ownerScore≥match`（且 speaker 启用）→ her；否则 `defaultTarget==='other'?'other':'her'`（默认 her fail-open）；**输出** `{target,respond,source:'rule'|'model'|'fallback'|'disabled',confidence,reason}`；**失败/降级** 语义不可用/超时/低置信 → fallback；无 provider ownerScore=null → fallback defaultTarget（默认 her；precision-first 配置 other）；`source='fallback'`、confidence=0.5；judge 外层再加 `latencyMs`。
5. **输出封装**：**输入** decideAddressee/judge 结果；**判定** respond=target==='her'，字段白名单（target/respond/source/confidence/reason；judge 包装补 latencyMs）；**输出** `{target:'her'|'other', respond:boolean, source:'rule'|'model'|'fallback'|'disabled', confidence, reason, latencyMs}`（decideAddressee 直接调用不含 latencyMs，judge 包装返回含 latencyMs）；**失败/降级** 本步无额外失败（字段缺失省略；上游 judge 外层 catch 兜底回 her；调用方不因坏结果抛错）。

**决策矩阵（ownerScore × 称呼/唤醒 × 语义 × defaultTarget；speaker.enabled=false 时 ownerScore 列按 null 处理）**：

| ownerScore（speaker 启用） | wake/vocative | semantic | 结果 |
|---|---|---|---|
| any | any | echoRisk≥0.8（规则最先） | other/忽略（即使 wake/owner 也先被 echo 挡） |
| any | 命中 | — | her（规则 wake/vocative） |
| ≥0.70 | 未命中 | other（≥阈值） | other（阿澈在对旁人说；语义高置信覆盖 owner） |
| ≥0.70 | 未命中 | her / uncertain / 超时 / semantic 不可用 | her（owner 高置信；即使 defaultTarget=other 也 her） |
| ≤0.45（别人） | 未命中 | 任意（规则早停，不调语义） | other |
| (0.45,0.70)/null | 未命中 | her（≥阈值） | her |
| (0.45,0.70)/null | 未命中 | other（≥阈值） | other |
| (0.45,0.70)/null | 未命中 | uncertain/超时/低置信/不可用 | defaultTarget（默认 her；precision-first 配 other） |
| null（无 provider 或 speaker.enabled=false） | 未命中 | other（≥阈值） | other |
| null（无 provider 或 speaker.enabled=false） | 未命中 | her（≥阈值） | her |
| null（无 provider 或 speaker.enabled=false） | 未命中 | uncertain/超时/低置信/不可用 | defaultTarget（默认 her；precision-first 配 other） |
| any | 未命中 | config.enabled=false 或 inCall!==true | her（disabled/not-in-call，旧链路） |

### 4.4 数据流落点

```
[client] 启动时读 /voice/status：addressee.speaker.probeTimeoutMs（clamp 10..1000，默认 150；status 不返回 enabled）
[client] worklet final:
  samples16k ──(可选 window.__lysmorSpeaker.probe(samples16k)；speaker.enabled=false 时服务端将 ownerScore 置 null，客户端不读 enabled)──> {ownerScore?, wakeWord?, echoRisk?}（无 provider → ownerScore=null, wakeWord=false）
  meta.addressee = { inCall: herCallOn()===true, ownerScore, wakeWord, duringPlayback: SPEECH.isAudible(), speechMs, echoRisk? }
  POST /voice/say {session,text,utteranceId,t0,seq,epoch,turnBefore,addressee}
[server /voice/say]
  不在此处 prefetchContext；sanitizeAddresseeEvidence(body.addressee) → evidence（仅对象；非法→undefined）
  sayService.say({..., addressee: evidence, onAccepted: (session,text)=>prefetchContext(session,text)})
[say.js] (seq/t0 排序、迟到/stale 判定之后，gate/classifier 之前；先于同轮语义去重与 admission)
  addresseeJudge({text, acoustic: evidence, session}) ∥ 路由分类（gate 规则→classifier；已并行）
  if judge.target !== 'her' / respond===false:
      // 丢弃并行路由结果；不 prefetch/召回；不写 admittedIds；不更新 lastDeliveredT0
      publish utterance/ignored {id, target, source, confidence, reason, latencyMs}  // 无正文
      return {ok:true, ignored:true, addressed:false, ack:null, route:null,
              addressee: judge, admission:{result:'none',action:'none',why:'not-addressed',delivery:'none'}}
      // seq 由 processSeqEntryLocked 照常推进；不调 admission/agent/TTS
  else:
      // 路由分类已并行完成并在此前取得结果；仅 her 判定后才触发 onAccepted（prefetch）
      onAccepted(session,text)  // index 注入的 prefetchContext；旧请求无 addressee 也走此路径
      publish routed / 进入 admission → lane/speech
```

- **对 other 不回应**：无 ack、无 TTS、无 /voice/events 的 routed/admitted（只有 `utterance/ignored` 诊断事件）、无写回；**不触发 prefetch/召回**（已实现 WP-C：`onAccepted` 仅在 her 后触发；`/voice/asr` 与 `/voice/say` 前置预取已移除，全仓仅 `onAccepted` 调用 `prefetchContext`；ignored 测试断言 `contextStats.prefetches=0`、无 `/api/prompt-fragment`/`/api/recall` 请求）；ignored 不写 `admittedIds`、不更新 `lastDeliveredT0`；同 id 重试按 stale-seq/迟到语义（非 duplicate）。客户端收到 ok:true, ignored:true 时 markMsg('')，不触发草稿回退，不显示“记下了”。
- **barge 路径（明确未实现说话人门）**：客户端 createWorkletVadEngine 的播放态 barge 帧只按 RMS/VAD 与播放状态处理；**不接入 `window.__lysmorSpeaker`/ownerScore 判断，不做“非唤醒且 ownerScore≤reject 时跳过 barge.frame”**（原方案该条列为后续非目标；本轮不改 barge 区段）；provider 缺失/超时不影响 barge；barge commit 仍只停播+上报 played，不 cancel W。
- **不新增对话流出口**：ignored 的文本不进入 W 上下文、T 线、记忆、TTS；不触发 prefetch/召回。

### 4.5 失败/降级（说话人/回应对象）

| 失败点 | 输入/触发判定 | 输出/行为 | 失败降级/回退 |
|---|---|---|---|
| 无 window.__lysmorSpeaker / 模型未加载 | 输入 evidence；判定 provider 缺失/模型不可用 | ownerScore=null，wakeWord=false；只用文本称呼+语义模型+上下文 | 回退 defaultTarget（默认 her；precision-first 配 other）；已知 other 的声纹证据不存在 |
| 声纹服务慢/失败/超时（>probeTimeoutMs） | 输入 samples16k；判定 provider 未在 `probeTimeoutMs` 内 resolve 或 reject | ownerScore=null、wakeWord=false；不阻止交付 | `probeTimeoutMs` 由 `/voice/status` 下发（默认 150ms，clamp 10..1000；已实现 WP-C，client 不再硬编码）；下一句再试 |
| 声纹处于灰区 (0.45~0.70) | 输入 ownerScore∈(0.45,0.70)；判定不早停 | 交语义层 | 模型不可用/低置信 → 回退 defaultTarget（默认 her；precision-first 配 other） |
| 语义模型超时/低置信/非法 JSON | 输入 semantic；判定 null/uncertain/confidence<minConfidence | 记录 source='fallback'；不阻塞 | speaker 启用且 ownerScore≤0.45 → other；ownerScore≥0.70 → her；灰区/null → defaultTarget；已与路由并行，最坏 max(≤200,≤250ms) |
| speaker.enabled=false | 输入 config.speaker.enabled=false；判定 rule/decide/judge 入口把 ownerScore 置 null | 文本 vocative/语义/wakeWord/defaultTarget 仍工作；无 provider 同理 ownerScore=null | 服务端统一忽略（客户端仍可 probe/发送但不参与；防旧客户端/伪造） |
| 误判 other（漏回应） | 阿澈句被规则/模型判 other | 返回 ignored（无 ack/TTS/W 投递） | 默认 fail-open 回退 her；声纹仅“明确是别人（≤0.45 且无称呼）”才 other；可改 defaultTarget='other' 做 precision-first，或 addressee.enabled=false 回滚；ignored 诊断事件可回放调阈值 |
| 误判 her（回应侧聊） | 旁聊被语义/回退判 her | 走 her 路由/回应 | 语义模型高置信 other → 忽略；默认 fail-open 的代价；可改 defaultTarget='other'+声纹/唤醒；可调 minConfidence；真实数据校准为后续非目标 |
| AEC 不消 WebAudio 播放 | 播放期 duringPlayback=true，无 echoRisk 高值 | duringPlayback 只写入语义 prompt 作为上下文，**不是单独拒绝规则**；echoRisk≥0.8 才规则拒绝 | duringSpeech 0.09 + warmup 3s + barge 状态机先兜底；echoRisk 仅由 provider/实测给出；未实测前不设自动高值（真实设备 A/B 未做） |
| 唤醒词/称呼误命中（文本含“小满”在讲别人） | vocativeHit 中文子串命中 | 文本称呼设为强信号 → her（误判成本=回应一次） | echoRisk 先判；vocative 优先于 owner/语义（echoRisk 除外）；后续可调词表/上下文；可审计；已知可接受风险 |
| 配置关闭 addressee.enabled=false | 输入 config.enabled=false 或旧请求 inCall!==true | 走原链路（disabled → her） | 零行为变化（回滚开关）；旧请求无 addressee 同样 her 旧链路 |
| 她刚问完问题，用户答“好” | 输入 text=“好”、inCall；判定 gate R1 整句 backchannel 优先 | backchannel（admission none，无 ack，无回答） | **本轮不实现语义/上下文回答判断，列为已知边界/后续非目标**（不改 gate R1） |
| barge 帧说话人门 | 播放中 barge 帧；判定未实现（只按 RMS/VAD） | 仍按 barge 三段/恢复 | 不接入 provider/ownerScore；列为后续非目标，不影响本轮 addressee 句级判定 |

**验证范围**：本轮已执行纯模块/接线/客户端 VM/全量测试与负控见附录；真实浏览器外放/耳机 AEC、真实声纹 provider EER/ROC、真实麦克风旁人对白 A/B、真实 TTS 播放中打断均未执行（未做项，不伪造结果）。并行判定延迟用 fake LLM 各 180ms 测试：串行基线约 360ms+（rev-wp 探针 180+180=381ms）；WP-C 测试断言并行 her ack<330ms（真实 HTTP 同样 <330ms），ignored 约 max 且零 routed/agent/onAccepted；规则命中/规则 ignored 更快；具体毫秒以测试诊断/报告为准。

## 5. 调研结论与来源

调研原文（含逐条核实级别、访问日期 2026-12-18、未核实项）：
- `docs/research/2026-12-18-research-full-duplex.md`（50 条来源，407 行）
- `docs/research/2026-12-18-research-speaker-addressee.md`（约 266 行）

### 5.1 可直接借鉴（业界成熟/官方文档可核实）

核实级别：**A**=实际打开原始页面/论文/官方文档；**B**=厂商博客/README 自报或仅二手转述；**C**=仅搜索摘要/未打开；**未核实**=没有原始证据。来源位置指调研报告行号或本次复核。

| 主题 | 成熟做法与来源（可核查链接） | 核实级别/来源位置 | 对本方案的取舍 |
|---|---|---|---|
| 轮次/端点检测 | LiveKit Agents 多模态 turn detector + endpointing（默认 min_duration 0.5s、false_interruption_timeout 2.0s 等；https://docs.livekit.io/agents/build/turns/ 、https://docs.livekit.io/agents/logic/turns/tuning/ ）；Pipecat Smart Turn **v3.2**（BSD-2，23 语含中文，本地推理/量化：int8 约 8MB、fp32 约 32MB；https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview.md 、https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md ）；OpenAI Realtime VAD（server_vad/semantic_vad；https://developers.openai.com/api/docs/guides/realtime-vad.md ）；Deepgram Flux EagerEndOfTurn/TurnResumed（https://developers.deepgram.com/docs/flux/state.md ） | LiveKit：**A**/调研 full-duplex L21-33、本次抽检两页 200；Smart Turn：**A**/调研 L121-126、本次 main 200（README 无 ONNX 字样；不写 ONNX）；OpenAI VAD：**A**/调研 L48-56、本次 200；Deepgram Flux：**A**/调研 L58-65、本次 200 | 借鉴“先确认再中断/假打断恢复/语义+声学分层”；因 ASR 非流式且不依赖云 turn detector，本轮沿用本地 VAD + 语义分类 + T 线；Smart Turn/Silero 作为未来可选升级，不直接引入 |
| 打断策略 | LiveKit：暂停/截断、2s false interruption 恢复、不可打断工具队列（https://docs.livekit.io/agents/build/turns/ 、https://docs.livekit.io/agents/logic/tools/definition/ ）；Pipecat：InterruptionFrame、cancel_on_interruption=False 异步工具继续（https://docs.pipecat.ai/pipecat/fundamentals/interruptions.md 、https://docs.pipecat.ai/pipecat/learn/function-calling.md ）；OpenAI：response.cancel + conversation.item.truncate（https://developers.openai.com/api/docs/guides/realtime-conversations.md ）；Timbal：100ms 淡出、尾音不计已听（https://docs.timbal.ai/voice/turn-taking ） | LiveKit：**A**/调研 L26-31；Pipecat：**A**/调研 L40-46；OpenAI：**A**/调研 L53-56；Timbal：**A**/调研 L185-186 | 已实现 barge 三段（duck→suspend→commit/resume，warmup 3s/500ms/2s/400ms）与“只上报已播、不 cancel W”符合；不重写；**barge 说话人门不做** |
| AEC/回声 | 浏览器原生 echoCancellation 优先（MDN https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation ；Deepgram 指南 https://developers.deepgram.com/guides/deep-dives/audio-preprocessing-barge-in.md ）；WebRTC AEC3（https://webrtc.googlesource.com/src/+/refs/heads/main/modules/audio_processing/aec3/echo_canceller3.h ）；SpeexDSP（https://raw.githubusercontent.com/xiph/speexdsp/master/include/speex/speex_echo.h ） | MDN：**A**/调研 L165、本次 200；Deepgram 指南：**A**/调研 L173-178；WebRTC AEC3：**A**/调研 L167（本次超时未复核）；SpeexDSP：**A**/调研 L168；**浏览器 AEC 对 WebAudio 本地播放的参考覆盖：未实测（未核实/未复现，不当作保证）** | 沿用 getUserMedia AEC + 播放期抬高阈值 + warmup；新增可选 echoRisk 证据（规则≥0.8 才拒绝）；duringPlayback 只进语义 prompt；不引入服务端 AEC |
| 声纹 | SpeechBrain ECAPA-TDNN（https://speechbrain.readthedocs.io/en/latest/API/speechbrain.inference.speaker.html ）；Resemblyzer（https://raw.githubusercontent.com/resemble-ai/Resemblyzer/master/README.md ）；pyannote/embedding（https://huggingface.co/pyannote/embedding ）；WeSpeaker/3D-Speaker（https://raw.githubusercontent.com/wenet-e2e/wespeaker/master/README.md 、https://raw.githubusercontent.com/modelscope/3D-Speaker/main/README.md ） | SpeechBrain：**A**/调研 speaker L74（本次超时）；Resemblyzer：**A**/调研 L75（本次超时）；pyannote/embedding：**A**/调研 L77（本次超时）；WeSpeaker/3D-Speaker：**A**/调研 L49-53、L79（代码 Apache-2.0，权重随数据集许可另核/未核实） | 采用“可插拔声纹 provider + 纯逻辑打分”设计；不在仓库捆绑权重/模型；权重许可由 provider 接入方核实（责任边界，不是待定项）；不把厂商指标当本机结果 |
| 唤醒词 | openWakeWord（https://raw.githubusercontent.com/dscripka/openWakeWord/main/README.md ）；Picovoice Porcupine（https://raw.githubusercontent.com/Picovoice/porcupine/master/README.md ）；Snowboy（https://raw.githubusercontent.com/Kitt-AI/snowboy/master/README.md ） | openWakeWord：**A**/调研 L99（Apache-2.0，ONNX/TFLite）；Porcupine：**A**/调研 L100（需 AccessKey/许可；商业条款未核实）；Snowboy：**A**/调研 L101（**官方公告计划 2020 年底停止服务、仅社区维护**） | 文本称呼先落地；声学唤醒词作为可选强信号，不强制；Snowboy 不作新依赖 |
| 对谁说话研究 | ACL Anthology addressee 系列：Le 2019 **https://aclanthology.org/D19-1199/**（*Who Is Speaking to Whom?*）、Ouchi & Tsuboi 2016 https://aclanthology.org/D16-1231/ 、Jovanovic 2004 **https://aclanthology.org/W04-2317/**（*Towards Automatic Addressee Identification in Multi-party Dialogues*）；device-directed speech https://arxiv.org/abs/1808.02504 ；AMI corpus https://groups.inf.ed.ac.uk/ami/corpus/ ；Google Assistant Continued Conversation https://support.google.com/assistant/answer/10004407?hl=en | Le 2019：**A**/调研 speaker L121、本次 200 标题复核；Ouchi 2016：**A**/调研 L122、本次 200；Jovanovic 2004：**A**/调研 L123、本次 200 标题复核；arXiv：**A**/调研 L126、本次 200；AMI：**A**/调研（本次超时）；Google Assistant：**A**/调研（本次超时）；论文 EER 未当作本机可达指标 | 说明“对谁说话”可用声学+文本+上下文融合；本方案自研规则/融合，未训练模型；**产品默认 fail-open 是明确取舍，不与调研 precision-first 声称一致（见 §4.2）** |

**来源说明（替换原“均在表格”绝对句）**：
- 调研报告自身已在来源表逐条标注核实级别；本方案 §5.1 只列直接引用条目，并补充本次复核/更正的链接与级别。**本次新增/更正的链接**：`https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md`（原缺 `/main/`，bare 路径不可达；main 200）；`https://aclanthology.org/D19-1199/`（原 D19-1542 实为 *Transfer Fine-Tuning: A BERT Case Study*，错误）；`https://aclanthology.org/W04-2317/`（原 W04-2109 实为 *A Corpus-based Lexical Resource of German Idioms*，错误）；其余链接与调研报告一致，本次部分链接因超时未复核（不据此判错）。
- **B/未复现 ≠ 未核实**：LiveKit adaptive 86%/100% 是厂商博客自报 **B，未在本机复现**（调研 full-duplex L133、L362），不是“未核实来源”；VAP 的 arXiv/project/README 在调研报告标 **A 已打开**（L136-141、L387-390），只是未在本机复现，不应列入“未核实示例”。
- **未核实/受限项**（如实保留）：pyannote community-1 实时接口（仅搜索摘要；离线模型卡已核实）；pyannoteAI live audio（仅摘要）；浏览器 AEC 对 WebAudio 本地播放的参考覆盖（未实测）；AMI addressee 手册 PDF 正文（仅摘要）；1–3 秒中文桌面外放声纹 EER/FAR/FRR（无公开可迁移数据，需自采）；Porcupine 商业条款/价格（未核实）；所有预训练模型权重各自许可（尤其 ModelScope/NGC/pyannote gated，由接入方逐项核实）。
- **归属更正**：M6-1b 的 HTTP ack 中位 2.66ms/p95 5.35ms 出自 `docs/review/m6-1b-order.md:80、117`（M6-1c 是返工后 3 轮 36.02/5.47 等，见 `m6-1c-order.md:23、117`）；两者均是加 addressee 前、规则命中基线。

### 5.2 自研 vs 业界 vs 不适用（分类）

| 类别 | 内容 |
|---|---|
| 业界成熟、已采用/沿用 | 浏览器 AEC + 播放参考（getUserMedia）；VAD 端点检测；speech queue 只播 final（默认；严格零投机时 streamSpeak=false）；barge 假打断恢复（LiveKit 思路已在 M1 实现）；同轮语义去重/排序（自研但参考 interjection 设计，已有测试）；T 线隔离回答（参考 Pipecat/ElevenLabs 工具不打断、LiveKit 队列）；已播历史截断（Timbal/OpenAI 思路） |
| 自研（本需求新增） | `addressee.js` 融合策略（规则+语义+声纹软证据+回退默认 her；precision-first 可配 defaultTarget=other）；`voiceprint.js` 纯逻辑（normalize/cosine/threshold/band/enroll；无模型权重）；把 addressee 放进 say.js 的 seq 管线内（ignored 也消耗序号，避免缺口；不记 admittedIds/lastDeliveredT0）；`onAccepted` 仅 her 触发 prefetch（WP-C 已实现）；addressee 语义与路由分类并行（WP-C 已实现）；客户端 `__lysmorSpeaker` 探针接口与 `/voice/status` 配置下发；`utterance/ignored` 事件与无 ack 语义；`addressee` 配置块 |
| 不适用/不直接照搬 | 全双工语音模型（Moshi 等）替代 DSH 主脑：绕开 DSH 会话/steer/工具/单脑约束；云端 turn detector/adaptive 模型（LiveKit Cloud、OpenAI semantic_vad、Deepgram Flux）：绑定外部服务/闭源/与现有请求式 ASR 不匹配；完整在线 diarization/pyannote 作为主路径：重、实时形态/模型权重许可需核（库 MIT；community-1 模型 CC-BY-4.0/gated），短句不划算；强制唤醒词：改变交互习惯且模型/许可成本；云声纹 API：隐私、延迟、依赖；单纯 VAD 门控当作说话人判断：无法区分阿澈/旁人/电视；把“词数少”当 backchannel：会误杀“停/等一下/不对”（调研明确警示） |

## 6. 落到现有项目的改动点与风险

### 6.1 文件级改动清单（已落地：WP-A/WP-B/WP-C；另列明确非目标）

| 文件（现有/新增） | 现状 | 改动（状态） |
|---|---|---|
| `src/turn/say.js`（现有） | M6-1 排序/迟到/去重/expired/dispose | **已落地（WP-B）**：可选依赖 `addresseeJudge` 与 `say({..., addressee})`；在 seq/t0 排序、迟到/stale 判定之后、gate/classifier 之前调用判定（先于同轮语义去重）；target!=her 或 respond===false → 发 `utterance/ignored`（无正文）、返回 `{ok:true,ignored:true,addressed:false,ack:null,route:null,addressee,admission:{result:'none',action:'none',why:'not-addressed',delivery:'none'}}`、不调 admission/agent/TTS、stats.ignoredAddressee++、不写 admittedIds、不更新 lastDeliveredT0；seqLast 由 processSeqEntryLocked 照常推进；judge 异常 addresseeErrors++ 并按 her 继续；her/无 judge/无证据走原逻辑。**已落地（WP-C）**：`onAccepted` 回调仅在判定 her 后（路由分类已并行完成、发布 routed/进入 admission 前）调用（index 注入 prefetchContext），ignored 不调用；addressee 语义与 gate/classifier 并行（ignored 丢弃路由结果；最坏 max(200,250)）；仍先于同轮语义去重与 admission。回滚：无 judge/证据 → 直接 her 旧路径。 |
| `src/turn/addressee.js`（新增，纯模块） | 无 | **已落地（WP-A）**：`ADDRESSEE_DEFAULTS`、`sanitizeAddresseeEvidence`、`vocativeHit`、`ruleAddressee`、`parseAddresseeOutput`、`buildAddresseePrompt`、`decideAddressee`、`createAddresseeJudge`（模型预算 200ms、AbortController、超时/异常/低置信回退）。**已落地（WP-C）**：`ruleAddressee`/`decideAddressee`/`createAddresseeJudge` 在 `speaker.enabled===false` 时忽略 ownerScore；prompt 输出 `duringPlayback` 上下文；`createAddresseeJudge` 调用 `callModel({..., purpose:'addressee'})`；对抛错 getter/异常 config 健壮不抛；默认 `speaker.enabled` 与 config 一致（true）；inCallKind 未传时默认 voice。 |
| `src/speech/voiceprint.js`（新增，纯模块） | 无 | **已落地（WP-A）**：导出 `VOICEPRINT_DEFAULTS`（matchThreshold 0.70、rejectThreshold 0.45、minSamples 2）、`normalizeVector`、`cosineSimilarity`、`enrollVoice`（有效样本不足 minSamples → null；返回 version/embeddings/centroid/createdAt；混合维度 centroid=null）、`scoreEmbedding`（返回 `{score, band:'owner'|'other'|'uncertain'|'unknown', reason}`）；**不存在 `createProfile`**。**已落地（WP-C）**：文件头已补许可/provenance 注释（本文件原创纯逻辑，不包含/不授权任何模型权重；provider 权重许可由接入方核实）；对抛错 getter 的向量入口健壮（测试覆盖）；无 IO/无权重/无第三方代码。 |
| `src/index.js`（现有） | /voice/say 透传 t0/seq/epoch；routeCallModel；sayService 构造 | **已落地（WP-B）**：`/voice/say` 仅对象 addressee → sanitize 后传入 say；`addresseeJudgeRaw = createAddresseeJudge({callModel: (req)=>routeCallModel({...req,purpose:'addressee'}), config: ()=>loadConfig().addressee})`，由闭包 `addresseeJudge(q)` 注入 `buildAddresseeContext(q.session)`；上下文 `recentTalkWindowFor` 最后 assistant 文本截 200、awaitingReply（最后一条是 assistant 且其后无 user）、`digestFor(sid).task` 截 120；只对 inCall===true 启用（addressee.js 内部判断）；publish 由 say 层完成；不动 T 线/O4 语义。**已落地（WP-C）**：`/voice/say` 与 `/voice/asr` 已移除前置 `prefetchContext`（全仓仅 `onAccepted` 调用）；构造 sayService 时注入 `onAccepted: (sid, text)=>prefetchContext(sid, text)`（仅 her 后触发）；`addresseeJudgeRaw` 的 callModel 为 `(req)=>routeCallModel({...req,purpose:'addressee'})`，`routeCallModel` 透传 `purpose: typeof r.purpose==='string' && r.purpose ? r.purpose : 'route'`（addressee 请求 `purpose:'addressee'`；classifier `'route'`）；`/voice/status` 仅下发 `addressee.speaker.probeTimeoutMs`（clamp 10..1000，默认 150；不下发 enabled）；addresseeJudge 包装把 acoustic（含 duringPlayback）传给 judge，addressee.js judge 将其并入 prompt 上下文；index 的 `buildAddresseeContext` 只含 lastAssistant/awaitingReply/digestTask（无 inCallKind，prompt 默认 voice）；异常健壮性（config/证据 getter 异常不导致 /voice/say 崩溃）。 |
| `src/config.js`（现有） | gate/talk/progress/voice... | **已落地（WP-A/WP-B/WP-C）**：DEFAULTS.addressee 块（enabled true、semanticEnabled true、modelBudgetMs 200、minConfidence 0.65、defaultTarget her、wakeWords 3 项、speaker enabled true/matchThreshold 0.70/rejectThreshold 0.45/probeTimeoutMs 150）；NUM_RANGES：modelBudgetMs [20,1000]、minConfidence [0,1]、阈值 [0,1]、probeTimeoutMs [10,1000]；BOOL_PATHS：addressee.enabled/semanticEnabled/speaker.enabled；normalizeAddressee：wakeWords trim/去重/≤32 码点/≤16 项、空/非数组回默认；阈值不变量 match>reject 破坏双回默认；defaultTarget 仅 her|other 否则 her。**已落地（WP-C）**：`speaker.enabled` 默认 **true**（false 时 rule/decide/judge 忽略 ownerScore；BOOL_PATHS 归一；addressee 三个布尔默认均 true）；configMeta UI 分组 defer（见明确不做）。 |
| `src/client.js`（现有客户端 bundle 源，需 build lib） | sendFinal/deliverText meta 已有 t0/seq/epoch；barge（createWorkletVadEngine） | **已落地（WP-B/WP-C）**：`normalizeAddresseeEvidence`/`collectAddresseeEvidence`（无 provider 同步 resolve；probe 同步抛/reject/超时回默认对象）；`sendFinal` 若 `window.__lysmorSpeaker && typeof probe==='function'` 用 samples16k 调 `probe(samples16k)`（Promise.race，超时取 `/voice/status` 下发的 `probeTimeoutMs`，默认 150ms、clamp 10..1000），得 `{ownerScore?,wakeWord?,echoRisk?}`；ASR 成功且非 closed 后等证据 promise 再 `nextFinalSeq()` 取号并 `deliverText(..., addressee:ev)`；meta.addressee 白名单字段（inCall、ownerScore、wakeWord、duringPlayback、speechMs、echoRisk?）；MediaRecorder 旧路径固定 addressee（inCall/duringPlayback/speechMs 0/ownerScore null/wakeWord false，不调 provider）；`deliverText` 将 meta.addressee 白名单放入 sayBody；对 ok:true, ignored:true 不 markMsg ack、不 fallback。**已落地（WP-C）**：startVad 从 `/voice/status` 读 `addressee.speaker.probeTimeoutMs`（仅此字段；不下发 enabled），存入 acfg.speakerProbeTimeoutMs 并传入 createWorkletVadEngine/collectAddresseeEvidence（clamp 10..1000，默认 150）；`speaker.enabled=false` 由服务端 rule/decide/judge 忽略 ownerScore（客户端不读 enabled，仍可 probe/发送）；**barge 区段不改、不接 provider**（非目标）；lib 与 src 41/41 sha256 一致。 |
| `tests/addressee.test.mjs`、`tests/voiceprint.test.mjs`、`tests/addressee-wiring.test.mjs`（新增） | 无 | **已落地（WP-A/WP-B/WP-C）**：规则/融合/模型解析/超时回退/配置归一；voiceprint 数学与 band；say 管线 ignored 消耗 seq 不回缺口、无 agent/无 ack/无 routed+admitted 事件无正文、her 不回归；harness 真 HTTP `/voice/say` with addressee；客户端 VM/source 断言 provider 缺失与存在两路。**已落地（WP-C）新增**：ignored 不 prefetch/召回（`contextStats.prefetches=0`、无 `/api/prompt-fragment`/`/api/recall` 请求）、并行判定延迟（fake LLM 180+180ms 断言 her ack<330ms）、speaker.enabled=false 忽略 ownerScore、probeTimeoutMs 下发/生效、purpose='addressee'、duringPlayback 进 prompt、异常健壮性、voiceprint 许可注释。 |
| `tests/index.js`、现有测试 | 本轮前 848 例；WP-B 后 899 例；WP-C 后 908 例（见附录） | 注册新测试；若 DEFAULTS 断言/客户端断言需适配，仅做必要扩展并说明；不放松既有断言；全部新测试已注册；当前全量 908 例。 |

**明确不做（本轮非目标，已定默认/责任边界，不是待定项）**：
- 不改 `gate.js` 六路由/分类器 prompt（addressee 是独立层；R1 整句 backchannel 优先；她刚问完问题用户答“好”当前仍不触发回答，后续非目标）；
- 不改 `vis.js/splitter.js/progress.js`（M6-3/M6-4 已收口，仅回归）；
- 不改 `barge.js` 常量；**不做 barge 帧说话人门**（原 §4.4 该条未实现，移入非目标；barge 仍只按 RMS/VAD）；
- 不引入新 npm 依赖/模型权重（声纹嵌入由可选外部 provider 提供；权重许可由 provider 接入方核实）；
- 不改变 talk 默认关闭/O4 语义；**不绕过 DSH 直连 LLM 回答 O4**（违反 single-brain）；T 线启用/真实宿主隔离修复/载体优化为独立非目标；
- **不实现 pending-turn 1.5s 合并**：本期不做合并；同一说话人碎句由 M6-1 seq 排序 + 同轮语义去重处理；已 deliverText 首段二次提交的重复风险由 utteranceId/幂等/同轮去重兜底；turn 级合并为后续非目标；
- **H-4**：本期默认保持现行整篇朗读 completed final，不改默认；`voice.speakMaxChars`/摘要/前 N 字优化为后续非目标；`maxFinalChars` 仅 vis 函数选项，config 未接（默认常量 20000）；
- **多标签页**：单活跃 epoch 为已接受默认（N-4）；旧页签消息按 stale-seq 丢弃；多页并发/按 (session,epoch) 隔离为后续非目标；
- **configMeta UI 分组**：defer（非目标）；配置仅 API/文件可改（`/config` 已含 addressee 块；配置页暂不展示 addressee 分组）；
- **真实设备/真实环境**：浏览器外放/耳机 AEC、真实声纹 provider EER/ROC、真实麦克风旁人对白 A/B、真实 TTS 播放中打断均未执行（未做项，不伪造）；本轮验收只覆盖单元/探针/harness/全量测试；
- **声学唤醒词模型、在线 diarization、云声纹 API、强制唤醒词、echoRisk 自动测量/高值自动启用**：不引入/不做；
- **“等一下”不判 stop**：按设计交模型默认 work，不改；
- **流式严格零 commentary 投机**：默认 `voice.streamSpeak=true` 的投机行为保留；需要严格零投机时配置 `voice.streamSpeak=false`（非默认；不改变本轮默认）。

### 6.2 配置项（新增/沿用）

| 配置路径 | 默认 | 范围/说明 | 回滚 |
|---|---|---|---|
| `addressee.enabled` | true | 关闭 → 不判定，旧链路 | false 回滚 |
| `addressee.semanticEnabled` | true | 关闭 → 仅规则/声纹/回退，不调语义模型 | false |
| `addressee.modelBudgetMs` | 200 | 20..1000；超时回退 | — |
| `addressee.minConfidence` | 0.65 | 0..1；模型置信低于此按 uncertain | — |
| `addressee.defaultTarget` | 'her' | 'her'（fail-open 回应）/ 'other'（precision-first 保守静默） | — |
| `addressee.wakeWords` | ['小满','小满同学','Lysmor'] | 非空字符串数组；清洗 trim/去重/每项≤32 码点/最多16项；非法回默认 | — |
| `addressee.speaker.enabled` | **true** | 声纹软判定开关；false 时服务端 rule/decide/judge 将 ownerScore 置 null（客户端仍可 probe/发送但不参与；wakeWord/文本称呼/语义仍可用）；需配 provider 才有 ownerScore；纯逻辑始终可测 | false |
| `addressee.speaker.matchThreshold` | 0.70 | owner 判定阈值（初值） | — |
| `addressee.speaker.rejectThreshold` | 0.45 | other 判定阈值（初值）；须 match>reject，破坏时双回默认 | — |
| `addressee.speaker.probeTimeoutMs` | 150 | 10..1000；经 `/voice/status` 下发 client，作为 provider 等待上限（已实现 WP-C）；超时回退默认证据 | — |
| `gate.reorderWindowMs`（沿用 M6-1） | 300 | 0..2000；严格数字/数字串，非法回 300；seq 顺序零等待；缺口等待上限 | 0 关窗 |
| `gate.modelBudgetMs` / `gate.minConfidence` / `gate.defaultRoute`（沿用） | 250 / 0.6 / work | 范围 [10,2000] / [0,1] / work|talk|note|newtask；默认 work；可配改变模型回退路由 | — |
| `talk.enabled` / `talk.carrier`（沿用） | false / probe | T 线；关时 O4 ack（不回答） | false 回滚 |
| `voice.graceMs` / `voice.streamSpeak`（沿用） | 200 / true | 范围 [0,5000]；流式投机朗读与工具前 grace；严格零 commentary 投机设 false | false 回滚 |
| `voice.tts.maxChars`（沿用） | 400 | splitter 异常回退 stripForSpeech 的长度上限（20..2000） | — |

### 6.3 现有约定/兼容性

- `/voice/say` 请求体 **追加可选字段** `addressee`（对象，白名单清洗），旧客户端/测试不带时行为完全不变（无 judge 或 inCall!==true → her；onAccepted 仍在 her 路径触发 prefetch，保持旧行为）。
- 响应：ignored 时 `{ok:true, ignored:true, addressed:false, ack:null, route:null, addressee:{...}, admission:{result:'none',action:'none',why:'not-addressed',delivery:'none'}}`；其它字段（route/admission/ack）与现有客户端回退逻辑兼容（ok 分支清 pending、markMsg('')、不 fallback）。
- 事件：新增 `utterance/ignored`，payload 只含 `{id,target,source,confidence,reason,latencyMs}`，无正文（见 §4.4；原稿误写“§3.7”，方案无 §3.7）；不发布 routed/admitted。
- 顺序：ignored 消耗 seq（在 say.js 的 seq 状态机内处理，避免“被忽略句不消耗 seq → 下一句 seq 跳号等 300ms”）；t0-only 路径同样由排序后处理；**ignored 不写入 admittedIds、不更新 lastDeliveredT0、不 prefetch/召回**；同一 utteranceId 在 ignored 后重试按 stale-seq/迟到语义（outOfOrder/ack late），不是 duplicate。
- 单脑白名单：addressee 不做任何生成式输出（只有分类 target/confidence），不产生“她的话”；T 线/O4 语义不变；routeCallModel 透传 purpose（addressee 请求 `purpose:'addressee'`，classifier `'route'`）。
- 兼容回滚：`addressee.enabled=false` 或旧客户端无 addressee → 旧链路；`speaker.enabled=false` → 忽略 ownerScore（文本称呼/语义仍可用）；`talk.enabled=false`（默认）→ O4 ack。

### 6.4 验证范围、方法与本轮结果

**本轮已执行（当前工作树，详见附录）**：
1. 纯模块单测：addressee 规则（echo、wake/vocative 中英文边界、voiceprint owner/other/灰区）、模型解析（非法/超时/低置信）、融合矩阵（含 owner+模型 other、unknown+uncertain→her、defaultTarget=other、speaker.enabled=false）、voiceprint（cosine 边界、band、enroll、空/NaN/维度不一致）。
2. 接线：harness 真 apply index + 真 HTTP `/voice/say`：带 inCall:true, ownerScore:0.1（other）, 无 vocative → 200 ignored、零 agent 调用、无 routed/admitted、无 TTS/写回；随后同一 epoch 下一句 seq 连续、立即 steered（不被前一句拖 300ms）；带 ownerScore 0.9/vocative → steer（与旧行为一致）；模型超时 → 回退；addressee.enabled=false → 旧行为；无 addressee 字段 → 旧行为；非法/越界证据 200 不崩。
3. 客户端：VM/源码断言 — 无 provider 时 meta.addressee 仍带 inCall/duringPlayback/ownerScore null；有 provider 返回 ownerScore/wakeWord 透传；probe 超时不阻塞交付；ignored 响应不触发草稿回退/无 ack；barge 不受影响（无 provider、无说话人门）。
4. 回归：全量 `node --test tests/`（本轮修订实测 908 tests / 907 pass / 1 skip / 0 fail，约 52.4s，详见附录）；`lib` 与 `src` 41/41 文件 sha256 一致（lead 在 WP-C 后执行 node build.mjs 重建 lib，并逐文件 sha256 核对 41/41 一致；独立复审 rev-wp §2 在 WP-C 前也核对 41/41）。
5. 负控（独立复审 rev-wp 报告 §6 真做并恢复）：a）去掉 say 管线 addressee 判定 → 必红；b）ignored 仍调 admission/agent → 必红；c）ignored 移到 HTTP 外层不消耗 seq → 必红；d）默认回退 always other → 必红；e）去掉 wake/vocative 规则 → 必红。5 组均真红并逐字节恢复、恢复后定向 35/35 绿。
6. **WP-C 验证（已落地并通过）**：ignored 不触发 prefetch/召回（测试断言 `contextStats.prefetches=0`、无 `/api/prompt-fragment`/`/api/recall` 请求）；addressee 语义与路由并行（fake LLM 各 180ms，测试断言 her ack<330ms，串行约 360ms+；ignored 约 max 且零 routed/agent/onAccepted）；speaker.enabled 默认 true 且 false 忽略 ownerScore；probeTimeoutMs 经 `/voice/status` 下发并生效（clamp 10..1000）；routeCallModel purpose='addressee' 透传、classifier='route'；duringPlayback 进 prompt；异常健壮性；voiceprint 许可注释。全量 908/907/1/0。

**未执行验收边界（不伪造结果）**：真实浏览器外放/耳机 AEC 实测、真实声纹 provider 的 EER/ROC、真实麦克风旁人对白 A/B、真实 TTS 播放中打断、真实宿主 T 线/O4 联调。这些是后续验收边界，不阻塞本轮单元/探针/harness/全量测试验收，也不是待用户决定的问题。

### 6.5 风险与已定缓解（修复后状态）

| 风险 | 影响 | 已定默认/缓解与验收 |
|---|---|---|
| addressee 误忽略阿澈（false reject） | 用户说话没被回应 | 默认 fail-open `defaultTarget='her'`；声纹仅明确 other（≤0.45 且无称呼）才 other；vocative/wake 直接 her（echoRisk 先判除外）；ignored 诊断事件可回放；addressee.enabled=false 回滚；precision-first 场景配 defaultTarget='other' |
| addressee 误回应侧聊（false accept） | 被打扰/尴尬/多花 LLM | 默认 fail-open 的已知代价（产品前提：1:1 通话、阿澈主要说话人）；语义高置信 other 才忽略；可改 defaultTarget='other' + speaker/wake 做 precision-first；可调 minConfidence；真实数据校准为后续非目标 |
| 语义/声纹延迟 | ack 延迟 | M6-1b 2.66/5.35ms 是加 addressee 前、规则命中测量；WP-C 已实现 addressee 语义与路由并行，最坏 max(≤200,≤250ms)，不再串行叠加；规则命中/规则 ignored 更快；测试断言 fake LLM 180+180ms 下 her ack<330ms（串行基线 rev-wp 探针 381ms 仅作对照）；具体毫秒以测试诊断/报告为准 |
| 声纹模型/许可/隐私 | 默认开启下的合规/隐私责任边界 | `speaker.enabled` 默认 true 但仓库不捆绑任何权重；无 provider → ownerScore=null（不拦截）；权重许可由 provider 接入方核实（责任边界，不是待定项）；嵌入由本地 provider 提供，插件不把原始音频发云端；voiceprint 文件头注明原创纯逻辑/无权重（WP-C） |
| 浏览器 AEC 对 WebAudio 播放的参考覆盖不保证 | 外放时自己声音回灌误触发 | 保留 duringSpeech 0.09/warmup 3s/barge 假打断恢复；duringPlayback 只写入语义 prompt，不作单独拒绝规则；echoRisk≥0.8 才规则拒绝且仅 provider/实测给出；真实设备 A/B 未做（未执行验收边界），不自动设高 echoRisk |
| 单活跃 epoch/多标签页（M6-1 N-4）与 t0-only 旧客户端 300ms 窗 | 旧页签/旧客户端体验 | 单活跃 epoch 为已接受默认（N-4）；旧页签消息按 stale-seq 丢弃（不插到高 seq 后）；多页并发为后续非目标；新客户端 seq；t0-only 最多等 300ms 并在方案明示 |
| 长 Markdown 报告朗读（H-4） | 数千字报告整篇读体验差 | 本期默认保持现行整篇朗读 completed final，不改默认；长报告优化（speakMaxChars/摘要/前 N 字）为后续非目标，不阻塞本轮验收；maxFinalChars 仅函数选项、config 未接（默认 20000 常量） |
| 直接 LLM 回答 O4 的诱惑 | 破坏 single-brain 约束 | 明确不做；O4 仍只 ack；T 线默认关闭；T 线启用/真实宿主隔离与载体优化为独立非目标，如实告知用户体验限制 |
| 真实宿主/浏览器未实测 | 阈值与交互仅逻辑/harness 验证 | 本轮验收只覆盖单元/探针/harness/全量测试；真实环境为未执行验收边界，不当作已验收，也不留待用户决定 |
| 流式投机先播 pre-tool 旁白并写回 | 工具调用前已播旁白进入写回；严格“commentary 永不入写回”不成立 | 如实口径：streamSpeak=true 时 200ms grace 后可先入队；tool-call 到达后未播 cut，已播保留并写回（已播即算）；reasoning/tool-call/tool 参数结果永不读；严格零 commentary 投机配置 `voice.streamSpeak=false`（轮末只读 vis final） |
| 她刚问完问题，用户答“好”被 R1 判 backchannel | 回答“好”不触发回应 | 已知边界：R1 整句 backchannel 优先（无回答动作）；本轮 addressee 不改 gate R1；语义/上下文回答判断为后续非目标 |
| barge 帧被旁人声音触发（未做说话人门） | 播放被误打断/duck | 本轮不实现 barge 说话人门（非目标）；保留现有 barge 三段/warmup/2s 恢复/commit 只停播不 cancel W；旁人对白在 ASR 后由 addressee 判 other 不回应 |
| “小满”子串误命中（如“我昨天梦到小满”） | 对旁人句也判 her | 文本称呼是强信号（误判成本=回应一次）；echoRisk 优先；可调 wakeWords/上下文；ignored/诊断可审计；列为已知可接受风险，后续样本校准非目标 |
| pending-turn 1.5s 合并未做 | 同一说话人碎句可能重复提交 | 本期不合并；M6-1 seq 排序+同轮语义去重处理；已 deliverText 首段二次提交风险由 utteranceId/幂等/同轮去重兜底；turn 级合并为后续非目标 |
| configMeta UI 无 addressee 分组 | 配置页看不到 addressee | defer（非目标）；`/config` GET/POST 已含 addressee 块可 API/文件修改；本轮不改 configMeta UI |

## 附：本轮实现与验证结果（完整记录）

### A. 本轮已落地实现清单（WP-A/WP-B/WP-C，当前工作树可核对）

| 项 | 实现内容 | 证据 |
|---|---|---|
| addressee 纯模块 | `src/turn/addressee.js`：ADDRESSEE_DEFAULTS、sanitizeAddresseeEvidence（6 字段白名单）、vocativeHit、ruleAddressee、parseAddresseeOutput、buildAddresseePrompt、decideAddressee、createAddresseeJudge（200ms 预算、AbortController、超时/异常回退） | 文件已新增；测试 addressee.test.mjs |
| voiceprint 纯模块 | `src/speech/voiceprint.js`：VOICEPRINT_DEFAULTS（0.70/0.45/minSamples 2）、normalizeVector、cosineSimilarity、enrollVoice、scoreEmbedding（score/band/reason）；无模型权重/IO | 文件已新增；测试 voiceprint.test.mjs |
| config | DEFAULTS.addressee 块、NUM_RANGES、BOOL_PATHS、normalizeAddressee（wakeWords 16 项/32 码点、阈值不变量、defaultTarget）；speaker.enabled 默认 true（WP-C 已落地） | src/config.js；config.test.mjs 新增用例 |
| say 管线 | addressee 判定位于 seq/t0 排序、迟到/stale 之后，gate/classifier 之前；ignored 返回/事件/无正文/不调 admission/agent、不记 admittedIds、不更新 lastDeliveredT0、消耗 seq；judge 异常回退 her；stats.ignoredAddressee/addresseeErrors；WP-C 已加 onAccepted（仅 her 后触发）、addressee 与路由并行、ignored 不触发 prefetch/召回 | src/turn/say.js；addressee-wiring.test.mjs |
| index 接线 | /voice/say 对象 addressee → sanitize → say；judge 闭包（routeCallModel + buildAddresseeContext：lastAssistant≤200、awaitingReply、digestTask≤120）；T 线/O4 语义不变；WP-C 已移除前置 prefetch（全仓仅 onAccepted 调用）、routeCallModel purpose 透传、/voice/status 下发 probeTimeoutMs | src/index.js；真 HTTP harness 测试 |
| client 证据 | normalize/collect；sendFinal samples16k 调 provider（超时取 /voice/status 下发的 probeTimeoutMs）、等证据后取 seq 交付；meta.addressee 白名单；MediaRecorder 固定 addressee；deliverText 透传；ignored 无 ack 无 fallback | src/client.js；addressee-wiring.test.mjs VM |
| 构建产物 | lib 对应文件已生成；本次实测 src↔lib 41/41 sha256 一致（独立复审 rev-wp §2 在 WP-C 前也核对 41/41） | 本次哈希核对；docs/review/2026-12-18-addressee-review.md §2 |
| 测试注册 | tests/index.js 注册 addressee/voiceprint/addressee-wiring；现有测试仅做 4 行字符串期望适配（deliverText meta 增加 addressee），未放松既有断言 | tests/index.js、git diff；rev-wp 报告 §2 |

### B. WP-C 已落地实现与验证（当前工作树）

| 项 | 已落地实现 | 验证/证据 |
|---|---|---|
| ignored 不 prefetch/召回 | 全仓仅 `onAccepted`（index.js:5334）调用 `prefetchContext`；`/voice/asr` 与 `/voice/say` 前置预取已移除；say.js 仅在判定 her 后调用 `onAccepted`，ignored 不调用 | `tests/addressee-wiring.test.mjs`：ignored `contextStats.prefetches=0`、无 `/api/prompt-fragment`/`/api/recall` 请求；her 路径恰好 1 次预取 |
| 语义与路由并行 | say.js 先启动 addresseePromise（微任务、不 await），随后执行路由分类并 await，最后 await addressee；other 丢弃路由结果并返回 ignored；her 才调用 onAccepted 并发布 routed/进入 admission | 同文件测试：fake LLM 各 180ms 时 her ack<330ms（串行约 360ms+）；真实 HTTP her ack<330ms；ignored 约 max 且零 routed/agent/onAccepted |
| speaker.enabled | 默认 true（config.js DEFAULTS 与 ADDRESSEE_DEFAULTS 一致）；false 时 ruleAddressee/decideAddressee/createAddresseeJudge 入口把 ownerScore 置 null；客户端不读 enabled，仍可 probe/发送但不参与判定；wakeWord/文本 vocative/语义仍可用 | `tests/addressee.test.mjs`：speaker.enabled=false + ownerScore=0.1 → her（回退 defaultTarget）；默认 true → other；judge 同 |
| probeTimeoutMs | `/voice/status` 返回 `addressee.speaker.probeTimeoutMs`（clamp 10..1000，默认 150；不返回 enabled）；client startVad 读取并存入 acfg.speakerProbeTimeoutMs，传 createWorkletVadEngine/collectAddresseeEvidence，Promise.race 超时使用该值 | `tests/addressee-wiring.test.mjs`：/voice/status 默认 150/配置 40；client VM 自定义 `speakerProbeTimeoutMs`（40ms 等）与 clamp 10..1000 生效；源码断言 startVad 读取字段 |
| purpose 透传 | routeCallModel `purpose: typeof r.purpose==='string' && r.purpose ? r.purpose : 'route'`；index 的 addressee callModel 包装固定传 `purpose:'addressee'`；classifier 保持 `'route'` | `tests/addressee-wiring.test.mjs`：假 LLM 捕获 addressee 请求 purpose='addressee'、路由请求 purpose='route'（含真 HTTP） |
| duringPlayback 进 prompt | addressee.js judge 将 `acoustic.duringPlayback` 合并进 prompt context；`buildAddresseePrompt` 输出 `duringPlayback: true/false`；规则层不读 duringPlayback，仅 echoRisk≥0.8 规则拒绝 | `tests/addressee.test.mjs`：prompt 含 `duringPlayback: true`；缺省 false；judge 将 acoustic.duringPlayback 并入 |
| 异常健壮性 | ruleAddressee/decideAddressee/createAddresseeJudge 及向量入口对非法/抛错 getter/坏 JSON 兜底不抛；/voice/say 不因坏证据崩溃 | `tests/addressee.test.mjs`、`voiceprint.test.mjs` 对抗性输入用例；真 HTTP 非法/越界证据 200 不崩 |
| voiceprint 许可注释 | `src/speech/voiceprint.js` 文件头已声明原创纯逻辑、不含/不授权任何嵌入模型/权重/外部服务；provider 权重许可由接入方核实 | 源码文件头；无权重/无 IO/无第三方代码 |

### C. 验证结果（真实执行，当前工作树 WP-A/WP-B/WP-C）

| 验证 | 命令/来源 | 结果 |
|---|---|---|
| 全量测试（本次修订实测，WP-C 后当前工作树） | `node --test tests/`（在 `dsh-plugin/lysmor-companion` 下，2026-12-18） | **908 tests / 907 pass / 1 skip / 0 fail，exit 0，约 52.4s** |
| 新增测试定向（本次修订实测，WP-C 后） | `node --test tests/addressee.test.mjs tests/voiceprint.test.mjs tests/addressee-wiring.test.mjs` | **51 tests / 51 pass / 0 fail，exit 0，约 1.5s** |
| 独立复审基线（WP-C 前，历史对照） | docs/review/2026-12-18-addressee-review.md §3 | 全量 899/898/1/0（约 51.7s，重跑 51.1s）；定向 addressee+addressee-wiring 35/35 pass；WP-C 改动后以本表 908 行为准 |
| src↔lib 一致性 | 本次实测 sha256 递归比对；rev-wp 报告 §2 | **41/41 文件一致，diff/missing/extra 均为空**（lead 在 WP-C 后执行 node build.mjs 重建 lib 并逐文件 sha256 核对；rev-wp 另行哈希核对并在 WP-C 前也核对 41/41） |
| 负控（独立复审真做并恢复，WP-C 前） | rev-wp 报告 §6 | 5 组变异 a/b/c/d1/d2 全部真红并恢复；sha256 与原始一致；恢复后定向 35/35 绿；WP-C 后全量 908 通过 |
| WP-C 覆盖（已合并并计入 908） | addressee-wiring.test.mjs / addressee.test.mjs / config.test.mjs | ignored 零 prefetch/召回、her 恰好 1 次；180+180ms 并行 her<330ms（真 HTTP 同）；speaker.enabled=false 忽略 ownerScore；probeTimeoutMs 下发/生效；purpose='addressee'；duringPlayback 进 prompt；异常健壮性；许可注释 |

**口径说明**：以上 **908/907/1/0** 与 **51/51** 是本次修订实际运行得到的当前工作树结果（WP-C 已合并）；899/898/1/0 是 WP-C 前 rev-wp 基线，仅作历史对照。WP-C 各项（onAccepted、并行判定、speaker.enabled/probeTimeoutMs、purpose、duringPlayback、健壮性、许可注释）均已落地并计入 908；未做真实设备实验，不在本表伪造。

### D. 未做项（本轮非目标 / 未执行验收边界）

- 真实浏览器外放/耳机 AEC 实测、真实麦克风旁人对白 A/B、真实 TTS 播放中打断、真实宿主 T 线/O4 端到端；
- 真实声纹 provider 的 EER/ROC/短语音/情绪/外放跨设备数据与阈值校准；声纹权重获取/许可（由 provider 接入方核实，仓库不捆绑）；
- barge 帧说话人门；pending-turn 1.5s 合并；多标签页并发（按 (session,epoch) 隔离）；H-4 长报告朗读优化（speakMaxChars/摘要/前 N 字）；
- T 线启用/真实宿主隔离修复/载体优化；绕过 DSH 直连 LLM 的 O4 回答（明确不做）；configMeta addressee UI 分组；
- 在线 diarization、声学唤醒词模型、云声纹 API、echoRisk 自动测量/高值自动启用、强制唤醒词；
- “她刚问完问题用户答好”的语义/上下文回答判断（gate R1 不改）；
- 以上未做项均为明确非目标或未执行验收边界，不阻塞本轮单元/探针/harness/全量测试验收；不写成已验收，不伪造结果。
## M7 后续提高项落地状态（2026-12-18，独立于上述六节）
- 设计基线：docs/research/2026-12-18-m7-improvements-design.md；台账：docs/review/v4-progress.md。
- Stage 1 Barge 说话人门：已落地并验收（commit 96abe92；barge-gate 17/17；审查 stage1-review/rereview）。
- Stage 2 H-4 长回复朗读上限：voice.speakMaxChars 默认 800（0=不限），流式+轮末共享预算、写回完整、T 线不限；已落地并验收（commit fc31589；审查 stage2-review/rereview）。
- Stage 3 本地声纹 provider 桥：插件 /voice/speaker/probe 代理端点 + /voice/status probeUrl + 客户端内置 HTTP probe 与 barge gate 统一 + Python 侧车 speaker_service.py；两轮审查后 PASS（docs/review/2026-12-18-m7-stage3-review.md / -rereview.md）；最终全量 964 tests / 963 pass / 1 skip / 0 fail；lib 42/42 零漂移。
- 内存：默认 provider='none' 不启动侧车/不加载模型，额外常驻 0 MB。2026-12-18 已安装官方模型与依赖并真实实测（临时合成登记，测完删除）：侧车默认线程限制下首次 /verify 后 Working Set 249.9 MB / Private 230.5 MB，10 次后稳定 Working Set 260.9 MB / Private 248.6 MB，稳态 117–133ms，冷启动约 2.1s；不限制线程时 Private 约 1.2GB、稳态约 237ms（已通过默认 OPENBLAS/OMP/MKL/NUMBA=1 与 ONNX intra/inter=1 修复）。真人语音 EER/ROC 仍未实测；模型 Apache-2.0（部署方核实）。
- 仍未做/非目标：真实设备外放/耳机 AEC、真人声纹 EER/ROC、真实麦克风旁聊 A/B、真实 TTS 打断、T 线真实宿主/O4 端到端、pending-turn 合并、多页并发、awaitingReply 答“好”语义改造。
- 2026-12-18 闭环收口补充：configMeta 已补 addressee 分组与 voice.speakMaxChars/streamSpeak/graceMs/playback.concurrency；startVad 单飞与 pending 取消（M-1）已修复；serviceUrl 收紧为本机回环且禁止 query/hash；README 补 M7 部署说明。
