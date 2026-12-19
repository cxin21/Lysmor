# M4-2 鱼脑记忆层（Python 侧）审查报告
> **文档状态：review（审查/验收记录，非规范）** · 主题归口与最终状态见 [DESIGN-INDEX.md](../DESIGN-INDEX.md)

- 审查对象：M4-2（统一写者 + FTS 一致性 + 召回 v2 + 状态过滤/去重 + 三处时间表示 + 备份扩展/恢复演练）
- 设计依据：docs/research/2026-12-17-system-refactor.md §5.7（968-983）、§5.8-2/4、§8 S-26/S-27/S-28/S-29/S-31 与负控（1263-1264）
- 审查方式：只读代码/差异审查 + 独立临时脚本探针 + 真实库只读副本 + 3 组真变异并恢复
- 审查脚本与原始日志：.out/rev-m4-2/
- 审查时间：2026-12-17 晚（Asia/Shanghai）

## 结论：needs_revision

核心 S-26～S-29、S-31 的正控/负控/变异负控均有真实证据且默认代码下全部符合预期；但发现 2 项 high 缺陷（memory_writer CLI 默认库路径算错一层；rhythm.apply 经 writer 更新时给 metadata 多写 run_id/text_sha，违反“只更新 importance 不改其它键”）以及若干 medium/low 缺口。无 blocker。

---

## 1. 必跑测试结果

Python：C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe

| 命令 | 结果 |
|---|---|
| python -X utf8 -m unittest discover -s tests_py -p "test_*.py" | **Ran 21 tests in 2.074s / OK**（变异恢复后复跑：Ran 21 tests in 4.163s / OK） |
| python -X utf8 -m unittest discover -s tests -p "test_*.py" | **Ran 272 tests in 6.071s / OK**（探针/变异恢复后复跑：Ran 272 tests in 6.020s / OK） |

日志：.out/rev-m4-2/test_tests_py.log、test_tests_py_final.log、test_tests.log、test_tests_final.log。

说明：tests_py 的 21 项包含 4 个测试文件（writer/FTS、recall v2、backup、static guard）；全量输出中出现的恢复演练缺失、重复正文 hash 告警均为测试内故意负控/夹具输出，最终结果为 OK。

---

## 2. 独立探针结果（S-26～S-29、S-31 实测对照）

### S-26 FTS 一致性 / 重建（真实库只读副本）

真实库原文件：
- 路径：data/livingmemory/livingmemory.db
- 审查前 SHA256：d43960b1fcf9b47849684e8c12ca8c2def4f4c3f4afd2e292c650f83b948e6d9
- size=106496；无 -wal/-shm/-journal 侧车文件
- 审查后 SHA256：d43960b1fcf9b47849684e8c12ca8c2def4f4c3f4afd2e292c650f83b948e6d9（不变），mtime_ns 不变，侧车仍无
- 探针仅对 .out/rev-m4-2/probe_s26/livingmemory_copy.db（SHA256 与真实库一致）读写，从未写真实库。

实测：
1. 初始 verify_fts(copy) → **红**：
   - ok=false, active=22, fts=15
   - missing 10 条：talk-a1fc959fd014、dsh-1f8458b3b82f、dsh-847e877fa967、dsh-318742764a36、sleep-1797388595-258、dsh-097a060f1acf、dsh-b908b09070a8、dsh-8931f957d5e7、dsh-20bc084300d0、sleep-1797405828-510
   - extra 3 条：chat-9-24330587、chat-11-17167514、chat-12-17167514（均 status=duplicate，仍在 FTS）
   - errors=["count_mismatch:active=22 fts=15","extra_fts_rows:3","missing_active_rows:10"]
   - 独立 SQL 检查同样 active=22 / fts=15。
2. 对副本执行 CLI memory_writer.py --rebuild-fts --db <copy> → 返回码 0，输出：
   {"ok": true, "active": 22, "fts": 22, "missing": [], "extra": [], "errors": [], "rebuilt": 22}
3. 再 verify_fts → **绿**（active==fts==22，missing/extra/errors 全空）；独立 SQL 逐条用整行 content 做 FTS5 phrase MATCH，22/22 命中且 doc_id/content 全等；CLI --verify-fts --db <copy> --json 返回码 0。
4. 负控：手动从副本 FTS 删除 1 行 chat-10-16469268 后，verify_fts → **红**：active=22 fts=21，missing=[chat-10-16469268]，errors=[count_mismatch, missing_active_rows:1]；CLI --verify-fts 返回码 1。

附加缺陷（high，见问题清单 H1）：不带 --db 运行 CLI：
python runtime/fish_runtime/lifekernel/memory_writer.py --verify-fts
→ 错误：找不到记忆库 D:\DSH-PLUGIN\data\livingmemory\livingmemory.db，退出码 2。_default_db() 多取了一层 dirname，默认路径落到仓库父目录而非仓库 data/。

