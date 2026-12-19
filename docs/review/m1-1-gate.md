# M1-1 闸门规则层（`turn/gate.js`）审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象
  - `dsh-plugin/lysmor-companion/src/turn/gate.js`（新增，171 行，`??` 未跟踪）
  - `dsh-plugin/lysmor-companion/tests/turn-gate.test.mjs`（新增，271 行，25 条，`??` 未跟踪）
  - `dsh-plugin/lysmor-companion/tests/index.js`（工作树相对暂存区 +42/−1 行，其中 M1-1 相关为末尾 `:60-61` 的注释 + `import './turn-gate.test.mjs'`；其余 import 属其它卡片在工作树里的未提交改动，不是 M1-1 增量）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.3（六路由、规则层顺序、L1/L2/L3）、§3.4（RouteResult 形状）；`docs/research/2026-12-17-interjection.md` §4.3.1/§4.3.2
- 审查日期：2026-12-17
- 审查口径：只看 M1-1 自身文件；不提交 git、不改 `src/` 与 `tests/` 与设计文档（变异实验期间临时改 `gate.js`，每组后立即恢复并校验 sha256）

## 结论

**needs_revision**（契约级硬项全部通过；阻塞项在语义安全：R2 把非 stop 短句误判为 L3，R3 过判 work 且规则命中后不经模型复核）。

通过的硬项（证据见下文）：

1. `node --test tests/turn-gate.test.mjs`：25 tests / 25 pass / 0 fail。`node --test tests/`：223 tests / 222 pass / 0 fail / 1 skipped。
2. 独立标注集 12 句（六类各 2，含 2 个对抗样本）：路由错判 **2/12 = 16.7%**（均为误判成 `work`），应命中而交模型 1/12 = 8.3%。
3. 三组变异全部真红并恢复：a) 3 条红；b) 3 条红（但主控点名的「等一下，用 B 文件」用例**未红**，原因见 §4）；c) 1 条红。恢复后 `gate.js` sha256 逐字节回到原值。
4. 设计对照：R1→R2→R3→R4→R5(交模型)、R3 优先于 R4、work 仅 `streaming && !toolRunning` 给 L2、规则层不输出 talk/newtask、why 为固定短语且远小于 12 字、纯函数无 IO/无入参改写、0 依赖、不接线 —— 均为真。
5. 阻塞项两条：**H-1** R2 把「别急/别客气/取消订单/取消会议」等误判 stop/L3（L3 是最高代价档）；**H-2** R3 的 digest 单字匹配 + 过宽实体表使闲聊/新任务被误判 `work`（规则命中即执行、不再过模型，无法回收）。

---

## 审查证据

### 1. 测试基线

```text
cd dsh-plugin/lysmor-companion && node --test tests/turn-gate.test.mjs
# tests 25 / pass 25 / fail 0 / duration_ms ≈ 90

cd dsh-plugin/lysmor-companion && node --test tests/
# tests 223 / pass 222 / fail 0 / skipped 1 / duration_ms ≈ 35s
```

`turn-gate.test.mjs` 25 条覆盖：标注集规模（≥40、六类各≥5）、RULES 清单、R1/R2/R3/R4 逐类断言、talk/newtask 交模型、必测反例（「以后别用那个库」「等一下，用 B 文件」「别用 A，用 B」「单字停/嗯」）、R2 细边界（指代/停词后起新动作/「别删」）、R1 长度上限、规则顺序（R1 先于 R2/R4、R2 先于 R3）、带实体无 digest 不判 note、level 三档、stop 恒 L3、duringPlayback 不参与、why ≤12 且不含 ≥6 字原文片段、纯函数两组、健壮性、永不输出 talk/newtask。

### 2. 独立标注集（审查者自写，未改测试文件）

- 12 句均经程序校验**未出现在 `tests/turn-gate.test.mjs`**（12/12 clean）。
- 自拟 digest（与测试文件的 `DIGEST`/`DIGEST_AB` 不同）：
  `{ task: '把 logs 目录下的采样脚本换成 Go 版本，并补上 summary 命令', step: '第 2 步 · 读文件', elapsed: '9s', last: '正在读 src/parse/reader.js 与 docs/spec.md' }`
