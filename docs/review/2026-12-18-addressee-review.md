# addressee / voiceprint 独立复审报告（2026-12-18）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

> 审查对象：Lysmor 插件 `dsh-plugin/lysmor-companion` 2026-12-18 未提交工作树（基线 HEAD `3ee5fd0`）。
> 审查角色：独立复审 `rev-wp`（非作者）。只读源码/测试；探针与备份在 `.out/rev-wp/`（git 忽略）；**本文件是唯一写入仓库的文件**，未提交 git。
> 方案依据：`docs/research/2026-12-18-full-duplex-interjection-solution.md` §4.3/§4.4/§6.1–§6.4。

## 1. 结论

**结论：needs_revision（有条件）**。

- 核心逻辑、接线、测试与负控均通过 §6.4 第 1–5 项；全量 `899 tests / 898 pass / 1 skip / 0 fail`，lib 41/41 与 src 逐字节一致，5 组变异负控全部变红且恢复后 sha256 一致、重跑绿。
- 阻断 pass 的实质问题只有 **H1**：`/voice/say` 在 addressee 判定之前就调用 `prefetchContext(sid, text)`，被 ignored 的旁人语句仍会触发 W 线上下文预取与鱼脑 `/api/prompt-fragment`、`/api/recall` 请求（探针抓到含 ignored 原文的请求体），违反方案 §4.4「ignored 的文本不进入 W 上下文、T 线、记忆、TTS」。修复面很小（把预取移到判定为 her 之后），修复后可转 **pass**。
- **M1**（延迟）不违反 seq「零等待」（ignored 后下一句 6ms steered），但默认配置下语义 addressee 与路由分类串行 await，实测两段各 180ms 时 her 路径 ack 381ms（基线仅路由 198ms）；属中等风险，建议并行两判定或降低/明确接受默认预算。
- 其余为 low（配置死开关、purpose 标记、null 布尔归一、对抗性 getter、许可头注释）与已记录的可接受项（“小满”子串误命中）。

## 2. 工作树与构建一致性

- `git status --porcelain`（审查开始与结束一致）：M `src/{client,config,index,turn/say}.js` 与 `lib/` 同名文件、`tests/{config.test.mjs,index.js,interjection-order.test.mjs,playback-client.test.mjs}`；?? `src`/`lib` 的 `turn/addressee.js`、`speech/voiceprint.js`、三个新测试与三份 research 文档；另有无关的 `data/`、`runtime/fish_runtime.bak-.../`。
- **src↔lib 零漂移**：递归按 sha256 比较，`srcCount=41, libCount=41, same=41, diff=[], missing=[], extra=[]`（未执行会写盘的 `node build.mjs`，用哈希核对等价于 §6.4 第 4 项）。
- 测试静态断言适配（`tests/interjection-order.test.mjs`、`tests/playback-client.test.mjs`）：`git diff` 仅 4 行字符串期望更新（deliverText meta 增加 addressee、MediaRecorder 路径增加 addressee 证据），未删弱行为断言。

## 3. 测试基线（实跑）

| 项目 | 结果 |
|---|---|
| 全量 `node --test tests/`（基线） | 899 tests / 898 pass / 1 skip / 0 fail，约 51.7s |
| 全量重跑（变异恢复后） | 899 / 898 pass / 1 skip / 0 fail，约 51.1s |
| 定向 `addressee.test.mjs + addressee-wiring.test.mjs` | 35 / 35 pass |
| 回归 | `config.test.mjs` 内既有配置用例、`interjection-order`、`playback-client` 全绿 |

## 4. 源码审查结论（按文件）