真实库当前仍为 active=22 / fts=15（未重建）；本审查未改真实库。**待运维执行重建命令**（必须显式传 --db，因为默认路径有上述 bug）：

    cd D:\DSH-PLUGIN\Lysmor
    & 'C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe' -X utf8 runtime/fish_runtime/lifekernel/memory_writer.py --rebuild-fts --db data/livingmemory/livingmemory.db
    & 'C:/Users/Administrator/AppData/Local/Programs/Python/Python311/python.exe' -X utf8 runtime/fish_runtime/lifekernel/memory_writer.py --verify-fts --db data/livingmemory/livingmemory.db --json

预期：重建输出 active=22 fts=22 ok=true rebuilt=22；验证返回码 0。

真实库额外环境事实（非 M4-2 代码缺陷）：副本上 verify_timestamps 为 false，checked=25，4 条旧行 id=21,22,23,24 的 metadata.create_time 与 created_at 本地解析差 -82.3s（三条）/-125.9s（一条）；现有测试 test_s26_real_db_copy_rebuild 注释明确豁免旧写者遗留的 4 条漂移。重建 FTS 后 --verify-timestamps 仍会因这 4 条旧行报红，需运维/产品决定是否另行修复历史行（本报告不建议审查阶段动真实库）。

### S-27 召回 v2 公式 / 90 天重要记忆 fixture / legacy 选项

自造临时 DB（临时目录自动清理），writer 写入：
- 1 条 90 天前、importance=0.9、active：z_promise，正文含 memory
- 11 条当天、importance=0.2、active：a_junk00..a_junk10，正文含 memory

实测：
- 默认 HybridMemoryProvider(db).recall("memory", limit=8)：
  - 第 1 名 memory:z_promise score **0.279958**；第 2 名 memory:a_junk00 score **0.26**；旧重要记忆进入前 2。
  - 用 FTS 查询拿到的 rank（约 -1e-6）独立算 rel、importance、age_days 后代入 0.5*rel+0.3*importance+0.2*exp(-age_days/30)：
    - z_promise：expected 0.279958，actual 0.279958，diff 9e-8
    - a_junk00：expected 0.26，actual 0.26，diff 4.3e-7
- 固定数值手算核对 score_memory(rel=0.4, importance=0.3, age_days=90)：
  - 手算 0.5*0.4 + 0.3*0.3 + 0.2*exp(-3) = 0.2999574136735728
  - 代码返回 0.2999574136735728，diff=0.0（exp(-3)=0.049787068367863944）
- legacy 选项：
  - score_memory(0.4, 0.3, 90, formula="legacy") = 6.353373526948979e-06，手算 0.4*(0.995^(90*24))*(0.5+0.3) 同值，diff=0.0
  - HybridMemoryProvider(db, formula="legacy").recall("memory", limit=8)：旧 z_promise 排第 8（不在前 2），前 5 全为当天 junk，确认 legacy 仍保留旧乘性排序。
- 注入路径 chat_context.recall_memories_scored(db, "memory", limit=5)：包含旧正文「我记得答应过你 memory 会一直在」（score 0.28），文本无重复。
- 额外验证状态过滤与正文去重：active-a/active-dup/inactive-d 同正文，且手工污染 FTS 加一行 inactive-d；Hybrid 返回仅 memory:active-a（0.426），substring 返回仅 active-a（0.5），fts 返回仅 active-a（0.35）。inactive 不入结果，同正文只留一条。

日志：.out/rev-m4-2/probe_s27.log。

### S-28 writer 幂等 + /api/turn idempotencyKey 去重

1. writer 同 runId+textSha 重放（临时 DB）：
   - 第 1 次 insert doc_id=turn-a，runId=turn-123，textSha=sha(同一轮的记忆) → action=inserted, rowid=1, fts=inserted
   - 第 2 次 insert 不同 doc_id=turn-b-different-docid，同 runId+textSha → action=duplicate, reason=run_id+text_sha, rowid=1
   - 结果 documents=1，fts=1，verify_fts 绿。
