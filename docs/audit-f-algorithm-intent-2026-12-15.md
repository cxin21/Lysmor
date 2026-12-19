# 审计 F · 算法层：先证目的，再判实现（2026-12-15）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

> 对象：Lysmor（她/小满）算法层。仓库根 `D:/DSH-PLUGIN/Lysmor`。
> 性质：**只读审计**（唯一写入 = 本文件）。未重启服务、未 kill 进程、未改 `D:/DSH/resources/app.asar`、未写任何状态文件。
> 取证时刻：2026-12-15 22:31–22:43（Asia/Shanghai）。`data/lifekernel/state/life_state.json` 170 键（含 `_tick`，=169 个业务字段），活值 `hunger=1.0, thirst=1.0, energy=0.1737, valence=4e-06, asleep=false, emotion_level=平静`。
> 依据优先级：① 当前代码事实（file:line）② `docs/research-c-emotion-proactive.md`（下称 research-c，引用到节）③ 本次新调研（仅 research-c 未覆盖：记忆召回/衰减、代谢参数、表达映射；见 §7）。
> 不信旧文档结论：research-c §3.0 的参数对照表已过期（它写 `MAX_PER_DAY=4 / MIN_GAP=1800 / MIN_USER_ACTIVE_GAP=300 / MAX_STATE_AGE=300`，现码是 `1 / 14400 / 1800 / 0`），本报告一律以现码为准，并把「文档与代码漂移」单列。

---

## 0. 一页结论（先看这 9 条）

1. **说话用的 PAD 不随时间演化。** `mood_prompt_core._derived()` 的输入是 20 多个递质/生理字段，这些字段在**全仓没有任何写入者**；唯一随墙钟变化的 `life_tick` 只改 hunger/thirst/energy/valence + 4 个负性情绪，而 PAD 公式**不读** `state["energy"]`（只把已饱和的 hunger/thirst 当常数）。实测：同一份状态在 0h / +6h / +24h / +72h / 睡 8h 下，PAD 全为 `0.0674 / 0.4385 / 0.4630`（valence/energy/dominance），一位不差。
2. **唯一的写者只会「消耗」，不会「回补」。** `life_tick.integrate()` 只做 hunger+、thirst+、energy−；睡 8 小时让 energy 从 0.174 **掉到 0.114**（研究要求 +0.115/h 回补）。全仓搜不到任何一处「吃/喝/睡」把 hunger/thirst 降回去的代码；`metabolism_budget.py` 明确写着「默认不会被 fish runtime 导入」，事实上除了注释里被提到一次，**0 处 import**。
3. **169 个字段里 160 个没有任何写入者。** 唯一写者 `standalone_webchat._life_state_tick()` 调 `life_tick.integrate()`，本次仅触及 169 个业务字段中的 9 个（`hunger/thirst/energy/valence/anger/fear/worry/dread/last_update`，另有 `_tick` 是它新加的元数据不属于 169）；其余 160 键（睡眠、经期、梦境、生病、肠胃、执念、伤疤、闪回、腺苷、血糖、体温…）只有「读」，没有「产」。
4. **valence 的负号被静默钳掉。** `life_tick.py:104-106` 用 `_clamp(valence)`（默认 lo=0），输入 −0.6 一次积分后返回 `0.0`；且 `_decay` 是把值衰减到 **0**，不是 research-c §3.1.4 要求的「回到基线」。
5. **提示词正在教她向用户索要食物和水。** `mood_prompt_core.py:875-880`（hunger>0.82 → “可以主动跟爸爸说饿了、想吃加餐”）、`:1177-1186`（thirst 高 → “可以主动要水喝，甚至有点急”）。当前活状态 hunger=thirst=1.0，这两句**每一轮都在触发**。直接违反 research-c §0.1/§2.4/§3.2.5 的硬红线（生理需求不得变成索要；role-taking 是伤害路径）。
6. **主动性是结构性死锁，实际发出条数 = 0。** 只有 `continue_topic / seek_connection` 能发言（`initiative_chat_policy.py:24,66`）；`seek_connection` 需要 `social_deficit ≥ 0.55`，但在 loneliness/clinginess 无写入者时它的理论上限只有 **0.2244**（见 F-14 算式）。当前决策实测 `intents=[seek_water 0.90, seek_food 0.90, rest 0.8045]` → 白天返回 `not_chat_intent`；夜间 `quiet_hours`。
7. **同一刻两个门给出相反判词。** engine 返回 `would_act=True / "eligible"`，policy 返回 `allow=False`（08:15 与 22:45 均复现）；两处静默窗还不同：engine `23–8`（`initiative_engine.py:260`），policy `22.5–8.5`（`initiative_chat_policy.py:16-17`）。
8. **面板 / 行为策略 / 语音是三套口径。** life_state 里没有 `irritability/dominance/loneliness/clinginess/happiness/sadness`，面板用默认值显示（0.2 / 0.5 / 0.25 / 0.4 / 0.0 / 0.0），语音现算（0.243 / 0.463 / 0.343 / 0.4475 / 0.436 / 0.307）；面板 energy 读存值 0.174，语音按递质算 0.4385；生活面板表情因 hunger=1.0 ≥ 0.62 **永久是 `exp07_drool`「馋得流口水」**（`lifeviz/server.py:157-158`）。
9. **记忆召回没有时间/重要性维度，只看词法分。** `memory_recall.py` 全文件 0 处 recency / importance / decay；DB 里 `importance` 15 条全是 0.5、`created_at` 不参与查询；三路 hybrid 里 graph/atoms 两路今天各 0 行。既有 evidence：chain 217/218=99.54%、hybrid 210/218=96.33%；含 LLM 改写 108/108 vs 纯词法 83/108（76.85%）。

> 附带一致性事故：`tests/test_initiative_policy.py:29-33` 的 `test_stale_state_is_blocked` **现在必失败**——`MAX_STATE_AGE=0` 后 `decide()` 对该用例返回 `{'allow': True, 'reason': 'state_driven'}`（F-24）。

---

## 1. 范围、方法与边界

**审的模块**（逐模块三问：目的 / 依据 / 现状离目的多远）：

| 层 | 文件 |
| --- | --- |
| 情绪 | `runtime/fish_runtime/lifekernel/mood_prompt_core.py`（1262 行）、`code/lifeviz/server.py`（展示口径）、`code/video/server.py:1612-1720`（通话情绪增量） |
| 生理/代谢 | `lifekernel/life_tick.py`、`lifekernel/metabolism_budget.py`、`life_state.json`（169 字段）、`code/houseviz/server.py`（自主动作） |
| 主动性 | `initiative_engine.py`、`initiative_chat_policy.py`、`initiative_bridge.py`、`proactive_state.py`、`behavior_arbiter.py`、`outcome_tracker.py`、`proactive_outcome.py`、`standalone_webchat.py`（`_proactive_loop`） |
| 记忆 | `memory_recall.py`、`chat_context.py`、`standalone_webchat._recall/_recall_fast`、`code/lab/memory_brain/companion_brain.py`、`dsh-plugin/lysmor-companion/tests/recall_*`、`tests/test_memory_recall.py` |
| 其他 | `contracts.validate_intention`、`code/lab/hands/play_policy.py`、`_pick_target` 条数、`derive_open_loop` |

**方法**：静态读码 + 纯函数复算（`integrate/evaluate/decide/_derived/_affect/_labels` 都是纯函数或只读，未落盘）+ 只读 SQL + 既有 evidence 文件核对。**没有**做运行时注入、没有改配置、没有跑会写入的测试。

**证据分级**：本报告每条结论标来源；凡「未跑」的写「按纯函数复算」；凡「文档说」而代码没印证的不采用。

---

## 2. 情绪（F-01…F-06）

### F-01 两套 PAD：说话的这套不接时间，接时间的那套不说话

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-01** |
| 模块 | `lifekernel/mood_prompt_core.py:459-567`（`_derived`）｜`lifekernel/life_tick.py:75-110`（`integrate`）｜`lifekernel/standalone_prompt.py:50-61` |
| 目的（人话） | 她此刻的「底色」应该只有一份：说话、面板、主动决策都读它，并且它随真实时间变化。 |
| 依据 | research-c §1.6（结构图：PAD 是唯一连续主状态）、§3.1.2（PAD + 递质只当基线与缩放）、§3.1.6（读时按墙钟积分） |
| 当前实现 | ① 说话：`_derived()` 从 dopamine/oxytocin/cortisol/serotonin/noradrenaline/glucose/thirst/hunger/… 现算 `valence, energy, clinginess, irritability, loneliness, dominance`，**不读 `state["valence"]`，也不读 `state["energy"]`**（唯一读到 energy 的是 `:930` 的「别写得比身体精神」硬约束）。② 落盘：`life_tick` 对 `valence` 做时间衰减，但没人把它喂回 `_derived`。③ 递质字段（`dopamine 0.44 / oxytocin 0.62 / cortisol 0.22 / serotonin 0.60 / noradrenaline 0.30`）只在 seed/历史里出现过，全仓**无写入者**。 |
| 差距/风险 | 实测（纯函数）：`integrate` 后送进 `_derived`，dt=0/+6h/+24h/+72h/asleep8h 五组结果完全相同 `valence=0.0674, energy=0.4385, dominance=0.4630`；面板显示 `energy=0.174, valence≈0`。**同一时刻三个「valence/energy」**：存值 0.0000 / 语音 0.0674、存值 0.1737（→0）/ 语音 0.4385。这就是 research-c §3.1.7 的「一条直线」危险区（24h 内 P 不动 0.05 以上）。 |
| 最小验证方案（只读） | 1) `grep -n 'state.get("valence")\|state\["valence"\]' runtime/fish_runtime/lifekernel/mood_prompt_core.py` → 无输出<br>2) `LYSMOR_DATA_DIR=data py -3 -c "import json,sys;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import life_tick as lt;s=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));s['last_update']=0;[print(k, lt.integrate(dict(s), 1797400000)[k]) for k in ('hunger','thirst','energy','valence')]"` |
| 建议 | 定一个**单一 PAD 源**：要么 `life_tick` 输出 PAD 并由 `_derived` 直接读取（推荐，符合 §3.1.6 读时积分），要么让 `_derived` 只做「基线」，由事件 ΔPAD 叠在上面。禁止两套并行。 |

