# M2-2 第二轮返工复审报告（M2-2c）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/speech/splitter.js`（558 行）
  - `dsh-plugin/lysmor-companion/tests/splitter.test.mjs`（963 行，35 测）
- 上轮报告：`docs/review/m2-2b-splitter.md`（needs_revision：N-1 blocker、N-2 medium、N-3/N-6 low）
- 审查日期：2026-12-17；环境：Windows，Node `v22.23.4`
- 原始/恢复后 SHA-256
  - splitter.js：`2ddd147f15bc4a23dce15927d6fe8a505222b10c93e835ff8002f213784f7065`
  - splitter.test.mjs：`4fc37db70d123085af93428b2b2300a0b89aa13a35096ee36314c5ce5989f29b`
- 范围说明：工作树存在大量并行未提交改动（progress/index 等）；本报告只判定 M2-2 第二轮返工增量。全仓仍无 splitter.js 业务引用，属于未接线纯函数切片。

## 结论

**pass**。

第二轮返工把上轮 4 项新问题全部修好并可被独立探针与变异负控复核：N-1 的末片尾空白前缀稳定性（最小复现 + 随机 300 组 15,179 次前缀调用 0 失败）、N-2 的句间空白预算/纯空白片（20/30/70 空格样本 + 14 组矩阵全过）、N-3 的恰好硬上限 degraded 口径、N-6 的 `thinking` 字段均关闭；B-1/B-2/M-1 保持关闭。35 个 splitter 单测与全量 371 测全绿；独立探针 413,688 条断言 0 失败；2 组要求的变异负控均真红并逐字节恢复。

唯一需要向下游交接的是 N-2 修复带来的 **口径变化（非缺陷）**：`pieces` 的后续片为保持 `join` 覆盖原文会携带句间前导空白，所以 `piece.text.length` 可以超过 48（首片仍 ≤60），但去掉前导空白后的正文长度 ≤48/60；详见第 5 节 W-1 与接线注意。

## 1. 测试基线

