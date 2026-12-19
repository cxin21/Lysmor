# verify-g-batch20 — 独立复验 2026-12-16 13:05–13:10 批次（batch19 三条建议修复）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复验人：verify-batch20（独立蓝军，只读取证；仅写本报告）
- 实机时间：2026-12-16 **13:09–13:14 +0800**
- 工作目录：`D:/DSH-PLUGIN/Lysmor`
- 约束遵守：未 `git reset/checkout/clean`；未 kill 8791/51049；未改 `llm_config.json`；未改源码/测试；未手写她的状态文件。探针与变异副本全部在 `%TEMP%`（`verify_b20_rum.py`、`verify_b20_leak.py`、`verify_b20_sanitize.py`、`verify_b19_*` 同法），仓库内只新增本报告。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 反刍接线（新位置 + 判别力） | **VERIFIED** | `_ev_rum` 已移到 `if changed:` **之前**（源码位置 2550 < 3106），且仅真抬高才置 `changed`；真实夸奖事件 0.2→**0.35**，关掉新分支的副本 0.2→**0.2**（可判别）；纯 appraisal 事件 `applied=1`（副本 `=0`）；`tests.test_rumination_wiring` **7/7 OK** |
| 2 | 泄漏闭合（FISH_ROOT + 净化判据） | **VERIFIED** | 同进程全量 270 条后：37 个路径常量 **0** 个指向 temp、`DATA_ROOT` 真实、`LYSMOR_DATA_DIR` 与 `FISH_ROOT` 均回到 `None`；`tests/` 无 `setdefault('FISH_ROOT'` 残留；`_is_under` 用 `commonpath`，`/tmp-evil` 不误判；关掉净化的副本**复现**泄漏。唯一疑点：调用方把 temp 根 `lower()` 后再比，Windows 下「位于 temp 下→丢弃」分支恒 False（见 2.4） |
| 3 | 回归 | **VERIFIED** | Python **270/270 OK**；node **74/74 pass**；**9/9 端口** LISTENING；8005 `/api/state` 200；8791 三接口 200；`llm_config` md5 **未变**；asleep `True` / energy `0.596184` / loneliness `0.314`；醒来 ETA **≈ 15:23:45**；`mood_events.jsonl` 前后 sha 完全一致 |

> 一句话结论：batch19 的三条建议全部落地且**可判别**。唯一残留是净化判据在 Windows 的大小写死角（temp 分支失效、仅靠 isdir 兜底），不影响本批四项验收，但属该判据的潜在缺陷。

---

## 1 反刍接线（新位置 + 判别力）— VERIFIED

### 1.1 读码：新位置在 `if changed:` 之前，且只在抬高时置 changed

`runtime/fish_runtime/lifekernel/life_tick.py`：

- `:305-317` `_ev_rum` 整段（顶层键 + `ev["appraisal"]["rumination"]` 两种形状都读）；
- `:315-317` `if _ev_rum is not None and _ev_rum > _num(out.get("rumination"), 0.0): ... changed = True` —— 只有**真的抬高**才置 `changed`；
- `:318` 才是 `if changed:`。

行为验证（`inspect.getsource(lt.apply_events)`）：`_ev_rum` 起点 **2550** < `if changed:` 起点 **3106**。

### 1.2 负控：真实夸奖事件（不是凶话）

探针 `%TEMP%/verify_b20_rum.py`：隔离环境内调用真实 `_log_chat_appraisal('你今天好乖，辛苦了', now)`，把落盘事件读回再 `apply_events`；另做变异副本（只把 `_ev_rum` 新分支替换为 `pass`，其余不动）。

```text
EV_WHY praise
EV_APPRAISAL_RUMINATION 0.35
EV_VALENCE 0.198   # 其余增量：adrenaline 0.14 / dopamine 0.02 / oxytocin 0.03（全为正，旧负性规则不触发）
REAL_APPLIED 1  RUM 0.2 -> 0.35
MUT_APPLIED  1  RUM 0.2 -> 0.2      # 关掉新分支后读不到 0.35
DISCRIMINATES True
```

### 1.3 纯 appraisal 事件：applied=1（不是 0）

事件 `{"type":"chat_appraisal","t":1.0,"appraisal":{"rumination":0.5}}`，无任何情绪增量：

```text
PURE_APPLIED     1  RUM 0.2 -> 0.5
PURE_MUT_APPLIED 0  RUM 0.2        # 副本里只剩 0（证明 applied=1 来自新分支，不是旧的 if changed 路径）
```

### 1.4 单测

