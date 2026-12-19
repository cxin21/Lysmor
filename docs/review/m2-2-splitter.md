# M2-2 切句与思考剥离纯函数审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/speech/splitter.js`（新增，214 行）
  - `dsh-plugin/lysmor-companion/tests/splitter.test.mjs`（新增，19 例）
  - `dsh-plugin/lysmor-companion/tests/index.js:67`（`import './splitter.test.mjs'` 登记）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.2 第 4/6 条与失败回退（846-852 行）、§3.9 配置默认（624 行）、§3.3 SpeechItem（484-494 行）
- 审查日期：2026-12-17；环境：Windows，Node `v22.23.4`
- 范围说明：工作树有大量并行未提交改动；本报告只判定 M2-2 自身增量。`splitter.js` 全仓无业务引用（仅测试直接 import），旧 `voice.js` 的 `createSpeechSplitter` 仍在使用，属「不接线」纯函数切片。

## 结论

**needs_revision**。

核心切句与思考剥离实现质量较高：本卡 19/19 通过，全量 323 例 322 pass / 1 skip 通过；随机 200 组、19,519 次前缀调用**前缀稳定性 0 失败**；3 组变异负控全部真红并逐字节恢复；三入口纯函数语义、DEFAULTS 数值、几何阈值、overhang、`<think>` 字面剥离主路径均符合设计。

但独立探针发现 2 个必须先裁定/修正的问题：

1. **B-1（阻塞，契约不满足）**：`final=true` 时 `pieces.map(p=>p.text).join('')` **不能覆盖原文（只差首尾空白）**。200 组随机文本中 **118 组**拼回后与 `原文.trim()` 不等（全部为句间空白丢失，非空白字符零丢失）；例如 `Hello world this is a test. Next sentence is here.` 拼回为 `Hello world this is a test.Next sentence is here.`（丢句号后空格）。要求的前缀探针断言因此失败，也影响「已播句子写回」若用 join 还原英文正文。
2. **B-2（高，硬上限被突破）**：终止符/右引号连跑没有长度上限。59 个汉字 + 100 个 `！` 会切出 **159 字**的 piece 且 `degraded=false`；后续句 13 字 + 100 个 `！` 切出 113 字；全是 100 个 `！` 切出 100 字。随机 200 组中也有 3 例后续句达 49/49/50 字（> maxRest=48）。「60 字硬切 / 后续 48 上限」只在无长终止符连跑时成立，长标点/关闭引号连跑会产出超大 TTS 句。

另有 **Markdown 代码块回归风险**（相对旧 `voice.js` 是真实行为退化，但当前未接线，不阻塞 M2-2 纯函数验收，列为 **M2 遗留、接线前必须处理**）及若干 low 级口径/边界建议，详见 §5、§6。

## 1. 测试基线

```text
cd dsh-plugin/lysmor-companion
node --test tests/splitter.test.mjs
# tests 19 / pass 19 / fail 0 / skipped 0 / cancelled 0 / todo 0

node --test tests/
# tests 323 / pass 322 / fail 0 / skipped 1 / cancelled 0 / todo 0
```

- 单文件 19 例全过（TAP `1..19`，`# pass 19`）。
- 全量 323 例 322 pass / 1 skip：唯一 skip 是「集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时）」因未设 `LYSMOR_SESSION_DIR` 跳过；无失败。
- 全量数字为本次运行时点实测，包含并行会话已登记的其他用例文件；`tests/index.js` 亦为并行改动叠加状态。

## 2. 设计对照表