在 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion` 下执行：

~~~text
node --test tests/splitter.test.mjs
# tests 35 / suites 0 / pass 35 / fail 0 / cancelled 0 / skipped 0 / todo 0
# duration_ms 184.1377，exit 0

node --test tests/
# tests 371 / suites 0 / pass 370 / fail 0 / cancelled 0 / skipped 1 / todo 0
# duration_ms 35002.7786，exit 0
~~~

- 全量一次通过，未遇到非 splitter 瞬时红，无需重跑；1 个 skip 未展开（与本次 splitter 判定无关）。全量测试数从上轮 358 变为 371 是并行会话进展，不是本次复审改动。
- 变异恢复后重跑 `node --test tests/splitter.test.mjs`：35/35 pass、exit 0（duration_ms 218.1698）；重跑独立探针：413,688/413,688 pass、exit 0。
- 本轮新增的 5 个测试（N-1 最小+尾随空白模式、N-1 随机 200 组、N-2、N-3、N-6）均真实断言到新契约且有判别力（见第 4 节变异 a/b 分别打红 N-1 两个用例与 N-2 用例）。

## 2. 关闭表

| 项 | 上轮问题摘要 | 本轮判定 | 证据/说明 |
|---|---|---|---|
| **N-1** | 非 final 已吐末片可带尾部空白，final 回裁末片尾空白导致前缀不稳定（Blocker） | **关闭** | 最小复现 `final` 为 `[first 0..8, second 8..23]`；`k=27/28/29` 非 final 不再吐出带 `"  \n"` 的第二片，`pieces` 仅首片、`overhang` 为 `second`、`complete=false`；全部 `k=0..29` 严格 `text/start/end` 前缀断言通过。随机 300 组 15,179 次前缀调用 0 失败。变异 a 去掉 L277 待定规则后两个 N-1 用例与探针 N1 段立即变红（见第 4 节）。 |
| **N-2** | 句间空白计入长度预算并产出纯空白片（Medium） | **关闭** | 20/30/70 空格样本（含换行/正文 11/25/9 字）final 均恰好 2 片、无纯空白片、`body` 完整未提前硬切、`join===原文.trim()`、`degraded=false`；14 组矩阵与 70 纯空格 EMPTY 全过；30 空格+60 个 `甲` 在正文第 48 字硬切（contentLen `[8,48,12]`，rawLen `[8,78,12]`）且 `degraded=true`。变异 b 把预算起算点改回 `start` 后 N-2 用例变红（见第 4 节）。新口径 W-1 见第 5 节。 |
| **N-3** | 自然恰好到硬上限被误标 degraded（Low） | **关闭** | `59 个"啊"+。` → final 长度 `[60]`、`degraded=false`；非 final 待定 `overhang` 整句、`degraded=false`；后接「后文足够长了。」→ `[60,7]`、`degraded=false`；被迫硬切 `59 个"啊"+100 个！` → `[60,48,48,3]`、`degraded=true`；第二句自然 48 字 `degraded=false`，连跑越过 48 才 `degraded=true`。 |
| **N-6** | splitForSpeech 未闭合 think 返回 EMPTY 与空/完成不可区分（Low） | **关闭** | 未闭合（含前导空白/制表符，final=false/true）返回 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:true}`；正常/已闭合/空输入/非字符串 `thinking:false`；`splitSpeech` 不返回 `thinking` 字段；原四字段保留。 |
| **B-1** | final 冲尾丢句间空白 | **关闭（保持）** | 6 组确定性样本逐前缀 + 随机 300 组：final `join===原文.trim()`、pieces 首尾相接、`text===raw.slice(start,end)`、first.start=trimStart 长度、last.end=trimEnd 长度 0 失败。 |
| **B-2** | 终止符/关闭引号连跑无长度上限 | **关闭（保持）** | 5 组定向（长度 `[60,48,48,3]`、`[60,48,5]`、`[60,40]`、`[8,48,48,17]`、`[60,48,48,32]`）与 200 个 `甲` 无标点硬切：无空白间隔时 raw/content 长度均 ≤60/≤48、`degraded=true`、join 原文。N-2 长空白前导片 raw 可超 48 见 W-1。 |
| **M-1** | fenced 代码块清理相对旧实现回归 | **关闭（保持）** | 旧测试样例新实现输出逐字节等于 `标题 看 这里 和 代码 强调 内容`；11 个独立良构样例与旧 `voice.js stripForSpeech` **11/11 逐字节一致**；完整 fence 丢弃、未闭合 fence 流式不泄漏、闭合后恢复后文；行内代码保留内容去反引号；splitForSpeech 无代码/Markdown 泄漏。上轮已记录的边界残余（N-4/N-5：四反引号、相邻 fence 粘连等）未变，不构成本轮新回归。 |

## 3. 独立探针结果

探针脚本在仓库外临时目录：`%TEMP%/rev-m22c-probe.mjs`、`rev-m22c-evidence.mjs`、`rev-m22c-mutate.mjs`（通过绝对 file URL 直接 import 真实 splitter 与旧 `src/voice.js`，断言全部自写，未改 tests）。主探针共 **413,688** 条检查，**0 失败**，exit 0：

| 探针段 | 检查数 | 失败 |
|---|---:|---:|
| N1-MIN（最小复现全部 k=0..29） | 694 | 0 |
| N1-RAND300（随机 300 组逐前缀 + final(prefix)） | 409,640 | 0 |
| N2（20/30/70 矩阵、强制硬切、纯空白） | 539 | 0 |
| N3（自然/被迫上限与连跑） | 24 | 0 |
| N6（thinking 字段与四字段） | 34 | 0 |
| REG-B1（6 组确定性逐前缀 + join/相接） | 2,382 | 0 |
| REG-B2（定向连跑 + 无标点硬切） | 81 | 0 |
| REG-M1（旧样例、11 组旧实现对照、fence 流式） | 26 | 0 |
| REG-EMOJI（代理对、边界、混合前缀） | 163 | 0 |
| REG-THINK（前导空白/近似标签/只剥首个/未闭合） | 15 | 0 |
| REG-ASCII（小数/文件名/路径/句点待定/句界） | 11 | 0 |
| REG-BAD（非字符串/空白/坏 options） | 69 | 0 |
| REG-FREEZE（嵌套冻结 options/独立返回对象） | 10 | 0 |
| **合计** | **413,688** | **0** |