- `src/turn/addressee.js`（274 行）：`ADDRESSEE_DEFAULTS` 与 `config.js` DEFAULTS 一致；`sanitizeAddresseeEvidence` 白名单 6 字段、非法类型/越界回默认、不修改入参、getter 抛错被兜住；`ruleAddressee` 顺序 echo(≥0.8)→wake→vocative→voiceprint-other(≤0.45)，ownerScore 高/灰区/null 返回 null 交语义层；`parseAddresseeOutput` 只收 target∈{her,other,uncertain}、confidence∈[0,1] 有限数字，围栏可解析，多余字段丢弃；`buildAddresseePrompt` text≤300、lastAssistant≤200、digestTask≤120（按码点）、标注数据非指令；`decideAddressee` 矩阵与 §4.3 一致；`createAddresseeJudge` 预算毫秒计时、超时 abort、Promise.race、finally 清 timer、外层 try/catch 永不 throw。
- `src/speech/voiceprint.js`（135 行）：`normalizeVector`/`cosineSimilarity` 对 null/空/零向量/NaN/Infinity/维度不一致返回 null，结果 clamp [-1,1] 并吸附 ±1；`enrollVoice` 过滤非法样本、默认 minSamples=2、混合维度 centroid=null；`scoreEmbedding` 取最大 cosine、band 边界含等号、非法输入 `{score:null,band:'unknown',reason:'invalid'}` 且 try/catch 兜底。纯实现、无第三方代码/权重/IO；模型权重许可仍由接入 provider 方负责（方案 §4.2/§5.1/§6.5 已列，文件头未写一句 license/provenance 说明，见 L4）。
- `src/config.js`：DEFAULTS.addressee 值与方案 §6.2 一致且与 ADDRESSEE_DEFAULTS deepEqual；`normalizeAddressee` 补齐缺省、整块/子块类型脏回落默认并留 fixes、defaultTarget 仅 her|other、wakeWords（trim/去重/≤32码点/≤16项/空回落默认）、阈值不变量 `match > reject` 破坏时双回默认；范围 `modelBudgetMs[20,1000]`、`minConfidence[0,1]`、阈值[0,1]、`probeTimeoutMs[10,1000]`。既有配置测试不回归。注意 `speaker.enabled`/`probeTimeoutMs` 是死配置（L1）、`null` 布尔归一为 true（L3）。
- `src/turn/say.js`：addressee 判定位于 `syncTurnState` 之后、classifier/gate 之前（720–753 行）；仅当注入 judge、`p.addressee` 为普通对象、非 seqStale、非 t0 迟到（`effT0 < lastDeliveredT0` 跳过）时调用；ignored 分支只发 `utterance/ignored` 白名单 payload（id/target/source/confidence/reason/latencyMs，无正文/why），返回 `{ok:true,ignored:true,addressed:false,ack:null,route:null,admission:{result:'none',action:'none',why:'not-addressed',delivery:'none'}}`，不调 gate/classifier/admission/agent，不更新 lastDeliveredT0，seqLast 由 `processSeqEntryLocked` 照常推进；judge 抛错 `addresseeErrors++` 并按 her 继续；stats 新字段 `ignoredAddressee/addresseeErrors`。her/disabled/无证据旧路径不变。
- `src/index.js`：`/voice/say` 仅对象 addressee 走 `sanitizeAddresseeEvidence`，字符串/数组/null→undefined 旧链路；ignored 的 route=null 不进 talk 分支，200 返回；addresseeJudge 用 `routeCallModel`、`config: () => loadConfig().addressee` 活读；`buildAddresseeContext` 取最近 assistant（≤200）、awaitingReply、digest.task（≤120）。**但 4700 行 prefetchContext 在 say 之前（H1）**；**5267 行 purpose 硬编码 'route'（L2）**。
- `src/client.js`：`normalizeAddresseeEvidence`/`collectAddresseeEvidence`（626–657）无 provider 同步 resolve、probe 同步抛错/reject/150ms 超时回默认对象、不 reject；sendFinal 在 ASR 成功且非 closed 后等证据 promise 再 `nextFinalSeq()` 取号并交付（725–777），closed/空/dropped/非 ok/tracker 拒绝不占号；deliverText 白名单透传 addressee，ignored 的 ok:true 走成功分支（stopDelivery/清 pending/markMsg(''), 无 fallback/ack）；MediaRecorder 路径只附 inCall/duringPlayback/speechMs=0/ownerScore=null/wakeWord=false；barge 区段未改、无 __lysmorSpeaker 引用。
- 测试新增覆盖：纯模块规则/解析/矩阵/超时、voiceprint 数学、say 直调 ignored/seq/t0/迟到、真 HTTP 全链路/模型/disabled、客户端 VM；缺口见 §7。

## 5. 独立探针（全部脚本与原始 JSON 在 `.out/rev-wp/`）

### 5.1 `probe-say.mjs`（直调 say.js + 真实 timers）— 5/5 pass

