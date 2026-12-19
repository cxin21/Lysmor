# M2-1 返工复审（`src/turn/vis.js` / `tests/turn-vis.test.mjs`）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审者：rev-m2-1b（独立复审，非作者）
- 复审时间：2026-12-17 16:37–16:42（Asia/Shanghai）
- 复审对象：[vis.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/vis.js>)（387 行）、[turn-vis.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/turn-vis.test.mjs>)（24 测试，623 行）；对照上轮报告 [m2-1-vis.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-1-vis.md>) 与设计 [2026-12-17-system-refactor.md](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §5.2（840–852）/ §3.3（481–505）/ §3.7、§8 S-03..S-05。
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；未提交 git。变异负控期间对 `src/turn/vis.js` 的临时写入全部从内存原始字节恢复并校验 `Buffer.equals` 与 sha256；探针/变异脚本及原始日志都在仓库外 `%TEMP%\rev-m2-1b\`。

## 0. 结论

**pass**（H-1、M-1 关闭；emoji low 关闭；message.text 兼容在 vis 侧关闭、跨模块一致性有一条 low 残留；无新 blocker/high/medium）。

| 检查项 | 结果 |
|---|---|
| 指定子集 `node --test tests/turn-vis.test.mjs` | **tests 24 / pass 24 / fail 0 / skipped 0**（exit 0；变异恢复后复跑仍 24/24） |
| 全量 `node --test tests/` | **tests 347 / pass 346 / fail 0 / skipped 1 / cancelled 0 / todo 0**（exit 0，约 35.7s；恢复后复跑同计数）。唯一 skip 为既有环境型「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」（`tests/replay/replay.test.mjs:399`）。未遇非 vis 瞬时红。 |
| 独立探针（自写，直调 `classifyTurnSpeech`） | **32 组 / 32 通过 / 0 失败**（H-1 必做 7 组、M-1/emoji 必做 4 组、上轮回归 R1–R18 共 20 组、补充边界 R19 1 组；恢复后复跑同结果） |
| 变异负控（2 组必做，真做并恢复） | a) 只比 `tool/result`：24 / 21 pass / **3 fail**（3 条 H-1 用例全红）；b) `mergeRemembered` 退回按 id 去重：24 / 21 pass / **3 fail**（2 条 M-1 用例全红 + 1 条旧去重用例）；恢复字节一致、sha 回到原值 |
| 文件快照 | vis `92C46B48...C66226`、tests `A5E33347...3EF8A13`、tests/index.js `0816420F...064947D`；审查全程三者均未被人为保留改动 |

说明：全量比上轮最终 339 例多 8 例（347），而 `tests/index.js` sha 与上轮最终一致（`0816420F...`），应为并行会话在已有 splitter/progress 测试文件内增例；本次审查开始时 `tests/` 无失败，未触发「非 vis 瞬时红重跑」。`lib/turn/vis.js` 仍不存在、`src/` 内仍只有测试 import `classifyTurnSpeech`（grep 仅命中 `vis.js` 自身与 `tests/turn-vis.test.mjs`），端到端接线仍未发生（见 §6）。

## 1. 文件快照与改动核对

| 文件 | sha256（全大写） | 备注 |
|---|---|---|
| `src/turn/vis.js` | `92C46B48FCBA23BEB969697C16D4CFCDE37515D67A51CD26CFCEBA8B3E1C66226` | 387 行；开工时 mtime 16:35:30。恢复后、复跑测试后均相同 |
| `tests/turn-vis.test.mjs` | `A5E33347043DE6EA87615B3D3D16BEA57E0FCCE19DBAA33BB544EB9613EF8A13` | 24 测试；审查未改 |
| `tests/index.js` | `0816420F3B062689C69006FFD6E12476F15E18B4060A86FF5B659BEBD064947D` | 与上轮最终 hash 相同；第 68 行登记 `./turn-vis.test.mjs` 仍在 |

当前实现要点（行号以现文件为准）：

- **H-1**：主循环同时记录 `lastToolCallOrder`（335、346）与 `lastToolResultOrder`（336、347）；决策 `toolBarrier = Math.max(lastToolCallOrder, lastToolResultOrder)`（359），若 `toolBarrier >= 0 && last.order <= toolBarrier`（360）则 `final=null`、全部有文本 assistant 进 `commentary`（364）、`reason` 取更晚屏障对应的 `before-tool-call` 或 `before-tool-result`（363）；否则才 `final=last.item`（366–368）。等价于要求最后文本严格晚于所有 `tool/call` 与 `tool/result`。
- **M-1**：`normalizeSpoken` 新增 `full: played === text`（277；整句已播=offset 缺省/null 或 `offset >= text.length`，部分截断则 `played !== text` → `full=false`）；`mergeRemembered`（288–300）只有 `s.full === true` 的已播项才可能覆盖 final，且覆盖条件改为文本 `played === final.text || played.includes(final.text)`（295），不再按 `sentenceId === final.messageId` 整条丢弃；非 full、文本不同或只是 final 前缀子串时均保留 final（297）。
- **emoji low**：`sliceNotSplittingSurrogate`（233–243）在 `offsetChars` 落点位于高代理+低代理之间时回退一个 code unit；`normalizeSpoken` 在第 267 行调用。
- **L-1 形状**：`contentTextOf` 对非字符串 text 改为 `String(value || '')` 并捕获不可字符串化的块（58–74），与 `index.js:87-92` 的 `String(x.text || '')` 在常见形状对齐；`assistantTextOf`（78–90）优先级 `message.content` → `message.text`（83）→ `data.content` 字符串/数组（86–87）。

## 2. 关闭表（上轮 4 项逐项判定）

| 编号/上轮问题 | 本轮判定 | 证据 |
|---|---|---|
| **H-1** 尾部悬空 `tool/call` 未作屏障，会误念旁白且写入 remembered | **关闭** | 代码 335–336、344–348、358–364 同时以最后 call/result 为屏障，要求最后文本 order 严格大于两者。独立探针 H1-1（error、无 result、从未出现 tool/result）、H1-2（A→result→B→悬空 call→aborted）、H1-7（同毫秒 seq 705 尾随 call，正反传入 deepEqual）全部 `final=null`、`reason='before-tool-call'`、全部文本进 `commentary`、remembered 仅含已播项（无 spoken 时为空）。正常形状 H1-3（A→call→result→B）、H1-4（result→text→call→result→text）、H1-5、H1-6 与旧回归 R6/adv-1c 全部 final 正常。测试 472–555（4 例）覆盖 error/aborted/正常/同毫秒。变异 a 把屏障退回只看 `lastToolResultOrder` 后 3 条 H-1 用例真红，证明用例承重。 |
| **M-1** `mergeRemembered` 按 sentenceId 去重时无视截断/文本差异，会丢失 final | **关闭** | 代码 264–278、288–300；`full` 只在未截断时为真。独立探针 M1-1（partial offsetChars=4 且 `sentenceId='msg-m11'===final.messageId`）→ remembered 含截断 `'明早九点'`（spoken）与完整 final 两条；M1-2（同 id 不同整句文本、offset 99、同 id 短前缀）→ final 全部保留；M1-3（同 id 同文本、offset 等于/大于长度、不同 id 同内容）→ 只有一条 spoken，无重复 final；R12/R13 旧形状同样通过。测试 557–591（2 例）覆盖；变异 b 退回按 id 去重后两条 M-1 用例均真红。 |
| **L-2 emoji low** `offsetChars` 切开 UTF-16 代理对 | **关闭** | 代码 233–243、267。独立探针 M1-4 对 `'A😀B🌈C'`（长度 7）逐一测 offset 1/2/3/5/6：输出分别为 `'A'`、`'A'`、`'A😀'`、`'A😀B'`、`'A😀B🌈'`，`isWellFormed()===true`、去除合法代理对后无孤立代理项，fragment + 完整 final 均在 remembered；offset 7 整句同文本只留一条 spoken。测试 593–609 覆盖。单位仍为 UTF-16 code unit（文档 245–247 注明）；仅保证不拆代理对，不承诺字素簇/ZWJ 序列完整性（low 范围外）。 |
| **L-1 message.text 兼容 / 与 index.js 提取一致性** | **vis 切片关闭；跨模块一致性未完全关闭（low 残留，不阻塞 pass）** | vis 侧：`assistantTextOf` 83 行保留 `message.text` 兜底，且 content 有正文时优先 content；非字符串 text 块 71 行 `String(value||'')` 对齐 index；独立探针 R18 验证 `[{text:123},{text:'B'}]→'123\nB'`、仅 `message.text` 可取、content 优先于 message.text、`data.content` 兜底仍可取；测试 314–337 与 611–623 覆盖。残留：`index.js:87-92 messageTextOf(msg)` 仍只读 `msg.content`（数组或字符串），对仅 `message.text` 或仅 `data.content` 的非标准消息返回空串，而 vis 能读出 final/commentary。当前 `src/` 内无 `classifyTurnSpeech` 调用方（grep 仅 vis.js/测试），尚无实际写回分裂；接线写回若仍用 `messageTextOf`，这类非标准消息会出现「念的」与「写回的」不一致。建议接线时统一文本提取器或直接用 vis 的分类结果写回。 |

## 3. 独立探针结果

探针位置 `%TEMP%\rev-m2-1b\probe.mjs`（仓库外），直接 `import` 当前 `src/turn/vis.js` 的 `classifyTurnSpeech`；事件、文本、messageId、turn 均由复审者独立构造（turn 71–84 为必做 H-1/M-1，91–151 为回归），不复用测试夹具。共 **32 组 / 32 通过 / 0 失败**（复跑输出 `SUMMARY groups=32 pass=32 fail=0`）。

首次运行有 2 条 FAIL 均为**探针自身期望写错**：offsetChars=4 取「先把配置」而非「先把」，offsetChars=5 取「输出还没回」而非「输出还没」；产品输出切片正确，更正探针期望后 32/32，非产品问题。

### 3.1 H-1 必做 7 形状（全部通过）

| 探针 | 构造摘要 | 实测关键结果 | 判定 |
|---|---|---|---|
| H1-1 | turn71：`turn/start`→assistant A「先把配置备份一下。」→`tool/call`(read_file,c-h11)→`turn/end`(error)；spoken offsetChars=4 | `final=null, reason='before-tool-call', commentary=[{A,m-h11a,turn71}], tools=[{read_file,c-h11}], replies=1, remembered=[{sentenceId:'s-71-1',text:'先把配置',source:'spoken'}], rememberedText='先把配置'`；无 spoken 时 remembered=[]、rememberedText='' | ✅ |
| H1-2 | turn72：A「编译一下再看看。」→call c-build2→result→B「输出还没回来，我读一下日志。」→call c-tail2(tail_log，无 result)→`turn/end`(aborted)；spoken offsetChars=5 | `final=null, reason='before-tool-call', commentary=[A,B], replies=2, tools=[{bash,c-build2},{'',c-build2},{tail_log,c-tail2}], remembered=[{sentenceId:'s-72-2',text:'输出还没回',source:'spoken'}]`；无 spoken 时 remembered=[] | ✅ |
| H1-3 | turn73：文本A「我先确认一下端口。」→call→result→文本B「端口没问题，可以继续。」→completed | `final={B,m-h13b,turn73}, commentary=[A], reason='final', replies=2, tools=[{check_port,c-73},{'',c-73}], remembered=[{text:B,source:'final'}]` | ✅ |
| H1-4 | turn74：text1→`tool/result`(c-r74)→text2→`tool/call`(read,c-c74)→`tool/result`(c-r74b)→text3「两处都确认过了。」 | `final={text3,m-h14c,turn74}, commentary=[text1,text2], replies=3, tools=[{'',c-r74},{read,c-c74},{'',c-r74b}], reason='final', remembered=[{text:text3,source:'final'}]` | ✅ |
| H1-5 | turn75：turn/start→user/message→单个 assistant「这里是纯文本的最终答复。」→completed | `final={...,m-h15,turn75}, commentary=[], tools=[], replies=1, reason='final', remembered=[{text,source:'final'}]` | ✅ |
| H1-6 | turn76：text1「我查一下缓存。」→`tool/result`(c-r76)→text2「缓存已经是空的。」，无后续 call | `final={text2,m-h16b,turn76}, commentary=[text1], reason='final', tools=[{'',c-r76}]` | ✅ |
| H1-7 | turn77：全 `time=5000`，seq 701 文本「第一步旁白。」、702 call(write,c-77)、703 result、704 文本「已经写好了。」；分带 705 call(verify,c-77b，无 result) 与不带两版，均正序/倒序传入 | 带 705：两方向 `deepEqual`，`final=null, reason='before-tool-call', commentary=['第一步旁白。','已经写好了。'], tools callId=[c-77,c-77,c-77b]`；不带 705：两方向 deepEqual，`final={已经写好了。,m-h17b,turn77}`, commentary=['第一步旁白。'], reason='final' | ✅ |

### 3.2 M-1 必做形状 + emoji（全部通过）

| 探针 | 构造摘要 | 实测关键结果 | 判定 |
|---|---|---|---|
| M1-1 | turn81 assistant id `msg-m11` 文本「明早九点在三楼会议室集合。」；spoken `{sentenceId:'msg-m11', text:同, offsetChars:4}` | `final.text=完整整句`；`remembered=[{sentenceId:'msg-m11',text:'明早九点',source:'spoken'},{text:'明早九点在三楼会议室集合。',source:'final'}]`；`rememberedText='明早九点\n明早九点在三楼会议室集合。'` | ✅ |
| M1-2 | turn82 id `msg-m12` 文本「后天下午两点开始停电检修。」；spoken 同 id 但文本分别为「另一句已在别处播过。」（无 offset 与 offset99）、短前缀「后天下午两点」 | 三种均 `final.text=完整整句`，remembered 为对应 spoken 一条 + 完整 final 一条，rememberedText 两行 | ✅ |
| M1-3 | turn83 id `msg-m13` 文本「周五四点前提交材料。」；spoken 分别为同 id 无 offset、offset=10（等于长度）、offset=999、不同 id `s-83-1` 同文本 | 四种均 `final.text` 保留、`remembered=[{sentenceId:<对应id>,text:'周五四点前提交材料。',source:'spoken'}]`（只留一条、无重复 final） | ✅ |
| M1-4 | turn84 id `m-emoji84` 文本 `'A😀B🌈C'`（length 7）；spoken offset 1/2/3/5/6 及整句 offset7 | offset 1→`'A'`、2→`'A'`（回退不拆对）、3→`'A😀'`、5→`'A😀B'`、6→`'A😀B🌈'`；每条均 `isWellFormed()===true`，无孤立代理项，remembered 第二条为完整 final，rememberedText 为两行且 isWellFormed；offset7 → 只留一条整句 spoken | ✅ |

### 3.3 上轮探针回归与补充边界（R1–R19 共 21 组，全部通过）

上轮报告列出的 S-03/04/05、S-05b、steer、adv-1a..7、adv-6a..e、adv-2/3a/3b/4/5a/5b/5c/7、pure 全部重测（R1–R18，其中 R11a/b/c 拆开计 3 组）；R19 为额外补充边界；其中上轮判红的 H-1/M-1 形状（adv-1a/1b/5a/6c/6d）按修复后契约断言为 `final=null` 或保留 final，全部通过，adv-1c 正常收口不受影响。

| 探针 | 覆盖（上轮对应） | 关键断言/实测 | 判定 |
|---|---|---|---|
| R1 | S-03 纯文本 turn91 | final=`{在的，有什么需要我做的？,s03-ind,turn91}`, commentary=[], tools=[], replies=1, reason='final', remembered=[final] | ✅ |
| R2 | S-04 turn92 文本→call(search_logs, arguments含SECRET)→result(content含SECRET)→文本；输出 JSON 不含两种 SECRET | final=后文本 `m-r2b`、commentary=[前文本]、tools=[{search_logs,c-92},{'',c-92}]、replies=2、reason='final' | ✅ |
| R3 | S-05 仅工具 turn93 + spoken offset99 | final=null, reason='no-reply', commentary=[], replies=0, tools 2 条, remembered 仅 spoken；无 spoken 时 remembered=[]、rememberedText='' | ✅ |
| R4 | S-05b turn94 reasoning-delta / reasoning/message / assistant 仅 reasoning+空白 text（3 种 REASON_SECRET） | final=null, reason='no-text', commentary=[], replies=0, remembered=[], 输出不含任何 secret | ✅ |
| R5 | steer turn95 文本→user/message(plugin:steer)→文本 + spoken 首句 | final=后文本 `m-r5b`, commentary=[首文本], replies=2, remembered=[spoken(首句), final(后句)], rememberedText 两行 | ✅ |
| R6 | adv-1c turn96 正常工具收口 A→call(read_config)→result→B→completed | final=`m-r6b 配置正常，已经完成。`, commentary=[A], reason='final' | ✅ |
| R7 | adv-2 turn97 单消息 content=[reasoning,text,reasoning] 且 message.reasoning 带秘串 | final=`真正说出口的答复。`, commentary=[], replies=1，JSON 不含 `REASON_SECRET_R7` | ✅ |
| R8 | adv-3a turn98 content=[text '',text '   ',reasoning]+message.text 空白 | final=null, reason='no-text', replies=0, commentary=[] | ✅ |
| R9 | adv-3b turn99 content=[甲段,空,乙段] | final.text=`'甲段\n\n乙段'`, commentary=[], replies=1 | ✅ |
| R10 | adv-4 turn100 三 call（data.callId+抛错 arguments getter；message.toolCallId toolName=bash+抛错 message.content getter；data.call.name=grep+抛错 call.arguments getter）+三 result（message.toolCallId、data.callId、仅 message.source.callId；result/content getter 抛错）→后接人文本 | final=`m-r10 工具都跑完了，整理如下。`, tools 6 条顺序 `{read_file,c-direct-100},{bash,c-msg-100},{grep,c-callobj-100},{'',c-direct-100},{'',c-msg-100},{'',c-src-only-100}`；getter touched=0、不抛 | ✅ |
| R11a | adv-5a turn101 全 time=1000 seq1011..1014（text,result,text,call 尾随），乱序传入 | 正反 deepEqual；final=null, reason='before-tool-call', commentary=['先说的。','后说的。'] | ✅（修复后更新期望） |
| R11b | adv-5b turn102 全 time=2000 无 seq：text, call, text, result（最后文本在 result 前） | final=null, reason='before-tool-result', commentary=['工具前旁白。','收尾文本。'], replies=2 | ✅ |
| R11c | adv-5c turn103 全 time=3000 无 seq：text, call, result, text | final=`结尾一句。`, commentary=['开头一句。'], reason='final' | ✅ |
| R12 | adv-6a turn104 部分已播 offset4、不同 sentenceId | remembered=[spoken `'她说明天'`, final 整句], rememberedText=`'她说明天\n她说明天会下雨，记得带伞。'` | ✅ |
| R13 | adv-6b turn105 整句已播 offset=14、不同 id | remembered 只一条 spoken 整句，无 final 重复 | ✅ |
| R14 | adv-6e turn106 非法 offset：0 / '3' / NaN / Infinity / -2 | 全部跳过，remembered=[{text:'最终回答文本。',source:'final'}] | ✅ |
| R15 | adv-7 多轮 turn111 纯文本、112 旁白→call→result→收尾、113 仅工具；以及只靠 `turn/start..turn/end` 区间归属的 121/122 | {turn:111}→final 111 答复、commentary/tools 空；{turn:112}→final 112 收尾、commentary=[旁白]、tools 2；{turn:113}→final null、tools 2、reason no-reply；默认→turn113 final null；{turn:999}→turn999 final null no-reply；区间 {turn:121}→final `'第一百二十一轮区间答复。'` turn121；默认→turn122 final `'第一百二十二轮区间答复。'` turn122 | ✅ |
| R16 | pure turn131 深冻结 events/options，两次调用+篡改返回再调 | 两次 deepEqual、快照 JSON 不变、frozen 仍 true；r1 push/清空/改 final.text 后 r3 仍 deepEqual r2，且 commentary/remembered/final 引用不等；remembered 为 `'先看'`（offset2）、整句 spoken、final 三条 | ✅ |
| R17 | bad input/垃圾项防御 | undefined/null/'x'/42/{}/混合垃圾全部不抛且安全默认；缺 data tool 仍是 `{name:'',callId:null}`；混杂合法事件仍能判 final `'仍然可以判定。'`（turn null）；`classifyTurnSpeech(null,null).reason='no-reply'` | ✅ |
| R18 | L-1 形状兼容 turn141：非字符串 text 123+B / 仅 message.text / content+message.text（content 优先）/ 空 content+data.content 兜底 | final=`{data.content 兜底,m-r18-4,turn141}`, commentary=[`'123\nB'`,`'仅 message.text 兼容'`,`'正文优先'`], replies=4 | ✅ |
| R19 | 补充边界 turn151：全句已播为 final 的超集「前缀。收尾」（不同 id）与带尾随空格「收尾 」 | 前者 remembered 仅 spoken 超集（final 不单列）；后者因此被 includes 判覆盖，remembered 仅 `{sentenceId:'s-151-2',text:'收尾 ',source:'spoken'}`，不再产生上轮 `'收尾 \n收尾'` 重复 | ✅（行为观察见 §5 N-3） |

## 4. 变异负控记录（真做并恢复）

原文件 sha256：`92C46B48FCBA23BEB969697C16D4CFCDE37515D67A51CD26CFCEBA8B3E1C66226`。脚本 `%TEMP%\rev-m2-1b\mutate.mjs` 用 `Buffer` 读原始字节、精确单处替换、写入后先记变异 sha 再跑 `node --test tests/turn-vis.test.mjs`，`finally` 写回原始字节并验证 sha 与逐字节相等。两组之间及结束后都校验原 sha。

| 组 | 变异（对 `src/turn/vis.js`） | 变异后 sha256 | 测试结果（exit） | 变红用例 | 恢复校验 |
|---|---|---|---|---|---|
| a | 359 行 `const toolBarrier = Math.max(lastToolCallOrder, lastToolResultOrder)` → `const toolBarrier = lastToolResultOrder`（final 判据退回只比最后 `tool/result`） | `c6c27aa173c8d4769e2cc473564b76705b2664384adffef7c0ba490ebcf16740` | 24 tests / 21 pass / **3 fail** / 0 skipped（exit 1） | ①「H-1 尾部悬空 tool/call（无 result，error 收尾）：不把调用前文本当 final」②「H-1 尾部悬空 tool/call（aborted）：A→result→B→call(无 result)，final=null，B 进 commentary」③「H-1 同毫秒悬空调用：seq 定序后仍判 final=null（确定性）」 | ✅ sha 回到 `92c46b...c66226`，字节相等 true |
| b | 292–296 行合并循环 `if (!s.full) continue ... if (played === final.text || played.includes(final.text)) { covered = true; break }` → `if (s.sentenceId && s.sentenceId === final.messageId) { covered = true; break }`（去掉 full/文本覆盖判定，退回按 id 去重） | `65b615479ee3a96f1f11e6c3756841f1d658844b1fbea1c02422c1fdfa11750a` | 24 tests / 21 pass / **3 fail** / 0 skipped（exit 1） | ①「已播即算：spoken ∪ final 按文本全等/sentenceId 去重，offsetChars 不足时只计截断片段」②「M-1 部分已播且 sentenceId===final.messageId：截断片段与完整 final 都保留」③「M-1 同 id 整句已播但文本不同：final 仍保留；整句同文本才只留一条」 | ✅ sha 回到 `92c46b...c66226`，字节相等 true |

负控解读：a 组证明现有测试对「尾部悬空 call 必须阻断 final」有真实判别力（3 条 H-1 专用用例全红，不是只靠旧 S-05 用例）；b 组证明 M-1 两条专用用例在退回旧按 id 去重时必红（同时旧的去重用例也红，说明松绑行为被用例显式约束）。恢复后复跑：上表原 sha、子集 24/24、探针 32/32、全量 347 例 0 fail。

## 5. 新问题清单

### blocker / high / medium
- 无。

### low / 观察（均不阻塞 pass）
- **N-1（接口观察）`reason` 取值细分**：`src/turn/vis.js:363` 现在返回 `'before-tool-call'` 或 `'before-tool-result'`（旧实现/上轮报告观测为统一的 `'before-tool'`；本轮测试 120、245、480、500、553 已相应断言新值）。在 `dsh-plugin/lysmor-companion` 全仓 grep `before-tool|classifyTurnSpeech`：除 `src/turn/vis.js` 自身与 `tests/turn-vis.test.mjs` 外无任何 src、其它测试或文档消费者（`classifyTurnSpeech` 尚无生产调用方）。因此仓内无下游断言回归；但若外部验收脚本/未来接线按旧 `'before-tool'` 分支会不匹配，建议把 reason 取值表（`final` / `before-tool-call` / `before-tool-result` / `no-text` / `no-reply`）写进契约或接线处只判 `final` 对象。
- **N-2（上轮 L-1 残留，low）**：`src/index.js:87-92 messageTextOf(msg)` 仍不读 `msg.text` 与 `data.content`，与 `vis.js` 的兜底范围不同；当前无调用方，无线上影响，但接线写回若复用 `messageTextOf` 需先统一（见 §2 L-1）。
- **N-3（行为变化/契约观察，low）**：`mergeRemembered` 现在对**任意** `full===true` 的已播项按 `played === final.text || played.includes(final.text)` 判覆盖，不再看 sentenceId/消息归属；即更长的已播整句即使来自不同句子 id，只要包含 final 文本，就不再单列 `{source:'final'}` 条目（测试 587–590 和独立探针 R19 明确期望如此）。内容没有丢失（final 文本仍在 spoken 条目中），且带尾随空格的 spoken 也因此不再与 final 重复；但若下游记忆/审计需要以 `source:'final'` 单独成条，或不希望无关超集吞掉 final 条目，需要在接线前定契约。另：测试标题第 248 行仍写「按…sentenceId 去重」、第 112 行标题仍写「（before-tool）」而实际断言新 reason，属文字陈旧，不影响判据。
- **上轮其余低风险项**：L-2 的非法 offset 仍按既定契约静默跳过（测试 286–312 固化）；L-3（tools 无 phase/reasoning 不进 tools）、L-4（混合缺 time/seq 退化传入顺序）、L-5（多句已播 + final 可能重叠记录）在本轮未改动、非本次返工范围，未观察到新回归。

## 6. 范围与未覆盖

1. 本次仅复审 `src/turn/vis.js` 纯函数切片与 `tests/turn-vis.test.mjs`。`src/` 内除测试外仍无 `classifyTurnSpeech` 引用，`lib/turn/vis.js` 仍不存在（`lib/` 未重建），因此 S-03/S-04/S-05 的 `/voice/queue` 端到端行为、流式 work 态 commentary 不入队、grace/cut 时序都仍未验证，留待接线后按上轮 §6 建议验收。
2. 未对 `index.js` 或 `lib/` 做任何修改；上轮 L-1 跨模块一致性只在报告中作为 low 残留记录。
3. 所有独立探针、变异脚本与日志位于 `%TEMP%\rev-m2-1b\`（`probe.mjs`、`mutate.mjs`、`mutation-results.json`、`full-after.log` 等），仓库内仅新增本报告；未提交 git。
