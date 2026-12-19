# M2-4b 复审：服务端朗读接线返工（H-1/H-2/H-3/M-1/L-2）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m2-4b（独立于实现者）
- 日期：2026-12-17（Asia/Shanghai）
- 审查对象：`dsh-plugin/lysmor-companion/src/index.js`（最终 3726 行，sha256 `A0B5FF72…`）、`tests/speech-wiring.test.mjs`（28 例，sha256 `D35961D1…`）
- 基线：上轮报告 [`docs/review/m2-4-speech.md`](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-4-speech.md>)；旧实现/旧测试快照取自 `.out/rev-m2-4/mut/`（旧 index sha `637AD56D…`，旧 speech-wiring sha `C6FF987D…`）
- 工件：`.out/rev-m2-4b/probe.mjs`、`.out/rev-m2-4b/probe-results.json`、`.out/rev-m2-4b/mutate.mjs`、`.out/rev-m2-4b/mutation-results.json`、`.out/rev-m2-4b/sha-table.txt`、`.out/rev-m2-4b/focused-11.txt`、`.out/rev-m2-4b/full-tests-final.txt`
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；未提交 git。变异在隔离副本 `.out/rev-m2-4b/mut/` 执行并逐字节恢复；工作树 `src/index.js` 前后 sha 均为 `A0B5FF72…`。

## 0. 结论

**pass（附 1 条新发现 low 与 1 条写回口径观察，均非阻塞；若主控把「写回文本本身必须去 Markdown/think」列为硬验收，则需按观察 O-1 另裁）**。

上轮 H-1、H-2、H-3、M-1 全部关闭，L-2 关闭；两组指定变异均真红并恢复；最终源码上指定 11 文件 143/143 通过、全量 415 tests / 414 pass / 1 skip / 0 fail，src↔lib 27 文件逐文件 sha 完全一致。

审查期间主控修了一处回归（`speak-mode off` 原无条件 `cutSpeech` 插入空 cut 项，导致 `voice-runtime.test.mjs:157` 拿到无 text 项）：首次聚焦跑确实复现 1 失败（`undefined == '我在呀'`）；主控改为仅确有在途/已入队朗读时才 cut 后，最终 sha `A0B5FF72…` 上 voice-runtime 单跑 2/2、聚焦 143/143、全量 415/414/1 skip 全绿。该修复已纳入本报告验证：有朗读（已入队）时 G4 仍立即 cut；仅 pending、尚未入队时只清流不插 cut，且后续 chunk/end 不再入队。

## 1. 基线与测试

### 1.1 测试结果（最终 sha `A0B5FF72…`）

| 命令 | 结果 |
|---|---|
| `node --test tests/speech-wiring.test.mjs tests/voice-stream.test.mjs tests/voice-runtime.test.mjs tests/voice-client.test.mjs tests/playback-client.test.mjs tests/runtime-apply.test.mjs tests/say-wiring.test.mjs tests/progress.test.mjs tests/events.test.mjs tests/events-sse.test.mjs tests/config.test.mjs` | **tests 143 / pass 143 / fail 0 / skipped 0**，exit 0（6.57s） |
| `node --test tests/` | **tests 415 / pass 414 / fail 0 / skipped 1**，exit 0（35.67s）；唯一 skip：`集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR（CI 上没有真实会话日志）` |

过程记录（并发修改如实记录）：开工时 `src/index.js`/`lib/index.js` sha 为 `6BB23834…`；首次聚焦跑在旧构建上失败 1 例 `voice-runtime.test.mjs:78`（`undefined == '我在呀'`）；主控 18:17:52 修复并重建 lib 后，最终 hash 变为 `A0B5FF72…`（src/lib 同 sha），上述最终两轮均为修复后复跑结果。

### 1.2 文件 sha256（最终）

