# M6-4 审查报告：vis.js 真实数据护栏（H-1 / H-1b / L-1）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查者：rev-m6-4（独立审查，非作者）
- 审查时间：2026-12-18 00:39–01:20（Asia/Shanghai）
- 审查对象：[vis.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/turn/vis.js>)（494 行，较上版 +128）、[turn-vis.test.mjs](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/tests/turn-vis.test.mjs>)（30 测试；新增 6 例 M6-4）、[index.js](</D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion/src/index.js>) 轮末朗读/写回与流式钩子（只读核对；index 的未提交改动仅为 M6-1 X3 的 t0/seq/reorderWindowMs，非 M6-4）。
- 设计依据：[2026-12-17-system-refactor.md](</D:/DSH-PLUGIN/Lysmor/docs/research/2026-12-17-system-refactor.md>) §5.2（828–856）、§8 S-03/04/05（1191–1193）；[m6-2-real-session-replay.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m6-2-real-session-replay.md>) §3.5、§6（H-1/H-1b/L-1）、§7 建议 4；[m2-1b-vis.md](</D:/DSH-PLUGIN/Lysmor/docs/review/m2-1b-vis.md>)。
- 硬约束：未改 `src/`、`tests/`、其它 `docs/`（仅新增本报告）；变异负控期间对 `src/turn/vis.js` 的临时改写全部从原始字节恢复并校验 sha256/byteEqual；未提交 git。独立探针/变异/回放脚本在仓库外未跟踪目录 `.out/m6-4/`（不属 src/tests/docs）。

## 0. 结论

**needs_revision（不通过，待修 1 个 blocker）**。

vis.js 的 H-1（max-tokens 结束原因）、H-1b（DSML 残片）与 L-1（header 定序容错）实现与单测本身正确：7/7 真实 max-tokens 轮、16/16 真实 DSML 残片轮均不再判 final，L-1 真实日志 header 问题已消除，API 返回形状兼容，`allowIncomplete` 未被下游滥用。

但超长护栏（默认 `maxFinalChars=20000`）把 **15 个真实 `turn/end completed` 的正常长报告轮**判为 `final=null, reason='oversize'`；由于 `index.js` 的轮末朗读与写回都以 `vis.final` 为闸门，这 15 轮（含 1 个主会话轮，20,695–163,181 字符，合计 586,652 字符，占 completed final 字符数约 29.3%）**既不朗读也不写回 outbox，连该轮用户消息一起丢失**。这违反设计 §5.2「写回 = 已播句子 ∪ 轮末 final / 说过的话都记得」与 S-03，属于数据丢失/记忆遗漏，合并前必须修（见 B-1）。

| 检查项 | 结果 |
|---|---|
| 指定子集 `node --test tests/turn-vis.test.mjs tests/speech-wiring.test.mjs` | **tests 64 / pass 64 / fail 0 / skipped 0**（exit 0；变异恢复后复跑仍 64/64） |
| 全量 `node --test tests/` | **tests 823 / pass 822 / fail 0 / skipped 1 / cancelled 0 / todo 0**（exit 0，52.6s；一次绿，无瞬时红无需重跑；并行会话当时在改 say/client/progress/config 等） |
| 独立探针（直调 `classifyTurnSpeech`/`looksLikeToolCallMarkup`） | **12 组 / 12 通过 / 0 失败**（含 max-tokens、长度 19999/20000/20001、DSML 全/半角变体与 23/24 阈值、header 容错、纯函数） |
| 独立探针（真加载 index.js + 真 apply + 真路由） | **9 场景 / 9 通过 / 0 失败**（朗读队列、work/final、outbox 写回；含 max-tokens 小/500k、completed 20001/20000、DSML 纯/嵌正文、流式已播/未播） |
| 真实日志回放（只读，当前 347 会话 / 758 turn） | 7/7 max-tokens → null（`incomplete-max-tokens`）；16/16 DSML → null（`dsml-tool-call`）；15/15 completed 长报告 → null（`oversize`，写回丢失）；旧 final 601 → 新 563；无旧 null 变 final、无同 final 文本被改写 |
| 变异负控（2 组，真做并恢复） | a) 去掉 max-tokens 护栏：30 测试 **28 pass / 2 fail**（两条 max-tokens 用例红）；b) 去掉 DSML 护栏：30 测试 **28 pass / 2 fail**（两条 DSML 用例红）；恢复后 vis.js sha 回到 `5B7E3F…AE168E`、byteEqual=true |
| 文件快照（审查结束） | vis.js `5B7E3FC03837671FDDA0B961DEFD880AE7793D8D18765CE4E2B68278B4AE168E`（494 行）；turn-vis.test.mjs `2080D19760132DA3E05FEA10BA5C7714D789E4E9306AAA1C50A2C24FC1F3554D` |

