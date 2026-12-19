# M3-1 复审报告：闸门模型分类层 `src/turn/classifier.js` 返工
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 复审对象：`dsh-plugin/lysmor-companion/src/turn/classifier.js`（404 行）、`tests/classifier.test.mjs`（32 例）。
- 审查基线与恢复后 SHA-256：`CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8`（源码）；`112D1A6F6C445213A04250DE8DF9BA04AB18166653B1AEB32D59B5C537506FF4`（测试）。
- 依赖基线：`src/turn/gate.js` SHA-256 `F4DAC36373B04ED264C5F75AF9FFBCF9AC3EA1078AD6D81C408594ED6635477D`。
- 运行环境：Windows，Node `v22.23.4`。
- 上轮审查：`docs/review/m3-1-classifier.md`（needs_revision：H-1 / M-1 / M-2）。

## 结论

**pass**。上轮三项 H-1、M-1、M-2 均已关闭；32 例分类器测试通过；审查者独立探针 800/800 断言通过；两组指定变异均真实打红测试与独立探针，并已逐字节恢复（SHA 与基线一致）。未发现返工引入的阻塞、高危或中危新问题。

## 1. 测试实跑

| 命令 | tests | pass | fail | skipped | exit | 说明 |
|---|---:|---:|---:|---:|---:|---|
| `cd dsh-plugin/lysmor-companion && node --test tests/classifier.test.mjs`（基线） | 32 | 32 | 0 | 0 | 0 | 全绿 |
| `cd dsh-plugin/lysmor-companion && node --test tests/`（基线首跑） | 485 | 484 | 0 | 1 | 0 | 全量通过；唯一 skip 为既有 `LYSMOR_SESSION_DIR` 未设置的真实会话目录集成用例 |
| `node --test tests/classifier.test.mjs`（变异恢复后） | 32 | 32 | 0 | 0 | 0 | 全绿 |
| `node --test tests/`（变异恢复后重跑） | 523 | 503 | 19 | 1 | 1 | 19 个失败全部位于 `tests/context-assembler.test.mjs`；分类器 32 例全部通过 |
| `node --test tests/context-assembler.test.mjs`（失败文件隔离重跑） | 41 | 28 | 13 | 0 | 1 | 仍红；属于并行会话正在修改的 context/budget 范围 |

- 全量用例数在审查期间从 485 增至 523，是并行会话同时补充/修改 lane/context 用例所致。
- 隔离重跑时观察到 `tests/context-assembler.test.mjs` 的 mtime 为 19:12:48、`src/context/budget.js` 的 mtime 为 19:13:29（均晚于本轮开始），失败数与断言值在两次运行间变化（全量 19 fail → 隔离 13 fail），是并行 WIP 的瞬时红，不涉及 `src/turn/classifier.js`、`gate.js` 或 `tests/classifier.test.mjs`。
- 分类器单文件在基线、两次恢复后、全量两次运行中均 32/32 通过，没有需要重跑的 classifier 瞬时红。

## 2. 关闭表

| 编号 | 上轮问题 | 复审独立证据 | 判定 |
|---|---|---|---|
| H-1 | `obviousChitchat` 用句末语气词 + 不完整反词表误杀工作短句 | 改为窄正例白名单整句；42 条对抗工作句直接判定误判 0、端到端误路由/抢断 0（均 `work/model`、`callModel=1`）；28 条寒暄端到端全部 `talk/model`、`callModel=0`；18 条含“吗/呢”非白名单边界全为 `null` 交模型；窄白名单漏判（如“早啊”）返回 `null`，方向安全 | **closed** |
| M-1 | 非 work `defaultRoute` 仍带 `level:L1`，且 `classifyUtterance` 强制回 work | `talk/note/newtask` 六种失败场景直接路径 18/18 无 `level` 键、`source=default`、`route=defaultRoute`；低置信/超时经统一入口 6/6 原样透传；非法 `defaultRoute` 归一 `work`；`work` 在 `streaming && toolRunning===false` 下 L2，其余 L1 | **closed** |
| M-2 | async iterable 卡在 `next()` 时未调用 `iterator.return()` | `next()` 永不 resolve 时 budget 内返回 default，且超时瞬间 `return()` 被调用恰 1 次；半截后挂起 + `return()` 同步抛错/异步拒绝均不抛、不产生 uncaught/unhandled；正常完成 `returnCalls=0`；早停/延迟到达 iterable 也恰清理 1 次 | **closed** |