2. /api/turn 隔离实例：
   - 子进程脚本在 import 前设置 LYSMOR_DATA_DIR=<temp>/data、FISH_STANDALONE_PORT=<free port>，确认 sw.DATA_ROOT==<temp>/data、sw.DSH_TURNS 和 sw.MEMDB 均在临时目录；未触碰真实 data（真实库 sha 前后一致）。
   - 启动 _mk_server("127.0.0.1", port, Handler) 线程，POST 两次同 body（含 idempotencyKey=turn-xyz-1、created_at=2026-12-16T02:00:00.000Z）：
     - 第 1 次：HTTP 200 {"ok":true,"saved":true,"at":...}
     - 第 2 次：HTTP 200 {"ok":true,"saved":true,"duplicate":true}
     - 临时 DSH_TURNS 行数=1，rec.turn_id=turn-xyz-1，rec.created_at 原样保留 ISO。
   - Header Idempotency-Key: turn-hdr-1 也生效：连续两次 POST 同 header 不同正文，第 2 次 duplicate=true，总行数只增 1；临时 state/turn_ids.json 记录 ["turn-xyz-1","turn-hdr-1"]。
   - 再做 DSH 提炼重放：临时 turns 仅首行 → consume_dsh_turns first written=1；第二次 written=0 scanned=0；删除游标重放 written=0 skipped=1；documents=1；created_at=2026-12-16 10:00:00、create_time=1797386400.0（ISO epoch 差 0.0）、run_id=turn-xyz-1、verify_fts/verify_timestamps 绿。
3. 路由范围核对：_turn_idempotency_key/_turn_id_seen 只在 /api/turn 的 handler（standalone_webchat.py 2497-2498）调用；/api/send 是独立分支（2510 起），不读 Idempotency-Key/turn_id/idempotencyKey，不误伤普通聊天。全仓 grep 确认没有其他写入路径使用该幂等键。
4. 风险备注：_turn_id_seen 检查与 _record_dsh_turn+_turn_id_remember 不在同一把锁内，ThreadingHTTPServer 下同 key 并发请求可能都通过 seen 检查；_turn_id_remember 吞掉 OSError 仍返回成功；同 key 不同正文并发时 writer 的 runId+textSha 判重也允许同 runId 不同正文两行。见问题清单。

日志：.out/rev-m4-2/probe_s28.log。

### S-29 备份扩展 / 逐文件 sha256 / 恢复演练

自建临时 data/（DB + state/persona/* + self_emotion/relationship/scars/her_notes/self）与临时 backup 目录：
1. CLI make_backup.py --db <tmpdb> --data-dir <tmpdata> --backup-dir <tmpbackup> --stamp 20261217_120000 → rc=0；manifest artifacts 含 DB + 8 个状态/人格文件，全部逐文件 sha256 与备份实际文件一致；missing_targets=[]。
2. 健康演练 --drill manifest → **rc=0**，{"ok":true,"checked":9,"missing":[],"mismatch":[],"errors":[],"extracted":9}。
3. 删除备份包内的 livingmemory_complete_20261217_120000_files/state/persona/traits.json 后 --drill manifest → **rc=1**，ok=false, checked=8, missing=["livingmemory_complete_20261217_120000_files/state/persona/traits.json"]，明确报「恢复演练失败：备份缺失 1 项」，不静默成功。
4. 恢复该文件后再 --drill manifest → **rc=0**，9 个文件校验/解包通过。
5. 额外：若 manifest 的 missing_targets 非空（例如缺一个必需目标 state/self.json），即使所有已备份文件完整，restore_drill 也会返回 ok=false、rc=1，并把 source_target:... 列入 missing；符合 fail-closed 口径。真实环境这些目标都存在。

日志：.out/rev-m4-2/probe_s29.log。真实备份目录未动（最终仍只有原 livingmemory_complete_20261216_113225.db）。

### S-31 三处时间表示 + ISO 直写负控

临时 DB：
- writer insert，row.created_at="2026-12-16T02:00:00.000Z"，runId=turn-iso
- 实测返回/回读：documents.created_at="2026-12-16 10:00:00"（本地格式），与 time.localtime(1797386400.0) 格式化一致
- metadata.create_time=1797386400.0（float epoch 秒），与 ISO epoch 差 **0.0**，与本地 created_at 解析 epoch 差 **0.0**（均 <1s）
- verify_timestamps(db) → 绿：{"ok":true,"checked":1,"issues":[]}
- 负控：绕过 writer，直接用裸 UPDATE documents SET created_at='2026-12-16T02:00:00.000Z' 写第二条 → verify_timestamps → **红**：ok=false, checked=2, issues=[{"id":2,"created_at":"2026-12-16T02:00:00.000Z","issues":["created_at_not_local:'2026-12-16T02:00:00.000Z'"]}]；parse_local_created_at(ISO) 抛 ValueError。
- 注意：该 ISO 坏行若被 recall 读到，memory_recall._apply_recency_importance 解析失败按 age_days=0 处理，会拿到满额 recency（实测 literal FTS 命中后 score 0.35 = 0.5*0 + 0.3*0.5 + 0.2*1.0）；verify 守卫生效，但绕过 guardian 时仍会静默按“刚发生”加权（低/中风险，见问题清单）。

日志：.out/rev-m4-2/probe_s31.log。

---

## 3. 静态守卫、事务性、回归面检查

### 3.1 裸写扫描与守卫强度

独立扫描脚本 .out/rev-m4-2/audit_raw_writes.py（排除 tests/tests_py/docs/dsh-plugin/.git/.out/.tmp*/fish_runtime.bak*/backups/pycache，不依赖测试正则）扫描 124 个生产 .py，查找 INSERT/UPDATE/DELETE/REPLACE/ALTER（含引号/方括号/点号标识符、大小写、跨行、注释）：
- 仅命中 runtime/fish_runtime/lifekernel/memory_writer.py：
  - 235 行 INSERT INTO documents ...
  - 294 行 UPDATE documents SET ...
  - 311 行 DELETE FROM documents ...