| 设计条目（依据） | 实现证据（splitter.js） | 判定 | 备注 |
|---|---|---|---|
| §3.9 默认：`splitMinFirst 8 / splitMaxFirst 60 / splitRest 32` | L40 `DEFAULTS={minFirst:8,maxFirst:60,rest:32,fallbackPunctAt:20}` 且冻结 | 一致 | 数值一致；配置键名 `splitMinFirst` 等在插件源码中尚无引用（未接线，符合本卡范围），M2 接线时需映射到 options |
| §5.2-4 首句 `minFirst 6–8` | L176-178：首句 target=minFirst=8；不足 8 字遇终止符只跳过不切 | 一致 | 选项可覆盖；非法值回落默认 |
| §5.2-4 首句 20 字无句末标点按 `，、；：` 降级切 | L40 fallbackPunctAt=20；L143-156：len≥20 时在已扫过的最新降级标点切（取最后一个/之后遇到的第一个），`degraded=true` | 基本一致 | 实现 `FALLBACK_PUNCT='，,、：:'`；设计列表里的 `；` 在实现中属于 ENDERS（L42），≥8 字遇分号按正常终止符切、<8 字被跳过且不作降级标点（低风险口径差异，见 L-6） |
| §5.2-4 / 首句 60 字硬切 | L178 hardCap=maxFirst=60；L157 len≥hardCap 硬切 | 有条件成立 | 70 个无标点汉字实测切 60 + overhang 10，`degraded=true`；但终止符连跑可突破（B-2） |
| §5.2-4 后续 20–48；几何 8→16→32 封顶 | L176 target=`min(rest, minFirst*2^pieces.length)` = 16（第2句）→32（第3句起）；L92 maxRest=`round(rest*1.5)`=48 | 一致 | 实测几何句长 `[8,20,37,32]`；后续硬上限 `[8,16,48]` + overhang 12，final 后 `[8,16,48,12]` |
| §5.2-4 显式返回 overhang | L196-197 返回裁剪后的 overhang 与 `complete=overhang===''` | 一致 | 非 final 的终止符/句末点先留 overhang |
| final=true 冲尾 | L187-194 剩余非空白作为最后一句冲出，`complete=true` | 一致（按实现注释） | 冲尾不置 degraded 为显式设计；尾段 40 字 > rest 32 也不标 degraded（L-2/残余口径） |
| ASCII '.' 规则（设计/任务探针） | L97-105 `isTerminatorAt`：仅后继空白/CJK/右引号右括号或 final 时才算句末；L142 缓冲区末尾 '.' 非 final 待定 | 一致 | `3.5`、`out.txt`、`src/a.js` 不切；末尾点 final=false 待定、final=true 落刀。注意：`Done. Next` standalone 默认不切，因 `Done.` 仅 5 字 < minFirst=8（规则内在张力，见 §3 说明） |
| 连续终止符 + 右引号/右括号归前句；换行是终止符 | L42-44 ENDERS/RUN_ENDERS/CLOSERS；L122-126 连跑并归入前句 | 主路径一致 | 换行归前句且保留在 piece 尾部，与文件头「首尾纯空白裁掉」表述不一致（L-5）；连跑无上限（B-2） |
| §5.2-6 `<think>` 保守剥离（只在开头、只剥首个、未闭合流式不吐字） | L201-207 只认 index 0 字面 `<think>`/`</think>`；未闭合 `thinking:true,text:''` | 一致 | 字面/属性/大写/前导空白实测行为见 §3；在开头但前导空白/换行/大小写/属性时不剥，属保守口径，但真实模型前导换行会漏剥（L-4） |
| §5.2 组合 `splitForSpeech` | L210-213 先 `stripInlineThink`，thinking 返回空 split，否则切剩余文本 | 一致 | 未闭合即使 final=true 也返回空；offset 基准变为剥除后的文本而非原始入参（L-1） |
| §5.2 失败回退：坏输入整段/不抛 | L165 `typeof text==='string'?text:''`；L167 全空白 EMTPY；options 非法回落 DEFAULTS | 一致（纯函数范围） | 14 类坏输入不抛；10 万无标点不抛。设计「切句失败则整段入队」是调用方回退策略，本纯函数不抛且未接线，需 M2 接线层实现 |
| §3.3 SpeechItem | splitter 返回 `{pieces:[{text,start,end}],overhang,complete,degraded}` | 不直接产出 SpeechItem（合理分层） | `id/seq/lane/kind/sentenceId/chars/tts` 由接线层补；`chars` 可直接取 `piece.text.length`，但 B-1 的 join 丢空白需要在写回口径中处理 |
| 无 IO/依赖/不改其他文件 | 全文件无 import/fetch/fs/定时器等；仅字符串与 Math.round；`src/speech/` 仅 splitter.js；测试用 import 仅 self | 一致 | 仓库大量其他改动为并行会话既有，本卡无引用其他文件；未发现本卡改动第三方文件 |