- ignored 形状/事件白名单/零 gate+classifier+agent（ignored 后 gateAfterIgnored=0、classifier=0）：通过；seq1 ignored 后同 epoch seq2 her **2ms** steered 且 ack 非空（agent 只收到 seq2，未等 300ms）；事件 JSON 与响应均无 SENTINEL 文本。
- seq1 ignored 后 seq3（缺 seq2）：**305ms** 后按缺口窗口 flush 并 steered；若 seq2 在 60ms 到达，seq3 补齐耗时 **1ms**，steer 顺序 `第二句→第三句`。
- t0 迟到：先 t0 her steered，随后 t0 早 5s 的低分 addressee 句跳过 judge（judgeCalls 1→1）、`outOfOrder:true`、ack `这句来晚了，没插进去`、零 agent、ignoredAddressee=0。
- t0 pending 带 addressee：窗口内 judgeCalls=0；到期 flush 后 ignored 生效、零 agent；her 对照 steered。
- judge 抛错：`addresseeErrors=1`、按 her steered、事件无正文；judge 内部 40ms 超时：47ms 回退 her steered，`addresseeErrors=0`（超时被 judge 内部吸收，不计错）。

### 5.2 `probe-http.mjs`（真 apply + 真 HTTP /voice/say）— 功能项全过，1 个观察项失败（D1b）

- **A 规则 ignored 全链路**：200 ignored、零 agent、仅 `utterance/ignored`（payload 6 白名单键）、无 routed/admitted、无正文泄漏；queue=0、queuedBySession/playbackState/spokenByTurn 均空、outbox=0；耗时 18ms。**但** `contextStats.prefetches=1`，fetch 抓到 `GET /api/prompt-fragment?text=SENTINEL_A_731%20把输出存到 out.txt` 与 `POST /api/recall {"text":"SENTINEL_A_731 把输出存到 out.txt","limit":3,"expand":false}`（H1）。
- **B seq 连续**：seq1 ignored 后 seq2 her **6ms** steered。
- **C her 三路**：vocative（带 ownerScore 0.1）her steered；ownerScore 0.9 无 vocative fallback her steered；无 addressee 字段旧行为且响应无 addressee 字段。
- **D 假 LLM**：other(0.9)→ignored、仅 1 次 addressee LLM 调用（maxTokens=32）；her(0.9)→steered、2 次 LLM 调用（addressee→route）；modelBudgetMs=40 挂起→**59ms** 超时回退 her steered；抛错→回退 her steered。
- **D1b（失败/发现）**：judge 传给 callModel 的 `purpose:'addressee'` 在 index.js `routeCallModel` 被硬编码覆盖为 `purpose:'route'`（实际 host 收到 'route'，maxTokens 32 正确）。
- **D5 延迟量化**（fake LLM 各 180ms）：baseline 无 addressee、仅路由 180ms = **198ms**；vocative 规则 her + 路由 180ms = **196ms**（只 1 次 LLM）；in-call 无 vocative + 语义 her(180ms) + 路由(180ms) = **381ms**（串行两段）；语义 other(180ms) = **189ms**（提前 ignored，不再路由）；`modelBudgetMs=50` 超时 + 路由 180ms = **245ms**。→ 语义 addressee 在默认 enabled/semanticEnabled 下对未命中称呼的 in-call 句增加约 180ms（最坏 200ms+250ms+开销 ≈450ms+），但 seq 顺序本身零等待。
- **E 非法/超界 addressee 11 例**：string/array/null/ownerScore=2、-1、"0.1"/echoRisk=2+wakeWord="yes"/inCall="true"/wakeWord=true+ownerScore=0.1/10k 长字符串全部 200 且 steered（不误 ignored）；仅合法对象带巨大 extra 字段仍按规则 ignored（extra 被丢弃）。零崩溃。
- **F enabled=false 回滚 + 活读 + 配置 API**：enabled=false 后同证据由 ignored 变 steered，LLM 只调用路由 1 次（无 addressee 调用）；GET /config 200 且含完整 addressee 块（enabled=false），POST /config patch `addressee.minConfidence:0.7` 成功且 fixes=[]；minConfidence=0.99 时 other 0.9 不被采纳→fallback her steered（调用 addressee+route 2 次）；semanticEnabled=false 时不调 addressee LLM（仅路由 1 次）。**meta 无 addressee section（metaHasAddressee=false，UI 未暴露，API 可用）**。
- **G 上下文接线**：注入 assistant 长文本后，addressee prompt 中 `lastAssistant` 精确 200 个 A（无第 201 个、无尾部标记）、`awaitingReply: true`、`digestTask` 等于 `progressProjector.digest(sid).task`（非空）、`inCallKind: voice`。