- 除 writer 外生产 Python **0 处**裸 INSERT/UPDATE/DELETE/REPLACE documents。code/tools/migrate_memory_meta.py、persona_guard.py、memory_ledger/memory_claim/recall/nightly_brain 等均无裸写（使用 writer 或只读）。

守卫测试 tests_py/test_static_guard.py 的正则/扫描清单可被以下写法绕过（实测 .out/rev-m4-2/probe_guard.py）：

| 变体 | 是否被守卫抓到 |
|---|---|
| 标准 INSERT INTO documents / UPDATE documents | caught |
| 小写 + 跨行 insert / into / documents | caught |
| UPDATE OR REPLACE documents | **MISSED** |
| UPDATE main.documents | **MISSED** |
| INSERT INTO "documents" / UPDATE [documents] | **MISSED** |
| DELETE FROM documents | **MISSED** |
| REPLACE INTO documents | **MISSED** |
| 动态拼接 "INSERT " + "INTO documents ..." / execute 变量 | **MISSED** |
| 注释/文档字符串中出现 UPDATE documents | 误报 caught（非绕过，但易假红） |

结论：当前工作树无真实绕过；但守卫是正则文本扫描，未来新写者可能用 schema 限定/引号/动态 SQL 绕过，且没有真正运行时防护（如 SQLite authorizer/trigger）。属 medium/low 硬化缺口（见问题清单）。

### 3.2 事务性：FTS 写失败 → documents 回滚

探针 .out/rev-m4-2/probe_txn_misc.py：
1. **writer 自有连接路径（db 路径）**：用普通表 + CHECK 约束模拟 FTS 写入失败（与测试同法），mw.write(insert) 抛 sqlite3.IntegrityError: CHECK constraint failed；随后独立连接查 documents=0、fts=0。证明 write() 内部 BEGIN IMMEDIATE ... COMMIT 在异常时 ROLLBACK，documents 与 FTS 同事务回滚。现有测试 test_fts_write_failure_rolls_back_documents 真实验证了这条路径（不是只测返回值）。
2. **调用方传入连接路径**：用真实 FTS + con.set_authorizer 拒绝向 FTS 的 INSERT 模拟失败；mw.write(..., con=con) 抛 DatabaseError: not authorized，此时同一连接内可见 documents 已插入 1 行（未自动回滚）；调用方手动 con.rollback() 后 documents=0、fts=0。writer docstring 明确“传入 conn 时本函数不 commit/rollback，由调用方在同一事务里 commit/rollback”。核对调用方：memory_correct.apply_fix、migrate_memory_meta.migrate 已显式 rollback；rhythm.apply 用 with con: 自动回滚；memory_consolidate/standalone_webchat._remember_life_event/memory_claim/persona_guard 依靠异常后 con.close() 隐式回滚（未在每处显式 rollback）。建议测试补一条 caller-conn 回滚用例（现状测试只覆盖 owned path），见 low。
3. **旧库缺 FTS 表自动建表**：复制一个只有 documents（2 条 active 旧行）没有 FTS 表的库，直接 mw.write(insert)：ensure_fts_schema 创建 livingmemory_memories_fts 成功，新行写入 FTS=1，documents=3；verify_fts → **红**：active=3, fts=1, missing=[pre00,pre01]，count_mismatch。即“自动建表”不会回填旧 active 行，只索引本次新写行，会让旧库在修复前处于 FTS 不一致/漏召回状态（虽然 verify 能报红，但写入本身不报错，不是完整自愈）。见 medium。
4. **空正文 active 行边界**：writer 允许 active 空 text 插入并写入 FTS 空 content；但 verify_fts 对 text=="" 直接计 missing 并跳过 MATCH，rebuild_fts 后仍报 missing，永远无法绿（实测 verify_after_write ok=false missing=[empty1]；rebuild ok=false missing=[empty1]）。真实库当前无空正文，属边界缺陷 low。
5. **旧库建表事务性**：owned 连接 BEGIN IMMEDIATE 内建表+写入+回滚同一事务已验证 docs=0；caller 连接时 CREATE VIRTUAL TABLE 在 Python 默认 isolation 下可能先自动提交（若 FTS 缺失且尚未开启事务），后续 DML 失败会留下空 FTS 表，虽不丢 documents，但需重建，属上述 medium 的附带风险。

