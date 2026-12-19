# 独立验证报告 · G 批第 8 轮（2026-12-16）
> **文档状态：historical（历史证据，非当前规范）** · 当前有效设计见 [DESIGN-INDEX.md](DESIGN-INDEX.md)

- 验证者：verify-batch8（独立蓝军，只取证）
- 实际验证窗口：2026-12-16 10:26–10:37 CST（宿主时钟；10:36:35 观测到她真实入睡；lead 消息里的 11:40–12:05 与宿主时钟不一致，本报告以当前树 mtime 与进程启动时间取证：关键改动 10:13–10:26，8791 现役进程 10:28:04 启动）
- 边界：未执行 `git reset/checkout/clean`；未 kill 8791(87900)/51049(73184)；未修改 `runtime/fish_runtime/llm_config.json`；所有探针与临时产物只写入 `.tmp-verify/batch8/` 与系统临时数据目录；现役 `data/state/self.json`（md5 `027407210f79460e241e6f5686a17d01`，mtime 10:25）未被探针改动；`data/livingmemory/livingmemory.db` 在 10:36 的 mtime 变化来自现役服务自身写入 sleep 记忆（doc id=20），探针只读源库/或复制副本。
- 并发提醒：验证开始时 `runtime/fish_runtime/lifekernel/standalone_webchat.py` 于 10:26:56 被并入最后一次编辑（2281 → 2317 行，md5 `35993cf628985cd10979c2f951c282d1`）。本报告的所有动态探针均在 10:28 之后运行，即基于最终版；引用的行号均为最终版行号。

## 结论汇总

| # | 检查项 | 判定 |
|---|---|---|
| 1 | F-13 状态机覆盖 normal/cool_1/silent_48/silent_7d/dnd/reset 及时长 | VERIFIED |
| 2 | F-13 ignored 1/2/3 升级、用户回话→normal、到期 blocked=False | VERIFIED |
| 3 | F-13 `_engine_proactive_decision` 真查 blocked（隔离 reason=retreat_cool_1） | VERIFIED |
| 4 | F-13 `_outcome_expire` 真调 on_ignored（动态 streak 1→2） | VERIFIED |
| 5 | F-13 `_outcome_on_user`（/api/send）真调 on_replied/on_dnd | VERIFIED |
| 6 | F-13 DSH 原生主通道 `/api/turn` 用户回话是否重置退让、识别 dnd | **PARTIAL** |
| 7 | F-13 `dnd_intent` 正负控 | VERIFIED |
| 8 | F-13 硬点：退让期间不改情绪/不动 life_state | VERIFIED |
| 9 | F-13 `tests.test_proactive_retreat` 8 条 OK | VERIFIED |
| 10 | F-20 六个死函数已真删（含 `_embed`） | VERIFIED |
| 11 | F-20 nightly_brain 不再调 build_links、全仓无调用 | VERIFIED |
| 12 | F-20 DATA_DIR 绝对路径、仓库外 cwd 导入 DB exists=True | VERIFIED |
| 13 | F-20 build_self 取样 200→按 importance 取 12、空样本不调 LLM、span_days | VERIFIED |
| 14 | F-20 build_self 实跑 summary/narrative 长度 | VERIFIED |
| 15 | F-20 `tests.test_memory_brain_cleanup` 2 条 OK | VERIFIED |
| 16 | 半接线 `life_tick.apply_events` 按 status 应用 feedback delta（数值复算） | VERIFIED |
| 17 | 半接线 `proactive_outcome.classify` 默认 reply_window=6h | VERIFIED |
| 18 | 半接线 `bridge.test.mjs` 8791 探针区分连接错误与断言失败 | VERIFIED |
| 19 | 插件 `node build.mjs` + `node --test tests/` = 74/74 | VERIFIED |
| 20 | 回归：仓库根 27 个 `tests.test_*` 模块 179 条全 OK | VERIFIED |
| 21 | 回归：9 端口 + `/api/system-alert` 200 + llm_config md5 前后一致 | VERIFIED |
| 22 | 现役 `/api/health`、`/api/proactive-status`、`/api/field-audit` | VERIFIED |
| 23 | 现役 life_state energy/asleep 与睡眠证据 | VERIFIED（10:36:35 已真实入睡） |

