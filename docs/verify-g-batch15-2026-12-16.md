# 复核报告 · batch15（「测试污染真实状态」事故修复复验）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch15（独立蓝军，只读取证）
- 实机时间：2026-12-16 **12:20–12:26 +0800**（`date` 实测 12:20:07；before 快照 12:21:36；收尾 12:26:30）
- 复核面：`tests/_isolation.py`、`tests/test_live_data_guard.py`、`runtime/fish_runtime/lifekernel/standalone_webchat.py` 的 `_apply_mood_events`、现役 9 服务与 8005/8791 接口。
- 约束遵守：未改源码/测试/配置/`llm_config.json`/活库，未手动改她的状态文件；未 `git reset/checkout/clean`；未 kill/重启任何进程（8791=21048、51049 未动）；临时探针全部写在 `%TEMP%`，仓库里只新增本报告。
- ⚠️ 并发提示：`docs/plan-g-2026-12-15.md` 于 **12:21:07** 被并发会话改过（`git diff` 对 index 为空，内容未产生差异）；`runtime/`、`code/` 下 **无任何 .py 在 12:19:17 之后被修改**。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 污染是否真的清干净 | **VERIFIED** | 真实事件文件 3 行/203B/sha `d5609e91…`，**0 条 t<1e8**；游标 3≤3；valence/dopamine/cortisol/irritability 均在基线附近，能量/饥饿/口渴与「基线+纯时间积分」逐位相等 |
| 2 | 隔离是否真的生效 | **PARTIAL** | 整跑负控真实数据**零变化**（连跑 6 次）；但隔离不是逐用例的：`SleepStateFieldTests` / `test_maintenance` / `test_route_wiring` 只设环境变量、不 rebind，靠测试顺序兜底 |
| 3 | 守卫与护栏 | **PARTIAL** | 2 条文件判据真会红；运行期护栏真会跳合成事件且不误杀正常事件；但第 3 条守卫用例**空转绿**（无游标 → 首次接入跳过全部行，关掉消费者仍绿） |
| 4 | 通过 DSH 复验 | **VERIFIED** | 9 端口 UP；8005 `/api/state` 200（dopamine 0.56 / cortisol 0.448 / valence -0.168）；8791 三接口 200；`llm_config` md5 未变；现役进程 12:19:10–17 启动，全部晚于所载文件 mtime |

---

## 1. 污染是否真的清干净 — VERIFIED

### 1.1 `data/state/mood_events.jsonl`

```
lines = 3   size = 203   mtime = 2026-12-16 12:16:30
sha256 = d5609e91754e7a948a283d6c87ed0c52a5ab2cb9ed2bde6df4c4136708866063
t<1e8 的合成事件 = 0 条
```

保留的 3 条**全部是真实 `water_drink`**（`why=thirsty`，时间戳为真实 epoch，不是合成值）：

| # | type | t | 本地时间 | t<1e8 |
| --- | --- | --- | --- | --- |
| 1 | water_drink | 1797339877.894479 | 2026-12-15 21:04:37 | 否 |
| 2 | water_drink | 1797344661.660894 | 2026-12-15 22:24:21 | 否 |
| 3 | water_drink | 1797344804.638517 | 2026-12-15 22:26:44 | 否 |

→ 与 `docs/audit-d-python-chains-2026-12-15.md` 记录的「3 行 water_drink、22:26」完全一致，是污染前就存在的原始事件；事故期混入的 112 条 `t=1000/2000/3000` 已不复存在。文件 mtime 12:16:30 即清污时刻。

### 1.2 `data/state/mood_events_cursor.json`

```
{"line": 3, "at": 1797395178.034672}   # line=3 ≤ 文件 3 行
```

清污后 6 次测试运行（含 5 连跑）游标始终 `line=3`，未出现「游标超过行数 → 从头重放」。

### 1.3 `data/lifekernel/state/life_state.json` 是否回到合理区间（对照 `field_baseline.json`）

