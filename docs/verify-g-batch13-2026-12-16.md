# 复核报告 · batch13（读取侧噪声过滤 / 连接与句柄关闭 / 测试整洁 / 回归）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 复核人：verify-batch13（独立蓝军，只读取证）
- 实机时间：2026-12-16 **11:59–12:05 +0800**（`date` 实测 11:59:22；派单写「16:05–16:35」，与 batch11/12 一样是派单口径与机器时钟错位，本报告一律按实机时间取证）
- 改动面（本批新增/修改，实机 mtime）：`runtime/fish_runtime/lifekernel/memory_consolidate.py`（11:57:35）、`tests/test_life_tick_closure.py`（11:57:55）、`tests/test_consolidate_snapshot.py`（11:59:35）、`data/state/dsh_turns.jsonl`（11:54:21 清理）
- 未改源码/配置/`llm_config.json`，未 kill/重启任何进程，未执行 `git reset/checkout/clean`，未写活库（全部只读或临时目录）；临时探针写在 `%TEMP%`，仓库里只新增本报告。

## 总计

| # | 复核项 | 判定 | 一句话依据 |
| --- | --- | --- | --- |
| 1 | 读取侧噪声过滤 | **VERIFIED** | `strip_noise` 剥两种块，`consume_dsh_turns` 先剥后判空；负控：脏行只留真实文本、纯噪声 written=0 不落库；`dsh_turns.jsonl` 噪声 grep 计数为 0、活库 20 条 0 残留 |
| 2 | 连接/句柄关闭 | **VERIFIED（附一句判断）** | `con.close()` 在 `finally`、`fh.close()` 在 `finally`，32 条测试 `-W error::ResourceWarning` 全过；但「曾导致临时库被锁」在本机 Python 3.11 上**复现不出来**，属于预防性加固 |
| 3 | 测试整洁 | **VERIFIED（附范围备注）** | `_read_json` 用 `with open` 显式关闭；`tests/` 内 `json.load(open(` 只剩 1 处 docstring 写法说明；**全仓 tests/ 之外仍有 20+ 处旧写法**（非本批范围） |
| 4 | 回归 | **VERIFIED** | py **253 条 OK**；node **74/74**；9 端口全 UP；8791 三接口 200；md5 未变；asleep/energy/loneliness+ETA 15:23；现役 PID 启动 11:58:44–51 晚于全部业务文件 mtime |

---

## 1. 读取侧噪声过滤 — VERIFIED

### 1.1 代码（`memory_consolidate.py` 30–49、221–256）

- `strip_noise`：两条 `re.S` 正则分别剥 `<system-reminder>...</system-reminder>` 与 `<goal_round>...</goal_round>`，`sub` 不带 count（多块全剥），最后 `.strip()`。
- `consume_dsh_turns`：`user = strip_noise(rec.get('user'))`、`assistant = strip_noise(rec.get('assistant'))`，随后 `if not (user or assistant): skipped += 1; start = idx + 1; continue` —— **剥完为空就跳过、不进 `_insert`、不计 written**，但游标照常推进（不会卡住重放）。
- `strip_noise(None)` → `''`，空输入安全。

### 1.2 我自己的负控（临时 SQLite + 临时目录，不碰活库）

探针文件：`%TEMP%/verify_b13_probe.py`，`py -3 -X utf8 -W error::ResourceWarning` 实跑：

```
strip_noise dirty -> '真实文本A' | goal -> 'reply' | only noise -> ''
dirty+noise res: {'ok': True, 'written': 1, 'skipped': 1, 'scanned': 2, 'error': None}
rows n= 1 [('我：真实文本A\n她：回复B',)]
NOISE_IN_DB= False | REAL_KEPT= True
cursor= {"line": 2, ...}
noise-only res: {'ok': True, 'written': 0, 'skipped': 1, 'scanned': 1, 'error': None} rows= 0
```

- 脏行（user 带 system-reminder、assistant 带 goal_round）→ 落库只有 `我：真实文本A` / `她：回复B`，两段噪声都没了，真实内容逐字保留。
- 纯噪声行 → `written=0`、`documents` 0 行、游标推进到 1。
- 同一条里若只有 user 是噪声、assistant 是真实回复：`user=''`、assistant 非空 → 仍写入 `我：\n她：...`（真实内容不丢）。**提示**：这与 11:54 清理后的 `dsh_turns.jsonl` 第 1 行对应（现在 `user=''`，assistant 保留）；属于预期行为，但意味着「user 剥空」不会单独跳过整条。

### 1.3 现场数据

- `grep -c 'system-reminder' data/state/dsh_turns.jsonl` → **0**；`goal_round` → **0**；`Time sampled` → **0**。共 3 行，第 1 行 user 已空、assistant 为她的话；第 2、3 行是干净对话。
- 活库只读核对：`documents` 共 20 条，`text LIKE '%system-reminder%' OR '%goal_round%'` → **0 条**。
- `dsh_turns_cursor.json` = `{"line": 3}`，已越过全部 3 行。