**小计：22 VERIFIED / 1 PARTIAL / 0 FAILED。**

---

## 1) F-13 退让阶梯（research-c §3.3.5）

### 1.1 状态机与时长（VERIFIED）

`runtime/fish_runtime/lifekernel/proactive_retreat.py`：状态常量 `normal/cool_1/silent_48/silent_7d/dnd`，`on_replied`/`on_user_initiated` 负责 reset；`blocked()` 到期自动视为 normal。
- `cool_1`：`until=_next_midnight(now)`（当日 10:28 测得 delta 13.532h → 次日 00:00）。
- `silent_48`：`now + 48*3600`；`silent_7d`：`now + 7*24*3600`；`dnd`：`now + 24*3600`。
- 次要：`COOL_SECONDS = 3 * 3600.0` 与注释「§3.3.5：3h 没回」为未使用死常量（实际按次日零点），不影响验收。

隔离探针（`.tmp-verify/batch8/probe_f13.py`，temp 数据目录）输出：
```text
LEVELS cool_1 silent_48 silent_7d
COOL_UNTIL_IS_NEXT_MIDNIGHT True delta_h 13.532
SILENT48_DELTA_H 48.0
SILENT7D_DELTA_H 168.0
DND_DELTA_H 24.0 dnd
REPLY_RESET normal 0 False
USER_INIT_RESET normal False
BLOCKED_BEFORE_EXPIRY True retreat_cool_1
UNBLOCKED_AT_EXPIRY False
SILENT48_UNBLOCKED_AT_EXPIRY False
SILENT7D_UNBLOCKED_AT_EXPIRY False
DND_UNBLOCKED_AT_EXPIRY False
```

### 1.2 接线（VERIFIED，除第 6 项通道缺口）

最终版 `standalone_webchat.py` 行号：
- L772-783：`_engine_proactive_decision` 调 `_pr.blocked(_pr.load(RETREAT_STATE), now)`，被挡就返回 `allow=False, reason=_why`。
- L951-965：`_outcome_on_user` 调 `OUTCOME_TRACKER.on_user(now)`，再按 `dnd_intent(text)` 调 `on_dnd` 或 `on_replied` 并写回 `RETREAT_STATE`。
- L968-986：`_outcome_expire` 在 `expire()` 返回 `status=="ignored"` 时调 `on_ignored` 并 `_plog`。
- L1403-1404：`_proactive_loop` 先 `_outcome_expire(now)`，再 `_engine_proactive_decision(now)`。
- L2125-2130：`/api/send` 写 `USER_CONTACT` 后调 `_outcome_on_user(time.time(), text)`。

隔离实测（temp `LYSMOR_DATA_DIR`，设置 `w.START_AT=0` 跳过 startup_grace）：
```text
DATA_ROOT_IS_TMP True
DECISION_ON_COOL1 {"allow": false, "reason": "retreat_cool_1", "intent": null}
AFTER_USER_REPLY_LEVEL normal
AFTER_DND_INTENT dnd 24.0
EXPIRE_RES_STATUS ignored
AFTER_EXPIRE_LEVEL cool_1 streak 1
DECISION_AFTER_EXPIRE {"allow": false, "reason": "retreat_cool_1"}
AFTER_2ND_EXPIRE_LEVEL silent_48
TMP_FILES ["lifekernel/state/proactive_retreat.json", "logs/chat_proactive.jsonl", "logs/proactive_outcome.jsonl"]
LIFE_STATE_IN_TMP False
```

### 1.3 dnd_intent 正负控（VERIFIED）
```text
DND_INTENT_CARE_FALSE False   # 『今天在忙什么呢』
DND_INTENT_BUSY_TRUE True     # 『我在忙，先别发』
DND_INTENT_EMPTY False
```

