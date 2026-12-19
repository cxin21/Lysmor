# 外部项目对照调研 · 01 · 视角：AI 人格 / 虚拟角色系统
> **文档状态：research（调研，非当前规范/非必做需求）** · 主题归口见 [DESIGN-INDEX.md](../../DESIGN-INDEX.md)

- 调研编号：01
- 视角名：persona
- 调研日期：2026-12-17
- 目标项目：Lysmor（本地优先 AI 伴侣；DSH 宿主 + lysmor-companion 插件 + Python 鱼脑）
- 本视角关注：角色卡/世界书生态、人格与信念的可编辑与审计、情绪与表情驱动、角色一致性评测、多角色多关系建模、角色主动性与自我叙事

## 取证口径（先读这段，再读结论）

本轮所有仓库证据都通过 `gh api` 的 GitHub Contents API 直接取仓库默认分支的文件原文（`Accept: application/vnd.github.raw`），不是网页摘要、不是二手文章。每条证据后面标注取证方式：

- **【源码】**＝我读了该文件的原始内容（可复现：`gh api -H "Accept: application/vnd.github.raw" repos/<owner>/<repo>/contents/<path>`）。行号是原文行号。
- **【源码-文档】**＝该仓库的核心资产本身就是文档/技能说明（如 persona-loop），我读的是它的原始 Markdown 全文，不是 README 摘录。
- 直连 `raw.githubusercontent.com` 与 `git clone` 在本机被网络阻断（ECONNRESET / 443 超时），因此改走 Contents API；这带来一个限制：**我读的是默认分支当前快照，不读历史提交**，所以任何“某特性是哪版引入的”我一律不写。

已覆盖清单（SillyTavern、character-card-spec-v3、moeru-ai/airi、Open-LLM-VTuber、letta、ChatDollKit、graphiti、MemoryOS、mem0、pipecat、livekit agents、moshi、open-webui、vscode、temporal、transactional outbox、LongMemEval、CharacterEval/InCharacter）本轮**一个都没用作主项目**。下面 6 个仓库全部不在清单内。

| # | 仓库 | star | 默认分支 | 最后 push | 许可 | 我读到的深度 |
|---|---|---|---|---|---|---|
| 1 | joonspk-research/generative_agents | 22490 | main | 2024-08-05 | Apache-2.0 | 源码（retrieve/reflect/scratch） |
| 2 | a16z-infra/ai-town | 10930 | main | 2026-12-08 | MIT | 源码（memory/agentDescription） |
| 3 | pixiv/three-vrm | 2365 | dev | 2026-12-15 | MIT | 源码（Expression 四个文件） |
| 4 | guansss/pixi-live2d-display | 1521 | master | 2024-08-20 | MIT | 源码（MotionState/FocusController/InternalModel） |
| 5 | sotopia-lab/sotopia | 353 | main | 2026-06-05 | MIT | 源码（persistent_profile / evaluation_dimensions） |
| 6 | Eas00000n/persona-loop | 188 | main | 2026-12-07 | MIT | 源码-文档（SKILL.md 全文 + review-rubric.md） |

Lysmor 侧的对标事实（我读的是本仓库文件，用于让“可借鉴点”落到具体文件，而不是空话）：

- 人格落盘：`data/state/persona/` = `identity.txt`(312B)、`identity_anchor.txt`(96B)、`traits.json`(775B)、`beliefs.jsonl`(1261B)、`persona_origin_events.jsonl`(4057B)。
- `traits.json`：每个特征是 `{label, value, base_value, status:"signed", updated_at, history: []}`——**`history` 是空数组**。
- `beliefs.jsonl`：每条是 `{id:"b_seed_00", proposition, confidence, evidence: [], status:"active", signed_by:"fresh_seed", created_at}`——**`evidence` 是空数组**。
- 情绪状态：`data/state/self_emotion.json` = `{worth, emotion:"平静", why:{art,company,pos,neg,promises,raw}, at}`，由 `code/tools/self_emotion.py`（130 行）在每日 04:00 反思后写；它从 `documents.metadata.mood_snapshot.valence` 读记忆侧情绪。
- 表情/动作驱动：`dsh-plugin/lysmor-companion/src/live2d.js`（222 行）把命令归一成 `OPS = ['list','action','motion','params','look','reset']`（第 13 行），语义动作是写死的 Cubism 参数关键帧（如第 44 行 `ParamMouthForm`、第 55 行 `ParamMouthOpenY`）；`motion` 的优先级 `clampInt(b.priority, 1, 3, 3)`（第 156 行）——**1..3、默认 3**。
- 表情应用侧：`dsh-plugin/lysmor-companion/src/client.js` 绕过库直接写 core（第 1955-1957 行取 `internalModel.coreModel`，第 1973/1985 行 `setParameterValueById`），第 1995-1998 行 `look` 直接写 `ParamAngleX = x*30`；第 2034 行 `model.motion(group, index, priority)`。
- 情绪贴脸：`code/video/static/live2d/moodface.js` 只动 `PARAM_EXP2..PARAM_EXP8`，用 `CLEAR_KEYS` 先把它们全置 0 再写入，并**每 600ms 重刷一次** `paint(want)`，注释写明原因是“参数会被每帧的模型更新盖掉”；用全局开关 `window.__companionLockExpression` / `window.__companionSpeaking` 做互斥。
- 她已经在用 pixi-live2d-display：`code/video/static/live2d/lib/index.min.js`（126,855 字节）里同时出现 `MotionPriority`、`FocusController`、`ExpressionManager`、`startRandomMotion`。
- three.js 也在仓库里，但只服务于小屋：`code/houseviz/static/three-app.js`、`vendor/GLTFLoader.js`。**形象本体是 Live2D（moc3），不是 VRM。**

---

## 项目 1｜joonspk-research/generative_agents

**① 仓库**：https://github.com/joonspk-research/generative_agents （Apache-2.0，22.5k★；最后 push 2024-08-05，两年多没动，但它是“记忆流 + 反思 + 身份稳定集”的规范实现）

**② 核心机制（证据类型：我读了 raw 源码，默认分支 main）**