### 3.1 N-1 最小复现与随机 300 组

最小复现（`first='首句正好八个字。'`，`second='一二三四五六七八九十一二三四。'`，`text=first+second+'  \n   '`，长度 29）：

- `splitSpeech(text,{final:true})` pieces 严格等于 `[{text:first,start:0,end:8},{text:second,start:8,end:23}]`，`degraded=false`，join === `text.trim()`。
- `k=27`（结尾为两个空格+换行）非 final：pieces 只有 `{text:first,start:0,end:8}`，`overhang===second`，`complete=false`，`degraded=false`；`k=29` 同。
- `k=0..29` 每个前缀都断言：非 final pieces 严格等于 `final(full).pieces.slice(0,n)` 且严格等于 `final(prefix).pieces.slice(0,n)`（`deepStrictEqual` 逐字段 `text/start/end`），并断言相邻 k 旧片不变、切片正确、overhang/complete 公式正确，694 条 0 失败。

随机 300 组（固定 LCG 种子 `0x22C2026 ^ 0x9e3779b9`；每组含固定中文骨架 + 8–22 个随机 token，token 含中英文、数字 `3.5`、`out.txt`、`src/a.js`、全角/ASCII 标点、emoji、制表符、换行、1/2/4 多空格、行内 `  \n  `，并随机加前导空白；**每组强制追加非空尾随空白组合**，来自空格/换行/制表符/CRLF 的 1–2 段拼接）：

- 覆盖文本 300 组、总字符 **14,879**；逐 `k=0..len(text)` 调用非 final **15,179 次**（每个前缀另调一次 `final(prefix)` 对照）。
- **前缀稳定性 0 失败**：非 final pieces 严格为 `final(full)` 前缀（15,179/15,179）且严格为 `final(prefix)` 前缀（15,179/15,179）；相邻 k 已吐片不重切/不缩回 0 失败。
- final 覆盖 300/300：`join===text.trim()`、首尾相接、`text===text.slice(start,end)`、非空白片、first.start=trimStart、last.end=trimEnd、overhang 空、complete=true 全过；final 共 799 片。
- 长度：final 首片 raw/content 最大均 24（≤60）；后续片 raw/content 最大均 44（≤48）；本随机样本未出现 raw 超 48（因随机正文片段较短），长空白导致 raw 超过 48 由 N-2 定向样本覆盖（见 3.2 节与 W-1）。
- 非 final 已吐片中以空白结尾的片共出现 **1,195 次**（均为后面已有非空白、不会被 final 当末片回裁的情形），仍严格前缀 0 失败，说明 L277 修复没有误拦所有带尾空白片，只拦“其后缓冲区仅剩空白”的末片。
- 非 final 每片内容长度也满足 ≤60/≤48（0 越界）、无纯空白片、overhang===`slice(cursor).trim()`、complete===overhang 为空 0 失败。

### 3.2 N-2：20/30/70 空格样本与矩阵

主样本（`first='首句正好八个字。'`；`body1='第二句内容也足够长了。'` 11 字；`body3='第三句正文三十五个字左右用来测试提前硬切的问题吧。'` 25 字；`body2='第二句话足够长了。'` 9 字）：

| 样本 | 原文长度 | final 各片 rawLen(contentLen) | pieces / degraded | join===trim | 非 final |
|---|---:|---|---:|---|---|
| `first + 20 空格 + '\n' + body1` | 40 | `[8(8), 32(11)]` | 2 / false | true | pieces 仅首片；overhang===body1；complete=false；degraded=false |
| `first + 30 空格 + body3` | 63 | `[8(8), 55(25)]` | 2 / false | true | pieces 仅首片；overhang===body3；complete=false；degraded=false |
| `first + 70 空格 + body2` | 87 | `[8(8), 79(9)]` | 2 / false | true | pieces 仅首片；overhang===body2；complete=false；degraded=false |

