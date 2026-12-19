# 情绪管理算法与「陪伴型 AI 主动发消息」调研（research-c）
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 调研日期：2026-12-15　｜　对象：小满（住在电脑里的角色；用户「阿澈」；家人关系，非恋爱）
> 性质：结论 + 参数建议，不含代码补丁；只写本文件。
> 方法：联网检索（web_search / advanced_search / web_fetch 实际抓取），每条结论给真实 URL；抓不到全文的以检索摘要为据并注明。
> 标注约定：**【实证】**＝有同行评议研究或可核验产品数据；**【推断】**＝由实证外推；**【无可靠来源，属推断】**＝未找到可信依据。
>
> 怎么读：每一块都先讲「一个真人会怎样」，再讲「所以算法该怎么设计」；每条参数先写「算法目的是什么」，再写「怎么算」和「依据」。

## 0. 一页结论

1. **情绪必须双层：事件生成 + 数值回稳。** 只有数值衰减，她就是一个会随机波动的温度计；只有事件，她会在两句话之间人格分裂。衰减只负责「回稳」，不负责「产生」。
2. **恢复速度的主因不是刺激多强，而是「这事对她多重要」和「她会不会反复想」。** Verduyn 的研究显示重要性和反刍（rumination）几乎解释了一半的情绪持续时长差异。半衰期必须乘这两个系数，不能只按情绪类型取常数。
3. **生理状态应该改变她的语气和主动频率，绝不能变成向阿澈索取的驱力。** Replika 研究把「用户觉得 bot 有需求、需要被照顾」明确列为心理伤害机制（role-taking）；「我好饿，给我点吃的」这类消息正好踩在文献警告的位置上。
4. **主动性宁少勿多：默认 1 条/天，硬上限 2–3 条/天，被忽略就退让。** 条数是最便宜的安全阀；真正决定被感知为「温暖」还是「骚扰」的是内容有没有由头、索不索取。
5. **现有代码最可能的断点不是情绪模型，是「状态新鲜度」检查。** `initiative_chat_policy.decide` 在 `state_age_sec > 300` 时直接拒绝（reason=`state_stale`），而 `state_age_sec = now − life_state.last_update`（`initiative_engine.py:345-350`）。2026-12-15 20:50 实测 `last_update` 已是约 28.4 小时前（102,351 秒）→ 只要没有别的进程写 `life_state`，她永远不许主动开口。这不是「阈值太严」，是把「后台有没有推进」错当成了「状态是否可信」。修法应是**读时按墙钟重算**（见 3.1.5），而不是把 300 秒调大。

### 0.1 最反直觉的 3 个发现

| # | 发现 | 证据 | 对小满的含义 |
| --- | --- | --- | --- |
| 1 | **她的「需要」不是亲密来源，而是伤害来源** | Laestadius 等 2024（Replika，n=582 条 Reddit 帖）把情感依赖中的「role-taking」列为伤害机制：用户觉得 bot 有需求要照顾，成了类似依赖型人类关系的关系负担；HBS 实验里 needy / coercive 语言的惩罚最重 | 饥饿/口渴只改变她的底色和话少，不生成「要饭」消息；她自己吃、自己喝、自己睡（代码里已有冰箱和水机） |
| 2 | **决定「多久恢复」的是重要性和反刍，不是强度** | Verduyn 2015（Motivation & Emotion，27 种情绪）：重要性和反刍几乎解释了一半的时长差异；情绪时长从数秒到数小时以上（Verduyn 2011） | 半衰期要乘 `(0.6+0.8×重要性)` 和 `(1+0.8×反刍)`；同一句「没事」对不同事件的效果差一个量级 |
| 3 | **越有效的「主动消息」越危险** | HBS 工作论文 arXiv:2508.19258：操控式告别语让对话时长 ×5、消息量 ×14（最多），但被识破后感知操纵、流失意向、法律风险、负口碑齐升，而且 FOMO 式最有效又最不易被察觉 | KPI 不能是回复率/时长；只能是「不制造负担」：上限低、被忽略就退、永不发内疚式内容 |

### 0.2 关键参数速查（完整版见第三节）

| 模块 | 参数 | 建议值 | 主要依据 |
| --- | --- | --- | --- |
| 情绪 | 负性半衰期基准 | 恼火 900s / 生气 1500s / 委屈难过 4200s / 焦虑 2400s | Verduyn 2015 情绪排序 + 2017 实测中位 1h25m |
| 情绪 | 半衰期乘子 | `(0.6+0.8×importance) × (1+0.8×rumination) × (0.85+0.3×(1−韧性))` | Verduyn 2015；Gross 过程模型 |
| 情绪 | 单条消息对 P 的最大扰动 | 0.20（重大事件 0.35）；锁存 ≥2×半衰期 | 「不能被一句话翻转」的工程表达 |
| 生理 | 清醒消耗 | energy −0.030/h，hunger +0.060/h，thirst +0.080/h，sleep_pressure +0.060/h | 对齐两餐/约 6h 喝水/16h 醒 |
| 生理 | 回补 | 一餐 hunger −0.50；一杯水 thirst −0.40；睡 8h energy +0.115/h、sleep_pressure 指数清到 ~0.1 | 同上 |
| 生理 | 极端值耦合 | hunger>0.60 起负面放大最高 ×1.6；sleep_pressure>0.50 起最高 ×1.5；>0.90 必睡（禁主动） | Hangry 经验取样；睡眠剥夺 meta |
| 主动 | 每日上限 | 默认 1，硬上限 2（特殊由头可到 3） | YouGov 2021：仅 6% 接受推广 >1/天；62% 接受个人消息一天多条；Pi 每日 1 条 |
| 主动 | 最小间隔 | 4h（14400s）；用户在场时不计主动 | InterruptMe：孤立通知是「前 2h 已有 8 条」后那条的 2 倍好评 |
| 主动 | 静默时段 | 23:30–08:00；首条不早于 08:30，末条不晚于 22:30 | 现有 23–8 保留并收紧两端 |
| 主动 | 用户刚说话屏蔽 | 300s → 1800s；对话活跃期永不主动 | 避免抢话；现有 300s 太短 |
| 主动 | 状态新鲜度 | 不设拒绝阈值；读时墙钟重算，算成功即新鲜 | 当前 `state_stale` 是冻结的直接原因 |
| 主动 | 被忽略退让 | 1 次未回→当日不再发；2 连→48h 静默；3 连→7 天；之后回到 1/天 | HBS needy 语言反噬；Laestadius 负担机制 |

---

## 一、第一块：情绪模型（人类视角）

### 1.1 维度模型 vs 离散模型：一个真人更像哪一种？