取最后一次 tick（12:25:48）：

| 字段 | field_baseline | 现在 | 判读 |
| --- | --- | --- | --- |
| valence | -0.175499 | **-0.166457** | 在基线附近、向 0 缓慢回落；远离事故值 -0.989 |
| dopamine | 0.56 | **0.56** | 与基线逐位相同 |
| cortisol | 0.4482 | **0.4482** | 与基线逐位相同 |
| irritability | 0.3876 | **0.2514** | 低于基线（15min 半衰期回落），远离事故值 0.91 |
| energy | 0.4324657470 | 0.5089122885 | = 基线 + 0.115/h × 0.66475h（预测 0.508912）**逐位相等** |
| hunger | 0.4524376165 | 0.4843457382 | = 基线 + 0.060×0.8/h × 0.66475h（预测 0.484346）**逐位相等** |
| thirst | 0.4559236924 | 0.4984678546 | = 基线 + 0.080×0.8/h × 0.66475h（预测 0.498468）**逐位相等** |
| asleep / emotion_level | true / 平静 | true / 平静 | 一致 |

→ **energy/hunger/thirst 没有被误改**：三者与「基线值 + 睡着状态下的时间积分」在 6 位小数上完全一致（误差 0）。

valence/irritability/importance/rumination 与「基线单步积分」有小幅偏差（如 irritability 单步预测 0.0705、实际 0.2514），但这不是持续污染：

1. 连续两个 tick 实测**严格等于** `life_tick.integrate(前一份, 后一 tick 的 last_update)`：12:23:48 → 12:24:48 全字段 `DIFF_FIELDS = []`（valence -0.16837→-0.167412、irritability 0.2758→0.2633 均按模型）；
2. `data/logs/runtime_events.jsonl` 在 **12:13:26 之后没有任何 `mood_events` 应用记录**；
3. 差异只集中在会被「12:16 清污一次性归位」的情绪四字段，生理三量未动 —— 与「人手动修正情绪字段、不碰生理量」的痕迹一致（见 §7 未决疑点）。

结论：现役状态**已回到合理区间**，无 1.0 顶格、无 -0.989；当前演变合法（逐 tick 可复算）。

---

## 2. 隔离是否真的生效（关键负控）— PARTIAL

### 2.1 `tests/_isolation.py`：按「相对 DATA_ROOT 子路径」重绑 13 个常量

`PATH_CONSTANTS` 共 **13 个**（逐项数过）：`STATE`、`MEMDB`、`HOUSE_EVENTS`、`MOOD_EVENTS_CURSOR`、`RUNTIME_EVENTS_LOG`、`PROACTIVE_LOG`、`BEHAVIOR_LOG`、`OUTCOME_LOG`、`OUTCOME_PENDING`、`FIELD_BASELINE`、`MAINT_STATE`、`LIFE_HEALTH_FILE`、`KERNEL_QUEUE_CURSOR`。

重绑逻辑 `rebind_paths(module, root)`：

```python
rel = os.path.relpath(old, data_root)          # 相对 DATA_ROOT 的子路径（保留 state/、lifekernel/state/ 结构）
if rel.startswith('..'): rel = os.path.basename(old)
setattr(module, name, os.path.join(root, rel)) # 例：data/state/mood_events.jsonl -> <tmp>/state/mood_events.jsonl
```

✅ 确认是「相对 DATA_ROOT 子路径」重绑（不是 basename 扁平化），`MOOD_EVENTS` 实际就是 `HOUSE_EVENTS = data/state/mood_events.jsonl`，在表内。`restore_paths` 逐项还原。

### 2.2 负控：跑整套测试前后，真实数据必须完全不变

快照点：`mood_events.jsonl`（行数/mtime/size/sha256）、`mood_events_cursor.json`（内容/mtime）、`life_state.json`（sha256/valence 等）+ `data/` 下近 2h 全部文件（mtime/size）。

**第 1 次（12:22:01.334 → 12:22:02.360，套件 0.771s）**

