# verify-g-batch18 — 独立复验 2026-12-16 12:47–12:55 批次（测试间路径/env 泄漏修复）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验人：verify-batch18（独立蓝军，只读取证；仅写本报告）
- 实机时间：2026-12-16 **12:51–12:56 +0800**
- 工作目录：`D:\DSH-PLUGIN\Lysmor`
- 约束遵守：未 `git reset/checkout/clean`；未 kill 8791/51049；未改 `llm_config.json`；未改源码/测试；未手写她的状态文件。探针与日志全部写在 `%TEMP%`（`verify_batch18_probe.py`、`verify_b18_env.py`、`verify_b18_discover.py`、`suite_run1/2.txt`），仓库内只新增本报告。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 泄漏是否真的没了（关键负控） | **FAILED** | `RuntimeGuardTests` 的「reload 前快照」已修好（子项 VERIFIED），但 **env 未还原**；扩到全量 discover 后 `DATA_ROOT` 本身 + 全部 31 个路径常量都指向**已删除**临时目录（另两处 reload 测试无快照）；`restore_module` 契约不足 |
| 2 | 负控（真实数据不被污染） | **VERIFIED** | 全量 discover **267/267 OK 连跑两遍**；`life_state.json` / `mood_events.jsonl` / `mood_events_cursor.json` 前后 sha **完全一致**，`last_update` 未推进、mood_events 绝对不变 |
| 3 | 回归 | **VERIFIED** | 267 条 0 失败；node **74/74**；**9 端口** LISTENING；8791 三接口 200；8005 `/api/state` 200；`llm_config` md5 未变；asleep/energy/loneliness + ETA ≈ 15:23:45 |

> 一句话结论：12:16 那类「写坏真实 mood_events」的**结果**已被挡住（第 2 项负控干净）；但「测试间路径/env 泄漏」这个**机制**在本批只修了 `RuntimeGuardTests` 一处，全量跑完模块仍会被留在已删除的临时目录 + 泄漏 env —— 所以第 1 项判 FAILED。

---

## 1 泄漏是否真的没了 — FAILED

### 1.1 派单口径的探针（同进程跑 3 个模块）— 7 个指定常量 OK，但 env 不 OK

探针：同一进程内 `unittest` 跑 `tests.test_live_data_guard` + `tests.test_selfcare_sleep` + `tests.test_maintenance`，随后读 `standalone_webchat`。

```text
tests 22 fail 0 err 0 skip 0
named7_all_ok True
env_restored False
env_after LYSMOR_DATA_DIR = C:\Users\ADMINI~1\AppData\Local\Temp\tmp3k09bn7y   (运行前：不存在)
env_after FISH_ROOT        = D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime        (运行前：不存在)
```

7 个指定常量逐个核对（全部 `under_repo_data=True` 且目录存在）：

| 常量 | 实测值 | 目录存在 |
| --- | --- | --- |
| `DATA_ROOT` | `D:\DSH-PLUGIN\Lysmor\data` | ✅ |
| `STATE` | `data\lifekernel\state\life_state.json` | ✅ |
| `MEMDB` | `data\livingmemory\livingmemory.db` | ✅ |
| `HOUSE_EVENTS` | `data\state\mood_events.jsonl` | ✅ |
| `MOOD_EVENTS_CURSOR` | `data\state\mood_events_cursor.json` | ✅ |
| `RUNTIME_EVENTS_LOG` | `data\logs\runtime_events.jsonl` | ✅ |
| `FIELD_BASELINE` | `data\lifekernel\state\field_baseline.json` | ✅ |

**但「env 回到运行前状态」这条不成立。** 逐模块归因（每个模块单独子进程，跑完打印 env）：

```text
tests.test_live_data_guard   -> LYSMOR_DATA_DIR=null                FISH_ROOT=null                ✅ 干净
tests.test_selfcare_sleep    -> LYSMOR_DATA_DIR=null                FISH_ROOT=...\fish_runtime    ❌ 泄漏 FISH_ROOT
tests.test_maintenance       -> LYSMOR_DATA_DIR=...\Temp\tmp_5p3ulcw  FISH_ROOT=...\fish_runtime  ❌ 泄漏 LYSMOR_DATA_DIR（指向已删除目录）
```