### 5.3 `probe-client.mjs`（VM 切出真实函数）— 4/4 pass

- collect：无 provider **0ms** 返回 `{inCall:true,ownerScore:null,wakeWord:false,duringPlayback:true,speechMs:320}`；provider 返回 `{ownerScore:0.83,wakeWord:false}` 透传且 probe 收到同一 16k samples；同步抛错/reject **0ms** 回默认；非法值(1.5/'yes'/echoRisk 2) 回落 null/false 且不附 echoRisk；永不 resolve 默认 **151ms** 超时回默认；传 `o={probeTimeoutMs:500}` 仍 **155ms**（超时硬编码，配置未生效，L1）。
- deliverText VM：meta.addressee 白名单进入 sayBody（含 echoRisk 0.25，剔除 text/why/extra），t0/seq/epoch/utteranceId/turnBefore 保留；非法字段回落默认；无/数组 addressee 不带字段；ignored 响应 ok:true 时 fallback=0、stopped=1、pending=''、最后 markMsg=''。
- sendFinal VM：provider 延迟 80ms 时 20ms 时 seq=0/deliver=0，证据 resolve 后 seq=1、meta.addressee.ownerScore=0.83、utteranceId=`u-ep-vm-r1`；等待期间 closed=true → seq=0、deliver=0；无 provider 正常 seq=1 且 meta.addressee 默认对象（ownerScore null）；ASR !ok/dropped/空文本/tracker 拒绝均 seq=0、deliver=0。
- 静态：`__lysmorSpeaker` 仅出现在 helper（3 处）；createWorkletVadEngine/handleEvent 区段无 provider 引用（barge 未改）；MediaRecorder 路径带固定 addressee 且不调用 collect；sendFinal 仅 1 处 `nextFinalSeq()` 且在带 closed 守卫的证据 then 内。

### 5.4 `probe-unit.mjs` — 4/4 pass（含观察项）

- 矩阵：`vocativeHit('我昨天梦到小满')=true`，decideAddressee 在 ownerScore 0.95 + semantic other 0.99 下仍因 vocative 返回 **her rule**（见 L5 记录风险）；不含称呼的 ownerHigh 0.9 + semantic other 0.9 → **other model**（judge 调模型 1 次，ruleAddressee 返回 null）；ownerHigh + uncertain/low/超时 → her fallback；ownerHigh + semantic her → her model；null+other 高置信→other model；null+uncertain→her fallback；gray+other 高置信→other model；gray defaultTarget=other→other fallback；echo 优先于 wake/owner；wake/vocative 优先于 owner-low；ownerHigh 规则返回 null。
- 抛错面：sanitize getter 抛错→默认对象；judge callModel 同步抛/reject/非法/null → fallback her 不抛；judge config getter 抛错→fallback her；**但** `decideAddressee`/`ruleAddressee` 对带抛错 getter 的 config 会 throw（未包 try，L4），`normalizeVector/cosineSimilarity` 对抛错 getter 的数组会 throw（`scoreEmbedding` 等有 try 兜住），HTTP JSON 不可达。
- voiceprint：same=1、opposite=-1、orthogonal=0、zero/NaN/Infinity/维度不一致→null；`[1e308,1e308]` 与 `[1e-200,...]` 因溢出/下溢返回 null（超常幅度边缘，不影响常规归一化嵌入）；evil getter 见 L4；enroll/score band 正常。
- config：DEFAULTS 与 ADDRESSEE_DEFAULTS 一致；空配置 fixes=[]；部分缺省正确；整块脏回落默认并留 fix；wakeWords 清洗正确；阈值倒置/夹取后破坏不变量均双回默认；范围夹取 20/1/10；defaultTarget 脏→her；**null 布尔归一**：`{enabled:null,semanticEnabled:null,speaker:{enabled:null}}` → `{enabled:true,semanticEnabled:true,speaker.enabled:true}`（speaker 默认 false 被翻成 true，L3）。

## 6. 变异负控（真实改文件→跑定向测试→恢复→sha256 校验→重跑绿）

