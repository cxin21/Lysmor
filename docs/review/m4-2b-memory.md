# M4-2 返工复审报告（M4-2b）
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：M4-2 返工（`runtime/fish_runtime/lifekernel/memory_writer.py`、`memory_consolidate.py`、`memory_recall.py`、`standalone_webchat.py`，`code/memoryrhythm/rhythm.py`，`code/tools/make_backup.py` 注释，`tests_py/*`）
- 上轮结论：`docs/review/m4-2-memory.md` 判 needs_revision（H1、H2、M1、M2、M3、M5 及 low）。
- 审查方式：只读代码审查 + 自写独立探针（全部写路径在 `.out/rev-m4-2b/` 临时目录，真实库只读/副本在临时目录）+ 2 组生产文件真变异并恢复 + 1 组 L4 scratch-only 负控。
- 审查时间：2026-12-17 晚（Asia/Shanghai）。
- 原始脚本、结果 JSON 与日志：`.out/rev-m4-2b/`（`probe_core.py`、`probe_core_results.json`、`probe_core.log`、`probe_m5.py`、`probe_m5_results.json`、`probe_m5.log`、`probe_m2_caller_edge.py/.log`、`probe_l4_negative.py/.log`、`run_mutations.py`、`mutation_results.json`、`mutation_a.log`、`mutation_b.log`、`test_*_final.log` 等）。

## 结论：**pass**

H1、H2、M1、M2、M3、M5 均按上轮口径关闭；两套必跑测试 31/272 全 OK；两组生产变异均真红并逐字节恢复；H2 的 rhythm 语义与新审计戳口径、M1 坏时间容错、M2 缺表回填、M3 AST 静态守卫、M5 并发/降级告警均独立实测通过。无 blocker/high/medium 新问题；剩余仅为下述 low 级残余/未修项（L1、L5、L6 部分、L7、L8、L9）与历史数据项 M4，均不阻塞本次返工关闭。

## 1. 必跑测试与编译

Python：`C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe`，cwd `D:/DSH-PLUGIN/Lysmor`。

| 命令 | 结果 |
|---|---|
| `python -X utf8 -m unittest discover -s tests_py -p "test_*.py"`（首跑） | **Ran 31 tests in 5.514s / OK**，EXIT=0（`.out/rev-m4-2b/test_tests_py.log`） |
| 同上（变异恢复后终跑） | **Ran 31 tests in 3.277s / OK**，EXIT=0（`.out/rev-m4-2b/test_tests_py_final.log`） |
| `python -X utf8 -m unittest discover -s tests -p "test_*.py"`（首跑） | **Ran 272 tests in 4.203s / OK**，EXIT=0（`.out/rev-m4-2b/test_tests.log`） |
| 同上（变异恢复后终跑） | **Ran 272 tests in 3.828s / OK**，EXIT=0（`.out/rev-m4-2b/test_tests_final.log`） |
| `python -X utf8 -m py_compile`（8 个目标生产/调用方文件 + `tests_py/*.py`） | **exit 0**（`.out/rev-m4-2b/py_compile.log`） |

tests_py 现为 6 个测试文件 31 项（新增 M5 `test_turn_idempotency.py`）；日志中的坏时间 warning、恢复演练故意报错、重复正文 hash 告警均为测试内负控输出，终态均 OK。

## 2. 关闭表

