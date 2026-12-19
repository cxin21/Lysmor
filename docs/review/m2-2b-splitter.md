# M2-2 返工复审报告（M2-2b）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/speech/splitter.js`（536 行）
  - `dsh-plugin/lysmor-companion/tests/splitter.test.mjs`（764 行，30 测）
- 上轮报告：`docs/review/m2-2-splitter.md`（needs_revision：B-1、B-2、M-1、L-1..L-7）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.2（846-852 行）等
- 审查日期：2026-12-17；环境：Windows，Node `v22.23.4`
- 原始/恢复后 SHA-256
  - splitter.js：`E8B5424425C454A84F3E45DE1796597A25AAA8A84ADBF0BE9661952641C96110`
  - splitter.test.mjs：`46997B7578A112EA29B2F360264B1450685EB75E20817AE130EA1C57B10A3FB0`
- 范围说明：工作树有大量并行未提交改动；本报告只判定 M2-2 返工增量。全仓仍无 splitter.js 业务引用（只有测试直接 import），属于未接线纯函数切片。

## 结论

**needs_revision**。

返工把上轮 3 个主要问题的主体都修好了：B-1 的 final 拼接覆盖（200 组随机 0 失败）、B-2 的连跑硬上限（0 越界）、M-1 的 Markdown/fence 清理与旧实现核心样例对照（11/11 一致，定向 fence/链接/未闭合 think 前缀探针 0 失败），L-1..L-7 大部分关闭；30 个单测与全量用例全绿；3 组变异负控全部真红并逐字节恢复。

**但独立随机探针发现新的阻塞回归 N-1：非 final 已吐出的末句可以带尾部换行/空白，而 final=true 会把最后一句的尾部空白裁掉，导致「非 final pieces 是 final pieces 的前缀」不成立。** 强制要求的「随机 200 组前缀稳定性仍 0 失败」未达标：共 8,804 次前缀调用中出现 **3 次失败**（同一文本 ti=168 的 k=42/43/44），并已缩出确定性最小复现。现有 30 个测试未覆盖该模式，所以测试全绿是盲区。另发现 N-2（句间空白归属改造导致空白句/长度预算把句间空白算进句内）等新问题，详见 §5。

## 1. 测试基线

在 `D:/DSH-PLUGIN/Lysmor/dsh-plugin/lysmor-companion` 下执行：

~~~text
node --test tests/splitter.test.mjs
# tests 30 / suites 0 / pass 30 / fail 0 / cancelled 0 / skipped 0 / todo 0

node --test tests/
# tests 358 / suites 0 / pass 357 / fail 0 / cancelled 0 / skipped 1 / todo 0
# duration_ms 35858.1006
~~~

- 唯一 skip：`集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）`，原因 `# SKIP 未设置 LYSMOR_SESSION_DIR`。
- 本次全量一次通过，未遇到非 splitter 瞬时红，无需重跑。
- 30 个测试均真实断言到新契约（B-1/B-2/M-1/L-1..L-4 有专门用例）；但见 §3.1，前缀稳定性随机属性只跑了 80 组，未命中 N-1 模式。

## 2. 关闭表