- 预期按六类标签给定；`talk`/`newtask` 的「规则层正确行为」按设计应为 `null`（规则层只产 backchannel/stop/work/note）。

| # | 类别 | 对抗 | 句子 | 预期 | 实际（route/level） | 判定 |
|---|---|---|---|---|---|---|
| 1 | backchannel |  | 好的！ | backchannel | backchannel | OK |
| 2 | backchannel |  | 嗯嗯好的 | backchannel | null（交模型） | **漏判** |
| 3 | stop |  | 停住 | stop | stop/L3 | OK |
| 4 | stop |  | 取消掉吧 | stop | stop/L3 | OK |
| 5 | work |  | 继续把 summary 命令补完 | work | work/L1 | OK |
| 6 | work | 像 stop 其实是 work | 别用那个旧脚本了 | work | work/L1 | OK |
| 7 | note |  | 我养了一只猫 | note | note | OK |
| 8 | note |  | 记住我讨厌香菜 | note | note | OK |
| 9 | talk |  | 今天星期几 | talk（应 null） | null | OK（交模型） |
| 10 | talk | 像 work 其实是闲聊 | 你刚才读的那本书好看吗 | talk（应 null） | **work/L1** | **错判** |
| 11 | newtask |  | 帮我查一下上海明天的航班 | newtask（应 null） | null | OK（交模型） |
| 12 | newtask |  | 帮我把周报整理一下 | newtask（应 null） | **work/L1** | **错判** |

**统计**：

- 路由错判（非 null 且与标签不符）：**2/12 = 16.7%**（#10 talk→work、#12 newtask→work）。
- 漏判（本应规则命中却返回 null，交模型）：1/12 = 8.3%（#2；白名单闭集所致，见 L-2）。
- 严格标签一致率：9/12 = 75.0%；若把「交模型」视为可由模型层补全（设计允许 R5）：11/12 = 91.7%。
- 对抗样本 2/2：A（#6 像 stop 实为 work）判对；B（#10 像 work 实为闲聊）判错。
- 与 §5.3「work/talk 混淆 ≤10%」对照：talk 样本里 1/2 被吸成 work；work 类垃圾命中来自规则层**直接给 work 终裁**（§4.3.4「规则命中 → 直接执行，不再等模型」），模型层没有纠正机会。样本量只有 12 句，只能作方向性证据；误判机制见 H-2。

### 3. 变异记录（真做、逐组恢复、sha256 校验）

备份：`.out/rev-m1-1/gate.js.bak`；原文件 sha256：
`9e9bcbd22e904b3b7b7d9d86d2d9af8302b958f2ae0aacb89ceb48bc86c8b9b5`

| 组 | 变异（改 `src/turn/gate.js`） | 变异后 sha256 | 变红测试（`node --test tests/turn-gate.test.mjs`） | tests/pass/fail |
|---|---|---|---|---|
| a | 删去 R3 的 `if (!digestHit(input.text, input.digest)) return null`（只剩实体词） | `ab9804e5c21ba5f4c995be565859818537f967df40a17d7f0d4ebd2dfa69d528` | **#8** newtask 类…返回 null；**#13** R2 细边界…「别删」不叫停；**#17** 带实体但无 digest 证据… | 25 / 22 / 3 |
| b | R2 的「无补语」护栏整块短路：`if (rem && !onlyParticles(rem))` → `if (false)` | `6938eafe9788af8a27e15a0a284ec9920ef3c76741c21fb2b85830031733466f` | **#5** R3 work；**#11** 「别用 A，用 B」是 work；**#13** R2 细边界（停，用 B 文件 / 停用 B / 不要用 A / 别删） | 25 / 22 / 3 |
| c | `ruleWork` 的 `why: WHY.work` → `why: input.text.slice(0, 6)` | `738d3aae953daaeb3f1cbee105cce7d5f54ba776d96525da291c6eee67629f17` | **#21** why ≤12 字，且不含原文任一连续 6 字 | 25 / 24 / 1 |