| 文件 | sha256 |
|---|---|
| `src/index.js` / `lib/index.js` | `A0B5FF7252BD5920626BA5642D694E21B20FB57E635E2155C81F4782D59433B3`（同一） |
| `src/config.js` / `lib/config.js` | `5933D4445A72F090D2EA90C30A1E41774DAC555A5BB7771628A5BC16CE783DF2`（同一） |
| `src/voice.js` / `lib/voice.js` | `D7997B4E90754E5D1E10896250850F7F44D5CA81EC67F0A64FF6F86690EBE861`（同一） |
| `src/turn/vis.js` | `92C46B48FCBA23BEB969697C16D4CFCDE37515D67A51CD26CFCEBA8B3E1C66226` |
| `src/speech/splitter.js` | `2DDD147F15BC4A23DCE15927D6FE8A505222B10C93E835FF8002F213784F7065` |
| `src/turn/progress.js` | `086C9D8C4D44B29C4CA469E348C443C6430CD89FB99BFA0459F4F66F94890039` |
| `src/shared/events.js` / `lib/shared/events.js` | `E5078BE1B56915F4B689282A2FAD11265852421FB636BA52EE9DD6D591C469A6`（同一） |
| `tests/speech-wiring.test.mjs` | `D35961D15FCE33651F032898768130554DB5BD08B9198D810AF9BD4F59CA38C9` |
| `tests/voice-runtime.test.mjs` | `934C264DB75C9B51694286058A7E85C244C82C7E33A15D31B60B3067EAA1E9D4` |

### 1.3 src↔lib 逐文件核对

最终递归比对 `src/` 27 个文件与 `lib/`：**27/27 MATCH，0 DRIFT，0 MISSING_LIB，0 EXTRA_LIB**。逐文件 sha256（src 与 lib 完全相同，下表列同一值）：

| 相对路径 | sha256（src = lib） |
|---|---|
| `barge.js` | `230017302046fe580ab8ed37e3572d97da84de80fd36d617002638fdb4e82af0` |
| `bridge.js` | `60a8be8a23d247323816ee036b1f229fafb37419ee275f6442127c7c185f4082` |
| `client.js` | `d8e81fd0890d59ce41f1d9fe74cb570c37f96643f74efaf2ed42b150a432f01f` |
| `config.js` | `5933d4445a72f090d2ea90c30a1e41774dac555a5bb7771628a5bc16ce783df2` |
| `credentials.js` | `86352c3addfe33a4911e9928bc26e67f5462910ec2e7f8b4ab03a4be9bc0512f` |
| `cue.js` | `622d1cb9c099b65e3fc96524b9f22a22e27c7eaac08fbf31ac7b1527bdb3ec7f` |
| `index.js` | `a0b5ff7252bd5920626ba5642d694e21b20fb57e635e2155c81f4782d59433b3` |
| `life.js` | `1d778c4485560e95bb846387311b05be7ad1d02879b19c7f82b61502cf2e7b0f` |
| `live2d.js` | `ea6480f8b0b6cb2421c8198fac2943ec74cd49bed0c502e6b4fdb467b8219c04` |
| `media.js` | `c2d5ce8dc4484dbb28021054a0dd9fe5624ee056b161c292e6635f1d73d4d2e2` |
| `memory.js` | `4226502f0e1733826592ed6a704b4a3e6cd66045e888447df9d06b7b586e1df8` |
| `outbox.js` | `83285690e12508be2c2f7efdd09f7f297fb42e900ecb8ce6fbc940e70f9d68df` |
| `persona.js` | `cdb291fd151685b7605bb4e4e5ae4cdc282d948ef7c21b388027b5f20b01c5f1` |
| `resilience.js` | `386405df26c82b7900f73702e7d4ec237100f16f44c2ca1f66bfa134710470bc` |
| `section.js` | `f689f049ff287306114f40f2a1ba6cafa758ea402b85cf33e4e50820c32ff826` |
| `shared/events.js` | `e5078be1b56915f4b689282a2fad11265852421fb636ba52ee9dd6d591c469a6` |
| `single-brain.js` | `0b6de3f2616373d78db3aa74e0e42ed80bc72d9a20cca39c32e3791260558196` |
| `snapshot.js` | `5a2aa71072f7623ecccc69a4165f1bd95bf2f6aa23775e2640313723290092c4` |
| `speech/splitter.js` | `2ddd147f15bc4a23dce15927d6fe8a505222b10c93e835ff8002f213784f7065` |
| `sys/metrics.js` | `c4e483eb8ef9a74cfd076d07713ffcd4beea2619e1572ebafdc5719c3cce9e5e` |
| `timefmt.js` | `aee1d503aa2b5ce3bcc675a0a93e029477aa1401063cd4b1cc2882db863ba1c4` |
| `turn/admission.js` | `6e4562c22f9c688d8413ff961d83220ed66b11cb2b41bc1c21f6f47ed196df69` |
| `turn/gate.js` | `f4dac36373b04ed264c5f75af9ffbcf9ac3ea1078ad6d81c408594ed6635477d` |
| `turn/progress.js` | `086c9d8c4d44b29c4ca469e348c443c6430cd89fb99bfa0459f4f66f94890039` |
| `turn/say.js` | `791aae04dbddad2e2c4993c9f2be63638c4078dc4388427f868280ed3dca2f07` |
| `turn/vis.js` | `92c46b48fcba23beb969697c16d4cfcde37515d67a51cd26cfeba8b3e1c66226` |
| `voice.js` | `d7997b4e90754e5d1e10896250850f7f44d5ca81ec67f0a64ff6f86690ebe861` |