| 项 | 上轮问题摘要 | 本轮判定 | 证据/说明 |
|---|---|---|---|
| B-1 | final 拼接丢句间空白 | **部分** | 原缺陷本身已关闭：4 组确定性 + 随机 200 组（8,604 字符）final `join('') === 原文.trim()` 0 失败，final/非 final pieces 首尾相接 0 失败；**但同一探针包里的「前缀稳定性仍 0 失败」未达标**：随机 200 组 8,804 次前缀调用 3 次失败（ti=168 k=42/43/44），最小复现见 §3.1/N-1。根因是 B-1 后非 final 首尾相接与 final 末句裁尾空白冲突。 |
| B-2 | 终止符/关闭符连跑无长度上限 | **关闭** | `59啊+100！`→长度 `[60,48,48,3]`、`13乙+100！`→`[60,48,5]`、`！×100`→`[60,40]`，degraded 均 true；前置首句 + `13乙+100！`→`[8,48,48,17]`；关闭符连跑 →`[60,48,48,32]`。非 final 同样有界且 `join+overhang` 还原；随机 200 组首句 ≤60、后续 ≤48，0 越界。另有 N-3（自然恰好到上限时 degraded 误报）。 |
| M-1 | fenced 代码块相对旧实现回归 | **关闭** | 完整三反引号 fence 被丢弃（无 `const/console.log/三反引号`）；未闭合 fence 流式不吐、闭合后恢复；定向前缀探针全过；旧 `voice.js stripForSpeech` 11/11 良构样例逐字节一致；旧 fence 增量流输出与 `splitForSpeech` 输出一致。边缘差异（标题后列表符、相邻 fence 粘连、未闭合/落单反引号、四反引号嵌套）见 N-4/N-5，属低风险或旧实现同样存在。 |
| L-1 | splitForSpeech offsets 基准歧义 | **关闭** | 头注释 L57-60、L529-530 明示相对清理后文本；测试 L750-764 与本次探针确认 `pieces.text === cleaned.slice(start,end)` 且不等于 raw 切片；`cleaned = sanitizeForSpeech(stripInlineThink(raw).text, options)` 可复算。 |
| L-2 | final 尾段 > rest 不置 degraded | **关闭** | 头注释 L34-37 + 代码 L273；探针：首句 8 字 + 40 字尾 → `[9,40]` degraded=true；32 字尾 → `[9,32]` false；单独 40 字 → true；非 final 不置。测试 L732-748 覆盖。 |
| L-3 | 硬切拆 UTF-16 代理对 | **关闭** | `safeHardEnd` L160-173；探针 `a+😀×40` final 首句 59 且全片 `isWellFormed`，非 final 首句/overhang 均完整；随机 200 组（含 😀）合法整串/合法前缀的 pieces/overhang `isWellFormed` 0 失败；测试 L703-719。注：输入前缀本身截在代理对中间（原始 delta 不完整）时 overhang 可含孤立高代理，属输入前缀非法，非硬切拆分，接线应保证 delta 字符串完整语义或缓存高代理。 |
| L-4 | 前导空白 + `<think>` 不剥 | **关闭** | L298 正则 `/^\s*<think>/`；探针前导空格/换行/制表符 + 闭合/未闭合 think、`<thinking>`/`<think foo>`/`<THINK>` 不误剥、只剥首个、正文中间不剥均符合；测试 L721-730；splitForSpeech 闭合后不再泄漏「秘密」。 |
| L-5 | 头注释「首尾纯空白裁掉」与换行归前句不一致 | **关闭** | 头注释 L27-32 已改为准确描述：首句前导空白裁掉、其后句间空白归后句开头、终止符连跑里的换行/空格归前句末尾保留、final 只裁尾空白；与实现及测试 L489-522 一致。 |
| L-6 | fallbackPunctAt 设计列表含分号，实现不含 | **部分** | 行为未变：`ENDERS` 含 `；;`，`FALLBACK_PUNCT='，,、：:'` 不含 `；`；头注释 L13 已把实际集合写明，但设计 §5.2 L846 仍写降级切按 `，、；：`，两者口径未对齐（分号在达到 minFirst 后是正常终止符、<8 字时被跳过且不进降级）。低风险，建议设计文档追认或明确「分号按终止符处理」。 |
| L-7 | 英文缩写 e.g./Mr. 切点 | **关闭（接受为已声明残余）** | 头注释 L62 明示不识别 `e.g./Mr./Dr.`；实现未改（上轮已证在缩写点切），上轮建议即接受为已声明残余。后续若英文回复多可再加白名单。 |

## 3. 独立探针结果

探针脚本在 `%TEMP%/rev-m22b-probe.mjs`、`rev-m22b-min.mjs`、`rev-m22b-explore*.mjs`（仓库外临时文件，未提交），通过绝对 file URL 直接 import 真 splitter 与旧 `src/voice.js`，全部断言自写。主探针共 **170,193** 条检查，**3 条失败**（全部是 §3.1 的前缀稳定性回归）：

| 探针段 | 检查数 | 失败 |
|---|---:|---:|
| B-1 确定性 | 76 | 0 |
| B-2 定向与边界 | 100 | 0 |
| L-1..L-4 检查 | 34 | 0 |
| L 上轮确定性回归 + 坏输入/深冻结 | 19 | 0 |
| RAND-SPLIT（200 组 final/非 final 覆盖、边界、UTF-16） | 3,802 | 0 |
| RAND-PREFIX（200 组逐前缀，8,804 次 splitSpeech） | 87,976 | **3** |
| RAND-MD（200 组 Markdown/think final 覆盖） | 1,497 | 0 |
| RAND-MD-PREFIX（200 组逐前缀，9,039 次 splitForSpeech） | 75,597 | 0 |
| M1-TARGET（定向 fence/反引号/链接/think 等 304 次前缀调用） | 1,079 | 0 |
| PARITY（旧 stripForSpeech/splitSpeechChunks 对照） | 13 | 0 |

### 3.1 B-1 与新的前缀稳定性阻塞（N-1）

**final 覆盖/首尾相接（通过）**：4 组确定性样本（中英文、数字/小数、换行、多空格、首尾空白）final 均首尾相接、`join === text.trim()`、首片 start 等于 trimStart 长度、末片 end 等于 trimEnd 长度；非 final 已吐 pieces 首尾相接、join 等于连续原文切片、overhang 等于剩余尾巴 trim、complete 与 overhang 空一致。