每组跑完立即 `cp` 恢复，恢复后 sha256 逐组校验均为 `9e9bcbd22e904b3b7b7d9d86d2d9af8302b958f2ae0aacb89ceb48bc86c8b9b5`（与变异前一致）；`tests/turn-gate.test.mjs` sha256 始终为 `241d67857061c11bafd25db60c365858a11935debb30bc01c0cd63620b6b9267`（未动）。收尾再跑一次 25/25 绿。

**与主控预期的差异（必须记录）**：b 组主控点名「『等一下，用 B 文件』类测试应变红」，实测 **#10 仍绿**。原因：「等一下」并不在 `STOP_WORDS` 里（`gate.js:21`），R2 从未把它当停词，所以该用例根本不承重「无补语」护栏。真正变红的是 #11（别用 A，用 B）与 #13（停用 B / 停，用 B 文件 / 不要用 A / 别删）——护栏由这些用例覆盖。见问题 L-3。

另外：a 组中「R3 work」正向用例仍绿（其样本无论如何都命中 work），真正拦住的是负类用例（newtask、带实体无 digest、别删）——负类用例是这道护栏的主要承重者。

---

## 设计对照表

| # | 设计要求（来源） | 实现 / 证据 | 判定 |
|---|---|---|---|
| 1 | 六路由：规则层只产 backchannel/stop/work/note，talk/newtask 交模型（§5.3、§3.4） | `gate.js:119,139,147,156` 仅这四个 route；`RULES[4].output = null`（`:29`）；无 `talk`/`newtask` 字面返回；测试 `:261-271` | ✓ |
| 2 | 规则层顺序即优先级：R1 语气词 → R2 停词 → R3 work → R4 note → R5 交模型（§5.3、§4.3.2） | `classifyByRules` 的 `ruleBackchannel || ruleStop || ruleWork || ruleNote || null`（`:168`）；`RULES` 顺序（`:24-30`）；测试 `:169-178` | ✓ |
| 3 | R3 优先于 R4（避免「以后别用那个库」被吸成 note） | `:168` 顺序；测试 `:128-132`（「以后别用那个库」→ work） | ✓ |
| 4 | R1：≤4 字语气词/确认词白名单 → backchannel，无 level（§5.3、§4.3.2①） | `BACKCHANNEL_WORDS`（`:18`，15 词）、`ruleBackchannel`（`:115-120`）、`MAX_BACKCHANNEL_CHARS=4`；测试 `:86-92,162-167` | ✓（白名单闭集；见 L-2） |
| 5 | R2：句首停词且无补语 → stop/L3；有补语不判 stop（§5.3、§4.3.2②、§4.3.1 反例） | `ruleStop`（`:123-140`）：`leadOf` 去句首标点、长词优先、否定词+动作/实体拒绝、动作词且 rem≥2 拒绝、`rem.length>2` 拒绝 | ✗ **补语判定与设计不符**：negation 词（别/不要）与 取消 的 ≤2 字非动作/非实体补语被当成「无补语」（H-1） |
| 6 | R3：含任务实体/指代 + digest 关键词 → work（§5.3、§4.3.2③） | `ruleWork`（`:143-148`）；`hasEntity`（`:97-100`）；`digestTokens`/`digestHit`（`:73-95`） | ✗ **过宽**：实体表比设计多 `用/把/看/删/存`；digest 把任意非虚字 CJK 单字当关键词（H-2） |
| 7 | R4：自述前缀且无任务指代 → note（§5.3、§4.3.1、§4.3.2④） | `ruleNote`（`:151-157`）：前缀 `我/记住/以后/我喜欢/我对` 且无 `ENTITY_WORDS` | △ 设计方向对；「我」+无实体过宽（M-3） |
| 8 | level 仅 work/stop 有；work：仅 `streaming && !toolRunning` 给 L2，否则 L1；stop 恒 L3（§5.3 三档表、§4.3.5） | `:146`、`:139`；测试 `:186-199`；backchannel/note 无 level（测试 `:90,116`） | ✓（缺省值风险见 M-4） |
| 9 | RouteResult 形状：`{route, confidence, source, level?, why?, latencyMs}`（§3.4） | 返回 `{route, confidence:1, source:'rule', level?, why?}`；注释称 `latencyMs 由调用方测`（`:161`）；测试 `:89` 用 `deepEqual` 固化了「无 latencyMs」 | △ **缺必填 `latencyMs`**（M-1） |
| 10 | why ≤12 字、只进日志、不泄漏原文（§3.4、§4.3.3、任务书） | `WHY` 固定短语（`:36`）：确认词 3 / 句首停词 4 / 实体+digest 9 / 偏好自述 4 字；`MAX_WHY_CHARS=12`（`:33,171`）；测试 `:209-221`；变异 c 真红 | ✓ |
| 11 | 纯函数、0 依赖、无副作用、不改 input、同输入同输出（任务书、§5.3） | 无 `import`、无 `fs/fetch/console/Date/Math.random/process`；不读外部状态；`duringPlayback` 仅留在入参（`:13-14`）；不写日志；测试 `:223-251`（深冻结、两次深等、结果不共享） | ✓（模块导出可变数组，见 L-1） |
| 12 | `duringPlayback` 不参与判定（稳定性） | 代码未读取该字段；测试 `:201-207` 全标注集比对 | ✓ |
| 13 | 不接线（M1-1 范围：纯函数，不接 `index.js`/`lib`） | 全仓 grep：除 `gate.js` 自身与 `tests/turn-gate.test.mjs` 外无引用；`src/turn/` 仅 `gate.js`；无 `lib/turn/` | ✓ |

