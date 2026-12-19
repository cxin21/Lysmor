# M1-1 闸门规则层返工复审（第 2 轮）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象（本轮只审这两份返工产物）
  - `dsh-plugin/lysmor-companion/src/turn/gate.js`（213 行，重写；sha256 `17e81070f56de6186d047c425a542449223f369d07b6443fe8da825cf13571b7`）
  - `dsh-plugin/lysmor-companion/tests/turn-gate.test.mjs`（393 行，32 测试；sha256 `d52e683e9cbb83248facd95e4f170c57a8af94abafc150e46768fa63def07ca1`）
  - `dsh-plugin/lysmor-companion/tests/index.js:61` 仍 `import './turn-gate.test.mjs'`（sha256 `79e47715a365b8b5ba9f12eccc07f59dc2788cf941af623c0a39d0d5698a1766`）
- 上轮报告：`docs/review/m1-1-gate.md`（判 needs_revision，2 high / 4 medium / 5 low）
- 设计依据：`docs/research/2026-12-17-system-refactor.md` §5.3、§3.4、§4.3.4/§4.3.5；`docs/research/2026-12-17-interjection.md` §4.3.1/§4.3.2
- 审查日期：2026-12-17
- 审查口径：只读 `src/` 与 `tests/`；变异实验临时改 `gate.js`，每组备份、跑测、恢复并校验 sha256；未提交 git

## 结论

**pass**（附条件：新增的 N-1 建议在 M1-2 接线前修掉；若主控要求本轮零回归，则 N-1 可单独作为一轮小修，改判 needs_revision）。

依据：

1. 上轮两个 high（H-1 误停、H-2 过判 work）**均已关闭**：H-1 的 12 句反例 × 4 种 digest 共 48 格全为 `null`（无 stop、无 L3）；H-2 的 6 句反例 × 4 种 digest 共 24 格全为 `null`（无 work）。机制也已改到位（整句停词短语 + 尾部语气词；CJK bigram/ASCII ≥2 关键词 + 强弱实体阈值）。
2. 测试基线全绿：`tests/turn-gate.test.mjs` 32/32 pass；`node --test tests/` 233 tests / 232 pass / 0 fail / 1 skipped；4 medium 与 5 low 中 3 关闭、1 部分关闭、1 保留（见表）。
3. 两组指定变异均真红并逐字节恢复：a) 停词+余部≤2 → H-1 反例测试（#14）真红；b) digest 放宽为单字 → H-2 探针测试（#15）真红。
4. 返工方向正确：从「宁错杀」转为「宁交模型」，与 §5.3「规则层只负责最常见的 60%」一致；代价是 work 覆盖下降（见 §5），但属安全侧。

未关闭/新增项：N-1（medium，R2 尾部语气词多剥一层，导致「算了吧」一类高频停用语从 stop/L3 退化为 null，属对旧实现的**覆盖回归**）；其余为 low 与残余风险，均不构成契约违约。

---

## 1. 测试基线（本轮实跑）

```text
cd dsh-plugin/lysmor-companion && node --test tests/turn-gate.test.mjs
# tests 32 / pass 32 / fail 0 / cancelled 0 / skipped 0 / todo 0 / duration_ms ≈ 84–95

cd dsh-plugin/lysmor-companion && node --test tests/
# tests 233 / pass 232 / fail 0 / skipped 1 / duration_ms ≈ 34.9s
# 唯一 skip：ok 115 - 集成：真实会话目录（仅 LYSMOR_SESSION_DIR 时） # SKIP 未设置 LYSMOR_SESSION_DIR
```

恢复后再次单跑 gate 测试仍 32/32 绿；`gate.js` 与 `tests/turn-gate.test.mjs` 的 sha256 与审查开始时一致（见 §4、§9）。

## 2. 上轮 12 句独立标注集复跑

digest 沿用上轮报告 §2 的自拟值（未改），以便逐句对比：

```js
{ task: '把 logs 目录下的采样脚本换成 Go 版本，并补上 summary 命令',
  step: '第 2 步 · 读文件', elapsed: '9s',
  last: '正在读 src/parse/reader.js 与 docs/spec.md' }
```