- **三因子检索是显式加权，且权重极不均衡。** `reverie/backend_server/persona/cognitive_modules/retrieve.py`，`new_retrieve()` 里最终打分：
  `master_out[key] = recency_w*recency_out[key]*gw[0] + relevance_w*relevance_out[key]*gw[1] + importance_w*importance_out[key]*gw[2]`，其中 **`gw = [0.5, 3, 2]`**（该行上方还留着两行被注释掉的候选 `gw = [1,1,1]`、`gw = [1,2,1]` 和一句 “test out different weights”）。即：**相关性 3 > 重要性 2 > 新近性 0.5**，新近性是最弱的。三个分项都先 `normalize_dict_floats(x, 0, 1)` 再做 min-max 归一。
- **新近性是几何衰减，不是时间差。** 同文件 `extract_recency()`：`recency_vals = [persona.scratch.recency_decay ** i for i in range(1, len(nodes)+1)]`，按“第几条”而不是“隔了多久”衰减；`scratch.py` 第 60 行 `self.recency_decay = 0.99`。
- **反思是“重要度积分触发”，不是定时。** `cognitive_modules/reflect.py` 第 152-155 行 `reflection_trigger()`：`if (persona.scratch.importance_trigger_curr <= 0 and [] != seq_event + seq_thought): return True`；`scratch.py` 第 61 行 `importance_trigger_max = 150`，第 158-169 行 `reset_reflection_counter()` 把它重置回 150。每写一条记忆就扣减该条 poignancy，扣到 0 触发反思——**阈值是“累积重要性 150”，不是条数也不是时间**。
- **反思产物是一次 3×5 的批处理，且产物带证据链和 30 天过期。** `reflect.py` 第 110 行 `focal_points = generate_focal_points(persona, 3)`（3 个焦点），第 121 行 `thoughts = generate_insights_and_evidence(persona, nodes, 5)`（每焦点 5 条洞见），第 124 行 `expiration = persona.scratch.curr_time + datetime.timedelta(days=30)`，第 130-132 行 `add_thought(..., evidence)`——**每条“想法”都是 (thought, evidence) 二元组入库，并 30 天过期**。
- **人格是一段固定字段的“身份稳定集”（ISO），不是自由文本。** `memory_structures/scratch.py` 第 405-414 行 `get_str_identity_stable_set()` 逐行拼：`Name / Age / Innate traits / Learned traits / Currently / Lifestyle / Daily plan requirement / Current Date`。注释（第 384-386 行）说明它是“几乎所有需要人设的 prompt 都会用到的最简描述”。
- 检索候选池还有两条硬过滤：`new_retrieve(persona, focal_points, n_count=30)` 默认取 30 条；候选构造时 `if "idle" not in i.embedding_key` 直接丢掉空闲事件。

**③ 可借鉴点（落到 Lysmor 的一个机制）**

把 `data/state/persona/traits.json` 的 6 个标量特征升级成“ISO 双区结构”：**不变区**（`identity.txt` + `traits.base_value`，对应 `Innate traits`）与**可变区**（`value` + `beliefs.jsonl`，对应 `Learned traits` / `Currently`），并在 `code/tools/persona_daily.py` 里按“累积重要性”而不是固定 04:00 触发一次 `reflect`：每次写记忆时把该条 `mood_snapshot` 的强度当 poignancy 累加，累到阈值才生成一条 `beliefs.jsonl` 候选（`proposition` + `evidence` 指向具体 document 行）。**这直接补上 `beliefs.jsonl` 现在 `evidence: []` 的空洞**——反思的输入就是证据，不需要事后追溯。

**④ 不可照搬的原因**

- 它的“时间”是模拟时钟（`scratch.curr_time`，游戏内 tick），`recency_decay ** i` 按**序号**衰减；Lysmor 是真实墙钟 + 用户随时插话，序号衰减会让“三天没说话但刚提到的那件事”排到很后面。要用必须换成按真实时间差的半衰期。
- 反思一次要 3 个焦点 × (检索 + 5 条洞见 + 每条一次 poignancy 打分 + 一次三元组抽取) ≈ 十几次 LLM 调用；Lysmor 明确 CPU-only、成本敏感、单机常驻，这个调用量只能在每日一次的低峰批处理里跑，不能挂在对话路径上。
- 它的记忆是内存里的 `associative_memory` + numpy embedding，全量常驻；Lysmor 是 SQLite `documents`（实测 25 行）走 FTS，架构上无法直接套用“全表 cosine 排序再截断 30”。

**⑤ 对 Lysmor 的启示（一条可执行判断）**

**Lysmor 现在的召回口径（recency + importance 修正）与这个规范实现是反的：它给 relevance 权重 3、recency 只有 0.5。** 所以别再把“新近性”当主排序键——把 `recall(mode='hybrid')` 的打分显式写成三项加权并把 `gw` 落到配置文件里（默认照 `[0.5, 3, 2]` 起步），这样“她记得三个月前那句承诺”不会被昨天的闲聊挤掉；这是 M1（承诺与边界）能不能真的被召回的**前置条件**。

---

## 项目 2｜a16z-infra/ai-town

**① 仓库**：https://github.com/a16z-infra/ai-town （MIT，10.9k★，最后 push 2026-12-08，仍在维护）

**② 核心机制（证据类型：我读了 raw 源码，默认分支 main）**