---

## 问题清单

### H-1（high，阻塞）R2 把「别 + 短补语」「取消 + 短名词」误判为 stop/L3

- 位置：`gate.js:130-138`。`rem` 去空白标点后，只要 `!hasActionVerb(rem) && !hasEntity(rem)` 且 `rem.length <= 2` 就直接返回 stop/L3。逻辑上「无补语」被实现成「没有动作词/实体词 且 长度≤2」，而不是设计说的「去掉停词后只剩语气词」。
- 实测（`classifyByRules`，带上述自拟 digest，`why=句首停词`，均为 **L3**）：

| 句子 | 实际 | 语义 / 应有 |
|---|---|---|
| 别急 | stop/L3 | 劝对方别着急，不是终止任务 |
| 别客气 | stop/L3 | 客套话 |
| 别担心 | stop/L3 | 劝慰 |
| 别想了 | stop/L3 | 劝阻 |
| 别等了 | stop/L3 | 劝阻 |
| 别说了 | stop/L3 | 劝阻（勉强算叫停，但不应在 L3 档） |
| 别管我 | stop/L3 | 劝阻 |
| 取消订单 | stop/L3 | 新的请求（newtask），不是终止当前工作 |
| 取消会议 | stop/L3 | 同上 |
| 取消一下 | stop/L3 | 同义词组 |
| 别动了 | （`别动` 因 `动` 在 `ACTION_WORDS` 内 → null） | 反向证明判据只认动作词表，把「急/客气/订单」当无补语 |

- 后果：stop 是设计里代价最高的一档（§4.3.5 L3：`cancel({keepInbox:true})` + 清播 + 兜底写回，本轮收尾丢失），而「别急」「取消订单」都是通话里很常见的话；误停比漏停更贵，也直接违背 §5.3「`stop` 不被词数规则吞」的对称面——不被词数规则**误吞**。
- 建议修法：对否定词（`别`/`不要`）与 `取消`/`算了`，`rem` 只接受语气词（`PARTICLES`）或明确完整短语（`别做了`/`别弄了`/`算了` 等已在 `STOP_WORDS` 的条目）；`rem` 是有实义的短名词/形容词（急、客气、订单、会议、想法）时返回 null 交模型。若要保留测试 #13 的「取消那个 → stop」，请把 `这个/那个` 等指代词显式白名单，而不是对「所有 ≤2 字」放行。

