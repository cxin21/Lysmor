# verify-g-batch19 — 独立复验 2026-12-16 12:56–13:02 批次（batch18 FAILED 修复 + 反刍接线）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验人：verify-batch19（独立蓝军，只读取证；仅写本报告）
- 实机时间：2026-12-16 **13:00–13:06 +0800**
- 工作目录：`D:/DSH-PLUGIN/Lysmor`
- 约束遵守：未 `git reset/checkout/clean`；未 kill 8791/51049；未改 `llm_config.json`；未改源码/测试；未手写她的状态文件。探针全部在 `%TEMP%`（`verify_b19_rum.py`、`verify_b19_rum2.py`、`verify_b19_leak.py`、`verify_b19_leak2.py`、`verify_b19_sanitize.py`），仓库内只新增本报告。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 泄漏是否真的闭合 | **PARTIAL** | 核心闭合：同进程全量 268 条后，standalone_webchat 的 35 个路径常量 **0 个指向 temp**、全 attr 无 temp 引用，`DATA_ROOT`=真实 `data`，`OUTCOME_TRACKER` 三路径全真实，`LYSMOR_DATA_DIR` 已还原；**但 `FISH_ROOT` 未回到运行前**（null → repo runtime 路径，与模块默认同值），净化逻辑另有两处误伤面 |
| 2 | 反刍（rumination）接线 | **PARTIAL** | 接线**真实且可判别**（appraisal 嵌套 + 顶层键都支持；夸奖事件 real=0.35 / mutant=0.20）；5/5 单测过；`half_life(1)=2729.376 > half_life(0)=1516.320`。**但派单指定的凶话负控不成立**：旧负性规则已把 rumination 抬到 0.82，注释掉新分支仍读 0.82 → 该负控无判别力 |
| 3 | 回归 | **VERIFIED** | Python **268/268 OK**（0 fail/err/skip，2.615s）；node **74/74 pass**；**9/9 端口** LISTENING；8791 三接口 200；8005 `/api/state` 200；`llm_config` md5 未变；asleep/energy/loneliness + ETA ≈ **15:23:45**；真实 `mood_events.jsonl` 前后 sha 完全一致（无污染） |

> 一句话结论：batch18 判 FAILED 的「路径指着已删除临时目录」这个**机制**已真的闭合（0 常量、DATA_ROOT 真实、LYSMOR_DATA_DIR 还原）；残留只有 `FISH_ROOT` 一个与默认同值的 env 观察差。反刍接线是真接线，但派单给的凶话负控测不出它——必须换成夸奖路径（或不含负性增量的 appraisal 事件）才能证明因果。

---

## 1 泄漏是否真的闭合 — PARTIAL

### 1.1 负控：同一进程跑完全量 268 条后读模块

探针 `%TEMP%/verify_b19_leak.py` 与 `verify_b19_leak2.py`：记录 env → `import standalone_webchat` → `TestLoader().discover(tests)` 跑全量 → 再扫模块属性。

```text
BEFORE_ENV LYSMOR_DATA_DIR=None FISH_ROOT=None
BEFORE_DATA_ROOT D:/DSH-PLUGIN/Lysmor/data
SUITE ran=268 fail=0 err=0 skip=0
PATHLIKE_CONST_COUNT 35
STRAY_TEMP 0                  # 35 个路径型大写常量逐个 realpath 判定，无一落在系统 temp
STRICT_ALL_TEMP_BAD 0         # 放宽到所有大写属性（含容器 repr）与所有 attr 含 temp 路径，仍为 0
ANY_ATTR_TEMP_REFS 0
DATA_ROOT D:/DSH-PLUGIN/Lysmor/data  under_repo_data=True  exists=True
tracker.pending_path data/lifekernel/state/proactive_pending.json  under_temp=False
tracker.log_path     data/logs/proactive_outcome.jsonl             under_temp=False
tracker.events_path  data/state/mood_events.jsonl                  under_temp=False
AFTER_ENV LYSMOR_DATA_DIR=None FISH_ROOT=D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime
ENV_RESTORED False
```

- batch18 的核心症状（31 个常量 + `DATA_ROOT` + `OUTCOME_TRACKER` 指向已删除 tmp）**已消失**：0 个 temp 路径，tracker 三路径随 reload 回到真实根。这印证了「退出时先还原 env 再 reload」的路线有效。
- `MISSING_PATH 12`（`CHAT`/`STORE`/`PERSONA_DB`/`UPLOADS` 等）**不是泄漏**：它们都在真实 `data/` 下，只是这些文件/目录本来就不存在（如 `persona.db`、`uploads`），与 batch18 的「指向 temp 且目录已删」性质不同。
- 未还原的只有 `FISH_ROOT`（见 1.4）；`LYSMOR_DATA_DIR` 已回到运行前的「未设置」。