**随机 200 组**：固定 LCG 种子 `0x22B2026`，每组强制含中文、英文、数字 `42/3.5`、标点、换行 `\n`/`\r\n`、多空格、文件名、emoji，再拼 8–23 个随机 token；总字符 **8,604**。
- final `join === text.trim()`：**0 / 200 失败**；final 首尾相接 0 失败；非 final 首尾相接 0 失败；final/非 final 首句 ≤60、后续 ≤48 0 失败；UTF-16 合法整串的 pieces/overhang 0 失败。
- 逐前缀 k=0..len 调非 final `splitSpeech(prefix)`：**8,804 次调用，3 次失败**（3 条失败断言都在文本 ti=168 的 k=42、43、44；1 / 200 组受影响）。失败样本原文（44 字符，JSON 转义）：
  `"，”）今天天气，a今天天气,  ）？？！…!。丁丁   你好world42。  \n   "`
  - final 第二片：`{text:"丁丁   你好world42。",start:23,end:38}`
  - 前缀 k=42/43/44 的 `splitSpeech(prefix)` 第二片：`{text:"丁丁   你好world42。  \n",start:23,end:41}`
  - 即非 final 已吐出的第二片带尾部空格+换行，不是 final 第二片 `end=38` 的前缀；除这 3 条外，各类覆盖/相邻/偏移检查 0 失败。

**确定性最小复现**：
~~~js
first  = '首句正好八个字。'                         // 8 字，首句成句
second = '一二三四五六七八九十一二三四。'              // 15 字，第二句目标 16，含句号仍不够长
text   = first + second + '  \n   '                 // 末尾两空格 + 换行 + 三空格，共 29 字符
splitSpeech(text, { final: true }).pieces
// [{text:'首句正好八个字。',start:0,end:8},
//  {text:'一二三四五六七八九十一二三四。',start:8,end:23}]
splitSpeech(text.slice(0, 27)).pieces                // 前缀含 '  \n '（末尾至少一个空格）
// [{...8...}, {text:'一二三四五六七八九十一二三四。  \n',start:8,end:26}]
~~~
k=27/28/29 的前缀调用都已吐出第二片 `end=26、text 带 '  \n'`；final 全文时 L276-287 对「末片」回裁尾部空白，把它改成 `end=23、text 无换行空格`。因此非 final 已吐 piece 被 final 改写，前缀不变量 `nonfinal.pieces === final.pieces.slice(0, n)` 失败。注意 final 全文的 `join===text.trim()` 仍成立，所以只测 final 覆盖发现不了。

原因链：第二句 15 字未达 target 16，句号被跳过；随后 `  \n` 在累计长度 18 ≥16 处由换行终止符连跑落刀，片尾包含空格+换行；前缀缓冲区末尾还有空格，所以 `e < n` 时非 final 立即吐出该片；final 全文时同一片成为最后一片，被 L276-287 裁掉尾部空白。现有测试的 80 组随机与固定样本未遇到「句末标点后接空格+换行，且其后只有空白」的组合。

### 3.2 B-2 结果

| 样本 | final 片长 | degraded | complete | join 还原 |
|---|---|---:|---:|---|
| `'啊'.repeat(59)+'！'.repeat(100)` | `[60,48,48,3]` | true | true | 原文 |
| `'乙'.repeat(13)+'！'.repeat(100)` | `[60,48,5]` | true | true | 原文 |
| `'！'.repeat(100)` | `[60,40]` | true | true | 原文 |
| `'首句正好八个字。'+'乙'.repeat(13)+'！'.repeat(100)` | `[8,48,48,17]` | true | true | 原文 |
| `'丙'.repeat(7)+'。'+'！？”'.repeat(60)` | `[60,48,48,32]` | true | true | 原文 |

- 上述 5 例非 final 同样首句 ≤60、后续 ≤48、degraded=true，`pieces.join('')+overhang === 原文`，complete=false。
- 随机 200 组：首句 ≤60、后续 ≤48 全部满足；出现长度恰为 60/48 的片段时 degraded 均为 true（该项检查 0 失败）；B-2 定向用例 100 条断言 0 失败。
- 注：自然在 60/48 处结束的句子也被标 degraded（N-3），偏保守，不影响上限。

### 3.3 M-1 与 Markdown/think 前缀稳定性

**fence / 定向前缀（M1-TARGET，1,079 条断言 0 失败）**：