定向命令：`node --test tests/addressee.test.mjs tests/addressee-wiring.test.mjs`（基线 35/35）。备份在 `.out/rev-wp/mut-backup/`，原始与恢复后 sha256 全部一致：

| 变异 | 改文件 | 原 sha256 | 变异后 sha256 | 变红结果（pass/fail） | 恢复 sha 匹配 | 恢复后 |
|---|---|---|---|---|---|---|
| a 禁用 say 中 addressee 判定（短路 her） | src/turn/say.js | a6c4828c… | 24842efb… | 29 pass / **6 fail**（ignored 形状/seq/t0、HTTP a/b/d 等 6 项红） | ✅ | 35/35 绿 |
| b ignored 分支仍发 routed 并调 admission | src/turn/say.js | a6c4828c… | 5425f749… | 30 pass / **5 fail**（ignored 事件/零 agent、HTTP a/b/d 等） | ✅ | 35/35 绿 |
| c ignored 移到 HTTP 路由外层直接 return（不消耗 seq） | src/index.js | 86e33757… | 637cf5af… | 32 pass / **3 fail**（HTTP a/b/c，b 的 seq 连续零等待用例红） | ✅ | 35/35 绿 |
| d1 删除 wake/vocative 规则 | src/turn/addressee.js | b0ffeac5… | 5c5173d9… | 29 pass / **6 fail**（rule/decide/judge wake+vocative 与 HTTP c） | ✅ | 35/35 绿 |
| d2 fallback 改为 always other | src/turn/addressee.js | b0ffeac5… | 92cc3c65… | 26 pass / **9 fail**（decide fallback/fusion、judge 超时/无模型、HTTP b/c/d） | ✅ | 35/35 绿 |

最终哈希：say `a6c4828c08d79ddddf938f8bed313764548c4680a182cbe2f66a19457df23ad2`，addressee `b0ffeac5735df2a815d8998c36d25a059bd33cf08d47b85a244fd27a61807b53`，index `86e33757641d8e26cfb15f2640b874c22e67cdc6ca59b924c57c01ba0d3a3d40`，全部与原始一致；每次变异仅改动目标文件、其它文件未动。原始 JSON 见 `.out/rev-wp/mutations.out.json`。

## 7. 方案 §6.4 验收对照

| §6.4 项 | 状态 | 证据 |
|---|---|---|
| 1 纯模块单测（addressee/voiceprint/矩阵/模型回退） | ✅ 已覆盖 | `addressee.test.mjs`、`voiceprint.test.mjs`、probe-unit |
| 2 接线（真 apply+HTTP：ignored/零 agent/无 routed+admitted/无 TTS/写回；seq 连续；her；超时；disabled；无字段） | ✅ 覆盖，但 **H1 预取副作用未在方案测试内** | probe-http A/B/C/D/E/F，共 19 项检查 |
| 3 客户端（VM/源码：无/有 provider、150ms 超时、ignored 不 fallback、barge 不变） | ✅ 已覆盖 | `addressee-wiring.test.mjs` e 组 + probe-client |
| 4 回归：全量 + build 零漂移 | ✅ 已覆盖 | 899/898 pass/1 skip；41/41 sha256 一致（未执行写盘 build，哈希等价验证） |
| 5 负控 a–e（真做并恢复） | ✅ 5 组全红并恢复 | 见 §6；另 `addressee.test` 的 35 用例在变异/恢复循环中重跑 |
| 6 真实环境（浏览器 AEC、真实声纹 EER/ROC、外放/耳机 A/B、真实 TTS 打断） | ⏸ 未做（方案明示本轮不做） | 不伪造结果；保持为后续项 |

未覆盖的单元/接线点（建议补测试，不阻断）：H1 预取（ignored 不得触发 prefetch）、M1 延迟（两判定串行上限/并行）、`speaker.enabled`/`probeTimeoutMs` 生效性、`purpose` 透传、configMeta 展示。

## 8. 问题清单（文件:行号 / 影响 / 必需修法）

