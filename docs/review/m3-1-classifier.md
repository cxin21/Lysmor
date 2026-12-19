# M3-1 审查报告：闸门模型分类层 `src/turn/classifier.js`
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：`dsh-plugin/lysmor-companion/src/turn/classifier.js`（367 行，新）、`tests/classifier.test.mjs`（24 例，新）、`tests/index.js` 登记行（第 74 行）。
- 审查基线 SHA-256：`181CD236C0F31A6A1F7A97E38F5A117BBC78A652F192C037D2E613AFBD8F931B`。
- 运行环境：Windows，Node `v22.23.4`。
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.3（规则层/模型层）、§3.4 RouteResult、§3.9 配置默认值、§7.1（`gate.modelEnabled`）、§8 负控要求；`src/turn/gate.js` 规则层。

## 结论

**needs_revision**。

模型解析、规则优先、失败回退（默认 work/L1）、超时 Abort、计时器清理、why 清洗与无共享状态等主路径均通过独立探针（78/78）；三组指定变异中 a/b/c 都真红并已逐字节恢复。但是 `obviousChitchat` 的「句末语气词 + 有限黑名单」寒暄快捷判定存在**高危误判**：必测工作句「再快一点吧」被直接判成 `talk/model/confidence 1`，`callModel` 调用 0 次，不会进入 steer；扩展对抗工作句 21 条中 18 条（85.7%）被抢走，包含「再试一下吧」「先这样吧」「取消了吗」「选 B 吧」等。该行为违反「宁可污染上下文，不可漏指令」的 fail-safe 方向，且现有回归测试没有覆盖句末为「吗/呢」或未列入 `TASK_WORDS` 的短工作句（见变异 b2：24/24 仍绿）。修掉该项前不建议通过。

## 1. 测试实跑

| 命令 | tests | pass | fail | skipped | 备注 |
|---|---:|---:|---:|---:|---|
| `cd dsh-plugin/lysmor-companion && node --test tests/classifier.test.mjs` | 24 | 24 | 0 | 0 | exit 0；变异恢复后复跑仍 24/24，exit 0 |
| `cd dsh-plugin/lysmor-companion && node --test tests/`（首跑） | 477 | 473 | 3 | 1 | exit 1；3 个失败全部位于 `tests/context-assembler.test.mjs`（用例 154/155/157，断言不含「人格v1」/「人格卡」） |
| `node --test tests/context-assembler.test.mjs`（隔离复跑） | 29 | 29 | 0 | 0 | 首跑 3 个失败未复现，非 classifier 引起 |
| `cd dsh-plugin/lysmor-companion && node --test tests/`（恢复后重跑） | 477 | 476 | 0 | 1 | exit 0；并行会话新增了用例，总数为 477；skip 1 为既有真实鱼脑离线跳过 |

- 说明：首跑与恢复后重跑的 pass/fail 差异只在 `context-assembler.test.mjs`，该文件隔离复跑全绿；`classifier.test.mjs` 24 例自始至终通过。
- `tests/index.js:74` 已登记 `import './classifier.test.mjs'`，全量入口包含本卡 24 例（全量里编号 410–433）。

## 2. 设计对照表

