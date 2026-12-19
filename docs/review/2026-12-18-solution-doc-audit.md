# 方案文档独立审计报告：2026-12-18-full-duplex-interjection-solution
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审计对象：`docs/research/2026-12-18-full-duplex-interjection-solution.md`（下称“方案”，行号均指该文件当前版本；当前 363 行）
- 对照材料：`docs/research/2026-12-18-research-full-duplex.md`（407 行）、`docs/research/2026-12-18-research-speaker-addressee.md`（266 行）、仓库源码与当前工作树、M6 审查报告
- 审计方式：只读核对源码/工作树/报告 + 抽样 `web_fetch` 来源；仅写入本报告，未改其它文件，未提交 git
- 补充实测：`node --test tests/addressee.test.mjs tests/voiceprint.test.mjs tests/addressee-wiring.test.mjs` → 43 tests / 43 pass / exit 0（只证明这三个新测试文件通过；未跑全量，也未证明下面列出的未接线配置被覆盖）

## 1. 结论

**needs_revision（需修订，不可按当前版本验收）**

方案六节齐全、开头有假设句、M6-1 基线的多数事实与源码一致，§2/§3 引用的现状数字也能在 M6 报告中找到出处；但存在三类实质问题：

1. **交付物未完成**：附录“本轮实现与验证结果”仍是占位（方案 L362-363），§6.1 却以“本轮实现”描述多项行为；§6.4 只是计划，未回填结果。
2. **多处方案与当前实现/调研报告不一致**：`addressee.speaker.enabled`、`probeTimeoutMs` 实际未生效；`duringPlayback` 采集后未被消费；barge 的说话人门未实现；流式投机朗读可在工具调用前把 commentary 播出去并写回；§2.5 切句/降级描述与 splitter 实现不符；两条 ACL 链接指向完全不同的论文，另有一条 raw README 链接缺少分支。
3. **核心取舍与引用调研相反且未交代**：调研报告明确“误报比漏报更贵、主动插话 precision-first”，方案默认却是 fail-open 的 `defaultTarget='her'`；在默认 `speaker.enabled=false` 且无 provider 时，侧聊/旁人对白主要靠语义模型 200ms 预算拦截，超时即按 her 回应。另 addressee 语义模型在 `say()` 内同步等待，最多给首包 ack 增加 200ms，与方案“seq 顺序零等待 ack / 2.66–5.35ms”表述冲突。

严格判断“**不留待定项**”：**不满足**。H-4 被写成“必须先定口径”（方案 L98/L358），pending-turn 合并被写成“须另定 turn 级合并语义”（方案 L310），T 线/真实宿主、多页并发、权重许可/阈值校准多处写成“后续/另核/再决定”。其中 H-4 与 pending-turn 是明确的待定决策，不是已给默认值；T 线虽有默认关闭+O4 降级的明确行为，但默认部署下“及时回应闲聊”的能力并未交付（只是诚实回执）；真实环境未实测本身是诚实标注，不等于待定，但附录占位使“本轮已实现/已验证”没有结果支撑。

## 2. 逐项合格线核对表

| 合格线 | 结论 | 方案行号 | 核对说明（缺口/证据） |
|---|---|---|---|
| 1① 思考与工具调用不外显，同时工作照常推进：具体机制与内部流转 | **部分覆盖** | L35-112、L57-59、L77、L96、L112 | vis/splitter/progress/写回的分流、护栏、进度投影、证据数字基本成立（见 §3 正面清单）；但“commentary 永远不入队/不入写回”“只有轮末仍无工具调用才入队”与实际流式投机路径矛盾：`pushSentences` 200ms grace 到点即可入队（index.js:2091-2108），工具调用前已播的旁白会留在已播账本并进入写回（index.js:2119-2141、2231-2232、vis.js:391-407）。splitter 的硬上限/失败降级/未闭合 think 描述也有误（F-14）。附录未回填本轮验证。 |
| 1② 根据上下文及时回应，并判断是否打断/插入当前工作与思考：判定依据、信号来源、决策流程、四类边界 | **部分覆盖** | L44、L114-173、L182、L143、L146、L301、L354 | 信号表、§3.2 九步、§3.3 四类边界、§3.4 降级矩阵均有正面回答；M6-1 排序/去重/expired 描述大体准确。但：addressee 语义判定在 say 内 await，最多 +200ms 才进入 gate/admission，直接冲击 S-11≤150ms 与“立即响应”（F-05）；“她刚问完问题，「好」可能是回答→交语义/上下文”未实现，R1 无条件判 backchannel（F-10）；L2 的“带进度摘要 followup”未实现（F-13）；gate R2/R3/R4 细节有误（F-15）；H-4 与 pending-turn 仍待定（F-02）。 |
| 1③ 通话中自动分辨说话人对象是否是她、是否需要回应：信号与取舍 | **部分覆盖（实现显著不足）** | L175-266、L193-213、L232-249、L302-306 | 有五类输出、信号取舍表、融合矩阵、§4.5 降级表，方向可读。但默认 fail-open 与调研 precision-first 相反（F-04）；`duringPlayback` 是死证据（F-07）；barge 门未实现（F-08）；`speaker.enabled`/`probeTimeoutMs` 未接线（F-06）；声纹 provider 仅接口约定、无内建实现/注册流程（方案自己也标为可选）；默认配置下实际能稳定拦截侧聊的只有 echoRisk（无默认来源）或语义模型高置信 other。 |
| 2 三件事都落到可实现机制与数据流：每步输入→判定→输出→失败/超时降级 | **部分覆盖** | §3.2 L129-146、§4.3 L201-213、§4.5 L252-266、§3.4 L159-173、§2.6 L100-110 | 多数步骤有输入/判定/输出/降级，但 §3.2 步骤 5/9 没有完整的输入→判定→输出→降级四段式；步骤 4 的降级只指向 §4.5，且 §4.5 有若干不准确；§4.3 步骤 2/4 对 inCall 前提、defaultTarget、duringPlayback 的说明不完整；缺“addressee 判定阻塞 ack”的延迟预算与降级（F-05），也缺 prefetch 在判定前触发的副作用（F-19）。详见 §3.2 步骤表。 |
| 3 调研：上网检索、可核查链接、业界成熟/自研/不适用及原因、不编造、未核实标注 | **部分覆盖** | L3、L268-293、L278-285 | 有分类表（成熟/自研/不适用）和大量可核查链接；未发现把具体 EER 数字写成确定事实，AEC 对 WebAudio 本地播放“不保证、必须实测”写对了（L191/L356）。但两条 ACL 链接指向完全不同的论文（F-03），smart-turn README 缺 `/main/`；L285“上述链接均在调研报告对应表格中标注”不成立；Smart Turn 的“ONNX”、把 VAP 归入“未核实”等表述不准确（F-18）；方案没有逐条标核实级别，全部推给调研报告。 |
| 4 落到本会话项目实现：以 M6-1 已落地为基线，沿用/要改/不要重复，文件与配置项具体 | **部分覆盖（多处事实不一致）** | L9-51、L295-337 | 沿用/修改/不要做的结构清楚，M6-1 排序、gate 默认值、classifier 默认值、admission 三档与 ack、客户端 VAD/barge 参数、say 大部分行为与源码一致（见 §4 正面清单）。但 §6.1/§6.2 的若干“本轮实现/配置”与工作树不符：speaker.enabled/probeTimeoutMs 未生效、barge 门未实现、createProfile/contextProvider 不存在、addressee 插入位置“排序/去重之后”有误、ignored 的 t0/重复语义与描述不同、splitter/L2 摘要/gate 细节不符（F-06~F-17）。 |
| 5 六节齐全；开头一句话假设；不留待定项 | **六节齐全 + 假设句通过；不留待定项不满足** | L3、L5-363、L98、L310、L357-360、L362-363 | §1 解法总览、§2 思考与工具调用不外显、§3 及时回应与打断插入判定、§4 说话人分辨与是否需要回应、§5 调研结论与来源、§6 落到现有项目的改动点与风险全部存在；L3 是一句 blockquote 假设（偏长但形式上是一句）。H-4/pending-turn 等仍为待定决策；T 线默认关闭+O4 是明确降级，但不算“及时回应”已交付；附录是占位。严格判：不满足“不留待定项”。 |