| 项 | 上轮问题 | 本轮独立核验 | 判定 |
|---|---|---|---|
| **H1** | `_default_db()` 多退一层，CLI 不传 `--db` exit 2 | `_default_db()` 等于 `D:/DSH-PLUGIN/Lysmor/data/livingmemory/livingmemory.db`；隔离 cwd 下 CLI `--verify-fts --json` 返回 **rc=1**（不是 2），输出真实库 active=22/fts=15，只读不改库 | **关闭** |
| **H2** | `_do_update` 自动追加 run_id/text_sha，破坏 rhythm 只改 importance | writer update 与 `rhythm.apply` 除 importance 外 metadata 键集合/值/原始 JSON 表示均不变（含已有 run_id/text_sha/create_time，且无键行不补键）；insert 仍写审计键；persona_guard/memory_correct 显式传 runId/textSha | **关闭** |
| **M1** | 坏 created_at 阻塞整批/游标 | 3 行中间 `created_at="not-a-timestamp"`、at=1700000000.0：written=3、skipped=0、warnings=1、error=null；坏行 create_time=1700000000.0、created_at=2023-11-15 06:13:20；cursor line=3；verify_fts/verify_timestamps 均绿 | **关闭** |
| **M2** | 旧库缺 FTS 表只索引新行 | 3 条 active 旧库无 FTS：首次 update 既有行后 docs=3/fts=3/verify ok；首次 insert 新行后 docs=4/fts=4/verify ok；旧行逐条整行 MATCH 均命中 | **关闭**（常规路径；caller-conn 首次写失败残余边界见 L8） |
| **M3** | 静态守卫可绕过/注释误报 | 独立探针 8 个正例全 caught（含 `update or replace documents`、`main.documents`、`[documents]`、`DELETE FROM documents`、`DELETE FROM "+"main."+"documents` 拼接、引号、跨行小写、`REPLACE INTO`）；注释/docstring/SELECT 0 误报；生产树 123 个 .py 扫描 **0 命中** | **关闭**（所测变体与生产扫描；仍有 low 残余绕过见 L7） |
| **M5** | `/api/turn` 幂等非原子且吞 OSError | 隔离 `LYSMOR_DATA_DIR` 两线程 Barrier 同 key 不同正文并发（慢 `_record_dsh_turn` 0.25s）：两响应均 200 ok/saved，一个 duplicate=true，磁盘仅 **1 行**；`os.replace` 抛 OSError(28) 时响应 200+`idempotency_degraded:true`+`warning:"idempotency_persist_failed"` 且有 WARNING 日志，降级后进程内重放返回 duplicate | **关闭** |
| **M4**（上轮 medium/环境） | 真实库 4 条旧行 create_time 漂移 | 未动真实库；只读副本重建 FTS 后 timestamps 仍 4 条 issue：id 21/22/23 为 -82.3s，id 24 为 -125.9s | **未关闭/待运维或产品决定**（非本次返工代码回归） |

### 上轮 Low 逐项判定

| 项 | 判定 | 实测/依据 |
|---|---|---|
| **L1** 1.0s 边界 | **未修（保留）** | `verify_timestamps` 仍 `> 1.0`：探针 create_time 相对 epoch delta=1.0 返回 ok=true，delta=1.0001 才红 |
| **L2** 空正文 active 行卡 verify | **关闭** | 插入空正文 active + 正常行：verify `ok=true, active=1, fts=1, active_total=2, empty_active=1`；rebuild `ok=true, rebuilt=1`，FTS 仅正常行 |
| **L3** 非法时间按 age=0 拿满 recency | **关闭** | 裸改 ISO 坏 created_at：score=0.423576，与 30 天中性期望 0.423575888 差 <1e-4；fresh=0.55 > bad；`invalid_time_count=1` |
| **L4** caller-conn 回滚测试缺失 | **关闭** | 新增测试真实通过；独立探针 authorizer 拒绝 FTS INSERT：抛 `DatabaseError('not authorized')`，rollback 前 documents=1/fts=0，rollback 后 0/0。scratch-only 负控把 writer 副本异常路径对 caller 改成自动 commit，L4 测试 **FAIL: 1 != 0**（真红过） |
| **L5** 备份源侧删除只报一轮 | **未修（已注释承认）** | `make_backup.py:165-168` 明确标注 L5 已知局限，仍只比较最新上一份 manifest；固定必需目标仍由 STATE_TARGETS 报缺 |
| **L6** `_default_db`/真实库只读容错测试缺失 | **部分关闭** | 新增 H1 测试覆盖默认路径、隔离 cwd CLI、真实库 sha 前后一致；`test_s26_real_db_copy_rebuild` 仍用 `shutil.copy2`，未改为 WAL 安全 SQLite backup API/侧车检查（真实库当前无侧车，未造成本轮风险） |

## 3. 独立探针结果（证据）

### H1
- 去掉 `LYSMOR_DATA_DIR`：`_default_db()` = `D:\DSH-PLUGIN\Lysmor\data\livingmemory\livingmemory.db`（与 `Path.resolve()` 期望完全相等）。
- 设置 `LYSMOR_DATA_DIR=<tmp>/customdata`：返回 `<tmp>/customdata/livingmemory/livingmemory.db`，符合覆盖约定。
- cwd 改为临时目录，子进程运行 `memory_writer.py --verify-fts --json`（无 `--db`）：rc=1；stdout 为 JSON：`ok=false, active=22, fts=15, missing=10, extra=3, errors=[count_mismatch, extra_fts_rows:3, missing_active_rows:10]`；真实库 SHA256 前后一致 `d43960b1...e6d9`。rc=1 是真实库未重建的如实校验结果，非路径错误（exit 2 已消失）。