### 1.2 读码：退出时的「净化」逻辑确实在，且是承重的

`tests/_isolation.py:96-151` 的 `isolated_webchat`：

- `:112-113` 进入时快照 `LYSMOR_DATA_DIR` / `FISH_ROOT`；
- `:125-128` 设 env 后 reload；
- `:130-150` `finally` 里**校验并净化要还原的 env**：`v is None → pop`；`LYSMOR_DATA_DIR` 且「目录不存在」或「realpath 落在系统 tempdir 下」→ pop；
- `:151` 还原 env 之后**再 reload 一次**，让 31 个派生常量与 `OUTCOME_TRACKER` 全部按真实 `DATA_ROOT` 重建。

**承重性负控（变异副本）**：把 `:133-150` 换成朴素「原样写回」，其余不动；进入前把 `LYSMOR_DATA_DIR` 指向一个**已删除**的临时目录（batch18 的连锁脏值）：

| 版本 | 退出后 env | 退出后 `DATA_ROOT` |
| --- | --- | --- |
| 现行（带净化） | `None` | `D:/DSH-PLUGIN/Lysmor/data`（真实、存在） |
| 变异（关掉净化） | `C:/.../Temp/b19_dead_e3p2ait0`（已删） | `C:/.../Temp/b19_dead_e3p2ait0`（已删，泄漏复现） |

→ 净化不是装饰，删掉它 batch18 的 FAILED 立刻复现。

### 1.3 「净化」会不会误伤真实数据根 — 会，两处（进程内、非持久）

| 场景（进入前 env） | 实测退出后 | 说明 |
| --- | --- | --- |
| `repo/data`（真实、非 temp） | env 保留 `D:/.../Lysmor/data`，`DATA_ROOT` 真实 | 正常 |
| 系统 temp 下的**真实**数据根 | env 被 pop，`DATA_ROOT` 变成 `repo/data` | **误伤**：合法配置（便携/测试数据根放 %TEMP%）被当成脏值丢掉 |
| `C:/Users/.../AppData/Local/TempRealData_b19`（真实目录，**不在** Temp 下） | env 被 pop，`DATA_ROOT` 变成 `repo/data` | **误伤**：`:143` 用 `startswith(_tmp_root)` 没有分隔符，`TempRealData` 前缀命中 `Temp` |

**影响面定界**：两处都只发生在 `isolated_webchat` 退出后的**当前测试进程**内——被 pop 的是进程 env，模块随之 reload 到 `repo/data`；用户的环境变量/配置/现役进程都不受影响（测试进程结束即消失）。风险是「同进程后续若还有非隔离代码写盘，会写到 repo/data 而不是用户配置的 temp 根」，属测试可信度问题，不是线上数据问题。两处都可一行修掉：用 `os.path.commonpath` 或给 `_tmp_root` 补 `os.sep`；更稳的做法是只丢弃「本进程测试创建过的根」，而不是整片 temp。

### 1.4 残留：`FISH_ROOT` 未回到运行前（关键疑点，进程内）

- 运行前：未设置；全量跑完：`D:/DSH-PLUGIN/Lysmor/runtime/fish_runtime`。
- **来源已定位**：`tests/test_harness_noise.py:20` 在**模块 import 期**执行 `os.environ.setdefault(FISH_ROOT, ...)`；discover 会先 import 所有测试模块，于是这条在**跑第一个用例之前**就把 env 设上，且无人还原。逐模块 import 归因：`test_harness_noise` 单独 import 即泄漏；其余候选（`test_maintenance`/`test_mood_snapshot`/`test_route_wiring`/`test_proactive_*`/`test_emotion_single_source`）在 import 期不设，只在 setUp 里 setdefault。
- **危害很小**：该值与 `standalone_webchat.ROOT` 的默认计算值**完全相同**（实测 `equal=True`），且数据路径由 `DATA_ROOT` 派生、不再与 `FISH_ROOT` 共用（`:44` 注释即此改造）。所以它只造成「env 观察面与运行前不同」，不改变模块行为、不指向 temp。
- 判定上仍算未闭合：派单明确要求 `FISH_ROOT` 回到运行前，事实是没有；batch18 也是同一状态（非本批引入）。

**结论（第 1 项）**：核心 FAILED 项（temp 路径泄漏）**已闭合**；因 `FISH_ROOT` 残留 + 净化两处误伤面，判 **PARTIAL**。