## 3. 独立探针结果

探针脚本放在临时目录（`%TEMP%/rev-m22-probe.mjs`，不在仓库内，未提交），通过绝对 file URL 直接 import 真 `src/speech/splitter.js`，并用自造/随机文本直调三入口；15 组确定性探针全部通过（判据为我自写断言）。旧实现对照另 import `src/voice.js` 的 `splitSpeechChunks`/`stripForSpeech`。

### 3.1 确定性探针

| # | 探针 | 实测结果（摘要） | 判定 |
|---|---|---|---|
| 1 | DEFAULTS 冻结/值 | `{minFirst:8,maxFirst:60,rest:32,fallbackPunctAt:20}`，`Object.isFrozen=true` | PASS |
| 2 | 首句 <8 字不切、留 overhang | `splitSpeech('好。')` → `{pieces:[],overhang:'好。',complete:false,degraded:false}`；`splitSpeech('嗯。好的。')` → pieces=[] | PASS |
| 3 | 20 字降级（逗号） | `今天的天气真的很好呀，我们一起去公园散步吧然后回家。`：逗号在 index 10，piece=`今天的天气真的很好呀，`（11 字），overhang 余段，`degraded=true`；多逗号样本取 20 字内最后一个（index 11） | PASS |
| 4 | 20 字内无降级标点 | 等到 20 字后遇到的第一个逗号才切，piece 以该逗号结束，`degraded=true` | PASS |
| 5 | 首句 60 字硬切 | 70 个 `啊`：非 final `[{len:60}],overhang='啊'×10,degraded=true`；final `[60,10]`，complete=true | PASS |
| 6 | 后续几何 16/32 封顶 + 48 硬切 | 自造四句 final 句长 `[8,20,37,32]`，degraded=false；第 2 句目标 16、第 3/4 句目标 32（第 4 句 32 字正好切）。后续 60 无标点：`[8,16,48]`+overhang 12，degraded=true；final `[8,16,48,12]` | PASS |
| 7 | ASCII 点：小数/文件名/复合路径 | `版本号是 3.5 没问题。`、`请打开 out.txt 和 src/a.js 这两个文件。`、`The file is out.txt and src/a.js here.`（final=true）均各为 1 个整句 piece，不切在内部点，degraded=false；中文句加尾随正文时在真实句号处切成 1 句 + overhang `后面还有字` | PASS |
| 8 | ASCII 点：句末点待定/落刀 + `Done. Next` | `This sentence is long enough.` 非 final pieces=[] overhang=原句；final 整句落刀。上下文 `The work is done. Next` 非 final → `['The work is done.']`、overhang `Next`；final → `['The work is done.','Next']`。**standalone `Done. Next` 默认 minFirst=8 不切**（非 final [] overhang 全串；final 仍为单句 `Done. Next`），`{minFirst:2}` 时才切成 `['Done.','Next']`；原因是 `Done.` 仅 5 字 < minFirst（按 minFirst 规则应如此，非实现缺陷；但若验收要求字面 `Done. Next` 默认即切，则与首句 <8 不切规则冲突，需要明确探针口径） | PASS（按 minFirst 规则）；口径需注意 |
| 9 | `<think>` 字面/大小写/属性/前导空白/未闭合 | 闭合 `<think>先想一想\n再算一下</think>今天天气真不错。我们出去走走吧！` → `{text:'今天天气真不错。我们出去走走吧！',thinking:false,stripped:true}`；未闭合/仅 `<think>` → `{text:'',thinking:true,stripped:false}`；中间标签/仅闭合标签/`<thinking>`/`<think foo="1">`/`<THINK>`/`<think >`/前导两空格/前导换行/前导 `<thi` 均不剥（stripped=false,thinking=false） | PASS（符合保守字面契约；见 L-4） |
| 10 | `splitForSpeech` 组合 | 闭合样本等于对 peeled.text 的 splitSpeech(final=true)，2 句且不含 think；未闭合 final=true → EMPTY；正文中间 `<think>` 不剥并入普通文本切；普通文本与 splitSpeech 相同 | PASS（offset 见 L-1） |
| 11 | 坏输入/空/空白/非字符串/超长/深冻结 | 14 类坏输入（含 null/undefined/0/42/true/false/{}/[]/函数/Symbol/BigInt/空串/空白）全部 EMTPY 不抛；`stripInlineThink` 非字符串全部空结果不抛；`splitForSpeech(null)` EMPTY；10 万无标点非 final 2083 piece（首 60、其余≤48），final 2084 piece 拼回全长、overhang=''、degraded=true，两调用共 18.6ms；深冻结 options 调用前后不变、无异常 | PASS |
| 12 | 正常路径不修改入参/返回值独立 | 冻结 options（含嵌套冻结）调用前后 JSON 相同；splitter 不写 options/text；每次返回新数组/新对象 | PASS |

