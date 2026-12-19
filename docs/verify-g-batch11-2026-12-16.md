# 复核报告 · batch11（A#9 接线 / check_scripts / 6 个脚本 / 回归）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch11（独立蓝军，只读取证）
- 实机时间：2026-12-16 11:30–11:37（+0800）
- 派单写的是「2026-12-16 14:20–15:10」，但机器 `date` 与所有文件 mtime、`runtime_events.jsonl` epoch 全部落在 **11:2x–11:3x**；本报告一律按实机时间取证，不按派单窗口倒推。
- **重要前提**：验证期间工作树被并发修改（见 §5），因此以 **11:36 快照**为准，凡快照漂移处均已标注。

## 总计

| # | 复核项 | 判定 | 依据 |
| --- | --- | --- | --- |
| 1 | check_scripts.py 修复 | **VERIFIED** | ROOT 按 `__file__`；占位跳过；空扫 rc=2；实跑 20 脚本 rc=0；3 条测试 OK；两条负控均 False |
| 2 | 6 个脚本修复 | **VERIFIED（口径需修正）** | 5 个 `.cmd` 在 HEAD 里确为 LF-only、改动仅行尾（`git diff --ignore-cr-at-eol` rc=0）；第 6 个 `services.ps1` 是**新文件**不是修复 |
| 3 | A#9 周期维护接线 | **PARTIAL** | 代码/单测/事件都成立，但 24h 判定在重启路径上被绕过（138s 内二次备份），且新增的 nightly 连续失败 rc=1 |
| 4 | 回归 | **VERIFIED** | py 233 条 OK；node build + 74/74；9 端口 UP；5 个接口 200；llm_config md5 未变 |

---

## 1. check_scripts.py 修复 — VERIFIED

### 1.1 源码（`code/tools/check_scripts.py`）

| 要求 | 实际 | 结论 |
| --- | --- | --- |
| ROOT 按 `__file__` 推仓库根 | `REPO = dirname(dirname(dirname(abspath(__file__))))`，`ROOT = REPO` | ✅ |
| 占位路径跳过 | `for base in [ROOT]+EXTRA: if "你的用户" in base: continue`，三个占位路径全部被跳过 | ✅ |
| `uniq` 为空 → 返回 2 且打印「检查无效」 | 有该分支；把 `walk` 打桩成空迭代后实跑：`rc=2`，输出 `检查了 0 个脚本…` + `检查无效：一个脚本都没扫到（根目录 …）——不是「合格」。` | ✅ |

HEAD 旧版对照（`git show HEAD:code/tools/check_scripts.py`）：`ROOT = r"data"` + 三个 `C:\你的用户\…` 占位 → 从仓库根运行时 `data` 目录不存在，**确实一个都扫不到**。这就是「扫 0 个却报合格」的根因，不是事后编的理由。

### 1.2 实跑

```
$ py -3 code/tools/check_scripts.py
检查了 20 个脚本，没问题 20 个。
ALL OK (.cmd=CRLF+ASCII, .ps1=BOM or pure ASCII)
RC=0
```

我独立复算了扫描集合：**20 个**（`code\houseviz\launch_house.ps1` … `重启并验证.cmd`），派单点名的 6 个**全部在内**（`ALL_6_IN_SCAN=True`，缺失列表为空）。

### 1.3 单测

```
$ py -3 -m unittest tests.test_check_scripts -v
Ran 3 tests — OK
```

### 1.4 负控 / 正控（独立写临时文件，不碰仓库）

| 样本 | 期望 | 实测 |
| --- | --- | --- |
| LF-only `.cmd` | False | **False**，problem=`LF-ONLY`「2 行是 LF，cmd 会解析错乱」 |
| 含中文无 BOM `.ps1` | False | **False**，problem=`PS1-NO-BOM` |
| CRLF `.cmd`（正控） | True | True |
| UTF-8 BOM + 中文 `.ps1`（正控） | True | True |

**小瑕疵（不影响判定）**：`SKIP_PATH_PARTS` 里 `r"\node_modules\\"`、`r"\.dsh\\"` 是双反斜杠，实际匹配不到；目前被 `SKIP_DIRS`（含 `node_modules`）兜住，暂无影响，但这是个哑弹。

---

## 2. 6 个脚本是否真修好 — VERIFIED（但「6 个」口径要改）

### 2.1 逐字节（自己写 py 打印，未用 cat）