### F-02 缺「事件 → 评价 → ΔPAD」：情绪没有来由

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-02** |
| 模块 | `mood_prompt_core.py:459-567`（全文件无 appraisal）｜`code/video/server.py:1622-1667`（`CALL_AFFECT`）｜`initiative_engine.compute_appraisal` 只服务意图 |
| 目的（人话） | 一句夸奖该让她当下高兴一点，一句凶该让她烦一点——但只能推一点，且会自己回去。 |
| 依据 | research-c §1.2（事件→评价→ΔPAD，两层不可互替）、§3.1.3（八字段评价 + 单条上限 `|ΔP|≤0.20`）、§3.1.5（锁存/饱和/道歉递减） |
| 当前实现 | ① 聊天侧情绪**完全不影响任何状态**：`note_call_emotion()` 只改进程内全局 `CALL_AFFECT`（dopamine/oxytocin/cortisol/serotonin/noradrenaline 的小增量），半衰期 240s（`CALL_HALF_LIFE`），且**进程重启即归零**；它只喂 `call_reaction()` 的表情。② 落盘侧：没有任何写入者会因一句话改 `angry/fear/valence`；`negative_heat/positive_heat` 在 `mood_prompt_core` 被读（`:586, :763`），全仓 0 写入者。③ `compute_appraisal()`（`initiative_engine.py:211-230`）只算 `social_deficit/unfinished_tension/fatigue/pain_load` 给意图用，不回写情绪。 |
| 差距/风险 | 0 条「对话 → ΔPAD」写入路径；0 处 `appraisal` 出现在情绪模块（`grep -c appraisal mood_prompt_core.py` = 0）。后果：她对「被夸/被凶」的反应只活在一通视频的 4 分钟内，且**同一句凶话在第 2 次、第 3 次没有任何递减/锁存**（research-c §3.1.5 明确要求）。 |
| 最小验证方案（只读） | 1) `grep -n 'appraisal' runtime/fish_runtime/lifekernel/mood_prompt_core.py` → 0 行<br>2) `grep -rn '"positive_heat"\] *=\|"negative_heat"\] *=' --include=*.py runtime code` → 无输出<br>3) `grep -n 'CALL_HALF_LIFE\|CALL_AFFECT = ' code/video/server.py` → 1622-1624 |
| 建议 | 按 §3.1.3 落一个最小事件评价器（relevance/congruence/importance/agency/coping 五字段→ΔPAD，硬上限 0.20/0.25/0.20），写入 `life_tick` 的落盘基线；先把「一句话能改一点、但翻不动」做出来，反刍/锁存可以后置。 |

### F-03 回稳目标错 + valence 符号被钳掉（1 行 bug）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-03** |
| 模块 | `lifekernel/life_tick.py:104-106`（valence）、`:68-72`（`_decay`）、`:28-35`（基准半衰期） |
| 目的（人话） | 情绪随时间「回到她平时的基线」，不是「回到 0」；负性情绪必须能是负的。 |
| 依据 | research-c §3.1.4（`X(t+dt)=X_base+(X(t)−X_base)·2^(−dt/t½)`）、§3.1.2（P 基线 ≈ +0.06） |
| 当前实现 | `_decay(level, t_half, dt) = _clamp(level * 0.5**(dt/t_half))`，`_clamp` 默认 `lo=0.0, hi=1.0`；valence 分支同样 `_clamp(...)`。即：**负 valence 一律变 0，且所有情绪衰减到 0 而不是基线**。 |
| 差距/风险 | 复算：输入 `valence=-0.6`、任意 dt → 输出 `0.0`（符号丢失，不可恢复）；当前存值 `4e-06` 正是被反复钳过的残留。影响面：`initiative_engine.compute_drives.valence`（`:194` 还专门用 `max(-1,min(1))` 兜了一圈，但上游已经没负数了）→ `social_deficit` 的 `0.12*(1−valence)` 永远取 0.12 满额；面板「情绪效价」永远 ≥0。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import json,sys;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import life_tick as lt;s=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));s['valence']=-0.6;s['last_update']=1797400000;print(lt.integrate(s,1797400060)['valence'])"` → `0.0` |
| 建议 | 1 行：valence 支路改为 `_clamp(v, -1.0, 1.0)`；并把衰减目标从 0 改成「基线」（基线可由 F-01 的单一 PAD 源提供；没有就先取 0.06，别用 0）。 |

### F-04 半衰期乘子写了，但 importance/rumination 永远是常数

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-04** |
| 模块 | `life_tick.py:58-65`（`half_life`）、`:98-100`（取参）｜`life_state.json`（无 `importance`/`rumination` 键） |
| 目的（人话） | 同样是被冒犯，「很重要的事」该气更久，「反复想」该拖更久。 |
| 依据 | research-c §0 发现 2 / §3.1.4（重要性与反刍几乎解释一半时长方差；必须乘法修正） |
| 当前实现 | 公式本身**是对的**：`base × (0.6+0.8·imp) × (1+0.8·rum) × (1.4−0.8·res)`；但 `state.get("importance", 0.6)`、`state.get("rumination", 0.5)` 在活状态里都是 `None`（键不存在），所以**每一项都用默认值**。实测：`half_life('sadness')=5944s`、`anger=2123s`、`irritability=1274s`——即「按情绪类型取常数 × 固定 1.512」，退化成 research-c 明确反对的形态。`trait_resilience=0.58` 在活状态里存在，与 traits.json 一致（这点没漂移）。 |
| 差距/风险 | 乘子存在但不可变：0 个事件能改变 `importance`，0 个反刍状态能改变 `rumination`。research-c §3.1.4 举例 sadness 有效半衰期 6200s，现算 5944s（差 −4%，主要是 resilience 项 `1.4−0.8·0.58=0.936` vs 研究式 `0.85+0.3·0.42=0.976`）——**量级对齐、机制空转**。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import life_tick as lt;print({k:round(lt.half_life(k)) for k in lt.BASE_HALF_LIFE})"`；再 `py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print('importance' in d, 'rumination' in d)"` → `False False` |
| 建议 | 先补「谁写 importance/rumination」：重要性取事件评价的 `importance`；反刍给 0.4–0.8 初值并按 `exp(−t/10800)` 衰减（§3.1.4 给了时间常数）。写不出这两项就别在报告里宣称「已按研究做乘法修正」。 |

### F-05 标签/表情/面板三套口径；表情被饥饿永久劫持

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-05** |
| 模块 | `mood_prompt_core.py:568-680`（`_labels`，阈值 0.40、最多 3 标签）｜`code/lifeviz/server.py:105-141`（`FACE_BY_LEVEL` 31 档）、`:144-205`（`pick_expression`） |
| 目的（人话） | 她心里的「底色」和脸上的「这一张脸」应该是同一件事的两种表达，面板不能显示一份、嘴说另一份。 |
| 依据 | research-c §1.1（离散标签只在输出时计算，不作为主存储）；新增：PAD→面部表情参数是可做的（§7 URL-5）；ALMA 的分层（§7 URL-6） |
| 当前实现 | 标签由 `_labels` 用 21+ 个公式打分、阈值 0.40、取 top3；表情由 lifeviz 用 `emotion_level`（存的字符串）+ `hunger/thirst` 覆盖 + 一串阈值挑一张；面板的派生量（irritability/clinginess/loneliness/dominance/happiness/sadness）在 life_state **没有键**，于是走 `.get(key, default)` 的常数默认。 |
| 差距/风险 | ① 面板 vs 语音：`irritability 0.2 vs 0.243`、`clinginess 0.4 vs 0.4475`、`loneliness 0.25 vs 0.343`、`dominance 0.5 vs 0.463`、`happiness 0.0 vs 0.4362`、`sadness 0.0 vs 0.3074`。② 表情：`hunger=1.0 ≥ 0.62` → `pick_expression` 在 `:157` 直接 return `exp07_drool`，**永远轮不到情绪脸**；面板每帧都在说「饿了，馋得流口水」。③ `:195-205` 是 return 之后的死代码（困/味觉兜底永不执行）。④ 标签阈值 0.40 无依据（research-c 未给标签阈值；属实现约定）。 |
| 最小验证方案（只读） | 1) `grep -n 'hunger >= 0.62' -A 2 code/lifeviz/server.py`；2) `LYSMOR_DATA_DIR=data py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print(d['hunger'], d.get('irritability'), d.get('happiness'))"` → `1.0 None None`；3) `curl -s http://127.0.0.1:8005/api/state`（只读 GET）看 `irritability` 是否 0.2 |
| 建议 | 面板改为「调 `_derived()` 现算」或把派生量落盘（一个源）；表情优先级改为「情绪 > 生理」，且饥饿只在 `emotion_level=平静` 时生效；删死代码。 |