## 3. 逐节对照与步骤完备性

### 3.1 六节覆盖

| 方案节 | 覆盖结论 | 行号 | 主要缺口 |
|---|---|---|---|
| §1 解法总览 | 覆盖（有 2 处需修） | L5-51 | 链路、双线、四层、三要求落点、与 M6-1 关系都有；L44“排序/去重之后”与实现顺序不符（F-11）；L50“消耗 t0”不准确（F-12） |
| §2 思考与工具调用不外显 | 部分覆盖 | L53-112 | 机制与证据数字可查；F-09（投机朗读/写回）、F-14（splitter）、F-17（maxFinalChars 可配） |
| §3 及时回应与打断插入判定 | 部分覆盖 | L114-173 | F-05、F-10、F-13、F-15；§3.2 步骤 5/9 四段式不完整 |
| §4 说话人分辨与是否需要回应 | 部分覆盖 | L175-266 | F-04、F-06、F-07、F-08、F-16、F-20；矩阵缺 defaultTarget/duringPlayback 行 |
| §5 调研结论与来源 | 部分覆盖 | L268-293 | F-03、F-18；核实级别未在方案内逐条给出 |
| §6 落到现有项目的改动点与风险 | 部分覆盖 | L295-360 | F-01、F-02、F-06、F-08、F-11、F-12、F-16、F-19；§6.4 明确为计划（正确），但附录没有结果 |
| 附：本轮实现与验证结果 | **缺失（占位）** | L362-363 | 仅“（见后续更新）”，未填测试/负控/构建结果 |

### 3.2 §3.2 步骤 1–9：输入→判定→输出→失败/超时降级

| 步骤 | 方案行 | 四段式 | 核对结论 |
|---|---|---|---|
| 1 端点切句 | L131 | 有 | 输入 RMS、voiced≥350ms+静音≥700ms/≥15s、输出 final ASR、失败提示与 MediaRecorder 回退均在；但未提 `preview=true` 时 final 阈值变为 `max(700, 400+800)=1200ms`（client.js:462-468），且 t0 是发送 final 请求时 `Date.now()`（client.js:738）而非“判停时刻” |
| 2 ASR 结果交付 | L132 | 有（缺新证据等待说明） | 空/dropped/error 不取 seq、HTTP 失败回退草稿与源码一致；但未写“先 await addressee provider 证据（最多 150ms）再取 seq/交付”（client.js:765-771），也未说明该等待对交付顺序的影响 |
| 3 排序与到达 | L133 | 有 | seq 立即/缺口等待/flush/stale/同 id duplicate/t0 窗/无 seq 同步、dispose E_DISPOSED 与 say.js 一致；注意“无 seq 带 t0”才走 t0 窗，seq 路径不参与迟到 t0 比较（say.js:703、806-807） |
| 4 说话对象判定 | L134 | 有（降级引用 §4.5） | 输出/不调 gate/classifier/admission/agent/TTS/无正文事件基本一致；但 §4.5 有错（wakeWord=null、defaultTarget 遗漏）；“仍消耗 t0”不准确（F-12）；inCall 前提未在本步写 |
| 5 gate 规则层 | L135 | **部分**（无明确“输入/输出”标签） | R1 白名单/≤4 字、R2 整句停词+语气词、R3 需 digest 命中、R4 第一人称/记住、失败不抛基本对；但 R2 说成“句首停词”且词表缺 停手/停住/取消掉；R3 漏“强实体≥1/弱实体≥2 个 digest 命中”；R4 漏排除号召句、要求陈述谓词/了/过（gate.js:24、47-48、130-193、205-220）；“取消…”前缀跳过 R3 只在 L154 提到 |
| 6 模型分类层 | L136 | 有 | routes/budget 250ms/minConfidence 0.6/why≤12 字/寒暄短路/失败降级与 classifier.js 一致；但“失败→默认 work L1”只对默认配置成立：`defaultRoute` 可配为 talk/note/newtask，classifier.fallback 用 defaultRoute（classifier.js:18、287-298；index.js:5320-5321） |
| 7 T 线分流 | L137 | 有 | 与 index.js:4724-4757 及 O4_ACK/TALK_UNAVAILABLE_ACK 文案一致；T 默认关闭与 O4 降级一致；但“成功把回答入队并返回 ack:null”与实现一致，需注意 T 成功时 answer 文本进入 speech queue 而非 W 上下文（正确） |
| 8 admission 动作 | L143-145 | **部分** | L1/L2/L3、stop cancel keepInbox、X9 idle、X1 expired/200ms/retryOnlySameTurn、duplicate、ack 文案基本与 admission.js 一致；但“L2 cancelThenFollowup 用带进度摘要的文本 followup”未实现：say.js:849-861 只传 text，admission.js:280-283 messageFrom 只取 p.message/p.text（F-13）；backchannel/note/newtask 的输出/失败未逐项给超时 |
| 9 立即响应 | L146 | **部分** | 客户端 markMsg(ack) 与 T 线回答经 /voice/queue 播放正确；但“实测 2.66ms/p95 5.35ms（M6-1c）”是 M6-1b 的数字，且是 addressee 加入前的测量；addressee 语义模型在 say 内最多阻塞 200ms（F-05）；“听到 ack 需另接预录音频”是未实现扩展，已标本轮不做 |

### 3.3 §4.3 步骤 1–5：输入→判定→输出→失败/降级

