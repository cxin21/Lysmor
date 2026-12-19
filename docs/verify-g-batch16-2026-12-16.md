# 复核报告 · batch16（隔离补齐 / 守卫判别力 / `_fnum` 67 处 / 状态复验）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch16（独立蓝军，只读取证）
- 实机时间：2026-12-16 **12:31–12:39 +0800**（末次快照 12:38）
- 复核面：`tests/_isolation.py`、`tests/test_selfcare_sleep.py`、`tests/test_maintenance.py`、`tests/test_route_wiring.py`、`tests/test_live_data_guard.py`；4 个 `_fnum` 文件；现役 9 服务、8005 `/api/state`、8791 三接口；真实 `life_state.json` / `mood_events.jsonl`。
- 约束遵守：未改源码/测试/配置/`llm_config.json`/活库，未手动改她的状态文件；未 `git reset/checkout/clean`；未 kill/重启 8791/51049；临时探针全部写在 `%TEMP%/lysmor_b16/`，仓库里只新增本报告。
- 并发提示：现役 9 进程已于 **12:32:22–12:32:29** 重启（PID 与 batch15 不同）；`life_state.json` 由现役进程每分钟 tick 更新，故跨运行窗口 sha 会自然变化；**每个验证窗口的 before/after 均逐字节相同**（见 §1/§3）。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 隔离补齐 | **PARTIAL** | 三处都调了 `rebind_paths`，负控零变化；但 `SleepStateFieldTests` **没有在 tearDown 调用 `restore_paths`**，`rebind_paths` 覆盖的 13 个路径常量泄漏到已删临时目录（探针抽查了其中 5 个；另：`RuntimeGuardTests` 的 `importlib.reload` 也泄漏全局模块状态） |
| 2 | 守卫不空转 | **VERIFIED** | 用例先写 `cursor line=0` 再测；临时副本注释掉时间过滤后该用例 **FAIL**（`-0.2 not >= -0.05`），真仓库 3 条 OK |
| 3 | `_fnum` 67 处替换 | **PARTIAL** | 4 文件各 1 个定义、67 调用点、语义正确；但 4 文件内仍有 7 处 `float(... or 0.x)` 残留，其中 **`code/tools/self_emotion.py:98` 的 `or 0.5` 是真残留（0.0 仍被覆盖）**；全仓另有 8 处非零残留；discover 实测 **260**（非 256） |
| 4 | 状态是否正常 | **VERIFIED** | 8005 实测 dopamine 0.541 / cortisol 0.440 / valence -0.155 / irritability 0.146；irritability 低于 0.25 系 15min 半衰期自然回落；`mood_events` 仍 3 行、0 合成、游标 3 |

---

## 1. 隔离补齐 — PARTIAL

### 1.1 三处 rebind / restore 对照

| 用例类 | `rebind_paths` | 还原 | 代码位置 | 判定 |
| --- | --- | --- | --- | --- |
| `SleepStateFieldTests` | ✅ 每用例 setUp | ❌ **无**（tearDown 只 `tmp.cleanup()`） | `tests/test_selfcare_sleep.py:141-153`（rebind 在 148，tearDown 在 152） | **不合格** |
| `MaintenanceTests`（`test_maintenance`） | ✅ setUpClass | ✅ tearDownClass `restore_paths` | `tests/test_maintenance.py:27-40`（rebind 34，restore 39） | 合格 |
| `RouteWiringTests`（`test_route_wiring`） | ✅ setUpClass | ✅ tearDownClass `restore_paths` | `tests/test_route_wiring.py:27-40`（rebind 34，restore 39） | 合格 |

注：`SelfCareMemoryKindTests`（同文件 94-110）有 rebind + restore，不在本次三点清单内但正常。

### 1.2 指定负控：同进程先 `test_harness_noise` 再 `test_selfcare_sleep`

```bash
py -3 -X utf8 -m unittest -v tests.test_harness_noise tests.test_selfcare_sleep
# Ran 15 tests in 0.041s — OK
```

| 对象 | 跑之前 | 跑之后 | 结论 |
| --- | --- | --- | --- |
| `data/lifekernel/state/life_state.json` sha256 | `3b9443c1…d59b`（mtime 12:32:05.693） | `3b9443c1…d59b`（同 mtime） | **不变** |
| `data/state/mood_events.jsonl` sha256 | `d5609e91…6063`（mtime 12:16:30.082） | `d5609e91…6063`（同 mtime） | **不变** |

### 1.3 换序负控：同进程 `selfcare → maintenance → route`（故意让泄漏先发生）