### 1.4 既有断言改动审计

对比返工前测试快照 `.out/rev-m2-4/mut/tests/` 与当前 `tests/`：**只有 `tests/speech-wiring.test.mjs` 变化**，其余测试文件 sha 全部相同。该文件 old sha `C6FF987D…` → new `D35961D1…`，diff 内容仅：
1. 既有断言改动 **2 处**（L486/L493 附近），仅为适配 `spokenByTurn` 由单槽对象改为按轮 Map：`s.seam.spokenByTurn.get(s.sid).items...` → `s.seam.spokenByTurn.get(s.sid).get('6').items...`（`entry` 取条目与重复回报长度两处），无其它既有断言删改/放松。
2. 文件末尾新增第 7 节 **8 个回归用例**（H-1 1 例、H-2 Markdown/think 2 例、H-3 G2/G4/G5 3 例、M-1 1 例、L-2 1 例），总例数 20 → 28。

## 2. 独立探针结果

脚本 `.out/rev-m2-4b/probe.mjs`（审查者自写，每场景经 `makeFakeCtx` 真 `apply(src/index.js)`，真实路由/监听/定时器；子进程启动即设 `LYSMOR_COMPANION_DIR=<mkdtemp>` 并用独立 config.json/session-state.json，结束后删临时目录；未触碰真实配置/会话目录）。共 **108 项断言 / 107 通过 / 1 失败**；唯一失败是审查者额外加的边界探索项 `edge-cut-commentary-equals-final`（见 §5 新发现 L-4），所有指定验收场景 107/107 通过。

| 分组 | pass | fail | 说明 |
|---|---|---|---|
| config | 7 | 0 | DEFAULTS、loadConfig 合并、normalizeConfig 夹取/fixes、resolveVoice 默认与透传 |
| H-1 | 11 | 0 | 两 attempt 流式、sentenceId 唯一递增、queuedBySession 不覆盖、partial commentary + final 写回 |
| H-2 Markdown | 8 | 0 | 流式+轮末仅 1 次入队、事件/SSE 计数、无正文泄漏、写回仅一份 |
| H-2 think | 8 | 0 | 同上，队列/事件无「秘密推理过程」 |
| H-2 played-Markdown | 3 | 0 | 客户端回报整句后轮末不重念，写回仅一份 |
| H-2 played-think | 3 | 0 | 同上 |
| H-2 plain | 2 | 0 | 普通纯文本仍不重念（2 句），写回=final |
| H-3 G2 | 5 | 0 | grace 内切 video：立即 cut、清流、过窗口无 text/事件 |
| H-3 G4-after-queued | 6 | 0 | 已入队后 speak-mode off：cut、清流、后续 chunk/end 不再入队 |
| H-3 G4-pending-only | 5 | 0 | 仅 pending 未入队时 off：清定时器、不插空 cut、后续不再入队 |
| H-3 G5 | 4 | 0 | 旧 attempt 被新 start 覆盖后旧轮不入队；新 attempt 正常入队 s-34-1 |
| M-1 | 9 | 0 | turn21/turn22 账本互不覆盖；写回只清对应 turn；两轮记录不互改 |
| L-2 | 6 | 0 | 非语音 off 轮末仍发 work/final {turn,chars}，无正文、不入队、SSE 信封完整 |
| reg-played | 17 | 0 | /voice/played 全路由/夹取/快照/不改队列/零事件；入队≠已播；partial 写回 |
| reg-sse | 12 | 0 | speech/queued、speech/cut、work/final 信封字段与 payload 白名单、无正文/工具名 |
| edge-cut-commentary-equals-final | 1 | 1 | 额外边界探索：见 §5 L-4 |