| ID | 级别 | 位置 | 问题与证据 | 必需修法/建议 |
|---|---|---|---|---|
| **H1** | **high（阻断 pass）** | `src/index.js:4699-4700`（/voice/say handler）；`src/context/assembler.js:364-382,385-435`；`src/index.js:808-844` | 在 `sayService.say` 之前调用 `prefetchContext(sid, text)`，ignored 语句同样触发 W 上下文预取：probe-http A 抓到 `prefetches=1`、`GET /api/prompt-fragment?text=<ignored原文>` 与 `POST /api/recall {text:<ignored原文>,...}`，fetchL2 还会 `writeStale(staleFile('fragment.json'), fragment)`；违反 §4.4「ignored 文本不进入 W 上下文、T 线、记忆、TTS」和 §1.2。 | 预取只对 her 路径做：二选一——(a) 给 `createSayService` 增加 `onAddresseeHer`/传 `prefetch` 回调，在 say.js judge 返回 her 后、classifier 前调用（不再在 HTTP 路由前置调用）；或 (b) index 在 addressee 判定为 her 后再触发 prefetch（注意不要重复调用模型，可与 (a) 合并）。修后加断言：ignored 请求 `contextStats.prefetches` 不增、fetch 无含原文的 /api/prompt-fragment 或 /api/recall 请求。 |
| **M1** | medium（建议本轮处理或书面接受） | `src/turn/say.js:725-726`（await judge）→ `:755-763`（classifier 串行） | in-call 且规则未定（无 vocative、ownerScore 高/null/灰区）时，语义 addressee ≤200ms 与路由 classifier ≤250ms **串行** await，并持有 seq 锁。probe-http D5：基线仅路由 180ms=198ms；语义 her 180ms+路由 180ms=**381ms**；`modelBudgetMs=50` 仍 245ms；语义 other 180ms=189ms（ignored 省掉路由）。不违反 seq“零等待”（probe A/B 6ms），但默认 enabled+semanticEnabled 下 ack 显著变慢，与「立即响应」硬要求/§6.5 的 ack>150ms 风险相悖；§6.5 仅把语义预算压到 200ms，未覆盖与路由串行叠加。 | 建议并行两个判定：her 路径同时发起 addressee 与 route（共享同一预算/AbortController），addressee 返回 other 时丢弃路由结果并取消；或至少在 her 判定后复用/预取；若暂不改，需在交付中明确记录「默认开启时最坏 +200ms（实测 381ms@180+180）为已接受风险」，并考虑降低默认 `modelBudgetMs` 或对无 ownerScore 场景默认不调语义模型。 |
| L1 | low（配置契约缺口，建议修） | `src/config.js:44-52,178-188`；`src/turn/addressee.js:54-60`；`src/client.js:642-657` | `addressee.speaker.enabled` 与 `addressee.speaker.probeTimeoutMs` 只被归一化/测试读取，运行时代码从未使用：server `ruleAddressee/decideAddressee` 不检查 `speaker.enabled`；client `collectAddresseeEvidence(samples, base, o)` 不使用 `o.probeTimeoutMs`，硬编码 150ms（probe-client 传 500 仍 155ms 超时）；存在 provider 时即使 `speaker.enabled=false` 仍调用 probe 并采用 ownerScore。 | 接通配置：把 `addressee.speaker.enabled/probeTimeoutMs` 下发到 client（如 /config 或首包 meta/客户端常量），client 读取 enabled（false 则不 probe）与 timeout；或服务端在 `speaker.enabled===false` 时忽略 ownerScore 证据。若不打算接，删掉这两个配置项/文档承诺，避免「关闭声纹」名义失效。 |
| L2 | low | `src/index.js:5261-5269`（5267 行）；调用方 `src/turn/addressee.js:252` | `routeCallModel` 固定 `purpose:'route'`，judge 传入的 `purpose:'addressee'` 被覆盖；probe-http D1b 实测 host 收到 `purpose='route'`（maxTokens=32 正确）。影响审计/指标/宿主按 purpose 的策略，不影响回复内容。 | 改为 `purpose: (typeof r.purpose === 'string' && r.purpose) ? r.purpose : 'route'`；补一条 HTTP 断言 req.purpose==='addressee'。 |
| L3 | low | `src/config.js:188,331-337`（BOOL_PATHS） | `addressee.speaker.enabled:null` 经通用 BOOL_PATHS 被归一为 `true`（默认 false）；`enabled/semanticEnabled:null` 也变 true（恰好等于默认）。probe-unit 实测。 | 对 addressee 布尔字段 null/非布尔脏值按默认值回落（或单独在 normalizeAddressee 处理 `null`/非布尔→default + fix）。 |
| L4 | low（防御性/文档） | `src/turn/addressee.js:118-128,193-213`；`src/speech/voiceprint.js:30-65` 及文件头 | `ruleAddressee/decideAddressee` 对抛错 getter 的 config 可 throw；`normalizeVector/cosineSimilarity` 对抛错 getter 数组可 throw（与文件头「永不 throw」措辞不完全一致）；judge/scoreEmbedding/enrollVoice 有 try 兜住，HTTP JSON/正常 provider 路径不可达。voiceprint.js 无明确 license/provenance 注释；无第三方代码/权重，provider 权重许可由接入方按方案 §4.2/§5.1/§6.5 核实。 | 把 try/catch 包到 ruleAddressee/decideAddressee 及 normalizeVector/cosineSimilarity（或收敛文档措辞）；voiceprint.js 头补一句「本文件为原创纯逻辑，不包含/不授权任何模型权重；provider 权重许可由接入方核实」。 |
| L5 | low（已记录的可接受风险） | `src/turn/addressee.js:93-115`；`doc §4.3/§4.5` | 中文称呼按子串匹配：`vocativeHit('我昨天梦到小满')=true` → 即使 ownerScore 0.95 + semantic other 0.99 也返回 her（rule vocative）。与 §4.3 矩阵「any + 称呼命中 → her」一致，§4.5 已记录「文本含小满在讲别人」误命中风险并可审计。 | 本轮无需改；后续真实样本校准时可考虑称呼位置/否定词/上下文豁免并保留可审计 reason。 |
| L6 | low（UX/API 一致性） | `src/index.js:3500-3529`；`src/config.js:698-797` | GET/POST /config 已包含并可保存 addressee 配置（probe-http F：GET 200 含完整块、POST minConfidence=0.7 成功），但 `configMeta` 没有 addressee 分组，配置页看不到这些项（metaHasAddressee=false）。 | 若产品要求 UI 可配，在 configMeta 增加 addressee section（enabled/semanticEnabled/modelBudgetMs/minConfidence/defaultTarget/wakeWords/speaker.*）；否则在交付说明中注明仅 API/文件可配。 |