| # | 类别 | 对抗 | 句子 | 预期 | 实际（route/level） | 判定 |
|---|---|---|---|---|---|---|
| 1 | backchannel |  | 好的！ | backchannel | backchannel | OK |
| 2 | backchannel |  | 嗯嗯好的 | backchannel | **null（交模型）** | **应中未中**（L-2，见 §6） |
| 3 | stop |  | 停住 | stop | stop/L3 | OK |
| 4 | stop |  | 取消掉吧 | stop | stop/L3 | OK |
| 5 | work |  | 继续把 summary 命令补完 | work | work/L1 | OK |
| 6 | work | 像 stop 其实是 work | 别用那个旧脚本了 | work | work/L1 | OK |
| 7 | note |  | 我养了一只猫 | note | note | OK |
| 8 | note |  | 记住我讨厌香菜 | note | note | OK |
| 9 | talk |  | 今天星期几 | talk（应 null） | null | OK（设计性交模型） |
| 10 | talk | 像 work 其实是闲聊 | 你刚才读的那本书好看吗 | talk（应 null） | **null**（上轮 work/L1） | **已修** |
| 11 | newtask |  | 帮我查一下上海明天的航班 | newtask（应 null） | null | OK（设计性交模型） |
| 12 | newtask |  | 帮我把周报整理一下 | newtask（应 null） | **null**（上轮 work/L1） | **已修** |

**统计**（n=12）：

- 路由错判（非 null 且与标签不符）：**0/12 = 0%**（上轮 2/12 = 16.7%）。
- 应命中而交模型（漏判）：**1/12 = 8.3%**（#2「嗯嗯好的」，白名单闭集所致，L-2 未关闭）。
- 落到 null 的句子共 **5/12**：**#2**（backchannel 漏判，非预期）、**#9 #10**（talk，设计性）、**#11 #12**（newtask，设计性）。即 4 句是设计要求的「交模型」，1 句是覆盖缺口。
- 严格标签一致率（null 视为「交模型」正确）：11/12 = 91.7%；对抗样本 2/2 全对（#6 work、#10 null）。

**独立性说明（本轮必须记录的方法学变化）**：本轮返工把 H-1/H-2 反例与部分标注句写进了测试文件，12 句里已有 **6 句**（#3、#5、#6、#7、#10、#12）在 `tests/turn-gate.test.mjs` 中字面出现；另有 #1「好的！」与白名单「好的」、#4「取消掉吧」与停词「取消掉」近似。因此「12 句复跑」本轮只剩 **6 句（#1、#2、#4、#8、#9、#11）** 具备完全独立性，其余是测试集自证；结论只作方向性证据，真正的辨识力证据来自 §4 的变异负控。

## 3. H-1 / H-2 反例专测（审查者自写探针，直调 `classifyByRules`）

探针：`.out/rev-m1-1b/probe.mjs`（临时文件，未入库）。每句在 4 种 digest 下各跑一次：

- `ANN`：上轮报告的自拟 digest（见 §2）；
- `TD`：返工后测试文件的 `DIGEST`（含 `那个库/脚本/文件/out.txt/metrics`）；
- `AB`：测试文件的 `DIGEST_AB`（`A 文件/B 文件`、`A.md/B.md`）；
- `{}`：无 digest。

### 3.1 H-1（要求：全部**不得** stop，也不得 L3）

| 句子 | ANN | TD | AB | {} |
|---|---|---|---|---|
| 别急 | null | null | null | null |
| 别客气 | null | null | null | null |
| 别担心 | null | null | null | null |
| 别想了 | null | null | null | null |
| 别等了 | null | null | null | null |
| 别管我 | null | null | null | null |
| 别动 | null | null | null | null |
| 别怕 | null | null | null | null |
| 取消订单 | null | null | null | null |
| 取消会议 | null | null | null | null |
| 取消一下 | null | null | null | null |
| 取消那个文件 | null | null | null | null |

**48/48 格全为 null**；无 stop、无 L3、无 work。上轮该 12 句在旧实现下 **10 句为 stop/L3**（仅「别动」「取消那个文件」为 null），本轮全部收敛。`取消那个文件` 在 `AB`/`TD` 命中「文件/个文」时也保持 null（`gate.js:205` 的取消前缀早退），符合 M-2 要求。

### 3.2 H-2（要求：全部**不得** work）