| 设计要求 | 实现证据 | 判定 |
|---|---|---|
| 模型层 JSON 只输出 `{route, confidence, why}` | `parseRouteOutput`（`:111-131`）只返回这三键，丢弃 extra/text/secret；`classify` 返回的 RouteResult 为 `route/confidence/source/why/latencyMs` + 可选 `level` | pass |
| 模型路由集合仅 `work/talk/note/newtask`；stop/backchannel 归规则层 | `ROUTES`（`:16`）冻结四值；模型输出 stop/backchannel/unknown 一律 `parseRouteOutput` 返回 null → 默认 work/L1（独立探针通过）；`:315-316` 的 stop→L3 是不可达死分支 | pass（附 low 死代码） |
| 预算默认 250ms（≤250ms） | `DEFAULTS.budgetMs=250`，`setTimeout(..., budgetMs)` + `Promise.race`；默认值正确；但 `budgetMs:300` 被接受且挂起调用实测 310ms 才回默认（`classifier.js:235` 无上限夹取） | 默认 pass；可配置上限缺失（low/medium，见问题 L-3） |
| `AbortController` 超时中止 | 每次 classify 新建 controller；超时回调 `controller.abort()`；挂起 Promise 与忽略 signal 的迟到有效输出均在预算附近返回 default，`signal.aborted===true` 且 abort 事件恰 1 次（独立探针通过） | pass |
| 低置信/超时/错误/空输出/坏 JSON/未知 route → 默认 work/L1 | 0.59/缺失/字符串/越界/布尔/数组/空串/未知 route/stop/backchannel/空输出/非 JSON/截断 JSON/async throw/sync throw/undefined/对象/非字符串/无 callModel/超时 全部返回 `{route:'work',source:'default',level:'L1',confidence:0,why:'默认路由'}` 且 shape 合法 | pass（默认值） |
| 低置信边界 0.6 | 0.59 → default；0.6 → model talk；parse 接受 0/1；`confidence` 缺失按 0 低置信 | pass |
| 明显寒暄（含吗/呢/呀且无任务指代）→ talk | 问候白名单与给定寒暄全对（8/8，0 调模型）；但工作短句「再快一点吧」及扩展 18/21 被直接判 talk、不调模型 | **FAIL（high，见 H-1）** |
| level 规则与 `gate.js` 一致：work L2 仅 `streaming && toolRunning===false` | `classifier.js:314` 与 `gate.js:170` 完全相同；探针 streaming/false→L2，true/undefined/0/thinking→L1；talk/note/newtask 无 level | pass（非 work 默认路由例外见 M-1） |
| 规则层优先，不被架空 | `classifyUtterance` 先同步跑 `rules`（默认 `gate.classifyByRules`）并原样返回首个 route 为 string 的 verdict；「停」→stop/L3、「嗯」→backchannel、实体+digest→work/rule，`callModel` 均 0 次 | pass |
| `why` ≤12 字、只读日志，模型复述原文被清洗 | parse 按码点截断 12 字（emoji 不切坏）；`sanitizeWhy`/`leaksUserText` 覆盖整段、ASCII 词、CJK bigram、单字；机密串/短机密/混淆空格连字符/中文 bigram/单字复述均变「模型判断」；返回 JSON 无原文或额外字段 | pass（清洗偏严见 L-2） |
| prompt 限长、防泄漏 | text 500 / task 240 / step 80 / elapsed 40 / last 200 按码点截断；实测超长输入 user prompt 1123 字、system 固定 308 字；digest 其他字段不送入；system 不含机密；`parseRouteOutput` 只回三键 | pass |
| 不接线：index.js/say.js 零引用 | `rg`/grep 全 `src/` 仅 `classifier.js` 自身出现导出名；`src/index.js`、`src/turn/say.js` 均零引用；say.js:194 仍是「模型层是 M3 本卡不接」默认 work | 属实 |
| `gate.modelEnabled` 关闭 → 回规则+默认 work | `classifyUtterance({modelEnabled:false})`：规则 `停` 仍返回 stop/L3；规则 null 时跳过 shortcut 与模型，返回 default work/L1；但 `src/config.js` 目前只有 `gate.enabled`，没有 `gate.modelEnabled/modelBudgetMs/minConfidence/defaultRoute` 字段 | 模块 API 路径存在；配置/接线未落地（本卡标注不接线，列为集成前置，非本卡 blocker） |
| RouteResult `source` 枚举 | 设计 §3.4 写 `'rule'|'model'|'fallback'`；实现默认源用 `'default'`（`:258,332`），与既有 say.js:195 及 M1-3 审查 L-3 一致 | 偏差（low，遗留 L-1） |

## 3. 独立探针结果

探针为审查者自写临时脚本（不在仓库内）：`C:\Users\Administrator\AppData\Local\Temp\rev-m3-1\probe.mjs`（78 项断言，全部通过：`checks pass=78 fail=0`）与补充计时探针 `probe2.mjs`。未复用测试夹具或断言。