```bash
py -3 -X utf8 -m unittest -v tests.test_selfcare_sleep tests.test_maintenance tests.test_route_wiring
# Ran 24 tests in 0.126s — OK
```

| 对象 | 跑之前 | 跑之后 |
| --- | --- | --- |
| `life_state.json` sha256 | `7bb3a1f1…8dd2` | `7bb3a1f1…8dd2`（不变） |
| `mood_events.jsonl` sha256 | `d5609e91…6063` | `d5609e91…6063`（不变） |

→ 写保护成立：即使 `SleepStateFieldTests` 先泄漏，真实数据仍未变。但「还原」要求未满足，见下。

### 1.4 关键缺陷：`SleepStateFieldTests` 不还原（实测）

临时探针（`%TEMP%/lysmor_b16/isolation_probe.py`、`restore_probe.py`，仅读写临时目录）先按真实顺序 `import test_harness_noise` 拿到真实 `DATA_ROOT`，再跑各用例类并打印 `w.STATE`：

```text
REAL                                   D:\DSH-PLUGIN\Lysmor\data\lifekernel\state\life_state.json
test_maintenance.MaintenanceTests      RESTORED True
test_route_wiring.RouteWiringTests     RESTORED True
test_route_wiring.NoDuplicate…         RESTORED True
SleepStateFieldTests                   STATE_AFTER C:\Users\ADMINI~1\AppData\Local\Temp\tmp_07nhs7_\life_state.json  RESTORED False  EXISTS False
```

另一次探针抽查了 5 个常量（`rebind_paths` 实际覆盖 13 个路径常量，均会泄漏），全部指向同一个已删除临时目录：

```text
AFTER: STATE, HOUSE_EVENTS, MOOD_EVENTS_CURSOR, MAINT_STATE, FIELD_BASELINE
       -> C:\Users\ADMINI~1\AppData\Local\Temp\tmpvkpv9gws\<name>（目录已不存在）
LEAKED ['STATE', 'HOUSE_EVENTS', 'MOOD_EVENTS_CURSOR', 'MAINT_STATE', 'FIELD_BASELINE']
```

并且泄漏会传给下一个用例的基线：在 `SleepStateFieldTests` 之后再跑 `MaintenanceTests`，9 条全 OK，但结束后 13 个常量仍全部指向 `tmpvkpv9gws`（`MaintenanceTests` 的 `restore_paths` 还原的是被污染后的旧值，不是真实路径；抽查的 5 个均如此）。

**影响判断**：因为 `SleepStateFieldTests` 在写之前先 rebind，所以不会写真实 `data/`；但「每个写型用例自己隔离并还原」的契约没有达成，后续测试看到的是别人的临时路径（或扁平化路径），属于测试间污染/顺序依赖，不是可接受的收口。

### 1.5 补充：`RuntimeGuardTests` 自身也泄漏模块状态

`tests/test_live_data_guard.py:76-78` 用 `importlib.reload(standalone_webchat)` 把全局模块重载到临时 `DATA_ROOT`，测试结束只 `tmp.cleanup()`，不还原 `DATA_ROOT`/环境变量/路径常量。探针实测：

```text
BEFORE DATA_ROOT = D:\DSH-PLUGIN\Lysmor\data
AFTER  DATA_ROOT = C:\Users\ADMINI~1\AppData\Local\Temp\tmpsnctfmkx（已删除）
       LYSMOR_DATA_DIR = 同上; STATE/HOUSE_EVENTS/MOOD_EVENTS_CURSOR 均在 tmpsnctfmkx 下; EXISTS False
```

该用例不写真实数据，但把重载后的临时路径留给同进程后续测试（discover 中它在 `test_maintenance` / `test_selfcare_sleep` 之前）。本轮 260 条全绿说明后续用例自己又 rebind 了，但这是顺序依赖而非逐用例自洽。

---

## 2. 守卫不空转 — VERIFIED

### 2.1 `RuntimeGuardTests` 已先写游标

`tests/test_live_data_guard.py:100-106`：

```python
os.makedirs(os.path.dirname(w.MOOD_EVENTS_CURSOR), exist_ok=True)
with open(w.MOOD_EVENTS_CURSOR, 'w', encoding='utf-8') as f:
    _json2.dump({'line': 0, 'at': now}, f)      # 关键：先写游标 0，避免 first_run 跳过全部行
w._MOOD_EVENTS['at'] = 0.0
w._apply_mood_events(now)
```