### 3.2 随机 200 组：前缀稳定性与 final 覆盖

生成器：种子 `20261217`，200 组，每组强制包含中文、英文、数字/文件名（`3.5`/`out.txt`/`src/a.js` 等）、标点、换行（`\n`/`\r\n`）、`<think>` 变体（闭合/未闭合/属性/大写/片段），并随机拼接空白与 8–30 个额外 token；文本总长 19,319 UTF-16 字符。

对每组对每个前缀 `k=0..len(text)` 直调 `splitSpeech(text.slice(0,k))`（非 final），与 `splitSpeech(text,{final:true})` 的 pieces 比较：

| 指标 | 结果 |
|---|---|
| 随机组数 / 总字符数 | 200 / 19,319 |
| 前缀调用总次数 | **19,519** |
| pieces 不是 final-full pieces 前缀 | **0** |
| offset 失效（start/end 非整数、越界、start>=end、text!==prefix.slice） | **0** |
| 较上一前缀重切（旧 pieces 未原样保留） | **0** |
| 非 final 整串 pieces 不是 final-full pieces 前缀 | **0** |
| 抛异常 | **0** |
| final=true 后 complete!==true / overhang!=='' / 非空白文本却空 pieces | **0 / 0 / 0** |
| final=true 严格拼回 `pieces.join('') === 原文.trim()` | **失败 118/200** |
| 其中纯空白差异 / 非空白字符丢失 | **118 / 0** |
| 首句 piece >60 / 后续 piece >48（随机组） | 0 / **3**（49、49、50 字，样本 ti=81/108/165，尾部终止符连跑造成） |

**前缀稳定性结论**：19,519 次调用全绿，无失败样本；非 final 待定规则（终止符连跑触底、末尾 ASCII `.`）处理正确，非 final 前缀只吐出 final-full 前缀子集。

**final 拼回覆盖失败样本（B-1）**：

- 随机样 ti=2（原文截选 JSON）：`...点点头<thiis; Next<think attr="1">...` → 拼回 `...点点头<thiis;Next<think attr="1">...`（`;` 句末后的空格被丢）。
- 确定性样：`Hello world this is a test. Next sentence is here.`
  - pieces：`['Hello world this is a test.', 'Next sentence is here.']`
  - offsets：`[0,27], [28,50]`（index 27 是空格，被 `skipWs` 跳过，成为两 piece 间空白缺口）
  - `join('') = 'Hello world this is a test.Next sentence is here.'`，不等于 `原文.trim()`（只差中间 1 个空格）。
- 确定性样：`第一句话已经足够长了。  第二句话也已经足够长了。`
  - offsets `[0,11], [13,25]`，join 丢 index 11–12 的两个空格。
- 200 组中 118 组都是此类纯空白差异；无任何非空白字符丢失，piece 自身 `text === raw.slice(start,end)` 均成立。

### 3.3 Markdown 代码块：旧实现 vs 新实现（M2 遗留风险）

样本（外层用四反引号围栏，避免嵌套 js fence 提前截断）：

````text
好的，我先看一下代码。
```js
const answer = 42
console.log("done.")
```
然后我再告诉你结果怎么样，请稍等一下。
````