### 3.1 规则优先与模型有效输出

- 规则命中：「停」→ `stop/rule/L3`、「嗯」→ `backchannel/rule`、带 digest 的「继续把 summary 命令补完」→ `work/rule/L1`，三者 `callModel` 调用次数均为 **0**；自定义 `rules` 返回对象时按同一引用原样返回且 0 模型调用。
- 四路由映射：work/talk/note/newtask 各自返回对应 route、`source:'model'`、confidence 原值；work 有 level，talk/note/newtask 无 `level` 键。
- JSON 容错：纯 JSON、```json 围栏、前后散文、首对象合法但 route/confidence 无效且有第二对象 → 均按预期；语义无效首对象**不回退**第二对象（默认 work/L1）。
  - 观察：首个花括号片段为**语法坏 JSON**（如 `说明 {not valid json} 然后 {valid talk}`）时，解析器跳过它取到后续合法对象并接受为 talk。测试 `tests/classifier.test.mjs:50` 已把「散文中的非法花括号块」作为噪声固化；若「首对象无效」只指语义无效则该行为符合现状；若要求语法坏也直接降级，需要明确口径（见 L-6）。
- `callModel` 参数实测：`{ system, user, signal, maxTokens:20, purpose:'route' }`，signal 为 AbortSignal，成功路径 `aborted=false`。
- level 矩阵：`{streaming,false}→L2`；`{streaming,true}→L1`；`{streaming,undefined}→L1`；`{thinking,false}→L1`；`{streaming,0}→L1`（与 gate 的严格 `=== false` 一致）。

### 3.2 失败路径、超时与计时器

- 失败矩阵全部返回 `work/default/L1/confidence 0`，且 `latencyMs` 有限非负：低置信 0.59；confidence 为 `'0.9'`、`1.1`、`-0.1`、缺失、null、空串、布尔、数组；route 为未知/stop/backchannel；输出为空串、空白、非 JSON、截断 JSON；async 抛错、sync 抛错、返回 undefined/对象/非字符串；未注入 `callModel`。0.6 边界 talk 被接受为 `model`。
- 超时（挂起 Promise，budget 20ms）：墙钟 23ms 返回 default work/L1；`signal.aborted=true`。
- 超时（忽略 signal，80ms 后才 resolve 有效 talk，budget 15ms）：15ms 返回 default；`signal.aborted=true`，abort 事件 1 次；等待 120ms 无 `unhandledRejection`。
- 计时器拦截（包装 `setTimeout`/`clearTimeout`）：success / lowConfidence / invalidJson / syncThrow / timeoutHang / asyncIterable 六条路径各创建预算计时器且全部被 `clearTimeout`，pending=0；`process.getActiveResourcesInfo()` 的 Timeout 计数 before/after=0/0。寒暄 shortcut 确认不创建计时器（补充探针：scheduled=0/cleared=0）。
- async iterable：正常分块拼接成功；async function 返回 async iterable 成功；中途抛错 → default；分块超长（100 块×100 字，截断后非 JSON）→ default 且只消费 41 块；超长但前段已有完整合法 JSON → 接受 talk 且只消费 42/200 块（截断在 4096 字符内）。
- **异步迭代器超时清理缺口**：构造 `next()` 第一次返回半截 JSON、之后永不 resolve 的 async iterable；budget 15ms 墙钟 31ms 返回 default、`signal.aborted=true`，但超时返回时 `iterator.return()` **未被调用**（`cleanedAtTimeout=false`，`nextCalls=2`）。见 M-2。

### 3.3 防泄漏、清洗与 prompt 限长

- 模型返回 why=机密串 `sk-live-TOPSECRET-42` 且带 `text/secret/extra/nested` 字段：返回对象仅 `confidence,latencyMs,level,route,source,why`，why=`模型判断`，序列化后不含 `sk-live`、`TOPSECRET`、「这个文件删除」等任何原文片段。
- 短机密 `sk-XYZ`、带空格/连字符混淆的 `s k - l i v e`、中文 bigram「紫罗兰密码」、单字原文「删」复述均被清洗为「模型判断」；不含原文的「寒暄」保留；why 缺失/空 →「模型判断」。
- **清洗过严观察**：文本「请把文件删掉」+ why「删除文件」→ 仅因共享 bigram「文件」被整体替换为「模型判断」；安全上偏保守，但丢失可塑性诊断信息（L-2）。
- prompt：`callModel.system` 固定 308 字、不含机密与用户文本；`user` 实测含 text 前 500 字、digest.task 前 240 字、step 前 80 字、elapsed 前 40 字、last 前 200 字；各超一位不出现；`digest.secret` 不出现；超长输入 user 全长 1123 字（<1300）。`parseRouteOutput` 仅三键；why emoji 按码点截到 12 不切代理对。

### 3.4 纯/无副作用与并发

- 深冻结入参（含 frozen digest）`classify` 与 `classifyUtterance` 均不抛且输入 JSON 不变；两次调用结果对象不同；修改上次结果（route/why）不影响后续调用。
- 调用期间不新增全局属性；不同 classifier 实例状态隔离（A 返回 talk、B 返回 work）。
- 同一 classifier 并发：slow 调用超时 default/work、fast 调用 5ms 返回 model/work；两个信号对象不同，`aborted` 分别为 `[true,false]`，无串扰。

### 3.5 配置入口边界观察（补充探针）

- `createClassifier({defaultRoute:'talk'})` 低置信/超时直接 `classify` 返回 `{route:'talk',confidence:0,source:'default',level:'L1',...}`（talk 带 level）；但经统一入口 `classifyUtterance({rules:()=>null, classifier})` 时因 `source==='default'` 不满足 `source==='model'`，被丢弃并回退成 work/L1。即 `defaultRoute` 接受四路由但统一入口只认 work（见 M-1）。
- `budgetMs:300` 的挂起调用实测 310ms 才返回 default，未被 250ms 上限约束；`budgetMs:0`（非法）回落默认约 265ms（正常 setTimeout 抖动）。

### 3.6 误判 talk 实测表（重点）

判定方式：`obviousChitchat(text)` 直判 + 端到端 `classifyUtterance({text, digest, workPhase:'thinking', toolRunning:false, classifier: createClassifier({callModel: 记账并返回 work JSON})})`。端到端中命中规则层的句子由 gate 先判；未被规则命中的才看 classifier；假模型仅用于识别是否走到模型路径，不会主动产出 talk。

#### 必测工作句（11 句）

| 句子 | obviousChitchat | 最终 route/source | level | why | callModel 次数 | 结果 |
|---|---|---|---|---|---:|---|
| 继续把 summary 命令补完 | null | work/rule | L1 | 实体+digest | 0 | OK |
| 以后别用那个库 | null | work/model | L1 | 任务需要 | 1 | OK |
| 把 out.txt 删掉 | null | work/rule | L1 | 实体+digest | 0 | OK |
| 改成 B 文件 | null | work/model | L1 | 任务需要 | 1 | OK |
| 停一下 | null | stop/rule | L3 | 句首停词 | 0 | OK（不是 talk） |
| 取消订单 | null | work/model | L1 | 任务需要 | 1 | OK |
| 别用 A 用 B | null | work/model | L1 | 任务需要 | 1 | OK |
| 这个下载速度好慢 | null | work/model | L1 | 任务需要 | 1 | OK |
| **再快一点吧** | **talk** | **talk/model** | - | **明显寒暄** | **0** | **MISCLASSIFIED（误判 talk）** |
| 给我看看 | null | work/model | L1 | 任务需要 | 1 | OK |
| 你先等等 | null | work/model | L1 | 任务需要 | 1 | OK |

- 必测工作句误判率：**1/11 = 9.1%**；直接 `obviousChitchat` 抢走 1 条。
- 必测寒暄 4 句「今天天气好吗 / 你在干嘛呢 / 吃了吗 / 晚安呀」+ 追加 4 句「在吗 / 晚上好呀 / 谢谢啦 / 辛苦了」：**8/8 全部 → talk/model、why=明显寒暄、callModel 0 次、正确率 100%**。

#### 扩展对抗工作句（21 句）

| 句子 | obviousChitchat | route/source | level | callModel | 结果 |
|---|---|---|---|---:|---|
| 再试一下吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 重新来吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 换个方式吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 简单点吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 快一点吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 慢一点吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 声音大一点吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 先这样吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 就这样吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 取消了吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 重启了吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 好了吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 行吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 这样行吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 停好了吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 再等等吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 能取消吗 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 选 B 吧 | talk | talk/model | - | 0 | MISCLASSIFIED |
| 别急呀 | null | work/model | L1 | 1 | OK |
| 再跑一遍吧 | null | work/model | L1 | 1 | OK |
| 帮我看看 | null | work/model | L1 | 1 | OK |

- 扩展工作句误判率：**18/21 = 85.7%**；合并必测+扩展 32 句：**19/32 = 59.4%**。
- 原因：`obviousChitchat`（`:142-155`）只要求「去空白标点后 ≤40 字 + 末字属于 `吗呢呀吧啊哈嘛哦啦呗` + 不命中有限的 `TASK_WORDS`/ASCII≥2 词」；`TASK_WORDS` 未包含「试/换/点/快/慢/先/取消/重启/好了/选」等高频工作词，且单字母 `A/B` 不触发 `ASCII_TOKEN_RE`。导致工作上下文中的「再快一点吧」「先这样吧」「取消了吗」「选 B 吧」被本地短路成 `talk` 且 `callModel=0`，既不 steer 也不取消，直接进入 T 对话路径，漏掉指令。
- 结论：**「寒暄快捷判定」当前不安全，是高危误判（按 high 报）**。设计允许「明显寒暄（含吗/呢/呀且无任务指代）→ talk」，但实现用不完整的反词表把非寒暄短句也吞掉；在「宁可污染上下文，不可漏指令」原则下，拿不准应返回 null 交模型，而不是本地断言 talk。

## 4. 变异负控记录（真做、逐组恢复）

基线文件已备份到临时目录；每组在 `src/turn/classifier.js` 上做单一变异，运行 `node --test tests/classifier.test.mjs`，`finally` 中从原备份恢复并核对 SHA-256。测试文件未改。

| 组 | 变异内容 | 变异后 SHA-256 | tests / pass / fail / skipped | 失败用例 | 结果 | 恢复后 SHA |
|---|---|---|---|---|---|---|
| 基线 | — | `181CD236C0F31A6A1F7A97E38F5A117BBC78A652F192C037D2E613AFBD8F931B` | 24/24/0/0 | — | 绿 | — |
| a | `DEFAULTS.defaultRoute: 'work'` → `'talk'`（超时/低置信/失败默认变 talk） | `1A624EB771BFAE7A6D28F10939BF1040EE0476BC4EF7FB36DEEED2CA7B93B6FB` | 24/19/**5**/0，exit 1 | #1 默认常量；#12 低置信；#13 超时；#14 throw/未注入；#15 空/坏/未知/stop | **真红**，对应测试承重 | 回 `181CD236…` ✅ |
| b（实体护栏去掉） | `obviousChitchat` 删除 `if (hasTaskReference(lower)) return null` | `072DDF41DE5C947D8C51207AE79D501EDAF044910DC40DE7D7932DF29FF8F17C` | 24/22/**2**/0，exit 1 | #8 工作句带语气词不得误判 talk（相关）；#24 纯/无副作用（无关 flake：真实时钟 `latencyMs` 期望 0 实测 1） | **真红**（#8 承重；#24 为测试时钟脆弱性） | 回 `181CD236…` ✅ |
| b2（补充，字面「任意含吗/呢判 talk」） | 在问候白名单后插入 `if (/[吗呢]/.test(lower)) return {route:'talk',why:CHITCHAT_WHY}`（绕过任务护栏） | `451982D108CE32E9366141C7C0CA9566C63D993A7A02C301D6281EC4FC7C4B6A` | 24/24/**0**/0，exit 0 | 无 | **未变红 = 测试缺口**（现有无任何含「吗/呢」的工作句用例；见 gaps） | 回 `181CD236…` ✅ |
| c | `why: sanitizeWhy(parsed.why, text)` → `why: parsed.why`（不洗原文） | `2E4D3D5AADB031D08D896A14D8468BCFE9BCD35AFC7715B5AF7DD4731AF631B9` | 24/23/**1**/0，exit 1 | #18 why 清洗/泄漏用例（实际失败于 `r2.why.includes('紫罗兰')` 为 true，`:287`） | **真红**，泄漏测试承重 | 回 `181CD236…` ✅ |

- 变异 b2 说明：验收单写「任意含吗/呢 都判 talk」时，按字面实现并不会打红现有 24 例——所有工作句用例只测了句末「吧/呀/啊」，没有含「吗/呢」的工作句。虽然主变异 b（删实体护栏）能打红 #8，但测试对「吗/呢」这一具体风险面是盲的，应补用例，不能把 #8 的红当作已覆盖 b2。
- 变异 c 说明：测试 #18 的第一段长机密 `sk-live-SECRET-9f8e7d` 超过 12 字，单靠 12 字截断就不会等于完整机密，因此该段断言即使不洗 why 也可能绿；真正打红的是后面的中文「紫罗兰」用例（以及单字用例）。应补一个长度 <12 的短机密断言（独立探针已实测短机密可被清洗；原实现通过）。
- 全部变异后恢复文件 SHA-256 精确回到 `181CD236C0F31A6A1F7A97E38F5A117BBC78A652F192C037D2E613AFBD8F931B`；恢复后 `classifier.test.mjs` 24/24 pass，exit 0；全量 `node --test tests/` 477/476 pass/0 fail/1 skip，exit 0。

## 5. 问题清单

### Blocker

无。

### High

- **H-1（high）`obviousChitchat` 寒暄快捷判定误杀工作短句，抢断指令不 steer。**
  - 位置：`src/turn/classifier.js:44-63`（词表/ASCII 正则）、`:142-155`（快捷判定）、`:270-275`（在调用模型前直接返回）。
  - 证据：独立探针必测工作句「再快一点吧」→ `talk/model/confidence 1/why 明显寒暄`，`callModel` 0 次；扩展 21 条工作句 18 条误判（85.7%），包括「再试一下吧」「先这样吧」「取消了吗」「重启了吗」「选 B 吧」。寒暄 8/8 正确并不能抵消该漏判。
  - 影响：工作短句被路由到 T 对话路径而非 `steer`/升级，可能丢失用户的修正、停止之外的追问或新约束；违反 §5.3「宁可污染上下文，不可漏指令」；本地短路无模型兜底。
  - 修复要求：把快捷判定收窄为正例白名单/窄句式（如精确问候、明确的纯寒暄整句），不要用「句末语气词 + 不完整任务反词表」单独决定 talk；不确定一律返回 null 交模型。至少补测：`再快一点吧`、`再试一下吧`、`先这样吧`、`取消了吗`、`重启了吗`、`选 B 吧`、`这样行吗`、`停好了吗` 以及句末为「吗/呢」但含任务词的句子（如在任务句尾加「吗/呢」）。

### Medium

- **M-1（medium）`defaultRoute` 配置与统一入口行为不一致，且非 work 默认结果带非法 `level`。**
  - 位置：`classifier.js:237`（允许 `ROUTES` 任意值）、`:254-262`（`fallback` 恒带 `level:'L1'`）、`:361-363`（`classifyUtterance` 只接受 `source==='model'` 的模型结果，其余硬回 work/L1）。
  - 证据：`createClassifier({defaultRoute:'talk'})` 低置信/超时直接 `classify` → `{route:'talk',confidence:0,source:'default',level:'L1',...}`；同结果经 `classifyUtterance` 被拒绝并变成 work/L1。talk 按 §3.4 不应有 level。
  - 影响：若接线方把 `gate.defaultRoute` 配成非 work，直接 classifier 调用产生形状违规，统一入口又静默忽略该配置，行为取决于入口。
  - 建议：若设计只允许 work 默认（§3.9 默认值 work、§5.3 低置信/超时/错误默认 work），将 `defaultRoute` 固定/校验为 `work` 并移除可配非 work；若确实支持配置，则统一入口应透传 classifier 的 default 结果、`fallback` 仅在 route 为 work/stop 时带 level（work→L1，stop→L3），talk/note/newtask 不带 level。补 `defaultRoute:talk/note/newtask` 路径测试。

- **M-2（medium）async iterable 卡在 `next()` 时超时返回，但不触发 `iterator.return()`，后台迭代器/流未收尾。**
  - 位置：`classifier.js:203-226`（`readModelOutput` 只在 finally 且 `signal.aborted` 时调用 `iterator.return()`，但 finally 要等当前 `await iterator.next()` 结束）、`:284-304`（超时只 abort + reject race）。
  - 证据：独立探针 `next()` 第一次返回半截 JSON 后永久挂起，budget 15ms 时返回 default、`signal.aborted=true`，但超时瞬间 `cleanedAtTimeout=false`、`nextCalls=2`；`iterator.return()` 未被调用，异步生成器资源留在悬挂的 next 上。
  - 影响：若接线方 `callModel` 返回不响应 abort 的流式 async iterable，250ms 后虽然路由已降级 work，上游流/HTTP 连接/生成器可能继续挂起；当前单测只覆盖了正常分块与 throw，没有覆盖本路径。
  - 建议：对 async iterable 在 abort/timeout 时主动 best-effort 调用 `iterator.return()`（可挂在 signal abort 监听或由 `readModelOutput` 内部监听 `signal` 并执行一次清理），并补「next 永不 resolve 时超时后 return 被调用」的测试；同时明确非协作普通 Promise 无法强杀，只能依赖调用方尊重 signal。

### Low

- **L-1（low，遗留口径）`RouteResult.source` 使用 `'default'`，与设计 §3.4 枚举 `'rule'|'model'|'fallback'` 不一致。** `classifier.js:258,332` 与 `say.js:195`、M1-3 审查 L-3 一致；建议统一更新设计枚举为含 `default`，或改实现并同步测试/客户端/SSE 消费者。
- **L-2（low）`why` 清洗过严，正常分类理由常被替换成「模型判断」。** `leaksUserText` 对任意中文 bigram 重叠即判泄漏（`:174-201`）；实测文本「请把文件删掉」+ why「删除文件」因共享「文件」被洗掉。安全方向正确但可观测性下降；可考虑对通用分类词白名单或仅对更长/更具体片段判泄漏，至少记录 cleaning 计数。
- **L-3（low）`budgetMs` 无 250ms 上限夹取。** `classifier.js:235` 接受任意正数；`budgetMs:300` 挂起调用实测 310ms。默认 250 正确，但「≤250ms 预算」的硬约束依赖调用方不传大值；建议 `Math.min(250, ...)` 或配置校验时夹取，至少在文档/注释写明调用方契约。
- **L-4（low）死代码/不可达分支。** `ROUTES` 不含 `stop`（`:16`），`parseRouteOutput` 已拒绝 stop，`:315-316` 的 `else if (parsed.route === 'stop') result.level = 'L3'` 永不执行；删除或改注释，避免误以为模型可返回 stop。
- **L-5（low）测试稳健性与覆盖缺口：**
  - 变异 b2（字面「任意含吗/呢 判 talk」）24/24 仍绿；现有工作句用例没有含「吗/呢」的句子，无法防 H-1 中的「取消了吗/重启了吗/行吗」类误判。
  - `classifier.test.mjs:397`「纯/无副作用」用真实 `Date.now()` 且对整对象 `deepEqual`，本次变异 b 运行时出现过 `latencyMs` 0 vs 1 的无关 flake（见 mut-b 日志）；该用例应注入固定 `now` 或去掉 `latencyMs` 比较。
  - `classifier.test.mjs:272` 的长机密 >12 字会被 `clipText` 截断掩盖；建议加 <12 字符短机密与混淆复述断言（独立探针已验证原实现能清洗，但测试防回归不足）。
- **L-6（low）首个花括号片段语法损坏时，解析器会跳过它接受后续合法 JSON 对象。** `findFirstObject` 在 `JSON.parse` 失败后从下一个 `{` 重试（`:75-103`）；实测 `说明 {not valid json} 然后 {"route":"talk","confidence":0.9,"why":"寒暄"}` → 接受 talk。测试 `:50` 已把这种散文噪声作为正例固化；若验收要求「任何首个对象样片段无效都必须降级 default」，需更严格策略并澄清测试口径。
- **L-7（low）寒暄 shortcut 的 Result 标 `source:'model', confidence:1` 但实际未调模型。** 若下游按 `source==='model'` 统计模型调用/置信度，会把本地捷径误计为模型高置信结果；建议在 metrics 区分 local shortcut（或把 source 归为 rule/default 之一，需与 §3.4 统一）。

## 6. 未覆盖与建议

- **未接线与配置落地（已知范围）**：`src/index.js`、`src/turn/say.js` 零引用 classifier 属实；`src/config.js` 目前只有 `gate.enabled`，没有 `gate.modelEnabled/modelBudgetMs/minConfidence/defaultRoute`。因此真正的「`gate.modelEnabled=false` 关分类器」只在 `classifyUtterance` 参数级验证了路径（规则优先、规则 null → default work/L1），还不是系统配置开关。接线时需：从 `gate.modelEnabled` 映射 `modelEnabled`、从 `gate.modelBudgetMs/minConfidence/defaultRoute` 构造 classifier、在 `/voice/say` 的规则 null 分支调用 `classifyUtterance`（现在 say.js:194 直接默认 work）；并确保 `modelEnabled=false` 时完全跳过 shortcut/模型且仍返回规则结果。
- **`maxTokens:20` 的宿主使用**：独立模块只把 `maxTokens:20` 放进 callModel 入参；本仓库目前没有真实 callModel 适配器，无法验证宿主 `llm.stream` 是否接收并遵守 `maxTokens/purpose/signal`。接线时必须把这三个字段透传给 `llm.stream({purpose:'route', maxTokens:20, signal})`，并在真实模型上复测 250ms 超时/中止与输出限长；否则 20 token 限制只是契约声明。
- **未覆盖真实模型/真实宿主**：本轮无网络真调模型，没有测量真实模型 JSON 稳定性（是否频繁带围栏/复述/拒答）、真实 p95 时延是否落在 250ms、真实 aborted 流是否立即断开；建议用录制/回放样本对 callModel 接缝做离线双跑，至少覆盖：纯 JSON、围栏、前后散文、首对象坏、stop/backchannel 幻觉、长 why、超长流。
- **未覆盖真实语音/播放/steer 结果**：本卡是纯模块，无 `/voice/say` 集成与真机音频验证；修复 H-1 后应在 M3 接线卡验证「工作短句 → work → steer」与「明显寒暄 → talk → 不 steer」两类样本端到端结果。
- **修复顺序建议**：① 先重写/收窄 `obviousChitchat`（H-1），补足「吗/呢/吧/呀」工作句用例并重做字面 b2 负控使其红；② 明确 `defaultRoute` 契约（M-1）并补非 work 测试；③ 处理 async iterable 超时 `iterator.return()`（M-2）；④ 清理 low 项（source 枚举、why 清洗策略、budget 上限、死分支、测试时钟/短机密用例）。
- 临时探针与日志位于 `C:\Users\Administrator\AppData\Local\Temp\rev-m3-1\`，不在仓库内；本审查除新增本报告外未修改任何 `src/`、`tests/`、`docs/` 其他文件，未提交 git。