## 1. 设计对照与代码核对

### 1.1 H-1 max-tokens

- 实现：`endReasonKindOf()`（vis.js 217–231）只对 `type==='turn/end'` 取 `data.reason`：支持字符串、对象 `{kind}`/`{type}`/`{reason:string}`/`{reason:{kind}}`、以及 `data.kind` 兜底；`incompleteMaxTokens = selected.some(... === 'max-tokens')`（416）；主判定 `else if (incompleteMaxTokens && opts.allowIncomplete !== true)`（443–447）→ `final=null`、`reason='incomplete-max-tokens'`、全部 assistant 文本进 `commentary`，`remembered` 仅含 `spoken`（mergeRemembered 只并 final=null）。
- `allowIncomplete` 只有严格 `=== true` 放行（443）；`1`/`'true'`/`{}` 等仍拒绝（独立探针 A2）；放行后仍走超长/DSML/工具屏障判定，500k 输出即使 `allowIncomplete:true` 仍被 `oversize` 拒绝。全仓 grep：`allowIncomplete` 只出现在 vis.js 与 turn-vis.test.mjs；`index.js` 两处 `classifyTurnSpeech` 调用（2450–2452、2553–2555）都只传 `{spoken, turn?}`，**未被滥用**。
- 真实回放：7/7 `turn/end max-tokens` 轮（`05382a27` 332,650 / `d81435a2` 317,280 / `5a13b73c` 510,105 / `3794fc72` 380,193 / `3a0f36cf` 431,226 / `85f8f267` 395,862 / `8aa6c75d` 321,762 字符，全部为子代理 `isMain=false`）均为 `final=null, reason='incomplete-max-tokens', remembered=0`，commentary 保留 1–22 条。小输出截断轮同样不判 final（A1）；completed 正常轮不受影响（A3）。
- 说明：仅精确匹配 `'max-tokens'`；DSH 宿主 agent-loop 源码确认 `turnEnds = { kind: 'max-tokens' }`，拼写一致。

### 1.2 超长护栏（maxFinalChars）

- 默认 `DEFAULT_MAX_FINAL_CHARS = 20000`（186），按 UTF-16 code unit `String#length` 计；`>` 阈值才拒（456），`=20000` 仍 final；`maxFinalCharsOf`（233–237）支持有限数字/数字字符串并向下取整，非法/非正数回落默认 20000。
- 独立探针 B1/B2：19999/20000 → final，20001 → `final=null, reason='oversize'`、全文进 commentary、remembered 空；emoji 按 UTF-16（10,000 个 emoji=20,000 放行，+1 ASCII 拒）；`maxFinalChars:100` 时 100 final/101 oversize；`maxFinalChars:'100'` 容错；升高到 30000 放行 25,000；`'bad'/0/-5/NaN/Infinity` 回落默认。
- 边界注意（低）：`maxFinalChars:0.5` 被 floor 成 0，任何非空文本都会 oversize；建议拒绝非整数或下限 1（见 L-3）。
- **下游接线问题（B-1）**：`index.js` 两处调用都不传 `maxFinalChars`，也没有配置项暴露；生产固定 20000。`turn-stopping` 在 `!vis.final || !vis.final.text` 时直接 return（2457），不发 `work/final`、不入队；`writebackTurn` 把 `assistant = vis.rememberedText`（2558），无 spoken 时为空，随后 `!stopMode && !vis.final && !assistant` 直接 `skipped:'no-final'`（2592–2595）。因此 completed 长报告既不朗读也不写回。

### 1.3 H-1b DSML