| 对象 | 跑之前（12:22:01） | 跑之后（12:22:02） | 结论 |
| --- | --- | --- | --- |
| mood_events 行数 | 3 | 3 | 不变 |
| mood_events mtime | 12:16:30.082 | 12:16:30.082 | 不变 |
| mood_events sha256 | d5609e91…6063 | d5609e91…6063 | 不变 |
| cursor | `{"line": 3, "at": 1797394907.990}` | 同左 | 不变 |
| life_state sha256 | 2aacbb7c…30ac | 2aacbb7c…30ac | 不变 |
| life_state valence | -0.170293 | -0.170293 | 不变 |

**第 2 次加强：连跑 5 遍（12:25:32 → 12:25:37，5×OK）**

```
run1..run5: EXIT=0  Ran 256 tests   OK（0.637–0.711s）
mood_events IDENTICAL True
cursor      IDENTICAL True
life_state  IDENTICAL True
```

→ **真实数据在测试前后没有任何变化（6 次运行，0 字节差异）**。这是本项最关键的负控，通过。

唯一在窗口内变化的真实文件是 `data/state/house-state.json`（12:21:55.712/825B → 12:22:01.723/827B），归因为 **8007 houseviz 的周期写**（其内容 `clock` 字段随 12:22 前进、之后每数秒继续刷新；测试侧只有 `tests/test_standalone_prompt.py:45` 写 house-state，且写的是临时 `self.root/houseviz/`）。

### 2.3 抽查 3 个测试是否真的调了 rebind（而不是只设环境变量）

| 测试 | 隔离写法 | 判定 |
| --- | --- | --- |
| `test_emotion_single_source.ChatAppraisalTests` | `os.environ[...]` + `rebind_paths(w, tmp)`（13 常量），tearDownClass `restore_paths` | ✅ 真 rebind |
| `test_emotion_single_source.AppraisalV2Tests` | 手动重绑 `HOUSE_EVENTS` + `MOOD_EVENTS_CURSOR` 两个常量（该用例只写这两个，足够），tearDown 还原 | ✅ 够用（非 13 常量版） |
| `test_mood_snapshot.MoodSnapshotWriterTests` | `rebind_paths(w, tmp)`（13 常量），tearDownClass 还原 | ✅ 真 rebind |
| `test_selfcare_sleep.SelfCareMemoryKindTests` | `rebind_paths(w, tmp)`，**tearDown 只 cleanup、未 restore** | ✅ 有 rebind（泄漏常量） |
| `test_selfcare_sleep.SleepStateFieldTests` | **只设 `LYSMOR_DATA_DIR` + `import standalone_webchat`，无 rebind**；随后 `_write_state()` 直接写 `w.STATE` | ❌ 环境变量不够（详见下） |

同类问题还有：`test_maintenance`（`os.unlink(w.MAINT_STATE)`）、`test_route_wiring`（`open(w.STATE,'w')`）、`test_proactive_*`（只设 env）——都只设环境变量。

**env-only 为什么不够（实证，不写真实数据）**：在未设 `LYSMOR_DATA_DIR` 的进程里先 `import standalone_webchat`（STATE 落到真实 `data/…`），再改环境变量并重新 `import`（模块已缓存）：

```
IMPORT_NO_ENV_STATE              D:\DSH-PLUGIN\Lysmor\data\lifekernel\state\life_state.json
AFTER_SET_ENV_REIMPORT_STATE     D:\DSH-PLUGIN\Lysmor\data\lifekernel\state\life_state.json
ENV_ONLY_REBINDS                 False
```

**整跑为什么仍然安全**：`test_life_tick_closure`（`life`）与 `test_live_data_guard`（`live`）在测试顺序上早于 `test_maintenance`/`test_selfcare_sleep`/`test_route_wiring`，它们用 `importlib.reload` 把模块常量指到临时目录（且不还原），后续 env-only 写型用例实际写的是这些**已删除的临时路径**（代码会自动重建目录）。这是**顺序依赖的偶然隔离**，不是每个用例自身成立。