| 步骤 | 方案行 | 四段式 | 核对结论 |
|---|---|---|---|
| 1 声学证据清洗 | L205 | 有 | `sanitizeAddresseeEvidence` 白名单与默认一致（addressee.js:77-91）；inCall 严格 true 才启用（addressee.js:199、242）；echoRisk/speechMs 范围与默认 0；注意未给 `wakeWord:null` 而是 false |
| 2 规则层 | L206-210 | 有（条件/输出/未定转第3步） | echoRisk≥0.8→other、wakeWord/vocative→her、ownerScore≤reject→other、其余转语义与实现一致；但 `cfg.speaker.enabled` 未检查（F-06）；`duringPlayback` 未读取（F-07）；“≥match 标记 owner-voiceprint”实现无此标记（F-20）；无 provider 时无默认 echoRisk 来源 |
| 3 语义层 | L211 | 有 | 文本截 300、lastAssistant 截 200、awaitingReply、模型只输出 target/confidence、超时/低置信/非法→uncertain 与 addressee.js:161-190、246-267 一致；但实际 prompt 还含 digestTask（≤120）与 inCallKind（固定 voice），方案未列全；模型在 index 包装层补 context（F-16） |
| 4 回退 | L212 | 有（但不完整） | 语义高置信 her/other、ownerScore≤reject→other、ownerScore≥match→her、否则 defaultTarget 与 decideAddressee 一致；但“否则 defaultTarget='her'”只在默认配置；defaultTarget='other' 时灰区/unknown→other（tests/addressee.test.mjs:317-339）；disabled/not-in-call→her；语义 disabled 未单独说明 |
| 5 输出 | L213 | 有 | judge 返回含 latencyMs（createAddresseeJudge 包装）；decideAddressee 直接调用不含 latencyMs；source 取值 disabled/rule/model/fallback 与实现一致；reason 值未在方案列全（可接受） |

### 3.4 §4.5 失败/降级表核对

| 方案行 | 方案说法 | 源码/测试事实 | 结论 |
|---|---|---|---|
| L256 | 无 provider/模型未加载：ownerScore=null，wakeWord=null；只用称呼+语义+上下文；回退默认 her | client 归一化给 wakeWord=false（不是 null，client.js:626-639）；回退按 defaultTarget，默认 her 但可配 other（addressee.js:207-212）；语义模型未加载时若无 provider 就是 defaultTarget | **不准确**（小） |
| L257 | 声纹慢/失败/超时（>probeTimeoutMs 150ms）→ ownerScore=null | 客户端固定 150ms，不读 config probeTimeoutMs；服务端不使用 probeTimeoutMs | **配置未接线**（F-06） |
| L258 | 灰区 (0.45~0.70) 不早停，交语义；模型不可用→默认 her | 灰区确交语义；模型不可用走 fallback：defaultTarget（默认 her，可配 other），ownerScore 仍参与匹配 | 部分准确（依赖 defaultTarget） |
| L259 | 语义超时/低置信/非法→ ownerScore≤0.45→other；否则 her（defaultTarget） | 实际 ownerScore≥0.70→her；≤0.45→other；灰区/unknown→defaultTarget；语义 target=uncertain 也走此回退 | **不准确**（漏 owner≥match 与灰区 defaultTarget=other） |
| L262 | AEC 不消 WebAudio：播放期 duringSpeech 0.09 + warmup 3s + barge 状态机先兜底；echoRisk 由 provider/实测给出 | duringPlayback 虽采集但 addressee 不消费（F-07）；echoRisk 仅由 provider 可给，客户端无实测来源；barge 状态机是客户端播放控制，不参与“是否回应”判定 | 部分准确；缺 addressee 层播放门 |
| L264 | addressee.enabled=false → 旧链路零行为变化 | 实际 judge 返回 disabled/her，行为确回旧链路；但 client 仍发 addressee 证据（无害）；配置可回滚 | 基本准确 |

## 4. 项目事实核对（源码现场核对）

### 4.1 已核对一致（正面清单）

| 项目 | 方案行 | 源码/证据 | 判定 |
|---|---|---|---|
| gate 默认值：modelBudgetMs 250 / minConfidence 0.6 / defaultRoute work / reorderWindowMs 300 | L49、L125、L136、L326-327 | src/config.js:42；src/turn/classifier.js:18；src/config.js:318-327 | 一致（但 defaultRoute 可配的影响见 F-15） |
| addressee 默认块：enabled true / semanticEnabled true / 200 / 0.65 / her / wakeWords 3 项 / speaker false 0.70 0.45 150 | L305、L316-325 | src/config.js:44-51、178-182、188、243-298；src/turn/addressee.js:7-20 | 值一致；speaker.enabled/probeTimeoutMs 运行时不生效见 F-06 |
| gate 规则 R1 白名单/≤4 字；R2 停词短语+语气词；R3 需 digest；R4 第一人称/记住；R5 不判 talk | L135、L153-157 | src/turn/gate.js:20-33、130-221 | 核心一致；细节缺漏见 F-15 |
| classifier routes work/talk/note/newtask；250ms；0.6；default work；寒暄短路 | L125、L136 | src/turn/classifier.js:16-18、31-37、265-364、384-403 | 一致（defaultRoute 说明见 F-15） |
| admission L1/L2/L3：work L2 仅 toolRunning===false；其余 steer；stop L3 cancel keepInbox；idle 零 agent；X1 expired 200ms 同轮重投；afterStop 补一次 | L138-145 | src/turn/admission.js:148-163、380-410、476-497、580-605；src/turn/say.js:820-829、847-880 | 核心一致 |
| ack 文案：work「好，记下了」/stop「好，停了」/stopFailed「没停下来，只停了播」/note/newtask/duplicate/late；O4/T 不可用 ack | L144-146、L137 | src/turn/say.js:73-99；src/index.js:85-86、4753-4756 | 一致 |
| say seq/epoch：seq==last+1 立即；缺口等 reorderWindowMs；seqLast 只增；低 seq stale；同 id duplicate；同轮 work 语义去重 NFKC+字母数字（Unicode）；X1 retryOnlySameTurn；dispose 取消定时器与 admission 重投 | L49-51、L133 | src/turn/say.js:30-67、101-113、516-678、806-898、936-961 | 核心一致；ignored 特殊语义见 F-12 |
| 客户端 VAD：threshold 0.045 / duringSpeech 0.09 / minSpeech 350 / silence 700 / maxSegment 15000 / interval 80；previewMin 400 / reopen 800；worklet 6144 帧；MediaRecorder 回退 | L120、L131、L192 | src/client.js:360-364、658-677、3807、4098-4101、4176-4203；src/audio/capture.js | 一致；preview 开启时 final 阈值 1200ms 未在方案体现 |
| 客户端 barge：warmup 3s / minVoice 500ms / resume 2s / backchannel 400ms；commit 只停播+played 不 cancel W | L124、L172 | src/barge.js:12；src/client.js:2712、3360-3385、4194-4203 | 一致（barge 的说话人门缺失见 F-08） |
| t0 在发送 final 时取；utteranceId=`u-<epoch>-<rid>`；seq 在交付时取；空/dropped/失败/tracker 拒绝不占号 | L15、L49、L132 | src/client.js:725-771、4054；src/turn/say.js:913-934 | 一致；新增 await addresseeP 后才取 seq 的细节见 F-05/§3.2 步骤2 |
| 单脑白名单 W1/W2/W3；addressee 不做生成式输出；T 线/O4 不直接调 LLM 生成她的话 | L51、L337 | src/single-brain.js:4-21；src/turn/addressee.js:169-190；src/index.js:4724-4757 | 一致；T 默认关闭（config.js:54） |
| vis：final 严格晚于最后 tool/call 与 tool/result；max-tokens 默认 null；oversize 保留 final/speakable:false/写回；DSML 剥除+24 字阈值；orderEvents header 容错 | L62-71、L106-108 | src/turn/vis.js:148-184、191-262、431-546 | 大体一致；DSML 细节见 F-14 之外的说明（弱裸标记短文本保留原文）；output 还含 remembered |
| progress：结束态仅 turn/start 重开；goalGist 仅真实 user；PTC 只细化类别；工具类别映射；TTL 淘汰已结束不淘汰活跃 | L83-92 | src/turn/progress.js:51-76、208-235、326-346、467-520、570-587 | 核心一致（映射清单是子集，非全量） |
| 现状数字：752/752 turn/start；356,511 输出串 0 泄漏；p50 1578/p90 6775/98.8% degraded；121 轮（119+2）；7/7、16/16、15/15；262→0、139→0、270/270、99.9→33.3、45.869s→41s | L64、L91、L98、L112 | docs/review/m6-2-real-session-replay.md:7、10、139-145、180、228-232；m6-3-progress-real.md:47、53-55、58、91-93、103；m6-4b-vis-guards.md:40-44 | 数字与来源一致；注意 m6-4b 为 M6-4 返工后的 349/762 快照；L146 的 2.66/5.35 归属见 F-21 |