### 2.1 各关闭项关键实测值

- **H-1**：commentary 入队 `s-5-1`（`我先看看这段代码。`），`tool-call-delta` 后队列 cut 项 1 条、`speech/cut` payload `{lane:'work',sentenceId:'s-5-1',offsetChars:0}`；新 attempt final 入队 `s-5-2`（`最终版本已经写完了。`，turn=5）；`queuedBySession` 键为 `['s-5-1','s-5-2']` 且文本分别为 commentary/final（未被覆盖）；两次 `speech/queued` id 唯一（`sp-1`、`sp-3`，chars 9/10）。先回报 commentary partial 4、再回报 final 整句：账本 `[s-5-1 commentary offset=4, s-5-2 final offset=10]`；写回 `assistant = "我先看看\n最终版本已经写完了。"`，不含 commentary 整句。
- **H-2 Markdown**：流式入队 1 条 `s-10-1: 记得带伞 ，外面下雨了。`；轮末后仍仅 1 条，`speech/queued` 事件 1 条，`work/final` payload `{turn:10,chars:15}`（无 text/content）；SSE 帧无正文。写回实际为 `**记得带伞**，外面下雨了。`（仅 1 份，见 O-1）。
- **H-2 think**：流式入队 1 条 `s-11-1: 正式回答在这里，记得喝水。`；轮末后仍仅 1 条，`speech/queued` 事件 1 条，事件 JSON 不含「秘密推理过程」；SSE 无正文。写回实际为 `<think>秘密推理过程</think>正式回答在这里，记得喝水。`（仅 1 份，见 O-1）。先回报整句已播的变体写回仍仅一份 raw final（sanitized played 被 final 覆盖去重，无 sanitized+raw 双份）。普通纯文本轮 `第一句话够长了吧。第二句也够长了吧。` 仍为 2 句不重念，写回=raw final。
- **H-3 G2**：grace=80ms，chunk 后立即 `session-mode video`：200、队列 cut 项 1 条、`streamSpeech.has(sid)=false`；等 180ms 后 queue text=[]、`speech/queued`=0。
- **H-3 G4**：grace=30ms，首句已入队 `s-21-1` 后 `speak-mode off`：200 `voiceSpeak:false`、`streamSpeech.has=false`、cut 项 1 条；后续 chunk 等 70ms + end：queue text=[]、`speech/queued` 仍=1。主控新修条件路径：仅 pending（grace=80ms，尚未入队）时 off：清流、不插 cut（无朗读可切）、等 150ms 无 text、后续 chunk/end 零入队、`speech/queued`=0。
- **H-3 G5**：grace=80ms，旧 `r3a` turn33 在 grace 内被 `r3b` turn34 start 覆盖：等 120ms 旧轮不入队、`speech/queued`=0；`streamSpeech.get(sid).attemptId='r3b'`；新 attempt chunk 等 130ms 后入队 `[s-34-1, turn34]`，end 正常。
- **M-1**：turn21 旁白已 cut 且整句回报、turn22 在其写回前回报：`spokenByTurn.get(sid).get('21')` / `.get('22')` 各自保留自己的旁白文本。turn21 写回 `assistant="第一轮旁白说完了。\n第一轮最终答复。"`；写回后 `spokenByTurn` 仅剩 key `22`、`queuedBySession` 仅剩 `s-22-1`（无 turn21 条目）；turn22 写回 `"第二轮旁白说完了。\n第二轮最终答复。"`，turn21 outbox 记录未被改；两轮后 spoken/queued 均清空。
- **L-2**：未开 voice 模式的已绑定会话（mode=off）轮末发 `work/final` 1 条 payload `{turn:30,chars:12}`；payload 无 text/content 且事件 JSON 不含正文；`/voice/queue` 无 text、`speech/queued`=0；SSE 收到 `event: work/final` 帧，`id === lane+':'+seq`，`data` 为完整信封含 `v=1,seq,id,ts,session,lane,type,payload`。
- **回归 /voice/played**：GET→405、缺 session→400；未知句/offset=0/lane=talk 均不写 work 账本；负数→0、2e9→1e6、lane=weird→work、itemId 保留；响应顶层键仅 `ok,session,played`，快照含 `lane,sentenceId,offsetChars,ducked,updatedAt` 且无正文；调用前后事件数不变（无 `speech/cut`、零事件）、`/voice/queue` 前后逐字节相同。入队后 `spokenByTurn.has(sid)=false`；partial 4 生成 1 条账本 `{sentenceId:'s-6-1',text:raw,offsetChars:4}`，重复回报仍 1 条；写回 `assistant="今天下午\n今天下午三点开会，别忘了带材料。"`，完整 final 只出现 1 次。
- **回归 SSE**：真实 `/__lysmor-companion/voice/events` 抓取到 `speech/queued`、`speech/cut`、`work/final`；各帧 `event:` 与信封 type 一致、`id:` 与信封 id 一致、`id=lane:seq`、`v=1`、ts 数字、session/lane 正确；payload 键严格白名单：queued=`['chars','id','kind','lane','seq']`、cut=`['lane','offsetChars','sentenceId']`、final=`['chars','turn']`；原始帧不含助手正文/工具名 `read`。
- **配置默认**：`DEFAULTS.voice` graceMs=200/splitMinFirst=8/splitMaxFirst=60/splitRest=32/tts.concurrency=2；显式 graceMs=30 时 loadConfig 合并其余默认；normalizeConfig 夹取 `[-9→0,99.7→30,1→20,999→120,9.2→4]` 且 fixes 含 5 键、合法值零 fixes；resolveVoice({}) 默认与自定义透传均通过。