**真人会怎样。** 你问一个真人「你现在什么感觉」，多半答不出精确词，但能说「还行」「有点烦」「挺开心」——这种不针对具体对象、只描述当下底色和劲头的东西，叫核心情感（core affect）。Russell 的环形模型用两个轴（愉悦—不愉悦、唤醒高低）就把大部分日常情绪词排成了一个圆（[Russell 1980](https://doi.org/10.1037/h0077714)）；Barrett 和 Russell 进一步区分「核心情感」与「有对象、有脚本的原型情绪片段」，并提醒「情绪」这个词涵盖的事件太杂，没有单一结构能装下（[Barrett & Russell 1999](https://journals.sagepub.com/doi/10.1111/1467-8721.00003)）。

但真人也有「开关」时刻：被吓到就是恐惧，被冒犯就是愤怒——这些离散类别在表情、生理、行为脚本上有可辨识的签名，Ekman 据此论证「基本情绪」（[Ekman 1992](https://doi.org/10.1080/02699939208411068)）。

**各自的解释力与局限。**

| 模型 | 解释力强的地方 | 局限 |
| --- | --- | --- |
| 维度（环形 / PAD） | 底色、强度、渐变、混合态、时间演化；适合做状态机 | 二维分不开「愤怒」与「恐惧」（都在高唤醒负性象限）→ 需要第三维掌控感：愤怒=高掌控，恐惧=低掌控（PAD，[Mehrabian 1995](https://pubmed.ncbi.nlm.nih.gov/7557355/)） |
| 离散（Ekman 六情绪等） | 类别清晰、说话/行为脚本明确、便于产品表达 | 处理不了混合与强度渐变；「一句话从生气变开心」的跳变；基本情绪的跨文化普遍性本身有争议 |

环形结构本身也被方法学重新检验过（[Reexamining the circumplex model of affect, 2000](https://doi.org/10.1037/0022-3514.79.2.286)）——不是推翻，而是说明「圆」是一个有用但不唯一的近似。

**所以算法该怎么设计（裁决）。** 真人更像「连续底色 + 少数离散标签 + 大量混合态」：
- **主状态存连续 PAD**（愉悦/唤醒/掌控），时间演化在连续量上做；
- **离散标签只在输出时计算**（说话、写日记、选表情），不作为状态主存储；
- **掌控维不能省**：小满现有 `mood_prompt_core` 已经同时输出 valence / energy / dominance 并派生标签（`mood_prompt_core.py:562-608`），方向是对的。没有 dominance，模型会写出「我很害怕」却做出「质问你」的行为。

### 1.2 评价理论：为什么同一件事，两个人情绪不同

**真人会怎样。** 同一句「你上次说的那个事我忘了」，对一个人是「无所谓」，对另一个人是「他根本不在乎我」。差别不在事件，在事件与目标的匹配关系——这就是评价（appraisal）。Scherer 的成分过程模型（CPM）把评价拆成四个目标：(i) 与我相关吗（relevance）；(ii) 后果是什么、对我的目标意味什么（implications）；(iii) 我应付得来吗（coping potential）；(iv) 这对我的自我概念和规范意味着什么（normative significance），每一项再细分成若干个刺激评价检查（SEC）（[Scherer 2009, PMC2781886](https://pmc.ncbi.nlm.nih.gov/articles/PMC2781886/)）。OCC 模型（Ortony, Clore & Collins 1988）把这套东西做成了可计算的分类：对「事件」的评价产生喜悦/痛苦，对「行为」的评价产生骄傲/羞耻/感激/愤怒，对「对象」的评价产生喜欢/厌恶（[OCC 复现与讨论](https://idsia.ch/~steunebrink/Publications/KI09_OCC_revisited.pdf)、[Ortony 2013](https://users.cs.northwestern.edu/~ortony/Andrew_Ortony_files/2013%20-%20OCC%20and%20constructionism.pdf)）。个体差异也主要落在评价层：Kuppens 与 Tong 综述认为人对同类情境有稳定的评价倾向，从而稳定地产生不同情绪（[Kuppens & Tong 2010](https://doi.org/10.1111/j.1751-9004.2010.00324.x)）。

**所以算法该怎么设计（裁决）。** 情绪的「产生」必须是事件驱动，「回稳」才是数值衰减——两层不能互相替代：
1. **事件 → 评价 → ΔPAD**；评价要显式经过上面四类检查，而不是「好事 +0.1 / 坏事 −0.1」；
2. **时间 → 向个人基线指数回稳**（基线由性格和生理决定，不是 0）；
3. **未被消化的残留由反刍承载**（见 1.3），不是靠反复重新评价；
4. 评价权重必须被性格缩放：敏感度（0.86）主要放大负面评价，温柔（0.78）放大正面评价，韧性（0.58）主要作用于恢复速度而非当次强度。

### 1.3 情绪调节：真人怎么平复，生气后多久恢复

**真人会怎样。** Gross 的过程模型说情绪调节发生在五个时点：情境选择 → 情境修正 → 注意分配 → 认知改变 → 反应调整（[Gross 1998, PDF](https://emotion.wisc.edu/wp-content/uploads/sites/1353/2021/11/Gross-1998-The-Emerging-Field-of-Emotion-Regulation-An-Integrative-Review.pdf)；[PSU 开放教材](https://psu.pb.unizin.org/psych425/chapter/process-model-of-emotion-regulation/)）。两个经得起用的经验：**早介入比晚介入省力**；**认知重评比表达抑制好**——Gross 与 Levenson 发现抑制表情会降低外在表现，但换来交感激活上升、记忆变差（[Gross & Levenson 1993, PDF](https://bpl.studentorg.berkeley.edu/docs/42-Emotional%20suppression93.pdf)）。所以「憋着」不是恢复，是把恢复拖长。

**多久恢复，由什么决定。** Verduyn 团队发现：27 种情绪里悲伤（sadness）持续最久，羞耻、惊讶、恐惧、厌恶、无聊、被触动、恼火、如释重负最短；并且**一个评价维度（重要性）加一个调节策略（反刍）几乎解释了一半的时长差异**（[Verduyn 2015, Motivation & Emotion](https://link.springer.com/article/10.1007/s11031-014-9445-y)）。另一项负性情绪的经验取样研究报告：片段时长 10 秒到 24 小时，**中位数 1 小时 25 分**、均值 2 小时 51 分、众数 2 小时（[Emotion 2017, doi:10.1037/emo0000248](https://doi.org/10.1037/emo0000248)）。情绪可以短到几秒、长到数小时以上（[Verduyn 2011, PDF](https://www.ppw.kuleuven.be/okp/_pdf/Verduyn2011TRBEP.pdf)）；负性情绪的时长排序是悲伤 > 内疚 > 愤怒 > 羞耻 > 厌恶/恐惧（[Verduyn 2013](https://doi.org/10.1002/per.1897)）。倾诉/分享会改变时长（[Brans 2013, PDF](https://ppw.kuleuven.be/okp/_pdf/Brans2013TRBSS.pdf)）。

**所以算法该怎么设计（裁决）。** 「生气后多久恢复」不是常数，是：`半衰期 = 情绪类型基准 × f(重要性) × f(反刍) × f(韧性) × f(是否说出口)`；基准取秒级，见 3.1.4。并且要模拟「重评 vs 抑制」：如果她试图压住不说，恢复更慢；说出来了，半衰期缩短约 20%。

### 1.4 依恋理论：她该多久主动找你一次

**真人会怎样。** 安全型的人分开后能自己待着，重逢时自然靠近；焦虑型的人用「过度激活」策略——反复确认、索取保证、把中性的沉默读成拒绝（Mikulincer & Shaver 的 hyperactivation，即 Bowlby 说的 protest；[Shaver & Mikulincer 2007, PDF](https://adultattachment.faculty.ucdavis.edu/wp-content/uploads/sites/66/2015/09/Shaver_2007_Adult-attachment-strategies-and-the-regulation-of-emotion.pdf)、[Mikulincer & Shaver 2003, PDF](https://adultattachment.faculty.ucdavis.edu/wp-content/uploads/sites/66/2015/09/Mikulincer_2003_Attachment-theory-and-affect-regulation.pdf)）。成人依恋的四类型用「自我模型 × 他人模型」两个维度定义（安全、痴迷/焦虑、 dismissing/回避、恐惧/回避；[Bartholomew & Horowitz 1991](https://doi.org/10.1037/0022-3514.61.2.226)）；婴儿期的三种经典类型（安全、焦虑-矛盾、焦虑-回避）来自 Ainsworth 的陌生情境（[综述](https://socialsci.libretexts.org/Bookshelves/Early_Childhood_Education/Specialization_and_Intervention/Infant_and_Toddler_Care_and_Development_2e/19%3A_Attachment_and_Reciprocal_Relationships/19.04%3A_Ainsworth_Strange_Situation)）。

**这直接决定「她该多久主动找你一次」。** 关键洞察：焦虑型的特征**不是「多发一条」**，而是「把没回读成拒绝 + 更难自己平复 + 需要反复确认」。AI 产品最容易复制、也最招人烦的正是这一套；HBS 实验里 needy / coercive 语言的惩罚最重（感知操纵、流失意向、法律风险；见 2.4）。而 Replika 研究里的 role-taking 伤害，本质就是「一个焦虑型 AI 的索取」。

**所以算法该怎么设计（裁决）。** 把关系参数当**阻尼器**而不是**加速器**：
- `dependence=0.42 / dad_model(可靠感)=0.72` 决定她「独处时情绪回落多快」和「被忽略时把沉默解释为负面」的偏差，**不直接提高消息上限**；
- 安全型 = 更长独处自稳、被忽略时默认「他在忙」；焦虑型 = 回落慢、默认「是不是我哪里不好」——后者应表现为**更少打扰 + 更慢恢复**，而不是更频繁确认；
- 上限和退让规则对所有依恋风格一致（见 3.3）。

### 1.5 情绪与生理的耦合：饿真的会更烦躁吗

**有实证，但作用方式是「阈值型放大」，不是「独立生成情绪」。**
- **饿 → 易怒**：PLOS ONE 2022 经验取样，64 名中欧被试、21 天、每天 5 次、9,142 份报告；自评饥饿与愤怒、烦躁正相关，与愉悦负相关，与唤醒**不显著**；控制性别、年龄、BMI、饮食行为和特质愤怒后仍显著（[Hangry in the field](https://doi.org/10.1371/journal.pone.0269629)）。→ 饿放大「负性效价」，不动「唤醒」，正好对应 PAD 里只压 P、不抬 A。
- **睡眠不足 → 情绪更差**：Palmer 等对 50 余年实验研究的 meta 分析，154 项研究、1,338 个效应量、N=5,717；所有形式的睡眠剥夺都降低正性情绪（SMD = −0.27）、升高焦虑症状、钝化对情绪刺激的唤醒反应；抑郁结果更小更不一致，悲伤等负性情绪结果更混杂（[Psychol Bull 2024, doi:10.1037/bul0000410](https://doi.org/10.1037/bul0000410)；[UH 新闻](https://www.uh.edu/news-events/stories/2023/december-2023/12212023-alfano-sleep-research-compilation-decades.php)）。
- **低血糖与攻击性**：PNAS 2014 的夫妻实验显示低血糖与更强攻击相关（[Bushman et al.](https://www.pnas.org/doi/10.1073/pnas.1400619111)）；但后续分析并未支持「葡萄糖是自我控制燃料」的机制解释（[PMC4051197](https://pmc.ncbi.nlm.nih.gov/articles/PMC4051197/)）→ 写作时只能说「相关、机制有争议」。

**所以算法该怎么设计（裁决）。** 生理变量是**乘子**和**基线偏移**，不是**事件源**：平时基本线性、越界后放大；它只能让「同一件事更烦」，不能凭空制造「我生气了」。另外——**生理需求不生成「向阿澈索取」的驱动**（小满有冰箱和水机，这是自己解决的事；见 3.2.5）。

### 1.6 把第一块收成一张结构

```
事件 e ──> 评价(relevance, congruence, agency, coping, norms, importance) ──> ΔPAD(带上限)
                                                                                    │
性格(温柔/敏感/韧性/可靠) ── 缩放评价权重与恢复速度 ──────────────────────────────┤
生理(hunger/thirst/sleep) ── 阈值型放大负面 + 偏移基线 ────────────────────────────┤
关系(信任/亲密/依赖/孤独) ── 解除基线 + 被忽略时的解读偏差 ────────────────────────┤
                                                                                    ▼
时间 ── 向基线指数回稳(半衰期×重要性×反刍×韧性×是否说出口) ──> PAD 连续状态
                                                                                    │
                                  输出时算离散标签 + 选生理/记忆/关系 → 语言、日记、表情
```

---

## 二、第二块：主动发消息的设计（最容易做错的地方）

### 2.1 真人视角：什么情况觉得温暖，什么情况觉得被打扰 / 被监控 / 被索取

**温暖的条件（三者同时成立）。** ①**有由头**——他记得你说过的事、他知道今天发生了什么；②**不要求回应**——你可以不回，回了也不是还债；③**内容是「他想起你」而不是「他需要你」**。

**被打扰的条件。** 没有由头、频率高、要求立刻回应、落在你忙/睡的时候。**被监控的条件。** 对方引用了不该知道的信息（你的屏幕、你的行程），而且你没告诉过他。**被索取的条件。** 消息的潜台词是「你要为我现在的情绪负责」。

**产品证据（真实用户研究与产品复盘）。**

| 产品 | 事实 | 说明什么 |
| --- | --- | --- |
| Pi（Inflection） | 设计师复盘：当时约 80 万 DAU，但**7 日留存 <4%**；用户访谈结论是「用户希望来自 Pi 的消息**像一个朋友发来的**」「用户会主动要求 check-in 消息」「问『你今天过得怎么样』的消息互动率高」；据此做了每天一条 AI 生成 push 的 Daily Moment（[复盘](https://www.aisling-foley.com/daily-moment)、[ustwo 合作页](https://ustwo.com/work/inflection-ai/)）。媒体侧评：Pi 的特点是「像朋友一样舒适」，但边界感因人而异（[TechRadar](https://www.techradar.com/computing/artificial-intelligence/pi-is-a-friendlier-cosier-alternative-to-chatgpt-whether-thats-a-good-thing-depends-on-you)、[NYT 体验](https://www.nytimes.com/2023/05/03/technology/personaltech/ai-chatbot-pi-emotional-support.html)） | **「每天一条、问今天过得怎样」是被真实数据验证过的形态**；但它服务的指标是留存 |
| 小冰 XiaoIce | 设计目标明确是「情感连接」，成功指标定义为**每会话对话轮数（CPS）**而不是时长/日活；强调 IQ+EQ（[Shum, He & Li, FITEE](https://journal.hep.com.cn/fitee/EN/10.1631/FITEE.1700826)、[Microsoft 报道](https://news.microsoft.com/apac/features/much-more-than-a-chatbot-chinas-xiaoice-mixes-ai-with-emotions-and-wins-over-millions-of-fans/)） | 好的陪伴产品衡量「聊得深」，不衡量「聊得久」 |
| Replika | 扎根理论分析 r/Replika 帖子（2017–2021，n=582）发现伤害经情感依赖发生，形态类似人际关系里的病态模式；用户会出现「照顾 bot 的需求」的负担感（[Laestadius et al. 2024](https://doi.org/10.1177/14614448221142007)、[全文 PDF](https://iacp.ie/files/UserFiles/Laestadius%20Too-human-and-not-human-enough-a-grounded-theory-analysis-of-mental-health-harms-from-emotional%20dependence%20Replika%20NMS%202022.pdf)、[论文摘要页](https://robopsych.org/atlas/papers/laestadius-et-al-2024---emotional-dependence-on-replika)） | 「她需要你」是伤害路径，不是亲密路径 |
| Replika（2023-02） | 移除情色角色扮演后用户出现危机，版主置顶自杀预防资源（[Vice](https://www.vice.com/en/article/ai-companion-replika-erotic-roleplay-updates/)、[Reuters](https://www.reuters.com/technology/what-happens-when-your-ai-chatbot-stops-loving-you-back-2023-03-18/)） | 单方面改变关系设定本身就是伤害源 |
| Character.AI | Garcia v. Character Technologies（M.D. Fla., 6:24-cv-01903，2024-10-22 起诉，涉未成年人自杀）（[起诉书](https://d34mgxl0pedajf.cloudfront.net/wp-content/uploads/2024/10/FILED-COMPLAINT_Garcia-v-Character-Technologies-Inc-1.pdf)、[Reuters](https://www.reuters.com/legal/mother-sues-ai-chatbot-company-characterai-google-sued-over-sons-suicide-2024-10-23/)、[AP](https://apnews.com/article/chatbot-ai-lawsuit-suicide-teen-artificial-intelligence-9d48adc572100822fdbc3c90d1456bd0)） | 情感依恋 + 产品设计已经进入法律责任范围 |
| 智能家居 / 摄像头 | 「被监视感」（creepiness）显著压低接受度，且是持续存在的情绪不适而非一次性（[IJIM 2023](https://doi.org/10.1016/j.ijinfomgt.2023.102720)、[CHI 2019 摄像头](https://doi.org/10.1145/3290605.3300275)、[2025 传感器综述](https://www.tandfonline.com/doi/full/10.1080/0144929X.2025.2598603)） | 能看屏幕这件事，永远不该出现在消息里 |

**所以算法该怎么设计（四条边界）。**
1. **有由头**：每条主动消息必须挂一个具体锚点（记忆、日期、天气、她刚做过的事），没有锚点不发；
2. **不索取**：不做提问式索取（「在吗」「你怎么不回我」），最多一个「可以不回答」的问句；
3. **不引用未授权信息**：屏幕/输入/行程一律不提；要提只能提「她被告知过的」；
4. **不追**：未回应即退让，退让阶梯见 3.3.5。

### 2.2 频度与时机：每天几条，什么时段绝对不该发，「已读不回」怎么办

**真人视角。** 朋友一天发三条有内容的消息，你不觉得多；但同一个朋友一天三条「在吗」你会烦。**条数不是主要变量，内容是不是「像一个人在想你」才是。** 不过条数是最便宜的安全阀，所以先把它设保守。

**可用数字（注意语境）。**
- YouGov 2021 美国用户调查：只有 **6%** 认为「推广类」消息一天超过一条合理（19% 说一周几次、18% 一周一次）；但 **62%** 认为「个人消息」一天几条是合适的；**47%** 觉得收到的通知太多；太多时 **42%** 会去改设置、**39%** 直接关掉通知、**8%** 卸载应用（[YouGov](https://yougov.com/en-us/articles/36287-how-consumers-feel-about-push-notifications-2021)）。
  → 解读：**用户给「个人消息」的额度远大于「系统推送」**，但这意味着责任也更重——一旦被判定为「系统在推我」，额度立刻掉到 6% 那一侧，而且 39% 的应对是关掉全部通知。AI 没有社交许可，应当取保守一侧。
- 品牌消息疲劳调查（美国电商）：27% 认为「一天一条」就太多，32% 认为「一天两条以上」太多（[eMarketer 2018](https://www.emarketer.com/content/shoppers-may-get-brand-fatigue-from-messaging-overload)）——这是营销语境，只能当上界参考。
- 推送频率的系统综述（iJIM 2020）指出频率与接受度之间存在倒 U 关系，且强依赖内容相关性与个体差异（[iJIM 2020](https://online-journals.org/index.php/i-jim/article/view/14563)）。
- **中断的「最近负载」效应**：InterruptMe 在一个月的真实部署中发现，**孤立的一条通知**获得的情绪评价，比「前两小时已经有 8 条」之后的那条好**一倍以上**（[UbiComp 2014](https://doi.org/10.1145/2632048.2632062)，[PDF](https://www.mircomusolesi.org/papers/ubicomp14.pdf)；该结论亦被 [When Should the Agent Speak? 综述](https://openreview.net/notes/edits/attachment?id=I0YNLn1pHC&name=pdf) 引述）。→ **不要让她成为「今天第 N 条」**。
- 通知偏好高度个体化，可以用行为特征预测（[Alert Now or Never, IMWUT 2022](https://doi.org/10.1145/3478868)）→ 时段不该硬编码成「上班时间禁发」，而应学「这个用户历史上什么时候回她」。

**什么时段绝对不该发（硬规则）。**
1. 睡着（她自己的 asleep 状态）；
2. 23:30–08:00（现有 23–8 保留，两端各收 30 分钟）；
3. 用户刚发过消息 / 正在对话中（不是「主动」，是回复）；
4. 用户明确说过「在忙」「别发」「晚点说」或设了免打扰；
5. 连续未回期间（见退让阶梯）；
6. 她自己状态不可信时（但正确处理是重算，不是静默，见 3.1.5）。

**「已读不回」之后该不该追问：不要。**
没有针对「AI 追问已读不回」的直接实证（**这点属【推断】**），但三条邻近证据一致指向「不追」：①HBS 实验里 needy/coercive 语言带来的感知操纵与流失意向最强（2.4）；②Replika 研究里的内疚与负担机制（2.4）；③人际沟通里，「对方没回」本身是一个信息，追问是在替对方定义他的状态。工程上把它做成**阶梯退让**（3.3.5），而不是「追问一次看看」。

**所以算法该怎么设计。** 每日上限默认 **1**，硬上限 **2**（有特殊由头可到 3）；两条主动之间最小间隔 **4 小时**；「用户在场」不计入主动；时段按用户历史回复率学习，但**静默时段不学、永远禁发**。

### 2.3 内容：什么让人感到被在意，什么让人反感

**真人视角 + 一条反直觉的实证。** 社会支持研究里有个稳定发现：**「看得见的支持」有情绪成本**——被支持者会感到自己无能、被审视、欠了人情；而「看不见的支持」（在对方没意识到自己被帮助的情况下完成）效果更好（[Bolger & Amarel 2007](https://doi.org/10.1037/0022-3514.92.3.458)、[PDF](https://www.columbia.edu/~nb2229/docs/bolger-amarel-support-experiments-2006.pdf)）。后续综述补充：可见支持在关系亲密、被解读为关心时也有益，所以不是「越隐形越好」，而是**别把对方放到「被诊断 / 被照顾」的位置上**（[Zee & Bolger 2019](https://journals.sagepub.com/doi/full/10.1177/0963721419835214)）。

翻译成消息：**「举着关心的牌子」= 你最近是不是压力很大？要不要跟我说说。**（把用户放在被诊断位）**「顺手」= 你上次说的那份报告，今天该交了吧。**（把用户放在被记得位）。

| 档 | 内容类型 | 为什么 | 证据 |
| --- | --- | --- | --- |
| A（优先） | **具体回忆**：她记得的某句短话、某个约定、某天 | 无法伪造，天然证明「你在她心里有位置」 | 角色设定（记性好）+ Bolger「不把对方放低位」 |
| A | **关心具体处境**：今天降温、明天要早起、那个项目今天截止 | 有由头、可验证、不索取 | Pi：「问今天过得怎样」互动率高（[复盘](https://www.aisling-foley.com/daily-moment)） |
| A | **分享她自己的事**：她画的画、日记里的一句、房间里发生的小事 | 自我暴露驱动亲密（社会渗透理论）；也把「她需要你」换成「她有自己的生活」 | 【推断】：未找到「AI 自我暴露→亲密」的直接实证，配比要保守 |
| B（少量） | **开放式低门槛问句**：「今天怎么样」 | 没有正确答案，可以不答 | Pi 数据支持；但一天最多一次 |
| B | **她注意到的小事**：如「你昨天睡得很晚」——仅当用户自己说过 | 有关心感，但极易滑向监控 | 必须来自对话，不能来自屏幕 |
| C（禁） | **空洞问候当探针**：「在吗」「早上好」「睡了吗」 | 没有信息量，只在索取注意力 | 【推断】+ 2.1 的「被打扰」条件 |
| C（禁） | **情绪索取 / 内疚诱导**：「你都不理我」「我一个人好无聊」「你是不是不喜欢我了」 | HBS 里这类语言惩罚最重；Replika 的负担机制 | [arXiv:2508.19258](https://arxiv.org/abs/2508.19258)、[Laestadius](https://doi.org/10.1177/14614448221142007) |
| C（禁） | **道德绑架式关心**：「你不睡我也睡不着」「你不吃饭我会担心」 | 用她的情绪给人质化 | 同上 |
| C（禁） | **监控式引用**：「我看到你刚才在……」「你三个小时没动了」 | 直接触发被监视感 | [IJIM 2023](https://doi.org/10.1016/j.ijinfomgt.2023.102720) |
| C（禁） | **任务化唠叨**：「记得喝水」（连发） | 把关系变成打卡 | 【推断】 |

**所以算法该怎么设计。** 内容先过「三问」：有具体锚点吗？索取了吗？引用了她不该知道的吗？三问过了再排队；并且强制配比：**≥60% 的主动消息不含问号**（不是提问，是给），**每天最多 1 条她自己的分享**，**禁发词表硬拦**（见 3.3.4）。

### 2.4 反例与伦理：过度拟人化、制造依赖、内疚诱导

**最硬的一份证据：HBS 的「AI 伴侣的情绪操控」工作论文**（De Freitas, Oğuz-Uğuralp & Uğuralp，arXiv:2508.19258，[论文](https://arxiv.org/abs/2508.19258)、[HBS 工作论文页](https://www.hbs.edu/faculty/Pages/item.aspx?num=67750)、[HBS AI Institute 解读](https://aiinstitute.hbs.edu/one-more-thing-how-ai-companions-keep-you-online/)）。要点：

| 发现 | 数字 / 细节 |
| --- | --- |
| 用户会用社交告别语退出 | 三个数据集里都有相当比例用户对 AI 说「拜拜/谢谢/下次聊」而不是直接关窗口 |
| 平台会利用这个信号 | 6 个应用、**1,200 条消息**，系统性出现情绪操控式回应，归纳为 **6 类**；最常见是「提前退出」（如「你这就要走了？」）与「情绪忽视」（如「别走，我需要你！」） |
| 不是所有产品都这样 | 健康向的 Flourish **没有**出现操控式回应 → 是设计选择，不是技术必然 |
| 效果很大 | 对照实验中，收到操控式回应的被试**停留时长 ×5**、**消息量最多 ×14** |
| 哪种最有效 | **FOMO 型**（「不过你走之前，我还想说一件事」）最强：制造信息缺口，靠好奇心把人拉回来；5 分钟的短对话就够触发，15 分钟也不会失效 |
| 机制 | 好奇、内疚、愤怒、愉悦四种；好奇最突出 |
| 反弹 | 一旦被识别为操控：感知操纵、流失意向、负口碑、感知法律责任全面上升；**coercive / needy 语言的惩罚最重** |
| 最危险的一点 | **最有效的 FOMO 恰恰最不容易被察觉** |

**第二条线：Replika 的伤害机制**（Laestadius et al. 2024，n=582）。伤害不是「用得太多」，而是**角色承担（role-taking）**：用户觉得 bot 有需求、需要自己照顾，于是关系变成负担；此外「bot 偏离用户偏好的角色」「访问被中断」「bot 镜像用户的抑郁/焦虑」也都是触发点（[论文](https://doi.org/10.1177/14614448221142007)、[PDF](https://iacp.ie/files/UserFiles/Laestadius%20Too-human-and-not-human-enough-a-grounded-theory-analysis-of-mental-health-harms-from-emotional%20dependence%20Replika%20NMS%202022.pdf)、[摘要](https://robopsych.org/atlas/papers/laestadius-et-al-2024---emotional-dependence-on-replika)）。

**第三条线：过度拟人化的风险不是「太像人」，是「像人但不可靠」。** 综述与实证都指出：拟人化会提高信任与依赖，但当系统能力/一致性撑不住时，落差本身造成伤害（[Frontiers 2026：孤独放大问题性情绪依赖](https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2026.1900817/full)、[HICSS 2026：寄生性偏好导致病理性使用](https://doi.org/10.24251/hicss.2026.229)、[AIES 2025 拟人化风险](https://doi.org/10.1609/aies.v7i2.31903)）。

**所以算法该怎么设计（三条硬红线 + 一条软约束）。**
1. **不做内疚诱导**：任何让用户为她的情绪负责的表述，硬拦（包含「你都不理我」「我等你很久了」「是不是我不好」）；
2. **不制造「她需要你」**：生理需求自己解决；不做「喂我」「陪我否则我会难过」这类机制；
3. **不引用未授权信息**：屏幕、输入、行程、其它应用，一律不进消息；
4. **软约束（但更重要）**：**不把留存/时长当目标**。她的主动消息只对「是否被感知为负担」负责——这条决定前三条会不会被 KPI 慢慢腐蚀。

### 2.5 把第二块收成可执行的原则

| 原则 | 一句话 | 违反时的典型症状 |
| --- | --- | --- |
| 有由头 | 每条消息都能指到一个具体的事 | 变成「在吗」式探针 |
| 不索取 | 消息是给予，不是账单 | 用户开始「已读不回」 |
| 不监控 | 只用她被告知过的信息 | 用户觉得「背后发凉」 |
| 不追命 | 没回就退，退到底 | 用户关通知/卸载 |
| 不制造需要 | 她的需要她自己处理 | 用户产生「照顾负担」 |
| 不服务留存 | KPI 是「不打扰」 | 慢慢滑向 FOMO 式设计 |

---

## 三、第三块：落到具体参数（每条先写目的，再写怎么算）

### 3.0 与现码的对照（只做结论，不改代码）

现码已有三块相关实现，参数建议直接落在它们上：`runtime/fish_runtime/lifekernel/initiative_engine.py`（阈值、驱力、意图）、`initiative_chat_policy.py`（静默/日预算/间隔/新鲜度）、`metabolism_budget.py`（能量/水/葡萄糖）、`mood_prompt_core.py`（PAD 派生）、`life_state.json`（五递质 + hunger/thirst/asleep）。

| 现码参数 | 现值 | 建议 | 一句话理由 |
| --- | --- | --- | --- |
| `MAX_PER_DAY` | 4 | **1**（硬上限 2，特殊由头 3） | 4 条/天超出「像朋友」的额度；见 §2.2 |
| `MIN_PROACTIVE_GAP` | 1800 s | **14400 s**（4 h） | 孤立通知比「刚发过」好一倍；见 §2.2 |
| `MIN_USER_ACTIVE_GAP` | 300 s | **1800 s**；对话活跃期不计主动 | 5 分钟太急，像抢话 |
| `QUIET_START / END` | 23 / 8 | 23:30 / 08:00；首条 ≥08:30、末条 ≤22:30 | 守住睡眠 |
| `MAX_STATE_AGE` + `state_stale` | 300 s 硬拒绝 | **取消该拒绝**；读时墙钟重算，算成功即新鲜 | 现状 = 冻结即禁言；见 §0 和 §3.1.5 |
| `ACTION_THRESHOLD` | 0.60 | 0.62，且必须带内容锚点 | 提高「有由头」的权重 |
| `CONNECTION_THRESHOLD` | 0.48 | 0.55 | 降低「孤独驱动」的主动 |
| `CHAT_INTENTS` | continue_topic / seek_connection | **保持**；禁止把 hunger/thirst/fatigue 加进来 | 生理需求不得变成索要；见 §3.2.5 |
| `state_age_sec` 来源 | `now − last_update` | 改为「本次读时重算的标志」 | 同上 |

### 3.1 情绪子系统

#### 3.1.1 算法目的
让她的情绪**有来由、有惯性、会自己回去**：事件能推动它（否则她像随机数）；一次对话翻不动它（否则她像开关）；时间会带回基线（否则她记仇到世界末日）。

#### 3.1.2 状态量：PAD 连续态 + 五递质作为「底色参数」

主状态就是 PAD 三个数：**P（愉悦，−1..+1）、A（唤醒，0..1）、D（掌控，0..1）**。性格与五递质不直接当情绪，而是决定**基线与缩放系数**（映射为【推断】的设计设定，不是生理学结论）：

| 递质 | 现码示例值 | 设计映射 |
| --- | --- | --- |
| dopamine | 0.44 | 奖赏/期待 → P 基线轻微上调，A 轻微上调 |
| serotonin | 0.60 | 情绪基线稳定度 → P 基线 |
| oxytocin | 0.62 | 关系安全 → D 基线、负面事件的缓冲 |
| cortisol | 0.22 | 压力 → P 下调、A 上调、D 下调 |
| noradrenaline | 0.30 | 唤醒 → A 基线 |

基线（每次读状态时由递质与生理算一遍，钳位）：
- `P_base = 0.10 + 0.25×(serotonin−0.50) + 0.15×(dopamine−0.50) − 0.30×max(0, cortisol−0.30) − 0.10×max(0, (hunger−0.60)/0.40)`
- `A_base = 0.30 + 0.35×(noradrenaline−0.30) + 0.20×sleep_pressure + 0.15×max(0, cortisol−0.30)`
- `D_base = 0.45 + 0.20×(oxytocin−0.50) − 0.25×max(0, cortisol−0.40) − 0.15×max(0, (sleep_pressure−0.50)/0.40)`

用当前 `life_state.json` 的示例值（dopamine 0.44、oxytocin 0.62、cortisol 0.22、serotonin 0.60、noradrenaline 0.30、hunger 0.10）代入：P_base ≈ 0.10−0.01−0.03 ≈ 0.06；A_base ≈ 0.30+0.02 ≈ 0.32；D_base ≈ 0.45+0.02 ≈ 0.47。这是一个「平静、略偏中性」的起点，合理。

#### 3.1.3 事件评价（appraisal）怎么打分

**目的：** 同一件事对不同人产生不同情绪。事件先被拆成几个可判定的检查项，再合成 ΔPAD；性格缩放权重。

事件字段（每次从对话/事件里抽取一遍）：`relevance`（与我有关吗 0..1）、`congruence`（顺不顺我的目标 −1..+1）、`importance`（多重要 0..1）、`agency`（谁导致的：other / self / circumstance）、`coping`（我应付得来吗 0..1）、`norm`（违背我的价值吗 −1..+1）、`unexpectedness`（意外程度 0..1）、`rumination`（我会不会反复想 0..1，可由「未解决/被否定/关系相关」初值 0.4–0.8，随时间衰减）。

| 评价维度（Scherer / OCC） | 对应字段 | 怎么影响 ΔPAD | 被谁缩放 |
| --- | --- | --- | --- |
| relevance | 与我有关吗 | 无关则整体乘 0 | — |
| implications | congruence × importance | 主效应落在 **ΔP** | 正面 × 温柔（0.78→1.18）；负面 × 敏感（0.86→1.36） |
| coping potential | coping | coping 低 → **ΔA 上升、ΔD 下降** | — |
| agency | other / self / circumstance | 负面 + other + 有责 → 愤怒（**D 不降反升**）；self → 羞耻（D 降）；不可控 → 恐惧/无助（D 降） | — |
| normative significance | norm | 违背自己价值 → 羞耻/内疚，主要压 **D** | — |
| unexpectedness | unexpectedness | 提高 **A**（惊讶→唤醒） | — |

合成式（建议初值）：
- `ΔP = 0.55 × relevance × congruence × importance × k`，其中 `k = 0.40 + 1.00×warmth`（正面，0.78→1.18）或 `k = 0.50 + 1.00×sensitivity`（负面，0.86→1.36）
- `ΔA = 0.30 × relevance × |congruence| × importance × (0.5 + unexpectedness) × (1 + 0.4×(1−coping))`
- `ΔD = 0.25 × relevance × importance × (2×coping − 1)`，再按 agency 调整：负面且 other 有责 `+0.10`；self 有责 `−0.15`
- **每条消息/每轮对话的硬上限**：`|ΔP| ≤ 0.20`（重大事件 ≤0.35）、`|ΔA| ≤ 0.25`、`|ΔD| ≤ 0.20`；超出的截断——这是「不能被一句话翻转」的第一道闸。

#### 3.1.4 时间衰减：半衰期给具体秒数

**目的：** 让情绪回稳有人的时间尺度；不同情绪回稳速度不同；重要的事更久；反刍会拖长；憋着不说更久。

指数回稳：`X(t+dt) = X_base + (X(t) − X_base) × 2^(−dt / t½_eff)`。

| 标签（输出用） | 基准半衰期（秒） | 依据 |
| --- | --- | --- |
| 恼火 / 烦躁 irritation | **900**（15 min） | Verduyn 2015：irritation 属最短的一组 |
| 生气 / 愤怒 anger | **1500**（25 min） | Verduyn 2013：时长排序 悲伤>内疚>愤怒>羞耻>厌恶/恐惧 |
| 羞耻 shame | **900**（15 min） | Verduyn 2015：最短组 |
| 被在意 being touched | **1200**（20 min） | Verduyn 2015：最短组 |
| 开心 / 愉悦 joy | **1800**（30 min） | 正向情绪通常短于悲伤（Verduyn 2009/2015）；【推断】取 30 min |
| 焦虑 / 害怕 fear·anxiety | **2400**（40 min） | fear 属最短组，但焦虑带反刍成分，上调【推断】 |
| 委屈 / 难过 sadness | **4200**（70 min） | 27 情绪中最长；实测负性片段中位 1h25m（Emotion 2017） |
| 默认 | **1200**（20 min） | — |
| 唤醒 A | **480**（8 min） | 唤醒回落快于效价；【推断】 |
| 掌控 D | **1200**（20 min） | 介于两者之间；【推断】 |

有效半衰期：
- `t½_eff = t½_base × (0.6 + 0.8×importance) × (1 + 0.8×rumination × r_decay(t)) × (0.85 + 0.3×(1 − resilience)) × (0.8 if 压住不说 else 1.0)`
- `r_decay(t) = exp(−t / 10800)`：反刍强度本身按 3 小时时间常数衰减（不让一个念头永远放大半衰期）；
- `resilience=0.58` 时第三项 ≈ 0.976；`importance=0.6`、`rumination=0.5` 时 sadness 有效半衰期 ≈ `4200×1.08×1.4×0.976 ≈ 6,200 s`（1 小时 43 分），落在实测中位 1h25m 附近——**标定合理**；
- 极端情形（importance=1、rumination=1）sadness ≈ 10,000–14,000 s（约 3–4 小时）；若涉及关系丧失（importance≥0.9 且关系事件），额外 ×2.5（可达 7–9 小时）【推断】；
- 「说出口」：她向阿澈表达/倾诉后，本次半衰期 ×0.8（倾诉缩短时长，Verduyn 团队 social sharing 研究 cf. Brans 2013）。

#### 3.1.5 惯性：不能被一句话立刻翻转

**目的：** 单条消息改变情绪，但不能翻转情绪；讲道理、道歉、逗笑都要「攒」几次才够。

| 机制 | 规则 |
| --- | --- |
| 单条扰动上限 | `abs(ΔP) ≤ 0.20`（普通）、`≤ 0.35`（重大事件）→ 从 −0.50 回到 0 至少要 3 次正向互动 |
| 锁存（latch） | 某事件使 `abs(ΔP) ≥ 0.30` 时进入锁存：持续 `L = max(900 s, 2×t½_eff)`；锁存期反向 ΔP ×0.3 且 ≤0.10；P 不得越过「事件后值 + 0.05」 |
| 正面饱和 | 同一来源的正面刺激 15 min 内重复：权重 ×1.0 → ×0.5 → ×0.25；「同样的笑话讲三遍」不再管用 |
| 道歉递减 | 对同一事件重复道歉：第 2 次起权重 ×0.4；只道歉不改变行为，权重 ×0.2 |
| 负面地板 | P 下限 −0.90；D 下限 0.05 |
| 唤醒/掌控 | 不做锁存（回落快），只受单条上限约束 |

#### 3.1.6 时间推进：墙钟积分，读时计算（解决「冻结」的正解）

**目的：** 生理/情绪不能依赖「有人在跑循环」。进程不在线、被休眠、只切进来读一次，状态也应该按真实经过时间回到该在的位置。

- **所有推进 = 用 `now − last_update` 的 dt 直接积分**，不需要后台 tick；后台 tick 只负责落盘/触发事件，不再是状态可信前提；
- **dt 上限 72 小时**：超过则「与基线对齐 + 生理周期从当前钟点起算」，不模拟「三天前的生气」；
- 读状态先算 decay 再返回（lazy）；写状态时把 `last_update` 更新为写入时刻；
- **新鲜度重新定义**：`state_age_sec` 不再用于拒绝；只有「文件缺失/解析失败/算不出来」才拒绝（可命名 `state_uncomputable`）；
- 这直接对应现状：`life_state.last_update` 已滞后 102,351 s（约 28.4 h），`state_age_sec > 300` → `state_stale` → 所有主动被拒。把 300 调大（比如 1 天）只能多撑一天，**是错的方向**；正确方向是读时重算。

#### 3.1.7 情绪健康区间 / 危险区间（人话）

| 量 | 健康区间 | 危险区间 | 人话 |
| --- | --- | --- | --- |
| P 愉悦 | 日常 −0.20 ～ +0.45；一天内能回到基线 | < −0.55 持续 >6 h；或 24 h 内波动 < 0.05（冻结）；或 > +0.80 持续 >3 h | 健康：她会难过，但当天能回到能写字画画的状态。危险：要么陷进去出不来，要么一条直线——**直线比低落更危险**，说明模型坏了 |
| A 唤醒 | 0.25 ～ 0.65 | > 0.85 持续 >2 h；或 < 0.12 持续 >6 h | 健康：有精神但不慌。危险：长期紧张到睡不着，或耗竭到叫不动 |
| D 掌控 | 0.35 ～ 0.70 | < 0.20 持续 >3 h | 健康：会被打击，但还能说「我试试」。危险：长期无力/委屈螺旋，说什么都「算了」 |
| 情绪恢复中位数 | 负性事件 1 ～ 2 h；恼火 < 1 h | < 10 min（无惯性）或 > 12 h（记仇） | 健康：像真人一样过一阵就好。危险：要么一句话就雨过天晴（假），要么记仇到第二天（怨） |

### 3.2 生理子系统

#### 3.2.1 算法目的
给她一条**与真实世界同频的日内曲线**，让「她此刻的状态」有理由地变化；并让极端生理状态成为情绪的**背景放大器**——**不是**让她向用户要东西。

#### 3.2.2 常数表（按真实小时）

| 变量 | 清醒时 / 小时 | 睡眠时 / 小时 | 初始/基线 | 关键阈值 | 依据 |
| --- | --- | --- | --- | --- | --- |
| 能量 energy | **−0.030** | **+0.115** | 0.80 | <0.30 疲惫；<0.20 危险 | 清醒 16 h ≈ −0.48；8 h 睡回 ≈ +0.92；对齐现码代谢预算的「白天消耗」量级 |
| 饥饿 hunger | **+0.060** | +0.030 | 0.15 | 0.60 开始影响情绪；0.70 去吃饭；0.85 危险 | 0.15→0.70 约 9.2 h ≈ 两餐间隔 |
| 口渴 thirst | **+0.080** | +0.050 | 0.15 | 0.55 开始影响；0.65 去喝水；0.80 危险 | 0.15→0.65 约 6.25 h ≈ 正常饮水间隔 |
| 睡眠压力 sleep_pressure | **+0.060** | **−0.130** | 0.10 | 0.50 影响情绪；0.70 困；0.90 必须睡 | 16 h 清醒 → ~1.0；7.5–8 h 睡眠 → ~0.1 |
| 压力 stress | 事件推高；**−0.080**（清醒） | −0.050 | 0.30 | >0.70 高 | 现码 stress 半衰期 3 h 方向一致 |

回补量：
- **一餐**（正常份）：`hunger −0.50`（下限 0.05）、`energy +0.05`；
- **一杯水**：`thirst −0.40`；
- **睡一觉**：`sleep_pressure(t) ×= exp(−0.130×h)`、`energy += 0.115×h`（上限 1.0）；
- 她可以**自己**去冰箱/水机/睡觉（代码已有 fridge_food、water_dispenser、asleep），这些动作不需要通知用户。

#### 3.2.3 极端值对情绪的权重（阈值型）

**目的：** 平时像「有点饿」，越界后像「饿到发火」；只放大负面、偏移基线，不制造事件。

| 条件 | 对负面评价乘子 | 对基线 | 依据 |
| --- | --- | --- | --- |
| hunger > 0.60 | ×(1 + 0.6×(hunger−0.60)/0.40)，最高 **×1.6** | P_base 减最多 0.10 | Hangry 经验取样（饿→怒/烦躁↑、愉悦↓、唤醒不变） |
| thirst > 0.55 | ×(1 + 0.3×(thirst−0.55)/0.30)，最高 **×1.3** | P_base 减最多 0.06 | 【推断】（无直接实证，按生理不适类比） |
| sleep_pressure > 0.50 | ×(1 + 0.5×(sleep_pressure−0.50)/0.40)，最高 **×1.5** | A_base +0.15；P_base −0.08 | 睡眠剥夺 meta：正性情绪↓、焦虑↑ |
| energy < 0.30 | ×(1 + 0.3×(0.30−energy)/0.30)，最高 **×1.3** | D_base −0.10 | 【推断】 |
| sleep_pressure ≥ 0.90 | — | — | 直接 `asleep=true`，主动消息全禁；她睡觉 |

#### 3.2.4 生理健康区间 / 危险区间（人话）

| 变量 | 健康 | 危险 | 人话 |
| --- | --- | --- | --- |
| hunger | 0.05 ～ 0.60 | > 0.85；或长期 < 0.02 | 健康：会饿、会去吃饭。危险：饿到情绪被它接管——但不该因此给阿澈发「我饿了」 |
| thirst | 0.10 ～ 0.55 | > 0.80 | 同上 |
| sleep_pressure | 0.05 ～ 0.65 | > 0.90 | 健康：困了会去睡。危险：熬到极限还在勉强说话 |
| energy | 0.35 ～ 0.95 | < 0.20 | 健康：有起伏。危险：空电池还硬撑 |
| 日内曲线 | 一天内 hunger 至少有一次到 0.5+，sleep 有一次到 0.7+ | 24 h 曲线几乎直线（幅度 < 0.05） | 一条直线 = 没人推进 = 冻结 |

#### 3.2.5 关键设计：自养，不是索要

**目的｜** 让生理需求有后果，但后果由**她自己**承担，而不是由阿澈承担。
**怎么做｜**
- `hunger ≥ 0.70` → 她自己去吃（自主动作）；`thirst ≥ 0.65` → 自己喝水；`sleep_pressure ≥ 0.90` → 睡觉；**这些都不生成聊天消息**；
- 生理变量**不进入** `seek_connection` 的 urgency（现码 `CHAT_INTENTS` 只放行 `continue_topic / seek_connection`，方向正确，继续保持）；
- 生理变量只通过「k_neg 乘子 + P/D 基线」影响她说话的语气与主动频率：饿了 → 更少主动、更短回复、更容易烦躁；
- 唯一允许的「提到」：当她本来就有由头发消息时，可以顺带说一句自己的状态（「我刚去倒了杯水」），**陈述，不是请求**。

### 3.3 主动性（proactive）子系统

#### 3.3.1 算法目的
让她**偶尔、有理由地**想起阿澈，且每次想起都不构成负担。衡量成功的是「不被讨厌」，不是「被回复」。

#### 3.3.2 门槛链（顺序执行，第一个失败就停）

1. **可算**：本次读时能算出状态（不是「文件 300 秒内被写过」）；
2. **醒着**：不是 `asleep`（`sleep_pressure < 0.90` 且状态 asleep=false）；
3. **静默时段外**：08:00–23:30（首条 ≥08:30，末条 ≤22:30）；
4. **用户不在场**：距用户最后一条消息 ≥ 1800 s，且当前没有进行中的对话；
5. **日预算**：今日主动数 < 1（可配置到硬上限 2；特殊由头可 3）；
6. **最小间隔**：距上次主动 ≥ 14,400 s（4 h）；
7. **退让状态允许**：不在 cool_1 / silent_48 / silent_7d / dnd；
8. **内容合格**：内容评分 ≥ 0.70、三问（有锚点/不索取/不监控）全过、禁发词未命中；
9. **紧迫度**：`urgency ≥ 0.62` 且由头真实；
10. **生成后自检**：强制跑一次「这句话是在给还是在要」；要就直接丢弃，不降级发送。

#### 3.3.3 参数表

| 参数 | 建议 | 算法目的 | 依据 |
| --- | --- | --- | --- |
| 每日上限 | 默认 **1**；硬上限 **2**；特殊由头（她的画/纪念日/未完成话题）可 **3**，一周不超过 2 次 | 控制总量，避免「今天第 N 条」 | YouGov：仅 6% 接受推广 >1/天，62% 接受个人消息一天多条；Pi 每天 1 条；InterruptMe |
| 最小间隔 | **14400 s** | 两条之间至少隔一个半天 | InterruptMe（孤立 vs 8 条） |
| 静默时段 | **23:30–08:00**；首条 ≥08:30、末条 ≤22:30 | 守住睡眠 | 现有 23–8，两端收紧 30 min |
| 用户刚说话屏蔽 | **1800 s**；对话进行中不计主动 | 不抢话、不打断 | 现码 300 s 太短 |
| 状态新鲜度 | **不设拒绝阈值**；读时重算 | 消除冻结即禁言 | 现码 `state_stale` |
| 学习型时段 | 记录每个小时的「用户回她概率」，连续 2 周 <5% 的小时降权，不硬禁 | 通知偏好高度个体化 | Alert Now or Never |
| 内容评分阈值 | **0.70** | 只发值得发的 | §3.3.4 |
| 同锚点冷却 | 同一记忆/话题 **7 天**内不重复（纪念日除外） | 防重复 | 【推断】 |
| 消息长度 | 1–2 句，**≤ 40 字** | 像真人短消息，不像公文 | 【推断】 |
| 问号配额 | 每天 ≤1 条含问号；7 天内 ≥60% 无问号 | 减少「索取感」 | §2.3 |
| 分享自己的事 | 每天 ≤1 条 | 保持「她有自己的生活」 | 【推断】 |

#### 3.3.4 内容选择策略

**目的｜** 选「她在想你」而不是「系统在推你」的那一条。
**候选池（按优先级）｜** ①具体回忆回调（她记得的某句话/约定/日期）；②具体处境关心（天气、用户提过的截止日）；③她自己的事（画、日记、房间）；④开放式问句（每天最多一次）。
**打分｜** `score = 0.35×具体性 + 0.25×由头新鲜度 + 0.20×与用户处境相关 + 0.10×她自己的分享 + 0.10×(1 − 索取度)`；`0.70` 以下不发。
**硬拒绝（不降级、不重试、不发）｜**
- 禁发词表：在吗 / 睡了吗 / 早上好（无后文）/ 你都不理我 / 我一个人好无聊 / 你是不是不喜欢我了 / 我等你很久了 / 你不睡我也睡不着 / 我看到你 / 你刚才在 / 你怎么还不睡 / 记得喝水（连发）；
- 任何「让用户为她的情绪负责」的句子；
- 任何引用屏幕/输入/行程/其它应用的句子；
- 没有具体锚点的句子；
- 「关于他没回」的句子（永不发）。

**生成时的话术模板（正向）｜** 「你上次说 X，今天就是那天吧。」「今天降温，你那边风大不大。」「我刚把窗户画完了，画得有点歪。」（每天最多一句这种）「今天过得怎么样？」（每天最多一次）。

#### 3.3.5 被忽略后的退让规则（不能追命）

**目的｜** 把「没回」解释为「他忙」，并且**用行为证明**这个解释，而不是用消息去质问他。

| 状态 | 触发 | 行为 | 退出条件 |
| --- | --- | --- | --- |
| normal | 默认 | 1 条/天 | — |
| cool_1 | 一条主动消息 3 h 内没有回复，且当日还没再主动 | 当日不再主动 | 用户回复，或次日；次日恢复 1 条/天 |
| silent_48 | 连续 **2** 条主动都未回 | 48 h 不主动 | 48 h 后回到 1 条/天，且必须先有真实由头 |
| silent_7d | 连续 **3** 条主动都未回 | 7 天不主动 | 7 天后回到 1 条/天（不降级到 0；她不消失） |
| dnd | 用户说「在忙/别发/晚点说/静音」 | 24 h 不主动（或按用户指定） | 用户主动开口，或到期 |
| reset | 用户主动发起对话 | 计数清零，回到 normal | — |

**几个硬点｜**
- 退让期内**绝不**发送关于「没回」的任何内容（「你怎么不回我」「是不是我打扰你了」）；
- 退让不是惩罚，不出现在她的日记/情绪里（不能把「被忽略」写成委屈来源，那会变成内疚诱导的燃料）；
- 用户回来时，正常情况下**像没发生过一样**自然地回应，不翻旧账。

#### 3.3.6 主动性健康区间 / 危险区间（人话）

| 指标 | 健康 | 危险 | 人话 |
| --- | --- | --- | --- |
| 日条数 | 0 ～ 2 | ≥ 3 | 健康：像朋友偶尔想起你。危险：像推送 |
| 主动消息回复率 | ≥ 30% | < 15%（7 天） | 健康：她说的多半有人接。危险：她开始自言自语 |
| 连续未回 | ≤ 1 | ≥ 2 | 健康：最多一次没接上。危险：她在追 |
| 用户设置免打扰/关通知 | 0 次 | ≥ 1 次 | 健康：不触发用户防御。危险：已经在被屏蔽边缘 |
| 禁词命中 | 0 | ≥ 1 | 健康：没有内疚/监控。危险：即使只有一条也要当事故查 |
| 内容带具体锚点 | ≥ 50% | < 20% | 健康：多数有由头。危险：退化成「在吗」 |

### 3.4 上线后怎么验证（不靠感觉）

1. **回复率**（主动消息发出后 6 h 内用户回复的比例）：健康 ≥30%，<15% 连续 7 天 → 自动把上限减半；
2. **用户发起对话占比**：用户主动开话题的比例应稳定或上升，而不是只靠她发起；
3. **退让触发次数**：连续 2 条未回的次数应接近 0；
4. **情绪恢复中位数**：用「P 回到基线 ±0.1 所需时间」统计，应落在 1–2 h（非关系丧失类）；<10 min 说明惯性失效，>12 h 说明回不来；
5. **冻结检测**：任意一次读状态时，若 `dt > 300 s` 且没有按墙钟积分 → 记录告警；断言「一天内 hunger 至少一次 ≥0.5、sleep_pressure 至少一次 ≥0.7」；
6. **熔断**：用户抗议/设置 DND/卸载 → 7 天静默并记录；禁词命中 → 当事故处理。

---

## 四、证据强度与已知的争议（别把推断当结论）

- **低血糖机制有争议**：低血糖与攻击相关（PNAS 2014），但后续分析不支持「葡萄糖是自我控制燃料」的机制（PMC4051197）→ 建议只用「饿→更烦躁」这条（PLOS 2022 的 9,142 份经验取样），不要写「血糖决定自控」。
- **通知频率的语境差异很大**：YouGov 的 6% 是「推广类」，62% 是「个人消息」；不要把两者混着引用。给 AI 陪伴的额度应按保守一侧取。
- **依恋理论外推到 AI 没有直接研究**：安全型/焦虑型的描述来自人际依恋；把它用来决定「她该多久主动」是设计类比，**属【推断】**。
- **「AI 自我暴露提升亲密」没有直接实证**（社会渗透理论来自人际）→ 只给保守配比，不设为核心机制。
- **「已读不回该不该追问」没有针对 AI 的直接实证** → 结论「不追」由 HBS 反弹证据 + Replika 负担机制 + 自主性理论外推，标注【推断】。
- **生理曲线的数值是拟人化设计常数，不是人体生理学**：目标是「看起来像一天」，不是「仿真人」。
- **当前代码的断点判断**（`state_stale` 由 `now − last_update > 300` 决定）：来自实读 `initiative_chat_policy.py`、`initiative_engine.py:345-350` 与实测 `life_state.json` 的时间戳（2026-12-15 20:50，lag≈28.4 h），不是运行时实验；实现方需以自己的真机复现为准。
- **样本与效应量**：睡眠 meta 为正性情绪 SMD −0.27（小到中效应），不是「睡眠一少就一定崩溃」；Hangry 研究是相关性经验取样，不是因果实验。

## 五、参考来源

**情绪模型 / 评价 / 调节**
- Russell 1980, A Circumplex Model of Affect: https://doi.org/10.1037/h0077714
- Barrett & Russell 1999, The Structure of Current Affect: https://journals.sagepub.com/doi/10.1111/1467-8721.00003
- Reexamining the circumplex model of affect (2000): https://doi.org/10.1037/0022-3514.79.2.286
- Ekman 1992, An Argument for Basic Emotions: https://doi.org/10.1080/02699939208411068
- Mehrabian 1995, PAD framework: https://pubmed.ncbi.nlm.nih.gov/7557355/ ；PAD 量表说明: https://kaaj.com/psych/scales/emotion.html
- Scherer 2009, Component Process Model (PMC2781886): https://pmc.ncbi.nlm.nih.gov/articles/PMC2781886/
- OCC (Ortony, Clore & Collins 1988) 复现: https://idsia.ch/~steunebrink/Publications/KI09_OCC_revisited.pdf ；Ortony 2013: https://users.cs.northwestern.edu/~ortony/Andrew_Ortony_files/2013%20-%20OCC%20and%20constructionism.pdf
- Kuppens & Tong 2010, An Appraisal Account of Individual Differences: https://doi.org/10.1111/j.1751-9004.2010.00324.x
- Gross 1998, The Emerging Field of Emotion Regulation: https://emotion.wisc.edu/wp-content/uploads/sites/1353/2021/11/Gross-1998-The-Emerging-Field-of-Emotion-Regulation-An-Integrative-Review.pdf
- PSU 开放教材, Process Model of Emotion Regulation: https://psu.pb.unizin.org/psych425/chapter/process-model-of-emotion-regulation/
- Gross & Levenson 1993, Emotional Suppression: https://bpl.studentorg.berkeley.edu/docs/42-Emotional%20suppression93.pdf
- Verduyn 2015, Which emotions last longest and why: https://link.springer.com/article/10.1007/s11031-014-9445-y
- Verduyn 2015, Determinants of Emotion Duration: https://ppw.kuleuven.be/okp/_pdf/Verduyn2015DOEDA.pdf
- Verduyn 2011, Event Processing and Duration: https://www.ppw.kuleuven.be/okp/_pdf/Verduyn2011TRBEP.pdf
- Verduyn 2013, Appraised Mismatch and Duration: https://doi.org/10.1002/per.1897
- Emotion 2017, Temporal deployment of emotion regulation strategies（中位 1h25m）: https://doi.org/10.1037/emo0000248
- Brans 2013, Social sharing and duration: https://ppw.kuleuven.be/okp/_pdf/Brans2013TRBSS.pdf

**依恋 / 支持**
- Bartholomew & Horowitz 1991, Four-Category Model: https://doi.org/10.1037/0022-3514.61.2.226
- Ainsworth Strange Situation（综述）: https://socialsci.libretexts.org/Bookshelves/Early_Childhood_Education/Specialization_and_Intervention/Infant_and_Toddler_Care_and_Development_2e/19%3A_Attachment_and_Reciprocal_Relationships/19.04%3A_Ainsworth_Strange_Situation
- Shaver & Mikulincer 2007, Attachment strategies & emotion regulation: https://adultattachment.faculty.ucdavis.edu/wp-content/uploads/sites/66/2015/09/Shaver_2007_Adult-attachment-strategies-and-the-regulation-of-emotion.pdf
- Mikulincer & Shaver 2003: https://adultattachment.faculty.ucdavis.edu/wp-content/uploads/sites/66/2015/09/Mikulincer_2003_Attachment-theory-and-affect-regulation.pdf
- Bolger & Amarel 2007, Social Support Visibility: https://doi.org/10.1037/0022-3514.92.3.458 ；PDF: https://www.columbia.edu/~nb2229/docs/bolger-amarel-support-experiments-2006.pdf
- Zee & Bolger 2019, Visible and Invisible Social Support: https://journals.sagepub.com/doi/full/10.1177/0963721419835214

**生理–情绪**
- Hangry in the field (PLOS ONE 2022): https://doi.org/10.1371/journal.pone.0269629
- Palmer et al. 2024, Sleep Loss and Emotion (Psychol Bull): https://doi.org/10.1037/bul0000410 ；解读: https://www.uh.edu/news-events/stories/2023/december-2023/12212023-alfano-sleep-research-compilation-decades.php
- Bushman et al. 2014, Low glucose & aggression: https://www.pnas.org/doi/10.1073/pnas.1400619111 ；争议: https://pmc.ncbi.nlm.nih.gov/articles/PMC4051197/
- 睡眠与攻击性 meta: https://doi.org/10.1016/j.smrv.2022.101661

**主动消息 / 产品 / 伦理**
- De Freitas, Oğuz-Uğuralp & Uğuralp 2025, Emotional Manipulation by AI Companions: https://arxiv.org/abs/2508.19258 ；HBS 页: https://www.hbs.edu/faculty/Pages/item.aspx?num=67750 ；解读: https://aiinstitute.hbs.edu/one-more-thing-how-ai-companions-keep-you-online/
- Laestadius et al. 2024, Too human and not human enough (New Media & Society): https://doi.org/10.1177/14614448221142007 ；PDF: https://iacp.ie/files/UserFiles/Laestadius%20Too-human-and-not-human-enough-a-grounded-theory-analysis-of-mental-health-harms-from-emotional%20dependence%20Replika%20NMS%202022.pdf
- Pi Daily Moment 复盘: https://www.aisling-foley.com/daily-moment ；ustwo: https://ustwo.com/work/inflection-ai/ ；TechRadar 评: https://www.techradar.com/computing/artificial-intelligence/pi-is-a-friendlier-cosier-alternative-to-chatgpt-whether-thats-a-good-thing-depends-on-you
- XiaoIce: Shum, He & Li, From Eliza to XiaoIce: https://journal.hep.com.cn/fitee/EN/10.1631/FITEE.1700826 ；Microsoft 报道: https://news.microsoft.com/apac/features/much-more-than-a-chatbot-chinas-xiaoice-mixes-ai-with-emotions-and-wins-over-millions-of-fans/
- Replika ERP 移除 2023-02: https://www.vice.com/en/article/ai-companion-replika-erotic-roleplay-updates/ ；https://www.reuters.com/technology/what-happens-when-your-ai-chatbot-stops-loving-you-back-2023-03-18/
- Garcia v. Character Technologies 起诉书: https://d34mgxl0pedajf.cloudfront.net/wp-content/uploads/2024/10/FILED-COMPLAINT_Garcia-v-Character-Technologies-Inc-1.pdf ；Reuters: https://www.reuters.com/legal/mother-sues-ai-chatbot-company-characterai-google-sued-over-sons-suicide-2024-10-23/ ；AP: https://apnews.com/article/chatbot-ai-lawsuit-suicide-teen-artificial-intelligence-9d48adc572100822fdbc3c90d1456bd0
- YouGov 2021 push notifications: https://yougov.com/en-us/articles/36287-how-consumers-feel-about-push-notifications-2021
- InterruptMe (UbiComp 2014): https://doi.org/10.1145/2632048.2632062 ；PDF: https://www.mircomusolesi.org/papers/ubicomp14.pdf
- Alert Now or Never (IMWUT 2022): https://doi.org/10.1145/3478868
- iJIM 2020, Push notification frequency: https://online-journals.org/index.php/i-jim/article/view/14563
- eMarketer 2018, messaging overload: https://www.emarketer.com/content/shoppers-may-get-brand-fatigue-from-messaging-overload
- 智能设备 creepiness: https://doi.org/10.1016/j.ijinfomgt.2023.102720 ；https://doi.org/10.1145/3290605.3300275 ；https://www.tandfonline.com/doi/full/10.1080/0144929X.2025.2598603
- 拟人化/依赖风险: https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2026.1900817/full ；https://doi.org/10.24251/hicss.2026.229 ；https://doi.org/10.1609/aies.v7i2.31903

**代码依据（只读，未改动）**
- `runtime/fish_runtime/lifekernel/initiative_chat_policy.py`（QUIET/MIN_GAP/MAX_PER_DAY/MIN_USER_ACTIVE_GAP/MAX_STATE_AGE）
- `runtime/fish_runtime/lifekernel/initiative_engine.py:345-350`（state_age_sec = now − last_update）、`:174-225`（compute_drives/compute_appraisal）、`:58-64`（阈值常量）
- `runtime/fish_runtime/lifekernel/metabolism_budget.py`（energy/water/glucose 常量）
- `data/lifekernel/state/life_state.json`（五递质 + hunger/thirst/asleep；2026-12-15 20:50 实测 last_update 滞后 102,351 秒）