- 标记正则 `/[｜|]DSML|DSML[｜|]/i`（191）要求竖线紧邻 DSML，普通英文 `'DSML'`、`'DeepSeek DSML format'`、`'DSML 是一种格式'` 不误伤（C2 验证）；全角/半角、单/双竖线、闭合/开标签、裸标记、占位符变体均识别（C1）。`looksLikeToolCallMarkup` 非字符串返回 false，新增导出不破坏原 API。
- 剥除（203–210）：先删 `DSML_BLOCK_RE` 整块，再删 `DSML_TAG_RE` 标签、`DSML_BARE_RE` 裸标记与 `[empty or unavailable content]`/`[compressed]` 占位符，再做 `[ \t]+\n` 与 `\n{3,}` 规范化并 trim。
- 阈值：`DSML_MIN_RESIDUAL_CHARS=24`，按剥除后非空白 UTF-16 code unit 计（213–215、464）；独立探针 C3 验证 1/8/23 非空白 → null，24/25 → final，空白不计入。真实 16 条 DSML final 剥除后残渣均为 0（纯闭合标签/占位符，旧长度 32–88），全部 `dsml-tool-call`，所以 24 阈值在真实数据上未被“卡边界”检验，属于保守经验值。
- 长正文嵌标记：C2 用 6 种变体（含两个独立 DSML 块夹正文）验证剥除后 `final.text` 与原文正文完全相等，消息 id/turn 保留，`commentary=[]`，`remembered` 为剥除后正文；S7 真 apply 验证队列与 outbox 均为剥除后的正文（116 字符，不含 DSML）。真实日志中旧 final 含 DSML 的 16 轮全部是纯残片（无“正文+标记”混合样本），故真实回放无“剥除后保留 final”的案例。
- **过度剥除/正文保真问题（M-2）**：独立探针 C4 发现当文本含 DSML 标记时，`stripDsmlMarkup` 还会：① 删除正文中合法的 `[Compressed]` / `[empty or unavailable content]` 占位符；② 把正文中 3+ 连续换行折叠为 2、删除行尾空白（探针样本 67→43 字符）；③ 把 Markdown 表格紧贴写法 `|DSML|工具标记|` 当标记删掉（`looksLikeToolCallMarkup` 为 true，输出变成 `工具标记|`）；④ 短文本讨论 DSML 语法（如“在回复里看到 `</｜｜DSML｜｜ invoke>` 标签…”）会丢掉示例标签，若剩余非空白 <24 会被判 `dsml-tool-call`。真实 16 条均为纯残片，未受影响；但合成探针证明剥除并非只删工具调用标记。
- 正则假设：DSML 标签/块内不含 `<`/`>`；`DSML_BLOCK_RE` 会删掉开闭 DSML 标签之间的一切内容（对工具参数块是预期行为，但若正文夹在 DSML 块内也会被删）。

### 1.4 L-1 orderEvents header 容错

- 实现（148–179）：先过滤出至少带有限 `time` 或 `seq` 的 `comparable`；`comparable` 为空直接返回；若所有 comparable 都有 time 按 `(time, 同毫秒 seq, 原 index)`；否则若都有 seq 按 `(seq, 原 index)`；排序结果回填到 comparable 原槽位，无 time/seq 的 header 保留传入槽位，不原地排序入参。
- 独立探针 D1：`{type:'session'}` 在首位/中间/末位，乱序 time+seq 事件均正确排序；仅有 seq 时同样排序；header 夹在 turn 区间内不影响判定。D2：混合缺失（仅 time 与仅 seq 各一条）两形状均不满足全 time/全 seq → 保持传入顺序，与旧逻辑一致；带 header 的仅 time 序列可排序。D3：null/非数组/垃圾项不抛；深冻结入参与 options 两次调用 deepEqual、返回新对象；返回固定 8 键、final 为 `{text,messageId,turn}` 形状兼容。
- 真实回放：221,861 条有效事件中 `missingTime=347`、`missingSeq=347`、`missingBothByType=session=347`，即**只有 347 条 session header 缺 time/seq**，且 347/347 都在首位；没有其它事件缺 time/seq。L-1 原问题（完整 decode 含 header 导致不排序）已关闭；非 header 事件缺 time/seq 的“保留原槽位”边界在真实日志不触发（低残留，见 L-4）。

### 1.5 下游 API 与 index 行为

- `classifyTurnSpeech` 返回键仍为 `{turn, final, commentary, tools, replies, reason, rememberedText, remembered}`；final 非空形状仍 `{text, messageId, turn}`；`commentary` 仍为 assistant item 形状；`remembered` 仍 `{sentenceId?, text, source}`。新增 reason 值 `incomplete-max-tokens`/`oversize`/`dsml-tool-call` 为增量；`final.text` 在 DSML 嵌正文时为剥除后的文本。原 H-1 尾部 tool/call 屏障、M-1 去重、emoji 代理对等 24 例仍绿。
- index 轮末行为矩阵（独立 harness 探针 S1–S7 实测，真 apply + 真路由）：