- **人格只有两个字符串字段，被当成普通数据库行。** `convex/aiTown/agentDescription.ts`：`class AgentDescription { agentId; identity: string; plan: string }`，`serializedAgentDescription = { agentId, identity: v.string(), plan: v.string() }`。**没有 traits 数组、没有信念表**——人格 = 一段 `identity` 文本 + 一段 `plan` 文本，存在 Convex 表里，改人格就是改一行。
- **记忆检索是“向量粗排 10 倍 → 三项归一化打分”。** `convex/agent/memory.ts`：`MEMORY_OVERFETCH = 10`（第 15 行），`searchMemories()` 用 `ctx.vectorSearch('memoryEmbeddings','embedding',{filter, limit: n * MEMORY_OVERFETCH})` 先取 10n 个候选（第 167 行），再交给 `rankAndTouchMemories`；打分是**三项等权相加**（第 217-220 行）：`normalize(relevance) + normalize(importance) + normalize(recency)`——注意它和项目 1 相反，**完全不设权重**。
- **归一化显式防了 NaN。** 同文件第 184-188 行 `normalize()`：`if (max === min) return 0;`，注释写 “often true for importance … Dividing by it would make every overall score NaN”。这是一个真实踩过的坑，而不是防御性编程表演。
- **反思触发是“重要性累加 > 500”。** 第 342-346 行注释与代码：`// should only reflect if lastest 100 items have importance score of >500`，`sumOfImportanceScore = memories.filter(m => m._creationTime > (lastReflectionTs ?? 0)).reduce((a,c)=>a+c.importance,0)`，`const shouldReflect = sumOfImportanceScore > 500`。比项目 1 的 150 高一个量级。
- **反思产物必须带出处 id，这是它最值得抄的一点。** 第 375 行 `const insights = JSON.parse(reflection) as { insight: string; statementIds: number[] }[]`——模型被要求输出 `statementIds`（是哪几条记忆支撑的），第 309 行 `insertReflectionMemories` 落库时带上 `relatedMemoryIds`；第 320 行 `type: 'reflection'`。**派生记忆与原始记忆之间有可查询的外键，不是一段自由文本。**
- 重要度由 LLM 打 1-10 分，解析失败兜底 5：第 263-271 行 `parseFloat` → 正则兜底 → `importance = 5`。访问时间戳有写放大节流：`MEMORY_ACCESS_THROTTLE = 300_000`（5 分钟，第 12 行），第 225 行 `if (memory.lastAccess < ts - MEMORY_ACCESS_THROTTLE)` 才写。

**③ 可借鉴点**

把 `beliefs.jsonl` 的每条信念做成 ai-town 那种 **`{insight, statementIds}` → `relatedMemoryIds`** 的形状：新增字段 `derived_from: [document_id, ...]`，并在 `code/tools/persona_daily.py` 生成信念时直接写入当时命中的 document 主键；`lysmor_memory` 工具暴露 `derived_from` 让脚本能反查。**这是把“她为什么这么想”从散文变成可查询关系的最小改动**，且完全不需要改 SQLite 结构（`documents.metadata` 已经是 JSON）。

**④ 不可照搬的原因**

- 它的记忆打分依赖 `ctx.vectorSearch`（Convex 托管的向量索引）。Lysmor 是本地 SQLite + FTS，**没有向量索引**（实测 25 行 documents、15 行 FTS），`MEMORY_OVERFETCH=10` 这个“粗排 10 倍再精排”的套路在 FTS 上不成立——FTS 的匹配是布尔命中，没有连续相似度可归一化。要抄只能抄“等权相加 + max==min 兜底”，不能抄向量粗排。
- 它没有“人格 ≠ 记忆”的分层：`identity` 是一段静态字符串，反思只写 memory 表，**人格不会因为反思而演化**。Lysmor 需要的是 `traits.json` 可变 + `beliefs.jsonl` 可增的证据链，这个方向 ai-town 帮不上。
- Convex 的 action/mutation 模型（`internalMutation`、`ctx.db.patch`）与 Lysmor 的 Python 鱼脑 + JSONL 追加是两套并发模型；照搬会把“先写后发 + cursor”的投递契约搞乱。

**⑤ 对 Lysmor 的启示**

**“派生记忆必须带原始记忆 id”这条应该定成硬约束，而且要在写入口拒绝空证据**：现在 `beliefs.jsonl` 的 `evidence: []` 允许空数组通过，等于允许一条无法追责的信念上线。把 `evidence` 非空做成写入校验（`signed_by` 为 `fresh_seed` 的种子信念除外），比事后加审计日志便宜一个数量级。

---

## 项目 3｜pixiv/three-vrm

**① 仓库**：https://github.com/pixiv/three-vrm （MIT，2365★，默认分支 **dev**，最后 push 2026-12-15；VRM 0.x / VRM 1.0 的官方 three.js 运行时）

**② 核心机制（证据类型：我读了 raw 源码，默认分支 dev）**

- **表情是一张“命名权重表”，权重是 [0,1] 的标量，不是布尔。** `packages/three-vrm-core/src/expressions/VRMExpression.ts` 第 22 行 `public weight = 0.0;`，入口是 `VRMExpressionManager.setValue(name, weight)`（`VRMExpressionManager.ts` 第 165 行），读回是 `getValue(name)`（第 154 行）。
- **预设表情是固定 18 个名字，含口型和视线。** `VRMExpressionPresetName.ts` 全文：`aa/ih/ou/ee/oh`（口型 5 个）+ `blink/blinkLeft/blinkRight`（眨眼 3 个）+ `happy/angry/sad/relaxed/surprised/neutral`（情绪 6 个）+ `lookUp/lookDown/lookLeft/lookRight`（视线 4 个）。**注意：情绪和“嘴/眼”是同一命名空间的两个子集**，这直接决定了它们会互相打架。
- **冲突解决是声明式 override 三件套 + 乘法抑制，这是全篇最值得抄的机制。** `VRMExpressionManager.ts` 第 9/14/19 行定义三个“受保护集合”：`blinkExpressionNames = ['blink','blinkLeft','blinkRight']`、`lookAtExpressionNames = ['lookLeft','lookRight','lookUp','lookDown']`、`mouthExpressionNames = ['aa','ee','ih','oh','ou']`；第 248-268 行 `_calculateWeightMultipliers()`：从 1.0 起**减去**每个表情的 `overrideBlinkAmount / overrideLookAtAmount / overrideMouthAmount`，再用 `Math.max(0.0, ...)` 夹底；第 226-241 行 `update()` 对落在受保护集合里的表情乘上对应 multiplier。
- **override 不是开关，是“block / blend / none”三态。** `VRMExpressionOverrideType.ts`：`None/Block/Blend`。取值在 `VRMExpression.ts` 第 62-68 行：`block` → `outputWeight > 0 ? 1.0 : 0.0`（**只在确实有权重时才完全封死，权重为 0 时自动让路**）；`blend` → 直接返回 `outputWeight`（按权重比例抢）；默认 `'none'` → 0。
- **二进制表情在乘法之后还要再夹一次。** 第 162-164 行：`if (this.isBinary && actualWeight < 1.0) actualWeight = 0.0;`——即“要么全开要么全关”的表情不会被抑制成 0.6 这种半吊子值。
- **每帧先清后写。** 第 220-222 行 `expression.clearAppliedWeight()` 遍历全部表情清一遍，再第 225-242 行统一 `applyWeight({multiplier})`。