→ 判定 **PARTIAL**：整跑负控 6/6 通过；但「隔离」未覆盖所有写型测试，子集/换序运行（例如同进程先 `test_harness_noise` 再 `test_selfcare_sleep`）仍可能把 `life_state.json` 写到真实目录 —— 本轮**没有**执行这种会写真数据的组合（不制造污染）。

---

## 3. 守卫与护栏 — PARTIAL

### 3.1 三条用例确实存在且通过

```
$ py -3 -X utf8 -m unittest -v tests.test_live_data_guard
test_cursor_not_beyond_file ... ok
test_no_synthetic_mood_events_in_live_data ... ok
test_synthetic_event_is_skipped_in_consume ... ok
Ran 3 tests — OK
```

### 3.2 文件判据负控：污染时会红（真红，不是假绿）

把真实数据复制到 `%TEMP%`，注入 1 条 `t=1000` 合成事件、游标改成 5（超出 2 行），再运行**原测试方法**（仅把模块的 `ROOT`/`MOOD_EVENTS` 指向临时副本）：

```
CASE polluted tests_run=2 failures=2
  FAIL test_no_synthetic_mood_events_in_live_data -> 真实 mood_events.jsonl 里混进了合成时间戳事件：[(1000.0, 'chat_appraisal')]
  FAIL test_cursor_not_beyond_file -> AssertionError: 5 not less than or equal to 2 : 游标超过了文件行数（会重放历史事件）
CASE clean    tests_run=2 failures=0
NEGATIVE_CONTROL RED
POSITIVE_CONTROL GREEN
```

→ 判据有辨别力：脏副本必红、干净副本绿。

### 3.3 第 3 条用例空转（关键缺陷）

`test_synthetic_event_is_skipped_in_consume` 造了事件文件**但没有造游标**。`_apply_mood_events` 在游标缺失时走 `first_run=True → line0 = len(lines)`（不回放历史），于是一条事件都不会读。用同一场景复刻：

```
RUN0 test-like no-cursor: thirst=1.0000 valence=0.0000 warnings=0 cursor={'line': 2, ...}
```

→ 读入 0 条、无「跳过」告警、状态不变：护栏分支根本没被走到。再做变异负控——把消费者整体打坏（`_apply_mood_events = lambda now: None`）后跑该用例：

```
MUTATION_CONSUMER_DISABLED tests_run=1 failures=0 errors=0
VACUOUS
```

→ 消费者完全失效它照样绿：**该用例无判别力**。

### 3.4 运行期护栏本身有效（预置游标后实测）

临时隔离目录内，预置 `cursor={"line":0}` 再跑：

| 场景 | thirst（初始 1.0） | 告警 | 判定 |
| --- | --- | --- | --- |
| 1 条 `t=1000` 合成 + 1 条 `water_drink t=now` | **0.6000** | 1 条「跳过 1 条时间戳异常…」 | ✅ 合成被跳过、真实生效 |
| 正常事件 `t=now-30` | **0.6000** | 0 | ✅ 不误杀 |
| 边界内 `t=now-86390` | **0.6000** | 0 | ✅ 应用 |
| 边界外 `t=now-86410` | **1.0000** | 1 条 | ✅ 跳过（阈值 86400 生效） |

→ 护栏逻辑（`|t-now|>86400 且 t>0` → 跳过 + `LOG.warning`）真实有效，且正常事件 `t≈now` 不会被误杀。

### 3.5 补充观察

- 文件判据只抓 `t<1e8`；「真实纪元但陈旧」的事件靠运行期护栏（>1 天）拦，两者互补，不是同一判据。
- `runtime_events.jsonl` 里 **11:58:26–12:13:26 期间反复出现 `applied:7, read:7`**（同一批事件被重复消费，正是事故机制）；**12:13:26 之后无任何记录**，与「合成事件已清零、游标已到 3」一致。

---

## 4. 通过 DSH 复验 — VERIFIED