`py -3 -X utf8 -m unittest tests.test_rumination_wiring -v` → **Ran 7 tests ... OK**（appraisal 形状 / 顶层键 / 取 max 不叠加 / 负性旧规则不回归 / half_life / 纯 appraisal applied=1 / praise 判别）。

**结论（第 1 项）**：位置、条件、判别力、纯 appraisal 计数全部符合派单要求 → **VERIFIED**。

---

## 2 泄漏是否彻底闭合 — VERIFIED（1 个判据死角见 2.4）

### 2.1 同进程跑完全量后读模块

探针 `%TEMP%/verify_b20_leak.py`：记录 env → `import standalone_webchat` → `TestLoader().discover(tests)` 跑全量 → 再扫模块属性。

```text
BEFORE_ENV {'LYSMOR_DATA_DIR': None, 'FISH_ROOT': None}
BEFORE_DATA_ROOT D:\DSH-PLUGIN\Lysmor\data
SUITE ran=270 fail=0 err=0 skip=0
AFTER_ENV {'LYSMOR_DATA_DIR': None, 'FISH_ROOT': None}
ENV_RESTORED True
PATHLIKE_CONST_COUNT 37
STRAY_TEMP 0 []
DATA_ROOT D:\DSH-PLUGIN\Lysmor\data exists True under_repo True
TRACKER pending_path ...\data\lifekernel\state\proactive_pending.json under_temp False
TRACKER log_path     ...\data\logs\proactive_outcome.jsonl      under_temp False
TRACKER events_path  ...\data\state\mood_events.jsonl           under_temp False
STRICT_ALL_TEMP_BAD 0 []
```

- 37 个路径型大写常量逐一 realpath 判定：**0** 个落在系统 temp；放宽到所有大写属性 repr 仍 **0**。
- `DATA_ROOT` 真实存在；`OUTCOME_TRACKER` 三路径随 reload 回到真实根。
- `LYSMOR_DATA_DIR` 与 `FISH_ROOT` 都回到运行前的 `None`（batch19 的 `FISH_ROOT` 残留已闭合）。

### 2.2 读码：`_is_under` 用 `commonpath`，不是 `startswith`

`tests/_isolation.py:95-100`：

```python
def _is_under(path, root):
    try:
        return os.path.commonpath([os.path.realpath(path), root]) == root
    except (OSError, ValueError):
        return False
```

前缀判据实测（`inside` / `tmp-evil` / `TempRealData`，根传原大小写）：

```text
IS_UNDER ORIG_CASE inside        True
IS_UNDER ORIG_CASE tmp-evil      False
IS_UNDER ORIG_CASE tmp-realdata  False   # TempRealData_b20 不会被前缀误判
```

### 2.3 残留与承重负控

- `grep -rn "setdefault(['\"]FISH_ROOT" tests/` → **NONE**；`tests/test_harness_noise.py:20-23` 只剩注释说明（原行已删）。
- 负控（`%TEMP%/verify_b20_sanitize.py`）：把 `_isolation.py` 的净化段替换为 `drop = (v is None)`（副本），进入前令 `LYSMOR_DATA_DIR` 指向**已删除**的 temp 目录（batch18 脏值）：

| 版本 | 退出后 env | 退出后 `DATA_ROOT` |
| --- | --- | --- |
| 现行（带净化） | `None` | `D:/DSH-PLUGIN/Lysmor/data`（真实） |
| 变异（关净化） | `C:/.../Temp/verify_b20_dead_...`（已删） | 同一已删 temp 路径（**泄漏复现**） |

→ 净化逻辑是承重的，弄坏它 batch18 FAILED 立刻复现。

### 2.4 关键疑点（非本批验收项，但判据有死角）

`tests/_isolation.py:137`：`_tmp_root = os.path.realpath(_tempfile.gettempdir()).lower()`，再在 `:148` 传 `_is_under(os.path.realpath(v), _tmp_root)`。Windows 下 `realpath(v)` 保留真实大小写（如 `C:\Users\Administrator\...`），与全小写 root 做 `commonpath` 相等比较**恒为 False**：

```text
IS_UNDER_LOWER inside  False   # 传 lower() 后的 temp 根 → 误判为「不在 temp 下」
IS_UNDER_LOWER tmp-evil False
```