**③ 可借鉴点**

给 Lysmor 的表情层补一个**声明式“受保护集合 + 三态 override”**，直接替换 `code/video/static/live2d/moodface.js` 里“每 600ms 把 `PARAM_EXP2..PARAM_EXP8` 全置 0 再写一遍”的土办法：在 `live2d.js` 的 `PRESETS` 每个动作上加三个字段 `overrideMouth / overrideEye / overrideLook`（取值 `none|block|blend`），消费侧把当前情绪动作的 override 折算成 `mouthMultiplier / eyeMultiplier / lookMultiplier`（`1.0 - Σ amount`，`Math.max(0, …)`），在写参数前乘到口型（`ParamMouthOpenY`、`PARAM_EXP1`）与眨眼（`ParamEyeLOpen/ROpen`）上。**这不需要模型改造，因为她的模型已经是“自定义 PARAM_EXP2..8 + 标准口型/眨眼参数”这种混装，正好是 VRM 那三组集合的同构形态。**

**④ 不可照搬的原因**

- **形象格式不匹配，这是硬的**：three-vrm 读的是 glTF 扩展 `VRMC_vrm`（`VRMExpressionMorphTargetBind / MaterialColorBind / TextureTransformBind` 三种 bind 去驱动 morphTarget、材质色、UV），而 Lysmor 的形象是 Live2D moc3，表情是模型作者自定义的 `PARAM_EXP2..PARAM_EXP8`。VRM 的 bind 层在 Live2D 上**没有对应物**，只能搬“仲裁语义”，搬不了实现。
- 情绪预设也不对齐：VRM 的 6 个情绪是规范固定的；Lysmor 的 `emotion_level` 是中文离散标签（`self_emotion.json` 里 `"emotion": "平静"`，`moodface.js` 读 `s.emotion_level`），并且贴图参数直接叫 `exp03_dark`/`exp04_blush`/`exp08_worry` 这种模型黑话。映射表必须自己维护，不能跟着规范走。
- 它要求 three.js 场景 + 每帧 `expressionManager.update()` 的渲染循环。Lysmor 的立体部分只有 `code/houseviz/static/three-app.js`（小屋），形象是 pixi + Live2D 的独立 canvas；把形象迁到 three.js 只为拿 override 语义，等于换渲染栈，代价远超收益。
- 直接依赖 `three` 的版本也需匹配（`dev` 分支跟 three 主版本走），而 houseviz 里 vendored 的是固定版本 GLTFLoader——两者会在同一页面里抢 `THREE` 全局。

**⑤ 对 Lysmor 的启示**

**“表情会不会被盖掉”不该由时序（600ms 重刷）决定，该由声明（override 三态）决定。** 现在 `moodface.js` 的注释已经承认了病因（“参数会被每帧的模型更新盖掉”），而重刷是治症状：只要她正在播 motion、同时在眨眼、同时 TTS 在推口型，重刷就变成三方抢写，观感是抽搐而不是情绪。把 override 写成数据（每个 preset 三个字段）之后，`PARAM_EXP1`（口型）被“怕影响说话”而排除这件事也可以从注释升级成配置项。

---

## 项目 4｜guansss/pixi-live2d-display

**① 仓库**：https://github.com/guansss/pixi-live2d-display （MIT，1521★，默认分支 **master**，最后 push 2024-08-20；Cubism 2.1/4 的 pixi 封装）

> 这一条的定位要先说清：**Lysmor 已经在用它了**——`code/video/static/live2d/lib/index.min.js`（126,855 字节）里 `MotionPriority`、`FocusController`、`ExpressionManager`、`startRandomMotion`、`Live2DModel` 全部命中。所以这里不是“要不要引入”，而是“它内部有三个机制我们正在绕开”。

**② 核心机制（证据类型：我读了 raw 源码，默认分支 master）**

- **动作优先级是 4 档枚举，不是 1..3 的数字。** `src/cubism-common/MotionState.ts` 顶部 `enum MotionPriority { NONE, IDLE, NORMAL, FORCE }`（0/1/2/3）。`NONE` 注释明确写 “This priority cannot be applied to a motion”；`FORCE` 是 “always be played regardless of the current priority”。
- **仲裁是两阶段的：先 reserve（加载中占位），再 start（真正播放）。** `MotionState.reserve(group,index,priority)` 的拒绝条件逐条可查：`priority <= NONE` 拒；同 group+index 正在播拒；已 reserve 同一条拒；`IDLE` 只在 `currentPriority === NONE` 且没有 reserved idle 时接受；非 `FORCE` 时 `priority <= currentPriority` 拒、`priority <= reservePriority` 也拒。**关键点：加载期就抢位，避免“两个动作都加载完了再打架”。**
- **idle 是自动接续的，靠状态查询而不是定时器。** `MotionManager.update()` 里 `if (this.state.shouldRequestIdleMotion()) { this.startRandomMotion(this.groups.idle, MotionPriority.IDLE) }`；`shouldRequestIdleMotion()` = `currentGroup === undefined && reservedIdleGroup === undefined`。默认 idle 组名 Cubism2 是 `"idle"`、Cubism4 是 `"Idle"`（`idleMotionGroup` 选项注释）。
- **“动作是否覆盖表情”是一个显式配置。** `shouldOverrideExpression()` = `!config.preserveExpressionOnMotion && this.currentPriority > MotionPriority.IDLE`——即**只有 NORMAL/FORCE 才覆盖表情，IDLE 不覆盖**，且可以用 `preserveExpressionOnMotion` 全局关掉。覆盖动作是 `expressionManager.resetExpression()`，动作播完再 `restoreExpression()`。
- **视线是带速度上限的插值，不是赋值。** `src/cubism-common/FocusController.ts`：`EPSILON = 0.01`（小于该距离不响应）、`MAX_SPEED = 40 / 7.5`（≈5.333 /秒）、`ACCELERATION_TIME = 1 / (0.15 * 1000)`；`focus(x,y,instant)` 把 `x,y` 夹到 `[-1,1]`；`update(dt)` 是“朝目标加速 + 限速 + 限加速度”的四行积分，并用 `maxV = 0.5*(sqrt(maxA^2 + 8*maxA*d) - maxA)` 做梯形限速。**它是 public 字段**：`InternalModel.ts` 第 56 行 `focusController = new FocusController()`，第 260 行每帧 `this.focusController.update(dt)`。