新实现 `splitSpeech(md,{final:true})` 的 4 个 piece 文本（JSON 转义显示，`\n` 为换行，反引号是内容）：

````text
[
  "好的，我先看一下代码。\n",
  "```js\nconst answer = 42\n",
  "console.log(\"done.\")\n```\n然后我再告诉你结果怎么样，",
  "请稍等一下。"
]
````

| 实现 | 实测输出 | 是否朗读代码块内容 |
|---|---|---|
| 旧 `voice.js` `splitSpeechChunks`（`createSpeechSplitter`，约 320-340 行 fence 状态机 + emitPiece 走 `stripForSpeech`） | `['好的，我先看一下代码。', '然后我再告诉你结果怎么样，请稍等一下。']` | **否**（整段 fenced 代码块被丢弃；`stripForSpeech(md)` 同样把 fenced/inline 代码与 Markdown 噪声清掉） |
| 新 `splitSpeech(md,{final:true})` | 4 个 piece（见上方代码块）：代码块行与反引号全部留在 pieces 里 | **是**（`const answer`、`console.log` 与 fence 标记都在 pieces 中，会被送 TTS） |

旧代码证据：`src/voice.js:317` 注释明示「fenced 代码块内的内容整段丢弃（不朗读）」；`src/voice.js:330-364` `feed()` 维护 `inFence/tail` 丢弃 fence 内容；`src/voice.js:389` `emitPiece` 调 `stripForSpeech`，后者 `src/voice.js:297-311` 还会清 fenced block、反引号、链接、标题/列表/强调符等 Markdown 噪声。新 `splitter.js:36-37` 文件头自述「刻意不做：不识别 Markdown 代码块（fence 里的换行与句点按普通文本切）」，全文件无 Markdown/fence 处理，测试也未覆盖。

**结论**：相对当前现状（旧 `createSpeechSplitter` 在 `src/index.js:630,660` 仍在用）这是**真实的回归风险**：若 M2 接线时按设计 §5.2「`speech/splitter.js` 替换 `voice.js:320-340`」直接把原文本流喂给新 splitter，而不同时保留 fence 状态机/前置 `stripForSpeech`，模型回复里的代码块会被朗读。当前新 splitter 尚未接线（全仓 grep 无业务引用），所以**不阻塞 M2-2 纯函数切片验收，但必须列为 M2 接线前必须解决的遗留项（M-1）**；接线时应把旧 `createSpeechSplitter` 的 fence 丢弃（含跨增量半截 fence 标记的 tail）与 `stripForSpeech` 的 Markdown 清理一起迁移/组合，并补回归用例。

### 3.4 额外边界探针

- **B-2 终止符连跑无上限**：
  - `'啊'.repeat(59)+'！'.repeat(100)`，final=true → 1 个 piece 长度 **159**，`degraded=false`（预期 ≤60 的硬切失效）。
  - `'甲'×7+'。'+'二'×15+'。'+'乙'×13+'！'.repeat(100)`，final=true → piece 长度 `[8,16,113]`，`degraded=false`（后续句 maxRest=48 失效）。
  - `'！'.repeat(100)`，final=true → 1 个 piece 长度 100，`degraded=false`。
  - 随机 200 组中 3 例后续句 49/49/50 字（略超 48）。
- **emoji 代理对**：`'a' + '😀'.repeat(40)`（共 81 UTF-16 单元）非 final 硬切：首 piece `start=0,end=60,len=60`，末尾码元 `0xD83D`（高代理），overhang 开头为对应低代理，两段均含孤立代理项（拼接仍可还原原文）。送 TTS/编码时可能变 U+FFFD（L-3）。
- **final 冲尾不标 degraded**：`'甲'×7+'。' + '乙'×40` 非 final → pieces=[8]、overhang=40、degraded=false；final=true → pieces=`[8,40]`、degraded=false（尾段 40 > rest 32 也不标降级；符合实现注释「final 冲尾不算降级」，但质量指标需知晓，L-2）。
- **英文缩写**：`We use e.g. apples and oranges.` final=true → `['We use e.g.','apples and oranges.']`；`This is Mr. Smith and he is nice.` → `['This is Mr.','Smith and he is nice.']`（在 `e.g.`/`Mr.` 的点处切，文件头已声明残留；若接线后模型常见英文缩写，建议后续补缩写例外，L-7）。
- **前导空白 + `<think>`**：`splitForSpeech('  <think>秘密</think>正文很长足够长了。',{final:true})` → `['<think>秘密</think>正文很长足够长了。']`（因标签不在 index 0 不剥，思考内容进正文/会被朗读；见 L-4）。
- **换行归属**：`splitSpeech('第一行已经足够长了\n第二行也足够长了',{final:true})` → `['第一行已经足够长了\n','第二行也足够长了']`；换行符保留在前一句 piece 末尾，与文件头「首尾纯空白裁掉」不完全一致（测试 `tests/splitter.test.mjs:116,122` 也明确断言换行归前句），TTS 无害但 offsets 含换行（L-5）。