- 三组 final 均无 `text.trim()===''` 的片；第二片去前导空白后严格等于完整 `body`（未被提前硬切/未丢字）；首片 end == 第二片 start；contentLen ≤48/60。
- 矩阵共 **14** 组：n∈{20,30,70} ×（`n 空格+'\n'+body1`、`n 空格+body1`、`n 空格+body3`、`n 空格+first+body1`（首句前导空白））+ `20 空格+'\n'+body3` + `70 空格+body2`；final/非 final 的 no-whitespace-only、切片、content cap、contiguous、degraded=false、final join/body intact 等 539 条断言 0 失败。70 个纯空格 final/非 final 均返回 `EMPTY`。
- 强制硬切复核：`first + 30 空格 + '甲'.repeat(60)` final raw 长度 `[8,78,12]`、content 长度 `[8,48,12]`，第二片严格 `' '.repeat(30)+'甲'.repeat(48)`，`degraded=true`，join===原文.trim()；证明预算从正文起算（不是从空白起点提前切在正文第 18 字）。
- 口径观察（非缺陷，见 W-1）：矩阵中共 5 个 final 后续片 rawLen 超过 48：30 空格+body3 `55(raw)/25(content)`、70 空格+'\n'+body1 `82/11`、70 空格+body1 `81/11`、70 空格+body3 `95/25`、70 空格+body2 `79/9`；contentLen 全部 ≤48 且 degraded=false。

### 3.3 N-3

| 样本（final=true 除注明） | final 片长（UTF-16 code units） | degraded | 说明 |
|---|---:|---:|---|
| `'啊'.repeat(59)+'。'` | `[60]` | **false** | 自然恰好 60；complete=true、overhang=''、text 与原文一致 |
| `'啊'.repeat(59)+'。'`（非 final） | pieces `[]` | **false** | overhang=整句 60、complete=false（待定不算硬切） |
| `'啊'.repeat(59)+'。'+'后文足够长了。'` | `[60,7]` | **false** | 自然上限切分 |
| `'啊'.repeat(59)+'！'.repeat(100)` | `[60,48,48,3]` | **true** | 被迫硬切；join 逐字符等于原文，各片切片正确 |
| 同上非 final | pieces `[60,48,48]` | **true** | overhang `'！'.repeat(3)`、complete=false |
| `first+'甲'.repeat(47)+'。'+'后面还有内容。'` | `[8,48,7]` | **false** | 后续句自然恰好 48（47 甲+。） |
| `first+'甲'.repeat(47)+'。！'+'后面还有内容。'` | 第二片 `'甲'.repeat(47)+'。'` 长 48，第三片 `'！后面还有内容。'` | **true** | 连跑越过 48 才降级，剩余连跑留给下句 |
| `first+'乙'.repeat(60)` | `[8,48,12]` | **true** | 无终止符被迫硬切 |

### 3.4 N-6

- 未闭合：`splitForSpeech('<think>还在想\n没有结束',{final:true/false})`、`'  \n<think>未闭合'`、`'\t<think>秘密'` 共 6 组（3 输入 × final 两态）均严格 `deepStrictEqual` 为 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:true}`；四字段空/true/false 正确，未泄漏思考正文。
- 正常：`'你好呀今天天气不错。'` final/非 final 均 `thinking:false`；已闭合 `'<think>想完</think>你好呀今天天气不错。'` → `thinking:false`、pieces=`[你好呀今天天气不错。]`、不含「想完」。
- `'thinking' in splitSpeech(...) === false`，`splitSpeech` 保持四字段；`splitForSpeech('')/空白/null/undefined/42/true/{}/[]/函数` 均 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:false}`（34 条 0 失败）。

### 3.5 上轮回归（B-1/B-2/M-1 与鲁棒性）