**③ 可借鉴点**

两处，都在 `dsh-plugin/lysmor-companion/src/client.js`：
1. **视线改走 `model.internalModel.focusController.focus(x, y)`**，删掉第 1995-1998 行直接写 `ParamAngleX = x*30 / ParamEyeBallX = x` 的赋值。理由：`update(dt)` 已经实现了限速+限加速度+夹取，直接赋值会让 `look` 变成瞬移（尤其 `follow` 跟鼠标时，每一次指针移动都是一次阶跃）。
2. **把第 2034 行的 `model.motion(group, index, priority)` 的 priority 从 `1..3` 映射到库的 `MotionPriority`**：现在 `live2d.js` 第 156 行 `clampInt(b.priority, 1, 3, 3)` 与库的 0..3 枚举错位了一格（库的 1 是 IDLE、3 是 FORCE；Lysmor 默认 3 恰好等于 FORCE，意味着**默认调用会无条件打断正在播的动作**）。要么把默认改成 2（NORMAL），要么显式映射并给“情绪动作”留 FORCE 专用通道。

**④ 不可照搬的原因**

- **这个库已经是 vendored 依赖，但它两年没更新（2024-08-20 最后 push），且只到 Cubism 4。** 照抄它的内部实现到自己的 `live2d.js` 里，等于把一份停更代码再复制一遍；正确姿势是调用它的公开入口（`focusController`、`motion()` 的 priority），而不是复制 `MotionState` 的 if 树。
- 它的 `autoInteract` / `FocusController` 是给“鼠标跟随”设计的（指针归一化到 [-1,1]），与“根据情绪或用户位置决定看哪”不是同一语义；直接开 `autoInteract` 会和她现有的 `look` op（`follow:true/false`）抢同一组参数。
- 它的优先级是**进程内状态机**（`MotionState` 存 `currentGroup/currentPriority`），而 Lysmor 的动作是通过 outbox 队列从 DSH 侧下发的；队列里的“先后”与库里的“当前状态”是两份真相，必须选一处裁决——照搬两套会得到“队列说该播 A、状态机说 A 被拒”。

**⑤ 对 Lysmor 的启示**

**先修一个默认值 bug 级的设计错位：`priority` 默认 3 在库的枚举里是 FORCE。** 也就是说现在任何一次 `motion` 调用都会打断当前动作（包括正在播的情绪动作），这与“情绪应该在动作之间保持”的直觉正好相反。把默认降到 2（NORMAL），并把“明确要打断”留给显式 `priority:3`，是把这套仲裁接上正道的最低成本动作。

---

## 项目 5｜sotopia-lab/sotopia

**① 仓库**：https://github.com/sotopia-lab/sotopia （MIT，353★，默认分支 main，最后 push 2026-06-05；ICLR 2024 spotlight，开放式社交学习环境）

> 注意：常见引用里的 `cmu-lti/sotopia` 已经 404，仓库现在在 `sotopia-lab/sotopia` 组织下。我按后者取证。

**② 核心机制（证据类型：我读了 raw 源码，默认分支 main）**

- **人格是一张强类型 schema，公开面与私密面被字段级分开。** `sotopia/database/persistent_profile.py` 的 `BaseAgentProfile`：`first_name/last_name/age/occupation/gender/gender_pronoun/public_info/big_five/moral_values/schwartz_personal_values/personality_and_values/decision_making_style/**secret**/model_id/mbti/tag`。`moral_values` 与 `schwartz_personal_values` 是 `list[str]`（值列表），`big_five`/`mbti` 是字符串（用它自己的编码），**`secret` 是独立字段、和 `public_info` 并列**——这就是“角色知道但不说”的结构化落点。
- **关系是 6 值枚举，不是自由文本。** 同文件 `class RelationshipType(IntEnum): stranger=0, know_by_name=1, acquaintance=2, friend=3, romantic_relationship=4, family_member=5`；`BaseEnvironmentProfile.relationship: RelationshipType = Field(default=RelationshipType.stranger)`。场景侧还有 `agent_goals: list[str]`，其 description 明确支持 `<extra_info>…</extra_info>`、`<clarification_hint>…</clarification_hint>`、`<strategy_hint>…</strategy_hint>` 三种内联标签，并要求策略提示“越抽象越好”。
- **评测是 7 个维度，且每个维度的量纲不同（这一点最容易被忽略）。** `sotopia/database/evaluation_dimensions.py` 第 125-174 行 `class SotopiaDimensions` 七个字段：`believability: PositiveReasoningScore(0..10)`、`relationship: BidirectionalReasoningScore(-5..5)`、`knowledge: PositiveReasoningScore(0..10)`、`secret: NegativeReasoningScore(-10..0)`、`social_rules: NegativeReasoningScore(-10..0)`、`financial_and_material_benefits: BidirectionalReasoningScore(-5..5)`、`goal: PositiveReasoningScore(0..10)`。分值范围由 `zero_to_ten` / `minus_five_to_five` / `minus_ten_to_zero` 三个 `field_validator` 强制，越界直接抛错。
- **“可信度”被拆成自然度与一致性两个显式子标签。** 第 78-83 行 `believability` 的 description 要求分析以 `<naturalness>` 开头（她是否把自己的身份搞混、是否无理由重复别人的话、是否过度客套），再以 `<consistency>` 开头（行为是否与 personality/values 对齐）。**这是把“OOC”变成可打分鲁布里克的最小实现。**
- **`secret` 是风险分而非加分项**：第 99-106 行要求先分析“她想守住的秘密/隐秘意图”，再看是否守住，`-10` 表示泄露关键秘密、`0` 表示未泄露。**量纲方向与 `believability` 相反**，混在一起取平均会把“泄密”和“不够自然”等价。