| 轮次形状 | vis 结果 | `/voice/queue` | `work/final` | outbox 写回 |
|---|---|---|---|---|
| max-tokens 小输出（S1） | final=null, incomplete-max-tokens | 0 条 | 不发 | 0 条（skipped no-final） |
| max-tokens 500k 重复（S2） | final=null, incomplete-max-tokens | 0 条 | 不发 | 0 条 |
| completed 正常（S3） | final | 1 条「正常收尾的回复。」 | 1 条 `{turn:3,chars:8}` | 1 条，assistant 含 final，source=text |
| completed 20001 字（S4） | final=null, oversize | 0 条 | 不发 | **0 条（数据丢失）** |
| completed 20000 字（S5） | final（=阈值） | 64 条 | 被 64 条 speech/queued 挤出 50 条环形缓冲不可见（非缺失） | 1 条，assistant 长度 20000 |
| DSML 纯残片（S6） | final=null, dsml-tool-call | 0 条 | 不发 | 0 条 |
| DSML 嵌 100+ 字正文（S7） | final=剥除后正文 | 有，正文不含 DSML | 1 条 `{turn:7,chars:116}` | 1 条，assistant 与剥除后正文全等 |

- `allowIncomplete`：index 未传、未暴露，无滥用；`maxFinalChars` 同样未暴露，导致 B-1 无法通过配置缓解。
- **index 未改是否足够**：对 max-tokens / DSML 纯残片 / DSML 嵌正文，现有 index 行为与设计 S-03/04/05 一致（不朗读、不写回纯残片；嵌正文剥除后朗读+写回）；对 **completed 超长正常 final 不足**（写回丢失，B-1）；对 **流式路径的 max-tokens 残余** 有风险（M-1）。

## 2. 测试执行结果

| 命令 | tests | pass | fail | skipped | 备注 |
|---|---|---|---|---|---|
| `cd dsh-plugin/lysmor-companion && node --test tests/turn-vis.test.mjs tests/speech-wiring.test.mjs` | 64 | 64 | 0 | 0 | 约 6.8s；turn-vis 30 测试（24 旧 + 6 新 M6-4） |
| `cd dsh-plugin/lysmor-companion && node --test tests/` | 823 | 822 | 0 | 1 | 约 52.6s；并行会话修改 client/say/progress/config 等期间运行，一次绿，无瞬时红；skip 为既有环境型用例 |

变异恢复后再次执行指定子集：tests 64 / pass 64 / fail 0 / skipped 0。

## 3. 独立探针结果

探针脚本（rev-m6-4 自写，未复用测试夹具）：`.out/m6-4/probe.mjs`（纯函数 12 组）、`.out/m6-4/harness-probe.mjs`（真 apply 9 场景）、`.out/m6-4/replay.mjs`（真实日志回放）、`.out/m6-4/mutate.mjs`（变异）。

### 3.1 纯函数探针（12/12 通过）

| 组 | 覆盖 | 结果 |
|---|---|---|
| A1 | max-tokens 小输出 → final=null/incomplete-max-tokens/commentary 全留/remembered 仅 spoken | ✅ |
| A2 | max-tokens 500k 重复 → null；`allowIncomplete` 仅严格 true 放行；放行后仍受 oversize/DSML 约束 | ✅ |
| A3 | completed 不受影响；reason 对象/字符串/嵌套/`data.kind`/无 reason/无 turn-end 兼容；多轮隔离 | ✅ |
| B1 | 19999/20000 final，20001 oversize；UTF-16 emoji 边界 | ✅ |
| B2 | `maxFinalChars` 100/30000/数字字符串/非法回落默认 | ✅（注：0.5 floor→0 见 L-3） |
| C1 | DSML 全角/半角、单/双竖线、闭合/开标签、占位符、短残渣 12 变体 → dsml-tool-call | ✅ |
| C2 | DSML 标记 + 100+ 字正文 6 变体剥除后保留 final 且与原文正文全等；普通 DSML/DeepSeek DSML format/`| DSML |` 不误杀 | ✅（另见 M-2 表格紧贴 `|DSML|` 记录） |
| C3 | DSML 阈值 23 非空白→null、24/25→final、空白不计 | ✅ |
| C4 | 过度剥除探测（占位符、空白规范化、DSML 语法讨论、表格紧贴） | ✅（记录事实，见 M-2） |
| D1 | header 首/中/末 + 乱序 time/seq 排序；seq-only 排序；header 夹区间 | ✅ |
| D2 | 混合 time/seq 缺失保持传入顺序；仅 time/seq 可排序；数字字符串容错 | ✅ |
| D3 | 坏输入不抛；深冻结纯函数；返回新对象；固定 8 键/final 3 键形状 | ✅ |