读码确认：
- `tests/test_maintenance.py:26-40` `setUpClass` 里 `os.environ['LYSMOR_DATA_DIR'] = cls.tmp.name`，`tearDownClass` 只 `restore_paths` + `tmp.cleanup()`，**从头到尾没有保存/还原 env**。
- `tests/test_selfcare_sleep.py` 两个 `tearDown`（`:112-118`、`:162-168`）只还原 `LYSMOR_DATA_DIR`，`setUp` 里 `os.environ.setdefault('FISH_ROOT', ...)`（`:100`、`:150`）**没有对应还原**。

### 1.2 `RuntimeGuardTests` 是否在 reload 之前快照 — VERIFIED（上轮根因已修）

`tests/test_live_data_guard.py:77-86`：

```text
79  import standalone_webchat as w
82  _snap = snapshot_module(w)          # ← 快照
84  os.environ['LYSMOR_DATA_DIR'] = tmp.name
86  w = importlib.reload(w)             # ← 之后才 reload
```

`snapshot_module`（`_isolation.py:76-82`）采集 `SNAPSHOT_EXTRA=('DATA_ROOT',)` + 13 个 `PATH_CONSTANTS`；`finally`（`:116-131`）`restore_module` 回写属性并把 `LYSMOR_DATA_DIR` / `FISH_ROOT` 还原到 `_old_env` / `_old_fish`（不存在则 pop）。**快照在 reload 之前** —— batch17 判 FAILED 的根因（reload 后才存旧值）已修，本子项通过。

### 1.3 `restore_module` 只回写属性、不重新 reload，够不够 — **不够**，三处实证

**(a) 快照名单不全：31 个 `DATA_ROOT` 派生常量只覆盖 13 个。** `PATH_CONSTANTS` 里没有：`CHAT`、`STORE`、`PERSONA_DB`、`PERSONA_ID_FILE`、`ATTACH`、`UPLOADS`、`PUSH_FILE`、`REMINDERS_FILE`、`PROACTIVE_STATE`、`KERNEL_QUEUE`、`TOKEN_STATUS`、`ERROR_REPORT_FILE`、`GALLERY`、`VIDEO_RECENT`、`QQ_RECENT`、`DSH_TURNS`、`RETREAT_STATE`（17 个）。跑完上述 3 个模块后实测：

```text
STRAY(17) = CHAT, STORE, PERSONA_DB, PERSONA_ID_FILE, ATTACH, UPLOADS, PUSH_FILE, REMINDERS_FILE,
            PROACTIVE_STATE, KERNEL_QUEUE, TOKEN_STATUS, ERROR_REPORT_FILE, GALLERY, VIDEO_RECENT,
            QQ_RECENT, DSH_TURNS, RETREAT_STATE
MISSINGDIR = 与 STRAY 同 17 个（目录都已随 tmp.cleanup() 删除）
值形如 C:\Users\ADMINI~1\AppData\Local\Temp\tmp_r4lx07r\lifekernel\state\standalone_chat.db
```

**(b) import 期用路径构造的对象不会被回写：`OUTCOME_TRACKER`。** `standalone_webchat.py:845`：

```python
OUTCOME_TRACKER = OutcomeTracker(OUTCOME_PENDING, OUTCOME_LOG, HOUSE_EVENTS)
```

`OutcomeTracker.__init__` 把三个路径存成实例属性（`outcome_tracker.py:28-35`）。`restore_module` 只改模块属性，**不会重建这个对象**，实测跑完后：

```text
tracker.pending_path = ...\Temp\tmp_r4lx07r\lifekernel\state\proactive_pending.json  under_repo_data=False
tracker.log_path     = ...\Temp\tmp_r4lx07r\logs\proactive_outcome.jsonl            under_repo_data=False
tracker.events_path  = ...\Temp\tmp_r4lx07r\state\mood_events.jsonl                 under_repo_data=False
```

→ 之后任何走 `_record_outcome` 的路径仍会往**已删除的临时目录**写（`_log`/`_save` 里有 `makedirs`，会在 Temp 里重建，静默「假成功」）。

**(c) reload 还把模块运行态整体换成新的**：`_MOOD_EVENTS`、`_HEALTH`、`_MAINT`、`_LIFE_MEM`、`_KERNEL_Q`、`_DECISION_LAST`、`_ANCHOR_REJECTS`、`_APPRAISAL_STREAK`、`USER_CONTACT`、`_KW_CACHE` 这些**不随 `restore_module` 回滚**。它们不是路径依赖（每个都是 reload 后新建的空对象，不会指向旧路径），所以不会写错地方；但「恢复到运行前状态」严格说只做到了「路径」这一半。