| 定向样本 | 前缀调用 | 结果 |
|---|---:|---|
| 完整 fence `先说结论。还有内容 + 三反引号 + js\nconst a = 1\n + 三反引号 + 后面正常。还有下一句` | 41 | 每前缀 pieces 是 final 前缀；无 `const/console.log/a = 1/三反引号` 泄漏；闭合后恢复后文 |
| 未闭合 fence `...三反引号 + js\nconst a = 1\n + 两个反引号` | 30 | 流式不吐代码/反引号，final 也不吐；finalSan=`先说结论。还有内容` |
| 行内代码后接正文 `前面这句话足够长了。 + 单反引号 + code + 单反引号 + 后续内容。` | 22 | 所有前缀 sanitize/pieces/overhang 无漏出的反引号；final pieces `[前面这句话足够长了。, code后续内容。]` |
| 末尾 1–2 个反引号 `前面这句话足够长了。 + 两个反引号` | 13 | 非 final 扣住不吐反引号；final 无代码泄漏 |
| 链接/图片/加粗半截前缀 `看这里 [链接文字](https://x.com/a) 和 ![图片说明](https://x.com/a.png) 以及 **重点** 内容。后面继续。` | 78 | 所有前缀无 `http`、`](`、`![`、图片 alt 泄漏；final pieces 正文为 `看这里 链接文字 和 以及 重点 内容。` |
| 标题/列表半截前缀 | 33 | 前缀稳定，finalSan=`标题内容 列表一 列表二 正文足够长了。还有下一句。` |
| think 未闭合 → 闭合 `<think>秘密思考内容不该念出来</think>正文第一句足够长了。第二句也挺长。` | 44 | 闭合前已吐 pieces 为空，闭合后恢复正文；全程/最终无「秘密/不该念」泄漏 |
| 前导空白+think `  \n<think>秘密思考不该念</think>正文...` | 43 | 同上；leading whitespace+think 正确剥 |
| 全程未闭合 think | 逐前缀 | 每前缀 splitForSpeech pieces 为空；final=true 也返回 EMPTY |
| 正文中间 `<think>` | 1 | stripInlineThink 不剥；splitForSpeech 保留中间思考内容（按设计） |

说明：探针里上述前缀都按完整原文逐字符 k=0..len 调非 final `splitForSpeech / sanitizeForSpeech`，检查「已吐 pieces 是最终 pieces 前缀」与「旧 pieces 未重选」；304 次定向前缀调用 + 1,079 条相关断言 0 失败。

**随机 200 组 Markdown/think**：固定 LCG，每组随机首块（含 fence 开头/未闭合 think/前导空白/半截反引号/半截链接等）+ 2–14 个 token（fence、行内代码、加粗、删除线、链接、图片、标题、列表、引用、表格、think 标签及半截标签）。统计：stripped=18、thinking=12、含三反引号=100、含反引号=155、含 think 字面=106。
- 200 组内 final：未闭合 think 均 EMPTY；其余 `pieces.join('') === finalSan`、首尾相接、边界 0 失败（1,497 条断言 0 失败）。
- 逐前缀 9,039 次 splitForSpeech：pieces 为 final 前缀、旧 pieces 不重切、slices 正确、每片 ≤60/≤48、合法前缀 UTF-16 断言全部 0 失败（75,597 条断言 0 失败）；其中 7,958 次 sanitize 前缀比较（当前前缀 startsWith 上一前缀、finalSan startsWith 当前前缀）0 失败。

**sanitize 前缀单调的额外探索（是否真的成立）**：另在仓库外跑了两轮：
1. 字母表 `a、空格、换行、反引号、!、[、]、(、)、#、-、*` 长度 1..6 穷举 **3,257,436** 个字符串，逐前缀比较相邻 `sanitizeForSpeech(prefix)` 与 final；0 失败（附 20,000 组随机 token 串 0 失败）。
2. 本次随机 200 组 Markdown 前缀 7,958 次比较 0 失败。
结论：在已测覆盖域内 sanitize 前缀单调**成立**（非形式证明）；未发现反例。

**旧实现输出对照**：
- 旧 `src/voice.js stripForSpeech` 与新 `sanitizeForSpeech(final:true)`：11 个良构样例 **11/11 逐字节一致**，包括上轮旧测试 `voice.test.mjs:69` 的完整样例（输出 `'标题 看 这里 和 代码 强调 内容'`）、行内代码/加粗/斜体/删除线/下划线、链接、图片、`#` 到 `######` 标题、带 0–3 缩进标题、列表 `-/*/+`、引用/表格噪声、跨行完整 fence 样例、相邻图片/链接。
- 旧 `createSpeechSplitter` 的 fence 跨增量流：依次 push `'先说结论。 + 三反引号 + js'`、`'const a = 1'`、`单反引号`、`两个反引号`、`'后面正常。'`（minFirst=4/minRest=4），flush 输出 `['先说结论。','后面正常。']`；新 `splitForSpeech(等价全文,{minFirst:4,rest:4,final:true})` 输出同为 `['先说结论。','后面正常。']`。
- 旧英文样例 `splitSpeechChunks('Hello world. Next one here.',{minFirst:10})` → `['Hello world.','Next one here.']`；新 `splitForSpeech(...,{minFirst:10,final:true})` pieces → `['Hello world.',' Next one here.']`；trim 后一致，差异是 B-1 故意把句间空格归后句开头。
- 旧测试样例覆盖结论见 §6。