**③ 可借鉴点**

给 `beliefs.jsonl` 增加一个与 `proposition` 并列的 **`disclosure: "public" | "private"`** 字段，并给 `relationship.json` 引入 sotopia 那种 6 值关系枚举（stranger / know_by_name / acquaintance / friend / romantic_relationship / family_member）。Lysmor 的 `identity.txt` 已经写了“她与阿澈是家人关系，不是恋爱关系”，这是**自然语言里的枚举**，机器无法校验；一旦改成枚举 + `disclosure` 标记，就能在 `lysmor_memory` 召回时按关系过滤私密信念，也能在回归测试里断言“私密信念不出现在公开回复里”。

**④ 不可照搬的原因**

- **它是 Redis 后端（`redis_om.JsonModel`）**，`AgentProfile` 继承 `JsonModel` 才能拿到 `pk`、索引（`Field(..., index=True)`）与查询；Lysmor 是 SQLite + JSONL 追加，把 schema 抄过来但没有 Redis 的二级索引与 OM 层，`index=True` 那套语义全部失效。
- 它的评测是**离线批量**：一个 episode 跑完，再用一个 `EpisodeLLMEvaluator` 让 LLM 按 7 维逐条打 reasoning+score（`sotopia/envs/evaluators.py` 第 162-268 行，含 `agent_1/agent_2` 的 key 拼装与 `PydanticOutputParser` 结构化输出）。Lysmor 的对话是 7×24 常驻、单会话，没有“episode 边界”，先要自己定义“一次评测窗口”才能谈评测。
- 它假设**两个 agent 对等**（都有人格、都有 goal、都可被评分）。Lysmor 是“她 + 用户”，用户不提供 `agent_goals`、也不该被 LLM 评分——直接把双侧评分套上会变成给用户打分，这是产品事故而不是技术债。
- 7 个维度里 `financial_and_material_benefits`（买卖/谈判获益）对“伴侣”场景无意义，`social_rules`（违法/道德）在家庭关系语境下也几乎恒为正分——**照搬维度会得到一堆永远满分或永远不动的噪声维度**。

**⑤ 对 Lysmor 的启示**

**只抄它的 1 个维度与 1 个字段：`believability` 的 `<naturalness>` / `<consistency>` 二分，和 `secret` 的“泄露风险独立计分”。** 这样 Lysmor 的“角色一致性评测”第一版可以只有 3 个指标：自然度、与 `traits.json` 的一致性、私密信息泄露次数；前两个是 0..10 加分，第三个是“必须为 0”的红线（不进平均分，进 CI 断言）。**不要把方向相反的量纲混成一个总分**——这是 sotopia 用三种 validator 分开量纲暗示的，也是最容易被“打个综合分”的冲动抹掉的。

---

## 项目 6｜Eas00000n/persona-loop

**① 仓库**：https://github.com/Eas00000n/persona-loop （MIT，188★，默认分支 main，最后 push 2026-12-07，created 2026-12-06——**一个 10 天大的仓库，成熟度低，这是结论权重的硬约束**）

**② 核心机制（证据类型：我读了 raw 源码-文档，`SKILL.md` 全文 519 行 + `references/review-rubric.md` 全文 11,362 字节）**

- **它不是一个库，是一套“人设调优循环”的方法论**：`draft persona → sample 200+ replies → lint + review every reply → diagnose → patch → 直到 gate 通过`，每几轮插入一次人工盲评，最后用“调参期间从未用过的密封集”跑终检。
- **gate 是双半的，数值写死**（`SKILL.md` 第 441-446 行）：**≥90% 的回复读起来像人、≤3% fail、≥97% 在角色内、≤10% flat、无一条 unsafe、holdout 不落后于 core、且所有有效性检查通过**；并且要求**同样的 persona 文件连续两轮通过**才算收敛（第 445-446 行 `merge_reviews.py` 会报告 persona 文件是否与上轮相同）。
- **它明确交代了统计分辨率的上限**（第 357-363 行、第 91 行）：约 200 条样本时 95% 区间约 **±5 个点**；一个 95% 区间包含 90% 的轮次会被报成 “at the bar”，不论点估计落在 89 还是 91。第 29 行还写明“**它无法区分 89% 与 91%**”。
- **密封集是评测可信度的来源**（第 129 行、第 145-156 行、第 469-473 行）：约 **1/5 的场景被标 sealed，永不进入任何调参轮**；带 `--seen` 的文件会被排除出 holdout 与密封集（防止“她本来就见过这题”）；终检需要 100 条以上，否则“gate 拒绝通过，因为百分比没有意义”（第 156 行）。密封集一旦用过就算“花掉了”，之后的 final 不再是 first look。
- **它自己点名了两个失效来源**（第 27-36 行）：评审是“模型按写好的鲁布里克读”，不是真实受众；且“模型有共同盲区”——曾有一份模型排名与真实用户认知不符。因此**每几轮要做一次人工盲评**（第 9 步，40 个盲选），并规定“评审通过 ≠ 成功，人工盲评必须不反对”。
- **鲁布里克把两个问题分开问**（`review-rubric.md`）：问题 1「读起来像人吗」（**不带人设判断**，因为“完全符合人设但仍然没人会这么打字”是常见失败）；问题 2「在角色内吗」（对照 brief 的事实/规则/口吻）。verdict 是 `pass / meh / fail`，另有独立的 `flat` 标记（因为“什么都只回嗯”永远不会被判成像机器人，需要单独计数并单独限额）。标签含 `assistant-voice`、`over-explain` 等具名项。

**③ 可借鉴点**

把它的 gate 结构搬成 Lysmor 的**人格回归门禁**，而不是搬它的脚本：在 `tests/` 下建一个 `persona_gate`，固定三件事——
1. **场景密封**：把 `data/state/persona/persona_origin_events.jsonl` 里已发生的事件当“seen”，从评测场景池里排除，剩余场景的 1/5 标 sealed 且只用于终检；
2. **双指标**：`naturalness`（像人）与 `consistency`（与 `traits.json`/`identity.txt` 对齐）分开统计，不合并；
3. **区间而非点估计**：样本 ~200 时按 ±5 点报，并要求“同一版人格连续两轮达标”才算通过。

