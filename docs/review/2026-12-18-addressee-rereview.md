# addressee / voiceprint WP-C 复核报告（2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 审查对象：`dsh-plugin/lysmor-companion` 当前未提交工作树（WP-A/WP-B + impl-wp-b 的 WP-C 返工；WP-C 相对前次的改动以当前文件与本轮 `.out/rev-wp/wpc-backup/` 备份核对）。
> 复审角色：独立复审 `rev-wp`（非作者）。只读源码/测试；探针与备份在 `.out/rev-wp/`（git 忽略）。
> 本文件为新增报告 `docs/review/2026-12-18-addressee-rereview.md`；上轮报告 `docs/review/2026-12-18-addressee-review.md` 保持不变。未改 src/tests/其它 docs，未提交 git。

## 1. 结论

**结论：pass**。

- 上轮阻断项 **H1**（ignored 仍触发 W 上下文预取/召回）已关闭：`/voice/asr` 与 `/voice/say` 入口预取已删除，预取只经 `onAccepted` 在 addressee 判定未忽略（及非 stale/迟到）后触发；独立探针实测 ignored 零 `prefetchContext`、零 `/api/prompt-fragment`/`/api/recall` 请求、ignored 原文不出现在任何 fish 请求；her 路径仍正常预取。
- 上轮中等项 **M1**（语义 addressee 与路由 classifier 串行）已关闭：addresseeJudge 先启动不 await，与 classifier 并行；假 LLM 180ms+180ms 实测 her **197ms**、ignored **190ms**（启动间隔 0ms，远低于串行 ~360ms 与 300ms 门槛）；ignored 不发布 routed/admitted、零 agent、零预取。
- 上轮 lows：`speaker.enabled`（服务端忽略 ownerScore）、`probeTimeoutMs`（status 下发 + client 超时/clamp 生效）、`purpose`（addressee/route 正确）、`duringPlayback` 入 prompt、对抗 getter 不抛错、voiceprint 许可头注 均关闭/已修；`speaker.enabled:null→true` 因默认值已改 true 不再构成偏差；小满子串误命中仍为已记录的可接受风险。
- 无新增 blocker/high/medium。保留/新增 3 个 low 跟进项（§5）：L6 configMeta 仍无 addressee UI 分组；L7 并行后 ignored 仍会发起一次路由 classifier LLM 调用（无副作用、仅成本/遥测）；L8 speaker.enabled=false 时客户端仍会调用声纹 provider（服务端已忽略分数）。
- 测试适配合理，未削弱关键行为验收：全量 **908 tests / 907 pass / 1 skip / 0 fail**（~51.3s）；定向 93/93 pass；src↔lib 41/41 sha256 一致；新增 2 组 WP-C 变异负控均变红、恢复后 sha256 一致且重跑 14/14 绿。

## 2. 必做项逐项核验

### 2.1 上轮问题关闭表