断言：合成事件后 `valence >= -0.05`（`:108`），且真实 `water_drink` 必须生效 `thirst < 0.35`（`:114`）。游标先写 ✓。

### 2.2 负控：临时副本注释掉过滤 → 用例变红

在 `%TEMP%/lysmor_b16/regression/` 的完整 `runtime/fish_runtime` + tests 副本里，仅把 `standalone_webchat.py:1593` 的
`if abs(float(now) - _t) > 86400.0 and _t > 0:` 改成 `if False:  # MUTATION batch16`（原仓库未动）。

| 场景 | 命令 | 结果 |
| --- | --- | --- |
| 未变异副本（对照） | `py -3 -X utf8 -m unittest -v tests.test_live_data_guard.RuntimeGuardTests` | `Ran 1 test in 0.096s — OK`，日志 `[事件消费] 跳过 1 条时间戳异常的事件` |
| 变异副本（过滤关闭） | 同上 | **FAIL**：`AssertionError: -0.2 not greater than or equal to -0.05 : 合成时间戳事件不该改变她的效价`（`Ran 1 test in 0.097s — FAILED (failures=1)`，exit 1） |
| 真仓库 | `py -3 -X utf8 -m unittest -v tests.test_live_data_guard` | `Ran 3 tests in 0.068s — OK` |

→ 该用例具备判别力，不再是「消费者打坏也绿」。

---

## 3. `_fnum` 67 处替换 — PARTIAL

### 3.1 定义与调用点计数（AST 审计，`%TEMP%/lysmor_b16/audit_fnum.py`）

| 文件 | `def _fnum` 数 | 调用点 | 定义行 |
| --- | --- | --- | --- |
| `runtime/fish_runtime/lifekernel/mood_prompt_core.py` | 1 | 4 | :9 |
| `runtime/fish_runtime/lifekernel/standalone_webchat.py` | 1 | 18 | :8 |
| `code/video/server.py` | 1 | 43 | :3 |
| `code/tools/self_emotion.py` | 1 | 2 | :17 |
| **合计** | **4（每文件 1，无重复）** | **67** | — |

四个函数体源码逐字相同（`bodies_identical=True`）。无第二处定义/同名覆盖；`test_route_wiring.NoDuplicateModuleConstantsTests` 通过。

### 3.2 语义抽查（直接执行 4 份 `def _fnum` 源码）

```text
_fnum(0.0, 0.5)  = 0.0      _fnum(0, 0.5)     = 0.0
_fnum(None, 0.5) = 0.5      _fnum('0.0', 0.5) = 0.0
_fnum('bad', 0.5)= 0.5      _fnum(False, 0.5) = 0.0
OLD vs NEW:  value=0.0 default=0.5  -> float(0.0 or 0.5)=0.5  vs  _fnum(0.0,0.5)=0.0
             value=0.0 default=0.58 -> float(0.0 or 0.58)=0.58 vs _fnum(0.0,0.58)=0.0
             value=None default=0.5 -> 0.5 vs 0.5
```

三处现场（调用点）核对：

| 位置 | 代码 | 0.0 结果 | None 结果 | 判定 |
| --- | --- | --- | --- | --- |
| energy | `code/video/server.py:1899` `e = _fnum(st.get("energy"), 0.5)` | 0.0（旧 `or 0.5` 会变 0.5） | 0.5 | ✅ 不再被默认覆盖 |
| self_worth | `mood_prompt_core.py:858` `worth = _fnum(state.get("self_worth"), 0.5)` | 0.0 | 0.5 | ✅ |
| trait_* | `standalone_webchat.py:1457/1460/1461`（resilience 0.58 / warmth 0.5 / sensitivity 0.5） | 0.0 | 对应默认 | ✅ |

### 3.3 残留扫描（关键疑点）

4 个文件内的 `float(... .get(...) or 0.x)` 残留（7 处）：

| 文件:行 | 残留 | fallback | 是否影响语义 |
| --- | --- | --- | --- |
| **`code/tools/self_emotion.py:98`** | `prev = float(json.load(io.open(OUT, encoding="utf-8")).get("worth") or 0.5)` | **0.5** | **是**：worth=0.0 仍被替换成 0.5，再参与 `0.6*raw + 0.4*prev` 平滑 |
| `mood_prompt_core.py:896` | `float(state.get("period_relief", 0.0) or 0.0)` | 0.0 | 否（0.0→0.0） |
| `standalone_webchat.py:104` | `float((st or {}).get("last_user_at") or 0.0)` | 0.0 | 否 |
| `standalone_webchat.py:1666` | `float(st.get("last_%s" % task) or 0.0)` | 0.0 | 否 |
| `standalone_webchat.py:1670` | `float(st.get("last_%s_attempt" % task) or 0.0)` | 0.0 | 否 |
| `standalone_webchat.py:1731` | `float(st.get(key) or 0.0)` | 0.0 | 否 |
| `code/video/server.py:3278` | `float(st.get("last", {}).get(kind) or 0)` | 0 | 否 |