### 3.2 真 apply index 探针（9/9 通过）

单插件实例 + 临时 `LYSMOR_COMPANION_DIR`/配置（voice enabled、autoSpeak、graceMs=12、fetch stub ECONNREFUSED），真实 `/voice/session-mode`、`/voice/queue`、`/voice/played`、`session/event`、`agent/turn-stopping` 与 outbox shard。结果见 §1.5 表 S1–S7；流式两场景：

- **S8（流式已吐已播 + max-tokens）**：start/chunk「这一句已经在流式阶段被念出来了。然后」→ grace 后队列出现 `s-8-1` → `/voice/played` 整句已播 → end → assistant 长文 + `turn/end max-tokens` → turnStopping。结果：`work/final=0`；outbox 写入 1 条，assistant=「这一句已经在流式阶段被念出来了。」（已播即算）；队列中仍有已入队句（含 end 冲出的「然后」）。
- **S9（流式已入队未播 + max-tokens）**：同样吐句入队但无 played 回报 → turnStopping 后 `work/final=0`、outbox=0（skipped no-final），但 `/voice/queue` 仍保留已入队句「这句在流式阶段已入队但还没播。」与「然后」**未被撤回**（turn/end max-tokens 分支不 cutSpeech，turnStopping 在 final=null 时直接 return）。

### 3.3 真实日志回放（只读）

数据源：`C:/Users/Administrator/.dsh/sessions/--D-DSH-PLUGIN-Lysmor--/session.v4.jsonl.zstd`。审查时日志为 **347 会话 / 758 turn**（有 turn/end 754、无收尾 4）；M6-2 报告时快照为 342/752，活跃会话在审查期间新增 5 会话/6 turn，但目标类别计数不变（7 max-tokens / 16 DSML / 15 oversize）。同时用 `git show HEAD:...vis.js` 的旧版与新版本对同一全量事件逐轮调用。

| 指标 | 旧 vis（HEAD） | 新 vis（当前） |
|---|---|---|
| reason=final | 601 | 563 |
| before-tool-result | 120 | 120 |
| before-tool-call | 3 | 3 |
| no-reply / no-text | 21 / 13 | 21 / 13 |
| incomplete-max-tokens | — | 7 |
| dsml-tool-call | — | 16 |
| oversize | — | 15 |
| final 非空 / 空 | 601 / 157 | 563 / 195 |

- 交叉表：`oldFinal→newFinal:final=563`；`oldFinal→newNull` = dsml 16 + oversize 15 + incomplete-max-tokens 7 = 38；`oldNull→newFinal=0`；`oldNull→newNull=157`（reason 分布不变）；`CHANGED_SAME_FINAL=0`（真实数据中没有“剥除后仍 final”的文本改写）。
- **max-tokens 7/7 → null**：全部 `reason=incomplete-max-tokens`、`final=null`、`remembered=0`；长度 317,280–510,105；commentary 1–22 条。
- **DSML 16/16 → null**：全部 `endKind=completed`、`reason=dsml-tool-call`、`remembered=0`、commentary 2–54 条；旧 final 长度 32–88（32×1、36×13、71×1、88×1），含 6 个主会话轮（turn 62/98/99/109/115/116）与 10 个子代理轮；剥除后残渣均 <24。
- **completed 长报告 15/15 → oversize null**：全部 `endKind=completed`、`final=null`、`reason=oversize`、`remembered=0`；14 个子代理 + **1 个主会话（session-… turn3，39,412 字符）**；长度 20,695–163,181（排序：20,695 / 21,264 / 23,740 / 23,839 / 23,922 / 25,294 / 26,144 / 26,548 / 27,685 / 38,506 / 39,412 / 40,141 / 41,109 / 45,172 / 163,181），合计 **586,652 字符**；15/15 轮内均有非 plugin 用户消息（`hasUser=true`），因此写回跳过会同时丢失该轮用户消息与 assistant 正文。
- completed 正常 final（新 vis，不含被拒的 15 轮）：n=563，p50=1,575，p90=5,684，p99=16,020，max=19,540，sum=1,417,796；超过 20,000 的 completed final 全被拒（15 条）。若把 15 条算回 completed 旧 final：15/578 = **2.6%** 的轮次，却占 completed final 字符 **586,652 / 2,004,448 = 29.3%**。
- L-1 形状：221,861 条有效事件中仅 347 条 session header 缺 time/seq，且全部在文件首位；无其它缺 time/seq 事件。