## 4. 变异负控记录（真做并恢复，记 sha256）

方式：临时脚本备份原始字节，对 `src/speech/splitter.js` 做单一变异，真跑 `node --test tests/splitter.test.mjs`，`finally` 写回原始字节并核对 SHA-256；`tests/` 未做任何改动。原始/恢复后 SHA-256 均为 `90246DEF494B81D7DA29EF7B51A4D82A4278D7135B91F2454CE2017AC0B078C2`。`tests/splitter.test.mjs` SHA-256 前后均为 `5EA692783718F426CE7E73DDE0130605BE1067A09FA8C36049AE9AE6DDADB2DE`（未改）；`tests/index.js` 是共享登记文件，审查期间被并行会话继续追加（观测到 sha256 从 `D6C3E77F561D719A6B2FBE731AACE4772F925E0D2CC14933DD56A9591BE374CA` 变为 `0816420F3B062689C69006FFD6E12476F15E18B4060A86FF5B659BEBD064947D`，splitter 登记仍为 L67），非本次审查改动；本次变异脚本只写 `src/speech/splitter.js` 并立即写回。

| 组 | 变异内容（临时） | 变异后 sha256 | 结果（tests/pass/fail/skipped） | 变红用例 | 恢复后 sha256 |
|---|---|---|---|---|---|
| a | 删除 L125 `if (e === n && !final) return null`（末尾终止符立即切，去待定） | `B8A5121057230372AE1CB442A7099E593C4288C1B4999C722340A5B8FB3D41E7` | 19 / 16 / **3** / 0，exit 1 | ① 中文多句标准切分…；② 首句过短「好。」不切…；③ **前缀稳定性：逐字符累计…** | `90246DEF…B078C2` ✅ |
| b | 删除 L187-195 `if (cfg.final){…}` 整段冲尾（overhang 永不冲出） | `8CB1B0F1567AE1CD56006162B8F202FD72F3B617186A7521B0CFB20033A148C3` | 19 / 9 / **10** / 0，exit 1 | 首句过短…、final=true 冲尾…、前缀稳定性…、fallbackPunctAt…、首句 maxFirst=60…、后续句硬上限 48…、ASCII 句点…、连续终止符…、splitForSpeech 组合…、超长无标点不抛…（共 10） | `90246DEF…B078C2` ✅ |
| c | `isTerminatorAt` 对 `.` 恒 `return true`（见点就切） | `10F59493BFB684834CC4E03CBD7DCB230797922901D82F881874212C54F75E0A` | 19 / 18 / **1** / 0，exit 1 | ASCII 句点：小数点/文件名不在点处切；点后空白/CJK/结束才算句末 | `90246DEF…B078C2` ✅ |

**结论**：3 组变异全部被现有用例杀死，无「不变红」缺口；a 直接命中断言要求的前缀稳定性测试，b 命中 final 用例，c 命中 ASCII 点用例。恢复后重跑 `node --test tests/splitter.test.mjs` 19/19 通过，原 sha 不变。

## 5. 问题清单