| 上轮 ID | 状态 | 证据（本轮独立探针 + 测试） |
|---|---|---|
| **H1** high | ✅ 关闭 | probe-wpc #1：ignored（ownerScore 0.1）后 `contextStats.prefetches=0`、`/api/prompt-fragment`/`/api/recall` 请求 0、含 `SENTINEL_WPC_IGN_900` 的 fish 请求 0，事件仅 `utterance/ignored`、agent 0；同会话随后 her（“小满，SENTINEL_WPC_HER_900…”）`prefetches=1`，fragment+recall 各 1 次且携带 her 原文。代码：`index.js` 已删 /voice/asr 与 /voice/say 入口 prefetch，`createSayService` 注入 `onAccepted: prefetchContext`；`say.js` accepted() 仅在 ignored 分支之后调用并检查 `!seqStale && !lateT0Now()`，try/catch 隔离。新增测试 f 与 `context-wiring.test.mjs` M-2（ASR 不预取、say 接受后预取并命中 pre-step）通过。 |
| **M1** medium | ✅ 关闭 | probe-wpc #2：假 LLM 两项各 180ms，her HTTP 实测 **197ms**（startGap **0ms**），ignored **190ms**；均 <300ms。her 返回 steered、事件 routed→admitted、agent steer 1 次；ignored 返回 ignored/ack=null/route=null、事件仅 ignored、零 agent、零预取。新增 say 直调 M1 与 HTTP h 测试通过；变异 B 改回串行后这两条必红（§4）。 |
| L1 speaker.enabled | ✅ 关闭（服务端） | probe-wpc #3（semanticEnabled=false 隔离语义层）：默认 speaker.enabled=true 时 ownerScore 0.1 无 vocative → ignored/source rule/voiceprint-other；`saveConfig` 改 speaker.enabled=false 立即活读，下一次同证据 → steered her（route work）、stats ignoredAddressee 仍 1；配置恢复成功。rule/decide/judge 三处均 `if (cfg.speaker.enabled === false) ac.ownerScore = null`。残余客户端行为见 L8。 |
| L1 probeTimeoutMs | ✅ 关闭 | probe-wpc #4：GET /voice/status 在默认/40/5/5000 配置下分别返回 **150 / 40 / 10 / 1000**（归一夹取正确）；client VM collect 使用 provider 永不 resolve：`{speakerProbeTimeoutMs:40}` **40ms**、number 30 **42ms**、`{speakerProbeTimeoutMs:1}` clamp 后 **14ms**、`{probeTimeoutMs:50}` **62ms**，均 ownerScore=null/wakeWord=false；静态核对 startVad 读 `st.addressee.speaker.probeTimeoutMs`、acfg 透传 `speakerProbeTimeoutMs`、sendFinal 调 `collectAddresseeEvidence(samples, addresseeBase, o)` 均 true。测试 g 与 client timeout VM 通过。 |
| L2 purpose | ✅ 关闭 | probe-wpc #2：假 LLM 收到 addressee 请求 `purpose='addressee'`、maxTokens=32；route 请求 `purpose='route'`、maxTokens=20。`index.js` 中 `routeCallModel` 已透传 `r.purpose || 'route'`，`addresseeJudgeRaw` 包装显式传 `purpose:'addressee'`；wiring d①/h 断言 purpose。 |
| duringPlayback | ✅ 关闭 | probe-wpc #5：judge 传入 acoustic.duringPlayback=true 时 prompt 含 `duringPlayback: true`；probe-wpc #2 HTTP her 场景同样含 true。addressee.test 覆盖 true/false；`judge` 将 `ac.duringPlayback` 并入 prompt context，system 说明其仅作参考证据。 |
| L4 对抗 getter | ✅ 关闭 | probe-wpc #5：evil config getter 下 ruleAddressee 返回 null、decideAddressee 返回 fallback her、judge 返回 fallback her，均不抛；evil Proxy/getter raw 下 sanitize 返回默认对象、rule 返回 null、decide 返回她的 fallback；evil text getter 输入下 judge 不抛并回退 her；voiceprint evil vector getter 下 normalize/cosine 返回 null、scoreEmbedding invalid、enrollVoice null，evil profile Proxy 下 score invalid；全部 threw=false。`sanitize/rule/decide/isPlainObject` 与 voiceprint 各函数均有 try/catch，judge 外层兜底。 |
| L4 许可头注 | ✅ 关闭 | `src/speech/voiceprint.js:5` 已加许可说明：原创纯逻辑、不含/不授权任何嵌入模型/权重/外部服务，权重许可由接入 provider 方核实；仍无第三方代码/权重。lib 同步。 |
| L3 null 布尔 | ✅ 无实际偏差 | 默认 `speaker.enabled` 已改 true，null 经既有 BOOL_PATHS 归一为 true 与默认一致；`enabled/semanticEnabled` 默认亦 true。config 测试更新期望，无回归。 |
| L5 小满子串 | ℹ️ 保持（已接受） | 仍按 §4.3 称呼子串优先（“我昨天梦到小满”+ownerScore 0.95+semantic other 0.99 → her rule）；方案 §4.5 已明示误命中风险，本轮无改动，不阻断。 |
| L6 configMeta UI | ⚠️ 仍开放（low） | probe-wpc #6：GET /config 返回完整 addressee 配置且 speaker.enabled=true/thresholds/150 正确；但 meta.sections 仅 `model,bridge,panels,proactive,voice,art`，无 addressee 分组。API/文件可配，UI 不可见；非阻断。 |

### 2.2 新改动是否合理 / 是否引入回归

