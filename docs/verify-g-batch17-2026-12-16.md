# 复核报告 · batch17（batch16 待补项 / 递质衰减 / 回归）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch17（独立蓝军，只读取证）
- 实机时间：2026-12-16 **12:43–12:49 +0800**（末次快照 12:47:46 的 tick）
- 复核面：`tests/test_selfcare_sleep.py`、`tests/test_live_data_guard.py`、`code/tools/self_emotion.py`、`code/tools/nightly_brain.py`、`code/tools/persona_guard.py`、`runtime/fish_runtime/lifekernel/life_tick.py`、`tests/test_neuro_decay.py`；现役 9 服务、8005 `/api/state`、8791 三接口、真实 `life_state.json` / `mood_events.jsonl` / `mood_events_cursor.json`。
- 约束遵守：未改源码/测试/配置/`llm_config.json`/活库，未手动改她的状态文件；未 `git reset/checkout/clean`；未 kill 8791/51049；临时探针全部写在 `C:/Users/Administrator/AppData/Local/Temp/lysmor_b17/`，仓库里只新增本报告。
- 并发提示：12:45:00 另有并行会话新增 `tests/test_wake_chain.py`（3 条），故全量条数从 batch16 的 260 变为 **263**（260+3；`test_neuro_decay` 的 4 条在 12:32 就已在 260 内）。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | batch16 待补项 | **PARTIAL** | 三处 `or`默认已换成 `_fnum`，`SleepStateFieldTests.tearDown` 已 `restore_paths`（13 常量实测无泄漏）；但 **`RuntimeGuardTests` 仍把模块路径常量 + `DATA_ROOT` 留在已删除的临时目录**（reload 后才保存旧值，等于「保存的就是临时值」） |
| 2 | 递质衰减（`_decay_to`） | **VERIFIED** | 公式是「回落到基线」不是归零，`integrate` 对 6 个递质逐个生效；`test_neuro_decay` 4/4 OK；活体 adrenaline 1.0→**0.7112** 单调下降、noradrenaline 0.3→**0.3608** 向 0.5 回升 |
| 3 | 回归 | **VERIFIED** | discover **263/263 OK 连跑两遍**、node **74/74**、9 端口（8010 既有 404）、8005 含 `emotion_level`、8791 三接口正常、`llm_config` md5 未变、9 个 PID 启动（12:41:09–16）全晚于改动文件 mtime |

---

## 1 batch16 待补项 — PARTIAL

### 1.1 `SleepStateFieldTests.tearDown` 是否调用 `restore_paths` — VERIFIED（路径常量已还原）

`tests/test_selfcare_sleep.py:152-156` 现有：

```python
def tearDown(self):
    # 必须还原：否则 13 个路径常量指向**已删除的临时目录**，后面的测试会静默写失败/写错地方
    from _isolation import restore_paths
    restore_paths(getattr(self, 'w', None), getattr(self, '_saved', None))
    self.tmp.cleanup()
```

同进程探针（先 `import standalone_webchat` 拿真实路径 → 跑 `SleepStateFieldTests` → 比对 `_isolation.PATH_CONSTANTS` 13 个 + `DATA_ROOT`）：

```text
Ran 2 tests in 0.013s
OK
SLEEP_RESULT 2 fail 0 0
LEAKED []
ENV_AFTER C:\Users\ADMINI~1\AppData\Local\Temp\tmpf4019gfr
```

结论：**13 个路径常量 + `DATA_ROOT` 已完全还原**（batch16 指出的缺陷已修）。

残留（小，但真实）：`setUp` 里 `os.environ['LYSMOR_DATA_DIR'] = self.tmp.name`（`:144`）在 tearDown 里没有恢复；探针显示用例跑完后进程内 `LYSMOR_DATA_DIR` 仍指向已删除的 `tmpf4019gfr`。路径常量已钉死，故不会写真实 `data/`，但「环境变量也还原」这条契约未达成。

### 1.2 `code/tools/self_emotion.py:98` 的 `worth or 0.5` — VERIFIED

当前（行号因文件顶部新增 `_fnum` 定义而下移到 **:99**）：

```python
prev = 0.5
try:
    _w = json.load(io.open(OUT, encoding="utf-8")).get("worth")
    prev = _fnum(_w, 0.5)   # worth 恰为 0.0 时不能用 `or 0.5`（会被盖成 0.5）
except Exception:  # noqa: BLE001
    pass
```