### 4.2 事实不一致清单（含工作树新增改动核对）

| ID | 严重度 | 方案行号 | 方案说法 | 源码/工作树事实（证据） | 影响与建议修法 |
|---|---|---|---|---|---|
| F-01 | **Blocker** | L299-308、L339-346、L362-363 | §6.1 列“改动（本轮实现）”；附录“本轮实现与验证结果（完成后回填）（见后续更新）” | 附录为空；§6.4 明确“实施后执行；未发生的不写成结果”；实际工作树新增 addressee/voiceprint 等，但存在 F-06/F-07/F-08 等未落地项 | 交付物缺验证结果，不能按“已完成”验收。lead 必须回填实际测试命令/计数/负控/构建 39 文件一致性，或把未实现项明确标为未实现并移出“本轮实现”；不可保留占位 |
| F-02 | **Blocker（严格口径）** | L98、L310、L355-360 | H-4“属产品口径问题…必须先定口径”；pending-turn“须另定 turn 级合并语义”；多页/T 线/真实环境/权重许可多为“后续/另核/再决定” | 方案没有为 H-4 选默认，也没有把 pending-turn 的“不合并”写成已接受的默认；T 线默认关闭但 O4 只给 ack；多页当前明确单活跃 epoch（say.js:63-65）但方案写“留待后续”；权重许可未定 | 违反用户“不要向我提问/不留待定项”。修法：H-4 立即给出明确默认（例如本轮保持整篇朗读不变更并给上限开关的默认值/回滚，或明确采用 N 字上限并说明取舍）；pending-turn 明确“本轮不合并、重复首段按去重/幂等处理，合并另立需求”；多页明确“单活跃页签为当前默认，其余 stale 丢弃”作为已接受约束；T 线/真实环境写成“默认关闭+O4 降级/未实测，不作为已交付能力”并给验收门槛；权重许可写成“本轮不引入权重，provider 由部署方另行提供，默认关闭” |
| F-03 | **High** | L278、L283、L285 | ① smart-turn README 链接 `https://raw.githubusercontent.com/pipecat-ai/smart-turn/README.md`；② Le 2019 = `https://aclanthology.org/D19-1542/`；③ Jovanovic 2004 = `https://aclanthology.org/W04-2109/`；④“上述链接均在调研报告对应表格中标注了…” | 实测：① 无分支 URL fetch 失败，`/main/README.md` 200（调研报告 L126/L368 用 `/main/`）；② D19-1542 打开是 *Transfer Fine-Tuning: A BERT Case Study*，正确为报告 L121 的 `https://aclanthology.org/D19-1199/`（*Who Is Speaking to Whom?*）；③ W04-2109 打开是 *A Corpus-based Lexical Resource of German Idioms*，正确为报告 L123 的 `https://aclanthology.org/W04-2317/`（*Towards Automatic Addressee Identification in Multi-party Dialogues*）；④ 上述三个方案 URL 不在两份调研报告表格中，“均在”不成立 | 引用错误论文/不可达链接，违反可核查来源要求。修法：替换为正确 URL，并逐条标注核实级别（引用调研报告对应行）；删除“均在调研报告表格”绝对表述；建议在 §5.1 增加“核实级别”列 |
| F-04 | **High** | L199、L212、L226、L260 | 首版融合默认 fail-open：uncertain/不可用→defaultTarget='her'；“宁可回应，不漏阿澈”；配置默认 speaker.enabled=false、无 provider 时回退 her | 调研报告明确相反：speaker 报告 L10“误报比漏报更贵…无人声/非明确场景应 precision-first”；L174-177 主动插话需“残响非播放+VAD+阿澈声纹高分+至少一个文本/连续性证据”，低置信只 UI 提示/短确认；L187-216 伪代码“user_match low 且 wake false→不回应”“playback 且非显式→echo gate”。当前实现默认无 provider、speaker 关闭，语义模型 200ms 预算易超时→回退 her，实际上侧聊/旁人对白很可能被回应 | 设计取舍与引用证据冲突且未解释。修法：二选一并写明：(a) 默认改为 precision-first（无唤醒/无高置信声纹/无明确上下文→不回应或只做 UI 短确认）；或 (b) 明确选择 recall-first 的产品理由、代价（误回应/隐私）与可调开关，并把 fail-open 仅作为可配置选项；补“误报 vs 漏报”代价表与默认值依据 |
| F-05 | **High** | L44、L146、L354 | “seq 顺序零等待 ack（2–36ms 实测）”；“实测 HTTP ack 中位 2.66ms/p95 5.35ms（M6-1c）”；“保持 seq 顺序零等待” | say.js:721-726 在 gate/classifier/admission 之前 `await addresseeJudge(...)`；addressee.js:246-259 语义模型 budget 默认 200ms，超时才回退；index.js:5303-5311 构造 judge；config.js:44-48 默认 enabled/semanticEnabled 均为 true；HTTP 路由 index.js:4703-4714 await say 后 4760 才返回。M6 的 2.66/5.35ms 是加 addressee 之前的基线（且来自 m6-1b，不是 m6-1c） | 默认配置下非规则命中的通话句首包 ack 可被 addressee 语义等待最多 200ms（再加 gate 模型最多 250ms），S-11≤150ms 不成立；§6.5 的“保持 seq 顺序零等待”只解决了重排窗口，不解决模型阻塞。修法：给出 ack 预算（如 addressee 不阻塞首包：先返回临时 UI 状态/先 rule 快判，语义判定异步后再决定是否忽略/回应），或把 semanticEnabled 默认改为 false 并在启用时明确放宽 S-11；补 addressee 开启下的 ack 实测与测试 |
| F-06 | **High** | L193、L305、L322、L325 | `addressee.speaker.enabled` 默认 false“需配 provider 才能用”；“未启用/无 provider → unknown（不拦截）”；`probeTimeoutMs` 150“客户端 provider 等待上限” | addressee.js:125-127 与 209-211 使用 ownerScore 时未检查 `cfg.speaker.enabled`；client.js:642-656 只要 `window.__lysmorSpeaker.probe` 存在就调用，不读配置，且 timeout 固定 150ms（L651）；config.js:178-182 仅做数值校验，全仓 grep 无其它 `probeTimeoutMs` 消费者（除默认值与归一化） | 两个配置项是“死配置/文档不实”：默认 false 并不能阻止已注入 provider 的 ownerScore 参与判定；改 probeTimeoutMs 也不生效。修法：服务端 rule/fallback 及客户端调用都按 `speaker.enabled` 开关；把 probeTimeoutMs 注入客户端（或从配置/文档移除）；补“provider 存在 + enabled=false”与自定义超时测试 |
| F-07 | **High** | L35、L193、L205、L232-233 | L1 说话对象判定使用“是否正在播放”作为句级证据；客户端发送 `duringPlayback` | addressee.js:77-91 清洗并保留 `duringPlayback`，但 ruleAddressee（118-129）和 decideAddressee（193-213）从未读取它；唯一播放相关规则是 `echoRisk≥0.8`；client.js:740-746 确实发送 `duringPlayback: SPEECH.isAudible()`，服务端没有消费 | “播放/回声门”在 addressee 层没有实现，只是采集了字段；AEC 兜底只剩客户端 barge 与 VAD 0.09。修法：在规则/融合中明确使用 duringPlayback（如播放中无唤醒/高置信证据→other/暂不回应），或从方案信号表/接口中删除并说明只依赖 echoRisk；补相应测试 |
| F-08 | **High** | L249、L306 | §4.4“barge 路径…若 window.__lysmorSpeaker 在播放开始后的短窗口给出 ownerScore≤reject 且非唤醒词，则该帧不送入 barge”；§6.1“barge 帧可选调用 provider（若已给出 lastSpeaker 缓存…）；无 provider → 现状不变”列在“改动（本轮实现）” | client.js:642-656 的 provider 采集只在 sendFinal（L748）调用；barge 处理（L803-811、L4133-4144）直接 `o.barge.frame({voiced: rms>=...})`，无 provider/ownerScore 判断；全仓无 `lastSpeaker` 缓存 | 方案把未实现的 barge 说话人门写成“本轮实现”。修法：要么实现（注意逐帧 probe 的成本/节流/缓存），要么明确移到“后续可选/未实现”并从 §6.1 移除；同时删掉“lastSpeaker 缓存”这一不存在的接口 |
| F-09 | **High** | L57-59、L77、L105 | “commentary / reasoning / tool 参数与结果永远不入队”“commentary 不入写回”“收到 text-delta…按 streamSpeak+graceMs 等待；只有轮末仍无工具调用的流式文本才进入切句入队”“已播的保留在已播账本（已播即算）” | index.js:2091-2108 `pushSentences` 在 200ms grace 到点且当前无工具时即 `enqueueSentences`，是流式中途而非“轮末”；index.js:2201 收到 tool-call-delta 才 `markWorkTurn`，2142-2157 只清未播/停止已入队；2231-2232 记录已播；2461+ 轮末写回使用 spoken∪final（vis.js:391-407）。因此工具调用前已播的旁白（最终被 vis 归为 commentary）可被听到并进入写回；只有尚未播出的被 cut | 与“不外显”的绝对表述冲突，也影响用户对“commentary 不入写回”的信任。修法：如实写成“流式投机可能先播前段文本，工具调用到达后 cut 未播部分；已播计入已播账本”；若要求严格不外显，需在确认无工具前不启动 TTS（例如延后到 tool 窗口/轮末），或把 streamSpeak 默认关闭；补“text 先到 >200ms 再 tool-call”的测试与说明 |
| F-10 | **High** | L182 | “特殊：如果她刚问完问题，「好」可能是回答 → 交语义/上下文判断” | gate.js:130-136 R1 对归一化后整句白名单（含「好」）无条件返回 backchannel；classifyByRules（205-220）最先执行 R1；say.js:755-763 只传 text/digest/workPhase/toolRunning，没有 awaitingReply/最后 assistant；addressee.js 也不接收该上下文做 R1 例外。因此她刚问完问题，用户答「好」→ route=backchannel → admission none、无 ack、无 TTS | 方案宣称的特殊处理不存在，会漏掉对助手提问的肯定回答。修法：在 gate/say 增加 awaitingReply（或“最后一条是 assistant”）上下文，命中 R1 时交语义/模型判断；或在方案明确“不做此特殊处理，回答「好」仍会被当 backchannel”并评估体验；补测试 |
| F-11 | **Medium** | L44、L50、L301 | L44“新增 addressee 进入 say 管线（排序/去重之后、路由之前）”；L50/L301 说在“已排到顺序、开始分类之前” | say.js:716-753 的 addressee 在排序/stale/late 之后、`classifyUtterance`（755-763）之前；但 M6-1 同轮语义去重在路由之后（831-845），admission 的 utteranceId 幂等也在之后（863-866、admission.js:519-522）。所以不是“去重之后”，而是在去重之前 | 方案自相矛盾且影响边界：被忽略的重复句不会走同轮 duplicate。修法：统一改成“排序/stale 之后、gate/classifier 之前；先于同轮语义去重与 admission 幂等”；若希望去重优先，调整代码顺序并补测试 |
| F-12 | **Medium** | L50、L133、L155、L301 | “被忽略 utterance 也消耗 seq/t0”“仍消耗 seq/t0”；L133“seq<=last 旧序列…同 id→duplicate” | say.js:717 注释与 890-894 明确 ignored 不推进 `lastDeliveredT0`（仅 t0 pending 出队）；seq 由 processSeqEntryLocked 在返回后推进（539-540）成立；ignored 返回发生在 863-866 `admittedIds.add` 之前，因此同 utteranceId 重试/迟到重发不会命中 duplicate，而会走 seqStale 的 outOfOrder/ack late（812-815、687-697） | 边界行为与文档不符。修法：明确“ignored 消耗 seq，但不更新 t0 迟到基线、不记入 admittedIds”；或在 ignored 分支也记录 utteranceId（并考虑 t0 基线）以兑现“同 id→duplicate”；补测试 |
| F-13 | **Medium** | L143 | L2“cancelThenFollowup（清当前流式轮 + 用带进度摘要的文本 followup）” | say.js:849-861 传给 admission 的只有 `text`（无 message/摘要）；admission.js:280-283 `messageFrom` 只用 `p.message` 或 `p.text`；没有把 digest/进度摘要拼进 followup 的代码（admission.js 注释 L553 仅说调用方可给 message，say 未给） | 方案描述了未实现的机制。修法：实现带进度摘要的 message 组装并测试，或把方案改为“followup 原文文本”；若担心泄漏，明确摘要只含类别/步骤/时长 |
| F-14 | **Medium** | L96 | “产出 ≤60/32 字目标片、硬上限 60”；“spec 未闭合时有 overhang/degraded 标记”；“失败降级为整段入队（failed=true）” | splitter.js:16-19、77、268-271：首句目标 minFirst=8、硬上限 maxFirst=60；后续目标 8→16→32（rest=32），硬上限 maxRest=Math.round(32*1.5)=48，不是 60；未闭合 think 返回 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:true}`（splitter.js:551-556），不是 overhang/degraded；index.js:2388-2396 splitter 抛错时用 `stripForSpeech(text, tts.maxChars || 400)` 单片入队（超过 400 截断），没有 `failed=true` 字段（failed 只是局部变量） | 方案对 §2.5 机制描述三处不实。修法：改为“首句硬上限 60；后续目标 8/16/32、硬上限 48；未闭合 think→thinking:true、空 pieces；异常回退 stripForSpeech 至 tts.maxChars（默认 400）单片，不保证全文”；补相应边界测试 |
| F-15 | **Medium** | L125、L135、L136、L153-157 | R2“停/停下/停一下/别做了/不用了/不要了/取消/算了/stop…只在句首停词且无补语”；R3“任务实体/指代 + digest 关键词命中”；R4“第一人称陈述/记住 + 无实体无疑问”；“模型失败→默认 work L1” | gate.js:24 STOP_WORDS 还含 停手/停住/取消掉；R2 是归一化整句精确命中（允许剥 0–2 个句末语气词，138-155），不是“句首停词”；R3 强实体（这个/那个/刚才/上面/继续/改成/换成/别/以后）≥1 个 digest 命中，弱实体（用/把/看/删/存）需 ≥2（47-48、164-171）；R4 还排除号召句（EXHORT_MARKERS）并要求陈述谓词/了/过（174-193）；classifier.js:18、287-298 fallback 用可配 `defaultRoute`，只有缺 classifier 路径才是 work/L1（classifyUtterance 400） | 规则描述过于概括/个别错误，易让实现/测试按错口径。修法：按 gate.js 精确列出 R2 词表与整句规则、R3 强弱实体阈值、R4 排除项；classifier 改为“按 defaultRoute（默认 work）；缺 classifier→work/L1”；补边界用例 |
| F-16 | **Medium** | L303-304 | `createProfile`/`scoreEmbedding`；`createAddresseeJudge({ callModel: addresseeCallModel, config: ..., contextProvider })` | voiceprint.js 没有 `createProfile` 导出，注册函数是 `enrollVoice`（voiceprint.js:68）；createAddresseeJudge 只接受 `callModel/config/now`（addressee.js:216-228），没有 `contextProvider` 选项；实际 index 用 `addresseeJudgeRaw` + 闭包 `buildAddresseeContext` 包装（index.js:5283-5311），模型函数是 `routeCallModel` 而非 `addresseeCallModel` | 方案列出的 API 名称/接线方式不存在。修法：改为 `enrollVoice`、说明 index 闭包包装上下文；若需要 `contextProvider` 选项则先实现再写 |
| F-17 | **Medium/Low** | L67、L106、L98 | “文本 > maxFinalChars（默认 20000 UTF-16，可配）”；L106“可调 maxFinalChars”；L98 又说“maxFinalChars 尚未接 config” | vis.js:186-191、258-262 仅支持调用方传 options.maxFinalChars；index.js:2477-2480、2585 调用 classifyTurnSpeech 不传 maxFinalChars，config.js 无该配置项；实际不可通过配置调整 | 自相矛盾。修法：改成“vis 函数选项可传；config 未接，默认常量 20000”，或把它接入 config 并给范围/默认/测试 |
| F-18 | **Medium/Low（来源表述）** | L193、L195、L278、L281-282、L285 | Smart Turn“本地/ONNX”；“pyannote.audio（gated/CC-BY-4.0…）”；“Snowboy 已停服（调研核实）”；“VAP 等…均未在本机复现/未核实示例” | 调研报告 full-duplex L121-126 只写 Smart Turn 本地 CPU/int8/fp32，未提 ONNX；本次 fetch `/main/README.md` 正文也无 ONNX 字样；speaker 报告 L44/L46：community-1 模型卡 CC-BY-4.0/gated，pyannote-audio 库是 MIT；Snowboy 报告 L101 是 README 计划 2020-12-31 关闭、仓库仍 archived:false；VAP 报告 L136-141/L387-390 标 A（已开），不是未核实；86%/100% 是厂商博客自报 B“未复现”（full-duplex L133/L362） | 把“未复现”写成“未核实”，把未见于来源的 ONNX/许可混称写成事实。修法：删除 ONNX 或标未核实；拆开 pyannote 库/模型许可；VAP 改为“已核实来源、未本机复现”；Snowboy 写“官方计划停止维护/服务，仓库仅社区支持”；86/100 写“厂商自报、未复现” |
| F-19 | **Medium** | L35、L250 | “other 的 utterance 不回应、不进对话流、不进 W 上下文、不写记忆”；§4.4 只在 say 内拦截 | index.js:4570-4574（/voice/asr final 后）与 4699-4702（/voice/say 内、addressee 判定前）都无条件 `prefetchContext(sid, text)`；prefetchContext（856-888）调用 assembler.prefetch，最终走 memory recall（835-844）并写 prefetchCache。hash-key 使旁白通常不会匹配 W 后续 partialText，故不直接注入 W，但仍用旁人对白发起记忆召回/缓存（侧信道与成本），方案未披露 | 与“other 不进 W 上下文/不写记忆”的绝对承诺不完全一致（不写记忆但读召回）。修法：把 prefetch 移到 addressee 判定之后（/voice/asr 无证据可延后到 /voice/say），或对 inCall+other 跳过；至少在方案披露该边界并说明缓存不匹配 |
| F-20 | **Low** | L209、L256、L259、L303、L305 | “≥matchThreshold → 标记 owner-voiceprint”；“wakeWord=null”；“否则 her（defaultTarget）”；wakeWords“限长”；voiceprint 默认常量 | addressee.js 输出无 owner-voiceprint 标记；client 归一化 wakeWord=false（不是 null）；fallback 灰区/unknown 用 defaultTarget（可 other），且 owner≥match→her；config wakeWords 实际最多 16 项、每项 ≤32 字符（config.js:192-193、265-273）；voiceprint VOICEPRINT_DEFAULTS 含 minSamples=2（voiceprint.js:7-11）方案未列 | 低风险口径不一致；建议按实现改正这些细节，避免后续按错字段/默认值写测试 |
| F-21 | **Low** | L146、L70-71、L278 | “2.66ms/p95 5.35ms（M6-1c）”；vis 输出字段；Pipecat Smart Turn v3 | 2.66/5.35 在 m6-1b-order.md:80、117（m6-1c 仅 3 轮 36.02/5.47 等，L23/L117）；vis 实际返回还含 `remembered` 数组（vis.js:537-546）；报告称 Smart Turn v3.2（README 标题）；safeDefault 仍保留 spoken 写回（vis.js:411-423），故“会话读取失败→不写回”在已有已播项时不成立 | 低风险引用/字段/版本精度问题；建议修正归属、补全输出字段、写 v3.2；失败兜底说明“不朗读 final，但已播项仍保留” |

## 5. 来源问题清单

### 5.1 本次 web_fetch 抽检结果

- **打开成功（HTTP 200）**：`https://aclanthology.org/D19-1199/`（Who Is Speaking to Whom?）、`https://aclanthology.org/W04-2317/`（Towards Automatic Addressee Identification…）、`https://aclanthology.org/D16-1231/`、`https://arxiv.org/abs/1808.02504`、`https://docs.livekit.io/agents/build/turns/`、`https://docs.livekit.io/agents/logic/turns/tuning/`、`https://docs.pipecat.ai/api-reference/server/utilities/turn-detection/smart-turn-overview.md`、`https://developers.openai.com/api/docs/guides/realtime-vad.md`、`https://developers.deepgram.com/docs/flux/state.md`、`https://developer.mozilla.org/en-US/docs/Web/API/MediaTrackConstraints/echoCancellation`、`https://raw.githubusercontent.com/pipecat-ai/smart-turn/main/README.md`
- **打开成功但内容与方案不符（错误链接）**：
  - `https://aclanthology.org/D19-1542/` → 200，标题 **Transfer Fine-Tuning: A BERT Case Study**（不是 Le 2019 addressee 论文）
  - `https://aclanthology.org/W04-2109/` → 200，标题 **A Corpus-based Lexical Resource of German Idioms**（不是 Jovanovic 2004 addressee 论文）
  - `https://raw.githubusercontent.com/pipecat-ai/smart-turn/README.md` → fetch 失败；无分支路径不可用，`/main/README.md` 200