- **B-1（0 失败）**：6 组确定性（中英、多句、首尾空白/换行、ASCII 句点、连续换行）逐前缀断言非 final 为 final(prefix) 前缀且为 final(full) 前缀；final `join===trim`、pieces 首尾相接、`text===raw.slice(start,end)`、first.start/last.end 精确、无空白片、raw/content 上限（无空白间隔样本）。随机 300 组另证 300/300。
- **B-2（0 失败）**：5 组上一轮定向往返：`[60,48,48,3]`、`[60,48,5]`、`[60,40]`、`[8,48,48,17]`、`[60,48,48,32]`，均 degraded=true、join 原文、raw/content ≤60/48；200 个 `甲` 无标点硬切同样在硬上限截断、degraded=true。
- **M-1（0 失败）**：旧测试样例精确输出 `标题 看 这里 和 代码 强调 内容`（同时 removes fence/const/url/heading、保留关键词）；11 组独立样例（行内代码/粗斜体/删除线/下划线、链接、图片、标题/缩进标题、列表三种符号、引用/表格、跨行完整 fence、相邻链接、行内代码相邻）新 `sanitizeForSpeech(final)` 与旧 `stripForSpeech` **11/11 逐字节一致**。完整 fence 的 `const answer/console.log` 全部丢弃且两侧正文保留；未闭合 fence 在 final=false/true 均不泄漏 `const/反引号/js`、保留围栏前正文；闭合后恢复后文；`splitForSpeech` 不泄漏 `secret` 与 `**`；行内代码保留内容去反引号。
- **emoji（0 失败）**：`'a'+'😀'.repeat(40)` final 所有片 `isWellFormed()` 且起止边界不落在高/低代理之间、join 原文；非 final pieces+overhang===原文且 overhang 合法；`'ab'+'😀'.repeat(30)+'。'+'汉字'+'😀'.repeat(10)+'!'` 逐前缀严格前缀、所有已吐片 well-formed。
- **前导空白 think（0 失败）**：`'  \n<think>秘密\n继续</think>你好'` → `{text:'你好',thinking:false,stripped:true}`；`'  \n\t<think>未闭合'` → `{text:'',thinking:true,stripped:false}`；普通前导空白不误剥；`<thinking>`/`<THINK>`/`<think attr>`/正文中间 `<think>` 均不剥；只剥首个闭合段（剩余含第二标签原样保留后 thinking=false）；splitForSpeech 闭合后无秘密泄漏、未闭合严格 EMPTY+thinking。
- **ASCII 句点（0 失败）**：`版本 3.5 发布了。`/`文件 out.txt 已经准备好了。`/`路径 src/a.js 指向目标文件。` 均单片不拆小数/文件名/路径；`'Hello world.'` 非 final pieces=[]/overhang 原句/degraded=false/complete=false，final 单片 `Hello world.`；`'Hello world. Next one here.'` final `['Hello world.',' Next one here.']` 且 join 原文，非 final 仅首片+overhang `'Next one here.'`。
- **坏输入（69 条 0 失败）**：`splitSpeech` 对 null/undefined/0/42/true/false/{}/[]/函数/Symbol/BigInt 不抛且返回 EMPTY；`splitForSpeech` 同组返回四字段 EMPTY+thinking:false；`sanitizeForSpeech` 非字符串返回 `''`；纯空白（`''/' '/'   '/'\n\n'/'\t \n  '`）返回 EMPTY；`stripInlineThink(null/123)` 返回 `{text:'',thinking:false,stripped:false}`；`sanitizeForSpeech('正文','not-object')==='正文'`；`splitSpeech` 的 Symbol options 不抛。
- **深冻结（10 条 0 失败）**：嵌套 `Object.freeze` 的 options 经 `splitSpeech/splitForSpeech/sanitizeForSpeech` 调用前后 `JSON.stringify` 不变、不抛；重复调用结果 `deepStrictEqual`；改动首次返回的 pieces/text/degraded 后再次调用结果仍与基准一致（返回对象彼此独立）；`DEFAULTS` 冻结且为 8/60/32/20。

## 4. 变异负控记录（真做并恢复，记 SHA-256）

方式：仓库外临时脚本 `%TEMP%/rev-m22c-mutate.mjs` 读取 splitter.js 原始字节 → 校验 SHA 等于 `2ddd147f...7065` → 写入单一变异 → 在插件目录真跑 `node --test tests/splitter.test.mjs` 与独立探针 → `finally` 写回原始字节并逐字节/再算 SHA 比对。测试文件未改；变异期间只改 splitter.js 的指定一处。