---

## 2 反刍（rumination）接线 — PARTIAL

### 2.1 读码：两种事件形状都支持

`runtime/fish_runtime/lifekernel/life_tick.py:321-332`（在 `if changed:` 内）：

```python
_ev_rum = ev.get("rumination")            # 顶层键
if _ev_rum is None:
    _ap = ev.get("appraisal")
    if isinstance(_ap, dict):
        _ev_rum = _ap.get("rumination")   # 真实事件形状
if _ev_rum is not None:
    ... _ev_rum = _clamp(float(_ev_rum))
    if _ev_rum > _num(out.get("rumination"), 0.0):
        out["rumination"] = round(_ev_rum, 6)
```

- 真实生产者 `standalone_webchat._log_chat_appraisal`（`standalone_webchat.py:1514-1548`）确实把八维放 `ev["appraisal"]`，rumination 在 `appraisal["rumination"]`；顶层键是兼容路径。**两种形状都覆盖，不是只写顶层键的自嗨版。**
- **门控观察（潜在空转点）**：这段在 `if changed:` 里，而 `changed` 只由 `_EVENT_FIELDS` 增量（valence/oxytocin 等）或 hunger/thirst/proactive_feedback 置位。实测「只有 `appraisal.rumination`、无任何字段增量」的事件：`applied=0`，rumination 不变。当前真实生产者必带 `valence`（`_appraise_chat` 的 deltas 首键就是 valence，且 scold/praise 的 dP 非 0），所以**现网不触发**；属潜在缺口而非现行缺陷。

### 2.2 负控：派单指定的「凶话」事件不可判别

用真实 `_log_chat_appraisal(你好烦，闭嘴, now)` 产生事件（隔离环境内），落盘后读回再 `apply_events`；同时用变异副本（只把 `:321-332` 整段换成 `pass`）对照：

```text
event_keys [adrenaline, appraisal, cortisol, dA, dD, irritability, n, t, type, valence, why]
appraisal relevance=1.0 congruence=-0.8 importance=0.6 agency=other coping=0.58 norm=0.0 unexpectedness=0.2 rumination=0.55
event_valence -0.2
real:   applied=1  rum 0.2 -> 0.82
mutant: applied=1  rum 0.2 -> 0.82      # 注掉新分支仍读 0.82
DISCRIMINATES=False
```

原因：旧规则（`:305-313`）对负性事件先算 `_imp = clamp(0.3 + 2*max|Δ|) = 0.7`、`_rum = clamp(0.4 + 0.6*0.7) = 0.82`，取 max 后 **0.82 > appraisal 的 0.55**。所以凶话事件在任何版本下都是 0.82，这条负控**测不出新接线**——按派单原话（「注释掉应读不到」）判，这一子项**不成立**。

### 2.3 可判别的负控（我补的）：夸奖事件 real 0.35 / mutant 0.20

同方法用真实 `_log_chat_appraisal(你真棒, now)`（kind=praise，`appraisal.rumination=0.35`，只有正向增量 → 旧负性规则不触发）：

```text
deltas valence=0.198 oxytocin=0.03 dopamine=0.02 adrenaline=0.14
real:   applied=1  rum 0.2 -> 0.35
mutant: applied=1  rum 0.2 -> 0.20      # 注掉新分支就回到 0.2
DISCRIMINATES=True
```

→ **接线是真的、且能改变真实生产者的结果**，只是它的作用面在「非负性事件」（praise）；负性事件被旧规则遮蔽。这是本项判 PARTIAL 的唯一原因：结论真，派单的证法假。

### 2.4 单测与半衰期

- `py -3 -X utf8 -m unittest tests.test_rumination_wiring -v` → **Ran 5 tests ... OK**（appraisal 形状 / 顶层键 / 取 max 不叠加 / 负性规则不回归 / drives half_life）。
- `half_life(anger, rumination=0) = 1516.320`，`rumination=1` 时 **2729.376**（×1.8）；`sadness` 4245.696 → 7642.2528。**写进状态的值真的进半衰期**，不是空转。
- 端到端：真实消费路径 `_apply_mood_events`（`standalone_webchat.py:1601-1614`）→ `life_tick.apply_events` → `persist(STATE)`；`|t-now| > 86400s` 的合成/陈旧事件被跳过（事故护栏仍在）。

**结论（第 2 项）**：接线 **VERIFIED**；派单负控口径 **不成立** → 综合 **PARTIAL**。

---

## 3 回归 — VERIFIED