**边缘差异（记录，不冒充一致）**：

| 输入 | 新 final | 新非 final | 旧 stripForSpeech | 说明 |
|---|---|---|---|---|
| `# - 标题里的列表样` | `- 标题里的列表样` | 同 | `标题里的列表样` | 旧正则先删标题再删列表符；新单遍解析在标题消费后 atLineStart=false，不把紧跟的 `- ` 当行首列表 |
| `前面 + 三反引号 + js\nx\n + 三反引号 + 后面` | `前面后面` | 同 | `前面 后面` | fence 整段删除未插空格；词会粘连（旧正则替换为空格） |
| `前面 + 单反引号 + 未闭合` | `前面 未闭合` | 同 | `前面 + 单反引号 + 未闭合` | 新口径去反引号标记、保留内容（头注释 L48-50/L63-64 明示，比旧留字面反引号更利于 TTS） |
| `你好。 + 单反引号` | `你好。 + 单反引号` | `你好。` | `你好。 + 单反引号` | 非 final 扣住末尾反引号；final 落单反引号按旧口径保留字面。与「未闭合行内去标记」不一致 |
| `正文 + 单反引号 + a + 双反引号 + b + 单反引号` | `正文 ab` | 同 | `正文 ab` | 一致 |
| `正文 + 单反引号 + a + 三反引号 + b + 单反引号` | `正文 a` | 同 | `正文 ab + 反引号` | 行内状态遇三反引号被当作未闭合 fence，丢弃其后全部内容；病态输入 |

**四反引号 fence（旧实现同样存在）**：输入用四反引号开 `markdown` 围栏，内部含三反引号 `js` 代码块（`const secret = 1`），再依次四反引号闭合，最后 `后面正常。`。实测新 `sanitizeForSpeech(final:true)` = `'js const secret = 1 后面正常。'`，代码泄漏；旧 `stripForSpeech` 也泄漏为 `'js const secret = 1 反引号 后面正常。'`。实现只匹配三反引号、不按开围栏长度配对，嵌套 fence 未覆盖。

### 3.4 L 检查与上轮确定性回归

主探针 L/REG 段 34+19 条断言全过：

- **L-1 offsets**：`raw='  \n<think>先想一想\n再算一下</think>你好呀今天天气不错。\n**还有一句** 内容足够长。'` → cleaned=`'你好呀今天天气不错。 还有一句 内容足够长。'`；splitForSpeech(final) pieces 文本 `['你好呀今天天气不错。',' 还有一句 内容足够长。']` 的 start/end 对 cleaned 成立（slice 相符），对 raw 不成立。
- **L-2**：见 §2 表；另 pending（非 final）40 字尾巴不置 degraded。
- **L-3**：`'a'+'😀'.repeat(40)` final 首片 59、degraded=true、全片 well-formed、join=原文；非 final 首片 59、overhang 完整、首片+overhang=原文。
- **L-4**：`'  \n<think>秘密\n继续</think>你好'` → stripped text `'你好'`；前导空白+未闭合 think → thinking=true/text=''；`'  \n<thinking>不认</thinking>正文'` 不剥；`'  普通正文'` 保留原文（不误剥）；只剥首个；splitForSpeech 闭合后 2 句为正文且不含秘密/think；未闭合 final → EMPTY。
- **上轮确定性回归**：`'好。'` nonfinal pieces=[]/overhang `'好。'`；累计到 11 字正常切；原 20 字逗号样本 `'今天天气真的很好呀，'`（11 字）degraded=true、`'前面这些字足够长了，'`（10 字）degraded=true；70 个 `啊` 非 final 60+overhang10 degraded=true、final [60,10]；几何 `[8,20,37,32]`（degraded=false）、后续 60 无标点 `[8,48]+overhang12` / final `[8,48,12]` degraded=true；`3.5`、`out.txt`、`src/a.js` 中文件/小数不切、整句 1 片 degraded=false；`'This sentence is long enough.'` 非 final pieces=[]/overhang 原句，final 1 片；14 类坏输入（空/空白/null/undefined/0/42/true/false/{}/[]/函数/Symbol/BigInt）不抛且返回 EMPTY，`stripInlineThink(null/123)` 空结果，sanitize 非字符串 ''，Symbol options 不抛；递归冻结 options（含嵌套冻结）调用前后 JSON 不变、不抛、返回独立对象。

### 3.5 新问题证据探针（§5 复用）