### 1.4 硬点：退让不改情绪（VERIFIED）
- `on_ignored` 分支只写 `proactive_retreat.json` + `_plog`，不读写 `life_state`（L976-983）。
- 生产开启 `LYSMOR_OUTCOME_APPLY=1` 时，`OUTCOME_TRACKER.expire` 会额外追加一条 `proactive_feedback(status=ignored)` 到 `mood_events.jsonl`；该事件经 `apply_events` 复算为 0 增量（见 §3.1 与 §3.1 e2e），`life_state` 数值不变。
- e2e 隔离实测（`.tmp-verify/batch8/probe_apply_e2e.py`，`APPLY=1`）：`EXPIRE_STATUS ignored` 后 `APPLY_IGNORED_DIFF {}`，状态无变化、退让 `cool_1`。

### 1.5 单测（VERIFIED）
```text
PYTHONIOENCODING=utf-8 py -3 -m unittest tests.test_proactive_retreat
........
Ran 8 tests in 0.067s
OK
```

### 1.6 **PARTIAL：DSH 原生主通道 `/api/turn` 未接退让重置/dnd**

- `standalone_webchat.py` L513-528 `_record_dsh_turn(user, assistant)`：只更新 `USER_CONTACT["at"]` 并写 `dsh_turns.jsonl` / kernel 队列，**没有调用 `_outcome_on_user`**。
- L2099-2113 `/api/turn` 分支只调 `_record_dsh_turn`；全文件 `_outcome_on_user` 唯一调用点是 L2130（`/api/send`）。
- DSH 原生会话是现役主通道：插件 `dsh-plugin/lysmor-companion/src/index.js` L300-336 在每次 `agent/turn-stopping` 调 `recordTurn` → `POST /api/turn`；fish 侧 `data/state/dsh_turns.jsonl` 有 3 条真实用户轮次（12-15 19:xx），记忆库有 3 条 `source=dsh_turn`。`/api/send` 的调用方只有两类：`lysmor_send` 工具与 `/api/lysmor/send` UI 桥路由；该工具自述『日常对话直接在 DSH 会话内由她本人思考回应，不需要调用本工具』（src/index.js L400），即日常回话根本不走 `/api/send`。
- 隔离实测（`.tmp-verify/batch8/probe_turn_channel.py`）：
```text
BEFORE cool_1
TURN_RECORDED True
AFTER_DSH_TURN_LEVEL cool_1 streak 1
DECISION_AFTER_DSH_TURN {"allow": false, "reason": "retreat_cool_1"}
AFTER_SEND_PATH_LEVEL dnd
```

**影响**：用户在 DSH 会话里回话（以及说「在忙/别发」）不会重置退让、不会触发 dnd；`cool_1` 只靠零点自动解除，`silent_48/silent_7d` 期间即使真实回话仍继续被锁（下次未回还会继续升级）。这正是本轮「看似修了其实没接线」的最关键一处。

---

## 2) F-20 记忆脑清理

### 2.1 死函数删除（VERIFIED）
`code/lab/memory_brain/companion_brain.py`（md5 `f17ee2b3af1bdcae052a9193cebf56cb`）实测：
```text
REMOVED_CHECK {"build_links": false, "ppr_expand": false, "expand_for_recall": false, "load_links": false, "_load_mem_graph": false, "_refresh_cache": false, "_embed": false}
KEEPS {"build_self": true, "_narrative": true, "self_context": true, "_llm": true}
```
次要残留：`_GRAPH_CACHE = {"mtime": 0.0, "adj": {}}` 与未使用的 `from collections import defaultdict` 留在文件里（无消费者、无调用）。

### 2.2 nightly_brain 与全仓 grep（VERIFIED）
- `code/tools/nightly_brain.py` L101 只有注释提到 `build_links/PPR removed`，L102 调 `brain.build_self()`；无 `build_links()` 调用。
- 全仓（排除 `.git/docs/.tmp` 与 `__pycache__`）精确 grep 六个名字的「函数调用」：0 命中；名称仅出现在 `tests/test_memory_brain_cleanup.py` 的断言字符串与 `nightly_brain.py` 的注释。

### 2.3 DATA_DIR 绝对路径与仓库外 cwd 导入（VERIFIED）
- `ROOT` 由 `os.path.abspath(__file__)` 上推四级得到；`DATA_DIR = os.environ.get("LYSMOR_DATA_DIR") or os.path.join(ROOT, "data")`。
```text
DATA_DIR_IS_ABS True D:\DSH-PLUGIN\Lysmor\data
DB_IS_ABS True exists True
OUTSIDE_CWD_IMPORT 0 'True True'   # cwd=临时目录，sys.path 仅加 memory_brain
```