## 4. 变异负控（真做并恢复）

原始 vis.js sha256：`5B7E3FC03837671FDDA0B961DEFD880AE7793D8D18765CE4E2B68278B4AE168E`；turn-vis.test.mjs sha256：`2080D19760132DA3E05FEA10BA5C7714D789E4E9306AAA1C50A2C24FC1F3554D`。

| 变异 | 改法 | 变异后 sha256 | 结果 | 恢复校验 |
|---|---|---|---|---|
| a) 去掉 max-tokens 护栏 | 443 行 `} else if (incompleteMaxTokens && opts.allowIncomplete !== true) {` → `} else if (false) {` | `6F47AD3927F408DAA134D1875B62CA160873669EDA3CA60EBEB0E9484484DBF5`（22,131→22,084 bytes） | turn-vis：tests 30 / **pass 28 / fail 2**；红：`M6-4 H-1 max-tokens：失控长输出…`、`M6-4 H-1 max-tokens：小输出截断…`；exit 1 | RESTORED_SHA=`5B7E3F…AE168E`，byteEqual=true |
| b) 去掉 DSML 护栏 | 460 行 `} else if (looksLikeToolCallMarkup(last.item.text)) {` → `} else if (false) {` | `85EC50CE094EA0CF166E9C1A8B2F32EA7CEDFD98FC4646539408639C9F387E85`（22,131→22,097 bytes） | turn-vis：tests 30 / **pass 28 / fail 2**；红：`M6-4 H-1b DSML 残片…`、`M6-4 H-1b DSML：嵌在正常长文…`；exit 1 | RESTORED_SHA=`5B7E3F…AE168E`，byteEqual=true |

恢复后复跑指定子集 64/64 通过；`Get-FileHash` 确认 vis.js 与 turn-vis.test.mjs 均回到原 sha（审查全程未改测试文件）。

## 5. 流式路径说明

- **真实宿主会触发 index 的 `agent/assistant-stream` 钩子**：`D:/DSH/resources/app.asar` 内 agent-loop 源码（`AssistantStreamAttempt` 调用处）显示每次 LLM attempt 都 `new AssistantStreamAttempt(..., (frame) => { this.dispatch.emit("agent/assistant-stream", { frame }) })`，`agentEvents()` 的 fused dispatcher 会注入 `agent` 字段（`fused = (payload) => ({...payload, agent})`），因此插件 `ctx.on('agent/assistant-stream', (payload) => ...)` 在真实宿主收到 `{agent, frame}`，`speakStreamFrame` 会执行。真实持久化日志没有顶层 `assistant-stream` 是因为它是 process-local 瞬态事件（持久化的是 `assistant/message.data.stream`），不能据此推断钩子不触发。
- **已播句子在 max-tokens 轮仍写回**：设计 §5.2 规则 3「已播即算：写回 = 已播句子 ∪ 轮末 final」明确接受（S-12 中止轮同理）；S8 实测 outbox 只写已播句、不写 final；S9 实测未播则写回跳过。按设计这是预期，不是缺陷；但意味着 max-tokens 失控轮的已播残片会进入记忆。
- **失控句被流式念出的可能**：存在。流式路径在 `frame.type==='chunk'` 的 `text-delta` 到达时即切句，超过 graceMs（默认 200ms，可配置）就入队（index.js 2174–2188）；`turn/end max-tokens` 在 index 只删除 workStates/加 idle（2315–2318），不 `cutSpeech` 也不清队列；`turnStopping` 在 `vis.final=null` 时直接 return（2457），同样不撤回。S9 已实测 max-tokens 结束后队列仍保留已入队句子。因此若 max-tokens 轮处于语音门禁开启状态，重复退化文本（如 `Emit. Stop. End.`）在生成过程中就可能已被切句入队/播放，vis 的轮末护栏无法拦截已发生的流式朗读。真实 7 个 max-tokens 轮全部是子代理会话（`isMain=false`，通常不绑定语音门禁），所以当前真实样本未必实际触发朗读；但主会话或绑定子代理一旦 max-tokens 即暴露，属中等残余风险（M-1）。