### F-06 PAD 量纲不一致（D 用 −1..1）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-06** |
| 模块 | `mood_prompt_core.py:562-566`（dominance `_clamp(..., -1.0, 1.0)`）、`:1230`（PAD 打印） |
| 目的（人话） | 三个维度都得能被同一套阈值/图表/模型解释，不能一个维度的 0.5 是「中性」另一个维度的 0.5 是「偏高」。 |
| 依据 | research-c §3.1.2（P∈[−1,1]、A∈[0,1]、D∈[0,1]） |
| 当前实现 | valence clamp −1..1、energy clamp 0..1、dominance clamp **−1..1**；公式 `0.5+0.35(d−0.5)−0.3(c−0.2)+0.2(s−0.65)` 天然落在 0.2~0.8，几乎不会为负，但量纲声明是 −1..1。 |
| 差距/风险 | 打印成 `掌控 +0.46`，与 A 的 `0.44` 不同量纲；下游若按 0..1 判「低掌控 <0.35」会把 0.2 误判。属低危一致性债。 |
| 最小验证方案（只读） | `grep -n 'dominance = self._clamp' -A 4 runtime/fish_runtime/lifekernel/mood_prompt_core.py` |
| 建议 | 统一 D 到 0..1（或统一下游全部按 −1..1），并在 prompt 里标注量纲。 |

---

## 3. 生理 / 代谢（F-07…F-11）

### F-07 代谢速率与 research-c §3.2.2 不一致（差 1.5–2.4 倍）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-07** |
| 模块 | `lifekernel/life_tick.py:36-41`（`HUNGER_PER_HOUR=0.040`、`THIRST_PER_HOUR=0.060`、`ENERGY_PER_HOUR=0.0125`） |
| 目的（人话） | 她的日内曲线要像一天：约两餐饿一次、约 6 小时喝一次、16 小时醒着会累。 |
| 依据 | research-c §3.2.2 常数表：hunger **+0.060/h**、thirst **+0.080/h**、energy **−0.030/h**、睡眠 energy **+0.115/h** |
| 当前实现 | hunger 0.040/h（−33%）、thirst 0.060/h（−25%）、energy 0.0125/h（**−58%**）。注释自认「≈0.30/天」，与研究 0.48/16h≈0.72/天 差一倍多。 |
| 差距/风险 | 复算：hunger 0.05→0.60 需 **13.75h**（研究 9.17h，差 +4.6h）；thirst 0.15→0.55 需 **6.67h**（研究 5.0h）；energy 一天只掉 **0.30**（研究 0.72）。后果：饿/渴阈值到得更晚、精力阈（≤0.30）反而更容易被慢慢拖到（因为无回补，见 F-08）。 |
| 最小验证方案（只读） | `grep -n 'HUNGER_PER_HOUR\|THIRST_PER_HOUR\|ENERGY_PER_HOUR' runtime/fish_runtime/lifekernel/life_tick.py`；`py -3 -c "print((0.60-0.05)/0.040,(0.55-0.15)/0.060,0.0125*24)"` → `13.75 6.6667 0.3` |
| 建议 | 二选一并写进注释：要么改用 research-c 的 0.060/0.080/0.030（小时级更接近真人），要么明确「我们是 0.7 倍慢速世界」并同步改所有阈值（0.60/0.55 等），别两套混用。 |

### F-08 只有消耗没有回补：睡 8 小时会更累

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-08** |
| 模块 | `life_tick.py:88-95`（asleep 只把系数降到 0.6/0.8，**仍是减**）｜全仓无 restore 写入｜`metabolism_budget.py:1-9`（自述不接入）｜`code/houseviz/server.py:735-767`（写 `fridge_meal/water_drink` 事件） |
| 目的（人话） | 她自己去吃、喝、睡之后，指标要真的回去；否则「她此刻的状态」永远是「快饿死 + 快渴死 + 精疲力尽」。 |
| 依据 | research-c §3.2.2 回补量（一餐 hunger−0.50、一杯水 thirst−0.40、睡 8h energy +0.115/h、sleep_pressure 指数清到 ~0.1）、§3.2.5（自养，自己解决，不向人要） |
| 当前实现 | ① `integrate` 里 `asleep=True` 时 `energy_k=0.60`，仍然 **减** `ENERGY_PER_HOUR`；没有任何 `+0.115/h` 分支。② 全仓搜 `["hunger"] = / ["thirst"] = / ["energy"] = / ["asleep"] =`：只有 `life_tick.py:93-95` 三行（加/加/减）和 `metabolism_budget.py`（未接入）；**0 处回补**。③ houseviz 走到冰箱/饮水机时写 `{"type":"fridge_meal"|"water_drink"}` 到 `data/state/mood_events.jsonl`（现 3 条 water_drink），但 `mood_events` 全仓只有写方（webchat/outcome_tracker、video、houseviz），**0 个读方**。 |
| 差距/风险 | 复算：睡 8h，energy `0.174 → 0.114`（应升到 1.0）；hunger/thirst 在 1.0 顶格不动（无减）。活状态已被顶死：`hunger=1.0, thirst=1.0, energy=0.1737`；再推 24h，energy 到 `0.0`，此后 `rest` 意图永远成立（`energy<=0.30`）。这是「一条直线 = 冻结」的反向版本：所有阈值都停在边界值上。 |
| 最小验证方案（只读） | 1) `grep -rn '\["hunger"\] *=\|\["thirst"\] *=\|\["energy"\] *=' --include=*.py runtime code | grep -v fish_runtime.bak`<br>2) `wc -l data/state/mood_events.jsonl` → 3<br>3) `grep -rn 'mood_events' --include=*.py runtime code` → 只有写方 |
| 建议 | 在**唯一写者** `_life_state_tick` 里加一个「事件消化」步骤：读 `mood_events.jsonl` 未消费行 → `hunger−0.50 / thirst−0.40 / sleep 回补` → 原子落盘 → 记录游标（或按时间窗去重）。这同时修好「她自己去喝水」的闭环。 |

### F-09 sleep_pressure 与 asleep 无生产者：她永不睡，`asleep` 门永不触发

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-09** |
| 模块 | 全仓（`grep -rn sleep_pressure --include=*.py runtime code tests` → **0 条**）｜`initiative_chat_policy.py:52`（`asleep` 门）｜`life_state.asleep=false`（seed） |
| 目的（人话） | 困了要睡；睡着时不许发消息；睡完精力回来。 |
| 依据 | research-c §3.2.2（sleep_pressure +0.060/h 醒、−0.130/h 睡，0.90 必睡）、§3.2.3（≥0.90 直接 asleep，主动全禁）；新增：睡眠稳态是「醒时指数饱和上升、睡时指数下降」（§7 URL-4） |
| 当前实现 | 无 `sleep_pressure` 字段；`asleep` 只有 seed 的 `false`，没有任何代码把它置 true（`mood_prompt_core` 只读、life_tick 只读它算系数、houseviz/video 只读）。`sleep_started_at / wake_after / sleep_choice / sleep_plan / groggy_*` 等 8 个睡眠字段只在 `mood_prompt_core` 出现（读 + DEFAULTS），无写者。 |
| 差距/风险 | 推理链：没有睡眠压力 → 永不困 → 永不睡 → `asleep` 永远 False → policy 的 `asleep` 门、`mood_prompt_core` 的「刚被吵醒」分支、houseviz 的睡觉行为全部是死分支。且 energy 只掉不升（F-08），「累」变成单向耗竭，不是昼夜节律。 |
| 最小验证方案（只读） | 1) `grep -rn 'sleep_pressure' --include=*.py runtime code tests | wc -l` → 0<br>2) `grep -rn 'asleep' --include=*.py runtime/fish_runtime/lifekernel | grep -v 'get(' | head`（确认无赋值）<br>3) `py -3 -c "import json;print(json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'))['asleep'])"` → False |
| 建议 | 加 `sleep_pressure`（醒 +0.060/h、睡 ×exp(−0.130·h)），≥0.90 置 `asleep`；睡眠期间 energy 用 `+0.115/h`（与 F-08 同一处）。这是让 `asleep` 门从死代码变成真门的最小改动。 |