### 1.4 残留边界（低风险，可记）

- 正则只认**闭合**标签：`strip_noise('<system-reminder>oops no close')` 原样返回（探针实测）。真实 harness 噪声是闭合块，不构成当前缺陷；若担心截断日志，可再加「未闭合则截到末尾」的兜底。

---

## 2. 连接/句柄关闭 — VERIFIED（附：是否过度的判断）

### 2.1 静态核对

| 位置 | 现状 |
| --- | --- |
| `consume_video_queue` | `try:` 消费 → `except: out['error']=...; return` → `finally: try: con.close() except: pass`；成功路径 commit 后也走同一 finally。异常路径同样关连接 ✅ |
| `consume_dsh_turns` | `fh = open(turns_path)` 在最外层 `finally` 里 `try: fh.close() except: pass`；`con` 在内部 `finally` 关；游标只在 `out['ok']` 时写 ✅ |

### 2.2 测试实跑

```
$ py -3 -X utf8 -W error::ResourceWarning -m unittest tests.test_life_tick_closure tests.test_consolidate_snapshot
Ran 32 tests in 0.363s
OK
EXIT=0
```

无任何 ResourceWarning 转为错误（我的探针脚本里出现的两条 ResourceWarning 来自**我自己的** `open(...).read()` 打印语句，与 `memory_consolidate` 无关；模块消费/失败路径干净）。

另跑失败注入：把 `documents` 表 DROP 后调用 `consume_video_queue` → `{'ok': False, 'error': 'insert_failed: no such table: documents', 'left': 1}`，队列文件仍在（长度 1），连接关闭无锁；恢复表后同一队列 → `written=1`。

### 2.3 判断：「曾导致临时库被锁/句柄泄漏」是真实发生过，还是过度担心？

**代码层：显式关闭是合理的，不算过度担心；但「曾导致锁库」这个历史因果在本机复现不了，建议把注释/口径降级为「预防性加固」。**

依据（我构造的旧写法复现，`%TEMP%/verify_b13_oldclose.py`）：在 Python 3.11.9 上，旧式「不显式 close、返回即丢局部变量」的失败路径：

```
old_style result {'ok': False, 'error': 'no such table: nope'}
RMTREE_OK (no lock after return)   ← 临时目录删除成功，没有被 SQLite 锁住
```

- 同时触发了 `ResourceWarning: unclosed file`（仅「Exception ignored」提示，进程 exit 0）。
- 机理：CPython 引用计数会在函数返回时立刻回收局部 `con` / `fh` 并关闭（本路径的 except 只存了字符串、没有把 traceback 挂到返回值上）；所以「不关 → Windows 删临时 db 报 PermissionError」在本代码结构下并不成立。
- 但这仍不是坏事：显式 `finally: close()` 去掉了对 GC 时机的依赖（异常 traceback 被保留、换解释器/3.13 的 ResourceWarning 报错、长跑进程里句柄峰值），也让 `-W error::ResourceWarning` 测试有意义。它解决的是**确定性 + 可测试性**，不是已证实的线上锁库事故。
- 小瑕疵（不影响判定）：`consume_dsh_turns` 在 turns 文件不存在时 `return out` 也会进 finally，`fh` 未赋值 → `UnboundLocalError` 被 `except Exception: pass` 吞掉；探针实测 `{'ok': True, written:0}` 且仍新建了 cursor 文件。纯属多余副作用，建议把 `fh` 初始化为 `None` 并判空后再关。

---

## 3. 测试整洁 — VERIFIED（附范围备注）

- `tests/test_life_tick_closure.py` 的 `_read_json`：

```python
def _read_json(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)
```

  显式 `with` 关闭 ✅（该测试里其余读文件处也均用 `with open`，如 `test_queue_to_documents_is_idempotent_and_clears` 等）。
- `grep -rn 'json.load(open(' tests/` → 仅 `test_life_tick_closure.py:19` 的 **docstring 说明**（「旧写法会漏句柄」），**无真实残留**。
- **范围之外的事实**（派单括号「全仓 tests/」若包含全仓）：全仓仍有约 20 处 `json.load(open(...))` 旧写法，集中在 `configure.py:445`、`setup/server.py`（5 处）、`runtime/fish_seed.py:228`、`code/video/server.py`（5 处）、`code/tools/check_memory_sync.py:144-145`、`code/tools/nails.py:29`、`code/tools/recall.py:42`、`code/lab/...`、`code/hub/server.py`、`code/houseviz/server.py`、`code/lab/memory_brain/companion_brain.py`。它们不在本批改动范围、也不被 `-W error::ResourceWarning` 测试覆盖；如果按「一类问题」收口，建议后续统一改成 `with`。