`_fnum` 的语义（`:17-27`）：只有 `None` 取默认值，`0.0` 原样返回。实测：

```text
self_emotion._fnum(0.0,0.5) = 0.0
self_emotion._fnum(None,0.5) = 0.5
```

### 1.3 另两处同类 — VERIFIED（两处都已改；行号已偏移）

| 目标（任务里的旧行号） | 当前实际位置 | 当前代码 | 0.0 是否保留 |
| --- | --- | --- | --- |
| `nightly_brain.py:42`（importance or 0.5） | **`code/tools/nightly_brain.py:51`** | `imp = _fnum(md.get("importance"), 0.5)   # importance 可为 0.0（不重要），不能用 or` | 是（同款 `_fnum`，`:8` 定义） |
| `persona_guard.py:184`（confidence or 0.7） | **`code/tools/persona_guard.py:193`** | `b["confidence"] = round(_fnum(b.get("confidence"), 0.7) * 0.6, 3)` | 是（同款 `_fnum`，`:15` 定义） |

行号偏移原因：两个文件顶部各新增了 `_fnum` 定义与注释（persona_guard +9 行、nightly_brain +9 行），内容本身已替换。三文件内 `grep 'or 0\.'` 只剩 `self_emotion.py:99` 的**注释**，无实际残留。

### 1.4 `RuntimeGuardTests` 是否不再泄漏 env / 模块路径 — **FAILED（仍未恢复原状）**

当前代码（`tests/test_live_data_guard.py:74-82`）：

```python
_old_env = os.environ.get('LYSMOR_DATA_DIR')
os.environ['LYSMOR_DATA_DIR'] = tmp.name
os.environ.setdefault('FISH_ROOT', fr)
import importlib
import standalone_webchat as w
w = importlib.reload(w)                      # ← reload 已经把 DATA_ROOT/13 个路径常量重绑到 tmp
from _isolation import PATH_CONSTANTS, rebind_paths
_saved_paths = {n: getattr(w, n) for n in PATH_CONSTANTS if hasattr(w, n)}   # ← 保存的已经是 tmp 值
rebind_paths(w, tmp.name)
```

`finally`（`:122-135`）把 `_saved_paths`（= tmp 路径）写回模块，然后 `tmp.cleanup()`。

同进程探针实测（真实 `DATA_ROOT` 为 `D:\DSH-PLUGIN\Lysmor\data`）：

```text
BEFORE_DATA_ROOT D:\DSH-PLUGIN\Lysmor\data
Ran 1 test in 0.011s — OK
AFTER_STATE                  same=False exists=False -> C:\Users\ADMINI~1\AppData\Local\Temp\tmpm823cvty\lifekernel\state\life_state.json
AFTER_HOUSE_EVENTS           same=False exists=False -> ...\tmpm823cvty\state\mood_events.jsonl
AFTER_MOOD_EVENTS_CURSOR     same=False exists=False -> ...\tmpm823cvty\state\mood_events_cursor.json
AFTER_MAINT_STATE            same=False exists=False -> ...\tmpm823cvty\state\maintenance.json
AFTER_FIELD_BASELINE         same=False exists=False -> ...\tmpm823cvty\lifekernel\state\field_baseline.json
AFTER_DATA_ROOT              same=False -> C:\Users\ADMINI~1\AppData\Local\Temp\tmpm823cvty
ENV_LYSMOR_AFTER None                       # ✅ LYSMOR_DATA_DIR 已还原
ENV_FISHROOT_AFTER D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime   # ❌ setdefault 新设，未还原
SYSPATH_DELTA 3                             # ❌ lk/fr 两条 + 自身残留
```

根因：`_saved_paths` 在 `reload` **之后**才采集；此时模块的 `DATA_ROOT`/路径常量已被环境变量带到 tmp，保存下来的「旧值」就是临时值，`finally` 还原的是临时值。正确做法是在 `reload` **之前**保存模块路径（或把 reload 放进子进程）。

