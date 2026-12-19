# 复验：batch9b 的 4 条残留（batch9c，蓝军，2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 边界：只读取证；未 git reset/checkout/clean；未 kill 8791/51049；未改 llm_config.json（md5 仍 `08e7a751fa667b668af56ad14c76d82d`）；唯一落盘是本报告，探针临时文件已清理。8791 现役 PID 29584 启动 11:07:21，`standalone_webchat.py` mtime 11:05:35 → 加载的是当前磁盘版本。

## 1) anchor_relaxed 是否真的落盘 → VERIFIED

- `runtime/fish_runtime/lifekernel/standalone_webchat.py`：`_ANCHOR_REJECTS` :809；`def _plog` :817；`def _proactive_gate` :941；成功清零 :949-951；`no_anchor` 计数+1 :953；阈值 `>= 5` :954；清零 :955；`return True, "anchor_relaxed"` :956；循环取 gate :1637；sent 日志 `"content_reason": str(_why)` :1654（`_ok,_why` 同作用域，:1638-1654 间无重赋值）。值域：成功 `ok`，安全阀 `anchor_relaxed`。
- 运行时探针（隔离 LYSMOR_DATA_DIR）：5 次 `_proactive_gate` → `[(False,'no_anchor')×4, (True,'anchor_relaxed')]`，计数归 0；`_plog` 落 `<tmp>/logs/chat_proactive.jsonl`，回读 `content_reason=='anchor_relaxed'`。
- 限制：生产 `data/logs/chat_proactive.jsonl` 不存在（尚无 sent 记录），落盘仅在源码+隔离探针层面可证，现网日志无实证样本。

## 2) 阈值 5 的回归护栏 → VERIFIED

- `py -3 -m unittest tests.test_proactive_content_gate` → **Ran 20 tests … OK**。
- `AnchorValveTests` :168：`test_first_four_reject_fifth_allows` :190（断 `[F,F,F,F,T]`、首条 `no_anchor`、第 5 条 `anchor_relaxed`、计数 0 :199）；`test_other_rejections_do_not_advance_counter` :201（空话×6 计数保持 0）；`test_success_resets_counter` :208；`test_no_anchor_means_no_anchor_check` :216。

## 3) route_wiring 覆盖 → VERIFIED

- `py -3 -m unittest tests.test_route_wiring` → **Ran 4 tests … OK**。
- 第 2 条用例 `test_curated_route_helpers_exist` :70-83，点名清单 17 个函数（:76-81：`_field_audit_update`、`_question_quota_left`、`_proactive_anchor`、`_proactive_anchor_hit`、`_proactive_content_ok`、`_proactive_gate`、`_chat_appraisal`、`_log_chat_appraisal`、`_engine_proactive_decision`、`_proactive_context`、`_history`、`_push_append`、`_proactive_save`、`_outcome_on_user`、`_outcome_expire`、`_apply_mood_events`、`_auto_sleep`）。通用正则仍只命中 2 个（`_doodles` / `_field_audit_update`）——已如实记录，靠点名清单兜底。
- 负控（进程内 `del` 模拟，不落盘改源码）：删除 `_proactive_gate` → `missing=['_proactive_gate']`；恢复后 `[]`。护栏有判别力。

## 4) 文档/注释漂移 → PARTIAL（2 处残留，且文档自报证据不成立）

- 4a 现行数字已改：`docs/plan-g-2026-12-15.md` §24.3 :771 已是「5 次连续…第 5 次放行…`content_reason=anchor_relaxed`」。但指定 grep 仍返回 2 行：:887（§25.2 表「蓝军判定」列引旧口径「连续 3 次 → 第 3 次放行」，同列「我的处理」标「阈值 3 → 5」）与 :904（§26 表描述旧文已修）。属历史引用、非现行阈值表述；但 §26 :904 自报「grep 旧文本为 0」按字面不成立。
- 4b 未修净：`initiative_bridge.py:53` 已改 `state_uncomputable`；`initiative_engine.py:100` 已改 `state_uncomputable`；但 `initiative_bridge.py:62` 仍是 `LOG_RD.warning("主动性决策记录不可用，按 asleep 处理：%s", exc)`（异常返回 None，上游 `decide` 实为 `state_uncomputable`）。§26 :905 自报「grep 无『按 asleep』残留」不成立。

## 5) 回归 → VERIFIED

- Python：`py -3 -m unittest discover -s tests` → **Ran 212 tests … OK**（此前聚合的 3 failures 已不再现）。
- Node：`dsh-plugin/lysmor-companion` `node --test tests/` → **tests 74 / pass 74 / fail 0 / skipped 0**。
- 9 端口全 OPEN：8002、8003、8005、8006、8007、8009、8010、9455、8791。
- `8791 /api/system-alert` → **200** `{"active": false, "at": 0, "status": "ok", "text": ""}`；`/api/field-audit` → **200** `{"ok": true, "total": 179, "moved": 11, "frozen_count": 167, ...}`（moved 11 为运行期字段变动，接口自身刷新基线）。
- `runtime/fish_runtime/llm_config.json` md5 = `08e7a751fa667b668af56ad14c76d82d`（与基线一致）。

## 判定

1. anchor_relaxed 落盘：**VERIFIED**（代码+隔离探针；生产无 sent 样本）。
2. 阈值 5 护栏：**VERIFIED**（20 OK，前 4 拒/第 5 放行/清零/他拒不推进）。
3. route_wiring：**VERIFIED**（4 OK，点名 17 函数，负控有效）。
4. 文档/注释漂移：**PARTIAL**（现行数字已对；`initiative_bridge.py:62` 仍「按 asleep」，§26 两条自报证据口径不实）。
5. 回归：**VERIFIED**（212 OK / 74 过 / 9 端口 / 两接口 200 / md5 一致）。