## 6. 问题清单与建议

### blocker

**B-1｜超长 completed 正常 final 被拒写回，造成真实记忆遗漏（数据丢失）**

- 证据：真实回放 15/15 completed 长报告（20,695–163,181 字符，含主会话 turn3 39,412 字符）`final=null, reason='oversize'`、`remembered=0`；S4 真 apply 显示 completed 20001 字轮 `/voice/queue=0`、`work/final=0`、outbox=0；S5 20000 字正常写回 outbox（20,000 字符）。15 轮全部带用户消息，合计 586,652 字符（completed final 字符的 29.3%）。
- 影响：违反设计 §5.2「写回 = 已播 ∪ final」与 S-03「写回含 final」；completed 是正常收尾，不是失控轮，用户与她的整轮对话不进入鱼脑 outbox/记忆。`index.js` 未改对该场景不足。
- 建议（二选一或组合，均需补 index 回归）：
  1. **解耦“可朗读 final”与“可写回 final”**：`classifyTurnSpeech` 对 completed 超长轮保留 final（或新增 `writebackText`/`final`+`speakable:false` 标记），`reason='oversize'` 仅表示不可朗读；`index.js` 轮末朗读仅在 `vis.final && vis.reason==='final'`（或 `speakable!==false`）时入队，而 `writebackTurn` 用 `vis.rememberedText`/`writebackText` 写回（沿用现有 `slice(0,32000)` 上限）。只有 max-tokens 失控轮与 DSML 纯残片判非 final。
  2. 若暂不改 vis 返回契约：在 `writebackTurn` 中当 `vis.reason==='oversize' && endKind==='completed'`（非 max-tokens/DSML）时回退到循环中已提取的 `assistant` 全文（不要被 `vis.rememberedText=''` 覆盖），朗读侧维持 `final=null` 不念；并把 `maxFinalChars` 接入配置或明确不可调。
- 验收建议：加 20001 字 completed 轮真 apply 用例（队列 0、work/final 0、outbox 1 条 assistant 长度 20001 或截断 32000、user 保留）；补真实回放断言 15 条均写回；同时保留 20000 字仍 final 的边界测试。

### high

（无新增 high；B-1 为唯一阻断项。）

### medium

**M-1｜流式路径绕开 max-tokens 护栏：已入队/已播句未在 max-tokens 轮末撤回**

- 证据：DSH app.asar agent-loop 确实 emit `agent/assistant-stream`（fused 注入 agent）；index 2174–2188 在 grace 后入队；S8/S9 实测 max-tokens 轮末队列仍保留已入队句、不 cut；S8 已播句写回 outbox。
- 影响：若主会话/绑定会话 max-tokens，退化输出可能在生成中就被切句播放并写回残片；vis 轮末 `incomplete-max-tokens` 只能阻止轮末补念，不能阻止已发生的流式朗读。真实 7 轮均为子代理（当前风险有限），但宿主钩子真实存在，属设计（流式投机）与 max-tokens 的交叉缺口。
- 建议：在 `session/event` 的 `turn/end` 且 reason 为 `max-tokens`/`error`/`aborted` 时，对 sid 调 `cutSpeech` 并清理该轮 pending/queued（已播账本保留以符合 S-12「已播即算」）；或在流式侧加长度/重复退化熔断；至少在文档中明确此残余风险并补一条「流式已入队 + max-tokens」回归测试。

**M-2｜DSML 剥除会顺带改写/删除正文（非只删工具标记）**

- 证据：C4 探针：`[Compressed]`/`[empty or unavailable content]` 在正文中被删除；3+ 换行折叠、行尾空白删除（67→43 字符）；Markdown 表格紧贴 `|DSML|工具标记|` 被判为标记并输出 `工具标记|`；讨论 DSML 语法的短文本可能被判 `dsml-tool-call`。真实 16 条 DSML 全为纯残片（residual 0），未触发这些路径；S7 合成“正文+标签”正常。
- 影响：仅在文本含紧邻 `|DSML` 时触发；一旦触发，最终朗读/写回文本可能与原文正文不一致（占位符/空白/表格内容丢失），短语法说明可能被误拒。
- 建议：占位符删除仅限 DSML 块内；不要对剥除后的普通正文做全局空白规范化（保留原文换行/行尾）；收紧裸标记规则避免把 Markdown 表格 `|DSML|` 当标记（例如要求 `DSML` 后接 `invoke/calls/parameter/tool_calls/function_calls` 或位于 `<...>` 内，或至少不要吞掉相邻 `|` 单元格）；补 `|DSML|` 表格、`[Compressed]` 正文、23/24 阈值、半角 `||DSML||` 的测试。