| 句子 | ANN | TD | AB | {} |
|---|---|---|---|---|
| 我刚才看了一下手机 | null | null | null | null |
| 这个下载速度好慢 | null | null | null | null |
| 你帮我查一下这个 | null | null | null | null |
| 你刚才说下载的那个软件叫什么 | null | null | null | null |
| 你刚才读的那本书好看吗 | null | null | null | null |
| 帮我把周报整理一下 | null | null | null | null |

**24/24 格全为 null**；无 work、无 stop。上轮这 6 句在旧实现下 **6/6 为 work/L1**，本轮全部收敛。机制：CJK 只出 bigram 且双双虚字丢弃（`gate.js:77-96`）、单字永不入关键词（ASCII <2 字符丢弃，`gate.js:84`）、弱实体（用/把/看/删/存）需 ≥2 个关键词命中（`gate.js:159`）。

## 4. 变异抽查（两组，真做、逐组恢复并校验 sha）

备份：`.out/rev-m1-1b/gate.js.bak`，sha256 `17e81070f56de6186d047c425a542449223f369d07b6443fe8da825cf13571b7`（与审查开始时一致）。变异器：`.out/rev-m1-1b/mutator.mjs`（apply/revert）。

| 组 | 变异内容（`src/turn/gate.js`） | 变异后 sha256 | 变红测试 | tests/pass/fail |
|---|---|---|---|---|
| a | R2 改回「停词 + 余部 ≤2 字」：在 `ruleStop` 末尾加入 `['别','不要'] + STOP_WORDS` 的最长匹配，`stripTrailingParticles(余部).length <= 2` 即 stop | `542db69cc6e77b2e9f0008dc915c1e8a7db072d8178a816932c28939cdf910a4` | **#13** R2 细边界；**#14 H-1 反例** | 32 / 30 / 2 |
| b | digest 关键词放宽为单字：`digestTokens` 的 bigram 循环后追加 `for (const c of chars) if (!DIGEST_STOP_CHARS.has(c)) bigrams.add(c)` | `a1c9c6f012786eb6ff1b387ca4df595747332f7820c43261a7d7d68e53b18894` | **#10** 「等一下，用 B 文件」；**#13** R2 细边界；**#15 H-2 探针** | 32 / 29 / 3 |

- 组 a：**主控点名的 H-1 反例测试（#14）真红**，达到要求。变红原因：`别急`（余部「急」1 字）、`别客气`（余部 2 字）、`取消订单`（余部 2 字）、`别动`（余部 1 字）全部被判 stop/L3。
- 组 b：**H-2 探针测试（#15）真红**，达到要求。变红的具体承重句是「你刚才说下载的那个软件叫什么」——单字 `件` 命中 TD/AB digest，叠加强实体「刚才」→ `work/L1`；探针在变异态下复跑证实（ANN/{} 仍 null，TD/AB 变 work）。
- **恢复**：两组跑完立即 revert，`sha256sum` 均为 `17e81070f56de6186d047c425a542449223f369d07b6443fe8da825cf13571b7`（与变异前逐字节一致）；恢复后单跑 32/32 绿。测试文件 sha256 全程 `d52e683e…` 未变。

**变异启示（写入建议）**：组 b 中 6 句 H-2 只有 1 句承重（其余 5 句的汉字与 TD digest 的非虚字不重合，单字放宽后仍 null）。H-2 测试整体会红，但判别力集中；建议再补 1–2 句「汉字与 digest 重合但语义是闲聊/新任务」的样本（如 digest 含「命令」时的「这个命令是什么」），避免这条护栏的承重点太窄。

## 5. 新取舍评估（`别用 A，用 B` / `等一下，用 B 文件` / `以后别用那个库`）

实测（探针 §3/§5，TD=测试文件 DIGEST，AB=`DIGEST_AB`，ANN=上轮自拟 digest）：

| 用例 | 上轮实现 | 本轮实现 | 说明 |
|---|---|---|---|
| `别用 A，用 B`（AB） | work/L1 | **null** | 单字母 A/B 不再入 ASCII 关键词（≥2 字符），只剩弱实体「用」→ 交模型 |
| `等一下，用 B 文件`（AB） | work/L1 | **null** | 弱实体「用」+ 1 个 bigram「文件」< 阈值 2 → 交模型 |
| `以后别用那个库`（TD） | work/L1 | **work/L1** | TD digest 含「重构那个库」→ bigram「个库」命中 + 强实体「以后/别/那个」 |
| `以后别用那个库`（ANN） | work/L1 | **null** | ANN digest 无「库」相关 bigram；「那个」本身是虚字 bigram，被丢弃，不能作证据 |
| `把 out.txt 删掉`（TD / ANN） | work / work | **work / null** | 证据式判定：digest 不含 `out.txt` 时不判 work |
| `停用 B`、`不要用 A`（AB） | work/L1 | **null** | 同上，单字母文件证据丢失后交模型 |