- **say.js 并行与 onAccepted**（与 `.out/rev-wp/mut-backup/say.js` 对照）：`addresseePromise = Promise.resolve().then(async()=>await addresseeJudge(...))` 在 `tStart`/classifier 之前启动，微任务与 classifier 同时进行；在 routed 事件发布前 `await addresseePromise`；ignored 分支返回前不调用 accepted()、不发布 routed/admitted；accepted() 检查 `!onAccepted || seqStale || lateT0Now()` 且 try/catch。非 addressee 旧路径仍在 classifier 前调用 accepted()，旧行为不回归；judge 抛错在 promise 内转 null 并计 `addresseeErrors`，继续 her。t0 迟到/seq stale 守卫保留（accepted 时才判 lateT0Now）。未发现状态/事件/正文泄漏新问题。
- **index.js**：/voice/asr 与 /voice/say 入口 prefetch 删除；`onAccepted` 注入 `prefetchContext`；/voice/status 追加 `{addressee:{speaker:{probeTimeoutMs}}}`（归一 clamp 10..1000 默认 150）；routeCallModel 透传 purpose 并包装 addressee callModel；`buildAddresseeContext` 仍负责 assistant/awaitingReply/digestTask，duringPlayback 由 judge 从 acoustic 注入，无冲突。
- **config.js**：仅 `DEFAULTS.addressee.speaker.enabled` 与 `ADDRESSEE_DEFAULT_SPEAKER.enabled` 改为 true（核 diff）+ 测试期望同步；其余归一逻辑不变。
- **client.js**：`collectAddresseeEvidence(samples, base, o)` 支持 number/对象 `.speakerProbeTimeoutMs`/`.probeTimeoutMs`，clamp 10..1000，默认 150；probe 同步抛错仍兜住；`startVad` 从 /voice/status 读 `addressee.speaker.probeTimeoutMs` 传入 `createWorkletVadEngine` → `sendFinal` 以 `o` 传给 collect；无 provider/异常/closed/ASR 失败逻辑未变；MediaRecorder 旧路径仍附固定 addressee；barge 区段未改。
- **测试适配目检**：
  - `say.js ignored` 用例：gateCalls 0→`0..1` 是并行后规则层可能先跑一次所致；仍断言 classifierCalls=0（规则命中时）、events 仅 ignored、零 agent、payload 白名单无正文，未削弱验收。d① ignored 路径 llm 调用 1→2 是并行路由分类已发起（结果丢弃）；仍断言 addr purpose/maxTokens/正文入 prompt、route purpose、事件仅 ignored、无正文泄漏、agent 0，并新增 purpose 断言，属合理契约适配。
  - `tests/context-wiring.test.mjs` M-2：ASR 后断言 `prefetches=0`、fragment/recall 0；`/voice/say` 后 waitFor fragment/recall ≥1、`prefetches>=1`、pre-step 命中 `prefetchHits>=1`，同时覆盖 H1 隔离与旧预取收益，属合理新契约。
  - 新增测试 f（真 HTTP H1 ignored 零预取/原文零出现、her 预取）、M1 直调与 HTTP h、g /voice/status、purpose 断言、client 超时 VM，覆盖本轮改动；未发现删弱旧断言。

## 3. 测试与探针结果

| 项目 | 结果 |
|---|---|
| 全量 `node --test tests/` | **908 tests / 907 pass / 0 fail / 1 skip / 0 cancelled / 0 todo**，duration 51255.6ms（`.out/rev-wp/full-test-wpc.log`） |
| 定向（addressee/addressee-wiring/voiceprint/config/context-wiring） | **93 / 93 pass**（约 2.1s；变异恢复后重跑仍 93/93） |
| src↔lib | srcCount 41 / libCount 41 / same 41 / diff=[] / missing=[] / extra=[]（probe-wpc #7 与独立 node 脚本） |
| 独立探针 `probe-wpc.mjs` | **8/8 pass**（原始 JSON：`.out/rev-wp/probe-wpc.out.json`） |

探针关键实测：
- #1 H1：ignored `prefetches=0`、ignFetch=0、ignFetchAfter=0；her `prefetches=1`、herFetch=2（prompt-fragment 与 recall 均带 her 原文）；ignored 事件仅 `utterance/ignored`；agent 仅 steer her。
- #2 M1：her elapsed **197ms**（两请求 at 同毫秒 startGap 0ms；addressee purpose=addressee maxTokens=32 且 prompt duringPlayback=true；route purpose=route maxTokens=20；事件 routed/admitted；steered）；ignored elapsed **190ms**（ignored/ack null/route null、事件仅 ignored、两 LLM 调用、prefetches=0、prefetchFetchCount=0、agent 0）。
- #3 speaker：默认 true ownerScore 0.1 → ignored/rule/voiceprint-other；false 活读后同证据 → steered/work；stats ignoredAddressee=1。
- #4 timeout/status：status 150/40/10/1000；client 40ms→40ms、30→42ms、clamp 1→14ms、.probeTimeoutMs 50→62ms；静态 checks 4/4 true。
- #5 duringPlayback + getters：prompt duringPlayback=true、purpose=addressee；所有对抗 getter/Proxy 用例 threw=false（rule=null、decide/judge fallback her、sanitize 默认、voiceprint null/invalid）。
- #6 config：GET /config 200，speaker.enabled=true、thresholds 0.7/0.45、probeTimeoutMs=150；`metaHasAddressee=false`（sections 仅 model/bridge/panels/proactive/voice/art）。
- #7 lib：41/41 一致。

