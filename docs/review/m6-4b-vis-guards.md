# M6-4 返工复审报告：B-1 / M-1 / M-2（rev-m6-4b）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m6-4b（独立复审，非作者）
- 审查时间：2026-12-18 00:5x–01:3x（Asia/Shanghai）
- 审查对象：未提交工作树中的 [vis.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/vis.js>)（25,275 bytes）、[index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>)（316,351 bytes）M6-4 相关改动、[turn-vis.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/turn-vis.test.mjs>)（31 测试）、[speech-wiring.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/speech-wiring.test.mjs>)（38 测试）；对照上一轮报告 [m6-4-vis-guards.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m6-4-vis-guards.md>)、[m6-2-real-session-replay.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m6-2-real-session-replay.md>) 与设计 [2026-12-17-system-refactor.md](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §5.2、S-03/04/05/12。
- 硬约束：未修改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；变异负控期间对 `src/index.js` 的临时改写全部从原始字节备份恢复并校验 sha256/byteEqual；未提交 git。独立探针/变异/回放脚本与日志在仓库外未跟踪目录 `.out/m6-4b/`。
- 审查期间 lead 修改了 [speech-wiring.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/speech-wiring.test.mjs>) 的 cleanup 顺序（仅 LIFO，未改断言）；本报告已复核该修复并复跑全量。

## 0. 结论

**通过（approve）。** 上一轮 1 个 blocker（B-1）与 2 个 medium（M-1、M-2）均已按契约修复，并有独立探针、真实日志回放与变异负控支撑；未发现新的 blocker/high。全量聚合 10 红根因已定位为本卡新增测试的 `globalThis.fetch` stub 泄漏（非 `src` 回归），lead 已修复，复跑全量 `node --test tests/` 为 **848 tests / 847 pass / 0 fail / 1 skip（exit 0）**。

| 原问题 | 修复核对 | 独立证据 | 结论 |
|---|---|---|---|
| **B-1** completed 超长 final 写回丢失 | completed 超长保留 `final`（`speakable:false`、`speechBlockReason:'oversize'`、`reason:'oversize'`），`remembered/rememberedText` 含全文；index 发 `work/final` 后按 `speakable===false` 跳过朗读；写回用 `rememberedText`（outbox 既有 32k 截断） | 纯探针 19/19；真 apply 探针 13/13（20000 入队；20001/50000 不入队且写回；max-tokens 小/500k 不写回；DSML 纯残片 null；DSML+100 字剥后入队/写回）；真实日志 15/15 completed 超长均保留 final、speakable=false、block=oversize、remembered 全文、含 user（主会话 1 条）；变异 a 红 1 条 B-1 用例 | **已关闭** |
| **M-1** 流式队列在失败/中止轮未清 | `turn/end` reason∈{max-tokens,error,aborted,interrupted} 调 `abortSpeechForFailedTurn`：清 `pending/graceTimer/streamSpeech`、该轮 `queuedBySession`、`spokeTurns`，有在途/已入队时 `cutSpeech`+`speech/cut`；保留 `spokenByTurn` | 真 apply 探针：四种 reason 均清队列/cut/清 streamSpeech、已播句写回（max-tokens/error source=text；aborted/interrupted source=stop 且 afterStop +1）；completed 轮不误清；S-12 无语音 aborted 工具轮仍 source=stop 写回；变异 b 红 2 条 M-1 用例 | **已关闭** |
| **M-2** DSML 剥除过度贪婪 | 标记正则收紧（尖括号全/半角单双竖线；裸标记需双竖线或单竖线+invoke/calls/parameter 关键字）；只删 DSML 块/标签/裸标记；占位符不单独删除；不折叠空行/不删行尾空白；仅外层 trim；23/24 阈值；表格 `|DSML|工具|` 与短语法说明不误伤 | 纯探针 19/19：正文逐字符保真（`[Compressed]`、`[empty or unavailable content]`、4 连空行、行尾空格、块内占位符随块删除、正文占位符保留）、表格/普通 DSML 单词/短裸标记说明保留为普通 final、全/半角单双竖线纯残片判 null、23/24 边界（空白与占位符不计）、`maxFinalChars<1/0.5` 回落 20000 | **已关闭** |
| 全量聚合 10 红 | 新增 speech-wiring M-1 error/done 测试嵌套两次 `setupSpeech`，cleanup 顺序导致 `globalThis.fetch` 回写成旧 stub；lead 改 LIFO（sDone 先、sErr 后） | 追踪 `fetch` setter 定位到 `speech-wiring.test.mjs:94/989/990/1014/1015`；显式 52 文件（进程隔离）848/847/0/1；全量单独跑 10 红文件均绿；lead 修复后全量 848/847/0/1 exit 0 | **已修复，不阻塞本卡** |

## 1. B-1 复核（completed 超长保留 final，只跳过朗读）

### 1.1 实现核对

- [vis.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/vis.js>)：`textForFinal.length > maxFinalChars` 且非 max-tokens 时构造 `final={text,messageId,turn,speakable:false,speechBlockReason:'oversize'}`，`reason='oversize'`，`commentary` 只含此前 assistant（不含该 final）；普通 final 带 `speakable:true`；`mergeRemembered` 仍按 `final.text` 生成 `remembered`/`rememberedText`（含全文）。max-tokens 仍走 `incomplete-max-tokens` → `final=null`；`allowIncomplete===true` 放行的超长输出仍 `reason='oversize', final=null`（不写回）。
- [index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>) turn-stopping：先发 `work/final {chars, turn}`，再 `if (vis.final.speakable === false) return`，不入队、不切句；`writebackTurn` 用 `vis.rememberedText` 作为 assistant，写入 outbox 时沿用既有 `slice(0, 32000)` 上限；`!stopMode && !vis.final && !assistant` 的跳过条件不会命中（`vis.final` 非空）。

### 1.2 独立探针与回放

| 场景 | 纯函数（classifyTurnSpeech） | 真 apply index（独立 harness） |
|---|---|---|
| completed 20000 字 | `reason=final, speakable=true, rememberedText=全文` | 入队 >0 条（turn=1）；`work/final {turn:1,chars:20000}`；outbox 1 条 assistant 全文 20000、user 保留、source=text |
| completed 20001 字 | `final` 非空、`speakable=false`、`speechBlockReason=oversize`、`remembered/rememberedText=全文`、`commentary` 只含前一条 | 队列 0 条；`work/final {turn:2,chars:20001}`；outbox 1 条 assistant 全文 20001 |
| completed 50000 字 | 同上（final 保留、speakable=false、remembered 全文） | 队列 0 条；`work/final {turn:3,chars:50000}`；outbox 1 条 assistant 长度 32000、为全文前缀 |
| max-tokens 小输出 | `final=null, reason=incomplete-max-tokens, remembered=[]` | 队列 0、work/final 0、outbox 0 |
| max-tokens 500k | `final=null, incomplete-max-tokens`；`allowIncomplete:true` 仍 `oversize/null` | 队列 0、work/final 0、outbox 0 |
| DSML 纯残片（探针样本 36 字符） | `final=null, reason=dsml-tool-call` | 队列 0、work/final 0、outbox 0 |
| DSML + 100 字正文 | 剥除后 `final.speakable=true, text=正文` | 入队文本拼接=剥除后正文 100 字（不含 DSML）；`work/final {chars:100}`；outbox assistant=正文 |
| maxFinalCharsOf | `0, 0.5, -1, 'bad', NaN, Infinity, null` 均回落默认 20000（20000 final / 20001 oversize）；`maxFinalChars:1` 时 1 字 final、2 字 oversize；`'100'` 可用 | — |

真实日志回放（只读，当前 349 会话 / 762 turn，较上一轮 347/758 有增长）：

- **7/7 max-tokens → final=null, reason=incomplete-max-tokens, remembered=0**（长度 317,280–510,105）。
- **16/16 DSML 旧 final → final=null, reason=dsml-tool-call, remembered=0**（旧长度 32–88；含 6 个主会话轮）。
- **15/15 completed 超长（>20000，20,695–163,181 字，合计 586,652，主会话 1 条 turn3 39,412 字）→ final 非空、speakable=false、speechBlockReason=oversize、rememberedText===final.text、remembered 含 source=final 全文、15/15 有非 plugin user 消息**；新 reason 分布 `oversize=15` 且全为 completed；`oldNull→newFinal=0`、`CHANGED_SAME_FINAL=0`、`oldFinal→newNull` 仅 DSML 16 + incomplete 7。
- 说明：outbox 既有 32k 上限使 6 条 >32000 字（38,506–163,181）写回为前 32000 字前缀；user 消息完整保留。按本卡验收口径（写回含该文本、≤32k 或注明截断）可接受；若产品要求全文记忆需另开卡调整 outbox 上限。

### 1.3 变异 a（真做并恢复）

- 备份原字节：`.out/m6-4b/index.orig.js`，原 `src/index.js` sha256 `15B5CDBEB4C370FE69CF263D03593B1C028E93EDD51309D90805BEB9FDA47317`（316,351 bytes）。
- 变异：`if (vis.final.speakable === false) return` → `if (false && vis.final.speakable === false) return`；变异后 sha256 `2FA8B4DA268040AD71D1D7561B7CBED221D3907A6A17BB748EC53DAF4FC61F99`（316,360 bytes）。
- 结果：`node --test tests/turn-vis.test.mjs tests/speech-wiring.test.mjs` → **69 tests / 68 pass / 1 fail**；红：`M6-4 B-1 completed 20001 字：保留写回但不可朗读；work/final 照发；20000/8000 字仍可朗读`（20001 字被入队）。
- 恢复：byteEqual=true，sha256 回到 `15B5CDBEB4C370FE69CF263D03593B1C028E93EDD51309D90805BEB9FDA47317`；恢复后复跑子集 69/69 绿。

## 2. M-1 复核（失败/中止轮清理流式朗读队列）

### 2.1 实现核对

- `abortSpeechForFailedTurn(sid, turn)`（index.js）：`cancelSpeechStream(sid)` 清 `pending`/`graceTimer` 并移除 `streamSpeech`；删除 `queuedBySession` 中 `speechTurnKey(info.turn)===tk` 的项；`spokeTurns` 仅在 turn 匹配（或 null）时删除；`speakQueue` 存在普通文本项或当前流已 `spoke/queued` 时执行 `cutSpeech` 并发布一次 `speech/cut`；`spokenByTurn` 未触碰。
- `turn/end` 处理器兼容 `data.reason` 字符串或 `{kind}`；对 `max-tokens/error/aborted/interrupted` 先调用 `abortSpeechForFailedTurn`，再对 aborted/interrupted 调用既有 `handleAbortedTurn`（source=stop 写回 + afterStop 滞留补唤醒）。`completed` 不进入清理；S-12 写回路径未被改写。

### 2.2 独立探针（真 apply）

对 max-tokens / error / aborted / interrupted 各用独立会话，流式先入队第一句（已播回报整句）与第二句（未播），再发 `turn/end`：

| 检查 | max-tokens | error | aborted | interrupted |
|---|---|---|---|---|
| `streamSpeech.has(sid)===false` | ✅ | ✅ | ✅ | ✅ |
| 队列无文本项、含 `cut:true`、`speech/cut` 恰好 +1 | ✅ | ✅ | ✅ | ✅ |
| 该轮 `queuedBySession` 清零、`spokeTurns` 清除 | ✅ | ✅ | ✅ | ✅ |
| 已播句写回 outbox（assistant=已播句，不含未播句） | ✅（source=text） | ✅（source=text） | ✅（source=stop） | ✅（source=stop） |
| 已播账本保留供写回 | 轮末前保留 ✅ | 轮末前保留 ✅ | 写回消费 ✅ | 写回消费 ✅ |
| `afterStopCalled` +1 | — | — | ✅ | ✅ |

补充：`completed` 轮 turn/end 后队列文本数不变、无新增 cut 项/事件、`streamSpeech` 保留；S-12 aborted 工具轮（无语音、final=null）仍写回 `source=stop`、user 保留、assistant='' 且 afterStop +1。

### 2.3 变异 b（真做并恢复）

- 变异：把 `if (kind === 'max-tokens' || kind === 'error' || kind === 'aborted' || kind === 'interrupted') {` 改为 `if (false && (kind === ...)) {`（仅禁用 `abortSpeechForFailedTurn` 调用，保留 `handleAbortedTurn`）；变异后 sha256 `0BAF923ABE32B0F4B52BACF2A1158706D855222E43253B632E439FAFEEA47C40`（316,362 bytes）。
- 结果：69 tests / **67 pass / 2 fail**；红：`M6-4 M-1 流式已入队 + turn/end(max-tokens)：清未播队列/streamSpeech，已播仍写回`、`M6-4 M-1 turn/end(error) 同样清流式队列；completed 轮不误 cut`。
- 恢复：byteEqual=true，sha256 回到 `15B5CDBEB4C370FE69CF263D03593B1C028E93EDD51309D90805BEB9FDA47317`；恢复后子集 69/69 绿。

### 2.4 低风险观察（不阻塞）

- `hadQueued` 检查的是该 sid 的整个 `speakQueue`（任意普通文本项），未按失败轮过滤：若上一 completed 轮的队列语音尚未播完，而新轮在开口前即 error/max-tokens，也会 `cutSpeech` 打断上一轮。是否属于预期“新轮失败即停播”可产品确认；建议若需精确化，按该轮 `cur.queued`/`queuedBySession` 过滤。
- `queuedBySession` 清理按 `turn/end` 的 turn key 匹配；若流式帧 `start` 不带 turn 导致 `cur.turn=null`，该轮已入队项记在 `'na'` 下不会被此循环删除（但 `cutSpeech` 仍清空 `speakQueue`）；同时已播账本会落在 `'na'`，该轮写回按数字 turn 查不到。现有用例与宿主流式帧均带 turn（`start(attemptId, turn)`），属低残留；建议补一条 start 不带 turn 的回归或按 turn/end 兜底。

## 3. M-2 复核（DSML 只剥片段、正文保真）

### 3.1 实现核对

- 标记：尖括号标签要求 `[｜|]+DSML[｜|]+`（全/半角、单/双竖线）；裸标记为双竖线紧邻 DSML（`[｜|]{2}DSML[｜|]{0,2}` 或 `DSML[｜|]{2}`），或单竖线 + `invoke/calls/parameter/tool_calls/function_calls` 关键字。`|DSML|工具|`、`| DSML |` 不命中；纯英文 `DSML` 不命中。
- `stripDsmlMarkup`：依次删 `DSML_BLOCK_RE`（开闭标签整块）、`DSML_TAG_RE`（单个标签）、`DSML_BARE_RE`（裸标记），最后 `.trim()`；不再全局删除占位符，不做 `[ \t]+\n` 或 `\n{3,}` 规范化，不删行尾空白。正文占位符保留；DSML 块内占位符随整块删除。
- 阈值 `DSML_MIN_RESIDUAL_CHARS=24`，按剥除后非空白 UTF-16 code unit 计，占位符不计入；`structural`（标签/带关键字裸标记）残渣 <24 → `dsml-tool-call`，≥24 → 用剥除后正文为 final；非 structural 裸标记：残渣 0 → 拒判，≥24 → 剥除后正文，0<残渣<24 → 保留原文为普通 final（短语法说明不误拒）。
- `maxFinalCharsOf`：仅有限数字且 `>=1` 才 `Math.floor`，否则回落默认 20000（修复上一轮 L-3）。

### 3.2 独立探针结果

| 检查 | 结果 |
|---|---|
| 全/半角单双竖线标签与裸标记识别（8 变体） | ✅ 全部 `looksLikeToolCallMarkup=true` |
| `DSML` 单词、`DeepSeek DSML format`、`|DSML|工具|`、`| DSML |`、表格、短裸标记说明、空串 | ✅ 全部 false |
| 正文保真：`[Compressed]`、`[empty or unavailable content]`、`第一段正文。   \n\n\n\n第二段`、行尾空格 | ✅ 剥除后与预期逐字符全等；占位符保留；多空行/行尾空白保留 |
| 块内占位符/工具参数随 DSML 块整块删除，前后正文原样 | ✅ |
| 表格 `|DSML|工具|` / 普通 `DSML` / `DSML｜｜ 是工具调用标记` | ✅ 均为普通 final、speakable=true、文本不被改写 |
| 半角/全角纯残片（含 `||DSML||`、`<|DSML| calls>` 等） | ✅ 均 final=null、dsml-tool-call |
| 23/24 阈值（含空白不计：12+11 字+空白 → null；占位符不计：23 字+占位符+标签 → null；24 字+占位符+标签 → final 且保留占位符） | ✅ |
| 短语法说明含尖括号标签（`示例：</｜｜DSML｜｜ invoke>`） | ⚠️ 仍 `dsml-tool-call`（残渣 <24）；长说明（含标签）为 final 但示例标签被剥除。见 §3.3 |

### 3.3 低风险说明

- 短语法说明若含**真实尖括号标签**（如 `示例：</｜｜DSML｜｜ invoke>`）仍按残渣 <24 保守拒判；较长说明（如“在回复里看到 `</｜｜DSML｜｜ invoke>` 标签说明…”）判 final 但示例标签按“DSML 标签”被剥除。裸双竖线短说明（`DSML｜｜ 是工具调用标记`）已按测试与探针保留为普通 final。这与“只剥除 DSML 块/标签/裸标记、残渣 <24 拒判”的新契约一致，故不阻塞；若产品要求“含标签的语法说明也原样保留”，需另加启发式（本卡范围外）。

## 4. 测试执行与全量聚合 10 红归因

### 4.1 测试结果

| 命令/范围 | tests | pass | fail | skipped | 备注 |
|---|---|---|---|---|---|
| `node --test tests/turn-vis.test.mjs` | 31 | 31 | 0 | 0 | 单文件 |
| `node --test tests/speech-wiring.test.mjs` | 38 | 38 | 0 | 0 | 单文件（含 lead 修复后） |
| 指定 5 文件子集（turn-vis、speech-wiring、runtime-apply、interrupt-note、m5-wiring） | 113 | 113 | 0 | 0 | 6.64s；恢复后复跑仍绿 |
| `node --test tests/`（修复前第 1 次） | 848 | 834 | **13** | 1 | 36.2s；10 条 fetch 泄漏红 + 3 条 interjection-order 时序红 |
| `node --test tests/`（修复前第 2 次） | 848 | 837 | **10** | 1 | 35.3s；稳定 10 红 |
| 显式列出全部 52 个 `tests/**/*.test.mjs`（每文件独立进程） | 848 | 847 | **0** | 1 | 18.9s；证明 src 无回归、无跨文件污染 |
| 失败文件单独跑：bridge 9/9、workbench 7/7、protocol-held 23/23、section 16/16、interjection-order 36/36、context-wiring 21/21 | — | 全部通过 | 0 | — | 单文件隔离 |
| **lead LIFO 修复后** `node --test tests/` | **848** | **847** | **0** | **1** | **exit 0，50.98s；`not ok` 0 条** |

### 4.2 10 红根因（已实证）

- [tests/index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/index.js>) 是 `node --test tests/` 的入口，**静态 import 全部 52 个测试文件在同一进程执行**；显式传文件列表则 Node 按文件隔离进程（因此 52 文件显式运行 0 fail）。
- 用 `--import .out/m6-4b/trace-fetch.mjs` 拦截 `globalThis.fetch` setter 记录赋值栈，发现首个“未配对的 stub 赋值”位于 [speech-wiring.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/speech-wiring.test.mjs>) 新增的 `M6-4 M-1 turn/end(error) 同样清流式队列；completed 轮不误 cut` 测试：第 989 行 `setupSpeech`（sErr）先捕获真实 fetch 并安装 stub；第 990 行 `setupSpeech`（sDone）在 sErr 尚未 cleanup 时又捕获 `oldFetch = sErr 的 stub`；finally 原顺序先 `sErr.env.cleanup()`（恢复真实 fetch）再 `sDone.env.cleanup()`（把全局 fetch 回写成 stub）。trace 对应：第 93 行 SET stub @ speech-wiring:94/989 → 第 94 行 SET stub @ 94/990 → 第 95 行 SET REAL @ 1014 → 第 96 行 SET STUB @ 1015。
- 该测试为全量日志第 **579** 条，之后所有依赖真实 `fetch` 的测试全部命中 stub：bridge（#690–693 `sendStreaming` 连接立即失败 `connect_timeout: ECONNREFUSED (test stub)`、#695 工具路由 endpoint discovery 失败）、workbench（#700 `/workbench` 期望 source=endpoint 实得 file；#703 `/panel` 生命状态缺失）、protocol-held（#831/#832 期望 version 实得 unreachable）、section（#834 真实生命状态失败）。与日志中 10 条 `not ok` 完全对应。
- 结论：**10 红由本卡新增测试的 cleanup 顺序造成（测试代码缺陷，非 B-1/M-1/M-2 的 src 实现回归，也不影响三问题修复结论）**；但修复前会阻塞全量验收。第 1 次额外 3 红（interjection-order N-2/N-3/N-5，期望 none 实得 steered）在第 2 次与修复后全量均未复现，单文件 36/36 通过，属时序敏感 flake（与本卡 M6-4 无关）；lead 提到的 context-wiring `6!==1` 本轮未复现（单独 21/21、各次全量均通过）。

### 4.3 对 lead 修复的复核

- diff：仅将 speech-wiring.test.mjs 该用例 `finally` 中 `sErr.env.cleanup(); sDone.env.cleanup()` 改为 `sDone.env.cleanup(); sErr.env.cleanup()`（LIFO），并加注释；无断言改动。
- 合理性：sDone 的 `oldFetch` 是 sErr 的 stub，先恢复 sDone 会把全局设为 stub，再由 sErr 的 `oldFetch`（真实 fetch）覆盖为真实 fetch；顺序正确，且保持“后加载先清理”的通用 LIFO 约定。复跑全量 848/847/0/1 exit 0，确认修复有效；不影响 B-1/M-1/M-2 的判定。

## 5. 变异负控记录

| 组 | 原 sha256（index.js，316,351 bytes） | 变异后 sha256 | 测试结果 | 恢复校验 |
|---|---|---|---|---|
| a) 去掉 `speakable===false` 朗读闸门 | `15B5CDBEB4C370FE69CF263D03593B1C028E93EDD51309D90805BEB9FDA47317` | `2FA8B4DA268040AD71D1D7561B7CBED221D3907A6A17BB748EC53DAF4FC61F99`（316,360 bytes） | 69 tests / **68 pass / 1 fail**：B-1 completed 20001 用例红 | byteEqual=true；sha 回到 `15B5…7317`；子集 69/69 绿 |
| b) 禁用 `abortSpeechForFailedTurn` 调用 | 同上 | `0BAF923ABE32B0F4B52BACF2A1158706D855222E43253B632E439FAFEEA47C40`（316,362 bytes） | 69 tests / **67 pass / 2 fail**：M-1 max-tokens 与 error 两条用例红 | byteEqual=true；sha 回到 `15B5…7317`；子集 69/69 绿 |