影响：该用例不直接写真实数据（都写 tmp），但会把「指向已删 tmp 的模块状态」留给同进程后续用例 —— discover 里 `test_live_data_guard` 在 `test_maintenance` / `test_selfcare_sleep` 之前，后续用例若不再 rebind，就会在重建出来的 tmp 目录里读写（顺序依赖）。**这也意味着「真实数据没变」并非完全由逐用例隔离保证，部分是被这个泄漏重定向了。**

### 1.5 负控：连跑两遍 discover，真实三文件 sha 前后一致 — VERIFIED（需对齐到服务 tick 之间）

关键背景：现役 8791 主循环每 ~30s 调一次 `_apply_mood_events`，只要 `now - _MOOD_EVENTS['at'] >= 20` 就**无条件重写游标**（`standalone_webchat.py:1617-1621`）。实测 `mood_events_cursor.json` mtime 序列：`12:44:46.858 → 12:45:16.863 → 12:45:46.871 → 12:46:16.877`（30s 一格），而 `life_state.json` 是 60s 一格（`:46.87`）。

第一次未对齐的窗口里游标 sha 变了（`6d6a22a9…` → `7b304f0a…`），内容 `at=1797396316.863616`（12:45:16.86）正好落在主循环 tick 上，**不是测试写的**。为排除该环境噪声，改为「等到游标刚被服务写一次，再立刻连跑两遍」：

```text
TICK_AT 12:46:17 (waited 7s)
BEFORE 12:46:17
67c6bd78…fb632  data/lifekernel/state/life_state.json   (mtime 12:45:46.871)
d5609e91…6063   data/state/mood_events.jsonl           (mtime 12:16:30.082)
092c356a…034f   data/state/mood_events_cursor.json     (mtime 12:46:16.877)
Ran 263 tests in 0.714s — OK
Ran 263 tests in 0.695s — OK
AFTER 12:46:19
67c6bd78…fb632  (同值，同 mtime)
d5609e91…6063   (同值，同 mtime)
092c356a…034f   (同值，同 mtime)
```

→ **263/263 OK 连跑两遍；三文件 sha 前后逐字节一致**。负控成立（在服务 tick 间隙内测量）。

---

## 2 递质衰减 — VERIFIED

### 2.1 代码：是「回落到基线」，且对 6 个递质生效

`runtime/fish_runtime/lifekernel/life_tick.py`：

```python
_NEURO_BASELINE = {                 # :109
    "adrenaline": 0.05, "cortisol": 0.25, "dopamine": 0.40,
    "oxytocin": 0.40, "noradrenaline": 0.50, "serotonin": 0.55,
}
_NEURO_HALF_LIFE = {                # :117  30/90/30/60/30/120 分钟
    "adrenaline": 1800.0, "cortisol": 5400.0, "dopamine": 1800.0,
    "oxytocin": 3600.0, "noradrenaline": 1800.0, "serotonin": 7200.0,
}

def _decay_to(value, baseline, t_half, dt):        # :127
    v = _num(value, baseline)
    if t_half <= 0 or dt <= 0:
        return _clamp(v)
    return _clamp(baseline + (v - baseline) * (0.5 ** (dt / t_half)))
```

`integrate()`（`:184-187`）：

```python
for k in _NEURO_BASELINE:          # 6 个键，逐个
    if k in state:
        out[k] = round(_decay_to(state.get(k), _NEURO_BASELINE[k],
                                 _NEURO_HALF_LIFE[k], dt), 6)
```

判定：`_decay_to` 是 `base + (v-base)·0.5^(dt/half)`，**不是** `v·0.5^(dt/half)` 衰减到 0；`integrate` 对 6 个递质全部走这条路径（活状态里 6 个键都存在）。

### 2.2 `py -3 -m unittest tests.test_neuro_decay` — 4/4 OK

```text
test_adrenaline_falls_toward_baseline_after_one_half_life ... ok
test_all_neuro_transmitters_decay ... ok
test_resting_value_does_not_drift ... ok
test_zero_dt_keeps_values ... ok
Ran 4 tests in 0.000s
OK
```

数值探针（全部从 1.0 起，24h 后）：

```text
30min: adrenaline 0.525  cortisol 0.845275  dopamine 0.7    oxytocin 0.824264  noradrenaline 0.75  serotonin 0.928403
24h  : adrenaline 0.05   cortisol 0.250011  dopamine 0.4    oxytocin 0.4       noradrenaline 0.5   serotonin 0.55011
基线下: 0.05 / 0.25 / 0.40 / 0.40 / 0.50 / 0.55   ← 回落到静息值，不是 0
noradrenaline 0.3 → 30min 后 0.4（基线 0.5，向上回升）
```