## 3. 独立探针

审查者自写临时脚本（不在仓库内）：`C:\Users\Administrator\AppData\Local\Temp\rev-m3-1b\probe.mjs`，基线/恢复后输出分别在 `probe-baseline.log`、`probe-after.log`。未复用测试夹具或断言，直接 import 源码并以假 `callModel`/假迭代器驱动。最终结果：**pass=800, fail=0, exit 0**（恢复后复跑同为 800/800）。

### 3.1 H-1 工作对抗集误判表（42 句）

判定：每条先测 `obviousChitchat(text)`；再以 `rules: () => null` 隔离规则层，假模型返回 `work` 并计数，检查是否被本地 shortcut 抢成 `talk`。汇总：**直接误判 0/42；端到端误判 0/42**。

| 工作句 | obviousChitchat | 端到端 route/source | callModel | 误判 |
|---|---|---|---:|---|
| 再快一点吧 | null | work/model | 1 | no |
| 再试一下吧 | null | work/model | 1 | no |
| 先这样吧 | null | work/model | 1 | no |
| 取消了吗 | null | work/model | 1 | no |
| 重启了吗 | null | work/model | 1 | no |
| 选 B 吧 | null | work/model | 1 | no |
| 继续吧 | null | work/model | 1 | no |
| 改一下吧 | null | work/model | 1 | no |
| 看看日志吧 | null | work/model | 1 | no |
| 帮我看看 | null | work/model | 1 | no |
| 你先等一下 | null | work/model | 1 | no |
| 别用 A 用 B | null | work/model | 1 | no |
| 把 out.txt 删掉 | null | work/model | 1 | no |
| 改成 B 文件 | null | work/model | 1 | no |
| 再快一点 | null | work/model | 1 | no |
| 取消订单 | null | work/model | 1 | no |
| 用 B 吧 | null | work/model | 1 | no |
| 选 A | null | work/model | 1 | no |
| 查一下 v2 文档 | null | work/model | 1 | no |
| 停好了吗 | null | work/model | 1 | no |
| 这样行吗 | null | work/model | 1 | no |
| 好了吗 | null | work/model | 1 | no |
| 行吗 | null | work/model | 1 | no |
| 能取消吗 | null | work/model | 1 | no |
| 继续把 summary 命令补完吗 | null | work/model | 1 | no |
| 把 out.txt 删掉呢 | null | work/model | 1 | no |
| 重启一下服务吧 | null | work/model | 1 | no |
| 再跑一遍吧 | null | work/model | 1 | no |
| 再试一次吧 | null | work/model | 1 | no |
| 新加一个测试吧 | null | work/model | 1 | no |
| 帮我改一下配置呢 | null | work/model | 1 | no |
| 这个报错怎么回事呢 | null | work/model | 1 | no |
| 把端口改成 8080 吧 | null | work/model | 1 | no |
| 合并到 main 分支了吗 | null | work/model | 1 | no |
| 部署好了吗 | null | work/model | 1 | no |
| 日志里有什么报错吗 | null | work/model | 1 | no |
| 用 A 方案还是 B 方案呢 | null | work/model | 1 | no |
| 删掉缓存吧 | null | work/model | 1 | no |
| 打开 debug 模式 | null | work/model | 1 | no |
| 先这样吧，别动了 | null | work/model | 1 | no |
| 在吗 帮我看看 | null | work/model | 1 | no |
| 好的谢谢，把文件删了吧 | null | work/model | 1 | no |

### 3.2 寒暄集、白名单边界与窄漏判观察