### 4.1 `8005 /api/state`（py 直接请求）

```
HTTP 200  {"dopamine": 0.56, "cortisol": 0.448, "valence": -0.168, "emotion_level": "心动", ...}
```

- dopamine 0.56 = 基线；cortisol 0.448 ≈ 基线 0.4482；valence -0.168 ≈ 基线 -0.1755；三项均正常。
- `emotion_level` 面板显示「心动」，而 `life_state.emotion_level` 是「平静」：8005 用 `mood_prompt_core.emotion_now()` **派生**（`心动 = 0.30d + 0.22adr + 0.20o + 0.13s - 0.12c`），当前 `adrenaline=1.0`、`oxytocin=1.0` 把该分数推到最高。`adrenaline` 在 `field_baseline` 里同样是 1.0（非本次污染），故这是既有派生行为，不是状态被写坏；但「adrenaline 恒 1.0」值得另立卡（见 §6）。

### 4.2 九端口（基线 8002/8003/8005/8006/8007/8009/8010/9455/8791）

| 端口 | PID | 进程创建 | 服务 | 根路径 |
| --- | --- | --- | --- | --- |
| 8002 | 61596 | 12:19:10 | gallery_server | 200 |
| 8003 | 3604 | 12:19:16 | video server | 200 |
| 8005 | 75132 | 12:19:11 | lifeviz | 200 |
| 8006 | 85784 | 12:19:12 | brainviz | 200 |
| 8007 | 67896 | 12:19:13 | houseviz | 200 |
| 8009 | 62232 | 12:19:14 | hub | 200 |
| 8010 | 76080 | 12:19:15 | hands | 404（既有设计，batch11 已记） |
| 9455 | 28408 | 12:19:16 | host_server | 200 |
| 8791 | 21048 | 12:19:17 | standalone_webchat | 200 |

→ **9/9 UP**。

### 4.3 8791 三接口

| URL | 状态 | 摘要 |
| --- | --- | --- |
| `/api/system-alert` | **200** | `{"active": false, "at": 0, "status": "ok", "text": ""}` |
| `/api/proactive-status` | **200** | `{"ok": true, "live": true, "last_tick_at": 1797395028.0065, …}` |
| `/api/push` | **200** | `{"items": [], "last": 0}` |

### 4.4 `llm_config.json`

```
md5 = 08e7a751fa667b668af56ad14c76d82d   （与 batch10–14 基线一致）
mtime = 2026-12-16 08:57:27              （早于全部现役进程启动）
```

### 4.5 现役 asleep / energy / loneliness + 醒来 ETA

```
tick 12:25:48: asleep=true, energy=0.5089122885, loneliness=0.2837, emotion_level=平静
阈值 energy>=0.85（standalone_webchat.py:1298），恢复 +0.115/h（life_tick.py:48）
ETA = (0.85-0.5089123)/0.115 = 2.966h  ->  约 15:23:45（12:25:48 + 2h58m）
```

### 4.6 现役进程启动时间 vs 修改文件 mtime

| 进程（端口） | 启动 | 相关文件 mtime | 结论 |
| --- | --- | --- | --- |
| 8791 webchat | 12:19:17 | `runtime/fish_runtime/lifekernel/standalone_webchat.py` **12:18:39** | ✅ 启动晚于修复文件（护栏版本已加载） |
| 8003 video | 12:19:16 | `code/video/server.py` 12:12:43 | ✅ 新版 |
| 8009 hub | 12:19:14 | `code/hub/server.py` 12:03:03 | ✅ 新版 |
| 8007 houseviz | 12:19:13 | `code/houseviz/server.py` 12:02:40 | ✅ 新版 |
| 8005 lifeviz | 12:19:11 | `code/lifeviz/server.py` 10:46:24 | ✅ 新版 |
| 8006 brainviz | 12:19:12 | `code/brainviz/server.py` 09:03:08 | ✅ 新版 |
| 8002 gallery | 12:19:10 | `code/art/gallery_server.py` 09:03:08 | ✅ 新版 |
| 8010 hands | 12:19:15 | `code/lab/hands/hands_server.py` 09:02:37 | ✅ 新版 |
| 9455 host | 12:19:16 | `code/app/petweb/host_server.py` 2026-12-15 10:24:12 | ✅ 新版 |