- **本次超时未打开（12–15s 上限，不据此判错）**：WebRTC AEC3 googlesource、SpeechBrain docs、HF pyannote/embedding、openWakeWord README、Google Assistant support、AMI corpus、`smart-turn/README.md` 的 bare 路径（另测 main 成功）。这些在调研报告中多标 A/已开，本次仅未复核。
- 结论：抽检约 18 个 URL，其中 3 个是方案自身新增/抄错的问题（2 个错论文 + 1 个缺分支）；其余抽到 200 的方案链接与主题一致。

### 5.2 方案 §5.1 与两份调研报告的来源问题

| 方案行 | 问题 | 依据 | 修法 |
|---|---|---|---|
| L278 | smart-turn raw README 缺 `/main/`，不可达 | 本次 fetch 失败；报告 L126/L368 用 `/main/README.md` | 改为 `.../smart-turn/main/README.md` |
| L283 | Le 2019 链接 D19-1542 指向 BERT 论文；Jovanovic 2004 链接 W04-2109 指向德语习语资源 | 实测标题；报告 L121 正确 D19-1199、L123 正确 W04-2317 | 替换为 D19-1199 / W04-2317 |
| L285 | “上述链接均在调研报告对应表格中标注了…”不成立；且没有在方案内逐条标核实级别 | 上述 3 个 URL 不在报告表；报告有 A/B/C 或 已开/仅摘要/未核实 列，方案 §5.1 未带该列 | 删除绝对表述；§5.1 每行加“核实级别/报告行号”，或明确只引用报告对应条目 |
| L285 | 把 VAP 列为“未核实示例”、把 LiveKit adaptive 86%/100% 与“未核实”混写 | full-duplex 报告 L136-141/L387-390 标 VAP 来源 A（已开）；L133/L362 标 86/100 为厂商博客自报 B“未复现”，不是“未核实” | 改为“未在本机复现/厂商自报”，VAP 标“来源已核实、未本机复现”；不要把“未复现”写成“未核实” |
| L278 | Smart Turn“本地/ONNX”无来源支持 | 报告 L121-126 只写本地推理/量化；本次 fetch README 无 ONNX 字样 | 删除 ONNX，或标“未核实/待确认”；版本写 v3.2 |
| L193/L281 | “pyannote.audio（gated/CC-BY-4.0…）”把库与模型卡混称 | 报告 L46：pyannote-audio 库 MIT；L44：community-1 模型卡 CC-BY-4.0、gated | 分开写“库 MIT；community-1 模型卡 CC-BY-4.0/gated；本地需 HF token” |
| L195/L282 | “Snowboy 已停服（调研核实）”比报告更强 | 报告 L101：README 置顶公告计划 2020-12-31 关闭，GitHub archived:false、pushed 2021-10-13，仅社区支持 | 改为“官方计划停止服务/维护，仓库仅社区支持”；避免“已停服”确定断言 |
| L146 | 2.66/5.35ms 归给 M6-1c | m6-1b-order.md:80、117 给出中位 2.66/p95 5.35；m6-1c-order.md:23、117 是 3 轮 36.02/5.47 等 | 归属改为 M6-1b；若引 M6-1c 则引其实际数字 |
| L67/L106 | maxFinalChars“可配”与 L98“未接 config”矛盾 | vis 仅函数选项，index 未传、config 无项 | 统一写“函数选项可传，配置未接”或接入 config |
| L3/L271-272 | 来源报告计数正确（50 条/407 行、约 266 行），未发现问题 | 实际报告 407 行、266 行，50 条表 | 无需改 |