### F-10 提示词教她向用户索要食物/水（红线）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-10** |
| 模块 | `mood_prompt_core.py:874-884`（hunger：“可以主动跟爸爸说饿了、想吃加餐”）、`:1177-1190`（thirst：“可以主动要水喝，甚至有点急”） |
| 目的（人话） | 饿了渴了是她自己的事（家里有冰箱和水机）；语气可以受它影响，但不能变成向阿澈要东西。 |
| 依据 | research-c §0.1 发现 1、§2.4 硬红线 2、§3.2.5（生理需求**不生成**向用户索取；唯一允许是「本来就有由头时顺带陈述」）、§1.5（生理是乘子不是事件源） |
| 当前实现 | 两个分支按 `hunger>0.82` / `thirst>` 阈值**直接写进 style 指令**，让模型「主动说饿了/主动要水喝」。活状态 hunger=thirst=1.0，实测 prompt 里两句都在（`standalone_prompt.build_prompt` 输出中定位到这两段）。 |
| 差距/风险 | 与红线正面冲突且**每轮触发**：hunger 1.0、thirst 1.0 是 100% 命中。用户侧观感 = 「角色在跟我要饭」，正是 Replika role-taking / HBS needy 语言的高惩罚区。评：这不是「语气稍微受影响」，是把生理变成了索取话术模板。 |
| 最小验证方案（只读） | 1) `sed -n '874,884p;1177,1190p' runtime/fish_runtime/lifekernel/mood_prompt_core.py`<br>2) `LYSMOR_DATA_DIR=data py -3 runtime/fish_runtime/lifekernel/standalone_prompt.py --state data/lifekernel/state/life_state.json --json`（看 len/sha；再在 Python 里 `p.find('想吃加餐')`）<br>3) `py -3 -c "import json;print(json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'))['hunger'])"` → 1.0 |
| 建议 | 删除这两处「主动说/主动要」，改成：① 只陈述（「我刚去倒了杯水」）；② 更少主动、更短回复（§3.2.5 的 k_neg 方向）；③ 真要提，只在「本来就有由头」时顺带一句。若保留阈值，先把 F-08 的回补修好，别让 hunger 常年 1.0。 |

### F-11 169 字段里 160 个没有写入者：伪精细 / 只算不用

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-11** |
| 模块 | `data/lifekernel/state/life_state.json`（169 业务字段）｜唯一写者 `standalone_webchat.py:706-733` → `life_tick.integrate`｜读方 `mood_prompt_core`（40+ 字段）、`code/lifeviz/server.py`、`code/hub/server.py:166`、`code/lab/hands/play_policy.py` |
| 目的（人话） | 每个字段要么有生产者（会变），要么就别让她「感觉到」它；不能拿一堆出厂默认值假装实时身体。 |
| 依据 | research-c §3.2.1（状态要有理由地变化）、§3.2.4（24h 曲线不能是直线）、§3.1.7（冻结/直线是危险区） |
| 当前实现 | 写入者只有一个；本次触及 10 键（含 `_tick`），**160 键零写入**。按引用分布：**67 个键只出现在 `mood_prompt_core.py`**（schema + 读）；**58 个键只再多出现在 1 个展示文件**（lifeviz 或 houseviz）；剩余 44 个跨 ≥3 文件。典型：`stomach/gut/bowel/bladder/glucose/insulin/adenosine/core_temp/fever/cytokines/pain/cramps/estrogen/progesterone/dream*/scar*/obsessions*/sick_*/flashback/homeostasis/grogginess…` 全是 0 生产者。 |
| 差距/风险 | 提示词把这 40+ 个「默认值」当实时信号使用并翻译成身体感受（`:896-967`：`if mel>=0.55 / if glu<0.38 / if adp…`），于是出现「稳定的假细节」：`glucose=0.65` 永远不低、`pain=0` 永远不疼、`cramps=0` 永远不经痛。面板也照读默认（见 F-05）。这不是「精度不够」，是**把常量当动态**：用户看到/听到的「身体」有 40 个维度永远不变，剩下 4 个维度（饿/渴/累/负性情绪）单向饱和。 |
| 最小验证方案（只读） | 1) `py -3 -c "import json;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));print(len(d))"` → 170<br>2) `grep -c 'DEFAULTS' runtime/fish_runtime/lifekernel/mood_prompt_core.py`（DEFAULTS 是 schema，别把「出现」误当「生产」）<br>3) 见 §10 的 field-usage 一段脚本（只读） |
| 建议 | 二选一，别中间态：**A** 恢复生产者（每个维度一个小 tick/事件，至少让 sleep/cycle/sick/pain 动起来）；**B** 明确「冻结字段」并停止在 prompt/面板里消费（或标「历史/回忆」语义）。当前是「B 的成本 + A 的叙事」，最耗信任。 |

---

## 4. 主动性（F-12…F-17）

### F-12 参数已按 research-c 落地（正面对齐），但注释引用有偏移

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-12** |
| 模块 | `initiative_chat_policy.py:16-24` |
| 目的（人话） | 一天最多一条、两条隔 4 小时、半夜别发、刚说完话别插嘴。 |
| 依据 | research-c §3.3.3 参数表 + §2.2（YouGov 6% / Pi 每日 1 条 / InterruptMe 4h） |
| 当前实现 | `MAX_PER_DAY=1`、`MIN_PROACTIVE_GAP=14400`、`MIN_USER_ACTIVE_GAP=1800`、`QUIET_START=22.5, QUIET_END=8.5`、`MAX_STATE_AGE=0.0`（关闭年龄拒绝，读时积分替代）——**这四项与建议一致**（相比 research-c §3.0 记录的老值 4/1800/300/300 是明显改进）。 |
| 差距/风险 | ① 注释（`:11-15`）把 22:30–08:30 归给 research-c，但 research-c §3.3.2/§3.3.3 写的是 **23:30–08:00** + 首条 ≥08:30、末条 ≤22:30；现码多封 22:30–23:30 这一小时，但早晨 08:00–08:30 反而比建议晚放 30 分钟。② `MAX_STATE_AGE=0` 让 `state_age` 门永不触发，且 record 为空时返回 `reason="asleep"`（`:52`），research-c §3.3.2 要求「不可算」独立命名（`state_uncomputable`）——日志会把「读不到状态」误报成「她睡着了」。 |
| 最小验证方案（只读） | `grep -n 'QUIET_START\|QUIET_END\|MAX_PER_DAY\|MIN_PROACTIVE_GAP\|MIN_USER_ACTIVE_GAP\|MAX_STATE_AGE' runtime/fish_runtime/lifekernel/initiative_chat_policy.py` |
| 建议 | 改对注释；夜间窗口按裁决统一（建议 23:30–08:00，首条 ≥08:30）；读不到状态时用独立 reason，别混进 asleep。 |

### F-13 门控链缺 3 项：内容合格 / 退让阶梯 / 生成后自检

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-13** |
| 模块 | `initiative_chat_policy.py:35-68`（7 步）｜`behavior_arbiter.py:49-97`（软权重）｜`standalone_webchat.py:775-790`（直接发） |
| 目的（人话） | 发之前要问：这条有由头吗？在索取吗？引用了她不该知道的吗？发出去之后没人理要不要退？ |
| 依据 | research-c §3.3.2（10 步门，含 8 内容合格、10 生成后自检）、§3.3.4（禁发词/锚点/问号配额）、§3.3.5（cool_1/silent_48/silent_7d/dnd） |
| 当前实现 | 实际门 = 可算（已弱化）→ 醒着 → 静默 → 日预算 → 间隔 → 用户刚说话 → `potential_action` → `intent in CHAT_INTENTS`。**没有**：内容锚点检查、禁发词、问号配额、长度、"给还是要"自检；**退让**只有 `behavior_arbiter` 的软权重（`(1−0.18·ignored)`，下限 0.25），不是硬阶梯。`grep 'cool_1|silent_48|silent_7d|dnd'` → 0 命中。 |
| 差距/风险 | 内容层 0 实现：一旦真发出消息，只有 `_proactive_prompt/_proactive_context` 的自由生成 + 事后 `_clean`，没有任何「这条不合格就别发」的闸。退让侧：ignored 只降权不静默，而 §3.3.5 要求 2 连未回 → 48h、3 连 → 7 天。当前因 F-14 实际发不出，这条缺口被「死锁」掩盖了；修好 F-14 后会立刻暴露。 |
| 最小验证方案（只读） | 1) `grep -rn 'cool_1\|silent_48\|silent_7d\|dnd' --include=*.py runtime/fish_runtime/lifekernel` → 空<br>2) `grep -n 'def decide' -A 30 runtime/fish_runtime/lifekernel/initiative_chat_policy.py`（数：8 步） |
| 建议 | 先加**硬拒绝**（禁发词 + 无锚点不发 + 关于"没回"永不发），再加退让状态机（放 `proactive_state.json`），最后才做内容打分。 |