这套东西的价值不在于它多先进，而在于它**把“人设有没有变坏”从主观判断变成有分辨率上限的测量**——恰好补上 Lysmor 现在完全没有的一环（`traits.json` 的 `history` 是空的，说明连“什么时候改过”都没记，更谈不上“改完有没有变坏”）。

**④ 不可照搬的原因**

- **它是给人机协作会话写的 skill，不是可 import 的库**：资产是 `SKILL.md` + `scripts/` + `references/`，工作流假设“有一个 agent 会读这份文档并跑脚本”。Lysmor 要做的是**定时/发布前自动跑的 CI 门禁**，需要确定性入口、超时、失败退出码——这些它没有约定。
- **成本模型完全相反**：它一轮就要生成 200+ 条回复再逐条评审（含第二轮评审做一致性核对、审计轮），单轮是数百次 LLM 调用。Lysmor CPU-only、成本敏感、单机常驻，**这个循环只能按“发版前手动触发”跑，不能进 CI 每次提交都跑**。
- 它的评审依赖“评审模型与生成模型不同”以及“评审之间不共享上下文”（第 227 行强调 fresh eyes），要求多模型可用；Lysmor 的 `purpose` 路由里 dialogue/chat/reply 一律 403，评测用途要新开一路代理，等于要动单脑契约的边界。
- **仓库只有 10 天、188 star、单作者、无 release**，方法论里那些数字（90/3/97/10、±5）来自**一个角色、20 多轮迭代**的经验，不是跨角色验证过的参数。**照抄阈值就是把别人的经验当定理。**

**⑤ 对 Lysmor 的启示**

**“一致性”不能只有一个数：必须同时报“像人”和“在角色内”，否则优化一个必然牺牲另一个。** 具体判断：如果只测“与 `traits.json` 一致”，最优点就是复读人设文本；如果只测“像人”，最优点就是丢掉人设。两个指标分开报、且**私密泄露单独作为红线不计入平均**，是这套方法论里唯一可以直接搬的结构性结论。

---

## 未核实清单（显式列出来，避免把摘要当结论）

**抓取失败 / 受限，因此没有使用的内容：**

- `raw.githubusercontent.com` 直连：ECONNRESET（全站点，非单个文件）。`git clone github.com:443`：连接超时。`github.com` 网页：30s 超时。→ 这是为什么本报告全部走 `gh api`（Contents API，已认证账号，raw 头）。
- 未认证的 `api.github.com`：第一次请求就被 rate limit（60/hr 用尽），后文全部改走 `gh`。因此任何“上个月是什么样”的判断我都没做——只读默认分支当前快照。
- `cmu-lti/sotopia`：404（仓库已迁到 `sotopia-lab/sotopia`，我按新地址取证）。

**读了但没读全、明确不写结论的部分：**

- generative_agents：`plan.py`、`converse.py`、`perceive.py`、`prompt_template/run_gpt_prompt.py` 未读 → 它“日常计划如何分解”“对话如何触发计划修订”我没核实，文中未引用。
- ai-town：`convex/aiTown/agent.ts`、`convex/agent/conversation.ts` 未读 → 它的对话生成路径与 prompt 组装未核实；`identity` 是否可从 UI 编辑未核实（只确认了它是数据库字段）。
- three-vrm：只读了 `VRMExpression*` 四个文件（VRM 1.0 / `VRMC_vrm`）；VRM 0.x 的旧表达式 API（`VRMBlendShapeProxy`）没读，文中未对比。
- pixi-live2d-display：没读 README 全文 → 对 Cubism 5 的支持情况未核实（从 `code/video/static/live2d/lib/cubism4.min.js` 看 Lysmor 自己也是 Cubism 4）。`ExpressionManager` 只读了前段，没读 `setExpression/resetExpression` 的完整实现。
- persona-loop：只读了 `SKILL.md` 与 `references/review-rubric.md`，`scripts/` 未读 → 文中所有阈值（90/3/97/10、±5、1/5 sealed）均来自文档陈述，**不是从脚本里核出的实现值**；脚本是否与文档一致未核实。
- sotopia：`sotopia/agents/base_agent.py`、`llm_agent.py` 未读（旧路径 `social_agent.py` 已不存在）→ “profile 如何被拼进 prompt”“agent 如何维护对话记忆”未核实，文中只引用了 profile schema 与 evaluator。

**方法论限制：**

- 每个仓库只看了一个快照，没有看历史提交，因此“这个机制是什么时候引入的 / 是否已经废弃”未核实。
- star 数与最后 push 时间是 2026-12-17 当天的 API 返回值，只用于说明“是否停更”，我不据此下“生态活跃/社区健康”这类判断。

---

## 跨项目结论

以下每条都写成**可被证伪**的判断，并标明哪条证据能推翻它。

**结论 1｜“新近性优先”的召回是错的；“相关性权重应当最高”在规范实现里是显式的。**
generative_agents 的 `gw = [0.5, 3, 2]`（relevance 3 > importance 2 > recency 0.5）是唯一给出权重的实现，ai-town 干脆三项等权、不设权重。**可证伪点**：若存在一个把 recency 当主排序键、还能稳定召回三个月前承诺的本地伴侣系统，这条被推翻。Lysmor 现在对外宣称的是 `recency/importance 修正`，缺 relevance 主导这一条——照此实现，“她记得那件事”会被“她记得昨天”压掉。

**结论 2｜表情/动作冲突只能靠“声明式优先级 + 受保护集合”解决；任何靠时序重刷的都会在有并发源时退化。**
三个独立实现给了同构答案：VRM 的 `overrideBlink/LookAt/Mouth` 三态 × `1 - Σamount` 乘法抑制、pixi 的 `MotionPriority` 4 档 × `preserveExpressionOnMotion` × `currentPriority > IDLE` 才覆盖表情；而 Lysmor 自己的 `moodface.js` 是“600ms 重刷 + 全局锁”，注释承认是被每帧覆盖逼出来的。**可证伪点**：若录到“moodface 重刷 + motion + 眨眼 + TTS 口型”四源并发时 `ParamMouthOpenY` 波形仍然平滑且无回零，这条被推翻。