- 寒暄集 28 句：`今天天气好吗`、`你在干嘛呢`、`吃了吗`、`你好`、`您好`、`早上好`、`晚上好`、`晚安呀`、`在吗`、`在不在`、`在干嘛`、`你是谁`、`你叫什么`、`讲个笑话`、`谢谢`、`谢谢你`、`多谢`、`辛苦了`、`没事`、`好的谢谢`、`好久不见`、`外面下雨了吗`、`今天天气怎么样`、`吃了没`、`吃过了吗`、`你好呀！`、`谢谢啦`、`辛苦了！`。结果：**28/28** 直接 `{route:talk, why:明显寒暄}`；端到端 `talk/model/confidence 1/why 明显寒暄`、无 `level`、`callModel=0`。
- 追加 12 条白名单 + 句末语气词/标点：`你好吗`、`嗨呀`、`哈喽`、`早安呀`、`晚安啦`、`在吗？`、`你在干嘛呀`、`谢谢你啊`、`辛苦了！`、`好久不见呀`、`没事啦`、`吃了吗？` 全部直接判 `talk`。
- 边界 18 句（含“吗/呢”但不在白名单）：`最近好吗`、`今天开会吗`、`这个能用吗`、`进度怎么样呢`、`明天再聊吗`、`你看过了吗`、`他来了呢`、`要加糖吗`、`还可以吗`、`有别的吗`、`你在忙什么呢`、`周末有空吗`、`这个问题严重吗`、`方案确定了吗`、`测试通过了吗`、`能听到我说话吗`、`怎么回事呢`、`现在方便吗`。结果：**18/18 null**，交给模型，未直接判 talk。
- 数字/ASCII/超长/空值：`在吗 123`、`你好 2`、`hi`、`hello`、`在吗 a`、`今天天气好吗 2026`、超 12 字重复在吗、`你好，世界`、空串/空白/null/undefined/123/{}/[] 全部 `null`。
- 白名单过窄的可接受漏判实测：`早啊`、`天气不错呀`、`最近怎么样` → `obviousChitchat=null`（交模型，不本地断言 talk）。方向符合“宁可漏判、不可误杀”，不是缺陷。

### 3.3 M-1 探针结果

- `defaultRoute=talk/note/newtask` × 场景 `lowConfidence` / `timeout` / `throw` / `invalidJson` / 模型输出 stop / 无 `callModel`：直接 `classify` 共 18/18 通过。每例均 `route=defaultRoute`、`source=default`、`confidence=0`、`why=默认路由`、键恰为 `[confidence, latencyMs, route, source, why]`、无 `level` 键，`latencyMs` 有限非负（probe 输入刻意用 `workPhase=streaming, toolRunning=false`，仍无 level）。
- 统一入口 `classifyUtterance(rules:()=>null, classifier)`：三种非 work 默认路由 ×（低置信、超时）= 6/6 原样透传，同样无 `level`、`route=defaultRoute`、`source=default`、`confidence=0`；没有强制 work。
- `defaultRoute` 非法值 `bogus`、`stop`、`backchannel`、空串、`null`、`undefined`、`0`、`{}`、`WORK`、` talk `：全部归一 `work`；在 `thinking/toolRunning=false` 下 `route=work/source=default/level=L1`。`bogus` 在 `streaming/toolRunning=false` 下按归一后的 work 走通用 level 规则得 L2（`work` 默认 L1，只有 streaming 且 toolRunning 显式 false 才 L2）。
- `defaultRoute=work` 的 L1/L2 矩阵（低置信与超时各跑一遍，统一入口也跑低置信）：`thinking/false→L1`、`thinking/true→L1`、`streaming/true→L1`、`streaming/undefined→L1`、`streaming/0→L1`、`streaming/false→L2`、`undefined/false→L1`，全部符合 `levelFor`。
- 低优先观察（非本轮验收失败）：当没有 classifier、`modelEnabled=false`，或 classifier 返回非法结果时，`classifyUtterance` 内部 `fallbackVerdict` 固定 `work/L1`；即使输入 `streaming && toolRunning===false` 也仍 L1（独立探针记录 `M1_OBSERVATION`）。这与既有测试“模型关闭统一 default work/L1”一致，属既有保守口径；若将来要求所有入口统一按 `levelFor` 给 L2，需另卡明确。

### 3.4 M-2 探针结果（budget 15–25ms）

| 场景 | 结果 | `iterator.return()` | 其他实测 |
|---|---|---:|---|
| `next()` 永不 resolve | budget 内 default `work/L1`，signal aborted | **1**（超时瞬间 `cleanedAtTimeout=true`；nextCalls=1） | 墙钟 31ms |
| 先吐出半截 JSON 再挂起，`return()` 同步抛错 | 返回 default `work/L1`，classify 未抛 | **1** | `threw=false`、nextCalls=2、新增 unhandled=0、无 uncaught |
| 先吐出半截 JSON 再挂起，`return()` 返回 rejected Promise | 返回 default `work/L1`，classify 未抛 | **1** | `threw=false`、nextCalls=2、新增 unhandled=0、无 uncaught |
| 正常异步 iterable 三块 + done | `talk/model/conf 0.8` | **0** | nextCalls=4、aborted=false、abortEvents=0 |
| `async function` 返回正常异步 generator | `note/model/conf 0.75` | **0** | 正常完成不调用 return |
| `callModel` 延迟 55ms 才返回 iterable（超时 20ms 先到） | budget 内 default `work/L1`，aborted=true | 超时时 0，iterable 到达后 **1** | 墙钟 31ms；到达后 nextCalls=0（已中止不再迭代） |
| 迭代器持续吐 100 字块（输出上限 4096） | 超长非 JSON → default `work/L1` | **1** | nextCalls=41；早停 finally 清理 |
| `next()` 第二次 reject 中途断流 | default `work/L1`，未抛 | **1** | 新增 unhandled=0；finally best-effort 清理 |