## 6. 残留问题/建议（均为 low，不阻塞）

1. **L-1（继承上一轮 L-2）**：`maxFinalChars` 仍只通过 `classifyTurnSpeech` 的 options 暴露，index 生产调用不传、config 无字段；生产固定 20000。B-1 修复后超长只影响朗读、不影响写回，故可接受；若需运营调阈值可后续接入 config。
2. **L-2**：outbox 既有 32k 截断使 6/15 条真实 completed 超长（>32,000，最大 163,181）写回为前 32,000 字；user 消息完整、vis/remembered 全文保留。按本卡口径（≤32k 或注明截断）通过；若要“全文入记忆”需另立卡调整 outbox 上限。
3. **L-3**：`abortSpeechForFailedTurn` 的 `hadQueued` 未按失败轮过滤，可能在新轮失败且自身未开口时切断上一 completed 轮仍在队列中的语音；建议按该轮 queued 项过滤（或明确接受“失败即停播”）。
4. **L-4**：流式帧若不带 `turn`（`cur.turn=null`），`queuedBySession` 清理按 turn key 匹配不到 `'na'` 项、已播账本落 `'na'` 与该轮数字 turn 写回不匹配；`cutSpeech` 仍清空 `speakQueue`。建议补无 turn start 帧回归或兜底。
5. **L-5**：含真实尖括号 DSML 标签的短语法说明（残渣 <24）仍判 `dsml-tool-call`；长说明保留 final 但示例标签被剥除。符合新契约，记录为语义边界。
6. **L-6**：全量聚合第 1 次出现 interjection-order N-2/N-3/N-5 3 条时序红（后续未复现，单文件 36/36），建议相关卡关注时序稳定性；非本卡 M6-4 改动。
7. **L-7（测试基建）**：`tests/index.js` 单进程聚合使任意测试的 `globalThis.fetch` 泄漏都会污染后续文件；建议测试 helper 用 `try/finally` + 保存/恢复断言或 after 钩子自检全局 fetch，降低同类问题复发。

