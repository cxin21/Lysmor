# M2-1 可见性判定纯函数审查（`src/turn/vis.js`；对照 §5.2 / §3.3 / §3.7 / S-03..S-05）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m2-1（独立审查，非作者）
- 审查时间：2026-12-17 16:23 起（Asia/Shanghai）
- 审查对象：`dsh-plugin/lysmor-companion/src/turn/vis.js`（352 行，新）、`tests/turn-vis.test.mjs`（16 例，新）、`tests/index.js` 登记行（第 68 行）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.2（826–854，含三级判定表 838–842、失败回退 852）、§3.3（481–505）、§3.7（589–604）、验收 S-03/S-04/S-05（1189–1191）、§8.3 负控（1257）；以及本文第 24 行明确「包含并扩展」的 `docs/research/2026-12-17-interjection.md` §4.1（363–379，尤其轮末判据①②在第 376 行）
- 硬约束遵守：未改 `src/`、`tests/`、其它 `docs/`；仅新增本报告；未提交 git。变异负控期间对 `src/turn/vis.js` 的临时改动均从内存备份逐字节恢复并校验 sha256 回到原值；独立探针/临时脚本放在系统临时目录 `C:\Users\Administrator\AppData\Local\Temp\rev-m2-1\`（不在仓库内）。

## 0. 结论

**needs_revision**。

- 指定子集 `node --test tests/turn-vis.test.mjs`：**tests 16 / pass 16 / fail 0 / cancelled 0 / skipped 0**（exit 0）。
- 全量 `node --test tests/`：审查开始时（16:24 左右）**tests 323 / pass 322 / fail 0 / cancelled 0 / skipped 1 / todo 0**（exit 0，约 35.5s）；变异恢复后复跑仍为 323 例同一计数。之后并行会话（M2-3）于 16:30:54 在 `tests/index.js` 追加 `progress.test.mjs` 登记（16 例），最终态复跑为 **tests 339 / pass 338 / fail 0 / cancelled 0 / skipped 1 / todo 0**（exit 0，0 fail）。两次唯一 skip 均为既有环境型用例「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」（`tests/replay/replay.test.mjs:399`），与 M2-1 无关；单文件 `tests/turn-vis.test.mjs` 始终 16/16。
- 审查者独立探针：**23 组 / 断言全部通过（0 失败）**，覆盖 S-03/S-04/S-05、steer、7 类对抗样本与纯函数性质；首跑唯一 FAIL 是探针自身把 adv-5b 的 commentary 条数写错（同毫秒 seq 排序后两条文本都在 result 之前，应都进 commentary），更正期望后重跑 0 失败，非产品问题。
- 变异负控 3 组必做（+1 组补充）全部真红、全部恢复原 sha：a) 14 pass/2 fail；b) 10 pass/6 fail；c) 11 pass/5 fail；c2 去 final 去重 15 pass/1 fail。
- **核心问题 H-1（high）**：`final` 判据只查「晚于最后 `tool/result`」，未查「消息之后没有新的 `tool/call`」。在「文本 A → … → 文本 B → `tool/call`（无 result）→ 轮以 aborted/error 结束」的轮里，B 会被判成 final 并进入朗读/写回名单，违背 §5.2「判不出 final 则不朗读（宁可少念，不念错）」与 S-04「只念 tool 之后的 final；旁白不进队列」的意图（interjection §4.1 第 376 行把「之后必须没有新的 `tool/call`」列为判据①）。需补判据并加回归后再关 M2-1。
- **M-1（medium）**：`mergeRemembered` 用 `spoken.sentenceId === final.messageId` 判定「final 已被已播覆盖」时，不看 `offsetChars` 是否截断、也不看已播文本是否等于 final；部分已播（或同 id 文本不同）时 final 被整条丢弃，`remembered` 里没有完整的 final，违背「写回 = 已播 ∪ 轮末 final」。建议同轮修正或明确契约。
- 其余为 low 与未覆盖/建议；除 H-1 外未发现 blocker。函数本身结构清晰、纯函数性质与工具正文隔离做得扎实。

## 1. 快照与测试基线

| 文件 | sha256 | 备注 |
|---|---|---|
| `src/turn/vis.js` | `7E10E3FA65E632B0DBAB0456DCCCAF498630E9451BA4493DEA47CD870A272A6D` | 审查前=变异恢复后，逐字节一致 |
| `tests/turn-vis.test.mjs` | `927370F31693CDEDFECD680139F78CD3E544F3363BCFDA2EF150616F5EC4AE04` | 审查未改动 |
| `tests/index.js` | 审查开始：`D6C3E77F561D719A6B2FBE731AACE4772F925E0D2CC14933DD56A9591BE374CA`（16:24，含第 68 行 `./turn-vis.test.mjs`）；最终态：`0816420F3B062689C69006FFD6E12476F15E18B4060A86FF5B659BEBD064947D`（16:30:54 后） | **本审查未改动**。并行会话（M2-3）在 16:30:54 向尾部追加了一行 `import './progress.test.mjs'`（及注释），导致 hash 由前值变为最终值；`turn-vis` 第 68 行登记仍在。全量计数随之由 323 变 339（+16 例），见 §0 |

- 必做命令实跑结果见 §0；变异恢复后复跑指定子集 16/16、全量 323 例 322 pass/0 fail/1 skipped，与首跑一致；随后并行会话追加 M2-3 用例，最终态全量 339 例 338 pass/0 fail/1 skipped。审查全程未修改 `tests/index.js`、`tests/turn-vis.test.mjs`、`src/turn/vis.js`（仅变异期间临时改 `vis.js` 并已恢复原 sha）。
- `src/turn/vis.js` 新文件、`tests/turn-vis.test.mjs` 新文件；截至审查时 `src/` 中除测试外没有任何文件 import `turn/vis.js`（grep 仅命中 `src/turn/vis.js` 自身与测试），`lib/turn/vis.js` 也不存在（`lib/` 为 `build.mjs` 从 `src/` 拷贝的产物，`package.json` 的 `main` 指向 `lib/index.js`）。这符合 M2-1「纯函数切片」的范围，但端到端验收尚未发生，见 §6。

## 2. 设计对照表

| 设计要求（依据） | 实现落点（`src/turn/vis.js`） | 独立验证 | 结论 |
|---|---|---|---|
| 三级判定：final / commentary / tool（§5.2 表 838–842） | 主循环 302–318；`final/commentary` 决策 320–335；`tools` 收集 313–316 | S-03/S-04/S-05、steer、adv-1c/2/3/4/5/7 | **基本覆盖**。final/commentary 正确；tool 级记录了 `tool/call` 与 `tool/result` 的 name/callId，`reasoning-*` 被整类忽略、不进入 tools（按「不朗读」处理正确，若下游进度要计入 reasoning 需另说，见 L-3） |
| final = 本轮最后一条有文本 assistant；若出现过 tool/result 必须在最后一个之后（§5.2 表 840） | 306–334：记录每条有文本 assistant 的 order；315 只更新 `lastToolResultOrder`；327 仅比较 `last.order <= lastToolResultOrder` | S-03/S-04/S-05 变体、同毫秒 5b/5c、adv-1a/1b/5a | **字面满足，完整设计意图不满足（H-1）**。缺少「该消息之后必须没有新的 `tool/call`」（interjection §4.1 第 376 行判据①）与悬空调用处理 |
| commentary = 同轮其余有文本 assistant（§5.2 表 841） | 329（before-tool 全进）/ 333（final 外全部进） | S-04、S-05 变体、steer、adv-2、adv-5b | **通过**：final 存在时其余文本全进；final=null 的 before-tool 轮全部进；空文本消息不计入 |
| tool 事件只读元数据，不读 arguments/content/结果正文（§5.2 842、§3.7 604、§5.2 936 同口径） | `toolNameOf` 99–106（只读 `data.name/toolName/call.name`）；`toolCallIdOf` 110–121；主循环只取 type/name/callId | 既有测试 423–450 + 独立 adv-4：在 `data.arguments`、`data.message.content`、`data.result` 上装抛错 getter，分类不抛、getter 未被读、输出 JSON 不含参数/结果秘密串 | **通过** |
| 已播即算：写回 = 已播句子 ∪ 轮末 final（去重）（§5.2 845、§3.3 484–505） | `normalizeSpoken` 227–255（offsetChars 截断）；`mergeRemembered` 259–270 | 6a/6b/6e 正常路径通过；6c/6d 暴露 M-1；边界见 §3、§5 | **基本通过，有 M-1 缺口**：正常「已播片段/整句 + final」、`offsetChars` 0/非法跳过、sentenceId 去重都已实现；但按 sentenceId===messageId 去重时不计截断与覆盖，会丢 final |
| 失败回退：`classifyTurnSpeech` 判不出 final 则不朗读（§5.2 852） | 323–325 无文本→null；327–329 before-tool→null；349–351 异常→`safeDefault`（final=null，保留已播） | S-05、仅 reasoning（S-05b）、bad input、adv-1a/1b | **部分不满足（H-1）**：before-tool/无文本/异常是安全的；但「尾部悬空 tool/call」场景仍给 final，不是 fail-safe |
| 流式策略：work 态 text-delta 记 commentary 不入队、只有轮末 final 与已播进 TTS、grace 200ms、工具出现即 cut（§5.2 844） | 不在 `vis.js` 内（纯函数只做轮末分类）；`src/` 无引用 | — | **范围外/未实现**：本切片未改 `index.js` 流式与 `/voice/queue`；验收 S-03/04/05 的端到端行为待后续接线验证 |
| `<think>` 不在此处剥离，留给 splitter/朗读前（§5.2 848、第 6 条） | 文件头注释 20–21 行明确「不实现 `<think>` 剥离（属 speech/splitter 与朗读前处理，§5.2 第 6 条）」；正文不剥离 | 源码核对：`src/speech/splitter.js` 28–49、200–210 已有 `stripInlineThink`/`<think>` 处理 | **通过**：注释清楚、职责分离正确 |
| 事件定序与轮次筛选（§5.2「本轮」，§3.3/§3.7 以轮为界） | `orderEvents` 125–145（time 升序；同毫秒双方有 seq 时 seq 升序，否则保持传入顺序）；`assignTurns` 149–193（data.turn/event.turn/turn 区间）；`selectTurn` 198–222（options.turn 或最后出现轮） | adv-5a/b/c、adv-7；既有测试 173–246、452–466 | **通过**（真实 DSH 事件都有 time/seq/data.turn；混合缺字段的回退见 L-4） |
| 纯函数：无 IO、不改入参、可重复（文件头 1、20 行） | 无 import、无全局读写、无原地排序；顶层 try/catch + safeDefault | 独立 pure 组：深冻结 events/options，快照 JSON 不变，两次调用 deepEqual，篡改第一次返回值不影响第二次，垃圾输入不抛 | **通过** |

## 3. 独立探针对抗样本结果（逐条）

探针：`%TEMP%\rev-m2-1\probe.mjs`，直接 `import { classifyTurnSpeech } from src/turn/vis.js`，所有事件由审查者按原始 session 事件形状独立构造（seq/time 从独立计数器生成，文本/messageId/turn 与测试夹具不同；真实形状参考本机日志：assistant/message 的 `data.turn/step/message.{id,role,content:[reasoning|text|tool-call]}`，tool/call 的 `data.callId/name/arguments`，tool/result 的 `data.message.toolCallId/source.callId/content`）。共 23 组、0 失败。

| # | 构造的原始事件（摘要） | 实测结果 | 判定 |
|---|---|---|---|
| S-03 | turn 7：turn/start→user/message→assistant「在的，你说。」（msg-s03）→turn/end(completed) | `turn=7, final={text:'在的，你说。',messageId:'msg-s03',turn:7}, commentary=[], tools=[], replies=1, reason='final', remembered=[{text,source:'final'}], rememberedText='在的，你说。'` | ✅ final 正确、commentary 空 |
| S-04 | turn 8：assistant「我先去翻一下日志。」→tool/call(call-log,grep_logs, arguments 含秘密串)→tool/result(message.toolCallId=call-log, content 含 SECRET 结果)→assistant「日志里没有异常，我继续。」 | `final=后一条(msg-s04-b)`；`commentary=[前一条(msg-s04-a)]`；`tools=[{name:'grep_logs',callId:'call-log'},{name:'',callId:'call-log'}]`；`replies=2`；输出 JSON 不含 args/结果秘密串 | ✅ 只念后文本；前文本进 commentary |
| S-05 | turn 9：tool/call(bash, call-bash)→tool/result→turn/end(completed)，无 assistant 文本 | `final=null, commentary=[], replies=0, reason='no-reply', remembered=[], rememberedText=''`；带 spoken 时 remembered 仅 spoken 一条、final 仍 null | ✅（仅 reasoning 见下） |
| S-05b | turn 10：reasoning-delta + reasoning/message + assistant/message 只含 reasoning 块与空白 text 块 | `final=null, commentary=[], replies=0, reason='no-text', remembered=[]`；输出不含 REASONING_ 秘密串 | ✅ 仅 reasoning→final null |
| steer | turn 11：assistant「先按方案甲改。」→user/message（role user, source kind plugin:steer）「不对，改用方案乙。」→assistant「好，改用方案乙。」；spoken 含 s-11-1 已播首句 | `final=最后一条(msg-steer-b)`；`commentary=[第一条]`；`remembered=[spoken s-11-1, final 好，改用方案乙。]`；`rememberedText` 两行 | ✅ final=最后一条 |
| **adv-1a** | turn 12：assistant A「我先跑一下构建。」→tool/call(call-build,bash)→tool/result→assistant B「构建好像卡住了，我看一下输出。」→tool/call(call-readout,read_output，**无 result**)→turn/end(**aborted**) | `final={text:'构建好像卡住了，我看一下输出。',messageId:'msg-adv1-b'}, reason='final', commentary=[A], tools 含 read_output(call-readout), rememberedText=B` | ❌ **会误念**：按 §5.2 失败回退与 S-04 意图、interjection §4.1 判据①，B 之后还有新 `tool/call`，应 `final=null`、A/B 都进 commentary（H-1） |
| **adv-1b** | turn 13：assistant A「我这就去改文件。」→tool/call(call-edit,edit_file，**无 result**)→turn/end(**error**)；本轮从未出现 tool/result | `final={text:'我这就去改文件。',messageId:'msg-adv1-c'}, reason='final', commentary=[], tools=[{name:'edit_file',callId:'call-edit'}], rememberedText=A` | ❌ **会误念**：无 tool/result 屏障时任意最后文本都被当 final；按判据①应 null（同 H-1） |
| adv-1c（对照） | turn 14：A「我先查一下配置。」→tool/call(call-cfg,read_file)→tool/result→B「配置没问题，我改完了。」→turn/end(completed) | `final=B, commentary=[A], tools 2 条, rememberedText=B` | ✅ 正常收口轮不受影响（修复 H-1 时不得破坏此形状） |
| adv-2 | turn 15：单条 assistant/message 的 content=[reasoning(REASONING_SECRET_1), text「这是真正说出口的回答。」, reasoning(REASONING_SECRET_2)]，并额外在 message.reasoning 放秘密串 | `final.text='这是真正说出口的回答。', commentary=[], replies=1`；输出 JSON 不含任何 REASONING_SECRET | ✅ 只取 text，reasoning 不泄漏 |
| adv-3a | turn 16：assistant/message content=[text '', text '   ', reasoning 'x'] | `final=null, reason='no-text', replies=0, commentary=[]` | ✅ 空/空白 text 块不计 |
| adv-3b | turn 17：assistant/message content=[text「第一段」, text '', text「第二段」] | `final.text='第一段\n\n第二段'`（空块也参与 join） | 观测：与 `index.js` 的 `messageTextOf` 行为一致（见 L-1） |
| adv-4 | turn 18：tool/call `data.callId='c-direct', name='read_file'`（data.arguments 为抛错 getter）；tool/call `data.message.toolCallId='c-msg', toolName='bash'`（message.content 抛错 getter）；tool/result ①message.toolCallId c-direct+source.callId；②data.callId c-msg（data.result 抛错 getter）；③仅 `message.source.callId='c-src-only'` | `tools=[{read_file,c-direct},{bash,c-msg},{'',c-direct},{'',c-msg},{'',c-src-only}]`；final null/no-reply；getter 未被读、不抛 | ✅ 两种 callId 形状（含 source.callId）与 name 兜底均识别，工具正文未触碰 |
| adv-5a | turn 19：全 time=1000 乱序传入，seq 101 文本「先说的」、102 tool/result、103 文本「后说的」、104 tool/call、105 turn/end | 排序后 `final='后说的'(ms103), commentary=[先说的]`（104 的尾随 tool/call 未影响 final） | ⚠️ 排序/同毫秒 seq 行为正确；但同样暴露 H-1（103 文本后的 104 悬空 tool/call） |
| adv-5b | turn 20：全 time=2000，seq 201 文本「工具前旁白」、202 tool/call、203 文本「收尾文本」、204 tool/result | `final=null, reason='before-tool', commentary=[工具前旁白, 收尾文本]` | ✅ 两条文本均早于最后 result，不判 final，全部进 commentary |
| adv-5c | turn 21：全 time=3000 无 seq，按传入顺序 [assistant「A」, tool/call, tool/result, assistant「B」] | `final='B', commentary=[A]` | ✅ 同毫秒无 seq 保持传入顺序 |
| adv-6a | turn 22：assistant「她说明天会下雨，记得带伞。」(msg-rain)；spoken `{sentenceId:'s-22-1', text:整句, offsetChars:4}` | `final=完整整句`；`remembered=[{sentenceId:'s-22-1',text:'她说明天',source:'spoken'},{text:整句,source:'final'}]`；`rememberedText='她说明天\n她说明天会下雨，记得带伞。'` | ✅ 片段不触发全等去重，片段+final 并集（与既有测试 272–277 一致） |
| adv-6b | 同上，offsetChars=text.length（整句已播） | `remembered=[{sentenceId:'s-22-1',text:整句,source:'spoken'}]`；`rememberedText=整句`（final 不重复） | ✅ 整句已播按文本全等去重 |
| **adv-6c** | 同上，但 spoken `{sentenceId:'msg-rain', text:整句, offsetChars:4}`（**部分已播且 sentenceId===final.messageId**） | `remembered=[{sentenceId:'msg-rain',text:'她说明天',source:'spoken'}]`；**final 整条消失**，`rememberedText='她说明天'` | ❌ **M-1**：只播了 4 个字却被当成覆盖整条 final；写回缺少 final 剩余内容，违反并集 |
| **adv-6d** | 同上，spoken `{sentenceId:'msg-rain', text:'另一段已播。'}`（无 offset，文本与 final 不同） | `remembered=[{sentenceId:'msg-rain',text:'另一段已播。',source:'spoken'}]`；final 被丢弃，`rememberedText='另一段已播。'` | ❌ **M-1 同源**：按 id 覆盖不校验文本；既有测试 270–271 反而固化了这种丢 final 的行为，建议澄清语义 |
| adv-6e | 同上，spoken 含 `offsetChars:0`、字符串 `'3'`、`NaN` 三项 | 三项均被跳过，`remembered=[{text:整句,source:'final'}]` | 观测：符合既有测试 278–307 的口径；非法 offset 静默丢弃已播项见 L-2 |
| adv-7 | 多轮 31（纯文本）、32（旁白→tool/call→result→收尾）、33（仅工具）；另有仅靠 turn/start..turn/end 区间归属的 41/42 | `turn=31`→final「三十一轮的回答。」、commentary/tools 空；`turn=32`→final「三十二轮收尾。」、commentary=[旁白]、tools 2；`turn=33`→final null、tools 2；不传 turn→取最后轮 33；turn=99→空结果 turn=99；区间 41→final「四十一轮区间。」且 final.turn=41，默认→最后轮 42 | ✅ options.turn 过滤只取指定轮；不传取最后轮；区间归属正确 |
| pure | 深冻结含 spoken 截断项的 events/options；两次调用；篡改第一次结果；nasty 输入（undefined/null/'x'/42/{}/[null,1,...] 等）；工具 arguments/result/content getter 陷阱 | 深冻结快照未变；两次 deepEqual；第一次结果被 push/清空后第三次仍等于第二次；全部坏输入不抛；getter 陷阱不抛且工具元数据正确 | ✅ 纯函数、不抛、不读工具正文 |

补充边界探针（`edge.mjs`，用于 §5 的 L/M 条）：

- **UTF-16 截断**：final「好😀世界」（JS length=5），spoken `offsetChars=2` → 已播片段为 `'好\ud83d'`（length=2，`isWellFormed()===false`，JSON 为 `"好\\ud83d"`），`rememberedText` 为 `"好\\ud83d\\n好😀世界"`——代理对被切开，产生孤立高代理项。
- **空白差异去重**：final「收尾」，spoken `text:'收尾 ', offsetChars:null` → `remembered` 两条（`'收尾 '` spoken + `'收尾'` final），`rememberedText='收尾 \n收尾'`，未去重。
- **与 index.js `messageTextOf` 对比**（`src/index.js:86-91` 的逻辑；vis `contentTextOf` 53–64）：双 text 块 → 两者都 `'第一段\n第二段'`；中间空块 → 两者都 `'第一段\n\n第二段'`；`content` 字符串 → 都 `'字符串正文'`；**非字符串 text 值** `[text:123, text:'B']` → vis `'B'`，index `'123\nB'`；**只有 `message.text`** → vis `'来自 message.text'`，index `''`（因为 index 对传入的 message 只读 `.content`）。

## 4. 变异负控记录（真做并恢复）

原文件 sha256：`7e10e3fa65e632b0dbab0456dcccaf498630e9451ba4493dea47cd870a272a6d`。每组：写入变异字节 → 记变异后 sha → 跑 `node --test tests/turn-vis.test.mjs` → 内存备份原字节写回 → 校验恢复后 sha 与原始逐字节相等。

| 组 | 变异（对 `src/turn/vis.js`） | 变异后 sha256 | 测试结果（exit） | 变红的用例 | 恢复后 sha256 一致 |
|---|---|---|---|---|---|
| a | 去掉「晚于最后 tool/result」判据：327 行 `if (lastToolResultOrder >= 0 && last.order <= lastToolResultOrder) {` → `if (false) {`（任意最后文本都算 final） | `939c45e4a19329a0c70011998caff90c6e4aaeb37e796cf5eb3ddbbb06e5dee3` | 16 tests / 14 pass / **2 fail** / 0 skip（exit 1） | ①「S-05 变体：旁白→tool/result→无收尾：不把工具前旁白当 final（before-tool），已播仍进写回」②「同毫秒/乱序事件确定性…」（其中 beforeTool 断言：最后一条文本在 tool/result 之前→不能当 final） | ✅ `7e10e3fa…a272a6d` |
| b | final 取第一条而非最后一条：326 行 `const last = assistantItems[assistantItems.length - 1]` → `assistantItems[0]` | `ec6b1fcf6fcfc44c62acdeb3e23e4bcc305c5a0f5680e1d6a33be6f5bbd58da4` | 16 / 10 pass / **6 fail** / 0 skip（exit 1） | S-04、steer、多 turn、同毫秒/乱序、assistant 文本形状兼容、纯函数，共 6 例 | ✅ 原 sha |
| c | 去掉 remembered 里 spoken 的合并：260 行 `const remembered = spokenInfo.map((x) => x.entry)` → `const remembered = []` | `2da83ff7e941cfec77fbf2cfee4b781391df7f76f60cffa7deac49c43df17d60` | 16 / 11 pass / **5 fail** / 0 skip（exit 1） | S-05（写回仅已播）、S-05 变体（已播仍进写回）、steer、已播即算（union/offset）、空/坏 spoken；共 5 例 | ✅ 原 sha |
| c2（补充） | 去掉 final 去重：267 行 `if (!covered) remembered.push({ text: final.text, source: 'final' })` → 去掉 `if (!covered)` 条件恒 push | `c3f2f767086d85fd1ec0c7d05943d2b739dcaba5d92bf35c810faf76ac5a189f` | 16 / 15 pass / **1 fail** / 0 skip（exit 1） | 「已播即算：spoken ∪ final 按文本全等/sentenceId 去重，offsetChars 不足时只计截断片段」 | ✅ 原 sha |

**负控解读与测试缺口说明**：

- 3 组必做负控全部真红，未发现「变异后仍绿」的整组缺口；c2 补充也真红。
- **但 a 组要诚实说明**：主 S-04 用例（67–88 行）在去掉「晚于 tool/result」判据后**仍然通过**——因为它的最后一条文本本来就在 tool/result 之后，「任取最后文本」与「晚于最后 result」两种判据在该夹具上输出相同。真正抓住 a 的是 S-05 变体（112–128 行）和同毫秒测试的 beforeTool 断言（242–245 行）。所以「删掉判据→套件必须红」成立，但若只看 S-04 单例会漏；建议后续补一条「工具前文本后无收尾」的显式 S-04/S-05 判据用例（或把 before-tool 断言并入 S-04 同文件相关 test），避免未来重构时误以为 S-04 单例覆盖了该判据。
- 同样，H-1 的「尾部悬空 tool/call」目前没有任何用例；修复时必须先加会红的回归（aborted/error 与 completed 两种 end 均可覆盖），否则变异会绿。

## 5. 问题清单

### blocker
- 无。

### high
- **H-1 尾部悬空 `tool/call` 未纳入 final 判据，会在工具调用未完成即中止/出错的轮里误念旁白（`src/turn/vis.js:306-334`，关键 315、327）**
  - 现象：只记录 `lastToolResultOrder`（315），不记录 `tool/call` 的 order；327 仅判「有 tool/result 且最后文本不晚于它」。因此「文本 A → tool/call→tool/result→文本 B → `tool/call`（无 result）→ turn/end(aborted)」会把 B 判为 final（独立探针 adv-1a）；「文本 A → tool/call（无 result）→ turn/end(error)」从未出现 tool/result 时更会把 A 判为 final（adv-1b）；同毫秒 seq 104 的悬空调用同理（adv-5a）。输出不仅 `final` 指向 B，连 `remembered` 也把 B 作为 final 写入（`rememberedText=B`），如果后续接线按此朗读/写回，就是把旁白当回答念并写进记忆。
  - 依据：§5.2 失败回退 852「`classifyTurnSpeech` 判不出 final 则不朗读（宁可少念，不念错）」与 854/S-04 意图「只念 tool 之后的 final；旁白不进 /voice/queue」；本文 24 行明确包含并扩展 interjection 文档，而 interjection §4.1 第 376 行把轮末判据写为两条：①「该消息之后必须没有新的 `tool/call`」②「若本轮存在 `tool/result`，该消息必须晚于最后一个 `tool/result`」。当前实现只做了②，漏了①。
  - 影响范围与实测频率：本机 `C:\Users\Administrator\.dsh\sessions\--D-DSH-PLUGIN-Lysmor--` 下 291 个会话文件，扫描 ≤4MB 的 281 个（0 失败）共 326 个轮（含 305 completed、8 error、3 aborted、7 max-tokens、3 无 end）；其中「最后文本后还有未配对 tool/call」的轮 1 个，该轮 vis 未产出 final（因另有 result 屏障），实际分歧 0 例；375 条 assistant 消息同时含 text+reasoning 块，vis 处理正确。也就是说在已完成的常规日志里罕见，但 aborted/error 下该形状是设计明确要 fail-safe 的，不能靠「线上少」豁免。
  - 建议修复（最小）：在主循环同时记录 `lastToolCallOrder`（每次 `tool/call` 更新）；决策时只要存在晚于最后文本的 `tool/call`（即 `last.order <= lastToolCallOrder`），就按 before-tool 处理：`final=null`、所有 assistant 文本进 `commentary`，`reason` 可用 `before-tool` 或新增 `pending-tool`（若下游按 reason 分支需同步）。等价条件：最后文本 order 必须严格大于 `max(lastToolCallOrder, lastToolResultOrder)`（-1 表示不存在）。正常 S-03/S-04/S-05/steer 形态不变（已用 adv-1c 对照验证）。补 3 条回归：aborted 悬空 call、error 无 result call、completed 但尾随未配对 call。

### medium
- **M-1 `mergeRemembered` 按 `sentenceId === final.messageId` 去重时无视 `offsetChars` 截断与文本差异，会整条丢掉 final（`src/turn/vis.js:259-270`，关键 263-266）**
  - 现象：adv-6c：spoken `{sentenceId:'msg-rain', text:整句, offsetChars:4}` → `remembered=[{sentenceId:'msg-rain',text:'她说明天',source:'spoken'}]`，`rememberedText='她说明天'`，final「她说明天会下雨，记得带伞。」完全没有出现在写回；adv-6d：同 id、text「另一段已播。」（整句已播）→ 只记「另一段已播。」，final 被丢弃。两处都违反 §5.2 845「写回 = 已播句子 ∪ 轮末 final（去重）」的字面并集。
  - 现有测试 `byId`（270–271 行）明确断言了 adv-6d 的丢弃行为；但该路径在真实流式里是否会出现取决于 sentenceId 约定：§3.3 定义 sentenceId 为 `s-<turn>-<n>`（每句一个），final.messageId 是消息 id，正常两者不相等；然而函数和测试都显式支持 `sentenceId === messageId`，一旦调用方用消息 id 作为 sentenceId（或以后把句子归属改到 messageId），部分播放场景就会丢最终回答。相比之下 adv-6a（不同 sentenceId、partial 截断）行为正确：先记片段，再追加完整 final（有重叠但不丢内容）。
  - 建议：去重条件加覆盖判定——仅当 `spoken.entry.text === final.text`（完整等值）或 `sentenceId === final.messageId` 且该项为整句已播（`offsetChars` 为 undefined/null 或 ≥ 原 text.length）且文本相等/覆盖 final 时才视为 covered；否则保留 final（或按需合并未播剩余）。同时明确 `byId` 测试期望（若继续允许同 id 不同文本覆盖 final，应在契约里写明「同 id 即同消息、文本以 spoken 为准」，否则测试应改为期望 final 保留）。

### low
- **L-1 与 `index.js` 的 `messageTextOf` 在非标准形状上不一致，可能导致 final 文本与写回文本不同（`src/turn/vis.js:52-81` vs `src/index.js:86-91`）**
  - 标准 DSH 形状（`message.content` 为数组、块 `type:'text'` 且 `text` 为字符串）两者都用 `'\n'` 连接并 trim，实测双块/空块/字符串 content 完全一致（不会因多 text 块连接符出问题）；真实样本扫描 0 个多 text 块、375 条 text+reasoning 消息均正常。
  - 差异只在边缘输入：非字符串 text（如 `{type:'text',text:123}`）vis 丢弃而 index `String(x.text||'')` 保留为 `'123'`；仅 `message.text`（无 content）或 `data.content` 兜底形状 vis 能读出文本，而 `index.js:785-786/817/876-883` 的写回用的是 `messageTextOf(ev.data.message || ev.data)`（只读 `.content`）会得到空串/不同文本。若写回仍走 `messageTextOf`，非标准消息会出现「念的 final」与「写回的 assistant」不一致。建议统一提取函数或把 vis 的文本提取收敛为唯一实现，并明确只支持真实 DSH 形状。
- **L-2 `offsetChars` 按 UTF-16 code unit 的 `slice(0, offset)` 会切开 UTF-16 代理对（emoji 等）；空白差异/非法 offset 有边界损耗（`src/turn/vis.js:224-255`，关键 245）**
  - `text.slice(0, offset)` 以 UTF-16 code unit 计数：'好😀世界' length=5，offsetChars=2 得到孤立高代理项 `'好\ud83d'`（`isWellFormed()===false`），与 final 全等去重也必然不命中，写入记忆可能出现替换字符/非法 UTF-16。当前 `src/` 只有 vis.js 引用 `offsetChars`，客户端尚未产出该值（grep 仅 vis.js），建议接线时定义单位（UTF-16 code unit 还是 code point），在切点落在代理对中间时向前回退到完整字符（或读已播边界时按 code point 计），并加 emoji 回归。
  - 相关小边界：spoken text 未 trim 而 final trim，`'收尾 '` 与 `'收尾'` 判不等导致重复条目（`rememberedText='收尾 \n收尾'`）；`offsetChars` 为数字字符串/NaN/Infinity 时整项被跳过（`normalizeSpoken` 243），若内部状态损坏会静默漏记已播内容；是否该保守按「整句已播」或上报，需要契约决定（现有测试 294–297 固化为跳过）。
- **L-3 `tools` 条目不含事件种类（call/result 不可区分），也未列出 `reasoning-*`（`src/turn/vis.js:313-316, 99-106`）**
  - 目前 `tool/call` 与 `tool/result` 都写成 `{name,callId}`（result 的 name 通常为空），下游若拿 `tools` 做进度/耗时/成败统计无法区分开始与结束、也无法知道是否 isError（未读是对的，但连类型/阶段都没有）；`reasoning-*` 在 §5.2 表里属 tool 级「只折算进度」，本函数直接丢弃。对 M2-1 朗读/写回无影响，但若该输出被 M2 进度层复用，建议加 `phase:'call'|'result'`（保持仍不读正文）或另设投影函数。
- **L-4 `orderEvents` 在混合「部分事件有 time、部分无 time」时退化为按传入顺序（`src/turn/vis.js:125-145`）**
  - 仅当所有有效事件都有有限 time 才按 time 排序；否则若所有有 seq 才按 seq，否则完全不排。真实 DSH 日志所有相关事件都有 time+seq/data.turn（抽查 92 事件会话：data.turn 43 条，其余为 session/model 等非 turn 事件），不受影响；但手工/容错日志若缺一个 time 会整体不排序。建议文档注明或对有效子集排序后稳定合并无时间事件。属于健壮性低风险。
- **L-5 多句已播 + final 整段在 `remembered` 中会重叠重复（`src/turn/vis.js:259-270`）**
  - 部分截断测试 272–277 明确期望 `'收尾\n收尾这句。'`，即片段与整段 final 并列；按同一口径，若流式把整段 final 切成 s-1-1、s-1-2 两句且都已播，`remembered` 会是 [句1, 句2, 整段 final]，写回文本重复已播内容（不丢内容，但不满足通常意义的「去重」）。真实流式接线和写回层若按条目落库，需要明确是否每句条目 + final 会重复写记忆，或在 `mergeRemembered` 做覆盖合并。当前无接线，列为提示。

## 6. 未覆盖与建议

1. **端到端 S-03/S-04/S-05 尚未发生**：`classifyTurnSpeech` 在 `src/` 内零引用（仅测试 import），`lib/turn/vis.js` 不存在且 `lib/` 未重建。本报告只验证了纯函数切片；`/voice/queue` 不出 commentary、流式 work 态 text-delta 不入队、grace 200ms/工具出现即 cut、轮末只播 final 与已播这些验收点，必须等后续接线（并在接线后重跑 S-03/04/05 回放 + 队列快照）。接线前记得 `npm run build` 同步 `lib/`（M1-4 审查核对过 src/lib 24 文件一致，目前缺 `lib/turn/vis.js`）。
2. **流式策略不在本文件范围**：§5.2 第 2 条（work 态 commentary 不入队、投机 grace、cut）没有任何实现或测试落在 M2-1；本次对照表按「范围外」记录，不作为本卡缺陷，但不要在关账说明里把 S-04 写成端到端已达成。
3. **offsetChars 生产端未实现**：`src/client.js` 目前无 `offsetChars`（grep `src/` 仅 vis.js），§3.3 的 PlaybackState/已播边界上报与 AudioContext 时钟换算、`s-<turn>-<n>` sentenceId 生成与 final.messageId 关系都待接线或后续卡；建议在接线时一并把 UTF-16/代理对、trim、非法 offset 策略定死并加探针。
4. **建议补的回归（按优先级）**：
   - H-1：文本后尾随未配对 `tool/call`（aborted / error / completed 三种 turn/end；以及「从未出现 tool/result」的形状）→ `final=null`、文本全进 commentary、remembered 不含 final；同时保留 adv-1c 正常收口用例。
   - M-1：partial offsetChars 且 sentenceId===final.messageId → final 不得丢；整句同 id 不同文本的期望需作者/设计裁定（若按 id 视为同消息，应校验文本或改去重条件）。
   - UTF-16 代理对：final 含 emoji，offsetChars 落在代理对中间，断言结果 well-formed（Node 22 可用 `String.prototype.isWellFormed`）且不产生孤立代理项。
   - 多句 spoken + final 的写回期望（覆盖还是并列）明确成测试。
   - 真实形状回归：单条 assistant/message 同时含 text 与 tool-call 块、且后随悬空 tool/call（现有夹具没有这种混合块 + 悬空的组合）。
5. **负控经验**：a 组变异证明主 S-04 用例单独不敏感（最后文本本来就在 result 后），承重的是 S-05 变体与同毫秒 beforeTool 断言；后续若重构测试，请保留这两条或把判据断言显式放进 S-04 类，不要只留主 S-04 单例。
6. **审查方法与限制**：独立探针与变异脚本位于仓库外临时目录，未污染仓库；真实样本扫描仅取 `--D-DSH-PLUGIN-Lysmor--` 下 ≤4MB 的 281/291 个会话（10 个大文件未解），用于观察形状与频率，不作为验收样本或统计结论；真实样本中的 `assistant/message` 形状（`data.turn` + `message.content` 块数组）和 `tool/call`/`tool/result` 字段与本次构造一致。