### 3.3 回归面抽查

- **runtime/fish_runtime/lifekernel/standalone_webchat.py**（M4-2 相关）：
  - /api/turn 新增幂等键 Header Idempotency-Key 优先、其次 body turn_id/idempotencyKey/idempotency_key；seen 时返回 200 duplicate；meta 透传 turn_id/created_at 等给 _record_dsh_turn（写入 DSH_TURNS NDJSON）；_record_dsh_turn 与 /api/send 独立，不误伤普通聊天（已用隔离 HTTP 实测）。
  - _remember_life_event、_memfix 加 active 状态过滤，_remember_life_event 改走 writer 并保持去重窗口语义；_recall/_recall_fast 走 chat_context.recall_memories_scored（底层 provider 带 active 过滤/去重/公式 v2）。
  - 该文件 diff 还包含大量与 M4-2 无关的既有任务改动（proactive/字段审计等，git diff 223/284）；未逐一重审非记忆链路，既有 tests 272 全绿。
- **memory_consolidate.py**：
  - _insert 改走 writer，传 runId + textSha + con，保留显式查重后插入（非 INSERT OR IGNORE 吞错语义仍由 writer 抛异常→调用方保留队列/游标）；consume_video_queue 仍失败保留队列、成功后写回；consume_dsh_turns 仍只有成功才推进游标，异常保留队列。
  - 新路径用 outbox created_at ISO 优先，缺省回退 at epoch；正常 ISO 行为已验证。发现异常 created_at 毒化队列 bug（medium，见问题）。
- **code/tools/persona_guard.py**：
  - bump/dedupe/conflicts/psychology 四处 UPDATE 均改为 writer update，传入原逻辑构造的完整 md（status/duplicate_of/superseded_by/superseded_reason/superseded_at 等键保留），随后仍 con.commit()；dedupe 选择 keep/old 的规则、conflicts 旧被新取代规则未变；main 模拟行 insert 也改 writer。实测既有测试 test_persona_guard_dedupe_and_migrate_meta_sync_fts 绿（active=1 fts=1）。附带：因 writer 统一在 update 上追加 run_id/text_sha，persona_guard 写入的 metadata 会多这两个键（见 H2 同类问题）；run_id 若旧 metadata 已有则保留旧值，不是本次 runId。
- **code/memoryrhythm/rhythm.py**：
  - apply 从 UPDATE documents SET metadata=json_set(...,'$.importance',?) 改为 _mw.write(update, row={id, metadata_patch:{importance}})，用 with con: 保证事务，FTS 也同步，created_at 保持不变，importance 确实变为 0.49（0.5→0.49）。
  - **但 metadata 变动超出 importance**：实测原 metadata 键值（importance/status/source/tier/mode/mood_snapshot/create_time/custom_key）均保留、importance=0.49，但新增 run_id="memoryrhythm:apply" 与 text_sha=<sha256(text)>；changed_keys 包含这两项。违反本次审查要求“rhythm 衰减只更新 importance 不改其它键”。根因在 writer _do_update 无条件 md["text_sha"]=... 且 run_id 缺失时写 md["run_id"]。见 H2。
- **tests/test_recall_recency.py**：diff 仅把 test_recency_multiplier_matches_formula 改名 test_legacy_multiplier_matches_formula，调用 self.adapter.recall(..., mode='hybrid', formula='legacy')，断言仍为 s['old-low'] < s['new-high'] * 0.5 未放松；另外文件尾补换行。这是随默认公式切换 v2、保留 legacy A/B 的适配，不是改松测试。旧测试整体 272 OK。
- **code/tools/make_backup.py**：新增状态/人格目标递归收集、逐文件 sha256、与上一份 manifest 对比缺文件、DB snapshot/完整性/计数校验、恢复演练严格校验并解包临时目录；既有备份轮换/失败清理逻辑保留。注意源侧删除人格文件的检测只与“最新上一份 manifest”对比，下一轮备份（旧 manifest 已被轮换）若源文件仍缺则不再报 missing_vs_previous（low）。真实备份目录未改动。
- **其他**：chat_context.py 新增 provider finally close 修复资源泄漏，新增 recall_memories_scored 且正文重复 hash 过滤；memory_ledger.py 加 FTS 校验与 active 重复正文 hash 报告（重复时返回码 1）；companion_brain.py/nightly_brain.py 增加 active 过滤；recall.py 增加正文 hash 去重；memory_claim.py/migrate_memory_meta.py 改走 writer；memory_correct.py 更新/新增走 writer 并显式 rollback。

### 3.4 git / 数据 / 临时文件状态