- 后果：「目录不存在 **或** 在系统 temp 下 → 丢弃」的**第二条分支在 Windows 上实际失效**，只剩 `not os.path.isdir(v)` 兜底。
- 实测已有 temp 根（`alive_temp/real_code`）：退出后 env 被保留、`DATA_ROOT` 仍是 temp 路径（与变异版同结果）。
- 副作用两面：一方面它偶然避开了 batch19 指出的「合法 temp 数据根被误伤」；另一方面注释与代码语义不一致，且若将来某个测试残留一个**仍存在**的 temp 根，净化不会拦。当前全量后 env 为 `None`，**未出现实际泄漏**。
- 建议一行修法：`_is_under` 内部两侧统一 `normcase`/`lower`，并把注释改成与产品意图一致（保留合法 temp 根 or 只丢弃本进程测试创建的根）。

**结论（第 2 项）**：四项验收全部通过 → **VERIFIED**；上述大小写死角留作 P2 疑点。

---

## 3 回归 — VERIFIED

| 项 | 结果 |
| --- | --- |
| Python 全量（同进程 discover / CLI `discover -s tests -t tests`） | **Ran 270 tests, OK**（0 fail / 0 err / 0 skip；batch19 为 268，本批 +2，即 `test_rumination_wiring` 5→7） |
| `dsh-plugin/lysmor-companion && node --test tests/` | **tests 74 / pass 74 / fail 0**（1..74，duration 26.45s） |
| 9 端口 | 8002/8003/8005/8006/8007/8009/8010/9455/8791 **9/9 LISTENING**（PID 71104/78972/57200/28772/88884/72488/88504/88212/87548） |
| 8791 `/api/system-alert` | 200 `{"active": false, "at": 0, "status": "ok", "text": ""}` |
| 8791 `/api/field-audit` | 200 `{"ok": true, "total": 180, "moved": 17, "frozen_count": 162, "watching_since": 1797387064.738...}` |
| 8791 `/api/behavior?limit=2` | 200 `count=88`，最近两条 `action=startup`；`summary=最近一次：动作=startup 选中=- 最高概率=-` |
| 8005 `/api/state` | 200；`emotion_level=害羞`，`energy=0.596`，`loneliness=0.314`，`asleep=true`，`pad={pleasure:0.2193, arousal:0.5175, dominance:0.488}` |
| `runtime/fish_runtime/llm_config.json` md5 | **`08e7a751fa667b668af56ad14c76d82d`**（与 batch10–19 一致，未变） |
| 现役 asleep / energy / loneliness | `True / 0.596184 / 0.314`（`data/lifekernel/state/life_state.json`，`last_update=1797397880.01` = 13:11:20） |
| 醒来 ETA | `(0.85 − 0.596184) / 0.115 = 2.207 h` → **15:23:45**（+0800；`sleep_started_at=0` 仍为旧代码遗留空档，非本批引入） |

**污染负控**：全量前后 `data/state/mood_events.jsonl` sha 均为 `d5609e91754e7a948a283d6c87ed0c52a5ab2cb9ed2bde6df4c4136708866063`、size 203，**逐字节一致**；`llm_config.json` md5 未变；life_state 的推进（13:11:20）与现役 tick 一致，非测试写入。

**结论（第 3 项）**：全部通过 → **VERIFIED**。

---

## 4 建议

1. **P2｜修 `_is_under` 的大小写口径**：`_isolation.py:137` 的 `.lower()` 与 `:98` 的 `realpath` 不匹配，Windows 下 temp 分支恒失效。建议 `_is_under` 内部对两侧统一 `os.path.normcase`（或同时 lower），并补一条单测覆盖「temp 内 / temp 前缀兄弟 / 真实 data 根」三案；同时明确「已存在的合法 temp 根」是保留还是丢弃，让注释与行为一致。
2. **P3｜反刍负控已可判别**：夸奖事件 real 0.35 / mutant 0.20 与纯 appraisal `applied=1` 均已进单测；可保留该负控，不必再改。
3. **P3｜`field-audit` 的 `moved` 18→17 属运行期字段归并漂移**，总数 180 未变、接口 200，不是回归。

## 附：证据文件

- 探针（`%TEMP%`）：`verify_b20_rum.py`（真实夸奖事件 + 关分支副本 + 纯 appraisal）、`verify_b20_leak.py`（同进程 270 全量 + 37 常量 + env 还原 + `_is_under` 判据）、`verify_b20_sanitize.py`（净化承重 + 关净化副本 + alive/dead/sibling/repo 四案）。
- 变异副本：`%TEMP%/verify_b20_rum_*/life_tick_mut.py`（关新分支）、`%TEMP%/verify_b20_iso_*/_isolation_mut.py`（关净化）。
- 仓库内仅新增本文件；`data/` 为未跟踪目录，测试前后 `mood_events.jsonl` sha 一致。