- 整段 M-2 期间用 `process.on("unhandledRejection")` / `uncaughtException` 记账，最终均 0；try/finally 的同步清理保证超时返回时 return 已发生。
- 语义边界备注：`iterator.return()` 是 best-effort 调用，不会 await 其返回值；对不响应 `return()` 且 `next()` 永挂起的自定义迭代器，无法从 JS 层面强杀其底层操作，但接口收尾契约已满足且不泄漏计时器/unhandled。

### 3.5 回归要点（通过）

- 规则层优先：默认 gate 下“停”→`stop/rule/L3`、“嗯”→`backchannel/rule`、“继续把 summary 命令补完”+digest→`work/rule`；三者 `callModel=0`；自定义 rules 返回对象原引用、对象形式 `{classifyByRules}` 可用；rules 抛错→default work/L1 且不调模型；`modelEnabled=false` 仍返回规则命中。
- 模型四路由：`work/talk/note/newtask` 均可接受为 `source=model`；work 有 level（streaming/false→L2，其余→L1），talk/note/newtask 无 level 键；键集合精确。
- 解析与容错：纯 JSON/围栏/前后散文；额外字段丢弃；只取首个语义有效对象，首对象 route 无效不回退第二对象；confidence 0/0.6/1 接受，0.59/缺失/null/字符串/布尔/数组/对象/越界拒绝；未知 route、stop、backchannel、空输出、截断/坏 JSON 均降级；why 按码点截 12 字、空白折叠、emoji 不切代理对。
- 失败/超时：低置信、bad JSON、sync/async throw、无 callModel、非对象输入均安全 default work/L1；挂起 Promise 超时墙钟 29ms、signal aborted 且 abort 事件恰 1 次；忽略 signal 迟到有效输出被忽略（墙钟 16ms 返回 default、abort 1 次、无 unhandled）。
- 计时器：包装 `globalThis.setTimeout/clearTimeout` 覆盖 success/low/invalidJson/syncThrow/asyncThrow/timeout/iterable 7 条路径，scheduled=7、cleared=7、pending=0；寒暄 shortcut 不创建预算计时器。
- prompt 与防泄漏：`callModel` 参数 `purpose=route`、`maxTokens=20`、AbortSignal、system 含 JSON/四路由/12 字约束且不含用户文本；超长输入 user 全长 1123、system 308，text 500 / task 240 / step 80 / elapsed 40 / last 200 截断且 `digest.secret` 不出现；why 长/短机密、空格混淆、中文 bigram、单字复述均洗成“模型判断”，安全理由“寒暄”保留；返回 JSON 不含原文/额外字段。
- 纯函数与并发：冻结入参不抛不改；两次结果独立、改上次结果不污染下次；不新增全局属性；分类器实例隔离；慢调用超时与快调用成功并发无串扰。
- 观察（上轮既有 L-6，非新问题）：`parseRouteOutput` 仍会跳过首个语法坏的花括号块并接受后续合法 JSON；本轮原实现/测试口径未变，记录为既有低项观察。

## 4. 变异负控记录（真做、自动 finally 恢复、核对 SHA）

脚本：`C:\Users\Administrator\AppData\Local\Temp\rev-m3-1b\mutate.mjs`；每组变异前校验基线 SHA、唯一匹配，变异后分别跑 `node --test tests/classifier.test.mjs` 与独立探针，最后写回原始 Buffer 并核 SHA。测试文件全程未改。