| 文件 | 现状 size | lf/crlf | loneLF | BOM | 非 ASCII |
| --- | --- | --- | --- | --- | --- |
| desktop/release/Install-Lysmor.cmd | 199 | 8/8 | **0** | no | no |
| desktop/release/Uninstall-Lysmor.cmd | 133 | 6/6 | **0** | no | no |
| scripts/start-all.cmd | 359 | 8/8 | **0** | no | no |
| 一键配置.cmd | 1112 | 39/39 | **0** | no | no |
| 打开入口.cmd | 980 | 36/36 | **0** | no | no |
| dsh-plugin/lysmor-companion/scripts/services.ps1 | 8599 | 149/0 | 149 | **YES** | yes（有 BOM，合规） |

`services.ps1` 是 LF-only 但**有 BOM**，检查器对 `.ps1` 只要求「有 BOM 或纯 ASCII」，LF 不是判据；PowerShell 也能吃 LF，见 2.3 实跑。

### 2.2 这些是不是「检查器一改就发现」的真问题？

```
$ git show HEAD:<file> | 统计
Install-Lysmor.cmd      HEAD loneLF=8
Uninstall-Lysmor.cmd    HEAD loneLF=6
scripts/start-all.cmd   HEAD loneLF=8
一键配置.cmd             HEAD loneLF=39
打开入口.cmd             HEAD loneLF=36

$ git diff HEAD --ignore-cr-at-eol --exit-code -- <file>   # 5 个全部 rc=0
```

结论：**5 个是真实缺陷**（HEAD 里全 LF，`cmd.exe` 会拆行报 `'ocal' is not recognized`），且修复**只改了行尾**——`--ignore-cr-at-eol` 下 diff 为空，没有夹带任何无关字节/内容改动。不是「为了让检查器变绿而乱改」。

但第 6 个 `services.ps1`：`git cat-file -e HEAD:…/services.ps1` → **rc=128（HEAD 里不存在）**，`git status` 显示 `A`（新增）。所以准确口径是：**5 个旧文件修真问题 + 1 个新文件按规范写成带 BOM**，说成「6 个脚本都修好了」属于口径偏松，但交付物本身没问题。

### 2.3 `services.ps1` 仍可执行（pwsh，只读）

```
$ pwsh -NoProfile -File dsh-plugin/lysmor-companion/scripts/services.ps1 status
gallery   8002  UP   pid=29488
lifeviz   8005  UP   pid=29992
brainviz  8006  UP   pid=27964
houseviz  8007  UP   pid=78920
hub       8009  UP   pid=52680
hands     8010  UP   pid=87260
video     8003  UP   pid=73284
petweb    9455  UP   pid=66216
fish      8791  UP   pid=74916
```

---

## 3. A#9 周期维护接线 — PARTIAL

### 3.1 源码（当前快照，`standalone_webchat.py` 1586–1684）

| 要求 | 实际 | 结论 |
| --- | --- | --- |
| 节流 600s | `MAINT_CHECK_INTERVAL = 600.0`；`if now - _MAINT["at"] < 600: return []` | ✅ |
| 24h 判断 | `BACKUP_INTERVAL = 24*3600`；`if now - last >= BACKUP_INTERVAL: due.append("backup")`（nightly 同规则） | ✅ |
| 失败不推进时间戳 | `st[key] = now if res.get("ok") else float(st.get(key) or 0.0)` | ✅ |
| cwd = 仓库根 | `cwd=abspath(join(DATA_ROOT, ".."))`，`DATA_ROOT=data` → 仓库根；脚本路径 `DATA_ROOT/../code/tools/make_backup.py` | ✅ |
| 超时 300 | `subprocess.run(..., timeout=300)` | ✅ |
| 主循环真的调它 | `_proactive_loop()`（1763）内 1789 行 `_periodic_maintenance(now)`；`main()` 2692 行 `threading.Thread(target=_proactive_loop).start()` | ✅ |

补充：调用点在每轮 tick 的 `_auto_sleep` / `_apply_mood_events` 之后、`_consume_kernel_queue` 之前，外层有 `try/except` 包住（异常不影响主循环）。

### 3.2 单测

```
$ py -3 -m unittest tests.test_maintenance -v
Ran 7 tests — OK   # 派单说 6 条；11:32 被并发加了 test_nightly_due_and_not_due，现为 7
```

### 3.3 现役取证（只读）

`data/state/maintenance.json`（11:34:58 写入，`indent=1` 与 `_maint_save` 格式一致）：