### 2.3 活体：adrenaline 已 < 1.0 且继续降；noradrenaline 从 0.3 向 0.5 回升

`data/lifekernel/state/life_state.json` 实测（同一文件，只看 `last_update` 时刻的值）：

| 时刻 | adrenaline | noradrenaline | 说明 |
| --- | --- | --- | --- |
| 12:32（batch15/16 记录） | **1.0** | **0.3** | 顶格；只升不降的旧缺陷 |
| 12:44:46 | 0.775210 | 0.347325 | 已回落 |
| 12:46:46 | 0.726635 | 0.357551 | 继续降 / 继续升 |
| 12:47:46 | **0.711179** | **0.360805** | 单调，无反弹 |

模型拟合（起点按 12:32:00 的 1.0 / 0.3，`base+(v-base)·0.5^(dt/1800)`）：

```text
12:46:46 dt=886s  model_adrenaline=0.7254 obs=0.726635   model_norad=0.3578 obs=0.357551
12:47:46 dt=946s  model_adrenaline=0.7100 obs=0.711179   model_norad=0.3611 obs=0.360805
```

→ 两个递质都贴着「回归基线」曲线走：adrenaline 向下逼近 0.05，noradrenaline 向上逼近 0.50。**不是「全归零」**：若归零，noradrenaline 只会从 0.3 继续跌向 0；实测它在升。

---

## 3 回归 — VERIFIED

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Python 全量 ×2 | `py -3 -X utf8 -m unittest discover -s tests` | **Ran 263 tests — OK**，两遍均 0 失败（0.714s / 0.695s） |
| Node | `cd dsh-plugin/lysmor-companion && node --test tests/` | **# tests 74 / # pass 74 / # fail 0**（26.46s） |
| 9 端口 | `curl 127.0.0.1:<port>/` | 8002/8003/8005/8006/8007/8009/9455/8791 = **200**；8010 = **404**（既有设计，同 batch16）；51049 = 401（未动） |
| 8005 `/api/state` | HTTP 200 | `adrenaline 0.711 / noradrenaline 0.361 / emotion_level "害羞" / asleep true / energy 0.551 / loneliness 0.298 / valence -0.146` —— **含 `emotion_level`** |
| 8791 三接口 | HTTP 200 | `/api/system-alert` → `{"active": false, "at": 0, "status": "ok", "text": ""}`；`/api/proactive-status` → `{"ok": true, "live": true, "last_tick_at": 1797396376.88, "threshold_secs": 90.0}`；`/api/push` → `{"items": [], "last": 0}` |
| `llm_config.json` | md5 | **`08e7a751fa667b668af56ad14c76d82d`**（与 batch10–16 一致；mtime 08:57:27 未动） |

### 3.1 现役状态与醒来 ETA

12:47:46 的 `life_state.json`：`asleep=true`，`energy=0.5510425684`，`loneliness=0.2983`，`emotion_level="平静"`。

- 入睡阈值 0.30、醒来阈值 **0.85**、睡眠恢复 **0.115/h**（`life_tick.py:48`、`standalone_webchat.py:1315-1316`）。
- ETA = `(0.85 − 0.5510425684) / 0.115 = 2.6163 h` → **约 15:23:45**。
- `sleep_started_at` / `sleep_mem_at` 仍为 0：现役进程 12:41:16 重启时她已在睡，生产者只在「翻转」时写（下次入睡/醒来会写），与 batch16 结论一致。

### 3.2 现役 PID 启动时间 vs 改动文件 mtime