- 审查前后所有目标生产/测试文件 SHA256 逐一核对一致（16 个文件均为基线值；见 .out/rev-m4-2/ 日志与 mutation_results）。
- 只新增报告 docs/review/m4-2-memory.md；未改任何生产代码/测试/真实人格文件；未提交 git。临时脚本与日志都在 .out/rev-m4-2/（允许保留）。
- 真实库 data/livingmemory/livingmemory.db SHA256 前后一致，无 WAL/SHM；真实备份目录最终只有原 livingmemory_complete_20261216_113225.db（注意：审查中 rhythm 探针最初因未覆盖模块全局 SAFETY_BACKUP，曾在真实备份目录生成一个 before_rhythm_decay.db 临时备份副本；已立即删除，随后用隔离 SAFETY_BACKUP 重跑，最终目录恢复原状，真实库字节未受影响）。
- 观察到 data/ 下另有运行期文件 mtime 在会话中变化（lifekernel/out/mood_event_queue.jsonl、lifekernel/state/proactive_retreat.json、state/dsh_turns.jsonl、state/house-state.json），不是本审查探针目标路径（隔离 HTTP 探针已确认 DATA_ROOT 为临时目录）；真实库、人格目标文件、备份目录未被本审查写入。git status 显示 data/ 整体本来就是未跟踪目录，工作区另有大量先前任务的未提交改动（非本审查产生）。
- tests_py 无临时 DB/JSON 垃圾：4 个测试均用 tempfile.TemporaryDirectory + tearDown cleanup（test_s26_real_db_copy 也只在临时目录复制副本）；仓库内 tests_py/ 仅有源码与 __pycache__（运行 unittest 自动生成的 .pyc，不属于测试数据垃圾）。

---

## 4. 变异负控记录（3 组，真改真跑真恢复）

驱动：.out/rev-m4-2/run_mutations.py；结果：.out/rev-m4-2/mutation_results.json；各组日志：mutation_a.log、mutation_b.log、mutation_c.log；原始字节备份：.out/rev-m4-2/mutation_backups/。

| 组 | 变异文件 | 变异内容 | SHA256 前 → 变异后 | 测试结果（红） | 恢复后 SHA256 |
|---|---|---|---|---|---|
| a | runtime/fish_runtime/lifekernel/memory_writer.py | _do_update 去掉 _sync_fts(...)（更新/改状态不再同步 FTS） | 40be7fcd8fa974aed2013ce07137237dc8997f611a826965edf99b8c32dba3a4 → 92153edcc984f3b529193ac121e53b77405484a684b958eefb90ee4c9811404a | tests_py **Ran 21 / FAILED (failures=3)**：test_update_status_and_importance_sync_fts、test_memory_correct_update_and_insert_sync_fts、test_persona_guard_dedupe_and_migrate_meta_sync_fts（均 verify_fts active/fts 不一致） | 40be7fcd...a3a4 **与基线完全一致** |
| b | runtime/fish_runtime/lifekernel/memory_recall.py | score_memory v2 返回改为旧乘性 rel * 0.995^(age_days*24) * (0.5+importance) | 145baf93512afab5f4c77e34fdab6bb87e5792689517192e77823fdae7c42b0c → 4c0d51305d7e9054f10b7f3f6af8102f847879d0c01ed3ef89c240345019dacc | test_recall_v2.py **Ran 5 / FAILED (failures=2)**：test_formula_v2_exact_and_legacy_option（6.353e-06 != 0.299957）、test_s27_90day_important_enters_top2_and_injection（z_promise 不在前2，前2为 a_junk00/01） | 145baf...2b0c **与基线完全一致** |
| c | runtime/fish_runtime/lifekernel/memory_writer.py | _resolve_times 返回 raw ISO 直通，去掉 ISO→本地转换 | 40be7fcd...a3a4 → 077419c5cb4ed273cfde3293caacc709d411b5566dbe2b18a802067f0c2ecffe | test_memory_writer_fts.py **Ran 10 / FAILED (failures=2)**：test_s31_iso_is_converted_and_raw_iso_fails_guard（返回 ISO != 本地）、test_s28_s31_consolidate_dsh_replay_and_time（DB 存成 ISO != 本地） | 40be7fcd...a3a4 **与基线完全一致** |

三组均不变绿的“假负控”未出现；恢复后目标文件哈希逐一核对与基线一致，且恢复后两套测试重新全绿（21/272 OK）。

---

## 5. 问题清单

### Blocker
- 无。