```json
{
 "last_backup": 1797391945.7284198,      // 11:32:25
 "last_backup_result": "ok",
 "last_nightly": 0.0,
 "last_nightly_result": "1",            // rc=1，失败
 "checked_at": 1797392097.792482         // 11:34:57
}
```

`data/logs/runtime_events.jsonl`：

```
10 11:29:28  maintenance backup  ok=false
11 11:30:07  maintenance backup  ok=true
12 11:32:25  maintenance backup  ok=true
13 11:32:25  maintenance nightly ok=false
14 11:34:58  maintenance nightly ok=false
```

备份物：`data/livingmemory/backups/livingmemory_complete_20261216_113225.db`（102400 B）。注意 11:30:07 那份 `…_113007.db` **已不存在**——这是 LivingMemory 清理只留最新一份的已知行为（`check_backup_freshness.py` 头注释）。

```
$ py -3 code/tools/check_backup_freshness.py
backup=livingmemory_complete_20261216_113225.db age=0.0h docs=20 live=20 integrity=ok   RC=0
```

### 3.4 关键质疑：备份到底是不是常驻进程做的？

进程/文件时间线（PowerShell `Win32_Process` + 文件 mtime）：

| 时刻 | 事件 |
| --- | --- |
| 11:29:28 | backup **失败**（某实例首次检查） |
| 11:30:07 | PID 73484（父 cmd 72336）启动；同秒 backup **成功**、写 maintenance.json |
| 11:31:50 | `standalone_webchat.py` 被写（并发修改） |
| 11:32:25 | PID 76040 启动；同秒 **backup 又成功**（第二次）、nightly 失败 |
| 11:34:28 | `standalone_webchat.py` 再被写（+nightly 分支等） |
| 11:34:57 | PID 74916 启动；11:34:58 nightly 再次失败 |
| 11:36:28 | `/api/proactive-status` → `live=true, last_tick_at=1797392188`（循环在跳） |

判断：**备份确实由常驻进程的维护循环触发**，证据三条：
1. `runtime_events` 的 `kind=maintenance` 只有 `_periodic_maintenance` 会写（`_rlog`），手工跑 `make_backup.py` 不会产生；
2. `maintenance.json` 的 `indent=1` + `last_*`/`checked_at` 字段组合只有 `_maint_save` 会写；
3. 事件时间与对应 PID 启动时刻同秒吻合（11:32:25 / 11:34:57）。

### 3.5 但这里有两个真问题（所以是 PARTIAL 而不是 VERIFIED）

**(a) 24h 判定在重启路径上被绕过。** 11:30:07 刚写过 `last_backup`，11:32:25 又备份了一次——间隔 **138 秒**，远小于 24h。也就是说 11:32:25 那次启动读到的 `last_backup` 不是 11:30:07 的值（要么文件在两次启动之间被重置/删除，要么两次实例的 `MAINT_STATE` 不是同一个）。留存证据无法唯一定因，但可以确定：**「备份节流 24h」在跨重启时不成立**，机制能跑，状态持久性没有被证明。这正好命中你让我质疑的点：`maintenance.json` 存在 ≠ 24h 逻辑正确。

**(b) 新增的 nightly 是坏的。** `_run_maintenance("nightly")` 跑 `code/tools/persona_daily.py`，连续两次 `ok=false`、`last_nightly_result="1"`（rc=1），且失败按设计不推进时间戳，于是**每次重启都会重试并再失败一次**。这是本批新增分支的真实缺陷，不是环境噪声。

**(c) 关于「8791 在跑旧代码」。** 现役 PID 74916 启动于 11:34:57，晚于 `standalone_webchat.py` mtime 11:34:28 → **现役加载的是最新代码**，这一点成立。但 11:30:07 / 11:32:25 那两次备份发生在文件 11:31:50、11:34:28 两次改写之前，**无法排除那两次跑的是中间版本**；而恰恰是那两次贡献了全部备份证据。换句话说：现役代码有 A#9 是静态事实，现役代码「亲手做出过备份」还没被观测到（下次到期要等 11:32:25+24h）。

### 3.6 顺带发现（不在派单，但影响状态口径）

`asleep=true`，但 `sleep_started_at=0`、`sleep_changed_at=1797388595`（10:36:35）。F-11 声称 `sleep_started_at` 是「本次入睡时刻」，它只在**状态翻转**时写；当前这次入睡是旧代码置的，所以现役字段仍是 0，直到下次醒来再入睡。不影响 A#9，但说明该字段现役为空档。