### 5.3 “未核实内容被写成确定事实”专项

- **未发现**方案把具体 EER/性能数字（如 0.52%、5.2%、86%/100%）当作本机可达结果；方案 L283 明确“不把论文 EER 当作本机可达指标”，L281 写“权重/许可另核”，L191/L356 明确“浏览器 AEC 对 WebAudio 本地播放不保证、必须实测”，这些是正确做法。
- **需要修正的确定性表述**：Smart Turn 的“ONNX”（无来源）；pyannote 库/模型许可混称；“Snowboy 已停服”；L285 把“未复现”写成“未核实”及 VAP 归类；L285 声称链接均在报告表中。上述见 §5.2 与 F-18。

## 6. 计划/未发生 vs 已得到结果

| 方案位置 | 性质 | 审计判断 |
|---|---|---|
| L266、L339-346 §6.4 | 明确写“验证计划（未发生，只列计划，不写成结果）”“实施后执行；未发生的不写成结果” | **做法正确**：明确是计划；但计划中的“基线 848 tests/847 pass/1 skip”是加新测试前的基线，回填时应写本轮实际总数/通过数/跳过数 |
| L362-363 附录 | 占位“完成后回填/见后续更新” | **未完成**：必须由 lead 回填实际结果（测试、负控、构建/39 文件零漂移、harness/真 HTTP、客户端 VM、未做的真实环境项）；不能以占位交付（F-01） |
| L299-308 §6.1 | 标题“改动（本轮实现）” | 与工作树部分相符，但含 F-06/F-07/F-08/F-16 等未实现/不准确项；回填时应逐项标“已实现/未实现/部分实现”及证据 |
| L98、L310、L357-360 | 待定/后续表述 | H-4、pending-turn 是未定决策（F-02）；T 线/真实宿主/真实环境/多页/权重许可是限制或后续，但方案应给明确默认/非目标/验收门槛，不能留给用户决定 |
| L44、L146、L354 | 现状数字/性能声明 | M6 数字有报告来源（见 §4.1）；但 L146 的 2.66/5.35 归属错误，且这些数字不适用于 addressee 启用后的默认路径（F-05） |