| ID | 级别 | 问题与证据 | 建议 |
|---|---|---|---|
| B-1 | **Blocker（契约）** | `final=true` 的 pieces 文本 join 丢句间空白：200 组随机 118 组与 `原文.trim()` 不等（全部空白差异，非空白 0 丢失）；`Hello world this is a test. Next sentence is here.` join 少 1 空格；中文句号后两个空格同样丢失。实现 L173 每 piece `start=skipWs`、L126/L183 cut 在终止符后不含后续空白、L196 overhang 再 trim；现有测试只逐 piece 验证 slice，不验 join，所以绿。 | 二选一并落成文档+测试：① 契约要求拼回原文则保留句间空白（例如让空白归前 piece 或下一 piece 文本，或额外返回 gap 区间），并保证前缀稳定与 offset 一致；② 若只为 TTS、写回用 offset 切片，则把「pieces.join 不覆盖句间空白」写成显式契约并让写回层使用原文切片/补空白，同时修正任务要求的覆盖断言。另注意 splitForSpeech 的 offset 基准问题（L-1）会放大②的难度。 |
| B-2 | **High（边界硬上限）** | 终止符/关闭引号连跑 L122-126 一直 `while(isRunChar)` 到尽头，`e-start>=target` 即整跑返回，无 maxFirst/maxRest 限制：59 字 +100×`！` → 159 字 piece 且 degraded=false；13 字 +100×`！` → 113；全 `！`×100 → 100；随机 3/200 后续句 49/49/50 >48。与「60 字硬切、后续 48 上限」及流式首声/单句时长预算冲突。 | 在连跑扩展后仍强制总长 ≤ maxFirst/maxRest（可在到达硬上限处截断，剩余标点归后句/作独立块；或先检查 hardCap 并对连跑分段），并补「长终止符连跑在 60/48 上限内」的用例与 degraded 语义。 |
| M-1 | M2 遗留（接线前阻塞） | Markdown fenced code block 相对旧实现回归：旧 `voice.js:317,330-364,389` 丢弃 fenced 代码块并 `stripForSpeech` 清 Markdown，新 splitter L36-37 刻意不处理；新 pieces 含 fence 标记、`const answer`、`console.log`，接线后会朗读代码。当前未接线，故不阻塞本纯函数切片。 | 接线时保留旧 `createSpeechSplitter` 的 fence/tail 丢弃状态机并组合 `stripForSpeech`（注意流式与 maxChars），或在上游提供已清 Markdown 的文本；补含跨增量 fence 标记的回归用例。 |
| L-1 | Low（API 口径） | `splitForSpeech` 把 `peeled.text` 交给 `splitSpeech`，pieces 的 start/end 是剥离后文本下标，不是入参原串下标：闭合样本首句 `start=0,end=8,text='今天天气真不错。'`，但 `raw.slice(0,8)='<think>先'`；文件头 L23「原串 UTF-16 下标」容易被理解成 splitForSpeech 也成立，现有测试未验 splitForSpeech offsets。 | 文档明确 offset 基准；如需映射原串，返回 `offsetDelta` 或保留原串下标；补一条 splitForSpeech offset 用例。 |
| L-2 | Low（残余口径） | final 冲尾不置 degraded：`首句8字。 + 40×乙` final 输出 `[8,40]` 且 degraded=false（尾段 > rest=32）；符合实现注释「final 冲尾不算降级」，但若下游用 degraded 统计「非理想切句/超目标句」，会漏掉 final 尾段超 rest 的情况。 | 明确 degraded 定义；如需观测尾段超 target 可加单独字段或 final 语义说明，加用例固化。 |
| L-3 | Low（Unicode） | 按 UTF-16 code unit 硬切可拆代理对：`'a'+'😀'×40` 首 piece 60 units 末尾为高代理 `0xD83D`，overhang 起首为低代理；TTS/编码可能出现替换符。 | 硬切/边界切时避免落在高代理与低代理之间（回退/前移 1 个 code unit），并允许 piece 长度略变；补 emoji 用例。 |
| L-4 | Low（防御性剥离） | 只认 index 0 字面 `<think>`：前导空格/换行、`<THINK>`、`<think foo>`、`<think >` 均不剥；`splitForSpeech('  <think>秘密</think>正文…')` 会把思考内容当正文切（实测含 `<think>秘密</think>…`）。属设计「保守剥离」可接受范围，但模型输出常见前导换行/空格的现实下会漏。 | M2 接线/后续可在不破坏保守原则下允许开头纯空白后匹配字面标签（同时偏移/输出口径同步），并为前导空白/大小写/属性写清不支持契约；测试已覆盖大部分不剥分支。 |
| L-5 | Low（文档/归属） | 文件头 L23 说「首尾纯空白裁掉」，但换行是终止符并归前句，piece 可带尾部 `\n`/`\r\n`（测试 L116/L122 明确断言，这是有意行为）；仅属注释与实现的措辞不一致。 | 修正注释为「句首空白裁掉；终止符连跑（含换行）归前句保留；final 冲尾裁尾空白」，避免调用方误以为 piece 两端已 trim。 |
| L-6 | Low（设计口径） | §5.2 降级标点写 `，、；：`，实现 `FALLBACK_PUNCT='，,、：:'` 不含 `；`，因 `；;` 在 ENDERS 里作为正常终止符；<8 字时的分号被跳过不会在 20 字降级使用。 | 文档对齐（分号已是终止符；降级集补充 ASCII `,`/`:`），不阻塞。 |
| L-7 | Low（英文残留） | 英文缩写 `e.g.`/`Mr.` 后接空白且句长达到目标会切在缩写点：`We use e.g. apples and oranges.` → `['We use e.g.','apples and oranges.']`；文件头 L37 已声明不做缩写。 | 接受为已声明残留；若接线后英文回复多，后续补常见缩写/首字母缩写白名单并测。 |