**结论：这三类新取舍可接受，但需明确代价。**

1. **`别用 A，用 B` 与 `等一下，用 B 文件` 返回 null 可以接受**：方向是安全侧（不会被误判成 stop，也不会误 steer），符合「规则层只覆盖常见 60%、其余交模型」；按 §4.3.4，模型层低置信默认 work 会把这两句兜成 work，最终动作与旧实现一致，只是**慢一步**（多一次模型往返）。风险在于：若模型层把这种「带文件名的约束句」判成 talk/newtask，就没有回收机会——这属于模型层验收项，不是规则层违约。
2. **`以后别用那个库` 是否仍 work：取决于 digest 里有没有「个库」这类 bigram**。测试用的 TD digest 含「那个库」，因此绿；真实场景里 digest 由任务文本生成，通常会带库名，但若当前任务表述里没有「库」字（如只说「换掉 utils」），就会退化为 null。这与设计「任务实体 + digest 关键词」一致，但**属于覆盖依赖，建议在 M1-2 的入参约定里写清「digest 必须包含被操作对象的名字/模块名」**，否则 R3 会大面积漏判。
3. **建议（不改实现）**：如果后续实测发现「A/B 文件」类插话在模型层兜不稳，可考虑两条定向放宽——① 仅当 digest 里同一字母以文件名形式出现（`A.md`/`B.md`）时允许单字母 ASCII 关键词；② 对「别用 X，用 Y」「换成 Y」句式，要求 digest 含 A/B 任一文件词即判 work（弱实体阈值按句式豁免）。两者都需要补负例，避免重新打开 H-2。

## 6. 上轮问题关闭表（2 high + 4 medium + 5 low）

| ID | 上轮问题 | 本轮证据 | 结论 |
|---|---|---|---|
| H-1 | R2 把「别+短补语」「取消+短名词」误判 stop/L3 | `gate.js:138-149` 改为整句停词短语（可剥尾部语气词）；§3.1 的 12 句 × 4 digest 全 null；变异 a 下 #14 真红 | **关闭** |
| H-2 | R3 单字 digest + 过宽实体表 → 闲聊/新任务被判 work（规则终裁不可回收） | `gate.js:47-48,61,77-107,154-162`：CJK bigram、单字不入词、ASCII ≥2、弱实体需 ≥2 命中；§3.2 的 6 句 × 4 digest 全 null；变异 b 下 #15 真红 | **关闭** |
| M-1 | 缺 `RouteResult.latencyMs` | `gate.js:186-189` `withLatency` 补齐（有限数值透传，否则 0）；测试 `tests/turn-gate.test.mjs:280-290` 固化；返回形状 `{route,confidence,source,level?,why,latencyMs}` | **关闭**（残余：缺省 0 会低报，见 N-4） |
| M-2 | 「取消那个文件」行为随 digest 漂移（stop/null/work 三态） | `gate.js:205` 取消前缀早退：R2 未命中即 null，不再进 R3；`tests/turn-gate.test.mjs:161-176,189-191` 在 AB/TD 下均断言 null；§3.1 实测四种 digest 全 null | **关闭（按「安全侧交模型」口径）**；代价见 N-3 |
| M-3 | R4 note 过宽（任何「我」开头无实体即 note） | `gate.js:53-57,166-183`：疑问标记 + 号召标记排除，且要求陈述谓词/「了/过」；`tests/turn-gate.test.mjs:218-227`；探针：`我该怎么办呢/我们开始吧/我想知道答案/我有几个问题/我明天要去上海` → null，`我饿了/我对花生过敏/我是AI` → note | **关闭** |
| M-4 | L2 缺省方向不安全（`toolRunning` 缺省即 L2） | `gate.js:160` 改为 `toolRunning === false` 严格判定；`tests/turn-gate.test.mjs:253-264` 覆盖 undefined/`'false'`/true/其它阶段，均 L1 | **关闭** |
| L-1 | 导出的可变数组/对象未冻结 | `gate.js:21,24,27-33` `Object.freeze`（RULES 逐项 `.map(Object.freeze)`）；`tests/turn-gate.test.mjs:363-371` 断言 push 抛 TypeError | **关闭** |
| L-2 | R1 白名单零泛化（闭集，新说法全交模型） | 未改机制；§2 #2「嗯嗯好的」仍 null；探针「好的呀/嗯嗯好/好哒/好滴」→ null | **保留（设计选择，low）**：建议在文件头或设计文档写明 R1 是闭集，或补 2–3 个高频变体（成本极低） |
| L-3 | 测试「等一下，用 B 文件」不承重「无补语」护栏 | 该用例本轮已改写并**开始承重**（变异 b 下 #10 真红，拦的是弱实体阈值）；但「等一下」本就不是停词，`tests:144` 那条 `notEqual(route,'stop')` 仍近似空断言，注释「停词后面还有补语」也仍会误导 | **部分关闭（low）**：建议删掉误导注释，或改用真正以停词开头的句子承担 R2 护栏断言 |
| L-4 | ASCII 词表 `last` 侧不限词长，单字母过宽 | `gate.js:84` ASCII 统一要求 ≥2 字符；`tests:149-153` 固化「别用 A，用 B」为 null | **关闭**（代价即 §5 的 A/B 取舍） |
| L-5 | `why` 契约测试只查 ≥6 字连续片段 | 未改；`WHY` 仍是 4 个固定短语（`gate.js:39`），与原文无关，无泄漏面 | **保留（low）**：若未来 `why` 动态生成需收紧判据 |