## 7. 必改项（blocker / high）

1. **[Blocker] 回填附录（F-01）**：把 §6.4 计划变成实际结果；至少包括新测试/全量测试命令与计数、负控（方案 L345 的 a-d 是否真红）、`node build.mjs` 后 src↔lib 39 文件零漂移、harness 真 HTTP 与客户端 VM 结果、未做的真实环境项清单。若某项未实现，明确标“未实现”并移出 §6.1“本轮实现”。
2. **[Blocker，严格口径] 清除待定项（F-02）**：H-4 给明确默认与回滚；pending-turn 合并明确“不合并”的默认及重复处理；多页/T 线/权重许可/真实环境写成明确非目标、默认、降级与验收条件，不再出现“必须先定口径/须另定/留待后续”作为未决事项。
3. **[High] 修正来源（F-03/F-18）**：替换 D19-1199、W04-2317、smart-turn `/main/README.md`；删除“均在报告表格”绝对表述；给每条来源核实级别；修正 VAP/86%/ONNX/pyannote/Snowboy 的表述（见 §5.2）。
4. **[High] 重做 addressee 默认取舍（F-04）**：与调研的 precision-first 对齐，或明确论证 fail-open 的产品理由与代价；默认 `speaker.enabled=false` + 无 provider 时不应把侧聊默认当 her 回应；至少给“低置信只 UI/短确认”的降级路径。
5. **[High] 解决 ack 延迟（F-05）**：明确 addressee 语义模型对首包 ack 的 200ms 阻塞，给出不阻塞首包的设计（先快判/异步/临时 UI）或把 semanticEnabled 默认关闭并更新 S-11 与实测；§3.2 步骤 9 和 §6.5 不得再宣称零等待而不计此延迟。
6. **[High] 落实或删除配置/信号/门控声明（F-06/F-07/F-08）**：`speaker.enabled` 与 `probeTimeoutMs` 必须被消费并测试；`duringPlayback` 必须在规则/融合中生效或从信号表删除；barge 的 provider 门要么实现并测试，要么明确移出“本轮实现”。
7. **[High] 修正“不外显/回答边界”（F-09/F-10）**：如实写流式投机可先播 pre-tool 文本并已播即写回，或严格门控到确认无工具后才 TTS；实现“她刚问完问题，回答「好」”的语义判断或改掉该声明。
8. **[Medium 必改] 修正机制细节（F-11~F-17、F-19）**：addressee 插入顺序、ignored 的 t0/重复语义、L2 followup 摘要、splitter 上限/回退/thinking、gate R2/R3/R4 与 classifier defaultRoute、createProfile/contextProvider 名称、maxFinalChars 可配表述、prefetch 在判定前触发的侧信道；建议同步修源码或改方案，并补对应测试。