## 6. 未覆盖与后续建议

- **现有 19 例未覆盖的断言/边界**：① final=true pieces.join 与原文（仅首尾空白差异）的一致性；② 终止符/关闭符长连跑突破 maxFirst/maxRest；③ emoji 代理对/组合字符在硬切边界；④ Markdown fenced/inline 代码块与跨增量 fence 标记；⑤ `splitForSpeech` 的 offset 基准；⑥ 前导空白/换行后的 `<think>`、大写/属性标签（现有只测了部分不剥）；⑦ 英文缩写切分；⑧ final 尾段 > rest 的 degraded 口径。建议修订时至少补 ①②③⑤ 和 Markdown 回归，避免测试全绿但契约缺口。
- **接线层待办（M2 后续，不在本卡改）**：
  1. 把 §3.9 的 `voice.splitMinFirst/splitMaxFirst/splitRest`（默认 8/60/32）映射到 `options.minFirst/maxFirst/rest`，`fallbackPunctAt` 保持 20 或配置化；当前插件源码 grep 无这些配置键，DEFAULTS 只是纯函数默认。
  2. 用新 splitter 替换旧 `createSpeechSplitter` 前，先解决 M-1（fence 丢弃 + stripForSpeech Markdown 清理，含跨增量 fence tail），否则会朗读代码块。
  3. 落实设计失败回退「切句失败则整段入队」：接线层调 `splitSpeech`/`splitForSpeech` 的异常兜底（虽然本函数对常规坏输入不抛，仍应 try/catch 整段入队）；SpeechItem 的 `id/seq/lane/kind/sentenceId/chars/tts` 由接线层补齐。
  4. 写回「已播即算」：明确使用 pieces 的 `text` 还是原串 offset 切片；若 join pieces，需先处理 B-1 的空格丢失（尤其英文句间）；若用 splitForSpeech 的 offsets，需先处理 L-1 基准偏移。
  5. 流式 `<think>` 部分标签：实测前缀 `<thi` 被当普通文本返回，靠「首句不足 8 字不吐 piece」兜住前缀 <8 字不朗读；接线后若改变阈值/在别处输出 overhang 需重新核对，必要时做部分标签缓冲。前导空白/换行版本不剥的问题（L-4）建议接线前与产品确认模型输出格式。

---

**最终裁定：needs_revision**（B-1 违反明确要求的 final 拼回覆盖断言；B-2 突破硬上限；M-1 Markdown 回归列为 M2 接线前必须解决的遗留）。修订后需复跑本卡/全量测试并复核 3 组变异负控与原 sha；本报告未修改 `src/`、`tests/` 或除本文件外的 `docs/`，未提交 git。