### High
- **H1（high）memory_writer._default_db() 路径多退一层，CLI 不传 --db 必失败。**
  - 位置：runtime/fish_runtime/lifekernel/memory_writer.py:518-524。here 已是 .../lifekernel，再 4 次 os.path.dirname 得到的是仓库父目录 D:\DSH-PLUGIN，默认库路径变为 D:\DSH-PLUGIN\data\livingmemory\livingmemory.db。
  - 实测：不带参数 --verify-fts 输出“错误：找不到记忆库 D:\DSH-PLUGIN\data\livingmemory\livingmemory.db”，退出码 2。
  - 影响：运维/脚本按默认路径运行 --verify-fts/--rebuild-fts 不能工作；需显式 --db 才能成功。修复：去掉一层 dirname（here 为 lifekernel，取 3 层到 repo root）或改为基于 here 向上 3 层再拼 data。
- **H2（high）writer update 自动追加 run_id/text_sha，破坏调用方（尤其 rhythm）“只更新 importance、不改其它键”语义；persona_guard/memory_claim/migrate 等 update 同受此影响。**
  - 位置：memory_writer.py:279-298：_do_update 无条件 md["text_sha"] = ...，并在 run_id 非空且旧 md 无 run_id 时写 md["run_id"]；即使调用者只传 metadata_patch={"importance":...}。
  - 实测 rhythm.apply 临时 DB：原 metadata 键值均保留、importance 0.5→0.49、created_at 不变、FTS 绿，但新增 run_id="memoryrhythm:apply"、text_sha=<sha256>；changed_keys 多出两项。原实现 json_set(metadata,'$.importance',?) 不会写这两键。
  - 影响：夜间记忆衰减会改写每条被衰减记忆的 metadata 结构；幂等键/内容哈希被塞入非相关写路径，可能影响依赖 metadata 等价或审计的消费方。建议 _do_update 仅在显式传入 textSha/文本变化时更新 text_sha，仅在显式 runId 且调用方需要时写 run_id（rhythm/纯字段 patch 不 stamp）；或明确列为可接受行为并同步验收口径。

### Medium
- **M1（medium）consume_dsh_turns 对异常 created_at 的兜底未生效，一条坏行会阻塞整个 DSH 回合队列。**
  - 位置：memory_consolidate.py:250-272。代码先尝试解析 created_at，失败时回退到 rec.at/now 计算 epoch；但传给 writer 时仍传 created_at=created_raw if created_raw else None，writer _resolve_times 对无法识别的原始字符串抛 ValueError("无法识别的 created_at")。consume_dsh_turns 捕获后返回 ok=false, error="dsh_turns_failed: 无法识别的 created_at: 'not-a-timestamp'"，游标不推进，后续正常行也不会写入。
  - 实测：一行 created_at="not-a-timestamp" + 一行正常 ISO 的 turns 文件，consume_dsh_turns 返回 ok=false、documents=0、cursor 不存在；重复调用继续失败。旧实现忽略 created_at 用 at/now，不会因脏字段堵队列。建议：只有解析成功时才把 created_at 传给 writer（否则传 None 并用已算好的 epoch 写 metadata.create_time），或 writer 对无效 created_at 做显式回退并记告警。
- **M2（medium）旧库缺 FTS 表时 ensure_fts_schema 自动建空表但不回填既有 active 行，写入后 FTS 仍不一致。**
  - 位置：memory_writer.py:144-149 + _do_insert/_do_update。实测只有 documents 2 条 active、无 FTS 的库执行一次 writer insert：建表成功，documents=3，fts=1，verify_fts 红 missing=[pre00,pre01]。自动建表虽不崩且不丢数据，但不会索引旧行，若调用方不随后 --rebuild-fts 就会漏召回/健康红；caller-connection 下 DDL 还可能在 DML 事务外提前提交。建议建表后在同一事务回填所有 active 行，或检测到缺表时在写入前显式要求/执行 rebuild（至少让写入返回 fts_rebuilt 标记）。
- **M3（medium）静态守卫可被常见 SQL 变体绕过，且对注释/字符串误报。**
  - tests_py/test_static_guard.py 仅匹配 INSERT (OR ...) INTO documents / UPDATE documents。实测漏掉：UPDATE OR REPLACE documents、UPDATE main.documents、INSERT INTO "documents"、UPDATE [documents]、DELETE FROM documents、REPLACE INTO documents、动态字符串拼接/execute 变量；注释里出现该字样会误报。当前生产树独立扫描为 0 裸写（除 writer），无现实缺陷；建议扩展正则覆盖可选 OR、点号/引号/方括号标识符、REPLACE/DELETE，并尽量用 AST/常量拼接或 SQLite authorizer 补充防护。
- **M4（medium，运维/环境）真实库 4 条旧行时间漂移使 verify_timestamps 在副本上为红。**
  - 副本实测 checked=25，id 21/22/23 create_time 比 created_at 早 82.3s、id 24 早 125.9s（旧写者遗留，测试注释也承认）。重建 FTS 不会修复它们，--verify-timestamps 仍返回非 0。非本次代码回归，但需运维/产品决定修复或登记为已知旧数据；否则任何把 --verify-timestamps 接健康检查的盘会持续红。