### F-14 主动性结构性死锁：chat intents 永远不产生（实测 0 条）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-14** |
| 模块 | `initiative_engine.py:284-292`（seek_connection 阈值）、`:181-204`（drives 缺 loneliness/clinginess 写入）、`:329-344`（按 max urgency 选 chosen）｜`initiative_chat_policy.py:24,62-67`（CHAT_INTENTS 过滤）｜`behavior_arbiter.py:68-83`（只收 CHAT_ACTIONS） |
| 目的（人话） | 她应该「偶尔、有理由地」想起阿澈并开口一次——不是永远开口，也不是永远不开口。 |
| 依据 | research-c §3.3.1（成功标准是「不被讨厌」，不是被回复）、§3.3.2（门槛链）、§3.3.3（日上限 1） |
| 当前实现 | ① `seek_connection` 门槛 `social_deficit ≥ 0.55`；`social_deficit = 0.42·lonely + 0.28·clingy + 0.12·(1−valence) + 0.10·dependence + 0.08·warmth`。但 `loneliness/clinginess` 在 life_state **没有键**（drives 取默认 0）。上限：valence 0→1 时 `0.12+0.10·0.42+0.08·0.78 = 0.2244`；valence=1 时 `0.1044`。**永远 <0.55**。② `continue_topic` 只在「最后一条是她的消息且以 ？/吗/呢 结尾」时才可能（`derive_open_loop:128-151`）。③ 需求类 intent 的 urgency `0.35+0.55·drive`，hunger/thirst=1.0 → **0.90**，永远压过 chat；chosen 取 max → `seek_water`；policy 见 `kind not in CHAT_INTENTS` → 拒绝。 |
| 差距/风险 | 实测（只读复算）：`intents=[('seek_water',0.9),('seek_food',0.9),('rest',0.8045)]`；白天 10:30 → `{'allow': False, 'reason': 'not_chat_intent', 'intent': 'seek_water'}`；审计时刻 22:42 → `quiet_hours`。**主动聊天概率 = 0**，而且不是「阈值调紧」，是输入缺字段 + 需求轨压过聊天轨的双重结构问题。另外 arbiter 拿到的 intents 里没有 CHAT_ACTIONS → `candidate_weights` 只剩 `stay_silent`（当前 silent=0.8159），必然静默。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys,json;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import initiative_engine as ie;r=ie.evaluate(ie.build_input());print([(i['intent_kind'],i['urgency']) for i in r['intents']], r['appraisal']['social_deficit'])"` → 见上；再跑 `proactive_state.engine_decision`（白天时间戳）看 reason |
| 建议 | ① 给 `compute_drives` 补可写的 lonely/clingy（现算或落盘），先把 social_deficit 的**可达上限**抬到阈值之上；② 「需求轨」与「聊天轨」分开排序：chosen 不应被 seek_water 顶掉（policy 已按 CHAT_INTENTS 过滤，engine 仍把它记为 chosen/potential_action，是错位）。①+②合计约 10 行，但涉及阈值标定，建议和 §9-5 一起定。 |

### F-15 双门 / 双静默窗：同一刻给出相反判词

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-15** |
| 模块 | `initiative_engine.py:260`（`quiet_start=23, quiet_end=8`，小时粒度）｜`initiative_chat_policy.py:16-17`（22.5/8.5）｜`initiative_engine.py:329-330`（`potential_action`）｜`initiative_bridge.py:116-118`（takeover 门用 300s stale） |
| 目的（人话） | 一个动作只该有一个「能不能做」的判词；两个门必须同源同窗口。 |
| 依据 | research-c §3.3.2（单一门槛链）、§3.1.6（新鲜度定义要统一） |
| 当前实现 | engine 自己算 `potential_action`（含 23–8 静默、asleep），policy 再算一遍（22.5–8.5 + 预算 + 间隔）；两者窗口不同、粒度不同（小时 vs 半小时）。另外 `initiative_bridge.gate()`（takeover 模式）仍用 `age>300 → stale_state`，与 `MAX_STATE_AGE=0` 的决策相反。 |
| 差距/风险 | 复算：08:15 → engine `potential_action=True, would_act=True, "eligible"`；policy `allow=False, quiet_hours`。22:45 同样。日志/面板若信 engine 的 `would_act`，会以为「她本来能发但没发」，实际是 policy 驳回——排障时会查错方向。takeover 门更狠：状态 300s 没被写就整段封禁，正是 research-c §0 说的「把后台有没有推进当成状态是否可信」。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys,time,os;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import initiative_engine as ie,initiative_chat_policy as p;now=time.mktime((2026,12,10,8,15,0,0,0,-1));r=ie.evaluate(ie.build_input(),now=now);print(r['potential_action'],p.decide(r,now=now))"` |
| 建议 | engine 只产「事实」（drives/intents/urgency），删掉它自己的 quiet/asleep/potential_action 判定，全部交给 policy；`initiative_bridge.gate` 的 300s 与 `MAX_STATE_AGE` 统一（或直接删）。 |

### F-16 被忽略写进情绪（与 §3.3.5 相反）；outcome 默认关且事件无消费者

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-16** |
| 模块 | `proactive_outcome.py:80-91`（IGNORED → sadness +0.04、cortisol +0.03、loneliness +0.02；REPLIED → oxytocin +0.04…）｜`outcome_tracker.py:101-110`（`LYSMOR_OUTCOME_APPLY` 默认 0）｜`:118-155`（600s 判 ignored） |
| 目的（人话） | 没被回，她应该「理解成他在忙」并退让，而不是受伤、记账、下次更委屈。 |
| 依据 | research-c §3.3.5 硬点（退让不是惩罚，**不出现在她的日记/情绪里**，不能把"被忽略"写成委屈来源）、§3.4（回复率按 6h 统计） |
| 当前实现 | ① `feedback(IGNORED)` 明确给 `sadness/cortisol/loneliness` 增量——把「被忽略」变成情绪事件，正是 §3.3.5 禁止的内疚诱导燃料。② 默认 `LYSMOR_OUTCOME_APPLY=0`，所以只写日志不落状态；即便设 1，也只是写 `mood_events.jsonl`（`_write_apply_event`），而该文件**0 读方**（F-08）。③ 判定窗口 600s，与 §3.4 的 6h 观察窗不一致。 |
| 差距/风险 | 语义反了（惩罚式反馈），且双保险都关着：默认不应用 + 应用了也没人消费。等于「研究结论被写进代码又被两层开关关掉」，只有日志里存在。若有人为了「让她有反应」把 `OUTCOME_APPLY=1` 并补上消费者，会立刻把「被忽略 → 委屈」这条伤害路径点亮。 |
| 最小验证方案（只读） | 1) `sed -n '67,99p' runtime/fish_runtime/lifekernel/proactive_outcome.py`<br>2) `grep -n 'LYSMOR_OUTCOME_APPLY' runtime/fish_runtime/lifekernel/outcome_tracker.py`<br>3) `grep -rn 'mood_events' --include=*.py runtime code | grep -v 'open(' `（确认无读方） |
| 建议 | 把 IGNORED 的反馈从「情绪增量」改成「行为权重 + 退让状态」（chat ×0.75、silent ×1.2 可留，sadness/cortisol/loneliness 删）；窗口按 §3.4 用 6h 统计、600s 只做「本轮是否被接上」。 |

### F-17 仲裁器参数无依据 + 当前退化

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-17** |
| 模块 | `behavior_arbiter.py:49-97`（权重）、`:100-133`（Gumbel+softmax）、`standalone_webchat.py:768-774`（silent 直接 continue） |
| 目的（人话） | 在「现在开口」和「先别说」之间做一个带随机性的选择，避免机械。 |
| 依据 | research-c 未给仲裁器参数（§3.3 只给上限/间隔/内容）；因此这些常数属**实现自由度**，但必须说明「为什么是这些数」。 |
| 当前实现 | `weight = 0.55 + 1.80·urgency`；重复动作 ×0.65；ignored ×`max(0.25, 1−0.18·n)`；`silent = 0.42 + 0.34·(1−social) + 0.16·fatigue + 0.08·min(ignored,3)`；温度 0.55 + Gumbel。 |
| 差距/风险 | ① 无任何标定来源（0 处注释引依据）；② 当前 social=0.2244、fatigue=0.8263 → `silent=0.8159`，而 chat 候选为空 → 选择必然是 stay_silent（确定性静默，不是「随机」）；③ 温度 0.55 在只有单候选时无意义。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys,json;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import initiative_engine as ie,behavior_arbiter as ba;r=ie.evaluate(ie.build_input());print(ba.choose(r,seed=1)['probabilities'])"` |
| 建议 | 把这些常数写成「可标定的先验」并给一个 A/B 观测口径（回复率/撤回率），否则它就是一段没人敢改的魔法数；单候选时短路返回 silent，别假装随机。 |

---

## 5. 记忆（F-18…F-20）