→ 「67 处替换」本身对得上，但同一批 4 个文件里仍漏了 **1 处会改变 0.0 语义**的旧写法（self_emotion `worth`，`or 0.5`）。

4 个文件之外，按同一模式仍有 8 处非零 fallback（说明「全仓扫出 67 处」的扫法不完整；本行不作为 4 文件替换的否定，但列出）：

```text
code/lab/memory_brain/companion_brain.py:133  importance or 0.5
code/lifeviz/server.py:465  dad_model or 0.55
code/lifeviz/server.py:466  trait_warmth or 0.5
code/lifeviz/server.py:467  trait_sensitivity or 0.5
code/lifeviz/server.py:468  trait_resilience or 0.5
code/memoryscene/make_scenes.py:149  importance or 0.5
code/tools/nightly_brain.py:42  importance or 0.5
code/tools/persona_guard.py:184  confidence or 0.7
（另有 runtime/fish_runtime.bak-… 历史副本，已忽略）
```

### 3.4 回归

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| Python 全量 | `py -3 -X utf8 -m unittest discover -s tests` | **Ran 260 tests in 0.814s — OK**（exit 0） |
| Node | `cd dsh-plugin/lysmor-companion && node --test tests/` | **# tests 74 / # pass 74 / # fail 0**（26.3s） |
| 真实数据（全量前后） | sha256 | `life_state` `0de59008…58efe` → 同值；`mood_events` `d5609e91…6063` → 同值 |
| 9 端口 | `http://127.0.0.1:<port>/` | 8×200（8002/8003/8005/8006/8007/8009/9455/8791）+ 8010 **404**（既有设计） |
| 51049（DSH GUI） | 未动 | 401（未 kill/重启） |
| 8005 `/api/state` | HTTP 200 | 见 §4 |
| 8791 三接口 | HTTP | `/api/system-alert` 200 `{"active": false, "status": "ok"}`；`/api/proactive-status` 200 `live=true`；`/api/push` 200 `{"items": [], "last": 0}` |
| `llm_config.json` | md5 | **`08e7a751fa667b668af56ad14c76d82d`**（与 batch10–15 一致；mtime 08:57:27） |

**关于 260 ≠ 256**：batch15 的旧日志 `%TEMP%/lysmor_unittest.txt`（12:22:02）为 `Ran 256 tests`；当前 discover 为 **260**。12:20 之后被改动的测试文件只有 `test_selfcare_sleep.py` / `test_maintenance.py` / `test_route_wiring.py`（12:27:45）与 `test_live_data_guard.py`（12:28:50）；guard 仍 3 条（与 batch15 相同），三处现共 **10+9+5=24 条**（与 plan §33.6「24 条 OK」一致）。增量只能来自这三处文件（guard 仍 3 条，selfcare/maintenance/route 现共 24 条）；batch15 的旧日志只有点号、未留测试名，故不点名具体 4 条。**结论：260/260 绿；任务里的「应 256」是旧基线。**

### 3.5 现役进程启动时间 vs 文件 mtime

| 端口 | PID | 进程启动 | 相关文件 | 文件 mtime | 启动晚于文件？ |
| --- | --- | --- | --- | --- | --- |
| 8002 | 77028 | 12:32:22 | `code/art/gallery_server.py` | 09:03:08 | ✅ |
| 8003 | 71536 | 12:32:27 | `code/video/server.py` | **12:29:42** | ✅ |
| 8005 | 75300 | 12:32:23 | `code/lifeviz/server.py` | 10:46:24 | ✅ |
| 8006 | 67124 | 12:32:23 | `code/brainviz/server.py` | 09:03:08 | ✅ |
| 8007 | 82192 | 12:32:24 | `code/houseviz/server.py` | 12:02:40 | ✅ |
| 8009 | 71472 | 12:32:25 | `code/hub/server.py` | 12:03:03 | ✅ |
| 8010 | 85000 | 12:32:26 | `code/lab/hands/hands_server.py` | 09:02:37 | ✅ |
| 9455 | 81248 | 12:32:28 | `code/app/petweb/host_server.py` | 2026-12-15 10:24:12 | ✅ |
| 8791 | 82412 | 12:32:29 | `standalone_webchat.py` / `mood_prompt_core.py` | **12:29:42** | ✅ |