| 组 | 临时变异 | 变异后 SHA-256 | splitter 测试结果（tests/pass/fail，exit） | 变红用例（TAP not ok） | 同变异下独立探针 |
|---|---|---|---|---|---|
| **a** | 去掉 N-1 待定规则：把 `if (!cfg.final && isWs(raw[end - 1]) && !hasNonWs(raw, end)) break` 改为注释行 | `abeadfd1562d5dd723d83057e4c2e4c7d607bca51922ac43d5f0775b998af92d` | 35 / 33 / **2**，exit 1 | ① `not ok 31 - N-1 非 final 已吐末片不被 final 尾空白回裁改写：最小复现与尾随空白模式`；② `not ok 35 - N-1 随机前缀稳定性（200 组含尾随空格/换行/final）：非 final 已吐 pieces 严格为 final 前缀，0 失败` | exit 1，总计 414,701 检查 / **457 失败**：N1-MIN 9/703（k=27/28/29 旧病复发：pre 第二片 `"…。  \n"` start 8 end 26，而 final 第二片 end 23）；N1-RAND300 448/410,644 |
| **b** | 把长度预算起算点改回含前导空白：`scanSentence` 内 `const base = skipWs(text, start)` → `const base = start` | `a1bb097dba536fd3e30fb01ea72fcbc20bd2283f64f5d8a0f732088e49c9fd6b` | 35 / 34 / **1**，exit 1 | `not ok 32 - N-2 前导空白不计入长度预算、不产纯空白片、正文不被提前硬切、join 还原原文` | exit 1，总计 415,028 检查 / **55 失败**（全部在 N2 段 611 检查中）：20 空格+换行样本产生纯空白片、final 由 2 片变 3 片等 |

- 两组变异字节数：a 23,656（原 23,675），b 23,661（原 23,675）。
- 两组恢复后重新读取 splitter.js 的 SHA 均为原始 `2ddd147f15bc4a23dce15927d6fe8a505222b10c93e835ff8002f213784f7065`（逐字节一致），splitter.test.mjs SHA 始终为 `4fc37db70d123085af93428b2b2300a0b89aa13a35096ee36314c5ce5989f29b`（未改）。
- 恢复后重跑 splitter 测试 35/35 pass、exit 0；独立探针 413,688 检查 0 失败、exit 0。两组要求的负控全部由现有测试真杀死，且独立探针同步捕获。

## 5. 新问题/口径变化与接线注意

本轮未发现新的功能性缺陷或阻塞项。N-2 修复带来一个必须写进接线契约的**口径变化（W-1）**，以及 N-1 待定规则的流式时延语义（W-2）：

- **W-1（口径，非缺陷）：`piece.text.length` 可能超过 48，但正文长度不超。** 为保持 final `join===原文.trim()` 且 pieces 首尾相接，后续片从上一片 `end`（句间空白起点）开始，`piece.text`/`start..end` 包含句间前导空白（空格/换行/制表符），而 target/fallback/hardCap 预算从跳过前导空白后的首个非空白起算。首片 `start=skipWs(raw,0)`，raw 长度=正文≤60；后续片 raw 长度 = 前导 gap 空白 + 正文（正文≤48），所以 gap 很长时 raw 可任意超过 48（实测 70 空格+9 字正文：rawLen 79、contentLen 9、`degraded=false`；30 空格+25 字正文：rawLen 55、contentLen 25；30 空格+60 甲硬切第二片 rawLen 78、contentLen 48）。**不要用 `piece.text.length` 断言 48/60 上限，也不要用 `degraded` 检测 raw 超长**（该样本 degraded=false，因为正文预算与自然结尾都合理）。没有空白间隔的输入（B-2 定向、随机）raw 仍 ≤60/48。
- **W-2（流式语义，非缺陷）：非 final 在“候选片以空白结尾且其后缓冲区只剩空白”时暂不落刀。** 该片留在 overhang，等后续非空白到达或 `final=true` 才吐出；因此流式中途可能少吐最后一句（如最小复现 k=27..29 只吐首片，overhang 为第二句去首尾空白后的文本），`complete=false` 仅因为 overhang 非空；这是保证已吐片不被 final 回裁的必要代价。追加非空白后原样吐出带尾空白的片（随机探针出现 1,195 次），final 时它已不是末片故不再回裁。调用方不得以“当前 pieces 数量/overhang 为空”判断流结束；流结束必须再以 `final:true` 重算并对账（新增 pieces 即剩余句）。

### 给接线方（M2-4）的三项重点