### 2.4 build_self 取样/harness 实测（VERIFIED）
合成库（250 条，id=1 重要性 0.999 故意放在最新 200 条之外）验证「最近 200 → importance 前 12」：
```text
SAMPLING_COUNT 12 span_days 12
SAMPLING_OLDEST_EXCLUDED True top_has_240 True weights_min 0.1
```
- 空样本（0 文档）：monkeypatch `_llm`/`_narrative` 为抛错，`build_self()` 正常完成 → `EMPTY_SAMPLE_NARR_EQ_SUMMARY True summary_len 29`（不调 LLM）。
- 现役库只读复算：19 条 → top 12，`SPAN_DISTINCT_DATES 2`（2026-12-14、2026-12-16），即真实 prompt 带「这些事横跨 2 天。」；实际 LLM 输出正文未复述天数。
- 实跑 `build_self()`（temp 目录副本，调 dsh_llm，不改现役 self.json）：
```text
REAL_BUILD_SELF {"summary_len": 29, "narrative_len": 141, "elapsed_s": 5.47, "narrative_is_summary": false, "did": 0, "failed": 0, "wants": 1}
REAL_SUMMARY 我最近做过 0 件小事，搞砸过 0 次，动过 1 次念头。
```

### 2.5 单测（VERIFIED）
```text
py -3 -m unittest tests.test_memory_brain_cleanup
..
Ran 2 tests in 0.178s
OK
```

---

## 3) 上一轮半接线复验

### 3.1 life_tick.apply_events（VERIFIED）
- `life_tick.py` L229-246：`type=proactive_feedback` 读取 `ev.status`，调用 `proactive_outcome.feedback(status)`，遍历 `_EVENT_FIELDS` 把 delta 加到 state；无 delta 时 `applied` 不增加。
- 数值复算（`.tmp-verify/batch8/probe_apply.py`，基线 oxytocin=0.30、cortisol=0.40）：
```text
REPLIED_APPLIED 1
REPLIED_DIFF {"oxytocin": [0.3, 0.34], "cortisol": [0.4, 0.38]}
IGNORED_APPLIED 0
IGNORED_DIFF {}
```
- `feedback("replied")` 还返回 `loneliness:-0.06`、`clinginess:+0.02`，但两键不在 `_EVENT_FIELDS`，未应用；这两字段在 `life_tick.integrate` L171-176 每 tick 由 `last_user_at` 重算，属派生值，不应用无功能缺口。
- 全链路 e2e（temp 目录，`LYSMOR_OUTCOME_ENABLED=1`、`APPLY=1`）：user 在窗口内回话 → `OUTCOME_TRACKER.on_user` 写 `proactive_feedback(status=replied)` → `_apply_mood_events` 消费：
```text
EVENT_AFTER_REPLY {"type": "proactive_feedback", ..., "status": "replied", "by": "system", "intent": "seek_connection", ...}
APPLY_REPLIED_DIFF {"oxytocin": [0.3, 0.34], "cortisol": [0.4, 0.38]}
CURSOR_AFTER_1 {"line": 1, ...}
```

### 3.2 proactive_outcome.classify 默认窗口（VERIFIED）
- `proactive_outcome.py` `reply_window: float = 6 * 3600.0`；`outcome_tracker.REPLY_WINDOW = 6 * 3600.0`。
```text
CLASSIFY_DEFAULT_5H pending window_sec 21600.0
CLASSIFY_DEFAULT_7H ignored window_sec 21600.0
CLASSIFY_REPLY_5H replied REPLY_7H ignored
CLASSIFY_OLD_600S_5H ignored window_sec 600.0   # 显式旧值才出现
CLASSIFY_INTERRUPTED interrupted
```