### H-2（high，阻塞）R3 digest 单字匹配 + 过宽实体词 → 闲聊/新任务被误判 `work`（且规则命中即执行、模型无法纠正）

- 位置：`gate.js:44`（`ENTITY_WORDS`）、`:56`（`DIGEST_STOP_CHARS`）、`:73-95`（`digestTokens/digestHit`）、`:143-148`（`ruleWork`）。
- 机制：
  - `digestTokens` 对 `task`/`last` 的每个 CJK 字符（除去 `DIGEST_STOP_CHARS`）都作为关键词；`DIGEST_STOP_CHARS` 只列了约 100 个高频字，漏了 `下/读/正/本/版/时/点/好/想/知/道/得/话/天/人/大/小/多/少/去` 等大量普通字。自然语言写的 digest 几乎必然带这些字。
  - `ENTITY_WORDS` 比设计 §5.3 的清单（`这个/那个/刚才/上面/继续/改成/换成/别/以后`）多了 `用/把/看/删/存`，于是「用/看/把」这类高频动词/介词随时满足实体条件。
  - 不校验祈使语气，问句/陈述句同样命中。
- 独立标注集实证：2/12 错判为 work —— #10「你刚才读的那本书好看吗」（`刚才` + digest last 的 `读`）、#12「帮我把周报整理一下」（`把` + digest task「目录下」的 `下`）。
- 追加探针（同一 digest，均误判 `work/L1`）：
  - 「我刚才看了一下手机」→ work
  - 「这个下载速度好慢」→ work
  - 「你帮我查一下这个」→ work
  - 「你刚才说下载的那个软件叫什么」→ work
  - 「你刚才吃饭了吗」→ null（无重叠字，说明是不是命中取决于 digest 里恰好有没有那个普通字）
- 后果：§4.3.4 规定规则命中直接执行、不再等模型；`work` 会 `steer`（L1，或流式无工具时 L2 取消重跑），把闲聊/新任务塞进当前工作上下文，而不像 `newtask` 那样排队并确认。设计把「低置信默认 work」放在**模型层**作为漏指令兜底；规则层直接判 work 时没有置信度可言。
- 建议修法（三选二即可显著收敛）：(1) CJK 不用单字，至少用 2 字 bigram / digest 里出现的 ≥2 字词，或要求命中 ≥2 个不同的 digest 词元；(2) 把实体表收敛回设计清单，去掉 `用/把/看/删/存` 或要求它们与指代词同现；(3) 增加负例测试：含 digest 高频字 + 实体词的闲聊/新任务 必须返回 null（当前测试的 talk/newtask 集都不含与 digest 重叠的字，因此测不出这个洞）。

### M-1（medium）返回对象缺 §3.4 `RouteResult.latencyMs`（必填字段）

- §3.4 定义 `RouteResult = { route, confidence, source, level?, why?, latencyMs: number }`，`latencyMs` 非可选。`gate.js` 返回 4 个字段（`:119,139,147,156`），并注明「latencyMs 由调用方测」（`:161`）。测试 `:89` 的 `deepEqual` 把「无 latencyMs」固化。
- 若约定由 `admission.js` 合成最终 `RouteResult`，建议在文件头/返回类型写明「本函数返回 RuleVerdict（RouteResult 去掉 latencyMs）」，或改名/拆类型；否则下游按 §3.4 校验会漂移。

### M-2（medium）「取消那个文件」的行为不一致，结论：判 null 可接受，但不能停在「长度≤2」的随机边界

- 实测：
  - 无 digest：`取消那个文件` → null；有自拟 digest（不含「文/件/下」等重叠字）→ null。
  - 有 digest `{ task:'把那个文件改了', last:'正在读 文件' }` → **work/L1**。
  - 有 digest `{ task:'把 docs 目录下的文件整理成 markdown', last:'正在读 docs/spec.md' }` → **work/L1**。
  - 对照：`取消那个` → **stop/L3**（测试 #13 也要求如此）；`取消订单` → stop/L3（H-1）。