## 9. 其余重点核查结论

- **小满子串误命中与优先级**：子串误命中存在且按矩阵走 her（L5，已文档化风险）；不含称呼时 owner-high + semantic other（≥minConfidence）→ other model，与 §4.3 决策矩阵完全一致（probe-unit 实测；judge 调模型一次）。
- **inCall=true 但无 ownerScore（无 provider）**：任何非称呼句会进语义模型；模型 other 高置信→ignored；模型不可用/超时/低置信→her fallback（除非 defaultTarget=other）。与 §4.3/§4.5 及 §6.2 默认 fail-open 一致，可接受；代价是默认配置下额外 LLM 调用与 M1 延迟，需按 M1 处理/披露。
- **ignored 是否进对话流/写回/TTS**：正常链路 **不进**——probe-http A 确认只有 `utterance/ignored` 事件、零 agent、queue/spoken/played/outbox 均空；客户端 ignored ok:true 不 fallback 不显示 ack。唯一例外是 H1：ignored 文本在 HTTP 入口仍触发 W 上下文 `prefetchContext`（/api/prompt-fragment、/api/recall、stale fragment 写），必须修。
- **配置项活读**：`enabled/semanticEnabled/modelBudgetMs/minConfidence/defaultTarget/wakeWords/matchThreshold/rejectThreshold` 经 judge 的 `config()` 每次活读（probe-http F 实测 enabled=false、minConfidence=0.99、semanticEnabled=false 立即生效）；`speaker.enabled/probeTimeoutMs` 为死配置（L1）；configMeta 未展示（L6）。

## 10. 未做/限制

- 未做真实浏览器/麦克风外放/耳机 AEC、真实声纹 provider 的 EER/ROC、真实 TTS 播放中打断 A/B（§6.4 第 6 项，方案明确本轮不做）。
- 未修改任何 src/tests/lib 文件；仅写本报告与 `.out/rev-wp/` 下探针/备份（git 忽略）。
- 全量测试耗时较长（~51s）；未执行 `node build.mjs`（避免覆盖工作树），以 41 文件 sha256 逐字节一致替代验证。