**判定**：只回写属性不 re-load **不足**。最小充分修法二选一 —— ①还原 env 之后**再 reload 一次**（全部常量按真实 `DATA_ROOT` 重算，`OUTCOME_TRACKER` 一并重建）；②把「所有以 `DATA_ROOT` 为前缀的模块级 `str` 属性」动态快照（不必维护 13 个白名单），并显式重建 import 期构造对象。

### 1.4 扩到「全量 discover」口径后，泄漏更严重 — 连 `DATA_ROOT` 与 7 个指定常量都失守

同进程 `TestLoader().discover('tests')` 跑完全部 267 条后读模块：

```text
run 267  fail 0  err 0  skip 0
env_after LYSMOR_DATA_DIR = C:\Users\ADMINI~1\AppData\Local\Temp\tmpgytsuhfj   (指向已删除目录，运行前不存在)
env_after FISH_ROOT        = D:\DSH-PLUGIN\Lysmor\runtime\fish_runtime
stray(31) = DATA_ROOT, STATE, MEMDB, HOUSE_EVENTS, MOOD_EVENTS_CURSOR, RUNTIME_EVENTS_LOG, FIELD_BASELINE,
            + 1.3(a) 的 17 个 + ... （31 个全覆盖）
missing_dir = 同上 31 个
```

**根因（第二、第三处 reload 测试没有快照/还原）：**

| 位置 | 代码事实 | 后果 |
| --- | --- | --- |
| `tests/test_life_tick_closure.py:262-269`（`LifeEventMemoryTests`） | `:262` 设 `LYSMOR_DATA_DIR=<tmp>`；`:266` `importlib.reload(w)`；`:268-269` `tearDown` 只有 `self.tmp.cleanup()` | **env 与 31 个常量全留在已删除 tmp**；且这是本文件里唯一「设 env + reload」的用例，`test_life_tick_closure` 排在 `test_live_data_guard` 之前 |
| `tests/test_wake_chain.py:34-48`（`WakeChainTests`） | `:35` 设 env tmp；`:38` `reload(w)`；`tearDown` 只 `restore_paths`（13 个）+ 把 env 还原成**已被上游泄漏的 tmp 值** | 字母序最后一个测试类，**终态**就是「`DATA_ROOT` + 31 常量 = 它自己的已删除 tmp」，本探针看到的 `tmpgytsuhfj` 即此 |
| `tests/test_maintenance.py:26-40` | 见 1.1 | 把 `LYSMOR_DATA_DIR` 泄漏给后续所有 reload |

→ 只要后续还有一次 `reload`，`DATA_ROOT` 就会被算成「泄漏的 tmp 目录」，于是 7 个指定常量也一起失守。这就是为什么「3 模块口径」看着干净、**全量跑完却不干净**。

### 1.5 危害定界（本批未造成真实污染，但机制仍在）

- 三个真实状态文件在两遍全量跑前后 sha 完全一致（见第 2 项），说明**本批没有写脏真实数据**；
- 但「模块常量 = 已删除 tmp」会让同进程后续代码 `makedirs` 到 Temp 里静默成功、或 `FileNotFoundError` 被 `except` 吞掉，属于**测试可信度**问题（用例可能空转绿）；
- 若将来某条测试在泄漏态下调用 `_log_chat_appraisal` / `_apply_mood_events`，仍会重演 12:16 事故，只是这次落点在 Temp 而非真实 `data/`——**闸门靠的是没调用，不是路径正确**。

---

## 2 负控（真实数据不被测试污染）— VERIFIED

两遍 `py -3 -X utf8 -m unittest discover -s tests`，每遍前后取 sha256 并读 `last_update`：

| 时点 | life_state.json | mood_events.jsonl | mood_events_cursor.json | last_update / asleep / energy / loneliness |
| --- | --- | --- | --- | --- |
| 基线 12:52:49 | `6e647f14…b9009b66` | `d5609e91…08866063` | `c547dd1e…b0cc2a6c` | 1797396768.811872 / True / 0.561 / 0.302 |
| 第 1 遍后 12:52:56 | `6e647f14…b9009b66` | `d5609e91…08866063` | `c547dd1e…b0cc2a6c` | 1797396768.811872 / True / 0.561 / 0.302 |
| 第 2 遍后 12:52:57 | `6e647f14…b9009b66` | `d5609e91…08866063` | `c547dd1e…b0cc2a6c` | 1797396768.811872 / True / 0.561 / 0.302 |