## 3. 变异负控（真做、恢复、记 sha）

在字节一致的隔离副本 `.out/rev-m2-4b/mut/`（复制 src/lib/tests/package.json，副本原 index sha=`A0B5FF72…`）执行：写入变异 → 跑 `node --test tests/speech-wiring.test.mjs` → 从原始 Buffer 写回 → 校验 sha。工作树 `src/index.js` 前后 sha 均 `A0B5FF7252BD5920626BA5642D694E21B20FB57E635E2155C81F4782D59433B3`（未动）；工件 `mutation-results.json`。

| 组 | 变异（副本 `src/index.js`） | 变异文件 sha256 | 结果（28 例） | 真红用例 | 恢复 |
|---|---|---|---|---|---|
| a | `start` 新 attempt 时 `newTurnSpeech(v,key,frame.turn,nextSentenceSeq(sid,frame.turn))` → 末参 `0`（sentenceSeq 重置回 0） | `F86CB09E924906FCFED628F08400863FC093E12340F145F7E6DF035343D8B8B2` | exit 1，**27 pass / 1 fail** | `H-1 工具轮两 attempt：...` | 写回后 sha=`A0B5FF72…` 一致 |
| b | `enqueueTurnFinalText` 中去掉 `addCount(info.text)`（不再把 queuedBySession 已入队文本计入 final 去重多重集，只剩已播账本） | `657FCFA5A93B69EC024B18C77084A36C1AD5BBF740D156A4AEF1026B1F93988F` | exit 1，**26 pass / 2 fail** | `H-2 Markdown 加粗 final：...`、`H-2 think 前缀 final：...` | 写回后 sha=`A0B5FF72…` 一致 |

两组均被对应新用例真杀死，无变异缺口；未改测试文件。

## 4. 关闭表