- 结论：**判 null 本身可接受**——它保守地交模型层，比误判 L3 安全；问题在于同一语义「取消 + 指代」在补语从 2 字变 4 字时从 stop 掉到 null，而在 digest 含「文件/下/读」等普通字时又会变成 `work`（steer），用户「叫停」变成「插入约束」。叠加 §4.3.4 模型低置信默认 `work`，这类句子最可能的结果是停不下来。建议：R2 对「停词 + 指代」统一判 stop（或统一交模型并给 stop 先验），同时保证「取消那个文件」不会被 R3 吸成 work（例如停词开头但 R2 未命中时直接跳 R3、交模型）。

### M-3（medium）R4 note 过宽：任何「我」开头且无实体词的句子都判 note

- 位置：`gate.js:53,151-157`。`SELF_PREFIXES` 含单字 `我`，`ruleNote` 只检查前缀 + `!hasEntity`，不检查是否真是「偏好/事实自述」。
- 实测：「我该怎么办呢」→ note；「我饿了」→ note（算合理的事实自述，可接受）；「我们开始吧」→ note（句中以我们开头）。提问句被当成 note 会 `inject` 并触发「这轮记着，通话完写进记忆」的承诺（§4.3.1 明确要求 note 的承诺必须诚实），假 note 会产生假承诺与噪声记忆。
- 建议：把 `我` 前缀收紧为 `我(不)喜欢/我一般/我平时/我对…/我不爱吃…` 等句式，或把裸「我」前缀降级为交模型；补「我该怎么办呢 / 我们开始吧」这类负例。

### M-4（medium）L2 缺省方向不安全：`toolRunning` 未传（undefined）且 streaming 时判 L2

- `gate.js:146` 用 `!input.toolRunning`；`toolRunning` 缺省/undefined 时 `!undefined === true` → `work/L2`。设计 §4.3.5：L2 仅在「无工具在执行且正在流式生成」时可用；未知工具状态应保守按「有工具」→ L1。
- 实测：`classifyByRules({ text:'继续把 metrics 改成 ts', digest, workPhase:'streaming' })` → `work/L2`。
- 建议：改为 `input.toolRunning === false`（或 `!!input.toolRunning` 取反的显式判断），并在 `admission` 构造入参时把 `toolRunning` 设为必填；补测试：streaming 且 toolRunning 缺省 → L1。

### L-1（low）导出的可变数组/对象未冻结

- `STOP_WORDS`、`BACKCHANNEL_WORDS`、`RULES` 被直接导出（`:18,21,24`），均为可变数组/对象；`classifyByRules` 自身不改它们（`ruleStop` 用 `.slice()` 排序），但任何消费方 `push/splice` 都会永久改变后续判定，破坏「纯函数、同输入同输出」。建议 `Object.freeze` 或导出只读副本；测试也只读，不受影响。

### L-2（low）R1 白名单零泛化，测试集已穷举全部白名单词

- `BACKCHANNEL_WORDS` 共 15 词，测试 `BACKCHANNEL` 列表已含全部 15 个；独立标注集只能换写法（「好的！」命中、「嗯嗯好的」不命中）。这是白名单设计的必然，不是 bug，但「六路由各 5 句准确率」在这种闭集上 100% 属于自证。建议：要么在文档写明 R1 是闭集（新说法一律交模型），要么补几个常见变体（好的呀/嗯嗯好/好哒 等）。

### L-3（low）测试「等一下，用 B 文件」不承重「无补语」护栏

- `tests/turn-gate.test.mjs:134-139` 注释称该用例测「停词后面还有补语，不许判 stop」，但「等一下」不在 `STOP_WORDS`（`gate.js:21`）里，R2 根本不看它；变异 b 去掉整块护栏后该用例仍绿。护栏实际由 #11/#13 的「别用 A，用 B」「停用 B」「停，用 B 文件」「不要用 A」「别删」承重（变异 b 真红）。建议把该用例改为真正以停词开头的句子（如「停，用 B 文件」），或删掉误导性注释。