### H2 / rhythm / 显式审计戳
- 临时 DB writer insert（runId=orig-run、textSha=orig-sha）：metadata 键含 `create_time, custom_key, importance, run_id, source, status, text_sha, tier`，`run_id=orig-run`、`text_sha=orig-sha`、`create_time=1797386400.0`，insert 审计键保留。
- 对已有 `run_id/text_sha/create_time/custom 嵌套键` 的行执行 `update metadata_patch {importance:0.4}`：键集合不变、除 importance 外值逐键 JSON 字节相等；原 JSON 仅将 importance 串替换为占位后，前后原始 metadata 字符串**完全相同**。
- 对无审计键旧行执行 `update metadata_patch {importance:0.55}`：前后键均为 `create_time, custom, importance, status`，**未新增** run_id/text_sha；created_at 不变；verify_fts 2/2 绿。
- `rhythm.apply`（2 行，临时 DB/备份/审计均指向 scratch）：
  - `rh-with`：importance 0.5→0.49；原有 `run_id=orig-run`、`text_sha=orig-sha`、`create_time=1796868000.0`、`custom_key`、`mood_snapshot` 原样保留；raw JSON 仅 importance 不同；created_at 不变。
  - `rh-nokeys`：importance 0.5→0.47；无 run_id/text_sha 被补入，只有 `create_time/custom_key/status/importance`；raw JSON 仅 importance 不同；created_at 不变。
  - apply_n=2，备份文件、审计文件存在，verify_fts active=2/fts=2 绿。
- 显式调用方：`memory_correct.apply_fix` 实测 archived 旧行与新增 active 行均含 `run_id=memory_correct:1:...` 与 `text_sha`（对应 `memory_correct.py:80-83,94-97`）；`persona_guard.dedupe` 实测 duplicate 行含 `run_id=persona_guard:dedupe` 与 `text_sha`，verify_fts 绿（代码 `persona_guard.py:104,131,160-161,256-257,275` 均显式传 runId/textSha）。

### M1
- 临时 3 行 outbox：正常 ISO、中间 `created_at="not-a-timestamp"` 且 `at=1700000000.0`、正常 ISO。
- 返回 `{ok:true, written:3, skipped:0, scanned:3, warnings:1, error:null}`；DB 3 行；坏行 `created_at="2023-11-15 06:13:20"`、`metadata.create_time=1700000000.0`；cursor 文件 `line=3`；`verify_fts` active=3/fts=3/ok true；`verify_timestamps` checked=3/ok true。

### M2
- 场景 A（首次 write 为 update 旧行）：旧库 `fts_table_before=0`，3 条 active 旧行；write 返回 updated/fts inserted；最终 documents=3、FTS=3、verify `ok=true active=3 fts=3`；old-0/old-1/old-2 逐条整行短语 MATCH 各自命中。
- 场景 B（首次 write 为 insert 新行）：最终 documents=4、FTS=4、verify `ok=true active=4 fts=4`；old-0/1/2 与 new-1 均命中。
- 残余边界见 L8。

### M3
- 正例全部 caught：`update or replace documents`、`UPDATE main.documents`、`UPDATE [documents]`、`DELETE FROM documents`、`sql = "DELETE FROM " + "main." + "documents"`、`INSERT INTO 'documents'`、跨行小写 `insert into main.[documents]`、`REPLACE INTO main.[documents]`。行号/命中串见 `probe_core_results.json`。
- 负例：模块/函数 docstring 写满 `UPDATE documents`/`DELETE FROM documents`/`REPLACE INTO documents`，行注释写 `UPDATE [documents]`/`DELETE FROM documents`，保留只读 SELECT：scan 返回 `[]`，无误报。
- 生产扫描：`production_py_files()` 共 123 个生产 .py，`scan(...)` 返回 **0 命中**。