---

## 4. 回归 — VERIFIED

| 项 | 命令 / 取证 | 结果 |
| --- | --- | --- |
| Python 单测 | `py -3 -X utf8 -m unittest discover -s tests` | **Ran 253 tests — OK**（exit 0；batch12 为 248，+5 来自本批新增用例） |
| 指定两条 | `py -3 -X utf8 -W error::ResourceWarning -m unittest tests.test_life_tick_closure tests.test_consolidate_snapshot` | **Ran 32 — OK**，无警告 |
| Node 测试 | `cd dsh-plugin/lysmor-companion && node --test tests/` | **tests 74 / pass 74 / fail 0**（26.8s） |
| 9 端口 | 8002/8003/8005/8006/8007/8009/8010/9455/8791 | **全部 UP**；根路径 8 个 200，8010 仍 404（batch11 已记录设计如此） |
| 8791 三接口 | `/api/system-alert`、`/api/proactive-status`、`/api/push` | **200 / 200 / 200** |
| `llm_config.json` | `md5sum runtime/fish_runtime/llm_config.json` | `08e7a751fa667b668af56ad14c76d82d`，与 batch10/11/12 基线**一致**，未改 |
| 现役状态 | `data/lifekernel/state/life_state.json`（12:00:51 tick） | `asleep=true`、`energy=0.4611`、`loneliness=0.267`、`valence=-0.9348`；`sleep_started_at=0` 仍是旧空档 |
| 醒来 ETA | 阈值 `energy>=0.85`、恢复 `SLEEP_RECOVER_PER_HOUR=0.115`（`life_tick.py:48`） | `(0.85-0.4611)/0.115 = 3.38h` → 以 12:00:51 为基准 **约 15:23** |

### 4.1 现役 PID 启动时间 vs 改动文件 mtime

现役 9 个 python 进程均在 **11:58:44–11:58:51** 启动（8791=**PID 65080**，11:58:51；batch12 的 80244 已被替换，说明本批后有一次重启）：

| 文件 | mtime | 8791 启动 11:58:51 | 结论 |
| --- | --- | --- | --- |
| `runtime/.../memory_consolidate.py` | 11:57:35 | 晚于文件 76s | ✅ 现役首次延迟导入 `memory_consolidate`（`standalone_webchat.py:1727`）拿到的是最新版 |
| `runtime/.../memory_recall.py` | 11:47:04 | 晚于文件 | ✅ batch12 警告的「现役跑旧版」已随本次重启消除 |
| `runtime/.../standalone_webchat.py` | 11:42:31 | 晚于文件 | ✅ 主程序最新 |
| `tests/test_consolidate_snapshot.py` | **11:59:35** | 晚于启动 | 仅测试文件，不被服务加载；不影响现役。但本批可能仍在编辑测试（见 §5） |
| `tests/test_life_tick_closure.py` | 11:57:55 | 晚于启动前 | 仅测试文件 |
| `data/state/dsh_turns.jsonl` | 11:54:21 | —（数据） | 已清理，3 行 0 噪声 |

---

## 5. 我做 / 没做什么

- 只新增本报告 `docs/verify-g-batch13-2026-12-16.md`；探针脚本全部写在 `%TEMP%/verify_b13_probe.py`、`%TEMP%/verify_b13_oldclose.py`，不在仓库留文件。
- 未改源码/配置/tests/活库，未 kill/重启任何进程，未执行 `git reset/checkout/clean`。
- 验证期间观察到 `tests/test_consolidate_snapshot.py` mtime 为 11:59:35（在我读取之后仍在变），我的 32 条与 253 条回归均在该 mtime 之后的最终版本（md5 `02f48b47de2491db8bdfed0087e5a58e`）上重跑通过；若后续再改，需按新版本重跑。

## 6. 建议（按优先级）

1. **P3**：`consume_dsh_turns` 的 `fh` 先置 `None` 再 `if fh: fh.close()`，避免 turns 缺失时靠 `except Exception: pass` 吃掉 `UnboundLocalError`、并顺手别在文件不存在时创建 cursor。
2. **P3**：把 `consume_video_queue` 注释里「曾在一次误替换里被删掉，导致连接不关、临时库文件被锁」改成可核对的表述（例如「预防句柄泄漏/不依赖 GC 时机」）；我在 Python 3.11 上复现不出锁库。
3. **P3**：`strip_noise` 对未闭合噪声块无兜底；如需防截断日志可补一条未闭合标签规则。
4. **P2（范围外收口）**：全仓非 tests 仍有 ~20 处 `json.load(open(...))`，建议按「一类问题」统一换 `with`。

## 7. 未决疑点

- 「临时库被锁」历史因果未获证实（只能判为预防性修改），不影响本批代码正确性与回归结论。
- `sleep_started_at=0` 的空档仍在（batch11 遗留，不属于本批验项）。