- 句间空白问题（N-2）：
  1. `'首句正好八个字。' + ' '.repeat(20) + '\n' + '第二句内容也足够长了。'`（40 字符）final pieces 长度 `[8,21,11]`，第二片全文为 20 空格+换行（whitespaceOnlyPieces=1），degraded=false，join 正确，前缀失败 0。TTS 会收到纯空白片。
  2. `'首句正好八个字。' + ' '.repeat(70) + '第二句话足够长了。'`（87 字符）final 长度 `[8,48,31]`，第二片为 48 个空格（whitespaceOnlyPieces=1），degraded=true，join 正确。
  3. `'首句正好八个字。' + ' '.repeat(30) + '第三句正文三十五个字左右用来测试提前硬切的问题吧。'`（63 字符）final 长度 `[8,48,7]`，第二片 = 30 空格 + 内容前 18 字，degraded=true，硬切明显早于目标/硬上限预算（句间空白被算进句长），把句子在「提前 / 硬切」处切开。
- 自然恰好到上限 degraded 误报（N-3）：`'啊'.repeat(59)+'。'+'后文足够长了。'` final 长度 `[60,7]` degraded=true（首片末尾是正常句号，无截断）；`'首句正好八个字。'+'甲'.repeat(47)+'。'+'后面还有内容。'` 长度 `[8,48,7]` degraded=true（第二片末字符为句号，无截断）。
- 四反引号 fence 输出见 §3.3 末尾（N-5）。

## 4. 变异负控记录（真做并恢复，记 SHA-256）

方式：临时脚本读取原始字节 → 校验 SHA → 写入单一变异 → 在插件目录真跑 `node --test tests/splitter.test.mjs` → `finally` 写回原字节并重新计算 SHA。测试文件未改。

| 组 | 临时变异 | 变异后 SHA-256 | 结果 tests/pass/fail/skip, exit | 变红用例（TAP not ok） |
|---|---|---|---|---|
| a | B-1 还原：把后续句起点 `cursor` 改为 `skipWs(raw, cursor)`（裁掉句间空白，pieces 不再相接） | `719d2b2e71f16c9bb13adecb81e5028fd6adc33d3ce5deb977922bebe634c128` | 30 / 26 / **4** / 0，exit 1 | ① `ASCII 句点：小数点/文件名不在点处切；点后空白/CJK/结束才算句末`；② `B-1 final 覆盖：句间空白归后一句，pieces 首尾相接、join 逐字符还原原文（trim）`；③ `前缀稳定性随机属性：任意前缀只追加不重切，final 首尾相接且不超硬上限`；④ `M-1 fenced 代码块：完整块被丢弃，未闭合流式扣住不吐、闭合后恢复` |
| b | B-2 还原：删除 `if (e - start >= hardCap) { return { end: Math.min(limit, n), degraded: true } }` 硬上限截断 | `56d6558c8d4236ddba370c6cc1b5b3e7a59b68fa9ec84dc61b55ef5d15c33f07` | 30 / 29 / **1** / 0，exit 1 | `B-2 终止符/关闭引号长连跑在硬上限处截断：首句 <=60、后续 <=48、degraded=true` |
| c | M-1 还原：`sanitizeForSpeech` 直接返回原文（`return typeof text === 'string' ? text : ''`），不丢 fenced 块 | `639b306273c5e99c0fdcce370ec53d160792d102e06460ce9d46294fa5749dc0` | 30 / 24 / **6** / 0，exit 1 | ① `纯函数：同输入重复调用 deepEqual、不改冻结 options、返回对象彼此独立`；② `M-1 sanitizeForSpeech：fenced 代码块丢弃，行内代码/加粗/链接/标题/列表清理与旧口径一致`；③ `M-1 fenced 代码块：完整块被丢弃，未闭合流式扣住不吐、闭合后恢复`；④ `M-1 部分反引号 run 待定尾部留在未吐区；成对反引号按旧口径剥离，未闭合行内只去反引号保留内容`；⑤ `前缀稳定性随机属性（含 fence/Markdown/think）：sanitize 前缀单调，splitForSpeech 不重切`；⑥ `L-1 splitForSpeech 的 start/end 相对于清理后的文本，不是原始入参下标` |

- 三组变异后均恢复为原 SHA `e8b5424425c454a84f3e45de1796597a25aaa8a84adbf0be9661952641c96110`（与原字节完全相同）；恢复后重跑测试 30/30 pass，exit 0。
- 测试文件 SHA 前后均为 `46997b7578a112ea29b2f360264b1450685eb75e20817ae130ea1c57b10a3fb0`（未改）。
- 结论：3 组要求的负控全部由现有测试真杀死（a 直接命中 B-1 测试及前缀随机测试；b 命中 B-2 测试；c 命中 6 个 M-1/纯函数/L-1 测试）；但现有测试对 N-1 这类「非 final 吐片遇 final 裁尾空白」仍存在盲区。