---

## 4. 回归 — VERIFIED

| 项 | 结果 |
| --- | --- |
| `py -3 -m unittest discover -s tests` | **Ran 233 tests — OK**（首次跑 231，因并发新增 nightly 测试变 233；两次均 0 失败） |
| `node build.mjs && node --test tests/` | `built lib/` + **tests 74 / pass 74 / fail 0**（26.7s） |
| 9 端口 | gallery 8002 / video 8003 / lifeviz 8005 / brainviz 8006 / houseviz 8007 / hub 8009 / hands 8010 / petweb 9455 / fish 8791 **全部 UP** |
| 各服务根路径 | 8002/8003/8005/8006/8007/8009/8791/9455 → **200**；8010 → **404**（设计如此，根不提供页面） |
| 接口 | `/api/system-alert` 200、`/api/proactive-status` 200（`live=true`）、`/api/push` 200、`/api/field-audit` 200（total=179）、`8005/api/state` 200 |
| `llm_config.json` md5 | `08e7a751fa667b668af56ad14c76d82d`，与 batch10/batch5/batch4 记录**一致**，未改 |
| 状态 | `asleep=true`，`energy=0.4105`，`loneliness=0.2494`，`clinginess=0.3368`，`pad={0.025,0.258,0.426}` |
| 醒来 ETA | 阈值 `energy>=0.85`，恢复 `0.115/h` → `(0.85-0.4105)/0.115 = 3.82h` → **约 15:22–15:23**（按 11:33 基准；每 tick 重算，用户互动/自理会改变） |

`node build.mjs` 未重写未变化的产物（`lib/*.js` mtime 仍是 07:49–10:56），验证没有顺手改动工作树。

---

## 5. 环境噪声（供你判断可信度，不是甩锅）

1. **服务在验证期间被反复重启**：8791 的 PID 依次出现 73484(11:30:07) → 76040(11:32:25) → 74916(11:34:57)，随后又见到 67400/82192(11:35:57)；8002/8003 等 PID 也在变。看起来是 `重启并验证.cmd` / `services.ps1 restart` 被并发调用。我的端口/接口数字取自 11:36 前后的稳定快照。
2. **源码在验证期间被改**：`standalone_webchat.py` 11:31:50 → 11:34:28（新增 nightly 分支）；`test_maintenance.py` 11:32:05（6→7 条）；这就是为什么单测条数与你派单里的「6 条」不一致。
3. `.logs/fish.log` 里有 8 次 `NameError: name '_field_audit_update' is not defined`，全部发生在**最后一次进程启动之前**（最后一次 startup 字符位置 30700 > 最后 NameError 29041）；现役 `/api/field-audit` 已 200，该问题在现役不复现。

---

## 6. 我做/没做什么

- 只新增本报告 `docs/verify-g-batch11-2026-12-16.md`；临时脚本写在 `%TEMP%`，未在仓库留文件。
- 未改源码/配置，未 kill 任何进程，未执行 `git reset/checkout/clean`，未动 `llm_config.json`。
- `node build.mjs` 是派单要求的回归步骤，已确认未产生内容变化。

## 7. 建议（按优先级）

1. **P1**：查清 11:30:07→11:32:25 的 `last_backup` 丢失路径（是谁删/覆盖了 `maintenance.json`；是否与并发启动、`test_maintenance` 的 `os.unlink(MAINT_STATE)`、或临时的 `.tmp-tmaint*.py` 探针有关）。在查清前，不要用「maintenance.json 有 last_backup」当作 24h 逻辑成立的证据。
2. **P1**：`nightly`/`persona_daily.py` 连续 rc=1，必须拿到 stderr 才能定位（当前只存 rc，`maintenance.json` 里只留 `"1"`，`_run_maintenance` 的 `tail` 被丢弃）。建议把 `tail` 也写进 `last_*_result`，否则每次失败都无从下手。
3. **P2**：等 11:32:25+24h 的真实到期点，或在隔离 DATA_DIR 里用真 `runner` 跑一次 `_periodic_maintenance`，补齐「现役代码亲手做过备份」这一条。
4. **P3**：修 `SKIP_PATH_PARTS` 的双反斜杠；把「6 个脚本」的表述改成「5 个旧文件修 LF + 1 个新脚本按 BOM 规范写」。