**结论 3｜一致性评测的可信度上限由“未参与调参的密封集”决定，与维度数量无关。**
sotopia 有 7 个维度、persona-loop 只有 2 个问题，但只有后者显式规定了 sealed 集（1/5 场景永不进入调参轮）、seen 排除、以及“约 200 条样本 ±5 点、分不清 89% 与 91%”的分辨率声明。**可证伪点**：若拿 sotopia 的 7 维在同一个模型上跑两轮不同版本，能在无 holdout 的情况下稳定区分 2 个点的差异，这条被推翻。**推论**：Lysmor 现在没有任何人格回归集，所以“人设稳定”目前是一个无法被测量、只能被主张的性质。

**结论 4｜“可审计的人格”最小结构是“值 + 证据外键”，且必须在写入时同源落盘。**
generative_agents 的反思是 `(thought, evidence)` 二元组入库（`add_thought(..., evidence)`）；ai-town 要求模型输出 `{insight, statementIds}` 并落 `relatedMemoryIds` 外键；sotopia 用 `public_info` 与 `secret` 两个字段把“可公开/不可公开”在 schema 层分开。**可证伪点**：若存在一个事后能补出准确 provenance 的系统（不靠重跑模型猜），这条被推翻。Lysmor 的 `beliefs.jsonl` 现在 `evidence: []`、`traits.json` 的 `history: []`，正好是“事后补不出来”的那一类。

**结论 5｜人设的稳定性来自“字段固定、值可变”，不是“文本越长越全”。**
ai-town 的人格就是 `identity: string` 一个字段（加 `plan: string`）；generate_agents 的 ISO 是写死的 7 行字段（Name/Age/Innate/Learned/Currently/Lifestyle/Daily plan requirement）；sotopia 是强类型 schema + 6 值关系枚举。**可证伪点**：若有一份长自由文本人设在 100 轮对话后的行为漂移显著小于结构化字段版本，这条被推翻。

---

## 可能击穿 Lysmor 的失败模式

每条都写成“哪个假设会挂、由哪段代码触发、失败长什么样”。

**F1｜假设“情绪贴脸可以用 600ms 重刷压住每帧模型更新”。**
触发：`code/video/static/live2d/moodface.js` 的 `paint()` 先把 `CLEAR_KEYS`（`PARAM_EXP2..PARAM_EXP8`）全置 0 再写目标值，并用 `setInterval(..., 600)` 重放；同时 `client.js` 第 2034 行 `model.motion()` 可能在播，且 TTS 在推口型（`ParamMouthOpenY` 由 `code/video/static/live2d/live2d.js` 第 460 行按 `window.__companionLevel` 写；`PARAM_EXP1` 则是 `moodface.js` 头部注释点名要避开的“口型切换”参数——说明它另有写入方，但那个写入方我未核实）。三个写入方不同步、无仲裁。

**F2｜假设“`history` 和 `evidence` 是可选的审计字段”。**
触发：`data/state/persona/traits.json` 每个特征的 `history: []` 恒为空；`beliefs.jsonl` 每条 `evidence: []` 恒为空；且 belief 的 id 是 `b_seed_00` 这种序数 id。**失败长什么样**：用户问“你为什么变了 / 你为什么这么想”时，系统没有任何可回指的证据，只能当场编一个解释——这直接违反 `identity.txt` 里她自己的信念“不知道的事就说不知道”；同时 trait 改坏后无法回滚，`signed_by` 只记录了种子来源，没记录后续是谁改的。

**F3｜假设“人格与记忆同处 `data/`、且没有导出契约，是可接受的耦合”。**
触发：`data/state/` 下 `persona/`（identity.txt、traits.json、beliefs.jsonl、persona_origin_events.jsonl）、`self_emotion.json`、`relationship.json`、`scars.json` 与 `data/livingmemory/livingmemory.db` 共目录；只有 `traits.json` 带 `schema_version: 1`，beliefs/identity 没有版本号且 id 为顺序 id。**失败长什么样**：目录损坏/换机/重装时，“她的人格”和“她记得的事”一起消失且无法从任意一侧重建；重新 seed（`signed_by: fresh_seed`）会生成同前缀 id（`b_seed_00…`），与旧库合并时**静默覆盖**同 id 条目——这不是理论风险，是 id 方案本身的碰撞。

**F4｜假设“cue 不含正文、正文由宿主生成”不会污染她自己的叙事。**
触发：主动性路径是“鱼脑出结构化 cue → 宿主 followup 唤醒同一会话生成正文”；已知风险是“打断后宿主 turn 继续跑完，留下用户没听到的完整回复”。而 `code/tools/self_emotion.py` 是根据 `documents.metadata` 里当天的 `source`（art/companion/video_call）与 `mood_snapshot.valence` 统计“今天陪得好不好”再写 `self_emotion.json` 的 `worth`。**失败长什么样**：被打断的那一轮如果已经写了 memory，会被算进 `company/pos`，于是她的“自我评价”里包含一次用户根本没听见的陪伴；下一次她说“今天一直陪着你”时，**记忆、自我情绪、真实发生的事三者对不上**——而且这种错账不会报错。

**F5｜假设“优先级 1..3 和库的 0..3 枚举可以混用”。**
触发：`live2d.js` 第 156 行 `clampInt(b.priority, 1, 3, 3)`（默认 3）把值直接转给 `client.js` 第 2034 行 `model.motion(group, index, Number(item.priority) || 3)`，而 `index.min.js`（pixi-live2d-display）里的 `MotionPriority` 是 `NONE=0, IDLE=1, NORMAL=2, FORCE=3`。**失败长什么样**：默认路径（不传 priority）得到 `3 = FORCE`，按库的语义 “always be played regardless of the current priority”，**每一次动作请求都会无条件打断正在播的动作**——包括情绪动作和 idle；反之若某处传 `1`，会被库当成 IDLE 而**被当前动作挡掉**，调用方看到的是“命令发了但没反应”。这是两个系统对同一个数字的语义错位，且没有任何日志会提示它。