## 5. 新问题清单

| ID | 级别 | 问题与证据 | 建议 |
|---|---|---|---|
| **N-1** | **Blocker（新回归）** | 非 final 已吐末片可带尾部换行/空白，final=true 全文时末片被 L276-287 回裁尾部空白，导致 nonfinal pieces 不再是 final pieces 的前缀；违反头注释 L3-8 流式前缀稳定契约及本轮必做的「前缀稳定性仍 0 失败」。最小复现见 §3.1（prefix k=27..29 第二片 `end=26, text 带两个空格+换行` vs final `end=23, 无尾空白`）；随机 200 组中 ti=168 k=42/43/44 失败；探针 8,804 次前缀调用 3 失败，现有 30 测全绿（80 组随机未命中）。 | 在发射非 final piece 前确保片尾不含 final 会裁掉的尾部空白：若候选片尾是空白且当前缓冲区其后仅剩空白，可将该片暂留 overhang，等后续非空白到达再按原样吐出；或让 final 不回溯修改已吐片（需与「末片裁尾、join===trim」规则统一）。补「句末标点+空格+换行+纯空白尾」最小回归及把该组合纳入随机/前缀断言，修后再跑全量。 |
| **N-2** | Medium（新回归/边界） | B-1 把句间空白归后句开头后，句长预算（target/fallback/hardCap）从 cursor（空白起点）起算，且未识别纯空白片：20 空格+换行变成 21 字纯空白片；70 空格触发 48 空格片并 degraded；30 空格导致硬切提前并在句中「提前/硬切」处截断（见 §3.5）。TTS 会拿到纯空白片，degraded/时长预算失真。 | 句长判定从跳过前导空白后的首个非空白计，但 piece.start/end 与文本仍保留 gap 空白保证覆盖；若剩余缓冲区只有空白不产片；遇到超长 gap 可把它附到下一句开头或留 first start 之后，不要单独成句。补多空格/长空白+换行用例。 |
| **N-3** | Low（口径误报） | 自然在硬上限处（首句 60 字、后续 48 字）以终止符结束的句子被标 degraded=true：如 59 个 `啊`+`。` → 长度 60、degraded=true；47 个 `甲`+`。` 后续 48、degraded=true（§3.5）。代码 L190 用 `e - start >= hardCap` 且直接返回 degraded:true，但 e 恰在 limit 处时并未截断。 | 仅当连跑尾部确实超过 limit 时置截断 degraded=true；`e - start === hardCap` 且自然结束按正常切分 degraded=false（或明确文档「等于上限也记降级」的保守口径并补测）。 |
| **N-4** | Low（Markdown 边缘/口径） | 与旧实现边缘差异：`# - 标题里的列表样` 新留 `- ` 旧删；`前面 + 三反引号 js...x...三反引号 + 后面` 新 `前面后面`（无空格粘连）旧 `前面 后面`；未闭合反引号策略新去标记保留内容（较合理且文档化），但 final 落单反引号仍字面保留，与「未闭合行内去反引号」不一致（`你好。 + 单反引号` final 带反引号、非 final 不带）；行内反引号内容 a 里插三反引号 b 会被当作未闭合 fence 吞掉 b。 | 相邻 fence 删除时补一个空白（或保留原换行/空格）防粘连；统一未闭合/落单反引号策略（TTS 侧建议最终落单也丢弃，或明确保留理由）；标题后紧跟列表符是否需旧口径对齐由产品/旧测试裁定；补边缘测试并写入残留说明。 |
| **N-5** | Low（旧实现同样存在的 fence 限制） | 四反引号 fence（内含三反引号代码块）被首个三反引号提前闭合，泄漏 `js const secret = 1 后面正常。`；旧 `stripForSpeech` 也泄漏，属 pre-existing；头注释残留未提四反引号/围栏长度配对。 | 记录限制或后续支持按开围栏长度配对闭合（≥3 反引号）；接线后若模型输出嵌套 Markdown 代码需防朗读「js const」。 |
| **N-6** | Low（API 契约清晰度） | splitForSpeech 对未闭合 think 返回 EMPTY（complete=true、degraded=false），与「空/已完成」不可区分；现有测试 L421 就断言 final=true 也 EMPTY。调用方若用 complete 判断轮次结束会误判；须额外调 stripInlineThink 判断 thinking 或由接线层掌握流结束标志。 | M2-4 文档明确 complete 仅表示 overhang 为空、不代表思考结束/流结束；可考虑返回值附带 thinking:true 或状态枚举（非本卡必须）。 |

## 6. 接线前检查（M2-4）

**splitForSpeech 输入输出契约清晰度：总体可读，但有 4 处需补/先修**：