### L-4（low）ASCII 词表：`last` 侧不限制词长，单字母词会过宽命中

- `gate.js:80-81`：`task` 的 ASCII run 要求 `length >= 2`，`last` 的 run 不限制 → `DIGEST_AB` 的 `last: '正在读 A.md 与 B.md'` 会产生单词 `a`、`b`，任何含独立 `a`/`b` 的句子都算 digest 命中。当前对「停用 B」「换 A 文件」这类场景是故意的，但建议把「文件名单字母主干」的例外写清楚，或对非文件名场景要求 ≥2。

### L-5（low，备注）`why` 契约测试只能检查 ≥6 字连续片段

- `tests/turn-gate.test.mjs:217-219` 检查的是 `why` 是否含原文任一连续 6 字；由于 `why` 本身固定 ≤9 字，≤5 字的原文片段重合不会被测到。当前 `WHY` 是 4 个固定短语、与用户原文无关，不构成泄漏风险；若未来 `why` 动态生成，需要收紧判据。

---

## 未覆盖与建议

1. **未接线未验证**：按 M1-1 范围，`gate.js` 未被 `index.js`/`lib` 引用（已 grep 确认）。真实的 `Utterance → classifyByRules → admission.js → /voice/say` 装配、`RouteResult.latencyMs` 由谁补齐、`work` 的 L2 条件中 `workPhase/toolRunning` 从哪里取，均留给 M1-2/M1-3。
2. **建议阻塞项不进入后续接线前修复**：H-1（stop 误停）与 H-2（work 过判）都会在接入后直接改变用户会话的取消/插入行为，属于规则层语义缺陷，不是可以留给模型层兜的「60%」误差——因为规则命中是终裁。
3. **建议给测试集补的负例**（当前 25 条完全没有覆盖）：`别急`、`别客气`、`别担心`、`别想了`、`取消订单`、`取消会议`、`我该怎么办呢`、`我们开始吧`、含 digest 高频字（下/读/时/点/好）的 talk/newtask（如「这个下载速度好慢」「你刚才读的那本书好看吗」）、`取消那个文件` 在「文件」digest 下的行为、`streaming` 且 `toolRunning` 缺省 → L1。
4. **建议把 `ENTITY_WORDS`/`DIGEST_STOP_CHARS`/`STOP_WORDS` 与设计文档对齐一次**：现在 §5.3 的实体表比 `:44` 少 `用/把/看/删/存`，而 §4.3.2 的停词只有 `停/别/不要/取消`，实现却有 9 条；建议在设计或代码注释里记下扩展理由，避免后续卡片照设计表写测试时对不上。
5. **建议明确 `latencyMs` 契约**：要么 `gate.js` 返回 `RuleVerdict`（无 latencyMs）并在 `admission.js` 合成 `RouteResult`，要么在 §3.4 旁注明规则层子形状；当前测试 `deepEqual` 已经把「无 latencyMs」写死，后续改动成本会变高。
6. **白名单/词表建议数据化**：`BACKCHANNEL_WORDS` 15 词已被测试穷举；后续迭代若靠改代码 + 改测试同步，容易再次形成「测试复刻实现」的自证循环。可考虑把标注集与词表分开评审（独立标注集、负例集），这轮审查的 12 句探针只放在 `.out/rev-m1-1/annotate.mjs` 作为临时证据，未入库。

---

## 审查过程约束核对

- 未修改 `src/`、`tests/`、设计文档（变异实验期间临时改 `src/turn/gate.js`，每组备份恢复并校验 sha256；`tests/turn-gate.test.mjs` sha256 全程未变）。
- 未提交 git；新增文件只有本报告 `docs/review/m1-1-gate.md` 与临时探针脚本 `.out/rev-m1-1/{annotate.mjs,mutate.mjs,mutations.sh,gate.js.bak}`（均在 `.out/` 未跟踪目录，不属于 M1-1 交付物）。
- 独立标注集的 12 句从未出现在 `tests/turn-gate.test.mjs`（程序化校验 12/12 clean）。