| 项 | 结果 |
| --- | --- |
| Python 全量 | **Ran 268 tests, OK**（0 fail / 0 err / 0 skip，2.615s；batch18 为 267，本批 +1；同进程 discover 亦 268/0/0） |
| `dsh-plugin/lysmor-companion && node --test tests/` | **tests 74 / pass 74 / fail 0**（1..74，26.5s） |
| 9 端口 | 8002/8003/8005/8006/8007/8009/8010/9455/8791 **9/9 LISTENING**（PID 45140/29320/68468/87088/77724/75640/15504/9816/62656） |
| 8791 `/api/system-alert` | 200 `{"active": false, "at": 0, "status": "ok", "text": ""}` |
| 8791 `/api/field-audit` | 200 `{"ok": true, "total": 180, "moved": 18, "frozen_count": 161, "watching_since": 1797387064.738...}` |
| 8791 `/api/behavior?limit=2` | 200 `count=87`，最近两条 `action=startup`；`summary=最近一次：动作=startup 选中=- 最高概率=-` |
| 8005 `/api/state` | 200；`emotion_level=害羞`，`energy=0.582`，`loneliness=0.309`，`irritability=0.043`，`asleep=True`，`pad={pleasure:0.0746, arousal:0.5325, dominance:0.4247}` |
| `llm_config.json` md5 | **`08e7a751fa667b668af56ad14c76d82d`**（与 batch10–18 一致，未变） |
| 现役 asleep / energy / loneliness | `True / 0.5800 / 0.3084`（`life_state.json`，`last_update=1797397374.94` = 13:02:54） |
| 醒来 ETA | `(0.85 − 0.58005) / 0.115 = 2.347 h` → **≈ 15:23:45**（每 tick 重算；`sleep_started_at=0` 仍是旧代码遗留空档，非本批引入） |

**污染负控（强信号）**：全量前后 `data/state/mood_events.jsonl` sha 均为 `d5609e91754e7a94...`、size 203，**逐字节一致**；`mood_events_cursor.json` 有推进（`a4ed...` → `cac4...`）属现役 8791 消费；`life_state.json` 的 `last_update` 由 1797397254.9 推进到 1797397374.9，与「现役 tick 每几秒落盘」一致，且紧邻当前墙钟（13:02:54 vs 13:03:22），**不是测试写入**——判据仍是「mood_events 绝对不变」。

---

## 4 建议（按优先级）

1. **P2｜收掉 `FISH_ROOT` 残留**：`tests/test_harness_noise.py:20` 的模块级 setdefault 移到 `setUpClass/tearDownClass` 里存旧值并还原（或直接改用 `isolated_webchat`）。同理 `test_maintenance.py:31` 只还原了 `LYSMOR_DATA_DIR`、没管 `FISH_ROOT`。改完「全量 discover 后 env == 运行前」才算真过。
2. **P2｜修净化判据的两处误伤**：`_isolation.py:143` 不要用裸 `startswith(tempdir)`（`TempRealData` 会命中），改用 `os.path.commonpath([rp, tmp_root]) == tmp_root`；对「用户真实数据根就在 temp 下」的场景，建议只丢弃「本进程测试创建过的根」而不是整片 temp。
3. **P2｜换掉反刍的验收负控**：把凶话控制改成**夸奖**（`你真棒`）或任何不含负性增量、只带 `appraisal.rumination` 的事件，并保留变异副本对照（real 0.35 / mutant 0.20）。现有 `test_negative_event_still_raises_rumination` 走的是旧规则（0.82），**证明不了新分支**。
4. **P3｜考虑把 `_ev_rum` 移出 `if changed:`**（或显式给「只有 appraisal」的事件计一次 applied）；并确认「被凶时 appraisal.rumination=0.55 永远输给旧规则 0.82」是否符合研究口径——若本意是关系性负面更强，当前公式下新分支对 scold 实际是死路，只对 praise 生效。

---

## 附：证据文件

- 探针（均在 `%TEMP%`）：`verify_b19_rum.py`（真实事件 + 变异副本 + 半衰期）、`verify_b19_rum2.py`（夸奖/凶话双向判别）、`verify_b19_leak.py`（全量 268 同进程 + 35 常量 + tracker + env）、`verify_b19_leak2.py`（严格全 attr temp 扫描）、`verify_b19_sanitize.py`（净化承重 + 误伤面 case1–4）。
- 变异副本：`%TEMP%/b19_mut2/life_tick.py`（关 appraisal 分支）、`%TEMP%/b19_mut_iso/_isolation_mut.py`（关净化）。
- 仓库内仅新增本文件；`data/` 为未跟踪目录，测试前后 `mood_events.jsonl` sha 一致、`llm_config.json` md5 未变。