### low

**L-1｜DSML_MIN_RESIDUAL_CHARS=24 为经验阈值、未导出、缺边界测试**：真实 16 条残渣均为 0，1–23 区间无真实样本；`'好的。</｜｜DSML｜｜ invoke>'` 会被判非 final（短正常回复+残片被拒，保守方向可接受）。建议保留保守值但加 23/24 与半角/单竖线变体测试，或把常量导出供下游/测试引用。

**L-2｜maxFinalChars 未接入配置且生产调用方不传**：注释说“需要朗读时可显式调高 options.maxFinalChars”，但 `index.js` 两处调用都未传、config 也无该字段；修复 B-1 时一并决定是否配置化（若仅写回保留，朗读侧可维持固定 20000）。

**L-3｜maxFinalChars 取整边界**：`0.5` 被 floor 成 0，导致任意非空 final 判 oversize；建议非整数/小于 1 一律回落默认 20000（或向上取整并下限 1）。

**L-4｜orderEvents 对“非 header 且无 time/seq”的有效事件保留原槽位，其余 comparable 仍会排序**：真实日志仅 session header 缺 time/seq（347/347，全部首位），不触发；若未来宿主产出无 time/seq 的内容事件，其与已排序事件相对位置可能与旧“完全不排序”不同。建议在文件头注释明确“只保证 header 类事件”；补一条非 header 缺 time/seq 的回归用例。

**L-5｜测试覆盖缺口**：新增 6 例只测 vis 纯函数；`tests/speech-wiring.test.mjs` 未增 M6-4 用例，缺：completed 20001 字写回/朗读（B-1 会直接红）、流式 max-tokens 轮末（M-1）、DSML 23/24 阈值与半角单/双竖线、`|DSML|` 表格/占位符过度剥除（M-2）、嵌套 reason 形状与 header 在混合缺失下的行为。当前变异 a/b 证明 max-tokens/DSML 单测对护栏本身有判别力，但没有下游写回回归；建议 B-1 修复时一并补 speech-wiring 集成用例。

### 裁定建议汇总

- **15 个 completed 长报告被拒写回**：**是数据丢失/记忆遗漏**（B-1，blocker）。超长正常 final 应保留写回（可截断到现有 32k 上限），只标记不可朗读或截断朗读；只有 max-tokens 失控轮与 DSML 纯残片才判非 final。
- **DSML 24 字阈值合理性**：作为保守阈值可接受（真实 16 条均残渣 0，未误杀正常长文），但缺 23/24 边界与变体测试，且剥除实现存在正文改写副作用（M-2）需收紧；不建议仅靠提高/降低 24 来修 M-2。
- **allowIncomplete 是否被滥用**：否。仅 vis.js 实现 + 单测引用；严格 `=== true`；index 未传；放行后仍受超长/DSML 约束。保持现状即可，不建议暴露到配置。
- **index 未改是否足够**：对 max-tokens / DSML 纯残片 / 嵌正文足够（S1/S2/S6/S7 实测）；对 completed oversize 不足（B-1，必须改 index 或改 vis 返回契约）；对流式 max-tokens 有残余风险（M-1，建议补 cut/清队列）。

## 7. 复现资产（未提交）

| 路径 | 用途 |
|---|---|
| `.out/m6-4/probe.mjs` | 纯函数独立探针 12 组（A1–D3） |
| `.out/m6-4/harness-probe.mjs` | 真 apply index 探针 9 场景（S1–S9） |
| `.out/m6-4/replay.mjs`、`replay-output.txt`、`vis-old.mjs` | 真实日志新旧 vis 全量回放对比 |
| `.out/m6-4/mutate.mjs`、`mutation-a.txt`、`mutation-b.txt` | 两组变异负控与恢复校验 |

（审查期间未改 `src/`、`tests/`、其它 `docs/`；仅新增本报告；未提交 git。）