## 7. 文件快照与证据路径

- 审查结束时（lead LIFO 修复后）sha256：
  - `src/turn/vis.js`：`F0AA3363662A8FCE20987D7CD82B8173B69E332D62F5732DA10330E5FE680CCA`（25,275 bytes）
  - `src/index.js`：`15B5CDBEB4C370FE69CF263D03593B1C028E93EDD51309D90805BEB9FDA47317`（316,351 bytes；与变异前一致）
  - `tests/turn-vis.test.mjs`：`A959B6401B3AB66ADB0341826F7C1B3C73C752BC661809237DF246957E5F40D5`（48,657 bytes）
  - `tests/speech-wiring.test.mjs`：`73C37429EC40751DA56E509FFEB1A79B95892B9CDDB1797817EAD105FD9561B9`（67,180 bytes，含 lead LIFO 修复）
- 独立探针与证据（仓库外未跟踪目录，均在 `.out/m6-4b/`）：
  - `probe-pure.mjs` / `pure.log`（19/19 通过）
  - `probe-harness.mjs` / `harness.log`（13/13 通过，真 apply index.js）
  - `replay.mjs` / `replay-run.log`（349 会话 / 762 turn 真实日志回放）
  - `replay-oversize.mjs` / `replay-oversize.log`（15/15 completed 超长核验）
  - `mutate.mjs`、`mut-a.log`、`mut-b.log`、`index.orig.js`
  - `trace-fetch.mjs` / `fetch-trace.log`（fetch stub 泄漏归因）
  - `full-1.log`、`full-2.log`、`full-3.log`、`full-explicit52.log`、`full-explicit.log`