1. **offsets 基准**：头注释 L57-60/L529-535 与测试 L750-764 已明确 start/end 相对 `sanitizeForSpeech(stripInlineThink(text).text, options)` 的输出，不是原始入参；调用方需要原串映射时可用导出的 `stripInlineThink` + `sanitizeForSpeech` 重建 cleaned 后再切片。够清楚，但若 M2-4「已播即算」写回原文，不能把 offset 直接用于 raw，需要另存 cleaned 或偏移映射（当前无 offsetDelta/原串映射 API）。
2. **overhang/final 用法**：流式应累计原文，每次非 final 调 splitForSpeech，按已发出的 piece 数取新增 pieces；流结束（且已确认非仍在思考）调 final=true 重新计算并发出剩余 pieces；final=true 返回 overhang=''、complete=true。overhang 是原始尾巴 trim 后的文本（非完整未决原文），只适合提示/预览，不要拿它当 offsets 基准；且如 N-1 所示，当前 final 结果可能回改非 final 已吐末片，**接线前必须先修 N-1**，否则「流式已播句子 ∪ 轮末 final」对账会看到同一片文本/end 不一致（流式带尾部换行、final 不带）。
3. **TTS trim 影响**：句间空白归后句开头意味着后续 piece 常有前导空白（如 `' Next one here.'`），raw splitSpeech 的换行也保留在片内；TTS 合成/显示若 trim 只能对副本做，绝不能改写返回 piece 的 text/start/end，也不要用 trim 后字符串算 offset/join/前缀；SpeechItem 的 chars 用未 trim 的 piece.text.length 还是 trim 后长度需统一，且要注意 N-2 的句间空白会计入首句之外的 hardCap/目标长度。首句前导空白裁掉、末尾 final 裁尾空白；非 final overhang 也去首尾空白，所以流式预览用 overhang 会暂时看不到句间前导空格，属预期但调用方需知晓。
4. **thinking / 空结果**：stripInlineThink 仅认开头纯空白后字面 `<think>`，大小写/属性/中间标签不剥；未闭合时 splitForSpeech 返回 EMPTY（complete=true），调用方需保留 thinking 状态（见 N-6）及 final 时未闭合思考内容按设计丢弃。失败回退「切句失败整段入队」仍需接线层 try/catch（本纯函数常规坏输入不抛，但无兜底入队）。
5. **选项/旧能力映射**：新 options 为 `minFirst/maxFirst/rest/fallbackPunctAt/final`（DEFAULTS 8/60/32/20），旧 createSpeechSplitter 是 `minFirst/maxFirst/minRest/maxRest/maxChars`；设计 §3.9 配置键映射与总字数上限 maxChars 在新 API 中无对应（旧 `splitSpeechChunks` 有 maxChars 测试），若产品需要总量截断需接线层补，不能假定 splitter 有。

**Markdown 清理是否覆盖旧测试样例：基本覆盖，但有边界缺口**：

- 旧 `tests/voice.test.mjs:68-75` 的 `stripForSpeech` 样例被新测试 L584 原样采用，且输出逐字节一致（旧测试只断言 includes，新测试断言完整等于 `'标题 看 这里 和 代码 强调 内容'`）；本次探针确认旧/新 11/11 良构样例一致。
- 旧 `tests/voice-split.test.mjs:33-45` 的 fence 跨增量样例语义已覆盖：新测试 L602-635 覆盖完整 fence/未闭合/跨半截反引号，且探针用旧增量序列对照输出一致；旧 voice-split 的 `Hello world. Next one here.` 样例在新实现中 trim 后一致（差在 B-1 后句前导空格，见 §3.3）。
- 未覆盖/差异：旧 `maxChars` 总量上限测试无新对应；旧实现没有的 Markdown 流式前缀在本次 200 组+定向探针已覆盖但未纳入 tests；边缘如 `# - x`、相邻 fence 粘连、未闭合/四反引号 fence、落单反引号 final 字面保留等旧测试也未覆盖，建议 M2-4 接线测试补上或由产品裁定口径。

---

**最终裁定：needs_revision**。B-1 原缺陷 / B-2 / M-1 / L-1..L-5/L-7 大体已修且负控真红，但 N-1 是真实、可复现、违反「前缀稳定性 0 失败」的新阻塞回归（随机 200 组 3 次前缀失败 + 确定性最小复现），且 N-2 说明 B-1 空白归后句改造还引入了空白片/长度预算问题。需修 N-1（建议一并处理 N-2）并补回归后重新复审。

本报告仅新增/修改 `docs/review/m2-2b-splitter.md`；未改 `src/`、`tests/` 或其他 `docs/`，未提交 git。变异期间对 splitter.js 的临时写入均已按原始字节恢复并核对 SHA-256 一致。