### F-18 召回只有词法分：没有时近度、没有重要性、没有衰减

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-18** |
| 模块 | `lifekernel/memory_recall.py:213-314`（hybrid）、`:116-123`（`_fts_score`）｜`chat_context.py:41-55`（limit=3）｜`dsh-plugin/.../src/index.js:215`（每步注入 3 条） |
| 目的（人话） | 她应该先想起「跟这句话最相关、且还重要」的那几件事，而不是「字面撞上但早已无关」的；久远/琐碎的要淡出。 |
| 依据 | research-c **未覆盖**；本次新调研：`Recency` 每小时 ×0.995 衰减 + `Importance` + `Relevance` 三项合成（§7 URL-1，Park et al. 2023 的口径）；MemoryBank 用 Ebbinghaus 曲线按时间×显著性选择遗忘/强化（§7 URL-2）；遗忘多为检索失败、线索可恢复（§7 URL-3，Tulving & Pearlstone） |
| 当前实现 | 纯词法：① 整句 FTS5 短语，`score = weight·(−rank)/(1+(−rank))`（`_fts_score`，注意做了负 BM25 修正）；② 整句 LIKE 子串固定 `0.4·weight`（`:261`）；③ 词法兜底 `min(0.39, 0.02+0.012·命中字数+0.01·最长词)·weight`（`:291`）；④ 单字兜底 `0.02·weight`（`:310`）。**SQL 只 SELECT `content/rank`，不读 `created_at`、不读 `metadata.importance`**。 |
| 差距/风险 | 0 处 `recency`/`importance`/`decay`；DB 实况：15 条文档、`importance` 全 0.5、`created_at` 有值但不参与排序；hybrid 的 3 路里 `graph_entries_fts`/`memory_atoms_fts` 各 **0 行**（`graph_edges=0, memory_atoms=0`），实际单路。后果：① 两周前的一句「我面试没过」与昨天的「我面试过了」同分；② 15 条时看不出问题，上到 200+ 条会明显「早期记忆不衰减、噪音挤掉正解」；③ 每步注入 3 条，噪声成本 ×每轮。 |
| 最小验证方案（只读） | 1) `grep -n 'recency\|importance\|decay\|created_at' runtime/fish_runtime/lifekernel/memory_recall.py` → 无命中<br>2) `py -3 -c "import sqlite3;c=sqlite3.connect('file:data/livingmemory/livingmemory.db?mode=ro',uri=True);print(c.execute('select count(*),min(created_at),max(created_at) from documents').fetchone())"`<br>3) `py -3 -c "import sqlite3;c=sqlite3.connect('file:data/livingmemory/livingmemory.db?mode=ro',uri=True);print(c.execute('select count(*) from memory_atoms').fetchone(),c.execute('select count(*) from graph_edges').fetchone())"` → `(0,) (0,)` |
| 建议 | 在现有排序上加两项（不需要向量）：`final = lexical × (0.995^age_hours) × (0.5 + importance)`；`importance` 先由来源/事件类型写（对话日常 0.5、约定/纪念日 0.8、创伤 0.9），而不是全 0.5。这就是 URL-1 的可落地最小版。 |

### F-19 召回融合/别名：实现与实测（这块是全仓做得最好的一段）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-19** |
| 模块 | `standalone_webchat.py:270-360`（`_RECALL_ALIASES`、`_recall`、pin 规则、`_RECALL_MIN_SCORE=0.4`）｜`:403-428`（`_recall_fast`）｜探针 `dsh-plugin/.../tests/recall_{eval,fusion_probe,llm_eval}.py`、`recall-alias.test.mjs` |
| 目的（人话） | 用户说「在不在」也要能召回「她：在呢」这类口语原话；精确命中不能被改写词挤掉。 |
| 依据 | research-c 未覆盖；本次新调研 URL-1/URL-2/URL-3（相关性为主、线索可恢复 → 同义改写是「给线索」，方向正确） |
| 当前实现 | 原句召回不行时（最高分 <0.4）用「确定性别名 7 组 + LLM 关键词」再召回，**保留原始分数**合并；原句最高分项（含并列，最多 2 条）固顶不参与重排；单字别名已移除以免拆词噪声。注入路径走 `_recall_fast`（无 LLM，只别名）。 |
| 差距/风险 | **正面**：既有 evidence 显示有效——chain 217/218=**99.54%**、hybrid 210/218=**96.33%**（`recall-results.json`，2026-12-15T08:16Z）；含 LLM 改写 **108/108=100%** vs 纯词法 83/108=**76.85%**（`recall-llm-after-fix.log`）；融合探针 p_pin1 216/218=**99.08%** > p_chain 214/218（`fusion-probe.log`）。**风险**：① 生产注入路径 `_recall_fast` 无 LLM，等价于 p_pin1 类能力，但只有别名 7 组（覆盖靠手写表）；② `_recall`（带 LLM）只在 `/api/send` 类路径用；③ hybrid 若任一 FTS 表缺失直接抛错（`:241-242`），旧库/新装机可能整条召回失败（`chat_context` 只兜了「库不存在」）；④ 融合权重（0.5 折算已取消、0.39/0.4/0.02 档位）是经验值，无离线标定脚本产出。 |
| 最小验证方案（只读） | 1) `head -3 dsh-plugin/lysmor-companion/tests/evidence/recall/fusion-probe.log`<br>2) `tail -6 dsh-plugin/lysmor-companion/tests/evidence/recall/recall-llm-after-fix.log`<br>3) `py -3 -c "import json;d=json.load(open('dsh-plugin/lysmor-companion/tests/evidence/recall/recall-results.json',encoding='utf-8'));t=d['tiers']['contract']['modes'];print({k:(v['hits'],v['total'],round(v['rate'],4)) for k,v in t.items()})"` |
| 建议 | 把这套探针接进 CI（现在是一次性 evidence 文件）；别名表从「手写 7 组」扩到「按未命中样本自动补」；`hybrid` 缺表降级为「跳过该路并记一次」而不是整条抛错。 |

### F-20 记忆脑：PPR/links 建成即死路；无遗忘/合并；self 叙事用量偏大

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-20** |
| 模块 | `code/lab/memory_brain/companion_brain.py:76-104`（`build_links`）、`:176-209`（`ppr_expand`）、`:240-261`（`expand_for_recall`）、`:265-293`（`_llm`，走 dsh_llm）、`:311-353`（`build_self`）｜`code/tools/nightly_brain.py:101-102` |
| 目的（人话） | 靠「记忆之间的相似/关联」多跳找回没被关键词命中的旧事；并定期把经历压成「我是谁」的一段话。 |
| 依据 | 新调研 URL-2（记忆需要强化/遗忘与整合）、URL-3（线索可恢复）；PPR 的 `alpha=0.55, iters=12, min_sim=0.55, top_k=3` 属实现自由度，**无外部依据** |
| 当前实现 | `nightly_brain` 调 `build_links()`（需要 `data/logs/memory_eval_cache.npz` 向量缓存，embedding 走本地 ollama `bge-m3`）；`load_links`→`expand_for_recall`→`ppr_expand` 是唯一的消费链。`build_self` 生成 `self.json`，被 `code/video/server.py:962` 的 `self_context()` 读进视频通话提示词。 |
| 差距/风险 | ① **PPR 无消费者**：`grep 'expand_for_recall|ppr_expand' --include=*.py` 除自身外 **0 命中**；`data/state/memory_links.db` 不存在 → 链接从未生成成功（缺向量缓存），即使生成也没人读。② 召回侧完全不用 links/PPR（F-18 是纯词法）。③ 无合并/去重/遗忘：只按 `status != archived` 过滤，15 条时无感，长期会线性膨胀。④ `build_self` 一次取最近 6 条让 LLM 写 80–140 字「我是谁」，再截 300 字注入系统提示——用 6 条样本代表一生，且无衰减/可信度，容易放大最近一次情绪的叙事。 |
| 最小验证方案（只读） | 1) `grep -rn 'expand_for_recall\|ppr_expand' --include=*.py runtime code | grep -v companion_brain` → 空<br>2) `ls -la data/state/memory_links.db` → No such file<br>3) `cat data/state/self.json`（看 narrative 长度/内容） |
| 建议 | 要么把 `expand_for_recall` 接进 `_recall`（先补向量缓存 + 缺表降级），要么删掉 PPR 代码，别留「看起来有记忆脑」的死模块；`build_self` 改成「取 N 条 + 按 importance 加权 + 标注时间跨度」，并允许空样本时退化为 summary 而非让 LLM 编。 |

---

## 6. 其他算法点（F-21…F-24）

### F-21 陪玩策略读的也是不存在的字段（默认值驱动行为）

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-21** |
| 模块 | `code/lab/hands/play_policy.py:29-72`（`read_profile`）、`:79-167`（`choose`）｜`code/video/server.py:2433-2439`（注释声称的规则） |
| 目的（人话） | 她一个人在电脑前时，按当时身体/情绪决定「放歌/调小音量/画画/什么都不做」，别做不合时宜的事。 |
| 依据 | research-c §3.2（生理→语气/行为）方向；具体阈值（pain≥0.45、sadness≥0.5、irrit≥0.6、fear≥0.6、fatigue≥0.68…）**无外部依据** |
| 当前实现 | 读 `happiness/sadness/irritability/loneliness` 等——前 4 个在 life_state 里**没有键**，走默认 `happiness 0.4 / sadness 0.1 / irrit 0.2 / lonely 0.2`；`energy` 读存值（0.1737）→ `fatigue=0.826`。 |
| 差距/风险 | 行为选择实际由「耗尽的 energy」+ 常数驱动：当前 `fatigue 0.826 ≥ 0.68` → 永远走「困，安静」分支；`sadness 0.1`/`irrit 0.2` 永远不触发「放歌哄自己/关小声」。这与「按情绪做多样行为」的目的相反（行为退化成单分支）。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import json,sys;sys.path.insert(0,'code/lab/hands');import play_policy as p;d=json.load(open('data/lifekernel/state/life_state.json',encoding='utf-8-sig'));pr=p.read_profile(d);print(pr);print(p.choose(pr))"` |
| 建议 | `read_profile` 改为吃「`_derived` 现算值」或落盘派生量（与 F-05 同一修法）；否则这套策略只是 energy 的单阈值映射。 |