### 3.3 bridge.test.mjs 8791 探针（VERIFIED）
- `tests/bridge.test.mjs` L290-315：先 `/api/health` 可达性检查；之后 `runFishProbe` 抛错时用 `isConnError`（`/ECONNREFUSED|ECONNRESET|EPIPE|socket hang up|fetch failed|EAI_AGAIN/`）判连接类错误 → `console.log('（skip）…')` 并 return；非连接类（断言失败）`throw e` 照常红。
- 本轮 8791 在线（当前 PID 87900，10:28:04 启动），`node --test` 输出中 `（skip）` 出现 0 次，test 51 真实执行通过。

### 3.4 插件构建与测试（VERIFIED）
```text
cd dsh-plugin/lysmor-companion && node build.mjs   → build_exit=0  (built lib/)
node --test tests/ → test_exit=0
# tests 74 / # pass 74 / # fail 0 / # skipped 0 / duration_ms 26532
```

---

## 4) 回归

### 4.1 Python 全量（VERIFIED）
仓库根逐个 `PYTHONIOENCODING=utf-8 py -3 -m unittest tests.test_*`（27 个模块）：
- 27/27 退出码 0；合计 **179 条测试全 OK，失败 0**。各模块条数：5,4,13,5,6,2,4,4,27,2,3,8,3,5,8,8,4,3,2,7,1,8,10,11,6,2,18。
- 明细产物：`.tmp-verify/batch8/all-tests.out` 与 `t-test_*.out`。

### 4.2 端口、接口、配置哈希（VERIFIED）
```text
8002 200 / 8003 200 / 8005 200 / 8006 200 / 8007 200 / 8009 200 / 8010 404 / 9455 200 / 8791 200
51049 401（GUI 正常响应）
8791 /api/system-alert 200 {"active": false, "at": 0, "status": "ok", "text": ""}
8005 /api/system-alert 404（该路由属 8791，符合既有口径）
llm_config.json md5 前=后=08e7a751fa667b668af56ad14c76d82d
```

### 4.3 现役接口（VERIFIED）
```text
GET 8791 /api/health          200 {"ok": true, "mode": "standalone", "port": 8791}
GET 8791 /api/proactive-status 200 {"ok": true, "live": true, "last_tick_at": 1797388235.18, "last_at": null, "threshold_secs": 90.0, "proactive_disabled": false, "now": 1797388252.97}
GET 8791 /api/field-audit     200 ok=true total=178 moved=11 frozen_count=166 watching_since=1797387064.7
```

### 4.4 睡眠状态（VERIFIED：10:36:35 已真实入睡）
初查（10:34–10:36:33）：
```text
10:34:21 CST  energy=0.3011  asleep=False  sleep_started_at=0
10:36:33 CST  energy=0.3001  asleep=False   （仍高于 _auto_sleep 阈值 0.30）
```
复查时（10:36:53）观测到真实入睡：
```text
10:36:53 CST  energy=0.2996  asleep=True
life_state: asleep=true, energy=0.2996, sleep_changed_at=1797388595.258929, sleep_started_at=0
runtime_events: {"t": 1797388595.265, "kind": "sleep", "asleep": true, "energy": 0.3}
runtime_events: {"t": 1797388595.269, "kind": "life_memory", "doc_id": "sleep-1797388595-258"}
memory id=20: text="我睡着了", metadata={"source": "sleep", "importance": 0.35, "status": "active", "create_time": 1797388595.258929, "channel": "sleep", "at": 1797388595.258929}, created_at="2026-12-16 10:36:35"
runtime_events.jsonl 截至 10:37 共 9 行（7 条 kernel_queue + sleep + life_memory）
```
- 结论：她在本轮验证窗口内（2026-12-16 10:36:35 CST）**已真实入睡**：能量由 0.3001 继续跌到 0.2996、跌破 `_auto_sleep` 阈值 0.30 后，主循环把她翻成 `asleep=true`，并同步落下 `runtime_events` 的 `sleep` 事件与记忆库 `source=sleep` 的「我睡着了」条目（doc id=20，10:36:35）。初查时（10:34–10:36:33）尚未入睡，属时间点差异；以 10:36:35 的提交为准。注：`sleep_started_at`/`sleep_mem_at` 仍为 0（状态机用 `asleep`/`sleep_changed_at`；这两个旧字段未被写入，属观察项）。