| 组 | 变异内容 | 变异后源码 SHA-256 | 单测结果 | 独立探针 | 恢复后源码 SHA-256 |
|---|---|---|---|---|---|
| 基线 | 无 | `CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8` | 32/32 pass, exit 0 | 800/800 pass | — |
| a | `obviousChitchat` 在 `const lower = flat.toLowerCase()` 后立即插入 `if (/[吗呢]/.test(lower)) return { route: "talk", why: CHITCHAT_WHY }`，使含“吗/呢”绕过 ASCII/任务词/白名单直接 talk | `B01BEEE0F0CB09047BB2B6B5BCA0533707EEE598F734380A8910E402CF09CA3B` | **32 tests, 29 pass, 3 fail, exit 1**；not ok #10 工作对抗集 0 误判、#11 含数字/ASCII/动作词、#12 H-1 端到端 | **exit 1, pass=747, fail=53**；42 条工作句中 15 条被直接判 talk 且端到端 talk/model、callModel=0 | `CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8` ✅ |
| b | `fallback` 中 `const level = levelFor(defaultRoute, ctx); if (level) result.level = level` 改为 `result.level = level || "L1"`，非 work 默认路由也强塞 L1 | `B9FAA203A267BF92A727E9A279BE5DCA21A1F0AFE206C7A353F031C8DC31E390` | **32 tests, 31 pass, 1 fail, exit 1**；not ok #30 M-1 defaultRoute 非 work 时 classify 与 classifyUtterance 无 level | **exit 1, pass=752, fail=48**；talk/note/newtask 直接与统一入口均出现多余 level L1 | `CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8` ✅ |

- 变异 a 下独立探针判为误判的 15 条工作短句：取消了吗、重启了吗、停好了吗、这样行吗、好了吗、行吗、能取消吗、把 out.txt 删掉呢、帮我改一下配置呢、这个报错怎么回事呢、合并到 main 分支了吗、部署好了吗、日志里有什么报错吗、用 A 方案还是 B 方案呢、在吗 帮我看看。
- 最终核对：`FINAL_SRC_SHA=CF359EAB0D6F459707E6EBB1F2E8B010FAF51C62E0574485BF4618011790BCA8`（与基线一致）；`FINAL_TEST_SHA=112D1A6F6C445213A04250DE8DF9BA04AB18166653B1AEB32D59B5C537506FF4`（测试未改）；恢复后分类器单测 32/32，独立探针 800/800。变异日志位于临时目录 `mut-a-test.log` / `mut-a-probe.log` / `mut-b-test.log` / `mut-b-probe.log`。

## 5. 新问题与遗留观察

- **新的阻塞/High/Medium：无。** H-1 白名单已收窄为纯寒暄整句正例；未发现仍会把工作短句误判 talk 的入口（42 条对抗 + 18 条边界 + 数字/ASCII/超长组合）。
- **可接受漏判（非缺陷）**：窄白名单漏掉“早啊”“天气不错呀”“最近怎么样”等寒暄，但这些只返回 `null` 交模型，不会抢断指令；模型关闭时 fail-safe 回 work。
- **Low 观察 L-new-1**：`classifyUtterance` 的 `fallbackVerdict`（无 classifier / modelEnabled=false / classifier 返回非法结果）固定 `work/L1`，不按 `streaming && toolRunning===false` 升 L2；而 classifier 自身 fallback 已按 `levelFor` 给 L2。属既有保守行为、现有测试明确锁定 modelEnabled=false → work/L1，不影响本轮 H-1/M-1/M-2 关闭；若产品要求统一 level 语义可另立低优先项。
- **M-2 残余语义提示**：清理依赖 `iterator.return()` 协作；对不响应 return 的原生挂起流只是 best-effort 调用一次，无法强制中断底层异步操作，但已达成上轮要求的可观察收尾与无泄漏。
- 上轮其他 Low 项（source 命名、why 清洗偏严、budget 无 250ms 上限等）不在本次返工范围；其中上轮 L-5 测试缺口已补齐（新增吗/呢工作句、短机密、固定时钟），L-6 解析器行为仍可复现并已在上文记录。

## 6. 约束与交付说明

- 仅新增本报告 `docs/review/m3-1b-classifier.md`；未修改任何其他 docs/、tests/ 或 src/ 文件。
- 变异负控期间按指令临时改过 `src/turn/classifier.js`，均由原始字节自动恢复并核对 SHA-256 与基线一致；`tests/classifier.test.mjs` 逐字节未变。
- 独立探针、变异脚本与日志仅在系统临时目录，不进入仓库；未执行 git commit。