`code/tools/self_emotion.py` 非常驻服务（无端口）；4 个 `_fnum` 文件均为 12:29:42，全部早于 9 进程启动（12:32:22–29），现役加载的是替换后版本。

---

## 4. 状态是否正常 — VERIFIED

### 4.1 8005 `/api/state` 与 life_state 对齐

| 时间 | dopamine | cortisol | valence | irritability | 来源 |
| --- | --- | --- | --- | --- | --- |
| 12:35 | 0.551 | 0.445 | -0.158 | 0.168 | 8005 `/api/state` |
| 12:38 | 0.541 | 0.440 | -0.155 | 0.146 | 8005 `/api/state` |
| 12:37:53 | 0.541247 | 0.440132 | -0.155486 | 0.1464 | `life_state.json` 直读 |
| 基线（`field_baseline`） | 0.56 | 0.4482 | -0.175499 | 0.3876 | `data/lifekernel/state/field_baseline.json` |

- 前三项与「0.56/0.448/-0.16」接近（差 ≤0.02/≤0.008/≤0.005），无 1.0 顶格、无 -0.989。
- irritability 0.146 低于 0.25，但不是异常：batch15 在 12:25:48 实测 0.2514；到 12:37:53 约 12.1 分钟，按 15 分钟半衰期 `0.2514 × 0.5^(12.1/15) ≈ 0.144`，实测 0.1464 吻合。属自然回落，不是清零/覆盖。
- 8005 的 `emotion_level` 仍显示「心动」而 `life_state.emotion_level` 为「平静」（adrenaline 0.8886 偏高导致派生差异）；adrenaline 已在按 30min 半衰期回落（batch15 记的 1.0 → 0.8886），属已知待办，不影响本节四字段判定。
- 现役 asleep=true，energy=0.5313，loneliness=0.2915；`sleep_started_at`/`sleep_mem_at` 仍为 0（进程 12:32:29 重启时她已在睡、未发生 flip，生产者只在翻转时写；下次入睡/醒来会写入）。
- 醒来 ETA：`(0.85 − 0.5313) / 0.115 = 2.771h` → 约 **15:24:24**（12:38 快照）。

### 4.2 真实 `mood_events` 仍 3 行 / 0 合成

```text
lines = 3   size = 203   mtime = 2026-12-16 12:16:30.082
sha256 = d5609e91754e7a948a283d6c87ed0c52a5ab2cb9ed2bde6df4c4136708866063
t < 1e8 的合成事件 = 0；cursor = {"line": 3, "at": 1797395...}
```

`data/logs/runtime_events.jsonl` 最后一条 `mood_events` 记录为 `t=1797394406.159`（约 12:13:26，applied=7/read=7）；之后无任何 `mood_events` 应用记录，与「合成事件已清零、游标停在 3」一致。

---

## 5. 我做 / 没做什么

- 只新增本报告；临时脚本/探针副本在 `C:\Users\Administrator\AppData\Local\Temp\lysmor_b16\`（`audit_fnum.py`、`isolation_probe.py`、`restore_probe.py`、`guard_leak_probe.py`、`mutate.py`、`check_live.py`、`final_live.py`、`regression/`、`unittest.log`、`reorder.log`）。
- 未改源码/测试/配置/`llm_config.json`；未手动写她的状态文件；未 kill/重启任何进程；未执行 `git reset/checkout/clean`。
- 运行测试会刷新 `tests/__pycache__`/`runtime/.../__pycache__` 并产生系统临时目录；真实 `mood_events.jsonl` 全程 sha 未变，`life_state.json` 仅由现役进程的每分钟 tick 更新（每个验证窗口 before/after 相同）。

## 6. 结论 / 留给上游的两件事

1. **`SleepStateFieldTests` 补 `restore_paths`**（`tests/test_selfcare_sleep.py:152` tearDown），并建议 `RuntimeGuardTests` 在 `finally` 里恢复模块/环境（或改为子进程跑），否则「逐用例隔离」仍不成立；真实数据目前安全，但顺序依赖仍在。
2. **`code/tools/self_emotion.py:98` 的 `worth or 0.5` 纳入 `_fnum` 替换**；若目标是「全仓同类写法清零」，另 8 处（lifeviz trait_*/dad_model、importance 等）也应排期或明确排除。