1. **chars 口径**：建议 SpeechItem/预算显式区分两种长度，或统一按正文长度：`contentChars = piece.text.replace(/^\s+/, '').length`（UTF-16 code units），`rawChars = piece.text.length`。48/60 硬上限与 N-2“正文不超”均指 `contentChars`；`rawChars` 可能因句间前导空白超过后续句 48（见 W-1），仅用于原文覆盖/偏移/调试记录。不要 trim 后改写返回的 `piece.text/start/end`；TTS 若要去掉前导空白，只能对副本 trim。`degraded` 只覆盖降级标点/被迫硬切/超 rest 尾段（首句 fallbackPunctAt、后续超 rest 降级、非终止符达 maxFirst/maxRest、终止符连跑越过硬上限、final 冲尾正文 >rest）；自然恰好到上限、长 gap 使 raw 超长均不置 degraded。
2. **offsets**：
   - `splitSpeech(text, options)` 的 offsets 是输入原文 `text` 的 UTF-16 下标，始终 `piece.text === text.slice(start,end)`；final 时 `join('') === text.trim()`，first.start=`text.length - text.trimStart().length`，last.end=`text.trimEnd().length`；非 final 已吐 pieces 首尾相接（`pieces[k].end === pieces[k+1].start`），首句前导空白裁掉、后续片包含从上一片 end 起的句间空白、final 只裁末片尾空白；全空白输入返回 `pieces=[]` 而非空白片。
   - `splitForSpeech(raw, options)` 的 offsets 相对于**清理后的文本** `cleaned = sanitizeForSpeech(stripInlineThink(raw).text, options)`，不是 raw 下标；接线若要把已播段落回写原始 raw、做高亮/字数定位，需同时保存 cleaned 或自建 raw↔cleaned 偏移映射（当前无 offsetDelta/原串映射 API）。strip 掉的 think 标签/前导空白与 Markdown 删除字符都不在偏移里。
   - `overhang` 是最后已定边界之后原始尾巴经 `trimWs` 的文本（首尾空白都被去掉，丢了前导 gap 与尾随空白），只适合提示/预览，**不能**当 offsets 基准，也不能用它反推 `cursor`；cursor 用最后已吐 piece 的 `end`（没有 piece 时为 0）。非 final 的 pieces 已经逐字段稳定，不要重切或回滚已吐片；final=true 返回 `overhang=''`、`complete=true`，按已记录 piece 数取 final 新增部分即可（N-1 修复后 final 不再改写此前已吐片）。
3. **thinking 字段**：
   - `thinking` **只在 `splitForSpeech` 返回对象上**（第五字段），`splitSpeech`/`sanitizeForSpeech` 没有该字段。`splitForSpeech` 未闭合开头字面 `<think>`（允许前导空白/换行/制表符）返回 `{pieces:[],overhang:'',complete:true,degraded:false,thinking:true}`；正常正文、已闭合 think、空/非字符串输入 `thinking:false`。接线必须显式检查 `thinking` 区分“仍在思考/流式未闭合”与“空结果/已完成”，不能只看 `complete===true` 或 `pieces.length===0`；未闭合时即使 `final=true` 也只返回此对象（思考内容按设计丢弃、不吐字，`complete` 仅表示 overhang 为空而非思考结束/流结束）。`stripInlineThink` 自身返回 `{text,thinking,stripped}`，只剥开头首个闭合段、不 trim 剥后剩余文本；大小写/属性/`<thinking>`/正文中间标签不识别（保留原文），接线需按该口径展示/判断。

---

**最终裁定：pass**。N-1、N-2、N-3、N-6 全部关闭，B-1/B-2/M-1 保持关闭；独立探针 413,688 条断言 0 失败，随机 300 组 15,179 次前缀调用严格前缀 0 失败，2 组变异负控真红并逐字节恢复，单测 35/35 与全量 371 测（370 pass/1 skip/0 fail）通过。仅需把第 5 节 W-1（chars/raw 口径）、W-2（流式暂留）与 offsets/thinking 契约交接给接线方。

本报告仅新增 `docs/review/m2-2c-splitter.md`；未改 `src/`、`tests/` 或其他 `docs/`（变异负控期间对 splitter.js 的临时写入已在第 4 节记录并恢复为原始 SHA-256 一致），未提交 git。