### 4.5 现役进程与启动环境（补充取证）
```text
8791 PID=87900 START=2026-12-16 10:28:04 python.exe -X utf8 standalone_webchat.py
父 cmd 命令行含: LYSMOR_DATA_DIR=D:\DSH-PLUGIN\Lysmor\data, FISH_ROOT=..., LYSMOR_OUTCOME_ENABLED=1, LYSMOR_OUTCOME_APPLY=1
data/logs/behavior_arbiter.jsonl 最新 startup: {"at":"1797388085","outcome_enabled":true,"outcome_apply":true}
51049 GUI PID=73184 START=2025-12-15 20:32:23（未动）
```
- 现役 `data/state/mood_events.jsonl` 3 行 water_drink，cursor 行 3 → 事件消费链在线上确实在跑（非死路）。现役 `proactive_retreat.json` 尚不存在（尚未触发过退让）。

---

## 5) 关键发现 / 「看似修了其实没接线」判定

1. **有，且只有一处（P0）：F-13 退让重置/dnd 只接了 `/api/send`，没接 DSH 原生主通道 `/api/turn`。** `_record_dsh_turn` 更新了 `USER_CONTACT` 却不调 `_outcome_on_user`。在 DSH（当前 GUI）里回话不会清退让、不会识别 dnd。修复建议：在 `_record_dsh_turn`（或 `/api/turn` 分支）对非空 `user` 文本调用 `_outcome_on_user(time.time(), user)`（保持单写手语义）。
2. **部署依赖风险（caveat，不单独扣分）**：`_outcome_expire` 只有在 `OUTCOME_TRACKER.enabled()`（`LYSMOR_OUTCOME_ENABLED=1`）时才返回 `ignored` 并触发 `on_ignored`；`LYSMOR_OUTCOME_APPLY=1` 才写 `proactive_feedback` 事件。现役进程经 `重启并验证.cmd` / `scripts/services.ps1` L42 启动，环境变量已开启，链路有效；但裸启 `python standalone_webchat.py`（默认 0）会让 F-16 反馈与 F-13 升级都不发生。
3. 除第 1 条外，本轮三条主线（F-13、F-20、半接线）均为真实接线/真实删除，并有动态探针（含 e2e）佐证，未发现其它假修复。
4. 次要观察：`proactive_retreat.COOL_SECONDS=3h` 死常量与注释漂移；`companion_brain._GRAPH_CACHE`/`defaultdict` 残留；`tests/test_proactive_retreat.py` 设置 `os.environ['LYSMOR_DATA_DIR']` 后未恢复（同进程后续用例可能受影响，不改变本模块结果）。

---

## 附录 A · 最终树 md5 快照（10:34 CST）

| 文件 | md5 |
|---|---|
| runtime/fish_runtime/lifekernel/proactive_retreat.py | 209dd9cf94f134bb1d0c32397da690d5 |
| runtime/fish_runtime/lifekernel/proactive_outcome.py | fd467285728fc0abc6c4456812f9b050 |
| runtime/fish_runtime/lifekernel/life_tick.py | 46955940139b044847ea042000d902bc |
| runtime/fish_runtime/lifekernel/standalone_webchat.py | 35993cf628985cd10979c2f951c282d1 |
| code/lab/memory_brain/companion_brain.py | f17ee2b3af1bdcae052a9193cebf56cb |
| code/tools/nightly_brain.py | cb528ea051f08242a8f6bd5e5cda13c2 |
| tests/test_proactive_retreat.py | e519e6d15040c4a714ed13f07c2bd5f9 |
| tests/test_memory_brain_cleanup.py | 21f6a42a4984737e7f055a19202f6b50 |
| runtime/fish_runtime/llm_config.json | 08e7a751fa667b668af56ad14c76d82d（前=后） |

## 附录 B · 验证产物（均在 .tmp-verify/batch8/）
- `f13-test.txt`、`f20-test.txt`、`node-build.out`、`node-test.out`、`all-tests.out`、`t-test_*.out`
- `probe_f13.py/.out`、`probe_f20.py/.out`、`probe_apply.py/.out`、`probe_apply_e2e.py/.out`、`probe_turn_channel.py/.out`、`probe_f20.py/.out`、`sleep_probe.py`、`live/*.json`