| 项 | 判定 | 证据 |
|---|---|---|
| **H-1** 跨 attempt sentenceId 唯一/账本不污染 | **关闭** | `nextSentenceSeq`（[index.js:709-726](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L709-L726>)）汇合 `sentenceSeqByTurn`+queued+spoken，`start` 用其初始化（[index.js:832-837](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L832-L837>)）；独立探针实测 `s-5-1`/`s-5-2` 唯一递增、queuedBySession 双条不覆盖、partial 4 + final 整句写回=`我先看看\n最终版本已经写完了。`；用例 #126 通过；变异 a 真红。 |
| **H-2** Markdown/think final 轮末重复入队 | **关闭** | `enqueueTurnFinalText`（[index.js:1004-1061](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1004-L1061>)）以该轮 queuedBySession 文本 + 整句已播做规范化多重集抵扣 final 切句；独立探针 Markdown/think 流式+轮末队列均仅 1 条、`speech/queued`=1、无 thinking 文案进入队列/事件/SSE、写回无重复；用例 #127/#128 通过；变异 b 真红。写回 raw 观察见 O-1。 |
| **H-3** 撤销/替换未清 pending 定时器与在途流 | **关闭** | `cancelSpeechStream`（[index.js:790-797](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L790-L797>)）清 timer/pending/当前 cur；`setVoiceMode` 非 voice、`start` 覆盖旧 cur、frame end、chunk/end 门禁失效均调用；`pushSentences` 定时器复核当前 cur + 门禁；`speak-mode off`（[index.js:3072-3079](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L3072-L3079>)）清流且仅在确有在途/已入队朗读时 cut。独立探针 G2/G4(已入队)/G4(仅 pending)/G5 全过；用例 #129-#131 通过；主控所述 voice-runtime 回归修复后聚焦 143/143、全量 415/414/1 skip。 |
| **M-1** spokenByTurn 单槽覆盖 / clearSpeechTurn 不分 turn | **关闭** | `spokenByTurn` 改为 `sid → Map(turnKey → {turn,items})`（[index.js:643-708](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L643-L708>)）；`/voice/played` 由 queuedBySession 的 `q.turn` 定位轮次（[index.js:2954-2976](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L2954-L2976>)）；`clearSpeechTurn` 按 turn 只删对应 ledger/seq/queue 条目（[index.js:1063-1077](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1063-L1077>)）。独立探针 turn21/turn22 交错全过；用例 #132 通过。 |
| **L-2** work/final 只在语音门禁内发布 | **关闭** | `turn-stopping` 先分类并在 `!v` 前发布 `work/final {turn,chars}`（[index.js:1088-1108](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1088-L1108>)），之后 `if (!v) return` 才阻断朗读；独立探针 mode=off 轮有 1 条 work/final、无正文、无入队、SSE 信封完整；用例 #133 通过；全量测试无既有事件断言因新增非语音 work/final 变红。 |
| 上轮已关闭项回归抽查（played 零事件/入队≠已播/partial 写回/SSE 信封/queued 无正文/配置默认） | **保持关闭** | 见 §2.1 reg-played/reg-sse/config 全部通过；`/voice/played` 前后事件数相等且无 speech/cut；入队后 spoken 无条目；partial 写回截断+完整 final；SSE 帧信封字段与 payload 白名单通过；配置默认与夹取通过。 |

## 5. 新问题 / 观察

### L-4（low，新引入的边界回归；非阻塞但建议修）H-2 去重把被 cut 的 commentary 计入「已入队」，同文 final 在非流式路径不再朗读