`runtime/`、`code/` 下**没有** .py 在 12:19:17 之后被改 → 现役 9 进程跑的就是磁盘上的当前代码。

---

## 5. 我做 / 没做什么

- 只新增本报告；临时探针在 `%TEMP%/lysmor_snapshot.py`、`guard_control.py`、`runtime_guard_probe.py`、`vacuity_probe.py`、`tickA.json`/`tickB.json`、`lysmor_unittest.txt`，仓库里无残留（扫描 12:20 后修改的文件：只有 `.codegraph/`、`.harness/` 与并发会话改的 `docs/plan-g-2026-12-15.md`）。
- 未改源码/测试/配置/`llm_config.json`/活库；**未手动改她的状态文件**；未 kill/重启任何进程；未 `git reset/checkout/clean`。
- 未执行任何会写真实 `life_state.json` 的测试子集（发现风险后只用静态+只读取证），避免「复验本身制造污染」。

## 6. 建议（按优先级）

1. **P1｜隔离补齐**：`SleepStateFieldTests`（`test_selfcare_sleep.py:139-149`）、`test_maintenance`、`test_route_wiring`、`test_proactive_*` 的写入型用例改为 `rebind_paths` + `restore_paths`；否则单独/换序运行（同进程先导入 `standalone_webchat`）会把真实 `life_state.json`/`maintenance.json` 写坏。`SelfCareMemoryKindTests.tearDown` 也应加 restore。
2. **P1｜修空转用例**：`test_live_data_guard.test_synthetic_event_is_skipped_in_consume` 先写 `mood_events_cursor.json`（`{"line":0}`）再调用，并断言 `water_drink` 真的生效（thirst 下降 / applied=1），否则删掉跳过分支它也会绿。
3. **P2｜补常量表**：`_isolation.PATH_CONSTANTS` 只覆盖 13 个；`PROACTIVE_STATE`、`CHAT`、`STORE`、`KERNEL_QUEUE`、`PUSH_FILE`、`RETREAT_STATE`、`DSH_TURNS` 等模块级路径未覆盖，写型用例仍可能落到真实 `data/`。
4. **P3｜`adrenaline` 恒 1.0**：基线即为 1.0、`integrate` 不改它，导致 8005 派生「心动」而非「平静」；若它不是有意常量，建议加写者/衰减，否则面板情绪会长期偏「心动」。
5. **P3｜文件判据**：`t<1e8` 抓不到「真实纪元但陈旧」的污染（如 `time.time()-2days`），这类只有运行期护栏兜底；可考虑在守卫里同时断言「最近事件 mtime/时间距 now ≤ 1 天」。

## 7. 未决疑点

- **12:16:30 的清污操作没有留下日志/脚本记录**：`mood_events.jsonl` 被重写为 3 条真实事件、游标归位；`life_state` 的 valence/irritability/importance/rumination 呈现一次性归位痕迹，而 energy/hunger/thirst 与「基线+时间积分」逐位相等。无法从现场证明是谁、用什么脚本做的（`fish.log` 只有启动行）。
- `field_baseline.json` 的 `values.last_update=11:45:54` 与文件 `__updated_at=11:46:51` 相差 57s，基线本身是滚动快照，做逐位对比时以 `values.last_update` 为积分起点。
- 并发：`docs/plan-g-2026-12-15.md` 于 12:21:07 被改（`git diff` 对 index 为空）；若该会话仍在改文档，与本报告结论无关。
- 第 3 条守卫用例当前为**空转绿**；若有人据「3 条全绿」认为运行期护栏已被测试覆盖，那是误判（§3.3 已给变异证据）。