### M5
- 子进程确认 `DATA_ROOT`、`DSH_TURNS`、`_TURN_IDS_FILE` 全部位于临时 `LYSMOR_DATA_DIR` 下。
- 并发：两线程 Barrier 同时 POST `/api/turn`，同 `Idempotency-Key=turn-concurrent-key`，正文不同；响应为 `[200, {ok:true,saved:true}]` 与 `[200, {ok:true,saved:true,duplicate:true}]`；`DSH_TURNS` 仅 1 行（`turn_id=turn-concurrent-key`）；duplicate 计数=1。
- 故障注入：仅拦截写入 `_TURN_IDS_FILE` 的 `os.replace` 抛 `OSError(28, simulated disk full)`；响应 `{ok:true,saved:true,idempotency_degraded:true,warning:"idempotency_persist_failed"}`；日志明确：`WARNING:standalone_webchat:[幂等] turn_id 持久化失败（turn-persist-fail）：[Errno 28] simulated disk full；已降级为进程内去重`；该 key 不在磁盘 turn_ids 中；同进程再次 POST 返回 duplicate=true。
- 说明：锁为进程内 `_TURN_WRITE_LOCK`，覆盖单进程 ThreadingHTTPServer 场景；本轮未发现多进程共享同一 DATA_ROOT 的部署路径。

### L 级
- L2/L3/L4 结果见上表；L4 scratch-only 负控日志 `.out/rev-m4-2b/l4_negative_control/result.log` 与 `probe_l4_negative.log`（assert 1 != 0 红）。
- L1 边界实测：delta=0.0 ok, delta=1.0 ok, delta=1.0001 `create_time_mismatch:1.0s` 红。

## 4. 变异负控记录（2 组，真改真跑并恢复）

目标文件：`runtime/fish_runtime/lifekernel/memory_writer.py`；驱动 `.out/rev-m4-2b/run_mutations.py`，结果 `mutation_results.json`，备份 `mutation_backups/`。

| 组 | 变异内容 | SHA256 基线 → 变异 | 目标测试结果 | 恢复后 SHA256 |
|---|---|---|---|---|
| **a** | `_do_update` 恢复旧行为：无条件 `md["text_sha"] = text_sha(text)` 并在旧 metadata 无 run_id 时写入传入 run_id | `b565dfd7f9b98bd58adb1ce9d2faf951d31f431c85e1f6d7fdc3216fda8339a7` → `f16c830d9fd2a4ec1ce666721f85790fff4c81dd8f4dbb8156436f498371e363` | `test_h2_update_only_writes_explicit_fields_and_rhythm_preserves_metadata` **FAILED (failures=1)**，exit 1；diff 显示多出 `text_sha` | `b565dfd7...a8339a7` 与基线完全一致 |
| **b** | `_default_db` 恢复旧路径：`parents[3]` → `parents[4]` | `b565dfd7...a8339a7` → `3765b306f867349a2e86283469144df89b51a269298346ea9ea0e3e183f4f912` | `test_h1_default_db_path_and_cli_reads_real_db` **FAILED (failures=1)**，exit 1；实际 `D:/DSH-PLUGIN/data/...` != 期望 `D:/DSH-PLUGIN/Lysmor/data/...` | `b565dfd7...a8339a7` 与基线完全一致 |

- 恢复后已清理 `memory_writer` 的 `.pyc`（组 b 变异前后文件大小相同且写回在同一秒，首次恢复后残留旧 .pyc 导致 H1 测试仍导入变异字节码；删除该生成缓存后重跑，两目标测试均 OK）。清理缓存后重新完整执行两组变异，结果同上，`final_restored=true`，终跑 H1/H2 目标测试均 green。最终源码 SHA256 `b565dfd7...a8339a7` 与最初基线一致。
- 附加 L4 scratch-only 负控（未触碰生产文件/测试）：复制 `memory_writer.py` 到 `.out/rev-m4-2b/l4_negative_control/` 并把 caller-conn 异常路径改为自动 `con.commit()`，复制 L4 测试运行 → `FAIL: test_l4_caller_connection... AssertionError: 1 != 0`（exit 1），证明该回滚测试有判别力。

## 5. 真实库只读状态、文件约束与回归