- **位置**：[`enqueueTurnFinalText`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L1028-L1036>) 把该 turn 的 `queuedBySession` 全部条目（含已被 `cut` 的 commentary）加入 `counts`；[`markWorkTurn`](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js#L798-L814>) cut 后并未把这些条目从 `queuedBySession` 移除（也不能移除：`/voice/played` 还需据此登记已播旁白）。
- **独立复现**（`edge-cut-commentary-equals-final`）：turn50 `start a1` → chunk `我先看看这段代码。然后` 超 grace 入队 `s-50-1` → `tool-call-delta` cut → `end a1`；随后 tool/result 后的 final 只在 session events 中到达（不是第二次流式 attempt），final 文本恰与 commentary 相同 `我先看看这段代码。`。实测 turn-stopping 后 `queueTexts=[]`、`speech/queued` 总数仍为 1（只有被 cut 的 `s-50-1`），final 未被入队/朗读；旧实现（只对已播账本去重）会补入 `s-50-2`。
- **影响**：违反 S-04「只念 tool 之后的 final」的一个边界形态；需同时满足「final 与 tool 前 commentary 逐字相同」且「final 未经流式入队（只在轮末事件出现）」两个条件，故定 low，不影响本轮主要关闭项。真实 DSH 常规路径 final 有流式 attempt 时由 stream end 直接入队，不受此分支影响。
- **建议**：final 去重多重集排除已被 cut 的 commentary（例如在 `markWorkTurn` 记录被 cut 的 sentenceId/工作轮旁白集合，或仅抵扣纯文本/未 cut 的已入队句），同时保留 H-1 所需的 queuedBySession 已播登记；补一条同文 final 回归。

### O-1（写回口径观察，非本轮新增；需主控确认是否硬验收）Markdown/think final 的 outbox 写回仍是 raw final

- **实测**：H-2 Markdown（无论是否先回报 sanitized 整句已播）outbox `assistant = "**记得带伞**，外面下雨了。"`；H-2 think outbox `assistant = "<think>秘密推理过程</think>正式回答在这里，记得喝水。"`。队列/已播账本/事件/SSE 都只含清理后的正文；写回只有一份（sanitized 已播项被 final 去重覆盖，无双份），但 raw Markdown 标记与 `<think>` 思考文本保留在写回记录中。
- **来源**：这是既有 `turn/vis.js` 分类器契约（文件头明确「不实现 `<think>` 剥离（属 speech/splitter 与朗读前处理）」），本轮返工未改；H-2 的缺陷定义是重复入队/朗读，已关闭。若主控的验收口径要求写回文本本身也去 Markdown/think（字面「去 Markdown/think 后的已播/最终」），当前实现不满足该附加口径，需要另行修改/裁决；本报告不把它当作 H-2 返工未关闭。

### 其它核对结论（无新问题）

- 按轮 Map 后 `/voice/played` 能经 `queuedBySession` 的 `q.turn` 正确定位 turn21/turn22 并写入各自账本，未出现找不到 turn；talk lane 不写 work 账本。
- 写回清理顺序：成功 append 后按 turn 清账本；S-05/no-final 分支提前清对应 turn；H-1 探针与 M-1 探针确认不会误清另一轮；失败保留账本路径未在本轮重测（上轮 D17 已覆盖，本轮无相关改动）。
- `sentenceSeqByTurn` 在 `enqueueSentences` 记录、`nextSentenceSeq` 兜底扫描、`clearSpeechTurn` 按 turn 清理；H-1/G5/普通轮全流程未观察到序号复用或残留跨轮冲突。注：若某轮从未触发写回/清理，该 Map 会留小条目，属轻微内存卫生问题，未构成行为缺陷。
- `cancelSpeechStream` 仅在 `streamSpeech.get(sid) === cur` 时删除；G5 实测旧 attempt 取消不误伤新 `r3b`，新 attempt 正常入队 `s-34-1`。
- `work/final` 对非语音轮新增发布后，全量测试（含 events/progress）仍 415/414/1 skip；SSE 信封与 payload 白名单通过。
- 测试中 `__lysmorTest` 测试缝仍仅在 `LYSMOR_TEST_HOOKS=1` 存在（本轮未改，上轮 L-1 备注仍适用）。

## 6. 未覆盖 / 建议

1. 仍未启动真实 DSH 宿主/真实音频端到端；探针真实性到 `makeFakeCtx` + 真 `apply` + 真路由/监听/定时器。real host 的 attempt/tool 时延与真实 `/voice/played` 回报节奏未复测（与上轮一致）。
2. 建议（非阻塞）：修 L-4（final 去重排除被 cut commentary），补同文 final 用例；并请主控确认 O-1 写回 raw 口径是否接受。

---

**最终裁定：pass**。H-1、H-2（重复入队与 thinking 朗读泄漏）、H-3、M-1、L-2 全部关闭；两组指定变异均真红并逐字节恢复；最终源码聚焦 143/143、全量 415/414/1 skip、独立探针指定场景全过（总计 108 项 107 通过，唯一失败为额外 low 边界项 L-4）。附 L-4 低风险新边界回归与 O-1 写回 raw 口径观察供主控收尾/后续票处理。