- **M5（medium/low）/api/turn 幂等检查与记录非原子，且状态写失败被吞。**
  - 位置：standalone_webchat.py:548-582, 2497-2505。_turn_id_seen 在锁外读文件；ThreadingHTTPServer 下同 key 并发 POST 可都通过 seen 检查，各自 append NDJSON 并返回 saved；若同 key 不同正文且并发，consume 时 runId 相同但 textSha 不同可落两行。_turn_id_remember 捕获 OSError 直接 pass，仍返回成功，键持久化失败后重放会多写一行（writer 同 runId+同 textSha 仍可去重，但 HTTP 层会重复 append）；_TURN_IDS_MAX=5000 后旧键淘汰。单请求重放实测通过。建议对 check+append+remember 加同一进程锁/事务性文件持久（失败返回错误），并考虑按 key 而非 runId+textSha 在合并层做唯一映射。

### Low
- **L1（low）verify_timestamps 允许恰好 1.0s 偏差**（abs(diff) > 1.0 才报错），与“差 <1s”表述边界差一个等号；当前测试断言 <1.0 所以测试更严，但 CLI 守卫可把正好 1.0s 当绿。
- **L2（low）active 空 text 行不可验证为绿。** writer 可插入空文本 active 行并写 FTS 空行；verify_fts 对 text=="" 直接判 missing，rebuild_fts 后仍 missing（实测）。真实库无此类行。建议 writer 拒绝空正文或 verify 对空文本按 FTS 行存在性处理。
- **L3（low）recall 对非法/ISO created_at 按 age=0 给满额 recency。** memory_recall.py:337-344 解析失败 age_days=0，绕过 writer 的 ISO 行会得到 0.2 满 recency（实测 raw ISO 行 score 0.35）；verify_timestamps 能抓，但召回端本身不降权/不告警。建议把未知时间按最旧或降权处理，避免守卫未跑时静默击穿衰减（符合设计 D6/A5-01 对“age=0 静默击穿”的担忧）。
- **L4（low）测试只覆盖 owned-connection 的 FTS 失败回滚，未覆盖 caller-connection 回滚契约。** writer 明确把 commit/rollback 责任交给调用方；memory_consolidate 等依赖 con.close() 隐式回滚、无显式 rollback 的 try/except。建议补一条 caller-conn 失败后显式回滚/关闭回滚测试；并在异常路径尽量统一显式 rollback。
- **L5（low）make_backup 源侧删除文件检测只对“最新上一份 manifest”对比一次。** 上一份有、本次缺会记 missing_vs_previous:...；但轮换后下一轮旧 manifest 已不含该文件，若源文件仍缺失则不再持续报（恢复演练只回放当次 manifest 的 missing_targets）。建议 manifest 保存累计已知必含文件基线或由配置固定必需清单（state/self.json 已属必需目标），避免人格文件静默消失只报一轮。
- **L6（low）_default_db 同类默认路径/真实库容错未覆盖测试**：test_s26_real_db_copy_rebuild 直接用 shutil.copy2 复制主库文件，不检查 WAL 侧车、不校验真实库 sha256 未变，也不测 CLI 不带 --db 的默认路径（因此 H1 漏网）。建议补默认路径单测与源库哈希断言（或使用 sqlite backup API 只读快照带 WAL 安全）。

---

## 6. 未覆盖与建议

- 未在真实生产进程上执行 /api/turn 并发压测（只做了隔离单线程 HTTP + 代码审查）；M5 的并发重复行是代码路径推导，未实锤复现，可在修复时用并发脚本补证。
- 未真实写/重建真实库（硬约束），因此 S-26 的“重建后真实库绿”仅在只读副本上验过；真实库仍 active=22/fts=15，待运维执行上述显式 --db 命令。
- 未修改真实人格/状态文件，也未恢复/覆盖真实备份；S-29 只在临时目录演练。真实备份是否已含最新人格文件未做（会写真实 backups，超出只读审查范围）；建议运维在下一次例行备份后核对 manifest 中 state/persona/* 与源 sha256。
- 未逐一重审 standalone_webchat.py 中与 M4-2 无关的大规模 proactive/字段审计改动（diff 很大，属其他任务）；仅抽查 M4-2 触碰的 turn/幂等/记忆读写/状态过滤路径。
- 建议修复顺序：先修 H1（默认路径）与 H2（writer update 不自动加字段，保 rhythm 原语义）→ 再修 M1（坏 created_at 不堵队列）、M2（缺 FTS 自动回填或明确要求 rebuild）、M3（守卫扩展）→ 决定 M4 历史时间戳处理；M5/L 项可随后补测试。
- 修复后重跑：两套 unittest（21/272）+ 三组变异（应仍红）+ 真实库只读副本 S-26 探针 + 真实库副本 verify_timestamps 复核。