- 两遍均 `Ran 267 tests` + `OK`（exit 0），0 failure / 0 error / 0 skip。
- `mood_events.jsonl` 与 `mood_events_cursor.json` **逐字节不变** —— 这是强信号：合成事件只要写进去 sha 必变（12:16 事故就是 112 条 `t=1000.0`）。
- `life_state.json` sha 也未变、`last_update` 未推进：本窗口内 8791 的 tick 没落盘（相邻观测：12:53:48 tick 到 1797396828.82，晚于两遍跑完），因此**本次「没变」不能用现役写入来解释**；若 sha 变了，判据是「`last_update` 只单调推进 + mood_events 绝对不变」才算现役写，本批未出现该情形。

---

## 3 回归 — VERIFIED

| 项 | 结果 |
| --- | --- |
| Python 全量 | **267/267 OK ×2**（0 fail / 0 error / 0 skip；batch17 为 263，本批 +4） |
| `dsh-plugin/lysmor-companion && node --test tests/` | **tests 74 / pass 74 / fail 0**（1..74） |
| 9 端口 | `8002, 8003, 8005, 8006, 8007, 8009, 8010, 9455, 8791` **9/9 LISTENING** |
| 8791 `/api/system-alert` | 200 `{"active": false, "at": 0, "status": "ok", "text": ""}` |
| 8791 `/api/field-audit` | 200 `{"ok": true, "total": 180, "moved": 18, "frozen_count": 161, "watching_since": 1797387064.738…}` |
| 8791 `/api/behavior?limit=2` | 200 `count=86`，最近两条 `action=startup`；`summary=最近一次：动作=startup 选中=- 最高概率=-` |
| 8005 `/api/state` | 200；`emotion_level=害羞`，`energy=0.563`，`loneliness=0.302`，`irritability=0.069`，`asleep=True`，`pad={pleasure:-0.1408, arousal:0.5596, dominance:0.3309}` |
| `llm_config.json` md5 | **`08e7a751fa667b668af56ad14c76d82d`**（与 batch10–17 一致，未变） |
| 现役 asleep / energy / loneliness | `True / 0.5626 / 0.3023`（`life_state.json`，12:53:48 tick） |
| 醒来 ETA | `(0.85 − 0.5626) / 0.115 = 2.499 h` → 以 12:53:48 计 **≈ 15:23:45**（每 tick 重算；`sleep_started_at=0` 仍是旧代码遗留空档，非本批引入） |

---

## 4 建议（按优先级）

1. **P1｜补全 reload 测试的快照/还原**：`LifeEventMemoryTests`（`test_life_tick_closure.py:260-269`）与 `WakeChainTests`（`test_wake_chain.py:34-48`）都应在 reload 前 `snapshot_module`、`finally` 里 `restore_module` + 还原 env；或统一改成一个 `isolated_webchat()` 上下文管理器，杜绝「各自手写 setUp/tearDown」。
2. **P1｜`_isolation` 契约升级**：不要维护 13 个常量白名单 —— 动态快照所有「以 `DATA_ROOT` 为前缀的模块级 `str` 属性」，并显式重建 `OUTCOME_TRACKER`（或干脆「还原 env 后 re-load」）。
3. **P2｜补 env 还原**：`test_maintenance.py:setUpClass`、`test_selfcare_sleep.py` 的 `FISH_ROOT`。
4. **P2｜加一条自检守卫**：全量 discover 之后断言「`DATA_ROOT` 及其派生常量全部 under `repo/data` 且目录存在」+「`LYSMOR_DATA_DIR`/`FISH_ROOT` 等于运行前」，让这类泄漏**红在 CI**，而不是靠每批人工探针。

---

## 附：证据文件

- 探针：`%TEMP%\verify_batch18_probe.py`（3 模块 + 7 常量/env）、`%TEMP%\verify_b18_env.py`（逐模块 env 归因）、`%TEMP%\verify_b18_discover.py`（全量 discover + 31 常量/env/tracker）。
- 日志：`%TEMP%\suite_run1.txt`、`%TEMP%\suite_run2.txt`、`%TEMP%\probe18b.txt`。
- 仓库内仅新增本文件，无源码/测试/配置改动。