## 7. 新增问题与残余风险

### N-1（medium，建议 M1-2 接线前修）R2 尾部语气词「多剥一层」，高频停用语退化为 null

- 位置：`gate.js:142-143`（`stripTrailingParticles` 一次剥到底，然后才比对）。`了` 与 `吧` 都在 `PARTICLES` 里，于是「算了吧」被剥成「算」、「不用了吧」剥成「不用」、「别做了吧」剥成「别做」，全部错过 `STOP_WORDS`。
- 实测（同一 TD digest，新 vs 旧实现逐句对比）：

| 句子 | 旧实现 | 新实现 |
|---|---|---|
| 算了吧 | stop/L3 | **null** |
| 不用了吧 | stop/L3 | **null** |
| 不要了吧 | stop/L3 | **null** |
| 别做了吧 | stop/L3 | **null** |
| 算了 / 不用了 / 别做了 / 停了吧 / 取消了吧 / 停一下吧 | stop/L3 | stop/L3 |

- 性质：**覆盖回归**（不是误动作）。代价：这类高频停用语完全交给模型层；若模型层低置信默认 work（§4.3.4），用户说「算了吧」可能被 steer 而不是停下。
- 建议修法（<10 行）：不要「剥到底再比对」，改为**每剥一层都比对一次**——`flat` → 比对；剥一个尾语气词 → 比对；再剥 → 比对，直到无语气词可剥。这样「算了吧」在第二次比对命中「算了」，「取消了吧」在第三次命中「取消」，且不会放宽出新的误停（「别了吧」剥到「别」仍不在 `STOP_WORDS`）。补 1 条测试：`算了吧/不用了吧/不要了吧/别做了吧 → stop/L3`。
- 是否阻塞：不阻塞本轮（M1-1 契约只要求规则层交模型，null 合规；且不会误停），但它是本轮唯一的行为回归，建议下一轮开头处理。

### N-2（low，需设计口径确认）R3 不排除疑问句：针对当前任务实体的提问会被判 work

- 实测（TD digest）：`这个文件是什么`、`这个文件在哪`、`那个脚本跑完了吗`、`刚才的命令是什么`、`这个命令怎么用`、`你刚才读的那个文件是什么`、`那个库现在还装吗`、`这个脚本为什么报错` → **8/8 work/L1**。
- 这不是本轮引入的 bug：测试文件本身就把「刚才那个 metrics 读完了吗」「这个模块的导出格式对吗」列为 work（`tests:36,41`），说明「针对当前任务的提问 = 插话」是有意选择。但 §5.3 的六路由里提问通常归 talk，建议在 M1-2/设计文档中明确这条口径，并补负例（若最终决定「提问一律交模型」，则 R3 需加疑问标记排除，且要同步改这两条测试）。