| 端口 | PID | 进程启动 | 对应文件 / mtime | 启动晚于文件？ |
| --- | --- | --- | --- | --- |
| 8002 | 67152 | 12:41:09 | `code/art/gallery_server.py` 09:03:08 | ✅ |
| 8003 | 3200 | 12:41:14 | `code/video/server.py` 12:29:42 | ✅ |
| 8005 | 72680 | 12:41:10 | `code/lifeviz/server.py` 10:46:24 | ✅ |
| 8006 | 75836 | 12:41:11 | `code/brainviz/server.py` 09:03:08 | ✅ |
| 8007 | 72808 | 12:41:12 | `code/houseviz/server.py` 12:02:40 | ✅ |
| 8009 | 77748 | 12:41:13 | `code/hub/server.py` 12:03:03 | ✅ |
| 8010 | 81324 | 12:41:14 | `code/lab/hands/hands_server.py` 09:02:37 | ✅ |
| 9455 | 46220 | 12:41:15 | `code/app/petweb/host_server.py` 2026-12-15 10:24:12 | ✅ |
| 8791 | 44476 | 12:41:16 | `standalone_webchat.py` 12:29:42；`life_tick.py` 12:32:00 | ✅ |

本批改动：`self_emotion.py` 12:40:13、`nightly_brain.py` / `persona_guard.py` 12:40:34、`test_live_data_guard.py` 12:40:48（均为 CLI/测试文件）；9 个常驻进程（12:41:09–16）全部晚于这些 mtime，现役加载的是改动后代码。

---

## 4 关键疑点 / 遗留（按严重度）

1. **`RuntimeGuardTests` 仍泄漏模块状态（本批唯一未收口项）**：`_saved_paths` 在 `importlib.reload` 之后才采集，导致 13 个路径常量与 `DATA_ROOT` 永久指向已删除的 `tmpm823cvty`；`FISH_ROOT` 与 `sys.path`（+3）也泄漏。建议把「保存旧路径」放到 reload 之前，或整条用例改为**子进程**执行（最干净，`reload` 的全局副作用无法局部撤销）。
2. **`SleepStateFieldTests` 的 env 未还原**：路径常量已还原，但 `LYSMOR_DATA_DIR` 仍指向已删临时目录；同进程后续用例若首次 import `standalone_webchat`，会绑定到该临时根。建议 tearDown 同时恢复 env（并与 1.4 同样考虑子进程）。
3. **8005 与 `life_state` 的 `emotion_level` 不一致**：同一时刻 8005 报「害羞」、`life_state.json` 报「平静」（batch16 时是「心动」vs「平静」）。属既有派生口径差异，不是本批改动引入，但会让面板与状态机读数打架，建议上游单独定口径。
4. **263 ≠ batch16 的 260**：差值是并行会话 12:45:00 新增的 `tests/test_wake_chain.py`（3 条）；`test_neuro_decay` 的 4 条在 12:32 就已计入 260。不是丢测试，也不是本批少跑。
5. **仓内仍有 `or 0.x` 同类写法**（本批未承诺清零）：`code/lifeviz/server.py`（trait_*/dad_model 等）、`code/memoryscene/make_scenes.py:149`、`code/tools/recall.py:82` 等；`code/video/server.py` 的 `or 0.0` 对 0 值无差别，可低优。batch17 承诺的 4 个文件内已无实际残留。

---

## 5 我做 / 没做什么

- 只新增本报告 `docs/verify-g-batch17-2026-12-16.md`。
- 临时探针在 `C:/Users/Administrator/AppData/Local/Temp/lysmor_b17/`：`guard_leak_probe.py`（RuntimeGuardTests 模块/env 泄漏）、`sleep_restore_probe.py`（13 常量还原）、`count_tests.py`（逐文件条数）、`run1.log`/`run2.log`。
- 未改源码/测试/配置/`llm_config.json`；未手动写她的状态文件；未 kill 8791/51049；未执行 `git reset/checkout/clean`。
- 运行测试会刷新 `tests/__pycache__` 与 `runtime/.../__pycache__`，并在系统临时目录建删 tmp 目录；真实 `mood_events.jsonl` 全程 sha 未变，`life_state.json` / `mood_events_cursor.json` 仅由现役进程 tick 更新（对齐窗口内 before/after 逐字节相同）。

## 6 结论

1. batch16 的三处 `or`默认与 `SleepStateFieldTests` 路径还原**已修实**；`RuntimeGuardTests` 的「reload 后恢复原状」**未达成**，仍属顺序依赖（真实数据安全，但契约未收口）。
2. 递质衰减**按基线回落**，6 个递质全部生效，活体与模型拟合一致（adrenaline 0.711、noradrenaline 0.361）。
3. 回归面**全绿**：Python 263/263、Node 74/74、9 端口、8005/8791、配置 md5、PID 时序均符合预期；醒来 ETA ≈ 15:23:45。