- 真实库 `data/livingmemory/livingmemory.db`：
  - SHA256（审查前/探针后/最终）均为 `d43960b1fcf9b47849684e8c12ca8c2def4f4c3f4afd2e292c650f83b948e6d9`，大小 106496，mtime 保持 `2026/12/17 3:02:01`，无 `-wal/-shm/-journal` 侧车。
  - 只读实测仍 `documents=25`、active=22、fts=15、verify 红（missing 10、extra 3）；从未对真实库执行重建/写入。
  - 副本（临时目录）`rebuild_fts` 后 active=22/fts=22/ok true；`verify_timestamps` 仍有 4 条旧历史漂移（M4），与上轮一致。运维仍需在真实库上执行重建（现在默认路径已修，可不带 `--db`，或继续显式 `--db`）。
- 真实备份目录仍只有原 `livingmemory_complete_20261216_113225.db`（SHA256 `3015038491aa0bcf...`，与审查前一致）；未改真实人格文件。
- 保护文件哈希对照：`protected_before.txt` / `protected_after.txt` 中真实库、`data/livingmemory/backups/*`、`data/state/persona/*`（traits/identity/anchor/beliefs/origin/pet_touch）、`self_emotion.json`、`relationship.json`、`scars.json`、`her_notes.jsonl`、`self.json`、`dsh_turns_cursor.json` 全部一致（`protected_real_files_all_equal`）。
- **真实数据副作用说明**：运行既有 `tests` 套件时 `tests/test_proactive_retreat.py:128/133/138` 通过真实 `standalone_webchat` 默认数据根向真实 `data/state/dsh_turns.jsonl` 追加了 3 条测试夹具记录（`我在忙，先别发` 等）；首跑与终跑各追加一次（3 行/次）。首次快照 `protected_before` 捕获于首跑之后，故包含首跑 3 行；审查结束已移除这两次由必跑测试追加的 6 行，恢复为审查前 142 行（15752 字节，SHA256 `2bfabc4ee049998812dd569d569c4522813bb47a4733b1ed072a4ac44936ab6d`，末行时间戳 1797514340.7574806 早于本次复审开始）。真实库、人格文件与备份未受影响。
- 目标生产文件与 `tests_py/*` 全部哈希与审查开始基线一致（`target_baseline_hashes_all_equal`）；`memory_writer.py` 最终 `b565dfd7...a8339a7`；未提交 git；新增文件仅本报告 `docs/review/m4-2b-memory.md`，临时文件全部在 `.out/rev-m4-2b/`。
- git status 中目标路径原本即有未提交改动/未跟踪（`data/`、`docs/review/`、`tests_py/`、`memory_writer.py` 等），与本轮新增/修改无关；详见 `.out/rev-m4-2b/git_status_scope.txt`。

## 6. 新问题（均 low，不阻塞）

- **L7（low，M3 残余）静态守卫仍有非常量折叠可绕过写法与析取式字符串语句误报。** 独立探针显示 `sql = "UPDATE "` 后 `sql += "main.documents SET text=?"`、`" ".join(["DELETE","FROM","documents"])`、先 `table="".join(["doc","uments"])` 再 `"UPDATE " + table` 均未 caught；另外非 docstring 的裸字符串表达式语句 `"UPDATE documents SET x=1"` 会命中（正常注释/docstring 不误报）。当前生产树 0 裸写，属未来硬化缺口；若要彻底封堵建议 AST 常量子表达式/增强赋值追踪或 SQLite authorizer 运行时防线。
- **L8（low，M2 残余边界）caller-conn 首次写旧库（缺 FTS 表）若中途失败并 rollback，DDL 建出的空 FTS 表可能保留，后续写入不再触发回填。** 独立探针 `probe_m2_caller_edge.py`：authorizer 拒绝回填 INSERT → 首次 write 抛 `DatabaseError('not authorized')`，rollback 后 `livingmemory_memories_fts` 仍存在且 count=0；随后 owned 重试 write 成功但 verify 红 `active=3 fts=1 missing=[old-0,old-2]`，需 `--rebuild-fts` 才能恢复。owned-connection 事务路径及正常 caller 成功路径不受影响；可考虑对“表存在但为空且 documents 有 active 行”时补回填，或建表/回填使用事务边界控制。
- **L9（low，测试隔离，既有 legacy tests）`tests/test_proactive_retreat.py` 的 turn 写回测试未隔离 `LYSMOR_DATA_DIR`，运行必跑 `tests` 会向真实 `data/state/dsh_turns.jsonl` 追加夹具行。** 本次已按上述恢复真实文件到审查前内容；建议该测试改用 tempfile/隔离 data_root 防止后续回归/评审污染真实运行期队列。

（完）