## 8. 可选改进（low / 建议）

- L3 假设句可拆为一句假设 + 约束清单，减少“依据的假设”一长句的阅读负担（形式已满足）。
- L70 vis 输出补上 `remembered` 数组；L71 失败兜底说明“已播项仍保留”。
- L305 补 wakeWords 上限 16 项/32 字符；L303 补 voiceprint `minSamples=2` 等默认。
- L209 删除“owner-voiceprint”标记或实现该标记；L256 把 wakeWord 写成 false；L259 按 defaultTarget/ownerScore 分段写准确。
- L278 版本写 Smart Turn v3.2；L146 归属改 M6-1b；L44 的“2–36ms”补测量条件（加 addressee 前）。
- §5.1 增加“核实级别”列（A/已开、B/自报、C/仅摘要、未核实），避免读者把厂商自报当本机结果。
- 针对 F-04/F-05/F-07/F-08/F-10 补独立探针/负控：provider 存在但 speaker.enabled=false、duringPlayback=true 且非唤醒、barge 期间旁人说 ownerScore 低、她刚问完问题用户答「好」、addressee 模型延迟 200ms 时 ack 时延。

## 9. 审计证据索引（便于复核）

- 方案：`docs/research/2026-12-18-full-duplex-interjection-solution.md`（L1-363；本报告引用行号均为当前文件）
- 调研：full-duplex L4-6、L121-141、L161-191、L352-407；speaker L4、L8-12、L42-57、L74-79、L99-103、L121-129、L172-216、L261-266
- 源码：`dsh-plugin/lysmor-companion/src/turn/gate.js`、`classifier.js`、`say.js`、`addressee.js`、`admission.js`、`vis.js`、`progress.js`、`speech/splitter.js`、`speech/voiceprint.js`、`src/index.js`、`src/config.js`、`src/client.js`、`src/barge.js`、`src/single-brain.js`（行号见各表）
- M6 报告：`docs/review/m6-1-order.md`、`m6-1b-order.md`、`m6-1c-order.md`、`m6-2-real-session-replay.md`、`m6-3-progress-real.md`、`m6-4-vis-guards.md`、`m6-4b-vis-guards.md`
- 本次只读验证：3 个新测试文件 43/43 pass；web_fetch 约 18 个 URL（结果见 §5.1）；未改其它文件、未提交 git。