### N-3（low）「取消…」前缀早退把最强的停信号整体交给模型

- `gate.js:205` 对 `取消` 开头的句子一律 null。实测 `取消那个任务改成 B 文件`、`取消那个文件`（AB/TD）→ null；`取消订单/取消会议` 按 H-1 要求也是 null。方向安全（不会误停/误 work），但「取消 + 指代」是语音插话里最典型的叫停句式，规则层现在完全不接。建议 M1-2 在给模型层的入参里补一个「疑似 stop」先验（例如 `flat` 以停词开头但 R2 未命中时置 hint=stop），而不是让它落到默认 work。

### N-4（low）`latencyMs` 缺省 0 会低报真实耗时

- `gate.js:188` 未传 `latencyMs` 时返回 0。§3.4 要求该字段是实测延迟；0 会被误读成「瞬时」。建议 `admission.js` 必传测量值，或在契约里写清「0 = 未测量」。

### N-5（low）强实体词被 `DIGEST_STOP_CHARS` 过滤，永不能作为 digest 证据

- `这个/那个` 同时在 `STRONG_ENTITIES`（`gate.js:47`）与 `DIGEST_STOP_CHARS`（`gate.js:61`）里：`digestTokens` 里「那个」这种双虚字 bigram 会被丢弃，所以「以后别用那个库」只能靠「个库」这类 bigram 命中。实测 ANN digest（无「库」）→ null，TD digest（含「那个库」）→ work。建议与 §5 第 2 条一并写进入参约定（digest 必须含被操作对象名），或在文档里说明这条依赖。

### N-6（low）H-2 测试的承重点过窄

- 见 §4 变异启示：组 b 下 6 句里只有「你刚才说下载的那个软件叫什么」翻成 work，其余 5 句因汉字与 digest 非虚字不重合仍是 null。建议补 1–2 句「与 digest 有汉字重合但语义闲聊」的样本，让这条护栏有多点承重。

### 其它观察（不构成问题）

- `停嘛`、`取消嘛` → stop/L3（「嘛」被当句末语气词）。语义上「停嘛~」可解释为请求停下，可接受；若设计认为疑问语气应排除，可在 `PARTICLES` 里去掉「嘛」。
- `我明天要去上海`、`我住上海` → null（安全侧漏 note）；`我是AI` → note（事实自述，可接受）；`我没什么胃口` → null（疑问标记「什么」误伤，方向安全）。

## 8. 给 M1-2 的建议（本轮不实施）

1. 修 N-1（R2 逐层剥离比对 + 4 条测试），这是本轮唯一的行为回归。
2. 在 `admission.js` 约定：`digest.task/last` 必须包含当前任务的操作对象名（文件名/模块名/库名），否则 R3 只能靠通用词命中，覆盖率会掉；同时 `latencyMs` 必传实测值。
3. 给「R2 未命中但句首是停词（取消/停/别）」的句子加 `hint: stop` 传给模型层，避免 N-3 落到默认 work。
4. 若模型层的默认 work 兜不住「A/B 文件」类插话，再按 §5 第 3 条做定向放宽，并补负例防回归。
5. 明确「针对当前任务实体的提问算 work 还是 talk」的口径（N-2），并与测试同步。

## 9. 过程约束核对

- 未修改 `src/`、`tests/`、`docs/`（本报告除外）：`gate.js` 变异前后 sha256 均为 `17e81070…`；`tests/turn-gate.test.mjs` 全程 `d52e683e…`；`tests/index.js` 全程 `79e47715…`。
- 变异实验的临时改动均通过 `.out/rev-m1-1b/mutator.mjs revert` 恢复并校验 sha；恢复后单跑 32/32 绿。
- 未提交 git；新增文件只有本报告 `docs/review/m1-1b-gate.md`，以及临时证据 `.out/rev-m1-1b/{probe.mjs,probe2.mjs,probe3.mjs,old-probe.mjs,old-probe2.mjs,mutator.mjs,gate.js.bak,old-gate.mjs}`（均在未跟踪的 `.out/`，不属于 M1-1 交付物）。
- 旧实现对比用的是上轮审查留下的 `.out/rev-m1-1/gate.js.bak`（sha 未校验，仅用于「旧 vs 新」行为对比，见 §7 N-1）。