### F-22 回复条数 `_pick_target`：随机权重 + 无依据的规则叠加

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-22** |
| 模块 | `mood_prompt_core.py:681-725` |
| 目的（人话） | 她回消息的条数/长短应该有情绪依据（炸毛时短、黏人时多），而不是每次都一样。 |
| 依据 | research-c §2.3（长度 1–2 句、≤40 字，针对**主动**消息；§1.5 生理影响语气）；本条无直接研究依据 |
| 当前实现 | `random.choices((1,2,3,4), weights=(40,20,28,12))` 先随机，再用 10+ 条硬规则修正（energy<0.35、irrit>0.6、clingy>0.75、fear>0.5、anger>0.5/0.75、grog、tension、obsession、dream_residue…）。 |
| 差距/风险 | ① 权重 (40,20,28,12) 无来源；② 「条数」是生成侧自由度，但 prompt 里写死「这次 2 条左右」这类指令，模型并不真能按条数输出，实测意义有限（不可量化验证）；③ 规则阈值密集且相互覆盖（例如 anger>0.75 → 1 条，但 worry>0.6 → +1，顺序敏感），无单测覆盖（`grep -rn '_pick_target' tests` 0）。 |
| 最小验证方案（只读） | `grep -n 'random.choices((1, 2, 3, 4)' -A 2 runtime/fish_runtime/lifekernel/mood_prompt_core.py`；`grep -rn '_pick_target' tests/ | wc -l` → 0 |
| 建议 | 要么给条数一个可观测目标（例如与「用户回复长度」相关）并标定，要么删掉条数指令只保留「短/长」二值（可验证）；补 3 个单测覆盖边界。 |

### F-23 `derive_open_loop` 的张力公式：只认问号，30 分钟封顶

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-23** |
| 模块 | `initiative_engine.py:128-151` |
| 目的（人话） | 她上一句问了没被回，隔一会儿会想再问一次；普通没说完的话题也应该能续。 |
| 依据 | research-c §3.3.3「同锚点冷却/由头」、§3.3.5「不追」；具体张力公式无依据 |
| 当前实现 | 只有「最后一条 = 她的消息 且 以 ？/?/吗/呢 结尾」才算 open loop；`tension = clamp(age/1800 · importance)`，`importance=0.55`；`unfinished = tension·(0.65+0.35·sensitivity)`；阈值 0.20。 |
| 差距/风险 | ① 无话题模型：普通未完成话题（「我明天要去面试」）完全不进 open loop；② 30 分钟张力到顶 0.55 → 之后再久也不增加（不会「越想越挂念」）；③ 用户一回就清零，没有「回了一半」的中间态；④ 「关于他没回永不发」的安全约束在内容层没实现（F-13），open loop 只提供张力数值，不提供话题文本，生成侧无法判断「这是不是关于他没回」。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys,time;sys.path.insert(0,'runtime/fish_runtime/lifekernel');import initiative_engine as ie;print(ie.derive_open_loop([{'role':'assistant','length':5,'ts':time.time()-3600,'is_question':True}],time.time()))"` |
| 建议 | 要么承认它只是「她刚问过一句」的窄规则（改名/注释写明，别当话题模型），要么接一个最小话题状态（最近 K 轮的主题词 + 是否已闭合）。 |

### F-24 测试与代码漂移：一条必失败的回归 + 关键模块 0 覆盖

| 字段 | 内容 |
| --- | --- |
| 编号 | **F-24** |
| 模块 | `tests/test_initiative_policy.py:29-33`｜`tests/`（无 `life_tick` 测试、无 `_pick_target` 测试） |
| 目的（人话） | 测试应该锁住「现在的正确行为」，否则它只是历史快照。 |
| 依据 | 代码事实：`MAX_STATE_AGE = 0.0`（`initiative_chat_policy.py:23`）+ `if ... float(max_state_age or 0) > 0`（`:46`）= 年龄门永不触发 |
| 当前实现 | 该用例造 `state_age_sec=301`、期望 `allow=False/reason=state_stale`；按纯函数复算（未跑 pytest，避免写入 `__pycache__`）返回 `{'allow': True, 'reason': 'state_driven', 'intent': 'continue_topic'}`。即 **A#1 修复后没人更新这条测试**。 |
| 差距/风险 | 若 CI 跑测试必红（或已被 skip）；更严重的是 `life_tick`（169 字段的唯一积分器、含 F-03 的符号 bug）**0 测试**，`_pick_target` 0 测试，F-08 的回补不存在也没有测试会失败——「没有回补」在测试层面不可见。 |
| 最小验证方案（只读） | `LYSMOR_DATA_DIR=data py -3 -c "import sys,time;sys.path.insert(0,'runtime/fish_runtime/lifekernel');from initiative_chat_policy import decide;now=time.mktime((2026,12,10,12,0,0,0,0,-1));print(decide({'drives':{'asleep':False},'potential_action':True,'chosen_intent':{'intent_kind':'continue_topic'},'state_age_sec':301.0},now=now))"` |
| 建议 | 把这条测试改成「`max_state_age>0` 时拒绝」，再补 3 条 `life_tick` 测试：负 valence 保号、睡 8h energy 上升、hunger/thirst 有回补路径。 |

---

## 7. 本次新调研（只覆盖 research-c 未涉及的三块）

> 抓取方式：`web_search` + `web_fetch`（实际正文命中才引用；抓不到全文的标注）。**不重复 research-c 已覆盖的情绪模型/主动性参数。**

| URL | 证据级别 | 结论 | 落点 |
| --- | --- | --- | --- |
| https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2025.1591618/full | web_fetch 正文命中（含公式描述） | 记忆检索分 = **Recency（每小时 ×0.995 衰减）+ Importance（LLM 打分）+ Relevance（余弦）**；文内明确引 Park et al. 2023 的这套口径 | F-18：召回排序至少缺这三维；当前 0 维（纯词法） |
| https://arxiv.org/abs/2305.10250 | web_fetch 摘要命中 | **MemoryBank** 基于 Ebbinghaus 遗忘曲线，按「经过时间 × 记忆显著性」选择遗忘或强化 | F-18/F-20：缺显式遗忘/强化；当前只增不减 |
| https://garfield.library.upenn.edu/classics1979/A1979HZ32800001.pdf（Tulving & Pearlstone 1966）＋ https://doi.org/10.1037/rev0000538（Rethinking memory impairments: Retrieval failure） | 检索摘要命中 | 遗忘常是**检索失败**（availability ≠ accessibility），合适线索可恢复 | F-19：用同义/别名给线索的方向是对的；F-18 仍缺时间/重要性线索 |
| http://www.scholarpedia.org/article/Sleep_homeostasis | web_fetch 正文命中 | **Process S**：醒时按指数饱和函数上升，睡时按指数下降；慢波活动是它的标记 | F-09：sleep_pressure 必须是双向曲线；当前字段 0 处 |
| https://link.springer.com/chapter/10.1007/978-3-540-74889-2_3 | web_fetch 命中标题/摘要（正文未逐字读） | **PAD 情绪参数 → 面部表情参数（PEP/FAP）** 的合成方法 | F-05：表情可由连续 PAD 生成；当前只按离散 emotion_level + hunger 覆盖 |
| https://alma.dfki.de/papers/aamas05.pdf | 仅检索摘要（web_fetch 30s 超时，**未逐字核对**） | ALMA 把 affect 分三层：**情绪（短时、衰减）/ 心情（中时，PAD 连续演化）/ 人格** | F-01/F-04：应「短时情绪衰减到较长时心情」；当前只有一层且无事件输入 |
| https://doi.org/10.1109/icsmc.2012.6378303 | 检索元数据（未读全文） | 离散情绪 → 维度空间的实证映射 | F-05：标签应是维度状态的输出，现状是面板/语音两套值 |

**没有新调研的部分**：情绪维度模型/评价理论/衰减时长/主动性频率与内容——research-c 已覆盖，直接引用到节，不再上网。

---

## 8. 最该先修的 3 个算法缺口（离目的最远 + 改动最小）