## 4. 新增变异负控（真改→跑 `tests/addressee-wiring.test.mjs`→恢复→sha256 校验→重跑绿）

定向文件基线 14/14 pass；备份在 `.out/rev-wp/wpc-backup/`；原始 JSON `.out/rev-wp/wpc-mutations.out.json`。

| 变异 | 文件 | 原 sha256 | 变异后 sha256 | 变红结果 | 恢复 sha 匹配 | 恢复后 |
|---|---|---|---|---|---|---|
| A 恢复 /voice/say 入口 `prefetchContext(sid,text)` | src/index.js | dd78180c… | 2eda8f32… | 14 tests / 13 pass / **1 fail**：f 真 HTTP WP-C H1 ignored 不触发 W 预取/召回… | ✅ | 14/14 绿 |
| B 在 classifier 前插入 `if (addresseePromise) await addresseePromise`（改回串行） | src/turn/say.js | ae90e0a3… | c717dfb5… | 14 tests / 12 pass / **2 fail**：say.js WP-C M1 并行 her<330…；h 真 HTTP WP-C M1 her ack<330… | ✅ | 14/14 绿 |

最终哈希与原始一致：say `ae90e0a3c01e83dc8a81283de58037db7ee490971b7ba0015eca6f0e21c8d05a`，index `dd78180c924bd4ac7b55460cb194a5675fcb0f7095b3614e16196998c7fd6218`；每次仅动目标文件、另一文件未变（othersUntouched=true）。

## 5. 问题清单（本轮）

| ID | 级别 | 位置 | 问题/证据 | 建议 |
|---|---|---|---|---|
| L6 | low（延续） | `src/config.js:698-797`（configMeta）；`src/index.js` 配置元数据 | GET/POST /config 可读写 addressee，但 configMeta 无 addressee 分组（probe #6 metaHasAddressee=false，sections 仅 model/bridge/panels/proactive/voice/art），配置页不可见。 | 若产品要求 UI 可配，在 configMeta 增加 addressee section；否则交付说明注明仅 API/文件可配。 |
| L7 | low（新观察） | `src/turn/say.js:729-752,777-800` | M1 并行后，即使 addressee 很快判 ignored（规则 owner-low/或语义 other），路由 classifier 已发起模型调用；probe #2 ignored 实测 llmCalls=2（addressee+route，route 结果丢弃），d① 已按此适配。无 routed/admitted/agent/prefetch 副作用，仅成本/时延与模型调用审计面。 | 可优化：在启动并行前先跑同步 `ruleAddressee`，命中 echo/wake/vocative/owner-low 的明确规则直接 ignored 不再启动路由 classifier；仅规则未定时并行。非阻断。 |
| L8 | low（L1 残余） | `src/client.js:642-657`；`src/index.js:4321-4326` | 服务端 speaker.enabled=false 已忽略 ownerScore（probe #3 正确），但 /voice/status 只下发 probeTimeoutMs，未下发 speaker.enabled；客户端有 provider 时仍会执行 probe（做声纹推理）并上报 ownerScore，只是服务端丢弃。若“关闭声纹”包含客户端不运行 provider，则仍是缺口。 | 可在 /voice/status 或配置 meta 同时下发 `speaker.enabled`，client speaker.enabled=false 时跳过 probe 直接默认证据；或明确文档该开关仅服务端忽略分数。非阻断。 |

其余上轮项均已关闭；无 blocker/high/medium。未做项与上轮一致：真实浏览器 AEC、真实声纹 provider EER/ROC、真实设备外放/耳机、真实 TTS 打断（§6.4 第 6 项，方案明确本轮不做）。

## 6. 复现

- 全量：`cd dsh-plugin/lysmor-companion && node --test tests/`（908/907/1 skip）。
- 定向：`node --test tests/addressee.test.mjs tests/addressee-wiring.test.mjs tests/voiceprint.test.mjs tests/config.test.mjs tests/context-wiring.test.mjs`（93/93）。
- 探针：`node .out/rev-wp/probe-wpc.mjs`（输出 `.out/rev-wp/probe-wpc.out.json`）。
- 变异：`node .out/rev-wp/run-wpc-mutations.mjs`（输出 `.out/rev-wp/wpc-mutations.out.json`；备份 `.out/rev-wp/wpc-backup/`）。