| 优先级 | 缺口 | 为什么是它 | 改动量（估） | 验收信号 |
| --- | --- | --- | --- | --- |
| **1** | **F-10 提示词教她索要食物/水** | 唯一直接踩 research-c 硬红线的项；且活状态 hunger=thirst=1.0 → **每轮 100% 触发**，不是边缘 case | **2 段文案**（`mood_prompt_core.py:877`、`:1180` 及邻近两行） | 用当前 life_state 生成 prompt，断言不含「想吃加餐 / 有点急」；含「陈述式」句子或什么都没有 |
| **2** | **F-14 主动性结构性死锁（0 条）** | 目的「偶尔有理由想起他」当前达成率 **0%**；根因清晰（缺 lonely/clingy 写入 + 需求轨压过聊天轨），改动集中 | **约 10 行**（`compute_drives` 补 2 个驱动；`evaluate` 让 chat 轨独立于需求轨选 chosen；阈值随 §9 拍板） | 白天构造「她刚问过一句且 12h 无人回」的状态，policy 返回 `allow=True, intent=continue_topic`；需求为 1.0 时不再把 chosen 夺走 |
| **3** | **F-03 valence 符号被钳掉（+ 衰减到 0 不回基线）** | 1 行 bug 让「她会不会难过」这个维度永久不可为负；下游 `social_deficit`/面板/play_policy 全部被它污染 | **1 行**（`life_tick.py:104` 改 `_clamp(v,-1.0,1.0)`） | 输入 −0.6 积分后仍为负；24h 后不恒为 0 |

> **紧随其后（第 4 位，不进前三是因为改动 >3 行）：F-08/F-09 生理无回补 + 无睡眠。** 它才是「所有阈值停在边界值」的总根因（hunger/thirst 顶格、energy→0、asleep 永不发生），也是 F-10 的触发源。建议在第 2 个 sprint 做：在唯一写者 `_life_state_tick` 里消费 `mood_events.jsonl`（`fridge_meal→hunger−0.50`、`water_drink→thirst−0.40`、`asleep→energy+0.115/h` + `sleep_pressure` 双向曲线）。

---

## 9. 目的未明确，需人类拍板

1. **169 字段里的 40+ 生理/心理维度要不要继续保留？**（睡眠、经期、梦境、生病、肠胃、执念、伤疤、闪回…）现状：0 生产者，但 prompt 与面板仍在消费默认值并生成「身体感受」。**保留 = 每个维度都要定生产者与参数；删除 = 要同步砍 prompt 与面板字段。** 这不是工程能单方面决定的（涉及人设真实感 vs 维护成本）。
2. **生理参数以哪份为准？** research-c §3.2.2（0.060/0.080/0.030、回补 0.50/0.40/0.115）还是 life_tick 现值（0.040/0.060/0.0125、无回补）？两份「事实」并存，需要一个裁决和一条注释。
3. **情绪表达映射：表情由离散 `emotion_level` 还是连续 PAD 驱动？饥饿是否应该覆盖情绪表情？**（现状：hunger≥0.62 永久 drool，情绪脸永不出现。）
4. **「被忽略」要不要进入她的情绪？** research-c §3.3.5 明确禁止（退让不是惩罚、不能写成委屈来源），但 `proactive_outcome.feedback(IGNORED)` 给了 sadness+0.04 / cortisol+0.03 / loneliness+0.02。删掉=反馈只改行为权重；保留=违反研究结论。需产品/伦理拍板。
5. **主动消息的成功指标是什么？** 代码用「是否被回复」做乘子（REPLIED 提高下次 chat 权重 1.15、IGNORED ×0.75），而 research-c §2.4 软约束明确「不把留存/回复当目标」。是否只保留负反馈（被忽略降权）、去掉回复加权？
6. **记忆「忘什么」的策略**：是否引入时近度/重要性/衰减（新调研 URL-1/2 支持）？引入会改变召回目标（长期陪伴 vs 当前相关），且需要定：`importance` 谁写、半衰期多少、遗忘是「降分」还是「归档」。
7. **她自己去吃/喝/睡的自主闭环要不要恢复？** houseviz 已经写事件（`fridge_meal/water_drink`），但按 `docs/state-ownership.md` 的单写手契约只有 `_life_state_tick` 能写 life_state。要恢复就得决定「谁消费 mood_events、消费游标放哪、失败怎么重放」。
8. **静默时段口径**：代码 22:30–08:30（注释说来自 research-c），research-c §3.3.2/§3.3.3 写 23:30–08:00 + 首条 ≥08:30 + 末条 ≤22:30。以哪个为准（影响 1 小时/天）。
9. **`asleep` 的语义**：research-c 要求「sleep_pressure ≥0.90 自动睡」，但当前 asleep 是 seed 的布尔且无生产者。是她自己决定睡（自主行为），还是由生理压力强制睡？两者对「主动消息全禁」的解释不同。

---

## 10. 未验证 / 限制（别把我没做的事当结论）

- **没有跑 pytest**：F-24 的「必失败」是按 `decide()` 纯函数复算得出，不是 pytest 输出（避免写 `__pycache__`）。同样没有跑 recall 三件套——引用的是仓库自带 evidence（2026-12-15 08:16–16:32），其中 `recall_llm_eval` 需 LLM 且实测耗时 219s。
- **没有重启/探活服务**：`:8791` 进程实际加载的代码版本未验证（只读审计不探进程/不改服务）；所有代码结论以工作区文件为准。
- **没有写任何状态**：所有 `integrate/evaluate/decide/_derived` 复算都在内存里，未 `persist`（`life_tick.persist` 未被调用）。
- **活状态数值有墙钟漂移**：`hunger=1.0/thirst=1.0` 是不可逆饱和，稳定；`energy` 每分钟 −0.0002 左右缓慢下降（审计时 0.1737）。
- **字段引用统计是正则近似**：按 `"key"` 字面量在 `runtime/fish_runtime/lifekernel`、`code/{lifeviz,video,hub,houseviz,lab/memory_brain,tools}` 内统计，不区分「读/写」；所以「160 个无写入者」是用「唯一写者 integrate 的 touched 集合」反推的，不是 AST 数据流。复现脚本见下。
- **research-c 的部分「实测」数字已过期**（`state_stale` 修复后 `MAX_STATE_AGE=0`），本报告只把它当研究综述引用，不把它当现状。
- **ALMA PDF 未逐字核对**（web_fetch 超时），只按检索摘要引用，标 §7 表格中「仅检索摘要」。

**字段引用统计复现（只读）**：

```bash
py -3 - <<'PY'
import json,os
d=json.load(open("data/lifekernel/state/life_state.json",encoding="utf-8-sig"))
keys=[k for k in d if k!="_tick"]
roots=["runtime/fish_runtime/lifekernel","code/lifeviz","code/video","code/hub","code/houseviz","code/lab/memory_brain","code/tools"]
fs=[os.path.join(dp,f) for r in roots for dp,_,fn in os.walk(r) for f in fn if f.endswith(".py") and "__pycache__" not in dp]
tx={f:open(f,encoding="utf-8",errors="ignore").read() for f in fs}
q=chr(34)
only_mood=[k for k in keys if not [f for f in fs if (q+k+q) in tx[f] and not f.endswith("mood_prompt_core.py")]]
print("only_in_mood_prompt_core",len(only_mood))
PY
```

---

## 11. 证据索引（关键 file:line 一览）

| 主题 | 位置 |
| --- | --- |
| PAD 派生（说话） | `mood_prompt_core.py:459-567`；valence `:489-512`；energy `:522-536`；dominance `:562-566` |
| 标签/条数/情绪峰值 | `mood_prompt_core.py:568-680`（阈值 `:672`）、`:681-725`、`:726-790` |
| 索要食物/水 | `mood_prompt_core.py:874-884`（877）、`:1177-1190`（1180） |
| PAD 输出/硬约束 | `mood_prompt_core.py:1227-1249`（1230）、`:929-935` |
| 读时积分 | `life_tick.py:75-110`；速率 `:36-41`；半衰期 `:58-65`；valence 钳位 `:104-106`；asleep 系数 `:88-95` |
| 唯一写者 | `standalone_webchat.py:706-733` |
| 未接入的代谢模型 | `metabolism_budget.py:1-22`（自述不接 runtime；全仓 0 import） |
| 主动性阈值/驱动/意图 | `initiative_engine.py:57-62`、`:181-204`、`:211-230`、`:260-369`（quiet 默认 `:260`，potential `:329`） |
| 主动性门控 | `initiative_chat_policy.py:16-24`、`:35-68` |
| 适配层/takeover | `initiative_bridge.py:98-121`（stale 300s `:116-118`） |
| 预算/接线 | `proactive_state.py:36-62`；`standalone_webchat.py:584-594` |
| 仲裁/后果 | `behavior_arbiter.py:49-133`；`proactive_outcome.py:67-99`；`outcome_tracker.py:90-155` |
| 主动循环 | `standalone_webchat.py:737-793`（arbiter `:768-774`，发送 `:775-790`） |
| 记忆召回 | `memory_recall.py:116-123`、`:213-314`；`chat_context.py:27-55`；`standalone_webchat.py:317-360`、`:403-428` |
| 记忆脑 | `companion_brain.py:76-104`、`:176-261`、`:311-353`；`code/tools/nightly_brain.py:101-102` |
| 展示/表情 | `code/lifeviz/server.py:82-103`、`:105-141`、`:144-205`（死代码 `:195-205`）、`:259-262` |
| 陪玩策略 | `code/lab/hands/play_policy.py:29-72`、`:79-167` |
| 通话情绪（进程内） | `code/video/server.py:1612-1667`、`:1702-1720` |
| 测试漂移 | `tests/test_initiative_policy.py:29-33` vs `initiative_chat_policy.py:23,46` |
